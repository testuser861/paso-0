import type { GeneratedTreeModel, RawTreeGeometryData } from './treeGenerator';
import type { ImpostorModelMetric } from './treeImpostorBaker';
import { TREE_SPECIES_LIST } from './treeSpecies';
import { FOLIAGE_ATLAS_SIZE, type MipLevelData } from './treeTextures';

export const TREE_CATALOG_VERSION = 1;
export const TREE_GENERATOR_VERSION = 2;

const CACHE_DB_NAME = 'aburra-tree-cache';
const CACHE_DB_VERSION = 1;
const CACHE_STORE_NAME = 'assets';
const CACHE_RECORD_ID = 'current';

export interface CachedTreeAssets {
  key: string;
  catalogVersion: number;
  generatorVersion: number;
  impostorTileSizePx: number;
  models: GeneratedTreeModel[];
  foliageMipmaps: MipLevelData[];
  impostorMipmaps: MipLevelData[];
  impostorMetrics: ImpostorModelMetric[];
}

export interface TreeCacheStore {
  get: (key: string) => Promise<CachedTreeAssets | null>;
  set: (key: string, value: CachedTreeAssets) => Promise<boolean>;
  clear: () => Promise<boolean>;
}

/** Deterministic dual FNV-1a 32-bit hash encoded as hex string. */
function hashStringHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Cache key = catalog version + hash of species parameters + impostor tile size + generator version.
 * Changing any species parameter, version, or atlas cell size invalidates cached entries.
 */
export function computeTreeCacheKey(impostorTileSizePx: number): string {
  const speciesPayload = JSON.stringify(TREE_SPECIES_LIST);
  const speciesHash = hashStringHex(speciesPayload);
  return `cat${TREE_CATALOG_VERSION}-gen${TREE_GENERATOR_VERSION}-fol${FOLIAGE_ATLAS_SIZE}-imp${impostorTileSizePx}-${speciesHash}`;
}

function cloneRawGeometry(raw: RawTreeGeometryData): RawTreeGeometryData {
  return {
    positions: new Float32Array(raw.positions),
    normals: new Float32Array(raw.normals),
    uvs: new Float32Array(raw.uvs),
    colors: new Float32Array(raw.colors),
    windWeights: new Float32Array(raw.windWeights),
    isLeaf: new Float32Array(raw.isLeaf),
    indices: new Uint16Array(raw.indices),
    triCount: raw.triCount,
    bboxMin: [raw.bboxMin[0], raw.bboxMin[1], raw.bboxMin[2]],
    bboxMax: [raw.bboxMax[0], raw.bboxMax[1], raw.bboxMax[2]],
    crownCenter: [raw.crownCenter[0], raw.crownCenter[1], raw.crownCenter[2]],
    crownRadius: raw.crownRadius,
  };
}

function cloneMipLevels(mips: ReadonlyArray<MipLevelData>): MipLevelData[] {
  return mips.map((m) => ({
    width: m.width,
    height: m.height,
    data: new Uint8Array(m.data),
  }));
}

export function cloneCachedTreeAssets(assets: CachedTreeAssets): CachedTreeAssets {
  return {
    key: assets.key,
    catalogVersion: assets.catalogVersion,
    generatorVersion: assets.generatorVersion,
    impostorTileSizePx: assets.impostorTileSizePx,
    models: assets.models.map((m) => ({
      modelIndex: m.modelIndex,
      speciesId: m.speciesId,
      displayName: m.displayName,
      variantIndex: m.variantIndex,
      seed: m.seed,
      lod0: cloneRawGeometry(m.lod0),
      lod1: cloneRawGeometry(m.lod1),
    })),
    foliageMipmaps: cloneMipLevels(assets.foliageMipmaps),
    impostorMipmaps: cloneMipLevels(assets.impostorMipmaps),
    impostorMetrics: assets.impostorMetrics.map((met) => ({
      width: met.width,
      height: met.height,
      minY: met.minY,
      centerX: met.centerX,
      centerZ: met.centerZ,
    })),
  };
}

function isValidCachedRecord(value: unknown, expectedKey: string): value is CachedTreeAssets {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<CachedTreeAssets>;
  if (v.key !== expectedKey) return false;
  if (v.catalogVersion !== TREE_CATALOG_VERSION) return false;
  if (v.generatorVersion !== TREE_GENERATOR_VERSION) return false;
  if (!Array.isArray(v.models) || v.models.length === 0) return false;
  if (!Array.isArray(v.foliageMipmaps) || v.foliageMipmaps.length === 0) return false;
  if (!Array.isArray(v.impostorMipmaps) || v.impostorMipmaps.length === 0) return false;
  if (!Array.isArray(v.impostorMetrics) || v.impostorMetrics.length !== v.models.length) return false;
  if (typeof v.impostorTileSizePx !== 'number' || v.impostorTileSizePx <= 0) return false;
  // Sanity-check first model typed arrays survived storage intact
  const m0 = v.models[0];
  if (
    !m0?.lod0 ||
    !(m0.lod0.positions instanceof Float32Array) ||
    !(m0.lod0.indices instanceof Uint16Array) ||
    !(v.foliageMipmaps[0]?.data instanceof Uint8Array) ||
    !(v.impostorMipmaps[0]?.data instanceof Uint8Array)
  ) {
    return false;
  }
  return true;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined' || !indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
            db.createObjectStore(CACHE_STORE_NAME);
          }
        } catch {
          // Ignore upgrade errors; caller falls back to regeneration
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function createIndexedDbTreeCacheStore(): TreeCacheStore {
  return {
    async get(key: string): Promise<CachedTreeAssets | null> {
      const db = await openCacheDb();
      if (!db) return null;
      try {
        return await new Promise<CachedTreeAssets | null>((resolve) => {
          const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
          const store = tx.objectStore(CACHE_STORE_NAME);
          const req = store.get(CACHE_RECORD_ID);
          req.onsuccess = () => {
            const val = req.result;
            resolve(isValidCachedRecord(val, key) ? val : null);
          };
          req.onerror = () => resolve(null);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        });
      } catch {
        return null;
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      }
    },
    async set(_key: string, value: CachedTreeAssets): Promise<boolean> {
      const db = await openCacheDb();
      if (!db) return false;
      try {
        return await new Promise<boolean>((resolve) => {
          const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(CACHE_STORE_NAME);
          const req = store.put(value, CACHE_RECORD_ID);
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        });
      } catch {
        return false;
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      }
    },
    async clear(): Promise<boolean> {
      const db = await openCacheDb();
      if (!db) return false;
      try {
        return await new Promise<boolean>((resolve) => {
          const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(CACHE_STORE_NAME);
          const req = store.clear();
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        });
      } catch {
        return false;
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      }
    },
  };
}

const defaultStore = createIndexedDbTreeCacheStore();

export async function loadCachedTreeAssets(
  expectedKey: string,
  store?: TreeCacheStore | null
): Promise<CachedTreeAssets | null> {
  if (store === null) return null;
  const active = store ?? defaultStore;
  try {
    const record = await active.get(expectedKey);
    return isValidCachedRecord(record, expectedKey) ? record : null;
  } catch {
    return null;
  }
}

export async function saveCachedTreeAssets(
  assets: CachedTreeAssets,
  store?: TreeCacheStore | null
): Promise<boolean> {
  if (store === null) return false;
  const active = store ?? defaultStore;
  try {
    return await active.set(assets.key, assets);
  } catch {
    return false;
  }
}

export async function clearTreeAssetCache(store?: TreeCacheStore | null): Promise<boolean> {
  if (store === null) return false;
  const active = store ?? defaultStore;
  try {
    return await active.clear();
  } catch {
    return false;
  }
}
