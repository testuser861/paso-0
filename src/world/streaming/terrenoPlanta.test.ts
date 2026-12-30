import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildTileNearGeometryBundle, type RawNonIndexedGeometryData } from './aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import { lowerTerrainUnderFinalSurfaces, TERRAIN_SURFACE_CLEARANCE_M } from './experimental/terrenoPlanta';
import { makeFastLayerBuf, finalizeFastLayerBuf } from './geometry/common';
import {
  drapeTriangleToTerrainGrid,
  FOOTPATH_LIFT_M,
  redrapeNonIndexedLayerToTerrain,
} from './geometry/roadsAndJunctions';
import { buildGreenGeometryData, buildPlazasGeometryData } from './geometry/waterAndGreen';
import { createPackAwareFetchBytes } from './mapPacks';
import { auditTileBundle } from './redVialAudit';
import { sampleTerrainTriangleY } from './roadSurfaceIndex';
import { TileStreamer } from './TileStreamer';
import type { DecodedHeightGrid } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function makeFlatUpwardQuad(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y00: number,
  y10: number,
  y01: number,
  y11: number
): RawNonIndexedGeometryData {
  const positions = new Float32Array([
    x0, y00, z0,
    x0, y01, z1,
    x1, y10, z0,
    x1, y10, z0,
    x0, y01, z1,
    x1, y11, z1,
  ]);
  const normals = new Float32Array([
    0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0,
  ]);
  const uvs = new Float32Array(12);
  const colors = new Float32Array(18).fill(1);
  return { positions, normals, uvs, colors };
}

test('lowerTerrainUnderFinalSurfaces lowers all overlapping terrain vertices >= 5.5 cm below road/junc/sidewalk', () => {
  const srcN = 5;
  const tileSizeM = 16;
  const spacingM = 4;
  const raw = new Float32Array(srcN * srcN).fill(100);
  const graded = new Float32Array(raw);

  // Surface at y = 99.0 covering interior cell (1,1)->(2,2) and touching east border x=8
  const roads = makeFlatUpwardQuad(-4, -4, 0, 0, 99, 99, 99, 99);
  const intersections = makeFlatUpwardQuad(0, -4, 4, 0, 98.5, 98.5, 98.5, 98.5);
  const sidewalks = makeFlatUpwardQuad(4, -2, 8, 2, 99.2, 99.2, 99.2, 99.2);

  const res = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: raw,
    gradedHeightsY: graded,
    srcN,
    tileSizeM,
    spacingM,
    roads,
    intersections,
    sidewalks,
  });

  assert.ok(res.loweredCount > 0, 'Expected terrain vertices to be lowered');
  // Every sampled point inside the three quads must satisfy terrY <= surfY - TERRAIN_SURFACE_CLEARANCE_M
  for (const [x, z, surfY] of [
    [-2, -2, 99.0],
    [-3.9, -0.1, 99.0],
    [2, -2, 98.5],
    [6, 0, 99.2],
    [8, 0, 99.2], // border ring vertex must also be lowered
  ]) {
    const ty = sampleTerrainTriangleY(raw, res.heightsY, srcN, tileSizeM, spacingM, x, z);
    assert.ok(
      ty <= surfY - TERRAIN_SURFACE_CLEARANCE_M + 1e-4,
      `At (${x},${z}) expected terrY=${ty.toFixed(4)} <= ${(surfY - TERRAIN_SURFACE_CLEARANCE_M).toFixed(4)}`
    );
  }
  // Far untouched corner must remain at 100.0
  assert.equal(res.heightsY[0], 100);
});

test('sampleTerrainTriangleY uses gradedHeightsY on borders by default and preserves raw with legacyRawBorders=true', () => {
  const srcN = 5;
  const tileSizeM = 16;
  const spacingM = 4;
  const raw = new Float32Array(srcN * srcN).fill(200);
  const graded = new Float32Array(raw);
  // Lower north border vertex (col=2, row=0 -> x=0, z=-8)
  graded[2] = 195;

  const tyDefault = sampleTerrainTriangleY(raw, graded, srcN, tileSizeM, spacingM, 0, -8);
  const tyLegacy = sampleTerrainTriangleY(raw, graded, srcN, tileSizeM, spacingM, 0, -8, true);
  assert.equal(tyDefault, 195);
  assert.equal(tyLegacy, 200);
});

test('lowerTerrainUnderFinalSurfaces relaxes newly created > 4 m jumps downward without raising pinned vertices', () => {
  const srcN = 7;
  const tileSizeM = 24;
  const spacingM = 4;
  const raw = new Float32Array(srcN * srcN).fill(100);
  const graded = new Float32Array(raw);
  // Deep cut surface at y = 94.0 over center cell
  const roads = makeFlatUpwardQuad(-2, -2, 2, 2, 94.0, 94.0, 94.0, 94.0);

  const res = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: raw,
    gradedHeightsY: graded,
    srcN,
    tileSizeM,
    spacingM,
    roads,
  });

  // Surface still cleared by >= 5.5 cm
  const tyCenter = sampleTerrainTriangleY(raw, res.heightsY, srcN, tileSizeM, spacingM, 0, 0);
  assert.ok(tyCenter <= 94.0 - TERRAIN_SURFACE_CLEARANCE_M + 1e-4);

  // Check no interior edge violates I9 (> 4 m jump when raw jump <= 4 m)
  for (let r = 1; r < srcN - 1; r++) {
    for (let c = 1; c < srcN - 1; c++) {
      const i = r * srcN + c;
      if (c + 1 < srcN - 1) {
        assert.ok(Math.abs(res.heightsY[i] - res.heightsY[i + 1]) <= 4.0001);
      }
      if (r + 1 < srcN - 1) {
        assert.ok(Math.abs(res.heightsY[i] - res.heightsY[i + srcN]) <= 4.0001);
      }
    }
  }
});

test('real worst-case Aburra tiles achieve I2 = 0 in experimental mode (including river bank 22_33 and border 22_20)', async () => {
  const mapsRoot = path.join(process.cwd(), 'public/maps/aburra');
  if (!fs.existsSync(path.join(mapsRoot, 'manifest.json'))) return;

  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(mapsRoot, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw);
  const streamer = new TileStreamer({ baseUrl: '/maps/aburra', preset: 'high', disableWorker: true, fetchBytes: fetchRaw });
  const manifest = await streamer.loadManifest();
  packFetch.setPackLayout('/maps/aburra', manifest.packLayout);
  const graph = await streamer.loadGraph();
  const samples = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const cache = new Map<string, { tile: Awaited<ReturnType<typeof decodeTileBytes>>; grid: Awaited<ReturnType<typeof decodeHeightBytes>> } | null>();
  const load = async (k: string) => {
    if (!manifest.tiles[k]) return null;
    if (cache.has(k)) return cache.get(k)!;
    const [tb, hb] = await Promise.all([
      packFetch(`/maps/aburra/tiles/t_${k}.json.gz`),
      packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    const val = { tile: await decodeTileBytes(tb), grid: await decodeHeightBytes(hb, samples, manifest.heightBase) };
    cache.set(k, val);
    return val;
  };

  for (const key of ['22_33', '22_20', '20_40', '10_63', '16_34']) {
    const [ix, iz] = key.split('_').map(Number);
    const [center, north, south, west, east, nw, ne, sw, se] = await Promise.all([
      load(`${ix}_${iz}`), load(`${ix}_${iz - 1}`), load(`${ix}_${iz + 1}`),
      load(`${ix - 1}_${iz}`), load(`${ix + 1}_${iz}`), load(`${ix - 1}_${iz - 1}`),
      load(`${ix + 1}_${iz - 1}`), load(`${ix - 1}_${iz + 1}`), load(`${ix + 1}_${iz + 1}`),
    ]);
    const neighbors = {
      north: north?.grid ?? null, south: south?.grid ?? null,
      west: west?.grid ?? null, east: east?.grid ?? null,
      nw: nw?.grid ?? null, ne: ne?.grid ?? null,
      sw: sw?.grid ?? null, se: se?.grid ?? null,
    };
    const neighborTiles = {
      north: north?.tile ?? null, south: south?.tile ?? null,
      west: west?.tile ?? null, east: east?.tile ?? null,
      nw: nw?.tile ?? null, ne: ne?.tile ?? null,
      sw: sw?.tile ?? null, se: se?.tile ?? null,
    };
    const bundle = buildTileNearGeometryBundle(
      center!.tile, center!.grid, manifest.tileSize, manifest.heightSpacing,
      neighbors, graph, neighborTiles, null, 'clasico', false, true
    );
    const audit = auditTileBundle(
      center!.tile, center!.grid, bundle, manifest.tileSize, manifest.heightSpacing, neighbors, { maxMarkers: 100 }
    );
    assert.equal(audit.counts.i2Violations, 0, `Tile ${key} expected I2 = 0, got ${audit.counts.i2Violations}`);
    assert.equal(audit.counts.i2BorderViolations, 0, `Tile ${key} expected border I2 = 0`);
  }
});

test('lowerTerrainUnderFinalSurfaces lowers terrain under low bridges without touching terrain under high bridges', () => {
  const srcN = 7;
  const tileSizeM = 24;
  const spacingM = 4;
  const raw = new Float32Array(srcN * srcN).fill(100);
  const graded = new Float32Array(raw);

  // Low bridge with terrain poking through by 0.5 m (deck at y = 99.5, east side)
  const lowBridge = makeFlatUpwardQuad(6, -2, 10, 2, 99.5, 99.5, 99.5, 99.5);
  // High bridge clearing terrain by 5.5 m (deck at y = 105.5, west side, no shared cell corners)
  const highBridge = makeFlatUpwardQuad(-10, -2, -6, 2, 105.5, 105.5, 105.5, 105.5);

  const bridges: RawNonIndexedGeometryData = {
    positions: new Float32Array([...lowBridge.positions, ...highBridge.positions]),
    normals: new Float32Array([...lowBridge.normals!, ...highBridge.normals!]),
    uvs: new Float32Array([...lowBridge.uvs, ...highBridge.uvs]),
    colors: new Float32Array([...lowBridge.colors!, ...highBridge.colors!]),
  };

  const res = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: raw,
    gradedHeightsY: graded,
    srcN,
    tileSizeM,
    spacingM,
    bridges,
  });

  // Under the low bridge, terrain must sit at least 5.5 cm below the deck
  for (const [x, z] of [[8, 0], [6.2, -1.8], [9.8, 1.8]]) {
    const ty = sampleTerrainTriangleY(raw, res.heightsY, srcN, tileSizeM, spacingM, x, z);
    assert.ok(
      ty <= 99.5 - TERRAIN_SURFACE_CLEARANCE_M + 1e-4,
      `Low bridge at (${x},${z}): expected terrY=${ty.toFixed(4)} <= ${(99.5 - TERRAIN_SURFACE_CLEARANCE_M).toFixed(4)}`
    );
  }

  // Under the high bridge (5.5 m clearance), terrain must stay completely untouched
  for (const [x, z] of [[-8, 0], [-9.8, -1.8], [-6.2, 1.8]]) {
    const ty = sampleTerrainTriangleY(raw, res.heightsY, srcN, tileSizeM, spacingM, x, z);
    assert.equal(ty, 100, `High bridge at (${x},${z}) must not alter terrain`);
  }
});

test('real tile 10_62 achieves I2 = 0 and I2 puentes = 0 in experimental mode', async () => {
  const mapsRoot = path.join(process.cwd(), 'public/maps/aburra');
  if (!fs.existsSync(path.join(mapsRoot, 'manifest.json'))) return;

  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(mapsRoot, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw);
  const streamer = new TileStreamer({ baseUrl: '/maps/aburra', preset: 'high', disableWorker: true, fetchBytes: fetchRaw });
  const manifest = await streamer.loadManifest();
  packFetch.setPackLayout('/maps/aburra', manifest.packLayout);
  const graph = await streamer.loadGraph();
  const samples = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const load = async (k: string) => {
    if (!manifest.tiles[k]) return null;
    const [tb, hb] = await Promise.all([
      packFetch(`/maps/aburra/tiles/t_${k}.json.gz`),
      packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    return { tile: await decodeTileBytes(tb), grid: await decodeHeightBytes(hb, samples, manifest.heightBase) };
  };

  const [ix, iz] = [10, 62];
  const [center, north, south, west, east, nw, ne, sw, se] = await Promise.all([
    load(`${ix}_${iz}`), load(`${ix}_${iz - 1}`), load(`${ix}_${iz + 1}`),
    load(`${ix - 1}_${iz}`), load(`${ix + 1}_${iz}`), load(`${ix - 1}_${iz - 1}`),
    load(`${ix + 1}_${iz - 1}`), load(`${ix - 1}_${iz + 1}`), load(`${ix + 1}_${iz + 1}`),
  ]);
  const neighbors = {
    north: north?.grid ?? null, south: south?.grid ?? null,
    west: west?.grid ?? null, east: east?.grid ?? null,
    nw: nw?.grid ?? null, ne: ne?.grid ?? null,
    sw: sw?.grid ?? null, se: se?.grid ?? null,
  };
  const neighborTiles = {
    north: north?.tile ?? null, south: south?.tile ?? null,
    west: west?.tile ?? null, east: east?.tile ?? null,
    nw: nw?.tile ?? null, ne: ne?.tile ?? null,
    sw: sw?.tile ?? null, se: se?.tile ?? null,
  };
  const bundle = buildTileNearGeometryBundle(
    center!.tile, center!.grid, manifest.tileSize, manifest.heightSpacing,
    neighbors, graph, neighborTiles, null, 'clasico', false, true
  );
  const audit = auditTileBundle(
    center!.tile, center!.grid, bundle, manifest.tileSize, manifest.heightSpacing, neighbors, { maxMarkers: 100 }
  );
  assert.equal(audit.counts.i2Violations, 0, `Tile 10_62 expected I2 = 0, got ${audit.counts.i2Violations}`);
  assert.equal(audit.counts.i2BridgeViolations, 0, `Tile 10_62 expected I2 puentes = 0, got ${audit.counts.i2BridgeViolations}`);
});

test('drapeTriangleToTerrainGrid, green, plazas, and redraped footpaths never clip below steep terrain diagonals', () => {
  const srcN = 11;
  const tileSizeM = 40;
  const spacingM = tileSizeM / (srcN - 1);
  const heightsY = new Float32Array(srcN * srcN);
  for (let r = 0; r < srcN; r++) {
    for (let c = 0; c < srcN; c++) {
      // Sharp alternating ridge/saddle with 2 m steps across 4 m cell diagonals
      const checker = (r + c) % 2 === 0 ? 1.5 : -1.5;
      const slope = 0.25 * (c - 5) - 0.2 * (r - 5);
      heightsY[r * srcN + c] = 100 + slope + checker;
    }
  }
  const grid: DecodedHeightGrid = {
    heightsDm: new Int16Array(heightsY.length),
    heightsY,
    samplesPerSide: srcN,
    heightBase: 0,
    minGameY: 95,
    maxGameY: 105,
  };

  const assertZeroPoke = (label: string, geom: RawNonIndexedGeometryData | null, minClearance: number, g: Float32Array) => {
    assert.ok(geom && geom.positions.length >= 9, `${label} should emit triangles`);
    const p = geom!.positions;
    const tris = Math.floor(p.length / 9);
    for (let t = 0; t < tris; t++) {
      const i = t * 9;
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
      assert.ok(Number.isFinite(ay) && Number.isFinite(by) && Number.isFinite(cy), `${label} has non-finite Y`);
      const samples: Array<[number, number, number]> = [
        [ax, ay, az],
        [bx, by, bz],
        [cx, cy, cz],
        [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3],
        [(ax + bx) / 2, (ay + by) / 2, (az + bz) / 2],
        [(bx + cx) / 2, (by + cy) / 2, (bz + cz) / 2],
        [(cx + ax) / 2, (cy + ay) / 2, (cz + az) / 2],
      ];
      for (const [qx, qy, qz] of samples) {
        const ty = sampleTerrainTriangleY(g, g, srcN, tileSizeM, spacingM, qx, qz);
        assert.ok(
          qy >= ty + minClearance - 0.002,
          `${label} tri ${t} at (${qx.toFixed(2)},${qz.toFixed(2)}): surfY=${qy.toFixed(4)} < terrY+${minClearance}=${(ty + minClearance).toFixed(4)}`
        );
      }
    }
  };

  // Green polygon spanning multiple steep diagonal cells (ptsDm in decimeters)
  const greenGeom = buildGreenGeometryData(
    [{ osmId: 1, kind: 0, name: 'Parque Prueba', ptsDm: [-140, -140, 140, -140, 140, 140, -140, 140] }],
    grid,
    tileSizeM,
    4.0
  );
  assertZeroPoke('green', greenGeom, 0.02, heightsY);

  // Plaza polygon spanning the same saddle
  const plazaGeom = buildPlazasGeometryData(
    [{ osmId: 2, name: 'Plaza Prueba', ptsDm: [-120, -120, 120, -120, 120, 120, -120, 120] }],
    [],
    grid,
    tileSizeM,
    4.0
  );
  assertZeroPoke('plaza', plazaGeom, 0.055, heightsY);

  // Footpath quad triangle draped across cells, then redraped after lowering a vertex
  const buf = makeFastLayerBuf(64);
  drapeTriangleToTerrainGrid(
    buf, grid, tileSizeM, FOOTPATH_LIFT_M,
    -13, -6, 0, 0, 0, 1, 0,
    13, -4, 0, 3, 0, 1, 0,
    11, 5, 1, 3, 0, 1, 0,
    0.84, 0.81, 0.76,
    false, false
  );
  const fpGeom = finalizeFastLayerBuf(buf);
  assertZeroPoke('footpath', fpGeom, FOOTPATH_LIFT_M, heightsY);

  const lowered = new Float32Array(heightsY);
  lowered[5 * srcN + 5] -= 2.0; // deepen center vertex
  lowered[5 * srcN + 6] += 0.5; // slight ridge beside it
  const redraped = redrapeNonIndexedLayerToTerrain(fpGeom, { ...grid, heightsY: lowered }, tileSizeM, FOOTPATH_LIFT_M);
  assertZeroPoke('footpath_redraped', redraped, FOOTPATH_LIFT_M, lowered);
});
