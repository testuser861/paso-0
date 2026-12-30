import type { DynamicSurfaceProvider, DynamicSurfaceSample } from '../../game/geo';
import type { ConformedRoadProfile } from './aburraGeometry';
import type { DecodedHeightGrid, TileData } from './types';

export const SURFACE_KIND_ASPHALT = 0;
export const SURFACE_KIND_SIDEWALK = 1;
export const SURFACE_KIND_BRIDGE = 2;
export const SURFACE_KIND_TERRAIN = 3;
/** Unused bit 5 in quad `meta` byte marking a closed underground tunnel floor quad. */
export const SURFACE_META_TUNNEL_BIT = 32;
/** Unused bit 6 in `extraTriMeta` marking an elevated bridge sidewalk triangle (ignored when `refY` is undefined). */
export const SURFACE_META_ELEVATED_BIT = 64;
/** Neighbor-tile seam margin (m) checked when primary tile misses a road/sidewalk right at a tile boundary. */
const TILE_BORDER_SEAM_M = 2.5;

export const DEFAULT_SURFACE_GRID_CELL_M = 16;
const SIDEWALK_WIDTH_M = 2.0;
const SIDEWALK_CURB_HEIGHT_M = 0.14;

/** Maximum vertical step above `refY` considered reachable (prevents climbing walls or snapping to overhead slabs). */
const MULTI_LEVEL_STEP_UP_M = 0.6;
/** Minimum upward normal Y component accepted as a drivable surface (rejects vertical walls/skirts). */
const MIN_DRIVABLE_NORMAL_Y = 0.5;
/** Tiny barycentric tolerance so points exactly on shared quad edges never fall through cracks. */
const BARY_EPS = -1e-4;

/**
 * Coplanar tie-breaking priority (lower wins):
 * 0 = asphalt / bridge deck, 1 = sidewalk / footpath, 2 = draped terrain overlay (plaza / green).
 */
function surfaceKindPriority(kind: number): number {
  if (kind === SURFACE_KIND_SIDEWALK) return 1;
  if (kind === SURFACE_KIND_TERRAIN) return 2;
  return 0;
}

export interface RoadSurfaceSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
  /** 0 = asphalt, 1 = sidewalk, 2 = bridge, 3 = graded terrain */
  kind: number;
  roadClass: number;
  isBridge: boolean;
}

export function createRoadSurfaceSample(): RoadSurfaceSample {
  return { y: 0, nx: 0, ny: 1, nz: 0, kind: SURFACE_KIND_TERRAIN, roadClass: 99, isBridge: false };
}

export interface SidewalkEmitMask {
  leftSkip: Uint8Array;
  rightSkip: Uint8Array;
  leftSkipHitRoad?: Uint8Array;
  rightSkipHitRoad?: Uint8Array;
}

/**
 * Exact height & unit normal of the rendered terrain mesh at local tile coordinates (lx, lz),
 * honoring locked ungraded tile borders and matching the exact (a,d,b)/(b,d,e) triangle diagonal
 * emitted by `buildTileTerrainGeometryDataCore`.
 */
export function sampleTerrainTriangleInPlace(
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  lx: number,
  lz: number,
  out: { y: number; nx: number; ny: number; nz: number },
  legacyRawBorders = false
): void {
  const half = tileSizeM * 0.5;
  const maxCell = srcN - 2;
  const fx = (lx + half) / spacingM;
  const fz = (lz + half) / spacingM;

  let c = Math.floor(fx);
  let r = Math.floor(fz);
  if (c < 0) c = 0;
  else if (c > maxCell) c = maxCell;
  if (r < 0) r = 0;
  else if (r > maxCell) r = maxCell;

  let u = fx - c;
  let v = fz - r;
  if (u < 0) u = 0;
  else if (u > 1) u = 1;
  if (v < 0) v = 0;
  else if (v > 1) v = 1;

  const rBorder0 = legacyRawBorders && r === 0;
  const rBorder1 = legacyRawBorders && r + 1 === srcN - 1;
  const cBorder0 = legacyRawBorders && c === 0;
  const cBorder1 = legacyRawBorders && c + 1 === srcN - 1;

  const iA = r * srcN + c;
  const iB = iA + 1;
  const iD = iA + srcN;
  const iE = iD + 1;

  const ya = rBorder0 || cBorder0 ? rawHeightsY[iA] : gradedHeightsY[iA];
  const yb = rBorder0 || cBorder1 ? rawHeightsY[iB] : gradedHeightsY[iB];
  const yd = rBorder1 || cBorder0 ? rawHeightsY[iD] : gradedHeightsY[iD];
  const ye = rBorder1 || cBorder1 ? rawHeightsY[iE] : gradedHeightsY[iE];

  let nx: number;
  let ny: number;
  let nz: number;

  if (u + v <= 1) {
    // Triangle (a, d, b): a=(0,0), d=(0,1), b=(1,0)
    out.y = ya + u * (yb - ya) + v * (yd - ya);
    // Cross(d-a, b-a) = Cross((0, yd-ya, s), (s, yb-ya, 0))
    nx = -(yb - ya);
    ny = spacingM;
    nz = -(yd - ya);
  } else {
    // Triangle (b, d, e): b=(1,0), d=(0,1), e=(1,1)
    out.y = ye + (1 - u) * (yd - ye) + (1 - v) * (yb - ye);
    // Cross(d-b, e-b) = Cross((-s, yd-yb, s), (0, ye-yb, s))
    nx = -(ye - yd);
    ny = spacingM;
    nz = -(ye - yb);
  }

  const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
  out.nx = nx * invLen;
  out.ny = ny * invLen;
  out.nz = nz * invLen;
}

export function sampleTerrainTriangleY(
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  lx: number,
  lz: number,
  legacyRawBorders = false
): number {
  const half = tileSizeM * 0.5;
  const maxCell = srcN - 2;
  const fx = (lx + half) / spacingM;
  const fz = (lz + half) / spacingM;

  let c = Math.floor(fx);
  let r = Math.floor(fz);
  if (c < 0) c = 0;
  else if (c > maxCell) c = maxCell;
  if (r < 0) r = 0;
  else if (r > maxCell) r = maxCell;

  let u = fx - c;
  let v = fz - r;
  if (u < 0) u = 0;
  else if (u > 1) u = 1;
  if (v < 0) v = 0;
  else if (v > 1) v = 1;

  const rBorder0 = legacyRawBorders && r === 0;
  const rBorder1 = legacyRawBorders && r + 1 === srcN - 1;
  const cBorder0 = legacyRawBorders && c === 0;
  const cBorder1 = legacyRawBorders && c + 1 === srcN - 1;

  const iA = r * srcN + c;
  const iB = iA + 1;
  const iD = iA + srcN;
  const iE = iD + 1;

  if (u + v <= 1) {
    const ya = rBorder0 || cBorder0 ? rawHeightsY[iA] : gradedHeightsY[iA];
    const yb = rBorder0 || cBorder1 ? rawHeightsY[iB] : gradedHeightsY[iB];
    const yd = rBorder1 || cBorder0 ? rawHeightsY[iD] : gradedHeightsY[iD];
    return ya + u * (yb - ya) + v * (yd - ya);
  }
  const yb = rBorder0 || cBorder1 ? rawHeightsY[iB] : gradedHeightsY[iB];
  const yd = rBorder1 || cBorder0 ? rawHeightsY[iD] : gradedHeightsY[iD];
  const ye = rBorder1 || cBorder1 ? rawHeightsY[iE] : gradedHeightsY[iE];
  return ye + (1 - u) * (yd - ye) + (1 - v) * (yb - ye);
}

const _triScratch = { y: 0, nx: 0, ny: 1, nz: 0 };

/**
 * Compact CSR uniform-grid spatial index over the exact rendered road, bridge, sidewalk,
 * and graded terrain triangles of a single Valle de Aburrá tile.
 * All coordinates are stored in tile-local space centered at (centerX, centerZ) for full float32 precision.
 */
export class TileRoadSurfaceIndex {
  readonly key: string;
  readonly ix: number;
  readonly iz: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly tileSizeM: number;
  readonly halfTileM: number;
  readonly cellSizeM: number;
  readonly gridDim: number;

  readonly rawHeightsY: Float32Array;
  readonly gradedHeightsY: Float32Array;
  readonly srcN: number;
  readonly spacingM: number;

  /** 12 floats per quad: l0x,l0y,l0z, r0x,r0y,r0z, l1x,l1y,l1z, r1x,r1y,r1z */
  readonly quads: Float32Array;
  /** Packed byte: bits 0..1 = kind (0=asphalt,1=sidewalk,2=bridge), bits 2..4 = roadClass (0..7) */
  readonly meta: Uint8Array;
  readonly quadCount: number;
  readonly cellStarts: Int32Array;
  readonly cellIndices: Int32Array;

  /** Arbitrary intersection hub/fillet/apron triangles (9 floats per tri: ax,ay,az, bx,by,bz, cx,cy,cz). */
  readonly extraTris: Float32Array;
  /** Packed byte per extra triangle: bits 0..1 = kind, bits 2..4 = roadClass (0..7). */
  readonly extraTriMeta: Uint8Array;
  readonly extraTriCount: number;
  readonly triCellStarts: Int32Array;
  readonly triCellIndices: Int32Array;
  /** Experimental: prevent pinched inner-corner road/bridge/sidewalk slivers from falling through to terrain. */
  readonly allowPinchedRoadSlivers: boolean;
  /** Optional bit-packed mask (1 bit per terrain surface tri) marking triangles omitted from the rendered terrain mesh (e.g. tunnel portals). */
  readonly terrainOmitMask: Uint8Array | null;

  constructor(params: {
    key: string;
    ix: number;
    iz: number;
    centerX: number;
    centerZ: number;
    tileSizeM: number;
    cellSizeM: number;
    gridDim: number;
    rawHeightsY: Float32Array;
    gradedHeightsY: Float32Array;
    srcN: number;
    spacingM: number;
    quads: Float32Array;
    meta: Uint8Array;
    quadCount: number;
    cellStarts: Int32Array;
    cellIndices: Int32Array;
    extraTris: Float32Array;
    extraTriMeta: Uint8Array;
    extraTriCount: number;
    triCellStarts: Int32Array;
    triCellIndices: Int32Array;
    allowPinchedRoadSlivers?: boolean;
    terrainOmitMask?: Uint8Array | null;
  }) {
    this.key = params.key;
    this.ix = params.ix;
    this.iz = params.iz;
    this.centerX = params.centerX;
    this.centerZ = params.centerZ;
    this.tileSizeM = params.tileSizeM;
    this.halfTileM = params.tileSizeM * 0.5;
    this.cellSizeM = params.cellSizeM;
    this.gridDim = params.gridDim;
    this.rawHeightsY = params.rawHeightsY;
    this.gradedHeightsY = params.gradedHeightsY;
    this.srcN = params.srcN;
    this.spacingM = params.spacingM;
    this.quads = params.quads;
    this.meta = params.meta;
    this.quadCount = params.quadCount;
    this.cellStarts = params.cellStarts;
    this.cellIndices = params.cellIndices;
    this.extraTris = params.extraTris;
    this.extraTriMeta = params.extraTriMeta;
    this.extraTriCount = params.extraTriCount;
    this.triCellStarts = params.triCellStarts;
    this.triCellIndices = params.triCellIndices;
    this.allowPinchedRoadSlivers = Boolean(params.allowPinchedRoadSlivers);
    this.terrainOmitMask = params.terrainOmitMask && params.terrainOmitMask.length > 0 ? params.terrainOmitMask : null;
  }

  /**
   * Returns true if the rendered terrain triangle at local tile coordinates (lx, lz)
   * was omitted (e.g. cut out for a tunnel portal mouth).
   */
  isTerrainTriangleOmittedAtLocal(lx: number, lz: number): boolean {
    const mask = this.terrainOmitMask;
    if (!mask) return false;
    const segs = this.srcN - 1;
    if (segs <= 0) return false;
    const fx = (lx + this.halfTileM) / this.spacingM;
    const fz = (lz + this.halfTileM) / this.spacingM;
    let c = Math.floor(fx);
    let r = Math.floor(fz);
    if (c < 0) c = 0;
    else if (c >= segs) c = segs - 1;
    if (r < 0) r = 0;
    else if (r >= segs) r = segs - 1;
    let u = fx - c;
    let v = fz - r;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    if (v < 0) v = 0;
    else if (v > 1) v = 1;
    const triIdx = (r * segs + c) * 2 + (u + v <= 1 ? 0 : 1);
    const byteIdx = triIdx >> 3;
    if (byteIdx >= mask.length) return false;
    return (mask[byteIdx] & (1 << (triIdx & 7))) !== 0;
  }

  /**
   * Zero-allocation surface query at world coordinates (wx, wz).
   * Matches the exact two-triangle split `(L0, L1, R1)` and `(L0, R1, R0)` of `appendConformedRoadRibbon`
   * and `buildSidewalksGeometryData`, falling back to the exact graded terrain triangle with locked borders.
   */
  sampleWorldInPlace(
    wx: number,
    wz: number,
    refY: number | undefined,
    out: RoadSurfaceSample
  ): boolean {
    const lx = wx - this.centerX;
    const lz = wz - this.centerZ;
    const half = this.halfTileM;
    const hasRefY = refY !== undefined && Number.isFinite(refY);

    let bestY = -Infinity;
    let bestNx = 0;
    let bestNy = 1;
    let bestNz = 0;
    let bestKind = -1;
    let bestClass = 99;
    let bestIsTunnel = false;
    let bestIsElevated = false;

    // Fallback candidate if ALL road surfaces at (lx, lz) lie strictly above refY + stepUp
    // (e.g., driving on ground directly underneath a viaduct where there is no underpass ribbon)
    let bestGroundY = -Infinity;
    let bestGroundNx = 0;
    let bestGroundNy = 1;
    let bestGroundNz = 0;
    let bestGroundKind = -1;
    let bestGroundClass = 99;

    if (this.quadCount > 0) {
      const invCell = 1 / this.cellSizeM;
      const gd = this.gridDim;
      let cx = Math.floor((lx + half) * invCell);
      let cz = Math.floor((lz + half) * invCell);
      if (cx < 0) cx = 0;
      else if (cx >= gd) cx = gd - 1;
      if (cz < 0) cz = 0;
      else if (cz >= gd) cz = gd - 1;

      const cellIdx = cz * gd + cx;
      const start = this.cellStarts[cellIdx];
      const end = this.cellStarts[cellIdx + 1];
      const q = this.quads;
      const m = this.meta;

      for (let idx = start; idx < end; idx++) {
        const qi = this.cellIndices[idx];
        const off = qi * 12;

        const l0x = q[off];
        const l0z = q[off + 2];
        const r0x = q[off + 3];
        const r0z = q[off + 5];
        const l1x = q[off + 6];
        const l1z = q[off + 8];
        const r1x = q[off + 9];
        const r1z = q[off + 11];

        // Fast AABB reject
        const minX = l0x < r0x ? (l0x < l1x ? (l0x < r1x ? l0x : r1x) : l1x < r1x ? l1x : r1x) : r0x < l1x ? (r0x < r1x ? r0x : r1x) : l1x < r1x ? l1x : r1x;
        if (lx < minX - 0.02) continue;
        const maxX = l0x > r0x ? (l0x > l1x ? (l0x > r1x ? l0x : r1x) : l1x > r1x ? l1x : r1x) : r0x > l1x ? (r0x > r1x ? r0x : r1x) : l1x > r1x ? l1x : r1x;
        if (lx > maxX + 0.02) continue;
        const minZ = l0z < r0z ? (l0z < l1z ? (l0z < r1z ? l0z : r1z) : l1z < r1z ? l1z : r1z) : r0z < l1z ? (r0z < r1z ? r0z : r1z) : l1z < r1z ? l1z : r1z;
        if (lz < minZ - 0.02) continue;
        const maxZ = l0z > r0z ? (l0z > l1z ? (l0z > r1z ? l0z : r1z) : l1z > r1z ? l1z : r1z) : r0z > l1z ? (r0z > r1z ? r0z : r1z) : l1z > r1z ? l1z : r1z;
        if (lz > maxZ + 0.02) continue;

        let hitY = 0;
        let ax = 0;
        let ay = 0;
        let az = 0;
        let bx = 0;
        let by = 0;
        let bz = 0;
        let cxp = 0;
        let cyp = 0;
        let czp = 0;
        let hit = false;

        // Triangle 1: (L0, L1, R1)
        const v0x = r1x - l0x;
        const v0z = r1z - l0z;
        const v1x = l1x - l0x;
        const v1z = l1z - l0z;
        const v2x = lx - l0x;
        const v2z = lz - l0z;

        const denom1 = v0x * v1z - v1x * v0z;
        if (denom1 > 1e-6 || denom1 < -1e-6) {
          const invD = 1 / denom1;
          const u = (v2x * v1z - v1x * v2z) * invD;
          const v = (v0x * v2z - v2x * v0z) * invD;
          if (u >= BARY_EPS && v >= BARY_EPS && u + v <= 1 - BARY_EPS) {
            const l0y = q[off + 1];
            const l1y = q[off + 7];
            const r1y = q[off + 10];
            hitY = l0y + u * (r1y - l0y) + v * (l1y - l0y);
            ax = l0x; ay = l0y; az = l0z;
            bx = l1x; by = l1y; bz = l1z;
            cxp = r1x; cyp = r1y; czp = r1z;
            hit = true;
          }
        }

        if (!hit) {
          // Triangle 2: (L0, R1, R0)
          const w0x = r0x - l0x;
          const w0z = r0z - l0z;
          const w1x = r1x - l0x;
          const w1z = r1z - l0z;
          const denom2 = w0x * w1z - w1x * w0z;
          if (denom2 > 1e-6 || denom2 < -1e-6) {
            const invD = 1 / denom2;
            const u = (v2x * w1z - w1x * v2z) * invD;
            const v = (w0x * v2z - v2x * w0z) * invD;
            if (u >= BARY_EPS && v >= BARY_EPS && u + v <= 1 - BARY_EPS) {
              const l0y = q[off + 1];
              const r0y = q[off + 4];
              const r1y = q[off + 10];
              hitY = l0y + u * (r0y - l0y) + v * (r1y - l0y);
              ax = l0x; ay = l0y; az = l0z;
              bx = r1x; by = r1y; bz = r1z;
              cxp = r0x; cyp = r0y; czp = r0z;
              hit = true;
            }
          }
        }

        if (!hit) continue;

        const mb = m[qi];
        const kind = mb & 3;
        const roadClass = (mb >> 2) & 7;
        const isTunnelQuad = (mb & SURFACE_META_TUNNEL_BIT) !== 0;

        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cxp - ax;
        const e2y = cyp - ay;
        const e2z = czp - az;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
        if (ny < MIN_DRIVABLE_NORMAL_Y) {
          if (!this.allowPinchedRoadSlivers || ny < 0.05) continue;
          // Pinched inner-miter sliver on a road/bridge/sidewalk quad: borrow sibling triangle's normal
          // (or lift ny to MIN_DRIVABLE_NORMAL_Y) so vehicles never fall through to terrain below.
          const isTri1 = bx === q[off + 6] && bz === q[off + 8];
          const sAx = q[off], sAy = q[off + 1], sAz = q[off + 2];
          const sBx = isTri1 ? q[off + 9] : q[off + 6];
          const sBy = isTri1 ? q[off + 10] : q[off + 7];
          const sBz = isTri1 ? q[off + 11] : q[off + 8];
          const sCx = isTri1 ? q[off + 3] : q[off + 9];
          const sCy = isTri1 ? q[off + 4] : q[off + 10];
          const sCz = isTri1 ? q[off + 5] : q[off + 11];
          const se1x = sBx - sAx, se1y = sBy - sAy, se1z = sBz - sAz;
          const se2x = sCx - sAx, se2y = sCy - sAy, se2z = sCz - sAz;
          let snx = se1y * se2z - se1z * se2y;
          let sny = se1z * se2x - se1x * se2z;
          let snz = se1x * se2y - se1y * se2x;
          if (sny < 0) {
            snx = -snx; sny = -sny; snz = -snz;
          }
          const snLen = Math.hypot(snx, sny, snz) || 1;
          snx /= snLen; sny /= snLen; snz /= snLen;
          if (sny >= MIN_DRIVABLE_NORMAL_Y) {
            nx = snx; ny = sny; nz = snz;
          } else {
            ny = MIN_DRIVABLE_NORMAL_Y;
            const invN = 1 / (Math.hypot(nx, ny, nz) || 1);
            nx *= invN; ny *= invN; nz *= invN;
          }
        }

        if (hasRefY) {
          // Only accept surfaces reachable from refY (rejects overhead viaducts when driving below),
          // and pick the surface closest to refY so overlapping ramps/sidewalks never snap upward.
          if (hitY <= refY + MULTI_LEVEL_STEP_UP_M) {
            let take = false;
            if (bestKind === -1) {
              take = true;
            } else {
              const dy = hitY - bestY;
              const absDy = dy >= 0 ? dy : -dy;
              if (absDy <= 0.04) {
                // Flush welded intersection or coplanar overlap: prefer road/bridge over sidewalk over draped terrain overlay,
                // then higher-priority roadClass, then slightly higher surface to avoid flicker.
                const curPrio = surfaceKindPriority(kind);
                const bestPrio = surfaceKindPriority(bestKind);
                take =
                  curPrio < bestPrio ||
                  (curPrio === bestPrio &&
                    (roadClass < bestClass || (roadClass === bestClass && dy > 0.006)));
              } else if (
                dy > 0 &&
                absDy <= MULTI_LEVEL_STEP_UP_M &&
                bestKind === SURFACE_KIND_TERRAIN &&
                !bestIsTunnel &&
                (kind === SURFACE_KIND_ASPHALT || kind === SURFACE_KIND_SIDEWALK) &&
                !isTunnelQuad
              ) {
                // Non-elevated road/sidewalk above underlying terrain/plaza overlay always wins over hidden ground
                take = true;
              } else if (
                dy < 0 &&
                absDy <= MULTI_LEVEL_STEP_UP_M &&
                kind === SURFACE_KIND_TERRAIN &&
                !isTunnelQuad &&
                (bestKind === SURFACE_KIND_ASPHALT || bestKind === SURFACE_KIND_SIDEWALK) &&
                !bestIsElevated &&
                !bestIsTunnel
              ) {
                take = false;
              } else {
                const curDist = hitY >= refY ? hitY - refY : refY - hitY;
                const bestDist = bestY >= refY ? bestY - refY : refY - bestY;
                // Slightly penalize jumping upward over a small margin when already near a surface
                const curScore = hitY > refY + 0.35 ? curDist + 0.25 : curDist;
                const bestScore = bestY > refY + 0.35 ? bestDist + 0.25 : bestDist;
                take = curScore < bestScore;
              }
            }
            if (take) {
              bestY = hitY;
              bestNx = nx;
              bestNy = ny;
              bestNz = nz;
              bestKind = kind;
              bestClass = roadClass;
              bestIsTunnel = isTunnelQuad;
              bestIsElevated = false;
            }
          }
        } else {
          // Without refY: underground tunnel floors must not hijack surface/terrain spawns
          if (isTunnelQuad) continue;
          // Without refY: prefer highest non-bridge road/sidewalk surface; keep bridge as fallback
          if (kind === SURFACE_KIND_BRIDGE) {
            const dy = hitY - bestY;
            if (bestKind === -1 || (bestKind === SURFACE_KIND_BRIDGE && dy > 0.006)) {
              bestY = hitY;
              bestNx = nx;
              bestNy = ny;
              bestNz = nz;
              bestKind = kind;
              bestClass = roadClass;
            }
          } else {
            const dy = hitY - bestGroundY;
            const take =
              bestGroundKind === -1 ||
              dy > 0.006 ||
              (dy >= -0.006 &&
                (surfaceKindPriority(kind) < surfaceKindPriority(bestGroundKind) ||
                  (surfaceKindPriority(kind) === surfaceKindPriority(bestGroundKind) &&
                    roadClass < bestGroundClass)));
            if (take) {
              bestGroundY = hitY;
              bestGroundNx = nx;
              bestGroundNy = ny;
              bestGroundNz = nz;
              bestGroundKind = kind;
              bestGroundClass = roadClass;
            }
          }
        }
      }
    }

    if (this.extraTriCount > 0) {
      const invCell = 1 / this.cellSizeM;
      const gd = this.gridDim;
      let cx = Math.floor((lx + half) * invCell);
      let cz = Math.floor((lz + half) * invCell);
      if (cx < 0) cx = 0;
      else if (cx >= gd) cx = gd - 1;
      if (cz < 0) cz = 0;
      else if (cz >= gd) cz = gd - 1;

      const cellIdx = cz * gd + cx;
      const start = this.triCellStarts[cellIdx];
      const end = this.triCellStarts[cellIdx + 1];
      const tris = this.extraTris;
      const tMeta = this.extraTriMeta;

      for (let idx = start; idx < end; idx++) {
        const ti = this.triCellIndices[idx];
        const off = ti * 9;
        const ax = tris[off];
        const az = tris[off + 2];
        const bx = tris[off + 3];
        const bz = tris[off + 5];
        const cxp = tris[off + 6];
        const czp = tris[off + 8];

        const minX = ax < bx ? (ax < cxp ? ax : cxp) : bx < cxp ? bx : cxp;
        if (lx < minX - 0.02) continue;
        const maxX = ax > bx ? (ax > cxp ? ax : cxp) : bx > cxp ? bx : cxp;
        if (lx > maxX + 0.02) continue;
        const minZ = az < bz ? (az < czp ? az : czp) : bz < czp ? bz : czp;
        if (lz < minZ - 0.02) continue;
        const maxZ = az > bz ? (az > czp ? az : czp) : bz > czp ? bz : czp;
        if (lz > maxZ + 0.02) continue;

        const v0x = cxp - ax;
        const v0z = czp - az;
        const v1x = bx - ax;
        const v1z = bz - az;
        const v2x = lx - ax;
        const v2z = lz - az;
        const denom = v0x * v1z - v1x * v0z;
        if (denom <= 1e-6 && denom >= -1e-6) continue;
        const invD = 1 / denom;
        const u = (v2x * v1z - v1x * v2z) * invD;
        const v = (v0x * v2z - v2x * v0z) * invD;
        if (u < BARY_EPS || v < BARY_EPS || u + v > 1 - BARY_EPS) continue;

        const ay = tris[off + 1];
        const by = tris[off + 4];
        const cyp = tris[off + 7];
        const hitY = ay + u * (cyp - ay) + v * (by - ay);

        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cxp - ax;
        const e2y = cyp - ay;
        const e2z = czp - az;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
        if (ny < MIN_DRIVABLE_NORMAL_Y) {
          if (!this.allowPinchedRoadSlivers || ny < 0.05) continue;
          ny = MIN_DRIVABLE_NORMAL_Y;
          const invN = 1 / (Math.hypot(nx, ny, nz) || 1);
          nx *= invN; ny *= invN; nz *= invN;
        }

        const mb = tMeta[ti];
        const kind = mb & 3;
        const roadClass = (mb >> 2) & 7;
        const isElevatedTri = (mb & SURFACE_META_ELEVATED_BIT) !== 0;
        if (!hasRefY && isElevatedTri) continue;

        if (hasRefY) {
          if (hitY <= refY + MULTI_LEVEL_STEP_UP_M) {
            let take = false;
            if (bestKind === -1) {
              take = true;
            } else {
              const dy = hitY - bestY;
              const absDy = dy >= 0 ? dy : -dy;
              if (absDy <= 0.04) {
                const curPrio = surfaceKindPriority(kind);
                const bestPrio = surfaceKindPriority(bestKind);
                take =
                  curPrio < bestPrio ||
                  (curPrio === bestPrio &&
                    (roadClass < bestClass || (roadClass === bestClass && dy > 0.002)));
              } else if (
                dy > 0 &&
                absDy <= MULTI_LEVEL_STEP_UP_M &&
                bestKind === SURFACE_KIND_TERRAIN &&
                !bestIsTunnel &&
                (kind === SURFACE_KIND_ASPHALT || kind === SURFACE_KIND_SIDEWALK) &&
                !isElevatedTri
              ) {
                // Non-elevated road/sidewalk above underlying terrain/plaza overlay always wins over hidden ground
                take = true;
              } else if (
                dy < 0 &&
                absDy <= MULTI_LEVEL_STEP_UP_M &&
                kind === SURFACE_KIND_TERRAIN &&
                (bestKind === SURFACE_KIND_ASPHALT || bestKind === SURFACE_KIND_SIDEWALK) &&
                !bestIsElevated &&
                !bestIsTunnel
              ) {
                take = false;
              } else {
                const curDist = hitY >= refY ? hitY - refY : refY - hitY;
                const bestDist = bestY >= refY ? bestY - refY : refY - bestY;
                const curScore = hitY > refY + 0.35 ? curDist + 0.25 : curDist;
                const bestScore = bestY > refY + 0.35 ? bestDist + 0.25 : bestDist;
                take = curScore < bestScore;
              }
            }
            if (take) {
              bestY = hitY;
              bestNx = nx;
              bestNy = ny;
              bestNz = nz;
              bestKind = kind;
              bestClass = roadClass;
              bestIsTunnel = false;
              bestIsElevated = isElevatedTri;
            }
          }
        } else {
          const dy = hitY - bestGroundY;
          const take =
            bestGroundKind === -1 ||
            dy > 0.002 ||
            (dy >= -0.002 &&
              (surfaceKindPriority(kind) < surfaceKindPriority(bestGroundKind) ||
                (surfaceKindPriority(kind) === surfaceKindPriority(bestGroundKind) &&
                  roadClass < bestGroundClass)));
          if (take) {
            bestGroundY = hitY;
            bestGroundNx = nx;
            bestGroundNy = ny;
            bestGroundNz = nz;
            bestGroundKind = kind;
            bestGroundClass = roadClass;
          }
        }
      }
    }

    if (!hasRefY && bestGroundKind !== -1) {
      out.y = bestGroundY;
      out.nx = bestGroundNx;
      out.ny = bestGroundNy;
      out.nz = bestGroundNz;
      out.kind = bestGroundKind;
      out.roadClass = bestGroundClass;
      out.isBridge = false;
      return true;
    }

    if (bestKind !== -1) {
      // If driving beneath a bridge with no ground road ribbon directly under us, check graded terrain
      sampleTerrainTriangleInPlace(
        this.rawHeightsY,
        this.gradedHeightsY,
        this.srcN,
        this.tileSizeM,
        this.spacingM,
        lx,
        lz,
        _triScratch
      );
      const terrainOmitted = this.isTerrainTriangleOmittedAtLocal(lx, lz);
      if (
        !terrainOmitted &&
        ((bestKind === SURFACE_KIND_BRIDGE && _triScratch.y > bestY + 0.05) ||
          (bestIsTunnel &&
            hasRefY &&
            _triScratch.y > bestY + 0.5 &&
            Math.abs(_triScratch.y - refY) + 0.15 < Math.abs(bestY - refY)))
      ) {
        out.y = _triScratch.y;
        out.nx = _triScratch.nx;
        out.ny = _triScratch.ny;
        out.nz = _triScratch.nz;
        out.kind = SURFACE_KIND_TERRAIN;
        out.roadClass = 99;
        out.isBridge = false;
        return true;
      }
      out.y = bestY;
      out.nx = bestNx;
      out.ny = bestNy;
      out.nz = bestNz;
      out.kind = bestKind;
      out.roadClass = bestClass;
      out.isBridge = bestKind === SURFACE_KIND_BRIDGE;
      return true;
    }

    // Fallback: exact graded terrain triangle with locked borders
    sampleTerrainTriangleInPlace(
      this.rawHeightsY,
      this.gradedHeightsY,
      this.srcN,
      this.tileSizeM,
      this.spacingM,
      lx,
      lz,
      _triScratch
    );
    out.y = _triScratch.y;
    out.nx = _triScratch.nx;
    out.ny = _triScratch.ny;
    out.nz = _triScratch.nz;
    out.kind = SURFACE_KIND_TERRAIN;
    out.roadClass = 99;
    out.isBridge = false;
    return true;
  }
}

export interface ExtraCollisionTriChunk {
  tris: Float32Array;
  meta: Uint8Array;
  count: number;
}

export interface TerrainMatchFilter {
  rawHeightsY: Float32Array;
  gradedHeightsY: Float32Array;
  srcN: number;
  tileSizeM: number;
  spacingM: number;
  /** Maximum |y - terrainY| (m) treated as already represented by the underlying terrain mesh. */
  toleranceM: number;
}

/**
 * Extracts a compact bit-packed mask (1 bit per surface triangle) identifying which
 * `(a,d,b)` / `(b,d,e)` terrain grid triangles were omitted from the rendered terrain mesh
 * (for example, cutouts opened at tunnel portals). Returns `null` when all triangles are present.
 */
export function extractTerrainOmitMaskFromMesh(
  terrain: { indices?: Uint16Array | Uint32Array } | null | undefined,
  srcN: number
): Uint8Array | null {
  const segs = srcN - 1;
  if (!terrain || !terrain.indices || segs <= 0) return null;
  const idx = terrain.indices;
  const surfaceTriCount = segs * segs * 2;
  const skirtTriIndices = 4 * segs * 6;
  const expectedFullIndices = surfaceTriCount * 3 + skirtTriIndices;
  // Fast path: untouched full grid has zero omitted triangles (0 bytes allocated).
  if (idx.length >= expectedFullIndices) return null;

  const mask = new Uint8Array((surfaceTriCount + 7) >> 3);
  mask.fill(0xff);
  const lastTri = surfaceTriCount - 1;
  const extraBits = (mask.length << 3) - surfaceTriCount;
  if (extraBits > 0) {
    mask[mask.length - 1] &= 0xff >> extraBits;
  }

  const surfEnd = Math.max(0, idx.length - skirtTriIndices);
  for (let i = 0; i + 2 < surfEnd; i += 3) {
    const i0 = idx[i];
    const i1 = idx[i + 1];
    const i2 = idx[i + 2];
    const r = Math.floor(i1 / srcN) - 1;
    if (r < 0 || r >= segs) continue;
    let c = -1;
    let sub = -1;
    if (i2 === i0 + 1 && i1 === i0 + srcN) {
      // Triangle (a, d, b)
      c = i0 - r * srcN;
      sub = 0;
    } else if (i1 === i0 + srcN - 1 && i2 === i1 + 1) {
      // Triangle (b, d, e)
      c = i0 - 1 - r * srcN;
      sub = 1;
    }
    if (c < 0 || c >= segs || sub < 0) continue;
    const triIdx = (r * segs + c) * 2 + sub;
    if (triIdx >= 0 && triIdx <= lastTri) {
      mask[triIdx >> 3] &= ~(1 << (triIdx & 7));
    }
  }

  for (let b = 0; b < mask.length; b++) {
    if (mask[b] !== 0) return mask;
  }
  return null;
}

/**
 * Extracts every walkable/drivable top-facing triangle directly from a rendered non-indexed mesh
 * (e.g. merged sidewalks, Clipper2-clipped corners, corner fans, unified `andenesPlanta` polygons,
 * custom landmark sidewalks like Calle 130 Sur, bridge sidewalks, footpaths, plazas, and green medians).
 * Filters out vertical curb faces, retaining skirts, bridge soffits, and degenerate slivers so
 * collision matches the rendered surface 1:1 with zero ghost overlap.
 */
export function extractWalkableTopTrianglesFromLayer(
  geom: { positions: Float32Array; normals?: Float32Array } | null | undefined,
  opts: {
    kind: number;
    roadClass: number;
    elevated?: boolean;
    minNormalY?: number;
    minArea2?: number;
    skipMatchingTerrain?: TerrainMatchFilter | null;
  }
): ExtraCollisionTriChunk {
  if (!geom || !geom.positions || geom.positions.length < 9) {
    return { tris: new Float32Array(0), meta: new Uint8Array(0), count: 0 };
  }
  const pos = geom.positions;
  const nrm = geom.normals;
  const hasNrm = Boolean(nrm && nrm.length >= pos.length);
  const srcTriCount = Math.floor(pos.length / 9);
  const minNormalY = opts.minNormalY ?? 0.5;
  const minArea2 = opts.minArea2 ?? 1e-4;
  const tFilter = opts.skipMatchingTerrain ?? null;
  const metaByte =
    (opts.kind & 3) |
    ((Math.max(0, Math.min(7, opts.roadClass)) & 7) << 2) |
    (opts.elevated ? SURFACE_META_ELEVATED_BIT : 0);

  const outTris = new Float32Array(srcTriCount * 9);
  const outMeta = new Uint8Array(srcTriCount);
  let outCount = 0;

  for (let i = 0; i < srcTriCount; i++) {
    const o = i * 9;
    // Reject vertical curb/skirt/parapet faces and downward bridge soffits using stored vertex normals.
    if (hasNrm) {
      const avgNy = (nrm![o + 1] + nrm![o + 4] + nrm![o + 7]) / 3;
      if (avgNy < 0.35) continue;
    }

    const ax = pos[o];
    const ay = pos[o + 1];
    const az = pos[o + 2];
    const bx = pos[o + 3];
    const by = pos[o + 4];
    const bz = pos[o + 5];
    const cx = pos[o + 6];
    const cy = pos[o + 7];
    const cz = pos[o + 8];
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < minArea2) continue;
    const absNy = Math.abs(ny) / len;
    if (absNy < minNormalY) continue;

    // Optional deduplication for draped ground layers (e.g. broad forest triangles sitting flat at terrainY + 2 cm):
    // keep any triangle whose vertices, edge midpoints, or centroid diverge from the terrain mesh beyond toleranceM.
    if (tFilter) {
      const { rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, toleranceM } = tFilter;
      const dA = Math.abs(ay - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, ax, az, false));
      if (dA <= toleranceM) {
        const dB = Math.abs(by - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, bx, bz, false));
        if (dB <= toleranceM) {
          const dC = Math.abs(cy - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, cx, cz, false));
          if (dC <= toleranceM) {
            const dAB = Math.abs((ay + by) * 0.5 - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, (ax + bx) * 0.5, (az + bz) * 0.5, false));
            const dBC = Math.abs((by + cy) * 0.5 - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, (bx + cx) * 0.5, (bz + cz) * 0.5, false));
            const dCA = Math.abs((cy + ay) * 0.5 - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, (cx + ax) * 0.5, (cz + az) * 0.5, false));
            const dM = Math.abs((ay + by + cy) / 3 - sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, (ax + bx + cx) / 3, (az + bz + cz) / 3, false));
            if (dAB <= toleranceM && dBC <= toleranceM && dCA <= toleranceM && dM <= toleranceM) {
              continue;
            }
          }
        }
      }
    }

    // Ensure geometric upward winding (ny > 0) for consistent normal orientation.
    const dst = outCount * 9;
    outTris[dst] = ax; outTris[dst + 1] = ay; outTris[dst + 2] = az;
    if (ny >= 0) {
      outTris[dst + 3] = bx; outTris[dst + 4] = by; outTris[dst + 5] = bz;
      outTris[dst + 6] = cx; outTris[dst + 7] = cy; outTris[dst + 8] = cz;
    } else {
      outTris[dst + 3] = cx; outTris[dst + 4] = cy; outTris[dst + 5] = cz;
      outTris[dst + 6] = bx; outTris[dst + 7] = by; outTris[dst + 8] = bz;
    }
    outMeta[outCount] = metaByte;
    outCount++;
  }

  return {
    tris: outCount === srcTriCount ? outTris : outTris.slice(0, outCount * 9),
    meta: outCount === srcTriCount ? outMeta : outMeta.slice(0, outCount),
    count: outCount,
  };
}

/**
 * Merges multiple collision triangle chunks (junction hubs, ground sidewalks, bridge sidewalks,
 * footpaths) into one contiguous typed-array pair with a single allocation.
 */
export function mergeExtraCollisionTriangles(
  ...parts: Array<ExtraCollisionTriChunk | null | undefined>
): ExtraCollisionTriChunk {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p && p.count > 0) total += p.count;
  }
  if (total === 0) {
    return { tris: new Float32Array(0), meta: new Uint8Array(0), count: 0 };
  }
  const tris = new Float32Array(total * 9);
  const meta = new Uint8Array(total);
  let cursor = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.count <= 0) continue;
    const fLen = p.count * 9;
    tris.set(p.tris.length === fLen ? p.tris : p.tris.subarray(0, fLen), cursor * 9);
    meta.set(p.meta.length === p.count ? p.meta : p.meta.subarray(0, p.count), cursor);
    cursor += p.count;
  }
  return { tris, meta, count: total };
}

/**
 * Builds the exact CSR road/bridge/sidewalk surface index for a Valle de Aburrá tile
 * using the post-welded, post-lifted conformed road profiles and sidewalk skip masks
 * (or exact rendered sidewalk mesh triangles when `skipSyntheticSidewalks` is true).
 */
export function buildTileRoadSurfaceIndex(
  tile: TileData,
  rawGrid: DecodedHeightGrid,
  gradedHeightsY: Float32Array,
  tileSizeM: number,
  spacingM: number,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  sidewalkSkipMasks?: ReadonlyArray<SidewalkEmitMask | null>,
  cellSizeM = DEFAULT_SURFACE_GRID_CELL_M,
  extraTris?: Float32Array,
  extraTriMeta?: Uint8Array,
  extraTriCount = 0,
  extraTunnelQuads?: Float32Array,
  allowPinchedRoadSlivers = false,
  skipSyntheticSidewalks = false,
  terrainOmitMask: Uint8Array | null = null
): TileRoadSurfaceIndex {
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSizeM));
  const cellCount = gridDim * gridDim;
  const invCell = 1 / cellSizeM;

  const tunnelQuadCount = extraTunnelQuads ? Math.floor(extraTunnelQuads.length / 12) : 0;

  // Count quads first for exact single typed-array allocation
  let totalQuads = tunnelQuadCount;
  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const segs = Math.max(0, prof.count - 1);
    if (segs === 0) continue;
    totalQuads += segs; // deck (asphalt or bridge)
    const r = prof.road;
    if (!skipSyntheticSidewalks && !prof.isBridge && !r.tunnel && r.roadClass >= 1 && r.roadClass <= 3) {
      const mask = sidewalkSkipMasks?.[i];
      if (!mask) {
        totalQuads += segs * 2;
      } else {
        for (let k = 0; k < segs; k++) {
          if (!mask.leftSkip[k]) totalQuads++;
          if (!mask.rightSkip[k]) totalQuads++;
        }
      }
    }
  }

  const quads = new Float32Array(totalQuads * 12);
  const meta = new Uint8Array(totalQuads);
  const cellCounts = new Int32Array(cellCount);

  let qi = 0;
  const recordQuad = (
    l0x: number, l0y: number, l0z: number,
    r0x: number, r0y: number, r0z: number,
    l1x: number, l1y: number, l1z: number,
    r1x: number, r1y: number, r1z: number,
    kind: number,
    roadClass: number,
    flags = 0
  ): void => {
    const off = qi * 12;
    quads[off] = l0x; quads[off + 1] = l0y; quads[off + 2] = l0z;
    quads[off + 3] = r0x; quads[off + 4] = r0y; quads[off + 5] = r0z;
    quads[off + 6] = l1x; quads[off + 7] = l1y; quads[off + 8] = l1z;
    quads[off + 9] = r1x; quads[off + 10] = r1y; quads[off + 11] = r1z;
    meta[qi] = (kind & 3) | ((Math.max(0, Math.min(7, roadClass)) & 7) << 2) | (flags & SURFACE_META_TUNNEL_BIT);
    qi++;
  };

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const r = prof.road;
    const segs = prof.count - 1;
    if (segs <= 0) continue;
    const deckKind = prof.isBridge ? SURFACE_KIND_BRIDGE : SURFACE_KIND_ASPHALT;
    const hasSidewalks =
      !skipSyntheticSidewalks && !prof.isBridge && !r.tunnel && r.roadClass >= 1 && r.roadClass <= 3;
    const mask = hasSidewalks ? sidewalkSkipMasks?.[i] : null;
    const { xs, zs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, leftYs, rightYs } = prof;

    for (let k = 0; k < segs; k++) {
      const lx0 = xs[k] + lOffX[k];
      const lz0 = zs[k] + lOffZ[k];
      const rx0 = xs[k] + rOffX[k];
      const rz0 = zs[k] + rOffZ[k];
      const ly0 = leftYs[k];
      const ry0 = rightYs[k];

      const lx1 = xs[k + 1] + lOffX[k + 1];
      const lz1 = zs[k + 1] + lOffZ[k + 1];
      const rx1 = xs[k + 1] + rOffX[k + 1];
      const rz1 = zs[k + 1] + rOffZ[k + 1];
      const ly1 = leftYs[k + 1];
      const ry1 = rightYs[k + 1];

      recordQuad(lx0, ly0, lz0, rx0, ry0, rz0, lx1, ly1, lz1, rx1, ry1, rz1, deckKind, r.roadClass);

      if (hasSidewalks) {
        if (!mask || !mask.leftSkip[k]) {
          // Matches buildSidewalksGeometryData left sidewalk: diagonal (I0, O1) = (L0, R1)
          const ox0 = lx0 + perpX[k] * SIDEWALK_WIDTH_M;
          const oz0 = lz0 + perpZ[k] * SIDEWALK_WIDTH_M;
          const ox1 = lx1 + perpX[k + 1] * SIDEWALK_WIDTH_M;
          const oz1 = lz1 + perpZ[k + 1] * SIDEWALK_WIDTH_M;
          recordQuad(
            lx0, ly0 + SIDEWALK_CURB_HEIGHT_M, lz0,
            ox0, ly0 + SIDEWALK_CURB_HEIGHT_M, oz0,
            lx1, ly1 + SIDEWALK_CURB_HEIGHT_M, lz1,
            ox1, ly1 + SIDEWALK_CURB_HEIGHT_M, oz1,
            SURFACE_KIND_SIDEWALK,
            r.roadClass
          );
        }
        if (!mask || !mask.rightSkip[k]) {
          // Matches buildSidewalksGeometryData right sidewalk: diagonal (O0, I1) = (L0, R1)
          const ox0 = rx0 - perpX[k] * SIDEWALK_WIDTH_M;
          const oz0 = rz0 - perpZ[k] * SIDEWALK_WIDTH_M;
          const ox1 = rx1 - perpX[k + 1] * SIDEWALK_WIDTH_M;
          const oz1 = rz1 - perpZ[k + 1] * SIDEWALK_WIDTH_M;
          recordQuad(
            ox0, ry0 + SIDEWALK_CURB_HEIGHT_M, oz0,
            rx0, ry0 + SIDEWALK_CURB_HEIGHT_M, rz0,
            ox1, ry1 + SIDEWALK_CURB_HEIGHT_M, oz1,
            rx1, ry1 + SIDEWALK_CURB_HEIGHT_M, rz1,
            SURFACE_KIND_SIDEWALK,
            r.roadClass
          );
        }
      }
    }
  }

  // Record optional closed-tunnel floor quads (experimental mode only; no automatic sidewalks)
  if (extraTunnelQuads && tunnelQuadCount > 0) {
    for (let tq = 0; tq < tunnelQuadCount; tq++) {
      const b = tq * 12;
      recordQuad(
        extraTunnelQuads[b], extraTunnelQuads[b + 1], extraTunnelQuads[b + 2],
        extraTunnelQuads[b + 3], extraTunnelQuads[b + 4], extraTunnelQuads[b + 5],
        extraTunnelQuads[b + 6], extraTunnelQuads[b + 7], extraTunnelQuads[b + 8],
        extraTunnelQuads[b + 9], extraTunnelQuads[b + 10], extraTunnelQuads[b + 11],
        SURFACE_KIND_ASPHALT,
        1,
        SURFACE_META_TUNNEL_BIT
      );
    }
  }

  // Pass 1: count quad references per CSR cell
  for (let qIdx = 0; qIdx < totalQuads; qIdx++) {
    const off = qIdx * 12;
    const l0x = quads[off]; const l0z = quads[off + 2];
    const r0x = quads[off + 3]; const r0z = quads[off + 5];
    const l1x = quads[off + 6]; const l1z = quads[off + 8];
    const r1x = quads[off + 9]; const r1z = quads[off + 11];
    const minX = Math.min(l0x, r0x, l1x, r1x) - 0.05;
    const maxX = Math.max(l0x, r0x, l1x, r1x) + 0.05;
    const minZ = Math.min(l0z, r0z, l1z, r1z) - 0.05;
    const maxZ = Math.max(l0z, r0z, l1z, r1z) + 0.05;

    const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
    const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
    const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
    const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));

    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridDim;
      for (let c = c0; c <= c1; c++) {
        cellCounts[rowOff + c]++;
      }
    }
  }

  const cellStarts = new Int32Array(cellCount + 1);
  let cursor = 0;
  for (let i = 0; i < cellCount; i++) {
    cellStarts[i] = cursor;
    cursor += cellCounts[i];
  }
  cellStarts[cellCount] = cursor;

  const cellIndices = new Int32Array(cursor);
  const writePos = new Int32Array(cellStarts.subarray(0, cellCount));

  // Pass 2: fill CSR cell index list
  for (let qIdx = 0; qIdx < totalQuads; qIdx++) {
    const off = qIdx * 12;
    const l0x = quads[off]; const l0z = quads[off + 2];
    const r0x = quads[off + 3]; const r0z = quads[off + 5];
    const l1x = quads[off + 6]; const l1z = quads[off + 8];
    const r1x = quads[off + 9]; const r1z = quads[off + 11];
    const minX = Math.min(l0x, r0x, l1x, r1x) - 0.05;
    const maxX = Math.max(l0x, r0x, l1x, r1x) + 0.05;
    const minZ = Math.min(l0z, r0z, l1z, r1z) - 0.05;
    const maxZ = Math.max(l0z, r0z, l1z, r1z) + 0.05;

    const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
    const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
    const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
    const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));

    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridDim;
      for (let c = c0; c <= c1; c++) {
        cellIndices[writePos[rowOff + c]++] = qIdx;
      }
    }
  }

  // Build optional CSR index for intersection hub / fillet / apron triangles
  const triBuf = extraTris && extraTriCount > 0 ? extraTris : new Float32Array(0);
  const triMetaBuf = extraTriMeta && extraTriCount > 0 ? extraTriMeta : new Uint8Array(0);
  const finalExtraTriCount = triMetaBuf.length >= extraTriCount ? extraTriCount : 0;
  let triCellStarts = new Int32Array(0);
  let triCellIndices = new Int32Array(0);

  if (finalExtraTriCount > 0) {
    const tCounts = new Int32Array(cellCount);
    for (let ti = 0; ti < finalExtraTriCount; ti++) {
      const off = ti * 9;
      const ax = triBuf[off]; const az = triBuf[off + 2];
      const bx = triBuf[off + 3]; const bz = triBuf[off + 5];
      const cx = triBuf[off + 6]; const cz = triBuf[off + 8];
      const minX = Math.min(ax, bx, cx) - 0.05;
      const maxX = Math.max(ax, bx, cx) + 0.05;
      const minZ = Math.min(az, bz, cz) - 0.05;
      const maxZ = Math.max(az, bz, cz) + 0.05;
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          tCounts[rowOff + c]++;
        }
      }
    }
    triCellStarts = new Int32Array(cellCount + 1);
    let tCursor = 0;
    for (let i = 0; i < cellCount; i++) {
      triCellStarts[i] = tCursor;
      tCursor += tCounts[i];
    }
    triCellStarts[cellCount] = tCursor;
    triCellIndices = new Int32Array(tCursor);
    const tWritePos = new Int32Array(triCellStarts.subarray(0, cellCount));
    for (let ti = 0; ti < finalExtraTriCount; ti++) {
      const off = ti * 9;
      const ax = triBuf[off]; const az = triBuf[off + 2];
      const bx = triBuf[off + 3]; const bz = triBuf[off + 5];
      const cx = triBuf[off + 6]; const cz = triBuf[off + 8];
      const minX = Math.min(ax, bx, cx) - 0.05;
      const maxX = Math.max(ax, bx, cx) + 0.05;
      const minZ = Math.min(az, bz, cz) - 0.05;
      const maxZ = Math.max(az, bz, cz) + 0.05;
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          triCellIndices[tWritePos[rowOff + c]++] = ti;
        }
      }
    }
  }

  return new TileRoadSurfaceIndex({
    key: `${tile.ix}_${tile.iz}`,
    ix: tile.ix,
    iz: tile.iz,
    centerX: tile.centerX,
    centerZ: tile.centerZ,
    tileSizeM,
    cellSizeM,
    gridDim,
    rawHeightsY: rawGrid.heightsY,
    gradedHeightsY,
    srcN: rawGrid.samplesPerSide,
    spacingM,
    quads,
    meta,
    quadCount: totalQuads,
    cellStarts,
    cellIndices,
    extraTris: triBuf,
    extraTriMeta: triMetaBuf,
    extraTriCount: finalExtraTriCount,
    triCellStarts,
    triCellIndices,
    allowPinchedRoadSlivers,
    terrainOmitMask,
  });
}

function numericTileKey(ix: number, iz: number): number {
  return (ix + 2048) * 8192 + (iz + 2048);
}

/**
 * Zero-GC manager tracking the currently mounted `near` tile surface indices (~9 tiles, ~1.5 MB).
 * Implements `DynamicSurfaceProvider` for O(1) runtime driving collision & slope queries in `geo.ts`.
 */
export class AburraRoadSurfaceManager implements DynamicSurfaceProvider {
  private readonly tilesByKey = new Map<string, TileRoadSurfaceIndex>();
  private readonly tilesByCoords = new Map<number, TileRoadSurfaceIndex>();
  private tileSizeM = 500;
  private halfTileM = 250;
  private originRefX = 0;
  private originRefZ = 0;
  private hasOriginRef = false;
  private readonly sampleScratch: RoadSurfaceSample = createRoadSurfaceSample();

  get size(): number {
    return this.tilesByKey.size;
  }

  insertTile(index: TileRoadSurfaceIndex): void {
    const existing = this.tilesByKey.get(index.key);
    if (existing) {
      this.tilesByCoords.delete(numericTileKey(existing.ix, existing.iz));
    }
    this.tileSizeM = index.tileSizeM;
    this.halfTileM = index.tileSizeM * 0.5;
    if (!this.hasOriginRef) {
      // Exact world corner (0,0) derived from any tile center so O(1) floor lookup needs zero strings
      this.originRefX = index.centerX - (index.ix + 0.5) * index.tileSizeM;
      this.originRefZ = index.centerZ - (index.iz + 0.5) * index.tileSizeM;
      this.hasOriginRef = true;
    }
    this.tilesByKey.set(index.key, index);
    this.tilesByCoords.set(numericTileKey(index.ix, index.iz), index);
  }

  removeTile(key: string): void {
    const existing = this.tilesByKey.get(key);
    if (!existing) return;
    this.tilesByKey.delete(key);
    this.tilesByCoords.delete(numericTileKey(existing.ix, existing.iz));
    if (this.tilesByKey.size === 0) {
      this.hasOriginRef = false;
    }
  }

  clear(): void {
    this.tilesByKey.clear();
    this.tilesByCoords.clear();
    this.hasOriginRef = false;
  }

  getTile(key: string): TileRoadSurfaceIndex | undefined {
    return this.tilesByKey.get(key);
  }

  private readonly neighborScratch: RoadSurfaceSample = createRoadSurfaceSample();

  sampleSurfaceInPlace(
    x: number,
    z: number,
    refY: number | undefined,
    out: DynamicSurfaceSample
  ): boolean {
    if (!this.hasOriginRef || this.tilesByCoords.size === 0) return false;
    const fx = (x - this.originRefX) / this.tileSizeM;
    const fz = (z - this.originRefZ) / this.tileSizeM;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tile = this.tilesByCoords.get(numericTileKey(ix, iz));
    if (!tile) return false;

    const ok = tile.sampleWorldInPlace(x, z, refY, this.sampleScratch);
    if (!ok) return false;

    // Near a tile seam, if the owning tile fell back to terrain (no road/sidewalk/bridge hit),
    // check adjacent mounted tiles whose road/junction/sidewalk triangles slightly cross the seam.
    if (this.sampleScratch.kind === SURFACE_KIND_TERRAIN && this.tilesByCoords.size > 1) {
      const localX = (fx - ix) * this.tileSizeM;
      const localZ = (fz - iz) * this.tileSizeM;
      const dx = localX < TILE_BORDER_SEAM_M ? -1 : localX > this.tileSizeM - TILE_BORDER_SEAM_M ? 1 : 0;
      const dz = localZ < TILE_BORDER_SEAM_M ? -1 : localZ > this.tileSizeM - TILE_BORDER_SEAM_M ? 1 : 0;
      if (dx !== 0 || dz !== 0) {
        const tryNeighbor = (nix: number, niz: number): boolean => {
          const nt = this.tilesByCoords.get(numericTileKey(nix, niz));
          if (!nt) return false;
          if (!nt.sampleWorldInPlace(x, z, refY, this.neighborScratch)) return false;
          if (this.neighborScratch.kind === SURFACE_KIND_TERRAIN) return false;
          this.sampleScratch.y = this.neighborScratch.y;
          this.sampleScratch.nx = this.neighborScratch.nx;
          this.sampleScratch.ny = this.neighborScratch.ny;
          this.sampleScratch.nz = this.neighborScratch.nz;
          this.sampleScratch.kind = this.neighborScratch.kind;
          this.sampleScratch.roadClass = this.neighborScratch.roadClass;
          this.sampleScratch.isBridge = this.neighborScratch.isBridge;
          return true;
        };
        if (dx !== 0 && tryNeighbor(ix + dx, iz)) {
          // matched horizontal seam neighbor
        } else if (dz !== 0 && tryNeighbor(ix, iz + dz)) {
          // matched vertical seam neighbor
        } else if (dx !== 0 && dz !== 0) {
          tryNeighbor(ix + dx, iz + dz);
        }
      }
    }

    out.y = this.sampleScratch.y;
    out.nx = this.sampleScratch.nx;
    out.ny = this.sampleScratch.ny;
    out.nz = this.sampleScratch.nz;
    out.kind = this.sampleScratch.kind;
    out.roadClass = this.sampleScratch.roadClass;
    out.isBridge = this.sampleScratch.isBridge;
    return true;
  }
}
