import type { RenderRoad, TileData } from './types';

/**
 * Global master switch for the automatic `roadClass === 4` service-road noise filter.
 * Flip to `false` to disable automatic filtering without touching baked packs or manual edits.
 */
export const AUTO_ROAD_NOISE_FILTER_ENABLED = true;

export type RoadNoiseCategory =
  | 'floating_orphan'
  | 'short_dead_end'
  | 'isolated_component'
  | 'parking_comb_aisle'
  | 'trimmed_tail';

export interface RoadNoiseFilterOptions {
  /** Override master toggle (defaults to `AUTO_ROAD_NOISE_FILTER_ENABLED`). */
  enabled?: boolean;
  /** Center X of the owning tile (world meters). Used for border checks against neighborTiles. */
  tileCenterX?: number;
  /** Center Z of the owning tile (world meters). Used for border checks against neighborTiles. */
  tileCenterZ?: number;
  /** Tile width/height in meters (defaults to 500). */
  tileSizeM?: number;
  /** Neighbor tiles used so cross-border connections are never mistaken for dead-ends or orphans. */
  neighborTiles?: ReadonlyArray<TileData | null | undefined>;
  /**
   * OSM IDs explicitly touched by manual Lab edits (`public/maps/aburra/edits/<tile>.json`).
   * Manual edits ALWAYS take priority over automatic filtering.
   */
  editedOsmIds?: ReadonlySet<number>;
  /** Max length (m) for a fully disconnected unnamed `cls=4` road to be dropped. */
  floatingMaxLenM?: number;
  /** Max length (m) for a single-connection dead-end unnamed `cls=4` stub to be dropped. */
  shortDeadEndMaxLenM?: number;
  /** Max total length (m) of an isolated `cls=4`-only component eligible for removal. */
  isolatedComponentMaxLenM?: number;
  /** Max number of roads in an isolated `cls=4`-only component eligible for removal. */
  isolatedComponentMaxRoads?: number;
  /** Min number of mutually parallel unnamed `cls=4` roads to flag a parking-lot comb. */
  parkingCombMinCount?: number;
  /** Max length (m) of a single trailing stub after the last intersection to trim (0 disables). */
  tailTrimMaxLenM?: number;
}

export interface RoadNoiseDecision {
  osmId: number;
  category: RoadNoiseCategory;
  action: 'remove' | 'trim';
  origLengthM: number;
  keptLengthM: number;
}

export interface RoadNoiseFilterResult {
  roads: RenderRoad[];
  removedOsmIds: Set<number>;
  trimmedOsmIds: Set<number>;
  decisions: RoadNoiseDecision[];
  removedLengthM: number;
  trimmedLengthM: number;
}

const DEFAULT_FLOATING_MAX_LEN_M = 60;
const DEFAULT_SHORT_DEAD_END_MAX_LEN_M = 15;
const DEFAULT_ISOLATED_COMP_MAX_LEN_M = 200;
const DEFAULT_ISOLATED_COMP_MAX_ROADS = 12;
const DEFAULT_PARKING_COMB_MIN_COUNT = 3;
const DEFAULT_TAIL_TRIM_MAX_LEN_M = 10;

const CONNECT_TOL_M = 1.5;
const BORDER_TOL_M = 1.5;
const PARALLEL_MAX_ANGLE_DEG = 15;
const PARALLEL_MAX_COS = Math.cos((PARALLEL_MAX_ANGLE_DEG * Math.PI) / 180);
const PARALLEL_MIN_LATERAL_M = 3.0;
const PARALLEL_MAX_LATERAL_M = 14.0;
const PARALLEL_MIN_LEN_M = 6.0;
const PARALLEL_MAX_LEN_M = 85.0;
const PARALLEL_MIN_STRAIGHTNESS = 0.90;
const PARALLEL_MIN_OVERLAP_M = 10.0;
const BUCKET_SIZE_M = 32;

interface WorldRoadInfo {
  road: RenderRoad;
  local: boolean;
  /** Index within input `roads` array when `local === true`, else -1. */
  localIndex: number;
  /** World coords [x0, z0, x1, z1, ...]. */
  pts: Float64Array;
  nPts: number;
  lengthM: number;
  chordM: number;
  dirX: number;
  dirZ: number;
  midX: number;
  midZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  eligible: boolean;
  touchesMain: boolean;
  /** True if road touches the outer border of the current tile (only meaningful for local roads). */
  touchesTileBorder: boolean;
  /** True if either endpoint touches the current tile border. */
  startOnTileBorder: boolean;
  endOnTileBorder: boolean;
  /** True if either endpoint lies near the outer rim of the whole tile+neighbor window. */
  touchesWindowRim: boolean;
  /** Endpoint connections (excluding self). */
  startConnected: boolean;
  endConnected: boolean;
  /** Connected to a main road (`roadClass <= 3`) at either endpoint or crossing. */
  touchesMainRoad: boolean;
}

function isEligibleServiceRoad(
  road: RenderRoad,
  editedOsmIds?: ReadonlySet<number>
): boolean {
  if (road.roadClass !== 4) return false;
  if (road.osmId <= 0) return false;
  if (road.bridge || road.tunnel) return false;
  if ((road.layer ?? 0) !== 0) return false;
  if (road.name && road.name.trim().length > 0) return false;
  if (editedOsmIds && editedOsmIds.has(road.osmId)) return false;
  return true;
}

function buildWorldRoadInfo(
  road: RenderRoad,
  centerX: number,
  centerZ: number,
  local: boolean,
  localIndex: number,
  tileCenterX: number,
  tileCenterZ: number,
  halfTile: number,
  winMinX: number,
  winMaxX: number,
  winMinZ: number,
  winMaxZ: number,
  editedOsmIds?: ReadonlySet<number>
): WorldRoadInfo | null {
  const nPts = Math.floor(road.ptsDm.length / 2);
  if (nPts < 2) return null;

  const pts = new Float64Array(nPts * 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let lengthM = 0;

  for (let i = 0; i < nPts; i++) {
    const x = centerX + road.ptsDm[i * 2] * 0.1;
    const z = centerZ + road.ptsDm[i * 2 + 1] * 0.1;
    pts[i * 2] = x;
    pts[i * 2 + 1] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (i > 0) {
      lengthM += Math.hypot(x - pts[(i - 1) * 2], z - pts[(i - 1) * 2 + 1]);
    }
  }

  const sx = pts[0];
  const sz = pts[1];
  const ex = pts[(nPts - 1) * 2];
  const ez = pts[(nPts - 1) * 2 + 1];
  const cdx = ex - sx;
  const cdz = ez - sz;
  const chordM = Math.hypot(cdx, cdz);
  const invChord = chordM > 1e-6 ? 1 / chordM : 0;

  const startOnTileBorder =
    local &&
    (Math.abs(sx - tileCenterX) >= halfTile - BORDER_TOL_M ||
      Math.abs(sz - tileCenterZ) >= halfTile - BORDER_TOL_M);
  const endOnTileBorder =
    local &&
    (Math.abs(ex - tileCenterX) >= halfTile - BORDER_TOL_M ||
      Math.abs(ez - tileCenterZ) >= halfTile - BORDER_TOL_M);

  const touchesWindowRim =
    minX <= winMinX + BORDER_TOL_M ||
    maxX >= winMaxX - BORDER_TOL_M ||
    minZ <= winMinZ + BORDER_TOL_M ||
    maxZ >= winMaxZ - BORDER_TOL_M;

  return {
    road,
    local,
    localIndex,
    pts,
    nPts,
    lengthM,
    chordM,
    dirX: cdx * invChord,
    dirZ: cdz * invChord,
    midX: 0.5 * (sx + ex),
    midZ: 0.5 * (sz + ez),
    minX,
    maxX,
    minZ,
    maxZ,
    eligible: isEligibleServiceRoad(road, editedOsmIds),
    touchesMain: false,
    touchesTileBorder: startOnTileBorder || endOnTileBorder,
    startOnTileBorder,
    endOnTileBorder,
    touchesWindowRim,
    startConnected: false,
    endConnected: false,
    touchesMainRoad: false,
  };
}

function distSqPointToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-10) {
    const ex = px - ax;
    const ez = pz - az;
    return ex * ex + ez * ez;
  }
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + t * dx;
  const qz = az + t * dz;
  const ex = px - qx;
  const ez = pz - qz;
  return ex * ex + ez * ez;
}

function distSqPointToRoad(px: number, pz: number, info: WorldRoadInfo): number {
  const { pts, nPts } = info;
  let best = Infinity;
  for (let i = 0; i < nPts - 1; i++) {
    const d2 = distSqPointToSegment(
      px,
      pz,
      pts[i * 2],
      pts[i * 2 + 1],
      pts[(i + 1) * 2],
      pts[(i + 1) * 2 + 1]
    );
    if (d2 < best) best = d2;
  }
  return best;
}

function roadsTouch(a: WorldRoadInfo, b: WorldRoadInfo, tolM: number): boolean {
  if (
    a.maxX + tolM < b.minX ||
    b.maxX + tolM < a.minX ||
    a.maxZ + tolM < b.minZ ||
    b.maxZ + tolM < a.minZ
  ) {
    return false;
  }
  const tolSq = tolM * tolM;
  for (let i = 0; i < a.nPts; i++) {
    if (distSqPointToRoad(a.pts[i * 2], a.pts[i * 2 + 1], b) <= tolSq) return true;
  }
  for (let i = 0; i < b.nPts; i++) {
    if (distSqPointToRoad(b.pts[i * 2], b.pts[i * 2 + 1], a) <= tolSq) return true;
  }
  return false;
}

function bucketKey(bx: number, bz: number): string {
  return `${bx}_${bz}`;
}

function addToSpatialGrid(
  grid: Map<string, number[]>,
  info: WorldRoadInfo,
  idx: number,
  padM: number
): void {
  const minBx = Math.floor((info.minX - padM) / BUCKET_SIZE_M);
  const maxBx = Math.floor((info.maxX + padM) / BUCKET_SIZE_M);
  const minBz = Math.floor((info.minZ - padM) / BUCKET_SIZE_M);
  const maxBz = Math.floor((info.maxZ + padM) / BUCKET_SIZE_M);
  for (let bx = minBx; bx <= maxBx; bx++) {
    for (let bz = minBz; bz <= maxBz; bz++) {
      const key = bucketKey(bx, bz);
      let list = grid.get(key);
      if (!list) {
        list = [];
        grid.set(key, list);
      }
      list.push(idx);
    }
  }
}

function querySpatialGrid(
  grid: Map<string, number[]>,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  padM: number,
  out: number[],
  seen: Int32Array,
  stamp: number
): void {
  out.length = 0;
  const minBx = Math.floor((minX - padM) / BUCKET_SIZE_M);
  const maxBx = Math.floor((maxX + padM) / BUCKET_SIZE_M);
  const minBz = Math.floor((minZ - padM) / BUCKET_SIZE_M);
  const maxBz = Math.floor((maxZ + padM) / BUCKET_SIZE_M);
  for (let bx = minBx; bx <= maxBx; bx++) {
    for (let bz = minBz; bz <= maxBz; bz++) {
      const list = grid.get(bucketKey(bx, bz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const idx = list[i];
        if (seen[idx] !== stamp) {
          seen[idx] = stamp;
          out.push(idx);
        }
      }
    }
  }
}

function areParallelCombNeighbors(a: WorldRoadInfo, b: WorldRoadInfo): boolean {
  const dot = Math.abs(a.dirX * b.dirX + a.dirZ * b.dirZ);
  if (dot < PARALLEL_MAX_COS) return false;

  // Use average direction (aligned so b points roughly same way as a)
  const sign = a.dirX * b.dirX + a.dirZ * b.dirZ >= 0 ? 1 : -1;
  let ux = a.dirX + sign * b.dirX;
  let uz = a.dirZ + sign * b.dirZ;
  const uLen = Math.hypot(ux, uz);
  if (uLen < 1e-6) return false;
  ux /= uLen;
  uz /= uLen;
  const nx = -uz;
  const nz = ux;

  // Lateral distance between midpoints along the common normal
  const dmx = b.midX - a.midX;
  const dmz = b.midZ - a.midZ;
  const lat = Math.abs(dmx * nx + dmz * nz);
  if (lat < PARALLEL_MIN_LATERAL_M || lat > PARALLEL_MAX_LATERAL_M) return false;

  // Longitudinal projection overlap along common axis
  const a0 = a.pts[0] * ux + a.pts[1] * uz;
  const a1 = a.pts[(a.nPts - 1) * 2] * ux + a.pts[(a.nPts - 1) * 2 + 1] * uz;
  const b0 = b.pts[0] * ux + b.pts[1] * uz;
  const b1 = b.pts[(b.nPts - 1) * 2] * ux + b.pts[(b.nPts - 1) * 2 + 1] * uz;
  const aMin = Math.min(a0, a1);
  const aMax = Math.max(a0, a1);
  const bMin = Math.min(b0, b1);
  const bMax = Math.max(b0, b1);
  const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
  const minLen = Math.min(a.chordM, b.chordM);
  const reqOverlap = Math.min(PARALLEL_MIN_OVERLAP_M, minLen * 0.5);
  return overlap >= reqOverlap;
}

function findSegmentIntersectionParam(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): number | null {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) <= 1e-9) return null;
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
    return Math.max(0, Math.min(1, t));
  }
  return null;
}

/**
 * Finds the distance along polyline `info` from its start (`0`) to the first and last
 * intersection/touch point against any candidate road (exact crossing first, fallback to
 * nearest vertex within `tolM`), or null if none.
 */
function findTouchArcRange(
  info: WorldRoadInfo,
  candidates: readonly number[],
  allInfos: readonly WorldRoadInfo[],
  selfIdx: number,
  tolM: number
): { firstS: number; lastS: number; totalLen: number } | null {
  const tolSq = tolM * tolM;
  const { pts, nPts } = info;
  let cumS = 0;
  let firstS = Infinity;
  let lastS = -Infinity;

  for (let i = 0; i < nPts - 1; i++) {
    const ax = pts[i * 2];
    const az = pts[i * 2 + 1];
    const bx = pts[(i + 1) * 2];
    const bz = pts[(i + 1) * 2 + 1];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen <= 1e-6) continue;
    const sMinX = Math.min(ax, bx) - tolM;
    const sMaxX = Math.max(ax, bx) + tolM;
    const sMinZ = Math.min(az, bz) - tolM;
    const sMaxZ = Math.max(az, bz) + tolM;
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;

    for (let c = 0; c < candidates.length; c++) {
      const ci = candidates[c];
      if (ci === selfIdx) continue;
      const other = allInfos[ci];
      if (other.road.roadClass > 4) continue;
      if (
        other.maxX < sMinX ||
        other.minX > sMaxX ||
        other.maxZ < sMinZ ||
        other.minZ > sMaxZ
      ) {
        continue;
      }

      // 1. Exact segment-segment intersections
      for (let j = 0; j < other.nPts - 1; j++) {
        const cx = other.pts[j * 2];
        const cz = other.pts[j * 2 + 1];
        const ex = other.pts[(j + 1) * 2];
        const ez = other.pts[(j + 1) * 2 + 1];
        const t = findSegmentIntersectionParam(ax, az, bx, bz, cx, cz, ex, ez);
        if (t !== null) {
          const s = cumS + segLen * t;
          if (s < firstS) firstS = s;
          if (s > lastS) lastS = s;
        }
      }

      // 2. Fallback for near-touching T-junction endpoints (from other road -> this segment)
      for (let j = 0; j < other.nPts; j++) {
        if (j !== 0 && j !== other.nPts - 1) continue;
        const px = other.pts[j * 2];
        const pz = other.pts[j * 2 + 1];
        if (distSqPointToSegment(px, pz, ax, az, bx, bz) <= tolSq) {
          const projT = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
          const s = cumS + segLen * projT;
          if (s < firstS) firstS = s;
          if (s > lastS) lastS = s;
        }
      }

      // 3. Fallback for this road's endpoints touching other road body
      if (i === 0 && distSqPointToRoad(ax, az, other) <= tolSq) {
        if (0 < firstS) firstS = 0;
        if (0 > lastS) lastS = 0;
      }
      if (i === nPts - 2 && distSqPointToRoad(bx, bz, other) <= tolSq) {
        const sEnd = cumS + segLen;
        if (sEnd < firstS) firstS = sEnd;
        if (sEnd > lastS) lastS = sEnd;
      }
    }
    cumS += segLen;
  }

  if (firstS === Infinity) return null;
  return { firstS, lastS, totalLen: cumS };
}

/**
 * Slices a RenderRoad (keeping integer decimeter local coords) to arc-length range `[sStart, sEnd]`.
 */
function sliceRenderRoad(
  road: RenderRoad,
  sStart: number,
  sEnd: number
): RenderRoad | null {
  const nPts = Math.floor(road.ptsDm.length / 2);
  if (nPts < 2 || sEnd - sStart < 1.0) return null;

  const hasY = Boolean(road.yDm && road.yDm.length === nPts);
  const newPtsDm: number[] = [];
  const newYDm: number[] | undefined = hasY ? [] : undefined;

  const pushPt = (xDm: number, zDm: number, yDm?: number): void => {
    const rx = Math.round(xDm);
    const rz = Math.round(zDm);
    const len = newPtsDm.length;
    if (len >= 2 && newPtsDm[len - 2] === rx && newPtsDm[len - 1] === rz) return;
    newPtsDm.push(rx, rz);
    if (newYDm && yDm !== undefined) newYDm.push(Math.round(yDm));
  };

  let cumS = 0;
  for (let i = 0; i < nPts - 1; i++) {
    const ax = road.ptsDm[i * 2];
    const az = road.ptsDm[i * 2 + 1];
    const bx = road.ptsDm[(i + 1) * 2];
    const bz = road.ptsDm[(i + 1) * 2 + 1];
    const segLen = Math.hypot(bx - ax, bz - az) * 0.1;
    if (segLen <= 1e-6) continue;
    const s0 = cumS;
    const s1 = cumS + segLen;
    if (s1 < sStart - 1e-6) {
      cumS = s1;
      continue;
    }
    if (s0 > sEnd + 1e-6) break;

    const ay = hasY ? road.yDm![i] : 0;
    const by = hasY ? road.yDm![i + 1] : 0;
    const t0 = Math.max(0, Math.min(1, (sStart - s0) / segLen));
    const t1 = Math.max(0, Math.min(1, (sEnd - s0) / segLen));
    if (t1 <= t0 + 1e-6) {
      cumS = s1;
      continue;
    }
    pushPt(ax + (bx - ax) * t0, az + (bz - az) * t0, hasY ? ay + (by - ay) * t0 : undefined);
    pushPt(ax + (bx - ax) * t1, az + (bz - az) * t1, hasY ? ay + (by - ay) * t1 : undefined);
    cumS = s1;
  }

  if (newPtsDm.length < 4) return null;
  const out: RenderRoad = {
    ...road,
    ptsDm: newPtsDm,
  };
  if (newYDm) out.yDm = newYDm;
  return out;
}

/**
 * Pure, deterministic filter that removes unambiguous `roadClass === 4` OSM service-road noise
 * (floating orphans, very short dead-end stubs, small isolated `cls=4`-only components, and
 * dense parallel parking-lot combs) while always preserving:
 * - all `roadClass` 0..3 and 5 roads,
 * - bridges, tunnels, non-zero layers, and named roads,
 * - roads created in Lab Mode (`osmId < 0`),
 * - roads manually modified in `public/maps/aburra/edits/<tile>.json` (`editedOsmIds`),
 * - cross-border roads connected in neighboring tiles.
 */
export function filterRoadNoise(
  roads: readonly RenderRoad[],
  options: RoadNoiseFilterOptions = {}
): RoadNoiseFilterResult {
  const enabled = options.enabled ?? AUTO_ROAD_NOISE_FILTER_ENABLED;
  if (!enabled || roads.length === 0) {
    return {
      roads: roads.slice(),
      removedOsmIds: new Set<number>(),
      trimmedOsmIds: new Set<number>(),
      decisions: [],
      removedLengthM: 0,
      trimmedLengthM: 0,
    };
  }

  const tileCenterX = options.tileCenterX ?? 0;
  const tileCenterZ = options.tileCenterZ ?? 0;
  const tileSizeM = options.tileSizeM ?? 500;
  const halfTile = tileSizeM * 0.5;
  const floatingMaxLenM = options.floatingMaxLenM ?? DEFAULT_FLOATING_MAX_LEN_M;
  const shortDeadEndMaxLenM = options.shortDeadEndMaxLenM ?? DEFAULT_SHORT_DEAD_END_MAX_LEN_M;
  const isolatedMaxLenM = options.isolatedComponentMaxLenM ?? DEFAULT_ISOLATED_COMP_MAX_LEN_M;
  const isolatedMaxRoads = options.isolatedComponentMaxRoads ?? DEFAULT_ISOLATED_COMP_MAX_ROADS;
  const parkingCombMinCount = options.parkingCombMinCount ?? DEFAULT_PARKING_COMB_MIN_COUNT;
  const tailTrimMaxLenM = options.tailTrimMaxLenM ?? DEFAULT_TAIL_TRIM_MAX_LEN_M;
  const editedOsmIds = options.editedOsmIds;

  // Determine outer bounding box of the tile + supplied neighbors for isolated-component safety.
  let winMinX = tileCenterX - halfTile;
  let winMaxX = tileCenterX + halfTile;
  let winMinZ = tileCenterZ - halfTile;
  let winMaxZ = tileCenterZ + halfTile;
  const validNeighbors: TileData[] = [];
  if (options.neighborTiles) {
    for (let i = 0; i < options.neighborTiles.length; i++) {
      const nt = options.neighborTiles[i];
      if (!nt || !nt.renderRoads || nt.renderRoads.length === 0) continue;
      validNeighbors.push(nt);
      if (nt.centerX - halfTile < winMinX) winMinX = nt.centerX - halfTile;
      if (nt.centerX + halfTile > winMaxX) winMaxX = nt.centerX + halfTile;
      if (nt.centerZ - halfTile < winMinZ) winMinZ = nt.centerZ - halfTile;
      if (nt.centerZ + halfTile > winMaxZ) winMaxZ = nt.centerZ + halfTile;
    }
  }

  // Only inspect `cls=0..4` roads (footpaths `cls=5` never anchor vehicular service roads).
  const allInfos: WorldRoadInfo[] = [];
  let hasEligibleLocal = false;
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.roadClass < 0 || r.roadClass > 4) continue;
    const info = buildWorldRoadInfo(
      r,
      tileCenterX,
      tileCenterZ,
      true,
      i,
      tileCenterX,
      tileCenterZ,
      halfTile,
      winMinX,
      winMaxX,
      winMinZ,
      winMaxZ,
      editedOsmIds
    );
    if (!info) continue;
    if (info.eligible) hasEligibleLocal = true;
    allInfos.push(info);
  }

  if (!hasEligibleLocal) {
    return {
      roads: roads.slice(),
      removedOsmIds: new Set<number>(),
      trimmedOsmIds: new Set<number>(),
      decisions: [],
      removedLengthM: 0,
      trimmedLengthM: 0,
    };
  }

  for (let ni = 0; ni < validNeighbors.length; ni++) {
    const nt = validNeighbors[ni];
    for (let ri = 0; ri < nt.renderRoads.length; ri++) {
      const r = nt.renderRoads[ri];
      if (r.roadClass < 0 || r.roadClass > 4) continue;
      const info = buildWorldRoadInfo(
        r,
        nt.centerX,
        nt.centerZ,
        false,
        -1,
        tileCenterX,
        tileCenterZ,
        halfTile,
        winMinX,
        winMaxX,
        winMinZ,
        winMaxZ,
        editedOsmIds
      );
      if (info) allInfos.push(info);
    }
  }

  // Build spatial grid across all roads in tile + neighbors for fast adjacency & parallel queries.
  const grid = new Map<string, number[]>();
  for (let i = 0; i < allInfos.length; i++) {
    addToSpatialGrid(grid, allInfos[i], i, CONNECT_TOL_M);
  }

  const seen = new Int32Array(allInfos.length);
  let stamp = 0;
  const candidates: number[] = [];
  const tolSq = CONNECT_TOL_M * CONNECT_TOL_M;

  // Union-find across all `cls=4` roads for connected-component isolation detection.
  const parent = new Int32Array(allInfos.length);
  for (let i = 0; i < allInfos.length; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  // Precompute endpoint connectivity, `cls=0..3` touches, and `cls=4` component union.
  for (let i = 0; i < allInfos.length; i++) {
    const a = allInfos[i];
    if (a.road.roadClass !== 4) continue;
    stamp++;
    querySpatialGrid(grid, a.minX, a.maxX, a.minZ, a.maxZ, CONNECT_TOL_M, candidates, seen, stamp);

    const sx = a.pts[0];
    const sz = a.pts[1];
    const ex = a.pts[(a.nPts - 1) * 2];
    const ez = a.pts[(a.nPts - 1) * 2 + 1];

    for (let c = 0; c < candidates.length; c++) {
      const j = candidates[c];
      if (j === i) continue;
      const b = allInfos[j];
      // Skip duplicate cross-tile references to the exact same osmId when checking self-connectivity
      // inside `local` roads: wait, split ways across tiles share `osmId` and DO connect across border!
      if (
        !a.startConnected &&
        !(a.local === b.local && a.road.osmId === b.road.osmId) &&
        distSqPointToRoad(sx, sz, b) <= tolSq
      ) {
        a.startConnected = true;
      }
      if (
        !a.endConnected &&
        !(a.local === b.local && a.road.osmId === b.road.osmId) &&
        distSqPointToRoad(ex, ez, b) <= tolSq
      ) {
        a.endConnected = true;
      }
      if (b.road.roadClass <= 3) {
        if (!a.touchesMainRoad && roadsTouch(a, b, CONNECT_TOL_M)) {
          a.touchesMainRoad = true;
          a.touchesMain = true;
        }
      } else if (j > i && roadsTouch(a, b, CONNECT_TOL_M)) {
        unite(i, j);
      }
    }
  }

  // Summarize `cls=4` connected components (only meaningful when entire component stays inside window).
  const compStats = new Map<
    number,
    {
      count: number;
      totalLen: number;
      touchesMain: boolean;
      touchesRim: boolean;
      hasNamedOrElevated: boolean;
    }
  >();
  for (let i = 0; i < allInfos.length; i++) {
    const a = allInfos[i];
    if (a.road.roadClass !== 4) continue;
    const root = find(i);
    let st = compStats.get(root);
    if (!st) {
      st = {
        count: 0,
        totalLen: 0,
        touchesMain: false,
        touchesRim: false,
        hasNamedOrElevated: false,
      };
      compStats.set(root, st);
    }
    st.count++;
    st.totalLen += a.lengthM;
    if (a.touchesMainRoad) st.touchesMain = true;
    if (a.touchesWindowRim) st.touchesRim = true;
    if (
      (a.road.name && a.road.name.trim().length > 0) ||
      a.road.bridge ||
      a.road.tunnel ||
      (a.road.layer ?? 0) !== 0
    ) {
      st.hasNamedOrElevated = true;
    }
  }

  // Build spatial grid specifically for parking-comb aisle detection (unnamed ground `cls=4` that do not touch main roads).
  const combCandidatesIdx: number[] = [];
  const combGrid = new Map<string, number[]>();
  const isCombEligible = (info: WorldRoadInfo): boolean => {
    if (info.road.roadClass !== 4 || info.road.osmId <= 0) return false;
    if (info.road.bridge || info.road.tunnel || (info.road.layer ?? 0) !== 0) return false;
    if (info.road.name && info.road.name.trim().length > 0) return false;
    if (info.touchesMainRoad) return false;
    if (info.lengthM < PARALLEL_MIN_LEN_M || info.lengthM > PARALLEL_MAX_LEN_M) return false;
    if (info.chordM / Math.max(info.lengthM, 1e-6) < PARALLEL_MIN_STRAIGHTNESS) return false;
    return true;
  };
  for (let i = 0; i < allInfos.length; i++) {
    if (isCombEligible(allInfos[i])) {
      combCandidatesIdx.push(i);
      addToSpatialGrid(combGrid, allInfos[i], i, PARALLEL_MAX_LATERAL_M);
    }
  }

  // Find mutually parallel clusters of size >= parkingCombMinCount (deterministically across tiles).
  const combParent = new Int32Array(allInfos.length);
  for (let i = 0; i < allInfos.length; i++) combParent[i] = i;
  const combFind = (x: number): number => {
    let r = x;
    while (combParent[r] !== r) r = combParent[r];
    while (combParent[x] !== r) {
      const next = combParent[x];
      combParent[x] = r;
      x = next;
    }
    return r;
  };
  const combUnite = (a: number, b: number): void => {
    const ra = combFind(a);
    const rb = combFind(b);
    if (ra !== rb) combParent[ra] = rb;
  };

  for (let ci = 0; ci < combCandidatesIdx.length; ci++) {
    const i = combCandidatesIdx[ci];
    const a = allInfos[i];
    stamp++;
    querySpatialGrid(
      combGrid,
      a.minX,
      a.maxX,
      a.minZ,
      a.maxZ,
      PARALLEL_MAX_LATERAL_M,
      candidates,
      seen,
      stamp
    );
    for (let k = 0; k < candidates.length; k++) {
      const j = candidates[k];
      if (j <= i) continue;
      const b = allInfos[j];
      if (a.road.osmId === b.road.osmId) continue;
      if (areParallelCombNeighbors(a, b)) {
        combUnite(i, j);
      }
    }
  }

  const combCounts = new Map<number, Set<number>>();
  for (let ci = 0; ci < combCandidatesIdx.length; ci++) {
    const i = combCandidatesIdx[ci];
    const root = combFind(i);
    let set = combCounts.get(root);
    if (!set) {
      set = new Set<number>();
      combCounts.set(root, set);
    }
    set.add(allInfos[i].road.osmId);
  }
  const inParkingComb = new Set<number>();
  for (let ci = 0; ci < combCandidatesIdx.length; ci++) {
    const i = combCandidatesIdx[ci];
    const set = combCounts.get(combFind(i));
    if (set && set.size >= parkingCombMinCount) {
      inParkingComb.add(i);
    }
  }

  // Decide removal / tail-trim for each local road.
  const removeCategoryByLocalIdx = new Map<number, RoadNoiseCategory>();
  const trimmedRoadByLocalIdx = new Map<number, { road: RenderRoad; origLen: number; keptLen: number }>();

  // Helper: did road count as connected on each side?
  // Note: When a tile is evaluated WITHOUT neighborTiles, a border-touching end is treated as connected.
  const isEndAnchored = (info: WorldRoadInfo, which: 'start' | 'end'): boolean => {
    if (which === 'start') {
      return info.startConnected || (info.startOnTileBorder && validNeighbors.length === 0);
    }
    return info.endConnected || (info.endOnTileBorder && validNeighbors.length === 0);
  };

  for (let i = 0; i < allInfos.length; i++) {
    const info = allInfos[i];
    if (!info.local || !info.eligible) continue;

    // 1. Floating orphan: neither end connects anywhere (and doesn't touch tile border).
    const cStart = isEndAnchored(info, 'start');
    const cEnd = isEndAnchored(info, 'end');
    if (!cStart && !cEnd && !info.touchesTileBorder && info.lengthM < floatingMaxLenM) {
      removeCategoryByLocalIdx.set(info.localIndex, 'floating_orphan');
      continue;
    }

    // 2. Very short dead-end stub: exactly one free end inside tile (not border), length < threshold.
    if (
      cStart !== cEnd &&
      info.lengthM < shortDeadEndMaxLenM &&
      !(info.startOnTileBorder && !cStart) &&
      !(info.endOnTileBorder && !cEnd) &&
      !info.touchesTileBorder
    ) {
      removeCategoryByLocalIdx.set(info.localIndex, 'short_dead_end');
      continue;
    }

    // 3. Isolated `cls=4`-only component fully contained inside tile + neighbor window.
    //    Only apply when we actually have neighborTiles (or the road doesn't touch the tile border).
    const comp = compStats.get(find(i));
    if (
      comp &&
      !comp.touchesMain &&
      !comp.touchesRim &&
      !comp.hasNamedOrElevated &&
      comp.count <= isolatedMaxRoads &&
      comp.totalLen <= isolatedMaxLenM &&
      (validNeighbors.length > 0 || !info.touchesTileBorder)
    ) {
      removeCategoryByLocalIdx.set(info.localIndex, 'isolated_component');
      continue;
    }

    // 4. Dense parallel parking-lot comb aisle (unnamed, flat, doesn't touch cls=0..3).
    if (inParkingComb.has(i)) {
      removeCategoryByLocalIdx.set(info.localIndex, 'parking_comb_aisle');
      continue;
    }

    // 5. Optional conservative dangling-tail trim after the last intersection with any road.
    if (tailTrimMaxLenM > 0 && info.lengthM > 6 && (cStart !== cEnd || (!cStart && !cEnd))) {
      stamp++;
      querySpatialGrid(
        grid,
        info.minX,
        info.maxX,
        info.minZ,
        info.maxZ,
        CONNECT_TOL_M,
        candidates,
        seen,
        stamp
      );
      const range = findTouchArcRange(info, candidates, allInfos, i, CONNECT_TOL_M);
      if (range) {
        let sStart = 0;
        let sEnd = range.totalLen;
        const headTail = range.firstS;
        const backTail = range.totalLen - range.lastS;
        if (
          !cStart &&
          !info.startOnTileBorder &&
          headTail > 2.0 &&
          headTail <= tailTrimMaxLenM
        ) {
          sStart = range.firstS;
        }
        if (
          !cEnd &&
          !info.endOnTileBorder &&
          backTail > 2.0 &&
          backTail <= tailTrimMaxLenM
        ) {
          sEnd = range.lastS;
        }
        if (sStart > 0 || sEnd < range.totalLen) {
          const sliced = sliceRenderRoad(info.road, sStart, sEnd);
          if (sliced) {
            const keptLen = sEnd - sStart;
            trimmedRoadByLocalIdx.set(info.localIndex, {
              road: sliced,
              origLen: range.totalLen,
              keptLen,
            });
          }
        }
      }
    }
  }

  const outRoads: RenderRoad[] = [];
  const removedOsmIds = new Set<number>();
  const trimmedOsmIds = new Set<number>();
  const decisions: RoadNoiseDecision[] = [];
  let removedLengthM = 0;
  let trimmedLengthM = 0;

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    const remCat = removeCategoryByLocalIdx.get(i);
    if (remCat) {
      let origLen = 0;
      const nPts = Math.floor(r.ptsDm.length / 2);
      for (let k = 1; k < nPts; k++) {
        origLen +=
          Math.hypot(r.ptsDm[k * 2] - r.ptsDm[(k - 1) * 2], r.ptsDm[k * 2 + 1] - r.ptsDm[(k - 1) * 2 + 1]) * 0.1;
      }
      removedOsmIds.add(r.osmId);
      removedLengthM += origLen;
      decisions.push({
        osmId: r.osmId,
        category: remCat,
        action: 'remove',
        origLengthM: origLen,
        keptLengthM: 0,
      });
      continue;
    }

    const trim = trimmedRoadByLocalIdx.get(i);
    if (trim) {
      outRoads.push(trim.road);
      trimmedOsmIds.add(r.osmId);
      trimmedLengthM += trim.origLen - trim.keptLen;
      decisions.push({
        osmId: r.osmId,
        category: 'trimmed_tail',
        action: 'trim',
        origLengthM: trim.origLen,
        keptLengthM: trim.keptLen,
      });
      continue;
    }

    outRoads.push(r);
  }

  return {
    roads: outRoads,
    removedOsmIds,
    trimmedOsmIds,
    decisions,
    removedLengthM,
    trimmedLengthM,
  };
}
