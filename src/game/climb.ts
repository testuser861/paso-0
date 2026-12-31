import type { CharacterRunPoseOutput } from './characterRunPose';
import { ENTITY_SCALE } from './entityScale';
import { latToZ, lngToX, queryStaticCollidersNear, surfaceHeightAtXZ } from './geo';
import { clamp, clamp01 } from './mathUtils';
import {
  FOOT_IK_HIP_HALF_Z,
  FOOT_IK_HIP_Y,
  FOOT_IK_SOLE_OFFSET,
  solveLegIK2BoneInPlace,
  type LegIKSolution,
} from './proceduralFootIK';
import type { ClimbKind, ClimbState, StaticCollider, Vehicle } from './types';
import { isMotoKind } from './types';
import { getVehicleCabinBallisticSpec } from './vehicleBallistics';

/** Exact CharacterRig arm segment dimensions (unscaled local meters, matches characterModel3d.ts). */
const CLIMB_SHOULDER_Y = 1.18;
const CLIMB_SHOULDER_HALF_Z = 0.29;
const CLIMB_UPPER_ARM_LEN = 0.24;
const CLIMB_FOREARM_LEN = 0.245;
const CLIMB_ARM_MIN_REACH = 0.14;
const CLIMB_ARM_MAX_REACH = CLIMB_UPPER_ARM_LEN + CLIMB_FOREARM_LEN - 0.002;

/**
 * Height thresholds in CHARACTER-RELATIVE (human-scale) meters.
 * World-space meters are multiplied by `ENTITY_SCALE` (0.85) so climb feasibility
 * and limb reach always match the visual size of the character and vehicles.
 */
export const CLIMB_MIN_HEIGHT_M = 0.42;
export const CLIMB_STEP_UP_MAX_M = 0.94;
export const CLIMB_VAULT_LOW_MAX_M = 1.40;
export const CLIMB_MID_MAX_M = 1.98;
export const CLIMB_HIGH_MAX_M = 2.62;
/** Slightly tighter vertical reach above current feet when grabbing a ledge mid-jump. */
export const CLIMB_AIR_MAX_HEIGHT_M = 1.85;
/** Max vehicle ground speed (m/s) that still allows starting a climb onto it. */
export const CLIMB_MAX_VEHICLE_SPEED_MPS = 4.2;
/** Max vehicle speed (m/s) before a climbing/standing player gets thrown off. */
export const RIDE_MAX_VEHICLE_SPEED_MPS = 6.5;

export interface ElevatedSupportSample {
  found: boolean;
  topY: number;
  vehicleId: string | null;
  colliderId: string | null;
}

export interface ClimbTrajectorySample {
  x: number;
  y: number;
  z: number;
  heading: number;
  progress01: number;
}

export const _climbSupportScratch: ElevatedSupportSample = {
  found: false,
  topY: 0,
  vehicleId: null,
  colliderId: null,
};

export const _climbTrajScratch: ClimbTrajectorySample = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  progress01: 0,
};

const _probeDists = [0.42, 0.72, 1.04, 1.38, 1.72];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/** C2-continuous quintic easing (zero velocity AND zero acceleration at both endpoints). */
function smootherstep01(t: number): number {
  const c = clamp01(t);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Fast explosive launch that settles firmly into contact (real muscular drive / landing plant). */
function easeOutCubic01(t: number): number {
  const c = clamp01(t);
  const inv = 1 - c;
  return 1 - inv * inv * inv;
}

/** Deliberate acceleration into contact (gravity drop / trailing leg peel-off). */
function easeInQuad01(t: number): number {
  const c = clamp01(t);
  return c * c;
}

function wrapAngleRad(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  return wrapAngleRad(a + wrapAngleRad(b - a) * t);
}

function stepSpring(
  value: number,
  vel: number,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): [number, number] {
  const force = (target - value) * stiffness - vel * damping;
  const nextVel = vel + force * dt;
  const nextVal = value + nextVel * dt;
  return [nextVal, nextVel];
}

/**
 * Classify a climb height (in character-relative meters) into a snappy, athletic
 * climb animation tier and fast mechanical core duration, or return `null` when
 * too low (handled seamlessly by stair/curb foot IK) or too tall.
 */
export function classifyClimbHeight(
  relHeightM: number,
  airborne = false
): { kind: ClimbKind; duration: number } | null {
  if (!Number.isFinite(relHeightM) || relHeightM < CLIMB_MIN_HEIGHT_M) {
    return null;
  }
  const maxReach = airborne ? CLIMB_AIR_MAX_HEIGHT_M : CLIMB_HIGH_MAX_M;
  if (relHeightM > maxReach) {
    return null;
  }
  if (relHeightM <= CLIMB_STEP_UP_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_MIN_HEIGHT_M) / (CLIMB_STEP_UP_MAX_M - CLIMB_MIN_HEIGHT_M));
    return { kind: 'step_up', duration: lerp(0.38, 0.52, t) };
  }
  if (relHeightM <= CLIMB_VAULT_LOW_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_STEP_UP_MAX_M) / (CLIMB_VAULT_LOW_MAX_M - CLIMB_STEP_UP_MAX_M));
    return { kind: 'vault_low', duration: lerp(0.56, 0.74, t) };
  }
  if (relHeightM <= CLIMB_MID_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_VAULT_LOW_MAX_M) / (CLIMB_MID_MAX_M - CLIMB_VAULT_LOW_MAX_M));
    return { kind: 'climb_mid', duration: lerp(0.80, 1.04, t) };
  }
  const t = clamp01((relHeightM - CLIMB_MID_MAX_M) / (CLIMB_HIGH_MAX_M - CLIMB_MID_MAX_M));
  return { kind: 'climb_high', duration: lerp(1.04, 1.34, t) };
}

/**
 * Pure, zero-GC spring-damper climb physics state layered on top of
 * `computeCharacterClimbPoseInPlace` — mirroring `locomotionDynamics.ts` and `characterJumpPose.ts`.
 */
export interface ClimbDynamicsState {
  initialized: boolean;
  timeSec: number;
  climbCount: number;
  prevKind: ClimbKind | null;
  prevPhase: 'approach' | 'reach' | 'pull' | 'settle' | null;

  hipDrop: number;
  hipDropVel: number;
  torsoPitch: number;
  torsoPitchVel: number;
  weightRoll: number;
  weightRollVel: number;

  headLagPitch: number;
  headLagPitchVel: number;
  headLagRoll: number;
  headLagRollVel: number;
  headLagYaw: number;
  headLagYawVel: number;

  armLag: number;
  armLagVel: number;
  armFlare: number;
  armFlareVel: number;

  breathWave: number;
  microAsym: number;
  effort01: number;
}

export function createClimbDynamicsState(): ClimbDynamicsState {
  return {
    initialized: false,
    timeSec: 0,
    climbCount: 0,
    prevKind: null,
    prevPhase: null,

    hipDrop: 0,
    hipDropVel: 0,
    torsoPitch: 0,
    torsoPitchVel: 0,
    weightRoll: 0,
    weightRollVel: 0,

    headLagPitch: 0,
    headLagPitchVel: 0,
    headLagRoll: 0,
    headLagRollVel: 0,
    headLagYaw: 0,
    headLagYawVel: 0,

    armLag: 0,
    armLagVel: 0,
    armFlare: 0,
    armFlareVel: 0,

    breathWave: 0,
    microAsym: 0,
    effort01: 0,
  };
}

export function resetClimbDynamicsState(state: ClimbDynamicsState): void {
  state.initialized = false;
  state.prevKind = null;
  state.prevPhase = null;

  state.hipDrop = 0;
  state.hipDropVel = 0;
  state.torsoPitch = 0;
  state.torsoPitchVel = 0;
  state.weightRoll = 0;
  state.weightRollVel = 0;

  state.headLagPitch = 0;
  state.headLagPitchVel = 0;
  state.headLagRoll = 0;
  state.headLagRollVel = 0;
  state.headLagYaw = 0;
  state.headLagYawVel = 0;

  state.armLag = 0;
  state.armLagVel = 0;
  state.armFlare = 0;
  state.armFlareVel = 0;

  state.breathWave = 0;
  state.microAsym = 0;
  state.effort01 = 0;
}

function getClimbPhaseTag(climb: ClimbState): {
  phase: 'approach' | 'reach' | 'pull' | 'settle';
  pRaw: number;
  approachEnd: number;
  c: number;
} {
  const pRaw = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  const approachEnd = clamp(climb.approachEndT ?? 0, 0, 0.44);
  if (approachEnd > 0.001 && pRaw < approachEnd) {
    return { phase: 'approach', pRaw, approachEnd, c: 0 };
  }
  const c = approachEnd < 0.999 ? clamp01((pRaw - approachEnd) / (1 - approachEnd)) : 1;
  if (c < 0.28) return { phase: 'reach', pRaw, approachEnd, c };
  if (c < 0.74) return { phase: 'pull', pRaw, approachEnd, c };
  return { phase: 'settle', pRaw, approachEnd, c };
}

/**
 * Advances the secondary spring-damper climb dynamics for one simulation step.
 * Scales seamlessly with slow-mo because callers pass `frameSimDt`.
 */
export function stepClimbDynamics(
  state: ClimbDynamicsState,
  climb: ClimbState,
  rawDt: number
): ClimbDynamicsState {
  if (!(rawDt > 0) || !Number.isFinite(rawDt)) {
    return state;
  }
  const dt = Math.min(rawDt, 0.05);
  const { phase, c } = getClimbPhaseTag(climb);
  const safeHeightDelta = Number.isFinite(climb.heightDeltaM)
    ? climb.heightDeltaM
    : Math.max(0, climb.endY - climb.startY);
  const heightNorm = clamp01(
    (safeHeightDelta - CLIMB_MIN_HEIGHT_M) / (CLIMB_HIGH_MAX_M - CLIMB_MIN_HEIGHT_M)
  );
  const lead = climb.leadSide > 0 ? 1 : -1;

  if (!state.initialized) {
    state.initialized = true;
    state.climbCount += 1;
    state.prevKind = climb.kind;
    state.prevPhase = phase;
    state.hipDropVel -= 0.14 + 0.12 * heightNorm;
  }

  state.timeSec += dt;

  // Phase transition impulses give real physical weight at plant, heave, and top-out settle
  if (phase !== state.prevPhase) {
    if (phase === 'reach') {
      // Foot plants & knees absorb before reaching/loading onto the ledge
      state.hipDropVel -= 0.26 + 0.20 * heightNorm;
      state.torsoPitchVel -= 0.28 + 0.18 * heightNorm;
      state.headLagPitchVel += 0.22;
      state.armLagVel -= 0.18;
    } else if (phase === 'pull') {
      // Upward hoist / push-off momentum
      state.hipDropVel += 0.16 + 0.14 * heightNorm;
      state.torsoPitchVel -= 0.24;
      state.weightRollVel += lead * (0.28 + 0.16 * heightNorm);
      state.armFlareVel += 0.24;
    } else if (phase === 'settle') {
      // Weight lands softly on top foot and rebounds to calm upright stance
      state.hipDropVel -= 0.28 + 0.18 * heightNorm;
      state.torsoPitchVel += 0.18;
      state.headLagPitchVel -= 0.16;
    }
    state.prevPhase = phase;
  }

  // Organic breathing & subtle micro-asymmetry (so repeated climbs never feel robotic)
  const effortTarget =
    phase === 'approach'
      ? 0.25
      : phase === 'reach'
        ? 0.55 + 0.25 * heightNorm
        : phase === 'pull'
          ? 0.85 + 0.15 * heightNorm
          : (1 - smootherstep01((c - 0.74) / 0.26)) * 0.65;
  state.effort01 += (effortTarget - state.effort01) * (1 - Math.exp(-6.5 * dt));

  const t = state.timeSec + state.climbCount * 1.97;
  state.breathWave = Math.sin(t * (2.4 + 2.2 * state.effort01)) * (0.35 + 0.65 * state.effort01);
  state.microAsym = Math.sin(t * 1.15) * 0.6 + Math.cos(t * 2.05) * 0.4;

  // Target secondary offsets (deliberately gentle & overdamped so motion feels heavy and fluid)
  const headingDiff =
    climb.startHeading !== undefined ? wrapAngleRad(climb.heading - climb.startHeading) : 0;
  const turnLookTarget =
    phase === 'approach' ? clamp(-headingDiff * 0.42, -0.34, 0.34) : 0;
  const targetHipDrop =
    phase === 'pull'
      ? -0.025 * Math.sin(clamp01((c - 0.28) / 0.46) * Math.PI) * (0.5 + 0.5 * heightNorm)
      : 0;
  const targetTorsoPitch =
    phase === 'approach'
      ? -0.03 * state.breathWave * 0.4
      : phase === 'pull'
        ? -0.045 * heightNorm
        : -0.015 * state.breathWave;
  const targetRoll =
    phase === 'pull'
      ? lead * 0.042 * (0.45 + 0.55 * heightNorm) + state.microAsym * 0.014
      : state.microAsym * 0.010 * state.effort01;
  const targetHeadPitch =
    phase === 'approach'
      ? 0.08 + 0.14 * heightNorm
      : phase === 'reach'
        ? 0.10 + 0.14 * heightNorm
        : phase === 'pull'
          ? -state.torsoPitch * 0.72 + 0.05
          : -state.torsoPitch * 0.75;
  const targetHeadRoll = -state.weightRoll * 0.72;
  const targetArmLag =
    phase === 'reach' ? -0.04 : phase === 'pull' ? 0.05 : 0;
  const targetFlare =
    phase === 'pull' ? 0.055 * (0.4 + 0.6 * heightNorm) : 0;

  const [nd, ndv] = stepSpring(state.hipDrop, state.hipDropVel, targetHipDrop, 118, 19.0, dt);
  state.hipDrop = clamp(nd, -0.032, 0.022);
  state.hipDropVel = clamp(ndv, -1.6, 1.6);

  const [np, npv] = stepSpring(state.torsoPitch, state.torsoPitchVel, targetTorsoPitch, 96, 17.5, dt);
  state.torsoPitch = clamp(np, -0.075, 0.055);
  state.torsoPitchVel = clamp(npv, -2.0, 2.0);

  const [nr, nrv] = stepSpring(state.weightRoll, state.weightRollVel, targetRoll, 90, 16.5, dt);
  state.weightRoll = clamp(nr, -0.08, 0.08);
  state.weightRollVel = clamp(nrv, -2.2, 2.2);

  const [nhp, nhpv] = stepSpring(state.headLagPitch, state.headLagPitchVel, targetHeadPitch, 108, 17.0, dt);
  state.headLagPitch = clamp(nhp, -0.18, 0.20);
  state.headLagPitchVel = clamp(nhpv, -3.0, 3.0);

  const [nhr, nhrv] = stepSpring(state.headLagRoll, state.headLagRollVel, targetHeadRoll, 100, 16.5, dt);
  state.headLagRoll = clamp(nhr, -0.10, 0.10);
  state.headLagRollVel = clamp(nhrv, -2.6, 2.6);

  const [nhy, nhyv] = stepSpring(state.headLagYaw, state.headLagYawVel, turnLookTarget, 100, 16.5, dt);
  state.headLagYaw = clamp(nhy, -0.32, 0.32);
  state.headLagYawVel = clamp(nhyv, -3.4, 3.4);

  const [nal, nalv] = stepSpring(state.armLag, state.armLagVel, targetArmLag, 102, 17.2, dt);
  state.armLag = clamp(nal, -0.06, 0.06);
  state.armLagVel = clamp(nalv, -2.0, 2.0);

  const [naf, nafv] = stepSpring(state.armFlare, state.armFlareVel, targetFlare, 88, 16.0, dt);
  state.armFlare = clamp(naf, 0, 0.08);
  state.armFlareVel = clamp(nafv, -1.8, 1.8);

  return state;
}

/**
 * Layers snappy secondary spring-damper climb physics (weight dips, lateral shift, horizon-stabilized
 * head lag, ledge look-ahead & subtle breathing) smoothly onto an IK-anchored climb pose.
 * Arm lag is strongly damped for hand-anchored climbs so palms stay locked on the ledge edge.
 */
export function applyClimbDynamicsToPose(
  pose: CharacterRunPoseOutput,
  climb: ClimbState,
  state: ClimbDynamicsState | undefined
): CharacterRunPoseOutput {
  if (!state || !state.initialized) return pose;
  const pRaw = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  // Gently fade secondary offsets to zero in the final settle frames so handoff to idle/walk is seamless
  const endFade = 1 - smootherstep01((pRaw - 0.80) / 0.20);
  if (endFade <= 1e-4) return pose;

  const isHandAnchored = climb.kind !== 'step_up';
  // Compute instantaneous limb-lock attenuation so spring torso/arm wobble never pulls
  // planted palms or feet visibly off solid concrete/steel during peak weight-bearing phases.
  const cNorm =
    (climb.approachEndT ?? 0) < 0.999
      ? clamp01((pRaw - (climb.approachEndT ?? 0)) / (1 - (climb.approachEndT ?? 0)))
      : 1;
  const peakHandLock =
    isHandAnchored && cNorm > 0.14 && cNorm < 0.72
      ? Math.sin(clamp01((cNorm - 0.14) / 0.58) * Math.PI)
      : 0;
  const torsoLockDamp = 1 - 0.55 * peakHandLock;
  const armScale = isHandAnchored ? lerp(0.18, 0.03, peakHandLock) : 0.65;
  const hipScale = isHandAnchored ? 0.58 : 0.80;

  pose.bodyPosY = clamp(pose.bodyPosY + state.hipDrop * hipScale * endFade, -0.115, 0.04);
  pose.bodyRotZ += (state.torsoPitch - state.breathWave * 0.007) * torsoLockDamp * endFade;
  pose.bodyRotX += state.weightRoll * torsoLockDamp * endFade;
  pose.bodyRotY += state.microAsym * 0.012 * torsoLockDamp * endFade;

  pose.headRotZ += state.headLagPitch * endFade;
  pose.headRotX += state.headLagRoll * endFade;
  pose.headRotY += state.headLagYaw * endFade;

  pose.armLRotZ += (state.armLag + state.breathWave * 0.010) * armScale * endFade;
  pose.armRRotZ += (state.armLag * 0.94 - state.breathWave * 0.008) * armScale * endFade;
  pose.armLRotX += state.armFlare * armScale * endFade;
  pose.armRRotX -= state.armFlare * armScale * endFade;
  return pose;
}

/**
 * Returns true if a static collider represents a solid object the player can
 * reasonably climb and stand on (excludes thin poles, lamps, tree trunks, iron fences).
 */
export function isColliderClimbable(col: StaticCollider): boolean {
  if (col.height === undefined || !Number.isFinite(col.height) || col.height <= 0) {
    return false;
  }
  if (col.kind === 'circle' && col.radius < 0.38) {
    return false;
  }
  const id = col.id;
  if (
    id.includes('-lamp-') ||
    id.includes('-tree-') ||
    id.includes('-gazebo-col-') ||
    id.includes('-pool-fence-') ||
    id.includes('-eastfence-')
  ) {
    return false;
  }
  return true;
}

export function isPointInsideCollider(
  col: StaticCollider,
  x: number,
  z: number,
  margin = 0
): boolean {
  if (col.kind === 'circle') {
    const dx = x - col.x;
    const dz = z - col.z;
    const r = col.radius + margin;
    return dx * dx + dz * dz <= r * r;
  }
  if (col.kind === 'box') {
    return (
      Math.abs(x - col.x) <= col.halfW + margin &&
      Math.abs(z - col.z) <= col.halfD + margin
    );
  }
  // Poly: bounding circle reject + ray-cast parity
  const bdx = x - col.x;
  const bdz = z - col.z;
  const maxR = col.radius + margin;
  if (bdx * bdx + bdz * bdz > maxR * maxR) return false;
  const pts = col.pts;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const bx = pts[i][0];
    const bz = pts[i][1];
    if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) {
      inside = !inside;
    }
  }
  return inside;
}

export function resolveColliderWorldTopY(
  col: StaticCollider,
  refY: number | undefined,
  surfaceHeightFn: (px: number, pz: number, refY?: number) => number = surfaceHeightAtXZ
): number {
  const h = col.height ?? 10;
  // Sloped concrete planters in Parque Principal anchor their flat rendered top rim
  // to the HIGHEST of their 4 ground corners (`baseY = max(corners) + 0.54`).
  if (col.id.includes('-parque-planter-')) {
    let maxBaseY = -Infinity;
    if (col.kind === 'poly') {
      for (let i = 0; i < col.pts.length; i++) {
        const cy = surfaceHeightFn(col.pts[i][0], col.pts[i][1], refY);
        if (cy > maxBaseY) maxBaseY = cy;
      }
    } else if (col.kind === 'box') {
      const x0 = col.x - col.halfW;
      const x1 = col.x + col.halfW;
      const z0 = col.z - col.halfD;
      const z1 = col.z + col.halfD;
      maxBaseY = Math.max(
        surfaceHeightFn(x0, z0, refY),
        surfaceHeightFn(x1, z0, refY),
        surfaceHeightFn(x0, z1, refY),
        surfaceHeightFn(x1, z1, refY)
      );
    }
    if (Number.isFinite(maxBaseY)) {
      return maxBaseY + Math.max(0.2, h - 0.04);
    }
  }
  return surfaceHeightFn(col.x, col.z, refY) + h;
}

export function getColliderWorldTopY(col: StaticCollider, refY?: number): number {
  return resolveColliderWorldTopY(col, refY, surfaceHeightAtXZ);
}

/**
 * Bisects along the approach ray `[0, hitDist]` to locate the EXACT outer wall face
 * of `col` within ~1 mm (instead of placing `ledgeX/Z` deep inside solid geometry).
 */
function findExactColliderEntryPoint(
  col: StaticCollider,
  startX: number,
  startZ: number,
  dx: number,
  dz: number,
  hitDist: number
): [number, number] {
  let lo = 0;
  let hi = hitDist;
  if (isPointInsideCollider(col, startX, startZ, 0.005)) {
    return [startX, startZ];
  }
  for (let iter = 0; iter < 10; iter++) {
    const mid = (lo + hi) * 0.5;
    if (isPointInsideCollider(col, startX + dx * mid, startZ + dz * mid, 0.005)) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return [startX + dx * hi, startZ + dz * hi];
}

/**
 * Check if a vehicle is currently upright and eligible to be climbed/stood on.
 */
export function isVehicleStandable(v: Vehicle): boolean {
  if (Math.abs(v.bodyRoll ?? 0) > 0.58 || Math.abs(v.bodyPitch ?? 0) > 0.58) {
    return false;
  }
  if (isMotoKind(v.kind) && Math.abs(v.fallAngle ?? 0) > 0.48) {
    return false;
  }
  return true;
}

/**
 * Exact world-space top surface Y of vehicle `v` at local coordinates `(localF, localR)`
 * (in world meters relative to vehicle center along heading / right axis).
 * Returns `null` if the point lies outside the vehicle's standable footprint.
 */
export function getVehicleTopYAtLocal(
  v: Vehicle,
  localF: number,
  localR: number,
  edgeMarginM = 0.08
): number | null {
  if (!isVehicleStandable(v)) return null;
  const halfL = v.lengthM * 0.5 * ENTITY_SCALE;
  const halfW = v.widthM * 0.5 * ENTITY_SCALE;
  if (Math.abs(localF) > halfL + edgeMarginM || Math.abs(localR) > halfW + edgeMarginM) {
    return null;
  }

  const vx = lngToX(v.lng);
  const vz = latToZ(v.lat);
  const baseY =
    v.bodyY !== undefined && Number.isFinite(v.bodyY)
      ? v.bodyY
      : surfaceHeightAtXZ(vx, vz) + (v.verticalY ?? 0);

  const spec = getVehicleCabinBallisticSpec(v.kind);
  if (isMotoKind(v.kind)) {
    return baseY + spec.beltY * ENTITY_SCALE;
  }

  const uF = localF / ENTITY_SCALE;
  const uR = localR / ENTITY_SCALE;
  const onRoof =
    uF >= spec.roofBackX - 0.14 &&
    uF <= spec.roofFrontX + 0.14 &&
    Math.abs(uR) <= spec.halfCabW + 0.14;
  return baseY + (onRoof ? spec.roofY : spec.beltY) * ENTITY_SCALE;
}

/**
 * Exact world-space top surface Y of vehicle `v` at world point `(x, z)`.
 */
export function getVehicleTopYAtWorldXZ(
  v: Vehicle,
  x: number,
  z: number,
  edgeMarginM = 0.08
): number | null {
  const vx = lngToX(v.lng);
  const vz = latToZ(v.lat);
  const dx = x - vx;
  const dz = z - vz;
  if (Math.abs(dx) > 6.5 || Math.abs(dz) > 6.5) return null;
  const fx = Math.cos(v.heading);
  const fz = Math.sin(v.heading);
  const rx = -fz;
  const rz = fx;
  const localF = dx * fx + dz * fz;
  const localR = dx * rx + dz * rz;
  return getVehicleTopYAtLocal(v, localF, localR, edgeMarginM);
}

/**
 * Zero-GC query for the highest elevated standable surface (vehicle hood/trunk/roof
 * or climbable static collider) directly beneath world point `(x, z)`.
 */
export function queryElevatedSupportInPlace(
  x: number,
  z: number,
  baseSurfY: number,
  feetY: number,
  vehicles: ReadonlyArray<Vehicle> | undefined,
  out: ElevatedSupportSample,
  surfaceHeightFn: (px: number, pz: number, refY?: number) => number = surfaceHeightAtXZ
): ElevatedSupportSample {
  let bestTopY = -Infinity;
  let bestVehId: string | null = null;
  let bestColId: string | null = null;
  const snapTol = 0.34;

  if (vehicles && vehicles.length > 0) {
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (v.occupiedBy === 'player') continue;
      const topY = getVehicleTopYAtWorldXZ(v, x, z, 0.16);
      if (topY === null) continue;
      if (topY > baseSurfY + 0.12 && feetY >= topY - snapTol && topY > bestTopY) {
        bestTopY = topY;
        bestVehId = v.id;
        bestColId = null;
      }
    }
  }

  const nearby = queryStaticCollidersNear(x, z, 2.2);
  for (let i = 0; i < nearby.length; i++) {
    const col = nearby[i];
    if (!isColliderClimbable(col)) continue;
    if (!isPointInsideCollider(col, x, z, 0.16)) continue;
    const topY = resolveColliderWorldTopY(col, feetY, surfaceHeightFn);
    if (topY > baseSurfY + 0.16 && feetY >= topY - snapTol && topY > bestTopY) {
      bestTopY = topY;
      bestVehId = null;
      bestColId = col.id;
    }
  }

  if (bestTopY > -Infinity) {
    out.found = true;
    out.topY = bestTopY;
    out.vehicleId = bestVehId;
    out.colliderId = bestColId;
  } else {
    out.found = false;
    out.topY = baseSurfY;
    out.vehicleId = null;
    out.colliderId = null;
  }
  return out;
}

export interface DetectClimbParams {
  x: number;
  z: number;
  feetY: number;
  dirX: number;
  dirZ: number;
  airborne: boolean;
  leadSide: 1 | -1;
  vehicles?: ReadonlyArray<Vehicle>;
  excludeVehicleId?: string | null;
  surfaceHeightFn?: (px: number, pz: number, refY?: number) => number;
  /** Optional current facing heading (rad) so approach phase smoothly squares up to the ledge */
  currentHeading?: number;
  /** Optional entry ground speed (m/s) for seamless walk-to-climb pacing */
  entrySpeed?: number;
  /** Optional entry walk cycle phase (rad) so approach strides continue the live gait */
  entryWalkPhase?: number;
}

/**
 * Computes the outward horizontal normal pointing away from a static collider face
 * closest to world point `(px, pz)`.
 */
function resolveColliderOutwardNormal(
  col: StaticCollider,
  px: number,
  pz: number,
  fallbackNx: number,
  fallbackNz: number
): [number, number] {
  if (col.kind === 'circle') {
    const dx = px - col.x;
    const dz = pz - col.z;
    const len = Math.hypot(dx, dz);
    return len > 1e-4 ? [dx / len, dz / len] : [fallbackNx, fallbackNz];
  }
  if (col.kind === 'box') {
    const dx = px - col.x;
    const dz = pz - col.z;
    const relX = col.halfW > 1e-4 ? Math.abs(dx) / col.halfW : 0;
    const relZ = col.halfD > 1e-4 ? Math.abs(dz) / col.halfD : 0;
    if (relX >= relZ) {
      return [dx >= 0 ? 1 : -1, 0];
    }
    return [0, dz >= 0 ? 1 : -1];
  }
  // Polygon collider: nearest segment outward normal
  const pts = col.pts;
  let bestDistSq = Infinity;
  let bestNx = fallbackNx;
  let bestNz = fallbackNz;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const bx = pts[i][0];
    const bz = pts[i][1];
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    const t = lenSq > 1e-6 ? clamp01(((px - ax) * abx + (pz - az) * abz) / lenSq) : 0;
    const cx = ax + abx * t;
    const cz = az + abz * t;
    const ex = px - cx;
    const ez = pz - cz;
    const dSq = ex * ex + ez * ez;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      const segLen = Math.sqrt(lenSq) || 1;
      let nx = abz / segLen;
      let nz = -abx / segLen;
      // Ensure normal points away from collider centroid
      if (nx * (cx - col.x) + nz * (cz - col.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      bestNx = nx;
      bestNz = nz;
    }
  }
  return [bestNx, bestNz];
}

/**
 * Computes a clean grounded approach/plant waypoint in front of a ledge, the heading
 * facing squarely into the obstacle, and the extra walk-up + turn duration fraction.
 */
function buildClimbPathfinding(params: {
  startX: number;
  startY: number;
  startZ: number;
  ledgeX: number;
  ledgeZ: number;
  normalX: number;
  normalZ: number;
  startHeading: number;
  entrySpeed: number;
  airborne: boolean;
  baseDuration: number;
  standoffM: number;
  surfaceHeightFn: (px: number, pz: number, refY?: number) => number;
}): {
  approachX: number;
  approachY: number;
  approachZ: number;
  climbHeading: number;
  approachEndT: number;
  totalDuration: number;
} {
  const {
    startX,
    startY,
    startZ,
    ledgeX,
    ledgeZ,
    normalX,
    normalZ,
    startHeading,
    entrySpeed,
    airborne,
    baseDuration,
    standoffM,
    surfaceHeightFn,
  } = params;

  const nLen = Math.hypot(normalX, normalZ) || 1;
  const nx = normalX / nLen;
  const nz = normalZ / nLen;
  const climbHeading = Math.atan2(-nz, -nx);

  if (airborne) {
    return {
      approachX: startX,
      approachY: startY,
      approachZ: startZ,
      climbHeading,
      approachEndT: 0,
      totalDuration: baseDuration,
    };
  }

  // Place the plant point cleanly outside the ledge face along its outward normal
  const targetAppX = ledgeX + nx * standoffM;
  const targetAppZ = ledgeZ + nz * standoffM;
  const distToStart = Math.hypot(targetAppX - startX, targetAppZ - startZ);
  const startOutward = (startX - ledgeX) * nx + (startZ - ledgeZ) * nz;
  // Always square up to the exact standoff distance unless already overlapping past the rim
  const useApproachPoint = startOutward > 0.06 && distToStart > 0.04;

  const approachX = useApproachPoint ? targetAppX : startX;
  const approachZ = useApproachPoint ? targetAppZ : startZ;
  const appSurfY = surfaceHeightFn(approachX, approachZ, startY);
  const approachY = Math.abs(appSurfY - startY) <= 0.38 ? appSurfY : startY;

  const walkDist = Math.hypot(approachX - startX, approachZ - startZ);
  const turnAngle = Math.abs(wrapAngleRad(climbHeading - startHeading));
  // Crisp, athletic approach & square-up pacing (~3.0–5.2 m/s) so climbs feel immediately responsive
  const walkSpeed = clamp(entrySpeed > 1.5 ? entrySpeed * 0.92 : 3.4, 3.0, 5.2);
  const walkTime = walkDist > 0.04 ? walkDist / walkSpeed : 0;
  const turnTime = turnAngle > 0.08 ? (turnAngle / Math.PI) * 0.24 : 0;
  const rawApproachDur = Math.max(walkTime, turnTime) + (walkDist > 0.06 || turnAngle > 0.14 ? 0.04 : 0);
  const approachDur = rawApproachDur > 0.03 ? clamp(rawApproachDur, 0.09, 0.28) : 0;

  const totalDuration = baseDuration + approachDur;
  const approachEndT = approachDur > 0 ? clamp(approachDur / totalDuration, 0, 0.34) : 0;

  return {
    approachX,
    approachY,
    approachZ,
    climbHeading,
    approachEndT,
    totalDuration,
  };
}

/**
 * Probes ahead along `(dirX, dirZ)` for a climbable vehicle, static collider (wall,
 * planter, bench, fountain, sign, low building), or terrain ledge.
 * Computes an explicit outward face normal and grounded approach waypoint so climbs
 * visibly walk/turn up to the ledge edge before vaulting or pulling up.
 */
export function detectClimbTarget(params: DetectClimbParams): ClimbState | null {
  const {
    x,
    z,
    feetY,
    airborne,
    leadSide,
    vehicles,
    excludeVehicleId,
    surfaceHeightFn = surfaceHeightAtXZ,
    entrySpeed = 0,
    entryWalkPhase = 0,
  } = params;
  const dirLen = Math.hypot(params.dirX, params.dirZ);
  if (dirLen < 1e-4) return null;
  const dx = params.dirX / dirLen;
  const dz = params.dirZ / dirLen;
  const heading = Math.atan2(dz, dx);
  const startHeading = params.currentHeading ?? heading;

  let bestState: ClimbState | null = null;
  let bestScore = Infinity;

  // 1) Probe vehicles ahead (hood, trunk, roof, bus roof if elevated enough)
  if (vehicles && vehicles.length > 0) {
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (v.id === excludeVehicleId || v.occupiedBy === 'player') continue;
      if (!isVehicleStandable(v)) continue;
      const vSpd = Math.hypot(v.speed, v.lateralSpeed);
      if (vSpd > CLIMB_MAX_VEHICLE_SPEED_MPS) continue;

      const vx = lngToX(v.lng);
      const vz = latToZ(v.lat);
      if (Math.abs(x - vx) > 7.0 || Math.abs(z - vz) > 7.0) continue;

      const fx = Math.cos(v.heading);
      const fz = Math.sin(v.heading);
      const rx = -fz;
      const rz = fx;
      const baseY =
        v.bodyY !== undefined && Number.isFinite(v.bodyY)
          ? v.bodyY
          : surfaceHeightFn(vx, vz) + (v.verticalY ?? 0);
      const halfL = v.lengthM * 0.5 * ENTITY_SCALE;
      const halfW = v.widthM * 0.5 * ENTITY_SCALE;

      for (let p = 0; p < _probeDists.length; p++) {
        const dist = _probeDists[p];
        const px = x + dx * dist;
        const pz = z + dz * dist;
        const localF = (px - vx) * fx + (pz - vz) * fz;
        const localR = (px - vx) * rx + (pz - vz) * rz;
        if (Math.abs(localF) > halfL + 0.04 || Math.abs(localR) > halfW + 0.04) {
          continue;
        }

        const spec = getVehicleCabinBallisticSpec(v.kind);
        let topY = getVehicleTopYAtLocal(v, localF, localR, 0.06);
        if (topY === null) break;
        // When approaching a car/SUV/bus from the SIDE beside the cabin (not from the front hood
        // or rear trunk), climb directly onto the cabin roof instead of landing on the door sill.
        if (!isMotoKind(v.kind)) {
          const hitUF = localF / ENTITY_SCALE;
          const hitUR = localR / ENTITY_SCALE;
          const fromSide = Math.abs(dx * rx + dz * rz) > Math.abs(dx * fx + dz * fz);
          if (
            fromSide &&
            hitUF >= spec.roofBackX - 0.16 &&
            hitUF <= spec.roofFrontX + 0.16 &&
            Math.abs(hitUR) > spec.halfCabW * 0.85
          ) {
            topY = baseY + spec.roofY * ENTITY_SCALE;
          }
        }
        const worldDelta = topY - feetY;
        const relH = worldDelta / ENTITY_SCALE;
        const cls = classifyClimbHeight(relH, airborne);
        if (!cls) {
          // Hit this vehicle face first, and it is either too low (already on it) or too tall (e.g. bus from ground)
          if (relH > CLIMB_MIN_HEIGHT_M) {
            break;
          }
          continue;
        }

        // Compute clean landing spot slightly inside the hit surface
        const endDist = dist + (isMotoKind(v.kind) ? 0.14 : 0.34);
        const rawEndX = x + dx * endDist;
        const rawEndZ = z + dz * endDist;
        let endLocalF = clamp((rawEndX - vx) * fx + (rawEndZ - vz) * fz, -(halfL - 0.18), halfL - 0.18);
        let endLocalR = clamp((rawEndX - vx) * rx + (rawEndZ - vz) * rz, -(halfW - 0.18), halfW - 0.18);

        // If landing onto cabin roof, keep feet nicely inside roof rails
        if (!isMotoKind(v.kind)) {
          const hitTopIsRoof = topY >= baseY + (spec.roofY - 0.1) * ENTITY_SCALE;
          if (hitTopIsRoof) {
            const minRF = (spec.roofBackX + 0.18) * ENTITY_SCALE;
            const maxRF = (spec.roofFrontX - 0.18) * ENTITY_SCALE;
            const maxRR = Math.max(0.18, (spec.halfCabW - 0.14) * ENTITY_SCALE);
            if (minRF <= maxRF) endLocalF = clamp(endLocalF, minRF, maxRF);
            endLocalR = clamp(endLocalR, -maxRR, maxRR);
          } else {
            // Hood / trunk: don't poke end point through windshield into cabin wall
            const cabBack = spec.cabBackX * ENTITY_SCALE;
            const cabFront = spec.cabFrontX * ENTITY_SCALE;
            if (endLocalF > cabFront - 0.08 && endLocalF < cabFront + 0.32) {
              endLocalF = Math.min(halfL - 0.18, cabFront + 0.18);
            } else if (endLocalF < cabBack + 0.08 && endLocalF > cabBack - 0.32) {
              endLocalF = Math.max(-(halfL - 0.18), cabBack - 0.18);
            }
          }
        }

        const ledgeLocalF = clamp(localF, -halfL, halfL);
        const ledgeLocalR = clamp(localR, -halfW, halfW);
        const ledgeX = vx + fx * ledgeLocalF + rx * ledgeLocalR;
        const ledgeZ = vz + fz * ledgeLocalF + rz * ledgeLocalR;
        const endX = vx + fx * endLocalF + rx * endLocalR;
        const endZ = vz + fz * endLocalF + rz * endLocalR;

        // Outward face normal from the vehicle side the player is approaching
        const relStartF = (x - vx) * fx + (z - vz) * fz;
        const relStartR = (x - vx) * rx + (z - vz) * rz;
        const normF = halfL > 1e-4 ? Math.abs(relStartF) / halfL : 0;
        const normR = halfW > 1e-4 ? Math.abs(relStartR) / halfW : 0;
        const vehNx = normF >= normR ? (relStartF >= 0 ? fx : -fx) : (relStartR >= 0 ? rx : -rx);
        const vehNz = normF >= normR ? (relStartF >= 0 ? fz : -fz) : (relStartR >= 0 ? rz : -rz);

        const standoffM = isMotoKind(v.kind)
          ? 0.44
          : cls.kind === 'step_up'
            ? 0.48
            : cls.kind === 'vault_low'
              ? 0.56
              : 0.62;
        const pf = buildClimbPathfinding({
          startX: x,
          startY: feetY,
          startZ: z,
          ledgeX,
          ledgeZ,
          normalX: vehNx,
          normalZ: vehNz,
          startHeading,
          entrySpeed,
          airborne,
          baseDuration: cls.duration,
          standoffM,
          surfaceHeightFn,
        });
        const appLocalF = (pf.approachX - vx) * fx + (pf.approachZ - vz) * fz;
        const appLocalR = (pf.approachX - vx) * rx + (pf.approachZ - vz) * rz;

        const score = dist + relH * 0.12;
        if (score < bestScore) {
          bestScore = score;
          bestState = {
            kind: cls.kind,
            targetType: 'vehicle',
            targetVehicleId: v.id,
            vehLocalStartF: relStartF,
            vehLocalStartR: relStartR,
            vehLocalApproachF: appLocalF,
            vehLocalApproachR: appLocalR,
            vehLocalLedgeF: ledgeLocalF,
            vehLocalLedgeR: ledgeLocalR,
            vehLocalEndF: endLocalF,
            vehLocalEndR: endLocalR,
            vehLastX: vx,
            vehLastZ: vz,
            vehLastY: baseY,
            startX: x,
            startY: feetY,
            startZ: z,
            approachX: pf.approachX,
            approachY: pf.approachY,
            approachZ: pf.approachZ,
            approachEndT: pf.approachEndT,
            ledgeNormalX: vehNx,
            ledgeNormalZ: vehNz,
            ledgeX,
            ledgeY: topY,
            ledgeZ,
            endX,
            endY: topY,
            endZ,
            startHeading,
            entrySpeed,
            entryWalkPhase,
            startedAirborne: airborne,
            heading: pf.climbHeading,
            heightDeltaM: relH,
            worldHeightDeltaM: worldDelta,
            leadSide,
            elapsed: 0,
            duration: pf.totalDuration,
          };
        }
        break;
      }
    }
  }

  // 2) Probe static colliders ahead (planters, benches, walls, fountain, Caldas sign, low buildings)
  const nearbyCols = queryStaticCollidersNear(x + dx * 0.75, z + dz * 0.75, 2.2);
  if (nearbyCols.length > 0) {
    for (let i = 0; i < nearbyCols.length; i++) {
      const col = nearbyCols[i];
      if (!isColliderClimbable(col)) continue;
      // Skip if already standing inside/on this collider at or above its top
      const topY = resolveColliderWorldTopY(col, feetY, surfaceHeightFn);
      if (isPointInsideCollider(col, x, z, 0.02) && feetY >= topY - 0.25) continue;

      for (let p = 0; p < _probeDists.length; p++) {
        const dist = _probeDists[p];
        const px = x + dx * dist;
        const pz = z + dz * dist;
        if (!isPointInsideCollider(col, px, pz, 0.02)) continue;

        const worldDelta = topY - feetY;
        const relH = worldDelta / ENTITY_SCALE;
        const cls = classifyClimbHeight(relH, airborne);
        if (!cls) {
          break;
        }

        // Exact outer wall face point via bisection (never buried inside concrete!)
        const [edgeX, edgeZ] = findExactColliderEntryPoint(col, x, z, dx, dz, dist);
        const [colNx, colNz] = resolveColliderOutwardNormal(col, edgeX, edgeZ, -dx, -dz);
        // Step straight inward along -normal from the exact rim so landing feet stand safely on top
        const inX = -colNx;
        const inZ = -colNz;
        let endX = edgeX + inX * 0.44;
        let endZ = edgeZ + inZ * 0.44;
        if (!isPointInsideCollider(col, endX, endZ, -0.04)) {
          endX = edgeX + inX * 0.22;
          endZ = edgeZ + inZ * 0.22;
        }
        // Reject if another much taller collider blocks the landing spot
        let blockedAtEnd = false;
        for (let j = 0; j < nearbyCols.length; j++) {
          const other = nearbyCols[j];
          if (other.id === col.id) continue;
          if (!isPointInsideCollider(other, endX, endZ, 0.15)) continue;
          const otherTopY = resolveColliderWorldTopY(other, topY, surfaceHeightFn);
          if (otherTopY > topY + 0.55) {
            blockedAtEnd = true;
            break;
          }
        }
        if (blockedAtEnd) break;

        // Generous clearance outside the exact wall face so bent knees, torso, and head NEVER clip
        const standoffM =
          cls.kind === 'step_up'
            ? 0.48
            : cls.kind === 'vault_low'
              ? 0.58
              : cls.kind === 'climb_mid'
                ? 0.64
                : 0.68;
        const pf = buildClimbPathfinding({
          startX: x,
          startY: feetY,
          startZ: z,
          ledgeX: edgeX,
          ledgeZ: edgeZ,
          normalX: colNx,
          normalZ: colNz,
          startHeading,
          entrySpeed,
          airborne,
          baseDuration: cls.duration,
          standoffM,
          surfaceHeightFn,
        });

        const score = Math.hypot(edgeX - x, edgeZ - z) + relH * 0.14;
        if (score < bestScore) {
          bestScore = score;
          bestState = {
            kind: cls.kind,
            targetType: 'collider',
            targetColliderId: col.id,
            startX: x,
            startY: feetY,
            startZ: z,
            approachX: pf.approachX,
            approachY: pf.approachY,
            approachZ: pf.approachZ,
            approachEndT: pf.approachEndT,
            ledgeNormalX: colNx,
            ledgeNormalZ: colNz,
            ledgeX: edgeX,
            ledgeY: topY,
            ledgeZ: edgeZ,
            endX,
            endY: topY,
            endZ,
            startHeading,
            entrySpeed,
            entryWalkPhase,
            startedAirborne: airborne,
            heading: pf.climbHeading,
            heightDeltaM: relH,
            worldHeightDeltaM: worldDelta,
            leadSide,
            elapsed: 0,
            duration: pf.totalDuration,
          };
        }
        break;
      }
    }
  }

  // 3) Probe terrain/plaza ledges (retaining walls, steps, raised walkways)
  if (!bestState) {
    for (let p = 0; p < _probeDists.length; p++) {
      const dist = _probeDists[p];
      const px = x + dx * dist;
      const pz = z + dz * dist;
      const surfY = surfaceHeightFn(px, pz, feetY);
      const worldDelta = surfY - feetY;
      const relH = worldDelta / ENTITY_SCALE;
      const cls = classifyClimbHeight(relH, airborne);
      if (!cls) continue;

      const endX = x + dx * (dist + 0.36);
      const endZ = z + dz * (dist + 0.36);
      const endY = surfaceHeightFn(endX, endZ, surfY);
      if (Math.abs(endY - surfY) > 0.45) continue;

      const standoffM = cls.kind === 'step_up' ? 0.48 : cls.kind === 'vault_low' ? 0.58 : 0.64;
      const pf = buildClimbPathfinding({
        startX: x,
        startY: feetY,
        startZ: z,
        ledgeX: px,
        ledgeZ: pz,
        normalX: -dx,
        normalZ: -dz,
        startHeading,
        entrySpeed,
        airborne,
        baseDuration: cls.duration,
        standoffM,
        surfaceHeightFn,
      });

      bestState = {
        kind: cls.kind,
        targetType: 'terrain',
        startX: x,
        startY: feetY,
        startZ: z,
        approachX: pf.approachX,
        approachY: pf.approachY,
        approachZ: pf.approachZ,
        approachEndT: pf.approachEndT,
        ledgeNormalX: -dx,
        ledgeNormalZ: -dz,
        ledgeX: px,
        ledgeY: surfY,
        ledgeZ: pz,
        endX,
        endY,
        endZ,
        startHeading,
        entrySpeed,
        entryWalkPhase,
        startedAirborne: airborne,
        heading: pf.climbHeading,
        heightDeltaM: relH,
        worldHeightDeltaM: worldDelta,
        leadSide,
        elapsed: 0,
        duration: pf.totalDuration,
      };
      break;
    }
  }

  return bestState;
}

/**
 * Sample the smooth C2 pathfinding climb trajectory into `out`:
 *  1) Grounded approach & smooth heading alignment: `start -> approach`
 *  2) Vertical-first pull-up / vault along the face: `approach -> ledge`
 *  3) Smooth mantle / step-in onto top surface: `ledge -> end`
 */
export function sampleClimbTrajectoryInPlace(
  climb: ClimbState,
  out: ClimbTrajectorySample = _climbTrajScratch
): ClimbTrajectorySample {
  const pRaw = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  const approachEnd = clamp(climb.approachEndT ?? 0, 0, 0.44);
  const appX = climb.approachX ?? climb.startX;
  const appY = climb.approachY ?? climb.startY;
  const appZ = climb.approachZ ?? climb.startZ;
  const startHeading = climb.startHeading ?? climb.heading;

  // Phase 1: Grounded walk-up & smooth heading turn toward the obstacle normal
  if (approachEnd > 0.001 && pRaw < approachEnd) {
    const aT = smootherstep01(pRaw / approachEnd);
    out.x = lerp(climb.startX, appX, aT);
    out.z = lerp(climb.startZ, appZ, aT);
    out.y = lerp(climb.startY, appY, aT);
    out.heading = lerpAngleRad(startHeading, climb.heading, aT);
    out.progress01 = pRaw;
    return out;
  }

  // Normalized climb progress after approach completes
  const c = approachEnd < 0.999 ? clamp01((pRaw - approachEnd) / (1 - approachEnd)) : 1;
  // Slightly overlap end of heading turn into early reach so rotation finishes organically
  const headT =
    approachEnd > 0.001
      ? 1
      : smootherstep01(clamp01(c / 0.22));
  out.heading = approachEnd > 0.001 ? climb.heading : lerpAngleRad(startHeading, climb.heading, headT);

  // Horizontal path stays STRICTLY OUTSIDE the exact wall face until vertical height clears the rim,
  // then arcs smoothly over the lip onto the top surface (zero clipping into concrete/car sides!).
  let hX = appX;
  let hZ = appZ;
  let vertT = 0;
  let rimClearBoost = 0;

  if (climb.kind === 'step_up') {
    // LEG-BASED step-up: grounded load while lead foot plants onto the step rim (0..0.28),
    // decisive upward push-through over the bent front leg, soft settle onto endY.
    const loadX = lerp(appX, climb.ledgeX, 0.22);
    const loadZ = lerp(appZ, climb.ledgeZ, 0.22);
    const stepFwd = easeOutCubic01(clamp01((c - 0.24) / 0.56));
    hX = c < 0.24 ? lerp(appX, loadX, smoothstep01(c / 0.24)) : lerp(loadX, climb.endX, stepFwd);
    hZ = c < 0.24 ? lerp(appZ, loadZ, smoothstep01(c / 0.24)) : lerp(loadZ, climb.endZ, stepFwd);
    // Grounded while lead foot lifts & plants, strong concentric push over the bent knee, soft top settle
    if (c < 0.28) {
      vertT = 0;
    } else if (c < 0.64) {
      vertT = lerp(0, 0.78, smoothstep01((c - 0.28) / 0.36));
    } else {
      vertT = lerp(0.78, 1.0, smootherstep01((c - 0.64) / 0.22));
    }
    rimClearBoost = 0;
  } else if (climb.kind === 'vault_low') {
    // HAND-PLANT vault: grounded load into palms (0..0.19), explosive vault push over rim, crisp touchdown
    const overT = smootherstep01(clamp01((c - 0.44) / 0.42));
    const braceX = lerp(appX, climb.ledgeX, 0.12);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.12);
    hX = c < 0.44 ? lerp(appX, braceX, smoothstep01(c / 0.44)) : lerp(braceX, climb.endX, overT);
    hZ = c < 0.44 ? lerp(appZ, braceZ, smoothstep01(c / 0.44)) : lerp(braceZ, climb.endZ, overT);
    if (c < 0.19) {
      vertT = 0;
    } else if (c < 0.48) {
      // Smooth-accelerating upward vault impulse from shoulders & trailing leg push
      vertT = lerp(0, 0.86, smoothstep01((c - 0.19) / 0.29));
    } else {
      vertT = lerp(0.86, 1.0, smootherstep01((c - 0.48) / 0.20));
    }
    rimClearBoost = Math.sin(clamp01((c - 0.40) / 0.34) * Math.PI) * 0.012;
  } else if (climb.kind === 'climb_mid') {
    // HAND-GRAB + pull-up: catch dip -> muscular concentric hoist -> sticking point -> crisp mantle
    const mantleT = smootherstep01(clamp01((c - 0.56) / 0.34));
    const braceX = lerp(appX, climb.ledgeX, 0.08);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.08);
    hX = c < 0.56 ? lerp(appX, braceX, smoothstep01(c / 0.56)) : lerp(braceX, climb.endX, mantleT);
    hZ = c < 0.56 ? lerp(appZ, braceZ, smoothstep01(c / 0.56)) : lerp(braceZ, climb.endZ, mantleT);
    if (c < 0.14) {
      vertT = 0;
    } else if (c < 0.44) {
      // Concentric pull up past shoulder level (zero instant pop off the ground)
      vertT = lerp(0, 0.72, smoothstep01((c - 0.14) / 0.30));
    } else if (c < 0.60) {
      // Sticking-point transition from pull into triceps press
      vertT = lerp(0.72, 1.0, smootherstep01((c - 0.44) / 0.16));
    } else {
      vertT = 1;
    }
    rimClearBoost = 0;
  } else {
    // climb_high: explosive leap catch -> brief weight-bearing deceleration -> power hoist -> mantle
    const heaveT = smootherstep01(clamp01((c - 0.62) / 0.30));
    const braceX = lerp(appX, climb.ledgeX, 0.06);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.06);
    hX = c < 0.62 ? lerp(appX, braceX, smoothstep01(c / 0.62)) : lerp(braceX, climb.endX, heaveT);
    hZ = c < 0.62 ? lerp(appZ, braceZ, smoothstep01(c / 0.62)) : lerp(braceZ, climb.endZ, heaveT);
    if (c < 0.16) {
      // Explosive ballistic jump off the ground toward the overhead rim
      vertT = lerp(0, 0.28, easeOutCubic01(c / 0.16));
    } else if (c < 0.24) {
      // Real body-weight catch deceleration right as palms absorb momentum!
      vertT = lerp(0.28, 0.26, Math.sin(((c - 0.16) / 0.08) * Math.PI));
    } else if (c < 0.50) {
      vertT = lerp(0.28, 0.80, smoothstep01((c - 0.24) / 0.26));
    } else {
      vertT = lerp(0.80, 1.0, smootherstep01((c - 0.50) / 0.16));
    }
    rimClearBoost = 0;
  }

  out.x = hX;
  out.z = hZ;
  out.y = lerp(appY, climb.endY, vertT) + rimClearBoost;
  out.progress01 = pRaw;
  return out;
}

interface ArmIKSolution {
  armRotX: number;
  armRotZ: number;
  elbowRotZ: number;
}

const _climbPoseTrajScratch: ClimbTrajectorySample = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  progress01: 0,
};
const _climbLocalPt = { x: 0, y: 0, z: 0 };
const _climbLegSolL: LegIKSolution = { hipRotX: 0, hipRotZ: 0, kneeRotZ: 0, footRotX: 0, footRotZ: 0, reachDist: 0.56 };
const _climbLegSolR: LegIKSolution = { hipRotX: 0, hipRotZ: 0, kneeRotZ: 0, footRotX: 0, footRotZ: 0, reachDist: 0.56 };
const _climbArmSolL: ArmIKSolution = { armRotX: 0, armRotZ: 0, elbowRotZ: 0 };
const _climbArmSolR: ArmIKSolution = { armRotX: 0, armRotZ: 0, elbowRotZ: 0 };

/**
 * Analytical 2-bone arm IK in `bodyPivot` local frame (`+X` forward, `+Y` up, `+Z` right):
 *  - `armRotZ = 0` straight down; `PI/2` forward; `PI` straight overhead
 *  - `elbowRotZ >= 0` bends forearm forward/up toward the shoulder target
 */
function solveArmIK2BoneInPlace(
  dxFwd: number,
  dyUp: number,
  dzLat: number,
  out: ArmIKSolution
): ArmIKSolution {
  const L1 = CLIMB_UPPER_ARM_LEN;
  const L2 = CLIMB_FOREARM_LEN;
  const sagDist = Math.hypot(dxFwd, dyUp);
  const fullDist = Math.hypot(sagDist, dzLat);
  const d = clamp(fullDist, CLIMB_ARM_MIN_REACH, CLIMB_ARM_MAX_REACH);

  const cosElbow = clamp((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1, 1);
  const elbowBend = Math.acos(cosElbow);
  const alpha = Math.atan2(dxFwd, -dyUp);
  const beta = Math.atan2(L2 * Math.sin(elbowBend), L1 + L2 * Math.cos(elbowBend));

  out.armRotZ = clamp(alpha - beta, -0.95, Math.PI + 0.12);
  out.elbowRotZ = clamp(elbowBend, 0.04, 2.25);
  out.armRotX = clamp(-Math.atan2(dzLat, Math.max(0.14, sagDist)), -0.52, 0.52);
  return out;
}

/**
 * Transforms a world-space contact point `(wx, wy, wz)` into the character's unscaled
 * `bodyPivot` local frame (undoing `root.position`, `root.rotation.y`, `ENTITY_SCALE`,
 * `bodyPosY`, and `Euler('XYZ')` torso rotation).
 */
function worldPointToBodyPivotLocal(
  wx: number,
  wy: number,
  wz: number,
  traj: ClimbTrajectorySample,
  bodyPosY: number,
  bodyRotX: number,
  bodyRotY: number,
  bodyRotZ: number,
  out: { x: number; y: number; z: number }
): void {
  const invScale = 1 / ENTITY_SCALE;
  const cosH = Math.cos(traj.heading);
  const sinH = Math.sin(traj.heading);
  const dx = wx - traj.x;
  const dz = wz - traj.z;

  const rx = (dx * cosH + dz * sinH) * invScale;
  const ry = (wy - traj.y) * invScale - bodyPosY;
  const rz = (-dx * sinH + dz * cosH) * invScale;

  // Inverse of Euler 'XYZ' (Rx * Ry * Rz) is Rz(-bz) * Ry(-by) * Rx(-bx)
  const cX = Math.cos(bodyRotX);
  const sX = Math.sin(bodyRotX);
  const cY = Math.cos(bodyRotY);
  const sY = Math.sin(bodyRotY);
  const cZ = Math.cos(bodyRotZ);
  const sZ = Math.sin(bodyRotZ);

  const y1 = ry * cX + rz * sX;
  const z1 = -ry * sX + rz * cX;

  const x2 = rx * cY - z1 * sY;
  const z2 = rx * sY + z1 * cY;

  out.x = x2 * cZ + y1 * sZ;
  out.y = -x2 * sZ + y1 * cZ;
  out.z = z2;
}

/**
 * Pure, height-aware, IK-anchored procedural climb/mantle pose generator with fast athletic timing.
 * Anchors the real limbs to the physical ground, ledge rim, and landing surface depending on height:
 *  - `step_up`: LEG-BASED — trailing foot anchored on ground, lead foot plants & drives upward on `endY`
 *  - `vault_low`: HAND-PLANT — both palms lock onto `(ledgeX, ledgeY, ledgeZ)` and vault knees over
 *  - `climb_mid`: HAND-GRAB + PULL + FOOT-DRIVE — hands pull from rim, lead foot plants on top edge
 *  - `climb_high`: OVERHEAD HAND-GRAB + MANTLE — arms lock overhead on rim, pull & press upright
 *
 * CharacterRig axes: `+X` forward, `+Y` up, `+Z` right (`-Z` left).
 */
export function computeCharacterClimbPoseInPlace(
  climb: ClimbState,
  out: CharacterRunPoseOutput
): CharacterRunPoseOutput {
  const { pRaw, approachEnd, c } = getClimbPhaseTag(climb);
  const hNorm = clamp01(
    (climb.heightDeltaM - CLIMB_MIN_HEIGHT_M) / (CLIMB_HIGH_MAX_M - CLIMB_MIN_HEIGHT_M)
  );
  const rightLeads = climb.leadSide > 0;
  const leadSign = rightLeads ? 1 : -1;
  const trailSign = -leadSign;

  // Grounded walk-up & turn-in pose driven by actual approach distance (zero foot sliding)
  if (approachEnd > 0.001 && pRaw < approachEnd) {
    const aP = clamp01(pRaw / approachEnd);
    const appX = climb.approachX ?? climb.startX;
    const appZ = climb.approachZ ?? climb.startZ;
    const appDist = Math.hypot(appX - climb.startX, appZ - climb.startZ);
    const stepEnv = Math.sin(aP * Math.PI);
    const walkAmt = clamp01(appDist / 0.22) * (0.40 + 0.60 * stepEnv);
    const stridePhase = (climb.entryWalkPhase ?? 0) + aP * Math.max(1.0, appDist * 3.0) * Math.PI;
    const s = Math.sin(stridePhase);
    const cStride = Math.cos(stridePhase);

    // Hands lift briskly toward the contact height in the final 45% of approach
    const prep = smootherstep01((aP - 0.55) / 0.45);
    const prepArmZ =
      climb.kind === 'step_up'
        ? 0.22 * prep
        : climb.kind === 'vault_low'
          ? 0.88 * prep
          : lerp(1.18, 1.72, hNorm) * prep;
    const headingTurn =
      climb.startHeading !== undefined ? wrapAngleRad(climb.heading - climb.startHeading) : 0;
    const turnLean = clamp(headingTurn * 0.14 * (1 - aP), -0.14, 0.14);

    out.bodyPosY = -0.022 * Math.abs(cStride) * walkAmt - 0.05 * prep;
    out.bodyRotX = turnLean * 0.45;
    out.bodyRotY = (rightLeads ? -0.08 : 0.08) * s * walkAmt + turnLean * 0.55;
    out.bodyRotZ = -0.10 * walkAmt - 0.12 * prep;
    out.headRotX = -turnLean * 0.3;
    out.headRotY = -turnLean * 0.8;
    out.headRotZ = 0.08 * walkAmt + (climb.kind === 'climb_high' ? 0.24 : 0.12) * prep;

    out.legLRotX = 0;
    out.legRRotX = 0;
    out.kneeLRotX = 0;
    out.kneeRRotX = 0;
    out.elbowLRotY = 0;
    out.elbowRRotY = 0;

    out.legLRotZ = s * 0.46 * walkAmt * (1 - 0.4 * prep);
    out.legRRotZ = -s * 0.46 * walkAmt * (1 - 0.4 * prep);
    out.kneeLRotZ = -(Math.max(0, cStride) * 0.56 * walkAmt + 0.22 * prep);
    out.kneeRRotZ = -(Math.max(0, -cStride) * 0.56 * walkAmt + 0.22 * prep);

    const gaitArmL = -s * 0.42 * walkAmt;
    const gaitArmR = s * 0.42 * walkAmt;
    out.armLRotZ = lerp(gaitArmL, prepArmZ, prep);
    out.armRRotZ = lerp(gaitArmR, prepArmZ * 0.96, prep);
    out.elbowLRotZ = lerp(0.28 + Math.max(0, -s) * 0.24, 0.42, prep);
    out.elbowRRotZ = lerp(0.28 + Math.max(0, s) * 0.24, 0.42, prep);
    out.armLRotX = 0.06 * prep;
    out.armRRotX = -0.06 * prep;
    return out;
  }

  // Exact world-space trajectory sample at current elapsed time (used to anchor limbs!)
  const traj = sampleClimbTrajectoryInPlace(climb, _climbPoseTrajScratch);
  const appX = climb.approachX ?? climb.startX;
  const appY = climb.approachY ?? climb.startY;
  const appZ = climb.approachZ ?? climb.startZ;
  const endX = climb.endX;
  const endY = climb.endY;
  const endZ = climb.endZ;
  const ledgeX = climb.ledgeX;
  const ledgeY = climb.ledgeY;
  const ledgeZ = climb.ledgeZ;

  // Rim lateral tangent & forward inward axes
  const rimRightX = -Math.sin(climb.heading);
  const rimRightZ = Math.cos(climb.heading);
  const rimFwdX = Math.cos(climb.heading);
  const rimFwdZ = Math.sin(climb.heading);

  let bodyPosY = 0;
  let bodyRotX = 0;
  let bodyRotY = 0;
  let bodyRotZ = 0;
  let headRotX = 0;
  let headRotY = 0;
  let headRotZ = 0;

  let leadLegX = 0;
  let leadLegZ = 0;
  let leadKneeZ = 0;
  let trailLegX = 0;
  let trailLegZ = 0;
  let trailKneeZ = 0;
  let leadArmZ = 0;
  let leadElbowZ = 0;
  let leadArmFlare = 0;
  let trailArmZ = 0;
  let trailElbowZ = 0;
  let trailArmFlare = 0;

  // Blend weights for exact world-anchored IK limbs
  let anchorLeadArmW = 0;
  let anchorTrailArmW = 0;
  let anchorLeadFootW = 0;
  let anchorTrailFootW = 0;

  // Target world positions for anchored hands (palms rest FLUSH on top of the lip, slightly spread)
  // Asymmetric slight forward shift during mantle press puts palms solidly on the top slab.
  const handSpreadM = 0.23 * ENTITY_SCALE;
  const footSpreadM = FOOT_IK_HIP_HALF_Z * ENTITY_SCALE;
  const palmPadY = 0.022 * ENTITY_SCALE;
  const handMantleShift =
    climb.kind === 'climb_mid'
      ? smootherstep01(clamp01((c - 0.48) / 0.22)) * 0.10 * ENTITY_SCALE
      : climb.kind === 'climb_high'
        ? smootherstep01(clamp01((c - 0.54) / 0.22)) * 0.11 * ENTITY_SCALE
        : climb.kind === 'vault_low'
          ? smootherstep01(clamp01((c - 0.34) / 0.26)) * 0.08 * ENTITY_SCALE
          : 0;

  const leadHandWX = ledgeX + rimFwdX * handMantleShift + rimRightX * handSpreadM * leadSign;
  const leadHandWY = ledgeY + palmPadY;
  const leadHandWZ = ledgeZ + rimFwdZ * handMantleShift + rimRightZ * handSpreadM * leadSign;
  const trailHandWX = ledgeX + rimFwdX * handMantleShift + rimRightX * handSpreadM * trailSign;
  const trailHandWY = ledgeY + palmPadY;
  const trailHandWZ = ledgeZ + rimFwdZ * handMantleShift + rimRightZ * handSpreadM * trailSign;

  let leadFootWX = appX + rimRightX * footSpreadM * leadSign;
  let leadFootWY = appY;
  let leadFootWZ = appZ + rimRightZ * footSpreadM * leadSign;
  let trailFootWX = appX + rimRightX * footSpreadM * trailSign;
  let trailFootWY = appY;
  let trailFootWZ = appZ + rimRightZ * footSpreadM * trailSign;

  // Seamless entry blend from the final prepped approach posture into the active climb
  const entryEase = approachEnd > 0.001 ? smootherstep01(clamp01(c / 0.14)) : 1;

  if (climb.kind === 'step_up') {
    // --- LEG-BASED STEP-UP (0.42..0.94 m) ---
    // Lead foot snaps onto the step edge with natural bent knee; trailing foot stays solidly
    // planted and pushes off; brief weight-absorption dip on top before standing upright.
    const leadPlantT = easeOutCubic01(clamp01(c / 0.24));
    const trailSwingT = smootherstep01(clamp01((c - 0.46) / 0.34));
    const stand = smootherstep01(clamp01((c - 0.68) / 0.32));
    const active = 1 - stand;
    const stepAmt = lerp(0.75, 1.0, clamp01(hNorm / 0.35));
    const plantDip = Math.sin(clamp01((c - 0.18) / 0.28) * Math.PI) * 0.045 * stepAmt;
    const landCushion = Math.sin(clamp01((c - 0.72) / 0.24) * Math.PI) * 0.022;

    bodyPosY = clamp((-0.03 * leadPlantT - plantDip - landCushion) * active, -0.095, 0.03);
    bodyRotZ = lerp(-0.14 * leadPlantT, -0.06, trailSwingT) * active;
    bodyRotY = (rightLeads ? -0.10 : 0.10) * Math.sin(clamp01(c / 0.82) * Math.PI);
    bodyRotX = (rightLeads ? 0.05 : -0.05) * Math.sin(clamp01((c - 0.18) / 0.62) * Math.PI);
    // Real gaze: glance briefly down toward the step edge during plant, then back to horizon
    headRotZ = lerp(0.06 * leadPlantT, -0.10, Math.sin(clamp01((c - 0.10) / 0.48) * Math.PI)) * active;
    headRotY = -bodyRotY * 0.65;

    // Lead foot: plant briskly just past the ledge edge (natural bent knee!), then track under hips to endX
    const plantEdgeX = lerp(ledgeX, endX, 0.22);
    const plantEdgeZ = lerp(ledgeZ, endZ, 0.22);
    const settleEdgeT = smootherstep01(clamp01((c - 0.42) / 0.40));
    const leadTargetX = lerp(plantEdgeX, endX, settleEdgeT);
    const leadTargetZ = lerp(plantEdgeZ, endZ, settleEdgeT);
    const leadArc = Math.sin(leadPlantT * Math.PI) * 0.075 * ENTITY_SCALE;
    leadFootWX = lerp(appX, leadTargetX, leadPlantT) + rimRightX * footSpreadM * leadSign;
    leadFootWZ = lerp(appZ, leadTargetZ, leadPlantT) + rimRightZ * footSpreadM * leadSign;
    leadFootWY = lerp(appY, endY, leadPlantT) + leadArc;
    anchorLeadFootW = 1 - stand * 0.96;

    // Trailing foot: stays LOCKED on lower ground appY while pushing off (with quick peel-off), then lands on endY
    const trailArc = Math.sin(trailSwingT * Math.PI) * 0.07 * ENTITY_SCALE;
    const trailLiftEase = easeInQuad01(trailSwingT);
    trailFootWX = lerp(appX, endX, trailSwingT) + rimRightX * footSpreadM * trailSign;
    trailFootWZ = lerp(appZ, endZ, trailSwingT) + rimRightZ * footSpreadM * trailSign;
    trailFootWY = lerp(appY, endY, Math.max(trailSwingT, trailLiftEase)) + trailArc;
    anchorTrailFootW = 1 - stand * 0.96;

    // Opposite athletic balance arms (optional light single-hand rim tap on taller step_ups)
    const swing = Math.sin(clamp01(c / 0.78) * Math.PI);
    const braceW = climb.heightDeltaM > 0.70 ? smoothstep01((climb.heightDeltaM - 0.70) / 0.24) : 0;
    leadArmZ = lerp(-0.26 * swing, 0.22 * swing, braceW) * active;
    leadElbowZ = lerp(0.26 + 0.30 * swing, 0.54 * swing, braceW) * active;
    trailArmZ = lerp(0.56 * swing, 0.62 * swing, braceW) * active;
    trailElbowZ = lerp(0.26 + 0.44 * swing, 0.58 * swing, braceW) * active;
    leadArmFlare = 0.08 * swing;
    trailArmFlare = 0.07 * swing;
    anchorLeadArmW = braceW * Math.sin(clamp01((c - 0.14) / 0.46) * Math.PI) * 0.42;
  } else if (climb.kind === 'vault_low') {
    // --- HAND-PLANT VAULT (0.94..1.40 m) ---
    // Slight asymmetric palm catch (lead hand plants ~0.04s ahead of trail), spring-load dip,
    // crisp vault over tucked knees, asymmetric release & knee cushion landing on endY.
    const leadPlantIn = easeOutCubic01(clamp01(c / 0.16));
    const trailPlantIn = easeOutCubic01(clamp01((c - 0.04) / 0.16));
    const over = smootherstep01(clamp01((c - 0.25) / 0.40));
    const stand = smootherstep01(clamp01((c - 0.68) / 0.32));
    const active = 1 - stand;
    const loadDip = Math.sin(clamp01((c - 0.10) / 0.18) * Math.PI) * 0.032;
    const landCushion = Math.sin(clamp01((c - 0.66) / 0.26) * Math.PI) * 0.038;

    bodyPosY = clamp((-0.05 * leadPlantIn - loadDip - landCushion) * active, -0.105, 0.03);
    bodyRotZ = lerp(-0.18 * leadPlantIn, -0.10, over) * active;
    // Lead-hand-first torso counter-rotation makes the vault feel fluid and human
    bodyRotY = (rightLeads ? -0.18 : 0.18) * Math.sin(clamp01((c - 0.06) / 0.68) * Math.PI);
    bodyRotX = (rightLeads ? 0.075 : -0.075) * over * active;
    // Gaze tracks the rim on hand-plant, then dips onto the landing spot as knees clear the lip
    headRotZ = lerp(0.14 * leadPlantIn, -0.08, Math.sin(clamp01((c - 0.34) / 0.42) * Math.PI)) * active;
    headRotY = -bodyRotY * 0.62;

    // Asymmetric hand lock & release (lead hand plants & lifts off slightly before trailing hand)
    const leadHandRelease = 1 - smootherstep01(clamp01((c - 0.58) / 0.17));
    const trailHandRelease = 1 - smootherstep01(clamp01((c - 0.63) / 0.17));
    anchorLeadArmW = leadPlantIn * leadHandRelease;
    anchorTrailArmW = trailPlantIn * trailHandRelease;

    leadArmZ = lerp(0.42, 0, stand);
    leadElbowZ = lerp(0.62, 0.08, stand);
    trailArmZ = lerp(0.46, 0, stand);
    trailElbowZ = lerp(0.66, 0.08, stand);
    leadArmFlare = 0.14 * leadPlantIn * active;
    trailArmFlare = 0.16 * trailPlantIn * active;

    // Feet: anchored on ground during hand load, tight athletic crossover tuck, staggered landing
    const leadLandT = easeOutCubic01(clamp01((c - 0.48) / 0.24));
    const trailLandT = easeOutCubic01(clamp01((c - 0.56) / 0.26));
    const groundHold = 1 - smootherstep01(clamp01((c - 0.13) / 0.15));

    const tuckLead = Math.sin(clamp01((c - 0.16) / 0.42) * Math.PI);
    const tuckTrail = Math.sin(clamp01((c - 0.25) / 0.42) * Math.PI);
    leadLegZ = lerp(1.42 * tuckLead, 0, stand);
    leadKneeZ = lerp(-1.62 * tuckLead, 0, stand);
    trailLegZ = lerp(-0.18 * leadPlantIn, 1.08 * tuckTrail, over) * active;
    trailKneeZ = lerp(-0.28 * leadPlantIn, -1.32 * tuckTrail, over) * active;

    leadFootWX = lerp(appX, endX, leadLandT) + rimRightX * footSpreadM * leadSign;
    leadFootWZ = lerp(appZ, endZ, leadLandT) + rimRightZ * footSpreadM * leadSign;
    leadFootWY = lerp(appY, endY, leadLandT);
    anchorLeadFootW = Math.max(groundHold, leadLandT * (1 - stand * 0.96));

    trailFootWX = lerp(appX, endX, trailLandT) + rimRightX * footSpreadM * trailSign;
    trailFootWZ = lerp(appZ, endZ, trailLandT) + rimRightZ * footSpreadM * trailSign;
    trailFootWY = lerp(appY, endY, trailLandT);
    anchorTrailFootW = Math.max(groundHold, trailLandT * (1 - stand * 0.96));
  } else if (climb.kind === 'climb_mid') {
    // --- HAND-GRAB + PULL + FOOT-DRIVE (1.40..1.98 m) ---
    // Asymmetric reach-and-catch (lead hand hooks first), brief dead-hang weight dip,
    // wall-smear foot brace outside the face, then knee-hook mantle & crisp triceps press!
    const leadReach = easeOutCubic01(clamp01(c / 0.15));
    const trailReach = easeOutCubic01(clamp01((c - 0.04) / 0.15));
    const pull = smootherstep01(clamp01((c - 0.17) / 0.36));
    const mantle = smootherstep01(clamp01((c - 0.50) / 0.26));
    const stand = smootherstep01(clamp01((c - 0.76) / 0.24));
    const active = 1 - stand;
    const catchDip = Math.sin(clamp01((c - 0.13) / 0.16) * Math.PI) * 0.036;
    const landCushion = Math.sin(clamp01((c - 0.72) / 0.24) * Math.PI) * 0.032;

    const leanIn = lerp(-0.06 * leadReach, -0.19, pull);
    bodyPosY = clamp((-0.04 * leadReach - catchDip - landCushion) * active, -0.105, 0.03);
    bodyRotZ = lerp(leanIn, -0.11, mantle) * active;
    bodyRotY = (rightLeads ? -0.19 : 0.19) * Math.sin(clamp01((c - 0.02) / 0.68) * Math.PI) * active;
    bodyRotX = (rightLeads ? 0.075 : -0.075) * mantle * active;
    // Gaze looks UP at the rim during catch (+Z tilts head up), then glances onto top landing edge
    headRotZ = lerp(0.24 * leadReach, -0.06, pull) * (1 - stand * 0.9);
    headRotY = -bodyRotY * 0.68;

    const leadHandRelease = 1 - smootherstep01(clamp01((c - 0.67) / 0.17));
    const trailHandRelease = 1 - smootherstep01(clamp01((c - 0.72) / 0.17));
    anchorLeadArmW = leadReach * leadHandRelease;
    anchorTrailArmW = trailReach * trailHandRelease;

    const reachArm = lerp(1.78, 2.08, hNorm);
    leadArmZ = lerp(reachArm * leadReach, 0.30, mantle) * active;
    leadElbowZ = lerp(0.22 * leadReach, 0.85, pull) * active;
    trailArmZ = lerp((reachArm - 0.08) * trailReach, 0.36, mantle) * active;
    trailElbowZ = lerp(0.26 * trailReach, 0.80, pull) * active;
    leadArmFlare = 0.19 * active;
    trailArmFlare = 0.19 * active;

    // Lead leg hooks up onto exact endY edge during mantle; trailing foot braces against wall face first!
    const hookWave = easeOutCubic01(clamp01((c - 0.28) / 0.30)) * active;
    const trailRise = smootherstep01(clamp01((c - 0.54) / 0.26)) * active;
    leadLegZ = lerp(0.22 * leadReach, 1.48, hookWave) * active;
    leadKneeZ = lerp(-0.46 * leadReach, -1.72, hookWave) * active;
    trailLegZ = lerp(-0.22 * leadReach, 0.84, trailRise) * active;
    trailKneeZ = lerp(-0.36 * leadReach, -1.12, trailRise) * active;

    const leadFootLockT = easeOutCubic01(clamp01((c - 0.52) / 0.22));
    const trailFootLockT = smootherstep01(clamp01((c - 0.62) / 0.24));
    const groundHold = 1 - smootherstep01(clamp01((c - 0.10) / 0.14));
    // Wall-smear brace outside wall face during vertical pull (sells real friction & weight!)
    const smearW = Math.sin(clamp01((c - 0.18) / 0.40) * Math.PI);
    const wallBraceX = ledgeX - rimFwdX * (0.09 * ENTITY_SCALE);
    const wallBraceZ = ledgeZ - rimFwdZ * (0.09 * ENTITY_SCALE);
    const wallBraceY = lerp(appY + 0.18 * ENTITY_SCALE, ledgeY - 0.28 * ENTITY_SCALE, pull);

    leadFootWX = lerp(appX, endX, leadFootLockT) + rimRightX * footSpreadM * leadSign;
    leadFootWZ = lerp(appZ, endZ, leadFootLockT) + rimRightZ * footSpreadM * leadSign;
    leadFootWY = lerp(appY, endY, leadFootLockT);
    anchorLeadFootW = Math.max(groundHold, leadFootLockT * (1 - stand * 0.96));

    trailFootWX = lerp(lerp(appX, wallBraceX, smearW * 0.7), endX, trailFootLockT) + rimRightX * footSpreadM * trailSign;
    trailFootWZ = lerp(lerp(appZ, wallBraceZ, smearW * 0.7), endZ, trailFootLockT) + rimRightZ * footSpreadM * trailSign;
    trailFootWY = lerp(lerp(appY, wallBraceY, smearW * 0.7), endY, trailFootLockT);
    anchorTrailFootW = Math.max(groundHold, smearW * 0.52, trailFootLockT * (1 - stand * 0.96));
  } else {
    // --- OVERHEAD HAND-GRAB + POWER PULL + MANTLE (1.98..2.62 m) ---
    // Asymmetric overhead catch, realistic dead-hang shoulder absorption, wall-smear foot brace,
    // high knee hook over lip, then triceps press-out and solid standing recovery.
    const leadJumpGrab = easeOutCubic01(clamp01(c / 0.15));
    const trailJumpGrab = easeOutCubic01(clamp01((c - 0.04) / 0.16));
    const pullUp = smootherstep01(clamp01((c - 0.18) / 0.38));
    const heave = smootherstep01(clamp01((c - 0.54) / 0.24));
    const stand = smootherstep01(clamp01((c - 0.78) / 0.22));
    const active = 1 - stand;
    const catchDip = Math.sin(clamp01((c - 0.14) / 0.16) * Math.PI) * 0.042;
    const landCushion = Math.sin(clamp01((c - 0.74) / 0.22) * Math.PI) * 0.036;

    const hangBack = lerp(0.08 * leadJumpGrab, -0.18, pullUp);
    bodyPosY = clamp((-0.03 * leadJumpGrab - catchDip - landCushion) * active, -0.11, 0.03);
    bodyRotZ = lerp(hangBack, -0.20, heave) * active;
    bodyRotY = (rightLeads ? -0.21 : 0.21) * Math.sin(clamp01((c - 0.02) / 0.66) * Math.PI) * active;
    bodyRotX = (rightLeads ? 0.075 : -0.075) * heave * active;
    // Gaze looks straight UP at the high rim on jump-catch (+Z tilts head up), then dips onto landing surface
    headRotZ = lerp(0.38 * leadJumpGrab, -0.08, heave) * active;
    headRotY = -bodyRotY * 0.70;

    const leadHandRelease = 1 - smootherstep01(clamp01((c - 0.71) / 0.16));
    const trailHandRelease = 1 - smootherstep01(clamp01((c - 0.76) / 0.16));
    anchorLeadArmW = leadJumpGrab * leadHandRelease;
    anchorTrailArmW = trailJumpGrab * trailHandRelease;

    const overheadZ = lerp(2.42, 2.72, hNorm);
    leadArmZ = lerp(overheadZ * leadJumpGrab, 0.34, heave) * active;
    leadElbowZ = lerp(0.18 * leadJumpGrab, 1.48, pullUp) * active;
    trailArmZ = lerp((overheadZ - 0.08) * trailJumpGrab, 0.38, heave) * active;
    trailElbowZ = lerp(0.22 * trailJumpGrab, 1.42, pullUp) * active;
    leadArmFlare = 0.23 * active;
    trailArmFlare = 0.23 * active;

    // Athletic wall brace & knee hook onto top edge
    const kick = Math.sin(clamp01((c - 0.14) / 0.36) * Math.PI * 1.4);
    const kneeHook = easeOutCubic01(clamp01((c - 0.40) / 0.24)) * active;
    const trailFollow = smootherstep01(clamp01((c - 0.60) / 0.22)) * active;
    leadLegZ = lerp(0.24 * leadJumpGrab + 0.22 * Math.max(0, kick), 1.56, kneeHook) * active;
    leadKneeZ = lerp(-0.54 * leadJumpGrab - 0.26 * Math.max(0, kick), -1.80, kneeHook) * active;
    trailLegZ = lerp(-0.18 * leadJumpGrab - 0.16 * Math.max(0, -kick), 0.88, trailFollow) * active;
    trailKneeZ = lerp(-0.58 * leadJumpGrab, -1.14, trailFollow) * active;

    const leadFootLockT = easeOutCubic01(clamp01((c - 0.56) / 0.20));
    const trailFootLockT = smootherstep01(clamp01((c - 0.66) / 0.22));
    // Wall-smear brace outside the vertical wall during the explosive pull-up
    const smearW = Math.sin(clamp01((c - 0.22) / 0.42) * Math.PI);
    const wallBraceX = ledgeX - rimFwdX * (0.10 * ENTITY_SCALE);
    const wallBraceZ = ledgeZ - rimFwdZ * (0.10 * ENTITY_SCALE);
    const wallBraceY = lerp(appY + 0.35 * ENTITY_SCALE, ledgeY - 0.34 * ENTITY_SCALE, pullUp);

    leadFootWX = lerp(appX, endX, leadFootLockT) + rimRightX * footSpreadM * leadSign;
    leadFootWZ = lerp(appZ, endZ, leadFootLockT) + rimRightZ * footSpreadM * leadSign;
    leadFootWY = lerp(appY, endY, leadFootLockT);
    anchorLeadFootW = leadFootLockT * (1 - stand * 0.96);

    trailFootWX = lerp(lerp(appX, wallBraceX, smearW * 0.72), endX, trailFootLockT) + rimRightX * footSpreadM * trailSign;
    trailFootWZ = lerp(lerp(appZ, wallBraceZ, smearW * 0.72), endZ, trailFootLockT) + rimRightZ * footSpreadM * trailSign;
    trailFootWY = lerp(lerp(appY, wallBraceY, smearW * 0.72), endY, trailFootLockT);
    anchorTrailFootW = Math.max(smearW * 0.55, trailFootLockT * (1 - stand * 0.96));
  }

  // --- Analytical 2-bone ARM IK anchoring hands strictly onto the physical ledge rim ---
  if (anchorLeadArmW > 0.002) {
    worldPointToBodyPivotLocal(
      leadHandWX,
      leadHandWY,
      leadHandWZ,
      traj,
      bodyPosY,
      bodyRotX,
      bodyRotY,
      bodyRotZ,
      _climbLocalPt
    );
    const shZ = CLIMB_SHOULDER_HALF_Z * leadSign;
    solveArmIK2BoneInPlace(
      _climbLocalPt.x,
      _climbLocalPt.y - CLIMB_SHOULDER_Y,
      _climbLocalPt.z - shZ,
      _climbArmSolR
    );
    leadArmZ = lerp(leadArmZ, _climbArmSolR.armRotZ, anchorLeadArmW);
    leadElbowZ = lerp(leadElbowZ, _climbArmSolR.elbowRotZ, anchorLeadArmW);
    leadArmFlare = lerp(leadArmFlare, _climbArmSolR.armRotX * -leadSign, anchorLeadArmW);
  }
  if (anchorTrailArmW > 0.002) {
    worldPointToBodyPivotLocal(
      trailHandWX,
      trailHandWY,
      trailHandWZ,
      traj,
      bodyPosY,
      bodyRotX,
      bodyRotY,
      bodyRotZ,
      _climbLocalPt
    );
    const shZ = CLIMB_SHOULDER_HALF_Z * trailSign;
    solveArmIK2BoneInPlace(
      _climbLocalPt.x,
      _climbLocalPt.y - CLIMB_SHOULDER_Y,
      _climbLocalPt.z - shZ,
      _climbArmSolL
    );
    trailArmZ = lerp(trailArmZ, _climbArmSolL.armRotZ, anchorTrailArmW);
    trailElbowZ = lerp(trailElbowZ, _climbArmSolL.elbowRotZ, anchorTrailArmW);
    trailArmFlare = lerp(trailArmFlare, _climbArmSolL.armRotX * -trailSign, anchorTrailArmW);
  }

  // --- Analytical 2-bone LEG IK anchoring planted feet strictly onto ground / top surface ---
  if (anchorLeadFootW > 0.002) {
    worldPointToBodyPivotLocal(
      leadFootWX,
      leadFootWY,
      leadFootWZ,
      traj,
      bodyPosY,
      bodyRotX,
      bodyRotY,
      bodyRotZ,
      _climbLocalPt
    );
    const hipZ = FOOT_IK_HIP_HALF_Z * leadSign;
    solveLegIK2BoneInPlace(
      _climbLocalPt.x,
      _climbLocalPt.y + FOOT_IK_SOLE_OFFSET - FOOT_IK_HIP_Y,
      _climbLocalPt.z - hipZ,
      _climbLegSolR
    );
    leadLegZ = lerp(leadLegZ, _climbLegSolR.hipRotZ, anchorLeadFootW);
    leadKneeZ = lerp(leadKneeZ, _climbLegSolR.kneeRotZ, anchorLeadFootW);
    leadLegX = lerp(leadLegX, _climbLegSolR.hipRotX, anchorLeadFootW);
  }
  if (anchorTrailFootW > 0.002) {
    worldPointToBodyPivotLocal(
      trailFootWX,
      trailFootWY,
      trailFootWZ,
      traj,
      bodyPosY,
      bodyRotX,
      bodyRotY,
      bodyRotZ,
      _climbLocalPt
    );
    const hipZ = FOOT_IK_HIP_HALF_Z * trailSign;
    solveLegIK2BoneInPlace(
      _climbLocalPt.x,
      _climbLocalPt.y + FOOT_IK_SOLE_OFFSET - FOOT_IK_HIP_Y,
      _climbLocalPt.z - hipZ,
      _climbLegSolL
    );
    trailLegZ = lerp(trailLegZ, _climbLegSolL.hipRotZ, anchorTrailFootW);
    trailKneeZ = lerp(trailKneeZ, _climbLegSolL.kneeRotZ, anchorTrailFootW);
    trailLegX = lerp(trailLegX, _climbLegSolL.hipRotX, anchorTrailFootW);
  }

  // Smoothly blend out of the prepped approach posture into the climb launch (zero pop!)
  if (entryEase < 0.999) {
    const prepArmZ =
      climb.kind === 'step_up'
        ? 0.22
        : climb.kind === 'vault_low'
          ? 0.88
          : lerp(1.18, 1.72, hNorm);
    bodyPosY = lerp(-0.04, bodyPosY, entryEase);
    bodyRotZ = lerp(-0.10, bodyRotZ, entryEase);
    leadArmZ = lerp(prepArmZ, leadArmZ, entryEase);
    trailArmZ = lerp(prepArmZ * 0.96, trailArmZ, entryEase);
    leadElbowZ = lerp(0.42, leadElbowZ, entryEase);
    trailElbowZ = lerp(0.42, trailElbowZ, entryEase);
    leadKneeZ = lerp(-0.20, leadKneeZ, entryEase);
    trailKneeZ = lerp(-0.20, trailKneeZ, entryEase);
  }

  out.bodyPosY = clamp(bodyPosY, -0.11, 0.04);
  out.bodyRotX = bodyRotX;
  out.bodyRotY = bodyRotY;
  out.bodyRotZ = bodyRotZ;
  out.headRotX = headRotX;
  out.headRotY = headRotY;
  out.headRotZ = headRotZ;

  out.kneeLRotX = 0;
  out.kneeRRotX = 0;
  out.elbowLRotY = 0;
  out.elbowRRotY = 0;

  if (rightLeads) {
    out.legRRotX = leadLegX;
    out.legRRotZ = leadLegZ;
    out.kneeRRotZ = leadKneeZ;
    out.legLRotX = trailLegX;
    out.legLRotZ = trailLegZ;
    out.kneeLRotZ = trailKneeZ;
    out.armRRotZ = leadArmZ;
    out.elbowRRotZ = leadElbowZ;
    out.armRRotX = -leadArmFlare;
    out.armLRotZ = trailArmZ;
    out.elbowLRotZ = trailElbowZ;
    out.armLRotX = trailArmFlare;
  } else {
    out.legLRotX = leadLegX;
    out.legLRotZ = leadLegZ;
    out.kneeLRotZ = leadKneeZ;
    out.legRRotX = trailLegX;
    out.legRRotZ = trailLegZ;
    out.kneeRRotZ = trailKneeZ;
    out.armLRotZ = leadArmZ;
    out.elbowLRotZ = leadElbowZ;
    out.armLRotX = leadArmFlare;
    out.armRRotZ = trailArmZ;
    out.elbowRRotZ = trailElbowZ;
    out.armRRotX = -trailArmFlare;
  }

  return out;
}
