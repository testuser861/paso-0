import ClipperLib from 'clipper-lib';
import * as THREE from 'three';
import type { ConformedRoadProfile } from '../aburraGeometry';
import type { SolvedGroupEdge } from '../bridgeSolver';
import type { CorridorAnalysisResult } from '../roadCorridors';
import type {
  ClippedJunctionPoly,
  ComputedJunction,
  JunctionLeg,
  MinimalRoadProfile,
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
import { PLANTA_SCALE } from './plantaUnificada';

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
    (seg.road.bridge || seg.road.layer === 0) &&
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
        // Never delete a bridge segment as consumed inside a ground junction mouth.
        if (seg.road.bridge) break;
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

// ============================================================================
// Rule 3 (gen 51): Clip junction polygons over lower-level (depressed) roads
// ============================================================================

export interface ClipJunctionsAgainstLowerRoadsOptions {
  /** Minimum vertical clearance (junctionY - lowerRoadY) in meters to trigger clipping. Default 1.5 m. */
  minClearanceM?: number;
  /** World-space road half-widths keyed by OSM ID (max across tile + neighbors for border symmetry). */
  worldRoadHalfWidthByOsm?: ReadonlyMap<number, number>;
  /** Extra half-width padding (m) to avoid hairline coplanar slivers. Default 0.02 m. */
  corridorPadM?: number;
  /** Discard polygons whose area is below this threshold (m²). Default 0.05 m². */
  minPolygonAreaM2?: number;
  /** Skip junctions already promoted to bridge decks over a depressed trench. Default true. */
  skipBridgeDeckJunctions?: boolean;
}

interface ClipperIntPt {
  X: number;
  Y: number;
}

const CLIP_CAP_ARC_STEPS = 4;

function makeSegmentCapsuleMm(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfW: number
): ClipperIntPt[] {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  const ring: ClipperIntPt[] = [];
  if (len < 1e-4) {
    const n = CLIP_CAP_ARC_STEPS * 2;
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      ring.push({
        X: Math.round((ax + Math.cos(ang) * halfW) * PLANTA_SCALE),
        Y: Math.round((az + Math.sin(ang) * halfW) * PLANTA_SCALE),
      });
    }
  } else {
    const ux = dx / len;
    const uz = dz / len;
    const rx = -uz;
    const rz = ux;
    const baseA = Math.atan2(rz, rx);
    // Semicircle around B from +right to -right across +u
    for (let i = 0; i <= CLIP_CAP_ARC_STEPS; i++) {
      const ang = baseA - (i / CLIP_CAP_ARC_STEPS) * Math.PI;
      ring.push({
        X: Math.round((bx + Math.cos(ang) * halfW) * PLANTA_SCALE),
        Y: Math.round((bz + Math.sin(ang) * halfW) * PLANTA_SCALE),
      });
    }
    // Semicircle around A from -right to +right across -u
    for (let i = 0; i <= CLIP_CAP_ARC_STEPS; i++) {
      const ang = baseA + Math.PI - (i / CLIP_CAP_ARC_STEPS) * Math.PI;
      ring.push({
        X: Math.round((ax + Math.cos(ang) * halfW) * PLANTA_SCALE),
        Y: Math.round((az + Math.sin(ang) * halfW) * PLANTA_SCALE),
      });
    }
  }
  if (!ClipperLib.Clipper.Orientation(ring)) {
    ring.reverse();
  }
  return ring;
}

function worldMmPathToLocalRing(
  path: ReadonlyArray<ClipperIntPt>,
  tileCenterX: number,
  tileCenterZ: number
): { x: number[]; z: number[] } {
  const x: number[] = [];
  const z: number[] = [];
  const inv = 1 / PLANTA_SCALE;
  for (let i = 0; i < path.length; i++) {
    const lx = path[i].X * inv - tileCenterX;
    const lz = path[i].Y * inv - tileCenterZ;
    const n = x.length;
    if (n > 0 && Math.hypot(lx - x[n - 1], lz - z[n - 1]) < 0.03) continue;
    x.push(lx);
    z.push(lz);
  }
  while (x.length >= 2 && Math.hypot(x[0] - x[x.length - 1], z[0] - z[z.length - 1]) < 0.03) {
    x.pop();
    z.pop();
  }
  // Remove nearly-collinear vertices (perp dist < 0.03 m) created by unioning ~2 m capsule segments
  let changed = true;
  while (changed && x.length > 3) {
    changed = false;
    for (let i = 0; i < x.length; i++) {
      const prev = (i - 1 + x.length) % x.length;
      const next = (i + 1) % x.length;
      const d = pointToSegDist2D(x[i], z[i], x[prev], z[prev], x[next], z[next]).dist;
      if (d < 0.03) {
        x.splice(i, 1);
        z.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return { x, z };
}

function ringSignedAreaLocal(x: ReadonlyArray<number>, z: ReadonlyArray<number>): number {
  let sum = 0;
  const n = x.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    sum += x[j] * z[i] - x[i] * z[j];
  }
  return 0.5 * sum;
}

function triangulateOuterAndHolesUpward(
  outerX: ReadonlyArray<number>,
  outerZ: ReadonlyArray<number>,
  holes: ReadonlyArray<{ x: number[]; z: number[] }>
): number[] {
  if (outerX.length < 3) return [];
  const contour: THREE.Vector2[] = new Array(outerX.length);
  const allX: number[] = outerX.slice();
  const allZ: number[] = outerZ.slice();
  for (let i = 0; i < outerX.length; i++) {
    contour[i] = new THREE.Vector2(outerX[i], outerZ[i]);
  }
  const holeContours: THREE.Vector2[][] = [];
  for (let h = 0; h < holes.length; h++) {
    const hx = holes[h].x;
    const hz = holes[h].z;
    if (hx.length < 3) continue;
    const hc: THREE.Vector2[] = new Array(hx.length);
    for (let i = 0; i < hx.length; i++) {
      hc[i] = new THREE.Vector2(hx[i], hz[i]);
      allX.push(hx[i]);
      allZ.push(hz[i]);
    }
    holeContours.push(hc);
  }
  const rawTris = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  const triIndices: number[] = [];
  for (let t = 0; t < rawTris.length; t++) {
    const [ia, ib, ic] = rawTris[t];
    if (ia >= allX.length || ib >= allX.length || ic >= allX.length) continue;
    const ny =
      (allZ[ib] - allZ[ia]) * (allX[ic] - allX[ia]) -
      (allX[ib] - allX[ia]) * (allZ[ic] - allZ[ia]);
    if (Math.abs(ny) < 1e-6) continue;
    if (ny >= 0) {
      triIndices.push(ia, ib, ic);
    } else {
      triIndices.push(ia, ic, ib);
    }
  }
  return triIndices;
}

/**
 * Clips every junction polygon (owned and unowned) in world coordinates against lower-level
 * depressed road corridors that pass underneath it (`evalJunctionSurfaceY - roadY > minClearanceM`).
 *
 * - Never clips ground junctions against elevated bridges passing *above* them (`jY - roadY < 0`).
 * - Skips junctions already promoted to `isBridgeDeck` so overpass roundabouts stay whole.
 * - Discards disconnected orphan slivers containing no junction leg cut point.
 * - Records newly created cut edges in `polyEdgeIsCutOverLowerRoad` (never overloading `polyEdgeIsLeg`).
 * - Operates in world integer millimeters (PLANTA_SCALE = 1000) so both tiles across a border agree.
 */
export function clipJunctionsAgainstLowerLevelRoadsExperimental(
  junctions: ReadonlyArray<ComputedJunction>,
  worldDepressedEdgesByOsm: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>,
  tileCenterX: number,
  tileCenterZ: number,
  options?: ClipJunctionsAgainstLowerRoadsOptions
): number {
  if (junctions.length === 0 || worldDepressedEdgesByOsm.size === 0) return 0;
  const minClearanceM = options?.minClearanceM ?? 1.5;
  const corridorPadM = options?.corridorPadM ?? 0.02;
  const minPolyAreaMm2 = (options?.minPolygonAreaM2 ?? 0.05) * PLANTA_SCALE * PLANTA_SCALE;
  const halfWMap = options?.worldRoadHalfWidthByOsm;
  const skipBridgeDeckJunctions = options?.skipBridgeDeckJunctions ?? true;
  const cleanTolMm = 0.05 * PLANTA_SCALE; // 5 cm removes scalloped 2 m capsule seams

  // Flatten edges once for fast bbox rejection
  const flatEdges: Array<{
    edge: SolvedGroupEdge;
    halfW: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }> = [];
  worldDepressedEdgesByOsm.forEach((list) => {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.xs.length < 2) continue;
      const hw = (halfWMap?.get(e.osmId) ?? e.halfW) + corridorPadM;
      let mnX = Infinity;
      let mxX = -Infinity;
      let mnZ = Infinity;
      let mxZ = -Infinity;
      for (let k = 0; k < e.xs.length; k++) {
        const vx = e.xs[k];
        const vz = e.zs[k];
        if (vx < mnX) mnX = vx;
        if (vx > mxX) mxX = vx;
        if (vz < mnZ) mnZ = vz;
        if (vz > mxZ) mxZ = vz;
      }
      flatEdges.push({ edge: e, halfW: hw, minX: mnX - hw, maxX: mxX + hw, minZ: mnZ - hw, maxZ: mxZ + hw });
    }
  });
  if (flatEdges.length === 0) return 0;

  let clippedCount = 0;

  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (skipBridgeDeckJunctions && j.isBridgeDeck) continue;
    if (j.polyX.length < 3) continue;

    // World bbox of the junction polygon
    let jMinX = Infinity;
    let jMaxX = -Infinity;
    let jMinZ = Infinity;
    let jMaxZ = -Infinity;
    for (let i = 0; i < j.polyX.length; i++) {
      const wx = j.polyX[i] + tileCenterX;
      const wz = j.polyZ[i] + tileCenterZ;
      if (wx < jMinX) jMinX = wx;
      if (wx > jMaxX) jMaxX = wx;
      if (wz < jMinZ) jMinZ = wz;
      if (wz > jMaxZ) jMaxZ = wz;
    }

    const clipCapsules: ClipperIntPt[][] = [];
    for (let ei = 0; ei < flatEdges.length; ei++) {
      const fe = flatEdges[ei];
      if (fe.maxX < jMinX || fe.minX > jMaxX || fe.maxZ < jMinZ || fe.minZ > jMaxZ) continue;
      const { edge, halfW } = fe;
      for (let k = 0; k < edge.xs.length - 1; k++) {
        const ax = edge.xs[k];
        const az = edge.zs[k];
        const bx = edge.xs[k + 1];
        const bz = edge.zs[k + 1];
        const sMinX = Math.min(ax, bx) - halfW;
        const sMaxX = Math.max(ax, bx) + halfW;
        const sMinZ = Math.min(az, bz) - halfW;
        const sMaxZ = Math.max(az, bz) + halfW;
        if (sMaxX < jMinX || sMinX > jMaxX || sMaxZ < jMinZ || sMinZ > jMaxZ) continue;

        const mx = 0.5 * (ax + bx);
        const mz = 0.5 * (az + bz);
        const my = 0.5 * (edge.ys[k] + edge.ys[k + 1]);
        const jYM = evalJunctionSurfaceY(j, mx - tileCenterX, mz - tileCenterZ);
        if (jYM - my <= minClearanceM) continue;

        clipCapsules.push(makeSegmentCapsuleMm(ax, az, bx, bz, halfW));
      }
    }

    if (clipCapsules.length === 0) continue;

    // Build subject ring in world integer mm (positive area / CCW in Clipper Orientation)
    const subj: ClipperIntPt[] = j.polyX.map((lx, idx) => ({
      X: Math.round((lx + tileCenterX) * PLANTA_SCALE),
      Y: Math.round((j.polyZ[idx] + tileCenterZ) * PLANTA_SCALE),
    }));
    if (!ClipperLib.Clipper.Orientation(subj)) {
      subj.reverse();
    }
    const origAreaMm2 = Math.abs(ClipperLib.Clipper.Area(subj));
    if (origAreaMm2 < minPolyAreaMm2) continue;

    // Union the lower-level corridor capsules cleanly first
    const clipUnion = new ClipperLib.Clipper();
    clipUnion.AddPaths(clipCapsules, ClipperLib.PolyType.ptSubject, true);
    let unionPaths: ClipperIntPt[][] = [];
    clipUnion.Execute(
      ClipperLib.ClipType.ctUnion,
      unionPaths,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero
    );
    if (unionPaths.length === 0) continue;
    unionPaths = ClipperLib.Clipper.CleanPolygons(unionPaths, cleanTolMm);
    if (unionPaths.length === 0) continue;

    // Subtract lower-level road footprint from junction polygon
    const diff = new ClipperLib.Clipper();
    diff.AddPath(subj, ClipperLib.PolyType.ptSubject, true);
    diff.AddPaths(unionPaths, ClipperLib.PolyType.ptClip, true);
    const polyTree = new ClipperLib.PolyTree();
    diff.Execute(
      ClipperLib.ClipType.ctDifference,
      polyTree,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero
    );

    interface RawPoly {
      outerMm: ClipperIntPt[];
      holesMm: ClipperIntPt[][];
      outerLocal: { x: number[]; z: number[] };
      holesLocal: Array<{ x: number[]; z: number[] }>;
      areaMm2: number;
      worldMinX: number;
      worldMinZ: number;
    }

    const candidates: RawPoly[] = [];
    const walk = (nodes: ClipperLib.PolyNode[]) => {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node.IsHole()) {
          const rawOuter = node.Contour();
          const outerMm = ClipperLib.Clipper.CleanPolygon(rawOuter, cleanTolMm);
          if (outerMm.length >= 3) {
            const outerArea = Math.abs(ClipperLib.Clipper.Area(outerMm));
            const holesMm: ClipperIntPt[][] = [];
            let holeArea = 0;
            const children = node.Childs();
            for (let c = 0; c < children.length; c++) {
              const ch = children[c];
              if (ch.IsHole()) {
                const hc = ClipperLib.Clipper.CleanPolygon(ch.Contour(), cleanTolMm);
                if (hc.length >= 3) {
                  holesMm.push(hc);
                  holeArea += Math.abs(ClipperLib.Clipper.Area(hc));
                  // Nested islands inside holes become separate outer polygons
                  walk(ch.Childs());
                }
              }
            }
            const netArea = outerArea - holeArea;
            if (netArea >= minPolyAreaMm2) {
              let mnX = Infinity;
              let mnZ = Infinity;
              for (let p = 0; p < outerMm.length; p++) {
                if (outerMm[p].X < mnX) mnX = outerMm[p].X;
                if (outerMm[p].Y < mnZ) mnZ = outerMm[p].Y;
              }
              const outerLocal = worldMmPathToLocalRing(outerMm, tileCenterX, tileCenterZ);
              const holesLocal: Array<{ x: number[]; z: number[] }> = [];
              for (let h = 0; h < holesMm.length; h++) {
                const hl = worldMmPathToLocalRing(holesMm[h], tileCenterX, tileCenterZ);
                if (hl.x.length >= 3) holesLocal.push(hl);
              }
              if (outerLocal.x.length >= 3) {
                candidates.push({
                  outerMm,
                  holesMm,
                  outerLocal,
                  holesLocal,
                  areaMm2: netArea,
                  worldMinX: mnX,
                  worldMinZ: mnZ,
                });
              }
            }
          }
        }
      }
    };
    walk(polyTree.Childs());

    // Quick no-op check: if area barely changed (< 0.01 m²) and still 1 poly with 0 holes, leave untouched
    if (candidates.length === 1 && candidates[0].holesLocal.length === 0) {
      if (origAreaMm2 - candidates[0].areaMm2 < 0.01 * PLANTA_SCALE * PLANTA_SCALE) {
        continue;
      }
    }
    if (candidates.length === 0) {
      continue;
    }

    // Keep outer polygon(s) containing at least one junction leg cut point (within 0.5 m of boundary
    // and outside any interior hole). Discard disconnected orphan slivers with no legs.
    const containsPoint = (rp: RawPoly, lx: number, lz: number, tol: number): boolean => {
      const sd = pointToPolygonSignedDistXZ(lx, lz, rp.outerLocal.x, rp.outerLocal.z);
      if (sd > tol) return false;
      for (let h = 0; h < rp.holesLocal.length; h++) {
        const hsd = pointToPolygonSignedDistXZ(lx, lz, rp.holesLocal[h].x, rp.holesLocal[h].z);
        if (hsd < -tol) return false;
      }
      return true;
    };

    let kept = candidates.filter((rp) => {
      for (let li = 0; li < j.legs.length; li++) {
        const leg = j.legs[li];
        if (containsPoint(rp, leg.cutX, leg.cutZ, 0.5)) return true;
      }
      return false;
    });

    if (kept.length === 0) {
      // Fallback: keep polygon containing junction center, else largest polygon
      const byCenter = candidates.filter((rp) => containsPoint(rp, j.centerX, j.centerZ, 0.5));
      if (byCenter.length > 0) {
        kept = byCenter;
      } else {
        candidates.sort((a, b) => b.areaMm2 - a.areaMm2);
        kept = [candidates[0]];
      }
    }

    // Deterministic cross-border ordering
    kept.sort((a, b) => a.worldMinX - b.worldMinX || a.worldMinZ - b.worldMinZ || b.areaMm2 - a.areaMm2);

    // Snapshot original polygon edges so we can preserve leg flags & detect newly cut trench edges
    const origX = j.polyX.slice();
    const origZ = j.polyZ.slice();
    const origLeg = j.polyEdgeIsLeg.slice();
    const origN = origX.length;

    const classifyEdges = (
      ox: ReadonlyArray<number>,
      oz: ReadonlyArray<number>
    ): { polyEdgeIsLeg: boolean[]; polyEdgeIsCutOverLowerRoad: boolean[] } => {
      const n = ox.length;
      const polyEdgeIsLeg: boolean[] = new Array(n);
      const polyEdgeIsCutOverLowerRoad: boolean[] = new Array(n);
      for (let e = 0; e < n; e++) {
        const e1 = (e + 1) % n;
        const mx = 0.5 * (ox[e] + ox[e1]);
        const mz = 0.5 * (oz[e] + oz[e1]);
        let bestD = Infinity;
        let bestWasLeg = false;
        for (let oe = 0; oe < origN; oe++) {
          const oe1 = (oe + 1) % origN;
          const d = pointToSegDist2D(mx, mz, origX[oe], origZ[oe], origX[oe1], origZ[oe1]).dist;
          if (d < bestD) {
            bestD = d;
            bestWasLeg = Boolean(origLeg[oe]);
          }
        }
        // Keep real leg mouth flags strictly separate from newly cut edges facing a lower road.
        const isCut = bestD > 0.08;
        polyEdgeIsLeg[e] = isCut ? false : bestWasLeg;
        polyEdgeIsCutOverLowerRoad[e] = isCut;
      }
      return { polyEdgeIsLeg, polyEdgeIsCutOverLowerRoad };
    };

    const builtPolys: ClippedJunctionPoly[] = [];
    for (let k = 0; k < kept.length; k++) {
      const rp = kept[k];
      // Ensure consistent CCW orientation for outer ring and opposite for holes
      const ox = rp.outerLocal.x.slice();
      const oz = rp.outerLocal.z.slice();
      if (ringSignedAreaLocal(ox, oz) < 0) {
        ox.reverse();
        oz.reverse();
      }
      const holes: Array<{ x: number[]; z: number[] }> = [];
      const cutOverLowerRoadHoleEdges: boolean[][] = [];
      for (let h = 0; h < rp.holesLocal.length; h++) {
        const hx = rp.holesLocal[h].x.slice();
        const hz = rp.holesLocal[h].z.slice();
        if (ringSignedAreaLocal(hx, hz) > 0) {
          hx.reverse();
          hz.reverse();
        }
        holes.push({ x: hx, z: hz });
        cutOverLowerRoadHoleEdges.push(new Array(hx.length).fill(true));
      }
      const { polyEdgeIsLeg, polyEdgeIsCutOverLowerRoad } = classifyEdges(ox, oz);
      const triIndices = triangulateOuterAndHolesUpward(ox, oz, holes);
      if (triIndices.length < 3) continue;
      builtPolys.push({
        polyX: ox,
        polyZ: oz,
        polyEdgeIsLeg,
        polyEdgeIsCutOverLowerRoad,
        ...(holes.length > 0 ? { holes, cutOverLowerRoadHoleEdges } : {}),
        triIndices,
      });
    }

    if (builtPolys.length === 0) continue;

    const primary = builtPolys[0];
    const extras = builtPolys.slice(1);
    const mutableJ = j as {
      polyX: number[];
      polyZ: number[];
      polyEdgeIsLeg: boolean[];
      polyEdgeIsCutOverLowerRoad?: boolean[];
      cutOverLowerRoadHoleEdges?: boolean[][];
      triIndices: number[];
      clippedHoles?: Array<{ x: number[]; z: number[] }>;
      clippedTriIndices?: number[];
      extraClippedPolys?: ClippedJunctionPoly[];
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
    };

    mutableJ.polyX = primary.polyX;
    mutableJ.polyZ = primary.polyZ;
    mutableJ.polyEdgeIsLeg = primary.polyEdgeIsLeg;
    mutableJ.polyEdgeIsCutOverLowerRoad = primary.polyEdgeIsCutOverLowerRoad;
    if (primary.holes && primary.holes.length > 0) {
      mutableJ.triIndices = [];
      mutableJ.clippedHoles = primary.holes;
      mutableJ.cutOverLowerRoadHoleEdges = primary.cutOverLowerRoadHoleEdges;
      mutableJ.clippedTriIndices = primary.triIndices;
    } else {
      mutableJ.triIndices = primary.triIndices;
      mutableJ.clippedHoles = undefined;
      mutableJ.cutOverLowerRoadHoleEdges = undefined;
      mutableJ.clippedTriIndices = undefined;
    }
    mutableJ.extraClippedPolys = extras.length > 0 ? extras : undefined;

    let mnX = Infinity;
    let mxX = -Infinity;
    let mnZ = Infinity;
    let mxZ = -Infinity;
    for (let k = 0; k < builtPolys.length; k++) {
      const bp = builtPolys[k];
      for (let i = 0; i < bp.polyX.length; i++) {
        if (bp.polyX[i] < mnX) mnX = bp.polyX[i];
        if (bp.polyX[i] > mxX) mxX = bp.polyX[i];
        if (bp.polyZ[i] < mnZ) mnZ = bp.polyZ[i];
        if (bp.polyZ[i] > mxZ) mxZ = bp.polyZ[i];
      }
    }
    mutableJ.minX = mnX;
    mutableJ.maxX = mxX;
    mutableJ.minZ = mnZ;
    mutableJ.maxZ = mxZ;
    clippedCount++;
  }

  return clippedCount;
}

/**
 * Aligns road endpoints bound to clipped junctions so no exposed asphalt gap opens
 * between a road leg and the clipped junction polygon edge.
 *
 * Strictly experimental and general: only adjusts endpoints bound directly (`virtualDist === 0`)
 * to a junction that carries clipped cut edges (`polyEdgeIsCutOverLowerRoad`, `clippedHoles`,
 * or `extraClippedPolys`). Never moves endpoints over a lower-level road when already covered.
 */
export function reconcileLegEndpointsWithClippedJunctionsExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  junctions: ReadonlyArray<ComputedJunction>,
  recomputeNormals?: (p: ConformedRoadProfile) => void,
  skipProfiles?: ReadonlySet<number>,
  maxSnapDistM = 6.5
): number {
  if (profiles.length === 0 || junctions.length === 0) return 0;

  const isClippedJunction = (j: ComputedJunction): boolean => {
    if (j.clippedHoles && j.clippedHoles.length > 0) return true;
    if (j.extraClippedPolys && j.extraClippedPolys.length > 0) return true;
    if (j.polyEdgeIsCutOverLowerRoad && j.polyEdgeIsCutOverLowerRoad.some(Boolean)) return true;
    return false;
  };

  const closestPointOnJunctionBoundary = (
    j: ComputedJunction,
    px: number,
    pz: number
  ): { x: number; z: number; dist: number; inside: boolean } => {
    const pieces: Array<{ ox: ReadonlyArray<number>; oz: ReadonlyArray<number>; holes?: ReadonlyArray<{ x: number[]; z: number[] }> }> = [
      { ox: j.polyX, oz: j.polyZ, holes: j.clippedHoles },
    ];
    if (j.extraClippedPolys) {
      for (let i = 0; i < j.extraClippedPolys.length; i++) {
        const ep = j.extraClippedPolys[i];
        pieces.push({ ox: ep.polyX, oz: ep.polyZ, holes: ep.holes });
      }
    }
    let inside = false;
    let bestD = Infinity;
    let bestX = px;
    let bestZ = pz;
    for (let pi = 0; pi < pieces.length; pi++) {
      const pc = pieces[pi];
      const sd = pointToPolygonSignedDistXZ(px, pz, pc.ox, pc.oz);
      let inPiece = sd <= 0.05;
      if (inPiece && pc.holes) {
        for (let hi = 0; hi < pc.holes.length; hi++) {
          const hsd = pointToPolygonSignedDistXZ(px, pz, pc.holes[hi].x, pc.holes[hi].z);
          if (hsd < -0.05) {
            inPiece = false;
            break;
          }
        }
      }
      if (inPiece) inside = true;
      const n = pc.ox.length;
      for (let e = 0; e < n; e++) {
        const e1 = (e + 1) % n;
        const r = pointToSegDist2D(px, pz, pc.ox[e], pc.oz[e], pc.ox[e1], pc.oz[e1]);
        if (r.dist < bestD) {
          bestD = r.dist;
          bestX = r.qx;
          bestZ = r.qz;
        }
      }
      if (pc.holes) {
        for (let hi = 0; hi < pc.holes.length; hi++) {
          const hx = pc.holes[hi].x;
          const hz = pc.holes[hi].z;
          for (let e = 0; e < hx.length; e++) {
            const e1 = (e + 1) % hx.length;
            const r = pointToSegDist2D(px, pz, hx[e], hz[e], hx[e1], hz[e1]);
            if (r.dist < bestD) {
              bestD = r.dist;
              bestX = r.qx;
              bestZ = r.qz;
            }
          }
        }
      }
    }
    return { x: bestX, z: bestZ, dist: bestD, inside };
  };

  let adjusted = 0;
  for (let pi = 0; pi < profiles.length; pi++) {
    if (skipProfiles && skipProfiles.has(pi)) continue;
    const p = profiles[pi];
    const b = bindings[pi];
    if (!p || !b || p.count < 2) continue;

    let touched = false;
    const tryEnd = (atStart: boolean) => {
      const j = atStart ? b.startJunction : b.endJunction;
      const vDist = atStart ? (b.startVirtualDistM ?? 0) : (b.endVirtualDistM ?? 0);
      if (!j || vDist > 0 || !isClippedJunction(j)) return;

      const idx = atStart ? 0 : p.count - 1;
      const px = p.xs[idx];
      const pz = p.zs[idx];
      const res = closestPointOnJunctionBoundary(j, px, pz);
      if (res.inside || res.dist <= 0.05 || res.dist > maxSnapDistM) return;

      // Move the endpoint to sit cleanly flush (5 cm overlap) with the clipped junction edge
      // and align Y to the junction surface plane at the snapped contact point.
      const dx = res.x - px;
      const dz = res.z - pz;
      const dLen = Math.hypot(dx, dz) || 1;
      const nx = res.x + (dx / dLen) * 0.05;
      const nz = res.z + (dz / dLen) * 0.05;
      const targetY = evalJunctionSurfaceY(j, nx, nz);
      const dy = targetY - p.ys[idx];

      const xs = p.xs as Float32Array;
      const zs = p.zs as Float32Array;
      const ys = p.ys as Float32Array;
      const leftYs = p.leftYs as Float32Array;
      const rightYs = p.rightYs as Float32Array;
      xs[idx] = nx;
      zs[idx] = nz;
      ys[idx] = targetY;
      leftYs[idx] += dy;
      rightYs[idx] += dy;
      touched = true;
    };

    tryEnd(true);
    tryEnd(false);

    if (touched) {
      // Update cumulative arc lengths so UVs stay clean
      const dists = p.dists as Float32Array;
      dists[0] = 0;
      for (let k = 1; k < p.count; k++) {
        dists[k] = dists[k - 1] + Math.hypot(p.xs[k] - p.xs[k - 1], p.zs[k] - p.zs[k - 1]);
      }
      recomputeNormals?.(p);
      adjusted++;
    }
  }
  return adjusted;
}

export interface HarmonizeTightJunctionClustersOptions {
  /** Max clear span length (m) of a connecting vehicular road segment to link two junctions. Default 16 m. */
  maxConnectorLenM?: number;
  /** Max global-graph centerline path length (m) between linked junctions when globalGraph is supplied. Default 28 m. */
  maxGraphPathLenM?: number;
  /** Max center-to-center distance (m) between linked junctions. Default 38 m. */
  maxCenterDistM?: number;
  /** Max allowed |dY| (m) between linked junctions to avoid merging grade-separated levels. Default 6.5 m. */
  maxPairDyM?: number;
  /** Max slope magnitude of the harmonized cluster plane (rise/run). Default 0.14 (14%). */
  maxClusterSlope?: number;
  /** Trigger harmonization only if a connector leg-cut slope exceeds this threshold. Default 0.16 (16%). */
  triggerLegSlope?: number;
  /** Trigger harmonization if any linked pair's center-to-center slope exceeds this threshold. Default 0.14 (14%). */
  triggerCenterSlope?: number;
  /** Blend weight [0..1] toward raw terrain height (defaults to 1.0 when globalGraph is supplied for exact border symmetry, 0.65 otherwise). */
  rawHeightWeight?: number;
  /** Max allowed vertical shift (m) of any junction from its anchor (rawY with globalGraph, origY otherwise). Default 4.5 m with globalGraph, 3.5 m otherwise. */
  maxShiftFromOrigM?: number;
  /** Max number of junctions harmonized onto a single shared plane. Larger components use gradient relaxation. Default 14. */
  maxSinglePlaneNodes?: number;
  /** Immutable global road graph for 100% tile-independent cluster topology across tile borders. */
  globalGraph?: DecodedGraphBin | null;
  /** Tile center XZ used to convert world coordinates to local coordinates for sampleRawH. */
  tileCenterX?: number;
  tileCenterZ?: number;
  /** Current tile + neighbor RenderRoads used to disqualify bridge/tunnel/non-zero-layer junctions symmetrically across borders. */
  gradeSepRoadSources?: ReadonlyArray<{
    centerX: number;
    centerZ: number;
    renderRoads: ReadonlyArray<RenderRoad>;
  }>;
}

function solveWeightedPlane3x3(
  pts: ReadonlyArray<{ wx: number; wz: number; y: number; w: number }>,
  maxSlope: number
): { cx: number; cz: number; a: number; bx: number; bz: number } {
  let wSum = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < pts.length; i++) {
    const w = pts[i].w;
    wSum += w;
    cx += pts[i].wx * w;
    cz += pts[i].wz * w;
  }
  if (wSum <= 1e-9) return { cx: 0, cz: 0, a: 0, bx: 0, bz: 0 };
  cx /= wSum;
  cz /= wSum;

  let Sxx = 0;
  let Sxz = 0;
  let Szz = 0;
  let Sx = 0;
  let Sz = 0;
  let Sxy = 0;
  let Szy = 0;
  let Sy = 0;
  for (let i = 0; i < pts.length; i++) {
    const w = pts[i].w;
    const dx = pts[i].wx - cx;
    const dz = pts[i].wz - cz;
    const y = pts[i].y;
    Sxx += w * dx * dx;
    Sxz += w * dx * dz;
    Szz += w * dz * dz;
    Sx += w * dx;
    Sz += w * dz;
    Sxy += w * dx * y;
    Szy += w * dz * y;
    Sy += w * y;
  }

  let a = Sy / wSum;
  let bx = 0;
  let bz = 0;

  if (pts.length >= 3) {
    const M = [
      [wSum, Sx, Sz],
      [Sx, Sxx + 1e-4, Sxz],
      [Sz, Sxz, Szz + 1e-4],
    ];
    const rhs = [Sy, Sxy, Szy];
    let singular = false;
    for (let i = 0; i < 3; i++) {
      let piv = i;
      for (let r = i + 1; r < 3; r++) {
        if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
      }
      if (Math.abs(M[piv][i]) < 1e-7) {
        singular = true;
        break;
      }
      if (piv !== i) {
        const tmpR = M[i];
        M[i] = M[piv];
        M[piv] = tmpR;
        const tmpB = rhs[i];
        rhs[i] = rhs[piv];
        rhs[piv] = tmpB;
      }
      for (let r = i + 1; r < 3; r++) {
        const f = M[r][i] / M[i][i];
        for (let c = i; c < 3; c++) M[r][c] -= f * M[i][c];
        rhs[r] -= f * rhs[i];
      }
    }
    if (!singular) {
      const sol = [0, 0, 0];
      for (let i = 2; i >= 0; i--) {
        let s = rhs[i];
        for (let c = i + 1; c < 3; c++) s -= M[i][c] * sol[c];
        sol[i] = s / M[i][i];
      }
      if (Number.isFinite(sol[0]) && Number.isFinite(sol[1]) && Number.isFinite(sol[2])) {
        a = sol[0];
        bx = sol[1];
        bz = sol[2];
      }
    }
  } else if (pts.length === 2) {
    const dx = pts[1].wx - pts[0].wx;
    const dz = pts[1].wz - pts[0].wz;
    const d2 = dx * dx + dz * dz;
    if (d2 > 1e-4) {
      const dy = pts[1].y - pts[0].y;
      bx = (dy * dx) / d2;
      bz = (dy * dz) / d2;
    }
  }

  const mag = Math.hypot(bx, bz);
  if (mag > maxSlope && mag > 1e-9) {
    const scale = maxSlope / mag;
    bx *= scale;
    bz *= scale;
    let rSum = 0;
    for (let i = 0; i < pts.length; i++) {
      const w = pts[i].w;
      rSum += w * (pts[i].y - bx * (pts[i].wx - cx) - bz * (pts[i].wz - cz));
    }
    a = rSum / wSum;
  }

  return { cx, cz, a, bx, bz };
}

/**
 * Harmonizes tightly-coupled at-grade vehicular junction clusters whose independently
 * smoothed heights or tilted planes create excessive connector ramps (e.g., divided-avenue
 * intersection complexes next to steep embankments where isotropic terrain smoothing bleeds
 * the lower ravine into only one side of the intersection).
 *
 * - Strictly experimental-only (`useExp`), zero hardcoded IDs or coordinates.
 * - Order-independent and world-canonical: when `globalGraph` is supplied, cluster edges,
 *   triggers, fitted planes, and clamps are computed from global topology + neighbor-backed
 *   raw DEM heights so adjacent tiles sharing junctions agree identically across borders.
 * - Never touches bridges, tunnels, non-zero layers, or already-smooth intersections.
 */
export function harmonizeTightAtGradeJunctionClustersExperimental(
  junctions: ReadonlyArray<ComputedJunction>,
  profiles: ReadonlyArray<MinimalRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  sampleRawH: (lx: number, lz: number) => number,
  yOffsetM: number,
  options?: HarmonizeTightJunctionClustersOptions
): { clusterCount: number; adjustedJunctions: number } {
  const globalGraph = options?.globalGraph ?? null;
  const useGlobal = Boolean(globalGraph && globalGraph.nodeCount > 0);
  const maxConnectorLenM = options?.maxConnectorLenM ?? 16.0;
  const maxGraphPathLenM = options?.maxGraphPathLenM ?? 28.0;
  const maxCenterDistM = options?.maxCenterDistM ?? 38.0;
  const maxPairDyM = options?.maxPairDyM ?? 6.5;
  const maxClusterSlope = options?.maxClusterSlope ?? 0.14;
  const triggerLegSlope = options?.triggerLegSlope ?? 0.16;
  const triggerCenterSlope = options?.triggerCenterSlope ?? 0.14;
  const rawHeightWeight = Math.max(
    0,
    Math.min(1, options?.rawHeightWeight ?? (useGlobal ? 1.0 : 0.65))
  );
  const maxShift = options?.maxShiftFromOrigM ?? (useGlobal ? 4.5 : 3.5);
  const maxSinglePlaneNodes = options?.maxSinglePlaneNodes ?? 14;
  const tileCenterX = options?.tileCenterX ?? 0;
  const tileCenterZ = options?.tileCenterZ ?? 0;

  const jById = new Map<string, ComputedJunction>();
  const nodeToJ = new Map<number, ComputedJunction>();
  const disqualified = new Set<string>();
  const rawYById = new Map<string, number>();

  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    jById.set(j.id, j);
    if (j.isBridgeDeck) disqualified.add(j.id);
    for (let k = 0; k < j.nodeIds.length; k++) {
      nodeToJ.set(j.nodeIds[k], j);
    }
    const lx = useGlobal && options?.tileCenterX !== undefined ? j.worldCenterX - tileCenterX : j.centerX;
    const lz = useGlobal && options?.tileCenterZ !== undefined ? j.worldCenterZ - tileCenterZ : j.centerZ;
    const raw = sampleRawH(lx, lz);
    rawYById.set(j.id, Number.isFinite(raw) ? raw + yOffsetM : j.surfaceY);
  }

  // Disqualify any junction incident to (or right beside) a bridge, tunnel, or non-zero-layer vehicular run
  // so bridge/tunnel approach abutments stay flush and never shift relative to their deck.
  if (useGlobal && options?.gradeSepRoadSources && options.gradeSepRoadSources.length > 0) {
    const cell = 8.0;
    const gradeSepBuckets = new Map<number, Array<{ wx: number; wz: number }>>();
    for (let s = 0; s < options.gradeSepRoadSources.length; s++) {
      const src = options.gradeSepRoadSources[s];
      const roads = src.renderRoads;
      for (let i = 0; i < roads.length; i++) {
        const r = roads[i];
        if (r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        if (!r.bridge && !r.tunnel && (r.layer ?? 0) === 0) continue;
        const pts = r.ptsDm;
        const n = Math.floor(pts.length / 2);
        for (let k = 0; k < n; k++) {
          const wx = pts[k * 2] * 0.1 + src.centerX;
          const wz = pts[k * 2 + 1] * 0.1 + src.centerZ;
          const key = (Math.floor(wx / cell) + 65536) * 131072 + (Math.floor(wz / cell) + 65536);
          let b = gradeSepBuckets.get(key);
          if (!b) {
            b = [];
            gradeSepBuckets.set(key, b);
          }
          b.push({ wx, wz });
        }
      }
    }
    if (gradeSepBuckets.size > 0 && globalGraph) {
      const nearGradeSep = (wx: number, wz: number): boolean => {
        const bx = Math.floor(wx / cell);
        const bz = Math.floor(wz / cell);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            const list = gradeSepBuckets.get((bx + dx + 65536) * 131072 + (bz + dz + 65536));
            if (!list) continue;
            for (let m = 0; m < list.length; m++) {
              if (Math.hypot(wx - list[m].wx, wz - list[m].wz) < 8.0) return true;
            }
          }
        }
        return false;
      };
      for (let i = 0; i < junctions.length; i++) {
        const j = junctions[i];
        if (disqualified.has(j.id)) continue;
        if (nearGradeSep(j.worldCenterX, j.worldCenterZ)) {
          disqualified.add(j.id);
          continue;
        }
        for (let k = 0; k < j.nodeIds.length; k++) {
          const nid = j.nodeIds[k];
          if (nearGradeSep(globalGraph.x[nid], globalGraph.z[nid])) {
            disqualified.add(j.id);
            break;
          }
        }
      }
    }
  } else {
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      const b = bindings[i];
      if (!p || !b) continue;
      const isGradeSep = Boolean(p.isBridge || p.road.bridge || p.road.tunnel || (p.road.layer ?? 0) !== 0);
      if (isGradeSep && p.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS) {
        if (b.startJunction) disqualified.add(b.startJunction.id);
        if (b.endJunction) disqualified.add(b.endJunction.id);
      }
    }
  }

  interface ShortEdge {
    a: ComputedJunction;
    b: ComputedJunction;
    legAX: number;
    legAZ: number;
    legBX: number;
    legBZ: number;
    len: number;
    cDist: number;
  }

  const edges: ShortEdge[] = [];
  const adj = new Map<string, ShortEdge[]>();
  const addAdj = (id: string, e: ShortEdge) => {
    let list = adj.get(id);
    if (!list) {
      list = [];
      adj.set(id, list);
    }
    list.push(e);
  };

  if (useGlobal && globalGraph) {
    const bestEdgeByPair = new Map<string, ShortEdge>();
    const findLegTrim = (j: ComputedJunction, fromNode: number, dirX: number, dirZ: number): number => {
      let bestTrim = 0;
      let bestDot = 0.5;
      for (let k = 0; k < j.legs.length; k++) {
        const l = j.legs[k];
        if (l.fromNode === fromNode) {
          const d = l.dirX * dirX + l.dirZ * dirZ;
          if (d > bestDot) {
            bestDot = d;
            bestTrim = l.trimDistM;
          }
        }
      }
      return bestTrim;
    };

    const maxSteps = 24;
    for (let i = 0; i < junctions.length; i++) {
      const sj = junctions[i];
      if (disqualified.has(sj.id)) continue;
      const rawA = rawYById.get(sj.id)!;
      for (let sni = 0; sni < sj.nodeIds.length; sni++) {
        const startNode = sj.nodeIds[sni];
        const o0 = globalGraph.offsets[startNode];
        const o1 = globalGraph.offsets[startNode + 1];
        for (let ei = o0; ei < o1; ei++) {
          if (globalGraph.roadClass[ei] > MAX_VEHICULAR_ROAD_CLASS) continue;
          let prev = startNode;
          let cur = globalGraph.neighbors[ei];
          const firstDx = globalGraph.x[cur] - globalGraph.x[startNode];
          const firstDz = globalGraph.z[cur] - globalGraph.z[startNode];
          const firstLen = Math.hypot(firstDx, firstDz);
          if (firstLen < 1e-4) continue;
          let pathLen = firstLen;
          let steps = 1;
          let prevDirX = firstDx / firstLen;
          let prevDirZ = firstDz / firstLen;
          let lastDirX = prevDirX;
          let lastDirZ = prevDirZ;
          let aborted = false;

          while (!nodeToJ.has(cur) && steps < maxSteps && pathLen <= maxCenterDistM) {
            const s0 = globalGraph.offsets[cur];
            const s1 = globalGraph.offsets[cur + 1];
            let next = -1;
            let vehCount = 0;
            for (let k = s0; k < s1; k++) {
              if (globalGraph.roadClass[k] > MAX_VEHICULAR_ROAD_CLASS) continue;
              const nb = globalGraph.neighbors[k];
              if (nb === prev) continue;
              vehCount++;
              next = nb;
            }
            // Stop at unclustered vehicular forks to avoid jumping over unrelated intersections
            if (next < 0 || vehCount > 1) {
              aborted = true;
              break;
            }
            const sx = globalGraph.x[next] - globalGraph.x[cur];
            const sz = globalGraph.z[next] - globalGraph.z[cur];
            const sl = Math.hypot(sx, sz);
            if (sl > 1e-4) {
              lastDirX = sx / sl;
              lastDirZ = sz / sl;
            }
            pathLen += sl;
            prev = cur;
            cur = next;
            steps++;
          }
          if (aborted) continue;
          const ej = nodeToJ.get(cur);
          if (!ej || ej.id === sj.id || disqualified.has(ej.id)) continue;
          const wxA = sj.worldCenterX ?? sj.centerX;
          const wzA = sj.worldCenterZ ?? sj.centerZ;
          const wxB = ej.worldCenterX ?? ej.centerX;
          const wzB = ej.worldCenterZ ?? ej.centerZ;
          const cDist = Math.hypot(wxB - wxA, wzB - wzA);
          if (cDist > maxCenterDistM || cDist < 0.25) continue;
          const rawB = rawYById.get(ej.id)!;
          if (Math.abs(rawB - rawA) > maxPairDyM + 1.5) continue;

          const trimA = findLegTrim(sj, startNode, prevDirX, prevDirZ);
          const trimB = findLegTrim(ej, cur, -lastDirX, -lastDirZ);
          const clearSpan = Math.max(0.5, pathLen - trimA - trimB);
          if (pathLen > maxGraphPathLenM && !(pathLen <= maxCenterDistM && clearSpan <= maxConnectorLenM)) {
            continue;
          }

          const pairKey = sj.id < ej.id ? `${sj.id}|${ej.id}` : `${ej.id}|${sj.id}`;
          const prevBest = bestEdgeByPair.get(pairKey);
          if (prevBest && prevBest.len <= clearSpan) continue;
          const edge: ShortEdge = {
            a: sj.id < ej.id ? sj : ej,
            b: sj.id < ej.id ? ej : sj,
            legAX: sj.id < ej.id ? sj.centerX : ej.centerX,
            legAZ: sj.id < ej.id ? sj.centerZ : ej.centerZ,
            legBX: sj.id < ej.id ? ej.centerX : sj.centerX,
            legBZ: sj.id < ej.id ? ej.centerZ : sj.centerZ,
            len: clearSpan,
            cDist,
          };
          bestEdgeByPair.set(pairKey, edge);
        }
      }
    }

    const sortedPairKeys = Array.from(bestEdgeByPair.keys()).sort();
    for (let i = 0; i < sortedPairKeys.length; i++) {
      const e = bestEdgeByPair.get(sortedPairKeys[i])!;
      edges.push(e);
      addAdj(e.a.id, e);
      addAdj(e.b.id, e);
    }
  } else {
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      const b = bindings[i];
      if (!p || !b || p.count < 2) continue;
      if (p.isBridge || p.road.bridge || p.road.tunnel || (p.road.layer ?? 0) !== 0) continue;
      if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const sj = b.startJunction;
      const ej = b.endJunction;
      const sl = b.startLeg;
      const el = b.endLeg;
      if (!sj || !ej || !sl || !el || sj.id === ej.id) continue;
      if (disqualified.has(sj.id) || disqualified.has(ej.id)) continue;
      const len = p.dists[p.count - 1];
      if (len > maxConnectorLenM) continue;
      const wxA = sj.worldCenterX ?? sj.centerX;
      const wzA = sj.worldCenterZ ?? sj.centerZ;
      const wxB = ej.worldCenterX ?? ej.centerX;
      const wzB = ej.worldCenterZ ?? ej.centerZ;
      const cDist = Math.hypot(wxB - wxA, wzB - wzA);
      if (cDist > maxCenterDistM || cDist < 0.25) continue;
      if (Math.abs(ej.surfaceY - sj.surfaceY) > maxPairDyM) continue;
      const edge: ShortEdge = {
        a: sj,
        b: ej,
        legAX: sl.cutX,
        legAZ: sl.cutZ,
        legBX: el.cutX,
        legBZ: el.cutZ,
        len,
        cDist,
      };
      edges.push(edge);
      addAdj(sj.id, edge);
      addAdj(ej.id, edge);
    }
  }

  if (edges.length === 0) return { clusterCount: 0, adjustedJunctions: 0 };

  const visited = new Set<string>();
  const sortedNodeIds = Array.from(adj.keys()).sort();
  let clusterCount = 0;
  let adjustedJunctions = 0;

  for (let si = 0; si < sortedNodeIds.length; si++) {
    const startId = sortedNodeIds[si];
    if (visited.has(startId)) continue;
    const compIds: string[] = [];
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      compIds.push(cur);
      const list = adj.get(cur) || [];
      for (let k = 0; k < list.length; k++) {
        const nbId = list[k].a.id === cur ? list[k].b.id : list[k].a.id;
        if (!visited.has(nbId)) {
          visited.add(nbId);
          queue.push(nbId);
        }
      }
    }
    if (compIds.length < 2) continue;

    // Collect unique edges inside this component and check if harmonization is needed
    const compSet = new Set(compIds);
    const compEdges: ShortEdge[] = [];
    let needsHarmonize = false;
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      if (!compSet.has(e.a.id) || !compSet.has(e.b.id)) continue;
      compEdges.push(e);
      if (useGlobal) {
        const rawA = rawYById.get(e.a.id)!;
        const rawB = rawYById.get(e.b.id)!;
        const rawCenterSlope = Math.abs(rawB - rawA) / Math.max(1.0, e.cDist);
        if (rawCenterSlope > triggerCenterSlope) {
          needsHarmonize = true;
        }
      } else {
        const ya = evalJunctionSurfaceY(e.a, e.legAX, e.legAZ);
        const yb = evalJunctionSurfaceY(e.b, e.legBX, e.legBZ);
        const legSlope = Math.abs(yb - ya) / Math.max(0.5, e.len);
        const centerSlope = Math.abs(e.b.surfaceY - e.a.surfaceY) / Math.max(1.0, e.cDist);
        if (legSlope > triggerLegSlope || centerSlope > triggerCenterSlope) {
          needsHarmonize = true;
        }
      }
    }
    if (!needsHarmonize) continue;

    compIds.sort();
    clusterCount++;

    if (compIds.length <= maxSinglePlaneNodes) {
      const pts: Array<{ wx: number; wz: number; y: number; w: number }> = [];
      for (let k = 0; k < compIds.length; k++) {
        const j = jById.get(compIds[k])!;
        const wx = j.worldCenterX ?? j.centerX;
        const wz = j.worldCenterZ ?? j.centerZ;
        const rawY = rawYById.get(j.id)!;
        const targetY = rawY * rawHeightWeight + j.surfaceY * (1 - rawHeightWeight);
        const w = Math.max(1, j.legs.length);
        pts.push({ wx, wz, y: targetY, w });
      }
      const plane = solveWeightedPlane3x3(pts, maxClusterSlope);
      for (let k = 0; k < compIds.length; k++) {
        const j = jById.get(compIds[k])! as {
          id: string;
          surfaceY: number;
          planeSlopeX: number;
          planeSlopeZ: number;
          worldCenterX?: number;
          worldCenterZ?: number;
          centerX: number;
          centerZ: number;
        };
        const wx = j.worldCenterX ?? j.centerX;
        const wz = j.worldCenterZ ?? j.centerZ;
        const fittedY = plane.a + plane.bx * (wx - plane.cx) + plane.bz * (wz - plane.cz);
        const anchorY = useGlobal ? rawYById.get(j.id)! : j.surfaceY;
        const clampedY = Math.max(
          anchorY - maxShift,
          Math.min(anchorY + maxShift, fittedY)
        );
        if (
          Math.abs(clampedY - j.surfaceY) > 1e-3 ||
          Math.abs(plane.bx - j.planeSlopeX) > 1e-3 ||
          Math.abs(plane.bz - j.planeSlopeZ) > 1e-3
        ) {
          j.surfaceY = clampedY;
          j.planeSlopeX = plane.bx;
          j.planeSlopeZ = plane.bz;
          adjustedJunctions++;
        }
      }
    } else {
      // Large interconnected district: order-independent Jacobi gradient relaxation + local plane refit
      const yMap = new Map<string, number>();
      const anchorMap = new Map<string, number>();
      const targetMap = new Map<string, number>();
      for (let k = 0; k < compIds.length; k++) {
        const j = jById.get(compIds[k])!;
        const rawY = rawYById.get(j.id)!;
        const anchorY = useGlobal ? rawY : j.surfaceY;
        const targetY = rawY * rawHeightWeight + j.surfaceY * (1 - rawHeightWeight);
        yMap.set(j.id, anchorY);
        anchorMap.set(j.id, anchorY);
        targetMap.set(j.id, targetY);
      }
      for (let iter = 0; iter < 40; iter++) {
        const delta = new Map<string, number>();
        const cnt = new Map<string, number>();
        for (let k = 0; k < compEdges.length; k++) {
          const e = compEdges[k];
          const ya = yMap.get(e.a.id)!;
          const yb = yMap.get(e.b.id)!;
          const dy = yb - ya;
          const maxDy = e.cDist * maxClusterSlope;
          if (Math.abs(dy) > maxDy) {
            const corr = (Math.abs(dy) - maxDy) * 0.45 * Math.sign(dy);
            delta.set(e.a.id, (delta.get(e.a.id) ?? 0) + corr);
            cnt.set(e.a.id, (cnt.get(e.a.id) ?? 0) + 1);
            delta.set(e.b.id, (delta.get(e.b.id) ?? 0) - corr);
            cnt.set(e.b.id, (cnt.get(e.b.id) ?? 0) + 1);
          }
        }
        delta.forEach((dSum, id) => {
          const cur = yMap.get(id)!;
          const next = cur + dSum / cnt.get(id)!;
          const anchored = next + (targetMap.get(id)! - next) * 0.04;
          const anchor = anchorMap.get(id)!;
          yMap.set(id, Math.max(anchor - maxShift, Math.min(anchor + maxShift, anchored)));
        });
      }
      for (let k = 0; k < compIds.length; k++) {
        const j = jById.get(compIds[k])! as {
          id: string;
          surfaceY: number;
          planeSlopeX: number;
          planeSlopeZ: number;
          worldCenterX?: number;
          worldCenterZ?: number;
          centerX: number;
          centerZ: number;
        };
        const nbs = adj.get(j.id) || [];
        const localPts: Array<{ wx: number; wz: number; y: number; w: number }> = [
          { wx: j.worldCenterX ?? j.centerX, wz: j.worldCenterZ ?? j.centerZ, y: yMap.get(j.id)!, w: 2 },
        ];
        for (let m = 0; m < nbs.length; m++) {
          const nb = nbs[m].a.id === j.id ? nbs[m].b : nbs[m].a;
          localPts.push({
            wx: nb.worldCenterX ?? nb.centerX,
            wz: nb.worldCenterZ ?? nb.centerZ,
            y: yMap.get(nb.id)!,
            w: 1,
          });
        }
        const plane = solveWeightedPlane3x3(localPts, maxClusterSlope);
        const newY = yMap.get(j.id)!;
        if (
          Math.abs(newY - j.surfaceY) > 1e-3 ||
          Math.abs(plane.bx - j.planeSlopeX) > 1e-3 ||
          Math.abs(plane.bz - j.planeSlopeZ) > 1e-3
        ) {
          j.surfaceY = newY;
          j.planeSlopeX = plane.bx;
          j.planeSlopeZ = plane.bz;
          adjustedJunctions++;
        }
      }
    }
  }

  return { clusterCount, adjustedJunctions };
}

