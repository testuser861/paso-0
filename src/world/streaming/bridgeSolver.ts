import type {
  DecodedGraphBin,
  DecodedHeightGrid,
  RenderRoad,
  TileData,
  TileRail,
  TileWater,
} from './types';
import type { ComputedJunction, ProfileEndpointBinding } from './roadJunctions';
import {
  JUNCTION_MAX_PLANE_SLOPE,
  MAX_VEHICULAR_ROAD_CLASS,
  evalJunctionSurfaceY,
} from './roadJunctions';

const BRIDGE_SIDEWALK_WIDTH_M = 2.0;
import type { TileWaterProfiles } from './waterProfile';
import { buildTileWaterProfiles, evalLinearWaterY, evalWaterProfileAt } from './waterProfile';
import type { ConformedRoadProfile } from './aburraGeometry';

const tileWaterProfileCache = new WeakMap<TileData, TileWaterProfiles>();

// ============================================================================
// Constants (no artificial 8 m elevation cap)
// ============================================================================

export const BRIDGE_ROAD_CLEARANCE_M = 5.5;
export const BRIDGE_RAIL_CLEARANCE_M = 6.0;
export const BRIDGE_WATER_CLEARANCE_M = 1.5;
export const BRIDGE_LAYER_CLEARANCE_M = 5.5;
export const BRIDGE_LAYER_CLEARANCE_RELAXED_M = 4.5;
export const BRIDGE_TUNNEL_CLEARANCE_M = 6.0;
/** Minimum water width checked against rendered water (matches buildWaterGeometryData min halfW = 1.2 m). */
export const BRIDGE_MIN_WATER_WIDTH_M = 0.0;

export const BRIDGE_DECK_THICKNESS_M = 1.2;
export const BRIDGE_CONNECT_TOL_M = 1.0;
export const BRIDGE_APPROACH_MAX_CHAIN_M = 250.0;
export const BRIDGE_APPROACH_MAX_SLOPE = 0.08;
export const BRIDGE_APPROACH_RELAXED_SLOPE = 0.12;
export const BRIDGE_MAX_SLOPE_CHANGE_5M = 0.04;
export const BRIDGE_SAMPLE_SPACING_M = 2.0;
export const BRIDGE_LEVEL_TOL_M = 1.0;
export const BRIDGE_TILE_MARGIN_M = 60.0;

export const BRIDGE_PILLAR_MIN_SPAN_M = 20.0;
export const BRIDGE_PILLAR_MIN_HEIGHT_M = 3.0;
export const BRIDGE_PILLAR_SPACING_MIN_M = 20.0;
export const BRIDGE_PILLAR_SPACING_MAX_M = 30.0;
export const BRIDGE_PILLAR_SPACING_M = 25.0;

export const BRIDGE_SOLVER_FIXED_ITERS = 36;
export const BRIDGE_LAYER_CYCLE_MAX_ITERS = 3;
export const BRIDGE_GROUP_CACHE_MAX_ENTRIES = 256;

const ROAD_SURFACE_LIFT_M = 0.15;
const CURVATURE_LIMIT_PER_M = BRIDGE_MAX_SLOPE_CHANGE_5M / 5.0; // 0.008 m^-1

// ============================================================================
// Public types
// ============================================================================

export interface BridgePillarSpec {
  x: number;
  z: number;
  deckY: number;
  groundY: number;
  halfW: number;
}

export interface BridgeImpossibleEntry {
  groupKey: string;
  osmIds: number[];
  layer: number;
  cause: string;
  maxRampSlope: number;
  minAchievedClearanceM: number;
  requiredClearanceM: number;
  centerX: number;
  centerZ: number;
}

export interface BridgeGroupInfo {
  groupKey: string;
  osmIds: number[];
  layer: number;
  minClearanceM: number | null;
  maxRampSlopePct: number;
  hasObstacle: boolean;
  relaxedSlope: boolean;
  relaxedClearance: boolean;
  impossible: boolean;
  impossibleCause: string | null;
  spanM: number;
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
}

export interface BridgeWorldTileEntry {
  key: string;
  centerX: number;
  centerZ: number;
  tile: TileData;
  grid: DecodedHeightGrid;
  waterProfiles?: TileWaterProfiles | null;
  sampleFieldY?: (wx: number, wz: number, roadClass: number) => number;
}

export interface BridgeWorldContext {
  tiles: ReadonlyMap<string, BridgeWorldTileEntry>;
  tileSizeM: number;
  heightSpacingM: number;
  globalGraph?: DecodedGraphBin | null;
  /** Shared solved-group LRU cache keyed by groupKey (plus group-local tile fingerprint). */
  groupCache?: Map<string, SolvedBridgeGroup>;
  /** Optional output collector receiving groups newly solved during this call (for cross-worker sharing). */
  outNewlySolved?: SolvedBridgeGroup[];
  /** Exact tile-center world coordinates if calling without global tile coordinates. */
  originTileKey?: string;
}

export interface SolvedChainSample {
  wx: number;
  wz: number;
  y: number;
  groundY: number;
  s: number;
  isBridge: boolean;
  isAnchor: boolean;
  reqMinY: number;
}

export interface SolvedGroupEdge {
  edgeKey: string;
  osmId: number;
  tileKey: string;
  roadIdx: number;
  isBridge: boolean;
  layer: number;
  roadClass: number;
  halfW: number;
  /** Sampled world points every ~2 m along the edge (canonical order). */
  xs: Float64Array;
  zs: Float64Array;
  ys: Float64Array;
  groundYs: Float64Array;
  dists: Float64Array;
  reqMinYs: Float64Array;
  totalLen: number;
  /** Minimum clearance achieved over obstacles along this edge (null if none). */
  minClearanceM: number | null;
}

export interface SolvedBridgeGroup {
  groupKey: string;
  fingerprint: string;
  info: BridgeGroupInfo;
  edges: SolvedGroupEdge[];
  bridgeEdges: SolvedGroupEdge[];
  accessEdges: SolvedGroupEdge[];
  /** Quick spatial lookup: osmId -> solved edges belonging to this group. */
  edgesByOsmId: Map<number, SolvedGroupEdge[]>;
  /** Sample hash for byte-exact cross-tile comparison tests. */
  profileSamplesByteView: Float64Array;
  /** Canonical world bbox of the bridge component + access chains. */
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
}

export interface BridgeSolveResult {
  /** Computed pillar placements per bridge profile index (only when span > 20 m and clearance > 3 m). */
  pillarsByProfile: Map<number, BridgePillarSpec[]>;
  /** For each bridge profile index, whether real clearance under deck justified elevation > 12 m. */
  justifiedHighBridge: Set<number>;
  /** Non-bridge profile indices modified by bridge approach ramps (protected from wall-height clamping). */
  modifiedAccessProfiles: Set<number>;
  /** Bridge group metadata indexed by road osmId (for inspector HUD & diagnostics). */
  groupInfoByOsmId: Map<number, BridgeGroupInfo>;
  /** Distinct bridge groups affecting this tile. */
  groups: BridgeGroupInfo[];
  /** Any bridge groups whose constraints remained infeasible after relaxing slope (12%) & layer clearance (4.5 m). */
  impossibleBridges: BridgeImpossibleEntry[];
  /** Solved world groups keyed by groupKey (useful for tests & cross-tile caching). */
  solvedGroups: Map<string, SolvedBridgeGroup>;
}

// ============================================================================
// Deterministic hashing & geometry helpers
// ============================================================================

/** Deterministic 64-bit FNV-1a hash of sorted unique osmIds. */
export function computeBridgeGroupKey(osmIds: ReadonlyArray<number>): string {
  const uniq = Array.from(new Set(osmIds)).sort((a, b) => a - b);
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < uniq.length; i++) {
    const s = i === 0 ? String(uniq[i]) : `,${uniq[i]}`;
    for (let c = 0; c < s.length; c++) {
      const ch = s.charCodeAt(c);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= ch ^ ((c + 1) * 17);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
  }
  return `bg_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function pointToSegDistXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number; qx: number; qz: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-10 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + vx * t;
  const qz = az + vz * t;
  return { dist: Math.hypot(px - qx, pz - qz), t, qx, qz };
}

function pointInWaterPolyXZ(px: number, pz: number, ptsDm: ReadonlyArray<number>, ox: number, oz: number): boolean {
  const n = Math.floor(ptsDm.length / 2);
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ptsDm[i * 2] * 0.1 + ox;
    const zi = ptsDm[i * 2 + 1] * 0.1 + oz;
    const xj = ptsDm[j * 2] * 0.1 + ox;
    const zj = ptsDm[j * 2 + 1] * 0.1 + oz;
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function snapCoordKey(wx: number, wz: number, cellM = 0.5): string {
  return `${Math.round(wx / cellM)}_${Math.round(wz / cellM)}`;
}

function quantizeDm(v: number): number {
  return Math.round(v * 10) * 0.1;
}

function sampleGridBilinear(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  lx: number,
  lz: number
): number {
  const n = grid.samplesPerSide;
  const half = tileSizeM * 0.5;
  const spacing = n > 1 ? tileSizeM / (n - 1) : 1;
  const fx = Math.max(0, Math.min(n - 1.0001, (lx + half) / spacing));
  const fz = Math.max(0, Math.min(n - 1.0001, (lz + half) / spacing));
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fz);
  const tx = fx - c0;
  const tz = fz - r0;
  const h = grid.heightsY;
  const y00 = h[r0 * n + c0];
  const y10 = h[r0 * n + c0 + 1];
  const y01 = h[(r0 + 1) * n + c0];
  const y11 = h[(r0 + 1) * n + c0 + 1];
  return (y00 * (1 - tx) + y10 * tx) * (1 - tz) + (y01 * (1 - tx) + y11 * tx) * tz;
}

function makeWorldTerrainSampler(ctx: BridgeWorldContext): {
  sampleTerrainY: (wx: number, wz: number) => number;
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number;
} {
  const sortedTiles = Array.from(ctx.tiles.values()).sort((a, b) => a.key.localeCompare(b.key));
  const half = ctx.tileSizeM * 0.5;

  const findOwner = (wx: number, wz: number): BridgeWorldTileEntry | null => {
    // Prefer exact tile containing (wx, wz) with deterministic key order on borders
    for (let i = 0; i < sortedTiles.length; i++) {
      const t = sortedTiles[i];
      if (wx >= t.centerX - half - 1e-4 && wx <= t.centerX + half + 1e-4 &&
          wz >= t.centerZ - half - 1e-4 && wz <= t.centerZ + half + 1e-4) {
        return t;
      }
    }
    // Fallback to nearest tile
    let best: BridgeWorldTileEntry | null = null;
    let bestD = Infinity;
    for (let i = 0; i < sortedTiles.length; i++) {
      const t = sortedTiles[i];
      const d = (wx - t.centerX) * (wx - t.centerX) + (wz - t.centerZ) * (wz - t.centerZ);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  };

  const sampleTerrainY = (wx: number, wz: number): number => {
    const owner = findOwner(wx, wz);
    if (!owner) return 0;
    return sampleGridBilinear(owner.grid, ctx.tileSizeM, wx - owner.centerX, wz - owner.centerZ);
  };

  const sampleFieldY = (wx: number, wz: number, roadClass: number): number => {
    const owner = findOwner(wx, wz);
    if (!owner) return 0;
    if (owner.sampleFieldY) {
      return owner.sampleFieldY(wx, wz, roadClass);
    }
    return sampleGridBilinear(owner.grid, ctx.tileSizeM, wx - owner.centerX, wz - owner.centerZ);
  };

  return { sampleTerrainY, sampleFieldY };
}

// ============================================================================
// World road extraction & spatial index
// ============================================================================

interface WorldRoadSeg {
  id: string;
  tileKey: string;
  tileCenterX: number;
  tileCenterZ: number;
  roadIdx: number;
  road: RenderRoad;
  osmId: number;
  isBridge: boolean;
  isTunnel: boolean;
  layer: number;
  roadClass: number;
  halfW: number;
  /** World-space polyline coordinates. */
  xs: Float64Array;
  zs: Float64Array;
  dists: Float64Array;
  totalLen: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface WorldRailSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  isBridge: boolean;
  isTunnel: boolean;
  layer: number;
  baseY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface WorldWaterObstacle {
  isPolygon: boolean;
  ptsDm: ReadonlyArray<number>;
  ox: number;
  oz: number;
  widthM: number;
  halfW: number;
  profile: TileWaterProfiles['byWaterIndex'][number] | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

class SpatialBoxGrid<T extends { minX: number; maxX: number; minZ: number; maxZ: number }> {
  private readonly cellM: number;
  private readonly invCell: number;
  private readonly buckets = new Map<string, T[]>();

  constructor(cellM = 32) {
    this.cellM = cellM;
    this.invCell = 1 / cellM;
  }

  insert(item: T, pad = 0): void {
    const c0 = Math.floor((item.minX - pad) * this.invCell);
    const c1 = Math.floor((item.maxX + pad) * this.invCell);
    const r0 = Math.floor((item.minZ - pad) * this.invCell);
    const r1 = Math.floor((item.maxZ + pad) * this.invCell);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = `${c}_${r}`;
        let list = this.buckets.get(k);
        if (!list) {
          list = [];
          this.buckets.set(k, list);
        }
        list.push(item);
      }
    }
  }

  query(wx: number, wz: number, radius: number, out: T[]): void {
    out.length = 0;
    const c0 = Math.floor((wx - radius) * this.invCell);
    const c1 = Math.floor((wx + radius) * this.invCell);
    const r0 = Math.floor((wz - radius) * this.invCell);
    const r1 = Math.floor((wz + radius) * this.invCell);
    const seen = new Set<T>();
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.buckets.get(`${c}_${r}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          if (!seen.has(it)) {
            seen.add(it);
            out.push(it);
          }
        }
      }
    }
  }
}

class EndpointSpatialGrid {
  private readonly cellM: number;
  private readonly buckets = new Map<string, Array<{ seg: WorldRoadSeg; atStart: boolean; wx: number; wz: number }>>();

  constructor(cellM = 4.0) {
    this.cellM = cellM;
  }

  insert(seg: WorldRoadSeg, atStart: boolean, wx: number, wz: number): void {
    const k = `${Math.floor(wx / this.cellM)}_${Math.floor(wz / this.cellM)}`;
    let list = this.buckets.get(k);
    if (!list) {
      list = [];
      this.buckets.set(k, list);
    }
    list.push({ seg, atStart, wx, wz });
  }

  findNear(
    wx: number,
    wz: number,
    tol: number,
    out: Array<{ seg: WorldRoadSeg; atStart: boolean; dist: number }>
  ): void {
    out.length = 0;
    const c0 = Math.floor((wx - tol) / this.cellM);
    const c1 = Math.floor((wx + tol) / this.cellM);
    const r0 = Math.floor((wz - tol) / this.cellM);
    const r1 = Math.floor((wz + tol) / this.cellM);
    const tolSq = tol * tol;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.buckets.get(`${c}_${r}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const e = list[i];
          const dx = e.wx - wx;
          const dz = e.wz - wz;
          const d2 = dx * dx + dz * dz;
          if (d2 <= tolSq) {
            out.push({ seg: e.seg, atStart: e.atStart, dist: Math.sqrt(d2) });
          }
        }
      }
    }
    out.sort((a, b) => {
      if (a.dist !== b.dist) return a.dist - b.dist;
      if (a.seg.osmId !== b.seg.osmId) return a.seg.osmId - b.seg.osmId;
      return a.seg.id.localeCompare(b.seg.id);
    });
  }
}

function buildWorldSegmentsAndObstacles(
  ctx: BridgeWorldContext,
  sampleTerrainY: (wx: number, wz: number) => number
): {
  allRoads: WorldRoadSeg[];
  bridgeRoads: WorldRoadSeg[];
  groundVehRoads: WorldRoadSeg[];
  roadGrid: SpatialBoxGrid<WorldRoadSeg>;
  endpointGrid: EndpointSpatialGrid;
  railGrid: SpatialBoxGrid<WorldRailSeg>;
  waterGrid: SpatialBoxGrid<WorldWaterObstacle>;
} {
  const sortedEntries = Array.from(ctx.tiles.values()).sort((a, b) => a.key.localeCompare(b.key));
  const allRoads: WorldRoadSeg[] = [];
  const bridgeRoads: WorldRoadSeg[] = [];
  const groundVehRoads: WorldRoadSeg[] = [];
  const roadGrid = new SpatialBoxGrid<WorldRoadSeg>(32);
  const endpointGrid = new EndpointSpatialGrid(4.0);
  const railGrid = new SpatialBoxGrid<WorldRailSeg>(32);
  const waterGrid = new SpatialBoxGrid<WorldWaterObstacle>(32);

  for (let ei = 0; ei < sortedEntries.length; ei++) {
    const entry = sortedEntries[ei];
    const ox = entry.centerX;
    const oz = entry.centerZ;
    const roads = entry.tile.renderRoads;
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      const nPts = Math.floor(r.ptsDm.length / 2);
      if (nPts < 2) continue;
      const xs = new Float64Array(nPts);
      const zs = new Float64Array(nPts);
      const dists = new Float64Array(nPts);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let acc = 0;
      for (let k = 0; k < nPts; k++) {
        const wx = quantizeDm(r.ptsDm[k * 2] * 0.1 + ox);
        const wz = quantizeDm(r.ptsDm[k * 2 + 1] * 0.1 + oz);
        xs[k] = wx;
        zs[k] = wz;
        if (k > 0) acc += Math.hypot(wx - xs[k - 1], wz - zs[k - 1]);
        dists[k] = acc;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
      if (acc < 0.05) continue;
      const halfW = Math.max(1.5, (r.widthM || 6) * 0.5);
      const seg: WorldRoadSeg = {
        id: `${entry.key}:${ri}`,
        tileKey: entry.key,
        tileCenterX: ox,
        tileCenterZ: oz,
        roadIdx: ri,
        road: r,
        osmId: r.osmId,
        isBridge: Boolean(r.bridge),
        isTunnel: Boolean(r.tunnel),
        layer: r.layer ?? (r.bridge ? 1 : r.tunnel ? -1 : 0),
        roadClass: r.roadClass,
        halfW,
        xs,
        zs,
        dists,
        totalLen: acc,
        startX: xs[0],
        startZ: zs[0],
        endX: xs[nPts - 1],
        endZ: zs[nPts - 1],
        minX,
        maxX,
        minZ,
        maxZ,
      };
      allRoads.push(seg);
      if (!seg.isTunnel) {
        endpointGrid.insert(seg, true, seg.startX, seg.startZ);
        endpointGrid.insert(seg, false, seg.endX, seg.endZ);
        if (seg.isBridge) {
          bridgeRoads.push(seg);
        } else if (seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS) {
          groundVehRoads.push(seg);
          roadGrid.insert(seg, halfW + 2.0);
        }
      }
    }

    // Rails
    const rails = entry.tile.rail;
    for (let ri = 0; ri < rails.length; ri++) {
      const rl = rails[ri];
      if (rl.tunnel) continue;
      const n = Math.floor(rl.ptsDm.length / 2);
      for (let k = 0; k < n - 1; k++) {
        const ax = rl.ptsDm[k * 2] * 0.1 + ox;
        const az = rl.ptsDm[k * 2 + 1] * 0.1 + oz;
        const bx = rl.ptsDm[(k + 1) * 2] * 0.1 + ox;
        const bz = rl.ptsDm[(k + 1) * 2 + 1] * 0.1 + oz;
        const ty = sampleTerrainY((ax + bx) * 0.5, (az + bz) * 0.5);
        const item: WorldRailSeg = {
          ax, az, bx, bz,
          isBridge: Boolean(rl.bridge),
          isTunnel: Boolean(rl.tunnel),
          layer: rl.layer ?? (rl.bridge ? 1 : 0),
          baseY: rl.bridge ? ty + Math.max(8.0, (rl.layer || 1) * 6.0) : ty,
          minX: Math.min(ax, bx) - 4,
          maxX: Math.max(ax, bx) + 4,
          minZ: Math.min(az, bz) - 4,
          maxZ: Math.max(az, bz) + 4,
        };
        railGrid.insert(item);
      }
    }

    // Water bodies (ALL rendered water: polygons and linear streams)
    // Compute waterProfiles identically for EVERY tile in the world context (tile-independent!)
    const water = entry.tile.water;
    let wp: TileWaterProfiles | null = entry.waterProfiles ?? null;
    if (!wp && water.length > 0) {
      const cachedWp = tileWaterProfileCache.get(entry.tile);
      if (cachedWp) {
        wp = cachedWp;
      } else {
        wp = buildTileWaterProfiles(water, entry.grid, ctx.tileSizeM);
        tileWaterProfileCache.set(entry.tile, wp);
      }
    }
    for (let wi = 0; wi < water.length; wi++) {
      const w = water[wi];
      const n = Math.floor(w.ptsDm.length / 2);
      if (n < 2) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        const wx = w.ptsDm[k * 2] * 0.1 + ox;
        const wz = w.ptsDm[k * 2 + 1] * 0.1 + oz;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
      const widthM = w.widthDm * 0.1;
      const halfW = w.isPolygon ? 0 : Math.max(1.2, widthM * 0.5);
      const item: WorldWaterObstacle = {
        isPolygon: w.isPolygon,
        ptsDm: w.ptsDm,
        ox,
        oz,
        widthM,
        halfW,
        profile: wp?.byWaterIndex[wi] ?? null,
        minX: minX - halfW,
        maxX: maxX + halfW,
        minZ: minZ - halfW,
        maxZ: maxZ + halfW,
      };
      waterGrid.insert(item, 2.0);
    }
  }

  // Deterministic ordering by osmId then segment id
  bridgeRoads.sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));
  groundVehRoads.sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));

  return { allRoads, bridgeRoads, groundVehRoads, roadGrid, endpointGrid, railGrid, waterGrid };
}

// ============================================================================
// Group formation & access chain tracing (<= 250 m or level point)
// ============================================================================

interface RawBridgeGroup {
  groupKey: string;
  bridgeSegs: WorldRoadSeg[];
  osmIds: number[];
  layer: number;
  minLayer: number;
  maxLayer: number;
  accessSegs: WorldRoadSeg[];
  /** Node keys corresponding to far-end anchor points (250 m or level). */
  anchorKeys: Set<string>;
  /** Node keys corresponding to at-grade junctions along access chains. */
  junctionKeys: Set<string>;
  /** Map from junction node key -> world XZ and neighbor info. */
  abutmentOsmIds: Set<number>;
  abutmentPoints: Array<{ wx: number; wz: number }>;
  totalBridgeLen: number;
}

function buildBridgeGroups(
  bridgeRoads: WorldRoadSeg[],
  endpointGrid: EndpointSpatialGrid,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number
): RawBridgeGroup[] {
  const n = bridgeRoads.length;
  if (n === 0) return [];

  // Connected components of bridge=true segments touching within <= BRIDGE_CONNECT_TOL_M (1.0 m)
  // Bridges at DIFFERENT layers that share an endpoint in a ramp stay connected only if layer diff <= 0
  // (in OSM, stacked interchanges cross without sharing endpoints; multi-part bridges share same layer).
  const visited = new Uint8Array(n);
  const segIndexMap = new Map<WorldRoadSeg, number>();
  for (let i = 0; i < n; i++) segIndexMap.set(bridgeRoads[i], i);

  const nearScratch: Array<{ seg: WorldRoadSeg; atStart: boolean; dist: number }> = [];
  const groups: RawBridgeGroup[] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const compSegs: WorldRoadSeg[] = [];
    const queue: WorldRoadSeg[] = [bridgeRoads[i]];
    visited[i] = 1;

    while (queue.length > 0) {
      const cur = queue.shift()!;
      compSegs.push(cur);
      const ends: Array<[number, number]> = [
        [cur.startX, cur.startZ],
        [cur.endX, cur.endZ],
      ];
      for (let e = 0; e < 2; e++) {
        endpointGrid.findNear(ends[e][0], ends[e][1], BRIDGE_CONNECT_TOL_M, nearScratch);
        for (let j = 0; j < nearScratch.length; j++) {
          const nb = nearScratch[j].seg;
          if (!nb.isBridge) continue;
          const nbIdx = segIndexMap.get(nb);
          if (nbIdx === undefined || visited[nbIdx]) continue;
          // Separate truly distinct vertical layers at crossing points; merge same-layer or continuing ramps
          if (nb.osmId !== cur.osmId && nb.layer !== cur.layer) continue;
          visited[nbIdx] = 1;
          queue.push(nb);
        }
      }
    }

    // Sort deterministically by osmId then id
    compSegs.sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));
    const osmIds = Array.from(new Set(compSegs.map((s) => s.osmId))).sort((a, b) => a - b);
    const groupKey = computeBridgeGroupKey(osmIds);
    let minLayer = Infinity;
    let maxLayer = -Infinity;
    let totalBridgeLen = 0;
    for (let k = 0; k < compSegs.length; k++) {
      const s = compSegs[k];
      if (s.layer < minLayer) minLayer = s.layer;
      if (s.layer > maxLayer) maxLayer = s.layer;
      totalBridgeLen += s.totalLen;
    }

    // Identify open abutment endpoints (not connected to another bridge of the same component)
    const compSet = new Set(compSegs);
    const abutmentPoints: Array<{ wx: number; wz: number }> = [];
    const abutmentOsmIds = new Set<number>();
    const accessSegSet = new Set<WorldRoadSeg>();
    const anchorKeys = new Set<string>();
    const junctionKeys = new Set<string>();

    const checkAbutment = (seg: WorldRoadSeg, atStart: boolean) => {
      const ex = atStart ? seg.startX : seg.endX;
      const ez = atStart ? seg.startZ : seg.endZ;
      const nx = atStart ? seg.xs[1] : seg.xs[seg.xs.length - 2];
      const nz = atStart ? seg.zs[1] : seg.zs[seg.zs.length - 2];
      const dirLen = Math.hypot(ex - nx, ez - nz) || 1;
      const outX = (ex - nx) / dirLen;
      const outZ = (ez - nz) / dirLen;

      endpointGrid.findNear(ex, ez, BRIDGE_CONNECT_TOL_M, nearScratch);
      let hasSameCompBridge = false;
      for (let j = 0; j < nearScratch.length; j++) {
        const nb = nearScratch[j];
        if (nb.seg === seg && nb.atStart === atStart) continue;
        if (compSet.has(nb.seg)) {
          hasSameCompBridge = true;
          break;
        }
      }
      if (hasSameCompBridge) return;

      abutmentPoints.push({ wx: ex, wz: ez });
      // Find connected non-bridge access streets starting here
      const initialCandidates: Array<{ seg: WorldRoadSeg; atStart: boolean; dot: number }> = [];
      for (let j = 0; j < nearScratch.length; j++) {
        const nb = nearScratch[j];
        if (nb.seg.isBridge || nb.seg.isTunnel) continue;
        // Pedestrian bridges only trace pedestrian accesses; vehicular bridges prefer vehicular accesses
        if (seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS && nb.seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        abutmentOsmIds.add(nb.seg.osmId);
        const s = nb.seg;
        const p2x = nb.atStart ? s.xs[1] : s.xs[s.xs.length - 2];
        const p2z = nb.atStart ? s.zs[1] : s.zs[s.zs.length - 2];
        const p1x = nb.atStart ? s.startX : s.endX;
        const p1z = nb.atStart ? s.startZ : s.endZ;
        const l2 = Math.hypot(p2x - p1x, p2z - p1z) || 1;
        const dot = ((p2x - p1x) / l2) * outX + ((p2z - p1z) / l2) * outZ;
        initialCandidates.push({ seg: s, atStart: nb.atStart, dot });
      }
      // NOTE: Do NOT mark the bridge abutment itself as a hard ground-level junction anchor;
      // pinning node 0 at ground while the adjacent bridge node needs +5.5 m causes huge cliffs.
      // Walk each access chain up to BRIDGE_APPROACH_MAX_CHAIN_M (250 m) or level point
      initialCandidates.sort((a, b) => b.dot - a.dot || a.seg.osmId - b.seg.osmId);
      const traceQueue: Array<{
        seg: WorldRoadSeg;
        enterAtStart: boolean;
        distSoFar: number;
        prevDirX: number;
        prevDirZ: number;
      }> = [];
      const seenSeg = new Set<WorldRoadSeg>();
      // Limit branching to continuing roads (or matching osmId) so we don't flood the entire city grid
      for (let c = 0; c < initialCandidates.length; c++) {
        const cand = initialCandidates[c];
        if (c > 0 && cand.dot < 0.25 && cand.seg.osmId !== seg.osmId) continue;
        if (seenSeg.has(cand.seg)) continue;
        seenSeg.add(cand.seg);
        traceQueue.push({
          seg: cand.seg,
          enterAtStart: cand.atStart,
          distSoFar: 0,
          prevDirX: outX,
          prevDirZ: outZ,
        });
      }

      const walkScratch: Array<{ seg: WorldRoadSeg; atStart: boolean; dist: number }> = [];
      while (traceQueue.length > 0) {
        const cur = traceQueue.shift()!;
        const s = cur.seg;
        accessSegSet.add(s);

        const nextDist = cur.distSoFar + s.totalLen;
        const exitAtStart = !cur.enterAtStart;
        const ox = exitAtStart ? s.startX : s.endX;
        const oz = exitAtStart ? s.startZ : s.endZ;
        const px = exitAtStart ? s.xs[1] : s.xs[s.xs.length - 2];
        const pz = exitAtStart ? s.zs[1] : s.zs[s.zs.length - 2];
        const vl = Math.hypot(ox - px, oz - pz) || 1;
        const fwdX = (ox - px) / vl;
        const fwdZ = (oz - pz) / vl;

        // Check if far end reached max chain length (250 m)
        if (nextDist >= BRIDGE_APPROACH_MAX_CHAIN_M) {
          anchorKeys.add(snapCoordKey(ox, oz, 0.5));
          continue;
        }

        // Check outgoing continuations at exit endpoint
        endpointGrid.findNear(ox, oz, BRIDGE_CONNECT_TOL_M, walkScratch);
        const conts: Array<{ seg: WorldRoadSeg; atStart: boolean; dot: number; isSameOsm: boolean }> = [];
        let degreeCount = 1; // incoming edge
        for (let j = 0; j < walkScratch.length; j++) {
          const nb = walkScratch[j];
          if (nb.seg === s) continue;
          degreeCount++;
          if (nb.seg.isBridge || nb.seg.isTunnel) continue;
          if (seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS && nb.seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
          const ns = nb.seg;
          const p2x = nb.atStart ? ns.xs[1] : ns.xs[ns.xs.length - 2];
          const p2z = nb.atStart ? ns.zs[1] : ns.zs[ns.zs.length - 2];
          const p1x = nb.atStart ? ns.startX : ns.endX;
          const p1z = nb.atStart ? ns.startZ : ns.endZ;
          const l2 = Math.hypot(p2x - p1x, p2z - p1z) || 1;
          const dot = ((p2x - p1x) / l2) * fwdX + ((p2z - p1z) / l2) * fwdZ;
          conts.push({ seg: ns, atStart: nb.atStart, dot, isSameOsm: ns.osmId === s.osmId });
        }

        // Mark intermediate junction if degree >= 3 and far enough from abutment for a ramp
        if (degreeCount >= 3 && nextDist >= 25.0) {
          junctionKeys.add(snapCoordKey(ox, oz, 0.5));
        }

        // Check if this point is already "a nivel" (terrain within < 1 m of normal road surface)
        const fieldY = sampleFieldY(ox, oz, s.roadClass) + ROAD_SURFACE_LIFT_M;
        const terrY = sampleTerrainY(ox, oz);
        const isLevel = Math.abs(fieldY - terrY) < BRIDGE_LEVEL_TOL_M;

        if (conts.length === 0) {
          // Only anchor far-end dead-ends (>= 60 m); short border-cut stubs must float with the ramp
          if (nextDist >= 60.0) {
            anchorKeys.add(snapCoordKey(ox, oz, 0.5));
          }
          continue;
        }

        // Always keep extending at least until we have enough runway for a ramp (Wait: check
        // real clearance demand during solving — stopping early at a level point right at 10 m
        // would artificially starve ramps! So we only stop early at a level point when
        // nextDist >= 100 m OR when hitting a major junction after >= 45 m; up to 250 m total.)
        if (isLevel && nextDist >= 180.0 && degreeCount >= 3) {
          anchorKeys.add(snapCoordKey(ox, oz, 0.5));
          continue;
        }

        conts.sort((a, b) => {
          if (a.isSameOsm !== b.isSameOsm) return a.isSameOsm ? -1 : 1;
          if (b.dot !== a.dot) return b.dot - a.dot;
          return a.seg.osmId - b.seg.osmId;
        });

        let pushed = false;
        for (let c = 0; c < conts.length; c++) {
          const cont = conts[c];
          if (cont.dot < 0.35 && !cont.isSameOsm) continue;
          if (seenSeg.has(cont.seg)) continue;
          seenSeg.add(cont.seg);
          traceQueue.push({
            seg: cont.seg,
            enterAtStart: cont.atStart,
            distSoFar: nextDist,
            prevDirX: fwdX,
            prevDirZ: fwdZ,
          });
          pushed = true;
          // Follow the main continuation (straightest/same osmId) to avoid exponential fanout
          if (cont.dot >= 0.55) break;
        }
        if (!pushed && nextDist >= 60.0) {
          anchorKeys.add(snapCoordKey(ox, oz, 0.5));
        }
      }
    };

    for (let k = 0; k < compSegs.length; k++) {
      checkAbutment(compSegs[k], true);
      checkAbutment(compSegs[k], false);
    }

    const accessSegs = Array.from(accessSegSet).sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));
    groups.push({
      groupKey,
      bridgeSegs: compSegs,
      osmIds,
      layer: minLayer,
      minLayer,
      maxLayer,
      accessSegs,
      anchorKeys,
      junctionKeys,
      abutmentOsmIds,
      abutmentPoints,
      totalBridgeLen,
    });
  }

  // Sort groups strictly by ascending layer, then groupKey (deterministic!)
  groups.sort((a, b) => a.minLayer - b.minLayer || a.groupKey.localeCompare(b.groupKey));
  return groups;
}

// ============================================================================
// Group 1D network graph construction & deterministic iterative penalty solver
// ============================================================================

interface GroupGraphNode {
  idx: number;
  wx: number;
  wz: number;
  groundY: number;
  anchorY: number;
  isBridge: boolean;
  isAnchor: boolean;
  isJunction: boolean;
  reqMinY: number;
  reqBaseY: number;
  reqClr: number;
  hasObstacle: boolean;
  obstacleKind: string | null;
  /** Current solved Y (Float64). */
  y: number;
  /** Initial lower envelope Y (from obstacle propagation). */
  envY: number;
  /** Incident neighbor list (node index, edge segment length, natural max slope). */
  neighbors: Array<{ to: number; ds: number; natSlope: number; isBridgeEdge: boolean }>;
  /** Distance from nearest abutment (0 on bridge nodes, positive on access nodes). */
  distFromAbutment: number;
}

interface SampledEdgeRef {
  seg: WorldRoadSeg;
  nodeIndices: number[];
  dists: number[];
}

function buildSampledChain(
  seg: WorldRoadSeg,
  spacingM: number
): { xs: Float64Array; zs: Float64Array; dists: Float64Array } {
  const outX: number[] = [];
  const outZ: number[] = [];
  const outD: number[] = [];
  const n = seg.xs.length;
  for (let i = 0; i < n - 1; i++) {
    const ax = seg.xs[i];
    const az = seg.zs[i];
    const bx = seg.xs[i + 1];
    const bz = seg.zs[i + 1];
    const d0 = seg.dists[i];
    const segLen = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(1, Math.ceil(segLen / spacingM));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      outX.push(ax + (bx - ax) * t);
      outZ.push(az + (bz - az) * t);
      outD.push(d0 + segLen * t);
    }
  }
  outX.push(seg.xs[n - 1]);
  outZ.push(seg.zs[n - 1]);
  outD.push(seg.dists[n - 1]);
  return {
    xs: Float64Array.from(outX),
    zs: Float64Array.from(outZ),
    dists: Float64Array.from(outD),
  };
}

function evalEdgeSurfaceAtPoint(
  px: number,
  pz: number,
  edges: ReadonlyArray<{ groupKey?: string; edge: SolvedGroupEdge } | SolvedGroupEdge>,
  pad: number,
  excludeGroupKey?: string
): number | null {
  let bestY: number | null = null;
  for (let ei = 0; ei < edges.length; ei++) {
    const raw = edges[ei];
    if ('edge' in raw) {
      if (excludeGroupKey && raw.groupKey === excludeGroupKey) continue;
    }
    const e = 'edge' in raw ? raw.edge : raw;
    const thresh = e.halfW + pad;
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    for (let k = 0; k < xs.length - 1; k++) {
      const { dist, t } = pointToSegDistXZ(px, pz, xs[k], zs[k], xs[k + 1], zs[k + 1]);
      if (dist <= thresh) {
        const y = ys[k] * (1 - t) + ys[k + 1] * t;
        if (bestY === null || y > bestY) bestY = y;
      }
    }
  }
  return bestY;
}

function sampleObstacleClearanceAtPoint(
  px: number,
  pz: number,
  selfHalfW: number,
  selfLayer: number,
  selfOsmIds: ReadonlySet<number>,
  selfGroupKey: string,
  abutmentOsmIds: ReadonlySet<number>,
  distToNearestAbutment: number,
  layerClearanceM: number,
  roadGrid: SpatialBoxGrid<WorldRoadSeg>,
  railGrid: SpatialBoxGrid<WorldRailSeg>,
  waterGrid: SpatialBoxGrid<WorldWaterObstacle>,
  lowerGroups: ReadonlyArray<SolvedBridgeGroup>,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number,
  roadScratch: WorldRoadSeg[],
  railScratch: WorldRailSeg[],
  waterScratch: WorldWaterObstacle[],
  accessRoadHeightLookup?: Map<number, Array<{ groupKey: string; edge: SolvedGroupEdge }>>
): { minY: number; hasObstacle: boolean; kind: string | null; baseObstacleY: number; reqClr: number } {
  let minY = -Infinity;
  let hasObstacle = false;
  let kind: string | null = null;
  let baseObstacleY = 0;
  let reqClr = 0;

  const update = (req: number, baseY: number, clr: number, k: string) => {
    hasObstacle = true;
    if (req > minY) {
      minY = req;
      baseObstacleY = baseY;
      reqClr = clr;
      kind = k;
    }
  };

  // 1. Ground vehicular roads (+5.5 m)
  roadGrid.query(px, pz, selfHalfW + 12, roadScratch);
  for (let i = 0; i < roadScratch.length; i++) {
    const o = roadScratch[i];
    if (o.isBridge || o.isTunnel || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    if (selfOsmIds.has(o.osmId)) continue;
    // Only skip a directly-connected abutment approach right inside the abutment zone
    if (abutmentOsmIds.has(o.osmId) && distToNearestAbutment <= Math.max(o.halfW + selfHalfW + 1.5, 5.0)) {
      continue;
    }
    const pad = o.halfW + 0.65;
    for (let k = 0; k < o.xs.length - 1; k++) {
      const { dist, qx, qz } = pointToSegDistXZ(px, pz, o.xs[k], o.zs[k], o.xs[k + 1], o.zs[k + 1]);
      if (dist <= pad) {
        let ry = sampleFieldY(qx, qz, o.roadClass) + ROAD_SURFACE_LIFT_M;
        if (accessRoadHeightLookup) {
          const solved = accessRoadHeightLookup.get(o.osmId);
          if (solved) {
            const sy = evalEdgeSurfaceAtPoint(qx, qz, solved, 0.5, selfGroupKey);
            if (sy !== null && sy > ry) ry = sy;
          }
        }
        // Target driving surface = roadY + 5.5 m gálibo + 1.2 m beam thickness + 0.15 m margin
        // so the beam soffit (underside) always clears the road below by >= 5.5 m.
        update(
          ry + BRIDGE_ROAD_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
          ry,
          BRIDGE_ROAD_CLEARANCE_M,
          'calzada'
        );
      }
    }
  }

  // 2. Rail lines (+6.0 m under soffit)
  railGrid.query(px, pz, selfHalfW + 4, railScratch);
  for (let i = 0; i < railScratch.length; i++) {
    const r = railScratch[i];
    if (r.isTunnel) continue;
    const { dist } = pointToSegDistXZ(px, pz, r.ax, r.az, r.bx, r.bz);
    if (dist <= 2.2) {
      update(
        r.baseY + BRIDGE_RAIL_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
        r.baseY,
        BRIDGE_RAIL_CLEARANCE_M,
        'via_ferrea'
      );
    }
  }

  // 3. ALL rendered water bodies (+1.5 m under soffit)
  waterGrid.query(px, pz, selfHalfW + 6, waterScratch);
  for (let i = 0; i < waterScratch.length; i++) {
    const w = waterScratch[i];
    if (w.isPolygon) {
      if (pointInWaterPolyXZ(px, pz, w.ptsDm, w.ox, w.oz)) {
        const wy = w.profile
          ? evalWaterProfileAt(w.profile, px - w.ox, pz - w.oz)
          : sampleTerrainY(px, pz);
        update(
          wy + BRIDGE_WATER_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
          wy,
          BRIDGE_WATER_CLEARANCE_M,
          'agua'
        );
      }
    } else {
      const pts = w.ptsDm;
      const np = Math.floor(pts.length / 2);
      let sAcc = 0;
      for (let k = 0; k < np - 1; k++) {
        const ax = pts[k * 2] * 0.1 + w.ox;
        const az = pts[k * 2 + 1] * 0.1 + w.oz;
        const bx = pts[(k + 1) * 2] * 0.1 + w.ox;
        const bz = pts[(k + 1) * 2 + 1] * 0.1 + w.oz;
        const segLen = Math.hypot(bx - ax, bz - az);
        const { dist, t } = pointToSegDistXZ(px, pz, ax, az, bx, bz);
        if (dist <= w.halfW + 0.55) {
          const wy = w.profile
            ? evalLinearWaterY(w.profile, sAcc + segLen * t)
            : sampleTerrainY(px, pz);
          update(
            wy + BRIDGE_WATER_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
            wy,
            BRIDGE_WATER_CLEARANCE_M,
            'agua'
          );
        }
        sAcc += segLen;
      }
    }
  }

  // 4. Lower-layer solved bridges (+5.5 m, or relaxed 4.5 m, under soffit)
  for (let gi = 0; gi < lowerGroups.length; gi++) {
    const lg = lowerGroups[gi];
    if (lg.groupKey === selfGroupKey) continue;
    if (lg.info.layer >= selfLayer) continue;
    if (px < lg.bboxMinX - selfHalfW - 2 || px > lg.bboxMaxX + selfHalfW + 2 ||
        pz < lg.bboxMinZ - selfHalfW - 2 || pz > lg.bboxMaxZ + selfHalfW + 2) {
      continue;
    }
    const lowerY = evalEdgeSurfaceAtPoint(px, pz, lg.bridgeEdges, 0.35);
    if (lowerY !== null) {
      update(
        lowerY + layerClearanceM + BRIDGE_DECK_THICKNESS_M + 0.15,
        lowerY,
        layerClearanceM,
        `puente_capa_${lg.info.layer}`
      );
    }
  }

  return { minY, hasObstacle, kind, baseObstacleY, reqClr };
}

/**
 * Deterministic iterative penalty solver for a single bridge group's 1D node network.
 * Returns whether all clearance & anchor constraints were satisfied at the given slope limit.
 */
function solveGroupNetworkHeights(
  nodes: GroupGraphNode[],
  edgeRefs: SampledEdgeRef[],
  maxSlope: number,
  fixedIters: number
): { feasible: boolean; worstViolationM: number; worstCause: string } {
  const n = nodes.length;
  if (n === 0) return { feasible: true, worstViolationM: 0, worstCause: '' };

  const enforceSlopeLowerEnvelope = (
    readY: (nd: GroupGraphNode) => number,
    writeY: (nd: GroupGraphNode, val: number) => void,
    maxPasses: number
  ): void => {
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      const fwd = (pass & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        const u = nodes[i];
        const uy = readY(u);
        if (uy <= -1e8) continue;
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const v = nodes[nb.to];
          if (v.isAnchor) continue;
          const slope = Math.max(maxSlope, nb.natSlope);
          const cand = uy - slope * nb.ds;
          if (cand > readY(v) + 1e-6) {
            writeY(v, cand);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };

  // 1. Propagate exact slope-bounded lower envelope outward from every obstacle node.
  //    Using alternating forward/backward Bellman-Ford (deterministic order) stopped at hard anchors.
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    nd.envY = nd.isAnchor ? nd.anchorY : Math.max(nd.groundY, nd.reqMinY);
  }
  const maxEnvPasses = Math.min(Math.max(n * 2, 64), 440);
  enforceSlopeLowerEnvelope(
    (nd) => nd.envY,
    (nd, v) => { nd.envY = v; },
    maxEnvPasses
  );

  // Initialize y = envY (optimal feasible minimum-height tent!)
  for (let i = 0; i < n; i++) {
    nodes[i].y = nodes[i].envY;
  }

  // Record whether the raw envelope itself violates any anchor-to-obstacle slope constraint
  let envWorstViolationM = 0;
  let envWorstCause = '';
  for (let i = 0; i < n; i++) {
    const u = nodes[i];
    for (let e = 0; e < u.neighbors.length; e++) {
      const nb = u.neighbors[e];
      const v = nodes[nb.to];
      const slope = Math.max(maxSlope, nb.natSlope);
      const maxDiff = slope * nb.ds;
      const diff = Math.abs(u.y - v.y);
      if (diff > maxDiff + 0.02) {
        const ex = diff - maxDiff;
        if (ex > envWorstViolationM) {
          envWorstViolationM = ex;
          envWorstCause = u.obstacleKind || v.obstacleKind
            ? `rampa insuficiente (${Math.round(maxSlope * 100)}%) sobre ${u.obstacleKind ?? v.obstacleKind}`
            : `rampa demasiado corta (${Math.round(maxSlope * 100)}%)`;
        }
      }
    }
  }

  // 2. Build deterministic triples (a -> b -> c) along every edge for second-difference smoothing
  //    and curvature limiting (<= 4% per 5 m).
  const triples: Array<{ a: number; b: number; c: number; ds1: number; ds2: number; isBridge: boolean }> = [];
  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const idxs = er.nodeIndices;
    const ds = er.dists;
    for (let k = 1; k < idxs.length - 1; k++) {
      const ds1 = Math.max(0.1, ds[k] - ds[k - 1]);
      const ds2 = Math.max(0.1, ds[k + 1] - ds[k]);
      triples.push({ a: idxs[k - 1], b: idxs[k], c: idxs[k + 1], ds1, ds2, isBridge: er.seg.isBridge });
    }
  }

  // 3. Fixed-iteration symmetric iterative penalty solver:
  //    Minimizes w_d*(y - groundY)^2 (access only) + λ*(Δ²y)^2
  //    Subject to: anchors pinned, y >= reqMinY, |dy/ds| <= maxSlope, |d²y/ds²| <= 0.04/5 m.
  //    NOTE: Smoothing only adjusts nodes smoothly ABOVE the exact lower envelope (or raises
  //    neighbors to round crest/toe) so it NEVER digs a steep cliff adjacent to an obstacle!
  const lambdaSmooth = 2.0;
  for (let iter = 0; iter < fixedIters; iter++) {
    const fwd = (iter & 1) === 0;
    const start = fwd ? 0 : triples.length - 1;
    const end = fwd ? triples.length : -1;
    const step = fwd ? 1 : -1;

    // Smoothing step on triples (Gauss-Seidel)
    for (let ti = start; ti !== end; ti += step) {
      const tr = triples[ti];
      const b = nodes[tr.b];
      if (b.isAnchor) continue;
      const ya = nodes[tr.a].y;
      const yc = nodes[tr.c].y;
      const wSum = tr.ds1 + tr.ds2;
      const linY = (ya * tr.ds2 + yc * tr.ds1) / wSum;
      // Access nodes well past the ramp envelope track groundY closely;
      // ramp/bridge nodes smooth purely with λ*(Δ²y)^2 above their envelope!
      const isOnRamp = b.envY > b.groundY + 0.05;
      const dataW = b.isBridge || b.hasObstacle || isOnRamp ? 0.0 : 0.12;
      const smoothW = lambdaSmooth;
      let targetY = (dataW * b.groundY + smoothW * linY) / (dataW + smoothW);
      if (b.reqMinY > targetY) targetY = b.reqMinY;
      if (b.envY > targetY) targetY = b.envY;
      b.y = b.y + 0.6 * (targetY - b.y);
    }

    // Slope-change limiter (<= 4% per 5 m): round concave toes & convex crests softly
    for (let ti = start; ti !== end; ti += step) {
      const tr = triples[ti];
      const a = nodes[tr.a];
      const b = nodes[tr.b];
      const c = nodes[tr.c];
      const s1 = (b.y - a.y) / tr.ds1;
      const s2 = (c.y - b.y) / tr.ds2;
      const maxDelta = CURVATURE_LIMIT_PER_M * 0.5 * (tr.ds1 + tr.ds2);
      const diff = s2 - s1;
      if (Math.abs(diff) <= maxDelta) continue;
      const excess = diff > 0 ? diff - maxDelta : diff + maxDelta;
      const invSum = 1 / tr.ds1 + 1 / tr.ds2;
      const corrB = excess / invSum;
      if (diff > 0) {
        // Concave toe: lift middle node b slightly to round transition cleanly
        if (!b.isAnchor) {
          b.y = Math.max(b.envY, b.reqMinY, b.y + corrB * 0.55);
        }
      } else {
        // Convex crest: push outer lower nodes slightly UP only when b sits at reqMinY/envY
        const nextB = b.y + corrB * 0.5;
        if (!b.isAnchor && nextB >= b.envY && nextB >= b.reqMinY) {
          b.y = nextB;
        } else {
          if (!a.isAnchor) a.y = Math.max(a.envY, a.reqMinY, a.y - corrB * 0.25);
          if (!c.isAnchor) c.y = Math.max(c.envY, c.reqMinY, c.y + corrB * 0.25);
        }
      }
    }

    // Hard re-assert anchors and exact slope-bounded lower envelope
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.isAnchor) nd.y = nd.anchorY;
      else if (nd.y < nd.envY) nd.y = nd.envY;
    }
  }

  // Final deterministic exact forward+backward slope projection pass (preserves y >= reqMinY & anchors)
  enforceSlopeLowerEnvelope(
    (nd) => nd.y,
    (nd, v) => { nd.y = v; },
    Math.min(Math.max(n * 2, 64), 320)
  );
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (nd.isAnchor) nd.y = nd.anchorY;
    else if (nd.y < nd.reqMinY) nd.y = nd.reqMinY;
  }

  // Re-evaluate post-solve feasibility (both slope and clearance)
  let postWorst = 0;
  let postCause = '';
  for (let i = 0; i < n; i++) {
    const u = nodes[i];
    if (u.hasObstacle) {
      const physMinY = u.reqBaseY + u.reqClr + BRIDGE_DECK_THICKNESS_M;
      const ex = physMinY - u.y;
      if (ex > 0.05 && ex > postWorst) {
        postWorst = ex;
        postCause = `ancla/cruce bloquea gálibo sobre ${u.obstacleKind ?? 'obstáculo'} (-${ex.toFixed(2)} m)`;
      }
    }
    for (let e = 0; e < u.neighbors.length; e++) {
      const nb = u.neighbors[e];
      const v = nodes[nb.to];
      const maxDiff = Math.max(maxSlope, nb.natSlope) * nb.ds;
      const ex = Math.abs(u.y - v.y) - maxDiff;
      if (ex > 0.05 && ex > postWorst) {
        postWorst = ex;
        postCause = envWorstCause || `pendiente excede ${Math.round(maxSlope * 100)}% por acceso corto`;
      }
    }
  }

  return {
    feasible: postWorst <= 0.05,
    worstViolationM: postWorst,
    worstCause: postCause,
  };
}

function solveSingleBridgeGroup(
  raw: RawBridgeGroup,
  fingerprint: string,
  roadGrid: SpatialBoxGrid<WorldRoadSeg>,
  railGrid: SpatialBoxGrid<WorldRailSeg>,
  waterGrid: SpatialBoxGrid<WorldWaterObstacle>,
  lowerGroups: ReadonlyArray<SolvedBridgeGroup>,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number,
  accessRoadHeightLookup?: Map<number, Array<{ groupKey: string; edge: SolvedGroupEdge }>>
): SolvedBridgeGroup {
  const selfOsmIds = new Set<number>(raw.osmIds);
  const allSegs: WorldRoadSeg[] = [...raw.bridgeSegs, ...raw.accessSegs];
  allSegs.sort((a, b) => (a.isBridge === b.isBridge ? 0 : a.isBridge ? -1 : 1) || a.osmId - b.osmId || a.id.localeCompare(b.id));

  // Build unified node graph (sample every <= BRIDGE_SAMPLE_SPACING_M = 2.0 m)
  const nodes: GroupGraphNode[] = [];
  const nodeMap = new Map<string, number>();
  const getOrCreateNode = (
    wx: number,
    wz: number,
    isBridge: boolean,
    roadClass: number,
    isEndpoint: boolean
  ): number => {
    void isEndpoint;
    // CRITICAL: Must use ONE uniform cell size in nodeMap; mixing 0.5 and 0.25 causes
    // interior point (x, z) to collide with endpoint (2x, 2z)!
    const key = snapCoordKey(wx, wz, 0.25);
    const existing = nodeMap.get(key);
    if (existing !== undefined) {
      const nd = nodes[existing];
      if (isBridge) {
        nd.isBridge = true;
        nd.isAnchor = false;
      }
      return existing;
    }
    const groundY = sampleFieldY(wx, wz, roadClass) + ROAD_SURFACE_LIFT_M;
    const isJunc = raw.junctionKeys.has(snapCoordKey(wx, wz, 0.5));
    const isAnch = !isBridge && (raw.anchorKeys.has(snapCoordKey(wx, wz, 0.5)) || isJunc);
    const idx = nodes.length;
    nodes.push({
      idx,
      wx: quantizeDm(wx),
      wz: quantizeDm(wz),
      groundY,
      anchorY: groundY,
      isBridge,
      isAnchor: isAnch,
      isJunction: isJunc,
      reqMinY: -Infinity,
      reqBaseY: 0,
      reqClr: 0,
      hasObstacle: false,
      obstacleKind: null,
      y: groundY,
      envY: groundY,
      neighbors: [],
      distFromAbutment: isBridge ? 0 : Infinity,
    });
    nodeMap.set(key, idx);
    return idx;
  };

  // First register exact abutment points for distance-to-abutment check
  const edgeRefs: SampledEdgeRef[] = [];
  for (let si = 0; si < allSegs.length; si++) {
    const seg = allSegs[si];
    const chain = buildSampledChain(seg, BRIDGE_SAMPLE_SPACING_M);
    const idxs: number[] = [];
    const ds: number[] = [];
    for (let k = 0; k < chain.xs.length; k++) {
      const isEnd = k === 0 || k === chain.xs.length - 1;
      const ni = getOrCreateNode(chain.xs[k], chain.zs[k], seg.isBridge, seg.roadClass, isEnd);
      if (idxs.length === 0 || idxs[idxs.length - 1] !== ni) {
        idxs.push(ni);
        ds.push(chain.dists[k]);
      }
    }
    if (idxs.length < 2) continue;
    edgeRefs.push({ seg, nodeIndices: idxs, dists: ds });

    // Connect consecutive nodes with natural slope preserved
    for (let k = 0; k < idxs.length - 1; k++) {
      const a = nodes[idxs[k]];
      const b = nodes[idxs[k + 1]];
      const segDs = Math.max(0.05, ds[k + 1] - ds[k]);
      const natSlope = Math.abs(b.groundY - a.groundY) / segDs;
      a.neighbors.push({ to: b.idx, ds: segDs, natSlope, isBridgeEdge: seg.isBridge });
      b.neighbors.push({ to: a.idx, ds: segDs, natSlope, isBridgeEdge: seg.isBridge });
    }
  }

  // Distance from nearest bridge node (SPFA with in-queue guard along edges)
  const q: number[] = [];
  const inQ = new Uint8Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].isBridge) {
      nodes[i].distFromAbutment = 0;
      q.push(i);
      inQ[i] = 1;
    }
  }
  for (let qi = 0; qi < q.length; qi++) {
    const uIdx = q[qi];
    inQ[uIdx] = 0;
    const u = nodes[uIdx];
    for (let e = 0; e < u.neighbors.length; e++) {
      const nb = u.neighbors[e];
      const v = nodes[nb.to];
      const nd = u.distFromAbutment + nb.ds;
      if (nd < v.distFromAbutment) {
        v.distFromAbutment = nd;
        if (!inQ[v.idx]) {
          inQ[v.idx] = 1;
          q.push(v.idx);
        }
      }
    }
  }

  // Compute nearest abutment distance for each bridge station (used to skip direct abutment road self-overlap)
  const distToNearestAbut = (wx: number, wz: number): number => {
    let best = Infinity;
    for (let i = 0; i < raw.abutmentPoints.length; i++) {
      const ap = raw.abutmentPoints[i];
      const d = Math.hypot(wx - ap.wx, wz - ap.wz);
      if (d < best) best = d;
    }
    return best;
  };

  // Sample obstacles beneath every bridge edge (centerline + left/right deck edges for oblique crossings!)
  const roadScratch: WorldRoadSeg[] = [];
  const railScratch: WorldRailSeg[] = [];
  const waterScratch: WorldWaterObstacle[] = [];

  const populateClearances = (layerClearanceM: number): { anyObstacle: boolean; minReqClr: number } => {
    let anyObstacle = false;
    let minReqClr = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].reqMinY = -Infinity;
      nodes[i].reqBaseY = 0;
      nodes[i].reqClr = 0;
      nodes[i].hasObstacle = false;
      nodes[i].obstacleKind = null;
    }
    for (let ei = 0; ei < edgeRefs.length; ei++) {
      const er = edgeRefs[ei];
      if (!er.seg.isBridge) continue;
      const bridgeSwW = er.seg.roadClass >= 1 && er.seg.roadClass <= 3 ? 0.9 : 0.0;
      const probeHalfW = er.seg.halfW + bridgeSwW;
      const idxs = er.nodeIndices;
      for (let k = 0; k < idxs.length; k++) {
        const nd = nodes[idxs[k]];
        const prev = nodes[idxs[Math.max(0, k - 1)]];
        const next = nodes[idxs[Math.min(idxs.length - 1, k + 1)]];
        const dx = next.wx - prev.wx;
        const dz = next.wz - prev.wz;
        const l = Math.hypot(dx, dz) || 1;
        const px = -dz / l;
        const pz = dx / l;
        const dAbut = distToNearestAbut(nd.wx, nd.wz);
        // Probe centerline + both edges including bridge sidewalk
        const offsets = [-probeHalfW, -er.seg.halfW * 0.5, 0, er.seg.halfW * 0.5, probeHalfW];
        for (let oi = 0; oi < offsets.length; oi++) {
          const sx = nd.wx + px * offsets[oi];
          const sz = nd.wz + pz * offsets[oi];
          const res = sampleObstacleClearanceAtPoint(
            sx,
            sz,
            er.seg.halfW,
            raw.layer,
            selfOsmIds,
            raw.groupKey,
            raw.abutmentOsmIds,
            dAbut,
            layerClearanceM,
            roadGrid,
            railGrid,
            waterGrid,
            lowerGroups,
            sampleFieldY,
            sampleTerrainY,
            roadScratch,
            railScratch,
            waterScratch,
            accessRoadHeightLookup
          );
          if (res.hasObstacle) {
            anyObstacle = true;
            if (res.reqClr < minReqClr) minReqClr = res.reqClr;
            if (res.minY > nd.reqMinY) {
              nd.reqMinY = res.minY;
              nd.reqBaseY = res.baseObstacleY;
              nd.reqClr = res.reqClr;
              nd.hasObstacle = true;
              nd.obstacleKind = res.kind;
            }
          }
        }
      }
    }
    return { anyObstacle, minReqClr: minReqClr < Infinity ? minReqClr : 0 };
  };

  // Pedestrian-only footbridges (roadClass > MAX_VEHICULAR_ROAD_CLASS) climb via stairs/switchbacks,
  // not 8% vehicular ramps; allow steeper transitions without reporting bogus impossibles.
  const isPedestrianOnly = raw.bridgeSegs.every((s) => s.roadClass > MAX_VEHICULAR_ROAD_CLASS);
  const baseMaxSlope = isPedestrianOnly ? 0.50 : BRIDGE_APPROACH_MAX_SLOPE;
  const relaxedMaxSlope = isPedestrianOnly ? 0.65 : BRIDGE_APPROACH_RELAXED_SLOPE;

  // Run solve with relaxation ladder:
  //   Pass 1: maxSlope = 8% (50% pedestrian), layerClearance = 5.5 m
  //   Pass 2: maxSlope = 12% (65% pedestrian), layerClearance = 5.5 m
  //   Pass 3: maxSlope = 12% (65% pedestrian), layerClearance = 4.5 m
  let relaxedSlope = false;
  let relaxedClearance = false;
  let impossible = false;
  let impossibleCause: string | null = null;
  let activeMaxSlope = baseMaxSlope;

  let clrInfo = populateClearances(BRIDGE_LAYER_CLEARANCE_M);
  let solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, baseMaxSlope, BRIDGE_SOLVER_FIXED_ITERS);

  if (clrInfo.anyObstacle && !solveStatus.feasible) {
    relaxedSlope = true;
    activeMaxSlope = relaxedMaxSlope;
    solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS);
  }
  // Only relax layer clearance (5.5 -> 4.5 m) if there are actually lower-layer bridge groups
  if (clrInfo.anyObstacle && !solveStatus.feasible && lowerGroups.length > 0) {
    relaxedClearance = true;
    clrInfo = populateClearances(BRIDGE_LAYER_CLEARANCE_RELAXED_M);
    solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS);
  }
  if (clrInfo.anyObstacle && !solveStatus.feasible) {
    impossible = true;
    impossibleCause = solveStatus.worstCause || 'restricción de gálibo/rampa incompatible';
  }

  // If NO obstacles at all beneath the bridge, ensure it stays smoothly at approach height (no pillars!)
  // Measure achieved min clearance and max ramp slope across solved edges
  let groupMinClearance: number | null = null;
  let groupMaxRampSlope = 0;
  let bboxMinX = Infinity, bboxMaxX = -Infinity, bboxMinZ = Infinity, bboxMaxZ = -Infinity;

  const solvedEdges: SolvedGroupEdge[] = [];
  const bridgeEdges: SolvedGroupEdge[] = [];
  const accessEdges: SolvedGroupEdge[] = [];
  const edgesByOsmId = new Map<number, SolvedGroupEdge[]>();
  const sampleVals: number[] = [];

  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const idxs = er.nodeIndices;
    const m = idxs.length;
    const xs = new Float64Array(m);
    const zs = new Float64Array(m);
    const ys = new Float64Array(m);
    const groundYs = new Float64Array(m);
    const dists = new Float64Array(m);
    const reqMinYs = new Float64Array(m);
    let edgeMinClr: number | null = null;

    for (let k = 0; k < m; k++) {
      const nd = nodes[idxs[k]];
      xs[k] = nd.wx;
      zs[k] = nd.wz;
      ys[k] = nd.y;
      groundYs[k] = nd.groundY;
      dists[k] = er.dists[k];
      reqMinYs[k] = nd.reqMinY;
      sampleVals.push(nd.y);

      if (nd.wx < bboxMinX) bboxMinX = nd.wx;
      if (nd.wx > bboxMaxX) bboxMaxX = nd.wx;
      if (nd.wz < bboxMinZ) bboxMinZ = nd.wz;
      if (nd.wz > bboxMaxZ) bboxMaxZ = nd.wz;

      if (er.seg.isBridge && nd.hasObstacle) {
        const achieved = nd.y - BRIDGE_DECK_THICKNESS_M - nd.reqBaseY;
        if (edgeMinClr === null || achieved < edgeMinClr) edgeMinClr = achieved;
        if (groupMinClearance === null || achieved < groupMinClearance) groupMinClearance = achieved;
      }

      if (k > 0) {
        const ds = Math.max(0.05, dists[k] - dists[k - 1]);
        const sl = Math.abs(ys[k] - ys[k - 1]) / ds;
        if (sl > groupMaxRampSlope) groupMaxRampSlope = sl;
      }
    }

    const se: SolvedGroupEdge = {
      edgeKey: er.seg.id,
      osmId: er.seg.osmId,
      tileKey: er.seg.tileKey,
      roadIdx: er.seg.roadIdx,
      isBridge: er.seg.isBridge,
      layer: er.seg.layer,
      roadClass: er.seg.roadClass,
      halfW: er.seg.halfW,
      xs,
      zs,
      ys,
      groundYs,
      dists,
      reqMinYs,
      totalLen: dists[m - 1],
      minClearanceM: edgeMinClr,
    };
    solvedEdges.push(se);
    if (se.isBridge) bridgeEdges.push(se);
    else accessEdges.push(se);
    let arr = edgesByOsmId.get(se.osmId);
    if (!arr) {
      arr = [];
      edgesByOsmId.set(se.osmId, arr);
    }
    arr.push(se);
  }

  // Fallback for impossible flag: check real ramp slope > 12.1%
  if (!clrInfo.anyObstacle && activeMaxSlope > 0) {
    // No obstacle case is never impossible
    impossible = false;
    impossibleCause = null;
  }

  const info: BridgeGroupInfo = {
    groupKey: raw.groupKey,
    osmIds: raw.osmIds,
    layer: raw.layer,
    minClearanceM: groupMinClearance !== null ? Number(groupMinClearance.toFixed(2)) : null,
    maxRampSlopePct: Number((groupMaxRampSlope * 100).toFixed(2)),
    hasObstacle: clrInfo.anyObstacle,
    relaxedSlope,
    relaxedClearance,
    impossible,
    impossibleCause,
    spanM: Number(raw.totalBridgeLen.toFixed(1)),
    bboxMinX,
    bboxMaxX,
    bboxMinZ,
    bboxMaxZ,
  };

  return {
    groupKey: raw.groupKey,
    fingerprint,
    info,
    edges: solvedEdges,
    bridgeEdges,
    accessEdges,
    edgesByOsmId,
    profileSamplesByteView: Float64Array.from(sampleVals),
    bboxMinX,
    bboxMaxX,
    bboxMinZ,
    bboxMaxZ,
  };
}

/**
 * Returns true if `tile` itself has any non-tunnel bridge road OR if any neighbor tile has
 * a non-tunnel bridge segment within `marginM` (default 60 m) of `tile`'s rectangle.
 */
export function hasBridgeInTileRectPlusMargin(
  tile: TileData,
  centerX: number,
  centerZ: number,
  tileSizeM: number,
  marginM = BRIDGE_TILE_MARGIN_M,
  extraNeighbors?: ReadonlyArray<{ tile: TileData; centerX: number; centerZ: number }>
): boolean {
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (r.bridge && !r.tunnel) return true;
  }
  if (!extraNeighbors || extraNeighbors.length === 0) return false;
  const half = tileSizeM * 0.5;
  const rMinX = centerX - half - marginM;
  const rMaxX = centerX + half + marginM;
  const rMinZ = centerZ - half - marginM;
  const rMaxZ = centerZ + half + marginM;
  for (let ni = 0; ni < extraNeighbors.length; ni++) {
    const n = extraNeighbors[ni];
    const roads = n.tile.renderRoads;
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (!r.bridge || r.tunnel) continue;
      const pts = r.ptsDm;
      for (let k = 0; k < pts.length - 1; k += 2) {
        const wx = pts[k] * 0.1 + n.centerX;
        const wz = pts[k + 1] * 0.1 + n.centerZ;
        if (wx >= rMinX && wx <= rMaxX && wz >= rMinZ && wz <= rMaxZ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Computes the world bounding boxes (+60 m margin) for all bridge groups touching `targetTileKey`,
 * so the geometry worker can prefetch any missing off-ring tiles via packs before solving.
 * Returns null if the tile has no bridge within its rect + 60 m.
 */
export function computeRequiredBridgeWorldBBox(
  tile: TileData,
  centerX: number,
  centerZ: number,
  extraMarginM = BRIDGE_APPROACH_MAX_CHAIN_M + BRIDGE_TILE_MARGIN_M,
  extraNeighbors?: ReadonlyArray<{ tile: TileData; centerX: number; centerZ: number }>,
  tileSizeM = 500
): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let found = false;
  const half = tileSizeM * 0.5;
  const rMinX = centerX - half - BRIDGE_TILE_MARGIN_M;
  const rMaxX = centerX + half + BRIDGE_TILE_MARGIN_M;
  const rMinZ = centerZ - half - BRIDGE_TILE_MARGIN_M;
  const rMaxZ = centerZ + half + BRIDGE_TILE_MARGIN_M;

  const expandFromTile = (t: TileData, cx: number, cz: number, filterRect: boolean) => {
    const roads = t.renderRoads;
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (!r.bridge || r.tunnel) continue;
      const pts = r.ptsDm;
      let touches = !filterRect;
      if (filterRect) {
        for (let k = 0; k < pts.length - 1; k += 2) {
          const wx = pts[k] * 0.1 + cx;
          const wz = pts[k + 1] * 0.1 + cz;
          if (wx >= rMinX && wx <= rMaxX && wz >= rMinZ && wz <= rMaxZ) {
            touches = true;
            break;
          }
        }
      }
      if (!touches) continue;
      for (let k = 0; k < pts.length - 1; k += 2) {
        const wx = pts[k] * 0.1 + cx;
        const wz = pts[k + 1] * 0.1 + cz;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
        found = true;
      }
    }
  };
  expandFromTile(tile, centerX, centerZ, false);
  if (extraNeighbors) {
    for (let i = 0; i < extraNeighbors.length; i++) {
      const n = extraNeighbors[i];
      expandFromTile(n.tile, n.centerX, n.centerZ, true);
    }
  }
  if (!found) return null;
  return {
    minX: minX - extraMarginM,
    maxX: maxX + extraMarginM,
    minZ: minZ - extraMarginM,
    maxZ: maxZ + extraMarginM,
  };
}

function computeRawGroupFingerprint(
  rg: RawBridgeGroup,
  tileEntries: ReadonlyArray<BridgeWorldTileEntry>,
  halfTileSizeM: number
): string {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const expand = (segs: ReadonlyArray<WorldRoadSeg>) => {
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si];
      if (s.minX < minX) minX = s.minX;
      if (s.maxX > maxX) maxX = s.maxX;
      if (s.minZ < minZ) minZ = s.minZ;
      if (s.maxZ > maxZ) maxZ = s.maxZ;
    }
  };
  expand(rg.bridgeSegs);
  expand(rg.accessSegs);
  const pad = BRIDGE_TILE_MARGIN_M;
  const qMinX = minX - pad;
  const qMaxX = maxX + pad;
  const qMinZ = minZ - pad;
  const qMaxZ = maxZ + pad;
  const keys: string[] = [];
  for (let i = 0; i < tileEntries.length; i++) {
    const te = tileEntries[i];
    if (
      te.centerX + halfTileSizeM >= qMinX &&
      te.centerX - halfTileSizeM <= qMaxX &&
      te.centerZ + halfTileSizeM >= qMinZ &&
      te.centerZ - halfTileSizeM <= qMaxZ
    ) {
      keys.push(te.key);
    }
  }
  if (keys.length === 0) return 'empty';
  keys.sort();
  return keys.join(',');
}

/**
 * Solves ALL bridge groups in the provided world context in ascending layer order.
 * Supports up to BRIDGE_LAYER_CYCLE_MAX_ITERS (3) fixed-point passes if two groups mutually depend.
 */
export function solveBridgeGroupsInWorld(ctx: BridgeWorldContext): Map<string, SolvedBridgeGroup> {
  const { sampleTerrainY, sampleFieldY } = makeWorldTerrainSampler(ctx);
  const { bridgeRoads, roadGrid, endpointGrid, railGrid, waterGrid } =
    buildWorldSegmentsAndObstacles(ctx, sampleTerrainY);
  const result = new Map<string, SolvedBridgeGroup>();
  if (bridgeRoads.length === 0) return result;

  const rawGroups = buildBridgeGroups(bridgeRoads, endpointGrid, sampleFieldY, sampleTerrainY);
  if (rawGroups.length === 0) return result;

  const tileEntries = Array.from(ctx.tiles.values());
  const halfTileSizeM = ctx.tileSizeM * 0.5;
  const groupFingerprints = new Array<string>(rawGroups.length);
  for (let i = 0; i < rawGroups.length; i++) {
    groupFingerprints[i] = computeRawGroupFingerprint(rawGroups[i], tileEntries, halfTileSizeM);
  }

  // Per-group cache lookup (shared across neighboring tiles & workers via group-local fingerprint)
  const cache = ctx.groupCache;
  const cachedByKey = new Map<string, SolvedBridgeGroup>();
  let allCached = Boolean(cache);
  if (cache) {
    for (let i = 0; i < rawGroups.length; i++) {
      const g = cache.get(rawGroups[i].groupKey);
      if (g && g.fingerprint === groupFingerprints[i]) {
        cachedByKey.set(g.groupKey, g);
      } else {
        allCached = false;
      }
    }
  }
  if (allCached && cache) {
    for (let i = 0; i < rawGroups.length; i++) {
      const g = cachedByKey.get(rawGroups[i].groupKey)!;
      // Refresh LRU position
      cache.delete(g.groupKey);
      cache.set(g.groupKey, g);
      result.set(g.groupKey, g);
    }
    return result;
  }

  // Solve in ascending layer order; if two groups share access/clearance dependencies, iterate <= 3 times
  let solvedList: SolvedBridgeGroup[] = [];
  const layers = new Set<number>(rawGroups.map((g) => g.layer));
  const maxPasses = layers.size > 1 ? BRIDGE_LAYER_CYCLE_MAX_ITERS : 1;

  for (let pass = 0; pass < maxPasses; pass++) {
    // Build a clean per-pass lookup from the previous pass ONLY (no cross-pass accumulation!)
    const prevAccessLookup =
      pass > 0 ? new Map<number, Array<{ groupKey: string; edge: SolvedGroupEdge }>>() : undefined;
    if (prevAccessLookup) {
      for (let si = 0; si < solvedList.length; si++) {
        const sg = solvedList[si];
        for (let ai = 0; ai < sg.accessEdges.length; ai++) {
          const ae = sg.accessEdges[ai];
          let list = prevAccessLookup.get(ae.osmId);
          if (!list) {
            list = [];
            prevAccessLookup.set(ae.osmId, list);
          }
          list.push({ groupKey: sg.groupKey, edge: ae });
        }
      }
    }

    const nextList: SolvedBridgeGroup[] = [];
    let maxChange = 0;
    const prevByKey = new Map<string, SolvedBridgeGroup>();
    for (let i = 0; i < solvedList.length; i++) prevByKey.set(solvedList[i].groupKey, solvedList[i]);

    for (let i = 0; i < rawGroups.length; i++) {
      const rg = rawGroups[i];
      // Reuse any group already solved with the exact same group-local tile set (e.g. from another worker)
      const hit = cachedByKey.get(rg.groupKey);
      if (hit) {
        nextList.push(hit);
        continue;
      }
      const lowerGroups: SolvedBridgeGroup[] = [];
      for (let j = 0; j < nextList.length; j++) {
        if (nextList[j].info.layer < rg.layer) lowerGroups.push(nextList[j]);
      }
      for (let j = 0; j < solvedList.length; j++) {
        const sg = solvedList[j];
        if (sg.info.layer < rg.layer && !lowerGroups.some((x) => x.groupKey === sg.groupKey)) {
          lowerGroups.push(sg);
        }
      }
      const solved = solveSingleBridgeGroup(
        rg,
        groupFingerprints[i],
        roadGrid,
        railGrid,
        waterGrid,
        lowerGroups,
        sampleFieldY,
        sampleTerrainY,
        prevAccessLookup
      );
      nextList.push(solved);
      const prev = prevByKey.get(rg.groupKey);
      if (prev && prev.profileSamplesByteView.length === solved.profileSamplesByteView.length) {
        for (let k = 0; k < solved.profileSamplesByteView.length; k++) {
          const d = Math.abs(solved.profileSamplesByteView[k] - prev.profileSamplesByteView[k]);
          if (d > maxChange) maxChange = d;
        }
      } else {
        maxChange = Infinity;
      }
    }
    solvedList = nextList;
    if (pass > 0 && maxChange < 0.01) break;
  }

  for (let i = 0; i < solvedList.length; i++) {
    const sg = solvedList[i];
    const wasCached = cachedByKey.has(sg.groupKey);
    result.set(sg.groupKey, sg);
    if (cache) {
      cache.delete(sg.groupKey);
      cache.set(sg.groupKey, sg);
      while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
        const firstKey = cache.keys().next().value;
        if (firstKey === undefined) break;
        cache.delete(firstKey);
      }
    }
    if (!wasCached && ctx.outNewlySolved) {
      ctx.outNewlySolved.push(sg);
    }
  }

  return result;
}

// ============================================================================
// Pillar obstacle checking (never on road, sidewalk, rail, or waterway)
// ============================================================================

function isPillarSpotBlocked(
  px: number,
  pz: number,
  pHalfW: number,
  selfOsm: number,
  allProfiles: ReadonlyArray<ConformedRoadProfile>,
  rail: ReadonlyArray<TileRail>,
  water: ReadonlyArray<TileWater>
): boolean {
  const pad = pHalfW + 0.5;
  for (let i = 0; i < allProfiles.length; i++) {
    const o = allProfiles[i];
    if (o.isBridge || o.road.tunnel || o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || o.count < 2) continue;
    if (o.road.osmId === selfOsm) continue;
    const swW = o.road.roadClass >= 1 && o.road.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M : 0;
    const thresh = o.halfW + swW + pad;
    for (let k = 0; k < o.count - 1; k++) {
      if (pointToSegDistXZ(px, pz, o.xs[k], o.zs[k], o.xs[k + 1], o.zs[k + 1]).dist <= thresh) {
        return true;
      }
    }
  }
  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= pad + 1.8) {
        return true;
      }
    }
  }
  // Never place a pillar in ANY waterway (polygon river or linear stream/quebrada)
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    if (w.isPolygon) {
      if (pointInWaterPolyXZ(px, pz, w.ptsDm, 0, 0)) return true;
      continue;
    }
    const widthM = Math.max(2.4, w.widthDm * 0.1);
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= widthM * 0.5 + pad) {
        return true;
      }
    }
  }
  return false;
}

// ============================================================================
// Binding solved world groups onto a tile's local ConformedRoadProfile[]
// ============================================================================

function projectOntoSolvedEdge(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge>,
  maxDistM = 2.0
): number | null {
  let bestDist = maxDistM;
  let bestY: number | null = null;
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    for (let k = 0; k < xs.length - 1; k++) {
      const { dist, t } = pointToSegDistXZ(wx, wz, xs[k], zs[k], xs[k + 1], zs[k + 1]);
      if (dist <= bestDist) {
        bestDist = dist;
        bestY = ys[k] * (1 - t) + ys[k + 1] * t;
      }
    }
  }
  return bestY;
}

/**
 * Applies world-space bridge group solver to a tile's local profiles, ensuring:
 * - Identical world-space deck profile across tile borders
 * - Exact seam matching (0.000 m step) between bridge deck and approach roads / junctions
 * - Ramp modifications written back to access road profiles (and marked protected)
 * - Pillars every 20-30 m only when span > 20 m and height > 3 m, never on road/sidewalk/rail/water
 */
export function solveBridgeProfilesFromApproaches(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  rail: ReadonlyArray<TileRail>,
  water: ReadonlyArray<TileWater>,
  waterProfiles: TileWaterProfiles | null,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  sampleTerrainY: (lx: number, lz: number) => number,
  sampleFieldY: (lx: number, lz: number, roadClass: number) => number,
  applySlopeChangeLimiter: (
    ys: Float32Array,
    leftYs: Float32Array,
    rightYs: Float32Array,
    dists: Float32Array,
    maxDelta5m: number,
    iters: number,
    lockStart: boolean,
    lockEnd: boolean
  ) => void,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  junctions?: ReadonlyArray<ComputedJunction>,
  worldContext?: BridgeWorldContext | null,
  tileCenterX = 0,
  tileCenterZ = 0,
  currentTile?: TileData | null
): BridgeSolveResult {
  void applySlopeChangeLimiter;
  void junctions;

  const pillarsByProfile = new Map<number, BridgePillarSpec[]>();
  const justifiedHighBridge = new Set<number>();
  const modifiedAccessProfiles = new Set<number>();
  const groupInfoByOsmId = new Map<number, BridgeGroupInfo>();
  const groupsList: BridgeGroupInfo[] = [];
  const impossibleBridges: BridgeImpossibleEntry[] = [];

  // Build local fallback world context if caller didn't supply a full multi-tile BridgeWorldContext
  let ctx: BridgeWorldContext;
  if (worldContext) {
    ctx = worldContext;
  } else {
    const synthRoads: RenderRoad[] = [];
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      const ptsDm: number[] = [];
      for (let k = 0; k < p.count; k++) {
        ptsDm.push(Math.round(p.xs[k] * 10), Math.round(p.zs[k] * 10));
      }
      synthRoads.push({ ...p.road, ptsDm });
    }
    const synthTile: TileData = currentTile ?? {
      id: '0_0',
      ix: 0,
      iz: 0,
      centerX: tileCenterX,
      centerZ: tileCenterZ,
      region: 'local',
      renderRoads: synthRoads,
      graphEdges: [],
      buildings: [],
      water: water.slice(),
      green: [],
      rail: rail.slice(),
      pois: [],
      boundaryGrid: { cellSizeM: 100, cols: 0, rows: 0, municipalityIds: [], barrioIds: [] },
    };
    const tilesMap = new Map<string, BridgeWorldTileEntry>();
    tilesMap.set(synthTile.id, {
      key: synthTile.id,
      centerX: synthTile.centerX,
      centerZ: synthTile.centerZ,
      tile: synthTile,
      grid,
      waterProfiles,
      sampleFieldY: (wx, wz, rc) => sampleFieldY(wx - synthTile.centerX, wz - synthTile.centerZ, rc),
    });
    ctx = {
      tiles: tilesMap,
      tileSizeM,
      heightSpacingM: grid.samplesPerSide > 1 ? tileSizeM / (grid.samplesPerSide - 1) : 4,
    };
  }

  const solvedGroups = solveBridgeGroupsInWorld(ctx);
  if (solvedGroups.size === 0) {
    return {
      pillarsByProfile,
      justifiedHighBridge,
      modifiedAccessProfiles,
      groupInfoByOsmId,
      groups: groupsList,
      impossibleBridges,
      solvedGroups,
    };
  }

  // Index solved edges by osmId (bridge & access separately)
  const bridgeGroupByOsm = new Map<number, SolvedBridgeGroup>();
  const accessGroupByOsm = new Map<number, SolvedBridgeGroup[]>();
  const presentGroupKeys = new Set<string>();

  solvedGroups.forEach((sg) => {
    for (let i = 0; i < sg.info.osmIds.length; i++) {
      bridgeGroupByOsm.set(sg.info.osmIds[i], sg);
    }
    for (let i = 0; i < sg.accessEdges.length; i++) {
      const osm = sg.accessEdges[i].osmId;
      let arr = accessGroupByOsm.get(osm);
      if (!arr) {
        arr = [];
        accessGroupByOsm.set(osm, arr);
      }
      if (!arr.includes(sg)) arr.push(sg);
    }
  });

  // 1. Apply solved ramp profiles to NON-BRIDGE access road profiles in this tile
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.count < 2) continue;
    const grps = accessGroupByOsm.get(p.road.osmId);
    if (!grps || grps.length === 0) continue;

    let changed = false;
    for (let k = 0; k < p.count; k++) {
      const wx = p.xs[k] + tileCenterX;
      const wz = p.zs[k] + tileCenterZ;
      let bestY: number | null = null;
      let bestDiff = -1;
      for (let gi = 0; gi < grps.length; gi++) {
        const g = grps[gi];
        const eList = g.accessEdges.filter((e) => e.osmId === p.road.osmId);
        const sy = projectOntoSolvedEdge(wx, wz, eList, 1.5);
        if (sy === null) continue;
        // Take the raised ramp height if multiple bridge groups share this access
        const diff = sy - p.ys[k];
        if (diff > 0.005 && diff > bestDiff) {
          bestDiff = diff;
          bestY = sy;
        }
      }
      if (bestY !== null) {
        const dy = bestY - p.ys[k];
        p.ys[k] = bestY;
        p.leftYs[k] += dy;
        p.rightYs[k] += dy;
        changed = true;
      }
    }
    if (changed) {
      // Pin junction-bound endpoint ONLY if it is NOT raised above ground by a bridge ramp
      // (otherwise pulling an abutment access back to 0 m creates a vertical cliff!)
      const bind = bindings[i];
      if (bind?.startJunction && bind?.startLeg) {
        const jY = evalJunctionSurfaceY(bind.startJunction, p.xs[0], p.zs[0]);
        if (p.ys[0] <= jY + 0.5) {
          p.ys[0] = jY;
          p.leftYs[0] = jY;
          p.rightYs[0] = jY;
        }
      }
      if (bind?.endJunction && bind?.endLeg) {
        const last = p.count - 1;
        const jY = evalJunctionSurfaceY(bind.endJunction, p.xs[last], p.zs[last]);
        if (p.ys[last] <= jY + 0.5) {
          p.ys[last] = jY;
          p.leftYs[last] = jY;
          p.rightYs[last] = jY;
        }
      }
      modifiedAccessProfiles.add(i);
      recomputeNormals(p);
    }
  }

  // Helper to locate exact connected non-bridge access endpoint in this tile for seam locking
  const findLocalAccessAtEnd = (
    lx: number,
    lz: number,
    bridgeIdx: number
  ): { idx: number; endIdx: number; y: number; leftY: number; rightY: number; x: number; z: number } | null => {
    let bestD = 1.5;
    let best: { idx: number; endIdx: number; y: number; leftY: number; rightY: number; x: number; z: number } | null = null;
    for (let j = 0; j < profiles.length; j++) {
      if (j === bridgeIdx) continue;
      const o = profiles[j];
      if (o.isBridge || o.road.tunnel || o.count < 2) continue;
      const d0 = Math.hypot(o.xs[0] - lx, o.zs[0] - lz);
      if (d0 <= bestD) {
        bestD = d0;
        best = { idx: j, endIdx: 0, y: o.ys[0], leftY: o.leftYs[0], rightY: o.rightYs[0], x: o.xs[0], z: o.zs[0] };
      }
      const ol = o.count - 1;
      const d1 = Math.hypot(o.xs[ol] - lx, o.zs[ol] - lz);
      if (d1 <= bestD) {
        bestD = d1;
        best = { idx: j, endIdx: ol, y: o.ys[ol], leftY: o.leftYs[ol], rightY: o.rightYs[ol], x: o.xs[ol], z: o.zs[ol] };
      }
    }
    return best;
  };

  // 2. Apply solved bridge group deck heights to every bridge profile in this tile
  for (let i = 0; i < profiles.length; i++) {
    const bp = profiles[i];
    if (!bp.isBridge || bp.count < 2) continue;
    const sg = bridgeGroupByOsm.get(bp.road.osmId);
    if (!sg) continue;

    groupInfoByOsmId.set(bp.road.osmId, sg.info);
    if (!presentGroupKeys.has(sg.groupKey)) {
      presentGroupKeys.add(sg.groupKey);
      groupsList.push(sg.info);
      if (sg.info.impossible) {
        impossibleBridges.push({
          groupKey: sg.groupKey,
          osmIds: sg.info.osmIds,
          layer: sg.info.layer,
          cause: sg.info.impossibleCause ?? 'inviable',
          maxRampSlope: sg.info.maxRampSlopePct,
          minAchievedClearanceM: sg.info.minClearanceM ?? 0,
          requiredClearanceM: sg.info.relaxedClearance ? BRIDGE_LAYER_CLEARANCE_RELAXED_M : BRIDGE_ROAD_CLEARANCE_M,
          centerX: (sg.bboxMinX + sg.bboxMaxX) * 0.5,
          centerZ: (sg.bboxMinZ + sg.bboxMaxZ) * 0.5,
        });
      }
    }

    if (sg.info.hasObstacle) {
      justifiedHighBridge.add(i);
    }

    const eList = sg.edgesByOsmId.get(bp.road.osmId) ?? sg.bridgeEdges;
    for (let k = 0; k < bp.count; k++) {
      const wx = bp.xs[k] + tileCenterX;
      const wz = bp.zs[k] + tileCenterZ;
      const sy = projectOntoSolvedEdge(wx, wz, eList, 3.0);
      if (sy !== null) {
        bp.ys[k] = sy;
        bp.leftYs[k] = sy;
        bp.rightYs[k] = sy;
      } else {
        const fb = sampleFieldY(bp.xs[k], bp.zs[k], bp.road.roadClass) + ROAD_SURFACE_LIFT_M;
        bp.ys[k] = fb;
        bp.leftYs[k] = fb;
        bp.rightYs[k] = fb;
      }
    }

    // Exact seam locking at bridge abutments against local junction or access road
    const bind = bindings[i];
    const last = bp.count - 1;
    const lockEnd = (endIdx: 0 | number) => {
      const isStart = endIdx === 0;
      const junc = isStart ? bind?.startJunction : bind?.endJunction;
      const leg = isStart ? bind?.startLeg : bind?.endLeg;
      const acc = findLocalAccessAtEnd(bp.xs[endIdx], bp.zs[endIdx], i);
      if (acc) {
        // Share exact vertex Y (0.000 m step!) between bridge deck and access road
        const seamY = Math.abs(bp.ys[endIdx] - acc.y) <= 0.6
          ? Math.max(bp.ys[endIdx], acc.y)
          : bp.ys[endIdx];
        bp.ys[endIdx] = seamY;
        bp.leftYs[endIdx] = seamY;
        bp.rightYs[endIdx] = seamY;
        const ap = profiles[acc.idx];
        const dy = seamY - ap.ys[acc.endIdx];
        if (Math.abs(dy) > 0.001) {
          ap.ys[acc.endIdx] = seamY;
          ap.leftYs[acc.endIdx] += dy;
          ap.rightYs[acc.endIdx] += dy;
          modifiedAccessProfiles.add(acc.idx);
          recomputeNormals(ap);
        }
        return;
      }
      if (junc && leg) {
        const jY = evalJunctionSurfaceY(junc, bp.xs[endIdx], bp.zs[endIdx]);
        if (bp.ys[endIdx] <= jY + 0.5) {
          bp.ys[endIdx] = jY;
          bp.leftYs[endIdx] = jY;
          bp.rightYs[endIdx] = jY;
        }
      }
    };
    lockEnd(0);
    lockEnd(last);
    recomputeNormals(bp);

    // 3. Emit pillars every 20-30 m ONLY if group span > 20 m and deck > 3 m above ground.
    //    Never place on road, sidewalk, rail, or waterway; try lateral/longitudinal shifts first.
    const totalSpan = bp.dists[last];
    const effectiveSpan = Math.max(totalSpan, sg.info.spanM);
    if (effectiveSpan > BRIDGE_PILLAR_MIN_SPAN_M && totalSpan > 4.0) {
      const pillarList: BridgePillarSpec[] = [];
      const pillarCount = Math.max(1, Math.floor(totalSpan / BRIDGE_PILLAR_SPACING_M) - (totalSpan < 30 ? 0 : 1));
      const stepDist = Math.max(
        BRIDGE_PILLAR_SPACING_MIN_M,
        Math.min(BRIDGE_PILLAR_SPACING_MAX_M, totalSpan / (pillarCount + 1))
      );
      const pHalfW = Math.min(1.4, bp.halfW * 0.35);

      for (let targetS = stepDist; targetS <= totalSpan - 8.0; targetS += stepDist) {
        let segK = 0;
        while (segK < last - 1 && bp.dists[segK + 1] < targetS) segK++;
        const s0 = bp.dists[segK];
        const s1 = bp.dists[segK + 1];
        const t = s1 > s0 + 1e-5 ? (targetS - s0) / (s1 - s0) : 0;
        const cx = bp.xs[segK] * (1 - t) + bp.xs[segK + 1] * t;
        const cz = bp.zs[segK] * (1 - t) + bp.zs[segK + 1] * t;
        const deckY = bp.ys[segK] * (1 - t) + bp.ys[segK + 1] * t;
        const dx = bp.xs[segK + 1] - bp.xs[segK];
        const dz = bp.zs[segK + 1] - bp.zs[segK];
        const segLen = Math.hypot(dx, dz) || 1;
        const perpX = -dz / segLen;
        const perpZ = dx / segLen;

        // Candidate lateral shifts: center first, then deck edge / median
        const latOffsets = [0, bp.halfW * 0.85, -bp.halfW * 0.85, bp.halfW * 1.15, -bp.halfW * 1.15];
        let placed = false;
        for (let oi = 0; oi < latOffsets.length; oi++) {
          const px = cx + perpX * latOffsets[oi];
          const pz = cz + perpZ * latOffsets[oi];
          const groundY = sampleTerrainY(px, pz);
          if (deckY - groundY <= BRIDGE_PILLAR_MIN_HEIGHT_M) continue;
          if (isPillarSpotBlocked(px, pz, pHalfW, bp.road.osmId, profiles, rail, water)) continue;
          pillarList.push({ x: px, z: pz, deckY, groundY, halfW: pHalfW });
          placed = true;
          break;
        }
        // If blocked laterally, try small longitudinal shifts (±3 m)
        if (!placed) {
          const tx = dx / segLen;
          const tz = dz / segLen;
          for (const ls of [-3.0, 3.0, -5.0, 5.0]) {
            const px = cx + tx * ls;
            const pz = cz + tz * ls;
            const groundY = sampleTerrainY(px, pz);
            if (deckY - groundY <= BRIDGE_PILLAR_MIN_HEIGHT_M) continue;
            if (isPillarSpotBlocked(px, pz, pHalfW, bp.road.osmId, profiles, rail, water)) continue;
            pillarList.push({ x: px, z: pz, deckY, groundY, halfW: pHalfW });
            break;
          }
        }
      }
      if (pillarList.length > 0) {
        pillarsByProfile.set(i, pillarList);
      }
    }
  }

  // Deterministic order of impossible bridges & groups
  groupsList.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));
  impossibleBridges.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));

  return {
    pillarsByProfile,
    justifiedHighBridge,
    modifiedAccessProfiles,
    groupInfoByOsmId,
    groups: groupsList,
    impossibleBridges,
    solvedGroups,
  };
}
