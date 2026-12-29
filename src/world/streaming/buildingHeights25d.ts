import { worldXZToLatLng } from './labDiagnosticCapture';
import type { TileBuilding, TileData } from './types';

export const BUILDING_HEIGHTS_25D_URL = '/maps/aburra/building_heights_25d.bin.gz';
export const BUILDING_HEIGHTS_25D_MAGIC = 'BH25';
export const BUILDING_HEIGHTS_25D_VERSION = 1;
export const BUILDING_HEIGHTS_25D_YEAR = 2023;
export const BUILDING_HEIGHTS_25D_SOURCE_LABEL = 'Google Open Buildings 2.5D (2023)';

/** Matches the app's baked OSM floor-to-height ratio (e.g., 2p = 6.4m, 4p = 12.8m, 5p = 16.0m). */
export const METERS_PER_FLOOR_25D = 3.2;
export const MIN_BUILDING_HEIGHT_25D_M = 2.6;
export const MAX_BUILDING_HEIGHT_25D_M = 220.0;
export const MIN_PRESENCE_25D = 0.35;
export const MIN_VALID_HEIGHT_SAMPLE_M = 1.5;

export interface UtmCoords {
  E: number;
  N: number;
}

export interface BuildingHeight25dSampleGrid {
  /** Easting (m) of the west edge of the sampled raster window. */
  minE: number;
  /** Northing (m) of the north edge of the sampled raster window. */
  maxN: number;
  /** Pixel width in Easting meters (> 0). */
  stepE: number;
  /** Pixel height in Northing meters (> 0). */
  stepN: number;
  width: number;
  height: number;
  /** Band 1: building_height (m), row-major north->south. */
  heights: Float32Array | ArrayLike<number>;
  /** Band 2: building_presence (0..1), row-major north->south. */
  presence: Float32Array | ArrayLike<number>;
}

export interface BuildingHeights25dTileEntry {
  ix: number;
  iz: number;
  count: number;
  checksumOsmId: number;
  /** Height in integer decimeters aligned with tile.buildings[]; 0 means no 2.5D reading (keep OSM). */
  heightsDm: Uint16Array;
}

export interface BuildingHeights25dDataset {
  version: number;
  year: number;
  totalBuildings: number;
  matchedBuildings: number;
  tiles: Map<string, BuildingHeights25dTileEntry>;
}

export interface BuildingHeight25dLookup {
  heightDm: number;
  heightM: number;
  floors: number;
  osmHeightDm: number;
  osmHeightM: number;
  osmFloors: number;
  year: number;
}

/**
 * Exact WGS84 (lat, lng) -> UTM Zone 18N (EPSG:32618) Transverse Mercator projection.
 * Used to sample Google Open Buildings 2.5D Temporal Dataset GeoTIFFs for Valle de Aburrá.
 */
export function latLngToUtm18N(lat: number, lng: number): UtmCoords {
  const a = 6378137.0;
  const f = 1.0 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const latR = (lat * Math.PI) / 180;
  const lngR = (lng * Math.PI) / 180;
  const lng0 = (-75.0 * Math.PI) / 180;

  const sinLat = Math.sin(latR);
  const cosLat = Math.cos(latR);
  const tanLat = Math.tan(latR);

  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = ep2 * cosLat * cosLat;
  const A = cosLat * (lngR - lng0);

  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const M =
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * latR -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * latR) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * latR) -
      ((35 * e6) / 3072) * Math.sin(6 * latR));

  const A2 = A * A;
  const A3 = A2 * A;
  const A4 = A3 * A;
  const A5 = A4 * A;
  const A6 = A5 * A;

  const E =
    500000.0 +
    k0 *
      N *
      (A +
        ((1 - T + C) * A3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A5) / 120);

  const North =
    k0 *
    (M +
      N *
        tanLat *
        (A2 / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A6) / 720));

  return { E, N: North };
}

/** Deterministic uint32 checksum of a tile's OSM building osmId sequence (ignores google_ob fills). */
export function computeBuildingsOsmChecksum(
  buildings: ReadonlyArray<Pick<TileBuilding, 'osmId' | 'source'>>
): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (b.source === 'google_ob') continue;
    const id = b.osmId | 0;
    h ^= id & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (id >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (id >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (id >>> 24) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function countOsmBuildings(buildings: ReadonlyArray<Pick<TileBuilding, 'source'>>): number {
  let count = 0;
  for (let i = 0; i < buildings.length; i++) {
    if (buildings[i].source !== 'google_ob') count++;
  }
  return count;
}

function pointInPolygon2D(px: number, py: number, poly: ReadonlyArray<number>): boolean {
  const n = poly.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2];
    const yi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const yj = poly[j * 2 + 1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function percentileSorted(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Estimates a single building's roof height in integer decimeters from a sampled 2.5D raster grid.
 * Prefers pixels strictly inside the building polygon (robust p75 to reduce edge-halo shrinkage
 * without letting a single adjacent-tower pixel dominate), with a small centroid fallback for
 * tiny houses. Returns 0 when the dataset has no confident reading so callers keep OSM height.
 */
export function estimateBuildingHeightFromGrid(
  polyDm: ReadonlyArray<number>,
  tileCenterX: number,
  tileCenterZ: number,
  origin: { lat: number; lng: number },
  grid: BuildingHeight25dSampleGrid,
  options?: {
    minPresence?: number;
    minSampleHeightM?: number;
  }
): number {
  const vertCount = polyDm.length >> 1;
  if (vertCount < 3 || grid.width <= 0 || grid.height <= 0 || grid.stepE <= 0 || grid.stepN <= 0) {
    return 0;
  }

  const minPresence = options?.minPresence ?? MIN_PRESENCE_25D;
  const minSampleHeightM = options?.minSampleHeightM ?? MIN_VALID_HEIGHT_SAMPLE_M;

  const utmPoly: number[] = new Array(vertCount * 2);
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  let sumE = 0;
  let sumN = 0;

  for (let i = 0; i < vertCount; i++) {
    const wx = tileCenterX + polyDm[i * 2] * 0.1;
    const wz = tileCenterZ + polyDm[i * 2 + 1] * 0.1;
    const ll = worldXZToLatLng(wx, wz, origin);
    const utm = latLngToUtm18N(ll.lat, ll.lng);
    utmPoly[i * 2] = utm.E;
    utmPoly[i * 2 + 1] = utm.N;
    if (utm.E < minE) minE = utm.E;
    if (utm.E > maxE) maxE = utm.E;
    if (utm.N < minN) minN = utm.N;
    if (utm.N > maxN) maxN = utm.N;
    sumE += utm.E;
    sumN += utm.N;
  }

  const gx0 = Math.max(0, Math.floor((minE - grid.minE) / grid.stepE));
  const gx1 = Math.min(grid.width - 1, Math.ceil((maxE - grid.minE) / grid.stepE));
  const gy0 = Math.max(0, Math.floor((grid.maxN - maxN) / grid.stepN));
  const gy1 = Math.min(grid.height - 1, Math.ceil((grid.maxN - minN) / grid.stepN));

  const samples: number[] = [];

  if (gx0 <= gx1 && gy0 <= gy1) {
    for (let gy = gy0; gy <= gy1; gy++) {
      const N = grid.maxN - (gy + 0.5) * grid.stepN;
      const rowOff = gy * grid.width;
      for (let gx = gx0; gx <= gx1; gx++) {
        const E = grid.minE + (gx + 0.5) * grid.stepE;
        if (!pointInPolygon2D(E, N, utmPoly)) continue;
        const idx = rowOff + gx;
        const h = grid.heights[idx];
        const p = grid.presence[idx];
        if (Number.isFinite(h) && Number.isFinite(p) && p >= minPresence && h >= minSampleHeightM) {
          samples.push(h);
        }
      }
    }
  }

  // Tiny footprint fallback: check the closest 3x3 neighborhood around the polygon centroid.
  if (samples.length === 0) {
    const cE = sumE / vertCount;
    const cN = sumN / vertCount;
    const cgx = Math.floor((cE - grid.minE) / grid.stepE);
    const cgy = Math.floor((grid.maxN - cN) / grid.stepN);
    if (cgx >= 0 && cgx < grid.width && cgy >= 0 && cgy < grid.height) {
      const centerIdx = cgy * grid.width + cgx;
      const ch = grid.heights[centerIdx];
      const cp = grid.presence[centerIdx];
      if (Number.isFinite(ch) && Number.isFinite(cp) && cp >= minPresence && ch >= minSampleHeightM) {
        samples.push(ch);
      } else {
        for (let dy = -1; dy <= 1; dy++) {
          const gy = cgy + dy;
          if (gy < 0 || gy >= grid.height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const gx = cgx + dx;
            if (gx < 0 || gx >= grid.width) continue;
            const idx = gy * grid.width + gx;
            const h = grid.heights[idx];
            const p = grid.presence[idx];
            if (Number.isFinite(h) && Number.isFinite(p) && p >= minPresence && h >= minSampleHeightM) {
              samples.push(h);
            }
          }
        }
      }
    }
  }

  if (samples.length === 0) return 0;

  samples.sort((a, b) => a - b);
  const estM = samples.length >= 4 ? percentileSorted(samples, 0.75) : percentileSorted(samples, 0.5);
  const clampedM = Math.max(MIN_BUILDING_HEIGHT_25D_M, Math.min(MAX_BUILDING_HEIGHT_25D_M, estM));
  return Math.round(clampedM * 10);
}

export function heightDmToFloors25d(heightDm: number): number {
  return Math.max(1, Math.round((heightDm * 0.1) / METERS_PER_FLOOR_25D));
}

/**
 * Encodes per-tile 2.5D height overrides into the compact BH25 binary format:
 * Header (24 bytes): magic "BH25", version u8, reserved 3B, tileCount u32, totalEntries u32, matched u32, year u32
 * Directory (16 bytes/tile): ix u16, iz u16, count u16, flags u16, offset u32, checksumOsmId u32
 * Payload: uint16 heightDm array (0 = nodata / keep OSM)
 */
export function encodeBuildingHeights25d(
  entries: ReadonlyArray<BuildingHeights25dTileEntry>,
  year = BUILDING_HEIGHTS_25D_YEAR
): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.ix - b.ix || a.iz - b.iz);
  let totalEntries = 0;
  let matched = 0;
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    totalEntries += e.heightsDm.length;
    for (let j = 0; j < e.heightsDm.length; j++) {
      if (e.heightsDm[j] > 0) matched++;
    }
  }

  const headerBytes = 24;
  const dirBytes = sorted.length * 16;
  const payloadBytes = totalEntries * 2;
  const out = new Uint8Array(headerBytes + dirBytes + payloadBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // Magic "BH25"
  out[0] = 0x42; // 'B'
  out[1] = 0x48; // 'H'
  out[2] = 0x32; // '2'
  out[3] = 0x35; // '5'
  out[4] = BUILDING_HEIGHTS_25D_VERSION;
  view.setUint32(8, sorted.length, true);
  view.setUint32(12, totalEntries, true);
  view.setUint32(16, matched, true);
  view.setUint32(20, year >>> 0, true);

  let dataOff = 0;
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    const dirOff = headerBytes + i * 16;
    view.setUint16(dirOff, e.ix & 0xffff, true);
    view.setUint16(dirOff + 2, e.iz & 0xffff, true);
    view.setUint16(dirOff + 4, e.heightsDm.length & 0xffff, true);
    view.setUint16(dirOff + 6, 0, true);
    view.setUint32(dirOff + 8, dataOff, true);
    view.setUint32(dirOff + 12, e.checksumOsmId >>> 0, true);

    const payloadStart = headerBytes + dirBytes + dataOff * 2;
    for (let j = 0; j < e.heightsDm.length; j++) {
      view.setUint16(payloadStart + j * 2, e.heightsDm[j] & 0xffff, true);
    }
    dataOff += e.heightsDm.length;
  }

  return out;
}

/** Decodes a BH25 binary buffer produced by encodeBuildingHeights25d. */
export function decodeBuildingHeights25d(bytes: Uint8Array): BuildingHeights25dDataset {
  if (bytes.byteLength < 24) {
    throw new Error('Invalid BH25 payload: too short');
  }
  if (bytes[0] !== 0x42 || bytes[1] !== 0x48 || bytes[2] !== 0x32 || bytes[3] !== 0x35) {
    throw new Error('Invalid BH25 payload: bad magic');
  }
  const version = bytes[4];
  if (version !== BUILDING_HEIGHTS_25D_VERSION) {
    throw new Error(`Unsupported BH25 version: ${version}`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tileCount = view.getUint32(8, true);
  const totalEntries = view.getUint32(12, true);
  const matchedBuildings = view.getUint32(16, true);
  const year = view.getUint32(20, true);

  const headerBytes = 24;
  const dirBytes = tileCount * 16;
  const expectedMinBytes = headerBytes + dirBytes + totalEntries * 2;
  if (bytes.byteLength < expectedMinBytes) {
    throw new Error('Invalid BH25 payload: truncated data');
  }

  const tiles = new Map<string, BuildingHeights25dTileEntry>();
  for (let i = 0; i < tileCount; i++) {
    const dirOff = headerBytes + i * 16;
    const ix = view.getUint16(dirOff, true);
    const iz = view.getUint16(dirOff + 2, true);
    const count = view.getUint16(dirOff + 4, true);
    const dataOff = view.getUint32(dirOff + 8, true);
    const checksumOsmId = view.getUint32(dirOff + 12, true);
    if (dataOff + count > totalEntries) {
      throw new Error(`Invalid BH25 payload: tile ${ix}_${iz} out of bounds`);
    }
    const heightsDm = new Uint16Array(count);
    const payloadStart = headerBytes + dirBytes + dataOff * 2;
    for (let j = 0; j < count; j++) {
      heightsDm[j] = view.getUint16(payloadStart + j * 2, true);
    }
    tiles.set(`${ix}_${iz}`, { ix, iz, count, checksumOsmId, heightsDm });
  }

  return {
    version,
    year,
    totalBuildings: totalEntries,
    matchedBuildings,
    tiles,
  };
}

/**
 * Checks whether a tile's BH25 entry safely matches the live TileData building array.
 */
export function isTileEntryCompatible(
  tile: Pick<TileData, 'buildings'>,
  entry: BuildingHeights25dTileEntry | undefined
): entry is BuildingHeights25dTileEntry {
  if (!entry) return false;
  if (entry.count !== countOsmBuildings(tile.buildings)) return false;
  return computeBuildingsOsmChecksum(tile.buildings) === entry.checksumOsmId;
}

/**
 * Returns a shallow-cloned TileData with building heightDm and floors overridden by Google 2.5D
 * wherever a valid reading exists (> 0). Never mutates the input TileData or TileBuilding objects.
 */
export function applyBuildingHeights25dToTile(
  tile: TileData,
  dataset: BuildingHeights25dDataset | null | undefined,
  tileKey?: string
): { tile: TileData; appliedCount: number } {
  if (!dataset || tile.buildings.length === 0) {
    return { tile, appliedCount: 0 };
  }
  const key = tileKey ?? `${tile.ix}_${tile.iz}`;
  const entry = dataset.tiles.get(key);
  if (!isTileEntryCompatible(tile, entry)) {
    return { tile, appliedCount: 0 };
  }

  let appliedCount = 0;
  let osmIdx = 0;
  const nextBuildings: TileBuilding[] = new Array(tile.buildings.length);
  for (let i = 0; i < tile.buildings.length; i++) {
    const b = tile.buildings[i];
    if (b.source === 'google_ob') {
      nextBuildings[i] = b;
      continue;
    }
    const hDm = entry.heightsDm[osmIdx++];
    if (hDm > 0) {
      appliedCount++;
      const origHeightDm = b.osmHeightDm ?? b.heightDm;
      const origFloors = b.osmFloors ?? b.floors;
      nextBuildings[i] = {
        ...b,
        heightDm: hDm,
        floors: heightDmToFloors25d(hDm),
        osmHeightDm: origHeightDm,
        osmFloors: origFloors,
        heightSource: '2.5d',
      };
    } else {
      nextBuildings[i] = b;
    }
  }

  if (appliedCount === 0) {
    return { tile, appliedCount: 0 };
  }

  return {
    tile: {
      ...tile,
      buildings: nextBuildings,
    },
    appliedCount,
  };
}

/**
 * Restores original OSM building heights preserved in baked tiles (osmHeightDm/osmFloors).
 * Used only when a Lab Mode user toggles baked 2.5D heights OFF to compare against raw OSM.
 */
export function restoreOsmBuildingHeightsForTile(
  tile: TileData
): { tile: TileData; restoredCount: number } {
  if (tile.buildings.length === 0) {
    return { tile, restoredCount: 0 };
  }
  let restoredCount = 0;
  const nextBuildings: TileBuilding[] = new Array(tile.buildings.length);
  for (let i = 0; i < tile.buildings.length; i++) {
    const b = tile.buildings[i];
    if (b.source !== 'google_ob' && b.heightSource === '2.5d' && b.osmHeightDm !== undefined) {
      restoredCount++;
      nextBuildings[i] = {
        ...b,
        heightDm: b.osmHeightDm,
        floors: b.osmFloors ?? b.floors,
        heightSource: 'osm',
      };
    } else {
      nextBuildings[i] = b;
    }
  }
  if (restoredCount === 0) {
    return { tile, restoredCount: 0 };
  }
  return {
    tile: {
      ...tile,
      buildings: nextBuildings,
    },
    restoredCount,
  };
}

/**
 * Builds a per-tile lookup map keyed by `${tileKey}:${buildingIndex}` of Google 2.5D heights
 * compared against original OSM heights, for Lab Mode hover tooltips.
 */
export function lookupBuildingHeight25d(
  dataset: BuildingHeights25dDataset | null | undefined,
  tileKey: string,
  tile: Pick<TileData, 'buildings'>,
  buildingIndex: number
): BuildingHeight25dLookup | null {
  if (!dataset) return null;
  const entry = dataset.tiles.get(tileKey);
  if (!isTileEntryCompatible(tile, entry)) return null;
  if (buildingIndex < 0 || buildingIndex >= tile.buildings.length) return null;
  const b = tile.buildings[buildingIndex];
  if (b.source === 'google_ob') return null;
  let osmIdx = 0;
  for (let i = 0; i < buildingIndex; i++) {
    if (tile.buildings[i].source !== 'google_ob') osmIdx++;
  }
  if (osmIdx >= entry.heightsDm.length) return null;
  const hDm = entry.heightsDm[osmIdx];
  if (hDm <= 0) return null;
  return {
    heightDm: hDm,
    heightM: hDm * 0.1,
    floors: heightDmToFloors25d(hDm),
    osmHeightDm: b.heightDm,
    osmHeightM: b.heightDm * 0.1,
    osmFloors: b.floors,
    year: dataset.year,
  };
}

async function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Browser DecompressionStream is required to decode .bin.gz');
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  return bytes;
}

/** Fetches and decodes the compact Google Open Buildings 2.5D dataset for Lab Mode. */
export async function loadBuildingHeights25d(
  url = BUILDING_HEIGHTS_25D_URL,
  signal?: AbortSignal
): Promise<BuildingHeights25dDataset> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`No se pudo cargar ${url} (HTTP ${res.status})`);
  }
  const raw = new Uint8Array(await res.arrayBuffer());
  const decompressed = await gunzipIfNeeded(raw);
  return decodeBuildingHeights25d(decompressed);
}
