import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  pushFastTri,
  type FastLayerBuffer,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';

/** OSM way ID for the Basílica Metropolitana de Medellín (tile 25_27, Parque Bolívar). */
export const BASILICA_METROPOLITANA_OSM_ID = 366050226;

/**
 * Style norm passed via `aMatParams.x` to the building wall shader so exposed brickwork
 * receives the procedural brick masonry micro-relief (`styleId = 1 -> 0.25`).
 */
const BRICK_STYLE_NORM = 0.25;
const BRICK_SEED = 0.37;

/** Palette tuned to match the real Neo-Romanesque ochre-terracotta brick, granite plinth,
 *  clay barrel tile roofs, dark bronze portals, and oxidized verdigris copper spires.
 *  Vertex colors multiply against `facadeMap` (#d9d3c9), `trimMap` (#e4ded4), and `roofMap` (terracotta).
 */
const C_BRICK: readonly [number, number, number] = [0.72, 0.48, 0.31];
const C_BRICK_LIT: readonly [number, number, number] = [0.80, 0.55, 0.37];
const C_BRICK_DARK: readonly [number, number, number] = [0.54, 0.34, 0.21];
const C_BRICK_CORNICE: readonly [number, number, number] = [0.74, 0.52, 0.36];

const C_LIMESTONE: readonly [number, number, number] = [0.82, 0.77, 0.69];
const C_PLINTH: readonly [number, number, number] = [0.76, 0.73, 0.67];
const C_PLINTH_DARK: readonly [number, number, number] = [0.62, 0.59, 0.54];

const C_TERRACOTTA_ROOF: readonly [number, number, number] = [0.96, 0.87, 0.79];
const C_TERRACOTTA_DARK: readonly [number, number, number] = [0.80, 0.70, 0.62];

const C_COPPER: readonly [number, number, number] = [0.30, 0.50, 0.44];
const C_COPPER_LIGHT: readonly [number, number, number] = [0.42, 0.63, 0.56];
const C_COPPER_DARK: readonly [number, number, number] = [0.22, 0.37, 0.32];
const C_BRONZE_BELL: readonly [number, number, number] = [0.44, 0.34, 0.19];

const C_VOID: readonly [number, number, number] = [0.09, 0.08, 0.08];
const C_DOOR: readonly [number, number, number] = [0.18, 0.12, 0.08];
const C_CLOCK_DIAL: readonly [number, number, number] = [0.15, 0.18, 0.21];
const C_GOLD: readonly [number, number, number] = [0.86, 0.72, 0.40];

type RGB = readonly [number, number, number];

interface LocalFrame {
  ox: number;
  oz: number;
  /** Unit width axis (West -> East along front facade edge 13 -> 0). */
  ux: number;
  uz: number;
  /** Unit depth axis (South/front Parque Bolívar -> North/back Calle 57). */
  wx: number;
  wz: number;
  floorY: number;
  buryY: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function toWorld(frame: LocalFrame, u: number, yRel: number, w: number): Vec3 {
  return {
    x: frame.ox + frame.ux * u + frame.wx * w,
    y: frame.floorY + yRel,
    z: frame.oz + frame.uz * u + frame.wz * w,
  };
}

function toWorldDir(frame: LocalFrame, du: number, dy: number, dw: number): Vec3 {
  const x = frame.ux * du + frame.wx * dw;
  const y = dy;
  const z = frame.uz * du + frame.wz * dw;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function shadeFactorForNormal(n: Vec3): number {
  return 0.88 + 0.12 * Math.abs(n.x) + (n.y > 0.3 ? 0.06 : n.y < -0.3 ? -0.14 : 0);
}

/** Pushes an outward-oriented triangle into an `ArchLayerBuffer` with automatic CCW winding enforcement. */
function pushArchTri(
  buf: ArchLayerBuffer,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  n: Vec3,
  au: number,
  av: number,
  bu: number,
  bv: number,
  cu: number,
  cv: number,
  col: RGB,
  aoA = 1,
  aoB = 1,
  aoC = 1,
  styleNorm = BRICK_STYLE_NORM,
  seed = BRICK_SEED
): void {
  const e1x = b.x - a.x;
  const e1y = b.y - a.y;
  const e1z = b.z - a.z;
  const e2x = c.x - a.x;
  const e2y = c.y - a.y;
  const e2z = c.z - a.z;
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const flip = cx * n.x + cy * n.y + cz * n.z < 0;

  const p1 = flip ? c : b;
  const p2 = flip ? b : c;
  const u1 = flip ? cu : bu;
  const v1 = flip ? cv : bv;
  const u2 = flip ? bu : cu;
  const v2 = flip ? bv : cv;
  const ao1 = flip ? aoC : aoB;
  const ao2 = flip ? aoB : aoC;

  const sh = shadeFactorForNormal(n);
  const r = col[0] * sh;
  const g = col[1] * sh;
  const bl = col[2] * sh;

  buf.pos.push(a.x, a.y, a.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
  buf.norm.push(n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z);
  buf.uv.push(au, av, u1, v1, u2, v2);
  buf.col.push(
    r * aoA, g * aoA, bl * aoA,
    r * ao1, g * ao1, bl * ao1,
    r * ao2, g * ao2, bl * ao2
  );
  buf.matParams.push(styleNorm, seed, styleNorm, seed, styleNorm, seed);
}

function pushArchQuad(
  buf: ArchLayerBuffer,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  n: Vec3,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  col: RGB,
  ao0 = 1,
  ao1 = 1,
  styleNorm = BRICK_STYLE_NORM,
  seed = BRICK_SEED
): void {
  // a = bottom-left, b = bottom-right, c = top-right, d = top-left
  pushArchTri(buf, a, b, c, n, u0, v0, u1, v0, u1, v1, col, ao0, ao0, ao1, styleNorm, seed);
  pushArchTri(buf, a, c, d, n, u0, v0, u1, v1, u0, v1, col, ao0, ao1, ao1, styleNorm, seed);
}

/** Pushes an outward-oriented triangle into a `FastLayerBuffer` (used for terracotta roofs & mid LOD). */
function pushFastOrientedTri(
  buf: FastLayerBuffer,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  n: Vec3,
  au: number,
  av: number,
  bu: number,
  bv: number,
  cu: number,
  cv: number,
  col: RGB
): void {
  const e1x = b.x - a.x;
  const e1y = b.y - a.y;
  const e1z = b.z - a.z;
  const e2x = c.x - a.x;
  const e2y = c.y - a.y;
  const e2z = c.z - a.z;
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const flip = cx * n.x + cy * n.y + cz * n.z < 0;
  const sh = shadeFactorForNormal(n);
  const r = col[0] * sh;
  const g = col[1] * sh;
  const bl = col[2] * sh;
  if (flip) {
    pushFastTri(buf, a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z, n.x, n.y, n.z, au, av, cu, cv, bu, bv, r, g, bl);
  } else {
    pushFastTri(buf, a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, n.x, n.y, n.z, au, av, bu, bv, cu, cv, r, g, bl);
  }
}

function pushFastQuad(
  buf: FastLayerBuffer,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  n: Vec3,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  col: RGB
): void {
  pushFastOrientedTri(buf, a, b, c, n, u0, v0, u1, v0, u1, v1, col);
  pushFastOrientedTri(buf, a, c, d, n, u0, v0, u1, v1, u0, v1, col);
}

/** Adds an axis-aligned box in local church coordinates `(u, yRel, w)` into an `ArchLayerBuffer`. */
function addLocalBox(
  buf: ArchLayerBuffer,
  frame: LocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  w0: number,
  w1: number,
  col: RGB,
  opts?: {
    aoBot?: number;
    aoTop?: number;
    skipBottom?: boolean;
    skipTop?: boolean;
    uvScale?: number;
    styleNorm?: number;
  }
): void {
  const ao0 = opts?.aoBot ?? 0.86;
  const ao1 = opts?.aoTop ?? 1.02;
  const uv = opts?.uvScale ?? 0.25;
  const sn = opts?.styleNorm ?? BRICK_STYLE_NORM;

  const p000 = toWorld(frame, u0, y0, w0);
  const p100 = toWorld(frame, u1, y0, w0);
  const p101 = toWorld(frame, u1, y0, w1);
  const p001 = toWorld(frame, u0, y0, w1);
  const p010 = toWorld(frame, u0, y1, w0);
  const p110 = toWorld(frame, u1, y1, w0);
  const p111 = toWorld(frame, u1, y1, w1);
  const p011 = toWorld(frame, u0, y1, w1);

  const du = Math.abs(u1 - u0) * uv;
  const dy = Math.abs(y1 - y0) * uv;
  const dw = Math.abs(w1 - w0) * uv;

  // Front (-w)
  pushArchQuad(buf, p000, p100, p110, p010, toWorldDir(frame, 0, 0, -1), 0, 0, du, dy, col, ao0, ao1, sn);
  // Back (+w)
  pushArchQuad(buf, p101, p001, p011, p111, toWorldDir(frame, 0, 0, 1), 0, 0, du, dy, col, ao0, ao1, sn);
  // Left / West (-u)
  pushArchQuad(buf, p001, p000, p010, p011, toWorldDir(frame, -1, 0, 0), 0, 0, dw, dy, col, ao0, ao1, sn);
  // Right / East (+u)
  pushArchQuad(buf, p100, p101, p111, p110, toWorldDir(frame, 1, 0, 0), 0, 0, dw, dy, col, ao0, ao1, sn);
  if (!opts?.skipTop) {
    pushArchQuad(buf, p010, p110, p111, p011, { x: 0, y: 1, z: 0 }, 0, 0, du, dw, col, ao1, ao1, sn);
  }
  if (!opts?.skipBottom) {
    pushArchQuad(buf, p001, p101, p100, p000, { x: 0, y: -1, z: 0 }, 0, 0, du, dw, col, ao0 * 0.72, ao0 * 0.72, sn);
  }
}

/** Fast box helper for mid-ring LOD silhouette. */
function addFastLocalBox(
  buf: FastLayerBuffer,
  frame: LocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  w0: number,
  w1: number,
  wallCol: RGB,
  topCol: RGB = wallCol
): void {
  const p000 = toWorld(frame, u0, y0, w0);
  const p100 = toWorld(frame, u1, y0, w0);
  const p101 = toWorld(frame, u1, y0, w1);
  const p001 = toWorld(frame, u0, y0, w1);
  const p010 = toWorld(frame, u0, y1, w0);
  const p110 = toWorld(frame, u1, y1, w0);
  const p111 = toWorld(frame, u1, y1, w1);
  const p011 = toWorld(frame, u0, y1, w1);

  pushFastQuad(buf, p000, p100, p110, p010, toWorldDir(frame, 0, 0, -1), 0, 0, 1, 1, wallCol);
  pushFastQuad(buf, p101, p001, p011, p111, toWorldDir(frame, 0, 0, 1), 0, 0, 1, 1, wallCol);
  pushFastQuad(buf, p001, p000, p010, p011, toWorldDir(frame, -1, 0, 0), 0, 0, 1, 1, wallCol);
  pushFastQuad(buf, p100, p101, p111, p110, toWorldDir(frame, 1, 0, 0), 0, 0, 1, 1, wallCol);
  pushFastQuad(buf, p010, p110, p111, p011, { x: 0, y: 1, z: 0 }, 0, 0, 1, 1, topCol);
}

/** Adds a pitched gable roof running along the W (depth) axis with brick gable end triangles. */
function addGableRoofAlongW(
  roofBuf: FastLayerBuffer,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  yEave: number,
  yRidge: number,
  eaveOverhang = 0.55,
  emitFrontGable = true,
  emitBackGable = true,
  roofCol: RGB = C_TERRACOTTA_ROOF
): void {
  const uMid = (u0 + u1) * 0.5;
  const halfSpan = (u1 - u0) * 0.5;
  const rise = yRidge - yEave;
  const slopeLen = Math.hypot(halfSpan, rise) || 1;
  const nxSlope = rise / slopeLen;
  const nySlope = halfSpan / slopeLen;
  const vLen = (slopeLen + eaveOverhang) / 3.2;
  const uLen = Math.abs(w1 - w0 + 0.6) / 4.0;

  const wStart = w0 - 0.35;
  const wEnd = w1 + 0.35;
  const dropOver = (rise / Math.max(0.1, halfSpan)) * eaveOverhang;

  // West slope (-u facing)
  const wBot0 = toWorld(frame, u0 - eaveOverhang, yEave - dropOver, wStart);
  const wBot1 = toWorld(frame, u0 - eaveOverhang, yEave - dropOver, wEnd);
  const wTop0 = toWorld(frame, uMid, yRidge, wStart);
  const wTop1 = toWorld(frame, uMid, yRidge, wEnd);
  pushFastQuad(
    roofBuf,
    wBot1, wBot0, wTop0, wTop1,
    toWorldDir(frame, -nxSlope, nySlope, 0),
    0, 0, uLen, vLen,
    roofCol
  );

  // East slope (+u facing)
  const eBot0 = toWorld(frame, u1 + eaveOverhang, yEave - dropOver, wStart);
  const eBot1 = toWorld(frame, u1 + eaveOverhang, yEave - dropOver, wEnd);
  pushFastQuad(
    roofBuf,
    eBot0, eBot1, wTop1, wTop0,
    toWorldDir(frame, nxSlope, nySlope, 0),
    0, 0, uLen, vLen,
    roofCol
  );

  // Ridge cap tile strip (trimBuf)
  addLocalBox(trimBuf, frame, uMid - 0.34, uMid + 0.34, yRidge - 0.14, yRidge + 0.24, wStart, wEnd, C_TERRACOTTA_DARK, {
    skipBottom: true,
  });

  // Brick triangular gables + projecting raking cornice
  if (emitFrontGable) {
    pushArchTri(
      wallsBuf,
      toWorld(frame, u0, yEave, w0),
      toWorld(frame, u1, yEave, w0),
      toWorld(frame, uMid, yRidge, w0),
      toWorldDir(frame, 0, 0, -1),
      0, 0, (u1 - u0) * 0.25, 0, (u1 - u0) * 0.125, rise * 0.25,
      C_BRICK, 0.94, 0.94, 1.02
    );
    addRakingCorniceW(trimBuf, frame, u0 - 0.3, uMid, u1 + 0.3, yEave, yRidge, w0 - 0.48, w0 + 0.08);
  }
  if (emitBackGable) {
    pushArchTri(
      wallsBuf,
      toWorld(frame, u1, yEave, w1),
      toWorld(frame, u0, yEave, w1),
      toWorld(frame, uMid, yRidge, w1),
      toWorldDir(frame, 0, 0, 1),
      0, 0, (u1 - u0) * 0.25, 0, (u1 - u0) * 0.125, rise * 0.25,
      C_BRICK, 0.94, 0.94, 1.02
    );
    addRakingCorniceW(trimBuf, frame, u0 - 0.3, uMid, u1 + 0.3, yEave, yRidge, w1 - 0.08, w1 + 0.48);
  }
}

/** Raking cornice along both diagonal slopes of a W-facing triangular gable. */
function addRakingCorniceW(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  u0: number,
  uMid: number,
  u1: number,
  yEave: number,
  yRidge: number,
  w0: number,
  w1: number
): void {
  const nFront = toWorldDir(frame, 0, 0, -1);
  const nBack = toWorldDir(frame, 0, 0, 1);
  const h = 0.65;
  const emitSlope = (ua: number, ya: number, ub: number, yb: number, sideSign: number) => {
    const f0 = toWorld(frame, ua, ya - h * 0.5, w0);
    const f1 = toWorld(frame, ub, yb - h * 0.5, w0);
    const f2 = toWorld(frame, ub, yb + h * 0.5, w0);
    const f3 = toWorld(frame, ua, ya + h * 0.5, w0);
    const b0 = toWorld(frame, ua, ya - h * 0.5, w1);
    const b1 = toWorld(frame, ub, yb - h * 0.5, w1);
    const b2 = toWorld(frame, ub, yb + h * 0.5, w1);
    const b3 = toWorld(frame, ua, ya + h * 0.5, w1);
    pushArchQuad(trimBuf, f0, f1, f2, f3, nFront, 0, 0, 1, 0.3, C_BRICK_CORNICE, 0.9, 1.06, 0);
    pushArchQuad(trimBuf, b1, b0, b3, b2, nBack, 0, 0, 1, 0.3, C_BRICK_CORNICE, 0.9, 1.06, 0);
    // Top cap
    const nTop = toWorldDir(frame, sideSign * (yb - ya), Math.abs(ub - ua), 0);
    pushArchQuad(trimBuf, f3, f2, b2, b3, nTop, 0, 0, 1, 0.3, C_LIMESTONE, 1.04, 1.04, 0);
    // Underside soffit
    const nBot = toWorldDir(frame, -sideSign * (yb - ya), -Math.abs(ub - ua), 0);
    pushArchQuad(trimBuf, f1, f0, b0, b1, nBot, 0, 0, 1, 0.3, C_BRICK_DARK, 0.55, 0.55, 0);
  };
  emitSlope(u0, yEave, uMid, yRidge + 0.12, -1);
  emitSlope(uMid, yRidge + 0.12, u1, yEave, 1);
}

/** Adds a pitched gable roof running along the U (width) axis (used for transepts). */
function addGableRoofAlongU(
  roofBuf: FastLayerBuffer,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  yEave: number,
  yRidge: number,
  eaveOverhang = 0.55,
  emitWestGable = true,
  emitEastGable = true,
  roofCol: RGB = C_TERRACOTTA_ROOF
): void {
  const wMid = (w0 + w1) * 0.5;
  const halfSpan = (w1 - w0) * 0.5;
  const rise = yRidge - yEave;
  const slopeLen = Math.hypot(halfSpan, rise) || 1;
  const nwSlope = rise / slopeLen;
  const nySlope = halfSpan / slopeLen;
  const vLen = (slopeLen + eaveOverhang) / 3.2;
  const uLen = Math.abs(u1 - u0 + 0.6) / 4.0;
  const uStart = u0 - 0.35;
  const uEnd = u1 + 0.35;
  const dropOver = (rise / Math.max(0.1, halfSpan)) * eaveOverhang;

  // Front (-w) slope
  pushFastQuad(
    roofBuf,
    toWorld(frame, uStart, yEave - dropOver, w0 - eaveOverhang),
    toWorld(frame, uEnd, yEave - dropOver, w0 - eaveOverhang),
    toWorld(frame, uEnd, yRidge, wMid),
    toWorld(frame, uStart, yRidge, wMid),
    toWorldDir(frame, 0, nySlope, -nwSlope),
    0, 0, uLen, vLen,
    roofCol
  );
  // Back (+w) slope
  pushFastQuad(
    roofBuf,
    toWorld(frame, uEnd, yEave - dropOver, w1 + eaveOverhang),
    toWorld(frame, uStart, yEave - dropOver, w1 + eaveOverhang),
    toWorld(frame, uStart, yRidge, wMid),
    toWorld(frame, uEnd, yRidge, wMid),
    toWorldDir(frame, 0, nySlope, nwSlope),
    0, 0, uLen, vLen,
    roofCol
  );
  addLocalBox(trimBuf, frame, uStart, uEnd, yRidge - 0.14, yRidge + 0.24, wMid - 0.34, wMid + 0.34, C_TERRACOTTA_DARK, {
    skipBottom: true,
  });

  if (emitWestGable) {
    pushArchTri(
      wallsBuf,
      toWorld(frame, u0, yEave, w1),
      toWorld(frame, u0, yEave, w0),
      toWorld(frame, u0, yRidge, wMid),
      toWorldDir(frame, -1, 0, 0),
      0, 0, (w1 - w0) * 0.25, 0, (w1 - w0) * 0.125, rise * 0.25,
      C_BRICK, 0.94, 0.94, 1.02
    );
    addRakingCorniceU(trimBuf, frame, w0 - 0.3, wMid, w1 + 0.3, yEave, yRidge, u0 - 0.48, u0 + 0.08);
  }
  if (emitEastGable) {
    pushArchTri(
      wallsBuf,
      toWorld(frame, u1, yEave, w0),
      toWorld(frame, u1, yEave, w1),
      toWorld(frame, u1, yRidge, wMid),
      toWorldDir(frame, 1, 0, 0),
      0, 0, (w1 - w0) * 0.25, 0, (w1 - w0) * 0.125, rise * 0.25,
      C_BRICK, 0.94, 0.94, 1.02
    );
    addRakingCorniceU(trimBuf, frame, w0 - 0.3, wMid, w1 + 0.3, yEave, yRidge, u1 - 0.08, u1 + 0.48);
  }
}

function addRakingCorniceU(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  w0: number,
  wMid: number,
  w1: number,
  yEave: number,
  yRidge: number,
  u0: number,
  u1: number
): void {
  const nWest = toWorldDir(frame, -1, 0, 0);
  const nEast = toWorldDir(frame, 1, 0, 0);
  const h = 0.65;
  const emitSlope = (wa: number, ya: number, wb: number, yb: number, sideSign: number) => {
    const f0 = toWorld(frame, u0, ya - h * 0.5, wa);
    const f1 = toWorld(frame, u0, yb - h * 0.5, wb);
    const f2 = toWorld(frame, u0, yb + h * 0.5, wb);
    const f3 = toWorld(frame, u0, ya + h * 0.5, wa);
    const b0 = toWorld(frame, u1, ya - h * 0.5, wa);
    const b1 = toWorld(frame, u1, yb - h * 0.5, wb);
    const b2 = toWorld(frame, u1, yb + h * 0.5, wb);
    const b3 = toWorld(frame, u1, ya + h * 0.5, wa);
    pushArchQuad(trimBuf, f0, f1, f2, f3, nWest, 0, 0, 1, 0.3, C_BRICK_CORNICE, 0.9, 1.06, 0);
    pushArchQuad(trimBuf, b1, b0, b3, b2, nEast, 0, 0, 1, 0.3, C_BRICK_CORNICE, 0.9, 1.06, 0);
    const nTop = toWorldDir(frame, 0, Math.abs(wb - wa), sideSign * (yb - ya));
    pushArchQuad(trimBuf, f3, f2, b2, b3, nTop, 0, 0, 1, 0.3, C_LIMESTONE, 1.04, 1.04, 0);
    const nBot = toWorldDir(frame, 0, -Math.abs(wb - wa), -sideSign * (yb - ya));
    pushArchQuad(trimBuf, f1, f0, b0, b1, nBot, 0, 0, 1, 0.3, C_BRICK_DARK, 0.55, 0.55, 0);
  };
  emitSlope(w0, yEave, wMid, yRidge + 0.12, -1);
  emitSlope(wMid, yRidge + 0.12, w1, yEave, 1);
}

/** Single-slope lean-to terracotta roof for the lower side aisles and rear sacristy wings. */
function addLeanToRoofU(
  roofBuf: FastLayerBuffer,
  frame: LocalFrame,
  uLow: number,
  uHigh: number,
  w0: number,
  w1: number,
  yLow: number,
  yHigh: number,
  roofCol: RGB = C_TERRACOTTA_ROOF
): void {
  const du = uHigh - uLow;
  const rise = yHigh - yLow;
  const slopeLen = Math.hypot(du, rise) || 1;
  const sign = du >= 0 ? -1 : 1; // normal points outward away from high wall
  const n = toWorldDir(frame, sign * (rise / slopeLen), Math.abs(du) / slopeLen, 0);
  const vLen = slopeLen / 3.2;
  const uLen = Math.abs(w1 - w0) / 4.0;
  pushFastQuad(
    roofBuf,
    toWorld(frame, uLow, yLow, w0),
    toWorld(frame, uLow, yLow, w1),
    toWorld(frame, uHigh, yHigh, w1),
    toWorld(frame, uHigh, yHigh, w0),
    n,
    0, 0, uLen, vLen,
    roofCol
  );
}

/** Adds a stepped hip/pyramidal oxidized verdigris copper spire roof + 4 dormers + hip ridges. */
function addCopperPyramidSpire(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  uCenter: number,
  wCenter: number,
  halfW: number,
  yBase: number,
  yApex: number
): void {
  const u0 = uCenter - halfW;
  const u1 = uCenter + halfW;
  const w0 = wCenter - halfW;
  const w1 = wCenter + halfW;
  const rise = yApex - yBase;
  const sLen = Math.hypot(halfW, rise) || 1;
  const nh = rise / sLen;
  const nv = halfW / sLen;

  const apex = toWorld(frame, uCenter, yApex, wCenter);
  const c00 = toWorld(frame, u0, yBase, w0);
  const c10 = toWorld(frame, u1, yBase, w0);
  const c11 = toWorld(frame, u1, yBase, w1);
  const c01 = toWorld(frame, u0, yBase, w1);

  pushArchTri(trimBuf, c00, c10, apex, toWorldDir(frame, 0, nv, -nh), 0, 0, 2, 0, 1, 2, C_COPPER, 0.88, 0.88, 1.08, 0);
  pushArchTri(trimBuf, c10, c11, apex, toWorldDir(frame, nh, nv, 0), 0, 0, 2, 0, 1, 2, C_COPPER, 0.88, 0.88, 1.08, 0);
  pushArchTri(trimBuf, c11, c01, apex, toWorldDir(frame, 0, nv, nh), 0, 0, 2, 0, 1, 2, C_COPPER, 0.88, 0.88, 1.08, 0);
  pushArchTri(trimBuf, c01, c00, apex, toWorldDir(frame, -nh, nv, 0), 0, 0, 2, 0, 1, 2, C_COPPER, 0.88, 0.88, 1.08, 0);

  // Subtle horizontal copper seam bands & hip ridge ribs
  const seamT = 0.52;
  const sHalf = halfW * (1 - seamT);
  const sY = yBase + rise * seamT;
  addLocalBox(trimBuf, frame, uCenter - sHalf - 0.08, uCenter + sHalf + 0.08, sY - 0.08, sY + 0.1, wCenter - sHalf - 0.08, wCenter + sHalf + 0.08, C_COPPER_LIGHT, {
    skipBottom: true,
    skipTop: true,
    styleNorm: 0,
  });

  // 4 signature hip ribs running from base corners up to spire pedestal
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      const steps = 2;
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) / steps;
        const ru = uCenter + su * halfW * (1 - t);
        const rw = wCenter + sw * halfW * (1 - t);
        const ry = yBase + rise * t;
        addLocalBox(trimBuf, frame, ru - 0.17, ru + 0.17, ry - 0.22, ry + 0.28, rw - 0.17, rw + 0.17, C_COPPER_LIGHT, {
          styleNorm: 0,
        });
      }
    }
  }

  // 4 iconic small triangular green copper dormers (lucarnes) centered on each tower roof slope
  const dW = 1.15;
  const dH = 2.05;
  const dOff = halfW * 0.72;
  // Front & back dormers
  for (const sw of [-1, 1]) {
    const dwFace = wCenter + sw * (halfW - 0.35);
    const dwIn = wCenter + sw * dOff;
    addLocalBox(trimBuf, frame, uCenter - dW, uCenter + dW, yBase, yBase + dH, Math.min(dwFace, dwIn), Math.max(dwFace, dwIn), C_COPPER_DARK, {
      styleNorm: 0,
    });
    // Tiny dark louver inset
    addLocalBox(
      trimBuf,
      frame,
      uCenter - 0.42,
      uCenter + 0.42,
      yBase + 0.3,
      yBase + dH - 0.4,
      sw < 0 ? dwFace - 0.08 : dwFace,
      sw < 0 ? dwFace : dwFace + 0.08,
      C_VOID,
      { styleNorm: 0 }
    );
    // Triangular cap gable
    const wF = sw < 0 ? dwFace - 0.14 : dwFace + 0.14;
    pushArchTri(
      trimBuf,
      toWorld(frame, uCenter - dW - 0.2, yBase + dH, wF),
      toWorld(frame, uCenter + dW + 0.2, yBase + dH, wF),
      toWorld(frame, uCenter, yBase + dH + 1.25, wF),
      toWorldDir(frame, 0, 0, sw),
      0, 0, 1, 0, 0.5, 1,
      C_COPPER_LIGHT, 0.9, 0.9, 1.08, 0
    );
  }
  // West & east dormers
  for (const su of [-1, 1]) {
    const duFace = uCenter + su * (halfW - 0.35);
    const duIn = uCenter + su * dOff;
    addLocalBox(trimBuf, frame, Math.min(duFace, duIn), Math.max(duFace, duIn), yBase, yBase + dH, wCenter - dW, wCenter + dW, C_COPPER_DARK, {
      styleNorm: 0,
    });
    addLocalBox(
      trimBuf,
      frame,
      su < 0 ? duFace - 0.08 : duFace,
      su < 0 ? duFace : duFace + 0.08,
      yBase + 0.3,
      yBase + dH - 0.4,
      wCenter - 0.42,
      wCenter + 0.42,
      C_VOID,
      { styleNorm: 0 }
    );
    const uF = su < 0 ? duFace - 0.14 : duFace + 0.14;
    pushArchTri(
      trimBuf,
      toWorld(frame, uF, yBase + dH, wCenter - dW - 0.2),
      toWorld(frame, uF, yBase + dH, wCenter + dW + 0.2),
      toWorld(frame, uF, yBase + dH + 1.25, wCenter),
      toWorldDir(frame, su, 0, 0),
      0, 0, 1, 0, 0.5, 1,
      C_COPPER_LIGHT, 0.9, 0.9, 1.08, 0
    );
  }
}

/** Ornate blocky patina-bronze cross crowning towers, pediment, transepts, and crossing lantern. */
function addBronzeCross(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  uCenter: number,
  wCenter: number,
  yBase: number,
  height: number,
  armSpan: number,
  thick = 0.28,
  orientedAlongU = true
): void {
  // Stepped pedestal base
  addLocalBox(trimBuf, frame, uCenter - thick * 1.9, uCenter + thick * 1.9, yBase - 0.25, yBase + height * 0.18, wCenter - thick * 1.9, wCenter + thick * 1.9, C_COPPER_DARK, {
    styleNorm: 0,
  });
  // Vertical mast
  addLocalBox(trimBuf, frame, uCenter - thick, uCenter + thick, yBase + height * 0.15, yBase + height, wCenter - thick, wCenter + thick, C_COPPER_DARK, {
    styleNorm: 0,
  });
  // Crossbeam
  const armY = yBase + height * 0.66;
  const ah = thick * 0.92;
  if (orientedAlongU) {
    addLocalBox(trimBuf, frame, uCenter - armSpan * 0.5, uCenter + armSpan * 0.5, armY - ah, armY + ah, wCenter - thick, wCenter + thick, C_COPPER_DARK, {
      styleNorm: 0,
    });
  } else {
    addLocalBox(trimBuf, frame, uCenter - thick, uCenter + thick, armY - ah, armY + ah, wCenter - armSpan * 0.5, wCenter + armSpan * 0.5, C_COPPER_DARK, {
      styleNorm: 0,
    });
  }
  // Small knob finials on cross tips
  const cap = thick * 1.35;
  addLocalBox(trimBuf, frame, uCenter - cap, uCenter + cap, yBase + height - cap * 0.5, yBase + height + cap * 0.6, wCenter - cap, wCenter + cap, C_COPPER_LIGHT, {
    styleNorm: 0,
  });
}

/**
 * Adds a crisp blocky Romanesque recessed semicircular arched window/portal on any cardinal face.
 * `face = '-w' | '+w' | '-u' | '+u'`.
 */
function addRomanesqueArchOpening(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  face: '-w' | '+w' | '-u' | '+u',
  coordAlong: number,
  coordDepth: number,
  yBot: number,
  totalHeight: number,
  halfWidth: number,
  opts?: {
    hasDoor?: boolean;
    hasCentralColumn?: boolean;
    hasBell?: boolean;
    hasArchRing?: boolean;
    recessDepth?: number;
  }
): void {
  const depth = opts?.recessDepth ?? 0.34;
  const archR = Math.min(halfWidth, totalHeight * 0.42);
  const springY = yBot + totalHeight - archR;
  const hasArchRing = opts?.hasArchRing !== false;
  const segs = 4; // crisp blocky Romanesque arch curve

  // Helper mapping (along, y, normalOffset) -> local (u, y, w)
  const makePt = (a: number, y: number, d: number): Vec3 => {
    if (face === '-w') return toWorld(frame, coordAlong + a, y, coordDepth - d);
    if (face === '+w') return toWorld(frame, coordAlong - a, y, coordDepth + d);
    if (face === '-u') return toWorld(frame, coordDepth - d, y, coordAlong - a);
    return toWorld(frame, coordDepth + d, y, coordAlong + a);
  };
  const faceDir: Vec3 =
    face === '-w'
      ? toWorldDir(frame, 0, 0, -1)
      : face === '+w'
        ? toWorldDir(frame, 0, 0, 1)
        : face === '-u'
          ? toWorldDir(frame, -1, 0, 0)
          : toWorldDir(frame, 1, 0, 0);

  // Dark recessed rectangular lower backplate + semicircular top fan
  const fillCol = opts?.hasDoor ? C_DOOR : C_VOID;
  const offBack = 0.06;
  pushArchQuad(
    trimBuf,
    makePt(-halfWidth, yBot, offBack),
    makePt(halfWidth, yBot, offBack),
    makePt(halfWidth, springY, offBack),
    makePt(-halfWidth, springY, offBack),
    faceDir,
    0, 0, 1, 1,
    fillCol, 0.72, 0.90, 0
  );
  // Semicircular dark arch tympanum
  const centerTop = makePt(0, springY, offBack);
  for (let i = 0; i < segs; i++) {
    const t0 = (Math.PI * i) / segs;
    const t1 = (Math.PI * (i + 1)) / segs;
    const p0 = makePt(Math.cos(t0) * halfWidth, springY + Math.sin(t0) * archR, offBack);
    const p1 = makePt(Math.cos(t1) * halfWidth, springY + Math.sin(t1) * archR, offBack);
    pushArchTri(trimBuf, centerTop, p0, p1, faceDir, 0.5, 0, 0, 1, 1, 1, C_VOID, 0.75, 0.85, 0.85, 0);
  }

  // Deep shadow horizontal lintel across doorway under tympanum
  if (opts?.hasDoor) {
    const addBar = (a0: number, a1: number, ya: number, yb: number, d0: number, d1: number, col: RGB) => {
      if (face === '-w') {
        addLocalBox(trimBuf, frame, coordAlong + a0, coordAlong + a1, ya, yb, coordDepth - d1, coordDepth - d0, col, { styleNorm: 0 });
      } else if (face === '+w') {
        addLocalBox(trimBuf, frame, coordAlong - a1, coordAlong - a0, ya, yb, coordDepth + d0, coordDepth + d1, col, { styleNorm: 0 });
      } else if (face === '-u') {
        addLocalBox(trimBuf, frame, coordDepth - d1, coordDepth - d0, ya, yb, coordAlong - a1, coordAlong - a0, col, { styleNorm: 0 });
      } else {
        addLocalBox(trimBuf, frame, coordDepth + d0, coordDepth + d1, ya, yb, coordAlong + a0, coordAlong + a1, col, { styleNorm: 0 });
      }
    };
    addBar(-halfWidth, halfWidth, springY - 0.16, springY + 0.16, 0.04, 0.22, C_BRICK_DARK);
    // Double door frame / central stone trumeau
    if (opts.hasCentralColumn) {
      addBar(-0.24, 0.24, yBot, springY, 0.04, 0.28, C_LIMESTONE);
    } else {
      addBar(-0.1, 0.1, yBot, springY, 0.08, 0.18, C_BRICK_DARK);
    }
  }

  // Central slender colonnette for bifora belfry openings
  if (opts?.hasCentralColumn && !opts?.hasDoor) {
    const colW = Math.max(0.18, halfWidth * 0.12);
    if (face === '-w') {
      addLocalBox(trimBuf, frame, coordAlong - colW, coordAlong + colW, yBot, springY + archR * 0.6, coordDepth - 0.30, coordDepth - 0.02, C_BRICK_LIT, { styleNorm: 0 });
    } else if (face === '+w') {
      addLocalBox(trimBuf, frame, coordAlong - colW, coordAlong + colW, yBot, springY + archR * 0.6, coordDepth + 0.02, coordDepth + 0.30, C_BRICK_LIT, { styleNorm: 0 });
    } else if (face === '-u') {
      addLocalBox(trimBuf, frame, coordDepth - 0.30, coordDepth - 0.02, yBot, springY + archR * 0.6, coordAlong - colW, coordAlong + colW, C_BRICK_LIT, { styleNorm: 0 });
    } else {
      addLocalBox(trimBuf, frame, coordDepth + 0.02, coordDepth + 0.30, yBot, springY + archR * 0.6, coordAlong - colW, coordAlong + colW, C_BRICK_LIT, { styleNorm: 0 });
    }
  }

  // Hanging bronze bell silhouette inside belfry arches
  if (opts?.hasBell) {
    const bellY0 = yBot + totalHeight * 0.38;
    const bellY1 = yBot + totalHeight * 0.62;
    const bw = Math.min(0.42, halfWidth * 0.32);
    for (const side of [-0.5, 0.5]) {
      const a = side * halfWidth;
      if (face === '-w') {
        addLocalBox(trimBuf, frame, coordAlong + a - bw, coordAlong + a + bw, bellY0, bellY1, coordDepth - 0.24, coordDepth - 0.08, C_BRONZE_BELL, { styleNorm: 0 });
      } else if (face === '+w') {
        addLocalBox(trimBuf, frame, coordAlong - a - bw, coordAlong - a + bw, bellY0, bellY1, coordDepth + 0.08, coordDepth + 0.24, C_BRONZE_BELL, { styleNorm: 0 });
      } else if (face === '-u') {
        addLocalBox(trimBuf, frame, coordDepth - 0.24, coordDepth - 0.08, bellY0, bellY1, coordAlong - a - bw, coordAlong - a + bw, C_BRONZE_BELL, { styleNorm: 0 });
      } else {
        addLocalBox(trimBuf, frame, coordDepth + 0.08, coordDepth + 0.24, bellY0, bellY1, coordAlong + a - bw, coordAlong + a + bw, C_BRONZE_BELL, { styleNorm: 0 });
      }
    }
  }

  // Raised brick/stone archivolt frame (jamb piers + stepped semicircular arch ring)
  if (hasArchRing) {
    const ringW = Math.max(0.28, halfWidth * 0.22);
    const out = depth;
    const putJamb = (side: number) => {
      const a0 = side * halfWidth;
      const a1 = side * (halfWidth + ringW);
      const amin = Math.min(a0, a1);
      const amax = Math.max(a0, a1);
      if (face === '-w') {
        addLocalBox(trimBuf, frame, coordAlong + amin, coordAlong + amax, yBot, springY + 0.05, coordDepth - out, coordDepth + 0.02, C_BRICK_LIT, { styleNorm: 0 });
      } else if (face === '+w') {
        addLocalBox(trimBuf, frame, coordAlong - amax, coordAlong - amin, yBot, springY + 0.05, coordDepth - 0.02, coordDepth + out, C_BRICK_LIT, { styleNorm: 0 });
      } else if (face === '-u') {
        addLocalBox(trimBuf, frame, coordDepth - out, coordDepth + 0.02, yBot, springY + 0.05, coordAlong - amax, coordAlong - amin, C_BRICK_LIT, { styleNorm: 0 });
      } else {
        addLocalBox(trimBuf, frame, coordDepth - 0.02, coordDepth + out, yBot, springY + 0.05, coordAlong + amin, coordAlong + amax, C_BRICK_LIT, { styleNorm: 0 });
      }
    };
    putJamb(-1);
    putJamb(1);

    // Blocky arch ring segments
    const rOutW = halfWidth + ringW;
    const rOutH = archR + ringW;
    for (let i = 0; i < segs; i++) {
      const t0 = (Math.PI * i) / segs;
      const t1 = (Math.PI * (i + 1)) / segs;
      const c0 = Math.cos(t0), s0 = Math.sin(t0);
      const c1 = Math.cos(t1), s1 = Math.sin(t1);
      // Front face of archivolt ring
      pushArchQuad(
        trimBuf,
        makePt(c0 * halfWidth, springY + s0 * archR, out),
        makePt(c0 * rOutW, springY + s0 * rOutH, out),
        makePt(c1 * rOutW, springY + s1 * rOutH, out),
        makePt(c1 * halfWidth, springY + s1 * archR, out),
        faceDir,
        0, 0, 1, 0.4,
        C_BRICK_LIT, 0.90, 1.06, 0
      );
      // Inner soffit rim connecting ring face back to dark recess
      const innerN = toWorldDir(
        frame,
        face === '-w' ? -(c0 + c1) * 0.5 : face === '+w' ? (c0 + c1) * 0.5 : 0,
        -(s0 + s1) * 0.5,
        face === '-u' ? (c0 + c1) * 0.5 : face === '+u' ? -(c0 + c1) * 0.5 : 0
      );
      pushArchQuad(
        trimBuf,
        makePt(c0 * halfWidth, springY + s0 * archR, 0.02),
        makePt(c0 * halfWidth, springY + s0 * archR, out),
        makePt(c1 * halfWidth, springY + s1 * archR, out),
        makePt(c1 * halfWidth, springY + s1 * archR, 0.02),
        innerN,
        0, 0, 1, 0.25,
        C_BRICK_DARK, 0.55, 0.72, 0
      );
      // Outer rim connecting ring top back to wall
      const outerN = { x: -innerN.x, y: -innerN.y, z: -innerN.z };
      pushArchQuad(
        trimBuf,
        makePt(c0 * rOutW, springY + s0 * rOutH, out),
        makePt(c0 * rOutW, springY + s0 * rOutH, 0.0),
        makePt(c1 * rOutW, springY + s1 * rOutH, 0.0),
        makePt(c1 * rOutW, springY + s1 * rOutH, out),
        outerN,
        0, 0, 1, 0.25,
        C_BRICK_CORNICE, 0.85, 1.04, 0
      );
    }
  }

  // Projecting stone sill beneath window openings
  if (!opts?.hasDoor) {
    const sw = halfWidth + 0.34;
    const sd = depth + 0.10;
    if (face === '-w') {
      addLocalBox(trimBuf, frame, coordAlong - sw, coordAlong + sw, yBot - 0.24, yBot + 0.04, coordDepth - sd, coordDepth + 0.02, C_LIMESTONE, { styleNorm: 0 });
    } else if (face === '+w') {
      addLocalBox(trimBuf, frame, coordAlong - sw, coordAlong + sw, yBot - 0.24, yBot + 0.04, coordDepth - 0.02, coordDepth + sd, C_LIMESTONE, { styleNorm: 0 });
    } else if (face === '-u') {
      addLocalBox(trimBuf, frame, coordDepth - sd, coordDepth + 0.02, yBot - 0.24, yBot + 0.04, coordAlong - sw, coordAlong + sw, C_LIMESTONE, { styleNorm: 0 });
    } else {
      addLocalBox(trimBuf, frame, coordDepth - 0.02, coordDepth + sd, yBot - 0.24, yBot + 0.04, coordAlong - sw, coordAlong + sw, C_LIMESTONE, { styleNorm: 0 });
    }
  }
}

/** Circular stone medallion / clock dial on front or back W-facing gable walls. */
function addCircularDiscW(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  uCenter: number,
  yCenter: number,
  wFace: number,
  faceSign: -1 | 1,
  radius: number,
  isClock: boolean
): void {
  const segs = 12;
  const n = toWorldDir(frame, 0, 0, faceSign);
  const wOuter = wFace + faceSign * 0.28;
  const wInner = wFace + faceSign * 0.34;
  const rInner = radius * 0.78;
  const cIn = toWorld(frame, uCenter, yCenter, wInner);

  for (let i = 0; i < segs; i++) {
    const a0 = (Math.PI * 2 * i) / segs;
    const a1 = (Math.PI * 2 * (i + 1)) / segs;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    // Outer pale limestone bezel ring
    pushArchQuad(
      trimBuf,
      toWorld(frame, uCenter + c0 * rInner, yCenter + s0 * rInner, wOuter),
      toWorld(frame, uCenter + c0 * radius, yCenter + s0 * radius, wOuter),
      toWorld(frame, uCenter + c1 * radius, yCenter + s1 * radius, wOuter),
      toWorld(frame, uCenter + c1 * rInner, yCenter + s1 * rInner, wOuter),
      n,
      0, 0, 1, 0.3,
      C_LIMESTONE, 0.94, 1.04, 0
    );
    // Inner dial / rose disc
    pushArchTri(
      trimBuf,
      cIn,
      toWorld(frame, uCenter + c0 * rInner, yCenter + s0 * rInner, wInner),
      toWorld(frame, uCenter + c1 * rInner, yCenter + s1 * rInner, wInner),
      n,
      0.5, 0.5, 0.5 + c0 * 0.5, 0.5 + s0 * 0.5, 0.5 + c1 * 0.5, 0.5 + s1 * 0.5,
      isClock ? C_CLOCK_DIAL : C_BRICK_DARK,
      0.9, 0.9, 0.9, 0
    );
  }
  if (isClock) {
    // Stylized clock hands at ~10:10 + center pin + 4 cardinal ticks
    const wHand = wFace + faceSign * 0.42;
    addLocalBox(trimBuf, frame, uCenter - 0.16, uCenter + 0.16, yCenter - 0.16, yCenter + 0.16, Math.min(wInner, wHand), Math.max(wInner, wHand), C_GOLD, { styleNorm: 0 });
    // Hour hand (up-left) & minute hand (up-right)
    pushArchQuad(
      trimBuf,
      toWorld(frame, uCenter - 0.09, yCenter - 0.09, wHand),
      toWorld(frame, uCenter + 0.09, yCenter + 0.09, wHand),
      toWorld(frame, uCenter - rInner * 0.48 + 0.08, yCenter + rInner * 0.40 + 0.08, wHand),
      toWorld(frame, uCenter - rInner * 0.48 - 0.08, yCenter + rInner * 0.40 - 0.08, wHand),
      n, 0, 0, 1, 1, C_LIMESTONE, 1, 1, 0
    );
    pushArchQuad(
      trimBuf,
      toWorld(frame, uCenter - 0.07, yCenter + 0.07, wHand),
      toWorld(frame, uCenter + 0.07, yCenter - 0.07, wHand),
      toWorld(frame, uCenter + rInner * 0.56 + 0.07, yCenter + rInner * 0.52 - 0.07, wHand),
      toWorld(frame, uCenter + rInner * 0.56 - 0.07, yCenter + rInner * 0.52 + 0.07, wHand),
      n, 0, 0, 1, 1, C_LIMESTONE, 1, 1, 0
    );
    // 4 cardinal hour ticks
    for (const [du, dy] of [[0, rInner * 0.78], [0, -rInner * 0.78], [rInner * 0.78, 0], [-rInner * 0.78, 0]]) {
      addLocalBox(trimBuf, frame, uCenter + du - 0.14, uCenter + du + 0.14, yCenter + dy - 0.14, yCenter + dy + 0.14, Math.min(wInner, wHand), Math.max(wInner, wHand), C_GOLD, { styleNorm: 0 });
    }
  }
}

/** Projects horizontal dentil cornice band around a local box perimeter. */
function addBoxCornice(
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  yBot: number,
  yTop: number,
  out: number,
  col: RGB = C_BRICK_CORNICE,
  withDentils = true
): void {
  addLocalBox(trimBuf, frame, u0 - out, u1 + out, yBot, yTop, w0 - out, w1 + out, col, {
    aoBot: 0.56,
    aoTop: 1.08,
    styleNorm: 0,
  });
  const dentH = Math.max(0.28, (yTop - yBot) * 0.52);
  if (withDentils) {
    const dentOut = out * 0.68;
    const step = 3.4;
    for (let u = u0 + 1.2; u < u1 - 0.8; u += step) {
      addLocalBox(trimBuf, frame, u - 0.36, u + 0.36, yBot - dentH, yBot, w0 - dentOut, w0 + 0.02, C_BRICK_DARK, { styleNorm: 0, skipTop: true });
      addLocalBox(trimBuf, frame, u - 0.36, u + 0.36, yBot - dentH, yBot, w1 - 0.02, w1 + dentOut, C_BRICK_DARK, { styleNorm: 0, skipTop: true });
    }
    for (let w = w0 + 1.2; w < w1 - 0.8; w += step) {
      addLocalBox(trimBuf, frame, u0 - dentOut, u0 + 0.02, yBot - dentH, yBot, w - 0.36, w + 0.36, C_BRICK_DARK, { styleNorm: 0, skipTop: true });
      addLocalBox(trimBuf, frame, u1 - 0.02, u1 + dentOut, yBot - dentH, yBot, w - 0.36, w + 0.36, C_BRICK_DARK, { styleNorm: 0, skipTop: true });
    }
  }
}

/**
 * Derives the exact local coordinate frame `(u, w)` and grounding datum (`floorY`, `buryY`)
 * directly from the OSM polygon of building `366050226` (tile 25_27).
 */
export function resolveBasilicaFrame(
  b: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): LocalFrame | null {
  const poly = b.polyDm;
  const n = Math.floor(poly.length / 2);
  if (n < 14) return null;

  // Vertex 13 -> 0 is the exact South-Southwest main facade facing Parque Bolívar (Calle 56).
  const p13x = poly[13 * 2] * 0.1;
  const p13z = poly[13 * 2 + 1] * 0.1;
  const p0x = poly[0] * 0.1;
  const p0z = poly[1] * 0.1;
  const p7x = poly[7 * 2] * 0.1;
  const p7z = poly[7 * 2 + 1] * 0.1;

  const vx = p0x - p13x;
  const vz = p0z - p13z;
  const vLen = Math.hypot(vx, vz);
  if (vLen < 10) return null;
  const ux = vx / vLen;
  const uz = vz / vLen;

  // Shift +4.4m East (+u toward Carrera 48) so the West transept & rear sacristy
  // completely clear Carrera 49 and Calle 56A while staying centered in the block.
  const lateralShiftM = 4.4;
  const ox = (p13x + p0x) * 0.5 + ux * lateralShiftM;
  const oz = (p13z + p0z) * 0.5 + uz * lateralShiftM;

  // Perpendicular axis pointing INTO the church toward edge 7 -> 8 (North / Calle 57)
  let wx = uz;
  let wz = -ux;
  if ((p7x - ox) * wx + (p7z - oz) * wz < 0) {
    wx = -wx;
    wz = -wz;
  }

  const baseGameY = dmToGameY(b.baseYdm);
  let buryY = baseGameY - BUILDING_BURY_DEPTH_M - 1.5;

  // Pick floorY so all three front entrance portals sit flush above the graded plaza terrain
  // while keeping the foundation plinth grounded everywhere around the perimeter.
  let floorY = baseGameY + 0.5;
  if (gradedGrid) {
    const sample = (u: number, w: number) =>
      sampleLocalTileHeightY(gradedGrid, tileSizeM, ox + ux * u + wx * w, oz + uz * u + wz * w);
    const portalLeftY = sample(-14.2, -1.0);
    const portalMidY = sample(0, -1.0);
    const portalRightY = sample(14.2, -1.0);
    const maxPortalY = Math.max(portalLeftY, portalMidY, portalRightY);
    const minPerimeterY = Math.min(
      portalLeftY,
      portalRightY,
      sample(-27.2, 0),
      sample(27.2, 0),
      sample(-29.0, 98),
      sample(29.0, 98)
    );
    floorY = maxPortalY + 0.25;
    buryY = Math.min(baseGameY, minPerimeterY) - BUILDING_BURY_DEPTH_M - 1.5;
  }

  return { ox, oz, ux, uz, wx, wz, floorY, buryY };
}

/** Builds one of the iconic Neo-Romanesque twin bell towers of the Basílica Metropolitana. */
function emitTwinBellTower(
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  frame: LocalFrame,
  uCenter: number,
  sideSign: -1 | 1 // -1 = West tower (Junín), +1 = East tower (Ecuador)
): void {
  const halfW = 5.8;
  const u0 = uCenter - halfW;
  const u1 = uCenter + halfW;
  const w0 = 0.0;
  const w1 = 11.6;
  const wMid = (w0 + w1) * 0.5;
  const outerFace: '-u' | '+u' = sideSign < 0 ? '-u' : '+u';
  const outerU = sideSign < 0 ? u0 : u1;

  // Tier 1: Lower portal base (0 .. 14.5m)
  addLocalBox(wallsBuf, frame, u0, u1, 0, 14.5, w0, w1, C_BRICK, { skipBottom: true, skipTop: true });
  // Granite plinth collar
  addLocalBox(trimBuf, frame, u0 - 0.18, u1 + 0.18, -0.1, 1.3, w0 - 0.18, w1 + 0.18, C_PLINTH, { styleNorm: 0 });
  // Heavy corner brick pilasters rising up through tier 3
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      const pu = su < 0 ? u0 : u1;
      const pw = sw < 0 ? w0 : w1;
      addLocalBox(wallsBuf, frame, pu - 0.95, pu + 0.95, 0, 32.8, pw - 0.95, pw + 0.95, C_BRICK_LIT, { skipBottom: true });
    }
  }
  // Secondary arched front portal doorway
  addRomanesqueArchOpening(trimBuf, frame, '-w', uCenter, w0, 0.0, 8.2, 2.35, {
    hasDoor: true,
    hasArchRing: true,
    recessDepth: 0.42,
  });
  // Row of 3 signature small square recessed windows above each side portal
  for (const du of [-2.4, 0, 2.4]) {
    addLocalBox(trimBuf, frame, uCenter + du - 0.34, uCenter + du + 0.34, 10.6, 11.6, w0 - 0.16, w0 + 0.04, C_VOID, { styleNorm: 0 });
    addLocalBox(trimBuf, frame, uCenter + du - 0.52, uCenter + du + 0.52, 10.42, 11.78, w0 - 0.08, w0 + 0.04, C_BRICK_LIT, { styleNorm: 0 });
  }
  // Horizontal string-course cornice above Tier 1
  addBoxCornice(trimBuf, frame, u0, u1, w0, w1, 14.1, 15.0, 0.42, C_BRICK_CORNICE, true);

  // Tier 2: Mid Romanesque gallery (14.5 .. 27.6m)
  addLocalBox(wallsBuf, frame, u0 + 0.1, u1 - 0.1, 14.5, 27.6, w0 + 0.1, w1 - 0.1, C_BRICK, { skipBottom: true, skipTop: true });
  // Pair of tall narrow blind/lancet arches on front face
  for (const du of [-2.35, 2.35]) {
    addRomanesqueArchOpening(trimBuf, frame, '-w', uCenter + du, w0 + 0.1, 18.2, 7.6, 1.05, {
      hasCentralColumn: false,
      recessDepth: 0.34,
    });
  }
  // Pair of arches on outer side face (West/East)
  for (const dw of [-2.35, 2.35]) {
    addRomanesqueArchOpening(trimBuf, frame, outerFace, wMid + dw, outerU + (sideSign < 0 ? 0.1 : -0.1), 18.2, 7.6, 1.05, {
      recessDepth: 0.34,
    });
  }
  // Cornice separating Tier 2 and Blind Arcade Tier 3
  addBoxCornice(trimBuf, frame, u0, u1, w0, w1, 27.2, 28.1, 0.48, C_BRICK_CORNICE, true);

  // Tier 3: Blind arcade transition band (27.6 .. 33.2m) + 4 stepped corner pinnacles
  addLocalBox(wallsBuf, frame, u0 + 0.25, u1 - 0.25, 27.6, 33.2, w0 + 0.25, w1 - 0.25, C_BRICK, { skipBottom: true, skipTop: true });
  for (let i = -2; i <= 2; i++) {
    const off = i * 1.75;
    addRomanesqueArchOpening(trimBuf, frame, '-w', uCenter + off, w0 + 0.25, 29.0, 2.9, 0.50, { recessDepth: 0.22 });
    addRomanesqueArchOpening(trimBuf, frame, '+w', uCenter + off, w1 - 0.25, 29.0, 2.9, 0.50, { recessDepth: 0.22 });
    addRomanesqueArchOpening(trimBuf, frame, '-u', wMid + off, u0 + 0.25, 29.0, 2.9, 0.50, { recessDepth: 0.22 });
    addRomanesqueArchOpening(trimBuf, frame, '+u', wMid + off, u1 - 0.25, 29.0, 2.9, 0.50, { recessDepth: 0.22 });
  }
  // 4 signature corner pinnacle turrets flanking the belfry transition
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      const pu = uCenter + su * (halfW - 0.55);
      const pw = wMid + sw * (halfW - 0.55);
      addLocalBox(wallsBuf, frame, pu - 0.85, pu + 0.85, 32.0, 35.2, pw - 0.85, pw + 0.85, C_BRICK_LIT);
      addLocalBox(trimBuf, frame, pu - 0.98, pu + 0.98, 35.0, 35.45, pw - 0.98, pw + 0.98, C_LIMESTONE, { styleNorm: 0 });
      // Tiny pyramid stone finial cap
      const pTop = toWorld(frame, pu, 36.8, pw);
      const pb00 = toWorld(frame, pu - 0.72, 35.45, pw - 0.72);
      const pb10 = toWorld(frame, pu + 0.72, 35.45, pw - 0.72);
      const pb11 = toWorld(frame, pu + 0.72, 35.45, pw + 0.72);
      const pb01 = toWorld(frame, pu - 0.72, 35.45, pw + 0.72);
      pushArchTri(trimBuf, pb00, pb10, pTop, toWorldDir(frame, 0, 0.45, -0.9), 0, 0, 1, 0, 0.5, 1, C_LIMESTONE, 0.9, 0.9, 1.08, 0);
      pushArchTri(trimBuf, pb10, pb11, pTop, toWorldDir(frame, 0.9, 0.45, 0), 0, 0, 1, 0, 0.5, 1, C_LIMESTONE, 0.9, 0.9, 1.08, 0);
      pushArchTri(trimBuf, pb11, pb01, pTop, toWorldDir(frame, 0, 0.45, 0.9), 0, 0, 1, 0, 0.5, 1, C_LIMESTONE, 0.9, 0.9, 1.08, 0);
      pushArchTri(trimBuf, pb01, pb00, pTop, toWorldDir(frame, -0.9, 0.45, 0), 0, 0, 1, 0, 0.5, 1, C_LIMESTONE, 0.9, 0.9, 1.08, 0);
    }
  }
  addBoxCornice(trimBuf, frame, u0 + 0.15, u1 - 0.15, w0 + 0.15, w1 - 0.15, 32.8, 33.6, 0.48, C_BRICK_CORNICE, false);

  // Tier 4: Open Belfry (33.2 .. 43.2m) — slightly inset with twin bifora arches & hanging bells on all 4 faces
  const bHalf = 5.15;
  const bu0 = uCenter - bHalf;
  const bu1 = uCenter + bHalf;
  const bw0 = wMid - bHalf;
  const bw1 = wMid + bHalf;
  addLocalBox(wallsBuf, frame, bu0, bu1, 33.2, 43.2, bw0, bw1, C_BRICK, { skipBottom: true, skipTop: true });
  // Corner pilasters on belfry
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      const pu = uCenter + su * bHalf;
      const pw = wMid + sw * bHalf;
      addLocalBox(wallsBuf, frame, pu - 0.68, pu + 0.68, 33.2, 43.2, pw - 0.68, pw + 0.68, C_BRICK_LIT, { skipBottom: true });
    }
  }
  for (const off of [-2.15, 2.15]) {
    const bOpts = { hasCentralColumn: true, hasBell: true, recessDepth: 0.36 };
    addRomanesqueArchOpening(trimBuf, frame, '-w', uCenter + off, bw0, 34.4, 7.2, 1.38, bOpts);
    addRomanesqueArchOpening(trimBuf, frame, '+w', uCenter + off, bw1, 34.4, 7.2, 1.38, bOpts);
    addRomanesqueArchOpening(trimBuf, frame, '-u', wMid + off, bu0, 34.4, 7.2, 1.38, bOpts);
    addRomanesqueArchOpening(trimBuf, frame, '+u', wMid + off, bu1, 34.4, 7.2, 1.38, bOpts);
  }

  // Tier 5: Heavy projecting corbel crown cornice & limestone parapet lip (43.2 .. 45.2m)
  addBoxCornice(trimBuf, frame, bu0, bu1, bw0, bw1, 42.9, 44.3, 0.72, C_BRICK_CORNICE, true);
  addLocalBox(trimBuf, frame, bu0 - 0.42, bu1 + 0.42, 44.3, 45.15, bw0 - 0.42, bw1 + 0.42, C_LIMESTONE, { styleNorm: 0 });

  // Tier 6: Iconic Verdigris Green Oxidized Copper Pyramidal Spire + 4 Dormers + Bronze Cross
  addCopperPyramidSpire(trimBuf, frame, uCenter, wMid, bHalf + 0.25, 45.15, 53.2);
  addBronzeCross(trimBuf, frame, uCenter, wMid, 53.0, 5.2, 2.8, 0.30, true);
}

/**
 * Emits the complete remodeled Basílica Metropolitana de Medellín directly into the tile's
 * shared `wallsBuf`, `trimBuf`, and `roofBuf` batches (zero extra draw calls or textures).
 */
export function emitBasilicaMetropolitanaNear(
  b: TileBuilding,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const frame = resolveBasilicaFrame(b, gradedGrid, tileSizeM);
  if (!frame) return false;

  const buryRel = frame.buryY - frame.floorY;

  // ---------------------------------------------------------------------------
  // 1. MONUMENTAL GRANITE PODIUM / PLINTH & FRONT ATRIO STAIRCASE
  //    Covers the full OSM cross footprint down to buryY (watertight on steep DEM slopes).
  // ---------------------------------------------------------------------------
  // Front block (towers + corner bastions)
  addLocalBox(trimBuf, frame, -27.2, 27.2, buryRel, 0.2, -0.15, 11.8, C_PLINTH, { styleNorm: 0, skipBottom: true });
  // Nave + side aisles
  addLocalBox(trimBuf, frame, -21.4, 21.4, buryRel, 0.2, 11.8, 51.6, C_PLINTH, { styleNorm: 0, skipBottom: true });
  // Transept
  addLocalBox(trimBuf, frame, -29.2, 29.2, buryRel, 0.2, 51.2, 71.2, C_PLINTH, { styleNorm: 0, skipBottom: true });
  // Choir & rear sacristies (Calle 57 side)
  addLocalBox(trimBuf, frame, -29.0, 29.0, buryRel, 0.2, 71.2, 97.6, C_PLINTH, { styleNorm: 0, skipBottom: true });
  // Stepped monumental granite front stairs descending onto the Parque Bolívar plaza side
  for (let s = 0; s < 5; s++) {
    const stepTop = -s * 0.55;
    const stepW0 = -0.75 - s * 0.68;
    const stepW1 = stepW0 + 0.72;
    addLocalBox(
      trimBuf,
      frame,
      -21.5 - s * 0.4,
      21.5 + s * 0.4,
      buryRel,
      stepTop,
      stepW0,
      stepW1,
      s % 2 === 0 ? C_PLINTH : C_PLINTH_DARK,
      { styleNorm: 0, skipBottom: true }
    );
  }

  // ---------------------------------------------------------------------------
  // 2. LOWER OUTER CORNER BASTIONS / NARTHEX WINGS (left & right of twin towers)
  // ---------------------------------------------------------------------------
  for (const side of [-1, 1] as const) {
    const u0 = side < 0 ? -27.1 : 20.0;
    const u1 = side < 0 ? -20.0 : 27.1;
    const uMid = (u0 + u1) * 0.5;
    const outerFace: '-u' | '+u' = side < 0 ? '-u' : '+u';
    const outerU = side < 0 ? u0 : u1;

    addLocalBox(wallsBuf, frame, u0, u1, 0, 15.2, 0.0, 11.8, C_BRICK, { skipBottom: true });
    addLocalBox(trimBuf, frame, u0 - 0.16, u1 + 0.16, -0.1, 1.3, -0.16, 11.8, C_PLINTH, { styleNorm: 0 });
    // Vertical brick corner pilasters
    addLocalBox(wallsBuf, frame, outerU - 0.55, outerU + 0.55, 0, 15.2, -0.25, 0.85, C_BRICK_LIT, { skipBottom: true });
    // Narrow vertical slit windows on front & outer faces (exact detail from photos 2 & 5)
    for (const wy of [4.2, 9.6]) {
      addLocalBox(trimBuf, frame, uMid - 0.24, uMid + 0.24, wy, wy + 2.1, -0.16, 0.04, C_VOID, { styleNorm: 0 });
      addLocalBox(trimBuf, frame, outerU - 0.16 * (side < 0 ? 1 : 0), outerU + 0.16 * (side > 0 ? 1 : 0), wy, wy + 2.1, 4.0, 4.5, C_VOID, { styleNorm: 0 });
    }
    addBoxCornice(trimBuf, frame, u0, u1, 0.0, 11.8, 14.6, 15.5, 0.42, C_BRICK_CORNICE, true);
    // Pitched/hipped terracotta clay roof capping each outer corner wing
    addLeanToRoofU(
      roofBuf,
      frame,
      side < 0 ? u0 - 0.45 : u1 + 0.45,
      side < 0 ? u1 + 0.1 : u0 - 0.1,
      -0.4,
      12.1,
      15.4,
      18.6,
      C_TERRACOTTA_ROOF
    );
  }

  // ---------------------------------------------------------------------------
  // 3. TWIN BELL TOWERS (Torres Gemelas)
  // ---------------------------------------------------------------------------
  emitTwinBellTower(wallsBuf, trimBuf, frame, -14.2, -1);
  emitTwinBellTower(wallsBuf, trimBuf, frame, 14.2, 1);

  // ---------------------------------------------------------------------------
  // 4. CENTRAL FRONT BAY (Grand Arch Portal + 3 Lancet Windows + Clock Pediment)
  // ---------------------------------------------------------------------------
  addLocalBox(wallsBuf, frame, -8.5, 8.5, 0, 26.8, 0.2, 11.8, C_BRICK, { skipBottom: true, skipTop: true });
  // Granite plinth matching towers
  addLocalBox(trimBuf, frame, -8.5, 8.5, -0.1, 1.3, 0.04, 1.2, C_PLINTH, { styleNorm: 0 });
  // Grand central semicircular portal arch (10.5m wide x 12.2m tall!) with stone trumeau
  addRomanesqueArchOpening(trimBuf, frame, '-w', 0, 0.2, 0.0, 12.4, 4.85, {
    hasDoor: true,
    hasCentralColumn: true,
    hasArchRing: true,
    recessDepth: 0.65,
  });
  // Flanking small circular stone medallions on either side of the central arch (photos 4 & 5)
  addCircularDiscW(trimBuf, frame, -6.65, 10.6, 0.2, -1, 0.92, false);
  addCircularDiscW(trimBuf, frame, 6.65, 10.6, 0.2, -1, 0.92, false);
  // Horizontal molded string course across the central facade
  addLocalBox(trimBuf, frame, -8.6, 8.6, 13.9, 15.0, -0.35, 0.4, C_BRICK_CORNICE, { styleNorm: 0 });
  // Signature trio of tall arched windows in the upper front bay
  for (const wu of [-4.15, 0, 4.15]) {
    addRomanesqueArchOpening(trimBuf, frame, '-w', wu, 0.2, 16.8, 8.1, 1.12, {
      recessDepth: 0.42,
    });
  }
  // Eave cornice at base of triangular pediment
  addLocalBox(trimBuf, frame, -8.8, 8.8, 26.2, 26.9, -0.45, 0.35, C_BRICK_CORNICE, { styleNorm: 0 });
  // Triangular front pediment + raking cornice + iconic Circular Clock + Apex Bronze Cross
  addGableRoofAlongW(roofBuf, wallsBuf, trimBuf, frame, -10.5, 10.5, 0.2, 51.4, 26.8, 34.4, 0.55, true, false);
  addCircularDiscW(trimBuf, frame, 0, 30.2, 0.2, -1, 2.05, true);
  addBronzeCross(trimBuf, frame, 0, 0.2, 34.3, 3.8, 2.1, 0.22, true);

  // ---------------------------------------------------------------------------
  // 5. MAIN HIGH NAVE & LOWER SIDE AISLES (w = 11.6 .. 51.4m)
  // ---------------------------------------------------------------------------
  addLocalBox(wallsBuf, frame, -10.5, 10.5, 0, 26.8, 11.6, 51.4, C_BRICK, { skipBottom: true, skipTop: true });
  // Clerestory arched windows & pilasters along both upper nave walls
  for (let i = 0; i < 6; i++) {
    const wc = 15.4 + i * 6.0;
    addRomanesqueArchOpening(trimBuf, frame, '-u', wc, -10.5, 20.6, 4.1, 0.72, { recessDepth: 0.24 });
    addRomanesqueArchOpening(trimBuf, frame, '+u', wc, 10.5, 20.6, 4.1, 0.72, { recessDepth: 0.24 });
    if (i < 5) {
      const wp = wc + 3.0;
      addLocalBox(wallsBuf, frame, -10.82, -10.45, 18.8, 26.4, wp - 0.36, wp + 0.36, C_BRICK_LIT, { skipBottom: true });
      addLocalBox(wallsBuf, frame, 10.45, 10.82, 18.8, 26.4, wp - 0.36, wp + 0.36, C_BRICK_LIT, { skipBottom: true });
    }
  }
  addBoxCornice(trimBuf, frame, -10.5, 10.5, 11.6, 51.4, 26.2, 26.95, 0.36, C_BRICK_CORNICE, false);

  // Side aisles (West u=-21.1..-10.5, East u=10.5..21.1) with pitched terracotta lean-to roofs & arcade
  for (const side of [-1, 1] as const) {
    const u0 = side < 0 ? -21.1 : 10.5;
    const u1 = side < 0 ? -10.5 : 21.1;
    const outerU = side < 0 ? u0 : u1;
    const face: '-u' | '+u' = side < 0 ? '-u' : '+u';
    addLocalBox(wallsBuf, frame, u0, u1, 0, 14.8, 11.6, 51.4, C_BRICK, { skipBottom: true, skipTop: true });
    addLocalBox(trimBuf, frame, outerU - 0.16, outerU + 0.16, -0.1, 1.3, 11.6, 51.4, C_PLINTH, { styleNorm: 0 });
    addBoxCornice(trimBuf, frame, u0, u1, 11.6, 51.4, 14.1, 15.0, 0.38, C_BRICK_CORNICE, true);
    // Rhythmic side aisle blind arcade + tall narrow windows + pilasters
    for (let i = 0; i < 6; i++) {
      const wc = 15.4 + i * 6.0;
      addRomanesqueArchOpening(trimBuf, frame, face, wc, outerU, 4.4, 7.6, 1.45, { recessDepth: 0.30 });
      const wp = wc + 3.0;
      if (i < 5) {
        addLocalBox(wallsBuf, frame, outerU - 0.36, outerU + 0.36, 0, 14.5, wp - 0.42, wp + 0.42, C_BRICK_LIT, { skipBottom: true });
      }
    }
    addLeanToRoofU(
      roofBuf,
      frame,
      side < 0 ? outerU - 0.52 : outerU + 0.52,
      side < 0 ? -10.5 : 10.5,
      11.4,
      51.5,
      14.7,
      19.3,
      C_TERRACOTTA_ROOF
    );
  }

  // ---------------------------------------------------------------------------
  // 6. TRANSEPT WINGS (Crucero, w = 51.2 .. 71.2m, symmetric u = -29.0 .. +29.0m)
  // ---------------------------------------------------------------------------
  addLocalBox(wallsBuf, frame, -29.0, 29.0, 0, 26.8, 51.2, 71.2, C_BRICK, { skipBottom: true, skipTop: true });
  addLocalBox(trimBuf, frame, -29.18, 29.18, -0.1, 1.3, 51.02, 71.38, C_PLINTH, { styleNorm: 0 });
  addBoxCornice(trimBuf, frame, -29.0, 29.0, 51.2, 71.2, 26.2, 26.95, 0.42, C_BRICK_CORNICE, true);
  addGableRoofAlongU(roofBuf, wallsBuf, trimBuf, frame, -29.0, 29.0, 51.2, 71.2, 26.8, 34.4, 0.55, true, true);

  // West & East transept end facades (u = -29.0 & +29.0)
  for (const side of [-1, 1] as const) {
    const faceU = side < 0 ? -29.0 : 29.0;
    const face: '-u' | '+u' = side < 0 ? '-u' : '+u';
    // Stepped pilasters dividing transept end facade into 3 bays
    for (const dw of [-8.8, -3.5, 3.5, 8.8]) {
      addLocalBox(wallsBuf, frame, faceU - 0.42, faceU + 0.42, 0, 26.5, 61.2 + dw - 0.52, 61.2 + dw + 0.52, C_BRICK_LIT, { skipBottom: true });
    }
    // Trio of narrow high arched windows (clearly seen in photos 2, 3, 4)
    for (const dw of [-5.8, 0, 5.8]) {
      addRomanesqueArchOpening(trimBuf, frame, face, 61.2 + dw, faceU, 18.8, 4.8, 0.72, { recessDepth: 0.28 });
    }
    // Small arched side door at base
    addRomanesqueArchOpening(trimBuf, frame, face, 61.2, faceU, 0.0, 5.4, 1.45, { hasDoor: true, recessDepth: 0.34 });
    // Bronze cross at each transept gable apex
    addBronzeCross(trimBuf, frame, faceU, 61.2, 34.3, 3.1, 1.7, 0.20, false);
  }
  // Transept front/back arm windows
  for (const uArm of [-19.5, -14.8, 16.5, 22.8]) {
    addRomanesqueArchOpening(trimBuf, frame, '-w', uArm, 51.2, 18.8, 4.6, 0.70, { recessDepth: 0.24 });
    addRomanesqueArchOpening(trimBuf, frame, '+w', uArm, 71.2, 18.8, 4.6, 0.70, { recessDepth: 0.24 });
  }

  // ---------------------------------------------------------------------------
  // 7. CENTRAL CROSSING LANTERN TOWER (Cimborrio, rises above transept center)
  // ---------------------------------------------------------------------------
  addLocalBox(wallsBuf, frame, -10.4, 10.4, 26.6, 38.6, 51.4, 71.0, C_BRICK, { skipBottom: true, skipTop: true });
  for (const su of [-1, 1]) {
    for (const sw of [-1, 1]) {
      addLocalBox(wallsBuf, frame, su * 10.4 - 0.65, su * 10.4 + 0.65, 26.6, 38.6, 61.2 + sw * 9.8 - 0.65, 61.2 + sw * 9.8 + 0.65, C_BRICK_LIT, { skipBottom: true });
    }
  }
  // Clerestory arched windows on all 4 lantern faces
  for (const off of [-4.6, 0, 4.6]) {
    addRomanesqueArchOpening(trimBuf, frame, '-w', off, 51.4, 30.8, 5.2, 0.80, { recessDepth: 0.26 });
    addRomanesqueArchOpening(trimBuf, frame, '+w', off, 71.0, 30.8, 5.2, 0.80, { recessDepth: 0.26 });
    addRomanesqueArchOpening(trimBuf, frame, '-u', 61.2 + off, -10.4, 30.8, 5.2, 0.80, { recessDepth: 0.26 });
    addRomanesqueArchOpening(trimBuf, frame, '+u', 61.2 + off, 10.4, 30.8, 5.2, 0.80, { recessDepth: 0.26 });
  }
  addBoxCornice(trimBuf, frame, -10.4, 10.4, 51.4, 71.0, 38.0, 38.85, 0.45, C_BRICK_CORNICE, true);
  addGableRoofAlongW(roofBuf, wallsBuf, trimBuf, frame, -10.4, 10.4, 51.4, 71.0, 38.6, 44.8, 0.55, true, true);
  // Two iconic bronze crosses capping the front & back ridges of the crossing lantern (photo 2 & 3!)
  addBronzeCross(trimBuf, frame, 0, 51.4, 44.7, 3.6, 2.0, 0.22, true);
  addBronzeCross(trimBuf, frame, 0, 71.0, 44.7, 3.2, 1.7, 0.20, true);

  // ---------------------------------------------------------------------------
  // 8. CHOIR / APSE & FLANKING SACRISTY WINGS (North / Calle 57 end, w = 71.2 .. 97.4m)
  // ---------------------------------------------------------------------------
  // Central high choir block
  addLocalBox(wallsBuf, frame, -10.5, 10.5, 0, 26.8, 71.2, 97.2, C_BRICK, { skipBottom: true, skipTop: true });
  addBoxCornice(trimBuf, frame, -10.5, 10.5, 71.2, 97.2, 26.2, 26.95, 0.38, C_BRICK_CORNICE, true);
  addGableRoofAlongW(roofBuf, wallsBuf, trimBuf, frame, -10.5, 10.5, 71.2, 97.2, 26.8, 34.4, 0.55, false, true);

  // Choir back gable medallion, trio of arched windows, pilasters & cross (Calle 57 facade!)
  addCircularDiscW(trimBuf, frame, 0, 30.2, 97.2, 1, 1.75, false);
  addBronzeCross(trimBuf, frame, 0, 97.2, 34.3, 3.0, 1.6, 0.20, true);
  for (const wu of [-4.2, 0, 4.2]) {
    addRomanesqueArchOpening(trimBuf, frame, '+w', wu, 97.2, 17.8, 5.8, 0.90, { recessDepth: 0.32 });
    addRomanesqueArchOpening(trimBuf, frame, '+w', wu, 97.2, 5.0, 8.2, 1.35, { recessDepth: 0.30 });
  }
  for (const pu of [-9.8, -6.8, 6.8, 9.8]) {
    addLocalBox(wallsBuf, frame, pu - 0.45, pu + 0.45, 0, 26.5, 97.1, 97.6, C_BRICK_LIT, { skipBottom: true });
  }
  // Upper choir clerestory windows on West/East sides
  for (const wc of [77.5, 84.5, 91.5]) {
    addRomanesqueArchOpening(trimBuf, frame, '-u', wc, -10.5, 20.6, 4.1, 0.72, { recessDepth: 0.24 });
    addRomanesqueArchOpening(trimBuf, frame, '+u', wc, 10.5, 20.6, 4.1, 0.72, { recessDepth: 0.24 });
  }

  // Flanking lower sacristy / ambulatory wings (symmetric rear width -28.9 .. +28.9)
  for (const side of [-1, 1] as const) {
    const u0 = side < 0 ? -28.9 : 10.5;
    const u1 = side < 0 ? -10.5 : 28.9;
    const outerU = side < 0 ? u0 : u1;
    const face: '-u' | '+u' = side < 0 ? '-u' : '+u';

    addLocalBox(wallsBuf, frame, u0, u1, 0, 14.8, 71.2, 97.2, C_BRICK, { skipBottom: true, skipTop: true });
    addLocalBox(trimBuf, frame, u0 - 0.16, u1 + 0.16, -0.1, 1.3, 71.2, 97.38, C_PLINTH, { styleNorm: 0 });
    addBoxCornice(trimBuf, frame, u0, u1, 71.2, 97.2, 14.1, 15.0, 0.40, C_BRICK_CORNICE, true);

    // Corner brick pilasters
    addLocalBox(wallsBuf, frame, outerU - 0.55, outerU + 0.55, 0, 14.8, 96.7, 97.55, C_BRICK_LIT, { skipBottom: true });
    // Arched windows & blind arcade along outer side walls
    for (const wc of [77.0, 84.0, 91.0]) {
      addRomanesqueArchOpening(trimBuf, frame, face, wc, outerU, 4.8, 6.8, 1.25, { recessDepth: 0.28 });
    }
    // Arched windows along rear Calle 57 wing faces
    const span = Math.abs(u1 - u0);
    const numBack = 3;
    for (let k = 0; k < numBack; k++) {
      const bu = u0 + ((k + 0.5) / numBack) * span;
      addRomanesqueArchOpening(trimBuf, frame, '+w', bu, 97.2, 4.8, 6.8, 1.25, { recessDepth: 0.28 });
    }
    addLeanToRoofU(
      roofBuf,
      frame,
      side < 0 ? outerU - 0.52 : outerU + 0.52,
      side < 0 ? -10.5 : 10.5,
      71.0,
      97.6,
      14.7,
      19.2,
      C_TERRACOTTA_ROOF
    );
  }

  return true;
}

/**
 * Lightweight silhouette builder for mid-ring tiles (750-3200m distance) so the
 * iconic twin copper-roofed bell towers and crossing lantern never pop into a flat box.
 */
export function emitBasilicaMetropolitanaMid(
  b: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const frame = resolveBasilicaFrame(b, gradedGrid, tileSizeM);
  if (!frame) return false;

  const buryRel = frame.buryY - frame.floorY;
  // Plinth base
  addFastLocalBox(buf, frame, -27.2, 27.2, buryRel, 0.2, 0, 11.8, C_PLINTH, C_PLINTH);
  addFastLocalBox(buf, frame, -21.4, 21.4, buryRel, 0.2, 11.8, 51.6, C_PLINTH, C_PLINTH);
  addFastLocalBox(buf, frame, -29.0, 29.0, buryRel, 0.2, 51.2, 97.2, C_PLINTH, C_PLINTH);

  // Corner bastions & side aisles
  addFastLocalBox(buf, frame, -27.1, 27.1, 0, 15.2, 0, 11.8, C_BRICK, C_TERRACOTTA_DARK);
  addFastLocalBox(buf, frame, -21.1, 21.1, 0, 15.0, 11.8, 51.4, C_BRICK, C_TERRACOTTA_DARK);
  addFastLocalBox(buf, frame, -28.9, 28.9, 0, 15.0, 71.2, 97.2, C_BRICK, C_TERRACOTTA_DARK);

  // High nave, transept, choir
  addFastLocalBox(buf, frame, -10.5, 10.5, 0, 29.0, 0.2, 97.2, C_BRICK, C_TERRACOTTA_DARK);
  addFastLocalBox(buf, frame, -29.0, 29.0, 0, 28.5, 51.2, 71.2, C_BRICK, C_TERRACOTTA_DARK);

  // Crossing lantern tower
  addFastLocalBox(buf, frame, -10.4, 10.4, 26.6, 41.5, 51.4, 71.0, C_BRICK_LIT, C_TERRACOTTA_DARK);

  // Twin bell towers + iconic green copper pyramidal caps
  for (const uCenter of [-14.2, 14.2]) {
    addFastLocalBox(buf, frame, uCenter - 5.8, uCenter + 5.8, 0, 33.2, 0, 11.6, C_BRICK, C_BRICK_LIT);
    addFastLocalBox(buf, frame, uCenter - 5.15, uCenter + 5.15, 33.2, 45.0, 0.65, 10.95, C_BRICK_LIT, C_COPPER);
    const apex = toWorld(frame, uCenter, 53.5, 5.8);
    const b00 = toWorld(frame, uCenter - 5.4, 45.0, 0.4);
    const b10 = toWorld(frame, uCenter + 5.4, 45.0, 0.4);
    const b11 = toWorld(frame, uCenter + 5.4, 45.0, 11.2);
    const b01 = toWorld(frame, uCenter - 5.4, 45.0, 11.2);
    pushFastOrientedTri(buf, b00, b10, apex, toWorldDir(frame, 0, 0.55, -0.83), 0, 0, 1, 0, 0.5, 1, C_COPPER);
    pushFastOrientedTri(buf, b10, b11, apex, toWorldDir(frame, 0.83, 0.55, 0), 0, 0, 1, 0, 0.5, 1, C_COPPER);
    pushFastOrientedTri(buf, b11, b01, apex, toWorldDir(frame, 0, 0.55, 0.83), 0, 0, 1, 0, 0.5, 1, C_COPPER);
    pushFastOrientedTri(buf, b01, b00, apex, toWorldDir(frame, -0.83, 0.55, 0), 0, 0, 1, 0, 0.5, 1, C_COPPER);
  }

  return true;
}
