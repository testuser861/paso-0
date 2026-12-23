import type { NeighborHeightGrids, NeighborTileData } from './aburraGeometry';
import {
  cloneSerializableBundle,
  collectBundleTransferables,
  decodeGeometryBundleFromCache,
  encodeGeometryBundleForCache,
  isEncodedGeometryBundle,
  type CachedGeometryPayload,
  type EncodedGeometryBundle,
  type SerializableTileBundle,
} from './geometryCache';
import {
  handleGeometryBuildRequest,
  type GeometryWorkerRequest,
  type GeometryWorkerResponse,
} from './geometryWorker';
import type { AburraManifest, DecodedGraphBin, DecodedHeightGrid, TileData } from './types';

export interface GeometryBuildTaskInput {
  tileKey: string;
  ring: 'near' | 'mid';
  tile: TileData;
  grid: DecodedHeightGrid;
  neighbors: NeighborHeightGrids;
  neighborTiles?: NeighborTileData;
  tileSize: number;
  heightSpacing: number;
  /** Lower number = higher priority (near < mid). */
  priority: number;
}

export interface GeometryBuildTaskResult {
  tileKey: string;
  ring: 'near' | 'mid';
  bundle: SerializableTileBundle;
  byteLength: number;
  buildMs: number;
  fromWorker: boolean;
}

export interface GeometryWorkerPoolStats {
  workerCount: number;
  usingWorkers: boolean;
  queuedCount: number;
  inFlightCount: number;
  completedCount: number;
  totalWorkerBuildMs: number;
}

export interface GeometryWorkerPoolOptions {
  /** Override worker count (defaults to clamp(hardwareConcurrency - 1, 1, 4)). */
  workerCount?: number;
  /** Disable spawning real Web Workers (used by headless tests). */
  disableWorkers?: boolean;
  /** Optional custom handler replacing worker execution (for simulated delay tests). */
  customBuildHandler?: (
    req: Extract<GeometryWorkerRequest, { type: 'build' }>,
    graph: DecodedGraphBin | null
  ) => Promise<GeometryWorkerResponse> | GeometryWorkerResponse;
}

export function computeGeometryWorkerCount(hardwareConcurrency?: number): number {
  const hc =
    typeof hardwareConcurrency === 'number' && Number.isFinite(hardwareConcurrency)
      ? hardwareConcurrency
      : typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 2;
  const n = Math.floor(hc) - 1;
  return Math.max(1, Math.min(4, n));
}

function cloneGraphForWorker(graph: DecodedGraphBin): {
  graph: DecodedGraphBin;
  transfer: ArrayBuffer[];
} {
  const x = new Float32Array(graph.x);
  const y = new Float32Array(graph.y);
  const z = new Float32Array(graph.z);
  const offsets = new Int32Array(graph.offsets);
  const neighbors = new Int32Array(graph.neighbors);
  const roadClass = new Uint8Array(graph.roadClass);
  const oneway = new Uint8Array(graph.oneway);
  const nameIdx = new Int32Array(graph.nameIdx);
  const names = graph.names.slice();
  return {
    graph: {
      nodeCount: graph.nodeCount,
      edgeCount: graph.edgeCount,
      x,
      y,
      z,
      offsets,
      neighbors,
      roadClass,
      oneway,
      nameIdx,
      names,
    },
    transfer: [
      x.buffer,
      y.buffer,
      z.buffer,
      offsets.buffer,
      neighbors.buffer,
      roadClass.buffer,
      oneway.buffer,
      nameIdx.buffer,
    ],
  };
}

function cloneHeightGridForTransfer(grid: DecodedHeightGrid): {
  grid: DecodedHeightGrid;
  transfer: ArrayBuffer[];
} {
  const heightsDm = new Int16Array(grid.heightsDm);
  const heightsY = new Float32Array(grid.heightsY);
  return {
    grid: {
      samplesPerSide: grid.samplesPerSide,
      heightBase: grid.heightBase,
      heightsDm,
      heightsY,
      minGameY: grid.minGameY,
      maxGameY: grid.maxGameY,
    },
    transfer: [heightsDm.buffer, heightsY.buffer],
  };
}

function cloneNeighborsForTransfer(neighbors: NeighborHeightGrids): {
  neighbors: NeighborHeightGrids;
  transfer: ArrayBuffer[];
} {
  const out: NeighborHeightGrids = {};
  const transfer: ArrayBuffer[] = [];
  if (neighbors.north) {
    const c = cloneHeightGridForTransfer(neighbors.north);
    out.north = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.south) {
    const c = cloneHeightGridForTransfer(neighbors.south);
    out.south = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.west) {
    const c = cloneHeightGridForTransfer(neighbors.west);
    out.west = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.east) {
    const c = cloneHeightGridForTransfer(neighbors.east);
    out.east = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.nw) {
    const c = cloneHeightGridForTransfer(neighbors.nw);
    out.nw = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.ne) {
    const c = cloneHeightGridForTransfer(neighbors.ne);
    out.ne = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.sw) {
    const c = cloneHeightGridForTransfer(neighbors.sw);
    out.sw = c.grid;
    transfer.push(...c.transfer);
  }
  if (neighbors.se) {
    const c = cloneHeightGridForTransfer(neighbors.se);
    out.se = c.grid;
    transfer.push(...c.transfer);
  }
  return { neighbors: out, transfer };
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  graphSent: boolean;
  manifestSent: boolean;
  activeRequestId: number | null;
}

interface QueuedTask {
  requestId: number;
  input: GeometryBuildTaskInput;
  resolve: (result: GeometryBuildTaskResult) => void;
  reject: (err: Error) => void;
  cancelled: boolean;
}

interface PendingCodecTask {
  kind: 'encode' | 'decode';
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
}

function createGeometryWorkerSafe(): Worker | null {
  if (typeof Worker !== 'function') return null;
  try {
    return new Worker(new URL('./geometryWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

/**
 * Priority pool of N = clamp(hardwareConcurrency - 1, 1, 4) geometry workers.
 * Each worker receives `graph.bin` once; tile builds return zero-copy transferable ArrayBuffers.
 * Also performs cache quantization + gzip compression/decompression off the main thread.
 */
export class GeometryWorkerPool {
  private readonly targetWorkerCount: number;
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: QueuedTask[] = [];
  private readonly inFlight = new Map<number, QueuedTask>();
  private readonly pendingCodec = new Map<number, PendingCodecTask>();
  private readonly customBuildHandler?: GeometryWorkerPoolOptions['customBuildHandler'];

  private graph: DecodedGraphBin | null = null;
  private graphUrl: string | null = null;
  private manifestBaseUrl: string | null = null;
  private manifest: AburraManifest | null = null;
  private nextRequestId = 1;
  private completedCount = 0;
  private totalWorkerBuildMs = 0;
  private disposed = false;
  private inlineBusy = false;
  private codecRrIndex = 0;

  constructor(options: GeometryWorkerPoolOptions = {}) {
    this.targetWorkerCount = Math.max(
      1,
      Math.min(4, options.workerCount ?? computeGeometryWorkerCount())
    );
    this.customBuildHandler = options.customBuildHandler;

    if (!options.disableWorkers && !options.customBuildHandler) {
      for (let i = 0; i < this.targetWorkerCount; i++) {
        const w = createGeometryWorkerSafe();
        if (!w) break;
        const slot: WorkerSlot = {
          worker: w,
          busy: false,
          graphSent: false,
          manifestSent: false,
          activeRequestId: null,
        };
        w.addEventListener('message', (ev: MessageEvent<GeometryWorkerResponse>) => {
          this.handleWorkerMessage(slot, ev.data);
        });
        const failSlot = () => {
          this.handleSlotFailure(slot);
        };
        w.addEventListener('error', failSlot);
        w.addEventListener('messageerror', failSlot);
        this.slots.push(slot);
      }
    }
  }

  get usingWorkers(): boolean {
    return this.slots.length > 0;
  }

  /** Passes decoded `graph.bin` once to every worker using copied transferable slices. */
  setGraph(graph: DecodedGraphBin | null): void {
    this.graph = graph;
    this.graphUrl = null;
    if (this.disposed) return;
    for (let i = 0; i < this.slots.length; i++) {
      this.sendGraphToSlot(this.slots[i]);
    }
  }

  /** Shares the map manifest & baseUrl once with every worker for off-ring bridge-group pack reads. */
  setManifest(baseUrl: string, manifest: AburraManifest | null): void {
    this.manifestBaseUrl = baseUrl;
    this.manifest = manifest;
    if (this.disposed) return;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      slot.manifestSent = Boolean(manifest);
      slot.worker.postMessage({
        type: 'initManifest',
        baseUrl,
        manifest,
      } satisfies GeometryWorkerRequest);
    }
  }

  /** Optional alternative: let each worker download and decode `graph.bin.gz` itself once. */
  setGraphUrl(url: string): void {
    this.graphUrl = url;
    if (this.disposed) return;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (!slot.graphSent && !this.graph) {
        slot.graphSent = true;
        slot.worker.postMessage({ type: 'initGraphUrl', url } satisfies GeometryWorkerRequest);
      }
    }
  }

  private sendGraphToSlot(slot: WorkerSlot): void {
    if (!this.graph) {
      slot.graphSent = false;
      slot.worker.postMessage({ type: 'initGraph', graph: null } satisfies GeometryWorkerRequest);
      return;
    }
    const { graph, transfer } = cloneGraphForWorker(this.graph);
    slot.graphSent = true;
    slot.worker.postMessage(
      { type: 'initGraph', graph } satisfies GeometryWorkerRequest,
      transfer
    );
  }

  /** Enqueues a near or mid tile build task. Returns a cancelable task handle + promise. */
  enqueue(input: GeometryBuildTaskInput): {
    requestId: number;
    promise: Promise<GeometryBuildTaskResult>;
  } {
    const requestId = this.nextRequestId++;
    const promise = new Promise<GeometryBuildTaskResult>((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('GeometryWorkerPool disposed'));
        return;
      }
      this.queue.push({ requestId, input, resolve, reject, cancelled: false });
      this.queue.sort((a, b) => a.input.priority - b.input.priority);
      this.pump();
    });
    return { requestId, promise };
  }

  /**
   * Quantizes + gzip-compresses a bundle for IndexedDB storage off the main thread when workers exist.
   * Clones before transferring so caller-owned uploaded BufferGeometries are never detached.
   */
  encodeCache(bundle: SerializableTileBundle): Promise<EncodedGeometryBundle> {
    if (this.disposed) return Promise.reject(new Error('GeometryWorkerPool disposed'));
    if (this.slots.length === 0) {
      return encodeGeometryBundleForCache(bundle);
    }
    const requestId = this.nextRequestId++;
    const slot = this.slots[this.codecRrIndex++ % this.slots.length];
    const cloned = cloneSerializableBundle(bundle);
    const transfer = collectBundleTransferables(cloned);
    return new Promise<EncodedGeometryBundle>((resolve, reject) => {
      this.pendingCodec.set(requestId, {
        kind: 'encode',
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      try {
        slot.worker.postMessage(
          { type: 'encodeCache', requestId, bundle: cloned } satisfies GeometryWorkerRequest,
          transfer
        );
      } catch (err) {
        this.pendingCodec.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Decompresses + dequantizes a cached bundle off the main thread when workers exist.
   */
  decodeCache(payload: CachedGeometryPayload): Promise<SerializableTileBundle> {
    if (this.disposed) return Promise.reject(new Error('GeometryWorkerPool disposed'));
    if (!isEncodedGeometryBundle(payload)) {
      return Promise.resolve(payload);
    }
    if (this.slots.length === 0) {
      return decodeGeometryBundleFromCache(payload);
    }
    const requestId = this.nextRequestId++;
    const slot = this.slots[this.codecRrIndex++ % this.slots.length];
    const copyBuf = payload.payload.slice(0);
    const transferPayload: EncodedGeometryBundle = {
      ...payload,
      payload: copyBuf,
    };
    return new Promise<SerializableTileBundle>((resolve, reject) => {
      this.pendingCodec.set(requestId, {
        kind: 'decode',
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      try {
        slot.worker.postMessage(
          { type: 'decodeCache', requestId, payload: transferPayload } satisfies GeometryWorkerRequest,
          [copyBuf]
        );
      } catch (err) {
        this.pendingCodec.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  cancel(requestId: number): void {
    for (let i = 0; i < this.queue.length; i++) {
      if (this.queue[i].requestId === requestId) {
        const task = this.queue.splice(i, 1)[0];
        task.cancelled = true;
        task.reject(new Error('Cancelled'));
        return;
      }
    }
    const inf = this.inFlight.get(requestId);
    if (inf) {
      inf.cancelled = true;
      for (let i = 0; i < this.slots.length; i++) {
        if (this.slots[i].activeRequestId === requestId) {
          this.slots[i].worker.postMessage({
            type: 'cancel',
            requestId,
          } satisfies GeometryWorkerRequest);
          break;
        }
      }
    }
  }

  private handleWorkerMessage(slot: WorkerSlot, msg: GeometryWorkerResponse | null): void {
    if (!msg || msg.type === 'graphReady') return;

    if (
      msg.type === 'encodeCacheOk' ||
      msg.type === 'encodeCacheError' ||
      msg.type === 'decodeCacheOk' ||
      msg.type === 'decodeCacheError'
    ) {
      const codec = this.pendingCodec.get(msg.requestId);
      if (!codec) return;
      this.pendingCodec.delete(msg.requestId);
      if (msg.type === 'encodeCacheOk') codec.resolve(msg.encoded);
      else if (msg.type === 'decodeCacheOk') codec.resolve(msg.bundle);
      else codec.reject(new Error(msg.message));
      return;
    }

    const reqId = msg.requestId;
    slot.busy = false;
    slot.activeRequestId = null;

    const task = this.inFlight.get(reqId);
    this.inFlight.delete(reqId);
    if (task && !task.cancelled) {
      if (msg.type === 'buildOk') {
        this.completedCount++;
        this.totalWorkerBuildMs += msg.buildMs;
        task.resolve({
          tileKey: msg.tileKey,
          ring: msg.ring,
          bundle: msg.bundle,
          byteLength: msg.byteLength,
          buildMs: msg.buildMs,
          fromWorker: true,
        });
      } else {
        task.reject(new Error(msg.message));
      }
    }
    this.pump();
  }

  private handleSlotFailure(slot: WorkerSlot): void {
    const idx = this.slots.indexOf(slot);
    if (idx >= 0) this.slots.splice(idx, 1);
    const activeId = slot.activeRequestId;
    try {
      slot.worker.terminate();
    } catch {
      // Ignore termination errors
    }
    if (activeId !== null) {
      const task = this.inFlight.get(activeId);
      this.inFlight.delete(activeId);
      if (task && !task.cancelled) {
        this.queue.unshift(task);
      }
    }
    this.pump();
  }

  private pump(): void {
    if (this.disposed || this.queue.length === 0) return;

    if (this.slots.length > 0) {
      for (let i = 0; i < this.slots.length && this.queue.length > 0; i++) {
        const slot = this.slots[i];
        if (slot.busy) continue;
        const task = this.queue.shift()!;
        if (task.cancelled) {
          task.reject(new Error('Cancelled'));
          i--;
          continue;
        }
        if (!slot.manifestSent && this.manifest && this.manifestBaseUrl) {
          slot.manifestSent = true;
          slot.worker.postMessage({
            type: 'initManifest',
            baseUrl: this.manifestBaseUrl,
            manifest: this.manifest,
          } satisfies GeometryWorkerRequest);
        }
        if (!slot.graphSent) {
          if (this.graph) {
            this.sendGraphToSlot(slot);
          } else if (this.graphUrl) {
            slot.graphSent = true;
            slot.worker.postMessage({
              type: 'initGraphUrl',
              url: this.graphUrl,
            } satisfies GeometryWorkerRequest);
          }
        }
        slot.busy = true;
        slot.activeRequestId = task.requestId;
        this.inFlight.set(task.requestId, task);

        const gClone = cloneHeightGridForTransfer(task.input.grid);
        const nClone = cloneNeighborsForTransfer(task.input.neighbors);
        const transfer = [...gClone.transfer, ...nClone.transfer];
        slot.worker.postMessage(
          {
            type: 'build',
            requestId: task.requestId,
            tileKey: task.input.tileKey,
            ring: task.input.ring,
            tile: task.input.tile,
            grid: gClone.grid,
            neighbors: nClone.neighbors,
            neighborTiles: task.input.neighborTiles,
            tileSize: task.input.tileSize,
            heightSpacing: task.input.heightSpacing,
          } satisfies GeometryWorkerRequest,
          transfer
        );
      }
      return;
    }

    // Inline / custom handler fallback (headless tests or browsers without Worker support)
    if (this.inlineBusy) return;
    const task = this.queue.shift()!;
    if (task.cancelled) {
      task.reject(new Error('Cancelled'));
      this.pump();
      return;
    }
    this.inlineBusy = true;
    this.inFlight.set(task.requestId, task);
    const req: Extract<GeometryWorkerRequest, { type: 'build' }> = {
      type: 'build',
      requestId: task.requestId,
      tileKey: task.input.tileKey,
      ring: task.input.ring,
      tile: task.input.tile,
      grid: task.input.grid,
      neighbors: task.input.neighbors,
      neighborTiles: task.input.neighborTiles,
      tileSize: task.input.tileSize,
      heightSpacing: task.input.heightSpacing,
    };

    const run = async () => {
      try {
        const res = this.customBuildHandler
          ? await this.customBuildHandler(req, this.graph)
          : handleGeometryBuildRequest(req, this.graph).response;
        this.inFlight.delete(task.requestId);
        if (!task.cancelled && !this.disposed) {
          if (res.type === 'buildOk') {
            this.completedCount++;
            this.totalWorkerBuildMs += res.buildMs;
            task.resolve({
              tileKey: res.tileKey,
              ring: res.ring,
              bundle: res.bundle,
              byteLength: res.byteLength,
              buildMs: res.buildMs,
              fromWorker: false,
            });
          } else if (res.type === 'buildError') {
            task.reject(new Error(res.message));
          }
        }
      } catch (err) {
        this.inFlight.delete(task.requestId);
        if (!task.cancelled && !this.disposed) {
          task.reject(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        this.inlineBusy = false;
        this.pump();
      }
    };
    void run();
  }

  getStats(): GeometryWorkerPoolStats {
    return {
      workerCount: this.slots.length > 0 ? this.slots.length : 1,
      usingWorkers: this.slots.length > 0,
      queuedCount: this.queue.length,
      inFlightCount: this.inFlight.size,
      completedCount: this.completedCount,
      totalWorkerBuildMs: this.totalWorkerBuildMs,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (let i = 0; i < this.slots.length; i++) {
      try {
        this.slots[i].worker.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
    this.slots.length = 0;
    while (this.queue.length > 0) {
      const t = this.queue.shift()!;
      t.cancelled = true;
      t.reject(new Error('Disposed'));
    }
    this.inFlight.forEach((t) => {
      t.cancelled = true;
      t.reject(new Error('Disposed'));
    });
    this.inFlight.clear();
    this.pendingCodec.forEach((c) => {
      c.reject(new Error('Disposed'));
    });
    this.pendingCodec.clear();
  }
}
