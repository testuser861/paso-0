import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import { pushFastTri, type FastLayerBuffer } from '../../common';

/**
 * Shared spatial primitives & low-level buffer emitters for all custom-remodeled landmarks.
 * All landmark modules MUST emit through this kit (zero duplicate triangle/box math,
 * zero extra draw calls, guaranteed outward unit normals, and exact 2-float matParams).
 */
export type RGB = readonly [number, number, number];

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Minimal orthogonal local coordinate frame shared by every landmark in Valle de Aburrá
 * and Caldas clásico.
 */
export interface LandmarkLocalFrame {
  /** Origin point on the reference facade edge in tile-local or world XZ. */
  ox: number;
  oz: number;
  /** Unit axis along front facade (`u`). */
  ux: number;
  uz: number;
  /** Unit perpendicular depth axis (`w`). */
  wx: number;
  wz: number;
  /** Reference ground/atrium floor Y (m). */
  floorY: number;
  /** Lowest safe buried skirt Y (m). */
  buryY: number;
}

/** Material shader styleNorm values matching `buildingArchitecture.ts`. */
export const STYLE_STUCCO = 0;
export const STYLE_BRICK = 0.25;
export const DEFAULT_MAT_SEED = 0.41;

export function toWorld(
  f: LandmarkLocalFrame,
  u: number,
  yRel: number,
  w: number,
  baseY = f.floorY
): Vec3 {
  return {
    x: f.ox + f.ux * u + f.wx * w,
    y: baseY + yRel,
    z: f.oz + f.uz * u + f.wz * w,
  };
}

export function toWorldDir(f: LandmarkLocalFrame, du: number, dy: number, dw: number): Vec3 {
  const x = f.ux * du + f.wx * dw;
  const y = dy;
  const z = f.uz * du + f.wz * dw;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export function shadeForNormal(n: Vec3): number {
  return 0.87 + 0.13 * Math.abs(n.x) + (n.y > 0.35 ? 0.06 : n.y < -0.35 ? -0.14 : 0);
}

/** Pushes an outward-oriented triangle into an `ArchLayerBuffer` with automatic CCW winding enforcement. */
export function pushArchTri(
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
  styleNorm = STYLE_STUCCO,
  seed = DEFAULT_MAT_SEED,
  shadeOverride?: number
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

  const sh = shadeOverride ?? shadeForNormal(n);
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

/** Pushes an outward-oriented quad `(a, b, c, d)` into an `ArchLayerBuffer`. */
export function pushArchQuad(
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
  aoBot = 1,
  aoTop = 1,
  styleNorm = STYLE_STUCCO,
  seed = DEFAULT_MAT_SEED,
  shadeOverride?: number
): void {
  pushArchTri(buf, a, b, c, n, u0, v0, u1, v0, u1, v1, col, aoBot, aoBot, aoTop, styleNorm, seed, shadeOverride);
  pushArchTri(buf, a, c, d, n, u0, v0, u1, v1, u0, v1, col, aoBot, aoTop, aoTop, styleNorm, seed, shadeOverride);
}

/** Pushes an outward-oriented triangle into a `FastLayerBuffer` (roofs & mid/far LOD). */
export function pushOrientedFastTri(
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
  col: RGB,
  shadeOverride?: number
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

  const sh = shadeOverride ?? shadeForNormal(n);
  const r = col[0] * sh;
  const g = col[1] * sh;
  const bl = col[2] * sh;
  if (flip) {
    pushFastTri(buf, a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z, n.x, n.y, n.z, au, av, cu, cv, bu, bv, r, g, bl);
  } else {
    pushFastTri(buf, a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, n.x, n.y, n.z, au, av, bu, bv, cu, cv, r, g, bl);
  }
}

export function pushOrientedFastQuad(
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
  col: RGB,
  shadeOverride?: number
): void {
  pushOrientedFastTri(buf, a, b, c, n, u0, v0, u1, v0, u1, v1, col, shadeOverride);
  pushOrientedFastTri(buf, a, c, d, n, u0, v0, u1, v1, u0, v1, col, shadeOverride);
}

export interface EmitBoxOptions {
  top?: boolean;
  bottom?: boolean;
  styleNorm?: number;
  seed?: number;
  aoBot?: number;
  aoTop?: number;
  baseY?: number;
  uvScale?: number;
}

/** Emits an axis-aligned box in local `(u, y, w)` coordinates into an `ArchLayerBuffer`. */
export function emitBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  w0: number,
  w1: number,
  col: RGB,
  opts?: EmitBoxOptions
): void {
  const minU = Math.min(u0, u1);
  const maxU = Math.max(u0, u1);
  const minW = Math.min(w0, w1);
  const maxW = Math.max(w0, w1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const baseY = opts?.baseY ?? f.floorY;
  const styleNorm = opts?.styleNorm ?? STYLE_STUCCO;
  const seed = opts?.seed ?? DEFAULT_MAT_SEED;
  const aoBot = opts?.aoBot ?? 0.9;
  const aoTop = opts?.aoTop ?? 1.0;
  const s = opts?.uvScale ?? 0.12;
  const h = (maxY - minY) * s;
  const wu = (maxU - minU) * s;
  const ww = (maxW - minW) * s;

  if (maxU - minU < 1e-6 || maxY - minY < 1e-6 || maxW - minW < 1e-6) {
    return;
  }

  const p000 = toWorld(f, minU, minY, minW, baseY);
  const p100 = toWorld(f, maxU, minY, minW, baseY);
  const p101 = toWorld(f, maxU, minY, maxW, baseY);
  const p001 = toWorld(f, minU, minY, maxW, baseY);
  const p010 = toWorld(f, minU, maxY, minW, baseY);
  const p110 = toWorld(f, maxU, maxY, minW, baseY);
  const p111 = toWorld(f, maxU, maxY, maxW, baseY);
  const p011 = toWorld(f, minU, maxY, maxW, baseY);

  pushArchQuad(buf, p001, p101, p111, p011, toWorldDir(f, 0, 0, 1), 0, 0, wu, h, col, aoBot, aoTop, styleNorm, seed);
  pushArchQuad(buf, p100, p000, p010, p110, toWorldDir(f, 0, 0, -1), 0, 0, wu, h, col, aoBot, aoTop, styleNorm, seed);
  pushArchQuad(buf, p101, p100, p110, p111, toWorldDir(f, 1, 0, 0), 0, 0, ww, h, col, aoBot, aoTop, styleNorm, seed);
  pushArchQuad(buf, p000, p001, p011, p010, toWorldDir(f, -1, 0, 0), 0, 0, ww, h, col, aoBot, aoTop, styleNorm, seed);
  if (opts?.top !== false) {
    pushArchQuad(buf, p011, p111, p110, p010, { x: 0, y: 1, z: 0 }, 0, 0, wu, ww, col, 1, 1, styleNorm, seed);
  }
  // Watertight by default: only omit the underside when explicitly buried (`bottom: false`).
  if (opts?.bottom !== false) {
    pushArchQuad(buf, p000, p100, p101, p001, { x: 0, y: -1, z: 0 }, 0, 0, wu, ww, col, aoBot * 0.85, aoBot * 0.85, styleNorm, seed);
  }
}

/** Emits a lightweight watertight box into a `FastLayerBuffer` (terrace slabs & mid/far LOD). */
export function emitFastBox(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  w0: number,
  w1: number,
  col: RGB,
  topCol: RGB = col,
  baseY = f.floorY,
  bottom = true
): void {
  const minU = Math.min(u0, u1);
  const maxU = Math.max(u0, u1);
  const minW = Math.min(w0, w1);
  const maxW = Math.max(w0, w1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  if (maxU - minU < 1e-6 || maxY - minY < 1e-6 || maxW - minW < 1e-6) {
    return;
  }

  const p000 = toWorld(f, minU, minY, minW, baseY);
  const p100 = toWorld(f, maxU, minY, minW, baseY);
  const p101 = toWorld(f, maxU, minY, maxW, baseY);
  const p001 = toWorld(f, minU, minY, maxW, baseY);
  const p010 = toWorld(f, minU, maxY, minW, baseY);
  const p110 = toWorld(f, maxU, maxY, minW, baseY);
  const p111 = toWorld(f, maxU, maxY, maxW, baseY);
  const p011 = toWorld(f, minU, maxY, maxW, baseY);

  pushOrientedFastQuad(buf, p001, p101, p111, p011, toWorldDir(f, 0, 0, 1), 0, 0, 1, 1, col);
  pushOrientedFastQuad(buf, p100, p000, p010, p110, toWorldDir(f, 0, 0, -1), 0, 0, 1, 1, col);
  pushOrientedFastQuad(buf, p101, p100, p110, p111, toWorldDir(f, 1, 0, 0), 0, 0, 1, 1, col);
  pushOrientedFastQuad(buf, p000, p001, p011, p010, toWorldDir(f, -1, 0, 0), 0, 0, 1, 1, col);
  pushOrientedFastQuad(buf, p011, p111, p110, p010, { x: 0, y: 1, z: 0 }, 0, 0, 1, 1, topCol);
  if (bottom) {
    pushOrientedFastQuad(buf, p000, p100, p101, p001, { x: 0, y: -1, z: 0 }, 0, 0, 1, 1, col);
  }
}

/** Emits a crisp flat-shaded quad/panel sitting proud on a front (+w) wall face. */
export function emitFrontPanel(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  wPlane: number,
  col: RGB,
  baseY = f.floorY,
  styleNorm = STYLE_STUCCO
): void {
  const n = toWorldDir(f, 0, 0, 1);
  pushArchQuad(
    buf,
    toWorld(f, u0, y0, wPlane, baseY),
    toWorld(f, u1, y0, wPlane, baseY),
    toWorld(f, u1, y1, wPlane, baseY),
    toWorld(f, u0, y1, wPlane, baseY),
    n,
    0, 0, 1, 1,
    col, 0.94, 1.0, styleNorm
  );
}

/** Emits a flat-shaded semicircular arch fanlight panel on a +w front facade. */
export function emitFrontArch(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  ySpring: number,
  rx: number,
  ry: number,
  wPlane: number,
  col: RGB,
  segs = 6,
  baseY = f.floorY
): void {
  const n = toWorldDir(f, 0, 0, 1);
  const center = toWorld(f, cu, ySpring, wPlane, baseY);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI;
    const a1 = ((i + 1) / segs) * Math.PI;
    const p0 = toWorld(f, cu + Math.cos(a0) * rx, ySpring + Math.sin(a0) * ry, wPlane, baseY);
    const p1 = toWorld(f, cu + Math.cos(a1) * rx, ySpring + Math.sin(a1) * ry, wPlane, baseY);
    pushArchTri(buf, center, p0, p1, n, 0.5, 0.5, 0, 1, 1, 1, col);
  }
}

/** Emits a round disc facing any cardinal outward horizontal direction (clock dials, oculus vents, rose windows, traffic signs). */
export function emitOrientedDisc(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cy: number,
  cw: number,
  radius: number,
  du: number,
  dw: number,
  col: RGB,
  segs = 8,
  baseY = f.floorY,
  doubleSided = false
): void {
  const n = toWorldDir(f, du, 0, dw);
  const nBack: Vec3 = { x: -n.x, y: -n.y, z: -n.z };
  const tLen = Math.hypot(du, dw) || 1;
  const tu = -dw / tLen;
  const tw = du / tLen;
  const center = toWorld(f, cu, cy, cw, baseY);
  const ring: Vec3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    ring.push(
      toWorld(
        f,
        cu + tu * Math.cos(a) * radius,
        cy + Math.sin(a) * radius,
        cw + tw * Math.cos(a) * radius,
        baseY
      )
    );
  }
  for (let i = 0; i < segs; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % segs];
    pushArchTri(buf, center, p0, p1, n, 0.5, 0.5, 0, 0, 1, 1, col);
    if (doubleSided) {
      pushArchTri(buf, center, p1, p0, nBack, 0.5, 0.5, 1, 1, 0, 0, col);
    }
  }
}

export interface EmitPolygonDrumOptions {
  /** Emit top cap when `rTop > 0.01` (default `true` for watertight solids). */
  capTop?: boolean;
  /** Emit bottom cap when `rBot > 0.01` (default `true` so overhangs never show hollow gaps from below). */
  capBottom?: boolean;
  /** Rotation offset in radians (e.g. `Math.PI / 8` aligns octagonal flat faces with +/-u, +/-w). */
  angleOffset?: number;
  /** Optional override color for top cap. */
  capTopCol?: RGB;
  /** Optional override color for bottom cap. */
  capBottomCol?: RGB;
  baseY?: number;
  styleNorm?: number;
  seed?: number;
  uvScale?: number;
  aoBot?: number;
  aoTop?: number;
}

/**
 * Emits a watertight N-sided prism, frustum, or cone into an `ArchLayerBuffer`.
 * Precomputes shared bottom/top vertex rings so adjacent faces and caps share bit-exact
 * coordinates with zero floating-point seam cracks at `0`/`2π`.
 */
export function emitPolygonDrum(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cw: number,
  segs: number,
  rBot: number,
  rTop: number,
  y0: number,
  y1: number,
  col: RGB,
  colAlt: RGB = col,
  opts: EmitPolygonDrumOptions = {}
): void {
  if (segs < 3) return;
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const dy = maxY - minY;
  if (dy < 1e-6) return;
  const baseRBot = y0 <= y1 ? rBot : rTop;
  const baseRTop = y0 <= y1 ? rTop : rBot;
  const baseY = opts.baseY ?? f.floorY;
  const angleOffset = opts.angleOffset ?? 0;
  const capTop = opts.capTop !== false;
  const capBottom = opts.capBottom !== false;
  const styleNorm = opts.styleNorm ?? STYLE_STUCCO;
  const seed = opts.seed ?? DEFAULT_MAT_SEED;
  const uvScale = opts.uvScale ?? 0.14;
  const aoBot = opts.aoBot ?? 0.9;
  const aoTop = opts.aoTop ?? 1.0;

  const dr = baseRBot - baseRTop;
  const nLen = Math.hypot(dy, dr) || 1;
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const nDown: Vec3 = { x: 0, y: -1, z: 0 };

  // Precompute shared rings so vertex `i` and `(i+1)%segs` are bit-identical across the seam.
  const botRing: Vec3[] = [];
  const topRing: Vec3[] = [];
  const angles: number[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2 + angleOffset;
    angles.push(a);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    botRing.push(toWorld(f, cu + ca * baseRBot, minY, cw + sa * baseRBot, baseY));
    topRing.push(toWorld(f, cu + ca * baseRTop, maxY, cw + sa * baseRTop, baseY));
  }

  const topC = capTop && baseRTop > 0.01 ? toWorld(f, cu, maxY, cw, baseY) : null;
  const botC = capBottom && baseRBot > 0.01 ? toWorld(f, cu, minY, cw, baseY) : null;
  const topCapCol = opts.capTopCol ?? col;
  const botCapCol = opts.capBottomCol ?? colAlt;

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const am = angles[i] + Math.PI / segs;
    const p00 = botRing[i];
    const p10 = botRing[j];
    const p11 = topRing[j];
    const p01 = topRing[i];
    const n = toWorldDir(f, Math.cos(am) * (dy / nLen), dr / nLen, Math.sin(am) * (dy / nLen));
    const sideCol = i % 2 === 0 ? col : colAlt;
    pushArchQuad(buf, p00, p10, p11, p01, n, 0, 0, 0.5, dy * uvScale, sideCol, aoBot, aoTop, styleNorm, seed);
    if (topC) {
      pushArchTri(buf, topC, p01, p11, nUp, 0.5, 0.5, 0, 0, 1, 0, topCapCol, 1, 1, 1, styleNorm, seed);
    }
    if (botC) {
      pushArchTri(buf, botC, p10, p00, nDown, 0.5, 0.5, 1, 0, 0, 0, botCapCol, 0.84, 0.84, 0.84, styleNorm, seed);
    }
  }
}

/**
 * Emits a watertight N-sided prism, frustum, or cone into a `FastLayerBuffer` (roofs & mid/far LOD).
 */
export function emitFastPolygonDrum(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cw: number,
  segs: number,
  rBot: number,
  rTop: number,
  y0: number,
  y1: number,
  col: RGB,
  colAlt: RGB = col,
  opts: {
    capTop?: boolean;
    capBottom?: boolean;
    angleOffset?: number;
    capTopCol?: RGB;
    capBottomCol?: RGB;
    baseY?: number;
  } = {}
): void {
  if (segs < 3) return;
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const dy = maxY - minY;
  if (dy < 1e-6) return;
  const baseRBot = y0 <= y1 ? rBot : rTop;
  const baseRTop = y0 <= y1 ? rTop : rBot;
  const baseY = opts.baseY ?? f.floorY;
  const angleOffset = opts.angleOffset ?? 0;
  const capTop = opts.capTop !== false;
  const capBottom = opts.capBottom !== false;

  const dr = baseRBot - baseRTop;
  const nLen = Math.hypot(dy, dr) || 1;
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const nDown: Vec3 = { x: 0, y: -1, z: 0 };

  const botRing: Vec3[] = [];
  const topRing: Vec3[] = [];
  const angles: number[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2 + angleOffset;
    angles.push(a);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    botRing.push(toWorld(f, cu + ca * baseRBot, minY, cw + sa * baseRBot, baseY));
    topRing.push(toWorld(f, cu + ca * baseRTop, maxY, cw + sa * baseRTop, baseY));
  }

  const topC = capTop && baseRTop > 0.01 ? toWorld(f, cu, maxY, cw, baseY) : null;
  const botC = capBottom && baseRBot > 0.01 ? toWorld(f, cu, minY, cw, baseY) : null;
  const topCapCol = opts.capTopCol ?? col;
  const botCapCol = opts.capBottomCol ?? colAlt;

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const am = angles[i] + Math.PI / segs;
    const p00 = botRing[i];
    const p10 = botRing[j];
    const p11 = topRing[j];
    const p01 = topRing[i];
    const n = toWorldDir(f, Math.cos(am) * (dy / nLen), dr / nLen, Math.sin(am) * (dy / nLen));
    pushOrientedFastQuad(buf, p00, p10, p11, p01, n, 0, 0, 1, 1, i % 2 === 0 ? col : colAlt);
    if (topC) {
      pushOrientedFastTri(buf, topC, p01, p11, nUp, 0.5, 0.5, 0, 0, 1, 0, topCapCol);
    }
    if (botC) {
      pushOrientedFastTri(buf, botC, p10, p00, nDown, 0.5, 0.5, 1, 0, 0, 0, botCapCol);
    }
  }
}

/**
 * Emits a watertight octagonal prism drum (rotated by PI/8 so cardinal faces align with +/-u and +/-w).
 * Both `capTop` and `capBottom` default to `true` so overhanging cornices, counter slabs, and domes
 * never expose hollow gaps from below.
 */
export function emitOctagonalDrum(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cw: number,
  rBot: number,
  rTop: number,
  y0: number,
  y1: number,
  col: RGB,
  colAlt: RGB = col,
  capTop = true,
  baseY = f.floorY,
  capBottom = true
): void {
  emitPolygonDrum(buf, f, cu, cw, 8, rBot, rTop, y0, y1, col, colAlt, {
    capTop,
    capBottom,
    angleOffset: Math.PI / 8,
    baseY,
  });
}

/**
 * Emits a watertight octagonal prism/cone into a `FastLayerBuffer` (roofs & mid/far LOD).
 * Both `capTop` and `capBottom` default to `true` so overhanging roofs never vanish from below.
 */
export function emitFastOctagonalDrum(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cw: number,
  rBot: number,
  rTop: number,
  y0: number,
  y1: number,
  col: RGB,
  colAlt: RGB = col,
  capTop = true,
  baseY = f.floorY,
  capBottom = true
): void {
  emitFastPolygonDrum(buf, f, cu, cw, 8, rBot, rTop, y0, y1, col, colAlt, {
    capTop,
    capBottom,
    angleOffset: Math.PI / 8,
    baseY,
  });
}
