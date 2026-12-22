import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { runBake } from '../../../tools/bake-aburra/pipeline';
import { createTwoNeighborBakeFixture } from '../../../tools/bake-aburra/fixtures/twoNeighborRegionsFixture';
import { tileCenterXZ, tileKey, tileToSupertile, supertileKey } from '../../../tools/bake-aburra/geometry';
import {
  TileStreamer,
  computeGraphPathLengthM,
  createGraphAStarScratch,
  decodeGraphBin,
  decodeHeightGrid,
  decompressIfGzip,
  findNearestGraphNode,
  findShortestGraphPath,
  getStreamingBudgets,
  handleWorkerLoadRequest,
  isGzipBytes,
  parseTileData,
  resolveSectorNameFromTile,
  type AburraManifest,
} from './index';

const gunzipAsync = promisify(zlib.gunzip);

function makeDiskFetchBytes(rootDir: string): (url: string) => Promise<Uint8Array> {
  return async (url: string) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const full = path.join(rootDir, rel);
    const buf = await fs.readFile(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

async function bakeFixtureIntoTemp(): Promise<{
  tmpDir: string;
  outDir: string;
  southCenter: { x: number; z: number };
  northCenter: { x: number; z: number };
  southKey: string;
  northKey: string;
  supertileId: string;
}> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aburra-f4-test-'));
  const outDir = path.join(tmpDir, 'out');
  const regionsPath = path.join(tmpDir, 'regions.json');
  const reportPath = path.join(tmpDir, 'report.md');
  const fixture = createTwoNeighborBakeFixture();
  await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

  await runBake({
    regionArg: 'siguiente',
    outputDir: outDir,
    regionsPath,
    reportPath,
    providers: fixture.providers,
    baseSupertiles: { cols: 2, rows: 2 },
    now: new Date('2026-12-21T12:00:00Z'),
  });
  await runBake({
    regionArg: 'siguiente',
    outputDir: outDir,
    regionsPath,
    reportPath,
    providers: fixture.providers,
    baseSupertiles: { cols: 2, rows: 2 },
    now: new Date('2026-12-21T12:05:00Z'),
  });

  const southKey = tileKey(fixture.southTile.ix, fixture.southTile.iz);
  const northKey = tileKey(fixture.northTile.ix, fixture.northTile.iz);
  const st = tileToSupertile(fixture.southTile.ix, fixture.southTile.iz);
  return {
    tmpDir,
    outDir,
    southCenter: tileCenterXZ(fixture.southTile.ix, fixture.southTile.iz),
    northCenter: tileCenterXZ(fixture.northTile.ix, fixture.northTile.iz),
    southKey,
    northKey,
    supertileId: supertileKey(st.sx, st.sz),
  };
}

test('gzip helper detects magic bytes and skips decompression for already-decoded payloads', async () => {
  const plain = new TextEncoder().encode('{"ok":true}');
  assert.equal(isGzipBytes(plain), false);
  const passthrough = await decompressIfGzip(plain);
  assert.deepEqual(passthrough, plain);

  const gzBuf = zlib.gzipSync(plain);
  const gzBytes = new Uint8Array(gzBuf.buffer, gzBuf.byteOffset, gzBuf.byteLength);
  assert.equal(isGzipBytes(gzBytes), true);
  const restored = await decompressIfGzip(gzBytes);
  assert.deepEqual(restored, plain);
});

test('F4 worker handler decodes fixture manifest, tile, height, lod, base, and graph with unique transferables', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const fetchBytes = makeDiskFetchBytes(fx.outDir);

    // Manifest
    const manifestRes = await handleWorkerLoadRequest(
      { type: 'load', requestId: 1, kind: 'manifest', url: '/maps/aburra/manifest.json' },
      fetchBytes
    );
    assert.equal(manifestRes.response.type, 'ok');
    assert.equal(manifestRes.response.kind, 'manifest');
    const manifest: AburraManifest = (manifestRes.response as { manifest: AburraManifest }).manifest;
    assert.equal(manifest.regions.length, 2);

    // Tile (gzipped) AND already-decompressed passthrough
    const tileRes = await handleWorkerLoadRequest(
      { type: 'load', requestId: 2, kind: 'tile', key: fx.southKey, url: `/maps/aburra/tiles/t_${fx.southKey}.json.gz` },
      fetchBytes
    );
    assert.equal(tileRes.response.type, 'ok');
    const rawTileGz = await fetchBytes(`/maps/aburra/tiles/t_${fx.southKey}.json.gz`);
    const rawTileUnzipped = new Uint8Array(await gunzipAsync(rawTileGz));
    const tileUnzippedRes = await handleWorkerLoadRequest(
      { type: 'load', requestId: 3, kind: 'tile', key: fx.southKey, url: 'mem://plain-tile' },
      async () => rawTileUnzipped
    );
    assert.equal(tileUnzippedRes.response.type, 'ok');

    // Height grid: transferable buffers must be unique and non-empty
    const hRes = await handleWorkerLoadRequest(
      {
        type: 'load',
        requestId: 4,
        kind: 'height',
        key: fx.southKey,
        url: `/maps/aburra/tiles/h_${fx.southKey}.bin.gz`,
        samplesPerSide: 126,
        heightBase: manifest.heightBase,
      },
      fetchBytes
    );
    assert.equal(hRes.response.type, 'ok');
    assert.equal(hRes.transferables.length, 2);
    assert.equal(new Set(hRes.transferables).size, 2);

    // LOD supertile
    const lodRes = await handleWorkerLoadRequest(
      {
        type: 'load',
        requestId: 5,
        kind: 'lod',
        key: fx.supertileId,
        url: `/maps/aburra/lod/l_${fx.supertileId}.json.gz`,
      },
      fetchBytes
    );
    assert.equal(lodRes.response.type, 'ok');

    // Base supertile
    const bRes = await handleWorkerLoadRequest(
      {
        type: 'load',
        requestId: 6,
        kind: 'base',
        key: '0_0',
        url: '/maps/aburra/base/b_0_0.bin.gz',
        samplesPerSide: 101,
        heightBase: manifest.heightBase,
      },
      fetchBytes
    );
    assert.equal(bRes.response.type, 'ok');
    assert.equal(bRes.transferables.length, 2);

    // Graph binary: single shared ArrayBuffer must appear only ONCE in transferables
    const gRes = await handleWorkerLoadRequest(
      { type: 'load', requestId: 7, kind: 'graph', url: '/maps/aburra/graph.bin.gz' },
      fetchBytes
    );
    assert.equal(gRes.response.type, 'ok');
    assert.equal(gRes.transferables.length, 1);
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('TileStreamer loads fixture rings, heightAt falls back to base terrain, and border heights match', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
    });

    await streamer.init();
    assert.ok(streamer.getManifest() !== null);
    assert.ok(streamer.getBaseIndex() !== null);
    assert.ok(streamer.getGraph() !== null);

    // Before streaming any fine tile, heightAt returns null
    assert.equal(streamer.heightAt(fx.southCenter.x, fx.southCenter.z), null);

    // Load at south tile center
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();

    assert.equal(streamer.getTileRing(fx.southKey), 'near');
    assert.equal(streamer.getTileRing(fx.northKey), 'near');
    assert.equal(streamer.isPositionReady(fx.southCenter.x, fx.southCenter.z), true);

    const fineY = streamer.heightAt(fx.southCenter.x, fx.southCenter.z);
    assert.ok(fineY !== null && Number.isFinite(fineY));

    // Sample shared border from both sides (south top edge vs north bottom edge)
    const borderZ = (fx.southCenter.z + fx.northCenter.z) * 0.5;
    const yJustSouth = streamer.heightAt(fx.southCenter.x, borderZ + 0.05);
    const yJustNorth = streamer.heightAt(fx.southCenter.x, borderZ - 0.05);
    assert.ok(yJustSouth !== null && yJustNorth !== null);
    assert.ok(
      Math.abs(yJustSouth! - yJustNorth!) < 0.25,
      `Expected continuous border height, got south=${yJustSouth}, north=${yJustNorth}`
    );

    // Check base terrain fallback at a point inside base supertile 0_0 (outside any baked fine tile)
    const baseIdx = streamer.getBaseIndex()!;
    const farUnbakedX = baseIdx.gridOriginXZ.minX + 500;
    const farUnbakedZ = baseIdx.gridOriginXZ.minZ + 500;
    // Update far enough to bring base 0_0 into far ring
    streamer.update(farUnbakedX, farUnbakedZ, 0, 0, false);
    await streamer.waitForIdle();
    assert.equal(streamer.isInsidePlayableArea(farUnbakedX, farUnbakedZ), false);
    const fallbackY = streamer.heightAt(farUnbakedX, farUnbakedZ);
    assert.ok(fallbackY !== null && Number.isFinite(fallbackY), 'Expected base terrain fallback elevation');

    // sectorNameAt reads boundaryGrid cleanly
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();
    const sector = streamer.sectorNameAt(fx.southCenter.x, fx.southCenter.z);
    assert.ok(sector.length > 0, `Expected non-empty sectorNameAt, got "${sector}"`);

    // Binary-heap A* routes across both fixture regions
    const graph = streamer.getGraph()!;
    const startNode = findNearestGraphNode(graph, fx.southCenter.x, fx.southCenter.z);
    const goalNode = findNearestGraphNode(graph, fx.northCenter.x, fx.northCenter.z);
    assert.ok(startNode >= 0 && goalNode >= 0 && startNode !== goalNode);
    const scratch = createGraphAStarScratch(graph.nodeCount);
    const t0 = performance.now();
    const pathNodes = findShortestGraphPath(graph, startNode, goalNode, scratch);
    const elapsedMs = performance.now() - t0;
    assert.ok(pathNodes && pathNodes.length >= 2, 'Expected valid cross-region A* path');
    assert.ok(computeGraphPathLengthM(graph, pathNodes!) > 100);
    assert.ok(elapsedMs < 50, `Expected A* < 50ms, took ${elapsedMs.toFixed(2)}ms`);

    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('TileStreamer applies ring hysteresis and velocity lookahead preload', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
      budgets: {
        nearTileRadius: 0,
        nearRadiusM: 400,
        midRadiusM: 900,
        farRadiusM: 3000,
        hysteresisM: 250,
      },
    });
    await streamer.init({ loadGraph: false, loadBaseIndex: false });

    // Load south tile into near ring
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    assert.equal(streamer.getTileRing(fx.southKey), 'near');

    // Move 450 m south of south tile edge (past nearRadiusM=400, wait: edge dist=450 > 400, <= 400+250=650!)
    const southEdgeZ = fx.southCenter.z + 250;
    streamer.update(fx.southCenter.x, southEdgeZ + 450, 0, 0, false);
    assert.equal(
      streamer.getTileRing(fx.southKey),
      'near',
      'Tile inside hysteresis band (r < d <= r+250) must stay in near ring'
    );

    // Move past nearKeep (700 m from south edge > 650 m, <= 900 m mid)
    streamer.update(fx.southCenter.x, southEdgeZ + 700, 0, 0, false);
    assert.equal(streamer.getTileRing(fx.southKey), 'mid');

    // Move past midKeep (1200 m from south edge > 1150 m) -> drops to none
    streamer.update(fx.southCenter.x, southEdgeZ + 1200, 0, 0, false);
    assert.equal(streamer.getTileRing(fx.southKey), 'none');

    // At 520 m south of tile edge: standing still is 'mid' (>400, <=900); driving NORTH at 30 m/s
    // (108 km/h, 6 s horizon = 180 m lookahead) shifts focus to 340 m -> preloads into 'near'.
    streamer.update(fx.southCenter.x, southEdgeZ + 520, 0, 0, false);
    assert.equal(streamer.getTileRing(fx.southKey), 'mid');
    streamer.update(fx.southCenter.x, southEdgeZ + 520, 0, -30, true);
    const stats = streamer.getStats();
    assert.ok(
      Math.abs(stats.lookaheadZ - (southEdgeZ + 520 - 180)) < 0.01,
      `Expected 180 m north lookahead shift, got ${stats.lookaheadZ - (southEdgeZ + 520)}`
    );
    assert.equal(
      streamer.getTileRing(fx.southKey),
      'near',
      'Expected fast vehicle approaching from south to preload tile into near ring'
    );

    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('TileStreamer evicts oldest inactive entries strictly in LRU order while pinning active rings', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const evictedTiles: string[] = [];
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
      budgets: {
        nearTileRadius: 0,
        nearRadiusM: 100,
        midRadiusM: 200,
        farRadiusM: 100,
        hysteresisM: 50,
        maxCacheBytes: 1024, // Tiny cap so inactive entries evict immediately
      },
      callbacks: {
        onTileEvicted: (key) => evictedTiles.push(key),
      },
    });
    await streamer.init({ loadGraph: false, loadBaseIndex: false });

    // Load south tile (pinned while player stands on it)
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();
    assert.ok(streamer.getTile(fx.southKey) !== null, 'Active ring tile must remain pinned despite tiny cache cap');

    // Move far away so south tile exits all rings -> evicted immediately by LRU
    streamer.update(fx.southCenter.x + 15000, fx.southCenter.z + 15000, 0, 0, false);
    assert.equal(streamer.getTileRing(fx.southKey), 'none');
    assert.equal(streamer.getTile(fx.southKey), null);
    assert.equal(streamer.getHeightGrid(fx.southKey), null);
    assert.ok(evictedTiles.includes(fx.southKey));
    assert.ok(streamer.getStats().evictions >= 2);

    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('aburraReaders validate malformed buffers and preset streaming budgets scale cleanly', () => {
  assert.throws(() => decodeHeightGrid(new Uint8Array(10), 126, 1300));
  assert.throws(() => decodeGraphBin(new Uint8Array([0, 1, 2, 3])));
  assert.throws(() => parseTileData('{"id":"0_0"}'));

  const low = getStreamingBudgets('low');
  const med = getStreamingBudgets('medium');
  const ultra = getStreamingBudgets('ultra');
  assert.ok(low.maxCacheBytes < med.maxCacheBytes && med.maxCacheBytes < ultra.maxCacheBytes);
  assert.equal(med.hysteresisM, 250);
  assert.equal(med.midRadiusM, 2500);
  assert.equal(med.farRadiusM, 8000);

  // Empty barrio name gracefully falls back to municipality only
  const label = resolveSectorNameFromTile(
    {
      id: '0_0',
      ix: 0,
      iz: 0,
      centerX: 250,
      centerZ: 250,
      region: 'caldas',
      renderRoads: [],
      graphEdges: [],
      buildings: [],
      water: [],
      green: [],
      rail: [],
      pois: [],
      boundaryGrid: {
        cellSizeM: 50,
        cols: 1,
        rows: 1,
        municipalityIds: [0],
        barrioIds: [0],
      },
    },
    500,
    ['Caldas'],
    [''],
    250,
    250
  );
  assert.equal(label, 'Caldas');
});

test('parseTileData discards legacy railway metro_station POIs containing antigua or ferrocarril', () => {
  const tile = parseTileData({
    id: '27_10',
    ix: 27,
    iz: 10,
    centerX: 0,
    centerZ: 0,
    region: 'bello',
    pois: [
      {
        osmId: 1,
        name: 'Antigua Estación de Bello del Ferrocarril',
        category: 'metro_station',
        xDm: 10,
        zDm: 20,
      },
      {
        osmId: 2,
        name: 'Bello',
        category: 'metro_station',
        xDm: 30,
        zDm: 40,
      },
      {
        osmId: 3,
        name: 'Museo del Ferrocarríl',
        category: 'museum',
        xDm: 50,
        zDm: 60,
      },
    ],
    boundaryGrid: {
      cellSizeM: 50,
      cols: 1,
      rows: 1,
      municipalityIds: [0],
      barrioIds: [-1],
    },
  });

  const metroNames = tile.pois
    .filter((p) => p.category === 'metro_station')
    .map((p) => p.name);
  assert.deepEqual(metroNames, ['Bello']);
  assert.ok(tile.pois.some((p) => p.name === 'Museo del Ferrocarríl' && p.category === 'museum'));
});

test('real baked Caldas graph.bin.gz decodes and runs A* in under 50ms when present', async () => {
  const realDir = path.resolve(process.cwd(), 'public', 'maps', 'aburra');
  try {
    await fs.access(path.join(realDir, 'manifest.json'));
  } catch {
    return; // Skip silently if repo has no baked public data
  }

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    disableWorker: true,
    fetchBytes: makeDiskFetchBytes(realDir),
  });
  await streamer.init();

  const graph = streamer.getGraph();
  assert.ok(graph && graph.nodeCount > 0 && graph.edgeCount > 0);
  const start = 0;
  const goal = Math.min(graph!.nodeCount - 1, Math.floor(graph!.nodeCount * 0.75));
  const scratch = createGraphAStarScratch(graph!.nodeCount);
  const t0 = performance.now();
  findShortestGraphPath(graph!, start, goal, scratch);
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `Expected real Caldas A* < 50ms, took ${ms.toFixed(2)}ms`);

  streamer.dispose();
});
