import type { RawNonIndexedGeometryData } from '../aburraGeometry';
import type { RetainingWallPolyline } from '../aburraGeometry';

/** Clearance enforced between terrain and any road, junction, or sidewalk surface above it. */
export const TERRAIN_SURFACE_CLEARANCE_M = 0.055;

/** Maximum height above terrain for a bridge deck to trigger terrain lowering (leaves high bridges untouched). */
export const TERRAIN_BRIDGE_GROUND_THRESHOLD_M = 3.0;

export type WallCoordList = ReadonlyArray<number> | Float32Array;

export interface LowerTerrainInput {
  rawHeightsY: Float32Array;
  gradedHeightsY: Float32Array;
  srcN: number;
  tileSizeM: number;
  spacingM: number;
  roads?: RawNonIndexedGeometryData | null;
  intersections?: RawNonIndexedGeometryData | null;
  sidewalks?: RawNonIndexedGeometryData | null;
  bridges?: RawNonIndexedGeometryData | null;
  wallPolylines?: ReadonlyArray<RetainingWallPolyline> | null;
  /** Additional wall lines (e.g. cut-over-lower-road closing edges and overpass abutments + wings) used strictly to block terrain relaxation without altering retaining wall meshes. */
  extraWallPolylines?: ReadonlyArray<{ xs: WallCoordList; zs: WallCoordList }> | null;
  /** Minimum upward normal component for a triangle to be treated as a top walkable/drivable surface. */
  minNy?: number;
  /** Clearance below surface triangle Y (defaults to 0.055 m so rounding keeps >= 5 cm). */
  clearanceM?: number;
  /** Max bridge deck height above terrain to lower under (defaults to 3.0 m). */
  bridgeGroundThresholdM?: number;
  /** Optional symmetric border surface max Y cap computed independently of interior relaxation. */
  neighborBorderMaxY?: Float32Array | null;
  /** When true, border vertices are only constrained by neighborBorderMaxY and never lowered unilaterally by tile-local triangles. */
  lockBorderVertices?: boolean;
  /** Optional predicate to skip lowering terrain beneath specific surface triangles (e.g. un-excavated depressed roads). */
  skipTriangle?: (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    isBridge: boolean
  ) => boolean;
}

export interface SimpleWallPolyline2D {
  xs: number[];
  zs: number[];
}

export interface JunctionCutWallSource {
  polyX: ReadonlyArray<number>;
  polyZ: ReadonlyArray<number>;
  polyEdgeIsLeg?: ReadonlyArray<boolean>;
  polyEdgeIsCutOverLowerRoad?: ReadonlyArray<boolean>;
  clippedHoles?: ReadonlyArray<{ x: ReadonlyArray<number>; z: ReadonlyArray<number> }>;
  cutOverLowerRoadHoleEdges?: ReadonlyArray<ReadonlyArray<boolean>>;
  extraClippedPolys?: ReadonlyArray<{
    polyX: ReadonlyArray<number>;
    polyZ: ReadonlyArray<number>;
    polyEdgeIsLeg?: ReadonlyArray<boolean>;
    polyEdgeIsCutOverLowerRoad?: ReadonlyArray<boolean>;
    holes?: ReadonlyArray<{ x: ReadonlyArray<number>; z: ReadonlyArray<number> }>;
    cutOverLowerRoadHoleEdges?: ReadonlyArray<ReadonlyArray<boolean>>;
  }>;
}

export interface AbutmentWallSource {
  x: number;
  z: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  halfSpanM: number;
  wingLenM: number;
}

/**
 * Extracts 2D polylines for junction cut-over-lower-road closing walls (outer + hole edges)
 * and overpass trench abutments (main wall + 30° wing walls) so `buildWallEdgeMasks` stops
 * downward terrain relaxation from dragging ground-side vertices into the trench.
 */
export function collectOverpassAndClosingWallPolylines(
  junctions: ReadonlyArray<JunctionCutWallSource> | null | undefined,
  abutmentSpecs: ReadonlyArray<AbutmentWallSource> | null | undefined
): SimpleWallPolyline2D[] {
  const out: SimpleWallPolyline2D[] = [];
  const pushRingEdges = (
    xs: ReadonlyArray<number>,
    zs: ReadonlyArray<number>,
    cutFlags: ReadonlyArray<boolean> | undefined,
    skipFlags?: ReadonlyArray<boolean>
  ) => {
    if (!cutFlags || xs.length < 2) return;
    const n = xs.length;
    for (let e = 0; e < n; e++) {
      if (!cutFlags[e] || (skipFlags && skipFlags[e])) continue;
      const e1 = (e + 1) % n;
      const ax = xs[e];
      const az = zs[e];
      const bx = xs[e1];
      const bz = zs[e1];
      if (Math.hypot(bx - ax, bz - az) < 0.05) continue;
      out.push({ xs: [ax, bx], zs: [az, bz] });
    }
  };

  if (junctions) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      pushRingEdges(j.polyX, j.polyZ, j.polyEdgeIsCutOverLowerRoad, j.polyEdgeIsLeg);
      if (j.clippedHoles && j.cutOverLowerRoadHoleEdges) {
        for (let hi = 0; hi < j.clippedHoles.length; hi++) {
          const h = j.clippedHoles[hi];
          pushRingEdges(h.x, h.z, j.cutOverLowerRoadHoleEdges[hi]);
        }
      }
      if (j.extraClippedPolys) {
        for (let ep = 0; ep < j.extraClippedPolys.length; ep++) {
          const p = j.extraClippedPolys[ep];
          pushRingEdges(p.polyX, p.polyZ, p.polyEdgeIsCutOverLowerRoad, p.polyEdgeIsLeg);
          if (p.holes && p.cutOverLowerRoadHoleEdges) {
            for (let hi = 0; hi < p.holes.length; hi++) {
              const h = p.holes[hi];
              pushRingEdges(h.x, h.z, p.cutOverLowerRoadHoleEdges[hi]);
            }
          }
        }
      }
    }
  }

  if (abutmentSpecs && abutmentSpecs.length > 0) {
    const wingAngleRad = (30 * Math.PI) / 180;
    const cosA = Math.cos(wingAngleRad);
    const sinA = Math.sin(wingAngleRad);
    for (let i = 0; i < abutmentSpecs.length; i++) {
      const sp = abutmentSpecs[i];
      if (sp.halfSpanM > 0.05) {
        out.push({
          xs: [sp.x - sp.tx * sp.halfSpanM, sp.x + sp.tx * sp.halfSpanM],
          zs: [sp.z - sp.tz * sp.halfSpanM, sp.z + sp.tz * sp.halfSpanM],
        });
      }
      if (sp.wingLenM > 0.25) {
        for (const side of [-1, 1] as const) {
          const wtx = side * sp.tx * cosA + sp.nx * sinA;
          const wtz = side * sp.tz * cosA + sp.nz * sinA;
          const anchorX = sp.x + side * sp.tx * sp.halfSpanM;
          const anchorZ = sp.z + side * sp.tz * sp.halfSpanM;
          out.push({
            xs: [anchorX, anchorX + wtx * sp.wingLenM],
            zs: [anchorZ, anchorZ + wtz * sp.wingLenM],
          });
        }
      }
    }
  }

  return out;
}

export interface DepressedTrenchProfileLike {
  xs: ReadonlyArray<number> | Float32Array;
  zs: ReadonlyArray<number> | Float32Array;
  ys: ReadonlyArray<number> | Float32Array;
  lOffX: ReadonlyArray<number> | Float32Array;
  lOffZ: ReadonlyArray<number> | Float32Array;
  rOffX: ReadonlyArray<number> | Float32Array;
  rOffZ: ReadonlyArray<number> | Float32Array;
  leftYs: ReadonlyArray<number> | Float32Array;
  rightYs: ReadonlyArray<number> | Float32Array;
  halfW: number;
  count: number;
  isBridge: boolean;
  road: { osmId: number; roadClass: number; tunnel?: boolean };
}

export interface DepressedTrenchContainmentInput {
  profiles: ReadonlyArray<DepressedTrenchProfileLike>;
  depressedProfiles: ReadonlySet<number>;
  rawHeightsY: Float32Array;
  srcN: number;
  tileSizeM: number;
  spacingM: number;
  sidewalkWidthM: number;
  /** Minimum cut depth (rawY - roadY) on a depressed side to emit a containment barrier (defaults to 2.0 m). */
  minDepthM?: number;
  /** Maximum vehicular road class eligible for depressed trench containment (defaults to 5). */
  maxRoadClass?: number;
}

function sampleRawGridBilinear(
  rawHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  lx: number,
  lz: number
): number {
  const half = tileSizeM * 0.5;
  const cx = lx < -half ? -half : lx > half ? half : lx;
  const cz = lz < -half ? -half : lz > half ? half : lz;
  const fc = (cx + half) / spacingM;
  const fr = (cz + half) / spacingM;
  const maxIdx = srcN - 2;
  const c0 = fc < 0 ? 0 : fc > maxIdx ? maxIdx : Math.floor(fc);
  const r0 = fr < 0 ? 0 : fr > maxIdx ? maxIdx : Math.floor(fr);
  const tx = Math.max(0, Math.min(1, fc - c0));
  const tz = Math.max(0, Math.min(1, fr - r0));
  const row0 = r0 * srcN;
  const row1 = row0 + srcN;
  const h00 = rawHeightsY[row0 + c0];
  const h10 = rawHeightsY[row0 + c0 + 1];
  const h01 = rawHeightsY[row1 + c0];
  const h11 = rawHeightsY[row1 + c0 + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

/**
 * Emits continuous 2D barrier polylines on both outer sides of every depressed road profile
 * wherever `rawY - roadY > minDepthM` (default 2.0 m), including stations extending slightly
 * past tile borders (`±(half + spacingM)`) so `buildWallEdgeMasks` seals adjacent tiles
 * symmetrically underneath overpasses, grade-level roundabouts, and border seams.
 *
 * Interior median stations shared with another co-level depressed carriageway (`|ΔY| <= 2.75 m`)
 * are suppressed so multi-carriageway trenches form one unified outer containment perimeter.
 */
export function collectDepressedTrenchContainmentPolylines(
  input: DepressedTrenchContainmentInput
): SimpleWallPolyline2D[] {
  const {
    profiles,
    depressedProfiles,
    rawHeightsY,
    srcN,
    tileSizeM,
    spacingM,
    sidewalkWidthM,
    minDepthM = 2.0,
    maxRoadClass = 5,
  } = input;

  if (!depressedProfiles || depressedProfiles.size === 0 || profiles.length === 0) return [];
  const half = tileSizeM * 0.5;
  const boundLimit = half + spacingM;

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
    if (!p || p.count < 2 || p.isBridge || p.road.tunnel || p.road.roadClass > maxRoadClass) return;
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

  const isInsideOtherDepressedTrench = (
    wx: number,
    wz: number,
    baseY: number,
    selfPi: number,
    selfOsmId: number
  ): boolean => {
    for (let i = 0; i < depSegs.length; i++) {
      const s = depSegs[i];
      if (s.pi === selfPi || s.osmId === selfOsmId) continue;
      const pad = s.halfSpan;
      if (
        wx < (s.ax < s.bx ? s.ax : s.bx) - pad ||
        wx > (s.ax > s.bx ? s.ax : s.bx) + pad ||
        wz < (s.az < s.bz ? s.az : s.bz) - pad ||
        wz > (s.az > s.bz ? s.az : s.bz) + pad
      ) {
        continue;
      }
      const vx = s.bx - s.ax;
      const vz = s.bz - s.az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((wx - s.ax) * vx + (wz - s.az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.ax + vx * t;
      const pz = s.az + vz * t;
      if (Math.hypot(wx - px, wz - pz) <= pad) {
        const otherY = s.ay + (s.by - s.ay) * t;
        if (Math.abs(otherY - baseY) <= 2.75) return true;
      }
    }
    return false;
  };

  const out: SimpleWallPolyline2D[] = [];
  const sortedPi = Array.from(depressedProfiles).sort((a, b) => a - b);

  for (let spi = 0; spi < sortedPi.length; spi++) {
    const pi = sortedPi[spi];
    const p = profiles[pi];
    if (!p || p.count < 2 || p.isBridge || p.road.tunnel || p.road.roadClass > maxRoadClass) continue;
    const swW = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? sidewalkWidthM : 0;

    for (let side = 0; side < 2; side++) {
      const isLeft = side === 0;
      const xs = new Array<number>(p.count);
      const zs = new Array<number>(p.count);
      const deep = new Uint8Array(p.count);
      const eligible = new Uint8Array(p.count);

      for (let k = 0; k < p.count; k++) {
        const ox = isLeft ? p.lOffX[k] : p.rOffX[k];
        const oz = isLeft ? p.lOffZ[k] : p.rOffZ[k];
        const oLen = Math.hypot(ox, oz) || 1;
        const nx = ox / oLen;
        const nz = oz / oLen;
        const wx = p.xs[k] + ox + nx * swW;
        const wz = p.zs[k] + oz + nz * swW;
        xs[k] = wx;
        zs[k] = wz;
        if (Math.abs(wx) > boundLimit || Math.abs(wz) > boundLimit) continue;
        const baseY = isLeft ? p.leftYs[k] : p.rightYs[k];
        if (isInsideOtherDepressedTrench(wx, wz, baseY, pi, p.road.osmId)) continue;
        eligible[k] = 1;
        const raw0 = sampleRawGridBilinear(rawHeightsY, srcN, tileSizeM, spacingM, wx, wz);
        const raw1 = sampleRawGridBilinear(rawHeightsY, srcN, tileSizeM, spacingM, wx + nx * 1.0, wz + nz * 1.0);
        const natY = raw0 > raw1 ? raw0 : raw1;
        if (natY - baseY > minDepthM) {
          deep[k] = 1;
        }
      }

      // Emit contiguous deep runs, expanding by 1 eligible station on each end so ramp transitions seal cleanly.
      let runStart = -1;
      const flush = (a: number, b: number) => {
        const extA = a > 0 && eligible[a - 1] ? a - 1 : a;
        const extB = b + 1 < p.count && eligible[b + 1] ? b + 1 : b;
        if (extB - extA < 1) return;
        const segX: number[] = [];
        const segZ: number[] = [];
        for (let k = extA; k <= extB; k++) {
          if (!eligible[k]) {
            if (segX.length >= 2) out.push({ xs: segX.slice(), zs: segZ.slice() });
            segX.length = 0;
            segZ.length = 0;
            continue;
          }
          segX.push(xs[k]);
          segZ.push(zs[k]);
        }
        if (segX.length >= 2) out.push({ xs: segX, zs: segZ });
      };

      for (let k = 0; k < p.count; k++) {
        if (deep[k]) {
          if (runStart < 0) runStart = k;
        } else if (runStart >= 0) {
          flush(runStart, k - 1);
          runStart = -1;
        }
      }
      if (runStart >= 0) flush(runStart, p.count - 1);
    }
  }

  return out;
}

interface Pt2 {
  x: number;
  z: number;
}

/**
 * Clips a convex polygon against the half-plane defined by directed edge (ax,az)->(bx,bz)
 * keeping points on the side matching `sign` (>= 0 when sign = 1, <= 0 when sign = -1).
 */
function clipPolyHalfPlane(
  poly: Pt2[],
  ax: number,
  az: number,
  bx: number,
  bz: number,
  sign: number
): Pt2[] {
  const n = poly.length;
  if (n === 0) return poly;
  const ex = bx - ax;
  const ez = bz - az;
  const out: Pt2[] = [];
  let prev = poly[n - 1];
  let prevD = ((prev.x - ax) * ez - (prev.z - az) * ex) * sign;
  const eps = -1e-6;
  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const curD = ((cur.x - ax) * ez - (cur.z - az) * ex) * sign;
    const prevIn = prevD >= eps;
    const curIn = curD >= eps;
    if (curIn) {
      if (!prevIn) {
        const denom = prevD - curD;
        if (Math.abs(denom) > 1e-12) {
          const t = prevD / denom;
          out.push({ x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t });
        }
      }
      out.push(cur);
    } else if (prevIn) {
      const denom = prevD - curD;
      if (Math.abs(denom) > 1e-12) {
        const t = prevD / denom;
        out.push({ x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t });
      }
    }
    prev = cur;
    prevD = curD;
  }
  return out;
}

export function buildWallEdgeMasks(
  wallPolylines: ReadonlyArray<{ xs: WallCoordList; zs: WallCoordList }> | null | undefined,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  extraWallPolylines?: ReadonlyArray<{ xs: WallCoordList; zs: WallCoordList }> | null
): { horiz: Uint8Array; vert: Uint8Array } | null {
  const hasBase = wallPolylines && wallPolylines.length > 0;
  const hasExtra = extraWallPolylines && extraWallPolylines.length > 0;
  if (!hasBase && !hasExtra) return null;
  const horiz = new Uint8Array(srcN * Math.max(0, srcN - 1));
  const vert = new Uint8Array(Math.max(0, srcN - 1) * srcN);
  const half = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;

  const segCross = (
    ax: number, az: number, bx: number, bz: number,
    cx: number, cz: number, dx: number, dz: number
  ): boolean => {
    const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
    const d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
    const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    const d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
      return true;
    }
    return false;
  };

  const stampList = (list: ReadonlyArray<{ xs: WallCoordList; zs: WallCoordList }> | null | undefined) => {
    if (!list) return;
    for (let wi = 0; wi < list.length; wi++) {
      const wp = list[wi];
      const count = wp.xs.length;
      for (let k = 0; k < count - 1; k++) {
        const ax = wp.xs[k];
        const az = wp.zs[k];
        const bx = wp.xs[k + 1];
        const bz = wp.zs[k + 1];
        const minX = (ax < bx ? ax : bx) - spacingM;
        const maxX = (ax > bx ? ax : bx) + spacingM;
        const minZ = (az < bz ? az : bz) - spacingM;
        const maxZ = (az > bz ? az : bz) + spacingM;
        const c0 = Math.max(0, Math.floor((minX + half) * invSpacing));
        const c1 = Math.min(srcN - 1, Math.ceil((maxX + half) * invSpacing));
        const r0 = Math.max(0, Math.floor((minZ + half) * invSpacing));
        const r1 = Math.min(srcN - 1, Math.ceil((maxZ + half) * invSpacing));
        for (let r = r0; r <= r1; r++) {
          const gz = -half + r * spacingM;
          for (let c = c0; c < c1; c++) {
            const gx0 = -half + c * spacingM;
            if (segCross(gx0, gz, gx0 + spacingM, gz, ax, az, bx, bz)) {
              horiz[r * (srcN - 1) + c] = 1;
            }
          }
        }
        for (let r = r0; r < r1; r++) {
          const gz0 = -half + r * spacingM;
          for (let c = c0; c <= c1; c++) {
            const gx = -half + c * spacingM;
            if (segCross(gx, gz0, gx, gz0 + spacingM, ax, az, bx, bz)) {
              vert[r * srcN + c] = 1;
            }
          }
        }
      }
    }
  };

  stampList(wallPolylines);
  stampList(extraWallPolylines);
  return { horiz, vert };
}

/**
 * Lowers `gradedHeightsY` strictly against the FINAL rendered upward triangles of
 * ground roads, intersections, and sidewalks so that every overlapping terrain triangle
 * lies at least `clearanceM` (default 5.5 cm) below the surface above it — including the
 * tile border ring and river-protected banks.
 *
 * Mathematical guarantee:
 * For every surface triangle `T` and overlapping terrain triangle `Tri` (matching the
 * `(a,d,b)` / `(b,d,e)` diagonal of `buildTileTerrainGeometryDataCore`), we clip `T`
 * against `Tri` to obtain the exact convex intersection polygon `P`. If any vertex `p ∈ P`
 * violates `terrY(p) > surfY(p) - clearanceM`, every corner `k` of `Tri` with barycentric
 * weight `w_k(p) > 0` is capped at `currY[k] - deficit(p)`. Because lowering is monotonic
 * across all triangles, taking the per-vertex minimum in a single pass guarantees
 * `terrY(p) <= surfY(p) - clearanceM` simultaneously across the entire tile.
 *
 * Afterward, a strictly downward-only relaxation pass eliminates any newly introduced
 * `> 4 m` terrain jumps (`jg > 4.0 && jg - jr >= 1.90`) on non-wall interior edges
 * without ever raising a pinned surface vertex or modifying locked border values.
 */
export function lowerTerrainUnderFinalSurfaces(input: LowerTerrainInput): {
  heightsY: Float32Array;
  loweredCount: number;
  maxDropM: number;
} {
  const {
    rawHeightsY,
    gradedHeightsY,
    srcN,
    tileSizeM,
    spacingM,
    roads,
    intersections,
    sidewalks,
    bridges,
    wallPolylines,
    extraWallPolylines,
    minNy = 0.7,
    clearanceM = TERRAIN_SURFACE_CLEARANCE_M,
    bridgeGroundThresholdM = TERRAIN_BRIDGE_GROUND_THRESHOLD_M,
    neighborBorderMaxY = null,
    lockBorderVertices = false,
    skipTriangle,
  } = input;

  const total = srcN * srcN;
  const maxY = new Float32Array(gradedHeightsY);
  const pinned = new Uint8Array(total);
  const upperTerraceY = new Float32Array(total);
  upperTerraceY.fill(Infinity);
  if (neighborBorderMaxY && neighborBorderMaxY.length === total) {
    for (let i = 0; i < srcN; i++) {
      const idxs = [i, (srcN - 1) * srcN + i, i * srcN, i * srcN + (srcN - 1)];
      for (let j = 0; j < 4; j++) {
        const idx = idxs[j];
        if (neighborBorderMaxY[idx] < maxY[idx]) {
          maxY[idx] = neighborBorderMaxY[idx];
          pinned[idx] = 1;
        }
      }
    }
  }

  const half = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const maxCell = srcN - 2;
  const epsBary = 1e-4;
  const layers: Array<{ geom: RawNonIndexedGeometryData | null | undefined; isBridge: boolean }> = [
    { geom: roads, isBridge: false },
    { geom: intersections, isBridge: false },
    { geom: sidewalks, isBridge: false },
    { geom: bridges, isBridge: true },
  ];

  const applyTriConstraint = (
    surfTri: Pt2[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    surfDet: number,
    i0: number, i1: number, i2: number,
    x0: number, z0: number,
    x1: number, z1: number,
    x2: number, z2: number,
    isBridge: boolean
  ) => {
    // Determine orientation sign of terrain triangle (x0,z0)->(x1,z1)->(x2,z2)
    const triCross = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
    if (Math.abs(triCross) < 1e-8) return;
    // Our clipPolyHalfPlane uses ((p.x-a.x)*(b.z-a.z) - (p.z-a.z)*(b.x-a.x))*sign >= 0.
    // For interior vertex c relative to edge a->b: (c.x-a.x)*(b.z-a.z) - (c.z-a.z)*(b.x-a.x) = -triCross.
    const sign = triCross > 0 ? -1 : 1;

    let poly = clipPolyHalfPlane(surfTri, x0, z0, x1, z1, sign);
    if (poly.length < 3) return;
    poly = clipPolyHalfPlane(poly, x1, z1, x2, z2, sign);
    if (poly.length < 3) return;
    poly = clipPolyHalfPlane(poly, x2, z2, x0, z0, sign);
    if (poly.length < 3) return;

    const y0 = gradedHeightsY[i0];
    const y1 = gradedHeightsY[i1];
    const y2 = gradedHeightsY[i2];
    const invTriDen = 1 / ((z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2));
    const invSurfDet = 1 / surfDet;

    for (let k = 0; k < poly.length; k++) {
      const px = poly[k].x;
      const pz = poly[k].z;
      // Ignore points strictly outside the tile audit margin
      if (Math.abs(px) > half + 0.05 || Math.abs(pz) > half + 0.05) continue;
      // Evaluate terrain triangle barycentric weights at p
      const w0 = ((z1 - z2) * (px - x2) + (x2 - x1) * (pz - z2)) * invTriDen;
      const w1 = ((z2 - z0) * (px - x2) + (x0 - x2) * (pz - z2)) * invTriDen;
      const w2 = 1 - w0 - w1;
      const terrY = w0 * y0 + w1 * y1 + w2 * y2;

      // Evaluate surface triangle height at p
      const sa = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) * invSurfDet;
      const sb = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) * invSurfDet;
      const sc = 1 - sa - sb;
      const surfY = sa * ay + sb * by + sc * cy;

      // For bridges, never touch terrain under high decks that clear obstacles (> bridgeGroundThresholdM).
      if (isBridge && surfY - terrY > bridgeGroundThresholdM) continue;

      // Track upper surface support at every covered terrain vertex whose un-lowered elevation
      // sits close to the surface so downward relaxation from a nearby trench cannot collapse it.
      if (w0 > epsBary && surfY >= y0 - 1.5 && surfY <= y0 + bridgeGroundThresholdM && surfY < upperTerraceY[i0]) {
        upperTerraceY[i0] = surfY;
      }
      if (w1 > epsBary && surfY >= y1 - 1.5 && surfY <= y1 + bridgeGroundThresholdM && surfY < upperTerraceY[i1]) {
        upperTerraceY[i1] = surfY;
      }
      if (w2 > epsBary && surfY >= y2 - 1.5 && surfY <= y2 + bridgeGroundThresholdM && surfY < upperTerraceY[i2]) {
        upperTerraceY[i2] = surfY;
      }

      const targetY = surfY - clearanceM;
      const deficit = terrY - targetY;
      if (deficit <= 0) continue;

      const isBorderIdx = (idx: number): boolean => {
        const r = Math.floor(idx / srcN);
        const c = idx - r * srcN;
        return r <= 0 || r >= srcN - 1 || c <= 0 || c >= srcN - 1;
      };
      const idxs = [i0, i1, i2];
      const ws = [w0, w1, w2];
      const ys = [y0, y1, y2];
      const isB = [isBorderIdx(i0), isBorderIdx(i1), isBorderIdx(i2)];

      let remaining = deficit;
      let intCap = 0;
      for (let kCorner = 0; kCorner < 3; kCorner++) {
        if (!isB[kCorner] && ws[kCorner] > epsBary && ys[kCorner] > targetY) {
          intCap += ws[kCorner] * (ys[kCorner] - targetY);
        }
      }
      if (intCap > 1e-9) {
        const take = Math.min(remaining, intCap);
        const alpha = take / intCap;
        for (let kCorner = 0; kCorner < 3; kCorner++) {
          if (!isB[kCorner] && ws[kCorner] > epsBary && ys[kCorner] > targetY) {
            const nextY = ys[kCorner] - alpha * (ys[kCorner] - targetY);
            if (nextY < maxY[idxs[kCorner]]) {
              maxY[idxs[kCorner]] = nextY;
              pinned[idxs[kCorner]] = 1;
            }
          }
        }
        remaining -= take;
      }
      if (remaining > 1e-6 && !lockBorderVertices) {
        let brdCap = 0;
        for (let kCorner = 0; kCorner < 3; kCorner++) {
          if (isB[kCorner] && ws[kCorner] > epsBary && ys[kCorner] > targetY) {
            brdCap += ws[kCorner] * (ys[kCorner] - targetY);
          }
        }
        if (brdCap > 1e-9) {
          const take = Math.min(remaining, brdCap);
          const alpha = take / brdCap;
          for (let kCorner = 0; kCorner < 3; kCorner++) {
            if (isB[kCorner] && ws[kCorner] > epsBary && ys[kCorner] > targetY) {
              const nextY = ys[kCorner] - alpha * (ys[kCorner] - targetY);
              if (nextY < maxY[idxs[kCorner]]) {
                maxY[idxs[kCorner]] = nextY;
                pinned[idxs[kCorner]] = 1;
              }
            }
          }
        }
      }
    }
  };

  for (let li = 0; li < layers.length; li++) {
    const { geom, isBridge } = layers[li];
    if (!geom) continue;
    const pos = geom.positions;
    const norm = geom.normals;
    const len = pos.length;

    for (let i = 0; i < len; i += 9) {
      if (norm) {
        const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
        if (ny < minNy) continue;
      }
      const ax = pos[i];
      const ay = pos[i + 1];
      const az = pos[i + 2];
      const bx = pos[i + 3];
      const by = pos[i + 4];
      const bz = pos[i + 5];
      const cx = pos[i + 6];
      const cy = pos[i + 7];
      const cz = pos[i + 8];
      if (skipTriangle && skipTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, isBridge)) continue;

      const surfDet = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(surfDet) < 2e-6) continue; // area < 1e-6

      const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
      const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
      if (maxX < -half - 0.05 || minX > half + 0.05 || maxZ < -half - 0.05 || minZ > half + 0.05) {
        continue;
      }

      const c0 = Math.max(0, Math.min(maxCell, Math.floor((minX + half) * invSpacing)));
      const c1 = Math.max(0, Math.min(maxCell, Math.floor((maxX + half) * invSpacing)));
      const r0 = Math.max(0, Math.min(maxCell, Math.floor((minZ + half) * invSpacing)));
      const r1 = Math.max(0, Math.min(maxCell, Math.floor((maxZ + half) * invSpacing)));

      const surfTri: Pt2[] = [
        { x: ax, z: az },
        { x: bx, z: bz },
        { x: cx, z: cz },
      ];

      for (let r = r0; r <= r1; r++) {
        const zA = -half + r * spacingM;
        const zB = zA + spacingM;
        const rowA = r * srcN;
        const rowB = rowA + srcN;
        for (let c = c0; c <= c1; c++) {
          const xA = -half + c * spacingM;
          const xB = xA + spacingM;
          const iA = rowA + c;
          const iB = iA + 1;
          const iD = rowB + c;
          const iE = iD + 1;

          // Matches exact (a, d, b) and (b, d, e) diagonal of buildTileTerrainGeometryDataCore
          applyTriConstraint(
            surfTri, ax, ay, az, bx, by, bz, cx, cy, cz, surfDet,
            iA, iD, iB, xA, zA, xA, zB, xB, zA, isBridge
          );
          applyTriConstraint(
            surfTri, ax, ay, az, bx, by, bz, cx, cy, cz, surfDet,
            iB, iD, iE, xB, zA, xA, zB, xB, zB, isBridge
          );
        }
      }
    }
  }

  let loweredCount = 0;
  let maxDropM = 0;
  for (let i = 0; i < total; i++) {
    const d = gradedHeightsY[i] - maxY[i];
    if (d > 1e-6) {
      loweredCount++;
      if (d > maxDropM) maxDropM = d;
    }
  }
  if (loweredCount === 0) {
    return { heightsY: gradedHeightsY, loweredCount: 0, maxDropM: 0 };
  }

  // Strictly downward-only relaxation on interior vertices so lowering for I2=0 does not
  // create new > 4 m terrain jumps (I9) outside wall-crossing edges.
  // Never raises any vertex and never alters border vertices (preserving neighbor symmetry).
  const wallMasks = buildWallEdgeMasks(wallPolylines, srcN, tileSizeM, spacingM, extraWallPolylines);
  const edgeCrossesWall = (rA: number, cA: number, rB: number, cB: number): boolean => {
    if (!wallMasks) return false;
    if (rA === rB) {
      const cMin = cA < cB ? cA : cB;
      return wallMasks.horiz[rA * (srcN - 1) + cMin] === 1;
    }
    const rMin = rA < rB ? rA : rB;
    return wallMasks.vert[rMin * srcN + cA] === 1;
  };

  const relaxDown = (
    i: number, rI: number, cI: number,
    j: number, rJ: number, cJ: number
  ): number => {
    if (edgeCrossesWall(rI, cI, rJ, cJ)) return 0;
    const gI = maxY[i];
    const gJ = maxY[j];
    const rawDiff = Math.abs(rawHeightsY[i] - rawHeightsY[j]);
    if (rawDiff > 4.0) return 0;
    const grDiff = Math.abs(gI - gJ);
    if (grDiff <= 4.0) return 0;
    const origDiff = Math.abs(gradedHeightsY[i] - gradedHeightsY[j]);
    // Only relax edges worsened by our lowering pass (never worsen pre-existing cuts)
    if (grDiff <= origDiff + 1e-4) return 0;
    const limit = Math.max(origDiff, 3.98);
    const excess = grDiff - limit;
    if (excess <= 0) return 0;
    const hi = gI > gJ ? i : j;
    const gLo = gI > gJ ? gJ : gI;
    const rHi = gI > gJ ? rI : rJ;
    const cHi = gI > gJ ? cI : cJ;
    // Only lower interior non-border vertices (never raise lo, never break border symmetry)
    if (rHi <= 0 || rHi >= srcN - 1 || cHi <= 0 || cHi >= srcN - 1) return 0;
    // Never lower pinned vertices or vertices supporting an upper surface >= 3.0 m above the drop.
    if (pinned[hi]) return 0;
    if (upperTerraceY[hi] < Infinity && upperTerraceY[hi] - gLo >= 3.0) return 0;
    maxY[hi] -= excess;
    return excess;
  };

  for (let pass = 0; pass < 32; pass++) {
    let maxChg = 0;
    const rev = (pass & 1) === 1;
    if (!rev) {
      for (let r = 0; r < srcN; r++) {
        for (let c = 0; c < srcN; c++) {
          const i = r * srcN + c;
          if (c + 1 < srcN) {
            const ch = relaxDown(i, r, c, i + 1, r, c + 1);
            if (ch > maxChg) maxChg = ch;
          }
          if (r + 1 < srcN) {
            const ch = relaxDown(i, r, c, i + srcN, r + 1, c);
            if (ch > maxChg) maxChg = ch;
          }
        }
      }
    } else {
      for (let r = srcN - 1; r >= 0; r--) {
        for (let c = srcN - 1; c >= 0; c--) {
          const i = r * srcN + c;
          if (c > 0) {
            const ch = relaxDown(i, r, c, i - 1, r, c - 1);
            if (ch > maxChg) maxChg = ch;
          }
          if (r > 0) {
            const ch = relaxDown(i, r, c, i - srcN, r - 1, c);
            if (ch > maxChg) maxChg = ch;
          }
        }
      }
    }
    if (maxChg < 0.005) break;
  }

  return { heightsY: maxY, loweredCount, maxDropM };
}
