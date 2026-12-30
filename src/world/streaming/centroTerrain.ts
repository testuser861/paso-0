import type { DecodedHeightGrid } from './types';

/** World-space origin of the baked Valle de Aburrá tile grid (mirrors manifest.json gridOriginXZ). */
export const ABURRA_GRID_ORIGIN_X = -9959.868727854962;
export const ABURRA_GRID_ORIGIN_Z = -17968.27499999996;
export const ABURRA_TILE_SIZE_M = 500;
export const ABURRA_BASE_TILE_SIZE_M = 2000;
export const ABURRA_HEIGHT_SPACING_M = 4;
export const ABURRA_BASE_SPACING_M = 20;

/**
 * Smooth bare-earth control surface over El Centro de Medellín (200 m spacing),
 * computed from the real lower-envelope (p12) elevation samples across tiles 21..28 x 24..32
 * and smoothed with 5 binomial low-pass passes to remove DSM building-roof spikes
 * (which previously reached 420–468% slope under Parque Berrío, Coltejer, and San Antonio).
 * Values are game-space meters (altitude - heightBase, where heightBase = 1300 m).
 */
const GRID_X0 = 1200;
const GRID_Z0 = -5400;
const GRID_STEP = 200;
const GRID_NX = 13;
const GRID_NZ = 17;

const BARE_EARTH_GRID: ReadonlyArray<ReadonlyArray<number>> = [
  [205.4, 160.8, 158.9, 151.9, 146.8, 161.3, 161.0, 166.8, 173.3, 180.9, 189.7, 197.2, 218.8],
  [179.6, 168.5, 160.2, 156.2, 155.9, 159.3, 163.7, 169.0, 176.1, 185.2, 196.4, 210.1, 224.4],
  [166.1, 165.4, 161.3, 158.6, 158.6, 161.1, 165.2, 170.8, 178.4, 188.8, 202.4, 219.1, 238.6],
  [167.1, 164.1, 161.6, 160.1, 160.5, 163.0, 167.0, 172.6, 180.5, 191.7, 206.9, 226.3, 249.5],
  [166.4, 164.5, 162.3, 161.5, 162.5, 165.2, 169.1, 174.4, 182.2, 193.5, 209.1, 229.6, 259.0],
  [170.0, 165.5, 163.5, 163.3, 164.8, 167.7, 171.5, 176.4, 183.6, 194.0, 208.7, 227.9, 249.6],
  [169.2, 166.3, 164.8, 165.3, 167.3, 170.3, 174.1, 178.7, 185.0, 194.0, 206.7, 223.2, 243.3],
  [170.1, 166.0, 165.9, 167.2, 169.7, 173.1, 176.9, 181.3, 186.8, 194.2, 204.5, 217.6, 232.0],
  [160.0, 165.1, 166.6, 168.7, 171.7, 175.5, 179.7, 184.1, 188.9, 195.0, 203.1, 213.1, 221.8],
  [164.5, 165.2, 167.1, 169.6, 173.1, 177.3, 181.8, 186.4, 191.1, 196.3, 202.8, 210.6, 219.8],
  [165.1, 166.0, 167.5, 170.0, 173.6, 178.0, 183.0, 188.0, 192.9, 197.9, 203.3, 209.3, 216.0],
  [165.7, 167.2, 168.1, 170.2, 173.6, 178.1, 183.5, 189.4, 195.1, 200.3, 205.3, 209.5, 210.9],
  [171.9, 168.2, 168.9, 170.6, 173.6, 178.2, 184.4, 191.7, 198.9, 205.0, 210.0, 213.8, 212.8],
  [163.0, 169.1, 170.2, 171.5, 174.2, 179.2, 186.9, 196.5, 205.8, 213.1, 218.5, 223.0, 228.0],
  [172.6, 171.6, 171.9, 172.8, 175.2, 180.8, 191.1, 204.6, 217.0, 225.0, 229.8, 234.7, 240.3],
  [176.4, 175.0, 173.2, 174.3, 175.7, 180.8, 194.4, 216.3, 234.8, 240.3, 241.3, 246.4, 254.3],
  [203.7, 168.3, 173.4, 177.9, 174.5, 173.4, 188.2, 228.5, 279.1, 253.1, 247.9, 254.5, 271.1],
];

// Conservative outer bounding box where centroFlattenWeight(wx, wz) can be > 0.
const MASK_MIN_X = 1400;
const MASK_MAX_X = 3500;
const MASK_MIN_Z = -5140;
const MASK_MAX_Z = -2530;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Returns the C1 smooth blend weight (0..1) for flattening El Centro de Medellín.
 * - Full weight (1.0) covers Parque Berrío, Plaza Botero, Coltejer, Junín, Catedral,
 *   Basílica Metropolitana / Parque Bolívar, and San Antonio.
 * - Gently feathers to 0.0 on all sides so there is never an abrupt step at the boundary.
 * - Strictly 0.0 over Cerro El Volador, Cerro Nutibara, Cerro La Asomadera, and eastern hills.
 */
export function centroFlattenWeight(worldX: number, worldZ: number): number {
  if (worldX <= MASK_MIN_X || worldX >= MASK_MAX_X || worldZ <= MASK_MIN_Z || worldZ >= MASK_MAX_Z) {
    return 0;
  }

  // Follow the Río Medellín corridor northward so the west edge never flattens El Volador or the river bed.
  const riverOffset = Math.max(0, (-4200 - worldZ) * 0.42);
  const xMinCore = 1760 + riverOffset;
  const xMinOuter = 1420 + riverOffset;

  // Taper the south-east edge northward so Cerro La Asomadera / El Salvador remain untouched.
  const asomaderaCut = Math.max(0, (worldX - 2350) * 0.35);
  const zMaxCore = -2980 - asomaderaCut;
  const zMaxOuter = -2550 - asomaderaCut * 0.65;

  const wWest = smoothstep(xMinOuter, xMinCore, worldX);
  const wEast = 1 - smoothstep(3080, 3480, worldX);
  const wNorth = smoothstep(-5120, -4620, worldZ);
  const wSouth = 1 - smoothstep(zMaxCore, zMaxOuter, worldZ);

  return wWest * wEast * wNorth * wSouth;
}

/** Bilinearly samples the smoothed bare-earth El Centro reference surface (game-space meters). */
export function sampleCentroBareEarthY(worldX: number, worldZ: number): number {
  const fx = Math.max(0, Math.min(GRID_NX - 1.0001, (worldX - GRID_X0) / GRID_STEP));
  const fz = Math.max(0, Math.min(GRID_NZ - 1.0001, (worldZ - GRID_Z0) / GRID_STEP));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const row0 = BARE_EARTH_GRID[iz];
  const row1 = BARE_EARTH_GRID[iz + 1];
  const a = row0[ix];
  const b = row0[ix + 1];
  const c = row1[ix];
  const d = row1[ix + 1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

/** Parses tile key `"ix_iz"` into integer grid indices. Returns null if malformed. */
export function parseGridKeyXZ(key: string): { ix: number; iz: number } | null {
  const sep = key.indexOf('_');
  if (sep <= 0 || sep >= key.length - 1) return null;
  const ix = Number(key.slice(0, sep));
  const iz = Number(key.slice(sep + 1));
  if (!Number.isInteger(ix) || !Number.isInteger(iz)) return null;
  return { ix, iz };
}

/**
 * Applies the seamless world-space El Centro bare-earth smoothing directly to a decoded
 * height grid (fine 500 m `h_` tiles or coarse 2000 m `base/b_` supertiles).
 * Early-outs immediately with zero allocations when the grid lies outside the Centro mask.
 */
export function applyCentroTerrainSmoothingToGrid(
  grid: DecodedHeightGrid,
  worldMinX: number,
  worldMinZ: number,
  spacingM: number
): DecodedHeightGrid {
  const side = grid.samplesPerSide;
  const spanM = (side - 1) * spacingM;
  if (
    worldMinX + spanM <= MASK_MIN_X ||
    worldMinX >= MASK_MAX_X ||
    worldMinZ + spanM <= MASK_MIN_Z ||
    worldMinZ >= MASK_MAX_Z
  ) {
    return grid;
  }

  const heightsY = grid.heightsY;
  const heightsDm = grid.heightsDm;
  let touched = false;
  let minGameY = Infinity;
  let maxGameY = -Infinity;

  for (let iz = 0; iz < side; iz++) {
    const wz = worldMinZ + iz * spacingM;
    const rowOff = iz * side;
    for (let ix = 0; ix < side; ix++) {
      const idx = rowOff + ix;
      let y = heightsY[idx];
      const wx = worldMinX + ix * spacingM;
      const w = centroFlattenWeight(wx, wz);
      if (w > 0) {
        const targetY = sampleCentroBareEarthY(wx, wz);
        y = y + (targetY - y) * w;
        heightsY[idx] = y;
        heightsDm[idx] = Math.round(y * 10);
        touched = true;
      }
      if (y < minGameY) minGameY = y;
      if (y > maxGameY) maxGameY = y;
    }
  }

  if (touched) {
    grid.minGameY = minGameY;
    grid.maxGameY = maxGameY;
  }
  return grid;
}
