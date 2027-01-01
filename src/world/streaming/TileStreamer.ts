import type { GraphicsPreset } from '../../game/graphicsSettings';
import { applyDropToHeightGrid, resolveSectorNameFromTile, sampleHeightGridBilinear } from './aburraReaders';
import { createPackAwareFetchBytes } from './mapPacks';
import { defaultFetchBytes, handleWorkerLoadRequest, type FetchBytesFn } from './tileWorker';
import {
  generateProceduralTileData,
  isOuterMountainRingTile,
  MOUNTAIN_PLAYABLE_EXTEND_TILES,
  MOUNTAIN_RING_TILES,
  synthesizeTileHeightGrid,
  type ProceduralNeighborGrids,
  type ProceduralNeighborTiles,
} from './proceduralTileGenerator';
import type {
  AburraManifest,
  BaseTerrainIndex,
  DecodedGraphBin,
  DecodedHeightGrid,
  LodSupertileData,
  NetIndex,
  StreamingBudgets,
  SupertileRing,
  TileData,
  TileRing,
  TileStreamerStats,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from './types';

const MB = 1024 * 1024;
const SUPERTILE_TILES = 4;

export function getStreamingBudgets(preset: GraphicsPreset): StreamingBudgets {
  switch (preset) {
    case 'low':
      return {
        preset: 'low',
        nearTileRadius: 1,
        nearRadiusM: 750,
        midRadiusM: 1000,
        farRadiusM: 5000,
        hysteresisM: 250,
        maxCacheBytes: 96 * MB,
        maxConcurrentRequests: 3,
        walkLookaheadSec: 2.0,
        walkMaxLookaheadM: 200,
        vehicleLookaheadSec: 4.5,
        vehicleMaxLookaheadM: 650,
      };
    case 'high':
      return {
        preset: 'high',
        nearTileRadius: 1,
        nearRadiusM: 750,
        midRadiusM: 2000,
        farRadiusM: 9000,
        hysteresisM: 250,
        maxCacheBytes: 512 * MB,
        maxConcurrentRequests: 6,
        walkLookaheadSec: 2.5,
        walkMaxLookaheadM: 260,
        vehicleLookaheadSec: 6.5,
        vehicleMaxLookaheadM: 950,
      };
    case 'ultra':
      return {
        preset: 'ultra',
        nearTileRadius: 1,
        nearRadiusM: 750,
        midRadiusM: 2500,
        farRadiusM: 10000,
        hysteresisM: 250,
        maxCacheBytes: 768 * MB,
        maxConcurrentRequests: 8,
        walkLookaheadSec: 3.0,
        walkMaxLookaheadM: 300,
        vehicleLookaheadSec: 7.0,
        vehicleMaxLookaheadM: 1100,
      };
    case 'medium':
    case 'custom':
    default:
      return {
        preset,
        nearTileRadius: 1,
        nearRadiusM: 750,
        midRadiusM: 1500,
        farRadiusM: 8000,
        hysteresisM: 250,
        maxCacheBytes: 256 * MB,
        maxConcurrentRequests: 4,
        walkLookaheadSec: 2.5,
        walkMaxLookaheadM: 250,
        vehicleLookaheadSec: 6.0,
        vehicleMaxLookaheadM: 900,
      };
  }
}

export interface TileStreamerCallbacks {
  onTileRingChange?: (key: string, nextRing: TileRing, prevRing: TileRing) => void;
  onSupertileRingChange?: (key: string, nextRing: SupertileRing, prevRing: SupertileRing) => void;
  onTileLoaded?: (key: string, tile: TileData) => void;
  onHeightLoaded?: (key: string, grid: DecodedHeightGrid) => void;
  onBaseLoaded?: (key: string, grid: DecodedHeightGrid) => void;
  onLodLoaded?: (key: string, lod: LodSupertileData) => void;
  onTileEvicted?: (key: string) => void;
  onSupertileEvicted?: (key: string) => void;
  onError?: (resource: string, message: string) => void;
}

export interface TileStreamerOptions {
  baseUrl?: string;
  preset?: GraphicsPreset;
  budgets?: Partial<StreamingBudgets>;
  callbacks?: TileStreamerCallbacks;
  /**
   * Optional custom byte fetcher (used by offline tests with fixture files on disk).
   * When omitted in a browser with Worker support, requests run inside tileWorker.ts.
   */
  fetchBytes?: FetchBytesFn;
  /** Force inline execution via handleWorkerLoadRequest instead of spawning a Web Worker. */
  disableWorker?: boolean;
  /** Whether to prefer Phase 1 DTM grids (d_) when net/index.json is present. Defaults to true. */
  useDtm?: boolean;
  /**
   * When true, fills all empty/unbaked slots inside the manifest rectangle (`cols x rows`)
   * with deterministically generated procedural tiles and upsampled base elevation.
   * Defaults to false to preserve legacy unbaked-gap behavior in unit tests.
   */
  fillEmptyTiles?: boolean;
  /** Optional clock override for deterministic tests. */
  nowMs?: () => number;
}

interface CacheEntry<T> {
  key: string;
  value: T;
  bytes: number;
  lastAccessSeq: number;
}

interface TileStateRecord {
  key: string;
  ix: number;
  iz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ring: TileRing;
  lastPriority: number;
  synthetic?: boolean;
}

interface SupertileStateRecord {
  key: string;
  sx: number;
  sz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ring: SupertileRing;
  hasLod: boolean;
  hasBase: boolean;
  lastPriority: number;
}

interface PendingTask {
  taskKey: string; // e.g. "tile:12_65", "height:12_65", "lod:3_16", "base:3_16"
  resourceKind: 'tile' | 'height' | 'lod' | 'base';
  key: string;
  priority: number;
  request: Extract<WorkerRequestMessage, { type: 'load' }>;
}

interface InFlightRequest {
  requestId: number;
  taskKey: string;
  resourceKind: PendingTask['resourceKind'] | 'manifest' | 'baseIndex' | 'netIndex' | 'graph';
  key?: string;
  controller?: AbortController;
  promise?: Promise<void>;
}

function pointToBoxDistSq(px: number, pz: number, minX: number, maxX: number, minZ: number, maxZ: number): number {
  const cx = px < minX ? minX : px > maxX ? maxX : px;
  const cz = pz < minZ ? minZ : pz > maxZ ? maxZ : pz;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

function tileKeyOf(ix: number, iz: number): string {
  return `${ix}_${iz}`;
}

function estimateTilePayloadBytes(tile: TileData, rawGzBytes: number): number {
  // Decoded JS object graph expands gzipped JSON roughly 5x-8x; floor at rawGzBytes*4 for honest budgeting.
  const structuralEstimate =
    tile.renderRoads.length * 160 +
    tile.graphEdges.length * 128 +
    tile.buildings.length * 192 +
    tile.water.length * 128 +
    tile.green.length * 128 +
    tile.rail.length * 160 +
    tile.pois.length * 96 +
    tile.boundaryGrid.cols * tile.boundaryGrid.rows * 16;
  return Math.max(rawGzBytes * 4, structuralEstimate, 4096);
}

function estimateLodPayloadBytes(lod: LodSupertileData, rawGzBytes: number): number {
  return Math.max(rawGzBytes * 4, lod.volumes.length * 64, 1024);
}

function estimateHeightGridBytes(grid: DecodedHeightGrid): number {
  return grid.heightsDm.byteLength + grid.heightsY.byteLength;
}

function stripTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function makeWorkerSafe(): Worker | null {
  if (typeof Worker !== 'function') return null;
  try {
    return new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

export class TileStreamer {
  private readonly baseUrl: string;
  private budgets: StreamingBudgets;
  private readonly callbacks: TileStreamerCallbacks;
  private readonly inlineFetchBytes: FetchBytesFn;
  private readonly nowMs: () => number;

  private worker: Worker | null = null;
  private readonly pendingWorkerResolvers = new Map<number, (msg: WorkerResponseMessage) => void>();
  private nextRequestId = 1;
  private disposed = false;

  private manifest: AburraManifest | null = null;
  private baseIndex: BaseTerrainIndex | null = null;
  private netIndex: NetIndex | null = null;
  private graph: DecodedGraphBin | null = null;
  private useDtm = true;
  private fillEmptyTiles = false;
  private baseIndexPromise: Promise<BaseTerrainIndex> | null = null;
  private readonly pendingSyntheticBaseLoads = new Map<string, Promise<DecodedHeightGrid | null>>();

  private readonly tileRecords = new Map<string, TileStateRecord>();
  private readonly supertileRecords = new Map<string, SupertileStateRecord>();
  private readonly baseFileSet = new Set<string>();
  private readonly netTileSet = new Set<string>();
  private readonly dtmFailedTiles = new Set<string>();

  // LRU caches storing decoded payloads
  private readonly tileCache = new Map<string, CacheEntry<TileData>>();
  private readonly heightCache = new Map<string, CacheEntry<DecodedHeightGrid>>();
  private readonly dsmCache = new Map<string, { grid: DecodedHeightGrid; sourceHash: string }>();
  private readonly dtmCache = new Map<string, { grid: DecodedHeightGrid; sourceHash: string }>();
  private readonly lodCache = new Map<string, CacheEntry<LodSupertileData>>();
  private readonly baseCache = new Map<string, CacheEntry<DecodedHeightGrid>>();
  private readonly tileSourceHashes = new Map<string, string>();
  private readonly heightSourceHashes = new Map<string, string>();
  private readonly tileWaiters = new Set<() => void>();

  private accessSeq = 0;
  private cacheBytes = 0;
  private evictions = 0;
  private loadCount = 0;
  private errorCount = 0;
  private lastUpdateMs = 0;

  // Ring & queue working buffers (reused across update() calls to avoid per-frame allocations)
  private readonly activeNearKeys: string[] = [];
  private readonly activeMidKeys: string[] = [];
  private readonly activeFarKeys: string[] = [];
  private readonly queue: PendingTask[] = [];
  private readonly queuedTaskKeys = new Set<string>();
  private readonly inFlightByTask = new Map<string, InFlightRequest>();
  private readonly inFlightById = new Map<number, InFlightRequest>();
  private readonly evictionCandidates: Array<{
    kind: 'tile' | 'height' | 'lod' | 'base';
    key: string;
    lastAccessSeq: number;
    bytes: number;
  }> = [];

  private lastFocusX = 0;
  private lastFocusZ = 0;
  private lastLookaheadX = 0;
  private lastLookaheadZ = 0;

  constructor(options: TileStreamerOptions = {}) {
    this.baseUrl = stripTrailingSlash(options.baseUrl ?? '/maps/aburra');
    const baseBudgets = getStreamingBudgets(options.preset ?? 'medium');
    this.budgets = options.budgets ? { ...baseBudgets, ...options.budgets } : baseBudgets;
    this.callbacks = options.callbacks ?? {};
    this.inlineFetchBytes = createPackAwareFetchBytes(options.fetchBytes ?? defaultFetchBytes, {
      maxCacheBytes: 48 * 1024 * 1024,
    });
    this.useDtm = options.useDtm ?? true;
    this.fillEmptyTiles = options.fillEmptyTiles ?? false;
    this.nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));

    if (!options.disableWorker && !options.fetchBytes) {
      this.worker = makeWorkerSafe();
      if (this.worker) {
        this.worker.addEventListener('message', (ev: MessageEvent<WorkerResponseMessage>) => {
          const msg = ev.data;
          if (!msg) return;
          const resolver = this.pendingWorkerResolvers.get(msg.requestId);
          if (resolver) {
            this.pendingWorkerResolvers.delete(msg.requestId);
            resolver(msg);
          }
        });
        const failWorker = (ev: Event) => {
          const detail =
            ev instanceof ErrorEvent && ev.message ? ev.message : 'Error en Web Worker de streaming';
          const failed = this.worker;
          this.worker = null;
          failed?.terminate();
          this.errorCount++;
          this.callbacks.onError?.('tileWorker', detail);
          for (const [reqId, resolver] of this.pendingWorkerResolvers.entries()) {
            this.pendingWorkerResolvers.delete(reqId);
            resolver({
              type: 'error',
              requestId: reqId,
              kind: 'manifest',
              message: detail,
              aborted: false,
            });
          }
        };
        this.worker.addEventListener('error', failWorker);
        this.worker.addEventListener('messageerror', failWorker);
      }
    }
  }

  setPreset(preset: GraphicsPreset, overrides?: Partial<StreamingBudgets>): void {
    const base = getStreamingBudgets(preset);
    this.budgets = overrides ? { ...base, ...overrides } : base;
    this.enforceCacheBudget();
  }

  getBudgets(): Readonly<StreamingBudgets> {
    return this.budgets;
  }

  getManifest(): AburraManifest | null {
    return this.manifest;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getBaseIndex(): BaseTerrainIndex | null {
    return this.baseIndex;
  }

  getNetIndex(): NetIndex | null {
    return this.netIndex;
  }

  isUsingDtm(): boolean {
    return this.useDtm && this.netTileSet.size > 0;
  }

  getUseDtmFlag(): boolean {
    return this.useDtm;
  }

  hasDtmForTile(key: string): boolean {
    return this.netTileSet.has(key) && !this.dtmFailedTiles.has(key);
  }

  getDtmGrid(key: string): DecodedHeightGrid | null {
    return this.dtmCache.get(key)?.grid ?? null;
  }

  getDsmGrid(key: string): DecodedHeightGrid | null {
    return this.dsmCache.get(key)?.grid ?? null;
  }

  /**
   * Switches between Phase 1 DTM (d_) and raw DSM (h_) as the active height grid.
   * Returns true if the setting changed. Caller should rebuild mounted tiles and call update().
   */
  setUseDtm(enabled: boolean): boolean {
    if (this.useDtm === enabled) return false;
    this.useDtm = enabled;
    const seq = ++this.accessSeq;

    // Cancel any in-flight height loads so the new mode wins cleanly
    this.inFlightByTask.forEach((inf) => {
      if (inf.resourceKind === 'height') {
        this.cancelRequest(inf.requestId);
      }
    });

    const keys = Array.from(this.heightCache.keys());
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const existing = this.heightCache.get(key);
      if (existing) {
        this.cacheBytes -= existing.bytes;
        this.heightCache.delete(key);
      }
      this.heightSourceHashes.delete(key);

      const wantDtm = this.shouldUseDtmForTile(key);
      const cached = wantDtm ? this.dtmCache.get(key) : this.dsmCache.get(key);
      if (cached) {
        const bytes = estimateHeightGridBytes(cached.grid);
        this.setCacheEntry(this.heightCache, key, cached.grid, bytes, seq);
        if (cached.sourceHash) {
          this.heightSourceHashes.set(key, wantDtm ? `dtm:${cached.sourceHash}` : cached.sourceHash);
        }
      }
    }
    return true;
  }

  private shouldUseDtmForTile(key: string): boolean {
    return this.useDtm && this.netTileSet.has(key) && !this.dtmFailedTiles.has(key);
  }

  getGraph(): DecodedGraphBin | null {
    return this.graph;
  }

  getActiveNearKeys(): ReadonlyArray<string> {
    return this.activeNearKeys;
  }

  getActiveMidKeys(): ReadonlyArray<string> {
    return this.activeMidKeys;
  }

  getActiveFarKeys(): ReadonlyArray<string> {
    return this.activeFarKeys;
  }

  getTile(key: string): TileData | null {
    const entry = this.tileCache.get(key);
    if (!entry) return null;
    entry.lastAccessSeq = ++this.accessSeq;
    return entry.value;
  }

  getHeightGrid(key: string): DecodedHeightGrid | null {
    const entry = this.heightCache.get(key);
    if (!entry) return null;
    entry.lastAccessSeq = ++this.accessSeq;
    return entry.value;
  }

  getBaseGrid(key: string): DecodedHeightGrid | null {
    const entry = this.baseCache.get(key);
    if (!entry) return null;
    entry.lastAccessSeq = ++this.accessSeq;
    return entry.value;
  }

  getLodSupertile(key: string): LodSupertileData | null {
    const entry = this.lodCache.get(key);
    if (!entry) return null;
    entry.lastAccessSeq = ++this.accessSeq;
    return entry.value;
  }

  /**
   * Combined content hash of the tile JSON and height grid bytes used as part of the
   * IndexedDB geometry bundle cache key.
   */
  getTileSourceHash(key: string): string {
    const th = this.tileSourceHashes.get(key) ?? '';
    const hh = this.heightSourceHashes.get(key) ?? '';
    if (!th && !hh) return '';
    return `${th}_${hh}`;
  }

  /**
   * Returns all active near tile keys plus mid tile keys whose bounding box is within
   * `midWaitRadiusM` (default 1500 m) of `(focusX, focusZ)`. Used so startup waits only
   * for visible near/close-mid zones and lets far/outer-mid continue streaming after spawn.
   */
  getSpawnRequiredKeys(
    focusX: number,
    focusZ: number,
    midWaitRadiusM = 1500
  ): { nearKeys: string[]; midKeys: string[] } {
    const nearKeys = this.activeNearKeys.slice();
    const midKeys: string[] = [];
    const maxSq = midWaitRadiusM * midWaitRadiusM;
    for (let i = 0; i < this.activeMidKeys.length; i++) {
      const key = this.activeMidKeys[i];
      const rec = this.tileRecords.get(key);
      if (!rec) continue;
      if (pointToBoxDistSq(focusX, focusZ, rec.minX, rec.maxX, rec.minZ, rec.maxZ) <= maxSq) {
        midKeys.push(key);
      }
    }
    return { nearKeys, midKeys };
  }

  getTileRing(key: string): TileRing {
    return this.tileRecords.get(key)?.ring ?? 'none';
  }

  getSupertileRing(key: string): SupertileRing {
    return this.supertileRecords.get(key)?.ring ?? 'none';
  }

  isTileBaked(ix: number, iz: number): boolean {
    if (!this.manifest) return false;
    const rec = this.tileRecords.get(tileKeyOf(ix, iz));
    return Boolean(rec && !rec.synthetic);
  }

  isTileSynthetic(ix: number, iz: number): boolean {
    if (!this.manifest) return false;
    return Boolean(this.tileRecords.get(tileKeyOf(ix, iz))?.synthetic);
  }

  isFillEmptyTilesEnabled(): boolean {
    return this.fillEmptyTiles;
  }

  isInsidePlayableArea(x: number, z: number): boolean {
    if (!this.manifest) return false;
    const m = this.manifest;
    const ix = Math.floor((x - m.gridOriginXZ.minX) / m.tileSize);
    const iz = Math.floor((z - m.gridOriginXZ.minZ) / m.tileSize);
    if (this.fillEmptyTiles) {
      const ext = MOUNTAIN_PLAYABLE_EXTEND_TILES;
      if (ix < -ext || ix >= m.cols + ext || iz < -ext || iz >= m.rows + ext) {
        return false;
      }
    }
    return this.tileRecords.has(tileKeyOf(ix, iz));
  }

  isTileReady(ix: number, iz: number): boolean {
    const key = tileKeyOf(ix, iz);
    if (!this.tileRecords.has(key)) return false;
    return this.tileCache.has(key) && this.heightCache.has(key);
  }

  isPositionReady(x: number, z: number): boolean {
    if (!this.manifest) return false;
    const ix = Math.floor((x - this.manifest.gridOriginXZ.minX) / this.manifest.tileSize);
    const iz = Math.floor((z - this.manifest.gridOriginXZ.minZ) / this.manifest.tileSize);
    return this.isTileReady(ix, iz);
  }

  /**
   * Samples game Y elevation (altitude - heightBase) at world (x, z).
   * Priority: loaded fine 4 m tile height grid -> loaded 20 m base supertile -> null.
   */
  heightAt(x: number, z: number): number | null {
    if (this.manifest) {
      const m = this.manifest;
      const ix = Math.floor((x - m.gridOriginXZ.minX) / m.tileSize);
      const iz = Math.floor((z - m.gridOriginXZ.minZ) / m.tileSize);
      const key = tileKeyOf(ix, iz);
      const hEntry = this.heightCache.get(key);
      if (hEntry) {
        hEntry.lastAccessSeq = ++this.accessSeq;
        const grid = hEntry.value;
        const minX = m.gridOriginXZ.minX + ix * m.tileSize;
        const minZ = m.gridOriginXZ.minZ + iz * m.tileSize;
        return sampleHeightGridBilinear(
          grid.heightsY,
          minX,
          minZ,
          grid.samplesPerSide,
          grid.samplesPerSide,
          m.heightSpacing,
          x,
          z
        );
      }
    }

    if (this.baseIndex) {
      const b = this.baseIndex;
      const sx = Math.floor((x - b.gridOriginXZ.minX) / b.tileSize);
      const sz = Math.floor((z - b.gridOriginXZ.minZ) / b.tileSize);
      const skey = tileKeyOf(sx, sz);
      const bEntry = this.baseCache.get(skey);
      if (bEntry) {
        bEntry.lastAccessSeq = ++this.accessSeq;
        const grid = bEntry.value;
        const minX = b.gridOriginXZ.minX + sx * b.tileSize;
        const minZ = b.gridOriginXZ.minZ + sz * b.tileSize;
        return sampleHeightGridBilinear(
          grid.heightsY,
          minX,
          minZ,
          grid.samplesPerSide,
          grid.samplesPerSide,
          b.spacing,
          x,
          z
        );
      }
    }

    return null;
  }

  /**
   * Returns "Barrio, Municipio" from the loaded tile's 50 m boundaryGrid,
   * or empty string if the tile is not loaded.
   */
  sectorNameAt(x: number, z: number): string {
    if (!this.manifest) return '';
    const m = this.manifest;
    const ix = Math.floor((x - m.gridOriginXZ.minX) / m.tileSize);
    const iz = Math.floor((z - m.gridOriginXZ.minZ) / m.tileSize);
    const key = tileKeyOf(ix, iz);
    const tEntry = this.tileCache.get(key);
    if (!tEntry) return '';
    tEntry.lastAccessSeq = ++this.accessSeq;
    return resolveSectorNameFromTile(
      tEntry.value,
      m.tileSize,
      m.municipalities,
      m.barrios,
      x,
      z
    );
  }

  private dispatchLoad(
    req: Extract<WorkerRequestMessage, { type: 'load' }>
  ): Promise<WorkerResponseMessage> {
    if (this.worker) {
      return new Promise<WorkerResponseMessage>((resolve) => {
        this.pendingWorkerResolvers.set(req.requestId, resolve);
        this.worker!.postMessage(req);
      });
    }
    const controller = new AbortController();
    const record = this.inFlightById.get(req.requestId);
    if (record) record.controller = controller;
    return handleWorkerLoadRequest(req, this.inlineFetchBytes, controller.signal).then((r) => r.response);
  }

  private cancelRequest(requestId: number): void {
    const inFlight = this.inFlightById.get(requestId);
    if (!inFlight) return;
    if (this.worker) {
      this.worker.postMessage({ type: 'cancel', requestId } satisfies WorkerRequestMessage);
    } else if (inFlight.controller) {
      inFlight.controller.abort();
    }
  }

  async loadManifest(): Promise<AburraManifest> {
    const reqId = this.nextRequestId++;
    const res = await this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'manifest',
      url: `${this.baseUrl}/manifest.json`,
    });
    if (res.type === 'error' || res.kind !== 'manifest') {
      throw new Error(res.type === 'error' ? res.message : 'Respuesta inesperada al cargar manifest.');
    }
    this.manifest = res.manifest;
    this.rebuildSpatialRecords();
    return res.manifest;
  }

  async loadBaseIndex(): Promise<BaseTerrainIndex> {
    if (this.baseIndex) return this.baseIndex;
    if (this.baseIndexPromise) return this.baseIndexPromise;
    const reqId = this.nextRequestId++;
    const promise = this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'baseIndex',
      url: `${this.baseUrl}/base/index.json`,
    })
      .then((res) => {
        if (res.type === 'error' || res.kind !== 'baseIndex') {
          throw new Error(res.type === 'error' ? res.message : 'Respuesta inesperada al cargar base/index.json.');
        }
        this.baseIndex = res.baseIndex;
        this.baseFileSet.clear();
        for (let i = 0; i < res.baseIndex.files.length; i++) {
          this.baseFileSet.add(res.baseIndex.files[i]);
        }
        if (this.tileRecords.size === 0) {
          this.rebuildSpatialRecords();
        } else {
          this.syncBaseSupertileRecords();
        }
        return res.baseIndex;
      })
      .catch((err) => {
        this.baseIndexPromise = null;
        throw err;
      });
    this.baseIndexPromise = promise;
    return promise;
  }

  private syncBaseSupertileRecords(): void {
    const b = this.baseIndex;
    if (!b) return;
    const stSize = b.tileSize;
    const originX = b.gridOriginXZ.minX;
    const originZ = b.gridOriginXZ.minZ;
    for (let i = 0; i < b.files.length; i++) {
      const f = b.files[i];
      const match = /^b_(\d+)_(\d+)\.bin\.gz$/.exec(f);
      if (!match) continue;
      const sx = Number(match[1]);
      const sz = Number(match[2]);
      const skey = tileKeyOf(sx, sz);
      let stRec = this.supertileRecords.get(skey);
      if (!stRec) {
        const sMinX = originX + sx * stSize;
        const sMinZ = originZ + sz * stSize;
        stRec = {
          key: skey,
          sx,
          sz,
          minX: sMinX,
          maxX: sMinX + stSize,
          minZ: sMinZ,
          maxZ: sMinZ + stSize,
          ring: 'none',
          hasLod: false,
          hasBase: true,
          lastPriority: Infinity,
        };
        this.supertileRecords.set(skey, stRec);
      } else {
        stRec.hasBase = true;
      }
    }
  }

  async loadNetIndex(): Promise<NetIndex | null> {
    const reqId = this.nextRequestId++;
    const res = await this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'netIndex',
      url: `${this.baseUrl}/net/index.json`,
    });
    if (res.type === 'error' || res.kind !== 'netIndex') {
      return null;
    }
    this.netIndex = res.netIndex;
    this.netTileSet.clear();
    this.dtmFailedTiles.clear();
    for (let i = 0; i < res.netIndex.tiles.length; i++) {
      this.netTileSet.add(res.netIndex.tiles[i]);
    }
    return res.netIndex;
  }

  /**
   * Loads the raw DSM (h_) height grid for a tile, bypassing the active DTM preference.
   * Useful for road inspection and auditing comparisons.
   */
  async loadDsmGrid(key: string): Promise<DecodedHeightGrid | null> {
    const cached = this.dsmCache.get(key);
    if (cached) return cached.grid;
    if (!this.manifest) return null;
    const samplesPerSide = Math.round(this.manifest.tileSize / this.manifest.heightSpacing) + 1;
    const reqId = this.nextRequestId++;
    const res = await this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'height',
      key,
      url: `${this.baseUrl}/tiles/h_${key}.bin.gz`,
      samplesPerSide,
      heightBase: this.manifest.heightBase,
    });
    if (res.type === 'error' || res.kind !== 'height') return null;
    this.dsmCache.set(key, { grid: res.grid, sourceHash: res.sourceHash ?? '' });
    return res.grid;
  }

  /**
   * Loads the Phase 1 DTM grid for a tile by combining raw DSM (h_) with the Uint16
   * drop grid (b_) from net/n_{sx}_{sz}.bin: DTM = h_ - b_ / 100.
   */
  async loadDtmGrid(key: string): Promise<DecodedHeightGrid | null> {
    const cached = this.dtmCache.get(key);
    if (cached) return cached.grid;
    if (!this.manifest || !this.netIndex || !this.netTileSet.has(key)) return null;
    const dsmGrid = await this.loadDsmGrid(key);
    if (!dsmGrid) return null;
    const samplesPerSide = Math.round(this.manifest.tileSize / this.manifest.heightSpacing) + 1;
    const reqId = this.nextRequestId++;
    const res = await this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'dtmDrop',
      key,
      url: `${this.baseUrl}/net/b_${key}`,
      samplesPerSide,
    });
    if (res.type === 'error' || res.kind !== 'dtmDrop') return null;
    const dtmGrid = applyDropToHeightGrid(dsmGrid, res.dropsCm);
    const dsmHash = this.dsmCache.get(key)?.sourceHash ?? '';
    const combinedHash = `${dsmHash}:${res.sourceHash ?? ''}`;
    this.dtmCache.set(key, { grid: dtmGrid, sourceHash: combinedHash });
    return dtmGrid;
  }

  async loadGraph(): Promise<DecodedGraphBin> {
    const reqId = this.nextRequestId++;
    const res = await this.dispatchLoad({
      type: 'load',
      requestId: reqId,
      kind: 'graph',
      url: `${this.baseUrl}/graph.bin.gz`,
    });
    if (res.type === 'error' || res.kind !== 'graph') {
      throw new Error(res.type === 'error' ? res.message : 'Respuesta inesperada al cargar graph.bin.gz.');
    }
    this.graph = res.graph;
    return res.graph;
  }

  /**
   * Initializes manifest, base terrain index, optional Phase 1 net/index.json, and global CSR road graph.
   * Returns once metadata is ready to stream tiles via update().
   */
  async init(options?: { loadGraph?: boolean; loadBaseIndex?: boolean; loadNetIndex?: boolean }): Promise<void> {
    const manifest = await this.loadManifest();
    const tasks: Promise<unknown>[] = [];
    if (options?.loadBaseIndex !== false) {
      tasks.push(
        this.loadBaseIndex().catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.errorCount++;
          this.callbacks.onError?.('base/index.json', msg);
        })
      );
    }
    if (options?.loadNetIndex !== false) {
      // Optional Phase 1 DTM index: silently ignored when absent.
      tasks.push(this.loadNetIndex().catch(() => null));
    }
    if (options?.loadGraph !== false && Object.keys(manifest.tiles).length > 0) {
      tasks.push(
        this.loadGraph().catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.errorCount++;
          this.callbacks.onError?.('graph.bin.gz', msg);
        })
      );
    }
    await Promise.all(tasks);
  }

  private rebuildSpatialRecords(): void {
    this.tileRecords.clear();
    this.supertileRecords.clear();

    const m = this.manifest;
    if (m) {
      const tileSize = m.tileSize;
      const originX = m.gridOriginXZ.minX;
      const originZ = m.gridOriginXZ.minZ;
      const stSize = tileSize * SUPERTILE_TILES;

      for (const key in m.tiles) {
        const parts = key.split('_');
        const ix = Number(parts[0]);
        const iz = Number(parts[1]);
        if (!Number.isFinite(ix) || !Number.isFinite(iz)) continue;
        const minX = originX + ix * tileSize;
        const minZ = originZ + iz * tileSize;
        this.tileRecords.set(key, {
          key,
          ix,
          iz,
          minX,
          maxX: minX + tileSize,
          minZ,
          maxZ: minZ + tileSize,
          ring: 'none',
          lastPriority: Infinity,
        });

        const sx = Math.floor(ix / SUPERTILE_TILES);
        const sz = Math.floor(iz / SUPERTILE_TILES);
        const skey = tileKeyOf(sx, sz);
        let stRec = this.supertileRecords.get(skey);
        if (!stRec) {
          const sMinX = originX + sx * stSize;
          const sMinZ = originZ + sz * stSize;
          stRec = {
            key: skey,
            sx,
            sz,
            minX: sMinX,
            maxX: sMinX + stSize,
            minZ: sMinZ,
            maxZ: sMinZ + stSize,
            ring: 'none',
            hasLod: true,
            hasBase: this.baseFileSet.has(`b_${skey}.bin.gz`),
            lastPriority: Infinity,
          };
          this.supertileRecords.set(skey, stRec);
        } else {
          stRec.hasLod = true;
        }
      }

      if (this.fillEmptyTiles) {
        const minIx = -MOUNTAIN_RING_TILES;
        const maxIx = m.cols + MOUNTAIN_RING_TILES;
        const minIz = -MOUNTAIN_RING_TILES;
        const maxIz = m.rows + MOUNTAIN_RING_TILES;
        for (let iz = minIz; iz < maxIz; iz++) {
          for (let ix = minIx; ix < maxIx; ix++) {
            const key = tileKeyOf(ix, iz);
            if (this.tileRecords.has(key)) continue;
            const minX = originX + ix * tileSize;
            const minZ = originZ + iz * tileSize;
            this.tileRecords.set(key, {
              key,
              ix,
              iz,
              minX,
              maxX: minX + tileSize,
              minZ,
              maxZ: minZ + tileSize,
              ring: 'none',
              lastPriority: Infinity,
              synthetic: true,
            });
            const sx = Math.floor(ix / SUPERTILE_TILES);
            const sz = Math.floor(iz / SUPERTILE_TILES);
            const skey = tileKeyOf(sx, sz);
            if (!this.supertileRecords.has(skey)) {
              const sMinX = originX + sx * stSize;
              const sMinZ = originZ + sz * stSize;
              this.supertileRecords.set(skey, {
                key: skey,
                sx,
                sz,
                minX: sMinX,
                maxX: sMinX + stSize,
                minZ: sMinZ,
                maxZ: sMinZ + stSize,
                ring: 'none',
                hasLod: false,
                hasBase: this.baseFileSet.has(`b_${skey}.bin.gz`),
                lastPriority: Infinity,
              });
            }
          }
        }
      }
    }

    const b = this.baseIndex;
    if (b) {
      const stSize = b.tileSize;
      const originX = b.gridOriginXZ.minX;
      const originZ = b.gridOriginXZ.minZ;
      for (let i = 0; i < b.files.length; i++) {
        const f = b.files[i];
        const match = /^b_(\d+)_(\d+)\.bin\.gz$/.exec(f);
        if (!match) continue;
        const sx = Number(match[1]);
        const sz = Number(match[2]);
        const skey = tileKeyOf(sx, sz);
        let stRec = this.supertileRecords.get(skey);
        if (!stRec) {
          const sMinX = originX + sx * stSize;
          const sMinZ = originZ + sz * stSize;
          stRec = {
            key: skey,
            sx,
            sz,
            minX: sMinX,
            maxX: sMinX + stSize,
            minZ: sMinZ,
            maxZ: sMinZ + stSize,
            ring: 'none',
            hasLod: false,
            hasBase: true,
            lastPriority: Infinity,
          };
          this.supertileRecords.set(skey, stRec);
        } else {
          stRec.hasBase = true;
        }
      }
    }
  }

  /**
   * Computes desired rings (near / mid / far) with hysteresis and velocity lookahead,
   * schedules prioritized loads within maxConcurrentRequests, and enforces LRU memory budget.
   */
  update(
    focusX: number,
    focusZ: number,
    velX = 0,
    velZ = 0,
    inVehicle = false
  ): void {
    if (this.disposed) return;
    const t0 = this.nowMs();
    this.lastFocusX = focusX;
    this.lastFocusZ = focusZ;

    const b = this.budgets;
    const speed = Math.hypot(velX, velZ);
    let lookX = focusX;
    let lookZ = focusZ;
    if (speed > 1.0) {
      const horizon = inVehicle ? b.vehicleLookaheadSec : b.walkLookaheadSec;
      const maxShift = inVehicle ? b.vehicleMaxLookaheadM : b.walkMaxLookaheadM;
      const rawDist = speed * horizon;
      const shiftDist = rawDist > maxShift ? maxShift : rawDist;
      const invSpeed = 1 / speed;
      lookX = focusX + velX * invSpeed * shiftDist;
      lookZ = focusZ + velZ * invSpeed * shiftDist;
    }
    this.lastLookaheadX = lookX;
    this.lastLookaheadZ = lookZ;

    const m = this.manifest;
    const focusIx = m ? Math.floor((focusX - m.gridOriginXZ.minX) / m.tileSize) : 0;
    const focusIz = m ? Math.floor((focusZ - m.gridOriginXZ.minZ) / m.tileSize) : 0;
    const lookIx = m ? Math.floor((lookX - m.gridOriginXZ.minX) / m.tileSize) : 0;
    const lookIz = m ? Math.floor((lookZ - m.gridOriginXZ.minZ) / m.tileSize) : 0;

    const nearLoadSq = b.nearRadiusM * b.nearRadiusM;
    const nearKeepSq = (b.nearRadiusM + b.hysteresisM) * (b.nearRadiusM + b.hysteresisM);
    const midLoadSq = b.midRadiusM * b.midRadiusM;
    const midKeepSq = (b.midRadiusM + b.hysteresisM) * (b.midRadiusM + b.hysteresisM);
    const farLoadSq = b.farRadiusM * b.farRadiusM;
    const farKeepSq = (b.farRadiusM + b.hysteresisM) * (b.farRadiusM + b.hysteresisM);

    this.activeNearKeys.length = 0;
    this.activeMidKeys.length = 0;
    this.activeFarKeys.length = 0;
    this.queue.length = 0;
    this.queuedTaskKeys.clear();

    // Update fine tile rings (near / mid / none)
    this.tileRecords.forEach((rec) => {
      const distFocusSq = pointToBoxDistSq(focusX, focusZ, rec.minX, rec.maxX, rec.minZ, rec.maxZ);
      const distLookSq =
        lookX === focusX && lookZ === focusZ
          ? distFocusSq
          : pointToBoxDistSq(lookX, lookZ, rec.minX, rec.maxX, rec.minZ, rec.maxZ);
      const minDistSq = distFocusSq < distLookSq ? distFocusSq : distLookSq;

      const chebFocus = Math.max(Math.abs(rec.ix - focusIx), Math.abs(rec.iz - focusIz));
      const chebLook = Math.max(Math.abs(rec.ix - lookIx), Math.abs(rec.iz - lookIz));
      const insideNearCheb = chebFocus <= b.nearTileRadius || (speed > 4 && chebLook <= b.nearTileRadius);

      const prevRing = rec.ring;
      let nextRing: TileRing = 'none';

      if (insideNearCheb || minDistSq <= nearLoadSq) {
        nextRing = 'near';
      } else if (prevRing === 'near' && distFocusSq <= nearKeepSq) {
        nextRing = 'near';
      } else if (minDistSq <= midLoadSq) {
        nextRing = 'mid';
      } else if ((prevRing === 'mid' || prevRing === 'near') && distFocusSq <= midKeepSq) {
        nextRing = 'mid';
      } else {
        nextRing = 'none';
      }

      if (nextRing !== prevRing) {
        rec.ring = nextRing;
        this.callbacks.onTileRingChange?.(rec.key, nextRing, prevRing);
      }

      if (nextRing === 'near') {
        this.activeNearKeys.push(rec.key);
      } else if (nextRing === 'mid') {
        this.activeMidKeys.push(rec.key);
      }

      if (nextRing !== 'none') {
        // Priority: tile under player = -10000, near tiles < 2000, lookahead slightly boosts forward tiles
        const underPlayer = rec.ix === focusIx && rec.iz === focusIz;
        const prioBase = underPlayer ? -10000 : nextRing === 'near' ? 0 : 5000;
        const effectiveDist = Math.sqrt(distFocusSq) * 0.65 + Math.sqrt(distLookSq) * 0.35;
        const priority = prioBase + effectiveDist;
        rec.lastPriority = priority;

        if (!this.heightCache.has(rec.key)) {
          this.enqueueTask('height', rec.key, priority - 50);
        }
        if (!this.tileCache.has(rec.key)) {
          this.enqueueTask('tile', rec.key, priority);
        }
      } else {
        rec.lastPriority = Infinity;
      }
    });

    // Update supertile rings (far / none) for base terrain & LOD volumes
    this.supertileRecords.forEach((rec) => {
      const distFocusSq = pointToBoxDistSq(focusX, focusZ, rec.minX, rec.maxX, rec.minZ, rec.maxZ);
      const distLookSq =
        lookX === focusX && lookZ === focusZ
          ? distFocusSq
          : pointToBoxDistSq(lookX, lookZ, rec.minX, rec.maxX, rec.minZ, rec.maxZ);
      const minDistSq = distFocusSq < distLookSq ? distFocusSq : distLookSq;

      const prevRing = rec.ring;
      let nextRing: SupertileRing = 'none';
      if (minDistSq <= farLoadSq) {
        nextRing = 'far';
      } else if (prevRing === 'far' && distFocusSq <= farKeepSq) {
        nextRing = 'far';
      } else {
        nextRing = 'none';
      }

      if (nextRing !== prevRing) {
        rec.ring = nextRing;
        this.callbacks.onSupertileRingChange?.(rec.key, nextRing, prevRing);
      }

      if (nextRing === 'far') {
        this.activeFarKeys.push(rec.key);
        const effectiveDist = Math.sqrt(distFocusSq) * 0.65 + Math.sqrt(distLookSq) * 0.35;
        const priority = 10000 + effectiveDist;
        rec.lastPriority = priority;

        if (rec.hasBase && !this.baseCache.has(rec.key)) {
          this.enqueueTask('base', rec.key, priority - 20);
        }
        if (rec.hasLod && !this.lodCache.has(rec.key)) {
          this.enqueueTask('lod', rec.key, priority + 20);
        }
      } else {
        rec.lastPriority = Infinity;
      }
    });

    // Sort queued tasks by ascending priority (lowest first)
    if (this.queue.length > 1) {
      this.queue.sort((a, c) => a.priority - c.priority);
    }

    // Cancel in-flight requests whose tile/supertile exited all active rings
    this.inFlightByTask.forEach((inf) => {
      if (inf.resourceKind === 'tile' || inf.resourceKind === 'height') {
        if (inf.key && this.tileRecords.get(inf.key)?.ring === 'none') {
          this.cancelRequest(inf.requestId);
        }
      } else if (inf.resourceKind === 'base' || inf.resourceKind === 'lod') {
        if (inf.key && this.supertileRecords.get(inf.key)?.ring === 'none') {
          this.cancelRequest(inf.requestId);
        }
      }
    });

    this.pumpQueue();
    this.enforceCacheBudget();
    this.lastUpdateMs = this.nowMs() - t0;
  }

  private enqueueTask(resourceKind: PendingTask['resourceKind'], key: string, priority: number): void {
    const taskKey = `${resourceKind}:${key}`;
    if (this.inFlightByTask.has(taskKey) || this.queuedTaskKeys.has(taskKey)) return;

    let request: Extract<WorkerRequestMessage, { type: 'load' }>;
    if (resourceKind === 'tile') {
      request = {
        type: 'load',
        requestId: 0,
        kind: 'tile',
        key,
        url: `${this.baseUrl}/tiles/t_${key}.json.gz`,
      };
    } else if (resourceKind === 'height') {
      if (!this.manifest) return;
      const samplesPerSide = Math.round(this.manifest.tileSize / this.manifest.heightSpacing) + 1;
      request = {
        type: 'load',
        requestId: 0,
        kind: 'height',
        key,
        url: `${this.baseUrl}/tiles/h_${key}.bin.gz`,
        samplesPerSide,
        heightBase: this.manifest.heightBase,
      };
    } else if (resourceKind === 'lod') {
      request = {
        type: 'load',
        requestId: 0,
        kind: 'lod',
        key,
        url: `${this.baseUrl}/lod/l_${key}.json.gz`,
      };
    } else {
      if (!this.baseIndex) return;
      request = {
        type: 'load',
        requestId: 0,
        kind: 'base',
        key,
        url: `${this.baseUrl}/base/b_${key}.bin.gz`,
        samplesPerSide: this.baseIndex.samplesPerSide,
        heightBase: this.baseIndex.heightBase,
      };
    }

    this.queuedTaskKeys.add(taskKey);
    this.queue.push({ taskKey, resourceKind, key, priority, request });
  }

  private pumpQueue(): void {
    while (
      !this.disposed &&
      this.inFlightByTask.size < this.budgets.maxConcurrentRequests &&
      this.queue.length > 0
    ) {
      const task = this.queue.shift()!;
      this.queuedTaskKeys.delete(task.taskKey);

      if (this.isTaskAlreadyCached(task)) continue;

      const requestId = this.nextRequestId++;
      task.request.requestId = requestId;

      const inFlight: InFlightRequest = {
        requestId,
        taskKey: task.taskKey,
        resourceKind: task.resourceKind,
        key: task.key,
      };
      this.inFlightByTask.set(task.taskKey, inFlight);
      this.inFlightById.set(requestId, inFlight);

      const rec =
        task.resourceKind === 'height' || task.resourceKind === 'tile'
          ? this.tileRecords.get(task.key)
          : undefined;
      if (rec?.synthetic && (task.resourceKind === 'height' || task.resourceKind === 'tile')) {
        inFlight.promise = this.runSyntheticTask(task, rec).finally(() => {
          this.inFlightByTask.delete(task.taskKey);
          this.inFlightById.delete(requestId);
          if (!this.disposed) {
            this.loadCount++;
            this.enforceCacheBudget();
            this.pumpQueue();
          }
        });
        continue;
      }

      inFlight.promise = this.dispatchLoad(task.request).then(async (res) => {
        if (this.disposed) {
          this.inFlightByTask.delete(task.taskKey);
          this.inFlightById.delete(requestId);
          return;
        }

        if (res.type === 'error') {
          this.inFlightByTask.delete(task.taskKey);
          this.inFlightById.delete(requestId);
          if (!res.aborted) {
            this.errorCount++;
            this.callbacks.onError?.(task.taskKey, res.message);
          }
          this.pumpQueue();
          return;
        }

        // When height (h_) arrives for a tile with Phase 1 DTM (b_), fetch b_ and compute DTM = h_ - b_/100.
        if (res.kind === 'height' && this.shouldUseDtmForTile(res.key) && this.manifest) {
          this.dsmCache.set(res.key, { grid: res.grid, sourceHash: res.sourceHash ?? '' });
          const dropReqId = this.nextRequestId++;
          const dropRes = await this.dispatchLoad({
            type: 'load',
            requestId: dropReqId,
            kind: 'dtmDrop',
            key: res.key,
            url: `${this.baseUrl}/net/b_${res.key}`,
            samplesPerSide: res.grid.samplesPerSide,
          });
          this.inFlightByTask.delete(task.taskKey);
          this.inFlightById.delete(requestId);
          if (this.disposed) return;

          if (dropRes.type === 'ok' && dropRes.kind === 'dtmDrop') {
            const dtmGrid = applyDropToHeightGrid(res.grid, dropRes.dropsCm);
            const combinedHash = `${res.sourceHash ?? ''}:${dropRes.sourceHash ?? ''}`;
            this.dtmCache.set(res.key, { grid: dtmGrid, sourceHash: combinedHash });
            const seq = ++this.accessSeq;
            if (this.shouldUseDtmForTile(res.key)) {
              this.setCacheEntry(this.heightCache, res.key, dtmGrid, estimateHeightGridBytes(dtmGrid), seq);
              this.heightSourceHashes.set(res.key, `dtm:${combinedHash}`);
              this.callbacks.onHeightLoaded?.(res.key, dtmGrid);
            } else {
              this.setCacheEntry(this.heightCache, res.key, res.grid, estimateHeightGridBytes(res.grid), seq);
              if (res.sourceHash) this.heightSourceHashes.set(res.key, res.sourceHash);
              this.callbacks.onHeightLoaded?.(res.key, res.grid);
            }
            this.notifyTileWaiters();
          } else {
            // Transparent fallback to raw DSM (h_) when optional b_ entry is unavailable.
            this.dtmFailedTiles.add(res.key);
            const seq = ++this.accessSeq;
            this.setCacheEntry(this.heightCache, res.key, res.grid, estimateHeightGridBytes(res.grid), seq);
            if (res.sourceHash) this.heightSourceHashes.set(res.key, res.sourceHash);
            this.callbacks.onHeightLoaded?.(res.key, res.grid);
            this.notifyTileWaiters();
          }
          this.loadCount++;
          this.enforceCacheBudget();
          this.pumpQueue();
          return;
        }

        this.inFlightByTask.delete(task.taskKey);
        this.inFlightById.delete(requestId);
        this.storeLoadedResponse(res);
        this.loadCount++;
        this.enforceCacheBudget();
        this.pumpQueue();
      });
    }
  }

  private async ensureBaseLoadedForSynthetic(skey: string): Promise<DecodedHeightGrid | null> {
    const cached = this.baseCache.get(skey);
    if (cached) {
      cached.lastAccessSeq = ++this.accessSeq;
      return cached.value;
    }
    if (!this.baseIndex && !this.disposed) {
      await this.loadBaseIndex().catch(() => null);
      if (this.disposed) return null;
      const afterIndexCached = this.baseCache.get(skey);
      if (afterIndexCached) {
        afterIndexCached.lastAccessSeq = ++this.accessSeq;
        return afterIndexCached.value;
      }
    }
    const existing = this.pendingSyntheticBaseLoads.get(skey);
    if (existing) return existing;
    if (!this.baseIndex || !this.baseFileSet.has(`b_${skey}.bin.gz`)) {
      return null;
    }
    const requestId = this.nextRequestId++;
    const p = this.dispatchLoad({
      type: 'load',
      requestId,
      kind: 'base',
      key: skey,
      url: `${this.baseUrl}/base/b_${skey}.bin.gz`,
      samplesPerSide: this.baseIndex.samplesPerSide,
      heightBase: this.baseIndex.heightBase,
    })
      .then((res) => {
        if (this.disposed) return null;
        if (res.type === 'ok' && res.kind === 'base') {
          const seq = ++this.accessSeq;
          this.setCacheEntry(this.baseCache, skey, res.grid, estimateHeightGridBytes(res.grid), seq);
          this.callbacks.onBaseLoaded?.(skey, res.grid);
          return res.grid;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        this.pendingSyntheticBaseLoads.delete(skey);
      });
    this.pendingSyntheticBaseLoads.set(skey, p);
    return p;
  }

  private getLoadedNeighborGridsForSynthetic(ix: number, iz: number): ProceduralNeighborGrids {
    const m = this.manifest;
    const isSelfOuter = m ? isOuterMountainRingTile(ix, iz, m) : false;
    const pick = (nx: number, nz: number): DecodedHeightGrid | null => {
      // Never allow an outer mountain-ring tile to pull/warp an interior core tile vertically.
      if (m && !isSelfOuter && isOuterMountainRingTile(nx, nz, m)) return null;
      return this.heightCache.get(tileKeyOf(nx, nz))?.value ?? null;
    };
    return {
      north: pick(ix, iz - 1),
      south: pick(ix, iz + 1),
      west: pick(ix - 1, iz),
      east: pick(ix + 1, iz),
    };
  }

  private sampleCoreBorderBaseY(fx: number, fz: number): number | null {
    const m = this.manifest;
    if (!m) return null;
    const cIx = Math.max(0, Math.min(m.cols - 1, Math.floor(fx)));
    const cIz = Math.max(0, Math.min(m.rows - 1, Math.floor(fz)));
    const worldX = m.gridOriginXZ.minX + fx * m.tileSize;
    const worldZ = m.gridOriginXZ.minZ + fz * m.tileSize;

    // 1. Exact fine 4 m tile height grid if already loaded at the core border
    const hEntry = this.heightCache.get(tileKeyOf(cIx, cIz));
    if (hEntry) {
      const grid = hEntry.value;
      const minX = m.gridOriginXZ.minX + cIx * m.tileSize;
      const minZ = m.gridOriginXZ.minZ + cIz * m.tileSize;
      return sampleHeightGridBilinear(
        grid.heightsY,
        minX,
        minZ,
        grid.samplesPerSide,
        grid.samplesPerSide,
        m.heightSpacing,
        worldX,
        worldZ
      );
    }

    // 2. Real 20 m base terrain supertile covering the clamped core border point
    const b = this.baseIndex;
    if (b) {
      const sx = Math.floor(cIx / SUPERTILE_TILES);
      const sz = Math.floor(cIz / SUPERTILE_TILES);
      const bEntry = this.baseCache.get(tileKeyOf(sx, sz));
      if (bEntry) {
        const grid = bEntry.value;
        const minX = b.gridOriginXZ.minX + sx * b.tileSize;
        const minZ = b.gridOriginXZ.minZ + sz * b.tileSize;
        return sampleHeightGridBilinear(
          grid.heightsY,
          minX,
          minZ,
          grid.samplesPerSide,
          grid.samplesPerSide,
          b.spacing,
          worldX,
          worldZ
        );
      }
    }
    return null;
  }

  private getLoadedNeighborTilesForSynthetic(ix: number, iz: number): ProceduralNeighborTiles {
    return {
      north: this.tileCache.get(tileKeyOf(ix, iz - 1))?.value ?? null,
      south: this.tileCache.get(tileKeyOf(ix, iz + 1))?.value ?? null,
      west: this.tileCache.get(tileKeyOf(ix - 1, iz))?.value ?? null,
      east: this.tileCache.get(tileKeyOf(ix + 1, iz))?.value ?? null,
      nw: this.tileCache.get(tileKeyOf(ix - 1, iz - 1))?.value ?? null,
      ne: this.tileCache.get(tileKeyOf(ix + 1, iz - 1))?.value ?? null,
      sw: this.tileCache.get(tileKeyOf(ix - 1, iz + 1))?.value ?? null,
      se: this.tileCache.get(tileKeyOf(ix + 1, iz + 1))?.value ?? null,
    };
  }

  private async runSyntheticTask(task: PendingTask, rec: TileStateRecord): Promise<void> {
    const manifest = this.manifest;
    if (!manifest || this.disposed) return;
    const { ix, iz, key } = rec;
    const sx = Math.floor(ix / SUPERTILE_TILES);
    const sz = Math.floor(iz / SUPERTILE_TILES);
    const skey = tileKeyOf(sx, sz);

    let grid = this.heightCache.get(key)?.value ?? null;
    if (!grid) {
      let baseGrid = await this.ensureBaseLoadedForSynthetic(skey);
      if (this.disposed) return;
      // For outer mountain-ring tiles (no own b_sx_sz supertile), preload every real
      // interior border supertile touched by this tile's clamped [ix, ix+1] × [iz, iz+1]
      // corners so outer foothills NEVER fall back to distant IDW heights at supertile
      // boundaries (e.g. fz=64 between b_9_15 and b_9_16) regardless of load order.
      if (!baseGrid && isOuterMountainRingTile(ix, iz, manifest)) {
        const minCIx = Math.max(0, Math.min(manifest.cols - 1, ix));
        const maxCIx = Math.max(0, Math.min(manifest.cols - 1, ix + 1));
        const minCIz = Math.max(0, Math.min(manifest.rows - 1, iz));
        const maxCIz = Math.max(0, Math.min(manifest.rows - 1, iz + 1));
        const minSx = Math.floor(minCIx / SUPERTILE_TILES);
        const maxSx = Math.floor(maxCIx / SUPERTILE_TILES);
        const minSz = Math.floor(minCIz / SUPERTILE_TILES);
        const maxSz = Math.floor(maxCIz / SUPERTILE_TILES);
        const preloads: Promise<DecodedHeightGrid | null>[] = [];
        for (let asz = minSz; asz <= maxSz; asz++) {
          for (let asx = minSx; asx <= maxSx; asx++) {
            const anchorSkey = tileKeyOf(asx, asz);
            if (anchorSkey !== skey) {
              preloads.push(this.ensureBaseLoadedForSynthetic(anchorSkey));
            }
          }
        }
        if (preloads.length > 0) {
          await Promise.all(preloads);
          if (this.disposed) return;
        }
      }
      grid = synthesizeTileHeightGrid(
        ix,
        iz,
        manifest,
        baseGrid,
        this.getLoadedNeighborGridsForSynthetic(ix, iz),
        (fx, fz) => this.sampleCoreBorderBaseY(fx, fz)
      );
      if (!this.heightCache.has(key)) {
        const seq = ++this.accessSeq;
        this.setCacheEntry(this.heightCache, key, grid, estimateHeightGridBytes(grid), seq);
        this.heightSourceHashes.set(key, `synth:v6:${key}`);
        this.callbacks.onHeightLoaded?.(key, grid);
        this.notifyTileWaiters();
      } else {
        grid = this.heightCache.get(key)!.value;
      }
    }

    if (task.resourceKind === 'tile' && !this.tileCache.has(key) && !this.disposed) {
      const tile = generateProceduralTileData(
        ix,
        iz,
        manifest,
        grid,
        this.getLoadedNeighborTilesForSynthetic(ix, iz)
      );
      const seq = ++this.accessSeq;
      this.setCacheEntry(this.tileCache, key, tile, estimateTilePayloadBytes(tile, 2048), seq);
      this.tileSourceHashes.set(key, `synth:v6:${key}`);
      this.callbacks.onTileLoaded?.(key, tile);
      this.notifyTileWaiters();
    }
  }

  private isTaskAlreadyCached(task: PendingTask): boolean {
    switch (task.resourceKind) {
      case 'tile':
        return this.tileCache.has(task.key);
      case 'height':
        return this.heightCache.has(task.key);
      case 'lod':
        return this.lodCache.has(task.key);
      case 'base':
        return this.baseCache.has(task.key);
    }
  }

  private notifyTileWaiters(): void {
    if (this.tileWaiters.size === 0) return;
    this.tileWaiters.forEach((fn) => fn());
  }

  private storeLoadedResponse(res: Extract<WorkerResponseMessage, { type: 'ok' }>): void {
    const seq = ++this.accessSeq;
    switch (res.kind) {
      case 'tile': {
        const bytes = estimateTilePayloadBytes(res.tile, res.byteLength);
        this.setCacheEntry(this.tileCache, res.key, res.tile, bytes, seq);
        if (res.sourceHash) this.tileSourceHashes.set(res.key, res.sourceHash);
        this.callbacks.onTileLoaded?.(res.key, res.tile);
        this.notifyTileWaiters();
        break;
      }
      case 'height': {
        this.dsmCache.set(res.key, { grid: res.grid, sourceHash: res.sourceHash ?? '' });
        const bytes = estimateHeightGridBytes(res.grid);
        this.setCacheEntry(this.heightCache, res.key, res.grid, bytes, seq);
        if (res.sourceHash) this.heightSourceHashes.set(res.key, res.sourceHash);
        this.callbacks.onHeightLoaded?.(res.key, res.grid);
        this.notifyTileWaiters();
        break;
      }
      case 'lod': {
        const bytes = estimateLodPayloadBytes(res.lod, res.byteLength);
        this.setCacheEntry(this.lodCache, res.key, res.lod, bytes, seq);
        this.callbacks.onLodLoaded?.(res.key, res.lod);
        break;
      }
      case 'base': {
        const bytes = estimateHeightGridBytes(res.grid);
        this.setCacheEntry(this.baseCache, res.key, res.grid, bytes, seq);
        this.callbacks.onBaseLoaded?.(res.key, res.grid);
        break;
      }
      default:
        break;
    }
  }

  private setCacheEntry<T>(
    map: Map<string, CacheEntry<T>>,
    key: string,
    value: T,
    bytes: number,
    seq: number
  ): void {
    const prev = map.get(key);
    if (prev) {
      this.cacheBytes -= prev.bytes;
    }
    map.set(key, { key, value, bytes, lastAccessSeq: seq });
    this.cacheBytes += bytes;
  }

  /**
   * Evicts least-recently-used entries that are currently outside all active rings
   * until cacheBytes <= maxCacheBytes. Active ring entries remain pinned.
   */
  private enforceCacheBudget(): void {
    const cap = this.budgets.maxCacheBytes;
    if (this.cacheBytes <= cap) return;

    this.evictionCandidates.length = 0;

    this.tileCache.forEach((entry, key) => {
      if (this.tileRecords.get(key)?.ring === 'none') {
        this.evictionCandidates.push({
          kind: 'tile',
          key,
          lastAccessSeq: entry.lastAccessSeq,
          bytes: entry.bytes,
        });
      }
    });
    this.heightCache.forEach((entry, key) => {
      if (this.tileRecords.get(key)?.ring === 'none') {
        this.evictionCandidates.push({
          kind: 'height',
          key,
          lastAccessSeq: entry.lastAccessSeq,
          bytes: entry.bytes,
        });
      }
    });
    this.lodCache.forEach((entry, key) => {
      if (this.supertileRecords.get(key)?.ring === 'none') {
        this.evictionCandidates.push({
          kind: 'lod',
          key,
          lastAccessSeq: entry.lastAccessSeq,
          bytes: entry.bytes,
        });
      }
    });
    this.baseCache.forEach((entry, key) => {
      if (this.supertileRecords.get(key)?.ring === 'none') {
        this.evictionCandidates.push({
          kind: 'base',
          key,
          lastAccessSeq: entry.lastAccessSeq,
          bytes: entry.bytes,
        });
      }
    });

    this.evictionCandidates.sort((a, c) => a.lastAccessSeq - c.lastAccessSeq);

    for (let i = 0; i < this.evictionCandidates.length && this.cacheBytes > cap; i++) {
      const cand = this.evictionCandidates[i];
      if (cand.kind === 'tile') {
        const entry = this.tileCache.get(cand.key);
        if (entry) {
          this.tileCache.delete(cand.key);
          this.cacheBytes -= entry.bytes;
          this.evictions++;
          if (!this.heightCache.has(cand.key)) {
            this.callbacks.onTileEvicted?.(cand.key);
          }
        }
      } else if (cand.kind === 'height') {
        const entry = this.heightCache.get(cand.key);
        if (entry) {
          this.heightCache.delete(cand.key);
          this.dsmCache.delete(cand.key);
          this.dtmCache.delete(cand.key);
          this.heightSourceHashes.delete(cand.key);
          this.cacheBytes -= entry.bytes;
          this.evictions++;
          if (!this.tileCache.has(cand.key)) {
            this.callbacks.onTileEvicted?.(cand.key);
          }
        }
      } else if (cand.kind === 'lod') {
        const entry = this.lodCache.get(cand.key);
        if (entry) {
          this.lodCache.delete(cand.key);
          this.cacheBytes -= entry.bytes;
          this.evictions++;
          if (!this.baseCache.has(cand.key)) {
            this.callbacks.onSupertileEvicted?.(cand.key);
          }
        }
      } else {
        const entry = this.baseCache.get(cand.key);
        if (entry) {
          this.baseCache.delete(cand.key);
          this.cacheBytes -= entry.bytes;
          this.evictions++;
          if (!this.lodCache.has(cand.key)) {
            this.callbacks.onSupertileEvicted?.(cand.key);
          }
        }
      }
    }
  }

  /**
   * Resolves once every tile key in `keys` has both its tile payload and height grid loaded
   * (or when no matching tasks remain queued/in-flight due to errors or disposal).
   */
  async waitForTiles(
    keys: ReadonlyArray<string>,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<void> {
    if (keys.length === 0) {
      onProgress?.(1, 1);
      return;
    }
    const targetSet = new Set(keys);
    const total = targetSet.size;

    const countReady = (): number => {
      let ready = 0;
      targetSet.forEach((k) => {
        if (this.tileCache.has(k) && this.heightCache.has(k)) ready++;
      });
      return ready;
    };

    const hasPendingForTargets = (): boolean => {
      let pending = false;
      this.inFlightByTask.forEach((inf) => {
        if (
          (inf.resourceKind === 'tile' || inf.resourceKind === 'height') &&
          inf.key &&
          targetSet.has(inf.key)
        ) {
          pending = true;
        }
      });
      if (pending) return true;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i];
        if ((q.resourceKind === 'tile' || q.resourceKind === 'height') && targetSet.has(q.key)) {
          return true;
        }
      }
      return false;
    };

    const initialReady = countReady();
    onProgress?.(initialReady, total);
    if (initialReady >= total || !hasPendingForTargets()) {
      return;
    }

    await new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      const check = () => {
        if (done) return;
        const ready = countReady();
        onProgress?.(ready, total);
        if (this.disposed || ready >= total || !hasPendingForTargets()) {
          done = true;
          this.tileWaiters.delete(check);
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
          resolve();
        }
      };
      this.tileWaiters.add(check);
      // Poll fallback for error completions that don't invoke storeLoadedResponse
      timer = setInterval(check, 60);
      check();
    });
  }

  /**
   * Resolves once all currently queued and in-flight requests have settled.
   * Useful for deterministic unit tests and teleports.
   */
  async waitForIdle(): Promise<void> {
    while (this.inFlightById.size > 0 || this.queue.length > 0) {
      this.pumpQueue();
      const pending: Promise<void>[] = [];
      this.inFlightById.forEach((inf) => {
        if (inf.promise) pending.push(inf.promise);
      });
      if (pending.length === 0) break;
      await Promise.all(pending);
    }
  }

  getStats(): TileStreamerStats {
    return {
      nearCount: this.activeNearKeys.length,
      midCount: this.activeMidKeys.length,
      farCount: this.activeFarKeys.length,
      cachedTiles: this.tileCache.size,
      cachedHeights: this.heightCache.size,
      cachedBase: this.baseCache.size,
      cachedLod: this.lodCache.size,
      inFlightCount: this.inFlightById.size,
      queuedCount: this.queue.length,
      cacheBytes: this.cacheBytes,
      maxCacheBytes: this.budgets.maxCacheBytes,
      evictions: this.evictions,
      loadCount: this.loadCount,
      errorCount: this.errorCount,
      lastUpdateMs: this.lastUpdateMs,
      lookaheadX: this.lastLookaheadX,
      lookaheadZ: this.lastLookaheadZ,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.inFlightById.forEach((inf) => {
      if (inf.controller) inf.controller.abort();
    });
    this.inFlightById.clear();
    this.inFlightByTask.clear();
    this.queue.length = 0;
    this.queuedTaskKeys.clear();
    this.pendingWorkerResolvers.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.tileCache.clear();
    this.heightCache.clear();
    this.dsmCache.clear();
    this.dtmCache.clear();
    this.lodCache.clear();
    this.baseCache.clear();
    this.tileSourceHashes.clear();
    this.heightSourceHashes.clear();
    this.baseIndexPromise = null;
    this.pendingSyntheticBaseLoads.clear();
    this.tileWaiters.forEach((fn) => fn());
    this.tileWaiters.clear();
    this.cacheBytes = 0;
  }
}
