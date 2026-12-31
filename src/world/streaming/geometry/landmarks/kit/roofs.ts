import type { FastLayerBuffer } from '../../common';
import {
  pushOrientedFastQuad,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
} from './core';

/**
 * Shared architectural roofs, gables, domes & spires kit.
 * Uses the shared `roofBuf: FastLayerBuffer` (terracotta clay tile pattern or flat deck)
 * so upgrading roof slopes or tile styling elevates all landmarks simultaneously.
 */

/** Emits a pitched gable clay-tile roof sloping outward along +/-U (ridge runs along W). */
export function emitPitchedRoofU(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  yEave: number,
  yRidge: number,
  col: RGB,
  colShade: RGB = col,
  baseY = f.floorY,
  soffit = true
): void {
  const um = (u0 + u1) * 0.5;
  const a0 = toWorld(f, u0, yEave, w0, baseY);
  const a1 = toWorld(f, u0, yEave, w1, baseY);
  const b0 = toWorld(f, u1, yEave, w0, baseY);
  const b1 = toWorld(f, u1, yEave, w1, baseY);
  const r0 = toWorld(f, um, yRidge, w0, baseY);
  const r1 = toWorld(f, um, yRidge, w1, baseY);
  const len = (Math.abs(w1 - w0) || 1) * 0.14;
  const slope = Math.hypot((u1 - u0) * 0.5, yRidge - yEave) * 0.14;

  const nLeft = toWorldDir(f, yRidge - yEave, (u1 - u0) * 0.5, 0);
  const nRight = toWorldDir(f, -(yRidge - yEave), (u1 - u0) * 0.5, 0);
  pushOrientedFastQuad(buf, a0, a1, r1, r0, nRight, 0, 0, len, slope, col);
  pushOrientedFastQuad(buf, b1, b0, r0, r1, nLeft, 0, 0, len, slope, colShade);
  if (soffit) {
    const underCol: RGB = [colShade[0] * 0.62, colShade[1] * 0.58, colShade[2] * 0.55];
    const nDownLeft = { x: -nRight.x, y: -nRight.y, z: -nRight.z };
    const nDownRight = { x: -nLeft.x, y: -nLeft.y, z: -nLeft.z };
    pushOrientedFastQuad(buf, a1, a0, r0, r1, nDownLeft, 0, 0, len, slope, underCol, 0.72);
    pushOrientedFastQuad(buf, b0, b1, r1, r0, nDownRight, 0, 0, len, slope, underCol, 0.72);
  }
}

/** Emits a pitched gable clay-tile roof sloping outward along +/-W (ridge runs along U). */
export function emitPitchedRoofW(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  yEave: number,
  yRidge: number,
  col: RGB,
  colShade: RGB = col,
  baseY = f.floorY,
  soffit = true
): void {
  const wm = (w0 + w1) * 0.5;
  const a0 = toWorld(f, u0, yEave, w0, baseY);
  const a1 = toWorld(f, u1, yEave, w0, baseY);
  const b0 = toWorld(f, u0, yEave, w1, baseY);
  const b1 = toWorld(f, u1, yEave, w1, baseY);
  const r0 = toWorld(f, u0, yRidge, wm, baseY);
  const r1 = toWorld(f, u1, yRidge, wm, baseY);
  const len = (Math.abs(u1 - u0) || 1) * 0.14;
  const slope = Math.hypot((w1 - w0) * 0.5, yRidge - yEave) * 0.14;

  const nFront = toWorldDir(f, 0, (w1 - w0) * 0.5, yRidge - yEave);
  const nBack = toWorldDir(f, 0, (w1 - w0) * 0.5, -(yRidge - yEave));
  pushOrientedFastQuad(buf, b0, b1, r1, r0, nFront, 0, 0, len, slope, col);
  pushOrientedFastQuad(buf, a1, a0, r0, r1, nBack, 0, 0, len, slope, colShade);
  if (soffit) {
    const underCol: RGB = [colShade[0] * 0.62, colShade[1] * 0.58, colShade[2] * 0.55];
    const nDownFront = { x: -nFront.x, y: -nFront.y, z: -nFront.z };
    const nDownBack = { x: -nBack.x, y: -nBack.y, z: -nBack.z };
    pushOrientedFastQuad(buf, b1, b0, r0, r1, nDownFront, 0, 0, len, slope, underCol, 0.72);
    pushOrientedFastQuad(buf, a0, a1, r1, r0, nDownBack, 0, 0, len, slope, underCol, 0.72);
  }
}

/** Emits a single-pitch lean-to aisle roof sloping outward along +U or -U. */
export function emitLeanToRoofU(
  buf: FastLayerBuffer,
  f: LandmarkLocalFrame,
  uIn: number,
  uOut: number,
  w0: number,
  w1: number,
  yIn: number,
  yOut: number,
  col: RGB,
  baseY = f.floorY,
  soffit = true
): void {
  const pIn0 = toWorld(f, uIn, yIn, w0, baseY);
  const pIn1 = toWorld(f, uIn, yIn, w1, baseY);
  const pOut0 = toWorld(f, uOut, yOut, w0, baseY);
  const pOut1 = toWorld(f, uOut, yOut, w1, baseY);
  const sgn = uOut >= uIn ? 1 : -1;
  const nSlope = toWorldDir(f, sgn * Math.abs(yIn - yOut), Math.abs(uOut - uIn), 0);
  const len = (Math.abs(w1 - w0) || 1) * 0.14;
  const slope = Math.hypot(uOut - uIn, yIn - yOut) * 0.14;
  pushOrientedFastQuad(buf, pOut0, pOut1, pIn1, pIn0, nSlope, 0, 0, len, slope, col);
  if (soffit) {
    const underCol: RGB = [col[0] * 0.62, col[1] * 0.58, col[2] * 0.55];
    const nDown = { x: -nSlope.x, y: -nSlope.y, z: -nSlope.z };
    pushOrientedFastQuad(buf, pOut1, pOut0, pIn0, pIn1, nDown, 0, 0, len, slope, underCol, 0.72);
  }
}
