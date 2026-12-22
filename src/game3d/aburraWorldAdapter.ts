import * as THREE from 'three';
import type { CaldasPlace, LatLng } from '../game/types';
import { setActiveMap } from '../game/activeMap';
import { CALDAS_MAP } from '../game/geo';
import type { EffectiveRenderBudgets, GraphicsPreset } from '../game/graphicsSettings';
import { ABURRA_CALDAS_SPAWN, ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from '../world/aburraConfig';
import { createValleMapDefinition } from '../world/valleMap';
import { snapToNearestGraphRoad } from '../world/streaming/aburraGraph';
import { TileStreamer } from '../world/streaming/TileStreamer';
import type { TileData } from '../world/streaming/types';
import type { PlayableAreaEvaluation } from '../world/streaming/playableBoundary';
import { createAburraWorldMaterials, type AburraMaterialBundle } from './aburraWorldMaterials';
import {
  AburraStreamingWorld,
  DEFAULT_BUILD_BUDGET_MS,
  DEFAULT_MAX_TILES_PER_FRAME,
  type AburraStreamingWorldStats,
} from './AburraStreamingWorld';
import type { TextureCompressionCaps } from './textureCompression';
import type { BuildingShadowContext } from '../game/buildingShadowCull';
import type { BuildingGlobalLightingInput, WorldProps3D } from './worldProps3d';
import { TreeSystem, type TreeNurseryModelInfo, type TreeSystemStats } from './trees/TreeSystem';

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
  getStreamingTelemetry: () => ValleStreamingTelemetrySnapshot;
  getLoadedNearAndMidTiles: () => ReadonlyArray<TileData>;
  teleportFocus: (lat: number, lng: number) => Promise<ValleTeleportResult>;
  setShowJunctions: (show: boolean) => void;
  getShowJunctions: () => boolean;
  setShowNursery: (show: boolean) => void;
  getShowNursery: () => boolean;
  setDebugTreeLodColors: (enabled: boolean) => void;
  getDebugTreeLodColors: () => boolean;
  consumeShadowRefreshNeeded: () => boolean;
  getTreeNurseryInfo: () => TreeNurseryModelInfo[];
}

const METERS_PER_DEG_LAT = 110574;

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
  renderer?: THREE.WebGLRenderer
): ValleWorldProps3D {
  const materials: AburraMaterialBundle = createAburraWorldMaterials(maxAnisotropy, compressionCaps);
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset,
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: true,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  // Pre-allocated scratch vectors for zero-GC lighting updates
  const _sunDir = new THREE.Vector3(0.54, 0.68, 0.49);
  const _sunCol = new THREE.Color(1, 0.94, 0.82);
  const _skyTop = new THREE.Color(0.22, 0.47, 0.84);
  const _horizon = new THREE.Color(0.76, 0.85, 0.92);
  const _bounce = new THREE.Color(0.32, 0.27, 0.21);
  const _camWorldPos = new THREE.Vector3();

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
  let lastFocusX = 0;
  let lastFocusZ = 0;
  let hasLastFocus = false;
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
  let idleTreeHandle: number | null = null;
  let idleTreeUsedRic = false;
  let cachedSunLight: THREE.DirectionalLight | null = null;
  let cachedHemiLight: THREE.HemisphereLight | null = null;
  let cachedAmbientLight: THREE.AmbientLight | null = null;
  let lightsScanned = false;
  const _treeSunColor = new THREE.Color(0xfff1d6);
  const _treeHemiSky = new THREE.Color(0x9bc7f0);
  const _treeHemiGround = new THREE.Color(0x4a5038);
  const _treeAmbientColor = new THREE.Color(0x000000);
  const _treeFogColor = new THREE.Color(0xbfd4e8);
  let mainCamera: THREE.Camera | null = null;
  let disposed = false;

  const prevSceneOnBeforeRender = scene.onBeforeRender;
  scene.onBeforeRender = (r, s, camera, geometry, material, group) => {
    if (!disposed && mainCamera && camera === mainCamera) {
      camera.getWorldPosition(_camWorldPos);
      world.setTreeCameraPos(_camWorldPos);
    }
    if (typeof prevSceneOnBeforeRender === 'function') {
      prevSceneOnBeforeRender.call(scene, r, s, camera, geometry, material, group);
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

  const scheduleTreeSystemBuild = () => {
    if (disposed || world.getTreeSystem()) return;
    const runBuild = () => {
      idleTreeHandle = null;
      if (disposed || world.getTreeSystem()) return;
      try {
        const ts = new TreeSystem({
          renderer: renderer ?? null,
          maxAnisotropy,
        });
        world.attachTreeSystem(ts, true);
        if (pendingDebugLodColors) {
          ts.setDebugLodColors(true);
        }
        syncTreeEnv();
        ts.update(_camWorldPos, performance.now(), true);
        if (pendingNurseryShow) {
          const ny = world.heightAt(lastFocusX, lastFocusZ) ?? 0;
          world.setShowNursery(true, { x: lastFocusX, y: ny, z: lastFocusZ });
        }
      } catch (err) {
        console.warn('[Valle] Error inicializando árboles procedurales:', err);
      }
    };
    const w = typeof window !== 'undefined' ? (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number }) : null;
    if (w && typeof w.requestIdleCallback === 'function') {
      idleTreeUsedRic = true;
      idleTreeHandle = w.requestIdleCallback(runBuild, { timeout: 600 });
    } else if (typeof window !== 'undefined') {
      idleTreeUsedRic = false;
      idleTreeHandle = window.setTimeout(runBuild, 120);
    }
  };

  // Start async bootstrap immediately (manifest, base terrain index, graph.bin.gz, initial spawn ring)
  updateSpawnAndActivate();
  void (async () => {
    try {
      onProgress?.(0.22, 'Cargando manifiesto del Valle…');
      await streamer.init();
      if (disposed) return;
      const manifest = streamer.getManifest();
      const origin = manifest?.origin ?? ABURRA_VALLEY_ORIGIN;
      const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
      const spawnX = (ABURRA_CALDAS_SPAWN.lng - origin.lng) * mPerDegLng;
      const spawnZ = -(ABURRA_CALDAS_SPAWN.lat - origin.lat) * METERS_PER_DEG_LAT;
      lastFocusX = spawnX;
      lastFocusZ = spawnZ;
      hasLastFocus = true;

      onProgress?.(0.55, 'Descargando zona de Caldas…');
      streamer.update(spawnX, spawnZ, 0, 0, false);
      await streamer.waitForIdle();
      if (disposed) return;
      world.syncFromStreamer();
      // Flush initial near tiles right away so player spawns on solid ground
      let guard = 0;
      while (world.getStats().queuedBuilds > 0 && guard < 24) {
        world.flushBuildQueue(1, 16);
        guard++;
      }
      lastWorldStats = world.getStats();
      updateSpawnAndActivate();
      onProgress?.(0.88, 'Montando relieve y vías del Valle…');
      // Build procedural tree catalog & impostor atlas during idle time after map appears
      scheduleTreeSystemBuild();
    } catch (err) {
      if (!disposed) {
        console.error('[Valle] Error cargando datos de streaming:', err);
      }
    }
  })();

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
      _playerXZ?: { x: number; z: number },
      rainAmount = 0
    ) {
      lastTimeSec = timeSec;
      lastNightAmount = nightAmount;
      lastRainAmount = rainAmount;
      materials.updateEnvironment?.(timeSec, nightAmount, rainAmount);
      syncTreeEnv();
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
    syncTrafficSignalPoles() {
      // Traffic signal poles are currently Caldas clásico-specific
    },
    updateWorldStreaming(
      cameraOrPos: THREE.Camera | THREE.Vector3,
      budgets?: EffectiveRenderBudgets,
      shadowsEnabled = true,
      dynamicLodScale = 1,
      shadowCtx?: BuildingShadowContext
    ) {
      const t0 = performance.now();
      if (cameraOrPos instanceof THREE.Vector3) {
        _camWorldPos.copy(cameraOrPos);
      } else {
        mainCamera = cameraOrPos;
        cameraOrPos.getWorldPosition(_camWorldPos);
      }
      world.setTreeCameraPos(_camWorldPos);

      if (!streamer.getManifest()) {
        return { visibleChunks: 0, totalChunks: 0 };
      }

      const nowMs = performance.now();
      let focusX = _camWorldPos.x;
      let focusZ = _camWorldPos.z;
      let vx = 0;
      let vz = 0;
      let movingFast = false;

      if (teleportFocusLock) {
        const distToLock = Math.hypot(_camWorldPos.x - teleportFocusLock.x, _camWorldPos.z - teleportFocusLock.z);
        if (nowMs >= teleportFocusLock.untilMs || distToLock < 180) {
          teleportFocusLock = null;
        } else {
          focusX = teleportFocusLock.x;
          focusZ = teleportFocusLock.z;
        }
      }

      if (!teleportFocusLock) {
        const rawVx = hasLastFocus ? (focusX - lastFocusX) * 60 : 0;
        const rawVz = hasLastFocus ? (focusZ - lastFocusZ) * 60 : 0;
        const speed = Math.hypot(rawVx, rawVz);
        // Ignore single-frame jumps (startup/teleport) so lookahead doesn't shoot far away
        vx = speed > 120 ? 0 : rawVx;
        vz = speed > 120 ? 0 : rawVz;
        movingFast = speed > 10 && speed <= 120;
      }

      lastFocusX = focusX;
      lastFocusZ = focusZ;
      hasLastFocus = true;

      streamer.update(focusX, focusZ, vx, vz, movingFast);
      world.syncFromStreamer();
      world.flushBuildQueue(DEFAULT_MAX_TILES_PER_FRAME, DEFAULT_BUILD_BUDGET_MS);
      const frustumM = budgets?.shadowFrustumM ?? 60;
      const castDistM = (budgets?.shadowCastChunkDistM ?? frustumM + 55) * Math.max(0.5, dynamicLodScale);
      const sFocusX = shadowCtx?.focusX ?? focusX;
      const sFocusZ = shadowCtx?.focusZ ?? focusZ;
      const sSunX = shadowCtx?.sunDirX ?? _sunDir.x;
      const sSunZ = shadowCtx?.sunDirZ ?? _sunDir.z;
      const activeShadows = shadowsEnabled && (budgets ? budgets.shadowMapSize > 0 : true);
      world.updateShadows(sFocusX, sFocusZ, sSunX, sSunZ, frustumM, castDistM, activeShadows);
      world.updateTrees(cameraOrPos, nowMs);
      lastWorldStats = world.getStats();
      lastStreamingMs = performance.now() - t0;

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
    getStreamingTelemetry(): ValleStreamingTelemetrySnapshot {
      const sStats = streamer.getStats();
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

      // Re-snap onto the nearest playable road segment so teleport always lands on a road
      const graph = streamer.getGraph();
      if (graph) {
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
        world.syncFromStreamer();
        let guard = 0;
        while (world.getStats().queuedBuilds > 0 && guard < 36) {
          world.flushBuildQueue(2, 24);
          guard++;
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

        // Keep lock briefly so the next frames keep streaming around the destination while camera snaps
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
    dispose() {
      disposed = true;
      scene.onBeforeRender = prevSceneOnBeforeRender;
      mainCamera = null;
      if (idleTreeHandle !== null && typeof window !== 'undefined') {
        const w = window as unknown as { cancelIdleCallback?: (id: number) => void };
        if (idleTreeUsedRic && typeof w.cancelIdleCallback === 'function') {
          w.cancelIdleCallback(idleTreeHandle);
        } else {
          window.clearTimeout(idleTreeHandle);
        }
        idleTreeHandle = null;
      }
      scene.remove(beaconMesh);
      beaconGeom.dispose();
      beaconMat.dispose();
      world.dispose();
      streamer.dispose();
      // Always restore CALDAS_MAP so returning to TitleScreen or switching maps stays clean
      setActiveMap(CALDAS_MAP);
    },
  };

  return adapter;
}
