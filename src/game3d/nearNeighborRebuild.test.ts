import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { TileStreamer } from '../world/streaming/TileStreamer';
import {
  generateProceduralTileData,
  synthesizeTileHeightGrid,
} from '../world/streaming/proceduralTileGenerator';
import type { AburraManifest } from '../world/streaming/types';
import { AburraStreamingWorld } from './AburraStreamingWorld';
import { createAburraPropGeometries } from './aburraPropModels';
import type { AburraMaterialBundle } from './aburraWorldMaterials';
import { TreeSystem } from './trees/TreeSystem';

function makeHeadlessMaterials(): AburraMaterialBundle {
  const mat = new THREE.MeshBasicMaterial();
  const props = createAburraPropGeometries();
  return {
    terrain: mat,
    baseTerrain: mat,
    roads: mat,
    bridges: mat,
    tunnelPortals: mat,
    water: mat,
    green: mat,
    plazas: mat,
    sidewalks: mat,
    rail: mat,
    walls: mat,
    trim: mat,
    roofs: mat,
    windows: mat,
    buildingsSimple: mat,
    lodVolumes: mat,
    treeTrunk: mat,
    treeCrown: mat,
    iron: mat,
    lampBulb: mat,
    signalTrim: mat,
    signalLens: mat,
    props,
    dispose() {
      mat.dispose();
      props.dispose();
    },
  };
}

function sampleMeshMaxY(
  mesh: THREE.Mesh | undefined,
  wx: number,
  wz: number
): number {
  if (!mesh) return -Infinity;
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return -Infinity;
  const idx = mesh.geometry.getIndex();
  const parentPos = mesh.parent ? mesh.parent.position : mesh.position;
  const lx = wx - parentPos.x;
  const lz = wz - parentPos.z;
  const n = idx ? idx.count : pos.count;
  let best = -Infinity;
  for (let i = 0; i < n; i += 3) {
    const a = idx ? idx.getX(i) : i;
    const b = idx ? idx.getX(i + 1) : i + 1;
    const c = idx ? idx.getX(i + 2) : i + 2;
    const ax = pos.getX(a), az = pos.getZ(a);
    const bx = pos.getX(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cz = pos.getZ(c);
    const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
    const minz = Math.min(az, bz, cz), maxz = Math.max(az, bz, cz);
    if (lx < minx - 0.01 || lx > maxx + 0.01 || lz < minz - 0.01 || lz > maxz + 0.01) continue;
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-8) continue;
    const u = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / det;
    const v = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / det;
    const w = 1 - u - v;
    if (u >= -1e-3 && v >= -1e-3 && w >= -1e-3) {
      const y = u * pos.getY(a) + v * pos.getY(b) + w * pos.getY(c);
      if (y > best) best = y;
    }
  }
  return best;
}

function countTerrainOverRoadAtJ1(world: AburraStreamingWorld): number {
  const grp63 = world.rootGroup.children.find((c) => c.name === 'aburra-tile-9_63-near');
  const grp64 = world.rootGroup.children.find((c) => c.name === 'aburra-tile-9_64-near');
  assert.ok(grp63 && grp64, 'Expected both 9_63 and 9_64 mounted as near');
  const t63 = grp63.children.find((c) => c.name === 'terrain') as THREE.Mesh | undefined;
  const r63 = grp63.children.find((c) => c.name === 'roads') as THREE.Mesh | undefined;
  const i63 = grp63.children.find((c) => c.name === 'intersections') as THREE.Mesh | undefined;
  const t64 = grp64.children.find((c) => c.name === 'terrain') as THREE.Mesh | undefined;
  const r64 = grp64.children.find((c) => c.name === 'roads') as THREE.Mesh | undefined;
  const i64 = grp64.children.find((c) => c.name === 'intersections') as THREE.Mesh | undefined;

  let overCount = 0;
  for (let wz = 14025; wz <= 14038; wz += 1) {
    for (let wx = -5096; wx <= -5089; wx += 1) {
      const ty = Math.max(sampleMeshMaxY(t63, wx, wz), sampleMeshMaxY(t64, wx, wz));
      const ry = Math.max(
        sampleMeshMaxY(r63, wx, wz),
        sampleMeshMaxY(i63, wx, wz),
        sampleMeshMaxY(r64, wx, wz),
        sampleMeshMaxY(i64, wx, wz)
      );
      if (ry > -100 && ty > ry + 0.02) overCount++;
    }
  }
  return overCount;
}

test('near tile rebuilds in full when cardinal neighbor height grid arrives (9_64 / 9_63 J1 seam)', async () => {
  if (!fs.existsSync('public/maps/aburra/manifest.json')) return;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const clean = String(url).split('?')[0];
    const filePath = 'public' + (clean.startsWith('/') ? clean : '/' + clean);
    if (!fs.existsSync(filePath)) return new Response(null, { status: 404 });
    const buf = fs.readFileSync(filePath);
    return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { status: 200 });
  }) as typeof fetch;

  const streamer = new TileStreamer({ baseUrl: '/maps/aburra' });
  try {
    await streamer.init();
    await streamer.loadGraph();
    streamer.update(-5054.1, 13987.4, 0, 0, false);
    await streamer.waitForTiles(['9_63', '9_64']);

    const tile63 = streamer.getTile('9_63');
    const grid63 = streamer.getHeightGrid('9_63');
    assert.ok(tile63 && grid63);

    // Hide 9_63 initially so 9_64 mounts without its north cardinal neighbor
    const origGetHeight = streamer.getHeightGrid.bind(streamer);
    const origGetTile = streamer.getTile.bind(streamer);
    let hide63 = true;
    streamer.getHeightGrid = (key: string) => (hide63 && key === '9_63' ? null : origGetHeight(key));
    streamer.getTile = (key: string) => (hide63 && key === '9_63' ? null : origGetTile(key));

    const scene = new THREE.Scene();
    const materials = makeHeadlessMaterials();
    const world = new AburraStreamingWorld({
      scene,
      streamer,
      materials,
      useGeometryWorkers: false,
      geometryCache: null,
    });

    const wInternal = world as unknown as {
      desiredTileRings: Map<string, 'near' | 'mid' | 'none'>;
    };
    wInternal.desiredTileRings.set('9_64', 'near');
    wInternal.desiredTileRings.set('9_63', 'near');

    // Mount 9_64 first without 9_63 -> reproduces terrain poking through road at J1
    assert.equal(world.mountTile('9_64', 'near'), true);

    // Reveal 9_63 and mount it -> verify the grass strip exists BEFORE 9_64's queued rebuild runs
    hide63 = false;
    assert.equal(world.mountTile('9_63', 'near'), true);
    const overBefore = countTerrainOverRoadAtJ1(world);
    assert.ok(overBefore > 0, `Expected terrain over road before 9_64 rebuild, got ${overBefore}`);

    // Flush queued rebuild (must be a full near tile rebuild, NOT only terrainNormals)
    world.flushBuildQueue(4, 2000);
    const overAfter = countTerrainOverRoadAtJ1(world);
    assert.equal(overAfter, 0, `Expected 0 terrain-over-road samples after rebuild, got ${overAfter}`);

    world.dispose();
    materials.dispose();
  } finally {
    streamer.dispose();
    globalThis.fetch = origFetch;
  }
});

test('scheduleAsyncTileBuild replaces stale readyToUploadQueue entry when bypassCache is true', () => {
  const streamer = {
    getManifest: () => null,
    getTile: () => null,
    getHeightGrid: () => null,
    getGraph: () => null,
  } as unknown as TileStreamer;
  const scene = new THREE.Scene();
  const materials = makeHeadlessMaterials();
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    useGeometryWorkers: false,
    geometryCache: null,
  });

  const wInternal = world as unknown as {
    geometryPool: object | null;
    readyToUploadKeys: Set<string>;
    readyToUploadQueue: Array<{
      key: string;
      ring: 'near' | 'mid';
      bundle: object;
      neighborMask: number;
      priority: number;
      forceReplace: boolean;
    }>;
    scheduleAsyncTileBuild: (
      key: string,
      ring: 'near' | 'mid',
      priority: number,
      bypassCache?: boolean,
      allowCache?: boolean
    ) => void;
  };
  wInternal.geometryPool = {};
  wInternal.readyToUploadKeys.add('9_64');
  wInternal.readyToUploadQueue.push({
    key: '9_64',
    ring: 'near',
    bundle: {},
    neighborMask: 0,
    priority: 10,
    forceReplace: false,
  });

  // Without bypassCache, keep existing queued entry
  wInternal.scheduleAsyncTileBuild('9_64', 'near', 5, false, true);
  assert.equal(wInternal.readyToUploadKeys.has('9_64'), true);
  assert.equal(wInternal.readyToUploadQueue.length, 1);
  assert.equal(wInternal.readyToUploadQueue[0].priority, 5);

  // With bypassCache=true, cancel/evict stale entry even when ring matches
  wInternal.scheduleAsyncTileBuild('9_64', 'near', 2, true, true);
  assert.equal(wInternal.readyToUploadKeys.has('9_64'), false);
  assert.equal(wInternal.readyToUploadQueue.length, 0);

  wInternal.geometryPool = null;
  world.dispose();
  materials.dispose();
});

test('mid->near upgrade and near->near rebuild preserve registered TreeSystem trees', () => {
  if (!fs.existsSync('public/maps/aburra/manifest.json')) return;
  const manifest = JSON.parse(
    fs.readFileSync('public/maps/aburra/manifest.json', 'utf8')
  ) as AburraManifest;

  const key = '-1_63';
  const grid = synthesizeTileHeightGrid(-1, 63, manifest, null, {});
  const tile = generateProceduralTileData(-1, 63, manifest, grid, {});
  assert.ok((tile.trees?.length ?? 0) > 100, 'Expected lush trees on outer mountain tile -1_63');

  const streamer = {
    getManifest: () => manifest,
    getTile: (k: string) => (k === key ? tile : null),
    getHeightGrid: (k: string) => (k === key ? grid : null),
    getBaseGrid: () => null,
    getGraph: () => null,
    getActiveNearKeys: () => [],
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    heightAt: () => null,
    isInsidePlayableArea: () => true,
    isPositionReady: () => true,
    getStats: () => ({
      nearCount: 0,
      midCount: 0,
      farCount: 0,
      cachedTiles: 1,
      cacheBytes: 0,
      maxCacheBytes: 1024,
      inFlightCount: 0,
    }),
  } as unknown as TileStreamer;

  const scene = new THREE.Scene();
  const materials = makeHeadlessMaterials();
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    useGeometryWorkers: false,
    geometryCache: null,
  });
  const ts = new TreeSystem({ renderer: null, maxAnisotropy: 1 });
  world.attachTreeSystem(ts, true);

  // 1) Mount as mid (distant ring)
  assert.equal(world.mountTile(key, 'mid'), true);
  const midRange = ts.getTileLod2Range(key);
  assert.ok(midRange && midRange.count === tile.trees!.length, 'Expected mid mount to register trees');
  const midCount = ts.getStats().registeredTrees;

  // 2) Upgrade mid -> near (player approaches the mountain tile)
  assert.equal(world.mountTile(key, 'near'), true);
  const nearRange = ts.getTileLod2Range(key);
  assert.ok(nearRange && nearRange.count === midCount, 'Expected mid->near upgrade to keep trees registered');
  assert.equal(ts.getStats().registeredTrees, midCount);

  // 3) Rebuild near -> near (e.g. cardinal neighbor arrived)
  assert.equal(world.mountTile(key, 'near'), true);
  const rebuildRange = ts.getTileLod2Range(key);
  assert.ok(rebuildRange && rebuildRange.count === midCount, 'Expected near->near rebuild to keep trees registered');
  assert.equal(ts.getStats().registeredTrees, midCount);

  // 4) Close-up camera must classify LOD0/LOD1 instances (never empty)
  const sampleTree = tile.trees![0];
  const wx = tile.centerX + sampleTree.ptsDm[0] * 0.1;
  const wz = tile.centerZ + sampleTree.ptsDm[1] * 0.1;
  const wy = grid.heightsY[Math.floor(grid.heightsY.length / 2)];
  const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.5, 5000);
  cam.position.set(wx, wy + 10, wz + 20);
  cam.lookAt(wx, wy + 5, wz);
  cam.updateMatrixWorld(true);
  ts.update(cam, 1000, true);
  const st = ts.getStats();
  assert.ok(st.lod0Count + st.lod1Count > 0, `Expected close-up LOD0/LOD1 trees, got lod0=${st.lod0Count} lod1=${st.lod1Count}`);

  world.dispose();
  materials.dispose();
});

