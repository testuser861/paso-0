import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AburraStreamingWorld } from '../AburraStreamingWorld';
import { createValleWorldProps3D } from '../aburraWorldAdapter';
import type { AburraMaterialBundle } from '../aburraWorldMaterials';
import { TileStreamer } from '../../world/streaming/TileStreamer';
import type { AburraManifest, BaseTerrainIndex, DecodedHeightGrid, TileData } from '../../world/streaming/types';
import { ABURRA_CALDAS_SPAWN, ABURRA_VALLEY_ORIGIN } from '../../world/aburraConfig';
import {
  TreeSystem,
  createTreeSystemAsync,
} from './TreeSystem';
import {
  cloneCachedTreeAssets,
  computeTreeCacheKey,
  type CachedTreeAssets,
  type TreeCacheStore,
} from './treeCache';
import { TREE_MODEL_COUNT } from './treeSpecies';

function makeFlatHeightGrid(samplesPerSide = 11, tileSize = 500, h = 0): DecodedHeightGrid {
  return {
    samplesPerSide,
    heightsY: new Float32Array(samplesPerSide * samplesPerSide).fill(h),
  } as unknown as DecodedHeightGrid;
}

function makeSpawnTile(ix: number, iz: number, centerX: number, centerZ: number, tileSize = 500): TileData {
  return {
    id: `${ix}_${iz}`,
    ix,
    iz,
    centerX,
    centerZ,
    region: 'caldas',
    renderRoads: [
      {
        osmId: 101,
        roadClass: 2,
        widthM: 10,
        oneway: 0,
        name: 'Avenida Test',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-1800, 0, 1800, 0],
      },
    ],
    graphEdges: [],
    buildings: [],
    water: [],
    green: [
      {
        osmId: 201,
        kind: 1,
        name: 'Parque Test',
        ptsDm: [-1500, -1500, 1500, -1500, 1500, -300, -1500, -300],
      },
    ],
    plazas: [],
    rail: [],
    metroStations: [],
    barriers: [],
    pois: [],
    trees: [
      { osmId: 301, kind: 'tree', ptsDm: [0, -600] },
      { osmId: 302, kind: 'tree', ptsDm: [200, -650] },
      { osmId: 303, kind: 'tree_row', ptsDm: [-800, -900, 800, -900] },
    ],
  } as unknown as TileData;
}

function createFakeStreamer(spawnTileCount = 1): {
  streamer: TileStreamer;
  tileKeys: string[];
} {
  const origin = ABURRA_VALLEY_ORIGIN;
  const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const spawnX = (ABURRA_CALDAS_SPAWN.lng - origin.lng) * mPerDegLng;
  const spawnZ = -(ABURRA_CALDAS_SPAWN.lat - origin.lat) * 110574;
  const tileSize = 500;
  const ix0 = Math.floor(spawnX / tileSize);
  const iz0 = Math.floor(spawnZ / tileSize);
  const tiles = new Map<string, TileData>();
  const grids = new Map<string, DecodedHeightGrid>();
  const tileKeys: string[] = [];

  for (let i = 0; i < spawnTileCount; i++) {
    const ix = ix0 + i;
    const iz = iz0;
    const key = `${ix}_${iz}`;
    const cx = (ix + 0.5) * tileSize;
    const cz = (iz + 0.5) * tileSize;
    tiles.set(key, makeSpawnTile(ix, iz, cx, cz, tileSize));
    grids.set(key, makeFlatHeightGrid(11, tileSize, 0));
    tileKeys.push(key);
  }

  const manifest: AburraManifest = {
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

  const baseIndex: BaseTerrainIndex | null = null;
  const streamer = {
    init: async () => {},
    waitForIdle: async () => {},
    update: () => {},
    getManifest: () => manifest,
    getBaseIndex: () => baseIndex,
    getGraph: () => null,
    getActiveNearKeys: () => tileKeys,
    getActiveMidKeys: () => [],
    getActiveFarKeys: () => [],
    getTile: (k: string) => tiles.get(k) ?? null,
    getHeightGrid: (k: string) => grids.get(k) ?? null,
    getBaseGrid: () => null,
    heightAt: () => 0,
    sectorNameAt: () => 'Caldas',
    isInsidePlayableArea: () => true,
    isPositionReady: () => true,
    getStats: () => ({
      nearCount: tileKeys.length,
      midCount: 0,
      farCount: 0,
      cachedTiles: tileKeys.length,
      cacheBytes: 0,
      maxCacheBytes: 1024,
      inFlightCount: 0,
    }),
    dispose: () => {},
  } as unknown as TileStreamer;

  return { streamer, tileKeys };
}

function createSimulatedRenderer(maxTextureSize = 2048) {
  let compileAsyncCalls = 0;
  let renderCalls = 0;
  let shadowNeedsUpdateAtFirstRender = false;
  let renderTarget: THREE.WebGLRenderTarget | null = null;
  let autoClear = true;
  let clearAlpha = 1;
  let scissorTest = false;
  let toneMapping: THREE.ToneMapping = THREE.NoToneMapping;
  const clearColor = new THREE.Color(0x000000);
  const viewport = new THREE.Vector4(0, 0, 1280, 720);
  const scissor = new THREE.Vector4(0, 0, 1280, 720);
  const shadowMap = { needsUpdate: false, enabled: true };
  let readPixelsCalls = 0;

  const renderer = {
    capabilities: { maxTextureSize, isWebGL2: true },
    shadowMap,
    get autoClear() {
      return autoClear;
    },
    set autoClear(v: boolean) {
      autoClear = v;
    },
    get toneMapping() {
      return toneMapping;
    },
    set toneMapping(v: THREE.ToneMapping) {
      toneMapping = v;
    },
    getContextAttributes: () => ({ antialias: true }),
    getRenderTarget: () => renderTarget,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => {
      renderTarget = rt;
    },
    getClearColor: (target: THREE.Color) => target.copy(clearColor),
    setClearColor: (c: THREE.Color, a = 1) => {
      clearColor.copy(c);
      clearAlpha = a;
    },
    getClearAlpha: () => clearAlpha,
    getViewport: (target: THREE.Vector4) => target.copy(viewport),
    setViewport: (x: number | THREE.Vector4, y = 0, w = 0, h = 0) => {
      if (x instanceof THREE.Vector4) viewport.copy(x);
      else viewport.set(x, y, w, h);
    },
    getScissor: (target: THREE.Vector4) => target.copy(scissor),
    setScissor: (x: number | THREE.Vector4, y = 0, w = 0, h = 0) => {
      if (x instanceof THREE.Vector4) scissor.copy(x);
      else scissor.set(x, y, w, h);
    },
    getScissorTest: () => scissorTest,
    setScissorTest: (v: boolean) => {
      scissorTest = v;
    },
    clear: () => {},
    clearDepth: () => {},
    render: () => {
      if (renderCalls === 0 && !renderTarget) {
        shadowNeedsUpdateAtFirstRender = shadowMap.needsUpdate;
      }
      if (!renderTarget) {
        renderCalls++;
      }
    },
    readRenderTargetPixels: (
      _rt: THREE.WebGLRenderTarget,
      _x: number,
      _y: number,
      w: number,
      h: number,
      buf: Uint8Array
    ) => {
      readPixelsCalls++;
      // Fast deterministic non-empty bands so dilation & mipmaps exercise real code without inflating test slice timing
      const rowBytes = w * 4;
      const bandA = new Uint8Array(rowBytes);
      for (let x = 0; x < w; x++) {
        const inside = (x & 31) >= 8 && (x & 31) <= 23;
        const o = x * 4;
        bandA[o] = inside ? 56 : 0;
        bandA[o + 1] = inside ? 128 : 0;
        bandA[o + 2] = inside ? 42 : 0;
        bandA[o + 3] = inside ? 255 : 0;
      }
      for (let y = 0; y < h; y++) {
        if ((y & 31) >= 8 && (y & 31) <= 23) {
          buf.set(bandA, y * rowBytes);
        }
      }
    },
    compileAsync: async () => {
      compileAsyncCalls++;
      await new Promise((r) => setTimeout(r, 5));
    },
  } as unknown as THREE.WebGLRenderer;

  return {
    renderer,
    getCompileAsyncCalls: () => compileAsyncCalls,
    getRenderCalls: () => renderCalls,
    getShadowNeedsUpdateAtFirstRender: () => shadowNeedsUpdateAtFirstRender,
    getReadPixelsCalls: () => readPixelsCalls,
  };
}

function createMemoryCacheStore(): {
  store: TreeCacheStore;
  data: Map<string, CachedTreeAssets>;
  stats: { gets: number; sets: number; clears: number };
} {
  const data = new Map<string, CachedTreeAssets>();
  const stats = { gets: 0, sets: 0, clears: 0 };
  const store: TreeCacheStore = {
    async get(key) {
      stats.gets++;
      const found = data.get('current');
      if (!found || found.key !== key) return null;
      return cloneCachedTreeAssets(found);
    },
    async set(_key, value) {
      stats.sets++;
      data.set('current', cloneCachedTreeAssets(value));
      return true;
    },
    async clear() {
      stats.clears++;
      data.clear();
      return true;
    },
  };
  return { store, data, stats };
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
  const created = {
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
  };
  return created as unknown as AburraMaterialBundle;
}

test('Valle never builds legacyTreeMeshes before or after TreeSystem attaches, and registers stored trees on attach', () => {
  const { streamer, tileKeys } = createFakeStreamer(1);
  const scene = new THREE.Scene();
  const materials = makeHeadlessMaterials();
  const world = new AburraStreamingWorld({ scene, streamer, materials, ownsMaterials: true });

  assert.equal(world.mountTile(tileKeys[0], 'near'), true);
  let foundLegacy = false;
  scene.traverse((obj) => {
    if (obj.name === 'trees-trunks' || obj.name === 'trees-crowns') {
      foundLegacy = true;
    }
  });
  assert.equal(foundLegacy, false, 'Must NEVER create legacy trees-trunks or trees-crowns meshes in Valle');

  // Attach TreeSystem afterward while Lab trees are hidden -> root stays hidden until shown again
  world.setTreesVisible(false);
  const ts = new TreeSystem({ renderer: null, maxAnisotropy: 1 });
  world.attachTreeSystem(ts, true);
  assert.ok(ts.getStats().registeredTrees > 0, 'Trees stored before attachTreeSystem must register when attached');
  assert.equal(ts.root.visible, false, 'attachTreeSystem must preserve prior setTreesVisible(false)');
  world.setTreesVisible(true);
  assert.equal(ts.root.visible, true, 'setTreesVisible(true) must restore TreeSystem visibility');

  // Mount another tile with TreeSystem already attached -> still zero legacy meshes
  assert.equal(world.mountTile(tileKeys[0], 'mid'), true);
  scene.traverse((obj) => {
    assert.notEqual(obj.name, 'trees-trunks');
    assert.notEqual(obj.name, 'trees-crowns');
  });

  world.dispose();
  streamer.dispose();
});

test('whenReady resolves only after TreeSystem is attached, spawn trees are registered, and compileAsync + 2 renders run', async () => {
  const { streamer, tileKeys } = createFakeStreamer(2);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.5, 22000);
  const sim = createSimulatedRenderer(2048);
  const progressEvents: Array<{ p: number; label: string }> = [];

  let releaseTreeBuild!: () => void;
  const treeGate = new Promise<void>((resolve) => {
    releaseTreeBuild = resolve;
  });

  let readyResolved = false;
  const adapter = createValleWorldProps3D(
    scene,
    1,
    { s3tc: false, s3tcSrgb: false },
    'medium',
    (p, label) => progressEvents.push({ p, label }),
    sim.renderer,
    camera,
    {
      streamer,
      materials: makeHeadlessMaterials(),
      cacheStore: null,
      useWorker: false,
      createTreeSystem: async (opts) => {
        opts.onStep?.(0.2, 'Generando árboles…');
        await treeGate;
        opts.onStep?.(0.7, 'Horneando vegetación lejana…');
        return new TreeSystem({ renderer: null, maxAnisotropy: 1 });
      },
    }
  );

  void adapter.whenReady().then(() => {
    readyResolved = true;
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(readyResolved, false, 'whenReady must NOT resolve before TreeSystem finishes');

  releaseTreeBuild();
  await adapter.whenReady();
  assert.equal(readyResolved, true);
  assert.ok(adapter.world.getTreeSystem() !== null, 'TreeSystem must be attached');
  assert.equal(
    adapter.world.getTreeSystem()!.getStats().registeredTiles,
    tileKeys.length,
    'All spawn tiles must be registered in TreeSystem'
  );
  assert.ok(adapter.world.getTreeSystem()!.getStats().registeredTrees > 0);
  assert.ok(sim.getCompileAsyncCalls() >= 1, 'compileAsync must run before whenReady resolves');
  assert.equal(sim.getRenderCalls(), 2, 'Exactly 2 warmup frames must render before whenReady resolves');
  assert.equal(sim.getShadowNeedsUpdateAtFirstRender(), true, 'First warmup render must set shadowMap.needsUpdate = true');

  const labels = progressEvents.map((e) => e.label);
  assert.ok(labels.some((l) => l.includes('Generando árboles')), 'Progress must report Generando árboles…');
  assert.ok(labels.some((l) => l.includes('Horneando vegetación lejana')), 'Progress must report Horneando vegetación lejana…');
  assert.ok(labels.some((l) => l.includes('Compilando sombreadores')), 'Progress must report Compilando sombreadores…');

  // Verify zero legacy meshes anywhere in the Valle scene
  scene.traverse((obj) => {
    assert.notEqual(obj.name, 'trees-trunks');
    assert.notEqual(obj.name, 'trees-crowns');
  });

  adapter.dispose();
  streamer.dispose();
});

test('whenReady falls back and resolves cleanly after timeout when bootstrap hangs', async () => {
  const { streamer } = createFakeStreamer(1);
  const scene = new THREE.Scene();
  const warnings: unknown[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.join(' '));
  };
  try {
    const adapter = createValleWorldProps3D(
      scene,
      1,
      { s3tc: false, s3tcSrgb: false },
      'medium',
      undefined,
      undefined,
      undefined,
      {
        streamer,
        materials: makeHeadlessMaterials(),
        cacheStore: null,
        useWorker: false,
        timeoutMs: 60,
        createTreeSystem: () => new Promise<TreeSystem>(() => {}),
      }
    );

    await adapter.whenReady();
    assert.ok(adapter.world.getTreeSystem() !== null, 'Fallback TreeSystem must be attached on timeout');
    assert.ok(warnings.some((w) => String(w).includes('Tiempo de espera agotado')));
    adapter.dispose();
    streamer.dispose();
  } finally {
    console.warn = origWarn;
  }
});

test('createTreeSystemAsync yields between chunks so no synchronous slice exceeds 50 ms', async () => {
  const sim = createSimulatedRenderer(2048);
  let sliceStart = performance.now();
  let maxSliceMs = 0;
  let yields = 0;

  const yieldFn = async () => {
    const dt = performance.now() - sliceStart;
    if (dt > maxSliceMs) maxSliceMs = dt;
    yields++;
    await new Promise<void>((r) => setTimeout(r, 0));
    sliceStart = performance.now();
  };

  sliceStart = performance.now();
  const ts = await createTreeSystemAsync({
    renderer: sim.renderer,
    maxAnisotropy: 1,
    cacheStore: null,
    useWorker: false,
    yieldFn,
  });
  const lastSlice = performance.now() - sliceStart;
  if (lastSlice > maxSliceMs) maxSliceMs = lastSlice;

  console.log(`[ASYNC INIT] yields=${yields} maxSliceMs=${maxSliceMs.toFixed(1)}ms readPixels=${sim.getReadPixelsCalls()}`);
  assert.ok(yields >= 15, `Expected chunked yields across species/buffers/bake/dilation/mips, got ${yields}`);
  assert.ok(
    maxSliceMs <= 50,
    `Expected every synchronous slice <= 50 ms, got ${maxSliceMs.toFixed(1)} ms`
  );
  ts.dispose();
});

test('treeCache restores byte-for-byte identical geometry & mipmaps on hit, invalidates on key change, and recovers from errors', async () => {
  const sim1 = createSimulatedRenderer(2048);
  const mem = createMemoryCacheStore();
  let genCount = 0;

  const ts1 = await createTreeSystemAsync({
    renderer: sim1.renderer,
    maxAnisotropy: 1,
    cacheStore: mem.store,
    useWorker: false,
    yieldFn: async () => {},
    onModelsGenerated: () => {
      genCount++;
    },
  });
  // Allow fire-and-forget cache save to finish
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(genCount, 1);
  assert.equal(mem.stats.sets, 1);

  // Second run with same key -> cache hit: zero generator, zero bake readPixels, byte-for-byte parity
  const sim2 = createSimulatedRenderer(2048);
  const ts2 = await createTreeSystemAsync({
    renderer: sim2.renderer,
    maxAnisotropy: 1,
    cacheStore: mem.store,
    useWorker: false,
    yieldFn: async () => {},
    onModelsGenerated: () => {
      genCount++;
    },
  });
  assert.equal(genCount, 1, 'Cache hit must skip model generation');
  assert.equal(sim2.getReadPixelsCalls(), 0, 'Cache hit must skip impostor bake');

  const a1 = ts1.getDebugAssets();
  const a2 = ts2.getDebugAssets();
  assert.equal(a1.models.length, a2.models.length);
  for (let m = 0; m < a1.models.length; m++) {
    assert.deepEqual(a1.models[m].lod0.positions, a2.models[m].lod0.positions);
    assert.deepEqual(a1.models[m].lod0.indices, a2.models[m].lod0.indices);
    assert.deepEqual(a1.models[m].lod1.positions, a2.models[m].lod1.positions);
    assert.deepEqual(a1.models[m].lod1.indices, a2.models[m].lod1.indices);
  }
  assert.equal(a1.impostorMipmaps.length, a2.impostorMipmaps.length);
  for (let lvl = 0; lvl < a1.impostorMipmaps.length; lvl++) {
    assert.deepEqual(a1.impostorMipmaps[lvl].data, a2.impostorMipmaps[lvl].data);
  }
  assert.equal(a1.foliageMipmaps.length, a2.foliageMipmaps.length);
  for (let lvl = 0; lvl < a1.foliageMipmaps.length; lvl++) {
    assert.deepEqual(a1.foliageMipmaps[lvl].data, a2.foliageMipmaps[lvl].data);
  }

  // Changed cache key (e.g. different tileSizePx) -> must miss and regenerate
  assert.notEqual(computeTreeCacheKey(128), computeTreeCacheKey(192));
  const stored = mem.data.get('current')!;
  stored.key = 'cat0-gen0-stale-key';
  const sim3 = createSimulatedRenderer(2048);
  const ts3 = await createTreeSystemAsync({
    renderer: sim3.renderer,
    maxAnisotropy: 1,
    cacheStore: mem.store,
    useWorker: false,
    yieldFn: async () => {},
    onModelsGenerated: () => {
      genCount++;
    },
  });
  assert.equal(genCount, 2, 'Mismatched cache key must trigger regeneration');
  assert.ok(sim3.getReadPixelsCalls() > 0, 'Mismatched cache key must re-bake impostors');

  // Failing cache store -> must recover cleanly and regenerate
  const brokenStore: TreeCacheStore = {
    get: async () => {
      throw new Error('IDB blocked');
    },
    set: async () => {
      throw new Error('QuotaExceeded');
    },
    clear: async () => false,
  };
  const ts4 = await createTreeSystemAsync({
    renderer: null,
    maxAnisotropy: 1,
    cacheStore: brokenStore,
    useWorker: false,
    yieldFn: async () => {},
  });
  assert.ok(ts4.models.length === TREE_MODEL_COUNT);

  ts1.dispose();
  ts2.dispose();
  ts3.dispose();
  ts4.dispose();
});
