import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { runBake, selectTargetRegion } from './pipeline';
import {
  applyLockedBordersToDm,
  loadExistingNeighborEdges,
  readHeightTileGz,
  verifyAllTileBorders,
  writeHeightTileGz,
} from './terrain';
import { readGraphBin } from './graphBuilder';
import { HEIGHT_SAMPLES_PER_SIDE, tileCenterXZ, tileKey, xToLng, zToLat } from './geometry';
import { OverpassClient, buildCellOverpassQuery } from './osmClient';
import { normalizeStationName, parseOsmCatalog } from './topology';
import { buildBoundaryGridForTile } from './boundaries';
import { createTwoNeighborBakeFixture } from './fixtures/twoNeighborRegionsFixture';
import type { AburraManifest, LodSupertileData, OsmElement, RegionsFile, TileData } from './types';

const gunzipAsync = promisify(zlib.gunzip);

async function sha256(filePath: string): Promise<string> {
  const data = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function readTileJson(tilesDir: string, id: string): Promise<TileData> {
  const gz = await fs.readFile(path.join(tilesDir, `t_${id}.json.gz`));
  const raw = await gunzipAsync(gz);
  return JSON.parse(raw.toString('utf8')) as TileData;
}

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('two-neighbor offline bake: shared border exact, region A immutable, CSR graph connected, no duplicate border roads', async () => {
  const tmpDir = await makeTempDir('aburra-bake-test-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    // Bake region 1 (region-sur)
    const report1 = await runBake({
      regionArg: 'siguiente',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });

    assert.equal(report1.regionId, 'region-sur');
    assert.equal(report1.newTilesCount, 1);
    assert.equal(report1.nanTiles.length, 0);

    const tilesDir = path.join(outputDir, 'tiles');
    const southId = tileKey(fixture.southTile.ix, fixture.southTile.iz);
    const northId = tileKey(fixture.northTile.ix, fixture.northTile.iz);

    const southHeightPath = path.join(tilesDir, `h_${southId}.bin.gz`);
    const southJsonPath = path.join(tilesDir, `t_${southId}.json.gz`);
    const southHeightHashBefore = await sha256(southHeightPath);
    const southJsonHashBefore = await sha256(southJsonPath);

    // Bake region 2 (region-norte) using "siguiente"
    const report2 = await runBake({
      regionArg: 'siguiente',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:05:00Z'),
    });

    assert.equal(report2.regionId, 'region-norte');
    assert.equal(report2.newTilesCount, 1);
    assert.equal(report2.nanTiles.length, 0);
    assert.equal(report2.bridgesCount >= 1, true);
    assert.equal(report2.tunnelsCount >= 1, true);

    // 1. Existing region A tile files are untouched byte-for-byte
    assert.equal(await sha256(southHeightPath), southHeightHashBefore);
    assert.equal(await sha256(southJsonPath), southJsonHashBefore);

    // 2. Shared terrain border matches bit-for-bit (exact Int16 dm across all 126 border samples)
    const southDm = await readHeightTileGz(southHeightPath);
    const northDm = await readHeightTileGz(path.join(tilesDir, `h_${northId}.bin.gz`));
    assert.ok(southDm !== null && northDm !== null);
    if (!southDm || !northDm) throw new Error('Missing height tiles');
    const N = HEIGHT_SAMPLES_PER_SIDE;
    for (let cx = 0; cx < N; cx++) {
      const northBottom: number = northDm[(N - 1) * N + cx];
      const southTop: number = southDm[cx];
      assert.equal(northBottom, southTop, `Shared border mismatch at col ${cx}: north=${northBottom} south=${southTop}`);
    }

    // 3. Global CSR graph.bin.gz merges across both regions into a single connected network
    const graphGz = await fs.readFile(path.join(outputDir, 'graph.bin.gz'));
    const graph = await readGraphBin(graphGz);
    assert.ok(graph.nodeCount >= 10, `Expected >=10 merged graph nodes, got ${graph.nodeCount}`);
    assert.ok(graph.edgeCount >= 10, `Expected >=10 directed edges, got ${graph.edgeCount}`);
    assert.equal(report2.graphStats.largestComponentPct, 100);
    assert.ok(graph.names.includes('Avenida Regional'));
    assert.ok(graph.names.includes('Calle Frontera'));

    // 4. Collinear border road ("Calle Frontera") must NOT be emitted in renderRoads of BOTH tiles
    const southTile = await readTileJson(tilesDir, southId);
    const northTile = await readTileJson(tilesDir, northId);
    const southBorderRoads = southTile.renderRoads.filter((r) => r.name === 'Calle Frontera');
    const northBorderRoads = northTile.renderRoads.filter((r) => r.name === 'Calle Frontera');
    assert.equal(
      southBorderRoads.length + northBorderRoads.length,
      1,
      `Expected border road to appear in exactly 1 tile, got south=${southBorderRoads.length}, north=${northBorderRoads.length}`
    );

    // 5. Bridge, tunnel, metro viaduct, and station POI checks
    const bridge = northTile.renderRoads.find((r) => r.name === 'Puente Río');
    assert.ok(bridge && bridge.bridge);
    assert.ok(bridge.yDm && bridge.yDm.length >= 2);
    assert.ok(bridge.pillarsDm && bridge.pillarsDm.length >= 2);

    const tunnel = northTile.renderRoads.find((r) => r.name === 'Túnel Norte');
    assert.ok(tunnel && tunnel.tunnel);
    assert.ok(tunnel.tunnelPortalsDm && tunnel.tunnelPortalsDm.length >= 2);

    const metro = northTile.rail.find((r) => r.kind === 'subway');
    assert.ok(metro && metro.bridge && metro.pillarsDm && metro.pillarsDm.length >= 2);
    assert.ok(northTile.pois.some((p) => p.category === 'metro_station'));

    // 5b. Trees, street lamps, traffic signals, crossings, and plazas (Parque Principal NOT in green)
    assert.ok(southTile.trees && southTile.trees.some((t) => t.kind === 'tree'));
    assert.ok(southTile.trees && southTile.trees.some((t) => t.kind === 'tree_row' && t.ptsDm.length >= 4));
    assert.ok(southTile.streetLamps && southTile.streetLamps.length >= 1);
    assert.ok(southTile.trafficSignals && southTile.trafficSignals.length >= 1);
    assert.ok(southTile.crossings && southTile.crossings.some((c) => c.kind === 'crossing'));
    assert.ok(southTile.crossings && southTile.crossings.some((c) => c.kind === 'stop'));
    assert.ok(southTile.plazas && southTile.plazas.some((p) => p.name === 'Plaza Central'));
    assert.ok(southTile.plazas && southTile.plazas.some((p) => p.name.includes('Parque Principal')));
    assert.equal(southTile.green.some((g) => g.name.includes('Parque Principal')), false);
    assert.ok(southTile.green.some((g) => g.name === 'Parque Sur'));
    assert.ok(northTile.plazas && northTile.plazas.some((p) => p.name === 'Paseo Peatonal'));
    assert.equal(northTile.renderRoads.some((r) => r.name === 'Paseo Peatonal'), false);

    // 6. Manifest, LOD supertiles, base terrain index, and regions.json updates
    const manifest = JSON.parse(await fs.readFile(path.join(outputDir, 'manifest.json'), 'utf8')) as AburraManifest;
    assert.equal(manifest.regions.length, 2);
    assert.ok(manifest.tiles[southId]);
    assert.ok(manifest.tiles[northId]);
    assert.ok(manifest.attribution.length >= 2);
    // No duplicate municipality names (case-insensitive) and no empty barrio names
    const lowerMunis = manifest.municipalities.map((m) => m.toLowerCase());
    assert.equal(new Set(lowerMunis).size, lowerMunis.length);
    assert.equal(manifest.municipalities.includes('region-sur'), false);
    assert.equal(manifest.barrios.some((b) => b.trim() === ''), false);

    const lodFiles = await fs.readdir(path.join(outputDir, 'lod'));
    assert.ok(lodFiles.some((f) => f.endsWith('.json.gz')));
    const lodRaw = await gunzipAsync(await fs.readFile(path.join(outputDir, 'lod', lodFiles[0])));
    const lodData = JSON.parse(lodRaw.toString('utf8')) as LodSupertileData;
    assert.ok(lodData.volumes.length >= 1);

    const baseIndex = JSON.parse(await fs.readFile(path.join(outputDir, 'base', 'index.json'), 'utf8'));
    assert.equal(baseIndex.files.length, 4);

    const updatedRegions = JSON.parse(await fs.readFile(regionsPath, 'utf8')) as RegionsFile;
    assert.equal(updatedRegions.regiones[0].horneada?.tiles, 1);
    assert.equal(updatedRegions.regiones[0].horneada?.adminLevel, 6);
    assert.ok(updatedRegions.regiones[0].teletransporte !== null);
    assert.equal(updatedRegions.regiones[1].horneada?.tiles, 1);
    assert.ok(updatedRegions.regiones[1].teletransporte !== null);

    // Selecting "siguiente" when all regions are baked throws clearly
    assert.throws(() => selectTargetRegion(updatedRegions, 'siguiente'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ambiguous region boundary aborts without baking and writes candidate list to report.md', async () => {
  const tmpDir = await makeTempDir('aburra-bake-ambig-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    await assert.rejects(
      () =>
        runBake({
          regionArg: 'region-sur',
          outputDir,
          regionsPath,
          reportPath,
          baseSupertiles: { cols: 1, rows: 1 },
          providers: {
            ...fixture.providers,
            fetchBoundaries: async () => fixture.ambiguousBoundaries,
          },
        }),
      /múltiples coincidencias/
    );

    // No tiles written
    const tilesDir = path.join(outputDir, 'tiles');
    const files = await fs.readdir(tilesDir);
    assert.equal(files.length, 0);

    // report.md contains candidate table
    const reportMd = await fs.readFile(reportPath, 'utf8');
    assert.match(reportMd, /Relaciones administrativas candidatas/);
    assert.match(reportMd, /9501/);
    assert.match(reportMd, /9502/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('NaN elevation grid aborts bake and reports failing tile id', async () => {
  const tmpDir = await makeTempDir('aburra-bake-nan-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    await assert.rejects(
      () =>
        runBake({
          regionArg: 'region-sur',
          outputDir,
          regionsPath,
          reportPath,
          baseSupertiles: { cols: 1, rows: 1 },
          providers: {
            ...fixture.providers,
            sampleElevationGrid: async (_minX, _minZ, cols, rows) => {
              const arr = new Float32Array(cols * rows);
              arr.fill(1500);
              if (cols === HEIGHT_SAMPLES_PER_SIDE) arr[42] = Number.NaN;
              return arr;
            },
          },
        }),
      /NaN/
    );

    const reportMd = await fs.readFile(reportPath, 'utf8');
    assert.match(reportMd, /NaN/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('overpass query includes trees, street furniture, and plazas', () => {
  const q = buildCellOverpassQuery({ south: 6.08, west: -75.65, north: 6.10, east: -75.63 });
  assert.ok(q.includes('node["natural"="tree"]'));
  assert.ok(q.includes('way["natural"="tree_row"]'));
  assert.ok(q.includes('node["highway"~"^(street_lamp|traffic_signals|crossing|stop)$"]'));
  assert.ok(q.includes('way["place"="square"]'));
  assert.ok(q.includes('way["area:highway"]'));
  assert.ok(q.includes('way["highway"="pedestrian"]["area"="yes"]'));
});

test('rehornear regenerates only target region tiles and does not change a single byte of other region tiles', async () => {
  const tmpDir = await makeTempDir('aburra-bake-rebake-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    // Initial bake of both neighboring regions
    await runBake({
      regionArg: 'region-sur',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });
    await runBake({
      regionArg: 'region-norte',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:05:00Z'),
    });

    const tilesDir = path.join(outputDir, 'tiles');
    const southId = tileKey(fixture.southTile.ix, fixture.southTile.iz);
    const northId = tileKey(fixture.northTile.ix, fixture.northTile.iz);
    const northHPath = path.join(tilesDir, `h_${northId}.bin.gz`);
    const northTPath = path.join(tilesDir, `t_${northId}.json.gz`);
    const northHHashBefore = await sha256(northHPath);
    const northTHashBefore = await sha256(northTPath);

    // Re-bake ONLY region-sur using rehornear=true and slightly altered elevation provider
    // (untouched region-norte border MUST remain locked bit-for-bit!)
    const reReport = await runBake({
      regionArg: 'region-sur',
      rehornear: true,
      outputDir,
      regionsPath,
      reportPath,
      providers: {
        ...fixture.providers,
        sampleElevationGrid: async (minX, minZ, cols, rows, spacingM) => {
          const base = await fixture.providers.sampleElevationGrid(minX, minZ, cols, rows, spacingM);
          for (let i = 0; i < base.length; i++) base[i] += 12.0;
          return base;
        },
      },
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:10:00Z'),
    });

    assert.equal(reReport.regionId, 'region-sur');
    assert.equal(reReport.newTilesCount, 1);
    assert.equal(reReport.skippedExistingTiles, 0);

    // region-norte tile files must be byte-for-byte identical
    assert.equal(await sha256(northHPath), northHHashBefore);
    assert.equal(await sha256(northTPath), northTHashBefore);

    // Shared border between re-baked region-sur and untouched region-norte must still match bit-for-bit
    const southDm = await readHeightTileGz(path.join(tilesDir, `h_${southId}.bin.gz`));
    const northDm = await readHeightTileGz(northHPath);
    assert.ok(southDm !== null && northDm !== null);
    const N = HEIGHT_SAMPLES_PER_SIDE;
    for (let cx = 0; cx < N; cx++) {
      assert.equal(southDm![cx], northDm![(N - 1) * N + cx]);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('rehornear single region clears stale lowercase duplicate municipality and empty barrio', async () => {
  const tmpDir = await makeTempDir('aburra-bake-clean-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    await runBake({
      regionArg: 'region-sur',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });

    // Simulate legacy manifest containing lowercase "region-sur" + "Región Sur" and empty barrio ""
    const manifestPath = path.join(outputDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as AburraManifest;
    manifest.municipalities.push('region-sur');
    manifest.barrios.push('');
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    await runBake({
      regionArg: 'region-sur',
      rehornear: true,
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:15:00Z'),
    });

    const cleaned = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as AburraManifest;
    assert.deepEqual(cleaned.municipalities, ['Región Sur']);
    assert.equal(cleaned.barrios.includes(''), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('fetchCell ignores legacy cell_<celda>.json cache and stores under cell_<celda>_q<sha1_10>.json', async () => {
  const tmpDir = await makeTempDir('aburra-osm-cache-');
  const originalFetch = globalThis.fetch;
  try {
    const cacheDir = path.join(tmpDir, 'cache');
    const osmDir = path.join(cacheDir, 'osm');
    await fs.mkdir(osmDir, { recursive: true });

    const bbox = { south: 6.08, west: -75.65, north: 6.10, east: -75.63 };
    const cellKey = '3_4';
    const expectedQuery = buildCellOverpassQuery(bbox);
    const expectedHash = crypto.createHash('sha1').update(expectedQuery).digest('hex').slice(0, 10);
    const expectedFile = path.join(osmDir, `cell_${cellKey}_q${expectedHash}.json`);

    // Legacy cache file written by older query without trees/lamps/signals/plazas
    await fs.writeFile(
      path.join(osmDir, `cell_${cellKey}.json`),
      JSON.stringify({ elements: [{ type: 'node', id: 999999, lat: 6.09, lon: -75.64 }] }),
      'utf8'
    );

    let fetchCalls = 0;
    const requestedKeys: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      fetchCalls++;
      const body = String(init?.body ?? '');
      const params = new URLSearchParams(body);
      requestedKeys.push(params.get('data') ?? '');
      const isBoundaries = (params.get('data') ?? '').includes('boundary');
      const payload = isBoundaries
        ? { elements: [{ type: 'relation', id: 100, members: [], tags: { name: 'Test' } }] }
        : { elements: [{ type: 'node', id: 4242, lat: 6.09, lon: -75.64 }] };
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const client = new OverpassClient(cacheDir);
    const first = await client.fetchCell(bbox, cellKey);
    assert.equal(fetchCalls, 1, 'fetchCell must NOT reuse legacy cell_<celda>.json');
    assert.equal(first.elements[0].id, 4242);
    assert.equal(requestedKeys[0], expectedQuery);

    // Hashed cache file exists and is reused on second call
    await fs.access(expectedFile);
    const second = await client.fetchCell(bbox, cellKey);
    assert.equal(fetchCalls, 1, 'fetchCell should reuse matching hashed cache file');
    assert.equal(second.elements[0].id, 4242);

    // Boundaries cache key remains literally boundaries_aburra.json
    const boundaries = await client.fetchBoundaries();
    assert.equal(boundaries.elements[0].id, 100);
    await fs.access(path.join(osmDir, 'boundaries_aburra.json'));
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('rehornear leaves tiles owned by another region intact even if inside polygon and counts them in report', async () => {
  const tmpDir = await makeTempDir('aburra-bake-other-owner-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    // Bake both regions normally
    await runBake({
      regionArg: 'region-sur',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });
    await runBake({
      regionArg: 'region-norte',
      outputDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:05:00Z'),
    });

    const tilesDir = path.join(outputDir, 'tiles');
    const southId = tileKey(fixture.southTile.ix, fixture.southTile.iz);
    const northId = tileKey(fixture.northTile.ix, fixture.northTile.iz);
    const southHPath = path.join(tilesDir, `h_${southId}.bin.gz`);
    const southTPath = path.join(tilesDir, `t_${southId}.json.gz`);
    const southHHashBefore = await sha256(southHPath);
    const southTHashBefore = await sha256(southTPath);

    // Build overlapping boundaries where region-norte polygon ALSO covers southTile center
    const baseBoundaries = await fixture.providers.fetchBoundaries();
    const overlappingBoundaries = {
      elements: baseBoundaries.elements.map((el) => {
        if (el.type === 'relation' && el.tags?.name === 'Región Norte') {
          const surEl = baseBoundaries.elements.find(
            (x) => x.type === 'relation' && x.tags?.name === 'Región Sur'
          );
          if (surEl && surEl.type === 'relation') {
            const surGeom = surEl.members[0]?.geometry ?? [];
            const northGeom = el.members[0]?.geometry ?? [];
            const lats = [...surGeom, ...northGeom].map((p) => p.lat);
            const lons = [...surGeom, ...northGeom].map((p) => p.lon);
            const minLat = Math.min(...lats);
            const maxLat = Math.max(...lats);
            const minLon = Math.min(...lons);
            const maxLon = Math.max(...lons);
            return {
              ...el,
              members: [
                {
                  ...el.members[0],
                  geometry: [
                    { lat: minLat, lon: minLon },
                    { lat: minLat, lon: maxLon },
                    { lat: maxLat, lon: maxLon },
                    { lat: maxLat, lon: minLon },
                    { lat: minLat, lon: minLon },
                  ],
                },
              ],
            };
          }
        }
        return el;
      }),
    };

    const reReport = await runBake({
      regionArg: 'region-norte',
      rehornear: true,
      outputDir,
      regionsPath,
      reportPath,
      providers: {
        ...fixture.providers,
        fetchBoundaries: async () => overlappingBoundaries,
        sampleElevationGrid: async (minX, minZ, cols, rows, spacingM) => {
          const base = await fixture.providers.sampleElevationGrid(minX, minZ, cols, rows, spacingM);
          for (let i = 0; i < base.length; i++) base[i] += 15.0;
          return base;
        },
      },
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:20:00Z'),
    });

    assert.equal(reReport.newTilesCount, 1, 'Only region-norte tile should be regenerated');
    assert.equal(reReport.skippedOtherRegionTiles, 1, 'southTile owned by region-sur must be skipped');

    // southTile files must remain byte-for-byte untouched
    assert.equal(await sha256(southHPath), southHHashBefore);
    assert.equal(await sha256(southTPath), southTHashBefore);

    // Manifest ownership preserved and region-norte list excludes southTile
    const manifest = JSON.parse(await fs.readFile(path.join(outputDir, 'manifest.json'), 'utf8')) as AburraManifest;
    assert.equal(manifest.tiles[southId].region, 'region-sur');
    assert.equal(manifest.tiles[northId].region, 'region-norte');
    const northEntry = manifest.regions.find((r) => r.id === 'region-norte');
    assert.ok(northEntry);
    assert.equal(northEntry.tiles.includes(southId), false);
    assert.equal(northEntry.tiles.includes(northId), true);

    // Markdown report explicitly documents the skipped tile count
    const reportMd = await fs.readFile(reportPath, 'utf8');
    assert.match(reportMd, /Omitidos por pertenecer a otra región:\*\*\s*1/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('metro stations (railway & public_transport), rail line names from relation/ref, and main park promotion within 200 m of teleport', async () => {
  // Query includes public_transport=station and route relations for subway/light_rail/tram
  const q = buildCellOverpassQuery({ south: 6.1, west: -75.65, north: 6.12, east: -75.63 });
  assert.match(q, /node\["railway"="station"\]/);
  assert.match(q, /node\["public_transport"="station"\]/);
  assert.match(q, /relation\["route"~"\^\(subway\|light_rail\|tram\)\$"\]/);

  const tmpDir = await makeTempDir('aburra-bake-metro-plaza-');
  try {
    const fixture = createTwoNeighborBakeFixture();
    const outputDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');

    const { x: cx, z: cz } = tileCenterXZ(fixture.southTile.ix, fixture.southTile.iz);
    const regionsFile: RegionsFile = {
      ...fixture.regionsFile,
      regiones: fixture.regionsFile.regiones.map((r) =>
        r.id === 'region-sur'
          ? {
              ...r,
              teletransporte: { lat: zToLat(cz), lng: xToLng(cx) },
            }
          : r
      ),
    };
    await fs.writeFile(regionsPath, JSON.stringify(regionsFile, null, 2), 'utf8');

    // Note: use a place node matching the teleport center so resolveRegionTeleportFromPlaces keeps (cx, cz)
    const makeRect = (
      id: number,
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      tags: Record<string, string>
    ): OsmElement => ({
      type: 'way',
      id,
      nodes: [id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10 + 4, id * 10 + 1],
      tags,
      geometry: [
        { lat: zToLat(z0), lon: xToLng(x0) },
        { lat: zToLat(z0), lon: xToLng(x1) },
        { lat: zToLat(z1), lon: xToLng(x1) },
        { lat: zToLat(z1), lon: xToLng(x0) },
        { lat: zToLat(z0), lon: xToLng(x0) },
      ],
    });

    const extraElements: OsmElement[] = [
      // Region teleport place node right at tile center
      {
        type: 'node',
        id: 99001,
        lat: zToLat(cz),
        lon: xToLng(cx),
        tags: { place: 'town', name: 'La Estrella' },
      },
      // Metro station tagged railway=station + amenity (must become metro_station!)
      {
        type: 'node',
        id: 99101,
        lat: zToLat(cz + 60),
        lon: xToLng(cx - 120),
        tags: {
          railway: 'station',
          amenity: 'shelter',
          name: 'Estación La Estrella',
        },
      },
      // Metro station tagged public_transport=station WITH subway=yes (must become metro_station!)
      {
        type: 'node',
        id: 99102,
        lat: zToLat(cz - 60),
        lon: xToLng(cx - 120),
        tags: {
          public_transport: 'station',
          subway: 'yes',
          name: 'Estación Sabaneta',
        },
      },
      // Bus terminal / Metroplús station tagged public_transport=station WITHOUT rail tags -> bus_station
      {
        type: 'node',
        id: 99103,
        lat: zToLat(cz - 20),
        lon: xToLng(cx - 60),
        tags: {
          public_transport: 'station',
          bus: 'yes',
          name: 'Terminal del Sur',
        },
      },
      // Subway way with NO name or ref -> inherits name from route=subway relation
      {
        type: 'way',
        id: 99201,
        nodes: [992011, 992012],
        tags: { railway: 'subway', bridge: 'yes', layer: '1' },
        geometry: [
          { lat: zToLat(cz - 150), lon: xToLng(cx - 125) },
          { lat: zToLat(cz + 150), lon: xToLng(cx - 125) },
        ],
      },
      // Subway way with ref (no name) -> uses ref
      {
        type: 'way',
        id: 99202,
        nodes: [992021, 992022],
        tags: { railway: 'subway', ref: 'Línea B' },
        geometry: [
          { lat: zToLat(cz - 120), lon: xToLng(cx - 140) },
          { lat: zToLat(cz + 120), lon: xToLng(cx - 140) },
        ],
      },
      // Subway relation naming way 99201
      {
        type: 'relation',
        id: 99301,
        tags: { type: 'route', route: 'subway', name: 'Línea A' },
        members: [{ type: 'way', ref: 99201, role: '' }],
      },
      // Main park with custom name ("Parque La Estrella") within 200 m of teleport (dist ~ 40 m)
      makeRect(99401, cx + 25, cz - 20, cx + 75, cz + 20, {
        leisure: 'park',
        name: 'Parque La Estrella',
      }),
      // Distant park > 200 m away -> must remain in green
      makeRect(99402, cx + 215, cz + 180, cx + 240, cz + 210, {
        leisure: 'park',
        name: 'Parque Lejano',
      }),
    ];

    await runBake({
      regionArg: 'region-sur',
      outputDir,
      regionsPath,
      reportPath,
      providers: {
        ...fixture.providers,
        fetchCellOsm: async (bbox, cellKey) => {
          const base = await fixture.providers.fetchCellOsm(bbox, cellKey);
          return {
            elements: [
              ...base.elements.filter((el) => el.tags?.place !== 'town'),
              // Remove pre-existing fixture plazas inside region-sur so Parque La Estrella is closest
              ...extraElements,
            ].filter(
              (el) =>
                !(
                  el.type === 'way' &&
                  (el.tags?.place === 'square' ||
                    (el.tags?.leisure === 'park' && (el.tags?.name ?? '').includes('Parque Principal')))
                )
            ),
          };
        },
      },
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T13:00:00Z'),
    });

    const southId = tileKey(fixture.southTile.ix, fixture.southTile.iz);
    const tile = await readTileJson(path.join(outputDir, 'tiles'), southId);

    // 1. Only rail stations become metro_station; bus terminal becomes bus_station
    const metroPois = tile.pois.filter((p) => p.category === 'metro_station');
    assert.equal(metroPois.length, 2, `Expected 2 metro_station POIs, got ${JSON.stringify(tile.pois)}`);
    assert.ok(metroPois.some((p) => p.name === 'Estación La Estrella'));
    assert.ok(metroPois.some((p) => p.name === 'Estación Sabaneta'));
    assert.equal(
      metroPois.some((p) => p.name === 'Terminal del Sur'),
      false,
      'Bus terminal with public_transport=station must NOT be metro_station'
    );
    const busPois = tile.pois.filter((p) => p.category === 'bus_station');
    assert.equal(busPois.length, 1, `Expected 1 bus_station POI, got ${JSON.stringify(tile.pois)}`);
    assert.equal(busPois[0].name, 'Terminal del Sur');

    // 2. Rail line names inherited from route=subway relation and ref
    const lineA = tile.rail.find((r) => r.osmId === 99201);
    const lineB = tile.rail.find((r) => r.osmId === 99202);
    assert.ok(lineA, 'Expected way 99201 in tile.rail');
    assert.equal(lineA.name, 'Línea A');
    assert.ok(lineB, 'Expected way 99202 in tile.rail');
    assert.equal(lineB.name, 'Línea B');

    // 3. "Parque La Estrella" promoted to plazas and removed from green; "Parque Lejano" stays in green
    const plazas = tile.plazas ?? [];
    assert.ok(
      plazas.some((p) => p.name === 'Parque La Estrella'),
      'Parque La Estrella within 200 m of teleport must be promoted to plazas'
    );
    assert.equal(
      tile.green.some((g) => g.name === 'Parque La Estrella'),
      false,
      'Promoted Parque La Estrella must NOT remain in green'
    );
    assert.ok(
      tile.green.some((g) => g.name === 'Parque Lejano'),
      'Parque Lejano (> 200 m) must stay in green'
    );
    assert.equal(
      plazas.some((p) => p.name === 'Parque Lejano'),
      false,
      'Parque Lejano (> 200 m) must NOT be promoted to plazas'
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('metro stations detected from way, stop_area, and route=subway stop/platform members, deduplicated within 200 m, and unnamed uses nearest stop', () => {
  const q = buildCellOverpassQuery({ south: 6.1, west: -75.65, north: 6.12, east: -75.63 });
  assert.match(q, /way\["railway"="station"\]/);
  assert.match(q, /way\["public_transport"="station"\]/);
  assert.match(q, /relation\["public_transport"="stop_area"\]/);
  assert.match(q, /node\["railway"="halt"\]/);

  const makeRect = (
    id: number,
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    tags: Record<string, string>
  ): OsmElement => ({
    type: 'way',
    id,
    nodes: [id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10 + 4, id * 10 + 1],
    tags,
    geometry: [
      { lat: zToLat(z0), lon: xToLng(x0) },
      { lat: zToLat(z0), lon: xToLng(x1) },
      { lat: zToLat(z1), lon: xToLng(x1) },
      { lat: zToLat(z1), lon: xToLng(x0) },
      { lat: zToLat(z0), lon: xToLng(x0) },
    ],
  });

  const elements: OsmElement[] = [
    // 1. Station drawn as a way (railway=station + building=yes) + duplicate node "Itagüí" 30 m away -> 1 station
    makeRect(1001, -20, -10, 20, 10, {
      railway: 'station',
      building: 'yes',
      name: 'Estación Itagüí',
    }),
    {
      type: 'node',
      id: 1002,
      lat: zToLat(0),
      lon: xToLng(30),
      tags: { railway: 'station', name: 'Itagüí' },
    },

    // 2. Station represented ONLY as a public_transport=stop_area relation with a railway member -> 1 station
    {
      type: 'node',
      id: 2001,
      lat: zToLat(0),
      lon: xToLng(500),
      tags: { railway: 'stop', name: 'Envigado' },
    },
    makeRect(2002, 480, -12, 520, -4, {
      railway: 'platform',
      name: 'Andén Envigado',
    }),
    {
      type: 'relation',
      id: 2010,
      tags: { type: 'public_transport', public_transport: 'stop_area', name: 'Estación Envigado' },
      members: [
        { type: 'node', ref: 2001, role: 'stop' },
        { type: 'way', ref: 2002, role: 'platform' },
      ],
    },

    // 3. Station present ONLY as named "stop"/"platform" members inside route=subway -> 1 station (merged!)
    {
      type: 'node',
      id: 3001,
      lat: zToLat(0),
      lon: xToLng(1000),
      tags: { name: 'Estación Ayurá' },
    },
    {
      type: 'node',
      id: 3002,
      lat: zToLat(35),
      lon: xToLng(1020),
      tags: { name: 'Ayurá' },
    },
    {
      type: 'relation',
      id: 3010,
      tags: { type: 'route', route: 'subway', name: 'Línea A' },
      members: [
        { type: 'node', ref: 3001, role: 'stop' },
        { type: 'node', ref: 3002, role: 'platform' },
      ],
    },

    // 4. Unnamed railway=station way inside stop_area -> picks NEAREST named stop in same relation ("Sabaneta")
    makeRect(4001, 1480, -10, 1520, 10, {
      railway: 'station',
    }),
    {
      type: 'node',
      id: 4002,
      lat: zToLat(0),
      lon: xToLng(1515),
      tags: { railway: 'stop', name: 'Sabaneta' },
    },
    {
      type: 'node',
      id: 4003,
      lat: zToLat(0),
      lon: xToLng(1620),
      tags: { railway: 'stop', name: 'Parada Lejana' },
    },
    {
      type: 'relation',
      id: 4010,
      tags: { type: 'public_transport', public_transport: 'stop_area' },
      members: [
        { type: 'way', ref: 4001, role: '' },
        { type: 'node', ref: 4002, role: 'stop' },
        { type: 'node', ref: 4003, role: 'stop' },
      ],
    },

    // 5. Non-rail stop_area (bus only) -> MUST NOT become metro_station
    {
      type: 'node',
      id: 5001,
      lat: zToLat(400),
      lon: xToLng(0),
      tags: { highway: 'bus_stop', bus: 'yes', name: 'Terminal Norte' },
    },
    {
      type: 'relation',
      id: 5010,
      tags: { type: 'public_transport', public_transport: 'stop_area', name: 'Terminal Norte' },
      members: [{ type: 'node', ref: 5001, role: 'stop' }],
    },
  ];

  const catalog = parseOsmCatalog([{ elements }]);
  const metro = catalog.pois.filter((p) => p.category === 'metro_station');

  assert.equal(metro.length, 4, `Expected exactly 4 metro stations, got ${JSON.stringify(metro)}`);

  const itagui = metro.find((s) => s.name === 'Itagüí');
  assert.ok(itagui, 'Way station + duplicate node must merge keeping shortest name "Itagüí"');
  assert.ok(Math.abs(itagui.x - 0) < 1 && Math.abs(itagui.z - 0) < 1, 'Way station should use centroid');

  assert.ok(metro.some((s) => s.name === 'Estación Envigado'), 'stop_area station must exist once');
  assert.ok(metro.some((s) => s.name === 'Ayurá'), 'route=subway stop members must merge keeping shortest name "Ayurá"');
  assert.ok(metro.some((s) => s.name === 'Sabaneta'), 'Unnamed station must inherit nearest named stop');
  assert.equal(
    metro.some((s) => s.name === 'Parada Lejana'),
    false,
    'Farther stop name must not override nearest stop for unnamed station'
  );
  assert.equal(
    metro.some((s) => s.name === 'Terminal Norte'),
    false,
    'Bus-only stop_area must NOT be classified as metro_station'
  );
});

test('station normalization strips estacion/metro/de/del/la/el and merges Envigado duplicates keeping shortest name', () => {
  assert.equal(normalizeStationName('Envigado'), 'envigado');
  assert.equal(normalizeStationName('Estación del Metro Envigado'), 'envigado');
  assert.equal(normalizeStationName('Estación de Metro de la Estrella'), 'estrella');
  assert.equal(normalizeStationName('La Estrella'), 'estrella');
  assert.equal(normalizeStationName('Estación del Metro El Poblado'), 'poblado');

  const catalog = parseOsmCatalog([
    {
      elements: [
        // Exact Envigado case: ~2.4 m apart, one long name and one short name
        {
          type: 'node',
          id: 44685163,
          lat: zToLat(-49.3),
          lon: xToLng(-71.1),
          tags: { railway: 'station', name: 'Envigado' },
        },
        {
          type: 'node',
          id: 13968486423,
          lat: zToLat(-51.6),
          lon: xToLng(-71.9),
          tags: { railway: 'station', name: 'Estación del Metro Envigado' },
        },
        // La Estrella case: "Estación de Metro de la Estrella" vs "La Estrella"
        {
          type: 'node',
          id: 50001,
          lat: zToLat(600),
          lon: xToLng(0),
          tags: { railway: 'station', name: 'Estación de Metro de la Estrella' },
        },
        {
          type: 'node',
          id: 50002,
          lat: zToLat(620),
          lon: xToLng(10),
          tags: { railway: 'halt', name: 'La Estrella' },
        },
      ],
    },
  ]);

  const metro = catalog.pois.filter((p) => p.category === 'metro_station');
  assert.equal(metro.length, 2, `Expected 2 merged stations, got ${JSON.stringify(metro)}`);
  assert.ok(metro.some((s) => s.name === 'Envigado'), 'Envigado duplicate must keep shortest name "Envigado"');
  assert.ok(
    metro.some((s) => s.name === 'La Estrella'),
    'La Estrella duplicate must keep shortest name "La Estrella"'
  );
});

test('parseOsmCatalog excludes railway:historic, historic=railway_station, disused:railway, and abandoned:railway from metro_station', () => {
  const catalog = parseOsmCatalog([
    {
      elements: [
        {
          type: 'node',
          id: 9001,
          lat: zToLat(0),
          lon: xToLng(0),
          tags: { railway: 'station', 'railway:historic': 'station', name: 'Estación Histórica' },
        },
        {
          type: 'node',
          id: 9002,
          lat: zToLat(300),
          lon: xToLng(0),
          tags: {
            railway: 'station',
            historic: 'railway_station',
            name: 'Antigua Estación de Bello del Ferrocarril',
          },
        },
        {
          type: 'node',
          id: 9003,
          lat: zToLat(600),
          lon: xToLng(0),
          tags: { railway: 'station', 'disused:railway': 'station', name: 'Estación En Desuso' },
        },
        {
          type: 'way',
          id: 9004,
          nodes: [9010, 9011, 9012, 9013],
          geometry: [
            { lat: zToLat(900), lon: xToLng(0) },
            { lat: zToLat(900), lon: xToLng(20) },
            { lat: zToLat(920), lon: xToLng(20) },
            { lat: zToLat(920), lon: xToLng(0) },
          ],
          tags: {
            railway: 'station',
            'abandoned:railway': 'station',
            name: 'Estación Abandonada',
          },
        },
        {
          type: 'node',
          id: 9005,
          lat: zToLat(1200),
          lon: xToLng(0),
          tags: { railway: 'station', subway: 'yes', name: 'Bello' },
        },
      ],
    },
  ]);

  const metroNames = catalog.pois
    .filter((p) => p.category === 'metro_station')
    .map((p) => p.name);
  assert.deepEqual(metroNames, ['Bello']);
});

test('diagonal neighbor corners lock exact height, verifyAllTileBorders detects diffs, and runBake fails on mismatch', async () => {
  const tmpDir = await makeTempDir('aburra-corner-test-');
  try {
    const N = HEIGHT_SAMPLES_PER_SIDE;
    const tilesDir = path.join(tmpDir, 'tiles');
    await fs.mkdir(tilesDir, { recursive: true });

    // Replicate 32_45 (NE diagonal) baked before 31_46, then 32_46
    const g3245 = new Int16Array(N * N).fill(12400);
    g3245[(N - 1) * N] = 12655; // SW corner shared with 31_46.NE and 32_46.NW
    await writeHeightTileGz(path.join(tilesDir, `h_${tileKey(32, 45)}.bin.gz`), g3245);

    const edges3146 = await loadExistingNeighborEdges(tilesDir, 31, 46);
    assert.equal(edges3146.north, null);
    assert.equal(edges3146.east, null);
    assert.equal(edges3146.ne, 12655, 'Must lock NE diagonal corner from 32_45.SW');

    const g3146 = new Int16Array(N * N).fill(12653);
    applyLockedBordersToDm(g3146, edges3146);
    assert.equal(g3146[N - 1], 12655, '31_46.NE must copy 32_45.SW exactly');
    await writeHeightTileGz(path.join(tilesDir, `h_${tileKey(31, 46)}.bin.gz`), g3146);

    const edges3246 = await loadExistingNeighborEdges(tilesDir, 32, 46);
    const g3246 = new Int16Array(N * N).fill(12500);
    applyLockedBordersToDm(g3246, edges3246);
    assert.equal(g3246[0], 12655, '32_46.NW must match both 32_45.SW and 31_46.NE');
    await writeHeightTileGz(path.join(tilesDir, `h_${tileKey(32, 46)}.bin.gz`), g3246);

    const cleanCheck = await verifyAllTileBorders(tilesDir, ['32_45', '31_46', '32_46']);
    assert.equal(cleanCheck.edgeDiffs, 0);
    assert.equal(cleanCheck.cornerDiffs, 0);
    assert.equal(cleanCheck.checkedEdges, 2);
    assert.equal(cleanCheck.checkedCorners, 1);

    // Inject the real 0.2 m (2 dm) corner mismatch and confirm verification catches it
    g3146[N - 1] = 12653;
    await writeHeightTileGz(path.join(tilesDir, `h_${tileKey(31, 46)}.bin.gz`), g3146);
    const badCheck = await verifyAllTileBorders(tilesDir, ['32_45', '31_46', '32_46']);
    assert.equal(badCheck.edgeDiffs, 1);
    assert.equal(badCheck.cornerDiffs, 1);
    assert.ok(badCheck.mismatches.some((m) => m.includes('31_46') && m.includes('32_46')));

    // Confirm runBake fails and writes border mismatch report when an existing border differs
    const fixture = createTwoNeighborBakeFixture();
    const outDir = path.join(tmpDir, 'out');
    const regionsPath = path.join(tmpDir, 'regions.json');
    const reportPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    const okReport = await runBake({
      regionArg: 'region-sur',
      outputDir: outDir,
      regionsPath,
      reportPath,
      cacheDir: path.join(tmpDir, 'cache'),
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });
    assert.equal(okReport.borderCheck?.edgeDiffs, 0);
    assert.equal(okReport.borderCheck?.cornerDiffs, 0);
    const okMd = await fs.readFile(reportPath, 'utf8');
    assert.match(okMd, /Verificación de bordes y esquinas.*0 diferencias en bordes.*0 diferencias en esquinas/);

    // Bake region-norte too so guaranteed shared borders exist, then corrupt one corner sample
    await runBake({
      regionArg: 'region-norte',
      outputDir: outDir,
      regionsPath,
      reportPath,
      cacheDir: path.join(tmpDir, 'cache'),
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:30Z'),
    });
    const allIds = Object.keys(
      (JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8')) as AburraManifest).tiles
    );
    const pairH = allIds.find((tid) => {
      const [ix, iz] = tid.split('_').map(Number);
      return allIds.includes(tileKey(ix + 1, iz));
    });
    const pairV = allIds.find((tid) => {
      const [ix, iz] = tid.split('_').map(Number);
      return allIds.includes(tileKey(ix, iz + 1));
    });
    const targetId = pairH ?? pairV;
    assert.ok(targetId, 'Fixture must have at least two adjacent tiles');
    const targetPath = path.join(outDir, 'tiles', `h_${targetId}.bin.gz`);
    const corrupted = (await readHeightTileGz(targetPath))!;
    const corruptIdx = pairH ? N - 1 : (N - 1) * N;
    corrupted[corruptIdx] += 2;
    await writeHeightTileGz(targetPath, corrupted);

    await assert.rejects(
      () =>
        runBake({
          regionArg: 'region-norte',
          outputDir: outDir,
          regionsPath,
          reportPath,
          cacheDir: path.join(tmpDir, 'cache'),
          providers: fixture.providers,
          baseSupertiles: { cols: 2, rows: 2 },
          now: new Date('2026-12-21T12:01:00Z'),
        }),
      /diferencias de altura en bordes\/esquinas/
    );
    const failMd = await fs.readFile(reportPath, 'utf8');
    assert.match(failMd, /Diferencias de bordes y esquinas/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildBoundaryGridForTile only interns fallbackMunicipality when a cell misses all real boundaries', () => {
  const municipalities: string[] = [];
  const barrios: string[] = [];
  const poly = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ] as const;
  const grid = buildBoundaryGridForTile(
    0,
    0,
    10,
    50,
    [
      {
        id: 1,
        nombre: 'Medellín',
        adminLevel: 6,
        polygons: [[poly.map(([x, z]) => [x, z] as [number, number])]],
        bboxXZ: { minX: 0, maxX: 1000, minZ: 0, maxZ: 1000 },
      },
    ],
    municipalities,
    barrios,
    'Medellín: Belén y Guayabal'
  );
  assert.deepEqual(municipalities, ['Medellín']);
  assert.ok(grid.municipalityIds.every((id) => id === 0));
});
