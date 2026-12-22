import type {
  MetroStationPlacement,
  RawIndexedGeometryData,
  RawNonIndexedGeometryData,
  TileMidGeometryBundle,
  TileNearGeometryBundle,
  TilePropPlacements,
} from './aburraGeometry';
import type { JunctionDebugData } from './roadJunctions';
import { TileRoadSurfaceIndex } from './roadSurfaceIndex';

/**
 * Increment whenever `aburraGeometry.ts`, `roadJunctions.ts`, or prop placement
 * changes in a way that alters generated tile geometry or props.
 */
export const GEOMETRY_GENERATOR_VERSION = 1;

export const GEOMETRY_CACHE_DB_NAME = 'aburra-geometry-cache';
export const GEOMETRY_CACHE_STORE_NAME = 'bundles';
export const GEOMETRY_CACHE_DB_VERSION = 1;
export const GEOMETRY_CACHE_MAX_BYTES = 150 * 1024 * 1024; // 150 MB LRU cap

export interface SerializableSurfaceIndex {
  key: string;
  ix: number;
  iz: number;
  centerX: number;
  centerZ: number;
  tileSizeM: number;
  cellSizeM: number;
  gridDim: number;
  rawHeightsY: Float32Array;
  gradedHeightsY: Float32Array;
  srcN: number;
  spacingM: number;
  quads: Float32Array;
  meta: Uint8Array;
  quadCount: number;
  cellStarts: Int32Array;
  cellIndices: Int32Array;
  extraTris: Float32Array;
  extraTriMeta: Uint8Array;
  extraTriCount: number;
  triCellStarts: Int32Array;
  triCellIndices: Int32Array;
}

export interface SerializableTileNearBundle {
  ring: 'near';
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  intersections: RawNonIndexedGeometryData | null;
  roadMarkings: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  metroStationPlatforms: RawNonIndexedGeometryData | null;
  metroStations: MetroStationPlacement[];
  walls: RawNonIndexedGeometryData | null;
  trim: RawNonIndexedGeometryData | null;
  roofs: RawNonIndexedGeometryData | null;
  windows: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  gradedHeightsY: Float32Array;
  surfaceIndex: SerializableSurfaceIndex;
  junctionDebug: JunctionDebugData | null;
}

export interface SerializableTileMidBundle {
  ring: 'mid';
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  intersections: RawNonIndexedGeometryData | null;
  roadMarkings: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  buildingsSimple: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  gradedHeightsY: Float32Array;
}

export type SerializableTileBundle = SerializableTileNearBundle | SerializableTileMidBundle;

export interface CachedGeometryRecord {
  key: string;
  generatorVersion: number;
  byteLength: number;
  lastUsedMs: number;
  bundle: SerializableTileBundle;
}

export interface GeometryCacheStore {
  get(key: string): Promise<SerializableTileBundle | null>;
  set(key: string, bundle: SerializableTileBundle, byteLength?: number): Promise<boolean>;
  clear(): Promise<boolean>;
}

/**
 * Deterministic cache key combining tile identity, ring, source pack hash (ETag or SHA-1),
 * generator version, and neighbor height-grid bitmask (since border normals depend on neighbors).
 */
export function computeGeometryCacheKey(
  ring: 'near' | 'mid',
  tileKey: string,
  sourcePackHash: string,
  generatorVersion = GEOMETRY_GENERATOR_VERSION,
  neighborMask = 0
): string {
  const safeHash = sourcePackHash || 'nohash';
  return `${ring}:${tileKey}:${safeHash}:g${generatorVersion}:n${neighborMask}`;
}

export function serializeSurfaceIndex(idx: TileRoadSurfaceIndex): SerializableSurfaceIndex {
  return {
    key: idx.key,
    ix: idx.ix,
    iz: idx.iz,
    centerX: idx.centerX,
    centerZ: idx.centerZ,
    tileSizeM: idx.tileSizeM,
    cellSizeM: idx.cellSizeM,
    gridDim: idx.gridDim,
    rawHeightsY: idx.rawHeightsY,
    gradedHeightsY: idx.gradedHeightsY,
    srcN: idx.srcN,
    spacingM: idx.spacingM,
    quads: idx.quads,
    meta: idx.meta,
    quadCount: idx.quadCount,
    cellStarts: idx.cellStarts,
    cellIndices: idx.cellIndices,
    extraTris: idx.extraTris,
    extraTriMeta: idx.extraTriMeta,
    extraTriCount: idx.extraTriCount,
    triCellStarts: idx.triCellStarts,
    triCellIndices: idx.triCellIndices,
  };
}

export function deserializeSurfaceIndex(raw: SerializableSurfaceIndex): TileRoadSurfaceIndex {
  return new TileRoadSurfaceIndex({
    key: raw.key,
    ix: raw.ix,
    iz: raw.iz,
    centerX: raw.centerX,
    centerZ: raw.centerZ,
    tileSizeM: raw.tileSizeM,
    cellSizeM: raw.cellSizeM,
    gridDim: raw.gridDim,
    rawHeightsY: raw.rawHeightsY,
    gradedHeightsY: raw.gradedHeightsY,
    srcN: raw.srcN,
    spacingM: raw.spacingM,
    quads: raw.quads,
    meta: raw.meta,
    quadCount: raw.quadCount,
    cellStarts: raw.cellStarts,
    cellIndices: raw.cellIndices,
    extraTris: raw.extraTris,
    extraTriMeta: raw.extraTriMeta,
    extraTriCount: raw.extraTriCount,
    triCellStarts: raw.triCellStarts,
    triCellIndices: raw.triCellIndices,
  });
}

export function toSerializableNearBundle(bundle: TileNearGeometryBundle): SerializableTileNearBundle {
  return {
    ring: 'near',
    terrain: bundle.terrain,
    roads: bundle.roads,
    intersections: bundle.intersections ?? null,
    roadMarkings: bundle.roadMarkings ?? null,
    sidewalks: bundle.sidewalks,
    bridges: bundle.bridges,
    tunnelPortals: bundle.tunnelPortals,
    water: bundle.water,
    green: bundle.green,
    plazas: bundle.plazas,
    rail: bundle.rail,
    metroStationPlatforms: bundle.metroStationPlatforms,
    metroStations: bundle.metroStations,
    walls: bundle.walls,
    trim: bundle.trim,
    roofs: bundle.roofs,
    windows: bundle.windows,
    props: bundle.props,
    gradedHeightsY: bundle.gradedHeightsY,
    surfaceIndex: serializeSurfaceIndex(bundle.surfaceIndex),
    junctionDebug: bundle.junctionDebug ?? null,
  };
}

export function toSerializableMidBundle(bundle: TileMidGeometryBundle): SerializableTileMidBundle {
  return {
    ring: 'mid',
    terrain: bundle.terrain,
    roads: bundle.roads,
    intersections: bundle.intersections ?? null,
    roadMarkings: bundle.roadMarkings ?? null,
    sidewalks: bundle.sidewalks,
    bridges: bundle.bridges,
    water: bundle.water,
    green: bundle.green,
    plazas: bundle.plazas,
    rail: bundle.rail,
    buildingsSimple: bundle.buildingsSimple,
    props: bundle.props,
    gradedHeightsY: bundle.gradedHeightsY,
  };
}

function addIndexedBytes(data: RawIndexedGeometryData | null | undefined, seen: Set<ArrayBufferLike>): number {
  if (!data) return 0;
  let bytes = 0;
  const views = [data.positions, data.normals, data.uvs, data.colors, data.indices];
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    if (v && v.buffer && !seen.has(v.buffer)) {
      seen.add(v.buffer);
      bytes += v.byteLength;
    }
  }
  return bytes;
}

function addNonIndexedBytes(data: RawNonIndexedGeometryData | null | undefined, seen: Set<ArrayBufferLike>): number {
  if (!data) return 0;
  let bytes = 0;
  const views = [data.positions, data.normals, data.uvs, data.colors, data.matParams];
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    if (v && v.buffer && !seen.has(v.buffer)) {
      seen.add(v.buffer);
      bytes += v.byteLength;
    }
  }
  return bytes;
}

export function estimateSerializedBundleBytes(bundle: SerializableTileBundle): number {
  const seen = new Set<ArrayBufferLike>();
  let total = 0;
  total += addIndexedBytes(bundle.terrain, seen);
  total += addNonIndexedBytes(bundle.roads, seen);
  total += addNonIndexedBytes(bundle.intersections, seen);
  total += addNonIndexedBytes(bundle.roadMarkings, seen);
  total += addNonIndexedBytes(bundle.sidewalks, seen);
  total += addNonIndexedBytes(bundle.bridges, seen);
  total += addNonIndexedBytes(bundle.water, seen);
  total += addNonIndexedBytes(bundle.green, seen);
  total += addNonIndexedBytes(bundle.plazas, seen);
  total += addNonIndexedBytes(bundle.rail, seen);

  if (!seen.has(bundle.gradedHeightsY.buffer)) {
    seen.add(bundle.gradedHeightsY.buffer);
    total += bundle.gradedHeightsY.byteLength;
  }

  if (bundle.ring === 'near') {
    total += addNonIndexedBytes(bundle.tunnelPortals, seen);
    total += addNonIndexedBytes(bundle.metroStationPlatforms, seen);
    total += addNonIndexedBytes(bundle.walls, seen);
    total += addNonIndexedBytes(bundle.trim, seen);
    total += addNonIndexedBytes(bundle.roofs, seen);
    total += addNonIndexedBytes(bundle.windows, seen);
    const si = bundle.surfaceIndex;
    const siViews = [
      si.rawHeightsY,
      si.gradedHeightsY,
      si.quads,
      si.meta,
      si.cellStarts,
      si.cellIndices,
      si.extraTris,
      si.extraTriMeta,
      si.triCellStarts,
      si.triCellIndices,
    ];
    for (let i = 0; i < siViews.length; i++) {
      const v = siViews[i];
      if (v && v.buffer && !seen.has(v.buffer)) {
        seen.add(v.buffer);
        total += v.byteLength;
      }
    }
    if (bundle.junctionDebug) {
      if (!seen.has(bundle.junctionDebug.polygonLines.buffer)) {
        seen.add(bundle.junctionDebug.polygonLines.buffer);
        total += bundle.junctionDebug.polygonLines.byteLength;
      }
      if (!seen.has(bundle.junctionDebug.cutPointMarkers.buffer)) {
        seen.add(bundle.junctionDebug.cutPointMarkers.buffer);
        total += bundle.junctionDebug.cutPointMarkers.byteLength;
      }
    }
    total += bundle.metroStations.length * 96;
  } else {
    total += addNonIndexedBytes(bundle.buildingsSimple, seen);
  }

  total += bundle.props.trees.length * 48;
  total += bundle.props.streetLamps.length * 32;
  total += bundle.props.trafficSignals.length * 32;
  return total;
}

function pushBufferUnique(
  buf: ArrayBufferLike | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!buf || !(buf instanceof ArrayBuffer)) return;
  if (seen.has(buf)) return;
  seen.add(buf);
  out.push(buf);
}

function collectIndexedTransferables(
  data: RawIndexedGeometryData | null | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!data) return;
  pushBufferUnique(data.positions.buffer, seen, out);
  pushBufferUnique(data.normals.buffer, seen, out);
  pushBufferUnique(data.uvs.buffer, seen, out);
  pushBufferUnique(data.colors.buffer, seen, out);
  pushBufferUnique(data.indices.buffer, seen, out);
}

function collectNonIndexedTransferables(
  data: RawNonIndexedGeometryData | null | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!data) return;
  pushBufferUnique(data.positions.buffer, seen, out);
  pushBufferUnique(data.normals.buffer, seen, out);
  pushBufferUnique(data.uvs.buffer, seen, out);
  pushBufferUnique(data.colors.buffer, seen, out);
  if (data.matParams) pushBufferUnique(data.matParams.buffer, seen, out);
}

/**
 * Deduplicates every transferable ArrayBuffer backing a serialized tile geometry bundle
 * so worker postMessage performs zero-copy transfers safely.
 */
export function collectBundleTransferables(bundle: SerializableTileBundle): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const out: ArrayBuffer[] = [];

  collectIndexedTransferables(bundle.terrain, seen, out);
  collectNonIndexedTransferables(bundle.roads, seen, out);
  collectNonIndexedTransferables(bundle.intersections, seen, out);
  collectNonIndexedTransferables(bundle.roadMarkings, seen, out);
  collectNonIndexedTransferables(bundle.sidewalks, seen, out);
  collectNonIndexedTransferables(bundle.bridges, seen, out);
  collectNonIndexedTransferables(bundle.water, seen, out);
  collectNonIndexedTransferables(bundle.green, seen, out);
  collectNonIndexedTransferables(bundle.plazas, seen, out);
  collectNonIndexedTransferables(bundle.rail, seen, out);
  pushBufferUnique(bundle.gradedHeightsY.buffer, seen, out);

  if (bundle.ring === 'near') {
    collectNonIndexedTransferables(bundle.tunnelPortals, seen, out);
    collectNonIndexedTransferables(bundle.metroStationPlatforms, seen, out);
    collectNonIndexedTransferables(bundle.walls, seen, out);
    collectNonIndexedTransferables(bundle.trim, seen, out);
    collectNonIndexedTransferables(bundle.roofs, seen, out);
    collectNonIndexedTransferables(bundle.windows, seen, out);
    const si = bundle.surfaceIndex;
    pushBufferUnique(si.rawHeightsY.buffer, seen, out);
    pushBufferUnique(si.gradedHeightsY.buffer, seen, out);
    pushBufferUnique(si.quads.buffer, seen, out);
    pushBufferUnique(si.meta.buffer, seen, out);
    pushBufferUnique(si.cellStarts.buffer, seen, out);
    pushBufferUnique(si.cellIndices.buffer, seen, out);
    pushBufferUnique(si.extraTris.buffer, seen, out);
    pushBufferUnique(si.extraTriMeta.buffer, seen, out);
    pushBufferUnique(si.triCellStarts.buffer, seen, out);
    pushBufferUnique(si.triCellIndices.buffer, seen, out);
    if (bundle.junctionDebug) {
      pushBufferUnique(bundle.junctionDebug.polygonLines.buffer, seen, out);
      pushBufferUnique(bundle.junctionDebug.cutPointMarkers.buffer, seen, out);
    }
  } else {
    collectNonIndexedTransferables(bundle.buildingsSimple, seen, out);
  }

  return out;
}

function cloneRawIndexed(data: RawIndexedGeometryData): RawIndexedGeometryData {
  return {
    positions: new Float32Array(data.positions),
    normals: new Float32Array(data.normals),
    uvs: new Float32Array(data.uvs),
    colors: new Float32Array(data.colors),
    indices:
      data.indices instanceof Uint32Array
        ? new Uint32Array(data.indices)
        : new Uint16Array(data.indices),
  };
}

function cloneRawNonIndexed(
  data: RawNonIndexedGeometryData | null
): RawNonIndexedGeometryData | null {
  if (!data) return null;
  return {
    positions: new Float32Array(data.positions),
    normals: new Float32Array(data.normals),
    uvs: new Float32Array(data.uvs),
    colors: new Float32Array(data.colors),
    matParams: data.matParams ? new Float32Array(data.matParams) : undefined,
  };
}

/**
 * Deep-clones a serialized bundle (used by in-memory test stores to mirror IndexedDB structured cloning).
 */
export function cloneSerializableBundle(bundle: SerializableTileBundle): SerializableTileBundle {
  const props: TilePropPlacements = {
    trees: bundle.props.trees.map((t) => ({ ...t })),
    streetLamps: bundle.props.streetLamps.map((l) => ({ ...l })),
    trafficSignals: bundle.props.trafficSignals.map((s) => ({ ...s })),
  };
  const gradedHeightsY = new Float32Array(bundle.gradedHeightsY);

  if (bundle.ring === 'near') {
    const si = bundle.surfaceIndex;
    const sameGraded = si.gradedHeightsY.buffer === bundle.gradedHeightsY.buffer &&
      si.gradedHeightsY.byteOffset === bundle.gradedHeightsY.byteOffset &&
      si.gradedHeightsY.length === bundle.gradedHeightsY.length;
    return {
      ring: 'near',
      terrain: cloneRawIndexed(bundle.terrain),
      roads: cloneRawNonIndexed(bundle.roads),
      intersections: cloneRawNonIndexed(bundle.intersections),
      roadMarkings: cloneRawNonIndexed(bundle.roadMarkings),
      sidewalks: cloneRawNonIndexed(bundle.sidewalks),
      bridges: cloneRawNonIndexed(bundle.bridges),
      tunnelPortals: cloneRawNonIndexed(bundle.tunnelPortals),
      water: cloneRawNonIndexed(bundle.water),
      green: cloneRawNonIndexed(bundle.green),
      plazas: cloneRawNonIndexed(bundle.plazas),
      rail: cloneRawNonIndexed(bundle.rail),
      metroStationPlatforms: cloneRawNonIndexed(bundle.metroStationPlatforms),
      metroStations: bundle.metroStations.map((st) => ({ ...st })),
      walls: cloneRawNonIndexed(bundle.walls),
      trim: cloneRawNonIndexed(bundle.trim),
      roofs: cloneRawNonIndexed(bundle.roofs),
      windows: cloneRawNonIndexed(bundle.windows),
      props,
      gradedHeightsY,
      surfaceIndex: {
        ...si,
        rawHeightsY: new Float32Array(si.rawHeightsY),
        gradedHeightsY: sameGraded ? gradedHeightsY : new Float32Array(si.gradedHeightsY),
        quads: new Float32Array(si.quads),
        meta: new Uint8Array(si.meta),
        cellStarts: new Int32Array(si.cellStarts),
        cellIndices: new Int32Array(si.cellIndices),
        extraTris: new Float32Array(si.extraTris),
        extraTriMeta: new Uint8Array(si.extraTriMeta),
        triCellStarts: new Int32Array(si.triCellStarts),
        triCellIndices: new Int32Array(si.triCellIndices),
      },
      junctionDebug: bundle.junctionDebug
        ? {
            polygonLines: new Float32Array(bundle.junctionDebug.polygonLines),
            cutPointMarkers: new Float32Array(bundle.junctionDebug.cutPointMarkers),
          }
        : null,
    };
  }

  return {
    ring: 'mid',
    terrain: cloneRawIndexed(bundle.terrain),
    roads: cloneRawNonIndexed(bundle.roads),
    intersections: cloneRawNonIndexed(bundle.intersections),
    roadMarkings: cloneRawNonIndexed(bundle.roadMarkings),
    sidewalks: cloneRawNonIndexed(bundle.sidewalks),
    bridges: cloneRawNonIndexed(bundle.bridges),
    water: cloneRawNonIndexed(bundle.water),
    green: cloneRawNonIndexed(bundle.green),
    plazas: cloneRawNonIndexed(bundle.plazas),
    rail: cloneRawNonIndexed(bundle.rail),
    buildingsSimple: cloneRawNonIndexed(bundle.buildingsSimple),
    props,
    gradedHeightsY,
  };
}

/**
 * Fast synchronous 64-bit FNV-1a-style double hash over a Uint8Array (hex, 16 chars)
 * used as a zero-overhead content hash when SHA-1 is not needed or no ETag is returned.
 */
export function fastBytesHashHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a SHA-1 hex digest via Web Crypto when available, falling back to `fastBytesHashHex`
 * on restricted environments.
 */
export async function hashBytesSha1Hex(bytes: Uint8Array): Promise<string> {
  if (
    typeof crypto !== 'undefined' &&
    crypto.subtle &&
    typeof crypto.subtle.digest === 'function'
  ) {
    try {
      const view = bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(bytes);
      const copy = view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
        ? view
        : view.slice();
      const digest = await crypto.subtle.digest('SHA-1', copy as unknown as BufferSource);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall through to deterministic JS hash
    }
  }
  return fastBytesHashHex(bytes);
}

/**
 * Creates a persistent IndexedDB LRU store capped at `maxBytes` (default 150 MB).
 * Every operation fails gracefully (returning `null`/`false`) so the app always rebuilds cleanly.
 */
export function createIndexedDbGeometryCacheStore(
  maxBytes = GEOMETRY_CACHE_MAX_BYTES
): GeometryCacheStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(GEOMETRY_CACHE_DB_NAME, GEOMETRY_CACHE_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(GEOMETRY_CACHE_STORE_NAME)) {
            db.createObjectStore(GEOMETRY_CACHE_STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  };

  const evictOverBudget = (db: IDBDatabase): Promise<void> =>
    new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(GEOMETRY_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(GEOMETRY_CACHE_STORE_NAME);
        const metas: Array<{ key: string; byteLength: number; lastUsedMs: number }> = [];
        let totalBytes = 0;

        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const val = cursor.value as CachedGeometryRecord | undefined;
            if (val && typeof val.key === 'string') {
              const bl = typeof val.byteLength === 'number' && val.byteLength > 0 ? val.byteLength : 0;
              const lu = typeof val.lastUsedMs === 'number' ? val.lastUsedMs : 0;
              metas.push({ key: val.key, byteLength: bl, lastUsedMs: lu });
              totalBytes += bl;
            }
            cursor.continue();
            return;
          }
          if (totalBytes <= maxBytes) {
            return;
          }
          metas.sort((a, b) => a.lastUsedMs - b.lastUsedMs);
          for (let i = 0; i < metas.length && totalBytes > maxBytes; i++) {
            store.delete(metas[i].key);
            totalBytes -= metas[i].byteLength;
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });

  return {
    async get(key: string): Promise<SerializableTileBundle | null> {
      const db = await openDb();
      if (!db) return null;
      return new Promise<SerializableTileBundle | null>((resolve) => {
        try {
          const tx = db.transaction(GEOMETRY_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(GEOMETRY_CACHE_STORE_NAME);
          const req = store.get(key);
          req.onsuccess = () => {
            const rec = req.result as CachedGeometryRecord | undefined;
            if (!rec || rec.key !== key || rec.generatorVersion !== GEOMETRY_GENERATOR_VERSION || !rec.bundle) {
              resolve(null);
              return;
            }
            // Refresh LRU timestamp best-effort
            rec.lastUsedMs = Date.now();
            try {
              store.put(rec);
            } catch {
              // Ignore LRU timestamp update error
            }
            resolve(rec.bundle);
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },

    async set(key: string, bundle: SerializableTileBundle, byteLength?: number): Promise<boolean> {
      const db = await openDb();
      if (!db) return false;
      const estimated = byteLength ?? estimateSerializedBundleBytes(bundle);
      if (estimated > maxBytes) return false;
      const rec: CachedGeometryRecord = {
        key,
        generatorVersion: GEOMETRY_GENERATOR_VERSION,
        byteLength: estimated,
        lastUsedMs: Date.now(),
        bundle,
      };
      const ok = await new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(GEOMETRY_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(GEOMETRY_CACHE_STORE_NAME);
          store.put(rec);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
      if (ok) {
        await evictOverBudget(db);
      }
      return ok;
    },

    async clear(): Promise<boolean> {
      const db = await openDb();
      if (!db) return false;
      return new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(GEOMETRY_CACHE_STORE_NAME, 'readwrite');
          tx.objectStore(GEOMETRY_CACHE_STORE_NAME).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },
  };
}

let defaultGeometryCacheStore: GeometryCacheStore | null = null;

export function getDefaultGeometryCacheStore(): GeometryCacheStore {
  if (!defaultGeometryCacheStore) {
    defaultGeometryCacheStore = createIndexedDbGeometryCacheStore(GEOMETRY_CACHE_MAX_BYTES);
  }
  return defaultGeometryCacheStore;
}

export async function clearGeometryCache(store?: GeometryCacheStore | null): Promise<boolean> {
  if (store === null) return false;
  const target = store ?? getDefaultGeometryCacheStore();
  try {
    return await target.clear();
  } catch {
    return false;
  }
}
