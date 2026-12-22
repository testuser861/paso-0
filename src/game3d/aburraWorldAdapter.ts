import * as THREE from 'three';
import type { CaldasPlace, LatLng } from '../game/types';
import { setActiveMap } from '../game/activeMap';
import { CALDAS_MAP } from '../game/geo';
import type { GraphicsPreset } from '../game/graphicsSettings';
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
  let teleportFocusLock: { x: number; z: number; untilMs: number } | null = null;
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
