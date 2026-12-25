import type { ConformedRoadProfile, RetainingWallPolyline } from '../aburraGeometry';
import type { SolvedBridgeGroup, SolvedGroupEdge } from '../bridgeSolver';
import type { ComputedJunction, ProfileEndpointBinding } from '../roadJunctions';
import { evalJunctionSurfaceY } from '../roadJunctions';
import type { DecodedHeightGrid } from '../types';
import { pointToSegDist2D, unitDir2D } from './topologiaCruces';

/**
 * Experimental bridge elevation & retaining-wall reconciliation module:
 * real underpass crossing checks, bridge abutment lifting rules, direct access continuation,
 * classic-height fallback for infeasible experimental bridges, access-road junction re-lock,
 * and post-grading cut retaining wall reconciliation.
 *
 * Moved verbatim from experimentalRoads.ts, bridgeSolver.ts, and aburraGeometry.ts.
 * Active ONLY under the experimental flag.
 */

export const EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN = 0.35; // ~>=20° crossing angle for real underpass
export const RETAINING_WALL_EXP_TARGET_HEIGHT_M = 4.0; // Experimental minimax balance target (includes 1 m bury => 3 m visible)

export interface ExperimentalBridgeCrossingCheck {
  /** True if the candidate ground road genuinely crosses under the bridge deck (not parallel/adjacent). */
  isRealCrossing: boolean;
}

export interface ExperimentalBridgeNodeLike {
  isBridge: boolean;
  hasObstacle: boolean;
  obstacleKind: string | null;
  y: number;
  groundY: number;
  reqBaseY: number;
  reqClr: number;
}

export interface ExperimentalBridgeRelationLike {
  groundOrWaterOnly: boolean;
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
 * Experimental fallback: when an experimental bridge cannot reach its required clearance
 * (including water-only bridges or bridges that become infeasible with short ramps) while
 * the classic solver solves it cleanly or achieves higher clearance, fall back to the classic
 * solver's heights for this group and record it as pending. Side streets remain protected in
 * applyBridgeConstraints.
 *
 * Moved verbatim from bridgeSolver.ts.
 */
export function tryFallbackToClassicBridgeSolutionExperimental(
  nodes: ReadonlyArray<ExperimentalBridgeNodeLike>,
  impossible: boolean,
  relation: ExperimentalBridgeRelationLike,
  deckThicknessM: number,
  solveClassic: () => SolvedBridgeGroup
): SolvedBridgeGroup | null {
  const isGroundOrWaterOnly = relation.groundOrWaterOnly;
  let expMinClr = Infinity;
  let expHasShortfall = impossible;
  if (!isGroundOrWaterOnly) {
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      if (!nd.isBridge || !nd.hasObstacle) continue;
      if (nd.obstacleKind === 'agua') continue;
      const ach = nd.y - deckThicknessM - nd.reqBaseY;
      if (ach < expMinClr) expMinClr = ach;
      if (ach < nd.reqClr - 0.05) expHasShortfall = true;
    }
  } else if (impossible) {
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      if (!nd.isBridge || !nd.hasObstacle) continue;
      const ach = nd.y - deckThicknessM - nd.reqBaseY;
      if (ach < expMinClr) expMinClr = ach;
    }
  }
  if (!expHasShortfall) return null;

  const classicSolved = solveClassic();
  const classicClr = classicSolved.info.minClearanceM ?? -Infinity;
  const expCmpClr = expMinClr < Infinity ? expMinClr : -Infinity;
  let isClassicRunawayViaduct = false;
  if (isGroundOrWaterOnly && expCmpClr >= 1.5 - 0.05) {
    let maxClassicBridgeLift = 0;
    let maxReqDeckLift = 0;
    for (let bi = 0; bi < classicSolved.bridgeEdges.length; bi++) {
      const be = classicSolved.bridgeEdges[bi];
      for (let k = 0; k < be.ys.length; k++) {
        const lift = be.ys[k] - be.groundYs[k];
        if (lift > maxClassicBridgeLift) maxClassicBridgeLift = lift;
        if (Number.isFinite(be.reqMinYs[k]) && be.reqMinYs[k] > -1e8) {
          const reqLift = be.reqMinYs[k] - be.groundYs[k];
          if (reqLift > maxReqDeckLift) maxReqDeckLift = reqLift;
        }
      }
    }
    // Classic solver's slope envelope can propagate downhill from steep hillsides (>12%)
    // right onto a low creek bridge, fabricating a huge viaduct above a stream that the
    // experimental solver already clears cleanly.
    isClassicRunawayViaduct = maxClassicBridgeLift > Math.max(4.5, maxReqDeckLift + 3.0);
  }
  const shouldFallback = isGroundOrWaterOnly
    ? impossible && !classicSolved.info.impossible && !isClassicRunawayViaduct
    : (!classicSolved.info.impossible && impossible) || classicClr > expCmpClr + 0.05;
  if (!shouldFallback) return null;

  const expClrLabel = expCmpClr > -Infinity ? `${expCmpClr.toFixed(2)} m` : 'n/a';
  const clsClrLabel = classicClr > -Infinity ? `${classicClr.toFixed(2)} m` : 'n/a';
  let fbEdges = classicSolved.edges;
  let fbAccessEdges = classicSolved.accessEdges;
  let fbEdgesByOsmId = classicSolved.edgesByOsmId;
  if (isGroundOrWaterOnly && classicSolved.accessEdges.length > 0) {
    let bridgeMaxY = -Infinity;
    let maxBridgeLift = 0;
    for (let bi = 0; bi < classicSolved.bridgeEdges.length; bi++) {
      const be = classicSolved.bridgeEdges[bi];
      for (let k = 0; k < be.ys.length; k++) {
        if (be.ys[k] > bridgeMaxY) bridgeMaxY = be.ys[k];
        const lift = be.ys[k] - be.groundYs[k];
        if (lift > maxBridgeLift) maxBridgeLift = lift;
      }
    }
    const runawayLiftThresh = Math.max(2.0, maxBridgeLift + 2.0);
    const droppedKeys = new Set<string>();
    for (let ai = 0; ai < classicSolved.accessEdges.length; ai++) {
      const ae = classicSolved.accessEdges[ai];
      let maxLift = -Infinity;
      let minLiftedY = Infinity;
      for (let k = 0; k < ae.ys.length; k++) {
        const lift = ae.ys[k] - ae.groundYs[k];
        if (lift > maxLift) maxLift = lift;
        if (lift > 2.0 && ae.ys[k] < minLiftedY) minLiftedY = ae.ys[k];
      }
      if (maxLift > runawayLiftThresh && minLiftedY > bridgeMaxY + 0.5) {
        droppedKeys.add(ae.edgeKey);
      }
    }
    if (droppedKeys.size > 0) {
      fbAccessEdges = classicSolved.accessEdges.filter((ae) => !droppedKeys.has(ae.edgeKey));
      fbEdges = classicSolved.edges.filter((e) => !droppedKeys.has(e.edgeKey));
      fbEdgesByOsmId = new Map<number, SolvedGroupEdge[]>();
      for (let ei = 0; ei < fbEdges.length; ei++) {
        const e = fbEdges[ei];
        let arr = fbEdgesByOsmId.get(e.osmId);
        if (!arr) {
          arr = [];
          fbEdgesByOsmId.set(e.osmId, arr);
        }
        arr.push(e);
      }
    }
  }
  return {
    ...classicSolved,
    edges: fbEdges,
    accessEdges: fbAccessEdges,
    edgesByOsmId: fbEdgesByOsmId,
    info: {
      ...classicSolved.info,
      underpassRelation: relation as unknown as SolvedBridgeGroup['info']['underpassRelation'],
      fallbackToClassic: true,
      pendingNote: `acceso corto/pendiente: usa alturas del clásico (gálibo ${expClrLabel} → ${clsClrLabel})`,
    },
  };
}

/**
 * Experimental-only: access roads that were adjusted in step 1b/2b can end up > 0.5 m above
 * a ground junction that sits far from the bridge abutment (never lifted in step 2c), leaving
 * a vertical cliff right at the junction polygon edge. Smoothly re-lock any non-abutment
 * junction-bound endpoint of a modified access profile back to the junction surface.
 *
 * Moved verbatim from bridgeSolver.ts.
 */
export function relockModifiedAccessRoadsToJunctionsExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  modifiedAccessProfiles: ReadonlySet<number>,
  recomputeNormals: (p: ConformedRoadProfile) => void
): void {
  const smoothstep01 = (t: number): number => {
    const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
    return c * c * (3 - 2 * c);
  };
  const isNearAnyBridgeEndpoint = (x: number, z: number): boolean => {
    for (let bi = 0; bi < profiles.length; bi++) {
      const bp = profiles[bi];
      if (!bp.isBridge || bp.count < 2) continue;
      if (Math.hypot(bp.xs[0] - x, bp.zs[0] - z) <= 2.0) return true;
      const bl = bp.count - 1;
      if (Math.hypot(bp.xs[bl] - x, bp.zs[bl] - z) <= 2.0) return true;
    }
    return false;
  };
  modifiedAccessProfiles.forEach((mi) => {
    const ap = profiles[mi];
    if (!ap || ap.isBridge || ap.road.tunnel || ap.count < 2) return;
    const bind = bindings[mi];
    if (!bind) return;
    const last = ap.count - 1;
    const totalLen = ap.dists[last];
    const hasStart = Boolean(
      bind.startJunction &&
        bind.startLeg &&
        (bind.startVirtualDistM ?? 0) === 0
    );
    const hasEnd = Boolean(
      bind.endJunction &&
        bind.endLeg &&
        (bind.endVirtualDistM ?? 0) === 0
    );
    if (!hasStart && !hasEnd) return;
    const startIsAbut = isNearAnyBridgeEndpoint(ap.xs[0], ap.zs[0]);
    const endIsAbut = isNearAnyBridgeEndpoint(ap.xs[last], ap.zs[last]);
    let changed = false;

    const relock = (atStart: boolean) => {
      const j = atStart ? bind.startJunction! : bind.endJunction!;
      const leg = atStart ? bind.startLeg! : bind.endLeg!;
      const endIdx = atStart ? 0 : last;
      const targetC = evalJunctionSurfaceY(j, leg.cutX, leg.cutZ);
      const targetL = evalJunctionSurfaceY(
        j,
        atStart ? leg.rightX : leg.leftX,
        atStart ? leg.rightZ : leg.leftZ
      );
      const targetR = evalJunctionSurfaceY(
        j,
        atStart ? leg.leftX : leg.rightX,
        atStart ? leg.leftZ : leg.rightZ
      );
      const dy = targetC - ap.ys[endIdx];
      const dL = targetL - ap.leftYs[endIdx];
      const dR = targetR - ap.rightYs[endIdx];
      if (Math.abs(dy) <= 0.005 && Math.abs(dL) <= 0.005 && Math.abs(dR) <= 0.005) return;

      const minL = Math.max(12.0, 2.0 * ap.road.widthM);
      const slopeL = (1.5 * Math.abs(dy)) / 0.12;
      const rawL = Math.max(minL, Math.min(48.0, slopeL));
      const capLen = (hasStart && hasEnd) || (atStart ? endIsAbut : startIsAbut)
        ? totalLen * 0.5
        : totalLen;
      const L = Math.min(capLen, rawL);

      if (atStart) {
        for (let k = 0; k < ap.count; k++) {
          const d = ap.dists[k];
          if (d > L) break;
          const w = L > 1e-4 ? smoothstep01(1 - d / L) : 1;
          ap.ys[k] += dy * w;
          ap.leftYs[k] += dL * w;
          ap.rightYs[k] += dR * w;
        }
      } else {
        for (let k = last; k >= 0; k--) {
          const d = totalLen - ap.dists[k];
          if (d > L) break;
          const w = L > 1e-4 ? smoothstep01(1 - d / L) : 1;
          ap.ys[k] += dy * w;
          ap.leftYs[k] += dL * w;
          ap.rightYs[k] += dR * w;
        }
      }
      ap.ys[endIdx] = targetC;
      ap.leftYs[endIdx] = targetL;
      ap.rightYs[endIdx] = targetR;
      changed = true;
    };

    if (hasStart && !startIsAbut) relock(true);
    if (hasEnd && !endIsAbut) relock(false);
    if (changed) recomputeNormals(ap);
  });
}

/**
 * Reconciles `cut` retaining walls with the actual post-grading terrain (`gradedGrid`).
 * Because walls are extracted from `rawGrid` before `gradeTerrainHeightsUnderRoads`,
 * terrain relaxation or road cuts can lower the hillside behind a cut wall down to road
 * level, leaving tall freestanding concrete billboards holding back empty air.
 * Clamps cut-wall tops down to the actual graded earth behind them and drops runs where
 * no elevated earth remains to retain (preserving runs >= `RETAINING_WALL_MIN_LENGTH_M`).
 *
 * Moved verbatim from aburraGeometry.ts.
 */
export function reconcileCutWallsWithGradedTerrain(
  polylines: ReadonlyArray<RetainingWallPolyline>,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  sampleLocalTileHeightY: (grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number) => number,
  footBuryM: number,
  minLengthM: number
): RetainingWallPolyline[] {
  if (polylines.length === 0) return [];
  const out: RetainingWallPolyline[] = [];
  const CUT_RETAIN_MIN_M = 1.0;
  const CUT_STEP_KEEP_MIN_M = 2.0;

  for (let pi = 0; pi < polylines.length; pi++) {
    const wp = polylines[pi];
    if (wp.kind !== 'cut') {
      out.push(wp);
      continue;
    }
    const n = wp.xs.length;
    if (n < 2) continue;

    const clampedTops = new Float32Array(n);
    const keep = new Uint8Array(n);
    let allKept = true;
    let anyLowered = false;

    for (let i = 0; i < n; i++) {
      const x = wp.xs[i];
      const z = wp.zs[i];
      const nx = wp.nxs[i];
      const nz = wp.nzs[i];
      const gIn = sampleLocalTileHeightY(gradedGrid, tileSizeM, x - nx * 0.5, z - nz * 0.5);
      const g05 = sampleLocalTileHeightY(gradedGrid, tileSizeM, x + nx * 0.5, z + nz * 0.5);
      const g15 = sampleLocalTileHeightY(gradedGrid, tileSizeM, x + nx * 1.5, z + nz * 1.5);
      const g25 = sampleLocalTileHeightY(gradedGrid, tileSizeM, x + nx * 2.5, z + nz * 2.5);
      const g35 = sampleLocalTileHeightY(gradedGrid, tileSizeM, x + nx * 3.5, z + nz * 3.5);
      const actualBehind = Math.max(g05, g15, g25, g35);
      const roadEdgeY = wp.yBots[i] + footBuryM;
      const reqTop = Math.max(wp.yBots[i] + 0.3, Math.max(roadEdgeY + 0.25, actualBehind + 0.25));
      const nextTop = Math.min(wp.yTops[i], reqTop);
      clampedTops[i] = nextTop;
      if (nextTop < wp.yTops[i] - 0.01) anyLowered = true;
      if (actualBehind - roadEdgeY >= CUT_RETAIN_MIN_M || actualBehind - gIn >= CUT_STEP_KEEP_MIN_M) {
        keep[i] = 1;
      } else {
        allKept = false;
      }
    }

    if (allKept) {
      out.push(anyLowered ? { ...wp, yTops: clampedTops } : wp);
      continue;
    }

    // Split into contiguous kept sub-runs >= RETAINING_WALL_MIN_LENGTH_M
    let start = -1;
    const flush = (a: number, b: number) => {
      if (b - a < 1) return;
      let len = 0;
      for (let k = a + 1; k <= b; k++) {
        len += Math.hypot(wp.xs[k] - wp.xs[k - 1], wp.zs[k] - wp.zs[k - 1]);
      }
      if (len < minLengthM) return;
      const m = b - a + 1;
      const xs = new Float32Array(m);
      const zs = new Float32Array(m);
      const nxs = new Float32Array(m);
      const nzs = new Float32Array(m);
      const yTops = new Float32Array(m);
      const yBots = new Float32Array(m);
      for (let k = 0; k < m; k++) {
        const src = a + k;
        xs[k] = wp.xs[src];
        zs[k] = wp.zs[src];
        nxs[k] = wp.nxs[src];
        nzs[k] = wp.nzs[src];
        yBots[k] = wp.yBots[src];
        yTops[k] = Math.max(yBots[k] + 0.3, clampedTops[src]);
      }
      out.push({
        kind: wp.kind,
        closed: false,
        xs,
        zs,
        nxs,
        nzs,
        yTops,
        yBots,
        lengthM: len,
        sourceRoadOsmIds: wp.sourceRoadOsmIds,
      });
    };

    for (let i = 0; i < n; i++) {
      if (keep[i]) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        flush(start, i - 1);
        start = -1;
      }
    }
    if (start >= 0) flush(start, n - 1);
  }

  return out;
}
