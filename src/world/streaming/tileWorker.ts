import {
  decodeDropBytes,
  decodeGraphBytes,
  decodeHeightBytes,
  decodeLodBytes,
  decodeTileBytes,
  parseAburraManifest,
  parseBaseTerrainIndex,
  parseNetIndex,
} from './aburraReaders';
import {
  ABURRA_BASE_SPACING_M,
  ABURRA_BASE_TILE_SIZE_M,
  ABURRA_GRID_ORIGIN_X,
  ABURRA_GRID_ORIGIN_Z,
  ABURRA_HEIGHT_SPACING_M,
  ABURRA_TILE_SIZE_M,
  applyCentroTerrainSmoothingToGrid,
  parseGridKeyXZ,
} from './centroTerrain';
import { createPackAwareFetchBytes } from './mapPacks';
import { fastBytesHashHex } from './geometryCache';
import type { WorkerRequestMessage, WorkerResponseMessage } from './types';

export type FetchBytesFn = (url: string, signal?: AbortSignal) => Promise<Uint8Array>;

export interface WorkerHandledResult {
  response: WorkerResponseMessage;
  transferables: Transferable[];
}

function collectUniqueBuffers(buffers: ArrayBufferLike[]): Transferable[] {
  const seen = new Set<ArrayBufferLike>();
  const out: Transferable[] = [];
  for (let i = 0; i < buffers.length; i++) {
    const b = buffers[i];
    if (b instanceof ArrayBuffer && !seen.has(b)) {
      seen.add(b);
      out.push(b);
    }
  }
  return out;
}

const utf8Decoder = new TextDecoder('utf-8');

export async function defaultFetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { signal, cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al cargar ${url}`);
  }
  const ab = await res.arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * Pure request executor shared by the dedicated Web Worker and offline Node tests.
 * Decompresses gzip payloads only when bytes start with 0x1f 0x8b and returns
 * deduplicated Transferable ArrayBuffers for zero-copy postMessage transfer.
 */
export async function handleWorkerLoadRequest(
  req: Extract<WorkerRequestMessage, { type: 'load' }>,
  fetchBytes: FetchBytesFn = defaultFetchBytes,
  signal?: AbortSignal
): Promise<WorkerHandledResult> {
  try {
    const raw = await fetchBytes(req.url, signal);
    const byteLength = raw.byteLength;

    switch (req.kind) {
      case 'manifest': {
        const manifest = parseAburraManifest(utf8Decoder.decode(raw));
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'manifest', manifest, byteLength },
          transferables: [],
        };
      }
      case 'baseIndex': {
        const baseIndex = parseBaseTerrainIndex(utf8Decoder.decode(raw));
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'baseIndex', baseIndex, byteLength },
          transferables: [],
        };
      }
      case 'netIndex': {
        const netIndex = parseNetIndex(utf8Decoder.decode(raw));
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'netIndex', netIndex, byteLength },
          transferables: [],
        };
      }
      case 'tile': {
        const sourceHash = fastBytesHashHex(raw);
        const tile = await decodeTileBytes(raw);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'tile', key: req.key, tile, byteLength, sourceHash },
          transferables: [],
        };
      }
      case 'height': {
        const sourceHash = fastBytesHashHex(raw);
        const grid = await decodeHeightBytes(raw, req.samplesPerSide, req.heightBase);
        const idx = parseGridKeyXZ(req.key);
        if (idx) {
          applyCentroTerrainSmoothingToGrid(
            grid,
            ABURRA_GRID_ORIGIN_X + idx.ix * ABURRA_TILE_SIZE_M,
            ABURRA_GRID_ORIGIN_Z + idx.iz * ABURRA_TILE_SIZE_M,
            ABURRA_HEIGHT_SPACING_M
          );
        }
        const transferables = collectUniqueBuffers([grid.heightsDm.buffer, grid.heightsY.buffer]);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'height', key: req.key, grid, byteLength, sourceHash },
          transferables,
        };
      }
      case 'dtmDrop': {
        const sourceHash = fastBytesHashHex(raw);
        const dropsCm = await decodeDropBytes(raw, req.samplesPerSide);
        const transferables = collectUniqueBuffers([dropsCm.buffer]);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'dtmDrop', key: req.key, dropsCm, byteLength, sourceHash },
          transferables,
        };
      }
      case 'base': {
        const grid = await decodeHeightBytes(raw, req.samplesPerSide, req.heightBase);
        const idx = parseGridKeyXZ(req.key);
        if (idx) {
          applyCentroTerrainSmoothingToGrid(
            grid,
            ABURRA_GRID_ORIGIN_X + idx.ix * ABURRA_BASE_TILE_SIZE_M,
            ABURRA_GRID_ORIGIN_Z + idx.iz * ABURRA_BASE_TILE_SIZE_M,
            ABURRA_BASE_SPACING_M
          );
        }
        const transferables = collectUniqueBuffers([grid.heightsDm.buffer, grid.heightsY.buffer]);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'base', key: req.key, grid, byteLength },
          transferables,
        };
      }
      case 'lod': {
        const lod = await decodeLodBytes(raw);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'lod', key: req.key, lod, byteLength },
          transferables: [],
        };
      }
      case 'graph': {
        const graph = await decodeGraphBytes(raw);
        const transferables = collectUniqueBuffers([
          graph.x.buffer,
          graph.z.buffer,
          graph.y.buffer,
          graph.offsets.buffer,
          graph.neighbors.buffer,
          graph.roadClass.buffer,
          graph.oneway.buffer,
          graph.nameIdx.buffer,
        ]);
        return {
          response: { type: 'ok', requestId: req.requestId, kind: 'graph', graph, byteLength },
          transferables,
        };
      }
    }
  } catch (err) {
    const aborted =
      (signal?.aborted ?? false) ||
      (err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message)));
    const message = err instanceof Error ? err.message : String(err);
    return {
      response: {
        type: 'error',
        requestId: req.requestId,
        kind: req.kind,
        key: 'key' in req ? req.key : undefined,
        message,
        aborted,
      },
      transferables: [],
    };
  }
}

interface WorkerGlobalLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  addEventListener: (type: 'message', listener: (ev: MessageEvent<WorkerRequestMessage>) => void) => void;
}

const isDedicatedWorkerContext =
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function' &&
  typeof (self as unknown as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined';

if (isDedicatedWorkerContext) {
  const workerSelf = self as unknown as WorkerGlobalLike;
  const controllers = new Map<number, AbortController>();
  const packAwareFetchBytes = createPackAwareFetchBytes(defaultFetchBytes, {
    maxCacheBytes: 48 * 1024 * 1024,
  });

  workerSelf.addEventListener('message', (event: MessageEvent<WorkerRequestMessage>) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'cancel') {
      const controller = controllers.get(msg.requestId);
      if (controller) {
        controllers.delete(msg.requestId);
        controller.abort();
      }
      return;
    }

    const controller = new AbortController();
    controllers.set(msg.requestId, controller);

    void handleWorkerLoadRequest(msg, packAwareFetchBytes, controller.signal).then((result) => {
      controllers.delete(msg.requestId);
      workerSelf.postMessage(result.response, result.transferables);
    });
  });
}
