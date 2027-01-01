import type { ConformedRoadProfile } from '../aburraGeometry';
import type { ComputedJunction } from '../roadJunctions';
import type {
  DecodedHeightGrid,
  TileBuilding,
  TileGreenArea,
  TilePlaza,
} from '../types';

/**
 * Experimental sidewalks & class-5 footpaths module:
 * bridge-approach sidewalk tapering, duplicate OSM sidewalk suppression,
 * smooth curb-height ramp, acute mixed junction corner checks, and tapered corner sidewalks.
 *
 * Moved verbatim from aburraGeometry.ts.
 * Active ONLY under the experimental flag.
 */

export interface ArchLayerBufferLike {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
  matParams: number[];
}

export interface SidewalkConstants {
  sidewalkWidthM: number;
  sidewalkCurbHeightM: number;
  sidewalkSkirtDropM: number;
  bridgeSidewalkWidthM: number;
  bridgeParapetThicknessM: number;
}

export interface TaperedCornerEmitDeps<TClipIndex, TBuf = ArchLayerBufferLike> {
  sidewalkWidthM: number;
  sidewalkCurbHeightM: number;
  sidewalkSkirtDropM: number;
  pushTri: (
    buf: TBuf,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    au: number, av: number,
    bu: number, bv: number,
    cu: number, cv: number,
    r: number, g: number, b: number
  ) => void;
  pushTopTriUp: (
    buf: TBuf,
    ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
    bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number
  ) => void;
  segsProperlyIntersectXZ: (
    ax: number, az: number, bx: number, bz: number,
    cx: number, cz: number, dx: number, dz: number
  ) => boolean;
  emitClippedSidewalkTopTri: (
    buf: TBuf,
    ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
    bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
    clipIndex: TClipIndex | null,
    hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
    ignoreJunctionIndex?: number,
    preserveSlivers?: boolean,
    ignoreProfileIndex?: number
  ) => boolean;
  emitSidewalkQuadWithSkirts: (
    buf: TBuf,
    i0x: number, i0z: number, i0yTop: number, i0yBot: number,
    o0x: number, o0z: number, o0yTop: number, o0ySkirt: number,
    o1x: number, o1z: number, o1yTop: number, o1ySkirt: number,
    i1x: number, i1z: number, i1yTop: number, i1yBot: number,
    nx0: number, nz0: number, nx1: number, nz1: number,
    topN0x: number, topN0y: number, topN0z: number,
    topN1x: number, topN1y: number, topN1z: number,
    v0: number, v1: number,
    hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
    nearWallFn?: ((x: number, z: number) => boolean) | null,
    clipIndex?: TClipIndex | null,
    ignoreJunctionIndex?: number,
    preserveSlivers?: boolean,
    ignoreProfileIndex?: number,
    suppressOuterSkirt?: boolean,
    outerU0?: number,
    outerU1?: number,
    fixOuterSkirtWinding?: boolean
  ) => boolean;
  emitSidewalkEndCap: (
    buf: TBuf,
    ix: number, iz: number, iYTop: number, iYBot: number,
    ox: number, oz: number, oYTop: number, oYBot: number,
    capDirX: number, capDirZ: number,
    minHeightM?: number
  ) => void;
}

function smoothstep01Local(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Computes the sidewalk width multiplier along a road approaching a connected bridge
 * abutment in experimental mode so both sidewalks and retaining walls taper in lockstep
 * toward the narrower bridge deck sidewalk + parapet width.
 *
 * Moved verbatim from aburraGeometry.ts.
 */
export function buildBridgeApproachSidewalkWidthMulFn(
  profIdx: number,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  enabled: boolean,
  bridgeSidewalkWidthM: number,
  bridgeParapetThicknessM: number,
  sidewalkWidthM: number
): ((d: number) => number) | null {
  if (!enabled) return null;
  const prof = profiles[profIdx];
  if (!prof || prof.count < 2) return null;
  const totalLen = prof.dists[prof.count - 1];
  if (totalLen <= 0.05) return null;

  const sampleProfEndY = (p: ConformedRoadProfile, idx: number): number =>
    p.ys ? p.ys[idx] : 0.5 * (p.leftYs[idx] + p.rightYs[idx]);

  const findConnectedBridgeSidewalkWidth = (x: number, z: number, y: number): number | null => {
    let bestDist = 0.6;
    let bestWidth: number | null = null;
    for (let oi = 0; oi < profiles.length; oi++) {
      if (oi === profIdx) continue;
      const op = profiles[oi];
      if (!op.isBridge || op.road.tunnel || op.count < 2) continue;
      const d0 = Math.hypot(op.xs[0] - x, op.zs[0] - z);
      const ol = op.count - 1;
      const d1 = Math.hypot(op.xs[ol] - x, op.zs[ol] - z);
      const d = Math.min(d0, d1);
      if (d <= bestDist) {
        const opY = sampleProfEndY(op, d0 <= d1 ? 0 : ol);
        if (Math.abs(opY - y) > 1.5) continue;
        bestDist = d;
        const brSwW = op.road.roadClass >= 1 && op.road.roadClass <= 3 ? bridgeSidewalkWidthM : 0.0;
        bestWidth = brSwW + bridgeParapetThicknessM;
      }
    }
    return bestWidth;
  };

  const startBridgeTargetW = findConnectedBridgeSidewalkWidth(
    prof.xs[0],
    prof.zs[0],
    sampleProfEndY(prof, 0)
  );
  const endBridgeTargetW = findConnectedBridgeSidewalkWidth(
    prof.xs[prof.count - 1],
    prof.zs[prof.count - 1],
    sampleProfEndY(prof, prof.count - 1)
  );
  if (startBridgeTargetW === null && endBridgeTargetW === null) return null;

  const bridgeTaperStartLen =
    startBridgeTargetW !== null ? Math.min(6.0, totalLen * (endBridgeTargetW !== null ? 0.45 : 0.90)) : 0;
  const bridgeTaperEndLen =
    endBridgeTargetW !== null ? Math.min(6.0, totalLen * (startBridgeTargetW !== null ? 0.45 : 0.90)) : 0;

  return (d: number): number => {
    let mul = 1;
    if (startBridgeTargetW !== null && bridgeTaperStartLen > 0.05 && d < bridgeTaperStartLen) {
      const u = Math.max(0, Math.min(1, d / bridgeTaperStartLen));
      const targetMul = startBridgeTargetW / sidewalkWidthM;
      mul = Math.min(mul, targetMul + (1 - targetMul) * smoothstep01Local(u));
    }
    if (endBridgeTargetW !== null && bridgeTaperEndLen > 0.05 && totalLen - d < bridgeTaperEndLen) {
      const u = Math.max(0, Math.min(1, (totalLen - d) / bridgeTaperEndLen));
      const targetMul = endBridgeTargetW / sidewalkWidthM;
      mul = Math.min(mul, targetMul + (1 - targetMul) * smoothstep01Local(u));
    }
    return mul;
  };
}

interface DupSidewalkRoadSeg {
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  dx: number;
  dz: number;
  halfW: number;
  ya: number;
  yb: number;
}

/**
 * Spatial checker for experimental mode (`smoothSkirts === true`) that detects
 * class-5 footpath segments which are duplicate parallel OSM sidewalks overlapping
 * a ground class-1..3 road's procedural sidewalk (`SIDEWALK_WIDTH_M = 2.0 m`).
 *
 * Strictly preserves genuinely separate footpaths:
 * - non-parallel paths (angle > ~28 deg: crossings, stairs, alleys, park entrances)
 * - paths separated laterally beyond a real gap (edgeGap > -0.15 m)
 * - paths on a different elevation tier (|roadY + curb - fpY| > 1.5 m)
 * - paths separated by green areas, plazas, buildings, or retaining walls
 * - paths alongside class-4 service roads, bridges, or tunnels
 *
 * Moved verbatim from aburraGeometry.ts.
 */
export function buildDuplicateSidewalkChecker(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  green: ReadonlyArray<TileGreenArea> | undefined,
  plazas: ReadonlyArray<TilePlaza> | undefined,
  buildings: ReadonlyArray<TileBuilding> | undefined,
  nearWallFn: ((x: number, z: number) => boolean) | null | undefined,
  sampleLocalTileHeightY: (grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number) => number,
  pointInPolyXZ: (x: number, z: number, xs: Float32Array, zs: Float32Array) => boolean,
  sidewalkWidthM: number,
  sidewalkCurbHeightM: number
): ((ax: number, az: number, bx: number, bz: number, fpHalfW: number, ignoreAngle?: boolean) => boolean) | null {
  const cell = 16.0;
  const invCell = 1 / cell;
  const half = tileSizeM * 0.5 + 32.0;
  const dim = Math.max(1, Math.ceil((half * 2) / cell));
  const buckets: Array<DupSidewalkRoadSeg[] | null> = new Array(dim * dim).fill(null);
  let hasAny = false;

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass < 1 || p.road.roadClass > 3 || p.count < 2) continue;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = p.xs[k];
      const az = p.zs[k];
      const vx = p.xs[k + 1] - ax;
      const vz = p.zs[k + 1] - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const len = Math.sqrt(lenSq);
      const seg: DupSidewalkRoadSeg = {
        ax,
        az,
        vx,
        vz,
        invLenSq: 1 / lenSq,
        dx: vx / len,
        dz: vz / len,
        halfW: p.halfW,
        ya: p.ys[k],
        yb: p.ys[k + 1],
      };
      const padR = p.halfW + sidewalkWidthM + 3.5;
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(ax, ax + vx) - padR + half) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(ax, ax + vx) + padR + half) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(az, az + vz) - padR + half) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(az, az + vz) + padR + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let b = buckets[idx];
          if (!b) { b = []; buckets[idx] = b; }
          b.push(seg);
        }
      }
      hasAny = true;
    }
  }
  if (!hasAny) return null;

  // Lightweight spatial index for separating polygons (all green areas, plazas, buildings)
  type SepPoly = { xs: Float32Array; zs: Float32Array; minX: number; maxX: number; minZ: number; maxZ: number };
  const sepCell = 24.0;
  const invSepCell = 1 / sepCell;
  const sepDim = Math.max(1, Math.ceil((half * 2) / sepCell));
  const buildPolyIndex = (dms: ReadonlyArray<ReadonlyArray<number>>): ((x: number, z: number) => boolean) | null => {
    const pBuckets: Array<SepPoly[] | null> = new Array(sepDim * sepDim).fill(null);
    let anyPoly = false;
    for (let i = 0; i < dms.length; i++) {
      const dm = dms[i];
      const n = Math.floor(dm.length / 2);
      if (n < 3) continue;
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        const x = dm[k * 2] * 0.1;
        const z = dm[k * 2 + 1] * 0.1;
        xs[k] = x; zs[k] = z;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const poly: SepPoly = { xs, zs, minX, maxX, minZ, maxZ };
      const c0 = Math.max(0, Math.min(sepDim - 1, Math.floor((minX + half) * invSepCell)));
      const c1 = Math.max(0, Math.min(sepDim - 1, Math.floor((maxX + half) * invSepCell)));
      const r0 = Math.max(0, Math.min(sepDim - 1, Math.floor((minZ + half) * invSepCell)));
      const r1 = Math.max(0, Math.min(sepDim - 1, Math.floor((maxZ + half) * invSepCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * sepDim + c;
          let b = pBuckets[idx];
          if (!b) { b = []; pBuckets[idx] = b; }
          b.push(poly);
        }
      }
      anyPoly = true;
    }
    if (!anyPoly) return null;
    return (x: number, z: number): boolean => {
      const c = Math.max(0, Math.min(sepDim - 1, Math.floor((x + half) * invSepCell)));
      const r = Math.max(0, Math.min(sepDim - 1, Math.floor((z + half) * invSepCell)));
      const b = pBuckets[r * sepDim + c];
      if (!b) return false;
      for (let i = 0; i < b.length; i++) {
        const p = b[i];
        if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
        if (pointInPolyXZ(x, z, p.xs, p.zs)) return true;
      }
      return false;
    };
  };

  const greenDms: Array<ReadonlyArray<number>> = [];
  if (green) {
    for (let i = 0; i < green.length; i++) {
      if (green[i].ptsDm && green[i].ptsDm.length >= 6) greenDms.push(green[i].ptsDm);
    }
  }
  const plazaDms: Array<ReadonlyArray<number>> = [];
  if (plazas) {
    for (let i = 0; i < plazas.length; i++) {
      if (plazas[i].ptsDm && plazas[i].ptsDm.length >= 6) plazaDms.push(plazas[i].ptsDm);
    }
  }
  const bldDms: Array<ReadonlyArray<number>> = [];
  if (buildings) {
    for (let i = 0; i < buildings.length; i++) {
      if (buildings[i].polyDm && buildings[i].polyDm.length >= 6) bldDms.push(buildings[i].polyDm);
    }
  }
  const inGreen = buildPolyIndex(greenDms);
  const inPlaza = buildPolyIndex(plazaDms);
  const inBld = buildPolyIndex(bldDms);

  const PARALLEL_COS_MIN = 0.88; // ~28.4 deg max angle
  const MIN_OVERLAP_M = 0.15; // edgeGap <= -0.15 m (must genuinely overlap the 2.0 m sidewalk)
  const MAX_TIER_DELTA_M = 1.5; // keep hillside terrace footpaths separated by walls/cliffs
  const FOOTPATH_LIFT_M = 0.03;

  return (ax: number, az: number, bx: number, bz: number, fpHalfW: number, ignoreAngle = false): boolean => {
    const fdx = bx - ax;
    const fdz = bz - az;
    const flen = Math.hypot(fdx, fdz);
    if (flen < 0.25) return false;
    const ux = fdx / flen;
    const uz = fdz / flen;
    const mx = 0.5 * (ax + bx);
    const mz = 0.5 * (az + bz);
    const c = Math.max(0, Math.min(dim - 1, Math.floor((mx + half) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((mz + half) * invCell)));
    const b = buckets[r * dim + c];
    if (!b) return false;

    const fpY = sampleLocalTileHeightY(gradedGrid, tileSizeM, mx, mz) + FOOTPATH_LIFT_M;

    let bestEdgeGap = Infinity;
    let bestCurbDist = 0;
    let bestRoadY = 0;
    let bestCx = 0;
    let bestCz = 0;
    let bestHalfW = 0;
    let bestDist = 0;
    let found = false;

    for (let i = 0; i < b.length; i++) {
      const s = b[i];
      if (!ignoreAngle && Math.abs(ux * s.dx + uz * s.dz) < PARALLEL_COS_MIN) continue;
      let t = ((mx - s.ax) * s.vx + (mz - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = s.ax + t * s.vx;
      const cz = s.az + t * s.vz;
      const dist = Math.hypot(mx - cx, mz - cz);
      const curbDist = dist - s.halfW;
      const edgeGap = curbDist - sidewalkWidthM - fpHalfW;
      if (edgeGap > -MIN_OVERLAP_M) continue;
      const roadY = s.ya + t * (s.yb - s.ya);
      if (Math.abs((roadY + sidewalkCurbHeightM) - fpY) > MAX_TIER_DELTA_M) continue;
      if (edgeGap < bestEdgeGap) {
        bestEdgeGap = edgeGap;
        bestCurbDist = curbDist;
        bestRoadY = roadY;
        bestCx = cx;
        bestCz = cz;
        bestHalfW = s.halfW;
        bestDist = dist;
        found = true;
      }
    }
    if (!found) return false;

    // Preserve footpaths separated from the road curb by a green median, plaza, building, or retaining wall
    if (bestCurbDist > 0.25 && bestDist > 1e-4) {
      const nx = (mx - bestCx) / bestDist;
      const nz = (mz - bestCz) / bestDist;
      const sepX = bestCx + nx * (bestHalfW + 0.5 * bestCurbDist);
      const sepZ = bestCz + nz * (bestHalfW + 0.5 * bestCurbDist);
      if (inGreen && inGreen(sepX, sepZ)) return false;
      if (inPlaza && inPlaza(sepX, sepZ)) return false;
      if (inBld && inBld(sepX, sepZ)) return false;
      if (nearWallFn && nearWallFn(sepX, sepZ)) return false;
    }
    // Preserve park paths skirting just outside the main curb edge
    if (bestCurbDist > sidewalkWidthM * 0.75 && inGreen && inGreen(mx, mz)) return false;
    // Double-check elevation tier sanity against NaN/outliers
    if (!Number.isFinite(bestRoadY)) return false;
    return true;
  };
}

export const BRIDGE_SIDEWALK_MIN_PROMENADE_M = 1.85;
export const BRIDGE_SIDEWALK_MAX_PROMENADE_M = 2.6;
export const GROUND_SIDEWALK_MAX_WIDENED_M = 3.2;

export interface FootpathSidewalkIntegrationResult {
  /** Footpath profile indices (isBridge) mostly absorbed into a vehicular bridge/road; skip full mesh & pillars. */
  absorbedFootpathBridgeProfiles: Set<number>;
  /** Per-segment skip mask (1 = absorbed) for non-bridge footpath profiles. */
  skipFootpathSegByProfile: Map<number, Uint8Array>;
  /** Per-vertex target left sidewalk width (m) for widened vehicular bridge profiles. */
  leftBridgeSwWByProfile: Map<number, Float32Array>;
  /** Per-vertex target right sidewalk width (m) for widened vehicular bridge profiles. */
  rightBridgeSwWByProfile: Map<number, Float32Array>;
  /** Per-vertex extra sidewalk width (m beyond SIDEWALK_WIDTH_M) on left side of at-grade vehicular roads. */
  leftGroundExtraSwWByProfile: Map<number, Float32Array>;
  /** Per-vertex extra sidewalk width (m beyond SIDEWALK_WIDTH_M) on right side of at-grade vehicular roads. */
  rightGroundExtraSwWByProfile: Map<number, Float32Array>;
  /** Diagnostic summary counters (zero runtime overhead beyond simple integers). */
  stats: {
    absorbedBridgeCount: number;
    absorbedFootpathSegCount: number;
    widenedBridgeCount: number;
    widenedGroundProfileCount: number;
  };
}

interface IntegrationRoadSeg {
  profIdx: number;
  segIdx: number;
  isBridge: boolean;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  dx: number;
  dz: number;
  px0: number;
  pz0: number;
  px1: number;
  pz1: number;
  halfW: number;
  ya: number;
  yb: number;
}

/**
 * Detects class-5 footpaths (including floating OSM footpath bridges) running
 * parallel alongside, on top of, or directly above class-1..3 vehicular roads/bridges.
 *
 * Absorbs duplicate/floating footpaths and widens the host vehicular bridge or road
 * sidewalk into an integrated pedestrian promenade while strictly preserving:
 * - standalone pedestrian bridges separated from vehicular corridors
 * - perpendicular/crossing overpasses and stairs
 * - park/plaza/terrace footpaths separated by green areas, plazas, buildings, or retaining walls
 */
export function computeFootpathSidewalkIntegration(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  green: ReadonlyArray<TileGreenArea> | undefined,
  plazas: ReadonlyArray<TilePlaza> | undefined,
  buildings: ReadonlyArray<TileBuilding> | undefined,
  nearWallFn: ((x: number, z: number) => boolean) | null | undefined,
  sampleLocalTileHeightY: (grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number) => number,
  pointInPolyXZ: (x: number, z: number, xs: Float32Array, zs: Float32Array) => boolean,
  sidewalkWidthM: number,
  sidewalkCurbHeightM: number,
  bridgeSidewalkWidthM: number,
  maxVehicularRoadClass = 4
): FootpathSidewalkIntegrationResult {
  const result: FootpathSidewalkIntegrationResult = {
    absorbedFootpathBridgeProfiles: new Set<number>(),
    skipFootpathSegByProfile: new Map<number, Uint8Array>(),
    leftBridgeSwWByProfile: new Map<number, Float32Array>(),
    rightBridgeSwWByProfile: new Map<number, Float32Array>(),
    leftGroundExtraSwWByProfile: new Map<number, Float32Array>(),
    rightGroundExtraSwWByProfile: new Map<number, Float32Array>(),
    stats: {
      absorbedBridgeCount: 0,
      absorbedFootpathSegCount: 0,
      widenedBridgeCount: 0,
      widenedGroundProfileCount: 0,
    },
  };

  let hasFootpath = false;
  let hasVeh = false;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.count < 2) continue;
    if (p.road.roadClass > maxVehicularRoadClass) hasFootpath = true;
    else if (p.road.roadClass >= 1 && p.road.roadClass <= 3) hasVeh = true;
  }
  if (!hasFootpath || !hasVeh) return result;

  const cell = 16.0;
  const invCell = 1 / cell;
  const half = tileSizeM * 0.5 + 32.0;
  const dim = Math.max(1, Math.ceil((half * 2) / cell));
  const buckets: Array<IntegrationRoadSeg[] | null> = new Array(dim * dim).fill(null);

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.road.roadClass < 1 || p.road.roadClass > 3 || p.count < 2) continue;
    const padR = p.halfW + Math.max(sidewalkWidthM, BRIDGE_SIDEWALK_MAX_PROMENADE_M) + 4.5;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = p.xs[k];
      const az = p.zs[k];
      const vx = p.xs[k + 1] - ax;
      const vz = p.zs[k + 1] - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const len = Math.sqrt(lenSq);
      const seg: IntegrationRoadSeg = {
        profIdx: i,
        segIdx: k,
        isBridge: p.isBridge,
        ax,
        az,
        vx,
        vz,
        invLenSq: 1 / lenSq,
        dx: vx / len,
        dz: vz / len,
        px0: p.perpX[k],
        pz0: p.perpZ[k],
        px1: p.perpX[k + 1],
        pz1: p.perpZ[k + 1],
        halfW: p.halfW,
        ya: p.ys[k],
        yb: p.ys[k + 1],
      };
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(ax, ax + vx) - padR + half) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(ax, ax + vx) + padR + half) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(az, az + vz) - padR + half) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(az, az + vz) + padR + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let b = buckets[idx];
          if (!b) { b = []; buckets[idx] = b; }
          b.push(seg);
        }
      }
    }
  }

  type SepPoly = { xs: Float32Array; zs: Float32Array; minX: number; maxX: number; minZ: number; maxZ: number };
  const sepCell = 24.0;
  const invSepCell = 1 / sepCell;
  const sepDim = Math.max(1, Math.ceil((half * 2) / sepCell));
  const buildPolyIndex = (dms: ReadonlyArray<ReadonlyArray<number>>): ((x: number, z: number) => boolean) | null => {
    const pBuckets: Array<SepPoly[] | null> = new Array(sepDim * sepDim).fill(null);
    let anyPoly = false;
    for (let i = 0; i < dms.length; i++) {
      const dm = dms[i];
      const n = Math.floor(dm.length / 2);
      if (n < 3) continue;
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        const x = dm[k * 2] * 0.1;
        const z = dm[k * 2 + 1] * 0.1;
        xs[k] = x; zs[k] = z;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const poly: SepPoly = { xs, zs, minX, maxX, minZ, maxZ };
      const c0 = Math.max(0, Math.min(sepDim - 1, Math.floor((minX + half) * invSepCell)));
      const c1 = Math.max(0, Math.min(sepDim - 1, Math.floor((maxX + half) * invSepCell)));
      const r0 = Math.max(0, Math.min(sepDim - 1, Math.floor((minZ + half) * invSepCell)));
      const r1 = Math.max(0, Math.min(sepDim - 1, Math.floor((maxZ + half) * invSepCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * sepDim + c;
          let b = pBuckets[idx];
          if (!b) { b = []; pBuckets[idx] = b; }
          b.push(poly);
        }
      }
      anyPoly = true;
    }
    if (!anyPoly) return null;
    return (x: number, z: number): boolean => {
      const c = Math.max(0, Math.min(sepDim - 1, Math.floor((x + half) * invSepCell)));
      const r = Math.max(0, Math.min(sepDim - 1, Math.floor((z + half) * invSepCell)));
      const b = pBuckets[r * sepDim + c];
      if (!b) return false;
      for (let i = 0; i < b.length; i++) {
        const p = b[i];
        if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
        if (pointInPolyXZ(x, z, p.xs, p.zs)) return true;
      }
      return false;
    };
  };

  const greenDms: Array<ReadonlyArray<number>> = [];
  if (green) for (let i = 0; i < green.length; i++) if (green[i].ptsDm && green[i].ptsDm.length >= 6) greenDms.push(green[i].ptsDm);
  const plazaDms: Array<ReadonlyArray<number>> = [];
  if (plazas) for (let i = 0; i < plazas.length; i++) if (plazas[i].ptsDm && plazas[i].ptsDm.length >= 6) plazaDms.push(plazas[i].ptsDm);
  const bldDms: Array<ReadonlyArray<number>> = [];
  if (buildings) for (let i = 0; i < buildings.length; i++) if (buildings[i].polyDm && buildings[i].polyDm.length >= 6) bldDms.push(buildings[i].polyDm);

  const inGreen = buildPolyIndex(greenDms);
  const inPlaza = buildPolyIndex(plazaDms);
  const inBld = buildPolyIndex(bldDms);

  const PARALLEL_COS_MIN = 0.85; // ~31.8 deg max angle
  const AT_GRADE_EDGE_GAP_MAX_M = 0.85; // absorb footpaths overlapping or sitting cm beside the curb sidewalk
  const BRIDGE_EDGE_GAP_MAX_M = 2.4;
  const BRIDGE_CURB_DIST_MAX_M = 3.0;
  const AT_GRADE_TIER_DELTA_MAX_M = 1.5;
  const BRIDGE_TIER_DELTA_MAX_M = 8.0;
  const FOOTPATH_LIFT_M = 0.03;

  interface MatchInfo {
    seg: IntegrationRoadSeg;
    t: number;
    cx: number;
    cz: number;
    dist: number;
    curbDist: number;
    edgeGap: number;
    isLeft: boolean;
    nx: number;
    nz: number;
  }

  const matchSample = (
    sx: number,
    sz: number,
    sy: number,
    ux: number,
    uz: number,
    fpHalfW: number,
    fpIsBridge: boolean,
    ignoreAngle: boolean
  ): MatchInfo | null => {
    const c = Math.max(0, Math.min(dim - 1, Math.floor((sx + half) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((sz + half) * invCell)));
    const b = buckets[r * dim + c];
    if (!b) return null;

    let best: MatchInfo | null = null;
    for (let i = 0; i < b.length; i++) {
      const s = b[i];
      if (!ignoreAngle && Math.abs(ux * s.dx + uz * s.dz) < PARALLEL_COS_MIN) continue;
      let t = ((sx - s.ax) * s.vx + (sz - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = s.ax + t * s.vx;
      const cz = s.az + t * s.vz;
      const dist = Math.hypot(sx - cx, sz - cz);
      const curbDist = dist - s.halfW;
      const isBridgePair = fpIsBridge || s.isBridge;
      const baseSwW = s.isBridge ? bridgeSidewalkWidthM : sidewalkWidthM;
      const edgeGap = curbDist - baseSwW - fpHalfW;

      if (isBridgePair) {
        if (edgeGap > BRIDGE_EDGE_GAP_MAX_M || curbDist > BRIDGE_CURB_DIST_MAX_M) continue;
      } else {
        if (edgeGap > AT_GRADE_EDGE_GAP_MAX_M) continue;
      }

      const roadY = s.ya + t * (s.yb - s.ya);
      if (!Number.isFinite(roadY)) continue;
      const tierDelta = isBridgePair ? Math.abs(roadY - sy) : Math.abs((roadY + sidewalkCurbHeightM) - sy);
      if (tierDelta > (isBridgePair ? BRIDGE_TIER_DELTA_MAX_M : AT_GRADE_TIER_DELTA_MAX_M)) continue;

      if (!best || edgeGap < best.edgeGap) {
        const px = s.px0 + t * (s.px1 - s.px0);
        const pz = s.pz0 + t * (s.pz1 - s.pz0);
        const isLeft = (sx - cx) * px + (sz - cz) * pz >= 0;
        const nx = dist > 1e-4 ? (sx - cx) / dist : (isLeft ? px : -px);
        const nz = dist > 1e-4 ? (sz - cz) / dist : (isLeft ? pz : -pz);
        best = { seg: s, t, cx, cz, dist, curbDist, edgeGap, isLeft, nx, nz };
      }
    }
    if (!best) return null;

    const isBridgeBoth = fpIsBridge && best.seg.isBridge;
    const isAnyBridge = fpIsBridge || best.seg.isBridge;
    if (!isBridgeBoth && best.curbDist > 0.25 && best.dist > 1e-4) {
      const sepX = best.cx + best.nx * (best.seg.halfW + 0.5 * best.curbDist);
      const sepZ = best.cz + best.nz * (best.seg.halfW + 0.5 * best.curbDist);
      if (!isAnyBridge) {
        if (inGreen && inGreen(sepX, sepZ)) return null;
        if (inPlaza && inPlaza(sepX, sepZ)) return null;
        if (inBld && inBld(sepX, sepZ)) return null;
        if (nearWallFn && nearWallFn(sepX, sepZ)) return null;
      } else if (best.curbDist > 2.2) {
        if (inBld && inBld(sepX, sepZ)) return null;
        if (nearWallFn && nearWallFn(sepX, sepZ)) return null;
      }
    }
    if (!isAnyBridge && best.curbDist > sidewalkWidthM * 0.75 && inGreen && inGreen(sx, sz)) {
      return null;
    }
    return best;
  };

  interface BridgeSideAccum {
    maxWidthM: number;
    matchedLenM: number;
    hasBridgeFp: boolean;
    vertexTargetW: Float32Array;
  }
  const bridgeSideAccums = new Map<string, BridgeSideAccum>();
  const recordBridgeWidening = (
    profIdx: number,
    isLeft: boolean,
    segIdx: number,
    targetW: number,
    spanLenM: number,
    fromBridgeFp: boolean
  ) => {
    const key = `${profIdx}:${isLeft ? 'L' : 'R'}`;
    let acc = bridgeSideAccums.get(key);
    if (!acc) {
      const count = profiles[profIdx].count;
      acc = {
        maxWidthM: bridgeSidewalkWidthM,
        matchedLenM: 0,
        hasBridgeFp: false,
        vertexTargetW: new Float32Array(count).fill(bridgeSidewalkWidthM),
      };
      bridgeSideAccums.set(key, acc);
    }
    if (targetW > acc.maxWidthM) acc.maxWidthM = targetW;
    acc.matchedLenM += spanLenM;
    if (fromBridgeFp) acc.hasBridgeFp = true;
    if (targetW > acc.vertexTargetW[segIdx]) acc.vertexTargetW[segIdx] = targetW;
    if (targetW > acc.vertexTargetW[segIdx + 1]) acc.vertexTargetW[segIdx + 1] = targetW;
  };

  const recordGroundWidening = (
    m: MatchInfo,
    desiredTotalW: number
  ) => {
    const extraW = desiredTotalW - sidewalkWidthM;
    if (extraW <= 0.15) return;
    // Only extrude outward when clear of buildings, green areas, plazas, and retaining walls
    const outX = m.cx + m.nx * (m.seg.halfW + desiredTotalW);
    const outZ = m.cz + m.nz * (m.seg.halfW + desiredTotalW);
    const midOutX = m.cx + m.nx * (m.seg.halfW + sidewalkWidthM + 0.5 * extraW);
    const midOutZ = m.cz + m.nz * (m.seg.halfW + sidewalkWidthM + 0.5 * extraW);
    if (inBld && (inBld(outX, outZ) || inBld(midOutX, midOutZ))) return;
    if (inGreen && (inGreen(outX, outZ) || inGreen(midOutX, midOutZ))) return;
    if (inPlaza && (inPlaza(outX, outZ) || inPlaza(midOutX, midOutZ))) return;
    if (nearWallFn && (nearWallFn(outX, outZ) || nearWallFn(midOutX, midOutZ))) return;

    const map = m.isLeft ? result.leftGroundExtraSwWByProfile : result.rightGroundExtraSwWByProfile;
    let arr = map.get(m.seg.profIdx);
    if (!arr) {
      arr = new Float32Array(profiles[m.seg.profIdx].count);
      map.set(m.seg.profIdx, arr);
    }
    if (extraW > arr[m.seg.segIdx]) arr[m.seg.segIdx] = extraW;
    if (extraW > arr[m.seg.segIdx + 1]) arr[m.seg.segIdx + 1] = extraW;
  };

  for (let i = 0; i < profiles.length; i++) {
    const fp = profiles[i];
    if (fp.road.tunnel || fp.road.roadClass <= maxVehicularRoadClass || fp.count < 2) continue;

    const segCount = fp.count - 1;
    const skip = new Uint8Array(segCount);
    let totalLen = 0;
    let absorbedLen = 0;
    let anySkipped = false;

    const applyMatch = (m: MatchInfo, spanLenM: number) => {
      if (m.seg.isBridge) {
        const minTarget = fp.isBridge ? BRIDGE_SIDEWALK_MIN_PROMENADE_M : bridgeSidewalkWidthM;
        const desiredW = Math.max(
          minTarget,
          Math.min(BRIDGE_SIDEWALK_MAX_PROMENADE_M, m.curbDist + fp.halfW)
        );
        if (desiredW > bridgeSidewalkWidthM + 0.05) {
          recordBridgeWidening(m.seg.profIdx, m.isLeft, m.seg.segIdx, desiredW, spanLenM, fp.isBridge);
        }
      } else if (!fp.isBridge) {
        const desiredW = Math.max(
          sidewalkWidthM,
          Math.min(GROUND_SIDEWALK_MAX_WIDENED_M, m.curbDist + fp.halfW)
        );
        recordGroundWidening(m, desiredW);
      }
    };

    for (let s = 0; s < segCount; s++) {
      const ax = fp.xs[s];
      const az = fp.zs[s];
      const bx = fp.xs[s + 1];
      const bz = fp.zs[s + 1];
      const fdx = bx - ax;
      const fdz = bz - az;
      const segLen = Math.hypot(fdx, fdz);
      totalLen += segLen;
      if (segLen < 0.25) continue;
      const ux = fdx / segLen;
      const uz = fdz / segLen;

      if (fp.isBridge) {
        const subCount = Math.max(3, Math.ceil(segLen / 4.0));
        const subLen = segLen / subCount;
        let hitCount = 0;
        for (let k = 0; k < subCount; k++) {
          const u = (k + 0.5) / subCount;
          const sx = ax + fdx * u;
          const sz = az + fdz * u;
          const sy = fp.ys[s] + (fp.ys[s + 1] - fp.ys[s]) * u;
          const m = matchSample(sx, sz, sy, ux, uz, fp.halfW, true, false);
          if (m) {
            hitCount++;
            absorbedLen += subLen;
            applyMatch(m, subLen);
          }
        }
        if (hitCount > 0 && hitCount * 2 >= subCount) {
          skip[s] = 1;
          anySkipped = true;
        }
      } else {
        const mx = 0.5 * (ax + bx);
        const mz = 0.5 * (az + bz);
        const sy = sampleLocalTileHeightY(gradedGrid, tileSizeM, mx, mz) + FOOTPATH_LIFT_M;
        const m = matchSample(mx, mz, sy, ux, uz, fp.halfW, false, false);
        if (m) {
          skip[s] = 1;
          absorbedLen += segLen;
          anySkipped = true;
          applyMatch(m, segLen);
        }
      }
    }

    // Suppress short corner-chamfer turns (<= 4.5 m) sandwiched between two suppressed parallel segments
    for (let s = 1; s < segCount - 1; s++) {
      if (skip[s] === 0 && skip[s - 1] === 1 && skip[s + 1] === 1) {
        const ax = fp.xs[s];
        const az = fp.zs[s];
        const bx = fp.xs[s + 1];
        const bz = fp.zs[s + 1];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen <= 4.5 && segLen >= 0.25) {
          const mx = 0.5 * (ax + bx);
          const mz = 0.5 * (az + bz);
          const sy = fp.isBridge
            ? 0.5 * (fp.ys[s] + fp.ys[s + 1])
            : sampleLocalTileHeightY(gradedGrid, tileSizeM, mx, mz) + FOOTPATH_LIFT_M;
          const m = matchSample(mx, mz, sy, (bx - ax) / segLen, (bz - az) / segLen, fp.halfW, fp.isBridge, true);
          if (m) {
            skip[s] = 1;
            absorbedLen += segLen;
            anySkipped = true;
            applyMatch(m, segLen);
          }
        }
      }
    }

    if (fp.isBridge) {
      const ratio = totalLen > 0.1 ? absorbedLen / totalLen : 0;
      if (ratio >= 0.55 || (totalLen <= 8.0 && ratio >= 0.4)) {
        result.absorbedFootpathBridgeProfiles.add(i);
        result.stats.absorbedBridgeCount++;
      }
    } else if (anySkipped) {
      result.skipFootpathSegByProfile.set(i, skip);
      for (let s = 0; s < segCount; s++) {
        if (skip[s] === 1) result.stats.absorbedFootpathSegCount++;
      }
    }
  }

  // Finalize smooth, architecturally crisp bridge promenade widths per side
  const widenedBridgeSet = new Set<number>();
  for (const [key, acc] of bridgeSideAccums.entries()) {
    const colon = key.indexOf(':');
    const profIdx = Number(key.slice(0, colon));
    const isLeft = key.slice(colon + 1) === 'L';
    const prof = profiles[profIdx];
    const totalBridgeLen = prof.dists[prof.count - 1];
    const outArr = new Float32Array(prof.count);

    // Widen the full bridge span uniformly when a floating footpath bridge was absorbed
    // or when a substantial fraction of the span runs parallel to a footpath.
    if (acc.hasBridgeFp || acc.matchedLenM >= Math.min(4.0, totalBridgeLen * 0.35)) {
      outArr.fill(acc.maxWidthM);
    } else {
      outArr.set(acc.vertexTargetW);
      // Gentle 1-pass smoothing so partial promenades taper cleanly into the standard sidewalk
      const tmp = new Float32Array(outArr);
      for (let v = 1; v < prof.count - 1; v++) {
        outArr[v] = Math.max(tmp[v], 0.25 * tmp[v - 1] + 0.5 * tmp[v] + 0.25 * tmp[v + 1]);
      }
    }

    if (isLeft) result.leftBridgeSwWByProfile.set(profIdx, outArr);
    else result.rightBridgeSwWByProfile.set(profIdx, outArr);
    widenedBridgeSet.add(profIdx);
  }
  result.stats.widenedBridgeCount = widenedBridgeSet.size;
  const widenedGroundSet = new Set<number>();
  for (const idx of result.leftGroundExtraSwWByProfile.keys()) widenedGroundSet.add(idx);
  for (const idx of result.rightGroundExtraSwWByProfile.keys()) widenedGroundSet.add(idx);
  result.stats.widenedGroundProfileCount = widenedGroundSet.size;

  return result;
}

/** Shared smooth curb-height ramp used by both straight and tapered corner sidewalks in experimental mode. */
export function computeSmoothSidewalkCurbHeight(widthM: number, hMul = 1.0, sidewalkCurbHeightM = 0.14): number {
  const widthFactor = smoothstep01Local(Math.max(0, Math.min(1, (widthM - 0.03) / 0.65)));
  return Math.max(0.002, sidewalkCurbHeightM * hMul * widthFactor);
}

/** Arc length of a junction corner curve. */
export function computeCornerArcLength(c: ComputedJunction['corners'][number]): number {
  let len = 0;
  for (let k = 1; k < c.ptsX.length; k++) {
    len += Math.hypot(c.ptsX[k] - c.ptsX[k - 1], c.ptsZ[k] - c.ptsZ[k - 1]);
  }
  return len;
}

/** Minimum corner arc length required to emit a curved tapered corner sidewalk on a mixed corner. */
export const MIN_MIXED_CORNER_TAPER_ARC_M = 1.5;

/** Checks whether a road profile endpoint connects to a skipped acute mixed junction corner. */
export function isAcuteMixedCornerAtLegSide(
  j: ComputedJunction | null | undefined,
  leg: ComputedJunction['legs'][number] | null | undefined,
  wantStartAtLegRight: boolean
): boolean {
  if (!j || !leg) return false;
  const legIdx = j.legs.indexOf(leg);
  if (legIdx < 0) return false;
  for (let ci = 0; ci < j.corners.length; ci++) {
    const c = j.corners[ci];
    const matches = wantStartAtLegRight ? c.legIndexA === legIdx : c.legIndexB === legIdx;
    if (!matches) continue;
    const legA = j.legs[c.legIndexA];
    const legB = j.legs[c.legIndexB];
    const hasA = (legA?.roadClass ?? 99) >= 1 && (legA?.roadClass ?? 99) <= 3;
    const hasB = (legB?.roadClass ?? 99) >= 1 && (legB?.roadClass ?? 99) <= 3;
    if (hasA === hasB) return false;
    if (computeCornerArcLength(c) >= MIN_MIXED_CORNER_TAPER_ARC_M) return false;
    if (legA && legB) {
      let gap = legB.angle - legA.angle;
      while (gap <= 0) gap += Math.PI * 2;
      while (gap > Math.PI * 2) gap -= Math.PI * 2;
      if (gap >= 1.05) return false;
    }
    return true;
  }
  return false;
}

/**
 * Emits a realistic tapered sidewalk transition along a mixed junction corner (one leg has a
 * sidewalk, the other does not): starts at full matched width/curb height on the sidewalk leg,
 * curves smoothly along the fillet, and feathers down in both width and height to a flush curb
 * nose before meeting the non-sidewalk road.
 *
 * Moved verbatim from aburraGeometry.ts.
 */
export function emitTaperedCornerSidewalk<TClipIndex, TBuf = ArchLayerBufferLike>(
  buf: TBuf,
  c: ComputedJunction['corners'][number],
  legA: ComputedJunction['legs'][number],
  legB: ComputedJunction['legs'][number],
  sidewalkAtStart: boolean,
  evalEdgeY: (x: number, z: number) => number,
  hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
  jnx: number,
  jny: number,
  jnz: number,
  nearWallFn: ((x: number, z: number) => boolean) | null | undefined,
  clipIndex: TClipIndex | null | undefined,
  ignoreJunctionIndex: number | undefined,
  deps: TaperedCornerEmitDeps<TClipIndex, TBuf>
): boolean {
  const {
    sidewalkWidthM: SIDEWALK_WIDTH_M,
    sidewalkCurbHeightM: SIDEWALK_CURB_HEIGHT_M,
    sidewalkSkirtDropM: SIDEWALK_SKIRT_DROP_M,
    pushTri,
    pushTopTriUp,
    segsProperlyIntersectXZ,
    emitClippedSidewalkTopTri,
    emitSidewalkQuadWithSkirts,
    emitSidewalkEndCap,
  } = deps;
  const pCount = c.ptsX.length;
  if (pCount < 2) return false;
  const evalOuterEdgeY = (ix: number, iz: number, ox: number, oz: number): number => {
    const ie = evalEdgeY(ix, iz);
    return ie + Math.max(-0.45, Math.min(0.45, evalEdgeY(ox, oz) - ie));
  };

  // Compute cumulative arc length ordered from the sidewalk end (d = 0) toward the non-sidewalk end (d = arcLen).
  const srcX = new Array<number>(pCount);
  const srcZ = new Array<number>(pCount);
  const srcNX = new Array<number>(pCount);
  const srcNZ = new Array<number>(pCount);
  const srcD = new Array<number>(pCount);
  srcD[0] = 0;
  for (let k = 0; k < pCount; k++) {
    const idx = sidewalkAtStart ? k : pCount - 1 - k;
    srcX[k] = c.ptsX[idx];
    srcZ[k] = c.ptsZ[idx];
    srcNX[k] = c.outNX[idx];
    srcNZ[k] = c.outNZ[idx];
    if (k > 0) {
      srcD[k] = srcD[k - 1] + Math.hypot(srcX[k] - srcX[k - 1], srcZ[k] - srcZ[k - 1]);
    }
  }
  const arcLen = srcD[pCount - 1];
  let gap = legB.angle - legA.angle;
  while (gap <= 0) gap += Math.PI * 2;
  while (gap > Math.PI * 2) gap -= Math.PI * 2;

  // Acute mixed corners too short for a real curved fillet must NOT spawn a raised curb sliver;
  // instead, close the concave V-notch pocket flush with the junction asphalt and seal the short
  // seam back onto the straight sidewalk end so no terrain grass shows through.
  // For non-acute short mixed corners (gap >= ~60°), smoothly feather a tapered wedge from the
  // straight sidewalk's full end edge down to flush asphalt at the non-sidewalk corner tip so no
  // triangular grass hole opens beside the intersection.
  if (arcLen < MIN_MIXED_CORNER_TAPER_ARC_M) {
    if (gap >= 1.05 && pCount >= 2) {
      const ax = srcX[0], az = srcZ[0];
      const zx = srcX[pCount - 1], zz = srcZ[pCount - 1];
      const ox = ax + srcNX[0] * SIDEWALK_WIDTH_M;
      const oz = az + srcNZ[0] * SIDEWALK_WIDTH_M;
      const aEdgeY = evalEdgeY(ax, az);
      const zEdgeY = evalEdgeY(zx, zz);
      const aTop = aEdgeY + SIDEWALK_CURB_HEIGHT_M;
      const oTop = evalOuterEdgeY(ax, az, ox, oz) + SIDEWALK_CURB_HEIGHT_M;
      const zTop = zEdgeY + 0.003;
      const wedgeArea = Math.abs((ox - ax) * (zz - az) - (zx - ax) * (oz - az)) * 0.5;
      if (wedgeArea >= 0.01) {
        const ok = emitClippedSidewalkTopTri(
          buf,
          ax, aTop, az, jnx, jny, jnz, 0, 0,
          ox, oTop, oz, jnx, jny, jnz, 0.5, 0,
          zx, zTop, zz, jnx, jny, jnz, 0, 0.3,
          clipIndex ?? null,
          hitsRoadOrJunc,
          ignoreJunctionIndex,
          true
        );
        if (ok) {
          // Fill any small outward-bowing curb arc segments between (ax, az) and (zx, zz) flush with the chord.
          for (let k = 1; k < pCount - 1; k++) {
            const bx = srcX[k], bz = srcZ[k];
            const cx = k === pCount - 2 ? zx : srcX[k + 1];
            const cz = k === pCount - 2 ? zz : srcZ[k + 1];
            const subArea = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
            if (subArea < 0.005) continue;
            const bFrac = srcD[k] / Math.max(1e-4, arcLen);
            const cFrac = (k === pCount - 2 ? arcLen : srcD[k + 1]) / Math.max(1e-4, arcLen);
            const bTop = evalEdgeY(bx, bz) + Math.max(0.003, SIDEWALK_CURB_HEIGHT_M * (1 - bFrac));
            const cTop = evalEdgeY(cx, cz) + Math.max(0.003, SIDEWALK_CURB_HEIGHT_M * (1 - cFrac));
            emitClippedSidewalkTopTri(
              buf,
              ax, aTop, az, jnx, jny, jnz, 0, 0,
              bx, bTop, bz, jnx, jny, jnz, 0, bFrac * 0.3,
              cx, cTop, cz, jnx, jny, jnz, 0, cFrac * 0.3,
              clipIndex ?? null,
              hitsRoadOrJunc,
              ignoreJunctionIndex,
              true
            );
          }
          // Outer tapered skirt along (ox, oz) -> (zx, zz)
          const sdx = zx - ox;
          const sdz = zz - oz;
          const sl = Math.hypot(sdx, sdz) || 1;
          let snx = -sdz / sl;
          let snz = sdx / sl;
          if (snx * (ox - ax) + snz * (oz - az) < 0) {
            snx = -snx;
            snz = -snz;
          }
          const oSk = oTop - SIDEWALK_SKIRT_DROP_M;
          const zSk = zEdgeY - 0.05;
          const flipS = (zz - oz) * snx - (zx - ox) * snz < 0;
          if (flipS) {
            pushTri(buf, ox, oTop, oz, ox, oSk, oz, zx, zSk, zz, snx, 0, snz, 0.5, 0, 0.65, 0, 0.65, 0.3, 0.74, 0.72, 0.69);
            pushTri(buf, ox, oTop, oz, zx, zSk, zz, zx, zTop, zz, snx, 0, snz, 0.5, 0, 0.65, 0.3, 0, 0.3, 0.74, 0.72, 0.69);
          } else {
            pushTri(buf, ox, oTop, oz, zx, zSk, zz, ox, oSk, oz, snx, 0, snz, 0.5, 0, 0.65, 0.3, 0.65, 0, 0.74, 0.72, 0.69);
            pushTri(buf, ox, oTop, oz, zx, zTop, zz, zx, zSk, zz, snx, 0, snz, 0.5, 0, 0, 0.3, 0.65, 0.3, 0.74, 0.72, 0.69);
          }
          return true;
        }
      }
    }
    if (pCount >= 3) {
      const ax = srcX[0], az = srcZ[0];
      const zx = srcX[pCount - 1], zz = srcZ[pCount - 1];
      const aY = evalEdgeY(ax, az) + 0.003;
      const zY = evalEdgeY(zx, zz) + 0.003;
      let filledAny = false;
      for (let k = 1; k < pCount - 1; k++) {
        const bx = srcX[k], bz = srcZ[k];
        const cx = k === pCount - 2 ? zx : srcX[k + 1];
        const cz = k === pCount - 2 ? zz : srcZ[k + 1];
        const triArea = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
        if (triArea < 0.01) continue;
        // Skip only if the intermediate corner point bows outward past the chord (convex corner).
        const chx = zx - ax, chz = zz - az;
        const chLenSq = chx * chx + chz * chz;
        if (chLenSq > 1e-6) {
          const t = Math.max(0, Math.min(1, ((bx - ax) * chx + (bz - az) * chz) / chLenSq));
          const toMidX = bx - (ax + t * chx);
          const toMidZ = bz - (az + t * chz);
          if (toMidX * srcNX[k] + toMidZ * srcNZ[k] > 0.01) continue;
        }
        const bY = evalEdgeY(bx, bz) + 0.003;
        const cY = evalEdgeY(cx, cz) + 0.003;
        pushTopTriUp(
          buf,
          ax, aY, az, jnx, jny, jnz, ax * 0.25, az * 0.25,
          bx, bY, bz, jnx, jny, jnz, bx * 0.25, bz * 0.25,
          cx, cY, cz, jnx, jny, jnz, cx * 0.25, cz * 0.25
        );
        filledAny = true;
      }
      // Seal the tiny chord-to-sidewalk seam behind the acute corner so no 5–15 cm grass slit remains.
      if (filledAny) {
        const midX = 0.5 * (ax + zx);
        const midZ = 0.5 * (az + zz);
        const apexIdx = pCount >> 1;
        const dx = midX - srcX[apexIdx];
        const dz = midZ - srcZ[apexIdx];
        const dl = Math.hypot(dx, dz);
        if (dl > 1e-4) {
          const ux = dx / dl;
          const uz = dz / dl;
          const sealDist = 0.18;
          const a2x = ax + ux * sealDist;
          const a2z = az + uz * sealDist;
          const z2x = zx + ux * sealDist;
          const z2z = zz + uz * sealDist;
          const a2Y = evalEdgeY(a2x, a2z) + 0.0025;
          const z2Y = evalEdgeY(z2x, z2z) + 0.0025;
          const sArea = Math.abs((zx - ax) * (z2z - az) - (z2x - ax) * (zz - az)) * 0.5;
          if (sArea >= 0.01) {
            pushTopTriUp(
              buf,
              ax, aY, az, jnx, jny, jnz, ax * 0.25, az * 0.25,
              zx, zY, zz, jnx, jny, jnz, zx * 0.25, zz * 0.25,
              z2x, z2Y, z2z, jnx, jny, jnz, z2x * 0.25, z2z * 0.25
            );
            pushTopTriUp(
              buf,
              ax, aY, az, jnx, jny, jnz, ax * 0.25, az * 0.25,
              z2x, z2Y, z2z, jnx, jny, jnz, z2x * 0.25, z2z * 0.25,
              a2x, a2Y, a2z, jnx, jny, jnz, a2x * 0.25, a2z * 0.25
            );
          }
        }
      }
    }
    return false;
  }

  // Voronoi-clamp starting width on acute corners so the apron never overlaps the neighboring leg.
  const otherLeg = sidewalkAtStart ? legB : legA;
  const distToLegRay = (px: number, pz: number, ox: number, oz: number, dx: number, dz: number): number => {
    const t = Math.max(0, (px - ox) * dx + (pz - oz) * dz);
    return Math.hypot(px - (ox + t * dx), pz - (oz + t * dz));
  };
  let startW = SIDEWALK_WIDTH_M;
  if (gap < 1.45) {
    const ix = srcX[0], iz = srcZ[0];
    const nx = srcNX[0], nz = srcNZ[0];
    const ox = srcX[pCount - 1], oz = srcZ[pCount - 1];
    const d0 = distToLegRay(ix, iz, ox, oz, otherLeg.dirX, otherLeg.dirZ);
    const d1 = distToLegRay(ix + nx * 0.25, iz + nz * 0.25, ox, oz, otherLeg.dirX, otherLeg.dirZ);
    if (d1 < d0 - 0.01 && distToLegRay(ix + nx * SIDEWALK_WIDTH_M, iz + nz * SIDEWALK_WIDTH_M, ox, oz, otherLeg.dirX, otherLeg.dirZ) < SIDEWALK_WIDTH_M) {
      let lo = 0;
      let hi = SIDEWALK_WIDTH_M;
      for (let it = 0; it < 8; it++) {
        const mid = 0.5 * (lo + hi);
        if (distToLegRay(ix + nx * mid, iz + nz * mid, ox, oz, otherLeg.dirX, otherLeg.dirZ) > mid) lo = mid;
        else hi = mid;
      }
      startW = Math.max(0.04, lo);
    }
  }
  const startCurbScale = smoothstep01Local(Math.max(0, Math.min(1, (startW - 0.03) / 0.65)));
  if (startW < 0.22 && arcLen < 2.2) return false;

  const isAcute = gap < 1.05 || arcLen < 2.0;
  const leadIn = isAcute ? 0 : arcLen <= 6.0 ? 0 : Math.min(1.8, arcLen * 0.15);
  const taperEnd = isAcute
    ? arcLen
    : arcLen <= 6.0
      ? arcLen
      : Math.min(arcLen, leadIn + Math.max(4.5, Math.min(8.0, arcLen * 0.50)));
  const taperSpan = Math.max(0.2, taperEnd - leadIn);

  const sampleAtArc = (d: number): { ix: number; iz: number; nx: number; nz: number } => {
    if (d <= 0) return { ix: srcX[0], iz: srcZ[0], nx: srcNX[0], nz: srcNZ[0] };
    if (d >= arcLen) return { ix: srcX[pCount - 1], iz: srcZ[pCount - 1], nx: srcNX[pCount - 1], nz: srcNZ[pCount - 1] };
    let lo = 0;
    while (lo < pCount - 2 && srcD[lo + 1] < d) lo++;
    const segLen = Math.max(1e-6, srcD[lo + 1] - srcD[lo]);
    const t = Math.max(0, Math.min(1, (d - srcD[lo]) / segLen));
    const ix = srcX[lo] + (srcX[lo + 1] - srcX[lo]) * t;
    const iz = srcZ[lo] + (srcZ[lo + 1] - srcZ[lo]) * t;
    let nx = srcNX[lo] + (srcNX[lo + 1] - srcNX[lo]) * t;
    let nz = srcNZ[lo] + (srcNZ[lo + 1] - srcNZ[lo]) * t;
    const nl = Math.hypot(nx, nz);
    if (nl > 1e-5) {
      nx /= nl;
      nz /= nl;
    } else {
      nx = srcNX[lo];
      nz = srcNZ[lo];
    }
    return { ix, iz, nx, nz };
  };

  const widthAndHeightAt = (d: number): { w: number; h: number } => {
    const u = Math.max(0, Math.min(1, (d - leadIn) / taperSpan));
    const wEase = smoothstep01Local(u);
    const minW = 0.03;
    const w = Math.max(minW, startW * (1 - wEase));
    const hPhase = isAcute ? u : Math.max(0, Math.min(1, (u - 0.15) / 0.85));
    const hByWidth = computeSmoothSidewalkCurbHeight(w, 1.0, SIDEWALK_CURB_HEIGHT_M);
    const hByArc = Math.max(0.002, SIDEWALK_CURB_HEIGHT_M * startCurbScale * (1 - smoothstep01Local(hPhase)));
    return { w, h: Math.min(hByWidth, hByArc) };
  };

  const numSegs = isAcute
    ? Math.max(4, Math.ceil(taperEnd / 0.5))
    : Math.max(6, Math.min(20, Math.ceil(taperEnd / 0.9)));

  // For short or tightly-curving tapered corners where a parallel offset ribbon would fold or
  // cross itself into a bow-tie, emit a guaranteed-simple triangle fan anchored at the full
  // sidewalk corner `o0` sweeping monotonically along the inner curb curve down to flush tip `pN`.
  const ribbonWouldFold = (): boolean => {
    if (gap < 1.05) return false;
    if (arcLen <= 2.6) return true;
    let pv = sampleAtArc(0);
    let pvWH = widthAndHeightAt(0);
    let pvOx = pv.ix + pv.nx * pvWH.w;
    let pvOz = pv.iz + pv.nz * pvWH.w;
    for (let s = 1; s <= numSegs; s++) {
      const d1 = (taperEnd * s) / numSegs;
      const cu = sampleAtArc(d1);
      const cuWH = widthAndHeightAt(d1);
      const cuOx = cu.ix + cu.nx * cuWH.w;
      const cuOz = cu.iz + cu.nz * cuWH.w;
      const idx = cu.ix - pv.ix, idz = cu.iz - pv.iz;
      const odx = cuOx - pvOx, odz = cuOz - pvOz;
      if (idx * odx + idz * odz < -1e-4) return true;
      if (segsProperlyIntersectXZ(pv.ix, pv.iz, pvOx, pvOz, cu.ix, cu.iz, cuOx, cuOz)) return true;
      pv = cu; pvOx = cuOx; pvOz = cuOz;
    }
    return false;
  };
  if (pCount >= 2 && ribbonWouldFold()) {
    const o0x = srcX[0] + srcNX[0] * startW;
    const o0z = srcZ[0] + srcNZ[0] * startW;
    const o0Top = evalOuterEdgeY(srcX[0], srcZ[0], o0x, o0z) + SIDEWALK_CURB_HEIGHT_M * startCurbScale;
    const o0U = 0.5 * (startW / SIDEWALK_WIDTH_M);
    const totalCross =
      (srcX[0] - o0x) * (srcZ[pCount - 1] - o0z) - (srcZ[0] - o0z) * (srcX[pCount - 1] - o0x);
    const refSign = totalCross >= 0 ? 1 : -1;
    let fanOk = Math.abs(totalCross) > 0.02;
    if (fanOk) {
      for (let k = 0; k < pCount - 1; k++) {
        const cr =
          (srcX[k] - o0x) * (srcZ[k + 1] - o0z) - (srcZ[k] - o0z) * (srcX[k + 1] - o0x);
        if (cr * refSign <= -1e-4) {
          fanOk = false;
          break;
        }
      }
    }
    if (fanOk) {
      let emittedFan = false;
      const pTops = new Array<number>(pCount);
      const pEdges = new Array<number>(pCount);
      for (let k = 0; k < pCount; k++) {
        const u = arcLen > 1e-4 ? srcD[k] / arcLen : 0;
        const h = Math.max(0.003, SIDEWALK_CURB_HEIGHT_M * startCurbScale * (1 - smoothstep01Local(u)));
        const ey = evalEdgeY(srcX[k], srcZ[k]);
        pEdges[k] = ey;
        pTops[k] = ey + h;
      }
      for (let k = 0; k < pCount - 1; k++) {
        const ax = srcX[k], az = srcZ[k], aTop = pTops[k];
        const bx = srcX[k + 1], bz = srcZ[k + 1], bTop = pTops[k + 1];
        const area = Math.abs((o0x - ax) * (bz - az) - (bx - ax) * (o0z - az)) * 0.5;
        if (area < 0.004) continue;
        const ok = emitClippedSidewalkTopTri(
          buf,
          ax, aTop, az, jnx, jny, jnz, 0, srcD[k] / 4,
          o0x, o0Top, o0z, jnx, jny, jnz, o0U, 0,
          bx, bTop, bz, jnx, jny, jnz, 0, srcD[k + 1] / 4,
          clipIndex ?? null,
          hitsRoadOrJunc,
          ignoreJunctionIndex,
          true
        );
        if (ok) emittedFan = true;
        // Inner curb vertical face along p[k] -> p[k+1]
        const segL = Math.hypot(bx - ax, bz - az);
        if (segL >= 0.015) {
          const innerOnWall =
            nearWallFn != null &&
            (nearWallFn(ax, az) || nearWallFn(bx, bz) || nearWallFn(0.5 * (ax + bx), 0.5 * (az + bz)));
          if (!innerOnWall) {
            const nxAvg = 0.5 * (srcNX[k] + srcNX[k + 1]);
            const nzAvg = 0.5 * (srcNZ[k] + srcNZ[k + 1]);
            const flipV = (bz - az) * nxAvg - (bx - ax) * nzAvg < 0;
            const aBot = pEdges[k] - 0.15;
            const bBot = pEdges[k + 1] - 0.15;
            if (!flipV) {
              pushTri(buf, ax, aBot, az, bx, bBot, bz, bx, bTop, bz, -nxAvg, 0, -nzAvg, 0, srcD[k] / 4, 0, srcD[k + 1] / 4, 0.12, srcD[k + 1] / 4, 0.78, 0.76, 0.73);
              pushTri(buf, ax, aBot, az, bx, bTop, bz, ax, aTop, az, -nxAvg, 0, -nzAvg, 0, srcD[k] / 4, 0.12, srcD[k + 1] / 4, 0.12, srcD[k] / 4, 0.78, 0.76, 0.73);
            } else {
              pushTri(buf, ax, aBot, az, bx, bTop, bz, bx, bBot, bz, -nxAvg, 0, -nzAvg, 0, srcD[k] / 4, 0.12, srcD[k + 1] / 4, 0, srcD[k + 1] / 4, 0.78, 0.76, 0.73);
              pushTri(buf, ax, aBot, az, ax, aTop, az, bx, bTop, bz, -nxAvg, 0, -nzAvg, 0, srcD[k] / 4, 0.12, srcD[k] / 4, 0.12, srcD[k + 1] / 4, 0.78, 0.76, 0.73);
            }
          }
        }
      }
      if (emittedFan) {
        // Single clean outer tapered skirt along o0 -> p[last] pointing strictly outward away from p0
        const zx = srcX[pCount - 1], zz = srcZ[pCount - 1];
        const zTop = pTops[pCount - 1];
        const zSk = pEdges[pCount - 1] - 0.05;
        const o0Sk = o0Top - Math.max(0.05, SIDEWALK_CURB_HEIGHT_M * startCurbScale + 0.05);
        const outerOnWall =
          nearWallFn != null &&
          (nearWallFn(o0x, o0z) || nearWallFn(zx, zz) || nearWallFn(0.5 * (o0x + zx), 0.5 * (o0z + zz)));
        if (!outerOnWall) {
          const sdx = zx - o0x, sdz = zz - o0z;
          const sl = Math.hypot(sdx, sdz) || 1;
          let snx = -sdz / sl, snz = sdx / sl;
          if (snx * (o0x - srcX[0]) + snz * (o0z - srcZ[0]) < 0) {
            snx = -snx;
            snz = -snz;
          }
          const flipS = sdz * snx - sdx * snz < 0;
          if (flipS) {
            pushTri(buf, o0x, o0Top, o0z, o0x, o0Sk, o0z, zx, zSk, zz, snx, 0, snz, o0U, 0, 0.65, 0, 0.65, arcLen / 4, 0.74, 0.72, 0.69);
            pushTri(buf, o0x, o0Top, o0z, zx, zSk, zz, zx, zTop, zz, snx, 0, snz, o0U, 0, 0.65, arcLen / 4, 0, arcLen / 4, 0.74, 0.72, 0.69);
          } else {
            pushTri(buf, o0x, o0Top, o0z, zx, zSk, zz, o0x, o0Sk, o0z, snx, 0, snz, o0U, 0, 0.65, arcLen / 4, 0.65, 0, 0.74, 0.72, 0.69);
            pushTri(buf, o0x, o0Top, o0z, zx, zTop, zz, zx, zSk, zz, snx, 0, snz, o0U, 0, 0, arcLen / 4, 0.65, arcLen / 4, 0.74, 0.72, 0.69);
          }
        }
        return true;
      }
    }
  }

  let emitted = false;
  let prev = sampleAtArc(0);
  let prevWH = widthAndHeightAt(0);
  let prevOx = prev.ix + prev.nx * prevWH.w;
  let prevOz = prev.iz + prev.nz * prevWH.w;
  let prevIE = evalEdgeY(prev.ix, prev.iz);
  let prevOE = evalOuterEdgeY(prev.ix, prev.iz, prevOx, prevOz);

  for (let s = 1; s <= numSegs; s++) {
    const d0 = (taperEnd * (s - 1)) / numSegs;
    const d1 = (taperEnd * s) / numSegs;
    const cur = sampleAtArc(d1);
    const curWH = widthAndHeightAt(d1);
    const curOx = cur.ix + cur.nx * curWH.w;
    const curOz = cur.iz + cur.nz * curWH.w;
    const curIE = evalEdgeY(cur.ix, cur.iz);
    const curOE = evalOuterEdgeY(cur.ix, cur.iz, curOx, curOz);

    const segLen = Math.hypot(cur.ix - prev.ix, cur.iz - prev.iz);
    if (segLen >= 0.015) {
      const i0Top = prevIE + prevWH.h;
      const i1Top = curIE + curWH.h;
      const o0Top = prevOE + prevWH.h;
      const o1Top = curOE + curWH.h;
      const i0Bot = prevIE - 0.15;
      const i1Bot = curIE - 0.15;
      const o0Sk = o0Top - Math.max(0.05, prevWH.h + 0.05);
      const o1Sk = o1Top - Math.max(0.05, curWH.h + 0.05);
      let ok = emitSidewalkQuadWithSkirts(
        buf,
        prev.ix, prev.iz, i0Top, i0Bot,
        prevOx, prevOz, o0Top, o0Sk,
        curOx, curOz, o1Top, o1Sk,
        cur.ix, cur.iz, i1Top, i1Bot,
        prev.nx, prev.nz, cur.nx, cur.nz,
        jnx, jny, jnz, jnx, jny, jnz,
        d0 / 4, d1 / 4,
        hitsRoadOrJunc,
        nearWallFn,
        clipIndex,
        ignoreJunctionIndex,
        true,
        undefined,
        false,
        0.5 * (prevWH.w / SIDEWALK_WIDTH_M),
        0.5 * (curWH.w / SIDEWALK_WIDTH_M),
        true
      );
      if (
        !ok &&
        !segsProperlyIntersectXZ(prev.ix, prev.iz, prevOx, prevOz, curOx, curOz, cur.ix, cur.iz) &&
        !segsProperlyIntersectXZ(prevOx, prevOz, curOx, curOz, cur.ix, cur.iz, prev.ix, prev.iz)
      ) {
        // On tight concave tapered bends the outer edge can swing past the inner tangent while
        // the quad itself remains simple and non-self-intersecting; triangulate it cleanly instead
        // of leaving a gaping hole between the straight sidewalk and the tapered corner.
        const cA1 = (prevOz - prev.iz) * (curOx - prev.ix) - (prevOx - prev.ix) * (curOz - prev.iz);
        const cA2 = (curOz - prev.iz) * (cur.ix - prev.ix) - (curOx - prev.ix) * (cur.iz - prev.iz);
        const diagAOk =
          !(Math.abs(cA1) < 1e-5 && Math.abs(cA2) < 1e-5) &&
          !(cA1 > 1e-5 && cA2 < -1e-5) &&
          !(cA1 < -1e-5 && cA2 > 1e-5);
        const cB1 = (prev.iz - prevOz) * (cur.ix - prevOx) - (prev.ix - prevOx) * (cur.iz - prevOz);
        const cB2 = (cur.iz - prevOz) * (curOx - prevOx) - (cur.ix - prevOx) * (curOz - prevOz);
        const diagBOk =
          !(Math.abs(cB1) < 1e-5 && Math.abs(cB2) < 1e-5) &&
          !(cB1 > 1e-5 && cB2 < -1e-5) &&
          !(cB1 < -1e-5 && cB2 > 1e-5);
        if (diagAOk || diagBOk) {
          const u0 = 0.5 * (prevWH.w / SIDEWALK_WIDTH_M);
          const u1 = 0.5 * (curWH.w / SIDEWALK_WIDTH_M);
          const v0 = d0 / 4;
          const v1 = d1 / 4;
          const e1 = diagAOk
            ? emitClippedSidewalkTopTri(buf, prev.ix, i0Top, prev.iz, jnx, jny, jnz, 0, v0, prevOx, o0Top, prevOz, jnx, jny, jnz, u0, v0, curOx, o1Top, curOz, jnx, jny, jnz, u1, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, true)
            : emitClippedSidewalkTopTri(buf, prevOx, o0Top, prevOz, jnx, jny, jnz, u0, v0, prev.ix, i0Top, prev.iz, jnx, jny, jnz, 0, v0, cur.ix, i1Top, cur.iz, jnx, jny, jnz, 0, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, true);
          const e2 = diagAOk
            ? emitClippedSidewalkTopTri(buf, prev.ix, i0Top, prev.iz, jnx, jny, jnz, 0, v0, curOx, o1Top, curOz, jnx, jny, jnz, u1, v1, cur.ix, i1Top, cur.iz, jnx, jny, jnz, 0, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, true)
            : emitClippedSidewalkTopTri(buf, prevOx, o0Top, prevOz, jnx, jny, jnz, u0, v0, cur.ix, i1Top, cur.iz, jnx, jny, jnz, 0, v1, curOx, o1Top, curOz, jnx, jny, jnz, u1, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, true);
          if (e1 || e2) {
            ok = true;
            const nxAvg = 0.5 * (prev.nx + cur.nx);
            const nzAvg = 0.5 * (prev.nz + cur.nz);
            const flipV = (cur.iz - prev.iz) * nxAvg - (cur.ix - prev.ix) * nzAvg < 0;
            if (!flipV) {
              pushTri(buf, prev.ix, i0Bot, prev.iz, cur.ix, i1Bot, cur.iz, cur.ix, i1Top, cur.iz, -nxAvg, 0, -nzAvg, 0, v0, 0, v1, 0.12, v1, 0.78, 0.76, 0.73);
              pushTri(buf, prev.ix, i0Bot, prev.iz, cur.ix, i1Top, cur.iz, prev.ix, i0Top, prev.iz, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0.12, v0, 0.78, 0.76, 0.73);
            } else {
              pushTri(buf, prev.ix, i0Bot, prev.iz, cur.ix, i1Top, cur.iz, cur.ix, i1Bot, cur.iz, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0, v1, 0.78, 0.76, 0.73);
              pushTri(buf, prev.ix, i0Bot, prev.iz, prev.ix, i0Top, prev.iz, cur.ix, i1Top, cur.iz, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v0, 0.12, v1, 0.78, 0.76, 0.73);
            }
          }
        }
      } else if (!ok) {
        // When the radial edges (prev.i->prev.o) and (cur.i->cur.o) cross inside a tight concave
        // bend, emit the non-crossing inner triangle up to their exact intersection point so no
        // gap opens between the straight sidewalk end and the next tapered segment.
        const r0x = prevOx - prev.ix, r0z = prevOz - prev.iz;
        const r1x = curOx - cur.ix, r1z = curOz - cur.iz;
        const denom = r0x * r1z - r0z * r1x;
        if (Math.abs(denom) > 1e-6) {
          const t0 = ((cur.ix - prev.ix) * r1z - (cur.iz - prev.iz) * r1x) / denom;
          const t1 = ((cur.ix - prev.ix) * r0z - (cur.iz - prev.iz) * r0x) / denom;
          if (t0 > 0.02 && t0 < 1.0 && t1 > 0.02 && t1 < 1.0) {
            const qx = prev.ix + r0x * t0;
            const qz = prev.iz + r0z * t0;
            const midIE = 0.5 * (prevIE + curIE);
            const qTop = midIE + Math.max(-0.45, Math.min(0.45, evalEdgeY(qx, qz) - midIE)) + 0.5 * (prevWH.h + curWH.h);
            const v0 = d0 / 4;
            const v1 = d1 / 4;
            const uQ = 0.5 * t0 * (prevWH.w / SIDEWALK_WIDTH_M);
            const filled = emitClippedSidewalkTopTri(
              buf,
              prev.ix, i0Top, prev.iz, jnx, jny, jnz, 0, v0,
              qx, qTop, qz, jnx, jny, jnz, uQ, 0.5 * (v0 + v1),
              cur.ix, i1Top, cur.iz, jnx, jny, jnz, 0, v1,
              clipIndex ?? null,
              hitsRoadOrJunc,
              ignoreJunctionIndex,
              true
            );
            if (filled) ok = true;
          }
        }
      }
      if (ok) emitted = true;
    }

    prev = cur;
    prevWH = curWH;
    prevOx = curOx;
    prevOz = curOz;
    prevIE = curIE;
    prevOE = curOE;
  }

  if (emitted && numSegs >= 1) {
    const beforeEnd = sampleAtArc(Math.max(0, taperEnd - 0.25));
    const cdx = prev.ix - beforeEnd.ix;
    const cdz = prev.iz - beforeEnd.iz;
    const cl = Math.hypot(cdx, cdz);
    if (cl > 1e-4) {
      emitSidewalkEndCap(
        buf,
        prev.ix, prev.iz, prevIE + prevWH.h, prevIE,
        prevOx, prevOz, prevOE + prevWH.h, prevOE,
        cdx / cl, cdz / cl,
        0.03
      );
    }
  }
  return emitted;
}
