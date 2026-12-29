import { clamp } from '../../game/mathUtils';
import type { PlayerState, Vehicle } from '../../game/types';
import { ABURRA_LAMP_VARIANT_SPECS } from './aburraStreetLamps';
import type { AburraLampVariant } from './geometry/common';

export interface AburraLampPhysicsSpec {
  massKg: number;
  collisionRadiusM: number;
  heightM: number;
  /** Minimum planar speed (m/s) for a 4-wheel vehicle to shear this pole down. */
  carKnockMinSpeed: number;
  /** Minimum into-pole speed (m/s) for a 4-wheel vehicle to shear this pole down. */
  carKnockMinIntoSpeed: number;
  /** Ratio of motorcycle maxSpeed required to knock down this pole (> 1.0 resists motos). */
  motoKnockSpeedRatio: number;
  /** Effective mass multiplier for vehicle deceleration/recoil on impact. */
  recoilFactor: number;
}

/**
 * Medellín street-furniture impact tuning per variant.
 * `cobra` and `ornamental` yield easily; tall `avenue` masts and concrete `utility`
 * poles resist light impacts and impart stronger deceleration/recoil.
 */
export const ABURRA_LAMP_PHYSICS_SPECS: Record<AburraLampVariant, AburraLampPhysicsSpec> = {
  ornamental: {
    massKg: 65,
    collisionRadiusM: 0.2,
    heightM: ABURRA_LAMP_VARIANT_SPECS.ornamental.lensHeightM + 0.45,
    carKnockMinSpeed: 3.2,
    carKnockMinIntoSpeed: 2.0,
    motoKnockSpeedRatio: 0.65,
    recoilFactor: 1.05,
  },
  cobra: {
    massKg: 115,
    collisionRadiusM: 0.24,
    heightM: ABURRA_LAMP_VARIANT_SPECS.cobra.lensHeightM + 0.2,
    carKnockMinSpeed: 4.5,
    carKnockMinIntoSpeed: 2.8,
    motoKnockSpeedRatio: 0.85,
    recoilFactor: 1.25,
  },
  avenue: {
    massKg: 210,
    collisionRadiusM: 0.3,
    heightM: ABURRA_LAMP_VARIANT_SPECS.avenue.lensHeightM + 0.2,
    carKnockMinSpeed: 7.2,
    carKnockMinIntoSpeed: 4.4,
    motoKnockSpeedRatio: 1.05,
    recoilFactor: 1.6,
  },
  utility: {
    massKg: 320,
    collisionRadiusM: 0.32,
    heightM: ABURRA_LAMP_VARIANT_SPECS.utility.lensHeightM + 0.65,
    carKnockMinSpeed: 9.8,
    carKnockMinIntoSpeed: 6.0,
    motoKnockSpeedRatio: 1.25,
    recoilFactor: 2.05,
  },
};

export const LAMP_MAX_FALL_ANGLE_RAD = Math.PI * 0.485; // ~87 deg resting just above ground
export const LAMP_SPATIAL_CELL_SIZE_M = 32;
export const LAMP_NPC_CHECK_RADIUS_M = 95;

export type AburraLampState = 'intact' | 'falling' | 'fallen';

export interface AburraKnockableLamp {
  tileKey: string;
  streetLampIdx: number;
  variant: AburraLampVariant;
  variantIndex: number;
  txIndex: number;
  poolIndex: number;
  poolIsSidewalk: boolean;
  localX: number;
  localY: number;
  localZ: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  rotY: number;
  headX: number;
  headY: number;
  headZ: number;
  state: AburraLampState;
  broken: boolean;
  fallAngleRad: number;
  fallAngularVel: number;
  fallDirX: number;
  fallDirZ: number;
  bumpCooldown: number;
  needsMatrixSync: boolean;
}

export interface AburraLampCollisionCallbacks {
  onLampKnocked?: (
    lamp: AburraKnockableLamp,
    veh: Vehicle,
    intoSpeed: number,
    involvesPlayer: boolean
  ) => void;
  onLampBump?: (
    lamp: AburraKnockableLamp,
    veh: Vehicle,
    intoSpeed: number,
    involvesPlayer: boolean
  ) => void;
}

function cellKey(cx: number, cz: number): number {
  return ((cx + 8192) << 14) ^ (cz + 8192);
}

/**
 * Lightweight cell-hashed spatial index holding ONLY streetlamps from mounted `near` tiles.
 * Supports zero-allocation proximity queries and clean O(tileLamps) removal on `unloadTile`.
 */
export class AburraLampSpatialIndex {
  private readonly cells = new Map<number, AburraKnockableLamp[]>();
  private readonly byTile = new Map<string, AburraKnockableLamp[]>();
  private readonly falling = new Set<AburraKnockableLamp>();
  private readonly dirty = new Set<AburraKnockableLamp>();
  private readonly cellSize: number;
  private totalCount = 0;

  constructor(cellSizeM = LAMP_SPATIAL_CELL_SIZE_M) {
    this.cellSize = cellSizeM;
  }

  get size(): number {
    return this.totalCount;
  }

  get fallingCount(): number {
    return this.falling.size;
  }

  get dirtyLamps(): ReadonlySet<AburraKnockableLamp> {
    return this.dirty;
  }

  get fallingLamps(): ReadonlySet<AburraKnockableLamp> {
    return this.falling;
  }

  registerTile(tileKey: string, lamps: ReadonlyArray<AburraKnockableLamp>): void {
    if (this.byTile.has(tileKey)) {
      this.removeTile(tileKey);
    }
    if (lamps.length === 0) return;

    const stored: AburraKnockableLamp[] = new Array(lamps.length);
    for (let i = 0; i < lamps.length; i++) {
      const lamp = lamps[i];
      stored[i] = lamp;
      const cx = Math.floor(lamp.worldX / this.cellSize);
      const cz = Math.floor(lamp.worldZ / this.cellSize);
      const key = cellKey(cx, cz);
      let bucket = this.cells.get(key);
      if (!bucket) {
        bucket = [];
        this.cells.set(key, bucket);
      }
      bucket.push(lamp);
      this.totalCount++;
    }
    this.byTile.set(tileKey, stored);
  }

  removeTile(tileKey: string): void {
    const stored = this.byTile.get(tileKey);
    if (!stored) return;
    this.byTile.delete(tileKey);

    for (let i = 0; i < stored.length; i++) {
      const lamp = stored[i];
      this.falling.delete(lamp);
      this.dirty.delete(lamp);
      const cx = Math.floor(lamp.worldX / this.cellSize);
      const cz = Math.floor(lamp.worldZ / this.cellSize);
      const key = cellKey(cx, cz);
      const bucket = this.cells.get(key);
      if (bucket) {
        const idx = bucket.indexOf(lamp);
        if (idx >= 0) {
          bucket[idx] = bucket[bucket.length - 1];
          bucket.pop();
        }
        if (bucket.length === 0) {
          this.cells.delete(key);
        }
      }
      this.totalCount--;
      // Reset lamp state cleanly so nothing retains knocked-down state if reused
      lamp.state = 'intact';
      lamp.broken = false;
      lamp.fallAngleRad = 0;
      lamp.fallAngularVel = 0;
      lamp.bumpCooldown = 0;
      lamp.needsMatrixSync = false;
    }
  }

  clear(): void {
    this.cells.clear();
    this.byTile.clear();
    this.falling.clear();
    this.dirty.clear();
    this.totalCount = 0;
  }

  markFalling(lamp: AburraKnockableLamp): void {
    this.falling.add(lamp);
    this.dirty.add(lamp);
    lamp.needsMatrixSync = true;
  }

  markDirty(lamp: AburraKnockableLamp): void {
    this.dirty.add(lamp);
    lamp.needsMatrixSync = true;
  }

  clearDirty(): void {
    this.dirty.forEach((l) => {
      l.needsMatrixSync = false;
    });
    this.dirty.clear();
  }

  /**
   * Zero-allocation proximity query writing nearby lamps into `out`.
   */
  queryNearbyInPlace(
    x: number,
    z: number,
    radiusM: number,
    out: AburraKnockableLamp[]
  ): number {
    out.length = 0;
    if (this.totalCount === 0) return 0;

    const minCx = Math.floor((x - radiusM) / this.cellSize);
    const maxCx = Math.floor((x + radiusM) / this.cellSize);
    const minCz = Math.floor((z - radiusM) / this.cellSize);
    const maxCz = Math.floor((z + radiusM) / this.cellSize);
    const rSq = radiusM * radiusM;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.cells.get(cellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const lamp = bucket[i];
          const dx = lamp.worldX - x;
          const dz = lamp.worldZ - z;
          if (dx * dx + dz * dz <= rSq) {
            out.push(lamp);
          }
        }
      }
    }
    return out.length;
  }

  /**
   * Advances hinged fall physics strictly for currently falling lamps (typically 0–3).
   */
  stepFalling(dt: number): void {
    if (this.falling.size === 0) return;
    const clampedDt = Math.min(0.05, Math.max(0.0001, dt));

    this.falling.forEach((lamp) => {
      const spec = ABURRA_LAMP_PHYSICS_SPECS[lamp.variant];
      const torqueAccel = (15.5 / Math.max(2.6, spec.heightM * 0.45)) * Math.sin(Math.max(0.22, lamp.fallAngleRad));
      lamp.fallAngularVel += torqueAccel * clampedDt;
      lamp.fallAngleRad += lamp.fallAngularVel * clampedDt;

      if (lamp.fallAngleRad >= LAMP_MAX_FALL_ANGLE_RAD) {
        lamp.fallAngleRad = LAMP_MAX_FALL_ANGLE_RAD;
        if (lamp.fallAngularVel > 1.8) {
          // Single damped metallic/concrete bounce against curb/asphalt
          lamp.fallAngularVel = -lamp.fallAngularVel * 0.22;
        } else {
          lamp.fallAngularVel = 0;
          lamp.state = 'fallen';
          this.falling.delete(lamp);
        }
      }
      this.dirty.add(lamp);
      lamp.needsMatrixSync = true;
    });
  }
}

const _obbOut = { hit: false, nx: 0, nz: 0, overlap: 0, contactX: 0, contactZ: 0 };

function resolveObbVsCircleInPlace(
  vx: number,
  vz: number,
  heading: number,
  halfL: number,
  halfW: number,
  cx: number,
  cz: number,
  radius: number
): boolean {
  const fwdX = Math.cos(heading);
  const fwdZ = Math.sin(heading);
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const dx = cx - vx;
  const dz = cz - vz;
  const lf = dx * fwdX + dz * fwdZ;
  const lr = dx * rightX + dz * rightZ;

  const cf = clamp(lf, -halfL, halfL);
  const cr = clamp(lr, -halfW, halfW);

  const qx = vx + fwdX * cf + rightX * cr;
  const qz = vz + fwdZ * cf + rightZ * cr;
  const px = qx - cx;
  const pz = qz - cz;
  const distSq = px * px + pz * pz;

  if (distSq >= radius * radius) {
    _obbOut.hit = false;
    return false;
  }

  if (distSq > 1e-8) {
    const dist = Math.sqrt(distSq);
    _obbOut.hit = true;
    _obbOut.nx = px / dist;
    _obbOut.nz = pz / dist;
    _obbOut.overlap = radius - dist;
    _obbOut.contactX = cx + _obbOut.nx * radius * 0.5;
    _obbOut.contactZ = cz + _obbOut.nz * radius * 0.5;
    return true;
  }

  const df = halfL - Math.abs(lf);
  const dr = halfW - Math.abs(lr);
  if (df < dr) {
    const sign = lf >= 0 ? -1 : 1;
    _obbOut.nx = fwdX * sign;
    _obbOut.nz = fwdZ * sign;
    _obbOut.overlap = df + radius;
  } else {
    const sign = lr >= 0 ? -1 : 1;
    _obbOut.nx = rightX * sign;
    _obbOut.nz = rightZ * sign;
    _obbOut.overlap = dr + radius;
  }
  _obbOut.hit = true;
  _obbOut.contactX = cx;
  _obbOut.contactZ = cz;
  return true;
}

const _queryScratch: AburraKnockableLamp[] = [];

export interface LampCollisionCoordFns {
  lngToX: (lng: number) => number;
  latToZ: (lat: number) => number;
  xToLng: (x: number) => number;
  zToLat: (z: number) => number;
  surfaceHeightAtXZ: (x: number, z: number) => number;
}

/**
 * Checks proximity collisions strictly for the player vehicle and nearby pursuing/close
 * vehicles against mounted `near` tile streetlamps using the spatial index (0 allocations).
 * Returns true if any lamp was knocked down on this step (so the SpotLight cache refreshes).
 */
export function stepVehicleAburraLampCollisions(
  vehicles: ReadonlyArray<Vehicle>,
  index: AburraLampSpatialIndex,
  player: PlayerState,
  coords: LampCollisionCoordFns,
  dt: number,
  callbacks?: AburraLampCollisionCallbacks
): boolean {
  if (index.size === 0 || vehicles.length === 0) return false;

  const px = coords.lngToX(player.lng);
  const pz = coords.latToZ(player.lat);
  const npcRadSq = LAMP_NPC_CHECK_RADIUS_M * LAMP_NPC_CHECK_RADIUS_M;
  let anyKnocked = false;

  for (let vi = 0; vi < vehicles.length; vi++) {
    const v = vehicles[vi];
    const involvesPlayer = v.occupiedBy === 'player' && player.vehicleId === v.id;
    const isPursuit = (v.kind === 'police' || v.kind === 'police_moto') && v.occupiedBy === 'npc';
    if (!involvesPlayer && !isPursuit && Math.abs(v.speed) < 2.5 && Math.abs(v.lateralSpeed) < 1.5) {
      continue;
    }

    const vx = coords.lngToX(v.lng);
    const vz = coords.latToZ(v.lat);
    if (!involvesPlayer && !isPursuit) {
      const dpx = vx - px;
      const dpz = vz - pz;
      if (dpx * dpx + dpz * dpz > npcRadSq) continue;
    }

    const halfL = v.lengthM * 0.5;
    const halfW = v.widthM * 0.5;
    const vehBoundR = Math.hypot(halfL, halfW) + 0.5;
    const count = index.queryNearbyInPlace(vx, vz, vehBoundR, _queryScratch);
    if (count === 0) continue;

    const vehBodyY = v.bodyY ?? coords.surfaceHeightAtXZ(vx, vz);
    const fwdX = Math.cos(v.heading);
    const fwdZ = Math.sin(v.heading);
    const rightX = -fwdZ;
    const rightZ = fwdX;
    const velX = fwdX * v.speed + rightX * v.lateralSpeed;
    const velZ = fwdZ * v.speed + rightZ * v.lateralSpeed;
    const planarSpeed = Math.hypot(velX, velZ);
    const isMoto = v.kind === 'moto' || v.kind === 'police_moto';

    for (let i = 0; i < count; i++) {
      const lamp = _queryScratch[i];
      if (lamp.bumpCooldown > 0) {
        lamp.bumpCooldown = Math.max(0, lamp.bumpCooldown - dt);
      }
      if (lamp.state !== 'intact') continue;

      const spec = ABURRA_LAMP_PHYSICS_SPECS[lamp.variant];
      if (vehBodyY > lamp.worldY + spec.heightM + 0.25) continue;

      if (
        !resolveObbVsCircleInPlace(
          vx,
          vz,
          v.heading,
          halfL,
          halfW,
          lamp.worldX,
          lamp.worldZ,
          spec.collisionRadiusM
        )
      ) {
        continue;
      }

      const nx = _obbOut.nx;
      const nz = _obbOut.nz;
      const intoSpeed = Math.max(0, -(velX * nx + velZ * nz));

      const canKnock = isMoto
        ? planarSpeed >= v.maxSpeed * spec.motoKnockSpeedRatio &&
          intoSpeed >= v.maxSpeed * spec.motoKnockSpeedRatio * 0.65
        : planarSpeed >= spec.carKnockMinSpeed && intoSpeed >= spec.carKnockMinIntoSpeed;

      if (canKnock) {
        let dirX = velX;
        let dirZ = velZ;
        const dirLen = Math.hypot(dirX, dirZ);
        if (dirLen > 0.5) {
          dirX /= dirLen;
          dirZ /= dirLen;
        } else {
          dirX = -nx;
          dirZ = -nz;
        }

        lamp.state = 'falling';
        lamp.broken = true;
        lamp.fallDirX = dirX;
        lamp.fallDirZ = dirZ;
        lamp.fallAngleRad = 0.08;
        lamp.fallAngularVel = clamp(2.2 + intoSpeed * 0.16, 2.4, 5.8);
        lamp.bumpCooldown = 0.25;
        index.markFalling(lamp);
        anyKnocked = true;

        // Recoil/deceleration proportional to pole variant mass
        const retain = clamp(v.mass / (v.mass + spec.massKg * spec.recoilFactor), 0.62, 0.96);
        const postVx = velX * retain;
        const postVz = velZ * retain;
        v.speed = postVx * fwdX + postVz * fwdZ;
        v.lateralSpeed = postVx * rightX + postVz * rightZ;

        const leverX = _obbOut.contactX - vx;
        const leverZ = _obbOut.contactZ - vz;
        const inertia = Math.max(90, (v.mass * (v.lengthM * v.lengthM + v.widthM * v.widthM)) / 12);
        const dvX = postVx - velX;
        const dvZ = postVz - velZ;
        const yawKick = clamp((leverX * dvZ - leverZ * dvX) * (v.mass / inertia) * 0.42, -3.5, 3.5);
        v.yawVel = clamp((v.yawVel ?? 0) + yawKick, -6.5, 6.5);
        v.pitchVel = clamp((v.pitchVel ?? 0) + 0.9 + spec.recoilFactor * 0.25, -4.0, 4.0);
        v.suspVel = (v.suspVel ?? 0) + 0.45;
        const sev = Math.min(1, intoSpeed / Math.max(14, v.maxSpeed));
        const dmgScale = spec.massKg / 120;
        v.hp = Math.max(0, v.hp - sev * 4.5 * dmgScale);
        v.frontDamage = Math.min(1, v.frontDamage + sev * 0.12 * dmgScale);
        v.hitFlash = 1;
        v.impactShudder = Math.max(v.impactShudder ?? 0, clamp(0.24 + sev * 0.45 * dmgScale, 0.24, 0.95));

        callbacks?.onLampKnocked?.(lamp, v, intoSpeed, involvesPlayer);
      } else {
        // Elastic push-out against intact pole (harder bounce on concrete utility/avenue)
        const outX = vx + nx * _obbOut.overlap;
        const outZ = vz + nz * _obbOut.overlap;
        v.lng = outX === vx ? v.lng : coords.xToLng(outX);
        v.lat = outZ === vz ? v.lat : coords.zToLat(outZ);

        const tangVx = velX + intoSpeed * nx;
        const tangVz = velZ + intoSpeed * nz;
        const bounce = intoSpeed > 5.0 ? (lamp.variant === 'utility' ? 0.2 : 0.12) : 0.06;
        const tangRetain = intoSpeed > 5.0 ? 0.72 : 0.88;
        const postVx = tangVx * tangRetain + nx * intoSpeed * bounce;
        const postVz = tangVz * tangRetain + nz * intoSpeed * bounce;
        v.speed = postVx * fwdX + postVz * fwdZ;
        v.lateralSpeed = postVx * rightX + postVz * rightZ;

        if (intoSpeed > 1.8 && lamp.bumpCooldown <= 0) {
          lamp.bumpCooldown = 0.18;
          v.impactShudder = Math.max(v.impactShudder ?? 0, Math.min(0.42, intoSpeed * 0.07));
          callbacks?.onLampBump?.(lamp, v, intoSpeed, involvesPlayer);
        }
      }
    }
  }

  return anyKnocked;
}
