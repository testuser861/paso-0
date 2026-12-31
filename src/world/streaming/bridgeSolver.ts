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
import {
  collectDesnivelRoadInputsFromTiles,
  computeDesnivelDecisions,
  type DesnivelAnalysisResult,
} from './experimental/decisionDesnivel';
import {
  applyDepressedProfileAndRampCapExperimental,
  computeRoundaboutRingElevations,
  evalRoundaboutRingTerrainY,
  findRoundaboutRingAtPoint,
  isDirectBridgeAccessContinuation,
  isPointOnRoundaboutRing,
  isRealRoadCrossingUnderBridge,
  lowerJunctionsForDepressedRampsExperimental,
  relockModifiedAccessRoadsToJunctionsExperimental,
  shouldLiftJunctionAtBridgeAbutmentExperimental,
  solveDepressedRoadsFromDecisions,
  straightenANivelBridgeNodes,
  tryFallbackToClassicBridgeSolutionExperimental,
  type DepressedSideStreetShortfall,
  type RoundaboutRingElevation,
} from './experimental/elevacionPuentes';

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
export const BRIDGE_CONNECT_TOL_M = 1.5;
export const BRIDGE_APPROACH_MAX_CHAIN_M = 250.0;
export const BRIDGE_APPROACH_EXTENDED_CHAIN_M = 400.0;
export const BRIDGE_UNDERPASS_MAX_DEPRESS_M = 2.0;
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
  /** True when the pillar was shifted laterally or longitudinally to avoid a road, rail, or waterway below. */
  shifted?: boolean;
}

export interface SmartPillarRoadObstacle {
  osmId: number;
  isBridge: boolean;
  tunnel: boolean;
  roadClass: number;
  halfW: number;
  sidewalkLeft?: boolean;
  sidewalkRight?: boolean;
  points: ReadonlyArray<{ x: number; z: number; y: number }>;
}

export interface SmartBridgePillarsResult {
  pillars: BridgePillarSpec[];
  shiftedCount: number;
  skippedCount: number;
}

export type AccessChainStopReason =
  | 'sin_conexion'
  | 'tile_sin_datos'
  | 'cruce'
  | 'clase'
  | 'limite_longitud'
  | 'a_nivel'
  | 'bucle';

export interface AccessChainSideDiag {
  side: number;
  startX: number;
  startZ: number;
  lengthM: number;
  segmentsCrossed: number;
  junctionsCrossed: number;
  stopReason: AccessChainStopReason;
  stopDetail: string;
}

export interface UnderpassDepression {
  osmId: number;
  wx: number;
  wz: number;
  depressM: number;
  rampLenM: number;
  roadClass: number;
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
  chainSides?: AccessChainSideDiag[];
}

export type BridgeCrossingKind = 'calzada' | 'via_ferrea' | 'agua' | 'puente';

export interface BridgeUnderpassCrossing {
  kind: BridgeCrossingKind;
  osmId: number;
  roadClass: number;
  wx: number;
  wz: number;
  baseY: number;
  requiredClearanceM: number;
  requiredDeckY: number;
  distToNearestAbutmentM: number;
}

export interface BridgeUnderpassRelation {
  groupKey: string;
  crossings: BridgeUnderpassCrossing[];
  hasRoadOrRailCrossing: boolean;
  hasWaterCrossing: boolean;
  hasLowerBridgeCrossing: boolean;
  groundOrWaterOnly: boolean;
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
  extendedChain?: boolean;
  underpassDepressM?: number;
  impossible: boolean;
  impossibleCause: string | null;
  chainSides?: AccessChainSideDiag[];
  underpassRelation?: BridgeUnderpassRelation;
  /** True when experimental mode fell back to classic heights for this group because clearance could not be met. */
  fallbackToClassic?: boolean;
  /** Human-readable note when fallbackToClassic is true. */
  pendingNote?: string;
  /** Experimental grade-separation decision role applied to this bridge group. */
  desnivelRole?: 'a_nivel' | 'sube' | 'hunde';
  /** Experimental grade-separation offset relative to street level (m). */
  desnivelOffsetM?: number;
  /** True when an `a_nivel` bridge span smoothed connected access edges to meet <= 8-12% slope. */
  aNivelSmoothed?: boolean;
  /** Experimental post-resolution clearance guard warning when actual upperY - lowerY < 5.5 m. */
  gapWarning?: 'gap_insuficiente';
  /** Minimum measured real surface-to-surface gap (upperY - lowerY) across depressed crossings (m). */
  gapMinM?: number;
  /** Action taken by the experimental post-resolution clearance guard, if any. */
  gapGuardAction?: 'lifted' | 'gap_insuficiente' | 'reseated_a_nivel';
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
  /** Optional lower-road depressions applied in relaxation step (iii). */
  underpassDepressions?: UnderpassDepression[];
  /** Optional world-space depressed road edges solved from decisionDesnivel (experimental only). */
  desnivelDepressedEdges?: SolvedGroupEdge[];
  /** Optional roundabout-over-trench leveled ring elevation affecting this group (experimental only). */
  roundaboutElevations?: RoundaboutRingElevation[];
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
  /** Junction IDs whose plane height was raised to meet an abutting bridge/ramp. */
  raisedJunctionIds?: Set<string>;
  /** Non-bridge profile indices depressed by decisionDesnivel (experimental only). */
  depressedProfiles?: Set<number>;
  /** All world-space depressed road edges (from both worldDepressedRes and solvedGroups, experimental only). */
  worldDepressedEdges?: SolvedGroupEdge[];
  /** Junction IDs lowered to follow a depressed road ramp (experimental only). */
  loweredJunctionIds?: Set<string>;
  /** Non-depressed side-street profile indices blended into a lowered ramp junction (experimental only). */
  modifiedSideStreetProfiles?: Set<number>;
  /** Side streets lacking length to blend into a lowered ramp junction at <= 12% (experimental only). */
  insufficientDepressedSideStreets?: DepressedSideStreetShortfall[];
  /** Leveled roundabout-over-trench ring elevations computed from world terrain (experimental only). */
  roundaboutElevations?: RoundaboutRingElevation[];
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
  const dx = px - qx;
  const dz = pz - qz;
  return { dist: Math.sqrt(dx * dx + dz * dz), t, qx, qz };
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
  private readonly buckets = new Map<number, number[]>();
  private readonly items: T[] = [];
  private stampArr = new Int32Array(256);
  private queryStamp = 0;

  constructor(cellM = 32) {
    this.cellM = cellM;
    this.invCell = 1 / cellM;
  }

  insert(item: T, pad = 0): void {
    const idx = this.items.length;
    this.items.push(item);
    if (idx >= this.stampArr.length) {
      const next = new Int32Array(this.stampArr.length * 2);
      next.set(this.stampArr);
      this.stampArr = next;
    }
    const c0 = Math.floor((item.minX - pad) * this.invCell);
    const c1 = Math.floor((item.maxX + pad) * this.invCell);
    const r0 = Math.floor((item.minZ - pad) * this.invCell);
    const r1 = Math.floor((item.maxZ + pad) * this.invCell);
    for (let r = r0; r <= r1; r++) {
      const rOff = r + 1048576;
      for (let c = c0; c <= c1; c++) {
        const k = (c + 1048576) * 2097152 + rOff;
        let list = this.buckets.get(k);
        if (!list) {
          list = [];
          this.buckets.set(k, list);
        }
        list.push(idx);
      }
    }
  }

  query(wx: number, wz: number, radius: number, out: T[]): void {
    out.length = 0;
    const c0 = Math.floor((wx - radius) * this.invCell);
    const c1 = Math.floor((wx + radius) * this.invCell);
    const r0 = Math.floor((wz - radius) * this.invCell);
    const r1 = Math.floor((wz + radius) * this.invCell);
    let stamp = this.queryStamp + 1;
    if (stamp >= 0x7fffffff) {
      this.stampArr.fill(0);
      stamp = 1;
    }
    this.queryStamp = stamp;
    const stamps = this.stampArr;
    const items = this.items;
    for (let r = r0; r <= r1; r++) {
      const rOff = r + 1048576;
      for (let c = c0; c <= c1; c++) {
        const list = this.buckets.get((c + 1048576) * 2097152 + rOff);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (stamps[idx] !== stamp) {
            stamps[idx] = stamp;
            out.push(items[idx]);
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
  /** Node keys corresponding to far-end anchor points (250 m / 400 m or far dead-end). */
  anchorKeys: Set<string>;
  /** Node keys corresponding to at-grade junctions along access chains (informational, NOT hard-pinned). */
  junctionKeys: Set<string>;
  /** OsmIds of roads attached directly to bridge abutments. */
  abutmentOsmIds: Set<number>;
  abutmentPoints: Array<{ wx: number; wz: number; outX: number; outZ: number }>;
  /** Diagnostic summary per open abutment side. */
  chainSides: AccessChainSideDiag[];
  totalBridgeLen: number;
}

interface LoadedTileCoverage {
  halfTileSizeM: number;
  centers: Array<{ cx: number; cz: number }>;
  hasAt(wx: number, wz: number): boolean;
  isNearMissingTile(wx: number, wz: number, marginM?: number): boolean;
}

function buildLoadedTileCoverage(ctx: BridgeWorldContext): LoadedTileCoverage {
  const half = ctx.tileSizeM * 0.5;
  const centers: Array<{ cx: number; cz: number }> = [];
  ctx.tiles.forEach((entry) => {
    centers.push({ cx: entry.centerX, cz: entry.centerZ });
  });
  const hasAt = (wx: number, wz: number): boolean => {
    for (let i = 0; i < centers.length; i++) {
      const c = centers[i];
      if (Math.abs(wx - c.cx) <= half + 0.5 && Math.abs(wz - c.cz) <= half + 0.5) {
        return true;
      }
    }
    return false;
  };
  const isNearMissingTile = (wx: number, wz: number, marginM = 3.0): boolean => {
    // Check 4 cardinal probe points slightly outward from (wx, wz)
    const probes: Array<[number, number]> = [
      [wx + marginM, wz],
      [wx - marginM, wz],
      [wx, wz + marginM],
      [wx, wz - marginM],
    ];
    for (let p = 0; p < 4; p++) {
      if (!hasAt(probes[p][0], probes[p][1])) return true;
    }
    return false;
  };
  return { halfTileSizeM: half, centers, hasAt, isNearMissingTile };
}

function traceAccessChainsForComponent(
  compSegs: WorldRoadSeg[],
  endpointGrid: EndpointSpatialGrid,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number,
  maxChainM: number,
  coverage?: LoadedTileCoverage,
  experimental = true
): {
  accessSegs: WorldRoadSeg[];
  anchorKeys: Set<string>;
  junctionKeys: Set<string>;
  abutmentOsmIds: Set<number>;
  abutmentPoints: Array<{ wx: number; wz: number; outX: number; outZ: number }>;
  chainSides: AccessChainSideDiag[];
} {
  const compSet = new Set(compSegs);
  const abutmentPoints: Array<{ wx: number; wz: number; outX: number; outZ: number }> = [];
  const abutmentOsmIds = new Set<number>();
  const accessSegSet = new Set<WorldRoadSeg>();
  const anchorKeys = new Set<string>();
  const junctionKeys = new Set<string>();
  const chainSides: AccessChainSideDiag[] = [];
  const nearScratch: Array<{ seg: WorldRoadSeg; atStart: boolean; dist: number }> = [];
  const walkScratch: Array<{ seg: WorldRoadSeg; atStart: boolean; dist: number }> = [];

  const checkAbutment = (seg: WorldRoadSeg, atStart: boolean) => {
    const ex = atStart ? seg.startX : seg.endX;
    const ez = atStart ? seg.startZ : seg.endZ;
    const oppX = atStart ? seg.endX : seg.startX;
    const oppZ = atStart ? seg.endZ : seg.startZ;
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
        if (experimental) {
          if (nb.seg === seg) continue;
          const nbx = nb.atStart ? nb.seg.startX : nb.seg.endX;
          const nbz = nb.atStart ? nb.seg.startZ : nb.seg.endZ;
          const dOpp = Math.hypot(nbx - oppX, nbz - oppZ);
          if (nb.dist > dOpp) continue;
        }
        hasSameCompBridge = true;
        break;
      }
    }
    if (hasSameCompBridge) return;

    abutmentPoints.push({ wx: ex, wz: ez, outX, outZ });
    const sideIdx = chainSides.length;
    const isVehicularBridge = seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS;

    // Find connected non-bridge, non-tunnel access streets starting here
    const initialCandidates: Array<{ seg: WorldRoadSeg; atStart: boolean; dot: number; isSameOsm: boolean }> = [];
    let sawClassMismatch = false;
    let sawOtherLayerOrTunnel = false;
    for (let j = 0; j < nearScratch.length; j++) {
      const nb = nearScratch[j];
      if (nb.seg === seg) continue;
      if (nb.seg.isBridge || nb.seg.isTunnel) {
        sawOtherLayerOrTunnel = true;
        continue;
      }
      if (isVehicularBridge !== (nb.seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS)) {
        sawClassMismatch = true;
        continue;
      }
      abutmentOsmIds.add(nb.seg.osmId);
      const s = nb.seg;
      const p2x = nb.atStart ? s.xs[1] : s.xs[s.xs.length - 2];
      const p2z = nb.atStart ? s.zs[1] : s.zs[s.zs.length - 2];
      const p1x = nb.atStart ? s.startX : s.endX;
      const p1z = nb.atStart ? s.startZ : s.endZ;
      const l2 = Math.hypot(p2x - p1x, p2z - p1z) || 1;
      const dot = ((p2x - p1x) / l2) * outX + ((p2z - p1z) / l2) * outZ;
      initialCandidates.push({ seg: s, atStart: nb.atStart, dot, isSameOsm: s.osmId === seg.osmId });
    }

    if (initialCandidates.length === 0) {
      let stopReason: AccessChainStopReason = 'sin_conexion';
      let stopDetail = 'sin vía de acceso en 1.5 m';
      if (coverage?.isNearMissingTile(ex, ez, 3.0)) {
        stopReason = 'tile_sin_datos';
        stopDetail = 'extremo en borde de tile sin datos cargados';
      } else if (sawClassMismatch) {
        stopReason = 'clase';
        stopDetail = 'solo vía peatonal conectada a puente vehicular';
      } else if (sawOtherLayerOrTunnel) {
        stopReason = 'cruce';
        stopDetail = 'solo conectado a otro puente/túnel';
      }
      chainSides.push({
        side: sideIdx,
        startX: quantizeDm(ex),
        startZ: quantizeDm(ez),
        lengthM: 0,
        segmentsCrossed: 0,
        junctionsCrossed: 0,
        stopReason,
        stopDetail,
      });
      return;
    }

    initialCandidates.sort((a, b) => {
      if (a.isSameOsm !== b.isSameOsm) return a.isSameOsm ? -1 : 1;
      if (b.dot !== a.dot) return b.dot - a.dot;
      return a.seg.osmId - b.seg.osmId;
    });

    const traceQueue: Array<{
      seg: WorldRoadSeg;
      enterAtStart: boolean;
      distSoFar: number;
      prevDirX: number;
      prevDirZ: number;
    }> = [];
    const seenSeg = new Set<WorldRoadSeg>();
    // Follow the best aligned continuation (plus exact same osmId if bifurcated at abutment)
    for (let c = 0; c < initialCandidates.length; c++) {
      const cand = initialCandidates[c];
      if (c > 0 && cand.dot < 0.25 && !cand.isSameOsm) continue;
      if (seenSeg.has(cand.seg)) continue;
      seenSeg.add(cand.seg);
      traceQueue.push({
        seg: cand.seg,
        enterAtStart: cand.atStart,
        distSoFar: 0,
        prevDirX: outX,
        prevDirZ: outZ,
      });
      if (c === 0 && cand.dot >= 0.45 && initialCandidates.length > 1) {
        break;
      }
    }

    let maxLenReached = 0;
    let segmentsCrossed = 0;
    let junctionsCrossed = 0;
    let stopReason: AccessChainStopReason = 'sin_conexion';
    let stopDetail = 'sin continuación';

    while (traceQueue.length > 0) {
      const cur = traceQueue.shift()!;
      const s = cur.seg;
      accessSegSet.add(s);
      segmentsCrossed++;

      const nextDist = cur.distSoFar + s.totalLen;
      if (nextDist > maxLenReached) maxLenReached = nextDist;
      const exitAtStart = !cur.enterAtStart;
      const ox = exitAtStart ? s.startX : s.endX;
      const oz = exitAtStart ? s.startZ : s.endZ;
      const px = exitAtStart ? s.xs[1] : s.xs[s.xs.length - 2];
      const pz = exitAtStart ? s.zs[1] : s.zs[s.zs.length - 2];
      const vl = Math.hypot(ox - px, oz - pz) || 1;
      const fwdX = (ox - px) / vl;
      const fwdZ = (oz - pz) / vl;

      if (nextDist >= maxChainM) {
        anchorKeys.add(snapCoordKey(ox, oz, 0.5));
        stopReason = 'limite_longitud';
        stopDetail = `alcanzó límite de cadena (${maxChainM} m)`;
        continue;
      }

      endpointGrid.findNear(ox, oz, BRIDGE_CONNECT_TOL_M, walkScratch);
      const conts: Array<{ seg: WorldRoadSeg; atStart: boolean; dot: number; isSameOsm: boolean }> = [];
      let degreeCount = 1;
      let sawWalkClassMismatch = false;
      for (let j = 0; j < walkScratch.length; j++) {
        const nb = walkScratch[j];
        if (nb.seg === s) continue;
        degreeCount++;
        if (nb.seg.isBridge || nb.seg.isTunnel) continue;
        if (isVehicularBridge !== (nb.seg.roadClass <= MAX_VEHICULAR_ROAD_CLASS)) {
          sawWalkClassMismatch = true;
          continue;
        }
        const ns = nb.seg;
        const p2x = nb.atStart ? ns.xs[1] : ns.xs[ns.xs.length - 2];
        const p2z = nb.atStart ? ns.zs[1] : ns.zs[ns.zs.length - 2];
        const p1x = nb.atStart ? ns.startX : ns.endX;
        const p1z = nb.atStart ? ns.startZ : ns.endZ;
        const l2 = Math.hypot(p2x - p1x, p2z - p1z) || 1;
        const dot = ((p2x - p1x) / l2) * fwdX + ((p2z - p1z) / l2) * fwdZ;
        conts.push({ seg: ns, atStart: nb.atStart, dot, isSameOsm: ns.osmId === s.osmId });
      }

      if (degreeCount >= 3) {
        junctionsCrossed++;
        junctionKeys.add(snapCoordKey(ox, oz, 0.5));
      }

      if (conts.length === 0) {
        if (coverage?.isNearMissingTile(ox, oz, 3.0)) {
          stopReason = 'tile_sin_datos';
          stopDetail = `cadena cortada en borde de tile sin datos (${nextDist.toFixed(0)} m)`;
        } else if (sawWalkClassMismatch) {
          stopReason = 'clase';
          stopDetail = `terminó en vía peatonal (${nextDist.toFixed(0)} m)`;
        } else {
          stopReason = 'sin_conexion';
          stopDetail = `calle sin salida (${nextDist.toFixed(0)} m)`;
        }
        if (nextDist >= 60.0) {
          anchorKeys.add(snapCoordKey(ox, oz, 0.5));
        }
        continue;
      }

      // Traverse straight through junctions: prefer same osmId, then closest heading
      conts.sort((a, b) => {
        if (a.isSameOsm !== b.isSameOsm) return a.isSameOsm ? -1 : 1;
        if (b.dot !== a.dot) return b.dot - a.dot;
        return a.seg.osmId - b.seg.osmId;
      });

      const fieldY = sampleFieldY(ox, oz, s.roadClass) + ROAD_SURFACE_LIFT_M;
      const terrY = sampleTerrainY(ox, oz);
      const isLevel = Math.abs(fieldY - terrY) < BRIDGE_LEVEL_TOL_M;

      let pushed = false;
      let sawLoop = false;
      for (let c = 0; c < conts.length; c++) {
        const cont = conts[c];
        // Allow following curved ramp legs through a junction (dot >= 0.15)
        if (cont.dot < 0.15 && !cont.isSameOsm) continue;
        if (seenSeg.has(cont.seg)) {
          sawLoop = true;
          continue;
        }
        seenSeg.add(cont.seg);
        traceQueue.push({
          seg: cont.seg,
          enterAtStart: cont.atStart,
          distSoFar: nextDist,
          prevDirX: fwdX,
          prevDirZ: fwdZ,
        });
        pushed = true;
        // Follow the single best heading match through junctions to avoid flooding the city grid
        break;
      }
      if (!pushed) {
        if (sawLoop) {
          stopReason = 'bucle';
          stopDetail = `bucle vial tras ${nextDist.toFixed(0)} m`;
        } else {
          stopReason = 'cruce';
          stopDetail = `giro cerrado en cruce tras ${nextDist.toFixed(0)} m (mejor cos=${conts[0].dot.toFixed(2)})`;
        }
        if (nextDist >= 60.0) {
          anchorKeys.add(snapCoordKey(ox, oz, 0.5));
        }
      } else if (isLevel && nextDist >= maxChainM * 0.85) {
        stopReason = 'a_nivel';
        stopDetail = `alcanzó tramo a nivel (${nextDist.toFixed(0)} m)`;
      }
    }

    chainSides.push({
      side: sideIdx,
      startX: quantizeDm(ex),
      startZ: quantizeDm(ez),
      lengthM: Number(maxLenReached.toFixed(1)),
      segmentsCrossed,
      junctionsCrossed,
      stopReason,
      stopDetail,
    });
  };

  for (let k = 0; k < compSegs.length; k++) {
    checkAbutment(compSegs[k], true);
    checkAbutment(compSegs[k], false);
  }

  const accessSegs = Array.from(accessSegSet).sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));
  return { accessSegs, anchorKeys, junctionKeys, abutmentOsmIds, abutmentPoints, chainSides };
}

function buildBridgeGroups(
  bridgeRoads: WorldRoadSeg[],
  endpointGrid: EndpointSpatialGrid,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number,
  coverage?: LoadedTileCoverage,
  experimental = true
): RawBridgeGroup[] {
  const n = bridgeRoads.length;
  if (n === 0) return [];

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
          if (nb.osmId !== cur.osmId && nb.layer !== cur.layer) continue;
          visited[nbIdx] = 1;
          queue.push(nb);
        }
      }
    }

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

    const traced = traceAccessChainsForComponent(
      compSegs,
      endpointGrid,
      sampleFieldY,
      sampleTerrainY,
      BRIDGE_APPROACH_MAX_CHAIN_M,
      coverage,
      experimental
    );

    groups.push({
      groupKey,
      bridgeSegs: compSegs,
      osmIds,
      layer: minLayer,
      minLayer,
      maxLayer,
      accessSegs: traced.accessSegs,
      anchorKeys: traced.anchorKeys,
      junctionKeys: traced.junctionKeys,
      abutmentOsmIds: traced.abutmentOsmIds,
      abutmentPoints: traced.abutmentPoints,
      chainSides: traced.chainSides,
      totalBridgeLen,
    });
  }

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
  obstacleOsmId: number;
  obstacleRoadClass: number;
  obstacleX: number;
  obstacleZ: number;
  /** Current solved Y (Float64). */
  y: number;
  /** Initial lower envelope Y (from obstacle propagation). */
  envY: number;
  /** Upper envelope Y propagated from hard anchors at maxSlope (hard ramp cap!). */
  capY: number;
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
    const threshSq = thresh * thresh;
    const minPx = px - thresh;
    const maxPx = px + thresh;
    const minPz = pz - thresh;
    const maxPz = pz + thresh;
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    for (let k = 0; k < xs.length - 1; k++) {
      const ax = xs[k];
      const bx = xs[k + 1];
      if ((ax < minPx && bx < minPx) || (ax > maxPx && bx > maxPx)) continue;
      const az = zs[k];
      const bz = zs[k + 1];
      if ((az < minPz && bz < minPz) || (az > maxPz && bz > maxPz)) continue;
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-10 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (ax + vx * t);
      const dz = pz - (az + vz * t);
      if (dx * dx + dz * dz <= threshSq) {
        const y = ys[k] * (1 - t) + ys[k + 1] * t;
        if (bestY === null || y > bestY) bestY = y;
      }
    }
  }
  return bestY;
}

const PARALLEL_LOWER_BRIDGE_SIN_MIN = Math.sin((20 * Math.PI) / 180);

/**
 * Evaluates the surface Y of a lower-layer bridge deck at probe (px, pz), skipping
 * parallel side-by-side companion bridges (e.g. an adjacent pedestrian footbridge
 * mapped as a separate OSM way next to a vehicular river bridge) unless the lower
 * bridge actually runs directly underneath the upper bridge centerline (double-decker).
 */
function evalLowerBridgeSurfaceAtPoint(
  px: number,
  pz: number,
  edges: ReadonlyArray<SolvedGroupEdge>,
  pad: number,
  bridgeCenterX: number,
  bridgeCenterZ: number,
  bridgeSegDirX: number,
  bridgeSegDirZ: number,
  selfHalfW: number,
  distToNearestAbutment: number,
  abutmentOsmIds: ReadonlySet<number>,
  abutX?: number,
  abutZ?: number,
  abutOutX?: number,
  abutOutZ?: number
): number | null {
  let bestY: number | null = null;
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const thresh = e.halfW + pad;
    const threshSq = thresh * thresh;
    const minPx = px - thresh;
    const maxPx = px + thresh;
    const minPz = pz - thresh;
    const maxPz = pz + thresh;
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    const isAbutOsm = abutmentOsmIds.has(e.osmId);
    for (let k = 0; k < xs.length - 1; k++) {
      const ax = xs[k];
      const bx = xs[k + 1];
      if ((ax < minPx && bx < minPx) || (ax > maxPx && bx > maxPx)) continue;
      const az = zs[k];
      const bz = zs[k + 1];
      if ((az < minPz && bz < minPz) || (az > maxPz && bz > maxPz)) continue;
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz;
      if (l2 < 0.0025) continue;
      const invLen = 1 / Math.sqrt(l2);
      const rdx = vx * invLen;
      const rdz = vz * invLen;
      const crossMag = Math.abs(bridgeSegDirX * rdz - bridgeSegDirZ * rdx);
      if (crossMag < PARALLEL_LOWER_BRIDGE_SIN_MIN) {
        // Parallel bridge beside us: only treat as an underpass if stacked under our centerline.
        if (distToNearestAbutment <= 2.5) continue;
        let ct = ((bridgeCenterX - ax) * vx + (bridgeCenterZ - az) * vz) / l2;
        if (ct < 0) ct = 0;
        else if (ct > 1) ct = 1;
        const cdx = bridgeCenterX - (ax + vx * ct);
        const cdz = bridgeCenterZ - (az + vz * ct);
        const cThr = e.halfW + 0.05;
        if (cdx * cdx + cdz * cdz > cThr * cThr) continue;
      } else if (
        !isRealRoadCrossingUnderBridge(
          bridgeSegDirX,
          bridgeSegDirZ,
          bridgeCenterX,
          bridgeCenterZ,
          selfHalfW,
          ax,
          az,
          bx,
          bz,
          e.halfW,
          distToNearestAbutment,
          isAbutOsm,
          px,
          pz,
          abutX,
          abutZ,
          abutOutX,
          abutOutZ
        )
      ) {
        continue;
      }
      let t = ((px - ax) * vx + (pz - az) * vz) / l2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (ax + vx * t);
      const dz = pz - (az + vz * t);
      if (dx * dx + dz * dz <= threshSq) {
        const y = ys[k] * (1 - t) + ys[k + 1] * t;
        if (bestY === null || y > bestY) bestY = y;
      }
    }
  }
  return bestY;
}

interface ObstacleClearanceResult {
  minY: number;
  hasObstacle: boolean;
  kind: string | null;
  baseObstacleY: number;
  reqClr: number;
  obstacleOsmId: number;
  obstacleRoadClass: number;
  obstacleX: number;
  obstacleZ: number;
}

const _depSampleScratch = { y: 0, groundY: 0 };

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
  accessRoadHeightLookup?: Map<number, Array<{ groupKey: string; edge: SolvedGroupEdge }>>,
  roadDepressMap?: ReadonlyMap<number, number>,
  experimental = true,
  bridgeCenterX = px,
  bridgeCenterZ = pz,
  bridgeSegDirX = 1,
  bridgeSegDirZ = 0,
  desnivelSkipLowerOsmIds?: ReadonlySet<number>,
  desnivelDepressedLookup?: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>,
  desnivelRoundaboutElevations?: ReadonlyArray<RoundaboutRingElevation>,
  desnivelSkipLowerCrossings?: ReadonlyArray<{ osmId: number; wx: number; wz: number; radiusM: number }>,
  out?: ObstacleClearanceResult,
  skipGridQuery = false,
  abutX?: number,
  abutZ?: number,
  abutOutX?: number,
  abutOutZ?: number
): ObstacleClearanceResult {
  let minY = -Infinity;
  let hasObstacle = false;
  let kind: string | null = null;
  let baseObstacleY = 0;
  let reqClr = 0;
  let obstacleOsmId = -1;
  let obstacleRoadClass = -1;
  let obstacleX = px;
  let obstacleZ = pz;

  const update = (
    req: number,
    baseY: number,
    clr: number,
    k: string,
    osmId = -1,
    roadClass = -1,
    ox = px,
    oz = pz
  ) => {
    hasObstacle = true;
    if (req > minY) {
      minY = req;
      baseObstacleY = baseY;
      reqClr = clr;
      kind = k;
      obstacleOsmId = osmId;
      obstacleRoadClass = roadClass;
      obstacleX = ox;
      obstacleZ = oz;
    }
  };

  // 1. Ground vehicular roads (+5.5 m)
  if (!skipGridQuery) roadGrid.query(px, pz, selfHalfW + 12, roadScratch);
  for (let i = 0; i < roadScratch.length; i++) {
    const o = roadScratch[i];
    if (o.isBridge || o.isTunnel || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    if (selfOsmIds.has(o.osmId)) continue;
    // Skip lower roads that decisionDesnivel decided to sink beneath this at-grade upper span
    // (legacy/pedestrian fallback only; experimental vehicular a_nivel uses per-crossing checks below)
    if (desnivelSkipLowerOsmIds && desnivelSkipLowerOsmIds.has(o.osmId)) continue;
    const pad = o.halfW + 0.65;
    const qMinX = (px < bridgeCenterX ? px : bridgeCenterX) - pad;
    const qMaxX = (px > bridgeCenterX ? px : bridgeCenterX) + pad;
    const qMinZ = (pz < bridgeCenterZ ? pz : bridgeCenterZ) - pad;
    const qMaxZ = (pz > bridgeCenterZ ? pz : bridgeCenterZ) + pad;
    if (o.maxX < qMinX || o.minX > qMaxX || o.maxZ < qMinZ || o.minZ > qMaxZ) continue;
    const isAbutOsm = abutmentOsmIds.has(o.osmId);
    // Only skip a directly-connected abutment approach right inside the abutment zone
    if (isAbutOsm && distToNearestAbutment <= Math.max(o.halfW + selfHalfW + 1.5, 5.0)) {
      continue;
    }
    if (experimental && isAbutOsm && distToNearestAbutment <= Math.max(o.halfW + selfHalfW + 3.0, 9.0)) {
      continue;
    }
    const padSq = pad * pad;
    const oxs = o.xs;
    const ozs = o.zs;
    for (let k = 0; k < oxs.length - 1; k++) {
      const ax = oxs[k];
      const bx = oxs[k + 1];
      if ((ax < qMinX && bx < qMinX) || (ax > qMaxX && bx > qMaxX)) continue;
      const az = ozs[k];
      const bz = ozs[k + 1];
      if ((az < qMinZ && bz < qMinZ) || (az > qMaxZ && bz > qMaxZ)) continue;
      if (
        experimental &&
        !isRealRoadCrossingUnderBridge(
          bridgeSegDirX,
          bridgeSegDirZ,
          bridgeCenterX,
          bridgeCenterZ,
          selfHalfW,
          ax,
          az,
          bx,
          bz,
          o.halfW,
          distToNearestAbutment,
          isAbutOsm,
          px,
          pz,
          abutX,
          abutZ,
          abutOutX,
          abutOutZ
        )
      ) {
        continue;
      }
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-10 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const qx = ax + vx * t;
      const qz = az + vz * t;
      const ddx = px - qx;
      const ddz = pz - qz;
      if (ddx * ddx + ddz * ddz <= padSq) {
        const depEdges = desnivelDepressedLookup?.get(o.osmId);
        // Experimental: only skip this obstacle at (qx, qz) if it sits inside a resolved
        // `deprimido`/`tunel_o_capa_neg` crossing AND its solved edge actually depressed here.
        if (experimental && desnivelSkipLowerCrossings && desnivelSkipLowerCrossings.length > 0) {
          let skipHere = false;
          for (let sci = 0; sci < desnivelSkipLowerCrossings.length; sci++) {
            const sc = desnivelSkipLowerCrossings[sci];
            if (sc.osmId !== o.osmId) continue;
            if (Math.hypot(qx - sc.wx, qz - sc.wz) <= sc.radiusM) {
              if (depEdges && depEdges.length > 0) {
                if (
                  projectOntoSolvedEdgeSampleInto(qx, qz, depEdges, Math.max(o.halfW + 2.5, 4.5), _depSampleScratch) &&
                  _depSampleScratch.y < _depSampleScratch.groundY - 0.5
                ) {
                  skipHere = true;
                  break;
                }
              }
            }
          }
          if (skipHere) continue;
        }
        let ry = sampleFieldY(qx, qz, o.roadClass) + ROAD_SURFACE_LIFT_M;
        if (accessRoadHeightLookup) {
          const solved = accessRoadHeightLookup.get(o.osmId);
          if (solved) {
            const sy = evalEdgeSurfaceAtPoint(qx, qz, solved, 0.5, selfGroupKey);
            if (sy !== null && sy > ry) ry = sy;
          }
        }
        if (depEdges && depEdges.length > 0) {
          if (projectOntoSolvedEdgeSampleInto(qx, qz, depEdges, 2.5, _depSampleScratch) && _depSampleScratch.y < ry) {
            ry = _depSampleScratch.y;
          }
        }
        if (experimental && desnivelRoundaboutElevations && desnivelRoundaboutElevations.length > 0) {
          const rbHit = findRoundaboutRingAtPoint(desnivelRoundaboutElevations, qx, qz, o.osmId, 4.5);
          if (rbHit) {
            ry = evalRoundaboutRingTerrainY(rbHit, qx, qz) + ROAD_SURFACE_LIFT_M;
          }
        }
        const dep = roadDepressMap?.get(o.osmId) ?? 0;
        if (dep > 0) ry -= dep;
        // Target driving surface = roadY + 5.5 m gálibo + 1.2 m beam thickness + 0.15 m margin
        // so the beam soffit (underside) always clears the road below by >= 5.5 m.
        update(
          ry + BRIDGE_ROAD_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
          ry,
          BRIDGE_ROAD_CLEARANCE_M,
          'calzada',
          o.osmId,
          o.roadClass,
          qx,
          qz
        );
      }
    }
  }

  // 2. Rail lines (+6.0 m under soffit)
  if (!skipGridQuery) railGrid.query(px, pz, selfHalfW + 4, railScratch);
  for (let i = 0; i < railScratch.length; i++) {
    const r = railScratch[i];
    if (r.isTunnel) continue;
    if (px < r.minX - 2.2 || px > r.maxX + 2.2 || pz < r.minZ - 2.2 || pz > r.maxZ + 2.2) continue;
    const rvx = r.bx - r.ax;
    const rvz = r.bz - r.az;
    const rl2 = rvx * rvx + rvz * rvz;
    let rt = rl2 > 1e-10 ? ((px - r.ax) * rvx + (pz - r.az) * rvz) / rl2 : 0;
    if (rt < 0) rt = 0;
    else if (rt > 1) rt = 1;
    const rdx = px - (r.ax + rvx * rt);
    const rdz = pz - (r.az + rvz * rt);
    if (rdx * rdx + rdz * rdz <= 4.84) {
      update(
        r.baseY + BRIDGE_RAIL_CLEARANCE_M + BRIDGE_DECK_THICKNESS_M + 0.15,
        r.baseY,
        BRIDGE_RAIL_CLEARANCE_M,
        'via_ferrea'
      );
    }
  }

  // 3. ALL rendered water bodies (+1.5 m under soffit)
  if (!skipGridQuery) waterGrid.query(px, pz, selfHalfW + 6, waterScratch);
  for (let i = 0; i < waterScratch.length; i++) {
    const w = waterScratch[i];
    if (px < w.minX - 6 || px > w.maxX + 6 || pz < w.minZ - 6 || pz > w.maxZ + 6) continue;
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
      const wPad = w.halfW + 0.55;
      const wPadSq = wPad * wPad;
      const wMinX = px - wPad;
      const wMaxX = px + wPad;
      const wMinZ = pz - wPad;
      const wMaxZ = pz + wPad;
      const hasProfile = Boolean(w.profile);
      let sAcc = 0;
      for (let k = 0; k < np - 1; k++) {
        const ax = pts[k * 2] * 0.1 + w.ox;
        const az = pts[k * 2 + 1] * 0.1 + w.oz;
        const bx = pts[(k + 1) * 2] * 0.1 + w.ox;
        const bz = pts[(k + 1) * 2 + 1] * 0.1 + w.oz;
        const vx = bx - ax;
        const vz = bz - az;
        if ((ax < wMinX && bx < wMinX) || (ax > wMaxX && bx > wMaxX) ||
            (az < wMinZ && bz < wMinZ) || (az > wMaxZ && bz > wMaxZ)) {
          if (hasProfile) sAcc += Math.hypot(vx, vz);
          continue;
        }
        const l2 = vx * vx + vz * vz;
        let t = l2 > 1e-10 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const ddx = px - (ax + vx * t);
        const ddz = pz - (az + vz * t);
        const segLen = hasProfile ? Math.sqrt(l2) : 0;
        if (ddx * ddx + ddz * ddz <= wPadSq) {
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
    const lowerY = evalLowerBridgeSurfaceAtPoint(
      px,
      pz,
      lg.bridgeEdges,
      0.35,
      bridgeCenterX,
      bridgeCenterZ,
      bridgeSegDirX,
      bridgeSegDirZ,
      selfHalfW,
      distToNearestAbutment,
      abutmentOsmIds,
      abutX,
      abutZ,
      abutOutX,
      abutOutZ
    );
    if (lowerY !== null) {
      update(
        lowerY + layerClearanceM + BRIDGE_DECK_THICKNESS_M + 0.15,
        lowerY,
        layerClearanceM,
        `puente_capa_${lg.info.layer}`
      );
    }
  }

  if (out) {
    out.minY = minY;
    out.hasObstacle = hasObstacle;
    out.kind = kind;
    out.baseObstacleY = baseObstacleY;
    out.reqClr = reqClr;
    out.obstacleOsmId = obstacleOsmId;
    out.obstacleRoadClass = obstacleRoadClass;
    out.obstacleX = obstacleX;
    out.obstacleZ = obstacleZ;
    return out;
  }
  return { minY, hasObstacle, kind, baseObstacleY, reqClr, obstacleOsmId, obstacleRoadClass, obstacleX, obstacleZ };
}

/**
 * Deterministic iterative penalty solver for a single bridge group's 1D node network.
 * Enforces a HARD slope cap (maxSlope, or natural at-grade slope if steeper) on EVERY edge —
 * if an obstacle cannot be reached within maxSlope from hard anchors, the deck is capped at
 * `capY` (no vertical jumps ever!) and the group is marked infeasible with achieved clearance.
 */
function solveGroupNetworkHeights(
  nodes: GroupGraphNode[],
  edgeRefs: SampledEdgeRef[],
  maxSlope: number,
  fixedIters: number,
  experimental = true
): { feasible: boolean; worstViolationM: number; worstCause: string; clearanceShortfallNodes: number[] } {
  const n = nodes.length;
  if (n === 0) return { feasible: true, worstViolationM: 0, worstCause: '', clearanceShortfallNodes: [] };

  const maxPasses = Math.min(Math.max(n * 2, 64), 480);

  // 1. Upper envelope capY propagated outward from hard anchors at max(maxSlope, natSlope).
  //    Non-anchor nodes can NEVER exceed capY[i], guaranteeing no vertical jumps or ramps > 12%.
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    nd.capY = nd.isAnchor ? nd.anchorY : Infinity;
  }
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    const fwd = (pass & 1) === 0;
    const start = fwd ? 0 : n - 1;
    const end = fwd ? n : -1;
    const step = fwd ? 1 : -1;
    for (let i = start; i !== end; i += step) {
      const u = nodes[i];
      if (!Number.isFinite(u.capY)) continue;
      for (let e = 0; e < u.neighbors.length; e++) {
        const nb = u.neighbors[e];
        const v = nodes[nb.to];
        if (v.isAnchor) continue;
        const isElevated = u.isBridge || v.isBridge || u.reqMinY > u.groundY + 0.1 || v.reqMinY > v.groundY + 0.1;
        const slope = isElevated ? maxSlope : Math.max(maxSlope, nb.natSlope);
        const cand = u.capY + slope * nb.ds;
        if (cand < v.capY - 1e-6) {
          v.capY = cand;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // 2. Lower envelope envY propagated outward from obstacle nodes, clamped to capY.
  const enforceSlopeLowerEnvelope = (
    readY: (nd: GroupGraphNode) => number,
    writeY: (nd: GroupGraphNode, val: number) => void,
    limitPasses: number,
    respectCap: boolean
  ): void => {
    for (let pass = 0; pass < limitPasses; pass++) {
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
          const isElevated = u.isBridge || v.isBridge || uy > u.groundY + 0.25;
          const slope = isElevated ? maxSlope : Math.max(maxSlope, nb.natSlope);
          let cand = uy - slope * nb.ds;
          if (respectCap && cand > v.capY) cand = v.capY;
          if (cand > readY(v) + 1e-6) {
            writeY(v, cand);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };

  // Experimental mode: track the bridge-obstacle ramp envelope SEPARATELY from natural terrain
  // so a steep mountain street (> maxSlope) never triggers a runaway viaduct downhill from an
  // unlifted hill node. A ramp propagates outward from obstacle nodes at maxSlope ONLY while it
  // stays above groundY, and stops the moment it meets natural ground.
  const obsEnvY = experimental ? new Float64Array(n) : null;
  if (obsEnvY) {
    obsEnvY.fill(-Infinity);
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (!nd.isAnchor && nd.hasObstacle && nd.reqMinY > nd.groundY) {
        obsEnvY[i] = Math.min(nd.reqMinY, nd.capY);
      }
    }
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      const fwd = (pass & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        const uy = obsEnvY[i];
        if (uy <= -1e8) continue;
        const u = nodes[i];
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const v = nodes[nb.to];
          if (v.isAnchor) continue;
          let cand = uy - maxSlope * nb.ds;
          if (cand <= v.groundY) continue;
          if (cand > v.capY) cand = v.capY;
          if (cand > obsEnvY[nb.to] + 1e-6) {
            obsEnvY[nb.to] = cand;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.isAnchor) {
        nd.envY = nd.anchorY;
      } else {
        const target = Math.max(nd.groundY, obsEnvY[i]);
        nd.envY = Math.min(target, nd.capY);
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.isAnchor) {
        nd.envY = nd.anchorY;
      } else {
        const target = Math.max(nd.groundY, nd.reqMinY);
        nd.envY = Math.min(target, nd.capY);
      }
    }
    enforceSlopeLowerEnvelope(
      (nd) => nd.envY,
      (nd, v) => { nd.envY = v; },
      maxPasses,
      true
    );
  }

  for (let i = 0; i < n; i++) {
    nodes[i].y = nodes[i].envY;
  }

  // 3. Build deterministic triples (a -> b -> c) along every edge for smoothing & 4%/5m curvature limiter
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

  // Precompute flat CSR edge arrays for experimental mode (where `isElevated` / `maxDiff` are constant across passes)
  let flatOffsets: Int32Array | null = null;
  let flatTo: Int32Array | null = null;
  let flatMaxDiff: Float64Array | null = null;
  let flatYArr: Float64Array | null = null;
  let flatCapArr: Float64Array | null = null;
  let flatAncArr: Uint8Array | null = null;
  if (obsEnvY) {
    flatOffsets = new Int32Array(n + 1);
    flatYArr = new Float64Array(n);
    flatCapArr = new Float64Array(n);
    flatAncArr = new Uint8Array(n);
    let totalEdges = 0;
    for (let i = 0; i < n; i++) {
      flatOffsets[i] = totalEdges;
      const nd = nodes[i];
      totalEdges += nd.neighbors.length;
      flatCapArr[i] = nd.capY;
      flatAncArr[i] = nd.isAnchor ? 1 : 0;
    }
    flatOffsets[n] = totalEdges;
    flatTo = new Int32Array(totalEdges);
    flatMaxDiff = new Float64Array(totalEdges);
    for (let i = 0; i < n; i++) {
      const u = nodes[i];
      const uBaseElev = u.isBridge || obsEnvY[i] > u.groundY + 0.25;
      const nbs = u.neighbors;
      let off = flatOffsets[i];
      for (let e = 0; e < nbs.length; e++, off++) {
        const nb = nbs[e];
        const j = nb.to;
        const v = nodes[j];
        const isElevated = uBaseElev || v.isBridge || obsEnvY[j] > v.groundY + 0.25;
        const slope = isElevated ? maxSlope : Math.max(maxSlope, nb.natSlope);
        flatTo[off] = j;
        flatMaxDiff[off] = slope * nb.ds;
      }
    }
  }

  // Helper to clamp any edge exceeding max(maxSlope, natSlope) strictly within [envY, capY]
  const clampEdgeSlopesHard = (passes: number) => {
    if (flatOffsets && flatTo && flatMaxDiff && flatYArr && flatCapArr && flatAncArr) {
      const yArr = flatYArr;
      const capArr = flatCapArr;
      const ancArr = flatAncArr;
      for (let i = 0; i < n; i++) {
        yArr[i] = nodes[i].y;
      }
      for (let pass = 0; pass < passes; pass++) {
        let changed = false;
        const fwd = (pass & 1) === 0;
        const start = fwd ? 0 : n - 1;
        const end = fwd ? n : -1;
        const step = fwd ? 1 : -1;
        for (let i = start; i !== end; i += step) {
          const eStart = flatOffsets[i];
          const eEnd = flatOffsets[i + 1];
          for (let off = eStart; off < eEnd; off++) {
            const j = flatTo[off];
            const maxDiff = flatMaxDiff[off];
            const uy = yArr[i];
            const vy = yArr[j];
            const dy = vy - uy;
            if (dy > maxDiff + 1e-5) {
              if (!ancArr[j]) {
                yArr[j] = uy + maxDiff;
                changed = true;
              } else if (!ancArr[i]) {
                const c = vy - maxDiff;
                yArr[i] = c < capArr[i] ? c : capArr[i];
                changed = true;
              }
            } else if (-dy > maxDiff + 1e-5) {
              if (!ancArr[i]) {
                yArr[i] = vy + maxDiff;
                changed = true;
              } else if (!ancArr[j]) {
                const c = uy - maxDiff;
                yArr[j] = c < capArr[j] ? c : capArr[j];
                changed = true;
              }
            }
          }
        }
        if (!changed) break;
      }
      for (let i = 0; i < n; i++) {
        nodes[i].y = yArr[i];
      }
      return;
    }
    for (let pass = 0; pass < passes; pass++) {
      let changed = false;
      const fwd = (pass & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        const u = nodes[i];
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const v = nodes[nb.to];
          const isElevated = u.isBridge || v.isBridge || u.y > u.groundY + 0.25 || v.y > v.groundY + 0.25;
          const slope = isElevated ? maxSlope : Math.max(maxSlope, nb.natSlope);
          const maxDiff = slope * nb.ds;
          const dy = v.y - u.y;
          if (dy > maxDiff + 1e-5) {
            if (!v.isAnchor) {
              v.y = u.y + maxDiff;
              changed = true;
            } else if (!u.isAnchor) {
              u.y = Math.min(u.capY, v.y - maxDiff);
              changed = true;
            }
          } else if (-dy > maxDiff + 1e-5) {
            if (!u.isAnchor) {
              u.y = v.y + maxDiff;
              changed = true;
            } else if (!v.isAnchor) {
              v.y = Math.min(v.capY, u.y - maxDiff);
              changed = true;
            }
          }
        }
      }
      if (!changed) break;
    }
  };

  // 4. Fixed-iteration symmetric smoothing + curvature limiting (<= 4% per 5 m) inside [envY, capY]
  const lambdaSmooth = 2.0;
  for (let iter = 0; iter < fixedIters; iter++) {
    const fwd = (iter & 1) === 0;
    const start = fwd ? 0 : triples.length - 1;
    const end = fwd ? triples.length : -1;
    const step = fwd ? 1 : -1;

    for (let ti = start; ti !== end; ti += step) {
      const tr = triples[ti];
      const b = nodes[tr.b];
      if (b.isAnchor) continue;
      const ya = nodes[tr.a].y;
      const yc = nodes[tr.c].y;
      const wSum = tr.ds1 + tr.ds2;
      const linY = (ya * tr.ds2 + yc * tr.ds1) / wSum;
      const isOnRamp = b.envY > b.groundY + 0.05;
      const dataW = b.isBridge || b.hasObstacle || isOnRamp ? 0.0 : 0.10;
      const smoothW = lambdaSmooth;
      let targetY = (dataW * b.groundY + smoothW * linY) / (dataW + smoothW);
      if (targetY < b.envY) targetY = b.envY;
      if (targetY > b.capY) targetY = b.capY;
      b.y = b.y + 0.6 * (targetY - b.y);
    }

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
        if (!b.isAnchor) {
          b.y = Math.min(b.capY, Math.max(b.envY, b.y + corrB * 0.55));
        }
      } else {
        const nextB = b.y + corrB * 0.5;
        if (!b.isAnchor && nextB >= b.envY && nextB <= b.capY) {
          b.y = nextB;
        } else {
          if (!a.isAnchor) a.y = Math.min(a.capY, Math.max(a.envY, a.y - corrB * 0.25));
          if (!c.isAnchor) c.y = Math.min(c.capY, Math.max(c.envY, c.y + corrB * 0.25));
        }
      }
    }

    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (nd.isAnchor) nd.y = nd.anchorY;
      else {
        if (nd.y < nd.envY) nd.y = nd.envY;
        if (nd.y > nd.capY) nd.y = nd.capY;
      }
    }
    clampEdgeSlopesHard(4);
  }
  // Ensure hard slope cap holds strictly after the final curvature polish pass
  clampEdgeSlopesHard(Math.min(Math.max(n, 32), 200));

  // Final hard slope clamp (NEVER violates maxSlope; anchors stay exact!)
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (nd.isAnchor) nd.y = nd.anchorY;
    else {
      if (nd.y < nd.envY) nd.y = nd.envY;
      if (nd.y > nd.capY) nd.y = nd.capY;
    }
  }
  clampEdgeSlopesHard(Math.min(Math.max(n, 32), 200));

  // Final gentle curvature polish that keeps every edge <= maxSlope and within [envY, capY]
  for (let pass = 0; pass < 8; pass++) {
    for (let ti = 0; ti < triples.length; ti++) {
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
      if (!b.isAnchor) {
        const cand = Math.min(b.capY, Math.max(b.envY, b.y + corrB * 0.5));
        b.y = cand;
      }
    }
    clampEdgeSlopesHard(4);
  }

  // 5. Re-evaluate post-solve feasibility (clearance shortfall under hard slope cap)
  let postWorst = 0;
  let postCause = '';
  const clearanceShortfallNodes: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = nodes[i];
    if (u.hasObstacle) {
      const physMinY = u.reqBaseY + u.reqClr + BRIDGE_DECK_THICKNESS_M;
      const ex = physMinY - u.y;
      if (ex > 0.05) {
        clearanceShortfallNodes.push(i);
        if (ex > postWorst) {
          postWorst = ex;
          postCause = `rampa máx. ${Math.round(maxSlope * 100)}% no alcanza gálibo sobre ${u.obstacleKind ?? 'obstáculo'} (-${ex.toFixed(2)} m)`;
        }
      }
    }
    for (let e = 0; e < u.neighbors.length; e++) {
      const nb = u.neighbors[e];
      const v = nodes[nb.to];
      const isElevated = obsEnvY
        ? u.isBridge || v.isBridge || obsEnvY[i] > u.groundY + 0.25 || obsEnvY[nb.to] > v.groundY + 0.25
        : u.isBridge || v.isBridge || u.y > u.groundY + 0.25 || v.y > v.groundY + 0.25;
      const maxDiff = (isElevated ? maxSlope : Math.max(maxSlope, nb.natSlope)) * nb.ds;
      const ex = Math.abs(u.y - v.y) - maxDiff;
      if (ex > 0.05 && ex > postWorst) {
        postWorst = ex;
        postCause = `pendiente excede ${Math.round(maxSlope * 100)}% por acceso corto`;
      }
    }
  }

  return {
    feasible: postWorst <= 0.05,
    worstViolationM: postWorst,
    worstCause: postCause,
    clearanceShortfallNodes,
  };
}

function buildGroupNodesAndEdges(
  raw: RawBridgeGroup,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number
): { nodes: GroupGraphNode[]; edgeRefs: SampledEdgeRef[] } {
  const allSegs: WorldRoadSeg[] = [...raw.bridgeSegs, ...raw.accessSegs];
  allSegs.sort((a, b) => (a.isBridge === b.isBridge ? 0 : a.isBridge ? -1 : 1) || a.osmId - b.osmId || a.id.localeCompare(b.id));

  const nodes: GroupGraphNode[] = [];
  const nodeMap = new Map<string, number>();
  const getOrCreateNode = (
    wx: number,
    wz: number,
    isBridge: boolean,
    roadClass: number
  ): number => {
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
    // IMPORTANT: Do NOT hard-pin intermediate junctions to ground level (that starved ramps at 25 m).
    // Only pin true far-end anchors (250 m / 400 m / far dead-end).
    const isAnch = !isBridge && raw.anchorKeys.has(snapCoordKey(wx, wz, 0.5));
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
      obstacleOsmId: -1,
      obstacleRoadClass: -1,
      obstacleX: wx,
      obstacleZ: wz,
      y: groundY,
      envY: groundY,
      capY: Infinity,
      neighbors: [],
      distFromAbutment: isBridge ? 0 : Infinity,
    });
    nodeMap.set(key, idx);
    return idx;
  };

  const edgeRefs: SampledEdgeRef[] = [];
  for (let si = 0; si < allSegs.length; si++) {
    const seg = allSegs[si];
    const chain = buildSampledChain(seg, BRIDGE_SAMPLE_SPACING_M);
    const idxs: number[] = [];
    const ds: number[] = [];
    for (let k = 0; k < chain.xs.length; k++) {
      const ni = getOrCreateNode(chain.xs[k], chain.zs[k], seg.isBridge, seg.roadClass);
      if (idxs.length === 0 || idxs[idxs.length - 1] !== ni) {
        idxs.push(ni);
        ds.push(chain.dists[k]);
      }
    }
    if (idxs.length < 2) continue;
    edgeRefs.push({ seg, nodeIndices: idxs, dists: ds });

    for (let k = 0; k < idxs.length - 1; k++) {
      const a = nodes[idxs[k]];
      const b = nodes[idxs[k + 1]];
      const segDs = Math.max(0.05, ds[k + 1] - ds[k]);
      // Bridge edges are never "at grade" (ravines/cliffs underneath must never allow >12% deck slopes).
      // For access edges, ignore noisy sub-meter snaps when measuring natural grade.
      const natSlope = seg.isBridge || segDs < 1.0 ? 0 : Math.min(0.22, Math.abs(b.groundY - a.groundY) / segDs);
      a.neighbors.push({ to: b.idx, ds: segDs, natSlope, isBridgeEdge: seg.isBridge });
      b.neighbors.push({ to: a.idx, ds: segDs, natSlope, isBridgeEdge: seg.isBridge });
    }
  }

  // Distance from nearest bridge node (SPFA)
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

  return { nodes, edgeRefs };
}

function solveSingleBridgeGroup(
  raw: RawBridgeGroup,
  fingerprint: string,
  roadGrid: SpatialBoxGrid<WorldRoadSeg>,
  endpointGrid: EndpointSpatialGrid,
  railGrid: SpatialBoxGrid<WorldRailSeg>,
  waterGrid: SpatialBoxGrid<WorldWaterObstacle>,
  lowerGroups: ReadonlyArray<SolvedBridgeGroup>,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  sampleTerrainY: (wx: number, wz: number) => number,
  accessRoadHeightLookup?: Map<number, Array<{ groupKey: string; edge: SolvedGroupEdge }>>,
  coverage?: LoadedTileCoverage,
  experimental = true,
  desnivelOpts?: {
    role: 'a_nivel' | 'sube' | 'hunde';
    offsetM: number;
    skipLowerOsmIds: ReadonlySet<number>;
    skipLowerCrossings?: ReadonlyArray<{ osmId: number; wx: number; wz: number; radiusM: number }>;
    depressedLookup: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>;
    depressedEdges: SolvedGroupEdge[];
    roundaboutRing?: RoundaboutRingElevation;
    allRoundaboutElevations?: ReadonlyArray<RoundaboutRingElevation>;
    nodeDecisions?: ReadonlyArray<{
      osmIds: number[];
      role: 'a_nivel' | 'sube' | 'hunde';
      offsetM: number;
      bboxMinX: number;
      bboxMaxX: number;
      bboxMinZ: number;
      bboxMaxZ: number;
    }>;
    hasMixedRoles?: boolean;
  }
): SolvedBridgeGroup {
  const selfOsmIds = new Set<number>(raw.osmIds);
  let activeRaw = raw;
  let { nodes, edgeRefs } = buildGroupNodesAndEdges(activeRaw, sampleFieldY);

  const isNodeMarkedRole = (
    nodeIdx: number,
    curEdgeRefs: ReadonlyArray<SampledEdgeRef>,
    nd: GroupGraphNode,
    targetRole: 'a_nivel' | 'sube' | 'hunde'
  ): boolean => {
    if (!desnivelOpts) return false;
    if (!desnivelOpts.hasMixedRoles || !desnivelOpts.nodeDecisions || desnivelOpts.nodeDecisions.length === 0) {
      return desnivelOpts.role === targetRole;
    }
    const incidentOsmIds = new Set<number>();
    for (let ei = 0; ei < curEdgeRefs.length; ei++) {
      const er = curEdgeRefs[ei];
      if (!er.seg.isBridge) continue;
      for (let k = 0; k < er.nodeIndices.length; k++) {
        if (er.nodeIndices[k] === nodeIdx) {
          incidentOsmIds.add(er.seg.osmId);
          break;
        }
      }
    }
    let matchedTarget = false;
    let matchedAny = false;
    for (let di = 0; di < desnivelOpts.nodeDecisions.length; di++) {
      const d = desnivelOpts.nodeDecisions[di];
      if (
        nd.wx < d.bboxMinX - 2.0 || nd.wx > d.bboxMaxX + 2.0 ||
        nd.wz < d.bboxMinZ - 2.0 || nd.wz > d.bboxMaxZ + 2.0
      ) {
        continue;
      }
      if (incidentOsmIds.size > 0 && !d.osmIds.some((oid) => incidentOsmIds.has(oid))) continue;
      matchedAny = true;
      if (d.role === targetRole) matchedTarget = true;
    }
    return matchedAny ? matchedTarget : desnivelOpts.role === targetRole;
  };

  const collectDepressedCheckEdges = (curEdgeRefs: ReadonlyArray<SampledEdgeRef>): SolvedGroupEdge[] => {
    if (!desnivelOpts) return [];
    const out: SolvedGroupEdge[] = [];
    const seen = new Set<SolvedGroupEdge>();
    const addEdge = (e: SolvedGroupEdge) => {
      if (selfOsmIds.has(e.osmId) || seen.has(e)) return;
      seen.add(e);
      out.push(e);
    };
    for (let i = 0; i < desnivelOpts.depressedEdges.length; i++) {
      addEdge(desnivelOpts.depressedEdges[i]);
    }
    if (desnivelOpts.skipLowerCrossings && desnivelOpts.skipLowerCrossings.length > 0) {
      for (let i = 0; i < desnivelOpts.skipLowerCrossings.length; i++) {
        const list = desnivelOpts.depressedLookup.get(desnivelOpts.skipLowerCrossings[i].osmId);
        if (!list) continue;
        for (let ei = 0; ei < list.length; ei++) addEdge(list[ei]);
      }
    }
    if (desnivelOpts.depressedLookup.size > 0) {
      let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
      for (let ei = 0; ei < curEdgeRefs.length; ei++) {
        const er = curEdgeRefs[ei];
        if (!er.seg.isBridge) continue;
        const s = er.seg;
        if (s.minX < bMinX) bMinX = s.minX;
        if (s.maxX > bMaxX) bMaxX = s.maxX;
        if (s.minZ < bMinZ) bMinZ = s.minZ;
        if (s.maxZ > bMaxZ) bMaxZ = s.maxZ;
      }
      if (Number.isFinite(bMinX)) {
        const pad = 12.0;
        desnivelOpts.depressedLookup.forEach((list) => {
          for (let ei = 0; ei < list.length; ei++) {
            const e = list[ei];
            if (selfOsmIds.has(e.osmId) || seen.has(e)) continue;
            let eMinX = Infinity, eMaxX = -Infinity, eMinZ = Infinity, eMaxZ = -Infinity;
            for (let k = 0; k < e.xs.length; k++) {
              const x = e.xs[k];
              const z = e.zs[k];
              if (x < eMinX) eMinX = x;
              if (x > eMaxX) eMaxX = x;
              if (z < eMinZ) eMinZ = z;
              if (z > eMaxZ) eMaxZ = z;
            }
            if (
              eMaxX >= bMinX - pad && eMinX <= bMaxX + pad &&
              eMaxZ >= bMinZ - pad && eMinZ <= bMaxZ + pad
            ) {
              addEdge(e);
            }
          }
        });
      }
    }
    return out;
  };

  const applyANivelSurfaceAnchoring = (
    curNodes: GroupGraphNode[],
    curEdgeRefs: ReadonlyArray<SampledEdgeRef>
  ): void => {
    if (!experimental || !desnivelOpts) return;
    const hasAnyANivel =
      desnivelOpts.role === 'a_nivel' ||
      Boolean(desnivelOpts.hasMixedRoles && desnivelOpts.nodeDecisions?.some((d) => d.role === 'a_nivel'));
    if (!hasAnyANivel) return;

    if (desnivelOpts.roundaboutRing) {
      const rb = desnivelOpts.roundaboutRing;
      for (let i = 0; i < curNodes.length; i++) {
        const nd = curNodes[i];
        const applyHere =
          (nd.isBridge && isNodeMarkedRole(i, curEdgeRefs, nd, 'a_nivel')) ||
          isPointOnRoundaboutRing(nd.wx, nd.wz, rb, 4.5);
        if (applyHere) {
          const rbSurfaceY = evalRoundaboutRingTerrainY(rb, nd.wx, nd.wz) + ROAD_SURFACE_LIFT_M;
          nd.groundY = rbSurfaceY;
          nd.anchorY = rbSurfaceY;
          nd.y = rbSurfaceY;
          nd.envY = rbSurfaceY;
        }
      }
      return;
    }

    // General rule for non-roundabout `a_nivel` grade separations (straight, T, cross, irregular):
    // anchor abutment base heights OUTSIDE any depressed trench so the deck interpolates linearly
    // between street-level abutments instead of sagging into an excavated pit.
    const n = curNodes.length;
    if (n === 0 || curEdgeRefs.length === 0) return;
    const onBridge = new Uint8Array(n);
    const onAccess = new Uint8Array(n);
    const eligible = new Uint8Array(n);
    let eligibleCount = 0;
    for (let ei = 0; ei < curEdgeRefs.length; ei++) {
      const er = curEdgeRefs[ei];
      const flag = er.seg.isBridge ? onBridge : onAccess;
      for (let k = 0; k < er.nodeIndices.length; k++) {
        const ni = er.nodeIndices[k];
        flag[ni] = 1;
        if (er.seg.isBridge && !eligible[ni] && isNodeMarkedRole(ni, curEdgeRefs, curNodes[ni], 'a_nivel')) {
          eligible[ni] = 1;
          eligibleCount++;
        }
      }
    }
    if (eligibleCount === 0) return;

    const depCheckEdges = collectDepressedCheckEdges(curEdgeRefs);
    const trenchSegs: Array<{
      ax: number; az: number; bx: number; bz: number; pad: number;
    }> = [];
    for (let ei = 0; ei < depCheckEdges.length; ei++) {
      const e = depCheckEdges[ei];
      // Use a generous halo (halfW + 6 m, min 12 m) so bridge abutments sitting inside wide
      // excavated DSM pits still walk outward along access edges to true surface level.
      const pad = Math.max(e.halfW + 6.0, 12.0);
      for (let k = 0; k < e.xs.length - 1; k++) {
        const drop0 = e.groundYs[k] - e.ys[k];
        const drop1 = e.groundYs[k + 1] - e.ys[k + 1];
        if (Math.max(drop0, drop1) > 0.5) {
          trenchSegs.push({ ax: e.xs[k], az: e.zs[k], bx: e.xs[k + 1], bz: e.zs[k + 1], pad });
        }
      }
    }
    const isInsideTrench = (wx: number, wz: number): boolean => {
      for (let si = 0; si < trenchSegs.length; si++) {
        const s = trenchSegs[si];
        if (pointToSegDistXZ(wx, wz, s.ax, s.az, s.bx, s.bz).dist <= s.pad) return true;
      }
      return false;
    };

    const isAbut = new Uint8Array(n);
    const abutY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      abutY[i] = curNodes[i].groundY;
      if (!eligible[i]) continue;
      if (onAccess[i] || curNodes[i].neighbors.length <= 1) {
        isAbut[i] = 1;
      }
    }

    // If an abutment sits inside the depressed trench zone, walk outward along connected access
    // edges (<= 40 m) to find the nearest surface node outside the trench and adopt its groundY
    // only when the abutment groundY actually dips below that outside surface (> 0.35 m).
    if (trenchSegs.length > 0) {
      for (let i = 0; i < n; i++) {
        if (!isAbut[i]) continue;
        const nd = curNodes[i];
        if (!isInsideTrench(nd.wx, nd.wz)) continue;
        const distArr = new Float64Array(n);
        distArr.fill(Infinity);
        distArr[i] = 0;
        const q: number[] = [i];
        let firstOutDist = Infinity;
        let bestOutY = nd.groundY;
        let foundOutside = false;
        for (let qi = 0; qi < q.length; qi++) {
          const uIdx = q[qi];
          const uDist = distArr[uIdx];
          if (uDist > 40.0) continue;
          const u = curNodes[uIdx];
          for (let ei = 0; ei < u.neighbors.length; ei++) {
            const nb = u.neighbors[ei];
            if (nb.isBridgeEdge) continue;
            const vIdx = nb.to;
            const nextD = uDist + nb.ds;
            if (nextD >= distArr[vIdx] || nextD > 40.0) continue;
            distArr[vIdx] = nextD;
            const v = curNodes[vIdx];
            if (!isInsideTrench(v.wx, v.wz)) {
              if (!foundOutside) {
                foundOutside = true;
                firstOutDist = nextD;
                bestOutY = v.groundY;
              }
              const segClimbSlope = (v.groundY - u.groundY) / Math.max(0.25, nb.ds);
              if (v.groundY > bestOutY && segClimbSlope > 0.08 && nextD <= firstOutDist + 10.0) {
                bestOutY = v.groundY;
              }
              // Keep stepping briefly past the halo edge if still climbing out of a bilinear pit cell.
              if (segClimbSlope > 0.08 && nextD <= firstOutDist + 10.0) {
                q.push(vIdx);
              }
            } else {
              q.push(vIdx);
            }
          }
        }
        if (foundOutside && nd.groundY < bestOutY - 0.35) {
          abutY[i] = bestOutY;
          nd.groundY = bestOutY;
          nd.anchorY = bestOutY;
          nd.y = bestOutY;
          nd.envY = bestOutY;
        }
      }
    }

    // Seed interior eligible bridge nodes linearly via distance-weighted harmonic interpolation
    // between their fixed abutment/surface anchors (ignoring any excavated pit beneath the deck).
    const movable = new Uint8Array(n);
    const workY = new Float64Array(n);
    let anyMovable = false;
    for (let i = 0; i < n; i++) {
      workY[i] = isAbut[i] ? abutY[i] : curNodes[i].groundY;
      if (eligible[i] && !isAbut[i]) {
        movable[i] = 1;
        anyMovable = true;
      }
    }
    if (anyMovable) {
      for (let iter = 0; iter < 240; iter++) {
        let maxChg = 0;
        const fwd = (iter & 1) === 0;
        const start = fwd ? 0 : n - 1;
        const end = fwd ? n : -1;
        const step = fwd ? 1 : -1;
        for (let i = start; i !== end; i += step) {
          if (!movable[i]) continue;
          const u = curNodes[i];
          let sumW = 0;
          let sumWY = 0;
          for (let ei = 0; ei < u.neighbors.length; ei++) {
            const nb = u.neighbors[ei];
            if (!nb.isBridgeEdge && !onAccess[nb.to]) continue;
            const w = 1 / Math.max(0.05, nb.ds);
            sumW += w;
            sumWY += w * workY[nb.to];
          }
          if (sumW > 0) {
            const next = sumWY / sumW;
            const chg = Math.abs(next - workY[i]);
            if (chg > maxChg) maxChg = chg;
            workY[i] = next;
          }
        }
        if (maxChg < 1e-4) break;
      }
      for (let i = 0; i < n; i++) {
        if (!movable[i]) continue;
        const nd = curNodes[i];
        nd.groundY = workY[i];
        nd.anchorY = workY[i];
        nd.y = workY[i];
        nd.envY = workY[i];
      }
    }
  };

  applyANivelSurfaceAnchoring(nodes, edgeRefs);

  const captureOrigGroundYs = (curNodes: ReadonlyArray<GroupGraphNode>): Float64Array => {
    const out = new Float64Array(curNodes.length);
    for (let i = 0; i < curNodes.length; i++) out[i] = curNodes[i].groundY;
    return out;
  };
  let origGroundYs: Float64Array = captureOrigGroundYs(nodes);

  // Experimental: anchor bridges crossing rivers/streams between their true land-bank elevations
  // so neither vehicular nor pedestrian spans sag into the river canyon under `obsEnvY`.
  // Classic mode is untouched.
  const applyWaterCrossingSpanAnchoring = (
    curNodes: GroupGraphNode[],
    curEdgeRefs: SampledEdgeRef[]
  ): void => {
    if (!experimental) return;
    const n = curNodes.length;
    if (n === 0 || curEdgeRefs.length === 0) return;

    const waterScratch: WorldWaterObstacle[] = [];
    const waterDistToEdge = (wx: number, wz: number, searchPadM: number): number => {
      waterGrid.query(wx, wz, searchPadM + 6.0, waterScratch);
      let bestSigned = Infinity;
      for (let i = 0; i < waterScratch.length; i++) {
        const w = waterScratch[i];
        if (w.isPolygon) {
          if (pointInWaterPolyXZ(wx, wz, w.ptsDm, w.ox, w.oz)) return -1.0;
          const pts = w.ptsDm;
          const np = Math.floor(pts.length / 2);
          for (let k = 0; k < np; k++) {
            const k1 = (k + 1) % np;
            const ax = pts[k * 2] * 0.1 + w.ox;
            const az = pts[k * 2 + 1] * 0.1 + w.oz;
            const bx = pts[k1 * 2] * 0.1 + w.ox;
            const bz = pts[k1 * 2 + 1] * 0.1 + w.oz;
            const d = pointToSegDistXZ(wx, wz, ax, az, bx, bz).dist;
            if (d < bestSigned) bestSigned = d;
          }
        } else {
          const pts = w.ptsDm;
          const np = Math.floor(pts.length / 2);
          for (let k = 0; k < np - 1; k++) {
            const ax = pts[k * 2] * 0.1 + w.ox;
            const az = pts[k * 2 + 1] * 0.1 + w.oz;
            const bx = pts[(k + 1) * 2] * 0.1 + w.ox;
            const bz = pts[(k + 1) * 2 + 1] * 0.1 + w.oz;
            const sd = pointToSegDistXZ(wx, wz, ax, az, bx, bz).dist - w.halfW;
            if (sd < bestSigned) bestSigned = sd;
          }
        }
      }
      return bestSigned;
    };

    const onBridge = new Uint8Array(n);
    const onAccess = new Uint8Array(n);
    const inWater = new Uint8Array(n);
    const distWater = new Float64Array(n);
    distWater.fill(Infinity);
    const skipANivel = new Uint8Array(n);
    let anyBridgeOverWater = false;

    for (let ei = 0; ei < curEdgeRefs.length; ei++) {
      const er = curEdgeRefs[ei];
      const flag = er.seg.isBridge ? onBridge : onAccess;
      for (let k = 0; k < er.nodeIndices.length; k++) {
        flag[er.nodeIndices[k]] = 1;
      }
    }

    const waterZonePadM = 3.0;
    for (let i = 0; i < n; i++) {
      const nd = curNodes[i];
      if (desnivelOpts && isNodeMarkedRole(i, curEdgeRefs, nd, 'a_nivel')) {
        skipANivel[i] = 1;
      }
      if (!onBridge[i] && !onAccess[i]) continue;
      const sd = waterDistToEdge(nd.wx, nd.wz, waterZonePadM + 10.0);
      distWater[i] = sd;
      if (sd <= waterZonePadM) {
        inWater[i] = 1;
        if (onBridge[i] && !skipANivel[i]) anyBridgeOverWater = true;
      }
    }
    if (!anyBridgeOverWater) return;

    const isPedOnly = raw.bridgeSegs.every((s) => s.roadClass > MAX_VEHICULAR_ROAD_CLASS);
    const sampleSafeBankY = (nd: GroupGraphNode): number => {
      const rawBank = sampleTerrainY(nd.wx, nd.wz) + ROAD_SURFACE_LIFT_M;
      // Undo river-gorge field smoothing dips on land banks without chasing tall DSM spikes.
      if (rawBank > nd.groundY && rawBank <= nd.groundY + 4.0) {
        return rawBank;
      }
      return nd.groundY;
    };

    const isFixedAnchor = new Uint8Array(n);
    const anchorYArr = new Float64Array(n);
    for (let i = 0; i < n; i++) anchorYArr[i] = curNodes[i].groundY;

    // 1. Collect abutment nodes on bridge-access transitions.
    //    If an abutment sits inside the water zone / inner canyon slope, walk outward along
    //    connected non-bridge access edges (<= 40 m) to adopt the true land-bank elevation
    //    and smoothly lift any inner-bank access nodes along that straight transition.
    let outsideAccessAbutCount = 0;
    for (let i = 0; i < n; i++) {
      if (!onBridge[i] || skipANivel[i]) continue;
      const nd = curNodes[i];
      const isAbut = onAccess[i] || nd.neighbors.length <= 1;
      if (!isAbut) continue;

      if (!inWater[i]) {
        const safeY = distWater[i] <= 12.0 ? sampleSafeBankY(nd) : nd.groundY;
        isFixedAnchor[i] = 1;
        anchorYArr[i] = safeY;
        if (safeY > nd.groundY + 1e-4) {
          nd.groundY = safeY;
          nd.anchorY = safeY;
          nd.y = safeY;
          nd.envY = safeY;
        }
        outsideAccessAbutCount++;
        continue;
      }

      if (!onAccess[i]) continue;
      const distArr = new Float64Array(n);
      const prevArr = new Int32Array(n);
      distArr.fill(Infinity);
      prevArr.fill(-1);
      distArr[i] = 0;
      const q: number[] = [i];
      let foundOutside = false;
      let firstOutDist = Infinity;
      let bestOutIdx = -1;
      let bestOutY = nd.groundY;
      for (let qi = 0; qi < q.length; qi++) {
        const uIdx = q[qi];
        const uDist = distArr[uIdx];
        if (uDist > 40.0) continue;
        const u = curNodes[uIdx];
        for (let ei = 0; ei < u.neighbors.length; ei++) {
          const nb = u.neighbors[ei];
          if (nb.isBridgeEdge) continue;
          const vIdx = nb.to;
          const nextD = uDist + nb.ds;
          if (nextD >= distArr[vIdx] || nextD > 40.0) continue;
          distArr[vIdx] = nextD;
          prevArr[vIdx] = uIdx;
          const v = curNodes[vIdx];
          if (!inWater[vIdx]) {
            const vSafeY = distWater[vIdx] <= 12.0 ? sampleSafeBankY(v) : v.groundY;
            if (!foundOutside) {
              foundOutside = true;
              firstOutDist = nextD;
              bestOutIdx = vIdx;
              bestOutY = vSafeY;
            }
            const segClimbSlope = (vSafeY - u.groundY) / Math.max(0.25, nb.ds);
            if (vSafeY > bestOutY && segClimbSlope > 0.08 && nextD <= firstOutDist + 10.0) {
              bestOutIdx = vIdx;
              bestOutY = vSafeY;
            }
            if (segClimbSlope > 0.08 && nextD <= firstOutDist + 10.0) {
              q.push(vIdx);
            }
          } else {
            q.push(vIdx);
          }
        }
      }
      if (foundOutside && bestOutIdx >= 0 && nd.groundY < bestOutY - 0.35) {
        isFixedAnchor[i] = 1;
        anchorYArr[i] = bestOutY;
        nd.groundY = bestOutY;
        nd.anchorY = bestOutY;
        nd.y = bestOutY;
        nd.envY = bestOutY;
        outsideAccessAbutCount++;
        // Lift intermediate canyon-slope access nodes smoothly to the bank level so the
        // approach transitions cleanly instead of plunging down before climbing back up.
        let cur = prevArr[bestOutIdx];
        while (cur >= 0 && cur !== i) {
          const cNd = curNodes[cur];
          if (cNd.groundY < bestOutY) {
            cNd.groundY = bestOutY;
            cNd.anchorY = bestOutY;
            cNd.y = bestOutY;
            cNd.envY = bestOutY;
          }
          cur = prevArr[cur];
        }
      }
    }

    // 2. For standalone or closed-loop bridges over water (e.g. circular pedestrian spans
    //    with < 2 connected land abutments), find each connected land cluster of bridge nodes
    //    and anchor its landward crest node to its un-smeared bank height.
    if (outsideAccessAbutCount < 2) {
      const visited = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (!onBridge[i] || skipANivel[i] || inWater[i] || visited[i]) continue;
        const cluster: number[] = [i];
        visited[i] = 1;
        let hasFixedInCluster = isFixedAnchor[i] === 1;
        for (let qi = 0; qi < cluster.length; qi++) {
          const uIdx = cluster[qi];
          const u = curNodes[uIdx];
          for (let ei = 0; ei < u.neighbors.length; ei++) {
            const nb = u.neighbors[ei];
            if (!nb.isBridgeEdge) continue;
            const vIdx = nb.to;
            if (!onBridge[vIdx] || skipANivel[vIdx] || inWater[vIdx] || visited[vIdx]) continue;
            visited[vIdx] = 1;
            cluster.push(vIdx);
            if (isFixedAnchor[vIdx]) hasFixedInCluster = true;
          }
        }
        if (hasFixedInCluster) continue;
        let bestIdx = cluster[0];
        let bestY = sampleSafeBankY(curNodes[bestIdx]);
        let bestDist = distWater[bestIdx];
        for (let ci = 1; ci < cluster.length; ci++) {
          const cIdx = cluster[ci];
          const cY = sampleSafeBankY(curNodes[cIdx]);
          const cDist = distWater[cIdx];
          if (cY > bestY + 0.05 || (Math.abs(cY - bestY) <= 0.05 && cDist > bestDist)) {
            bestIdx = cIdx;
            bestY = cY;
            bestDist = cDist;
          }
        }
        const bNd = curNodes[bestIdx];
        isFixedAnchor[bestIdx] = 1;
        anchorYArr[bestIdx] = bestY;
        if (bestY > bNd.groundY + 1e-4) {
          bNd.groundY = bestY;
          bNd.anchorY = bestY;
          bNd.y = bestY;
          bNd.envY = bestY;
        }
      }
    }

    let fixedCount = 0;
    for (let i = 0; i < n; i++) {
      if (isFixedAnchor[i]) fixedCount++;
    }
    if (fixedCount < 2) return;

    // 3. Harmonically interpolate between fixed land-bank anchors across bridge nodes.
    //    For standalone/closed pedestrian spans, allow the entire unanchored bridge span to
    //    adopt a crisp planar/linear chord so it holds its defined shape over water without
    //    sagging or bumping over DEM noise; for vehicular spans, lift any canyon dip up to
    //    the chord while leaving higher natural crests untouched.
    const isStandaloneBridge = outsideAccessAbutCount < 2;
    const movable = new Uint8Array(n);
    const workY = new Float64Array(n);
    let anyMovable = false;
    for (let i = 0; i < n; i++) {
      workY[i] = isFixedAnchor[i] ? anchorYArr[i] : curNodes[i].groundY;
      if (onBridge[i] && !skipANivel[i] && !isFixedAnchor[i]) {
        if (inWater[i] || (isPedOnly && isStandaloneBridge)) {
          movable[i] = 1;
          anyMovable = true;
        } else {
          // Also include bridge nodes right next to water whose smoothed ground dipped below banks
          const u = curNodes[i];
          if (u.neighbors.some((nb) => nb.isBridgeEdge && inWater[nb.to])) {
            movable[i] = 1;
            anyMovable = true;
          }
        }
      }
    }
    if (!anyMovable) return;

    for (let iter = 0; iter < 320; iter++) {
      let maxChg = 0;
      const fwd = (iter & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        if (!movable[i]) continue;
        const u = curNodes[i];
        let sumW = 0;
        let sumWY = 0;
        for (let ei = 0; ei < u.neighbors.length; ei++) {
          const nb = u.neighbors[ei];
          if (!nb.isBridgeEdge && !isFixedAnchor[nb.to]) continue;
          const w = 1 / Math.max(0.05, nb.ds);
          sumW += w;
          sumWY += w * workY[nb.to];
        }
        if (sumW > 0) {
          const next = sumWY / sumW;
          const chg = Math.abs(next - workY[i]);
          if (chg > maxChg) maxChg = chg;
          workY[i] = next;
        }
      }
      if (maxChg < 1e-4) break;
    }

    for (let i = 0; i < n; i++) {
      if (!movable[i]) continue;
      const nd = curNodes[i];
      if ((isPedOnly && isStandaloneBridge) || workY[i] > nd.groundY) {
        nd.groundY = workY[i];
        nd.anchorY = workY[i];
        nd.y = workY[i];
        nd.envY = workY[i];
      }
    }
  };

  applyWaterCrossingSpanAnchoring(nodes, edgeRefs);

  const makePopulateClearances = (
    curRaw: RawBridgeGroup,
    curNodes: GroupGraphNode[],
    curEdgeRefs: SampledEdgeRef[]
  ) => {
    const roadScratch: WorldRoadSeg[] = [];
    const railScratch: WorldRailSeg[] = [];
    const waterScratch: WorldWaterObstacle[] = [];
    const probeResultScratch: ObstacleClearanceResult = {
      minY: -Infinity,
      hasObstacle: false,
      kind: null,
      baseObstacleY: 0,
      reqClr: 0,
      obstacleOsmId: -1,
      obstacleRoadClass: -1,
      obstacleX: 0,
      obstacleZ: 0,
    };
    const findNearestAbut = (
      wx: number,
      wz: number
    ): { dist: number; ap: { wx: number; wz: number; outX: number; outZ: number } | null } => {
      let best = Infinity;
      let bestAp: { wx: number; wz: number; outX: number; outZ: number } | null = null;
      for (let i = 0; i < curRaw.abutmentPoints.length; i++) {
        const ap = curRaw.abutmentPoints[i];
        const d = Math.hypot(wx - ap.wx, wz - ap.wz);
        if (d < best) {
          best = d;
          bestAp = ap;
        }
      }
      return { dist: best, ap: bestAp };
    };
    return (
      layerClearanceM: number,
      roadDepressMap?: ReadonlyMap<number, number>
    ): { anyObstacle: boolean; minReqClr: number; relation: BridgeUnderpassRelation } => {
      let anyObstacle = false;
      let minReqClr = Infinity;
      const crossingMap = new Map<string, BridgeUnderpassCrossing>();
      let hasRoadOrRailCrossing = false;
      let hasWaterCrossing = false;
      let hasLowerBridgeCrossing = false;
      for (let i = 0; i < curNodes.length; i++) {
        curNodes[i].reqMinY = -Infinity;
        curNodes[i].reqBaseY = 0;
        curNodes[i].reqClr = 0;
        curNodes[i].hasObstacle = false;
        curNodes[i].obstacleKind = null;
        curNodes[i].obstacleOsmId = -1;
        curNodes[i].obstacleRoadClass = -1;
      }
      for (let ei = 0; ei < curEdgeRefs.length; ei++) {
        const er = curEdgeRefs[ei];
        if (!er.seg.isBridge) continue;
        const bridgeSwW = er.seg.roadClass >= 1 && er.seg.roadClass <= 3 ? 0.9 : 0.0;
        const probeHalfW = er.seg.halfW + bridgeSwW;
        const idxs = er.nodeIndices;
        for (let k = 0; k < idxs.length; k++) {
          const nd = curNodes[idxs[k]];
          const prev = curNodes[idxs[Math.max(0, k - 1)]];
          const next = curNodes[idxs[Math.min(idxs.length - 1, k + 1)]];
          const dx = next.wx - prev.wx;
          const dz = next.wz - prev.wz;
          const l = Math.hypot(dx, dz) || 1;
          const px = -dz / l;
          const pz = dx / l;
          const nearestAbut = findNearestAbut(nd.wx, nd.wz);
          const dAbut = nearestAbut.dist;
          // In experimental mode probe the actual carriageway deck (no sidewalk overhang)
          // so diagonal crossings under wide decks are caught without false hits on parallel streets.
          const offsets = experimental
            ? [-er.seg.halfW * 0.85, -er.seg.halfW * 0.4, 0, er.seg.halfW * 0.4, er.seg.halfW * 0.85]
            : [-probeHalfW, -er.seg.halfW * 0.5, 0, er.seg.halfW * 0.5, probeHalfW];
          const btx = dx / l;
          const btz = dz / l;
          // Query spatial grids once per node with a radius covering all 5 lateral deck probes
          roadGrid.query(nd.wx, nd.wz, probeHalfW + er.seg.halfW + 12, roadScratch);
          railGrid.query(nd.wx, nd.wz, probeHalfW + er.seg.halfW + 4, railScratch);
          waterGrid.query(nd.wx, nd.wz, probeHalfW + er.seg.halfW + 6, waterScratch);
          for (let oi = 0; oi < offsets.length; oi++) {
            const sx = nd.wx + px * offsets[oi];
            const sz = nd.wz + pz * offsets[oi];
            const res = sampleObstacleClearanceAtPoint(
              sx,
              sz,
              er.seg.halfW,
              curRaw.layer,
              selfOsmIds,
              curRaw.groupKey,
              curRaw.abutmentOsmIds,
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
              accessRoadHeightLookup,
              roadDepressMap,
              experimental,
              nd.wx,
              nd.wz,
              btx,
              btz,
              desnivelOpts?.skipLowerOsmIds,
              desnivelOpts?.depressedLookup,
              desnivelOpts?.allRoundaboutElevations,
              desnivelOpts?.skipLowerCrossings,
              probeResultScratch,
              true,
              nearestAbut.ap?.wx,
              nearestAbut.ap?.wz,
              nearestAbut.ap?.outX,
              nearestAbut.ap?.outZ
            );
            if (res.hasObstacle) {
              anyObstacle = true;
              if (res.reqClr < minReqClr) minReqClr = res.reqClr;
              const crossingKind: BridgeCrossingKind =
                res.kind === 'calzada'
                  ? 'calzada'
                  : res.kind === 'via_ferrea'
                    ? 'via_ferrea'
                    : res.kind === 'agua'
                      ? 'agua'
                      : 'puente';
              if (crossingKind === 'calzada' || crossingKind === 'via_ferrea') {
                hasRoadOrRailCrossing = true;
              } else if (crossingKind === 'agua') {
                hasWaterCrossing = true;
              } else {
                hasLowerBridgeCrossing = true;
              }
              const ox = Number.isFinite(res.obstacleX) ? res.obstacleX : sx;
              const oz = Number.isFinite(res.obstacleZ) ? res.obstacleZ : sz;
              const dedupKey =
                res.obstacleOsmId >= 0
                  ? `${crossingKind}:${res.obstacleOsmId}`
                  : `${crossingKind}:p:${Math.round(ox / 4)}:${Math.round(oz / 4)}`;
              const prevCrossing = crossingMap.get(dedupKey);
              if (!prevCrossing || res.minY > prevCrossing.requiredDeckY) {
                crossingMap.set(dedupKey, {
                  kind: crossingKind,
                  osmId: res.obstacleOsmId,
                  roadClass: res.obstacleRoadClass,
                  wx: quantizeDm(ox),
                  wz: quantizeDm(oz),
                  baseY: Number(res.baseObstacleY.toFixed(3)),
                  requiredClearanceM: res.reqClr,
                  requiredDeckY: Number(res.minY.toFixed(3)),
                  distToNearestAbutmentM: Number(dAbut.toFixed(2)),
                });
              }
              if (res.minY > nd.reqMinY) {
                nd.reqMinY = res.minY;
                nd.reqBaseY = res.baseObstacleY;
                nd.reqClr = res.reqClr;
                nd.hasObstacle = true;
                nd.obstacleKind = res.kind;
                nd.obstacleOsmId = res.obstacleOsmId;
                nd.obstacleRoadClass = res.obstacleRoadClass;
                nd.obstacleX = res.obstacleX;
                nd.obstacleZ = res.obstacleZ;
              }
            }
          }
        }
      }
      const crossings = Array.from(crossingMap.values()).sort((a, b) => {
        if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
        if (a.osmId !== b.osmId) return a.osmId - b.osmId;
        if (a.wx !== b.wx) return a.wx - b.wx;
        return a.wz - b.wz;
      });
      const relation: BridgeUnderpassRelation = {
        groupKey: curRaw.groupKey,
        crossings,
        hasRoadOrRailCrossing,
        hasWaterCrossing,
        hasLowerBridgeCrossing,
        groundOrWaterOnly: !hasRoadOrRailCrossing && !hasLowerBridgeCrossing,
      };
      return { anyObstacle, minReqClr: minReqClr < Infinity ? minReqClr : 0, relation };
    };
  };

  // Pedestrian-only footbridges climb via stairs/switchbacks, not vehicular ramps.
  // In experimental mode, cap slopes to prevent extreme 40–50% roller-coaster ramps
  // when a footbridge lacks ramp space (or crosses a depressed trench).
  const isPedestrianOnly = raw.bridgeSegs.every((s) => s.roadClass > MAX_VEHICULAR_ROAD_CLASS);
  const baseMaxSlope = isPedestrianOnly ? (experimental ? 0.20 : 0.50) : BRIDGE_APPROACH_MAX_SLOPE;
  const relaxedMaxSlope = isPedestrianOnly ? (experimental ? 0.25 : 0.65) : BRIDGE_APPROACH_RELAXED_SLOPE;

  // Exact relaxation ladder (protects I6 <= 8% on arterials before relaxing to 12%):
  //   0) 8% slope, 250 m chain, 5.5 m layer clearance
  //   1) (i-a) Extend access chain to 400 m at 8% slope (keeps arterial ramps <= 8%!)
  //   2) Relax slope to 12% (HARD CAP!) on the extended chain
  //   3) (ii) Lower layer clearance to 4.5 m (for bridge-over-bridge only)
  //   4) (iii) Depress lower at-grade road up to 2.0 m (with normal grading & walls)
  //   5) (iv) Keep bridge capped at height reachable with 12% ramps & mark impossible
  let relaxedSlope = false;
  let relaxedClearance = false;
  let extendedChain = false;
  let underpassDepressM = 0;
  let underpassDepressions: UnderpassDepression[] = [];
  let impossible = false;
  let impossibleCause: string | null = null;
  let activeLayerClearance = BRIDGE_LAYER_CLEARANCE_M;

  let populateClearances = makePopulateClearances(activeRaw, nodes, edgeRefs);
  let clrInfo = populateClearances(activeLayerClearance);
  let solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, baseMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, experimental);

  // Step (i): lengthen access chain up to 400 m BEFORE relaxing slope past 8%
  if (clrInfo.anyObstacle && !solveStatus.feasible) {
    const ext = traceAccessChainsForComponent(
      raw.bridgeSegs,
      endpointGrid,
      sampleFieldY,
      sampleTerrainY,
      BRIDGE_APPROACH_EXTENDED_CHAIN_M,
      coverage,
      experimental
    );
    if (ext.accessSegs.length > activeRaw.accessSegs.length || ext.chainSides.some((s, i) => s.lengthM > (activeRaw.chainSides[i]?.lengthM ?? 0) + 1.0)) {
      extendedChain = true;
      activeRaw = {
        ...raw,
        accessSegs: ext.accessSegs,
        anchorKeys: ext.anchorKeys,
        junctionKeys: ext.junctionKeys,
        abutmentOsmIds: ext.abutmentOsmIds,
        abutmentPoints: ext.abutmentPoints,
        chainSides: ext.chainSides,
      };
      const rebuilt = buildGroupNodesAndEdges(activeRaw, sampleFieldY);
      nodes = rebuilt.nodes;
      edgeRefs = rebuilt.edgeRefs;
      applyANivelSurfaceAnchoring(nodes, edgeRefs);
      origGroundYs = captureOrigGroundYs(nodes);
      applyWaterCrossingSpanAnchoring(nodes, edgeRefs);
      populateClearances = makePopulateClearances(activeRaw, nodes, edgeRefs);
      clrInfo = populateClearances(activeLayerClearance);
      solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, baseMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, experimental);
    }
  }

  // Relax slope from 8% to 12% HARD CAP
  if (clrInfo.anyObstacle && !solveStatus.feasible) {
    relaxedSlope = true;
    solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, experimental);
  }

  // Step (ii): lower layer clearance to 4.5 m (only if lower bridge groups exist)
  if (clrInfo.anyObstacle && !solveStatus.feasible && lowerGroups.length > 0) {
    relaxedClearance = true;
    activeLayerClearance = BRIDGE_LAYER_CLEARANCE_RELAXED_M;
    clrInfo = populateClearances(activeLayerClearance);
    solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, experimental);
  }

  // Step (iii): depress lower at-grade road up to 2.0 m
  if (clrInfo.anyObstacle && !solveStatus.feasible && !isPedestrianOnly && solveStatus.clearanceShortfallNodes.length > 0) {
    const depressByOsm = new Map<number, { maxDeficit: number; wx: number; wz: number; roadClass: number }>();
    for (let k = 0; k < solveStatus.clearanceShortfallNodes.length; k++) {
      const nd = nodes[solveStatus.clearanceShortfallNodes[k]];
      if (nd.obstacleKind !== 'calzada' || nd.obstacleOsmId < 0) continue;
      if (raw.abutmentOsmIds.has(nd.obstacleOsmId)) continue;
      const deficit = nd.reqBaseY + nd.reqClr + BRIDGE_DECK_THICKNESS_M - nd.y + 0.15;
      if (deficit <= 0.05) continue;
      const prev = depressByOsm.get(nd.obstacleOsmId);
      if (!prev || deficit > prev.maxDeficit) {
        depressByOsm.set(nd.obstacleOsmId, {
          maxDeficit: deficit,
          wx: nd.obstacleX,
          wz: nd.obstacleZ,
          roadClass: nd.obstacleRoadClass,
        });
      }
    }
    if (depressByOsm.size > 0) {
      const roadDepressMap = new Map<number, number>();
      const candidateDeps: UnderpassDepression[] = [];
      let maxDep = 0;
      depressByOsm.forEach((info, osmId) => {
        const dep = Math.min(BRIDGE_UNDERPASS_MAX_DEPRESS_M, info.maxDeficit);
        if (dep > 0.05) {
          roadDepressMap.set(osmId, dep);
          if (dep > maxDep) maxDep = dep;
          candidateDeps.push({
            osmId,
            wx: quantizeDm(info.wx),
            wz: quantizeDm(info.wz),
            depressM: Number(dep.toFixed(3)),
            rampLenM: Math.max(25.0, dep / 0.08),
            roadClass: info.roadClass,
          });
        }
      });
      if (candidateDeps.length > 0) {
        clrInfo = populateClearances(activeLayerClearance, roadDepressMap);
        solveStatus = solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, experimental);
        underpassDepressions = candidateDeps;
        underpassDepressM = Number(maxDep.toFixed(2));
      }
    }
  }

  // Step (iv): bridge stays capped at height reachable with 12% ramps; mark impossible
  if (clrInfo.anyObstacle && !solveStatus.feasible) {
    impossible = true;
    impossibleCause = solveStatus.worstCause || 'restricción de gálibo/rampa incompatible';
  }

  // Experimental Rule 2: if a bridge has NO real crossing obstacle underneath (no road/rail/water),
  // seat it directly on the smoothed road/terrain surface so neither abutment floats in the air
  // and no neighboring street is ever dragged upward.
  // For `a_nivel` grade-separation decks over a depressed road, interpolate straight between
  // abutment anchors instead of copying the DSM depression hole.
  let aNivelSmoothed = false;
  if (experimental && !clrInfo.anyObstacle) {
    if (desnivelOpts?.role === 'a_nivel') {
      const straight = straightenANivelBridgeNodes(nodes, edgeRefs);
      aNivelSmoothed = straight.adjustedAccess;
    } else {
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].y = nodes[i].groundY;
      }
    }
  }

  // Experimental post-resolution real-clearance guard (anti-collision / anti-floating):
  // Verify actual surface-to-surface separation `gap = upperY - lowerY` at crossing points
  // against every relevant lower road in `depressedRes`.
  let gapWarning: 'gap_insuficiente' | undefined;
  let gapMinM: number | undefined;
  let gapGuardAction: 'lifted' | 'gap_insuficiente' | 'reseated_a_nivel' | undefined;
  let gapPendingNote: string | undefined;
  if (
    experimental &&
    desnivelOpts &&
    (desnivelOpts.role === 'a_nivel' || desnivelOpts.role === 'sube')
  ) {
    const depCheckEdges = collectDepressedCheckEdges(edgeRefs);
    if (depCheckEdges.length > 0) {
      const guardRes = applyPostResolutionGapGuard({
        nodes,
        edgeRefs,
        depressedEdges: depCheckEdges,
        selfOsmIds,
        role: desnivelOpts.role,
        anyObstacle: clrInfo.anyObstacle,
        relaxedMaxSlope,
        onReseatANivel: () => {
          applyANivelSurfaceAnchoring(nodes, edgeRefs);
          const straight = straightenANivelBridgeNodes(nodes, edgeRefs);
          if (straight.adjustedAccess) aNivelSmoothed = true;
        },
      });
      if (guardRes.lifted) relaxedSlope = true;
      gapWarning = guardRes.gapWarning;
      gapMinM = guardRes.gapMinM;
      gapGuardAction = guardRes.gapGuardAction;
      gapPendingNote = guardRes.pendingNote;
    }
  }

  // Experimental fallback: when an experimental bridge cannot reach its required clearance
  // (including water-only bridges or bridges that become infeasible with short ramps) while
  // the classic solver solves it cleanly or achieves higher clearance, fall back to the classic
  // solver's heights for this group and record it as pending. Side streets remain protected in
  // applyBridgeConstraints.
  if (experimental && clrInfo.anyObstacle && !desnivelOpts && !isPedestrianOnly) {
    const fallback = tryFallbackToClassicBridgeSolutionExperimental(
      nodes,
      impossible,
      clrInfo.relation,
      BRIDGE_DECK_THICKNESS_M,
      () =>
        solveSingleBridgeGroup(
          raw,
          fingerprint,
          roadGrid,
          endpointGrid,
          railGrid,
          waterGrid,
          lowerGroups,
          sampleFieldY,
          sampleTerrainY,
          accessRoadHeightLookup,
          coverage,
          false
        )
    );
    if (fallback) return fallback;
  }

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
      groundYs[k] = experimental && idxs[k] < origGroundYs.length ? origGroundYs[idxs[k]] : nd.groundY;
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
        const ds = dists[k] - dists[k - 1];
        const isRampSeg =
          er.seg.isBridge ||
          (experimental
            ? Math.abs(ys[k] - groundYs[k]) > 0.25 || Math.abs(ys[k - 1] - groundYs[k - 1]) > 0.25
            : ys[k] > groundYs[k] + 0.25 || ys[k - 1] > groundYs[k - 1] + 0.25);
        if (ds >= 0.25 && isRampSeg) {
          const sl = Math.abs(ys[k] - ys[k - 1]) / ds;
          if (sl > groupMaxRampSlope) groupMaxRampSlope = sl;
        }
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

  if (!clrInfo.anyObstacle) {
    impossible = false;
    impossibleCause = null;
  }

  const info: BridgeGroupInfo = {
    groupKey: activeRaw.groupKey,
    osmIds: activeRaw.osmIds,
    layer: activeRaw.layer,
    minClearanceM: groupMinClearance !== null ? Number(groupMinClearance.toFixed(2)) : null,
    maxRampSlopePct: Number((groupMaxRampSlope * 100).toFixed(2)),
    hasObstacle: clrInfo.anyObstacle,
    relaxedSlope,
    relaxedClearance,
    extendedChain,
    underpassDepressM: underpassDepressM > 0 ? underpassDepressM : undefined,
    impossible,
    impossibleCause,
    chainSides: activeRaw.chainSides,
    ...(experimental ? { underpassRelation: clrInfo.relation } : {}),
    ...(desnivelOpts ? { desnivelRole: desnivelOpts.role, desnivelOffsetM: desnivelOpts.offsetM } : {}),
    ...(aNivelSmoothed ? { aNivelSmoothed: true } : {}),
    ...(gapWarning ? { gapWarning } : {}),
    ...(gapMinM !== undefined ? { gapMinM } : {}),
    ...(gapGuardAction ? { gapGuardAction } : {}),
    ...(gapPendingNote ? { pendingNote: gapPendingNote } : {}),
    spanM: Number(activeRaw.totalBridgeLen.toFixed(1)),
    bboxMinX,
    bboxMaxX,
    bboxMinZ,
    bboxMaxZ,
  };

  return {
    groupKey: activeRaw.groupKey,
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
    underpassDepressions: underpassDepressions.length > 0 ? underpassDepressions : undefined,
    desnivelDepressedEdges:
      desnivelOpts && desnivelOpts.depressedEdges.length > 0
        ? desnivelOpts.depressedEdges
        : undefined,
    ...(desnivelOpts?.roundaboutRing ? { roundaboutElevations: [desnivelOpts.roundaboutRing] } : {}),
  };
}

export interface PostResolutionGapGuardResult {
  lifted: boolean;
  gapWarning?: 'gap_insuficiente';
  gapMinM?: number;
  gapGuardAction?: 'lifted' | 'gap_insuficiente' | 'reseated_a_nivel';
  pendingNote?: string;
}

/**
 * Experimental post-resolution clearance guard (anti-collision / anti-floating).
 * Measures real surface-to-surface separation `gap = upperY - lowerY` at crossings between
 * a solved bridge graph and depressed lower edges:
 *   - If `gap < 5.5 m` (e.g. lower road stopped short due to <= 12% ramp cap), lifts the bridge
 *     minimally under the hard 12% slope cap; if still < 5.5 m, emits `gap_insuficiente`.
 *   - If an `a_nivel` deck with no real obstacle was pushed > 7.5 m over a surface road, re-seats it.
 */
export function applyPostResolutionGapGuard(params: {
  nodes: GroupGraphNode[];
  edgeRefs: SampledEdgeRef[];
  depressedEdges: ReadonlyArray<SolvedGroupEdge>;
  selfOsmIds: ReadonlySet<number>;
  role: 'a_nivel' | 'sube' | 'hunde';
  anyObstacle: boolean;
  relaxedMaxSlope?: number;
  minClearanceM?: number;
  maxSurfaceFloatM?: number;
  onReseatANivel?: () => void;
}): PostResolutionGapGuardResult {
  const {
    nodes,
    edgeRefs,
    depressedEdges,
    selfOsmIds,
    role,
    anyObstacle,
    relaxedMaxSlope = BRIDGE_APPROACH_RELAXED_SLOPE,
    minClearanceM = BRIDGE_LAYER_CLEARANCE_M,
    maxSurfaceFloatM = 7.5,
    onReseatANivel,
  } = params;

  interface CrossingGapSample {
    nodeIdx: number;
    lowerY: number;
    lowerGroundY: number;
    gap: number;
    lowerIsAtSurface: boolean;
  }

  const sampleCrossingGaps = (): {
    samples: CrossingGapSample[];
    minGap: number;
    maxSurfaceGap: number;
  } => {
    const samples: CrossingGapSample[] = [];
    let minGap = Infinity;
    let maxSurfaceGap = -Infinity;
    for (let ei = 0; ei < edgeRefs.length; ei++) {
      const er = edgeRefs[ei];
      if (!er.seg.isBridge) continue;
      const idxs = er.nodeIndices;
      for (let k = 0; k < idxs.length; k++) {
        const ni = idxs[k];
        const nd = nodes[ni];
        const prev = nodes[idxs[Math.max(0, k - 1)]];
        const next = nodes[idxs[Math.min(idxs.length - 1, k + 1)]];
        const bdx = next.wx - prev.wx;
        const bdz = next.wz - prev.wz;
        const bl = Math.hypot(bdx, bdz) || 1;
        const btx = bdx / bl;
        const btz = bdz / bl;
        for (let li = 0; li < depressedEdges.length; li++) {
          const le = depressedEdges[li];
          if (selfOsmIds.has(le.osmId)) continue;
          const pad = er.seg.halfW + le.halfW + 0.5;
          const padSq = pad * pad;
          const gMinX = nd.wx - pad;
          const gMaxX = nd.wx + pad;
          const gMinZ = nd.wz - pad;
          const gMaxZ = nd.wz + pad;
          const lxs = le.xs;
          const lzs = le.zs;
          for (let s = 0; s < lxs.length - 1; s++) {
            const lax = lxs[s];
            const lbx = lxs[s + 1];
            if ((lax < gMinX && lbx < gMinX) || (lax > gMaxX && lbx > gMaxX)) continue;
            const laz = lzs[s];
            const lbz = lzs[s + 1];
            if ((laz < gMinZ && lbz < gMinZ) || (laz > gMaxZ && lbz > gMaxZ)) continue;
            const ldx = lbx - lax;
            const ldz = lbz - laz;
            const l2 = ldx * ldx + ldz * ldz;
            if (l2 < 0.0025) continue;
            const ll = Math.sqrt(l2);
            const ltx = ldx / ll;
            const ltz = ldz / ll;
            if (Math.abs(btx * ltz - btz * ltx) < 0.2) continue;
            let ht = ((nd.wx - lax) * ldx + (nd.wz - laz) * ldz) / l2;
            if (ht < 0) ht = 0;
            else if (ht > 1) ht = 1;
            const hdx = nd.wx - (lax + ldx * ht);
            const hdz = nd.wz - (laz + ldz * ht);
            if (hdx * hdx + hdz * hdz > padSq) continue;
            const lowerY = le.ys[s] * (1 - ht) + le.ys[s + 1] * ht;
            const lowerGroundY = le.groundYs[s] * (1 - ht) + le.groundYs[s + 1] * ht;
            const gap = nd.y - lowerY;
            const lowerIsAtSurface = Math.abs(lowerGroundY - lowerY) < 0.75;
            samples.push({ nodeIdx: ni, lowerY, lowerGroundY, gap, lowerIsAtSurface });
            if (gap < minGap) minGap = gap;
            if (lowerIsAtSurface && gap > maxSurfaceGap) maxSurfaceGap = gap;
          }
        }
      }
    }
    return { samples, minGap, maxSurfaceGap };
  };

  const initialGap = sampleCrossingGaps();
  if (initialGap.samples.length === 0) {
    return { lifted: false };
  }

  if (role === 'a_nivel' && !anyObstacle && initialGap.maxSurfaceGap > maxSurfaceFloatM) {
    if (onReseatANivel) {
      onReseatANivel();
    } else {
      for (let i = 0; i < nodes.length; i++) nodes[i].y = nodes[i].groundY;
    }
    const afterReseat = sampleCrossingGaps();
    return {
      lifted: false,
      gapGuardAction: 'reseated_a_nivel',
      ...(Number.isFinite(afterReseat.minGap) ? { gapMinM: Number(afterReseat.minGap.toFixed(2)) } : {}),
    };
  }

  if (initialGap.minGap < minClearanceM - 0.05) {
    const saved = nodes.map((nd) => ({
      y: nd.y,
      envY: nd.envY,
      reqMinY: nd.reqMinY,
      reqBaseY: nd.reqBaseY,
      reqClr: nd.reqClr,
      hasObstacle: nd.hasObstacle,
    }));
    const reqByNode = new Map<number, { reqY: number; lowerY: number }>();
    for (let si = 0; si < initialGap.samples.length; si++) {
      const sp = initialGap.samples[si];
      if (sp.gap >= minClearanceM - 0.05) continue;
      const targetUpperY = sp.lowerY + minClearanceM;
      const prevReq = reqByNode.get(sp.nodeIdx);
      if (!prevReq || targetUpperY > prevReq.reqY) {
        reqByNode.set(sp.nodeIdx, { reqY: targetUpperY, lowerY: sp.lowerY });
      }
    }
    reqByNode.forEach((info, ni) => {
      const nd = nodes[ni];
      nd.hasObstacle = true;
      nd.reqMinY = Math.max(nd.reqMinY, info.reqY);
      nd.reqBaseY = info.lowerY;
      nd.reqClr = minClearanceM;
    });
    solveGroupNetworkHeights(nodes, edgeRefs, relaxedMaxSlope, BRIDGE_SOLVER_FIXED_ITERS, true);
    const afterLift = sampleCrossingGaps();
    const postMin = afterLift.minGap;
    if (Number.isFinite(postMin) && postMin >= minClearanceM - 0.05) {
      return {
        lifted: true,
        gapGuardAction: 'lifted',
        gapMinM: Number(postMin.toFixed(2)),
      };
    }
    if (!Number.isFinite(postMin) || postMin <= initialGap.minGap + 0.01) {
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].y = saved[i].y;
        nodes[i].envY = saved[i].envY;
        nodes[i].reqMinY = saved[i].reqMinY;
        nodes[i].reqBaseY = saved[i].reqBaseY;
        nodes[i].reqClr = saved[i].reqClr;
        nodes[i].hasObstacle = saved[i].hasObstacle;
      }
    }
    const reportedGap =
      Number.isFinite(postMin) && postMin > initialGap.minGap + 0.01
        ? postMin
        : initialGap.minGap;
    return {
      lifted: false,
      gapWarning: 'gap_insuficiente',
      gapGuardAction: 'gap_insuficiente',
      gapMinM: Number(reportedGap.toFixed(2)),
      pendingNote: `gap_insuficiente: gálibo real ${reportedGap.toFixed(2)} m < ${minClearanceM.toFixed(2)} m`,
    };
  }

  return {
    lifted: false,
    ...(Number.isFinite(initialGap.minGap) ? { gapMinM: Number(initialGap.minGap.toFixed(2)) } : {}),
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
  extraMarginM = BRIDGE_APPROACH_EXTENDED_CHAIN_M + BRIDGE_TILE_MARGIN_M,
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

export interface PedestrianDesnivelClassifyInput {
  bridgeSegs: ReadonlyArray<{
    osmId: number;
    roadClass: number;
    halfW: number;
    xs: ArrayLike<number>;
    zs: ArrayLike<number>;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }>;
  selfOsmIds: ReadonlySet<number>;
  groundRoads: ReadonlyArray<{
    osmId: number;
    roadClass: number;
    halfW: number;
    isBridge: boolean;
    isTunnel: boolean;
    xs: ArrayLike<number>;
    zs: ArrayLike<number>;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }>;
  depressedEdgesByOsm: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>;
  aNivelBridgeSegs: ReadonlyArray<{
    halfW: number;
    xs: ArrayLike<number>;
    zs: ArrayLike<number>;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }>;
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number;
  hasRailCrossing?: boolean;
}

export interface PedestrianDesnivelClassifyResult {
  keepNearGrade: boolean;
  reason: 'over_depressed_only' | 'parallel_a_nivel' | 'none';
  matchedDepressedOsmIds: number[];
  matchedDepressedEdges: SolvedGroupEdge[];
}

/**
 * Pure classifier (experimental only) determining whether a pedestrian-only bridge
 * (`roadClass > MAX_VEHICULAR_ROAD_CLASS`) should remain near grade-level instead of
 * climbing +5.65 m above un-excavated terrain:
 * 1) Its ONLY vehicular ground road crossings are already depressed (`hunde`/`deprimido`)
 *    in `decisionDesnivel`, OR
 * 2) It runs roughly parallel alongside an `a_nivel` vehicular bridge deck (e.g. a bike/footpath
 *    hugging a grade-level roundabout over a trench).
 */
export function classifyPedestrianOverTrenchOrANivel(
  input: PedestrianDesnivelClassifyInput
): PedestrianDesnivelClassifyResult {
  const {
    bridgeSegs,
    selfOsmIds,
    groundRoads,
    depressedEdgesByOsm,
    aNivelBridgeSegs,
    sampleFieldY,
    hasRailCrossing = false,
  } = input;

  if (
    bridgeSegs.length === 0 ||
    !bridgeSegs.every((s) => s.roadClass > MAX_VEHICULAR_ROAD_CLASS)
  ) {
    return { keepNearGrade: false, reason: 'none', matchedDepressedOsmIds: [], matchedDepressedEdges: [] };
  }

  let hasNonDepressedVehicular = hasRailCrossing;
  const matchedOsmSet = new Set<number>();
  const matchedEdgeSet = new Set<SolvedGroupEdge>();
  let isParallelANivel = false;

  for (let si = 0; si < bridgeSegs.length; si++) {
    const bs = bridgeSegs[si];
    const nPts = bs.xs.length;
    if (nPts < 2) continue;

    // Sample segment midpoints/stations every ~2 m
    for (let k = 0; k < nPts - 1; k++) {
      const ax = bs.xs[k];
      const az = bs.zs[k];
      const bx = bs.xs[k + 1];
      const bz = bs.zs[k + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.05) continue;
      const btx = (bx - ax) / segLen;
      const btz = (bz - az) / segLen;
      const steps = Math.max(2, Math.ceil(segLen / 2.0));

      // Check parallel proximity to any a_nivel vehicular bridge segment
      if (!isParallelANivel && aNivelBridgeSegs.length > 0) {
        for (let ai = 0; ai < aNivelBridgeSegs.length && !isParallelANivel; ai++) {
          const vs = aNivelBridgeSegs[ai];
          const maxParDist = Math.max(vs.halfW + bs.halfW + 8.0, 14.0);
          if (
            bs.maxX + maxParDist < vs.minX || bs.minX - maxParDist > vs.maxX ||
            bs.maxZ + maxParDist < vs.minZ || bs.minZ - maxParDist > vs.maxZ
          ) {
            continue;
          }
          const midX = (ax + bx) * 0.5;
          const midZ = (az + bz) * 0.5;
          for (let vk = 0; vk < vs.xs.length - 1; vk++) {
            const vax = vs.xs[vk];
            const vaz = vs.zs[vk];
            const vbx = vs.xs[vk + 1];
            const vbz = vs.zs[vk + 1];
            const vLen = Math.hypot(vbx - vax, vbz - vaz);
            if (vLen < 0.1) continue;
            const dot = Math.abs(btx * ((vbx - vax) / vLen) + btz * ((vbz - vaz) / vLen));
            if (dot < 0.7) continue;
            const { dist } = pointToSegDistXZ(midX, midZ, vax, vaz, vbx, vbz);
            if (dist <= maxParDist) {
              isParallelANivel = true;
              break;
            }
          }
        }
      }

      // Check ground vehicular crossings under this segment
      for (let st = 0; st <= steps; st++) {
        const t = st / steps;
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        for (let ri = 0; ri < groundRoads.length; ri++) {
          const o = groundRoads[ri];
          if (o.isBridge || o.isTunnel || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
          if (selfOsmIds.has(o.osmId)) continue;
          const pad = o.halfW + 0.65;
          if (px < o.minX - pad || px > o.maxX + pad || pz < o.minZ - pad || pz > o.maxZ + pad) continue;
          for (let ok = 0; ok < o.xs.length - 1; ok++) {
            const oax = o.xs[ok];
            const oaz = o.zs[ok];
            const obx = o.xs[ok + 1];
            const obz = o.zs[ok + 1];
            const oLen = Math.hypot(obx - oax, obz - oaz);
            if (oLen < 0.05) continue;
            const { dist, qx, qz } = pointToSegDistXZ(px, pz, oax, oaz, obx, obz);
            if (dist > pad) continue;
            const crossSin = Math.abs(btx * ((obz - oaz) / oLen) - btz * ((obx - oax) / oLen));
            if (crossSin < 0.22) continue;

            const depEdges = depressedEdgesByOsm.get(o.osmId);
            const rawY = sampleFieldY(qx, qz, o.roadClass) + ROAD_SURFACE_LIFT_M;
            const depSample = depEdges && depEdges.length > 0
              ? projectOntoSolvedEdgeSample(qx, qz, depEdges, 2.5)
              : null;
            if (depSample && depSample.y < rawY - 0.5) {
              matchedOsmSet.add(o.osmId);
              if (depEdges) {
                for (let di = 0; di < depEdges.length; di++) matchedEdgeSet.add(depEdges[di]);
              }
            } else {
              hasNonDepressedVehicular = true;
            }
          }
        }
      }
    }
  }

  if (!hasNonDepressedVehicular && matchedOsmSet.size > 0) {
    return {
      keepNearGrade: true,
      reason: 'over_depressed_only',
      matchedDepressedOsmIds: Array.from(matchedOsmSet).sort((a, b) => a - b),
      matchedDepressedEdges: Array.from(matchedEdgeSet),
    };
  }
  if (isParallelANivel) {
    return {
      keepNearGrade: true,
      reason: 'parallel_a_nivel',
      matchedDepressedOsmIds: Array.from(matchedOsmSet).sort((a, b) => a - b),
      matchedDepressedEdges: Array.from(matchedEdgeSet),
    };
  }
  return {
    keepNearGrade: false,
    reason: 'none',
    matchedDepressedOsmIds: [],
    matchedDepressedEdges: [],
  };
}

/**
 * Solves ALL bridge groups in the provided world context in ascending layer order.
 * Supports up to BRIDGE_LAYER_CYCLE_MAX_ITERS (3) fixed-point passes if two groups mutually depend.
 */
export function solveBridgeGroupsInWorld(
  ctx: BridgeWorldContext,
  experimental = true
): Map<string, SolvedBridgeGroup> {
  return solveBridgeGroupsAndDepressedInternal(ctx, experimental).solvedGroups;
}

interface CachedWorldSolveEntry {
  experimental: boolean;
  tileSizeM: number;
  heightSpacingM: number;
  entries: Array<{ tile: TileData; heightsY: Float32Array; renderRoads: RenderRoad[]; renderRoadsLen: number; waterProfiles: TileWaterProfiles | null | undefined }>;
  result: {
    solvedGroups: Map<string, SolvedBridgeGroup>;
    depressedRes: ReturnType<typeof solveDepressedRoadsFromDecisions> | null;
    roundaboutElevations: RoundaboutRingElevation[];
  };
}

const worldSolveCache: CachedWorldSolveEntry[] = [];
const MAX_WORLD_SOLVE_CACHE = 16;

function solveBridgeGroupsAndDepressedInternal(
  ctx: BridgeWorldContext,
  experimental = true
): {
  solvedGroups: Map<string, SolvedBridgeGroup>;
  depressedRes: ReturnType<typeof solveDepressedRoadsFromDecisions> | null;
  roundaboutElevations: RoundaboutRingElevation[];
} {
  const tileEntries = Array.from(ctx.tiles.values()).sort((a, b) => a.key.localeCompare(b.key));
  for (let ci = worldSolveCache.length - 1; ci >= 0; ci--) {
    const c = worldSolveCache[ci];
    if (
      c.experimental !== experimental ||
      c.tileSizeM !== ctx.tileSizeM ||
      c.heightSpacingM !== ctx.heightSpacingM ||
      c.entries.length !== tileEntries.length
    ) {
      continue;
    }
    let match = true;
    for (let i = 0; i < tileEntries.length; i++) {
      const te = tileEntries[i];
      const ce = c.entries[i];
      if (
        te.tile !== ce.tile ||
        te.grid.heightsY !== ce.heightsY ||
        te.tile.renderRoads !== ce.renderRoads ||
        te.tile.renderRoads.length !== ce.renderRoadsLen ||
        te.waterProfiles !== ce.waterProfiles
      ) {
        match = false;
        break;
      }
    }
    if (match) {
      // Touch LRU position
      if (ci !== worldSolveCache.length - 1) {
        worldSolveCache.splice(ci, 1);
        worldSolveCache.push(c);
      }
      return c.result;
    }
  }

  const storeResult = (res: {
    solvedGroups: Map<string, SolvedBridgeGroup>;
    depressedRes: ReturnType<typeof solveDepressedRoadsFromDecisions> | null;
    roundaboutElevations: RoundaboutRingElevation[];
  }) => {
    if (worldSolveCache.length >= MAX_WORLD_SOLVE_CACHE) {
      worldSolveCache.shift();
    }
    worldSolveCache.push({
      experimental,
      tileSizeM: ctx.tileSizeM,
      heightSpacingM: ctx.heightSpacingM,
      entries: tileEntries.map((te) => ({
        tile: te.tile,
        heightsY: te.grid.heightsY,
        renderRoads: te.tile.renderRoads,
        renderRoadsLen: te.tile.renderRoads.length,
        waterProfiles: te.waterProfiles,
      })),
      result: res,
    });
    return res;
  };

  const { sampleTerrainY, sampleFieldY } = makeWorldTerrainSampler(ctx);
  const { allRoads, bridgeRoads, roadGrid, endpointGrid, railGrid, waterGrid } =
    buildWorldSegmentsAndObstacles(ctx, sampleTerrainY);
  const result = new Map<string, SolvedBridgeGroup>();
  const halfTileSizeM = ctx.tileSizeM * 0.5;
  const coverage = buildLoadedTileCoverage(ctx);

  // Experimental-only: compute grade-separation decisions & depressed-road world profiles
  // unconditionally (even when a tile/context has zero `bridge: true` roads).
  let desnivel: DesnivelAnalysisResult | null = null;
  let depressedRes: ReturnType<typeof solveDepressedRoadsFromDecisions> | null = null;
  let roundaboutElevations: RoundaboutRingElevation[] = [];
  if (experimental) {
    desnivel = computeDesnivelDecisions(collectDesnivelRoadInputsFromTiles(tileEntries));
    if (desnivel.crossings.length > 0) {
      roundaboutElevations = computeRoundaboutRingElevations(desnivel, sampleTerrainY);
      depressedRes = solveDepressedRoadsFromDecisions(desnivel, allRoads, sampleFieldY, {
        hasCoverageAt: coverage.hasAt,
        sampleTerrainY,
        roundaboutElevations,
      });
    }
  }

  if (bridgeRoads.length === 0) {
    return storeResult({ solvedGroups: result, depressedRes, roundaboutElevations });
  }

  const rawGroups = buildBridgeGroups(bridgeRoads, endpointGrid, sampleFieldY, sampleTerrainY, coverage, experimental);
  if (rawGroups.length === 0) {
    return storeResult({ solvedGroups: result, depressedRes, roundaboutElevations });
  }

  const desnivelOptsByGroup = new Array<{
    role: 'a_nivel' | 'sube' | 'hunde';
    offsetM: number;
    skipLowerOsmIds: ReadonlySet<number>;
    skipLowerCrossings?: ReadonlyArray<{ osmId: number; wx: number; wz: number; radiusM: number }>;
    depressedLookup: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>;
    depressedEdges: SolvedGroupEdge[];
    roundaboutRing?: RoundaboutRingElevation;
    allRoundaboutElevations?: ReadonlyArray<RoundaboutRingElevation>;
    nodeDecisions?: ReadonlyArray<{
      osmIds: number[];
      role: 'a_nivel' | 'sube' | 'hunde';
      offsetM: number;
      bboxMinX: number;
      bboxMaxX: number;
      bboxMinZ: number;
      bboxMaxZ: number;
    }>;
    hasMixedRoles?: boolean;
  } | undefined>(rawGroups.length);

  if (experimental && desnivel && desnivel.crossings.length > 0 && depressedRes) {
    for (let i = 0; i < rawGroups.length; i++) {
      const rg = rawGroups[i];
      let gMinX = Infinity, gMaxX = -Infinity, gMinZ = Infinity, gMaxZ = -Infinity;
      for (let si = 0; si < rg.bridgeSegs.length; si++) {
        const s = rg.bridgeSegs[si];
          if (s.minX < gMinX) gMinX = s.minX;
          if (s.maxX > gMaxX) gMaxX = s.maxX;
          if (s.minZ < gMinZ) gMinZ = s.minZ;
          if (s.maxZ > gMaxZ) gMaxZ = s.maxZ;
        }
        const matchedNodes: DesnivelAnalysisResult['nodes'][number][] = [];
        for (let ni = 0; ni < desnivel.nodes.length; ni++) {
          const nd = desnivel.nodes[ni];
          if (!nd.isBridgeSpan) continue;
          if (
            nd.bboxMaxX + 2.0 < gMinX || nd.bboxMinX - 2.0 > gMaxX ||
            nd.bboxMaxZ + 2.0 < gMinZ || nd.bboxMinZ - 2.0 > gMaxZ
          ) {
            continue;
          }
          if (!rg.osmIds.some((id) => nd.osmIds.includes(id))) continue;
          matchedNodes.push(nd);
        }
        if (matchedNodes.length === 0) continue;

        let countANivel = 0;
        let countSube = 0;
        let countHunde = 0;
        for (let mi = 0; mi < matchedNodes.length; mi++) {
          const r = matchedNodes[mi].role;
          if (r === 'a_nivel') countANivel++;
          else if (r === 'sube') countSube++;
          else if (r === 'hunde') countHunde++;
        }
        const hasMixedRoles =
          (countANivel > 0 ? 1 : 0) + (countSube > 0 ? 1 : 0) + (countHunde > 0 ? 1 : 0) > 1;
        // Preserve `a_nivel` when a group mixes distinct roles instead of blindly promoting all nodes to `sube`.
        const role: 'a_nivel' | 'sube' | 'hunde' =
          countANivel > 0 && countSube > 0
            ? countSube > countANivel
              ? 'sube'
              : 'a_nivel'
            : countSube > 0
              ? 'sube'
              : countHunde > 0
                ? 'hunde'
                : 'a_nivel';
        let offsetM = 0;
        let offsetInit = false;
        for (let mi = 0; mi < matchedNodes.length; mi++) {
          if (matchedNodes[mi].role !== role) continue;
          if (!offsetInit || matchedNodes[mi].offsetM > offsetM) {
            offsetM = matchedNodes[mi].offsetM;
            offsetInit = true;
          }
        }
        const nodeDecisions = matchedNodes.map((nd) => ({
          osmIds: nd.osmIds,
          role: nd.role,
          offsetM: nd.offsetM,
          bboxMinX: nd.bboxMinX,
          bboxMaxX: nd.bboxMaxX,
          bboxMinZ: nd.bboxMinZ,
          bboxMaxZ: nd.bboxMaxZ,
        }));

        const aNivelKeys = new Set<string>();
        for (let mi = 0; mi < matchedNodes.length; mi++) {
          if (matchedNodes[mi].role === 'a_nivel') aNivelKeys.add(matchedNodes[mi].key);
        }
        const skipLowerOsmIds = new Set<number>();
        const skipLowerCrossings: Array<{ osmId: number; wx: number; wz: number; radiusM: number }> = [];
        if (aNivelKeys.size > 0) {
          for (let ci = 0; ci < desnivel.crossings.length; ci++) {
            const c = desnivel.crossings[ci];
            if (
              aNivelKeys.has(c.upperKey) &&
              (c.mode === 'deprimido' || c.mode === 'tunel_o_capa_neg')
            ) {
              for (let li = 0; li < c.lowerOsmIds.length; li++) {
                skipLowerCrossings.push({
                  osmId: c.lowerOsmIds[li],
                  wx: c.wx,
                  wz: c.wz,
                  radiusM: 16.0,
                });
              }
            }
          }
        }

        const depEdgeSet = new Set<SolvedGroupEdge>();
        for (let oi = 0; oi < rg.osmIds.length; oi++) {
          const list = depressedRes.edgesByUpperOsmId.get(rg.osmIds[oi]);
          if (!list) continue;
          for (let ei = 0; ei < list.length; ei++) depEdgeSet.add(list[ei]);
        }

        let roundaboutRing: RoundaboutRingElevation | undefined;
        if ((role === 'a_nivel' || countANivel > 0) && roundaboutElevations.length > 0 && rg.bridgeSegs.length > 0) {
          for (let bi = 0; bi < rg.bridgeSegs.length && !roundaboutRing; bi++) {
            const bs = rg.bridgeSegs[bi];
            const midK = bs.xs.length >> 1;
            roundaboutRing = findRoundaboutRingAtPoint(
              roundaboutElevations,
              bs.xs[midK],
              bs.zs[midK],
              bs.osmId,
              4.5
            ) ?? undefined;
          }
        }

        desnivelOptsByGroup[i] = {
          role,
          offsetM,
          skipLowerOsmIds,
          skipLowerCrossings,
          depressedLookup: depressedRes.edgesByOsmId,
          depressedEdges: Array.from(depEdgeSet),
          ...(roundaboutRing ? { roundaboutRing } : {}),
          ...(roundaboutElevations.length > 0 ? { allRoundaboutElevations: roundaboutElevations } : {}),
          ...(hasMixedRoles ? { nodeDecisions, hasMixedRoles: true } : {}),
        };
      }

      // Experimental rule: pedestrian/cycle bridges (roadClass 5) whose ONLY vehicular
      // ground crossings are already depressed (`hunde`/`deprimido`) or that run parallel
      // to an `a_nivel` vehicular bridge stay near grade and verify clearance against the
      // solved trench height instead of jumping +5.65 m above un-excavated terrain.
      if (depressedRes.edgesByOsmId.size > 0) {
        const aNivelBridgeSegs: RawBridgeGroup['bridgeSegs'][number][] = [];
        const aNivelAbutmentOsmIds = new Set<number>();
        for (let i = 0; i < rawGroups.length; i++) {
          if (desnivelOptsByGroup[i]?.role === 'a_nivel') {
            for (let si = 0; si < rawGroups[i].bridgeSegs.length; si++) {
              aNivelBridgeSegs.push(rawGroups[i].bridgeSegs[si]);
            }
            rawGroups[i].abutmentOsmIds.forEach((oid) => aNivelAbutmentOsmIds.add(oid));
          }
        }
        const pedRoadScratch: WorldRoadSeg[] = [];
        const pedRailScratch: WorldRailSeg[] = [];
        for (let i = 0; i < rawGroups.length; i++) {
          if (desnivelOptsByGroup[i]) continue;
          const rg = rawGroups[i];
          if (!rg.bridgeSegs.every((s) => s.roadClass > MAX_VEHICULAR_ROAD_CLASS)) continue;
          let gMinX = Infinity, gMaxX = -Infinity, gMinZ = Infinity, gMaxZ = -Infinity;
          for (let si = 0; si < rg.bridgeSegs.length; si++) {
            const s = rg.bridgeSegs[si];
            if (s.minX < gMinX) gMinX = s.minX;
            if (s.maxX > gMaxX) gMaxX = s.maxX;
            if (s.minZ < gMinZ) gMinZ = s.minZ;
            if (s.maxZ > gMaxZ) gMaxZ = s.maxZ;
          }
          const nearRoadsSet = new Set<WorldRoadSeg>();
          const pad = 16.0;
          roadGrid.query((gMinX + gMaxX) * 0.5, (gMinZ + gMaxZ) * 0.5, Math.hypot(gMaxX - gMinX, gMaxZ - gMinZ) * 0.5 + pad, pedRoadScratch);
          for (let ri = 0; ri < pedRoadScratch.length; ri++) nearRoadsSet.add(pedRoadScratch[ri]);
          railGrid.query((gMinX + gMaxX) * 0.5, (gMinZ + gMaxZ) * 0.5, Math.hypot(gMaxX - gMinX, gMaxZ - gMinZ) * 0.5 + 8.0, pedRailScratch);
          let hasRail = false;
          for (let ri = 0; ri < pedRailScratch.length && !hasRail; ri++) {
            const rl = pedRailScratch[ri];
            if (rl.isTunnel) continue;
            for (let si = 0; si < rg.bridgeSegs.length && !hasRail; si++) {
              const bs = rg.bridgeSegs[si];
              for (let k = 0; k < bs.xs.length - 1; k++) {
                const { dist } = pointToSegDistXZ(
                  (bs.xs[k] + bs.xs[k + 1]) * 0.5,
                  (bs.zs[k] + bs.zs[k + 1]) * 0.5,
                  rl.ax, rl.az, rl.bx, rl.bz
                );
                if (dist <= 2.2 + Math.hypot(bs.xs[k + 1] - bs.xs[k], bs.zs[k + 1] - bs.zs[k]) * 0.5) {
                  hasRail = true;
                  break;
                }
              }
            }
          }
          const pedCls = classifyPedestrianOverTrenchOrANivel({
            bridgeSegs: rg.bridgeSegs,
            selfOsmIds: new Set(rg.osmIds),
            groundRoads: Array.from(nearRoadsSet),
            depressedEdgesByOsm: depressedRes.edgesByOsmId,
            aNivelBridgeSegs,
            sampleFieldY,
            hasRailCrossing: hasRail,
          });
          if (pedCls.keepNearGrade) {
            const skipLowerOsmIds = new Set<number>();
            if (pedCls.reason === 'parallel_a_nivel') {
              aNivelAbutmentOsmIds.forEach((oid) => skipLowerOsmIds.add(oid));
            }
            desnivelOptsByGroup[i] = {
              role: 'a_nivel',
              offsetM: 0,
              skipLowerOsmIds,
              depressedLookup: depressedRes.edgesByOsmId,
              depressedEdges: pedCls.matchedDepressedEdges,
            };
          }
        }
      }
  }

  const hasDesnivel = Boolean(experimental && desnivel && desnivel.crossings.length > 0);
  const groupFingerprints = new Array<string>(rawGroups.length);
  for (let i = 0; i < rawGroups.length; i++) {
    let fp = computeRawGroupFingerprint(rawGroups[i], tileEntries, halfTileSizeM);
    if (hasDesnivel) {
      const opts = desnivelOptsByGroup[i];
      if (opts && opts.depressedEdges.length > 0) {
        let dMinX = Infinity, dMaxX = -Infinity, dMinZ = Infinity, dMaxZ = -Infinity;
        for (let ei = 0; ei < opts.depressedEdges.length; ei++) {
          const e = opts.depressedEdges[ei];
          for (let k = 0; k < e.xs.length; k++) {
            const x = e.xs[k];
            const z = e.zs[k];
            if (x < dMinX) dMinX = x;
            if (x > dMaxX) dMaxX = x;
            if (z < dMinZ) dMinZ = z;
            if (z > dMaxZ) dMaxZ = z;
          }
        }
        const extraKeys = new Set<string>(fp === 'empty' ? [] : fp.split(','));
        for (let ti = 0; ti < tileEntries.length; ti++) {
          const te = tileEntries[ti];
          if (
            te.centerX + halfTileSizeM >= dMinX - BRIDGE_TILE_MARGIN_M &&
            te.centerX - halfTileSizeM <= dMaxX + BRIDGE_TILE_MARGIN_M &&
            te.centerZ + halfTileSizeM >= dMinZ - BRIDGE_TILE_MARGIN_M &&
            te.centerZ - halfTileSizeM <= dMaxZ + BRIDGE_TILE_MARGIN_M
          ) {
            extraKeys.add(te.key);
          }
        }
        fp = extraKeys.size > 0 ? Array.from(extraKeys).sort().join(',') : fp;
      }
      fp = `${fp}:d2`;
    }
    groupFingerprints[i] = fp;
  }

  // Per-group cache lookup (shared across neighboring tiles & workers via group-local fingerprint)
  const cacheKeyFor = (k: string) => (experimental ? `exp:${k}` : k);
  const cache = ctx.groupCache;
  const cachedByKey = new Map<string, SolvedBridgeGroup>();
  let allCached = Boolean(cache);
  if (cache) {
    for (let i = 0; i < rawGroups.length; i++) {
      const g = cache.get(cacheKeyFor(rawGroups[i].groupKey));
      if (g && g.fingerprint === groupFingerprints[i]) {
        cachedByKey.set(g.groupKey, g);
      } else {
        allCached = false;
      }
    }
  }
  if (allCached && cache) {
    for (let i = 0; i < rawGroups.length; i++) {
      const ck = cacheKeyFor(rawGroups[i].groupKey);
      const g = cachedByKey.get(rawGroups[i].groupKey)!;
      // Refresh LRU position
      cache.delete(ck);
      cache.set(ck, g);
      result.set(g.groupKey, g);
    }
    return storeResult({ solvedGroups: result, depressedRes, roundaboutElevations });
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
        endpointGrid,
        railGrid,
        waterGrid,
        lowerGroups,
        sampleFieldY,
        sampleTerrainY,
        prevAccessLookup,
        coverage,
        experimental,
        desnivelOptsByGroup[i]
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
      const ck = cacheKeyFor(sg.groupKey);
      cache.delete(ck);
      cache.set(ck, sg);
      while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
        const firstKey = cache.keys().next().value;
        if (firstKey === undefined) break;
        cache.delete(firstKey);
      }
    }
    if (!wasCached && ctx.outNewlySolved && !experimental) {
      ctx.outNewlySolved.push(sg);
    }
  }

  return storeResult({ solvedGroups: result, depressedRes, roundaboutElevations });
}

// ============================================================================
// Pillar obstacle checking (never on road, sidewalk, rail, or waterway)
// ============================================================================

interface PillarBlockHit {
  blocked: boolean;
  /** Minimum lateral clearance distance required from the closest blocking road centerline, if hit by a road. */
  straddleHalfDist?: number;
}

function checkPillarSpotBlocked(
  px: number,
  pz: number,
  pHalfW: number,
  deckY: number,
  selfOsm: number,
  roadObstacles: ReadonlyArray<SmartPillarRoadObstacle>,
  rail: ReadonlyArray<TileRail>,
  water: ReadonlyArray<TileWater>
): PillarBlockHit {
  const pad = pHalfW + 0.55;
  let maxStraddleDist: number | undefined;
  let hitRoad = false;

  for (let i = 0; i < roadObstacles.length; i++) {
    const o = roadObstacles[i];
    if (o.tunnel || o.roadClass > MAX_VEHICULAR_ROAD_CLASS || o.points.length < 2) continue;
    if (o.osmId === selfOsm) continue;
    const defaultSw = o.roadClass >= 0 && o.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M : 0;
    const swLeft = o.sidewalkLeft === false ? 0 : o.sidewalkLeft === true ? BRIDGE_SIDEWALK_WIDTH_M : defaultSw;
    const swRight = o.sidewalkRight === false ? 0 : o.sidewalkRight === true ? BRIDGE_SIDEWALK_WIDTH_M : defaultSw;
    const swW = Math.max(swLeft, swRight);
    const thresh = o.halfW + swW + pad;

    for (let k = 0; k < o.points.length - 1; k++) {
      const p0 = o.points[k];
      const p1 = o.points[k + 1];
      const seg = pointToSegDistXZ(px, pz, p0.x, p0.z, p1.x, p1.z);
      if (seg.dist > thresh) continue;
      // Never drop a column through or onto a LOWER bridge deck underneath us.
      // Only ignore another bridge if it is at roughly the same height or strictly above our deck.
      if (o.isBridge) {
        const otherDeckY = p0.y * (1 - seg.t) + p1.y * seg.t;
        if (otherDeckY >= deckY - 1.5) continue;
      }
      hitRoad = true;
      const needed = thresh - seg.dist + 0.6;
      if (maxStraddleDist === undefined || needed > maxStraddleDist) {
        maxStraddleDist = needed;
      }
    }
  }
  if (hitRoad) {
    return { blocked: true, straddleHalfDist: maxStraddleDist };
  }

  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= pad + 1.8) {
        return { blocked: true, straddleHalfDist: pad + 3.0 };
      }
    }
  }
  // Never place a pillar in ANY waterway (polygon river or linear stream/quebrada)
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    if (w.isPolygon) {
      if (pointInWaterPolyXZ(px, pz, w.ptsDm, 0, 0)) return { blocked: true };
      continue;
    }
    const widthM = Math.max(2.4, w.widthDm * 0.1);
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= widthM * 0.5 + pad) {
        return { blocked: true, straddleHalfDist: widthM * 0.5 + pad + 1.2 };
      }
    }
  }
  return { blocked: false };
}

/**
 * Pure, deterministic bridge pillar placement solver inspired by Cities: Skylines.
 * Calculates support columns that reach down to the terrain underneath floating spans
 * while guaranteeing no column is ever placed on top of ground roads, sidewalks,
 * lower bridges, railways, or waterways.
 */
export function computeSmartBridgePillars(
  points: ReadonlyArray<{ x: number; z: number; y: number }>,
  halfW: number,
  selfOsmId: number,
  sampleTerrainY: (x: number, z: number) => number,
  obstacles: {
    roads: ReadonlyArray<SmartPillarRoadObstacle>;
    rail?: ReadonlyArray<TileRail>;
    water?: ReadonlyArray<TileWater>;
  },
  options?: {
    minSpanM?: number;
    minHeightM?: number;
    spacingM?: number;
    spacingMinM?: number;
    spacingMaxM?: number;
    allowShortFloatingSpan?: boolean;
    effectiveSpanM?: number;
  }
): SmartBridgePillarsResult {
  const pillars: BridgePillarSpec[] = [];
  if (points.length < 2) return { pillars, shiftedCount: 0, skippedCount: 0 };

  const dists = new Float32Array(points.length);
  for (let i = 1; i < points.length; i++) {
    dists[i] = dists[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  }
  const totalSpan = dists[points.length - 1];
  const minSpanM = options?.minSpanM ?? BRIDGE_PILLAR_MIN_SPAN_M;
  const minHeightM = options?.minHeightM ?? BRIDGE_PILLAR_MIN_HEIGHT_M;
  const spacingM = options?.spacingM ?? BRIDGE_PILLAR_SPACING_M;
  const spacingMinM = options?.spacingMinM ?? BRIDGE_PILLAR_SPACING_MIN_M;
  const spacingMaxM = options?.spacingMaxM ?? BRIDGE_PILLAR_SPACING_MAX_M;
  const allowShort = options?.allowShortFloatingSpan ?? false;
  const effectiveSpan = Math.max(totalSpan, options?.effectiveSpanM ?? totalSpan);

  const rail = obstacles.rail ?? [];
  const water = obstacles.water ?? [];
  const pHalfW = Math.min(1.4, Math.max(0.55, halfW * 0.35));

  if (totalSpan < 4.0) return { pillars, shiftedCount: 0, skippedCount: 0 };
  if (!allowShort && effectiveSpan <= minSpanM) return { pillars, shiftedCount: 0, skippedCount: 0 };
  if (allowShort && effectiveSpan < 8.0) return { pillars, shiftedCount: 0, skippedCount: 0 };

  // Build candidate station arc-lengths
  const targets: number[] = [];
  if (totalSpan <= spacingMinM * 1.15) {
    // Short floating viaduct (8-23 m): place a centered support (or 2 supports if >= 18 m)
    if (allowShort) {
      if (totalSpan >= 18.0) {
        targets.push(totalSpan * 0.33, totalSpan * 0.67);
      } else {
        targets.push(totalSpan * 0.5);
      }
    } else {
      const pillarCount = Math.max(1, Math.floor(totalSpan / spacingM));
      const stepDist = Math.max(spacingMinM, Math.min(spacingMaxM, totalSpan / (pillarCount + 1)));
      for (let s = stepDist; s <= totalSpan - 8.0; s += stepDist) {
        targets.push(s);
      }
    }
  } else {
    const pillarCount = Math.max(1, Math.floor(totalSpan / spacingM) - (totalSpan < 30 ? 0 : 1));
    const stepDist = Math.max(spacingMinM, Math.min(spacingMaxM, totalSpan / (pillarCount + 1)));
    const endMargin = allowShort ? Math.min(7.5, totalSpan * 0.16) : 8.0;
    for (let s = stepDist; s <= totalSpan - endMargin; s += stepDist) {
      targets.push(s);
    }
  }

  if (targets.length === 0) return { pillars, shiftedCount: 0, skippedCount: 0 };

  const sampleAtDist = (s: number) => {
    const clamped = Math.max(0, Math.min(totalSpan, s));
    let segK = 0;
    while (segK < points.length - 2 && dists[segK + 1] < clamped) segK++;
    const s0 = dists[segK];
    const s1 = dists[segK + 1];
    const t = s1 > s0 + 1e-5 ? (clamped - s0) / (s1 - s0) : 0;
    const p0 = points[segK];
    const p1 = points[segK + 1];
    const cx = p0.x * (1 - t) + p1.x * t;
    const cz = p0.z * (1 - t) + p1.z * t;
    const deckY = p0.y * (1 - t) + p1.y * t;
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const segLen = Math.hypot(dx, dz) || 1;
    return { cx, cz, deckY, tx: dx / segLen, tz: dz / segLen, perpX: -dz / segLen, perpZ: dx / segLen };
  };

  const tooCloseToExisting = (px: number, pz: number, minGapM = 8.0): boolean => {
    for (let i = 0; i < pillars.length; i++) {
      if (Math.hypot(pillars[i].x - px, pillars[i].z - pz) < minGapM) return true;
    }
    return false;
  };

  let shiftedCount = 0;
  let skippedCount = 0;

  for (let ti = 0; ti < targets.length; ti++) {
    const targetS = targets[ti];
    const st = sampleAtDist(targetS);
    const centerGroundY = sampleTerrainY(st.cx, st.cz);
    if (st.deckY - centerGroundY <= minHeightM) {
      // Deck sits close to terrain here — no pillar needed
      continue;
    }

    const centerHit = checkPillarSpotBlocked(st.cx, st.cz, pHalfW, st.deckY, selfOsmId, obstacles.roads, rail, water);
    if (!centerHit.blocked) {
      pillars.push({ x: st.cx, z: st.cz, deckY: st.deckY, groundY: centerGroundY, halfW: pHalfW, shifted: false });
      continue;
    }

    let placed = false;
    // Build dynamic lateral offsets including exact straddling clearance outside the blocking road/waterway
    const latOffsets: number[] = [halfW * 0.85, -halfW * 0.85, halfW * 1.15, -halfW * 1.15];
    if (centerHit.straddleHalfDist !== undefined && centerHit.straddleHalfDist > halfW * 1.15) {
      const sDist = Math.min(halfW + 6.5, centerHit.straddleHalfDist);
      latOffsets.push(sDist, -sDist);
    }

    for (let oi = 0; oi < latOffsets.length; oi++) {
      const px = st.cx + st.perpX * latOffsets[oi];
      const pz = st.cz + st.perpZ * latOffsets[oi];
      if (tooCloseToExisting(px, pz)) continue;
      const groundY = sampleTerrainY(px, pz);
      if (st.deckY - groundY <= minHeightM) continue;
      if (!checkPillarSpotBlocked(px, pz, pHalfW, st.deckY, selfOsmId, obstacles.roads, rail, water).blocked) {
        pillars.push({ x: px, z: pz, deckY: st.deckY, groundY, halfW: pHalfW, shifted: true });
        shiftedCount++;
        placed = true;
        break;
      }
    }

    // Try wider longitudinal shifts along the span while respecting abutment & neighbor-pillar spacing
    if (!placed) {
      const longMargin = allowShort ? 2.5 : 5.0;
      const shifts = [-3.0, 3.0, -6.0, 6.0, -9.0, 9.0, -12.0, 12.0];
      for (const ls of shifts) {
        const sCand = targetS + ls;
        if (sCand < longMargin || sCand > totalSpan - longMargin) continue;
        const sc = sampleAtDist(sCand);
        if (tooCloseToExisting(sc.cx, sc.cz)) continue;
        const groundY = sampleTerrainY(sc.cx, sc.cz);
        if (sc.deckY - groundY <= minHeightM) continue;
        const hit = checkPillarSpotBlocked(sc.cx, sc.cz, pHalfW, sc.deckY, selfOsmId, obstacles.roads, rail, water);
        if (!hit.blocked) {
          pillars.push({ x: sc.cx, z: sc.cz, deckY: sc.deckY, groundY, halfW: pHalfW, shifted: true });
          shiftedCount++;
          placed = true;
          break;
        }
        // Combined longitudinal + lateral offset for wide diagonal crossings
        for (const lo of [halfW * 1.1, -halfW * 1.1]) {
          const px = sc.cx + sc.perpX * lo;
          const pz = sc.cz + sc.perpZ * lo;
          if (tooCloseToExisting(px, pz)) continue;
          const gy = sampleTerrainY(px, pz);
          if (sc.deckY - gy <= minHeightM) continue;
          if (!checkPillarSpotBlocked(px, pz, pHalfW, sc.deckY, selfOsmId, obstacles.roads, rail, water).blocked) {
            pillars.push({ x: px, z: pz, deckY: sc.deckY, groundY: gy, halfW: pHalfW, shifted: true });
            shiftedCount++;
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
    }

    if (!placed) skippedCount++;
  }

  return { pillars, shiftedCount, skippedCount };
}

// ============================================================================
// Binding solved world groups onto a tile's local ConformedRoadProfile[]
// ============================================================================

function projectOntoSolvedEdgeSampleInto(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge>,
  maxDistM: number,
  out: { y: number; groundY: number }
): boolean {
  let bestDistSq = maxDistM * maxDistM;
  let bestFound = false;
  let bestY = 0;
  let bestGroundY = 0;
  const minPx = wx - maxDistM;
  const maxPx = wx + maxDistM;
  const minPz = wz - maxDistM;
  const maxPz = wz + maxDistM;
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    const groundYs = e.groundYs;
    for (let k = 0; k < xs.length - 1; k++) {
      const ax = xs[k];
      const bx = xs[k + 1];
      if ((ax < minPx && bx < minPx) || (ax > maxPx && bx > maxPx)) continue;
      const az = zs[k];
      const bz = zs[k + 1];
      if ((az < minPz && bz < minPz) || (az > maxPz && bz > maxPz)) continue;
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-10 ? ((wx - ax) * vx + (wz - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = wx - (ax + vx * t);
      const dz = wz - (az + vz * t);
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestDistSq) {
        bestDistSq = d2;
        bestFound = true;
        bestY = ys[k] * (1 - t) + ys[k + 1] * t;
        bestGroundY = groundYs[k] * (1 - t) + groundYs[k + 1] * t;
      }
    }
  }
  if (!bestFound) return false;
  out.y = bestY;
  out.groundY = bestGroundY;
  return true;
}

function projectOntoSolvedEdgeSample(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge>,
  maxDistM = 2.0
): { y: number; groundY: number } | null {
  const out = { y: 0, groundY: 0 };
  return projectOntoSolvedEdgeSampleInto(wx, wz, edges, maxDistM, out) ? out : null;
}

function projectOntoSolvedEdge(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge>,
  maxDistM = 2.0
): number | null {
  const s = projectOntoSolvedEdgeSample(wx, wz, edges, maxDistM);
  return s ? s.y : null;
}

const appliedUnderpassDrops = new WeakMap<ConformedRoadProfile, Float32Array>();

/**
 * Re-locks bridge deck and connected local access road endpoints to identical XYZ/elevation
 * after post-lift or border-snapping passes so I8 stays <= 1 cm across the entire abutment seam.
 */
export function relockBridgeAbutmentSeams(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  tileSizeM?: number,
  skipProfiles?: ReadonlySet<number>,
  experimental = true
): void {
  const half = tileSizeM ? tileSizeM * 0.5 : Infinity;
  const findLocalAccess = (lx: number, lz: number, bridgeIdx: number) => {
    const bp = profiles[bridgeIdx];
    const isVehicularBridge = bp.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;
    const isBorderCut = Math.abs(lx) >= half - 1.0 || Math.abs(lz) >= half - 1.0;
    let bestD = 1.5;
    let best: { idx: number; endIdx: number; y: number } | null = null;
    for (let j = 0; j < profiles.length; j++) {
      if (j === bridgeIdx) continue;
      if (skipProfiles && skipProfiles.has(j)) continue;
      const o = profiles[j];
      if (o.isBridge || o.road.tunnel || o.count < 2) continue;
      const isVehicularO = o.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;
      if (isVehicularBridge !== isVehicularO) continue;
      if (isBorderCut && o.road.osmId !== bp.road.osmId) continue;
      const d0 = Math.hypot(o.xs[0] - lx, o.zs[0] - lz);
      if (d0 <= bestD) {
        bestD = d0;
        best = { idx: j, endIdx: 0, y: o.ys[0] };
      }
      const ol = o.count - 1;
      const d1 = Math.hypot(o.xs[ol] - lx, o.zs[ol] - lz);
      if (d1 <= bestD) {
        bestD = d1;
        best = { idx: j, endIdx: ol, y: o.ys[ol] };
      }
    }
    return best;
  };

  for (let i = 0; i < profiles.length; i++) {
    const bp = profiles[i];
    if (!bp.isBridge || bp.count < 2) continue;
    const bind = bindings[i];
    const last = bp.count - 1;
    let bpChanged = false;
    const lock = (endIdx: number) => {
      const isStart = endIdx === 0;
      const junc = isStart ? bind?.startJunction : bind?.endJunction;
      const leg = isStart ? bind?.startLeg : bind?.endLeg;
      const acc = findLocalAccess(bp.xs[endIdx], bp.zs[endIdx], i);
      if (acc) {
        const seamY = bp.ys[endIdx];
        if (bp.leftYs[endIdx] !== seamY || bp.rightYs[endIdx] !== seamY) {
          bp.leftYs[endIdx] = seamY;
          bp.rightYs[endIdx] = seamY;
          bpChanged = true;
        }
        const ap = profiles[acc.idx];
        const ae = acc.endIdx;
        const bx = bp.xs[endIdx];
        const bz = bp.zs[endIdx];
        // Align access endpoint XZ and lateral edge direction with the bridge abutment seam
        // so oblique bridge-to-road bends have 0.000 m vertical step and 0.000 m horizontal gap.
        const bpx = bp.perpX[endIdx];
        const bpz = bp.perpZ[endIdx];
        const apx = ap.perpX[ae];
        const apz = ap.perpZ[ae];
        const dotPerp = bpx * apx + bpz * apz;
        const absDotPerp = Math.abs(dotPerp);
        const sign = dotPerp >= 0 ? 1 : -1;
        const isCollinearJoin = absDotPerp >= 0.85;
        // Never twist a ground road's end ribbon sideways onto an angled bridge or yank it into a vertical cliff.
        if (!isCollinearJoin) {
          const apBind = bindings[acc.idx];
          const apBoundToJunc = ae === 0 ? Boolean(apBind?.startJunction && apBind?.startLeg) : Boolean(apBind?.endJunction && apBind?.endLeg);
          const dy = seamY - ap.ys[ae];
          if (!apBoundToJunc && Math.abs(dy) > 0.02 && Math.abs(dy) <= 3.5) {
            const blendLen = 12.0;
            const endDist = ap.dists[ae];
            const isApStart = ae === 0;
            const apLast = ap.count - 1;
            for (let k = 0; k <= apLast; k++) {
              const sIdx = isApStart ? k : apLast - k;
              const distFromEnd = Math.abs(ap.dists[sIdx] - endDist);
              if (distFromEnd > blendLen) break;
              const t = 1 - distFromEnd / blendLen;
              const w = t * t * (3 - 2 * t);
              const delta = dy * w;
              ap.ys[sIdx] += delta;
              ap.leftYs[sIdx] += delta;
              ap.rightYs[sIdx] += delta;
            }
            recomputeNormals(ap);
          }
          return;
        }
        const alignedPx = bpx * sign;
        const alignedPz = bpz * sign;
        const useExactOffsets = Math.abs(ap.halfW - bp.halfW) <= 0.15;
        const targetLOX = useExactOffsets ? (sign > 0 ? bp.lOffX[endIdx] : bp.rOffX[endIdx]) : alignedPx * ap.halfW;
        const targetLOZ = useExactOffsets ? (sign > 0 ? bp.lOffZ[endIdx] : bp.rOffZ[endIdx]) : alignedPz * ap.halfW;
        const targetROX = useExactOffsets ? (sign > 0 ? bp.rOffX[endIdx] : bp.lOffX[endIdx]) : -alignedPx * ap.halfW;
        const targetROZ = useExactOffsets ? (sign > 0 ? bp.rOffZ[endIdx] : bp.lOffZ[endIdx]) : -alignedPz * ap.halfW;
        // Skip pulling the endpoint off a junction cut if the access endpoint is already bound to that junction
        const apBind = bindings[acc.idx];
        const apBoundToJunc = ae === 0 ? Boolean(apBind?.startJunction && apBind?.startLeg) : Boolean(apBind?.endJunction && apBind?.endLeg);
        const xzChanged =
          !apBoundToJunc &&
          (Math.abs(ap.xs[ae] - bx) > 0.002 ||
            Math.abs(ap.zs[ae] - bz) > 0.002 ||
            Math.abs(ap.lOffX[ae] - targetLOX) > 0.005 ||
            Math.abs(ap.lOffZ[ae] - targetLOZ) > 0.005 ||
            Math.abs(ap.rOffX[ae] - targetROX) > 0.005 ||
            Math.abs(ap.rOffZ[ae] - targetROZ) > 0.005);
        const yChanged =
          Math.abs(ap.ys[ae] - seamY) > 0.001 ||
          Math.abs(ap.leftYs[ae] - seamY) > 0.001 ||
          Math.abs(ap.rightYs[ae] - seamY) > 0.001;
        if (xzChanged || yChanged) {
          if (!apBoundToJunc) {
            ap.xs[ae] = bx;
            ap.zs[ae] = bz;
            ap.lOffX[ae] = targetLOX;
            ap.lOffZ[ae] = targetLOZ;
            ap.rOffX[ae] = targetROX;
            ap.rOffZ[ae] = targetROZ;
            ap.perpX[ae] = alignedPx;
            ap.perpZ[ae] = alignedPz;
          }
          const prevY = ap.ys[ae];
          ap.ys[ae] = seamY;
          ap.leftYs[ae] = seamY;
          ap.rightYs[ae] = seamY;
          const dy = seamY - prevY;
          if (dy > 0.15 && ap.count > 2) {
            const isApStart = ae === 0;
            const endDist = ap.dists[ae];
            const apLast = ap.count - 1;
            for (let k = 1; k < apLast; k++) {
              const sIdx = isApStart ? k : apLast - k;
              const distFromEnd = Math.abs(ap.dists[sIdx] - endDist);
              const floorY = seamY - distFromEnd * BRIDGE_APPROACH_RELAXED_SLOPE;
              if (ap.ys[sIdx] < floorY) {
                const lift = floorY - ap.ys[sIdx];
                ap.ys[sIdx] = floorY;
                ap.leftYs[sIdx] += lift;
                ap.rightYs[sIdx] += lift;
              } else {
                break;
              }
            }
          }
          recomputeNormals(ap);
        }
        return;
      }
      if (junc && leg) {
        const jY = evalJunctionSurfaceY(junc, bp.xs[endIdx], bp.zs[endIdx]);
        if (Math.abs(bp.ys[endIdx] - jY) <= 0.5) {
          bp.ys[endIdx] = jY;
          if (experimental) {
            bp.leftYs[endIdx] = evalJunctionSurfaceY(
              junc,
              bp.xs[endIdx] + bp.lOffX[endIdx],
              bp.zs[endIdx] + bp.lOffZ[endIdx]
            );
            bp.rightYs[endIdx] = evalJunctionSurfaceY(
              junc,
              bp.xs[endIdx] + bp.rOffX[endIdx],
              bp.zs[endIdx] + bp.rOffZ[endIdx]
            );
          } else {
            bp.leftYs[endIdx] = jY;
            bp.rightYs[endIdx] = jY;
          }
          bpChanged = true;
        }
      }
    };
    lock(0);
    lock(last);
    if (bpChanged) recomputeNormals(bp);
  }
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
  currentTile?: TileData | null,
  experimental = true
): BridgeSolveResult {
  // Junctions directly at bridge/ramp abutments are synced after solving below.

  const pillarsByProfile = new Map<number, BridgePillarSpec[]>();
  const justifiedHighBridge = new Set<number>();
  const modifiedAccessProfiles = new Set<number>();
  const aNivelModifiedProfiles = new Set<number>();
  const depressedProfiles = new Set<number>();
  const raisedJunctionIds = new Set<string>();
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

  const worldSolve = solveBridgeGroupsAndDepressedInternal(ctx, experimental);
  const solvedGroups = worldSolve.solvedGroups;
  const worldDepressedRes = worldSolve.depressedRes;
  if (solvedGroups.size === 0 && !(experimental && worldDepressedRes && worldDepressedRes.edges.length > 0)) {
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

  // 1. Collect underpass depressions from all solved groups (step iii)
  const underpassDepsByOsm = new Map<number, UnderpassDepression[]>();
  solvedGroups.forEach((sg) => {
    if (!sg.underpassDepressions) return;
    for (let i = 0; i < sg.underpassDepressions.length; i++) {
      const dep = sg.underpassDepressions[i];
      let arr = underpassDepsByOsm.get(dep.osmId);
      if (!arr) {
        arr = [];
        underpassDepsByOsm.set(dep.osmId, arr);
      }
      arr.push(dep);
    }
  });

  // 1a. Collect depressed-road world profiles from decisionDesnivel (experimental only).
  //     Feed directly from the global `worldDepressedRes` first so crossings without a
  //     `bridge: true` upper span (or outside any bridge group bbox) still depress cleanly.
  const desnivelDepByOsm = new Map<number, SolvedGroupEdge[]>();
  if (experimental) {
    const seenDepEdgeKey = new Set<string>();
    const addDepEdge = (edge: SolvedGroupEdge): void => {
      if (seenDepEdgeKey.has(edge.edgeKey)) return;
      seenDepEdgeKey.add(edge.edgeKey);
      let arr = desnivelDepByOsm.get(edge.osmId);
      if (!arr) {
        arr = [];
        desnivelDepByOsm.set(edge.osmId, arr);
      }
      arr.push(edge);
    };
    if (worldDepressedRes) {
      for (let i = 0; i < worldDepressedRes.edges.length; i++) {
        addDepEdge(worldDepressedRes.edges[i]);
      }
    }
    solvedGroups.forEach((sg) => {
      if (!sg.desnivelDepressedEdges) return;
      for (let i = 0; i < sg.desnivelDepressedEdges.length; i++) {
        addDepEdge(sg.desnivelDepressedEdges[i]);
      }
    });
  }

  // 1b. Apply solved ramp profiles AND underpass depressions to NON-BRIDGE road profiles in this tile
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.count < 2) continue;
    const desnivelDepEdges = experimental ? desnivelDepByOsm.get(p.road.osmId) : undefined;
    const grps = accessGroupByOsm.get(p.road.osmId);
    const deps = underpassDepsByOsm.get(p.road.osmId);
    if ((!desnivelDepEdges || desnivelDepEdges.length === 0) && (!grps || grps.length === 0) && (!deps || deps.length === 0)) continue;

    let changed = false;
    let isDepressedByDesnivel = false;
    if (desnivelDepEdges && desnivelDepEdges.length > 0) {
      const applied = applyDepressedProfileAndRampCapExperimental(
        p,
        desnivelDepEdges,
        tileCenterX,
        tileCenterZ,
        (wx, wz, edge, maxDistM) => projectOntoSolvedEdgeSample(wx, wz, [edge], maxDistM)
      );
      if (applied) {
        changed = true;
        isDepressedByDesnivel = true;
        depressedProfiles.add(i);
      }
    }
    if (!isDepressedByDesnivel && grps && grps.length > 0) {
      for (let k = 0; k < p.count; k++) {
        const wx = p.xs[k] + tileCenterX;
        const wz = p.zs[k] + tileCenterZ;
        let bestY: number | null = null;
        let bestDiff = -1;
        let bestFromANivel = false;
        let coveredByNonFallback = false;
        if (experimental && grps.length > 1) {
          for (let gi = 0; gi < grps.length; gi++) {
            const g = grps[gi];
            if (g.info.fallbackToClassic) continue;
            const eList = g.accessEdges.filter((e) => e.osmId === p.road.osmId);
            const sample = projectOntoSolvedEdgeSample(wx, wz, eList, 1.5);
            if (sample) {
              coveredByNonFallback = true;
              break;
            }
          }
        }
        for (let gi = 0; gi < grps.length; gi++) {
          const g = grps[gi];
          if (experimental && coveredByNonFallback && g.info.fallbackToClassic) continue;
          if (experimental && !g.info.hasObstacle && !g.info.aNivelSmoothed) continue;
          if (experimental && !g.info.osmIds.includes(p.road.osmId)) {
            const p0 = k > 0 ? k - 1 : k;
            const p1 = k < p.count - 1 ? k + 1 : k;
            const cdx = p.xs[p1] - p.xs[p0];
            const cdz = p.zs[p1] - p.zs[p0];
            const cl = Math.hypot(cdx, cdz) || 1;
            let matchesChain = false;
            for (let bi = 0; bi < g.bridgeEdges.length; bi++) {
              const be = g.bridgeEdges[bi];
              const m = be.xs.length;
              if (m < 2) continue;
              const bdx0 = be.xs[1] - be.xs[0];
              const bdz0 = be.zs[1] - be.zs[0];
              const bl0 = Math.hypot(bdx0, bdz0) || 1;
              const bdx1 = be.xs[m - 1] - be.xs[m - 2];
              const bdz1 = be.zs[m - 1] - be.zs[m - 2];
              const bl1 = Math.hypot(bdx1, bdz1) || 1;
              if (
                isDirectBridgeAccessContinuation(be.osmId, bdx0 / bl0, bdz0 / bl0, p.road.osmId, cdx / cl, cdz / cl) ||
                isDirectBridgeAccessContinuation(be.osmId, bdx1 / bl1, bdz1 / bl1, p.road.osmId, cdx / cl, cdz / cl)
              ) {
                matchesChain = true;
                break;
              }
            }
            if (!matchesChain) continue;
          }
          const eList = g.accessEdges.filter((e) => e.osmId === p.road.osmId);
          if (experimental) {
            const sample = projectOntoSolvedEdgeSample(wx, wz, eList, 1.5);
            if (!sample) continue;
            if (g.info.aNivelSmoothed) {
              const solverDelta = sample.y - sample.groundY;
              if (Math.abs(solverDelta) <= 0.01) continue;
              const absDiff = Math.abs(sample.y - p.ys[k]);
              if (absDiff > 0.005 && absDiff > bestDiff) {
                bestDiff = absDiff;
                bestY = sample.y;
                bestFromANivel = true;
              }
              continue;
            }
            // Only apply bridge-solver heights where the solver genuinely lifted the access
            // above its raw-terrain baseline; otherwise preserve the smoothed 8-neighbor road
            // field so neighboring tiles outside BRIDGE_TILE_MARGIN_M match seamlessly.
            const solverLift = sample.y - sample.groundY;
            if (solverLift <= 0.05) continue;
            const rawDiff = sample.y - p.ys[k];
            if (rawDiff <= 0.005) continue;
            const blend = solverLift >= 0.5 ? 1.0 : (solverLift - 0.05) / 0.45;
            const diff = rawDiff * blend;
            if (diff > 0.005 && diff > bestDiff) {
              bestDiff = diff;
              bestY = p.ys[k] + diff;
            }
          } else {
            const sy = projectOntoSolvedEdge(wx, wz, eList, 1.5);
            if (sy === null) continue;
            const diff = sy - p.ys[k];
            if (diff > 0.005 && diff > bestDiff) {
              bestDiff = diff;
              bestY = sy;
            }
          }
        }
        if (bestY !== null) {
          const dy = bestY - p.ys[k];
          p.ys[k] = bestY;
          p.leftYs[k] += dy;
          p.rightYs[k] += dy;
          changed = true;
          if (bestFromANivel) aNivelModifiedProfiles.add(i);
        }
      }
    }
    if (deps && deps.length > 0) {
      let prevDrops = appliedUnderpassDrops.get(p);
      if (!prevDrops || prevDrops.length !== p.count) {
        prevDrops = new Float32Array(p.count);
        appliedUnderpassDrops.set(p, prevDrops);
      }
      for (let k = 0; k < p.count; k++) {
        const wx = p.xs[k] + tileCenterX;
        const wz = p.zs[k] + tileCenterZ;
        let maxDrop = 0;
        for (let di = 0; di < deps.length; di++) {
          const dep = deps[di];
          const dist = Math.hypot(wx - dep.wx, wz - dep.wz);
          const flatHalf = 10.0;
          if (dist <= flatHalf) {
            if (dep.depressM > maxDrop) maxDrop = dep.depressM;
          } else if (dist < flatHalf + dep.rampLenM) {
            const u = (dist - flatHalf) / dep.rampLenM;
            const drop = dep.depressM * 0.5 * (1 + Math.cos(Math.PI * u));
            if (drop > maxDrop) maxDrop = drop;
          }
        }
        const deltaDrop = maxDrop - prevDrops[k];
        if (Math.abs(deltaDrop) > 0.005) {
          p.ys[k] -= deltaDrop;
          p.leftYs[k] -= deltaDrop;
          p.rightYs[k] -= deltaDrop;
          prevDrops[k] = maxDrop;
          changed = true;
        }
      }
    }
    if (changed) {
      if (!(experimental && isDepressedByDesnivel)) {
        const bind = bindings[i];
        if (
          bind?.startJunction &&
          bind?.startLeg &&
          (!experimental || (bind.startVirtualDistM ?? 0) === 0)
        ) {
          const sj = bind.startJunction;
          const sl = bind.startLeg;
          const jY = evalJunctionSurfaceY(sj, p.xs[0], p.zs[0]);
          if (p.ys[0] <= jY + 0.5 && p.ys[0] >= jY - 0.1) {
            p.ys[0] = jY;
            if (experimental) {
              p.leftYs[0] = evalJunctionSurfaceY(sj, sl.rightX, sl.rightZ);
              p.rightYs[0] = evalJunctionSurfaceY(sj, sl.leftX, sl.leftZ);
            } else {
              p.leftYs[0] = jY;
              p.rightYs[0] = jY;
            }
          }
        }
        if (
          bind?.endJunction &&
          bind?.endLeg &&
          (!experimental || (bind.endVirtualDistM ?? 0) === 0)
        ) {
          const last = p.count - 1;
          const ej = bind.endJunction;
          const el = bind.endLeg;
          const jY = evalJunctionSurfaceY(ej, p.xs[last], p.zs[last]);
          if (p.ys[last] <= jY + 0.5 && p.ys[last] >= jY - 0.1) {
            p.ys[last] = jY;
            if (experimental) {
              p.leftYs[last] = evalJunctionSurfaceY(ej, el.leftX, el.leftZ);
              p.rightYs[last] = evalJunctionSurfaceY(ej, el.rightX, el.rightZ);
            } else {
              p.leftYs[last] = jY;
              p.rightYs[last] = jY;
            }
          }
        }
      }
      modifiedAccessProfiles.add(i);
      recomputeNormals(p);
    }
  }

  // Helper to locate exact connected non-bridge access endpoint in this tile for seam locking
  const halfTile = tileSizeM * 0.5;
  const findLocalAccessAtEnd = (
    lx: number,
    lz: number,
    bridgeIdx: number
  ): { idx: number; endIdx: number; y: number; leftY: number; rightY: number; x: number; z: number } | null => {
    const bp = profiles[bridgeIdx];
    const isVehicularBridge = bp.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;
    const isBorderCut = Math.abs(lx) >= halfTile - 1.0 || Math.abs(lz) >= halfTile - 1.0;
    let bestD = 1.5;
    let best: { idx: number; endIdx: number; y: number; leftY: number; rightY: number; x: number; z: number } | null = null;
    for (let j = 0; j < profiles.length; j++) {
      if (j === bridgeIdx) continue;
      const o = profiles[j];
      if (o.isBridge || o.road.tunnel || o.count < 2) continue;
      const isVehicularO = o.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;
      if (isVehicularBridge !== isVehicularO) continue;
      if (isBorderCut && o.road.osmId !== bp.road.osmId) continue;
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

  // Precompute road obstacles once so pillars never land on ground roads OR lower bridges
  const smartRoadObstacles: SmartPillarRoadObstacle[] = [];
  for (let oi = 0; oi < profiles.length; oi++) {
    const o = profiles[oi];
    if (o.road.tunnel || o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || o.count < 2) continue;
    const pts: Array<{ x: number; z: number; y: number }> = new Array(o.count);
    for (let k = 0; k < o.count; k++) {
      pts[k] = { x: o.xs[k], z: o.zs[k], y: o.ys[k] };
    }
    smartRoadObstacles.push({
      osmId: o.road.osmId,
      isBridge: o.isBridge,
      tunnel: Boolean(o.road.tunnel),
      roadClass: o.road.roadClass,
      halfW: o.halfW,
      points: pts,
    });
  }

  // 2. Apply solved bridge group deck heights to every bridge profile in this tile
  for (let i = 0; i < profiles.length; i++) {
    const bp = profiles[i];
    if (!bp.isBridge || bp.count < 2) continue;
    const isLabExplicitBridge = bp.road.osmId < 0 && Boolean(bp.road.yDm && bp.road.yDm.length >= 2);
    const sg = bridgeGroupByOsm.get(bp.road.osmId);

    if (isLabExplicitBridge) {
      // Preserve explicit user-authored deck heights from Lab Mode instead of overwriting via solved field!
      let elevatedOverTerrain = false;
      const bpPts: Array<{ x: number; z: number; y: number }> = new Array(bp.count);
      for (let k = 0; k < bp.count; k++) {
        const gy = sampleTerrainY(bp.xs[k], bp.zs[k]);
        if (bp.ys[k] - gy > 2.5) elevatedOverTerrain = true;
        bpPts[k] = { x: bp.xs[k], z: bp.zs[k], y: bp.ys[k] };
      }
      if (elevatedOverTerrain || (sg && sg.info.hasObstacle)) {
        justifiedHighBridge.add(i);
      }
      recomputeNormals(bp);
      const { pillars } = computeSmartBridgePillars(
        bpPts,
        bp.halfW,
        bp.road.osmId,
        sampleTerrainY,
        { roads: smartRoadObstacles, rail, water },
        {
          allowShortFloatingSpan: true,
          minHeightM: 2.5,
          effectiveSpanM: sg ? Math.max(bp.dists[bp.count - 1], sg.info.spanM) : bp.dists[bp.count - 1],
        }
      );
      if (pillars.length > 0) {
        pillarsByProfile.set(i, pillars);
      }
      continue;
    }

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
          chainSides: sg.info.chainSides,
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
        const ap = profiles[acc.idx];
        let allowLiftAcc = true;
        if (experimental && ap.road.osmId !== bp.road.osmId) {
          const bPrev = isStart ? 1 : last - 1;
          const bdx = bp.xs[endIdx] - bp.xs[bPrev];
          const bdz = bp.zs[endIdx] - bp.zs[bPrev];
          const bl = Math.hypot(bdx, bdz) || 1;
          const aNext = acc.endIdx === 0 ? 1 : ap.count - 2;
          const adx = ap.xs[aNext] - ap.xs[acc.endIdx];
          const adz = ap.zs[aNext] - ap.zs[acc.endIdx];
          const al = Math.hypot(adx, adz) || 1;
          allowLiftAcc = isDirectBridgeAccessContinuation(
            bp.road.osmId,
            bdx / bl,
            bdz / bl,
            ap.road.osmId,
            adx / al,
            adz / al
          );
        }
        if (experimental && depressedProfiles.has(acc.idx)) {
          return;
        }
        if (!allowLiftAcc) {
          return;
        }
        // Share exact solved bridge vertex Y across the entire abutment seam without mutating
        // the world-space bridge height asymmetrically on one side of a tile border.
        const seamY = bp.ys[endIdx];
        bp.ys[endIdx] = seamY;
        bp.leftYs[endIdx] = seamY;
        bp.rightYs[endIdx] = seamY;
        const dy = seamY - ap.ys[acc.endIdx];
        if (Math.abs(dy) > 0.001 || Math.abs(ap.leftYs[acc.endIdx] - seamY) > 0.001 || Math.abs(ap.rightYs[acc.endIdx] - seamY) > 0.001) {
          ap.ys[acc.endIdx] = seamY;
          ap.leftYs[acc.endIdx] = seamY;
          ap.rightYs[acc.endIdx] = seamY;
          // Ensure adjacent stations transition cleanly without exceeding 12% and WITHOUT double-lifting
          // stations that step 1b already raised to seamY.
          if (Math.abs(dy) > 0.15) {
            const isApStart = acc.endIdx === 0;
            const endDist = ap.dists[acc.endIdx];
            const apLast = ap.count - 1;
            for (let k = 1; k < apLast; k++) {
              const sIdx = isApStart ? k : apLast - k;
              const distFromEnd = Math.abs(ap.dists[sIdx] - endDist);
              const maxAllowedDrop = distFromEnd * BRIDGE_APPROACH_RELAXED_SLOPE;
              if (dy > 0) {
                const floorY = seamY - maxAllowedDrop;
                if (ap.ys[sIdx] < floorY) {
                  const lift = floorY - ap.ys[sIdx];
                  ap.ys[sIdx] = floorY;
                  ap.leftYs[sIdx] += lift;
                  ap.rightYs[sIdx] += lift;
                } else {
                  break;
                }
              } else if (experimental && dy < 0) {
                const ceilY = seamY + maxAllowedDrop;
                if (ap.ys[sIdx] > ceilY) {
                  const drop = ap.ys[sIdx] - ceilY;
                  ap.ys[sIdx] = ceilY;
                  ap.leftYs[sIdx] -= drop;
                  ap.rightYs[sIdx] -= drop;
                } else {
                  break;
                }
              }
            }
          }
          modifiedAccessProfiles.add(acc.idx);
          recomputeNormals(ap);
        }
        return;
      }
      if (junc && leg) {
        const jY = evalJunctionSurfaceY(junc, bp.xs[endIdx], bp.zs[endIdx]);
        if (bp.ys[endIdx] <= jY + 0.5) {
          bp.ys[endIdx] = jY;
          if (experimental) {
            bp.leftYs[endIdx] = evalJunctionSurfaceY(
              junc,
              bp.xs[endIdx] + bp.lOffX[endIdx],
              bp.zs[endIdx] + bp.lOffZ[endIdx]
            );
            bp.rightYs[endIdx] = evalJunctionSurfaceY(
              junc,
              bp.xs[endIdx] + bp.rOffX[endIdx],
              bp.zs[endIdx] + bp.rOffZ[endIdx]
            );
          } else {
            bp.leftYs[endIdx] = jY;
            bp.rightYs[endIdx] = jY;
          }
        }
      }
    };
    lockEnd(0);
    lockEnd(last);
    if (
      experimental &&
      bp.road.roadClass > MAX_VEHICULAR_ROAD_CLASS &&
      sg.info.underpassRelation?.hasWaterCrossing &&
      bp.count >= 3
    ) {
      for (let j = 0; j < profiles.length; j++) {
        if (j === i) continue;
        const ap = profiles[j];
        if (ap.isBridge || ap.road.tunnel || ap.count < 2) continue;
        if (ap.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS) continue;
        if (depressedProfiles.has(j)) continue;
        for (const isApStart of [true, false]) {
          const endIdx = isApStart ? 0 : ap.count - 1;
          const ax = ap.xs[endIdx];
          const az = ap.zs[endIdx];
          let bestK = -1;
          let bestD = 0.75;
          for (let k = 1; k < last; k++) {
            const d = Math.hypot(bp.xs[k] - ax, bp.zs[k] - az);
            if (d < bestD) {
              bestD = d;
              bestK = k;
            }
          }
          if (bestK < 0) continue;
          const seamY = bp.ys[bestK];
          const dy = seamY - ap.ys[endIdx];
          if (Math.abs(dy) <= 0.005) continue;
          ap.ys[endIdx] = seamY;
          ap.leftYs[endIdx] = seamY;
          ap.rightYs[endIdx] = seamY;
          if (Math.abs(dy) > 0.15) {
            const endDist = ap.dists[endIdx];
            const apLast = ap.count - 1;
            for (let k = 1; k < apLast; k++) {
              const sIdx = isApStart ? k : apLast - k;
              const distFromEnd = Math.abs(ap.dists[sIdx] - endDist);
              const maxAllowed = distFromEnd * BRIDGE_APPROACH_RELAXED_SLOPE;
              if (dy > 0) {
                const floorY = seamY - maxAllowed;
                if (ap.ys[sIdx] < floorY) {
                  const lift = floorY - ap.ys[sIdx];
                  ap.ys[sIdx] = floorY;
                  ap.leftYs[sIdx] += lift;
                  ap.rightYs[sIdx] += lift;
                } else {
                  break;
                }
              } else {
                const ceilY = seamY + maxAllowed;
                if (ap.ys[sIdx] > ceilY) {
                  const drop = ap.ys[sIdx] - ceilY;
                  ap.ys[sIdx] = ceilY;
                  ap.leftYs[sIdx] -= drop;
                  ap.rightYs[sIdx] -= drop;
                } else {
                  break;
                }
              }
            }
          }
          modifiedAccessProfiles.add(j);
          recomputeNormals(ap);
        }
      }
    }
    recomputeNormals(bp);

    // 3. Emit smart pillars avoiding ground roads, sidewalks, lower bridges, rails, and waterways.
    const bpPts: Array<{ x: number; z: number; y: number }> = new Array(bp.count);
    for (let k = 0; k < bp.count; k++) {
      bpPts[k] = { x: bp.xs[k], z: bp.zs[k], y: bp.ys[k] };
    }
    const { pillars } = computeSmartBridgePillars(
      bpPts,
      bp.halfW,
      bp.road.osmId,
      sampleTerrainY,
      { roads: smartRoadObstacles, rail, water },
      {
        allowShortFloatingSpan: false,
        minSpanM: BRIDGE_PILLAR_MIN_SPAN_M,
        minHeightM: BRIDGE_PILLAR_MIN_HEIGHT_M,
        effectiveSpanM: Math.max(bp.dists[last], sg.info.spanM),
      }
    );
    if (pillars.length > 0) {
      pillarsByProfile.set(i, pillars);
    }
  }

  // 2b. Apply smooth vertical-curve limiter (<= 4% / 5 m for arterials, <= 6% / 5 m otherwise)
  //     to every bridge-modified access profile while keeping border endpoints and bridge seams fixed.
  const lockedBorderOrAbutment = (p: ConformedRoadProfile, idx: number): boolean => {
    const x = p.xs[idx];
    const z = p.zs[idx];
    if (Math.abs(x) >= halfTile - 1.5 || Math.abs(z) >= halfTile - 1.5) return true;
    for (let bi = 0; bi < profiles.length; bi++) {
      const bp = profiles[bi];
      if (!bp.isBridge || bp.count < 2) continue;
      if (Math.hypot(bp.xs[0] - x, bp.zs[0] - z) <= 1.5) return true;
      const bl = bp.count - 1;
      if (Math.hypot(bp.xs[bl] - x, bp.zs[bl] - z) <= 1.5) return true;
    }
    return false;
  };
  modifiedAccessProfiles.forEach((mi) => {
    const ap = profiles[mi];
    if (!ap || ap.isBridge || ap.count < 3) return;
    if (experimental && depressedProfiles.has(mi)) return;
    const bind = bindings[mi];
    const lockStart =
      Boolean(bind?.startJunction && bind?.startLeg) || lockedBorderOrAbutment(ap, 0);
    const lockEnd =
      Boolean(bind?.endJunction && bind?.endLeg) || lockedBorderOrAbutment(ap, ap.count - 1);
    const maxDelta5m = ap.road.roadClass <= 2 ? 0.036 : 0.054;
    applySlopeChangeLimiter(
      ap.ys,
      ap.leftYs,
      ap.rightYs,
      ap.dists,
      maxDelta5m,
      8,
      lockStart,
      lockEnd
    );
    recomputeNormals(ap);
  });

  // 2c. Sync junctions sitting directly at a bridge abutment or bridge-lifted access endpoint
  //     so bridge decks and lifted ramps never drop into a ground-pinned junction polygon.
  //     Cap max lift at 9.0 m to avoid raising ground junctions beneath high valley viaducts.
  const waterBankRaisedProfiles = new Set<number>();
  if (junctions && junctions.length > 0) {
    const MAX_ABUTMENT_JUNC_LIFT_M = 9.0;
    const jLiftTarget = new Map<ComputedJunction, number>();
    const jWaterFlattenTarget = new Map<ComputedJunction, number>();
    const considerJunc = (
      j: ComputedJunction | null | undefined,
      x: number,
      z: number,
      y: number,
      flattenWaterBankPlane = false
    ) => {
      if (!j) return;
      const curY = evalJunctionSurfaceY(j, x, z);
      const delta = y - curY;
      if (delta <= 0.05 || delta > MAX_ABUTMENT_JUNC_LIFT_M) return;
      const prev = jLiftTarget.get(j) ?? 0;
      if (delta > prev) {
        jLiftTarget.set(j, delta);
        if (flattenWaterBankPlane && delta > 0.5) {
          jWaterFlattenTarget.set(j, y);
        }
      }
    };

    for (let i = 0; i < profiles.length; i++) {
      const bp = profiles[i];
      if (!bp.isBridge || bp.count < 2) continue;
      const isPedBridge = bp.road.roadClass > MAX_VEHICULAR_ROAD_CLASS;
      const bpInfo = experimental ? groupInfoByOsmId.get(bp.road.osmId) : undefined;
      if (experimental && bpInfo && !bpInfo.hasObstacle) continue;
      const isWaterOnlyVehicularBridge = Boolean(
        experimental &&
          !isPedBridge &&
          bpInfo?.underpassRelation?.hasWaterCrossing &&
          bpInfo.underpassRelation.groundOrWaterOnly &&
          !bpInfo.underpassRelation.hasRoadOrRailCrossing &&
          !bpInfo.underpassRelation.hasLowerBridgeCrossing
      );
      const canLiftAbutmentJunc = (j: ComputedJunction, dirX: number, dirZ: number): boolean => {
        if (!experimental) return true;
        if (isPedBridge && j.legs.some((l) => l.roadClass <= MAX_VEHICULAR_ROAD_CLASS)) return false;
        if (shouldLiftJunctionAtBridgeAbutmentExperimental(j, dirX, dirZ)) return true;
        if (isWaterOnlyVehicularBridge) {
          // A river-crossing bridge on a smoothed-down riverbank should not terminate in a
          // sunken junction (e.g. a 4.5 m cliff right off the deck). Allow lifting when the
          // junction actually carries a collinear continuation of the bridge.
          return j.legs.some((l) => Math.abs(l.dirX * dirX + l.dirZ * dirZ) >= 0.85);
        }
        return false;
      };
      const last = bp.count - 1;
      const ends: Array<[number, number, number]> = [
        [bp.xs[0], bp.zs[0], bp.ys[0]],
        [bp.xs[last], bp.zs[last], bp.ys[last]],
      ];
      for (let e = 0; e < 2; e++) {
        const [ex, ez, ey] = ends[e];
        const prevIdx = e === 0 ? 1 : last - 1;
        const bdx = bp.xs[e === 0 ? 0 : last] - bp.xs[prevIdx];
        const bdz = bp.zs[e === 0 ? 0 : last] - bp.zs[prevIdx];
        const bl = Math.hypot(bdx, bdz) || 1;
        const bind = bindings[i];
        const boundJ = e === 0 ? bind?.startJunction : bind?.endJunction;
        if (boundJ && canLiftAbutmentJunc(boundJ, bdx / bl, bdz / bl)) {
          considerJunc(boundJ, ex, ez, ey, isWaterOnlyVehicularBridge);
        }
        // Also catch un-bound junctions whose polygon / leg cut sits within 6 m of the bridge abutment
        for (let ji = 0; ji < junctions.length; ji++) {
          const j = junctions[ji];
          if (Math.hypot(j.centerX - ex, j.centerZ - ez) > 20) continue;
          if (!canLiftAbutmentJunc(j, bdx / bl, bdz / bl)) continue;
          let near = false;
          for (let li = 0; li < j.legs.length; li++) {
            const leg = j.legs[li];
            if (Math.hypot(leg.cutX - ex, leg.cutZ - ez) <= 6.0 || Math.hypot(leg.originX - ex, leg.originZ - ez) <= 6.0) {
              near = true;
              break;
            }
          }
          if (near) considerJunc(j, ex, ez, ey, isWaterOnlyVehicularBridge);
        }
      }
    }

    if (experimental && aNivelModifiedProfiles.size > 0) {
      const MAX_ANIVEL_JUNC_LIFT_M = 2.5;
      const depressedJunctions = new Set<ComputedJunction>();
      depressedProfiles.forEach((pi) => {
        const db = bindings[pi];
        if (db?.startJunction && (db.startVirtualDistM ?? 0) === 0) depressedJunctions.add(db.startJunction);
        if (db?.endJunction && (db.endVirtualDistM ?? 0) === 0) depressedJunctions.add(db.endJunction);
      });
      aNivelModifiedProfiles.forEach((mi) => {
        const ap = profiles[mi];
        if (!ap || ap.isBridge || ap.road.tunnel || ap.count < 2) return;
        const bind = bindings[mi];
        if (!bind) return;
        const last = ap.count - 1;
        const checkANivelJ = (j: ComputedJunction | null | undefined, vDist: number | undefined, x: number, z: number, y: number) => {
          if (!j || (vDist ?? 0) !== 0 || depressedJunctions.has(j)) return;
          const curY = evalJunctionSurfaceY(j, x, z);
          const delta = y - curY;
          if (delta <= 0.05 || delta > MAX_ANIVEL_JUNC_LIFT_M) return;
          const prev = jLiftTarget.get(j) ?? 0;
          if (delta > prev) jLiftTarget.set(j, delta);
        };
        checkANivelJ(bind.startJunction, bind.startVirtualDistM, ap.xs[0], ap.zs[0], ap.ys[0]);
        checkANivelJ(bind.endJunction, bind.endVirtualDistM, ap.xs[last], ap.zs[last], ap.ys[last]);
      });
    }

    jLiftTarget.forEach((delta, j) => {
      const flatY = jWaterFlattenTarget.get(j);
      if (flatY !== undefined) {
        // Undo pre-lift river-canyon slope tilt so the bank junction meets both the bridge
        // and the land continuation cleanly without tilting +0.8 m above deck height.
        (j as { surfaceY: number }).surfaceY = flatY;
        (j as { planeSlopeX: number }).planeSlopeX = 0;
        (j as { planeSlopeZ: number }).planeSlopeZ = 0;
      } else {
        (j as { surfaceY: number }).surfaceY += delta;
      }
      raisedJunctionIds.add(j.id);
    });
    if (experimental && jLiftTarget.size > 0) {
      for (let pi = 0; pi < profiles.length; pi++) {
        if (depressedProfiles.has(pi)) continue;
        const p = profiles[pi];
        if (!p || p.isBridge || p.road.tunnel || p.count < 2) continue;
        const b = bindings[pi];
        if (!b) continue;
        if (
          (b.startJunction && (b.startVirtualDistM ?? 0) === 0 && jLiftTarget.has(b.startJunction)) ||
          (b.endJunction && (b.endVirtualDistM ?? 0) === 0 && jLiftTarget.has(b.endJunction))
        ) {
          modifiedAccessProfiles.add(pi);
          if (
            (b.startJunction && jWaterFlattenTarget.has(b.startJunction)) ||
            (b.endJunction && jWaterFlattenTarget.has(b.endJunction))
          ) {
            waterBankRaisedProfiles.add(pi);
          }
        }
      }
    }
  }

  // 2d. Experimental-only: access roads that were adjusted in step 1b/2b can end up > 0.5 m above
  //     a ground junction that sits far from the bridge abutment (never lifted in step 2c), leaving
  //     a vertical cliff right at the junction polygon edge. Smoothly re-lock any non-abutment
  //     junction-bound endpoint of a modified access profile back to the junction surface.
  if (experimental && modifiedAccessProfiles.size > 0) {
    relockModifiedAccessRoadsToJunctionsExperimental(
      profiles,
      bindings,
      modifiedAccessProfiles,
      recomputeNormals,
      depressedProfiles
    );
  }

  // 2d-water. Experimental-only: if lifting a water-only bridge abutment junction leaves a short
  //           non-junction side-street stub steeper than the relaxed ramp slope, distribute the
  //           ramp linearly onto its directly connected continuation profile so there is no kink.
  if (experimental && waterBankRaisedProfiles.size > 0) {
    const MAX_STUB_SLOPE = BRIDGE_APPROACH_RELAXED_SLOPE;
    waterBankRaisedProfiles.forEach((pi) => {
      const p = profiles[pi];
      if (!p || p.isBridge || p.road.tunnel || p.count < 2) return;
      const b = bindings[pi];
      if (!b) return;
      const last = p.count - 1;
      const startAtJ = Boolean(b.startJunction && (b.startVirtualDistM ?? 0) === 0 && raisedJunctionIds.has(b.startJunction.id));
      const endAtJ = Boolean(b.endJunction && (b.endVirtualDistM ?? 0) === 0 && raisedJunctionIds.has(b.endJunction.id));
      if (startAtJ === endAtJ) return; // only free opposite end
      const jIdx = startAtJ ? 0 : last;
      const fIdx = startAtJ ? last : 0;
      const totalLen = p.dists[last];
      if (totalLen < 0.5) return;
      const drop = p.ys[jIdx] - p.ys[fIdx];
      if (drop <= totalLen * MAX_STUB_SLOPE + 0.1) return;
      const isVeh = p.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;
      // Only propagate when a non-bridge same-class continuation profile shares the free endpoint.
      const fx = p.xs[fIdx];
      const fz = p.zs[fIdx];
      let contIdx = -1;
      let contAtStart = true;
      let bestD = 0.5;
      for (let oi = 0; oi < profiles.length; oi++) {
        if (oi === pi || depressedProfiles.has(oi)) continue;
        const o = profiles[oi];
        if (o.isBridge || o.road.tunnel || o.count < 2) continue;
        if ((o.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS) !== isVeh) continue;
        const d0 = Math.hypot(o.xs[0] - fx, o.zs[0] - fz);
        if (d0 < bestD) { bestD = d0; contIdx = oi; contAtStart = true; }
        const ol = o.count - 1;
        const d1 = Math.hypot(o.xs[ol] - fx, o.zs[ol] - fz);
        if (d1 < bestD) { bestD = d1; contIdx = oi; contAtStart = false; }
      }
      if (contIdx < 0) return;

      const jY = p.ys[jIdx];
      const newFreeY = jY - totalLen * MAX_STUB_SLOPE;
      for (let k = 0; k < p.count; k++) {
        const dFromJ = startAtJ ? p.dists[k] : totalLen - p.dists[k];
        const target = jY - dFromJ * MAX_STUB_SLOPE;
        if (p.ys[k] !== target) {
          const lift = target - p.ys[k];
          p.ys[k] = target;
          p.leftYs[k] += lift;
          p.rightYs[k] += lift;
        }
      }
      recomputeNormals(p);

      const q = profiles[contIdx];
      const qLast = q.count - 1;
      const qTotal = q.dists[qLast];
      for (let step = 0; step < q.count; step++) {
        const k = contAtStart ? step : qLast - step;
        const dFromSeam = contAtStart ? q.dists[k] : qTotal - q.dists[k];
        const floorY = newFreeY - dFromSeam * MAX_STUB_SLOPE;
        if (q.ys[k] < floorY) {
          const lift = floorY - q.ys[k];
          q.ys[k] = floorY;
          q.leftYs[k] += lift;
          q.rightYs[k] += lift;
        } else if (step > 0) {
          break;
        }
      }
      modifiedAccessProfiles.add(contIdx);
      recomputeNormals(q);
    });
  }

  // 2e. Experimental-only: lower any non-bridge junction sitting inside a depressed road's
  //     ramp zone so side/parallel streets blend smoothly (<= 12%) instead of pinning the
  //     depressed road up to street level.
  let loweredJunctionIds: Set<string> | undefined;
  let modifiedSideStreetProfiles: Set<number> | undefined;
  let insufficientDepressedSideStreets: DepressedSideStreetShortfall[] | undefined;
  if (experimental && (depressedProfiles.size > 0 || desnivelDepByOsm.size > 0) && junctions && junctions.length > 0) {
    const rampLowerRes = lowerJunctionsForDepressedRampsExperimental(
      profiles,
      bindings,
      junctions,
      depressedProfiles,
      tileCenterX,
      tileCenterZ,
      recomputeNormals,
      desnivelDepByOsm
    );
    if (rampLowerRes.loweredJunctionIds.size > 0) {
      loweredJunctionIds = rampLowerRes.loweredJunctionIds;
      modifiedSideStreetProfiles = rampLowerRes.modifiedSideStreetProfiles;
      rampLowerRes.modifiedSideStreetProfiles.forEach((pi) => modifiedAccessProfiles.add(pi));
    }
    if (rampLowerRes.insufficientSideStreets.length > 0) {
      insufficientDepressedSideStreets = rampLowerRes.insufficientSideStreets;
    }
  }

  // Deterministic order of impossible bridges & groups
  groupsList.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));
  impossibleBridges.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));

  const roundaboutElevations: RoundaboutRingElevation[] = [];
  if (experimental) {
    const seenRb = new Set<string>();
    solvedGroups.forEach((sg) => {
      if (!sg.roundaboutElevations) return;
      for (const rb of sg.roundaboutElevations) {
        if (seenRb.has(rb.key)) continue;
        seenRb.add(rb.key);
        roundaboutElevations.push(rb);
      }
    });
    roundaboutElevations.sort((a, b) => a.key.localeCompare(b.key));
  }

  const worldDepressedEdgesOut: SolvedGroupEdge[] = [];
  if (experimental && desnivelDepByOsm.size > 0) {
    desnivelDepByOsm.forEach((arr) => {
      for (let i = 0; i < arr.length; i++) worldDepressedEdgesOut.push(arr[i]);
    });
  }

  return {
    pillarsByProfile,
    justifiedHighBridge,
    modifiedAccessProfiles,
    groupInfoByOsmId,
    groups: groupsList,
    impossibleBridges,
    solvedGroups,
    raisedJunctionIds,
    ...(experimental && depressedProfiles.size > 0 ? { depressedProfiles } : {}),
    ...(worldDepressedEdgesOut.length > 0 ? { worldDepressedEdges: worldDepressedEdgesOut } : {}),
    ...(loweredJunctionIds ? { loweredJunctionIds } : {}),
    ...(modifiedSideStreetProfiles ? { modifiedSideStreetProfiles } : {}),
    ...(insufficientDepressedSideStreets ? { insufficientDepressedSideStreets } : {}),
    ...(experimental && roundaboutElevations.length > 0 ? { roundaboutElevations } : {}),
  };
}
