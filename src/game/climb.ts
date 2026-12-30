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

const _probeDists = [0.42, 0.72, 1.04, 1.36];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/**
 * Classify a climb height (in character-relative meters) into a climb animation
 * tier and duration, or return `null` when too low (normal walk) or too tall (unreachable).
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
    return { kind: 'step_up', duration: lerp(0.30, 0.40, t) };
  }
  if (relHeightM <= CLIMB_VAULT_LOW_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_STEP_UP_MAX_M) / (CLIMB_VAULT_LOW_MAX_M - CLIMB_STEP_UP_MAX_M));
    return { kind: 'vault_low', duration: lerp(0.42, 0.54, t) };
  }
  if (relHeightM <= CLIMB_MID_MAX_M) {
    const t = clamp01((relHeightM - CLIMB_VAULT_LOW_MAX_M) / (CLIMB_MID_MAX_M - CLIMB_VAULT_LOW_MAX_M));
    return { kind: 'climb_mid', duration: lerp(0.56, 0.70, t) };
  }
  const t = clamp01((relHeightM - CLIMB_MID_MAX_M) / (CLIMB_HIGH_MAX_M - CLIMB_MID_MAX_M));
  return { kind: 'climb_high', duration: lerp(0.72, 0.88, t) };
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

export function getColliderWorldTopY(col: StaticCollider, refY?: number): number {
  return surfaceHeightAtXZ(col.x, col.z, refY) + (col.height ?? 10);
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
    const topY = surfaceHeightFn(col.x, col.z, feetY) + (col.height ?? 10);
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
}

/**
 * Probes ahead along `(dirX, dirZ)` for a climbable vehicle, static collider (wall,
 * planter, bench, fountain, sign, low building), or terrain ledge.
 * Returns a fully initialized `ClimbState` if reachable, or `null` if nothing climbable
 * lies ahead (too low, too tall, blocked, or vehicle moving too fast).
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
  } = params;
  const dirLen = Math.hypot(params.dirX, params.dirZ);
  if (dirLen < 1e-4) return null;
  const dx = params.dirX / dirLen;
  const dz = params.dirZ / dirLen;
  const heading = Math.atan2(dz, dx);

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

        const ledgeX = vx + fx * clamp(localF, -halfL, halfL) + rx * clamp(localR, -halfW, halfW);
        const ledgeZ = vz + fz * clamp(localF, -halfL, halfL) + rz * clamp(localR, -halfW, halfW);
        const endX = vx + fx * endLocalF + rx * endLocalR;
        const endZ = vz + fz * endLocalF + rz * endLocalR;

        const score = dist + relH * 0.12;
        if (score < bestScore) {
          bestScore = score;
          bestState = {
            kind: cls.kind,
            targetType: 'vehicle',
            targetVehicleId: v.id,
            vehLocalStartF: (x - vx) * fx + (z - vz) * fz,
            vehLocalStartR: (x - vx) * rx + (z - vz) * rz,
            vehLocalLedgeF: clamp(localF, -halfL, halfL),
            vehLocalLedgeR: clamp(localR, -halfW, halfW),
            vehLocalEndF: endLocalF,
            vehLocalEndR: endLocalR,
            vehLastX: vx,
            vehLastZ: vz,
            vehLastY: baseY,
            startX: x,
            startY: feetY,
            startZ: z,
            ledgeX,
            ledgeY: topY,
            ledgeZ,
            endX,
            endY: topY,
            endZ,
            heading,
            heightDeltaM: relH,
            worldHeightDeltaM: worldDelta,
            leadSide,
            elapsed: 0,
            duration: cls.duration,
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
      const topY = surfaceHeightFn(col.x, col.z, feetY) + (col.height ?? 10);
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

        // Pull landing point cleanly inside the collider so the player rests solidly on top
        const stepIn = 0.34;
        let endX = px + dx * stepIn;
        let endZ = pz + dz * stepIn;
        if (!isPointInsideCollider(col, endX, endZ, -0.05)) {
          endX = px + dx * 0.14;
          endZ = pz + dz * 0.14;
        }
        // Reject if another much taller collider blocks the landing spot
        let blockedAtEnd = false;
        for (let j = 0; j < nearbyCols.length; j++) {
          const other = nearbyCols[j];
          if (other.id === col.id) continue;
          if (!isPointInsideCollider(other, endX, endZ, 0.15)) continue;
          const otherTopY = surfaceHeightFn(other.x, other.z, topY) + (other.height ?? 10);
          if (otherTopY > topY + 0.55) {
            blockedAtEnd = true;
            break;
          }
        }
        if (blockedAtEnd) break;

        const score = dist + relH * 0.14;
        if (score < bestScore) {
          bestScore = score;
          bestState = {
            kind: cls.kind,
            targetType: 'collider',
            targetColliderId: col.id,
            startX: x,
            startY: feetY,
            startZ: z,
            ledgeX: px,
            ledgeY: topY,
            ledgeZ: pz,
            endX,
            endY: topY,
            endZ,
            heading,
            heightDeltaM: relH,
            worldHeightDeltaM: worldDelta,
            leadSide,
            elapsed: 0,
            duration: cls.duration,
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

      bestState = {
        kind: cls.kind,
        targetType: 'terrain',
        startX: x,
        startY: feetY,
        startZ: z,
        ledgeX: px,
        ledgeY: surfY,
        ledgeZ: pz,
        endX,
        endY,
        endZ,
        heading,
        heightDeltaM: relH,
        worldHeightDeltaM: worldDelta,
        leadSide,
        elapsed: 0,
        duration: cls.duration,
      };
      break;
    }
  }

  return bestState;
}

/**
 * Sample the smooth height-aware climb trajectory into `out`.
 * Vertical lift leads horizontally on high climbs so the player pulls up along
 * the face of the wall/SUV instead of clipping diagonally through it.
 */
export function sampleClimbTrajectoryInPlace(
  climb: ClimbState,
  out: ClimbTrajectorySample = _climbTrajScratch
): ClimbTrajectorySample {
  const p = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  let horizT = 0;
  let vertT = 0;

  if (climb.kind === 'step_up') {
    horizT = smoothstep01(clamp01((p - 0.08) / 0.88));
    vertT = smoothstep01(clamp01(p / 0.68));
  } else if (climb.kind === 'vault_low') {
    // Lean in briefly, pop hips over edge, land cleanly on top
    horizT =
      p < 0.25
        ? lerp(0, 0.18, smoothstep01(p / 0.25))
        : lerp(0.18, 1.0, smoothstep01((p - 0.25) / 0.72));
    vertT =
      p < 0.20
        ? lerp(0, 0.12, smoothstep01(p / 0.20))
        : lerp(0.12, 1.0, smoothstep01((p - 0.18) / 0.62));
  } else if (climb.kind === 'climb_mid') {
    // Vertical pull-up dominates early; mantle forward starts once chest nears lip
    horizT =
      p < 0.42
        ? lerp(0, 0.18, smoothstep01(p / 0.42))
        : lerp(0.18, 1.0, smoothstep01((p - 0.42) / 0.50));
    vertT =
      p < 0.16
        ? lerp(0, 0.08, smoothstep01(p / 0.16))
        : lerp(0.08, 1.0, smoothstep01((p - 0.14) / 0.56));
  } else {
    // climb_high: quick jump-grab, straight vertical pull-up, heave onto top
    horizT =
      p < 0.56
        ? lerp(0, 0.16, smoothstep01(p / 0.56))
        : lerp(0.16, 1.0, smoothstep01((p - 0.56) / 0.36));
    vertT =
      p < 0.24
        ? lerp(0, 0.36, smoothstep01(p / 0.24))
        : p < 0.62
          ? lerp(0.36, 0.88, smoothstep01((p - 0.24) / 0.38))
          : lerp(0.88, 1.0, smoothstep01((p - 0.62) / 0.28));
  }

  out.x = lerp(climb.startX, climb.endX, horizT);
  out.z = lerp(climb.startZ, climb.endZ, horizT);
  out.y = lerp(climb.startY, climb.endY, vertT);
  out.heading = climb.heading;
  out.progress01 = p;
  return out;
}

/**
 * Pure, height-aware procedural climb/mantle pose generator using exact `CharacterRig` axes:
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
  const p = clamp01(climb.duration > 1e-4 ? climb.elapsed / climb.duration : 1);
  const hNorm = clamp01(
    (climb.heightDeltaM - CLIMB_MIN_HEIGHT_M) / (CLIMB_HIGH_MAX_M - CLIMB_MIN_HEIGHT_M)
  );
  const rightLeads = climb.leadSide > 0;

  let bodyPosY = 0;
  let bodyRotX = 0;
  let bodyRotY = 0;
  let bodyRotZ = 0;
  let headRotX = 0;
  let headRotY = 0;
  let headRotZ = 0;

  // Lead / trail limb coordinates assigned at end according to leadSide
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

  if (climb.kind === 'step_up') {
    const lift = Math.sin(clamp01(p / 0.72) * Math.PI);
    const settle = smoothstep01(clamp01((p - 0.58) / 0.42));
    const amt = lerp(0.75, 1.0, hNorm / 0.35);

    bodyPosY = -0.07 * lift * amt;
    bodyRotZ = lerp(-0.24 * lift, 0, settle);
    bodyRotY = (rightLeads ? -0.14 : 0.14) * lift;
    headRotZ = -bodyRotZ * 0.6;

    leadLegZ = lerp(1.18 * lift, 0, settle);
    leadKneeZ = lerp(-1.32 * lift, 0, settle);
    trailLegZ = lerp(-0.28 * lift, 0, settle);
    trailKneeZ = lerp(-0.42 * lift, 0, settle);

    // Opposite arm swings forward for natural balance
    leadArmZ = lerp(-0.32 * lift, 0, settle);
    leadElbowZ = 0.25 + 0.35 * lift;
    trailArmZ = lerp(0.68 * lift, 0, settle);
    trailElbowZ = 0.25 + 0.55 * lift;
    leadArmFlare = 0.10 * lift;
    trailArmFlare = 0.08 * lift;
  } else if (climb.kind === 'vault_low') {
    // Two-hand plant onto hood / trunk / low wall + knee tuck over edge
    const gather = smoothstep01(clamp01(p / 0.24));
    const over = smoothstep01(clamp01((p - 0.22) / 0.46));
    const stand = smoothstep01(clamp01((p - 0.66) / 0.34));
    const mid = gather * (1 - stand);

    bodyPosY = lerp(-0.14 * gather, -0.18, over * (1 - stand)) * (1 - stand);
    bodyRotZ = lerp(-0.48 * gather, -0.26, over) * (1 - stand);
    bodyRotY = (rightLeads ? -0.18 : 0.18) * Math.sin(clamp01((p - 0.15) / 0.65) * Math.PI);
    bodyRotX = (rightLeads ? 0.08 : -0.08) * over * (1 - stand);
    headRotZ = 0.26 * mid;

    // Hands reach down/forward to plant on hood/wall edge, then release as torso stands
    leadArmZ = lerp(1.15 * gather, 0.32, over) * (1 - stand);
    leadElbowZ = lerp(0.32 * gather, 0.92, over) * (1 - stand);
    trailArmZ = lerp(1.22 * gather, 0.44, over) * (1 - stand);
    trailElbowZ = lerp(0.36 * gather, 0.85, over) * (1 - stand);
    leadArmFlare = 0.22 * mid;
    trailArmFlare = 0.24 * mid;

    // Lead knee tucks high onto top; trail leg pushes off and sweeps after
    const kneeTuck = Math.sin(clamp01((p - 0.08) / 0.68) * Math.PI);
    const trailTuck = Math.sin(clamp01((p - 0.28) / 0.64) * Math.PI);
    leadLegZ = lerp(1.58 * kneeTuck, 0, stand);
    leadKneeZ = lerp(-1.82 * kneeTuck, 0, stand);
    trailLegZ = lerp(-0.34 * gather, 0.96 * trailTuck, over) * (1 - stand);
    trailKneeZ = lerp(-0.32 * gather, -1.25 * trailTuck, over) * (1 - stand);
  } else if (climb.kind === 'climb_mid') {
    // Car roof / SUV / waist-to-chest wall: reach lip, pull chest up, knee hook & press up
    const reach = smoothstep01(clamp01(p / 0.22));
    const pull = smoothstep01(clamp01((p - 0.20) / 0.38));
    const mantle = smoothstep01(clamp01((p - 0.52) / 0.28));
    const stand = smoothstep01(clamp01((p - 0.74) / 0.26));
    const active = 1 - stand;

    const leanIn = lerp(-0.18 * reach, -0.44, pull);
    bodyPosY = lerp(-0.10 * reach, -0.22, mantle) * active;
    bodyRotZ = lerp(leanIn, -0.28, mantle) * active;
    bodyRotY = (rightLeads ? -0.22 : 0.22) * pull * active;
    bodyRotX = (rightLeads ? 0.09 : -0.09) * mantle * active;
    headRotZ = lerp(0.24 * reach, 0.14, mantle) * active;

    // Arms reach high up to roof edge, bend deeply to pull body up, then push down to stand
    const reachArm = lerp(1.88, 2.12, hNorm);
    const armPhase1 = lerp(reachArm * reach, 0.96, pull);
    leadArmZ = lerp(armPhase1, 0.26, mantle) * active;
    leadElbowZ = lerp(lerp(0.28 * reach, 1.38, pull), 0.72, mantle) * active;
    trailArmZ = lerp(lerp((reachArm - 0.12) * reach, 1.04, pull), 0.34, mantle) * active;
    trailElbowZ = lerp(lerp(0.34 * reach, 1.32, pull), 0.76, mantle) * active;
    leadArmFlare = (0.28 + 0.10 * pull) * active;
    trailArmFlare = (0.28 + 0.08 * pull) * active;

    // High knee hook onto roof edge while trail leg braces against door/wall
    const hookWave = smoothstep01(clamp01((p - 0.24) / 0.34)) * (1 - stand);
    const trailRise = smoothstep01(clamp01((p - 0.50) / 0.30)) * (1 - stand);
    leadLegZ = lerp(0.28 * reach, 1.72, hookWave) * active;
    leadKneeZ = lerp(-0.56 * reach, -1.94, hookWave) * active;
    trailLegZ = lerp(-0.34 * reach, 0.86, trailRise) * active;
    trailKneeZ = lerp(-0.48 * reach, -1.16, trailRise) * active;
  } else {
    // climb_high: explosive jump-grab overhead, pull-up with wall leg scramble, heave over lip
    const jumpGrab = smoothstep01(clamp01(p / 0.22));
    const pullUp = smoothstep01(clamp01((p - 0.22) / 0.40));
    const heave = smoothstep01(clamp01((p - 0.56) / 0.26));
    const stand = smoothstep01(clamp01((p - 0.78) / 0.22));
    const active = 1 - stand;

    const hangBack = lerp(0.08 * jumpGrab, -0.34, pullUp);
    bodyPosY = lerp(-0.08 * jumpGrab, -0.25, heave) * active;
    bodyRotZ = lerp(hangBack, -0.46, heave) * active;
    bodyRotY = (rightLeads ? -0.25 : 0.25) * pullUp * active;
    bodyRotX = (rightLeads ? 0.10 : -0.10) * heave * active;
    headRotZ = lerp(-0.32 * jumpGrab, 0.22, heave) * active;

    // Overhead straight-arm grab pulling into deep elbow flexion and downward palm press
    const overheadZ = lerp(2.42, 2.72, hNorm);
    const armPull = lerp(overheadZ * jumpGrab, 1.08, pullUp);
    leadArmZ = lerp(armPull, 0.28, heave) * active;
    leadElbowZ = lerp(lerp(0.18 * jumpGrab, 1.62, pullUp), 0.78, heave) * active;
    trailArmZ = lerp(lerp((overheadZ - 0.1) * jumpGrab, 1.15, pullUp), 0.34, heave) * active;
    trailElbowZ = lerp(lerp(0.22 * jumpGrab, 1.54, pullUp), 0.82, heave) * active;
    leadArmFlare = (0.34 + 0.12 * (1 - heave)) * active;
    trailArmFlare = (0.34 + 0.10 * (1 - heave)) * active;

    // Wall leg kick during pull-up, then high knee mantle over the ledge
    const kick = Math.sin(clamp01((p - 0.12) / 0.42) * Math.PI * 1.5);
    const kneeHook = smoothstep01(clamp01((p - 0.38) / 0.28)) * active;
    const trailFollow = smoothstep01(clamp01((p - 0.58) / 0.26)) * active;
    leadLegZ = lerp(0.32 * jumpGrab + 0.26 * Math.max(0, kick), 1.84, kneeHook) * active;
    leadKneeZ = lerp(-0.62 * jumpGrab - 0.34 * Math.max(0, kick), -2.04, kneeHook) * active;
    trailLegZ = lerp(-0.24 * jumpGrab - 0.22 * Math.max(0, -kick), 0.92, trailFollow) * active;
    trailKneeZ = lerp(-0.74 * jumpGrab, -1.24, trailFollow) * active;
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
