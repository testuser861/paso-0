import { getTreeColliderSpec } from '../game3d/trees/treeSpecies';
import { PLAZA_ASSET_SPECS } from '../world/streaming/geometry/landmarks/kit/catalog';
import {
  resolveSlopeAdaptedStairFlight,
  type SolvedSlopeStairFlight,
} from '../world/streaming/geometry/landmarks/kit/sidewalkDetails';
import type { StaticCollider } from './types';

/**
 * Shared layout constants & pure-math helpers for Parque Principal de Caldas
 * (Parque Santander, plaza OSM `406657857`, central gazebo anchor OSM `1305538499`, tile `9_63`).
 *
 * Single source of truth consumed by visuals (`parquePrincipalCaldas.ts`),
 * walkable surface sampling (`geo.ts`), and static collision hulls (`tilePhysicsAdapter.ts`).
 *
 * Local frame centered on the octagonal central gazebo (`ox = 154.65, oz = 113.40`):
 *   +u -> East (toward Carrera 49 / Alcaldía)
 *   -u -> West (toward Carrera 50 / Catedral Las Mercedes)
 *   +w -> South (toward Calle 130 Sur)
 *   -w -> North (toward Calle 129 Sur)
 */
export const PARQUE_PRINCIPAL_ANCHOR_OSM_ID = 1305538499;
export const PARQUE_PRINCIPAL_PLAZA_OSM_ID = 406657857;

// --- Shared Central Gazebo, Reflecting Pool & Access Bridge Dimensions ---
export const PARQUE_POOL_SEGS = 16;
export const PARQUE_GAZEBO_SEGS = 8;
export const PARQUE_CENTRAL_POOL_INNER_R = 4.22;
export const PARQUE_CENTRAL_POOL_OUTER_R = 7.50;
export const PARQUE_CENTRAL_POOL_BASIN_R = 7.22;
export const PARQUE_CENTRAL_POOL_CURB_TOP_Y = 0.54;
export const PARQUE_CENTRAL_FENCE_HEIGHT_M = PLAZA_ASSET_SPECS.wroughtIronFence.defaultHeightM;
export const PARQUE_GAZEBO_UPHILL_CLEARANCE_M = 0.06;
export const PARQUE_CENTRAL_PODIUM_TOP_Y = 1.06;
export const PARQUE_CENTRAL_DECK_TOP_Y = 1.12;
export const PARQUE_GAZEBO_COL_R = 3.55;
export const PARQUE_BRIDGE_HALF_WIDTH_U = 1.24;
export const PARQUE_BRIDGE_CHEEK_W = PLAZA_ASSET_SPECS.approachStairs.cheekWidthM;
export const PARQUE_BRIDGE_INNER_W = 4.16;
export const PARQUE_BRIDGE_OUTER_W = 7.62;
export const PARQUE_BRIDGE_TOP_Y = 0.56;
export const PARQUE_BRIDGE_PARAPET_TOP_Y = PARQUE_BRIDGE_TOP_Y + PLAZA_ASSET_SPECS.approachStairs.cheekRailAboveStepM;
export const PARQUE_INNER_STAIRS_W_START = 3.92;
export const PARQUE_INNER_STAIRS_TREAD_M = 0.36;
export const PARQUE_INNER_STAIRS_COUNT = 3;
export const PARQUE_OUTER_STAIRS_TREAD_M = PLAZA_ASSET_SPECS.approachStairs.treadDepthM;
export const PARQUE_OUTER_STAIRS_MAX_RISER_M = PLAZA_ASSET_SPECS.approachStairs.maxRiserM;
export const PARQUE_OUTER_STAIRS_MIN_RISER_M = PLAZA_ASSET_SPECS.approachStairs.minRiserM;

/** Returns true when a pool ring segment angle faces the North or South bridge opening. */
export function isParquePoolBridgeOpening(sinMid: number): boolean {
  return Math.abs(sinMid) > 0.94;
}

/** Returns true when a gazebo octagon bay index (`0..7`) is the South (`1`) or North (`5`) stair entry. */
export function isParqueGazeboStairBay(bayIndex: number): boolean {
  return bayIndex === 1 || bayIndex === 5;
}

export interface ParkPointUW {
  u: number;
  w: number;
}

export interface ParkTreeSpec extends ParkPointUW {
  scale: number;
  isPalm: boolean;
  rotY: number;
  colorIdx: number;
  speciesId?: string;
  /** Optional explicit vertical seating offset override in meters (otherwise resolved from its planter, island, or tree ring). */
  yOffset?: number;
}

export interface ParkRectPlanterSpec {
  id: string;
  u0: number;
  u1: number;
  w0: number;
  w1: number;
  wallHeightM: number;
}

export interface ParkBenchSpec extends ParkPointUW {
  id: string;
  alongU: boolean;
  /** Optional explicit bench rotation in the `(u, w)` plane (`0` = long axis along `+u`, `PI/2` = along `+w`). */
  yawRad?: number;
}

export interface ParkTerraceSpec {
  id: string;
  u0: number;
  u1: number;
  w0: number;
  w1: number;
  sampleU: number;
  sampleW: number;
  heightM: number;
  fenceW: number;
}

/** Four cobalt-blue tiled planter islands symmetrically placed inside the central reflecting pool. */
export const PARQUE_POOL_ISLANDS: ReadonlyArray<{
  id: string;
  u: number;
  w: number;
  r: number;
  kind: 'yellow_flower' | 'lime' | 'red_flower' | 'magenta_flower';
}> = [
  { id: 'sw', u: -4.15, w: 3.95, r: 0.96, kind: 'magenta_flower' },
  { id: 'se', u: 4.35, w: 3.65, r: 0.92, kind: 'magenta_flower' },
  { id: 'nw', u: -4.05, w: -3.95, r: 0.94, kind: 'magenta_flower' },
  { id: 'ne', u: 4.15, w: -3.85, r: 0.94, kind: 'magenta_flower' },
];

/** Four symmetrical quadrants of raised concrete planter beds (`materas`). */
export const PARQUE_RAISED_PLANTERS: ReadonlyArray<ParkRectPlanterSpec> = [
  { id: 'nw-outer', u0: -17.8, u1: -4.6, w0: -22.2, w1: -16.8, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'nw-inner', u0: -16.8, u1: -8.8, w0: -15.6, w1: -9.2, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'ne-outer', u0: 4.6, u1: 17.8, w0: -22.2, w1: -16.8, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'ne-inner', u0: 8.8, u1: 16.8, w0: -15.6, w1: -9.2, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'sw-outer', u0: -17.8, u1: -4.6, w0: 16.8, w1: 22.0, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'sw-inner', u0: -16.8, u1: -8.8, w0: 9.2, w1: 15.6, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'se-outer', u0: 4.6, u1: 17.8, w0: 16.8, w1: 22.0, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
  { id: 'se-inner', u0: 8.8, u1: 16.8, w0: 9.2, w1: 15.6, wallHeightM: PLAZA_ASSET_SPECS.raisedPlanter.defaultHeightM },
];

/** Height of the green turf disc inside each pool island relative to `gazeboBaseY`. */
export const PARQUE_POOL_ISLAND_BED_REL_Y = PARQUE_CENTRAL_POOL_CURB_TOP_Y + 0.095;
/** Rendered plaza paver vertical offset above raw terrain grid (matches `waterAndGreen.ts`). */
export const PARQUE_PLAZA_PAVER_OFFSET_M = PLAZA_ASSET_SPECS.approachStairs.surfaceOffsetM;
/** Small downward trunk embed so root flares never float above turf/pavers on slopes. */
export const PARQUE_TREE_EMBED_M = 0.08;

/** Concrete circular `alcorques` for the 4 pool-ring palms and all 8 tall trees standing on plaza pavement. */
export const PARQUE_TREE_RINGS: ReadonlyArray<{ id: string; u: number; w: number; radius: number }> = [
  { id: 'nw', u: -8.1, w: -7.8, radius: PLAZA_ASSET_SPECS.treeRing.defaultRadiusM },
  { id: 'ne', u: 8.1, w: -7.8, radius: PLAZA_ASSET_SPECS.treeRing.defaultRadiusM },
  { id: 'sw', u: -8.1, w: 7.8, radius: PLAZA_ASSET_SPECS.treeRing.defaultRadiusM },
  { id: 'se', u: 8.1, w: 7.8, radius: PLAZA_ASSET_SPECS.treeRing.defaultRadiusM },
  // Circular green tree rings for the 8 tall trees standing on paved plaza tiles outside raised planters
  { id: 'w-nw', u: -20.2, w: -6.0, radius: 1.24 },
  { id: 'e-nw', u: 20.5, w: -9.5, radius: 1.24 },
  { id: 'w-sw', u: -20.2, w: 5.8, radius: 1.24 },
  { id: 'e-sw', u: 20.2, w: 9.2, radius: 1.24 },
  { id: 'nw-corner', u: -19.6, w: -20.0, radius: 1.24 },
  { id: 'ne-east', u: 19.8, w: -13.2, radius: 1.24 },
  { id: 'sw-corner', u: -19.8, w: 20.2, radius: 1.24 },
  { id: 'se-east', u: 19.8, w: 13.0, radius: 1.24 },
];

/** Low flush circular green beds (`alcorques bajos`) hugging the reflecting pool retaining wall so walkways stay unobstructed. */
export const PARQUE_SHRUB_RINGS: ReadonlyArray<{ id: string; u: number; w: number; radius: number; heightM: number }> = [
  { id: 'pool-wnw', u: -7.37, w: -3.05, radius: 0.54, heightM: 0.14 },
  { id: 'pool-nnw', u: -3.05, w: -7.37, radius: 0.54, heightM: 0.14 },
  { id: 'pool-nne', u: 3.05, w: -7.37, radius: 0.54, heightM: 0.14 },
  { id: 'pool-ene', u: 7.37, w: -3.05, radius: 0.54, heightM: 0.14 },
  { id: 'pool-ese', u: 7.37, w: 3.05, radius: 0.54, heightM: 0.14 },
  { id: 'pool-sse', u: 3.05, w: 7.37, radius: 0.54, heightM: 0.14 },
  { id: 'pool-ssw', u: -3.05, w: 7.37, radius: 0.54, heightM: 0.14 },
  { id: 'pool-wsw', u: -7.37, w: 3.05, radius: 0.54, heightM: 0.14 },
];

/** Twenty modern minimalist concrete park benches lining axial walkways & perimeter.
 *  The 8 inner benches near the fountain sit angled ~30° diagonally facing inward toward the central kiosk. */
const INNER_BENCH_DIAG_RAD = Math.PI / 6; // 30° diagonal angle toward the reflecting pool
export const PARQUE_BENCHES: ReadonlyArray<ParkBenchSpec> = [
  ...[-13.5, -8.5, 8.5, 13.5].flatMap((bu, idx) => [
    { id: `south-${idx}`, u: bu, w: 23.2, alongU: true },
    { id: `north-${idx}`, u: bu, w: -23.4, alongU: true },
  ]),
  ...[-16.0, -7.2, 7.2, 16.0].map((bw, idx) => ({
    id: `west-${idx}`, u: -22.8, w: bw, alongU: false,
  })),
  ...[-13.0, 13.0].flatMap((bw, idx) => [
    {
      id: `inner-ns-w-${idx}`,
      u: -3.5,
      w: bw,
      alongU: true,
      yawRad: Math.sign(bw) * INNER_BENCH_DIAG_RAD,
    },
    {
      id: `inner-ns-e-${idx}`,
      u: 3.5,
      w: bw,
      alongU: true,
      yawRad: -Math.sign(bw) * INNER_BENCH_DIAG_RAD,
    },
  ]),
  ...[-12.5, 12.5].flatMap((bu, idx) => [
    {
      id: `inner-ew-n-${idx}`,
      u: bu,
      w: -3.5,
      alongU: false,
      yawRad: Math.PI / 2 - Math.sign(bu) * INNER_BENCH_DIAG_RAD,
    },
    {
      id: `inner-ew-s-${idx}`,
      u: bu,
      w: 3.5,
      alongU: false,
      yawRad: Math.PI / 2 + Math.sign(bu) * INNER_BENCH_DIAG_RAD,
    },
  ]),
];

/** Two raised east-corner concrete terrace decks bordered by wrought-iron fencing. */
export const PARQUE_EAST_TERRACES: ReadonlyArray<ParkTerraceSpec> = [
  { id: 'se', u0: 21.4, u1: 24.4, w0: 12.2, w1: 21.6, sampleU: 22.2, sampleW: 18.8, heightM: 0.72, fenceW: 21.45 },
  { id: 'ne', u0: 21.4, u1: 24.4, w0: -21.8, w1: -12.2, sampleU: 22.2, sampleW: -19.2, heightM: 0.68, fenceW: -21.65 },
];

/** Two iconic octagonal dark-green-roofed coffee/tinto kiosks along the west side (Cra. 50), sized for 1 vendor inside + 1 buyer outside. */
export const PARQUE_SIDE_KIOSKS: ReadonlyArray<{ id: string; u: number; w: number; radius: number }> = [
  { id: 'sw', u: -19.2, w: 12.2, radius: 1.05 },
  { id: 'nw', u: -19.2, w: -11.2, radius: 1.05 },
];

/** Two bronze bust monuments on stone pedestals (SE & NE corners from Street View photos 3 & 4). */
export const PARQUE_MONUMENTS: ReadonlyArray<{
  id: string;
  u: number;
  w: number;
  radius: number;
  height: number;
  style: 'shield_plinth' | 'tiered_octagonal';
}> = [
  { id: 'se', u: 19.6, w: 17.8, radius: 1.15, height: 3.35, style: 'shield_plinth' },
  { id: 'ne', u: 19.6, w: -18.2, radius: 1.55, height: 3.15, style: 'tiered_octagonal' },
];

/**
 * Curated cast-iron lantern posts (`faroles`) evenly distributed across the gazebo ring,
 * axial walkways, cardinal entrances, and all four outer corners of Parque Principal de Caldas
 * (minimum inter-lamp spacing ~8.8 m, matching the 8.2 m ornamental light pool radius).
 */
export const PARQUE_PRINCIPAL_LAMPS: ReadonlyArray<ParkPointUW> = [
  // Inner gazebo ring (lights central kiosk, reflecting pool & N/S bridge stairs)
  { u: -5.2, w: -11.0 },
  { u: 5.2, w: -11.0 },
  { u: -5.2, w: 11.0 },
  { u: 5.2, w: 11.0 },
  // East/West mid walkway flanks
  { u: -11.2, w: -4.6 },
  { u: 11.2, w: -4.6 },
  { u: -11.2, w: 4.6 },
  { u: 11.2, w: 4.6 },
  // Outer cardinal walkway entrances
  { u: -20.8, w: 0.0 },
  { u: 20.8, w: 0.0 },
  { u: 0.0, w: -20.8 },
  { u: 0.0, w: 20.8 },
  // Outer corner plaza accents (illuminates side coffee kiosks, corner benches, monuments & alcorques)
  { u: -20.6, w: -16.8 },
  { u: 19.8, w: -21.2 },
  { u: -20.6, w: 16.8 },
  { u: 19.8, w: 21.2 },
];

/**
 * Curated lush shade trees, araucarias, bearded Washingtonia fan palms, royal palms & shrubs
 * planted inside the raised planter beds and tree rings (matching the 3 real photos of Parque
 * Principal de Caldas), keeping all 4 axial walkways straight to the central gazebo unobstructed.
 */
export const PARQUE_PRINCIPAL_TREES: ReadonlyArray<ParkTreeSpec> = [
  // NW Quadrant (Cra. 50 / Cll. 129 Sur) — signature Araucaria left of kiosk (Photo 1)
  { u: -12.6, w: -13.6, scale: 1.24, isPalm: false, rotY: 0.4, colorIdx: 0, speciesId: 'araucaria' },
  { u: -16.8, w: -19.2, scale: 1.16, isPalm: false, rotY: 1.1, colorIdx: 2, speciesId: 'guayacan_amarillo' },
  { u: -8.2, w: -20.5, scale: 1.25, isPalm: false, rotY: 2.3, colorIdx: 1, speciesId: 'saman' },
  { u: -15.4, w: -11.0, scale: 1.14, isPalm: false, rotY: 1.2, colorIdx: 2, speciesId: 'mango' },
  { u: -11.4, w: -19.0, scale: 1.05, isPalm: false, rotY: 3.1, colorIdx: 0, speciesId: 'urapan' },
  { u: -20.2, w: -6.0, scale: 1.10, isPalm: false, rotY: 0.9, colorIdx: 3, speciesId: 'mango' },
  { u: -6.4, w: -17.6, scale: 0.94, isPalm: false, rotY: 4.0, colorIdx: 1, speciesId: 'arbusto' },

  // NE Quadrant (Cra. 49 / Cll. 129 Sur) — tall bearded Washingtonia fan palms behind kiosk (Photos 2 & 3)
  { u: 11.8, w: -14.2, scale: 1.22, isPalm: false, rotY: 1.7, colorIdx: 0, speciesId: 'saman' },
  { u: 15.8, w: -20.2, scale: 1.22, isPalm: true, rotY: 2.9, colorIdx: 1, speciesId: 'palma_abanico' },
  { u: 7.4, w: -19.8, scale: 1.18, isPalm: true, rotY: 0.2, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: 14.8, w: -10.8, scale: 1.18, isPalm: false, rotY: 0.5, colorIdx: 3, speciesId: 'araucaria' },
  { u: 10.6, w: -18.2, scale: 1.20, isPalm: false, rotY: 2.1, colorIdx: 0, speciesId: 'mango' },
  { u: 20.5, w: -9.5, scale: 1.20, isPalm: false, rotY: 3.6, colorIdx: 4, speciesId: 'urapan' },
  { u: 6.2, w: -17.4, scale: 0.96, isPalm: false, rotY: 1.9, colorIdx: 2, speciesId: 'arbusto' },

  // SW Quadrant (Cra. 50 / Cll. 130 Sur)
  { u: -12.4, w: 12.8, scale: 1.24, isPalm: false, rotY: 0.8, colorIdx: 1, speciesId: 'saman' },
  { u: -15.6, w: 19.6, scale: 1.20, isPalm: true, rotY: 2.1, colorIdx: 0, speciesId: 'palma' },
  { u: -7.8, w: 19.2, scale: 1.18, isPalm: false, rotY: 4.1, colorIdx: 3, speciesId: 'mango' },
  { u: -14.8, w: 10.8, scale: 1.08, isPalm: false, rotY: 2.6, colorIdx: 1, speciesId: 'guadua' },
  { u: -11.4, w: 18.8, scale: 1.12, isPalm: true, rotY: 0.4, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: -20.2, w: 5.8, scale: 1.14, isPalm: false, rotY: 1.4, colorIdx: 2, speciesId: 'mango' },
  { u: -6.4, w: 17.6, scale: 0.95, isPalm: false, rotY: 3.4, colorIdx: 0, speciesId: 'arbusto' },

  // SE Quadrant (Cra. 49 / Cll. 130 Sur)
  { u: 11.8, w: 12.4, scale: 1.25, isPalm: false, rotY: 2.7, colorIdx: 0, speciesId: 'saman' },
  { u: 15.4, w: 19.5, scale: 1.24, isPalm: true, rotY: 0.6, colorIdx: 1, speciesId: 'palma' },
  { u: 7.4, w: 19.4, scale: 1.18, isPalm: false, rotY: 3.2, colorIdx: 4, speciesId: 'mango' },
  { u: 15.2, w: 10.6, scale: 1.16, isPalm: false, rotY: 1.3, colorIdx: 0, speciesId: 'urapan' },
  { u: 11.2, w: 18.4, scale: 1.16, isPalm: true, rotY: 4.5, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: 20.2, w: 9.2, scale: 1.18, isPalm: false, rotY: 4.8, colorIdx: 2, speciesId: 'mango' },
  { u: 6.4, w: 17.4, scale: 0.95, isPalm: false, rotY: 0.7, colorIdx: 3, speciesId: 'arbusto' },

  // Four inner planter beds framing the kiosk diagonally with lush height variety
  { u: -9.8, w: -10.8, scale: 1.14, isPalm: false, rotY: 1.5, colorIdx: 0, speciesId: 'mango' },
  { u: 9.8, w: -10.8, scale: 1.18, isPalm: true, rotY: 2.8, colorIdx: 1, speciesId: 'palma_abanico' },
  { u: -9.8, w: 10.8, scale: 1.14, isPalm: false, rotY: 0.3, colorIdx: 3, speciesId: 'mango' },
  { u: 9.8, w: 10.8, scale: 1.16, isPalm: false, rotY: 3.9, colorIdx: 2, speciesId: 'araucaria' },

  // Four outer lush border accents along E/W/N/S edges
  { u: -19.6, w: -20.0, scale: 1.12, isPalm: false, rotY: 2.2, colorIdx: 1, speciesId: 'guadua' },
  { u: 19.8, w: -13.2, scale: 1.14, isPalm: false, rotY: 0.9, colorIdx: 0, speciesId: 'mango' },
  { u: -19.8, w: 20.2, scale: 1.15, isPalm: false, rotY: 3.7, colorIdx: 2, speciesId: 'urapan' },
  { u: 19.8, w: 13.0, scale: 1.08, isPalm: false, rotY: 1.1, colorIdx: 4, speciesId: 'guayacan_rosado' },

  // Signature pool-ring palms seated inside the 4 concrete alcorques (replaces static masonry palm drums)
  { u: -8.1, w: -7.8, scale: 0.94, isPalm: true, rotY: 0.3, colorIdx: 0, speciesId: 'palma', yOffset: 0.40 },
  { u: 8.1, w: -7.8, scale: 0.98, isPalm: true, rotY: 1.4, colorIdx: 1, speciesId: 'palma', yOffset: 0.40 },
  { u: -8.1, w: 7.8, scale: 0.92, isPalm: true, rotY: 2.1, colorIdx: 2, speciesId: 'palma', yOffset: 0.40 },
  { u: 8.1, w: 7.8, scale: 0.90, isPalm: true, rotY: 0.8, colorIdx: 3, speciesId: 'palma', yOffset: 0.40 },

  // Manicured Duranta Dorada shrubs hugging the 16-gon reflecting pool retaining wall facets (fills entire bed)
  { u: -7.37, w: -3.05, scale: 0.96, isPalm: false, rotY: 0.4, colorIdx: 0, speciesId: 'duranta', yOffset: 0.0 },
  { u: -3.05, w: -7.37, scale: 0.94, isPalm: false, rotY: 1.9, colorIdx: 1, speciesId: 'duranta', yOffset: 0.0 },
  { u: 3.05, w: -7.37, scale: 0.98, isPalm: false, rotY: 3.1, colorIdx: 2, speciesId: 'duranta', yOffset: 0.0 },
  { u: 7.37, w: -3.05, scale: 0.95, isPalm: false, rotY: 0.9, colorIdx: 3, speciesId: 'duranta', yOffset: 0.0 },
  { u: 7.37, w: 3.05, scale: 0.97, isPalm: false, rotY: 2.4, colorIdx: 0, speciesId: 'duranta', yOffset: 0.0 },
  { u: 3.05, w: 7.37, scale: 0.95, isPalm: false, rotY: 4.0, colorIdx: 1, speciesId: 'duranta', yOffset: 0.0 },
  { u: -3.05, w: 7.37, scale: 0.98, isPalm: false, rotY: 1.3, colorIdx: 2, speciesId: 'duranta', yOffset: 0.0 },
  { u: -7.37, w: 3.05, scale: 0.94, isPalm: false, rotY: 3.7, colorIdx: 3, speciesId: 'duranta', yOffset: 0.0 },

  // Cobalt reflecting-pool island shrubs
  { u: -4.15, w: 3.95, scale: 0.82, isPalm: false, rotY: 1.2, colorIdx: 0, speciesId: 'veranera', yOffset: 0.56 },
  { u: 4.35, w: 3.65, scale: 0.80, isPalm: false, rotY: 2.9, colorIdx: 2, speciesId: 'veranera', yOffset: 0.56 },
  { u: -4.05, w: -3.95, scale: 0.82, isPalm: false, rotY: 0.4, colorIdx: 1, speciesId: 'veranera', yOffset: 0.56 },
  { u: 4.15, w: -3.85, scale: 0.82, isPalm: false, rotY: 2.1, colorIdx: 3, speciesId: 'veranera', yOffset: 0.56 },

  // Understory real shrubs inside the 8 raised planter beds (`materas`)
  { u: -14.8, w: -19.5, scale: 0.90, isPalm: false, rotY: 0.6, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -7.8, w: -19.0, scale: 0.86, isPalm: false, rotY: 2.1, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.4, w: -12.6, scale: 0.88, isPalm: false, rotY: 3.8, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -10.8, w: -13.4, scale: 0.84, isPalm: false, rotY: 1.4, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 7.8, w: -19.0, scale: 0.86, isPalm: false, rotY: 4.5, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.4, w: -19.4, scale: 0.92, isPalm: false, rotY: 0.2, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 11.2, w: -12.6, scale: 0.86, isPalm: false, rotY: 2.7, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.8, w: -13.2, scale: 0.88, isPalm: false, rotY: 1.0, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.6, w: 19.2, scale: 0.90, isPalm: false, rotY: 3.1, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -8.0, w: 18.8, scale: 0.86, isPalm: false, rotY: 5.0, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.2, w: 12.2, scale: 0.88, isPalm: false, rotY: 1.8, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -10.8, w: 13.0, scale: 0.84, isPalm: false, rotY: 0.5, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 8.2, w: 19.0, scale: 0.88, isPalm: false, rotY: 2.5, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.4, w: 19.2, scale: 0.90, isPalm: false, rotY: 4.2, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 11.0, w: 12.6, scale: 0.86, isPalm: false, rotY: 1.3, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.6, w: 12.8, scale: 0.86, isPalm: false, rotY: 3.4, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
];

/** Derives the center point `(cx, cz)` of gazebo anchor `1305538499` from its polygon vertices. */
export function resolveParquePrincipalCenterFromPts(
  pts: ReadonlyArray<readonly [number, number]>
): { cx: number; cz: number } {
  if (pts.length === 0) return { cx: 154.65, cz: 113.4 };
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    sx += pts[i][0];
    sz += pts[i][1];
  }
  return { cx: sx / pts.length, cz: sz / pts.length };
}

/**
 * Resolves the exact base and turf-top elevations for a raised concrete planter (`matera`)
 * matching `emitRaisedPlanter` in `parquePrincipalCaldas.ts`.
 */
export function resolveParquePlanterElevation(
  sampleGroundY: (u: number, w: number) => number,
  planter: Pick<ParkRectPlanterSpec, 'u0' | 'u1' | 'w0' | 'w1' | 'wallHeightM'>
): { yMin: number; yMax: number; bedY: number } {
  const y00 = sampleGroundY(planter.u0, planter.w0);
  const y10 = sampleGroundY(planter.u1, planter.w0);
  const y01 = sampleGroundY(planter.u0, planter.w1);
  const y11 = sampleGroundY(planter.u1, planter.w1);
  const yMin = Math.min(y00, y10, y01, y11);
  const yMax = Math.max(y00, y10, y01, y11);
  return { yMin, yMax, bedY: yMax + planter.wallHeightM - 0.04 };
}

/**
 * Resolves the exact base, green-bed top, and slope envelope for a circular concrete tree ring
 * (`alcorque`) or flush shrub ring so the uphill curb never buries and the downhill skirt never floats.
 */
export function resolveParqueTreeRingElevation(
  sampleGroundY: (u: number, w: number) => number,
  cu: number,
  cw: number,
  radius: number,
  heightM: number = PLAZA_ASSET_SPECS.treeRing.heightM,
  minUphillShowM = 0.14
): { baseY: number; topY: number; minGroundY: number; maxGroundY: number } {
  const cY = sampleGroundY(cu, cw);
  let minGroundY = cY;
  let maxGroundY = cY;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const sy = sampleGroundY(cu + Math.cos(a) * radius, cw + Math.sin(a) * radius);
    if (sy < minGroundY) minGroundY = sy;
    if (sy > maxGroundY) maxGroundY = sy;
  }
  const topY = Math.max(cY + heightM, maxGroundY + PARQUE_PLAZA_PAVER_OFFSET_M + minUphillShowM);
  return { baseY: topY - heightM, topY, minGroundY, maxGroundY };
}

/**
 * Resolves the world-Y seating elevation for any tree or shrub in `PARQUE_PRINCIPAL_TREES`
 * directly against its actual supporting surface (pool island, raised planter turf bed,
 * concrete `alcorque`, flush circular shrub ring, or raw plaza pavement), eliminating both
 * floating trunks on pavement and deeply buried trees on sloped planters.
 */
export function resolveParqueTreeBaseY(
  pt: ParkTreeSpec,
  sampleGroundY: (u: number, w: number) => number,
  gazeboBaseY: number
): number {
  const inIsland = PARQUE_POOL_ISLANDS.find(
    (isl) => Math.hypot(pt.u - isl.u, pt.w - isl.w) <= isl.r + 0.1
  );
  if (inIsland) {
    return gazeboBaseY + PARQUE_POOL_ISLAND_BED_REL_Y - PARQUE_TREE_EMBED_M;
  }

  const inPlanter = PARQUE_RAISED_PLANTERS.find(
    (p) => pt.u >= p.u0 && pt.u <= p.u1 && pt.w >= p.w0 && pt.w <= p.w1
  );
  if (inPlanter) {
    return resolveParquePlanterElevation(sampleGroundY, inPlanter).bedY - PARQUE_TREE_EMBED_M;
  }

  const inTreeRing = PARQUE_TREE_RINGS.find(
    (r) => Math.hypot(pt.u - r.u, pt.w - r.w) <= r.radius + 0.1
  );
  if (inTreeRing) {
    return (
      resolveParqueTreeRingElevation(sampleGroundY, inTreeRing.u, inTreeRing.w, inTreeRing.radius).topY -
      PARQUE_TREE_EMBED_M
    );
  }

  const inShrubRing = PARQUE_SHRUB_RINGS.find(
    (r) => Math.hypot(pt.u - r.u, pt.w - r.w) <= r.radius + 0.1
  );
  if (inShrubRing) {
    return (
      resolveParqueTreeRingElevation(
        sampleGroundY,
        inShrubRing.u,
        inShrubRing.w,
        inShrubRing.radius,
        inShrubRing.heightM,
        0.06
      ).topY - 0.06
    );
  }

  // Direct pavement fallback: seat slightly below local terrain/paver surface (never float).
  return sampleGroundY(pt.u, pt.w) - 0.04;
}

/** Solves both South (`+w`) and North (`-w`) slope-adapted approach stair flights against terrain. */
export function solveParquePrincipalOuterStairs(
  sampleGroundY: (u: number, w: number) => number,
  gazeboBaseY: number
): { south: SolvedSlopeStairFlight; north: SolvedSlopeStairFlight } {
  const buildFor = (sgn: 1 | -1): SolvedSlopeStairFlight =>
    resolveSlopeAdaptedStairFlight(sampleGroundY, {
      sgn,
      halfWidthU: PARQUE_BRIDGE_HALF_WIDTH_U,
      cheekWidthM: PARQUE_BRIDGE_CHEEK_W,
      wStart: sgn * PARQUE_BRIDGE_OUTER_W,
      yTopRel: PARQUE_BRIDGE_TOP_Y,
      treadDepthM: PARQUE_OUTER_STAIRS_TREAD_M,
      maxRiserM: PARQUE_OUTER_STAIRS_MAX_RISER_M,
      minRiserM: PARQUE_OUTER_STAIRS_MIN_RISER_M,
      cheekRailAboveStepM: PLAZA_ASSET_SPECS.approachStairs.cheekRailAboveStepM,
      minSteps: 2,
      maxSteps: 18,
      buryDepthM: PLAZA_ASSET_SPECS.approachStairs.grounding.buryDepthM,
      surfaceOffsetM: PLAZA_ASSET_SPECS.approachStairs.surfaceOffsetM,
      highSideClearanceM: PLAZA_ASSET_SPECS.approachStairs.highSideClearanceM,
      apronCrossSlopeThresholdM: PLAZA_ASSET_SPECS.approachStairs.apronCrossSlopeThresholdM,
      baseY: gazeboBaseY,
    });
  return { south: buildFor(1), north: buildFor(-1) };
}

/** World-space walkable frame registered by `AburraStreamingWorld` for exact gazebo/bridge/stair heights. */
export interface ParquePrincipalLayoutFrame {
  cx: number;
  cz: number;
  baseY: number;
  southStair: SolvedSlopeStairFlight;
  northStair: SolvedSlopeStairFlight;
}

/**
 * Exact walkable surface Y for the central gazebo deck, 3 equal inner steps, N/S access bridges,
 * and both slope-adapted outer approach stair flights.
 * Returns `null` when `(x, z)` lies outside the walkable gazebo/bridge/stair corridor.
 */
export function sampleParquePrincipalWalkableSurfaceY(
  frame: ParquePrincipalLayoutFrame,
  x: number,
  z: number
): number | null {
  const u = x - frame.cx;
  const w = z - frame.cz;
  const absU = Math.abs(u);
  const absW = Math.abs(w);

  // 1) Octagonal central gazebo deck (inside the red balustrade columns, radius ~3.55 m / podium 4.18 m)
  if (absW <= PARQUE_INNER_STAIRS_W_START && Math.hypot(u, w) <= PARQUE_CENTRAL_POOL_INNER_R) {
    return frame.baseY + PARQUE_CENTRAL_DECK_TOP_Y;
  }

  // 2) North/South bridge + inner stairs + outer approach stairs corridor
  if (absU > PARQUE_BRIDGE_HALF_WIDTH_U + 0.08) return null;

  const innerEndW = PARQUE_INNER_STAIRS_W_START + PARQUE_INNER_STAIRS_COUNT * PARQUE_INNER_STAIRS_TREAD_M;
  if (absW >= PARQUE_INNER_STAIRS_W_START && absW <= innerEndW) {
    const t = Math.max(
      0,
      Math.min(1, (absW - PARQUE_INNER_STAIRS_W_START) / (innerEndW - PARQUE_INNER_STAIRS_W_START))
    );
    return frame.baseY + PARQUE_CENTRAL_DECK_TOP_Y + (PARQUE_BRIDGE_TOP_Y - PARQUE_CENTRAL_DECK_TOP_Y) * t;
  }

  if (absW > innerEndW && absW <= PARQUE_BRIDGE_OUTER_W) {
    return frame.baseY + PARQUE_BRIDGE_TOP_Y;
  }

  const stair = w >= 0 ? frame.southStair : frame.northStair;
  const wLo = Math.min(stair.wStart, stair.wFoot);
  const wHi = Math.max(stair.wStart, stair.wFoot);
  if (w >= wLo - 0.04 && w <= wHi + 0.04) {
    const runLen = Math.max(0.1, Math.abs(stair.wFoot - stair.wStart));
    const t = Math.max(0, Math.min(1, Math.abs(w - stair.wStart) / runLen));
    return frame.baseY + stair.yTopRel + (stair.yFootRel - stair.yTopRel) * t;
  }

  if (stair.hasApron && stair.apronEndSamplesRel.length >= 2) {
    const aLo = Math.min(stair.wFoot, stair.wApron);
    const aHi = Math.max(stair.wFoot, stair.wApron);
    if (w >= aLo - 0.04 && w <= aHi + 0.04) {
      const aLen = Math.max(0.05, Math.abs(stair.wApron - stair.wFoot));
      const tw = Math.max(0, Math.min(1, Math.abs(w - stair.wFoot) / aLen));
      const tu = Math.max(0, Math.min(1, (u + stair.halfWidthU) / (2 * stair.halfWidthU)));
      const segs = stair.apronEndSamplesRel.length - 1;
      const fIdx = tu * segs;
      const i0 = Math.min(segs - 1, Math.floor(fIdx));
      const frac = fIdx - i0;
      const yFront =
        stair.apronEndSamplesRel[i0] +
        (stair.apronEndSamplesRel[i0 + 1] - stair.apronEndSamplesRel[i0]) * frac;
      return frame.baseY + stair.apronBackRel + (yFront - stair.apronBackRel) * tw;
    }
  }

  return null;
}

function makeSegmentWallCollider(
  id: string,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfThick: number,
  height: number
): StaticCollider {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  const nx = (-dz / len) * halfThick;
  const nz = (dx / len) * halfThick;
  const cx = 0.5 * (ax + bx);
  const cz = 0.5 * (az + bz);
  return {
    kind: 'poly',
    id,
    x: cx,
    z: cz,
    radius: 0.5 * len + halfThick + 0.2,
    pts: [
      [ax + nx, az + nz],
      [bx + nx, bz + nz],
      [bx - nx, bz - nz],
      [ax - nx, az - nz],
    ],
    height,
  };
}

function makeRectCollider(
  id: string,
  centerX: number,
  centerZ: number,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  height: number
): StaticCollider {
  return {
    kind: 'box',
    id,
    x: centerX + 0.5 * (u0 + u1),
    z: centerZ + 0.5 * (w0 + w1),
    halfW: 0.5 * Math.abs(u1 - u0),
    halfD: 0.5 * Math.abs(w1 - w0),
    height,
  };
}

/**
 * Generates exact asset-driven static collision hulls for ALL of Parque Principal de Caldas:
 * - Reflecting pool basin & wrought-iron fence ring (14 solid arcs, N/S bridge mouths OPEN)
 * - 3 pool planter islands
 * - Bridge & slope-adapted stair flanking cheek walls (guides walking straight up/down the stairs)
 * - Central gazebo 8 columns + 6 red geometric balustrade bays (N/S stair openings OPEN)
 * - 8 raised concrete planter beds (`materas`)
 * - 4 concrete tree rings (`alcorques`)
 * - 20 concrete park benches
 * - 2 east-corner raised terraces
 * - 2 west octagonal coffee kiosks & 2 corner bronze monuments
 * - 12 cast-iron park lanterns (`faroles`)
 * - ALL blocking trees & palms from `PARQUE_PRINCIPAL_TREES`, sized from `TREE_SPECIES_LIST.collision`
 */
export function buildParquePrincipalExtraColliders(
  centerX: number,
  centerZ: number,
  idPrefix: string,
  stairBounds?: { southFootW: number; northFootW: number }
): StaticCollider[] {
  const out: StaticCollider[] = [];
  const fenceH = PLAZA_ASSET_SPECS.wroughtIronFence.collision.heightM ?? 1.54;

  // 1) Reflecting pool outer retaining wall & black wrought-iron fence ring (N/S bridge openings open)
  for (let i = 0; i < PARQUE_POOL_SEGS; i++) {
    const a0 = (i / PARQUE_POOL_SEGS) * Math.PI * 2 + Math.PI / PARQUE_POOL_SEGS;
    const a1 = ((i + 1) / PARQUE_POOL_SEGS) * Math.PI * 2 + Math.PI / PARQUE_POOL_SEGS;
    const am = (a0 + a1) * 0.5;
    if (isParquePoolBridgeOpening(Math.sin(am))) continue;
    const wallR = PARQUE_CENTRAL_POOL_OUTER_R - 0.14;
    out.push(
      makeSegmentWallCollider(
        `${idPrefix}-parque-pool-fence-${i}`,
        centerX + Math.cos(a0) * wallR,
        centerZ + Math.sin(a0) * wallR,
        centerX + Math.cos(a1) * wallR,
        centerZ + Math.sin(a1) * wallR,
        0.22,
        fenceH
      )
    );
  }

  // 2) 3 cobalt-blue pool islands
  for (const isl of PARQUE_POOL_ISLANDS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-pool-island-${isl.id}`,
      x: centerX + isl.u,
      z: centerZ + isl.w,
      radius: isl.r + 0.05,
      height: PARQUE_CENTRAL_POOL_CURB_TOP_Y + 0.56,
    });
  }

  // 3) N/S bridge & slope-adapted stair cheek walls (blocks walking off the bridge into water)
  const southFootW = stairBounds?.southFootW ?? PARQUE_BRIDGE_OUTER_W + 6 * PARQUE_OUTER_STAIRS_TREAD_M;
  const northFootW = stairBounds?.northFootW ?? -(PARQUE_BRIDGE_OUTER_W + 6 * PARQUE_OUTER_STAIRS_TREAD_M);
  for (const [label, innerW, footW] of [
    ['south', PARQUE_BRIDGE_INNER_W, southFootW],
    ['north', -PARQUE_BRIDGE_INNER_W, northFootW],
  ] as const) {
    const w0 = Math.min(innerW, footW);
    const w1 = Math.max(innerW, footW);
    for (const side of [-1, 1] as const) {
      const uInner = side * PARQUE_BRIDGE_HALF_WIDTH_U;
      const uOuter = side * (PARQUE_BRIDGE_HALF_WIDTH_U + PARQUE_BRIDGE_CHEEK_W);
      out.push(
        makeRectCollider(
          `${idPrefix}-parque-bridge-wall-${label}-${side > 0 ? 'e' : 'w'}`,
          centerX,
          centerZ,
          Math.min(uInner, uOuter),
          Math.max(uInner, uOuter),
          w0,
          w1,
          1.25
        )
      );
    }
  }

  // 4) Central gazebo 8 columns & 6 red geometric balustrade walls (N/S stair bays open)
  const colPtsU: number[] = [];
  const colPtsW: number[] = [];
  for (let i = 0; i < PARQUE_GAZEBO_SEGS; i++) {
    const a = (i / PARQUE_GAZEBO_SEGS) * Math.PI * 2 + Math.PI / PARQUE_GAZEBO_SEGS;
    const cu = Math.cos(a) * PARQUE_GAZEBO_COL_R;
    const cw = Math.sin(a) * PARQUE_GAZEBO_COL_R;
    colPtsU.push(cu);
    colPtsW.push(cw);
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-gazebo-col-${i}`,
      x: centerX + cu,
      z: centerZ + cw,
      radius: 0.22,
      height: 4.2,
    });
  }
  for (let i = 0; i < PARQUE_GAZEBO_SEGS; i++) {
    if (isParqueGazeboStairBay(i)) continue;
    const j = (i + 1) % PARQUE_GAZEBO_SEGS;
    out.push(
      makeSegmentWallCollider(
        `${idPrefix}-parque-gazebo-rail-${i}`,
        centerX + colPtsU[i],
        centerZ + colPtsW[i],
        centerX + colPtsU[j],
        centerZ + colPtsW[j],
        0.14,
        1.12 + 0.96
      )
    );
  }

  // 5) 8 raised concrete planter beds (`materas`)
  for (const p of PARQUE_RAISED_PLANTERS) {
    out.push(
      makeRectCollider(
        `${idPrefix}-parque-planter-${p.id}`,
        centerX,
        centerZ,
        p.u0 - 0.04,
        p.u1 + 0.04,
        p.w0 - 0.04,
        p.w1 + 0.04,
        PLAZA_ASSET_SPECS.raisedPlanter.collision.heightM ?? p.wallHeightM + 0.04
      )
    );
  }

  // 6) 4 concrete tree rings (`alcorques`)
  for (const tr of PARQUE_TREE_RINGS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-alcorque-${tr.id}`,
      x: centerX + tr.u,
      z: centerZ + tr.w,
      radius: tr.radius + 0.02,
      height: PLAZA_ASSET_SPECS.treeRing.heightM,
    });
  }

  // 7) 20 concrete park benches (rotated poly hulls for diagonally angled inner fountain benches)
  const benchSpec = PLAZA_ASSET_SPECS.concreteBench;
  for (const b of PARQUE_BENCHES) {
    if (b.yawRad !== undefined) {
      const cos = Math.cos(b.yawRad);
      const sin = Math.sin(b.yawRad);
      const ax = centerX + b.u - cos * benchSpec.halfLenM;
      const az = centerZ + b.w - sin * benchSpec.halfLenM;
      const bx = centerX + b.u + cos * benchSpec.halfLenM;
      const bz = centerZ + b.w + sin * benchSpec.halfLenM;
      out.push(makeSegmentWallCollider(`${idPrefix}-parque-bench-${b.id}`, ax, az, bx, bz, benchSpec.halfDepM, benchSpec.totalHeightM));
    } else {
      out.push({
        kind: 'box',
        id: `${idPrefix}-parque-bench-${b.id}`,
        x: centerX + b.u,
        z: centerZ + b.w,
        halfW: b.alongU ? benchSpec.halfLenM : benchSpec.halfDepM,
        halfD: b.alongU ? benchSpec.halfDepM : benchSpec.halfLenM,
        height: benchSpec.totalHeightM,
      });
    }
  }

  // 8) 2 raised east-corner terraces (deck slab at exact t.heightM + separate thin fence rails)
  const terraceFenceH = PLAZA_ASSET_SPECS.terraceDeck.fenceHeightM;
  const terraceFenceHalfThick = 0.09;
  for (const t of PARQUE_EAST_TERRACES) {
    out.push(
      makeRectCollider(
        `${idPrefix}-parque-terrace-${t.id}`,
        centerX,
        centerZ,
        t.u0,
        t.u1,
        t.w0,
        t.w1,
        t.heightM
      )
    );
    out.push(
      makeRectCollider(
        `${idPrefix}-parque-eastfence-${t.id}-e`,
        centerX,
        centerZ,
        t.u1 - 0.15 - terraceFenceHalfThick,
        t.u1 - 0.15 + terraceFenceHalfThick,
        t.w0 + 0.15,
        t.w1 - 0.15,
        t.heightM + terraceFenceH
      )
    );
    out.push(
      makeRectCollider(
        `${idPrefix}-parque-eastfence-${t.id}-end`,
        centerX,
        centerZ,
        t.u0 + 0.15,
        t.u1 - 0.15,
        t.fenceW - terraceFenceHalfThick,
        t.fenceW + terraceFenceHalfThick,
        t.heightM + terraceFenceH
      )
    );
  }

  // 9) 2 west octagonal coffee kiosks & 2 corner bronze monuments
  for (const k of PARQUE_SIDE_KIOSKS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-kiosk-${k.id}`,
      x: centerX + k.u,
      z: centerZ + k.w,
      radius: k.radius + PLAZA_ASSET_SPECS.sideKiosk.collisionPadM,
      height: PLAZA_ASSET_SPECS.sideKiosk.heightM,
    });
  }
  for (const m of PARQUE_MONUMENTS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-monument-${m.id}`,
      x: centerX + m.u,
      z: centerZ + m.w,
      radius: m.radius,
      height: m.height,
    });
  }

  // 10) 12 cast-iron ornamental park lanterns (`faroles`)
  const lampSpec = PLAZA_ASSET_SPECS.ornamentalLamp;
  for (let i = 0; i < PARQUE_PRINCIPAL_LAMPS.length; i++) {
    const lp = PARQUE_PRINCIPAL_LAMPS[i];
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-lamp-${i}`,
      x: centerX + lp.u,
      z: centerZ + lp.w,
      radius: lampSpec.collisionRadiusM,
      height: lampSpec.heightM,
    });
  }

  // 11) ALL blocking trees & palms inside the plaza, derived straight from `TREE_SPECIES_LIST.collision`
  for (let i = 0; i < PARQUE_PRINCIPAL_TREES.length; i++) {
    const pt = PARQUE_PRINCIPAL_TREES[i];
    const colSpec = getTreeColliderSpec(pt.speciesId, pt.scale, pt.isPalm);
    if (!colSpec) continue;
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-tree-${i}`,
      x: centerX + pt.u,
      z: centerZ + pt.w,
      radius: colSpec.radius,
      height: colSpec.height,
    });
  }

  return out;
}
