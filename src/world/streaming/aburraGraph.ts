import type { DecodedGraphBin } from './types';

/**
 * Reusable typed-array scratchpad for binary-heap A* over graph.bin.
 * Uses monotonically increasing uint32 stamps to avoid clearing arrays or allocating per query.
 */
export interface GraphAStarScratch {
  nodeCapacity: number;
  stamp: number;
  seenStamp: Uint32Array;
  closedStamp: Uint32Array;
  gScore: Float32Array;
  parent: Int32Array;
  heapNodes: Int32Array;
  heapF: Float32Array;
  heapPos: Int32Array;
}

export function createGraphAStarScratch(nodeCount: number): GraphAStarScratch {
  const cap = Math.max(16, nodeCount);
  return {
    nodeCapacity: cap,
    stamp: 0,
    seenStamp: new Uint32Array(cap),
    closedStamp: new Uint32Array(cap),
    gScore: new Float32Array(cap),
    parent: new Int32Array(cap),
    heapNodes: new Int32Array(cap),
    heapF: new Float32Array(cap),
    heapPos: new Int32Array(cap),
  };
}

function ensureScratchCapacity(scratch: GraphAStarScratch, nodeCount: number): void {
  if (scratch.nodeCapacity >= nodeCount) return;
  const nextCap = Math.max(nodeCount, Math.ceil(scratch.nodeCapacity * 1.5));
  scratch.nodeCapacity = nextCap;
  scratch.seenStamp = new Uint32Array(nextCap);
  scratch.closedStamp = new Uint32Array(nextCap);
  scratch.gScore = new Float32Array(nextCap);
  scratch.parent = new Int32Array(nextCap);
  scratch.heapNodes = new Int32Array(nextCap);
  scratch.heapF = new Float32Array(nextCap);
  scratch.heapPos = new Int32Array(nextCap);
  scratch.stamp = 0;
}

// Road-class speed weights aligned with src/game/gps.ts (faster classes slightly preferred).
const ROAD_CLASS_COST_FACTOR = new Float32Array([
  0.82, // 0 trunk / motorway
  0.90, // 1 primary / secondary
  0.98, // 2 tertiary
  1.08, // 3 residential / unclassified
  1.22, // 4 service
  1.55, // 5 pedestrian / footway
]);

// Mild weighted-A* heuristic scale (exact for tertiary..pedestrian, within ~1% on trunk-heavy routes)
// to keep cross-valley queries well under the 50 ms budget without allocating a reverse CSR graph.
const WEIGHTED_H_SCALE = 0.98;

export interface GraphPathOptions {
  /** When true, favors higher-class roads for realistic vehicle routing; false = pure distance. */
  useRoadClassWeights?: boolean;
  /** Optional node limit safeguard (0 or undefined = unlimited). */
  maxExpansions?: number;
}

function heapPush(
  heapNodes: Int32Array,
  heapF: Float32Array,
  heapPos: Int32Array,
  size: number,
  node: number,
  f: number
): number {
  let i = size;
  while (i > 0) {
    const p = (i - 1) >> 1;
    const pf = heapF[p];
    if (f >= pf) break;
    const pn = heapNodes[p];
    heapNodes[i] = pn;
    heapF[i] = pf;
    heapPos[pn] = i;
    i = p;
  }
  heapNodes[i] = node;
  heapF[i] = f;
  heapPos[node] = i;
  return size + 1;
}

function heapDecreaseKey(
  heapNodes: Int32Array,
  heapF: Float32Array,
  heapPos: Int32Array,
  node: number,
  newF: number
): void {
  let i = heapPos[node];
  if (i < 0 || newF >= heapF[i]) return;
  while (i > 0) {
    const p = (i - 1) >> 1;
    const pf = heapF[p];
    if (newF >= pf) break;
    const pn = heapNodes[p];
    heapNodes[i] = pn;
    heapF[i] = pf;
    heapPos[pn] = i;
    i = p;
  }
  heapNodes[i] = node;
  heapF[i] = newF;
  heapPos[node] = i;
}

function heapSiftDown(
  heapNodes: Int32Array,
  heapF: Float32Array,
  heapPos: Int32Array,
  heapSize: number
): void {
  const lastNode = heapNodes[heapSize];
  const lastF = heapF[heapSize];
  let i = 0;
  const half = heapSize >> 1;
  while (i < half) {
    let c = (i << 1) + 1;
    let cf = heapF[c];
    const r = c + 1;
    if (r < heapSize && heapF[r] < cf) {
      c = r;
      cf = heapF[r];
    }
    if (cf >= lastF) break;
    const cn = heapNodes[c];
    heapNodes[i] = cn;
    heapF[i] = cf;
    heapPos[cn] = i;
    i = c;
  }
  heapNodes[i] = lastNode;
  heapF[i] = lastF;
  heapPos[lastNode] = i;
}

/**
 * Finds the closest graph node index to world (x, z) using typed arrays only.
 * Returns -1 when the graph is empty or no node is within maxDistM.
 */
export function findNearestGraphNode(
  graph: DecodedGraphBin,
  x: number,
  z: number,
  maxDistM = Infinity
): number {
  const n = graph.nodeCount;
  if (n === 0) return -1;
  const gx = graph.x;
  const gz = graph.z;
  let bestIdx = -1;
  let bestDistSq = Number.isFinite(maxDistM) ? maxDistM * maxDistM : Infinity;

  for (let i = 0; i < n; i++) {
    const dx = gx[i] - x;
    const dz = gz[i] - z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export interface GraphRoadSnapResult {
  x: number;
  z: number;
  roadName: string;
  roadClass: number;
  distM: number;
}

/**
 * Projects world (x, z) onto the nearest road segment in graph.bin.
 * Strongly prefers drivable roads (roadClass <= 4) and optionally restricts
 * snapped points to those accepted by `isAllowedXZ` (e.g. baked playable tiles).
 */
export function snapToNearestGraphRoad(
  graph: DecodedGraphBin,
  x: number,
  z: number,
  maxDistM = 600,
  isAllowedXZ?: (px: number, pz: number) => boolean
): GraphRoadSnapResult | null {
  const n = graph.nodeCount;
  if (n === 0) return null;
  const gx = graph.x;
  const gz = graph.z;
  const offsets = graph.offsets;
  const neighbors = graph.neighbors;
  const roadClass = graph.roadClass;
  const nameIdx = graph.nameIdx;
  const names = graph.names;

  const tryPass = (allowPedestrian: boolean, radiusM: number): GraphRoadSnapResult | null => {
    const radSq = radiusM * radiusM;
    let bestDistSq = radSq;
    let bestX = x;
    let bestZ = z;
    let bestClass = 255;
    let bestName = '';
    let found = false;

    for (let u = 0; u < n; u++) {
      const ux = gx[u];
      const uz = gz[u];
      const duX = ux - x;
      const duZ = uz - z;
      // Quick node bbox cull with generous edge length slack
      const slack = radiusM + 260;
      if (duX > slack || duX < -slack || duZ > slack || duZ < -slack) continue;

      const start = offsets[u];
      const end = offsets[u + 1];
      for (let e = start; e < end; e++) {
        const cls = roadClass[e];
        if (!allowPedestrian && cls >= 5) continue;
        const v = neighbors[e];
        const vx = gx[v];
        const vz = gz[v];
        const dx = vx - ux;
        const dz = vz - uz;
        const lenSq = dx * dx + dz * dz;
        let px = ux;
        let pz = uz;
        if (lenSq > 0.01) {
          let t = ((x - ux) * dx + (z - uz) * dz) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          px = ux + dx * t;
          pz = uz + dz * t;
        }
        const ex = px - x;
        const ez = pz - z;
        const dSq = ex * ex + ez * ez;
        if (dSq >= bestDistSq) continue;
        if (isAllowedXZ && !isAllowedXZ(px, pz)) continue;

        bestDistSq = dSq;
        bestX = px;
        bestZ = pz;
        bestClass = cls;
        const ni = nameIdx[e];
        bestName = ni >= 0 && ni < names.length ? names[ni] : '';
        found = true;
      }
    }

    if (!found) return null;
    return {
      x: bestX,
      z: bestZ,
      roadName: bestName,
      roadClass: bestClass,
      distM: Math.sqrt(bestDistSq),
    };
  };

  return (
    tryPass(false, Math.min(220, maxDistM)) ??
    tryPass(false, maxDistM) ??
    tryPass(true, maxDistM)
  );
}

/**
 * Finds the closest graph node indices for two world points in a single scan over graph.bin.
 */
export function findNearestGraphNodePair(
  graph: DecodedGraphBin,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  maxDistM = Infinity
): [number, number] {
  const n = graph.nodeCount;
  if (n === 0) return [-1, -1];
  const gx = graph.x;
  const gz = graph.z;
  const initSq = Number.isFinite(maxDistM) ? maxDistM * maxDistM : Infinity;
  let best1 = -1;
  let bestDistSq1 = initSq;
  let best2 = -1;
  let bestDistSq2 = initSq;

  for (let i = 0; i < n; i++) {
    const xi = gx[i];
    const zi = gz[i];
    const dx1 = xi - x1;
    const dz1 = zi - z1;
    const dSq1 = dx1 * dx1 + dz1 * dz1;
    if (dSq1 < bestDistSq1) {
      bestDistSq1 = dSq1;
      best1 = i;
    }
    const dx2 = xi - x2;
    const dz2 = zi - z2;
    const dSq2 = dx2 * dx2 + dz2 * dz2;
    if (dSq2 < bestDistSq2) {
      bestDistSq2 = dSq2;
      best2 = i;
    }
  }
  return [best1, best2];
}

/**
 * Binary-heap A* directly over graph.bin typed arrays (no Map of strings).
 * Returns the ordered array of node indices [startNode, ..., goalNode], or null if unreachable.
 */
export function findShortestGraphPath(
  graph: DecodedGraphBin,
  startNode: number,
  goalNode: number,
  scratch?: GraphAStarScratch,
  options?: GraphPathOptions
): number[] | null {
  const n = graph.nodeCount;
  if (startNode < 0 || startNode >= n || goalNode < 0 || goalNode >= n) {
    return null;
  }
  if (startNode === goalNode) {
    return [startNode];
  }

  const ws = scratch ?? createGraphAStarScratch(n);
  ensureScratchCapacity(ws, n);

  // Advance generation stamp; handle uint32 wraparound cleanly.
  ws.stamp = (ws.stamp + 1) >>> 0;
  if (ws.stamp === 0) {
    ws.seenStamp.fill(0);
    ws.closedStamp.fill(0);
    ws.stamp = 1;
  }
  const stamp = ws.stamp;

  const { seenStamp, closedStamp, gScore, parent, heapNodes, heapF, heapPos } = ws;
  const gx = graph.x;
  const gz = graph.z;
  const offsets = graph.offsets;
  const neighbors = graph.neighbors;
  const roadClass = graph.roadClass;

  const useWeights = options?.useRoadClassWeights ?? true;
  const hScale = useWeights ? WEIGHTED_H_SCALE : 1.0;
  const maxExpansions = options?.maxExpansions ?? 0;

  const goalX = gx[goalNode];
  const goalZ = gz[goalNode];

  seenStamp[startNode] = stamp;
  gScore[startNode] = 0;
  parent[startNode] = -1;
  heapPos[startNode] = -1;

  const dx0 = goalX - gx[startNode];
  const dz0 = goalZ - gz[startNode];
  const h0 = Math.sqrt(dx0 * dx0 + dz0 * dz0) * hScale;
  let heapSize = heapPush(heapNodes, heapF, heapPos, 0, startNode, h0);
  let expansions = 0;

  while (heapSize > 0) {
    const u = heapNodes[0];
    heapPos[u] = -1;
    heapSize--;
    if (heapSize > 0) {
      heapSiftDown(heapNodes, heapF, heapPos, heapSize);
    }

    if (u === goalNode) {
      const path: number[] = [];
      let cur = u;
      while (cur !== -1) {
        path.push(cur);
        cur = parent[cur];
      }
      path.reverse();
      return path;
    }

    if (closedStamp[u] === stamp) continue;
    closedStamp[u] = stamp;
    expansions++;
    if (maxExpansions > 0 && expansions > maxExpansions) {
      return null;
    }

    const ux = gx[u];
    const uz = gz[u];
    const ug = gScore[u];
    const edgeStart = offsets[u];
    const edgeEnd = offsets[u + 1];

    for (let e = edgeStart; e < edgeEnd; e++) {
      const v = neighbors[e];
      if (closedStamp[v] === stamp) continue;

      const vx = gx[v];
      const vz = gz[v];
      const sdx = vx - ux;
      const sdz = vz - uz;
      const stepDist = Math.sqrt(sdx * sdx + sdz * sdz);
      const rc = roadClass[e];
      const factor = useWeights
        ? ROAD_CLASS_COST_FACTOR[rc < 5 ? rc : 5]
        : 1.0;
      const tentativeG = ug + stepDist * factor;

      if (seenStamp[v] !== stamp) {
        seenStamp[v] = stamp;
        gScore[v] = tentativeG;
        parent[v] = u;
        heapPos[v] = -1;
        const hdx = goalX - vx;
        const hdz = goalZ - vz;
        const h = Math.sqrt(hdx * hdx + hdz * hdz) * hScale;
        heapSize = heapPush(heapNodes, heapF, heapPos, heapSize, v, tentativeG + h);
      } else if (tentativeG < gScore[v]) {
        const oldG = gScore[v];
        gScore[v] = tentativeG;
        parent[v] = u;
        const pos = heapPos[v];
        if (pos >= 0) {
          heapDecreaseKey(heapNodes, heapF, heapPos, v, heapF[pos] + (tentativeG - oldG));
        } else {
          const hdx = goalX - vx;
          const hdz = goalZ - vz;
          const h = Math.sqrt(hdx * hdx + hdz * hdz) * hScale;
          heapSize = heapPush(heapNodes, heapF, heapPos, heapSize, v, tentativeG + h);
        }
      }
    }
  }

  return null;
}

/**
 * Computes total world-space length in meters of a node-index path.
 */
export function computeGraphPathLengthM(graph: DecodedGraphBin, path: ReadonlyArray<number>): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    total += Math.hypot(graph.x[b] - graph.x[a], graph.z[b] - graph.z[a]);
  }
  return total;
}
