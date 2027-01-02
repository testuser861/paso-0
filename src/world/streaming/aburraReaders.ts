import { decompressIfGzip } from './gzip';
import { normalizePackLayout } from './mapPacks';
import type {
  AburraManifest,
  BaseTerrainIndex,
  DecodedGraphBin,
  DecodedHeightGrid,
  LodSupertileData,
  NetIndex,
  TileData,
} from './types';

const GRAPH_MAGIC_0 = 0x41; // 'A'
const GRAPH_MAGIC_1 = 0x42; // 'B'
const GRAPH_MAGIC_2 = 0x47; // 'G'
const GRAPH_MAGIC_3 = 0x52; // 'R'
const GRAPH_VERSION = 1;
const GRAPH_HEADER_BYTES = 24;

const utf8Decoder = new TextDecoder('utf-8');

function asJsonObject(input: string | unknown, label: string): Record<string, unknown> {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} inválido: se esperaba un objeto JSON.`);
  }
  return parsed as Record<string, unknown>;
}

function assertFiniteNumber(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`${label} inválido: se esperaba un número finito.`);
  }
  return val;
}

export function parseAburraManifest(input: string | unknown): AburraManifest {
  const obj = asJsonObject(input, 'manifest.json');
  const origin = asJsonObject(obj.origin, 'manifest.origin');
  const gridOriginXZ = asJsonObject(obj.gridOriginXZ, 'manifest.gridOriginXZ');

  if (!Array.isArray(obj.regions)) {
    throw new Error('manifest.regions inválido: se esperaba un arreglo.');
  }
  if (!Array.isArray(obj.municipalities)) {
    throw new Error('manifest.municipalities inválido: se esperaba un arreglo.');
  }
  if (!Array.isArray(obj.barrios)) {
    throw new Error('manifest.barrios inválido: se esperaba un arreglo.');
  }
  if (!obj.tiles || typeof obj.tiles !== 'object' || Array.isArray(obj.tiles)) {
    throw new Error('manifest.tiles inválido: se esperaba un objeto.');
  }

  return {
    version: assertFiniteNumber(obj.version, 'manifest.version'),
    origin: {
      lat: assertFiniteNumber(origin.lat, 'manifest.origin.lat'),
      lng: assertFiniteNumber(origin.lng, 'manifest.origin.lng'),
    },
    tileSize: assertFiniteNumber(obj.tileSize, 'manifest.tileSize'),
    gridOriginXZ: {
      minX: assertFiniteNumber(gridOriginXZ.minX, 'manifest.gridOriginXZ.minX'),
      minZ: assertFiniteNumber(gridOriginXZ.minZ, 'manifest.gridOriginXZ.minZ'),
    },
    cols: assertFiniteNumber(obj.cols, 'manifest.cols'),
    rows: assertFiniteNumber(obj.rows, 'manifest.rows'),
    heightBase: assertFiniteNumber(obj.heightBase, 'manifest.heightBase'),
    heightSpacing: assertFiniteNumber(obj.heightSpacing, 'manifest.heightSpacing'),
    regions: obj.regions as AburraManifest['regions'],
    municipalities: obj.municipalities as string[],
    barrios: obj.barrios as string[],
    tiles: obj.tiles as AburraManifest['tiles'],
    attribution: Array.isArray(obj.attribution) ? (obj.attribution as string[]) : [],
    ...(normalizePackLayout(obj.packLayout) ? { packLayout: normalizePackLayout(obj.packLayout) } : {}),
  };
}

export function parseBaseTerrainIndex(input: string | unknown): BaseTerrainIndex {
  const obj = asJsonObject(input, 'base/index.json');
  const gridOriginXZ = asJsonObject(obj.gridOriginXZ, 'baseIndex.gridOriginXZ');
  if (!Array.isArray(obj.files)) {
    throw new Error('baseIndex.files inválido: se esperaba un arreglo.');
  }

  return {
    version: assertFiniteNumber(obj.version, 'baseIndex.version'),
    tileSize: assertFiniteNumber(obj.tileSize, 'baseIndex.tileSize'),
    spacing: assertFiniteNumber(obj.spacing, 'baseIndex.spacing'),
    samplesPerSide: assertFiniteNumber(obj.samplesPerSide, 'baseIndex.samplesPerSide'),
    heightBase: assertFiniteNumber(obj.heightBase, 'baseIndex.heightBase'),
    gridOriginXZ: {
      minX: assertFiniteNumber(gridOriginXZ.minX, 'baseIndex.gridOriginXZ.minX'),
      minZ: assertFiniteNumber(gridOriginXZ.minZ, 'baseIndex.gridOriginXZ.minZ'),
    },
    cols: assertFiniteNumber(obj.cols, 'baseIndex.cols'),
    rows: assertFiniteNumber(obj.rows, 'baseIndex.rows'),
    files: obj.files as string[],
  };
}

export function parseNetIndex(input: string | unknown): NetIndex {
  const obj = asJsonObject(input, 'net/index.json');
  const fuentes = asJsonObject(obj.fuentes, 'netIndex.fuentes');
  if (!Array.isArray(obj.tiles)) {
    throw new Error('netIndex.tiles inválido: se esperaba un arreglo.');
  }
  const parametros =
    obj.parametros && typeof obj.parametros === 'object' && !Array.isArray(obj.parametros)
      ? (obj.parametros as Record<string, unknown>)
      : {};
  return {
    version: assertFiniteNumber(obj.version, 'netIndex.version'),
    fechaGeneracion: typeof obj.fechaGeneracion === 'string' ? obj.fechaGeneracion : '',
    fuentes: {
      manifest: typeof fuentes.manifest === 'string' ? fuentes.manifest : '',
      packs: Array.isArray(fuentes.packs) ? (fuentes.packs as string[]) : [],
      tilesTotal: typeof fuentes.tilesTotal === 'number' && Number.isFinite(fuentes.tilesTotal)
        ? fuentes.tilesTotal
        : obj.tiles.length,
    },
    hashEntrada: typeof obj.hashEntrada === 'string' ? obj.hashEntrada : '',
    parametros,
    tiles: (obj.tiles as unknown[]).filter((t): t is string => typeof t === 'string'),
  };
}

export function isExcludedLegacyMetroStationName(name: string): boolean {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return normalized.includes('antigua') || normalized.includes('ferrocarril');
}

/**
 * Corrected tile-local building footprints (decimeters) for remodeled landmarks whose raw OSM
 * polygon is fragmented or L-shaped compared to the real block. Applied centrally in
 * `parseTileData` so 3D geometry, physics, lab selection outlines, minimap, and 2D maps stay in sync.
 */
const LANDMARK_FOOTPRINT_OVERRIDES_DM: Readonly<Record<number, readonly number[]>> = {
  // Edificio Coltejer (tile 25_28): full 36.37 m x 41.80 m rectangular block (no western L-cutout / podium annex).
  31973359: [-1351, 1319, -1667, 1139, -1460, 776, -1144, 956],
};

function applyLandmarkFootprintOverrides(
  buildings: TileData['buildings']
): TileData['buildings'] {
  if (buildings.length === 0) return buildings;
  let patched: TileData['buildings'] | null = null;
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const override = b ? LANDMARK_FOOTPRINT_OVERRIDES_DM[b.osmId] : undefined;
    if (!override) continue;
    if (!patched) patched = buildings.slice();
    patched[i] = { ...b, polyDm: override.slice() };
  }
  return patched ?? buildings;
}

export function parseTileData(input: string | unknown): TileData {
  const obj = asJsonObject(input, 'tile json');
  if (typeof obj.id !== 'string' || typeof obj.region !== 'string') {
    throw new Error('Tile inválido: faltan id o region.');
  }
  const boundaryObj = asJsonObject(obj.boundaryGrid, 'tile.boundaryGrid');
  if (
    !Array.isArray(boundaryObj.municipalityIds) ||
    !Array.isArray(boundaryObj.barrioIds)
  ) {
    throw new Error('Tile inválido: boundaryGrid incompleto.');
  }

  const rawPois = Array.isArray(obj.pois) ? (obj.pois as TileData['pois']) : [];
  const pois = rawPois.filter((p) => {
    if (!p || p.category !== 'metro_station') return true;
    return !isExcludedLegacyMetroStationName(String(p.name ?? ''));
  });

  const rawBuildings = Array.isArray(obj.buildings) ? (obj.buildings as TileData['buildings']) : [];
  const buildings = applyLandmarkFootprintOverrides(rawBuildings);

  return {
    id: obj.id,
    ix: assertFiniteNumber(obj.ix, 'tile.ix'),
    iz: assertFiniteNumber(obj.iz, 'tile.iz'),
    centerX: assertFiniteNumber(obj.centerX, 'tile.centerX'),
    centerZ: assertFiniteNumber(obj.centerZ, 'tile.centerZ'),
    region: obj.region,
    renderRoads: Array.isArray(obj.renderRoads) ? (obj.renderRoads as TileData['renderRoads']) : [],
    graphEdges: Array.isArray(obj.graphEdges) ? (obj.graphEdges as TileData['graphEdges']) : [],
    buildings,
    water: Array.isArray(obj.water) ? (obj.water as TileData['water']) : [],
    green: Array.isArray(obj.green) ? (obj.green as TileData['green']) : [],
    rail: Array.isArray(obj.rail) ? (obj.rail as TileData['rail']) : [],
    pois,
    trees: Array.isArray(obj.trees) ? (obj.trees as TileData['trees']) : [],
    streetLamps: Array.isArray(obj.streetLamps) ? (obj.streetLamps as TileData['streetLamps']) : [],
    trafficSignals: Array.isArray(obj.trafficSignals) ? (obj.trafficSignals as TileData['trafficSignals']) : [],
    crossings: Array.isArray(obj.crossings) ? (obj.crossings as TileData['crossings']) : [],
    plazas: Array.isArray(obj.plazas) ? (obj.plazas as TileData['plazas']) : [],
    boundaryGrid: {
      cellSizeM: assertFiniteNumber(boundaryObj.cellSizeM, 'tile.boundaryGrid.cellSizeM'),
      cols: assertFiniteNumber(boundaryObj.cols, 'tile.boundaryGrid.cols'),
      rows: assertFiniteNumber(boundaryObj.rows, 'tile.boundaryGrid.rows'),
      municipalityIds: boundaryObj.municipalityIds as number[],
      barrioIds: boundaryObj.barrioIds as number[],
    },
  };
}

export function parseLodSupertile(input: string | unknown): LodSupertileData {
  const obj = asJsonObject(input, 'lod supertile');
  if (typeof obj.id !== 'string' || !Array.isArray(obj.volumes)) {
    throw new Error('LOD supertile inválido: faltan id o volumes.');
  }
  return {
    id: obj.id,
    sx: assertFiniteNumber(obj.sx, 'lod.sx'),
    sz: assertFiniteNumber(obj.sz, 'lod.sz'),
    centerX: assertFiniteNumber(obj.centerX, 'lod.centerX'),
    centerZ: assertFiniteNumber(obj.centerZ, 'lod.centerZ'),
    volumes: obj.volumes as LodSupertileData['volumes'],
  };
}

/**
 * Decodes an uncompressed Int16 little-endian height grid (decimeters above heightBase)
 * into both raw Int16 decimeters and game-space Float32 meters (altitude - heightBase).
 */
export function decodeHeightGrid(
  rawBytes: Uint8Array,
  expectedSamplesPerSide: number,
  heightBase: number
): DecodedHeightGrid {
  const expectedCount = expectedSamplesPerSide * expectedSamplesPerSide;
  const expectedBytes = expectedCount * 2;
  if (rawBytes.byteLength !== expectedBytes) {
    throw new Error(
      `Tamaño de grilla de alturas inválido: se esperaban ${expectedBytes} bytes, se recibieron ${rawBytes.byteLength}.`
    );
  }

  const heightsDm = new Int16Array(expectedCount);
  const heightsY = new Float32Array(expectedCount);
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  let minGameY = Infinity;
  let maxGameY = -Infinity;

  for (let i = 0; i < expectedCount; i++) {
    const dm = view.getInt16(i * 2, true);
    const gameY = dm * 0.1;
    if (!Number.isFinite(gameY)) {
      throw new Error(`Valor de altura no finito en índice ${i}.`);
    }
    heightsDm[i] = dm;
    heightsY[i] = gameY;
    if (gameY < minGameY) minGameY = gameY;
    if (gameY > maxGameY) maxGameY = gameY;
  }

  return {
    heightsDm,
    heightsY,
    samplesPerSide: expectedSamplesPerSide,
    heightBase,
    minGameY,
    maxGameY,
  };
}

/**
 * Decodes an uncompressed Uint16 little-endian drop grid (b_ in net/n_*.bin: DSM - DTM in cm).
 */
export function decodeDropGrid(
  rawBytes: Uint8Array,
  expectedSamplesPerSide: number
): Uint16Array {
  const expectedCount = expectedSamplesPerSide * expectedSamplesPerSide;
  const expectedBytes = expectedCount * 2;
  if (rawBytes.byteLength !== expectedBytes) {
    throw new Error(
      `Tamaño de grilla b_ (bajada DTM) inválido: se esperaban ${expectedBytes} bytes, se recibieron ${rawBytes.byteLength}.`
    );
  }
  const dropsCm = new Uint16Array(expectedCount);
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  for (let i = 0; i < expectedCount; i++) {
    dropsCm[i] = view.getUint16(i * 2, true);
  }
  return dropsCm;
}

/**
 * Applies a Uint16 centimeter drop grid (b_) onto a raw DSM grid (h_):
 *   DTM = h_ - b_ / 100
 */
export function applyDropToHeightGrid(
  dsmGrid: DecodedHeightGrid,
  dropsCm: Uint16Array
): DecodedHeightGrid {
  const count = dsmGrid.heightsY.length;
  if (dropsCm.length !== count) {
    throw new Error(
      `Tamaño incompatible entre h_ (${count}) y b_ (${dropsCm.length}).`
    );
  }
  const heightsDm = new Int16Array(count);
  const heightsY = new Float32Array(count);
  let minGameY = Infinity;
  let maxGameY = -Infinity;

  for (let i = 0; i < count; i++) {
    const gameY = dsmGrid.heightsY[i] - dropsCm[i] * 0.01;
    heightsY[i] = gameY;
    heightsDm[i] = Math.round(gameY * 10);
    if (gameY < minGameY) minGameY = gameY;
    if (gameY > maxGameY) maxGameY = gameY;
  }

  return {
    heightsDm,
    heightsY,
    samplesPerSide: dsmGrid.samplesPerSide,
    heightBase: dsmGrid.heightBase,
    minGameY,
    maxGameY,
    isDtm: true,
  };
}

/**
 * Decodes an uncompressed ABGR CSR road graph binary into tightly-aligned transferable typed arrays.
 * Layout matches tools/bake-aburra/graphBuilder.ts exactly.
 */
export function decodeGraphBin(rawBytes: Uint8Array): DecodedGraphBin {
  if (
    rawBytes.byteLength < GRAPH_HEADER_BYTES ||
    rawBytes[0] !== GRAPH_MAGIC_0 ||
    rawBytes[1] !== GRAPH_MAGIC_1 ||
    rawBytes[2] !== GRAPH_MAGIC_2 ||
    rawBytes[3] !== GRAPH_MAGIC_3
  ) {
    throw new Error('Encabezado ABGR de graph.bin inválido.');
  }

  const headerView = new DataView(rawBytes.buffer, rawBytes.byteOffset, GRAPH_HEADER_BYTES);
  const version = headerView.getUint32(4, true);
  if (version !== GRAPH_VERSION) {
    throw new Error(`Versión de graph.bin no soportada: ${version}.`);
  }

  const nodeCount = headerView.getUint32(8, true);
  const edgeCount = headerView.getUint32(12, true);
  const nameTableBytes = headerView.getUint32(20, true);

  const xBytes = nodeCount * 4;
  const zBytes = nodeCount * 4;
  const yBytes = nodeCount * 4;
  const offsetsBytes = (nodeCount + 1) * 4;
  const neighborsBytes = edgeCount * 4;
  const rcBytes = edgeCount;
  const owBytes = edgeCount;
  const padTo4 = (4 - ((rcBytes + owBytes) % 4)) % 4;
  const nameIdxBytes = edgeCount * 4;

  const expectedTotal =
    GRAPH_HEADER_BYTES +
    xBytes +
    zBytes +
    yBytes +
    offsetsBytes +
    neighborsBytes +
    rcBytes +
    owBytes +
    padTo4 +
    nameIdxBytes +
    nameTableBytes;

  if (rawBytes.byteLength < expectedTotal) {
    throw new Error(
      `graph.bin truncado: se esperaban ${expectedTotal} bytes, se recibieron ${rawBytes.byteLength}.`
    );
  }

  // Copy payload into a clean, 0-offset ArrayBuffer so every typed array is 4-byte aligned
  // and safe to transfer via Worker.postMessage without cloning extra padding.
  const alignedCopy = new Uint8Array(rawBytes.byteLength);
  alignedCopy.set(rawBytes);
  const buf = alignedCopy.buffer;

  let off = GRAPH_HEADER_BYTES;
  const x = new Float32Array(buf, off, nodeCount);
  off += xBytes;
  const z = new Float32Array(buf, off, nodeCount);
  off += zBytes;
  const y = new Float32Array(buf, off, nodeCount);
  off += yBytes;
  const offsets = new Int32Array(buf, off, nodeCount + 1);
  off += offsetsBytes;
  const neighbors = new Int32Array(buf, off, edgeCount);
  off += neighborsBytes;
  const roadClass = new Uint8Array(buf, off, edgeCount);
  off += rcBytes;
  const oneway = new Uint8Array(buf, off, edgeCount);
  off += owBytes;
  off += padTo4;
  const nameIdx = new Int32Array(buf, off, edgeCount);
  off += nameIdxBytes;

  const nameSlice = alignedCopy.subarray(off, off + nameTableBytes);
  const parsedNames = JSON.parse(utf8Decoder.decode(nameSlice));
  if (!Array.isArray(parsedNames)) {
    throw new Error('Tabla de nombres de graph.bin inválida.');
  }

  // Verify standalone buffers if callers transfer arrays individually
  return {
    nodeCount,
    edgeCount,
    x,
    z,
    y,
    offsets,
    neighbors,
    roadClass,
    oneway,
    nameIdx,
    names: parsedNames as string[],
  };
}

export async function decodeTileBytes(bytes: Uint8Array): Promise<TileData> {
  const raw = await decompressIfGzip(bytes);
  return parseTileData(utf8Decoder.decode(raw));
}

export async function decodeHeightBytes(
  bytes: Uint8Array,
  expectedSamplesPerSide: number,
  heightBase: number
): Promise<DecodedHeightGrid> {
  const raw = await decompressIfGzip(bytes);
  return decodeHeightGrid(raw, expectedSamplesPerSide, heightBase);
}

export async function decodeDropBytes(
  bytes: Uint8Array,
  expectedSamplesPerSide: number
): Promise<Uint16Array> {
  const raw = await decompressIfGzip(bytes);
  return decodeDropGrid(raw, expectedSamplesPerSide);
}

export async function decodeLodBytes(bytes: Uint8Array): Promise<LodSupertileData> {
  const raw = await decompressIfGzip(bytes);
  return parseLodSupertile(utf8Decoder.decode(raw));
}

export async function decodeGraphBytes(bytes: Uint8Array): Promise<DecodedGraphBin> {
  const raw = await decompressIfGzip(bytes);
  return decodeGraphBin(raw);
}

/**
 * Exact bilinear interpolation matching tools/bake-aburra/terrain.ts.
 * Clamps strictly inside the grid bounds.
 */
export function sampleHeightGridBilinear(
  heights: Float32Array,
  minX: number,
  minZ: number,
  cols: number,
  rows: number,
  spacingM: number,
  x: number,
  z: number
): number {
  const fx = Math.max(0, Math.min(cols - 1.0001, (x - minX) / spacingM));
  const fz = Math.max(0, Math.min(rows - 1.0001, (z - minZ) / spacingM));
  const cx = Math.floor(fx);
  const rz = Math.floor(fz);
  const tx = fx - cx;
  const tz = fz - rz;
  const i00 = rz * cols + cx;
  const i10 = i00 + 1;
  const i01 = i00 + cols;
  const i11 = i01 + 1;
  const a = heights[i00] * (1 - tx) + heights[i10] * tx;
  const b = heights[i01] * (1 - tx) + heights[i11] * tx;
  return a * (1 - tz) + b * tz;
}

/**
 * Looks up "Barrio, Municipio" from a tile's 50 m boundaryGrid at world XZ.
 * Gracefully omits empty barrio/municipality names.
 */
export function resolveSectorNameFromTile(
  tile: TileData,
  tileSizeM: number,
  municipalities: ReadonlyArray<string>,
  barrios: ReadonlyArray<string>,
  x: number,
  z: number
): string {
  if (tile.isSynthetic) return 'Campo';
  const bg = tile.boundaryGrid;
  if (bg.cols <= 0 || bg.rows <= 0 || bg.cellSizeM <= 0) return '';

  const tileMinX = tile.centerX - tileSizeM * 0.5;
  const tileMinZ = tile.centerZ - tileSizeM * 0.5;
  const gx = Math.max(0, Math.min(bg.cols - 1, Math.floor((x - tileMinX) / bg.cellSizeM)));
  const gz = Math.max(0, Math.min(bg.rows - 1, Math.floor((z - tileMinZ) / bg.cellSizeM)));
  const cellIdx = gz * bg.cols + gx;

  const muniId = bg.municipalityIds[cellIdx] ?? -1;
  const barrioId = bg.barrioIds[cellIdx] ?? -1;

  const rawBarrio = barrioId >= 0 && barrioId < barrios.length ? barrios[barrioId] : '';
  const rawMuni = muniId >= 0 && muniId < municipalities.length ? municipalities[muniId] : '';
  const barrio = rawBarrio.trim();
  const muni = rawMuni.trim();

  if (barrio && muni) return `${barrio}, ${muni}`;
  if (barrio) return barrio;
  if (muni) return muni;
  return tile.region;
}
