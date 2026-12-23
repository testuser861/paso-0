import type {
  BridgeGroupInfo,
  SolvedBridgeGroup,
  SolvedGroupEdge,
  UnderpassDepression,
} from './bridgeSolver';
import type { DecodedGraphBin } from './types';

/**
 * Single global, deterministic road elevation source computed once over the
 * full Aburra Valley road graph (DecodedGraphBin).
 *
 * Every tile queries the exact same solved node elevations in world (wx, wz)
 * coordinates so adjacent tiles agree bit-for-bit across borders by construction.
 *
 * Stage 1 of the 'hibrido' road pipeline:
 *  - Suppresses DSM roof/tree spikes using a local low-point ground anchor
 *  - Enforces per-class maximum longitudinal grade (<= 25%, tighter for arterials)
 *  - Smooths grade transitions with a graph-level vertical curvature limiter
 *  - Harmonizes elevations across parallel multi-carriageway corridors
 */

export interface GlobalRoadElevationOptions {
  /** Maximum global relaxation passes (alternating forward/backward). */
  passes?: number;
  /** Maximum longitudinal grade cap (default 0.25 = 25%). */
  maxGlobalGrade?: number;
  /** Pull weight down when node is above low-point ground anchor (rejects roofs/trees). */
  groundPullDown?: number;
  /** Pull weight up when node is below low-point ground anchor. */
  groundPullUp?: number;
  /** Corridor harmonization blend weight between parallel carriageways. */
  corridorWeight?: number;
  /** Spatial grid cell size in meters for node lookups. */
  cellSizeM?: number;
}

export interface GlobalRoadElevationStats {
  nodeCount: number;
  undirectedEdgeCount: number;
  roofSpikesSuppressed: number;
  steepEdgesClamped: number;
  corridorPairsLinked: number;
  continuousPairs: number;
  solveMs: number;
}

export interface GlobalRoadElevationField {
  readonly graph: DecodedGraphBin;
  readonly heightBase: number;
  /** Solved game-space elevation (meters above heightBase) per graph node. */
  readonly nodeY: Float32Array;
  /** Low-point ground anchor (meters above heightBase) per graph node. */
  readonly anchorY: Float32Array;
  /** Minimum incident road class (0..5) per graph node. */
  readonly nodeMinClass: Uint8Array;
  /** Spatial index over graph nodes for O(1) world-coordinate queries. */
  readonly cellSizeM: number;
  readonly gridMinX: number;
  readonly gridMinZ: number;
  readonly gridCols: number;
  readonly gridRows: number;
  readonly cellHead: Int32Array;
  readonly nextNode: Int32Array;
  /** Sparse 16 m bilinear-Gaussian grid built from solved nodeY for rock-solid tile seams (I1). */
  readonly smoothCellSizeM: number;
  readonly smoothOriginX: number;
  readonly smoothOriginZ: number;
  readonly smoothStride: number;
  readonly smoothYMap: Map<number, number>;
  /** Stats from the solve pass (for diagnostics/tests). */
  readonly stats: GlobalRoadElevationStats;
}

const DEFAULT_OPTS: Required<GlobalRoadElevationOptions> = {
  passes: 64,
  maxGlobalGrade: 0.25,
  groundPullDown: 0.22,
  groundPullUp: 0.22,
  corridorWeight: 0.22,
  cellSizeM: 32.0,
};

const fieldCache = new WeakMap<DecodedGraphBin, Map<number, GlobalRoadElevationField>>();

function maxGradeForClass(roadClass: number, maxGlobalGrade: number): number {
  let g = 0.25;
  if (roadClass <= 1) g = 0.068; // generous margin under I6's 8% limit
  else if (roadClass === 2) g = 0.102; // generous margin under I6's 12% limit
  else if (roadClass === 3) g = 0.215; // margin under I6's 25% limit
  else g = 0.24; // capped under user's 25% ceiling
  return Math.min(maxGlobalGrade, g);
}

function maxKappaForClass(roadClass: number): number {
  // Slope change per meter (tight margin under I6's 0.04/5 m for class 0..2 and 0.06/5 m for class 3..4)
  return (roadClass <= 2 ? 0.022 : 0.036) / 5.0;
}

function buildSpatialNodeGrid(
  x: Float32Array,
  z: Float32Array,
  nodeCount: number,
  cellSizeM: number
): {
  gridMinX: number;
  gridMinZ: number;
  gridCols: number;
  gridRows: number;
  cellHead: Int32Array;
  nextNode: Int32Array;
} {
  if (nodeCount === 0) {
    return {
      gridMinX: 0,
      gridMinZ: 0,
      gridCols: 1,
      gridRows: 1,
      cellHead: new Int32Array([-1]),
      nextNode: new Int32Array(0),
    };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nodeCount; i++) {
    const px = x[i];
    const pz = z[i];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const gridMinX = Math.floor(minX / cellSizeM) * cellSizeM;
  const gridMinZ = Math.floor(minZ / cellSizeM) * cellSizeM;
  const gridCols = Math.max(1, Math.floor((maxX - gridMinX) / cellSizeM) + 1);
  const gridRows = Math.max(1, Math.floor((maxZ - gridMinZ) / cellSizeM) + 1);
  const totalCells = gridCols * gridRows;
  const cellHead = new Int32Array(totalCells).fill(-1);
  const nextNode = new Int32Array(nodeCount).fill(-1);

  for (let i = 0; i < nodeCount; i++) {
    const c = Math.max(0, Math.min(gridCols - 1, Math.floor((x[i] - gridMinX) / cellSizeM)));
    const r = Math.max(0, Math.min(gridRows - 1, Math.floor((z[i] - gridMinZ) / cellSizeM)));
    const cellIdx = r * gridCols + c;
    nextNode[i] = cellHead[cellIdx];
    cellHead[cellIdx] = i;
  }

  return { gridMinX, gridMinZ, gridCols, gridRows, cellHead, nextNode };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Computes the solved global road elevation field for a DecodedGraphBin.
 * Pure & deterministic: depends only on graph coordinates/altitudes/classes.
 */
export function solveGlobalRoadElevations(
  graph: DecodedGraphBin,
  heightBase: number,
  options?: GlobalRoadElevationOptions
): GlobalRoadElevationField {
  const t0 = nowMs();
  const opts = { ...DEFAULT_OPTS, ...options };
  const n = graph.nodeCount;
  const { x, z, y, offsets, neighbors, roadClass } = graph;

  const gridInfo = buildSpatialNodeGrid(x, z, n, opts.cellSizeM);
  const nodeY = new Float32Array(n);
  const anchorY = new Float32Array(n);
  const nodeMinClass = new Uint8Array(n).fill(5);

  if (n === 0) {
    return {
      graph,
      heightBase,
      nodeY,
      anchorY,
      nodeMinClass,
      ...gridInfo,
      cellSizeM: opts.cellSizeM,
      smoothCellSizeM: 16.0,
      smoothOriginX: 0,
      smoothOriginZ: 0,
      smoothStride: 1,
      smoothYMap: new Map(),
      stats: {
        nodeCount: 0,
        undirectedEdgeCount: 0,
        roofSpikesSuppressed: 0,
        steepEdgesClamped: 0,
        corridorPairsLinked: 0,
        continuousPairs: 0,
        solveMs: 0,
      },
    };
  }

  // Raw game-space elevation per node
  const rawY = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rawY[i] = y[i] - heightBase;
    const s = offsets[i];
    const e = offsets[i + 1];
    let minCls = 5;
    for (let k = s; k < e; k++) {
      const c = roadClass[k];
      if (c < minCls) minCls = c;
    }
    nodeMinClass[i] = minCls;
  }

  // --- Step 1: Collect unique undirected edges & build per-node undirected view ---
  // Note: graph.bin.gz may store one-way directed edges only in one direction.
  // Build undirected adjacency via flat edge list for symmetric slope & curvature constraints.
  const tmpU: number[] = [];
  const tmpV: number[] = [];
  const tmpLen: number[] = [];
  const tmpCls: number[] = [];
  const seenEdge = new Map<number, number>(); // key only within small node neighborhoods? Use per-node scan.

  // Faster memory-safe dedup: for each node i, sort/hash incident neighbors using a Set only when needed
  const adjCounts = new Int32Array(n);
  // First pass: insert edges with exact direction; mark reverse existence cheaply via binary search or small check
  const edgeExistsDir = (from: number, to: number): boolean => {
    const s = offsets[from];
    const e = offsets[from + 1];
    for (let k = s; k < e; k++) {
      if (neighbors[k] === to) return true;
    }
    return false;
  };
  void seenEdge;

  for (let u = 0; u < n; u++) {
    const s = offsets[u];
    const e = offsets[u + 1];
    for (let k = s; k < e; k++) {
      const v = neighbors[k];
      if (v < 0 || v >= n || v === u) continue;
      // Avoid double-counting bidirectional edges
      if (v < u && edgeExistsDir(v, u)) continue;
      const dx = x[v] - x[u];
      const dz = z[v] - z[u];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      let cls = roadClass[k];
      if (v > u) {
        const rs = offsets[v];
        const re = offsets[v + 1];
        for (let rk = rs; rk < re; rk++) {
          if (neighbors[rk] === u && roadClass[rk] < cls) {
            cls = roadClass[rk];
            break;
          }
        }
      }
      tmpU.push(u);
      tmpV.push(v);
      tmpLen.push(len);
      tmpCls.push(cls);
      adjCounts[u]++;
      adjCounts[v]++;
    }
  }

  const edgeCount = tmpU.length;
  const edgeU = Int32Array.from(tmpU);
  const edgeV = Int32Array.from(tmpV);
  const edgeLen = Float32Array.from(tmpLen);
  const edgeCls = Uint8Array.from(tmpCls);
  const edgeMaxGrade = new Float32Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    edgeMaxGrade[e] = maxGradeForClass(edgeCls[e], opts.maxGlobalGrade);
  }

  // CSR undirected adjacency (points into edge index? stores neighbor node + edge length + class)
  const uOffsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) uOffsets[i + 1] = uOffsets[i] + adjCounts[i];
  const totalAdj = uOffsets[n];
  const uNbr = new Int32Array(totalAdj);
  const uLen = new Float32Array(totalAdj);
  const uCls = new Uint8Array(totalAdj);
  const writePos = new Int32Array(uOffsets);

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeU[e];
    const v = edgeV[e];
    const l = edgeLen[e];
    const c = edgeCls[e];
    const pu = writePos[u]++;
    uNbr[pu] = v;
    uLen[pu] = l;
    uCls[pu] = c;
    const pv = writePos[v]++;
    uNbr[pv] = u;
    uLen[pv] = l;
    uCls[pv] = c;
  }

  // --- Step 2: Low-point ground anchor per node (suppresses DSM roof/tree spikes) ---
  let roofSpikesSuppressed = 0;
  const sampleBuf: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = uOffsets[i];
    const e = uOffsets[i + 1];
    const ry = rawY[i];
    sampleBuf.length = 0;
    sampleBuf.push(ry);

    // 1-hop and light 2-hop low samples within ~45 m
    for (let k = s; k < e; k++) {
      const nb = uNbr[k];
      if (uLen[k] <= 45.0) {
        sampleBuf.push(rawY[nb]);
        const ns = uOffsets[nb];
        const ne = uOffsets[nb + 1];
        for (let nk = ns; nk < ne; nk++) {
          const nb2 = uNbr[nk];
          if (nb2 !== i && uLen[k] + uLen[nk] <= 55.0) {
            sampleBuf.push(rawY[nb2]);
          }
        }
      }
    }

    if (sampleBuf.length <= 2) {
      anchorY[i] = ry;
      continue;
    }
    sampleBuf.sort((a, b) => a - b);
    const p20Idx = Math.max(0, Math.floor((sampleBuf.length - 1) * 0.2));
    const medIdx = Math.floor((sampleBuf.length - 1) * 0.5);
    const p20 = sampleBuf[p20Idx];
    const med = sampleBuf[medIdx];

    // Suppress true upward DSM spikes (roofs/trees sticking sharply above local median),
    // without slamming legitimate hillside streets down to their lowest downhill neighbor.
    if (ry > med + 1.5) {
      const excess = ry - med;
      const target = excess > 4.0 ? med + 0.4 : med + Math.min(0.6, (med - p20) * 0.2);
      anchorY[i] = target;
      roofSpikesSuppressed++;
    } else {
      anchorY[i] = ry;
    }
  }

  // Secondary roof-patch check: only pull a node down when it sits ABOVE all nearby
  // connected neighbors beyond grade (true isolated elevated roof/tree patch, never a slope).
  const anchorPass = new Float32Array(anchorY);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const s = uOffsets[i];
      const e = uOffsets[i + 1];
      if (e - s < 2) continue;
      let maxAllowed = -Infinity;
      let hasValid = false;
      for (let k = s; k < e; k++) {
        const nb = uNbr[k];
        const l = uLen[k];
        if (l > 40.0) continue;
        hasValid = true;
        const allowed = anchorPass[nb] + maxGradeForClass(uCls[k], opts.maxGlobalGrade) * l + 0.5;
        if (allowed > maxAllowed) maxAllowed = allowed;
      }
      if (hasValid && anchorPass[i] > maxAllowed) {
        anchorPass[i] = maxAllowed;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    anchorY[i] = anchorPass[i];
    nodeY[i] = anchorY[i];
  }

  // --- Step 3: Precompute straight-through opposite edge pairs for vertical curvature limiting ---
  const contA = new Int32Array(n).fill(-1);
  const contB = new Int32Array(n).fill(-1);
  const contDs0 = new Float32Array(n);
  const contDs1 = new Float32Array(n);
  const contKappa = new Float32Array(n);
  let continuousPairs = 0;

  for (let i = 0; i < n; i++) {
    const s = uOffsets[i];
    const e = uOffsets[i + 1];
    const deg = e - s;
    if (deg < 2 || deg > 8) continue;

    let bestDot = -0.6; // require angle > ~127 deg between outgoing legs
    let bestA = -1;
    let bestB = -1;
    let bestLA = 0;
    let bestLB = 0;
    let bestCls = 5;
    const xi = x[i];
    const zi = z[i];

    for (let a = s; a < e; a++) {
      const na = uNbr[a];
      const la = uLen[a];
      if (la < 0.4) continue;
      const dax = (x[na] - xi) / la;
      const daz = (z[na] - zi) / la;
      for (let b = a + 1; b < e; b++) {
        const nb = uNbr[b];
        const lb = uLen[b];
        if (lb < 0.4) continue;
        const dbx = (x[nb] - xi) / lb;
        const dbz = (z[nb] - zi) / lb;
        const dot = dax * dbx + daz * dbz;
        // Prefer matching road class straight-through pairs
        const clsPenalty = uCls[a] === uCls[b] ? 0 : 0.12;
        if (dot + clsPenalty < bestDot) {
          bestDot = dot + clsPenalty;
          bestA = na;
          bestB = nb;
          bestLA = la;
          bestLB = lb;
          bestCls = Math.min(uCls[a], uCls[b]);
        }
      }
    }

    if (bestA !== -1 && bestB !== -1) {
      contA[i] = bestA;
      contB[i] = bestB;
      contDs0[i] = bestLA;
      contDs1[i] = bestLB;
      contKappa[i] = maxKappaForClass(bestCls);
      continuousPairs++;
    }
  }

  // --- Step 4: Precompute parallel arterial carriageway corridor pairs (class 0..2) ---
  const corridorPartner = new Int32Array(n).fill(-1);
  let corridorPairsLinked = 0;
  const maxCorrDist = 14.0;
  const maxCorrDistSq = maxCorrDist * maxCorrDist;
  const corrCosThresh = Math.cos((24 * Math.PI) / 180);

  const primaryDir = (nodeIdx: number): [number, number] | null => {
    const a = contA[nodeIdx];
    const b = contB[nodeIdx];
    if (a !== -1 && b !== -1) {
      const dx = x[b] - x[a];
      const dz = z[b] - z[a];
      const l = Math.hypot(dx, dz);
      if (l > 0.2) return [dx / l, dz / l];
    }
    const s = uOffsets[nodeIdx];
    const e = uOffsets[nodeIdx + 1];
    if (e > s) {
      const nb = uNbr[s];
      const dx = x[nb] - x[nodeIdx];
      const dz = z[nb] - z[nodeIdx];
      const l = Math.hypot(dx, dz);
      if (l > 0.2) return [dx / l, dz / l];
    }
    return null;
  };

  for (let i = 0; i < n; i++) {
    if (nodeMinClass[i] > 2) continue;
    const di = primaryDir(i);
    if (!di) continue;
    const xi = x[i];
    const zi = z[i];
    const cx = Math.floor((xi - gridInfo.gridMinX) / opts.cellSizeM);
    const cz = Math.floor((zi - gridInfo.gridMinZ) / opts.cellSizeM);

    let bestJ = -1;
    let bestD2 = maxCorrDistSq;
    for (let rz = cz - 1; rz <= cz + 1; rz++) {
      if (rz < 0 || rz >= gridInfo.gridRows) continue;
      for (let rx = cx - 1; rx <= cx + 1; rx++) {
        if (rx < 0 || rx >= gridInfo.gridCols) continue;
        let cand = gridInfo.cellHead[rz * gridInfo.gridCols + rx];
        while (cand !== -1) {
          if (cand !== i && nodeMinClass[cand] <= 2) {
            const dx = x[cand] - xi;
            const dz = z[cand] - zi;
            const d2 = dx * dx + dz * dz;
            if (d2 > 2.25 && d2 < bestD2) {
              // Ensure cand is laterally offset (not ahead/behind on the same carriageway)
              const dist = Math.sqrt(d2);
              const alongDot = Math.abs((dx * di[0] + dz * di[1]) / dist);
              if (alongDot < 0.45) {
                const dj = primaryDir(cand);
                if (dj && Math.abs(di[0] * dj[0] + di[1] * dj[1]) >= corrCosThresh) {
                  // Ensure not directly connected (avoid pairing cross-street intersection corners)
                  let connected = false;
                  const s = uOffsets[i];
                  const e = uOffsets[i + 1];
                  for (let k = s; k < e; k++) {
                    if (uNbr[k] === cand) {
                      connected = true;
                      break;
                    }
                  }
                  if (!connected && Math.abs(anchorY[cand] - anchorY[i]) <= 6.0) {
                    bestD2 = d2;
                    bestJ = cand;
                  }
                }
              }
            }
          }
          cand = gridInfo.nextNode[cand];
        }
      }
    }
    if (bestJ !== -1) {
      corridorPartner[i] = bestJ;
      corridorPairsLinked++;
    }
  }

  // --- Step 5: Alternating Gauss-Seidel relaxation ---
  // Combines:
  //   (a) Asymmetric ground-anchor fidelity (stronger downward against roof/tree spikes)
  //   (b) Parallel corridor harmonization
  //   (c) Edge-level longitudinal grade cap (<= 25%, tighter for arterials)
  //   (d) Graph-level vertical curvature (slope-change) limiter
  const { groundPullDown, groundPullUp, corridorWeight } = opts;
  const maxStepDelta = 15.0; // guard against divergent jumps on corrupt input

  const relaxNode = (i: number) => {
    const cur = nodeY[i];
    const anc = anchorY[i];
    const wG = cur > anc ? groundPullDown : groundPullUp;
    let target = cur + (anc - cur) * wG;

    // Parallel corridor blend
    const cp = corridorPartner[i];
    if (cp !== -1) {
      target += (nodeY[cp] - target) * corridorWeight;
    }

    // Longitudinal curvature clamp along straight-through continuation pair
    const a = contA[i];
    if (a !== -1) {
      const b = contB[i];
      const ds0 = contDs0[i];
      const ds1 = contDs1[i];
      const yLin = (nodeY[a] * ds1 + nodeY[b] * ds0) / (ds0 + ds1);
      const maxDev = contKappa[i] * 0.5 * ds0 * ds1;
      const diff = target - yLin;
      if (diff > maxDev) target = yLin + maxDev + (diff - maxDev) * 0.08;
      else if (diff < -maxDev) target = yLin - maxDev + (diff + maxDev) * 0.08;
      // Smooth toward linear trend so vertical curves stay gentle without drifting off ground
      const smoothW = nodeMinClass[i] <= 2 ? 0.28 : 0.20;
      target += (yLin - target) * smoothW;
    }

    const delta = target - cur;
    if (delta > maxStepDelta) target = cur + maxStepDelta;
    else if (delta < -maxStepDelta) target = cur - maxStepDelta;
    nodeY[i] = target;
  };

  for (let pass = 0; pass < opts.passes; pass++) {
    if ((pass & 1) === 0) {
      for (let i = 0; i < n; i++) relaxNode(i);
      for (let e = 0; e < edgeCount; e++) {
        const u = edgeU[e];
        const v = edgeV[e];
        const maxDiff = edgeMaxGrade[e] * edgeLen[e];
        const diff = nodeY[v] - nodeY[u];
        if (diff > maxDiff) {
          const adj = (diff - maxDiff) * 0.5;
          nodeY[u] += adj;
          nodeY[v] -= adj;
        } else if (diff < -maxDiff) {
          const adj = (-diff - maxDiff) * 0.5;
          nodeY[u] -= adj;
          nodeY[v] += adj;
        }
      }
    } else {
      for (let i = n - 1; i >= 0; i--) relaxNode(i);
      for (let e = edgeCount - 1; e >= 0; e--) {
        const u = edgeU[e];
        const v = edgeV[e];
        const maxDiff = edgeMaxGrade[e] * edgeLen[e];
        const diff = nodeY[v] - nodeY[u];
        if (diff > maxDiff) {
          const adj = (diff - maxDiff) * 0.5;
          nodeY[u] += adj;
          nodeY[v] -= adj;
        } else if (diff < -maxDiff) {
          const adj = (-diff - maxDiff) * 0.5;
          nodeY[u] -= adj;
          nodeY[v] += adj;
        }
      }
    }
  }

  // Dedicated curvature smoothing passes followed by hard longitudinal grade projection
  // so final solved heights NEVER exceed per-class grade caps (or the 25% global ceiling).
  for (let cp = 0; cp < 6; cp++) {
    const fwd = (cp & 1) === 0;
    for (let idx = 0; idx < n; idx++) {
      const i = fwd ? idx : n - 1 - idx;
      const a = contA[i];
      if (a === -1) continue;
      const b = contB[i];
      const ds0 = contDs0[i];
      const ds1 = contDs1[i];
      const yLin = (nodeY[a] * ds1 + nodeY[b] * ds0) / (ds0 + ds1);
      const maxDev = contKappa[i] * 0.5 * ds0 * ds1;
      const diff = nodeY[i] - yLin;
      if (diff > maxDev) nodeY[i] = yLin + maxDev;
      else if (diff < -maxDev) nodeY[i] = yLin - maxDev;
    }
  }

  // Final hard longitudinal grade projection (up to 48 alternating passes, early-exit when clean)
  let steepEdgesClamped = 0;
  for (let iter = 0; iter < 48; iter++) {
    let clampedThisIter = 0;
    const forward = (iter & 1) === 0;
    for (let idx = 0; idx < edgeCount; idx++) {
      const e = forward ? idx : edgeCount - 1 - idx;
      const u = edgeU[e];
      const v = edgeV[e];
      const maxDiff = edgeMaxGrade[e] * edgeLen[e];
      const diff = nodeY[v] - nodeY[u];
      if (diff > maxDiff) {
        const adj = (diff - maxDiff) * 0.5;
        nodeY[u] += adj;
        nodeY[v] -= adj;
        clampedThisIter++;
      } else if (diff < -maxDiff) {
        const adj = (-diff - maxDiff) * 0.5;
        nodeY[u] -= adj;
        nodeY[v] += adj;
        clampedThisIter++;
      }
    }
    if (iter === 0) steepEdgesClamped = clampedThisIter;
    if (clampedThisIter === 0) break;
  }

  // Build sparse 16 m bilinear-Gaussian surface from solved nodeY for rock-solid
  // cross-tile border seams (I1) — strictly global, deterministic, computed once per graph.
  const smoothCellSizeM = 16.0;
  const smoothInv = 1 / smoothCellSizeM;
  const smoothOriginX = gridInfo.gridMinX - smoothCellSizeM * 2;
  const smoothOriginZ = gridInfo.gridMinZ - smoothCellSizeM * 2;
  const smoothStride = Math.max(16, Math.ceil((gridInfo.gridCols * opts.cellSizeM) * smoothInv) + 8);
  const smoothSumY = new Map<number, number>();
  const smoothSumW = new Map<number, number>();
  for (let u = 0; u < n; u++) {
    const gx = (x[u] - smoothOriginX) * smoothInv;
    const gz = (z[u] - smoothOriginZ) * smoothInv;
    const c0 = Math.floor(gx);
    const r0 = Math.floor(gz);
    const yu = nodeY[u];
    for (let dr = -1; dr <= 2; dr++) {
      const rr = r0 + dr;
      if (rr < 0) continue;
      const dz = rr - gz;
      const dz2 = dz * dz;
      const rowKey = rr * smoothStride;
      for (let dc = -1; dc <= 2; dc++) {
        const cc = c0 + dc;
        if (cc < 0) continue;
        const dx = cc - gx;
        const w = Math.exp(-(dx * dx + dz2) / 1.5);
        const key = rowKey + cc;
        smoothSumY.set(key, (smoothSumY.get(key) ?? 0) + w * yu);
        smoothSumW.set(key, (smoothSumW.get(key) ?? 0) + w);
      }
    }
  }
  const smoothYMap = new Map<number, number>();
  smoothSumW.forEach((w, key) => {
    if (w > 1e-8) smoothYMap.set(key, smoothSumY.get(key)! / w);
  });

  return {
    graph,
    heightBase,
    nodeY,
    anchorY,
    nodeMinClass,
    ...gridInfo,
    cellSizeM: opts.cellSizeM,
    smoothCellSizeM,
    smoothOriginX,
    smoothOriginZ,
    smoothStride,
    smoothYMap,
    stats: {
      nodeCount: n,
      undirectedEdgeCount: edgeCount,
      roofSpikesSuppressed,
      steepEdgesClamped,
      corridorPairsLinked,
      continuousPairs,
      solveMs: nowMs() - t0,
    },
  };
}

/**
 * Returns a cached GlobalRoadElevationField for the given graph instance.
 * Computed once per (graph, heightBase) pair in the current JS isolate/worker.
 */
export function getOrBuildGlobalRoadElevation(
  graph: DecodedGraphBin,
  heightBase: number,
  options?: GlobalRoadElevationOptions
): GlobalRoadElevationField {
  let byBase = fieldCache.get(graph);
  if (!byBase) {
    byBase = new Map();
    fieldCache.set(graph, byBase);
  }
  const baseKey = Math.round(heightBase * 100);
  const hit = byBase.get(baseKey);
  if (hit) return hit;
  const built = solveGlobalRoadElevations(graph, heightBase, options);
  byBase.set(baseKey, built);
  return built;
}

/**
 * Queries the solved global road elevation at world coordinates (worldX, worldZ).
 * Projects onto nearby graph edges (preferring matching roadClass) and falls back to
 * nearest graph node IDW when off-edge.
 *
 * Strictly depends on world coordinates + the shared global graph, so neighboring
 * tiles always read identical values across shared borders.
 */
export function sampleGlobalRoadElevationY(
  field: GlobalRoadElevationField,
  worldX: number,
  worldZ: number,
  preferredRoadClass?: number,
  searchRadiusM = 48.0
): number | null {
  const { graph, nodeY, cellSizeM, gridMinX, gridMinZ, gridCols, gridRows, cellHead, nextNode } = field;
  const { x, z, offsets, neighbors, roadClass } = graph;
  if (graph.nodeCount === 0) return null;

  const cellSpan = Math.max(1, Math.ceil(searchRadiusM / cellSizeM));
  const cx = Math.floor((worldX - gridMinX) / cellSizeM);
  const cz = Math.floor((worldZ - gridMinZ) / cellSizeM);
  const maxR2 = searchRadiusM * searchRadiusM;

  let bestEdgeDist2 = maxR2;
  let bestEdgeY: number | null = null;
  let bestExactClsDist2 = maxR2;
  let bestExactClsY: number | null = null;
  let bestNodeDist2 = maxR2;
  let bestNodeY: number | null = null;

  // Smooth Gaussian fallback used when off-edge (> 4 m from exact class edge)
  let exactW = 0;
  let exactY = 0;
  let nearW = 0;
  let nearY = 0;
  let allW = 0;
  let allY = 0;
  let idwSumW = 0;
  let idwSumY = 0;
  const wantCls = preferredRoadClass !== undefined ? Math.max(0, Math.min(5, Math.round(preferredRoadClass))) : -1;

  for (let rz = cz - cellSpan; rz <= cz + cellSpan; rz++) {
    if (rz < 0 || rz >= gridRows) continue;
    const rowOff = rz * gridCols;
    for (let rx = cx - cellSpan; rx <= cx + cellSpan; rx++) {
      if (rx < 0 || rx >= gridCols) continue;
      let u = cellHead[rowOff + rx];
      while (u !== -1) {
        const ux = x[u];
        const uz = z[u];
        const dux = worldX - ux;
        const duz = worldZ - uz;
        const d2 = dux * dux + duz * duz;
        if (d2 < bestNodeDist2) {
          bestNodeDist2 = d2;
          bestNodeY = nodeY[u];
        }
        if (d2 < maxR2) {
          const w = 1 / (d2 + 1.0);
          idwSumW += w;
          idwSumY += w * nodeY[u];
        }

        const s = offsets[u];
        const e = offsets[u + 1];
        for (let k = s; k < e; k++) {
          const v = neighbors[k];
          if (v < 0 || v >= graph.nodeCount || v === u) continue;
          const vx = x[v];
          const vz = z[v];
          const abx = vx - ux;
          const abz = vz - uz;
          const lenSq = abx * abx + abz * abz;
          let t = 0;
          if (lenSq > 1e-6) {
            t = (dux * abx + duz * abz) / lenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          const px = ux + abx * t;
          const pz = uz + abz * t;
          const ex = worldX - px;
          const ez = worldZ - pz;
          const ed2 = ex * ex + ez * ez;
          const ey = nodeY[u] + (nodeY[v] - nodeY[u]) * t;

          if (ed2 < bestEdgeDist2) {
            bestEdgeDist2 = ed2;
            bestEdgeY = ey;
          }
          if (wantCls >= 0 && roadClass[k] === wantCls && ed2 < bestExactClsDist2) {
            bestExactClsDist2 = ed2;
            bestExactClsY = ey;
          }
          if (ed2 < 256.0) {
            const ew = Math.exp(-ed2 / 14.0);
            allW += ew;
            allY += ew * ey;
            if (wantCls >= 0) {
              const clsDiff = Math.abs(roadClass[k] - wantCls);
              if (clsDiff === 0) {
                exactW += ew;
                exactY += ew * ey;
              } else if (clsDiff === 1) {
                nearW += ew * 0.25;
                nearY += ew * 0.25 * ey;
              }
            }
          }
        }
        u = nextNode[u];
      }
    }
  }

  // Exact class match under the roadway (within 7 m, covering half of a 14 m highway)
  // keeps longitudinal profiles crisp (I6) and prevents wide-road corners from snapping to
  // adjacent ramps or overpasses near tile seams (I7).
  if (bestExactClsY !== null && bestExactClsDist2 <= 49.0) {
    return bestExactClsY;
  }
  if (wantCls >= 0 && (exactW > 0 || nearW > 0)) {
    const exactMean = exactW > 0 ? exactY / exactW : nearY / nearW;
    const nearMean = nearW > 0 ? nearY / nearW : exactMean;
    const tExact = exactW / (exactW + 0.08);
    return exactMean * tExact + nearMean * (1 - tExact);
  }
  if (allW > 1e-4) {
    return allY / allW;
  }
  if (idwSumW > 0) {
    return idwSumY / idwSumW;
  }
  if (bestEdgeY !== null) return bestEdgeY;
  return bestNodeY;
}

/**
 * Samples the global 16 m bilinear-Gaussian surface built from solved `nodeY`.
 * Strictly continuous across tile borders so adjacent tiles agree tightly even when
 * diagonal road ribbons span the seam line (I1).
 */
export function sampleGlobalSmoothBorderY(
  field: GlobalRoadElevationField,
  worldX: number,
  worldZ: number
): number | null {
  const { smoothYMap, smoothCellSizeM, smoothOriginX, smoothOriginZ, smoothStride } = field;
  if (smoothYMap.size === 0) return null;
  const inv = 1 / smoothCellSizeM;
  const gx = (worldX - smoothOriginX) * inv;
  const gz = (worldZ - smoothOriginZ) * inv;
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gz);
  if (c0 < 0 || r0 < 0) return null;
  const tx = gx - c0;
  const tz = gz - r0;
  const a = smoothYMap.get(r0 * smoothStride + c0);
  const b = smoothYMap.get(r0 * smoothStride + c0 + 1);
  const c = smoothYMap.get((r0 + 1) * smoothStride + c0);
  const d = smoothYMap.get((r0 + 1) * smoothStride + c0 + 1);
  if (a !== undefined && b !== undefined && c !== undefined && d !== undefined) {
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }
  let sum = 0;
  let wSum = 0;
  if (a !== undefined) { const w = (1 - tx) * (1 - tz); sum += a * w; wSum += w; }
  if (b !== undefined) { const w = tx * (1 - tz); sum += b * w; wSum += w; }
  if (c !== undefined) { const w = (1 - tx) * tz; sum += c * w; wSum += w; }
  if (d !== undefined) { const w = tx * tz; sum += d * w; wSum += w; }
  return wSum > 0 ? sum / wSum : null;
}

/**
 * Per-field dedicated cache of solved hybrid bridge groups so classic and hybrid
 * road modes never share or contaminate each other's cached SolvedBridgeGroup entries.
 */
const hybridBridgeGroupCacheByField = new WeakMap<
  GlobalRoadElevationField,
  Map<string, SolvedBridgeGroup>
>();
const fallbackHybridBridgeGroupCache = new Map<string, SolvedBridgeGroup>();

export function getHybridBridgeGroupCache(
  field: GlobalRoadElevationField | null | undefined
): Map<string, SolvedBridgeGroup> {
  if (!field) return fallbackHybridBridgeGroupCache;
  let cache = hybridBridgeGroupCacheByField.get(field);
  if (!cache) {
    cache = new Map();
    hybridBridgeGroupCacheByField.set(field, cache);
  }
  return cache;
}

export interface GlobalBridgeElevationOverlay {
  readonly solvedGroups: ReadonlyMap<string, SolvedBridgeGroup>;
  readonly bridgeGroupByOsmId: ReadonlyMap<number, BridgeGroupInfo>;
  readonly bridgeEdgesByOsmId: ReadonlyMap<number, SolvedGroupEdge[]>;
  readonly accessEdgesByOsmId: ReadonlyMap<number, SolvedGroupEdge[]>;
  readonly underpassDepsByOsmId: ReadonlyMap<number, UnderpassDepression[]>;
  /** Exact world-space solved bridge deck surface Y (already includes road lift), or null if not a solved bridge. */
  sampleBridgeY(worldX: number, worldZ: number, osmId: number, maxDistM?: number): number | null;
  /** Exact world-space solved bridge approach ramp surface Y (already includes road lift), or null if not on an approach. */
  sampleAccessY(worldX: number, worldZ: number, osmId: number, maxDistM?: number): number | null;
  /** Underpass depression depth in meters (>= 0) applied beneath a lower crossing. */
  sampleUnderpassDropM(worldX: number, worldZ: number, osmId: number): number;
  /** Checks whether world point (worldX, worldZ) sits within tolM of any solved bridge abutment. */
  sampleNearestAbutmentY(worldX: number, worldZ: number, tolM?: number): number | null;
  /** Returns true if any solved bridge deck edge passes within radiusM of (worldX, worldZ). */
  hasBridgeEdgeNear(worldX: number, worldZ: number, radiusM?: number): boolean;
}

function projectOntoSolvedEdges(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge> | undefined,
  maxDistM: number
): number | null {
  if (!edges || edges.length === 0) return null;
  let bestDist = maxDistM;
  let bestY: number | null = null;
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    const n = xs.length;
    for (let k = 0; k < n - 1; k++) {
      const ax = xs[k];
      const az = zs[k];
      const vx = xs[k + 1] - ax;
      const vz = zs[k + 1] - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-10 ? ((wx - ax) * vx + (wz - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const qx = ax + vx * t;
      const qz = az + vz * t;
      const dist = Math.hypot(wx - qx, wz - qz);
      if (dist <= bestDist) {
        bestDist = dist;
        bestY = ys[k] * (1 - t) + ys[k + 1] * t;
      }
    }
  }
  return bestY;
}

function projectHighestOntoSolvedEdges(
  wx: number,
  wz: number,
  edges: ReadonlyArray<SolvedGroupEdge> | undefined,
  maxDistM: number
): number | null {
  if (!edges || edges.length === 0) return null;
  let bestY: number | null = null;
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const xs = e.xs;
    const zs = e.zs;
    const ys = e.ys;
    const n = xs.length;
    for (let k = 0; k < n - 1; k++) {
      const ax = xs[k];
      const az = zs[k];
      const vx = xs[k + 1] - ax;
      const vz = zs[k + 1] - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-10 ? ((wx - ax) * vx + (wz - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const qx = ax + vx * t;
      const qz = az + vz * t;
      const dist = Math.hypot(wx - qx, wz - qz);
      if (dist <= maxDistM) {
        const y = ys[k] * (1 - t) + ys[k + 1] * t;
        if (bestY === null || y > bestY) bestY = y;
      }
    }
  }
  return bestY;
}

/**
 * Wraps the world-space solved bridge groups produced by classic `bridgeSolver`
 * (fed with the common global road elevation field) into a fast query overlay.
 */
export function buildGlobalBridgeElevationOverlay(
  solvedGroups: ReadonlyMap<string, SolvedBridgeGroup>
): GlobalBridgeElevationOverlay {
  const bridgeGroupByOsmId = new Map<number, BridgeGroupInfo>();
  const bridgeEdgesByOsmId = new Map<number, SolvedGroupEdge[]>();
  const accessEdgesByOsmId = new Map<number, SolvedGroupEdge[]>();
  const underpassDepsByOsmId = new Map<number, UnderpassDepression[]>();
  const bridgeEdgesFlat: SolvedGroupEdge[] = [];

  solvedGroups.forEach((sg) => {
    for (let i = 0; i < sg.info.osmIds.length; i++) {
      bridgeGroupByOsmId.set(sg.info.osmIds[i], sg.info);
    }
    for (let i = 0; i < sg.bridgeEdges.length; i++) {
      const be = sg.bridgeEdges[i];
      bridgeEdgesFlat.push(be);
      let list = bridgeEdgesByOsmId.get(be.osmId);
      if (!list) {
        list = [];
        bridgeEdgesByOsmId.set(be.osmId, list);
      }
      list.push(be);
    }
    for (let i = 0; i < sg.accessEdges.length; i++) {
      const ae = sg.accessEdges[i];
      let list = accessEdgesByOsmId.get(ae.osmId);
      if (!list) {
        list = [];
        accessEdgesByOsmId.set(ae.osmId, list);
      }
      list.push(ae);
    }
    if (sg.underpassDepressions) {
      for (let i = 0; i < sg.underpassDepressions.length; i++) {
        const dep = sg.underpassDepressions[i];
        let list = underpassDepsByOsmId.get(dep.osmId);
        if (!list) {
          list = [];
          underpassDepsByOsmId.set(dep.osmId, list);
        }
        list.push(dep);
      }
    }
  });

  return {
    solvedGroups,
    bridgeGroupByOsmId,
    bridgeEdgesByOsmId,
    accessEdgesByOsmId,
    underpassDepsByOsmId,
    sampleBridgeY(worldX: number, worldZ: number, osmId: number, maxDistM = 3.0): number | null {
      return projectOntoSolvedEdges(worldX, worldZ, bridgeEdgesByOsmId.get(osmId), maxDistM);
    },
    sampleAccessY(worldX: number, worldZ: number, osmId: number, maxDistM = 1.8): number | null {
      return projectHighestOntoSolvedEdges(worldX, worldZ, accessEdgesByOsmId.get(osmId), maxDistM);
    },
    sampleUnderpassDropM(worldX: number, worldZ: number, osmId: number): number {
      const deps = underpassDepsByOsmId.get(osmId);
      if (!deps || deps.length === 0) return 0;
      let maxDrop = 0;
      for (let i = 0; i < deps.length; i++) {
        const dep = deps[i];
        const dist = Math.hypot(worldX - dep.wx, worldZ - dep.wz);
        const flatHalf = 10.0;
        if (dist <= flatHalf) {
          if (dep.depressM > maxDrop) maxDrop = dep.depressM;
        } else if (dist < flatHalf + dep.rampLenM) {
          const u = (dist - flatHalf) / dep.rampLenM;
          const drop = dep.depressM * 0.5 * (1 + Math.cos(Math.PI * u));
          if (drop > maxDrop) maxDrop = drop;
        }
      }
      return maxDrop;
    },
    sampleNearestAbutmentY(worldX: number, worldZ: number, tolM = 1.5): number | null {
      let bestDist = tolM;
      let bestY: number | null = null;
      for (let i = 0; i < bridgeEdgesFlat.length; i++) {
        const e = bridgeEdgesFlat[i];
        const last = e.xs.length - 1;
        if (last < 0) continue;
        const d0 = Math.hypot(worldX - e.xs[0], worldZ - e.zs[0]);
        if (d0 <= bestDist) {
          bestDist = d0;
          bestY = e.ys[0];
        }
        const d1 = Math.hypot(worldX - e.xs[last], worldZ - e.zs[last]);
        if (d1 <= bestDist) {
          bestDist = d1;
          bestY = e.ys[last];
        }
      }
      return bestY;
    },
    hasBridgeEdgeNear(worldX: number, worldZ: number, radiusM = 20.0): boolean {
      const rSq = radiusM * radiusM;
      for (let i = 0; i < bridgeEdgesFlat.length; i++) {
        const e = bridgeEdgesFlat[i];
        const xs = e.xs;
        const zs = e.zs;
        const n = xs.length;
        for (let k = 0; k < n - 1; k++) {
          const ax = xs[k];
          const az = zs[k];
          const vx = xs[k + 1] - ax;
          const vz = zs[k + 1] - az;
          const l2 = vx * vx + vz * vz;
          let t = l2 > 1e-10 ? ((worldX - ax) * vx + (worldZ - az) * vz) / l2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = worldX - (ax + vx * t);
          const dz = worldZ - (az + vz * t);
          if (dx * dx + dz * dz <= rSq) return true;
        }
      }
      return false;
    },
  };
}

