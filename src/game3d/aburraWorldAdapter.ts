import * as THREE from 'three';
import type { CaldasPlace, LatLng } from '../game/types';
import { setActiveMap } from '../game/activeMap';
import { CALDAS_MAP } from '../game/geo';
import type { GraphicsPreset } from '../game/graphicsSettings';
import { ABURRA_CALDAS_SPAWN, ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from '../world/aburraConfig';
import { createValleMapDefinition } from '../world/valleMap';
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
import type { BuildingGlobalLightingInput, WorldProps3D } from './worldProps3d';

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
  teleportFocus: (lat: number, lng: number) => Promise<void>;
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
  onProgress?: (progress: number, label: string) => void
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
  const loadedTilesScratch: TileData[] = [];

  const updateSpawnAndActivate = () => {
    const manifest = streamer.getManifest();
    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);
  };

  let disposed = false;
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
      materials.updateEnvironment?.(timeSec, nightAmount, rainAmount);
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
    updateWorldStreaming(cameraOrPos: THREE.Camera | THREE.Vector3) {
      const t0 = performance.now();
      if (cameraOrPos instanceof THREE.Vector3) {
        _camWorldPos.copy(cameraOrPos);
      } else {
        cameraOrPos.getWorldPosition(_camWorldPos);
      }

      if (!streamer.getManifest()) {
        return { visibleChunks: 0, totalChunks: 0 };
      }

      const rawVx = hasLastFocus ? (_camWorldPos.x - lastFocusX) * 60 : 0;
      const rawVz = hasLastFocus ? (_camWorldPos.z - lastFocusZ) * 60 : 0;
      const speed = Math.hypot(rawVx, rawVz);
      // Ignore single-frame jumps (startup/teleport) so lookahead doesn't shoot far away
      const vx = speed > 120 ? 0 : rawVx;
      const vz = speed > 120 ? 0 : rawVz;
      lastFocusX = _camWorldPos.x;
      lastFocusZ = _camWorldPos.z;
      hasLastFocus = true;

      streamer.update(_camWorldPos.x, _camWorldPos.z, vx, vz, speed > 10 && speed <= 120);
      world.syncFromStreamer();
      world.flushBuildQueue(DEFAULT_MAX_TILES_PER_FRAME, DEFAULT_BUILD_BUDGET_MS);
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
      _sunCol.setRGB(input.sunR, input.sunG, input.sunB);
      _skyTop.setRGB(input.skyTopR, input.skyTopG, input.skyTopB);
      _horizon.setRGB(input.horizonR, input.horizonG, input.horizonB);
      _bounce.setRGB(input.groundBounceR, input.groundBounceG, input.groundBounceB);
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
    async teleportFocus(lat: number, lng: number) {
      const origin = streamer.getManifest()?.origin ?? ABURRA_VALLEY_ORIGIN;
      const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
      const tx = (lng - origin.lng) * mPerDegLng;
      const tz = -(lat - origin.lat) * METERS_PER_DEG_LAT;
      lastFocusX = tx;
      lastFocusZ = tz;
      streamer.update(tx, tz, 0, 0, false);
      await streamer.waitForIdle();
      world.syncFromStreamer();
      let guard = 0;
      while (world.getStats().queuedBuilds > 0 && guard < 18) {
        world.flushBuildQueue(1, 16);
        guard++;
      }
      lastWorldStats = world.getStats();
    },
    dispose() {
      disposed = true;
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
