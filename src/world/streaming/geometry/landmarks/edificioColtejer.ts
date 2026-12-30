import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  pushFastTri,
  type FastLayerBuffer,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';

/** OSM way ID for Edificio Coltejer (tile 25_28, Calle 52 #47-42 / Junín). */
export const EDIFICIO_COLTEJER_OSM_ID = 31973359;

/** Architectural dimensions tuned to the real skyscraper while harmonizing with downtown Medellín. */
const TOWER_BODY_H = 150.0;      // Top of the main vertical brise-soleil curtain wall
const CROWN_SKIRT_H = 169.5;     // Top of the concave metallic ribbed roof skirt
const SPINE_TOP_H = 178.0;       // Top of the central mechanical crown slab
const FIN_LOW_PEAK_H = 176.0;    // Shorter (West) curved white needle fin apex
const FIN_HIGH_PEAK_H = 182.5;   // Taller (East) curved white needle fin apex
const FLAGPOLE_TOP_H = 196.0;    // Flagpole finials (Colombian & Antioquia flags)

const LOBBY_H = 5.2;             // Double-height glazed bank lobby base
const BLOCK_HALF_W = 18.18;      // Full rectangular block half-width (~36.37 m total)
const BLOCK_DEPTH_S = 41.8;      // Full rectangular block depth (41.80 m)
const TOP_HALF_W = 14.8;         // Tapered top half-width at TOWER_BODY_H (~29.6 m total)
const SPINE_HALF_W = 2.4;        // Half-width of the central mechanical penthouse crown spine
const SLOT_HALF_W = 1.55;        // Half-width of the vertical central notch on white end walls
const END_WALL_THICK = 2.0;      // Thickness of the twin crisp white end walls (-s / +s)

// Palette multiplying facadeMap (#d9d3c9), trimMap (#e4ded4), and roofMap.
const C_WHITE: readonly [number, number, number] = [0.95, 0.95, 0.93];
const C_WHITE_SHADE: readonly [number, number, number] = [0.85, 0.85, 0.83];
const C_SLOT_WALL: readonly [number, number, number] = [0.46, 0.45, 0.43];
const C_SLOT_GLASS: readonly [number, number, number] = [0.10, 0.11, 0.13];
const C_CURTAIN_GLASS: readonly [number, number, number] = [0.13, 0.13, 0.14];
const C_SPANDREL: readonly [number, number, number] = [0.09, 0.09, 0.10];
const C_FIN_FRONT: readonly [number, number, number] = [0.56, 0.52, 0.46];
const C_FIN_SIDE: readonly [number, number, number] = [0.39, 0.36, 0.32];
const C_SKIRT: readonly [number, number, number] = [0.55, 0.56, 0.58];
const C_SKIRT_RIB: readonly [number, number, number] = [0.43, 0.44, 0.46];
const C_SPINE: readonly [number, number, number] = [0.70, 0.72, 0.75];
const C_SPINE_SEAM: readonly [number, number, number] = [0.54, 0.56, 0.59];
const C_PLINTH: readonly [number, number, number] = [0.40, 0.39, 0.37];
const C_METAL: readonly [number, number, number] = [0.64, 0.66, 0.70];
export const COLTEJER_FLAG_COLORS = {
  yellow: [0.98, 0.80, 0.08] as const,
  blue: [0.08, 0.24, 0.68] as const,
  red: [0.84, 0.12, 0.14] as const,
  white: [0.97, 0.98, 0.98] as const,
  green: [0.09, 0.56, 0.24] as const,
};

export interface ColtejerFlagAnchor {
  variant: 'colombia' | 'antioquia';
  /** Attachment point at top of the pole inside tile-local space. */
  x: number;
  yTop: number;
  z: number;
  /** Unit direction the flag flies along (West -> East). */
  ux: number;
  uz: number;
  /** Unit perpendicular wave axis (South -> North). */
  wx: number;
  wz: number;
  flagH: number;
  flagLen: number;
  phase: number;
}

const SMOOTH_STYLE = 0; // clean modernist concrete / metal (no brick relief)

interface ColtejerFrame {
  /** Origin at midpoint of the tower's South end wall (t = 0, s = 0). */
  ox: number;
  oz: number;
  /** Unit vector across the white end wall (West -> East, toward Oriental). */
  ux: number;
  uz: number;
  /** Unit vector along the broad dark-ribbed curtain wall (South -> North, toward Basílica). */
  wx: number;
  wz: number;
  /** Grounded floor datum Y (game-space meters). */
  floorY: number;
  /** Foundation bury depth Y (game-space meters). */
  buryY: number;
}

/**
 * Computes the tapered slab cross-section at height `y` above `floorY` (0..TOWER_BODY_H).
 * Fills the full 36.37 m x 41.80 m block with Coltejer's iconic inward taper on both axes.
 */
function slabBoundsAt(y: number): { tHalf: number; s0: number; s1: number } {
  const f = Math.max(0, Math.min(1, y / TOWER_BODY_H));
  const tHalf = BLOCK_HALF_W + (TOP_HALF_W - BLOCK_HALF_W) * f; // 18.18 -> 14.8 m
  const s0 = 0.0 + 1.15 * f;                                     // 0.0 -> 1.15 m
  const s1 = BLOCK_DEPTH_S - 1.15 * f;                           // 41.8 -> 40.65 m
  return { tHalf, s0, s1 };
}

function toWorld(frame: ColtejerFrame, t: number, y: number, s: number): [number, number, number] {
  return [
    frame.ox + frame.ux * t + frame.wx * s,
    frame.floorY + y,
    frame.oz + frame.uz * t + frame.wz * s,
  ];
}

function pushTri(
  buf: ArchLayerBuffer,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  nx: number,
  ny: number,
  nz: number,
  col: readonly [number, number, number],
  shade = 1.0,
  styleNorm = SMOOTH_STYLE
): void {
  const nLen = Math.hypot(nx, ny, nz);
  const nnx = nLen > 1e-6 ? nx / nLen : 0;
  const nny = nLen > 1e-6 ? ny / nLen : 1;
  const nnz = nLen > 1e-6 ? nz / nLen : 0;
  const r = col[0] * shade;
  const g = col[1] * shade;
  const bC = col[2] * shade;

  buf.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  buf.norm.push(nnx, nny, nnz, nnx, nny, nnz, nnx, nny, nnz);
  buf.col.push(r, g, bC, r, g, bC, r, g, bC);

  if (Math.abs(nny) > 0.7) {
    buf.uv.push(a[0] * 0.14, a[2] * 0.14, b[0] * 0.14, b[2] * 0.14, c[0] * 0.14, c[2] * 0.14);
  } else if (Math.abs(nnx) >= Math.abs(nnz)) {
    buf.uv.push(a[2] * 0.14, a[1] * 0.14, b[2] * 0.14, b[1] * 0.14, c[2] * 0.14, c[1] * 0.14);
  } else {
    buf.uv.push(a[0] * 0.14, a[1] * 0.14, b[0] * 0.14, b[1] * 0.14, c[0] * 0.14, c[1] * 0.14);
  }
  buf.matParams.push(styleNorm, 0.21, styleNorm, 0.21, styleNorm, 0.21);
}

/** Emits a quad (a,b,c,d CCW when viewed from outside) with outward normal computed from edges. */
function pushQuad(
  buf: ArchLayerBuffer,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  d: readonly [number, number, number],
  col: readonly [number, number, number],
  shade = 1.0,
  styleNorm = SMOOTH_STYLE
): void {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  pushTri(buf, a, b, c, nx, ny, nz, col, shade, styleNorm);
  pushTri(buf, a, c, d, nx, ny, nz, col, shade, styleNorm);
}

function pushFastQuad(
  buf: FastLayerBuffer,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  d: readonly [number, number, number],
  col: readonly [number, number, number],
  shade = 1.0
): void {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  const r = col[0] * shade, g = col[1] * shade, bc = col[2] * shade;
  pushFastTri(buf, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], nx, ny, nz, 0, 0, 1, 0, 1, 1, r, g, bc);
  pushFastTri(buf, a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], nx, ny, nz, 0, 0, 1, 1, 0, 1, r, g, bc);
}

/**
 * Emits a local axis-aligned box `(t0..t1, y0..y1, s0..s1)` in Coltejer's `(t, y, s)` frame
 * ensuring guaranteed outward-facing normals regardless of frame handedness.
 */
function addLocalBox(
  buf: ArchLayerBuffer,
  frame: ColtejerFrame,
  t0: number,
  t1: number,
  y0: number,
  y1: number,
  s0: number,
  s1: number,
  col: readonly [number, number, number],
  opts?: { skipBottom?: boolean; skipTop?: boolean; shadeFront?: number; shadeSide?: number; styleNorm?: number }
): void {
  const sf = opts?.shadeFront ?? 1.0;
  const ss = opts?.shadeSide ?? 0.90;
  const sn = opts?.styleNorm ?? SMOOTH_STYLE;
  const p000 = toWorld(frame, t0, y0, s0);
  const p100 = toWorld(frame, t1, y0, s0);
  const p101 = toWorld(frame, t1, y0, s1);
  const p001 = toWorld(frame, t0, y0, s1);
  const p010 = toWorld(frame, t0, y1, s0);
  const p110 = toWorld(frame, t1, y1, s0);
  const p111 = toWorld(frame, t1, y1, s1);
  const p011 = toWorld(frame, t0, y1, s1);

  const emitOriented = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
    ox: number,
    oy: number,
    oz: number,
    shade: number
  ) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * ox + ny * oy + nz * oz >= 0) {
      pushQuad(buf, a, b, c, d, col, shade, sn);
    } else {
      pushQuad(buf, a, d, c, b, col, shade, sn);
    }
  };

  emitOriented(p000, p100, p110, p010, -frame.wx, 0, -frame.wz, sf);  // -s face
  emitOriented(p101, p001, p011, p111, frame.wx, 0, frame.wz, sf * 0.94); // +s face
  emitOriented(p100, p101, p111, p110, frame.ux, 0, frame.uz, ss);     // +t face
  emitOriented(p001, p000, p010, p011, -frame.ux, 0, -frame.uz, ss * 0.95); // -t face
  if (!opts?.skipTop) emitOriented(p010, p110, p111, p011, 0, 1, 0, 1.0);
  if (!opts?.skipBottom) emitOriented(p001, p101, p100, p000, 0, -1, 0, 0.72);
}

/** Emits a tapered prism defined by bottom `(bt0..bt1, y0, bs0..bs1)` and top `(tt0..tt1, y1, ts0..ts1)`. */
function addTaperedPrism(
  buf: ArchLayerBuffer,
  frame: ColtejerFrame,
  bt0: number,
  bt1: number,
  bs0: number,
  bs1: number,
  y0: number,
  tt0: number,
  tt1: number,
  ts0: number,
  ts1: number,
  y1: number,
  col: readonly [number, number, number],
  opts?: {
    skipTop?: boolean;
    skipBottom?: boolean;
    skipNegS?: boolean;
    skipPosS?: boolean;
    skipNegT?: boolean;
    skipPosT?: boolean;
    shadeT?: number;
    shadeS?: number;
    styleNorm?: number;
  }
): void {
  const sn = opts?.styleNorm ?? SMOOTH_STYLE;
  const st = opts?.shadeT ?? 0.96;
  const ss = opts?.shadeS ?? 1.0;

  const p000 = toWorld(frame, bt0, y0, bs0);
  const p100 = toWorld(frame, bt1, y0, bs0);
  const p101 = toWorld(frame, bt1, y0, bs1);
  const p001 = toWorld(frame, bt0, y0, bs1);

  const p010 = toWorld(frame, tt0, y1, ts0);
  const p110 = toWorld(frame, tt1, y1, ts0);
  const p111 = toWorld(frame, tt1, y1, ts1);
  const p011 = toWorld(frame, tt0, y1, ts1);

  const emitOriented = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
    ox: number,
    oy: number,
    oz: number,
    shade: number
  ) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * ox + ny * oy + nz * oz >= 0) {
      pushQuad(buf, a, b, c, d, col, shade, sn);
    } else {
      pushQuad(buf, a, d, c, b, col, shade, sn);
    }
  };

  if (!opts?.skipNegS) emitOriented(p000, p100, p110, p010, -frame.wx, 0, -frame.wz, ss);
  if (!opts?.skipPosS) emitOriented(p101, p001, p011, p111, frame.wx, 0, frame.wz, ss * 0.94);
  if (!opts?.skipPosT) emitOriented(p100, p101, p111, p110, frame.ux, 0, frame.uz, st);
  if (!opts?.skipNegT) emitOriented(p001, p000, p010, p011, -frame.ux, 0, -frame.uz, st * 0.94);
  if (!opts?.skipTop) emitOriented(p010, p110, p111, p011, 0, 1, 0, 1.0);
  if (!opts?.skipBottom) emitOriented(p001, p101, p100, p000, 0, -1, 0, 0.72);
}

function addFastLocalBox(
  buf: FastLayerBuffer,
  frame: ColtejerFrame,
  bt0: number,
  bt1: number,
  bs0: number,
  bs1: number,
  y0: number,
  tt0: number,
  tt1: number,
  ts0: number,
  ts1: number,
  y1: number,
  col: readonly [number, number, number],
  skipBottom = true
): void {
  const p000 = toWorld(frame, bt0, y0, bs0);
  const p100 = toWorld(frame, bt1, y0, bs0);
  const p101 = toWorld(frame, bt1, y0, bs1);
  const p001 = toWorld(frame, bt0, y0, bs1);
  const p010 = toWorld(frame, tt0, y1, ts0);
  const p110 = toWorld(frame, tt1, y1, ts0);
  const p111 = toWorld(frame, tt1, y1, ts1);
  const p011 = toWorld(frame, tt0, y1, ts1);

  const emitOriented = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
    ox: number,
    oy: number,
    oz: number,
    shade: number
  ) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * ox + ny * oy + nz * oz >= 0) {
      pushFastQuad(buf, a, b, c, d, col, shade);
    } else {
      pushFastQuad(buf, a, d, c, b, col, shade);
    }
  };

  emitOriented(p000, p100, p110, p010, -frame.wx, 0, -frame.wz, 1.0);
  emitOriented(p101, p001, p011, p111, frame.wx, 0, frame.wz, 0.94);
  emitOriented(p100, p101, p111, p110, frame.ux, 0, frame.uz, 0.88);
  emitOriented(p001, p000, p010, p011, -frame.ux, 0, -frame.uz, 0.85);
  emitOriented(p010, p110, p111, p011, 0, 1, 0, 1.0);
  if (!skipBottom) emitOriented(p001, p101, p100, p000, 0, -1, 0, 0.72);
}

/**
 * Derives Edificio Coltejer's local `(t, y, s)` coordinate frame directly from the full
 * 4-vertex rectangular block (`31973359`, 36.37 m x 41.80 m).
 * Edge `v1 -> v0` aligns with the South white end wall centered at `(t = 0, s = 0)`.
 */
export function resolveColtejerFrame(
  b: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): ColtejerFrame | null {
  const poly = b.polyDm;
  const n = Math.floor(poly.length / 2);
  if (n < 4) return null;

  const p0x = poly[0] * 0.1;
  const p0z = poly[1] * 0.1;
  const p1x = poly[2] * 0.1;
  const p1z = poly[3] * 0.1;
  const p2x = poly[4] * 0.1;
  const p2z = poly[5] * 0.1;

  const vx = p0x - p1x;
  const vz = p0z - p1z;
  const vLen = Math.hypot(vx, vz);
  if (vLen < 12) return null;
  const ux = vx / vLen;
  const uz = vz / vLen;

  let wx = uz;
  let wz = -ux;
  if ((p2x - p1x) * wx + (p2z - p1z) * wz < 0) {
    wx = -wx;
    wz = -wz;
  }

  // Exact midpoint of the full South facade v1 -> v0 (no lateral shift needed for the full block).
  const ox = (p0x + p1x) * 0.5;
  const oz = (p0z + p1z) * 0.5;

  const baseGameY = dmToGameY(b.baseYdm);
  let floorY = baseGameY;
  let buryY = baseGameY - BUILDING_BURY_DEPTH_M - 1.0;

  if (gradedGrid) {
    const sample = (t: number, s: number) =>
      sampleLocalTileHeightY(gradedGrid, tileSizeM, ox + ux * t + wx * s, oz + uz * t + wz * s);
    const heights = [
      sample(-BLOCK_HALF_W + 0.8, 1.0),
      sample(BLOCK_HALF_W - 0.8, 1.0),
      sample(-BLOCK_HALF_W + 0.8, BLOCK_DEPTH_S - 1.0),
      sample(BLOCK_HALF_W - 0.8, BLOCK_DEPTH_S - 1.0),
      sample(0, BLOCK_DEPTH_S * 0.5),
    ];
    const maxY = Math.max(...heights);
    const minY = Math.min(...heights);
    floorY = maxY + 0.1;
    buryY = Math.min(baseGameY, minY) - BUILDING_BURY_DEPTH_M - 1.5;
  }

  return { ox, oz, ux, uz, wx, wz, floorY, buryY };
}

/**
 * Emits the sweeping concave crown fin profile on either white end wall (`-s` South, `+s` North).
 * Matches Coltejer's iconic asymmetrical twin-wing needle sweep separated by the vertical central notch.
 */
function emitCrownWingHalf(
  wallsBuf: ArchLayerBuffer,
  frame: ColtejerFrame,
  sideSign: -1 | 1,     // -1 = West (shorter apex), +1 = East (taller needle apex)
  topY: number
): void {
  const segs = 8;
  const baseY = TOWER_BODY_H;
  const baseOuterT = slabBoundsAt(baseY).tHalf; // 14.8 m
  const innerT = sideSign * SLOT_HALF_W;        // crisp 3.1 m vertical notch at center
  const baseS0 = slabBoundsAt(baseY).s0;        // 1.15 m
  const baseS1 = slabBoundsAt(baseY).s1;        // 40.65 m
  const tipOuterT = SLOT_HALF_W + 0.65;

  for (let endIdx = 0; endIdx < 2; endIdx++) {
    const isSouth = endIdx === 0;
    const sOuter = isSouth ? baseS0 : baseS1;
    const sInner = isSouth ? baseS0 + END_WALL_THICK : baseS1 - END_WALL_THICK;
    const bs0 = Math.min(sOuter, sInner);
    const bs1 = Math.max(sOuter, sInner);

    for (let i = 0; i < segs; i++) {
      const f0 = i / segs;
      const f1 = (i + 1) / segs;
      // Concave upward curve sweeping from outer shoulder toward the crisp central spire edge
      const y0 = baseY + (topY - baseY) * (f0 * f0);
      const y1 = baseY + (topY - baseY) * (f1 * f1);
      const ot0 = sideSign * (baseOuterT + (tipOuterT - baseOuterT) * f0);
      const ot1 = sideSign * (baseOuterT + (tipOuterT - baseOuterT) * f1);
      const t0a = Math.min(innerT, ot0);
      const t0b = Math.max(innerT, ot0);
      const t1a = Math.min(innerT, ot1);
      const t1b = Math.max(innerT, ot1);

      addTaperedPrism(
        wallsBuf,
        frame,
        t0a,
        t0b,
        bs0,
        bs1,
        y0,
        t1a,
        t1b,
        bs0,
        bs1,
        y1,
        C_WHITE,
        {
          skipBottom: i > 0,
          skipTop: i < segs - 1,
          shadeS: isSouth ? 1.0 : 0.96,
          shadeT: 0.90,
        }
      );
    }
  }
}

/** Emits a crisp metallic flagpole mast + finial mounted on the crown spine. */
function emitFlagpole(
  trimBuf: ArchLayerBuffer,
  frame: ColtejerFrame,
  sCenter: number
): void {
  // Slender metallic mast anchored into the mechanical penthouse slab
  addLocalBox(trimBuf, frame, -0.16, 0.16, SPINE_TOP_H - 1.2, FLAGPOLE_TOP_H, sCenter - 0.16, sCenter + 0.16, C_METAL);
  // Small ball finial
  addLocalBox(trimBuf, frame, -0.32, 0.32, FLAGPOLE_TOP_H, FLAGPOLE_TOP_H + 0.65, sCenter - 0.32, sCenter + 0.32, C_METAL);
}

/**
 * Returns tile-local attachment anchors for both animated rooftop flags (Colombia & Antioquia).
 * Shares the exact same `resolveColtejerFrame` grounding datum as the static tower masts.
 */
export function resolveColtejerFlagAnchors(
  b: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): ColtejerFlagAnchor[] {
  const frame = resolveColtejerFrame(b, gradedGrid, tileSizeM);
  if (!frame) return [];
  const yTop = frame.floorY + FLAGPOLE_TOP_H - 0.55;
  const make = (variant: 'colombia' | 'antioquia', sCenter: number, phase: number): ColtejerFlagAnchor => ({
    variant,
    x: frame.ox + frame.ux * 0.16 + frame.wx * sCenter,
    yTop,
    z: frame.oz + frame.uz * 0.16 + frame.wz * sCenter,
    ux: frame.ux,
    uz: frame.uz,
    wx: frame.wx,
    wz: frame.wz,
    flagH: 4.3,
    flagLen: 8.6,
    phase,
  });
  return [
    make('colombia', 37.4, 0.0),
    make('antioquia', 4.4, 1.9),
  ];
}

/**
 * Emits the complete remodeled Edificio Coltejer (tile 25_28) into the shared near-LOD buffers
 * using zero extra draw calls or textures.
 */
export function emitEdificioColtejerNear(
  b: TileBuilding,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const frame = resolveColtejerFrame(b, gradedGrid, tileSizeM);
  if (!frame) return false;

  const buryRel = frame.buryY - frame.floorY;
  const base = slabBoundsAt(0);
  const top = slabBoundsAt(TOWER_BODY_H);

  // 1. Grounded foundation plinth skirt extending safely underground around the full block
  addLocalBox(trimBuf, frame, -base.tHalf - 0.35, base.tHalf + 0.35, buryRel, 0.9, base.s0 - 0.35, base.s1 + 0.35, C_PLINTH, {
    skipBottom: true,
    skipTop: true,
  });

  // 2. Double-height recessed lobby glazing at the base of the tower (0..LOBBY_H)
  addLocalBox(trimBuf, frame, -base.tHalf + 0.9, base.tHalf - 0.9, 0.0, LOBBY_H, base.s0 + END_WALL_THICK - 0.1, base.s1 - END_WALL_THICK + 0.1, C_CURTAIN_GLASS, {
    skipBottom: true,
    skipTop: true,
  });
  // Lobby soffit / collar beam supporting the dense vertical curtain-wall fins
  const lob = slabBoundsAt(LOBBY_H);
  addLocalBox(trimBuf, frame, -lob.tHalf - 0.28, lob.tHalf + 0.28, LOBBY_H - 0.45, LOBBY_H + 0.35, lob.s0 + END_WALL_THICK - 0.4, lob.s1 - END_WALL_THICK + 0.4, C_SPANDREL);

  // 3. Tapered dark charcoal-bronze curtain-wall core (LOBBY_H .. TOWER_BODY_H)
  addTaperedPrism(
    trimBuf,
    frame,
    -lob.tHalf + 0.65,
    lob.tHalf - 0.65,
    lob.s0 + END_WALL_THICK - 0.15,
    lob.s1 - END_WALL_THICK + 0.15,
    LOBBY_H,
    -top.tHalf + 0.65,
    top.tHalf - 0.65,
    top.s0 + END_WALL_THICK - 0.15,
    top.s1 - END_WALL_THICK + 0.15,
    TOWER_BODY_H,
    C_CURTAIN_GLASS,
    { skipBottom: true }
  );

  // Subtle dark horizontal floor spandrel bands recessed behind the vertical fins
  const spandrelCount = 34;
  for (let i = 1; i < spandrelCount; i++) {
    const y = LOBBY_H + ((TOWER_BODY_H - LOBBY_H) * i) / spandrelCount;
    const b0 = slabBoundsAt(y);
    const b1 = slabBoundsAt(y + 0.55);
    addTaperedPrism(
      trimBuf,
      frame,
      -b0.tHalf + 0.42,
      b0.tHalf - 0.42,
      b0.s0 + END_WALL_THICK - 0.15,
      b0.s1 - END_WALL_THICK + 0.15,
      y,
      -b1.tHalf + 0.42,
      b1.tHalf - 0.42,
      b1.s0 + END_WALL_THICK - 0.15,
      b1.s1 - END_WALL_THICK + 0.15,
      y + 0.55,
      C_SPANDREL,
      { skipTop: true, skipBottom: true, skipNegS: true, skipPosS: true }
    );
  }

  // 4. Iconic dense vertical concrete-bronze brise-soleil fins on BOTH broad facades (-t & +t)
  const finCount = 25;
  const finHalfS = 0.28;
  const finDepth = 0.68;
  const finInset = END_WALL_THICK + 0.15;
  for (let i = 0; i < finCount; i++) {
    const uFrac = (i + 0.5) / finCount;
    const sTop = top.s0 + finInset + uFrac * (top.s1 - top.s0 - finInset * 2);
    const isMajorCol = i % 4 === 0;
    for (const side of [-1, 1] as const) {
      const tOut = side * top.tHalf;
      const tIn = side * (top.tHalf - finDepth);
      // Every 4th fin continues to the ground as a lobby pier
      const startY = isMajorCol ? 0.0 : LOBBY_H;
      const startB = slabBoundsAt(startY);
      const sStart = startB.s0 + finInset + uFrac * (startB.s1 - startB.s0 - finInset * 2);
      const stOut = side * startB.tHalf;
      const stIn = side * (startB.tHalf - finDepth);
      addTaperedPrism(
        trimBuf,
        frame,
        Math.min(stIn, stOut),
        Math.max(stIn, stOut),
        sStart - finHalfS,
        sStart + finHalfS,
        startY,
        Math.min(tIn, tOut),
        Math.max(tIn, tOut),
        sTop - finHalfS,
        sTop + finHalfS,
        TOWER_BODY_H,
        C_FIN_FRONT,
        {
          skipBottom: true,
          skipTop: true,
          skipNegT: side > 0,
          skipPosT: side < 0,
          shadeT: 1.0,
          shadeS: 0.72,
        }
      );
    }
  }

  // 6. Iconic twin crisp-white end walls (-s South & +s North) split by the vertical central slot
  for (const isSouth of [true, false]) {
    const bSOuter = isSouth ? base.s0 : base.s1;
    const bSInner = isSouth ? base.s0 + END_WALL_THICK : base.s1 - END_WALL_THICK;
    const tSOuter = isSouth ? top.s0 : top.s1;
    const tSInner = isSouth ? top.s0 + END_WALL_THICK : top.s1 - END_WALL_THICK;
    const bs0 = Math.min(bSOuter, bSInner);
    const bs1 = Math.max(bSOuter, bSInner);
    const ts0 = Math.min(tSOuter, tSInner);
    const ts1 = Math.max(tSOuter, tSInner);

    // West white wing (-t) and East white wing (+t), leaving a crisp vertical central recess
    for (const side of [-1, 1] as const) {
      const bIn = side * SLOT_HALF_W;
      const bOut = side * base.tHalf;
      const tIn = side * SLOT_HALF_W;
      const tOut = side * top.tHalf;
      addTaperedPrism(
        wallsBuf,
        frame,
        Math.min(bIn, bOut),
        Math.max(bIn, bOut),
        bs0,
        bs1,
        0.0,
        Math.min(tIn, tOut),
        Math.max(tIn, tOut),
        ts0,
        ts1,
        TOWER_BODY_H,
        C_WHITE,
        {
          skipBottom: true,
          skipTop: true,
          shadeS: isSouth ? 1.0 : 0.96,
          shadeT: 0.90,
        }
      );
    }

    // Recessed dark wall inside the central vertical notch
    const recessS0 = isSouth ? bs0 + 1.25 : bs0;
    const recessS1 = isSouth ? bs1 : bs1 - 1.25;
    addTaperedPrism(
      trimBuf,
      frame,
      -SLOT_HALF_W - 0.02,
      SLOT_HALF_W + 0.02,
      recessS0,
      recessS1,
      0.0,
      -SLOT_HALF_W - 0.02,
      SLOT_HALF_W + 0.02,
      isSouth ? ts0 + 1.25 : ts0,
      isSouth ? ts1 : ts1 - 1.25,
      CROWN_SKIRT_H - 1.0,
      C_SLOT_WALL,
      { skipBottom: true, skipTop: true }
    );

    // Signature vertical stack of small dark square windows inside the end-wall slot
    const slotWinCount = 32;
    for (let k = 0; k < slotWinCount; k++) {
      const wy = 4.2 + k * 4.55;
      if (wy > TOWER_BODY_H - 2.0) break;
      const ws = slabBoundsAt(wy);
      const wOuter = isSouth ? ws.s0 + 1.15 : ws.s1 - 1.29;
      addLocalBox(trimBuf, frame, -0.82, 0.82, wy, wy + 1.45, wOuter, wOuter + 0.14, C_SLOT_GLASS);
    }

    // Signature small horizontal dark slot window high on the taller (+t East) white wing half
    const hWinS = isSouth ? top.s0 - 0.08 : top.s1 - 0.16;
    addLocalBox(trimBuf, frame, 4.8, 9.8, TOWER_BODY_H - 7.4, TOWER_BODY_H - 4.9, hWinS, hWinS + 0.24, C_SLOT_GLASS);
  }

  // 7. Sweeping concave metallic ribbed roof skirts above BOTH curtain-wall facades (-t & +t)
  const skirtSegs = 8;
  const skirtS0 = top.s0 + END_WALL_THICK - 0.2;
  const skirtS1 = top.s1 - END_WALL_THICK + 0.2;
  for (let i = 0; i < skirtSegs; i++) {
    const f0 = i / skirtSegs;
    const f1 = (i + 1) / skirtSegs;
    const y0 = TOWER_BODY_H + (CROWN_SKIRT_H - TOWER_BODY_H) * (f0 * f0);
    const y1 = TOWER_BODY_H + (CROWN_SKIRT_H - TOWER_BODY_H) * (f1 * f1);
    const t0 = top.tHalf + (SPINE_HALF_W - top.tHalf) * f0;
    const t1 = top.tHalf + (SPINE_HALF_W - top.tHalf) * f1;
    // West (-t) and East (+t) curved roof skirts
    addTaperedPrism(wallsBuf, frame, -t0, -t0 + 1.0, skirtS0, skirtS1, y0, -t1, -t1 + 1.0, skirtS0, skirtS1, y1, C_SKIRT, {
      skipBottom: i > 0,
      skipTop: i < skirtSegs - 1,
      shadeT: 0.96,
      shadeS: 0.88,
    });
    addTaperedPrism(wallsBuf, frame, t0 - 1.0, t0, skirtS0, skirtS1, y0, t1 - 1.0, t1, skirtS0, skirtS1, y1, C_SKIRT, {
      skipBottom: i > 0,
      skipTop: i < skirtSegs - 1,
      shadeT: 1.0,
      shadeS: 0.88,
    });
  }
  // Standing-seam horizontal-rib relief bands on the metallic curved roof skirt
  for (const frac of [0.18, 0.36, 0.54, 0.72, 0.88]) {
    const yb = TOWER_BODY_H + (CROWN_SKIRT_H - TOWER_BODY_H) * (frac * frac);
    const tb = top.tHalf + (SPINE_HALF_W - top.tHalf) * frac;
    addLocalBox(trimBuf, frame, -tb - 0.14, -tb + 0.2, yb - 0.2, yb + 0.2, skirtS0, skirtS1, C_SKIRT_RIB);
    addLocalBox(trimBuf, frame, tb - 0.2, tb + 0.14, yb - 0.2, yb + 0.2, skirtS0, skirtS1, C_SKIRT_RIB);
  }

  // 8. Asymmetrical curved white needle crown wing halves on South & North ends
  emitCrownWingHalf(wallsBuf, frame, -1, FIN_LOW_PEAK_H);   // West fin (slightly lower peak)
  emitCrownWingHalf(wallsBuf, frame, 1, FIN_HIGH_PEAK_H);   // East fin (taller signature needle tip!)

  // 9. Central mechanical penthouse crown spine + vertical seam detailing
  addLocalBox(wallsBuf, frame, -SPINE_HALF_W, SPINE_HALF_W, CROWN_SKIRT_H - 1.5, SPINE_TOP_H, skirtS0, skirtS1, C_SPINE, {
    skipBottom: true,
    shadeSide: 1.0,
    shadeFront: 0.92,
  });
  addLocalBox(trimBuf, frame, -SPINE_HALF_W - 0.14, SPINE_HALF_W + 0.14, SPINE_TOP_H - 0.35, SPINE_TOP_H + 0.25, skirtS0 - 0.1, skirtS1 + 0.1, C_METAL);
  for (let i = 1; i <= 6; i++) {
    const sm = skirtS0 + ((skirtS1 - skirtS0) * i) / 7;
    addLocalBox(trimBuf, frame, -SPINE_HALF_W - 0.08, SPINE_HALF_W + 0.08, CROWN_SKIRT_H, SPINE_TOP_H - 0.3, sm - 0.12, sm + 0.12, C_SPINE_SEAM);
  }

  // 10. Iconic twin rooftop flagpoles (animated cloth banners mounted per tile rig) + slender lightning masts
  emitFlagpole(trimBuf, frame, 37.4);
  emitFlagpole(trimBuf, frame, 4.4);
  for (const ms of [15.5, 26.3]) {
    addLocalBox(trimBuf, frame, -0.10, 0.10, SPINE_TOP_H, SPINE_TOP_H + 9.2, ms - 0.10, ms + 0.10, C_METAL);
  }

  // Suppress unused constant lint if roofBuf is not needed without the removed podium
  void roofBuf;
  void C_WHITE_SHADE;
  return true;
}

/**
 * Emits a crisp lightweight mid-LOD silhouette of the full-block Edificio Coltejer so its
 * bold proportions, needle crown, and flags remain unmistakably recognizable across downtown.
 */
export function emitEdificioColtejerMid(
  b: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const frame = resolveColtejerFrame(b, gradedGrid, tileSizeM);
  if (!frame) return false;

  const buryRel = frame.buryY - frame.floorY;
  const base = slabBoundsAt(0);
  const top = slabBoundsAt(TOWER_BODY_H);

  // Full-block dark bronze tapered tower core (no lower western podium)
  addFastLocalBox(buf, frame, -base.tHalf, base.tHalf, base.s0 + END_WALL_THICK - 0.2, base.s1 - END_WALL_THICK + 0.2, buryRel, -top.tHalf, top.tHalf, top.s0 + END_WALL_THICK - 0.2, top.s1 - END_WALL_THICK + 0.2, TOWER_BODY_H, C_FIN_SIDE);
  // Twin white end slabs
  for (const isSouth of [true, false]) {
    const bs0 = isSouth ? base.s0 : base.s1 - END_WALL_THICK;
    const bs1 = isSouth ? base.s0 + END_WALL_THICK : base.s1;
    const ts0 = isSouth ? top.s0 : top.s1 - END_WALL_THICK;
    const ts1 = isSouth ? top.s0 + END_WALL_THICK : top.s1;
    addFastLocalBox(buf, frame, -base.tHalf, base.tHalf, bs0, bs1, buryRel, -top.tHalf, top.tHalf, ts0, ts1, TOWER_BODY_H, C_WHITE);
  }
  // Swept concave crown body
  const segs = 5;
  for (let i = 0; i < segs; i++) {
    const f0 = i / segs;
    const f1 = (i + 1) / segs;
    const y0 = TOWER_BODY_H + (CROWN_SKIRT_H - TOWER_BODY_H) * (f0 * f0);
    const y1 = TOWER_BODY_H + (CROWN_SKIRT_H - TOWER_BODY_H) * (f1 * f1);
    const t0 = top.tHalf + (SPINE_HALF_W - top.tHalf) * f0;
    const t1 = top.tHalf + (SPINE_HALF_W - top.tHalf) * f1;
    addFastLocalBox(buf, frame, -t0, t0, top.s0 + 1.5, top.s1 - 1.5, y0, -t1, t1, top.s0 + 1.5, top.s1 - 1.5, y1, C_SKIRT);
  }
  // Mechanical spine + metallic flagpole masts (animated banners mounted per tile rig)
  addFastLocalBox(buf, frame, -SPINE_HALF_W, SPINE_HALF_W, top.s0 + 1.5, top.s1 - 1.5, CROWN_SKIRT_H - 1.0, -SPINE_HALF_W, SPINE_HALF_W, top.s0 + 1.5, top.s1 - 1.5, SPINE_TOP_H, C_SPINE);
  addFastLocalBox(buf, frame, -0.18, 0.18, 37.2, 37.6, SPINE_TOP_H, -0.18, 0.18, 37.2, 37.6, FLAGPOLE_TOP_H, C_METAL);
  addFastLocalBox(buf, frame, -0.18, 0.18, 4.2, 4.6, SPINE_TOP_H, -0.18, 0.18, 4.2, 4.6, FLAGPOLE_TOP_H, C_METAL);
  return true;
}
