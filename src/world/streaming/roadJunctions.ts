import * as THREE from 'three';
import { sampleHeightGridBilinear } from './aburraReaders';
import type {
  DecodedGraphBin,
  DecodedHeightGrid,
  RenderRoad,
  TileCrossing,
  TilePropPoint,
} from './types';
import {
  applyPendingLegContinuationsExperimental,
  trimCrossBorderJunctionOverlapsExperimental,
} from './experimental/topologiaCruces';

// Single unified roadway elevation offset for vehicular road classes (0..4) and junctions (meters)
export const ROAD_UNIFIED_Y_OFFSET_M = 0.15;
// Pedestrian paths (roadClass 5) sit 4 cm below vehicular asphalt to avoid z-fighting
export const PEDESTRIAN_Y_OFFSET_M = ROAD_UNIFIED_Y_OFFSET_M - 0.04;
// Only road classes 0..4 (vehicular) participate in road junctions
export const MAX_VEHICULAR_ROAD_CLASS = 4;

export const JUNCTION_VERTEX_MATCH_RADIUS_M = 0.35;
export const JUNCTION_TURN_ANGLE_DEG = 35;
export const JUNCTION_CLUSTER_FACTOR = 0.6;
export const JUNCTION_MAX_CLUSTER_DIST_M = 12.0;
export const JUNCTION_MIN_TRIM_PAD_M = 1.0;
export const JUNCTION_MAX_TRIM_M = 30.0;
export const JUNCTION_MAX_EDGE_TRIM_FRAC = 0.45;
export const JUNCTION_CURVE_SAMPLE_STEP_M = 1.5;
export const JUNCTION_COLLINEAR_DEG = 20;
export const JUNCTION_TRANSITION_MIN_M = 12.0;
export const JUNCTION_TRANSITION_MAX_M = 30.0;
export const JUNCTION_MAX_SLOPE = 0.08; // 8% max longitudinal slope in transition
export const JUNCTION_MAX_PLANE_SLOPE = 0.30; // 30% max fitted plane slope for steep Valle de Aburra junctions
export const JUNCTION_TERRAIN_SINK_M = 0.02; // 2 cm under junction polygon
export const JUNCTION_TERRAIN_BLEND_M = 4.0; // 4 m smooth blend outside polygon
export const MAX_TERRAIN_GRADE_DELTA_M = 6.0; // Max vertical terrain talud cut/fill before emitting retaining walls
export const JUNCTION_SIGNAL_RADIUS_M = 25.0;
export const JUNCTION_CROSSING_RADIUS_M = 15.0;

const TURN_COS_THRESHOLD = Math.cos(((180 - JUNCTION_TURN_ANGLE_DEG) * Math.PI) / 180); // dot(d0,d1) > -cos(35°) => turn > 35°
const COLLINEAR_RAD = (JUNCTION_COLLINEAR_DEG * Math.PI) / 180;
const GRAPH_SPATIAL_CELL_M = 128;

export function defaultRoadWidthForClass(roadClass: number): number {
  if (roadClass <= 0) return 11.0;
  if (roadClass === 1) return 9.0;
  if (roadClass === 2) return 7.5;
  if (roadClass === 3) return 6.0;
  if (roadClass === 4) return 4.0;
  return 3.5;
}

export function cornerRadiusForClass(roadClass: number): number {
  if (roadClass <= 0) return 3.5; // troncal
  if (roadClass === 1) return 3.0; // principal
  if (roadClass === 2) return 2.5; // secundaria
  if (roadClass === 3) return 2.0; // residencial
  return 1.5; // local / service
}

export interface GlobalGraphTopology {
  graph: DecodedGraphBin;
  nodeCount: number;
  /** Undirected CSR offsets (length = nodeCount + 1) */
  uOffsets: Int32Array;
  /** Undirected CSR neighbor node indices */
  uNeighbors: Int32Array;
  /** Minimum roadClass of the undirected edge */
  uRoadClass: Uint8Array;
  /** 1 if node is a junction candidate (deg >= 3, or deg == 2 with turn > 35° or class change) */
  isCandidate: Uint8Array;
  /** Spatial CSR grid over all nodes for O(1) tile window queries */
  originX: number;
  originZ: number;
  gridCols: number;
  gridRows: number;
  cellSize: number;
  cellStarts: Int32Array;
  cellNodes: Int32Array;
}

const _topologyCache = new WeakMap<DecodedGraphBin, GlobalGraphTopology>();

/**
 * Builds (and caches per DecodedGraphBin) a compact typed-array undirected graph topology
 * and spatial grid so every tile deterministically queries the exact same global junctions.
 */
export function getGlobalGraphTopology(graph: DecodedGraphBin): GlobalGraphTopology {
  const cached = _topologyCache.get(graph);
  if (cached) return cached;

  const n = graph.nodeCount;
  const degCounts = new Int32Array(n);

  // Pass 1: count upper bound on undirected VEHICULAR incidence (roadClass 0..4 only;
  // pedestrian edges roadClass 5 stay in graph.bin for pedestrians/routing but never form road junctions).
  for (let u = 0; u < n; u++) {
    const s = graph.offsets[u];
    const e = graph.offsets[u + 1];
    for (let k = s; k < e; k++) {
      if (graph.roadClass[k] > MAX_VEHICULAR_ROAD_CLASS) continue;
      const v = graph.neighbors[k];
      if (v === u || v < 0 || v >= n) continue;
      degCounts[u]++;
      degCounts[v]++;
    }
  }

  const rawOffsets = new Int32Array(n + 1);
  let totalRaw = 0;
  for (let u = 0; u < n; u++) {
    rawOffsets[u] = totalRaw;
    totalRaw += degCounts[u];
  }
  rawOffsets[n] = totalRaw;

  const rawNbr = new Int32Array(totalRaw);
  const rawCls = new Uint8Array(totalRaw);
  const cursor = new Int32Array(rawOffsets.subarray(0, n));

  for (let u = 0; u < n; u++) {
    const s = graph.offsets[u];
    const e = graph.offsets[u + 1];
    for (let k = s; k < e; k++) {
      const cls = graph.roadClass[k];
      if (cls > MAX_VEHICULAR_ROAD_CLASS) continue;
      const v = graph.neighbors[k];
      if (v === u || v < 0 || v >= n) continue;
      const pu = cursor[u]++;
      rawNbr[pu] = v;
      rawCls[pu] = cls;
      const pv = cursor[v]++;
      rawNbr[pv] = u;
      rawCls[pv] = cls;
    }
  }

  // Deduplicate each node's neighbor slice (insertion sort is blazing fast for degree 1..12)
  const uOffsets = new Int32Array(n + 1);
  const tmpNbr = new Int32Array(totalRaw);
  const tmpCls = new Uint8Array(totalRaw);
  let write = 0;

  for (let u = 0; u < n; u++) {
    uOffsets[u] = write;
    const s = rawOffsets[u];
    const e = rawOffsets[u + 1];
    const cnt = e - s;
    if (cnt === 0) continue;

    // Insertion sort by neighbor ID ascending for deterministic order
    for (let i = s + 1; i < e; i++) {
      const vn = rawNbr[i];
      const vc = rawCls[i];
      let j = i - 1;
      while (j >= s && rawNbr[j] > vn) {
        rawNbr[j + 1] = rawNbr[j];
        rawCls[j + 1] = rawCls[j];
        j--;
      }
      rawNbr[j + 1] = vn;
      rawCls[j + 1] = vc;
    }

    let prev = -1;
    for (let i = s; i < e; i++) {
      const vn = rawNbr[i];
      const vc = rawCls[i];
      if (vn === prev) {
        if (vc < tmpCls[write - 1]) tmpCls[write - 1] = vc;
      } else {
        tmpNbr[write] = vn;
        tmpCls[write] = vc;
        write++;
        prev = vn;
      }
    }
  }
  uOffsets[n] = write;

  const uNeighbors = tmpNbr.subarray(0, write).slice();
  const uRoadClass = tmpCls.subarray(0, write).slice();

  // Identify candidate junction nodes deterministically from global graph
  const isCandidate = new Uint8Array(n);
  const gx = graph.x;
  const gz = graph.z;
  for (let u = 0; u < n; u++) {
    const s = uOffsets[u];
    const e = uOffsets[u + 1];
    const deg = e - s;
    if (deg >= 3) {
      isCandidate[u] = 1;
    } else if (deg === 2) {
      const c0 = uRoadClass[s];
      const c1 = uRoadClass[s + 1];
      if (c0 !== c1) {
        isCandidate[u] = 1;
      } else {
        const a = uNeighbors[s];
        const b = uNeighbors[s + 1];
        const d0x = gx[a] - gx[u];
        const d0z = gz[a] - gz[u];
        const d1x = gx[b] - gx[u];
        const d1z = gz[b] - gz[u];
        const l0 = Math.hypot(d0x, d0z);
        const l1 = Math.hypot(d1x, d1z);
        if (l0 > 1e-4 && l1 > 1e-4) {
          const dot = (d0x * d1x + d0z * d1z) / (l0 * l1);
          // Straight through has dot = -1. Turn > 35° means dot > -cos(35°).
          if (dot > TURN_COS_THRESHOLD) {
            isCandidate[u] = 1;
          }
        }
      }
    }
  }

  // Build spatial CSR grid over all nodes
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let u = 0; u < n; u++) {
    const x = gx[u];
    const z = gz[u];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
    minZ = 0;
    maxZ = 0;
  }
  const cellSize = GRAPH_SPATIAL_CELL_M;
  const invCell = 1 / cellSize;
  const originX = Math.floor(minX * invCell) * cellSize;
  const originZ = Math.floor(minZ * invCell) * cellSize;
  const gridCols = Math.max(1, Math.floor((maxX - originX) * invCell) + 1);
  const gridRows = Math.max(1, Math.floor((maxZ - originZ) * invCell) + 1);
  const cellCount = gridCols * gridRows;

  // Only index nodes with at least one vehicular edge so pedestrian-only nodes never match
  const cellCounts = new Int32Array(cellCount);
  for (let u = 0; u < n; u++) {
    if (uOffsets[u + 1] <= uOffsets[u]) continue;
    const cx = Math.max(0, Math.min(gridCols - 1, Math.floor((gx[u] - originX) * invCell)));
    const cz = Math.max(0, Math.min(gridRows - 1, Math.floor((gz[u] - originZ) * invCell)));
    cellCounts[cz * gridCols + cx]++;
  }
  const cellStarts = new Int32Array(cellCount + 1);
  let cc = 0;
  for (let i = 0; i < cellCount; i++) {
    cellStarts[i] = cc;
    cc += cellCounts[i];
  }
  cellStarts[cellCount] = cc;
  const cellNodes = new Int32Array(cc);
  const cWrite = new Int32Array(cellStarts.subarray(0, cellCount));
  for (let u = 0; u < n; u++) {
    if (uOffsets[u + 1] <= uOffsets[u]) continue;
    const cx = Math.max(0, Math.min(gridCols - 1, Math.floor((gx[u] - originX) * invCell)));
    const cz = Math.max(0, Math.min(gridRows - 1, Math.floor((gz[u] - originZ) * invCell)));
    cellNodes[cWrite[cz * gridCols + cx]++] = u;
  }

  const topo: GlobalGraphTopology = {
    graph,
    nodeCount: n,
    uOffsets,
    uNeighbors,
    uRoadClass,
    isCandidate,
    originX,
    originZ,
    gridCols,
    gridRows,
    cellSize,
    cellStarts,
    cellNodes,
  };
  _topologyCache.set(graph, topo);
  return topo;
}

/**
 * Splits proper interior crossings between at-grade, same-layer RenderRoads ONLY when no
 * global `DecodedGraphBin` is supplied (synthetic unit-test fallback). Real tiles with
 * `globalGraph` never synthesize crossings—they strictly use shared graph nodes.
 */
export function splitSyntheticSameLayerCrossings(
  roads: ReadonlyArray<RenderRoad>
): RenderRoad[] {
  const nRoads = roads.length;
  if (nRoads < 2) return roads as RenderRoad[];

  // Per-road, per-segment insertion parameters t in (0, 1)
  const inserts = new Map<number, Map<number, number[]>>();
  const addInsert = (ri: number, si: number, t: number) => {
    let rm = inserts.get(ri);
    if (!rm) {
      rm = new Map();
      inserts.set(ri, rm);
    }
    let arr = rm.get(si);
    if (!arr) {
      arr = [];
      rm.set(si, arr);
    }
    for (let k = 0; k < arr.length; k++) {
      if (Math.abs(arr[k] - t) < 1e-4) return;
    }
    arr.push(t);
  };

  for (let i = 0; i < nRoads; i++) {
    const a = roads[i];
    if (a.bridge || a.tunnel || a.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const la = a.layer ?? 0;
    const ap = a.ptsDm;
    const an = Math.floor(ap.length / 2);
    if (an < 2) continue;

    for (let j = i + 1; j < nRoads; j++) {
      const b = roads[j];
      if (b.bridge || b.tunnel || b.roadClass > MAX_VEHICULAR_ROAD_CLASS || (b.layer ?? 0) !== la) continue;
      const bp = b.ptsDm;
      const bn = Math.floor(bp.length / 2);
      if (bn < 2) continue;

      for (let sa = 0; sa < an - 1; sa++) {
        const ax0 = ap[sa * 2];
        const az0 = ap[sa * 2 + 1];
        const ax1 = ap[(sa + 1) * 2];
        const az1 = ap[(sa + 1) * 2 + 1];
        const dax = ax1 - ax0;
        const daz = az1 - az0;
        const aMinX = Math.min(ax0, ax1);
        const aMaxX = Math.max(ax0, ax1);
        const aMinZ = Math.min(az0, az1);
        const aMaxZ = Math.max(az0, az1);

        for (let sb = 0; sb < bn - 1; sb++) {
          const bx0 = bp[sb * 2];
          const bz0 = bp[sb * 2 + 1];
          const bx1 = bp[(sb + 1) * 2];
          const bz1 = bp[(sb + 1) * 2 + 1];
          if (
            Math.max(bx0, bx1) < aMinX ||
            Math.min(bx0, bx1) > aMaxX ||
            Math.max(bz0, bz1) < aMinZ ||
            Math.min(bz0, bz1) > aMaxZ
          ) {
            continue;
          }
          const dbx = bx1 - bx0;
          const dbz = bz1 - bz0;
          const denom = dax * dbz - daz * dbx;
          if (Math.abs(denom) < 1e-4) continue;
          const dx = bx0 - ax0;
          const dz = bz0 - az0;
          const t = (dx * dbz - dz * dbx) / denom;
          const u = (dx * daz - dz * dax) / denom;
          if (t > 0.01 && t < 0.99 && u > 0.01 && u < 0.99) {
            addInsert(i, sa, t);
            addInsert(j, sb, u);
          }
        }
      }
    }
  }

  if (inserts.size === 0) return roads as RenderRoad[];

  const out: RenderRoad[] = new Array(nRoads);
  for (let i = 0; i < nRoads; i++) {
    const r = roads[i];
    const rm = inserts.get(i);
    if (!rm) {
      out[i] = r;
      continue;
    }
    const pts = r.ptsDm;
    const ys = r.yDm;
    const n = Math.floor(pts.length / 2);
    const newPts: number[] = [];
    const newYs: number[] | null = ys && ys.length >= n ? [] : null;
    for (let s = 0; s < n - 1; s++) {
      const x0 = pts[s * 2];
      const z0 = pts[s * 2 + 1];
      const x1 = pts[(s + 1) * 2];
      const z1 = pts[(s + 1) * 2 + 1];
      newPts.push(x0, z0);
      if (newYs) newYs.push(ys![s]);
      const ts = rm.get(s);
      if (ts) {
        ts.sort((p, q) => p - q);
        for (let k = 0; k < ts.length; k++) {
          const t = ts[k];
          newPts.push(Math.round(x0 + (x1 - x0) * t), Math.round(z0 + (z1 - z0) * t));
          if (newYs) newYs.push(Math.round(ys![s] + (ys![s + 1] - ys![s]) * t));
        }
      }
    }
    newPts.push(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
    if (newYs) newYs.push(ys![n - 1]);
    out[i] = {
      ...r,
      ptsDm: newPts,
      yDm: newYs ?? r.yDm,
    };
  }
  return out;
}

/**
 * Builds a deterministic DecodedGraphBin from tile-local RenderRoads when no global
 * graph.bin is passed (e.g., synthetic unit tests or standalone tile previews).
 * Automatically merges coinciding vertices (within 0.25 m) including interior vertices.
 */
export function buildSyntheticGraphFromRoads(
  roads: ReadonlyArray<RenderRoad>,
  tileCenterX: number,
  tileCenterZ: number,
  heightBase = 0
): DecodedGraphBin {
  const nodeBuckets = new Map<number, number[]>();
  const xs: number[] = [];
  const zs: number[] = [];
  const ys: number[] = [];
  const adjMaps: Array<Map<number, { cls: number; oneway: number }>> = [];

  const qKey = (qx: number, qz: number) => (qx + 16384) * 32768 + (qz + 16384);

  const getOrCreateNode = (wx: number, wz: number, wy: number): number => {
    const qx = Math.round(wx * 2);
    const qz = Math.round(wz * 2);
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const bucket = nodeBuckets.get(qKey(qx + ox, qz + oz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const nid = bucket[i];
          if (Math.hypot(xs[nid] - wx, zs[nid] - wz) <= 0.35) {
            return nid;
          }
        }
      }
    }
    const id = xs.length;
    xs.push(wx);
    zs.push(wz);
    ys.push(wy);
    adjMaps.push(new Map());
    const k = qKey(qx, qz);
    let b = nodeBuckets.get(k);
    if (!b) {
      b = [];
      nodeBuckets.set(k, b);
    }
    b.push(id);
    return id;
  };

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tunnel || r.bridge || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue; // Only at-grade vehicular roads participate in ground junction graph
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;
    let prevId = -1;
    for (let k = 0; k < n; k++) {
      const wx = tileCenterX + pts[k * 2] * 0.1;
      const wz = tileCenterZ + pts[k * 2 + 1] * 0.1;
      const wy = heightBase + (r.yDm && r.yDm[k] !== undefined ? r.yDm[k] * 0.1 : 0);
      const id = getOrCreateNode(wx, wz, wy);
      if (prevId >= 0 && prevId !== id) {
        const m0 = adjMaps[prevId];
        const prev0 = m0.get(id);
        if (!prev0 || r.roadClass < prev0.cls) m0.set(id, { cls: r.roadClass, oneway: r.oneway });
        const m1 = adjMaps[id];
        const prev1 = m1.get(prevId);
        if (!prev1 || r.roadClass < prev1.cls) m1.set(prevId, { cls: r.roadClass, oneway: r.oneway });
      }
      prevId = id;
    }
  }

  const nodeCount = xs.length;
  const offsets = new Int32Array(nodeCount + 1);
  let edgeCount = 0;
  for (let i = 0; i < nodeCount; i++) {
    offsets[i] = edgeCount;
    edgeCount += adjMaps[i].size;
  }
  offsets[nodeCount] = edgeCount;

  const neighbors = new Int32Array(edgeCount);
  const roadClass = new Uint8Array(edgeCount);
  const oneway = new Uint8Array(edgeCount);
  const nameIdx = new Int32Array(edgeCount);
  nameIdx.fill(-1);

  let cursor = 0;
  for (let i = 0; i < nodeCount; i++) {
    const m = adjMaps[i];
    const keys = Array.from(m.keys()).sort((a, b) => a - b);
    for (let j = 0; j < keys.length; j++) {
      const v = keys[j];
      const info = m.get(v)!;
      neighbors[cursor] = v;
      roadClass[cursor] = info.cls;
      oneway[cursor] = info.oneway === 1 ? 1 : info.oneway === -1 ? 2 : 0;
      cursor++;
    }
  }

  return {
    nodeCount,
    edgeCount,
    x: Float32Array.from(xs),
    z: Float32Array.from(zs),
    y: Float32Array.from(ys),
    offsets,
    neighbors,
    roadClass,
    oneway,
    nameIdx,
    names: [],
  };
}

export interface JunctionLeg {
  /** Graph node belonging to the junction cluster where this leg starts */
  fromNode: number;
  /** Graph node outside the junction cluster this leg goes toward */
  toNode: number;
  /** Unit outgoing direction from `fromNode` toward `toNode` */
  dirX: number;
  dirZ: number;
  /** Angle around junction center in radians [-PI, PI] */
  angle: number;
  /** Width in meters */
  widthM: number;
  roadClass: number;
  /** Edge length in meters (fromNode to toNode) */
  edgeLenM: number;
  /** Corner radius assigned to this leg's class */
  cornerRadiusM: number;
  /** Trim distance along edge from `fromNode` toward `toNode` */
  trimDistM: number;
  /** Local tile coords of `fromNode` */
  originX: number;
  originZ: number;
  /** Local tile coords of cut centerline point */
  cutX: number;
  cutZ: number;
  /** Local tile coords of left edge at cut point (looking outward along dir) */
  leftX: number;
  leftZ: number;
  /** Local tile coords of right edge at cut point (looking outward along dir) */
  rightX: number;
  rightZ: number;
  /** True if this leg qualifies for stop line / zebra markings */
  hasStopLine: boolean;
  hasCrosswalk: boolean;
}

export interface JunctionCornerCurve {
  legIndexA: number;
  legIndexB: number;
  /** Ordered curve vertices in tile-local XZ from leg A right edge to leg B left edge */
  ptsX: number[];
  ptsZ: number[];
  /** Unit outward normal at each curve vertex (pointing away from junction interior) */
  outNX: number[];
  outNZ: number[];
  isStraight: boolean;
  effectiveRadiusM: number;
}

export interface ClippedJunctionPoly {
  polyX: number[];
  polyZ: number[];
  polyEdgeIsLeg: boolean[];
  /** For each outer polygon edge `i -> (i+1)%N`, true if newly cut facing a lower-level road (never overloaded into polyEdgeIsLeg). */
  polyEdgeIsCutOverLowerRoad?: boolean[];
  /** Optional interior hole rings in tile-local XZ. */
  holes?: Array<{ x: number[]; z: number[] }>;
  /** Parallel per-hole edge flags marking edges carved over a lower-level road. */
  cutOverLowerRoadHoleEdges?: boolean[][];
  /** Triangulated indices into concat(outer, ...holes) with upward (+Y) winding. */
  triIndices: number[];
}

export interface ComputedJunction {
  id: string;
  /** Global world center XZ */
  worldCenterX: number;
  worldCenterZ: number;
  /** Tile-local center XZ */
  centerX: number;
  centerZ: number;
  /** True if junction center lies inside this tile's owned bounds [minX, maxX) x [minZ, maxZ) */
  ownedByTile: boolean;
  /** Graph node IDs clustered into this junction (sorted ascending) */
  nodeIds: number[];
  /** Min roadClass among all legs */
  minRoadClass: number;
  legs: JunctionLeg[];
  corners: JunctionCornerCurve[];
  /** Simple non-self-intersecting polygon boundary in tile-local XZ */
  polyX: number[];
  polyZ: number[];
  /** For each polygon edge `i -> (i+1)%N`, true if it is a leg mouth edge (no skirt!) */
  polyEdgeIsLeg: boolean[];
  /** Fitted junction plane Y at (centerX, centerZ) in game meters (includes unified Y offset) */
  surfaceY: number;
  /** Fitted junction plane slope dY/dX (clamped so hypot(planeSlopeX, planeSlopeZ) <= 0.12) */
  planeSlopeX: number;
  /** Fitted junction plane slope dY/dZ (clamped so hypot(planeSlopeX, planeSlopeZ) <= 0.12) */
  planeSlopeZ: number;
  /** Axis-aligned bounding box in tile-local XZ */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** True if convex hull fallback had to be used */
  usedConvexHull: boolean;
  /** Triangulated polygon indices into (polyX, polyZ) — triples */
  triIndices: number[];
  /** Optional interior hole rings carved when clipping over a lower-level road (experimental). */
  clippedHoles?: Array<{ x: number[]; z: number[] }>;
  /** When `clippedHoles` is present, top-surface triangle indices into concat(polyX/Z, ...clippedHoles). */
  clippedTriIndices?: number[];
  /** Optional additional disconnected polygons retained after clipping over a lower-level road (experimental). */
  extraClippedPolys?: ClippedJunctionPoly[];
  /** For each outer polygon edge `i -> (i+1)%N`, true if newly cut facing a lower-level road (experimental, separate from polyEdgeIsLeg). */
  polyEdgeIsCutOverLowerRoad?: boolean[];
  /** Parallel per-hole edge flags marking edges carved over a lower-level road (experimental). */
  cutOverLowerRoadHoleEdges?: boolean[][];
  /** True when the junction hangs over a depressed trench and is promoted to a bridge deck (experimental). */
  isBridgeDeck?: boolean;
  /** True if a traffic signal lies within JUNCTION_SIGNAL_RADIUS_M of junction center */
  hasTrafficSignal?: boolean;
  /** Optional undirected edge keys pruned as buried dead-end overshoot stubs (skipped during road emission) */
  prunedEdgeKeys?: Set<string>;
}

/** Evaluates a junction's fitted sloped surface plane height at tile-local (lx, lz). */
export function evalJunctionSurfaceY(
  j: Pick<ComputedJunction, 'centerX' | 'centerZ' | 'surfaceY' | 'planeSlopeX' | 'planeSlopeZ'>,
  lx: number,
  lz: number
): number {
  return j.surfaceY + j.planeSlopeX * (lx - j.centerX) + j.planeSlopeZ * (lz - j.centerZ);
}

/**
 * Fits a width-weighted least-squares plane `y = a + bx*(x-cx) + bz*(z-cz)` to leg cut-point heights,
 * clamping the gradient magnitude to `maxSlope` (default 12%). Falls back gracefully for collinear/2-leg cases.
 */
export function fitJunctionPlane(
  cx: number,
  cz: number,
  ptsX: ReadonlyArray<number>,
  ptsZ: ReadonlyArray<number>,
  ptsY: ReadonlyArray<number>,
  weights: ReadonlyArray<number>,
  maxSlope = JUNCTION_MAX_PLANE_SLOPE
): { a: number; bx: number; bz: number } {
  const n = ptsX.length;
  if (n === 0) return { a: 0, bx: 0, bz: 0 };

  let sW = 0;
  let sX = 0;
  let sZ = 0;
  let sY = 0;
  let sXX = 0;
  let sXZ = 0;
  let sZZ = 0;
  let sXY = 0;
  let sZY = 0;

  for (let i = 0; i < n; i++) {
    const w = Math.max(0.1, weights[i]);
    const dx = ptsX[i] - cx;
    const dz = ptsZ[i] - cz;
    const y = ptsY[i];
    sW += w;
    sX += w * dx;
    sZ += w * dz;
    sY += w * y;
    sXX += w * dx * dx;
    sXZ += w * dx * dz;
    sZZ += w * dz * dz;
    sXY += w * dx * y;
    sZY += w * dz * y;
  }

  const meanY = sW > 0 ? sY / sW : 0;
  if (n === 1 || sW <= 1e-6) return { a: meanY, bx: 0, bz: 0 };

  // Centered covariance matrix for numerical stability
  const meanX = sX / sW;
  const meanZ = sZ / sW;
  const cXX = sXX - sW * meanX * meanX;
  const cXZ = sXZ - sW * meanX * meanZ;
  const cZZ = sZZ - sW * meanZ * meanZ;
  const cXY = sXY - sW * meanX * meanY;
  const cZY = sZY - sW * meanZ * meanY;

  let bx = 0;
  let bz = 0;
  const det = cXX * cZZ - cXZ * cXZ;
  if (det > 1e-2) {
    bx = (cZZ * cXY - cXZ * cZY) / det;
    bz = (cXX * cZY - cXZ * cXY) / det;
  } else {
    // Rank-deficient (e.g. 2 legs or collinear legs): fit slope along principal direction only
    const trace = cXX + cZZ;
    if (trace > 1e-2) {
      // Eigenvector of 2x2 symmetric matrix for largest eigenvalue
      const diff = cXX - cZZ;
      const rad = Math.hypot(diff, 2 * cXZ);
      const lambda = 0.5 * (trace + rad);
      let vx = cXZ;
      let vz = lambda - cXX;
      if (Math.hypot(vx, vz) < 1e-6) {
        vx = lambda - cZZ;
        vz = cXZ;
      }
      const vLen = Math.hypot(vx, vz) || 1;
      vx /= vLen;
      vz /= vLen;
      const num = vx * cXY + vz * cZY;
      const den = vx * (cXX * vx + cXZ * vz) + vz * (cXZ * vx + cZZ * vz);
      if (den > 1e-2) {
        const slopeAlong = num / den;
        bx = slopeAlong * vx;
        bz = slopeAlong * vz;
      }
    }
  }

  if (!Number.isFinite(bx) || !Number.isFinite(bz)) {
    bx = 0;
    bz = 0;
  }

  const grad = Math.hypot(bx, bz);
  if (grad > maxSlope && grad > 1e-9) {
    const scale = maxSlope / grad;
    bx *= scale;
    bz *= scale;
  }

  // Recompute intercept so clamped plane stays vertically centered on weighted leg cut heights
  const a = meanY - bx * meanX - bz * meanZ;
  return { a: Number.isFinite(a) ? a : meanY, bx, bz };
}

export interface JunctionDebugData {
  /** Line segment pairs (6 floats per segment: x0,y0,z0, x1,y1,z1) for polygon wireframes */
  polygonLines: Float32Array;
  /** Line segment pairs for leg cut-point crosshairs */
  cutPointMarkers: Float32Array;
}

export interface SplitRoadSegment {
  road: RenderRoad;
  /** True if this split run connects to a junction at its start vertex (index 0) */
  startJunction: ComputedJunction | null;
  startLeg: JunctionLeg | null;
  /** True if this split run connects to a junction at its end vertex (last index) */
  endJunction: ComputedJunction | null;
  endLeg: JunctionLeg | null;
  /** True if this segment was entirely consumed inside a junction cluster */
  consumed: boolean;
}

function normalizeAngleDiffPositive(a: number, b: number): number {
  let d = b - a;
  while (d <= 0) d += Math.PI * 2;
  while (d > Math.PI * 2) d -= Math.PI * 2;
  return d;
}

function pointInPolygonXZ(x: number, z: number, px: ReadonlyArray<number>, pz: ReadonlyArray<number>): boolean {
  const n = px.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = px[i];
    const zi = pz[i];
    const xj = px[j];
    const zj = pz[j];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-10) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  let t = ((px - ax) * vx + (pz - az) * vz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + vx * t);
  const dz = pz - (az + vz * t);
  return dx * dx + dz * dz;
}

export function pointToPolygonSignedDistXZ(
  x: number,
  z: number,
  px: ReadonlyArray<number>,
  pz: ReadonlyArray<number>,
  maxDistSq = Infinity,
  minX?: number,
  maxX?: number,
  minZ?: number,
  maxZ?: number
): number {
  const n = px.length;
  if (n < 3) return Infinity;
  const outsideBBox =
    minX !== undefined &&
    maxX !== undefined &&
    minZ !== undefined &&
    maxZ !== undefined &&
    (x < minX || x > maxX || z < minZ || z > maxZ);
  let bestSq = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dSq = pointToSegmentDistSq(x, z, px[j], pz[j], px[i], pz[i]);
    if (dSq < bestSq) bestSq = dSq;
  }
  if (bestSq > maxDistSq && (outsideBBox || !pointInPolygonXZ(x, z, px, pz))) {
    return Infinity;
  }
  const d = Math.sqrt(bestSq);
  if (outsideBBox) return d;
  return pointInPolygonXZ(x, z, px, pz) ? -d : d;
}

function segmentsProperlyIntersect(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const d1x = bx - ax;
  const d1z = bz - az;
  const d2x = dx - cx;
  const d2z = dz - cz;
  const denom = d1x * d2z - d1z * d2x;
  if (Math.abs(denom) < 1e-9) return false;
  const acx = cx - ax;
  const acz = cz - az;
  const t = (acx * d2z - acz * d2x) / denom;
  const u = (acx * d1z - acz * d1x) / denom;
  return t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4;
}

export function isPolygonSelfIntersecting(px: ReadonlyArray<number>, pz: ReadonlyArray<number>): boolean {
  const n = px.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const i1 = (i + 1) % n;
    const ax = px[i], az = pz[i], bx = px[i1], bz = pz[i1];
    const aMinX = ax < bx ? ax : bx;
    const aMaxX = ax > bx ? ax : bx;
    const aMinZ = az < bz ? az : bz;
    const aMaxZ = az > bz ? az : bz;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const j1 = (j + 1) % n;
      const cx = px[j], cz = pz[j], dx = px[j1], dz = pz[j1];
      const bMinX = cx < dx ? cx : dx;
      const bMaxX = cx > dx ? cx : dx;
      if (bMaxX < aMinX || bMinX > aMaxX) continue;
      const bMinZ = cz < dz ? cz : dz;
      const bMaxZ = cz > dz ? cz : dz;
      if (bMaxZ < aMinZ || bMinZ > aMaxZ) continue;
      if (segmentsProperlyIntersect(ax, az, bx, bz, cx, cz, dx, dz)) {
        return true;
      }
    }
  }
  return false;
}

/** Andrew's monotone chain convex hull returning counterclockwise-or-consistent hull vertices */
function computeConvexHull(ptsX: ReadonlyArray<number>, ptsZ: ReadonlyArray<number>): { x: number[]; z: number[] } {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < ptsX.length; i++) {
    pts.push([ptsX[i], ptsZ[i]]);
  }
  pts.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  // Deduplicate nearly identical points
  const uniq: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    if (uniq.length === 0 || Math.hypot(pts[i][0] - uniq[uniq.length - 1][0], pts[i][1] - uniq[uniq.length - 1][1]) > 0.02) {
      uniq.push(pts[i]);
    }
  }
  if (uniq.length < 3) {
    return { x: uniq.map((p) => p[0]), z: uniq.map((p) => p[1]) };
  }
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Array<[number, number]> = [];
  for (let i = 0; i < uniq.length; i++) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], uniq[i]) <= 0) {
      lower.pop();
    }
    lower.push(uniq[i]);
  }
  const upper: Array<[number, number]> = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], uniq[i]) <= 0) {
      upper.pop();
    }
    upper.push(uniq[i]);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return { x: hull.map((p) => p[0]), z: hull.map((p) => p[1]) };
}

/**
 * Signed polygon area in XZ plane (> 0 if clockwise when viewed from +Y, < 0 if CCW).
 */
function signedAreaXZ(px: ReadonlyArray<number>, pz: ReadonlyArray<number>): number {
  const n = px.length;
  let s = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    s += (px[j] - px[i]) * (pz[j] + pz[i]);
  }
  return 0.5 * s;
}

function queryGraphNodesInBox(
  topo: GlobalGraphTopology,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): number[] {
  const invCell = 1 / topo.cellSize;
  const c0 = Math.max(0, Math.min(topo.gridCols - 1, Math.floor((minX - topo.originX) * invCell)));
  const c1 = Math.max(0, Math.min(topo.gridCols - 1, Math.floor((maxX - topo.originX) * invCell)));
  const r0 = Math.max(0, Math.min(topo.gridRows - 1, Math.floor((minZ - topo.originZ) * invCell)));
  const r1 = Math.max(0, Math.min(topo.gridRows - 1, Math.floor((maxZ - topo.originZ) * invCell)));

  const out: number[] = [];
  const gx = topo.graph.x;
  const gz = topo.graph.z;
  for (let r = r0; r <= r1; r++) {
    const rowOff = r * topo.gridCols;
    for (let c = c0; c <= c1; c++) {
      const ci = rowOff + c;
      const s = topo.cellStarts[ci];
      const e = topo.cellStarts[ci + 1];
      for (let k = s; k < e; k++) {
        const nid = topo.cellNodes[k];
        const x = gx[nid];
        const z = gz[nid];
        if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
          out.push(nid);
        }
      }
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

/** Local spatial hash for matching RenderRoad vertices to global graph nodes within 0.35 m */
class LocalNodeMatcher {
  private readonly cellSize = 2.0;
  private readonly buckets = new Map<number, number[]>();
  private readonly gx: Float32Array;
  private readonly gz: Float32Array;
  private readonly centerX: number;
  private readonly centerZ: number;

  constructor(topo: GlobalGraphTopology, nodeIds: ReadonlyArray<number>, centerX: number, centerZ: number) {
    this.gx = topo.graph.x;
    this.gz = topo.graph.z;
    this.centerX = centerX;
    this.centerZ = centerZ;
    for (let i = 0; i < nodeIds.length; i++) {
      const nid = nodeIds[i];
      const cx = Math.floor((this.gx[nid] - centerX) / this.cellSize);
      const cz = Math.floor((this.gz[nid] - centerZ) / this.cellSize);
      const k = (cx + 4096) * 8192 + (cz + 4096);
      let b = this.buckets.get(k);
      if (!b) {
        b = [];
        this.buckets.set(k, b);
      }
      b.push(nid);
    }
  }

  match(lx: number, lz: number, maxDist = JUNCTION_VERTEX_MATCH_RADIUS_M): number {
    const cx = Math.floor(lx / this.cellSize);
    const cz = Math.floor(lz / this.cellSize);
    let bestId = -1;
    let bestSq = maxDist * maxDist;
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const k = (cx + ox + 4096) * 8192 + (cz + oz + 4096);
        const b = this.buckets.get(k);
        if (!b) continue;
        for (let i = 0; i < b.length; i++) {
          const nid = b[i];
          const dx = this.gx[nid] - this.centerX - lx;
          const dz = this.gz[nid] - this.centerZ - lz;
          const dSq = dx * dx + dz * dz;
          if (dSq <= bestSq) {
            bestSq = dSq;
            bestId = nid;
          }
        }
      }
    }
    return bestId;
  }
}

/** Union-find helper */
class UnionFind {
  parent: Int32Array;
  constructor(size: number) {
    this.parent = new Int32Array(size);
    for (let i = 0; i < size; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== r) {
      const p = this.parent[x];
      this.parent[x] = r;
      x = p;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
  }
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function isCurveTurningMonotonic(ptsX: ReadonlyArray<number>, ptsZ: ReadonlyArray<number>): boolean {
  const n = ptsX.length;
  if (n < 3) return true;
  let sign = 0;
  for (let i = 1; i < n - 1; i++) {
    const ax = ptsX[i] - ptsX[i - 1];
    const az = ptsZ[i] - ptsZ[i - 1];
    const bx = ptsX[i + 1] - ptsX[i];
    const bz = ptsZ[i + 1] - ptsZ[i];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la < 1e-5 || lb < 1e-5) continue;
    const cross = ax * bz - az * bx;
    const eps = 1e-4 * la * lb;
    if (Math.abs(cross) <= eps) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function buildStraightCornerCurve(
  legA: JunctionLeg,
  legB: JunctionLeg,
  legIndexA: number,
  legIndexB: number,
  polyCenterX: number,
  polyCenterZ: number
): JunctionCornerCurve {
  const ax = legA.rightX;
  const az = legA.rightZ;
  const bx = legB.leftX;
  const bz = legB.leftZ;
  // Walking clockwise from legA.right to legB.left, outward normal is (+dz, -dx)
  const dx = bx - ax;
  const dz = bz - az;
  const nl = Math.hypot(dx, dz) || 1;
  let onx = dz / nl;
  let onz = -dx / nl;
  const mx = 0.5 * (ax + bx) - polyCenterX;
  const mz = 0.5 * (az + bz) - polyCenterZ;
  const legNx = 0.5 * (-legA.dirZ + legB.dirZ);
  const legNz = 0.5 * (legA.dirX - legB.dirX);
  if (onx * legNx + onz * legNz < 0 && onx * mx + onz * mz < 0) {
    onx = -onx;
    onz = -onz;
  }
  return {
    legIndexA,
    legIndexB,
    ptsX: [ax, bx],
    ptsZ: [az, bz],
    outNX: [-legA.dirZ, legB.dirZ],
    outNZ: [legA.dirX, -legB.dirX],
    isStraight: true,
    effectiveRadiusM: 0,
  };
}

/**
 * Computes the corner curve between leg A's right edge endpoint and leg B's left edge endpoint.
 * Guarantees turning monotonicity (no sign flips / zigzags) and exact endpoint normals.
 */
function buildCornerCurve(
  legA: JunctionLeg,
  legB: JunctionLeg,
  legIndexA: number,
  legIndexB: number,
  angularGap: number,
  targetRadiusM: number,
  polyCenterX: number,
  polyCenterZ: number
): JunctionCornerCurve {
  const ax = legA.rightX;
  const az = legA.rightZ;
  const bx = legB.leftX;
  const bz = legB.leftZ;

  // Inward tangent directions along each leg toward the junction
  const tAx = -legA.dirX;
  const tAz = -legA.dirZ;
  const tBx = -legB.dirX;
  const tBz = -legB.dirZ;

  const chord = Math.hypot(bx - ax, bz - az);
  // Nearly collinear (< 20° deviation from 180°): join with straight line
  if (Math.abs(angularGap - Math.PI) < COLLINEAR_RAD || chord < 0.25 || targetRadiusM < 0.25) {
    return buildStraightCornerCurve(legA, legB, legIndexA, legIndexB, polyCenterX, polyCenterZ);
  }

  // Compute intersection of inward tangent rays from A and B for convex corners (< PI)
  let hA = Math.min(targetRadiusM * 0.5523, chord * 0.35);
  let hB = hA;
  let rayIntX = 0;
  let rayIntZ = 0;
  let hasRayInt = false;

  if (angularGap < Math.PI - COLLINEAR_RAD) {
    const denom = tAx * tBz - tAz * tBx;
    if (Math.abs(denom) > 1e-4) {
      const abx = bx - ax;
      const abz = bz - az;
      const u = (abx * tBz - abz * tBx) / denom;
      const v = (abx * tAz - abz * tAx) / denom;
      if (u > 0.05 && v > 0.05) {
        hasRayInt = true;
        rayIntX = ax + tAx * u;
        rayIntZ = az + tAz * u;
        const cap = Math.min(targetRadiusM * 1.4, Math.max(0.5, chord * 0.8));
        hA = Math.min(u * 0.65, cap);
        hB = Math.min(v * 0.65, cap);
      }
    }
  } else {
    // Reflex corner (> PI, e.g. outer side of a degree-2 bend): gentle rounded arc
    const rClamp = Math.min(targetRadiusM * 0.4, chord * 0.25);
    hA = rClamp;
    hB = rClamp;
  }

  const sampleCubic = (scale: number): { ptsX: number[]; ptsZ: number[] } => {
    const c1x = ax + tAx * (hA * scale);
    const c1z = az + tAz * (hA * scale);
    const c2x = bx + tBx * (hB * scale);
    const c2z = bz + tBz * (hB * scale);
    const approxLen =
      Math.hypot(c1x - ax, c1z - az) +
      Math.hypot(c2x - c1x, c2z - c1z) +
      Math.hypot(bx - c2x, bz - c2z);
    const segs = Math.max(2, Math.min(16, Math.ceil(approxLen / JUNCTION_CURVE_SAMPLE_STEP_M)));
    const sx: number[] = [];
    const sz: number[] = [];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const mt = 1 - t;
      sx.push(mt * mt * mt * ax + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * bx);
      sz.push(mt * mt * mt * az + 3 * mt * mt * t * c1z + 3 * mt * t * t * c2z + t * t * t * bz);
    }
    return { ptsX: sx, ptsZ: sz };
  };

  let chosenPts: { ptsX: number[]; ptsZ: number[] } | null = null;
  let effectiveScale = 1;
  for (const scale of [1.0, 0.7, 0.45, 0.25]) {
    const cand = sampleCubic(scale);
    if (isCurveTurningMonotonic(cand.ptsX, cand.ptsZ)) {
      chosenPts = cand;
      effectiveScale = scale;
      break;
    }
  }

  // Guaranteed-monotonic fallback for convex corners: quadratic Bezier at ray intersection
  if (!chosenPts && hasRayInt) {
    const approxLen = Math.hypot(rayIntX - ax, rayIntZ - az) + Math.hypot(bx - rayIntX, bz - rayIntZ);
    const segs = Math.max(2, Math.min(16, Math.ceil(approxLen / JUNCTION_CURVE_SAMPLE_STEP_M)));
    const sx: number[] = [];
    const sz: number[] = [];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const mt = 1 - t;
      sx.push(mt * mt * ax + 2 * mt * t * rayIntX + t * t * bx);
      sz.push(mt * mt * az + 2 * mt * t * rayIntZ + t * t * bz);
    }
    if (isCurveTurningMonotonic(sx, sz)) {
      chosenPts = { ptsX: sx, ptsZ: sz };
      effectiveScale = 0.85;
    }
  }

  if (!chosenPts) {
    return buildStraightCornerCurve(legA, legB, legIndexA, legIndexB, polyCenterX, polyCenterZ);
  }

  const { ptsX, ptsZ } = chosenPts;

  // Exact tangent-matched outward normals:
  // At leg A right edge, outward normal matches leg A right vector (-dirZ, dirX)
  // At leg B left edge, outward normal matches leg B left vector (dirZ, -dirX)
  const outNX: number[] = new Array(ptsX.length);
  const outNZ: number[] = new Array(ptsX.length);
  outNX[0] = -legA.dirZ;
  outNZ[0] = legA.dirX;
  outNX[ptsX.length - 1] = legB.dirZ;
  outNZ[ptsX.length - 1] = -legB.dirX;
  for (let s = 1; s < ptsX.length - 1; s++) {
    const dx = ptsX[s + 1] - ptsX[s - 1];
    const dz = ptsZ[s + 1] - ptsZ[s - 1];
    const len = Math.hypot(dx, dz) || 1;
    let nx = dz / len;
    let nz = -dx / len;
    const radX = ptsX[s] - polyCenterX;
    const radZ = ptsZ[s] - polyCenterZ;
    const radDot = nx * radX + nz * radZ;
    const prevDot = nx * outNX[s - 1] + nz * outNZ[s - 1];
    if (radDot < -0.05 || (Math.abs(radDot) <= 0.05 && prevDot < -0.5)) {
      nx = -nx;
      nz = -nz;
    }
    outNX[s] = nx;
    outNZ[s] = nz;
  }

  return {
    legIndexA,
    legIndexB,
    ptsX,
    ptsZ,
    outNX,
    outNZ,
    isStraight: false,
    effectiveRadiusM: targetRadiusM * effectiveScale,
  };
}

export function minDrivableCenterRadiusForDeg2(roadClass: number, halfWidthM: number): number {
  if (roadClass <= 0) return Math.max(12.0, halfWidthM + 5.0);
  if (roadClass === 1) return Math.max(10.0, halfWidthM + 4.5);
  if (roadClass === 2) return Math.max(8.5, halfWidthM + 4.0);
  if (roadClass === 3) return Math.max(7.0, halfWidthM + 3.5);
  return Math.max(6.0, halfWidthM + 3.0);
}

function normalizeAngleDeltaSigned(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Computes the symmetric tangent trim distance along both legs of a same-origin degree-2 bend
 * to achieve a drivable constant-radius circular fillet (clamped to available edge lengths).
 */
function computeDeg2FilletTrimDist(legA: JunctionLeg, legB: JunctionLeg): number | null {
  if (legA.fromNode !== legB.fromNode) return null;
  const dot = Math.max(-1, Math.min(1, legA.dirX * legB.dirX + legA.dirZ * legB.dirZ));
  const theta = Math.acos(dot);
  if (!Number.isFinite(theta) || theta < 0.08 || theta >= Math.PI - COLLINEAR_RAD) {
    return null;
  }
  const half = theta * 0.5;
  const tanHalf = Math.tan(half);
  if (tanHalf < 1e-4) return null;

  const minTA = Math.max(1.5, Math.min(JUNCTION_MIN_TRIM_PAD_M + legA.widthM * 0.15, 2.5));
  const minTB = Math.max(1.5, Math.min(JUNCTION_MIN_TRIM_PAD_M + legB.widthM * 0.15, 2.5));
  const maxTA = Math.min(JUNCTION_MAX_TRIM_M, legA.edgeLenM * JUNCTION_MAX_EDGE_TRIM_FRAC);
  const maxTB = Math.min(JUNCTION_MAX_TRIM_M, legB.edgeLenM * JUNCTION_MAX_EDGE_TRIM_FRAC);
  const commonMinT = Math.max(minTA, minTB);
  const commonMaxT = Math.min(maxTA, maxTB);
  if (commonMaxT <= 0.5) return 0.5;

  const roadClass = Math.min(legA.roadClass, legB.roadClass);
  const hwMax = 0.5 * Math.max(legA.widthM, legB.widthM);
  const targetCenterR = minDrivableCenterRadiusForDeg2(roadClass, hwMax);
  const idealT = targetCenterR / tanHalf;
  // Ensure inner curb never self-intersects when space permits
  const nonOverlapT = hwMax / tanHalf;
  const desiredT = Math.max(idealT, nonOverlapT + 0.35);

  if (commonMaxT < commonMinT) {
    return Math.max(0.5, commonMaxT);
  }
  return Math.max(commonMinT, Math.min(commonMaxT, desiredT));
}

/**
 * Builds exact tangent-continuous circular fillet arcs (smoothstep-blended in radius if the two
 * legs differ in width) for both the inner and outer sides of a same-origin degree-2 bend.
 */
function buildDeg2FilletCurves(
  legs: ReadonlyArray<JunctionLeg>,
  centerX: number,
  centerZ: number
): {
  corners: JunctionCornerCurve[];
  polyX: number[];
  polyZ: number[];
  polyEdgeIsLeg: boolean[];
} | null {
  if (legs.length !== 2) return null;
  const leg0 = legs[0];
  const leg1 = legs[1];
  if (leg0.fromNode !== leg1.fromNode) return null;
  // Require nearly symmetric trim so the fillet circle stays tangent to both actual leg mouths
  if (Math.abs(leg0.trimDistM - leg1.trimDistM) > 0.25) return null;

  const dot = Math.max(-1, Math.min(1, leg0.dirX * leg1.dirX + leg0.dirZ * leg1.dirZ));
  const theta = Math.acos(dot);
  if (!Number.isFinite(theta) || theta < 0.08 || theta >= Math.PI - COLLINEAR_RAD) {
    return null;
  }

  const half = theta * 0.5;
  const sinHalf = Math.sin(half);
  const tanHalf = Math.tan(half);
  if (sinHalf < 1e-4 || tanHalf < 1e-4) return null;

  const tRef = 0.5 * (leg0.trimDistM + leg1.trimDistM);
  const rCenter = tRef * tanHalf;
  const bx = leg0.dirX + leg1.dirX;
  const bz = leg0.dirZ + leg1.dirZ;
  const bLen = Math.hypot(bx, bz);
  if (bLen < 1e-4) return null;

  const dCenter = rCenter / sinHalf;
  const arcCx = leg0.originX + (bx / bLen) * dCenter;
  const arcCz = leg0.originZ + (bz / bLen) * dCenter;

  const sampleArcCorner = (
    legIndexA: number,
    legIndexB: number,
    isInner: boolean
  ): JunctionCornerCurve | null => {
    const legA = legs[legIndexA];
    const legB = legs[legIndexB];
    const ax = legA.rightX;
    const az = legA.rightZ;
    const bxp = legB.leftX;
    const bzp = legB.leftZ;

    const r0 = Math.hypot(ax - arcCx, az - arcCz);
    const r1 = Math.hypot(bxp - arcCx, bzp - arcCz);
    if (isInner && Math.min(r0, r1) < 0.25) return null;
    if (!isInner && Math.min(r0, r1) < 0.5) return null;

    const ang0 = Math.atan2(az - arcCz, ax - arcCx);
    const ang1 = Math.atan2(bzp - arcCz, bxp - arcCx);
    const delta = normalizeAngleDeltaSigned(ang0, ang1);
    const absDelta = Math.abs(delta);
    if (absDelta < 0.05) return null;

    const avgR = 0.5 * (r0 + r1);
    const arcLen = avgR * absDelta;
    const segs = Math.max(
      4,
      Math.min(20, Math.ceil(Math.max(arcLen / 1.2, absDelta / (Math.PI / 14))))
    );

    const ptsX = new Array<number>(segs + 1);
    const ptsZ = new Array<number>(segs + 1);
    const outNX = new Array<number>(segs + 1);
    const outNZ = new Array<number>(segs + 1);

    for (let s = 0; s <= segs; s++) {
      if (s === 0) {
        ptsX[0] = ax;
        ptsZ[0] = az;
        outNX[0] = -legA.dirZ;
        outNZ[0] = legA.dirX;
        continue;
      }
      if (s === segs) {
        ptsX[segs] = bxp;
        ptsZ[segs] = bzp;
        outNX[segs] = legB.dirZ;
        outNZ[segs] = -legB.dirX;
        continue;
      }
      const u = s / segs;
      const su = u * u * (3 - 2 * u);
      const r = r0 + (r1 - r0) * su;
      const ang = ang0 + delta * u;
      const px = arcCx + Math.cos(ang) * r;
      const pz = arcCz + Math.sin(ang) * r;
      ptsX[s] = px;
      ptsZ[s] = pz;
      const rx = isInner ? arcCx - px : px - arcCx;
      const rz = isInner ? arcCz - pz : pz - arcCz;
      const rl = Math.hypot(rx, rz) || 1;
      outNX[s] = rx / rl;
      outNZ[s] = rz / rl;
    }

    if (!isCurveTurningMonotonic(ptsX, ptsZ)) return null;

    return {
      legIndexA,
      legIndexB,
      ptsX,
      ptsZ,
      outNX,
      outNZ,
      isStraight: false,
      effectiveRadiusM: isInner ? Math.min(r0, r1) : Math.max(r0, r1),
    };
  };

  const gap01 = normalizeAngleDiffPositive(leg0.angle, leg1.angle);
  const inner01 = gap01 < Math.PI;
  const c0 = sampleArcCorner(0, 1, inner01);
  const c1 = sampleArcCorner(1, 0, !inner01);
  if (!c0 || !c1) return null;

  // Guard against any degenerate inversion relative to junction center
  void centerX;
  void centerZ;

  const corners = [c0, c1];
  const polyX: number[] = [];
  const polyZ: number[] = [];
  const polyEdgeIsLeg: boolean[] = [];
  for (let i = 0; i < 2; i++) {
    const legA = legs[i];
    polyX.push(legA.leftX);
    polyZ.push(legA.leftZ);
    polyEdgeIsLeg.push(true);
    const curve = corners[i];
    for (let s = 0; s < curve.ptsX.length - 1; s++) {
      polyX.push(curve.ptsX[s]);
      polyZ.push(curve.ptsZ[s]);
      polyEdgeIsLeg.push(false);
    }
  }
  if (polyX.length < 3 || isPolygonSelfIntersecting(polyX, polyZ)) return null;
  return { corners, polyX, polyZ, polyEdgeIsLeg };
}

/**
 * Computes junction polygon boundary from ordered legs and per-corner radii,
 * checking for self-intersection and falling back to halved radii -> zero radii ->
 * collapsed acute-fork split apex (non-self-intersecting, no hull) -> emergency convex hull.
 */
function buildJunctionPolygon(
  legs: JunctionLeg[],
  centerX: number,
  centerZ: number,
  fixAcuteCollapseSegCross = false
): {
  corners: JunctionCornerCurve[];
  polyX: number[];
  polyZ: number[];
  polyEdgeIsLeg: boolean[];
  usedConvexHull: boolean;
  triIndices: number[];
} {
  const k = legs.length;
  const radii: number[] = new Array(k);
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    radii[i] = Math.min(legs[i].cornerRadiusM, legs[j].cornerRadiusM);
  }

  let corners: JunctionCornerCurve[] = [];
  let polyX: number[] = [];
  let polyZ: number[] = [];
  let polyEdgeIsLeg: boolean[] = [];
  let usedConvexHull = false;

  const assemble = (): void => {
    corners = [];
    polyX = [];
    polyZ = [];
    polyEdgeIsLeg = [];
    for (let i = 0; i < k; i++) {
      const legA = legs[i];
      const nextIdx = (i + 1) % k;
      const legB = legs[nextIdx];
      const gap = normalizeAngleDiffPositive(legA.angle, legB.angle);

      // Push leg A left edge -> leg A right edge (exact leg mouth edge)
      polyX.push(legA.leftX);
      polyZ.push(legA.leftZ);
      polyEdgeIsLeg.push(true); // edge legStartIdx -> legStartIdx+1 is the leg mouth

      const curve = buildCornerCurve(legA, legB, i, nextIdx, gap, radii[i], centerX, centerZ);
      corners.push(curve);

      // Push right edge + interior curve samples (stop before curve end which is legB.left)
      for (let s = 0; s < curve.ptsX.length - 1; s++) {
        polyX.push(curve.ptsX[s]);
        polyZ.push(curve.ptsZ[s]);
        polyEdgeIsLeg.push(false);
      }
    }
  };

  /**
   * Resolves bowtie self-intersections between adjacent acute-angle legs by advancing
   * their mouths to a non-overlapping distance OR collapsing the inverted inner corner
   * (legA.right <-> legB.left) onto a shared split apex.
   */
  const tryAssembleWithAcuteCollapse = (): boolean => {
    const attemptCollapse = (collapseOnInnerGap: boolean): boolean => {
      // Check each adjacent corner (legA.right -> legB.left); if legA's mouth overlaps legB's mouth
      // (or, on fallback, goes backwards relative to the radial ordering around center), merge those
      // two inner vertices at their midpoint.
      const cCorners: JunctionCornerCurve[] = [];
      const rightXArr = new Array<number>(k);
      const rightZArr = new Array<number>(k);
      const leftXArr = new Array<number>(k);
      const leftZArr = new Array<number>(k);
      for (let i = 0; i < k; i++) {
        leftXArr[i] = legs[i].leftX;
        leftZArr[i] = legs[i].leftZ;
        rightXArr[i] = legs[i].rightX;
        rightZArr[i] = legs[i].rightZ;
      }

      for (let i = 0; i < k; i++) {
        const ni = (i + 1) % k;
        const a = legs[i];
        const b = legs[ni];
        const gap = normalizeAngleDiffPositive(a.angle, b.angle);
        if (gap < Math.PI * 0.45) {
          // Test whether legA.right and legB.left cross in angular order around center
          const angR = Math.atan2(rightZArr[i] - centerZ, rightXArr[i] - centerX);
          const angL = Math.atan2(leftZArr[ni] - centerZ, leftXArr[ni] - centerX);
          const innerGap = normalizeAngleDiffPositive(angR, angL);
          let segCross: boolean;
          if (fixAcuteCollapseSegCross) {
            // Proper segment-segment intersection between leg mouth i (left->right) and leg mouth ni (left->right).
            const ax = leftXArr[i];
            const az = leftZArr[i];
            const bx = rightXArr[i];
            const bz = rightZArr[i];
            const cx = leftXArr[ni];
            const cz = leftZArr[ni];
            const dx = rightXArr[ni];
            const dz = rightZArr[ni];
            const d1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
            const d2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
            const d3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
            const d4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
            segCross =
              ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
              ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
          } else {
            segCross =
              ((rightXArr[i] - leftXArr[i]) * (leftZArr[ni] - leftZArr[i]) -
                (rightZArr[i] - leftZArr[i]) * (leftXArr[ni] - leftXArr[i])) > 0 &&
              ((leftXArr[ni] - rightXArr[i]) * (rightZArr[ni] - rightZArr[i]) -
                (leftZArr[ni] - rightZArr[i]) * (rightXArr[ni] - rightXArr[i])) < 0;
          }
          if (segCross || (collapseOnInnerGap && innerGap > Math.PI)) {
            // Collapse the inverted inner vertices to their midpoint (clamped outside center)
            const mx = 0.5 * (rightXArr[i] + leftXArr[ni]);
            const mz = 0.5 * (rightZArr[i] + leftZArr[ni]);
            rightXArr[i] = mx;
            rightZArr[i] = mz;
            leftXArr[ni] = mx;
            leftZArr[ni] = mz;
          }
        }
      }

      const buildLoop = (includeCutPts: boolean): { x: number[]; z: number[]; leg: boolean[] } => {
        const lx: number[] = [];
        const lz: number[] = [];
        const lFlag: boolean[] = [];
        for (let i = 0; i < k; i++) {
          const a = legs[i];
          const ldx = leftXArr[i] - rightXArr[i];
          const ldz = leftZArr[i] - rightZArr[i];
          const mouthLen = Math.hypot(ldx, ldz);
          const leftMoved = Math.hypot(leftXArr[i] - a.leftX, leftZArr[i] - a.leftZ) > 1e-4;
          const rightMoved = Math.hypot(rightXArr[i] - a.rightX, rightZArr[i] - a.rightZ) > 1e-4;
          if (mouthLen > 0.05) {
            lx.push(leftXArr[i]);
            lz.push(leftZArr[i]);
            lFlag.push(true);
          }
          if (includeCutPts && (leftMoved || rightMoved)) {
            lx.push(a.cutX);
            lz.push(a.cutZ);
            lFlag.push(true);
          }
          lx.push(rightXArr[i]);
          lz.push(rightZArr[i]);
          lFlag.push(false);
        }
        return { x: lx, z: lz, leg: lFlag };
      };

      for (let i = 0; i < k; i++) {
        const ni = (i + 1) % k;
        const gap = Math.hypot(leftXArr[ni] - rightXArr[i], leftZArr[ni] - rightZArr[i]);
        const ptsX = gap > 0.05 ? [rightXArr[i], leftXArr[ni]] : [rightXArr[i]];
        const ptsZ = gap > 0.05 ? [rightZArr[i], leftZArr[ni]] : [rightZArr[i]];
        const outNX: number[] = [];
        const outNZ: number[] = [];
        for (let s = 0; s < ptsX.length; s++) {
          const nx = ptsX[s] - centerX;
          const nz = ptsZ[s] - centerZ;
          const nl = Math.hypot(nx, nz) || 1;
          outNX.push(nx / nl);
          outNZ.push(nz / nl);
        }
        cCorners.push({
          legIndexA: i,
          legIndexB: ni,
          ptsX,
          ptsZ,
          outNX,
          outNZ,
          isStraight: true,
          effectiveRadiusM: 0,
        });
      }
      const primary = buildLoop(true);
      const fallbackLoop = buildLoop(false);
      for (const candidate of [primary, fallbackLoop]) {
        const cxArr = candidate.x;
        const czArr = candidate.z;
        const cFlagArr = candidate.leg;
        const fX: number[] = [];
        const fZ: number[] = [];
        const fLeg: boolean[] = [];
        for (let i = 0; i < cxArr.length; i++) {
          if (fX.length > 0 && Math.hypot(cxArr[i] - fX[fX.length - 1], czArr[i] - fZ[fZ.length - 1]) < 0.05) {
            fLeg[fLeg.length - 1] = fLeg[fLeg.length - 1] || cFlagArr[i];
            continue;
          }
          fX.push(cxArr[i]);
          fZ.push(czArr[i]);
          fLeg.push(cFlagArr[i]);
        }
        if (fX.length >= 3 && Math.hypot(fX[0] - fX[fX.length - 1], fZ[0] - fZ[fZ.length - 1]) < 0.05) {
          fX.pop();
          fZ.pop();
          fLeg.pop();
        }
        if (fX.length >= 3 && !isPolygonSelfIntersecting(fX, fZ)) {
          corners = cCorners;
          polyX = fX;
          polyZ = fZ;
          polyEdgeIsLeg = fLeg;
          return true;
        }
      }
      return false;
    };

    if (fixAcuteCollapseSegCross) {
      if (attemptCollapse(false)) return true;
    }
    return attemptCollapse(true);
  };

  /**
   * Computes a simple radial polygon ordered by angle around `(centerX, centerZ)` from all leg
   * mouth endpoints (never convex hull unless radial ordering itself self-intersects).
   */
  const tryAssembleSimpleRadial = (): boolean => {
    interface RPt { x: number; z: number; ang: number; legIdx: number; isLeft: boolean }
    const pts: RPt[] = [];
    for (let i = 0; i < k; i++) {
      const l = legs[i];
      pts.push({
        x: l.leftX,
        z: l.leftZ,
        ang: Math.atan2(l.leftZ - centerZ, l.leftX - centerX),
        legIdx: i,
        isLeft: true,
      });
      pts.push({
        x: l.rightX,
        z: l.rightZ,
        ang: Math.atan2(l.rightZ - centerZ, l.rightX - centerX),
        legIdx: i,
        isLeft: false,
      });
    }
    pts.sort((a, b) => a.ang - b.ang);
    const rX: number[] = [];
    const rZ: number[] = [];
    const rLeg: boolean[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (rX.length > 0 && Math.hypot(p.x - rX[rX.length - 1], p.z - rZ[rZ.length - 1]) < 0.05) {
        continue;
      }
      rX.push(p.x);
      rZ.push(p.z);
      const nextP = pts[(i + 1) % pts.length];
      rLeg.push(p.legIdx === nextP.legIdx);
    }
    if (rX.length >= 3 && Math.hypot(rX[0] - rX[rX.length - 1], rZ[0] - rZ[rZ.length - 1]) < 0.05) {
      rX.pop();
      rZ.pop();
      rLeg.pop();
    }
    if (rX.length >= 3 && !isPolygonSelfIntersecting(rX, rZ)) {
      corners = [];
      polyX = rX;
      polyZ = rZ;
      polyEdgeIsLeg = rLeg;
      return true;
    }
    return false;
  };

  let solved = false;
  if (k === 2) {
    const fillet = buildDeg2FilletCurves(legs, centerX, centerZ);
    if (fillet) {
      corners = fillet.corners;
      polyX = fillet.polyX;
      polyZ = fillet.polyZ;
      polyEdgeIsLeg = fillet.polyEdgeIsLeg;
      solved = true;
    }
  }
  for (let attempt = 0; !solved && attempt < 6; attempt++) {
    if (attempt === 5) {
      for (let i = 0; i < k; i++) {
        radii[i] = 0;
      }
    }
    assemble();
    if (!isPolygonSelfIntersecting(polyX, polyZ) && polyX.length >= 3) {
      solved = true;
      break;
    }
    if (attempt < 4) {
      for (let i = 0; i < k; i++) {
        radii[i] *= 0.5;
      }
    }
  }

  if (!solved) {
    solved = tryAssembleWithAcuteCollapse();
  }
  if (!solved) {
    solved = tryAssembleSimpleRadial();
  }
  if (!solved) {
    // Emergency last resort: convex hull of trimmed leg endpoints
    const hx: number[] = [];
    const hz: number[] = [];
    for (let i = 0; i < k; i++) {
      hx.push(legs[i].leftX, legs[i].rightX);
      hz.push(legs[i].leftZ, legs[i].rightZ);
    }
    const hull = computeConvexHull(hx, hz);
    polyX = hull.x;
    polyZ = hull.z;
    polyEdgeIsLeg = new Array(polyX.length).fill(false);
    // Mark hull edges matching a leg mouth
    for (let e = 0; e < polyX.length; e++) {
      const e1 = (e + 1) % polyX.length;
      for (let i = 0; i < k; i++) {
        const d0 =
          Math.hypot(polyX[e] - legs[i].leftX, polyZ[e] - legs[i].leftZ) +
          Math.hypot(polyX[e1] - legs[i].rightX, polyZ[e1] - legs[i].rightZ);
        const d1 =
          Math.hypot(polyX[e] - legs[i].rightX, polyZ[e] - legs[i].rightZ) +
          Math.hypot(polyX[e1] - legs[i].leftX, polyZ[e1] - legs[i].leftZ);
        if (d0 < 0.08 || d1 < 0.08) {
          polyEdgeIsLeg[e] = true;
          break;
        }
      }
    }
    usedConvexHull = true;
  }

  // Ensure every leg's exact cut point lies on the polygon boundary (< 2 cm gap)
  for (let i = 0; i < k; i++) {
    const lx = legs[i].cutX;
    const lz = legs[i].cutZ;
    let bestE = -1;
    let bestD = Infinity;
    const pn = polyX.length;
    for (let e = 0; e < pn; e++) {
      const e1 = (e + 1) % pn;
      const vx = polyX[e1] - polyX[e];
      const vz = polyZ[e1] - polyZ[e];
      const l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((lx - polyX[e]) * vx + (lz - polyZ[e]) * vz) / l2)) : 0;
      const d = Math.hypot(lx - (polyX[e] + vx * t), lz - (polyZ[e] + vz * t));
      if (d < bestD) {
        bestD = d;
        bestE = e;
      }
    }
    if (bestD > 0.015 && bestE >= 0) {
      const candX = polyX.slice();
      const candZ = polyZ.slice();
      const candLeg = polyEdgeIsLeg.slice();
      candX.splice(bestE + 1, 0, lx);
      candZ.splice(bestE + 1, 0, lz);
      candLeg.splice(bestE + 1, 0, true);
      candLeg[bestE] = true;
      if (!isPolygonSelfIntersecting(candX, candZ)) {
        polyX = candX;
        polyZ = candZ;
        polyEdgeIsLeg = candLeg;
      }
    }
  }

  // Triangulate with Three.js ShapeUtils (expects Vector2 array in XY; we pass (x, z))
  const contour: THREE.Vector2[] = [];
  for (let i = 0; i < polyX.length; i++) {
    contour.push(new THREE.Vector2(polyX[i], polyZ[i]));
  }
  const rawTris = polyX.length >= 3 ? THREE.ShapeUtils.triangulateShape(contour, []) : [];
  const triIndices: number[] = [];
  for (let t = 0; t < rawTris.length; t++) {
    const [ia, ib, ic] = rawTris[t];
    // Guarantee upward (+Y) normal in XZ space
    const ny = (polyZ[ib] - polyZ[ia]) * (polyX[ic] - polyX[ia]) - (polyX[ib] - polyX[ia]) * (polyZ[ic] - polyZ[ia]);
    if (ny >= 0) {
      triIndices.push(ia, ib, ic);
    } else {
      triIndices.push(ia, ic, ib);
    }
  }

  return { corners, polyX, polyZ, polyEdgeIsLeg, usedConvexHull, triIndices };
}

/**
 * Computes minimum non-overlapping trim distance for leg `i` against its two angular neighbors.
 */
function computeLegTrimDist(legs: ReadonlyArray<JunctionLeg>, idx: number): number {
  const k = legs.length;
  const leg = legs[idx];
  // Minimum clearance is based on a small geometric pad (not the leg's own half-width),
  // so a narrow 4 m side street crossing a 14 m avenue trims the avenue by ~2 m + radius
  // instead of creating an oversized 16 x 14 m junction box.
  const minT = Math.max(1.5, Math.min(JUNCTION_MIN_TRIM_PAD_M + leg.widthM * 0.15, 2.5));
  const maxT = Math.min(JUNCTION_MAX_TRIM_M, leg.edgeLenM * JUNCTION_MAX_EDGE_TRIM_FRAC);
  if (maxT <= minT) {
    return Math.max(0.5, maxT);
  }

  let requiredT = minT;
  const rightX = -leg.dirZ;
  const rightZ = leg.dirX;
  const leftX = leg.dirZ;
  const leftZ = -leg.dirX;

  const checkNeighbor = (nIdx: number, isNext: boolean) => {
    const nbr = legs[nIdx];
    const gap = isNext
      ? normalizeAngleDiffPositive(leg.angle, nbr.angle)
      : normalizeAngleDiffPositive(nbr.angle, leg.angle);

    // If neighbor is nearly collinear or beyond PI, no forward edge overlap on this side
    if (gap >= Math.PI - 0.05) return;

    const mySideX = isNext ? rightX : leftX;
    const mySideZ = isNext ? rightZ : leftZ;
    const nbrSideX = isNext ? nbr.dirZ : -nbr.dirZ; // nbr left if next, nbr right if prev
    const nbrSideZ = isNext ? -nbr.dirX : nbr.dirX;

    const myBaseX = leg.originX + mySideX * (leg.widthM * 0.5);
    const myBaseZ = leg.originZ + mySideZ * (leg.widthM * 0.5);
    const nbrBaseX = nbr.originX + nbrSideX * (nbr.widthM * 0.5);
    const nbrBaseZ = nbr.originZ + nbrSideZ * (nbr.widthM * 0.5);

    const denom = leg.dirX * nbr.dirZ - leg.dirZ * nbr.dirX;
    let s = minT;
    if (Math.abs(denom) > 0.08) {
      const dx = nbrBaseX - myBaseX;
      const dz = nbrBaseZ - myBaseZ;
      const hitS = (dx * nbr.dirZ - dz * nbr.dirX) / denom;
      const hitU = (dx * leg.dirZ - dz * leg.dirX) / denom;
      if (Number.isFinite(hitS) && Number.isFinite(hitU) && hitS > 0 && hitU > -minT) {
        s = hitS;
      }
    } else if (leg.fromNode === nbr.fromNode) {
      const sinG = Math.max(0.25, Math.sin(gap));
      s = (nbr.widthM * 0.5 + leg.widthM * 0.5 * Math.cos(gap)) / sinG;
    }

    // Allow wider trim clearance on acute forks (up to maxT) so inner leg edges separate cleanly
    const maxS = Math.min(JUNCTION_MAX_TRIM_M - 1.5, Math.max(13.5, 1.15 * (leg.widthM + nbr.widthM)));
    if (s > maxS) s = maxS;

    // Compact urban curb fillet radius proportional to the narrower road
    const r = Math.min(leg.cornerRadiusM, nbr.cornerRadiusM, leg.widthM * 0.25, nbr.widthM * 0.25, 1.2);
    const tCand = s + r;
    if (tCand > requiredT) requiredT = tCand;
  };

  if (k === 2) {
    const filletT = computeDeg2FilletTrimDist(legs[0], legs[1]);
    if (filletT !== null) {
      return filletT;
    }
    checkNeighbor((idx + 1) % k, true);
    checkNeighbor((idx - 1 + k) % k, false);
  } else if (k >= 3) {
    checkNeighbor((idx + 1) % k, true);
    checkNeighbor((idx - 1 + k) % k, false);
  }

  return Math.max(minT, Math.min(maxT, requiredT));
}

/**
 * Walks forward from `u -> v` through non-candidate deg-2 vehicular nodes (OSM intermediate
 * curvature vertices) so `leg.edgeLenM` reflects the true distance to the next real junction
 * instead of truncating at a 3 m curve vertex.
 */
function walkVehicularEdgeLengthM(
  topo: GlobalGraphTopology,
  startNode: number,
  firstNeighbor: number,
  firstLenM: number,
  maxDistM = 60.0,
  maxHops = 12
): number {
  const gx = topo.graph.x;
  const gz = topo.graph.z;
  let total = firstLenM;
  let prev = startNode;
  let cur = firstNeighbor;
  for (let hop = 0; hop < maxHops && total < maxDistM; hop++) {
    if (topo.isCandidate[cur]) break;
    const s = topo.uOffsets[cur];
    const e = topo.uOffsets[cur + 1];
    if (e - s !== 2) break;
    const next = topo.uNeighbors[s] === prev ? topo.uNeighbors[s + 1] : topo.uNeighbors[s];
    if (next === prev || next === startNode) break;
    const segLen = Math.hypot(gx[next] - gx[cur], gz[next] - gz[cur]);
    if (segLen < 0.05) break;
    total += segLen;
    prev = cur;
    cur = next;
  }
  return Math.min(total, maxDistM);
}

export interface TileJunctionNetwork {
  /** All junctions affecting this tile (both owned and border neighbors whose legs enter this tile) */
  junctions: ComputedJunction[];
  /** Only junctions whose centers are owned by this tile (mesh emitted only here) */
  ownedJunctions: ComputedJunction[];
  /** Map from global node ID -> ComputedJunction (for O(1) polyline splitting) */
  nodeToJunction: Map<number, ComputedJunction>;
  /** Local vertex matcher referencing the global graph nodes in padded tile bounds */
  matcher: LocalNodeMatcher;
  /** Undirected edge key -> widthM derived from local RenderRoads */
  edgeWidthMap: Map<string, number>;
  /** Global topology used */
  topology: GlobalGraphTopology;
  /** Tile center in world coords */
  tileCenterX: number;
  tileCenterZ: number;
  tileSizeM: number;
}

/**
 * Detects whether leaving `startNode -> firstNeighbor` leads to a degree-1 dead-end
 * within `maxLenM` meters (a buried overshoot stub inside a crossing road).
 */
function isShortDeadEndStub(
  topo: GlobalGraphTopology,
  startNode: number,
  firstNeighbor: number,
  firstLenM: number,
  maxLenM: number,
  isBridgeEndpoint?: (wx: number, wz: number) => boolean
): { isStub: boolean; edgeKeys: string[] } {
  const gx = topo.graph.x;
  const gz = topo.graph.z;
  if (isBridgeEndpoint && (isBridgeEndpoint(gx[startNode], gz[startNode]) || isBridgeEndpoint(gx[firstNeighbor], gz[firstNeighbor]))) {
    return { isStub: false, edgeKeys: [] };
  }
  const keys: string[] = [edgeKey(startNode, firstNeighbor)];
  let total = firstLenM;
  let prev = startNode;
  let cur = firstNeighbor;
  for (let hop = 0; hop < 8; hop++) {
    if (total > maxLenM) return { isStub: false, edgeKeys: [] };
    if (isBridgeEndpoint && isBridgeEndpoint(gx[cur], gz[cur])) {
      return { isStub: false, edgeKeys: [] };
    }
    const s = topo.uOffsets[cur];
    const e = topo.uOffsets[cur + 1];
    const deg = e - s;
    if (deg === 1) return { isStub: true, edgeKeys: keys };
    if (deg !== 2) return { isStub: false, edgeKeys: [] };
    const next = topo.uNeighbors[s] === prev ? topo.uNeighbors[s + 1] : topo.uNeighbors[s];
    if (next === prev || next === startNode) return { isStub: false, edgeKeys: [] };
    total += Math.hypot(gx[next] - gx[cur], gz[next] - gz[cur]);
    keys.push(edgeKey(cur, next));
    prev = cur;
    cur = next;
  }
  return { isStub: false, edgeKeys: [] };
}

export interface TileJunctionNetworkOptions {
  /** Prune buried degree-1 overshoot stubs whose length <= crossing road half-width + 1.0 m (synthetic/Lab edits). */
  pruneSyntheticStubs?: boolean;
  /** When pruning synthetic stubs, never prune a leg whose path touches a bridge endpoint (bridge connectors look degree-1 in ground-only synthetic graphs). */
  preserveBridgeConnectedStubs?: boolean;
  /** When pruning synthetic stubs, never prune a leg whose path reaches a tile border (cross-border continuations look degree-1 in per-tile synthetic graphs). */
  preserveBorderConnectedStubs?: boolean;
  /** Skip straight-through 2-leg junctions with nearly equal widths so blank asphalt patches never erase markings. */
  skipStraightSameWidthDeg2?: boolean;
  /** Override max fitted junction plane slope (defaults to JUNCTION_MAX_PLANE_SLOPE = 0.30). */
  maxPlaneSlope?: number;
  /**
   * Absorb multi-hop degree-2 intermediate curve nodes connecting two nodes inside the same
   * junction cluster so they never leak as bogus internal legs that fold the junction polygon
   * into an inverted triangle/wedge.
   */
  absorbInternalDeg2Chains?: boolean;
  /**
   * Use true segment-segment intersection in `tryAssembleWithAcuteCollapse` so separated
   * adjacent legs are never falsely collapsed into the junction interior (experimental).
   */
  fixAcuteCollapseSegCross?: boolean;
  /**
   * Optional neighboring tile road lists (in world-offset coordinates relative to the neighbor's
   * tile center). When provided, real matched RenderRoad widths are merged across center and
   * neighbor tiles so border junctions use consistent real widths instead of roadClass defaults.
   */
  neighborRoadSources?: ReadonlyArray<{
    centerX: number;
    centerZ: number;
    renderRoads: ReadonlyArray<RenderRoad>;
  }>;
}

/**
 * Walks forward from `startNode -> firstNeighbor` through strictly non-candidate degree-2
 * curvature vertices. If the chain reaches a different node belonging to `memberSet` within
 * `maxPathLenM` meters, returns the intermediate nodes and edge keys so the entire internal
 * cluster chain is absorbed instead of leaking as a fake leg inside the junction polygon.
 */
function findInternalClusterDeg2Chain(
  topo: GlobalGraphTopology,
  startNode: number,
  firstNeighbor: number,
  memberSet: ReadonlySet<number>,
  maxPathLenM = JUNCTION_MAX_CLUSTER_DIST_M * 1.5,
  maxHops = 12
): { isInternal: boolean; midNodes: number[]; edgeKeys: string[] } {
  if (memberSet.has(firstNeighbor) || topo.isCandidate[firstNeighbor]) {
    return { isInternal: false, midNodes: [], edgeKeys: [] };
  }
  const gx = topo.graph.x;
  const gz = topo.graph.z;
  let total = Math.hypot(gx[firstNeighbor] - gx[startNode], gz[firstNeighbor] - gz[startNode]);
  const midNodes: number[] = [];
  const edgeKeys: string[] = [edgeKey(startNode, firstNeighbor)];
  let prev = startNode;
  let cur = firstNeighbor;
  for (let hop = 0; hop < maxHops && total <= maxPathLenM; hop++) {
    if (topo.isCandidate[cur]) {
      return { isInternal: false, midNodes: [], edgeKeys: [] };
    }
    const s = topo.uOffsets[cur];
    const e = topo.uOffsets[cur + 1];
    if (e - s !== 2) {
      return { isInternal: false, midNodes: [], edgeKeys: [] };
    }
    midNodes.push(cur);
    const next = topo.uNeighbors[s] === prev ? topo.uNeighbors[s + 1] : topo.uNeighbors[s];
    if (next === prev || next === startNode) {
      return { isInternal: false, midNodes: [], edgeKeys: [] };
    }
    total += Math.hypot(gx[next] - gx[cur], gz[next] - gz[cur]);
    if (total > maxPathLenM) {
      return { isInternal: false, midNodes: [], edgeKeys: [] };
    }
    edgeKeys.push(edgeKey(cur, next));
    if (memberSet.has(next)) {
      return { isInternal: true, midNodes, edgeKeys };
    }
    prev = cur;
    cur = next;
  }
  return { isInternal: false, midNodes: [], edgeKeys: [] };
}

function updateLegCutPoints(leg: JunctionLeg, trimDistM: number): void {
  leg.trimDistM = trimDistM;
  leg.cutX = leg.originX + leg.dirX * trimDistM;
  leg.cutZ = leg.originZ + leg.dirZ * trimDistM;
  // Right = (-dirZ, dirX), Left = (dirZ, -dirX)
  const hw = leg.widthM * 0.5;
  leg.leftX = leg.cutX + leg.dirZ * hw;
  leg.leftZ = leg.cutZ - leg.dirX * hw;
  leg.rightX = leg.cutX - leg.dirZ * hw;
  leg.rightZ = leg.cutZ + leg.dirX * hw;
}

function legMinTrimFloor(leg: JunctionLeg): number {
  return Math.max(0.5, Math.min(JUNCTION_MIN_TRIM_PAD_M + leg.widthM * 0.15, 2.5));
}

function pointStrictlyInsidePoly(
  x: number,
  z: number,
  px: ReadonlyArray<number>,
  pz: ReadonlyArray<number>,
  marginM = 0.02
): boolean {
  if (!pointInPolygonXZ(x, z, px, pz)) return false;
  const n = px.length;
  const mSq = marginM * marginM;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if (pointToSegmentDistSq(x, z, px[j], pz[j], px[i], pz[i]) <= mSq) {
      return false;
    }
  }
  return true;
}

function junctionPolygonsOverlap(a: ComputedJunction, b: ComputedJunction): boolean {
  if (
    a.maxX <= b.minX + 1e-3 ||
    b.maxX <= a.minX + 1e-3 ||
    a.maxZ <= b.minZ + 1e-3 ||
    b.maxZ <= a.minZ + 1e-3
  ) {
    return false;
  }
  const apx = a.polyX;
  const apz = a.polyZ;
  const bpx = b.polyX;
  const bpz = b.polyZ;
  const na = apx.length;
  const nb = bpx.length;
  if (na < 3 || nb < 3) return false;

  for (let i = 0; i < na; i++) {
    const i1 = (i + 1) % na;
    const ax0 = apx[i];
    const az0 = apz[i];
    const ax1 = apx[i1];
    const az1 = apz[i1];
    const aMinX = ax0 < ax1 ? ax0 : ax1;
    const aMaxX = ax0 > ax1 ? ax0 : ax1;
    const aMinZ = az0 < az1 ? az0 : az1;
    const aMaxZ = az0 > az1 ? az0 : az1;
    for (let j = 0; j < nb; j++) {
      const j1 = (j + 1) % nb;
      const bx0 = bpx[j];
      const bz0 = bpz[j];
      const bx1 = bpx[j1];
      const bz1 = bpz[j1];
      if (Math.max(bx0, bx1) < aMinX || Math.min(bx0, bx1) > aMaxX) continue;
      if (Math.max(bz0, bz1) < aMinZ || Math.min(bz0, bz1) > aMaxZ) continue;
      if (segmentsProperlyIntersect(ax0, az0, ax1, az1, bx0, bz0, bx1, bz1)) {
        return true;
      }
    }
  }

  for (let i = 0; i < na; i++) {
    if (pointStrictlyInsidePoly(apx[i], apz[i], bpx, bpz, 0.02)) return true;
  }
  for (let j = 0; j < nb; j++) {
    if (pointStrictlyInsidePoly(bpx[j], bpz[j], apx, apz, 0.02)) return true;
  }
  return false;
}

function legSegmentInvadesPoly(leg: JunctionLeg, other: ComputedJunction): boolean {
  const px = other.polyX;
  const pz = other.polyZ;
  const n = px.length;
  if (n < 3) return false;
  if (
    pointStrictlyInsidePoly(leg.cutX, leg.cutZ, px, pz, 0.01) ||
    pointStrictlyInsidePoly(leg.leftX, leg.leftZ, px, pz, 0.01) ||
    pointStrictlyInsidePoly(leg.rightX, leg.rightZ, px, pz, 0.01)
  ) {
    return true;
  }
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if (
      segmentsProperlyIntersect(
        leg.leftX,
        leg.leftZ,
        leg.rightX,
        leg.rightZ,
        px[j],
        pz[j],
        px[i],
        pz[i]
      )
    ) {
      return true;
    }
  }
  return false;
}

function minDistLegToPoly(leg: JunctionLeg, other: ComputedJunction): number {
  const px = other.polyX;
  const pz = other.polyZ;
  const n = px.length;
  let bestSq = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const d1 = pointToSegmentDistSq(leg.cutX, leg.cutZ, px[j], pz[j], px[i], pz[i]);
    const d2 = pointToSegmentDistSq(leg.leftX, leg.leftZ, px[j], pz[j], px[i], pz[i]);
    const d3 = pointToSegmentDistSq(leg.rightX, leg.rightZ, px[j], pz[j], px[i], pz[i]);
    if (d1 < bestSq) bestSq = d1;
    if (d2 < bestSq) bestSq = d2;
    if (d3 < bestSq) bestSq = d3;
  }
  return Math.sqrt(bestSq);
}

function polygonOverlapDepth(a: ComputedJunction, b: ComputedJunction): number {
  let maxDepth = 0;
  for (let i = 0; i < a.polyX.length; i++) {
    const d = -pointToPolygonSignedDistXZ(
      a.polyX[i],
      a.polyZ[i],
      b.polyX,
      b.polyZ,
      Infinity,
      b.minX,
      b.maxX,
      b.minZ,
      b.maxZ
    );
    if (d > maxDepth) maxDepth = d;
  }
  for (let j = 0; j < b.polyX.length; j++) {
    const d = -pointToPolygonSignedDistXZ(
      b.polyX[j],
      b.polyZ[j],
      a.polyX,
      a.polyZ,
      Infinity,
      a.minX,
      a.maxX,
      a.minZ,
      a.maxZ
    );
    if (d > maxDepth) maxDepth = d;
  }
  return maxDepth;
}

function computePolyBounds(polyX: ReadonlyArray<number>, polyZ: ReadonlyArray<number>) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < polyX.length; i++) {
    const x = polyX[i];
    const z = polyZ[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function fitAndApplyJunctionPlane(
  junc: ComputedJunction,
  sampleH: (lx: number, lz: number, roadClass?: number) => number,
  yOffsetM: number,
  maxPlaneSlope: number
): void {
  const legs = junc.legs;
  const legPtsX: number[] = new Array(legs.length);
  const legPtsZ: number[] = new Array(legs.length);
  const legPtsY: number[] = new Array(legs.length);
  const legWeights: number[] = new Array(legs.length);
  for (let i = 0; i < legs.length; i++) {
    legPtsX[i] = legs[i].cutX;
    legPtsZ[i] = legs[i].cutZ;
    legPtsY[i] = sampleH(legs[i].cutX, legs[i].cutZ, legs[i].roadClass);
    legWeights[i] = legs[i].widthM;
  }
  const fitted = fitJunctionPlane(
    junc.centerX,
    junc.centerZ,
    legPtsX,
    legPtsZ,
    legPtsY,
    legWeights,
    maxPlaneSlope
  );
  let polyMinH = sampleH(junc.centerX, junc.centerZ, junc.minRoadClass);
  let polyMaxH = polyMinH;
  for (let i = 0; i < junc.polyX.length; i++) {
    const hp = sampleH(junc.polyX[i], junc.polyZ[i], junc.minRoadClass);
    if (hp < polyMinH) polyMinH = hp;
    if (hp > polyMaxH) polyMaxH = hp;
  }
  const clampedTerrainY = Math.max(polyMinH - 0.5, Math.min(polyMaxH + 0.5, fitted.a));
  junc.surfaceY = clampedTerrainY + yOffsetM;
  junc.planeSlopeX = fitted.bx;
  junc.planeSlopeZ = fitted.bz;
}

function snapshotJunction(j: ComputedJunction) {
  return {
    legs: j.legs.map((l) => ({
      trimDistM: l.trimDistM,
      cutX: l.cutX,
      cutZ: l.cutZ,
      leftX: l.leftX,
      leftZ: l.leftZ,
      rightX: l.rightX,
      rightZ: l.rightZ,
    })),
    corners: j.corners,
    polyX: j.polyX,
    polyZ: j.polyZ,
    polyEdgeIsLeg: j.polyEdgeIsLeg,
    usedConvexHull: j.usedConvexHull,
    triIndices: j.triIndices,
    minX: j.minX,
    maxX: j.maxX,
    minZ: j.minZ,
    maxZ: j.maxZ,
  };
}

function restoreJunction(j: ComputedJunction, snap: ReturnType<typeof snapshotJunction>): void {
  for (let i = 0; i < j.legs.length; i++) {
    const sl = snap.legs[i];
    const l = j.legs[i];
    l.trimDistM = sl.trimDistM;
    l.cutX = sl.cutX;
    l.cutZ = sl.cutZ;
    l.leftX = sl.leftX;
    l.leftZ = sl.leftZ;
    l.rightX = sl.rightX;
    l.rightZ = sl.rightZ;
  }
  j.corners = snap.corners;
  j.polyX = snap.polyX;
  j.polyZ = snap.polyZ;
  j.polyEdgeIsLeg = snap.polyEdgeIsLeg;
  j.usedConvexHull = snap.usedConvexHull;
  j.triIndices = snap.triIndices;
  j.minX = snap.minX;
  j.maxX = snap.maxX;
  j.minZ = snap.minZ;
  j.maxZ = snap.maxZ;
}

function tryRebuildJunctionWithLegTrim(
  junc: ComputedJunction,
  legIdx: number,
  trimDistM: number,
  fixAcuteCollapseSegCross: boolean
): boolean {
  const leg = junc.legs[legIdx];
  updateLegCutPoints(leg, trimDistM);
  const built = buildJunctionPolygon(junc.legs, junc.centerX, junc.centerZ, fixAcuteCollapseSegCross);
  if (built.polyX.length < 3 || built.triIndices.length < 3) return false;
  if (isPolygonSelfIntersecting(built.polyX, built.polyZ)) return false;
  const bounds = computePolyBounds(built.polyX, built.polyZ);
  junc.corners = built.corners;
  junc.polyX = built.polyX;
  junc.polyZ = built.polyZ;
  junc.polyEdgeIsLeg = built.polyEdgeIsLeg;
  junc.usedConvexHull = built.usedConvexHull;
  junc.triIndices = built.triIndices;
  junc.minX = bounds.minX;
  junc.maxX = bounds.maxX;
  junc.minZ = bounds.minZ;
  junc.maxZ = bounds.maxZ;
  return true;
}

/**
 * Deterministic post-assembly pass that separates overlapping adjacent junction polygons
 * (typically caused by acute forks projecting one leg far into a neighboring junction)
 * by minimally retracting the invading leg's trim distance down to its safe floor,
 * without increasing `JUNCTION_MAX_CLUSTER_DIST_M`.
 */
function resolveOverlappingJunctionPolygons(
  junctions: ComputedJunction[],
  sampleH: (lx: number, lz: number, roadClass?: number) => number,
  yOffsetM: number,
  maxPlaneSlope: number,
  fixAcuteCollapseSegCross: boolean
): void {
  if (junctions.length < 2) return;
  const sorted = junctions.slice().sort((a, b) => {
    const na = a.nodeIds[0] ?? 0;
    const nb = b.nodeIds[0] ?? 0;
    if (na !== nb) return na - nb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const dirty = new Set<ComputedJunction>();
  const CLEAR_MARGIN_M = 0.05;

  for (let pass = 0; pass < 3; pass++) {
    let anyChanged = false;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (!junctionPolygonsOverlap(a, b)) continue;

        type Cand = {
          junc: ComputedJunction;
          other: ComputedJunction;
          legIdx: number;
          minT: number;
          origT: number;
          excess: number;
          invades: boolean;
          dist: number;
        };
        const cands: Cand[] = [];
        const addCands = (junc: ComputedJunction, other: ComputedJunction) => {
          for (let li = 0; li < junc.legs.length; li++) {
            const leg = junc.legs[li];
            const minT = Math.min(leg.trimDistM, legMinTrimFloor(leg));
            if (leg.trimDistM <= minT + 0.05) continue;
            cands.push({
              junc,
              other,
              legIdx: li,
              minT,
              origT: leg.trimDistM,
              excess: leg.trimDistM - minT,
              invades: legSegmentInvadesPoly(leg, other),
              dist: minDistLegToPoly(leg, other),
            });
          }
        };
        addCands(a, b);
        addCands(b, a);
        cands.sort((c1, c2) => {
          if (c1.invades !== c2.invades) return c1.invades ? -1 : 1;
          if (Math.abs(c1.excess - c2.excess) > 0.25) return c2.excess - c1.excess;
          if (Math.abs(c1.dist - c2.dist) > 0.25) return c1.dist - c2.dist;
          const na = c1.junc.nodeIds[0] ?? 0;
          const nb = c2.junc.nodeIds[0] ?? 0;
          if (na !== nb) return na - nb;
          return c1.junc.legs[c1.legIdx].toNode - c2.junc.legs[c2.legIdx].toNode;
        });

        // Step 1: Try clearing overlap with a single leg retraction (minimally retracted via binary search).
        let cleared = false;
        for (let ci = 0; ci < cands.length; ci++) {
          const c = cands[ci];
          const snap = snapshotJunction(c.junc);
          const okAtMin = tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, c.minT, fixAcuteCollapseSegCross);
          if (!okAtMin || junctionPolygonsOverlap(c.junc, c.other)) {
            restoreJunction(c.junc, snap);
            continue;
          }
          let lo = c.minT;
          let hi = c.origT;
          let bestT = c.minT;
          for (let it = 0; it < 12; it++) {
            const mid = 0.5 * (lo + hi);
            restoreJunction(c.junc, snap);
            const ok = tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, mid, fixAcuteCollapseSegCross);
            if (ok && !junctionPolygonsOverlap(c.junc, c.other)) {
              bestT = mid;
              lo = mid;
            } else {
              hi = mid;
            }
          }
          const marginT = Math.max(c.minT, bestT - CLEAR_MARGIN_M);
          restoreJunction(c.junc, snap);
          if (
            tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, marginT, fixAcuteCollapseSegCross) &&
            !junctionPolygonsOverlap(c.junc, c.other)
          ) {
            dirty.add(c.junc);
            cleared = true;
            anyChanged = true;
            break;
          }
          restoreJunction(c.junc, snap);
          if (tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, bestT, fixAcuteCollapseSegCross)) {
            dirty.add(c.junc);
            cleared = true;
            anyChanged = true;
            break;
          }
          restoreJunction(c.junc, snap);
        }

        // Step 2: Mutual overlap fallback — retract invading legs sequentially when one alone cannot clear it.
        if (!cleared) {
          let curDepth = polygonOverlapDepth(a, b);
          for (let ci = 0; ci < cands.length && junctionPolygonsOverlap(a, b); ci++) {
            const c = cands[ci];
            if (!c.invades && c.dist > 4.0) continue;
            const snap = snapshotJunction(c.junc);
            const okAtMin = tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, c.minT, fixAcuteCollapseSegCross);
            if (!okAtMin) {
              restoreJunction(c.junc, snap);
              continue;
            }
            if (!junctionPolygonsOverlap(c.junc, c.other)) {
              let lo = c.minT;
              let hi = c.origT;
              let bestT = c.minT;
              for (let it = 0; it < 10; it++) {
                const mid = 0.5 * (lo + hi);
                restoreJunction(c.junc, snap);
                if (
                  tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, mid, fixAcuteCollapseSegCross) &&
                  !junctionPolygonsOverlap(c.junc, c.other)
                ) {
                  bestT = mid;
                  lo = mid;
                } else {
                  hi = mid;
                }
              }
              const targetT = Math.max(c.minT, bestT - CLEAR_MARGIN_M);
              restoreJunction(c.junc, snap);
              if (
                !(
                  tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, targetT, fixAcuteCollapseSegCross) &&
                  !junctionPolygonsOverlap(c.junc, c.other)
                )
              ) {
                restoreJunction(c.junc, snap);
                tryRebuildJunctionWithLegTrim(c.junc, c.legIdx, bestT, fixAcuteCollapseSegCross);
              }
              dirty.add(c.junc);
              anyChanged = true;
              break;
            }
            const newDepth = polygonOverlapDepth(a, b);
            if (newDepth < curDepth - 0.05) {
              curDepth = newDepth;
              dirty.add(c.junc);
              anyChanged = true;
            } else {
              restoreJunction(c.junc, snap);
            }
          }
        }
      }
    }
    if (!anyChanged) break;
  }

  for (const junc of dirty) {
    fitAndApplyJunctionPlane(junc, sampleH, yOffsetM, maxPlaneSlope);
  }
}

/**
 * Detects, clusters, trims, and builds polygons + single flat heights for all junctions
 * affecting a tile using the global `DecodedGraphBin`. Deterministic regardless of tile load order.
 */
export function computeTileJunctionNetwork(
  globalGraph: DecodedGraphBin,
  renderRoads: ReadonlyArray<RenderRoad>,
  tileCenterX: number,
  tileCenterZ: number,
  tileSizeM: number,
  heightGrid: DecodedHeightGrid,
  yOffsetM = ROAD_UNIFIED_Y_OFFSET_M,
  trafficSignals?: ReadonlyArray<TilePropPoint>,
  crossings?: ReadonlyArray<TileCrossing>,
  heightSampleFn?: (lx: number, lz: number, roadClass?: number) => number,
  options?: TileJunctionNetworkOptions
): TileJunctionNetwork {
  const topo = getGlobalGraphTopology(globalGraph);
  const halfTile = tileSizeM * 0.5;
  const pad = 90.0; // Large enough to catch adjacent-tile junctions whose legs cross the border
  const nodeIds = queryGraphNodesInBox(
    topo,
    tileCenterX - halfTile - pad,
    tileCenterX + halfTile + pad,
    tileCenterZ - halfTile - pad,
    tileCenterZ + halfTile + pad
  );

  const matcher = new LocalNodeMatcher(topo, nodeIds, tileCenterX, tileCenterZ);
  const edgeWidthMap = new Map<string, number>();
  const fallbackEdgeWidthMap = new Map<string, number>();
  const nodeMaxWidth = new Map<number, number>();
  const nodeGradeSeen = new Map<number, Set<number>>();

  // Match incident road tangent at a graph node to its single best outgoing vehicular graph edge.
  // Recovers real widthM for edges split by a tile border or by intermediate polyline vertices.
  const recordIncidentEdgeWidth = (nid: number, dirX: number, dirZ: number, widthM: number) => {
    const nx = globalGraph.x[nid];
    const nz = globalGraph.z[nid];
    const start = topo.uOffsets[nid];
    const end = topo.uOffsets[nid + 1];
    let bestV = -1;
    let bestDot = 0.92;
    for (let k = start; k < end; k++) {
      if (topo.uRoadClass[k] > MAX_VEHICULAR_ROAD_CLASS) continue;
      const v = topo.uNeighbors[k];
      const dx = globalGraph.x[v] - nx;
      const dz = globalGraph.z[v] - nz;
      const len = Math.hypot(dx, dz);
      if (len < 0.25) continue;
      const dot = (dx * dirX + dz * dirZ) / len;
      if (dot > bestDot) {
        bestDot = dot;
        bestV = v;
      }
    }
    if (bestV >= 0) {
      const ek = edgeKey(nid, bestV);
      const cur = fallbackEdgeWidthMap.get(ek) ?? 0;
      if (widthM > cur) fallbackEdgeWidthMap.set(ek, widthM);
    }
  };

  // Match VEHICULAR RenderRoad vertices (roadClass 0..4, within 0.35 m) to graph nodes to extract real widthM & grade isolation
  const recordRoadWidths = (
    roads: ReadonlyArray<RenderRoad>,
    offsetX: number,
    offsetZ: number,
    recordGrades: boolean
  ) => {
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (r.tunnel || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = r.ptsDm;
      const n = Math.floor(pts.length / 2);
      if (n < 2) continue;
      const grade = r.bridge ? 1000 + r.layer : r.layer;
      const widthM = Math.max(3.0, r.widthM || defaultRoadWidthForClass(r.roadClass));
      let prevNode = -1;
      for (let k = 0; k < n; k++) {
        const lx = pts[k * 2] * 0.1 + offsetX;
        const lz = pts[k * 2 + 1] * 0.1 + offsetZ;
        const nid = matcher.match(lx, lz);
        if (nid >= 0) {
          if (recordGrades) {
            let gSet = nodeGradeSeen.get(nid);
            if (!gSet) {
              gSet = new Set();
              nodeGradeSeen.set(nid, gSet);
            }
            gSet.add(grade);
          }
          // Only record at-grade width for the global graph node
          if (!r.bridge && r.layer === 0) {
            const prevW = nodeMaxWidth.get(nid) ?? 0;
            if (widthM > prevW) nodeMaxWidth.set(nid, widthM);
            if (prevNode >= 0 && prevNode !== nid) {
              const ek = edgeKey(prevNode, nid);
              const cur = edgeWidthMap.get(ek) ?? 0;
              if (widthM > cur) edgeWidthMap.set(ek, widthM);
            }
            // Also record incident tangent edges so border-clipped or curved edges keep their real widthM
            for (let b = k - 1; b >= 0; b--) {
              const dx = pts[b * 2] * 0.1 + offsetX - lx;
              const dz = pts[b * 2 + 1] * 0.1 + offsetZ - lz;
              const len = Math.hypot(dx, dz);
              if (len >= 0.25) {
                recordIncidentEdgeWidth(nid, dx / len, dz / len, widthM);
                break;
              }
            }
            for (let f = k + 1; f < n; f++) {
              const dx = pts[f * 2] * 0.1 + offsetX - lx;
              const dz = pts[f * 2 + 1] * 0.1 + offsetZ - lz;
              const len = Math.hypot(dx, dz);
              if (len >= 0.25) {
                recordIncidentEdgeWidth(nid, dx / len, dz / len, widthM);
                break;
              }
            }
            prevNode = nid;
          } else {
            prevNode = -1;
          }
        }
      }
    }
  };
  recordRoadWidths(renderRoads, 0, 0, true);
  const useMergedNeighborWidths = Boolean(options?.neighborRoadSources && options.neighborRoadSources.length > 0);
  if (options?.neighborRoadSources) {
    for (let s = 0; s < options.neighborRoadSources.length; s++) {
      const src = options.neighborRoadSources[s];
      recordRoadWidths(src.renderRoads, src.centerX - tileCenterX, src.centerZ - tileCenterZ, false);
    }
  }

  // Gather candidate nodes in padded window (exclude bridge-only / non-zero-layer-only nodes)
  const gx = globalGraph.x;
  const gz = globalGraph.z;
  const candidates: number[] = [];
  const candWidth: number[] = [];
  for (let i = 0; i < nodeIds.length; i++) {
    const nid = nodeIds[i];
    if (!topo.isCandidate[nid]) continue;
    const gSet = nodeGradeSeen.get(nid);
    if (gSet && gSet.size > 0 && !gSet.has(0)) continue; // Bridge/elevated-only node

    const s = topo.uOffsets[nid];
    const e = topo.uOffsets[nid + 1];
    let minCls = 99;
    for (let k = s; k < e; k++) {
      if (topo.uRoadClass[k] < minCls) minCls = topo.uRoadClass[k];
    }
    // Any node within 45 m of a tile border (inside or outside) uses global roadClass default width
    // in classic mode so both neighboring tiles compute identical clustering, leg widths, trims, and surface planes.
    // When neighborRoadSources are provided (experimental mode), matched real widths are already merged symmetrically.
    const w =
      !useMergedNeighborWidths &&
      (Math.abs(gx[nid] - tileCenterX) >= halfTile - 45 ||
        Math.abs(gz[nid] - tileCenterZ) >= halfTile - 45)
        ? defaultRoadWidthForClass(minCls)
        : (nodeMaxWidth.get(nid) ?? defaultRoadWidthForClass(minCls));
    candidates.push(nid);
    candWidth.push(w);
  }

  // Union-find clustering using ONLY vehicular widths, capped at JUNCTION_MAX_CLUSTER_DIST_M (12 m),
  // and blocking transitive chaining that would merge two distinct real intersections > 12 m apart.
  const uf = new UnionFind(candidates.length);
  const clusterMembers: number[][] = Array.from({ length: candidates.length }, (_, i) => [i]);
  const maxDistSq = JUNCTION_MAX_CLUSTER_DIST_M * JUNCTION_MAX_CLUSTER_DIST_M;

  // Spatial bucket over candidates for O(n) clustering
  const cCell = 24;
  const cBuckets = new Map<number, number[]>();
  for (let i = 0; i < candidates.length; i++) {
    const nid = candidates[i];
    const cx = Math.floor((gx[nid] - tileCenterX) / cCell);
    const cz = Math.floor((gz[nid] - tileCenterZ) / cCell);
    const k = (cx + 2048) * 4096 + (cz + 2048);
    let b = cBuckets.get(k);
    if (!b) {
      b = [];
      cBuckets.set(k, b);
    }
    b.push(i);
  }

  for (let i = 0; i < candidates.length; i++) {
    const ni = candidates[i];
    const wi = candWidth[i];
    const xi = gx[ni];
    const zi = gz[ni];
    const cx = Math.floor((xi - tileCenterX) / cCell);
    const cz = Math.floor((zi - tileCenterZ) / cCell);
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const b = cBuckets.get((cx + ox + 2048) * 4096 + (cz + oz + 2048));
        if (!b) continue;
        for (let bi = 0; bi < b.length; bi++) {
          const j = b[bi];
          if (j <= i) continue;
          const nj = candidates[j];
          const wj = candWidth[j];
          const thresh = Math.min(JUNCTION_CLUSTER_FACTOR * (wi + wj), JUNCTION_MAX_CLUSTER_DIST_M);
          const dx = xi - gx[nj];
          const dz = zi - gz[nj];
          if (dx * dx + dz * dz >= thresh * thresh) continue;

          const ri = uf.find(i);
          const rj = uf.find(j);
          if (ri === rj) continue;

          // Prevent transitive chaining across a short block (> 12 m diameter)
          const mi = clusterMembers[ri];
          const mj = clusterMembers[rj];
          let tooFar = false;
          for (let a = 0; a < mi.length && !tooFar; a++) {
            const na = candidates[mi[a]];
            const ax = gx[na];
            const az = gz[na];
            for (let b2 = 0; b2 < mj.length; b2++) {
              const nb = candidates[mj[b2]];
              const px = ax - gx[nb];
              const pz = az - gz[nb];
              if (px * px + pz * pz > maxDistSq) {
                tooFar = true;
                break;
              }
            }
          }
          if (tooFar) continue;

          uf.union(ri, rj);
          const newRoot = uf.find(ri);
          const other = newRoot === ri ? rj : ri;
          const dst = clusterMembers[newRoot];
          const src = clusterMembers[other];
          for (let s = 0; s < src.length; s++) dst.push(src[s]);
          src.length = 0;
        }
      }
    }
  }

  // Group clusters deterministically
  const clusterMap = new Map<number, number[]>();
  for (let i = 0; i < candidates.length; i++) {
    const root = uf.find(i);
    let list = clusterMap.get(root);
    if (!list) {
      list = [];
      clusterMap.set(root, list);
    }
    list.push(candidates[i]);
  }

  const sampleH =
    heightSampleFn ??
    ((lx: number, lz: number) =>
      sampleHeightGridBilinear(
        heightGrid.heightsY,
        -halfTile,
        -halfTile,
        heightGrid.samplesPerSide,
        heightGrid.samplesPerSide,
        tileSizeM / (heightGrid.samplesPerSide - 1),
        lx,
        lz
      ));

  const junctions: ComputedJunction[] = [];
  const ownedJunctions: ComputedJunction[] = [];
  const nodeToJunction = new Map<number, ComputedJunction>();

  // Spatial lookup of bridge endpoints so short ground connector stubs attached to a bridge
  // deck (which look degree-1 because buildSyntheticGraphFromRoads skips bridges) are kept.
  let isBridgeEndpoint: ((wx: number, wz: number) => boolean) | undefined;
  if (options?.pruneSyntheticStubs && options?.preserveBridgeConnectedStubs) {
    const BRIDGE_EP_CELL = 4.0;
    const BRIDGE_EP_TOL_SQ = 1.5 * 1.5;
    const epBuckets = new Map<string, number[]>();
    const pushEp = (wx: number, wz: number) => {
      const cx = Math.floor(wx / BRIDGE_EP_CELL);
      const cz = Math.floor(wz / BRIDGE_EP_CELL);
      const key = `${cx},${cz}`;
      let list = epBuckets.get(key);
      if (!list) {
        list = [];
        epBuckets.set(key, list);
      }
      list.push(wx, wz);
    };
    const addSourceBridges = (roads: ReadonlyArray<RenderRoad>, cx: number, cz: number) => {
      for (let ri = 0; ri < roads.length; ri++) {
        const rd = roads[ri];
        if (!rd.bridge || rd.tunnel) continue;
        const pts = rd.ptsDm;
        if (!pts || pts.length < 4) continue;
        pushEp(pts[0] * 0.1 + cx, pts[1] * 0.1 + cz);
        pushEp(pts[pts.length - 2] * 0.1 + cx, pts[pts.length - 1] * 0.1 + cz);
      }
    };
    addSourceBridges(renderRoads, tileCenterX, tileCenterZ);
    if (options.neighborRoadSources) {
      for (let ni = 0; ni < options.neighborRoadSources.length; ni++) {
        const ns = options.neighborRoadSources[ni];
        addSourceBridges(ns.renderRoads, ns.centerX, ns.centerZ);
      }
    }
    if (epBuckets.size > 0) {
      isBridgeEndpoint = (wx: number, wz: number): boolean => {
        const cx = Math.floor(wx / BRIDGE_EP_CELL);
        const cz = Math.floor(wz / BRIDGE_EP_CELL);
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const list = epBuckets.get(`${cx + dx},${cz + dz}`);
            if (!list) continue;
            for (let k = 0; k < list.length; k += 2) {
              const ddx = list[k] - wx;
              const ddz = list[k + 1] - wz;
              if (ddx * ddx + ddz * ddz <= BRIDGE_EP_TOL_SQ) return true;
            }
          }
        }
        return false;
      };
    }
  }
  const preserveBorderStubs = Boolean(options?.preserveBorderConnectedStubs);
  const isProtectedStubEndpoint =
    isBridgeEndpoint || preserveBorderStubs
      ? (wx: number, wz: number): boolean => {
          if (preserveBorderStubs) {
            const dlx = Math.abs(wx - tileCenterX);
            const dlz = Math.abs(wz - tileCenterZ);
            if (Math.abs(dlx - halfTile) <= 1.0 || Math.abs(dlz - halfTile) <= 1.0) return true;
          }
          return isBridgeEndpoint ? isBridgeEndpoint(wx, wz) : false;
        }
      : undefined;

  const clusterRoots = Array.from(clusterMap.keys()).sort((a, b) => candidates[a] - candidates[b]);

  for (let ci = 0; ci < clusterRoots.length; ci++) {
    const nodeList = clusterMap.get(clusterRoots[ci])!;
    nodeList.sort((a, b) => a - b);
    const memberSet = new Set(nodeList);

    // Center = average of clustered nodes
    let sumX = 0;
    let sumZ = 0;
    for (let i = 0; i < nodeList.length; i++) {
      sumX += gx[nodeList[i]];
      sumZ += gz[nodeList[i]];
    }
    const worldCenterX = sumX / nodeList.length;
    const worldCenterZ = sumZ / nodeList.length;
    const centerX = worldCenterX - tileCenterX;
    const centerZ = worldCenterZ - tileCenterZ;
    // Border-straddling junctions only see one tile's RenderRoads per call; using the global
    // roadClass default width guarantees both neighboring tiles compute the exact same
    // leg widths, trim distances, corner curves, and flat surfaceY regardless of load order.
    const isNearTileBorder =
      Math.abs(centerX) >= halfTile - 40 ||
      Math.abs(centerZ) >= halfTile - 40;

    // Collect external legs leaving the cluster, deduplicating multiple cluster nodes targeting the same external node
    const legs: JunctionLeg[] = [];
    const legByToNode = new Map<number, number>();
    let minRoadClass = 99;
    let absorbedInternalNodes: number[] | undefined;
    let prunedEdgeKeys: Set<string> | undefined;

    for (let i = 0; i < nodeList.length; i++) {
      const u = nodeList[i];
      const s = topo.uOffsets[u];
      const e = topo.uOffsets[u + 1];
      for (let k = s; k < e; k++) {
        const v = topo.uNeighbors[k];
        if (memberSet.has(v)) continue; // Internal edge absorbed by junction
        if (options?.absorbInternalDeg2Chains && nodeList.length > 1) {
          const chain = findInternalClusterDeg2Chain(topo, u, v, memberSet);
          if (chain.isInternal) {
            if (!absorbedInternalNodes) absorbedInternalNodes = [];
            for (let mi = 0; mi < chain.midNodes.length; mi++) {
              absorbedInternalNodes.push(chain.midNodes[mi]);
            }
            if (!prunedEdgeKeys) prunedEdgeKeys = new Set<string>();
            for (let ek = 0; ek < chain.edgeKeys.length; ek++) {
              prunedEdgeKeys.add(chain.edgeKeys[ek]);
            }
            continue;
          }
        }
        const dx = gx[v] - gx[u];
        const dz = gz[v] - gz[u];
        const len = Math.hypot(dx, dz);
        if (len < 0.25) continue;
        const cls = topo.uRoadClass[k];
        if (cls < minRoadClass) minRoadClass = cls;
        const ekWidth = edgeKey(u, v);
        const widthM =
          isNearTileBorder && !useMergedNeighborWidths
            ? defaultRoadWidthForClass(cls)
            : (edgeWidthMap.get(ekWidth) ?? fallbackEdgeWidthMap.get(ekWidth) ?? defaultRoadWidthForClass(cls));
        const existingIdx = legByToNode.get(v);
        if (existingIdx !== undefined) {
          const prev = legs[existingIdx];
          if (cls < prev.roadClass || (cls === prev.roadClass && len < Math.hypot(gx[v] - (prev.originX + tileCenterX), gz[v] - (prev.originZ + tileCenterZ)))) {
            const dirX = dx / len;
            const dirZ = dz / len;
            const refX = gx[v] - worldCenterX;
            const refZ = gz[v] - worldCenterZ;
            legs[existingIdx] = {
              ...prev,
              fromNode: u,
              dirX,
              dirZ,
              angle: Math.atan2(refZ, refX),
              widthM: Math.max(prev.widthM, widthM),
              roadClass: cls,
              edgeLenM: walkVehicularEdgeLengthM(topo, u, v, len),
              cornerRadiusM: cornerRadiusForClass(cls),
              originX: gx[u] - tileCenterX,
              originZ: gz[u] - tileCenterZ,
            };
          }
          continue;
        }
        const dirX = dx / len;
        const dirZ = dz / len;
        // Angle around cluster center using outgoing direction (stable for dual carriageways too)
        const refX = gx[v] - worldCenterX;
        const refZ = gz[v] - worldCenterZ;
        const angle = Math.atan2(refZ, refX);
        const effEdgeLenM = walkVehicularEdgeLengthM(topo, u, v, len);

        legByToNode.set(v, legs.length);
        legs.push({
          fromNode: u,
          toNode: v,
          dirX,
          dirZ,
          angle,
          widthM,
          roadClass: cls,
          edgeLenM: effEdgeLenM,
          cornerRadiusM: cornerRadiusForClass(cls),
          trimDistM: 0,
          originX: gx[u] - tileCenterX,
          originZ: gz[u] - tileCenterZ,
          cutX: 0,
          cutZ: 0,
          leftX: 0,
          leftZ: 0,
          rightX: 0,
          rightZ: 0,
          hasStopLine: false,
          hasCrosswalk: false,
        });
      }
    }

    // Prune buried degree-1 overshoot stubs on synthetic/Lab-edited graphs before trim/polygon generation.
    // Prevents an overshoot of 0.5–3 m past a crossing centerline from carving a giant V-wedge hole into a T-junction.
    if (options?.pruneSyntheticStubs && legs.length >= 3) {
      const keep = new Uint8Array(legs.length);
      keep.fill(1);
      let keepCount = legs.length;
      for (let i = 0; i < legs.length && keepCount >= 3; i++) {
        const leg = legs[i];
        let maxOtherHalfW = 0;
        for (let j = 0; j < legs.length; j++) {
          if (j === i || !keep[j]) continue;
          const hw = legs[j].widthM * 0.5;
          if (hw > maxOtherHalfW) maxOtherHalfW = hw;
        }
        const firstLenM = Math.hypot(
          gx[leg.toNode] - gx[leg.fromNode],
          gz[leg.toNode] - gz[leg.fromNode]
        );
        const stub = isShortDeadEndStub(
          topo,
          leg.fromNode,
          leg.toNode,
          firstLenM,
          maxOtherHalfW + 1.0,
          isProtectedStubEndpoint
        );
        if (stub.isStub) {
          keep[i] = 0;
          keepCount--;
          if (!prunedEdgeKeys) prunedEdgeKeys = new Set<string>();
          for (let ek = 0; ek < stub.edgeKeys.length; ek++) {
            prunedEdgeKeys.add(stub.edgeKeys[ek]);
          }
        }
      }
      if (keepCount < legs.length) {
        const filtered: JunctionLeg[] = [];
        for (let i = 0; i < legs.length; i++) {
          if (keep[i]) filtered.push(legs[i]);
        }
        legs.length = 0;
        for (let i = 0; i < filtered.length; i++) legs.push(filtered[i]);
        // Recompute minRoadClass from surviving legs
        minRoadClass = 99;
        for (let i = 0; i < legs.length; i++) {
          if (legs[i].roadClass < minRoadClass) minRoadClass = legs[i].roadClass;
        }
      }
    }

    if (legs.length < 2) continue;

    // Skip redundant straight-through 2-leg junctions with nearly equal widths so they do not
    // stamp a solid blank dark asphalt rectangle over continuous lane markings.
    if (options?.skipStraightSameWidthDeg2 && legs.length === 2) {
      const dot = legs[0].dirX * legs[1].dirX + legs[0].dirZ * legs[1].dirZ;
      if (dot < -0.94 && Math.abs(legs[0].widthM - legs[1].widthM) < 0.25) {
        continue;
      }
    }

    // Sort legs deterministically by angle ascending (clockwise in XZ viewed from +Y)
    legs.sort((a, b) => (a.angle !== b.angle ? a.angle - b.angle : a.toNode - b.toNode));

    // Compute trim distances & exact cut point coordinates
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const t = computeLegTrimDist(legs, i);
      leg.trimDistM = t;
      leg.cutX = leg.originX + leg.dirX * t;
      leg.cutZ = leg.originZ + leg.dirZ * t;
      // Right = (-dirZ, dirX), Left = (dirZ, -dirX)
      const hw = leg.widthM * 0.5;
      leg.leftX = leg.cutX + leg.dirZ * hw;
      leg.leftZ = leg.cutZ - leg.dirX * hw;
      leg.rightX = leg.cutX - leg.dirZ * hw;
      leg.rightZ = leg.cutZ + leg.dirX * hw;
    }

    // Check traffic signals (within 25 m of junction center) & crossings (within 15 m of leg cut point)
    let hasNearbySignal = false;
    if (trafficSignals && trafficSignals.length > 0) {
      const sigRSq = JUNCTION_SIGNAL_RADIUS_M * JUNCTION_SIGNAL_RADIUS_M;
      for (let s = 0; s < trafficSignals.length; s++) {
        const sg = trafficSignals[s];
        const dx = sg.xDm * 0.1 - centerX;
        const dz = sg.zDm * 0.1 - centerZ;
        if (dx * dx + dz * dz <= sigRSq) {
          hasNearbySignal = true;
          break;
        }
      }
    }

    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      // Stop line on legs with traffic signal OR lower priority class than main road at junction
      leg.hasStopLine = hasNearbySignal || leg.roadClass > minRoadClass;
      if (crossings && crossings.length > 0) {
        const crRSq = JUNCTION_CROSSING_RADIUS_M * JUNCTION_CROSSING_RADIUS_M;
        for (let c = 0; c < crossings.length; c++) {
          const cr = crossings[c];
          if (cr.kind !== 'crossing') continue;
          const dx = cr.xDm * 0.1 - leg.cutX;
          const dz = cr.zDm * 0.1 - leg.cutZ;
          if (dx * dx + dz * dz <= crRSq) {
            leg.hasCrosswalk = true;
            break;
          }
        }
      }
    }

    // Build curved non-self-intersecting polygon & triangulate with ShapeUtils
    const { corners, polyX, polyZ, polyEdgeIsLeg, usedConvexHull, triIndices } = buildJunctionPolygon(
      legs,
      centerX,
      centerZ,
      options?.fixAcuteCollapseSegCross === true
    );
    if (polyX.length < 3 || triIndices.length < 3) continue;

    // Bounds
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < polyX.length; i++) {
      if (polyX[i] < minX) minX = polyX[i];
      if (polyX[i] > maxX) maxX = polyX[i];
      if (polyZ[i] < minZ) minZ = polyZ[i];
      if (polyZ[i] > maxZ) maxZ = polyZ[i];
    }

    // Sloped least-squares junction plane fit to leg cut-point heights (max slope <= 30%).
    const legPtsX: number[] = new Array(legs.length);
    const legPtsZ: number[] = new Array(legs.length);
    const legPtsY: number[] = new Array(legs.length);
    const legWeights: number[] = new Array(legs.length);
    for (let i = 0; i < legs.length; i++) {
      legPtsX[i] = legs[i].cutX;
      legPtsZ[i] = legs[i].cutZ;
      legPtsY[i] = sampleH(legs[i].cutX, legs[i].cutZ, legs[i].roadClass);
      legWeights[i] = legs[i].widthM;
    }
    const fitted = fitJunctionPlane(
      centerX,
      centerZ,
      legPtsX,
      legPtsZ,
      legPtsY,
      legWeights,
      options?.maxPlaneSlope ?? JUNCTION_MAX_PLANE_SLOPE
    );

    let polyMinH = sampleH(centerX, centerZ, minRoadClass);
    let polyMaxH = polyMinH;
    for (let i = 0; i < polyX.length; i++) {
      const hp = sampleH(polyX[i], polyZ[i], minRoadClass);
      if (hp < polyMinH) polyMinH = hp;
      if (hp > polyMaxH) polyMaxH = hp;
    }
    const clampedTerrainY = Math.max(polyMinH - 0.5, Math.min(polyMaxH + 0.5, fitted.a));
    const surfaceY = clampedTerrainY + yOffsetM;
    const planeSlopeX = fitted.bx;
    const planeSlopeZ = fitted.bz;

    const ownedByTile =
      centerX >= -halfTile && centerX < halfTile && centerZ >= -halfTile && centerZ < halfTile;

    const junc: ComputedJunction = {
      id: `j_${nodeList[0]}`,
      worldCenterX,
      worldCenterZ,
      centerX,
      centerZ,
      ownedByTile,
      nodeIds: nodeList,
      minRoadClass,
      legs,
      corners,
      polyX,
      polyZ,
      polyEdgeIsLeg,
      surfaceY,
      planeSlopeX,
      planeSlopeZ,
      minX,
      maxX,
      minZ,
      maxZ,
      usedConvexHull,
      triIndices,
      prunedEdgeKeys,
      hasTrafficSignal: hasNearbySignal,
    };

    junctions.push(junc);
    if (ownedByTile) ownedJunctions.push(junc);
    for (let i = 0; i < nodeList.length; i++) {
      nodeToJunction.set(nodeList[i], junc);
    }
    if (absorbedInternalNodes) {
      for (let i = 0; i < absorbedInternalNodes.length; i++) {
        nodeToJunction.set(absorbedInternalNodes[i], junc);
      }
    }
  }

  // Separate any overlapping adjacent junction polygons (e.g., acute forks projecting into neighbors)
  resolveOverlappingJunctionPolygons(
    junctions,
    sampleH,
    yOffsetM,
    options?.maxPlaneSlope ?? JUNCTION_MAX_PLANE_SLOPE,
    options?.fixAcuteCollapseSegCross === true
  );

  // Silence unused helper warning
  void signedAreaXZ;

  return {
    junctions,
    ownedJunctions,
    nodeToJunction,
    matcher,
    edgeWidthMap,
    topology: topo,
    tileCenterX,
    tileCenterZ,
    tileSizeM,
  };
}

/** Finds the leg of `junc` whose outgoing direction matches `(outDirX, outDirZ)` best (or connects to `nextNode`). */
function matchLegOnJunction(
  junc: ComputedJunction,
  fromNode: number,
  outDirX: number,
  outDirZ: number,
  targetNode: number
): JunctionLeg | null {
  let bestLeg: JunctionLeg | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < junc.legs.length; i++) {
    const leg = junc.legs[i];
    if (targetNode >= 0 && leg.toNode === targetNode && leg.fromNode === fromNode) {
      return leg;
    }
    const dot = leg.dirX * outDirX + leg.dirZ * outDirZ;
    const nodeBonus = leg.fromNode === fromNode ? 0.5 : 0;
    const score = dot + nodeBonus;
    if (score > bestScore && dot > 0.4) {
      bestScore = score;
      bestLeg = leg;
    }
  }
  return bestLeg;
}

/**
 * Splits every non-tunnel at-grade RenderRoad polyline at ALL junction vertices (including interior vertices)
 * and trims each resulting run strictly to its junction leg's cut point.
 * Bridges and tunnels pass through untouched.
 */
export function splitAndTrimRoadsAtJunctions(
  roads: ReadonlyArray<RenderRoad>,
  network: TileJunctionNetwork,
  options?: {
    preserveConnectedShortRuns?: boolean;
    tileSizeM?: number;
    trimCrossBorderOverlaps?: boolean;
    dropPostCutStubVertices?: boolean;
  }
): SplitRoadSegment[] {
  const out: SplitRoadSegment[] = [];
  const { matcher, nodeToJunction } = network;
  const preserveConnectedShortRuns = Boolean(options?.preserveConnectedShortRuns);
  const dropPostCutStubVertices = Boolean(options?.dropPostCutStubVertices);
  const dropPostCutStubs = (rx: number[], rz: number[], leg: JunctionLeg, atStart: boolean) => {
    if (!dropPostCutStubVertices || rx.length < 3) return;
    while (rx.length >= 3) {
      const idx = atStart ? 1 : rx.length - 2;
      const vx = rx[idx] - leg.cutX;
      const vz = rz[idx] - leg.cutZ;
      const dist = Math.hypot(vx, vz);
      const ahead = vx * leg.dirX + vz * leg.dirZ;
      if (ahead < 1.8 || (dist > 1e-4 && dist < 4.5 && ahead < dist * 0.6)) {
        rx.splice(idx, 1);
        rz.splice(idx, 1);
      } else {
        break;
      }
    }
  };
  const halfTile = options?.tileSizeM && options.tileSizeM > 0 ? options.tileSizeM * 0.5 : 0;
  const trimCrossBorderOverlaps = Boolean(options?.trimCrossBorderOverlaps) && halfTile > 0;
  const isOnTileBorder = (x: number, z: number): boolean =>
    halfTile > 0 && (Math.abs(x) >= halfTile - 1.0 || Math.abs(z) >= halfTile - 1.0);

  const touchesOtherRoadEndpoint = (selfIdx: number, x: number, z: number): boolean => {
    for (let j = 0; j < roads.length; j++) {
      if (j === selfIdx) continue;
      const o = roads[j];
      if (o.tunnel || o.bridge || o.layer !== 0 || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const op = o.ptsDm;
      const on = Math.floor(op.length / 2);
      if (on < 2) continue;
      if (
        Math.hypot(op[0] * 0.1 - x, op[1] * 0.1 - z) <= 0.5 ||
        Math.hypot(op[(on - 1) * 2] * 0.1 - x, op[(on - 1) * 2 + 1] * 0.1 - z) <= 0.5
      ) {
        return true;
      }
    }
    return false;
  };

  const touchesBridgeEndpoint = (x: number, z: number): boolean => {
    for (let j = 0; j < roads.length; j++) {
      const o = roads[j];
      if (!o.bridge || o.tunnel) continue;
      const op = o.ptsDm;
      const on = Math.floor(op.length / 2);
      if (on < 2) continue;
      if (
        Math.hypot(op[0] * 0.1 - x, op[1] * 0.1 - z) <= 1.5 ||
        Math.hypot(op[(on - 1) * 2] * 0.1 - x, op[(on - 1) * 2 + 1] * 0.1 - z) <= 1.5
      ) {
        return true;
      }
    }
    return false;
  };

  interface PendingLegContinuation {
    junction: ComputedJunction;
    leg: JunctionLeg;
    tipX: number;
    tipZ: number;
    remainingTrimM: number;
    sourceRoad: RenderRoad;
  }
  const pendingLegContinuations: PendingLegContinuation[] = [];

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tunnel || r.bridge || r.layer !== 0 || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) {
      out.push({
        road: r,
        startJunction: null,
        startLeg: null,
        endJunction: null,
        endLeg: null,
        consumed: false,
      });
      continue;
    }

    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;

    // Match every vertex to global graph node & junction
    const vNodes = new Int32Array(n);
    const vJunc: Array<ComputedJunction | null> = new Array(n);
    let anyJunction = false;
    for (let k = 0; k < n; k++) {
      const nid = matcher.match(pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1);
      vNodes[k] = nid;
      const j = nid >= 0 ? nodeToJunction.get(nid) ?? null : null;
      vJunc[k] = j;
      if (j) anyJunction = true;
    }

    if (!anyJunction) {
      let totalLen = 0;
      for (let k = 0; k < n - 1; k++) {
        totalLen += Math.hypot(
          (pts[(k + 1) * 2] - pts[k * 2]) * 0.1,
          (pts[(k + 1) * 2 + 1] - pts[k * 2 + 1]) * 0.1
        );
      }
      if (totalLen < 3.0) {
        const sx = pts[0] * 0.1;
        const sz = pts[1] * 0.1;
        const ex = pts[(n - 1) * 2] * 0.1;
        const ez = pts[(n - 1) * 2 + 1] * 0.1;
        let touchesBridge = false;
        for (let b = 0; b < roads.length && !touchesBridge; b++) {
          const br = roads[b];
          if (!br.bridge || br.tunnel) continue;
          const bp = br.ptsDm;
          const bn = Math.floor(bp.length / 2);
          if (bn < 2) continue;
          const bx0 = bp[0] * 0.1;
          const bz0 = bp[1] * 0.1;
          const bx1 = bp[(bn - 1) * 2] * 0.1;
          const bz1 = bp[(bn - 1) * 2 + 1] * 0.1;
          if (
            Math.hypot(sx - bx0, sz - bz0) <= 1.5 ||
            Math.hypot(sx - bx1, sz - bz1) <= 1.5 ||
            Math.hypot(ex - bx0, ez - bz0) <= 1.5 ||
            Math.hypot(ex - bx1, ez - bz1) <= 1.5
          ) {
            touchesBridge = true;
          }
        }
        if (
          !touchesBridge &&
          !(
            preserveConnectedShortRuns &&
            ((touchesOtherRoadEndpoint(i, sx, sz) && touchesOtherRoadEndpoint(i, ex, ez)) ||
              isOnTileBorder(sx, sz) ||
              isOnTileBorder(ex, ez))
          )
        ) {
          continue;
        }
      }
      out.push({
        road: r,
        startJunction: null,
        startLeg: null,
        endJunction: null,
        endLeg: null,
        consumed: false,
      });
      continue;
    }

    // Split into contiguous sub-runs between junction vertices
    let startIdx = 0;
    while (startIdx < n - 1) {
      let endIdx = startIdx + 1;
      while (endIdx < n - 1 && vJunc[endIdx] === null) {
        endIdx++;
      }

      const sj = vJunc[startIdx];
      const ej = vJunc[endIdx];

      // Skip runs completely inside the same junction cluster (internal edges)
      if (sj && ej && sj === ej && endIdx === startIdx + 1) {
        startIdx = endIdx;
        continue;
      }

      // Skip runs whose edge was pruned as a buried dead-end overshoot stub
      if (
        (sj?.prunedEdgeKeys &&
          vNodes[startIdx] >= 0 &&
          vNodes[startIdx + 1] >= 0 &&
          sj.prunedEdgeKeys.has(edgeKey(vNodes[startIdx], vNodes[startIdx + 1]))) ||
        (ej?.prunedEdgeKeys &&
          vNodes[endIdx - 1] >= 0 &&
          vNodes[endIdx] >= 0 &&
          ej.prunedEdgeKeys.has(edgeKey(vNodes[endIdx - 1], vNodes[endIdx])))
      ) {
        startIdx = endIdx;
        continue;
      }

      // Build coordinates in meters for this sub-run
      const runX: number[] = [];
      const runZ: number[] = [];
      for (let k = startIdx; k <= endIdx; k++) {
        runX.push(pts[k * 2] * 0.1);
        runZ.push(pts[k * 2 + 1] * 0.1);
      }

      let startLeg: JunctionLeg | null = null;
      let endLeg: JunctionLeg | null = null;

      // Trim start at sj
      if (sj) {
        const dx = runX[1] - runX[0];
        const dz = runZ[1] - runZ[0];
        const len = Math.hypot(dx, dz) || 1;
        startLeg = matchLegOnJunction(sj, vNodes[startIdx], dx / len, dz / len, vNodes[startIdx + 1]);
        if (startLeg) {
          // Consume vertices closer to leg origin than trimDistM
          const targetT = startLeg.trimDistM;
          let totalRunLen = 0;
          for (let k = 0; k < runX.length - 1; k++) {
            totalRunLen += Math.hypot(runX[k + 1] - runX[k], runZ[k + 1] - runZ[k]);
          }
          if (preserveConnectedShortRuns && !ej && totalRunLen <= targetT + 0.05) {
            pendingLegContinuations.push({
              junction: sj,
              leg: startLeg,
              tipX: runX[runX.length - 1],
              tipZ: runZ[runZ.length - 1],
              remainingTrimM: Math.max(0, targetT - totalRunLen),
              sourceRoad: r,
            });
            startIdx = endIdx;
            continue;
          }
          let accum = 0;
          let dropCount = 0;
          while (dropCount < runX.length - 1) {
            const sl = Math.hypot(runX[dropCount + 1] - runX[dropCount], runZ[dropCount + 1] - runZ[dropCount]);
            if (accum + sl >= targetT) break;
            accum += sl;
            dropCount++;
          }
          if (dropCount > 0) {
            runX.splice(0, dropCount);
            runZ.splice(0, dropCount);
          }
          runX[0] = startLeg.cutX;
          runZ[0] = startLeg.cutZ;
          dropPostCutStubs(runX, runZ, startLeg, true);
        }
      }

      // Trim end at ej
      if (ej && runX.length >= 2) {
        const last = runX.length - 1;
        const dx = runX[last - 1] - runX[last];
        const dz = runZ[last - 1] - runZ[last];
        const len = Math.hypot(dx, dz) || 1;
        endLeg = matchLegOnJunction(ej, vNodes[endIdx], dx / len, dz / len, vNodes[endIdx - 1]);
        if (endLeg) {
          const targetT = endLeg.trimDistM;
          let totalRunLen = 0;
          for (let k = 0; k < runX.length - 1; k++) {
            totalRunLen += Math.hypot(runX[k + 1] - runX[k], runZ[k + 1] - runZ[k]);
          }
          if (preserveConnectedShortRuns && !sj && totalRunLen <= targetT + 0.05) {
            pendingLegContinuations.push({
              junction: ej,
              leg: endLeg,
              tipX: runX[0],
              tipZ: runZ[0],
              remainingTrimM: Math.max(0, targetT - totalRunLen),
              sourceRoad: r,
            });
            startIdx = endIdx;
            continue;
          }
          let accum = 0;
          let dropCount = 0;
          while (runX.length - 1 - dropCount > 0) {
            const pA = runX.length - 1 - dropCount;
            const pB = pA - 1;
            const sl = Math.hypot(runX[pB] - runX[pA], runZ[pB] - runZ[pA]);
            if (accum + sl >= targetT) break;
            accum += sl;
            dropCount++;
          }
          if (dropCount > 0) {
            runX.splice(runX.length - dropCount, dropCount);
            runZ.splice(runZ.length - dropCount, dropCount);
          }
          const nl = runX.length - 1;
          runX[nl] = endLeg.cutX;
          runZ[nl] = endLeg.cutZ;
          dropPostCutStubs(runX, runZ, endLeg, false);
        }
      }

      // Check remaining length after trimming both ends
      if (runX.length < 2) {
        startIdx = endIdx;
        continue;
      }
      let remLen = 0;
      for (let k = 0; k < runX.length - 1; k++) {
        remLen += Math.hypot(runX[k + 1] - runX[k], runZ[k + 1] - runZ[k]);
      }
      // If start & end trimmed past each other (dot product reversed on 2-point segment), mark consumed
      if (sj && ej && runX.length === 2) {
        const origDx = pts[endIdx * 2] * 0.1 - pts[startIdx * 2] * 0.1;
        const origDz = pts[endIdx * 2 + 1] * 0.1 - pts[startIdx * 2 + 1] * 0.1;
        const newDx = runX[1] - runX[0];
        const newDz = runZ[1] - runZ[0];
        if (origDx * newDx + origDz * newDz <= 0.01) {
          startIdx = endIdx;
          continue;
        }
      }
      if (remLen < 0.05) {
        startIdx = endIdx;
        continue;
      }
      // Discard dangling vehicular stubs < 3 m that do not connect two junctions
      if (r.roadClass <= MAX_VEHICULAR_ROAD_CLASS && remLen < 3.0 && !(startLeg && endLeg)) {
        const keepConnected =
          preserveConnectedShortRuns &&
          ((startLeg &&
            !endLeg &&
            (touchesOtherRoadEndpoint(i, runX[runX.length - 1], runZ[runZ.length - 1]) ||
              touchesBridgeEndpoint(runX[runX.length - 1], runZ[runZ.length - 1]) ||
              isOnTileBorder(runX[runX.length - 1], runZ[runZ.length - 1]))) ||
            (endLeg &&
              !startLeg &&
              (touchesOtherRoadEndpoint(i, runX[0], runZ[0]) ||
                touchesBridgeEndpoint(runX[0], runZ[0]) ||
                isOnTileBorder(runX[0], runZ[0]))));
        if (!keepConnected) {
          startIdx = endIdx;
          continue;
        }
      }

      // Build new sub-RenderRoad preserving all metadata
      const newPtsDm: number[] = new Array(runX.length * 2);
      for (let k = 0; k < runX.length; k++) {
        newPtsDm[k * 2] = Math.round(runX[k] * 10);
        newPtsDm[k * 2 + 1] = Math.round(runZ[k] * 10);
      }
      out.push({
        road: {
          ...r,
          ptsDm: newPtsDm,
        },
        startJunction: startLeg ? sj : null,
        startLeg,
        endJunction: endLeg ? ej : null,
        endLeg,
        consumed: false,
      });

      startIdx = endIdx;
    }
  }

  // Propagate fully-consumed single-junction short-road leg trims across degree-2 continuations
  // so split OSM ways crossing a junction mouth never leave an open gap.
  if (preserveConnectedShortRuns && pendingLegContinuations.length > 0) {
    applyPendingLegContinuationsExperimental(out, pendingLegContinuations, dropPostCutStubs);
  }

  // Trim and bind border road endpoints that protrude inside a neighbor-owned junction polygon
  // (where the junction's leg cut lies inside this tile, so `along < 0`).
  if (trimCrossBorderOverlaps && network.junctions.length > 0) {
    trimCrossBorderJunctionOverlapsExperimental(out, network, isOnTileBorder);
  }

  return out;
}

function smoothstep01(t: number): number {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export interface ProfileEndpointBinding {
  startJunction: ComputedJunction | null;
  startLeg: JunctionLeg | null;
  endJunction: ComputedJunction | null;
  endLeg: JunctionLeg | null;
  /** > 0 when this start endpoint is on a tile border continuing a junction leg owned by an adjacent tile. */
  startVirtualDistM?: number;
  /** > 0 when this end endpoint is on a tile border continuing a junction leg owned by an adjacent tile. */
  endVirtualDistM?: number;
}

export interface MinimalRoadProfile {
  count: number;
  xs: Float32Array;
  zs: Float32Array;
  ys: Float32Array;
  leftYs: Float32Array;
  rightYs: Float32Array;
  lOffX: Float32Array;
  lOffZ: Float32Array;
  rOffX: Float32Array;
  rOffZ: Float32Array;
  perpX?: Float32Array;
  perpZ?: Float32Array;
  dists: Float32Array;
  halfW: number;
  yOff?: number;
  isBridge?: boolean;
  road: RenderRoad;
}

/**
 * Binds unbound road endpoints that lie on a tile border to any nearby junction leg across the
 * border (within `JUNCTION_TRANSITION_MAX_M`), so both tiles apply the exact same smoothstep
 * transition curve at the shared border vertex (eliminating cross-tile road steps).
 */
export function bindCrossBorderJunctionLegs(
  profiles: ReadonlyArray<MinimalRoadProfile>,
  bindings: ProfileEndpointBinding[],
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  skipProfiles?: ReadonlySet<number>
): number {
  if (junctions.length === 0) return 0;
  const half = tileSizeM * 0.5;
  const borderTol = 1.5;
  let boundCount = 0;

  const isNearBorder = (x: number, z: number): boolean =>
    Math.abs(x) >= half - borderTol || Math.abs(z) >= half - borderTol;

  const findCrossBorderLeg = (
    ex: number,
    ez: number,
    dirX: number,
    dirZ: number,
    isStart: boolean
  ): { junction: ComputedJunction; leg: JunctionLeg; distAlong: number } | null => {
    let best: { junction: ComputedJunction; leg: JunctionLeg; distAlong: number } | null = null;
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      // Quick distance reject
      const dj = Math.hypot(ex - j.centerX, ez - j.centerZ);
      if (dj > JUNCTION_TRANSITION_MAX_M + 35.0) continue;
      for (let li = 0; li < j.legs.length; li++) {
        const leg = j.legs[li];
        const rx = ex - leg.cutX;
        const rz = ez - leg.cutZ;
        const along = rx * leg.dirX + rz * leg.dirZ;
        if (along < -0.5 || along > JUNCTION_TRANSITION_MAX_M) continue;
        const perpDist = Math.abs(-rx * leg.dirZ + rz * leg.dirX);
        const maxPerp = Math.max(1.5, leg.widthM * 0.5 * 0.65);
        if (perpDist > maxPerp) continue;
        // Signed direction check: start leaves junction along +leg.dir; end enters along -leg.dir.
        const dot = dirX * leg.dirX + dirZ * leg.dirZ;
        if (isStart ? dot < 0.85 : dot > -0.85) continue;
        const effDist = Math.max(0.001, along);
        if (!best || effDist < best.distAlong) {
          best = { junction: j, leg, distAlong: effDist };
        }
      }
    }
    return best;
  };

  for (let i = 0; i < profiles.length; i++) {
    if (skipProfiles?.has(i)) continue;
    const p = profiles[i];
    const bind = bindings[i];
    if (!bind || p.count < 2 || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    if (p.isBridge) continue;
    const last = p.count - 1;
    const totalLen = p.dists[last];
    const startNearBorder = isNearBorder(p.xs[0], p.zs[0]);
    const endNearBorder = isNearBorder(p.xs[last], p.zs[last]);

    if (!bind.startJunction && (startNearBorder || (endNearBorder && totalLen <= JUNCTION_TRANSITION_MAX_M))) {
      const dx = p.xs[1] - p.xs[0];
      const dz = p.zs[1] - p.zs[0];
      const l = Math.hypot(dx, dz) || 1;
      const match = findCrossBorderLeg(p.xs[0], p.zs[0], dx / l, dz / l, true);
      if (match && (startNearBorder || match.distAlong + totalLen <= JUNCTION_TRANSITION_MAX_M)) {
        bind.startJunction = match.junction;
        bind.startLeg = match.leg;
        bind.startVirtualDistM = match.distAlong;
        boundCount++;
      }
    }

    if (!bind.endJunction && (endNearBorder || (startNearBorder && totalLen <= JUNCTION_TRANSITION_MAX_M))) {
      const dx = p.xs[last] - p.xs[last - 1];
      const dz = p.zs[last] - p.zs[last - 1];
      const l = Math.hypot(dx, dz) || 1;
      const match = findCrossBorderLeg(p.xs[last], p.zs[last], dx / l, dz / l, false);
      if (match && (endNearBorder || match.distAlong + totalLen <= JUNCTION_TRANSITION_MAX_M)) {
        bind.endJunction = match.junction;
        bind.endLeg = match.leg;
        bind.endVirtualDistM = match.distAlong;
        boundCount++;
      }
    }
  }
  return boundCount;
}

/**
 * Transitions each leg profile smoothly to its junction's single flat surface height
 * over L = max(12 m, 2 * width) (lengthened up to 30 m if needed to keep slope <= 8%),
 * fades banking to 0 at the cut point, and locks exact coincident vertex coordinates
 * between the leg's end and the junction polygon edge.
 *
 * When a binding is virtual (`startVirtualDistM > 0` or `endVirtualDistM > 0`) because
 * the junction sits across a tile border, coordinates stay on the border and the exact
 * same world-space blend curve `smoothstep01(1 - (s0 + d) / L)` is evaluated so both
 * tiles meet with 0.000 m step.
 */
const appliedJunctionDeltas = new WeakMap<
  MinimalRoadProfile,
  {
    startC: Float64Array;
    startL: Float64Array;
    startR: Float64Array;
    endC: Float64Array;
    endL: Float64Array;
    endR: Float64Array;
  }
>();

export function applyJunctionTransitionsToProfiles(
  profiles: ReadonlyArray<MinimalRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  recomputeNormals: (prof: MinimalRoadProfile) => void,
  sampleFieldY?: (lx: number, lz: number, roadClass: number) => number,
  tileSizeM?: number,
  skipProfiles?: ReadonlySet<number>,
  preserveLockedEndpoints = false
): void {
  const half = tileSizeM ? tileSizeM * 0.5 : Infinity;
  const nearBorder = (x: number, z: number): boolean =>
    tileSizeM !== undefined && (Math.abs(x) >= half - 1.5 || Math.abs(z) >= half - 1.5);

  for (let i = 0; i < profiles.length; i++) {
    if (skipProfiles && skipProfiles.has(i)) continue;
    const prof = profiles[i];
    const bind = bindings[i];
    if (!bind || prof.count < 2) continue;

    const { count, xs, zs, ys, leftYs, rightYs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, dists } = prof;
    const totalLen = dists[count - 1];
    const startV = bind.startVirtualDistM ?? 0;
    const endV = bind.endVirtualDistM ?? 0;
    const hasStart = bind.startJunction !== null && bind.startLeg !== null;
    const hasEnd = bind.endJunction !== null && bind.endLeg !== null;
    if (!hasStart && !hasEnd) continue;

    const isStartVirtual = hasStart && startV > 0;
    const isEndVirtual = hasEnd && endV > 0;
    const lockStartReal = hasStart && !isStartVirtual;
    const lockEndReal = hasEnd && !isEndVirtual;

    // Roll back any previously applied virtual/world-base deltas so repeated calls stay idempotent
    let applied = appliedJunctionDeltas.get(prof);
    if (applied && applied.startC.length === count) {
      for (let k = 0; k < count; k++) {
        ys[k] -= applied.startC[k] + applied.endC[k];
        leftYs[k] -= applied.startL[k] + applied.endL[k];
        rightYs[k] -= applied.startR[k] + applied.endR[k];
        applied.startC[k] = 0;
        applied.startL[k] = 0;
        applied.startR[k] = 0;
        applied.endC[k] = 0;
        applied.endL[k] = 0;
        applied.endR[k] = 0;
      }
    } else {
      applied = {
        startC: new Float64Array(count),
        startL: new Float64Array(count),
        startR: new Float64Array(count),
        endC: new Float64Array(count),
        endL: new Float64Array(count),
        endR: new Float64Array(count),
      };
      appliedJunctionDeltas.set(prof, applied);
    }

    // 1. Lock exact XZ coordinates at junction-facing interior endpoints (never pull border vertices off the border!)
    if (lockStartReal) {
      const leg = bind.startLeg!;
      xs[0] = leg.cutX;
      zs[0] = leg.cutZ;
      // Profile leaves junction along +leg.dir, so profile's +perp = (-leg.dirZ, leg.dirX) = leg.right side.
      lOffX[0] = leg.rightX - leg.cutX;
      lOffZ[0] = leg.rightZ - leg.cutZ;
      rOffX[0] = leg.leftX - leg.cutX;
      rOffZ[0] = leg.leftZ - leg.cutZ;
      if (perpX && perpZ) {
        perpX[0] = -leg.dirZ;
        perpZ[0] = leg.dirX;
      }
    }
    if (lockEndReal) {
      const last = count - 1;
      const leg = bind.endLeg!;
      xs[last] = leg.cutX;
      zs[last] = leg.cutZ;
      // Profile enters junction along -leg.dir, so profile's +perp = (leg.dirZ, -leg.dirX) = leg.left side.
      lOffX[last] = leg.leftX - leg.cutX;
      lOffZ[last] = leg.leftZ - leg.cutZ;
      rOffX[last] = leg.rightX - leg.cutX;
      rOffZ[last] = leg.rightZ - leg.cutZ;
      if (perpX && perpZ) {
        perpX[last] = leg.dirZ;
        perpZ[last] = -leg.dirX;
      }
    }

    // 2. Smoothstep elevation & banking transitions (max slope <= 8%)
    // Only cap L to halfCap when BOTH ends are real interior junctions; if the far end sits
    // on a tile border, use the FULL L so the adjacent tile reproduces the exact same height!
    const last = count - 1;
    const startTouchesBorder = nearBorder(xs[0], zs[0]);
    const endTouchesBorder = nearBorder(xs[last], zs[last]);
    const halfCap = hasStart && hasEnd ? totalLen * 0.5 : totalLen;
    const yOff = prof.yOff ?? ROAD_UNIFIED_Y_OFFSET_M;

    let startTargetC = 0, startTargetL = 0, startTargetR = 0;
    let endTargetC = 0, endTargetL = 0, endTargetR = 0;

    if (hasStart) {
      const sj = bind.startJunction!;
      const leg = bind.startLeg!;
      const targetCenterY = evalJunctionSurfaceY(sj, leg.cutX, leg.cutZ);
      const targetLeftY = evalJunctionSurfaceY(sj, leg.rightX, leg.rightZ);
      const targetRightY = evalJunctionSurfaceY(sj, leg.leftX, leg.leftZ);
      startTargetC = targetCenterY;
      startTargetL = targetLeftY;
      startTargetR = targetRightY;
      const useWorldBase = sampleFieldY !== undefined && (isStartVirtual || endTouchesBorder);
      const baseC = useWorldBase ? sampleFieldY(leg.cutX, leg.cutZ, prof.road.roadClass) + yOff : ys[0];
      let baseL = leftYs[0];
      let baseR = rightYs[0];
      if (useWorldBase) {
        const rawL = sampleFieldY(leg.rightX, leg.rightZ, prof.road.roadClass) + yOff;
        const rawR = sampleFieldY(leg.leftX, leg.leftZ, prof.road.roadClass) + yOff;
        if (preserveLockedEndpoints) {
          const halfW = Math.max(1.5, prof.road.widthM * 0.5);
          const maxCross = 0.085;
          const clampedSlope = Math.max(-maxCross, Math.min(maxCross, (rawL - rawR) / Math.max(2.0, halfW * 2)));
          baseL = baseC + clampedSlope * halfW;
          baseR = baseC - clampedSlope * halfW;
        } else {
          baseL = rawL;
          baseR = rawR;
        }
      }
      const dy = targetCenterY - baseC;
      const dLeft = targetLeftY - baseL;
      const dRight = targetRightY - baseR;
      const minL = Math.max(JUNCTION_TRANSITION_MIN_M, 2.0 * prof.road.widthM);
      const slopeL = (1.5 * Math.abs(dy)) / JUNCTION_MAX_SLOPE;
      const rawL = Math.max(minL, Math.min(JUNCTION_TRANSITION_MAX_M, slopeL));
      const L = isStartVirtual || endTouchesBorder ? rawL : Math.min(halfCap, rawL);
      const fadeEnd = preserveLockedEndpoints && isStartVirtual && lockEndReal;
      for (let k = 0; k < count; k++) {
        const d = startV + dists[k];
        if (d > L) break;
        let w = L > 1e-4 ? smoothstep01(1 - d / L) : 1;
        if (fadeEnd) {
          w *= smoothstep01((totalLen - dists[k]) / Math.max(0.5, totalLen));
        }
        const dc = dy * w;
        const dl = dLeft * w;
        const dr = dRight * w;
        ys[k] = ys[k] + dc;
        leftYs[k] = leftYs[k] + dl;
        rightYs[k] = rightYs[k] + dr;
        applied.startC[k] = dc;
        applied.startL[k] = dl;
        applied.startR[k] = dr;
      }
      if (!isStartVirtual) {
        ys[0] = targetCenterY;
        leftYs[0] = targetLeftY;
        rightYs[0] = targetRightY;
        if (count > 2) {
          if (Math.hypot(xs[1] + lOffX[1] - (xs[0] + lOffX[0]), zs[1] + lOffZ[1] - (zs[0] + lOffZ[0])) < 0.05) {
            leftYs[1] = targetLeftY;
          }
          if (Math.hypot(xs[1] + rOffX[1] - (xs[0] + rOffX[0]), zs[1] + rOffZ[1] - (zs[0] + rOffZ[0])) < 0.05) {
            rightYs[1] = targetRightY;
          }
        }
      }
    }

    if (hasEnd) {
      const ej = bind.endJunction!;
      const leg = bind.endLeg!;
      const targetCenterY = evalJunctionSurfaceY(ej, leg.cutX, leg.cutZ);
      const targetLeftY = evalJunctionSurfaceY(ej, leg.leftX, leg.leftZ);
      const targetRightY = evalJunctionSurfaceY(ej, leg.rightX, leg.rightZ);
      endTargetC = targetCenterY;
      endTargetL = targetLeftY;
      endTargetR = targetRightY;
      const useWorldBase = sampleFieldY !== undefined && (isEndVirtual || startTouchesBorder);
      const baseC = useWorldBase ? sampleFieldY(leg.cutX, leg.cutZ, prof.road.roadClass) + yOff : ys[last];
      let baseL = leftYs[last];
      let baseR = rightYs[last];
      if (useWorldBase) {
        const rawL = sampleFieldY(leg.leftX, leg.leftZ, prof.road.roadClass) + yOff;
        const rawR = sampleFieldY(leg.rightX, leg.rightZ, prof.road.roadClass) + yOff;
        if (preserveLockedEndpoints) {
          const halfW = Math.max(1.5, prof.road.widthM * 0.5);
          const maxCross = 0.085;
          const clampedSlope = Math.max(-maxCross, Math.min(maxCross, (rawL - rawR) / Math.max(2.0, halfW * 2)));
          baseL = baseC + clampedSlope * halfW;
          baseR = baseC - clampedSlope * halfW;
        } else {
          baseL = rawL;
          baseR = rawR;
        }
      }
      const dy = targetCenterY - baseC;
      const dLeft = targetLeftY - baseL;
      const dRight = targetRightY - baseR;
      const minL = Math.max(JUNCTION_TRANSITION_MIN_M, 2.0 * prof.road.widthM);
      const slopeL = (1.5 * Math.abs(dy)) / JUNCTION_MAX_SLOPE;
      const rawL = Math.max(minL, Math.min(JUNCTION_TRANSITION_MAX_M, slopeL));
      const L = isEndVirtual || startTouchesBorder ? rawL : Math.min(halfCap, rawL);
      const fadeStart = preserveLockedEndpoints && isEndVirtual && lockStartReal;
      for (let k = last; k >= 0; k--) {
        const d = endV + (totalLen - dists[k]);
        if (d > L) break;
        let w = L > 1e-4 ? smoothstep01(1 - d / L) : 1;
        if (fadeStart) {
          w *= smoothstep01(dists[k] / Math.max(0.5, totalLen));
        }
        const dc = dy * w;
        const dl = dLeft * w;
        const dr = dRight * w;
        ys[k] = ys[k] + dc;
        leftYs[k] = leftYs[k] + dl;
        rightYs[k] = rightYs[k] + dr;
        applied.endC[k] = dc;
        applied.endL[k] = dl;
        applied.endR[k] = dr;
      }
      if (!isEndVirtual) {
        ys[last] = targetCenterY;
        leftYs[last] = targetLeftY;
        rightYs[last] = targetRightY;
        if (count > 2) {
          const prev = last - 1;
          if (
            Math.hypot(
              xs[prev] + lOffX[prev] - (xs[last] + lOffX[last]),
              zs[prev] + lOffZ[prev] - (zs[last] + lOffZ[last])
            ) < 0.05
          ) {
            leftYs[prev] = targetLeftY;
          }
          if (
            Math.hypot(
              xs[prev] + rOffX[prev] - (xs[last] + rOffX[last]),
              zs[prev] + rOffZ[prev] - (zs[last] + rOffZ[last])
            ) < 0.05
          ) {
            rightYs[prev] = targetRightY;
          }
        }
      }
    }

    // Re-pin real locked endpoints after both loops so an overlapping virtual transition
    // from the opposite side can never introduce a vertical step or cross-slope mismatch.
    if (preserveLockedEndpoints) {
      if (lockStartReal) {
        ys[0] = startTargetC;
        leftYs[0] = startTargetL;
        rightYs[0] = startTargetR;
      }
      if (lockEndReal) {
        ys[last] = endTargetC;
        leftYs[last] = endTargetL;
        rightYs[last] = endTargetR;
      }
      if (
        lockStartReal &&
        lockEndReal &&
        count >= 3 &&
        totalLen > 0.25 &&
        totalLen <= JUNCTION_TRANSITION_MAX_M
      ) {
        const chordSlope = Math.abs(endTargetC - startTargetC) / totalLen;
        let maxSegSlope = 0;
        for (let k = 0; k < last; k++) {
          const segLen = Math.max(0.1, dists[k + 1] - dists[k]);
          const segSl = Math.abs(ys[k + 1] - ys[k]) / segLen;
          if (segSl > maxSegSlope) maxSegSlope = segSl;
        }
        // Only straighten when the interior introduces a hump/trough steeper than the chord
        if (maxSegSlope > Math.max(0.14, chordSlope + 0.04)) {
          for (let k = 1; k < last; k++) {
            const u = Math.max(0, Math.min(1, dists[k] / totalLen));
            ys[k] = startTargetC + (endTargetC - startTargetC) * u;
            leftYs[k] = startTargetL + (endTargetL - startTargetL) * u;
            rightYs[k] = startTargetR + (endTargetR - startTargetR) * u;
          }
        }
      }
    }

    recomputeNormals(prof);
  }
}

/**
 * Propagates junction transition distance from preserved short (< 3 m) single-junction
 * connector runs onto the adjacent continuing vehicular road endpoint so the seam between
 * the connector and the continuing OSM way has zero vertical step.
 */
export function bindShortConnectorContinuations(
  profiles: ReadonlyArray<MinimalRoadProfile>,
  bindings: ProfileEndpointBinding[]
): number {
  const n = profiles.length;
  // Snapshot initial single-junction connectors before mutating bindings so paired
  // short connectors between two junctions stay symmetric.
  const snapshots: Array<{
    i: number;
    freeAtStart: boolean;
    fx: number;
    fz: number;
    len: number;
    junc: ComputedJunction;
    leg: JunctionLeg;
  }> = [];
  for (let i = 0; i < n; i++) {
    const c = profiles[i];
    const cb = bindings[i];
    if (!c || !cb || c.isBridge || c.road.tunnel || c.count < 2) continue;
    if (c.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const len = c.dists[c.count - 1];
    if (len >= 3.0) continue;
    const hasS = Boolean(cb.startJunction && cb.startLeg);
    const hasE = Boolean(cb.endJunction && cb.endLeg);
    if (hasS === hasE) continue;
    const freeAtStart = !hasS;
    snapshots.push({
      i,
      freeAtStart,
      fx: freeAtStart ? c.xs[0] : c.xs[c.count - 1],
      fz: freeAtStart ? c.zs[0] : c.zs[c.count - 1],
      len,
      junc: hasS ? cb.startJunction! : cb.endJunction!,
      leg: hasS ? cb.startLeg! : cb.endLeg!,
    });
  }

  let bound = 0;
  for (const snap of snapshots) {
    for (let j = 0; j < n; j++) {
      if (j === snap.i) continue;
      const o = profiles[j];
      const ob = bindings[j];
      if (!o || !ob || o.isBridge || o.road.tunnel || o.count < 2) continue;
      if (o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const oLast = o.count - 1;
      if (!ob.startJunction && Math.hypot(o.xs[0] - snap.fx, o.zs[0] - snap.fz) <= 0.5) {
        ob.startJunction = snap.junc;
        ob.startLeg = snap.leg;
        ob.startVirtualDistM = snap.len;
        bound++;
        break;
      }
      if (!ob.endJunction && Math.hypot(o.xs[oLast] - snap.fx, o.zs[oLast] - snap.fz) <= 0.5) {
        ob.endJunction = snap.junc;
        ob.endLeg = snap.leg;
        ob.endVirtualDistM = snap.len;
        bound++;
        break;
      }
    }
  }
  return bound;
}

/**
 * Ensures the free end of every preserved short (< 3 m) single-junction connector matches
 * its paired virtual-junction continuation endpoint exactly in height and banking.
 * When two short connectors meet between two real junctions, linearly interpolates their
 * shared vertex (center + geometrically matched left/right edges) directly between the two
 * real junction edges so there is zero cross-slope twist or vertical kink.
 */
export function relockShortConnectorSeams(
  profiles: ReadonlyArray<MinimalRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  recomputeNormals: (prof: MinimalRoadProfile) => void,
  skipProfiles?: ReadonlySet<number>
): number {
  let fixed = 0;
  const handled = new Set<string>();

  for (let i = 0; i < profiles.length; i++) {
    if (skipProfiles && skipProfiles.has(i)) continue;
    const c = profiles[i];
    const cb = bindings[i];
    if (!c || !cb || c.isBridge || c.road.tunnel || c.count < 2) continue;
    if (c.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const cLen = c.dists[c.count - 1];
    if (cLen >= 3.0) continue;

    const sReal = Boolean(cb.startJunction && cb.startLeg && (cb.startVirtualDistM ?? 0) === 0);
    const eReal = Boolean(cb.endJunction && cb.endLeg && (cb.endVirtualDistM ?? 0) === 0);
    if (sReal === eReal) continue;

    const freeAtStart = !sReal;
    const cIdx = freeAtStart ? 0 : c.count - 1;
    const cRealIdx = freeAtStart ? c.count - 1 : 0;
    const fx = c.xs[cIdx];
    const fz = c.zs[cIdx];

    for (let j = 0; j < profiles.length; j++) {
      if (j === i) continue;
      if (skipProfiles && skipProfiles.has(j)) continue;
      const o = profiles[j];
      const ob = bindings[j];
      if (!o || !ob || o.isBridge || o.road.tunnel || o.count < 2) continue;
      if (o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const oLast = o.count - 1;
      let oIdx = -1;
      if ((ob.startVirtualDistM ?? 0) > 0 && Math.hypot(o.xs[0] - fx, o.zs[0] - fz) <= 0.5) {
        oIdx = 0;
      } else if ((ob.endVirtualDistM ?? 0) > 0 && Math.hypot(o.xs[oLast] - fx, o.zs[oLast] - fz) <= 0.5) {
        oIdx = oLast;
      }
      if (oIdx < 0) continue;

      const pairKey = i < j ? `${i}:${j}` : `${j}:${i}`;
      if (handled.has(pairKey)) break;
      handled.add(pairKey);

      const oRealIdx = oIdx === 0 ? oLast : 0;
      const oOppReal =
        oIdx === 0
          ? Boolean(ob.endJunction && ob.endLeg && (ob.endVirtualDistM ?? 0) === 0)
          : Boolean(ob.startJunction && ob.startLeg && (ob.startVirtualDistM ?? 0) === 0);
      const oLen = o.dists[oLast];

      // Match left/right edges geometrically so reversed OSM way directions stay un-twisted.
      const oLx = o.xs[oIdx] + o.lOffX[oIdx];
      const oLz = o.zs[oIdx] + o.lOffZ[oIdx];
      const cLx = c.xs[cIdx] + c.lOffX[cIdx];
      const cLz = c.zs[cIdx] + c.lOffZ[cIdx];
      const cRx = c.xs[cIdx] + c.rOffX[cIdx];
      const cRz = c.zs[cIdx] + c.rOffZ[cIdx];
      const sameSide =
        Math.hypot(oLx - cLx, oLz - cLz) <= Math.hypot(oLx - cRx, oLz - cRz);

      if (oOppReal && oLen < 3.0) {
        const total = Math.max(1e-4, cLen + oLen);
        const t = cLen / total;
        const cRealLx = c.xs[cRealIdx] + c.lOffX[cRealIdx];
        const cRealLz = c.zs[cRealIdx] + c.lOffZ[cRealIdx];
        const oRealLx = o.xs[oRealIdx] + o.lOffX[oRealIdx];
        const oRealLz = o.zs[oRealIdx] + o.lOffZ[oRealIdx];
        const oRealRx = o.xs[oRealIdx] + o.rOffX[oRealIdx];
        const oRealRz = o.zs[oRealIdx] + o.rOffZ[oRealIdx];
        const oppSame =
          Math.hypot(cRealLx - oRealLx, cRealLz - oRealLz) <=
          Math.hypot(cRealLx - oRealRx, cRealLz - oRealRz);
        const oMatchL = oppSame ? o.leftYs[oRealIdx] : o.rightYs[oRealIdx];
        const oMatchR = oppSame ? o.rightYs[oRealIdx] : o.leftYs[oRealIdx];

        const midC = c.ys[cRealIdx] + (o.ys[oRealIdx] - c.ys[cRealIdx]) * t;
        const midCL = c.leftYs[cRealIdx] + (oMatchL - c.leftYs[cRealIdx]) * t;
        const midCR = c.rightYs[cRealIdx] + (oMatchR - c.rightYs[cRealIdx]) * t;
        const midOL = sameSide ? midCL : midCR;
        const midOR = sameSide ? midCR : midCL;

        // Also interpolate any interior vertices on c and o smoothly between real end and midpoint
        const interpProf = (
          p: MinimalRoadProfile,
          realIdx: number,
          midIdx: number,
          yM: number,
          lM: number,
          rM: number
        ) => {
          const pLen = Math.max(1e-4, p.dists[p.count - 1]);
          for (let k = 0; k < p.count; k++) {
            if (k === realIdx) continue;
            const dFromReal = realIdx === 0 ? p.dists[k] : pLen - p.dists[k];
            const u = k === midIdx ? 1 : Math.max(0, Math.min(1, dFromReal / pLen));
            p.ys[k] = p.ys[realIdx] + (yM - p.ys[realIdx]) * u;
            p.leftYs[k] = p.leftYs[realIdx] + (lM - p.leftYs[realIdx]) * u;
            p.rightYs[k] = p.rightYs[realIdx] + (rM - p.rightYs[realIdx]) * u;
          }
          recomputeNormals(p);
        };
        interpProf(c, cRealIdx, cIdx, midC, midCL, midCR);
        interpProf(o, oRealIdx, oIdx, midC, midOL, midOR);
        fixed += 2;
        break;
      }

      const targetY = o.ys[oIdx];
      const targetL = sameSide ? o.leftYs[oIdx] : o.rightYs[oIdx];
      const targetR = sameSide ? o.rightYs[oIdx] : o.leftYs[oIdx];
      if (
        Math.abs(c.ys[cIdx] - targetY) > 0.001 ||
        Math.abs(c.leftYs[cIdx] - targetL) > 0.001 ||
        Math.abs(c.rightYs[cIdx] - targetR) > 0.001
      ) {
        c.ys[cIdx] = targetY;
        c.leftYs[cIdx] = targetL;
        c.rightYs[cIdx] = targetR;
        recomputeNormals(c);
        fixed++;
      }
      break;
    }
  }
  return fixed;
}

/**
 * When a neighbor-owned junction polygon reaches or spills over the shared tile border,
 * any non-bridge vehicular road endpoint touching that polygon on our side must match
 * `evalJunctionSurfaceY(j, x, z)` exactly so there is no step across the border seam.
 */
export function snapBorderProfilesToUnownedJunctions(
  profiles: ReadonlyArray<MinimalRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  recomputeNormals: (prof: MinimalRoadProfile) => void,
  skipProfiles?: ReadonlySet<number>
): number {
  if (junctions.length === 0 || profiles.length === 0) return 0;
  const half = tileSizeM * 0.5;
  const fadeDist = 14.0;
  const edgePad = 0.15;

  const borderJunctions: Array<{ j: ComputedJunction; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (j.ownedByTile || j.polyX.length < 3) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let v = 0; v < j.polyX.length; v++) {
      const px = j.polyX[v], pz = j.polyZ[v];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    if (maxX < -half - edgePad || minX > half + edgePad || maxZ < -half - edgePad || minZ > half + edgePad) {
      continue;
    }
    const touchesBorder =
      maxX >= half - 0.5 || minX <= -half + 0.5 || maxZ >= half - 0.5 || minZ <= -half + 0.5;
    if (touchesBorder) {
      borderJunctions.push({ j, minX: minX - edgePad, maxX: maxX + edgePad, minZ: minZ - edgePad, maxZ: maxZ + edgePad });
    }
  }
  if (borderJunctions.length === 0) return 0;

  const pointMatchesJunction = (x: number, z: number, item: (typeof borderJunctions)[number]): boolean => {
    if (x < item.minX || x > item.maxX || z < item.minZ || z > item.maxZ) return false;
    const { polyX, polyZ } = item.j;
    if (pointInPolygonXZ(x, z, polyX, polyZ)) return true;
    const pn = polyX.length;
    for (let e = 0; e < pn; e++) {
      const e1 = (e + 1) % pn;
      const vx = polyX[e1] - polyX[e];
      const vz = polyZ[e1] - polyZ[e];
      const l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((x - polyX[e]) * vx + (z - polyZ[e]) * vz) / l2)) : 0;
      if (Math.hypot(x - (polyX[e] + vx * t), z - (polyZ[e] + vz * t)) <= edgePad) return true;
    }
    return false;
  };

  let snapped = 0;
  for (let i = 0; i < profiles.length; i++) {
    if (skipProfiles && skipProfiles.has(i)) continue;
    const prof = profiles[i];
    if (prof.count < 2 || prof.road.tunnel || prof.road.bridge || prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const { count, xs, zs, ys, leftYs, rightYs, lOffX, lOffZ, rOffX, rOffZ, dists } = prof;
    let firstHit = -1;
    let lastHit = -1;
    let firstJ: ComputedJunction | null = null;
    let lastJ: ComputedJunction | null = null;
    let firstDC = 0, firstDL = 0, firstDR = 0;
    let lastDC = 0, lastDL = 0, lastDR = 0;
    let changed = false;

    for (let k = 0; k < count; k++) {
      const cx = xs[k], cz = zs[k];
      const lx = cx + lOffX[k], lz = cz + lOffZ[k];
      const rx = cx + rOffX[k], rz = cz + rOffZ[k];
      let matched: ComputedJunction | null = null;
      let bestDist = Infinity;
      for (let bi = 0; bi < borderJunctions.length; bi++) {
        const item = borderJunctions[bi];
        if (cx < item.minX - 10 || cx > item.maxX + 10 || cz < item.minZ - 10 || cz > item.maxZ + 10) continue;
        if (
          pointMatchesJunction(cx, cz, item) ||
          pointMatchesJunction(lx, lz, item) ||
          pointMatchesJunction(rx, rz, item)
        ) {
          const d = Math.hypot(cx - item.j.centerX, cz - item.j.centerZ);
          if (d < bestDist) {
            bestDist = d;
            matched = item.j;
          }
        }
      }
      if (!matched) continue;
      const targetC = evalJunctionSurfaceY(matched, cx, cz);
      const targetL = evalJunctionSurfaceY(matched, lx, lz);
      const targetR = evalJunctionSurfaceY(matched, rx, rz);
      const dc = targetC - ys[k];
      const dl = targetL - leftYs[k];
      const dr = targetR - rightYs[k];
      if (Math.abs(dc) < 1e-4 && Math.abs(dl) < 1e-4 && Math.abs(dr) < 1e-4) continue;
      ys[k] = targetC;
      leftYs[k] = targetL;
      rightYs[k] = targetR;
      if (firstHit === -1) {
        firstHit = k;
        firstJ = matched;
        firstDC = dc;
        firstDL = dl;
        firstDR = dr;
      }
      lastHit = k;
      lastJ = matched;
      lastDC = dc;
      lastDL = dl;
      lastDR = dr;
      changed = true;
      snapped++;
    }

    const edgeSpillsBorder = (k: number): boolean => {
      const lx = xs[k] + lOffX[k], lz = zs[k] + lOffZ[k];
      const rx = xs[k] + rOffX[k], rz = zs[k] + rOffZ[k];
      return Math.abs(lx) > half + 0.01 || Math.abs(lz) > half + 0.01 || Math.abs(rx) > half + 0.01 || Math.abs(rz) > half + 0.01;
    };

    if (changed) {
      if (firstHit > 0) {
        let fadeFrom = firstHit;
        let fDC = firstDC, fDL = firstDL, fDR = firstDR;
        if (firstJ && edgeSpillsBorder(firstHit)) {
          const adj = firstHit - 1;
          const tC = evalJunctionSurfaceY(firstJ, xs[adj], zs[adj]);
          const tL = evalJunctionSurfaceY(firstJ, xs[adj] + lOffX[adj], zs[adj] + lOffZ[adj]);
          const tR = evalJunctionSurfaceY(firstJ, xs[adj] + rOffX[adj], zs[adj] + rOffZ[adj]);
          fDC = tC - ys[adj];
          fDL = tL - leftYs[adj];
          fDR = tR - rightYs[adj];
          ys[adj] = tC;
          leftYs[adj] = tL;
          rightYs[adj] = tR;
          fadeFrom = adj;
        }
        const dHit = dists[fadeFrom];
        for (let k = fadeFrom - 1; k >= 0; k--) {
          const d = dHit - dists[k];
          if (d > fadeDist) break;
          const w = smoothstep01(1 - d / fadeDist);
          ys[k] += fDC * w;
          leftYs[k] += fDL * w;
          rightYs[k] += fDR * w;
        }
      }
      if (lastHit >= 0 && lastHit < count - 1) {
        let fadeFrom = lastHit;
        let lDC = lastDC, lDL = lastDL, lDR = lastDR;
        if (lastJ && edgeSpillsBorder(lastHit)) {
          const adj = lastHit + 1;
          const tC = evalJunctionSurfaceY(lastJ, xs[adj], zs[adj]);
          const tL = evalJunctionSurfaceY(lastJ, xs[adj] + lOffX[adj], zs[adj] + lOffZ[adj]);
          const tR = evalJunctionSurfaceY(lastJ, xs[adj] + rOffX[adj], zs[adj] + rOffZ[adj]);
          lDC = tC - ys[adj];
          lDL = tL - leftYs[adj];
          lDR = tR - rightYs[adj];
          ys[adj] = tC;
          leftYs[adj] = tL;
          rightYs[adj] = tR;
          fadeFrom = adj;
        }
        const dHit = dists[fadeFrom];
        for (let k = fadeFrom + 1; k < count; k++) {
          const d = dists[k] - dHit;
          if (d > fadeDist) break;
          const w = smoothstep01(1 - d / fadeDist);
          ys[k] += lDC * w;
          leftYs[k] += lDL * w;
          rightYs[k] += lDR * w;
        }
      }
      recomputeNormals(prof);
    }
  }
  return snapped;
}

/**
 * Generates wireframe debug geometry data for the "Ver cruces" developer toggle.
 */
export function buildJunctionDebugData(junctions: ReadonlyArray<ComputedJunction>): JunctionDebugData {
  let polySegs = 0;
  let markerSegs = 0;
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (!j.ownedByTile) continue;
    polySegs += j.polyX.length;
    markerSegs += j.legs.length * 2; // small X crosshair per cut point
  }

  const polygonLines = new Float32Array(polySegs * 6);
  const cutPointMarkers = new Float32Array(markerSegs * 6);
  let pi = 0;
  let mi = 0;
  const lift = 0.35;

  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (!j.ownedByTile) continue;
    const n = j.polyX.length;
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      const ax = j.polyX[k];
      const az = j.polyZ[k];
      const bx = j.polyX[k1];
      const bz = j.polyZ[k1];
      polygonLines[pi++] = ax;
      polygonLines[pi++] = evalJunctionSurfaceY(j, ax, az) + lift;
      polygonLines[pi++] = az;
      polygonLines[pi++] = bx;
      polygonLines[pi++] = evalJunctionSurfaceY(j, bx, bz) + lift;
      polygonLines[pi++] = bz;
    }
    for (let l = 0; l < j.legs.length; l++) {
      const leg = j.legs[l];
      const r = 0.8;
      const y = evalJunctionSurfaceY(j, leg.cutX, leg.cutZ) + lift + 0.08;
      cutPointMarkers[mi++] = leg.cutX - r;
      cutPointMarkers[mi++] = y;
      cutPointMarkers[mi++] = leg.cutZ - r;
      cutPointMarkers[mi++] = leg.cutX + r;
      cutPointMarkers[mi++] = y;
      cutPointMarkers[mi++] = leg.cutZ + r;

      cutPointMarkers[mi++] = leg.cutX - r;
      cutPointMarkers[mi++] = y;
      cutPointMarkers[mi++] = leg.cutZ + r;
      cutPointMarkers[mi++] = leg.cutX + r;
      cutPointMarkers[mi++] = y;
      cutPointMarkers[mi++] = leg.cutZ - r;
    }
  }

  return { polygonLines, cutPointMarkers };
}

export interface TerrainGradingState {
  /** 0 = untouched, 1 = pedestrian, 2 = vehicular/junction shoulder, 3 = vehicular/junction core */
  bestTier: Uint8Array;
  /** Signed distance (m) from the winning surface's asphalt edge (smaller wins within the same tier). */
  bestDist: Float32Array;
}

export const GRADING_MAX_SLOPE = 1 / 1.5; // 1:1.5 max cut-and-fill embankment slope (~0.6667)
export const GRADING_CORE_PAD_M = 0.5;
const GRADING_MAX_SHOULDER_M = 20.0;

/**
 * Computes deterministic two-way (cut AND fill) terrain height grading under every junction polygon:
 * - Inside core (polygon + sidewalkWidth (if any leg class 1..3) + 0.5 m): EXACTLY `surfaceY - sinkM`.
 * - Outside core (shoulder): smoothstep transition back to `baseHeightsY` with slope <= 1:1.5 (both cut & fill).
 * - Precedence: nearest surface wins (in-core always beats shoulder; smaller signed distance wins inside tier).
 * - Tile borders (cx===0, cx===srcN-1, rz===0, rz===srcN-1) remain strictly untouched for zero seams.
 */
export function gradeTerrainUnderJunctions(
  baseHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  junctions: ReadonlyArray<ComputedJunction>,
  state?: TerrainGradingState,
  sidewalkWidthM = 2.0
): void {
  if (junctions.length === 0) return;
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const baseBlendM = JUNCTION_TERRAIN_BLEND_M;
  const sinkM = JUNCTION_TERRAIN_SINK_M;
  const maxIdx = srcN - 2;
  if (maxIdx < 1) return;

  const bestTier = state?.bestTier ?? new Uint8Array(baseHeightsY.length);
  const bestDist = state?.bestDist ?? new Float32Array(baseHeightsY.length).fill(Infinity);

  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    let hasSidewalkLeg = false;
    for (let li = 0; li < j.legs.length; li++) {
      const cls = j.legs[li].roadClass;
      if (cls >= 1 && cls <= 3) {
        hasSidewalkLeg = true;
        break;
      }
    }
    const corePad = (hasSidewalkLeg ? sidewalkWidthM : 0) + GRADING_CORE_PAD_M;
    const searchPad = corePad + GRADING_MAX_SHOULDER_M;

    const minX = j.minX - searchPad;
    const maxX = j.maxX + searchPad;
    const minZ = j.minZ - searchPad;
    const maxZ = j.maxZ + searchPad;

    const c0 = Math.max(1, Math.min(maxIdx, Math.floor((minX + halfTile) * invSpacing)));
    const c1 = Math.max(1, Math.min(maxIdx, Math.ceil((maxX + halfTile) * invSpacing)));
    const r0 = Math.max(1, Math.min(maxIdx, Math.floor((minZ + halfTile) * invSpacing)));
    const r1 = Math.max(1, Math.min(maxIdx, Math.ceil((maxZ + halfTile) * invSpacing)));

    for (let rz = r0; rz <= r1; rz++) {
      const gz = -halfTile + rz * spacingM;
      const rowOff = rz * srcN;
      for (let cx = c0; cx <= c1; cx++) {
        const gx = -halfTile + cx * spacingM;
        const sd = pointToPolygonSignedDistXZ(gx, gz, j.polyX, j.polyZ);
        const targetY = evalJunctionSurfaceY(j, gx, gz) - sinkM;
        const idx = rowOff + cx;
        if (sd <= corePad) {
          const tier = 3;
          if (tier > bestTier[idx] || (tier === bestTier[idx] && sd < bestDist[idx])) {
            bestTier[idx] = tier;
            bestDist[idx] = sd;
            gradedHeightsY[idx] = targetY;
          }
        } else {
          const excess = sd - corePad;
          if (excess >= GRADING_MAX_SHOULDER_M) continue;
          const origY = baseHeightsY[idx];
          const dh = origY - targetY;
          // smoothstep max derivative = 1.5 -> effBlend >= 2.25 * |dh| guarantees slope <= 1:1.5
          const effBlend = Math.min(GRADING_MAX_SHOULDER_M, Math.max(baseBlendM, Math.abs(dh) * 2.25));
          if (excess >= effBlend) continue;
          const tier = 2;
          if (tier > bestTier[idx] || (tier === bestTier[idx] && sd < bestDist[idx])) {
            const w = smoothstep01(excess / effBlend);
            let finalY = targetY + dh * w;
            const maxDelta = excess * GRADING_MAX_SLOPE;
            if (dh > 0) {
              if (finalY > targetY + maxDelta) finalY = targetY + maxDelta;
            } else if (dh < 0) {
              if (finalY < targetY - maxDelta) finalY = targetY - maxDelta;
            }
            bestTier[idx] = tier;
            bestDist[idx] = sd;
            gradedHeightsY[idx] = finalY;
          }
        }
      }
    }
  }
}

/**
 * Checks whether point (lx, lz) lies strictly inside any junction polygon (with optional padding).
 */
export function isPointInAnyJunctionPolygon(
  lx: number,
  lz: number,
  junctions: ReadonlyArray<ComputedJunction>,
  padM = 0
): boolean {
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (lx < j.minX - padM || lx > j.maxX + padM || lz < j.minZ - padM || lz > j.maxZ + padM) continue;
    if (padM <= 0) {
      if (pointInPolygonXZ(lx, lz, j.polyX, j.polyZ)) return true;
    } else if (pointToPolygonSignedDistXZ(lx, lz, j.polyX, j.polyZ) <= padM) {
      return true;
    }
  }
  return false;
}
