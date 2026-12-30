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
