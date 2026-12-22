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

const MIN_COST_FACTOR = 0.82;

export interface GraphPathOptions {
  /** When true, favors higher-class roads for realistic vehicle routing; false = pure distance. */
  useRoadClassWeights?: boolean;
  /** Optional node limit safeguard (0 or undefined = unlimited). */
  maxExpansions?: number;
}

function heapSwap(
  heapNodes: Int32Array,
  heapF: Float32Array,
  heapPos: Int32Array,
  i: number,
  j: number
): void {
  const ni = heapNodes[i];
  const nj = heapNodes[j];
  const fi = heapF[i];
  heapNodes[i] = nj;
  heapNodes[j] = ni;
  heapF[i] = heapF[j];
  heapF[j] = fi;
  heapPos[nj] = i;
  heapPos[ni] = j;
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
  heapNodes[i] = node;
  heapF[i] = f;
  heapPos[node] = i;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapF[i] >= heapF[p]) break;
    heapSwap(heapNodes, heapF, heapPos, i, p);
    i = p;
  }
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
  heapF[i] = newF;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapF[i] >= heapF[p]) break;
    heapSwap(heapNodes, heapF, heapPos, i, p);
    i = p;
  }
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
  const hScale = useWeights ? MIN_COST_FACTOR : 1.0;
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
    // Inline binary heap pop (zero per-iteration object allocation)
    const u = heapNodes[0];
    heapPos[u] = -1;
    heapSize--;
    if (heapSize > 0) {
      const lastNode = heapNodes[heapSize];
      const lastF = heapF[heapSize];
      heapNodes[0] = lastNode;
      heapF[0] = lastF;
      heapPos[lastNode] = 0;
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        if (l >= heapSize) break;
        const r = l + 1;
        let smallest = l;
        let smallestF = heapF[l];
        if (r < heapSize && heapF[r] < smallestF) {
          smallest = r;
          smallestF = heapF[r];
        }
        if (smallestF >= lastF) break;
        const sn = heapNodes[smallest];
        heapNodes[i] = sn;
        heapF[i] = smallestF;
        heapPos[sn] = i;
        heapNodes[smallest] = lastNode;
        heapF[smallest] = lastF;
        heapPos[lastNode] = smallest;
        i = smallest;
      }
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
        gScore[v] = tentativeG;
        parent[v] = u;
        const hdx = goalX - vx;
        const hdz = goalZ - vz;
        const h = Math.sqrt(hdx * hdx + hdz * hdz) * hScale;
        if (heapPos[v] >= 0) {
          heapDecreaseKey(heapNodes, heapF, heapPos, v, tentativeG + h);
        } else {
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
