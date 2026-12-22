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
  GEOMETRY_GENERATOR_VERSION,
  cloneSerializableBundle,
  collectBundleTransferables,
  computeGeometryCacheKey,
  estimateSerializedBundleBytes,
  fastBytesHashHex,
  toSerializableMidBundle,
  toSerializableNearBundle,
  type GeometryCacheStore,
  type SerializableTileBundle,
} from './geometryCache';
import { handleGeometryBuildRequest } from './geometryWorker';
import { GeometryWorkerPool, computeGeometryWorkerCount } from './geometryWorkerPool';
import { parseMapPack, readMapPackEntryCopy } from './mapPacks';
import type { AburraManifest, DecodedGraphBin, DecodedHeightGrid, TileData } from './types';
import { AburraStreamingWorld } from '../../game3d/AburraStreamingWorld';
import { createValleWorldProps3D } from '../../game3d/aburraWorldAdapter';
import type { AburraMaterialBundle } from '../../game3d/aburraWorldMaterials';
import { StartupProgressAggregator } from '../../game3d/startupProgress';
import { TreeSystem } from '../../game3d/trees/TreeSystem';
import { ABURRA_CALDAS_SPAWN, ABURRA_VALLEY_ORIGIN } from '../aburraConfig';
import type { TileStreamer } from './TileStreamer';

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

function createMemoryGeometryCache(maxBytes = 150 * 1024 * 1024): {
  store: GeometryCacheStore;
  entries: Map<string, { bundle: SerializableTileBundle; byteLength: number; lastUsedMs: number }>;
  stats: { hits: number; misses: number; sets: number; clears: number };
} {
  let seq = 1;
  const entries = new Map<string, { bundle: SerializableTileBundle; byteLength: number; lastUsedMs: number }>();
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
      return cloneSerializableBundle(found.bundle);
    },
    async set(key, bundle, byteLength) {
      const bl = byteLength ?? estimateSerializedBundleBytes(bundle);
      if (bl > maxBytes) return false;
      stats.sets++;
      entries.set(key, {
        bundle: cloneSerializableBundle(bundle),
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
  const pool = new GeometryWorkerPool({
    disableWorkers: true,
    customBuildHandler: (req, graph) => {
      workerCalls++;
      return handleGeometryBuildRequest(req, graph).response;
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

  // Run 1: cache miss -> calls worker and saves
  const w1 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
  });
  w1.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 25));
  w1.flushBuildQueue(1, 16);
  assert.equal(workerCalls, 1);
  assert.equal(mem.stats.sets, 1);
  assert.equal(w1.getPerfCounters().geometryCacheMisses, 1);
  assert.equal(w1.getPerfCounters().geometryCacheHits, 0);
  w1.dispose();

  // Run 2: same pack hash & version -> cache hit, worker NOT called!
  const w2 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
  });
  w2.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 25));
  w2.flushBuildQueue(1, 16);
  assert.equal(workerCalls, 1, 'Cache hit must bypass worker');
  assert.equal(w2.getPerfCounters().geometryCacheHits, 1);
  assert.equal(w2.hasMountedTile('0_0', 'near'), true);
  w2.dispose();

  // Run 3: pack hash changed -> cache invalidates and rebuilds via worker!
  activePackHash = hashB;
  const w3 = new AburraStreamingWorld({
    scene: new THREE.Scene(),
    streamer,
    materials: makeHeadlessMaterials(),
    geometryPool: pool,
    geometryCache: mem.store,
  });
  w3.syncFromStreamer();
  await new Promise((r) => setTimeout(r, 25));
  w3.flushBuildQueue(1, 16);
  assert.equal(workerCalls, 2, 'Changed pack hash must invalidate cache and call worker');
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
