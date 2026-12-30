import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  pushArchQuad,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
  type Vec3,
} from './core';

/**
 * Reusable roadway markings & traffic-calming geometry builders:
 * parabolic speed humps (`reductores de velocidad / resaltos`), zebra pedestrian crossings,
 * yellow anti-block grid boxes (`cruce despejado`), chevron stripes, and raised road studs (`estoperoles`).
 *
 * NOTE: Catalog & builders only — not auto-placed anywhere on the map yet.
 */

const C_ASPHALT_DARK: RGB = [0.22, 0.23, 0.25];
const C_MARK_YELLOW: RGB = [0.95, 0.78, 0.12];
const C_MARK_WHITE: RGB = [0.94, 0.94, 0.91];

/**
 * Emits a parabolic asphalt speed hump (`reductor de velocidad / resalto`) oriented across
 * roadway width `w in [w0, w1]`, with traffic traveling along `u in [u0, u1]`.
 * Includes optional alternating diagonal yellow warning stripes painted over the hump profile.
 */
export function emitSpeedHump(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yRoad: number,
  w0: number,
  w1: number,
  heightM = 0.10,
  asphaltCol: RGB = C_ASPHALT_DARK,
  stripeCol: RGB = C_MARK_YELLOW,
  stripeCount = 6,
  baseY = f.floorY
): void {
  const segsU = 6;
  const nLen = Math.max(0.1, u1 - u0);
  const wSpan = Math.max(0.2, w1 - w0);

  const profileY = (t: number): number => Math.sin(t * Math.PI) * heightM;

  for (let iu = 0; iu < segsU; iu++) {
    const t0 = iu / segsU;
    const t1 = (iu + 1) / segsU;
    const su0 = u0 + nLen * t0;
    const su1 = u0 + nLen * t1;
    const y0 = yRoad + profileY(t0);
    const y1 = yRoad + profileY(t1);
    const slopeDU = (y0 - y1) / (su1 - su0);
    const nSeg = toWorldDir(f, slopeDU, 1, 0);

    for (let iw = 0; iw < stripeCount; iw++) {
      const sw0 = w0 + (wSpan * iw) / stripeCount;
      const sw1 = w0 + (wSpan * (iw + 1)) / stripeCount;
      const col = iw % 2 === 0 ? stripeCol : asphaltCol;
      pushArchQuad(
        buf,
        toWorld(f, su0, y0, sw1, baseY),
        toWorld(f, su1, y1, sw1, baseY),
        toWorld(f, su1, y1, sw0, baseY),
        toWorld(f, su0, y0, sw0, baseY),
        nSeg,
        0,
        0,
        1,
        1,
        col
      );
    }
  }
}

/** Emits a crisp white zebra pedestrian crossing (`paso peatonal / cebra`) across `[w0, w1]`. */
export function emitZebraCrossing(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yRoad: number,
  w0: number,
  w1: number,
  stripeCol: RGB = C_MARK_WHITE,
  stripeWidthM = 0.48,
  gapWidthM = 0.48,
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = yRoad + 0.022;
  const pitch = Math.max(0.4, stripeWidthM + gapWidthM);
  const wSpan = Math.max(0.5, w1 - w0);
  const count = Math.max(2, Math.floor((wSpan + gapWidthM) / pitch));
  const used = count * pitch - gapWidthM;
  const startW = w0 + (wSpan - used) * 0.5;
  for (let i = 0; i < count; i++) {
    const sw0 = startW + i * pitch;
    const sw1 = sw0 + stripeWidthM;
    pushArchQuad(
      buf,
      toWorld(f, u0, yTop, sw1, baseY),
      toWorld(f, u1, yTop, sw1, baseY),
      toWorld(f, u1, yTop, sw0, baseY),
      toWorld(f, u0, yTop, sw0, baseY),
      nUp,
      0,
      0,
      1,
      1,
      stripeCol
    );
  }
}

/** Emits a yellow intersection anti-block box (`cruce despejado / caja amarilla`). */
export function emitYellowGridBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yRoad: number,
  w0: number,
  w1: number,
  col: RGB = C_MARK_YELLOW,
  borderThickM = 0.22,
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = yRoad + 0.021;
  // Outer rectangle border
  pushArchQuad(buf, toWorld(f, u0, yTop, w1, baseY), toWorld(f, u1, yTop, w1, baseY), toWorld(f, u1, yTop, w1 - borderThickM, baseY), toWorld(f, u0, yTop, w1 - borderThickM, baseY), nUp, 0, 0, 1, 1, col);
  pushArchQuad(buf, toWorld(f, u0, yTop, w0 + borderThickM, baseY), toWorld(f, u1, yTop, w0 + borderThickM, baseY), toWorld(f, u1, yTop, w0, baseY), toWorld(f, u0, yTop, w0, baseY), nUp, 0, 0, 1, 1, col);
  pushArchQuad(buf, toWorld(f, u0, yTop, w1, baseY), toWorld(f, u0 + borderThickM, yTop, w1, baseY), toWorld(f, u0 + borderThickM, yTop, w0, baseY), toWorld(f, u0, yTop, w0, baseY), nUp, 0, 0, 1, 1, col);
  pushArchQuad(buf, toWorld(f, u1 - borderThickM, yTop, w1, baseY), toWorld(f, u1, yTop, w1, baseY), toWorld(f, u1, yTop, w0, baseY), toWorld(f, u1 - borderThickM, yTop, w0, baseY), nUp, 0, 0, 1, 1, col);
  // Central crisp crossbars
  const um = (u0 + u1) * 0.5;
  const wm = (w0 + w1) * 0.5;
  pushArchQuad(buf, toWorld(f, um - borderThickM * 0.5, yTop, w1 - borderThickM, baseY), toWorld(f, um + borderThickM * 0.5, yTop, w1 - borderThickM, baseY), toWorld(f, um + borderThickM * 0.5, yTop, w0 + borderThickM, baseY), toWorld(f, um - borderThickM * 0.5, yTop, w0 + borderThickM, baseY), nUp, 0, 0, 1, 1, col);
  pushArchQuad(buf, toWorld(f, u0 + borderThickM, yTop, wm + borderThickM * 0.5, baseY), toWorld(f, u1 - borderThickM, yTop, wm + borderThickM * 0.5, baseY), toWorld(f, u1 - borderThickM, yTop, wm - borderThickM * 0.5, baseY), toWorld(f, u0 + borderThickM, yTop, wm - borderThickM * 0.5, baseY), nUp, 0, 0, 1, 1, col);
}

/** Emits a row of raised reflective road studs / speed-warning buttons (`estoperoles / tachas`). */
export function emitRoadStudRow(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u: number,
  yRoad: number,
  w0: number,
  w1: number,
  count = 6,
  col: RGB = C_MARK_YELLOW,
  baseY = f.floorY
): void {
  const n = Math.max(2, count);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const sw = w0 + (w1 - w0) * t;
    emitBox(buf, f, u - 0.08, u + 0.08, yRoad + 0.005, yRoad + 0.048, sw - 0.08, sw + 0.08, col, { baseY, bottom: false });
  }
}
