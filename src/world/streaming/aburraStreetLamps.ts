import type {
  DecodedHeightGrid,
  TileBuilding,
  TileCrossing,
  TileData,
  TilePlaza,
  TilePropPoint,
  TileRail,
  TileTree,
  TileWater,
} from './types';
import type {
  AburraLampVariant,
  ConformedRoadProfile,
  TileOrientedPropInstance,
} from './geometry/common';
import {
  BRIDGE_SIDEWALK_WIDTH_M,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_WIDTH_M,
  TREE_ROW_SPACING_M,
} from './geometry/common';
import type { ComputedJunction } from './roadJunctions';
import { sampleLocalTileHeightY } from './geometry/terrain';
import { pointInPolyXZ } from './geometry/terrainGrading';

/**
 * Shared geometric constants matching Caldas clásico (`src/game/streetLamps.ts`)
 * so cobra-head pole models, luminaire lenses, volumetric cones, ground pools,
 * and dynamic SpotLights align identically without pulling classic map data
 * into geometry workers.
 */
export const ABURRA_LAMP_ARM_REACH_M = 1.68;
export const ABURRA_LAMP_LENS_HEIGHT_M = 5.96;
export const ABURRA_LAMP_CURB_OFFSET_M = 0.48;
export const ABURRA_LAMP_TARGET_REACH_M = 2.45;

export const ABURRA_LAMP_MIN_SPACING_ANY_M = 13.5;
export const ABURRA_LAMP_MIN_SPACING_SAME_SIDE_M = 18.0;
/**
 * Inset from each tile edge so lamps generated independently on neighboring
 * tiles are guaranteed to stay at least 13.5 m apart across tile seams.
 */
export const ABURRA_LAMP_TILE_BORDER_INSET_M = 6.75;
export const ABURRA_LAMP_MAX_PER_TILE = 96;

/** Real-world obstacle clearances (meters) from existing TileData layers. */
export const ABURRA_LAMP_CROSSING_CLEARANCE_M = 3.2;
export const ABURRA_LAMP_SIGNAL_CLEARANCE_M = 3.0;
export const ABURRA_LAMP_TREE_CLEARANCE_M = 2.8;
export const ABURRA_LAMP_RAIL_VIADUCT_CLEARANCE_M = 5.0;
export const ABURRA_LAMP_RAIL_SURFACE_CLEARANCE_M = 4.2;
export const ABURRA_LAMP_RAIL_CABLE_CLEARANCE_M = 3.5;
export const ABURRA_LAMP_RAIL_VERTICAL_CLEARANCE_M = 8.5;

/** Longitudinal nudge candidates tried before rejecting or flipping a lamp. */
const NUDGE_OFFSETS_M: ReadonlyArray<number> = [0, 1.5, -1.5, 3.0, -3.0];

/**
 * Shared physical dimensions per lamp variant so pole geometry, luminaire lens,
 * volumetric light cone, ground light pool, and dynamic SpotLight stay aligned.
 */
export interface AburraLampVariantSpec {
  armReachM: number;
  lensHeightM: number;
  targetReachM: number;
  coneBottomRadiusM: number;
  poolCX: number;
  poolRX: number;
  poolRZ: number;
  poolXMin: number;
  poolXMax: number;
}

export const ABURRA_LAMP_VARIANT_SPECS: Record<AburraLampVariant, AburraLampVariantSpec> = {
  avenue: {
    armReachM: 2.35,
    lensHeightM: 8.6,
    targetReachM: 3.6,
    coneBottomRadiusM: 3.85,
    poolCX: 3.1,
    poolRX: 7.4,
    poolRZ: 11.2,
    poolXMin: -2.2,
    poolXMax: 10.6,
  },
  cobra: {
    armReachM: ABURRA_LAMP_ARM_REACH_M,
    lensHeightM: ABURRA_LAMP_LENS_HEIGHT_M,
    targetReachM: ABURRA_LAMP_TARGET_REACH_M,
    coneBottomRadiusM: 2.75,
    poolCX: 2.15,
    poolRX: 5.65,
    poolRZ: 8.8,
    poolXMin: -2.0,
    poolXMax: 7.8,
  },
  utility: {
    armReachM: 1.35,
    lensHeightM: 6.85,
    targetReachM: 2.15,
    coneBottomRadiusM: 2.9,
    poolCX: 1.85,
    poolRX: 5.4,
    poolRZ: 8.2,
    poolXMin: -2.0,
    poolXMax: 7.2,
  },
  ornamental: {
    armReachM: 0.0,
    lensHeightM: 4.15,
    targetReachM: 0.0,
    coneBottomRadiusM: 0.0,
    poolCX: 0.0,
    poolRX: 8.2,
    poolRZ: 8.2,
    poolXMin: -8.2,
    poolXMax: 8.2,
  },
};

/** Slope magnitude threshold (dy/dx) above which hillside streets switch to concrete utility poles. */
export const ABURRA_LAMP_UTILITY_SLOPE_THRESHOLD = 0.09;

/**
 * Deterministic Medellín-style streetlamp variant assignment from OSM road metadata.
 */
export function classifyAburraLampVariant(opts: {
  roadClass: number;
  isBridge?: boolean;
  slopeMag?: number;
  inPlazaOrPark?: boolean;
}): AburraLampVariant {
  const { roadClass, isBridge = false, slopeMag = 0, inPlazaOrPark = false } = opts;
  if (inPlazaOrPark && !isBridge && roadClass >= 3) return 'ornamental';
  if (roadClass <= 1 || (isBridge && roadClass <= 2)) return 'avenue';
  if (!isBridge && !inPlazaOrPark && (roadClass >= 3 || slopeMag >= ABURRA_LAMP_UTILITY_SLOPE_THRESHOLD)) {
    return 'utility';
  }
  return 'cobra';
}

/**
 * Deterministic hash deciding whether a concrete `utility` pole mounts a cylindrical
 * distribution transformer (~22%), avoiding any extra serialized field in the tile cache.
 */
export function hasUtilityTransformer(x: number, z: number): boolean {
  const ix = Math.round(x * 2) | 0;
  const iz = Math.round(z * 2) | 0;
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) % 100 < 22;
}

export interface AburraLampSpacingRule {
  spacingM: number;
  alternateSides: boolean;
  skip: boolean;
}

/**
 * Longitudinal spacing and side alternation per OSM road class.
 * Bridges use slightly wider spacing to frame viaducts cleanly without clutter.
 */
export function getAburraLampSpacingForRoadClass(
  roadClass: number,
  widthM: number,
  isBridge = false
): AburraLampSpacingRule {
  if (roadClass >= 5) return { spacingM: 999, alternateSides: false, skip: true };
  if (isBridge) {
    const base = roadClass === 0 ? 30 : roadClass === 1 ? 32 : 34;
    return { spacingM: base, alternateSides: widthM >= 6.0, skip: false };
  }
  if (roadClass === 0) return { spacingM: 25, alternateSides: true, skip: false };
  if (roadClass === 1) return { spacingM: 27, alternateSides: true, skip: false };
  if (roadClass === 2) return { spacingM: 30, alternateSides: true, skip: false };
  if (roadClass === 3) return { spacingM: 34, alternateSides: true, skip: false };
  // roadClass === 4 (service lanes): only light reasonably wide lanes
  if (widthM < 4.2) return { spacingM: 999, alternateSides: false, skip: true };
  return { spacingM: 42, alternateSides: false, skip: false };
}

/**
 * Compresses longitudinal spacing by up to ~28% on tight curves so light pools
 * stay continuously on the carriageway instead of drifting outward.
 */
export function computeCurvatureSpacingFactor(
  t0x: number,
  t0z: number,
  t1x: number,
  t1z: number
): number {
  const dot = clamp(t0x * t1x + t0z * t1z, -1, 1);
  // Straight or gentle bend (<= ~18 deg): keep nominal spacing
  if (dot >= 0.95) return 1.0;
  // Tight bend (>= ~42 deg): compress to 0.72 (-28%)
  if (dot <= 0.74) return 0.72;
  const u = (0.95 - dot) / (0.95 - 0.74);
  return 1.0 - u * 0.28;
}

export interface AburraStreetLampParams {
  tile: TileData;
  roadProfiles: ReadonlyArray<ConformedRoadProfile>;
  gradedGrid: DecodedHeightGrid;
  tileSizeM: number;
  junctions?: ReadonlyArray<ComputedJunction>;
  sidewalkWidthM?: number;
  bridgeSidewalkWidthM?: number;
  maxLampsPerTile?: number;
  borderInsetM?: number;
}

interface PlacedLampEntry {
  x: number;
  z: number;
  fx: number;
  fz: number;
}

interface PointObstacle {
  x: number;
  z: number;
  radiusSq: number;
}

interface BboxRoadSeg {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  halfW: number;
  profileIdx: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BboxBuilding {
  xs: number[];
  zs: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BboxWater {
  isArea: boolean;
  xs: number[];
  zs: number[];
  halfW: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BboxAreaPoly {
  xs: number[];
  zs: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  isPlaza: boolean;
  areaM2: number;
}

interface BboxRailSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ay: number | null;
  by: number | null;
  isBridge: boolean;
  clearance: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function hashGridKey(cx: number, cz: number): number {
  return ((cx + 2048) << 12) ^ (cz + 2048);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function quadrantIndex(x: number, z: number): number {
  return (x >= 0 ? 1 : 0) + (z >= 0 ? 2 : 0);
}

function buildBuildingIndex(buildings: ReadonlyArray<TileBuilding>): BboxBuilding[] {
  const out: BboxBuilding[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const raw = buildings[i].polyDm;
    if (!raw || raw.length < 6) continue;
    const n = Math.floor(raw.length / 2);
    const xs: number[] = new Array(n);
    const zs: number[] = new Array(n);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const px = raw[k * 2] * 0.1;
      const pz = raw[k * 2 + 1] * 0.1;
      xs[k] = px;
      zs[k] = pz;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    out.push({ xs, zs, minX, maxX, minZ, maxZ });
  }
  return out;
}

function buildWaterIndex(water: ReadonlyArray<TileWater>): BboxWater[] {
  const out: BboxWater[] = [];
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    const raw = w.ptsDm;
    if (!raw || raw.length < 4) continue;
    const n = Math.floor(raw.length / 2);
    const xs: number[] = new Array(n);
    const zs: number[] = new Array(n);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const px = raw[k * 2] * 0.1;
      const pz = raw[k * 2 + 1] * 0.1;
      xs[k] = px;
      zs[k] = pz;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    const isArea = Boolean(w.isPolygon);
    const widthM = w.widthDm > 0 ? w.widthDm * 0.1 : 4.0;
    const halfW = isArea ? 0.5 : Math.max(1.5, widthM * 0.5 + 0.5);
    out.push({
      isArea,
      xs,
      zs,
      halfW,
      minX: minX - halfW,
      maxX: maxX + halfW,
      minZ: minZ - halfW,
      maxZ: maxZ + halfW,
    });
  }
  return out;
}

function buildAreaPolyIndex(
  plazas: ReadonlyArray<TilePlaza> | undefined,
  green: ReadonlyArray<TileData['green'][number]> | undefined
): BboxAreaPoly[] {
  const out: BboxAreaPoly[] = [];
  const pushPoly = (raw: ReadonlyArray<number> | undefined, isPlaza: boolean): void => {
    if (!raw || raw.length < 6) return;
    const n = Math.floor(raw.length / 2);
    const xs: number[] = new Array(n);
    const zs: number[] = new Array(n);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let twiceArea = 0;
    for (let k = 0; k < n; k++) {
      const px = raw[k * 2] * 0.1;
      const pz = raw[k * 2 + 1] * 0.1;
      xs[k] = px;
      zs[k] = pz;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    for (let k = 0; k < n; k++) {
      const nk = (k + 1) % n;
      twiceArea += xs[k] * zs[nk] - xs[nk] * zs[k];
    }
    const areaM2 = Math.abs(twiceArea) * 0.5;
    if (areaM2 < (isPlaza ? 80 : 350)) return;
    out.push({ xs, zs, minX, maxX, minZ, maxZ, isPlaza, areaM2 });
  };
  if (plazas) {
    for (let i = 0; i < plazas.length; i++) pushPoly(plazas[i].ptsDm, true);
  }
  if (green) {
    for (let i = 0; i < green.length; i++) pushPoly(green[i].ptsDm, false);
  }
  return out;
}

function isPointInAreaPoly(
  x: number,
  z: number,
  areas: ReadonlyArray<BboxAreaPoly>,
  plazaOnly = false
): boolean {
  for (let i = 0; i < areas.length; i++) {
    const a = areas[i];
    if (plazaOnly && !a.isPlaza) continue;
    if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
    if (pointInPolyXZ(x, z, a.xs, a.zs)) return true;
  }
  return false;
}

function buildRoadSegIndex(roadProfiles: ReadonlyArray<ConformedRoadProfile>): BboxRoadSeg[] {
  const out: BboxRoadSeg[] = [];
  for (let pIdx = 0; pIdx < roadProfiles.length; pIdx++) {
    const prof = roadProfiles[pIdx];
    if (!prof || prof.count < 2 || prof.road.tunnel || prof.road.roadClass >= 5) continue;
    const pad = prof.halfW + 0.22;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = prof.xs[k];
      const ay = prof.ys[k];
      const az = prof.zs[k];
      const bx = prof.xs[k + 1];
      const by = prof.ys[k + 1];
      const bz = prof.zs[k + 1];
      out.push({
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        halfW: prof.halfW,
        profileIdx: pIdx,
        minX: Math.min(ax, bx) - pad,
        maxX: Math.max(ax, bx) + pad,
        minZ: Math.min(az, bz) - pad,
        maxZ: Math.max(az, bz) + pad,
      });
    }
  }
  return out;
}

function buildPointObstacles(
  crossings: ReadonlyArray<TileCrossing> | undefined,
  signals: ReadonlyArray<TilePropPoint> | undefined,
  trees: ReadonlyArray<TileTree> | undefined
): PointObstacle[] {
  const out: PointObstacle[] = [];
  if (crossings) {
    const rSq = ABURRA_LAMP_CROSSING_CLEARANCE_M * ABURRA_LAMP_CROSSING_CLEARANCE_M;
    for (let i = 0; i < crossings.length; i++) {
      const c = crossings[i];
      out.push({ x: c.xDm * 0.1, z: c.zDm * 0.1, radiusSq: rSq });
    }
  }
  if (signals) {
    const rSq = ABURRA_LAMP_SIGNAL_CLEARANCE_M * ABURRA_LAMP_SIGNAL_CLEARANCE_M;
    for (let i = 0; i < signals.length; i++) {
      const s = signals[i];
      out.push({ x: s.xDm * 0.1, z: s.zDm * 0.1, radiusSq: rSq });
    }
  }
  if (trees) {
    const rSq = ABURRA_LAMP_TREE_CLEARANCE_M * ABURRA_LAMP_TREE_CLEARANCE_M;
    for (let i = 0; i < trees.length; i++) {
      const entry = trees[i];
      if (entry.kind === 'tree' && entry.ptsDm.length >= 2) {
        out.push({ x: entry.ptsDm[0] * 0.1, z: entry.ptsDm[1] * 0.1, radiusSq: rSq });
      } else if (entry.kind === 'tree_row' && entry.ptsDm.length >= 4) {
        const count = Math.floor(entry.ptsDm.length / 2);
        let nextDist = 0;
        let accum = 0;
        for (let k = 0; k < count - 1; k++) {
          const ax = entry.ptsDm[k * 2] * 0.1;
          const az = entry.ptsDm[k * 2 + 1] * 0.1;
          const bx = entry.ptsDm[(k + 1) * 2] * 0.1;
          const bz = entry.ptsDm[(k + 1) * 2 + 1] * 0.1;
          const segLen = Math.hypot(bx - ax, bz - az);
          if (segLen < 0.2) continue;
          while (accum + segLen >= nextDist) {
            const t = clamp((nextDist - accum) / segLen, 0, 1);
            out.push({
              x: ax + (bx - ax) * t,
              z: az + (bz - az) * t,
              radiusSq: rSq,
            });
            nextDist += TREE_ROW_SPACING_M;
          }
          accum += segLen;
        }
      }
    }
  }
  return out;
}

function buildRailSegIndex(rail: ReadonlyArray<TileRail> | undefined): BboxRailSeg[] {
  const out: BboxRailSeg[] = [];
  if (!rail) return out;
  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;
    const isCable = r.kind === 'gondola' || r.kind === 'cable_car';
    const isViaduct = r.bridge || r.kind === 'subway' || r.kind === 'light_rail';
    const clearance = isCable
      ? ABURRA_LAMP_RAIL_CABLE_CLEARANCE_M
      : isViaduct
        ? ABURRA_LAMP_RAIL_VIADUCT_CLEARANCE_M
        : ABURRA_LAMP_RAIL_SURFACE_CLEARANCE_M;
    const hasY = Boolean(r.yDm && r.yDm.length >= n);
    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1;
      const az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1;
      const bz = pts[(k + 1) * 2 + 1] * 0.1;
      out.push({
        ax,
        az,
        bx,
        bz,
        ay: hasY ? r.yDm![k] * 0.1 : null,
        by: hasY ? r.yDm![k + 1] * 0.1 : null,
        isBridge: Boolean(r.bridge),
        clearance,
        minX: Math.min(ax, bx) - clearance,
        maxX: Math.max(ax, bx) + clearance,
        minZ: Math.min(az, bz) - clearance,
        maxZ: Math.max(az, bz) + clearance,
      });
    }
  }
  return out;
}

function isBlockedByBuilding(
  x: number,
  z: number,
  radiusM: number,
  buildings: ReadonlyArray<BboxBuilding>
): boolean {
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (
      x < b.minX - radiusM ||
      x > b.maxX + radiusM ||
      z < b.minZ - radiusM ||
      z > b.maxZ + radiusM
    ) {
      continue;
    }
    if (pointInPolyXZ(x, z, b.xs, b.zs)) return true;
    if (radiusM > 0.05) {
      if (
        pointInPolyXZ(x + radiusM, z, b.xs, b.zs) ||
        pointInPolyXZ(x - radiusM, z, b.xs, b.zs) ||
        pointInPolyXZ(x, z + radiusM, b.xs, b.zs) ||
        pointInPolyXZ(x, z - radiusM, b.xs, b.zs)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isBlockedByPointObstacle(
  x: number,
  z: number,
  obstacles: ReadonlyArray<PointObstacle>
): boolean {
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const dx = x - o.x;
    const dz = z - o.z;
    if (dx * dx + dz * dz < o.radiusSq) return true;
  }
  return false;
}

function isBlockedByRail(
  x: number,
  baseY: number,
  z: number,
  extraPadM: number,
  railSegs: ReadonlyArray<BboxRailSeg>
): boolean {
  for (let i = 0; i < railSegs.length; i++) {
    const s = railSegs[i];
    if (
      x < s.minX - extraPadM ||
      x > s.maxX + extraPadM ||
      z < s.minZ - extraPadM ||
      z > s.maxZ + extraPadM
    ) {
      continue;
    }
    const vx = s.bx - s.ax;
    const vz = s.bz - s.az;
    const lenSq = vx * vx + vz * vz;
    const t = lenSq > 1e-6 ? clamp(((x - s.ax) * vx + (z - s.az) * vz) / lenSq, 0, 1) : 0;
    const dx = x - (s.ax + vx * t);
    const dz = z - (s.az + vz * t);
    const lim = s.clearance + extraPadM;
    if (dx * dx + dz * dz >= lim * lim) continue;
    // Allow ground poles cleanly below very high elevated viaducts / cable cars
    if (s.ay !== null && s.by !== null) {
      const railY = s.ay + (s.by - s.ay) * t;
      if (railY - baseY > ABURRA_LAMP_RAIL_VERTICAL_CLEARANCE_M) continue;
      if (baseY - railY > ABURRA_LAMP_RAIL_VERTICAL_CLEARANCE_M) continue;
    }
    return true;
  }
  return false;
}

function isInWater(x: number, z: number, waterList: ReadonlyArray<BboxWater>): boolean {
  for (let i = 0; i < waterList.length; i++) {
    const w = waterList[i];
    if (x < w.minX || x > w.maxX || z < w.minZ || z > w.maxZ) continue;
    if (w.isArea && w.xs.length >= 3) {
      if (pointInPolyXZ(x, z, w.xs, w.zs)) return true;
    } else {
      const rSq = w.halfW * w.halfW;
      for (let k = 0; k < w.xs.length - 1; k++) {
        const ax = w.xs[k];
        const az = w.zs[k];
        const bx = w.xs[k + 1];
        const bz = w.zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        const t = lenSq > 1e-6 ? clamp(((x - ax) * vx + (z - az) * vz) / lenSq, 0, 1) : 0;
        const dx = x - (ax + vx * t);
        const dz = z - (az + vz * t);
        if (dx * dx + dz * dz <= rSq) return true;
      }
    }
  }
  return false;
}

function isOnOtherRoadAsphalt(
  x: number,
  y: number,
  z: number,
  ownProfileIdx: number,
  padM: number,
  segs: ReadonlyArray<BboxRoadSeg>
): boolean {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.profileIdx === ownProfileIdx) continue;
    if (x < s.minX - padM || x > s.maxX + padM || z < s.minZ - padM || z > s.maxZ + padM) {
      continue;
    }
    const vx = s.bx - s.ax;
    const vz = s.bz - s.az;
    const lenSq = vx * vx + vz * vz;
    const t = lenSq > 1e-6 ? clamp(((x - s.ax) * vx + (z - s.az) * vz) / lenSq, 0, 1) : 0;
    const px = s.ax + vx * t;
    const pz = s.az + vz * t;
    const dx = x - px;
    const dz = z - pz;
    const limit = s.halfW + padM;
    if (dx * dx + dz * dz >= limit * limit) continue;
    const segY = s.ay + (s.by - s.ay) * t;
    // Allow ground poles cleanly underneath high viaducts (> 2.4 m vertical separation)
    if (Math.abs(segY - y) < 2.4) return true;
  }
  return false;
}

function isInsideJunctionInterior(
  x: number,
  y: number,
  z: number,
  junctions: ReadonlyArray<ComputedJunction>
): boolean {
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (x < j.minX || x > j.maxX || z < j.minZ || z > j.maxZ) continue;
    if (j.polyX.length < 3) continue;
    if (Math.abs(j.surfaceY - y) > 2.4) continue;
    if (pointInPolyXZ(x, z, j.polyX, j.polyZ)) return true;
  }
  return false;
}

function snapOsmLampToRoad(
  lamp: TilePropPoint,
  gradedY: number,
  roadProfiles: ReadonlyArray<ConformedRoadProfile>,
  sidewalkWidthM: number
): {
  y: number;
  rotY: number;
  hasSidewalk: boolean;
  slopeX: number;
  slopeZ: number;
  roadClass: number;
  isBridge: boolean;
  slopeMag: number;
  snappedToRoad: boolean;
} {
  const x = lamp.xDm * 0.1;
  const z = lamp.zDm * 0.1;
  let bestDistSq = 18 * 18;
  let bestRotY = 0;
  let bestY = gradedY;
  let bestHasSidewalk = false;
  let bestSlopeX = 0;
  let bestSlopeZ = 0;
  let bestRoadClass = 2;
  let bestIsBridge = false;
  let bestSlopeMag = 0;
  let snappedToRoad = false;

  for (let i = 0; i < roadProfiles.length; i++) {
    const prof = roadProfiles[i];
    if (!prof || prof.count < 2 || prof.road.tunnel) continue;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = prof.xs[k];
      const ay = prof.ys[k];
      const az = prof.zs[k];
      const bx = prof.xs[k + 1];
      const by = prof.ys[k + 1];
      const bz = prof.zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const t = clamp(((x - ax) * vx + (z - az) * vz) / lenSq, 0, 1);
      const px = ax + vx * t;
      const pz = az + vz * t;
      const dx = px - x;
      const dz = pz - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        snappedToRoad = true;
        const dist = Math.sqrt(dSq);
        const segLen = Math.sqrt(lenSq);
        const longSlope = clamp((by - ay) / segLen, -0.25, 0.25);
        const tx = vx / segLen;
        const tz = vz / segLen;
        bestRotY = dSq > 1e-4 ? Math.atan2(-dz, dx) : Math.atan2(-vz, vx);
        bestRoadClass = prof.road.roadClass;
        bestIsBridge = Boolean(prof.road.bridge);
        bestSlopeMag = Math.abs(longSlope);
        const roadHasSw = prof.road.roadClass >= 1 && prof.road.roadClass <= 3;
        const isCloseSidewalk = dist <= prof.halfW + sidewalkWidthM + 1.8;
        const roadY = ay + (by - ay) * t;
        // Use solved road height only when vertically close so ground lamps don't jump onto viaducts
        if (isCloseSidewalk && Math.abs(roadY - gradedY) <= 2.2) {
          bestY = roadHasSw ? roadY + SIDEWALK_CURB_HEIGHT_M : roadY + 0.02;
          bestHasSidewalk = roadHasSw;
          bestSlopeX = tx * longSlope;
          bestSlopeZ = tz * longSlope;
        } else {
          bestY = gradedY;
          bestHasSidewalk = false;
          bestSlopeX = 0;
          bestSlopeZ = 0;
        }
      }
    }
  }

  return {
    y: bestY,
    rotY: bestRotY,
    hasSidewalk: bestHasSidewalk,
    slopeX: bestSlopeX,
    slopeZ: bestSlopeZ,
    roadClass: bestRoadClass,
    isBridge: bestIsBridge,
    slopeMag: bestSlopeMag,
    snappedToRoad,
  };
}

/**
 * Generates deterministic nocturnal streetlamp placements for a Valle de Aburrá `near` tile:
 * - Preserves real OSM `highway=street_lamp` nodes first inside the spatial grid.
 * - Excludes tunnels, buildings, water, crossings, traffic signals, tree trunks, rail/Metro
 *   viaducts/cables, crossing asphalt at same elevation, and junction interiors.
 * - Anchors priority corner lamps near owned intersections before longitudinal sampling.
 * - Compresses spacing on tight curves, tries local ±1.5–3.0 m nudges on obstacle hits, and
 *   balances the per-tile lamp cap fairly across all four tile quadrants.
 * - Enforces a half-spacing border inset so adjacent tiles never double-up across seams.
 */
export function generateAburraTileStreetLamps(
  params: AburraStreetLampParams
): TileOrientedPropInstance[] {
  const { tile, roadProfiles, gradedGrid, tileSizeM } = params;
  const junctions = params.junctions ?? [];
  const sidewalkWidthM = params.sidewalkWidthM ?? SIDEWALK_WIDTH_M;
  const bridgeSidewalkWidthM = params.bridgeSidewalkWidthM ?? BRIDGE_SIDEWALK_WIDTH_M;
  const maxLamps = params.maxLampsPerTile ?? ABURRA_LAMP_MAX_PER_TILE;
  const borderInset = params.borderInsetM ?? ABURRA_LAMP_TILE_BORDER_INSET_M;

  const halfTile = tileSizeM * 0.5;
  const minX = -halfTile + borderInset;
  const maxX = halfTile - borderInset;
  const minZ = -halfTile + borderInset;
  const maxZ = halfTile - borderInset;

  const minAnySq = ABURRA_LAMP_MIN_SPACING_ANY_M * ABURRA_LAMP_MIN_SPACING_ANY_M;
  const minSameSq = ABURRA_LAMP_MIN_SPACING_SAME_SIDE_M * ABURRA_LAMP_MIN_SPACING_SAME_SIDE_M;
  const cellSize = ABURRA_LAMP_MIN_SPACING_SAME_SIDE_M;

  const grid = new Map<number, PlacedLampEntry[]>();
  const quadCounts = [0, 0, 0, 0];
  const softQuadCap = Math.ceil(maxLamps / 4) + 2;
  const out: TileOrientedPropInstance[] = [];

  const registerGrid = (x: number, z: number, fx: number, fz: number): void => {
    const key = hashGridKey(Math.floor(x / cellSize), Math.floor(z / cellSize));
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push({ x, z, fx, fz });
    quadCounts[quadrantIndex(x, z)]++;
  };

  const canPlaceAtSpacing = (x: number, z: number, fx: number, fz: number): boolean => {
    const cx = Math.floor(x / cellSize);
    const cz = Math.floor(z / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(hashGridKey(cx + dx, cz + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const other = bucket[i];
          const ox = x - other.x;
          const oz = z - other.z;
          const dSq = ox * ox + oz * oz;
          if (dSq < minAnySq) return false;
          if (dSq < minSameSq) {
            const dot = fx * other.fx + fz * other.fz;
            if (dot > 0.55) return false;
          }
        }
      }
    }
    return true;
  };

  const areaPolys = buildAreaPolyIndex(tile.plazas, tile.green);

  // 1) Preserve all real OSM street lamps first
  const rawOsmLamps = tile.streetLamps ?? [];
  for (let i = 0; i < rawOsmLamps.length; i++) {
    const lp = rawOsmLamps[i];
    const x = lp.xDm * 0.1;
    const z = lp.zDm * 0.1;
    const gradedY = sampleLocalTileHeightY(gradedGrid, tileSizeM, x, z);
    const snapped = snapOsmLampToRoad(lp, gradedY, roadProfiles, sidewalkWidthM);
    const inPlaza = areaPolys.length > 0 && isPointInAreaPoly(x, z, areaPolys, false);
    const lampVariant: AburraLampVariant =
      !snapped.snappedToRoad && inPlaza
        ? 'ornamental'
        : classifyAburraLampVariant({
            roadClass: snapped.roadClass,
            isBridge: snapped.isBridge,
            slopeMag: snapped.slopeMag,
            inPlazaOrPark: areaPolys.length > 0 && isPointInAreaPoly(x, z, areaPolys, true),
          });
    out.push({
      x,
      y: snapped.y,
      z,
      rotY: snapped.rotY,
      hasSidewalk: snapped.hasSidewalk,
      slopeX: snapped.slopeX,
      slopeZ: snapped.slopeZ,
      lampVariant,
    });
    registerGrid(x, z, Math.cos(snapped.rotY), -Math.sin(snapped.rotY));
  }

  if (out.length >= maxLamps || (roadProfiles.length === 0 && junctions.length === 0 && areaPolys.length === 0)) {
    return out;
  }

  const buildings = buildBuildingIndex(tile.buildings);
  const waterList = buildWaterIndex(tile.water);
  const roadSegs = buildRoadSegIndex(roadProfiles);
  const pointObstacles = buildPointObstacles(tile.crossings, tile.trafficSignals, tile.trees);
  const railSegs = buildRailSegIndex(tile.rail);

  const poleClearanceM = 0.42;
  const headClearanceM = 0.25;
  const asphaltPadM = 0.14;

  const tryPlaceCandidate = (
    lx: number,
    baseY: number,
    refRoadY: number,
    lz: number,
    fx: number,
    fz: number,
    ownProfileIdx: number,
    isBridge: boolean,
    hasSidewalk: boolean,
    slopeX: number,
    slopeZ: number,
    enforceSoftQuadCap: boolean,
    lampVariant: AburraLampVariant
  ): boolean => {
    if (out.length >= maxLamps) return false;
    if (lx < minX || lx > maxX || lz < minZ || lz > maxZ) return false;
    if (enforceSoftQuadCap && quadCounts[quadrantIndex(lx, lz)] >= softQuadCap) return false;

    if (isOnOtherRoadAsphalt(lx, refRoadY, lz, ownProfileIdx, asphaltPadM, roadSegs)) return false;
    if (junctions.length > 0 && !isBridge && isInsideJunctionInterior(lx, refRoadY, lz, junctions)) {
      return false;
    }

    const reachM = ABURRA_LAMP_VARIANT_SPECS[lampVariant].armReachM;
    const headX = lx + fx * reachM;
    const headZ = lz + fz * reachM;

    if (railSegs.length > 0) {
      if (isBlockedByRail(lx, baseY, lz, 0.2, railSegs)) return false;
      if (reachM > 0.05 && isBlockedByRail(headX, baseY, headZ, 0.15, railSegs)) return false;
    }

    if (!isBridge) {
      if (isBlockedByPointObstacle(lx, lz, pointObstacles)) return false;
      if (isInWater(lx, lz, waterList)) return false;
      if (isBlockedByBuilding(lx, lz, poleClearanceM, buildings)) return false;
      if (reachM > 0.05 && isBlockedByBuilding(headX, headZ, headClearanceM, buildings)) return false;
      const groundY = sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz);
      if (Math.abs(baseY - groundY) > 1.8) return false;
    }

    if (!canPlaceAtSpacing(lx, lz, fx, fz)) return false;

    const rotY = Math.atan2(-fz, fx);
    out.push({
      x: lx,
      y: baseY,
      z: lz,
      rotY,
      hasSidewalk,
      slopeX,
      slopeZ,
      lampVariant,
    });
    registerGrid(lx, lz, fx, fz);
    return true;
  };

  // 2) Priority intersection corner anchors (~4.5–6 m from leg cut mouth or corner curve)
  if (junctions.length > 0) {
    const cornerBudget = Math.min(maxLamps, out.length + Math.max(4, Math.floor(maxLamps * 0.35)));
    const sortedJunctions = junctions
      .filter((j) => j.ownedByTile && j.legs.length >= 3)
      .slice()
      .sort((a, b) => {
        if (a.minRoadClass !== b.minRoadClass) return a.minRoadClass - b.minRoadClass;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    for (let ji = 0; ji < sortedJunctions.length && out.length < cornerBudget; ji++) {
      const j = sortedJunctions[ji];
      const hasSw = j.minRoadClass >= 1 && j.minRoadClass <= 3;
      const curbOff = hasSw
        ? Math.min(ABURRA_LAMP_CURB_OFFSET_M, Math.max(0.36, sidewalkWidthM * 0.45))
        : 0.52;

      for (let ci = 0; ci < j.corners.length && out.length < cornerBudget; ci++) {
        const c = j.corners[ci];
        if (!c.ptsX.length || !c.outNX.length) continue;
        const mid = Math.floor(c.ptsX.length / 2);
        const rawX = c.ptsX[mid];
        const rawZ = c.ptsZ[mid];
        const outNx = c.outNX[mid];
        const outNz = c.outNZ[mid];
        const outLen = Math.hypot(outNx, outNz);
        if (outLen < 0.1) continue;
        const unx = outNx / outLen;
        const unz = outNz / outLen;

        // Place just off the corner curve facing inward across the intersection apron
        const lx = rawX + unx * curbOff;
        const lz = rawZ + unz * curbOff;
        const roadY = j.surfaceY + (lx - j.centerX) * j.planeSlopeX + (lz - j.centerZ) * j.planeSlopeZ;
        const baseY = hasSw ? roadY + SIDEWALK_CURB_HEIGHT_M : roadY + 0.02;
        const fx = -unx;
        const fz = -unz;

        // Tangent along corner curve for ±1.5–3.0 m local nudge
        const tx = -unz;
        const tz = unx;
        for (let ni = 0; ni < NUDGE_OFFSETS_M.length; ni++) {
          const nudge = NUDGE_OFFSETS_M[ni];
          const nxPos = lx + tx * nudge;
          const nzPos = lz + tz * nudge;
          const nRoadY =
            j.surfaceY + (nxPos - j.centerX) * j.planeSlopeX + (nzPos - j.centerZ) * j.planeSlopeZ;
          const nBaseY = hasSw ? nRoadY + SIDEWALK_CURB_HEIGHT_M : nRoadY + 0.02;
          const cornerVariant = classifyAburraLampVariant({
            roadClass: j.minRoadClass,
            isBridge: false,
            slopeMag: Math.hypot(j.planeSlopeX, j.planeSlopeZ),
            inPlazaOrPark: areaPolys.length > 0 && isPointInAreaPoly(nxPos, nzPos, areaPolys, true),
          });
          if (
            tryPlaceCandidate(
              nxPos,
              nBaseY,
              nRoadY,
              nzPos,
              fx,
              fz,
              -1,
              false,
              hasSw,
              j.planeSlopeX,
              j.planeSlopeZ,
              true,
              cornerVariant
            )
          ) {
            break;
          }
        }
      }
    }
  }

  // Reserve a small ornamental plaza/park pass early when plazas exist so bustling streets don't starve them
  const placeOrnamentalPlazaAndParkLamps = (maxOrnamental: number): void => {
    if (areaPolys.length === 0 || out.length >= maxLamps || maxOrnamental <= 0) return;
    let placedOrn = 0;
    // Prioritize plazas first, then larger parks
    const orderedAreas = areaPolys.slice().sort((a, b) => {
      if (a.isPlaza !== b.isPlaza) return a.isPlaza ? -1 : 1;
      return b.areaM2 - a.areaM2;
    });
    for (let ai = 0; ai < orderedAreas.length && placedOrn < maxOrnamental && out.length < maxLamps; ai++) {
      const poly = orderedAreas[ai];
      const n = poly.xs.length;
      if (n < 3) continue;
      // Compute rough polygon centroid and full perimeter so lamps divide the loop evenly
      let cx = 0;
      let cz = 0;
      let totalPerim = 0;
      for (let k = 0; k < n; k++) {
        const nk = (k + 1) % n;
        cx += poly.xs[k];
        cz += poly.zs[k];
        totalPerim += Math.hypot(poly.xs[nk] - poly.xs[k], poly.zs[nk] - poly.zs[k]);
      }
      cx /= n;
      cz /= n;
      if (totalPerim < 12.0) continue;

      const targetCount = Math.max(1, Math.round(totalPerim / 20.0));
      const loopSpacingM = clamp(totalPerim / targetCount, 16.0, 24.0);
      const maxLoopDist = totalPerim - loopSpacingM * 0.35;

      let accum = 0;
      let nextDist = loopSpacingM * 0.5;
      for (let k = 0; k < n && placedOrn < maxOrnamental && out.length < maxLamps; k++) {
        const nk = (k + 1) % n;
        const ax = poly.xs[k];
        const az = poly.zs[k];
        const bx = poly.xs[nk];
        const bz = poly.zs[nk];
        const segLen = Math.hypot(bx - ax, bz - az);
        const segEnd = accum + segLen;
        if (segLen < 0.25) {
          accum = segEnd;
          continue;
        }
        while (nextDist <= segEnd && nextDist <= maxLoopDist && placedOrn < maxOrnamental && out.length < maxLamps) {
          const frac = clamp((nextDist - accum) / segLen, 0, 1);
          const ex = ax + (bx - ax) * frac;
          const ez = az + (bz - az) * frac;
          const toCx = cx - ex;
          const toCz = cz - ez;
          const dC = Math.hypot(toCx, toCz);
          if (dC > 1.5) {
            const inset = poly.isPlaza ? 1.4 : 1.1;
            const px = ex + (toCx / dC) * inset;
            const pz = ez + (toCz / dC) * inset;
            const py = sampleLocalTileHeightY(gradedGrid, tileSizeM, px, pz) + 0.02;
            const fx = toCx / dC;
            const fz = toCz / dC;
            // Compute gentle ground gradient so circular pool follows terrain slope
            const gx =
              (sampleLocalTileHeightY(gradedGrid, tileSizeM, px + 1.0, pz) -
                sampleLocalTileHeightY(gradedGrid, tileSizeM, px - 1.0, pz)) *
              0.5;
            const gz =
              (sampleLocalTileHeightY(gradedGrid, tileSizeM, px, pz + 1.0) -
                sampleLocalTileHeightY(gradedGrid, tileSizeM, px, pz - 1.0)) *
              0.5;
            if (
              tryPlaceCandidate(
                px,
                py,
                py,
                pz,
                fx,
                fz,
                -1,
                false,
                false,
                clamp(gx, -0.25, 0.25),
                clamp(gz, -0.25, 0.25),
                true,
                'ornamental'
              )
            ) {
              placedOrn++;
            }
          }
          nextDist += loopSpacingM;
        }
        accum = segEnd;
      }
    }
  };

  if (areaPolys.length > 0 && out.length < maxLamps) {
    placeOrnamentalPlazaAndParkLamps(Math.min(14, Math.floor(maxLamps * 0.18)));
  }

  if (out.length >= maxLamps || roadProfiles.length === 0) {
    return out;
  }

  // 3) Sort road profiles by importance (class 0 -> 4), then deterministic osmId
  const orderedIndices: number[] = [];
  for (let i = 0; i < roadProfiles.length; i++) {
    const p = roadProfiles[i];
    if (!p || p.count < 2 || p.road.tunnel) continue;
    const rule = getAburraLampSpacingForRoadClass(p.road.roadClass, p.halfW * 2, Boolean(p.road.bridge));
    if (rule.skip) continue;
    orderedIndices.push(i);
  }
  if (orderedIndices.length === 0) return out;

  orderedIndices.sort((a, b) => {
    const pa = roadProfiles[a];
    const pb = roadProfiles[b];
    if (pa.road.roadClass !== pb.road.roadClass) return pa.road.roadClass - pb.road.roadClass;
    if (pa.road.osmId !== pb.road.osmId) return pa.road.osmId - pb.road.osmId;
    return a - b;
  });

  // Two-pass longitudinal fill:
  // - Pass 0 enforces soft per-quadrant balance so no single avenue starves other zones.
  // - Pass 1 backfills remaining budget if one quadrant lacks roads (river/mountain tiles).
  const runLongitudinalPass = (enforceSoftQuadCap: boolean): void => {
    for (let oi = 0; oi < orderedIndices.length; oi++) {
      if (out.length >= maxLamps) break;
      const profIdx = orderedIndices[oi];
      const prof = roadProfiles[profIdx];
      const isBridge = Boolean(prof.road.bridge);
      const roadClass = prof.road.roadClass;
      const rule = getAburraLampSpacingForRoadClass(roadClass, prof.halfW * 2, isBridge);
      const hasSidewalk = !isBridge && roadClass >= 1 && roadClass <= 3;

      const lateralDist = isBridge
        ? prof.halfW + Math.min(Math.max(0.32, bridgeSidewalkWidthM * 0.55), 0.55)
        : hasSidewalk
          ? prof.halfW + Math.min(ABURRA_LAMP_CURB_OFFSET_M, Math.max(0.36, sidewalkWidthM * 0.45))
          : prof.halfW + (roadClass === 0 ? 0.58 : 0.42);

      let segStartDist = 0;
      let nextStation = Math.min(rule.spacingM * 0.5, 10);
      let stepIndex = 0;
      let prevTx = 0;
      let prevTz = 0;
      let hasPrevTan = false;

      for (let k = 0; k < prof.count - 1; k++) {
        if (out.length >= maxLamps) break;
        const ax = prof.xs[k];
        const ay = prof.ys[k];
        const az = prof.zs[k];
        const bx = prof.xs[k + 1];
        const by = prof.ys[k + 1];
        const bz = prof.zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const segLen = Math.hypot(vx, vz);
        if (segLen < 0.5) continue;

        const tx = vx / segLen;
        const tz = vz / segLen;
        // Look ahead one segment so curvature compression activates entering a bend
        let curveFactor = 1.0;
        if (hasPrevTan) {
          curveFactor = Math.min(curveFactor, computeCurvatureSpacingFactor(prevTx, prevTz, tx, tz));
        }
        if (k + 2 < prof.count) {
          const nvx = prof.xs[k + 2] - bx;
          const nvz = prof.zs[k + 2] - bz;
          const nLen = Math.hypot(nvx, nvz);
          if (nLen >= 0.5) {
            curveFactor = Math.min(
              curveFactor,
              computeCurvatureSpacingFactor(tx, tz, nvx / nLen, nvz / nLen)
            );
          }
        }
        const effectiveSpacingM = Math.max(
          ABURRA_LAMP_MIN_SPACING_ANY_M,
          rule.spacingM * curveFactor
        );

        // Right-hand perpendicular normal in XZ plane (matches Caldas clásico)
        const nx = tz;
        const nz = -tx;
        const longSlope = clamp((by - ay) / segLen, -0.25, 0.25);
        const slopeX = tx * longSlope;
        const slopeZ = tz * longSlope;
        const segEndDist = segStartDist + segLen;

        while (nextStation <= segEndDist && out.length < maxLamps) {
          const localS = nextStation - segStartDist;
          const preferredSide: -1 | 1 = rule.alternateSides ? (stepIndex % 2 === 0 ? 1 : -1) : 1;
          const sideOrder: ReadonlyArray<-1 | 1> = rule.alternateSides
            ? [preferredSide, preferredSide === 1 ? -1 : 1]
            : [1, -1];

          let placed = false;
          for (let si = 0; si < sideOrder.length && !placed; si++) {
            const side = sideOrder[si];
            const fx = -nx * side;
            const fz = -nz * side;

            // Try exact station first, then ±1.5 m and ±3.0 m longitudinal nudges
            for (let ni = 0; ni < NUDGE_OFFSETS_M.length; ni++) {
              const nudgedLocalS = localS + NUDGE_OFFSETS_M[ni];
              if (nudgedLocalS < 0 || nudgedLocalS > segLen) continue;
              const frac = nudgedLocalS / segLen;
              const cx = ax + vx * frac;
              const cy = ay + (by - ay) * frac;
              const cz = az + vz * frac;
              const lx = cx + nx * side * lateralDist;
              const lz = cz + nz * side * lateralDist;
              const baseY = hasSidewalk
                ? cy + SIDEWALK_CURB_HEIGHT_M
                : isBridge
                  ? cy + 0.04
                  : cy + 0.02;
              const variant = classifyAburraLampVariant({
                roadClass,
                isBridge,
                slopeMag: Math.abs(longSlope),
                inPlazaOrPark:
                  areaPolys.length > 0 && isPointInAreaPoly(lx, lz, areaPolys, true),
              });

              if (
                tryPlaceCandidate(
                  lx,
                  baseY,
                  cy,
                  lz,
                  fx,
                  fz,
                  profIdx,
                  isBridge,
                  hasSidewalk,
                  slopeX,
                  slopeZ,
                  enforceSoftQuadCap,
                  variant
                )
              ) {
                placed = true;
                break;
              }
            }
          }

          stepIndex++;
          nextStation += effectiveSpacingM;
        }

        prevTx = tx;
        prevTz = tz;
        hasPrevTan = true;
        segStartDist = segEndDist;
      }
    }
  };

  runLongitudinalPass(true);
  if (out.length < maxLamps) {
    runLongitudinalPass(false);
  }

  return out;
}
