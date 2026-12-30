import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  emitOrientedDisc,
  type LandmarkLocalFrame,
  type RGB,
} from './core';

/**
 * Shared architectural & street-side props kit:
 * crosses, classical urn finials, clock dials, stone benches, and rooftop flagpoles.
 */

/** Emits a classical stepped urn/amphora finial perched on a square parapet pier. */
export function emitUrnFinial(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u: number,
  yBase: number,
  w: number,
  trimCol: RGB,
  bodyCol: RGB,
  scale = 1.0,
  baseY = f.floorY
): void {
  // Molded square plinth base
  emitBox(buf, f, u - 0.30 * scale, u + 0.30 * scale, yBase, yBase + 0.24 * scale, w - 0.30 * scale, w + 0.30 * scale, trimCol, { baseY });
  emitBox(buf, f, u - 0.22 * scale, u + 0.22 * scale, yBase + 0.24 * scale, yBase + 0.40 * scale, w - 0.22 * scale, w + 0.22 * scale, bodyCol, { baseY });
  // Tapered stem & bulbous amphora belly
  emitBox(buf, f, u - 0.14 * scale, u + 0.14 * scale, yBase + 0.40 * scale, yBase + 0.58 * scale, w - 0.14 * scale, w + 0.14 * scale, trimCol, { baseY });
  emitBox(buf, f, u - 0.26 * scale, u + 0.26 * scale, yBase + 0.58 * scale, yBase + 0.94 * scale, w - 0.26 * scale, w + 0.26 * scale, bodyCol, { baseY });
  emitBox(buf, f, u - 0.20 * scale, u + 0.20 * scale, yBase + 0.94 * scale, yBase + 1.08 * scale, w - 0.20 * scale, w + 0.20 * scale, trimCol, { baseY });
  // Flame/acorn finial tip
  emitBox(buf, f, u - 0.12 * scale, u + 0.12 * scale, yBase + 1.08 * scale, yBase + 1.28 * scale, w - 0.12 * scale, w + 0.12 * scale, bodyCol, { baseY });
  emitBox(buf, f, u - 0.06 * scale, u + 0.06 * scale, yBase + 1.28 * scale, yBase + 1.44 * scale, w - 0.06 * scale, w + 0.06 * scale, trimCol, { baseY });
}

/** Emits a Latin cross finial aligned along U (for towers, domes & crossing cimborrios). */
export function emitCrossFinial(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  yBase: number,
  cw: number,
  height: number,
  armSpan: number,
  thickness: number,
  col: RGB,
  baseY = f.floorY
): void {
  const halfT = thickness * 0.5;
  const armY = yBase + height * 0.65;
  emitBox(buf, f, cu - halfT, cu + halfT, yBase, yBase + height, cw - halfT, cw + halfT, col, { baseY });
  emitBox(buf, f, cu - armSpan * 0.5, cu + armSpan * 0.5, armY - halfT, armY + halfT, cw - halfT, cw + halfT, col, { baseY });
}

/** Emits a round clock dial with rim ring, 12 subtle hour ticks, and 10:10 hands facing outward `(du, dw)`. */
export function emitClockDial(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cy: number,
  cw: number,
  radius: number,
  du: number,
  dw: number,
  rimCol: RGB,
  dialCol: RGB,
  handCol: RGB,
  baseY = f.floorY
): void {
  emitOrientedDisc(buf, f, cu, cy, cw, radius * 1.15, du, dw, rimCol, 10, baseY);
  emitOrientedDisc(buf, f, cu + du * 0.04, cy, cw + dw * 0.04, radius, du, dw, dialCol, 10, baseY);
  // Subtle cardinal hour ticks + hour/minute hands
  const tu = -dw;
  const tw = du;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const rx = Math.cos(a) * radius * 0.78;
    const ry = Math.sin(a) * radius * 0.78;
    const tOff = 0.055;
    emitBox(
      buf,
      f,
      cu + du * 0.055 + tu * rx - 0.04,
      cu + du * 0.055 + tu * rx + 0.04,
      cy + ry - tOff,
      cy + ry + tOff,
      cw + dw * 0.055 + tw * rx - 0.04,
      cw + dw * 0.055 + tw * rx + 0.04,
      handCol,
      { baseY }
    );
  }
  // Hour & minute cross hands
  emitBox(buf, f, cu + du * 0.068 - 0.05, cu + du * 0.068 + 0.05, cy - 0.05, cy + radius * 0.68, cw + dw * 0.068 - 0.05, cw + dw * 0.068 + 0.05, handCol, { baseY });
  emitBox(buf, f, cu + du * 0.068 - 0.05, cu + du * 0.068 + 0.05, cy - 0.05, cy + 0.05, cw + dw * 0.068 - radius * 0.50, cw + dw * 0.068 + radius * 0.50, handCol, { baseY });
}

/**
 * Emits a classic stone park/atrium bench with projecting top seat slab and two inset
 * pedestal legs (open underneath, matching colonial church atriums and plazas).
 */
export function emitStoneBench(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  halfU: number,
  yBot: number,
  yTop: number,
  w0: number,
  w1: number,
  col: RGB,
  legCol: RGB = col,
  baseY = f.floorY
): void {
  const slabH = Math.min(0.11, (yTop - yBot) * 0.28);
  const seatBot = yTop - slabH;
  const legW0 = w0 + (w1 - w0) * 0.14;
  const legW1 = w1 - (w1 - w0) * 0.14;
  const legInset = Math.max(0.12, halfU * 0.26);
  const legHalfT = Math.min(0.10, halfU * 0.16);
  // Two inset stone pedestal legs
  for (const sgn of [-1, 1] as const) {
    const lu = cu + sgn * (halfU - legInset);
    emitBox(buf, f, lu - legHalfT, lu + legHalfT, yBot, seatBot, legW0, legW1, legCol, { baseY, top: false });
    // Subtle plinth foot on each leg
    emitBox(buf, f, lu - legHalfT - 0.03, lu + legHalfT + 0.03, yBot, yBot + 0.06, legW0 - 0.03, legW1 + 0.03, legCol, { baseY, top: false });
  }
  // Projecting flat top stone seat slab
  emitBox(buf, f, cu - halfU, cu + halfU, seatBot, yTop, w0, w1, col, { baseY, bottom: true });
}

/**
 * Emits a vertical hanging cloth banner on two horizontal mounting brackets (front +w face).
 * Used for church jubilee banners, civic flags, and commercial street banners.
 */
export function emitHangingBanner(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  halfU: number,
  y0: number,
  y1: number,
  wFace: number,
  bgCol: RGB,
  borderCol: RGB,
  accentCol: RGB,
  bracketCol: RGB,
  baseY = f.floorY
): void {
  const wFront = wFace + 0.20;
  // Top & bottom iron mounting bars projecting out from the wall
  emitBox(buf, f, cu - halfU - 0.08, cu + halfU + 0.08, y1 - 0.04, y1 + 0.04, wFace - 0.04, wFront + 0.04, bracketCol, { baseY });
  emitBox(buf, f, cu - halfU - 0.08, cu + halfU + 0.08, y0 - 0.04, y0 + 0.04, wFace - 0.04, wFront + 0.04, bracketCol, { baseY });
  // Main fabric panel (thin double-sided slab)
  emitBox(buf, f, cu - halfU, cu + halfU, y0, y1, wFront - 0.025, wFront + 0.025, bgCol, { baseY });
  // Outer vertical edge trim borders
  emitBox(buf, f, cu - halfU, cu - halfU + 0.09, y0 + 0.04, y1 - 0.04, wFront + 0.026, wFront + 0.038, borderCol, { baseY });
  emitBox(buf, f, cu + halfU - 0.09, cu + halfU, y0 + 0.04, y1 - 0.04, wFront + 0.026, wFront + 0.038, borderCol, { baseY });
  // Central horizontal emblem & top header band
  const h = y1 - y0;
  emitBox(buf, f, cu - halfU + 0.14, cu + halfU - 0.14, y1 - h * 0.22, y1 - h * 0.14, wFront + 0.026, wFront + 0.040, accentCol, { baseY });
  emitBox(buf, f, cu - halfU * 0.45, cu + halfU * 0.45, y0 + h * 0.34, y0 + h * 0.56, wFront + 0.026, wFront + 0.042, borderCol, { baseY });
  emitBox(buf, f, cu - halfU + 0.14, cu + halfU - 0.14, y0 + h * 0.10, y0 + h * 0.16, wFront + 0.026, wFront + 0.040, accentCol, { baseY });
}

/** Emits a slim vertical metallic flagpole mast anchored at `(cu, y0, cw)`. */
export function emitFlagpoleMast(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  cw: number,
  y0: number,
  y1: number,
  col: RGB,
  halfWidth = 0.11,
  baseY = f.floorY
): void {
  emitBox(buf, f, cu - halfWidth, cu + halfWidth, y0, y1, cw - halfWidth, cw + halfWidth, col, { baseY });
}
