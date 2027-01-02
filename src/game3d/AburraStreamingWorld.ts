import * as THREE from 'three';
import {
  setAburraCatedralLayoutFrame,
  setAburraParquePrincipalFrame,
  setDynamicSurfaceProvider,
  setDynamicSurfaceRoadSegments,
} from '../game/geo';
import {
  CATEDRAL_LAS_MERCEDES_OSM_ID,
  resolveCatedralLasMercedesFrame,
} from '../world/streaming/geometry/landmarks/catedralLasMercedes';
import {
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  resolveParquePrincipalWalkableFrame,
} from '../world/streaming/geometry/landmarks/parquePrincipalCaldas';
import { setDynamicDrivableSegments } from '../game/populationStreaming';
import { StaticColliderIndex } from '../game/staticColliderIndex';
import {
  shouldBuildingChunkCastShadow,
  shouldFurnitureCastShadow,
  shouldTileReceiveShadow,
} from '../game/buildingShadowCull';
import {
  shouldShowTileBuildingDetail,
  shouldShowTileLampCones,
  shouldShowTileMicroDetail,
  shouldShowTileStreetFurniture,
} from './aburraPerf';
import {
  isSphereInFrustumPlanes,
  type ZoomAwareLodContext,
} from './zoomAwareLod';
import {
  computeStreetSpotLightCompetitionFade,
  computeStreetSpotLightFade,
  selectClosestStreetLampsInPlace,
  type StreetLampPlacement,
} from '../game/streetLamps';
import {
  ABURRA_LAMP_VARIANT_SPECS,
  hasUtilityTransformer,
} from '../world/streaming/aburraStreetLamps';
import {
  buildConformedLampPoolGeometryData,
  type LampPoolSurfaceSources,
  type LampPoolVertexRange,
} from './lampPoolDraper';
import {
  AburraLampSpatialIndex,
  stepVehicleAburraLampCollisions,
  type AburraKnockableLamp,
  type AburraLampCollisionCallbacks,
  type LampCollisionCoordFns,
} from '../world/streaming/aburraLampPhysics';
import { latToZ, lngToX, surfaceHeightAtXZ, xToLng, zToLat } from '../game/geo';
import type {
  AburraLampVariant,
  TileOrientedPropInstance,
} from '../world/streaming/geometry/common';
import type { PlayerState, RoadNode, RoadSegment, Vehicle } from '../game/types';
import {
  BASE_CELLS_PER_SIDE,
  TERRAIN_MID_SAMPLE_STEP,
  TERRAIN_NEAR_SAMPLE_STEP,
  buildBaseSupertileGeometryData,
  buildCutoutLodSupertileGeometryData,
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  buildTileTerrainGeometryDataCore,
  compactBaseSupertileIndices,
  compactLodSupertileIndices,
  createIndexedBufferGeometry,
  createNonIndexedBufferGeometry,
  type BaseSupertileGeometryData,
  type LodSupertileCutoutGeometryData,
  type MetroStationPlacement,
  type NeighborHeightGrids,
  type RawNonIndexedGeometryData,
  type RoadNetworkMode,
  type TilePropPlacements,
} from '../world/streaming/aburraGeometry';
import {
  GEOMETRY_GENERATOR_VERSION,
  computeGeometryCacheKey,
  deserializeSurfaceIndex,
  getDefaultGeometryCacheStore,
  toSerializableMidBundle,
  toSerializableNearBundle,
  type GeometryCacheStore,
  type SerializableTileBundle,
} from '../world/streaming/geometryCache';
import { GeometryWorkerPool } from '../world/streaming/geometryWorkerPool';
import { initClipperWasm } from '../world/streaming/experimental/clipperWasm';
import type { BridgeGroupInfo } from '../world/streaming/bridgeSolver';
import type { JunctionDebugData } from '../world/streaming/roadJunctions';
import { AburraRoadSurfaceManager } from '../world/streaming/roadSurfaceIndex';
import { routeOnAburraGraph, type AburraRoutePoint } from '../world/streaming/aburraRouting';
import {
  clampToPlayableArea,
  evaluatePlayableArea,
  type BarrierClampResult,
  type PlayableAreaEvaluation,
  type RegionOrderEntry,
} from '../world/streaming/playableBoundary';
import { buildTileRoadSegments, buildTileStaticColliders, type TileRoadGraphChunk } from '../world/streaming/tilePhysicsAdapter';
import type { TileStreamer } from '../world/streaming/TileStreamer';
import {
  buildInvariantOverlayData,
  auditTileBundle,
  type InvariantId,
} from '../world/streaming/redVialAudit';
import {
  applyEditsToTileData,
  computeTileEditHash,
  parseTileKey,
  type TileEditStore,
} from '../world/streaming/roadEdits';
import {
  tileBuildingsToWorld,
  type LabWorldRoad,
  type WorldBuildingFootprint,
} from '../world/streaming/labTools';
import type { DiagnosticJunctionSummary, SidewalkSeamSummary } from './labDiagnosticRenderer';
import { createAnimatedColtejerFlagsMesh } from './coltejerFlags';
import {
  EDIFICIO_COLTEJER_OSM_ID,
  resolveColtejerFlagAnchors,
} from '../world/streaming/geometry/landmarks/edificioColtejer';
import {
  type DiagnosticRoadInput,
} from '../world/streaming/labDiagnosticCapture';
import type { PlantaUnificadaDebugData } from '../world/streaming/experimental/plantaUnificada';
import type { TileTunnelDiagnostics } from '../world/streaming/tunnelDiagnostics';
import { sampleHeightGridBilinear } from '../world/streaming/aburraReaders';
import {
  applyBuildingHeights25dToTile,
  restoreOsmBuildingHeightsForTile,
  type BuildingHeights25dDataset,
} from '../world/streaming/buildingHeights25d';
import type { AburraLatLng, DecodedGraphBin, DecodedHeightGrid, SupertileRing, TileData, TileRing } from '../world/streaming/types';
import type { AburraMaterialBundle } from './aburraWorldMaterials';
import type { TileTreeInput, TreeNurseryModelInfo, TreeSystem, TreeSystemStats } from './trees/TreeSystem';
import { buildTileGrassMask, type TileGrassMask } from './grass/grassMask';
import type { GrassSystem } from './grass/GrassSystem';

export const DEFAULT_MAX_TILES_PER_FRAME = 1;
export const DEFAULT_BUILD_BUDGET_MS = 2.0;
export const DEFAULT_UPLOAD_BUDGET_MS = 1.8;
export const CACHE_GET_RACE_TIMEOUT_MS = 40;
export const CACHE_WRITE_MIN_INTERVAL_MS = 1000;
export const CACHE_WRITE_FALLBACK_DELAY_MS = 2000;
export const STUCK_TILE_THRESHOLD_MS = 3000;
export const WORKER_HUNG_TIMEOUT_MS = 30_000;
export const MAX_RECENT_ZONE_TIMINGS = 50;

export interface StuckTileEvent {
  key: string;
  stage: 'cache' | 'worker' | 'upload';
  ms: number;
  atMs: number;
  restarted?: boolean;
  warnedOnly?: boolean;
}

export interface ZoneBuildTiming {
  key: string;
  ring: 'near' | 'mid';
  queueWaitMs: number;
  workerBuildMs: number;
  bridgeExtraLoadMs: number;
  finishedAtMs: number;
}

export interface ZoneBuildTimingSummary {
  sampleCount: number;
  medianQueueWaitMs: number;
  p95QueueWaitMs: number;
  medianWorkerBuildMs: number;
  p95WorkerBuildMs: number;
  medianBridgeExtraLoadMs: number;
  p95BridgeExtraLoadMs: number;
  recent: ZoneBuildTiming[];
}

export function computePercentileMs(values: ReadonlyArray<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const clampedP = Math.max(0, Math.min(1, p));
  const idx = clampedP * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

const NEIGHBOR_N = 1;
const NEIGHBOR_S = 2;
const NEIGHBOR_W = 4;
const NEIGHBOR_E = 8;
const NEIGHBOR_NW = 16;
const NEIGHBOR_NE = 32;
const NEIGHBOR_SW = 64;
const NEIGHBOR_SE = 128;
const NEIGHBOR_CARDINAL_MASK = NEIGHBOR_N | NEIGHBOR_S | NEIGHBOR_W | NEIGHBOR_E;

interface MidMergeLayer {
  data: RawNonIndexedGeometryData | null | undefined;
  /** Linear RGB multiplier (already converted from sRGB hex via THREE.Color) */
  tintR: number;
  tintG: number;
  tintB: number;
  /** When false, ignores source colors and writes flat tint (e.g., water). */
  useSourceColors?: boolean;
}

function makeLinearTint(hexA: number, hexB?: number): [number, number, number] {
  const c = new THREE.Color(hexA);
  if (hexB !== undefined) {
    c.multiply(new THREE.Color(hexB));
  }
  return [c.r, c.g, c.b];
}

const MID_TINT_GREEN = makeLinearTint(0x578041);
const MID_TINT_PLAZAS = makeLinearTint(0x8c8176, 0xf2ebe0);
const MID_TINT_SIDEWALKS = makeLinearTint(0x8c8176, 0xe6dfd3);
const MID_TINT_ROADS = makeLinearTint(0x31353c);
const MID_TINT_UNPAVED = makeLinearTint(0x8e704c);
const MID_TINT_ASPHALT_PLAIN = makeLinearTint(0x33373f);
const MID_TINT_WATER = makeLinearTint(0x117e9c);
const MID_TINT_RAIL = makeLinearTint(0xd4d4d8);
const MID_TINT_BUILDINGS = makeLinearTint(0xece2d6);
const MID_TINT_MARKINGS = makeLinearTint(0xffffff);
const MID_TINT_RETAINING = makeLinearTint(0xaba69e);

/**
 * Merges multiple non-indexed mid-ring layers into a single minimal BufferGeometry
 * (position + normal + linear vertex color, no UVs) to cut per-tile draw calls drastically.
 */
function buildMergedMidGeometry(layers: ReadonlyArray<MidMergeLayer>): {
  geometry: THREE.BufferGeometry;
  totalVerts: number;
} | null {
  let totalVerts = 0;
  for (let i = 0; i < layers.length; i++) {
    const d = layers[i].data;
    if (!d || d.positions.length === 0) continue;
    totalVerts += Math.floor(d.positions.length / 3);
  }
  if (totalVerts === 0) return null;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  let writeVert = 0;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const d = layer.data;
    if (!d || d.positions.length === 0) continue;
    const vertCount = Math.floor(d.positions.length / 3);
    const len = vertCount * 3;
    const base = writeVert * 3;
    positions.set(d.positions.subarray(0, len), base);
    normals.set(d.normals.subarray(0, len), base);
    const { tintR, tintG, tintB } = layer;
    const useSrc = layer.useSourceColors !== false && d.colors && d.colors.length >= len;
    if (useSrc) {
      const src = d.colors;
      for (let k = 0; k < len; k += 3) {
        colors[base + k] = src[k] * tintR;
        colors[base + k + 1] = src[k + 1] * tintG;
        colors[base + k + 2] = src[k + 2] * tintB;
      }
    } else {
      for (let k = 0; k < len; k += 3) {
        colors[base + k] = tintR;
        colors[base + k + 1] = tintG;
        colors[base + k + 2] = tintB;
      }
    }
    writeVert += vertCount;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  return { geometry, totalVerts };
}

interface TileRig {
  key: string;
  ix: number;
  iz: number;
  ring: 'near' | 'mid';
  terrainSampleStep: number;
  group: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainGeom: THREE.BufferGeometry;
  geometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
  spriteMaterials: THREE.SpriteMaterial[];
  textures: THREE.Texture[];
  neighborMask: number;
  hasUrban: boolean;
  hasColliders: boolean;
  hasSurfaceIndex: boolean;
  gradedHeightsY: Float32Array;
  roadChunk: TileRoadGraphChunk | null;
  centerX: number;
  centerZ: number;
  trees: TileTreeInput[];
  isParkMask: Uint8Array | null;
  grassMask: TileGrassMask | null;
  shadowCasters: THREE.Object3D[];
  furnitureShadowCasters: THREE.Object3D[];
  shadowReceivers: THREE.Object3D[];
  detailMeshes: THREE.Object3D[];
  buildingDetailMeshes: THREE.Object3D[];
  furnitureMeshes: THREE.Object3D[];
  lampConeMeshes: THREE.Object3D[];
  midOpaqueMesh: THREE.Mesh | null;
  midOpaqueSurfaceVertCount: number;
  midOpaqueTotalVertCount: number;
  detailVisible: boolean;
  buildingDetailVisible: boolean;
  furnitureVisible: boolean;
  lampConesVisible: boolean;
  shadowsActive: boolean;
  furnitureShadowsActive: boolean;
  shadowsReceivedActive: boolean;
  boundingSphere: THREE.Sphere;
  streetLamps: StreetLampPlacement[];
  knockableLamps: AburraKnockableLamp[];
  lampPoolMesh: THREE.Mesh | null;
  lampPoolRanges: LampPoolVertexRange[];
  lampMeshesByVariant: Partial<
    Record<
      AburraLampVariant,
      {
        poleInst: THREE.InstancedMesh | null;
        bulbInst: THREE.InstancedMesh | null;
        armInst: THREE.InstancedMesh | null;
        txInst: THREE.InstancedMesh | null;
        coneInst: THREE.InstancedMesh | null;
        poolSwInst: THREE.InstancedMesh | null;
        poolFlatInst: THREE.InstancedMesh | null;
      }
    >
  >;
  junctionDebug?: JunctionDebugData;
  junctionSummaries?: DiagnosticJunctionSummary[];
  bridgeGroupInfoByOsmId?: Record<number, BridgeGroupInfo>;
  solvedRoadProfilesByOsmId?: Record<number, number[][]>;
  absorbedFootpathOsmIds?: number[];
  debugGroup?: THREE.Group;
  debugGeometries?: THREE.BufferGeometry[];
  plantaUnificadaDebug?: PlantaUnificadaDebugData;
  tunnelDiagnostics?: TileTunnelDiagnostics;
  plantaGroup?: THREE.Group;
  plantaGeometries?: THREE.BufferGeometry[];
  invariantGroup?: THREE.Group;
  invariantGeometry?: THREE.BufferGeometry;
}

export interface RoadInspectorHit {
  pieceType: string;
  id: string;
  roadClass: number | null;
  layer: number | null;
  surfaceY: number;
  rawTerrainY: number;
  gradedTerrainY: number;
  dtmY: number | null;
  tileKey: string;
  localX: number;
  localZ: number;
  bridgeGroupKey?: string | null;
  bridgeLayer?: number | null;
  bridgeMinClearanceM?: number | null;
  bridgeMaxRampSlopePct?: number | null;
  bridgeImpossible?: boolean;
  bridgeImpossibleCause?: string | null;
}

interface BaseSupertileRig {
  key: string;
  sx: number;
  sz: number;
  group: THREE.Group;
  mesh: THREE.Mesh;
  data: BaseSupertileGeometryData;
  geometry: THREE.BufferGeometry;
  hiddenMask16: number;
  activeIndexCount: number;
  boundingSphere: THREE.Sphere;
}

interface LodSupertileRig {
  key: string;
  sx: number;
  sz: number;
  group: THREE.Group;
  mesh: THREE.Mesh;
  data: LodSupertileCutoutGeometryData;
  geometry: THREE.BufferGeometry;
  hiddenMask16: number;
  activeIndexCount: number;
  boundingSphere: THREE.Sphere;
}

interface BuildJob {
  kind: 'tile' | 'base' | 'lod' | 'terrainNormals';
  key: string;
  targetRing?: 'near' | 'mid';
  priority: number;
}

export interface AburraStreamingWorldOptions {
  scene: THREE.Scene;
  streamer: TileStreamer;
  materials: AburraMaterialBundle;
  colliderIndex?: StaticColliderIndex;
  /** If true, pushes loaded near-tile RoadSegments to populationStreaming (default false). */
  syncPopulationSegments?: boolean;
  /** Optional regions.json order for "Próximamente: <nombre>" boundary banner. */
  regions?: ReadonlyArray<RegionOrderEntry>;
  /** If true, calls materials.dispose() inside world.dispose() (default false). */
  ownsMaterials?: boolean;
  /** Optional clock override for deterministic tests. */
  nowMs?: () => number;
  /** Enable async worker pool + 4ms/frame mesh upload queue for tile builds. */
  useGeometryWorkers?: boolean;
  /** Optional injected GeometryWorkerPool (implies async tile builds). */
  geometryPool?: GeometryWorkerPool;
  /** Optional IndexedDB geometry bundle cache store (null disables caching). */
  geometryCache?: GeometryCacheStore | null;
  /** Override 40 ms parallel cache read race timeout (ms). */
  cacheGetTimeoutMs?: number;
  /** Override minimum spacing between deferred cache writes (default 1000 ms). */
  cacheWriteMinIntervalMs?: number;
  /** Override fallback delay when requestIdleCallback is unavailable (default 2000 ms). */
  cacheWriteFallbackDelayMs?: number;
  /** Override 3 s stuck-tile watchdog warning threshold (ms). */
  stuckTileThresholdMs?: number;
  /** Override 30 s unresponsive-worker termination & relaunch timeout (ms). */
  workerHungTimeoutMs?: number;
}

export interface AburraGeometryPerfCounters {
  geometryCacheHits: number;
  geometryCacheMisses: number;
  workerGeometryMsTotal: number;
  meshUploadMsTotal: number;
  workerCount: number;
  usingWorkers: boolean;
  pendingAsyncBuilds: number;
  queuedUploads: number;
  pendingCacheWrites: number;
  avgCachedBundleBytes: number;
  cachedBundleCount: number;
  stuckTileEvents: StuckTileEvent[];
  zoneTimings: ZoneBuildTimingSummary;
  workerRelaunchCount: number;
  workerSlowWarningCount: number;
}

export interface AburraStreamingWorldStats {
  nearTileRigs: number;
  midTileRigs: number;
  baseRigs: number;
  lodRigs: number;
  queuedBuilds: number;
  geometriesCreated: number;
  geometriesDisposed: number;
  activeGeometries: number;
  activeColliders: number;
  nearRoadSegmentCount: number;
  lastBuildMs: number;
  buildsThisFlush: number;
}

function parseGridKey(key: string): [number, number] {
  const sep = key.indexOf('_');
  return [Number(key.slice(0, sep)), Number(key.slice(sep + 1))];
}

function addZeroLodWinAttribute(geom: THREE.BufferGeometry): void {
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return;
  const zeroAttr = new Float32Array(posAttr.count * 3);
  geom.setAttribute('aLodWin', new THREE.BufferAttribute(zeroAttr, 3));
}

function nowDefault(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function pointInPolyDm(xDm: number, zDm: number, ptsDm: ReadonlyArray<number>): boolean {
  let inside = false;
  const n = ptsDm.length >> 1;
  if (n < 3) return false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ptsDm[i * 2];
    const zi = ptsDm[i * 2 + 1];
    const xj = ptsDm[j * 2];
    const zj = ptsDm[j * 2 + 1];
    const intersects = zi > zDm !== zj > zDm && xDm < ((xj - xi) * (zDm - zi)) / (zj - zi + 1e-9) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function computeIsParkMask(
  trees: ReadonlyArray<TileTreeInput>,
  greenAreas: ReadonlyArray<{ ptsDm: number[] }>
): Uint8Array | null {
  if (trees.length === 0 || greenAreas.length === 0) return null;
  const bboxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number; pts: number[] }> = [];
  for (let g = 0; g < greenAreas.length; g++) {
    const pts = greenAreas[g].ptsDm;
    if (pts.length < 6) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      const px = pts[k];
      const pz = pts[k + 1];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    bboxes.push({ minX, maxX, minZ, maxZ, pts });
  }
  if (bboxes.length === 0) return null;

  const mask = new Uint8Array(trees.length);
  for (let i = 0; i < trees.length; i++) {
    const xDm = trees[i].x * 10;
    const zDm = trees[i].z * 10;
    for (let b = 0; b < bboxes.length; b++) {
      const box = bboxes[b];
      if (xDm < box.minX || xDm > box.maxX || zDm < box.minZ || zDm > box.maxZ) continue;
      if (pointInPolyDm(xDm, zDm, box.pts)) {
        mask[i] = 1;
        break;
      }
    }
  }
  return mask;
}

const _propDummy = new THREE.Object3D();
const _lampPoolUp = new THREE.Vector3();
const _lampPoolX = new THREE.Vector3();
const _lampPoolZ = new THREE.Vector3();
const _lampPoolMat = new THREE.Matrix4();
const _lampUpAxis = new THREE.Vector3(0, 1, 0);
const _lampFallAxis = new THREE.Vector3();
const _lampFallQuat = new THREE.Quaternion();
const _lampBaseQuat = new THREE.Quaternion();
const _lampFallMat = new THREE.Matrix4();
const _lampUnitScale = new THREE.Vector3(1, 1, 1);
const _lampHiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _lampPosVec = new THREE.Vector3();
const _lampCoordFns: LampCollisionCoordFns = {
  lngToX,
  latToZ,
  xToLng,
  zToLat,
  surfaceHeightAtXZ,
};
const _sigPostMat = new THREE.Matrix4();
const _sigLensLocalMat = new THREE.Matrix4();
const _sigLensWorldMat = new THREE.Matrix4();
const _sigLensLocalYs = [0.38, 0.0, -0.38];
const _sigLensColors = [
  new THREE.Color(0xef4444), // red
  new THREE.Color(0x3a2a10), // amber off
  new THREE.Color(0x22c55e), // green
];
const _childSphereScratch = new THREE.Sphere();
const _childCenterScratch = new THREE.Vector3();
const _childScaleScratch = new THREE.Vector3();
const _boundsVecScratch = new THREE.Vector3();

function computeGroupWorldBoundingSphere(
  group: THREE.Group,
  target: THREE.Sphere,
  paddingM = 0
): THREE.Sphere {
  let hasSphere = false;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const children = group.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child instanceof THREE.InstancedMesh) {
      if (!child.boundingSphere) child.computeBoundingSphere();
      if (!child.boundingSphere || !Number.isFinite(child.boundingSphere.radius)) continue;
      _childSphereScratch.copy(child.boundingSphere).applyMatrix4(child.matrixWorld);
    } else if (child instanceof THREE.Mesh) {
      const geom = child.geometry;
      if (!geom.boundingSphere) geom.computeBoundingSphere();
      if (!geom.boundingSphere || !Number.isFinite(geom.boundingSphere.radius)) continue;
      _childSphereScratch.copy(geom.boundingSphere).applyMatrix4(child.matrixWorld);
    } else if (child instanceof THREE.Sprite) {
      _childCenterScratch.setFromMatrixPosition(child.matrixWorld);
      _childScaleScratch.setFromMatrixScale(child.matrixWorld);
      const r = Math.max(Math.abs(_childScaleScratch.x), Math.abs(_childScaleScratch.y)) * 0.5;
      _childSphereScratch.set(_childCenterScratch, r);
    } else {
      continue;
    }

    const r = _childSphereScratch.radius;
    if (!Number.isFinite(r) || r <= 0) continue;
    const cx = _childSphereScratch.center.x;
    const cy = _childSphereScratch.center.y;
    const cz = _childSphereScratch.center.z;
    if (cx - r < minX) minX = cx - r;
    if (cy - r < minY) minY = cy - r;
    if (cz - r < minZ) minZ = cz - r;
    if (cx + r > maxX) maxX = cx + r;
    if (cy + r > maxY) maxY = cy + r;
    if (cz + r > maxZ) maxZ = cz + r;
    hasSphere = true;
  }

  if (!hasSphere) {
    target.center.setFromMatrixPosition(group.matrixWorld);
    target.radius = 0;
    return target;
  }

  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  const midZ = (minZ + maxZ) * 0.5;
  target.center.set(midX, midY, midZ);
  let maxRadius = 0;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child instanceof THREE.InstancedMesh) {
      if (!child.boundingSphere || !Number.isFinite(child.boundingSphere.radius)) continue;
      _childSphereScratch.copy(child.boundingSphere).applyMatrix4(child.matrixWorld);
    } else if (child instanceof THREE.Mesh) {
      const geom = child.geometry;
      if (!geom.boundingSphere || !Number.isFinite(geom.boundingSphere.radius)) continue;
      _childSphereScratch.copy(geom.boundingSphere).applyMatrix4(child.matrixWorld);
    } else if (child instanceof THREE.Sprite) {
      _childCenterScratch.setFromMatrixPosition(child.matrixWorld);
      _childScaleScratch.setFromMatrixScale(child.matrixWorld);
      const r = Math.max(Math.abs(_childScaleScratch.x), Math.abs(_childScaleScratch.y)) * 0.5;
      _childSphereScratch.set(_childCenterScratch, r);
    } else {
      continue;
    }
    const dist = _boundsVecScratch.copy(_childSphereScratch.center).distanceTo(target.center);
    const totalR = dist + _childSphereScratch.radius;
    if (totalR > maxRadius) maxRadius = totalR;
  }
  target.radius = maxRadius + paddingM;
  return target;
}

function mountMetroStationLabels(
  stations: ReadonlyArray<MetroStationPlacement>,
  group: THREE.Group,
  spriteMaterials: THREE.SpriteMaterial[],
  textures: THREE.Texture[]
): void {
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const labelText = (st.name || 'Estación Metro').trim();
    const labelName = `metro-station-label-${st.osmId}`;

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const w = 512;
        const h = 128;
        canvas.width = w;
        canvas.height = h;

        // Metro green badge with white border and crisp label
        ctx.fillStyle = '#0f6e3d';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 8;
        ctx.fillRect(8, 12, w - 16, h - 24);
        ctx.strokeRect(8, 12, w - 16, h - 24);

        ctx.fillStyle = '#e2fbe8';
        ctx.font = 'bold 24px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('METRO', w / 2, 42);

        ctx.fillStyle = '#ffffff';
        const fontSize = labelText.length > 22 ? 32 : 40;
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.fillText(labelText.slice(0, 32), w / 2, 82, w - 48);

        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        const mat = new THREE.SpriteMaterial({
          map: texture,
          transparent: true,
          depthTest: true,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.name = labelName;
        sprite.position.set(st.x, st.y + 5.6, st.z);
        sprite.scale.set(16, 4, 1);
        sprite.userData = { label: labelText, osmId: st.osmId };
        group.add(sprite);
        spriteMaterials.push(mat);
        textures.push(texture);
        continue;
      }
    }

    // Headless fallback node preserving label metadata for tests without DOM canvas
    const marker = new THREE.Object3D();
    marker.name = labelName;
    marker.position.set(st.x, st.y + 5.6, st.z);
    marker.userData = { label: labelText, osmId: st.osmId };
    group.add(marker);
  }
}

/**
 * 3D visual, physics collider, boundary, routing, and population streaming layer
 * for the Aburrá Valley world. Keeps Caldas clásico untouched.
 */
export class AburraStreamingWorld {
  readonly rootGroup: THREE.Group;
  readonly colliderIndex: StaticColliderIndex;
  readonly roadSurfaceManager = new AburraRoadSurfaceManager();
  private readonly scene: THREE.Scene;
  private readonly streamer: TileStreamer;
  private readonly materials: AburraMaterialBundle;
  private readonly ownsMaterials: boolean;
  private readonly syncPopulationSegments: boolean;
  private readonly regions?: ReadonlyArray<RegionOrderEntry>;
  private readonly nowMs: () => number;

  private readonly tileRigs = new Map<string, TileRig>();
  private readonly baseRigs = new Map<string, BaseSupertileRig>();
  private readonly lodRigs = new Map<string, LodSupertileRig>();
  private readonly buildQueue: BuildJob[] = [];
  private readonly queuedJobsByKey = new Map<string, BuildJob>();

  // Nocturnal streetlamp dynamic SpotLight pool (identical to Caldas clásico)
  private readonly lampSpotPool: THREE.SpotLight[] = [];
  private readonly lampSpotTargets: THREE.Object3D[] = [];
  private readonly activeStreetLampsCache: StreetLampPlacement[] = [];
  private readonly bestLampIdx = new Int32Array(7);
  private readonly bestLampDistSq = new Float64Array(7);
  private lastLampFound = 0;
  private streetLampCacheDirty = false;
  private lastLampActive = false;
  private lampSpotsVisible = false;
  private lastLampAllZero = true;
  private lastLampRefX = Number.NaN;
  private lastLampRefZ = Number.NaN;
  private lastLampIntensityRefX = Number.NaN;
  private lastLampIntensityRefZ = Number.NaN;
  private lastLampStrength = Number.NaN;
  private lastLampBudget = -1;
  private readonly lampSpatialIndex = new AburraLampSpatialIndex();

  // Async geometry worker pool & IndexedDB cache (enabled via options.useGeometryWorkers or options.geometryPool)
  private readonly useAsyncTileBuilds: boolean;
  private readonly geometryPool: GeometryWorkerPool | null;
  private readonly ownsGeometryPool: boolean;
  private readonly geometryCache: GeometryCacheStore | null;
  private readonly cacheGetTimeoutMs: number;
  private readonly cacheWriteMinIntervalMs: number;
  private readonly cacheWriteFallbackDelayMs: number;
  private readonly stuckTileThresholdMs: number;
  private readonly workerHungTimeoutMs: number;
  private focusX = 0;
  private focusZ = 0;
  private hasFocus = false;
  private syncedGraphRef: DecodedGraphBin | null = null;
  private spawnCacheKeys: Set<string> | null = null;
  private startupComplete = false;
  private readonly pendingAsyncBuilds = new Map<
    string,
    {
      ring: 'near' | 'mid';
      requestId: number | null;
      neighborMask: number;
      cancelled: boolean;
      settled: boolean;
      cacheActive: boolean;
      cacheTimerId: ReturnType<typeof setTimeout> | null;
      slowWarned: boolean;
      forceReplace: boolean;
    }
  >();
  private readonly readyToUploadQueue: Array<{
    key: string;
    ring: 'near' | 'mid';
    bundle: SerializableTileBundle;
    neighborMask: number;
    priority: number;
    forceReplace: boolean;
  }> = [];
  private readonly readyToUploadKeys = new Set<string>();
  private activeStagedUpload: {
    key: string;
    ring: 'near' | 'mid';
    neighborMask: number;
    forceReplace: boolean;
    steps: Array<() => void>;
    stepIdx: number;
    finalize: () => boolean;
    disposePartial: () => void;
  } | null = null;
  private readonly deferredCacheWriteQueue: Array<{
    key: string;
    cacheKey: string;
    bundle: SerializableTileBundle;
  }> = [];
  private readonly deferredCacheWriteKeys = new Set<string>();
  private deferredWriteTimerId: ReturnType<typeof setTimeout> | null = null;
  private deferredWriteIdleId: number | null = null;
  private deferredWriteInFlight = false;
  private lastCacheWriteMs = -Infinity;
  private readonly tileDesiredSinceMs = new Map<
    string,
    { firstMs: number; lastRetryMs: number }
  >();
  private readonly stuckTileEvents: StuckTileEvent[] = [];
  private readonly recentZoneTimings: ZoneBuildTiming[] = [];
  private workerRelaunchCount = 0;
  private workerSlowWarningCount = 0;
  private geometryCacheHits = 0;
  private geometryCacheMisses = 0;
  private cachedBundleBytesSum = 0;
  private cachedBundleCount = 0;
  private workerGeometryMsTotal = 0;
  private meshUploadMsTotal = 0;

  private desiredTileRings = new Map<string, TileRing>();
  private desiredSupertileRings = new Map<string, SupertileRing>();
  private populationDirty = false;
  private nearRoadSegmentsCache: RoadSegment[] = [];
  private nearRoadNodesCache: RoadNode[] = [];
  private nearNodeGameYCache = new Map<string, number>();

  private geometriesCreated = 0;
  private geometriesDisposed = 0;
  private lastBuildMs = 0;
  private buildsThisFlush = 0;
  private disposed = false;
  private showJunctions = false;
  private showPlantaUnificada = false;
  private showInvariantColors = false;
  private roadMode: RoadNetworkMode = 'clasico';
  private editStore: TileEditStore | null = null;
  private readonly tileMountedListeners = new Set<(tileKey: string) => void>();
  private cachedPickTargets: THREE.Object3D[] | null = null;
  private labBuildingsVisible = true;
  private labTreesVisible = true;
  private buildingHeights25d: BuildingHeights25dDataset | null = null;
  private use25DBuildingHeights = true;
  private invariantOverlayTileKey: string | null = null;
  private invariantOverlayCounts: Partial<Record<InvariantId, number>> = {};
  private readonly raycastScratch = new THREE.Raycaster();
  private readonly _tileFrustum = new THREE.Frustum();
  private readonly _tileProjScreen = new THREE.Matrix4();
  private treeSystem: TreeSystem | null = null;
  private ownsTreeSystem = false;
  private grassSystem: GrassSystem | null = null;
  private ownsGrassSystem = false;
  private coltejerFlagMaterial: THREE.MeshStandardMaterial | null = null;
  private lastShadowsEnabled = true;
  private lastAllowFurnitureShadows = true;
  private shadowStateDirty = true;
  private lastShadowFocusX = NaN;
  private lastShadowFocusZ = NaN;
  private lastShadowSunX = NaN;
  private lastShadowSunZ = NaN;
  private lastShadowFrustumM = NaN;
  private lastShadowCastDistM = NaN;
  private detailCullDirty = true;
  private lastDetailFocusX = NaN;
  private lastDetailFocusZ = NaN;
  private lastDetailCullDistM = NaN;
  private lastBuildingDetailCullDistM = NaN;
  private lastFurnitureCullDistM = NaN;
  private lastLampConeCullDistM = NaN;
  private lastZoomDetailActive = false;
  private lastZoomFwdX = 0;
  private lastZoomFwdY = 0;
  private lastZoomFwdZ = 0;
  private readonly debugPolyMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    depthTest: true,
    transparent: true,
    opacity: 0.92,
  });
  private readonly debugCutMat = new THREE.LineBasicMaterial({
    color: 0xf59e0b,
    depthTest: true,
    transparent: true,
    opacity: 0.96,
  });
  private readonly plantaGroundMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    depthTest: true,
    transparent: true,
    opacity: 0.95,
  });
  private readonly plantaBridge1Mat = new THREE.LineBasicMaterial({
    color: 0xfb923c,
    depthTest: true,
    transparent: true,
    opacity: 0.96,
  });
  private readonly plantaBridge2Mat = new THREE.LineBasicMaterial({
    color: 0xfacc15,
    depthTest: true,
    transparent: true,
    opacity: 0.96,
  });
  private readonly plantaTunnelMat = new THREE.LineBasicMaterial({
    color: 0xc084fc,
    depthTest: true,
    transparent: true,
    opacity: 0.92,
  });
  private readonly invariantOverlayMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  constructor(options: AburraStreamingWorldOptions) {
    this.scene = options.scene;
    this.streamer = options.streamer;
    this.materials = options.materials;
    this.colliderIndex = options.colliderIndex ?? new StaticColliderIndex();
    this.syncPopulationSegments = options.syncPopulationSegments ?? false;
    this.regions = options.regions;
    this.ownsMaterials = options.ownsMaterials ?? false;
    this.nowMs = options.nowMs ?? nowDefault;
    void initClipperWasm();

    if (options.geometryPool) {
      this.geometryPool = options.geometryPool;
      this.ownsGeometryPool = false;
      this.useAsyncTileBuilds = true;
    } else if (options.useGeometryWorkers) {
      this.geometryPool = new GeometryWorkerPool();
      this.ownsGeometryPool = true;
      this.useAsyncTileBuilds = true;
    } else {
      this.geometryPool = null;
      this.ownsGeometryPool = false;
      this.useAsyncTileBuilds = false;
    }

    if (options.geometryCache !== undefined) {
      this.geometryCache = options.geometryCache;
    } else if (this.useAsyncTileBuilds) {
      this.geometryCache = getDefaultGeometryCacheStore();
    } else {
      this.geometryCache = null;
    }
    this.cacheGetTimeoutMs = options.cacheGetTimeoutMs ?? CACHE_GET_RACE_TIMEOUT_MS;
    this.cacheWriteMinIntervalMs = options.cacheWriteMinIntervalMs ?? CACHE_WRITE_MIN_INTERVAL_MS;
    this.cacheWriteFallbackDelayMs =
      options.cacheWriteFallbackDelayMs ?? CACHE_WRITE_FALLBACK_DELAY_MS;
    this.stuckTileThresholdMs = options.stuckTileThresholdMs ?? STUCK_TILE_THRESHOLD_MS;
    this.workerHungTimeoutMs = options.workerHungTimeoutMs ?? WORKER_HUNG_TIMEOUT_MS;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'aburra-streaming-world';
    this.rootGroup.matrixAutoUpdate = false;
    this.rootGroup.updateMatrix();
    this.scene.add(this.rootGroup);

    // Pool of unshadowed soft wide SpotLights providing subtle accent highlights over the universal 3D lamp lightmap
    for (let i = 0; i < 6; i++) {
      const spot = new THREE.SpotLight(0xffd691, 0, 38, 1.18, 0.90, 1.5);
      spot.castShadow = false;
      spot.visible = false;
      spot.matrixAutoUpdate = false;
      const tgt = new THREE.Object3D();
      tgt.matrixAutoUpdate = false;
      spot.target = tgt;
      spot.updateMatrixWorld();
      tgt.updateMatrixWorld();
      this.rootGroup.add(spot, tgt);
      this.lampSpotPool.push(spot);
      this.lampSpotTargets.push(tgt);
    }

    if (this.syncPopulationSegments) {
      setDynamicSurfaceProvider(this.roadSurfaceManager);
    }
  }

  /** Shares the decoded global graph.bin with the geometry worker pool once loaded. */
  setGeometryGraph(graph: DecodedGraphBin | null): void {
    if (!this.geometryPool || this.syncedGraphRef === graph) return;
    this.syncedGraphRef = graph;
    this.geometryPool.setGraph(graph);
  }

  /**
   * Restricts IndexedDB geometry cache reads and writes strictly to the spawn radius keys
   * requested by `whenReady`. After `markStartupComplete()`, zones outside this set NEVER
   * trigger a cache `get()` or `set()`.
   */
  setSpawnCacheKeys(keys: Iterable<string> | null): void {
    this.spawnCacheKeys = keys === null ? null : new Set(keys);
  }

  /** Marks startup complete so gameplay zones outside the spawn radius never touch the cache. */
  markStartupComplete(): void {
    this.startupComplete = true;
    if (this.spawnCacheKeys === null) {
      this.spawnCacheKeys = new Set();
    }
    this.scheduleDeferredCacheDrain();
  }

  private isCacheEligible(key: string): boolean {
    if (!this.geometryCache) return false;
    if (this.spawnCacheKeys !== null) {
      return this.spawnCacheKeys.has(key);
    }
    return !this.startupComplete;
  }

  private clearDeferredWriteHandles(): void {
    if (this.deferredWriteTimerId !== null) {
      clearTimeout(this.deferredWriteTimerId);
      this.deferredWriteTimerId = null;
    }
    if (this.deferredWriteIdleId !== null) {
      const cancelIdle = (
        globalThis as unknown as { cancelIdleCallback?: (id: number) => void }
      ).cancelIdleCallback;
      if (typeof cancelIdle === 'function') {
        cancelIdle(this.deferredWriteIdleId);
      }
      this.deferredWriteIdleId = null;
    }
  }

  private enqueueDeferredCacheWrite(
    key: string,
    cacheKey: string,
    bundle: SerializableTileBundle
  ): void {
    if (!this.geometryCache || !this.isCacheEligible(key)) return;
    if (this.deferredCacheWriteKeys.has(cacheKey)) return;
    this.deferredCacheWriteKeys.add(cacheKey);
    this.deferredCacheWriteQueue.push({ key, cacheKey, bundle });
    this.scheduleDeferredCacheDrain();
  }

  private hasPendingWork(): boolean {
    return (
      this.pendingAsyncBuilds.size > 0 ||
      this.readyToUploadQueue.length > 0 ||
      this.activeStagedUpload !== null ||
      this.buildQueue.length > 0
    );
  }

  private scheduleDeferredCacheDrain(explicitDelayMs?: number): void {
    if (this.disposed || this.deferredCacheWriteQueue.length === 0) return;
    if (this.deferredWriteInFlight) return;
    if (this.deferredWriteTimerId !== null || this.deferredWriteIdleId !== null) return;

    const sinceLast = this.nowMs() - this.lastCacheWriteMs;
    const minWait = sinceLast >= this.cacheWriteMinIntervalMs
      ? 0
      : this.cacheWriteMinIntervalMs - sinceLast;

    if (explicitDelayMs !== undefined || minWait > 0) {
      const waitMs = Math.max(explicitDelayMs ?? 0, minWait);
      this.deferredWriteTimerId = setTimeout(() => {
        this.deferredWriteTimerId = null;
        void this.drainOneDeferredCacheWrite();
      }, waitMs);
      return;
    }

    const reqIdle = (
      globalThis as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof reqIdle === 'function') {
      this.deferredWriteIdleId = reqIdle(
        () => {
          this.deferredWriteIdleId = null;
          void this.drainOneDeferredCacheWrite();
        },
        { timeout: this.cacheWriteFallbackDelayMs }
      );
    } else {
      this.deferredWriteTimerId = setTimeout(() => {
        this.deferredWriteTimerId = null;
        void this.drainOneDeferredCacheWrite();
      }, this.cacheWriteFallbackDelayMs);
    }
  }

  private async drainOneDeferredCacheWrite(): Promise<boolean> {
    if (this.disposed || this.deferredWriteInFlight || !this.geometryCache) return false;
    if (this.deferredCacheWriteQueue.length === 0) return false;

    // Never write to IndexedDB while zones are pending build or upload
    if (this.hasPendingWork()) {
      this.scheduleDeferredCacheDrain(this.cacheWriteFallbackDelayMs);
      return false;
    }

    const elapsed = this.nowMs() - this.lastCacheWriteMs;
    if (elapsed < this.cacheWriteMinIntervalMs) {
      this.scheduleDeferredCacheDrain(this.cacheWriteMinIntervalMs - elapsed);
      return false;
    }

    const item = this.deferredCacheWriteQueue.shift()!;
    this.deferredCacheWriteKeys.delete(item.cacheKey);
    if (!this.isCacheEligible(item.key)) {
      this.scheduleDeferredCacheDrain();
      return false;
    }

    this.deferredWriteInFlight = true;
    this.lastCacheWriteMs = this.nowMs();
    try {
      const payload = this.geometryPool
        ? await this.geometryPool.encodeCache(item.bundle)
        : item.bundle;
      if (this.disposed) return false;
      const encodedBytes =
        'encodedBytes' in payload && typeof payload.encodedBytes === 'number'
          ? payload.encodedBytes
          : 0;
      const ok = await this.geometryCache.set(item.cacheKey, payload, encodedBytes || undefined);
      if (ok && encodedBytes > 0) {
        this.cachedBundleBytesSum += encodedBytes;
        this.cachedBundleCount++;
      }
      return ok;
    } catch {
      return false;
    } finally {
      this.deferredWriteInFlight = false;
      if (this.deferredCacheWriteQueue.length > 0 && !this.disposed) {
        this.scheduleDeferredCacheDrain(this.cacheWriteMinIntervalMs);
      }
    }
  }

  /** Flushes queued deferred cache writes sequentially (for tests/manual maintenance). */
  async flushDeferredCacheWrites(): Promise<number> {
    let written = 0;
    while (this.deferredCacheWriteQueue.length > 0 && !this.disposed) {
      if (this.deferredWriteInFlight) {
        await new Promise((r) => setTimeout(r, 10));
        continue;
      }
      const prevLast = this.lastCacheWriteMs;
      this.lastCacheWriteMs = -Infinity;
      const ok = await this.drainOneDeferredCacheWrite();
      if (ok) written++;
      else if (this.hasPendingWork()) {
        this.lastCacheWriteMs = prevLast;
        break;
      }
    }
    return written;
  }

  /** Updates the camera/player focus position used for distance-based queue prioritization. */
  setFocusPosition(x: number, z: number): void {
    this.focusX = x;
    this.focusZ = z;
    this.hasFocus = true;
  }

  private computeTileDistanceM(key: string): number {
    if (!this.hasFocus) return 0;
    const tile = this.streamer.getTile(key);
    if (tile) {
      return Math.hypot(tile.centerX - this.focusX, tile.centerZ - this.focusZ);
    }
    const tileSize = this.streamer.getManifest()?.tileSize ?? 500;
    const [ix, iz] = parseGridKey(key);
    return Math.hypot((ix + 0.5) * tileSize - this.focusX, (iz + 0.5) * tileSize - this.focusZ);
  }

  private computeTilePriority(key: string, ring: 'near' | 'mid'): number {
    if (!this.hasFocus) return ring === 'near' ? 0 : 1;
    const distM = this.computeTileDistanceM(key);
    return ring === 'near' ? distM : 10_000 + distM;
  }

  private recordZoneTiming(timing: ZoneBuildTiming): void {
    this.recentZoneTimings.push(timing);
    if (this.recentZoneTimings.length > MAX_RECENT_ZONE_TIMINGS) {
      this.recentZoneTimings.shift();
    }
  }

  private buildZoneTimingSummary(): ZoneBuildTimingSummary {
    const n = this.recentZoneTimings.length;
    if (n === 0) {
      return {
        sampleCount: 0,
        medianQueueWaitMs: 0,
        p95QueueWaitMs: 0,
        medianWorkerBuildMs: 0,
        p95WorkerBuildMs: 0,
        medianBridgeExtraLoadMs: 0,
        p95BridgeExtraLoadMs: 0,
        recent: [],
      };
    }
    const qWaits = this.recentZoneTimings.map((t) => t.queueWaitMs);
    const wBuilds = this.recentZoneTimings.map((t) => t.workerBuildMs);
    const bLoads = this.recentZoneTimings.map((t) => t.bridgeExtraLoadMs);
    return {
      sampleCount: n,
      medianQueueWaitMs: computePercentileMs(qWaits, 0.5),
      p95QueueWaitMs: computePercentileMs(qWaits, 0.95),
      medianWorkerBuildMs: computePercentileMs(wBuilds, 0.5),
      p95WorkerBuildMs: computePercentileMs(wBuilds, 0.95),
      medianBridgeExtraLoadMs: computePercentileMs(bLoads, 0.5),
      p95BridgeExtraLoadMs: computePercentileMs(bLoads, 0.95),
      recent: this.recentZoneTimings.slice(),
    };
  }

  private recordStuckTile(
    key: string,
    stage: 'cache' | 'worker' | 'upload',
    ms: number,
    atMs: number,
    opts?: { restarted?: boolean; warnedOnly?: boolean }
  ): void {
    const rounded = Math.round(ms);
    const existingIdx = this.stuckTileEvents.findIndex((e) => e.key === key);
    const ev: StuckTileEvent = {
      key,
      stage,
      ms: rounded,
      atMs,
      restarted: opts?.restarted,
      warnedOnly: opts?.warnedOnly,
    };
    if (existingIdx >= 0) {
      this.stuckTileEvents[existingIdx] = ev;
    } else {
      this.stuckTileEvents.push(ev);
      if (this.stuckTileEvents.length > 12) {
        this.stuckTileEvents.shift();
      }
    }
    if (opts?.restarted) {
      console.warn(
        `[Valle] Worker de zona ${key} no respondió en ${rounded} ms; reemplazando worker y reencolando.`
      );
    } else if (opts?.warnedOnly) {
      console.warn(
        `[Valle] Zona ${key} lleva ${rounded} ms en worker (sin cancelar).`
      );
    }
  }

  private checkStuckTiles(): void {
    const pool = this.geometryPool;
    if (!this.useAsyncTileBuilds || !pool || this.disposed) return;
    const now = this.nowMs();

    // Clear tracking for tiles no longer desired or already mounted at desired ring
    const toClear: string[] = [];
    this.tileDesiredSinceMs.forEach((_, key) => {
      const desired = this.desiredTileRings.get(key);
      if (desired !== 'near' && desired !== 'mid') {
        toClear.push(key);
      } else if (this.tileRigs.get(key)?.ring === desired) {
        toClear.push(key);
      }
    });
    for (let i = 0; i < toClear.length; i++) {
      this.tileDesiredSinceMs.delete(toClear[i]);
    }

    this.desiredTileRings.forEach((ring, key) => {
      if (ring !== 'near' && ring !== 'mid') return;
      if (this.tileRigs.get(key)?.ring === ring) return;
      if (!this.streamer.getTile(key) || !this.streamer.getHeightGrid(key)) return;

      let entry = this.tileDesiredSinceMs.get(key);
      if (!entry) {
        entry = { firstMs: now, lastRetryMs: now };
        this.tileDesiredSinceMs.set(key, entry);
        return;
      }

      const ageMs = now - entry.firstMs;
      const distM = this.computeTileDistanceM(key);

      // Queued for main-thread GPU upload: boost priority by distance, never cancel
      if (this.readyToUploadKeys.has(key)) {
        if (ageMs >= this.stuckTileThresholdMs) {
          const idx = this.readyToUploadQueue.findIndex((item) => item.key === key);
          if (idx >= 0) {
            this.readyToUploadQueue[idx].priority = -1000 + distM;
          }
        }
        return;
      }

      const pending = this.pendingAsyncBuilds.get(key);
      if (!pending || pending.requestId === null) return;

      const taskInfo = pool.getActiveTaskInfo(pending.requestId);
      if (!taskInfo) return;

      if (taskInfo.state === 'queued') {
        // Never cancel queued zones that are still desired; boost priority by camera distance after 3 s
        const waitMs = now - (taskInfo.enqueuedAtMs ?? entry.firstMs);
        if (waitMs >= this.stuckTileThresholdMs) {
          const boostPrio = (ring === 'near' ? -50_000 : -20_000) + distM;
          pool.reprioritizeQueuedTask(pending.requestId, boostPrio);
        }
        return;
      }

      // taskInfo.state === 'inFlight': measure ONLY elapsed worker execution time from dispatch!
      const runMs = now - (taskInfo.dispatchedAtMs ?? now);
      if (runMs >= this.workerHungTimeoutMs) {
        // Worker unresponsive >= 30 s: terminate hung worker, replace it, and re-enqueue task
        entry.lastRetryMs = now;
        pending.slowWarned = false;
        const replaced = pool.replaceHungWorker(pending.requestId);
        if (replaced) {
          this.workerRelaunchCount++;
          this.recordStuckTile(key, 'worker', runMs, now, { restarted: true });
        }
      } else if (runMs >= this.stuckTileThresholdMs && !pending.slowWarned) {
        // Warn ONCE per zone without cancelling or relaunching
        pending.slowWarned = true;
        this.workerSlowWarningCount++;
        this.recordStuckTile(key, 'worker', runMs, now, { warnedOnly: true });
      }
    });
  }

  private syncedManifestRef: unknown = null;

  private ensureGraphSynced(): void {
    if (!this.geometryPool) return;
    const m = this.streamer.getManifest();
    if (m && m !== this.syncedManifestRef) {
      this.syncedManifestRef = m;
      const baseUrl =
        typeof this.streamer.getBaseUrl === 'function' ? this.streamer.getBaseUrl() : '/maps/aburra';
      if (typeof this.geometryPool.setManifest === 'function') {
        this.geometryPool.setManifest(baseUrl, m);
      }
    }
    const g = this.streamer.getGraph();
    if (g && g !== this.syncedGraphRef) {
      this.syncedGraphRef = g;
      this.geometryPool.setGraph(g);
    }
  }

  private trackGeometry(geom: THREE.BufferGeometry): THREE.BufferGeometry {
    this.geometriesCreated++;
    return geom;
  }

  private disposeGeometry(geom: THREE.BufferGeometry): void {
    geom.dispose();
    this.geometriesDisposed++;
  }

  private enqueueJob(job: BuildJob): void {
    const jobKey = `${job.kind}:${job.key}`;
    const existing = this.queuedJobsByKey.get(jobKey);
    if (existing) {
      if (job.priority < existing.priority) existing.priority = job.priority;
      if (job.targetRing) existing.targetRing = job.targetRing;
      return;
    }
    this.queuedJobsByKey.set(jobKey, job);
    this.buildQueue.push(job);
  }

  private computeNeighborGrids(ix: number, iz: number): { grids: NeighborHeightGrids; mask: number } {
    const north = this.streamer.getHeightGrid(`${ix}_${iz - 1}`);
    const south = this.streamer.getHeightGrid(`${ix}_${iz + 1}`);
    const west = this.streamer.getHeightGrid(`${ix - 1}_${iz}`);
    const east = this.streamer.getHeightGrid(`${ix + 1}_${iz}`);
    const nw = this.streamer.getHeightGrid(`${ix - 1}_${iz - 1}`);
    const ne = this.streamer.getHeightGrid(`${ix + 1}_${iz - 1}`);
    const sw = this.streamer.getHeightGrid(`${ix - 1}_${iz + 1}`);
    const se = this.streamer.getHeightGrid(`${ix + 1}_${iz + 1}`);
    let mask = 0;
    if (north) mask |= NEIGHBOR_N;
    if (south) mask |= NEIGHBOR_S;
    if (west) mask |= NEIGHBOR_W;
    if (east) mask |= NEIGHBOR_E;
    if (nw) mask |= NEIGHBOR_NW;
    if (ne) mask |= NEIGHBOR_NE;
    if (sw) mask |= NEIGHBOR_SW;
    if (se) mask |= NEIGHBOR_SE;
    return { grids: { north, south, west, east, nw, ne, sw, se }, mask };
  }

  private computeNeighborTiles(ix: number, iz: number) {
    return {
      north: this.streamer.getTile(`${ix}_${iz - 1}`),
      south: this.streamer.getTile(`${ix}_${iz + 1}`),
      west: this.streamer.getTile(`${ix - 1}_${iz}`),
      east: this.streamer.getTile(`${ix + 1}_${iz}`),
      nw: this.streamer.getTile(`${ix - 1}_${iz - 1}`),
      ne: this.streamer.getTile(`${ix + 1}_${iz - 1}`),
      sw: this.streamer.getTile(`${ix - 1}_${iz + 1}`),
      se: this.streamer.getTile(`${ix + 1}_${iz + 1}`),
    };
  }

  private computeNeighborHeightMask(ix: number, iz: number): number {
    let mask = 0;
    if (this.streamer.getHeightGrid(`${ix}_${iz - 1}`)) mask |= NEIGHBOR_N;
    if (this.streamer.getHeightGrid(`${ix}_${iz + 1}`)) mask |= NEIGHBOR_S;
    if (this.streamer.getHeightGrid(`${ix - 1}_${iz}`)) mask |= NEIGHBOR_W;
    if (this.streamer.getHeightGrid(`${ix + 1}_${iz}`)) mask |= NEIGHBOR_E;
    if (this.streamer.getHeightGrid(`${ix - 1}_${iz - 1}`)) mask |= NEIGHBOR_NW;
    if (this.streamer.getHeightGrid(`${ix + 1}_${iz - 1}`)) mask |= NEIGHBOR_NE;
    if (this.streamer.getHeightGrid(`${ix - 1}_${iz + 1}`)) mask |= NEIGHBOR_SW;
    if (this.streamer.getHeightGrid(`${ix + 1}_${iz + 1}`)) mask |= NEIGHBOR_SE;
    return mask;
  }

  private ensureNearTileCardinalNeighbors(
    key: string,
    ix: number,
    iz: number,
    knownMask?: number
  ): void {
    if (this.desiredTileRings.get(key) !== 'near') return;
    const mask = knownMask ?? this.computeNeighborHeightMask(ix, iz);
    const rig = this.tileRigs.get(key);
    const pending = this.pendingAsyncBuilds.get(key);
    const readyIdx = this.readyToUploadKeys.has(key)
      ? this.readyToUploadQueue.findIndex((item) => item.key === key)
      : -1;
    const ready = readyIdx >= 0 ? this.readyToUploadQueue[readyIdx] : null;
    const staged =
      this.activeStagedUpload && this.activeStagedUpload.key === key
        ? this.activeStagedUpload
        : null;

    const missingFrom = (prevMask: number): boolean =>
      ((mask & ~prevMask) & NEIGHBOR_CARDINAL_MASK) !== 0;

    if (
      (pending && pending.ring === 'near' && !missingFrom(pending.neighborMask)) ||
      (ready && ready.ring === 'near' && !missingFrom(ready.neighborMask)) ||
      (staged && staged.ring === 'near' && !missingFrom(staged.neighborMask))
    ) {
      return;
    }

    const rigNeedsRebuild = Boolean(rig && rig.ring === 'near' && missingFrom(rig.neighborMask));
    const pendingStale = Boolean(pending && pending.ring === 'near' && missingFrom(pending.neighborMask));
    const readyStale = Boolean(ready && ready.ring === 'near' && missingFrom(ready.neighborMask));
    const stagedStale = Boolean(staged && staged.ring === 'near' && missingFrom(staged.neighborMask));
    if (!rigNeedsRebuild && !pendingStale && !readyStale && !stagedStale) return;

    if (!this.streamer.getTile(key) || !this.streamer.getHeightGrid(key)) return;

    const prio = this.computeTilePriority(key, 'near');
    if (this.useAsyncTileBuilds && this.geometryPool) {
      this.scheduleAsyncTileBuild(key, 'near', prio, true, true);
    } else {
      this.enqueueJob({ kind: 'tile', key, targetRing: 'near', priority: Math.min(4, prio) });
    }
  }

  private notifyNeighborsOfHeight(ix: number, iz: number): void {
    const dirs: ReadonlyArray<readonly [number, number]> = [
      [ix, iz - 1],
      [ix, iz + 1],
      [ix - 1, iz],
      [ix + 1, iz],
      [ix - 1, iz - 1],
      [ix + 1, iz - 1],
      [ix - 1, iz + 1],
      [ix + 1, iz + 1],
    ];
    for (let i = 0; i < dirs.length; i++) {
      const [nx, nz] = dirs[i];
      const nKey = `${nx}_${nz}`;
      const rig = this.tileRigs.get(nKey);
      if (rig) {
        const mask = this.computeNeighborHeightMask(rig.ix, rig.iz);
        if (rig.ring === 'near' && ((mask & ~rig.neighborMask) & NEIGHBOR_CARDINAL_MASK) !== 0) {
          this.ensureNearTileCardinalNeighbors(nKey, rig.ix, rig.iz, mask);
          continue;
        }
        if (mask !== rig.neighborMask) {
          this.enqueueJob({ kind: 'terrainNormals', key: nKey, priority: 4 });
        }
        continue;
      }
      if (this.desiredTileRings.get(nKey) === 'near') {
        this.ensureNearTileCardinalNeighbors(nKey, nx, nz);
      }
    }
  }

  private refreshBaseCutoutForTile(ix: number, iz: number): void {
    const sx = Math.floor(ix / BASE_CELLS_PER_SIDE);
    const sz = Math.floor(iz / BASE_CELLS_PER_SIDE);
    const stKey = `${sx}_${sz}`;
    this.refreshBaseCutoutForSupertile(stKey);
    this.refreshLodCutoutForSupertile(stKey);
  }

  private computeSupertileHiddenMask16(sx: number, sz: number): number {
    const baseIx = sx * BASE_CELLS_PER_SIDE;
    const baseIz = sz * BASE_CELLS_PER_SIDE;
    let mask = 0;
    for (let cz = 0; cz < BASE_CELLS_PER_SIDE; cz++) {
      for (let cx = 0; cx < BASE_CELLS_PER_SIDE; cx++) {
        if (this.tileRigs.has(`${baseIx + cx}_${baseIz + cz}`)) {
          mask |= 1 << (cz * BASE_CELLS_PER_SIDE + cx);
        }
      }
    }
    return mask;
  }

  private refreshBaseCutoutForSupertile(supertileKey: string): void {
    const rig = this.baseRigs.get(supertileKey);
    if (!rig) return;

    const mask = this.computeSupertileHiddenMask16(rig.sx, rig.sz);
    if (mask === rig.hiddenMask16) return;

    rig.hiddenMask16 = mask;
    const idxAttr = rig.geometry.getIndex();
    if (!idxAttr) return;
    const arr = idxAttr.array as Uint16Array | Uint32Array;
    const activeCount = compactBaseSupertileIndices(rig.data, arr, mask);
    rig.activeIndexCount = activeCount;
    idxAttr.needsUpdate = true;
    rig.geometry.setDrawRange(0, activeCount);
  }

  private refreshLodCutoutForSupertile(supertileKey: string): void {
    const rig = this.lodRigs.get(supertileKey);
    if (!rig) return;

    const mask = this.computeSupertileHiddenMask16(rig.sx, rig.sz);
    if (mask === rig.hiddenMask16 && rig.activeIndexCount >= 0) return;

    rig.hiddenMask16 = mask;
    const idxAttr = rig.geometry.getIndex();
    if (!idxAttr) return;
    const arr = idxAttr.array as Uint16Array | Uint32Array;
    const activeCount = compactLodSupertileIndices(rig.data, arr, mask);
    rig.activeIndexCount = activeCount;
    idxAttr.needsUpdate = true;
    rig.geometry.setDrawRange(0, activeCount);
    rig.mesh.visible = activeCount > 0;
  }

  private cancelPendingAsyncBuild(key: string): void {
    const pending = this.pendingAsyncBuilds.get(key);
    if (pending) {
      pending.cancelled = true;
      pending.cacheActive = false;
      if (pending.cacheTimerId !== null) {
        clearTimeout(pending.cacheTimerId);
        pending.cacheTimerId = null;
      }
      if (pending.requestId !== null && this.geometryPool) {
        this.geometryPool.cancel(pending.requestId);
      }
      this.pendingAsyncBuilds.delete(key);
    }
    if (this.readyToUploadKeys.has(key)) {
      this.readyToUploadKeys.delete(key);
      const idx = this.readyToUploadQueue.findIndex((item) => item.key === key);
      if (idx >= 0) this.readyToUploadQueue.splice(idx, 1);
    }
    this.cancelActiveStagedUpload(key);
  }

  private cancelActiveStagedUpload(onlyKey?: string): void {
    const staged = this.activeStagedUpload;
    if (!staged) return;
    if (onlyKey !== undefined && staged.key !== onlyKey) return;
    this.activeStagedUpload = null;
    staged.disposePartial();
  }

  private scheduleAsyncTileBuild(
    key: string,
    ring: 'near' | 'mid',
    priority: number,
    bypassCache = false,
    allowCache = !bypassCache
  ): void {
    if (!this.geometryPool || this.disposed) return;
    const existingPending = this.pendingAsyncBuilds.get(key);
    if (existingPending) {
      if (existingPending.ring === ring && !bypassCache) return;
      this.cancelPendingAsyncBuild(key);
    }
    if (this.readyToUploadKeys.has(key)) {
      const idx = this.readyToUploadQueue.findIndex((item) => item.key === key);
      if (idx >= 0 && this.readyToUploadQueue[idx].ring === ring && !bypassCache) {
        if (priority < this.readyToUploadQueue[idx].priority) {
          this.readyToUploadQueue[idx].priority = priority;
        }
        return;
      }
      this.cancelPendingAsyncBuild(key);
    }
    if (this.activeStagedUpload && this.activeStagedUpload.key === key) {
      if (this.activeStagedUpload.ring === ring && !bypassCache) return;
      this.cancelActiveStagedUpload(key);
    }

    const manifest = this.streamer.getManifest();
    const rawTile = this.streamer.getTile(key);
    const rawGrid = this.streamer.getHeightGrid(key);
    if (!manifest || !rawTile || !rawGrid) return;

    this.ensureGraphSynced();
    const editMap = this.editStore ? this.editStore.files : null;
    const editHash = editMap ? computeTileEditHash(key, editMap) : '';
    const patched = editMap
      ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, editMap)
      : { tile: rawTile, grid: rawGrid, hasEdits: false, sidewalkOverrides: new Map(), editedOsmIds: new Set<number>() };
    const with25d = this.applyActiveBuildingHeights25d(patched.tile, key);
    const tile = with25d.tile;
    const grid = patched.grid;

    const { grids: rawNeighbors, mask: neighborMask } = this.computeNeighborGrids(tile.ix, tile.iz);
    const neighbors = editMap ? this.applyEditsToNeighborGrids(tile.ix, tile.iz, rawNeighbors, manifest.tileSize) : rawNeighbors;
    const sourceHash =
      typeof this.streamer.getTileSourceHash === 'function'
        ? this.streamer.getTileSourceHash(key)
        : '';
    const heightsTag = with25d.cacheTag;
    const cacheKey = computeGeometryCacheKey(
      ring,
      key,
      sourceHash,
      GEOMETRY_GENERATOR_VERSION,
      neighborMask,
      this.roadMode,
      editHash,
      false,
      heightsTag
    );
    const useCache =
      allowCache &&
      !patched.hasEdits &&
      !with25d.applied &&
      Boolean(sourceHash) &&
      this.isCacheEligible(key);

    const record = {
      ring,
      requestId: null as number | null,
      neighborMask,
      cancelled: false,
      settled: false,
      cacheActive: useCache,
      cacheTimerId: null as ReturnType<typeof setTimeout> | null,
      slowWarned: false,
      forceReplace: bypassCache,
    };
    this.pendingAsyncBuilds.set(key, record);

    const pushReady = (bundle: SerializableTileBundle) => {
      if (this.disposed || record.cancelled || record.settled) return;
      record.settled = true;
      record.cacheActive = false;
      if (record.cacheTimerId !== null) {
        clearTimeout(record.cacheTimerId);
        record.cacheTimerId = null;
      }
      this.pendingAsyncBuilds.delete(key);
      const desired = this.desiredTileRings.get(key);
      if (desired !== ring) return;
      if (!record.forceReplace && this.tileRigs.get(key)?.ring === ring) return;
      if (!this.readyToUploadKeys.has(key)) {
        this.readyToUploadKeys.add(key);
        this.readyToUploadQueue.push({
          key,
          ring,
          bundle,
          neighborMask,
          priority,
          forceReplace: record.forceReplace,
        });
      }
    };

    // 1) ALWAYS dispatch to worker pool immediately — NEVER block on IndexedDB!
    const rawNeighborTiles = this.computeNeighborTiles(tile.ix, tile.iz);
    const neighborTiles = editMap
      ? this.applyEditsToNeighborTiles(tile.ix, tile.iz, rawNeighborTiles, manifest.tileSize)
      : rawNeighborTiles;
    const pool = this.geometryPool;
    const job = pool.enqueue({
      tileKey: key,
      ring,
      tile,
      grid,
      neighbors,
      neighborTiles,
      tileSize: manifest.tileSize,
      heightSpacing: manifest.heightSpacing,
      priority,
      roadMode: this.roadMode,
      hasLabEdits: patched.hasEdits,
      editedOsmIds: patched.editedOsmIds.size > 0 ? Array.from(patched.editedOsmIds) : undefined,
    });
    record.requestId = job.requestId;

    job.promise
      .then((result) => {
        if (this.disposed || record.cancelled || record.settled) return;
        this.workerGeometryMsTotal += result.buildMs;
        this.recordZoneTiming({
          key,
          ring,
          queueWaitMs: result.queueWaitMs,
          workerBuildMs: result.buildMs,
          bridgeExtraLoadMs: result.bridgeExtraLoadMs,
          finishedAtMs: this.nowMs(),
        });
        if (useCache) {
          this.geometryCacheMisses++;
          this.enqueueDeferredCacheWrite(key, cacheKey, result.bundle);
        }
        pushReady(result.bundle);
      })
      .catch(() => {
        if (!record.cancelled && !record.settled) {
          record.settled = true;
          record.cacheActive = false;
          this.pendingAsyncBuilds.delete(key);
        }
      });

    // 2) In parallel (ONLY for spawn-radius keys), race cache read + off-thread decode against 40 ms cap.
    //    If cache hits before worker completes, cancel worker and use cache bundle.
    if (useCache && this.geometryCache) {
      let timerDone = false;
      const timerId = setTimeout(() => {
        timerDone = true;
        record.cacheActive = false;
        record.cacheTimerId = null;
      }, this.cacheGetTimeoutMs);
      record.cacheTimerId = timerId;

      const cacheStore = this.geometryCache;
      void (async () => {
        try {
          const cachedPayload = await cacheStore.get(cacheKey);
          if (timerDone || this.disposed || record.cancelled || record.settled) return;
          if (!cachedPayload) return;
          const decoded = await pool.decodeCache(cachedPayload);
          if (timerDone || this.disposed || record.cancelled || record.settled) return;
          if (!decoded || decoded.ring !== ring) return;

          // Cache won the race! Cancel in-flight worker task and upload cached bundle.
          clearTimeout(timerId);
          record.cacheTimerId = null;
          record.cacheActive = false;
          if (record.requestId !== null) {
            pool.cancel(record.requestId);
          }
          this.geometryCacheHits++;
          pushReady(decoded);
        } catch {
          // Cache read/decode errors are silently ignored; worker build continues uninterrupted.
        } finally {
          clearTimeout(timerId);
          record.cacheTimerId = null;
          record.cacheActive = false;
        }
      })();
    }
  }

  /**
   * Synchronizes desired ring sets from TileStreamer, unloads evicted/out-of-ring rigs,
   * downgrades colliders cleanly when tiles leave the `near` ring, and queues needed builds.
   */
  syncFromStreamer(focusX?: number, focusZ?: number): void {
    if (this.disposed) return;
    if (typeof focusX === 'number' && typeof focusZ === 'number') {
      this.setFocusPosition(focusX, focusZ);
    }
    this.ensureGraphSynced();

    const nearKeys = this.streamer.getActiveNearKeys();
    const midKeys = this.streamer.getActiveMidKeys();
    const farKeys = this.streamer.getActiveFarKeys();

    this.desiredTileRings.clear();
    for (let i = 0; i < nearKeys.length; i++) {
      this.desiredTileRings.set(nearKeys[i], 'near');
    }
    for (let i = 0; i < midKeys.length; i++) {
      if (!this.desiredTileRings.has(midKeys[i])) {
        this.desiredTileRings.set(midKeys[i], 'mid');
      }
    }

    this.desiredSupertileRings.clear();
    for (let i = 0; i < farKeys.length; i++) {
      this.desiredSupertileRings.set(farKeys[i], 'far');
    }

    // 1. Unload tile rigs no longer in near/mid & cancel stale async jobs
    const tilesToUnload: string[] = [];
    this.tileRigs.forEach((rig, key) => {
      if (!this.desiredTileRings.has(key)) {
        tilesToUnload.push(key);
      }
    });
    for (let i = 0; i < tilesToUnload.length; i++) {
      this.cancelPendingAsyncBuild(tilesToUnload[i]);
      this.unloadTile(tilesToUnload[i]);
    }
    if (this.useAsyncTileBuilds) {
      const staleAsync: string[] = [];
      this.pendingAsyncBuilds.forEach((pending, key) => {
        if (this.desiredTileRings.get(key) !== pending.ring) staleAsync.push(key);
      });
      for (let i = 0; i < staleAsync.length; i++) {
        this.cancelPendingAsyncBuild(staleAsync[i]);
      }
      const staleUploads: string[] = [];
      for (let i = 0; i < this.readyToUploadQueue.length; i++) {
        const item = this.readyToUploadQueue[i];
        if (this.desiredTileRings.get(item.key) !== item.ring) staleUploads.push(item.key);
      }
      for (let i = 0; i < staleUploads.length; i++) {
        this.cancelPendingAsyncBuild(staleUploads[i]);
      }
    }

    // 2. Ensure desired near/mid tiles are built or upgraded/downgraded.
    //    Collect & sort by priority before enqueueing so the very first worker dispatches are the closest tiles.
    const toScheduleAsync: Array<{ key: string; ring: 'near' | 'mid'; priority: number }> = [];
    this.desiredTileRings.forEach((ring, key) => {
      if (ring === 'none') return;
      const existing = this.tileRigs.get(key);
      if (existing && existing.ring === ring) {
        if (ring === 'near') {
          this.ensureNearTileCardinalNeighbors(key, existing.ix, existing.iz);
        }
        return;
      }

      // Immediately remove colliders & exact surface index if downgrading from near -> mid
      if (existing && existing.ring === 'near' && ring === 'mid') {
        if (existing.hasColliders) {
          this.colliderIndex.removeTile(key);
          existing.hasColliders = false;
          existing.roadChunk = null;
          this.populationDirty = true;
        }
        if (existing.hasSurfaceIndex) {
          this.roadSurfaceManager.removeTile(key);
          existing.hasSurfaceIndex = false;
        }
      }

      if (this.streamer.getTile(key) && this.streamer.getHeightGrid(key)) {
        const prio = this.computeTilePriority(key, ring);
        if (this.useAsyncTileBuilds) {
          if (ring === 'near') {
            this.ensureNearTileCardinalNeighbors(key, ...parseGridKey(key));
          }
          toScheduleAsync.push({ key, ring, priority: prio });
        } else {
          this.enqueueJob({
            kind: 'tile',
            key,
            targetRing: ring,
            priority: prio,
          });
        }
      }
    });
    if (toScheduleAsync.length > 1) {
      toScheduleAsync.sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key));
    }
    for (let i = 0; i < toScheduleAsync.length; i++) {
      const entry = toScheduleAsync[i];
      this.scheduleAsyncTileBuild(entry.key, entry.ring, entry.priority);
    }

    // 3. Unload base/lod supertiles outside far ring
    const baseToUnload: string[] = [];
    this.baseRigs.forEach((_, key) => {
      if (!this.desiredSupertileRings.has(key)) baseToUnload.push(key);
    });
    for (let i = 0; i < baseToUnload.length; i++) {
      this.unloadBaseSupertile(baseToUnload[i]);
    }

    const lodToUnload: string[] = [];
    this.lodRigs.forEach((_, key) => {
      if (!this.desiredSupertileRings.has(key)) lodToUnload.push(key);
    });
    for (let i = 0; i < lodToUnload.length; i++) {
      this.unloadLodSupertile(lodToUnload[i]);
    }

    // 4. Queue ready base and cutout-masked LOD supertiles
    this.desiredSupertileRings.forEach((_, key) => {
      if (!this.baseRigs.has(key) && this.streamer.getBaseGrid(key)) {
        this.enqueueJob({ kind: 'base', key, priority: 2 });
      }
      if (!this.lodRigs.has(key) && this.streamer.getLodSupertile(key)) {
        this.enqueueJob({ kind: 'lod', key, priority: 3 });
      }
    });

    if (this.populationDirty) {
      this.rebuildNearRoadCaches();
    }

    this.checkStuckTiles();
  }

  /**
   * Uploads worker-built bundles and builds queued geometry rigs within the frame budget
   * (~1.8 ms/frame time-sliced across intra-tile upload steps by default; max 1 tile / 2 ms in sync fallback).
   */
  flushBuildQueue(
    maxTiles: number = DEFAULT_MAX_TILES_PER_FRAME,
    maxMs: number = this.useAsyncTileBuilds ? DEFAULT_UPLOAD_BUDGET_MS : DEFAULT_BUILD_BUDGET_MS
  ): number {
    if (
      this.disposed ||
      (this.buildQueue.length === 0 &&
        this.readyToUploadQueue.length === 0 &&
        this.activeStagedUpload === null)
    ) {
      this.lastBuildMs = 0;
      this.buildsThisFlush = 0;
      return 0;
    }

    const t0 = this.nowMs();
    let tilesBuilt = 0;
    let totalBuilt = 0;
    let stepsExecuted = 0;

    // 1. Advance time-sliced staged async tile uploads within maxMs budget
    while (tilesBuilt < maxTiles) {
      if (!this.activeStagedUpload) {
        if (this.readyToUploadQueue.length === 0) break;
        if (stepsExecuted > 0 && this.nowMs() - t0 >= maxMs) break;
        this.readyToUploadQueue.sort((a, b) => a.priority - b.priority);
        const ready = this.readyToUploadQueue.shift()!;
        this.readyToUploadKeys.delete(ready.key);
        const desired = this.desiredTileRings.get(ready.key);
        if (desired !== ready.ring) continue;
        if (!ready.forceReplace && this.tileRigs.get(ready.key)?.ring === ready.ring) continue;

        const staged = this.createStagedTileUpload(
          ready.key,
          ready.ring,
          ready.bundle,
          ready.neighborMask,
          ready.forceReplace
        );
        if (!staged) continue;
        this.activeStagedUpload = staged;
      }

      const staged = this.activeStagedUpload;
      if (this.desiredTileRings.get(staged.key) !== staged.ring) {
        this.cancelActiveStagedUpload();
        continue;
      }
      if (!staged.forceReplace && this.tileRigs.get(staged.key)?.ring === staged.ring) {
        this.cancelActiveStagedUpload();
        continue;
      }

      const upT0 = this.nowMs();
      while (staged.stepIdx < staged.steps.length) {
        if (stepsExecuted > 0 && this.nowMs() - t0 >= maxMs) break;
        staged.steps[staged.stepIdx++]();
        stepsExecuted++;
      }

      if (staged.stepIdx >= staged.steps.length) {
        if (stepsExecuted > 0 && this.nowMs() - t0 >= maxMs) {
          this.meshUploadMsTotal += this.nowMs() - upT0;
          break;
        }
        this.activeStagedUpload = null;
        const mounted = staged.finalize();
        stepsExecuted++;
        this.meshUploadMsTotal += this.nowMs() - upT0;
        if (mounted) {
          tilesBuilt++;
          totalBuilt++;
        }
      } else {
        this.meshUploadMsTotal += this.nowMs() - upT0;
        break;
      }
    }

    // 2. Process base / lod / terrainNormals (and sync tiles if workers disabled)
    if (this.buildQueue.length > 0) {
      if (this.buildQueue.length > 1) {
        this.buildQueue.sort((a, b) => a.priority - b.priority);
      }
      while (this.buildQueue.length > 0) {
        const next = this.buildQueue[0];
        if (next.kind === 'tile' && tilesBuilt >= maxTiles) break;
        if (stepsExecuted > 0 && this.nowMs() - t0 >= maxMs) break;

        const job = this.buildQueue.shift()!;
        this.queuedJobsByKey.delete(`${job.kind}:${job.key}`);

        if (job.kind === 'tile') {
          const ring = job.targetRing ?? this.desiredTileRings.get(job.key);
          if (ring === 'near' || ring === 'mid') {
            if (this.mountTile(job.key, ring)) {
              tilesBuilt++;
              totalBuilt++;
            }
          }
        } else if (job.kind === 'base') {
          if (!this.baseRigs.has(job.key) && this.mountBaseSupertile(job.key)) {
            totalBuilt++;
          }
        } else if (job.kind === 'lod') {
          if (!this.lodRigs.has(job.key) && this.mountLodSupertile(job.key)) {
            totalBuilt++;
          }
        } else if (job.kind === 'terrainNormals') {
          if (this.refreshTileTerrainNormals(job.key)) {
            totalBuilt++;
          }
        }
      }
    }

    if (this.populationDirty) {
      this.rebuildNearRoadCaches();
    }

    this.lastBuildMs = this.nowMs() - t0;
    this.buildsThisFlush = totalBuilt;
    return totalBuilt;
  }

  /**
   * Builds or rebuilds a single fine tile rig synchronously for the specified ring ('near' or 'mid').
   * Public so callers and leak tests can mount tiles deterministically.
   */
  mountTile(key: string, ring: 'near' | 'mid'): boolean {
    const manifest = this.streamer.getManifest();
    const rawTile = this.streamer.getTile(key);
    const rawGrid = this.streamer.getHeightGrid(key);
    if (!manifest || !rawTile || !rawGrid) return false;

    const editMap = this.editStore ? this.editStore.files : null;
    const patched = editMap
      ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, editMap)
      : { tile: rawTile, grid: rawGrid, hasEdits: false, sidewalkOverrides: new Map(), editedOsmIds: new Set<number>() };
    const tile = this.applyActiveBuildingHeights25d(patched.tile, key).tile;
    const grid = patched.grid;

    const { grids: rawNeighbors, mask: neighborMask } = this.computeNeighborGrids(tile.ix, tile.iz);
    const neighbors = editMap ? this.applyEditsToNeighborGrids(tile.ix, tile.iz, rawNeighbors, manifest.tileSize) : rawNeighbors;
    const rawNeighborTiles = this.computeNeighborTiles(tile.ix, tile.iz);
    const neighborTiles = editMap
      ? this.applyEditsToNeighborTiles(tile.ix, tile.iz, rawNeighborTiles, manifest.tileSize)
      : rawNeighborTiles;
    const globalGraph = this.streamer.getGraph();
    const bundle: SerializableTileBundle =
      ring === 'near'
        ? toSerializableNearBundle(
            buildTileNearGeometryBundle(
              tile,
              grid,
              manifest.tileSize,
              manifest.heightSpacing,
              neighbors,
              globalGraph,
              neighborTiles,
              undefined,
              this.roadMode,
              patched.hasEdits,
              false,
              patched.editedOsmIds.size > 0 ? patched.editedOsmIds : undefined
            )
          )
        : toSerializableMidBundle(
            buildTileMidGeometryBundle(
              tile,
              grid,
              manifest.tileSize,
              manifest.heightSpacing,
              neighbors,
              globalGraph,
              neighborTiles,
              undefined,
              this.roadMode,
              patched.hasEdits,
              patched.editedOsmIds.size > 0 ? patched.editedOsmIds : undefined
            )
          );
    return this.mountTileFromBundle(key, ring, bundle, neighborMask);
  }

  /**
   * Uploads a prebuilt (worker or IndexedDB cache) serializable tile bundle into Three.js meshes.
   * Performs zero geometry generation on the main thread.
   */
  mountTileFromBundle(
    key: string,
    ring: 'near' | 'mid',
    bundle: SerializableTileBundle,
    neighborMask: number
  ): boolean {
    const staged = this.createStagedTileUpload(key, ring, bundle, neighborMask, true);
    if (!staged) return false;
    while (staged.stepIdx < staged.steps.length) {
      staged.steps[staged.stepIdx++]();
    }
    return staged.finalize();
  }

  /**
   * Splits tile bundle upload into small independent CPU/GPU setup steps so
   * `flushBuildQueue` can spread uploads smoothly across frames within a 1-2 ms budget
   * and commit the finished tile atomically (no flickering or partial meshes).
   */
  private createStagedTileUpload(
    key: string,
    ring: 'near' | 'mid',
    bundle: SerializableTileBundle,
    neighborMask: number,
    forceReplace: boolean
  ): {
    key: string;
    ring: 'near' | 'mid';
    neighborMask: number;
    forceReplace: boolean;
    steps: Array<() => void>;
    stepIdx: number;
    finalize: () => boolean;
    disposePartial: () => void;
  } | null {
    const manifest = this.streamer.getManifest();
    const tile = this.streamer.getTile(key);
    if (!manifest || !tile) return null;

    const steps: Array<() => void> = [];
    const group = new THREE.Group();
    group.name = `aburra-tile-${key}-${ring}`;
    // Local vertices centered at tile origin avoid float precision jitter across the Valley
    group.position.set(tile.centerX, 0, tile.centerZ);
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const geometries: THREE.BufferGeometry[] = [];
    const instancedMeshes: THREE.InstancedMesh[] = [];
    const shadowCasters: THREE.Object3D[] = [];
    const furnitureShadowCasters: THREE.Object3D[] = [];
    const shadowReceivers: THREE.Object3D[] = [];
    const tileHalfExtentM = (this.streamer.getManifest()?.tileSize ?? 500) * 0.5;
    const initialFurnitureShadowsActive = shouldFurnitureCastShadow(
      tile.centerX,
      tile.centerZ,
      tileHalfExtentM,
      this.lastShadowFocusX,
      this.lastShadowFocusZ,
      this.lastShadowFrustumM,
      this.lastShadowsEnabled,
      this.lastAllowFurnitureShadows
    );
    const initialTileShadowsReceived =
      ring === 'near' &&
      shouldTileReceiveShadow(
        tile.centerX,
        tile.centerZ,
        tileHalfExtentM,
        this.lastShadowFocusX,
        this.lastShadowFocusZ,
        this.lastShadowFrustumM,
        this.lastShadowsEnabled
      );
    const detailMeshes: THREE.Object3D[] = [];
    const buildingDetailMeshes: THREE.Object3D[] = [];
    const furnitureMeshes: THREE.Object3D[] = [];
    const lampConeMeshes: THREE.Object3D[] = [];
    let tileTrees: TileTreeInput[] = [];
    let tileIsParkMask: Uint8Array | null = null;
    const tileStreetLamps: StreetLampPlacement[] = [];
    const knockableLamps: AburraKnockableLamp[] = [];
    const lampMeshesByVariant: TileRig['lampMeshesByVariant'] = {};
    let lampPoolMesh: THREE.Mesh | null = null;
    let lampPoolRanges: LampPoolVertexRange[] = [];
    const spriteMaterials: THREE.SpriteMaterial[] = [];
    const textures: THREE.Texture[] = [];
    const addMesh = (
      geomData: RawNonIndexedGeometryData | null,
      mat: THREE.Material,
      name: string,
      withLodWinAttr = false,
      renderOrder = 0,
      castShadow = false,
      receiveShadow = true,
      targetList?: THREE.Object3D[]
    ): void => {
      if (!geomData) return;
      const geom = this.trackGeometry(createNonIndexedBufferGeometry(geomData));
      if (withLodWinAttr) addZeroLodWinAttribute(geom);
      geometries.push(geom);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = name;
      mesh.renderOrder = renderOrder;
      mesh.castShadow = castShadow && this.lastShadowsEnabled;
      mesh.receiveShadow = receiveShadow && initialTileShadowsReceived;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      if (castShadow) {
        shadowCasters.push(mesh);
      }
      if (receiveShadow && ring === 'near') {
        shadowReceivers.push(mesh);
      }
      if (targetList) {
        targetList.push(mesh);
      }
    };

    const mountTileProps = (
      props: TilePropPlacements,
      includeStreetFurniture: boolean,
      lampPoolSurfaces?: LampPoolSurfaceSources
    ): void => {
      const pGeos = this.materials.props;
      if (!pGeos) return;

      if (props.trees.length > 0) {
        tileTrees = props.trees.slice();
        tileIsParkMask = computeIsParkMask(tileTrees, tile.green);
      }

      if (!includeStreetFurniture) return;

      if (props.streetLamps.length > 0 && this.materials.iron && this.materials.lampBulb) {
        const ironMat = this.materials.iron;
        const concreteMat = this.materials.concretePole ?? ironMat;
        const warmBulbMat = this.materials.lampBulb;
        const coolBulbMat = this.materials.lampBulbCool ?? warmBulbMat;
        const coneMat = this.materials.lampCone ?? null;
        const poolMat = this.materials.lampPool ?? null;
        const castFurnitureShadows = initialFurnitureShadowsActive;

        const buckets: Record<AburraLampVariant, TileOrientedPropInstance[]> = {
          avenue: [],
          cobra: [],
          utility: [],
          ornamental: [],
        };
        const bucketOrigIdx: Record<AburraLampVariant, number[]> = {
          avenue: [],
          cobra: [],
          utility: [],
          ornamental: [],
        };
        for (let i = 0; i < props.streetLamps.length; i++) {
          const lp = props.streetLamps[i];
          const v: AburraLampVariant = lp.lampVariant ?? 'cobra';
          buckets[v].push(lp);
          bucketOrigIdx[v].push(i);
        }

        const lampLightmap = this.materials.lampPoolLightmap ?? null;
        const usingLightmapPools = lampLightmap !== null;

        // Legacy fallback overlay pools are only built when no ground-projected lightmap is provided
        if (!usingLightmapPools && poolMat && lampPoolSurfaces) {
          const conformed = buildConformedLampPoolGeometryData(
            props.streetLamps,
            lampPoolSurfaces,
            manifest.tileSize
          );
          if (conformed && conformed.vertexCount > 0) {
            const poolGeom = this.trackGeometry(new THREE.BufferGeometry());
            poolGeom.setAttribute('position', new THREE.BufferAttribute(conformed.positions, 3));
            poolGeom.setAttribute('uv', new THREE.BufferAttribute(conformed.uvs, 2));
            poolGeom.setAttribute('aPoolOn', new THREE.BufferAttribute(conformed.poolOn, 1));
            poolGeom.setAttribute('aPoolLit', new THREE.BufferAttribute(conformed.poolLit, 1));
            poolGeom.computeBoundingSphere();
            geometries.push(poolGeom);

            const poolMesh = new THREE.Mesh(poolGeom, poolMat);
            poolMesh.name = 'street-lamp-pools';
            poolMesh.renderOrder = 1;
            poolMesh.castShadow = false;
            poolMesh.receiveShadow = false;
            poolMesh.matrixAutoUpdate = false;
            poolMesh.updateMatrix();
            group.add(poolMesh);
            furnitureMeshes.push(poolMesh);
            lampPoolMesh = poolMesh;
            lampPoolRanges = conformed.ranges;
          }
        }
        const usingConformedPools = lampPoolMesh !== null;

        const mountLampPool = (
          geo: THREE.BufferGeometry,
          items: ReadonlyArray<TileOrientedPropInstance>,
          meshName: string
        ): THREE.InstancedMesh | null => {
          if (usingLightmapPools || usingConformedPools || !poolMat || items.length === 0) return null;
          if (!geo.getAttribute('aPoolOn')) {
            const vCount = geo.attributes.position.count;
            geo.setAttribute('aPoolOn', new THREE.BufferAttribute(new Float32Array(vCount).fill(1), 1));
          }
          if (!geo.getAttribute('aPoolLit')) {
            const vCount = geo.attributes.position.count;
            geo.setAttribute('aPoolLit', new THREE.BufferAttribute(new Float32Array(vCount).fill(1), 1));
          }
          const poolInst = new THREE.InstancedMesh(geo, poolMat, items.length);
          poolInst.name = meshName;
          poolInst.renderOrder = 1;
          for (let pi = 0; pi < items.length; pi++) {
            const lp = items[pi];
            _lampPoolUp.set(-(lp.slopeX ?? 0), 1, -(lp.slopeZ ?? 0)).normalize();
            _lampPoolX.set(Math.cos(lp.rotY), 0, -Math.sin(lp.rotY));
            _lampPoolZ.crossVectors(_lampPoolX, _lampPoolUp).normalize();
            _lampPoolX.crossVectors(_lampPoolUp, _lampPoolZ).normalize();
            _lampPoolMat.makeBasis(_lampPoolX, _lampPoolUp, _lampPoolZ);
            _lampPoolMat.setPosition(lp.x, lp.y, lp.z);
            poolInst.setMatrixAt(pi, _lampPoolMat);
          }
          poolInst.instanceMatrix.needsUpdate = true;
          poolInst.computeBoundingSphere();
          poolInst.matrixAutoUpdate = false;
          poolInst.updateMatrix();
          group.add(poolInst);
          instancedMeshes.push(poolInst);
          furnitureMeshes.push(poolInst);
          return poolInst;
        };

        const mountVariantGroup = (
          variant: AburraLampVariant,
          poleGeo: THREE.BufferGeometry,
          poleMat: THREE.Material,
          bulbGeo: THREE.BufferGeometry,
          bulbMat: THREE.Material,
          coneGeo: THREE.BufferGeometry | null,
          poolSwGeo: THREE.BufferGeometry | null,
          poolFlatGeo: THREE.BufferGeometry,
          extraArmGeo?: THREE.BufferGeometry
        ): void => {
          const items = buckets[variant];
          const count = items.length;
          if (count === 0) return;

          const spec = ABURRA_LAMP_VARIANT_SPECS[variant];
          const lampsInst = new THREE.InstancedMesh(poleGeo, poleMat, count);
          const bulbsInst = new THREE.InstancedMesh(bulbGeo, bulbMat, count);
          lampsInst.name = `street-lamps-${variant}`;
          bulbsInst.name = `street-lamp-bulbs-${variant}`;

          const armInst = extraArmGeo ? new THREE.InstancedMesh(extraArmGeo, ironMat, count) : null;
          if (armInst) armInst.name = `street-lamps-${variant}-arm`;

          const conesInst = coneMat && coneGeo ? new THREE.InstancedMesh(coneGeo, coneMat, count) : null;
          if (conesInst) {
            conesInst.name = `street-lamp-cones-${variant}`;
            conesInst.renderOrder = 2;
          }

          const swItems: TileOrientedPropInstance[] = [];
          const flatItems: TileOrientedPropInstance[] = [];
          const txMatrices: THREE.Matrix4[] = [];
          const lightRoadClass =
            variant === 'avenue' ? 1 : variant === 'cobra' ? 2 : variant === 'utility' ? 3 : 5;

          for (let i = 0; i < count; i++) {
            const lp = items[i];
            _propDummy.position.set(lp.x, lp.y, lp.z);
            _propDummy.rotation.set(0, lp.rotY, 0);
            _propDummy.scale.set(1, 1, 1);
            _propDummy.updateMatrix();
            lampsInst.setMatrixAt(i, _propDummy.matrix);
            bulbsInst.setMatrixAt(i, _propDummy.matrix);
            if (armInst) armInst.setMatrixAt(i, _propDummy.matrix);
            if (conesInst) conesInst.setMatrixAt(i, _propDummy.matrix);

            let txIndex = -1;
            if (variant === 'utility' && hasUtilityTransformer(tile.centerX + lp.x, tile.centerZ + lp.z)) {
              txIndex = txMatrices.length;
              txMatrices.push(_propDummy.matrix.clone());
            }

            const poolIsSidewalk = Boolean(
              !usingLightmapPools && !usingConformedPools && poolSwGeo && lp.hasSidewalk
            );
            let poolIndex = -1;
            if (usingLightmapPools || usingConformedPools) {
              poolIndex = bucketOrigIdx[variant][i];
            } else if (poolIsSidewalk) {
              poolIndex = swItems.length;
              swItems.push(lp);
            } else {
              poolIndex = flatItems.length;
              flatItems.push(lp);
            }

            // Record world-space luminaire head & road target using exact variant spec
            const fx = Math.cos(lp.rotY);
            const fz = -Math.sin(lp.rotY);
            const wx = tile.centerX + lp.x;
            const wz = tile.centerZ + lp.z;
            const targetDrop = lp.hasSidewalk ? 0.06 : 0.02;
            const headX = wx + fx * spec.armReachM;
            const headY = lp.y + spec.lensHeightM;
            const headZ = wz + fz * spec.armReachM;
            const streetLampIdx = tileStreetLamps.length;
            tileStreetLamps.push({
              x: wx,
              y: lp.y,
              z: wz,
              rotY: lp.rotY,
              headX,
              headY,
              headZ,
              targetX: wx + fx * spec.targetReachM,
              targetY: lp.y - targetDrop,
              targetZ: wz + fz * spec.targetReachM,
              roadClass: lightRoadClass,
              side: 1,
            });
            knockableLamps.push({
              tileKey: key,
              streetLampIdx,
              variant,
              variantIndex: i,
              txIndex,
              poolIndex,
              poolIsSidewalk,
              localX: lp.x,
              localY: lp.y,
              localZ: lp.z,
              worldX: wx,
              worldY: lp.y,
              worldZ: wz,
              rotY: lp.rotY,
              headX,
              headY,
              headZ,
              state: 'intact',
              broken: false,
              fallAngleRad: 0,
              fallAngularVel: 0,
              fallDirX: 0,
              fallDirZ: 1,
              bumpCooldown: 0,
              needsMatrixSync: false,
            });
          }

          lampsInst.instanceMatrix.needsUpdate = true;
          bulbsInst.instanceMatrix.needsUpdate = true;
          lampsInst.computeBoundingSphere();
          bulbsInst.computeBoundingSphere();
          lampsInst.matrixAutoUpdate = false;
          lampsInst.updateMatrix();
          bulbsInst.matrixAutoUpdate = false;
          bulbsInst.updateMatrix();
          lampsInst.castShadow = castFurnitureShadows;
          // Thin cylindrical street-lamp poles gain no visible detail from PCF self-shadow reads
          lampsInst.receiveShadow = false;
          group.add(lampsInst, bulbsInst);
          instancedMeshes.push(lampsInst, bulbsInst);
          furnitureMeshes.push(lampsInst, bulbsInst);
          furnitureShadowCasters.push(lampsInst);

          if (armInst) {
            armInst.instanceMatrix.needsUpdate = true;
            armInst.computeBoundingSphere();
            armInst.matrixAutoUpdate = false;
            armInst.updateMatrix();
            // Thin overhead crossarm skips shadow pass to preserve GPU budget on 360p/720p
            armInst.castShadow = false;
            armInst.receiveShadow = false;
            group.add(armInst);
            instancedMeshes.push(armInst);
            furnitureMeshes.push(armInst);
          }

          let txInst: THREE.InstancedMesh | null = null;
          if (txMatrices.length > 0) {
            txInst = new THREE.InstancedMesh(pGeos.lampUtilityTxGeo, ironMat, txMatrices.length);
            txInst.name = 'street-lamps-utility-tx';
            for (let ti = 0; ti < txMatrices.length; ti++) {
              txInst.setMatrixAt(ti, txMatrices[ti]);
            }
            txInst.instanceMatrix.needsUpdate = true;
            txInst.computeBoundingSphere();
            txInst.matrixAutoUpdate = false;
            txInst.updateMatrix();
            // Overhead cylindrical transformer never casts shadows (keeps shadow budget tight)
            txInst.castShadow = false;
            txInst.receiveShadow = false;
            group.add(txInst);
            instancedMeshes.push(txInst);
            furnitureMeshes.push(txInst);
          }

          if (conesInst) {
            conesInst.instanceMatrix.needsUpdate = true;
            conesInst.computeBoundingSphere();
            conesInst.matrixAutoUpdate = false;
            conesInst.updateMatrix();
            group.add(conesInst);
            instancedMeshes.push(conesInst);
            lampConeMeshes.push(conesInst);
          }

          const poolSwInst = poolSwGeo
            ? mountLampPool(poolSwGeo, swItems, `street-lamp-pools-${variant}-sw`)
            : null;
          const poolFlatInst = mountLampPool(
            poolFlatGeo,
            flatItems,
            `street-lamp-pools-${variant}-flat`
          );

          lampMeshesByVariant[variant] = {
            poleInst: lampsInst,
            bulbInst: bulbsInst,
            armInst,
            txInst,
            coneInst: conesInst,
            poolSwInst,
            poolFlatInst,
          };
        };

        mountVariantGroup(
          'avenue',
          pGeos.lampAvenuePoleGeo,
          ironMat,
          pGeos.lampAvenueBulbGeo,
          coolBulbMat,
          pGeos.lampAvenueConeGeo,
          pGeos.lampAvenuePoolSidewalkGeo,
          pGeos.lampAvenuePoolFlatGeo
        );
        mountVariantGroup(
          'cobra',
          pGeos.lampPoleGeo,
          ironMat,
          pGeos.lampBulbGeo,
          warmBulbMat,
          pGeos.lampConeGeo,
          pGeos.lampPoolSidewalkGeo,
          pGeos.lampPoolFlatGeo
        );
        mountVariantGroup(
          'utility',
          pGeos.lampUtilityPoleGeo,
          concreteMat,
          pGeos.lampUtilityBulbGeo,
          warmBulbMat,
          pGeos.lampUtilityConeGeo,
          pGeos.lampUtilityPoolSidewalkGeo,
          pGeos.lampUtilityPoolFlatGeo,
          pGeos.lampUtilityArmGeo
        );
        mountVariantGroup(
          'ornamental',
          pGeos.lampOrnamentalPoleGeo,
          ironMat,
          pGeos.lampOrnamentalBulbGeo,
          warmBulbMat,
          null,
          null,
          pGeos.lampOrnamentalPoolGeo
        );
      }

      if (
        props.trafficSignals.length > 0 &&
        this.materials.iron &&
        this.materials.signalTrim &&
        this.materials.signalLens
      ) {
        const count = props.trafficSignals.length;
        const postsInst = new THREE.InstancedMesh(pGeos.sigPostIronGeo, this.materials.iron, count);
        const trimsInst = new THREE.InstancedMesh(pGeos.sigTrimGeo, this.materials.signalTrim, count);
        const lensesInst = new THREE.InstancedMesh(pGeos.sigLensGeo, this.materials.signalLens, count * 6);
        postsInst.name = 'traffic-signals';
        trimsInst.name = 'traffic-signal-trims';
        lensesInst.name = 'traffic-signal-lenses';
        for (let i = 0; i < count; i++) {
          const sg = props.trafficSignals[i];
          _propDummy.position.set(sg.x, sg.y, sg.z);
          _propDummy.rotation.set(0, sg.rotY, 0);
          _propDummy.scale.set(1, 1, 1);
          _propDummy.updateMatrix();
          _sigPostMat.copy(_propDummy.matrix);
          postsInst.setMatrixAt(i, _sigPostMat);
          trimsInst.setMatrixAt(i, _sigPostMat);

          let lIdx = i * 6;
          for (let li = 0; li < 3; li++) {
            const ly = 4.82 + _sigLensLocalYs[li];
            const col = _sigLensColors[li];
            _sigLensLocalMat.makeTranslation(-2.65, ly, 0.17);
            _sigLensWorldMat.multiplyMatrices(_sigPostMat, _sigLensLocalMat);
            lensesInst.setMatrixAt(lIdx, _sigLensWorldMat);
            lensesInst.setColorAt(lIdx, col);
            lIdx++;
            _sigLensLocalMat.makeTranslation(-2.65, ly, -0.17);
            _sigLensWorldMat.multiplyMatrices(_sigPostMat, _sigLensLocalMat);
            lensesInst.setMatrixAt(lIdx, _sigLensWorldMat);
            lensesInst.setColorAt(lIdx, col);
            lIdx++;
          }
        }
        postsInst.instanceMatrix.needsUpdate = true;
        trimsInst.instanceMatrix.needsUpdate = true;
        lensesInst.instanceMatrix.needsUpdate = true;
        if (lensesInst.instanceColor) lensesInst.instanceColor.needsUpdate = true;
        postsInst.computeBoundingSphere();
        trimsInst.computeBoundingSphere();
        lensesInst.computeBoundingSphere();
        postsInst.matrixAutoUpdate = false;
        postsInst.updateMatrix();
        trimsInst.matrixAutoUpdate = false;
        trimsInst.updateMatrix();
        lensesInst.matrixAutoUpdate = false;
        lensesInst.updateMatrix();
        postsInst.castShadow = initialFurnitureShadowsActive;
        // Thin traffic-signal poles & trims skip PCF shadow reads with no noticeable difference
        postsInst.receiveShadow = false;
        trimsInst.castShadow = initialFurnitureShadowsActive;
        trimsInst.receiveShadow = false;
        group.add(postsInst, trimsInst, lensesInst);
        instancedMeshes.push(postsInst, trimsInst, lensesInst);
        furnitureMeshes.push(postsInst, trimsInst, lensesInst);
        furnitureShadowCasters.push(postsInst, trimsInst);
      }
    };

    const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
    const plazaMat = this.materials.plazas ?? this.materials.green;
    const sidewalkMat = this.materials.sidewalks ?? this.materials.tunnelPortals;

    const gradedHeightsY: Float32Array = bundle.gradedHeightsY;
    let hasSurfaceIndex = false;
    let junctionDebug: JunctionDebugData | undefined;
    let plantaUnificadaDebug: PlantaUnificadaDebugData | undefined;
    let junctionSummaries: DiagnosticJunctionSummary[] | undefined;
    let bridgeGroupInfoByOsmId: Record<number, BridgeGroupInfo> | undefined;
    let solvedRoadProfilesByOsmId: Record<number, number[][]> | undefined;
    let absorbedFootpathOsmIds: number[] | undefined;
    let tunnelDiagnostics: TileTunnelDiagnostics | undefined;

    let terrainGeom: THREE.BufferGeometry | null = null;
    let terrainMesh: THREE.Mesh | null = null;
    let midOpaqueMesh: THREE.Mesh | null = null;
    let midOpaqueSurfaceVertCount = 0;
    let midOpaqueTotalVertCount = 0;
    steps.push(() => {
      terrainGeom = this.trackGeometry(createIndexedBufferGeometry(bundle.terrain));
      geometries.push(terrainGeom);
      const terrainMat =
        ring === 'mid'
          ? (this.materials.midTerrain ?? this.materials.baseTerrain)
          : this.materials.terrain;
      terrainMesh = new THREE.Mesh(terrainGeom, terrainMat);
      terrainMesh.name = 'terrain';
      terrainMesh.renderOrder = -1;
      terrainMesh.receiveShadow = initialTileShadowsReceived;
      terrainMesh.castShadow = false;
      terrainMesh.matrixAutoUpdate = false;
      terrainMesh.updateMatrix();
      group.add(terrainMesh);
      if (ring === 'near') {
        shadowReceivers.push(terrainMesh);
      }
    });

    if (ring === 'near' && bundle.ring === 'near') {
      const nearBundle = bundle;
      junctionDebug = nearBundle.junctionDebug ?? undefined;
      plantaUnificadaDebug = nearBundle.plantaUnificadaDebug ?? undefined;
      if (nearBundle.junctionSummaries && nearBundle.junctionSummaries.length > 0) {
        junctionSummaries = nearBundle.junctionSummaries.map((j) => ({
          id: j.id,
          tileKey: key,
          centerX: tile.centerX + j.centerX,
          centerZ: tile.centerZ + j.centerZ,
          surfaceY: j.surfaceY,
          legCount: j.legCount,
          corners: j.corners.map((c) => ({
            ...c,
            midX: tile.centerX + c.midX,
            midZ: tile.centerZ + c.midZ,
          })),
        }));
      }
      bridgeGroupInfoByOsmId = nearBundle.bridgeGroupInfoByOsmId ?? undefined;
      solvedRoadProfilesByOsmId = nearBundle.solvedRoadProfilesByOsmId ?? undefined;
      absorbedFootpathOsmIds = nearBundle.absorbedFootpathOsmIds ?? undefined;
      tunnelDiagnostics = nearBundle.tunnelDiagnostics ?? undefined;

      steps.push(() => addMesh(nearBundle.green, this.materials.green, 'green', false, 0, false, true));
      steps.push(() => addMesh(nearBundle.plazas, plazaMat, 'plazas', false, 1, false, true));
      steps.push(() => addMesh(nearBundle.footpaths ?? null, plazaMat, 'footpaths', false, 1, false, true));
      steps.push(() => addMesh(nearBundle.roads, this.materials.roads, 'roads', false, 2, false, true));
      steps.push(() =>
        addMesh(
          nearBundle.unpavedRoads ?? null,
          this.materials.unpavedRoads ?? this.materials.plazas ?? this.materials.bridges,
          'unpaved-roads',
          false,
          2,
          false,
          true
        )
      );
      steps.push(() =>
        addMesh(
          nearBundle.intersections ?? null,
          this.materials.intersections ?? this.materials.bridges,
          'intersections',
          false,
          2,
          false,
          true
        )
      );
      steps.push(() =>
        addMesh(
          nearBundle.roadMarkings ?? null,
          this.materials.roadMarkings ?? this.materials.tunnelPortals,
          'road-markings',
          false,
          3,
          false,
          true
        )
      );
      steps.push(() => addMesh(nearBundle.sidewalks, sidewalkMat, 'sidewalks', false, 3, false, true));
      steps.push(() => addMesh(nearBundle.bridges, this.materials.bridges, 'bridges', false, 3, true, true));
      steps.push(() => addMesh(nearBundle.tunnelPortals, this.materials.tunnelPortals, 'tunnel-portals', false, 4, true, true));
      steps.push(() =>
        addMesh(
          nearBundle.retainingWalls ?? null,
          this.materials.retainingWalls ?? this.materials.tunnelPortals,
          'retaining-walls',
          false,
          4,
          true,
          true
        )
      );
      steps.push(() => addMesh(nearBundle.water, this.materials.water, 'water', false, 1, false, false));
      steps.push(() => addMesh(nearBundle.rail, this.materials.rail, 'rail', false, 2, true, true));
      steps.push(() => addMesh(nearBundle.metroStationPlatforms, this.materials.rail, 'metro-stations', false, 3, true, true));
      if (nearBundle.metroStations.length > 0) {
        steps.push(() => mountMetroStationLabels(nearBundle.metroStations, group, spriteMaterials, textures));
      }
      steps.push(() => addMesh(nearBundle.walls, this.materials.walls, 'buildings-walls', false, 0, true, true));
      steps.push(() => addMesh(nearBundle.trim, this.materials.trim, 'buildings-trim', false, 0, false, false, buildingDetailMeshes));
      steps.push(() => addMesh(nearBundle.roofs, this.materials.roofs, 'buildings-roofs', false, 0, true, true));
      steps.push(() => addMesh(nearBundle.windows, this.materials.windows, 'buildings-windows', false, 0, false, false, buildingDetailMeshes));
      steps.push(() =>
        mountTileProps(nearBundle.props, true, {
          roads: nearBundle.roads,
          intersections: nearBundle.intersections,
          bridges: nearBundle.bridges,
          sidewalks: nearBundle.sidewalks,
          plazas: nearBundle.plazas,
          footpaths: nearBundle.footpaths,
          green: nearBundle.green,
          terrain: nearBundle.terrain,
        })
      );
    } else if (bundle.ring === 'mid') {
      const midBundle = bundle;
      const midOpaqueMat = this.materials.midOpaque;
      if (midOpaqueMat) {
        steps.push(() => {
          const surfaceLayers: MidMergeLayer[] = [
            { data: midBundle.green, tintR: MID_TINT_GREEN[0], tintG: MID_TINT_GREEN[1], tintB: MID_TINT_GREEN[2] },
            { data: midBundle.plazas, tintR: MID_TINT_PLAZAS[0], tintG: MID_TINT_PLAZAS[1], tintB: MID_TINT_PLAZAS[2] },
            { data: midBundle.roads, tintR: MID_TINT_ROADS[0], tintG: MID_TINT_ROADS[1], tintB: MID_TINT_ROADS[2] },
            { data: midBundle.unpavedRoads ?? null, tintR: MID_TINT_UNPAVED[0], tintG: MID_TINT_UNPAVED[1], tintB: MID_TINT_UNPAVED[2] },
            {
              data: midBundle.intersections,
              tintR: MID_TINT_ASPHALT_PLAIN[0],
              tintG: MID_TINT_ASPHALT_PLAIN[1],
              tintB: MID_TINT_ASPHALT_PLAIN[2],
            },
            {
              data: midBundle.bridges,
              tintR: MID_TINT_ASPHALT_PLAIN[0],
              tintG: MID_TINT_ASPHALT_PLAIN[1],
              tintB: MID_TINT_ASPHALT_PLAIN[2],
            },
            {
              data: midBundle.water,
              tintR: MID_TINT_WATER[0],
              tintG: MID_TINT_WATER[1],
              tintB: MID_TINT_WATER[2],
              useSourceColors: false,
            },
            { data: midBundle.rail, tintR: MID_TINT_RAIL[0], tintG: MID_TINT_RAIL[1], tintB: MID_TINT_RAIL[2] },
          ];
          let surfaceVerts = 0;
          for (let i = 0; i < surfaceLayers.length; i++) {
            const d = surfaceLayers[i].data;
            if (d && d.positions.length > 0) {
              surfaceVerts += Math.floor(d.positions.length / 3);
            }
          }
          const merged = buildMergedMidGeometry([
            ...surfaceLayers,
            {
              data: midBundle.buildingsSimple,
              tintR: MID_TINT_BUILDINGS[0],
              tintG: MID_TINT_BUILDINGS[1],
              tintB: MID_TINT_BUILDINGS[2],
            },
          ]);
          if (merged) {
            const geom = this.trackGeometry(merged.geometry);
            geometries.push(geom);
            midOpaqueSurfaceVertCount = surfaceVerts;
            midOpaqueTotalVertCount = merged.totalVerts;
            if (!this.labBuildingsVisible) {
              geom.setDrawRange(0, surfaceVerts);
            }
            const mesh = new THREE.Mesh(geom, midOpaqueMat);
            mesh.name = 'mid-opaque';
            mesh.renderOrder = 2;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.matrixAutoUpdate = false;
            mesh.updateMatrix();
            group.add(mesh);
            midOpaqueMesh = mesh;
          }
        });
        steps.push(() => {
          const detailMerged = buildMergedMidGeometry([
            { data: midBundle.footpaths, tintR: MID_TINT_PLAZAS[0], tintG: MID_TINT_PLAZAS[1], tintB: MID_TINT_PLAZAS[2] },
            {
              data: midBundle.roadMarkings,
              tintR: MID_TINT_MARKINGS[0],
              tintG: MID_TINT_MARKINGS[1],
              tintB: MID_TINT_MARKINGS[2],
            },
            {
              data: midBundle.sidewalks,
              tintR: MID_TINT_SIDEWALKS[0],
              tintG: MID_TINT_SIDEWALKS[1],
              tintB: MID_TINT_SIDEWALKS[2],
            },
            {
              data: midBundle.retainingWalls,
              tintR: MID_TINT_RETAINING[0],
              tintG: MID_TINT_RETAINING[1],
              tintB: MID_TINT_RETAINING[2],
            },
          ]);
          if (detailMerged) {
            const geom = this.trackGeometry(detailMerged.geometry);
            geometries.push(geom);
            const mesh = new THREE.Mesh(geom, midOpaqueMat);
            mesh.name = 'mid-detail';
            mesh.renderOrder = 3;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.matrixAutoUpdate = false;
            mesh.updateMatrix();
            group.add(mesh);
            detailMeshes.push(mesh);
          }
        });
      } else {
        const midGreenMat = this.materials.midGreen ?? this.materials.green;
        const midPlazaMat = this.materials.midPlazas ?? plazaMat;
        const midSidewalkMat = this.materials.midSidewalks ?? sidewalkMat;
        const midRoadsMat = this.materials.midRoads ?? this.materials.roads;
        const midIntersectionsMat =
          this.materials.midIntersections ?? this.materials.intersections ?? this.materials.bridges;
        const midRoadMarkingsMat =
          this.materials.midRoadMarkings ?? this.materials.roadMarkings ?? this.materials.tunnelPortals;
        const midBridgesMat = this.materials.midBridges ?? this.materials.bridges;
        const midRetainingWallsMat =
          this.materials.midRetainingWalls ?? this.materials.retainingWalls ?? this.materials.tunnelPortals;
        const midWaterMat = this.materials.midWater ?? this.materials.water;
        const midRailMat = this.materials.midRail ?? this.materials.rail;
        const midBuildingsSimpleMat = this.materials.midBuildingsSimple ?? this.materials.buildingsSimple;

        steps.push(() => addMesh(midBundle.green, midGreenMat, 'green', false, 0, false, false));
        steps.push(() => addMesh(midBundle.plazas, midPlazaMat, 'plazas', false, 1, false, false));
        steps.push(() => addMesh(midBundle.footpaths ?? null, midPlazaMat, 'footpaths', false, 1, false, false, detailMeshes));
        steps.push(() => addMesh(midBundle.roads, midRoadsMat, 'roads', false, 2, false, false));
        steps.push(() =>
          addMesh(
            midBundle.intersections ?? null,
            midIntersectionsMat,
            'intersections',
            false,
            2,
            false,
            false
          )
        );
        steps.push(() =>
          addMesh(
            midBundle.roadMarkings ?? null,
            midRoadMarkingsMat,
            'road-markings',
            false,
            3,
            false,
            false,
            detailMeshes
          )
        );
        steps.push(() => addMesh(midBundle.sidewalks, midSidewalkMat, 'sidewalks', false, 3, false, false, detailMeshes));
        steps.push(() => addMesh(midBundle.bridges, midBridgesMat, 'bridges', false, 3, false, false));
        steps.push(() =>
          addMesh(
            midBundle.retainingWalls ?? null,
            midRetainingWallsMat,
            'retaining-walls',
            false,
            4,
            false,
            false,
            detailMeshes
          )
        );
        steps.push(() => addMesh(midBundle.water, midWaterMat, 'water', false, 1, false, false));
        steps.push(() => addMesh(midBundle.rail, midRailMat, 'rail', false, 2, false, false));
        steps.push(() =>
          addMesh(
            midBundle.buildingsSimple,
            midBuildingsSimpleMat,
            'buildings-simple',
            !this.materials.midBuildingsSimple,
            0,
            false,
            false
          )
        );
      }
      steps.push(() => mountTileProps(midBundle.props, false));
    }

    // Mount continuously waving rooftop flags on Edificio Coltejer (active in both near & mid rings)
    let hasColtejerFlags = false;
    steps.push(() => {
      for (let i = 0; i < tile.buildings.length; i++) {
        const b = tile.buildings[i];
        if (b.osmId !== EDIFICIO_COLTEJER_OSM_ID) continue;
        const samplesPerSide = Math.round(Math.sqrt(gradedHeightsY.length));
        const flagGrid =
          samplesPerSide * samplesPerSide === gradedHeightsY.length && samplesPerSide >= 2
            ? {
                heightsDm: new Int16Array(0),
                heightsY: gradedHeightsY,
                samplesPerSide,
                heightBase: manifest.heightBase,
                minGameY: 0,
                maxGameY: 0,
              }
            : undefined;
        const flagAnchors = resolveColtejerFlagAnchors(b, flagGrid, manifest.tileSize);
        if (flagAnchors.length > 0) {
          if (!this.coltejerFlagMaterial) {
            this.coltejerFlagMaterial = new THREE.MeshStandardMaterial({
              vertexColors: true,
              roughness: 0.72,
              metalness: 0.04,
              flatShading: true,
            });
          }
          const { mesh: flagMesh, geometry: flagGeom } = createAnimatedColtejerFlagsMesh(
            flagAnchors,
            this.coltejerFlagMaterial
          );
          geometries.push(flagGeom);
          group.add(flagMesh);
          hasColtejerFlags = true;
        }
        break;
      }
    });

    // Precompute near-ring CPU physics & routing tables off the commit frame
    let precomputedSurfaceIndex: ReturnType<typeof deserializeSurfaceIndex> | null = null;
    let precomputedColliders: ReturnType<typeof buildTileStaticColliders> | null = null;
    let precomputedRoadChunk: TileRoadGraphChunk | null = null;
    let precomputedCatedralFrame: ReturnType<typeof resolveCatedralLasMercedesFrame> | null = null;
    let precomputedParqueFrame: ReturnType<typeof resolveParquePrincipalWalkableFrame> | null = null;
    if (ring === 'near') {
      steps.push(() => {
        if (bundle.ring === 'near') {
          precomputedSurfaceIndex = deserializeSurfaceIndex(bundle.surfaceIndex);
        }
        const retainingWallSegments =
          bundle.ring === 'near' ? bundle.retainingWallSegments : undefined;
        const samplesPerSide = Math.round(Math.sqrt(gradedHeightsY.length));
        const gradedGrid =
          samplesPerSide * samplesPerSide === gradedHeightsY.length && samplesPerSide >= 2
            ? {
                heightsDm: new Int16Array(0),
                heightsY: gradedHeightsY,
                samplesPerSide,
                heightBase: manifest.heightBase,
                minGameY: 0,
                maxGameY: 0,
              }
            : this.streamer.getHeightGrid(key) ?? undefined;
        precomputedColliders = buildTileStaticColliders(
          tile,
          retainingWallSegments,
          gradedGrid,
          manifest.tileSize
        );
        const catBldg = tile.buildings.find((b) => b.osmId === CATEDRAL_LAS_MERCEDES_OSM_ID);
        if (catBldg) {
          precomputedCatedralFrame = resolveCatedralLasMercedesFrame(
            catBldg,
            this.streamer.getHeightGrid(key) ?? undefined,
            manifest.tileSize
          );
        }
        const parqueBldg = tile.buildings.find((b) => b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID);
        if (parqueBldg) {
          precomputedParqueFrame = resolveParquePrincipalWalkableFrame(
            parqueBldg,
            gradedGrid,
            manifest.tileSize,
            tile.centerX,
            tile.centerZ
          );
        }
        precomputedRoadChunk = buildTileRoadSegments(tile, manifest.origin);
      });
    }

    const disposePartial = (): void => {
      group.clear();
      for (let i = 0; i < geometries.length; i++) {
        this.disposeGeometry(geometries[i]);
      }
      geometries.length = 0;
      for (let i = 0; i < instancedMeshes.length; i++) {
        instancedMeshes[i].dispose();
      }
      instancedMeshes.length = 0;
      for (let i = 0; i < spriteMaterials.length; i++) {
        spriteMaterials[i].dispose();
      }
      spriteMaterials.length = 0;
      for (let i = 0; i < textures.length; i++) {
        textures[i].dispose();
      }
      textures.length = 0;
      shadowCasters.length = 0;
      furnitureShadowCasters.length = 0;
      shadowReceivers.length = 0;
      detailMeshes.length = 0;
      buildingDetailMeshes.length = 0;
      furnitureMeshes.length = 0;
      lampConeMeshes.length = 0;
      knockableLamps.length = 0;
      tileStreetLamps.length = 0;
    };

    const finalize = (): boolean => {
      if (this.disposed || !terrainMesh || !terrainGeom) {
        disposePartial();
        return false;
      }

      // Swap out any previous live rig atomically only once every staged mesh is ready
      if (this.tileRigs.has(key)) {
        this.unloadTile(key);
      }

      this.rootGroup.add(group);
      // Static tile subtree: freeze matrixWorld traversal (instanced lamp updates only edit instanceMatrix).
      group.updateMatrixWorld(true);
      group.matrixWorldAutoUpdate = false;
      const boundingSphere = computeGroupWorldBoundingSphere(
        group,
        new THREE.Sphere(),
        hasColtejerFlags ? 12 : knockableLamps.length > 0 ? 8 : 0
      );

      let hasColliders = false;
      let roadChunk: TileRoadGraphChunk | null = null;
      if (ring === 'near') {
        if (precomputedSurfaceIndex) {
          this.roadSurfaceManager.insertTile(precomputedSurfaceIndex);
          hasSurfaceIndex = true;
        }
        if (precomputedColliders) {
          this.colliderIndex.insertTile(key, precomputedColliders);
          hasColliders = true;
        }
        if (precomputedCatedralFrame) {
          setAburraCatedralLayoutFrame({
            ...precomputedCatedralFrame,
            ox: tile.centerX + precomputedCatedralFrame.ox,
            oz: tile.centerZ + precomputedCatedralFrame.oz,
          });
        }
        if (precomputedParqueFrame) {
          setAburraParquePrincipalFrame(precomputedParqueFrame);
        }
        if (precomputedRoadChunk) {
          roadChunk = precomputedRoadChunk;
          this.populationDirty = true;
        }
      }

      if (ring === 'near' && this.materials.lampPoolLightmap && tileStreetLamps.length > 0) {
        this.materials.lampPoolLightmap.setTileLamps(key, tile.centerX, tile.centerZ, bundle.props.streetLamps);
      }

      const terrainSampleStep =
        ring === 'near' ? TERRAIN_NEAR_SAMPLE_STEP : TERRAIN_MID_SAMPLE_STEP;

      const tileGrassMask = buildTileGrassMask(
        tile,
        this.streamer.getManifest()?.tileSize ?? 500
      );
      const rig: TileRig = {
        key,
        ix: tile.ix,
        iz: tile.iz,
        ring,
        terrainSampleStep,
        group,
        terrainMesh,
        terrainGeom,
        geometries,
        instancedMeshes,
        spriteMaterials,
        textures,
        neighborMask,
        hasUrban,
        hasColliders,
        hasSurfaceIndex,
        gradedHeightsY,
        roadChunk,
        centerX: tile.centerX,
        centerZ: tile.centerZ,
        trees: tileTrees,
        isParkMask: tileIsParkMask,
        grassMask: tileGrassMask,
        shadowCasters,
        furnitureShadowCasters,
        shadowReceivers,
        detailMeshes,
        buildingDetailMeshes,
        furnitureMeshes,
        lampConeMeshes,
        midOpaqueMesh,
        midOpaqueSurfaceVertCount,
        midOpaqueTotalVertCount,
        detailVisible: true,
        buildingDetailVisible: true,
        furnitureVisible: true,
        lampConesVisible: true,
        shadowsActive: this.lastShadowsEnabled,
        furnitureShadowsActive: initialFurnitureShadowsActive,
        shadowsReceivedActive: initialTileShadowsReceived,
        boundingSphere,
        streetLamps: tileStreetLamps,
        knockableLamps,
        lampPoolMesh,
        lampPoolRanges,
        lampMeshesByVariant,
        junctionDebug,
        plantaUnificadaDebug,
        junctionSummaries,
        bridgeGroupInfoByOsmId,
        solvedRoadProfilesByOsmId,
        absorbedFootpathOsmIds,
        tunnelDiagnostics,
      };
      if (this.showJunctions && junctionDebug) {
        this.attachJunctionDebug(rig);
      }
      if (this.showPlantaUnificada && plantaUnificadaDebug) {
        this.attachPlantaUnificadaDebug(rig);
      }
      this.tileRigs.set(key, rig);
      if (this.treeSystem && tileTrees.length > 0) {
        this.treeSystem.registerTile(key, tile.centerX, tile.centerZ, tileTrees, tileIsParkMask);
      }
      if (this.grassSystem) {
        this.grassSystem.registerTile({
          key,
          centerX: tile.centerX,
          centerZ: tile.centerZ,
          tileSizeM: tileGrassMask.tileSizeM,
          heightBase: this.streamer.getManifest()?.heightBase ?? 1300,
          mask: tileGrassMask,
          gradedHeightsY,
        });
      }
      if (tileStreetLamps.length > 0) {
        this.streetLampCacheDirty = true;
        this.lampSpatialIndex.registerTile(key, knockableLamps);
      }
      this.shadowStateDirty = true;
      this.detailCullDirty = true;
      this.cachedPickTargets = null;
      this.applyLabVisibilityToRig(rig);
      this.tileDesiredSinceMs.delete(key);

      this.refreshBaseCutoutForTile(tile.ix, tile.iz);
      this.notifyNeighborsOfHeight(tile.ix, tile.iz);
      this.tileMountedListeners.forEach((cb) => cb(key));
      return true;
    };

    return {
      key,
      ring,
      neighborMask,
      forceReplace,
      steps,
      stepIdx: 0,
      finalize,
      disposePartial,
    };
  }

  /**
   * Unloads a fine tile rig, disposing all tile-owned BufferGeometries (NEVER shared materials),
   * removing its static colliders, and revealing the base supertile cell beneath it.
   */
  unloadTile(key: string): boolean {
    const rig = this.tileRigs.get(key);
    if (!rig) return false;

    this.tileRigs.delete(key);
    this.shadowStateDirty = true;
    this.detailCullDirty = true;
    this.cachedPickTargets = null;
    this.rootGroup.remove(rig.group);
    rig.group.clear();

    for (let i = 0; i < rig.geometries.length; i++) {
      this.disposeGeometry(rig.geometries[i]);
    }
    rig.geometries.length = 0;

    for (let i = 0; i < rig.instancedMeshes.length; i++) {
      rig.instancedMeshes[i].dispose();
    }
    rig.instancedMeshes.length = 0;

    for (let i = 0; i < rig.spriteMaterials.length; i++) {
      rig.spriteMaterials[i].dispose();
    }
    rig.spriteMaterials.length = 0;

    for (let i = 0; i < rig.textures.length; i++) {
      rig.textures[i].dispose();
    }
    rig.textures.length = 0;

    this.detachJunctionDebug(rig);
    this.detachPlantaUnificadaDebug(rig);
    this.detachInvariantOverlay(rig);
    if (this.invariantOverlayTileKey === key) {
      this.invariantOverlayTileKey = null;
      this.invariantOverlayCounts = {};
    }
    rig.shadowCasters.length = 0;
    rig.furnitureShadowCasters.length = 0;
    rig.shadowReceivers.length = 0;
    rig.detailMeshes.length = 0;
    rig.furnitureMeshes.length = 0;
    rig.lampConeMeshes.length = 0;
    this.lampSpatialIndex.removeTile(key);
    this.materials.lampPoolLightmap?.removeTileLamps(key);
    rig.knockableLamps.length = 0;
    rig.lampPoolMesh = null;
    rig.lampPoolRanges.length = 0;
    rig.lampMeshesByVariant = {};
    if (rig.streetLamps.length > 0) {
      rig.streetLamps.length = 0;
      this.streetLampCacheDirty = true;
    }
    rig.trees.length = 0;
    rig.isParkMask = null;
    rig.grassMask = null;
    if (this.treeSystem) {
      this.treeSystem.unregisterTile(key);
    }
    if (this.grassSystem) {
      this.grassSystem.unregisterTile(key);
    }

    if (rig.hasColliders) {
      this.colliderIndex.removeTile(key);
      if (key === '9_63') {
        setAburraCatedralLayoutFrame(null);
        setAburraParquePrincipalFrame(null);
      }
      rig.hasColliders = false;
      this.populationDirty = true;
    }

    if (rig.hasSurfaceIndex) {
      this.roadSurfaceManager.removeTile(key);
      rig.hasSurfaceIndex = false;
    }

    this.refreshBaseCutoutForTile(rig.ix, rig.iz);
    return true;
  }

  private refreshTileTerrainNormals(key: string): boolean {
    const rig = this.tileRigs.get(key);
    const manifest = this.streamer.getManifest();
    const grid = this.streamer.getHeightGrid(key);
    if (!rig || !manifest || !grid) return false;

    const { grids: neighbors, mask } = this.computeNeighborGrids(rig.ix, rig.iz);
    if (mask === rig.neighborMask) return false;
    if (rig.ring === 'near' && ((mask & ~rig.neighborMask) & NEIGHBOR_CARDINAL_MASK) !== 0) {
      return false;
    }

    const nextData = buildTileTerrainGeometryDataCore(
      grid,
      rig.gradedHeightsY,
      manifest.tileSize,
      manifest.heightSpacing,
      neighbors,
      rig.hasUrban,
      rig.terrainSampleStep
    );
    const nextGeom = this.trackGeometry(createIndexedBufferGeometry(nextData));
    const oldGeom = rig.terrainGeom;
    rig.terrainMesh.geometry = nextGeom;
    rig.terrainGeom = nextGeom;
    rig.neighborMask = mask;

    const listIdx = rig.geometries.indexOf(oldGeom);
    if (listIdx >= 0) {
      rig.geometries[listIdx] = nextGeom;
    } else {
      rig.geometries.push(nextGeom);
    }
    this.disposeGeometry(oldGeom);
    return true;
  }

  mountBaseSupertile(key: string): boolean {
    const baseIndex = this.streamer.getBaseIndex();
    const grid = this.streamer.getBaseGrid(key);
    if (!baseIndex || !grid) return false;

    if (this.baseRigs.has(key)) {
      this.unloadBaseSupertile(key);
    }

    const [sx, sz] = parseGridKey(key);
    const centerX = baseIndex.gridOriginXZ.minX + (sx + 0.5) * baseIndex.tileSize;
    const centerZ = baseIndex.gridOriginXZ.minZ + (sz + 0.5) * baseIndex.tileSize;

    const data = buildBaseSupertileGeometryData(grid, baseIndex.tileSize, baseIndex.spacing);
    const geometry = this.trackGeometry(createIndexedBufferGeometry(data));

    const mesh = new THREE.Mesh(geometry, this.materials.baseTerrain);
    mesh.name = `aburra-base-mesh-${key}`;
    // Distant base supertiles sit far outside the local shadow frustum (covered by near tiles).
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    const group = new THREE.Group();
    group.name = `aburra-base-${key}`;
    group.position.set(centerX, 0, centerZ);
    group.matrixAutoUpdate = false;
    group.updateMatrix();
    group.add(mesh);
    this.rootGroup.add(group);
    group.updateMatrixWorld(true);
    group.matrixWorldAutoUpdate = false;
    const boundingSphere = computeGroupWorldBoundingSphere(group, new THREE.Sphere());

    this.baseRigs.set(key, {
      key,
      sx,
      sz,
      group,
      mesh,
      data,
      geometry,
      hiddenMask16: 0,
      activeIndexCount: data.fullIndices.length,
      boundingSphere,
    });

    this.refreshBaseCutoutForSupertile(key);
    return true;
  }

  unloadBaseSupertile(key: string): boolean {
    const rig = this.baseRigs.get(key);
    if (!rig) return false;
    this.baseRigs.delete(key);
    this.rootGroup.remove(rig.group);
    rig.group.clear();
    this.disposeGeometry(rig.geometry);
    return true;
  }

  mountLodSupertile(key: string): boolean {
    const lod = this.streamer.getLodSupertile(key);
    if (!lod) return false;

    if (this.lodRigs.has(key)) {
      this.unloadLodSupertile(key);
    }

    const baseIndex = this.streamer.getBaseIndex();
    const supertileSizeM = baseIndex?.tileSize ?? 2000;
    const data = buildCutoutLodSupertileGeometryData(lod, supertileSizeM);
    if (!data) return false;

    const geometry = this.trackGeometry(createIndexedBufferGeometry(data));
    const mesh = new THREE.Mesh(geometry, this.materials.lodVolumes);
    mesh.name = `aburra-lod-mesh-${key}`;
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    const group = new THREE.Group();
    group.name = `aburra-lod-${key}`;
    group.position.set(lod.centerX, 0, lod.centerZ);
    group.matrixAutoUpdate = false;
    group.updateMatrix();
    group.add(mesh);
    this.rootGroup.add(group);
    group.updateMatrixWorld(true);
    group.matrixWorldAutoUpdate = false;
    const boundingSphere = computeGroupWorldBoundingSphere(group, new THREE.Sphere());

    this.lodRigs.set(key, {
      key,
      sx: lod.sx,
      sz: lod.sz,
      group,
      mesh,
      data,
      geometry,
      hiddenMask16: -1,
      activeIndexCount: data.fullIndices.length,
      boundingSphere,
    });

    this.refreshLodCutoutForSupertile(key);
    return true;
  }

  unloadLodSupertile(key: string): boolean {
    const rig = this.lodRigs.get(key);
    if (!rig) return false;
    this.lodRigs.delete(key);
    this.rootGroup.remove(rig.group);
    rig.group.clear();
    this.disposeGeometry(rig.geometry);
    return true;
  }

  private rebuildNearRoadCaches(): void {
    this.populationDirty = false;
    this.nearRoadSegmentsCache.length = 0;
    this.nearRoadNodesCache.length = 0;
    this.nearNodeGameYCache.clear();
    const seenNodes = new Set<string>();

    this.tileRigs.forEach((rig) => {
      if (rig.ring !== 'near' || !rig.roadChunk) return;
      const chunk = rig.roadChunk;
      for (let i = 0; i < chunk.segments.length; i++) {
        this.nearRoadSegmentsCache.push(chunk.segments[i]);
      }
      for (let i = 0; i < chunk.nodes.length; i++) {
        const n = chunk.nodes[i];
        if (!seenNodes.has(n.id)) {
          seenNodes.add(n.id);
          this.nearRoadNodesCache.push(n);
          const gy = chunk.nodeGameY.get(n.id);
          if (gy !== undefined) this.nearNodeGameYCache.set(n.id, gy);
        }
      }
    });

    if (this.syncPopulationSegments) {
      setDynamicDrivableSegments(this.nearRoadSegmentsCache);
      setDynamicSurfaceRoadSegments(this.nearRoadSegmentsCache);
    }
  }

  getNearRoadSegments(): ReadonlyArray<RoadSegment> {
    return this.nearRoadSegmentsCache;
  }

  getNearRoadNodes(): ReadonlyArray<RoadNode> {
    return this.nearRoadNodesCache;
  }

  getNodeGameY(nodeId: string): number | null {
    return this.nearNodeGameYCache.get(nodeId) ?? null;
  }

  getBaseHiddenMask(key: string): number {
    return this.baseRigs.get(key)?.hiddenMask16 ?? 0;
  }

  getBaseActiveIndexCount(key: string): number {
    return this.baseRigs.get(key)?.activeIndexCount ?? 0;
  }

  private attachJunctionDebug(rig: TileRig): void {
    const dbg = rig.junctionDebug;
    if (!dbg || rig.debugGroup) return;
    if (dbg.polygonLines.length === 0 && dbg.cutPointMarkers.length === 0) return;

    const dg = new THREE.Group();
    dg.name = 'junction-debug-wireframe';
    dg.renderOrder = 20;
    const geos: THREE.BufferGeometry[] = [];

    if (dbg.polygonLines.length > 0) {
      const geo = this.trackGeometry(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.BufferAttribute(dbg.polygonLines, 3));
      geos.push(geo);
      const lines = new THREE.LineSegments(geo, this.debugPolyMat);
      lines.name = 'junction-debug-polygons';
      lines.renderOrder = 20;
      dg.add(lines);
    }
    if (dbg.cutPointMarkers.length > 0) {
      const geo = this.trackGeometry(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.BufferAttribute(dbg.cutPointMarkers, 3));
      geos.push(geo);
      const lines = new THREE.LineSegments(geo, this.debugCutMat);
      lines.name = 'junction-debug-cuts';
      lines.renderOrder = 21;
      dg.add(lines);
    }

    rig.group.add(dg);
    dg.updateMatrixWorld(true);
    dg.matrixWorldAutoUpdate = false;
    rig.debugGroup = dg;
    rig.debugGeometries = geos;
  }

  private detachJunctionDebug(rig: TileRig): void {
    if (!rig.debugGroup) return;
    rig.group.remove(rig.debugGroup);
    rig.debugGroup.clear();
    rig.debugGroup = undefined;
    if (rig.debugGeometries) {
      for (let i = 0; i < rig.debugGeometries.length; i++) {
        this.disposeGeometry(rig.debugGeometries[i]);
      }
      rig.debugGeometries = undefined;
    }
  }

  /** Toggles the wireframe "Ver cruces" debug overlay for junction polygons and cut points. */
  setShowJunctions(show: boolean): void {
    if (this.showJunctions === show) return;
    this.showJunctions = show;
    this.tileRigs.forEach((rig) => {
      if (show) this.attachJunctionDebug(rig);
      else this.detachJunctionDebug(rig);
    });
  }

  getShowJunctions(): boolean {
    return this.showJunctions;
  }

  private attachPlantaUnificadaDebug(rig: TileRig): void {
    const dbg = rig.plantaUnificadaDebug;
    if (!dbg || rig.plantaGroup || dbg.layers.length === 0) return;

    const pg = new THREE.Group();
    pg.name = 'planta-unificada-debug';
    pg.renderOrder = 22;
    const geos: THREE.BufferGeometry[] = [];

    for (let i = 0; i < dbg.layers.length; i++) {
      const layer = dbg.layers[i];
      if (layer.lines.length === 0) continue;
      const geo = this.trackGeometry(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.BufferAttribute(layer.lines, 3));
      geos.push(geo);
      const mat =
        layer.kind === 'tunel'
          ? this.plantaTunnelMat
          : layer.kind === 'puente'
            ? layer.level >= 2
              ? this.plantaBridge2Mat
              : this.plantaBridge1Mat
            : this.plantaGroundMat;
      const lines = new THREE.LineSegments(geo, mat);
      lines.name = `planta-layer-${layer.key}`;
      lines.renderOrder = layer.kind === 'puente' ? 24 : layer.kind === 'tunel' ? 21 : 22;
      pg.add(lines);
    }

    if (geos.length === 0) return;
    rig.group.add(pg);
    pg.updateMatrixWorld(true);
    pg.matrixWorldAutoUpdate = false;
    rig.plantaGroup = pg;
    rig.plantaGeometries = geos;
  }

  private detachPlantaUnificadaDebug(rig: TileRig): void {
    if (!rig.plantaGroup) return;
    rig.group.remove(rig.plantaGroup);
    rig.plantaGroup.clear();
    rig.plantaGroup = undefined;
    if (rig.plantaGeometries) {
      for (let i = 0; i < rig.plantaGeometries.length; i++) {
        this.disposeGeometry(rig.plantaGeometries[i]);
      }
      rig.plantaGeometries = undefined;
    }
  }

  /** Toggles the per-layer unified road footprint outline overlay (experimental Paso 4A). */
  setShowPlantaUnificada(show: boolean): void {
    if (this.showPlantaUnificada === show) return;
    this.showPlantaUnificada = show;
    this.tileRigs.forEach((rig) => {
      if (show) this.attachPlantaUnificadaDebug(rig);
      else this.detachPlantaUnificadaDebug(rig);
    });
  }

  getShowPlantaUnificada(): boolean {
    return this.showPlantaUnificada;
  }

  private detachInvariantOverlay(rig: TileRig): void {
    if (!rig.invariantGroup) return;
    rig.group.remove(rig.invariantGroup);
    rig.invariantGroup.clear();
    rig.invariantGroup = undefined;
    if (rig.invariantGeometry) {
      this.disposeGeometry(rig.invariantGeometry);
      rig.invariantGeometry = undefined;
    }
  }

  private clearAllInvariantOverlays(): void {
    this.tileRigs.forEach((rig) => this.detachInvariantOverlay(rig));
    this.invariantOverlayTileKey = null;
    this.invariantOverlayCounts = {};
  }

  private resolveNearTileKeyAtWorld(worldX: number, worldZ: number): string | null {
    const manifest = this.streamer.getManifest();
    if (!manifest) return null;
    const half = manifest.tileSize * 0.5;
    let found: string | null = null;
    this.tileRigs.forEach((rig) => {
      if (rig.ring !== 'near') return;
      if (
        Math.abs(worldX - rig.centerX) <= half &&
        Math.abs(worldZ - rig.centerZ) <= half
      ) {
        found = rig.key;
      }
    });
    return found;
  }

  private buildInvariantOverlayForTile(key: string): void {
    const rig = this.tileRigs.get(key);
    const manifest = this.streamer.getManifest();
    const rawTile = this.streamer.getTile(key);
    const rawGrid = this.streamer.getHeightGrid(key);
    if (!rig || !manifest || !rawTile || !rawGrid || rig.ring !== 'near') return;

    const editMap = this.editStore ? this.editStore.files : null;
    const patched = editMap
      ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, editMap)
      : { tile: rawTile, grid: rawGrid, hasEdits: false, sidewalkOverrides: new Map(), editedOsmIds: new Set<number>() };
    const tile = patched.tile;
    const grid = patched.grid;

    this.clearAllInvariantOverlays();
    const { grids: rawNeighbors } = this.computeNeighborGrids(tile.ix, tile.iz);
    const neighbors = editMap ? this.applyEditsToNeighborGrids(tile.ix, tile.iz, rawNeighbors, manifest.tileSize) : rawNeighbors;
    const rawNeighborTiles = this.computeNeighborTiles(tile.ix, tile.iz);
    const neighborTiles = editMap
      ? this.applyEditsToNeighborTiles(tile.ix, tile.iz, rawNeighborTiles, manifest.tileSize)
      : rawNeighborTiles;
    const bundle = buildTileNearGeometryBundle(
      tile,
      grid,
      manifest.tileSize,
      manifest.heightSpacing,
      neighbors,
      this.streamer.getGraph(),
      neighborTiles,
      undefined,
      this.roadMode,
      patched.hasEdits,
      false,
      patched.editedOsmIds.size > 0 ? patched.editedOsmIds : undefined
    );
    const result = auditTileBundle(tile, grid, bundle, manifest.tileSize, manifest.heightSpacing, neighbors, {
      maxMarkers: 6000,
      captureTriangles: true,
    });
    const overlay = buildInvariantOverlayData(result);
    this.invariantOverlayTileKey = key;
    this.invariantOverlayCounts = overlay.countsByInvariant;
    if (overlay.positions.length === 0) return;

    const geo = this.trackGeometry(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(overlay.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(overlay.colors, 3));
    const mesh = new THREE.Mesh(geo, this.invariantOverlayMat);
    mesh.name = 'invariant-violations-overlay';
    mesh.renderOrder = 25;
    const og = new THREE.Group();
    og.name = 'invariant-debug-group';
    og.add(mesh);
    rig.group.add(og);
    og.updateMatrixWorld(true);
    og.matrixWorldAutoUpdate = false;
    rig.invariantGroup = og;
    rig.invariantGeometry = geo;
  }

  /** Toggles the "Colorear por invariante violado" overlay on the current near tile. */
  setShowInvariantColors(show: boolean, focusX?: number, focusZ?: number): void {
    this.showInvariantColors = show;
    if (!show) {
      this.clearAllInvariantOverlays();
      return;
    }
    if (focusX !== undefined && focusZ !== undefined) {
      const key = this.resolveNearTileKeyAtWorld(focusX, focusZ);
      if (key) this.buildInvariantOverlayForTile(key);
    }
  }

  updateInvariantOverlayFocus(focusX: number, focusZ: number): void {
    if (!this.showInvariantColors) return;
    const key = this.resolveNearTileKeyAtWorld(focusX, focusZ);
    if (key && key !== this.invariantOverlayTileKey) {
      this.buildInvariantOverlayForTile(key);
    }
  }

  getShowInvariantColors(): boolean {
    return this.showInvariantColors;
  }

  getInvariantOverlaySummary(): { tileKey: string | null; counts: Partial<Record<InvariantId, number>> } {
    return {
      tileKey: this.invariantOverlayTileKey,
      counts: { ...this.invariantOverlayCounts },
    };
  }

  /** Toggles between Phase 1 DTM (d_) and raw DSM (h_) and rebuilds mounted tiles. */
  setUseDtm(enabled: boolean, focusX?: number, focusZ?: number): void {
    const changed = this.streamer.setUseDtm(enabled);
    if (!changed) return;

    this.pendingAsyncBuilds.forEach((pending) => {
      pending.cancelled = true;
      if (pending.cacheTimerId !== null) {
        clearTimeout(pending.cacheTimerId);
        pending.cacheTimerId = null;
      }
      if (pending.requestId !== null) {
        this.geometryPool?.cancel(pending.requestId);
      }
    });
    this.pendingAsyncBuilds.clear();
    this.readyToUploadQueue.length = 0;
    this.readyToUploadKeys.clear();
    this.cancelActiveStagedUpload();

    for (let i = this.buildQueue.length - 1; i >= 0; i--) {
      const job = this.buildQueue[i];
      if (job.kind === 'tile') {
        this.queuedJobsByKey.delete(`${job.kind}:${job.key}`);
        this.buildQueue.splice(i, 1);
      }
    }

    const keys = Array.from(this.tileRigs.keys());
    for (let i = 0; i < keys.length; i++) {
      this.unloadTile(keys[i]);
    }
    this.clearAllInvariantOverlays();

    if (focusX !== undefined && focusZ !== undefined) {
      this.streamer.update(focusX, focusZ);
    }
    this.syncFromStreamer();
  }

  getUseDtm(): boolean {
    return this.streamer.getUseDtmFlag();
  }

  private resetAndRebuildAllTiles(focusX?: number, focusZ?: number): void {
    this.pendingAsyncBuilds.forEach((pending) => {
      pending.cancelled = true;
      if (pending.cacheTimerId !== null) {
        clearTimeout(pending.cacheTimerId);
        pending.cacheTimerId = null;
      }
      if (pending.requestId !== null) {
        this.geometryPool?.cancel(pending.requestId);
      }
    });
    this.pendingAsyncBuilds.clear();
    this.readyToUploadQueue.length = 0;
    this.readyToUploadKeys.clear();
    this.cancelActiveStagedUpload();

    for (let i = this.buildQueue.length - 1; i >= 0; i--) {
      const job = this.buildQueue[i];
      if (job.kind === 'tile') {
        this.queuedJobsByKey.delete(`${job.kind}:${job.key}`);
        this.buildQueue.splice(i, 1);
      }
    }

    const keys = Array.from(this.tileRigs.keys());
    for (let i = 0; i < keys.length; i++) {
      this.unloadTile(keys[i]);
    }
    this.clearAllInvariantOverlays();

    if (focusX !== undefined && focusZ !== undefined) {
      this.streamer.update(focusX, focusZ);
    }
    this.syncFromStreamer();
  }

  /** Sets road network generation mode and rebuilds tiles. */
  setRoadMode(mode: RoadNetworkMode, focusX?: number, focusZ?: number): void {
    if (this.roadMode === mode) return;
    this.roadMode = mode;
    this.resetAndRebuildAllTiles(focusX, focusZ);
  }

  getRoadMode(): RoadNetworkMode {
    return this.roadMode;
  }

  // ---------------------------------------------------------------------------
  // Modo Laboratorio: Edit Store, Targeted Rebuilds & View Toggles
  // ---------------------------------------------------------------------------

  private applyEditsToNeighborGrids(
    ix: number,
    iz: number,
    raw: NeighborHeightGrids,
    tileSizeM: number
  ): NeighborHeightGrids {
    if (!this.editStore || this.editStore.files.size === 0) return raw;
    const patchOne = (
      grid: DecodedHeightGrid | null | undefined,
      key: string
    ): DecodedHeightGrid | null | undefined => {
      if (!grid) return grid;
      const t = this.streamer.getTile(key);
      if (!t) return grid;
      return applyEditsToTileData(t, grid, tileSizeM, this.editStore!.files).grid;
    };
    return {
      north: patchOne(raw.north, `${ix}_${iz - 1}`),
      south: patchOne(raw.south, `${ix}_${iz + 1}`),
      west: patchOne(raw.west, `${ix - 1}_${iz}`),
      east: patchOne(raw.east, `${ix + 1}_${iz}`),
      nw: patchOne(raw.nw, `${ix - 1}_${iz - 1}`),
      ne: patchOne(raw.ne, `${ix + 1}_${iz - 1}`),
      sw: patchOne(raw.sw, `${ix - 1}_${iz + 1}`),
      se: patchOne(raw.se, `${ix + 1}_${iz + 1}`),
    };
  }

  private applyEditsToNeighborTiles(
    ix: number,
    iz: number,
    raw: {
      north?: TileData | null;
      south?: TileData | null;
      west?: TileData | null;
      east?: TileData | null;
      nw?: TileData | null;
      ne?: TileData | null;
      sw?: TileData | null;
      se?: TileData | null;
    },
    tileSizeM: number
  ) {
    if (!this.editStore || this.editStore.files.size === 0) return raw;
    const patchOne = (tile: TileData | null | undefined, key: string): TileData | null | undefined => {
      if (!tile) return tile;
      const g = this.streamer.getHeightGrid(key);
      if (!g) return tile;
      return applyEditsToTileData(tile, g, tileSizeM, this.editStore!.files).tile;
    };
    return {
      north: patchOne(raw.north, `${ix}_${iz - 1}`),
      south: patchOne(raw.south, `${ix}_${iz + 1}`),
      west: patchOne(raw.west, `${ix - 1}_${iz}`),
      east: patchOne(raw.east, `${ix + 1}_${iz}`),
      nw: patchOne(raw.nw, `${ix - 1}_${iz - 1}`),
      ne: patchOne(raw.ne, `${ix + 1}_${iz - 1}`),
      sw: patchOne(raw.sw, `${ix - 1}_${iz + 1}`),
      se: patchOne(raw.se, `${ix + 1}_${iz + 1}`),
    };
  }

  private applyLabVisibilityToRig(rig: TileRig): void {
    if (rig.midOpaqueMesh) {
      rig.midOpaqueMesh.geometry.setDrawRange(
        0,
        this.labBuildingsVisible ? rig.midOpaqueTotalVertCount : rig.midOpaqueSurfaceVertCount
      );
    }
    rig.group.traverse((obj) => {
      if (
        obj.name === 'buildings-walls' ||
        obj.name === 'buildings-trim' ||
        obj.name === 'buildings-roofs' ||
        obj.name === 'buildings-windows' ||
        obj.name === 'buildings-simple'
      ) {
        obj.visible = this.labBuildingsVisible;
      }
    });
  }

  setEditStore(store: TileEditStore | null): void {
    this.editStore = store;
  }

  getEditStore(): TileEditStore | null {
    return this.editStore;
  }

  setBuildingsVisible(visible: boolean): void {
    this.labBuildingsVisible = visible;
    this.tileRigs.forEach((rig) => this.applyLabVisibilityToRig(rig));
  }

  private applyActiveBuildingHeights25d(
    tile: TileData,
    key: string
  ): { tile: TileData; applied: boolean; cacheTag: string } {
    if (!this.use25DBuildingHeights) {
      const restored = restoreOsmBuildingHeightsForTile(tile);
      return {
        tile: restored.tile,
        applied: false,
        cacheTag: restored.restoredCount > 0 ? 'osm' : '',
      };
    }
    if (this.buildingHeights25d) {
      const res = applyBuildingHeights25dToTile(tile, this.buildingHeights25d, key);
      return { tile: res.tile, applied: res.appliedCount > 0, cacheTag: '' };
    }
    return { tile, applied: false, cacheTag: '' };
  }

  setBuildingHeights25dDataset(dataset: BuildingHeights25dDataset | null): void {
    this.buildingHeights25d = dataset;
  }

  getBuildingHeights25dDataset(): BuildingHeights25dDataset | null {
    return this.buildingHeights25d;
  }

  getUse25DBuildingHeights(): boolean {
    return this.use25DBuildingHeights;
  }

  /**
   * Default is ON (Google Open Buildings 2.5D heights are baked offline directly into map packs).
   * Lab Mode can toggle OFF to compare against preserved raw OSM heights stored inside each tile.
   */
  setUse25DBuildingHeights(enabled: boolean, activeTileKey?: string, rebuild = true): void {
    const changed = this.use25DBuildingHeights !== enabled;
    this.use25DBuildingHeights = enabled;
    if (!changed || !rebuild) return;
    const mountedKeys = Array.from(this.tileRigs.keys());
    if (mountedKeys.length > 0) {
      this.rebuildAffectedTiles(mountedKeys, {
        priorityKey: activeTileKey,
        useCache: enabled,
      });
    }
  }

  getBuildingsVisible(): boolean {
    return this.labBuildingsVisible;
  }

  setTreesVisible(visible: boolean): void {
    this.labTreesVisible = visible;
    if (this.treeSystem) {
      this.treeSystem.root.visible = visible;
    }
  }

  getTreesVisible(): boolean {
    return this.labTreesVisible;
  }

  onTileMounted(listener: (tileKey: string) => void): () => void {
    this.tileMountedListeners.add(listener);
    return () => {
      this.tileMountedListeners.delete(listener);
    };
  }

  /**
   * Rebuilds only the specified tiles seamlessly without unloading live geometry beforehand.
   * Tiles listed in `options.syncKeys` swap synchronously in the same frame for instant city-builder feedback;
   * remaining affected tiles rebuild asynchronously at high priority and replace atomically when ready.
   */
  rebuildAffectedTiles(
    tileKeys: ReadonlyArray<string>,
    options?: { syncKeys?: ReadonlyArray<string>; priorityKey?: string; useCache?: boolean }
  ): void {
    if (this.disposed || tileKeys.length === 0) return;
    const unique = new Set(tileKeys);
    const syncSet = new Set(options?.syncKeys ?? []);
    const priorityKey = options?.priorityKey ?? null;
    const allowCache = options?.useCache === true;

    unique.forEach((key) => {
      this.cancelPendingAsyncBuild(key);
      for (let i = this.buildQueue.length - 1; i >= 0; i--) {
        const job = this.buildQueue[i];
        if (job.kind === 'tile' && job.key === key) {
          this.queuedJobsByKey.delete(`${job.kind}:${job.key}`);
          this.buildQueue.splice(i, 1);
        }
      }
      const existing = this.tileRigs.get(key);
      if (!existing) return;
      const ring = existing.ring;
      // Keep the current live rig visible until replacement swaps in atomically inside mountTileFromBundle.
      if (syncSet.has(key) || !this.useAsyncTileBuilds || !this.geometryPool) {
        this.mountTile(key, ring);
      } else {
        const priority = key === priorityKey ? -1000 : -500;
        this.scheduleAsyncTileBuild(key, ring, priority, true, allowCache);
      }
    });
    if (this.showInvariantColors && this.invariantOverlayTileKey && unique.has(this.invariantOverlayTileKey)) {
      this.buildInvariantOverlayForTile(this.invariantOverlayTileKey);
    }
  }

  /** Runs the read-only road audit on a specific tile and displays its markers in 3D. */
  auditTileForLab(tileKey: string): { tileKey: string; counts: Partial<Record<InvariantId, number>>; total: number } {
    const rig = this.tileRigs.get(tileKey);
    if (!rig || rig.ring !== 'near') {
      return { tileKey, counts: {}, total: 0 };
    }
    this.showInvariantColors = true;
    this.buildInvariantOverlayForTile(tileKey);
    const counts = { ...this.invariantOverlayCounts };
    const total = Object.values(counts).reduce((acc, v) => acc + (v ?? 0), 0);
    return { tileKey, counts, total };
  }

  /** Returns patched world-space roads and buildings for mounted near tiles (used by Lab Mode picking/snapping/validation). */
  getLabSceneSnapshot(): {
    roads: LabWorldRoad[];
    buildings: WorldBuildingFootprint[];
    nearTileKeys: string[];
  } {
    const manifest = this.streamer.getManifest();
    const roads: LabWorldRoad[] = [];
    const buildings: WorldBuildingFootprint[] = [];
    const nearTileKeys: string[] = [];
    if (!manifest) return { roads, buildings, nearTileKeys };

    const editMap = this.editStore ? this.editStore.files : null;
    const seenLabNew = new Set<number>();

    this.tileRigs.forEach((rig, key) => {
      if (rig.ring !== 'near') return;
      nearTileKeys.push(key);
      const rawTile = this.streamer.getTile(key);
      const rawGrid = this.streamer.getHeightGrid(key);
      if (!rawTile || !rawGrid) return;
      const patched = editMap
        ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, editMap)
        : { tile: rawTile, grid: rawGrid, hasEdits: false, sidewalkOverrides: new Map(), editedOsmIds: new Set<number>() };
      const tile = patched.tile;
      const absorbedSet =
        rig.absorbedFootpathOsmIds && rig.absorbedFootpathOsmIds.length > 0
          ? new Set(rig.absorbedFootpathOsmIds)
          : null;
      const toWorldSolvedPolylines = (
        osmId: number
      ): Array<Array<{ x: number; y: number; z: number }>> | undefined => {
        const rawList = rig.solvedRoadProfilesByOsmId?.[osmId];
        if (!rawList || rawList.length === 0) return undefined;
        const out: Array<Array<{ x: number; y: number; z: number }>> = [];
        for (let pi = 0; pi < rawList.length; pi++) {
          const packed = rawList[pi];
          const n = Math.floor(packed.length / 3);
          if (n < 2) continue;
          const line: Array<{ x: number; y: number; z: number }> = [];
          for (let k = 0; k < n; k++) {
            line.push({
              x: rig.centerX + packed[k * 3],
              y: packed[k * 3 + 1],
              z: rig.centerZ + packed[k * 3 + 2],
            });
          }
          out.push(line);
        }
        return out.length > 0 ? out : undefined;
      };
      for (let i = 0; i < tile.renderRoads.length; i++) {
        const rr = tile.renderRoads[i];
        const isLabNew = rr.osmId < 0;
        if (isLabNew && seenLabNew.has(rr.osmId)) continue;
        const solvedPolylines = toWorldSolvedPolylines(rr.osmId);
        const isVisuallyAbsorbed = absorbedSet ? absorbedSet.has(rr.osmId) : false;
        // For lab-new roads spanning tiles, prefer the unclipped source from the edit store
        if (isLabNew && editMap) {
          let foundRaw = false;
          editMap.forEach((file) => {
            if (foundRaw) return;
            const match = file.newRoads.find((nr) => nr.enabled && nr.numericId === rr.osmId);
            if (match) {
              seenLabNew.add(rr.osmId);
              roads.push({
                osmId: match.numericId,
                label: match.id,
                tileKey: file.tileId,
                isLabNew: true,
                roadClass: match.roadClass,
                widthM: match.widthM,
                oneway: match.oneway,
                name: match.name,
                bridge: match.bridge,
                tunnel: match.tunnel,
                layer: match.layer,
                sidewalkLeft: match.sidewalkLeft,
                sidewalkRight: match.sidewalkRight,
                points: match.points.map((p) => ({ ...p })),
                solvedPolylines,
                isVisuallyAbsorbed,
              });
              foundRaw = true;
            }
          });
          if (foundRaw) continue;
        }
        const nPts = rr.ptsDm.length >> 1;
        if (nPts < 2) continue;
        const pts: Array<{ x: number; z: number; y?: number }> = [];
        for (let j = 0; j < nPts; j++) {
          const x = tile.centerX + rr.ptsDm[j * 2] * 0.1;
          const z = tile.centerZ + rr.ptsDm[j * 2 + 1] * 0.1;
          const y = rr.yDm && rr.yDm[j] !== undefined ? rr.yDm[j] * 0.1 : undefined;
          pts.push({ x, z, y });
        }
        const sw = patched.sidewalkOverrides.get(rr.osmId);
        roads.push({
          osmId: rr.osmId,
          label: isLabNew ? `lab_${Math.abs(rr.osmId)}` : String(rr.osmId),
          tileKey: key,
          isLabNew,
          roadClass: Math.max(0, Math.min(5, rr.roadClass)) as 0 | 1 | 2 | 3 | 4 | 5,
          widthM: rr.widthM,
          oneway: rr.oneway,
          name: rr.name,
          bridge: rr.bridge,
          tunnel: rr.tunnel,
          layer: rr.layer,
          sidewalkLeft: sw?.left ?? rr.roadClass <= 3,
          sidewalkRight: sw?.right ?? rr.roadClass <= 3,
          points: pts,
          solvedPolylines,
          isVisuallyAbsorbed,
        });
      }
      const bWorld = tileBuildingsToWorld(tile.buildings, tile.centerX, tile.centerZ);
      for (let i = 0; i < bWorld.length; i++) buildings.push(bWorld[i]);
    });

    return { roads, buildings, nearTileKeys };
  }

  /** Returns enriched world-space road data, junction polygon wireframes, and bridge solver diagnostics for Lab Mode screenshots. */
  getLabDiagnosticSnapshot(): {
    roads: DiagnosticRoadInput[];
    junctionDebugs: Array<{ tileKey: string; centerX: number; centerZ: number; debug: JunctionDebugData }>;
    junctionSummaries: DiagnosticJunctionSummary[];
    bridgeInfosByOsmId: Map<number, BridgeGroupInfo>;
    loadedNearTiles: string[];
    dtmAvailable: boolean;
    tunnelDiagnostics: TileTunnelDiagnostics[];
    depressedRoadOsmIds: Set<number>;
  } {
    const manifest = this.streamer.getManifest();
    const roads: DiagnosticRoadInput[] = [];
    const junctionDebugs: Array<{ tileKey: string; centerX: number; centerZ: number; debug: JunctionDebugData }> = [];
    const junctionSummaries: DiagnosticJunctionSummary[] = [];
    const bridgeInfosByOsmId = new Map<number, BridgeGroupInfo>();
    const tunnelDiagnostics: TileTunnelDiagnostics[] = [];
    const depressedRoadOsmIds = new Set<number>();
    const loadedNearTiles: string[] = [];
    const dtmAvailable = this.hasDtmAvailable();
    if (!manifest) {
      return {
        roads,
        junctionDebugs,
        junctionSummaries,
        bridgeInfosByOsmId,
        loadedNearTiles,
        dtmAvailable,
        tunnelDiagnostics,
        depressedRoadOsmIds,
      };
    }

    const editMap = this.editStore ? this.editStore.files : null;
    const seenLabNew = new Set<number>();

    this.tileRigs.forEach((rig, key) => {
      if (rig.ring !== 'near') return;
      loadedNearTiles.push(key);
      if (rig.junctionDebug) {
        junctionDebugs.push({
          tileKey: key,
          centerX: rig.centerX,
          centerZ: rig.centerZ,
          debug: rig.junctionDebug,
        });
      }
      if (rig.junctionSummaries && rig.junctionSummaries.length > 0) {
        for (let ji = 0; ji < rig.junctionSummaries.length; ji++) {
          junctionSummaries.push(rig.junctionSummaries[ji]);
        }
      }
      if (rig.bridgeGroupInfoByOsmId) {
        for (const [idStr, info] of Object.entries(rig.bridgeGroupInfoByOsmId)) {
          const id = Number(idStr);
          if (Number.isFinite(id) && !bridgeInfosByOsmId.has(id)) {
            bridgeInfosByOsmId.set(id, info);
          }
        }
      }
      if (rig.tunnelDiagnostics) {
        tunnelDiagnostics.push(rig.tunnelDiagnostics);
        for (let di = 0; di < rig.tunnelDiagnostics.depressedOsmIds.length; di++) {
          depressedRoadOsmIds.add(rig.tunnelDiagnostics.depressedOsmIds[di]);
        }
      }

      const rawTile = this.streamer.getTile(key);
      const rawGrid = this.streamer.getHeightGrid(key);
      if (!rawTile || !rawGrid) return;
      const patched = editMap
        ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, editMap)
        : { tile: rawTile, grid: rawGrid, hasEdits: false, sidewalkOverrides: new Map(), editedOsmIds: new Set<number>() };
      const tile = patched.tile;

      const toWorldSolvedPolylines = (
        osmId: number,
        cx: number,
        cz: number
      ): Array<Array<{ x: number; y: number; z: number }>> | undefined => {
        const rawList = rig.solvedRoadProfilesByOsmId?.[osmId];
        if (!rawList || rawList.length === 0) return undefined;
        const out: Array<Array<{ x: number; y: number; z: number }>> = [];
        for (let pi = 0; pi < rawList.length; pi++) {
          const packed = rawList[pi];
          const n = Math.floor(packed.length / 3);
          if (n < 2) continue;
          const line: Array<{ x: number; y: number; z: number }> = [];
          for (let k = 0; k < n; k++) {
            line.push({
              x: cx + packed[k * 3],
              y: packed[k * 3 + 1],
              z: cz + packed[k * 3 + 2],
            });
          }
          out.push(line);
        }
        return out.length > 0 ? out : undefined;
      };

      for (let i = 0; i < tile.renderRoads.length; i++) {
        const rr = tile.renderRoads[i];
        const isLabNew = rr.osmId < 0;
        if (isLabNew && seenLabNew.has(rr.osmId)) continue;
        const bridgeInfo = rig.bridgeGroupInfoByOsmId?.[rr.osmId] ?? bridgeInfosByOsmId.get(rr.osmId);
        const solvedPolylines = toWorldSolvedPolylines(rr.osmId, rig.centerX, rig.centerZ);
        if (isLabNew && editMap) {
          let foundRaw = false;
          editMap.forEach((file) => {
            if (foundRaw) return;
            const match = file.newRoads.find((nr) => nr.enabled && nr.numericId === rr.osmId);
            if (match) {
              seenLabNew.add(rr.osmId);
              roads.push({
                osmId: match.numericId,
                label: match.id,
                tileKey: file.tileId,
                isLabNew: true,
                edited: true,
                hasExplicitY: match.points.some((p) => p.y !== undefined),
                bridgeInfo,
                solvedPolylines,
                tileCenterX: tile.centerX,
                tileCenterZ: tile.centerZ,
                roadClass: match.roadClass,
                widthM: match.widthM,
                oneway: match.oneway,
                name: match.name,
                bridge: match.bridge,
                tunnel: match.tunnel,
                layer: match.layer,
                sidewalkLeft: match.sidewalkLeft,
                sidewalkRight: match.sidewalkRight,
                points: match.points.map((p) => ({ ...p })),
              });
              foundRaw = true;
            }
          });
          if (foundRaw) continue;
        }
        const nPts = rr.ptsDm.length >> 1;
        if (nPts < 2) continue;
        const pts: Array<{ x: number; z: number; y?: number }> = [];
        for (let j = 0; j < nPts; j++) {
          const x = tile.centerX + rr.ptsDm[j * 2] * 0.1;
          const z = tile.centerZ + rr.ptsDm[j * 2 + 1] * 0.1;
          const y = rr.yDm && rr.yDm[j] !== undefined ? rr.yDm[j] * 0.1 : undefined;
          pts.push({ x, z, y });
        }
        const sw = patched.sidewalkOverrides.get(rr.osmId);
        roads.push({
          osmId: rr.osmId,
          label: isLabNew ? `lab_${Math.abs(rr.osmId)}` : String(rr.osmId),
          tileKey: key,
          isLabNew,
          edited: patched.editedOsmIds.has(rr.osmId),
          hasExplicitY: Boolean(rr.yDm && rr.yDm.length > 0),
          bridgeInfo,
          solvedPolylines,
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          roadClass: Math.max(0, Math.min(5, rr.roadClass)) as 0 | 1 | 2 | 3 | 4 | 5,
          widthM: rr.widthM,
          oneway: rr.oneway,
          name: rr.name,
          bridge: rr.bridge,
          tunnel: rr.tunnel,
          layer: rr.layer,
          sidewalkLeft: sw?.left ?? rr.roadClass <= 3,
          sidewalkRight: sw?.right ?? rr.roadClass <= 3,
          points: pts,
        });
      }
    });

    loadedNearTiles.sort();
    return {
      roads,
      junctionDebugs,
      junctionSummaries,
      bridgeInfosByOsmId,
      loadedNearTiles,
      dtmAvailable,
      tunnelDiagnostics,
      depressedRoadOsmIds,
    };
  }

  /** Inspects live sidewalk top triangles within radiusM of (worldX, worldZ) for vertical steps. */
  getSidewalkSeamSummaryNear(worldX: number, worldZ: number, radiusM = 3.0): SidewalkSeamSummary {
    const rSq = radiusM * radiusM;
    const verts = new Map<string, { x: number; z: number; ys: number[] }>();
    this.tileRigs.forEach((rig) => {
      if (rig.ring !== 'near') return;
      if (
        Math.abs(rig.centerX - worldX) > 300 ||
        Math.abs(rig.centerZ - worldZ) > 300
      ) {
        return;
      }
      const mesh = rig.group.getObjectByName('sidewalks');
      if (!(mesh instanceof THREE.Mesh)) return;
      const posAttr = mesh.geometry.getAttribute('position');
      const normAttr = mesh.geometry.getAttribute('normal');
      if (!posAttr || !normAttr) return;
      const pos = posAttr.array as Float32Array;
      const norm = normAttr.array as Float32Array;
      for (let i = 0; i < pos.length; i += 9) {
        if (norm[i + 1] < 0.7) continue;
        let hit = false;
        for (let v = 0; v < 3; v++) {
          const wx = rig.centerX + pos[i + v * 3];
          const wz = rig.centerZ + pos[i + v * 3 + 2];
          if ((wx - worldX) * (wx - worldX) + (wz - worldZ) * (wz - worldZ) <= rSq) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
        for (let v = 0; v < 3; v++) {
          const wx = rig.centerX + pos[i + v * 3];
          const wy = pos[i + v * 3 + 1];
          const wz = rig.centerZ + pos[i + v * 3 + 2];
          const key = `${(Math.round(wx * 100) * 0.01).toFixed(2)},${(Math.round(wz * 100) * 0.01).toFixed(2)}`;
          let entry = verts.get(key);
          if (!entry) {
            entry = { x: wx, z: wz, ys: [wy] };
            verts.set(key, entry);
          } else if (!entry.ys.some((oy) => Math.abs(oy - wy) < 0.0005)) {
            entry.ys.push(wy);
          }
        }
      }
    });
    let stepsOver5mm = 0;
    let maxStepCm = 0;
    let maxStepX: number | undefined;
    let maxStepZ: number | undefined;
    verts.forEach((entry) => {
      if (entry.ys.length < 2) return;
      const spanM = Math.max(...entry.ys) - Math.min(...entry.ys);
      const spanCm = spanM * 100;
      if (spanCm > maxStepCm) {
        maxStepCm = spanCm;
        maxStepX = entry.x;
        maxStepZ = entry.z;
      }
      if (spanM > 0.005) stepsOver5mm++;
    });
    return {
      radiusM,
      vertsChecked: verts.size,
      stepsOver5mm,
      maxStepCm,
      maxStepX,
      maxStepZ,
    };
  }

  /** Samples raw/edited terrain height (gameY relative to heightBase) at world (x, z). */
  sampleRawTerrainHeightAt(x: number, z: number): number | null {
    const manifest = this.streamer.getManifest();
    if (!manifest) return null;
    const ix = Math.floor((x - manifest.gridOriginXZ.minX) / manifest.tileSize);
    const iz = Math.floor((z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
    const key = `${ix}_${iz}`;
    const rawGrid = this.streamer.getHeightGrid(key);
    const rawTile = this.streamer.getTile(key);
    if (!rawGrid || !rawTile) return this.heightAt(x, z);
    const grid =
      this.editStore && this.editStore.files.size > 0
        ? applyEditsToTileData(rawTile, rawGrid, manifest.tileSize, this.editStore.files).grid
        : rawGrid;
    const lx = x - rawTile.centerX;
    const lz = z - rawTile.centerZ;
    const half = manifest.tileSize * 0.5;
    const n = grid.samplesPerSide;
    const spacingM = manifest.tileSize / Math.max(1, n - 1);
    return sampleHeightGridBilinear(grid.heightsY, -half, -half, n, n, spacingM, lx, lz);
  }

  /** Raycasts mounted tile terrain/roads for Lab Mode pointer interactions. */
  pickWorldPointAtRay(raycaster: THREE.Raycaster): { x: number; y: number; z: number } | null {
    if (this.cachedPickTargets === null) {
      const targets: THREE.Object3D[] = [];
      this.tileRigs.forEach((rig) => {
        if (rig.ring !== 'near') return;
        rig.group.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh &&
            (obj.name === 'terrain' || obj.name === 'roads' || obj.name === 'intersections' || obj.name === 'bridges')
          ) {
            targets.push(obj);
          }
        });
      });
      this.cachedPickTargets = targets;
    }
    if (this.cachedPickTargets.length === 0) return null;
    const hits = raycaster.intersectObjects(this.cachedPickTargets, false);
    if (hits.length === 0) return null;
    const p = hits[0].point;
    return { x: p.x, y: p.y, z: p.z };
  }

  /** Ensures a tile and its 8 neighbors are requested, loaded, and queued for near-ring mount. */
  async focusAndLoadTileWithNeighbors(tileKey: string): Promise<{ centerX: number; centerY: number; centerZ: number } | null> {
    const manifest = this.streamer.getManifest();
    if (!manifest) return null;
    const m = /^(-?\d+)_(-?\d+)$/.exec(tileKey.trim());
    if (!m) return null;
    const ix = Number(m[1]);
    const iz = Number(m[2]);
    const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
    this.streamer.update(cx, cz, 0, 0, false);
    await this.streamer.waitForIdle();
    this.syncFromStreamer(cx, cz);
    const cy = this.heightAt(cx, cz) ?? this.sampleRawTerrainHeightAt(cx, cz) ?? 0;
    return { centerX: cx, centerY: cy, centerZ: cz };
  }

  hasDtmAvailable(): boolean {
    const netIdx = this.streamer.getNetIndex();
    return netIdx !== null && netIdx.tiles.length > 0;
  }

  /** Raycasts mounted near tiles for the developer road inspector HUD (never mutates scene). */
  inspectAtRay(raycaster: THREE.Raycaster): RoadInspectorHit | null {
    const manifest = this.streamer.getManifest();
    if (!manifest) return null;
    const targets: THREE.Object3D[] = [];
    const ownerMap = new Map<THREE.Object3D, TileRig>();
    const inspectable = new Set([
      'roads',
      'intersections',
      'sidewalks',
      'bridges',
      'footpaths',
      'retaining-walls',
      'water',
      'terrain',
      'buildings-walls',
      'buildings-roofs',
    ]);
    this.tileRigs.forEach((rig) => {
      if (rig.ring !== 'near') return;
      for (let i = 0; i < rig.group.children.length; i++) {
        const ch = rig.group.children[i];
        if (inspectable.has(ch.name)) {
          targets.push(ch);
          ownerMap.set(ch, rig);
        }
      }
    });
    if (targets.length === 0) return null;
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    const rig = ownerMap.get(hit.object);
    if (!rig) return null;
    const tile = this.streamer.getTile(rig.key);
    const grid = this.streamer.getHeightGrid(rig.key);
    if (!tile || !grid) return null;

    const localX = hit.point.x - rig.centerX;
    const localZ = hit.point.z - rig.centerZ;
    const surfaceY = hit.point.y;
    const half = manifest.tileSize * 0.5;
    const spacing = manifest.heightSpacing;
    const dsmGrid = this.streamer.getDsmGrid(rig.key);
    const dtmGrid = this.streamer.getDtmGrid(rig.key) ?? (grid.isDtm ? grid : null);
    const rawGrid = dsmGrid ?? grid;
    const srcN = grid.samplesPerSide;
    const rawTerrainY = sampleHeightGridBilinear(
      rawGrid.heightsY,
      -half,
      -half,
      rawGrid.samplesPerSide,
      rawGrid.samplesPerSide,
      spacing,
      localX,
      localZ
    );
    const dtmY = dtmGrid
      ? sampleHeightGridBilinear(
          dtmGrid.heightsY,
          -half,
          -half,
          dtmGrid.samplesPerSide,
          dtmGrid.samplesPerSide,
          spacing,
          localX,
          localZ
        )
      : null;
    const fx = Math.max(0, Math.min(srcN - 1.0001, (localX + half) / spacing));
    const fz = Math.max(0, Math.min(srcN - 1.0001, (localZ + half) / spacing));
    const c0 = Math.floor(fx);
    const r0 = Math.floor(fz);
    const tx = fx - c0;
    const tz = fz - r0;
    const g = rig.gradedHeightsY;
    const y00 = g[r0 * srcN + c0];
    const y10 = g[r0 * srcN + c0 + 1];
    const y01 = g[(r0 + 1) * srcN + c0];
    const y11 = g[(r0 + 1) * srcN + c0 + 1];
    const gradedTerrainY = (y00 * (1 - tx) + y10 * tx) * (1 - tz) + (y01 * (1 - tx) + y11 * tx) * tz;

    const pieceMap: Record<string, string> = {
      roads: 'calzada',
      intersections: 'cruce',
      sidewalks: 'andén',
      bridges: 'puente',
      footpaths: 'sendero',
      'retaining-walls': 'muro',
      water: 'agua',
      terrain: 'terreno',
      'buildings-walls': 'edificio',
      'buildings-roofs': 'edificio',
    };
    const pieceType = pieceMap[hit.object.name] ?? hit.object.name;
    let id = `${rig.key}:${hit.object.name}`;
    let roadClass: number | null = null;
    let layer: number | null = null;

    const findNearestRoad = (wantBridge?: boolean, wantClass5?: boolean) => {
      let bestDist = Infinity;
      let bestRoad: (typeof tile.renderRoads)[number] | null = null;
      for (let i = 0; i < tile.renderRoads.length; i++) {
        const rd = tile.renderRoads[i];
        if (wantBridge !== undefined && rd.bridge !== wantBridge) continue;
        if (wantClass5 !== undefined && (rd.roadClass === 5) !== wantClass5) continue;
        const pts = rd.ptsDm;
        for (let k = 0; k < pts.length - 2; k += 2) {
          const ax = pts[k] * 0.1;
          const az = pts[k + 1] * 0.1;
          const bx = pts[k + 2] * 0.1;
          const bz = pts[k + 3] * 0.1;
          const dx = bx - ax;
          const dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const u = l2 > 1e-6 ? Math.max(0, Math.min(1, ((localX - ax) * dx + (localZ - az) * dz) / l2)) : 0;
          const d = Math.hypot(localX - (ax + dx * u), localZ - (az + dz * u));
          if (d < bestDist) {
            bestDist = d;
            bestRoad = rd;
          }
        }
      }
      return bestDist <= 25 ? bestRoad : null;
    };

    let bridgeInfo: BridgeGroupInfo | null = null;
    if (hit.object.name === 'roads' || hit.object.name === 'sidewalks' || hit.object.name === 'retaining-walls') {
      const rd = findNearestRoad(undefined, false);
      if (rd) {
        id = `osm:${rd.osmId}`;
        roadClass = rd.roadClass;
        layer = rd.layer;
      }
    } else if (hit.object.name === 'bridges') {
      const rd = findNearestRoad(true);
      if (rd) {
        id = `osm:${rd.osmId}`;
        roadClass = rd.roadClass;
        layer = rd.layer;
        bridgeInfo = rig.bridgeGroupInfoByOsmId?.[rd.osmId] ?? null;
      }
    } else if (hit.object.name === 'footpaths') {
      const rd = findNearestRoad(undefined, true);
      if (rd) {
        id = `osm:${rd.osmId}`;
        roadClass = rd.roadClass;
        layer = rd.layer;
      }
    } else if (hit.object.name === 'water') {
      let bestDist = Infinity;
      let bestW: (typeof tile.water)[number] | null = null;
      for (let i = 0; i < tile.water.length; i++) {
        const w = tile.water[i];
        for (let k = 0; k < w.ptsDm.length; k += 2) {
          const d = Math.hypot(localX - w.ptsDm[k] * 0.1, localZ - w.ptsDm[k + 1] * 0.1);
          if (d < bestDist) {
            bestDist = d;
            bestW = w;
          }
        }
      }
      if (bestW) id = `osm:${bestW.osmId}`;
    } else if (hit.object.name === 'buildings-walls' || hit.object.name === 'buildings-roofs') {
      let bestDist = Infinity;
      let bestB: (typeof tile.buildings)[number] | null = null;
      for (let i = 0; i < tile.buildings.length; i++) {
        const b = tile.buildings[i];
        if (b.polyDm.length < 6) continue;
        const d = Math.hypot(localX - b.polyDm[0] * 0.1, localZ - b.polyDm[1] * 0.1);
        if (d < bestDist) {
          bestDist = d;
          bestB = b;
        }
      }
      if (bestB) id = `osm:${bestB.osmId}`;
    } else if (hit.object.name === 'intersections') {
      id = `cruce:${rig.key}`;
      layer = 0;
    }

    return {
      pieceType,
      id,
      roadClass,
      layer,
      surfaceY,
      rawTerrainY,
      gradedTerrainY,
      dtmY,
      tileKey: rig.key,
      localX,
      localZ,
      ...(bridgeInfo
        ? {
            bridgeGroupKey: bridgeInfo.groupKey,
            bridgeLayer: bridgeInfo.layer,
            bridgeMinClearanceM: bridgeInfo.minClearanceM,
            bridgeMaxRampSlopePct: bridgeInfo.maxRampSlopePct,
            bridgeImpossible: bridgeInfo.impossible,
            bridgeImpossibleCause: bridgeInfo.impossibleCause,
          }
        : {}),
    };
  }

  inspectAtCameraNdc(camera: THREE.Camera, ndcX: number, ndcY: number): RoadInspectorHit | null {
    this.raycastScratch.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    return this.inspectAtRay(this.raycastScratch);
  }

  /**
   * Attaches the global procedural TreeSystem and registers all already-mounted tiles' stored trees.
   */
  attachTreeSystem(treeSystem: TreeSystem, owns = true): void {
    if (this.disposed) {
      if (owns) treeSystem.dispose();
      return;
    }
    if (this.treeSystem === treeSystem) return;
    if (this.treeSystem) {
      this.rootGroup.remove(this.treeSystem.root);
      if (this.ownsTreeSystem) this.treeSystem.dispose();
    }
    this.treeSystem = treeSystem;
    this.ownsTreeSystem = owns;
    treeSystem.root.visible = this.labTreesVisible;
    this.rootGroup.add(treeSystem.root);

    this.tileRigs.forEach((rig) => {
      if (rig.trees.length > 0) {
        treeSystem.registerTile(rig.key, rig.centerX, rig.centerZ, rig.trees, rig.isParkMask);
      }
    });
    treeSystem.setShadowsEnabled(this.lastShadowsEnabled);
    treeSystem.setLampLightmap(this.materials.lampPoolLightmap?.uniforms ?? null);
  }

  /**
   * Attaches the global instanced Breath-of-the-Wild GrassSystem and registers all mounted tiles.
   */
  attachGrassSystem(grassSystem: GrassSystem, owns = true): void {
    if (this.disposed) {
      if (owns) grassSystem.dispose();
      return;
    }
    if (this.grassSystem === grassSystem) return;
    if (this.grassSystem) {
      this.rootGroup.remove(this.grassSystem.root);
      if (this.ownsGrassSystem) this.grassSystem.dispose();
    }
    this.grassSystem = grassSystem;
    this.ownsGrassSystem = owns;
    this.rootGroup.add(grassSystem.root);

    const manifest = this.streamer.getManifest();
    const heightBase = manifest?.heightBase ?? 1300;
    this.tileRigs.forEach((rig) => {
      if (rig.grassMask) {
        grassSystem.registerTile({
          key: rig.key,
          centerX: rig.centerX,
          centerZ: rig.centerZ,
          tileSizeM: rig.grassMask.tileSizeM,
          heightBase,
          mask: rig.grassMask,
          gradedHeightsY: rig.gradedHeightsY,
        });
      }
    });
    grassSystem.setLampLightmap(this.materials.lampPoolLightmap?.uniforms ?? null);
  }

  getGrassSystem(): GrassSystem | null {
    return this.grassSystem;
  }

  /**
   * Applies the exact same sunward frustum culling as Caldas clásico (shouldBuildingChunkCastShadow)
   * across loaded streaming tiles so only nearby/sunward buildings, bridges, stations, lamps,
   * signals, and trees cast into the global BasicShadowMap.
   */
  updateShadows(
    focusX: number,
    focusZ: number,
    sunDirX: number,
    sunDirZ: number,
    shadowFrustumM: number,
    shadowCastDistM: number,
    shadowsEnabled: boolean,
    allowFurnitureShadows = true
  ): void {
    const prevShadowsEnabled = this.lastShadowsEnabled;
    const prevFurnitureAllowed = this.lastAllowFurnitureShadows;
    this.lastShadowsEnabled = shadowsEnabled;
    this.lastAllowFurnitureShadows = allowFurnitureShadows;
    if (this.treeSystem && prevShadowsEnabled !== shadowsEnabled) {
      this.treeSystem.setShadowsEnabled(shadowsEnabled);
    }

    const focusDeltaSq =
      (focusX - this.lastShadowFocusX) * (focusX - this.lastShadowFocusX) +
      (focusZ - this.lastShadowFocusZ) * (focusZ - this.lastShadowFocusZ);
    const unchanged =
      !this.shadowStateDirty &&
      prevShadowsEnabled === shadowsEnabled &&
      prevFurnitureAllowed === allowFurnitureShadows &&
      focusDeltaSq < 4.0 &&
      Math.abs(sunDirX - this.lastShadowSunX) < 0.004 &&
      Math.abs(sunDirZ - this.lastShadowSunZ) < 0.004 &&
      Math.abs(shadowFrustumM - this.lastShadowFrustumM) < 0.5 &&
      Math.abs(shadowCastDistM - this.lastShadowCastDistM) < 0.5;
    if (unchanged) return;

    this.shadowStateDirty = false;
    this.lastShadowFocusX = focusX;
    this.lastShadowFocusZ = focusZ;
    this.lastShadowSunX = sunDirX;
    this.lastShadowSunZ = sunDirZ;
    this.lastShadowFrustumM = shadowFrustumM;
    this.lastShadowCastDistM = shadowCastDistM;

    const tileSize = this.streamer.getManifest()?.tileSize ?? 500;
    const tileHalf = tileSize * 0.5;
    const tileRadius = tileSize * Math.SQRT1_2;

    this.tileRigs.forEach((rig) => {
      const castSh = shouldBuildingChunkCastShadow(
        rig.centerX,
        rig.centerZ,
        tileRadius,
        focusX,
        focusZ,
        sunDirX,
        sunDirZ,
        shadowFrustumM,
        shadowCastDistM,
        shadowsEnabled
      );
      const castFurnSh =
        rig.furnitureVisible &&
        shouldFurnitureCastShadow(
          rig.centerX,
          rig.centerZ,
          tileHalf,
          focusX,
          focusZ,
          shadowFrustumM,
          shadowsEnabled,
          allowFurnitureShadows
        );
      if (rig.shadowsActive !== castSh) {
        rig.shadowsActive = castSh;
        const casters = rig.shadowCasters;
        for (let i = 0; i < casters.length; i++) {
          casters[i].castShadow = castSh;
        }
      }
      if (rig.furnitureShadowsActive !== castFurnSh) {
        rig.furnitureShadowsActive = castFurnSh;
        const furnCasters = rig.furnitureShadowCasters;
        for (let i = 0; i < furnCasters.length; i++) {
          furnCasters[i].castShadow = castFurnSh;
        }
      }
      if (rig.ring === 'near') {
        const recvSh = shouldTileReceiveShadow(
          rig.centerX,
          rig.centerZ,
          tileHalf,
          focusX,
          focusZ,
          shadowFrustumM,
          shadowsEnabled
        );
        if (rig.shadowsReceivedActive !== recvSh) {
          rig.shadowsReceivedActive = recvSh;
          const receivers = rig.shadowReceivers;
          for (let i = 0; i < receivers.length; i++) {
            receivers[i].receiveShadow = recvSh;
          }
        }
      }
    });
  }

  /**
   * Culls entire static tile & base-supertile groups using their tight world-space
   * bounding spheres so Three.js skips traversing all child meshes behind the camera.
   * Tiles currently allowed to cast directional shadows stay visible so off-camera
   * buildings in the sunward corridor keep projecting shadows into view.
   */
  updateTileFrustumCulling(cameraOrPos: THREE.Camera | THREE.Vector3): void {
    const cam = cameraOrPos as THREE.Camera;
    if (!cam || !cam.isCamera) {
      this.tileRigs.forEach((rig) => {
        if (!rig.group.visible) rig.group.visible = true;
      });
      this.baseRigs.forEach((rig) => {
        if (!rig.group.visible) rig.group.visible = true;
      });
      this.lodRigs.forEach((rig) => {
        if (!rig.group.visible) rig.group.visible = true;
      });
      return;
    }

    this._tileProjScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this._tileFrustum.setFromProjectionMatrix(this._tileProjScreen);

    this.tileRigs.forEach((rig) => {
      const visible =
        rig.shadowsActive || this._tileFrustum.intersectsSphere(rig.boundingSphere);
      if (rig.group.visible !== visible) {
        rig.group.visible = visible;
      }
    });
    this.baseRigs.forEach((rig) => {
      const visible = this._tileFrustum.intersectsSphere(rig.boundingSphere);
      if (rig.group.visible !== visible) {
        rig.group.visible = visible;
      }
    });
    this.lodRigs.forEach((rig) => {
      const visible =
        rig.activeIndexCount > 0 && this._tileFrustum.intersectsSphere(rig.boundingSphere);
      if (rig.group.visible !== visible) {
        rig.group.visible = visible;
      }
    });
  }

  /**
   * Hides sub-pixel micro-detail layers on distant `mid` tiles (`road-markings`, `footpaths`,
   * `sidewalks`, `retaining-walls`) and out-of-range street furniture on `near` tiles with
   * hysteresis. Terrain, roads, intersections, bridges, water, rail, and buildings remain visible.
   */
  updateDetailCulling(
    focusX: number,
    focusZ: number,
    detailCullDistM: number,
    furnitureCullDistM: number,
    lampConeCullDistM = furnitureCullDistM,
    buildingDetailCullDistM = detailCullDistM,
    zoomLod?: ZoomAwareLodContext
  ): void {
    const zoomActive = Boolean(zoomLod?.active && zoomLod.hasFrustum);
    const zoomStateChanged = zoomActive !== this.lastZoomDetailActive;
    const zoomPanChanged =
      zoomActive &&
      zoomLod !== undefined &&
      zoomLod.fwdX * this.lastZoomFwdX +
        zoomLod.fwdY * this.lastZoomFwdY +
        zoomLod.fwdZ * this.lastZoomFwdZ <
        0.9994; // ~2 deg pan re-evaluates which tiles are inside the narrow optical cone
    const focusDeltaSq =
      (focusX - this.lastDetailFocusX) * (focusX - this.lastDetailFocusX) +
      (focusZ - this.lastDetailFocusZ) * (focusZ - this.lastDetailFocusZ);
    if (
      !this.detailCullDirty &&
      !zoomStateChanged &&
      !zoomPanChanged &&
      focusDeltaSq < 144.0 &&
      Math.abs(detailCullDistM - this.lastDetailCullDistM) < 10 &&
      Math.abs(buildingDetailCullDistM - this.lastBuildingDetailCullDistM) < 10 &&
      Math.abs(furnitureCullDistM - this.lastFurnitureCullDistM) < 10 &&
      Math.abs(lampConeCullDistM - this.lastLampConeCullDistM) < 10
    ) {
      return;
    }

    this.detailCullDirty = false;
    this.lastDetailFocusX = focusX;
    this.lastDetailFocusZ = focusZ;
    this.lastDetailCullDistM = detailCullDistM;
    this.lastBuildingDetailCullDistM = buildingDetailCullDistM;
    this.lastFurnitureCullDistM = furnitureCullDistM;
    this.lastLampConeCullDistM = lampConeCullDistM;
    this.lastZoomDetailActive = zoomActive;
    if (zoomActive && zoomLod) {
      this.lastZoomFwdX = zoomLod.fwdX;
      this.lastZoomFwdY = zoomLod.fwdY;
      this.lastZoomFwdZ = zoomLod.fwdZ;
    }

    this.tileRigs.forEach((rig) => {
      // During optical zoom, strip micro-detail from any tile outside the narrow lens frustum
      // (even shadow-casting tiles kept mounted) so GPU cost stays low while inspecting far details.
      const inZoomFrustum =
        !zoomActive ||
        !zoomLod ||
        isSphereInFrustumPlanes(
          zoomLod.frustumPlanes,
          rig.boundingSphere.center.x,
          rig.boundingSphere.center.y,
          rig.boundingSphere.center.z,
          rig.boundingSphere.radius
        );

      const dx = rig.centerX - focusX;
      const dz = rig.centerZ - focusZ;
      const distSq = dx * dx + dz * dz;

      if (rig.detailMeshes.length > 0) {
        const showDetail =
          inZoomFrustum && shouldShowTileMicroDetail(distSq, rig.detailVisible, detailCullDistM);
        if (showDetail !== rig.detailVisible) {
          rig.detailVisible = showDetail;
          for (let i = 0; i < rig.detailMeshes.length; i++) {
            rig.detailMeshes[i].visible = showDetail;
          }
        }
      }

      if (rig.buildingDetailMeshes.length > 0) {
        const showBuildingDetail =
          inZoomFrustum &&
          shouldShowTileBuildingDetail(
            distSq,
            rig.buildingDetailVisible,
            buildingDetailCullDistM
          );
        if (showBuildingDetail !== rig.buildingDetailVisible) {
          rig.buildingDetailVisible = showBuildingDetail;
          for (let i = 0; i < rig.buildingDetailMeshes.length; i++) {
            rig.buildingDetailMeshes[i].visible = showBuildingDetail;
          }
        }
      }

      let showFurniture = rig.furnitureVisible;
      if (rig.furnitureMeshes.length > 0) {
        showFurniture =
          inZoomFrustum &&
          shouldShowTileStreetFurniture(
            distSq,
            rig.furnitureVisible,
            furnitureCullDistM
          );
        if (showFurniture !== rig.furnitureVisible) {
          rig.furnitureVisible = showFurniture;
          for (let i = 0; i < rig.furnitureMeshes.length; i++) {
            rig.furnitureMeshes[i].visible = showFurniture;
          }
          this.shadowStateDirty = true;
        }
      }

      if (rig.lampConeMeshes.length > 0) {
        const showCones =
          inZoomFrustum &&
          showFurniture &&
          shouldShowTileLampCones(distSq, rig.lampConesVisible, lampConeCullDistM);
        if (showCones !== rig.lampConesVisible) {
          rig.lampConesVisible = showCones;
          for (let i = 0; i < rig.lampConeMeshes.length; i++) {
            rig.lampConeMeshes[i].visible = showCones;
          }
        }
      }
    });
  }

  /**
   * Layers up to 6 unshadowed downward-aimed dynamic SpotLights onto the closest
   * mounted streetlamps around `(refX, refZ)`, matching Caldas clásico verbatim.
   * Zero allocations per frame; completely idle during dry daytime and when stationary.
   */
  updateStreetLampLighting(
    refX: number,
    refZ: number,
    nightAmount: number,
    rainAmount: number,
    maxStreetLights = 6
  ): void {
    const lampStrength = Math.max(nightAmount, rainAmount * 0.45);
    this.materials.lampPoolLightmap?.updateCenter(refX, refZ);
    const activeLightBudget = Math.max(0, Math.min(this.lampSpotPool.length, maxStreetLights));
    if (this.streetLampCacheDirty) {
      this.activeStreetLampsCache.length = 0;
      this.tileRigs.forEach((rig) => {
        if (rig.ring !== 'near' || rig.streetLamps.length === 0) return;
        for (let i = 0; i < rig.streetLamps.length; i++) {
          const kl = rig.knockableLamps[i];
          if (kl && kl.broken) continue;
          this.activeStreetLampsCache.push(rig.streetLamps[i]);
        }
      });
      this.streetLampCacheDirty = false;
      this.lastLampRefX = Number.NaN;
      this.lastLampIntensityRefX = Number.NaN;
      this.lastLampStrength = Number.NaN;
    }

    const lamps = this.activeStreetLampsCache;
    const lampsActive = activeLightBudget > 0 && lampStrength > 0.08 && lamps.length > 0;
    const shouldHideLamps =
      activeLightBudget <= 0 || lamps.length === 0 || lampStrength < 0.04;
    if (lampsActive && !this.lampSpotsVisible) {
      for (let k = 0; k < this.lampSpotPool.length; k++) {
        this.lampSpotPool[k].visible = true;
      }
      this.lampSpotsVisible = true;
    } else if (!lampsActive && shouldHideLamps && this.lampSpotsVisible) {
      for (let k = 0; k < this.lampSpotPool.length; k++) {
        this.lampSpotPool[k].intensity = 0;
        this.lampSpotPool[k].visible = false;
      }
      this.lampSpotsVisible = false;
    }
    if (lampsActive) {
      const movedSq =
        (refX - this.lastLampRefX) * (refX - this.lastLampRefX) +
        (refZ - this.lastLampRefZ) * (refZ - this.lastLampRefZ);
      const selectionChanged =
        !this.lastLampActive ||
        activeLightBudget !== this.lastLampBudget ||
        movedSq > 0.0225 ||
        Number.isNaN(movedSq);

      if (selectionChanged) {
        this.lastLampRefX = refX;
        this.lastLampRefZ = refZ;
        this.lastLampBudget = activeLightBudget;
        const maxSelect = Math.min(this.bestLampIdx.length, activeLightBudget + 1);
        this.lastLampFound = selectClosestStreetLampsInPlace(
          lamps,
          refX,
          refZ,
          maxSelect,
          this.bestLampIdx,
          this.bestLampDistSq
        );
        for (let k = 0; k < activeLightBudget; k++) {
          const idx = this.bestLampIdx[k];
          if (idx < 0) continue;
          const lp = lamps[idx];
          const lightObj = this.lampSpotPool[k];
          const targetObj = this.lampSpotTargets[k];
          if (
            Math.abs(lightObj.position.x - lp.headX) > 0.01 ||
            Math.abs(lightObj.position.y - lp.headY) > 0.01 ||
            Math.abs(lightObj.position.z - lp.headZ) > 0.01
          ) {
            lightObj.position.set(lp.headX, lp.headY, lp.headZ);
            lightObj.updateMatrix();
            lightObj.updateMatrixWorld(true);
          }
          if (
            Math.abs(targetObj.position.x - lp.targetX) > 0.01 ||
            Math.abs(targetObj.position.y - lp.targetY) > 0.01 ||
            Math.abs(targetObj.position.z - lp.targetZ) > 0.01
          ) {
            targetObj.position.set(lp.targetX, lp.targetY, lp.targetZ);
            targetObj.updateMatrix();
            targetObj.updateMatrixWorld(true);
          }
        }
      }

      const intMovedSq =
        (refX - this.lastLampIntensityRefX) * (refX - this.lastLampIntensityRefX) +
        (refZ - this.lastLampIntensityRefZ) * (refZ - this.lastLampIntensityRefZ);
      const strengthChanged = Math.abs(lampStrength - this.lastLampStrength) > 0.002;
      if (selectionChanged || strengthChanged || intMovedSq > 0.0225 || Number.isNaN(intMovedSq)) {
        this.lastLampIntensityRefX = refX;
        this.lastLampIntensityRefZ = refZ;
        this.lastLampStrength = lampStrength;
        const onsetT = Math.max(0, Math.min(1, (lampStrength - 0.08) / 0.26));
        const onsetSmooth = onsetT * onsetT * (3 - 2 * onsetT);
        const baseSpotIntensity = lampStrength * onsetSmooth * 28.0;
        const hasCompetitor =
          this.lastLampFound > activeLightBudget && this.bestLampIdx[activeLightBudget] >= 0;
        const competitorDistSq = hasCompetitor ? this.bestLampDistSq[activeLightBudget] : Infinity;
        for (let k = 0; k < this.lampSpotPool.length; k++) {
          let nextInt = 0;
          if (k < activeLightBudget) {
            const idx = this.bestLampIdx[k];
            if (idx >= 0) {
              const lp = lamps[idx];
              const dx = lp.headX - refX;
              const dz = lp.headZ - refZ;
              const distSq = dx * dx + dz * dz;
              const distFade = computeStreetSpotLightFade(distSq, 16, 52);
              const compFade = computeStreetSpotLightCompetitionFade(distSq, competitorDistSq, 9.0);
              nextInt = baseSpotIntensity * distFade * compFade;
            }
          }
          if (Math.abs(this.lampSpotPool[k].intensity - nextInt) > 0.01) {
            this.lampSpotPool[k].intensity = nextInt;
          }
        }
      }
      this.lastLampActive = true;
      this.lastLampAllZero = false;
    } else if (this.lastLampActive || !this.lastLampAllZero) {
      for (let k = 0; k < this.lampSpotPool.length; k++) {
        if (this.lampSpotPool[k].intensity !== 0) {
          this.lampSpotPool[k].intensity = 0;
        }
      }
      this.lastLampActive = false;
      this.lastLampAllZero = true;
      this.lastLampBudget = activeLightBudget;
      this.lastLampStrength = 0;
    }
  }

  /**
   * Resolves vehicle collisions against nearby `near`-tile streetlamps using the spatial
   * index, animates hinged falls directly inside existing `InstancedMesh` buffers with
   * zero per-frame allocations, and shuts off broken bulbs/cones/pools/SpotLights immediately.
   */
  stepKnockableStreetLamps(
    vehicles: ReadonlyArray<Vehicle>,
    player: PlayerState,
    dt: number,
    callbacks?: AburraLampCollisionCallbacks
  ): void {
    const anyKnocked = stepVehicleAburraLampCollisions(
      vehicles,
      this.lampSpatialIndex,
      player,
      _lampCoordFns,
      dt,
      callbacks
    );
    if (anyKnocked) {
      this.streetLampCacheDirty = true;
    }

    this.lampSpatialIndex.stepFalling(dt);

    const dirty = this.lampSpatialIndex.dirtyLamps;
    if (dirty.size === 0) return;

    dirty.forEach((lamp) => {
      const rig = this.tileRigs.get(lamp.tileKey);
      if (!rig) return;
      const meshes = rig.lampMeshesByVariant[lamp.variant];
      if (!meshes) return;

      // Rotate pole around its local base hinge along (fallDirZ, 0, -fallDirX)
      _lampBaseQuat.setFromAxisAngle(_lampUpAxis, lamp.rotY);
      _lampFallAxis.set(lamp.fallDirZ, 0, -lamp.fallDirX);
      _lampFallQuat.setFromAxisAngle(_lampFallAxis, lamp.fallAngleRad);
      _lampFallQuat.multiply(_lampBaseQuat);
      _lampPosVec.set(lamp.localX, lamp.localY, lamp.localZ);
      _lampFallMat.compose(_lampPosVec, _lampFallQuat, _lampUnitScale);

      if (meshes.poleInst) {
        meshes.poleInst.setMatrixAt(lamp.variantIndex, _lampFallMat);
        meshes.poleInst.instanceMatrix.needsUpdate = true;
      }
      if (meshes.armInst) {
        meshes.armInst.setMatrixAt(lamp.variantIndex, _lampFallMat);
        meshes.armInst.instanceMatrix.needsUpdate = true;
      }
      if (meshes.txInst && lamp.txIndex >= 0) {
        meshes.txInst.setMatrixAt(lamp.txIndex, _lampFallMat);
        meshes.txInst.instanceMatrix.needsUpdate = true;
      }

      if (lamp.broken) {
        if (meshes.bulbInst) {
          meshes.bulbInst.setMatrixAt(lamp.variantIndex, _lampHiddenMat);
          meshes.bulbInst.instanceMatrix.needsUpdate = true;
        }
        if (meshes.coneInst) {
          meshes.coneInst.setMatrixAt(lamp.variantIndex, _lampHiddenMat);
          meshes.coneInst.instanceMatrix.needsUpdate = true;
        }
        if (this.materials.lampPoolLightmap && lamp.poolIndex >= 0) {
          this.materials.lampPoolLightmap.markLampBroken(lamp.tileKey, lamp.poolIndex);
        } else if (rig.lampPoolMesh && lamp.poolIndex >= 0 && lamp.poolIndex < rig.lampPoolRanges.length) {
          const range = rig.lampPoolRanges[lamp.poolIndex];
          if (range && range.vertCount > 0) {
            const onAttr = rig.lampPoolMesh.geometry.getAttribute('aPoolOn') as THREE.BufferAttribute;
            const onArr = onAttr.array as Float32Array;
            const end = range.startVert + range.vertCount;
            for (let vi = range.startVert; vi < end; vi++) {
              onArr[vi] = 0;
            }
            onAttr.addUpdateRange(range.startVert, range.vertCount);
            onAttr.needsUpdate = true;
          }
        } else {
          const poolInst = lamp.poolIsSidewalk ? meshes.poolSwInst : meshes.poolFlatInst;
          if (poolInst && lamp.poolIndex >= 0) {
            poolInst.setMatrixAt(lamp.poolIndex, _lampHiddenMat);
            poolInst.instanceMatrix.needsUpdate = true;
          }
        }
      }
    });

    this.lampSpatialIndex.clearDirty();
  }

  getKnockableLampSpatialIndex(): AburraLampSpatialIndex {
    return this.lampSpatialIndex;
  }

  setTreeLodScale(scale: number, maxScale = 1.05): void {
    this.treeSystem?.setLodScale(scale, maxScale);
  }

  getTreeSystem(): TreeSystem | null {
    return this.treeSystem;
  }

  updateTrees(
    cameraOrPos: THREE.Camera | { x: number; y: number; z: number },
    nowMs: number
  ): void {
    if (this.treeSystem) {
      this.treeSystem.update(cameraOrPos, nowMs);
    }
  }

  setTreeCameraPos(pos: { x: number; y: number; z: number }): void {
    this.treeSystem?.setCameraPositionUniform(pos);
  }

  consumeTreeShadowRefreshNeeded(): boolean {
    return this.treeSystem ? this.treeSystem.consumeShadowRefreshNeeded() : false;
  }

  setDebugTreeLodColors(enabled: boolean): void {
    this.treeSystem?.setDebugLodColors(enabled);
  }

  getDebugTreeLodColors(): boolean {
    return this.treeSystem?.getDebugLodColors() ?? false;
  }

  setShowNursery(show: boolean, anchorPos?: { x: number; y: number; z: number }): void {
    this.treeSystem?.setShowNursery(show, anchorPos);
  }

  getShowNursery(): boolean {
    return this.treeSystem?.getShowNursery() ?? false;
  }

  getTreeStats(): TreeSystemStats | null {
    return this.treeSystem ? this.treeSystem.getStats() : null;
  }

  getTreeNurseryInfo(): TreeNurseryModelInfo[] {
    return this.treeSystem ? this.treeSystem.getNurseryInfo() : [];
  }

  heightAt(x: number, z: number): number | null {
    return this.streamer.heightAt(x, z);
  }

  sectorNameAt(x: number, z: number): string {
    return this.streamer.sectorNameAt(x, z);
  }

  evaluatePlayerZone(x: number, z: number): PlayableAreaEvaluation {
    return evaluatePlayableArea(this.streamer, x, z, this.regions);
  }

  clampPlayerPosition(
    prevX: number,
    prevZ: number,
    nextX: number,
    nextZ: number,
    out?: BarrierClampResult
  ): BarrierClampResult {
    return clampToPlayableArea(this.streamer, prevX, prevZ, nextX, nextZ, out);
  }

  /**
   * Computes a route over graph.bin typed arrays returning points with `y` already
   * converted from real altitude (`graph.y`) into game Y (`altitude - heightBase`).
   */
  routeBetween(start: AburraLatLng, goal: AburraLatLng): AburraRoutePoint[] {
    const manifest = this.streamer.getManifest();
    const graph = this.streamer.getGraph();
    if (!manifest || !graph) return [];
    return routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, start, goal);
  }

  hasMountedTile(key: string, ring?: 'near' | 'mid'): boolean {
    const rig = this.tileRigs.get(key);
    if (!rig) return false;
    if (ring === 'near') return rig.ring === 'near';
    return true;
  }

  /**
   * Returns true when every near tile is mounted (and its trees are registered if a TreeSystem exists)
   * and every required close-mid tile is mounted.
   */
  countSpawnTilesReady(
    nearKeys: ReadonlyArray<string>,
    midKeys: ReadonlyArray<string>
  ): { ready: number; total: number } {
    let ready = 0;
    const total = nearKeys.length + midKeys.length;
    for (let i = 0; i < nearKeys.length; i++) {
      const rig = this.tileRigs.get(nearKeys[i]);
      if (rig && rig.ring === 'near') {
        if (rig.trees.length === 0 || this.treeSystem !== null) {
          ready++;
        }
      }
    }
    for (let i = 0; i < midKeys.length; i++) {
      if (this.tileRigs.has(midKeys[i])) {
        ready++;
      }
    }
    return { ready, total };
  }

  getPerfCounters(): AburraGeometryPerfCounters {
    const poolStats = this.geometryPool?.getStats();
    return {
      geometryCacheHits: this.geometryCacheHits,
      geometryCacheMisses: this.geometryCacheMisses,
      workerGeometryMsTotal: this.workerGeometryMsTotal,
      meshUploadMsTotal: this.meshUploadMsTotal,
      workerCount: poolStats?.workerCount ?? 0,
      usingWorkers: poolStats?.usingWorkers ?? false,
      pendingAsyncBuilds: this.pendingAsyncBuilds.size,
      queuedUploads: this.readyToUploadQueue.length + (this.activeStagedUpload ? 1 : 0),
      pendingCacheWrites: this.deferredCacheWriteQueue.length,
      avgCachedBundleBytes:
        this.cachedBundleCount > 0 ? this.cachedBundleBytesSum / this.cachedBundleCount : 0,
      cachedBundleCount: this.cachedBundleCount,
      stuckTileEvents: this.stuckTileEvents.slice(),
      zoneTimings: this.buildZoneTimingSummary(),
      workerRelaunchCount: this.workerRelaunchCount,
      workerSlowWarningCount: this.workerSlowWarningCount,
    };
  }

  getStats(): AburraStreamingWorldStats {
    let nearTileRigs = 0;
    let midTileRigs = 0;
    this.tileRigs.forEach((rig) => {
      if (rig.ring === 'near') nearTileRigs++;
      else midTileRigs++;
    });
    return {
      nearTileRigs,
      midTileRigs,
      baseRigs: this.baseRigs.size,
      lodRigs: this.lodRigs.size,
      queuedBuilds:
        this.buildQueue.length +
        this.readyToUploadQueue.length +
        (this.activeStagedUpload ? 1 : 0) +
        this.pendingAsyncBuilds.size,
      geometriesCreated: this.geometriesCreated,
      geometriesDisposed: this.geometriesDisposed,
      activeGeometries: this.geometriesCreated - this.geometriesDisposed,
      activeColliders: this.colliderIndex.size,
      nearRoadSegmentCount: this.nearRoadSegmentsCache.length,
      lastBuildMs: this.lastBuildMs,
      buildsThisFlush: this.buildsThisFlush,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.clearDeferredWriteHandles();
    this.deferredCacheWriteQueue.length = 0;
    this.deferredCacheWriteKeys.clear();
    this.tileDesiredSinceMs.clear();

    this.pendingAsyncBuilds.forEach((p) => {
      p.cancelled = true;
      p.cacheActive = false;
      if (p.cacheTimerId !== null) {
        clearTimeout(p.cacheTimerId);
        p.cacheTimerId = null;
      }
      if (p.requestId !== null && this.geometryPool) {
        this.geometryPool.cancel(p.requestId);
      }
    });
    this.pendingAsyncBuilds.clear();
    this.readyToUploadQueue.length = 0;
    this.readyToUploadKeys.clear();
    this.cancelActiveStagedUpload();
    if (this.ownsGeometryPool && this.geometryPool) {
      this.geometryPool.dispose();
    }

    const tileKeys = Array.from(this.tileRigs.keys());
    for (let i = 0; i < tileKeys.length; i++) this.unloadTile(tileKeys[i]);

    const baseKeys = Array.from(this.baseRigs.keys());
    for (let i = 0; i < baseKeys.length; i++) this.unloadBaseSupertile(baseKeys[i]);

    const lodKeys = Array.from(this.lodRigs.keys());
    for (let i = 0; i < lodKeys.length; i++) this.unloadLodSupertile(lodKeys[i]);

    this.buildQueue.length = 0;
    this.queuedJobsByKey.clear();
    this.nearRoadSegmentsCache.length = 0;
    this.nearRoadNodesCache.length = 0;
    this.nearNodeGameYCache.clear();

    this.roadSurfaceManager.clear();

    if (this.syncPopulationSegments) {
      setDynamicDrivableSegments(null);
      setDynamicSurfaceRoadSegments(null);
      setDynamicSurfaceProvider(null);
      setAburraCatedralLayoutFrame(null);
      setAburraParquePrincipalFrame(null);
    }

    this.debugPolyMat.dispose();
    this.debugCutMat.dispose();
    this.plantaGroundMat.dispose();
    this.plantaBridge1Mat.dispose();
    this.plantaBridge2Mat.dispose();
    this.plantaTunnelMat.dispose();
    this.invariantOverlayMat.dispose();
    if (this.coltejerFlagMaterial) {
      this.coltejerFlagMaterial.dispose();
      this.coltejerFlagMaterial = null;
    }
    if (this.treeSystem) {
      this.rootGroup.remove(this.treeSystem.root);
      if (this.ownsTreeSystem) {
        this.treeSystem.dispose();
      }
      this.treeSystem = null;
      this.ownsTreeSystem = false;
    }
    if (this.grassSystem) {
      this.rootGroup.remove(this.grassSystem.root);
      if (this.ownsGrassSystem) {
        this.grassSystem.dispose();
      }
      this.grassSystem = null;
      this.ownsGrassSystem = false;
    }
    for (let i = 0; i < this.lampSpotPool.length; i++) {
      this.rootGroup.remove(this.lampSpotPool[i]);
      this.rootGroup.remove(this.lampSpotTargets[i]);
      this.lampSpotPool[i].dispose();
    }
    this.lampSpotPool.length = 0;
    this.lampSpotTargets.length = 0;
    this.activeStreetLampsCache.length = 0;
    this.materials.lampPoolLightmap?.clear();

    this.scene.remove(this.rootGroup);
    if (this.ownsMaterials) {
      this.materials.dispose();
    }
  }
}
