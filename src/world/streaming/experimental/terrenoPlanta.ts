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
    skipTriangle,
  } = input;

  const total = srcN * srcN;
  const maxY = new Float32Array(gradedHeightsY);
  const pinned = new Uint8Array(total);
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

      const deficit = terrY - (surfY - clearanceM);
      if (deficit <= 0) continue;

      if (w0 > epsBary) {
        const t0 = y0 - deficit;
        if (t0 < maxY[i0]) {
          maxY[i0] = t0;
          pinned[i0] = 1;
        }
      }
      if (w1 > epsBary) {
        const t1 = y1 - deficit;
        if (t1 < maxY[i1]) {
          maxY[i1] = t1;
          pinned[i1] = 1;
        }
      }
      if (w2 > epsBary) {
        const t2 = y2 - deficit;
        if (t2 < maxY[i2]) {
          maxY[i2] = t2;
          pinned[i2] = 1;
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
    const rHi = gI > gJ ? rI : rJ;
    const cHi = gI > gJ ? cI : cJ;
    // Only lower interior non-border vertices (never raise lo, never break border symmetry)
    if (rHi <= 0 || rHi >= srcN - 1 || cHi <= 0 || cHi >= srcN - 1) return 0;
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
