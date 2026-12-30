import type { ArchLayerBuffer } from '../../../../game3d/buildingArchitecture';
import { CATEDRAL_SIDEWALK_ELEV_M } from '../../../../game/catedralLayout';
import {
  CALLE_130_SUR_ANCHOR_OSM_ID,
  CALLE_130_SUR_U_MAX,
  CALLE_130_SUR_U_MIN,
  CALLE_130_SUR_W_MAX,
  CALLE_130_SUR_W_MIN,
  resolveCalle130SurAxesFromPts,
} from '../../../../game/calle130SurLayout';
import type { DecodedHeightGrid, TileBuilding } from '../../types';
import {
  BUILDING_BURY_DEPTH_M,
  dmToGameY,
  finalizeFastLayerBuf,
  makeFastLayerBuf,
  pushFastTopTriUp,
  pushFastTri,
  type FastLayerBuffer,
  type RawNonIndexedGeometryData,
} from '../common';
import { sampleLocalTileHeightY } from '../terrain';
import {
  DEFAULT_MAT_SEED,
  STYLE_BRICK,
  STYLE_STUCCO,
  emitBox,
  emitFastBox,
  emitFramedWindow,
  emitFrontArch,
  emitFrontPanel,
  emitIronBalcony,
  emitOverhangingEaves,
  emitPitchedRoofW,
  emitRibbonWindowBand,
  emitRollUpShutter,
  emitSlopedAwning,
  emitTileGridFacade,
  type LandmarkLocalFrame,
  type RGB,
} from './kit';

/**
 * Anchor OSM way ID for the Parque Principal de Caldas — Calle 130 Sur north-side commercial
 * corridor (tile 9_63, moving east → west from Carrera 50 corner toward Carrera 51).
 *
 * `1305912746` is the signature 4-story diagonal terracotta-and-cream tile building
 * (`ALMACEN Dala` + doorway `50-30` + `Todo a: $10.000 El Gigante de la Peatonal`).
 */
export { CALLE_130_SUR_ANCHOR_OSM_ID };

/**
 * Adjacent building OSM way IDs along the Calle 130 Sur north side remodeled together from
 * the 6 attached Street View photos (ago 2025 corner + ago 2019 strip). Skipping these in the
 * generic pass avoids Z-fighting and locks the entire block to one triangulated frontage frame.
 *
 * Note: `1305912747` (corner `Helados & Frutas` + `A Todo Vapor` on Cra. 50) remains owned by
 * `catedralLasMercedes.ts` for its eastern corner mass (`u ∈ [0, 8.2]`) and Cra. 50 frontage;
 * this module adds its south Calle 130 Sur storefront details (`u ∈ [0, 8.2]`) and the west
 * bays (`Claro / Tecnocell`, `HOGAR Dalu`, `Pan de cada día`, `u ∈ [8.2, 24.33]`).
 */
export const CALLE_130_SUR_SURROUNDING_OSM_IDS: ReadonlySet<number> = new Set<number>([
  1305912745, // 3-story cream stucco: Diane & Geordi + Mostaza doorway (50-38..50-44)
  1305912744, // 2-story red-brick colonial: Hogarcity + El Aguacero ($5k/$10k/$15k)
]);

// --- Reference palette triangulated from the 6 Street View photos ---
const C_WHITE_COLONIAL: RGB = [0.95, 0.93, 0.89];
const C_CREAM_STUCCO: RGB = [0.93, 0.88, 0.77];
const C_BEIGE_STUCCO: RGB = [0.89, 0.83, 0.71];
const C_OCHRE_TRIM: RGB = [0.86, 0.75, 0.49];
const C_DARK_WOOD: RGB = [0.25, 0.14, 0.09];
const C_DARK_IRON: RGB = [0.12, 0.13, 0.15];
const C_GLASS_DARK: RGB = [0.09, 0.11, 0.14];
const C_ALUM_SILVER: RGB = [0.74, 0.76, 0.78];
const C_CONCRETE_LEDGE: RGB = [0.69, 0.67, 0.62];
const C_FLAT_ROOF: RGB = [0.62, 0.60, 0.56];
const C_TERRACOTTA_ROOF: RGB = [0.91, 0.74, 0.60];
const C_TERRACOTTA_DARK: RGB = [0.72, 0.54, 0.42];
const C_WHITE_PURE: RGB = [0.97, 0.97, 0.96];
const C_BLACK_FASCIA: RGB = [0.10, 0.10, 0.12];

// 1) Helados & Frutas / Duque Helados (u: 0..8.20)
const C_HELADOS_BLUE: RGB = [0.11, 0.29, 0.67];
const C_HELADOS_BLUE_DARK: RGB = [0.08, 0.21, 0.51];
const C_HELADOS_FASCIA: RGB = [0.79, 0.83, 0.87];
const C_HELADOS_POSTER_PINK: RGB = [0.91, 0.56, 0.66];
const C_HELADOS_POSTER_CYAN: RGB = [0.36, 0.72, 0.85];

// 2) Claro / Tecnocell (u: 8.20..14.30)
const C_CLARO_RED: RGB = [0.80, 0.14, 0.16];
const C_CLARO_RED_DARK: RGB = [0.60, 0.09, 0.11];
const C_LED_CYAN: RGB = [0.38, 0.78, 0.96];

// 3) Hogar Dalu white colonial (u: 14.30..18.60)
const C_SHUTTER_CREAM: RGB = [0.88, 0.86, 0.80];
const C_SHUTTER_SLAT: RGB = [0.72, 0.70, 0.64];
const C_DALU_BANNER_RED: RGB = [0.80, 0.19, 0.18];

// 4) Panadería y Cafetería "Pan de cada día" (u: 18.60..24.33)
const C_PAN_RED: RGB = [0.78, 0.16, 0.16];
const C_PAN_CREAM: RGB = [0.95, 0.90, 0.78];
const C_PAN_GOLD: RGB = [0.88, 0.65, 0.22];
const C_PAN_DISPLAY: RGB = [0.88, 0.72, 0.24];

// 5) 4-story diagonal tile building: ALMACEN Dala + $10.000 (1305912746, u: 24.33..35.85)
const C_DALA_TILE_BASE: RGB = [0.67, 0.36, 0.29];
const C_DALA_TILE_CHECK: RGB = [0.90, 0.82, 0.74];
const C_DALA_GOLD: RGB = [0.93, 0.76, 0.24];
const C_DALA_SIGN_DARK: RGB = [0.22, 0.18, 0.14];
const C_TENK_YELLOW: RGB = [0.96, 0.84, 0.18];
const C_TENK_RED: RGB = [0.83, 0.15, 0.17];
const C_BACKPACK_BLUE: RGB = [0.16, 0.42, 0.78];
const C_BACKPACK_PINK: RGB = [0.86, 0.26, 0.52];

// 6) Diane & Geordi + Mostaza (1305912745, u: 35.85..41.95)
const C_MOSTAZA_YELLOW: RGB = [0.95, 0.78, 0.16];
const C_MOSTAZA_RED: RGB = [0.78, 0.18, 0.14];

// 7) Hogarcity + El Aguacero (1305912744, u: 41.95..56.66)
const C_BRICK_RED: RGB = [0.64, 0.31, 0.22];
const C_BRICK_DARK: RGB = [0.49, 0.22, 0.16];
const C_BRICK_OCHRE: RGB = [0.68, 0.42, 0.26];
const C_HOGARCITY_RED: RGB = [0.84, 0.12, 0.14];
const C_UMB_PURPLE: RGB = [0.46, 0.25, 0.62];
const C_UMB_BLUE: RGB = [0.14, 0.46, 0.82];
const C_AGUACERO_MAGENTA: RGB = [0.84, 0.16, 0.54];
const C_AGUACERO_YELLOW: RGB = [0.96, 0.84, 0.16];
const C_AGUACERO_LIME: RGB = [0.38, 0.78, 0.22];

// 8) Unmapped colonial 1-story strip (Foto Touch -> Cra. 51, u: 56.66..76.20)
const C_PHOTO_ACCENT: RGB = [0.28, 0.66, 0.82];
const C_STRIP_BURGUNDY: RGB = [0.56, 0.16, 0.18];

/** Exact east → west facade coordinates along north side of Calle 130 Sur (m). */
const U_HELADOS_END = 8.20;
const U_CLARO_END = 14.30;
const U_DALU_HOUSE_END = 18.60;
const U_PAN_END = 24.33; // exact SE corner of 1305912746
const U_DALA_10K_END = 35.85; // exact SW corner of 1305912746 / SE of 1305912745
const U_DIANE_END = 41.95; // exact SW corner of 1305912745 / SE of 1305912744
const U_HOGARCITY_END = 50.00;
const U_AGUACERO_END = 56.66; // exact SW corner of 1305912744
const U_STRIP_END = 76.20; // strictly east of Carrera 51 carriageway (>= 1.2–2.7 m clearance)

interface Calle130SurFrame extends LandmarkLocalFrame {
  /** Samples terrain + sidewalk height along the sloping Calle 130 Sur frontage. */
  sampleBayBaseY: (uMid: number) => number;
  /** Samples exact terrain + sidewalk surface height at `(u, w)`. */
  sampleSidewalkY: (u: number, w: number) => number;
}

/**
 * Resolves the exact triangulated local coordinate frame `(u, w, y)` from OSM building `1305912746`:
 * - `origin`: SE corner of `1305912747` (`Helados & Frutas` corner at Carrera 50 × Calle 130 Sur)
 * - `+u`: west along Calle 130 Sur north frontage (towards Carrera 51)
 * - `+w`: south outward into Calle 130 Sur pedestrian corridor
 */
export function resolveCalle130SurFrame(
  anchor: TileBuilding,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number
): Calle130SurFrame {
  const poly = anchor.polyDm;
  const n = Math.floor(poly.length / 2);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    pts.push([poly[i * 2] * 0.1, poly[i * 2 + 1] * 0.1]);
  }

  const { ox, oz, ux, uz, wx, wz } = resolveCalle130SurAxesFromPts(pts);

  const fallbackY = dmToGameY(anchor.baseYdm);
  const sampleAt = (u: number, w: number): number => {
    const lx = ox + ux * u + wx * w;
    const lz = oz + uz * u + wz * w;
    if (sampleHeightFn) return sampleHeightFn(lx, lz);
    if (!gradedGrid) return fallbackY;
    return sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz);
  };

  const sampleSidewalkY = (u: number, w: number): number => sampleAt(u, w) + CATEDRAL_SIDEWALK_ELEV_M;

  const sampleBayBaseY = (uMid: number): number => {
    const yL = sampleAt(uMid - 1.5, 0.8);
    const yC = sampleAt(uMid, 0.8);
    const yR = sampleAt(uMid + 1.5, 0.8);
    return Math.max(yL, yC, yR) + CATEDRAL_SIDEWALK_ELEV_M;
  };

  const floorY = sampleBayBaseY(30.0);
  let minCornerY = fallbackY;
  for (const uS of [0, 12, 24, 36, 48, 60, 76]) {
    for (const wS of [-24, -12, 0.5]) {
      const sy = sampleAt(uS, wS);
      if (sy < minCornerY) minCornerY = sy;
    }
  }
  const buryY = minCornerY - BUILDING_BURY_DEPTH_M - 1.8;

  return { ox, oz, ux, uz, wx, wz, floorY, buryY, sampleBayBaseY, sampleSidewalkY };
}

function emitCalle130SurDetailed(
  f: Calle130SurFrame,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer
): void {
  // 1) Helados & Frutas / Duque Helados — south Calle 130 Sur facade details ONLY (u: 0..8.20)
  //    Main white colonial mass, eaves & pitched roof are emitted by `catedralLasMercedes.ts` (3b).
  {
    const baseY = f.sampleBayBaseY(4.1);
    const buryRel = f.buryY - baseY;
    // Chamfered corner blue pillar + royal-blue lower facade wall
    emitBox(trimBuf, f, -0.04, 0.88, buryRel, 2.78, -0.45, 0.14, C_HELADOS_BLUE_DARK, { baseY });
    emitBox(trimBuf, f, 0.88, U_HELADOS_END, buryRel, 2.78, -0.04, 0.08, C_HELADOS_BLUE, { baseY });
    // White counter doorway recessed in center + bright ice-cream poster frames
    emitFrontPanel(trimBuf, f, 2.75, 5.15, 0.0, 2.38, 0.095, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, 3.05, 4.85, 0.0, 2.20, 0.108, C_GLASS_DARK, baseY);
    emitFrontPanel(trimBuf, f, 1.30, 2.35, 1.12, 2.28, 0.098, C_HELADOS_POSTER_PINK, baseY);
    emitFrontPanel(trimBuf, f, 5.65, 6.75, 1.12, 2.28, 0.098, C_HELADOS_POSTER_CYAN, baseY);
    emitFrontPanel(trimBuf, f, 1.42, 2.23, 1.24, 2.16, 0.108, C_WHITE_COLONIAL, baseY);
    emitFrontPanel(trimBuf, f, 5.77, 6.63, 1.24, 2.16, 0.108, C_WHITE_COLONIAL, baseY);
    // Projecting royal-blue sloped canvas awning over sidewalk
    emitSlopedAwning(trimBuf, f, 0.0, U_HELADOS_END, 2.98, 2.66, 0.02, 0.90, C_HELADOS_BLUE, C_HELADOS_BLUE_DARK, 0.24, baseY);
    // Pale gray-blue upper fascia band ("Helados & Frutas / duque helados")
    emitBox(trimBuf, f, -0.02, U_HELADOS_END, 2.98, 3.74, -0.04, 0.30, C_HELADOS_FASCIA, { baseY });
    emitFrontPanel(trimBuf, f, 1.80, 6.20, 3.16, 3.56, 0.315, C_HELADOS_BLUE, baseY);
    // Two upper dark timber French balcony doors + wrap-around white metal balcony railing
    for (const wu of [2.50, 6.05]) {
      emitBox(trimBuf, f, wu - 0.66, wu + 0.66, 4.15, 6.52, -0.03, 0.14, C_DARK_WOOD, { baseY });
      emitFrontPanel(trimBuf, f, wu - 0.48, wu + 0.48, 4.30, 6.38, 0.155, C_GLASS_DARK, baseY);
    }
    emitIronBalcony(trimBuf, f, -0.04, U_HELADOS_END - 0.12, 4.10, 0.56, 0.92, C_WHITE_COLONIAL, C_WHITE_COLONIAL, 0.26, baseY);
  }

  // 2) Claro — Centro de Atención y Ventas / Tecnocell Multiservice (u: 8.20..14.30, inside 1305912747)
  {
    const baseY = f.sampleBayBaseY(11.25);
    const buryRel = f.buryY - baseY;
    const h = 7.75;
    emitBox(wallsBuf, f, U_HELADOS_END, U_CLARO_END, buryRel, h, -6.58, 0.0, C_WHITE_COLONIAL, { baseY, top: false });
    // Bold Claro crimson-red ground-floor piers & surround
    emitBox(trimBuf, f, U_HELADOS_END, U_CLARO_END, 0.0, 2.95, -0.04, 0.08, C_CLARO_RED, { baseY });
    emitFrontPanel(trimBuf, f, 8.90, 12.65, 0.0, 2.75, 0.095, C_GLASS_DARK, baseY);
    // Narrow vertical white shutter strip on west side of Claro storefront
    emitRollUpShutter(trimBuf, f, 12.82, 14.08, 0.0, 2.72, 0.095, C_SHUTTER_CREAM, C_SHUTTER_SLAT, 0.24, baseY);
    // Protruding bright red Claro box canopy + white logo stripe + dark LED ticker sign
    emitBox(trimBuf, f, U_HELADOS_END + 0.08, U_CLARO_END - 0.05, 2.95, 4.18, -0.04, 0.72, C_CLARO_RED, { baseY });
    emitFrontPanel(trimBuf, f, 8.85, 13.75, 3.30, 3.86, 0.735, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, 9.65, 13.55, 3.04, 3.22, 0.735, C_CLARO_RED_DARK, baseY);
    emitBox(trimBuf, f, 10.65, 12.95, 2.52, 2.86, 0.14, 0.34, C_BLACK_FASCIA, { baseY });
    emitFrontPanel(trimBuf, f, 10.75, 12.85, 2.60, 2.78, 0.355, C_LED_CYAN, baseY);
    // Upper white colonial wall with dark shuttered window
    emitBox(trimBuf, f, 10.55, 11.95, 4.45, 6.55, -0.03, 0.14, C_DARK_WOOD, { baseY });
    emitFrontPanel(trimBuf, f, 10.72, 11.78, 4.62, 6.40, 0.155, C_GLASS_DARK, baseY);
    emitOverhangingEaves(trimBuf, f, U_HELADOS_END, U_CLARO_END, h, 0.62, C_DARK_WOOD, 0.68, baseY);
    emitPitchedRoofW(roofBuf, f, U_HELADOS_END, U_CLARO_END, -6.65, 0.64, h, h + 2.35, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }

  // 3) Narrow white/cream colonial facade — HOGAR Dalu (u: 14.30..18.60, inside 1305912747)
  {
    const baseY = f.sampleBayBaseY(16.45);
    const buryRel = f.buryY - baseY;
    const h = 7.80;
    emitBox(wallsBuf, f, U_CLARO_END, U_DALU_HOUSE_END, buryRel, h, -6.58, 0.0, C_CREAM_STUCCO, { baseY, top: false });
    // White side pilasters flanking closed double cream roll-up metal shutter doors
    emitBox(trimBuf, f, U_CLARO_END, 14.78, 0.0, 2.95, -0.02, 0.10, C_WHITE_COLONIAL, { baseY });
    emitBox(trimBuf, f, 18.12, U_DALU_HOUSE_END, 0.0, 2.95, -0.02, 0.10, C_WHITE_COLONIAL, { baseY });
    emitRollUpShutter(trimBuf, f, 14.78, 16.42, 0.0, 2.86, 0.06, C_SHUTTER_CREAM, C_SHUTTER_SLAT, 0.22, baseY);
    emitRollUpShutter(trimBuf, f, 16.48, 18.12, 0.0, 2.86, 0.06, C_SHUTTER_CREAM, C_SHUTTER_SLAT, 0.22, baseY);
    emitBox(trimBuf, f, 16.42, 16.48, 0.0, 2.86, 0.02, 0.10, C_SHUTTER_SLAT, { baseY });
    // Slim flat white projecting canopy
    emitBox(trimBuf, f, U_CLARO_END, U_DALU_HOUSE_END, 2.92, 3.12, -0.04, 0.68, C_WHITE_PURE, { baseY });
    // Upper arched white colonial door + small wrought-iron balcony + "C" crest medallion
    emitBox(trimBuf, f, 15.88, 17.02, 3.55, 6.18, -0.03, 0.12, C_DARK_WOOD, { baseY });
    emitFrontPanel(trimBuf, f, 16.02, 16.88, 3.68, 6.02, 0.135, C_WHITE_PURE, baseY);
    emitFrontArch(trimBuf, f, 16.45, 6.26, 0.34, 0.28, 0.08, C_OCHRE_TRIM, 6, baseY);
    emitIronBalcony(trimBuf, f, 15.72, 17.18, 3.52, 0.42, 0.88, C_CONCRETE_LEDGE, C_DARK_IRON, 0.20, baseY);
    // Cream "HOGAR Dalu" painted banner on upper right (east edge next to Claro)
    emitFrontPanel(trimBuf, f, 14.38, 15.80, 4.45, 6.60, 0.06, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, 14.52, 15.66, 5.20, 5.75, 0.075, C_DALU_BANNER_RED, baseY);
    emitFrontPanel(trimBuf, f, 14.52, 15.66, 5.88, 6.22, 0.075, C_DALA_SIGN_DARK, baseY);
    emitOverhangingEaves(trimBuf, f, U_CLARO_END, U_DALU_HOUSE_END, h, 0.62, C_DARK_WOOD, 0.66, baseY);
    emitPitchedRoofW(roofBuf, f, U_CLARO_END, U_DALU_HOUSE_END, -6.65, 0.64, h, h + 2.35, C_TERRACOTTA_DARK, C_TERRACOTTA_ROOF, baseY);
  }

  // 4) Panadería y Cafetería "Pan de cada día" (u: 18.60..24.33, inside 1305912747)
  {
    const baseY = f.sampleBayBaseY(21.46);
    const buryRel = f.buryY - baseY;
    const h = 7.80;
    emitBox(wallsBuf, f, U_DALU_HOUSE_END, U_PAN_END, buryRel, h, -6.58, 0.0, C_CREAM_STUCCO, { baseY, top: false });
    // Dark open bakery storefront + warm yellow display counter interior
    emitFrontPanel(trimBuf, f, 19.05, 23.95, 0.0, 2.78, 0.04, C_GLASS_DARK, baseY);
    emitFrontPanel(trimBuf, f, 19.45, 23.55, 0.0, 1.25, 0.06, C_PAN_DISPLAY, baseY);
    // "Pollo Asado" yellow/red vertical side column on east side
    emitBox(trimBuf, f, U_DALU_HOUSE_END, 19.22, 0.0, 2.82, -0.02, 0.14, C_PAN_GOLD, { baseY });
    emitFrontPanel(trimBuf, f, 18.70, 19.12, 0.55, 1.85, 0.155, C_PAN_RED, baseY);
    // Red-and-cream protruding bakery awning/fascia ("Pan de cada día")
    emitSlopedAwning(trimBuf, f, U_DALU_HOUSE_END, U_PAN_END, 3.05, 2.78, 0.02, 0.72, C_PAN_RED, C_PAN_CREAM, 0.22, baseY);
    emitBox(trimBuf, f, U_DALU_HOUSE_END, U_PAN_END, 3.05, 3.82, -0.04, 0.34, C_PAN_RED, { baseY });
    emitFrontPanel(trimBuf, f, 19.05, 23.90, 3.18, 3.68, 0.355, C_PAN_CREAM, baseY);
    emitFrontPanel(trimBuf, f, 20.45, 22.85, 3.24, 3.62, 0.37, C_PAN_GOLD, baseY);
    // Upper painted sign panel + brown shuttered balcony door with "P" medallion crest
    emitFrontPanel(trimBuf, f, 19.20, 21.55, 4.55, 6.45, 0.05, C_PAN_CREAM, baseY);
    emitFrontPanel(trimBuf, f, 19.35, 21.40, 5.75, 6.25, 0.065, C_PAN_RED, baseY);
    emitBox(trimBuf, f, 22.12, 23.48, 4.10, 6.48, -0.03, 0.12, C_DARK_WOOD, { baseY });
    emitFrontPanel(trimBuf, f, 22.28, 23.32, 4.25, 6.32, 0.135, C_TERRACOTTA_DARK, baseY);
    emitFrontArch(trimBuf, f, 22.80, 6.62, 0.32, 0.26, 0.08, C_PAN_RED, 6, baseY);
    emitOverhangingEaves(trimBuf, f, U_DALU_HOUSE_END, U_PAN_END, h, 0.62, C_DARK_WOOD, 0.68, baseY);
    emitPitchedRoofW(roofBuf, f, U_DALU_HOUSE_END, U_PAN_END, -6.65, 0.64, h, h + 2.35, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }

  // 5) OSM 1305912746 — 4-story diagonal terracotta/cream tile building
  //    (ALMACEN Dala + doorway 50-30 + Todo a: $10.000 El Gigante de la Peatonal, u: 24.33..35.85)
  {
    const baseY = f.sampleBayBaseY(30.1);
    const buryRel = f.buryY - baseY;
    const h = 13.4; // 4 full stories matching Photo 4 & OSM osmHeightDm=12.8 m
    // Main front mass + exact L-shaped rear wing matching OSM polygon 1305912746
    emitBox(wallsBuf, f, U_PAN_END, U_DALA_10K_END, buryRel, h, -13.10, 0.0, C_DALA_TILE_BASE, {
      baseY,
      styleNorm: STYLE_BRICK,
      seed: DEFAULT_MAT_SEED,
      top: false,
    });
    emitBox(wallsBuf, f, 29.10, U_DALA_10K_END, buryRel, h, -21.84, -13.10, C_DALA_TILE_BASE, {
      baseY,
      styleNorm: STYLE_BRICK,
      seed: DEFAULT_MAT_SEED,
      top: false,
    });
    // Crisp checkered/diagonal cream ceramic tile accent pattern across upper 3 floors
    emitTileGridFacade(trimBuf, f, U_PAN_END + 0.15, U_DALA_10K_END - 0.15, 3.70, h - 0.35, 0.02, C_DALA_TILE_CHECK, 0.90, 0.76, 0.34, 0.28, baseY);

    // Concrete horizontal slab band & subtle drip moldings between all 4 floors
    emitBox(trimBuf, f, U_PAN_END - 0.04, U_DALA_10K_END + 0.04, 3.45, 3.68, -0.06, 0.26, C_CONCRETE_LEDGE, { baseY });
    for (const fy of [6.80, 10.05, h - 0.25]) {
      emitBox(trimBuf, f, U_PAN_END - 0.03, U_DALA_10K_END + 0.03, fy, fy + 0.16, -0.04, 0.14, C_CONCRETE_LEDGE, { baseY });
    }
    // 6 wide horizontal aluminum-framed sliding windows (3 upper floors × 2 bays)
    for (const fy of [4.85, 8.05, 11.20]) {
      for (const [wu0, wu1] of [
        [25.15, 29.75],
        [31.15, 35.15],
      ] as const) {
        emitBox(trimBuf, f, wu0 - 0.08, wu1 + 0.08, fy - 0.08, fy + 1.18, -0.02, 0.09, C_ALUM_SILVER, { baseY });
        emitRibbonWindowBand(trimBuf, f, wu0, wu1, fy, fy + 1.10, 0.105, C_GLASS_DARK, C_ALUM_SILVER, 2, baseY);
      }
    }

    // Ground floor EAST bay: ALMACEN Dala (yellow/gold sign, metal awning, hanging backpacks/shoes)
    emitFrontPanel(trimBuf, f, U_PAN_END + 0.35, 29.85, 0.0, 2.65, 0.04, C_GLASS_DARK, baseY);
    // Colorful backpack/shoe display blocks inside ALMACEN Dala storefront
    for (let i = 0; i < 6; i++) {
      const bu = U_PAN_END + 0.72 + i * 0.70;
      const bCol = i % 3 === 0 ? C_BACKPACK_BLUE : i % 3 === 1 ? C_BACKPACK_PINK : C_DALA_GOLD;
      emitBox(trimBuf, f, bu - 0.20, bu + 0.20, 1.55, 2.25, 0.06, 0.24, bCol, { baseY });
    }
    emitSlopedAwning(trimBuf, f, U_PAN_END + 0.10, 30.00, 2.75, 2.48, 0.02, 0.72, C_ALUM_SILVER, C_DALA_SIGN_DARK, 0.08, baseY);
    emitBox(trimBuf, f, U_PAN_END + 0.08, 30.00, 2.75, 3.45, -0.04, 0.24, C_DALA_GOLD, { baseY });
    emitFrontPanel(trimBuf, f, 25.15, 29.35, 2.88, 3.32, 0.255, C_DALA_SIGN_DARK, baseY);
    emitFrontPanel(trimBuf, f, 25.28, 29.22, 2.94, 3.26, 0.268, C_DALA_GOLD, baseY);

    // Center recessed iron-grille doorway ("50-30")
    emitBox(trimBuf, f, 30.00, 30.92, 0.0, 2.85, -0.02, 0.08, C_DALA_TILE_BASE, { baseY, styleNorm: STYLE_BRICK });
    emitFrontPanel(trimBuf, f, 30.14, 30.78, 0.0, 2.35, 0.095, C_DARK_WOOD, baseY);
    emitFrontPanel(trimBuf, f, 30.18, 30.74, 2.42, 2.75, 0.095, C_DARK_IRON, baseY);

    // Ground floor WEST bay: Todo a: $10.000 — El Gigante de la Peatonal
    emitFrontPanel(trimBuf, f, 31.10, U_DALA_10K_END - 0.18, 0.0, 2.55, 0.04, C_GLASS_DARK, baseY);
    emitBox(trimBuf, f, 31.02, U_DALA_10K_END - 0.08, 2.28, 2.58, 0.02, 0.16, C_WHITE_PURE, { baseY });
    // Vibrant yellow fascia with crimson-red "$10.000" sign band + yellow side pillar posters
    emitBox(trimBuf, f, 30.95, U_DALA_10K_END, 2.58, 3.45, -0.04, 0.26, C_TENK_YELLOW, { baseY });
    emitFrontPanel(trimBuf, f, 31.50, 35.30, 2.66, 3.28, 0.275, C_TENK_RED, baseY);
    emitBox(trimBuf, f, 30.95, 31.32, 0.0, 2.58, -0.02, 0.12, C_TENK_YELLOW, { baseY });
    emitFrontPanel(trimBuf, f, 30.99, 31.28, 0.75, 1.95, 0.135, C_TENK_RED, baseY);

    // Flat concrete parapet rooftop matching L-shape footprint
    emitFastBox(roofBuf, f, U_PAN_END, U_DALA_10K_END, h - 0.14, h + 0.08, -13.10, 0.0, C_FLAT_ROOF, C_FLAT_ROOF, baseY);
    emitFastBox(roofBuf, f, 29.10, U_DALA_10K_END, h - 0.14, h + 0.08, -21.84, -13.10, C_FLAT_ROOF, C_FLAT_ROOF, baseY);
  }

  // 6) OSM 1305912745 — 3-story cream/beige stucco building
  //    (Diane & Geordi + narrow Mostaza Sazón y Sabor doorway, u: 35.85..41.95)
  {
    const baseY = f.sampleBayBaseY(38.9);
    const buryRel = f.buryY - baseY;
    const h = 10.6;
    emitBox(wallsBuf, f, U_DALA_10K_END, U_DIANE_END, buryRel, h, -21.83, 0.0, C_BEIGE_STUCCO, {
      baseY,
      styleNorm: STYLE_STUCCO,
      top: false,
    });
    // Ground floor RIGHT (east): Diane & Geordi matte black fascia + clear glass storefront
    emitBox(trimBuf, f, U_DALA_10K_END, 40.35, 2.65, 3.55, -0.04, 0.28, C_BLACK_FASCIA, { baseY });
    emitFrontPanel(trimBuf, f, 36.50, 39.70, 2.96, 3.24, 0.295, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, U_DALA_10K_END + 0.18, 40.20, 0.0, 2.65, 0.04, C_GLASS_DARK, baseY);
    for (const mu of [37.40, 38.80]) {
      emitFrontPanel(trimBuf, f, mu - 0.04, mu + 0.04, 0.0, 2.65, 0.06, C_DARK_IRON, baseY);
    }
    // Ground floor LEFT (west): narrow Mostaza Sazón y Sabor restaurant entry
    emitBox(trimBuf, f, 40.35, U_DIANE_END, 0.0, 2.65, -0.02, 0.10, C_CREAM_STUCCO, { baseY });
    emitFrontPanel(trimBuf, f, 40.58, 41.72, 0.0, 2.28, 0.115, C_WHITE_PURE, baseY);
    emitBox(trimBuf, f, 40.42, 41.90, 2.55, 3.28, -0.02, 0.24, C_MOSTAZA_YELLOW, { baseY });
    emitFrontPanel(trimBuf, f, 40.52, 41.80, 2.65, 2.92, 0.255, C_MOSTAZA_RED, baseY);
    // Upper 2nd & 3rd floors: flush aluminum sliding window on east bay + recessed ornate iron balconies on west bay
    for (const fy of [4.15, 7.25]) {
      emitBox(trimBuf, f, 36.35, 38.85, fy - 0.06, fy + 1.56, -0.02, 0.09, C_ALUM_SILVER, { baseY });
      emitRibbonWindowBand(trimBuf, f, 36.42, 38.78, fy, fy + 1.48, 0.105, C_GLASS_DARK, C_ALUM_SILVER, 2, baseY);
      // Recessed balcony bay with dark ornate iron picket railing (west side above Mostaza)
      emitFrontPanel(trimBuf, f, 39.25, 41.65, fy - 0.35, fy + 1.95, 0.03, C_GLASS_DARK, baseY);
      emitIronBalcony(trimBuf, f, 39.05, 41.82, fy - 0.32, 0.42, 0.88, C_BEIGE_STUCCO, C_DARK_IRON, 0.22, baseY);
    }
    // Overhanging dark timber cornice + flat roof slab
    emitBox(trimBuf, f, U_DALA_10K_END - 0.06, U_DIANE_END + 0.06, h - 0.24, h + 0.10, -0.15, 0.48, C_DARK_WOOD, { baseY });
    emitFastBox(roofBuf, f, U_DALA_10K_END, U_DIANE_END, h - 0.12, h + 0.08, -21.83, 0.0, C_FLAT_ROOF, C_FLAT_ROOF, baseY);
  }

  // 7) OSM 1305912744 — 2-story exposed red-brick colonial buildings
  //    (Hogarcity + EL AGUACER0 $5.000/$10.000/$15.000, u: 41.95..56.66)
  {
    const baseY = f.sampleBayBaseY(49.3);
    const buryRel = f.buryY - baseY;
    const hHogar = 8.45;
    const hAgua = 8.15;

    // 7a) Hogarcity (u: 41.95..50.00)
    emitBox(wallsBuf, f, U_DIANE_END, U_HOGARCITY_END, buryRel, hHogar, -23.33, 0.0, C_BRICK_RED, {
      baseY,
      styleNorm: STYLE_BRICK,
      top: false,
    });
    // Ground floor: bold bright red Hogarcity fascia + white logo bar + flanking red pilasters
    emitBox(trimBuf, f, U_DIANE_END, 42.55, 0.0, 2.85, -0.02, 0.24, C_HOGARCITY_RED, { baseY });
    emitBox(trimBuf, f, U_HOGARCITY_END - 0.55, U_HOGARCITY_END, 0.0, 2.85, -0.02, 0.24, C_HOGARCITY_RED, { baseY });
    emitBox(trimBuf, f, U_DIANE_END, U_HOGARCITY_END, 2.75, 3.88, -0.04, 0.38, C_HOGARCITY_RED, { baseY });
    emitFrontPanel(trimBuf, f, 43.35, 48.65, 3.04, 3.60, 0.395, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, 43.55, 44.15, 3.12, 3.52, 0.408, C_HOGARCITY_RED, baseY);
    // Bright lit open home-goods interior + 3 iconic hanging colorful umbrellas (purple, red, blue)
    emitFrontPanel(trimBuf, f, 42.55, U_HOGARCITY_END - 0.55, 0.0, 2.75, 0.04, C_GLASS_DARK, baseY);
    emitFrontPanel(trimBuf, f, 42.65, U_HOGARCITY_END - 0.65, 0.0, 0.20, 0.055, C_WHITE_COLONIAL, baseY);
    for (const [uu, uCol] of [
      [44.0, C_UMB_PURPLE],
      [46.0, C_HOGARCITY_RED],
      [48.1, C_UMB_BLUE],
    ] as const) {
      emitBox(trimBuf, f, uu - 0.48, uu + 0.48, 2.28, 2.52, 0.08, 0.48, uCol, { baseY });
    }
    // Projecting yellow "Mostaza Sazón y Sabor" blade banner on upper east corner
    emitBox(trimBuf, f, U_DIANE_END - 0.06, U_DIANE_END + 0.06, 4.45, 6.20, 0.16, 0.96, C_MOSTAZA_YELLOW, { baseY });
    emitBox(trimBuf, f, U_DIANE_END - 0.08, U_DIANE_END + 0.08, 5.15, 5.55, 0.22, 0.90, C_MOSTAZA_RED, { baseY });
    // Upper horizontal yellow "Mostaza" banner above red fascia + exposed brick pilasters
    emitFrontPanel(trimBuf, f, 42.55, 47.45, 3.94, 4.46, 0.06, C_MOSTAZA_YELLOW, baseY);
    for (const pu of [U_DIANE_END + 0.18, 45.95, U_HOGARCITY_END - 0.18]) {
      emitBox(trimBuf, f, pu - 0.22, pu + 0.22, 3.88, hHogar, -0.02, 0.16, C_BRICK_DARK, { baseY, styleNorm: STYLE_BRICK });
    }
    // Two semicircular yellow-trimmed colonial arched windows (Photo 5 & 6 signature cue!)
    for (const cu of [44.20, 47.90]) {
      emitBox(trimBuf, f, cu - 1.02, cu + 1.02, 4.70, 6.25, -0.02, 0.12, C_MOSTAZA_YELLOW, { baseY });
      emitFrontArch(trimBuf, f, cu, 6.25, 1.02, 0.95, 0.12, C_MOSTAZA_YELLOW, 7, baseY);
      emitFrontPanel(trimBuf, f, cu - 0.78, cu + 0.78, 4.82, 6.18, 0.135, C_GLASS_DARK, baseY);
      emitFrontArch(trimBuf, f, cu, 6.18, 0.78, 0.72, 0.135, C_GLASS_DARK, 7, baseY);
      emitFrontPanel(trimBuf, f, cu - 0.04, cu + 0.04, 4.82, 6.86, 0.15, C_WHITE_PURE, baseY);
    }
    emitBox(trimBuf, f, U_DIANE_END - 0.04, U_HOGARCITY_END + 0.04, hHogar - 0.32, hHogar, -0.08, 0.32, C_BRICK_DARK, { baseY, styleNorm: STYLE_BRICK });
    emitPitchedRoofW(roofBuf, f, U_DIANE_END, U_HOGARCITY_END, -23.4, 0.34, hHogar, hHogar + 2.45, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);

    // 7b) EL AGUACER0 $5.000 $10.000 $15.000 (u: 50.00..56.66)
    emitBox(wallsBuf, f, U_HOGARCITY_END, U_AGUACERO_END, buryRel, hAgua, -23.33, 0.0, C_BRICK_OCHRE, {
      baseY,
      styleNorm: STYLE_BRICK,
      top: false,
    });
    // Ground floor: bright lime-green vertical jamb pilasters + magenta/yellow projecting box awning
    emitBox(trimBuf, f, U_HOGARCITY_END, 50.52, 0.0, 2.75, -0.02, 0.22, C_AGUACERO_LIME, { baseY });
    emitBox(trimBuf, f, 53.95, 54.45, 0.0, 2.75, -0.02, 0.22, C_AGUACERO_LIME, { baseY });
    emitFrontPanel(trimBuf, f, 50.52, 53.95, 0.0, 2.75, 0.04, C_GLASS_DARK, baseY);
    // Colorful mannequin blocks at entrance
    for (const [mu, mCol] of [
      [51.35, C_TENK_RED],
      [52.25, C_WHITE_COLONIAL],
      [53.15, C_AGUACERO_YELLOW],
    ] as const) {
      emitBox(trimBuf, f, mu - 0.14, mu + 0.14, 0.65, 1.65, 0.08, 0.28, mCol, { baseY });
    }
    emitBox(trimBuf, f, U_HOGARCITY_END, 54.48, 2.75, 3.88, -0.04, 0.85, C_AGUACERO_MAGENTA, { baseY });
    emitFrontPanel(trimBuf, f, 50.25, 54.22, 2.90, 3.72, 0.865, C_AGUACERO_YELLOW, baseY);
    emitFrontPanel(trimBuf, f, 50.65, 53.82, 3.22, 3.55, 0.878, C_AGUACERO_MAGENTA, baseY);
    // Narrow cream colonial pilastered side door ("50-94") on west edge
    emitBox(trimBuf, f, 54.45, U_AGUACERO_END, 0.0, 3.35, -0.02, 0.12, C_CREAM_STUCCO, { baseY });
    emitBox(trimBuf, f, 54.90, 56.15, 0.0, 2.55, 0.02, 0.16, C_DARK_WOOD, { baseY });
    emitFrontPanel(trimBuf, f, 55.02, 56.02, 0.0, 2.42, 0.175, C_GLASS_DARK, baseY);
    // Upper exposed brick/ochre colonial pilasters + cornice + 2 narrow wood-framed windows
    for (const pu of [U_HOGARCITY_END + 0.16, 53.45, U_AGUACERO_END - 0.16]) {
      emitBox(trimBuf, f, pu - 0.20, pu + 0.20, 3.88, hAgua, -0.02, 0.15, C_BRICK_DARK, { baseY, styleNorm: STYLE_BRICK });
    }
    emitFramedWindow(trimBuf, f, 51.85, 0.56, 4.75, 6.45, 0.02, C_DARK_WOOD, C_GLASS_DARK, true, baseY);
    emitFramedWindow(trimBuf, f, 55.05, 0.56, 4.75, 6.45, 0.02, C_DARK_WOOD, C_GLASS_DARK, true, baseY);
    emitBox(trimBuf, f, U_HOGARCITY_END - 0.04, U_AGUACERO_END + 0.04, hAgua - 0.34, hAgua, -0.08, 0.34, C_BRICK_DARK, { baseY, styleNorm: STYLE_BRICK });
    emitPitchedRoofW(roofBuf, f, U_HOGARCITY_END, U_AGUACERO_END, -23.4, 0.34, hAgua, hAgua + 2.35, C_TERRACOTTA_DARK, C_TERRACOTTA_ROOF, baseY);
  }

  // 8) Unmapped corner lot on OSM (west of 1305912744, south of 1305912741 toward Carrera 51):
  //    Low 1-story colonial clay-tile-roof commercial strip starting with FOTO TOUCH (u: 56.66..76.20)
  {
    const baseY = f.sampleBayBaseY(66.4);
    const buryRel = f.buryY - baseY;
    const h = 4.15;
    emitBox(wallsBuf, f, U_AGUACERO_END, U_STRIP_END, buryRel, h, -23.80, 0.0, C_WHITE_COLONIAL, {
      baseY,
      styleNorm: STYLE_STUCCO,
      top: false,
    });
    // Bay 1: FOTO TOUCH (u: 56.66..61.80) — black fascia with cyan/white logo bar
    emitBox(trimBuf, f, U_AGUACERO_END + 0.10, 61.75, 2.52, 3.28, -0.04, 0.24, C_BLACK_FASCIA, { baseY });
    emitFrontPanel(trimBuf, f, 57.35, 61.05, 2.74, 3.06, 0.255, C_WHITE_PURE, baseY);
    emitFrontPanel(trimBuf, f, 59.30, 60.95, 2.78, 3.02, 0.268, C_PHOTO_ACCENT, baseY);
    emitFrontPanel(trimBuf, f, 57.25, 61.15, 0.0, 2.52, 0.05, C_GLASS_DARK, baseY);

    // Bay 2 (u: 61.80..66.80) — white colonial storefront + dark charcoal fascia
    emitBox(trimBuf, f, 61.85, 66.70, 2.52, 3.20, -0.04, 0.20, C_DALA_SIGN_DARK, { baseY });
    emitFrontPanel(trimBuf, f, 62.35, 66.15, 0.0, 2.52, 0.05, C_DARK_WOOD, baseY);

    // Bay 3 (u: 66.80..71.50) — cream storefront + burgundy/red awning & roll-up shutter
    emitRollUpShutter(trimBuf, f, 67.35, 70.95, 0.0, 2.52, 0.06, C_SHUTTER_CREAM, C_SHUTTER_SLAT, 0.24, baseY);
    emitSlopedAwning(trimBuf, f, 66.95, 71.35, 2.86, 2.56, 0.02, 0.65, C_STRIP_BURGUNDY, C_STRIP_BURGUNDY, 0.18, baseY);

    // Bay 4 (u: 71.50..76.20) — Carrera 51 corner colonial facade with dark timber corner door
    emitBox(trimBuf, f, 72.10, 75.50, 0.0, 2.58, -0.02, 0.14, C_DARK_WOOD, { baseY });
    emitFrontPanel(trimBuf, f, 72.30, 75.30, 0.0, 2.42, 0.155, C_GLASS_DARK, baseY);
    emitBox(trimBuf, f, 71.50, U_STRIP_END, 2.58, 3.16, -0.03, 0.18, C_OCHRE_TRIM, { baseY });

    // Shared overhanging colonial eaves & pitched terracotta clay-tile roof (ends safely east of Cra. 51)
    emitOverhangingEaves(trimBuf, f, U_AGUACERO_END, U_STRIP_END, h, 0.70, C_DARK_WOOD, 0.72, baseY);
    emitPitchedRoofW(roofBuf, f, U_AGUACERO_END, U_STRIP_END, -23.9, 0.72, h, h + 2.25, C_TERRACOTTA_ROOF, C_TERRACOTTA_DARK, baseY);
  }
}

/**
 * Emits the full building-to-building cobble sidewalk mesh spanning Calle 130 Sur from
 * Carrera 50 (`u = -1.65`) to Carrera 51 (`u = 78.55`) and from north facades (`w = -0.45`)
 * to south facades (`w = 8.65`), matching the `sidewalkMat` cobble UV scale (1 tile / 4 m).
 */
export function buildCalle130SurSidewalkGeometryData(
  anchor: TileBuilding,
  gradedGrid: DecodedHeightGrid,
  tileSizeM = 500
): RawNonIndexedGeometryData | null {
  const f = resolveCalle130SurFrame(anchor, gradedGrid, tileSizeM);
  const segU = 32;
  const segW = 4;
  const du = (CALLE_130_SUR_U_MAX - CALLE_130_SUR_U_MIN) / segU;
  const dw = (CALLE_130_SUR_W_MAX - CALLE_130_SUR_W_MIN) / segW;
  const cols = segU + 1;
  const rows = segW + 1;

  const px = new Float32Array(cols * rows);
  const py = new Float32Array(cols * rows);
  const pz = new Float32Array(cols * rows);
  const us = new Float32Array(cols * rows);
  const ws = new Float32Array(cols * rows);
  const nxArr = new Float32Array(cols * rows);
  const nyArr = new Float32Array(cols * rows);
  const nzArr = new Float32Array(cols * rows);

  for (let iw = 0; iw < rows; iw++) {
    const w = CALLE_130_SUR_W_MIN + iw * dw;
    for (let iu = 0; iu < cols; iu++) {
      const u = CALLE_130_SUR_U_MIN + iu * du;
      const idx = iw * cols + iu;
      px[idx] = f.ox + f.ux * u + f.wx * w;
      pz[idx] = f.oz + f.uz * u + f.wz * w;
      py[idx] = f.sampleSidewalkY(u, w);
      us[idx] = u;
      ws[idx] = w;
    }
  }

  for (let iw = 0; iw < rows; iw++) {
    const iw0 = Math.max(0, iw - 1);
    const iw1 = Math.min(rows - 1, iw + 1);
    for (let iu = 0; iu < cols; iu++) {
      const iu0 = Math.max(0, iu - 1);
      const iu1 = Math.min(cols - 1, iu + 1);
      const iL = iw * cols + iu0;
      const iR = iw * cols + iu1;
      const iB = iw0 * cols + iu;
      const iT = iw1 * cols + iu;
      const tux = px[iR] - px[iL];
      const tuy = py[iR] - py[iL];
      const tuz = pz[iR] - pz[iL];
      const twx = px[iT] - px[iB];
      const twy = py[iT] - py[iB];
      const twz = pz[iT] - pz[iB];
      // (tU x tW) -> ensure upward (+Y) normal
      let cnx = tuy * twz - tuz * twy;
      let cny = tuz * twx - tux * twz;
      let cnz = tux * twy - tuy * twx;
      if (cny < 0) {
        cnx = -cnx;
        cny = -cny;
        cnz = -cnz;
      }
      const len = Math.hypot(cnx, cny, cnz) || 1;
      const idx = iw * cols + iu;
      nxArr[idx] = cnx / len;
      nyArr[idx] = cny / len;
      nzArr[idx] = cnz / len;
    }
  }

  const estVerts = segU * segW * 6 + (segW * 2 + segU * 2) * 6;
  const buf = makeFastLayerBuf(estVerts);
  const uvScale = 0.25; // matches sidewalks.ts cobble scale (1 tile per 4 m)

  for (let iw = 0; iw < segW; iw++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iw * cols + iu;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      pushFastTopTriUp(
        buf,
        px[a], py[a], pz[a], nxArr[a], nyArr[a], nzArr[a], us[a] * uvScale, ws[a] * uvScale,
        px[b], py[b], pz[b], nxArr[b], nyArr[b], nzArr[b], us[b] * uvScale, ws[b] * uvScale,
        px[c], py[c], pz[c], nxArr[c], nyArr[c], nzArr[c], us[c] * uvScale, ws[c] * uvScale
      );
      pushFastTopTriUp(
        buf,
        px[a], py[a], pz[a], nxArr[a], nyArr[a], nzArr[a], us[a] * uvScale, ws[a] * uvScale,
        px[c], py[c], pz[c], nxArr[c], nyArr[c], nzArr[c], us[c] * uvScale, ws[c] * uvScale,
        px[d], py[d], pz[d], nxArr[d], nyArr[d], nzArr[d], us[d] * uvScale, ws[d] * uvScale
      );
    }
  }

  // Emit vertical curb skirts so edges seat solidly against Cra. 50 / Cra. 51 and building bases
  const skirtDrop = 0.65;
  const cr = 0.76, cg = 0.74, cb = 0.70;
  const pushSkirt = (i0: number, i1: number, snx: number, snz: number): void => {
    const ax = px[i0], ay = py[i0], az = pz[i0];
    const bx = px[i1], by = py[i1], bz = pz[i1];
    const u0 = 0, u1 = Math.hypot(bx - ax, bz - az) * uvScale;
    const fx = bx - ax, fz = bz - az;
    // Outward winding check: (b-a) x (0,-1,0) = (-fz, 0, fx)
    if (-fz * snx + fx * snz >= 0) {
      pushFastTri(buf, ax, ay, az, bx, by, bz, bx, by - skirtDrop, bz, snx, 0, snz, u0, 0, u1, 0, u1, 0.25, cr, cg, cb);
      pushFastTri(buf, ax, ay, az, bx, by - skirtDrop, bz, ax, ay - skirtDrop, az, snx, 0, snz, u0, 0, u1, 0.25, u0, 0.25, cr, cg, cb);
    } else {
      pushFastTri(buf, ax, ay, az, bx, by - skirtDrop, bz, bx, by, bz, snx, 0, snz, u0, 0, u1, 0.25, u1, 0, cr, cg, cb);
      pushFastTri(buf, ax, ay, az, ax, ay - skirtDrop, az, bx, by - skirtDrop, bz, snx, 0, snz, u0, 0, u0, 0.25, u1, 0.25, cr, cg, cb);
    }
  };

  for (let iw = 0; iw < segW; iw++) {
    // East curb (u = CALLE_130_SUR_U_MIN, facing -u toward Carrera 50)
    pushSkirt(iw * cols, (iw + 1) * cols, -f.ux, -f.uz);
    // West curb (u = CALLE_130_SUR_U_MAX, facing +u toward Carrera 51)
    pushSkirt(iw * cols + segU, (iw + 1) * cols + segU, f.ux, f.uz);
  }
  for (let iu = 0; iu < segU; iu++) {
    // North edge (under north facades, facing -w)
    pushSkirt(iu, iu + 1, -f.wx, -f.wz);
    // South edge (under south facades, facing +w)
    pushSkirt(segW * cols + iu, segW * cols + iu + 1, f.wx, f.wz);
  }

  return finalizeFastLayerBuf(buf);
}

export function emitCalle130SurNear(
  anchor: TileBuilding,
  wallsBuf: ArchLayerBuffer,
  trimBuf: ArchLayerBuffer,
  roofBuf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500,
  sampleHeightFn?: (localX: number, localZ: number) => number
): boolean {
  const f = resolveCalle130SurFrame(anchor, gradedGrid, tileSizeM, sampleHeightFn);
  emitCalle130SurDetailed(f, wallsBuf, trimBuf, roofBuf);
  return true;
}

/**
 * Lightweight mid/far LOD silhouettes preserving exact real-world story heights and roof colors
 * (2-story white/red/cream strip, 4-story terracotta tower `Dala`/`$10k`, 3-story beige `Diane`,
 * 2-story red-brick `Hogarcity`/`Aguacero`, and 1-story colonial corner strip toward Cra. 51).
 */
export function emitCalle130SurMid(
  anchor: TileBuilding,
  buf: FastLayerBuffer,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): boolean {
  const f = resolveCalle130SurFrame(anchor, gradedGrid, tileSizeM);
  const b = (uMid: number) => f.sampleBayBaseY(uMid);
  const buryRel = (by: number) => f.buryY - by;

  // 1305912747 west bays (Claro, Hogar Dalu, Pan de cada día)
  const y1 = b(16.0);
  emitFastBox(buf, f, U_HELADOS_END, U_CLARO_END, buryRel(y1), 7.75, -6.58, 0.0, C_WHITE_COLONIAL, C_TERRACOTTA_ROOF, y1);
  emitFastBox(buf, f, U_CLARO_END, U_DALU_HOUSE_END, buryRel(y1), 7.80, -6.58, 0.0, C_CREAM_STUCCO, C_TERRACOTTA_DARK, y1);
  emitFastBox(buf, f, U_DALU_HOUSE_END, U_PAN_END, buryRel(y1), 7.80, -6.58, 0.0, C_CREAM_STUCCO, C_TERRACOTTA_ROOF, y1);

  // 1305912746 (4-story terracotta/cream Dala + $10.000)
  const y2 = b(30.1);
  emitFastBox(buf, f, U_PAN_END, U_DALA_10K_END, buryRel(y2), 13.4, -13.10, 0.0, C_DALA_TILE_BASE, C_FLAT_ROOF, y2);
  emitFastBox(buf, f, 29.10, U_DALA_10K_END, buryRel(y2), 13.4, -21.84, -13.10, C_DALA_TILE_BASE, C_FLAT_ROOF, y2);

  // 1305912745 (3-story cream stucco Diane & Geordi)
  const y3 = b(38.9);
  emitFastBox(buf, f, U_DALA_10K_END, U_DIANE_END, buryRel(y3), 10.6, -21.83, 0.0, C_BEIGE_STUCCO, C_FLAT_ROOF, y3);

  // 1305912744 (2-story red-brick Hogarcity + El Aguacero)
  const y4 = b(49.3);
  emitFastBox(buf, f, U_DIANE_END, U_HOGARCITY_END, buryRel(y4), 8.45, -23.33, 0.0, C_BRICK_RED, C_TERRACOTTA_ROOF, y4);
  emitFastBox(buf, f, U_HOGARCITY_END, U_AGUACERO_END, buryRel(y4), 8.15, -23.33, 0.0, C_BRICK_OCHRE, C_TERRACOTTA_DARK, y4);

  // Unmapped 1-story colonial strip (Foto Touch -> Cra. 51)
  const y5 = b(66.4);
  emitFastBox(buf, f, U_AGUACERO_END, U_STRIP_END, buryRel(y5), 4.15, -23.80, 0.0, C_WHITE_COLONIAL, C_TERRACOTTA_ROOF, y5);
  return true;
}
