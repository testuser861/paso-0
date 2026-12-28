import type { DecodedHeightGrid, TileBuilding, TileData, TilePropPoint, TileWater } from './types';
import type {
  ConformedRoadProfile,
  TileOrientedPropInstance,
} from './geometry/common';
import { SIDEWALK_CURB_HEIGHT_M, SIDEWALK_WIDTH_M, BRIDGE_SIDEWALK_WIDTH_M } from './geometry/common';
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

export interface AburraStreetLampParams {
  tile: TileData;
  roadProfiles: ReadonlyArray<ConformedRoadProfile>;
  gradedGrid: DecodedHeightGrid;
  tileSizeM: number;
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

function hashGridKey(cx: number, cz: number): number {
  return ((cx + 2048) << 12) ^ (cz + 2048);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

function snapOsmLampToRoad(
  lamp: TilePropPoint,
  gradedY: number,
  roadProfiles: ReadonlyArray<ConformedRoadProfile>,
  sidewalkWidthM: number
): { y: number; rotY: number; hasSidewalk: boolean; slopeX: number; slopeZ: number } {
  const x = lamp.xDm * 0.1;
  const z = lamp.zDm * 0.1;
  let bestDistSq = 18 * 18;
  let bestRotY = 0;
  let bestY = gradedY;
  let bestHasSidewalk = false;
  let bestSlopeX = 0;
  let bestSlopeZ = 0;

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
        const dist = Math.sqrt(dSq);
        const segLen = Math.sqrt(lenSq);
        const longSlope = clamp((by - ay) / segLen, -0.25, 0.25);
        const tx = vx / segLen;
        const tz = vz / segLen;
        bestRotY = dSq > 1e-4 ? Math.atan2(-dz, dx) : Math.atan2(-vz, vx);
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
  };
}

/**
 * Generates deterministic nocturnal streetlamp placements for a Valle de Aburrá `near` tile:
 * - Preserves real OSM `highway=street_lamp` nodes first inside the spatial grid.
 * - Populates vehicular roads (and viaduct/bridge parapets) using the classic spacing/alternation
 *   rules adapted to solved 3D `roadProfiles`, raised sidewalks, hills, tunnels, buildings, and water.
 * - Uses a half-spacing border inset so adjacent tiles never double-up lamps across seams.
 */
export function generateAburraTileStreetLamps(
  params: AburraStreetLampParams
): TileOrientedPropInstance[] {
  const { tile, roadProfiles, gradedGrid, tileSizeM } = params;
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
  const out: TileOrientedPropInstance[] = [];

  const registerGrid = (x: number, z: number, fx: number, fz: number): void => {
    const key = hashGridKey(Math.floor(x / cellSize), Math.floor(z / cellSize));
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push({ x, z, fx, fz });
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

  // 1) Preserve all real OSM street lamps first
  const rawOsmLamps = tile.streetLamps ?? [];
  for (let i = 0; i < rawOsmLamps.length; i++) {
    const lp = rawOsmLamps[i];
    const x = lp.xDm * 0.1;
    const z = lp.zDm * 0.1;
    const gradedY = sampleLocalTileHeightY(gradedGrid, tileSizeM, x, z);
    const snapped = snapOsmLampToRoad(lp, gradedY, roadProfiles, sidewalkWidthM);
    out.push({
      x,
      y: snapped.y,
      z,
      rotY: snapped.rotY,
      hasSidewalk: snapped.hasSidewalk,
      slopeX: snapped.slopeX,
      slopeZ: snapped.slopeZ,
    });
    registerGrid(x, z, Math.cos(snapped.rotY), -Math.sin(snapped.rotY));
  }

  if (out.length >= maxLamps || roadProfiles.length === 0) {
    return out;
  }

  // 2) Sort road profiles by importance (class 0 -> 4), then deterministic osmId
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

  const buildings = buildBuildingIndex(tile.buildings);
  const waterList = buildWaterIndex(tile.water);
  const roadSegs = buildRoadSegIndex(roadProfiles);

  const poleClearanceM = 0.42;
  const headClearanceM = 0.25;
  const asphaltPadM = 0.14;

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
      // Right-hand perpendicular normal in XZ plane (matches Caldas clásico)
      const nx = tz;
      const nz = -tx;
      const longSlope = clamp((by - ay) / segLen, -0.25, 0.25);
      const slopeX = tx * longSlope;
      const slopeZ = tz * longSlope;
      const segEndDist = segStartDist + segLen;

      while (nextStation <= segEndDist && out.length < maxLamps) {
        const localS = nextStation - segStartDist;
        const frac = localS / segLen;
        const cx = ax + vx * frac;
        const cy = ay + (by - ay) * frac;
        const cz = az + vz * frac;

        const preferredSide: -1 | 1 = rule.alternateSides ? (stepIndex % 2 === 0 ? 1 : -1) : 1;
        const sideOrder: ReadonlyArray<-1 | 1> = rule.alternateSides
          ? [preferredSide, preferredSide === 1 ? -1 : 1]
          : [1, -1];

        for (let si = 0; si < sideOrder.length; si++) {
          const side = sideOrder[si];
          const lx = cx + nx * side * lateralDist;
          const lz = cz + nz * side * lateralDist;

          if (lx < minX || lx > maxX || lz < minZ || lz > maxZ) continue;

          // Facing direction from pole directly toward road centerline
          const fx = -nx * side;
          const fz = -nz * side;

          if (isOnOtherRoadAsphalt(lx, cy, lz, profIdx, asphaltPadM, roadSegs)) continue;

          if (!isBridge) {
            if (isInWater(lx, lz, waterList)) continue;
            if (isBlockedByBuilding(lx, lz, poleClearanceM, buildings)) continue;
            const headX = lx + fx * ABURRA_LAMP_ARM_REACH_M;
            const headZ = lz + fz * ABURRA_LAMP_ARM_REACH_M;
            if (isBlockedByBuilding(headX, headZ, headClearanceM, buildings)) continue;
          }

          if (!canPlaceAtSpacing(lx, lz, fx, fz)) continue;

          const baseY = hasSidewalk
            ? cy + SIDEWALK_CURB_HEIGHT_M
            : isBridge
              ? cy + 0.04
              : cy + 0.02;

          // Avoid ground poles buried deep under an artificial fill or floating awkwardly
          if (!isBridge) {
            const groundY = sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz);
            if (Math.abs(baseY - groundY) > 1.8) continue;
          }

          const rotY = Math.atan2(-fz, fx);
          out.push({
            x: lx,
            y: baseY,
            z: lz,
            rotY,
            hasSidewalk,
            slopeX,
            slopeZ,
          });
          registerGrid(lx, lz, fx, fz);
          break;
        }

        stepIndex++;
        nextStation += rule.spacingM;
      }

      segStartDist = segEndDist;
    }
  }

  return out;
}
