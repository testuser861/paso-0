import type { CharacterRunPoseOutput } from './characterRunPose';
import { ENTITY_SCALE } from './entityScale';
import { latToZ, lngToX, queryStaticCollidersNear, surfaceHeightAtXZ } from './geo';
import { clamp, clamp01 } from './mathUtils';
import type { ClimbKind, ClimbState, StaticCollider, Vehicle } from './types';
import { isMotoKind } from './types';
import { getVehicleCabinBallisticSpec } from './vehicleBallistics';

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
 * Classify a climb height (in character-relative meters) into a climb animation
 * tier and unhurried, weighty core duration, or return `null` when too low or too tall.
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
    return { kind: 'step_up', duration: lerp(0.88, 1.12, t) };
  }
  if (relHeightM <= CLIMB_VAULT_LOW_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_STEP_UP_MAX_M) / (CLIMB_VAULT_LOW_MAX_M - CLIMB_STEP_UP_MAX_M));
    return { kind: 'vault_low', duration: lerp(1.32, 1.64, t) };
  }
  if (relHeightM <= CLIMB_MID_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_VAULT_LOW_MAX_M) / (CLIMB_MID_MAX_M - CLIMB_VAULT_LOW_MAX_M));
    return { kind: 'climb_mid', duration: lerp(1.78, 2.18, t) };
  }
  const t = clamp01((relHeightM - CLIMB_MID_MAX_M) / (CLIMB_HIGH_MAX_M - CLIMB_MID_MAX_M));
  return { kind: 'climb_high', duration: lerp(2.28, 2.75, t) };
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

  const [nd, ndv] = stepSpring(state.hipDrop, state.hipDropVel, targetHipDrop, 64, 13.5, dt);
  state.hipDrop = clamp(nd, -0.045, 0.032);
  state.hipDropVel = clamp(ndv, -1.6, 1.6);

  const [np, npv] = stepSpring(state.torsoPitch, state.torsoPitchVel, targetTorsoPitch, 48, 12.2, dt);
  state.torsoPitch = clamp(np, -0.09, 0.07);
  state.torsoPitchVel = clamp(npv, -2.0, 2.0);

  const [nr, nrv] = stepSpring(state.weightRoll, state.weightRollVel, targetRoll, 44, 11.4, dt);
  state.weightRoll = clamp(nr, -0.10, 0.10);
  state.weightRollVel = clamp(nrv, -2.2, 2.2);

  const [nhp, nhpv] = stepSpring(state.headLagPitch, state.headLagPitchVel, targetHeadPitch, 56, 12.0, dt);
  state.headLagPitch = clamp(nhp, -0.20, 0.22);
  state.headLagPitchVel = clamp(nhpv, -3.0, 3.0);

  const [nhr, nhrv] = stepSpring(state.headLagRoll, state.headLagRollVel, targetHeadRoll, 52, 11.6, dt);
  state.headLagRoll = clamp(nhr, -0.12, 0.12);
  state.headLagRollVel = clamp(nhrv, -2.6, 2.6);

  const [nhy, nhyv] = stepSpring(state.headLagYaw, state.headLagYawVel, turnLookTarget, 52, 11.6, dt);
  state.headLagYaw = clamp(nhy, -0.34, 0.34);
  state.headLagYawVel = clamp(nhyv, -3.4, 3.4);

  const [nal, nalv] = stepSpring(state.armLag, state.armLagVel, targetArmLag, 50, 11.8, dt);
  state.armLag = clamp(nal, -0.10, 0.10);
  state.armLagVel = clamp(nalv, -2.2, 2.2);

  const [naf, nafv] = stepSpring(state.armFlare, state.armFlareVel, targetFlare, 42, 10.6, dt);
  state.armFlare = clamp(naf, 0, 0.12);
  state.armFlareVel = clamp(nafv, -2.0, 2.0);

  return state;
}

/**
 * Layers secondary spring-damper climb physics (weight dips, lateral shift, horizon-stabilized
 * head lag, ledge look-ahead, breathing & subtle arm lag) smoothly onto a base climb pose.
 */
export function applyClimbDynamicsToPose(
  pose: CharacterRunPoseOutput,
  climb: ClimbState,
  state: ClimbDynamicsState | undefined
): CharacterRunPoseOutput {
  if (!state || !state.initialized) return pose;
  const pRaw = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  // Gently fade secondary offsets to zero in the final settle frames so handoff to idle/walk is seamless
  const endFade = 1 - smootherstep01((pRaw - 0.84) / 0.16);
  if (endFade <= 1e-4) return pose;

  pose.bodyPosY = clamp(pose.bodyPosY + state.hipDrop * endFade, -0.16, 0.04);
  pose.bodyRotZ += (state.torsoPitch - state.breathWave * 0.012) * endFade;
  pose.bodyRotX += state.weightRoll * endFade;
  pose.bodyRotY += state.microAsym * 0.018 * endFade;

  pose.headRotZ += state.headLagPitch * endFade;
  pose.headRotX += state.headLagRoll * endFade;
  pose.headRotY += state.headLagYaw * endFade;

  pose.armLRotZ += (state.armLag + state.breathWave * 0.015) * endFade;
  pose.armRRotZ += (state.armLag * 0.94 - state.breathWave * 0.013) * endFade;
  pose.armLRotX += state.armFlare * endFade;
  pose.armRRotX -= state.armFlare * endFade;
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
    id.includes('-pool-fence-')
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
  // Deliberate, readable approach & square-up pacing (~1.45–2.2 m/s + generous turn-in)
  const walkSpeed = clamp(entrySpeed > 1.2 ? entrySpeed * 0.58 : 1.55, 1.4, 2.2);
  const walkTime = walkDist > 0.04 ? walkDist / walkSpeed : 0;
  const turnTime = turnAngle > 0.08 ? (turnAngle / Math.PI) * 0.52 : 0;
  const rawApproachDur = Math.max(walkTime, turnTime) + (walkDist > 0.05 || turnAngle > 0.12 ? 0.18 : 0);
  const approachDur = rawApproachDur > 0.04 ? clamp(rawApproachDur, 0.26, 0.88) : 0;

  const totalDuration = baseDuration + approachDur;
  const approachEndT = approachDur > 0 ? clamp(approachDur / totalDuration, 0, 0.40) : 0;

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
    const stepT = smootherstep01(clamp01((c - 0.34) / 0.58));
    const liftT = smootherstep01(clamp01(c / 0.58));
    const preX = lerp(appX, climb.ledgeX, 0.14);
    const preZ = lerp(appZ, climb.ledgeZ, 0.14);
    hX = c < 0.34 ? lerp(appX, preX, smootherstep01(c / 0.34)) : lerp(preX, climb.endX, stepT);
    hZ = c < 0.34 ? lerp(appZ, preZ, smootherstep01(c / 0.34)) : lerp(preZ, climb.endZ, stepT);
    vertT = liftT;
    rimClearBoost = Math.sin(clamp01((c - 0.25) / 0.55) * Math.PI) * 0.03;
  } else if (climb.kind === 'vault_low') {
    // Hold completely outside while rising to rim height, then smoothly vault across onto end
    const overT = smootherstep01(clamp01((c - 0.46) / 0.46));
    const braceX = lerp(appX, climb.ledgeX, 0.12);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.12);
    hX = c < 0.46 ? lerp(appX, braceX, smootherstep01(c / 0.46)) : lerp(braceX, climb.endX, overT);
    hZ = c < 0.46 ? lerp(appZ, braceZ, smootherstep01(c / 0.46)) : lerp(braceZ, climb.endZ, overT);
    vertT =
      c < 0.16
        ? lerp(0, 0.04, smootherstep01(c / 0.16))
        : lerp(0.04, 1.0, smootherstep01((c - 0.14) / 0.44));
    rimClearBoost = Math.sin(clamp01((c - 0.38) / 0.48) * Math.PI) * 0.045;
  } else if (climb.kind === 'climb_mid') {
    // Pure vertical pull-up OUTSIDE the wall until feet clear ~92% of wall height, then mantle cleanly over rim
    const mantleT = smootherstep01(clamp01((c - 0.56) / 0.38));
    const braceX = lerp(appX, climb.ledgeX, 0.10);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.10);
    hX = c < 0.56 ? lerp(appX, braceX, smootherstep01(c / 0.56)) : lerp(braceX, climb.endX, mantleT);
    hZ = c < 0.56 ? lerp(appZ, braceZ, smootherstep01(c / 0.56)) : lerp(braceZ, climb.endZ, mantleT);
    vertT =
      c < 0.18
        ? lerp(0, 0.05, smootherstep01(c / 0.18))
        : lerp(0.05, 1.0, smootherstep01((c - 0.16) / 0.46));
    rimClearBoost = Math.sin(clamp01((c - 0.48) / 0.42) * Math.PI) * 0.055;
  } else {
    // climb_high: full vertical hoist outside wall face, then deliberate heave across the top edge
    const heaveT = smootherstep01(clamp01((c - 0.62) / 0.32));
    const braceX = lerp(appX, climb.ledgeX, 0.08);
    const braceZ = lerp(appZ, climb.ledgeZ, 0.08);
    hX = c < 0.62 ? lerp(appX, braceX, smootherstep01(c / 0.62)) : lerp(braceX, climb.endX, heaveT);
    hZ = c < 0.62 ? lerp(appZ, braceZ, smootherstep01(c / 0.62)) : lerp(braceZ, climb.endZ, heaveT);
    vertT =
      c < 0.22
        ? lerp(0, 0.28, smootherstep01(c / 0.22))
        : lerp(0.28, 1.0, smootherstep01((c - 0.20) / 0.46));
    rimClearBoost = Math.sin(clamp01((c - 0.54) / 0.38) * Math.PI) * 0.06;
  }

  out.x = hX;
  out.z = hZ;
  out.y = lerp(appY, climb.endY, vertT) + rimClearBoost;
  out.progress01 = pRaw;
  return out;
}

/**
 * Pure, height-aware procedural climb/mantle pose generator with C2 quintic transitions,
 * explicit grounded approach stride phase, and exact `CharacterRig` axes:
 *  - `+X` forward, `+Y` up, `+Z` right (`-Z` left)
 *  - `bodyRotZ < 0` leans forward; `bodyRotY > 0` twists right shoulder forward
 *  - `legZ > 0` thigh forward; `kneeZ < 0` knee bends backward
 *  - `armZ > 0` arm forward/up; `elbowZ > 0` elbow bends forward/up
 *  - `armLRotX > 0` opens left arm outward; `armRRotX < 0` opens right arm outward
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

  // Grounded walk-up & turn-in pose driven by actual approach distance (zero foot sliding)
  if (approachEnd > 0.001 && pRaw < approachEnd) {
    const aP = clamp01(pRaw / approachEnd);
    const appX = climb.approachX ?? climb.startX;
    const appZ = climb.approachZ ?? climb.startZ;
    const appDist = Math.hypot(appX - climb.startX, appZ - climb.startZ);
    const stepEnv = Math.sin(aP * Math.PI);
    const walkAmt = clamp01(appDist / 0.25) * (0.35 + 0.65 * stepEnv);
    const stridePhase = (climb.entryWalkPhase ?? 0) + aP * Math.max(1.2, appDist * 3.1) * Math.PI;
    const s = Math.sin(stridePhase);
    const cStride = Math.cos(stridePhase);

    // Hands lift smoothly in anticipation during the final 35% of approach
    const prep = smootherstep01((aP - 0.62) / 0.38);
    const prepArmZ =
      climb.kind === 'step_up'
        ? 0.28 * prep
        : climb.kind === 'vault_low'
          ? 0.72 * prep
          : lerp(1.05, 1.48, hNorm) * prep;
    const headingTurn =
      climb.startHeading !== undefined ? wrapAngleRad(climb.heading - climb.startHeading) : 0;
    const turnLean = clamp(headingTurn * 0.14 * (1 - aP), -0.14, 0.14);

    out.bodyPosY = -0.025 * Math.abs(cStride) * walkAmt - 0.06 * prep;
    out.bodyRotX = turnLean * 0.45;
    out.bodyRotY = (rightLeads ? -0.08 : 0.08) * s * walkAmt + turnLean * 0.6;
    out.bodyRotZ = -0.10 * walkAmt - 0.14 * prep;
    out.headRotX = -turnLean * 0.3;
    out.headRotY = -turnLean * 0.8;
    out.headRotZ = 0.10 * walkAmt + (climb.kind === 'climb_high' ? 0.22 : 0.12) * prep;

    out.legLRotX = 0;
    out.legRRotX = 0;
    out.kneeLRotX = 0;
    out.kneeRRotX = 0;
    out.elbowLRotY = 0;
    out.elbowRRotY = 0;

    out.legLRotZ = s * 0.46 * walkAmt * (1 - 0.45 * prep);
    out.legRRotZ = -s * 0.46 * walkAmt * (1 - 0.45 * prep);
    out.kneeLRotZ = -(Math.max(0, cStride) * 0.56 * walkAmt + 0.22 * prep);
    out.kneeRRotZ = -(Math.max(0, -cStride) * 0.56 * walkAmt + 0.22 * prep);

    const gaitArmL = -s * 0.42 * walkAmt;
    const gaitArmR = s * 0.42 * walkAmt;
    out.armLRotZ = lerp(gaitArmL, prepArmZ, prep);
    out.armRRotZ = lerp(gaitArmR, prepArmZ * 0.94, prep);
    out.elbowLRotZ = lerp(0.28 + Math.max(0, -s) * 0.24, 0.48, prep);
    out.elbowRRotZ = lerp(0.28 + Math.max(0, s) * 0.24, 0.48, prep);
    out.armLRotX = 0.08 * prep;
    out.armRRotX = -0.08 * prep;
    return out;
  }

  let bodyPosY = 0;
  let bodyRotX = 0;
  let bodyRotY = 0;
  let bodyRotZ = 0;
  let headRotX = 0;
  let headRotY = 0;
  let headRotZ = 0;

  let leadLegZ = 0;
  let leadKneeZ = 0;
  let trailLegZ = 0;
  let trailKneeZ = 0;
  let leadArmZ = 0;
  let leadElbowZ = 0;
  let leadArmFlare = 0;
  let trailArmZ = 0;
  let trailElbowZ = 0;
  let trailArmFlare = 0;

  // Seamless entry blend from the final prepped approach posture into the active climb
  const entryEase = approachEnd > 0.001 ? smootherstep01(clamp01(c / 0.14)) : 1;

  if (climb.kind === 'step_up') {
    const lift = Math.sin(clamp01(c / 0.76) * Math.PI);
    const loadDip = Math.sin(clamp01(c / 0.26) * Math.PI) * 0.02;
    const settle = smootherstep01(clamp01((c - 0.58) / 0.42));
    const amt = lerp(0.76, 1.0, hNorm / 0.35);

    bodyPosY = (-0.04 * lift * amt - loadDip) * (1 - settle * 0.94);
    bodyRotZ = lerp(-0.14 * lift, 0, settle);
    bodyRotY = (rightLeads ? -0.14 : 0.14) * lift;
    bodyRotX = (rightLeads ? -0.04 : 0.04) * lift * (1 - settle);
    headRotZ = -bodyRotZ * 0.68;

    leadLegZ = lerp(1.12 * lift, 0, settle);
    leadKneeZ = lerp(-1.24 * lift, 0, settle);
    trailLegZ = lerp(-0.26 * lift, 0, settle);
    trailKneeZ = lerp(-0.36 * lift, 0, settle);

    leadArmZ = lerp(-0.22 * lift, 0, settle);
    leadElbowZ = lerp(0.26 + 0.32 * lift, 0.08, settle);
    trailArmZ = lerp(0.62 * lift, 0, settle);
    trailElbowZ = lerp(0.26 + 0.48 * lift, 0.08, settle);
    leadArmFlare = 0.10 * lift;
    trailArmFlare = 0.08 * lift;
  } else if (climb.kind === 'vault_low') {
    // Upright hand-plant outside the lip, smooth knee tuck & crossover, flush standing exit
    const gather = smootherstep01(clamp01(c / 0.26));
    const over = smootherstep01(clamp01((c - 0.28) / 0.40));
    const stand = smootherstep01(clamp01((c - 0.68) / 0.32));
    const mid = gather * (1 - stand);

    bodyPosY = lerp(-0.07 * gather, -0.09, over) * (1 - stand);
    // Keep torso lean modest so head/chest NEVER bury forward into the obstacle face
    bodyRotZ = lerp(-0.18 * gather, -0.10, over) * (1 - stand);
    bodyRotY = (rightLeads ? -0.16 : 0.16) * Math.sin(clamp01((c - 0.14) / 0.68) * Math.PI);
    bodyRotX = (rightLeads ? 0.075 : -0.075) * over * (1 - stand);
    headRotZ = 0.18 * mid;

    leadArmZ = lerp(1.18 * gather, 0.34, over) * (1 - stand);
    leadElbowZ = lerp(0.28 * gather, 0.86, over) * (1 - stand);
    trailArmZ = lerp(1.24 * gather, 0.42, over) * (1 - stand);
    trailElbowZ = lerp(0.32 * gather, 0.80, over) * (1 - stand);
    leadArmFlare = 0.18 * mid;
    trailArmFlare = 0.20 * mid;

    const kneeTuck = Math.sin(clamp01((c - 0.10) / 0.68) * Math.PI);
    const trailTuck = Math.sin(clamp01((c - 0.32) / 0.60) * Math.PI);
    leadLegZ = lerp(1.36 * kneeTuck, 0, stand);
    leadKneeZ = lerp(-1.58 * kneeTuck, 0, stand);
    trailLegZ = lerp(-0.26 * gather, 0.88 * trailTuck, over) * (1 - stand);
    trailKneeZ = lerp(-0.28 * gather, -1.14 * trailTuck, over) * (1 - stand);
  } else if (climb.kind === 'climb_mid') {
    // Wall-clear reach & vertical hoist with upright back, then smooth knee-plant top-out
    const reach = smootherstep01(clamp01(c / 0.24));
    const pull = smootherstep01(clamp01((c - 0.22) / 0.36));
    const mantle = smootherstep01(clamp01((c - 0.54) / 0.26));
    const stand = smootherstep01(clamp01((c - 0.76) / 0.24));
    const active = 1 - stand;

    const leanIn = lerp(-0.08 * reach, -0.20, pull);
    bodyPosY = lerp(-0.06 * reach, -0.09, mantle) * active;
    bodyRotZ = lerp(leanIn, -0.11, mantle) * active;
    bodyRotY = (rightLeads ? -0.18 : 0.18) * pull * active;
    bodyRotX = (rightLeads ? 0.08 : -0.08) * mantle * active;
    headRotZ = lerp(0.20 * reach, 0.12, mantle) * active;

    const reachArm = lerp(1.76, 2.02, hNorm);
    const armPhase1 = lerp(reachArm * reach, 1.04, pull);
    leadArmZ = lerp(armPhase1, 0.32, mantle) * active;
    leadElbowZ = lerp(lerp(0.26 * reach, 1.30, pull), 0.72, mantle) * active;
    trailArmZ = lerp(lerp((reachArm - 0.10) * reach, 1.10, pull), 0.38, mantle) * active;
    trailElbowZ = lerp(lerp(0.30 * reach, 1.24, pull), 0.76, mantle) * active;
    leadArmFlare = (0.24 + 0.08 * pull) * active;
    trailArmFlare = (0.24 + 0.07 * pull) * active;

    const hookWave = smootherstep01(clamp01((c - 0.28) / 0.34)) * active;
    const trailRise = smootherstep01(clamp01((c - 0.54) / 0.28)) * active;
    leadLegZ = lerp(0.22 * reach, 1.48, hookWave) * active;
    leadKneeZ = lerp(-0.46 * reach, -1.72, hookWave) * active;
    trailLegZ = lerp(-0.28 * reach, 0.80, trailRise) * active;
    trailKneeZ = lerp(-0.40 * reach, -1.08, trailRise) * active;
  } else {
    // climb_high: overhead grab & proud vertical hoist outside wall face, then steady mantle
    const jumpGrab = smootherstep01(clamp01(c / 0.22));
    const pullUp = smootherstep01(clamp01((c - 0.22) / 0.40));
    const heave = smootherstep01(clamp01((c - 0.58) / 0.24));
    const stand = smootherstep01(clamp01((c - 0.78) / 0.22));
    const active = 1 - stand;

    const hangBack = lerp(0.10 * jumpGrab, -0.18, pullUp);
    bodyPosY = lerp(-0.05 * jumpGrab, -0.10, heave) * active;
    bodyRotZ = lerp(hangBack, -0.22, heave) * active;
    bodyRotY = (rightLeads ? -0.20 : 0.20) * pullUp * active;
    bodyRotX = (rightLeads ? 0.08 : -0.08) * heave * active;
    headRotZ = lerp(-0.26 * jumpGrab, 0.16, heave) * active;

    const overheadZ = lerp(2.38, 2.66, hNorm);
    const armPull = lerp(overheadZ * jumpGrab, 1.12, pullUp);
    leadArmZ = lerp(armPull, 0.32, heave) * active;
    leadElbowZ = lerp(lerp(0.18 * jumpGrab, 1.54, pullUp), 0.76, heave) * active;
    trailArmZ = lerp(lerp((overheadZ - 0.10) * jumpGrab, 1.18, pullUp), 0.38, heave) * active;
    trailElbowZ = lerp(lerp(0.22 * jumpGrab, 1.46, pullUp), 0.80, heave) * active;
    leadArmFlare = (0.30 + 0.10 * (1 - heave)) * active;
    trailArmFlare = (0.30 + 0.08 * (1 - heave)) * active;

    const kick = Math.sin(clamp01((c - 0.14) / 0.42) * Math.PI * 1.5);
    const kneeHook = smootherstep01(clamp01((c - 0.42) / 0.26)) * active;
    const trailFollow = smootherstep01(clamp01((c - 0.60) / 0.24)) * active;
    leadLegZ = lerp(0.24 * jumpGrab + 0.22 * Math.max(0, kick), 1.58, kneeHook) * active;
    leadKneeZ = lerp(-0.54 * jumpGrab - 0.28 * Math.max(0, kick), -1.84, kneeHook) * active;
    trailLegZ = lerp(-0.20 * jumpGrab - 0.18 * Math.max(0, -kick), 0.86, trailFollow) * active;
    trailKneeZ = lerp(-0.62 * jumpGrab, -1.16, trailFollow) * active;
  }

  // Smoothly blend out of the prepped approach posture into the climb launch (zero pop!)
  if (entryEase < 0.999) {
    const prepArmZ =
      climb.kind === 'step_up'
        ? 0.28
        : climb.kind === 'vault_low'
          ? 0.72
          : lerp(1.05, 1.48, hNorm);
    bodyPosY = lerp(-0.04, bodyPosY, entryEase);
    bodyRotZ = lerp(-0.09, bodyRotZ, entryEase);
    leadArmZ = lerp(prepArmZ, leadArmZ, entryEase);
    trailArmZ = lerp(prepArmZ * 0.94, trailArmZ, entryEase);
    leadElbowZ = lerp(0.44, leadElbowZ, entryEase);
    trailElbowZ = lerp(0.44, trailElbowZ, entryEase);
    leadKneeZ = lerp(-0.20, leadKneeZ, entryEase);
    trailKneeZ = lerp(-0.20, trailKneeZ, entryEase);
  }

  out.bodyPosY = bodyPosY;
  out.bodyRotX = bodyRotX;
  out.bodyRotY = bodyRotY;
  out.bodyRotZ = bodyRotZ;
  out.headRotX = headRotX;
  out.headRotY = headRotY;
  out.headRotZ = headRotZ;

  out.legLRotX = 0;
  out.legRRotX = 0;
  out.kneeLRotX = 0;
  out.kneeRRotX = 0;
  out.elbowLRotY = 0;
  out.elbowRRotY = 0;

  if (rightLeads) {
    out.legRRotZ = leadLegZ;
    out.kneeRRotZ = leadKneeZ;
    out.legLRotZ = trailLegZ;
    out.kneeLRotZ = trailKneeZ;
    out.armRRotZ = leadArmZ;
    out.elbowRRotZ = leadElbowZ;
    out.armRRotX = -leadArmFlare;
    out.armLRotZ = trailArmZ;
    out.elbowLRotZ = trailElbowZ;
    out.armLRotX = trailArmFlare;
  } else {
    out.legLRotZ = leadLegZ;
    out.kneeLRotZ = leadKneeZ;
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
