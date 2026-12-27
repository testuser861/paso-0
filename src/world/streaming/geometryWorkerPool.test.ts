import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as THREE from 'three';
import type { EffectiveRenderBudgets } from '../../game/graphicsSettings';
import {
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type RawIndexedGeometryData,
  type RawNonIndexedGeometryData,
} from './aburraGeometry';
import {
  decodeGraphBin,
  decodeHeightGrid,
  parseTileData,
  parseAburraManifest,
} from './aburraReaders';
import {
  GEOMETRY_CACHE_META_STORE_NAME,
  GEOMETRY_CACHE_STORE_NAME,
  GEOMETRY_GENERATOR_VERSION,
  cloneSerializableBundle,
  collectBundleTransferables,
  computeGeometryCacheKey,
  decodeGeometryBundleFromCache,
  encodeGeometryBundleForCache,
  estimateSerializedBundleBytes,
  evictGeometryCacheOverBudget,
  fastBytesHashHex,
  isEncodedGeometryBundle,
  toSerializableMidBundle,
  toSerializableNearBundle,
  type CachedGeometryMetaRecord,
  type CachedGeometryPayload,
  type GeometryCacheStore,
  type SerializableTileBundle,
} from './geometryCache';
import { handleGeometryBuildRequest } from './geometryWorker';
import { GeometryWorkerPool, computeGeometryWorkerCount } from './geometryWorkerPool';
import {
  encodeMapPack,
  createPackAwareFetchBytes,
  parseMapPack,
  readMapPackEntryCopy,
} from './mapPacks';
import type { SolvedBridgeGroup } from './bridgeSolver';
import type { AburraManifest, DecodedGraphBin, DecodedHeightGrid, TileData } from './types';
import { AburraStreamingWorld } from '../../game3d/AburraStreamingWorld';
import { createValleWorldProps3D } from '../../game3d/aburraWorldAdapter';
import type { AburraMaterialBundle } from '../../game3d/aburraWorldMaterials';
import { StartupProgressAggregator } from '../../game3d/startupProgress';
import { TreeSystem } from '../../game3d/trees/TreeSystem';
import { ABURRA_CALDAS_SPAWN, ABURRA_VALLEY_ORIGIN } from '../aburraConfig';
import { TileStreamer } from './TileStreamer';

const MAP_DIR = path.resolve(process.cwd(), 'public/maps/aburra');

function loadRealPackEntry(ix: number, iz: number, entryName: string): Uint8Array | null {
  const sx = Math.floor(ix / 4);
  const sz = Math.floor(iz / 4);
  const packPath = path.join(MAP_DIR, 'packs', `p_${sx}_${sz}.bin`);
  if (!fs.existsSync(packPath)) return null;
  const packBytes = new Uint8Array(fs.readFileSync(packPath));
  const pack = parseMapPack(packBytes);
  return readMapPackEntryCopy(pack, entryName);
}

function loadRealTileAndGrid(
  manifest: AburraManifest,
  key: string
): { tile: TileData; grid: DecodedHeightGrid; neighbors: NeighborHeightGrids } {
  const [ix, iz] = key.split('_').map(Number);
  const tRaw = loadRealPackEntry(ix, iz, `tiles/t_${key}.json.gz`);
  const hRaw = loadRealPackEntry(ix, iz, `tiles/h_${key}.bin.gz`);
  assert.ok(tRaw, `Missing tile pack entry for ${key}`);
  assert.ok(hRaw, `Missing height pack entry for ${key}`);
  const tile = parseTileData(zlib.gunzipSync(tRaw).toString('utf8'));
  const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const grid = decodeHeightGrid(new Uint8Array(zlib.gunzipSync(hRaw)), samplesPerSide, manifest.heightBase);

  const loadNbr = (nx: number, nz: number): DecodedHeightGrid | null => {
    const raw = loadRealPackEntry(nx, nz, `tiles/h_${nx}_${nz}.bin.gz`);
    if (!raw) return null;
    return decodeHeightGrid(new Uint8Array(zlib.gunzipSync(raw)), samplesPerSide, manifest.heightBase);
  };

  return {
    tile,
    grid,
    neighbors: {
      north: loadNbr(ix, iz - 1),
      south: loadNbr(ix, iz + 1),
      west: loadNbr(ix - 1, iz),
      east: loadNbr(ix + 1, iz),
    },
  };
}

function assertBufferByteEqual(
  a: ArrayBufferView | undefined,
  b: ArrayBufferView | undefined,
  label: string
): void {
  if (!a && !b) return;
  assert.ok(a && b, `${label}: presence mismatch`);
  const ba = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const bb = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  assert.equal(ba.byteLength, bb.byteLength, `${label}: byteLength mismatch`);
  assert.equal(Buffer.compare(ba, bb), 0, `${label}: bytes differ`);
}

function assertIndexedEqual(
  a: RawIndexedGeometryData,
  b: RawIndexedGeometryData,
  label: string
): void {
  assertBufferByteEqual(a.positions, b.positions, `${label}.positions`);
  assertBufferByteEqual(a.normals, b.normals, `${label}.normals`);
  assertBufferByteEqual(a.uvs, b.uvs, `${label}.uvs`);
  assertBufferByteEqual(a.colors, b.colors, `${label}.colors`);
  assertBufferByteEqual(a.indices, b.indices, `${label}.indices`);
}

function assertNonIndexedEqual(
  a: RawNonIndexedGeometryData | null | undefined,
  b: RawNonIndexedGeometryData | null | undefined,
  label: string
): void {
  if (!a && !b) return;
  assert.ok(a && b, `${label}: presence mismatch`);
  assertBufferByteEqual(a.positions, b.positions, `${label}.positions`);
  assertBufferByteEqual(a.normals, b.normals, `${label}.normals`);
  assertBufferByteEqual(a.uvs, b.uvs, `${label}.uvs`);
  assertBufferByteEqual(a.colors, b.colors, `${label}.colors`);
  assertBufferByteEqual(a.matParams, b.matParams, `${label}.matParams`);
}

function makeHeadlessMaterials(): AburraMaterialBundle {
  const mat = () => new THREE.MeshBasicMaterial();
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.24, 3.8, 6);
  const crownHiGeo = new THREE.IcosahedronGeometry(2.1, 1);
  const crownLoGeo = new THREE.IcosahedronGeometry(2.1, 0);
  const lampPoleGeo = new THREE.CylinderGeometry(0.06, 0.08, 6, 6);
  const lampBulbGeo = new THREE.BoxGeometry(0.3, 0.1, 0.3);
  const sigPostIronGeo = new THREE.BoxGeometry(0.1, 5, 0.1);
  const sigTrimGeo = new THREE.BoxGeometry(0.4, 1.2, 0.2);
  const sigLensGeo = new THREE.SphereGeometry(0.1, 6, 6);
  return {
    terrain: mat(),
    baseTerrain: mat(),
    roads: mat(),
    intersections: mat(),
    roadMarkings: mat(),
    bridges: mat(),
    tunnelPortals: mat(),
    water: mat(),
    green: mat(),
    plazas: mat(),
    sidewalks: mat(),
    rail: mat(),
    walls: mat(),
    trim: mat(),
    roofs: mat(),
    windows: mat(),
    buildingsSimple: mat(),
    lodVolumes: mat(),
    treeTrunk: mat(),
    treeCrown: mat(),
    iron: mat(),
    lampBulb: mat(),
    signalTrim: mat(),
    signalLens: mat(),
    props: {
      trunkGeo,
      crownHiGeo,
      crownLoGeo,
      lampPoleGeo,
      lampBulbGeo,
      sigPostIronGeo,
      sigTrimGeo,
      sigLensGeo,
    },
    dispose() {
      trunkGeo.dispose();
      crownHiGeo.dispose();
      crownLoGeo.dispose();
      lampPoleGeo.dispose();
      lampBulbGeo.dispose();
      sigPostIronGeo.dispose();
      sigTrimGeo.dispose();
      sigLensGeo.dispose();
    },
  } as unknown as AburraMaterialBundle;
}

function cloneCachedPayload(payload: CachedGeometryPayload): CachedGeometryPayload {
  if (isEncodedGeometryBundle(payload)) {
    return {
      ...payload,
      payload: payload.payload.slice(0),
    };
  }
  return cloneSerializableBundle(payload);
}

function createMemoryGeometryCache(maxBytes = 150 * 1024 * 1024): {
  store: GeometryCacheStore;
  entries: Map<string, { bundle: CachedGeometryPayload; byteLength: number; lastUsedMs: number }>;
  stats: { hits: number; misses: number; sets: number; clears: number };
} {
  let seq = 1;
  const entries = new Map<string, { bundle: CachedGeometryPayload; byteLength: number; lastUsedMs: number }>();
  const stats = { hits: 0, misses: 0, sets: 0, clears: 0 };

  const store: GeometryCacheStore = {
    async get(key) {
      const found = entries.get(key);
      if (!found) {
        stats.misses++;
        return null;
      }
      stats.hits++;
      found.lastUsedMs = seq++;
      return cloneCachedPayload(found.bundle);
    },
    async set(key, bundle, byteLength) {
      const bl =
        byteLength ??
        (isEncodedGeometryBundle(bundle)
          ? bundle.encodedBytes
          : estimateSerializedBundleBytes(bundle));
      if (bl > maxBytes) return false;
      stats.sets++;
      entries.set(key, {
        bundle: cloneCachedPayload(bundle),
        byteLength: bl,
        lastUsedMs: seq++,
      });
      let total = 0;
      entries.forEach((v) => {
        total += v.byteLength;
      });
      if (total > maxBytes) {
        const sorted = Array.from(entries.entries()).sort((a, b) => a[1].lastUsedMs - b[1].lastUsedMs);
        for (let i = 0; i < sorted.length && total > maxBytes; i++) {
          entries.delete(sorted[i][0]);
          total -= sorted[i][1].byteLength;
        }
      }
      return true;
    },
    async clear() {
      stats.clears++;
      entries.clear();
      return true;
    },
  };
  return { store, entries, stats };
}

function makeSimpleTile(ix: number, iz: number, centerX: number, centerZ: number): TileData {
  return {
    id: `${ix}_${iz}`,
    ix,
    iz,
    centerX,
    centerZ,
    region: 'caldas',
    renderRoads: [
      {
        osmId: 100 + ix,
        roadClass: 2,
        widthM: 10,
        oneway: 0,
        name: 'Calle Test',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-1500, 0, 1500, 0],
      },
    ],
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    plazas: [],
    rail: [],
    metroStations: [],
    barriers: [],
    pois: [],
    trees: [
      { osmId: 300 + ix, kind: 'tree', ptsDm: [0, -500] },
      { osmId: 400 + ix, kind: 'tree', ptsDm: [300, -500] },
    ],
  } as unknown as TileData;
}

function makeFlatGrid(samplesPerSide = 11): DecodedHeightGrid {
  return {
    samplesPerSide,
    heightBase: 1300,
    heightsDm: new Int16Array(samplesPerSide * samplesPerSide),
    heightsY: new Float32Array(samplesPerSide * samplesPerSide),
    minGameY: 0,
    maxGameY: 0,
  };
}

test('computeGeometryWorkerCount clamps to [1, 4]', () => {
  assert.equal(computeGeometryWorkerCount(1), 1);
  assert.equal(computeGeometryWorkerCount(2), 1);
  assert.equal(computeGeometryWorkerCount(3), 2);
  assert.equal(computeGeometryWorkerCount(5), 4);
  assert.equal(computeGeometryWorkerCount(16), 4);
});

test('worker geometry output is byte-for-byte identical to sync version for 9_63, 32_17, and 21_13', () => {
  const manifest = parseAburraManifest(fs.readFileSync(path.join(MAP_DIR, 'manifest.json'), 'utf8'));
  const graphGz = fs.readFileSync(path.join(MAP_DIR, 'graph.bin.gz'));
  const graph: DecodedGraphBin = decodeGraphBin(new Uint8Array(zlib.gunzipSync(graphGz)));

  const tileKeys = ['9_63', '32_17', '21_13'];
  for (const key of tileKeys) {
    const { tile, grid, neighbors } = loadRealTileAndGrid(manifest, key);

    // Near ring parity
    const syncNear = toSerializableNearBundle(
      buildTileNearGeometryBundle(tile, grid, manifest.tileSize, manifest.heightSpacing, neighbors, graph)
    );
    const workerNear = handleGeometryBuildRequest(
      {
        type: 'build',
        requestId: 1,
        tileKey: key,
        ring: 'near',
        tile,
        grid,
        neighbors,
        tileSize: manifest.tileSize,
        heightSpacing: manifest.heightSpacing,
      },
      graph
    );
    assert.equal(workerNear.response.type, 'buildOk');
    assert.equal(workerNear.response.bundle.ring, 'near');
    const wn = workerNear.response.bundle;

    // Ensure transferable buffer list is unique (no duplicates)
    const uniqueTransfers = new Set(workerNear.transfer);
    assert.equal(uniqueTransfers.size, workerNear.transfer.length, `${key} transferables must be unique`);
    assert.ok(workerNear.transfer.length > 0, `${key} near must return transferable ArrayBuffers`);

    assertIndexedEqual(syncNear.terrain, wn.terrain, `${key}.near.terrain`);
    assertNonIndexedEqual(syncNear.roads, wn.roads, `${key}.near.roads`);
    assertNonIndexedEqual(syncNear.intersections, wn.intersections, `${key}.near.intersections`);
    assertNonIndexedEqual(syncNear.roadMarkings, wn.roadMarkings, `${key}.near.roadMarkings`);
    assertNonIndexedEqual(syncNear.sidewalks, wn.sidewalks, `${key}.near.sidewalks`);
    assertNonIndexedEqual(syncNear.bridges, wn.bridges, `${key}.near.bridges`);
    assertNonIndexedEqual(syncNear.tunnelPortals, wn.tunnelPortals, `${key}.near.tunnelPortals`);
    assertNonIndexedEqual(syncNear.water, wn.water, `${key}.near.water`);
    assertNonIndexedEqual(syncNear.green, wn.green, `${key}.near.green`);
    assertNonIndexedEqual(syncNear.plazas, wn.plazas, `${key}.near.plazas`);
    assertNonIndexedEqual(syncNear.rail, wn.rail, `${key}.near.rail`);
    assertNonIndexedEqual(syncNear.metroStationPlatforms, wn.metroStationPlatforms, `${key}.near.metro`);
    assertNonIndexedEqual(syncNear.walls, wn.walls, `${key}.near.walls`);
    assertNonIndexedEqual(syncNear.trim, wn.trim, `${key}.near.trim`);
    assertNonIndexedEqual(syncNear.roofs, wn.roofs, `${key}.near.roofs`);
    assertNonIndexedEqual(syncNear.windows, wn.windows, `${key}.near.windows`);
    assertBufferByteEqual(syncNear.gradedHeightsY, wn.gradedHeightsY, `${key}.near.gradedHeightsY`);
    assertBufferByteEqual(syncNear.surfaceIndex.quads, wn.surfaceIndex.quads, `${key}.near.si.quads`);
    assertBufferByteEqual(syncNear.surfaceIndex.meta, wn.surfaceIndex.meta, `${key}.near.si.meta`);
    assertBufferByteEqual(syncNear.surfaceIndex.cellStarts, wn.surfaceIndex.cellStarts, `${key}.near.si.cellStarts`);
    assertBufferByteEqual(syncNear.surfaceIndex.cellIndices, wn.surfaceIndex.cellIndices, `${key}.near.si.cellIndices`);
    assertBufferByteEqual(syncNear.surfaceIndex.extraTris, wn.surfaceIndex.extraTris, `${key}.near.si.extraTris`);
    assert.deepEqual(syncNear.props, wn.props, `${key}.near.props`);

    // Mid ring parity
    const syncMid = toSerializableMidBundle(
      buildTileMidGeometryBundle(tile, grid, manifest.tileSize, manifest.heightSpacing, neighbors, graph)
    );
    const workerMid = handleGeometryBuildRequest(
      {
        type: 'build',
        requestId: 2,
        tileKey: key,
        ring: 'mid',
        tile,
        grid,
        neighbors,
        tileSize: manifest.tileSize,
        heightSpacing: manifest.heightSpacing,
      },
      graph
    );
    assert.equal(workerMid.response.type, 'buildOk');
    assert.equal(workerMid.response.bundle.ring, 'mid');
    const wm = workerMid.response.bundle;

    assertIndexedEqual(syncMid.terrain, wm.terrain, `${key}.mid.terrain`);
    assertNonIndexedEqual(syncMid.roads, wm.roads, `${key}.mid.roads`);
    assertNonIndexedEqual(syncMid.sidewalks, wm.sidewalks, `${key}.mid.sidewalks`);
    assertNonIndexedEqual(syncMid.buildingsSimple, wm.buildingsSimple, `${key}.mid.buildingsSimple`);
    assertBufferByteEqual(syncMid.gradedHeightsY, wm.gradedHeightsY, `${key}.mid.gradedHeightsY`);
    assert.deepEqual(syncMid.props, wm.props, `${key}.mid.props`);
    assert.ok(collectBundleTransferables(wm).length > 0);
  }
});

test('simulated startup: whenReady ignores far zones, yields frames (<50ms), and progress never regresses', async () => {
  const origin = ABURRA_VALLEY_ORIGIN;
  const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const spawnX = (ABURRA_CALDAS_SPAWN.lng - origin.lng) * mPerDegLng;
  const spawnZ = -(ABURRA_CALDAS_SPAWN.lat - origin.lat) * 110574;
  const tileSize = 500;
  const ix0 = Math.floor(spawnX / tileSize);
  const iz0 = Math.floor(spawnZ / tileSize);

  const nearKeys = [`${ix0}_${iz0}`, `${ix0 + 1}_${iz0}`];
  const closeMidKeys = [`${ix0 + 2}_${iz0}`]; // ~1 km away (must wait)
  const farKeys = [`far_supertile_99_99`]; // must NOT block whenReady

  const tiles = new Map<string, TileData>();
  const grids = new Map<string, DecodedHeightGrid>();
  for (const k of [...nearKeys, ...closeMidKeys]) {
    const [ix, iz] = k.split('_').map(Number);
    tiles.set(k, makeSimpleTile(ix, iz, (ix + 0.5) * tileSize, (iz + 0.5) * tileSize));
    grids.set(k, makeFlatGrid(11));
  }

  const manifest = {
    version: 1,
    origin,
    tileSize,
    cols: 20,
    rows: 20,
    gridOriginXZ: { minX: ix0 * tileSize - 5000, minZ: iz0 * tileSize - 5000 },
    heightBase: 1300,
    heightSpacing: tileSize / 10,
    tiles: {},
  } as unknown as AburraManifest;

  let waitForIdleCalled = false;
  let farResolved = false;

  const streamer = {
    loadManifest: async () => {
      await new Promise((r) => setTimeout(r, 15));
      return manifest;
    },
    loadGraph: async () => {
      await new Promise((r) => setTimeout(r, 10));
      return null;
    },
    loadBaseIndex: async () => {
      await new Promise((r) => setTimeout(r, 5000));
      farResolved = true;
    },
    init: async () => {},
    update: () => {},
    getSpawnRequiredKeys: () => ({ nearKeys, midKeys: closeMidKeys }),
    waitForTiles: async (keys: string[], cb?: (loaded: number, total: number) => void) => {
      for (let i = 0; i < keys.length; i++) {
        await new Promise((r) => setTimeout(r, 10));
        cb?.(i + 1, keys.length);
      }
    },
    waitForIdle: async () => {
      waitForIdleCalled = true;
      await new Promise((r) => setTimeout(r, 5000));
    },
    getManifest: () => manifest,
    getBaseIndex: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => nearKeys,
    getActiveMidKeys: () => closeMidKeys,
    getActiveFarKeys: () => farKeys,
    getTile: (k: string) => tiles.get(k) ?? null,
    getHeightGrid: (k: string) => grids.get(k) ?? null,
    getBaseGrid: () => null,
    getTileSourceHash: (k: string) => `hash_${k}`,
    heightAt: () => 0,
    sectorNameAt: () => 'Caldas',
    isInsidePlayableArea: () => true,
    isPositionReady: () => true,
    getStats: () => ({
      nearCount: nearKeys.length,
      midCount: closeMidKeys.length,
      farCount: farKeys.length,
      cachedTiles: tiles.size,
      cacheBytes: 0,
      maxCacheBytes: 1024,
      inFlightCount: 0,
    }),
    dispose: () => {},
  } as unknown as TileStreamer;

  const progressHistory: number[] = [];
  let maxSliceMs = 0;
  let lastYieldMs: number | null = null;

  const pool = new GeometryWorkerPool({
    disableWorkers: true,
    customBuildHandler: async (req, graph) => {
      await new Promise((r) => setTimeout(r, 8));
      return handleGeometryBuildRequest(req, graph).response;
    },
  });

  const scene = new THREE.Scene();
  const adapter = createValleWorldProps3D(
    scene,
    1,
    { s3tc: false, s3tcSrgb: false },
    'medium',
    (p) => progressHistory.push(p),
    undefined,
    undefined,
    {
      streamer,
      geometryPool: pool,
      geometryCacheStore: null,
      materials: makeHeadlessMaterials(),
      yieldFrame: async () => {
        const now = performance.now();
        if (lastYieldMs !== null) {
          const dt = now - lastYieldMs;
          if (dt > maxSliceMs) maxSliceMs = dt;
        }
        await new Promise<void>((r) => setTimeout(r, 0));
        lastYieldMs = performance.now();
      },
      createTreeSystem: async (opts) => {
        opts.onStep?.(0.3, 'Generando árboles…');
        await new Promise((r) => setTimeout(r, 20));
        opts.onStep?.(0.8, 'Horneando vegetación lejana…');
        return new TreeSystem({ renderer: null, maxAnisotropy: 1, usedCache: true });
      },
    }
  );

  await adapter.whenReady();
  assert.equal(waitForIdleCalled, false, 'Startup must NOT call waitForIdle()');
  assert.equal(farResolved, false, 'Startup must NOT wait for far baseIndex/LOD');
  assert.ok(progressHistory.length >= 4);
  for (let i = 1; i < progressHistory.length; i++) {
    assert.ok(
      progressHistory[i] >= progressHistory[i - 1],
      `Progress regressed from ${progressHistory[i - 1]} to ${progressHistory[i]}`
    );
  }
  assert.ok(maxSliceMs <= 50, `Expected startup slices <= 50 ms, got ${maxSliceMs.toFixed(1)} ms`);

  const metrics = adapter.getStartupMetrics();
  assert.equal(metrics.treeCacheHit, true);
  assert.ok(metrics.totalMs > 0);

  // Also test StartupProgressAggregator directly with regressive inputs
  const agg = new StartupProgressAggregator();
  const s1 = agg.setStage('downloads', 0.8);
  const s2 = agg.setStage('downloads', 0.1);
  assert.ok(s2.progress >= s1.progress);
  assert.equal(s2.slowestStage, 'downloads');

  adapter.dispose();
  pool.dispose();
  streamer.dispose();
});

test('geometry cache hits with identical key, invalidates on version or pack hash change, and evicts LRU', async () => {
  const tile = makeSimpleTile(0, 0, 250, 250);
  const grid = makeFlatGrid(11);
  const hashA = fastBytesHashHex(new Uint8Array([1, 2, 3, 4]));
  const hashB = fastBytesHashHex(new Uint8Array([1, 2, 3, 5]));
  assert.notEqual(hashA, hashB);

  const keyV1A = computeGeometryCacheKey('near', '0_0', hashA, GEOMETRY_GENERATOR_VERSION, 0);
  const keyV2A = computeGeometryCacheKey('near', '0_0', hashA, GEOMETRY_GENERATOR_VERSION + 1, 0);
  const keyV1B = computeGeometryCacheKey('near', '0_0', hashB, GEOMETRY_GENERATOR_VERSION, 0);
  assert.notEqual(keyV1A, keyV2A, 'Version bump must change cache key');
  assert.notEqual(keyV1A, keyV1B, 'Pack hash change must change cache key');

  let workerCalls = 0;
  let workerDelayMs = 20;
  const pool = new GeometryWorkerPool({
    disableWorkers: true,
    customBuildHandler: async (req, graph) => {
      workerCalls++;
      const res = handleGeometryBuildRequest(req, graph).response;
      if (workerDelayMs > 0) {
        await new Promise((r) => setTimeout(r, workerDelayMs));
      }
      return res;
    },
  });

  const mem = createMemoryGeometryCache(150 * 1024 * 1024);
  let activePackHash = hashA;

  const manifest = {
    version: 1,
    origin: ABURRA_VALLEY_ORIGIN,
    tileSize: 500,
    cols: 4,
    rows: 4,
    gridOriginXZ: { minX: 0, minZ: 0 },
    heightBase: 1300,
    heightSpacing: 50,
    tiles: {},
  } as unknown as AburraManifest;

  const streamer = {
    getManifest: () => manifest,
    getBaseIndex: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => ['0_0'],
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    getTile: (k: string) => (k === '0_0' ? tile : null),
    getHeightGrid: (k: string) => (k === '0_0' ? grid : null),
    getBaseGrid: () => null,
    getTileSourceHash: () => activePackHash,
    dispose: () => {},
  } as unknown as TileStreamer;

  // Run 1: cache miss -> calls worker, enqueues deferred write, then flushDeferredCacheWrites persists it
  const w1 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
    cacheWriteMinIntervalMs: 0,
    cacheWriteFallbackDelayMs: 5000,
  });
  w1.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 45));
  w1.flushBuildQueue(1, 16);
  assert.equal(workerCalls, 1);
  assert.equal(mem.stats.sets, 0, 'Cache writes must be deferred, never blocking build');
  const flushed = await w1.flushDeferredCacheWrites();
  assert.equal(flushed, 1);
  assert.equal(mem.stats.sets, 1);
  assert.equal(w1.getPerfCounters().geometryCacheMisses, 1);
  assert.equal(w1.getPerfCounters().geometryCacheHits, 0);
  w1.dispose();

  // Run 2: same pack hash & version -> cache wins the parallel race (< 40 ms) and cancels worker!
  workerCalls = 0;
  const w2 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
    cacheGetTimeoutMs: 40,
  });
  w2.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 45));
  w2.flushBuildQueue(1, 16);
  assert.equal(w2.getPerfCounters().geometryCacheHits, 1, 'Cache hit must win parallel race');
  assert.equal(w2.hasMountedTile('0_0', 'near'), true);
  w2.dispose();

  // Run 3: pack hash changed -> cache misses and worker result is mounted!
  workerCalls = 0;
  workerDelayMs = 5;
  activePackHash = hashB;
  const w3 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
    cacheGetTimeoutMs: 40,
  });
  w3.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 45));
  w3.flushBuildQueue(1, 16);
  assert.equal(workerCalls, 1, 'Changed pack hash must invalidate cache and rebuild via worker');
  assert.equal(w3.getPerfCounters().geometryCacheHits, 0);
  assert.equal(w3.getPerfCounters().geometryCacheMisses, 1);
  w3.dispose();

  // LRU eviction check with tiny byte limit
  const tiny = createMemoryGeometryCache(100);
  const dummyBundle = toSerializableMidBundle(
    buildTileMidGeometryBundle(tile, grid, 500, 50, {}, null)
  );
  await tiny.store.set('k1', dummyBundle, 60);
  await tiny.store.set('k2', dummyBundle, 60);
  assert.equal(tiny.entries.has('k1'), false, 'Oldest entry k1 must be evicted by LRU');
  assert.equal(tiny.entries.has('k2'), true);

  pool.dispose();
});

test('replacing a fallback TreeSystem with the real one re-registers all mounted trees without losing any', async () => {
  const origin = ABURRA_VALLEY_ORIGIN;
  const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const spawnX = (ABURRA_CALDAS_SPAWN.lng - origin.lng) * mPerDegLng;
  const spawnZ = -(ABURRA_CALDAS_SPAWN.lat - origin.lat) * 110574;
  const ix0 = Math.floor(spawnX / 500);
  const iz0 = Math.floor(spawnZ / 500);
  const key = `${ix0}_${iz0}`;
  const tile = makeSimpleTile(ix0, iz0, (ix0 + 0.5) * 500, (iz0 + 0.5) * 500);
  const grid = makeFlatGrid(11);
  const manifest = {
    version: 1,
    origin,
    tileSize: 500,
    cols: 10,
    rows: 10,
    gridOriginXZ: { minX: ix0 * 500 - 2000, minZ: iz0 * 500 - 2000 },
    heightBase: 1300,
    heightSpacing: 50,
    tiles: {},
  } as unknown as AburraManifest;

  const streamer = {
    loadManifest: async () => manifest,
    loadGraph: async () => null,
    loadBaseIndex: async () => null,
    init: async () => {},
    update: () => {},
    getSpawnRequiredKeys: () => ({ nearKeys: [key], midKeys: [] }),
    waitForTiles: async () => {},
    waitForIdle: async () => {},
    getManifest: () => manifest,
    getBaseIndex: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => [key],
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    getTile: (k: string) => (k === key ? tile : null),
    getHeightGrid: (k: string) => (k === key ? grid : null),
    getBaseGrid: () => null,
    getTileSourceHash: () => 'h1',
    heightAt: () => 0,
    sectorNameAt: () => 'Caldas',
    isInsidePlayableArea: () => true,
    isPositionReady: () => true,
    getStats: () => ({
      nearCount: 1,
      midCount: 0,
      farCount: 0,
      cachedTiles: 1,
      cacheBytes: 0,
      maxCacheBytes: 1024,
      inFlightCount: 0,
    }),
    dispose: () => {},
  } as unknown as TileStreamer;

  let releaseRealTrees!: (ts: TreeSystem) => void;
  const realTreesPromise = new Promise<TreeSystem>((resolve) => {
    releaseRealTrees = resolve;
  });

  const adapter = createValleWorldProps3D(
    new THREE.Scene(),
    1,
    { s3tc: false, s3tcSrgb: false },
    'medium',
    undefined,
    undefined,
    undefined,
    {
      streamer,
      useGeometryWorkers: false,
      materials: makeHeadlessMaterials(),
      timeoutMs: 80,
      stallCheckIntervalMs: 15,
      createTreeSystem: () => realTreesPromise,
    }
  );

  // Stall watchdog fires and attaches fallback TreeSystem
  await adapter.whenReady();
  const fallbackTs = adapter.world.getTreeSystem()!;
  assert.ok(fallbackTs, 'Fallback TreeSystem must be attached');
  assert.equal(fallbackTs.isFallback, true);
  const expectedTreeCount = fallbackTs.getStats().registeredTrees;
  assert.ok(expectedTreeCount > 0, 'Fallback TreeSystem must have registered spawn trees');

  // Now the real TreeSystem finishes while player is actively playing (camera moving)
  const realTs = new TreeSystem({ renderer: null, maxAnisotropy: 1, isFallback: false, usedCache: true });
  releaseRealTrees(realTs);
  await new Promise((r) => setTimeout(r, 20));

  // Moving camera frames keep fallback temporarily until paused or still
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(10, 10, 10);
  adapter.updateWorldStreaming(cam.position, undefined as unknown as EffectiveRenderBudgets, true);
  cam.position.set(20, 10, 10);
  adapter.updateWorldStreaming(cam.position, undefined as unknown as EffectiveRenderBudgets, true);
  assert.equal(adapter.world.getTreeSystem(), fallbackTs);

  // Player opens pause menu -> swaps IMMEDIATELY without losing any registered tree!
  adapter.notifyPausedState(true);
  assert.equal(adapter.world.getTreeSystem(), realTs, 'Real TreeSystem must replace fallback immediately on pause');
  assert.equal(realTs.isFallback, false);
  assert.equal(
    realTs.getStats().registeredTrees,
    expectedTreeCount,
    'Every registered tree must survive fallback -> real replacement'
  );
  assert.equal(adapter.getStartupMetrics().replacedFallbackTrees, true);

  adapter.dispose();
  streamer.dispose();
});

test('real TileStreamer Caldas->Sabaneta walk and teleport mount all near tiles in < 3s even with 2s slow cache', async () => {
  const fsFetchBytes = async (url: string): Promise<Uint8Array> => {
    const rel = url.replace(/^\/maps\/aburra\/?/, '');
    const full = path.join(MAP_DIR, rel);
    const buf = fs.readFileSync(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  };

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'low',
    disableWorker: true,
    fetchBytes: fsFetchBytes,
  });

  // Slow cache store: every get/set takes 2000 ms (simulating congested IndexedDB readwrite queue)
  const slowCacheGets: string[] = [];
  const slowCacheSets: string[] = [];
  const pendingTimers: ReturnType<typeof setTimeout>[] = [];
  const sleepSlow = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      if (typeof (t as { unref?: () => void }).unref === 'function') {
        (t as { unref: () => void }).unref();
      }
      pendingTimers.push(t);
    });
  const slowCache: GeometryCacheStore = {
    async get(key) {
      slowCacheGets.push(key);
      await sleepSlow(2000);
      return null;
    },
    async set(key) {
      slowCacheSets.push(key);
      await sleepSlow(2000);
      return true;
    },
    async clear() {
      return true;
    },
  };

  // Fake worker respecting message order, structuredClone of real tile/grid/neighbors, and 8ms async build delay
  const lightTileCache = new Map<string, TileData>();
  const fakePool = new GeometryWorkerPool({
    disableWorkers: true,
    customBuildHandler: async (req) => {
      const clonedTile = structuredClone(req.tile);
      const clonedGrid = structuredClone(req.grid);
      const clonedNeighbors = structuredClone(req.neighbors);
      await new Promise((r) => setTimeout(r, 8));
      const liteKey = `${clonedTile.ix}_${clonedTile.iz}`;
      let lite = lightTileCache.get(liteKey);
      if (!lite) {
        lite = makeSimpleTile(clonedTile.ix, clonedTile.iz, clonedTile.centerX, clonedTile.centerZ);
        lightTileCache.set(liteKey, lite);
      }
      const { response } = handleGeometryBuildRequest(
        {
          ...req,
          tile: lite,
          grid: makeFlatGrid(clonedGrid.samplesPerSide),
          neighbors: clonedNeighbors ? {} : {},
        },
        null
      );
      return structuredClone(response);
    },
  });

  const adapter = createValleWorldProps3D(
    new THREE.Scene(),
    1,
    { s3tc: false, s3tcSrgb: false },
    'low',
    undefined,
    undefined,
    undefined,
    {
      streamer,
      geometryPool: fakePool,
      geometryCacheStore: slowCache,
      materials: makeHeadlessMaterials(),
      yieldFrame: async () => new Promise((r) => setTimeout(r, 2)),
      createTreeSystem: async () => new TreeSystem({ renderer: null, maxAnisotropy: 1 }),
    }
  );

  try {
    // Startup completes cleanly without being stuck on the 2s slow cache
    await adapter.whenReady();
    const manifest = streamer.getManifest()!;
    const origin = manifest.origin;
    const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
    const toXZ = (lat: number, lng: number) => ({
      x: (lng - origin.lng) * mPerDegLng,
      z: -(lat - origin.lat) * 110574,
    });
    const caldas = toXZ(6.09185, -75.63567);
    const sabaneta = toXZ(6.1515, -75.6155);
    const spawnReq = streamer.getSpawnRequiredKeys(caldas.x, caldas.z, 1500);
    const spawnKeys = new Set([...spawnReq.nearKeys, ...spawnReq.midKeys]);
    const getsAfterStartup = slowCacheGets.length;
    const setsAfterStartup = slowCacheSets.length;

    const countNearMounted = () => {
      const near = streamer.getActiveNearKeys();
      let mounted = 0;
      for (let i = 0; i < near.length; i++) {
        if (adapter.world.hasMountedTile(near[i], 'near')) mounted++;
      }
      return { mounted, total: near.length };
    };

    // 1) Walk from Caldas to Sabaneta in 6 steps, advancing streaming frames
    const steps = 6;
    let arrivalStart = performance.now();
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const x = caldas.x + (sabaneta.x - caldas.x) * t;
      const z = caldas.z + (sabaneta.z - caldas.z) * t;
      if (s === steps) arrivalStart = performance.now();
      streamer.update(x, z, 0, 12, true);
      await streamer.waitForIdle();
      adapter.world.syncFromStreamer();
      adapter.world.flushBuildQueue(4, 32);
    }
    // Wait until all destination near tiles are mounted
    for (let i = 0; i < 150; i++) {
      adapter.world.syncFromStreamer();
      adapter.world.flushBuildQueue(4, 32);
      const c = countNearMounted();
      if (c.total > 0 && c.mounted === c.total) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const walkElapsedMs = performance.now() - arrivalStart;
    const afterWalk = countNearMounted();
    assert.ok(afterWalk.total > 0, 'Sabaneta must have active near tiles after walk');
    assert.equal(afterWalk.mounted, afterWalk.total, 'All near tiles at Sabaneta must mount after walk');
    assert.ok(
      walkElapsedMs < 3000,
      `Walk arrival near tiles took ${walkElapsedMs.toFixed(0)} ms (must be < 3000 ms)`
    );

    // 2) No cache get() or set() for ANY zone outside the spawn radius after whenReady!
    for (let i = getsAfterStartup; i < slowCacheGets.length; i++) {
      const tileKey = slowCacheGets[i].split(':')[1];
      assert.ok(
        spawnKeys.has(tileKey),
        `Unexpected cache get() outside spawn radius after whenReady: ${slowCacheGets[i]}`
      );
    }
    for (let i = setsAfterStartup; i < slowCacheSets.length; i++) {
      const tileKey = slowCacheSets[i].split(':')[1];
      assert.ok(
        spawnKeys.has(tileKey),
        `Unexpected cache set() outside spawn radius after whenReady: ${slowCacheSets[i]}`
      );
    }

    // 3) Teleport back to Caldas then straight to Sabaneta — mounts all near tiles in < 3000 ms!
    await adapter.teleportFocus(6.09185, -75.63567);
    const tpStart = performance.now();
    const tpRes = await adapter.teleportFocus(6.1515, -75.6155);
    assert.equal(tpRes.ok, true, 'Teleport to Sabaneta must succeed');
    for (let i = 0; i < 150; i++) {
      adapter.world.syncFromStreamer();
      adapter.world.flushBuildQueue(4, 32);
      const c = countNearMounted();
      if (c.total > 0 && c.mounted === c.total) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const tpElapsedMs = performance.now() - tpStart;
    const afterTp = countNearMounted();
    assert.equal(afterTp.mounted, afterTp.total, 'All near tiles at Sabaneta must mount after teleport');
    assert.ok(
      tpElapsedMs < 3000,
      `Teleport near tiles took ${tpElapsedMs.toFixed(0)} ms (must be < 3000 ms)`
    );
  } finally {
    for (const t of pendingTimers) clearTimeout(t);
    adapter.dispose();
    fakePool.dispose();
  }
});

test('evictGeometryCacheOverBudget NEVER reads or opens a cursor on the bundles store', async () => {
  const metas: CachedGeometryMetaRecord[] = [
    { key: 'a', generatorVersion: 1, byteLength: 60, lastUsedMs: 10 },
    { key: 'b', generatorVersion: 1, byteLength: 60, lastUsedMs: 20 },
    { key: 'c', generatorVersion: 1, byteLength: 60, lastUsedMs: 30 },
  ];
  const deletedBundles: string[] = [];
  const deletedMetas: string[] = [];
  let bundlesReads = 0;
  let bundlesCursors = 0;

  const fakeDb = {
    transaction(storeNames: string | string[]) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx: {
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        objectStore: (name: string) => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore(name: string) {
          if (name === GEOMETRY_CACHE_STORE_NAME) {
            return {
              get() {
                bundlesReads++;
                throw new Error('evictOverBudget must never read bundles store');
              },
              openCursor() {
                bundlesCursors++;
                throw new Error('evictOverBudget must never openCursor on bundles store');
              },
              delete(k: string) {
                deletedBundles.push(k);
              },
            };
          }
          if (name === GEOMETRY_CACHE_META_STORE_NAME) {
            return {
              getAll() {
                const req: { result?: CachedGeometryMetaRecord[]; onsuccess?: () => void; onerror?: () => void } = {};
                queueMicrotask(() => {
                  req.result = metas;
                  req.onsuccess?.();
                });
                return req;
              },
              delete(k: string) {
                deletedMetas.push(k);
              },
            };
          }
          throw new Error(`Unexpected store: ${name}`);
        },
      };
      if (names.includes(GEOMETRY_CACHE_STORE_NAME)) {
        queueMicrotask(() => tx.oncomplete?.());
      }
      return tx;
    },
  } as unknown as IDBDatabase;

  const evicted = await evictGeometryCacheOverBudget(fakeDb, 120);
  assert.deepEqual(evicted, ['a'], 'Oldest entry "a" must be evicted to drop 180 -> 120');
  assert.equal(bundlesReads, 0, 'evictOverBudget must never read bundles store');
  assert.equal(bundlesCursors, 0, 'evictOverBudget must never open cursor on bundles store');
  assert.deepEqual(deletedBundles, ['a']);
  assert.deepEqual(deletedMetas, ['a']);
});

test('quantized + gzip cached bundles stay < 3 MB with identical positions, normal err < 0.01, color err < 1/255', async () => {
  const manifest = parseAburraManifest(fs.readFileSync(path.join(MAP_DIR, 'manifest.json'), 'utf8'));
  const graphBytes = zlib.gunzipSync(fs.readFileSync(path.join(MAP_DIR, 'graph.bin.gz')));
  const graph = decodeGraphBin(new Uint8Array(graphBytes));

  for (const key of ['9_63', '32_17', '21_13']) {
    const { tile, grid, neighbors } = loadRealTileAndGrid(manifest, key);
    const original = toSerializableNearBundle(
      buildTileNearGeometryBundle(
        tile,
        grid,
        manifest.tileSize,
        manifest.heightSpacing,
        neighbors,
        graph
      )
    );

    const encoded = await encodeGeometryBundleForCache(original);
    assert.equal(encoded.format, 'abgc-v2');
    const encodedMb = encoded.encodedBytes / (1024 * 1024);
    assert.ok(
      encodedMb < 3.0,
      `Near tile ${key} encoded cache size must be < 3 MB, got ${encodedMb.toFixed(2)} MB`
    );

    const decoded = await decodeGeometryBundleFromCache(encoded);
    assert.equal(decoded.ring, 'near');

    const layers: Array<keyof typeof original> = [
      'terrain',
      'roads',
      'intersections',
      'roadMarkings',
      'sidewalks',
      'bridges',
      'tunnelPortals',
      'water',
      'green',
      'plazas',
      'rail',
      'metroStationPlatforms',
      'walls',
      'trim',
      'roofs',
      'windows',
    ];

    let maxNormErr = 0;
    let maxColErr = 0;
    for (const layer of layers) {
      const a = original[layer] as RawIndexedGeometryData | RawNonIndexedGeometryData | null;
      const b = decoded[layer] as RawIndexedGeometryData | RawNonIndexedGeometryData | null;
      if (!a && !b) continue;
      assert.ok(a && b, `Layer ${String(layer)} presence mismatch on ${key}`);
      // Positions must be byte-for-byte IDENTICAL
      assert.deepEqual(a.positions, b.positions, `Positions must be identical on ${key}.${String(layer)}`);
      // Normals error < 0.01
      for (let i = 0; i < a.normals.length; i++) {
        const err = Math.abs(a.normals[i] - b.normals[i]);
        if (err > maxNormErr) maxNormErr = err;
      }
      // Colors error < 1/255
      for (let i = 0; i < a.colors.length; i++) {
        const err = Math.abs(a.colors[i] - b.colors[i]);
        if (err > maxColErr) maxColErr = err;
      }
    }

    assert.ok(
      maxNormErr < 0.01,
      `Tile ${key} max normal error ${maxNormErr.toFixed(5)} must be < 0.01`
    );
    assert.ok(
      maxColErr < 1 / 255,
      `Tile ${key} max color error ${maxColErr.toFixed(5)} must be < ${(1 / 255).toFixed(5)}`
    );
  }
});

interface FakeWorkerMessageHandler {
  (ev: MessageEvent<unknown>): void;
}

class FakeGeometryWorker {
  readonly received: Array<Record<string, unknown>> = [];
  terminated = false;
  onPost?: (msg: Record<string, unknown>, worker: FakeGeometryWorker) => void;
  private readonly listeners = new Map<string, Set<FakeWorkerMessageHandler>>();

  addEventListener(type: string, cb: FakeWorkerMessageHandler): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: FakeWorkerMessageHandler): void {
    this.listeners.get(type)?.delete(cb);
  }

  postMessage(msg: Record<string, unknown>): void {
    if (this.terminated) return;
    this.received.push(msg);
    this.onPost?.(msg, this);
  }

  emitMessage(data: unknown): void {
    if (this.terminated) return;
    const set = this.listeners.get('message');
    if (!set) return;
    const ev = { data } as MessageEvent<unknown>;
    set.forEach((cb) => cb(ev));
  }

  terminate(): void {
    this.terminated = true;
  }
}

test('watchdog: 100 queued zones with 5s worker builds all mount in distance order with 0 cancellations and 0 relaunches', async () => {
  let simNow = 1000;
  const tileSize = 500;
  const tiles = new Map<string, TileData>();
  const grids = new Map<string, DecodedHeightGrid>();
  const allKeys: string[] = [];

  // 10x10 grid = 100 zones around camera at (5.5*500, 5.5*500)
  const focusX = 5.5 * tileSize;
  const focusZ = 5.5 * tileSize;
  for (let iz = 0; iz < 10; iz++) {
    for (let ix = 0; ix < 10; ix++) {
      const k = `${ix}_${iz}`;
      allKeys.push(k);
      tiles.set(k, makeSimpleTile(ix, iz, (ix + 0.5) * tileSize, (iz + 0.5) * tileSize));
      grids.set(k, makeFlatGrid(11));
    }
  }
  // Shuffle insertion order to ensure queue order really comes from camera distance
  const shuffledKeys = allKeys.slice().sort((a, b) => {
    const [ax, az] = a.split('_').map(Number);
    const [bx, bz] = b.split('_').map(Number);
    return (bx + bz * 10) - (ax + az * 10);
  });

  // Precompute a valid tiny bundle once for instant fake-worker responses
  const templateBundle = toSerializableNearBundle(
    buildTileNearGeometryBundle(tiles.get('0_0')!, grids.get('0_0')!, tileSize, 50, {}, null)
  );

  const dispatchedOrder: string[] = [];
  const inFlightJobs: Array<{
    worker: FakeGeometryWorker;
    requestId: number;
    tileKey: string;
    startedAt: number;
  }> = [];
  const fakeWorkers: FakeGeometryWorker[] = [];

  const pool = new GeometryWorkerPool({
    workerCount: 2,
    nowMs: () => simNow,
    workerFactory: () => {
      const w = new FakeGeometryWorker();
      fakeWorkers.push(w);
      w.onPost = (msg) => {
        if (msg.type === 'build') {
          const tileKey = String(msg.tileKey);
          dispatchedOrder.push(tileKey);
          inFlightJobs.push({
            worker: w,
            requestId: Number(msg.requestId),
            tileKey,
            startedAt: simNow,
          });
        }
      };
      return w as unknown as Worker;
    },
  });

  const manifest = {
    version: 1,
    origin: ABURRA_VALLEY_ORIGIN,
    tileSize,
    cols: 12,
    rows: 12,
    gridOriginXZ: { minX: 0, minZ: 0 },
    heightBase: 1300,
    heightSpacing: 50,
    tiles: {},
  } as unknown as AburraManifest;

  const streamer = {
    getManifest: () => manifest,
    getBaseIndex: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => shuffledKeys,
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    getTile: (k: string) => tiles.get(k) ?? null,
    getHeightGrid: (k: string) => grids.get(k) ?? null,
    getBaseGrid: () => null,
    getTileSourceHash: (k: string) => `h_${k}`,
    dispose: () => {},
  } as unknown as TileStreamer;

  const origWarn = console.warn;
  const warnLines: string[] = [];
  console.warn = (...args: unknown[]) => {
    warnLines.push(args.map(String).join(' '));
  };

  const world = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: null,
    nowMs: () => simNow,
    stuckTileThresholdMs: 3000,
    workerHungTimeoutMs: 30_000,
  });

  try {
    // Enqueue all 100 zones with camera focus at center
    world.syncFromStreamer(focusX, focusZ);
    assert.equal(pool.getStats().inFlightCount, 2);
    assert.equal(pool.getStats().queuedCount, 98);

    // Simulate stepping 1s at a time; each worker build takes 5000 ms (5 s)
    let guard = 0;
    while (dispatchedOrder.length < 100 || inFlightJobs.length > 0) {
      guard++;
      assert.ok(guard < 500, 'Simulation guard exceeded');
      simNow += 1000;
      // Trigger watchdog checks every simulated second while jobs sit in queue for up to ~250 s!
      world.syncFromStreamer(focusX, focusZ);

      // Complete any worker jobs that have run for >= 5000 ms
      for (let i = inFlightJobs.length - 1; i >= 0; i--) {
        const job = inFlightJobs[i];
        if (simNow - job.startedAt >= 5000) {
          inFlightJobs.splice(i, 1);
          job.worker.emitMessage({
            type: 'buildOk',
            requestId: job.requestId,
            tileKey: job.tileKey,
            ring: 'near',
            bundle: cloneSerializableBundle(templateBundle),
            buildMs: simNow - job.startedAt,
            bridgeExtraLoadMs: 0,
          });
        }
      }

      // Let promise microtasks settle and flush uploads
      await new Promise((r) => setImmediate(r));
      world.flushBuildQueue(10, 100);
    }

    // Flush any remaining ready uploads
    for (let i = 0; i < 15; i++) {
      world.flushBuildQueue(20, 200);
    }

    // All 100 zones mounted!
    for (const k of allKeys) {
      assert.equal(world.hasMountedTile(k, 'near'), true, `Zone ${k} must be mounted`);
    }

    // 0 cancellations, 0 relaunches!
    assert.equal(dispatchedOrder.length, 100, 'Every zone must be dispatched exactly once (0 cancellations)');
    assert.equal(pool.getStats().relaunchCount, 0, 'Must have 0 worker relaunches');
    assert.equal(world.getPerfCounters().workerRelaunchCount, 0);
    assert.equal(
      fakeWorkers.every((w) => !w.terminated),
      true,
      'No healthy worker may be terminated'
    );

    // Every zone warned at most ONCE (at 3s worker run time) — never spammed with relaunch logs
    assert.equal(
      warnLines.filter((l) => l.includes('reemplazando')).length,
      0,
      'No worker replacement warnings expected'
    );
    assert.equal(
      world.getPerfCounters().workerSlowWarningCount,
      100,
      'Each 5s zone should log slow warning exactly once'
    );

    // Dispatched strictly in ascending distance order from camera (ties allowed)
    const distOf = (k: string) => {
      const t = tiles.get(k)!;
      return Math.hypot(t.centerX - focusX, t.centerZ - focusZ);
    };
    for (let i = 1; i < dispatchedOrder.length; i++) {
      const dPrev = distOf(dispatchedOrder[i - 1]);
      const dCurr = distOf(dispatchedOrder[i]);
      assert.ok(
        dCurr + 1e-6 >= dPrev,
        `Dispatch order violated distance order at #${i}: ${dispatchedOrder[i - 1]} (${dPrev.toFixed(1)}m) -> ${dispatchedOrder[i]} (${dCurr.toFixed(1)}m)`
      );
    }

    // Timing metrics summary populated with last 50 zones
    const summary = world.getPerfCounters().zoneTimings;
    assert.equal(summary.sampleCount, 50);
    assert.equal(summary.medianWorkerBuildMs, 5000);
    assert.ok(summary.medianQueueWaitMs > 0);
  } finally {
    console.warn = origWarn;
    world.dispose();
    pool.dispose();
  }
});

test('watchdog: worker unresponsive for 30s is terminated, replaced with shared state, and completes its zone', async () => {
  let simNow = 0;
  const tileSize = 500;
  const tile = makeSimpleTile(2, 2, 1250, 1250);
  const grid = makeFlatGrid(11);
  const templateBundle = toSerializableNearBundle(
    buildTileNearGeometryBundle(tile, grid, tileSize, 50, {}, null)
  );

  const createdWorkers: FakeGeometryWorker[] = [];
  const pool = new GeometryWorkerPool({
    workerCount: 1,
    nowMs: () => simNow,
    workerFactory: () => {
      const idx = createdWorkers.length;
      const w = new FakeGeometryWorker();
      createdWorkers.push(w);
      w.onPost = (msg) => {
        // Worker 0 hangs forever on build! Worker 1 (replacement) responds normally.
        if (idx === 0) return;
        if (msg.type === 'build') {
          queueMicrotask(() => {
            w.emitMessage({
              type: 'buildOk',
              requestId: Number(msg.requestId),
              tileKey: String(msg.tileKey),
              ring: 'near',
              bundle: cloneSerializableBundle(templateBundle),
              buildMs: 12,
              bridgeExtraLoadMs: 0,
            });
          });
        }
      };
      return w as unknown as Worker;
    },
  });

  const manifest = {
    version: 1,
    origin: ABURRA_VALLEY_ORIGIN,
    tileSize,
    cols: 6,
    rows: 6,
    gridOriginXZ: { minX: 0, minZ: 0 },
    heightBase: 1300,
    heightSpacing: 50,
    tiles: {},
  } as unknown as AburraManifest;

  const streamer = {
    getManifest: () => manifest,
    getBaseIndex: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => ['2_2'],
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    getTile: (k: string) => (k === '2_2' ? tile : null),
    getHeightGrid: (k: string) => (k === '2_2' ? grid : null),
    getBaseGrid: () => null,
    getTileSourceHash: () => 'h_2_2',
    dispose: () => {},
  } as unknown as TileStreamer;

  const origWarn = console.warn;
  console.warn = () => {};
  const world = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: null,
    nowMs: () => simNow,
    stuckTileThresholdMs: 3000,
    workerHungTimeoutMs: 30_000,
  });

  try {
    world.syncFromStreamer(1250, 1250);
    assert.equal(createdWorkers.length, 1);

    // At 29s: worker 0 must NOT be terminated yet
    simNow = 29_000;
    world.syncFromStreamer(1250, 1250);
    assert.equal(createdWorkers[0].terminated, false);
    assert.equal(pool.getStats().relaunchCount, 0);

    // At 30s: worker 0 IS hung -> terminated, replaced with worker 1, manifest re-synced, task completes!
    simNow = 30_000;
    world.syncFromStreamer(1250, 1250);
    assert.equal(createdWorkers[0].terminated, true, 'Hung worker 0 must be terminated');
    assert.equal(createdWorkers.length, 2, 'Replacement worker 1 must be spawned');
    assert.equal(pool.getStats().relaunchCount, 1);
    assert.equal(world.getPerfCounters().workerRelaunchCount, 1);
    assert.equal(
      createdWorkers[1].received.some((m) => m.type === 'initManifest'),
      true,
      'Replacement worker must receive manifest'
    );

    await new Promise((r) => setImmediate(r));
    world.flushBuildQueue(4, 50);
    assert.equal(world.hasMountedTile('2_2', 'near'), true, 'Zone must finish mounting on replacement worker');
  } finally {
    console.warn = origWarn;
    world.dispose();
    pool.dispose();
  }
});

test('pack LRU cache (24 packs) downloads a supertile pack only once when all 16 tiles request bridge data', async () => {
  // Build one real supertile pack p_0_0.bin containing 16 tiles (t_ and h_)
  const entries = [];
  for (let lz = 0; lz < 4; lz++) {
    for (let lx = 0; lx < 4; lx++) {
      entries.push({
        name: `tiles/t_${lx}_${lz}.json.gz`,
        data: new Uint8Array([10, lx, lz]),
      });
      entries.push({
        name: `tiles/h_${lx}_${lz}.bin.gz`,
        data: new Uint8Array([20, lx, lz]),
      });
    }
  }
  const pack0 = encodeMapPack(entries);
  const downloadsByUrl = new Map<string, number>();
  const packEvents: string[] = [];

  const innerFetch = async (url: string): Promise<Uint8Array> => {
    downloadsByUrl.set(url, (downloadsByUrl.get(url) ?? 0) + 1);
    return pack0.slice();
  };

  const fetchBytes = createPackAwareFetchBytes(innerFetch, {
    maxCacheEntries: 24,
    onPackDownload: (packUrl) => packEvents.push(packUrl),
  });

  // Request all 16 tiles (both t_ and h_ = 32 calls) concurrently
  const reqs: Promise<Uint8Array>[] = [];
  for (let lz = 0; lz < 4; lz++) {
    for (let lx = 0; lx < 4; lx++) {
      reqs.push(fetchBytes(`/maps/aburra/tiles/t_${lx}_${lz}.json.gz`));
      reqs.push(fetchBytes(`/maps/aburra/tiles/h_${lx}_${lz}.bin.gz`));
    }
  }
  const results = await Promise.all(reqs);
  assert.equal(results.length, 32);
  assert.equal(
    downloadsByUrl.get('/maps/aburra/packs/p_0_0.bin'),
    1,
    'Supertile pack p_0_0.bin must be downloaded ONLY ONCE for all 16 tiles'
  );
  assert.equal(packEvents.length, 1);

  // Loading 24 more distinct packs (total 25) must evict oldest p_0_0.bin
  for (let sx = 1; sx <= 24; sx++) {
    await fetchBytes(`/maps/aburra/tiles/t_${sx * 4}_0.json.gz`);
  }
  // Accessing p_0_0.bin again triggers a re-download because LRU capacity is 24
  await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.equal(downloadsByUrl.get('/maps/aburra/packs/p_0_0.bin'), 2);
});

test('GeometryWorkerPool shares solved bridge groups across workers without echoing back to sender', () => {
  const workers: FakeGeometryWorker[] = [];
  const pool = new GeometryWorkerPool({
    workerCount: 2,
    workerFactory: () => {
      const w = new FakeGeometryWorker();
      workers.push(w);
      return w as unknown as Worker;
    },
  });

  try {
    const fakeGroup = {
      groupKey: 'bg_test_1',
      fingerprint: '0_0,1_0',
      maxBridgeLayer: 1,
      bridgeOsmIds: [101],
      segments: [],
      impossible: false,
      impossibleCause: null,
      minClearanceM: 5.5,
      maxRampSlopePct: 6,
      deckElevationByOsmId: {},
      bboxMinX: 0,
      bboxMaxX: 100,
      bboxMinZ: 0,
      bboxMaxZ: 100,
    } as unknown as SolvedBridgeGroup;

    // Worker 0 emits a newly solved bridge group
    workers[0].emitMessage({
      type: 'bridgeGroupsSolved',
      groups: [fakeGroup],
    });

    assert.equal(pool.getStats().sharedBridgeGroupCount, 1);
    assert.equal(
      workers[0].received.some((m) => m.type === 'injectBridgeGroups'),
      false,
      'Source worker must NOT receive its own echoed group'
    );
    const injected = workers[1].received.find((m) => m.type === 'injectBridgeGroups');
    assert.ok(injected, 'Peer worker 1 must receive shared bridge group');
    assert.equal((injected.groups as SolvedBridgeGroup[])[0].groupKey, 'bg_test_1');
  } finally {
    pool.dispose();
  }
});

test('GeometryWorkerPool isolates experimental bridge group broadcasts from classic cache', () => {
  const workers: FakeGeometryWorker[] = [];
  const pool = new GeometryWorkerPool({
    workerCount: 2,
    workerFactory: () => {
      const w = new FakeGeometryWorker();
      workers.push(w);
      return w as unknown as Worker;
    },
  });
  try {
    const expGroup: SolvedBridgeGroup = {
      groupKey: 'bg_exp_1',
      fingerprint: 'fp_exp_1',
      primaryLayer: 1,
      impossible: false,
      impossibleCause: null,
      minClearanceM: 5.5,
      maxRampSlopePct: 6,
      deckElevationByOsmId: {},
      bboxMinX: 0,
      bboxMaxX: 100,
      bboxMinZ: 0,
      bboxMaxZ: 100,
    } as unknown as SolvedBridgeGroup;

    workers[0].emitMessage({
      type: 'bridgeGroupsSolved',
      groups: [expGroup],
      experimental: true,
    });

    assert.equal(pool.getStats().sharedBridgeGroupCount, 0);
    assert.equal(
      workers[0].received.some((m) => m.type === 'injectBridgeGroups'),
      false,
      'Source worker must NOT receive its own echoed experimental group'
    );
    const injected = workers[1].received.find((m) => m.type === 'injectBridgeGroups');
    assert.ok(injected, 'Peer worker 1 must receive experimental bridge group');
    assert.equal(injected.experimental, true);
    assert.equal((injected.groups as SolvedBridgeGroup[])[0].groupKey, 'bg_exp_1');
  } finally {
    pool.dispose();
  }
});

