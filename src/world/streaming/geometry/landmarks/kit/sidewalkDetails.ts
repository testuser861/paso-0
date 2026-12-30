import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  pushArchQuad,
  pushArchTri,
  toWorld,
  toWorldDir,
  type LandmarkLocalFrame,
  type RGB,
  type Vec3,
} from './core';

/**
 * Reusable sidewalk & plaza micro-architecture details:
 * bollards, urban planters, trash bins, storm drain grates, manhole covers,
 * tactile warning strips, curb ramps, and decorative curb edge bands.
 *
 * NOTE: Catalog & builders only — not auto-placed anywhere on the map yet.
 */

const C_BOL_DARK: RGB = [0.16, 0.17, 0.20];
const C_BOL_REFLECT: RGB = [0.95, 0.78, 0.14];
const C_TACTILE_YELLOW: RGB = [0.92, 0.74, 0.12];
const C_IRON_GRATE: RGB = [0.19, 0.20, 0.22];
const C_CONCRETE_PLANTER: RGB = [0.68, 0.66, 0.62];
const C_SOIL_DARK: RGB = [0.22, 0.16, 0.11];

/** Emits a protective urban sidewalk bollard (`bolardo`) with optional reflective collar. */
export function emitBollard(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  yBot: number,
  cw: number,
  height = 0.88,
  col: RGB = C_BOL_DARK,
  bandCol: RGB = C_BOL_REFLECT,
  baseY = f.floorY
): void {
  emitBox(buf, f, cu - 0.10, cu + 0.10, yBot, yBot + 0.08, cw - 0.10, cw + 0.10, col, { baseY, top: false });
  emitBox(buf, f, cu - 0.075, cu + 0.075, yBot + 0.08, yBot + height - 0.16, cw - 0.075, cw + 0.075, col, { baseY });
  emitBox(buf, f, cu - 0.078, cu + 0.078, yBot + height - 0.16, yBot + height - 0.08, cw - 0.078, cw + 0.078, bandCol, { baseY });
  emitBox(buf, f, cu - 0.072, cu + 0.072, yBot + height - 0.08, yBot + height, cw - 0.072, cw + 0.072, col, { baseY });
}

/** Emits a concrete sidewalk/plaza planter box (`matera`) with recessed soil bed. */
export function emitPlanterBox(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yBot: number,
  height: number,
  w0: number,
  w1: number,
  wallCol: RGB = C_CONCRETE_PLANTER,
  soilCol: RGB = C_SOIL_DARK,
  baseY = f.floorY
): void {
  const wallT = 0.12;
  const lipH = 0.09;
  emitBox(buf, f, u0, u1, yBot, yBot + height - lipH, w0, w1, wallCol, { baseY, top: false });
  emitBox(buf, f, u0 - 0.03, u1 + 0.03, yBot + height - lipH, yBot + height, w0 - 0.03, w1 + 0.03, wallCol, { baseY });
  // Soil plane recessed slightly below outer coping rim
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const s0 = toWorld(f, u0 + wallT, yBot + height - 0.05, w1 - wallT, baseY);
  const s1 = toWorld(f, u1 - wallT, yBot + height - 0.05, w1 - wallT, baseY);
  const s2 = toWorld(f, u1 - wallT, yBot + height - 0.05, w0 + wallT, baseY);
  const s3 = toWorld(f, u0 + wallT, yBot + height - 0.05, w0 + wallT, baseY);
  pushArchQuad(buf, s0, s1, s2, s3, nUp, 0, 0, 1, 1, soilCol);
}

/** Emits a grounded municipal pedestal trash bin (`caneca pública`). */
export function emitTrashBin(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  yBot: number,
  cw: number,
  bodyCol: RGB = [0.22, 0.28, 0.34],
  frameCol: RGB = C_IRON_GRATE,
  baseY = f.floorY
): void {
  emitBox(buf, f, cu - 0.04, cu + 0.04, yBot, yBot + 0.42, cw - 0.04, cw + 0.04, frameCol, { baseY, top: false });
  emitBox(buf, f, cu - 0.20, cu + 0.20, yBot + 0.36, yBot + 0.94, cw - 0.16, cw + 0.16, bodyCol, { baseY });
  // Hooded rain cap
  emitBox(buf, f, cu - 0.22, cu + 0.22, yBot + 0.94, yBot + 1.02, cw - 0.18, cw + 0.18, frameCol, { baseY });
}

/** Emits a flush cast-iron storm drain grate (`sumidero`) next to a curb gutter. */
export function emitStormGrate(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  ySurf: number,
  w0: number,
  w1: number,
  frameCol: RGB = C_IRON_GRATE,
  slotCol: RGB = [0.06, 0.06, 0.07],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = ySurf + 0.015;
  const f0 = toWorld(f, u0, yTop, w1, baseY);
  const f1 = toWorld(f, u1, yTop, w1, baseY);
  const b1 = toWorld(f, u1, yTop, w0, baseY);
  const b0 = toWorld(f, u0, yTop, w0, baseY);
  pushArchQuad(buf, f0, f1, b1, b0, nUp, 0, 0, 1, 1, frameCol);
  const slots = 4;
  for (let i = 0; i < slots; i++) {
    const su0 = u0 + ((u1 - u0) * (i + 0.18)) / slots;
    const su1 = u0 + ((u1 - u0) * (i + 0.78)) / slots;
    const p0 = toWorld(f, su0, yTop + 0.005, w1 - 0.06, baseY);
    const p1 = toWorld(f, su1, yTop + 0.005, w1 - 0.06, baseY);
    const p2 = toWorld(f, su1, yTop + 0.005, w0 + 0.06, baseY);
    const p3 = toWorld(f, su0, yTop + 0.005, w0 + 0.06, baseY);
    pushArchQuad(buf, p0, p1, p2, p3, nUp, 0, 0, 1, 1, slotCol);
  }
}

/** Emits a circular cast-iron manhole cover (`tapa de alcantarilla`) flush on road or sidewalk. */
export function emitManholeCover(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  ySurf: number,
  cw: number,
  radius = 0.36,
  rimCol: RGB = [0.24, 0.25, 0.27],
  lidCol: RGB = [0.30, 0.31, 0.33],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const segs = 10;
  const center = toWorld(f, cu, ySurf + 0.018, cw, baseY);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const rOuter = radius;
    const rInner = radius * 0.84;
    const o0 = toWorld(f, cu + Math.cos(a0) * rOuter, ySurf + 0.014, cw + Math.sin(a0) * rOuter, baseY);
    const o1 = toWorld(f, cu + Math.cos(a1) * rOuter, ySurf + 0.014, cw + Math.sin(a1) * rOuter, baseY);
    const i1 = toWorld(f, cu + Math.cos(a1) * rInner, ySurf + 0.018, cw + Math.sin(a1) * rInner, baseY);
    const i0 = toWorld(f, cu + Math.cos(a0) * rInner, ySurf + 0.018, cw + Math.sin(a0) * rInner, baseY);
    pushArchQuad(buf, o0, o1, i1, i0, nUp, 0, 0, 1, 1, rimCol);
    pushArchTri(buf, i0, i1, center, nUp, 0, 0, 1, 0, 0.5, 1, lidCol);
  }
}

/** Emits a high-visibility yellow tactile paving warning strip (`franja podotáctil`). */
export function emitTactileStrip(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  ySurf: number,
  w0: number,
  w1: number,
  col: RGB = C_TACTILE_YELLOW,
  ribCol: RGB = [0.76, 0.58, 0.08],
  baseY = f.floorY
): void {
  const nUp: Vec3 = { x: 0, y: 1, z: 0 };
  const yTop = ySurf + 0.016;
  pushArchQuad(
    buf,
    toWorld(f, u0, yTop, w1, baseY),
    toWorld(f, u1, yTop, w1, baseY),
    toWorld(f, u1, yTop, w0, baseY),
    toWorld(f, u0, yTop, w0, baseY),
    nUp,
    0,
    0,
    2,
    1,
    col
  );
  const segs = Math.max(2, Math.round(Math.abs(u1 - u0) / 0.28));
  for (let i = 0; i < segs; i++) {
    const ru = u0 + ((u1 - u0) * (i + 0.5)) / segs;
    pushArchQuad(
      buf,
      toWorld(f, ru - 0.03, yTop + 0.008, w1 - 0.04, baseY),
      toWorld(f, ru + 0.03, yTop + 0.008, w1 - 0.04, baseY),
      toWorld(f, ru + 0.03, yTop + 0.008, w0 + 0.04, baseY),
      toWorld(f, ru - 0.03, yTop + 0.008, w0 + 0.04, baseY),
      nUp,
      0,
      0,
      1,
      1,
      ribCol
    );
  }
}

/** Emits a sloped sidewalk curb ramp (`rebaje peatonal`) connecting `yHigh` (`w0`) to `yLow` (`w1`). */
export function emitCurbRamp(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yHigh: number,
  yLow: number,
  w0: number,
  w1: number,
  slabCol: RGB = C_CONCRETE_PLANTER,
  sideCol: RGB = [0.54, 0.52, 0.49],
  baseY = f.floorY
): void {
  const nSlope = toWorldDir(f, 0, Math.max(0.01, w1 - w0), Math.max(0.01, yHigh - yLow));
  pushArchQuad(
    buf,
    toWorld(f, u0, yLow, w1, baseY),
    toWorld(f, u1, yLow, w1, baseY),
    toWorld(f, u1, yHigh, w0, baseY),
    toWorld(f, u0, yHigh, w0, baseY),
    nSlope,
    0,
    0,
    1,
    1,
    slabCol
  );
  // Subtle left & right cheek wedges
  const nLeft = toWorldDir(f, -1, 0, 0);
  const nRight = toWorldDir(f, 1, 0, 0);
  pushArchTri(
    buf,
    toWorld(f, u0, yLow, w1, baseY),
    toWorld(f, u0, yHigh, w0, baseY),
    toWorld(f, u0, yLow, w0, baseY),
    nLeft,
    0,
    0,
    1,
    1,
    1,
    0,
    sideCol
  );
  pushArchTri(
    buf,
    toWorld(f, u1, yLow, w0, baseY),
    toWorld(f, u1, yHigh, w0, baseY),
    toWorld(f, u1, yLow, w1, baseY),
    nRight,
    0,
    0,
    0,
    1,
    1,
    0,
    sideCol
  );
}
