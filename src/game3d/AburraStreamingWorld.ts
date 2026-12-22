import * as THREE from 'three';
import { setDynamicSurfaceProvider, setDynamicSurfaceRoadSegments } from '../game/geo';
import { setDynamicDrivableSegments } from '../game/populationStreaming';
import { StaticColliderIndex } from '../game/staticColliderIndex';
import { shouldBuildingChunkCastShadow } from '../game/buildingShadowCull';
import type { RoadNode, RoadSegment } from '../game/types';
import {
  BASE_CELLS_PER_SIDE,
  TERRAIN_MID_SAMPLE_STEP,
  TERRAIN_NEAR_SAMPLE_STEP,
  buildBaseSupertileGeometryData,
  buildLodSupertileGeometryData,
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  buildTileTerrainGeometryDataCore,
  compactBaseSupertileIndices,
  createIndexedBufferGeometry,
  createNonIndexedBufferGeometry,
  type BaseSupertileGeometryData,
  type MetroStationPlacement,
  type NeighborHeightGrids,
  type RawNonIndexedGeometryData,
  type TilePropPlacements,
} from '../world/streaming/aburraGeometry';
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
import type { AburraLatLng, SupertileRing, TileRing } from '../world/streaming/types';
import { ABURRA_LEAF_COLORS } from './aburraPropModels';
import type { AburraMaterialBundle } from './aburraWorldMaterials';
import type { TileTreeInput, TreeNurseryModelInfo, TreeSystem, TreeSystemStats } from './trees/TreeSystem';

export const DEFAULT_MAX_TILES_PER_FRAME = 1;
export const DEFAULT_BUILD_BUDGET_MS = 2.0;

const NEIGHBOR_N = 1;
const NEIGHBOR_S = 2;
const NEIGHBOR_W = 4;
const NEIGHBOR_E = 8;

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
  legacyTreeMeshes: THREE.InstancedMesh[];
  shadowCasters: THREE.Object3D[];
  shadowsActive: boolean;
  junctionDebug?: JunctionDebugData;
  debugGroup?: THREE.Group;
  debugGeometries?: THREE.BufferGeometry[];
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
}

interface LodSupertileRig {
  key: string;
  sx: number;
  sz: number;
  group: THREE.Group;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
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
const _sigPostMat = new THREE.Matrix4();
const _sigLensLocalMat = new THREE.Matrix4();
const _sigLensWorldMat = new THREE.Matrix4();
const _sigLensLocalYs = [0.38, 0.0, -0.38];
const _sigLensColors = [
  new THREE.Color(0xef4444), // red
  new THREE.Color(0x3a2a10), // amber off
  new THREE.Color(0x22c55e), // green
];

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
  private readonly queuedJobKeys = new Set<string>();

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
  private treeSystem: TreeSystem | null = null;
  private ownsTreeSystem = false;
  private lastShadowsEnabled = true;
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

  constructor(options: AburraStreamingWorldOptions) {
    this.scene = options.scene;
    this.streamer = options.streamer;
    this.materials = options.materials;
    this.colliderIndex = options.colliderIndex ?? new StaticColliderIndex();
    this.syncPopulationSegments = options.syncPopulationSegments ?? false;
    this.regions = options.regions;
    this.ownsMaterials = options.ownsMaterials ?? false;
    this.nowMs = options.nowMs ?? nowDefault;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'aburra-streaming-world';
    this.scene.add(this.rootGroup);

    if (this.syncPopulationSegments) {
      setDynamicSurfaceProvider(this.roadSurfaceManager);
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
    if (this.queuedJobKeys.has(jobKey)) {
      const existing = this.buildQueue.find((j) => `${j.kind}:${j.key}` === jobKey);
      if (existing) {
        if (job.priority < existing.priority) existing.priority = job.priority;
        if (job.targetRing) existing.targetRing = job.targetRing;
      }
      return;
    }
    this.queuedJobKeys.add(jobKey);
    this.buildQueue.push(job);
  }

  private computeNeighborGrids(ix: number, iz: number): { grids: NeighborHeightGrids; mask: number } {
    const north = this.streamer.getHeightGrid(`${ix}_${iz - 1}`);
    const south = this.streamer.getHeightGrid(`${ix}_${iz + 1}`);
    const west = this.streamer.getHeightGrid(`${ix - 1}_${iz}`);
    const east = this.streamer.getHeightGrid(`${ix + 1}_${iz}`);
    let mask = 0;
    if (north) mask |= NEIGHBOR_N;
    if (south) mask |= NEIGHBOR_S;
    if (west) mask |= NEIGHBOR_W;
    if (east) mask |= NEIGHBOR_E;
    return { grids: { north, south, west, east }, mask };
  }

  private notifyNeighborsOfHeight(ix: number, iz: number): void {
    const dirs: ReadonlyArray<readonly [number, number]> = [
      [ix, iz - 1],
      [ix, iz + 1],
      [ix - 1, iz],
      [ix + 1, iz],
    ];
    for (let i = 0; i < dirs.length; i++) {
      const nKey = `${dirs[i][0]}_${dirs[i][1]}`;
      const rig = this.tileRigs.get(nKey);
      if (!rig) continue;
      const { mask } = this.computeNeighborGrids(rig.ix, rig.iz);
      if (mask !== rig.neighborMask) {
        this.enqueueJob({ kind: 'terrainNormals', key: nKey, priority: 4 });
      }
    }
  }

  private refreshBaseCutoutForTile(ix: number, iz: number): void {
    const sx = Math.floor(ix / BASE_CELLS_PER_SIDE);
    const sz = Math.floor(iz / BASE_CELLS_PER_SIDE);
    this.refreshBaseCutoutForSupertile(`${sx}_${sz}`);
  }

  private refreshBaseCutoutForSupertile(supertileKey: string): void {
    const rig = this.baseRigs.get(supertileKey);
    if (!rig) return;

    const baseIx = rig.sx * BASE_CELLS_PER_SIDE;
    const baseIz = rig.sz * BASE_CELLS_PER_SIDE;
    let mask = 0;
    for (let cz = 0; cz < BASE_CELLS_PER_SIDE; cz++) {
      for (let cx = 0; cx < BASE_CELLS_PER_SIDE; cx++) {
        if (this.tileRigs.has(`${baseIx + cx}_${baseIz + cz}`)) {
          mask |= 1 << (cz * BASE_CELLS_PER_SIDE + cx);
        }
      }
    }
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

  /**
   * Synchronizes desired ring sets from TileStreamer, unloads evicted/out-of-ring rigs,
   * downgrades colliders cleanly when tiles leave the `near` ring, and queues needed builds.
   */
  syncFromStreamer(): void {
    if (this.disposed) return;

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

    // 1. Unload tile rigs no longer in near/mid
    const tilesToUnload: string[] = [];
    this.tileRigs.forEach((rig, key) => {
      if (!this.desiredTileRings.has(key)) {
        tilesToUnload.push(key);
      }
    });
    for (let i = 0; i < tilesToUnload.length; i++) {
      this.unloadTile(tilesToUnload[i]);
    }

    // 2. Ensure desired near/mid tiles are built or upgraded/downgraded
    this.desiredTileRings.forEach((ring, key) => {
      if (ring === 'none') return;
      const existing = this.tileRigs.get(key);
      if (existing && existing.ring === ring) return;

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
        this.enqueueJob({
          kind: 'tile',
          key,
          targetRing: ring,
          priority: ring === 'near' ? 0 : 1,
        });
      }
    });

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

    // 4. Queue ready base supertiles (far lodVolumes are suppressed because they are
    //    unmasked, oversized, collision-free block boxes that overlap streets and buildings).
    this.desiredSupertileRings.forEach((_, key) => {
      if (!this.baseRigs.has(key) && this.streamer.getBaseGrid(key)) {
        this.enqueueJob({ kind: 'base', key, priority: 2 });
      }
    });

    if (this.populationDirty) {
      this.rebuildNearRoadCaches();
    }
  }

  /**
   * Builds queued geometry rigs within the frame budget (default max 1 fine tile / 2 ms).
   */
  flushBuildQueue(
    maxTiles: number = DEFAULT_MAX_TILES_PER_FRAME,
    maxMs: number = DEFAULT_BUILD_BUDGET_MS
  ): number {
    if (this.disposed || this.buildQueue.length === 0) {
      this.lastBuildMs = 0;
      this.buildsThisFlush = 0;
      return 0;
    }

    this.buildQueue.sort((a, b) => a.priority - b.priority);
    const t0 = this.nowMs();
    let tilesBuilt = 0;
    let totalBuilt = 0;

    while (this.buildQueue.length > 0) {
      const next = this.buildQueue[0];
      if (next.kind === 'tile' && tilesBuilt >= maxTiles) break;
      if (totalBuilt > 0 && this.nowMs() - t0 >= maxMs) break;

      const job = this.buildQueue.shift()!;
      this.queuedJobKeys.delete(`${job.kind}:${job.key}`);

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

    if (this.populationDirty) {
      this.rebuildNearRoadCaches();
    }

    this.lastBuildMs = this.nowMs() - t0;
    this.buildsThisFlush = totalBuilt;
    return totalBuilt;
  }

  /**
   * Builds or rebuilds a single fine tile rig for the specified ring ('near' or 'mid').
   * Public so callers and leak tests can mount tiles deterministically.
   */
  mountTile(key: string, ring: 'near' | 'mid'): boolean {
    const manifest = this.streamer.getManifest();
    const tile = this.streamer.getTile(key);
    const grid = this.streamer.getHeightGrid(key);
    if (!manifest || !tile || !grid) return false;

    // Cleanly dispose any previous rig for this key before mounting the replacement
    if (this.tileRigs.has(key)) {
      this.unloadTile(key);
    }

    const { grids: neighbors, mask: neighborMask } = this.computeNeighborGrids(tile.ix, tile.iz);
    const group = new THREE.Group();
    group.name = `aburra-tile-${key}-${ring}`;
    // Local vertices centered at tile origin avoid float precision jitter across the Valley
    group.position.set(tile.centerX, 0, tile.centerZ);
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const geometries: THREE.BufferGeometry[] = [];
    const instancedMeshes: THREE.InstancedMesh[] = [];
    const legacyTreeMeshes: THREE.InstancedMesh[] = [];
    const shadowCasters: THREE.Object3D[] = [];
    let tileTrees: TileTreeInput[] = [];
    let tileIsParkMask: Uint8Array | null = null;
    const spriteMaterials: THREE.SpriteMaterial[] = [];
    const textures: THREE.Texture[] = [];
    const addMesh = (
      geomData: RawNonIndexedGeometryData | null,
      mat: THREE.Material,
      name: string,
      withLodWinAttr = false,
      renderOrder = 0,
      castShadow = false,
      receiveShadow = true
    ): void => {
      if (!geomData) return;
      const geom = this.trackGeometry(createNonIndexedBufferGeometry(geomData));
      if (withLodWinAttr) addZeroLodWinAttribute(geom);
      geometries.push(geom);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = name;
      mesh.renderOrder = renderOrder;
      mesh.castShadow = castShadow && this.lastShadowsEnabled;
      mesh.receiveShadow = receiveShadow;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      if (castShadow) {
        shadowCasters.push(mesh);
      }
    };

    const mountTileProps = (props: TilePropPlacements): void => {
      const pGeos = this.materials.props;
      if (!pGeos) return;

      if (props.trees.length > 0) {
        tileTrees = props.trees.slice();
        tileIsParkMask = computeIsParkMask(tileTrees, tile.green);
      }

      if (this.treeSystem) {
        if (tileTrees.length > 0) {
          this.treeSystem.registerTile(key, tile.centerX, tile.centerZ, tileTrees, tileIsParkMask);
        }
      } else if (props.trees.length > 0 && this.materials.treeTrunk && this.materials.treeCrown) {
        const count = props.trees.length;
        const trunksInst = new THREE.InstancedMesh(pGeos.trunkGeo, this.materials.treeTrunk, count);
        const crownGeo = ring === 'near' ? pGeos.crownHiGeo : pGeos.crownLoGeo;
        const crownsInst = new THREE.InstancedMesh(crownGeo, this.materials.treeCrown, count);
        trunksInst.name = 'trees-trunks';
        crownsInst.name = 'trees-crowns';
        for (let i = 0; i < count; i++) {
          const t = props.trees[i];
          const hScale = t.isPalm ? t.scale * 1.35 : t.scale;
          _propDummy.position.set(t.x, t.y + 1.9 * hScale, t.z);
          _propDummy.rotation.set(0, t.rotY, 0);
          _propDummy.scale.set(t.scale * (t.isPalm ? 0.78 : 1), hScale, t.scale * (t.isPalm ? 0.78 : 1));
          _propDummy.updateMatrix();
          trunksInst.setMatrixAt(i, _propDummy.matrix);

          _propDummy.position.set(t.x, t.y + 4.15 * hScale, t.z);
          _propDummy.scale.set(
            t.scale * (t.isPalm ? 1.1 : 1.0),
            t.scale * (t.isPalm ? 0.78 : 0.95),
            t.scale * (t.isPalm ? 1.1 : 1.0)
          );
          _propDummy.updateMatrix();
          crownsInst.setMatrixAt(i, _propDummy.matrix);
          crownsInst.setColorAt(i, ABURRA_LEAF_COLORS[t.colorIdx % ABURRA_LEAF_COLORS.length]);
        }
        trunksInst.instanceMatrix.needsUpdate = true;
        crownsInst.instanceMatrix.needsUpdate = true;
        if (crownsInst.instanceColor) crownsInst.instanceColor.needsUpdate = true;
        trunksInst.computeBoundingSphere();
        crownsInst.computeBoundingSphere();
        trunksInst.castShadow = this.lastShadowsEnabled;
        trunksInst.receiveShadow = true;
        crownsInst.castShadow = this.lastShadowsEnabled;
        crownsInst.receiveShadow = true;
        group.add(trunksInst, crownsInst);
        instancedMeshes.push(trunksInst, crownsInst);
        legacyTreeMeshes.push(trunksInst, crownsInst);
        shadowCasters.push(trunksInst, crownsInst);
      }

      if (props.streetLamps.length > 0 && this.materials.iron && this.materials.lampBulb) {
        const count = props.streetLamps.length;
        const lampsInst = new THREE.InstancedMesh(pGeos.lampPoleGeo, this.materials.iron, count);
        const bulbsInst = new THREE.InstancedMesh(pGeos.lampBulbGeo, this.materials.lampBulb, count);
        lampsInst.name = 'street-lamps';
        bulbsInst.name = 'street-lamp-bulbs';
        for (let i = 0; i < count; i++) {
          const lp = props.streetLamps[i];
          _propDummy.position.set(lp.x, lp.y, lp.z);
          _propDummy.rotation.set(0, lp.rotY, 0);
          _propDummy.scale.set(1, 1, 1);
          _propDummy.updateMatrix();
          lampsInst.setMatrixAt(i, _propDummy.matrix);
          bulbsInst.setMatrixAt(i, _propDummy.matrix);
        }
        lampsInst.instanceMatrix.needsUpdate = true;
        bulbsInst.instanceMatrix.needsUpdate = true;
        lampsInst.computeBoundingSphere();
        bulbsInst.computeBoundingSphere();
        lampsInst.castShadow = this.lastShadowsEnabled;
        lampsInst.receiveShadow = true;
        group.add(lampsInst, bulbsInst);
        instancedMeshes.push(lampsInst, bulbsInst);
        shadowCasters.push(lampsInst);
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
        postsInst.castShadow = this.lastShadowsEnabled;
        postsInst.receiveShadow = true;
        trimsInst.castShadow = this.lastShadowsEnabled;
        trimsInst.receiveShadow = true;
        group.add(postsInst, trimsInst, lensesInst);
        instancedMeshes.push(postsInst, trimsInst, lensesInst);
        shadowCasters.push(postsInst, trimsInst);
      }
    };

    let terrainGeom: THREE.BufferGeometry;
    let terrainMesh: THREE.Mesh;
    const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
    const plazaMat = this.materials.plazas ?? this.materials.green;
    const sidewalkMat = this.materials.sidewalks ?? this.materials.tunnelPortals;

    let gradedHeightsY: Float32Array = grid.heightsY;
    let hasSurfaceIndex = false;
    let junctionDebug: JunctionDebugData | undefined;
    const globalGraph = this.streamer.getGraph();

    if (ring === 'near') {
      const bundle = buildTileNearGeometryBundle(
        tile,
        grid,
        manifest.tileSize,
        manifest.heightSpacing,
        neighbors,
        globalGraph
      );
      gradedHeightsY = bundle.gradedHeightsY;
      junctionDebug = bundle.junctionDebug;
      this.roadSurfaceManager.insertTile(bundle.surfaceIndex);
      hasSurfaceIndex = true;
      terrainGeom = this.trackGeometry(createIndexedBufferGeometry(bundle.terrain));
      geometries.push(terrainGeom);
      terrainMesh = new THREE.Mesh(terrainGeom, this.materials.terrain);
      terrainMesh.name = 'terrain';
      terrainMesh.renderOrder = -1;
      terrainMesh.receiveShadow = true;
      terrainMesh.castShadow = false;
      terrainMesh.matrixAutoUpdate = false;
      terrainMesh.updateMatrix();
      group.add(terrainMesh);

      addMesh(bundle.green, this.materials.green, 'green', false, 0, false, true);
      addMesh(bundle.plazas, plazaMat, 'plazas', false, 1, false, true);
      addMesh(bundle.roads, this.materials.roads, 'roads', false, 2, false, true);
      addMesh(
        bundle.intersections ?? null,
        this.materials.intersections ?? this.materials.bridges,
        'intersections',
        false,
        2,
        false,
        true
      );
      addMesh(
        bundle.roadMarkings ?? null,
        this.materials.roadMarkings ?? this.materials.tunnelPortals,
        'road-markings',
        false,
        3,
        false,
        true
      );
      addMesh(bundle.sidewalks, sidewalkMat, 'sidewalks', false, 3, false, true);
      addMesh(bundle.bridges, this.materials.bridges, 'bridges', false, 3, true, true);
      addMesh(bundle.tunnelPortals, this.materials.tunnelPortals, 'tunnel-portals', false, 4, true, true);
      addMesh(bundle.water, this.materials.water, 'water', false, 1, false, false);
      addMesh(bundle.rail, this.materials.rail, 'rail', false, 2, true, true);
      addMesh(bundle.metroStationPlatforms, this.materials.rail, 'metro-stations', false, 3, true, true);
      mountMetroStationLabels(bundle.metroStations, group, spriteMaterials, textures);
      addMesh(bundle.walls, this.materials.walls, 'buildings-walls', false, 0, true, true);
      addMesh(bundle.trim, this.materials.trim, 'buildings-trim', false, 0, false, true);
      addMesh(bundle.roofs, this.materials.roofs, 'buildings-roofs', false, 0, true, true);
      addMesh(bundle.windows, this.materials.windows, 'buildings-windows', false, 0, false, false);
      mountTileProps(bundle.props);
    } else {
      const bundle = buildTileMidGeometryBundle(
        tile,
        grid,
        manifest.tileSize,
        manifest.heightSpacing,
        neighbors,
        globalGraph
      );
      gradedHeightsY = bundle.gradedHeightsY;
      terrainGeom = this.trackGeometry(createIndexedBufferGeometry(bundle.terrain));
      geometries.push(terrainGeom);
      terrainMesh = new THREE.Mesh(terrainGeom, this.materials.terrain);
      terrainMesh.name = 'terrain';
      terrainMesh.renderOrder = -1;
      terrainMesh.receiveShadow = true;
      terrainMesh.castShadow = false;
      terrainMesh.matrixAutoUpdate = false;
      terrainMesh.updateMatrix();
      group.add(terrainMesh);

      addMesh(bundle.green, this.materials.green, 'green', false, 0, false, true);
      addMesh(bundle.plazas, plazaMat, 'plazas', false, 1, false, true);
      addMesh(bundle.roads, this.materials.roads, 'roads', false, 2, false, true);
      addMesh(
        bundle.intersections ?? null,
        this.materials.intersections ?? this.materials.bridges,
        'intersections',
        false,
        2,
        false,
        true
      );
      addMesh(
        bundle.roadMarkings ?? null,
        this.materials.roadMarkings ?? this.materials.tunnelPortals,
        'road-markings',
        false,
        3,
        false,
        true
      );
      addMesh(bundle.sidewalks, sidewalkMat, 'sidewalks', false, 3, false, true);
      addMesh(bundle.bridges, this.materials.bridges, 'bridges', false, 3, true, true);
      addMesh(bundle.water, this.materials.water, 'water', false, 1, false, false);
      addMesh(bundle.rail, this.materials.rail, 'rail', false, 2, true, true);
      addMesh(bundle.buildingsSimple, this.materials.buildingsSimple, 'buildings-simple', true, 0, true, true);
      mountTileProps(bundle.props);
    }

    this.rootGroup.add(group);

    let hasColliders = false;
    let roadChunk: TileRoadGraphChunk | null = null;
    if (ring === 'near') {
      this.colliderIndex.insertTile(key, buildTileStaticColliders(tile));
      hasColliders = true;
      roadChunk = buildTileRoadSegments(tile, manifest.origin);
      this.populationDirty = true;
    }

    const terrainSampleStep =
      ring === 'near' ? TERRAIN_NEAR_SAMPLE_STEP : TERRAIN_MID_SAMPLE_STEP;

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
      legacyTreeMeshes,
      shadowCasters,
      shadowsActive: this.lastShadowsEnabled,
      junctionDebug,
    };
    if (this.showJunctions && junctionDebug) {
      this.attachJunctionDebug(rig);
    }
    this.tileRigs.set(key, rig);

    this.refreshBaseCutoutForTile(tile.ix, tile.iz);
    this.notifyNeighborsOfHeight(tile.ix, tile.iz);
    return true;
  }

  /**
   * Unloads a fine tile rig, disposing all tile-owned BufferGeometries (NEVER shared materials),
   * removing its static colliders, and revealing the base supertile cell beneath it.
   */
  unloadTile(key: string): boolean {
    const rig = this.tileRigs.get(key);
    if (!rig) return false;

    this.tileRigs.delete(key);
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
    rig.legacyTreeMeshes.length = 0;
    rig.shadowCasters.length = 0;
    rig.trees.length = 0;
    rig.isParkMask = null;
    if (this.treeSystem) {
      this.treeSystem.unregisterTile(key);
    }

    if (rig.hasColliders) {
      this.colliderIndex.removeTile(key);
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
    mesh.receiveShadow = true;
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
    if (this.lodRigs.has(key)) {
      this.unloadLodSupertile(key);
    }
    // Intentionally disabled: far LOD volumes have no per-tile cutout mask and generate
    // giant collision-free peach/cream boxes across active streets, hillsides, and buildings.
    return false;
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

  /**
   * Attaches the global procedural TreeSystem after idle generation finishes,
   * removing legacy trunk+sphere meshes and registering all mounted tiles' trees.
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
    this.rootGroup.add(treeSystem.root);

    this.tileRigs.forEach((rig) => {
      for (let i = 0; i < rig.legacyTreeMeshes.length; i++) {
        const legacy = rig.legacyTreeMeshes[i];
        rig.group.remove(legacy);
        legacy.dispose();
        const idx = rig.instancedMeshes.indexOf(legacy);
        if (idx >= 0) rig.instancedMeshes.splice(idx, 1);
        const sIdx = rig.shadowCasters.indexOf(legacy);
        if (sIdx >= 0) rig.shadowCasters.splice(sIdx, 1);
      }
      rig.legacyTreeMeshes.length = 0;
      if (rig.trees.length > 0) {
        treeSystem.registerTile(rig.key, rig.centerX, rig.centerZ, rig.trees, rig.isParkMask);
      }
    });
    treeSystem.setShadowsEnabled(this.lastShadowsEnabled);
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
    shadowsEnabled: boolean
  ): void {
    this.lastShadowsEnabled = shadowsEnabled;
    if (this.treeSystem) {
      this.treeSystem.setShadowsEnabled(shadowsEnabled);
    }
    const tileSize = this.streamer.getManifest()?.tileSize ?? 500;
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
      if (rig.shadowsActive === castSh) return;
      rig.shadowsActive = castSh;
      const casters = rig.shadowCasters;
      for (let i = 0; i < casters.length; i++) {
        casters[i].castShadow = castSh;
      }
    });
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
      queuedBuilds: this.buildQueue.length,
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

    const tileKeys = Array.from(this.tileRigs.keys());
    for (let i = 0; i < tileKeys.length; i++) this.unloadTile(tileKeys[i]);

    const baseKeys = Array.from(this.baseRigs.keys());
    for (let i = 0; i < baseKeys.length; i++) this.unloadBaseSupertile(baseKeys[i]);

    const lodKeys = Array.from(this.lodRigs.keys());
    for (let i = 0; i < lodKeys.length; i++) this.unloadLodSupertile(lodKeys[i]);

    this.buildQueue.length = 0;
    this.queuedJobKeys.clear();
    this.nearRoadSegmentsCache.length = 0;
    this.nearRoadNodesCache.length = 0;
    this.nearNodeGameYCache.clear();

    this.roadSurfaceManager.clear();

    if (this.syncPopulationSegments) {
      setDynamicDrivableSegments(null);
      setDynamicSurfaceRoadSegments(null);
      setDynamicSurfaceProvider(null);
    }

    this.debugPolyMat.dispose();
    this.debugCutMat.dispose();
    if (this.treeSystem) {
      this.rootGroup.remove(this.treeSystem.root);
      if (this.ownsTreeSystem) {
        this.treeSystem.dispose();
      }
      this.treeSystem = null;
      this.ownsTreeSystem = false;
    }
    this.scene.remove(this.rootGroup);
    if (this.ownsMaterials) {
      this.materials.dispose();
    }
  }
}
