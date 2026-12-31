import type { ConformedRoadProfile, RetainingWallPolyline } from '../aburraGeometry';
import type { SolvedBridgeGroup, SolvedGroupEdge } from '../bridgeSolver';
import type { ComputedJunction, ProfileEndpointBinding } from '../roadJunctions';
import { evalJunctionSurfaceY, fitJunctionPlane, MAX_VEHICULAR_ROAD_CLASS } from '../roadJunctions';
import type { DecodedHeightGrid, RenderRoad } from '../types';
import {
  DESNIVEL_CONNECT_TOL_M,
  DESNIVEL_LEVEL_STEP_M,
  DESNIVEL_MAX_RAMP_SLOPE,
  type DesnivelAnalysisResult,
  type DesnivelCrossingDecision,
  type DesnivelRoundaboutRing,
} from './decisionDesnivel';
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
  probeZ = bridgeCenterZ,
  abutX?: number,
  abutZ?: number,
  abutOutX?: number,
  abutOutZ?: number
): boolean {
  // Never treat a road touching or branching near the abutment as an underpass obstacle
  const abutmentExcludeR = Math.max(roadHalfW + bridgeHalfW + 3.0, 9.0);
  if (distToNearestAbutmentM <= abutmentExcludeR && isAbutmentOsm) {
    return false;
  }

  const vx = roadBx - roadAx;
  const vz = roadBz - roadAz;
  const l2 = vx * vx + vz * vz;
  if (l2 < 0.0025) return false; // rlen < 0.05
  const invLen = 1 / Math.sqrt(l2);
  const rdx = vx * invLen;
  const rdz = vz * invLen;

  const crossMag = Math.abs(bridgeSegDirX * rdz - bridgeSegDirZ * rdx);

  if (crossMag < EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN) {
    // Parallel or nearly parallel road beside a bridge: ignore frontage/service roads,
    // EXCEPT when the bridge carriageway deck physically overlaps the road surface away from the abutment.
    if (distToNearestAbutmentM <= 2.5) return false;
    // Near a bridge abutment, parallel frontage/service roads converging into the same ground
    // junction routinely graze the outer deck edge while fanning out laterally. Only treat a
    // parallel road inside this convergence zone as an underpass obstacle when it actually runs
    // underneath the bridge centerline (e.g. a stacked/double-decker viaduct).
    const parallelAbutExcludeR = Math.max(bridgeHalfW + roadHalfW + 10.0, 18.0);
    if (distToNearestAbutmentM <= parallelAbutExcludeR) {
      let ct = ((bridgeCenterX - roadAx) * vx + (bridgeCenterZ - roadAz) * vz) / l2;
      if (ct < 0) ct = 0;
      else if (ct > 1) ct = 1;
      const cdx = bridgeCenterX - (roadAx + vx * ct);
      const cdz = bridgeCenterZ - (roadAz + vz * ct);
      const cThr = roadHalfW + 0.05;
      if (cdx * cdx + cdz * cdz > cThr * cThr) return false;
    }
    let pt = ((probeX - roadAx) * vx + (probeZ - roadAz) * vz) / l2;
    if (pt < 0) pt = 0;
    else if (pt > 1) pt = 1;
    const pdx = probeX - (roadAx + vx * pt);
    const pdz = probeZ - (roadAz + vz * pt);
    const thr = roadHalfW + 0.05;
    return pdx * pdx + pdz * pdz <= thr * thr;
  }

  // True angular crossing: accept if it crosses under the bridge centerline (including short bridges),
  // or under a deck-edge probe strictly away from the abutment corner (avoids grazing side streets at dA=0).
  let ct = ((bridgeCenterX - roadAx) * vx + (bridgeCenterZ - roadAz) * vz) / l2;
  if (ct < 0) ct = 0;
  else if (ct > 1) ct = 1;
  const qx = roadAx + vx * ct;
  const qz = roadAz + vz * ct;

  // Guard against false underpass hits right at/in front of an open bridge abutment:
  // 1) A ground road whose endpoint attaches onto the abutment node itself connects to the bridge
  //    (even across vehicular/pedestrian class mismatches excluded from abutmentOsmIds).
  // 2) A cross-street or T-junction whose closest point lies strictly PAST the abutment plane
  //    (in front of the bridge, without intersecting the bridge span ray on the deck side) is not
  //    underneath the bridge deck — flagging it launches short creek bridges +6.7 m into the air.
  if (
    abutX !== undefined &&
    abutZ !== undefined &&
    abutOutX !== undefined &&
    abutOutZ !== undefined &&
    distToNearestAbutmentM <= Math.max(roadHalfW + 1.5, 4.0)
  ) {
    if (
      Math.hypot(roadAx - abutX, roadAz - abutZ) <= 1.5 ||
      Math.hypot(roadBx - abutX, roadBz - abutZ) <= 1.5
    ) {
      return false;
    }
    const projQ = (qx - abutX) * abutOutX + (qz - abutZ) * abutOutZ;
    // Ray along the bridge centerline pointing inward from the abutment: P(s) = abut - s * abutOut.
    const inX = -abutOutX;
    const inZ = -abutOutZ;
    const denom = inX * vz - inZ * vx;
    let crossesSpanSide = false;
    let crossesPastAbut = false;
    if (Math.abs(denom) > 1e-6) {
      const rx = roadAx - abutX;
      const rz = roadAz - abutZ;
      const s = (rx * vz - rz * vx) / denom;
      const u = (rx * inZ - rz * inX) / denom;
      if (u >= 0 && u <= 1) {
        if (s >= -0.05) crossesSpanSide = true;
        else crossesPastAbut = true;
      }
    }
    if (!crossesSpanSide && (crossesPastAbut || projQ > 0.05)) {
      return false;
    }
  }

  const cdx = bridgeCenterX - qx;
  const cdz = bridgeCenterZ - qz;
  const cThr = roadHalfW + 0.5;
  if (cdx * cdx + cdz * cdz <= cThr * cThr) {
    return true;
  }
  if (distToNearestAbutmentM <= 2.5) {
    return false;
  }
  let pt = ((probeX - roadAx) * vx + (probeZ - roadAz) * vz) / l2;
  if (pt < 0) pt = 0;
  else if (pt > 1) pt = 1;
  const pdx = probeX - (roadAx + vx * pt);
  const pdz = probeZ - (roadAz + vz * pt);
  const pThr = roadHalfW + 0.25;
  return pdx * pdx + pdz * pdz <= pThr * pThr;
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
  if (classicSolved.accessEdges.length > 0) {
    let bridgeMaxY = -Infinity;
    let bridgeMinY = Infinity;
    let maxBridgeLift = 0;
    for (let bi = 0; bi < classicSolved.bridgeEdges.length; bi++) {
      const be = classicSolved.bridgeEdges[bi];
      for (let k = 0; k < be.ys.length; k++) {
        if (be.ys[k] > bridgeMaxY) bridgeMaxY = be.ys[k];
        if (be.ys[k] < bridgeMinY) bridgeMinY = be.ys[k];
        const lift = be.ys[k] - be.groundYs[k];
        if (lift > maxBridgeLift) maxBridgeLift = lift;
      }
    }
    const runawayLiftThresh = isGroundOrWaterOnly
      ? Math.max(2.0, maxBridgeLift + 2.0)
      : Math.max(6.0, maxBridgeLift + 2.0);
    const droppedKeys = new Set<string>();
    for (let ai = 0; ai < classicSolved.accessEdges.length; ai++) {
      const ae = classicSolved.accessEdges[ai];
      let maxLift = -Infinity;
      let minLiftedY = Infinity;
      let minGroundY = Infinity;
      for (let k = 0; k < ae.ys.length; k++) {
        const lift = ae.ys[k] - ae.groundYs[k];
        if (lift > maxLift) maxLift = lift;
        if (lift > 2.0 && ae.ys[k] < minLiftedY) minLiftedY = ae.ys[k];
        if (ae.groundYs[k] < minGroundY) minGroundY = ae.groundYs[k];
      }
      const isRunawayWater = isGroundOrWaterOnly && maxLift > runawayLiftThresh && minLiftedY > bridgeMaxY + 0.5;
      const isRunawayRoad = !isGroundOrWaterOnly && maxLift > runawayLiftThresh && minGroundY < bridgeMinY - 1.5;
      if (isRunawayWater || isRunawayRoad) {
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
  recomputeNormals: (p: ConformedRoadProfile) => void,
  skipProfiles?: ReadonlySet<number>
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
    if (skipProfiles && skipProfiles.has(mi)) return;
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

      const maxEdgeDelta = Math.max(Math.abs(dy), Math.abs(dL), Math.abs(dR));
      const minL = Math.max(12.0, 2.0 * ap.road.widthM);
      const slopeL = (1.5 * maxEdgeDelta) / 0.12;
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
    // On short segments locked between two ground junctions, two half-length smoothstep
    // blends can pin raw-terrain banking in the middle and twist the inner edge of a curve.
    // Linearly interpolate cross-slope between the two endpoint planes across the full length.
    if (hasStart && hasEnd && totalLen > 0.25 && totalLen <= 24.0) {
      const sBankL = ap.leftYs[0] - ap.ys[0];
      const sBankR = ap.rightYs[0] - ap.ys[0];
      const eBankL = ap.leftYs[last] - ap.ys[last];
      const eBankR = ap.rightYs[last] - ap.ys[last];
      let maxBankDrift = 0;
      for (let k = 1; k < last; k++) {
        const u = ap.dists[k] / totalLen;
        const targetBL = sBankL + (eBankL - sBankL) * u;
        const targetBR = sBankR + (eBankR - sBankR) * u;
        const drift = Math.max(
          Math.abs((ap.leftYs[k] - ap.ys[k]) - targetBL),
          Math.abs((ap.rightYs[k] - ap.ys[k]) - targetBR)
        );
        if (drift > maxBankDrift) maxBankDrift = drift;
      }
      if (maxBankDrift > 0.05) {
        for (let k = 1; k < last; k++) {
          const u = ap.dists[k] / totalLen;
          ap.leftYs[k] = ap.ys[k] + sBankL + (eBankL - sBankL) * u;
          ap.rightYs[k] = ap.ys[k] + sBankR + (eBankR - sBankR) * u;
        }
        changed = true;
      }
    }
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
  minLengthM: number,
  trenchReferenceGrid?: DecodedHeightGrid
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
    const isTrench = Boolean(wp.isTrench);
    const refGrid = isTrench && trenchReferenceGrid ? trenchReferenceGrid : gradedGrid;
    const retainMinM = isTrench ? TRENCH_WALL_MIN_DEPTH_M : CUT_RETAIN_MIN_M;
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
      const gIn = sampleLocalTileHeightY(refGrid, tileSizeM, x - nx * 0.5, z - nz * 0.5);
      const g05 = sampleLocalTileHeightY(refGrid, tileSizeM, x + nx * 0.5, z + nz * 0.5);
      const g15 = sampleLocalTileHeightY(refGrid, tileSizeM, x + nx * 1.5, z + nz * 1.5);
      const g25 = sampleLocalTileHeightY(refGrid, tileSizeM, x + nx * 2.5, z + nz * 2.5);
      const g35 = sampleLocalTileHeightY(refGrid, tileSizeM, x + nx * 3.5, z + nz * 3.5);
      const actualBehind = Math.max(g05, g15, g25, g35);
      const roadEdgeY = wp.yBots[i] + footBuryM;
      const depthBehind = actualBehind - roadEdgeY;
      const coping = isTrench
        ? Math.max(0, Math.min(1, (depthBehind - TRENCH_WALL_MIN_DEPTH_M) / 1.0)) * 0.15
        : 0.25;
      const reqTop = Math.max(wp.yBots[i] + 0.3, Math.max(roadEdgeY + 0.25, actualBehind + coping));
      const nextTop = Math.min(wp.yTops[i], reqTop);
      clampedTops[i] = nextTop;
      if (nextTop < wp.yTops[i] - 0.01) anyLowered = true;
      if (depthBehind >= retainMinM || actualBehind - gIn >= CUT_STEP_KEEP_MIN_M) {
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
        ...(isTrench ? { isTrench: true } : {}),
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

// ============================================================================
// Grade-separation depressed-road world-space solver (experimental only)
// ============================================================================

export interface DepressedRoadSegInput {
  id: string;
  tileKey: string;
  roadIdx: number;
  osmId: number;
  isBridge: boolean;
  isTunnel: boolean;
  layer: number;
  roadClass: number;
  halfW: number;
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

export interface InsufficientDepressedRampReport {
  osmId: number;
  tileKey: string;
  edgeKey: string;
  distToAnchorM: number;
  maxDropM: number;
  requiredLen12M: number;
  achievedSlopePct: number;
}

export interface DepressedRoadsSolveResult {
  edges: SolvedGroupEdge[];
  edgesByOsmId: Map<number, SolvedGroupEdge[]>;
  edgesByUpperOsmId: Map<number, SolvedGroupEdge[]>;
  /** Set of osmIds that have at least one depressed edge segment. */
  depressedOsmIds: Set<number>;
  /** Depressed edges that lacked length to return to street level at <= 12% slope. */
  insufficientLengthRoads?: InsufficientDepressedRampReport[];
}

interface DepEndpointRef {
  seg: DepressedRoadSegInput;
  atStart: boolean;
  x: number;
  z: number;
}

function depSnapKey(x: number, z: number, cellM: number): string {
  return `${Math.round(x / cellM)}_${Math.round(z / cellM)}`;
}

function depBboxOverlap(
  aMinX: number, aMaxX: number, aMinZ: number, aMaxZ: number,
  bMinX: number, bMaxX: number, bMinZ: number, bMaxZ: number,
  pad = 2.0
): boolean {
  return !(aMaxX + pad < bMinX || bMaxX + pad < aMinX || aMaxZ + pad < bMinZ || bMaxZ + pad < aMinZ);
}

function depEndDir(seg: DepressedRoadSegInput, atStart: boolean): { x: number; z: number } {
  const n = seg.xs.length;
  const ex = atStart ? seg.startX : seg.endX;
  const ez = atStart ? seg.startZ : seg.endZ;
  const px = atStart ? seg.xs[1] : seg.xs[n - 2];
  const pz = atStart ? seg.zs[1] : seg.zs[n - 2];
  const len = Math.hypot(ex - px, ez - pz) || 1;
  return { x: (ex - px) / len, z: (ez - pz) / len };
}

function depMinDistToPolylineXZ(px: number, pz: number, xs: Float64Array | number[], zs: Float64Array | number[]): number {
  let bestSq = Infinity;
  for (let k = 0; k < xs.length - 1; k++) {
    const ax = xs[k];
    const az = zs[k];
    const bx = xs[k + 1];
    const bz = zs[k + 1];
    const abx = bx - ax;
    const abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const t = abLenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / abLenSq)) : 0;
    const dx = px - (ax + abx * t);
    const dz = pz - (az + abz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

/**
 * Computes smooth, border-invariant, world-space depressed road profiles from `decisionDesnivel`
 * decisions (experimental only).
 *
 * General rules (no OSM IDs, no hardcoded coordinates):
 * - Lowers every crossing road marked `role === 'hunde'` (`deprimido` / `tunel_o_capa_neg`) to
 *   `upperGroundY - gapM` (typically `6.7 m` below the street-level upper road).
 * - Bridges closely-spaced crossings on the same connected road (`<= 2 * minRampLen`) as a
 *   smooth flat trench with no rollercoaster hump.
 * - Traces outward ONLY along each depressed road's direct collinear continuation (`same osmId`
 *   first, else `dot >= 0.50`) so orthogonal surface side streets are NEVER dragged down.
 * - Protects ground roads connected directly to any `a_nivel` bridge span abutment (e.g. a
 *   street-level roundabout ring) so they can never be pulled into a trench.
 * - Links `hunde`-to-`hunde` T-junctions inside the depressed zone so ramps/exits entering
 *   inside the trench sink smoothly with the main road.
 * - Enforces ramps `<= 8%`, relaxing per connected component to `<= 12%` only when a pin/dead-end
 *   cannot be reached within `8%`, plus `4% / 5 m` vertical-curve smoothing.
 */
export function solveDepressedRoadsFromDecisions(
  desnivel: DesnivelAnalysisResult,
  allRoads: ReadonlyArray<DepressedRoadSegInput>,
  sampleFieldY: (wx: number, wz: number, roadClass: number) => number,
  options?: {
    hasCoverageAt?: (wx: number, wz: number) => boolean;
    maxSlopeBase?: number;
    maxSlopeRelaxed?: number;
    maxTraceM?: number;
    spacingM?: number;
    roadSurfaceLiftM?: number;
    sampleTerrainY?: (wx: number, wz: number) => number;
    roundaboutElevations?: ReadonlyArray<RoundaboutRingElevation>;
  }
): DepressedRoadsSolveResult {
  const empty: DepressedRoadsSolveResult = {
    edges: [],
    edgesByOsmId: new Map(),
    edgesByUpperOsmId: new Map(),
    depressedOsmIds: new Set(),
  };

  const depressCrossings = desnivel.crossings.filter(
    (c) => c.mode === 'deprimido' || c.mode === 'tunel_o_capa_neg'
  );
  if (depressCrossings.length === 0 || allRoads.length === 0) return empty;

  const maxSlopeBase = options?.maxSlopeBase ?? DESNIVEL_MAX_RAMP_SLOPE; // 0.08
  const maxSlopeRelaxed = options?.maxSlopeRelaxed ?? 0.12;
  const maxTraceM = options?.maxTraceM ?? 250.0;
  const spacingM = options?.spacingM ?? 2.0;
  const roadSurfaceLiftM = options?.roadSurfaceLiftM ?? 0.15;
  const hasCoverageAt = options?.hasCoverageAt;
  const connectTol = DESNIVEL_CONNECT_TOL_M;

  // 1. Identify all `a_nivel` bridge span abutments (with layer & outward direction) so only
  //    same-layer collinear/ring surface roads attached to them are protected.
  const aNivelBridgeAbutments: Array<{ x: number; z: number; layer: number; outX: number; outZ: number }> = [];
  const aNivelBridgeOsmSet = new Set<number>();
  for (let i = 0; i < desnivel.nodes.length; i++) {
    const nd = desnivel.nodes[i];
    if (nd.isBridgeSpan && nd.role === 'a_nivel') {
      for (let oi = 0; oi < nd.osmIds.length; oi++) aNivelBridgeOsmSet.add(nd.osmIds[oi]);
    }
  }
  const bridgeSegsANivel: DepressedRoadSegInput[] = [];
  for (let i = 0; i < allRoads.length; i++) {
    const s = allRoads[i];
    if (s.isBridge && aNivelBridgeOsmSet.has(s.osmId)) {
      bridgeSegsANivel.push(s);
    }
  }
  for (let i = 0; i < bridgeSegsANivel.length; i++) {
    const s = bridgeSegsANivel[i];
    const pts: Array<[number, number]> = [
      [s.startX, s.startZ],
      [s.endX, s.endZ],
    ];
    for (let e = 0; e < 2; e++) {
      const [ex, ez] = pts[e];
      let touchesOtherBridge = false;
      for (let j = 0; j < bridgeSegsANivel.length; j++) {
        if (i === j) continue;
        const o = bridgeSegsANivel[j];
        if (
          Math.hypot(o.startX - ex, o.startZ - ez) <= connectTol ||
          Math.hypot(o.endX - ex, o.endZ - ez) <= connectTol
        ) {
          touchesOtherBridge = true;
          break;
        }
      }
      if (!touchesOtherBridge) {
        const out = depEndDir(s, e === 0);
        aNivelBridgeAbutments.push({ x: ex, z: ez, layer: s.layer, outX: out.x, outZ: out.z });
      }
    }
  }

  // Build spatial grid of all non-bridge vehicular road endpoints
  const epCellM = 4.0;
  const epBuckets = new Map<string, DepEndpointRef[]>();
  const insertEp = (ref: DepEndpointRef) => {
    const k = `${Math.floor(ref.x / epCellM)}_${Math.floor(ref.z / epCellM)}`;
    let arr = epBuckets.get(k);
    if (!arr) {
      arr = [];
      epBuckets.set(k, arr);
    }
    arr.push(ref);
  };
  const findNearEp = (wx: number, wz: number, tol: number): DepEndpointRef[] => {
    const out: DepEndpointRef[] = [];
    const c0 = Math.floor((wx - tol) / epCellM);
    const c1 = Math.floor((wx + tol) / epCellM);
    const r0 = Math.floor((wz - tol) / epCellM);
    const r1 = Math.floor((wz + tol) / epCellM);
    const tolSq = tol * tol;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = epBuckets.get(`${c}_${r}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ref = list[i];
          const dx = ref.x - wx;
          const dz = ref.z - wz;
          if (dx * dx + dz * dz <= tolSq) out.push(ref);
        }
      }
    }
    out.sort((a, b) => a.seg.osmId - b.seg.osmId || a.seg.id.localeCompare(b.seg.id));
    return out;
  };

  // Identify pinned ground nodes & hunde nodes
  const hundeNodes = desnivel.nodes.filter((nd) => !nd.isBridgeSpan && nd.role === 'hunde' && nd.offsetM < -0.05);
  if (hundeNodes.length === 0) return empty;
  const pinnedNodes = desnivel.nodes.filter((nd) => !nd.isBridgeSpan && nd.pinnedGround);

  const hundeNodeBySeg = new Map<DepressedRoadSegInput, typeof hundeNodes[number]>();
  const protectedSegs = new Set<DepressedRoadSegInput>();
  const groundVehSegs: DepressedRoadSegInput[] = [];

  for (let i = 0; i < allRoads.length; i++) {
    const s = allRoads[i];
    if (s.isBridge || s.isTunnel || s.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    // Check whether this specific polyline actually intersects a deprimido / tunel_o_capa_neg crossing
    let hitsDepressCrossing = false;
    const hitTol = Math.max(s.halfW + 4.5, 6.0);
    for (let ci = 0; ci < depressCrossings.length; ci++) {
      const c = depressCrossings[ci];
      if (!c.lowerOsmIds.includes(s.osmId)) continue;
      if (
        c.wx < s.minX - hitTol || c.wx > s.maxX + hitTol ||
        c.wz < s.minZ - hitTol || c.wz > s.maxZ + hitTol
      ) {
        continue;
      }
      if (depMinDistToPolylineXZ(c.wx, c.wz, s.xs, s.zs) <= hitTol) {
        hitsDepressCrossing = true;
        break;
      }
    }
    // Check hunde match (per-segment/layer/bbox)
    let matchedHunde: typeof hundeNodes[number] | null = null;
    for (let ni = 0; ni < hundeNodes.length; ni++) {
      const hn = hundeNodes[ni];
      if (
        hn.layer === s.layer &&
        hn.osmIds.includes(s.osmId) &&
        depBboxOverlap(s.minX, s.maxX, s.minZ, s.maxZ, hn.bboxMinX, hn.bboxMaxX, hn.bboxMinZ, hn.bboxMaxZ, 1.0)
      ) {
        matchedHunde = hn;
        break;
      }
    }
    // Check pinned ground; prioritize hunde when this exact segment intersects a depress crossing
    let isPinned = false;
    if (!(matchedHunde && hitsDepressCrossing)) {
      for (let ni = 0; ni < pinnedNodes.length; ni++) {
        const pn = pinnedNodes[ni];
        if (
          pn.layer === s.layer &&
          pn.osmIds.includes(s.osmId) &&
          depBboxOverlap(s.minX, s.maxX, s.minZ, s.maxZ, pn.bboxMinX, pn.bboxMaxX, pn.bboxMinZ, pn.bboxMaxZ, 1.0)
        ) {
          isPinned = true;
          break;
        }
      }
    }
    // Check if attached in the same plane and collinearly/ring-wise to an a_nivel bridge abutment
    // (never block a lower road crossing beneath or a lateral ramp)
    let touchesANivelAbut = false;
    if (!matchedHunde && !hitsDepressCrossing) {
      for (let ai = 0; ai < aNivelBridgeAbutments.length; ai++) {
        const ab = aNivelBridgeAbutments[ai];
        if (s.layer !== ab.layer) continue;
        const atStart = Math.hypot(s.startX - ab.x, s.startZ - ab.z) <= connectTol;
        const atEnd = !atStart && Math.hypot(s.endX - ab.x, s.endZ - ab.z) <= connectTol;
        if (!atStart && !atEnd) continue;
        const segOut = depEndDir(s, atStart);
        // Outward vectors face opposite each other for a smooth/collinear continuation
        if (segOut.x * ab.outX + segOut.z * ab.outZ <= -0.25) {
          touchesANivelAbut = true;
          break;
        }
      }
    }
    if (isPinned || touchesANivelAbut) {
      protectedSegs.add(s);
    } else if (matchedHunde) {
      hundeNodeBySeg.set(s, matchedHunde);
    }
    groundVehSegs.push(s);
    if (!s.isTunnel) {
      insertEp({ seg: s, atStart: true, x: s.startX, z: s.startZ });
      insertEp({ seg: s, atStart: false, x: s.endX, z: s.endZ });
    }
  }

  const hundeSegs = Array.from(hundeNodeBySeg.keys()).sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));
  if (hundeSegs.length === 0) return empty;

  // 2. Trace outward from open ends of hundeSegs along direct collinear continuations ONLY
  const includedSet = new Set<DepressedRoadSegInput>(hundeSegs);
  const farAnchorKeys = new Set<string>();

  const traceFromEnd = (startSeg: DepressedRoadSegInput, atStart: boolean) => {
    const startX = atStart ? startSeg.startX : startSeg.endX;
    const startZ = atStart ? startSeg.startZ : startSeg.endZ;
    const out = depEndDir(startSeg, atStart);

    const nearInit = findNearEp(startX, startZ, connectTol);
    const sameHundeConnected = nearInit.some(
      (r) => r.seg !== startSeg && hundeNodeBySeg.has(r.seg)
    );
    if (sameHundeConnected) return;

    const cands: Array<{ seg: DepressedRoadSegInput; atStart: boolean; dot: number; sameOsm: boolean }> = [];
    for (let i = 0; i < nearInit.length; i++) {
      const nb = nearInit[i];
      if (nb.seg === startSeg || nb.seg.isBridge || protectedSegs.has(nb.seg)) continue;
      const inDir = depEndDir(nb.seg, nb.atStart);
      const dot = inDir.x * out.x + inDir.z * out.z;
      const sameOsm = nb.seg.osmId === startSeg.osmId;
      if (!sameOsm && dot < 0.5) continue;
      cands.push({ seg: nb.seg, atStart: nb.atStart, dot, sameOsm });
    }
    if (cands.length === 0) return;

    cands.sort((a, b) => {
      if (a.sameOsm !== b.sameOsm) return a.sameOsm ? -1 : 1;
      if (b.dot !== a.dot) return b.dot - a.dot;
      return a.seg.osmId - b.seg.osmId;
    });

    const seen = new Set<DepressedRoadSegInput>([startSeg]);
    let cur = cands[0];
    let distSoFar = 0;
    while (cur && distSoFar < maxTraceM) {
      if (seen.has(cur.seg)) break;
      seen.add(cur.seg);
      includedSet.add(cur.seg);
      distSoFar += cur.seg.totalLen;
      const exitAtStart = !cur.atStart;
      const ox = exitAtStart ? cur.seg.startX : cur.seg.endX;
      const oz = exitAtStart ? cur.seg.startZ : cur.seg.endZ;
      if (distSoFar >= maxTraceM) {
        farAnchorKeys.add(depSnapKey(ox, oz, 0.5));
        break;
      }
      if (hasCoverageAt) {
        const probes: Array<[number, number]> = [[ox + 3, oz], [ox - 3, oz], [ox, oz + 3], [ox, oz - 3]];
        if (probes.some(([px, pz]) => !hasCoverageAt(px, pz))) {
          farAnchorKeys.add(depSnapKey(ox, oz, 0.5));
          break;
        }
      }
      const fwd = depEndDir(cur.seg, exitAtStart);
      const nextNear = findNearEp(ox, oz, connectTol);
      const nextCands: Array<{ seg: DepressedRoadSegInput; atStart: boolean; dot: number; sameOsm: boolean }> = [];
      for (let i = 0; i < nextNear.length; i++) {
        const nb = nextNear[i];
        if (nb.seg === cur.seg || nb.seg.isBridge || protectedSegs.has(nb.seg) || seen.has(nb.seg)) continue;
        const inDir = depEndDir(nb.seg, nb.atStart);
        const dot = inDir.x * fwd.x + inDir.z * fwd.z;
        const sameOsm = nb.seg.osmId === cur.seg.osmId;
        if (!sameOsm && dot < 0.5) continue;
        nextCands.push({ seg: nb.seg, atStart: nb.atStart, dot, sameOsm });
      }
      if (nextCands.length === 0) {
        farAnchorKeys.add(depSnapKey(ox, oz, 0.5));
        break;
      }
      nextCands.sort((a, b) => {
        if (a.sameOsm !== b.sameOsm) return a.sameOsm ? -1 : 1;
        if (b.dot !== a.dot) return b.dot - a.dot;
        return a.seg.osmId - b.seg.osmId;
      });
      cur = nextCands[0];
    }
  };

  for (let i = 0; i < hundeSegs.length; i++) {
    traceFromEnd(hundeSegs[i], true);
    traceFromEnd(hundeSegs[i], false);
  }

  const includedSegs = Array.from(includedSet).sort((a, b) => a.osmId - b.osmId || a.id.localeCompare(b.id));

  // 3. Sample all included segments every `spacingM` into a unified 1D graph
  interface DepNode {
    idx: number;
    wx: number;
    wz: number;
    groundY: number;
    targetMaxY: number;
    envY: number;
    y: number;
    isCrossing: boolean;
    isAnchor: boolean;
    distFromCrossing: number;
    neighbors: Array<{ to: number; ds: number }>;
    osmIds: Set<number>;
  }
  interface DepEdgeRef {
    seg: DepressedRoadSegInput;
    nodeIndices: number[];
    dists: number[];
  }

  const nodes: DepNode[] = [];
  const nodeMap = new Map<string, number>();
  const getOrCreateNode = (wx: number, wz: number, roadClass: number, osmId: number): number => {
    const key = depSnapKey(wx, wz, 0.25);
    const existing = nodeMap.get(key);
    if (existing !== undefined) {
      nodes[existing].osmIds.add(osmId);
      return existing;
    }
    const groundY = sampleFieldY(wx, wz, roadClass) + roadSurfaceLiftM;
    const idx = nodes.length;
    nodes.push({
      idx,
      wx: Math.round(wx * 10) * 0.1,
      wz: Math.round(wz * 10) * 0.1,
      groundY,
      targetMaxY: groundY,
      envY: groundY,
      y: groundY,
      isCrossing: false,
      isAnchor: false,
      distFromCrossing: Infinity,
      neighbors: [],
      osmIds: new Set([osmId]),
    });
    nodeMap.set(key, idx);
    return idx;
  };

  const edgeRefs: DepEdgeRef[] = [];
  for (let si = 0; si < includedSegs.length; si++) {
    const seg = includedSegs[si];
    const outX: number[] = [];
    const outZ: number[] = [];
    const outD: number[] = [];
    for (let i = 0; i < seg.xs.length - 1; i++) {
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
    outX.push(seg.xs[seg.xs.length - 1]);
    outZ.push(seg.zs[seg.zs.length - 1]);
    outD.push(seg.dists[seg.dists.length - 1]);

    const idxs: number[] = [];
    const ds: number[] = [];
    for (let k = 0; k < outX.length; k++) {
      const ni = getOrCreateNode(outX[k], outZ[k], seg.roadClass, seg.osmId);
      if (idxs.length === 0 || idxs[idxs.length - 1] !== ni) {
        idxs.push(ni);
        ds.push(outD[k]);
      }
    }
    if (idxs.length < 2) continue;
    edgeRefs.push({ seg, nodeIndices: idxs, dists: ds });
    for (let k = 0; k < idxs.length - 1; k++) {
      const a = nodes[idxs[k]];
      const b = nodes[idxs[k + 1]];
      const segDs = Math.max(0.05, ds[k + 1] - ds[k]);
      a.neighbors.push({ to: b.idx, ds: segDs });
      b.neighbors.push({ to: a.idx, ds: segDs });
    }
  }

  // 3b. Connect hunde-to-hunde T-junctions where an endpoint of one depressed road joins
  //     the interior of another depressed road (e.g. a ramp exiting from an underpass).
  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    if (!hundeNodeBySeg.has(er.seg)) continue;
    const endNodes = [er.nodeIndices[0], er.nodeIndices[er.nodeIndices.length - 1]];
    for (let eIdx = 0; eIdx < 2; eIdx++) {
      const nA = nodes[endNodes[eIdx]];
      let bestNode = -1;
      let bestDist = Infinity;
      for (let ej = 0; ej < edgeRefs.length; ej++) {
        if (ei === ej) continue;
        const other = edgeRefs[ej];
        if (!hundeNodeBySeg.has(other.seg)) continue;
        if (other.seg.osmId === er.seg.osmId) continue;
        const tol = Math.max(other.seg.halfW + 1.5, 4.0);
        if (
          nA.wx < other.seg.minX - tol || nA.wx > other.seg.maxX + tol ||
          nA.wz < other.seg.minZ - tol || nA.wz > other.seg.maxZ + tol
        ) {
          continue;
        }
        for (let k = 0; k < other.nodeIndices.length; k++) {
          const nB = nodes[other.nodeIndices[k]];
          const d = Math.hypot(nA.wx - nB.wx, nA.wz - nB.wz);
          if (d <= tol && d < bestDist) {
            bestDist = d;
            bestNode = nB.idx;
          }
        }
      }
      if (bestNode >= 0 && bestNode !== nA.idx) {
        const alreadyLinked = nA.neighbors.some((nb) => nb.to === bestNode);
        if (!alreadyLinked) {
          const linkDs = Math.max(0.1, bestDist);
          nA.neighbors.push({ to: bestNode, ds: linkDs });
          nodes[bestNode].neighbors.push({ to: nA.idx, ds: linkDs });
        }
      }
    }
  }

  // 4. Apply exact crossing depression targets from `decisionDesnivel`
  const crossingNodeIdxs: number[] = [];
  const upperWidthByOsm = new Map<number, number>();
  for (let i = 0; i < allRoads.length; i++) {
    const s = allRoads[i];
    const prev = upperWidthByOsm.get(s.osmId) ?? 0;
    if (s.halfW * 2 > prev) upperWidthByOsm.set(s.osmId, s.halfW * 2);
  }

  const roundaboutElevations =
    options?.roundaboutElevations ??
    (options?.sampleTerrainY && desnivel.roundaboutRings && desnivel.roundaboutRings.length > 0
      ? computeRoundaboutRingElevations(desnivel, options.sampleTerrainY)
      : []);

  for (let ci = 0; ci < depressCrossings.length; ci++) {
    const c = depressCrossings[ci];
    const ringRefY =
      roundaboutElevations.length > 0
        ? findRoundaboutTargetForCrossing(roundaboutElevations, c)
        : null;
    const upperRefY =
      (ringRefY !== null ? ringRefY : sampleFieldY(c.wx, c.wz, 2)) + roadSurfaceLiftM;
    const gapM = Math.max(DESNIVEL_LEVEL_STEP_M, c.upperOffsetM - c.lowerOffsetM);
    const targetY = upperRefY - gapM;
    let upperHalfW = 4.0;
    for (let oi = 0; oi < c.upperOsmIds.length; oi++) {
      const w = upperWidthByOsm.get(c.upperOsmIds[oi]);
      if (w !== undefined && w * 0.5 > upperHalfW) upperHalfW = w * 0.5;
    }
    const flatHalfM = Math.max(5.0, Math.min(12.0, upperHalfW + 3.0));
    const lowerOsmSet = new Set<number>(c.lowerOsmIds);

    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      let matchesLower = false;
      for (const oid of nd.osmIds) {
        if (lowerOsmSet.has(oid)) {
          matchesLower = true;
          break;
        }
      }
      if (!matchesLower) continue;
      const d = Math.hypot(nd.wx - c.wx, nd.wz - c.wz);
      if (d <= flatHalfM) {
        const clampedTarget = Math.min(nd.groundY - 0.1, targetY);
        if (clampedTarget < nd.targetMaxY) {
          nd.targetMaxY = clampedTarget;
        }
        if (!nd.isCrossing) {
          nd.isCrossing = true;
          crossingNodeIdxs.push(i);
        }
      }
    }
  }

  if (crossingNodeIdxs.length === 0) return empty;

  // 4b. Flat-trench gap-fill between crossings on the same road within 2 * minRampLen (167.5 m)
  //     so closely-spaced crossings (e.g. both sides of a roundabout) don't form a hump.
  const gapFillMaxDistM = 2.0 * (DESNIVEL_LEVEL_STEP_M / maxSlopeBase);
  const crossingSet = new Set<number>(crossingNodeIdxs);
  for (let sIdx = 0; sIdx < crossingNodeIdxs.length; sIdx++) {
    const start = crossingNodeIdxs[sIdx];
    const startNode = nodes[start];
    const dist = new Float64Array(nodes.length);
    dist.fill(Infinity);
    const prev = new Int32Array(nodes.length);
    prev.fill(-1);
    dist[start] = 0;
    const queue: number[] = [start];
    const inQ = new Uint8Array(nodes.length);
    inQ[start] = 1;
    for (let qi = 0; qi < queue.length; qi++) {
      const uIdx = queue[qi];
      inQ[uIdx] = 0;
      const u = nodes[uIdx];
      if (dist[uIdx] >= gapFillMaxDistM) continue;
      for (let e = 0; e < u.neighbors.length; e++) {
        const nb = u.neighbors[e];
        // Follow only nodes sharing an osmId to avoid dragging orthogonal branches flat
        let sharesOsm = false;
        for (const oid of startNode.osmIds) {
          if (nodes[nb.to].osmIds.has(oid)) {
            sharesOsm = true;
            break;
          }
        }
        if (!sharesOsm) continue;
        const nd = dist[uIdx] + nb.ds;
        if (nd <= gapFillMaxDistM && nd < dist[nb.to] - 1e-6) {
          dist[nb.to] = nd;
          prev[nb.to] = uIdx;
          if (!inQ[nb.to]) {
            inQ[nb.to] = 1;
            queue.push(nb.to);
          }
        }
      }
    }
    for (let tIdx = 0; tIdx < crossingNodeIdxs.length; tIdx++) {
      const end = crossingNodeIdxs[tIdx];
      if (end <= start) continue;
      if (!Number.isFinite(dist[end]) || dist[end] <= 0.1 || dist[end] > gapFillMaxDistM) continue;
      const endNode = nodes[end];
      const totalD = dist[end];
      let cur = prev[end];
      while (cur >= 0 && cur !== start) {
        const t = dist[cur] / totalD;
        const interp = startNode.targetMaxY * (1 - t) + endNode.targetMaxY * t;
        const capped = Math.min(nodes[cur].groundY - 0.1, interp);
        if (capped < nodes[cur].targetMaxY) {
          nodes[cur].targetMaxY = capped;
        }
        cur = prev[cur];
      }
    }
  }

  // 5. Distance from nearest crossing node (SPFA) to decide far-end ground anchors
  const spfaQ: number[] = [];
  const inSpfa = new Uint8Array(nodes.length);
  for (let i = 0; i < crossingNodeIdxs.length; i++) {
    const idx = crossingNodeIdxs[i];
    nodes[idx].distFromCrossing = 0;
    spfaQ.push(idx);
    inSpfa[idx] = 1;
  }
  for (let qi = 0; qi < spfaQ.length; qi++) {
    const uIdx = spfaQ[qi];
    inSpfa[uIdx] = 0;
    const u = nodes[uIdx];
    for (let e = 0; e < u.neighbors.length; e++) {
      const nb = u.neighbors[e];
      const nd = u.distFromCrossing + nb.ds;
      if (nd < nodes[nb.to].distFromCrossing - 1e-6) {
        nodes[nb.to].distFromCrossing = nd;
        if (!inSpfa[nb.to]) {
          inSpfa[nb.to] = 1;
          spfaQ.push(nb.to);
        }
      }
    }
  }

  const minAnchorDist12 = DESNIVEL_LEVEL_STEP_M / maxSlopeRelaxed; // ~55.8 m
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    if (crossingSet.has(i) || nd.targetMaxY < nd.groundY - 0.1) continue;
    const isFarTagged = farAnchorKeys.has(depSnapKey(nd.wx, nd.wz, 0.5));
    if (isFarTagged && nd.distFromCrossing >= minAnchorDist12) {
      nd.isAnchor = true;
    }
  }

  // 6. Solve each connected component independently: <= 8% first, relax to <= 12% only if needed
  const compId = new Int32Array(nodes.length);
  compId.fill(-1);
  let numComps = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (compId[i] >= 0) continue;
    const q = [i];
    compId[i] = numComps;
    for (let qi = 0; qi < q.length; qi++) {
      const u = nodes[q[qi]];
      for (let e = 0; e < u.neighbors.length; e++) {
        const to = u.neighbors[e].to;
        if (compId[to] < 0) {
          compId[to] = numComps;
          q.push(to);
        }
      }
    }
    numComps++;
  }

  const maxPasses = Math.min(Math.max(nodes.length * 2, 64), 480);
  const compSlopes = new Float64Array(numComps);
  compSlopes.fill(maxSlopeBase);

  const propagateEnvelopeForComp = (cid: number, compIndices: number[], slope: number): boolean => {
    for (let k = 0; k < compIndices.length; k++) {
      const nd = nodes[compIndices[k]];
      nd.envY = nd.targetMaxY;
    }
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      const fwd = (pass & 1) === 0;
      const start = fwd ? 0 : compIndices.length - 1;
      const end = fwd ? compIndices.length : -1;
      const step = fwd ? 1 : -1;
      for (let k = start; k !== end; k += step) {
        const u = nodes[compIndices[k]];
        // Only propagate downward from genuinely depressed nodes so unrelated steep
        // surface roads (e.g. a 9-11% hill past the ramp merge point) never force an
        // unnecessary 8% -> 12% relaxation on the depressed ramp itself.
        if (u.envY >= u.groundY - 1e-4 && u.targetMaxY >= u.groundY - 1e-4) continue;
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const v = nodes[nb.to];
          if (compId[nb.to] !== cid) continue;
          const cand = u.envY + slope * nb.ds;
          if (cand < v.envY - 1e-6) {
            v.envY = cand;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    for (let k = 0; k < compIndices.length; k++) {
      const nd = nodes[compIndices[k]];
      if (nd.isAnchor && nd.envY < nd.groundY - 0.15) {
        return false;
      }
    }
    return true;
  };

  const compNodesList: number[][] = Array.from({ length: numComps }, () => []);
  for (let i = 0; i < nodes.length; i++) compNodesList[compId[i]].push(i);

  for (let cid = 0; cid < numComps; cid++) {
    const idxs = compNodesList[cid];
    const hasDepression = idxs.some((idx) => nodes[idx].targetMaxY < nodes[idx].groundY - 0.05);
    if (!hasDepression) continue;
    const fitsBase = propagateEnvelopeForComp(cid, idxs, maxSlopeBase);
    if (!fitsBase) {
      compSlopes[cid] = maxSlopeRelaxed;
      propagateEnvelopeForComp(cid, idxs, maxSlopeRelaxed);
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    nodes[i].y = nodes[i].envY;
  }

  // 7. Gentle smoothing + curvature limiter (<= 4% / 5 m) while respecting y <= targetMaxY & y <= groundY
  const triples: Array<{ a: number; b: number; c: number; ds1: number; ds2: number; maxSlope: number }> = [];
  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const idxs = er.nodeIndices;
    const ds = er.dists;
    const sl = compSlopes[compId[idxs[0]]];
    for (let k = 1; k < idxs.length - 1; k++) {
      triples.push({
        a: idxs[k - 1],
        b: idxs[k],
        c: idxs[k + 1],
        ds1: Math.max(0.1, ds[k] - ds[k - 1]),
        ds2: Math.max(0.1, ds[k + 1] - ds[k]),
        maxSlope: sl,
      });
    }
  }

  const clampDepSlopes = (passes: number) => {
    for (let pass = 0; pass < passes; pass++) {
      let changed = false;
      const fwd = (pass & 1) === 0;
      const start = fwd ? 0 : nodes.length - 1;
      const end = fwd ? nodes.length : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        const u = nodes[i];
        const maxSl = compSlopes[compId[i]];
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const v = nodes[nb.to];
          const isDep = u.y < u.groundY - 0.05 || v.y < v.groundY - 0.05;
          if (!isDep) continue;
          const maxDiff = maxSl * nb.ds;
          const dy = v.y - u.y;
          if (dy > maxDiff + 1e-5) {
            v.y = Math.min(v.targetMaxY, u.y + maxDiff);
            changed = true;
          } else if (-dy > maxDiff + 1e-5) {
            u.y = Math.min(u.targetMaxY, v.y + maxDiff);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };

  for (let iter = 0; iter < 24; iter++) {
    const fwd = (iter & 1) === 0;
    const start = fwd ? 0 : triples.length - 1;
    const end = fwd ? triples.length : -1;
    const step = fwd ? 1 : -1;
    for (let ti = start; ti !== end; ti += step) {
      const tr = triples[ti];
      const b = nodes[tr.b];
      if (b.isCrossing || b.isAnchor) continue;
      if (b.envY >= b.groundY - 0.05) continue;
      const linY = (nodes[tr.a].y * tr.ds2 + nodes[tr.c].y * tr.ds1) / (tr.ds1 + tr.ds2);
      const nextY = Math.min(b.targetMaxY, Math.max(b.envY - 0.25, b.y + 0.45 * (linY - b.y)));
      b.y = Math.min(b.groundY, nextY);
    }
    clampDepSlopes(4);
  }
  // Final hard clamp guaranteeing crossing clearance and slope cap
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    if (nd.y > nd.targetMaxY) nd.y = nd.targetMaxY;
    if (nd.y > nd.groundY) nd.y = nd.groundY;
    if (nd.isAnchor) nd.y = nd.groundY;
  }
  clampDepSlopes(Math.min(Math.max(nodes.length, 32), 200));

  // 8. Export solved depressed edges
  const edges: SolvedGroupEdge[] = [];
  const edgesByOsmId = new Map<number, SolvedGroupEdge[]>();
  const depressedOsmIds = new Set<number>();

  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const idxs = er.nodeIndices;
    const m = idxs.length;
    let maxDrop = 0;
    for (let k = 0; k < m; k++) {
      const d = nodes[idxs[k]].groundY - nodes[idxs[k]].y;
      if (d > maxDrop) maxDrop = d;
    }
    if (maxDrop <= 0.02) continue;

    const xs = new Float64Array(m);
    const zs = new Float64Array(m);
    const ys = new Float64Array(m);
    const groundYs = new Float64Array(m);
    const dists = new Float64Array(m);
    const reqMinYs = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const nd = nodes[idxs[k]];
      xs[k] = nd.wx;
      zs[k] = nd.wz;
      ys[k] = nd.y;
      groundYs[k] = nd.groundY;
      dists[k] = er.dists[k];
      reqMinYs[k] = nd.targetMaxY;
    }
    const se: SolvedGroupEdge = {
      edgeKey: `dep:${er.seg.id}`,
      osmId: er.seg.osmId,
      tileKey: er.seg.tileKey,
      roadIdx: er.seg.roadIdx,
      isBridge: false,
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
      minClearanceM: null,
    };
    edges.push(se);
    depressedOsmIds.add(se.osmId);
    let arr = edgesByOsmId.get(se.osmId);
    if (!arr) {
      arr = [];
      edgesByOsmId.set(se.osmId, arr);
    }
    arr.push(se);
  }

  // Map each crossing's upper OSM IDs to all depressed edges belonging to its lower OSM IDs
  const edgesByUpperOsmId = new Map<number, SolvedGroupEdge[]>();
  for (let ci = 0; ci < depressCrossings.length; ci++) {
    const c = depressCrossings[ci];
    const depSet = new Set<SolvedGroupEdge>();
    for (let li = 0; li < c.lowerOsmIds.length; li++) {
      const list = edgesByOsmId.get(c.lowerOsmIds[li]);
      if (!list) continue;
      for (let k = 0; k < list.length; k++) depSet.add(list[k]);
    }
    if (depSet.size === 0) continue;
    for (let ui = 0; ui < c.upperOsmIds.length; ui++) {
      const uOsm = c.upperOsmIds[ui];
      let arr = edgesByUpperOsmId.get(uOsm);
      if (!arr) {
        arr = [];
        edgesByUpperOsmId.set(uOsm, arr);
      }
      depSet.forEach((e) => {
        if (!arr!.includes(e)) arr!.push(e);
      });
    }
  }

  // 8b. Report depressed edges that ran out of length to return to ground at <= 12% slope
  const insufficientLengthRoads: InsufficientDepressedRampReport[] = [];
  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const idxs = er.nodeIndices;
    const m = idxs.length;
    if (m < 2) continue;
    let maxDrop = 0;
    let worstDistToCrossing = Infinity;
    let hasShortfallEnd = false;
    for (let k = 0; k < m; k++) {
      const nd = nodes[idxs[k]];
      const drop = nd.groundY - nd.y;
      if (drop > maxDrop) maxDrop = drop;
      const isEnd = k === 0 || k === m - 1;
      const isOpenTerminal =
        isEnd && (nd.isAnchor || nd.neighbors.length <= 1) && !nd.isCrossing;
      if (isOpenTerminal && drop > 0.15 && nd.distFromCrossing < minAnchorDist12) {
        hasShortfallEnd = true;
        if (nd.distFromCrossing < worstDistToCrossing) {
          worstDistToCrossing = nd.distFromCrossing;
        }
      }
    }
    if (!hasShortfallEnd || maxDrop <= 0.15) continue;
    let maxSl = 0;
    for (let k = 1; k < m; k++) {
      const ds = er.dists[k] - er.dists[k - 1];
      if (ds < 0.25) continue;
      const u = nodes[idxs[k - 1]];
      const v = nodes[idxs[k]];
      if (u.y >= u.groundY - 0.05 && v.y >= v.groundY - 0.05) continue;
      const sl = Math.abs(v.y - u.y) / ds;
      if (sl > maxSl) maxSl = sl;
    }
    insufficientLengthRoads.push({
      osmId: er.seg.osmId,
      tileKey: er.seg.tileKey,
      edgeKey: `dep:${er.seg.id}`,
      distToAnchorM: Number((Number.isFinite(worstDistToCrossing) ? worstDistToCrossing : er.dists[m - 1]).toFixed(1)),
      maxDropM: Number(maxDrop.toFixed(2)),
      requiredLen12M: Number((maxDrop / maxSlopeRelaxed).toFixed(1)),
      achievedSlopePct: Number((maxSl * 100).toFixed(2)),
    });
  }

  return {
    edges,
    edgesByOsmId,
    edgesByUpperOsmId,
    depressedOsmIds,
    ...(insufficientLengthRoads.length > 0 ? { insufficientLengthRoads } : {}),
  };
}

// ============================================================================
// Kink-free depressed profile application & ramp-zone junction lowering (exp)
// ============================================================================

export interface DepressedSideStreetShortfall {
  junctionId: string;
  osmId: number;
  dropM: number;
  availableLenM: number;
  requiredLen12M: number;
}

export interface LowerRampJunctionsResult {
  loweredJunctionIds: Set<string>;
  modifiedSideStreetProfiles: Set<number>;
  insufficientSideStreets: DepressedSideStreetShortfall[];
}

function edgeMaxSlope(edge: SolvedGroupEdge): number {
  let maxSl = 0;
  for (let k = 1; k < edge.ys.length; k++) {
    const ds = edge.dists[k] - edge.dists[k - 1];
    if (ds < 0.25) continue;
    const uDep = edge.ys[k - 1] < edge.groundYs[k - 1] - 0.05;
    const vDep = edge.ys[k] < edge.groundYs[k] - 0.05;
    if (!uDep && !vDep) continue;
    const sl = Math.abs(edge.ys[k] - edge.ys[k - 1]) / ds;
    if (sl > maxSl) maxSl = sl;
  }
  return maxSl;
}

/**
 * Applies solved world-space depressed road heights to a local `ConformedRoadProfile`
 * without introducing blend-cutoff kinks where the road's smoothed surface (`p.ys`) sits
 * above the solver's `sample.groundY` (e.g. from corridor averaging across carriageways).
 *
 * Enforces the solver's ramp slope cap (`<= 8%`, or `<= 12%` if the solver itself relaxed
 * this edge beyond `8%`) directly along `p.dists` while propagating strictly downward so
 * underpass clearances are never reduced.
 */
export function applyDepressedProfileAndRampCapExperimental(
  p: ConformedRoadProfile,
  desnivelDepEdges: ReadonlyArray<SolvedGroupEdge>,
  tileCenterX: number,
  tileCenterZ: number,
  sampleEdge: (
    wx: number,
    wz: number,
    edge: SolvedGroupEdge,
    maxDistM: number
  ) => { y: number; groundY: number } | null
): boolean {
  const n = p.count;
  if (n < 2 || desnivelDepEdges.length === 0) return false;

  const origY = new Float32Array(n);
  const origL = new Float32Array(n);
  const origR = new Float32Array(n);
  const targetY = new Float64Array(n);
  const isDepStation = new Uint8Array(n);
  let anyDep = false;
  let usedRelaxed = false;

  for (let k = 0; k < n; k++) {
    origY[k] = p.ys[k];
    origL[k] = p.leftYs[k];
    origR[k] = p.rightYs[k];
    targetY[k] = p.ys[k];
    const wx = p.xs[k] + tileCenterX;
    const wz = p.zs[k] + tileCenterZ;
    let bestY: number | null = null;
    for (let ei = 0; ei < desnivelDepEdges.length; ei++) {
      const edge = desnivelDepEdges[ei];
      const sample = sampleEdge(wx, wz, edge, 1.5);
      if (!sample) continue;
      const drop = sample.groundY - sample.y;
      if (drop <= 0.02) continue;
      if (edgeMaxSlope(edge) > DESNIVEL_MAX_RAMP_SLOPE + 0.005) {
        usedRelaxed = true;
      }
      if (sample.y < origY[k] - 0.005 && (bestY === null || sample.y < bestY)) {
        bestY = sample.y;
      }
    }
    if (bestY !== null) {
      targetY[k] = bestY;
      isDepStation[k] = 1;
      anyDep = true;
    }
  }
  if (!anyDep) return false;

  // Enforce the ramp slope cap (8% base, 12% only if the solver edge relaxed) strictly
  // downward along the actual local profile stations `p.dists` so any offset between
  // `origY` and `sample.groundY` fades out smoothly instead of snapping in one segment.
  const maxSl = usedRelaxed ? 0.12 : DESNIVEL_MAX_RAMP_SLOPE;
  const maxPasses = Math.min(Math.max(n * 2, 16), 120);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    const fwd = (pass & 1) === 0;
    const start = fwd ? 0 : n - 1;
    const end = fwd ? n - 1 : 0;
    const step = fwd ? 1 : -1;
    for (let k = start; k !== end; k += step) {
      const nk = k + step;
      if (targetY[k] >= origY[k] - 0.01 && !isDepStation[k]) continue;
      const ds = Math.abs(p.dists[nk] - p.dists[k]);
      if (ds < 0.05) continue;
      const allowed = targetY[k] + maxSl * ds;
      if (allowed < targetY[nk] - 1e-5) {
        targetY[nk] = allowed;
        changed = true;
      }
    }
    if (pass >= 1 && !changed) break;
  }

  let anyModified = false;
  for (let k = 0; k < n; k++) {
    const ny = Math.min(origY[k], targetY[k]);
    const delta = origY[k] - ny;
    if (delta <= 0.005) continue;
    const blend = delta >= 0.5 ? 1.0 : delta / 0.5;
    p.ys[k] = ny;
    p.leftYs[k] = ny + (origL[k] - origY[k]) * (1 - blend);
    p.rightYs[k] = ny + (origR[k] - origY[k]) * (1 - blend);
    anyModified = true;
  }
  return anyModified;
}

/**
 * Lowers any non-bridge junction that sits inside a depressed road's ramp zone (joining
 * at least one depressed vehicular road with at least one non-depressed, non-bridge side
 * or parallel street), and blends only the first stretch of each connected side street
 * smoothly at <= 12% slope so the junction never pins the depressed road up to street level.
 *
 * Uses world-space `desnivelDepressedEdges` whenever available so lowered junction heights
 * are identical on both sides of any tile border.
 */
export function lowerJunctionsForDepressedRampsExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  junctions: ReadonlyArray<ComputedJunction>,
  depressedProfiles: ReadonlySet<number>,
  tileCenterX: number,
  tileCenterZ: number,
  recomputeNormals: (p: ConformedRoadProfile) => void,
  worldDepressedEdgesByOsm?: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>,
  maxSideSlope = 0.12
): LowerRampJunctionsResult {
  const loweredJunctionIds = new Set<string>();
  const modifiedSideStreetProfiles = new Set<number>();
  const insufficientSideStreets: DepressedSideStreetShortfall[] = [];
  if ((depressedProfiles.size === 0 && (!worldDepressedEdgesByOsm || worldDepressedEdgesByOsm.size === 0)) || junctions.length === 0) {
    return { loweredJunctionIds, modifiedSideStreetProfiles, insufficientSideStreets };
  }

  interface BoundLegEntry {
    pi: number;
    atStart: boolean;
    endIdx: number;
    cutX: number;
    cutZ: number;
    leftX: number;
    leftZ: number;
    rightX: number;
    rightZ: number;
    isBridge: boolean;
    isDepressed: boolean;
  }

  const legsByJunc = new Map<ComputedJunction, BoundLegEntry[]>();
  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    if (!p || p.count < 2 || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const b = bindings[pi];
    if (!b) continue;
    const isDep = depressedProfiles.has(pi);
    if (b.startJunction && b.startLeg && (b.startVirtualDistM ?? 0) === 0) {
      let arr = legsByJunc.get(b.startJunction);
      if (!arr) {
        arr = [];
        legsByJunc.set(b.startJunction, arr);
      }
      arr.push({
        pi,
        atStart: true,
        endIdx: 0,
        cutX: b.startLeg.cutX,
        cutZ: b.startLeg.cutZ,
        leftX: b.startLeg.leftX,
        leftZ: b.startLeg.leftZ,
        rightX: b.startLeg.rightX,
        rightZ: b.startLeg.rightZ,
        isBridge: p.isBridge,
        isDepressed: isDep,
      });
    }
    if (b.endJunction && b.endLeg && (b.endVirtualDistM ?? 0) === 0) {
      let arr = legsByJunc.get(b.endJunction);
      if (!arr) {
        arr = [];
        legsByJunc.set(b.endJunction, arr);
      }
      arr.push({
        pi,
        atStart: false,
        endIdx: p.count - 1,
        cutX: b.endLeg.cutX,
        cutZ: b.endLeg.cutZ,
        leftX: b.endLeg.leftX,
        leftZ: b.endLeg.leftZ,
        rightX: b.endLeg.rightX,
        rightZ: b.endLeg.rightZ,
        isBridge: p.isBridge,
        isDepressed: isDep,
      });
    }
  }

  const sampleWorldDepY = (osmId: number, wx: number, wz: number): number | null => {
    const list = worldDepressedEdgesByOsm?.get(osmId);
    if (!list || list.length === 0) return null;
    let bestD = 1.5;
    let bestY: number | null = null;
    for (let ei = 0; ei < list.length; ei++) {
      const e = list[ei];
      for (let k = 0; k < e.xs.length - 1; k++) {
        const ax = e.xs[k];
        const az = e.zs[k];
        const bx = e.xs[k + 1];
        const bz = e.zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const l2 = vx * vx + vz * vz;
        const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((wx - ax) * vx + (wz - az) * vz) / l2)) : 0;
        const d = Math.hypot(wx - (ax + vx * t), wz - (az + vz * t));
        if (d <= bestD) {
          const drop = (e.groundYs[k] + (e.groundYs[k + 1] - e.groundYs[k]) * t) - (e.ys[k] + (e.ys[k + 1] - e.ys[k]) * t);
          if (drop > 0.02) {
            bestD = d;
            bestY = e.ys[k] + (e.ys[k + 1] - e.ys[k]) * t;
          }
        }
      }
    }
    return bestY;
  };

  const sampleAnyWorldDepLegY = (
    wx: number,
    wz: number,
    dirX: number,
    dirZ: number
  ): number | null => {
    if (!worldDepressedEdgesByOsm || worldDepressedEdgesByOsm.size === 0) return null;
    let bestD = 1.5;
    let bestY: number | null = null;
    worldDepressedEdgesByOsm.forEach((list) => {
      for (let ei = 0; ei < list.length; ei++) {
        const e = list[ei];
        for (let k = 0; k < e.xs.length - 1; k++) {
          const ax = e.xs[k];
          const az = e.zs[k];
          const bx = e.xs[k + 1];
          const bz = e.zs[k + 1];
          const vx = bx - ax;
          const vz = bz - az;
          const l2 = vx * vx + vz * vz;
          if (l2 <= 1e-8) continue;
          const len = Math.sqrt(l2);
          const dot = Math.abs((vx * dirX + vz * dirZ) / len);
          if (dot < 0.7) continue;
          const t = Math.max(0, Math.min(1, ((wx - ax) * vx + (wz - az) * vz) / l2));
          const d = Math.hypot(wx - (ax + vx * t), wz - (az + vz * t));
          if (d <= bestD) {
            const gy = e.groundYs[k] + (e.groundYs[k + 1] - e.groundYs[k]) * t;
            const ey = e.ys[k] + (e.ys[k + 1] - e.ys[k]) * t;
            if (gy - ey > 0.02) {
              bestD = d;
              bestY = ey;
            }
          }
        }
      }
    });
    return bestY;
  };

  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    const entries = legsByJunc.get(j) ?? [];
    // Never lower a junction carrying a bridge deck
    if (entries.some((e) => e.isBridge)) continue;
    const depEntries = entries.filter((e) => e.isDepressed);
    const sideEntries = entries.filter((e) => !e.isDepressed);

    // Case A: All-depressed junction (e.g. fork/merge inside a trench, zero at-grade legs).
    // Fit the junction plane directly to its depressed legs in world coordinates so both
    // sides of a tile border agree and every leg connects smoothly with minimal step.
    if (sideEntries.length === 0 && (depEntries.length > 0 || (worldDepressedEdgesByOsm && worldDepressedEdgesByOsm.size > 0 && j.legs.length >= 2))) {
      // For border-straddling junctions with zero local entries, check world depressed edges directly.
      const ptsX: number[] = [];
      const ptsZ: number[] = [];
      const ptsY: number[] = [];
      const weights: number[] = [];
      const matchedLocalLegIdx = new Set<number>();
      let allJLegsDepressed = j.legs.length > 0;
      let anyDropBelowCurrent = false;

      if (depEntries.length > 0) {
        for (let di = 0; di < depEntries.length; di++) {
          const de = depEntries[di];
          const dp = profiles[de.pi];
          const worldY = sampleWorldDepY(dp.road.osmId, de.cutX + tileCenterX, de.cutZ + tileCenterZ);
          const depY = worldY !== null ? Math.min(worldY, dp.ys[de.endIdx]) : dp.ys[de.endIdx];
          if (depY - evalJunctionSurfaceY(j, de.cutX, de.cutZ) < -0.05) {
            anyDropBelowCurrent = true;
          }
          ptsX.push(de.cutX);
          ptsZ.push(de.cutZ);
          ptsY.push(depY);
          weights.push(Math.max(1.0, dp.halfW * 2));
          for (let li = 0; li < j.legs.length; li++) {
            const leg = j.legs[li];
            if (Math.hypot(leg.cutX - de.cutX, leg.cutZ - de.cutZ) < 0.25) {
              matchedLocalLegIdx.add(li);
            }
          }
        }
      }

      // Also include any remaining geometric legs matched by world depressed edges so
      // border-straddling all-depressed junctions compute an identical plane on both tiles.
      for (let li = 0; li < j.legs.length; li++) {
        if (matchedLocalLegIdx.has(li)) continue;
        const leg = j.legs[li];
        const wy = sampleAnyWorldDepLegY(leg.cutX + tileCenterX, leg.cutZ + tileCenterZ, leg.dirX, leg.dirZ);
        if (wy !== null) {
          if (wy - evalJunctionSurfaceY(j, leg.cutX, leg.cutZ) < -0.05) {
            anyDropBelowCurrent = true;
          }
          ptsX.push(leg.cutX);
          ptsZ.push(leg.cutZ);
          ptsY.push(wy);
          weights.push(Math.max(1.0, leg.widthM));
        } else {
          allJLegsDepressed = false;
        }
      }

      // Skip if no leg dropped meaningfully, or if any geometric leg is not depressed
      // (so mixed junctions straddling a tile border keep Case B behavior).
      if (!anyDropBelowCurrent || ptsX.length === 0 || !allJLegsDepressed) continue;

      const fitted = fitJunctionPlane(j.centerX, j.centerZ, ptsX, ptsZ, ptsY, weights, 0.12);
      const mutableJ = j as { surfaceY: number; planeSlopeX: number; planeSlopeZ: number };
      mutableJ.surfaceY = fitted.a;
      mutableJ.planeSlopeX = fitted.bx;
      mutableJ.planeSlopeZ = fitted.bz;
      loweredJunctionIds.add(j.id);

      // Lock each local depressed leg endpoint smoothly to the fitted junction plane (<= 8.5% fade)
      const maxDepFadeSlope = 0.085;
      for (let di = 0; di < depEntries.length; di++) {
        const de = depEntries[di];
        const dp = profiles[de.pi];
        const db = bindings[de.pi];
        const last = dp.count - 1;
        const totalLen = dp.dists[last];
        const targetC = evalJunctionSurfaceY(j, de.cutX, de.cutZ);
        const targetL = evalJunctionSurfaceY(
          j,
          de.atStart ? de.rightX : de.leftX,
          de.atStart ? de.rightZ : de.leftZ
        );
        const targetR = evalJunctionSurfaceY(
          j,
          de.atStart ? de.leftX : de.rightX,
          de.atStart ? de.leftZ : de.rightZ
        );
        const residual = targetC - dp.ys[de.endIdx];
        const dL = targetL - dp.leftYs[de.endIdx];
        const dR = targetR - dp.rightYs[de.endIdx];
        if (Math.abs(residual) <= 0.002 && Math.abs(dL) <= 0.002 && Math.abs(dR) <= 0.002) continue;

        const otherBound = de.atStart
          ? Boolean(db?.endJunction && db?.endLeg && (db.endVirtualDistM ?? 0) === 0)
          : Boolean(db?.startJunction && db?.startLeg && (db.startVirtualDistM ?? 0) === 0);
        const availLen = otherBound ? totalLen * 0.5 : totalLen;
        const maxBankDelta = Math.max(Math.abs(dL), Math.abs(dR));
        const fadeLen = Math.max(
          0.5,
          Math.min(
            availLen,
            Math.max(Math.abs(residual) / maxDepFadeSlope, maxBankDelta / 0.02)
          )
        );

        dp.ys[de.endIdx] = targetC;
        dp.leftYs[de.endIdx] = targetL;
        dp.rightYs[de.endIdx] = targetR;
        for (let step = 1; step < dp.count; step++) {
          const k = de.atStart ? step : last - step;
          const dFromEnd = de.atStart ? dp.dists[k] : totalLen - dp.dists[k];
          if (dFromEnd >= fadeLen) break;
          const w = 1 - dFromEnd / fadeLen;
          dp.ys[k] += residual * w;
          dp.leftYs[k] += dL * w;
          dp.rightYs[k] += dR * w;
        }
        recomputeNormals(dp);
      }
      continue;
    }

    // Case B: Mixed junction (at least one depressed leg + at least one at-grade side street).
    if (entries.length < 2 || depEntries.length === 0 || sideEntries.length === 0) continue;

    // Lower junction strictly to match the lowest depressed leg's solved elevation there
    let minDelta = 0;
    for (let di = 0; di < depEntries.length; di++) {
      const de = depEntries[di];
      const dp = profiles[de.pi];
      const worldY = sampleWorldDepY(dp.road.osmId, de.cutX + tileCenterX, de.cutZ + tileCenterZ);
      const depY = worldY !== null ? Math.min(worldY, dp.ys[de.endIdx]) : dp.ys[de.endIdx];
      const curJY = evalJunctionSurfaceY(j, de.cutX, de.cutZ);
      const delta = depY - curJY;
      if (delta < minDelta) minDelta = delta;
    }
    if (minDelta >= -0.05) continue;

    (j as { surfaceY: number }).surfaceY += minDelta;
    loweredJunctionIds.add(j.id);

    // Blend only the first stretch of each non-depressed side/parallel street at <= 12%
    for (let si = 0; si < sideEntries.length; si++) {
      const se = sideEntries[si];
      const sp = profiles[se.pi];
      const sb = bindings[se.pi];
      const last = sp.count - 1;
      const totalLen = sp.dists[last];
      const otherBound = se.atStart
        ? Boolean(sb?.endJunction && sb?.endLeg && (sb.endVirtualDistM ?? 0) === 0)
        : Boolean(sb?.startJunction && sb?.startLeg && (sb.startVirtualDistM ?? 0) === 0);
      const availLen = otherBound ? totalLen * 0.5 : totalLen;

      const targetC = evalJunctionSurfaceY(j, se.cutX, se.cutZ);
      const targetL = evalJunctionSurfaceY(
        j,
        se.atStart ? se.rightX : se.leftX,
        se.atStart ? se.rightZ : se.leftZ
      );
      const targetR = evalJunctionSurfaceY(
        j,
        se.atStart ? se.leftX : se.rightX,
        se.atStart ? se.leftZ : se.rightZ
      );

      const dropM = sp.ys[se.endIdx] - targetC;
      if (Math.abs(dropM) <= 0.005) continue;

      const reqLen12 = Math.abs(dropM) / maxSideSlope;
      if (reqLen12 > availLen + 0.05) {
        insufficientSideStreets.push({
          junctionId: j.id,
          osmId: sp.road.osmId,
          dropM: Number(Math.abs(dropM).toFixed(2)),
          availableLenM: Number(availLen.toFixed(1)),
          requiredLen12M: Number(reqLen12.toFixed(1)),
        });
      }

      // Linear <= 12% ramp from the lowered junction endpoint, strictly limited to the
      // first stretch up to `availLen` without forcing a steeper slope if too short.
      const sign = dropM > 0 ? 1 : -1;
      const origEndC = sp.ys[se.endIdx];
      const origEndL = sp.leftYs[se.endIdx];
      const origEndR = sp.rightYs[se.endIdx];
      const dC = targetC - origEndC;
      const dL = targetL - origEndL;
      const dR = targetR - origEndR;
      const absDC = Math.abs(dC) || 1;

      const origYs = otherBound ? new Float32Array(sp.ys) : null;
      const origLeftYs = otherBound ? new Float32Array(sp.leftYs) : null;
      const origRightYs = otherBound ? new Float32Array(sp.rightYs) : null;

      sp.ys[se.endIdx] = targetC;
      sp.leftYs[se.endIdx] = targetL;
      sp.rightYs[se.endIdx] = targetR;

      let truncatedAtHalf = false;
      for (let step = 1; step < sp.count; step++) {
        const k = se.atStart ? step : last - step;
        const dFromEnd = se.atStart ? sp.dists[k] : totalLen - sp.dists[k];
        const maxReach = targetC + sign * maxSideSlope * dFromEnd;
        const shouldAdjust = sign > 0 ? sp.ys[k] > maxReach + 1e-4 : sp.ys[k] < maxReach - 1e-4;
        if (dFromEnd > availLen) {
          if (otherBound && shouldAdjust) {
            truncatedAtHalf = true;
          }
          break;
        }
        if (!shouldAdjust) break;
        const appliedDeltaC = maxReach - sp.ys[k];
        const ratio = Math.max(0, Math.min(1, Math.abs(appliedDeltaC) / absDC));
        sp.ys[k] = maxReach;
        sp.leftYs[k] += dL * ratio;
        sp.rightYs[k] += dR * ratio;
      }

      // If a both-ends-bound street could not rejoin within half-length at <= 12%,
      // stopping at `availLen` would create a sheer vertical cliff mid-road.
      // Distribute the endpoint delta linearly across the full segment instead so
      // both locked junctions match smoothly with zero vertical discontinuity.
      if (truncatedAtHalf && origYs && origLeftYs && origRightYs && totalLen > 1e-4) {
        for (let step = 1; step < last; step++) {
          const k = se.atStart ? step : last - step;
          const dFromEnd = se.atStart ? sp.dists[k] : totalLen - sp.dists[k];
          const w = Math.max(0, Math.min(1, 1 - dFromEnd / totalLen));
          sp.ys[k] = origYs[k] + dC * w;
          sp.leftYs[k] = origLeftYs[k] + dL * w;
          sp.rightYs[k] = origRightYs[k] + dR * w;
        }
      }

      modifiedSideStreetProfiles.add(se.pi);
      recomputeNormals(sp);
    }
  }

  return { loweredJunctionIds, modifiedSideStreetProfiles, insufficientSideStreets };
}

// ============================================================================
// Depressed-road trench retaining walls (experimental only)
// ============================================================================

export const TRENCH_WALL_MIN_DEPTH_M = 0.5;

export interface BuildTrenchWallsInput {
  profiles: ReadonlyArray<ConformedRoadProfile>;
  depressedProfiles: ReadonlySet<number>;
  rawGrid: DecodedHeightGrid;
  tileSizeM: number;
  sampleRawHeightY: (grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number) => number;
  sidewalkWidthM: number;
  footBuryM: number;
  minLengthM: number;
  minDepthM?: number;
  /** Optional tile junctions so trench wall stations inside/facing co-level sunken junctions are suppressed. */
  junctions?: ReadonlyArray<ComputedJunction>;
}

interface TrenchWallStation {
  x: number;
  z: number;
  nx: number;
  nz: number;
  baseY: number;
  natY: number;
  depth: number;
  osmId: number;
  keep: boolean;
}

interface TrenchWallChainPiece {
  pts: TrenchWallStation[];
  startKey: string;
  endKey: string;
  osmId: number;
}

/**
 * Generates vertical retaining walls (`RetainingWallPolyline`, `kind: 'cut'`, `isTrench: true`)
 * along both outer sides of depressed (`hunde`) roads, extending from the road/sidewalk outer
 * edge up to ungraded natural terrain (`rawGrid`).
 *
 * General geometric rules:
 * - Derived strictly from `rawGrid` so walls are identical across tile borders.
 * - Suppresses interior median stations where another depressed road occupies the same trench.
 * - Fades smoothly down on ramps and disappears where `natY - baseY < minDepthM` (~0.5 m).
 * - Chains adjacent depressed segments sharing endpoints before enforcing `minLengthM` (8 m).
 */
export function buildTrenchRetainingWalls(input: BuildTrenchWallsInput): RetainingWallPolyline[] {
  const {
    profiles,
    depressedProfiles,
    rawGrid,
    tileSizeM,
    sampleRawHeightY,
    sidewalkWidthM,
    footBuryM,
    minLengthM,
    minDepthM = TRENCH_WALL_MIN_DEPTH_M,
    junctions,
  } = input;

  if (!depressedProfiles || depressedProfiles.size === 0 || profiles.length === 0) return [];
  const half = tileSizeM * 0.5;
  const maxCoord = half - 0.02;

  // Precollect all depressed road segments for interior-median suppression
  interface DepSeg {
    ax: number;
    az: number;
    bx: number;
    bz: number;
    ay: number;
    by: number;
    halfSpan: number;
    pi: number;
    osmId: number;
  }
  const depSegs: DepSeg[] = [];
  depressedProfiles.forEach((pi) => {
    const p = profiles[pi];
    if (!p || p.count < 2 || p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) return;
    const swW = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? sidewalkWidthM : 0;
    const halfSpan = p.halfW + swW + 1.0;
    for (let k = 0; k < p.count - 1; k++) {
      depSegs.push({
        ax: p.xs[k],
        az: p.zs[k],
        bx: p.xs[k + 1],
        bz: p.zs[k + 1],
        ay: p.ys[k],
        by: p.ys[k + 1],
        halfSpan,
        pi,
        osmId: p.road.osmId,
      });
    }
  });
  if (depSegs.length === 0) return [];

  // Precollect junction sub-polygons (including clippedHoles and extraClippedPolys) for sunken-junction suppression.
  interface SunkenJunctionSub {
    j: ComputedJunction;
    outerX: ReadonlyArray<number>;
    outerZ: ReadonlyArray<number>;
    holes: ReadonlyArray<{ x: ReadonlyArray<number>; z: ReadonlyArray<number> }>;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    pad: number;
  }
  const pointInRing = (
    px: number,
    pz: number,
    xs: ReadonlyArray<number>,
    zs: ReadonlyArray<number>
  ): boolean => {
    const n = Math.min(xs.length, zs.length);
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = xs[i];
      const zi = zs[i];
      const xj = xs[j];
      const zj = zs[j];
      if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const distToRing = (
    px: number,
    pz: number,
    xs: ReadonlyArray<number>,
    zs: ReadonlyArray<number>
  ): number => {
    const n = Math.min(xs.length, zs.length);
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const d = pointToSegDist2D(px, pz, xs[i], zs[i], xs[k], zs[k]).dist;
      if (d < best) best = d;
    }
    return best;
  };
  const inSubPoly = (sub: SunkenJunctionSub, px: number, pz: number): boolean => {
    if (!pointInRing(px, pz, sub.outerX, sub.outerZ)) return false;
    for (let hi = 0; hi < sub.holes.length; hi++) {
      if (pointInRing(px, pz, sub.holes[hi].x, sub.holes[hi].z)) return false;
    }
    return true;
  };
  const distToSubBoundary = (sub: SunkenJunctionSub, px: number, pz: number): number => {
    let best = distToRing(px, pz, sub.outerX, sub.outerZ);
    for (let hi = 0; hi < sub.holes.length; hi++) {
      const dh = distToRing(px, pz, sub.holes[hi].x, sub.holes[hi].z);
      if (dh < best) best = dh;
    }
    return best;
  };

  const sunkenJuncSubs: SunkenJunctionSub[] = [];
  if (junctions && junctions.length > 0) {
    const pushSub = (
      j: ComputedJunction,
      outerX: ReadonlyArray<number>,
      outerZ: ReadonlyArray<number>,
      holes: ReadonlyArray<{ x: ReadonlyArray<number>; z: ReadonlyArray<number> }>,
      pad: number
    ) => {
      const n = Math.min(outerX.length, outerZ.length);
      if (n < 3) return;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const x = outerX[i];
        const z = outerZ[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      sunkenJuncSubs.push({ j, outerX, outerZ, holes, minX, maxX, minZ, maxZ, pad });
    };
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const hasSidewalkLeg = j.legs.some((leg) => leg.roadClass >= 1 && leg.roadClass <= 3);
      const pad = (hasSidewalkLeg ? sidewalkWidthM : 0) + 1.0;
      pushSub(j, j.polyX, j.polyZ, j.clippedHoles ?? [], pad);
      if (j.extraClippedPolys && j.extraClippedPolys.length > 0) {
        for (let ei = 0; ei < j.extraClippedPolys.length; ei++) {
          const ep = j.extraClippedPolys[ei];
          pushSub(j, ep.polyX, ep.polyZ, ep.holes ?? [], pad);
        }
      }
    }
  }

  const isInsideOtherDepressedTrench = (
    wx: number,
    wz: number,
    nx: number,
    nz: number,
    baseY: number,
    natY: number,
    selfPi: number,
    selfOsmId: number
  ): boolean => {
    for (let i = 0; i < depSegs.length; i++) {
      const s = depSegs[i];
      if (s.pi === selfPi || s.osmId === selfOsmId) continue;
      const pad = s.halfSpan;
      const minX = (s.ax < s.bx ? s.ax : s.bx) - pad;
      const maxX = (s.ax > s.bx ? s.ax : s.bx) + pad;
      const minZ = (s.az < s.bz ? s.az : s.bz) - pad;
      const maxZ = (s.az > s.bz ? s.az : s.bz) + pad;
      if (wx < minX || wx > maxX || wz < minZ || wz > maxZ) continue;
      const vx = s.bx - s.ax;
      const vz = s.bz - s.az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((wx - s.ax) * vx + (wz - s.az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.ax + vx * t;
      const pz = s.az + vz * t;
      const dist = Math.hypot(wx - px, wz - pz);
      if (dist <= pad) {
        const otherY = s.ay + (s.by - s.ay) * t;
        if (Math.abs(otherY - baseY) <= 2.75) {
          return true;
        }
      }
    }
    for (let i = 0; i < sunkenJuncSubs.length; i++) {
      const sub = sunkenJuncSubs[i];
      if (
        wx < sub.minX - sub.pad ||
        wx > sub.maxX + sub.pad ||
        wz < sub.minZ - sub.pad ||
        wz > sub.maxZ + sub.pad
      ) {
        continue;
      }
      const jY = evalJunctionSurfaceY(sub.j, wx, wz);
      if (!Number.isFinite(jY) || Math.abs(jY - baseY) > 2.75) continue;
      // Only treat as a sunken junction when its deck sits meaningfully below natural terrain.
      if (jY > natY - minDepthM) continue;
      if (inSubPoly(sub, wx, wz)) return true;
      const d0 = distToSubBoundary(sub, wx, wz);
      if (d0 <= 0.65) return true;
      if (d0 <= sub.pad) {
        // Suppress only when the wall's outward normal faces INTO the sunken junction across its sidewalk.
        const d1 = distToSubBoundary(sub, wx + nx * 0.5, wz + nz * 0.5);
        if (d1 < d0 - 0.15) return true;
        for (let step = 0.8; step <= sub.pad; step += 0.6) {
          if (inSubPoly(sub, wx + nx * step, wz + nz * step)) return true;
        }
      }
    }
    return false;
  };

  const snapKey = (x: number, z: number): string => `${Math.round(x * 2)}_${Math.round(z * 2)}`;
  const pieces: TrenchWallChainPiece[] = [];
  const sortedPi = Array.from(depressedProfiles).sort((a, b) => a - b);

  for (let spi = 0; spi < sortedPi.length; spi++) {
    const pi = sortedPi[spi];
    const p = profiles[pi];
    if (!p || p.count < 2 || p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const swW = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? sidewalkWidthM : 0;

    for (let side = 0; side < 2; side++) {
      const isLeft = side === 0;
      const stations: TrenchWallStation[] = [];
      for (let k = 0; k < p.count; k++) {
        const ox = isLeft ? p.lOffX[k] : p.rOffX[k];
        const oz = isLeft ? p.lOffZ[k] : p.rOffZ[k];
        const oLen = Math.hypot(ox, oz) || 1;
        const nx = ox / oLen;
        const nz = oz / oLen;
        const wx = p.xs[k] + ox + nx * swW;
        const wz = p.zs[k] + oz + nz * swW;
        const baseY = isLeft ? p.leftYs[k] : p.rightYs[k];

        // Sample raw terrain clamped to tile bounds so border vertices are strictly symmetric
        const cx = Math.max(-half, Math.min(half, wx));
        const cz = Math.max(-half, Math.min(half, wz));
        const raw0 = sampleRawHeightY(rawGrid, tileSizeM, cx, cz);
        const bx1 = Math.max(-half, Math.min(half, wx + nx * 1.0));
        const bz1 = Math.max(-half, Math.min(half, wz + nz * 1.0));
        const raw1 = sampleRawHeightY(rawGrid, tileSizeM, bx1, bz1);
        const natY = Math.max(raw0, raw1);
        const depth = natY - baseY;

        const inBounds = Math.abs(wx) <= maxCoord && Math.abs(wz) <= maxCoord;
        const isMedian = inBounds && isInsideOtherDepressedTrench(wx, wz, nx, nz, baseY, natY, pi, p.road.osmId);
        const keep = inBounds && !isMedian && depth >= minDepthM;

        stations.push({
          x: wx,
          z: wz,
          nx,
          nz,
          baseY,
          natY,
          depth,
          osmId: p.road.osmId,
          keep,
        });
      }

      // Extract contiguous kept runs from this profile-side
      let runStart = -1;
      const flush = (a: number, b: number) => {
        if (b - a < 1) return;
        const sub = stations.slice(a, b + 1);
        pieces.push({
          pts: sub,
          startKey: snapKey(sub[0].x, sub[0].z),
          endKey: snapKey(sub[sub.length - 1].x, sub[sub.length - 1].z),
          osmId: p.road.osmId,
        });
      };
      for (let k = 0; k < stations.length; k++) {
        if (stations[k].keep) {
          if (runStart < 0) runStart = k;
        } else if (runStart >= 0) {
          flush(runStart, k - 1);
          runStart = -1;
        }
      }
      if (runStart >= 0) flush(runStart, stations.length - 1);
    }
  }

  if (pieces.length === 0) return [];

  // Chain compatible pieces whose endpoints meet within 0.6 m with aligned outward normals
  const adj = new Map<string, number[]>();
  const addAdj = (key: string, idx: number) => {
    let arr = adj.get(key);
    if (!arr) {
      arr = [];
      adj.set(key, arr);
    }
    arr.push(idx);
  };
  for (let i = 0; i < pieces.length; i++) {
    addAdj(pieces[i].startKey, i);
    addAdj(pieces[i].endKey, i);
  }

  const used = new Uint8Array(pieces.length);
  const out: RetainingWallPolyline[] = [];

  const trace = (seedIdx: number, seedRev: boolean) => {
    const chain: TrenchWallStation[] = [];
    const osmSet = new Set<number>();
    let cur = seedIdx;
    let rev = seedRev;
    while (cur >= 0 && !used[cur]) {
      used[cur] = 1;
      const pc = pieces[cur];
      osmSet.add(pc.osmId);
      const pts = pc.pts;
      if (!rev) {
        for (let k = 0; k < pts.length; k++) {
          if (chain.length > 0 && k === 0) {
            const prev = chain[chain.length - 1];
            if (Math.hypot(pts[k].x - prev.x, pts[k].z - prev.z) < 0.05) continue;
          }
          chain.push(pts[k]);
        }
      } else {
        for (let k = pts.length - 1; k >= 0; k--) {
          if (chain.length > 0 && k === pts.length - 1) {
            const prev = chain[chain.length - 1];
            if (Math.hypot(pts[k].x - prev.x, pts[k].z - prev.z) < 0.05) continue;
          }
          chain.push(pts[k]);
        }
      }
      const exitKey = rev ? pc.startKey : pc.endKey;
      const last = chain[chain.length - 1];
      const candidates = adj.get(exitKey);
      let nextIdx = -1;
      let nextRev = false;
      if (candidates) {
        for (let ci = 0; ci < candidates.length; ci++) {
          const cand = candidates[ci];
          if (used[cand]) continue;
          const cp = pieces[cand];
          const candRev = cp.endKey === exitKey && cp.startKey !== exitKey;
          const entry = candRev ? cp.pts[cp.pts.length - 1] : cp.pts[0];
          if (Math.hypot(last.x - entry.x, last.z - entry.z) > 0.65) continue;
          if (last.nx * entry.nx + last.nz * entry.nz < 0.3) continue;
          nextIdx = cand;
          nextRev = candRev;
          break;
        }
      }
      cur = nextIdx;
      rev = nextRev;
    }

    if (chain.length < 2) return;
    let totalLen = 0;
    for (let i = 1; i < chain.length; i++) {
      totalLen += Math.hypot(chain[i].x - chain[i - 1].x, chain[i].z - chain[i - 1].z);
    }
    if (totalLen < minLengthM) return;

    const m = chain.length;
    const xs = new Float32Array(m);
    const zs = new Float32Array(m);
    const nxs = new Float32Array(m);
    const nzs = new Float32Array(m);
    const yTops = new Float32Array(m);
    const yBots = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const st = chain[i];
      xs[i] = st.x;
      zs[i] = st.z;
      nxs[i] = st.nx;
      nzs[i] = st.nz;
      const copingFade = Math.max(0, Math.min(1, (st.depth - minDepthM) / 1.0));
      const yBot = st.baseY - footBuryM;
      const yTop = Math.max(yBot + 0.3, st.natY + 0.15 * copingFade);
      yBots[i] = yBot;
      yTops[i] = yTop;
    }

    out.push({
      kind: 'cut',
      closed: false,
      xs,
      zs,
      nxs,
      nzs,
      yTops,
      yBots,
      lengthM: totalLen,
      sourceRoadOsmIds: Array.from(osmSet),
      isTrench: true,
    });
  };

  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const ds = adj.get(pieces[i].startKey)?.length ?? 0;
    const de = adj.get(pieces[i].endKey)?.length ?? 0;
    if (ds <= 1) trace(i, false);
    else if (de <= 1) trace(i, true);
  }
  for (let i = 0; i < pieces.length; i++) {
    if (!used[i]) trace(i, false);
  }

  return out;
}

// ============================================================================
// Straighten street-level (`a_nivel`) bridge decks over terrain dips / trenches
// ============================================================================

export interface StraightenANivelNodeLike {
  y: number;
  groundY: number;
  isBridge: boolean;
  neighbors: ReadonlyArray<{ to: number; ds: number }>;
}

export interface StraightenANivelEdgeLike {
  seg: { isBridge: boolean };
  nodeIndices: ReadonlyArray<number>;
  dists: ReadonlyArray<number>;
}

/**
 * Replaces raw `groundY` copying on street-level (`a_nivel`) bridge decks with smooth,
 * border-invariant linear/harmonic interpolation between abutment anchors so the deck never
 * dips into a DSM depression carved by an underpass beneath it.
 *
 * If the straight chord between abutments still exceeds `maxSlopeBase` (8%), gently relaxes
 * and smooths the connected `a_nivel` access edges (keeping far-end anchors fixed at `groundY`)
 * using `maxSlopeBase` first, falling back to `maxSlopeRelaxed` (12%) if needed.
 *
 * Returns `true` if any non-bridge access node was adjusted (so callers apply those smoothed
 * access profiles to prevent abutment steps).
 */
export function straightenANivelBridgeNodes(
  nodes: ReadonlyArray<StraightenANivelNodeLike>,
  edgeRefs: ReadonlyArray<StraightenANivelEdgeLike>,
  maxSlopeBase = 0.08,
  maxSlopeRelaxed = 0.12,
  maxAccessDeltaM = 3.5
): { adjustedAccess: boolean; maxBridgeSlope: number } {
  const n = nodes.length;
  if (n === 0 || edgeRefs.length === 0) return { adjustedAccess: false, maxBridgeSlope: 0 };

  // Start all nodes on their smoothed street-level groundY
  for (let i = 0; i < n; i++) {
    nodes[i].y = nodes[i].groundY;
  }

  // Classify bridge edges vs access edges, and detect abutment / far-end anchor nodes
  const onBridge = new Uint8Array(n);
  const onAccess = new Uint8Array(n);
  for (let ei = 0; ei < edgeRefs.length; ei++) {
    const er = edgeRefs[ei];
    const flag = er.seg.isBridge ? onBridge : onAccess;
    for (let k = 0; k < er.nodeIndices.length; k++) {
      flag[er.nodeIndices[k]] = 1;
    }
  }

  // A node is a bridge anchor if it lies on a bridge edge AND either touches an access edge
  // or is a bridge-only terminal (degree <= 1 among bridge-graph neighbors).
  const isBridgeAnchor = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!onBridge[i]) continue;
    if (onAccess[i] || nodes[i].neighbors.length <= 1) {
      isBridgeAnchor[i] = 1;
    }
  }

  const harmonicSmooth = (movable: Uint8Array, iters: number) => {
    for (let iter = 0; iter < iters; iter++) {
      let maxChg = 0;
      const fwd = (iter & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      for (let i = start; i !== end; i += step) {
        if (!movable[i]) continue;
        const u = nodes[i];
        let sumW = 0;
        let sumWY = 0;
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const w = 1 / Math.max(0.05, nb.ds);
          sumW += w;
          sumWY += w * nodes[nb.to].y;
        }
        if (sumW > 0) {
          const next = sumWY / sumW;
          const chg = Math.abs(next - u.y);
          if (chg > maxChg) maxChg = chg;
          u.y = next;
        }
      }
      if (maxChg < 1e-4) break;
    }
  };

  const computeMaxBridgeSlope = (): number => {
    let worst = 0;
    for (let ei = 0; ei < edgeRefs.length; ei++) {
      const er = edgeRefs[ei];
      if (!er.seg.isBridge) continue;
      for (let k = 1; k < er.nodeIndices.length; k++) {
        const ds = er.dists[k] - er.dists[k - 1];
        if (ds < 0.25) continue;
        const sl = Math.abs(nodes[er.nodeIndices[k]].y - nodes[er.nodeIndices[k - 1]].y) / ds;
        if (sl > worst) worst = sl;
      }
    }
    return worst;
  };

  // Phase 1: straight harmonic interpolation on interior bridge nodes with abutments fixed at groundY
  const bridgeInterior = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (onBridge[i] && !isBridgeAnchor[i]) bridgeInterior[i] = 1;
  }
  harmonicSmooth(bridgeInterior, 240);

  const chordSlope = computeMaxBridgeSlope();
  if (chordSlope <= maxSlopeRelaxed + 1e-4) {
    return { adjustedAccess: false, maxBridgeSlope: chordSlope };
  }

  // Phase 2: chord between abutments exceeds maxSlopeBase (e.g. steep natural slope across a short span).
  // Gently allow interior abutment & access nodes to smooth symmetrically while holding far-end
  // access terminals fixed at groundY so no step opens where the access road meets neighboring streets.
  const isFarAnchor = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!onBridge[i] && onAccess[i] && nodes[i].neighbors.length <= 1) {
      isFarAnchor[i] = 1;
    }
  }
  const hasMovableAccess = (() => {
    for (let i = 0; i < n; i++) {
      if (onAccess[i] && !isFarAnchor[i]) return true;
    }
    return false;
  })();
  if (!hasMovableAccess) {
    return { adjustedAccess: false, maxBridgeSlope: chordSlope };
  }

  // Save Phase 1 bridge-only straight result in case Phase 2 has no access flexibility
  const savedPhase1 = new Float64Array(n);
  for (let i = 0; i < n; i++) savedPhase1[i] = nodes[i].y;

  const movableAll = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!isFarAnchor[i] && (onBridge[i] || onAccess[i])) {
      movableAll[i] = 1;
    }
  }

  const solveWithSlopeCap = (cap: number): number => {
    for (let i = 0; i < n; i++) nodes[i].y = savedPhase1[i];
    const maxIters = 180;
    for (let iter = 0; iter < maxIters; iter++) {
      let maxChg = 0;
      const fwd = (iter & 1) === 0;
      const start = fwd ? 0 : n - 1;
      const end = fwd ? n : -1;
      const step = fwd ? 1 : -1;
      // Enforce edge slope cap symmetrically between movable neighbors
      for (let i = start; i !== end; i += step) {
        const u = nodes[i];
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const j = nb.to;
          if (j <= i) continue;
          const v = nodes[j];
          const maxDiff = cap * nb.ds;
          const dy = v.y - u.y;
          const absDy = Math.abs(dy);
          if (absDy <= maxDiff + 1e-6) continue;
          const excess = absDy - maxDiff;
          const sign = dy > 0 ? 1 : -1;
          const mU = movableAll[i] === 1;
          const mV = movableAll[j] === 1;
          if (mU && mV) {
            const halfEx = excess * 0.5;
            u.y += sign * halfEx;
            v.y -= sign * halfEx;
            if (halfEx > maxChg) maxChg = halfEx;
          } else if (mU) {
            u.y += sign * excess;
            if (excess > maxChg) maxChg = excess;
          } else if (mV) {
            v.y -= sign * excess;
            if (excess > maxChg) maxChg = excess;
          }
          if (mU && !onBridge[i]) {
            u.y = Math.max(u.groundY - maxAccessDeltaM, Math.min(u.groundY + maxAccessDeltaM, u.y));
          }
          if (mV && !onBridge[j]) {
            v.y = Math.max(v.groundY - maxAccessDeltaM, Math.min(v.groundY + maxAccessDeltaM, v.y));
          }
        }
      }
      // Harmonic pass keeps bridge span straight & ramps smooth
      for (let i = start; i !== end; i += step) {
        if (!movableAll[i]) continue;
        const u = nodes[i];
        let sumW = 0;
        let sumWY = 0;
        for (let e = 0; e < u.neighbors.length; e++) {
          const nb = u.neighbors[e];
          const w = 1 / Math.max(0.05, nb.ds);
          sumW += w;
          sumWY += w * nodes[nb.to].y;
        }
        if (sumW > 0) {
          const rawTarget = sumWY / sumW;
          const target = onBridge[i]
            ? rawTarget
            : Math.max(u.groundY - maxAccessDeltaM, Math.min(u.groundY + maxAccessDeltaM, rawTarget));
          const next = u.y + 0.5 * (target - u.y);
          const chg = Math.abs(next - u.y);
          if (chg > maxChg) maxChg = chg;
          u.y = next;
        }
      }
      if (maxChg < 1e-4) break;
    }
    return computeMaxBridgeSlope();
  };

  let bestSlope = solveWithSlopeCap(maxSlopeBase);
  if (bestSlope > maxSlopeBase + 0.005) {
    const relaxedSlope = solveWithSlopeCap(maxSlopeRelaxed);
    if (relaxedSlope < bestSlope) bestSlope = relaxedSlope;
    else solveWithSlopeCap(maxSlopeBase);
  }

  let adjustedAccess = false;
  for (let i = 0; i < n; i++) {
    if (onAccess[i] && Math.abs(nodes[i].y - nodes[i].groundY) > 0.01) {
      adjustedAccess = true;
      break;
    }
  }
  return { adjustedAccess, maxBridgeSlope: bestSlope };
}

// ============================================================================
// Overpass promotion & trench abutments/wing walls (experimental, gen 55)
// ============================================================================

export const TRENCH_OVERPASS_MIN_CLEARANCE_M = 2.0;
export const MAX_TRENCH_ABUTMENT_HEIGHT_M = 10.5;
const MAX_TRENCH_ABUTMENT_HALF_SPAN_M = 5.0;
const TRENCH_ABUTMENT_WING_LEN_M = 1.6;

export interface PromoteOverTrenchInput {
  profiles: ReadonlyArray<ConformedRoadProfile>;
  depressedProfiles: ReadonlySet<number>;
  junctions: ReadonlyArray<ComputedJunction>;
  worldDepressedEdgesByOsm: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>;
  worldRoadHalfWidthByOsm?: ReadonlyMap<number, number>;
  tileCenterX: number;
  tileCenterZ: number;
  minClearanceM?: number;
}

export interface PromoteOverTrenchResult {
  promotedProfileIndices: Set<number>;
  promotedJunctionIds: Set<string>;
}

interface WorldDepSegFlat {
  osmId: number;
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  tx: number;
  tz: number;
  halfW: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function flattenWorldDepressedSegs(
  worldDepressedEdgesByOsm: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>,
  worldRoadHalfWidthByOsm?: ReadonlyMap<number, number>
): WorldDepSegFlat[] {
  const segs: WorldDepSegFlat[] = [];
  worldDepressedEdgesByOsm.forEach((list) => {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.xs.length < 2) continue;
      const hw = worldRoadHalfWidthByOsm?.get(e.osmId) ?? e.halfW;
      for (let k = 0; k < e.xs.length - 1; k++) {
        const ax = e.xs[k];
        const az = e.zs[k];
        const ay = e.ys[k];
        const bx = e.xs[k + 1];
        const bz = e.zs[k + 1];
        const by = e.ys[k + 1];
        const len = Math.hypot(bx - ax, bz - az) || 1;
        segs.push({
          osmId: e.osmId,
          ax,
          az,
          ay,
          bx,
          bz,
          by,
          tx: (bx - ax) / len,
          tz: (bz - az) / len,
          halfW: hw,
          minX: Math.min(ax, bx) - hw,
          maxX: Math.max(ax, bx) + hw,
          minZ: Math.min(az, bz) - hw,
          maxZ: Math.max(az, bz) + hw,
        });
      }
    }
  });
  return segs;
}

function pointInRingXZLocal(
  px: number,
  pz: number,
  xs: ReadonlyArray<number>,
  zs: ReadonlyArray<number>
): boolean {
  const n = Math.min(xs.length, zs.length);
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i];
    const zi = zs[i];
    const xj = xs[j];
    const zj = zs[j];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Promotes genuine ground-level overpass spans and junctions hanging directly above a depressed
 * (`hunde`) trench corridor to bridge-deck status (`isBridge = true, isTrenchOverpass = true` on
 * profiles; `isBridgeDeck = true` on junctions).
 *
 * Strictly general and world-space:
 * - Never promotes long parallel/frontage ground roads that merely graze a depressed road at one end.
 * - Never promotes ground junctions whose corners merely clip the edge of a trench (leaves them to
 *   `clipJunctionsAgainstLowerLevelRoadsExperimental` for clean cross-border symmetry).
 * - Uses world-origin-aligned sampling so both tiles sharing a border reach the same classification.
 */
export function promoteOverTrenchToBridgeExperimental(
  input: PromoteOverTrenchInput
): PromoteOverTrenchResult {
  const {
    profiles,
    depressedProfiles,
    junctions,
    worldDepressedEdgesByOsm,
    worldRoadHalfWidthByOsm,
    tileCenterX,
    tileCenterZ,
    minClearanceM = TRENCH_OVERPASS_MIN_CLEARANCE_M,
  } = input;

  const promotedProfileIndices = new Set<number>();
  const promotedJunctionIds = new Set<string>();
  const segs = flattenWorldDepressedSegs(worldDepressedEdgesByOsm, worldRoadHalfWidthByOsm);
  if (segs.length === 0) return { promotedProfileIndices, promotedJunctionIds };

  const centerlineClrM = Math.max(2.5, minClearanceM);

  // 1) Promote hanging vehicular road profiles that genuinely span across a depressed carriageway
  const roadSegs: typeof segs = [];
  for (let pi = 0; pi < profiles.length; pi++) {
    if (depressedProfiles.has(pi)) continue;
    const p = profiles[pi];
    if (!p || p.count < 2 || p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;

    let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
    for (let k = 0; k < p.count; k++) {
      const wx = p.xs[k] + tileCenterX;
      const wz = p.zs[k] + tileCenterZ;
      if (wx < pMinX) pMinX = wx;
      if (wx > pMaxX) pMaxX = wx;
      if (wz < pMinZ) pMinZ = wz;
      if (wz > pMaxZ) pMaxZ = wz;
    }
    const pad = p.halfW;
    roadSegs.length = 0;
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si];
      if (s.osmId === p.road.osmId) continue;
      if (s.maxX < pMinX - pad || s.minX > pMaxX + pad || s.maxZ < pMinZ - pad || s.minZ > pMaxZ + pad) continue;
      roadSegs.push(s);
    }
    if (roadSegs.length === 0) continue;

    let totalLen = 0;
    let overLen = 0;
    let crossesTransverse = false;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = p.xs[k] + tileCenterX;
      const az = p.zs[k] + tileCenterZ;
      const bx = p.xs[k + 1] + tileCenterX;
      const bz = p.zs[k + 1] + tileCenterZ;
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 1e-4) continue;
      const rtx = (bx - ax) / segLen;
      const rtz = (bz - az) / segLen;
      totalLen += segLen;
      const mx = 0.5 * (ax + bx);
      const mz = 0.5 * (az + bz);
      const my = 0.5 * (p.ys[k] + p.ys[k + 1]);
      let segOver = false;
      for (let si = 0; si < roadSegs.length; si++) {
        const s = roadSegs[si];
        if (mx < s.minX - pad || mx > s.maxX + pad || mz < s.minZ - pad || mz > s.maxZ + pad) continue;
        const r = pointToSegDist2D(mx, mz, s.ax, s.az, s.bx, s.bz);
        const depY = s.ay + (s.by - s.ay) * r.t;
        const clearance = my - depY;
        const absDot = Math.abs(rtx * s.tx + rtz * s.tz);
        const isParallelFlank = absDot >= 0.78 && r.dist > s.halfW;
        if (clearance >= minClearanceM && r.dist <= s.halfW + pad - 0.1 && !isParallelFlank) {
          segOver = true;
          if (clearance >= centerlineClrM && r.dist <= s.halfW + 0.5 && absDot < 0.78) {
            crossesTransverse = true;
          }
        }
      }
      if (segOver) overLen += segLen;
    }

    const overRatio = overLen / Math.max(1e-4, totalLen);
    if (
      overLen > 0 &&
      (overRatio >= 0.45 ||
        (crossesTransverse && totalLen <= 45.0 && overLen >= 2.0) ||
        (crossesTransverse && totalLen <= 12.0 && overLen >= 1.0))
    ) {
      const mutableP = p as { isBridge: boolean; isTrenchOverpass?: boolean };
      mutableP.isBridge = true;
      mutableP.isTrenchOverpass = true;
      promotedProfileIndices.add(pi);
    }
  }

  // 2) Promote junctions that genuinely sit directly over a depressed carriageway (center inside
  //    corridor OR >= 50% of world-aligned polygon samples overhang). Edge-grazing junctions remain
  //    ground junctions so `clipJunctionsAgainstLowerLevelRoadsExperimental` trims them cleanly.
  const isOverDepressedList = (wx: number, wz: number, deckY: number, list: typeof segs): boolean => {
    for (let si = 0; si < list.length; si++) {
      const s = list[si];
      if (wx < s.minX || wx > s.maxX || wz < s.minZ || wz > s.maxZ) continue;
      const r = pointToSegDist2D(wx, wz, s.ax, s.az, s.bx, s.bz);
      const depY = s.ay + (s.by - s.ay) * r.t;
      if (deckY - depY >= minClearanceM && r.dist <= s.halfW) {
        return true;
      }
    }
    return false;
  };

  const sampleStepM = 1.5;
  const jSegs: typeof segs = [];
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (j.isBridgeDeck || j.polyX.length < 3) continue;

    // Fast bbox pre-filter against all depressed segments
    const jMinWX = j.minX + tileCenterX;
    const jMaxWX = j.maxX + tileCenterX;
    const jMinWZ = j.minZ + tileCenterZ;
    const jMaxWZ = j.maxZ + tileCenterZ;
    jSegs.length = 0;
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si];
      if (s.maxX < jMinWX || s.minX > jMaxWX || s.maxZ < jMinWZ || s.minZ > jMaxWZ) continue;
      jSegs.push(s);
    }
    if (jSegs.length === 0) continue;

    const cWX = j.centerX + tileCenterX;
    const cWZ = j.centerZ + tileCenterZ;
    const cY = evalJunctionSurfaceY(j, j.centerX, j.centerZ);
    let hangsOver = isOverDepressedList(cWX, cWZ, cY, jSegs);

    if (!hangsOver) {
      let totalSamples = 0;
      let hitSamples = 0;
      const wxStart = Math.ceil(jMinWX / sampleStepM) * sampleStepM;
      const wzStart = Math.ceil(jMinWZ / sampleStepM) * sampleStepM;
      for (let wx = wxStart; wx <= jMaxWX; wx += sampleStepM) {
        const lx = wx - tileCenterX;
        for (let wz = wzStart; wz <= jMaxWZ; wz += sampleStepM) {
          const lz = wz - tileCenterZ;
          if (!pointInRingXZLocal(lx, lz, j.polyX, j.polyZ)) continue;
          totalSamples++;
          const jY = evalJunctionSurfaceY(j, lx, lz);
          if (isOverDepressedList(wx, wz, jY, jSegs)) hitSamples++;
        }
      }
      if (totalSamples > 0 && hitSamples / totalSamples >= 0.5) {
        hangsOver = true;
      }
    }

    if (hangsOver) {
      (j as { isBridgeDeck?: boolean }).isBridgeDeck = true;
      promotedJunctionIds.add(j.id);
    }
  }

  return { promotedProfileIndices, promotedJunctionIds };
}

export interface OverpassAbutmentSpec {
  /** Tile-local center of abutment wall base line */
  x: number;
  z: number;
  /** Unit tangent direction along the abutment face (across bridge width) */
  tx: number;
  tz: number;
  /** Unit outward normal pointing away from the trench / toward ground embankment */
  nx: number;
  nz: number;
  /** Half-width of the abutment wall (meters) */
  halfSpanM: number;
  /** Top elevation matching bridge deck soffit (y - deckThickness) */
  topY: number;
  /** Bottom elevation buried below trench floor / ground */
  botY: number;
  /** Wall thickness (meters) */
  thicknessM: number;
  /** Angled tapered wing wall length on each flank (meters) */
  wingLenM: number;
}

export interface BuildOverpassAbutmentsInput {
  profiles: ReadonlyArray<ConformedRoadProfile>;
  depressedProfiles: ReadonlySet<number>;
  junctions: ReadonlyArray<ComputedJunction>;
  worldDepressedEdgesByOsm: ReadonlyMap<number, ReadonlyArray<SolvedGroupEdge>>;
  worldRoadHalfWidthByOsm?: ReadonlyMap<number, number>;
  tileCenterX: number;
  tileCenterZ: number;
  tileSizeM: number;
  gradedGrid: DecodedHeightGrid;
  sampleHeightY: (grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number) => number;
  deckThicknessM: number;
  sidewalkWidthM: number;
  minClearanceM?: number;
}

/**
 * Generates compact vertical concrete abutments (`estribos`) and tapered wing walls (`aletas`)
 * ONLY for ground-level overpass spans promoted by `promoteOverTrenchToBridgeExperimental`
 * (`isTrenchOverpass === true`) and genuinely promoted `isBridgeDeck` junctions crossing a trench.
 *
 * Strictly:
 * - Never replaces regular bridge piers under elevated viaducts (skips `!p.isTrenchOverpass` and
 *   any wall taller than `MAX_TRENCH_ABUTMENT_HEIGHT_M`).
 * - Validates full wall span (center, both ends) against depressed carriageways and tile bounds.
 * - Shrinks/omits wing walls if their tips would intrude into a depressed carriageway or tile border.
 */
export function buildOverpassAbutmentsForTrenchExperimental(
  input: BuildOverpassAbutmentsInput
): OverpassAbutmentSpec[] {
  const {
    profiles,
    depressedProfiles,
    junctions,
    worldDepressedEdgesByOsm,
    worldRoadHalfWidthByOsm,
    tileCenterX,
    tileCenterZ,
    tileSizeM,
    gradedGrid,
    sampleHeightY,
    deckThicknessM,
    minClearanceM = TRENCH_OVERPASS_MIN_CLEARANCE_M,
  } = input;

  const segs = flattenWorldDepressedSegs(worldDepressedEdgesByOsm, worldRoadHalfWidthByOsm);
  if (segs.length === 0) return [];

  const halfTile = tileSizeM * 0.5;
  const borderPadM = 0.5;
  const wingAngleRad = (30 * Math.PI) / 180;
  const cosA = Math.cos(wingAngleRad);
  const sinA = Math.sin(wingAngleRad);
  const specs: OverpassAbutmentSpec[] = [];

  const queryDepressedAt = (
    wx: number,
    wz: number,
    refY: number,
    extraPad: number
  ): { hit: boolean; dist: number; depY: number; halfW: number } => {
    let hit = false;
    let bestD = Infinity;
    let bestY = refY;
    let bestHW = 3.5;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (wx < s.minX - extraPad || wx > s.maxX + extraPad || wz < s.minZ - extraPad || wz > s.maxZ + extraPad) continue;
      const r = pointToSegDist2D(wx, wz, s.ax, s.az, s.bx, s.bz);
      const dy = s.ay + (s.by - s.ay) * r.t;
      if (refY - dy < minClearanceM) continue;
      if (r.dist < bestD) {
        bestD = r.dist;
        bestY = dy;
        bestHW = s.halfW;
      }
      if (r.dist <= s.halfW + extraPad) {
        hit = true;
      }
    }
    return { hit, dist: bestD, depY: bestY, halfW: bestHW };
  };

  const inTileBounds = (lx: number, lz: number): boolean =>
    Math.abs(lx) <= halfTile - borderPadM && Math.abs(lz) <= halfTile - borderPadM;

  const pointBlocksDepressedRoad = (lx: number, lz: number, deckY: number, clearanceM = 0.5): boolean => {
    const q = queryDepressedAt(lx + tileCenterX, lz + tileCenterZ, deckY, clearanceM + 1.0);
    return q.dist < q.halfW + clearanceM;
  };

  const tryPush = (rawSpec: OverpassAbutmentSpec) => {
    const h = rawSpec.topY - rawSpec.botY;
    if (h < 0.8 || h > MAX_TRENCH_ABUTMENT_HEIGHT_M) return;

    const deckY = rawSpec.topY + deckThicknessM;
    // Validate center and BOTH ends of the abutment wall stay inside the tile and outside every trench road
    const lEndX = rawSpec.x - rawSpec.tx * rawSpec.halfSpanM;
    const lEndZ = rawSpec.z - rawSpec.tz * rawSpec.halfSpanM;
    const rEndX = rawSpec.x + rawSpec.tx * rawSpec.halfSpanM;
    const rEndZ = rawSpec.z + rawSpec.tz * rawSpec.halfSpanM;
    if (
      !inTileBounds(rawSpec.x, rawSpec.z) ||
      !inTileBounds(lEndX, lEndZ) ||
      !inTileBounds(rEndX, rEndZ)
    ) {
      return;
    }
    if (
      pointBlocksDepressedRoad(rawSpec.x, rawSpec.z, deckY, 0.55) ||
      pointBlocksDepressedRoad(lEndX, lEndZ, deckY, 0.45) ||
      pointBlocksDepressedRoad(rEndX, rEndZ, deckY, 0.45)
    ) {
      return;
    }

    // Clamp/suppress wing walls if either wing tip exits the tile or blocks a depressed road
    let wingLenM = rawSpec.wingLenM;
    if (wingLenM > 0.25) {
      for (const side of [-1, 1] as const) {
        const wtx = side * rawSpec.tx * cosA + rawSpec.nx * sinA;
        const wtz = side * rawSpec.tz * cosA + rawSpec.nz * sinA;
        const anchorX = rawSpec.x + side * rawSpec.tx * rawSpec.halfSpanM;
        const anchorZ = rawSpec.z + side * rawSpec.tz * rawSpec.halfSpanM;
        const tipX = anchorX + wtx * wingLenM;
        const tipZ = anchorZ + wtz * wingLenM;
        if (!inTileBounds(tipX, tipZ) || pointBlocksDepressedRoad(tipX, tipZ, deckY, 0.45)) {
          wingLenM = 0;
          break;
        }
      }
    }

    const dedupDist = Math.max(3.0, Math.min(rawSpec.halfSpanM, 4.5));
    for (let i = 0; i < specs.length; i++) {
      if (Math.hypot(specs[i].x - rawSpec.x, specs[i].z - rawSpec.z) < dedupDist) return;
    }
    specs.push({ ...rawSpec, wingLenM });
  };

  // 1) Abutments ONLY where promoted ground-level trench overpasses (`isTrenchOverpass`) leave the trench
  for (let pi = 0; pi < profiles.length; pi++) {
    if (depressedProfiles.has(pi)) continue;
    const p = profiles[pi];
    if (!p || !p.isBridge || !p.isTrenchOverpass || p.count < 2) continue;

    for (let k = 0; k < p.count - 1; k++) {
      const ax = p.xs[k];
      const az = p.zs[k];
      const bx = p.xs[k + 1];
      const bz = p.zs[k + 1];
      const ay = p.ys[k];
      const by = p.ys[k + 1];
      const qA = queryDepressedAt(ax + tileCenterX, az + tileCenterZ, ay, 0.5);
      const qB = queryDepressedAt(bx + tileCenterX, bz + tileCenterZ, by, 0.5);
      if (qA.hit === qB.hit) continue;

      const inIsA = qA.hit;
      const gx = inIsA ? bx : ax;
      const gz = inIsA ? bz : az;
      const gy = inIsA ? by : ay;
      const ix = inIsA ? ax : bx;
      const iz = inIsA ? az : bz;
      const dx = gx - ix;
      const dz = gz - iz;
      const dLen = Math.hypot(dx, dz) || 1;
      const nx = dx / dLen;
      const nz = dz / dLen;
      const qG = queryDepressedAt(gx + tileCenterX, gz + tileCenterZ, gy, 0.6);
      const pushOut = qG.dist < qG.halfW + 0.75 ? qG.halfW + 0.85 - qG.dist : 0;
      const cx = gx + nx * pushOut;
      const cz = gz + nz * pushOut;
      const tx = -nz;
      const tz = nx;
      const floorY = Math.min(
        sampleHeightY(gradedGrid, tileSizeM, cx, cz),
        Math.min(qA.depY, qB.depY)
      );
      tryPush({
        x: cx,
        z: cz,
        tx,
        tz,
        nx,
        nz,
        halfSpanM: Math.min(MAX_TRENCH_ABUTMENT_HALF_SPAN_M, Math.max(2.0, p.halfW)),
        topY: gy - deckThicknessM + 0.05,
        botY: floorY - 1.0,
        thicknessM: 0.75,
        wingLenM: TRENCH_ABUTMENT_WING_LEN_M,
      });
    }
  }

  // 2) Compact vertical abutments on non-leg edges of promoted bridge-deck junctions facing the trench
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (!j.isBridgeDeck || j.polyX.length < 3) continue;
    const n = j.polyX.length;
    for (let e = 0; e < n; e++) {
      if (j.polyEdgeIsLeg[e]) continue;
      const e1 = (e + 1) % n;
      const ax = j.polyX[e];
      const az = j.polyZ[e];
      const bx = j.polyX[e1];
      const bz = j.polyZ[e1];
      const edgeLen = Math.hypot(bx - ax, bz - az);
      if (edgeLen < 2.2) continue;
      const mx = 0.5 * (ax + bx);
      const mz = 0.5 * (az + bz);
      const deckY = evalJunctionSurfaceY(j, mx, mz);
      const q = queryDepressedAt(mx + tileCenterX, mz + tileCenterZ, deckY, 3.0);
      if (!q.hit || q.dist < q.halfW + 0.65) continue;

      const tx = (bx - ax) / edgeLen;
      const tz = (bz - az) / edgeLen;
      let nx = tz;
      let nz = -tx;
      const cx0 = mx - j.centerX;
      const cz0 = mz - j.centerZ;
      if (nx * cx0 + nz * cz0 < 0) {
        nx = -nx;
        nz = -nz;
      }
      const floorY = Math.min(sampleHeightY(gradedGrid, tileSizeM, mx, mz), q.depY);
      tryPush({
        x: mx,
        z: mz,
        tx,
        tz,
        nx,
        nz,
        halfSpanM: Math.min(4.5, edgeLen * 0.42),
        topY: deckY - deckThicknessM + 0.05,
        botY: floorY - 1.0,
        thicknessM: 0.72,
        wingLenM: 1.4,
      });
    }
  }

  return specs;
}

export const ROUNDABOUT_LEVEL_PERCENTILE = 0.65;
export const MAX_ROUNDABOUT_PLANE_SLOPE = 0.2;

export interface RoundaboutRingElevation {
  key: string;
  osmIds: number[];
  segIds: string[];
  centerX: number;
  centerZ: number;
  radiusM: number;
  /** Center terrain elevation (`planeY0`, equal to evaluating the plane at `(centerX, centerZ)`). */
  targetTerrainY: number;
  /** Robust tilted-plane intercept at `(centerX, centerZ)`. */
  planeY0: number;
  /** Robust tilted-plane slope along world +X (m/m). */
  planeSlopeX: number;
  /** Robust tilted-plane slope along world +Z (m/m). */
  planeSlopeZ: number;
  depressedLowerOsmIds: number[];
  aNivelCrossingKeys: string[];
  samplePtsXZ: Float64Array;
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
}

/** Evaluates a roundabout ring's robust tilted terrain plane at world point `(wx, wz)`. */
export function evalRoundaboutRingTerrainY(
  ring: Pick<
    RoundaboutRingElevation,
    'centerX' | 'centerZ' | 'planeY0' | 'planeSlopeX' | 'planeSlopeZ'
  >,
  wx: number,
  wz: number
): number {
  return (
    ring.planeY0 +
    ring.planeSlopeX * (wx - ring.centerX) +
    ring.planeSlopeZ * (wz - ring.centerZ)
  );
}

function solveSymmetric3x3(
  a00: number,
  a01: number,
  a02: number,
  a11: number,
  a12: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number
): [number, number, number] | null {
  const m = [
    [a00, a01, a02, b0],
    [a01, a11, a12, b1],
    [a02, a12, a22, b2],
  ];
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(m[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const absVal = Math.abs(m[r][col]);
      if (absVal > pivotAbs) {
        pivotAbs = absVal;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-9) return null;
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }
    const diag = m[col][col];
    for (let r = col + 1; r < 3; r++) {
      const factor = m[r][col] / diag;
      for (let c = col; c < 4; c++) {
        m[r][c] -= factor * m[col][c];
      }
    }
  }
  const x2 = m[2][3] / m[2][2];
  const x1 = (m[1][3] - m[1][2] * x2) / m[1][1];
  const x0 = (m[0][3] - m[0][1] * x1 - m[0][2] * x2) / m[0][0];
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !Number.isFinite(x2)) return null;
  return [x0, x1, x2];
}

function percentileFromSorted(vals: ReadonlyArray<number>, percentile: number): number {
  if (vals.length === 0) return 0;
  const clampedP = Math.max(0, Math.min(1, percentile));
  const idx = clampedP * (vals.length - 1);
  const i0 = Math.floor(idx);
  const i1 = Math.min(vals.length - 1, i0 + 1);
  const f = idx - i0;
  return vals[i0] * (1 - f) + vals[i1] * f;
}

/**
 * Fits a border-invariant, robust asymmetric-IRLS tilted terrain plane
 * `y(wx, wz) = planeY0 + planeSlopeX*(wx - centerX) + planeSlopeZ*(wz - centerZ)`
 * along the roundabout ring samples. Local DEM depression pits / carved underpasses are
 * strongly downweighted so they cannot pull the ring down, while genuine hillside tilt is
 * followed accurately instead of forcing one side artificially up or down.
 */
export function computeRoundaboutRingPlane(
  ring: DesnivelRoundaboutRing,
  sampleRawTerrainY: (wx: number, wz: number) => number,
  percentile = ROUNDABOUT_LEVEL_PERCENTILE,
  maxSlope = MAX_ROUNDABOUT_PLANE_SLOPE
): { planeY0: number; planeSlopeX: number; planeSlopeZ: number } {
  const samples: Array<{ dx: number; dz: number; y: number }> = [];
  const pts = ring.samplePtsXZ;
  for (let i = 0; i < pts.length; i += 2) {
    const wx = pts[i];
    const wz = pts[i + 1];
    const y = sampleRawTerrainY(wx, wz);
    if (Number.isFinite(y)) {
      samples.push({ dx: wx - ring.centerX, dz: wz - ring.centerZ, y });
    }
  }
  if (samples.length === 0) {
    return {
      planeY0: sampleRawTerrainY(ring.centerX, ring.centerZ),
      planeSlopeX: 0,
      planeSlopeZ: 0,
    };
  }
  // Canonical coordinate sort guarantees bit-identical floating-point summation regardless of tile/input order.
  samples.sort((a, b) => {
    const ax = Math.round(a.dx * 100);
    const bx = Math.round(b.dx * 100);
    if (ax !== bx) return ax - bx;
    return Math.round(a.dz * 100) - Math.round(b.dz * 100);
  });

  const flatFallback = () => {
    const vals = samples.map((s) => s.y).sort((a, b) => a - b);
    return {
      planeY0: percentileFromSorted(vals, percentile),
      planeSlopeX: 0,
      planeSlopeZ: 0,
    };
  };
  if (samples.length < 3) return flatFallback();

  const fitWeighted = (weights: Float64Array): [number, number, number] | null => {
    let a00 = 0;
    let a01 = 0;
    let a02 = 0;
    let a11 = 0;
    let a12 = 0;
    let a22 = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const w = weights[i];
      a00 += w;
      a01 += w * s.dx;
      a02 += w * s.dz;
      a11 += w * s.dx * s.dx;
      a12 += w * s.dx * s.dz;
      a22 += w * s.dz * s.dz;
      b0 += w * s.y;
      b1 += w * s.dx * s.y;
      b2 += w * s.dz * s.y;
    }
    return solveSymmetric3x3(a00, a01, a02, a11, a12, a22, b0, b1, b2);
  };

  const weights = new Float64Array(samples.length);
  weights.fill(1);
  let fit = fitWeighted(weights);
  if (!fit) return flatFallback();

  const negCut = 0.5;
  const posCut = 1.5;
  for (let iter = 0; iter < 10; iter++) {
    const [y0, sx, sz] = fit;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const r = s.y - (y0 + sx * s.dx + sz * s.dz);
      if (r < -negCut) {
        weights[i] = negCut / -r;
      } else if (r > posCut) {
        weights[i] = posCut / r;
      } else {
        weights[i] = 1;
      }
    }
    const next = fitWeighted(weights);
    if (!next) break;
    fit = next;
  }

  let [planeY0, planeSlopeX, planeSlopeZ] = fit;
  const slopeMag = Math.hypot(planeSlopeX, planeSlopeZ);
  if (slopeMag > maxSlope && maxSlope >= 0) {
    const scale = slopeMag > 0 ? maxSlope / slopeMag : 0;
    planeSlopeX *= scale;
    planeSlopeZ *= scale;
    let wSum = 0;
    let rSum = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const w = weights[i];
      wSum += w;
      rSum += w * (s.y - planeSlopeX * s.dx - planeSlopeZ * s.dz);
    }
    if (wSum > 1e-9) planeY0 = rSum / wSum;
  }
  return { planeY0, planeSlopeX, planeSlopeZ };
}

/**
 * Computes the center elevation of a roundabout ring's robust tilted terrain plane.
 */
export function computeRoundaboutRingTargetY(
  ring: DesnivelRoundaboutRing,
  sampleRawTerrainY: (wx: number, wz: number) => number,
  percentile = ROUNDABOUT_LEVEL_PERCENTILE
): number {
  return computeRoundaboutRingPlane(ring, sampleRawTerrainY, percentile).planeY0;
}

/** Computes robust tilted-plane elevations for all roundabout-over-trench rings in a DesnivelAnalysisResult. */
export function computeRoundaboutRingElevations(
  desnivel: DesnivelAnalysisResult,
  sampleRawTerrainY: (wx: number, wz: number) => number,
  percentile = ROUNDABOUT_LEVEL_PERCENTILE
): RoundaboutRingElevation[] {
  const rings = desnivel.roundaboutRings;
  if (!rings || rings.length === 0) return [];
  return rings.map((r) => {
    const plane = computeRoundaboutRingPlane(r, sampleRawTerrainY, percentile);
    return {
      key: r.key,
      osmIds: r.osmIds,
      segIds: r.segIds,
      centerX: r.centerX,
      centerZ: r.centerZ,
      radiusM: r.radiusM,
      targetTerrainY: plane.planeY0,
      planeY0: plane.planeY0,
      planeSlopeX: plane.planeSlopeX,
      planeSlopeZ: plane.planeSlopeZ,
      depressedLowerOsmIds: r.depressedLowerOsmIds,
      aNivelCrossingKeys: r.aNivelCrossingKeys,
      samplePtsXZ: r.samplePtsXZ,
      bboxMinX: r.bboxMinX,
      bboxMaxX: r.bboxMaxX,
      bboxMinZ: r.bboxMinZ,
      bboxMaxZ: r.bboxMaxZ,
    };
  });
}

/** Returns true when world point (wx, wz) lies within maxDistM of the roundabout ring polyline. */
export function isPointOnRoundaboutRing(
  wx: number,
  wz: number,
  ring: RoundaboutRingElevation,
  maxDistM = 4.5
): boolean {
  if (
    wx < ring.bboxMinX - maxDistM ||
    wx > ring.bboxMaxX + maxDistM ||
    wz < ring.bboxMinZ - maxDistM ||
    wz > ring.bboxMaxZ + maxDistM
  ) {
    return false;
  }
  const maxSq = maxDistM * maxDistM;
  const pts = ring.samplePtsXZ;
  for (let i = 0; i < pts.length; i += 2) {
    const dx = pts[i] - wx;
    const dz = pts[i + 1] - wz;
    if (dx * dx + dz * dz <= maxSq) return true;
  }
  return false;
}

/** Finds the tilted-plane terrain elevation at the crossing if its upper span belongs to a roundabout ring. */
export function findRoundaboutTargetForCrossing(
  rings: ReadonlyArray<RoundaboutRingElevation>,
  crossing: DesnivelCrossingDecision
): number | null {
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    if (ring.aNivelCrossingKeys.includes(crossing.key)) {
      return evalRoundaboutRingTerrainY(ring, crossing.wx, crossing.wz);
    }
    if (
      Math.abs(crossing.upperOffsetM) <= 0.05 &&
      crossing.upperOsmIds.some((oid) => ring.osmIds.includes(oid)) &&
      isPointOnRoundaboutRing(crossing.wx, crossing.wz, ring, 8.0)
    ) {
      return evalRoundaboutRingTerrainY(ring, crossing.wx, crossing.wz);
    }
  }
  return null;
}

/** Finds the matching roundabout elevation entry for a world point (optionally filtered by osmId). */
export function findRoundaboutRingAtPoint(
  rings: ReadonlyArray<RoundaboutRingElevation>,
  wx: number,
  wz: number,
  osmId?: number,
  maxDistM = 4.5
): RoundaboutRingElevation | null {
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    if (osmId !== undefined && !ring.osmIds.includes(osmId)) continue;
    if (isPointOnRoundaboutRing(wx, wz, ring, maxDistM)) return ring;
  }
  return null;
}

/**
 * Projects all non-bridge (and layer <= 1) profiles and junctions belonging to detected
 * roundabout-over-trench rings onto the border-invariant robust tilted plane
 * (`evalRoundaboutRingTerrainY(ring, wx, wz) + roadLiftM`), resisting local DEM trench pits
 * while preserving the roundabout's real hillside tilt and cross-border continuity.
 */
export function applyRoundaboutRingLevelingExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  junctions: ReadonlyArray<ComputedJunction>,
  roundaboutElevations: ReadonlyArray<RoundaboutRingElevation>,
  tileCenterX: number,
  tileCenterZ: number,
  roadLiftM: number,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  depressedProfiles?: ReadonlySet<number>
): {
  ringProfileIndices: Set<number>;
  ringJunctionIds: Set<string>;
  blendedRadialIndices: Set<number>;
  touchedCount: number;
} {
  const ringProfileIndices = new Set<number>();
  const ringJunctionIds = new Set<string>();
  const blendedRadialIndices = new Set<number>();
  let touchedCount = 0;
  if (roundaboutElevations.length === 0) {
    return { ringProfileIndices, ringJunctionIds, blendedRadialIndices, touchedCount };
  }

  // 1. Identify & project non-bridge (and layer <= 1 bridge) profiles strictly on each ring
  for (let i = 0; i < profiles.length; i++) {
    if (depressedProfiles && depressedProfiles.has(i)) continue;
    const p = profiles[i];
    if (!p || p.road.tunnel || p.road.layer > 1 || p.road.layer < 0 || p.count < 2) continue;
    const oid = p.road.osmId;
    let matchedRing: RoundaboutRingElevation | null = null;
    for (let ri = 0; ri < roundaboutElevations.length; ri++) {
      const ring = roundaboutElevations[ri];
      if (!ring.osmIds.includes(oid)) continue;
      // Verify start, mid, and end all lie on the ring (prevents touching unrelated segments)
      const midIdx = p.count >> 1;
      const last = p.count - 1;
      if (
        isPointOnRoundaboutRing(p.xs[0] + tileCenterX, p.zs[0] + tileCenterZ, ring, 4.5) &&
        isPointOnRoundaboutRing(p.xs[midIdx] + tileCenterX, p.zs[midIdx] + tileCenterZ, ring, 4.5) &&
        isPointOnRoundaboutRing(p.xs[last] + tileCenterX, p.zs[last] + tileCenterZ, ring, 4.5)
      ) {
        matchedRing = ring;
        break;
      }
    }
    if (!matchedRing) continue;
    let changed = false;
    for (let k = 0; k < p.count; k++) {
      const wx = p.xs[k] + tileCenterX;
      const wz = p.zs[k] + tileCenterZ;
      const targetC = evalRoundaboutRingTerrainY(matchedRing, wx, wz) + roadLiftM;
      const targetL =
        p.lOffX && p.lOffZ
          ? evalRoundaboutRingTerrainY(matchedRing, wx + p.lOffX[k], wz + p.lOffZ[k]) + roadLiftM
          : targetC;
      const targetR =
        p.rOffX && p.rOffZ
          ? evalRoundaboutRingTerrainY(matchedRing, wx + p.rOffX[k], wz + p.rOffZ[k]) + roadLiftM
          : targetC;
      if (
        Math.abs(p.ys[k] - targetC) > 1e-4 ||
        Math.abs(p.leftYs[k] - targetL) > 1e-4 ||
        Math.abs(p.rightYs[k] - targetR) > 1e-4
      ) {
        p.ys[k] = targetC;
        p.leftYs[k] = targetL;
        p.rightYs[k] = targetR;
        changed = true;
      }
    }
    if (changed) {
      recomputeNormals(p);
      touchedCount++;
    }
    ringProfileIndices.add(i);
  }

  // Track junctions bound to depressed profiles or higher-layer viaduct decks so we never alter them
  const excludedJuncIds = new Set<string>();
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    const bind = bindings[i];
    if (!p || !bind) continue;
    const isDep = Boolean(depressedProfiles && depressedProfiles.has(i));
    const isHighLayer = p.road.layer >= 2;
    if (!isDep && !isHighLayer) continue;
    if (bind.startJunction) excludedJuncIds.add(bind.startJunction.id);
    if (bind.endJunction) excludedJuncIds.add(bind.endJunction.id);
  }

  // 2. Project every junction on each ring onto the exact same tilted plane (border-invariant)
  const ringJuncIdToRing = new Map<string, RoundaboutRingElevation>();
  for (let i = 0; i < profiles.length; i++) {
    if (!ringProfileIndices.has(i)) continue;
    const p = profiles[i];
    const bind = bindings[i];
    if (!bind) continue;
    const midIdx = p.count >> 1;
    const ring = findRoundaboutRingAtPoint(
      roundaboutElevations,
      p.xs[midIdx] + tileCenterX,
      p.zs[midIdx] + tileCenterZ,
      p.road.osmId,
      4.5
    );
    if (!ring) continue;
    if (bind.startJunction && !excludedJuncIds.has(bind.startJunction.id)) {
      ringJuncIdToRing.set(bind.startJunction.id, ring);
    }
    if (bind.endJunction && !excludedJuncIds.has(bind.endJunction.id)) {
      ringJuncIdToRing.set(bind.endJunction.id, ring);
    }
  }

  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (excludedJuncIds.has(j.id)) continue;
    let ring = ringJuncIdToRing.get(j.id);
    if (!ring) {
      const matchWx = j.worldCenterX ?? j.centerX + tileCenterX;
      const matchWz = j.worldCenterZ ?? j.centerZ + tileCenterZ;
      for (let ri = 0; ri < roundaboutElevations.length; ri++) {
        const candRing = roundaboutElevations[ri];
        if (!isPointOnRoundaboutRing(matchWx, matchWz, candRing, 3.0)) continue;
        const candY = evalRoundaboutRingTerrainY(candRing, j.centerX + tileCenterX, j.centerZ + tileCenterZ) + roadLiftM;
        if (Math.abs(j.surfaceY - candY) > 7.5) continue;
        ring = candRing;
        ringJuncIdToRing.set(j.id, candRing);
        break;
      }
    }
    if (!ring) continue;
    j.surfaceY =
      evalRoundaboutRingTerrainY(ring, j.centerX + tileCenterX, j.centerZ + tileCenterZ) +
      roadLiftM;
    j.planeSlopeX = ring.planeSlopeX;
    j.planeSlopeZ = ring.planeSlopeZ;
    ringJunctionIds.add(j.id);
    touchedCount++;
  }

  // 3. Ensure every ring profile endpoint bound to a ring junction locks cleanly to the junction plane
  const lockEndpointToJunction = (
    p: ConformedRoadProfile,
    idx: number,
    j: ComputedJunction
  ): boolean => {
    const targetC = evalJunctionSurfaceY(j, p.xs[idx], p.zs[idx]);
    const targetL =
      p.lOffX && p.lOffZ
        ? evalJunctionSurfaceY(j, p.xs[idx] + p.lOffX[idx], p.zs[idx] + p.lOffZ[idx])
        : targetC;
    const targetR =
      p.rOffX && p.rOffZ
        ? evalJunctionSurfaceY(j, p.xs[idx] + p.rOffX[idx], p.zs[idx] + p.rOffZ[idx])
        : targetC;
    if (
      Math.abs(p.ys[idx] - targetC) > 1e-4 ||
      Math.abs(p.leftYs[idx] - targetL) > 1e-4 ||
      Math.abs(p.rightYs[idx] - targetR) > 1e-4
    ) {
      p.ys[idx] = targetC;
      p.leftYs[idx] = targetL;
      p.rightYs[idx] = targetR;
      return true;
    }
    return false;
  };
  for (let i = 0; i < profiles.length; i++) {
    if (!ringProfileIndices.has(i)) continue;
    const p = profiles[i];
    const bind = bindings[i];
    if (!bind) continue;
    let changed = false;
    if (bind.startJunction && ringJuncIdToRing.has(bind.startJunction.id)) {
      if (lockEndpointToJunction(p, 0, bind.startJunction)) changed = true;
    }
    const last = p.count - 1;
    if (bind.endJunction && ringJuncIdToRing.has(bind.endJunction.id)) {
      if (lockEndpointToJunction(p, last, bind.endJunction)) changed = true;
    }
    if (changed) recomputeNormals(p);
  }

  // 4. Smoothly blend non-ring, non-bridge, non-depressed radial approach profiles into ring junctions
  for (let i = 0; i < profiles.length; i++) {
    if (ringProfileIndices.has(i)) continue;
    if (depressedProfiles && depressedProfiles.has(i)) continue;
    const p = profiles[i];
    const bind = bindings[i];
    if (!p || !bind || p.isBridge || p.road.tunnel || p.road.layer !== 0 || p.count < 2) continue;
    if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const sTarget = bind.startJunction ? ringJuncIdToRing.get(bind.startJunction.id) : undefined;
    const eTarget = bind.endJunction ? ringJuncIdToRing.get(bind.endJunction.id) : undefined;
    if (sTarget === undefined && eTarget === undefined) continue;

    const last = p.count - 1;
    const totalLen = Math.max(0.1, p.dists[last]);
    const dyStart =
      sTarget !== undefined && bind.startJunction && bind.startLeg
        ? evalJunctionSurfaceY(bind.startJunction, p.xs[0], p.zs[0]) - p.ys[0]
        : 0;
    const dyEnd =
      eTarget !== undefined && bind.endJunction && bind.endLeg
        ? evalJunctionSurfaceY(bind.endJunction, p.xs[last], p.zs[last]) - p.ys[last]
        : 0;
    if (Math.abs(dyStart) <= 0.01 && Math.abs(dyEnd) <= 0.01) {
      blendedRadialIndices.add(i);
      continue;
    }

    const blendLenStart = Math.min(totalLen, Math.max(30.0, Math.abs(dyStart) / 0.08));
    const blendLenEnd = Math.min(totalLen, Math.max(30.0, Math.abs(dyEnd) / 0.08));
    const useLinearStart = Math.abs(dyStart) / Math.max(0.1, blendLenStart) > 0.08;
    const useLinearEnd = Math.abs(dyEnd) / Math.max(0.1, blendLenEnd) > 0.08;

    for (let k = 0; k < p.count; k++) {
      const dS = p.dists[k];
      const dE = totalLen - dS;
      let delta = 0;
      if (sTarget !== undefined && eTarget !== undefined) {
        const u = Math.max(0, Math.min(1, dS / totalLen));
        delta = dyStart * (1 - u) + dyEnd * u;
      } else if (sTarget !== undefined) {
        const t = Math.max(0, 1 - dS / Math.max(0.1, blendLenStart));
        delta = dyStart * (useLinearStart ? t : t * t * (3 - 2 * t));
      } else if (eTarget !== undefined) {
        const t = Math.max(0, 1 - dE / Math.max(0.1, blendLenEnd));
        delta = dyEnd * (useLinearEnd ? t : t * t * (3 - 2 * t));
      }
      if (Math.abs(delta) > 1e-4) {
        p.ys[k] += delta;
        p.leftYs[k] += delta;
        p.rightYs[k] += delta;
      }
    }
    recomputeNormals(p);
    blendedRadialIndices.add(i);
    touchedCount++;
  }

  return { ringProfileIndices, ringJunctionIds, blendedRadialIndices, touchedCount };
}

/**
 * Resolves and linearly interpolates (centerline + leftYs/rightYs) any vehicular L0 micro-segment
 * (< maxLenM, default 2.0 m) left unsolved or omitted from `solvedRoadProfilesByOsmId` when it
 * connects two solved spans (e.g. L0 <-> L1 BR joints on a roundabout ring).
 */
export function resolveUnsolvedMicroConnectorsExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  renderRoads: ReadonlyArray<RenderRoad>,
  solvedRoadProfilesByOsmId: Record<number, number[][]>,
  recomputeNormals?: (prof: ConformedRoadProfile) => void,
  maxLenM = 2.0,
  snapTolM = 1.5
): number {
  let resolved = 0;

  interface SolvedEndSample {
    x: number;
    z: number;
    y: number;
    lX: number;
    lZ: number;
    lY: number;
    rX: number;
    rZ: number;
    rY: number;
    osmId: number;
  }

  const endSamples: SolvedEndSample[] = [];
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (!p || p.count < 2 || p.road.tunnel) continue;
    const last = p.count - 1;
    for (const idx of [0, last]) {
      endSamples.push({
        x: p.xs[idx],
        z: p.zs[idx],
        y: p.ys[idx],
        lX: p.xs[idx] + p.lOffX[idx],
        lZ: p.zs[idx] + p.lOffZ[idx],
        lY: p.leftYs[idx],
        rX: p.xs[idx] + p.rOffX[idx],
        rZ: p.zs[idx] + p.rOffZ[idx],
        rY: p.rightYs[idx],
        osmId: p.road.osmId,
      });
    }
  }

  // Also include packed solved endpoints (covers bridges/roads trimmed right up to junctions)
  const packedEnds: Array<{ x: number; y: number; z: number; osmId: number }> = [];
  for (const [k, pls] of Object.entries(solvedRoadProfilesByOsmId)) {
    const oid = Number(k);
    if (!Array.isArray(pls)) continue;
    for (let pi = 0; pi < pls.length; pi++) {
      const pl = pls[pi];
      if (!pl || pl.length < 6) continue;
      packedEnds.push({ x: pl[0], y: pl[1], z: pl[2], osmId: oid });
      const n = pl.length;
      packedEnds.push({ x: pl[n - 3], y: pl[n - 2], z: pl[n - 1], osmId: oid });
    }
  }

  const findNearestProfileEnd = (x: number, z: number, excludeOsmId: number): SolvedEndSample | null => {
    let best: SolvedEndSample | null = null;
    let bestD = snapTolM;
    for (let i = 0; i < endSamples.length; i++) {
      const s = endSamples[i];
      if (s.osmId === excludeOsmId) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  };

  const findNearestPackedEnd = (x: number, z: number, excludeOsmId: number): { x: number; y: number; z: number } | null => {
    let best: { x: number; y: number; z: number } | null = null;
    let bestD = snapTolM;
    for (let i = 0; i < packedEnds.length; i++) {
      const s = packedEnds[i];
      if (s.osmId === excludeOsmId) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  };

  // Pass 1: Interpolate any existing short L0 profile (centerline + geometrically matched leftYs/rightYs)
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (!p || p.isBridge || p.road.tunnel || p.road.layer !== 0 || p.count < 2) continue;
    if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const totalLen = p.dists[p.count - 1];
    if (totalLen <= 0 || totalLen >= maxLenM) continue;
    const last = p.count - 1;
    const sEnd = findNearestProfileEnd(p.xs[0], p.zs[0], p.road.osmId);
    const eEnd = findNearestProfileEnd(p.xs[last], p.zs[last], p.road.osmId);
    if (!sEnd || !eEnd) continue;

    const p0Lx = p.xs[0] + p.lOffX[0];
    const p0Lz = p.zs[0] + p.lOffZ[0];
    const p0Rx = p.xs[0] + p.rOffX[0];
    const p0Rz = p.zs[0] + p.rOffZ[0];
    const sSame =
      Math.hypot(sEnd.lX - p0Lx, sEnd.lZ - p0Lz) <= Math.hypot(sEnd.lX - p0Rx, sEnd.lZ - p0Rz);
    const sL = sSame ? sEnd.lY : sEnd.rY;
    const sR = sSame ? sEnd.rY : sEnd.lY;

    const pnLx = p.xs[last] + p.lOffX[last];
    const pnLz = p.zs[last] + p.lOffZ[last];
    const pnRx = p.xs[last] + p.rOffX[last];
    const pnRz = p.zs[last] + p.rOffZ[last];
    const eSame =
      Math.hypot(eEnd.lX - pnLx, eEnd.lZ - pnLz) <= Math.hypot(eEnd.lX - pnRx, eEnd.lZ - pnRz);
    const eL = eSame ? eEnd.lY : eEnd.rY;
    const eR = eSame ? eEnd.rY : eEnd.lY;

    let changed = false;
    for (let k = 0; k < p.count; k++) {
      const t = Math.max(0, Math.min(1, p.dists[k] / totalLen));
      const ny = sEnd.y + (eEnd.y - sEnd.y) * t;
      const nl = sL + (eL - sL) * t;
      const nr = sR + (eR - sR) * t;
      if (Math.abs(p.ys[k] - ny) > 1e-4 || Math.abs(p.leftYs[k] - nl) > 1e-4 || Math.abs(p.rightYs[k] - nr) > 1e-4) {
        p.ys[k] = ny;
        p.leftYs[k] = nl;
        p.rightYs[k] = nr;
        changed = true;
      }
    }
    if (changed) {
      if (recomputeNormals) recomputeNormals(p);
      const packed: number[] = new Array(p.count * 3);
      for (let k = 0; k < p.count; k++) {
        packed[k * 3] = Math.round(p.xs[k] * 100) * 0.01;
        packed[k * 3 + 1] = Math.round(p.ys[k] * 100) * 0.01;
        packed[k * 3 + 2] = Math.round(p.zs[k] * 100) * 0.01;
      }
      solvedRoadProfilesByOsmId[p.road.osmId] = [packed];
      resolved++;
    }
  }

  // Pass 2: Synthesize packed linearly-interpolated centerline for vehicular L0 micro-connectors
  // (< maxLenM) that were consumed by junction trimming so none stay NO_SOLVED.
  for (let i = 0; i < renderRoads.length; i++) {
    const r = renderRoads[i];
    if (r.bridge || r.tunnel || r.layer !== 0 || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    if (solvedRoadProfilesByOsmId[r.osmId]?.length) continue;
    const pts = r.ptsDm;
    if (!pts || pts.length < 4) continue;
    const n = Math.floor(pts.length / 2);
    const cumD = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      cumD[k] =
        cumD[k - 1] +
        Math.hypot((pts[k * 2] - pts[(k - 1) * 2]) * 0.1, (pts[k * 2 + 1] - pts[(k - 1) * 2 + 1]) * 0.1);
    }
    const totalLen = cumD[n - 1];
    if (totalLen <= 0.01 || totalLen >= maxLenM) continue;

    const sx = pts[0] * 0.1;
    const sz = pts[1] * 0.1;
    const ex = pts[(n - 1) * 2] * 0.1;
    const ez = pts[(n - 1) * 2 + 1] * 0.1;
    const sEnd = findNearestPackedEnd(sx, sz, r.osmId);
    const eEnd = findNearestPackedEnd(ex, ez, r.osmId);
    if (!sEnd || !eEnd) continue;

    const packed: number[] = new Array(n * 3);
    for (let k = 0; k < n; k++) {
      const t = Math.max(0, Math.min(1, cumD[k] / totalLen));
      const y = sEnd.y + (eEnd.y - sEnd.y) * t;
      packed[k * 3] = Math.round(pts[k * 2] * 0.1 * 100) * 0.01;
      packed[k * 3 + 1] = Math.round(y * 100) * 0.01;
      packed[k * 3 + 2] = Math.round(pts[k * 2 + 1] * 0.1 * 100) * 0.01;
    }
    solvedRoadProfilesByOsmId[r.osmId] = [packed];
    resolved++;
  }

  return resolved;
}

