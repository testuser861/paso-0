import {
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RoadNetworkMode,
} from './aburraGeometry';
import {
  collectBundleTransferables,
  decodeGeometryBundleFromCache,
  encodeGeometryBundleForCache,
  estimateSerializedBundleBytes,
  toSerializableMidBundle,
  toSerializableNearBundle,
  type CachedGeometryPayload,
  type EncodedGeometryBundle,
  type SerializableTileBundle,
} from './geometryCache';
import {
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  BRIDGE_TILE_MARGIN_M,
  computeRequiredBridgeWorldBBox,
  hasBridgeInTileRectPlusMargin,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedBridgeGroup,
} from './bridgeSolver';
import { createPackAwareFetchBytes } from './mapPacks';
import { decodeGraphBytes, decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import { applyCentroTerrainSmoothingToGrid, parseGridKeyXZ } from './centroTerrain';
import { initClipperWasm, isClipperWasmReady } from './experimental/clipperWasm';
import type { AburraManifest, DecodedGraphBin, DecodedHeightGrid, TileData } from './types';

export type GeometryWorkerRequest =
  | {
      type: 'initGraph';
      graph: DecodedGraphBin | null;
    }
  | {
      type: 'initGraphUrl';
      url: string;
    }
  | {
      type: 'initManifest';
      baseUrl: string;
      manifest: AburraManifest | null;
    }
  | {
      type: 'build';
      requestId: number;
      tileKey: string;
      ring: 'near' | 'mid';
      tile: TileData;
      grid: DecodedHeightGrid;
      neighbors: NeighborHeightGrids;
      neighborTiles?: NeighborTileData;
      tileSize: number;
      heightSpacing: number;
      roadMode?: RoadNetworkMode;
      hasLabEdits?: boolean;
      experimental?: boolean;
    }
  | {
      type: 'encodeCache';
      requestId: number;
      bundle: SerializableTileBundle;
    }
  | {
      type: 'decodeCache';
      requestId: number;
      payload: CachedGeometryPayload;
    }
  | {
      type: 'injectBridgeGroups';
      groups: SolvedBridgeGroup[];
      experimental?: boolean;
    }
  | {
      type: 'cancel';
      requestId: number;
    };

export type GeometryWorkerResponse =
  | {
      type: 'graphReady';
      nodeCount: number;
    }
  | {
      type: 'bridgeGroupsSolved';
      groups: SolvedBridgeGroup[];
      experimental?: boolean;
    }
  | {
      type: 'buildOk';
      requestId: number;
      tileKey: string;
      ring: 'near' | 'mid';
      bundle: SerializableTileBundle;
      byteLength: number;
      buildMs: number;
      bridgeExtraLoadMs?: number;
    }
  | {
      type: 'buildError';
      requestId: number;
      tileKey: string;
      message: string;
    }
  | {
      type: 'encodeCacheOk';
      requestId: number;
      encoded: EncodedGeometryBundle;
    }
  | {
      type: 'encodeCacheError';
      requestId: number;
      message: string;
    }
  | {
      type: 'decodeCacheOk';
      requestId: number;
      bundle: SerializableTileBundle;
    }
  | {
      type: 'decodeCacheError';
      requestId: number;
      message: string;
    };

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export const WORKER_PACK_LRU_MAX = 24;
export const WORKER_PACK_LRU_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Pure request handler shared by the Web Worker and headless Node parity tests.
 */
export function handleGeometryBuildRequest(
  req: Extract<GeometryWorkerRequest, { type: 'build' }>,
  globalGraph: DecodedGraphBin | null,
  extraBridgeContext?: BridgeWorldContext | null,
  bridgeExtraLoadMs = 0
): { response: GeometryWorkerResponse; transfer: ArrayBuffer[] } {
  const t0 = nowMs();
  try {
    const bundle: SerializableTileBundle =
      req.ring === 'near'
        ? toSerializableNearBundle(
            buildTileNearGeometryBundle(
              req.tile,
              req.grid,
              req.tileSize,
              req.heightSpacing,
              req.neighbors,
              globalGraph,
              req.neighborTiles,
              extraBridgeContext,
              req.roadMode ?? 'clasico',
              req.hasLabEdits ?? false,
              req.experimental ?? false
            )
          )
        : toSerializableMidBundle(
            buildTileMidGeometryBundle(
              req.tile,
              req.grid,
              req.tileSize,
              req.heightSpacing,
              req.neighbors,
              globalGraph,
              req.neighborTiles,
              extraBridgeContext,
              req.roadMode ?? 'clasico',
              req.hasLabEdits ?? false,
              req.experimental ?? false
            )
          );
    const byteLength = estimateSerializedBundleBytes(bundle);
    const transfer = collectBundleTransferables(bundle);
    return {
      response: {
        type: 'buildOk',
        requestId: req.requestId,
        tileKey: req.tileKey,
        ring: req.ring,
        bundle,
        byteLength,
        buildMs: nowMs() - t0,
        bridgeExtraLoadMs,
      },
      transfer,
    };
  } catch (err) {
    return {
      response: {
        type: 'buildError',
        requestId: req.requestId,
        tileKey: req.tileKey,
        message: err instanceof Error ? err.message : String(err),
      },
      transfer: [],
    };
  }
}

function isDedicatedWorkerContext(): boolean {
  const g = globalThis as {
    document?: unknown;
    WorkerGlobalScope?: abstract new (...args: never[]) => unknown;
    self?: unknown;
    postMessage?: unknown;
  };
  if (typeof g.document !== 'undefined' || typeof g.postMessage !== 'function') {
    return false;
  }
  if (typeof g.WorkerGlobalScope === 'function' && g.self instanceof g.WorkerGlobalScope) {
    return true;
  }
  return false;
}

if (isDedicatedWorkerContext()) {
  let workerClipperSettled = false;
  const workerClipperInitPromise = initClipperWasm().finally(() => {
    workerClipperSettled = true;
  });
  let cachedGraph: DecodedGraphBin | null = null;
  let cachedManifest: AburraManifest | null = null;
  let cachedBaseUrl = '/maps/aburra';
  const cancelledIds = new Set<number>();

  // LRU cache of off-ring TileData + DecodedHeightGrid + 24-pack ABPK cache for bridge groups
  const WORKER_TILE_LRU_MAX = 64;
  const offRingTileLru = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();
  const workerBridgeGroupCache = new Map<string, SolvedBridgeGroup>();
  const workerExperimentalBridgeGroupCache = new Map<string, SolvedBridgeGroup>();
  const storeBridgeGroupInLru = (sg: SolvedBridgeGroup, experimental = false) => {
    const cache = experimental ? workerExperimentalBridgeGroupCache : workerBridgeGroupCache;
    cache.delete(sg.groupKey);
    cache.set(sg.groupKey, sg);
    while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };
  const packFetchBytes = createPackAwareFetchBytes(
    async (url, signal) => {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    {
      maxCacheEntries: WORKER_PACK_LRU_MAX,
      maxCacheBytes: WORKER_PACK_LRU_MAX_BYTES,
    }
  );

  const getOffRingTile = async (key: string): Promise<{ tile: TileData; grid: DecodedHeightGrid } | null> => {
    const hit = offRingTileLru.get(key);
    if (hit) {
      offRingTileLru.delete(key);
      offRingTileLru.set(key, hit);
      return hit;
    }
    if (!cachedManifest || !cachedManifest.tiles[key]) return null;
    try {
      const samplesPerSide = Math.round(cachedManifest.tileSize / cachedManifest.heightSpacing) + 1;
      const [tileRaw, heightRaw] = await Promise.all([
        packFetchBytes(`${cachedBaseUrl}/tiles/t_${key}.json.gz`),
        packFetchBytes(`${cachedBaseUrl}/tiles/h_${key}.bin.gz`),
      ]);
      const [tile, grid] = await Promise.all([
        decodeTileBytes(tileRaw),
        decodeHeightBytes(heightRaw, samplesPerSide, cachedManifest.heightBase),
      ]);
      const idx = parseGridKeyXZ(key);
      if (idx) {
        applyCentroTerrainSmoothingToGrid(
          grid,
          cachedManifest.gridOriginXZ.minX + idx.ix * cachedManifest.tileSize,
          cachedManifest.gridOriginXZ.minZ + idx.iz * cachedManifest.tileSize,
          cachedManifest.heightSpacing
        );
      }
      const entry = { tile, grid };
      offRingTileLru.set(key, entry);
      while (offRingTileLru.size > WORKER_TILE_LRU_MAX) {
        const oldest = offRingTileLru.keys().next().value;
        if (oldest === undefined) break;
        offRingTileLru.delete(oldest);
      }
      return entry;
    } catch {
      return null;
    }
  };

  const collectNeighborEntries = (req: Extract<GeometryWorkerRequest, { type: 'build' }>) => {
    const neighborEntries: Array<{ tile: TileData; centerX: number; centerZ: number }> = [];
    if (req.neighborTiles) {
      const nDirs: Array<keyof NeighborTileData> = ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'];
      for (let i = 0; i < nDirs.length; i++) {
        const nt = req.neighborTiles[nDirs[i]];
        if (nt) neighborEntries.push({ tile: nt, centerX: nt.centerX, centerZ: nt.centerZ });
      }
    }
    return neighborEntries;
  };

  const buildBridgeContextForRequest = async (
    req: Extract<GeometryWorkerRequest, { type: 'build' }>,
    neighborEntries: Array<{ tile: TileData; centerX: number; centerZ: number }>
  ): Promise<{ ctx: BridgeWorldContext | null; extraLoadMs: number }> => {
    const reqBbox = computeRequiredBridgeWorldBBox(
      req.tile,
      req.tile.centerX,
      req.tile.centerZ,
      undefined,
      neighborEntries,
      req.tileSize
    );
    if (!reqBbox || !cachedManifest) return { ctx: null, extraLoadMs: 0 };
    const m = cachedManifest;
    const ts = m.tileSize;
    const ixMin = Math.max(0, Math.floor((reqBbox.minX - m.gridOriginXZ.minX) / ts));
    const ixMax = Math.min(m.cols - 1, Math.floor((reqBbox.maxX - m.gridOriginXZ.minX) / ts));
    const izMin = Math.max(0, Math.floor((reqBbox.minZ - m.gridOriginXZ.minZ) / ts));
    const izMax = Math.min(m.rows - 1, Math.floor((reqBbox.maxZ - m.gridOriginXZ.minZ) / ts));

    const tilesMap = new Map<string, BridgeWorldTileEntry>();
    tilesMap.set(req.tileKey, {
      key: req.tileKey,
      centerX: req.tile.centerX,
      centerZ: req.tile.centerZ,
      tile: req.tile,
      grid: req.grid,
    });

    // Seed with any neighbor tiles already passed in the request
    if (req.neighborTiles && req.neighbors) {
      const dirs: Array<keyof NeighborTileData & keyof NeighborHeightGrids> = [
        'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
      ];
      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        const nt = req.neighborTiles[d];
        const ng = req.neighbors[d];
        if (!nt || !ng) continue;
        const nk = nt.id || `${nt.ix}_${nt.iz}`;
        tilesMap.set(nk, { key: nk, centerX: nt.centerX, centerZ: nt.centerZ, tile: nt, grid: ng });
        // Also warm LRU
        if (!offRingTileLru.has(nk)) {
          offRingTileLru.set(nk, { tile: nt, grid: ng });
          while (offRingTileLru.size > WORKER_TILE_LRU_MAX) {
            const oldest = offRingTileLru.keys().next().value;
            if (oldest === undefined) break;
            offRingTileLru.delete(oldest);
          }
        }
      }
    }

    const toFetch: string[] = [];
    for (let iz = izMin; iz <= izMax; iz++) {
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const k = `${ix}_${iz}`;
        if (tilesMap.has(k) || !m.tiles[k]) continue;
        toFetch.push(k);
      }
    }
    let extraLoadMs = 0;
    if (toFetch.length > 0) {
      const lt0 = nowMs();
      const loaded = await Promise.all(toFetch.map((k) => getOffRingTile(k)));
      extraLoadMs = nowMs() - lt0;
      for (let i = 0; i < toFetch.length; i++) {
        const entry = loaded[i];
        if (!entry) continue;
        tilesMap.set(toFetch[i], {
          key: toFetch[i],
          centerX: entry.tile.centerX,
          centerZ: entry.tile.centerZ,
          tile: entry.tile,
          grid: entry.grid,
        });
      }
    }
    return {
      ctx: {
        tiles: tilesMap,
        tileSizeM: req.tileSize,
        heightSpacingM: req.heightSpacing,
        globalGraph: cachedGraph,
        groupCache: req.experimental ? workerExperimentalBridgeGroupCache : workerBridgeGroupCache,
        outNewlySolved: [],
      },
      extraLoadMs,
    };
  };

  type WorkerScopeLike = {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    addEventListener(type: 'message', listener: (ev: MessageEvent<GeometryWorkerRequest>) => void): void;
  };
  const workerSelf = globalThis as unknown as WorkerScopeLike;
  const post = (msg: GeometryWorkerResponse, transfer: ArrayBuffer[] = []) => {
    workerSelf.postMessage(msg, transfer);
  };

  workerSelf.addEventListener(
    'message',
    (ev: MessageEvent<GeometryWorkerRequest>) => {
      const msg = ev.data;
      if (!msg) return;

      if (msg.type === 'initGraph') {
        cachedGraph = msg.graph;
        post({ type: 'graphReady', nodeCount: cachedGraph?.nodeCount ?? 0 });
        return;
      }

      if (msg.type === 'initManifest') {
        cachedBaseUrl = msg.baseUrl.replace(/\/+$/, '');
        cachedManifest = msg.manifest;
        packFetchBytes.setPackLayout(cachedBaseUrl, msg.manifest?.packLayout);
        offRingTileLru.clear();
        workerBridgeGroupCache.clear();
        workerExperimentalBridgeGroupCache.clear();
        return;
      }

      if (msg.type === 'injectBridgeGroups') {
        const exp = Boolean(msg.experimental);
        for (let i = 0; i < msg.groups.length; i++) {
          storeBridgeGroupInLru(msg.groups[i], exp);
        }
        return;
      }

      if (msg.type === 'initGraphUrl') {
        void (async () => {
          try {
            const res = await fetch(msg.url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const raw = new Uint8Array(await res.arrayBuffer());
            cachedGraph = await decodeGraphBytes(raw);
            post({ type: 'graphReady', nodeCount: cachedGraph.nodeCount });
          } catch {
            cachedGraph = null;
            post({ type: 'graphReady', nodeCount: 0 });
          }
        })();
        return;
      }

      if (msg.type === 'cancel') {
        cancelledIds.add(msg.requestId);
        return;
      }

      if (msg.type === 'encodeCache') {
        if (cancelledIds.delete(msg.requestId)) return;
        void (async () => {
          try {
            const encoded = await encodeGeometryBundleForCache(msg.bundle);
            if (cancelledIds.delete(msg.requestId)) return;
            post(
              { type: 'encodeCacheOk', requestId: msg.requestId, encoded },
              [encoded.payload]
            );
          } catch (err) {
            post({
              type: 'encodeCacheError',
              requestId: msg.requestId,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return;
      }

      if (msg.type === 'decodeCache') {
        if (cancelledIds.delete(msg.requestId)) return;
        void (async () => {
          try {
            const bundle = await decodeGeometryBundleFromCache(msg.payload);
            if (cancelledIds.delete(msg.requestId)) return;
            const transfer = collectBundleTransferables(bundle);
            post(
              { type: 'decodeCacheOk', requestId: msg.requestId, bundle },
              transfer
            );
          } catch (err) {
            post({
              type: 'decodeCacheError',
              requestId: msg.requestId,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return;
      }

      if (msg.type === 'build') {
        if (cancelledIds.delete(msg.requestId)) {
          return;
        }
        const neighborEntries = collectNeighborEntries(msg);
        const hasBridgesInRect = hasBridgeInTileRectPlusMargin(
          msg.tile,
          msg.tile.centerX,
          msg.tile.centerZ,
          msg.tileSize,
          BRIDGE_TILE_MARGIN_M,
          neighborEntries
        );
        const needsWasmWait = !isClipperWasmReady() && !workerClipperSettled;
        if (!needsWasmWait && (!hasBridgesInRect || !cachedManifest)) {
          const { response, transfer } = handleGeometryBuildRequest(msg, cachedGraph, null, 0);
          if (cancelledIds.delete(msg.requestId)) {
            return;
          }
          post(response, transfer);
          return;
        }
        void (async () => {
          if (needsWasmWait) {
            await workerClipperInitPromise;
            if (cancelledIds.delete(msg.requestId)) {
              return;
            }
          }
          const { ctx: extraBridgeCtx, extraLoadMs } =
            hasBridgesInRect && cachedManifest
              ? await buildBridgeContextForRequest(msg, neighborEntries)
              : { ctx: null, extraLoadMs: 0 };
          if (cancelledIds.delete(msg.requestId)) {
            return;
          }
          const { response, transfer } = handleGeometryBuildRequest(
            msg,
            cachedGraph,
            extraBridgeCtx,
            extraLoadMs
          );
          if (extraBridgeCtx?.outNewlySolved && extraBridgeCtx.outNewlySolved.length > 0) {
            // Structured-clone copy (no transferable detach) so worker keeps its cached buffers
            post(
              msg.experimental
                ? {
                    type: 'bridgeGroupsSolved',
                    groups: extraBridgeCtx.outNewlySolved,
                    experimental: true,
                  }
                : {
                    type: 'bridgeGroupsSolved',
                    groups: extraBridgeCtx.outNewlySolved,
                  }
            );
          }
          if (cancelledIds.delete(msg.requestId)) {
            return;
          }
          post(response, transfer);
        })();
      }
    }
  );
}
