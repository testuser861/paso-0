import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  finalizeFastLayerBuf,
  makeFastLayerBuf,
  pushFastTri,
  type FastLayerBuffer,
  type RawNonIndexedGeometryData,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';
import {
  emitArchedLatticeWindow,
  emitBalustradeRun as kitEmitBalustradeRun,
  emitBox,
  emitClockDial,
  emitCrossFinial,
  emitFastBox,
  emitFastOctagonalDrum,
  emitFramedWindow as kitEmitFramedWindow,
  emitFrontArch,
  emitFrontPanel,
  emitHangingBanner,
  emitIronBalcony,
  emitOctagonalDrum,
  emitOrientedDisc,
  emitOverhangingEaves,
  emitPitchedRoofU,
  emitPitchedRoofW,
  emitRibbonWindowBand,
  emitRusticatedJamb,
  emitStoneBench,
  emitTurnedBaluster,
  emitUrnFinial as kitEmitUrnFinial,
  pushArchQuad,
  pushArchTri,
  pushOrientedFastQuad,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
  type Vec3,
} from './kit';

import {
  CATEDRAL_ATRIUM_RISE_M,
  CATEDRAL_ATRIUM_W0,
  CATEDRAL_BENCH_BACK_OFFSET_W0,
  CATEDRAL_BENCH_BACK_OFFSET_W1,
  CATEDRAL_BENCH_HALF_U,
  CATEDRAL_BENCH_U_CENTERS,
  CATEDRAL_BLOCK_U_MAX,
  CATEDRAL_BLOCK_U_MIN,
  CATEDRAL_CC_U0,
  CATEDRAL_CC_U1,
  CATEDRAL_CC_W0,
  CATEDRAL_CC_W1,
  CATEDRAL_LAS_MERCEDES_OSM_ID,
  CATEDRAL_NUM_STEPS,
  CATEDRAL_PED_BEND_U,
  CATEDRAL_RAMP_CURVE_SEGMENTS,
  CATEDRAL_RAMP_MID_U,
  CATEDRAL_RAMP_RAIL_H,
  CATEDRAL_RAMP_U0,
  CATEDRAL_RAMP_U1,
  CATEDRAL_SIDEWALK_ELEV_M,
  CATEDRAL_SIDE_STEPS_U0,
  CATEDRAL_SIDE_STEPS_U1,
  CATEDRAL_SIDE_STEPS_W0,
  CATEDRAL_SIDE_STEPS_W1,
  CATEDRAL_STEPS_U0,
  CATEDRAL_STEP_DEPTH,
  resolveCatedralAxesFromPts,
  sampleCatedralAtriumFrontW,
  sampleCatedralRampW0,
  sampleCatedralRampW1,
} from '../../../../game/catedralLayout';

/** OSM way ID for Catedral Nuestra Señora de las Mercedes (Caldas, tile 9_63, Parque Principal). */
export { CATEDRAL_LAS_MERCEDES_OSM_ID };

/**
 * Surrounding building OSM way IDs along the Parque Principal facade (tile 9_63) remodeled
 * together with the cathedral from reference photography, plus the unmapped right-side gap
 * (u in [-26.53, -14.02]) occupied by the white colonial Centro Comercial Caldas / Crediópticas
 * arcade (POI 20000017912554). Skipping these in the generic pass avoids Z-fighting and lets
 * the entire block share one triangulated local frame.
 */
export const CATEDRAL_LAS_MERCEDES_SURROUNDING_OSM_IDS: ReadonlySet<number> = new Set<number>([
  1305912749, // Mr. Precio (left #1)
  1305912748, // Ed. Manuel J. Posada (left #2)
  1305912747, // Encantos del Bebé / A Todo Vapor + white colonial corner (left #3)
  1305916979, // Mundo Oral narrow 3-story infill (right #1)
  1305916977, // California 3-story red-brick commercial (right #3)
]);

const STUCCO_STYLE_NORM = 0;
const BRICK_STYLE_NORM = 0.25;
const DEFAULT_SEED = 0.41;

// Catedral Nuestra Señora de las Mercedes palette (neoclassical cream walls, ochre pilasters/cornices,
// deep red dome, burgundy marble plinth, dark wood portals & stone atrium/ramp).
const C_CREAM_WALL: RGB = [0.95, 0.92, 0.84];
const C_CREAM_WALL_SHADE: RGB = [0.87, 0.83, 0.74];
const C_OCHRE_TRIM: RGB = [0.89, 0.80, 0.56];
const C_OCHRE_DARK: RGB = [0.76, 0.66, 0.43];
const C_BALUSTER: RGB = [0.94, 0.90, 0.81];
const C_MARBLE_PLINTH: RGB = [0.47, 0.20, 0.19];
const C_MARBLE_DARK: RGB = [0.35, 0.14, 0.14];
const C_DOME_RED: RGB = [0.62, 0.17, 0.17];
const C_DOME_RED_DARK: RGB = [0.46, 0.12, 0.12];
const C_DOME_RIB: RGB = [0.34, 0.09, 0.09];
const C_TERRACOTTA_ROOF: RGB = [0.94, 0.82, 0.72];
const C_TERRACOTTA_DARK: RGB = [0.76, 0.62, 0.52];
const C_WOOD_DOOR: RGB = [0.36, 0.19, 0.09];
const C_WOOD_DARK: RGB = [0.22, 0.11, 0.05];
const C_GLASS_DARK: RGB = [0.10, 0.11, 0.13];
const C_LOUVER: RGB = [0.38, 0.37, 0.36];
const C_LOUVER_DARK: RGB = [0.23, 0.22, 0.21];
const C_CLOCK_DIAL: RGB = [0.96, 0.96, 0.93];
const C_CLOCK_RIM: RGB = [0.68, 0.60, 0.42];
const C_STATUE: RGB = [0.50, 0.36, 0.22];
const C_CROSS: RGB = [0.78, 0.74, 0.66];
const C_STEP_STONE: RGB = [0.68, 0.66, 0.62];
const C_STEP_RISER: RGB = [0.52, 0.50, 0.46];
const C_RAMP_WALL: RGB = [0.42, 0.39, 0.35];
const C_RAMP_JOINT: RGB = [0.28, 0.26, 0.23];
const C_ATRIUM_FLOOR: RGB = [0.74, 0.71, 0.65];

// Surrounding Parque Principal block palette (from reference photography).
const C_MRP_YELLOW: RGB = [0.96, 0.72, 0.18];
const C_MRP_ORANGE: RGB = [0.92, 0.44, 0.12];
const C_MRP_WHITE: RGB = [0.94, 0.93, 0.90];
const C_MRP_BLUE: RGB = [0.12, 0.42, 0.78];

const C_POS_YELLOW: RGB = [0.89, 0.68, 0.28];
const C_POS_NAVY: RGB = [0.14, 0.23, 0.44];
const C_POS_DARK: RGB = [0.16, 0.18, 0.21];

const C_ENC_CREAM: RGB = [0.95, 0.89, 0.68];
const C_ENC_BLUE: RGB = [0.18, 0.47, 0.82];
const C_ENC_WHITE: RGB = [0.95, 0.95, 0.93];

const C_COL_WHITE: RGB = [0.94, 0.92, 0.88];
const C_COL_DARK_WOOD: RGB = [0.24, 0.15, 0.10];
const C_COL_IRON: RGB = [0.13, 0.14, 0.16];
const C_COL_ROYAL_BLUE: RGB = [0.13, 0.27, 0.62];
const C_COL_CYAN: RGB = [0.34, 0.68, 0.82];

const C_ORAL_BEIGE: RGB = [0.87, 0.84, 0.76];
const C_CAL_BRICK: RGB = [0.68, 0.34, 0.25];
const C_CAL_BRICK_DARK: RGB = [0.54, 0.26, 0.19];
const C_CAL_SHUTTER: RGB = [0.18, 0.19, 0.22];
const C_CAL_CONCRETE: RGB = [0.66, 0.65, 0.62];
const C_CAL_PAN_ORANGE: RGB = [0.88, 0.45, 0.20];
const C_CAL_OUTLET_RED: RGB = [0.80, 0.18, 0.17];

// August 2025 Street View additions (A Todo Vapor, Helados & Frutas, Jubileo 2025 banner)
const C_VAPOR_NAVY: RGB = [0.11, 0.17, 0.31];
const C_VAPOR_DARK: RGB = [0.09, 0.10, 0.13];
const C_VAPOR_GOLD: RGB = [0.84, 0.69, 0.32];
const C_HELADOS_BLUE: RGB = [0.14, 0.32, 0.68];
const C_HELADOS_CREAM: RGB = [0.95, 0.92, 0.85];
const C_BANNER_CREAM: RGB = [0.96, 0.95, 0.90];
const C_BANNER_GREEN: RGB = [0.22, 0.56, 0.34];
const C_BANNER_GOLD: RGB = [0.82, 0.67, 0.26];

// Ground pavers, atrium tile lines & split-face gray retaining wall palette (image_a4d6ff65 & image_01edf487)
const C_ATRIUM_TILE_CREAM: RGB = [0.84, 0.80, 0.73];
const C_ATRIUM_TILE_GROUT: RGB = [0.69, 0.65, 0.59];
const C_SIDEWALK_RED_BAND: RGB = [0.60, 0.36, 0.32];
const C_SIDEWALK_GRAY_PAVER: RGB = [0.71, 0.69, 0.65];
const C_BLOCK_GRAY: RGB = [0.49, 0.48, 0.45];
const C_BLOCK_MORTAR: RGB = [0.33, 0.32, 0.29];
const C_CURB_CREAM: RGB = [0.76, 0.74, 0.69];

interface CatedralFrame extends LandmarkLocalFrame {
  /** Half-width of the cathedral facade (~11.21 m). */
  halfW: number;
  /** Depth of the cathedral footprint (~55.87 m). */
  depth: number;
  /** Street grade Y in front of the cathedral steps. */
  streetY: number;
}

// Thin palette-bound wrappers around shared ./kit components.
function emitBalustradeRun(
  buf: ArchLayerBuffer,
  f: CatedralFrame,
  u0: number,
  u1: number,
  yBot: number,
  yTop: number,
  wCenter: number,
  col: RGB,
  count: number,
  baseY = f.floorY
): void {
  kitEmitBalustradeRun(buf, f, u0, u1, yBot, yTop, wCenter, col, C_BALUSTER, count, baseY);
}

function emitUrnFinial(
  buf: ArchLayerBuffer,
  f: CatedralFrame,
  u: number,
  yBase: number,
  w: number,
  scale = 1.0
): void {
  kitEmitUrnFinial(buf, f, u, yBase, w, C_OCHRE_TRIM, C_BALUSTER, scale, f.floorY);
}

function emitFramedWindow(
  buf: ArchLayerBuffer,
  f: CatedralFrame,
  cu: number,
  hw: number,
  y0: number,
  y1: number,
  wFace: number,
  frameCol: RGB,
  glassCol: RGB = C_GLASS_DARK,
  mullion = true,
  baseY = f.floorY
): void {
  kitEmitFramedWindow(buf, f, cu, hw, y0, y1, wFace, frameCol, glassCol, mullion, baseY, C_BALUSTER);
}

/**
 * Resolves the cathedral's exact triangulated local coordinate frame `(u, w, y)` from the
 * raw OSM polygon (`431969846`).
 * Front facade faces Carrera 50 / Parque Principal (+X outward, ~22.43 m wide).
 */
export function resolveCatedralLasMercedesFrame(
  b: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number
): CatedralFrame {
  const poly = b.polyDm;
  const n = Math.floor(poly.length / 2);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    pts.push([poly[i * 2] * 0.1, poly[i * 2 + 1] * 0.1]);
  }
  const { ox, oz, ux, uz, wx, wz, halfW, depth } = resolveCatedralAxesFromPts(pts);

  const fallbackY = dmToGameY(b.baseYdm);
  const sampleAt = (u: number, w: number): number => {
    const lx = ox + ux * u + wx * w;
    const lz = oz + uz * u + wz * w;
    if (sampleHeightFn) return sampleHeightFn(lx, lz);
    if (!gradedGrid) return fallbackY;
    return sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz);
  };

  // Sample terrain across the cathedral front and raise cleanly onto the joined sidewalk
  // elevation (+CATEDRAL_SIDEWALK_ELEV_M = 0.17 m) so stairs never dip below or clip the sidewalk.
  const yFrontR = sampleAt(-9.0, 2.5);
  const yFrontM = sampleAt(0.0, 2.5);
  const yFrontL = sampleAt(9.0, 2.5);
  const streetBaseY = Math.max(yFrontR, yFrontM, yFrontL);
  const streetY = streetBaseY + CATEDRAL_SIDEWALK_ELEV_M;
  // Real cathedral atrium sits 1.05 m above the joined sidewalk level (6 broad steps of 0.175 m).
  const floorY = streetY + CATEDRAL_ATRIUM_RISE_M;

  let minCornerY = Math.min(fallbackY, Math.min(yFrontR, yFrontM, yFrontL));
  for (const uS of [-46, -26, -12, 0, 12, 25, 38]) {
    for (const wS of [-depth, -26, -12, 0, 3]) {
      const sy = sampleAt(uS, wS);
      if (sy < minCornerY) minCornerY = sy;
    }
  }
  const buryY = minCornerY - BUILDING_BURY_DEPTH_M - 1.8;

  return { ox, oz, ux, uz, wx, wz, halfW, depth, floorY, streetY, buryY };
}

function resolveCatedralPromenadeYAtU(
  f: CatedralFrame,
  u: number,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number
): number {
  if (!sampleHeightFn && gradedGrid) {
    const lx = f.ox + f.ux * u + f.wx * 2.5;
    const lz = f.oz + f.uz * u + f.wz * 2.5;
    const gy = sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz) + CATEDRAL_SIDEWALK_ELEV_M;
    return u >= -f.halfW && u <= f.halfW + 0.4 ? Math.max(gy, f.streetY) : gy;
  }
  return f.streetY;
}

export interface CatedralPromenadeEdgeSample {
  u: number;
  /** Innermost `w >= 0` edge of Carrera 50's brick sidewalk (or 0 if already touching the facade). */
  wIn: number;
  /** Tucked overlap `w >= wIn` staying safely behind the street curb (never protruding onto asphalt). */
  wOverlap: number;
  /** Exact top-surface Y of Carrera 50's brick sidewalk at `wIn` (flush to within a few mm). */
  yOut: number;
}

const CATEDRAL_PROM_W0 = -0.35;
const CATEDRAL_PROM_PROFILE_SAMPLES = 168;

/**
 * Measures the exact inner brick sidewalk edge `(wIn, wOverlap, yOut)` of Carrera 50
 * directly from the tile's generated street sidewalk geometry (`baseGroundSidewalks`).
 * Returns `null` if no street sidewalk triangles exist near the cathedral front.
 */
export function computeCatedralPromenadeProfile(
  b: TileBuilding,
  sidewalkGeo: RawNonIndexedGeometryData | null,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): CatedralPromenadeEdgeSample[] | null {
  if (!sidewalkGeo || sidewalkGeo.positions.length < 9) return null;
  const f = resolveCatedralLasMercedesFrame(b, gradedGrid, tileSizeM);
  const pos = sidewalkGeo.positions;
  const norm = sidewalkGeo.normals;

  // Pre-filter upward-facing sidewalk top triangles overlapping the cathedral front strip.
  interface TriUW {
    u0: number; w0: number; y0: number;
    u1: number; w1: number; y1: number;
    u2: number; w2: number; y2: number;
    minU: number; maxU: number;
    minW: number; maxW: number;
  }
  const tris: TriUW[] = [];
  const uPadMin = CATEDRAL_BLOCK_U_MIN - 2.0;
  const uPadMax = CATEDRAL_BLOCK_U_MAX + 2.0;
  const wPadMin = -1.0;
  const wPadMax = 12.5;

  for (let i = 0; i < pos.length; i += 9) {
    if (norm && norm.length >= i + 9) {
      const avgNy = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
      if (avgNy < 0.5) continue;
    } else {
      const e1x = pos[i + 3] - pos[i], e1y = pos[i + 4] - pos[i + 1], e1z = pos[i + 5] - pos[i + 2];
      const e2x = pos[i + 6] - pos[i], e2y = pos[i + 7] - pos[i + 1], e2z = pos[i + 8] - pos[i + 2];
      const ny = e1z * e2x - e1x * e2z;
      const len = Math.hypot(e1y * e2z - e1z * e2y, ny, e1x * e2y - e1y * e2x);
      if (len < 1e-8 || Math.abs(ny) / len < 0.5) continue;
    }

    const dx0 = pos[i] - f.ox, dz0 = pos[i + 2] - f.oz;
    const dx1 = pos[i + 3] - f.ox, dz1 = pos[i + 5] - f.oz;
    const dx2 = pos[i + 6] - f.ox, dz2 = pos[i + 8] - f.oz;
    const u0 = dx0 * f.ux + dz0 * f.uz, w0 = dx0 * f.wx + dz0 * f.wz;
    const u1 = dx1 * f.ux + dz1 * f.uz, w1 = dx1 * f.wx + dz1 * f.wz;
    const u2 = dx2 * f.ux + dz2 * f.uz, w2 = dx2 * f.wx + dz2 * f.wz;

    const minU = Math.min(u0, u1, u2), maxU = Math.max(u0, u1, u2);
    if (maxU < uPadMin || minU > uPadMax) continue;
    const minW = Math.min(w0, w1, w2), maxW = Math.max(w0, w1, w2);
    if (maxW < wPadMin || minW > wPadMax) continue;

    tris.push({
      u0, w0, y0: pos[i + 1],
      u1, w1, y1: pos[i + 4],
      u2, w2, y2: pos[i + 7],
      minU, maxU, minW, maxW,
    });
  }
  if (tris.length === 0) return null;

  const span = CATEDRAL_BLOCK_U_MAX - CATEDRAL_BLOCK_U_MIN;
  const raw: Array<CatedralPromenadeEdgeSample | null> = new Array(CATEDRAL_PROM_PROFILE_SAMPLES + 1).fill(null);

  for (let s = 0; s <= CATEDRAL_PROM_PROFILE_SAMPLES; s++) {
    const u = CATEDRAL_BLOCK_U_MIN + (span * s) / CATEDRAL_PROM_PROFILE_SAMPLES;
    // Collect exact [wEnter, wExit, yEnter] intervals where the vertical line at `u` crosses a sidewalk triangle.
    const intervals: Array<{ wA: number; yA: number; wB: number; yB: number }> = [];
    for (let tIdx = 0; tIdx < tris.length; tIdx++) {
      const tr = tris[tIdx];
      if (u < tr.minU - 1e-4 || u > tr.maxU + 1e-4) continue;
      let hitCount = 0;
      let hW0 = 0, hY0 = 0, hW1 = 0, hY1 = 0;
      const edges: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
        [tr.u0, tr.w0, tr.y0, tr.u1, tr.w1, tr.y1],
        [tr.u1, tr.w1, tr.y1, tr.u2, tr.w2, tr.y2],
        [tr.u2, tr.w2, tr.y2, tr.u0, tr.w0, tr.y0],
      ];
      for (let e = 0; e < 3; e++) {
        const [ua, wa, ya, ub, wb, yb] = edges[e];
        const du = ub - ua;
        if (Math.abs(du) < 1e-6) continue;
        if ((u >= Math.min(ua, ub) - 1e-5) && (u <= Math.max(ua, ub) + 1e-5)) {
          const frac = (u - ua) / du;
          if (frac < -1e-4 || frac > 1 + 1e-4) continue;
          const fClamped = Math.max(0, Math.min(1, frac));
          const wi = wa + (wb - wa) * fClamped;
          const yi = ya + (yb - ya) * fClamped;
          if (hitCount === 0) {
            hW0 = wi; hY0 = yi; hitCount = 1;
          } else if (Math.abs(wi - hW0) > 1e-4) {
            hW1 = wi; hY1 = yi; hitCount = 2;
            break;
          }
        }
      }
      if (hitCount === 2) {
        if (hW0 <= hW1) intervals.push({ wA: hW0, yA: hY0, wB: hW1, yB: hY1 });
        else intervals.push({ wA: hW1, yA: hY1, wB: hW0, yB: hY0 });
      }
    }
    if (intervals.length === 0) continue;

    // Merge overlapping/adjacent sidewalk triangles in w to isolate Carrera 50's contiguous sidewalk band.
    intervals.sort((a, b) => a.wA - b.wA);
    const merged: Array<{ wA: number; yA: number; wB: number; yB: number }> = [];
    for (const iv of intervals) {
      if (iv.wB < 0.0 || iv.wA > 10.5) continue;
      const last = merged[merged.length - 1];
      if (last && iv.wA <= last.wB + 0.15) {
        if (iv.wB > last.wB) {
          last.wB = iv.wB;
          last.yB = iv.yB;
        }
      } else {
        merged.push({ ...iv });
      }
    }
    if (merged.length === 0) continue;

    // Pick the street-facing sidewalk band (closest to Carrera 50 inside w <= 10.5).
    const band = merged[merged.length - 1];
    // Evaluate highest upward-facing Y right at wIn (clamped >= 0).
    const wIn = Math.max(0, band.wA);
    let yIn = band.yA;
    if (band.wB > band.wA + 1e-4 && wIn > band.wA) {
      const fW = (wIn - band.wA) / (band.wB - band.wA);
      yIn = band.yA + (band.yB - band.yA) * fW;
    }
    const wOverlap =
      wIn > 0.05 ? Math.max(wIn, Math.min(band.wB - 0.25, wIn + 0.35)) : 0.0;
    raw[s] = { u, wIn, wOverlap, yOut: yIn - 0.004 };
  }

  let validCount = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i]) validCount++;
  if (validCount < 4) return null;

  // Interpolate any sparse missing samples linearly from nearest valid neighbors.
  const out: CatedralPromenadeEdgeSample[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i];
    if (cur) {
      out.push(cur);
      continue;
    }
    let prev: CatedralPromenadeEdgeSample | null = null;
    for (let j = i - 1; j >= 0; j--) if (raw[j]) { prev = raw[j]; break; }
    let next: CatedralPromenadeEdgeSample | null = null;
    for (let j = i + 1; j < raw.length; j++) if (raw[j]) { next = raw[j]; break; }
    const u = CATEDRAL_BLOCK_U_MIN + (span * i) / CATEDRAL_PROM_PROFILE_SAMPLES;
    if (prev && next) {
      const t = (u - prev.u) / Math.max(1e-6, next.u - prev.u);
      out.push({
        u,
        wIn: prev.wIn + (next.wIn - prev.wIn) * t,
        wOverlap: prev.wOverlap + (next.wOverlap - prev.wOverlap) * t,
        yOut: prev.yOut + (next.yOut - prev.yOut) * t,
      });
    } else if (prev) {
      out.push({ ...prev, u });
    } else if (next) {
      out.push({ ...next, u });
    }
  }
  return out;
}

function sampleCatedralPromenadeEdgeAtU(
  profile: ReadonlyArray<CatedralPromenadeEdgeSample>,
  u: number
): CatedralPromenadeEdgeSample {
  if (u <= profile[0].u) return profile[0];
  const last = profile[profile.length - 1];
  if (u >= last.u) return last;
  const span = last.u - profile[0].u;
  const approxIdx = Math.max(
    0,
    Math.min(profile.length - 2, Math.floor(((u - profile[0].u) / Math.max(1e-6, span)) * (profile.length - 1)))
  );
  let i = approxIdx;
  while (i > 0 && profile[i].u > u) i--;
  while (i < profile.length - 2 && profile[i + 1].u < u) i++;
  const a = profile[i];
  const b = profile[i + 1];
  const t = Math.max(0, Math.min(1, (u - a.u) / Math.max(1e-6, b.u - a.u)));
  return {
    u,
    wIn: a.wIn + (b.wIn - a.wIn) * t,
    wOverlap: a.wOverlap + (b.wOverlap - a.wOverlap) * t,
    yOut: a.yOut + (b.yOut - a.yOut) * t,
  };
}

const CATEDRAL_APRON_SEGS = 14;

/** Exact interpolated top surface Y of section 6's contoured promenade apron at any local `(u, w)`. */
function sampleCatedralApronYAtUW(
  f: CatedralFrame,
  u: number,
  w: number,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number,
  promenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): number {
  if (sampleHeightFn || !gradedGrid) return f.streetY;
  if (promenadeProfile && promenadeProfile.length >= 2) {
    const edge = sampleCatedralPromenadeEdgeAtU(promenadeProfile, u);
    const yInner = resolveCatedralPromenadeYAtU(f, u, gradedGrid, tileSizeM, sampleHeightFn);
    if (edge.wIn <= 0.05) return edge.yOut;
    const tW = Math.max(0, Math.min(1, (w - CATEDRAL_PROM_W0) / Math.max(0.05, edge.wIn - CATEDRAL_PROM_W0)));
    return yInner + (edge.yOut - yInner) * tW;
  }
  const span = CATEDRAL_BLOCK_U_MAX - CATEDRAL_BLOCK_U_MIN;
  const tRaw = ((u - CATEDRAL_BLOCK_U_MIN) / span) * CATEDRAL_APRON_SEGS;
  const i = Math.max(0, Math.min(CATEDRAL_APRON_SEGS - 1, Math.floor(tRaw)));
  const frac = Math.max(0, Math.min(1, tRaw - i));
  const u0 = CATEDRAL_BLOCK_U_MIN + (span * i) / CATEDRAL_APRON_SEGS;
  const u1 = CATEDRAL_BLOCK_U_MIN + (span * (i + 1)) / CATEDRAL_APRON_SEGS;
  const y0 = resolveCatedralPromenadeYAtU(f, u0, gradedGrid, tileSizeM, sampleHeightFn);
  const y1 = resolveCatedralPromenadeYAtU(f, u1, gradedGrid, tileSizeM, sampleHeightFn);
  return y0 + (y1 - y0) * frac;
}

/** Total right-side steps needed so the final riser reaches the sloped promenade flush (<= stepRise). */
function resolveCatedralSideStepsCount(
  f: CatedralFrame,
  stepRise: number,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number,
  promenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): { count: number; bottomYRel: number } {
  let count = CATEDRAL_NUM_STEPS;
  const sideMidW = (CATEDRAL_SIDE_STEPS_W0 + CATEDRAL_SIDE_STEPS_W1) * 0.5;
  if (!sampleHeightFn && gradedGrid) {
    while (count < 12) {
      const nextU = CATEDRAL_SIDE_STEPS_U1 - count * CATEDRAL_STEP_DEPTH;
      const apronRel =
        sampleCatedralApronYAtUW(f, nextU, sideMidW, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile) - f.floorY;
      if (-count * stepRise > apronRel + 0.04) {
        count++;
      } else {
        break;
      }
    }
  }
  const endU = CATEDRAL_SIDE_STEPS_U1 - count * CATEDRAL_STEP_DEPTH;
  const bottomYRel = Math.min(
    f.streetY - f.floorY,
    sampleCatedralApronYAtUW(f, endU, sideMidW, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile) - f.floorY
  );
  return { count, bottomYRel };
}

/**
 * Emits the detailed neoclassical Catedral Nuestra Señora de las Mercedes
 * plus its photo-referenced Parque Principal flanking block (left & right).
 */
function emitCathedralMonument(
  f: CatedralFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number,
  promenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): void {
  const hw = f.halfW; // ~11.21 m
  const depth = f.depth; // ~55.87 m
  const buryRel = f.buryY - f.floorY;
  const streetRel = f.streetY - f.floorY;

  // --- 1. Cathedral Atrium Benches, Handrail, Sloped Ramp Masonry Wall & Double Balustrades ---
  // Floor, front/side steps, upper storefront sidewalk, and sloped ramp deck are emitted by
  // `buildCatedralLasMercedesSidewalkGeometryData` into the shared `groundSidewalks` layer so they
  // render with the exact same sidewalk cobble texture as the rest of the streets.
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const nFront = toWorldDir(f, 0, 0, 1);

  const emitSpanWall = (
    uA: number, wA: number,
    uB: number, wB: number,
    yBotA: number, yTopA: number,
    yBotB: number, yTopB: number,
    outwardSign: 1 | -1,
    uvU0: number, uvV0: number, uvU1: number, uvV1: number,
    col: RGB,
    aoBot = 1,
    aoTop = 1
  ): void => {
    const du = uB - uA;
    const dw = wB - wA;
    const len = Math.hypot(du, dw) || 1;
    const n = toWorldDir(f, (-dw / len) * outwardSign, 0, (du / len) * outwardSign);
    pushArchQuad(
      trimBuf,
      toWorld(f, uA, yBotA, wA),
      toWorld(f, uB, yBotB, wB),
      toWorld(f, uB, yTopB, wB),
      toWorld(f, uA, yTopA, wA),
      n,
      uvU0, uvV0, uvU1, uvV1,
      col,
      aoBot,
      aoTop
    );
  };

  const emitSpanTop = (
    uA: number, wA0: number, wA1: number, yA: number,
    uB: number, wB0: number, wB1: number, yB: number,
    col: RGB,
    nFace: Vec3 = nUp,
    uvU1 = 1,
    uvV1 = 1
  ): void => {
    pushArchQuad(
      trimBuf,
      toWorld(f, uA, yA, wA0),
      toWorld(f, uB, yB, wB0),
      toWorld(f, uB, yB, wB1),
      toWorld(f, uA, yA, wA1),
      nFace,
      0, 0, uvU1, uvV1,
      col
    );
  };

  // Slim black steel handrail bordering the right-side steps beside Mundo Oral,
  // grounded solidly to the actual sloped promenade surface at the base of the steps.
  const sideStepRise = Math.max(0.14, -streetRel / CATEDRAL_NUM_STEPS);
  const sideStepsInfo = resolveCatedralSideStepsCount(f, sideStepRise, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile);
  const sideRailU0 = CATEDRAL_SIDE_STEPS_U1 - sideStepsInfo.count * CATEDRAL_STEP_DEPTH;
  const sideRailBotY = sideStepsInfo.bottomYRel;
  emitBox(trimBuf, f, sideRailU0 - 0.04, sideRailU0 + 0.04, sideRailBotY - 0.08, sideRailBotY + 0.85, 0.30, 0.38, C_COL_IRON);
  emitBox(trimBuf, f, CATEDRAL_SIDE_STEPS_U1 - 0.04, CATEDRAL_SIDE_STEPS_U1 + 0.04, 0.0, 0.85, 0.30, 0.38, C_COL_IRON);
  pushArchQuad(
    trimBuf,
    toWorld(f, sideRailU0, sideRailBotY + 0.80, 0.38),
    toWorld(f, CATEDRAL_SIDE_STEPS_U1, 0.80, 0.38),
    toWorld(f, CATEDRAL_SIDE_STEPS_U1, 0.86, 0.38),
    toWorld(f, sideRailU0, sideRailBotY + 0.86, 0.38),
    nFront,
    0, 0, 1, 1,
    C_COL_IRON
  );

  // 4 sculpted T-profile stone pedestal benches shifted outward to stay along the extended atrium edge
  for (const bu of CATEDRAL_BENCH_U_CENTERS) {
    const edgeW = sampleCatedralAtriumFrontW(bu);
    emitStoneBench(
      trimBuf,
      f,
      bu,
      CATEDRAL_BENCH_HALF_U,
      0.0,
      0.44,
      edgeW - CATEDRAL_BENCH_BACK_OFFSET_W0,
      edgeW - CATEDRAL_BENCH_BACK_OFFSET_W1,
      C_BALUSTER,
      C_STEP_STONE
    );
  }

  // --- Long Double-Balustrade Sloped Ramp (`u in [-25.0, -10.2]`) shifted outward & grounded flush ---
  const rampU0 = CATEDRAL_RAMP_U0;
  const rampU1 = CATEDRAL_RAMP_U1;
  const rampPromYAt = (u: number, w: number): number =>
    sampleCatedralApronYAtUW(f, u, w, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile) - f.floorY;
  const rampDropY = rampPromYAt(rampU0, sampleCatedralRampW1(rampU0));
  const rampLen = rampU1 - rampU0;
  const rampYAt = (u: number): number => rampDropY + (0.0 - rampDropY) * ((u - rampU0) / rampLen);
  const railH = CATEDRAL_RAMP_RAIL_H;
  const rampSpans: Array<{ u0: number; u1: number }> = [];
  for (let i = 0; i < CATEDRAL_RAMP_CURVE_SEGMENTS; i++) {
    rampSpans.push({
      u0: rampU0 + (rampLen * i) / CATEDRAL_RAMP_CURVE_SEGMENTS,
      u1: rampU0 + (rampLen * (i + 1)) / CATEDRAL_RAMP_CURVE_SEGMENTS,
    });
  }

  for (const span of rampSpans) {
    const uA = span.u0;
    const uB = span.u1;
    const yA = rampYAt(uA);
    const yB = rampYAt(uB);
    const wA0 = sampleCatedralRampW0(uA);
    const wA1 = sampleCatedralRampW1(uA);
    const wB0 = sampleCatedralRampW0(uB);
    const wB1 = sampleCatedralRampW1(uB);
    const promA = rampPromYAt(uA, wA1);
    const promB = rampPromYAt(uB, wB1);
    const segLen = uB - uA;
    const nTopSlope = toWorldDir(f, -(yB - yA), segLen, 0);
    const nCurbSlope = toWorldDir(f, -(promB - promA), segLen, 0);

    // Continuous front split-face gray concrete block retaining wall buried solidly to buryRel
    emitSpanWall(uA, wA1, uB, wB1, buryRel, yA, buryRel, yB, 1, 0, 0, segLen * 0.35, 1.0, C_BLOCK_GRAY, 0.80, 1.0);
    // Cream curb apron following the actual sloped promenade ground level (no floating blade)
    emitSpanTop(uA, wA1, wA1 + 0.22, promA + 0.03, uB, wB1, wB1 + 0.22, promB + 0.03, C_CURB_CREAM, nCurbSlope);
    emitSpanWall(uA, wA1 + 0.22, uB, wB1 + 0.22, buryRel, promA + 0.03, buryRel, promB + 0.03, 1, 0, 0, 1, 1, C_CURB_CREAM);

    // Rear vertical masonry wall (facing upper storefront sidewalk, inset slightly to avoid Z-fighting)
    emitSpanWall(uA, wA0, uB, wB0, buryRel, yA, buryRel, yB, -1, 0, 0, segLen * 0.35, 1.0, C_BLOCK_GRAY);

    // DOUBLE turned stone balustrades along both `w0(u)` and `w1(u)`
    for (const isOuter of [false, true] as const) {
      const rwA = isOuter ? wA1 : wA0;
      const rwB = isOuter ? wB1 : wB0;
      const outSign: 1 | -1 = isOuter ? 1 : -1;
      const capOff = isOuter ? 0.13 : -0.13;

      // Molded bottom curb rail along the ramp slope
      emitSpanWall(uA, rwA, uB, rwB, yA, yA + 0.14, yB, yB + 0.14, outSign, 0, 0, 2.0, 0.2, C_STEP_STONE);
      // Molded top handrail coping along the ramp slope (side + top cap)
      emitSpanWall(uA, rwA + capOff, uB, rwB + capOff, yA + railH - 0.13, yA + railH, yB + railH - 0.13, yB + railH, outSign, 0, 0, 2.0, 0.2, C_STEP_STONE);
      emitSpanTop(uA, rwA - 0.14, rwA + 0.14, yA + railH, uB, rwB - 0.14, rwB + 0.14, yB + railH, C_BALUSTER, nTopSlope, 2.0, 0.2);
    }
  }

  // Turned vase-shaped stone balusters evenly spaced along the continuous curved rail centerlines
  const totalBalusters = 24;
  const balU0 = rampU0 + 0.35;
  const balU1 = rampU1 - 0.35;
  for (let i = 0; i < totalBalusters; i++) {
    const bu = balU0 + ((balU1 - balU0) * (i + 0.5)) / totalBalusters;
    if (Math.abs(bu - CATEDRAL_RAMP_MID_U) < 0.32) continue;
    const by = rampYAt(bu);
    emitTurnedBaluster(trimBuf, f, bu, by + 0.12, by + railH - 0.13, sampleCatedralRampW0(bu), C_CURB_CREAM, 0.082);
    emitTurnedBaluster(trimBuf, f, bu, by + 0.12, by + railH - 0.13, sampleCatedralRampW1(bu), C_CURB_CREAM, 0.082);
  }

  // Running-bond coursed masonry joints across the curved front retaining wall
  const courseH = 0.20;
  const courseBaseY = Math.min(streetRel, rampDropY);
  const numCourses = Math.min(10, Math.ceil(-courseBaseY / courseH));
  for (let ci = 0; ci < numCourses; ci++) {
    const yCourse = courseBaseY + (ci + 1) * courseH;
    const tStart = Math.max(0, (yCourse - rampDropY) / Math.max(0.01, -rampDropY));
    if (tStart < 0.96) {
      const cuStart = rampU0 + rampLen * tStart;
      for (const span of rampSpans) {
        const ca = Math.max(cuStart + 0.04, span.u0);
        const cb = Math.min(rampU1 - 0.04, span.u1);
        if (cb <= ca + 0.05) continue;
        emitSpanWall(
          ca, sampleCatedralRampW1(ca) + 0.015,
          cb, sampleCatedralRampW1(cb) + 0.015,
          yCourse - 0.016, yCourse + 0.016,
          yCourse - 0.016, yCourse + 0.016,
          1, 0, 0, 1, 1,
          C_BLOCK_MORTAR
        );
      }
    }
    const stagger = (ci % 2) * 0.28;
    const yBotC = courseBaseY + ci * courseH + 0.016;
    for (let u = rampU0 + 0.55 + stagger; u < rampU1 - 0.18; u += 0.56) {
      const wallTopAtU = rampYAt(u);
      const yTopC = Math.min(wallTopAtU - 0.02, yCourse - 0.016);
      if (yTopC > yBotC + 0.03) {
        const wL = sampleCatedralRampW1(u - 0.014) + 0.015;
        const wR = sampleCatedralRampW1(u + 0.014) + 0.015;
        emitSpanWall(u - 0.014, wL, u + 0.014, wR, yBotC, yTopC, yBotC, yTopC, 1, 0, 0, 1, 1, C_BLOCK_MORTAR);
      }
    }
  }

  // Solid closed end-caps at BOTH bottom (u = -25.0) and top (u = -10.2) down to buryRel
  emitBox(
    trimBuf,
    f,
    rampU0 - 0.02,
    rampU0 + 0.12,
    buryRel,
    rampDropY,
    sampleCatedralRampW0(rampU0),
    sampleCatedralRampW1(rampU0) + 0.22,
    C_BLOCK_GRAY
  );
  emitBox(
    trimBuf,
    f,
    rampU1 - 0.14,
    rampU1 + 0.12,
    buryRel,
    0.0,
    sampleCatedralRampW0(rampU1),
    sampleCatedralRampW1(rampU1) + 0.22,
    C_BLOCK_GRAY
  );

  // Bottom, mid-curve, and top chamfered stone piers anchored solidly down to buryRel
  for (const pu of [rampU0, CATEDRAL_RAMP_MID_U, rampU1] as const) {
    const py = rampYAt(pu);
    for (const wRail of [sampleCatedralRampW0(pu), sampleCatedralRampW1(pu)] as const) {
      emitBox(trimBuf, f, pu - 0.19, pu + 0.19, buryRel, py + railH + 0.14, wRail - 0.18, wRail + 0.18, C_STEP_STONE);
    }
  }

  // --- 2. Neoclassical Front Facade Body (width 22.42 m, height 13.0 m to main cornice) ---
  // Main front wall slab (depth 3.4 m behind w = 0)
  emitBox(wallsBuf, f, -hw, hw, buryRel, 12.1, -3.4, 0.0, C_CREAM_WALL, { aoBot: 0.88, aoTop: 1.0 });

  // Signature burgundy/reddish-brown marble plinth (zócalo) wrapping lower 2.25 m of front facade
  // (split around the 3 doorway openings)
  for (const [pu0, pu1] of [
    [-hw - 0.12, -8.85],
    [-5.65, -2.0],
    [2.0, 5.65],
    [8.85, hw + 0.12],
  ] as const) {
    emitBox(trimBuf, f, pu0, pu1, buryRel, 2.25, -0.1, 0.12, C_MARBLE_PLINTH, { aoBot: 0.84 });
    emitFrontPanel(trimBuf, f, pu0, pu1, 0.0, 0.36, 0.13, C_MARBLE_DARK);
    // Crisp projecting ochre marble plinth cap molding
    emitBox(trimBuf, f, pu0, pu1, 2.25, 2.38, -0.05, 0.20, C_OCHRE_TRIM);
  }

  // Mid-height horizontal belt course (separating lower portal bay from upper clerestory bay)
  emitBox(trimBuf, f, -hw - 0.28, hw + 0.28, 6.75, 7.22, -0.2, 0.38, C_OCHRE_TRIM);
  emitBox(trimBuf, f, -hw - 0.18, hw + 0.18, 6.52, 6.75, -0.1, 0.24, C_OCHRE_DARK);

  // Prominent continuous main entablature & projecting cornice (y = 11.45 .. 13.0)
  emitBox(trimBuf, f, -hw - 0.16, hw + 0.16, 11.42, 11.82, -3.5, 0.28, C_OCHRE_DARK);
  emitBox(trimBuf, f, -hw - 0.12, hw + 0.12, 11.82, 12.42, -3.5, 0.30, C_OCHRE_TRIM);
  emitBox(trimBuf, f, -hw - 0.45, hw + 0.45, 12.42, 12.92, -3.65, 0.68, C_OCHRE_TRIM);
  emitBox(trimBuf, f, -hw - 0.30, hw + 0.30, 12.92, 13.12, -3.55, 0.50, C_CREAM_WALL_SHADE);

  // Rhythmic square ochre frieze coffers & dentils beneath main cornice (clearly seen in image_bd4deec9.png)
  for (let i = -18; i <= 18; i++) {
    const du = i * 0.60;
    if (Math.abs(du) > hw - 0.3) continue;
    emitBox(trimBuf, f, du - 0.14, du + 0.14, 12.24, 12.42, 0.28, 0.44, C_BALUSTER, { top: false });
    if (i % 2 === 0 && Math.abs(du) < hw - 0.8) {
      emitFrontPanel(trimBuf, f, du - 0.20, du + 0.20, 11.90, 12.20, 0.315, C_OCHRE_DARK);
      emitFrontPanel(trimBuf, f, du - 0.11, du + 0.11, 11.97, 12.13, 0.325, C_BALUSTER);
    }
  }

  // Paired/single neoclassical pilasters across lower & upper facade dividing the 3 bays
  for (const pu of [-hw + 0.55, -9.95, -4.15, -3.25, 3.25, 4.15, 9.95, hw - 0.55]) {
    const wProj = Math.abs(pu) > 10.2 ? 0.34 : 0.30;
    // Lower shaft + Attic base + capital
    emitBox(trimBuf, f, pu - 0.34, pu + 0.34, 0.0, 0.45, -0.05, wProj + 0.08, C_MARBLE_DARK);
    emitBox(trimBuf, f, pu - 0.27, pu + 0.27, 0.45, 6.25, -0.05, wProj, C_OCHRE_TRIM);
    emitBox(trimBuf, f, pu - 0.36, pu + 0.36, 6.25, 6.55, -0.05, wProj + 0.10, C_OCHRE_DARK);
    // Upper shaft + capital
    emitBox(trimBuf, f, pu - 0.26, pu + 0.26, 7.22, 11.12, -0.05, wProj - 0.02, C_OCHRE_TRIM);
    emitBox(trimBuf, f, pu - 0.35, pu + 0.35, 11.12, 11.42, -0.05, wProj + 0.08, C_OCHRE_DARK);
  }

  // --- 3. Three Grand Front Portals (rusticated central doorway + 2 arched side doors) ---
  // Central rectangular portal (u in [-2.0, +2.0], height 5.95 m) with alternating ashlar jambs
  emitBox(trimBuf, f, -2.42, 2.42, 0.0, 6.32, -0.1, 0.18, C_OCHRE_TRIM);
  emitRusticatedJamb(trimBuf, f, -2.26, 0.32, 0.2, 5.95, 0.0, 9, C_OCHRE_TRIM, C_OCHRE_DARK);
  emitRusticatedJamb(trimBuf, f, 2.26, 0.32, 0.2, 5.95, 0.0, 9, C_OCHRE_TRIM, C_OCHRE_DARK);
  emitBox(trimBuf, f, -2.68, 2.68, 6.08, 6.46, -0.1, 0.40, C_OCHRE_DARK);
  emitBox(trimBuf, f, -2.78, 2.78, 6.42, 6.56, -0.08, 0.48, C_OCHRE_TRIM);
  // Carved mahogany double doors with raised coffer panels
  emitFrontPanel(trimBuf, f, -1.96, 1.96, 0.0, 5.75, 0.25, C_WOOD_DOOR);
  emitFrontPanel(trimBuf, f, -0.055, 0.055, 0.0, 5.75, 0.268, C_WOOD_DARK);
  for (const py of [1.45, 2.95, 4.35]) {
    emitFrontPanel(trimBuf, f, -1.92, 1.92, py - 0.06, py + 0.06, 0.268, C_WOOD_DARK);
  }
  for (const sgn of [-1, 1] as const) {
    for (const [py0, py1] of [
      [0.32, 1.25],
      [1.68, 2.72],
      [3.18, 4.12],
      [4.56, 5.52],
    ] as const) {
      const pu0 = sgn > 0 ? 0.30 : -1.66;
      const pu1 = sgn > 0 ? 1.66 : -0.30;
      emitFrontPanel(trimBuf, f, pu0, pu1, py0, py1, 0.262, C_WOOD_DARK);
      emitFrontPanel(trimBuf, f, pu0 + 0.14, pu1 - 0.14, py0 + 0.14, py1 - 0.14, 0.266, C_WOOD_DOOR);
    }
  }

  // Left & Right Arched Side Portals (u = ±7.25) with keystone + bracketed entablature hood
  for (const sgn of [-1, 1] as const) {
    const cu = sgn * 7.25;
    // Molded frame surround + projecting cornice hood on twin corbel brackets
    emitBox(trimBuf, f, cu - 2.02, cu + 2.02, 0.0, 5.65, -0.1, 0.22, C_OCHRE_TRIM);
    emitBox(trimBuf, f, cu - 2.28, cu + 2.28, 5.55, 5.88, -0.1, 0.42, C_OCHRE_DARK);
    emitBox(trimBuf, f, cu - 2.38, cu + 2.38, 5.86, 6.00, -0.06, 0.48, C_OCHRE_TRIM);
    for (const bs of [-1, 1] as const) {
      emitBox(trimBuf, f, cu + bs * 1.98 - 0.14, cu + bs * 1.98 + 0.14, 5.15, 5.55, 0.12, 0.38, C_OCHRE_DARK);
    }
    // Wooden carved double doors below spring line
    emitFrontPanel(trimBuf, f, cu - 1.56, cu + 1.56, 0.0, 3.45, 0.235, C_WOOD_DOOR);
    emitFrontPanel(trimBuf, f, cu - 0.05, cu + 0.05, 0.0, 3.45, 0.255, C_WOOD_DARK);
    for (const ls of [-1, 1] as const) {
      const pu0 = cu + (ls > 0 ? 0.22 : -1.32);
      const pu1 = cu + (ls > 0 ? 1.32 : -0.22);
      emitFrontPanel(trimBuf, f, pu0, pu1, 0.35, 1.55, 0.248, C_WOOD_DARK);
      emitFrontPanel(trimBuf, f, pu0, pu1, 1.85, 3.15, 0.248, C_WOOD_DARK);
      emitFrontPanel(trimBuf, f, pu0 + 0.12, pu1 - 0.12, 0.47, 1.43, 0.252, C_WOOD_DOOR);
      emitFrontPanel(trimBuf, f, pu0 + 0.12, pu1 - 0.12, 1.97, 3.03, 0.252, C_WOOD_DOOR);
    }
    // Semicircular arch surround + keystone + wood fanlight transom
    emitFrontArch(trimBuf, f, cu, 3.45, 1.72, 1.72, 0.228, C_OCHRE_DARK, 8);
    emitFrontArch(trimBuf, f, cu, 3.45, 1.52, 1.52, 0.245, C_WOOD_DOOR, 8);
    emitFrontArch(trimBuf, f, cu, 3.45, 1.12, 1.12, 0.258, C_WOOD_DARK, 7);
    emitBox(trimBuf, f, cu - 0.16, cu + 0.16, 4.92, 5.42, 0.18, 0.38, C_OCHRE_TRIM);
  }

  // Right-bay hanging vertical Jubileo 2025 banner (clearly visible in image_bd4deec9.png & image_6bbc0a91.png)
  emitHangingBanner(
    trimBuf,
    f,
    -10.12,
    0.88,
    5.65,
    10.45,
    0.16,
    C_BANNER_CREAM,
    C_BANNER_GREEN,
    C_BANNER_GOLD,
    C_COL_IRON
  );

  // --- 4. Three Upper-Story Arched Lattice Clerestory Windows directly above the portals ---
  for (const cu of [-7.25, 0.0, 7.25]) {
    emitArchedLatticeWindow(
      trimBuf,
      f,
      cu,
      cu === 0 ? 1.05 : 0.96,
      8.15,
      10.45,
      0.0,
      C_OCHRE_TRIM,
      C_OCHRE_DARK,
      C_GLASS_DARK,
      C_BALUSTER
    );
  }

  // --- 5. Upper Balustrade Roof Parapet, Piers, Scroll Volutes & Classical Urn Finials ---
  for (const sgn of [-1, 1] as const) {
    const uInner = sgn * 4.45;
    const uOuter = sgn * (hw - 0.65);
    const minB = Math.min(uInner, uOuter);
    const maxB = Math.max(uInner, uOuter);
    emitBalustradeRun(trimBuf, f, minB, maxB, 13.12, 14.32, -0.18, C_OCHRE_TRIM, 9);
    // Corner & mid-bay piers + urn finials (exact match to photos 1 & 2)
    for (const pu of [sgn * (hw - 0.55), sgn * 7.25]) {
      emitBox(trimBuf, f, pu - 0.42, pu + 0.42, 13.12, 14.52, -0.58, 0.18, C_OCHRE_TRIM);
      emitUrnFinial(trimBuf, f, pu, 14.52, -0.20, 0.92);
    }
    // Side balustrade returning slightly along the flank
    emitBox(trimBuf, f, sgn * (hw - 0.15), sgn * (hw + 0.15), 13.12, 14.15, -3.55, -0.45, C_OCHRE_TRIM);
    // Stepped scroll volute transitioning up from parapet to the square tower base
    emitBox(trimBuf, f, sgn * 4.25, sgn * 5.25, 13.12, 14.85, -1.65, -0.25, C_OCHRE_TRIM);
    emitBox(trimBuf, f, sgn * 4.05, sgn * 4.65, 14.85, 15.85, -1.65, -0.25, C_BALUSTER);
  }

  // --- 6. Stepped 3-Tier Central Belfry Tower + Octagonal Crimson Dome + Lantern + Cross ---
  const tCenterW = -4.25;

  // TIER 1: Square lower tower stage (y = 13.0 .. 22.8 m, 8.6 m × 8.2 m)
  emitBox(wallsBuf, f, -4.3, 4.3, 12.6, 22.0, tCenterW - 4.1, tCenterW + 4.1, C_CREAM_WALL);
  // Corner pilasters on Tier 1
  for (const su of [-1, 1] as const) {
    for (const sw of [-1, 1] as const) {
      emitBox(
        trimBuf,
        f,
        su * 4.05 - 0.45,
        su * 4.05 + 0.45,
        13.1,
        21.95,
        tCenterW + sw * 3.85 - 0.45,
        tCenterW + sw * 3.85 + 0.45,
        C_OCHRE_TRIM
      );
    }
  }
  // Projecting square entablature / cornice atop Tier 1
  emitBox(trimBuf, f, -4.55, 4.55, 21.85, 22.30, tCenterW - 4.35, tCenterW + 4.35, C_OCHRE_DARK);
  emitBox(trimBuf, f, -4.85, 4.85, 22.30, 22.90, tCenterW - 4.65, tCenterW + 4.65, C_OCHRE_TRIM);
  emitBox(trimBuf, f, -4.45, 4.45, 22.90, 23.15, tCenterW - 4.25, tCenterW + 4.25, C_CREAM_WALL_SHADE);

  // Tier 1 front louvered tall window + 2 flanking arched niches with small statues
  const t1FrontW = tCenterW + 4.12;
  emitBox(trimBuf, f, -1.25, 1.25, 15.65, 20.15, t1FrontW - 0.08, t1FrontW + 0.22, C_OCHRE_TRIM);
  emitFrontPanel(trimBuf, f, -0.96, 0.96, 15.88, 19.72, t1FrontW + 0.235, C_LOUVER);
  emitFrontArch(trimBuf, f, 0, 19.72, 0.96, 0.35, t1FrontW + 0.235, C_LOUVER, 6);
  for (let ly = 16.25; ly <= 19.45; ly += 0.45) {
    emitFrontPanel(trimBuf, f, -0.92, 0.92, ly, ly + 0.14, t1FrontW + 0.25, C_LOUVER_DARK);
  }
  for (const sgn of [-1, 1] as const) {
    const nu = sgn * 2.58;
    emitBox(trimBuf, f, nu - 0.56, nu + 0.56, 16.05, 18.85, t1FrontW - 0.05, t1FrontW + 0.18, C_OCHRE_DARK);
    emitFrontPanel(trimBuf, f, nu - 0.38, nu + 0.38, 16.22, 18.55, t1FrontW + 0.19, C_GLASS_DARK);
    emitFrontArch(trimBuf, f, nu, 18.55, 0.38, 0.28, t1FrontW + 0.19, C_GLASS_DARK, 5);
    // Stylized statue silhouette inside niche
    emitBox(trimBuf, f, nu - 0.16, nu + 0.16, 16.30, 17.65, t1FrontW + 0.20, t1FrontW + 0.36, C_STATUE);
    emitBox(trimBuf, f, nu - 0.11, nu + 0.11, 17.65, 17.95, t1FrontW + 0.21, t1FrontW + 0.35, C_STATUE);
  }
  // Tier 1 side louvered windows (+u, -u)
  for (const sgn of [-1, 1] as const) {
    const su = sgn * 4.32;
    emitBox(trimBuf, f, su - 0.18, su + 0.18, 15.85, 19.75, tCenterW - 1.12, tCenterW + 1.12, C_OCHRE_TRIM);
    emitBox(trimBuf, f, su - 0.22, su + 0.22, 16.05, 19.52, tCenterW - 0.88, tCenterW + 0.88, C_LOUVER);
  }

  // TIER 2: Octagonal / chamfered belfry stage (y = 23.15 .. 31.2 m, radius 3.92 m)
  emitOctagonalDrum(wallsBuf, f, 0, tCenterW, 3.92, 3.88, 23.15, 30.35, C_CREAM_WALL, C_CREAM_WALL_SHADE);
  // Engaged paired classical columns around the 8 octagonal vertices
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const cu = Math.cos(ang) * 4.02;
    const cw = tCenterW + Math.sin(ang) * 4.02;
    emitBox(trimBuf, f, cu - 0.26, cu + 0.26, 23.15, 23.62, cw - 0.26, cw + 0.26, C_OCHRE_DARK);
    emitBox(trimBuf, f, cu - 0.19, cu + 0.19, 23.62, 29.75, cw - 0.19, cw + 0.19, C_OCHRE_TRIM);
    emitBox(trimBuf, f, cu - 0.28, cu + 0.28, 29.75, 30.35, cw - 0.28, cw + 0.28, C_OCHRE_DARK);
  }
  // Cardinal louvered arched belfry openings on all 4 main faces
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2;
    const du = Math.cos(ang);
    const dw = Math.sin(ang);
    const pu = du * 3.66;
    const pw = tCenterW + dw * 3.66;
    const n = toWorldDir(f, du, 0, dw);
    const tu = -dw;
    const tw = du;
    // Frame
    emitBox(
      trimBuf,
      f,
      pu - Math.abs(tu) * 1.1 - Math.abs(du) * 0.18,
      pu + Math.abs(tu) * 1.1 + Math.abs(du) * 0.18,
      24.3,
      28.85,
      pw - Math.abs(tw) * 1.1 - Math.abs(dw) * 0.18,
      pw + Math.abs(tw) * 1.1 + Math.abs(dw) * 0.18,
      C_OCHRE_TRIM
    );
    // Louvered dark panel proud of face
    const p0 = toWorld(f, pu + du * 0.20 - tu * 0.85, 24.55, pw + dw * 0.20 - tw * 0.85);
    const p1 = toWorld(f, pu + du * 0.20 + tu * 0.85, 24.55, pw + dw * 0.20 + tw * 0.85);
    const p2 = toWorld(f, pu + du * 0.20 + tu * 0.85, 28.45, pw + dw * 0.20 + tw * 0.85);
    const p3 = toWorld(f, pu + du * 0.20 - tu * 0.85, 28.45, pw + dw * 0.20 - tw * 0.85);
    pushArchQuad(trimBuf, p0, p1, p2, p3, n, 0, 0, 1, 1, C_LOUVER);
    // Horizontal louver slats
    for (let ly = 24.95; ly <= 28.15; ly += 0.52) {
      const s0 = toWorld(f, pu + du * 0.22 - tu * 0.82, ly, pw + dw * 0.22 - tw * 0.82);
      const s1 = toWorld(f, pu + du * 0.22 + tu * 0.82, ly, pw + dw * 0.22 + tw * 0.82);
      const s2 = toWorld(f, pu + du * 0.22 + tu * 0.82, ly + 0.16, pw + dw * 0.22 + tw * 0.82);
      const s3 = toWorld(f, pu + du * 0.22 - tu * 0.82, ly + 0.16, pw + dw * 0.22 - tw * 0.82);
      pushArchQuad(trimBuf, s0, s1, s2, s3, n, 0, 0, 1, 1, C_LOUVER_DARK);
    }
  }
  // Projecting octagonal cornice atop Tier 2
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 4.10, 4.38, 30.35, 30.92, C_OCHRE_TRIM, C_OCHRE_DARK, true);
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 4.38, 3.62, 30.92, 31.32, C_OCHRE_DARK, C_OCHRE_TRIM, true);

  // TIER 3: Octagonal clock stage (y = 31.32 .. 38.2 m, radius 3.45 m)
  emitOctagonalDrum(wallsBuf, f, 0, tCenterW, 3.48, 3.42, 31.32, 37.55, C_CREAM_WALL, C_CREAM_WALL_SHADE);
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const cu = Math.cos(ang) * 3.55;
    const cw = tCenterW + Math.sin(ang) * 3.55;
    emitBox(trimBuf, f, cu - 0.18, cu + 0.18, 31.32, 37.55, cw - 0.18, cw + 0.18, C_OCHRE_TRIM);
  }
  // 4 round clock dials + lower louvered vent on cardinal faces
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2;
    const du = Math.cos(ang);
    const dw = Math.sin(ang);
    const tu = -dw;
    const tw = du;
    const faceR = 3.24;
    // Clock rim, crisp white dial, cardinal ticks & hands via shared kit
    emitClockDial(
      trimBuf,
      f,
      du * faceR,
      35.85,
      tCenterW + dw * faceR,
      0.78,
      du,
      dw,
      C_CLOCK_RIM,
      C_CLOCK_DIAL,
      C_GLASS_DARK
    );
    const n = toWorldDir(f, du, 0, dw);
    // Small louvered vent directly beneath each clock dial
    const vp0 = toWorld(f, du * (faceR + 0.03) - tu * 0.48, 32.55, tCenterW + dw * (faceR + 0.03) - tw * 0.48);
    const vp1 = toWorld(f, du * (faceR + 0.03) + tu * 0.48, 32.55, tCenterW + dw * (faceR + 0.03) + tw * 0.48);
    const vp2 = toWorld(f, du * (faceR + 0.03) + tu * 0.48, 34.25, tCenterW + dw * (faceR + 0.03) + tw * 0.48);
    const vp3 = toWorld(f, du * (faceR + 0.03) - tu * 0.48, 34.25, tCenterW + dw * (faceR + 0.03) - tw * 0.48);
    pushArchQuad(trimBuf, vp0, vp1, vp2, vp3, n, 0, 0, 1, 1, C_LOUVER);
  }
  // 4 round oculus vents on the diagonal faces of Tier 3 (visible in photos 1 & 3)
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const du = Math.cos(ang);
    const dw = Math.sin(ang);
    const faceR = 3.24;
    emitOrientedDisc(trimBuf, f, du * faceR, 35.85, tCenterW + dw * faceR, 0.72, du, dw, C_CLOCK_RIM, 8);
    emitOrientedDisc(trimBuf, f, du * (faceR + 0.04), 35.85, tCenterW + dw * (faceR + 0.04), 0.50, du, dw, C_GLASS_DARK, 8);
  }
  // Top octagonal cornice of Tier 3
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 3.55, 3.92, 37.55, 38.08, C_OCHRE_TRIM, C_OCHRE_DARK, true);
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 3.92, 3.60, 38.08, 38.45, C_OCHRE_DARK, C_OCHRE_TRIM, true);

  // --- 7. Deep Crimson-Red Octagonal Dome (Cupola), Cream Lantern & Latin Cross ---
  const domeRings: ReadonlyArray<readonly [number, number]> = [
    [38.45, 3.55],
    [39.95, 3.18],
    [41.55, 2.58],
    [43.10, 1.85],
    [44.25, 1.28],
  ];
  for (let r = 0; r < domeRings.length - 1; r++) {
    emitOctagonalDrum(
      trimBuf,
      f,
      0,
      tCenterW,
      domeRings[r][1],
      domeRings[r + 1][1],
      domeRings[r][0],
      domeRings[r + 1][0],
      C_DOME_RED,
      C_DOME_RED_DARK,
      r === domeRings.length - 2
    );
  }
  // Raised dark ribs tracing the 8 ridges of the crimson cupola
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    for (let r = 0; r < domeRings.length - 1; r++) {
      const rr0 = domeRings[r][1] + 0.04;
      const rr1 = domeRings[r + 1][1] + 0.04;
      const midR = (rr0 + rr1) * 0.5;
      const midY = (domeRings[r][0] + domeRings[r + 1][0]) * 0.5;
      emitBox(
        trimBuf,
        f,
        ca * midR - 0.08,
        ca * midR + 0.08,
        midY - 0.52,
        midY + 0.52,
        tCenterW + sa * midR - 0.08,
        tCenterW + sa * midR + 0.08,
        C_DOME_RIB
      );
    }
  }
  // Octagonal cream lantern (y = 44.25 .. 46.85) with dark arched openings
  emitOctagonalDrum(wallsBuf, f, 0, tCenterW, 1.32, 1.30, 44.25, 46.45, C_CREAM_WALL, C_CREAM_WALL_SHADE);
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2;
    const du = Math.cos(ang);
    const dw = Math.sin(ang);
    emitOrientedDisc(trimBuf, f, du * 1.24, 45.35, tCenterW + dw * 1.24, 0.36, du, dw, C_GLASS_DARK, 6);
  }
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 1.35, 1.54, 46.45, 46.82, C_OCHRE_TRIM, C_OCHRE_DARK, true);
  // Small matching red dome cap on lantern
  emitOctagonalDrum(trimBuf, f, 0, tCenterW, 1.38, 0.16, 46.82, 47.95, C_DOME_RED, C_DOME_RED_DARK, true);
  // Latin Cross apex via shared kit (y = 47.85 .. 49.95)
  emitCrossFinial(trimBuf, f, 0, 47.85, tCenterW, 2.1, 1.24, 0.18, C_CROSS);

  // --- 8. Three-Aisle Nave Body, Terracotta Clay-Tile Roofs & Rear Octagonal Cimborrio ---
  const naveBackW = -depth;
  // Central raised nave body
  emitBox(wallsBuf, f, -5.85, 5.85, buryRel, 13.0, naveBackW, -3.2, C_CREAM_WALL_SHADE, { top: false });
  // Central pitched clay-tile roof (eaves y=12.95, ridge y=17.45)
  emitPitchedRoofU(roofBuf, f, -6.25, 6.25, naveBackW - 0.25, -3.0, 12.9, 17.45, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK);
  // Low gable closure at the back sanctuary wall
  pushArchTri(
    wallsBuf,
    toWorld(f, -5.85, 12.9, naveBackW),
    toWorld(f, 5.85, 12.9, naveBackW),
    toWorld(f, 0, 17.35, naveBackW),
    toWorldDir(f, 0, 0, -1),
    0, 0, 1, 0, 0.5, 1,
    C_CREAM_WALL_SHADE
  );

  // Left & Right lower side aisles (u in [±5.85, ±11.2]) with lean-to terracotta roofs & side pilasters
  for (const sgn of [-1, 1] as const) {
    const uIn = sgn * 5.85;
    const uOut = sgn * hw;
    const minU = Math.min(uIn, uOut);
    const maxU = Math.max(uIn, uOut);
    emitBox(wallsBuf, f, minU, maxU, buryRel, 9.6, naveBackW, -3.2, C_CREAM_WALL, { top: false });
    // Lean-to clay-tile roof sloping outward from nave (y=11.95) to outer aisle wall (y=9.45) + underside soffit
    const pIn0 = toWorld(f, uIn, 11.95, naveBackW - 0.15);
    const pIn1 = toWorld(f, uIn, 11.95, -3.0);
    const pOut0 = toWorld(f, uOut + sgn * 0.32, 9.45, naveBackW - 0.15);
    const pOut1 = toWorld(f, uOut + sgn * 0.32, 9.45, -3.0);
    const nSlope = toWorldDir(f, sgn * 2.5, 5.6, 0);
    const aisleRoofCol = sgn > 0 ? C_TERRACOTTA_ROOF : C_TERRACOTTA_DARK;
    pushOrientedFastQuad(roofBuf, pOut0, pOut1, pIn1, pIn0, nSlope, 0, 0, 8, 1.2, aisleRoofCol);
    const aisleUnderCol: RGB = [aisleRoofCol[0] * 0.62, aisleRoofCol[1] * 0.58, aisleRoofCol[2] * 0.55];
    pushOrientedFastQuad(roofBuf, pOut1, pOut0, pIn0, pIn1, { x: -nSlope.x, y: -nSlope.y, z: -nSlope.z }, 0, 0, 8, 1.2, aisleUnderCol, 0.72);
    // Side wall cornice strip & rhythmic pilasters + clerestory arched windows
    emitBox(trimBuf, f, uOut + sgn * 0.02 - 0.14, uOut + sgn * 0.02 + 0.14, 9.25, 9.62, naveBackW, -3.2, C_OCHRE_TRIM);
    for (let w = -8.5; w >= -depth + 4; w -= 6.5) {
      emitBox(trimBuf, f, uOut + sgn * 0.06 - 0.18, uOut + sgn * 0.06 + 0.18, buryRel, 9.3, w - 0.3, w + 0.3, C_OCHRE_TRIM);
      // Small arched clerestory window on upper nave side wall
      const cwOut = uIn + sgn * 0.12;
      const nSide = toWorldDir(f, sgn, 0, 0);
      pushArchQuad(
        trimBuf,
        toWorld(f, cwOut, 10.65, w + 2.2),
        toWorld(f, cwOut, 10.65, w + 3.6),
        toWorld(f, cwOut, 12.25, w + 3.6),
        toWorld(f, cwOut, 12.25, w + 2.2),
        nSide,
        0, 0, 1, 1,
        C_GLASS_DARK
      );
    }
  }

  // Rear Octagonal Crossing Drum / Cimborrio + Lantern (clearly seen in aerial image_30f8ac01.png!)
  const cimbW = -depth + 12.8;
  emitOctagonalDrum(wallsBuf, f, 0, cimbW, 5.2, 5.1, 12.6, 19.6, C_CREAM_WALL, C_CREAM_WALL_SHADE);
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const cu = Math.cos(ang) * 5.25;
    const cw = cimbW + Math.sin(ang) * 5.25;
    emitBox(trimBuf, f, cu - 0.22, cu + 0.22, 12.6, 19.6, cw - 0.22, cw + 0.22, C_OCHRE_TRIM);
  }
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2;
    const du = Math.cos(ang);
    const dw = Math.sin(ang);
    emitOrientedDisc(trimBuf, f, du * 4.82, 17.15, cimbW + dw * 4.82, 0.72, du, dw, C_GLASS_DARK, 6);
  }
  emitOctagonalDrum(trimBuf, f, 0, cimbW, 5.25, 5.55, 19.6, 20.15, C_OCHRE_TRIM, C_OCHRE_DARK, true);
  // Shallow octagonal roof on crossing drum
  emitFastOctagonalDrum(roofBuf, f, 0, cimbW, 5.45, 1.55, 20.15, 22.85, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, true);
  // Crossing lantern + tiny red cap + mini cross
  emitOctagonalDrum(wallsBuf, f, 0, cimbW, 1.55, 1.52, 22.85, 25.25, C_CREAM_WALL, C_CREAM_WALL_SHADE);
  emitOctagonalDrum(trimBuf, f, 0, cimbW, 1.58, 1.78, 25.25, 25.60, C_OCHRE_TRIM, C_OCHRE_DARK, true);
  emitOctagonalDrum(trimBuf, f, 0, cimbW, 1.52, 0.16, 25.60, 26.65, C_DOME_RED, C_DOME_RED_DARK, true);
  emitCrossFinial(trimBuf, f, 0, 26.55, cimbW, 1.40, 0.76, 0.14, C_CROSS);
}

/**
 * Emits the photo-referenced surrounding Parque Principal buildings along both sides of the
 * cathedral — including filling the empty lot on the right (`u in [-26.53, -14.02]`) where
 * the `Centro Comercial Caldas` / `Crediópticas` colonial building sits in real life and in
 * `places_catalog.json.gz` (POI `20000017912554`).
 */
function emitSurroundingBlock(
  f: CatedralFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number
): void {
  const sampleBase = (uMid: number): number => {
    if (!sampleHeightFn && gradedGrid) {
      return resolveCatedralPromenadeYAtU(f, uMid, gradedGrid, tileSizeM, sampleHeightFn);
    }
    const lx = f.ox + f.ux * uMid + f.wx * 1.2;
    const lz = f.oz + f.uz * uMid + f.wz * 1.2;
    const groundY = sampleHeightFn
      ? sampleHeightFn(lx, lz)
      : f.streetY - CATEDRAL_SIDEWALK_ELEV_M;
    return Math.max(f.streetY, groundY + CATEDRAL_SIDEWALK_ELEV_M);
  };

  // The contoured block-front promenade apron (u in [CATEDRAL_BLOCK_U_MIN, CATEDRAL_BLOCK_U_MAX],
  // w in [-0.35, 4.65]) is emitted inside `buildCatedralLasMercedesSidewalkGeometryData` so it
  // merges into `groundSidewalks` with the exact same cobble-paver texture as the rest of the
  // sidewalks instead of flat untextured stone in `trimBuf`.

  // ==================== LEFT SIDE (+u, viewer's left looking at cathedral) ====================

  // 1) Mr. Precio (osmId 1305912749): u in [11.21, 16.45], w in [-9.7, 0.0], 2-story amber/orange + sky-blue lower surround
  {
    const baseY = sampleBase(13.8);
    const buryRel = f.buryY - baseY;
    const h = 7.6;
    emitBox(wallsBuf, f, 11.21, 16.45, buryRel, h, -9.7, 0.0, C_MRP_YELLOW, { baseY, top: false });
    // Sky-blue ground-floor surround + recessed dark shutter + projecting orange/white "Mr. Precio" fascia
    emitBox(trimBuf, f, 11.21, 16.45, 0.0, 3.65, -0.06, 0.08, C_MRP_BLUE, { baseY });
    emitFrontPanel(trimBuf, f, 11.82, 15.86, 0.0, 2.75, 0.095, C_MRP_WHITE, baseY);
    emitBox(trimBuf, f, 11.30, 16.36, 2.75, 3.22, -0.05, 0.30, C_MRP_ORANGE, { baseY });
    emitBox(trimBuf, f, 11.21, 16.45, 3.65, 4.18, -0.1, 0.25, C_MRP_ORANGE, { baseY });
    emitBox(trimBuf, f, 11.21, 16.45, 4.18, 4.52, -0.1, 0.22, C_MRP_WHITE, { baseY });
    emitBox(trimBuf, f, 11.21, 16.45, h - 0.35, h + 0.14, -0.1, 0.28, C_MRP_WHITE, { baseY });
    // Two upper white-framed windows
    emitFramedWindow(trimBuf, f, 12.65, 0.72, 5.05, 6.65, 0.02, C_MRP_WHITE, C_GLASS_DARK, true, baseY);
    emitFramedWindow(trimBuf, f, 14.95, 0.72, 5.05, 6.65, 0.02, C_MRP_WHITE, C_GLASS_DARK, true, baseY);
    // Pitched clay-tile roof
    emitPitchedRoofW(roofBuf, f, 11.21, 16.45, -9.8, 0.2, h, h + 2.1, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }

  // 2) Edificio Manuel J. Posada (osmId 1305912748): u in [16.45, 25.13], w in [-29.1, 0.0], 3-story ochre-yellow + navy blue
  {
    const baseY = sampleBase(20.8);
    const buryRel = f.buryY - baseY;
    const h = 10.6;
    emitBox(wallsBuf, f, 16.45, 25.13, buryRel, h, -29.1, 0.0, C_POS_YELLOW, { baseY, top: false });
    // Ground-floor dark Outlet storefront + white entry pier + bright orange Galax badge
    emitFrontPanel(trimBuf, f, 16.75, 24.85, 0.0, 2.95, 0.04, C_POS_DARK, baseY);
    emitBox(trimBuf, f, 16.45, 25.13, 2.95, 3.54, -0.1, 0.36, C_POS_NAVY, { baseY });
    emitFrontPanel(trimBuf, f, 23.05, 24.75, 2.98, 3.50, 0.38, C_MRP_ORANGE, baseY);
    emitFrontPanel(trimBuf, f, 20.1, 22.8, 3.04, 3.44, 0.38, C_MRP_YELLOW, baseY);
    // 2nd & 3rd floor projecting balconies with REAL vertical wrought-iron picket railings (kit)
    for (const fy of [3.58, 6.95]) {
      emitIronBalcony(trimBuf, f, 16.52, 25.06, fy + 0.14, 0.72, 0.96, C_POS_NAVY, C_COL_IRON, 0.28, baseY);
      // Recessed dark balcony doors/windows behind
      for (const wu of [18.1, 20.8, 23.5]) {
        emitFrontPanel(trimBuf, f, wu - 0.85, wu + 0.85, fy + 0.16, fy + 2.55, 0.04, C_GLASS_DARK, baseY);
      }
    }
    // Top navy cornice fascia ("ED. MANUEL J. POSADA C.")
    emitBox(trimBuf, f, 16.45, 25.13, h - 0.85, h + 0.15, -0.15, 0.48, C_POS_NAVY, { baseY });
    emitFrontPanel(trimBuf, f, 17.2, 24.4, h - 0.52, h - 0.22, 0.495, C_POS_YELLOW, baseY);
    emitPitchedRoofW(roofBuf, f, 16.45, 25.13, -29.2, 0.3, h, h + 2.3, C_TERRACOTTA_DARK, C_TERRACOTTA_ROOF, baseY);
  }

  // 3a) A TODO VAPOR (August 2025 Street View repaint of osmId 1305912747 right bay):
  //     u in [25.13, 31.65], w in [-24.4, 0.0], 2-story deep midnight navy-blue + white trim & train emblem
  {
    const baseY = sampleBase(28.4);
    const buryRel = f.buryY - baseY;
    const h = 7.9;
    emitBox(wallsBuf, f, 25.13, 31.65, buryRel, h, -24.4, 0.0, C_VAPOR_NAVY, { baseY, top: false });
    // Charcoal-black ground-floor shopfront band + thin gold pinstripe cornice
    emitFrontPanel(trimBuf, f, 25.35, 31.42, 0.0, 2.95, 0.04, C_VAPOR_DARK, baseY);
    emitBox(trimBuf, f, 25.13, 31.65, 2.95, 3.48, -0.06, 0.30, C_VAPOR_DARK, { baseY });
    emitFrontPanel(trimBuf, f, 25.55, 31.22, 3.12, 3.30, 0.315, C_VAPOR_GOLD, baseY);
    // Two tall white-framed balcony doors with white wrought-iron juliet railings
    for (const wu of [26.35, 30.42]) {
      emitBox(trimBuf, f, wu - 0.80, wu + 0.80, 4.15, 6.72, -0.04, 0.14, C_MRP_WHITE, { baseY });
      emitFrontPanel(trimBuf, f, wu - 0.62, wu + 0.62, 4.28, 6.56, 0.155, C_GLASS_DARK, baseY);
      emitIronBalcony(trimBuf, f, wu - 0.90, wu + 0.90, 4.16, 0.36, 0.88, C_MRP_WHITE, C_MRP_WHITE, 0.24, baseY);
    }
    // Central white locomotive circular emblem plaque between upper balcony doors
    emitOrientedDisc(trimBuf, f, 28.39, 5.55, 0.08, 0.72, 0, 1, C_MRP_WHITE, 10, baseY);
    emitBox(trimBuf, f, 28.05, 28.73, 5.15, 5.95, 0.05, 0.12, C_VAPOR_NAVY, { baseY });
    emitOverhangingEaves(trimBuf, f, 25.08, 31.70, h, 0.56, C_COL_DARK_WOOD, 0.70, baseY);
    emitPitchedRoofW(roofBuf, f, 25.08, 31.70, -24.5, 0.58, h, h + 2.4, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }

  // 3b) Left Corner White Colonial Building ("Helados & Frutas", osmId 1305912747 SE corner):
  //     u in [31.65, 38.25], w in [-8.2, 0.0] (west Calle 130 Sur bays Claro, Hogar Dalu &
  //     Pan de cada día are modeled in `calle130SurBlock.ts`).
  {
    const baseY = sampleBase(35.0);
    const buryRel = f.buryY - baseY;
    const h = 7.7;
    emitBox(wallsBuf, f, 31.65, 38.25, buryRel, h, -8.2, 0.0, C_MRP_WHITE, { baseY, top: false });
    // Ground-floor bright royal-blue walls & protruding canvas awning wrapping corner
    emitBox(trimBuf, f, 31.65, 38.30, 0.0, 2.85, -8.2, 0.06, C_HELADOS_BLUE, { baseY });
    emitFrontPanel(trimBuf, f, 32.5, 37.5, 0.0, 2.35, 0.075, C_MRP_WHITE, baseY);
    emitBox(trimBuf, f, 31.65, 38.35, 2.85, 3.38, -8.2, 0.62, C_HELADOS_BLUE, { baseY });
    // Upper dark timber French balcony doors + white metal wrapping corner balcony
    for (const wu of [33.4, 36.2]) {
      emitBox(trimBuf, f, wu - 0.68, wu + 0.68, 4.15, 6.55, -0.05, 0.14, C_COL_DARK_WOOD, { baseY });
      emitFrontPanel(trimBuf, f, wu - 0.48, wu + 0.48, 4.30, 6.40, 0.155, C_GLASS_DARK, baseY);
    }
    emitIronBalcony(trimBuf, f, 31.95, 38.30, 4.12, 0.56, 0.90, C_MRP_WHITE, C_MRP_WHITE, 0.28, baseY);
    // Overhanging wooden eaves with exposed rafter tails + pitched clay-tile roof
    emitOverhangingEaves(trimBuf, f, 31.60, 38.35, h, 0.62, C_COL_DARK_WOOD, 0.68, baseY);
    emitPitchedRoofW(roofBuf, f, 31.60, 38.35, -8.25, 0.64, h, h + 2.5, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }

  // ==================== RIGHT SIDE (-u, viewer's right looking at cathedral) ====================

  // 4) Mundo Oral narrow 3-story infill (osmId 1305916979): u in [-14.02, -11.21], w in [-26.6, 0.0]
  {
    const baseY = sampleBase(-12.6);
    const buryRel = f.buryY - baseY;
    const h = 9.7;
    emitBox(wallsBuf, f, -14.02, -11.21, buryRel, h, -26.6, 0.0, C_ORAL_BEIGE, { baseY, top: false });
    // Ground-floor dark dental door + light blue/white fascia sign + slim black awning
    emitFrontPanel(trimBuf, f, -13.85, -11.40, 0.0, 2.75, 0.04, C_ENC_WHITE, baseY);
    emitFrontPanel(trimBuf, f, -12.75, -11.55, 0.0, 2.45, 0.055, C_GLASS_DARK, baseY);
    emitBox(trimBuf, f, -13.95, -11.30, 2.75, 3.45, -0.05, 0.24, C_COL_CYAN, { baseY });
    emitBox(trimBuf, f, -13.95, -11.30, 2.66, 2.76, 0.02, 0.42, C_COL_IRON, { baseY });
    // 2nd & 3rd floor dark windows + real wrought-iron balcony railing on 3rd floor + terracotta mini-eave
    emitFramedWindow(trimBuf, f, -12.62, 0.78, 4.15, 5.95, 0.02, C_COL_DARK_WOOD, C_GLASS_DARK, false, baseY);
    emitFrontPanel(trimBuf, f, -13.75, -11.48, 3.68, 4.02, 0.06, C_MRP_WHITE, baseY);
    emitFramedWindow(trimBuf, f, -12.62, 0.86, 6.85, 8.75, 0.02, C_COL_DARK_WOOD, C_GLASS_DARK, false, baseY);
    emitIronBalcony(trimBuf, f, -13.86, -11.34, 6.80, 0.46, 0.88, C_ORAL_BEIGE, C_COL_IRON, 0.24, baseY);
    emitBox(trimBuf, f, -14.00, -11.22, 8.85, 9.10, -0.04, 0.42, C_TERRACOTTA_DARK, { baseY });
    // Flat parapet top
    emitBox(trimBuf, f, -14.08, -11.21, h - 0.35, h + 0.15, -0.45, 0.24, C_ORAL_BEIGE, { baseY });
    emitFastBox(roofBuf, f, -14.02, -11.21, h - 0.1, h + 0.1, -26.6, 0.0, C_STEP_STONE, C_STEP_STONE, baseY);
  }

  // 5) EMPTY-LOT REMODEL — White Colonial Centro Comercial Caldas / Radianty / CrediÓpticas
  //    (image_6bbc0a91.png close-up: matte black Radianty, molded white passage, royal-blue CrediÓpticas
  //    with vertical blade sign, exposed rafter eaves & real wrought-iron juliet balconies)
  {
    const baseY = sampleBase(-20.3);
    const buryRel = f.buryY - baseY;
    const h = 7.8;
    // Front colonial wing facing Carrera 50 (w in [-13.2, 0.0])
    emitBox(wallsBuf, f, CATEDRAL_CC_U0, CATEDRAL_CC_U1, buryRel, h, -13.2, CATEDRAL_CC_W1, C_COL_WHITE, { baseY, top: false });
    // Radianty matte-black boutique (rightmost bay next to Mundo Oral)
    emitFrontPanel(trimBuf, f, -18.00, -14.20, 0.0, 3.10, 0.04, C_VAPOR_DARK, baseY);
    emitFrontPanel(trimBuf, f, -17.65, -14.55, 0.15, 2.62, 0.055, C_GLASS_DARK, baseY);
    emitBox(trimBuf, f, -18.06, -14.15, 3.10, 3.85, -0.05, 0.34, C_VAPOR_DARK, { baseY });
    emitFrontPanel(trimBuf, f, -17.45, -14.75, 3.28, 3.68, 0.355, C_MRP_WHITE, baseY);
    // Projecting matte-black fabric awning over Radianty doorway
    emitBox(trimBuf, f, -17.98, -14.22, 2.64, 3.10, 0.02, 0.85, C_VAPOR_DARK, { baseY });
    emitBox(trimBuf, f, -17.98, -14.22, 2.52, 2.64, 0.74, 0.86, C_COL_IRON, { baseY });
    // Burgundy marble divider pillar between Radianty and Centro Comercial Caldas
    emitBox(trimBuf, f, -18.30, -18.00, 0.0, 3.45, -0.02, 0.22, C_MARBLE_PLINTH, { baseY });
    // Central commercial arcade passage ("Centro Comercial Caldas")
    emitBox(trimBuf, f, -22.25, -18.25, 0.0, 3.85, -0.08, 0.22, C_COL_WHITE, { baseY });
    emitFrontPanel(trimBuf, f, -21.82, -18.62, 0.0, 2.78, 0.235, C_GLASS_DARK, baseY);
    // Burgundy jamb base on the left side of the passage entrance
    emitBox(trimBuf, f, -22.22, -21.82, 0.0, 2.85, -0.02, 0.24, C_MARBLE_PLINTH, { baseY });
    // Recessed white sign header with two dark text strips ("CENTRO COMERCIAL / CALDAS")
    emitFrontPanel(trimBuf, f, -22.12, -18.35, 2.82, 3.78, 0.24, C_MRP_WHITE, baseY);
    emitFrontPanel(trimBuf, f, -21.88, -18.58, 3.36, 3.58, 0.255, C_VAPOR_DARK, baseY);
    emitFrontPanel(trimBuf, f, -21.65, -18.82, 2.98, 3.24, 0.255, C_VAPOR_DARK, baseY);
    // CrediÓpticas bold royal-blue storefront, cyan accent band, angled fascia canopy & center column
    emitFrontPanel(trimBuf, f, -26.35, -22.35, 0.0, 2.80, 0.04, C_GLASS_DARK, baseY);
    emitBox(trimBuf, f, -26.40, -26.08, 0.0, 2.82, -0.02, 0.28, C_COL_ROYAL_BLUE, { baseY });
    emitBox(trimBuf, f, -22.62, -22.30, 0.0, 2.82, -0.02, 0.28, C_COL_ROYAL_BLUE, { baseY });
    emitBox(trimBuf, f, -26.40, -22.30, 2.80, 3.12, -0.02, 0.36, C_COL_CYAN, { baseY });
    emitFrontPanel(trimBuf, f, -26.36, -22.34, 2.80, 2.90, 0.375, C_MRP_WHITE, baseY);
    emitBox(trimBuf, f, -26.44, -22.26, 3.12, 3.88, -0.06, 0.68, C_COL_ROYAL_BLUE, { baseY });
    emitFrontPanel(trimBuf, f, -25.95, -22.75, 3.30, 3.70, 0.695, C_MRP_WHITE, baseY);
    // Central royal-blue structural column dividing CrediÓpticas open frontage
    emitBox(trimBuf, f, -24.42, -24.22, 0.0, 2.82, 0.04, 0.42, C_COL_ROYAL_BLUE, { baseY });
    // Projecting vertical blade sign
    emitBox(trimBuf, f, -22.46, -22.30, 0.55, 2.85, 0.22, 0.92, C_COL_ROYAL_BLUE, { baseY });

    // 3 tall dark-timber 2nd-floor French balcony doors with real wrought-iron juliet balconies
    for (const wu of [-16.1, -20.28, -24.45]) {
      emitBox(trimBuf, f, wu - 0.68, wu + 0.68, 4.15, 6.62, -0.05, 0.14, C_COL_DARK_WOOD, { baseY });
      emitFrontPanel(trimBuf, f, wu - 0.50, wu + 0.50, 4.30, 6.45, 0.155, C_GLASS_DARK, baseY);
      emitIronBalcony(trimBuf, f, wu - 0.88, wu + 0.88, 4.14, 0.38, 0.88, C_COL_DARK_WOOD, C_COL_IRON, 0.22, baseY);
    }
    // Overhanging wooden eaves with exposed rafter tails + pitched clay-tile roof over front wing
    emitOverhangingEaves(trimBuf, f, -26.6, -13.95, h, 0.66, C_COL_DARK_WOOD, 0.68, baseY);
    emitPitchedRoofW(roofBuf, f, -26.6, -13.95, -13.4, 0.68, h, h + 2.55, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);

    // Rear courtyard gallery wings matching aerial views (leaving inner lightwell patio)
    emitBox(wallsBuf, f, -18.2, -14.02, buryRel, 6.8, -25.6, -13.2, C_COL_WHITE, { baseY, top: false });
    emitPitchedRoofU(roofBuf, f, -18.3, -13.95, -25.8, -13.2, 6.8, 8.6, C_TERRACOTTA_DARK, C_TERRACOTTA_ROOF, baseY);
    emitBox(wallsBuf, f, -26.53, -22.3, buryRel, 6.8, -25.6, -13.2, C_COL_WHITE, { baseY, top: false });
    emitPitchedRoofU(roofBuf, f, -26.6, -22.2, -25.8, -13.2, 6.8, 8.6, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
    emitBox(wallsBuf, f, -26.53, -14.02, buryRel, 7.0, -25.6, -21.8, C_COL_WHITE, { baseY, top: false });
    emitPitchedRoofW(roofBuf, f, -26.6, -13.95, -25.8, -21.6, 7.0, 8.9, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
    // Paved inner patio slab inside the courtyard
    emitBox(trimBuf, f, -22.3, -18.2, buryRel, 0.15, -21.8, -13.2, C_ATRIUM_FLOOR, { baseY });
  }

  // 6) California 3-story red-brick commercial building (osmId 1305916977, image_6bbc0a91.png close-up):
  //    Panadería California (orange fascia) + central semicircular brick balcony cylinder flanked by
  //    2 tall concrete columns over Papelería/Internet arch + Barber Shop + red OUTLET Stop Jeans sign!
  {
    const baseY = sampleBase(-36.2);
    const buryRel = f.buryY - baseY;
    const h = 10.2;
    emitBox(wallsBuf, f, -45.91, -26.53, buryRel, h, -21.57, 0.0, C_CAL_BRICK, {
      baseY,
      styleNorm: BRICK_STYLE_NORM,
      top: false,
    });
    // Horizontal brick spandrel bands & vertical brick pilasters + cornice parapet
    for (const fy of [3.4, 6.7]) {
      emitBox(trimBuf, f, -45.98, -26.46, fy, fy + 0.55, -0.1, 0.24, C_CAL_BRICK_DARK, { baseY });
    }
    emitBox(trimBuf, f, -46.02, -26.42, h - 0.45, h + 0.25, -0.2, 0.35, C_CAL_BRICK_DARK, { baseY });

    // Central signature architectural bay (u in [-37.6, -34.0]):
    // Twin tall cylindrical concrete columns + arched entrance + protruding semicircular red-brick balcony cylinder!
    const colMidU = -35.8;
    for (const cu of [colMidU - 1.75, colMidU + 1.75]) {
      emitOctagonalDrum(trimBuf, f, cu, 0.42, 0.30, 0.28, 0.0, h - 0.45, C_CAL_CONCRETE, C_STEP_STONE, true, baseY);
    }
    // Recessed arched Papelería / Internet entrance
    emitFrontPanel(trimBuf, f, colMidU - 1.45, colMidU + 1.45, 0.0, 2.55, 0.06, C_GLASS_DARK, baseY);
    emitFrontArch(trimBuf, f, colMidU, 2.55, 1.45, 0.65, 0.06, C_GLASS_DARK, 6, baseY);
    emitFrontPanel(trimBuf, f, colMidU - 1.45, colMidU + 1.45, 3.05, 4.15, 0.08, C_MRP_WHITE, baseY);
    // Signature protruding semicircular red-brick balcony drum hovering above entrance
    emitOctagonalDrum(trimBuf, f, colMidU, 0.15, 1.52, 1.52, 4.45, 6.25, C_CAL_BRICK, C_CAL_BRICK_DARK, true, baseY);
    // Dark sloped metal/glass rain canopy above balcony drum
    emitBox(trimBuf, f, colMidU - 1.65, colMidU + 1.65, 7.65, 7.78, -0.05, 1.15, C_CAL_SHUTTER, { baseY });
    // Stepped semicircular brick parapet arch crest crowning the central bay
    emitFrontArch(trimBuf, f, colMidU, h + 0.15, 1.85, 1.15, 0.18, C_CAL_BRICK, 7, baseY);
    emitFrontArch(trimBuf, f, colMidU, h + 0.15, 1.48, 0.88, 0.22, C_CAL_BRICK_DARK, 7, baseY);

    // Wide dark recessed aluminum-framed ribbon windows on 2nd & 3rd floors (left & right bays)
    for (const fy of [4.25, 7.55]) {
      emitRibbonWindowBand(trimBuf, f, -33.6, -27.2, fy, fy + 1.85, 0.06, C_GLASS_DARK, C_CAL_CONCRETE, 2, baseY);
      emitRibbonWindowBand(trimBuf, f, -45.2, -38.1, fy, fy + 1.85, 0.06, C_GLASS_DARK, C_CAL_CONCRETE, 2, baseY);
    }
    // Thin safety guard rail bars on left bay 3rd-floor window
    emitIronBalcony(trimBuf, f, -33.4, -27.4, 7.55, 0.18, 0.62, C_CAL_BRICK_DARK, C_CAL_CONCRETE, 0.30, baseY);

    // Left bay storefront: Panadería California (orange & cream horizontal fascia)
    emitFrontPanel(trimBuf, f, -33.8, -26.8, 0.0, 2.55, 0.05, C_CAL_SHUTTER, baseY);
    emitBox(trimBuf, f, -33.9, -26.7, 2.55, 3.30, -0.05, 0.32, C_CAL_PAN_ORANGE, { baseY });
    emitFrontPanel(trimBuf, f, -31.8, -28.6, 2.66, 3.18, 0.335, C_MRP_WHITE, baseY);
    // Right bay storefronts: matte-black Barber Shop + bright red OUTLET Stop Jeans square sign
    emitFrontPanel(trimBuf, f, -45.4, -37.9, 0.0, 2.65, 0.05, C_CAL_SHUTTER, baseY);
    emitFrontPanel(trimBuf, f, -45.0, -41.3, 0.0, 2.60, 0.07, C_MRP_WHITE, baseY);
    emitBox(trimBuf, f, -45.1, -41.2, 2.65, 4.35, -0.02, 0.24, C_CAL_OUTLET_RED, { baseY });
    emitBox(trimBuf, f, -41.0, -37.9, 2.65, 4.10, -0.02, 0.20, C_VAPOR_DARK, { baseY });

    // Flat concrete rooftop terrace
    emitFastBox(roofBuf, f, -45.91, -26.53, h - 0.12, h + 0.08, -21.57, 0.0, C_STEP_STONE, C_STEP_STONE, baseY);
  }
}

/**
 * Builds the cathedral's atrium terrace floor, 6 wide front steps, 6 right-side steps,
 * upper storefront sidewalk, sloped ramp deck, and block-front promenade apron in the exact
 * `groundSidewalks` cobble-paver geometry layer (matching `andenesPlanta.ts` UV scale 0.25 and
 * vertex colors). Benches, ramp balustrades/railings, and masonry retaining walls stay in `trimBuf`.
 */
export function buildCatedralLasMercedesSidewalkGeometryData(
  b: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number,
  promenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): RawNonIndexedGeometryData | null {
  const f = resolveCatedralLasMercedesFrame(b, gradedGrid, tileSizeM, sampleHeightFn);
  const hw = f.halfW;
  const buryRel = f.buryY - f.floorY;
  const streetRel = f.streetY - f.floorY;
  const uvScale = 0.25; // Matches andenesPlanta.ts / sidewalks.ts (1 tile per 4 m)

  // Matches SW_COLOR_TOP / SW_COLOR_CURB / SW_COLOR_SKIRT in andenesPlanta.ts
  const topR = 0.96, topG = 0.94, topB = 0.90;
  const curbR = 0.78, curbG = 0.76, curbB = 0.73;
  const skirtR = 0.74, skirtG = 0.72, skirtB = 0.69;

  const buf = makeFastLayerBuf(256);

  const pushOrientedQuad = (
    a: Vec3, au: number, av: number,
    c: Vec3, cu: number, cv: number,
    d: Vec3, du: number, dv: number,
    e: Vec3, eu: number, ev: number,
    n: Vec3,
    r: number, g: number, bl: number
  ): void => {
    const ux = c.x - a.x, uy = c.y - a.y, uz = c.z - a.z;
    const vx = d.x - a.x, vy = d.y - a.y, vz = d.z - a.z;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (cx * n.x + cy * n.y + cz * n.z >= 0) {
      pushFastTri(buf, a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z, n.x, n.y, n.z, au, av, cu, cv, du, dv, r, g, bl);
      pushFastTri(buf, a.x, a.y, a.z, d.x, d.y, d.z, e.x, e.y, e.z, n.x, n.y, n.z, au, av, du, dv, eu, ev, r, g, bl);
    } else {
      pushFastTri(buf, a.x, a.y, a.z, d.x, d.y, d.z, c.x, c.y, c.z, n.x, n.y, n.z, au, av, du, dv, cu, cv, r, g, bl);
      pushFastTri(buf, a.x, a.y, a.z, e.x, e.y, e.z, d.x, d.y, d.z, n.x, n.y, n.z, au, av, eu, ev, du, dv, r, g, bl);
    }
  };

  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const nRight = toWorldDir(f, -1, 0, 0);
  const nLeft = toWorldDir(f, 1, 0, 0);

  const emitTopSpan = (
    uA: number, wA0: number, wA1: number, yA: number,
    uB: number, wB0: number, wB1: number, yB: number,
    nFace: Vec3 = nUp
  ): void => {
    // U runs across sidewalk width (w), V runs along curb/street (u) to match cobbleMap brick orientation.
    pushOrientedQuad(
      toWorld(f, uA, yA, wA0), wA0 * uvScale, uA * uvScale,
      toWorld(f, uB, yB, wB0), wB0 * uvScale, uB * uvScale,
      toWorld(f, uB, yB, wB1), wB1 * uvScale, uB * uvScale,
      toWorld(f, uA, yA, wA1), wA1 * uvScale, uA * uvScale,
      nFace,
      topR, topG, topB
    );
  };

  const emitWallSpan = (
    uA: number, wA: number,
    uB: number, wB: number,
    yBot: number, yTop: number,
    outwardSign: 1 | -1,
    r: number, g: number, bl: number
  ): void => {
    const du = uB - uA;
    const dw = wB - wA;
    const len = Math.hypot(du, dw) || 1;
    const n = toWorldDir(f, (-dw / len) * outwardSign, 0, (du / len) * outwardSign);
    pushOrientedQuad(
      toWorld(f, uA, yBot, wA), yBot * uvScale, uA * uvScale,
      toWorld(f, uB, yBot, wB), yBot * uvScale, uB * uvScale,
      toWorld(f, uB, yTop, wB), yTop * uvScale, uB * uvScale,
      toWorld(f, uA, yTop, wA), yTop * uvScale, uA * uvScale,
      n,
      r, g, bl
    );
  };

  const emitSideCap = (
    u: number, w0: number, w1: number, yBot: number, yTop: number, n: Vec3,
    r: number, g: number, bl: number
  ): void => {
    pushOrientedQuad(
      toWorld(f, u, yBot, w0), yBot * uvScale, w0 * uvScale,
      toWorld(f, u, yBot, w1), yBot * uvScale, w1 * uvScale,
      toWorld(f, u, yTop, w1), yTop * uvScale, w1 * uvScale,
      toWorld(f, u, yTop, w0), yTop * uvScale, w0 * uvScale,
      n,
      r, g, bl
    );
  };

  // 1) Extended atrium terrace floor (`w in [-0.4, wPed(u)]`, split cleanly at J1)
  const atriumSpans: ReadonlyArray<readonly [number, number]> = [
    [-hw - 0.15, CATEDRAL_PED_BEND_U],
    [CATEDRAL_PED_BEND_U, hw + 0.15],
  ];
  for (const [uA, uB] of atriumSpans) {
    const wA1 = sampleCatedralAtriumFrontW(uA);
    const wB1 = sampleCatedralAtriumFrontW(uB);
    emitTopSpan(uA, CATEDRAL_ATRIUM_W0, wA1, 0.0, uB, CATEDRAL_ATRIUM_W0, wB1, 0.0);
    emitWallSpan(uA, wA1 + 0.01, uB, wB1 + 0.01, buryRel, 0.0, 1, skirtR, skirtG, skirtB);
  }
  emitSideCap(-hw - 0.15, CATEDRAL_ATRIUM_W0, sampleCatedralAtriumFrontW(-hw - 0.15), buryRel, 0.0, nRight, skirtR, skirtG, skirtB);
  emitSideCap(hw + 0.15, CATEDRAL_ATRIUM_W0, sampleCatedralAtriumFrontW(hw + 0.15), buryRel, 0.0, nLeft, skirtR, skirtG, skirtB);

  // 2) 6 wide front steps descending outward past the pedestrian line
  const numSteps = CATEDRAL_NUM_STEPS;
  const stepRise = Math.max(0.14, -streetRel / numSteps);
  const stepDepth = CATEDRAL_STEP_DEPTH;
  const stepSpans: ReadonlyArray<readonly [number, number]> = [
    [CATEDRAL_STEPS_U0, CATEDRAL_PED_BEND_U],
    [CATEDRAL_PED_BEND_U, hw + 0.15],
  ];
  for (let s = 0; s < numSteps; s++) {
    const syTop = -s * stepRise;
    const isBottom = s === numSteps - 1;
    const syBot = isBottom ? streetRel : Math.max(streetRel, -(s + 1) * stepRise - 0.01);
    const skirtBot = isBottom ? buryRel : syBot;
    const wOff0 = s * stepDepth;
    const wOff1 = wOff0 + stepDepth + (isBottom ? 0.0 : 0.02);
    for (const [uA, uB] of stepSpans) {
      const wA0 = sampleCatedralAtriumFrontW(uA) + wOff0;
      const wA1 = sampleCatedralAtriumFrontW(uA) + wOff1;
      const wB0 = sampleCatedralAtriumFrontW(uB) + wOff0;
      const wB1 = sampleCatedralAtriumFrontW(uB) + wOff1;
      emitTopSpan(uA, wA0, wA1, syTop, uB, wB0, wB1, syTop);
      emitWallSpan(uA, wA1 + 0.008, uB, wB1 + 0.008, syBot, syTop, 1, curbR, curbG, curbB);
      if (isBottom) {
        emitWallSpan(uA, wA1 + 0.006, uB, wB1 + 0.006, skirtBot, syBot, 1, skirtR, skirtG, skirtB);
      }
    }
    emitSideCap(
      CATEDRAL_STEPS_U0,
      sampleCatedralAtriumFrontW(CATEDRAL_STEPS_U0) + wOff0,
      sampleCatedralAtriumFrontW(CATEDRAL_STEPS_U0) + wOff1,
      buryRel, syTop, nRight, curbR, curbG, curbB
    );
    emitSideCap(
      hw + 0.15,
      sampleCatedralAtriumFrontW(hw + 0.15) + wOff0,
      sampleCatedralAtriumFrontW(hw + 0.15) + wOff1,
      buryRel, syTop, nLeft, curbR, curbG, curbB
    );
  }

  // 3) Right-side steps descending from atrium edge down to the actual brick promenade height
  //    (grounded to buryRel so sloped terrain never leaves a double-height missing step at the bottom)
  const sideStepsInfo = resolveCatedralSideStepsCount(f, stepRise, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile);
  for (let s = 0; s < sideStepsInfo.count; s++) {
    const syTop = -s * stepRise;
    const isBottom = s === sideStepsInfo.count - 1;
    const su1 = CATEDRAL_SIDE_STEPS_U1 - s * stepDepth;
    const su0 = su1 - stepDepth - (isBottom ? 0.0 : 0.02);
    const sideW0 = sampleCatedralRampW0(su0);
    const sideW1 = sampleCatedralRampW0(su1);
    emitTopSpan(su0, CATEDRAL_SIDE_STEPS_W0, sideW0, syTop, su1, CATEDRAL_SIDE_STEPS_W0, sideW1, syTop);
    emitSideCap(su0 - 0.008, CATEDRAL_SIDE_STEPS_W0, sideW0, buryRel, syTop, nRight, curbR, curbG, curbB);
    emitWallSpan(su0, sideW0, su1, sideW1, buryRel, syTop, 1, curbR, curbG, curbB);
  }

  // 4) Storefront sidewalk behind the curved ramp: in Aburrá streaming mode (`!sampleHeightFn && gradedGrid`),
  //    section 6's contoured promenade apron already runs completely flush (`a raz de piso`) across this entire
  //    frontage — skip the legacy raised `streetRel` shelf so no stepped platform appears beside CrediÓpticas.
  if (sampleHeightFn || !gradedGrid) {
    const swU0 = -26.55;
    const swU1 = CATEDRAL_SIDE_STEPS_U0 + 0.04;
    const swW0 = -0.35;
    const swSpans: Array<readonly [number, number]> = [[swU0, CATEDRAL_RAMP_U0]];
    const swCurveSegs = 12;
    for (let i = 0; i < swCurveSegs; i++) {
      swSpans.push([
        CATEDRAL_RAMP_U0 + ((swU1 - CATEDRAL_RAMP_U0) * i) / swCurveSegs,
        CATEDRAL_RAMP_U0 + ((swU1 - CATEDRAL_RAMP_U0) * (i + 1)) / swCurveSegs,
      ]);
    }
    for (const [uA, uB] of swSpans) {
      const wA1 = sampleCatedralRampW0(uA);
      const wB1 = sampleCatedralRampW0(uB);
      emitTopSpan(uA, swW0, wA1, streetRel + 0.004, uB, swW0, wB1, streetRel + 0.004);
      emitWallSpan(uA, wA1, uB, wB1, buryRel, streetRel + 0.004, 1, skirtR, skirtG, skirtB);
    }
    emitSideCap(swU0, swW0, sampleCatedralRampW0(swU0), buryRel, streetRel + 0.004, nRight, curbR, curbG, curbB);
    emitSideCap(swU1, swW0, sampleCatedralRampW0(swU1), buryRel, streetRel + 0.004, nLeft, skirtR, skirtG, skirtB);
  }

  // 5) Sloped curved ramp floor/deck (balustrades, piers & retaining walls stay in trimBuf)
  const rampU0 = CATEDRAL_RAMP_U0;
  const rampU1 = CATEDRAL_RAMP_U1;
  const rampDropY =
    sampleCatedralApronYAtUW(
      f,
      rampU0,
      sampleCatedralRampW1(rampU0),
      gradedGrid,
      tileSizeM,
      sampleHeightFn,
      promenadeProfile
    ) - f.floorY;
  const rampLen = rampU1 - rampU0;
  const rampYAt = (u: number): number => rampDropY + (0.0 - rampDropY) * ((u - rampU0) / rampLen);
  for (let i = 0; i < CATEDRAL_RAMP_CURVE_SEGMENTS; i++) {
    const uA = rampU0 + (rampLen * i) / CATEDRAL_RAMP_CURVE_SEGMENTS;
    const uB = rampU0 + (rampLen * (i + 1)) / CATEDRAL_RAMP_CURVE_SEGMENTS;
    const yA = rampYAt(uA);
    const yB = rampYAt(uB);
    const segLen = uB - uA;
    const nTopSlope = toWorldDir(f, -(yB - yA), segLen, 0);
    emitTopSpan(uA, sampleCatedralRampW0(uA), sampleCatedralRampW1(uA), yA, uB, sampleCatedralRampW0(uB), sampleCatedralRampW1(uB), yB, nTopSlope);
  }

  // 6) Contoured block-front promenade apron joining the surrounding storefronts, atrium steps,
  //    and curved ramp seamlessly to Carrera 50's brick sidewalk edge (`promenadeProfile`).
  if (!sampleHeightFn && gradedGrid) {
    const promW0 = CATEDRAL_PROM_W0;
    const yAtU = (u: number): number => resolveCatedralPromenadeYAtU(f, u, gradedGrid, tileSizeM, sampleHeightFn);
    const nFront = toWorldDir(f, 0, 0, 1);

    if (promenadeProfile && promenadeProfile.length >= 2) {
      for (let i = 0; i < promenadeProfile.length - 1; i++) {
        const p0 = promenadeProfile[i];
        const p1 = promenadeProfile[i + 1];
        const u0 = p0.u;
        const u1 = p1.u;
        const du = Math.max(1e-4, u1 - u0);
        const yIn0 = yAtU(u0) - f.floorY;
        const yIn1 = yAtU(u1) - f.floorY;
        const yOut0 = p0.yOut - f.floorY;
        const yOut1 = p1.yOut - f.floorY;
        const wIn0 = p0.wIn;
        const wIn1 = p1.wIn;
        const wOv0 = Math.max(wIn0, p0.wOverlap);
        const wOv1 = Math.max(wIn1, p1.wOverlap);

        // If Carrera 50's brick sidewalk already touches the building facade at both ends, keep only a tiny sliver.
        const maxW = Math.max(wIn0, wIn1);
        if (maxW <= 0.05) {
          const nTop = toWorldDir(f, -(yOut1 - yOut0), du, 0);
          emitTopSpan(u0, promW0, 0.05, yOut0 - 0.01, u1, promW0, 0.05, yOut1 - 0.01, nTop);
          continue;
        }

        // Cross-sloped top surface meeting Carrera 50's inner brick edge flush (-4 mm, zero step wall).
        const avgDw = Math.max(0.1, ((wIn0 - promW0) + (wIn1 - promW0)) * 0.5);
        const avgDyW = ((yOut0 - yIn0) + (yOut1 - yIn1)) * 0.5;
        const avgDyU = ((yIn1 + yOut1) - (yIn0 + yOut0)) * 0.5;
        const nTop = toWorldDir(f, -avgDyU / du, 1.0, -avgDyW / avgDw);

        pushOrientedQuad(
          toWorld(f, u0, yIn0, promW0), promW0 * uvScale, u0 * uvScale,
          toWorld(f, u1, yIn1, promW0), promW0 * uvScale, u1 * uvScale,
          toWorld(f, u1, yOut1, wIn1), wIn1 * uvScale, u1 * uvScale,
          toWorld(f, u0, yOut0, wIn0), wIn0 * uvScale, u0 * uvScale,
          nTop,
          topR, topG, topB
        );

        // Tucked overlap flap buried underneath Carrera 50's brick sidewalk so curved segments never show a crack.
        if (wOv0 > wIn0 + 0.005 || wOv1 > wIn1 + 0.005) {
          pushOrientedQuad(
            toWorld(f, u0, yOut0, wIn0), wIn0 * uvScale, u0 * uvScale,
            toWorld(f, u1, yOut1, wIn1), wIn1 * uvScale, u1 * uvScale,
            toWorld(f, u1, yOut1 - 0.025, wOv1), wOv1 * uvScale, u1 * uvScale,
            toWorld(f, u0, yOut0 - 0.025, wOv0), wOv0 * uvScale, u0 * uvScale,
            nUp,
            topR, topG, topB
          );
        }

        // Buried watertight downward skirt safely behind the street curb.
        pushOrientedQuad(
          toWorld(f, u0, yOut0 - 1.6, wOv0), (yOut0 - 1.6) * uvScale, u0 * uvScale,
          toWorld(f, u1, yOut1 - 1.6, wOv1), (yOut1 - 1.6) * uvScale, u1 * uvScale,
          toWorld(f, u1, yOut1 - 0.025, wOv1), (yOut1 - 0.025) * uvScale, u1 * uvScale,
          toWorld(f, u0, yOut0 - 0.025, wOv0), (yOut0 - 0.025) * uvScale, u0 * uvScale,
          nFront,
          skirtR, skirtG, skirtB
        );
      }
    } else {
      const segs = CATEDRAL_APRON_SEGS;
      const promW1 = 4.65;
      for (let i = 0; i < segs; i++) {
        const u0 = CATEDRAL_BLOCK_U_MIN + ((CATEDRAL_BLOCK_U_MAX - CATEDRAL_BLOCK_U_MIN) * i) / segs;
        const u1 = CATEDRAL_BLOCK_U_MIN + ((CATEDRAL_BLOCK_U_MAX - CATEDRAL_BLOCK_U_MIN) * (i + 1)) / segs;
        const yRel0 = yAtU(u0) - f.floorY;
        const yRel1 = yAtU(u1) - f.floorY;
        const nTopSlope = toWorldDir(f, -(yRel1 - yRel0), u1 - u0, 0);
        emitTopSpan(u0, promW0, promW1, yRel0, u1, promW0, promW1, yRel1, nTopSlope);
        pushOrientedQuad(
          toWorld(f, u0, yRel0 - 1.6, promW1), (yRel0 - 1.6) * uvScale, u0 * uvScale,
          toWorld(f, u1, yRel1 - 1.6, promW1), (yRel1 - 1.6) * uvScale, u1 * uvScale,
          toWorld(f, u1, yRel1, promW1), yRel1 * uvScale, u1 * uvScale,
          toWorld(f, u0, yRel0, promW1), yRel0 * uvScale, u0 * uvScale,
          nFront,
          skirtR, skirtG, skirtB
        );
      }
    }
  }

  return finalizeFastLayerBuf(buf);
}

export function emitCatedralLasMercedesNear(
  b: TileBuilding,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number,
  promenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): boolean {
  const f = resolveCatedralLasMercedesFrame(b, gradedGrid, tileSizeM, sampleHeightFn);
  emitCathedralMonument(f, wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM, sampleHeightFn, promenadeProfile);
  emitSurroundingBlock(f, wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM, sampleHeightFn);
  return true;
}

/**
 * Lightweight mid/far LOD silhouette preserving the cathedral's iconic central 3-tier tower,
 * crimson octagonal dome, lantern, cross, nave roof, rear cimborrio, and flanking block colors
 * (including the right-side white colonial Centro Comercial Caldas infill).
 */
export function emitCatedralLasMercedesMid(
  b: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const f = resolveCatedralLasMercedesFrame(b, gradedGrid, tileSizeM);
  const hw = f.halfW;
  const depth = f.depth;
  const buryRel = f.buryY - f.floorY;
  const tCenterW = -4.25;

  // Cathedral front facade + 3-aisle nave + pitched clay-tile roof
  emitFastBox(buf, f, -hw, hw, buryRel, 13.2, -3.4, 2.0, C_CREAM_WALL, C_OCHRE_TRIM);
  emitFastBox(buf, f, -hw, hw, buryRel, 9.6, -depth, -3.4, C_CREAM_WALL_SHADE, C_TERRACOTTA_ROOF);
  emitPitchedRoofU(buf, f, -6.2, 6.2, -depth, -3.0, 12.8, 17.4, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK);
  emitFastBox(buf, f, -5.8, 5.8, 9.6, 13.0, -depth, -3.4, C_CREAM_WALL_SHADE, C_TERRACOTTA_ROOF);

  // 3-tier central tower + red octagonal dome + lantern + cross
  emitFastBox(buf, f, -4.3, 4.3, 13.0, 22.9, tCenterW - 4.1, tCenterW + 4.1, C_CREAM_WALL, C_OCHRE_TRIM);
  emitFastOctagonalDrum(buf, f, 0, tCenterW, 3.9, 3.85, 22.9, 31.2, C_CREAM_WALL, C_OCHRE_TRIM, true);
  emitFastOctagonalDrum(buf, f, 0, tCenterW, 3.45, 3.4, 31.2, 38.4, C_CREAM_WALL, C_CREAM_WALL_SHADE, true);
  emitFastOctagonalDrum(buf, f, 0, tCenterW, 3.55, 1.32, 38.4, 44.2, C_DOME_RED, C_DOME_RED_DARK, true);
  emitFastOctagonalDrum(buf, f, 0, tCenterW, 1.32, 1.32, 44.2, 46.8, C_CREAM_WALL, C_OCHRE_TRIM, true);
  emitFastOctagonalDrum(buf, f, 0, tCenterW, 1.35, 0.16, 46.8, 48.0, C_DOME_RED, C_DOME_RED_DARK, true);
  emitFastBox(buf, f, -0.14, 0.14, 48.0, 50.0, tCenterW - 0.14, tCenterW + 0.14, C_CROSS);

  // Rear crossing drum (cimborrio)
  const cimbW = -depth + 12.8;
  emitFastOctagonalDrum(buf, f, 0, cimbW, 5.2, 5.1, 12.6, 20.1, C_CREAM_WALL, C_CREAM_WALL_SHADE, true);
  emitFastOctagonalDrum(buf, f, 0, cimbW, 5.4, 1.5, 20.1, 22.9, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, true);
  emitFastOctagonalDrum(buf, f, 0, cimbW, 1.5, 0.2, 22.9, 26.6, C_CREAM_WALL, C_DOME_RED, true);

  // Surrounding block mid silhouettes
  emitFastBox(buf, f, 11.21, 16.45, buryRel, 7.6, -9.7, 0.0, C_MRP_YELLOW, C_TERRACOTTA_ROOF);
  emitFastBox(buf, f, 16.45, 25.13, buryRel, 10.6, -29.1, 0.0, C_POS_YELLOW, C_POS_NAVY);
  emitFastBox(buf, f, 25.13, 31.65, buryRel, 7.9, -24.4, 0.0, C_ENC_CREAM, C_TERRACOTTA_ROOF);
  emitFastBox(buf, f, 31.65, 38.25, buryRel, 7.7, -8.2, 0.0, C_MRP_WHITE, C_TERRACOTTA_ROOF);
  emitFastBox(buf, f, -14.02, -11.21, buryRel, 9.7, -26.6, 0.0, C_ORAL_BEIGE, C_STEP_STONE);
  emitFastBox(buf, f, -26.53, -14.02, buryRel, 7.8, -13.2, 0.0, C_COL_WHITE, C_TERRACOTTA_ROOF);
  emitFastBox(buf, f, -26.53, -14.02, buryRel, 6.8, -25.6, -13.2, C_COL_WHITE, C_TERRACOTTA_DARK);
  emitFastBox(buf, f, -45.91, -26.53, buryRel, 10.2, -21.57, 0.0, C_CAL_BRICK, C_CAL_BRICK_DARK);
  return true;
}
