import type { NeighborHeightGrids, NeighborTileData, RoadNetworkMode } from './aburraGeometry';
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
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  type SolvedBridgeGroup,
} from './bridgeSolver';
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
  roadMode?: RoadNetworkMode;
  hasLabEdits?: boolean;
  experimental?: boolean;
}

export interface GeometryBuildTaskResult {
  tileKey: string;
  ring: 'near' | 'mid';
  bundle: SerializableTileBundle;
  byteLength: number;
  buildMs: number;
  queueWaitMs: number;
  bridgeExtraLoadMs: number;
  fromWorker: boolean;
}

export interface ActiveTaskInfo {
  state: 'queued' | 'inFlight';
  enqueuedAtMs: number;
  dispatchedAtMs: number | null;
  priority: number;
}

export interface GeometryWorkerPoolStats {
  workerCount: number;
  usingWorkers: boolean;
  queuedCount: number;
  inFlightCount: number;
  completedCount: number;
  totalWorkerBuildMs: number;
  relaunchCount: number;
  sharedBridgeGroupCount: number;
}

export interface GeometryWorkerPoolOptions {
  /** Override worker count (defaults to clamp(hardwareConcurrency - 1, 1, 4)). */
  workerCount?: number;
  /** Disable spawning real Web Workers (used by headless tests). */
  disableWorkers?: boolean;
  /** Optional custom clock for deterministic tests. */
  nowMs?: () => number;
  /** Optional injectable Worker factory (for testing hung-worker replacement & cross-worker group sharing). */
  workerFactory?: () => Worker | null;
  /** Optional custom handler replacing worker execution (for simulated delay tests). */
  customBuildHandler?: (
    req: Extract<GeometryWorkerRequest, { type: 'build' }>,
    graph: DecodedGraphBin | null
  ) => Promise<GeometryWorkerResponse> | GeometryWorkerResponse;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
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
  dispatchedAtMs: number | null;
}

interface QueuedTask {
  requestId: number;
  input: GeometryBuildTaskInput;
  resolve: (result: GeometryBuildTaskResult) => void;
  reject: (err: Error) => void;
  cancelled: boolean;
  enqueuedAtMs: number;
  dispatchedAtMs: number | null;
  attempt: number;
}

interface PendingCodecTask {
  kind: 'encode' | 'decode';
  ownerSlot?: WorkerSlot;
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
  private readonly nowMs: () => number;
  private readonly workerFactory: () => Worker | null;
  private readonly sharedBridgeGroupCache = new Map<string, SolvedBridgeGroup>();
  private readonly sharedExperimentalBridgeGroupCache = new Map<string, SolvedBridgeGroup>();

  private graph: DecodedGraphBin | null = null;
  private graphUrl: string | null = null;
  private manifestBaseUrl: string | null = null;
  private manifest: AburraManifest | null = null;
  private nextRequestId = 1;
  private completedCount = 0;
  private relaunchCount = 0;
  private totalWorkerBuildMs = 0;
  private disposed = false;
  private inlineBusy = false;
  private inlineActiveAttempt = 0;
  private codecRrIndex = 0;

  constructor(options: GeometryWorkerPoolOptions = {}) {
    this.targetWorkerCount = Math.max(
      1,
      Math.min(4, options.workerCount ?? computeGeometryWorkerCount())
    );
    this.customBuildHandler = options.customBuildHandler;
    this.nowMs = options.nowMs ?? defaultNowMs;
    this.workerFactory = options.workerFactory ?? createGeometryWorkerSafe;

    if (!options.disableWorkers && (!options.customBuildHandler || options.workerFactory)) {
      for (let i = 0; i < this.targetWorkerCount; i++) {
        const slot = this.spawnWorkerSlot();
        if (!slot) break;
        this.slots.push(slot);
      }
    }
  }

  private spawnWorkerSlot(): WorkerSlot | null {
    const w = this.workerFactory();
    if (!w) return null;
    const slot: WorkerSlot = {
      worker: w,
      busy: false,
      graphSent: false,
      manifestSent: false,
      activeRequestId: null,
      dispatchedAtMs: null,
    };
    w.addEventListener('message', (ev: MessageEvent<GeometryWorkerResponse>) => {
      this.handleWorkerMessage(slot, ev.data);
    });
    const failSlot = () => {
      this.handleSlotFailure(slot);
    };
    w.addEventListener('error', failSlot);
    w.addEventListener('messageerror', failSlot);
    return slot;
  }

  private syncNewSlotSharedState(slot: WorkerSlot): void {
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
    if (this.sharedBridgeGroupCache.size > 0) {
      slot.worker.postMessage({
        type: 'injectBridgeGroups',
        groups: Array.from(this.sharedBridgeGroupCache.values()),
      } satisfies GeometryWorkerRequest);
    }
    if (this.sharedExperimentalBridgeGroupCache.size > 0) {
      slot.worker.postMessage({
        type: 'injectBridgeGroups',
        groups: Array.from(this.sharedExperimentalBridgeGroupCache.values()),
        experimental: true,
      } satisfies GeometryWorkerRequest);
    }
  }

  private recordAndBroadcastBridgeGroups(
    sourceSlot: WorkerSlot,
    groups: SolvedBridgeGroup[],
    experimental = false
  ): void {
    if (!groups || groups.length === 0) return;
    const cache = experimental ? this.sharedExperimentalBridgeGroupCache : this.sharedBridgeGroupCache;
    const novel: SolvedBridgeGroup[] = [];
    for (let i = 0; i < groups.length; i++) {
      const sg = groups[i];
      if (!sg || !sg.groupKey) continue;
      const existing = cache.get(sg.groupKey);
      if (existing && existing.fingerprint === sg.fingerprint) {
        cache.delete(sg.groupKey);
        cache.set(sg.groupKey, existing);
        continue;
      }
      cache.delete(sg.groupKey);
      cache.set(sg.groupKey, sg);
      while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      novel.push(sg);
    }
    if (novel.length === 0) return;
    const msg: GeometryWorkerRequest = experimental
      ? { type: 'injectBridgeGroups', groups: novel, experimental: true }
      : { type: 'injectBridgeGroups', groups: novel };
    for (let i = 0; i < this.slots.length; i++) {
      const other = this.slots[i];
      if (other === sourceSlot) continue;
      try {
        other.worker.postMessage(msg);
      } catch {
        // Ignore broadcast failures for terminated slots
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
    if (this.manifest !== manifest) {
      this.sharedBridgeGroupCache.clear();
      this.sharedExperimentalBridgeGroupCache.clear();
    }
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
    const enqueuedAtMs = this.nowMs();
    const promise = new Promise<GeometryBuildTaskResult>((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('GeometryWorkerPool disposed'));
        return;
      }
      this.queue.push({
        requestId,
        input,
        resolve,
        reject,
        cancelled: false,
        enqueuedAtMs,
        dispatchedAtMs: null,
        attempt: 0,
      });
      this.sortQueue();
      this.pump();
    });
    return { requestId, promise };
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => a.input.priority - b.input.priority || a.requestId - b.requestId);
  }

  /** Reports whether a task is waiting in the queue or actively running on a worker. */
  getActiveTaskInfo(requestId: number): ActiveTaskInfo | null {
    const inf = this.inFlight.get(requestId);
    if (inf) {
      return {
        state: 'inFlight',
        enqueuedAtMs: inf.enqueuedAtMs,
        dispatchedAtMs: inf.dispatchedAtMs,
        priority: inf.input.priority,
      };
    }
    for (let i = 0; i < this.queue.length; i++) {
      const t = this.queue[i];
      if (t.requestId === requestId) {
        return {
          state: 'queued',
          enqueuedAtMs: t.enqueuedAtMs,
          dispatchedAtMs: null,
          priority: t.input.priority,
        };
      }
    }
    return null;
  }

  /** Updates priority of a queued (not yet dispatched) task without cancelling anything. */
  reprioritizeQueuedTask(requestId: number, priority: number): boolean {
    for (let i = 0; i < this.queue.length; i++) {
      const t = this.queue[i];
      if (t.requestId === requestId) {
        if (t.input.priority !== priority) {
          t.input.priority = priority;
          this.sortQueue();
        }
        return true;
      }
    }
    return false;
  }

  /**
   * Terminates a hung worker slot (no response past 30 s), spawns a fresh replacement worker,
   * restores manifest/graph/shared bridge groups, and re-enqueues its active task.
   */
  replaceHungWorker(requestId: number): boolean {
    if (this.disposed) return false;
    const inf = this.inFlight.get(requestId);
    if (!inf || inf.cancelled) return false;

    if (this.slots.length > 0) {
      const slotIdx = this.slots.findIndex((s) => s.activeRequestId === requestId);
      if (slotIdx < 0) return false;
      const deadSlot = this.slots[slotIdx];
      this.slots.splice(slotIdx, 1);
      try {
        deadSlot.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      // Reject pending codec tasks owned by the terminated slot
      const deadCodecIds: number[] = [];
      this.pendingCodec.forEach((codec, id) => {
        if (codec.ownerSlot === deadSlot) deadCodecIds.push(id);
      });
      for (let i = 0; i < deadCodecIds.length; i++) {
        const id = deadCodecIds[i];
        const codec = this.pendingCodec.get(id)!;
        this.pendingCodec.delete(id);
        codec.reject(new Error('Worker replaced after timeout'));
      }
      this.inFlight.delete(requestId);
      inf.dispatchedAtMs = null;
      inf.attempt++;
      this.queue.unshift(inf);
      this.sortQueue();

      const freshSlot = this.spawnWorkerSlot();
      if (freshSlot) {
        this.slots.push(freshSlot);
      }
      this.relaunchCount++;
      this.pump();
      return true;
    }

    // Inline / customBuildHandler fallback (headless tests)
    this.inFlight.delete(requestId);
    this.inlineActiveAttempt++;
    inf.dispatchedAtMs = null;
    inf.attempt++;
    this.inlineBusy = false;
    this.queue.unshift(inf);
    this.sortQueue();
    this.relaunchCount++;
    this.pump();
    return true;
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
        ownerSlot: slot,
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
        ownerSlot: slot,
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

    if (msg.type === 'bridgeGroupsSolved') {
      this.recordAndBroadcastBridgeGroups(slot, msg.groups, Boolean(msg.experimental));
      return;
    }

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
    // Ignore stale responses if this slot already moved on
    if (slot.activeRequestId !== reqId) return;
    slot.busy = false;
    slot.activeRequestId = null;
    slot.dispatchedAtMs = null;

    const task = this.inFlight.get(reqId);
    this.inFlight.delete(reqId);
    if (task && !task.cancelled) {
      if (msg.type === 'buildOk') {
        const queueWaitMs =
          task.dispatchedAtMs !== null ? Math.max(0, task.dispatchedAtMs - task.enqueuedAtMs) : 0;
        this.completedCount++;
        this.totalWorkerBuildMs += msg.buildMs;
        task.resolve({
          tileKey: msg.tileKey,
          ring: msg.ring,
          bundle: msg.bundle,
          byteLength: msg.byteLength,
          buildMs: msg.buildMs,
          queueWaitMs,
          bridgeExtraLoadMs: msg.bridgeExtraLoadMs ?? 0,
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
    if (idx < 0) return;
    this.slots.splice(idx, 1);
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
        task.dispatchedAtMs = null;
        this.queue.unshift(task);
        this.sortQueue();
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
        this.syncNewSlotSharedState(slot);
        const dispatchNow = this.nowMs();
        slot.busy = true;
        slot.activeRequestId = task.requestId;
        slot.dispatchedAtMs = dispatchNow;
        task.dispatchedAtMs = dispatchNow;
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
            roadMode: task.input.roadMode,
            hasLabEdits: task.input.hasLabEdits,
            experimental: task.input.experimental,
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
    const dispatchNow = this.nowMs();
    const attemptToken = task.attempt;
    const globalAttemptToken = this.inlineActiveAttempt;
    task.dispatchedAtMs = dispatchNow;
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
      roadMode: task.input.roadMode,
      hasLabEdits: task.input.hasLabEdits,
      experimental: task.input.experimental,
    };

    const run = async () => {
      try {
        const res = this.customBuildHandler
          ? await this.customBuildHandler(req, this.graph)
          : handleGeometryBuildRequest(req, this.graph).response;
        if (task.attempt !== attemptToken || this.inlineActiveAttempt !== globalAttemptToken) {
          return;
        }
        this.inFlight.delete(task.requestId);
        if (!task.cancelled && !this.disposed) {
          if (res.type === 'buildOk') {
            const queueWaitMs =
              task.dispatchedAtMs !== null
                ? Math.max(0, task.dispatchedAtMs - task.enqueuedAtMs)
                : 0;
            this.completedCount++;
            this.totalWorkerBuildMs += res.buildMs;
            task.resolve({
              tileKey: res.tileKey,
              ring: res.ring,
              bundle: res.bundle,
              byteLength: res.byteLength,
              buildMs: res.buildMs,
              queueWaitMs,
              bridgeExtraLoadMs: res.bridgeExtraLoadMs ?? 0,
              fromWorker: false,
            });
          } else if (res.type === 'buildError') {
            task.reject(new Error(res.message));
          }
        }
      } catch (err) {
        if (task.attempt !== attemptToken || this.inlineActiveAttempt !== globalAttemptToken) {
          return;
        }
        this.inFlight.delete(task.requestId);
        if (!task.cancelled && !this.disposed) {
          task.reject(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (this.inlineActiveAttempt === globalAttemptToken) {
          this.inlineBusy = false;
          this.pump();
        }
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
      relaunchCount: this.relaunchCount,
      sharedBridgeGroupCount: this.sharedBridgeGroupCache.size,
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
