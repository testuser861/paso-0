import {
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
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
import { decodeGraphBytes } from './aburraReaders';
import type { DecodedGraphBin, DecodedHeightGrid, TileData } from './types';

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
      type: 'cancel';
      requestId: number;
    };

export type GeometryWorkerResponse =
  | {
      type: 'graphReady';
      nodeCount: number;
    }
  | {
      type: 'buildOk';
      requestId: number;
      tileKey: string;
      ring: 'near' | 'mid';
      bundle: SerializableTileBundle;
      byteLength: number;
      buildMs: number;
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

/**
 * Pure request handler shared by the Web Worker and headless Node parity tests.
 */
export function handleGeometryBuildRequest(
  req: Extract<GeometryWorkerRequest, { type: 'build' }>,
  globalGraph: DecodedGraphBin | null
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
              req.neighborTiles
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
              req.neighborTiles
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
  let cachedGraph: DecodedGraphBin | null = null;
  const cancelledIds = new Set<number>();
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
        const { response, transfer } = handleGeometryBuildRequest(msg, cachedGraph);
        if (cancelledIds.delete(msg.requestId)) {
          return;
        }
        post(response, transfer);
      }
    }
  );
}
