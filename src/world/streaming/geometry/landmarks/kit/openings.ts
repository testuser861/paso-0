import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import {
  emitBox,
  emitFrontArch,
  emitFrontPanel,
  type LandmarkLocalFrame,
  type RGB,
} from './core';

/**
 * Shared architectural openings kit: windows, doors, arched portals, louvers, and ribbon glazing.
 * Upgrading any component here automatically improves every landmark that consumes it.
 */

const DEFAULT_GLASS: RGB = [0.10, 0.11, 0.13];
const DEFAULT_MULLION: RGB = [0.94, 0.90, 0.81];

/** Emits a framed dark-glass window with optional cross muntins on a +w facade. */
export function emitFramedWindow(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  hw: number,
  y0: number,
  y1: number,
  wFace: number,
  frameCol: RGB,
  glassCol: RGB = DEFAULT_GLASS,
  mullion = true,
  baseY = f.floorY,
  mullionCol: RGB = DEFAULT_MULLION
): void {
  emitBox(buf, f, cu - hw - 0.18, cu + hw + 0.18, y0 - 0.16, y1 + 0.18, wFace - 0.05, wFace + 0.14, frameCol, { baseY });
  emitFrontPanel(buf, f, cu - hw, cu + hw, y0, y1, wFace + 0.155, glassCol, baseY);
  if (mullion) {
    emitFrontPanel(buf, f, cu - 0.045, cu + 0.045, y0, y1, wFace + 0.175, mullionCol, baseY);
    const ym = (y0 + y1) * 0.5;
    emitFrontPanel(buf, f, cu - hw, cu + hw, ym - 0.045, ym + 0.045, wFace + 0.175, mullionCol, baseY);
  }
}

export interface WoodDoorOptions {
  doorCol: RGB;
  stileCol: RGB;
  frameCol?: RGB;
  archRadius?: number;
  baseY?: number;
  panels?: number;
}

/**
 * Emits a recessed wooden double door (rectangular or semicircular arched portal)
 * with raised molding surround, center seam stile, and paneled wood relief.
 */
export function emitWoodPortalDoor(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  hw: number,
  y0: number,
  yTopRect: number,
  wFace: number,
  opts: WoodDoorOptions
): void {
  const baseY = opts.baseY ?? f.floorY;
  const r = opts.archRadius ?? 0;
  if (opts.frameCol) {
    emitBox(buf, f, cu - hw - 0.30, cu - hw, y0, yTopRect, wFace - 0.05, wFace + 0.24, opts.frameCol, { baseY });
    emitBox(buf, f, cu + hw, cu + hw + 0.30, y0, yTopRect, wFace - 0.05, wFace + 0.24, opts.frameCol, { baseY });
    emitBox(buf, f, cu - hw - 0.42, cu + hw + 0.42, yTopRect + r, yTopRect + r + 0.34, wFace - 0.05, wFace + 0.30, opts.frameCol, { baseY });
  }
  emitFrontPanel(buf, f, cu - hw, cu + hw, y0, yTopRect, wFace + 0.06, opts.doorCol, baseY);
  if (r > 0) {
    emitFrontArch(buf, f, cu, yTopRect, hw, r, wFace + 0.06, opts.doorCol, 7, baseY);
  }
  // Center meeting stile
  emitFrontPanel(buf, f, cu - 0.055, cu + 0.055, y0, yTopRect + r * 0.92, wFace + 0.09, opts.stileCol, baseY);
  // Cross panel molding bars
  const panels = opts.panels ?? 3;
  for (let i = 1; i < panels; i++) {
    const py = y0 + ((yTopRect - y0) * i) / panels;
    emitFrontPanel(buf, f, cu - hw + 0.08, cu + hw - 0.08, py - 0.05, py + 0.05, wFace + 0.085, opts.stileCol, baseY);
  }
}

/** Emits a horizontal louvered vent/belfry panel on a +w facade. */
export function emitLouverPanel(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  hw: number,
  y0: number,
  y1: number,
  wFace: number,
  slatCol: RGB,
  backCol: RGB,
  slats = 5,
  baseY = f.floorY
): void {
  emitFrontPanel(buf, f, cu - hw, cu + hw, y0, y1, wFace, backCol, baseY);
  for (let i = 0; i < slats; i++) {
    const sy = y0 + ((y1 - y0) * (i + 0.5)) / slats;
    emitFrontPanel(buf, f, cu - hw + 0.04, cu + hw - 0.04, sy - 0.05, sy + 0.05, wFace + 0.02, slatCol, baseY);
  }
}

/** Emits a modern horizontal ribbon window band with vertical mullion divisions. */
export function emitRibbonWindowBand(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  u0: number,
  u1: number,
  y0: number,
  y1: number,
  wFace: number,
  glassCol: RGB,
  mullionCol: RGB,
  divisions = 2,
  baseY = f.floorY
): void {
  emitFrontPanel(buf, f, u0, u1, y0, y1, wFace, glassCol, baseY);
  for (let i = 1; i < divisions; i++) {
    const mu = u0 + ((u1 - u0) * i) / divisions;
    emitFrontPanel(buf, f, mu - 0.08, mu + 0.08, y0, y1, wFace + 0.03, mullionCol, baseY);
  }
}

/**
 * Emits a classical arched upper-story clerestory window with projecting corbelled sill,
 * molded surround, keystone cap, dark glazing, vertical/horizontal lattice panes, and
 * radial fanlight muntins.
 */
export function emitArchedLatticeWindow(
  buf: ArchLayerBuffer,
  f: LandmarkLocalFrame,
  cu: number,
  winHW: number,
  y0: number,
  y1: number,
  wFace: number,
  frameCol: RGB,
  trimDarkCol: RGB,
  glassCol: RGB,
  mullionCol: RGB,
  baseY = f.floorY
): void {
  const springY = y1 - 0.35;
  const archRY = 0.65;
  // Molded vertical surround + arched top block
  emitBox(buf, f, cu - winHW - 0.28, cu + winHW + 0.28, y0 - 0.16, y1 + 0.34, wFace - 0.05, wFace + 0.22, frameCol, { baseY });
  // Projecting sill resting on twin small brackets (corbels)
  emitBox(buf, f, cu - winHW - 0.38, cu + winHW + 0.38, y0 - 0.28, y0 - 0.08, wFace - 0.05, wFace + 0.34, trimDarkCol, { baseY });
  for (const sgn of [-1, 1] as const) {
    emitBox(buf, f, cu + sgn * (winHW + 0.04) - 0.12, cu + sgn * (winHW + 0.04) + 0.12, y0 - 0.50, y0 - 0.28, wFace - 0.02, wFace + 0.28, trimDarkCol, { baseY });
  }
  // Projecting cornice hood + central keystone
  emitBox(buf, f, cu - winHW - 0.38, cu + winHW + 0.38, y1 + 0.22, y1 + 0.44, wFace - 0.05, wFace + 0.34, trimDarkCol, { baseY });
  emitBox(buf, f, cu - 0.15, cu + 0.15, y1 + 0.08, y1 + 0.48, wFace + 0.18, wFace + 0.38, trimDarkCol, { baseY });
  // Glazing body + arched fanlight
  emitFrontPanel(buf, f, cu - winHW, cu + winHW, y0, springY, wFace + 0.235, glassCol, baseY);
  emitFrontArch(buf, f, cu, springY, winHW, archRY, wFace + 0.235, glassCol, 7, baseY);
  // White lattice grid (3 vertical muntins + 2 horizontal bars + arch ring)
  for (const mx of [-winHW * 0.5, 0, winHW * 0.5]) {
    emitFrontPanel(buf, f, cu + mx - 0.04, cu + mx + 0.04, y0, springY + (mx === 0 ? archRY * 0.94 : archRY * 0.65), wFace + 0.25, mullionCol, baseY);
  }
  emitFrontPanel(buf, f, cu - winHW, cu + winHW, y0 + 0.66, y0 + 0.74, wFace + 0.25, mullionCol, baseY);
  emitFrontPanel(buf, f, cu - winHW, cu + winHW, springY - 0.08, springY, wFace + 0.25, mullionCol, baseY);
}
