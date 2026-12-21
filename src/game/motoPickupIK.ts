import type { VehicleKind } from './types';

export type MotoPickupSide = -1 | 1;
export type MotoPickupKind = 'pull' | 'push';

/** Anatomical CharacterRig pivot constants (must match src/game3d/characterModel3d.ts). */
export const RIG_HIP_Y = 0.62;
export const RIG_HIP_Z = 0.12;
export const RIG_THIGH_LEN = 0.28;
export const RIG_SHIN_LEN = 0.28;
export const RIG_SOLE_OFFSET = 0.06;
export const RIG_SHOULDER_Y = 1.18;
export const RIG_SHOULDER_Z = 0.29;
export const RIG_UPPER_ARM_LEN = 0.24;
export const RIG_LOWER_ARM_LEN = 0.245;
export const RIG_HAND_INNER_Z = 0.022;
export const RIG_HEAD_PIVOT_Y = 1.24;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface QuatOrEuler {
  x: number;
  y: number;
  z: number;
}

export interface ArmIKSolution {
  /** Rotation matrix basis columns (+X, +Y, +Z) for arm pivot in bodyPivot space */
  mat: [number, number, number, number, number, number, number, number, number];
  /** Elbow bend angle around local +Z (radians, >= 0 bends forearm toward +X) */
  elbowZ: number;
  /** Debug/test: hand position in bodyPivot space after FK */
  handPos: Vec3;
  /** Debug/test: elbow position in bodyPivot space after FK */
  elbowPos: Vec3;
  /** Actual reach distance from shoulder to target (m) */
  reachDist: number;
}

export interface LegIKSolution {
  hipPosZ: number;
  thighRotZ: number;
  kneeRotZ: number;
  /** Debug/test: ankle position in player root space */
  ankleY: number;
  ankleX: number;
}

export interface MotoPickupPoseSolution {
  standLat: number;
  standLocalX: number;
  bodyPivotPos: Vec3;
  bodyPivotRotZ: number;
  torsoPitchFwd: number;
  headRotZ: number;
  hipWorldLocal: Vec3; // in player root space
  shoulderLRoot: Vec3; // in player root space
  shoulderRRoot: Vec3; // in player root space
  targetHandLRoot: Vec3; // in player root space (exact bike grip)
  targetHandRRoot: Vec3; // in player root space (exact bike grip)
  gripFrontBikeLocal: Vec3; // in bike root space
  gripRearBikeLocal: Vec3; // in bike root space
  armL: ArmIKSolution;
  armR: ArmIKSolution;
  legL: LegIKSolution;
  legR: LegIKSolution;
  /** Minimum horizontal clearance from player torso/hip to bike surface (test metric) */
  hipLatAbs: number;
  handErrL: number;
  handErrR: number;
}

export interface MotoGripSpecs {
  standLocalX: number;
  frontX: number;
  frontY: number;
  rearX: number;
  rearY: number;
  halfWidthAtGrip: number;
  seatTankTopY: number;
  engineBottomY: number;
  engineHalfWidth: number;
}

export function getMotoGripSpecs(kind: VehicleKind): MotoGripSpecs {
  if (kind === 'police_moto') {
    return {
      standLocalX: -0.14,
      frontX: 0.14,
      frontY: 0.88,
      rearX: -0.44,
      rearY: 0.85,
      halfWidthAtGrip: 0.16,
      seatTankTopY: 0.96,
      engineBottomY: 0.30,
      engineHalfWidth: 0.18,
    };
  }
  return {
    standLocalX: -0.06,
    frontX: 0.22,
    frontY: 0.80,
    rearX: -0.34,
    rearY: 0.74,
    halfWidthAtGrip: 0.15,
    seatTankTopY: 0.84,
    engineBottomY: 0.30,
    engineHalfWidth: 0.15,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Exact two-stage motorcycle uprighting curve (shared between hijack.ts and pickup IK):
 * 0.00..0.24 crouch/grab (bike barely shifts 2%),
 * 0.24..1.00 powerful heave uprighting bike to fallAngle = 0.
 */
export function computeMotoPickupLiftEase(t01: number): number {
  const t = clamp(t01, 0, 1);
  if (t < 0.24) return 0.02 * (t / 0.24);
  const u = (t - 0.24) / 0.76;
  return 0.02 + 0.98 * (u * u * (3 - 2 * u));
}

/**
 * Transforms a bike-chassis-local point (x, y, z) into bike-root-local coords
 * matching the EXACT fallen motorcycle transform in src/game3d/sceneSync.ts:
 *   fallLiftY = Math.abs(Math.sin(fallAngle)) * 0.22
 *   rotation.x = fallAngle
 */
export function rotateBikeLocalPointByFall(
  x: number,
  y: number,
  z: number,
  fallAngle: number
): Vec3 {
  const c = Math.cos(fallAngle);
  const s = Math.sin(fallAngle);
  const fallLiftY = Math.abs(s) * 0.22;
  return {
    x,
    y: fallLiftY + y * c - z * s,
    z: y * s + z * c,
  };
}

/**
 * Computes the exact two hand grip points on the motorcycle in bike-root space.
 * On the sky-facing PULL side, hands lock onto the upper tank & seat edge facing the player.
 * On the grounded PUSH side, hands press flat onto the upper seat & tank surface/spine.
 */
export function computeMotoPickupGripsBikeLocal(
  kind: VehicleKind,
  fallAngle: number,
  boardingSide: MotoPickupSide,
  mode: MotoPickupKind
): { front: Vec3; rear: Vec3 } {
  const sp = getMotoGripSpecs(kind);
  // PULL grabs the side facing the player (sky-facing edge).
  // PUSH presses near the top center-to-outer edge so hands sit right on top of the tank/seat without plunging under it.
  const zOffset =
    mode === 'pull'
      ? boardingSide * (sp.halfWidthAtGrip - 0.01)
      : boardingSide * 0.04;
  const front = rotateBikeLocalPointByFall(sp.frontX, sp.frontY, zOffset, fallAngle);
  const rear = rotateBikeLocalPointByFall(sp.rearX, sp.rearY, zOffset, fallAngle);
  return { front, rear };
}

/**
 * Returns the lateral stand distance from bike centerline (always >= 0) for pickup at a given fallAngle.
 * Derived directly from the live rotated grip positions so:
 *  - PUSH keeps feet, knees, hips, and torso outside the fallen seat/tank edge while staying in arm reach.
 *  - PULL stands close beside the open mid-frame gap (between the two wheels) so hands truly reach the bike,
 *    then steps back smoothly to 0.88m as the motorcycle rises upright.
 */
export function computeMotoPickupStandLat(
  kind: VehicleKind,
  fallAngle: number,
  boardingSide: MotoPickupSide,
  mode: MotoPickupKind
): number {
  const absFall = Math.abs(fallAngle);
  const uprightFrac = 1 - clamp(absFall / 1.24, 0, 1);
  const isPolice = kind === 'police_moto';

  if (mode === 'push') {
    const grips = computeMotoPickupGripsBikeLocal(kind, fallAngle, boardingSide, 'push');
    const gripLat = 0.5 * (Math.abs(grips.front.z) + Math.abs(grips.rear.z));
    // Stand comfortably outside the fallen hull and ease smoothly back relative to the rising seat
    // so arms extend powerfully (~0.36..0.46m) with locked palms and clear chest/face space.
    const fallenExtra = isPolice ? 0.39 : 0.35;
    const uprightExtra = isPolice ? 0.49 : 0.45;
    return gripLat + lerp(fallenExtra, uprightExtra, Math.pow(uprightFrac, 0.85));
  }

  // PULL side (standing on sky-facing side opposite fall):
  // Step right beside the open mid-frame gap between the wheels at grab start,
  // then step back smoothly as the bike rises so arms stay extended (~0.36..0.46m)
  // and the player's chest and face stay clearly separated from the rising seat.
  const startLat = isPolice ? 0.10 : 0.12;
  const endLat = isPolice ? 0.56 : 0.54;
  return lerp(startLat, endLat, Math.pow(uprightFrac, 0.78));
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vLen(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

function vNorm(a: Vec3): Vec3 {
  const l = Math.hypot(a.x, a.y, a.z);
  if (l < 1e-6) return { x: 0, y: -1, z: 0 };
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Exact 2-bone analytical arm IK in bodyPivot local space.
 * Upper arm lies along local (0, -1, 0), elbow bends around local +Z toward +X (elbowZ >= 0).
 */
export function solveArmIK(
  shoulder: Vec3,
  targetHand: Vec3,
  side: -1 | 1,
  poleHint?: Vec3
): ArmIKSolution {
  const L1 = RIG_UPPER_ARM_LEN;
  const L2 = RIG_LOWER_ARM_LEN;
  const maxReach = L1 + L2 - 0.004;
  const minReach = Math.abs(L1 - L2) + 0.06;

  // Offset target outward slightly to compensate for forearm/hand mesh inward offset (-side * 0.022)
  const rawD = vSub(targetHand, shoulder);
  const rawDist = vLen(rawD);
  const d = clamp(rawDist, minReach, maxReach);
  const dir = vNorm(rawD);

  // Law of cosines: angle between shoulder->hand and upper arm
  const cosAlpha = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Interior angle at elbow -> bend angle from straight line (0 = straight, >0 = bent)
  const cosBeta = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
  const elbowZ = Math.PI - Math.acos(cosBeta);

  // Bend plane pole vector: elbows flare slightly outward and downward naturally
  const pole = poleHint ?? { x: -0.25, y: -0.35, z: side * 0.90 };
  const proj = vDot(pole, dir);
  let bendPerp = vNorm({
    x: pole.x - dir.x * proj,
    y: pole.y - dir.y * proj,
    z: pole.z - dir.z * proj,
  });
  if (vLen(bendPerp) < 1e-4) {
    bendPerp = { x: 0, y: 0, z: side };
  }

  // Elbow position in bodyPivot space
  const elbowPos: Vec3 = {
    x: shoulder.x + (dir.x * cosAlpha + bendPerp.x * sinAlpha) * L1,
    y: shoulder.y + (dir.y * cosAlpha + bendPerp.y * sinAlpha) * L1,
    z: shoulder.z + (dir.z * cosAlpha + bendPerp.z * sinAlpha) * L1,
  };
  const handTargetClamped: Vec3 = {
    x: shoulder.x + dir.x * d,
    y: shoulder.y + dir.y * d,
    z: shoulder.z + dir.z * d,
  };

  const u = vNorm(vSub(elbowPos, shoulder)); // upper arm direction (maps local -Y)
  const v = vNorm(vSub(handTargetClamped, elbowPos)); // forearm direction

  // Construct orthonormal basis [X, Y, Z] such that:
  //   -Y = u  (so local (0, -L1, 0) points to elbow)
  //   +Z = normalize(u x v) (so rotating (0, -L2, 0) by +elbowZ around +Z swings to v)
  //   +X = Y x Z
  const axisY = { x: -u.x, y: -u.y, z: -u.z };
  let axisZ = vCross(u, v);
  if (vLen(axisZ) < 1e-5) {
    axisZ = vNorm(vCross(axisY, { x: 1, y: 0, z: 0 }));
    if (vLen(axisZ) < 1e-5) axisZ = { x: 0, y: 0, z: 1 };
  } else {
    axisZ = vNorm(axisZ);
  }
  const axisX = vNorm(vCross(axisY, axisZ));

  // Verify forward kinematics of hand position
  const fxLocalX = Math.sin(elbowZ) * L2;
  const fxLocalY = -L1 - Math.cos(elbowZ) * L2;
  const handPos: Vec3 = {
    x: shoulder.x + axisX.x * fxLocalX + axisY.x * fxLocalY,
    y: shoulder.y + axisX.y * fxLocalX + axisY.y * fxLocalY,
    z: shoulder.z + axisX.z * fxLocalX + axisY.z * fxLocalY,
  };

  return {
    mat: [
      axisX.x, axisY.x, axisZ.x,
      axisX.y, axisY.y, axisZ.y,
      axisX.z, axisY.z, axisZ.z,
    ],
    elbowZ,
    handPos,
    elbowPos,
    reachDist: rawDist,
  };
}

/**
 * Exact 2-bone leg IK keeping the shoe sole planted flush on asphalt (y = 0)
 * given the hip world-local position inside playerRig.root and bodyPivot's rz tilt.
 */
function solveGroundedLegIK(
  hipX: number,
  hipY: number,
  footX: number,
  bodyRotZ: number,
  stanceZ: number
): LegIKSolution {
  const L1 = RIG_THIGH_LEN;
  const L2 = RIG_SHIN_LEN;
  const ankleY = RIG_SOLE_OFFSET;
  const dx = footX - hipX;
  const dy = ankleY - hipY;
  const dist = clamp(Math.hypot(dx, dy), 0.16, L1 + L2 - 0.004);

  // Interior knee bend (negative knee rotation bends shin backward toward -X)
  const cosBend = clamp((L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -1, 1);
  const kneeBend = Math.PI - Math.acos(cosBend); // >= 0

  // Angle from downward -Y toward +X
  const baseAngle = Math.atan2(dx, -dy);
  const cosOffset = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const alpha = Math.acos(cosOffset);

  // Knee bends forward (+X) so thigh leans forward (+alpha) and knee flexes backward (-kneeBend)
  const worldThighRotZ = baseAngle + alpha;
  const thighRotZ = worldThighRotZ - bodyRotZ;
  const kneeRotZ = -kneeBend;

  // FK check for ankle Y
  const worldKneeX = hipX + Math.sin(worldThighRotZ) * L1;
  const worldKneeY = hipY - Math.cos(worldThighRotZ) * L1;
  const worldShinZ = worldThighRotZ + kneeRotZ;
  const outAnkleX = worldKneeX + Math.sin(worldShinZ) * L2;
  const outAnkleY = worldKneeY - Math.cos(worldShinZ) * L2;

  return {
    hipPosZ: stanceZ,
    thighRotZ,
    kneeRotZ,
    ankleY: outAnkleY,
    ankleX: outAnkleX,
  };
}

/** Convert a point in bike-root space into player-root space (facing bike center: +X_player = -side * Z_bike). */
function bikeLocalToPlayerRoot(
  bikePt: Vec3,
  standLocalX: number,
  standLat: number,
  boardingSide: MotoPickupSide
): Vec3 {
  // Player stands at (standLocalX, 0, boardingSide * standLat) facing -boardingSide * Z_bike:
  //   player +X = -boardingSide * bike +Z
  //   player +Y = bike +Y
  //   player +Z = player +X x player +Y = -boardingSide * bike +X
  const dx = bikePt.x - standLocalX;
  const dz = bikePt.z - boardingSide * standLat;
  return {
    x: -boardingSide * dz,
    y: bikePt.y,
    z: -boardingSide * dx,
  };
}

/**
 * Full procedural biomechanics solver for picking up a fallen motorcycle (both pull and push).
 * Computes hip pivot, spine tilt, grounded leg IK, and exact 2-bone arm IK locked onto the
 * real 3D tank & seat grip points on every frame t ∈ [0, 1].
 */
export function solveMotoPickupPose(
  kind: VehicleKind,
  fallAngle: number,
  boardingSide: MotoPickupSide,
  mode: MotoPickupKind,
  t01: number
): MotoPickupPoseSolution {
  const t = clamp(t01, 0, 1);
  const sp = getMotoGripSpecs(kind);
  const grips = computeMotoPickupGripsBikeLocal(kind, fallAngle, boardingSide, mode);
  const standLat = computeMotoPickupStandLat(kind, fallAngle, boardingSide, mode);

  // Convert both bike grips into player root space
  const frontP = bikeLocalToPlayerRoot(grips.front, sp.standLocalX, standLat, boardingSide);
  const rearP = bikeLocalToPlayerRoot(grips.rear, sp.standLocalX, standLat, boardingSide);
  // Assign left/right hands geometrically (never swapped regardless of boardingSide!)
  const targetHandLRoot = frontP.z < rearP.z ? frontP : rearP;
  const targetHandRRoot = frontP.z < rearP.z ? rearP : frontP;

  // Target grip average in player root space
  const gripAvgX = 0.5 * (targetHandLRoot.x + targetHandRRoot.x);
  const gripAvgY = 0.5 * (targetHandLRoot.y + targetHandRRoot.y);

  // Smooth crouch-in (0..0.24) then powerful stand-up heave (0.24..1.0)
  const crouchIn = smoothstep(t / 0.24);
  const riseOut = t < 0.24 ? 0 : smoothstep((t - 0.24) / 0.76);
  const effort = crouchIn * (1 - riseOut);

  // Hip & torso biomechanics: squat deeply for leverage on grab, then stand powerfully upright as bike rises.
  const hipBaseY = mode === 'pull' ? 0.50 : 0.39;
  const hipY = lerp(0.58, lerp(hipBaseY, 0.60, riseOut), crouchIn);
  const hipX =
    mode === 'pull'
      ? -0.06 * Math.sin(riseOut * Math.PI * 0.65) // counter-weight hips back while pulling bike up
      : 0.04 * effort; // drive hips slightly forward while pushing bike upright

  const spineLen = RIG_SHOULDER_Y - RIG_HIP_Y; // 0.56 m
  // Keep shoulders comfortably 0.34..0.44m from the live grips: lean forward at grab,
  // then straighten spine smoothly as the bike swings upright so face/chest stay well clear!
  const desiredShX =
    mode === 'pull'
      ? clamp(gripAvgX - lerp(0.24, 0.28, riseOut), -0.04, 0.44)
      : clamp(gripAvgX - lerp(0.06, 0.28, riseOut), 0.04, 0.46);
  const pitchFromGrip = Math.asin(clamp((desiredShX - hipX) / spineLen, -0.10, 0.94));
  const uprightMaxPitch = mode === 'pull' ? lerp(0.95, 0.38, riseOut) : lerp(0.88, 0.40, riseOut);
  const targetPitch = Math.min(pitchFromGrip, uprightMaxPitch);
  const torsoPitchFwd =
    mode === 'pull'
      ? lerp(0.18, targetPitch, crouchIn)
      : lerp(0.14, targetPitch, crouchIn);
  const bodyRotZ = -torsoPitchFwd; // negative Z rotates +Y torso forward toward +X

  // Position bodyPivot so local hip (0, RIG_HIP_Y, 0) lands EXACTLY at (hipX, hipY, 0)
  const cosR = Math.cos(bodyRotZ);
  const sinR = Math.sin(bodyRotZ);
  const bodyPivotPos: Vec3 = {
    x: hipX + sinR * RIG_HIP_Y,
    y: hipY - cosR * RIG_HIP_Y,
    z: 0,
  };

  // Transform a point from player root space into bodyPivot local space
  const rootToBody = (pt: Vec3): Vec3 => {
    const dx = pt.x - bodyPivotPos.x;
    const dy = pt.y - bodyPivotPos.y;
    return {
      x: dx * cosR + dy * sinR,
      y: -dx * sinR + dy * cosR,
      z: pt.z,
    };
  };

  // Shoulder positions in bodyPivot & player root space
  const shLBody: Vec3 = { x: 0, y: RIG_SHOULDER_Y, z: -RIG_SHOULDER_Z };
  const shRBody: Vec3 = { x: 0, y: RIG_SHOULDER_Y, z: RIG_SHOULDER_Z };
  const bodyToRoot = (pt: Vec3): Vec3 => ({
    x: bodyPivotPos.x + pt.x * cosR - pt.y * sinR,
    y: bodyPivotPos.y + pt.x * sinR + pt.y * cosR,
    z: pt.z,
  });

  // Hand targets in bodyPivot space (offset outward by -side*RIG_HAND_INNER_Z so palm center hits target!)
  const handLCompRoot: Vec3 = {
    x: targetHandLRoot.x,
    y: targetHandLRoot.y,
    z: targetHandLRoot.z + RIG_HAND_INNER_Z,
  };
  const handRCompRoot: Vec3 = {
    x: targetHandRRoot.x,
    y: targetHandRRoot.y,
    z: targetHandRRoot.z - RIG_HAND_INNER_Z,
  };
  const handLBody = rootToBody(handLCompRoot);
  const handRBody = rootToBody(handRCompRoot);

  // Pole hints: elbows bend naturally downward & slightly out while gripping the bike
  const armPoleL = mode === 'pull' ? { x: -0.35, y: -0.25, z: -0.88 } : { x: -0.20, y: -0.55, z: -0.82 };
  const armPoleR = mode === 'pull' ? { x: -0.35, y: -0.25, z: 0.88 } : { x: -0.20, y: -0.55, z: 0.82 };
  const armL = solveArmIK(shLBody, handLBody, -1, armPoleL);
  const armR = solveArmIK(shRBody, handRBody, 1, armPoleR);

  // Staggered athletic deadlift stance with BOTH shoe soles planted flat on asphalt (y = 0)
  const stanceZ = 0.145;
  const footLX = mode === 'pull' ? -0.10 : 0.08;
  const footRX = mode === 'pull' ? 0.10 : -0.10;
  const legL = solveGroundedLegIK(hipX, hipY, footLX, bodyRotZ, -stanceZ);
  const legR = solveGroundedLegIK(hipX, hipY, footRX, bodyRotZ, stanceZ);

  // Keep gaze focused on the motorcycle instead of staring at the asphalt
  const headRotZ = torsoPitchFwd * 0.62;

  const handLRootCheck = bodyToRoot(armL.handPos);
  const handRRootCheck = bodyToRoot(armR.handPos);
  const handErrL = vLen(vSub(handLRootCheck, handLCompRoot));
  const handErrR = vLen(vSub(handRRootCheck, handRCompRoot));

  // Suppress unused variable notice if needed
  void gripAvgY;

  return {
    standLat,
    standLocalX: sp.standLocalX,
    bodyPivotPos,
    bodyPivotRotZ: bodyRotZ,
    torsoPitchFwd,
    headRotZ,
    hipWorldLocal: { x: hipX, y: hipY, z: 0 },
    shoulderLRoot: bodyToRoot(shLBody),
    shoulderRRoot: bodyToRoot(shRBody),
    targetHandLRoot,
    targetHandRRoot,
    gripFrontBikeLocal: grips.front,
    gripRearBikeLocal: grips.rear,
    armL,
    armR,
    legL,
    legR,
    hipLatAbs: standLat - hipX,
    handErrL,
    handErrR,
  };
}
