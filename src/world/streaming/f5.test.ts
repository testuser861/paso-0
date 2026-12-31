import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { runBake } from '../../../tools/bake-aburra/pipeline';
import { createTwoNeighborBakeFixture } from '../../../tools/bake-aburra/fixtures/twoNeighborRegionsFixture';
import { tileCenterXZ, tileKey, tileToSupertile, supertileKey } from '../../../tools/bake-aburra/geometry';
import { AburraStreamingWorld } from '../../game3d/AburraStreamingWorld';
import { createAburraPropGeometries } from '../../game3d/aburraPropModels';
import type { AburraMaterialBundle } from '../../game3d/aburraWorldMaterials';
import { getDrivableSegmentCount, setDynamicDrivableSegments } from '../../game/populationStreaming';
import { StaticColliderIndex } from '../../game/staticColliderIndex';
import { getActiveMap, setActiveMap } from '../../game/activeMap';
import { CALDAS_MAP, isPointInsideStaticColliderXZ } from '../../game/geo';
import {
  BASE_CELLS_PER_SIDE,
  BUILDING_BURY_DEPTH_M,
  TERRAIN_MID_SAMPLE_STEP,
  TERRAIN_NEAR_SAMPLE_STEP,
  TERRAIN_SKIRT_DROP_M,
  TileStreamer,
  buildBaseSupertileGeometryData,
  buildLodSupertileGeometryData,
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  buildTileStaticColliders,
  buildTileTerrainGeometryData,
  clampToPlayableArea,
  compactBaseSupertileIndices,
  dmToGameY,
  evaluatePlayableArea,
  graphYToGameY,
  routeOnAburraGraph,
  type DecodedHeightGrid,
  type TileData,
} from './index';

function makeDiskFetchBytes(rootDir: string): (url: string) => Promise<Uint8Array> {
  return async (url: string) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const full = path.join(rootDir, rel);
    const buf = await fs.readFile(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

function makeHeadlessMaterials(): {
  bundle: AburraMaterialBundle;
  materialDisposes: () => number;
} {
  let disposedCount = 0;
  const makeMat = () => {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
    const orig = m.dispose.bind(m);
    m.dispose = () => {
      disposedCount++;
      orig();
    };
    return m;
  };
  const sharedTerrain = makeMat();
  const sharedBuilding = makeMat();
  const props = createAburraPropGeometries();
  const mats: THREE.Material[] = [
    sharedTerrain,
    sharedBuilding,
    makeMat(), // 2 roads
    makeMat(), // 3 bridges
    makeMat(), // 4 tunnelPortals
    makeMat(), // 5 water
    makeMat(), // 6 green
    makeMat(), // 7 rail
    makeMat(), // 8 walls
    makeMat(), // 9 trim
    makeMat(), // 10 roofs
    makeMat(), // 11 windows
    makeMat(), // 12 plazas
    makeMat(), // 13 sidewalks
    makeMat(), // 14 treeTrunk
    makeMat(), // 15 treeCrown
    makeMat(), // 16 iron
    makeMat(), // 17 lampBulb
    makeMat(), // 18 signalTrim
    makeMat(), // 19 signalLens
  ];
  const bundle: AburraMaterialBundle = {
    terrain: sharedTerrain,
    baseTerrain: sharedTerrain,
    roads: mats[2],
    bridges: mats[3],
    tunnelPortals: mats[4],
    water: mats[5],
    green: mats[6],
    plazas: mats[12],
    sidewalks: mats[13],
    rail: mats[7],
    walls: mats[8],
    trim: mats[9],
    roofs: mats[10],
    windows: mats[11],
    buildingsSimple: sharedBuilding,
    lodVolumes: sharedBuilding,
    treeTrunk: mats[14],
    treeCrown: mats[15],
    iron: mats[16],
    lampBulb: mats[17],
    signalTrim: mats[18],
    signalLens: mats[19],
    props,
    dispose() {
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
      props.dispose();
    },
  };
  return { bundle, materialDisposes: () => disposedCount };
}

async function bakeFixtureIntoTemp() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aburra-f5-test-'));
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
    southTile: fixture.southTile,
    northTile: fixture.northTile,
    supertileId: supertileKey(st.sx, st.sz),
  };
}

function makeFlatHeightGrid(samplesPerSide: number, baseY: number, slopeX = 0): DecodedHeightGrid {
  const count = samplesPerSide * samplesPerSide;
  const heightsDm = new Int16Array(count);
  const heightsY = new Float32Array(count);
  for (let rz = 0; rz < samplesPerSide; rz++) {
    for (let cx = 0; cx < samplesPerSide; cx++) {
      const y = baseY + cx * slopeX;
      const idx = rz * samplesPerSide + cx;
      heightsY[idx] = y;
      heightsDm[idx] = Math.round(y * 10);
    }
  }
  let minGameY = Infinity;
  let maxGameY = -Infinity;
  for (let i = 0; i < heightsY.length; i++) {
    if (heightsY[i] < minGameY) minGameY = heightsY[i];
    if (heightsY[i] > maxGameY) maxGameY = heightsY[i];
  }
  return { samplesPerSide, heightsDm, heightsY, heightBase: 1300, minGameY, maxGameY };
}

test('F5 terrain builds local vertices, hanging skirts, neighbor normals, and 500 m base cutout', () => {
  const N = 17;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeFlatHeightGrid(N, 200, 0);
  const eastNeighbor = makeFlatHeightGrid(N, 220, 2);

  const alone = buildTileTerrainGeometryData(grid, tileSize, spacing);
  const stitched = buildTileTerrainGeometryData(grid, tileSize, spacing, { east: eastNeighbor });

  // Local coords centered at origin [-250..250]
  assert.equal(alone.positions[0], -tileSize * 0.5);
  assert.equal(alone.positions[2], -tileSize * 0.5);
  assert.equal(alone.positions[1], 200);

  // Skirt vertices drop TERRAIN_SKIRT_DROP_M below the surface edge
  const northSkirtY = alone.positions[N * N * 3 + 1];
  assert.equal(northSkirtY, 200 - TERRAIN_SKIRT_DROP_M);

  // Neighbor-aware normal on east border differs from isolated normal
  const eastEdgeVertIdx = (N - 1) * 3;
  assert.notEqual(alone.normals[eastEdgeVertIdx], stitched.normals[eastEdgeVertIdx]);

  // Base supertile 4x4 (16 cells) cutout compaction
  const baseGrid = makeFlatHeightGrid(101, 150, 0);
  const baseData = buildBaseSupertileGeometryData(baseGrid, 2000, 20);
  const scratch = new Uint16Array(baseData.fullIndices.length);
  const fullCount = compactBaseSupertileIndices(baseData, scratch, 0);
  assert.equal(fullCount, baseData.fullIndices.length);

  // Hide 1 cell (bit 5) and verify index count shrinks cleanly by exactly 1/16
  const oneHidden = compactBaseSupertileIndices(baseData, scratch, 1 << 5);
  assert.equal(oneHidden, fullCount - baseData.cellIndexCounts[5]);
  // Hide all 16 cells
  const allHidden = compactBaseSupertileIndices(baseData, scratch, 0xffff);
  assert.equal(allHidden, 0);
  assert.equal(BASE_CELLS_PER_SIDE * BASE_CELLS_PER_SIDE, 16);
});

test('F5 terrain sampleStep: near 126x126, mid 32x32, exact shared borders, skirts, and ring transitions', async () => {
  const srcN = 126;
  const tileSize = 500;
  const spacing = 4;

  // Build undulating height grids sharing exact east-west and north-south borders
  const makeWaveGrid = (originX: number, originZ: number): DecodedHeightGrid => {
    const count = srcN * srcN;
    const heightsDm = new Int16Array(count);
    const heightsY = new Float32Array(count);
    let minGameY = Infinity;
    let maxGameY = -Infinity;
    for (let rz = 0; rz < srcN; rz++) {
      const wz = originZ + rz * spacing;
      for (let cx = 0; cx < srcN; cx++) {
        const wx = originX + cx * spacing;
        const y = 320 + Math.sin(wx * 0.017) * 28 + Math.cos(wz * 0.023) * 19 + (wx - wz) * 0.03;
        const dm = Math.round(y * 10);
        const quantizedY = dm * 0.1;
        const idx = rz * srcN + cx;
        heightsDm[idx] = dm;
        heightsY[idx] = quantizedY;
        if (quantizedY < minGameY) minGameY = quantizedY;
        if (quantizedY > maxGameY) maxGameY = quantizedY;
      }
    }
    return { samplesPerSide: srcN, heightsDm, heightsY, heightBase: 1300, minGameY, maxGameY };
  };

  const westNearGrid = makeWaveGrid(0, 0);
  const eastMidGrid = makeWaveGrid(tileSize, 0);
  const southMidGrid = makeWaveGrid(0, tileSize);
  const southEastMidGrid = makeWaveGrid(tileSize, tileSize);

  const nearGeom = buildTileTerrainGeometryData(
    westNearGrid,
    tileSize,
    spacing,
    { east: eastMidGrid, south: southMidGrid },
    false,
    TERRAIN_NEAR_SAMPLE_STEP
  );
  const midEastGeom = buildTileTerrainGeometryData(
    eastMidGrid,
    tileSize,
    spacing,
    { west: westNearGrid, south: southEastMidGrid },
    false,
    TERRAIN_MID_SAMPLE_STEP
  );
  const midSouthGeom = buildTileTerrainGeometryData(
    southMidGrid,
    tileSize,
    spacing,
    { north: westNearGrid, east: southEastMidGrid },
    false,
    TERRAIN_MID_SAMPLE_STEP
  );

  // Near: 126x126 surface + 4*126 skirts = 16380 vertices
  const expectedNearVerts = 126 * 126 + 4 * 126;
  assert.equal(nearGeom.positions.length / 3, expectedNearVerts);
  assert.equal(nearGeom.indices.length, (125 * 125 + 4 * 125) * 6);

  // Mid: 32x32 surface + 4*32 skirts = 1152 vertices
  const expectedMidVerts = 32 * 32 + 4 * 32;
  assert.equal(midEastGeom.positions.length / 3, expectedMidVerts);
  assert.equal(midEastGeom.indices.length, (31 * 31 + 4 * 31) * 6);
  assert.equal(midSouthGeom.positions.length / 3, expectedMidVerts);

  // Build lookup of near tile east border (local x = +250) keyed by local z
  const nearEastByZ = new Map<string, { y: number; nx: number; ny: number; nz: number }>();
  for (let rz = 0; rz < 126; rz++) {
    const idx = rz * 126 + 125;
    const vi = idx * 3;
    assert.equal(nearGeom.positions[vi], tileSize * 0.5);
    nearEastByZ.set(nearGeom.positions[vi + 2].toFixed(3), {
      y: nearGeom.positions[vi + 1],
      nx: nearGeom.normals[vi],
      ny: nearGeom.normals[vi + 1],
      nz: nearGeom.normals[vi + 2],
    });
  }

  // Every vertex on the mid east tile's west border (local x = -250) matches near east border exactly (incl. last edge rz=31 -> z=+250)
  const midN = 32;
  for (let rz = 0; rz < midN; rz++) {
    const idx = rz * midN;
    const vi = idx * 3;
    assert.equal(midEastGeom.positions[vi], -tileSize * 0.5);
    const zVal = midEastGeom.positions[vi + 2];
    if (rz === 0) assert.equal(zVal, -tileSize * 0.5);
    if (rz === midN - 1) assert.equal(zVal, tileSize * 0.5);
    const match = nearEastByZ.get(zVal.toFixed(3));
    assert.ok(match, `Missing near east border vertex for z=${zVal}`);
    assert.equal(midEastGeom.positions[vi + 1], match.y, `Height mismatch at east-west border z=${zVal}`);
    assert.ok(Math.abs(midEastGeom.normals[vi] - match.nx) < 1e-6);
    assert.ok(Math.abs(midEastGeom.normals[vi + 1] - match.ny) < 1e-6);
    assert.ok(Math.abs(midEastGeom.normals[vi + 2] - match.nz) < 1e-6);

    // Hanging skirt vertex directly below west border edge
    const skirtVi = (midN * midN + midN * 2 + rz) * 3;
    assert.equal(midEastGeom.positions[skirtVi], -tileSize * 0.5);
    assert.equal(midEastGeom.positions[skirtVi + 1], match.y - TERRAIN_SKIRT_DROP_M);
    assert.equal(midEastGeom.positions[skirtVi + 2], zVal);
  }

  // Also verify north-south shared border (near z = +250 vs mid south z = -250)
  const nearSouthByX = new Map<string, { y: number; nx: number; ny: number; nz: number }>();
  for (let cx = 0; cx < 126; cx++) {
    const idx = 125 * 126 + cx;
    const vi = idx * 3;
    assert.equal(nearGeom.positions[vi + 2], tileSize * 0.5);
    nearSouthByX.set(nearGeom.positions[vi].toFixed(3), {
      y: nearGeom.positions[vi + 1],
      nx: nearGeom.normals[vi],
      ny: nearGeom.normals[vi + 1],
      nz: nearGeom.normals[vi + 2],
    });
  }
  for (let cx = 0; cx < midN; cx++) {
    const vi = cx * 3;
    assert.equal(midSouthGeom.positions[vi + 2], -tileSize * 0.5);
    const xVal = midSouthGeom.positions[vi];
    if (cx === 0) assert.equal(xVal, -tileSize * 0.5);
    if (cx === midN - 1) assert.equal(xVal, tileSize * 0.5);
    const match = nearSouthByX.get(xVal.toFixed(3));
    assert.ok(match, `Missing near south border vertex for x=${xVal}`);
    assert.equal(midSouthGeom.positions[vi + 1], match.y, `Height mismatch at north-south border x=${xVal}`);
    assert.ok(Math.abs(midSouthGeom.normals[vi] - match.nx) < 1e-6);
    assert.ok(Math.abs(midSouthGeom.normals[vi + 1] - match.ny) < 1e-6);
    assert.ok(Math.abs(midSouthGeom.normals[vi + 2] - match.nz) < 1e-6);
  }

  // Verify ring transitions (mid -> near -> mid) rebuild terrain vertex count & keep step on neighbor normal refresh
  const realDir = path.resolve('public/maps/aburra');
  let hasRealCaldas = false;
  try {
    await fs.access(path.join(realDir, 'manifest.json'));
    hasRealCaldas = true;
  } catch {
    hasRealCaldas = false;
  }
  if (hasRealCaldas) {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(realDir),
    });
    await streamer.init();
    const manifest = streamer.getManifest()!;
    const tileKeys = Object.keys(manifest.tiles);
    const key = tileKeys[0];
    const [ix, iz] = key.split('_').map(Number);
    const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();

    const scene = new THREE.Scene();
    const { bundle } = makeHeadlessMaterials();
    const world = new AburraStreamingWorld({ scene, streamer, materials: bundle });
    const getTerrainVertCount = (tileId: string): number => {
      const grp = world.rootGroup.children.find((c) => c.name.startsWith(`aburra-tile-${tileId}-`));
      assert.ok(grp, `Expected mounted tile group for ${tileId}`);
      const terrain = grp.children.find((c) => c.name === 'terrain') as THREE.Mesh | undefined;
      assert.ok(terrain, `Expected terrain mesh for ${tileId}`);
      return terrain.geometry.getAttribute('position').count;
    };

    assert.equal(world.mountTile(key, 'mid'), true);
    assert.equal(getTerrainVertCount(key), expectedMidVerts);

    // Trigger neighbor mount while tile is mid -> neighbor normal refresh must keep step 4 (1152 verts)
    const midNeighborKey = streamer.getActiveMidKeys().find((k) => {
      if (k === key) return false;
      const [nx, nz] = k.split('_').map(Number);
      return Math.abs(nx - ix) + Math.abs(nz - iz) === 1;
    }) ?? streamer.getActiveNearKeys().find((k) => {
      if (k === key) return false;
      const [nx, nz] = k.split('_').map(Number);
      return Math.abs(nx - ix) + Math.abs(nz - iz) === 1;
    });
    if (midNeighborKey) {
      world.mountTile(midNeighborKey, 'mid');
      world.flushBuildQueue(1, 50);
      assert.equal(getTerrainVertCount(key), expectedMidVerts);
      assert.equal(getTerrainVertCount(midNeighborKey), expectedMidVerts);
    }

    // Upgrade mid -> near
    assert.equal(world.mountTile(key, 'near'), true);
    assert.equal(getTerrainVertCount(key), expectedNearVerts);

    // Downgrade near -> mid
    assert.equal(world.mountTile(key, 'mid'), true);
    assert.equal(getTerrainVertCount(key), expectedMidVerts);

    world.dispose();
    bundle.dispose();
    streamer.dispose();
  }
});

test('F5 near/mid/lod builders include roads, bridges, tunnel portals, water, green, rail, and 5 m buried buildings', () => {
  const grid = makeFlatHeightGrid(11, 200, 0);
  const syntheticTile: TileData = {
    id: '10_10',
    ix: 10,
    iz: 10,
    centerX: 0,
    centerZ: 0,
    region: 'caldas',
    renderRoads: [
      {
        osmId: 1,
        roadClass: 1,
        widthM: 8,
        oneway: 0,
        name: 'Av. Principal',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-1000, 0, 1000, 0],
      },
      {
        osmId: 2,
        roadClass: 1,
        widthM: 8,
        oneway: 0,
        name: 'Puente Sur',
        bridge: true,
        tunnel: false,
        layer: 1,
        ptsDm: [-500, 200, 500, 200],
        yDm: [2080, 2080],
        pillarsDm: [0, 200],
      },
      {
        osmId: 3,
        roadClass: 0,
        widthM: 9,
        oneway: 1,
        name: 'Túnel Prueba',
        bridge: false,
        tunnel: true,
        layer: -1,
        ptsDm: [-300, -400, 300, -400],
        tunnelPortalsDm: [-300, -400, 300, -400],
      },
    ],
    graphEdges: [],
    buildings: [
      {
        osmId: 100,
        styleCode: 0,
        floors: 3,
        heightDm: 90,
        baseYdm: 2000,
        name: 'Edificio',
        polyDm: [-100, -100, 100, -100, 100, 100, -100, 100],
      },
    ],
    water: [
      {
        osmId: 200,
        isRiver: true,
        isPolygon: false,
        widthDm: 80,
        name: 'Río',
        ptsDm: [-800, 600, 800, 600],
      },
    ],
    green: [
      {
        osmId: 300,
        kind: 0,
        name: 'Parque',
        ptsDm: [200, 200, 500, 200, 500, 500, 200, 500],
      },
    ],
    rail: [
      {
        osmId: 400,
        kind: 'subway',
        bridge: true,
        tunnel: false,
        layer: 1,
        name: 'Viaducto',
        ptsDm: [-1000, -800, 1000, -800],
        yDm: [2100, 2100],
        pillarsDm: [0, -800],
      },
    ],
    pois: [],
    boundaryGrid: { cellSizeM: 100, cols: 5, rows: 5, municipalityIds: new Array(25).fill(0), barrioIds: new Array(25).fill(0) },
  };

  const near = buildTileNearGeometryBundle(syntheticTile, grid, 500, 50);
  assert.ok(near.roads && near.roads.positions.length > 0);
  assert.ok(near.bridges && near.bridges.positions.length > 0);
  assert.ok(near.tunnelPortals && near.tunnelPortals.positions.length > 0);
  assert.ok(near.water && near.water.positions.length > 0);
  assert.ok(near.green && near.green.positions.length > 0);
  assert.ok(near.rail && near.rail.positions.length > 0);
  assert.ok(near.walls && near.walls.matParams && near.walls.matParams.length > 0);
  assert.ok(near.roofs && near.roofs.positions.length > 0);
  assert.ok(near.windows && near.windows.positions.length > 0);

  // Verify walls are buried 5 m below building baseY (200 - 5 = 195)
  let minWallY = Infinity;
  for (let i = 1; i < near.walls!.positions.length; i += 3) {
    if (near.walls!.positions[i] < minWallY) minWallY = near.walls!.positions[i];
  }
  assert.equal(minWallY, dmToGameY(2000) - BUILDING_BURY_DEPTH_M);

  const mid = buildTileMidGeometryBundle(syntheticTile, grid, 500, 50);
  assert.ok(mid.buildingsSimple && mid.buildingsSimple.positions.length > 0);

  const lod = buildLodSupertileGeometryData({
    id: '0_0',
    sx: 0,
    sz: 0,
    centerX: 0,
    centerZ: 0,
    volumes: [{ cxDm: 0, czDm: 0, widthDm: 200, depthDm: 200, baseYdm: 2000, heightDm: 120, styleCode: 2 }],
  });
  assert.ok(lod && lod.positions.length > 0);

  // Static collider adapter emits 'poly' colliders in world XZ matching real footprints
  const cols = buildTileStaticColliders(syntheticTile);
  assert.equal(cols.length, 1);
  assert.equal(cols[0].kind, 'poly');
});

test('F5 rotated 45° building poly collider avoids invisible AABB walls and indexes by radius', () => {
  // 20m x 10m rectangle centered at tile local (10, -5), rotated 45°
  const tileCenterX = 500;
  const tileCenterZ = -250;
  const localCx = 10;
  const localCz = -5;
  const hw = 10;
  const hh = 5;
  const cos = Math.SQRT1_2;
  const sin = Math.SQRT1_2;
  const cornersLocal: Array<[number, number]> = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];
  const polyDm: number[] = [];
  let minWx = Infinity;
  let maxWx = -Infinity;
  let minWz = Infinity;
  let maxWz = -Infinity;
  for (const [lx, lz] of cornersLocal) {
    const rx = localCx + lx * cos - lz * sin;
    const rz = localCz + lx * sin + lz * cos;
    polyDm.push(Math.round(rx * 10), Math.round(rz * 10));
    const wx = tileCenterX + rx;
    const wz = tileCenterZ + rz;
    if (wx < minWx) minWx = wx;
    if (wx > maxWx) maxWx = wx;
    if (wz < minWz) minWz = wz;
    if (wz > maxWz) maxWz = wz;
  }
  const tile: TileData = {
    id: 'rot_0',
    ix: 1,
    iz: 0,
    centerX: tileCenterX,
    centerZ: tileCenterZ,
    region: 'caldas',
    renderRoads: [],
    graphEdges: [],
    buildings: [
      {
        osmId: 4242,
        styleCode: 0,
        floors: 3,
        heightDm: 96,
        baseYdm: 4500,
        name: 'Rotado',
        polyDm,
      },
    ],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: { cellSizeM: 50, cols: 1, rows: 1, municipalityIds: [0], barrioIds: [0] },
  };

  const cols = buildTileStaticColliders(tile);
  assert.equal(cols.length, 1);
  const col = cols[0];
  assert.equal(col.kind, 'poly');
  if (col.kind !== 'poly') return;

  assert.equal(col.pts.length, 4);
  assert.ok(Math.abs(col.height! - 9.6) < 0.01);
  // Centroid matches rotated center within decimeter rounding
  assert.ok(Math.abs(col.x - (tileCenterX + localCx)) < 0.15);
  assert.ok(Math.abs(col.z - (tileCenterZ + localCz)) < 0.15);
  const expectedMaxR = Math.hypot(hw, hh);
  assert.ok(Math.abs(col.radius - (expectedMaxR + 0.5)) < 0.2);

  // StaticColliderIndex indexes 'poly' by radius and returns it on queryNear
  const index = new StaticColliderIndex();
  index.insertTile(tile.id, cols);
  const out: typeof cols = [];
  index.queryNear(col.x, col.z, 1, out);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, col.id);

  // Verify real game collision helper (isPointInsideStaticColliderXZ) against the indexed poly collider
  const prevMap = getActiveMap();
  setActiveMap({ ...CALDAS_MAP, colliders: index });
  try {
    // Inside center DOES collide
    assert.equal(isPointInsideStaticColliderXZ(col.x, col.z, 0.5), true);

    // Corner of axis-aligned bounding box is inside AABB but clearly OUTSIDE the 45° polygon
    const aabbCornerX = minWx + 0.8;
    const aabbCornerZ = minWz + 0.8;
    assert.ok(aabbCornerX > minWx && aabbCornerX < maxWx);
    assert.ok(aabbCornerZ > minWz && aabbCornerZ < maxWz);
    assert.equal(
      isPointInsideStaticColliderXZ(aabbCornerX, aabbCornerZ, 0.5),
      false,
      'Point inside AABB corner but outside 45°-rotated building must NOT collide'
    );
  } finally {
    setActiveMap(prevMap);
  }
});

test('F5 200-tile load/unload leak test, near-only colliders, build budget, boundary, population, and graph.y->gameY routing', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
    });

    const scene = new THREE.Scene();
    const { bundle, materialDisposes } = makeHeadlessMaterials();
    const colliderIndex = new StaticColliderIndex();
    const world = new AburraStreamingWorld({
      scene,
      streamer,
      materials: bundle,
      colliderIndex,
      syncPopulationSegments: true,
      regions: [
        { id: 'sur', nombre: 'Sur', horneada: true },
        { id: 'norte', nombre: 'Norte', horneada: true },
        { id: 'envigado', nombre: 'Envigado', horneada: null },
      ],
    });

    const baselineCaldasSegments = getDrivableSegmentCount();
    assert.ok(baselineCaldasSegments > 0, 'Expected Caldas clásico baseline drivable segments');

    await streamer.init();
    // Initial position inside baked south tile
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();

    // Verify playable boundary & "Cargando zona…" before tiles are mounted vs outside baked union
    const outsideEval = evaluatePlayableArea(streamer, 50000, 50000, [
      { id: 'caldas', nombre: 'Caldas', horneada: null },
    ]);
    assert.equal(outsideEval.isInside, false);
    assert.equal(outsideEval.warningText, 'Zona aún no disponible · Próximamente: Caldas');

    // Sliding barrier keeps entity inside union of baked tiles
    const clamped = clampToPlayableArea(
      streamer,
      fx.southCenter.x,
      fx.southCenter.z,
      fx.southCenter.x + 25000,
      fx.southCenter.z
    );
    assert.equal(clamped.blocked, true);
    assert.equal(clamped.x, fx.southCenter.x);

    // Sync streamer -> build queue respects max 1 fine tile per frame
    world.syncFromStreamer();
    const firstBuilt = world.flushBuildQueue(1, 2.0);
    assert.ok(firstBuilt >= 1);
    const statsAfterOne = world.getStats();
    assert.ok(statsAfterOne.nearTileRigs + statsAfterOne.midTileRigs <= 1);

    // Flush remaining queued rigs
    let safety = 0;
    while (world.getStats().queuedBuilds > 0 && safety < 20) {
      world.flushBuildQueue(1, 50);
      safety++;
    }

    const readyEval = world.evaluatePlayerZone(fx.southCenter.x, fx.southCenter.z);
    assert.equal(readyEval.isInside, true);
    assert.equal(readyEval.tileReady, true);
    assert.equal(readyEval.shouldFreezePlayer, false);
    assert.equal(readyEval.warningText, null);

    // Base supertile cutout hides loaded fine tiles whenever the supertile exists in base/
    if (world.getStats().baseRigs > 0 && streamer.getBaseGrid(fx.supertileId)) {
      assert.notEqual(world.getBaseHiddenMask(fx.supertileId), 0);
    }

    // Near-only colliders and dynamic population segments
    const nearColliders = world.getStats().activeColliders;
    assert.ok(nearColliders >= 0);
    const nearSegments = world.getNearRoadSegments().length;
    assert.equal(getDrivableSegmentCount(), nearSegments);

    // Downgrade south tile to mid -> its colliders must be removed immediately
    world.mountTile(fx.southKey, 'mid');
    assert.equal(colliderIndex.hasTile(fx.southKey), false);

    // Verify graph.y -> gameY conversion on routing
    const manifest = streamer.getManifest()!;
    const graph = streamer.getGraph()!;
    assert.ok(graph.nodeCount > 0);
    const aIdx = 0;
    const bIdx = Math.min(graph.nodeCount - 1, 1);
    const metersPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const startLL = {
      lat: manifest.origin.lat - graph.z[aIdx] / 110574,
      lng: manifest.origin.lng + graph.x[aIdx] / metersPerDegLng,
    };
    const goalLL = {
      lat: manifest.origin.lat - graph.z[bIdx] / 110574,
      lng: manifest.origin.lng + graph.x[bIdx] / metersPerDegLng,
    };
    const t0 = performance.now();
    const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, startLL, goalLL);
    const routeMs = performance.now() - t0;
    assert.ok(routeMs < 50, `Expected A* < 50 ms, got ${routeMs.toFixed(2)} ms`);
    if (route.length > 0) {
      assert.equal(route[0].y, graphYToGameY(route[0].altitudeM, manifest.heightBase));
    }

    // Verify sectorNameAt returns valid localized sector string
    const sector = world.sectorNameAt(fx.southCenter.x, fx.southCenter.z);
    assert.ok(typeof sector === 'string' && sector.length > 0);

    // Snapshot mounted rigs before the 200-tile leak test
    world.unloadTile(fx.southKey);
    world.unloadTile(fx.northKey);
    const beforeLeak = world.getStats();
    const beforeChildren = world.rootGroup.children.length;
    assert.equal(colliderIndex.size, 0);

    // 200-tile mount/unload leak test (alternating near & mid rings)
    for (let i = 0; i < 200; i++) {
      const key = i % 2 === 0 ? fx.southKey : fx.northKey;
      const ring = i % 3 === 0 ? 'mid' : 'near';
      assert.equal(world.mountTile(key, ring), true);
      assert.equal(world.unloadTile(key), true);
    }

    const afterLeak = world.getStats();
    assert.equal(
      afterLeak.activeGeometries,
      beforeLeak.activeGeometries,
      'Geometry leak detected after 200 load/unload cycles'
    );
    assert.equal(
      afterLeak.geometriesCreated - afterLeak.geometriesDisposed,
      beforeLeak.activeGeometries
    );
    assert.equal(colliderIndex.size, 0, 'Collider leak detected after 200 load/unload cycles');
    assert.equal(world.rootGroup.children.length, beforeChildren, 'Scene graph nodes leaked after 200 cycles');
    assert.equal(materialDisposes(), 0, 'Shared materials MUST NOT be disposed per tile');

    // Disposing world unloads all remaining supertiles and restores Caldas clásico drivable segments
    world.dispose();
    assert.equal(world.getStats().activeGeometries, 0);
    assert.equal(world.rootGroup.children.length, 0);
    assert.equal(getDrivableSegmentCount(), baselineCaldasSegments);
    assert.equal(materialDisposes(), 0, 'World with ownsMaterials=false must not dispose shared bundle');

    streamer.dispose();
    bundle.dispose();
  } finally {
    setDynamicDrivableSegments(null);
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('F5 real baked Caldas routing and sector check (if public/maps/aburra exists)', async () => {
  const realDir = path.resolve('public/maps/aburra');
  try {
    await fs.access(path.join(realDir, 'manifest.json'));
  } catch {
    return;
  }

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'low',
    disableWorker: true,
    fetchBytes: makeDiskFetchBytes(realDir),
  });
  await streamer.init();
  streamer.update(0, 0, 0, 0, false);
  await streamer.waitForIdle();

  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph()!;
  assert.ok(graph.nodeCount > 100);

  // Pick two nodes within the baked graph and verify game Y conversion & < 50 ms A*
  const metersPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
  const startNode = 0;
  const goalNode = Math.min(graph.nodeCount - 1, 50);
  const startLL = {
    lat: manifest.origin.lat - graph.z[startNode] / 110574,
    lng: manifest.origin.lng + graph.x[startNode] / metersPerDegLng,
  };
  const goalLL = {
    lat: manifest.origin.lat - graph.z[goalNode] / 110574,
    lng: manifest.origin.lng + graph.x[goalNode] / metersPerDegLng,
  };
  const t0 = performance.now();
  const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, startLL, goalLL);
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `Expected real Caldas A* < 50 ms, got ${ms.toFixed(2)} ms`);
  for (let i = 0; i < Math.min(route.length, 5); i++) {
    assert.ok(
      Math.abs(route[i].y - (route[i].altitudeM - manifest.heightBase)) < 1e-4,
      'route point y must be converted from real altitude to game Y'
    );
  }

  // Pick a real baked tile from Caldas manifest (not origin 0,0 which is Medellín centro)
  const firstTileKey = Object.keys(manifest.tiles)[0];
  const [tix, tiz] = firstTileKey.split('_').map(Number);
  const tileCenterX = manifest.gridOriginXZ.minX + (tix + 0.5) * manifest.tileSize;
  const tileCenterZ = manifest.gridOriginXZ.minZ + (tiz + 0.5) * manifest.tileSize;
  const stId = `${Math.floor(tix / 4)}_${Math.floor(tiz / 4)}`;

  // Before loading tiles, standing inside a baked tile freezes the player with "Cargando zona…"
  const loadingEval = evaluatePlayableArea(streamer, tileCenterX, tileCenterZ);
  assert.equal(loadingEval.isInside, true);
  assert.equal(loadingEval.tileReady, false);
  assert.equal(loadingEval.shouldFreezePlayer, true);
  assert.equal(loadingEval.warningText, 'Cargando zona…');

  // Stream that real baked Caldas tile and verify base supertile 500 m cutout & sectorNameAt
  streamer.update(tileCenterX, tileCenterZ, 0, 0, false);
  await streamer.waitForIdle();

  const scene = new THREE.Scene();
  const { bundle } = makeHeadlessMaterials();
  const world = new AburraStreamingWorld({ scene, streamer, materials: bundle });
  assert.equal(world.mountTile(firstTileKey, 'near'), true);
  assert.equal(world.mountBaseSupertile(stId), true);
  assert.notEqual(world.getBaseHiddenMask(stId), 0, 'Real Caldas base supertile must cut out loaded 500 m tile');

  const readyEval = world.evaluatePlayerZone(tileCenterX, tileCenterZ);
  assert.equal(readyEval.tileReady, true);
  assert.equal(readyEval.shouldFreezePlayer, false);
  assert.equal(readyEval.warningText, null);

  const sector = world.sectorNameAt(tileCenterX, tileCenterZ);
  assert.ok(typeof sector === 'string' && sector.length > 0);

  world.dispose();
  assert.equal(world.getStats().activeGeometries, 0);
  bundle.dispose();
  streamer.dispose();
});

test('F5 plazas use plaza material (not grass), 2 m sidewalks on roadClass 1-3, instanced props in near/mid, and circle colliders in near only', async () => {
  const grid = makeFlatHeightGrid(11, 200, 0);
  const tile: TileData = {
    id: '20_20',
    ix: 20,
    iz: 20,
    centerX: 0,
    centerZ: 0,
    region: 'caldas',
    renderRoads: [
      {
        osmId: 1,
        roadClass: 2,
        widthM: 8,
        oneway: 0,
        name: 'Carrera 50',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-500, 0, 500, 0],
      },
      {
        osmId: 2,
        roadClass: 0, // highway trunk: NO sidewalk
        widthM: 14,
        oneway: 1,
        name: 'Autopista',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-500, -400, 500, -400],
      },
      {
        osmId: 3,
        roadClass: 1, // bridge: NO sidewalk
        widthM: 10,
        oneway: 0,
        name: 'Puente',
        bridge: true,
        tunnel: false,
        layer: 1,
        ptsDm: [-500, 400, 500, 400],
        yDm: [2060, 2060],
      },
    ],
    graphEdges: [],
    buildings: [],
    water: [],
    green: [
      {
        osmId: 300,
        kind: 0,
        name: 'Parque Principal Legacy',
        ptsDm: [-200, 100, 200, 100, 200, 300, -200, 300],
      },
      {
        osmId: 301,
        kind: 0,
        name: 'Parque Verde',
        ptsDm: [300, 100, 450, 100, 450, 250, 300, 250],
      },
    ],
    plazas: [
      {
        osmId: 310,
        name: 'Plaza Central',
        ptsDm: [-400, -250, -200, -250, -200, -100, -400, -100],
      },
    ],
    rail: [],
    pois: [],
    trees: [
      { osmId: 801, kind: 'tree', ptsDm: [100, -100] },
      { osmId: 802, kind: 'tree_row', ptsDm: [-200, -50, 200, -50] },
    ],
    streetLamps: [{ osmId: 901, xDm: 50, zDm: 60, yDm: 2000 }],
    trafficSignals: [{ osmId: 902, xDm: -50, zDm: 60, yDm: 2000 }],
    crossings: [{ osmId: 903, kind: 'crossing', xDm: 0, zDm: 0, yDm: 2000 }],
    boundaryGrid: { cellSizeM: 100, cols: 5, rows: 5, municipalityIds: new Array(25).fill(0), barrioIds: new Array(25).fill(0) },
  };

  // 1. Near bundle geometry checks
  const near = buildTileNearGeometryBundle(tile, grid, 500, 50);
  const green = near.green;
  const plazas = near.plazas;
  assert.ok(plazas && plazas.positions.length > 0, 'Plaza geometry must be generated');
  assert.ok(green && green.positions.length > 0, 'Ordinary park remains in green');
  const greenPos: Float32Array = green.positions;
  const plazaPos: Float32Array = plazas.positions;
  // Parque Principal Legacy (x in [-20,20], z in [10,30]) must NOT appear in green geometry
  for (let i = 0; i < greenPos.length; i += 3) {
    const gx = greenPos[i];
    const gz = greenPos[i + 2];
    assert.equal(gx >= -20.1 && gx <= 20.1 && gz >= 10 && gz <= 30.1, false, 'Plaza park must NOT be drawn as grass');
  }
  // Parque Principal Legacy AND Plaza Central MUST appear in plazas geometry
  let foundLegacyInPlaza = false;
  let foundSquareInPlaza = false;
  for (let i = 0; i < plazaPos.length; i += 3) {
    const px = plazaPos[i];
    const pz = plazaPos[i + 2];
    if (px >= -20.1 && px <= 20.1 && pz >= 10 && pz <= 30.1) foundLegacyInPlaza = true;
    if (px >= -40.1 && px <= -19.9 && pz >= -25.1 && pz <= -9.9) foundSquareInPlaza = true;
  }
  assert.equal(foundLegacyInPlaza, true);
  assert.equal(foundSquareInPlaza, true);

  // Sidewalks generated ONLY for roadClass 1-3 at-grade (Carrera 50, width=8 -> half=4 -> outer=6)
  assert.ok(near.sidewalks && near.sidewalks.positions.length > 0);
  let maxAbsSwZ = 0;
  for (let i = 2; i < near.sidewalks!.positions.length; i += 3) {
    maxAbsSwZ = Math.max(maxAbsSwZ, Math.abs(near.sidewalks!.positions[i]));
  }
  assert.ok(Math.abs(maxAbsSwZ - 6.0) < 0.05, `Expected 2m sidewalk outer edge at 6m, got ${maxAbsSwZ}`);

  // Instanced props extracted (1 single tree + 6 sampled from 40 m row at 8 m spacing)
  assert.equal(near.props.trees.length, 7);
  assert.equal(near.props.streetLamps.length, 1);
  assert.equal(near.props.trafficSignals.length, 1);

  // 2. Circle colliders emitted for street lamps and traffic signals
  const cols = buildTileStaticColliders(tile);
  const circleCols = cols.filter((c) => c.kind === 'circle');
  assert.equal(circleCols.length, 2);

  // 3. AburraStreamingWorld mounts plazas (with plaza mat), sidewalks, and instanced props in near & mid
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
    });
    await streamer.init();
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();
    const scene = new THREE.Scene();
    const { bundle, materialDisposes } = makeHeadlessMaterials();
    const colliderIndex = new StaticColliderIndex();
    const world = new AburraStreamingWorld({ scene, streamer, materials: bundle, colliderIndex });

    assert.equal(world.mountTile(fx.southKey, 'near'), true);
    const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${fx.southKey}-near`)!;
    const plazaMesh = nearGrp.children.find((c) => c.name === 'plazas') as THREE.Mesh;
    assert.ok(plazaMesh);
    assert.equal(plazaMesh.material, bundle.plazas);
    assert.notEqual(plazaMesh.material, bundle.green);
    assert.ok(nearGrp.children.find((c) => c.name === 'sidewalks'));
    assert.equal(nearGrp.children.find((c) => c.name === 'trees-trunks'), undefined, 'Valle must never build legacy tree trunks');
    assert.equal(nearGrp.children.find((c) => c.name === 'trees-crowns'), undefined, 'Valle must never build legacy tree crowns');
    assert.ok(nearGrp.children.find((c) => c.name === 'street-lamps'));
    assert.ok(nearGrp.children.find((c) => c.name === 'traffic-signals'));
    const nearOut: ReturnType<typeof buildTileStaticColliders> = [];
    colliderIndex.queryNear(fx.southCenter.x, fx.southCenter.z, 500, nearOut);
    assert.ok(nearOut.some((c) => c.kind === 'circle'), 'Near ring must have circle colliders for poles');

    // Downgrade to mid -> still zero legacy tree meshes and removes circle colliders
    assert.equal(world.mountTile(fx.southKey, 'mid'), true);
    const midGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${fx.southKey}-mid`)!;
    assert.equal(midGrp.children.find((c) => c.name === 'trees-trunks'), undefined, 'Mid ring must never build legacy tree trunks');
    assert.equal(midGrp.children.find((c) => c.name === 'trees-crowns'), undefined, 'Mid ring must never build legacy tree crowns');
    assert.ok(midGrp.children.find((c) => c.name === 'street-lamps'));
    assert.ok(midGrp.children.find((c) => c.name === 'traffic-signals'));
    assert.equal(colliderIndex.size, 0, 'Mid ring must NOT keep pole colliders');

    world.dispose();
    assert.equal(materialDisposes(), 0);
    bundle.dispose();
    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('F5 near ring renders elevated metro station platform and label next to rail line, omits in mid ring', async () => {
  const grid = makeFlatHeightGrid(11, 200, 0);
  const baseTile: TileData = {
    id: '21_21',
    ix: 21,
    iz: 21,
    centerX: 0,
    centerZ: 0,
    region: 'la-estrella',
    renderRoads: [],
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    plazas: [],
    rail: [
      {
        osmId: 5001,
        kind: 'subway',
        bridge: true,
        tunnel: false,
        layer: 1,
        name: 'Línea A',
        ptsDm: [-1000, -50, 1000, -50],
        yDm: [2080, 2080],
      },
    ],
    pois: [
      {
        osmId: 6001,
        name: 'Estación La Estrella',
        category: 'metro_station',
        xDm: 0,
        zDm: 0,
        yDm: 2000,
      },
    ],
    trees: [],
    streetLamps: [],
    trafficSignals: [],
    crossings: [],
    boundaryGrid: { cellSizeM: 100, cols: 5, rows: 5, municipalityIds: new Array(25).fill(0), barrioIds: new Array(25).fill(0) },
  };

  // 1. Geometry bundle places elevated platform beside rail line
  const near = buildTileNearGeometryBundle(baseTile, grid, 500, 50);
  assert.ok(near.metroStationPlatforms && near.metroStationPlatforms.positions.length > 0);
  assert.equal(near.metroStations.length, 1);
  assert.equal(near.metroStations[0].name, 'Estación La Estrella');
  assert.equal(near.metroStations[0].isElevated, true);
  assert.ok(near.metroStations[0].y > near.metroStations[0].groundY + 5, 'Platform must be elevated above ground');

  // 2. Mount in AburraStreamingWorld (near mounts platform + label, mid omits them)
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
    });
    await streamer.init();
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();

    // Inject metro station POI + rail line into the loaded south tile in memory
    const southTile = streamer.getTile(fx.southKey)!;
    southTile.rail.push({
      osmId: 7001,
      kind: 'subway',
      bridge: true,
      tunnel: false,
      layer: 1,
      name: 'Línea A',
      ptsDm: [-1000, -50, 1000, -50],
      yDm: [2080, 2080],
    });
    southTile.pois.push({
      osmId: 8001,
      name: 'Estación La Estrella',
      category: 'metro_station',
      xDm: 0,
      zDm: 0,
      yDm: 2000,
    });

    const scene = new THREE.Scene();
    const { bundle, materialDisposes } = makeHeadlessMaterials();
    const world = new AburraStreamingWorld({ scene, streamer, materials: bundle });

    assert.equal(world.mountTile(fx.southKey, 'near'), true);
    const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${fx.southKey}-near`)!;
    assert.ok(nearGrp.children.find((c) => c.name === 'metro-stations'), 'Near ring must mount metro-stations mesh');
    const labelNode = nearGrp.children.find((c) => c.name === 'metro-station-label-8001');
    assert.ok(labelNode, 'Near ring must mount metro station label node');
    assert.equal(labelNode.userData.label, 'Estación La Estrella');

    assert.equal(world.mountTile(fx.southKey, 'mid'), true);
    const midGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${fx.southKey}-mid`)!;
    assert.equal(midGrp.children.find((c) => c.name === 'metro-stations'), undefined, 'Mid ring must omit metro-stations');
    assert.equal(midGrp.children.find((c) => c.name === 'metro-station-label-8001'), undefined, 'Mid ring must omit label');

    world.dispose();
    assert.equal(world.getStats().activeGeometries, 0);
    assert.equal(materialDisposes(), 0);
    bundle.dispose();
    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});

test('F5 mid ring batches opaque layers into one mid-opaque mesh and toggles buildings via drawRange', async () => {
  const fx = await bakeFixtureIntoTemp();
  try {
    const streamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      preset: 'medium',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(fx.outDir),
    });
    await streamer.init();
    streamer.update(fx.southCenter.x, fx.southCenter.z, 0, 0, false);
    await streamer.waitForIdle();

    const scene = new THREE.Scene();
    const { bundle, materialDisposes } = makeHeadlessMaterials();
    const midOpaqueMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    bundle.midOpaque = midOpaqueMat;
    const world = new AburraStreamingWorld({ scene, streamer, materials: bundle });

    assert.equal(world.mountTile(fx.southKey, 'mid'), true);
    const midGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${fx.southKey}-mid`)!;
    assert.ok(midGrp, 'Expected mid tile group');
    assert.ok(midGrp.children.find((c) => c.name === 'terrain'), 'terrain must stay separate');
    const midOpaque = midGrp.children.find((c) => c.name === 'mid-opaque') as THREE.Mesh | undefined;
    assert.ok(midOpaque, 'Expected batched mid-opaque mesh');
    assert.equal(midOpaque.material, midOpaqueMat);
    assert.equal(midGrp.children.find((c) => c.name === 'green'), undefined);
    assert.equal(midGrp.children.find((c) => c.name === 'roads'), undefined);
    assert.equal(midGrp.children.find((c) => c.name === 'buildings-simple'), undefined);

    const totalVerts = midOpaque.geometry.getAttribute('position').count;
    assert.ok(totalVerts > 0);
    assert.equal(midOpaque.geometry.drawRange.count, totalVerts);

    world.setBuildingsVisible(false);
    const hiddenCount = midOpaque.geometry.drawRange.count;
    assert.ok(hiddenCount >= 0 && hiddenCount <= totalVerts);
    assert.ok(hiddenCount < totalVerts, 'Hiding buildings must trim drawRange below total vertices');

    world.setBuildingsVisible(true);
    assert.equal(midOpaque.geometry.drawRange.count, totalVerts);

    world.dispose();
    assert.equal(world.getStats().activeGeometries, 0);
    assert.equal(materialDisposes(), 0);
    midOpaqueMat.dispose();
    bundle.dispose();
    streamer.dispose();
  } finally {
    await fs.rm(fx.tmpDir, { recursive: true, force: true });
  }
});
