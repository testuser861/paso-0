import * as THREE from 'three';
import type { LatLng } from '../game/types';
import { setActiveMap } from '../game/activeMap';
import { CALDAS_MAP } from '../game/geo';
import type { EffectiveRenderBudgets, GraphicsPreset } from '../game/graphicsSettings';
import { ABURRA_CALDAS_SPAWN, ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from '../world/aburraConfig';
import { createValleMapDefinition } from '../world/valleMap';
import { snapToNearestGraphRoad } from '../world/streaming/aburraGraph';
import { TileStreamer } from '../world/streaming/TileStreamer';
import { clearGeometryCache, type GeometryCacheStore } from '../world/streaming/geometryCache';
import { TileEditStore, discoverAndLoadServerEdits } from '../world/streaming/roadEdits';
import type { GeometryWorkerPool } from '../world/streaming/geometryWorkerPool';
import type { TileData } from '../world/streaming/types';
import {
  clampToMountainCordillera,
  getMountainCordilleraBoundsXZ,
  type PlayableAreaEvaluation,
} from '../world/streaming/playableBoundary';
import {
  MAX_FLIGHT_ALTITUDE_MASL,
  MOUNTAIN_PLAYABLE_EXTEND_TILES,
} from '../world/streaming/proceduralTileGenerator';
import type { InvariantId } from '../world/streaming/redVialAudit';
import { createAburraWorldMaterials, type AburraMaterialBundle } from './aburraWorldMaterials';
import {
  AburraStreamingWorld,
  DEFAULT_MAX_TILES_PER_FRAME,
  DEFAULT_UPLOAD_BUDGET_MS,
  type AburraStreamingWorldStats,
  type RoadInspectorHit,
  type StuckTileEvent,
  type ZoneBuildTimingSummary,
} from './AburraStreamingWorld';
import { GrassSystem, type GrassEntityInteractor } from './grass/GrassSystem';
import {
  clampStreamingDt,
  createStreamingSyncGateState,
  resolveBuildingDetailCullDistM,
  resolveLampConeFadeRange,
  resolveLampPoolFadeRange,
  resolveMicroDetailCullDistM,
  resolveTreeLodScale,
  shouldRunStreamingSync,
} from './aburraPerf';
import {
  resolveZoomAwareDistance,
  resolveZoomAwareLodScale,
  ZOOM_LOD_LIMITS,
  type ZoomAwareLodContext,
} from './zoomAwareLod';
import { StartupProgressAggregator } from './startupProgress';
import type { TextureCompressionCaps } from './textureCompression';
import type { BuildingShadowContext } from '../game/buildingShadowCull';
import type { BuildingGlobalLightingInput, WorldProps3D } from './worldProps3d';
import {
  TreeSystem,
  createTreeSystemAsync,
  type CreateTreeSystemAsyncOptions,
  type TreeNurseryModelInfo,
  type TreeSystemStats,
} from './trees/TreeSystem';
import { clearTreeAssetCache, type TreeCacheStore } from './trees/treeCache';
import { yieldTreeTaskFrame } from './trees/treeTextures';

export const DEFAULT_STALL_TIMEOUT_MS = 15_000;
export const SPAWN_MID_WAIT_RADIUS_M = 1500;

export interface ValleStartupMetrics {
  manifestMs: number;
  graphMs: number;
  downloadsMs: number;
  treesMs: number;
  geometryWorkerMs: number;
  meshUploadMs: number;
  shadersMs: number;
  totalMs: number;
  treeCacheHit: boolean;
  geometryCacheHits: number;
  geometryCacheMisses: number;
  usedFallbackTrees: boolean;
  replacedFallbackTrees: boolean;
  workerCount: number;
  usingWorkers: boolean;
  maxZoneEntryFrameMs: number;
  avgCachedBundleMb: number;
  cachedBundleCount: number;
  stuckTileEvents: StuckTileEvent[];
  zoneTimings: ZoneBuildTimingSummary;
  workerRelaunchCount: number;
  workerSlowWarningCount: number;
}

export interface ValleStreamingTelemetrySnapshot {
  nearTiles: number;
  midTiles: number;
  farSupertiles: number;
  cachedTiles: number;
  cacheBytes: number;
  maxCacheBytes: number;
  activeGeometries: number;
  activeColliders: number;
  streamingMsPerFrame: number;
  queuedBuilds: number;
  inFlightRequests: number;
  jsHeapMb: number | null;
  treeStats: TreeSystemStats | null;
  startupMetrics: ValleStartupMetrics;
}

export interface ValleTeleportResult {
  ok: boolean;
  hasFloor: boolean;
  groundY: number | null;
  x: number;
  z: number;
  lat: number;
  lng: number;
  roadName?: string;
  reason?: 'not_playable' | 'no_floor';
}

export interface ValleWorldProps3D extends WorldProps3D {
  readonly streamer: TileStreamer;
  readonly world: AburraStreamingWorld;
  evaluatePlayerZone: (x: number, z: number) => PlayableAreaEvaluation;
  clampPlayerPosition: (
    prevX: number,
    prevZ: number,
    nextX: number,
    nextZ: number
  ) => { x: number; z: number; blocked: boolean };
  clampCordillera: (
    x: number,
    z: number,
    gameY: number
  ) => { x: number; z: number; gameY: number; blocked: boolean };
  getStreamingTelemetry: () => ValleStreamingTelemetrySnapshot;
  getLoadedNearAndMidTiles: () => ReadonlyArray<TileData>;
  teleportFocus: (lat: number, lng: number) => Promise<ValleTeleportResult>;
  setShowJunctions: (show: boolean) => void;
  getShowJunctions: () => boolean;
  setShowInvariantColors: (show: boolean) => void;
  getShowInvariantColors: () => boolean;
  setUseDtm: (enabled: boolean) => void;
  getUseDtm: () => boolean;
  setRoadMode: (mode: 'clasico') => void;
  getRoadMode: () => 'clasico';
  hasDtmAvailable: () => boolean;
  getInvariantOverlaySummary: () => { tileKey: string | null; counts: Partial<Record<InvariantId, number>> };
  inspectAtNdc: (ndcX: number, ndcY: number) => RoadInspectorHit | null;
  setShowNursery: (show: boolean) => void;
  getShowNursery: () => boolean;
  setDebugTreeLodColors: (enabled: boolean) => void;
  getDebugTreeLodColors: () => boolean;
  consumeShadowRefreshNeeded: () => boolean;
  getTreeNurseryInfo: () => TreeNurseryModelInfo[];
  whenReady: () => Promise<void>;
  clearTreeCache: () => Promise<boolean>;
  clearGeometryCache: () => Promise<boolean>;
  notifyPausedState: (paused: boolean) => void;
  recordZoneEntryFrameMs: (frameMs: number) => void;
  getStartupMetrics: () => ValleStartupMetrics;
  setBuildingsVisible: (visible: boolean) => void;
  setTreesVisible: (visible: boolean) => void;
  rebuildAffectedTiles: (
    tileKeys: ReadonlyArray<string>,
    options?: { syncKeys?: ReadonlyArray<string>; priorityKey?: string }
  ) => void;
  onTileMounted: (listener: (tileKey: string) => void) => () => void;
  auditTileForLab: (tileKey: string) => { tileKey: string; counts: Partial<Record<InvariantId, number>>; total: number };
  focusAndLoadTileWithNeighbors: (tileKey: string) => Promise<{ centerX: number; centerY: number; centerZ: number } | null>;
  getActiveCamera: () => THREE.Camera | null;
}

export interface ValleAdapterOptions {
  /** Override stall watchdog timeout (ms) with zero stage progress (default 15 000). */
  timeoutMs?: number;
  /** Override TreeSystem factory (used by deterministic tests). */
  createTreeSystem?: (opts: CreateTreeSystemAsyncOptions) => Promise<TreeSystem>;
  /** Override TileStreamer instance (used by deterministic tests). */
  streamer?: TileStreamer;
  /** Override tree cache store (defaults to IndexedDB). */
  cacheStore?: TreeCacheStore | null;
  /** Override geometry cache store (defaults to IndexedDB when workers are enabled). */
  geometryCacheStore?: GeometryCacheStore | null;
  /** Override geometry worker pool (used by deterministic tests). */
  geometryPool?: GeometryWorkerPool;
  /** Enable Web Worker pool for tile geometry builds (default true). */
  useGeometryWorkers?: boolean;
  /** Allow Worker offloading for tree assets (default true). */
  useWorker?: boolean;
  /** Skip render-to-texture impostor bake (default false). */
  skipImpostorBake?: boolean;
  /** Optional prebuilt materials bundle (used by headless Node tests without DOM canvas). */
  materials?: AburraMaterialBundle;
  /** Override frame yield helper (used by deterministic Node tests). */
  yieldFrame?: () => Promise<void>;
  /** Override mid-ring wait radius at startup (default 1500 m). */
  spawnMidWaitRadiusM?: number;
  /** Override stall watchdog check timer (ms). */
  stallCheckIntervalMs?: number;
}

const METERS_PER_DEG_LAT = 110574;
const STILL_POS_EPS = 0.08;
const STILL_QUAT_EPS = 0.002;

function createDummyPrecompileGroup(materials: AburraMaterialBundle): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.name = 'aburra-shader-precompile-dummy';

  const geo = new THREE.PlaneGeometry(1, 1);
  const vCount = geo.attributes.position.count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vCount * 3).fill(1), 3));
  geo.setAttribute('aMatParams', new THREE.BufferAttribute(new Float32Array(vCount * 2).fill(1), 2));
  geo.setAttribute('aLodWin', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
  geo.setAttribute('aPoolOn', new THREE.BufferAttribute(new Float32Array(vCount).fill(1), 1));
  geo.setAttribute('aPoolLit', new THREE.BufferAttribute(new Float32Array(vCount).fill(1), 1));

  const matList: Array<THREE.Material | undefined> = [
    materials.terrain,
    materials.baseTerrain,
    materials.roads,
    materials.intersections,
    materials.roadMarkings,
    materials.sidewalks,
    materials.bridges,
    materials.tunnelPortals,
    materials.green,
    materials.plazas,
    materials.water,
    materials.rail,
    materials.walls,
    materials.trim,
    materials.roofs,
    materials.windows,
    materials.buildingsSimple,
    materials.midTerrain,
    materials.midGreen,
    materials.midPlazas,
    materials.midSidewalks,
    materials.midRoads,
    materials.midIntersections,
    materials.midRoadMarkings,
    materials.midBridges,
    materials.midRetainingWalls,
    materials.midWater,
    materials.midRail,
    materials.midBuildingsSimple,
    materials.midOpaque,
    materials.lampCone,
    materials.lampPool,
  ];
  const seen = new Set<THREE.Material>();
  for (let i = 0; i < matList.length; i++) {
    const mat = matList[i];
    if (!mat || seen.has(mat)) continue;
    seen.add(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.position.set(0, -10000, 0);
    group.add(mesh);
  }
  return {
    group,
    dispose: () => {
      geo.dispose();
    },
  };
}

/**
 * Bootstraps the Valle de Aburrá streaming world (`TileStreamer` + `AburraStreamingWorld`
 * + shared `aburraWorldMaterials`) and exposes it via the exact `WorldProps3D` interface
 * consumed by `GameEngine`.
 */
export function createValleWorldProps3D(
  scene: THREE.Scene,
  maxAnisotropy: number,
  compressionCaps: TextureCompressionCaps = { s3tc: false, s3tcSrgb: false },
  preset: GraphicsPreset = 'medium',
  onProgress?: (progress: number, label: string) => void,
  renderer?: THREE.WebGLRenderer,
  camera?: THREE.Camera,
  options: ValleAdapterOptions = {}
): ValleWorldProps3D {
  const tBootStart = performance.now();
  const yieldFrame = options.yieldFrame ?? yieldTreeTaskFrame;
  const spawnMidWaitRadiusM = options.spawnMidWaitRadiusM ?? SPAWN_MID_WAIT_RADIUS_M;
  const useGeometryWorkers = options.useGeometryWorkers ?? true;

  const materials: AburraMaterialBundle =
    options.materials ?? createAburraWorldMaterials(maxAnisotropy, compressionCaps);
  const streamer =
    options.streamer ??
    new TileStreamer({
      baseUrl: '/maps/aburra',
      preset,
      fillEmptyTiles: true,
    });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: true,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
    useGeometryWorkers,
    geometryPool: options.geometryPool,
    geometryCache: options.geometryCacheStore,
  });

  const startupMetrics: ValleStartupMetrics = {
    manifestMs: 0,
    graphMs: 0,
    downloadsMs: 0,
    treesMs: 0,
    geometryWorkerMs: 0,
    meshUploadMs: 0,
    shadersMs: 0,
    totalMs: 0,
    treeCacheHit: false,
    geometryCacheHits: 0,
    geometryCacheMisses: 0,
    usedFallbackTrees: false,
    replacedFallbackTrees: false,
    workerCount: 0,
    usingWorkers: false,
    maxZoneEntryFrameMs: 0,
    avgCachedBundleMb: 0,
    cachedBundleCount: 0,
    stuckTileEvents: [],
    zoneTimings: {
      sampleCount: 0,
      medianQueueWaitMs: 0,
      p95QueueWaitMs: 0,
      medianWorkerBuildMs: 0,
      p95WorkerBuildMs: 0,
      medianBridgeExtraLoadMs: 0,
      p95BridgeExtraLoadMs: 0,
      recent: [],
    },
    workerRelaunchCount: 0,
    workerSlowWarningCount: 0,
  };

  // Pre-allocated scratch vectors for zero-GC lighting & camera-stillness updates
  const _sunDir = new THREE.Vector3(0.54, 0.68, 0.49);
  const _sunCol = new THREE.Color(1, 0.94, 0.82);
  const _skyTop = new THREE.Color(0.22, 0.47, 0.84);
  const _horizon = new THREE.Color(0.76, 0.85, 0.92);
  const _bounce = new THREE.Color(0.32, 0.27, 0.21);
  const _camWorldPos = new THREE.Vector3();
  const _prevCamPos = new THREE.Vector3();
  const _curCamQuat = new THREE.Quaternion();
  const _prevCamQuat = new THREE.Quaternion();
  let hasPrevCamPose = false;

  // Simple GPS beacon marker for destination visibility in the Valley
  const beaconGeom = new THREE.CylinderGeometry(1.1, 1.1, 28, 10, 1, true);
  const beaconMat = new THREE.MeshBasicMaterial({
    color: 0xa855f7,
    transparent: true,
    opacity: 0.38,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const beaconMesh = new THREE.Mesh(beaconGeom, beaconMat);
  beaconMesh.visible = false;
  beaconMesh.name = 'aburra-gps-beacon';
  scene.add(beaconMesh);

  let lastStreamingMs = 0;
  let lastWorldStats: AburraStreamingWorldStats = world.getStats();
  let prevTotalMountedTiles = 0;
  let lastFocusX = 0;
  let lastFocusZ = 0;
  let hasLastFocus = false;
  let lastFocusNowMs = 0;
  const syncGate = createStreamingSyncGateState();
  let teleportFocusLock: { x: number; z: number; untilMs: number } | null = null;
  const loadedTilesScratch: TileData[] = [];

  const updateSpawnAndActivate = () => {
    const manifest = streamer.getManifest();
    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);
  };

  let lastTimeSec = 0;
  let lastNightAmount = 0;
  let lastRainAmount = 0;
  let pendingNurseryShow = false;
  let pendingDebugLodColors = false;
  let cachedSunLight: THREE.DirectionalLight | null = null;
  let cachedHemiLight: THREE.HemisphereLight | null = null;
  let cachedAmbientLight: THREE.AmbientLight | null = null;
  let lightsScanned = false;
  const _treeSunColor = new THREE.Color(0xfff1d6);
  const _treeHemiSky = new THREE.Color(0x9bc7f0);
  const _treeHemiGround = new THREE.Color(0x4a5038);
  const _treeAmbientColor = new THREE.Color(0x000000);
  const _treeFogColor = new THREE.Color(0xbfd4e8);
  let mainCamera: THREE.Camera | null = camera ?? null;
  let lastPlayerInteractorX = 0;
  let lastPlayerInteractorZ = 0;
  let hasPlayerInteractor = false;
  const grassSystem = new GrassSystem({
    cellSizeM: 1.45,
    radiusM: 62,
    fadeStartM: 38,
    fadeEndM: 62,
    heightBase: streamer.getManifest()?.heightBase ?? 1300,
  });
  world.attachGrassSystem(grassSystem, true);
  let disposed = false;
  let readySettled = false;
  let isPaused = false;
  let pendingRealTreeSystem: TreeSystem | null = null;

  // Stall watchdog: reset whenever ANY startup stage advances
  const stallTimeoutMs = options.timeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  let lastStageAdvanceMs = performance.now();
  let stallWatchTimer: ReturnType<typeof setInterval> | null = null;

  const progress = new StartupProgressAggregator({
    onProgress: (p, label) => {
      if (!disposed) onProgress?.(p, label);
    },
    onAdvance: () => {
      lastStageAdvanceMs = performance.now();
    },
  });

  const prevSceneOnBeforeRender = scene.onBeforeRender;
  scene.onBeforeRender = (r, s, cam, geometry, material, group) => {
    if (!disposed && mainCamera && cam === mainCamera) {
      cam.getWorldPosition(_camWorldPos);
      world.setTreeCameraPos(_camWorldPos);
    }
    if (typeof prevSceneOnBeforeRender === 'function') {
      prevSceneOnBeforeRender.call(scene, r, s, cam, geometry, material, group);
    }
  };

  const ensureSceneLights = () => {
    if (lightsScanned && cachedSunLight && cachedHemiLight) return;
    lightsScanned = true;
    for (let i = 0; i < scene.children.length; i++) {
      const child = scene.children[i];
      if (!cachedSunLight && child instanceof THREE.DirectionalLight) {
        cachedSunLight = child;
      } else if (!cachedHemiLight && child instanceof THREE.HemisphereLight) {
        cachedHemiLight = child;
      } else if (!cachedAmbientLight && child instanceof THREE.AmbientLight) {
        cachedAmbientLight = child;
      }
    }
  };

  const syncTreeEnv = () => {
    const ts = world.getTreeSystem();
    if (!ts) return;
    ensureSceneLights();
    const windStrength = 0.42 + lastRainAmount * 0.55;
    let fogMode: 0 | 1 | 2 = 0;
    let fogNear = 520;
    let fogFar = 2450;
    let fogDensity = 0;
    if (scene.fog instanceof THREE.Fog) {
      fogMode = 1;
      _treeFogColor.copy(scene.fog.color);
      fogNear = scene.fog.near;
      fogFar = scene.fog.far;
    } else if (scene.fog instanceof THREE.FogExp2) {
      fogMode = 2;
      _treeFogColor.copy(scene.fog.color);
      fogDensity = scene.fog.density;
      fogNear = 0;
      fogFar = Math.max(400, 1.8 / Math.max(0.0001, scene.fog.density));
    } else {
      fogMode = 0;
      _treeFogColor.copy(_horizon);
    }
    if (cachedSunLight) {
      _treeSunColor.copy(cachedSunLight.color);
    } else {
      _treeSunColor.copy(_sunCol);
    }
    if (cachedHemiLight) {
      _treeHemiSky.copy(cachedHemiLight.color);
      _treeHemiGround.copy(cachedHemiLight.groundColor);
    } else {
      _treeHemiSky.copy(_skyTop).lerp(_horizon, 0.45);
      _treeHemiGround.copy(_bounce);
    }
    if (cachedAmbientLight) {
      _treeAmbientColor.copy(cachedAmbientLight.color);
    } else {
      _treeAmbientColor.setRGB(0, 0, 0);
    }
    ts.updateEnvironment({
      timeSec: lastTimeSec,
      windStrength,
      sunDir: _sunDir,
      sunColor: _treeSunColor,
      sunIntensity: cachedSunLight ? cachedSunLight.intensity : 1,
      hemiSkyColor: _treeHemiSky,
      hemiGroundColor: _treeHemiGround,
      hemiIntensity: cachedHemiLight ? cachedHemiLight.intensity : 1,
      ambientColor: _treeAmbientColor,
      ambientIntensity: cachedAmbientLight ? cachedAmbientLight.intensity : 0,
      fogColor: _treeFogColor,
      fogNear,
      fogFar,
      fogDensity,
      fogMode,
      nightBlend: lastNightAmount,
      cameraPos: _camWorldPos,
    });
  };

  const applyAttachedTreeSystem = (ts: TreeSystem, isReplacement: boolean) => {
    world.attachTreeSystem(ts, true);
    startupMetrics.treeCacheHit = ts.usedCache;
    if (ts.isFallback) {
      startupMetrics.usedFallbackTrees = true;
    } else if (isReplacement) {
      startupMetrics.replacedFallbackTrees = true;
    }
    if (pendingDebugLodColors) {
      ts.setDebugLodColors(true);
    }
    syncTreeEnv();
    if (pendingNurseryShow) {
      const ny = world.heightAt(lastFocusX, lastFocusZ) ?? 0;
      world.setShowNursery(true, { x: lastFocusX, y: ny, z: lastFocusZ });
    }
    if (isReplacement) {
      const camPos = hasPrevCamPose ? _prevCamPos : _camWorldPos;
      ts.update(camPos, performance.now(), true);
    }
  };

  const trySwapPendingRealTreeSystem = (forceNow: boolean) => {
    if (disposed || !pendingRealTreeSystem) return;
    if (!forceNow && !isPaused) return;
    const realTs = pendingRealTreeSystem;
    pendingRealTreeSystem = null;
    applyAttachedTreeSystem(realTs, true);
  };

  const attachBuiltTreeSystem = (ts: TreeSystem) => {
    if (disposed) {
      ts.dispose();
      return;
    }
    const existing = world.getTreeSystem();
    if (!existing) {
      applyAttachedTreeSystem(ts, false);
      return;
    }
    // If existing is a fallback and the real TreeSystem just finished:
    // queue it for seamless replacement (immediate if paused or during startup, else on next still-camera frame).
    if (existing.isFallback && !ts.isFallback) {
      if (pendingRealTreeSystem) pendingRealTreeSystem.dispose();
      pendingRealTreeSystem = ts;
      if (isPaused || !readySettled) {
        trySwapPendingRealTreeSystem(true);
      }
      return;
    }
    // Never downgrade a real TreeSystem back to a fallback or duplicate one.
    ts.dispose();
  };

  const ensureFallbackTreeSystem = () => {
    if (disposed || world.getTreeSystem()) return;
    try {
      const fallbackTs = new TreeSystem({
        renderer: null,
        maxAnisotropy,
        isFallback: true,
      });
      attachBuiltTreeSystem(fallbackTs);
    } catch (err) {
      console.warn('[Valle] Error creando TreeSystem de respaldo:', err);
    }
  };

  // Start TreeSystem build immediately in parallel with streamer startup
  updateSpawnAndActivate();
  const tTrees0 = performance.now();
  const buildTreeFactory = options.createTreeSystem ?? createTreeSystemAsync;
  const treeSystemPromise: Promise<TreeSystem | null> = (async () => {
    try {
      const ts = await buildTreeFactory({
        renderer: renderer ?? null,
        maxAnisotropy,
        cacheStore: options.cacheStore,
        useWorker: options.useWorker,
        skipImpostorBake: options.skipImpostorBake,
        onStep: (frac, label) => {
          if (disposed) return;
          progress.setStage('trees', frac, label);
        },
      });
      startupMetrics.treesMs = performance.now() - tTrees0;
      if (disposed) {
        ts.dispose();
        return null;
      }
      progress.setStage('trees', 1);
      attachBuiltTreeSystem(ts);
      return ts;
    } catch (err) {
      startupMetrics.treesMs = performance.now() - tTrees0;
      if (!disposed) {
        console.warn('[Valle] Error inicializando árboles procedurales; usando respaldo:', err);
        ensureFallbackTreeSystem();
        progress.setStage('trees', 1);
      }
      return world.getTreeSystem();
    }
  })();

  // Parallel minimal-mesh shader precompilation (does not wait for any tile to download)
  const startMaterialPrecompile = async (activeCam: THREE.Camera | null) => {
    if (!renderer || !activeCam || typeof renderer.compileAsync !== 'function' || disposed) {
      return;
    }
    const dummy = createDummyPrecompileGroup(materials);
    try {
      scene.add(dummy.group);
      await renderer.compileAsync(dummy.group, activeCam);
    } catch {
      // Non-fatal; final warmup compileAsync handles anything missed
    } finally {
      scene.remove(dummy.group);
      dummy.dispose();
    }
  };

  const readyWorkPromise = (async (): Promise<void> => {
    try {
      const tMan0 = performance.now();
      progress.setStage('manifest', 0.1, 'Cargando manifiesto del Valle…');

      // Load manifest first (if custom fake streamer provides init() instead of loadManifest(), use init())
      const hasGranularLoaders =
        typeof (streamer as { loadManifest?: unknown }).loadManifest === 'function' &&
        typeof (streamer as { loadGraph?: unknown }).loadGraph === 'function';

      let graphPromise: Promise<unknown> = Promise.resolve();
      if (hasGranularLoaders) {
        await streamer.loadManifest();
        startupMetrics.manifestMs = performance.now() - tMan0;
        if (disposed) return;
        progress.setStage('manifest', 1);

        // Immediately kick off graph.bin, base/index.json (background), and material precompilation in parallel!
        const tGraph0 = performance.now();
        graphPromise = streamer
          .loadGraph()
          .then((g) => {
            startupMetrics.graphMs = performance.now() - tGraph0;
            if (!disposed) {
              world.setGeometryGraph(g);
            }
          })
          .catch((err) => {
            startupMetrics.graphMs = performance.now() - tGraph0;
            console.warn('[Valle] Error cargando graph.bin.gz:', err);
          });

        if (typeof (streamer as { loadBaseIndex?: unknown }).loadBaseIndex === 'function') {
          void streamer.loadBaseIndex().catch(() => {
            // Non-blocking background base terrain index
          });
        }
      } else {
        await streamer.init();
        startupMetrics.manifestMs = performance.now() - tMan0;
        if (disposed) return;
        progress.setStage('manifest', 1);
      }

      const editsPromise: Promise<unknown> =
        typeof window !== 'undefined' && typeof fetch === 'function'
          ? discoverAndLoadServerEdits('/maps/aburra')
              .then((server) => {
                if (disposed || server.files.length === 0 || world.getEditStore()) return;
                const store = new TileEditStore({ persistDrafts: false });
                for (const f of server.files) {
                  store.loadInitialFile(f, false);
                }
                world.setEditStore(store);
              })
              .catch(() => {
                // Optional server edits directory
              })
          : Promise.resolve();

      const activeCam = mainCamera ?? camera ?? null;
      const precompilePromise = startMaterialPrecompile(activeCam);

      const manifest = streamer.getManifest();
      const origin = manifest?.origin ?? ABURRA_VALLEY_ORIGIN;
      const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
      const spawnX = (ABURRA_CALDAS_SPAWN.lng - origin.lng) * mPerDegLng;
      const spawnZ = -(ABURRA_CALDAS_SPAWN.lat - origin.lat) * METERS_PER_DEG_LAT;
      lastFocusX = spawnX;
      lastFocusZ = spawnZ;
      hasLastFocus = true;

      // Kick off prioritized tile downloads right away (near -> mid -> far)
      const tDl0 = performance.now();
      progress.setStage('downloads', 0.05, 'Descargando zonas cercanas…');
      streamer.update(spawnX, spawnZ, 0, 0, false);

      const required =
        typeof (streamer as { getSpawnRequiredKeys?: unknown }).getSpawnRequiredKeys === 'function'
          ? streamer.getSpawnRequiredKeys(spawnX, spawnZ, spawnMidWaitRadiusM)
          : { nearKeys: streamer.getActiveNearKeys().slice(), midKeys: [] };
      const requiredAllKeys = [...required.nearKeys, ...required.midKeys];
      // Restrict geometry cache strictly to zones within 1.5 km of spawn requested by whenReady
      world.setSpawnCacheKeys(requiredAllKeys);

      // Wait ONLY for near tiles + mid tiles within 1.5 km (NEVER far LOD/base or outer mid!)
      if (typeof (streamer as { waitForTiles?: unknown }).waitForTiles === 'function') {
        await streamer.waitForTiles(requiredAllKeys, (loaded, total) => {
          if (disposed || total <= 0) return;
          progress.setStage('downloads', loaded / total, 'Descargando zonas cercanas…');
        });
      } else {
        await streamer.waitForIdle();
      }
      await Promise.all([graphPromise, editsPromise]);
      startupMetrics.downloadsMs = performance.now() - tDl0;
      if (disposed) return;
      progress.setStage('downloads', 1);

      // Kick off geometry worker builds immediately as soon as downloads+graph are ready,
      // in parallel with waiting for TreeSystem to finish.
      world.syncFromStreamer();

      // Wait for TreeSystem (or fallback) before marking near tiles' trees registered
      await treeSystemPromise;
      if (disposed) return;
      if (!world.getTreeSystem()) {
        ensureFallbackTreeSystem();
      }
      // Ensure treeSystem has registered any tiles already built
      world.syncFromStreamer();

      // Flush spawn zones yielding a frame between zones so no startup step blocks > 50 ms
      const maxFlushIters = Math.max(24, requiredAllKeys.length * 4 + 12);
      for (let guard = 0; guard < maxFlushIters && !disposed; guard++) {
        world.syncFromStreamer();
        const readyCounts = world.countSpawnTilesReady(required.nearKeys, required.midKeys);
        if (readyCounts.total > 0) {
          progress.setStage(
            'geometry',
            readyCounts.ready / readyCounts.total,
            'Construyendo geometría…'
          );
        }
        const statsNow = world.getStats();
        const built = world.flushBuildQueue(1, 12);
        if (readyCounts.total > 0 && readyCounts.ready >= readyCounts.total) {
          break;
        }
        if (statsNow.queuedBuilds === 0 && built === 0) {
          break;
        }
        await yieldFrame();
      }
      if (disposed) return;
      progress.setStage('geometry', 1);
      lastWorldStats = world.getStats();
      updateSpawnAndActivate();

      const ts = world.getTreeSystem();
      if (ts) {
        const spawnY = world.heightAt(spawnX, spawnZ) ?? 0;
        if (activeCam) {
          activeCam.getWorldPosition(_camWorldPos);
          if (Math.hypot(_camWorldPos.x - spawnX, _camWorldPos.z - spawnZ) > 2500) {
            _camWorldPos.set(spawnX, spawnY + 12, spawnZ + 24);
          }
          world.setTreeCameraPos(_camWorldPos);
          syncTreeEnv();
          ts.update(_camWorldPos, performance.now(), true);
        } else {
          _camWorldPos.set(spawnX, spawnY + 12, spawnZ + 24);
          world.setTreeCameraPos(_camWorldPos);
          syncTreeEnv();
          ts.update(_camWorldPos, performance.now(), true);
        }
      }

      // Finish shader warmup for scene including tree materials
      await precompilePromise;
      const tSh0 = performance.now();
      progress.setStage('shaders', 0.55, 'Compilando sombreadores…');
      if (renderer && activeCam) {
        try {
          if (typeof renderer.compileAsync === 'function') {
            await renderer.compileAsync(scene, activeCam);
          }
          if (!disposed) {
            renderer.shadowMap.needsUpdate = true;
            renderer.render(scene, activeCam);
            await yieldFrame();
            if (!disposed) {
              renderer.render(scene, activeCam);
            }
          }
        } catch (err) {
          console.warn('[Valle] Error compilando sombreadores:', err);
        }
      }
      startupMetrics.shadersMs = performance.now() - tSh0;
      progress.setStage('shaders', 1);
    } catch (err) {
      if (!disposed) {
        console.warn('[Valle] Error durante el arranque del Valle; continuando con respaldo:', err);
        ensureFallbackTreeSystem();
      }
    }
  })();

  const syncWorldCountersIntoStartupMetrics = () => {
    const perf = world.getPerfCounters();
    startupMetrics.geometryWorkerMs = perf.workerGeometryMsTotal;
    startupMetrics.meshUploadMs = perf.meshUploadMsTotal;
    startupMetrics.geometryCacheHits = perf.geometryCacheHits;
    startupMetrics.geometryCacheMisses = perf.geometryCacheMisses;
    startupMetrics.workerCount = perf.workerCount;
    startupMetrics.usingWorkers = perf.usingWorkers;
    startupMetrics.avgCachedBundleMb = perf.avgCachedBundleBytes / (1024 * 1024);
    startupMetrics.cachedBundleCount = perf.cachedBundleCount;
    startupMetrics.stuckTileEvents = perf.stuckTileEvents;
    startupMetrics.zoneTimings = perf.zoneTimings;
    startupMetrics.workerRelaunchCount = perf.workerRelaunchCount;
    startupMetrics.workerSlowWarningCount = perf.workerSlowWarningCount;
  };

  const whenReadyPromise = new Promise<void>((resolve) => {
    const finish = () => {
      if (readySettled) return;
      readySettled = true;
      world.markStartupComplete();
      if (stallWatchTimer !== null) {
        clearInterval(stallWatchTimer);
        stallWatchTimer = null;
      }
      syncWorldCountersIntoStartupMetrics();
      startupMetrics.totalMs = performance.now() - tBootStart;
      resolve();
    };

    const checkMs = options.stallCheckIntervalMs ?? Math.max(20, Math.min(250, stallTimeoutMs / 4));
    stallWatchTimer = setInterval(() => {
      if (readySettled || disposed) {
        finish();
        return;
      }
      const idleMs = performance.now() - lastStageAdvanceMs;
      if (idleMs >= stallTimeoutMs) {
        console.warn(
          `[Valle] Tiempo de espera agotado sin avance durante ${Math.round(idleMs)} ms (límite ${stallTimeoutMs} ms); usando respaldo.`
        );
        ensureFallbackTreeSystem();
        world.syncFromStreamer();
        for (let i = 0; i < 16; i++) {
          const built = world.flushBuildQueue(4, 16);
          if (world.getStats().queuedBuilds === 0 || built === 0) break;
        }
        finish();
      }
    }, checkMs);

    void readyWorkPromise.then(finish, finish);
  });

  const adapter: ValleWorldProps3D = {
    streamer,
    world,
    updateDynamicMarkers(
      timeSec: number,
      _activeRoute: LatLng[],
      beaconTarget: LatLng | null,
      beaconColor: string,
      _nearbyRingXZ: { x: number; z: number } | null,
      nightAmount: number,
      playerXZ?: { x: number; z: number },
      rainAmount = 0,
      maxStreetLights = 6
    ) {
      lastTimeSec = timeSec;
      lastNightAmount = nightAmount;
      lastRainAmount = rainAmount;
      materials.updateEnvironment?.(timeSec, nightAmount, rainAmount);
      syncTreeEnv();
      const refX = playerXZ?.x ?? lastFocusX;
      const refZ = playerXZ?.z ?? lastFocusZ;
      if (playerXZ) {
        lastPlayerInteractorX = playerXZ.x;
        lastPlayerInteractorZ = playerXZ.z;
        hasPlayerInteractor = true;
      }
      const gs = world.getGrassSystem();
      if (gs) {
        gs.setEnvironment({
          windStrength: 0.48 + rainAmount * 0.58,
          sunDir: _sunDir,
          nightAmount,
        });
      }
      world.updateStreetLampLighting(refX, refZ, nightAmount, rainAmount, maxStreetLights);
      if (beaconTarget) {
        const origin = streamer.getManifest()?.origin ?? ABURRA_VALLEY_ORIGIN;
        const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
        const bx = (beaconTarget.lng - origin.lng) * mPerDegLng;
        const bz = -(beaconTarget.lat - origin.lat) * METERS_PER_DEG_LAT;
        const by = world.heightAt(bx, bz) ?? 0;
        beaconMesh.position.set(bx, by + 14, bz);
        beaconMat.color.set(beaconColor || '#a855f7');
        beaconMesh.visible = true;
      } else {
        beaconMesh.visible = false;
      }
    },
    setGrassInteractors(
      interactors: ReadonlyArray<GrassEntityInteractor>,
      count: number,
      dtSec: number
    ) {
      const gs = world.getGrassSystem();
      if (!gs) return;
      gs.setEntities(interactors, count, dtSec, (x, z) => world.heightAt(x, z));
    },
    syncTrafficSignalPoles() {
      // Traffic signal poles are currently Caldas clásico-specific
    },
    stepKnockableStreetLamps(vehicles, player, dt, callbacks) {
      world.stepKnockableStreetLamps(vehicles, player, dt, callbacks);
    },
    updateWorldStreaming(
      cameraOrPos: THREE.Camera | THREE.Vector3,
      budgets?: EffectiveRenderBudgets,
      shadowsEnabled = true,
      dynamicLodScale = 1,
      shadowCtx?: BuildingShadowContext,
      zoomLod?: ZoomAwareLodContext
    ) {
      const t0 = performance.now();
      let camStill = false;
      if (cameraOrPos instanceof THREE.Vector3) {
        _camWorldPos.copy(cameraOrPos);
        if (hasPrevCamPose) {
          camStill = _camWorldPos.distanceToSquared(_prevCamPos) <= STILL_POS_EPS * STILL_POS_EPS;
        }
        _prevCamPos.copy(_camWorldPos);
        hasPrevCamPose = true;
      } else {
        mainCamera = cameraOrPos;
        cameraOrPos.getWorldPosition(_camWorldPos);
        cameraOrPos.getWorldQuaternion(_curCamQuat);
        if (hasPrevCamPose) {
          const posMoved =
            _camWorldPos.distanceToSquared(_prevCamPos) > STILL_POS_EPS * STILL_POS_EPS;
          const dot = Math.abs(_curCamQuat.dot(_prevCamQuat));
          const rotMoved = 1 - dot > STILL_QUAT_EPS;
          camStill = !posMoved && !rotMoved;
        }
        _prevCamPos.copy(_camWorldPos);
        _prevCamQuat.copy(_curCamQuat);
        hasPrevCamPose = true;
      }
      world.setTreeCameraPos(_camWorldPos);

      // If the real TreeSystem finished after a fallback was attached, swap it in when camera is still or paused
      if (pendingRealTreeSystem && (isPaused || camStill)) {
        trySwapPendingRealTreeSystem(true);
      }

      if (!streamer.getManifest()) {
        return { visibleChunks: 0, totalChunks: 0 };
      }

      const nowMs = performance.now();
      let focusX = _camWorldPos.x;
      let focusZ = _camWorldPos.z;
      let vx = 0;
      let vz = 0;
      let movingFast = false;

      let forceSync = false;
      if (teleportFocusLock) {
        const distToLock = Math.hypot(_camWorldPos.x - teleportFocusLock.x, _camWorldPos.z - teleportFocusLock.z);
        if (nowMs >= teleportFocusLock.untilMs || distToLock < 180) {
          teleportFocusLock = null;
          forceSync = true;
        } else {
          focusX = teleportFocusLock.x;
          focusZ = teleportFocusLock.z;
          forceSync = true;
        }
      }

      if (!teleportFocusLock) {
        const dtSec = hasLastFocus ? clampStreamingDt((nowMs - lastFocusNowMs) / 1000) : 1 / 60;
        const rawVx = hasLastFocus ? (focusX - lastFocusX) / dtSec : 0;
        const rawVz = hasLastFocus ? (focusZ - lastFocusZ) / dtSec : 0;
        const speed = Math.hypot(rawVx, rawVz);
        vx = speed > 120 ? 0 : rawVx;
        vz = speed > 120 ? 0 : rawVz;
        movingFast = speed > 10 && speed <= 120;
      }

      lastFocusX = focusX;
      lastFocusZ = focusZ;
      lastFocusNowMs = nowMs;
      hasLastFocus = true;

      if (shouldRunStreamingSync(syncGate, focusX, focusZ, movingFast, nowMs, forceSync)) {
        streamer.update(focusX, focusZ, vx, vz, movingFast);
        world.syncFromStreamer(focusX, focusZ);
      }
      world.flushBuildQueue(DEFAULT_MAX_TILES_PER_FRAME, DEFAULT_UPLOAD_BUDGET_MS);

      const tileSize = streamer.getManifest()?.tileSize ?? 500;
      const tileHalfDiag = tileSize * Math.SQRT1_2;
      const resScale =
        budgets?.resolutionScale ??
        (preset === 'low' ? 0.65 : preset === 'medium' ? 0.5 : 1.0);
      const baseDetailCullDistM = resolveMicroDetailCullDistM(preset, dynamicLodScale, resScale);
      const detailCullDistM = resolveZoomAwareDistance(
        zoomLod,
        baseDetailCullDistM,
        ZOOM_LOD_LIMITS.microDetail
      );
      const baseFurnitureCullDistM = Math.max(
        (budgets?.lampCullDistM ?? 220) + tileHalfDiag,
        620
      );
      const furnitureCullDistM = resolveZoomAwareDistance(
        zoomLod,
        baseFurnitureCullDistM,
        ZOOM_LOD_LIMITS.streetFurniture
      );
      const coneFade = resolveLampConeFadeRange(dynamicLodScale, resScale);
      const poolFade = resolveLampPoolFadeRange(dynamicLodScale, resScale);
      materials.setLampFadeRanges?.(coneFade.start, coneFade.end, poolFade.start, poolFade.end);
      const lampConeCullDistM = coneFade.end + tileHalfDiag;
      const baseBuildingDetailCullDistM =
        resolveBuildingDetailCullDistM(preset, dynamicLodScale, resScale) + tileHalfDiag;
      const buildingDetailCullDistM = resolveZoomAwareDistance(
        zoomLod,
        baseBuildingDetailCullDistM,
        ZOOM_LOD_LIMITS.buildingDetail
      );
      world.updateDetailCulling(
        focusX,
        focusZ,
        detailCullDistM,
        furnitureCullDistM,
        lampConeCullDistM,
        buildingDetailCullDistM,
        zoomLod
      );
      const baseTreeLodScale = resolveTreeLodScale(dynamicLodScale, resScale);
      if (zoomLod?.active) {
        const zoomedTreeScale = resolveZoomAwareLodScale(
          zoomLod,
          baseTreeLodScale,
          ZOOM_LOD_LIMITS.trees
        );
        world.setTreeLodScale(zoomedTreeScale, ZOOM_LOD_LIMITS.trees);
      } else {
        world.setTreeLodScale(baseTreeLodScale);
      }

      const frustumM = budgets?.shadowFrustumM ?? 60;
      const castDistM = (budgets?.shadowCastChunkDistM ?? frustumM + 55) * Math.max(0.5, dynamicLodScale);
      const sFocusX = shadowCtx?.focusX ?? focusX;
      const sFocusZ = shadowCtx?.focusZ ?? focusZ;
      const sSunX = shadowCtx?.sunDirX ?? _sunDir.x;
      const sSunZ = shadowCtx?.sunDirZ ?? _sunDir.z;
      const activeShadows = shadowsEnabled && (budgets ? budgets.shadowMapSize > 0 : true);
      const allowFurnitureShadows = (budgets?.shadowMapSize ?? 1024) > 512;
      world.updateShadows(
        sFocusX,
        sFocusZ,
        sSunX,
        sSunZ,
        frustumM,
        castDistM,
        activeShadows,
        allowFurnitureShadows
      );
      world.updateTileFrustumCulling(cameraOrPos);
      world.updateTrees(cameraOrPos, nowMs);
      const activeGrass = world.getGrassSystem();
      if (activeGrass) {
        const ix = hasPlayerInteractor ? lastPlayerInteractorX : focusX;
        const iz = hasPlayerInteractor ? lastPlayerInteractorZ : focusZ;
        const iy = world.heightAt(ix, iz) ?? _camWorldPos.y;
        activeGrass.update(_camWorldPos, lastTimeSec, { x: ix, y: iy, z: iz, radiusM: 2.3 });
      }
      world.updateInvariantOverlayFocus(lastFocusX, lastFocusZ);
      lastWorldStats = world.getStats();
      lastStreamingMs = performance.now() - t0;

      // Track max main-thread streaming cost whenever new zones mount during gameplay
      const totalMountedNow = lastWorldStats.nearTileRigs + lastWorldStats.midTileRigs;
      if (readySettled && totalMountedNow > prevTotalMountedTiles && lastStreamingMs > startupMetrics.maxZoneEntryFrameMs) {
        startupMetrics.maxZoneEntryFrameMs = lastStreamingMs;
      }
      prevTotalMountedTiles = totalMountedNow;

      const sStats = streamer.getStats();
      return {
        visibleChunks:
          lastWorldStats.nearTileRigs +
          lastWorldStats.midTileRigs +
          lastWorldStats.baseRigs +
          lastWorldStats.lodRigs,
        totalChunks: sStats.nearCount + sStats.midCount + sStats.farCount,
      };
    },
    setTextureAnisotropy(anisotropy: number) {
      materials.setAnisotropy?.(anisotropy);
    },
    setGlobalLightTint() {
      // Valley materials follow live directional/hemisphere lights directly
    },
    setBuildingGlobalLighting(input: BuildingGlobalLightingInput) {
      _sunDir.set(input.sunDirX, input.sunDirY, input.sunDirZ);
      _sunCol.setRGB(input.sunR, input.sunG, input.sunB, THREE.SRGBColorSpace);
      _skyTop.setRGB(input.skyTopR, input.skyTopG, input.skyTopB, THREE.SRGBColorSpace);
      _horizon.setRGB(input.horizonR, input.horizonG, input.horizonB, THREE.SRGBColorSpace);
      _bounce.setRGB(
        input.groundBounceR,
        input.groundBounceG,
        input.groundBounceB,
        THREE.SRGBColorSpace
      );
      materials.setGlobalLighting?.(_sunDir, _sunCol, _skyTop, _horizon, _bounce, input.twilight01);
    },
    setLivePlaces() {
      // Places come from VALLE_MAP / regions.json
    },
    setPrewarmVisibility() {
      // Streamed tiles manage their own mounting
    },
    getAirborneFactor() {
      return 0;
    },
    rebuildRamps() {
      // Procedural ramps belong to Caldas clásico
    },
    evaluatePlayerZone(x: number, z: number) {
      return world.evaluatePlayerZone(x, z);
    },
    clampPlayerPosition(prevX: number, prevZ: number, nextX: number, nextZ: number) {
      return world.clampPlayerPosition(prevX, prevZ, nextX, nextZ);
    },
    clampCordillera(x: number, z: number, gameY: number) {
      const m = streamer.getManifest();
      if (!m) return { x, z, gameY, blocked: false };
      const bounds = getMountainCordilleraBoundsXZ(
        m,
        MOUNTAIN_PLAYABLE_EXTEND_TILES,
        MAX_FLIGHT_ALTITUDE_MASL
      );
      return clampToMountainCordillera(bounds, x, z, gameY);
    },
    getStreamingTelemetry(): ValleStreamingTelemetrySnapshot {
      const sStats = streamer.getStats();
      syncWorldCountersIntoStartupMetrics();
      const perfMem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
      const jsHeapMb =
        perfMem && typeof perfMem.usedJSHeapSize === 'number'
          ? perfMem.usedJSHeapSize / (1024 * 1024)
          : null;
      return {
        nearTiles: lastWorldStats.nearTileRigs,
        midTiles: lastWorldStats.midTileRigs,
        farSupertiles: lastWorldStats.baseRigs + lastWorldStats.lodRigs,
        cachedTiles: sStats.cachedTiles,
        cacheBytes: sStats.cacheBytes,
        maxCacheBytes: sStats.maxCacheBytes,
        activeGeometries: lastWorldStats.activeGeometries,
        activeColliders: lastWorldStats.activeColliders,
        streamingMsPerFrame: lastStreamingMs,
        queuedBuilds: lastWorldStats.queuedBuilds,
        inFlightRequests: sStats.inFlightCount,
        jsHeapMb,
        treeStats: world.getTreeStats(),
        startupMetrics: {
          ...startupMetrics,
          stuckTileEvents: startupMetrics.stuckTileEvents.slice(),
          zoneTimings: {
            ...startupMetrics.zoneTimings,
            recent: startupMetrics.zoneTimings.recent.slice(),
          },
        },
      };
    },
    getLoadedNearAndMidTiles(): ReadonlyArray<TileData> {
      loadedTilesScratch.length = 0;
      const nearKeys = streamer.getActiveNearKeys();
      for (let i = 0; i < nearKeys.length; i++) {
        const tile = streamer.getTile(nearKeys[i]);
        if (tile) loadedTilesScratch.push(tile);
      }
      const midKeys = streamer.getActiveMidKeys();
      for (let i = 0; i < midKeys.length; i++) {
        const tile = streamer.getTile(midKeys[i]);
        if (tile) loadedTilesScratch.push(tile);
      }
      return loadedTilesScratch;
    },
    async teleportFocus(lat: number, lng: number): Promise<ValleTeleportResult> {
      if (!streamer.getManifest()) {
        await streamer.init();
      }
      const origin = streamer.getManifest()?.origin ?? ABURRA_VALLEY_ORIGIN;
      const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
      let tx = (lng - origin.lng) * mPerDegLng;
      let tz = -(lat - origin.lat) * METERS_PER_DEG_LAT;
      let snappedRoadName = '';

      const manifest = streamer.getManifest();
      const targetIx = manifest ? Math.floor((tx - manifest.gridOriginXZ.minX) / manifest.tileSize) : -1;
      const targetIz = manifest ? Math.floor((tz - manifest.gridOriginXZ.minZ) / manifest.tileSize) : -1;
      const isBakedTarget = Boolean(manifest?.tiles[`${targetIx}_${targetIz}`]);

      const graph = streamer.getGraph();
      if (graph && isBakedTarget) {
        const snapped = snapToNearestGraphRoad(graph, tx, tz, 650, (px, pz) =>
          streamer.isInsidePlayableArea(px, pz)
        );
        if (snapped) {
          tx = snapped.x;
          tz = snapped.z;
          snappedRoadName = snapped.roadName;
        }
      }

      const finalLat = origin.lat - tz / METERS_PER_DEG_LAT;
      const finalLng = origin.lng + tx / mPerDegLng;

      if (!streamer.isInsidePlayableArea(tx, tz)) {
        return {
          ok: false,
          hasFloor: false,
          groundY: null,
          x: tx,
          z: tz,
          lat: finalLat,
          lng: finalLng,
          reason: 'not_playable',
        };
      }

      teleportFocusLock = { x: tx, z: tz, untilMs: performance.now() + 8000 };
      lastFocusX = tx;
      lastFocusZ = tz;
      hasLastFocus = true;

      try {
        streamer.update(tx, tz, 0, 0, false);
        await streamer.waitForIdle();
        world.syncFromStreamer(tx, tz);
        for (let guard = 0; guard < 36; guard++) {
          const built = world.flushBuildQueue(2, 24);
          if (world.getStats().queuedBuilds === 0 && built === 0) break;
          await yieldFrame();
        }
        lastWorldStats = world.getStats();

        const groundY = world.heightAt(tx, tz);
        const ready = streamer.isPositionReady(tx, tz);
        if (!ready || groundY === null || !Number.isFinite(groundY)) {
          teleportFocusLock = null;
          return {
            ok: false,
            hasFloor: false,
            groundY: null,
            x: tx,
            z: tz,
            lat: finalLat,
            lng: finalLng,
            reason: 'no_floor',
          };
        }

        teleportFocusLock = { x: tx, z: tz, untilMs: performance.now() + 1500 };
        return {
          ok: true,
          hasFloor: true,
          groundY,
          x: tx,
          z: tz,
          lat: finalLat,
          lng: finalLng,
          roadName: snappedRoadName || undefined,
        };
      } catch (err) {
        teleportFocusLock = null;
        throw err;
      }
    },
    setShowJunctions(show: boolean) {
      world.setShowJunctions(show);
    },
    getShowJunctions() {
      return world.getShowJunctions();
    },
    setShowInvariantColors(show: boolean) {
      world.setShowInvariantColors(show, lastFocusX, lastFocusZ);
    },
    getShowInvariantColors() {
      return world.getShowInvariantColors();
    },
    setUseDtm(enabled: boolean) {
      world.setUseDtm(enabled, lastFocusX, lastFocusZ);
    },
    getUseDtm() {
      return world.getUseDtm();
    },
    setRoadMode(mode: 'clasico') {
      world.setRoadMode(mode, lastFocusX, lastFocusZ);
    },
    getRoadMode() {
      return world.getRoadMode();
    },
    hasDtmAvailable() {
      return world.hasDtmAvailable();
    },
    getInvariantOverlaySummary() {
      return world.getInvariantOverlaySummary();
    },
    inspectAtNdc(ndcX: number, ndcY: number) {
      const activeCam = mainCamera ?? camera ?? null;
      if (!activeCam) return null;
      return world.inspectAtCameraNdc(activeCam, ndcX, ndcY);
    },
    setShowNursery(show: boolean) {
      pendingNurseryShow = show;
      if (show) {
        const ny = world.heightAt(lastFocusX, lastFocusZ) ?? 0;
        world.setShowNursery(true, { x: lastFocusX, y: ny, z: lastFocusZ });
      } else {
        world.setShowNursery(false);
      }
    },
    getShowNursery() {
      return world.getShowNursery() || pendingNurseryShow;
    },
    setDebugTreeLodColors(enabled: boolean) {
      pendingDebugLodColors = enabled;
      world.setDebugTreeLodColors(enabled);
    },
    getDebugTreeLodColors() {
      return world.getTreeSystem() ? world.getDebugTreeLodColors() : pendingDebugLodColors;
    },
    consumeShadowRefreshNeeded() {
      return world.consumeTreeShadowRefreshNeeded();
    },
    getTreeNurseryInfo() {
      return world.getTreeNurseryInfo();
    },
    whenReady() {
      return whenReadyPromise;
    },
    clearTreeCache() {
      return clearTreeAssetCache(options.cacheStore);
    },
    clearGeometryCache() {
      return clearGeometryCache(options.geometryCacheStore);
    },
    notifyPausedState(paused: boolean) {
      isPaused = paused;
      if (paused && pendingRealTreeSystem) {
        trySwapPendingRealTreeSystem(true);
      }
    },
    recordZoneEntryFrameMs(frameMs: number) {
      if (readySettled && frameMs > startupMetrics.maxZoneEntryFrameMs) {
        startupMetrics.maxZoneEntryFrameMs = frameMs;
      }
    },
    getStartupMetrics() {
      syncWorldCountersIntoStartupMetrics();
      return {
        ...startupMetrics,
        stuckTileEvents: startupMetrics.stuckTileEvents.slice(),
        zoneTimings: {
          ...startupMetrics.zoneTimings,
          recent: startupMetrics.zoneTimings.recent.slice(),
        },
      };
    },
    setBuildingsVisible(visible: boolean) {
      world.setBuildingsVisible(visible);
    },
    setTreesVisible(visible: boolean) {
      world.setTreesVisible(visible);
    },
    rebuildAffectedTiles(
      tileKeys: ReadonlyArray<string>,
      options?: { syncKeys?: ReadonlyArray<string>; priorityKey?: string }
    ) {
      world.rebuildAffectedTiles(tileKeys, options);
    },
    onTileMounted(listener: (tileKey: string) => void) {
      return world.onTileMounted(listener);
    },
    auditTileForLab(tileKey: string) {
      return world.auditTileForLab(tileKey);
    },
    focusAndLoadTileWithNeighbors(tileKey: string) {
      teleportFocusLock = { x: lastFocusX, z: lastFocusZ, untilMs: performance.now() + 4000 };
      return world.focusAndLoadTileWithNeighbors(tileKey).then((res) => {
        if (res) {
          lastFocusX = res.centerX;
          lastFocusZ = res.centerZ;
          teleportFocusLock = { x: res.centerX, z: res.centerZ, untilMs: performance.now() + 1500 };
        }
        return res;
      });
    },
    getActiveCamera() {
      return mainCamera ?? camera ?? null;
    },
    dispose() {
      disposed = true;
      scene.onBeforeRender = prevSceneOnBeforeRender;
      mainCamera = null;
      if (stallWatchTimer !== null) {
        clearInterval(stallWatchTimer);
        stallWatchTimer = null;
      }
      if (pendingRealTreeSystem) {
        pendingRealTreeSystem.dispose();
        pendingRealTreeSystem = null;
      }
      scene.remove(beaconMesh);
      beaconGeom.dispose();
      beaconMat.dispose();
      world.dispose();
      streamer.dispose();
      setActiveMap(CALDAS_MAP);
    },
  };

  return adapter;
}
