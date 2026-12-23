import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type RawNonIndexedGeometryData,
} from './aburraGeometry';
import {
  decodeGraphBin,
  decodeHeightGrid,
  parseAburraManifest,
  parseTileData,
} from './aburraReaders';
import { parseMapPack, readMapPackEntryCopy } from './mapPacks';
import { computeGeometryCacheKey, toSerializableNearBundle } from './geometryCache';
import {
  TileEditStore,
  applyEditsToTileData,
  computeTileEditHash,
  labRoadIdToNumericOsmId,
  parseTileEditFileJson,
} from './roadEdits';
import type { AburraManifest, DecodedGraphBin, DecodedHeightGrid, TileData } from './types';

const MAP_DIR = path.resolve(process.cwd(), 'public/maps/aburra');

function loadRealPackEntry(ix: number, iz: number, entryName: string): Uint8Array | null {
  const sx = Math.floor(ix / 4);
  const sz = Math.floor(iz / 4);
  const packPath = path.join(MAP_DIR, 'packs', `p_${sx}_${sz}.bin`);
  if (!fs.existsSync(packPath)) return null;
  const pack = parseMapPack(new Uint8Array(fs.readFileSync(packPath)));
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

function assertLayerEqual(
  a: RawNonIndexedGeometryData | null | undefined,
  b: RawNonIndexedGeometryData | null | undefined,
  label: string
) {
  assert.equal(Boolean(a), Boolean(b), `${label} presence mismatch`);
  if (!a || !b) return;
  assert.deepEqual(Array.from(a.positions), Array.from(b.positions), `${label} positions differ`);
  assert.deepEqual(Array.from(a.normals), Array.from(b.normals), `${label} normals differ`);
}

function makeSyntheticTile(id: string, ix: number, iz: number, tileSize = 500): { tile: TileData; grid: DecodedHeightGrid } {
  const n = 26;
  const heightsDm = new Int16Array(n * n).fill(200);
  const heightsY = new Float32Array(n * n).fill(20.0);
  return {
    tile: {
      id,
      ix,
      iz,
      centerX: ix * tileSize,
      centerZ: iz * tileSize,
      region: 'test',
      renderRoads: [],
      graphEdges: [],
      buildings: [],
      water: [],
      green: [],
      rail: [],
      pois: [],
      boundaryGrid: { cellSizeM: 100, cols: 5, rows: 5, municipalityIds: [], barrioIds: [] },
    },
    grid: {
      samplesPerSide: n,
      heightBase: 1300,
      heightsDm,
      heightsY,
      minGameY: 20,
      maxGameY: 20,
    },
  };
}

test('1. Tile 9_63 without edits produces exact byte-identical geometry and unchanged cache key', () => {
  const manifest = parseAburraManifest(fs.readFileSync(path.join(MAP_DIR, 'manifest.json'), 'utf8'));
  const graph: DecodedGraphBin = decodeGraphBin(
    new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(MAP_DIR, 'graph.bin.gz'))))
  );
  const { tile, grid, neighbors } = loadRealTileAndGrid(manifest, '9_63');

  const emptyStore = new TileEditStore({ persistDrafts: false });
  const editHash = computeTileEditHash('9_63', emptyStore.files);
  assert.equal(editHash, '', 'editHash must be empty when no edits exist');

  const keyWithout = computeGeometryCacheKey('near', '9_63', 'abc', 1, 15, 'clasico');
  const keyWith = computeGeometryCacheKey('near', '9_63', 'abc', 1, 15, 'clasico', editHash);
  assert.equal(keyWith, keyWithout, 'cache key must be unchanged without edits');

  const patched = applyEditsToTileData(tile, grid, manifest.tileSize, emptyStore.files);
  assert.equal(patched.hasEdits, false);
  assert.equal(patched.tile, tile);
  assert.equal(patched.grid, grid);

  const baseline = toSerializableNearBundle(
    buildTileNearGeometryBundle(tile, grid, manifest.tileSize, manifest.heightSpacing, neighbors, graph, undefined, undefined, 'clasico')
  );
  const withSystem = toSerializableNearBundle(
    buildTileNearGeometryBundle(
      patched.tile,
      patched.grid,
      manifest.tileSize,
      manifest.heightSpacing,
      neighbors,
      graph,
      undefined,
      undefined,
      'clasico',
      patched.hasEdits
    )
  );

  assert.deepEqual(Array.from(withSystem.terrain.positions), Array.from(baseline.terrain.positions));
  assert.deepEqual(Array.from(withSystem.terrain.indices), Array.from(baseline.terrain.indices));
  assertLayerEqual(withSystem.roads, baseline.roads, 'roads');
  assertLayerEqual(withSystem.intersections, baseline.intersections, 'intersections');
  assertLayerEqual(withSystem.sidewalks, baseline.sidewalks, 'sidewalks');
  assertLayerEqual(withSystem.roadMarkings, baseline.roadMarkings, 'roadMarkings');
});

test('2. Cross-border new road stays only in owning tile JSON and appears continuous at exact same height in both tiles', () => {
  const tileSize = 500;
  const west = makeSyntheticTile('10_10', 10, 10, tileSize); // x: [4750..5250]
  const east = makeSyntheticTile('11_10', 11, 10, tileSize); // x: [5250..5750]
  const store = new TileEditStore({ persistDrafts: false });

  // Road starts in 10_10 (x=5150) and crosses boundary x=5250 into 11_10 (x=5350), rising linearly from y=22 to y=32
  store.addNewRoad('10_10', {
    roadClass: 1,
    widthM: 9.0,
    oneway: 0,
    name: 'Avenida Frontera',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: 5150, z: 5000, y: 22.0 },
      { x: 5350, z: 5000, y: 32.0 },
    ],
    summary: 'Nueva vía lab_10_10_1 cruzando borde',
  });

  // Stored ONLY in owning tile 10_10
  assert.equal(store.getFile('10_10')?.newRoads.length, 1);
  assert.equal(store.getFile('11_10'), undefined);

  const westPatched = applyEditsToTileData(west.tile, west.grid, tileSize, store.files);
  const eastPatched = applyEditsToTileData(east.tile, east.grid, tileSize, store.files);
  assert.equal(westPatched.hasEdits, true);
  assert.equal(eastPatched.hasEdits, true);
  assert.equal(westPatched.tile.renderRoads.length, 1);
  assert.equal(eastPatched.tile.renderRoads.length, 1);

  const wRoad = westPatched.tile.renderRoads[0];
  const eRoad = eastPatched.tile.renderRoads[0];
  assert.equal(wRoad.osmId, eRoad.osmId);
  assert.equal(wRoad.osmId, labRoadIdToNumericOsmId('lab_10_10_1'));

  // Rightmost point of west tile clipped at x=5250.25 vs leftmost point of east tile clipped at x=5249.75
  const wLastIdx = (wRoad.ptsDm.length >> 1) - 1;
  const wEndX = west.tile.centerX + wRoad.ptsDm[wLastIdx * 2] * 0.1;
  const wEndY = wRoad.yDm![wLastIdx] * 0.1;
  const eStartX = east.tile.centerX + eRoad.ptsDm[0] * 0.1;
  const eStartY = eRoad.yDm![0] * 0.1;

  // Border x is 5250; exact linear interpolation height at 5250 is 27.0 m
  assert.ok(Math.abs(wEndX - 5250) < 0.35, `west border X=${wEndX}`);
  assert.ok(Math.abs(eStartX - 5250) < 0.35, `east border X=${eStartX}`);
  assert.ok(Math.abs(wEndY - 27.0) < 0.15, `west border Y=${wEndY}`);
  assert.ok(Math.abs(eStartY - 27.0) < 0.15, `east border Y=${eStartY}`);
  assert.ok(Math.abs(wEndY - eStartY) < 0.15, `height mismatch across border: ${wEndY} vs ${eStartY}`);

  // Neighbor cache hash must also be non-empty & invalidated
  assert.notEqual(computeTileEditHash('11_10', store.files), '');
  // Unrelated distant tile stays untouched
  assert.equal(computeTileEditHash('30_30', store.files), '');
});

test('3. New road crossing an existing road at the same level creates a junction', () => {
  const tileSize = 500;
  const { tile, grid } = makeSyntheticTile('20_20', 20, 20, tileSize);
  // Existing horizontal road along z = 0 (local)
  tile.renderRoads.push({
    osmId: 100001,
    roadClass: 2,
    widthM: 7.5,
    oneway: 0,
    name: 'Calle Existente',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-1000, 0, 1000, 0],
  });

  const store = new TileEditStore({ persistDrafts: false });
  // New vertical road crossing at (centerX, centerZ)
  store.addNewRoad('20_20', {
    roadClass: 2,
    widthM: 7.5,
    oneway: 0,
    name: 'Carrera Nueva',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: tile.centerX, z: tile.centerZ - 100 },
      { x: tile.centerX, z: tile.centerZ + 100 },
    ],
    summary: 'Nueva vía cruzando Calle Existente',
  });

  const patched = applyEditsToTileData(tile, grid, tileSize, store.files);
  assert.equal(patched.hasEdits, true);

  const bundle = buildTileNearGeometryBundle(
    patched.tile,
    patched.grid,
    tileSize,
    20,
    undefined,
    null,
    undefined,
    undefined,
    'clasico',
    patched.hasEdits
  );

  assert.ok(bundle.intersections && bundle.intersections.positions.length > 0, 'Crossing must generate intersection geometry');
  assert.ok(
    bundle.junctionDebug && bundle.junctionDebug.polygonLines.length > 0,
    'Crossing must generate junction debug wireframe lines'
  );
  assert.ok(
    bundle.junctionDebug.cutPointMarkers.length > 0,
    'Crossing must generate junction leg cut-point markers'
  );
});

test('TileEditStore supports undo/redo, JSON export/import validation, and terrain clamping', () => {
  const store = new TileEditStore({ persistDrafts: false });
  store.addNewRoad('5_5', {
    roadClass: 3,
    widthM: 6.0,
    oneway: 0,
    name: 'Prueba',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: 0, z: 0 },
      { x: 50, z: 0 },
    ],
    summary: 'Nueva vía lab_5_5_1',
  });
  assert.equal(store.getFile('5_5')?.newRoads.length, 1);

  store.undo();
  assert.equal(store.getFile('5_5'), undefined);
  store.redo();
  assert.equal(store.getFile('5_5')?.newRoads.length, 1);

  const exported = store.exportTileFileJson('5_5');
  assert.ok(exported);
  const parsed = parseTileEditFileJson(JSON.parse(exported));
  assert.equal(parsed.ok, true);

  // Terrain edit out-of-bounds cells are ignored safely
  const { tile, grid } = makeSyntheticTile('5_5', 5, 5);
  store.addTerrainEdit('5_5', {
    id: 'ter_1',
    kind: 'raise',
    cells: [
      { row: 10, col: 10, heightDm: 350 },
      { row: 999, col: -5, heightDm: 999 },
    ],
    summary: 'Terreno elevado',
  });
  const res = applyEditsToTileData(tile, grid, 500, store.files);
  assert.equal(res.grid.heightsDm[10 * grid.samplesPerSide + 10], 350);
  assert.equal(res.grid.heightsDm[0], 200);
});

test('3-way T-junction with buried overshoot stub and straight same-width class change stays clean', () => {
  const tileSize = 500;
  const { tile, grid } = makeSyntheticTile('30_30', 30, 30, tileSize);
  const cx = tile.centerX;
  const cz = tile.centerZ;

  const store = new TileEditStore({ persistDrafts: false });
  // Horizontal road left -> center (class 2, 7.5 m)
  store.addNewRoad('30_30', {
    roadClass: 2,
    widthM: 7.5,
    oneway: 0,
    name: 'H_L',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: cx - 50, z: cz },
      { x: cx + 15, z: cz },
    ],
    summary: 'H_L',
  });
  // Continuation with same width (7.5 m) but different roadClass (3) on the right
  store.addNewRoad('30_30', {
    roadClass: 3,
    widthM: 7.5,
    oneway: 0,
    name: 'H_R',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: cx + 15, z: cz },
      { x: cx + 50, z: cz },
    ],
    summary: 'H_R',
  });
  // Diagonal top road that overshoots the horizontal centerline by 1.2 m (buried stub)
  store.addNewRoad('30_30', {
    roadClass: 2,
    widthM: 7.5,
    oneway: 0,
    name: 'T',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [
      { x: cx, z: cz + 1.2 },
      { x: cx - 14, z: cz - 50 },
    ],
    summary: 'T',
  });

  const patched = applyEditsToTileData(tile, grid, tileSize, store.files);
  const bundle = buildTileNearGeometryBundle(
    patched.tile,
    patched.grid,
    tileSize,
    20,
    undefined,
    null,
    undefined,
    undefined,
    'clasico',
    patched.hasEdits
  );

  // Only the 3-leg T-junction must exist (no spurious dark asphalt patch at x=+15 m)
  const junctions = bundle.junctions ?? [];
  assert.equal(junctions.length, 1, `Expected 1 junction, got ${junctions.length}`);
  const j = junctions[0];
  assert.equal(j.legs.length, 3, `Expected buried overshoot stub to be pruned to 3 legs, got ${j.legs.length}`);
  assert.equal(j.usedConvexHull, false, 'Clean T-junction must not fall back to convex hull');

  // Ensure the straight bottom edge (z ≈ +3.75) has no V-wedge concave spike stabbing upward
  for (let i = 0; i < j.polyZ.length; i++) {
    const prev = j.polyZ[(i - 1 + j.polyZ.length) % j.polyZ.length];
    const next = j.polyZ[(i + 1) % j.polyZ.length];
    assert.ok(
      !(prev > 3.0 && next > 3.0 && j.polyZ[i] < 1.0),
      `Junction polygon has an inward V-wedge spike at vertex ${i} (${j.polyX[i]}, ${j.polyZ[i]})`
    );
  }

  // Ensure bottom brick sidewalk triangles are emitted continuously along the straight side of the T
  const swPos = bundle.sidewalks?.positions;
  assert.ok(swPos && swPos.length > 0, 'Sidewalks must be generated');
  let bottomSwTris = 0;
  for (let i = 0; i < swPos.length; i += 9) {
    const mx = (swPos[i] + swPos[i + 3] + swPos[i + 6]) / 3;
    const mz = (swPos[i + 2] + swPos[i + 5] + swPos[i + 8]) / 3;
    if (mx > -4 && mx < 2.5 && mz > 3.6 && mz < 6.0) bottomSwTris++;
  }
  assert.ok(bottomSwTris >= 2, `Expected continuous bottom sidewalk triangles, got ${bottomSwTris}`);
});

