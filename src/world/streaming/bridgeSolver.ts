import type { DecodedHeightGrid, TileRail, TileWater } from './types';
import type { ComputedJunction, ProfileEndpointBinding } from './roadJunctions';
import { MAX_VEHICULAR_ROAD_CLASS, evalJunctionSurfaceY } from './roadJunctions';
import type { TileWaterProfiles } from './waterProfile';
import { evalWaterProfileAt, evalLinearWaterY } from './waterProfile';
import type { ConformedRoadProfile } from './aburraGeometry';

export const BRIDGE_ROAD_CLEARANCE_M = 5.0;
export const BRIDGE_RAIL_CLEARANCE_M = 5.0;
export const BRIDGE_WATER_CLEARANCE_M = 1.5;
export const BRIDGE_MIN_WATER_WIDTH_M = 3.0;
export const BRIDGE_PILLAR_MIN_SPAN_M = 20.0;
export const BRIDGE_PILLAR_MIN_HEIGHT_M = 3.0;
export const BRIDGE_PILLAR_SPACING_M = 25.0;
export const BRIDGE_APPROACH_MAX_SLOPE = 0.06;
export const BRIDGE_APPROACH_MAX_LEN_M = 45.0;

export interface BridgePillarSpec {
  x: number;
  z: number;
  deckY: number;
  groundY: number;
  halfW: number;
}

export interface BridgeSolveResult {
  /** Computed pillar placements per bridge profile index (only when span > 20 m and clearance > 3 m). */
  pillarsByProfile: Map<number, BridgePillarSpec[]>;
  /** For each bridge profile index, whether real clearance under deck justified elevation > 12 m. */
  justifiedHighBridge: Set<number>;
}

function pointToSegDistXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-8 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return { dist: Math.hypot(px - (ax + vx * t), pz - (az + vz * t)), t };
}

function pointInWaterPolyXZ(px: number, pz: number, ptsDm: ReadonlyArray<number>): boolean {
  const n = Math.floor(ptsDm.length / 2);
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ptsDm[i * 2] * 0.1;
    const zi = ptsDm[i * 2 + 1] * 0.1;
    const xj = ptsDm[j * 2] * 0.1;
    const zj = ptsDm[j * 2 + 1] * 0.1;
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Finds the height of any non-bridge vehicular road, rail, or wide water crossing beneath `(x, z)`.
 * Ignores narrow streams/quebradas (< 3 m) and roads sharing the bridge's osmId or direct endpoint.
 */
function sampleRequiredClearanceUnderPoint(
  x: number,
  z: number,
  bridgeProf: ConformedRoadProfile,
  allProfiles: ReadonlyArray<ConformedRoadProfile>,
  rail: ReadonlyArray<TileRail>,
  water: ReadonlyArray<TileWater>,
  waterProfiles: TileWaterProfiles | null,
  grid: DecodedHeightGrid,
  sampleTerrainY: (lx: number, lz: number) => number,
  connectedOsmIds: ReadonlySet<number>
): { minY: number; hasRealObstacle: boolean } {
  let minY = -Infinity;
  let hasRealObstacle = false;
  const selfOsm = bridgeProf.road.osmId;
  const bHalf = bridgeProf.halfW;

  // 1. Non-bridge vehicular roads crossing under this point (+5.0 m)
  for (let i = 0; i < allProfiles.length; i++) {
    const o = allProfiles[i];
    if (o.isBridge || o.road.tunnel || o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || o.count < 2) continue;
    if (o.road.osmId === selfOsm || connectedOsmIds.has(o.road.osmId)) continue;
    const pad = o.halfW + bHalf * 0.5;
    for (let k = 0; k < o.count - 1; k++) {
      const { dist, t } = pointToSegDistXZ(x, z, o.xs[k], o.zs[k], o.xs[k + 1], o.zs[k + 1]);
      if (dist <= pad) {
        const ry = o.ys[k] * (1 - t) + o.ys[k + 1] * t;
        const req = ry + BRIDGE_ROAD_CLEARANCE_M;
        if (req > minY) minY = req;
        hasRealObstacle = true;
      }
    }
  }

  // 2. Rail lines passing under this point (+5.0 m)
  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel || r.bridge) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1;
      const az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1;
      const bz = pts[(k + 1) * 2 + 1] * 0.1;
      const { dist } = pointToSegDistXZ(x, z, ax, az, bx, bz);
      if (dist <= bHalf + 2.0) {
        const ry = sampleTerrainY(ax + (bx - ax) * 0.5, az + (bz - az) * 0.5);
        const req = ry + BRIDGE_RAIL_CLEARANCE_M;
        if (req > minY) minY = req;
        hasRealObstacle = true;
      }
    }
  }

  // 3. Significant water bodies (polygon rivers or linear waterways >= 3 m wide) (+1.5 m)
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    const prof = waterProfiles?.byWaterIndex[i] ?? null;
    if (w.isPolygon) {
      if (pointInWaterPolyXZ(x, z, w.ptsDm)) {
        const wy = prof ? evalWaterProfileAt(prof, x, z) : sampleTerrainY(x, z);
        const req = wy + BRIDGE_WATER_CLEARANCE_M;
        if (req > minY) minY = req;
        hasRealObstacle = true;
      }
    } else {
      const widthM = w.widthDm * 0.1;
      if (widthM < BRIDGE_MIN_WATER_WIDTH_M) continue; // Ignore small quebradas / imprecise OSM streams
      const pts = w.ptsDm;
      const n = Math.floor(pts.length / 2);
      let sAccum = 0;
      for (let k = 0; k < n - 1; k++) {
        const ax = pts[k * 2] * 0.1;
        const az = pts[k * 2 + 1] * 0.1;
        const bx = pts[(k + 1) * 2] * 0.1;
        const bz = pts[(k + 1) * 2 + 1] * 0.1;
        const segLen = Math.hypot(bx - ax, bz - az);
        const { dist, t } = pointToSegDistXZ(x, z, ax, az, bx, bz);
        if (dist <= widthM * 0.5 + bHalf * 0.25) {
          const wy = prof ? evalLinearWaterY(prof, sAccum + segLen * t) : sampleTerrainY(x, z);
          const req = wy + BRIDGE_WATER_CLEARANCE_M;
          if (req > minY) minY = req;
          hasRealObstacle = true;
        }
        sAccum += segLen;
      }
    }
  }

  void grid;
  return { minY, hasRealObstacle };
}

function isPillarSpotBlocked(
  px: number,
  pz: number,
  halfW: number,
  selfOsm: number,
  allProfiles: ReadonlyArray<ConformedRoadProfile>,
  rail: ReadonlyArray<TileRail>,
  water: ReadonlyArray<TileWater>
): boolean {
  const pad = Math.min(1.4, halfW * 0.35) + 1.0;
  for (let i = 0; i < allProfiles.length; i++) {
    const o = allProfiles[i];
    if (o.isBridge || o.road.tunnel || o.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || o.count < 2) continue;
    if (o.road.osmId === selfOsm) continue;
    for (let k = 0; k < o.count - 1; k++) {
      if (pointToSegDistXZ(px, pz, o.xs[k], o.zs[k], o.xs[k + 1], o.zs[k + 1]).dist <= o.halfW + pad) {
        return true;
      }
    }
  }
  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= pad + 1.5) {
        return true;
      }
    }
  }
  // Never place a pillar in a narrow stream (< 4 m)
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    if (w.isPolygon) continue;
    const widthM = w.widthDm * 0.1;
    if (widthM >= 4.0) continue;
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      if (pointToSegDistXZ(px, pz, pts[k * 2] * 0.1, pts[k * 2 + 1] * 0.1, pts[(k + 1) * 2] * 0.1, pts[(k + 1) * 2 + 1] * 0.1).dist <= Math.max(widthM * 0.5, 1.0) + pad) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Recomputes every bridge profile deck height directly from its connected approach roads/junctions
 * (ignoring baked `yDm` and `terrain + max(5, layer*6)`):
 * - Endpoints match connected junction/road surface (within < 2 cm, exact 0 m at seams)
 * - Minimum clearance ONLY when something real crosses underneath:
 *   +5.0 m over road/rail, +1.5 m over wide water (>= 3 m)
 * - Smooth vertical curve (`applySlopeChangeLimiter` <= 4% per 5 m)
 * - Approach roads ramp gently (<= 6%) when extra clearance is needed
 * - Pillars only when span > 20 m and deck > 3 m above terrain, spaced ~25 m, never on road/rail/narrow stream.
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
  junctions?: ReadonlyArray<ComputedJunction>
): BridgeSolveResult {
  const pillarsByProfile = new Map<number, BridgePillarSpec[]>();
  const justifiedHighBridge = new Set<number>();
  const halfTile = tileSizeM * 0.5;
  const borderLockLimit = halfTile - 20.0;
  void junctions;

  const findConnectedApproach = (
    x: number,
    z: number,
    bridgeIdx: number
  ): { profIdx: number; atStart: boolean; y: number; osmId: number } | null => {
    let best: { profIdx: number; atStart: boolean; y: number; osmId: number; d: number } | null = null;
    for (let j = 0; j < profiles.length; j++) {
      if (j === bridgeIdx) continue;
      const o = profiles[j];
      if (o.isBridge || o.road.tunnel || o.count < 2) continue;
      const d0 = Math.hypot(o.xs[0] - x, o.zs[0] - z);
      if (d0 <= 3.5 && (!best || d0 < best.d)) {
        best = { profIdx: j, atStart: true, y: o.ys[0], osmId: o.road.osmId, d: d0 };
      }
      const last = o.count - 1;
      const d1 = Math.hypot(o.xs[last] - x, o.zs[last] - z);
      if (d1 <= 3.5 && (!best || d1 < best.d)) {
        best = { profIdx: j, atStart: false, y: o.ys[last], osmId: o.road.osmId, d: d1 };
      }
    }
    return best ? { profIdx: best.profIdx, atStart: best.atStart, y: best.y, osmId: best.osmId } : null;
  };

  for (let i = 0; i < profiles.length; i++) {
    const bp = profiles[i];
    if (!bp.isBridge || bp.count < 2) continue;
    const bind = bindings[i];
    const n = bp.count;
    const last = n - 1;
    const totalSpan = bp.dists[last];

    const startApp = findConnectedApproach(bp.xs[0], bp.zs[0], i);
    const endApp = findConnectedApproach(bp.xs[last], bp.zs[last], i);

    const connectedOsmIds = new Set<number>();
    if (startApp) connectedOsmIds.add(startApp.osmId);
    if (endApp) connectedOsmIds.add(endApp.osmId);
    // Also exclude any non-bridge road that terminates right at either bridge abutment (T/Y-junctions)
    for (let j = 0; j < profiles.length; j++) {
      if (j === i) continue;
      const o = profiles[j];
      if (o.isBridge || o.road.tunnel || o.count < 2) continue;
      const ol = o.count - 1;
      const nearStart =
        Math.hypot(o.xs[0] - bp.xs[0], o.zs[0] - bp.zs[0]) <= 3.5 ||
        Math.hypot(o.xs[ol] - bp.xs[0], o.zs[ol] - bp.zs[0]) <= 3.5;
      const nearEnd =
        Math.hypot(o.xs[0] - bp.xs[last], o.zs[0] - bp.zs[last]) <= 3.5 ||
        Math.hypot(o.xs[ol] - bp.xs[last], o.zs[ol] - bp.zs[last]) <= 3.5;
      if (nearStart || nearEnd) connectedOsmIds.add(o.road.osmId);
    }

    // Exact endpoint elevations from connected junction or approach road or world field
    let startY =
      bind?.startJunction && bind?.startLeg
        ? evalJunctionSurfaceY(bind.startJunction, bp.xs[0], bp.zs[0])
        : startApp
          ? startApp.y
          : sampleFieldY(bp.xs[0], bp.zs[0], bp.road.roadClass) + bp.yOff;
    let endY =
      bind?.endJunction && bind?.endLeg
        ? evalJunctionSurfaceY(bind.endJunction, bp.xs[last], bp.zs[last])
        : endApp
          ? endApp.y
          : sampleFieldY(bp.xs[last], bp.zs[last], bp.road.roadClass) + bp.yOff;

    // Scan stations under deck for REAL obstacles (road, rail, or wide water >= 3 m)
    const reqMinY = new Float32Array(n);
    reqMinY.fill(-Infinity);
    let anyRealObstacle = false;
    let peakRequiredRaise = 0;

    for (let k = 0; k < n; k++) {
      const t = totalSpan > 1e-4 ? bp.dists[k] / totalSpan : 0;
      const linY = startY * (1 - t) + endY * t;
      // Ignore the immediate 2.5 m abutment ends for self-road clearance
      if (bp.dists[k] < 2.5 || totalSpan - bp.dists[k] < 2.5) continue;
      const res = sampleRequiredClearanceUnderPoint(
        bp.xs[k],
        bp.zs[k],
        bp,
        profiles,
        rail,
        water,
        waterProfiles,
        grid,
        sampleTerrainY,
        connectedOsmIds
      );
      if (res.hasRealObstacle) {
        anyRealObstacle = true;
        reqMinY[k] = res.minY;
        const need = res.minY - linY;
        if (need > peakRequiredRaise) peakRequiredRaise = need;
      }
    }

    if (anyRealObstacle) {
      justifiedHighBridge.add(i);
    }

    // If real obstacle requires raising the bridge above linear interpolation of approaches,
    // allow connected non-border-locked approach roads to ramp smoothly (<= 6% grade).
    if (peakRequiredRaise > 0.15) {
      const raiseEnd = Math.min(peakRequiredRaise, 8.0);
      const tryRampApproach = (
        app: { profIdx: number; atStart: boolean; y: number } | null,
        targetRaise: number
      ): number => {
        if (!app || targetRaise <= 0.05) return 0;
        const ap = profiles[app.profIdx];
        const aBind = bindings[app.profIdx];
        if (aBind?.startJunction && app.atStart) return 0;
        if (aBind?.endJunction && !app.atStart) return 0;
        const aEndIdx = app.atStart ? 0 : ap.count - 1;
        if (Math.abs(ap.xs[aEndIdx]) >= borderLockLimit || Math.abs(ap.zs[aEndIdx]) >= borderLockLimit) {
          return 0;
        }
        const aLen = ap.dists[ap.count - 1];
        const rampLen = Math.min(BRIDGE_APPROACH_MAX_LEN_M, aLen);
        if (rampLen < 6.0) return 0;
        const maxPossible = rampLen * BRIDGE_APPROACH_MAX_SLOPE;
        const actualRaise = Math.min(targetRaise, maxPossible);
        const endDist = app.atStart ? 0 : aLen;
        for (let k = 0; k < ap.count; k++) {
          if (Math.abs(ap.xs[k]) >= borderLockLimit || Math.abs(ap.zs[k]) >= borderLockLimit) continue;
          const d = Math.abs(ap.dists[k] - endDist);
          if (d >= rampLen) continue;
          const w = 1 - d / rampLen;
          const s = w * w * (3 - 2 * w);
          const dy = actualRaise * s;
          ap.ys[k] += dy;
          ap.leftYs[k] += dy;
          ap.rightYs[k] += dy;
        }
        recomputeNormals(ap);
        return actualRaise;
      };

      // Only raise approaches if obstacle clearance can't be comfortably handled by a gentle arch
      const archBudget = Math.min(2.5, totalSpan * 0.04);
      const excessForApproach = Math.max(0, raiseEnd - archBudget);
      if (excessForApproach > 0.1) {
        startY += tryRampApproach(startApp, excessForApproach);
        endY += tryRampApproach(endApp, excessForApproach);
      }
    }

    // Build smooth deck profile from startY -> reqMinY envelope -> endY
    for (let k = 0; k < n; k++) {
      const t = totalSpan > 1e-4 ? bp.dists[k] / totalSpan : 0;
      let y = startY * (1 - t) + endY * t;
      if (reqMinY[k] > y) y = reqMinY[k];
      bp.ys[k] = y;
      bp.leftYs[k] = y;
      bp.rightYs[k] = y;
    }

    // Enforce smooth vertical curve (<= 4% per 5 m) while keeping endpoints pinned to approaches
    if (n >= 3) {
      applySlopeChangeLimiter(bp.ys, bp.leftYs, bp.rightYs, bp.dists, 0.04, 60, true, true);
      // Re-assert minimum clearance over real obstacles after smoothing
      for (let k = 1; k < last; k++) {
        if (reqMinY[k] > bp.ys[k]) {
          bp.ys[k] = reqMinY[k];
          bp.leftYs[k] = reqMinY[k];
          bp.rightYs[k] = reqMinY[k];
        }
      }
    }

    // Pin exact endpoints again so approach step is 0.000 m (< 2 cm)
    bp.ys[0] = startY;
    bp.leftYs[0] = startY;
    bp.rightYs[0] = startY;
    bp.ys[last] = endY;
    bp.leftYs[last] = endY;
    bp.rightYs[last] = endY;
    recomputeNormals(bp);

    // Emit pillars ONLY when span > 20 m and deck > 3 m above terrain, spaced ~25 m (20-30 m),
    // never on a road, rail, or narrow stream.
    if (totalSpan > BRIDGE_PILLAR_MIN_SPAN_M) {
      const pillarList: BridgePillarSpec[] = [];
      const pillarCount = Math.max(1, Math.floor(totalSpan / BRIDGE_PILLAR_SPACING_M) - 1);
      const stepDist = totalSpan / (pillarCount + 1);
      const pHalfW = Math.min(1.4, bp.halfW * 0.35);

      for (let p = 1; p <= pillarCount; p++) {
        const targetS = p * stepDist;
        let segK = 0;
        while (segK < last - 1 && bp.dists[segK + 1] < targetS) segK++;
        const s0 = bp.dists[segK];
        const s1 = bp.dists[segK + 1];
        const t = s1 > s0 + 1e-5 ? (targetS - s0) / (s1 - s0) : 0;
        const px = bp.xs[segK] * (1 - t) + bp.xs[segK + 1] * t;
        const pz = bp.zs[segK] * (1 - t) + bp.zs[segK + 1] * t;
        const deckY = bp.ys[segK] * (1 - t) + bp.ys[segK + 1] * t;
        const groundY = sampleTerrainY(px, pz);
        if (deckY - groundY <= BRIDGE_PILLAR_MIN_HEIGHT_M) continue;
        if (isPillarSpotBlocked(px, pz, bp.halfW, bp.road.osmId, profiles, rail, water)) continue;
        pillarList.push({ x: px, z: pz, deckY, groundY, halfW: pHalfW });
      }
      if (pillarList.length > 0) {
        pillarsByProfile.set(i, pillarList);
      }
    }
  }

  return { pillarsByProfile, justifiedHighBridge };
}
