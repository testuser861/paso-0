import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import { emitBox, emitFrontPanel, type LandmarkLocalFrame, type RGB } from './core';

/**
 * Shared architectural facade ornaments & street-level frontage kit:
 * balustrades, dentil cornices, balcony runs, and commercial storefront bands.
 */

/** Emits a single 3-tier sculpted vase-shaped turned stone baluster (base plinth + bulbous belly + slim neck + cap). */
export function emitTurnedBaluster(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u: number,
  yBot: number,
  yTop: number,
  wCenter: number,
  balusterCol: RGB,
  radius = 0.085,
  baseY = f.floorY
): void {
  const h = yTop - yBot;
  if (h <= 0.12) return;
  const rPlinth = radius * 1.18;
  const rNeck = radius * 0.62;
  const rBelly = radius * 1.28;
  // Square bottom plinth
  emitBox(buf, f, u - rPlinth, u + rPlinth, yBot, yBot + h * 0.16, wCenter - rPlinth, wCenter + rPlinth, balusterCol, { top: false, baseY });
  // Rounded/bulbous vase belly
  emitBox(buf, f, u - rBelly, u + rBelly, yBot + h * 0.16, yBot + h * 0.48, wCenter - rBelly, wCenter + rBelly, balusterCol, { baseY });
  // Tapered upper neck
  emitBox(buf, f, u - rNeck, u + rNeck, yBot + h * 0.48, yBot + h * 0.80, wCenter - rNeck, wCenter + rNeck, balusterCol, { top: false, baseY });
  // Square top collar/cap
  emitBox(buf, f, u - rPlinth, u + rPlinth, yBot + h * 0.80, yTop, wCenter - rPlinth, wCenter + rPlinth, balusterCol, { top: false, baseY });
}

/** Emits a row of sculpted vase-shaped neoclassical balusters between `u0` and `u1`. */
export function emitBalustradeRun(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yBot: number,
  yTop: number,
  wCenter: number,
  railCol: RGB,
  balusterCol: RGB,
  count: number,
  baseY = f.floorY
): void {
  emitBox(buf, f, u0, u1, yBot, yBot + 0.18, wCenter - 0.16, wCenter + 0.16, railCol, { baseY });
  emitBox(buf, f, u0, u1, yTop - 0.18, yTop, wCenter - 0.19, wCenter + 0.19, railCol, { baseY });
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : (i + 0.5) / count;
    const u = u0 + (u1 - u0) * t;
    emitTurnedBaluster(buf, f, u, yBot + 0.18, yTop - 0.18, wCenter, balusterCol, 0.08, baseY);
  }
}

/** Emits a horizontal dentil molding rhythm beneath a projecting cornice. */
export function emitDentilCourse(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  uMin: number,
  uMax: number,
  y0: number,
  y1: number,
  w0: number,
  w1: number,
  step: number,
  col: RGB,
  baseY = f.floorY
): void {
  for (let u = uMin; u <= uMax; u += step) {
    emitBox(buf, f, u - 0.14, u + 0.14, y0, y1, w0, w1, col, { top: false, baseY });
  }
}

/** Emits a ground-floor commercial storefront shutter + projecting fascia sign band. */
export function emitStorefrontBand(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  doorY1: number,
  fasciaY1: number,
  doorCol: RGB,
  fasciaCol: RGB,
  baseY = f.floorY
): void {
  emitFrontPanel(buf, f, u0 + 0.25, u1 - 0.25, 0.0, doorY1, 0.04, doorCol, baseY);
  emitBox(buf, f, u0, u1, doorY1, fasciaY1, -0.06, 0.34, fasciaCol, { baseY });
}

/**
 * Emits a projecting colonial or republican balcony slab with vertical wrought-iron
 * picket railings, side returns, and top handrail (replaces solid black railing blocks).
 */
export function emitIronBalcony(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yDeck: number,
  projW: number,
  railH: number,
  slabCol: RGB,
  ironCol: RGB,
  barSpacing = 0.22,
  baseY = f.floorY
): void {
  const slabThick = 0.14;
  // Projecting stone/wood balcony floor slab
  emitBox(buf, f, u0 - 0.06, u1 + 0.06, yDeck - slabThick, yDeck, -0.02, projW + 0.04, slabCol, { baseY, bottom: true });
  const rBot = yDeck;
  const rTop = yDeck + railH;
  // Front top & bottom horizontal iron bars
  emitBox(buf, f, u0, u1, rTop - 0.055, rTop, projW - 0.04, projW + 0.04, ironCol, { baseY });
  emitBox(buf, f, u0, u1, rBot + 0.04, rBot + 0.09, projW - 0.03, projW + 0.03, ironCol, { baseY });
  // Vertical picket bars along front
  const span = Math.max(0.2, u1 - u0);
  const count = Math.max(3, Math.round(span / barSpacing));
  for (let i = 0; i <= count; i++) {
    const bu = u0 + (span * i) / count;
    emitBox(buf, f, bu - 0.022, bu + 0.022, rBot, rTop - 0.04, projW - 0.022, projW + 0.022, ironCol, { baseY, top: false });
  }
  // Left & right side return rails
  for (const su of [u0, u1]) {
    emitBox(buf, f, su - 0.028, su + 0.028, rTop - 0.055, rTop, 0.0, projW, ironCol, { baseY });
    if (projW > 0.26) {
      const midW = projW * 0.5;
      emitBox(buf, f, su - 0.022, su + 0.022, rBot, rTop - 0.04, midW - 0.022, midW + 0.022, ironCol, { baseY, top: false });
    }
  }
}

/**
 * Emits overhanging colonial timber eaves with rhythmic exposed rafter tails (canecillos)
 * tucked cleanly beneath pitched terracotta clay-tile roofs.
 */
export function emitOverhangingEaves(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yTop: number,
  projW: number,
  woodCol: RGB,
  rafterSpacing = 0.65,
  baseY = f.floorY
): void {
  // Continuous fascia board & soffit ledge
  emitBox(buf, f, u0, u1, yTop - 0.20, yTop, -0.05, projW, woodCol, { baseY, bottom: true });
  const span = Math.max(0.4, u1 - u0);
  const count = Math.max(2, Math.floor(span / rafterSpacing));
  for (let i = 0; i <= count; i++) {
    const ru = u0 + 0.14 + ((span - 0.28) * i) / Math.max(1, count);
    emitBox(buf, f, ru - 0.055, ru + 0.055, yTop - 0.34, yTop - 0.18, 0.02, projW - 0.06, woodCol, { baseY, top: false, bottom: true });
  }
}

/** Emits alternating protruding rusticated ashlar stone blocks framing a grand portal jamb. */
export function emitRusticatedJamb(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  uCenter: number,
  halfW: number,
  y0: number,
  y1: number,
  wFace: number,
  courses: number,
  lightCol: RGB,
  darkCol: RGB,
  baseY = f.floorY
): void {
  const ch = (y1 - y0) / courses;
  for (let i = 0; i < courses; i++) {
    const cy0 = y0 + i * ch + 0.03;
    const cy1 = y0 + (i + 1) * ch - 0.03;
    const proj = i % 2 === 0 ? 0.26 : 0.19;
    emitBox(buf, f, uCenter - halfW, uCenter + halfW, cy0, cy1, wFace - 0.05, wFace + proj, i % 2 === 0 ? lightCol : darkCol, { baseY });
  }
}

/**
 * Emits a projecting sloped fabric/corrugated commercial awning with optional front valance flap
 * extending outward along `+w` over a storefront entrance.
 */
export function emitSlopedAwning(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  yWall: number,
  yFront: number,
  wWall: number,
  wFront: number,
  col: RGB,
  valanceCol: RGB = col,
  valanceH = 0.22,
  baseY = f.floorY
): void {
  const drop = Math.max(0.05, yWall - yFront);
  const proj = Math.max(0.15, wFront - wWall);
  const len = Math.max(0.2, u1 - u0);
  const midY = (yWall + yFront) * 0.5;
  const midW = (wWall + wFront) * 0.5;
  const thick = 0.055;
  // Slightly stepped sloped canopy slab (2 longitudinal strips avoid custom non-axis box math while staying crisp)
  const strips = 3;
  for (let i = 0; i < strips; i++) {
    const t0 = i / strips;
    const t1 = (i + 1) / strips;
    const w0 = wWall + proj * t0;
    const w1 = wWall + proj * t1 + 0.01;
    const yt = yWall - drop * ((t0 + t1) * 0.5);
    emitBox(buf, f, u0, u1, yt - thick, yt, w0, w1, col, { baseY, bottom: true });
  }
  // Front vertical valance flap
  if (valanceH > 0.02) {
    emitBox(buf, f, u0, u1, yFront - valanceH, yFront, wFront - 0.03, wFront + 0.03, valanceCol, { baseY });
  }
  // Subtle slim side struts anchoring awning to storefront wall
  if (len > 1.2 && proj > 0.3) {
    emitBox(buf, f, u0 + 0.04, u0 + 0.09, yFront - 0.08, midY - 0.04, wWall + 0.04, midW + 0.08, valanceCol, { baseY });
    emitBox(buf, f, u1 - 0.09, u1 - 0.04, yFront - 0.08, midY - 0.04, wWall + 0.04, midW + 0.08, valanceCol, { baseY });
  }
}

/** Emits a corrugated horizontal-slat commercial roll-up metal shutter door on a `+w` wall face. */
export function emitRollUpShutter(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  wPlane: number,
  slatLight: RGB,
  slatDark: RGB,
  slatStep = 0.24,
  baseY = f.floorY
): void {
  emitFrontPanel(buf, f, u0, u1, y0, y1, wPlane, slatLight, baseY);
  for (let sy = y0 + slatStep; sy < y1 - 0.06; sy += slatStep) {
    emitFrontPanel(buf, f, u0 + 0.02, u1 - 0.02, sy - 0.025, sy + 0.025, wPlane + 0.012, slatDark, baseY);
  }
}

/**
 * Emits a subtle grid/checkered ceramic tile facade relief on a `+w` wall face using
 * vertex-colored quads (zero extra textures or draw calls), ideal for Colombian modern
 * terracotta-and-cream commercial buildings.
 */
export function emitTileGridFacade(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  wPlane: number,
  tileCol: RGB,
  stepU = 0.72,
  stepY = 0.62,
  tileW = 0.30,
  tileH = 0.26,
  baseY = f.floorY
): void {
  let row = 0;
  for (let y = y0; y + tileH <= y1; y += stepY) {
    const offU = (row % 2) * (stepU * 0.5);
    for (let u = u0 + offU; u + tileW <= u1; u += stepU) {
      emitFrontPanel(buf, f, u, u + tileW, y, y + tileH, wPlane, tileCol, baseY);
    }
    row++;
  }
}

