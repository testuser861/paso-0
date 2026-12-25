import type { ConformedRoadProfile } from './aburraGeometry';
import type { CorridorAnalysisResult } from './roadCorridors';
import type {
  ComputedJunction,
  JunctionLeg,
  ProfileEndpointBinding,
  TileJunctionNetwork,
} from './roadJunctions';
import {
  evalJunctionSurfaceY,
  MAX_VEHICULAR_ROAD_CLASS,
  pointToPolygonSignedDistXZ,
} from './roadJunctions';
import type { DecodedGraphBin, RenderRoad } from './types';

/**
 * Isolated experimental road algorithm module.
 *
 * All rules are general, deterministic, order-independent, and never reference specific OSM IDs.
 * Active ONLY when `experimental: true` is passed from Lab Mode or `tools/red-vial/audit.ts --experimental`.
 * When the flag is off, none of these functions execute and classic geometry remains byte-for-byte identical.
 */

export const EXPERIMENTAL_ACUTE_BIFURCATION_MAX_DEG = 35.0;
export const EXPERIMENTAL_ACUTE_COS_MIN = Math.cos((EXPERIMENTAL_ACUTE_BIFURCATION_MAX_DEG * Math.PI) / 180);
export const EXPERIMENTAL_TRAPPED_SEGMENT_MAX_LEN_M = 20.0;
export const EXPERIMENTAL_DUAL_MIN_SEPARATOR_M = 0.4;
export const EXPERIMENTAL_DUAL_MIN_HALF_W_M = 0.65;
export const EXPERIMENTAL_BORDER_TOL_M = 1.8;
export const EXPERIMENTAL_STRAIGHT_DOT_THRESHOLD = -0.88; // ~<=28° deflection = continuing road
export const EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN = 0.35; // ~>=20° crossing angle for real underpass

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

export interface ExperimentalBridgeCrossingCheck {
  /** True if the candidate ground road genuinely crosses under the bridge deck (not parallel/adjacent). */
  isRealCrossing: boolean;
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

function unitDir2D(dx: number, dz: number): [number, number, number] {
  const l = Math.hypot(dx, dz);
  if (l < 1e-6) return [1, 0, 0];
  return [dx / l, dz / l, l];
}

function pointToSegDist2D(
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

          const reqSep = (ra.widthM + rb.widthM) * 0.5 + EXPERIMENTAL_DUAL_MIN_SEPARATOR_M;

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
 * Rule 4: Trims/extends acute bifurcation legs cleanly to the separation nose where the
 * diverging carriageways stop overlapping, and marks facing interior edges so stray
 * sidewalk wedges are suppressed.
 */
export function applyExperimentalBifurcationTrim(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bifurcations: ReadonlyArray<AcuteBifurcationInfo>,
  corridorInfo: CorridorAnalysisResult,
  markInteriorOnly = false
): number {
  if (bifurcations.length === 0 || profiles.length === 0) return 0;
  let adjusted = 0;

  for (let bi = 0; bi < bifurcations.length; bi++) {
    const bf = bifurcations[bi];
    const [idA, idB] = bf.branchOsmIds;
    const profsA: Array<{ idx: number; p: ConformedRoadProfile; atStart: boolean }> = [];
    const profsB: Array<{ idx: number; p: ConformedRoadProfile; atStart: boolean }> = [];

    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      if (p.isBridge || p.road.tunnel || p.count < 2) continue;
      if (p.road.osmId !== idA && p.road.osmId !== idB) continue;
      const dStart = Math.hypot(p.xs[0] - bf.apexX, p.zs[0] - bf.apexZ);
      const last = p.count - 1;
      const dEnd = Math.hypot(p.xs[last] - bf.apexX, p.zs[last] - bf.apexZ);
      if (Math.min(dStart, dEnd) > bf.noseDistM + 10.0) continue;
      const entry = { idx: i, p, atStart: dStart <= dEnd };
      if (p.road.osmId === idA) profsA.push(entry);
      else profsB.push(entry);
    }

    if (profsA.length === 0 || profsB.length === 0) continue;
    const minDistToNose = (p: ConformedRoadProfile): number => {
      let best = Infinity;
      for (let k = 0; k < p.count; k++) {
        const d = Math.hypot(p.xs[k] - bf.noseX, p.zs[k] - bf.noseZ);
        if (d < best) best = d;
      }
      return best;
    };
    profsA.sort((x, y) => minDistToNose(x.p) - minDistToNose(y.p));
    profsB.sort((x, y) => minDistToNose(x.p) - minDistToNose(y.p));
    const a = profsA[0];
    const b = profsB[0];

    // Along the acute overlap zone (from apex to separation nose), proportionally trim the
    // facing inner edges of both branches AND suppress facing sidewalks/curbs so the split
    // nose reads cleanly without loose asphalt or sidewalk slivers.
    const markAndTrimBranch = (
      selfIdx: number,
      self: ConformedRoadProfile,
      other: ConformedRoadProfile
    ) => {
      let lMask = corridorInfo.leftInterior[selfIdx];
      let rMask = corridorInfo.rightInterior[selfIdx];
      for (let k = 0; k < self.count; k++) {
        const px = self.xs[k];
        const pz = self.zs[k];
        if (Math.hypot(px - bf.apexX, pz - bf.apexZ) > bf.noseDistM + 6.0) continue;

        let bestDist = Infinity;
        let qx = px;
        let qz = pz;
        let otherHalfW = other.halfW;
        for (let s = 0; s < other.count - 1; s++) {
          const hit = pointToSegDist2D(
            px,
            pz,
            other.xs[s],
            other.zs[s],
            other.xs[s + 1],
            other.zs[s + 1]
          );
          if (hit.dist < bestDist) {
            bestDist = hit.dist;
            qx = hit.qx;
            qz = hit.qz;
            otherHalfW = 0.5 * (
              Math.hypot(other.lOffX[s], other.lOffZ[s]) +
              Math.hypot(other.rOffX[s], other.rOffZ[s])
            );
          }
        }
        const sumHalf = self.halfW + otherHalfW;
        if (bestDist >= sumHalf + 0.5) continue;

        const vx = qx - px;
        const vz = qz - pz;
        const facesLeft = vx * self.perpX[k] + vz * self.perpZ[k] >= 0;
        if (facesLeft) {
          const curMag = Math.hypot(self.lOffX[k], self.lOffZ[k]);
          if (bestDist + 0.05 < sumHalf) {
            if (!lMask) {
              lMask = new Uint8Array(self.count);
              corridorInfo.leftInterior[selfIdx] = lMask;
            }
            lMask[k] = 1;
            if (!markInteriorOnly && curMag > 1e-4) {
              const target = Math.max(
                EXPERIMENTAL_DUAL_MIN_HALF_W_M,
                Math.min(curMag, (self.halfW * Math.max(0.4, bestDist)) / Math.max(1e-3, sumHalf) - 0.1)
              );
              if (target < curMag - 0.02) {
                const sc = target / curMag;
                self.lOffX[k] *= sc;
                self.lOffZ[k] *= sc;
                adjusted++;
              }
            }
          }
        } else {
          const curMag = Math.hypot(self.rOffX[k], self.rOffZ[k]);
          if (bestDist + 0.05 < sumHalf) {
            if (!rMask) {
              rMask = new Uint8Array(self.count);
              corridorInfo.rightInterior[selfIdx] = rMask;
            }
            rMask[k] = 1;
            if (!markInteriorOnly && curMag > 1e-4) {
              const target = Math.max(
                EXPERIMENTAL_DUAL_MIN_HALF_W_M,
                Math.min(curMag, (self.halfW * Math.max(0.4, bestDist)) / Math.max(1e-3, sumHalf) - 0.1)
              );
              if (target < curMag - 0.02) {
                const sc = target / curMag;
                self.rOffX[k] *= sc;
                self.rOffZ[k] *= sc;
                adjusted++;
              }
            }
          }
        }
      }
    };

    markAndTrimBranch(a.idx, a.p, b.p);
    markAndTrimBranch(b.idx, b.p, a.p);
  }

  return adjusted;
}

/**
 * Rule 3: Resolves overlapping parallel one-way carriageways (e.g., divided trunk highways
 * whose centerlines sit closer than the sum of their half-widths).
 * Narrowing is symmetric and leaves a minimum separator (`EXPERIMENTAL_DUAL_MIN_SEPARATOR_M`)
 * while marking the facing sides interior so no stray sidewalks/walls appear between them.
 */
export function resolveOverlappingDualCarriageways(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  corridorInfo: CorridorAnalysisResult
): number {
  const n = profiles.length;
  if (n < 2) return 0;

  const minX = new Float32Array(n);
  const maxX = new Float32Array(n);
  const minZ = new Float32Array(n);
  const maxZ = new Float32Array(n);
  const elig = new Uint8Array(n);
  const capL: Array<Float32Array | null> = new Array(n).fill(null);
  const capR: Array<Float32Array | null> = new Array(n).fill(null);
  const origL: Array<Float32Array | null> = new Array(n).fill(null);
  const origR: Array<Float32Array | null> = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.road.roadClass > 2 || p.road.oneway === 0 || p.count < 2) continue;
    elig[i] = 1;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const cl = new Float32Array(p.count);
    const cr = new Float32Array(p.count);
    const ol = new Float32Array(p.count);
    const or = new Float32Array(p.count);
    for (let k = 0; k < p.count; k++) {
      const x = p.xs[k];
      const z = p.zs[k];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      const mL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
      const mR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
      cl[k] = mL;
      cr[k] = mR;
      ol[k] = mL;
      or[k] = mR;
    }
    minX[i] = x0;
    maxX[i] = x1;
    minZ[i] = z0;
    maxZ[i] = z1;
    capL[i] = cl;
    capR[i] = cr;
    origL[i] = ol;
    origR[i] = or;
  }

  const PARALLEL_COS = Math.cos((28 * Math.PI) / 180);

  const narrowOneWay = (i: number, j: number) => {
    const pi = profiles[i];
    const pj = profiles[j];
    const bindI = bindings[i];
    const lockStart = Boolean(bindI?.startJunction && bindI?.startLeg);
    const lockEnd = Boolean(bindI?.endJunction && bindI?.endLeg);
    const cl = capL[i]!;
    const cr = capR[i]!;
    const oLI = origL[i]!;
    const oRI = origR[i]!;
    const oLJ = origL[j]!;
    const oRJ = origR[j]!;

    for (let k = 0; k < pi.count; k++) {
      if ((k === 0 && lockStart) || (k === pi.count - 1 && lockEnd)) continue;
      const px = pi.xs[k];
      const pz = pi.zs[k];
      const py = pi.ys[k];
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(pi.count - 1, k + 1);
      const [tx, tz] = unitDir2D(pi.xs[k1] - pi.xs[k0], pi.zs[k1] - pi.zs[k0]);

      for (let s = 0; s < pj.count - 1; s++) {
        const ax = pj.xs[s];
        const az = pj.zs[s];
        const bx = pj.xs[s + 1];
        const bz = pj.zs[s + 1];
        const [odx, odz, olen] = unitDir2D(bx - ax, bz - az);
        if (olen < 0.05) continue;
        // Parallel same- or opposite-direction one-way carriageways
        if (Math.abs(tx * odx + tz * odz) < PARALLEL_COS) continue;

        const t = ((px - ax) * odx + (pz - az) * odz) / olen;
        if (t < -0.05 || t > 1.05) continue;
        const tc = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + odx * olen * tc;
        const qz = az + odz * olen * tc;
        const qy = pj.ys[s] * (1 - tc) + pj.ys[s + 1] * tc;
        if (Math.abs(py - qy) > 2.2) continue;

        const vx = qx - px;
        const vz = qz - pz;
        const cd = Math.hypot(vx, vz);
        if (cd < 0.25) continue;

        const facesLeft = vx * pi.perpX[k] + vz * pi.perpZ[k] >= 0;
        const iHalf = facesLeft ? oLI[k] : oRI[k];
        const jPerpX = pj.perpX[s] * (1 - tc) + pj.perpX[s + 1] * tc;
        const jPerpZ = pj.perpZ[s] * (1 - tc) + pj.perpZ[s + 1] * tc;
        const jFacesLeft = -vx * jPerpX - vz * jPerpZ >= 0;
        const jHalf = jFacesLeft
          ? oLJ[s] * (1 - tc) + oLJ[s + 1] * tc
          : oRJ[s] * (1 - tc) + oRJ[s + 1] * tc;
        const sumHalf = iHalf + jHalf;
        if (sumHalf < 1e-3 || cd >= sumHalf + EXPERIMENTAL_DUAL_MIN_SEPARATOR_M) continue;

        const allowed = Math.max(
          EXPERIMENTAL_DUAL_MIN_HALF_W_M,
          ((iHalf * cd) / sumHalf) - EXPERIMENTAL_DUAL_MIN_SEPARATOR_M * 0.5
        );
        if (facesLeft) {
          if (allowed < cl[k]) {
            cl[k] = allowed;
            let mask = corridorInfo.leftInterior[i];
            if (!mask) {
              mask = new Uint8Array(pi.count);
              corridorInfo.leftInterior[i] = mask;
            }
            mask[k] = 1;
          }
        } else {
          if (allowed < cr[k]) {
            cr[k] = allowed;
            let mask = corridorInfo.rightInterior[i];
            if (!mask) {
              mask = new Uint8Array(pi.count);
              corridorInfo.rightInterior[i] = mask;
            }
            mask[k] = 1;
          }
        }
      }
    }
  };

  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const pi = profiles[i];
    for (let j = i + 1; j < n; j++) {
      if (!elig[j]) continue;
      const pj = profiles[j];
      if (pi.isBridge !== pj.isBridge) continue;
      if (pi.road.osmId === pj.road.osmId) continue;
      const pad = pi.halfW + pj.halfW + EXPERIMENTAL_DUAL_MIN_SEPARATOR_M + 0.5;
      if (
        maxX[i] + pad < minX[j] ||
        maxX[j] + pad < minX[i] ||
        maxZ[i] + pad < minZ[j] ||
        maxZ[j] + pad < minZ[i]
      ) {
        continue;
      }
      narrowOneWay(i, j);
      narrowOneWay(j, i);
    }
  }

  let modified = 0;
  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const p = profiles[i];
    const cl = capL[i]!;
    const cr = capR[i]!;
    for (let k = 0; k < p.count; k++) {
      const oL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
      const oR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
      if (cl[k] < oL - 0.01 && oL > 1e-4) {
        const sc = cl[k] / oL;
        p.lOffX[k] *= sc;
        p.lOffZ[k] *= sc;
        modified++;
      }
      if (cr[k] < oR - 0.01 && oR > 1e-4) {
        const sc = cr[k] / oR;
        p.rOffX[k] *= sc;
        p.rOffZ[k] *= sc;
        modified++;
      }
    }
  }
  return modified;
}

/**
 * Rule 2: Stricter ground-road crossing check for experimental bridge clearance.
 *
 * A ground road is a REAL obstacle beneath a bridge ONLY when:
 * 1. It passes close to the bridge centerline (not just a wide sidewalk probe brushing a parallel street).
 * 2. Its crossing angle is at least ~20° (`|sin(θ)| >= EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN`).
 * 3. It is outside the abutment connection zone where roads naturally meet the bridge endpoint.
 */
export function isRealRoadCrossingUnderBridge(
  bridgeSegDirX: number,
  bridgeSegDirZ: number,
  bridgeCenterX: number,
  bridgeCenterZ: number,
  bridgeHalfW: number,
  roadAx: number,
  roadAz: number,
  roadBx: number,
  roadBz: number,
  roadHalfW: number,
  distToNearestAbutmentM: number,
  isAbutmentOsm: boolean,
  probeX = bridgeCenterX,
  probeZ = bridgeCenterZ
): boolean {
  // Never treat a road touching or branching near the abutment as an underpass obstacle
  const abutmentExcludeR = Math.max(roadHalfW + bridgeHalfW + 3.0, 9.0);
  if (distToNearestAbutmentM <= abutmentExcludeR && isAbutmentOsm) {
    return false;
  }

  const [rdx, rdz, rlen] = unitDir2D(roadBx - roadAx, roadBz - roadAz);
  if (rlen < 0.05) return false;

  const centerHit = pointToSegDist2D(bridgeCenterX, bridgeCenterZ, roadAx, roadAz, roadBx, roadBz);
  const crossMag = Math.abs(bridgeSegDirX * rdz - bridgeSegDirZ * rdx);

  if (crossMag < EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN) {
    // Parallel or nearly parallel road beside a bridge: ignore frontage/service roads,
    // EXCEPT when the bridge carriageway deck physically overlaps the road surface away from the abutment.
    if (distToNearestAbutmentM <= 2.5) return false;
    const probeHit = pointToSegDist2D(probeX, probeZ, roadAx, roadAz, roadBx, roadBz);
    return probeHit.dist <= roadHalfW + 0.05;
  }

  // True angular crossing: accept if it crosses under the bridge centerline (including short bridges),
  // or under a deck-edge probe strictly away from the abutment corner (avoids grazing side streets at dA=0).
  if (centerHit.dist <= roadHalfW + 0.5) {
    return true;
  }
  if (distToNearestAbutmentM <= 2.5) {
    return false;
  }
  const probeHit = pointToSegDist2D(probeX, probeZ, roadAx, roadAz, roadBx, roadBz);
  return probeHit.dist <= roadHalfW + 0.25;
}

/**
 * Rule 2: Determines whether a bridge abutment junction should be lifted by the bridge solver.
 * In experimental mode, NEVER lift junctions that have side streets outside the bridge's
 * direct access chain (same way or direct collinear continuation).
 */
export function shouldLiftJunctionAtBridgeAbutmentExperimental(
  junction: ComputedJunction,
  bridgeDirX: number,
  bridgeDirZ: number
): boolean {
  // A 3+ leg junction at a bridge abutment has side streets connecting to it.
  // Lifting the entire junction plane drags those side streets up to 60%+ slopes!
  if (junction.legs.length >= 3) {
    // Only allow lifting if ALL legs are nearly collinear with the bridge (no side street)
    for (let i = 0; i < junction.legs.length; i++) {
      const leg = junction.legs[i];
      const dot = Math.abs(leg.dirX * bridgeDirX + leg.dirZ * bridgeDirZ);
      if (dot < 0.94) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Rule 2: Determines whether a non-bridge road profile belongs to a bridge's direct access chain
 * (same OSM way or direct collinear continuation), so side streets are never dragged into ramps.
 */
export function isDirectBridgeAccessContinuation(
  bridgeOsmId: number,
  bridgeEndDirX: number,
  bridgeEndDirZ: number,
  candidateOsmId: number,
  candidateDirX: number,
  candidateDirZ: number
): boolean {
  if (candidateOsmId === bridgeOsmId) return true;
  const dot = Math.abs(bridgeEndDirX * candidateDirX + bridgeEndDirZ * candidateDirZ);
  return dot >= 0.78; // <= ~38° continuation only; never side streets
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
  recomputeNormals: (prof: ConformedRoadProfile) => void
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

    // Match elevation & bank seamlessly when heights are within 0.5 m
    if (Math.abs(pA.ys[aRef.idx] - pB.ys[bRef.idx]) <= 0.5) {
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
