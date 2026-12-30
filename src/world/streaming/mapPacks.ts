export const MAP_PACK_MAGIC = 'ABPK';
export const MAP_PACK_VERSION = 1;
export const SUPERTILE_TILE_SPAN = 4;
export const DEFAULT_PACK_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const DEFAULT_NEAR_BUNDLE_SPAN = 3;
export const DEFAULT_FAR_BUNDLE_NAME = 'f_all.bin';

const MAGIC_0 = 0x41; // 'A'
const MAGIC_1 = 0x42; // 'B'
const MAGIC_2 = 0x50; // 'P'
const MAGIC_3 = 0x4b; // 'K'
const HEADER_SIZE = 12;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export type PackFetchBytesFn = (url: string, signal?: AbortSignal) => Promise<Uint8Array>;

export interface MapPackLayout {
  /** Number of supertiles per axis combined into `packs/r_{rx}_{rz}.bin` (omit or 1 for per-supertile `p_`). */
  nearBundleSpan?: number;
  /** Filename under `packs/` combining all `lod/` and `base/b_*` entries (e.g. `"f_all.bin"`). */
  farBundle?: string;
}

export interface PackAwareFetchBytesFn extends PackFetchBytesFn {
  setPackLayout: (baseUrlPrefix: string, layout: MapPackLayout | undefined) => void;
}

export interface MapPackEntryInput {
  name: string;
  data: Uint8Array;
}

export interface MapPackEntryMeta {
  offset: number;
  length: number;
}

export interface ParsedMapPack {
  version: number;
  byteLength: number;
  entries: Map<string, MapPackEntryMeta>;
  bytes: Uint8Array;
}

export interface PackTarget {
  packUrl: string;
  entryName: string;
  packKind: 'p' | 'f' | 'n';
  sx: number;
  sz: number;
}

export interface PackAwareFetchOptions {
  /** Maximum total bytes retained across cached pack binaries (default 32 MB). */
  maxCacheBytes?: number;
  /** Optional maximum number of cached packs retained (LRU eviction). */
  maxCacheEntries?: number;
  /** Optional explicit bundle layout overriding manifest auto-detection. */
  layout?: MapPackLayout;
  /** Optional callback fired once per actual pack network/inner download. */
  onPackDownload?: (packUrl: string) => void;
}

const TILE_PATH_RE = /^(.*\/)?(tiles\/(?:t_(\d+)_(\d+)\.json\.gz|h_(\d+)_(\d+)\.bin\.gz))$/;
const LOD_PATH_RE = /^(.*\/)?(lod\/l_(\d+)_(\d+)\.json\.gz)$/;
const BASE_PATH_RE = /^(.*\/)?(base\/b_(\d+)_(\d+)\.bin\.gz)$/;
const NET_DTM_PATH_RE = /^(.*\/)?net\/(b_(\d+)_(\d+))$/;
const MANIFEST_PATH_RE = /^(.*\/)?manifest\.json$/;
const SAFE_BUNDLE_NAME_RE = /^[a-zA-Z0-9_.-]+\.bin$/;

function compareNamesDeterministic(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function splitUrlSuffix(url: string): { pathPart: string; suffix: string } {
  let cut = url.length;
  const qIdx = url.indexOf('?');
  if (qIdx >= 0 && qIdx < cut) cut = qIdx;
  const hIdx = url.indexOf('#');
  if (hIdx >= 0 && hIdx < cut) cut = hIdx;
  return {
    pathPart: url.slice(0, cut),
    suffix: url.slice(cut),
  };
}

export function normalizePackLayout(raw: unknown): MapPackLayout | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: MapPackLayout = {};
  if (
    typeof obj.nearBundleSpan === 'number' &&
    Number.isInteger(obj.nearBundleSpan) &&
    obj.nearBundleSpan > 1
  ) {
    out.nearBundleSpan = obj.nearBundleSpan;
  }
  if (typeof obj.farBundle === 'string' && SAFE_BUNDLE_NAME_RE.test(obj.farBundle)) {
    out.farBundle = obj.farBundle;
  }
  return out.nearBundleSpan || out.farBundle ? out : undefined;
}

function normalizeBasePrefix(prefix: string): string {
  if (!prefix) return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

function makeAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Checks whether a byte slice starts with the 4-byte ASCII magic "ABPK".
 */
export function isMapPackBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === MAGIC_0 &&
    bytes[1] === MAGIC_1 &&
    bytes[2] === MAGIC_2 &&
    bytes[3] === MAGIC_3
  );
}

/**
 * Resolves a loose resource URL under `tiles/`, `lod/`, or `base/b_*` to its
 * corresponding ABPK pack URL (per-supertile by default, or regional/far bundle when
 * `layout` specifies `nearBundleSpan` / `farBundle`) and relative entry name.
 * Loose metadata (`manifest.json`, `graph.bin.gz`, `base/index.json`) returns null.
 */
export function resolvePackTarget(url: string, layout?: MapPackLayout): PackTarget | null {
  const { pathPart, suffix } = splitUrlSuffix(url);

  const tileMatch = TILE_PATH_RE.exec(pathPart);
  if (tileMatch) {
    const prefix = tileMatch[1] ?? '';
    const entryName = tileMatch[2];
    const ix = Number(tileMatch[3] ?? tileMatch[5]);
    const iz = Number(tileMatch[4] ?? tileMatch[6]);
    if (!Number.isFinite(ix) || !Number.isFinite(iz)) return null;
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const span = layout?.nearBundleSpan;
    const packName =
      span && span > 1
        ? `r_${Math.floor(sx / span)}_${Math.floor(sz / span)}.bin`
        : `p_${sx}_${sz}.bin`;
    return {
      packUrl: `${prefix}packs/${packName}${suffix}`,
      entryName,
      packKind: 'p',
      sx,
      sz,
    };
  }

  const lodMatch = LOD_PATH_RE.exec(pathPart);
  if (lodMatch) {
    const prefix = lodMatch[1] ?? '';
    const entryName = lodMatch[2];
    const sx = Number(lodMatch[3]);
    const sz = Number(lodMatch[4]);
    if (!Number.isFinite(sx) || !Number.isFinite(sz)) return null;
    const packName = layout?.farBundle ? layout.farBundle : `f_${sx}_${sz}.bin`;
    return {
      packUrl: `${prefix}packs/${packName}${suffix}`,
      entryName,
      packKind: 'f',
      sx,
      sz,
    };
  }

  const baseMatch = BASE_PATH_RE.exec(pathPart);
  if (baseMatch) {
    const prefix = baseMatch[1] ?? '';
    const entryName = baseMatch[2];
    const sx = Number(baseMatch[3]);
    const sz = Number(baseMatch[4]);
    if (!Number.isFinite(sx) || !Number.isFinite(sz)) return null;
    const packName = layout?.farBundle ? layout.farBundle : `f_${sx}_${sz}.bin`;
    return {
      packUrl: `${prefix}packs/${packName}${suffix}`,
      entryName,
      packKind: 'f',
      sx,
      sz,
    };
  }

  const netDtmMatch = NET_DTM_PATH_RE.exec(pathPart);
  if (netDtmMatch) {
    const prefix = netDtmMatch[1] ?? '';
    const entryName = netDtmMatch[2];
    const ix = Number(netDtmMatch[3]);
    const iz = Number(netDtmMatch[4]);
    if (!Number.isFinite(ix) || !Number.isFinite(iz)) return null;
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    return {
      packUrl: `${prefix}net/n_${sx}_${sz}.bin${suffix}`,
      entryName,
      packKind: 'n',
      sx,
      sz,
    };
  }

  return null;
}

/**
 * Encodes entries into the deterministic little-endian ABPK v1 binary format:
 *   - magic: "ABPK" (4 bytes)
 *   - version: uint32 LE (1)
 *   - entryCount: uint32 LE
 *   - table: entryCount * { uint16 nameLen, utf8 name, uint32 offset, uint32 length }
 *   - data: raw uncompressed entry payloads concatenated in sorted name order
 */
export function encodeMapPack(entries: ReadonlyArray<MapPackEntryInput>): Uint8Array {
  const sorted = [...entries].sort((a, b) => compareNamesDeterministic(a.name, b.name));
  const encodedNames: Uint8Array[] = [];
  let tableBytes = 0;
  let payloadBytes = 0;

  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (i > 0 && sorted[i - 1].name === entry.name) {
      throw new Error(`Entrada duplicada en paquete ABPK: "${entry.name}"`);
    }
    if (entry.name.length === 0) {
      throw new Error('El nombre de una entrada ABPK no puede estar vacío.');
    }
    const nameBytes = utf8Encoder.encode(entry.name);
    if (nameBytes.byteLength > MAX_UINT16) {
      throw new Error(`Nombre de entrada ABPK demasiado largo (${nameBytes.byteLength} bytes): "${entry.name}"`);
    }
    encodedNames.push(nameBytes);
    tableBytes += 2 + nameBytes.byteLength + 4 + 4;
    payloadBytes += entry.data.byteLength;
  }

  const totalBytes = HEADER_SIZE + tableBytes + payloadBytes;
  if (totalBytes > MAX_UINT32) {
    throw new Error(`Paquete ABPK supera el límite de 4 GiB (${totalBytes} bytes).`);
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  out[0] = MAGIC_0;
  out[1] = MAGIC_1;
  out[2] = MAGIC_2;
  out[3] = MAGIC_3;
  view.setUint32(4, MAP_PACK_VERSION, true);
  view.setUint32(8, sorted.length, true);

  let tableCursor = HEADER_SIZE;
  let dataCursor = HEADER_SIZE + tableBytes;

  for (let i = 0; i < sorted.length; i++) {
    const nameBytes = encodedNames[i];
    const data = sorted[i].data;

    view.setUint16(tableCursor, nameBytes.byteLength, true);
    tableCursor += 2;
    out.set(nameBytes, tableCursor);
    tableCursor += nameBytes.byteLength;
    view.setUint32(tableCursor, dataCursor, true);
    tableCursor += 4;
    view.setUint32(tableCursor, data.byteLength, true);
    tableCursor += 4;

    out.set(data, dataCursor);
    dataCursor += data.byteLength;
  }

  return out;
}

/**
 * Parses and validates an ABPK v1 binary pack without copying entry payloads.
 */
export function parseMapPack(bytes: Uint8Array): ParsedMapPack {
  if (bytes.byteLength < HEADER_SIZE) {
    throw new Error(`Paquete ABPK truncado (${bytes.byteLength} bytes).`);
  }
  if (!isMapPackBytes(bytes)) {
    throw new Error('Cabecera ABPK inválida.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== MAP_PACK_VERSION) {
    throw new Error(`Versión ABPK no soportada: ${version}.`);
  }

  const entryCount = view.getUint32(8, true);
  const entries = new Map<string, MapPackEntryMeta>();
  const rawMeta: Array<{ name: string; offset: number; length: number }> = [];
  let cursor = HEADER_SIZE;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 2 > bytes.byteLength) {
      throw new Error(`Tabla ABPK truncada en la entrada ${i}.`);
    }
    const nameLen = view.getUint16(cursor, true);
    cursor += 2;
    if (nameLen === 0 || cursor + nameLen + 8 > bytes.byteLength) {
      throw new Error(`Metadatos ABPK inválidos en la entrada ${i}.`);
    }
    const nameBytes = bytes.subarray(cursor, cursor + nameLen);
    const name = utf8Decoder.decode(nameBytes);
    cursor += nameLen;
    const offset = view.getUint32(cursor, true);
    cursor += 4;
    const length = view.getUint32(cursor, true);
    cursor += 4;

    if (entries.has(name)) {
      throw new Error(`Entrada duplicada en paquete ABPK: "${name}".`);
    }
    rawMeta.push({ name, offset, length });
    entries.set(name, { offset, length });
  }

  const dataStart = cursor;
  for (let i = 0; i < rawMeta.length; i++) {
    const meta = rawMeta[i];
    if (meta.offset < dataStart || meta.offset + meta.length > bytes.byteLength) {
      throw new Error(`Rango fuera de límites para entrada ABPK "${meta.name}".`);
    }
  }

  return {
    version,
    byteLength: bytes.byteLength,
    entries,
    bytes,
  };
}

/**
 * Returns an independent copy of the entry bytes from a parsed pack so callers
 * (or Transferable postMessage transfers) can never detach or mutate cached pack data.
 */
export function readMapPackEntryCopy(pack: ParsedMapPack, entryName: string): Uint8Array | null {
  const meta = pack.entries.get(entryName);
  if (!meta) return null;
  return pack.bytes.slice(meta.offset, meta.offset + meta.length);
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(makeAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(makeAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Wraps a raw byte fetcher so requests under `tiles/` (pack `p_`) and `lod/` or `base/b_*`
 * (pack `f_`) download the corresponding supertile pack once into a 32 MB LRU cache.
 * Shared pack downloads are never aborted by a single caller's AbortSignal.
 * If a pack is missing, errors, returns non-ABPK bytes (e.g. SPA index.html), or lacks the
 * requested entry, falls back transparently to the loose file without caching the failure.
 */
export function createPackAwareFetchBytes(
  inner: PackFetchBytesFn,
  options: PackAwareFetchOptions = {}
): PackAwareFetchBytesFn {
  const maxCacheBytes = Math.max(0, options.maxCacheBytes ?? DEFAULT_PACK_CACHE_MAX_BYTES);
  const maxCacheEntries =
    options.maxCacheEntries !== undefined && options.maxCacheEntries > 0
      ? Math.floor(options.maxCacheEntries)
      : Infinity;
  const onPackDownload = options.onPackDownload;
  const fixedLayout = normalizePackLayout(options.layout);
  const learnedLayouts = new Map<string, MapPackLayout>();
  const cache = new Map<string, ParsedMapPack>();
  const inFlight = new Map<string, Promise<ParsedMapPack | null>>();
  let cacheBytes = 0;

  const setPackLayout = (baseUrlPrefix: string, layout: MapPackLayout | undefined): void => {
    const key = normalizeBasePrefix(baseUrlPrefix);
    const norm = normalizePackLayout(layout);
    if (norm) {
      learnedLayouts.set(key, norm);
    } else {
      learnedLayouts.delete(key);
    }
  };

  const getLayoutForUrl = (url: string): MapPackLayout | undefined => {
    if (fixedLayout) return fixedLayout;
    if (learnedLayouts.size === 0) return undefined;
    const { pathPart } = splitUrlSuffix(url);
    const match =
      TILE_PATH_RE.exec(pathPart) ??
      LOD_PATH_RE.exec(pathPart) ??
      BASE_PATH_RE.exec(pathPart);
    if (!match) return undefined;
    const prefix = normalizeBasePrefix(match[1] ?? '');
    return learnedLayouts.get(prefix);
  };

  const getCached = (packUrl: string): ParsedMapPack | null => {
    const existing = cache.get(packUrl);
    if (!existing) return null;
    // Refresh LRU recency (Map iteration order is oldest -> newest)
    cache.delete(packUrl);
    cache.set(packUrl, existing);
    return existing;
  };

  const setCached = (packUrl: string, pack: ParsedMapPack): void => {
    if (maxCacheBytes <= 0 || pack.byteLength > maxCacheBytes) {
      return;
    }
    const prev = cache.get(packUrl);
    if (prev) {
      cacheBytes -= prev.byteLength;
      cache.delete(packUrl);
    }
    cache.set(packUrl, pack);
    cacheBytes += pack.byteLength;

    while ((cacheBytes > maxCacheBytes || cache.size > maxCacheEntries) && cache.size > 0) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) {
        cacheBytes -= oldest.byteLength;
      }
    }
  };

  const loadPackShared = (packUrl: string): Promise<ParsedMapPack | null> => {
    const cached = getCached(packUrl);
    if (cached) return Promise.resolve(cached);

    const existingFlight = inFlight.get(packUrl);
    if (existingFlight) return existingFlight;

    // Deliberately omit AbortSignal so cancelling one tile request never aborts the shared pack download.
    const promise = (async (): Promise<ParsedMapPack | null> => {
      try {
        onPackDownload?.(packUrl);
        const bytes = await inner(packUrl);
        if (!isMapPackBytes(bytes)) {
          return null;
        }
        const parsed = parseMapPack(bytes);
        setCached(packUrl, parsed);
        return parsed;
      } catch {
        return null;
      } finally {
        inFlight.delete(packUrl);
      }
    })();

    inFlight.set(packUrl, promise);
    return promise;
  };

  const fetchBytes: PackAwareFetchBytesFn = async (url: string, signal?: AbortSignal): Promise<Uint8Array> => {
    const { pathPart } = splitUrlSuffix(url);
    const manifestMatch = MANIFEST_PATH_RE.exec(pathPart);
    if (manifestMatch) {
      const raw = await inner(url, signal);
      if (!fixedLayout) {
        try {
          const parsed = JSON.parse(utf8Decoder.decode(raw)) as { packLayout?: unknown };
          setPackLayout(manifestMatch[1] ?? '', normalizePackLayout(parsed.packLayout));
        } catch {
          // Ignore non-JSON or malformed manifests here; caller handles validation.
        }
      }
      return raw;
    }

    const layout = getLayoutForUrl(url);
    const target = resolvePackTarget(url, layout);
    if (!target) {
      return inner(url, signal);
    }

    if (signal?.aborted) {
      throw makeAbortError();
    }

    const pack = await awaitWithAbort(loadPackShared(target.packUrl), signal);
    if (pack) {
      const entryBytes = readMapPackEntryCopy(pack, target.entryName);
      if (entryBytes) {
        return entryBytes;
      }
    }

    // If a regional/far bundle was missing or lacked the entry, try the per-supertile pack before loose files.
    if (layout) {
      const legacyTarget = resolvePackTarget(url);
      if (legacyTarget && legacyTarget.packUrl !== target.packUrl) {
        const legacyPack = await awaitWithAbort(loadPackShared(legacyTarget.packUrl), signal);
        if (legacyPack) {
          const entryBytes = readMapPackEntryCopy(legacyPack, legacyTarget.entryName);
          if (entryBytes) {
            return entryBytes;
          }
        }
      }
    }

    // Fallback to loose file when pack is unavailable, invalid, non-ABPK, or omits the entry.
    return inner(url, signal);
  };

  fetchBytes.setPackLayout = setPackLayout;
  return fetchBytes;
}
