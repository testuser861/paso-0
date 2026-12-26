import type { ConformedRoadProfile } from '../aburraGeometry';
import type { CorridorAnalysisResult } from '../roadCorridors';
import type {
  ComputedJunction,
  JunctionLeg,
  ProfileEndpointBinding,
  SplitRoadSegment,
  TileJunctionNetwork,
} from '../roadJunctions';
import {
  evalJunctionSurfaceY,
  JUNCTION_TRANSITION_MAX_M,
  MAX_VEHICULAR_ROAD_CLASS,
  pointToPolygonSignedDistXZ,
} from '../roadJunctions';
import type { DecodedGraphBin, RenderRoad } from '../types';

/**
 * Experimental road topology module:
 * false border/continuation junctions, acute bifurcations, degree-2 transitions/seams,
 * pending leg continuations, and cross-border junction overlap trimming.
 *
 * Moved verbatim from experimentalRoads.ts, aburraGeometry.ts, and roadJunctions.ts.
 * Active ONLY under the experimental flag.
 */

export const EXPERIMENTAL_ACUTE_BIFURCATION_MAX_DEG = 35.0;
export const EXPERIMENTAL_ACUTE_COS_MIN = Math.cos((EXPERIMENTAL_ACUTE_BIFURCATION_MAX_DEG * Math.PI) / 180);
export const EXPERIMENTAL_TRAPPED_SEGMENT_MAX_LEN_M = 20.0;
export const EXPERIMENTAL_BORDER_TOL_M = 1.8;
export const EXPERIMENTAL_STRAIGHT_DOT_THRESHOLD = -0.88; // ~<=28° deflection = continuing road

export interface ExperimentalPreprocessResult {
  roads: RenderRoad[];
  /** Number of bridge RenderRoads whose baked elevated `yDm` heights were ignored. */
  strippedBridgeYCount: number;
  /** Number of short trapped segments (< 20 m) absorbed inside acute bifurcation zones. */
  absorbedSegmentCount: number;
  /** Detected acute bifurcation metadata (tile-local XZ) for junction & overlap cleanup. */
  bifurcations: AcuteBifurcationInfo[];
}

export interface AcuteBifurcationInfo {
  /** Fork apex in tile-local XZ. */
  apexX: number;
  apexZ: number;
  /** Approximate separation nose where the two branch inner edges stop touching. */
  noseX: number;
  noseZ: number;
  /** Distance from apex to separation nose (m). */
  noseDistM: number;
  /** Opening angle between the two branches (degrees). */
  angleDeg: number;
  /** OSM IDs of the two bifurcating branches. */
  branchOsmIds: [number, number];
  /** OSM IDs of short segments (< 20 m) absorbed inside this bifurcation zone. */
  absorbedOsmIds: number[];
}

export interface ExperimentalDiagnosticStats {
  strippedBridgeYCount: number;
  absorbedSegmentCount: number;
  removedFalseJunctionCount: number;
  bifurcationCount: number;
  narrowedDualStations: number;
}

export interface PendingLegContinuationLike {
  junction: ComputedJunction;
  leg: JunctionLeg;
  tipX: number;
  tipZ: number;
  remainingTrimM: number;
  sourceRoad: RenderRoad;
}

function smoothstep01Local(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Checks whether a point in tile-local coordinates lies on or very close to the tile border.
 */
export function isLocalPointOnTileBorder(
  lx: number,
  lz: number,
  tileSizeM: number,
  tolM = EXPERIMENTAL_BORDER_TOL_M
): boolean {
  const half = tileSizeM * 0.5;
  return Math.abs(Math.abs(lx) - half) <= tolM || Math.abs(Math.abs(lz) - half) <= tolM;
}

function polylineLengthLocalM(ptsDm: ReadonlyArray<number>): number {
  const n = Math.floor(ptsDm.length / 2);
  let len = 0;
  for (let i = 0; i < n - 1; i++) {
    len += Math.hypot(
      (ptsDm[(i + 1) * 2] - ptsDm[i * 2]) * 0.1,
      (ptsDm[(i + 1) * 2 + 1] - ptsDm[i * 2 + 1]) * 0.1
    );
  }
  return len;
}

export function unitDir2D(dx: number, dz: number): [number, number, number] {
  const l = Math.hypot(dx, dz);
  if (l < 1e-6) return [1, 0, 0];
  return [dx / l, dz / l, l];
}

export function pointToSegDist2D(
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
  if (l2 < 1e-9) {
    return { dist: Math.hypot(px - ax, pz - az), t: 0, qx: ax, qz: az };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2));
  const qx = ax + vx * t;
  const qz = az + vz * t;
  return { dist: Math.hypot(px - qx, pz - qz), t, qx, qz };
}

function samplePolylineAtArcDist(
  ptsDm: ReadonlyArray<number>,
  distM: number
): { x: number; z: number; dx: number; dz: number } {
  const n = Math.floor(ptsDm.length / 2);
  if (n < 2) {
    const x = (ptsDm[0] ?? 0) * 0.1;
    const z = (ptsDm[1] ?? 0) * 0.1;
    return { x, z, dx: 1, dz: 0 };
  }
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    const ax = ptsDm[i * 2] * 0.1;
    const az = ptsDm[i * 2 + 1] * 0.1;
    const bx = ptsDm[(i + 1) * 2] * 0.1;
    const bz = ptsDm[(i + 1) * 2 + 1] * 0.1;
    const [dx, dz, len] = unitDir2D(bx - ax, bz - az);
    if (acc + len >= distM || i === n - 2) {
      const localD = Math.max(0, Math.min(len, distM - acc));
      return { x: ax + dx * localD, z: az + dz * localD, dx, dz };
    }
    acc += len;
  }
  const last = n - 1;
  return { x: ptsDm[last * 2] * 0.1, z: ptsDm[last * 2 + 1] * 0.1, dx: 1, dz: 0 };
}

/**
 * Extracts a polyline slice starting at `vertexIdx` moving forward or backward,
 * along with its outgoing tangent vector over `lookaheadM` and total arc length.
 */
function extractSubBranchFromVertex(
  ptsDm: ReadonlyArray<number>,
  vertexIdx: number,
  forward: boolean,
  lookaheadM = 12.0
): { seqDm: number[]; ox: number; oz: number; dx: number; dz: number; len: number } {
  const n = Math.floor(ptsDm.length / 2);
  const seqDm: number[] = [];
  if (forward) {
    for (let i = vertexIdx; i < n; i++) {
      seqDm.push(ptsDm[i * 2], ptsDm[i * 2 + 1]);
    }
  } else {
    for (let i = vertexIdx; i >= 0; i--) {
      seqDm.push(ptsDm[i * 2], ptsDm[i * 2 + 1]);
    }
  }
  const m = Math.floor(seqDm.length / 2);
  const ox = (seqDm[0] ?? 0) * 0.1;
  const oz = (seqDm[1] ?? 0) * 0.1;
  if (m < 2) {
    return { seqDm, ox, oz, dx: 1, dz: 0, len: 0 };
  }
  let dist = 0;
  let tx = seqDm[2] * 0.1;
  let tz = seqDm[3] * 0.1;
  let gotLookahead = false;
  for (let i = 1; i < m; i++) {
    const px = seqDm[(i - 1) * 2] * 0.1;
    const pz = seqDm[(i - 1) * 2 + 1] * 0.1;
    const cx = seqDm[i * 2] * 0.1;
    const cz = seqDm[i * 2 + 1] * 0.1;
    dist += Math.hypot(cx - px, cz - pz);
    if (!gotLookahead) {
      tx = cx;
      tz = cz;
      if (dist >= lookaheadM) gotLookahead = true;
    }
  }
  const [dx, dz] = unitDir2D(tx - ox, tz - oz);
  return { seqDm, ox, oz, dx, dz, len: dist };
}

/**
 * Rule 2 (prep) + Rule 4 (trapped short segments in acute bifurcations):
 * 1. Returns shallow copies of bridge RenderRoads with baked `yDm` stripped so endpoints
 *    are NEVER pre-lifted to `max(5, layer * 6)` m in the air.
 * 2. Detects acute-angle bifurcations/merges (< 35°) where road widths overlap and absorbs
 *    trapped short vehicular segments (< 20 m) connecting the two diverging branches.
 */
export function experimentalPreprocessRoads(
  roads: ReadonlyArray<RenderRoad>
): ExperimentalPreprocessResult {
  let strippedBridgeYCount = 0;
  const copied: RenderRoad[] = new Array(roads.length);

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.bridge && r.yDm && r.yDm.length > 0) {
      strippedBridgeYCount++;
      copied[i] = { ...r, yDm: undefined };
    } else {
      copied[i] = r;
    }
  }

  // Rule 4: detect acute bifurcations / merges (< 35°) between non-bridge vehicular roads
  const bifurcations: AcuteBifurcationInfo[] = [];
  const absorbedIndices = new Set<number>();

  interface VertRef {
    roadIdx: number;
    vIdx: number;
    x: number;
    z: number;
  }

  const vertRefs: VertRef[] = [];
  const lengths = new Float64Array(copied.length);
  const vCounts = new Int32Array(copied.length);
  for (let i = 0; i < copied.length; i++) {
    const r = copied[i];
    if (r.bridge || r.tunnel || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const n = Math.floor(r.ptsDm.length / 2);
    if (n < 2) continue;
    lengths[i] = polylineLengthLocalM(r.ptsDm);
    vCounts[i] = n;
    for (let v = 0; v < n; v++) {
      vertRefs.push({
        roadIdx: i,
        vIdx: v,
        x: r.ptsDm[v * 2] * 0.1,
        z: r.ptsDm[v * 2 + 1] * 0.1,
      });
    }
  }

  // Index all vehicular road vertices so both endpoint AND interior-vertex forks/merges are caught
  const VERT_SNAP_M = 1.6;
  const buckets = new Map<number, VertRef[]>();
  const bKey = (x: number, z: number) =>
    (Math.floor(x / 4) + 8192) * 16384 + (Math.floor(z / 4) + 8192);
  for (let i = 0; i < vertRefs.length; i++) {
    const vr = vertRefs[i];
    const k = bKey(vr.x, vr.z);
    let arr = buckets.get(k);
    if (!arr) {
      arr = [];
      buckets.set(k, arr);
    }
    arr.push(vr);
  }

  const seenApexPair = new Set<string>();
  const distToSeq = (px: number, pz: number, seq: ReadonlyArray<number>): number => {
    let best = Infinity;
    const ns = Math.floor(seq.length / 2);
    for (let s = 0; s < ns - 1; s++) {
      const hit = pointToSegDist2D(
        px,
        pz,
        seq[s * 2] * 0.1,
        seq[s * 2 + 1] * 0.1,
        seq[(s + 1) * 2] * 0.1,
        seq[(s + 1) * 2 + 1] * 0.1
      );
      if (hit.dist < best) best = hit.dist;
    }
    return best;
  };

  for (let i = 0; i < vertRefs.length; i++) {
    const a = vertRefs[i];
    const ra = copied[a.roadIdx];
    const bx = Math.floor(a.x / 4) + 8192;
    const bz = Math.floor(a.z / 4) + 8192;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = buckets.get((bx + dx) * 16384 + (bz + dz));
        if (!arr) continue;
        for (let j = 0; j < arr.length; j++) {
          const b = arr[j];
          if (b.roadIdx <= a.roadIdx) continue;
          const rb = copied[b.roadIdx];
          if (ra.osmId === rb.osmId) continue;
          if (Math.hypot(a.x - b.x, a.z - b.z) > VERT_SNAP_M) continue;

          const apexX = 0.5 * (a.x + b.x);
          const apexZ = 0.5 * (a.z + b.z);
          const pairKey = `${Math.round(apexX)}:${Math.round(apexZ)}:${Math.min(ra.osmId, rb.osmId)}:${Math.max(ra.osmId, rb.osmId)}`;
          if (seenApexPair.has(pairKey)) continue;

          const branchesA: ReturnType<typeof extractSubBranchFromVertex>[] = [];
          if (a.vIdx < vCounts[a.roadIdx] - 1) branchesA.push(extractSubBranchFromVertex(ra.ptsDm, a.vIdx, true));
          if (a.vIdx > 0) branchesA.push(extractSubBranchFromVertex(ra.ptsDm, a.vIdx, false));
          const branchesB: ReturnType<typeof extractSubBranchFromVertex>[] = [];
          if (b.vIdx < vCounts[b.roadIdx] - 1) branchesB.push(extractSubBranchFromVertex(rb.ptsDm, b.vIdx, true));
          if (b.vIdx > 0) branchesB.push(extractSubBranchFromVertex(rb.ptsDm, b.vIdx, false));

          const reqSep = (ra.widthM + rb.widthM) * 0.5 + 0.4;

          for (let ai = 0; ai < branchesA.length; ai++) {
            const brA = branchesA[ai];
            if (brA.len < 4.0) continue;
            for (let bi = 0; bi < branchesB.length; bi++) {
              const brB = branchesB[bi];
              if (brB.len < 4.0) continue;

              // Check opening angle between outgoing directions from the shared apex
              const dot = brA.dx * brB.dx + brA.dz * brB.dz;
              if (dot < EXPERIMENTAL_ACUTE_COS_MIN) continue; // >= ~35° -> not an acute fork

              const maxWalk = Math.min(brA.len, brB.len, 40.0);
              let noseDistM = 0;
              let noseX = apexX;
              let noseZ = apexZ;
              let separated = false;
              for (let d = 2.0; d <= maxWalk; d += 1.0) {
                const sa = samplePolylineAtArcDist(brA.seqDm, d);
                const sb = samplePolylineAtArcDist(brB.seqDm, d);
                const sep = Math.hypot(sa.x - sb.x, sa.z - sb.z);
                noseDistM = d;
                noseX = 0.5 * (sa.x + sb.x);
                noseZ = 0.5 * (sa.z + sb.z);
                if (sep >= reqSep) {
                  separated = true;
                  break;
                }
              }

              if (!separated && noseDistM < 6.0) continue;
              const angleDeg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
              seenApexPair.add(pairKey);

              // Absorb short vehicular segments genuinely trapped inside the bifurcation overlap nose.
              // Never delete a cross-street connecting branches that have already separated past reqSep.
              const zoneRadius = noseDistM + 1.5;
              const maxTrappedLen = Math.min(EXPERIMENTAL_TRAPPED_SEGMENT_MAX_LEN_M, reqSep + 1.0);
              const absorbedOsmIds: number[] = [];
              for (let k = 0; k < copied.length; k++) {
                if (k === a.roadIdx || k === b.roadIdx || absorbedIndices.has(k)) continue;
                const rc = copied[k];
                if (rc.bridge || rc.tunnel || rc.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
                if (rc.osmId === ra.osmId || rc.osmId === rb.osmId) continue;
                const lc = lengths[k];
                if (lc <= 0.1 || lc > maxTrappedLen) continue;

                const nC = vCounts[k];
                const c0x = rc.ptsDm[0] * 0.1;
                const c0z = rc.ptsDm[1] * 0.1;
                const c1x = rc.ptsDm[(nC - 1) * 2] * 0.1;
                const c1z = rc.ptsDm[(nC - 1) * 2 + 1] * 0.1;
                const d0 = Math.hypot(c0x - apexX, c0z - apexZ);
                const d1 = Math.hypot(c1x - apexX, c1z - apexZ);
                if (d0 > zoneRadius || d1 > zoneRadius) continue;
                if (d0 < 2.0 || d1 < 2.0) continue;

                const c0NearA = distToSeq(c0x, c0z, brA.seqDm) <= 2.5;
                const c0NearB = distToSeq(c0x, c0z, brB.seqDm) <= 2.5;
                const c1NearA = distToSeq(c1x, c1z, brA.seqDm) <= 2.5;
                const c1NearB = distToSeq(c1x, c1z, brB.seqDm) <= 2.5;
                if ((c0NearA && c1NearB) || (c0NearB && c1NearA)) {
                  absorbedIndices.add(k);
                  absorbedOsmIds.push(rc.osmId);
                }
              }

              bifurcations.push({
                apexX,
                apexZ,
                noseX,
                noseZ,
                noseDistM,
                angleDeg,
                branchOsmIds: [ra.osmId, rb.osmId],
                absorbedOsmIds,
              });
            }
          }
        }
      }
    }
  }

  const outRoads =
    absorbedIndices.size > 0
      ? copied.filter((_, idx) => !absorbedIndices.has(idx))
      : copied;

  return {
    roads: outRoads,
    strippedBridgeYCount,
    absorbedSegmentCount: absorbedIndices.size,
    bifurcations,
  };
}

/**
 * Matches local RenderRoad OSM IDs incident at a junction leg's origin node.
 */
function findOsmIdsAtLocalPoint(
  roads: ReadonlyArray<RenderRoad>,
  lx: number,
  lz: number,
  tolM = 1.2
): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tunnel || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n; k++) {
      if (Math.hypot(pts[k * 2] * 0.1 - lx, pts[k * 2 + 1] * 0.1 - lz) <= tolM) {
        out.add(r.osmId);
        break;
      }
    }
  }
  return out;
}

/**
 * Rule 1: Identifies false 2-leg junctions where only the same OSM way meets (e.g., border cuts)
 * or where two continuing ways meet nearly aligned (< ~28° turn) without a real intersection.
 */
export function isFalseContinuationJunction(
  junction: ComputedJunction,
  roads: ReadonlyArray<RenderRoad>,
  tileSizeM: number,
  globalGraph?: DecodedGraphBin | null
): boolean {
  if (junction.legs.length !== 2) return false;
  const l0 = junction.legs[0];
  const l1 = junction.legs[1];
  const dot = l0.dirX * l1.dirX + l0.dirZ * l1.dirZ;
  const isStraight = dot <= EXPERIMENTAL_STRAIGHT_DOT_THRESHOLD;
  const onBorder = isLocalPointOnTileBorder(junction.centerX, junction.centerZ, tileSizeM, 3.0);

  // Check if legs share the same OSM way
  const matchedOsms = findOsmIdsAtLocalPoint(roads, junction.centerX, junction.centerZ, 1.5);
  const sameWayOnly = matchedOsms.size === 1;

  // On tile borders, never keep a 2-leg same-way or straight continuation node as a junction
  if (onBorder && (sameWayOnly || isStraight)) {
    return true;
  }

  // Interior straight-through continuation of same way (or matching width continuing ways)
  if (isStraight && (sameWayOnly || Math.abs(l0.widthM - l1.widthM) < 0.75)) {
    return true;
  }

  // Also check if graph node itself only has degree 2 and same way meets at a bend caused by border split
  if (onBorder && globalGraph && junction.nodeIds.length === 1) {
    const nid = junction.nodeIds[0];
    if (nid >= 0 && nid < globalGraph.nodeCount) {
      const deg = globalGraph.offsets[nid + 1] - globalGraph.offsets[nid];
      if (deg <= 2 && sameWayOnly) return true;
    }
  }

  return false;
}

/**
 * Rule 1: Post-filters a `TileJunctionNetwork` to remove false 2-leg border/continuation junctions
 * and ensures `nodeToJunction`, `junctions`, and `ownedJunctions` stay perfectly synchronized.
 */
export function filterExperimentalJunctionNetwork(
  network: TileJunctionNetwork,
  roads: ReadonlyArray<RenderRoad>,
  tileSizeM: number,
  globalGraph?: DecodedGraphBin | null
): { network: TileJunctionNetwork; removedCount: number } {
  const removed = new Set<ComputedJunction>();
  for (let i = 0; i < network.junctions.length; i++) {
    const j = network.junctions[i];
    if (isFalseContinuationJunction(j, roads, tileSizeM, globalGraph)) {
      removed.add(j);
    }
  }
  if (removed.size === 0) {
    return { network, removedCount: 0 };
  }

  const keptJunctions = network.junctions.filter((j) => !removed.has(j));
  const keptOwned = network.ownedJunctions.filter((j) => !removed.has(j));
  const nextNodeMap = new Map<number, ComputedJunction>();
  network.nodeToJunction.forEach((j, nid) => {
    if (!removed.has(j)) nextNodeMap.set(nid, j);
  });

  return {
    network: {
      ...network,
      junctions: keptJunctions,
      ownedJunctions: keptOwned,
      nodeToJunction: nextNodeMap,
    },
    removedCount: removed.size,
  };
}

/**
 * Rule 1 (diagnostic view): Filters out false 2-leg same-way border junctions from Lab Mode's
 * diagnostic junction summary (e.g., `J1 ids=[42789359,42789359]` created where a tile border
 * splits a single road into two clipped halves).
 */
export function filterDiagnosticJunctionsExperimental<
  T extends { x: number; y: number; z: number; roadIds: number[]; legs: number }
>(
  junctions: ReadonlyArray<T>,
  roads: ReadonlyArray<{ osmId: number; points: ReadonlyArray<{ x: number; z: number }> }>,
  tileSizeM: number,
  gridOriginX: number,
  gridOriginZ: number
): T[] {
  const isWorldBorder = (wx: number, wz: number): boolean => {
    const gx = Math.abs(((wx - gridOriginX) % tileSizeM + tileSizeM) % tileSizeM);
    const gz = Math.abs(((wz - gridOriginZ) % tileSizeM + tileSizeM) % tileSizeM);
    const distX = Math.min(gx, tileSizeM - gx);
    const distZ = Math.min(gz, tileSizeM - gz);
    return distX <= EXPERIMENTAL_BORDER_TOL_M || distZ <= EXPERIMENTAL_BORDER_TOL_M;
  };

  return junctions.filter((j) => {
    const uniqueIds = new Set(j.roadIds);
    // Same OSM way meeting only itself (border split!) is never a junction
    if (uniqueIds.size === 1 && j.legs <= 2) return false;
    if (uniqueIds.size === 1 && isWorldBorder(j.x, j.z)) return false;
    // Two continuing roads on a tile border that aren't intersecting across another way
    if (j.legs === 2 && isWorldBorder(j.x, j.z)) {
      let aligned = false;
      const dirs: Array<[number, number]> = [];
      for (const osmId of uniqueIds) {
        const r = roads.find((x) => x.osmId === osmId && x.points.length >= 2);
        if (!r) continue;
        const p0 = r.points[0];
        const p1 = r.points[r.points.length - 1];
        const d0 = Math.hypot(p0.x - j.x, p0.z - j.z);
        const d1 = Math.hypot(p1.x - j.x, p1.z - j.z);
        if (Math.min(d0, d1) > 4.0) continue;
        const a = d0 <= d1 ? r.points[0] : r.points[r.points.length - 1];
        const b = d0 <= d1 ? r.points[1] : r.points[r.points.length - 2];
        const [dx, dz] = unitDir2D(b.x - a.x, b.z - a.z);
        dirs.push([dx, dz]);
      }
      if (dirs.length === 2) {
        const dot = dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1];
        if (dot <= EXPERIMENTAL_STRAIGHT_DOT_THRESHOLD) aligned = true;
      }
      if (aligned) return false;
    }
    return true;
  });
}

/**
 * Helper to check if a leg mouth lies inside any junction polygon (used for diagnostics/tests).
 */
export function countOwnedBorderSameWayDeg2(
  junctions: ReadonlyArray<ComputedJunction>,
  roads: ReadonlyArray<RenderRoad>,
  tileSizeM: number
): number {
  let count = 0;
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (!j.ownedByTile || j.legs.length !== 2) continue;
    if (!isLocalPointOnTileBorder(j.centerX, j.centerZ, tileSizeM, 3.0)) continue;
    const osms = findOsmIdsAtLocalPoint(roads, j.centerX, j.centerZ, 1.5);
    if (osms.size <= 1) count++;
  }
  return count;
}

/**
 * Unused re-export guard to keep junction math helpers cohesive in tests.
 */
export function evalProfileInsideJunctionDist(
  j: ComputedJunction,
  lx: number,
  lz: number
): { signedDist: number; surfaceY: number } {
  return {
    signedDist: pointToPolygonSignedDistXZ(lx, lz, j.polyX, j.polyZ),
    surfaceY: evalJunctionSurfaceY(j, lx, lz),
  };
}

export function getLegAngleDiffDeg(a: JunctionLeg, b: JunctionLeg): number {
  const dot = Math.max(-1, Math.min(1, a.dirX * b.dirX + a.dirZ * b.dirZ));
  return (Math.acos(dot) * 180) / Math.PI;
}

/**
 * Miters non-junction degree-2 vehicular road continuation seams so left/right carriageway edges
 * share exact 3D vertices across OSM way splits instead of opening a wedge gap / X-overlap at bends.
 * Only touches interior endpoints (never tile borders) where exactly two non-bridge vehicular
 * profiles of matching width meet.
 */
export function miterDegree2RoadSeams(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  tileSizeM: number,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  skipProfiles?: ReadonlySet<number>
): number {
  if (profiles.length < 2) return 0;
  const half = tileSizeM * 0.5;
  const borderPad = 1.5;

  interface EndRef {
    pIdx: number;
    idx: number;
    atStart: boolean;
    x: number;
    z: number;
  }

  const ends: EndRef[] = [];
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (!p || p.isBridge || p.road.tunnel || p.count < 2) continue;
    if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const b = bindings[i];
    const startHasRealJ = Boolean(b?.startJunction && b?.startLeg && (b.startVirtualDistM ?? 0) === 0);
    const endHasRealJ = Boolean(b?.endJunction && b?.endLeg && (b.endVirtualDistM ?? 0) === 0);
    const sx = p.xs[0];
    const sz = p.zs[0];
    if (!startHasRealJ && Math.abs(sx) < half - borderPad && Math.abs(sz) < half - borderPad) {
      ends.push({ pIdx: i, idx: 0, atStart: true, x: sx, z: sz });
    }
    const last = p.count - 1;
    const ex = p.xs[last];
    const ez = p.zs[last];
    if (!endHasRealJ && Math.abs(ex) < half - borderPad && Math.abs(ez) < half - borderPad) {
      ends.push({ pIdx: i, idx: last, atStart: false, x: ex, z: ez });
    }
  }

  const cellSize = 1.0;
  const invCell = 1 / cellSize;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < ends.length; i++) {
    const e = ends[i];
    const key = `${Math.floor(e.x * invCell)}_${Math.floor(e.z * invCell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(i);
  }

  const visited = new Uint8Array(ends.length);
  const touched = new Set<number>();
  let mitered = 0;

  for (let i = 0; i < ends.length; i++) {
    if (visited[i]) continue;
    const eA = ends[i];
    const cx = Math.floor(eA.x * invCell);
    const cz = Math.floor(eA.z * invCell);
    const cluster: number[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = buckets.get(`${cx + dx}_${cz + dz}`);
        if (!list) continue;
        for (let m = 0; m < list.length; m++) {
          const j = list[m];
          if (Math.hypot(ends[j].x - eA.x, ends[j].z - eA.z) <= 0.25) {
            cluster.push(j);
          }
        }
      }
    }
    if (cluster.length !== 2) {
      for (let m = 0; m < cluster.length; m++) visited[cluster[m]] = 1;
      continue;
    }
    const iA = cluster[0];
    const iB = cluster[1];
    visited[iA] = 1;
    visited[iB] = 1;
    const aRef = ends[iA];
    const bRef = ends[iB];
    if (aRef.pIdx === bRef.pIdx) continue;
    const pA = profiles[aRef.pIdx];
    const pB = profiles[bRef.pIdx];
    const pax = pA.perpX[aRef.idx];
    const paz = pA.perpZ[aRef.idx];
    const pbxRaw = pB.perpX[bRef.idx];
    const pbzRaw = pB.perpZ[bRef.idx];
    const rawDot = pax * pbxRaw + paz * pbzRaw;
    const signB = rawDot >= 0 ? 1 : -1;
    const pbx = pbxRaw * signB;
    const pbz = pbzRaw * signB;
    const alignDot = Math.max(-1, Math.min(1, pax * pbx + paz * pbz));
    // Miter bends up to 60 deg (including subtle <1 deg bends that leave cm-scale slits on wide roads)
    if (alignDot < 0.5) continue;

    // Compare actual rendered edge magnitudes (supports tapered degree-2 width transitions)
    const aMagL = Math.hypot(pA.lOffX[aRef.idx], pA.lOffZ[aRef.idx]);
    const aMagR = Math.hypot(pA.rOffX[aRef.idx], pA.rOffZ[aRef.idx]);
    const bMagL = signB > 0
      ? Math.hypot(pB.lOffX[bRef.idx], pB.lOffZ[bRef.idx])
      : Math.hypot(pB.rOffX[bRef.idx], pB.rOffZ[bRef.idx]);
    const bMagR = signB > 0
      ? Math.hypot(pB.rOffX[bRef.idx], pB.rOffZ[bRef.idx])
      : Math.hypot(pB.lOffX[bRef.idx], pB.lOffZ[bRef.idx]);
    if (Math.abs(aMagL - bMagL) > 0.5 || Math.abs(aMagR - bMagR) > 0.5) continue;

    const mxRaw = pax + pbx;
    const mzRaw = paz + pbz;
    const mLen = Math.hypot(mxRaw, mzRaw);
    if (mLen < 1e-4) continue;
    const mx = mxRaw / mLen;
    const mz = mzRaw / mLen;
    const cosHalf = Math.max(0.5, mx * pax + mz * paz);
    const miterScale = Math.min(1.4, 1 / cosHalf);

    const halfWL = 0.5 * (aMagL + bMagL) * miterScale;
    const halfWR = 0.5 * (aMagR + bMagR) * miterScale;

    const lOx = mx * halfWL;
    const lOz = mz * halfWL;
    const rOx = -mx * halfWR;
    const rOz = -mz * halfWR;

    // Snap center XZ exactly so both ribbons share identical 3D edge vertices
    const midX = 0.5 * (pA.xs[aRef.idx] + pB.xs[bRef.idx]);
    const midZ = 0.5 * (pA.zs[aRef.idx] + pB.zs[bRef.idx]);
    pA.xs[aRef.idx] = midX;
    pA.zs[aRef.idx] = midZ;
    pB.xs[bRef.idx] = midX;
    pB.zs[bRef.idx] = midZ;

    pA.lOffX[aRef.idx] = lOx;
    pA.lOffZ[aRef.idx] = lOz;
    pA.rOffX[aRef.idx] = rOx;
    pA.rOffZ[aRef.idx] = rOz;
    pA.perpX[aRef.idx] = mx;
    pA.perpZ[aRef.idx] = mz;

    if (signB > 0) {
      pB.lOffX[bRef.idx] = lOx;
      pB.lOffZ[bRef.idx] = lOz;
      pB.rOffX[bRef.idx] = rOx;
      pB.rOffZ[bRef.idx] = rOz;
      pB.perpX[bRef.idx] = mx;
      pB.perpZ[bRef.idx] = mz;
    } else {
      pB.lOffX[bRef.idx] = rOx;
      pB.lOffZ[bRef.idx] = rOz;
      pB.rOffX[bRef.idx] = lOx;
      pB.rOffZ[bRef.idx] = lOz;
      pB.perpX[bRef.idx] = -mx;
      pB.perpZ[bRef.idx] = -mz;
    }

    // Match elevation & bank seamlessly when heights are within 0.5 m (never re-lift depressed roads)
    const skipElev =
      Boolean(skipProfiles && (skipProfiles.has(aRef.pIdx) || skipProfiles.has(bRef.pIdx)));
    if (!skipElev && Math.abs(pA.ys[aRef.idx] - pB.ys[bRef.idx]) <= 0.5) {
      const avgY = 0.5 * (pA.ys[aRef.idx] + pB.ys[bRef.idx]);
      const bLY = signB > 0 ? pB.leftYs[bRef.idx] : pB.rightYs[bRef.idx];
      const bRY = signB > 0 ? pB.rightYs[bRef.idx] : pB.leftYs[bRef.idx];
      const avgLY = 0.5 * (pA.leftYs[aRef.idx] + bLY);
      const avgRY = 0.5 * (pA.rightYs[aRef.idx] + bRY);
      pA.ys[aRef.idx] = avgY;
      pA.leftYs[aRef.idx] = avgLY;
      pA.rightYs[aRef.idx] = avgRY;
      pB.ys[bRef.idx] = avgY;
      if (signB > 0) {
        pB.leftYs[bRef.idx] = avgLY;
        pB.rightYs[bRef.idx] = avgRY;
      } else {
        pB.leftYs[bRef.idx] = avgRY;
        pB.rightYs[bRef.idx] = avgLY;
      }
    }

    touched.add(aRef.pIdx);
    touched.add(bRef.pIdx);
    mitered++;
  }

  touched.forEach((pi) => recomputeNormals(profiles[pi]));
  return mitered;
}

/**
 * Ensures vertical continuity and smooth lateral width transitions between chained non-bridge,
 * non-tunnel vehicular road profiles meeting end-to-end at an un-junctioned degree-2 point
 * strictly inside the tile (e.g. highway lane drops like 8.4 m -> 14.0 m, or L1 ramp -> L0 road).
 * Leaves tile borders and junction-bound opposite endpoints completely untouched.
 *
 * Moved verbatim from aburraGeometry.ts.
 */
export function harmonizeChainedDegree2Transitions(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  tileSizeM: number,
  recomputeNormals: (p: ConformedRoadProfile) => void,
  corridorInfo?: CorridorAnalysisResult | null,
  skipProfiles?: ReadonlySet<number> | null
): number {
  const n = profiles.length;
  if (n < 2) return 0;

  const halfTile = tileSizeM * 0.5;
  const borderGuard = halfTile - 0.5;
  interface FreeEnd {
    pi: number;
    isStart: boolean;
    x: number;
    z: number;
    outX: number;
    outZ: number;
  }
  const ends: FreeEnd[] = [];
  for (let i = 0; i < n; i++) {
    if (skipProfiles && skipProfiles.has(i)) continue;
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) {
      continue;
    }
    const b = bindings[i];
    const last = p.count - 1;
    if (!b?.startJunction) {
      const sx = p.xs[0];
      const sz = p.zs[0];
      if (Math.abs(sx) < borderGuard && Math.abs(sz) < borderGuard) {
        const dx = p.xs[1] - sx;
        const dz = p.zs[1] - sz;
        const len = Math.hypot(dx, dz);
        if (len > 1e-4) {
          ends.push({ pi: i, isStart: true, x: sx, z: sz, outX: dx / len, outZ: dz / len });
        }
      }
    }
    if (!b?.endJunction) {
      const ex = p.xs[last];
      const ez = p.zs[last];
      if (Math.abs(ex) < borderGuard && Math.abs(ez) < borderGuard) {
        const dx = p.xs[last - 1] - ex;
        const dz = p.zs[last - 1] - ez;
        const len = Math.hypot(dx, dz);
        if (len > 1e-4) {
          ends.push({ pi: i, isStart: false, x: ex, z: ez, outX: dx / len, outZ: dz / len });
        }
      }
    }
  }
  if (ends.length < 2) return 0;

  const cell = 1.5;
  const buckets = new Map<number, number[]>();
  const keyOf = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
  for (let i = 0; i < ends.length; i++) {
    const cx = Math.floor(ends[i].x / cell);
    const cz = Math.floor(ends[i].z / cell);
    const key = keyOf(cx, cz);
    let b = buckets.get(key);
    if (!b) {
      b = [];
      buckets.set(key, b);
    }
    b.push(i);
  }

  const visited = new Uint8Array(ends.length);
  const modified = new Uint8Array(n);
  let pairsFixed = 0;

  const applyEndTransition = (
    p: ConformedRoadProfile,
    isStart: boolean,
    targetY: number,
    targetSlopeWorld: number,
    perpSign: number,
    taperToHalfW: number | null
  ) => {
    const last = p.count - 1;
    const totalLen = p.dists[last];
    if (totalLen < 0.25) return;
    const kEnd = isStart ? 0 : last;
    const dy = targetY - p.ys[kEnd];
    const maxFadeSafe = totalLen * 0.85;
    const fadeY = Math.min(18.0, Math.max(0.5, Math.min(maxFadeSafe, totalLen * 0.45)));
    const doTaper = taperToHalfW !== null && p.halfW - taperToHalfW >= 0.25;
    const taperLen = doTaper
      ? Math.min(20.0, Math.min(totalLen * 0.65, Math.max(8.0, (p.halfW - taperToHalfW!) * 6.0)))
      : 0;

    // Compute exact post-taper target edge elevations so asymmetric cross-sections
    // (e.g. one edge previously flattened toward a corridor median) still meet flush at 0 mm.
    const targetHW = doTaper ? taperToHalfW! : p.halfW;
    const targetLeftY = targetY + targetSlopeWorld * perpSign * targetHW;
    const targetRightY = targetY - targetSlopeWorld * perpSign * targetHW;
    const endCurL = Math.hypot(p.lOffX[kEnd], p.lOffZ[kEnd]);
    const endCurR = Math.hypot(p.rOffX[kEnd], p.rOffZ[kEnd]);
    const endYScaleL = doTaper && p.halfW > 1e-4 ? Math.min(endCurL, taperToHalfW!) / p.halfW : 1;
    const endYScaleR = doTaper && p.halfW > 1e-4 ? Math.min(endCurR, taperToHalfW!) / p.halfW : 1;
    const postTaperEndL = p.ys[kEnd] + (p.leftYs[kEnd] - p.ys[kEnd]) * endYScaleL;
    const postTaperEndR = p.ys[kEnd] + (p.rightYs[kEnd] - p.ys[kEnd]) * endYScaleR;
    const dL = targetLeftY - postTaperEndL;
    const dR = targetRightY - postTaperEndR;

    if (Math.abs(dy) < 0.005 && Math.abs(dL) < 0.005 && Math.abs(dR) < 0.005 && !doTaper) return;

    for (let k = 0; k < p.count; k++) {
      const d = isStart ? p.dists[k] : totalLen - p.dists[k];
      if (d > fadeY && (!doTaper || d > taperLen)) continue;

      if (doTaper && d < taperLen) {
        const t = smoothstep01Local(d / taperLen);
        const newHW = taperToHalfW! + (p.halfW - taperToHalfW!) * t;
        const curL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
        const curR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
        const scaleL = curL > 1e-4 ? Math.min(1, newHW / curL) : 1;
        const scaleR = curR > 1e-4 ? Math.min(1, newHW / curR) : 1;
        p.lOffX[k] *= scaleL;
        p.lOffZ[k] *= scaleL;
        p.rOffX[k] *= scaleR;
        p.rOffZ[k] *= scaleR;
        const yScaleL = p.halfW > 1e-4 ? Math.min(curL, newHW) / p.halfW : 1;
        const yScaleR = p.halfW > 1e-4 ? Math.min(curR, newHW) / p.halfW : 1;
        p.leftYs[k] = p.ys[k] + (p.leftYs[k] - p.ys[k]) * yScaleL;
        p.rightYs[k] = p.ys[k] + (p.rightYs[k] - p.ys[k]) * yScaleR;
        if (corridorInfo && (scaleL < 0.999 || scaleR < 0.999)) {
          const pIdx = profiles.indexOf(p);
          const lMask = pIdx >= 0 ? corridorInfo.leftInterior[pIdx] : null;
          const rMask = pIdx >= 0 ? corridorInfo.rightInterior[pIdx] : null;
          const clearSide = (isLeft: boolean): boolean => {
            const ox = isLeft ? p.lOffX[k] : p.rOffX[k];
            const oz = isLeft ? p.lOffZ[k] : p.rOffZ[k];
            const iMag = Math.hypot(ox, oz);
            const px = p.xs[k];
            const pz = p.zs[k];
            const py = p.ys[k];
            for (let j = 0; j < n; j++) {
              if (j === pIdx) continue;
              const q = profiles[j];
              if (q.road.tunnel || q.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || q.road.osmId === p.road.osmId) continue;
              for (let s = 0; s < q.count - 1; s++) {
                const ax = q.xs[s];
                const az = q.zs[s];
                const bx = q.xs[s + 1];
                const bz = q.zs[s + 1];
                const dx = bx - ax;
                const dz = bz - az;
                const len2 = dx * dx + dz * dz;
                if (len2 < 1e-4) continue;
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
                const qx = ax + dx * t;
                const qz = az + dz * t;
                const qy = q.ys[s] * (1 - t) + q.ys[s + 1] * t;
                if (Math.abs(py - qy) > 2.2) continue;
                const vx = qx - px;
                const vz = qz - pz;
                const cd = Math.hypot(vx, vz);
                // Only check neighbors on this side of the centerline
                if (vx * ox + vz * oz <= 0) continue;
                const jPerpX = q.perpX[s] * (1 - t) + q.perpX[s + 1] * t;
                const jPerpZ = q.perpZ[s] * (1 - t) + q.perpZ[s + 1] * t;
                const jMag = -vx * jPerpX - vz * jPerpZ >= 0
                  ? Math.hypot(q.lOffX[s], q.lOffZ[s]) * (1 - t) + Math.hypot(q.lOffX[s + 1], q.lOffZ[s + 1]) * t
                  : Math.hypot(q.rOffX[s], q.rOffZ[s]) * (1 - t) + Math.hypot(q.rOffX[s + 1], q.rOffZ[s + 1]) * t;
                if (cd < iMag + jMag + 0.35) return false;
              }
            }
            return true;
          };
          if (lMask && lMask[k] && clearSide(true)) lMask[k] = 0;
          if (rMask && rMask[k] && clearSide(false)) rMask[k] = 0;
        }
      }

      if (d <= fadeY && (Math.abs(dy) >= 0.005 || Math.abs(dL) >= 0.005 || Math.abs(dR) >= 0.005)) {
        const w = 1 - smoothstep01Local(d / fadeY);
        p.ys[k] += dy * w;
        p.leftYs[k] += dL * w;
        p.rightYs[k] += dR * w;
      }
    }
  };

  for (let i = 0; i < ends.length; i++) {
    if (visited[i]) continue;
    const a = ends[i];
    const cx = Math.floor(a.x / cell);
    const cz = Math.floor(a.z / cell);
    let matchIdx = -1;
    let matchCount = 0;
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const bList = buckets.get(keyOf(cx + ox, cz + oz));
        if (!bList) continue;
        for (let bi = 0; bi < bList.length; bi++) {
          const j = bList[bi];
          if (j === i) continue;
          const b = ends[j];
          if (b.pi === a.pi) continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          if (dx * dx + dz * dz <= 0.35 * 0.35) {
            matchCount++;
            matchIdx = j;
          }
        }
      }
    }
    if (matchCount !== 1 || matchIdx < 0 || visited[matchIdx]) continue;
    const b = ends[matchIdx];
    const outDot = a.outX * b.outX + a.outZ * b.outZ;
    // Require straight end-to-end continuation (outward vectors point opposite)
    if (outDot > -0.82) continue;

    const pA = profiles[a.pi];
    const pB = profiles[b.pi];
    const kA = a.isStart ? 0 : pA.count - 1;
    const kB = b.isStart ? 0 : pB.count - 1;
    const yA = pA.ys[kA];
    const yB = pB.ys[kB];
    // Never glue an elevated viaduct end down onto a ground road far below
    if (Math.abs(yA - yB) > 2.5) continue;

    visited[i] = 1;
    visited[matchIdx] = 1;

    const sharedY = (yA * pA.halfW + yB * pB.halfW) / (pA.halfW + pB.halfW);
    const perpDot = pA.perpX[kA] * pB.perpX[kB] + pA.perpZ[kA] * pB.perpZ[kB];
    const bSign = perpDot >= 0 ? 1 : -1;
    const slopeA = (pA.leftYs[kA] - pA.rightYs[kA]) / Math.max(1e-3, 2 * pA.halfW);
    const slopeB = ((pB.leftYs[kB] - pB.rightYs[kB]) / Math.max(1e-3, 2 * pB.halfW)) * bSign;
    const rawSharedSlope = 0.5 * (slopeA + slopeB);
    const sharedSlope = Math.max(-0.085, Math.min(0.085, rawSharedSlope));

    const widthDiff = Math.abs(pA.halfW - pB.halfW);
    const taperA = widthDiff >= 0.25 && pA.halfW > pB.halfW ? pB.halfW : null;
    const taperB = widthDiff >= 0.25 && pB.halfW > pA.halfW ? pA.halfW : null;

    applyEndTransition(pA, a.isStart, sharedY, sharedSlope, 1, taperA);
    applyEndTransition(pB, b.isStart, sharedY, sharedSlope, bSign, taperB);
    modified[a.pi] = 1;
    modified[b.pi] = 1;
    pairsFixed++;
  }

  for (let i = 0; i < n; i++) {
    if (modified[i]) recomputeNormals(profiles[i]);
  }
  return pairsFixed;
}

/**
 * Propagate fully-consumed single-junction short-road leg trims across degree-2 continuations
 * so split OSM ways crossing a junction mouth never leave an open gap.
 *
 * Moved verbatim from roadJunctions.ts.
 */
export function applyPendingLegContinuationsExperimental(
  out: SplitRoadSegment[],
  pendingLegContinuations: ReadonlyArray<PendingLegContinuationLike>,
  dropPostCutStubs: (rx: number[], rz: number[], leg: JunctionLeg, atStart: boolean) => void
): void {
  const segLenOf = (ptsDm: ReadonlyArray<number>): number => {
    const m = Math.floor(ptsDm.length / 2);
    let l = 0;
    for (let k = 0; k < m - 1; k++) {
      l += Math.hypot((ptsDm[(k + 1) * 2] - ptsDm[k * 2]) * 0.1, (ptsDm[(k + 1) * 2 + 1] - ptsDm[k * 2 + 1]) * 0.1);
    }
    return l;
  };
  const isVehicularSurface = (seg: SplitRoadSegment): boolean =>
    !seg.consumed &&
    !seg.road.tunnel &&
    !seg.road.bridge &&
    seg.road.layer === 0 &&
    seg.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS;

  for (const pending of pendingLegContinuations) {
    let tipX = pending.tipX;
    let tipZ = pending.tipZ;
    let rem = pending.remainingTrimM;
    const visited = new Set<number>();

    for (let hop = 0; hop < 4; hop++) {
      const matches: Array<{ idx: number; atStart: boolean; dot: number }> = [];
      for (let k = 0; k < out.length; k++) {
        if (visited.has(k)) continue;
        const seg = out[k];
        if (!isVehicularSurface(seg) || seg.road.osmId === pending.sourceRoad.osmId) continue;
        const p = seg.road.ptsDm;
        const m = Math.floor(p.length / 2);
        if (m < 2) continue;
        const sDist = !seg.startJunction ? Math.hypot(p[0] * 0.1 - tipX, p[1] * 0.1 - tipZ) : Infinity;
        const eDist = !seg.endJunction ? Math.hypot(p[(m - 1) * 2] * 0.1 - tipX, p[(m - 1) * 2 + 1] * 0.1 - tipZ) : Infinity;
        if (sDist <= 0.5 && sDist <= eDist) {
          const dx = (p[2] - p[0]) * 0.1;
          const dz = (p[3] - p[1]) * 0.1;
          const l = Math.hypot(dx, dz) || 1;
          matches.push({ idx: k, atStart: true, dot: (dx / l) * pending.leg.dirX + (dz / l) * pending.leg.dirZ });
        } else if (eDist <= 0.5) {
          const dx = (p[(m - 2) * 2] - p[(m - 1) * 2]) * 0.1;
          const dz = (p[(m - 2) * 2 + 1] - p[(m - 1) * 2 + 1]) * 0.1;
          const l = Math.hypot(dx, dz) || 1;
          matches.push({ idx: k, atStart: false, dot: (dx / l) * pending.leg.dirX + (dz / l) * pending.leg.dirZ });
        }
      }
      // Only follow unambiguous degree-2 forward continuations.
      if (matches.length !== 1 || matches[0].dot <= 0.25) break;

      const match = matches[0];
      visited.add(match.idx);
      const seg = out[match.idx];
      const p = seg.road.ptsDm;
      const m = Math.floor(p.length / 2);
      const segLen = segLenOf(p);

      if (segLen <= rem + 0.05 && !(match.atStart ? seg.endJunction : seg.startJunction)) {
        // Completely inside the junction mouth; consume and continue to the next segment.
        seg.consumed = true;
        rem = Math.max(0, rem - segLen);
        tipX = match.atStart ? p[(m - 1) * 2] * 0.1 : p[0] * 0.1;
        tipZ = match.atStart ? p[(m - 1) * 2 + 1] * 0.1 : p[1] * 0.1;
        continue;
      }

      // Trim the matching endpoint cleanly onto the junction leg cut edge and bind it.
      const rx: number[] = [];
      const rz: number[] = [];
      for (let q = 0; q < m; q++) {
        rx.push(p[q * 2] * 0.1);
        rz.push(p[q * 2 + 1] * 0.1);
      }
      if (match.atStart) {
        let accum = 0;
        let dropCount = 0;
        while (dropCount < rx.length - 1) {
          const sl = Math.hypot(rx[dropCount + 1] - rx[dropCount], rz[dropCount + 1] - rz[dropCount]);
          if (accum + sl >= rem) break;
          accum += sl;
          dropCount++;
        }
        if (dropCount > 0) {
          rx.splice(0, dropCount);
          rz.splice(0, dropCount);
        }
        rx[0] = pending.leg.cutX;
        rz[0] = pending.leg.cutZ;
        dropPostCutStubs(rx, rz, pending.leg, true);
        const newPtsDm: number[] = new Array(rx.length * 2);
        for (let q = 0; q < rx.length; q++) {
          newPtsDm[q * 2] = Math.round(rx[q] * 10);
          newPtsDm[q * 2 + 1] = Math.round(rz[q] * 10);
        }
        seg.road = { ...seg.road, ptsDm: newPtsDm };
        seg.startJunction = pending.junction;
        seg.startLeg = pending.leg;
      } else {
        let accum = 0;
        let dropCount = 0;
        while (rx.length - 1 - dropCount > 0) {
          const pA = rx.length - 1 - dropCount;
          const pB = pA - 1;
          const sl = Math.hypot(rx[pB] - rx[pA], rz[pB] - rz[pA]);
          if (accum + sl >= rem) break;
          accum += sl;
          dropCount++;
        }
        if (dropCount > 0) {
          rx.splice(rx.length - dropCount, dropCount);
          rz.splice(rz.length - dropCount, dropCount);
        }
        const nl = rx.length - 1;
        rx[nl] = pending.leg.cutX;
        rz[nl] = pending.leg.cutZ;
        dropPostCutStubs(rx, rz, pending.leg, false);
        const newPtsDm: number[] = new Array(rx.length * 2);
        for (let q = 0; q < rx.length; q++) {
          newPtsDm[q * 2] = Math.round(rx[q] * 10);
          newPtsDm[q * 2 + 1] = Math.round(rz[q] * 10);
        }
        seg.road = { ...seg.road, ptsDm: newPtsDm };
        seg.endJunction = pending.junction;
        seg.endLeg = pending.leg;
      }
      break;
    }
  }
}

/**
 * Trim and bind border road endpoints that protrude inside a neighbor-owned junction polygon
 * (where the junction's leg cut lies inside this tile, so `along < 0`).
 *
 * Moved verbatim from roadJunctions.ts.
 */
export function trimCrossBorderJunctionOverlapsExperimental(
  out: SplitRoadSegment[],
  network: TileJunctionNetwork,
  isOnTileBorder: (x: number, z: number) => boolean
): void {
  const findOverlapLeg = (
    ex: number,
    ez: number,
    dirX: number,
    dirZ: number,
    isStart: boolean
  ): { junction: ComputedJunction; leg: JunctionLeg; trimM: number } | null => {
    let best: { junction: ComputedJunction; leg: JunctionLeg; trimM: number } | null = null;
    for (let ji = 0; ji < network.junctions.length; ji++) {
      const j = network.junctions[ji];
      if (j.ownedByTile) continue;
      if (Math.hypot(ex - j.centerX, ez - j.centerZ) > JUNCTION_TRANSITION_MAX_M + 35.0) continue;
      for (let li = 0; li < j.legs.length; li++) {
        const leg = j.legs[li];
        const rx = ex - leg.cutX;
        const rz = ez - leg.cutZ;
        const along = rx * leg.dirX + rz * leg.dirZ;
        const maxBack = Math.max(12.0, leg.trimDistM + 3.0);
        if (along > -0.05 || along < -maxBack) continue;
        const perpDist = Math.abs(-rx * leg.dirZ + rz * leg.dirX);
        const maxPerp = Math.max(1.5, leg.widthM * 0.5 * 0.65);
        if (perpDist > maxPerp) continue;
        const dot = dirX * leg.dirX + dirZ * leg.dirZ;
        if (isStart ? dot < 0.85 : dot > -0.85) continue;
        const trimM = -along;
        if (!best || trimM < best.trimM) {
          best = { junction: j, leg, trimM };
        }
      }
    }
    return best;
  };

  const trimRunEnd = (seg: SplitRoadSegment, atStart: boolean, leg: JunctionLeg, trimM: number): boolean => {
    const p = seg.road.ptsDm;
    const m = Math.floor(p.length / 2);
    if (m < 2) return false;
    const rx: number[] = new Array(m);
    const rz: number[] = new Array(m);
    let totalLen = 0;
    for (let q = 0; q < m; q++) {
      rx[q] = p[q * 2] * 0.1;
      rz[q] = p[q * 2 + 1] * 0.1;
      if (q > 0) totalLen += Math.hypot(rx[q] - rx[q - 1], rz[q] - rz[q - 1]);
    }
    if (totalLen <= trimM + 0.05 && !(atStart ? seg.endJunction : seg.startJunction)) {
      seg.consumed = true;
      return true;
    }
    if (atStart) {
      let accum = 0;
      let dropCount = 0;
      while (dropCount < rx.length - 1) {
        const sl = Math.hypot(rx[dropCount + 1] - rx[dropCount], rz[dropCount + 1] - rz[dropCount]);
        if (accum + sl >= trimM) break;
        accum += sl;
        dropCount++;
      }
      if (dropCount > 0) {
        rx.splice(0, dropCount);
        rz.splice(0, dropCount);
      }
      if (rx.length < 2) return false;
      rx[0] = leg.cutX;
      rz[0] = leg.cutZ;
    } else {
      let accum = 0;
      let dropCount = 0;
      while (rx.length - 1 - dropCount > 0) {
        const pA = rx.length - 1 - dropCount;
        const pB = pA - 1;
        const sl = Math.hypot(rx[pB] - rx[pA], rz[pB] - rz[pA]);
        if (accum + sl >= trimM) break;
        accum += sl;
        dropCount++;
      }
      if (dropCount > 0) {
        rx.splice(rx.length - dropCount, dropCount);
        rz.splice(rz.length - dropCount, dropCount);
      }
      if (rx.length < 2) return false;
      const nl = rx.length - 1;
      rx[nl] = leg.cutX;
      rz[nl] = leg.cutZ;
    }
    const newPtsDm: number[] = new Array(rx.length * 2);
    for (let q = 0; q < rx.length; q++) {
      newPtsDm[q * 2] = Math.round(rx[q] * 10);
      newPtsDm[q * 2 + 1] = Math.round(rz[q] * 10);
    }
    seg.road = { ...seg.road, ptsDm: newPtsDm };
    return true;
  };

  for (let k = 0; k < out.length; k++) {
    const seg = out[k];
    if (seg.consumed || seg.road.tunnel || seg.road.bridge || seg.road.layer !== 0 || seg.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) {
      continue;
    }
    const p = seg.road.ptsDm;
    const m = Math.floor(p.length / 2);
    if (m < 2) continue;

    if (!seg.startJunction) {
      const sx = p[0] * 0.1;
      const sz = p[1] * 0.1;
      if (isOnTileBorder(sx, sz)) {
        const dx = (p[2] - p[0]) * 0.1;
        const dz = (p[3] - p[1]) * 0.1;
        const l = Math.hypot(dx, dz) || 1;
        const hit = findOverlapLeg(sx, sz, dx / l, dz / l, true);
        if (hit && trimRunEnd(seg, true, hit.leg, hit.trimM) && !seg.consumed) {
          seg.startJunction = hit.junction;
          seg.startLeg = hit.leg;
        }
      }
    }

    if (!seg.consumed && !seg.endJunction) {
      const p2 = seg.road.ptsDm;
      const m2 = Math.floor(p2.length / 2);
      if (m2 >= 2) {
        const ex = p2[(m2 - 1) * 2] * 0.1;
        const ez = p2[(m2 - 1) * 2 + 1] * 0.1;
        if (isOnTileBorder(ex, ez)) {
          const dx = (p2[(m2 - 1) * 2] - p2[(m2 - 2) * 2]) * 0.1;
          const dz = (p2[(m2 - 1) * 2 + 1] - p2[(m2 - 2) * 2 + 1]) * 0.1;
          const l = Math.hypot(dx, dz) || 1;
          const hit = findOverlapLeg(ex, ez, dx / l, dz / l, false);
          if (hit && trimRunEnd(seg, false, hit.leg, hit.trimM) && !seg.consumed) {
            seg.endJunction = hit.junction;
            seg.endLeg = hit.leg;
          }
        }
      }
    }
  }
}
