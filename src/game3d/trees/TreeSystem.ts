import * as THREE from 'three';
import type { LampPoolLightmapUniforms } from '../lampPoolLightmap';
import { isAabbInFrustumPlanes, ZOOM_LOD_LIMITS } from '../zoomAwareLod';
import {
  buildTreeBufferGeometry,
  generateAllTreeModels,
  generateTreeModel,
  type GeneratedTreeModel,
} from './treeGenerator';
import {
  bakeTreeImpostorAtlas,
  bakeTreeImpostorAtlasAsync,
  computeImpostorAtlasLayout,
  computeImpostorTileSizePx,
  createFallbackImpostorAtlas,
  createImpostorAtlasFromMipmaps,
  type BakedTreeImpostorAtlas,
  type ImpostorAtlasLayout,
  type ImpostorModelMetric,
} from './treeImpostorBaker';
import {
  TREE_CATALOG_VERSION,
  TREE_GENERATOR_VERSION,
  computeTreeCacheKey,
  loadCachedTreeAssets,
  saveCachedTreeAssets,
  type CachedTreeAssets,
  type TreeCacheStore,
} from './treeCache';
import {
  computeTreeLodSeed,
  createTreeMaterialSet,
  type TreeEnvironmentParams,
  type TreeMaterialSet,
} from './treeMaterials';
import {
  TREE_CLASSIFY_IDLE_MOVE_M,
  TREE_CLASSIFY_MARGIN_M,
  TREE_CLASSIFY_ROT_DEG,
  TREE_FRUSTUM_PAD_M,
  TREE_LOD0_DIST_M,
  TREE_LOD0_FADE_START_M,
  TREE_LOD1_DIST_M,
  TREE_LOD1_FADE_START_M,
  TREE_MAX_PROP_DIST_M,
  TREE_MODEL_COUNT,
  TREE_SHADOW_DIST_M,
  TREE_SPECIES_LIST,
  TREE_VARIANTS_PER_SPECIES,
  GUAYACAN_MIN_SPACING_M,
  computeTreeInstanceParams,
  isGuayacanModelIndex,
  selectNonGuayacanFallbackModel,
  selectTreeModelBySpeciesId,
  selectTreeModelForInstance,
} from './treeSpecies';
import {
  buildFoliageAtlasFromMipmaps,
  createFoliageAtlasMipmapsAsync,
  createFoliageAtlasTexture,
  yieldTreeTaskFrame,
  type MipLevelData,
} from './treeTextures';
import type { TreeWorkerRequest, TreeWorkerResponse } from './treeWorker';

export interface TileTreeInput {
  x: number;
  y: number;
  z: number;
  scale: number;
  isPalm: boolean;
  rotY: number;
  colorIdx: number;
  speciesId?: string;
}

export interface TreeNurseryModelInfo {
  modelIndex: number;
  speciesId: string;
  displayName: string;
  variantIndex: number;
  lod0Tris: number;
  lod1Tris: number;
  lod2Tris: number;
}

export interface TreeSystemStats {
  catalogBuildMs: number;
  impostorBakeMs: number;
  impostorVramMb: number;
  impostorCombinedAtlas: boolean;
  registeredTrees: number;
  registeredTiles: number;
  checkedTilesLastClassify: number;
  lod0Count: number;
  lod1Count: number;
  lod1ShadowCount: number;
  lod2Count: number;
  lod2BufferSlots: number;
  lod2FreeSlots: number;
  drawCalls: number;
  maxDrawCalls: number;
  shadowOnlyDrawCalls: number;
  lastClassifyMs: number;
  lastClassifyBytes: number;
  totalClassifies: number;
  totalUploadedBytes: number;
  classifiesPerSec: number;
  uploadKbPerSec: number;
  capacityTotal: number;
  speciesCount: number;
  modelCount: number;
  impostorTileSizePx: number;
  debugLodColors: boolean;
}

export interface TreeLodPresence {
  lod0: boolean;
  lod1: boolean;
  lod2: boolean;
  lod1Shadow: boolean;
}

/**
 * Pure distance classification rule shared by `TreeSystem.update` and tests.
 * Inside each fade band `[start - margin, end + margin]`, the tree exists in BOTH neighboring LODs.
 */
export function classifyTreeLodPresence(
  distXZ: number,
  lod0FadeStart = TREE_LOD0_FADE_START_M,
  lod0End = TREE_LOD0_DIST_M,
  lod1FadeStart = TREE_LOD1_FADE_START_M,
  lod1End = TREE_LOD1_DIST_M,
  maxDist = TREE_MAX_PROP_DIST_M,
  shadowDist = TREE_SHADOW_DIST_M,
  margin = TREE_CLASSIFY_MARGIN_M
): TreeLodPresence {
  const lod0 = distXZ <= lod0End + margin;
  const lod1 = distXZ >= lod0FadeStart - margin && distXZ <= lod1End + margin;
  const lod2 = distXZ >= lod1FadeStart - margin && distXZ <= maxDist + margin;
  const lod1Shadow = distXZ >= lod0FadeStart - margin && distXZ <= shadowDist + margin;
  return { lod0, lod1, lod2, lod1Shadow };
}

interface FreeRange {
  start: number;
  length: number;
}

interface StoredTileRecord {
  key: string;
  keyHash: number;
  count: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  maxTreeHeight: number;
  lod2Start: number;
  lod2Count: number;
  lastVisitStamp: number;
  gridCells: number[];
  modelIds: Uint8Array;
  posX: Float32Array;
  posY: Float32Array;
  posZ: Float32Array;
  scale: Float32Array;
  rotY: Float32Array;
  /** Precomputed 9 entries (col-major 3x3 scaled rotation) per tree for zero-trig updates */
  rotMat9: Float32Array;
  tintR: Float32Array;
  tintG: Float32Array;
  tintB: Float32Array;
  lodSeed: Float32Array;
  /** Compact 4x4 spatial sub-cells within the tile so 197m classify skips distant quarters of 500m tiles */
  subCellCount: number;
  subCellStart: Int32Array;
  subCellLen: Int32Array;
  subCellMinX: Float32Array;
  subCellMaxX: Float32Array;
  subCellMinZ: Float32Array;
  subCellMaxZ: Float32Array;
  /** Interleaved world [x, z] pairs of accepted guayacanes in this tile for cross-tile spacing checks */
  guayacanXZ: Float32Array;
}

interface PoolGrowthState {
  capacity: number;
  count: number;
}

const TILE_GRID_CELL_M = 500;
const TILE_GRID_OFFSET = 32768;
const TILE_GRID_STRIDE = 65536;
const POOL_BLOCK_SIZE = 128;
const LOD2_MIN_GROW_BLOCK = 1024;
const INITIAL_LOD0_CAP = 64;
const INITIAL_LOD1_CAP = 128;
const INITIAL_LOD1_SHADOW_CAP = 64;
const INITIAL_LOD2_CAP = 1024;
const TILE_SUB_GRID = 4;
const TILE_SUB_CELLS = TILE_SUB_GRID * TILE_SUB_GRID;
const COS_ROT_TRIGGER = Math.cos((TREE_CLASSIFY_ROT_DEG * Math.PI) / 180);
const STAT_WINDOW_MS = 1000;
const STAT_HISTORY_CAP = 128;

/**
 * Normalizes LOD1 vertex color luminance against LOD0 (separately for leaves vs wood)
 * directly on the GPU BufferGeometry without modifying treeGenerator.ts.
 */
function matchLod1LuminanceToLod0(
  lod0: GeneratedTreeModel['lod0'],
  lod1: GeneratedTreeModel['lod1'],
  lod1Geo: THREE.BufferGeometry
): void {
  const calc = (raw: GeneratedTreeModel['lod0']) => {
    let lSum = 0;
    let lCnt = 0;
    let wSum = 0;
    let wCnt = 0;
    const cols = raw.colors;
    const isLeaf = raw.isLeaf;
    const count = isLeaf.length;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const lum = 0.2126 * cols[o] + 0.7152 * cols[o + 1] + 0.0722 * cols[o + 2];
      if (isLeaf[i] > 0.5) {
        lSum += lum;
        lCnt++;
      } else {
        wSum += lum;
        wCnt++;
      }
    }
    return {
      leaf: lCnt > 0 ? lSum / lCnt : 0,
      wood: wCnt > 0 ? wSum / wCnt : 0,
    };
  };
  const a0 = calc(lod0);
  const a1 = calc(lod1);
  const leafScale = a0.leaf > 1e-4 && a1.leaf > 1e-4 ? Math.max(0.75, Math.min(1.25, a0.leaf / a1.leaf)) : 1;
  const woodScale = a0.wood > 1e-4 && a1.wood > 1e-4 ? Math.max(0.75, Math.min(1.25, a0.wood / a1.wood)) : 1;
  if (Math.abs(leafScale - 1) < 0.01 && Math.abs(woodScale - 1) < 0.01) return;

  const colAttr = lod1Geo.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!colAttr) return;
  const arr = colAttr.array as Float32Array;
  const isLeaf = lod1.isLeaf;
  for (let i = 0; i < isLeaf.length; i++) {
    const s = isLeaf[i] > 0.5 ? leafScale : woodScale;
    const o = i * 3;
    arr[o] = Math.min(1, arr[o] * s);
    arr[o + 1] = Math.min(1, arr[o + 1] * s);
    arr[o + 2] = Math.min(1, arr[o + 2] * s);
  }
  colAttr.needsUpdate = true;
}

function roundUpBlock(needed: number, block: number): number {
  return Math.max(block, Math.ceil(needed / block) * block);
}

function hashString32(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function gridCellKey(cx: number, cz: number): number {
  return (cx + TILE_GRID_OFFSET) * TILE_GRID_STRIDE + (cz + TILE_GRID_OFFSET);
}

function createImpostorQuadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
  // Pivot at base center (y in [0, 1], x in [-0.5, 0.5])
  geo.translate(0, 0.5, 0);
  return geo;
}

/** Creates a lightweight geometry wrapper sharing base vertex attributes while owning its own instanced attributes. */
function createInstancedGeometryWrapper(baseGeo: THREE.BufferGeometry, lodSeedAttr: THREE.InstancedBufferAttribute): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const name of Object.keys(baseGeo.attributes)) {
    geo.setAttribute(name, baseGeo.attributes[name]);
  }
  if (baseGeo.index) {
    geo.setIndex(baseGeo.index);
  }
  geo.boundingBox = baseGeo.boundingBox;
  geo.boundingSphere = baseGeo.boundingSphere;
  geo.setAttribute('aLodSeed', lodSeedAttr);
  return geo;
}

/**
 * Disposes a wrapper geometry created by `createInstancedGeometryWrapper` without
 * deleting the shared vertex/index GPU buffers owned by `baseGeo`. Calling
 * `wrapper.dispose()` directly invokes `gl.deleteBuffer()` on every shared attribute
 * while sibling pool meshes (e.g., `tree-lod1-*` when `tree-lod1-shadow-*` grows)
 * still hold cached VAOs pointing at the deleted buffers, causing them to vanish.
 */
function disposeInstancedGeometryWrapper(geo: THREE.BufferGeometry): void {
  for (const name of Object.keys(geo.attributes)) {
    if (name !== 'aLodSeed') {
      geo.deleteAttribute(name);
    }
  }
  geo.setIndex(null);
  geo.dispose();
}

function computeRotMat9(
  out: Float32Array,
  idx: number,
  scale: number,
  rotY: number,
  tiltX: number,
  tiltZ: number
): void {
  const cy = Math.cos(rotY);
  const sy = Math.sin(rotY);
  const cx = Math.cos(tiltX);
  const sx = Math.sin(tiltX);
  const cz = Math.cos(tiltZ);
  const sz = Math.sin(tiltZ);

  const o = idx * 9;
  out[o] = (cy * cz + sy * sx * sz) * scale;
  out[o + 1] = cx * sz * scale;
  out[o + 2] = (-sy * cz + cy * sx * sz) * scale;
  out[o + 3] = (-cy * sz + sy * sx * cz) * scale;
  out[o + 4] = cx * cz * scale;
  out[o + 5] = (sy * sz + cy * sx * cz) * scale;
  out[o + 6] = sy * cx * scale;
  out[o + 7] = -sx * scale;
  out[o + 8] = cy * cx * scale;
}

function setInstanceMatrixFromRot9(
  arr: Float32Array,
  idx: number,
  px: number,
  py: number,
  pz: number,
  rotMat9: Float32Array,
  srcIdx: number
): void {
  const s = srcIdx * 9;
  const o = idx * 16;
  arr[o] = rotMat9[s];
  arr[o + 1] = rotMat9[s + 1];
  arr[o + 2] = rotMat9[s + 2];
  arr[o + 3] = 0;
  arr[o + 4] = rotMat9[s + 3];
  arr[o + 5] = rotMat9[s + 4];
  arr[o + 6] = rotMat9[s + 5];
  arr[o + 7] = 0;
  arr[o + 8] = rotMat9[s + 6];
  arr[o + 9] = rotMat9[s + 7];
  arr[o + 10] = rotMat9[s + 8];
  arr[o + 11] = 0;
  arr[o + 12] = px;
  arr[o + 13] = py;
  arr[o + 14] = pz;
  arr[o + 15] = 1;
}

function setInstanceMatrixScaleOnly(
  arr: Float32Array,
  idx: number,
  px: number,
  py: number,
  pz: number,
  scale: number
): void {
  const o = idx * 16;
  arr[o] = scale;
  arr[o + 1] = 0;
  arr[o + 2] = 0;
  arr[o + 3] = 0;
  arr[o + 4] = 0;
  arr[o + 5] = scale;
  arr[o + 6] = 0;
  arr[o + 7] = 0;
  arr[o + 8] = 0;
  arr[o + 9] = 0;
  arr[o + 10] = scale;
  arr[o + 11] = 0;
  arr[o + 12] = px;
  arr[o + 13] = py;
  arr[o + 14] = pz;
  arr[o + 15] = 1;
}

function markAttrRange(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, startElem: number, countElem: number): void {
  if (countElem <= 0) return;
  const anyAttr = attr as THREE.BufferAttribute;
  if (typeof anyAttr.clearUpdateRanges === 'function') {
    anyAttr.clearUpdateRanges();
    anyAttr.addUpdateRange(startElem, countElem);
  }
  attr.needsUpdate = true;
}

export class TreeSystem {
  readonly root = new THREE.Group();
  readonly models: GeneratedTreeModel[];
  readonly catalogBuildMs: number;
  readonly impostorBakeMs: number;
  readonly usedCache: boolean;
  readonly isFallback: boolean;

  private readonly foliageAtlas: THREE.Texture;
  private readonly materials: TreeMaterialSet;
  private readonly impostorAtlas: BakedTreeImpostorAtlas;
  private readonly impostorMaterial: THREE.ShaderMaterial;

  private readonly lod0Geos: THREE.BufferGeometry[] = [];
  private readonly lod1Geos: THREE.BufferGeometry[] = [];
  private readonly modelHeights = new Float32Array(TREE_MODEL_COUNT);
  private readonly impostorBaseGeo: THREE.BufferGeometry;

  private readonly lod0Meshes: THREE.InstancedMesh[] = [];
  private readonly lod1Meshes: THREE.InstancedMesh[] = [];
  private readonly lod1ShadowMeshes: THREE.InstancedMesh[] = [];
  private readonly lod0PoolState: PoolGrowthState[] = [];
  private readonly lod1PoolState: PoolGrowthState[] = [];
  private readonly lod1ShadowPoolState: PoolGrowthState[] = [];
  private readonly lod0SeedAttrs: THREE.InstancedBufferAttribute[] = [];
  private readonly lod1SeedAttrs: THREE.InstancedBufferAttribute[] = [];
  private readonly lod1ShadowSeedAttrs: THREE.InstancedBufferAttribute[] = [];

  private lod2Mesh: THREE.InstancedMesh;
  private lod2PoolState: PoolGrowthState = { capacity: INITIAL_LOD2_CAP, count: 0 };
  private lod2FreeList: FreeRange[] = [];
  private lod2HighWater = 0;
  private lod2FreeSlotTotal = 0;
  private lod2ModelIdAttr!: THREE.InstancedBufferAttribute;
  private lod2RotYAttr!: THREE.InstancedBufferAttribute;
  private lod2SizeAttr!: THREE.InstancedBufferAttribute;
  private lod2MinYAttr!: THREE.InstancedBufferAttribute;
  private lod2TintAttr!: THREE.InstancedBufferAttribute;
  private lod2NoFadeAttr!: THREE.InstancedBufferAttribute;
  private lod2SeedAttr!: THREE.InstancedBufferAttribute;

  private readonly tiles = new Map<string, StoredTileRecord>();
  private readonly tileGrid = new Map<number, StoredTileRecord[]>();
  private visitStamp = 1;
  private totalRegisteredTrees = 0;
  private dirty = true;
  private hasClassifiedOnce = false;

  private lastClassifyMs = 0;
  private lastClassifyBytes = 0;
  private checkedTilesLastClassify = 0;
  private lastCamX = Infinity;
  private lastCamY = Infinity;
  private lastCamZ = Infinity;
  private lastCamFwdX = 0;
  private lastCamFwdY = 0;
  private lastCamFwdZ = -1;
  private hasLastCamFwd = false;
  private lastLod0Count = 0;
  private lastLod1Count = 0;
  private lastLod1ShadowCount = 0;
  private totalClassifies = 0;
  private totalUploadedBytes = 0;

  // Rolling 1-second stats ring buffer
  private readonly statTimes = new Float64Array(STAT_HISTORY_CAP);
  private readonly statBytes = new Float64Array(STAT_HISTORY_CAP);
  private statWrite = 0;
  private statCount = 0;
  private lastStatsNowMs = 0;

  // Shadow state & change detection
  private shadowsEnabled = true;
  private lodScale = 1.0;
  private lastShadowSetHash = 0;
  private lastShadowSetCount = -1;
  private shadowRefreshNeeded = false;
  private sunDirX = 0.45;
  private sunDirY = 0.78;
  private sunDirZ = 0.42;

  // Nursery ("Vivero") inspection row group
  private nurseryGroup: THREE.Group | null = null;
  private readonly nurseryMats: THREE.Material[] = [];

  // Reusable scratch buffers for zero-GC classification
  private readonly lod0Write = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod1Write = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod1ShadowWrite = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod0MatArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1MatArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1ShadowMatArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod0ColArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1ColArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod0SeedArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1SeedArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1ShadowSeedArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly frustumPlanes = new Float32Array(24);
  private readonly _projScreenMatrix = new THREE.Matrix4();
  private readonly _frustum = new THREE.Frustum();
  private readonly _camPosScratch = new THREE.Vector3();
  private readonly _camFwdScratch = new THREE.Vector3();

  constructor(options: {
    renderer?: THREE.WebGLRenderer | null;
    maxAnisotropy?: number;
    enableAlphaToCoverage?: boolean;
    pregeneratedModels?: GeneratedTreeModel[];
    pregeneratedFoliageAtlas?: THREE.Texture;
    pregeneratedImpostorAtlas?: BakedTreeImpostorAtlas;
    pregeneratedGeos?: { lod0: THREE.BufferGeometry[]; lod1: THREE.BufferGeometry[] };
    skipPoolBuild?: boolean;
    catalogBuildMs?: number;
    usedCache?: boolean;
    isFallback?: boolean;
  } = {}) {
    this.root.name = 'aburra-tree-system';
    this.usedCache = options.usedCache ?? false;
    this.isFallback = options.isFallback ?? false;

    const tCat0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.models = options.pregeneratedModels ?? generateAllTreeModels();
    this.catalogBuildMs =
      options.catalogBuildMs ??
      (options.pregeneratedModels
        ? 0
        : (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tCat0);

    const aniso = options.maxAnisotropy ?? 4;
    this.foliageAtlas = options.pregeneratedFoliageAtlas ?? createFoliageAtlasTexture(aniso);
    const useA2C =
      options.enableAlphaToCoverage ??
      Boolean(options.renderer?.capabilities?.isWebGL2 && options.renderer?.getContextAttributes()?.antialias);
    this.materials = createTreeMaterialSet(this.foliageAtlas, useA2C);

    if (options.pregeneratedImpostorAtlas) {
      this.impostorAtlas = options.pregeneratedImpostorAtlas;
    } else if (options.renderer) {
      this.impostorAtlas = bakeTreeImpostorAtlas(options.renderer, this.models, this.foliageAtlas);
    } else {
      this.impostorAtlas = createFallbackImpostorAtlas(this.models);
    }
    this.impostorBakeMs = this.impostorAtlas.bakeMs;

    this.impostorMaterial = this.materials.createImpostorMaterial(
      this.impostorAtlas.colorTexture,
      this.impostorAtlas.normalTexture,
      this.impostorAtlas.layout
    );

    this.impostorBaseGeo = createImpostorQuadGeometry();

    if (!options.skipPoolBuild) {
      // 24 LOD0 + 24 LOD1 + 24 LOD1 shadow-only InstancedMeshes
      for (let m = 0; m < TREE_MODEL_COUNT; m++) {
        const g0 = options.pregeneratedGeos
          ? options.pregeneratedGeos.lod0[m]
          : buildTreeBufferGeometry(this.models[m].lod0);
        const g1 = options.pregeneratedGeos
          ? options.pregeneratedGeos.lod1[m]
          : (() => {
              const built = buildTreeBufferGeometry(this.models[m].lod1);
              matchLod1LuminanceToLod0(this.models[m].lod0, this.models[m].lod1, built);
              return built;
            })();
        this.initModelPoolSlot(m, g0, g1);
      }
    }

    // 1 shared static LOD2 impostor InstancedMesh -> 49 main-pass draw calls max (<= 70)
    this.lod2Mesh = this.createImpostorPoolMesh(INITIAL_LOD2_CAP);
    this.root.add(this.lod2Mesh);
  }

  /** Registers one model's prebuilt LOD0/LOD1 geometries and instantiates its pooled meshes. */
  initModelPoolSlot(m: number, g0: THREE.BufferGeometry, g1: THREE.BufferGeometry): void {
    this.lod0Geos[m] = g0;
    this.lod1Geos[m] = g1;
    this.modelHeights[m] = Math.max(1.0, this.models[m].lod0.bboxMax[1] - this.models[m].lod0.bboxMin[1]);

    const m0 = this.createStandardPoolMesh(
      g0,
      this.materials.lod0Material,
      INITIAL_LOD0_CAP,
      true,
      true,
      `tree-lod0-${m}`
    );
    const m1 = this.createStandardPoolMesh(
      g1,
      this.materials.lod1Material,
      INITIAL_LOD1_CAP,
      false,
      true,
      `tree-lod1-${m}`
    );
    const ms = this.createShadowOnlyPoolMesh(g1, INITIAL_LOD1_SHADOW_CAP, `tree-lod1-shadow-${m}`);

    this.lod0Meshes[m] = m0.mesh;
    this.lod1Meshes[m] = m1.mesh;
    this.lod1ShadowMeshes[m] = ms.mesh;
    this.lod0SeedAttrs[m] = m0.seedAttr;
    this.lod1SeedAttrs[m] = m1.seedAttr;
    this.lod1ShadowSeedAttrs[m] = ms.seedAttr;
    this.lod0PoolState[m] = { capacity: INITIAL_LOD0_CAP, count: 0 };
    this.lod1PoolState[m] = { capacity: INITIAL_LOD1_CAP, count: 0 };
    this.lod1ShadowPoolState[m] = { capacity: INITIAL_LOD1_SHADOW_CAP, count: 0 };
    this.root.add(m0.mesh);
    this.root.add(m1.mesh);
    this.root.add(ms.mesh);
  }

  private createStandardPoolMesh(
    baseGeo: THREE.BufferGeometry,
    mat: THREE.MeshLambertMaterial,
    capacity: number,
    castShadow: boolean,
    receiveShadow: boolean,
    name: string
  ): { mesh: THREE.InstancedMesh; seedAttr: THREE.InstancedBufferAttribute } {
    const seedAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    seedAttr.setUsage(THREE.DynamicDrawUsage);
    const geo = createInstancedGeometryWrapper(baseGeo, seedAttr);
    const mesh = new THREE.InstancedMesh(geo, mat, capacity);
    mesh.name = name;
    mesh.count = 0;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const colArr = new Float32Array(capacity * 3);
    colArr.fill(1.0);
    const colAttr = new THREE.InstancedBufferAttribute(colArr, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = colAttr;
    if (castShadow) {
      mesh.customDepthMaterial = this.materials.lod0DepthMaterial;
    }
    return { mesh, seedAttr };
  }

  private createShadowOnlyPoolMesh(
    baseGeo: THREE.BufferGeometry,
    capacity: number,
    name: string
  ): { mesh: THREE.InstancedMesh; seedAttr: THREE.InstancedBufferAttribute } {
    const seedAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    seedAttr.setUsage(THREE.DynamicDrawUsage);
    const geo = createInstancedGeometryWrapper(baseGeo, seedAttr);
    const mesh = new THREE.InstancedMesh(geo, this.materials.shadowOnlyMaterial, capacity);
    mesh.name = name;
    mesh.count = 0;
    mesh.castShadow = this.shadowsEnabled;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.customDepthMaterial = this.materials.lod1ShadowDepthMaterial;
    return { mesh, seedAttr };
  }

  private createImpostorPoolMesh(capacity: number): THREE.InstancedMesh {
    const geo = this.impostorBaseGeo.clone();
    const modelIdArr = new Float32Array(capacity);
    const rotYArr = new Float32Array(capacity);
    const sizeArr = new Float32Array(capacity * 2);
    const minYArr = new Float32Array(capacity);
    const tintArr = new Float32Array(capacity * 3);
    tintArr.fill(1.0);
    const noFadeArr = new Float32Array(capacity);
    const seedArr = new Float32Array(capacity);

    this.lod2ModelIdAttr = new THREE.InstancedBufferAttribute(modelIdArr, 1);
    this.lod2RotYAttr = new THREE.InstancedBufferAttribute(rotYArr, 1);
    this.lod2SizeAttr = new THREE.InstancedBufferAttribute(sizeArr, 2);
    this.lod2MinYAttr = new THREE.InstancedBufferAttribute(minYArr, 1);
    this.lod2TintAttr = new THREE.InstancedBufferAttribute(tintArr, 3);
    this.lod2NoFadeAttr = new THREE.InstancedBufferAttribute(noFadeArr, 1);
    this.lod2SeedAttr = new THREE.InstancedBufferAttribute(seedArr, 1);

    this.lod2ModelIdAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2RotYAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2SizeAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2MinYAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2TintAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2NoFadeAttr.setUsage(THREE.StaticDrawUsage);
    this.lod2SeedAttr.setUsage(THREE.StaticDrawUsage);

    geo.setAttribute('aModelId', this.lod2ModelIdAttr);
    geo.setAttribute('aTreeRotY', this.lod2RotYAttr);
    geo.setAttribute('aImpostorSize', this.lod2SizeAttr);
    geo.setAttribute('aImpostorMinY', this.lod2MinYAttr);
    geo.setAttribute('aTintColor', this.lod2TintAttr);
    geo.setAttribute('aNoFade', this.lod2NoFadeAttr);
    geo.setAttribute('aLodSeed', this.lod2SeedAttr);

    const mesh = new THREE.InstancedMesh(geo, this.impostorMaterial, capacity);
    mesh.name = 'tree-lod2-impostors';
    mesh.count = 0;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    return mesh;
  }

  private growStandardPoolCopy(lod: 0 | 1, modelIdx: number, needed: number, written: number): void {
    const state = lod === 0 ? this.lod0PoolState[modelIdx] : this.lod1PoolState[modelIdx];
    if (needed <= state.capacity) return;

    const newCap = roundUpBlock(Math.max(needed, state.capacity * 2), POOL_BLOCK_SIZE);
    const oldMesh = lod === 0 ? this.lod0Meshes[modelIdx] : this.lod1Meshes[modelIdx];
    const oldSeedAttr = lod === 0 ? this.lod0SeedAttrs[modelIdx] : this.lod1SeedAttrs[modelIdx];
    const geo = lod === 0 ? this.lod0Geos[modelIdx] : this.lod1Geos[modelIdx];
    const mat = lod === 0 ? this.materials.lod0Material : this.materials.lod1Material;
    const created = this.createStandardPoolMesh(
      geo,
      mat,
      newCap,
      lod === 0 && this.shadowsEnabled,
      true,
      oldMesh.name
    );
    const newMesh = created.mesh;
    if (written > 0) {
      const oldMat = oldMesh.instanceMatrix.array as Float32Array;
      const newMat = newMesh.instanceMatrix.array as Float32Array;
      newMat.set(oldMat.subarray(0, written * 16));
      const oldCol = oldMesh.instanceColor!.array as Float32Array;
      const newCol = newMesh.instanceColor!.array as Float32Array;
      newCol.set(oldCol.subarray(0, written * 3));
      (created.seedAttr.array as Float32Array).set((oldSeedAttr.array as Float32Array).subarray(0, written));
    }
    if (lod === 0) {
      newMesh.customDepthMaterial = this.materials.lod0DepthMaterial;
      this.lod0Meshes[modelIdx] = newMesh;
      this.lod0SeedAttrs[modelIdx] = created.seedAttr;
      this.lod0MatArrs[modelIdx] = newMesh.instanceMatrix.array as Float32Array;
      this.lod0ColArrs[modelIdx] = newMesh.instanceColor!.array as Float32Array;
      this.lod0SeedArrs[modelIdx] = created.seedAttr.array as Float32Array;
    } else {
      this.lod1Meshes[modelIdx] = newMesh;
      this.lod1SeedAttrs[modelIdx] = created.seedAttr;
      this.lod1MatArrs[modelIdx] = newMesh.instanceMatrix.array as Float32Array;
      this.lod1ColArrs[modelIdx] = newMesh.instanceColor!.array as Float32Array;
      this.lod1SeedArrs[modelIdx] = created.seedAttr.array as Float32Array;
    }
    this.root.remove(oldMesh);
    disposeInstancedGeometryWrapper(oldMesh.geometry);
    oldMesh.dispose();
    this.root.add(newMesh);
    state.capacity = newCap;
  }

  private growShadowPoolCopy(modelIdx: number, needed: number, written: number): void {
    const state = this.lod1ShadowPoolState[modelIdx];
    if (needed <= state.capacity) return;

    const newCap = roundUpBlock(Math.max(needed, state.capacity * 2), POOL_BLOCK_SIZE);
    const oldMesh = this.lod1ShadowMeshes[modelIdx];
    const oldSeedAttr = this.lod1ShadowSeedAttrs[modelIdx];
    const created = this.createShadowOnlyPoolMesh(this.lod1Geos[modelIdx], newCap, oldMesh.name);
    const newMesh = created.mesh;
    if (written > 0) {
      const oldMat = oldMesh.instanceMatrix.array as Float32Array;
      const newMat = newMesh.instanceMatrix.array as Float32Array;
      newMat.set(oldMat.subarray(0, written * 16));
      (created.seedAttr.array as Float32Array).set((oldSeedAttr.array as Float32Array).subarray(0, written));
    }
    this.lod1ShadowMeshes[modelIdx] = newMesh;
    this.lod1ShadowSeedAttrs[modelIdx] = created.seedAttr;
    this.lod1ShadowMatArrs[modelIdx] = newMesh.instanceMatrix.array as Float32Array;
    this.lod1ShadowSeedArrs[modelIdx] = created.seedAttr.array as Float32Array;
    this.root.remove(oldMesh);
    disposeInstancedGeometryWrapper(oldMesh.geometry);
    oldMesh.dispose();
    this.root.add(newMesh);
    state.capacity = newCap;
  }

  private ensureLod2CapacityPreserve(needed: number): void {
    if (needed <= this.lod2PoolState.capacity) return;
    const newCap = roundUpBlock(Math.max(needed, this.lod2PoolState.capacity * 2), LOD2_MIN_GROW_BLOCK);

    const oldMesh = this.lod2Mesh;
    const oldGeo = oldMesh.geometry;
    const oldMatArr = oldMesh.instanceMatrix.array as Float32Array;
    const oldMidArr = this.lod2ModelIdAttr.array as Float32Array;
    const oldRotArr = this.lod2RotYAttr.array as Float32Array;
    const oldSizeArr = this.lod2SizeAttr.array as Float32Array;
    const oldMinYArr = this.lod2MinYAttr.array as Float32Array;
    const oldTintArr = this.lod2TintAttr.array as Float32Array;
    const oldNoFadeArr = this.lod2NoFadeAttr.array as Float32Array;
    const oldSeedArr = this.lod2SeedAttr.array as Float32Array;
    const copyCount = this.lod2HighWater;

    const newMesh = this.createImpostorPoolMesh(newCap);
    if (copyCount > 0) {
      (newMesh.instanceMatrix.array as Float32Array).set(oldMatArr.subarray(0, copyCount * 16));
      (this.lod2ModelIdAttr.array as Float32Array).set(oldMidArr.subarray(0, copyCount));
      (this.lod2RotYAttr.array as Float32Array).set(oldRotArr.subarray(0, copyCount));
      (this.lod2SizeAttr.array as Float32Array).set(oldSizeArr.subarray(0, copyCount * 2));
      (this.lod2MinYAttr.array as Float32Array).set(oldMinYArr.subarray(0, copyCount));
      (this.lod2TintAttr.array as Float32Array).set(oldTintArr.subarray(0, copyCount * 3));
      (this.lod2NoFadeAttr.array as Float32Array).set(oldNoFadeArr.subarray(0, copyCount));
      (this.lod2SeedAttr.array as Float32Array).set(oldSeedArr.subarray(0, copyCount));
      markAttrRange(newMesh.instanceMatrix, 0, copyCount * 16);
      markAttrRange(this.lod2ModelIdAttr, 0, copyCount);
      markAttrRange(this.lod2RotYAttr, 0, copyCount);
      markAttrRange(this.lod2SizeAttr, 0, copyCount * 2);
      markAttrRange(this.lod2MinYAttr, 0, copyCount);
      markAttrRange(this.lod2TintAttr, 0, copyCount * 3);
      markAttrRange(this.lod2NoFadeAttr, 0, copyCount);
      markAttrRange(this.lod2SeedAttr, 0, copyCount);
    }
    newMesh.count = this.lod2HighWater;

    this.root.remove(oldMesh);
    oldMesh.dispose();
    oldGeo.dispose();
    this.lod2Mesh = newMesh;
    this.root.add(newMesh);
    this.lod2PoolState.capacity = newCap;
  }

  private allocLod2Range(count: number): number {
    for (let i = 0; i < this.lod2FreeList.length; i++) {
      const slot = this.lod2FreeList[i];
      if (slot.length >= count) {
        const start = slot.start;
        if (slot.length === count) {
          this.lod2FreeList.splice(i, 1);
        } else {
          slot.start += count;
          slot.length -= count;
        }
        this.lod2FreeSlotTotal -= count;
        return start;
      }
    }
    const start = this.lod2HighWater;
    this.ensureLod2CapacityPreserve(start + count);
    this.lod2HighWater = start + count;
    return start;
  }

  private freeLod2Range(start: number, count: number): void {
    if (count <= 0) return;
    // Zero size & scale strictly inside the freed range so shader collapses those slots immediately
    const sizeArr = this.lod2SizeAttr.array as Float32Array;
    const matArr = this.lod2Mesh.instanceMatrix.array as Float32Array;
    sizeArr.fill(0, start * 2, (start + count) * 2);
    for (let i = 0; i < count; i++) {
      const o = (start + i) * 16;
      matArr[o] = 0;
      matArr[o + 5] = 0;
      matArr[o + 10] = 0;
    }
    markAttrRange(this.lod2SizeAttr, start * 2, count * 2);
    markAttrRange(this.lod2Mesh.instanceMatrix, start * 16, count * 16);

    // Insert into sorted free list & coalesce adjacent ranges
    let insertIdx = this.lod2FreeList.length;
    for (let i = 0; i < this.lod2FreeList.length; i++) {
      if (this.lod2FreeList[i].start > start) {
        insertIdx = i;
        break;
      }
    }
    this.lod2FreeList.splice(insertIdx, 0, { start, length: count });
    this.lod2FreeSlotTotal += count;

    if (insertIdx > 0) {
      const prev = this.lod2FreeList[insertIdx - 1];
      const cur = this.lod2FreeList[insertIdx];
      if (prev.start + prev.length === cur.start) {
        prev.length += cur.length;
        this.lod2FreeList.splice(insertIdx, 1);
        insertIdx--;
      }
    }
    if (insertIdx + 1 < this.lod2FreeList.length) {
      const cur = this.lod2FreeList[insertIdx];
      const next = this.lod2FreeList[insertIdx + 1];
      if (cur.start + cur.length === next.start) {
        cur.length += next.length;
        this.lod2FreeList.splice(insertIdx + 1, 1);
      }
    }

    // Shrink high-water mark if the tail range is free
    while (this.lod2FreeList.length > 0) {
      const last = this.lod2FreeList[this.lod2FreeList.length - 1];
      if (last.start + last.length >= this.lod2HighWater) {
        this.lod2HighWater = last.start;
        this.lod2FreeSlotTotal -= last.length;
        this.lod2FreeList.pop();
      } else {
        break;
      }
    }
    this.lod2Mesh.count = this.lod2HighWater;
    this.lod2PoolState.count = this.totalRegisteredTrees;
  }

  /**
   * Optional deferred compaction of the static LOD2 impostor buffer during idle time.
   * Never invoked automatically during register/unregister so other tiles' ranges stay untouched.
   */
  compactLod2IfIdle(): boolean {
    if (this.lod2FreeList.length === 0 || this.lod2HighWater === 0) return false;
    if (this.lod2FreeSlotTotal * 2 < this.lod2HighWater) return false;

    const matArr = this.lod2Mesh.instanceMatrix.array as Float32Array;
    const midArr = this.lod2ModelIdAttr.array as Float32Array;
    const rotArr = this.lod2RotYAttr.array as Float32Array;
    const sizeArr = this.lod2SizeAttr.array as Float32Array;
    const minYArr = this.lod2MinYAttr.array as Float32Array;
    const tintArr = this.lod2TintAttr.array as Float32Array;
    const noFadeArr = this.lod2NoFadeAttr.array as Float32Array;
    const seedArr = this.lod2SeedAttr.array as Float32Array;

    let write = 0;
    for (const tile of this.tiles.values()) {
      const src = tile.lod2Start;
      const len = tile.lod2Count;
      if (src !== write) {
        matArr.copyWithin(write * 16, src * 16, (src + len) * 16);
        midArr.copyWithin(write, src, src + len);
        rotArr.copyWithin(write, src, src + len);
        sizeArr.copyWithin(write * 2, src * 2, (src + len) * 2);
        minYArr.copyWithin(write, src, src + len);
        tintArr.copyWithin(write * 3, src * 3, (src + len) * 3);
        noFadeArr.copyWithin(write, src, src + len);
        seedArr.copyWithin(write, src, src + len);
        tile.lod2Start = write;
      }
      write += len;
    }

    this.lod2FreeList.length = 0;
    this.lod2FreeSlotTotal = 0;
    this.lod2HighWater = write;
    this.lod2Mesh.count = write;
    if (write > 0) {
      markAttrRange(this.lod2Mesh.instanceMatrix, 0, write * 16);
      markAttrRange(this.lod2ModelIdAttr, 0, write);
      markAttrRange(this.lod2RotYAttr, 0, write);
      markAttrRange(this.lod2SizeAttr, 0, write * 2);
      markAttrRange(this.lod2MinYAttr, 0, write);
      markAttrRange(this.lod2TintAttr, 0, write * 3);
      markAttrRange(this.lod2NoFadeAttr, 0, write);
      markAttrRange(this.lod2SeedAttr, 0, write);
    }
    return true;
  }

  getTileLod2Range(tileKey: string): { start: number; count: number } | null {
    const rec = this.tiles.get(tileKey);
    if (!rec) return null;
    return { start: rec.lod2Start, count: rec.lod2Count };
  }

  private tileIntersectsClassifyCircle(rec: StoredTileRecord, camX: number, camZ: number, radius: number): boolean {
    const nearX = camX < rec.minX ? rec.minX : camX > rec.maxX ? rec.maxX : camX;
    const nearZ = camZ < rec.minZ ? rec.minZ : camZ > rec.maxZ ? rec.maxZ : camZ;
    const dx = camX - nearX;
    const dz = camZ - nearZ;
    return dx * dx + dz * dz <= radius * radius;
  }

  /**
   * Registers all tree instances for a loaded streaming tile (local coords offset by tile center).
   * Writes the tile's static LOD2 impostors ONCE into a dedicated range from the free-list.
   */
  registerTile(
    tileKey: string,
    centerX: number,
    centerZ: number,
    trees: ReadonlyArray<TileTreeInput>,
    isParkMask?: Uint8Array | null
  ): void {
    if (this.tiles.has(tileKey)) {
      this.unregisterTile(tileKey);
    }
    const n = trees.length;
    if (n === 0) return;

    const modelIds = new Uint8Array(n);
    const posX = new Float32Array(n);
    const posY = new Float32Array(n);
    const posZ = new Float32Array(n);
    const scale = new Float32Array(n);
    const rotY = new Float32Array(n);
    const rotMat9 = new Float32Array(n * 9);
    const tintR = new Float32Array(n);
    const tintG = new Float32Array(n);
    const tintB = new Float32Array(n);
    const lodSeed = new Float32Array(n);
    const keyHash = hashString32(tileKey);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxTreeHeight = 1.0;

    const lod2Start = this.allocLod2Range(n);
    const l2MatArr = this.lod2Mesh.instanceMatrix.array as Float32Array;
    const l2MidArr = this.lod2ModelIdAttr.array as Float32Array;
    const l2RotArr = this.lod2RotYAttr.array as Float32Array;
    const l2SizeArr = this.lod2SizeAttr.array as Float32Array;
    const l2MinYArr = this.lod2MinYAttr.array as Float32Array;
    const l2TintArr = this.lod2TintAttr.array as Float32Array;
    const l2NoFadeArr = this.lod2NoFadeAttr.array as Float32Array;
    const l2SeedArr = this.lod2SeedAttr.array as Float32Array;
    const metrics = this.impostorAtlas.metrics;

    const guayacanMinSq = GUAYACAN_MIN_SPACING_M * GUAYACAN_MIN_SPACING_M;
    const localGuayacanXZ: number[] = [];

    for (let i = 0; i < n; i++) {
      const t = trees[i];
      const wx = centerX + t.x;
      const wz = centerZ + t.z;
      const isPark = isParkMask ? isParkMask[i] === 1 : false;
      const explicitModel = t.speciesId ? selectTreeModelBySpeciesId(t.speciesId, wx, wz) : null;
      let modelIdx = explicitModel !== null ? explicitModel : selectTreeModelForInstance(t.isPalm, wx, wz, isPark);
      if (isGuayacanModelIndex(modelIdx)) {
        let tooClose = false;
        for (let g = 0; g < localGuayacanXZ.length; g += 2) {
          const dx = wx - localGuayacanXZ[g];
          const dz = wz - localGuayacanXZ[g + 1];
          if (dx * dx + dz * dz < guayacanMinSq) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) {
          const gx0 = Math.floor((wx - GUAYACAN_MIN_SPACING_M) / TILE_GRID_CELL_M);
          const gx1 = Math.floor((wx + GUAYACAN_MIN_SPACING_M) / TILE_GRID_CELL_M);
          const gz0 = Math.floor((wz - GUAYACAN_MIN_SPACING_M) / TILE_GRID_CELL_M);
          const gz1 = Math.floor((wz + GUAYACAN_MIN_SPACING_M) / TILE_GRID_CELL_M);
          outerNeighbor: for (let gz = gz0; gz <= gz1; gz++) {
            for (let gx = gx0; gx <= gx1; gx++) {
              const bucket = this.tileGrid.get(gridCellKey(gx, gz));
              if (!bucket) continue;
              for (let b = 0; b < bucket.length; b++) {
                const other = bucket[b];
                if (
                  other.guayacanXZ.length === 0 ||
                  other.minX - GUAYACAN_MIN_SPACING_M > wx ||
                  other.maxX + GUAYACAN_MIN_SPACING_M < wx ||
                  other.minZ - GUAYACAN_MIN_SPACING_M > wz ||
                  other.maxZ + GUAYACAN_MIN_SPACING_M < wz
                ) {
                  continue;
                }
                const oxz = other.guayacanXZ;
                for (let g = 0; g < oxz.length; g += 2) {
                  const dx = wx - oxz[g];
                  const dz = wz - oxz[g + 1];
                  if (dx * dx + dz * dz < guayacanMinSq) {
                    tooClose = true;
                    break outerNeighbor;
                  }
                }
              }
            }
          }
        }
        if (tooClose) {
          modelIdx = selectNonGuayacanFallbackModel(wx, wz, isPark);
        } else {
          localGuayacanXZ.push(wx, wz);
        }
      }
      const p = computeTreeInstanceParams(wx, wz, t.scale, t.rotY, t.colorIdx);
      const treeSeed = computeTreeLodSeed(keyHash, i);

      modelIds[i] = modelIdx;
      posX[i] = wx;
      posY[i] = t.y;
      posZ[i] = wz;
      scale[i] = p.scale;
      rotY[i] = p.rotY;
      computeRotMat9(rotMat9, i, p.scale, p.rotY, p.tiltX, p.tiltZ);
      tintR[i] = p.tintR;
      tintG[i] = p.tintG;
      tintB[i] = p.tintB;
      lodSeed[i] = treeSeed;

      const h = this.modelHeights[modelIdx] * p.scale;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (t.y < minY) minY = t.y;
      if (t.y + h > maxY) maxY = t.y + h;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
      if (h > maxTreeHeight) maxTreeHeight = h;

      // Write static LOD2 impostor ONCE for this tile
      const w = lod2Start + i;
      setInstanceMatrixScaleOnly(l2MatArr, w, wx, t.y, wz, p.scale);
      l2MidArr[w] = modelIdx;
      l2RotArr[w] = p.rotY;
      const met = metrics[modelIdx];
      l2SizeArr[w * 2] = met.width;
      l2SizeArr[w * 2 + 1] = met.height;
      l2MinYArr[w] = met.minY;
      const co = w * 3;
      l2TintArr[co] = p.tintR;
      l2TintArr[co + 1] = p.tintG;
      l2TintArr[co + 2] = p.tintB;
      l2NoFadeArr[w] = 0.0;
      l2SeedArr[w] = treeSeed;
    }

    this.lod2Mesh.count = this.lod2HighWater;
    markAttrRange(this.lod2Mesh.instanceMatrix, lod2Start * 16, n * 16);
    markAttrRange(this.lod2ModelIdAttr, lod2Start, n);
    markAttrRange(this.lod2RotYAttr, lod2Start, n);
    markAttrRange(this.lod2SizeAttr, lod2Start * 2, n * 2);
    markAttrRange(this.lod2MinYAttr, lod2Start, n);
    markAttrRange(this.lod2TintAttr, lod2Start * 3, n * 3);
    markAttrRange(this.lod2NoFadeAttr, lod2Start, n);
    markAttrRange(this.lod2SeedAttr, lod2Start, n);

    // Group trees into compact 4x4 sub-cells so update() only scans quarters intersecting 197 m
    let finalModelIds = modelIds;
    let finalPosX = posX;
    let finalPosY = posY;
    let finalPosZ = posZ;
    let finalScale = scale;
    let finalRotY = rotY;
    let finalRotMat9 = rotMat9;
    let finalTintR = tintR;
    let finalTintG = tintG;
    let finalTintB = tintB;
    let finalLodSeed = lodSeed;
    let subCellCount = 1;
    let subCellStart = new Int32Array([0]);
    let subCellLen = new Int32Array([n]);
    let subCellMinX = new Float32Array([minX]);
    let subCellMaxX = new Float32Array([maxX]);
    let subCellMinZ = new Float32Array([minZ]);
    let subCellMaxZ = new Float32Array([maxZ]);

    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    if (n >= 64 && (spanX > 120 || spanZ > 120)) {
      const invW = spanX > 1e-3 ? TILE_SUB_GRID / spanX : 0;
      const invH = spanZ > 1e-3 ? TILE_SUB_GRID / spanZ : 0;
      const counts = new Int32Array(TILE_SUB_CELLS);
      const buckets = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        let bx = Math.floor((posX[i] - minX) * invW);
        let bz = Math.floor((posZ[i] - minZ) * invH);
        if (bx < 0) bx = 0;
        else if (bx >= TILE_SUB_GRID) bx = TILE_SUB_GRID - 1;
        if (bz < 0) bz = 0;
        else if (bz >= TILE_SUB_GRID) bz = TILE_SUB_GRID - 1;
        const b = bz * TILE_SUB_GRID + bx;
        buckets[i] = b;
        counts[b]++;
      }

      const offsets = new Int32Array(TILE_SUB_CELLS);
      let acc = 0;
      let nonEmpty = 0;
      for (let b = 0; b < TILE_SUB_CELLS; b++) {
        offsets[b] = acc;
        acc += counts[b];
        if (counts[b] > 0) nonEmpty++;
      }

      finalModelIds = new Uint8Array(n);
      finalPosX = new Float32Array(n);
      finalPosY = new Float32Array(n);
      finalPosZ = new Float32Array(n);
      finalScale = new Float32Array(n);
      finalRotY = new Float32Array(n);
      finalRotMat9 = new Float32Array(n * 9);
      finalTintR = new Float32Array(n);
      finalTintG = new Float32Array(n);
      finalTintB = new Float32Array(n);
      finalLodSeed = new Float32Array(n);

      const writePos = new Int32Array(offsets);
      for (let i = 0; i < n; i++) {
        const b = buckets[i];
        const d = writePos[b]++;
        finalModelIds[d] = modelIds[i];
        finalPosX[d] = posX[i];
        finalPosY[d] = posY[i];
        finalPosZ[d] = posZ[i];
        finalScale[d] = scale[i];
        finalRotY[d] = rotY[i];
        finalTintR[d] = tintR[i];
        finalTintG[d] = tintG[i];
        finalTintB[d] = tintB[i];
        finalLodSeed[d] = lodSeed[i];
        const s9 = i * 9;
        const d9 = d * 9;
        finalRotMat9[d9] = rotMat9[s9];
        finalRotMat9[d9 + 1] = rotMat9[s9 + 1];
        finalRotMat9[d9 + 2] = rotMat9[s9 + 2];
        finalRotMat9[d9 + 3] = rotMat9[s9 + 3];
        finalRotMat9[d9 + 4] = rotMat9[s9 + 4];
        finalRotMat9[d9 + 5] = rotMat9[s9 + 5];
        finalRotMat9[d9 + 6] = rotMat9[s9 + 6];
        finalRotMat9[d9 + 7] = rotMat9[s9 + 7];
        finalRotMat9[d9 + 8] = rotMat9[s9 + 8];
      }

      subCellCount = nonEmpty;
      subCellStart = new Int32Array(nonEmpty);
      subCellLen = new Int32Array(nonEmpty);
      subCellMinX = new Float32Array(nonEmpty);
      subCellMaxX = new Float32Array(nonEmpty);
      subCellMinZ = new Float32Array(nonEmpty);
      subCellMaxZ = new Float32Array(nonEmpty);
      let sIdx = 0;
      for (let b = 0; b < TILE_SUB_CELLS; b++) {
        const cnt = counts[b];
        if (cnt === 0) continue;
        const st = offsets[b];
        let bx0 = Infinity;
        let bx1 = -Infinity;
        let bz0 = Infinity;
        let bz1 = -Infinity;
        for (let k = st; k < st + cnt; k++) {
          const xk = finalPosX[k];
          const zk = finalPosZ[k];
          if (xk < bx0) bx0 = xk;
          if (xk > bx1) bx1 = xk;
          if (zk < bz0) bz0 = zk;
          if (zk > bz1) bz1 = zk;
        }
        subCellStart[sIdx] = st;
        subCellLen[sIdx] = cnt;
        subCellMinX[sIdx] = bx0;
        subCellMaxX[sIdx] = bx1;
        subCellMinZ[sIdx] = bz0;
        subCellMaxZ[sIdx] = bz1;
        sIdx++;
      }
    }

    const gridCells: number[] = [];
    const rec: StoredTileRecord = {
      key: tileKey,
      keyHash,
      count: n,
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      maxTreeHeight,
      lod2Start,
      lod2Count: n,
      lastVisitStamp: 0,
      gridCells,
      modelIds: finalModelIds,
      posX: finalPosX,
      posY: finalPosY,
      posZ: finalPosZ,
      scale: finalScale,
      rotY: finalRotY,
      rotMat9: finalRotMat9,
      tintR: finalTintR,
      tintG: finalTintG,
      tintB: finalTintB,
      lodSeed: finalLodSeed,
      subCellCount,
      subCellStart,
      subCellLen,
      subCellMinX,
      subCellMaxX,
      subCellMinZ,
      subCellMaxZ,
      guayacanXZ: new Float32Array(localGuayacanXZ),
    };

    const gMinX = Math.floor(minX / TILE_GRID_CELL_M);
    const gMaxX = Math.floor(maxX / TILE_GRID_CELL_M);
    const gMinZ = Math.floor(minZ / TILE_GRID_CELL_M);
    const gMaxZ = Math.floor(maxZ / TILE_GRID_CELL_M);
    for (let gz = gMinZ; gz <= gMaxZ; gz++) {
      for (let gx = gMinX; gx <= gMaxX; gx++) {
        const ck = gridCellKey(gx, gz);
        let bucket = this.tileGrid.get(ck);
        if (!bucket) {
          bucket = [];
          this.tileGrid.set(ck, bucket);
        }
        bucket.push(rec);
        gridCells.push(ck);
      }
    }

    this.tiles.set(tileKey, rec);
    this.totalRegisteredTrees += n;
    this.lod2PoolState.count = this.totalRegisteredTrees;

    const classifyR = TREE_LOD1_DIST_M * this.lodScale + TREE_CLASSIFY_MARGIN_M;
    if (!this.hasClassifiedOnce || this.tileIntersectsClassifyCircle(rec, this.lastCamX, this.lastCamZ, classifyR)) {
      this.dirty = true;
    }
  }

  /** Unregisters a tile, frees only its LOD2 impostor range, and never rewrites other tiles. */
  unregisterTile(tileKey: string): void {
    const rec = this.tiles.get(tileKey);
    if (!rec) return;

    // Remove from spatial grid buckets
    for (let i = 0; i < rec.gridCells.length; i++) {
      const ck = rec.gridCells[i];
      const bucket = this.tileGrid.get(ck);
      if (!bucket) continue;
      const idx = bucket.indexOf(rec);
      if (idx >= 0) {
        const last = bucket.pop()!;
        if (idx < bucket.length) bucket[idx] = last;
      }
      if (bucket.length === 0) {
        this.tileGrid.delete(ck);
      }
    }

    this.totalRegisteredTrees -= rec.count;
    this.tiles.delete(tileKey);
    this.freeLod2Range(rec.lod2Start, rec.lod2Count);

    const classifyR = TREE_LOD1_DIST_M * this.lodScale + TREE_CLASSIFY_MARGIN_M;
    if (!this.hasClassifiedOnce || this.tileIntersectsClassifyCircle(rec, this.lastCamX, this.lastCamZ, classifyR)) {
      this.dirty = true;
    }
    if (this.tiles.size === 0) {
      this.clearAllCounts();
    }
  }

  private clearAllCounts(): void {
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      this.lod0Meshes[m].count = 0;
      this.lod1Meshes[m].count = 0;
      this.lod1ShadowMeshes[m].count = 0;
      this.lod0PoolState[m].count = 0;
      this.lod1PoolState[m].count = 0;
      this.lod1ShadowPoolState[m].count = 0;
    }
    this.lod2Mesh.count = 0;
    this.lod2HighWater = 0;
    this.lod2FreeList.length = 0;
    this.lod2FreeSlotTotal = 0;
    this.lod2PoolState.count = 0;
    this.lastLod0Count = 0;
    this.lastLod1Count = 0;
    this.lastLod1ShadowCount = 0;
    if (this.lastShadowSetCount > 0) {
      this.lastShadowSetHash = 0;
      this.lastShadowSetCount = 0;
      this.shadowRefreshNeeded = true;
    }
  }

  private extractFrustumPlanes(camera: THREE.Camera): void {
    this._projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projScreenMatrix);
    const planes = this._frustum.planes;
    for (let i = 0; i < 6; i++) {
      const p = planes[i];
      const o = i * 4;
      this.frustumPlanes[o] = p.normal.x;
      this.frustumPlanes[o + 1] = p.normal.y;
      this.frustumPlanes[o + 2] = p.normal.z;
      this.frustumPlanes[o + 3] = p.constant;
    }
  }

  private sphereInExpandedFrustum(cx: number, cy: number, cz: number, radius: number): boolean {
    const fp = this.frustumPlanes;
    const negR = -radius;
    for (let i = 0; i < 24; i += 4) {
      if (fp[i] * cx + fp[i + 1] * cy + fp[i + 2] * cz + fp[i + 3] < negR) {
        return false;
      }
    }
    return true;
  }

  /**
   * Reclassifies LOD0, LOD1, and LOD1-shadow-only instances ONLY when dirty, forced,
   * camera moved > 1 m, or camera rotated > 8°.
   * Static LOD2 impostors are NEVER rewritten during camera movement.
   */
  update(
    cameraOrPos: THREE.Camera | { x: number; y: number; z: number },
    nowMs: number,
    force = false,
    explicitForward?: { x: number; y: number; z: number }
  ): boolean {
    this.lastStatsNowMs = nowMs;
    this.materials.syncLampLightmap();

    const isCameraObj = typeof (cameraOrPos as THREE.Camera).isCamera === 'boolean' && (cameraOrPos as THREE.Camera).isCamera;
    let camX: number;
    let camY: number;
    let camZ: number;
    let hasFwd = false;
    let fwdX = 0;
    let fwdY = 0;
    let fwdZ = -1;

    if (isCameraObj) {
      const cam = cameraOrPos as THREE.Camera;
      cam.getWorldPosition(this._camPosScratch);
      camX = this._camPosScratch.x;
      camY = this._camPosScratch.y;
      camZ = this._camPosScratch.z;
      cam.getWorldDirection(this._camFwdScratch);
      fwdX = this._camFwdScratch.x;
      fwdY = this._camFwdScratch.y;
      fwdZ = this._camFwdScratch.z;
      hasFwd = true;
    } else {
      const p = cameraOrPos as { x: number; y: number; z: number };
      camX = p.x;
      camY = p.y;
      camZ = p.z;
      if (explicitForward) {
        const fl = Math.hypot(explicitForward.x, explicitForward.y, explicitForward.z);
        if (fl > 1e-5) {
          fwdX = explicitForward.x / fl;
          fwdY = explicitForward.y / fl;
          fwdZ = explicitForward.z / fl;
          hasFwd = true;
        }
      }
    }

    const dxCam = camX - this.lastCamX;
    const dyCam = camY - this.lastCamY;
    const dzCam = camZ - this.lastCamZ;
    const moveSq = dxCam * dxCam + dyCam * dyCam + dzCam * dzCam;
    const rotatedOverThreshold =
      hasFwd &&
      this.hasLastCamFwd &&
      fwdX * this.lastCamFwdX + fwdY * this.lastCamFwdY + fwdZ * this.lastCamFwdZ < COS_ROT_TRIGGER;

    const shouldClassify =
      force ||
      this.dirty ||
      moveSq > TREE_CLASSIFY_IDLE_MOVE_M * TREE_CLASSIFY_IDLE_MOVE_M ||
      rotatedOverThreshold;

    if (!shouldClassify) {
      return false;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastCamX = camX;
    this.lastCamY = camY;
    this.lastCamZ = camZ;
    if (hasFwd) {
      this.lastCamFwdX = fwdX;
      this.lastCamFwdY = fwdY;
      this.lastCamFwdZ = fwdZ;
      this.hasLastCamFwd = true;
    }
    this.dirty = false;
    this.hasClassifiedOnce = true;

    if (isCameraObj) {
      this.extractFrustumPlanes(cameraOrPos as THREE.Camera);
    }

    const margin = TREE_CLASSIFY_MARGIN_M;
    const ls = this.lodScale;
    const lod0End = TREE_LOD0_DIST_M * ls + margin;
    const lod1Start = Math.max(0, TREE_LOD0_FADE_START_M * ls - margin);
    const lod1End = TREE_LOD1_DIST_M * ls + margin;
    // Cap shadow classification range so optical zoom never stretches shadow texels across the valley
    const shadowScale = Math.min(ls, ZOOM_LOD_LIMITS.shadows);
    const shadowEnd = TREE_SHADOW_DIST_M * shadowScale + margin;

    const lod0EndSq = lod0End * lod0End;
    const lod1StartSq = lod1Start * lod1Start;
    const lod1EndSq = lod1End * lod1End;
    const shadowEndSq = shadowEnd * shadowEnd;
    const maxClassifySq = Math.max(lod1EndSq, shadowEndSq);
    const classifyR = Math.max(lod1End, shadowEnd);

    this.lod0Write.fill(0);
    this.lod1Write.fill(0);
    this.lod1ShadowWrite.fill(0);

    const l0MatArrs = this.lod0MatArrs;
    const l1MatArrs = this.lod1MatArrs;
    const lsMatArrs = this.lod1ShadowMatArrs;
    const l0ColArrs = this.lod0ColArrs;
    const l1ColArrs = this.lod1ColArrs;
    const l0SeedArrs = this.lod0SeedArrs;
    const l1SeedArrs = this.lod1SeedArrs;
    const lsSeedArrs = this.lod1ShadowSeedArrs;
    const l0Caps = this.lod0PoolState;
    const l1Caps = this.lod1PoolState;
    const lsCaps = this.lod1ShadowPoolState;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      l0MatArrs[m] = this.lod0Meshes[m].instanceMatrix.array as Float32Array;
      l1MatArrs[m] = this.lod1Meshes[m].instanceMatrix.array as Float32Array;
      lsMatArrs[m] = this.lod1ShadowMeshes[m].instanceMatrix.array as Float32Array;
      l0ColArrs[m] = this.lod0Meshes[m].instanceColor!.array as Float32Array;
      l1ColArrs[m] = this.lod1Meshes[m].instanceColor!.array as Float32Array;
      l0SeedArrs[m] = this.lod0SeedAttrs[m].array as Float32Array;
      l1SeedArrs[m] = this.lod1SeedAttrs[m].array as Float32Array;
      lsSeedArrs[m] = this.lod1ShadowSeedAttrs[m].array as Float32Array;
    }

    const shadowsOn = this.shadowsEnabled;
    const useFrustum = isCameraObj;
    const sDirX = this.sunDirX;
    const sDirZ = this.sunDirZ;
    const mHeights = this.modelHeights;
    const padM = TREE_FRUSTUM_PAD_M;

    let shadowHash = 0;
    let shadowCount = 0;
    let checkedTiles = 0;

    // Single-pass spatial-grid traversal: only tiles intersecting the 197 m circle around camera
    const stamp = ++this.visitStamp;
    if (this.visitStamp >= 0x7ffffff0) {
      for (const rec of this.tiles.values()) rec.lastVisitStamp = 0;
      this.visitStamp = 1;
    }

    const gMinX = Math.floor((camX - classifyR) / TILE_GRID_CELL_M);
    const gMaxX = Math.floor((camX + classifyR) / TILE_GRID_CELL_M);
    const gMinZ = Math.floor((camZ - classifyR) / TILE_GRID_CELL_M);
    const gMaxZ = Math.floor((camZ + classifyR) / TILE_GRID_CELL_M);

    const fp = this.frustumPlanes;
    const p0x = fp[0], p0y = fp[1], p0z = fp[2], p0w = fp[3];
    const p1x = fp[4], p1y = fp[5], p1z = fp[6], p1w = fp[7];
    const p2x = fp[8], p2y = fp[9], p2z = fp[10], p2w = fp[11];
    const p3x = fp[12], p3y = fp[13], p3z = fp[14], p3w = fp[15];
    const p4x = fp[16], p4y = fp[17], p4z = fp[18], p4w = fp[19];
    const p5x = fp[20], p5y = fp[21], p5z = fp[22], p5w = fp[23];
    const classifyRSq = classifyR * classifyR;

    for (let gz = gMinZ; gz <= gMaxZ; gz++) {
      for (let gx = gMinX; gx <= gMaxX; gx++) {
        const bucket = this.tileGrid.get(gridCellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const tile = bucket[bi];
          if (tile.lastVisitStamp === stamp) continue;
          tile.lastVisitStamp = stamp;
          if (!this.tileIntersectsClassifyCircle(tile, camX, camZ, classifyR)) continue;
          // Reject entire tiles outside narrow optical frustums (big win during binocular zoom)
          if (useFrustum) {
            const tilePad = tile.maxTreeHeight + padM;
            const inTileFrustum = isAabbInFrustumPlanes(
              fp,
              tile.minX,
              tile.minY,
              tile.minZ,
              tile.maxX,
              tile.maxY + tile.maxTreeHeight,
              tile.maxZ,
              tilePad
            );
            if (!inTileFrustum) {
              if (!shadowsOn || !this.tileIntersectsClassifyCircle(tile, camX, camZ, shadowEnd)) {
                continue;
              }
            }
          }
          checkedTiles++;

          const mIds = tile.modelIds;
          const px = tile.posX;
          const py = tile.posY;
          const pz = tile.posZ;
          const sc = tile.scale;
          const rm9 = tile.rotMat9;
          const tr = tile.tintR;
          const tg = tile.tintG;
          const tb = tile.tintB;
          const lSeed = tile.lodSeed;
          const keyHash = tile.keyHash;

          const sCnt = tile.subCellCount;
          const sStarts = tile.subCellStart;
          const sLens = tile.subCellLen;
          const sMinX = tile.subCellMinX;
          const sMaxX = tile.subCellMaxX;
          const sMinZ = tile.subCellMinZ;
          const sMaxZ = tile.subCellMaxZ;
          const tileShadowPad = shadowsOn ? tile.maxTreeHeight * 1.4 + padM : padM;
          const tileCanBeInShadowRange =
            shadowsOn && this.tileIntersectsClassifyCircle(tile, camX, camZ, shadowEnd);

          for (let sb = 0; sb < sCnt; sb++) {
            const x0 = sMinX[sb];
            const x1 = sMaxX[sb];
            const z0 = sMinZ[sb];
            const z1 = sMaxZ[sb];
            const nx = camX < x0 ? x0 : camX > x1 ? x1 : camX;
            const nz = camZ < z0 ? z0 : camZ > z1 ? z1 : camZ;
            const cdx = camX - nx;
            const cdz = camZ - nz;
            const subDistSq = cdx * cdx + cdz * cdz;
            if (subDistSq > classifyRSq) continue;
            // Reject sub-cells outside the narrow lens cone before iterating individual trees
            if (useFrustum && (!tileCanBeInShadowRange || subDistSq > shadowEndSq)) {
              if (
                !isAabbInFrustumPlanes(
                  fp,
                  x0,
                  tile.minY,
                  z0,
                  x1,
                  tile.maxY + tile.maxTreeHeight,
                  z1,
                  tileShadowPad
                )
              ) {
                continue;
              }
            }

            const startI = sStarts[sb];
            const endI = startI + sLens[sb];
            for (let i = startI; i < endI; i++) {
              const x = px[i];
              const z = pz[i];
              const dx = x - camX;
              const dz = z - camZ;
              const dSq = dx * dx + dz * dz;
              if (dSq > maxClassifySq) continue;

              const mIdx = mIds[i];
              const y = py[i];
              const needLod0 = dSq <= lod0EndSq;
              const needLod1 = dSq >= lod1StartSq && dSq <= lod1EndSq;
              // Include 45-65 m crossfade band so shadow-only LOD1 crossfades seamlessly with LOD0 shadow
              const needShadowOnly = shadowsOn && dSq >= lod1StartSq && dSq <= shadowEndSq;

              let inFrustum = true;
              let shadowVisible = true;
              if (useFrustum) {
                const h = mHeights[mIdx] * sc[i];
                const cy = y + h * 0.5;
                const negR = -(h + padM);
                inFrustum =
                  p0x * x + p0y * cy + p0z * z + p0w >= negR &&
                  p1x * x + p1y * cy + p1z * z + p1w >= negR &&
                  p2x * x + p2y * cy + p2z * z + p2w >= negR &&
                  p3x * x + p3y * cy + p3z * z + p3w >= negR &&
                  p4x * x + p4y * cy + p4z * z + p4w >= negR &&
                  p5x * x + p5y * cy + p5z * z + p5w >= negR;
                if (!inFrustum && shadowsOn && dSq <= shadowEndSq) {
                  const sx = x - sDirX * h;
                  const sz = z - sDirZ * h;
                  const sNegR = -(h * 2 + padM);
                  shadowVisible =
                    p0x * sx + p0y * cy + p0z * sz + p0w >= sNegR &&
                    p1x * sx + p1y * cy + p1z * sz + p1w >= sNegR &&
                    p2x * sx + p2y * cy + p2z * sz + p2w >= sNegR &&
                    p3x * sx + p3y * cy + p3z * sz + p3w >= sNegR &&
                    p4x * sx + p4y * cy + p4z * sz + p4w >= sNegR &&
                    p5x * sx + p5y * cy + p5z * sz + p5w >= sNegR;
                } else {
                  shadowVisible = inFrustum;
                }
              }

              if (needLod0 && (inFrustum || (shadowsOn && shadowVisible))) {
                const w = this.lod0Write[mIdx];
                if (w >= l0Caps[mIdx].capacity) {
                  this.growStandardPoolCopy(0, mIdx, w + 1, w);
                }
                this.lod0Write[mIdx] = w + 1;
                setInstanceMatrixFromRot9(l0MatArrs[mIdx]!, w, x, y, z, rm9, i);
                const colArr = l0ColArrs[mIdx]!;
                const co = w * 3;
                colArr[co] = tr[i];
                colArr[co + 1] = tg[i];
                colArr[co + 2] = tb[i];
                l0SeedArrs[mIdx]![w] = lSeed[i];
                if (shadowsOn) {
                  shadowHash ^= Math.imul(keyHash ^ Math.imul(i + 1, 2654435761), 40503) >>> 0;
                  shadowCount++;
                }
              }

              if (needLod1 && inFrustum) {
                const w = this.lod1Write[mIdx];
                if (w >= l1Caps[mIdx].capacity) {
                  this.growStandardPoolCopy(1, mIdx, w + 1, w);
                }
                this.lod1Write[mIdx] = w + 1;
                setInstanceMatrixFromRot9(l1MatArrs[mIdx]!, w, x, y, z, rm9, i);
                const colArr = l1ColArrs[mIdx]!;
                const co = w * 3;
                colArr[co] = tr[i];
                colArr[co + 1] = tg[i];
                colArr[co + 2] = tb[i];
                l1SeedArrs[mIdx]![w] = lSeed[i];
              }

              if (needShadowOnly && shadowVisible) {
                const w = this.lod1ShadowWrite[mIdx];
                if (w >= lsCaps[mIdx].capacity) {
                  this.growShadowPoolCopy(mIdx, w + 1, w);
                }
                this.lod1ShadowWrite[mIdx] = w + 1;
                setInstanceMatrixFromRot9(lsMatArrs[mIdx]!, w, x, y, z, rm9, i);
                lsSeedArrs[mIdx]![w] = lSeed[i];
                shadowHash ^= Math.imul(keyHash ^ Math.imul(i + 1, 2246822519) ^ 0x9e3779b9, 1597334677) >>> 0;
                shadowCount++;
              }
            }
          }
        }
      }
    }

    // Apply counts and strict partial upload ranges (NEVER upload full capacity!)
    let total0 = 0;
    let total1 = 0;
    let totalShadow1 = 0;
    let uploadBytes = 0;

    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      const c0 = this.lod0Write[m];
      const c1 = this.lod1Write[m];
      const cs = this.lod1ShadowWrite[m];
      const m0 = this.lod0Meshes[m];
      const m1 = this.lod1Meshes[m];
      const ms = this.lod1ShadowMeshes[m];

      m0.count = c0;
      m1.count = c1;
      ms.count = cs;
      this.lod0PoolState[m].count = c0;
      this.lod1PoolState[m].count = c1;
      this.lod1ShadowPoolState[m].count = cs;

      if (c0 > 0) {
        markAttrRange(m0.instanceMatrix, 0, c0 * 16);
        markAttrRange(m0.instanceColor!, 0, c0 * 3);
        markAttrRange(this.lod0SeedAttrs[m], 0, c0);
        uploadBytes += c0 * (16 + 3 + 1) * 4;
      }
      if (c1 > 0) {
        markAttrRange(m1.instanceMatrix, 0, c1 * 16);
        markAttrRange(m1.instanceColor!, 0, c1 * 3);
        markAttrRange(this.lod1SeedAttrs[m], 0, c1);
        uploadBytes += c1 * (16 + 3 + 1) * 4;
      }
      if (cs > 0) {
        markAttrRange(ms.instanceMatrix, 0, cs * 16);
        markAttrRange(this.lod1ShadowSeedAttrs[m], 0, cs);
        uploadBytes += cs * (16 + 1) * 4;
      }
      total0 += c0;
      total1 += c1;
      totalShadow1 += cs;
    }

    if (shadowCount !== this.lastShadowSetCount || shadowHash !== this.lastShadowSetHash) {
      this.lastShadowSetCount = shadowCount;
      this.lastShadowSetHash = shadowHash;
      this.shadowRefreshNeeded = true;
    }

    this.lastLod0Count = total0;
    this.lastLod1Count = total1;
    this.lastLod1ShadowCount = totalShadow1;
    this.checkedTilesLastClassify = checkedTiles;
    this.lastClassifyBytes = uploadBytes;
    this.totalClassifies++;
    this.totalUploadedBytes += uploadBytes;

    // Record rolling 1s telemetry
    this.statTimes[this.statWrite] = nowMs;
    this.statBytes[this.statWrite] = uploadBytes;
    this.statWrite = (this.statWrite + 1) % STAT_HISTORY_CAP;
    if (this.statCount < STAT_HISTORY_CAP) this.statCount++;

    this.lastClassifyMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return true;
  }

  /** Returns true once when the set of shadow-casting trees changed since the last check. */
  consumeShadowRefreshNeeded(): boolean {
    if (!this.shadowRefreshNeeded) return false;
    this.shadowRefreshNeeded = false;
    return true;
  }

  updateEnvironment(params: TreeEnvironmentParams): void {
    const len = params.sunDir.length();
    if (len > 1e-5) {
      this.sunDirX = params.sunDir.x / len;
      this.sunDirY = params.sunDir.y / len;
      this.sunDirZ = params.sunDir.z / len;
    }
    this.materials.updateEnvironment(params);
  }

  setLampLightmap(source: LampPoolLightmapUniforms | null): void {
    this.materials.setLampLightmap(source);
  }

  setShadowsEnabled(enabled: boolean): void {
    if (this.shadowsEnabled === enabled) return;
    this.shadowsEnabled = enabled;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      this.lod0Meshes[m].castShadow = enabled;
      this.lod1ShadowMeshes[m].castShadow = enabled;
    }
    this.dirty = true;
    this.shadowRefreshNeeded = true;
  }

  getShadowsEnabled(): boolean {
    return this.shadowsEnabled;
  }

  /**
   * Dynamically scales LOD0/LOD1 transition distances (shader + classifier in lockstep).
   * Normal play clamps to `[0.65, 1.05]`; optical zoom callers (e.g., binoculars) pass an
   * explicit `maxScale` (such as `ZOOM_LOD_LIMITS.trees`).
   */
  setLodScale(scale: number, maxScale = 1.05): void {
    const safeMax = Math.max(1.05, Number.isFinite(maxScale) ? maxScale : 1.05);
    const clamped = Math.max(0.65, Math.min(safeMax, Number.isFinite(scale) ? scale : 1.0));
    if (Math.abs(clamped - this.lodScale) < 0.03) return;
    this.lodScale = clamped;
    this.materials.uniforms.uLod0FadeStart.value = TREE_LOD0_FADE_START_M * clamped;
    this.materials.uniforms.uLod0Dist.value = TREE_LOD0_DIST_M * clamped;
    this.materials.uniforms.uLod1FadeStart.value = TREE_LOD1_FADE_START_M * clamped;
    this.materials.uniforms.uLod1Dist.value = TREE_LOD1_DIST_M * clamped;
    this.materials.uniforms.uImpostorFastDist.value = Math.max(450, 550 * clamped);
    this.materials.uniforms.uImpostorThinStart.value = Math.max(550, 600 * clamped);
    this.materials.uniforms.uImpostorThinEnd.value = Math.max(1200, 1450 * clamped);
    this.dirty = true;
  }

  getLodScale(): number {
    return this.lodScale;
  }

  setDebugLodColors(enabled: boolean): void {
    this.materials.setDebugLodColors(enabled);
  }

  getDebugLodColors(): boolean {
    return this.materials.getDebugLodColors();
  }

  /** Syncs the main camera position uniform immediately before rendering (e.g. from scene.onBeforeRender). */
  setCameraPositionUniform(pos: { x: number; y: number; z: number }): void {
    this.materials.uniforms.uCameraPos.value.set(pos.x, pos.y, pos.z);
  }

  /** Exposes compiled shader sources & material flags for verification tests. */
  getMaterialsDebug(): {
    lod0Material: THREE.MeshLambertMaterial;
    lod1Material: THREE.MeshLambertMaterial;
    lod0DepthMaterial: THREE.MeshDepthMaterial;
    lod1ShadowDepthMaterial: THREE.MeshDepthMaterial;
    shadowOnlyMaterial: THREE.MeshBasicMaterial;
    impostorMaterial: THREE.ShaderMaterial;
    lod0MeshReceiveShadow: boolean;
    lod1MeshReceiveShadow: boolean;
    lod1ShadowMeshCastShadow: boolean;
    lod1ShadowMeshCount: number;
    impostorLayout: BakedTreeImpostorAtlas['layout'];
    uCameraPos: THREE.Vector3;
  } {
    return {
      lod0Material: this.materials.lod0Material,
      lod1Material: this.materials.lod1Material,
      lod0DepthMaterial: this.materials.lod0DepthMaterial,
      lod1ShadowDepthMaterial: this.materials.lod1ShadowDepthMaterial,
      shadowOnlyMaterial: this.materials.shadowOnlyMaterial,
      impostorMaterial: this.impostorMaterial,
      lod0MeshReceiveShadow: this.lod0Meshes[0].receiveShadow,
      lod1MeshReceiveShadow: this.lod1Meshes[0].receiveShadow,
      lod1ShadowMeshCastShadow: this.lod1ShadowMeshes[0].castShadow,
      lod1ShadowMeshCount: this.lod1ShadowMeshes.length,
      impostorLayout: this.impostorAtlas.layout,
      uCameraPos: this.materials.uniforms.uCameraPos.value,
    };
  }

  /** Exposes active pool buffers for seed/distance/growth parity tests. */
  getPoolBuffersDebug(modelIdx: number): {
    lod0: { count: number; capacity: number; matrices: Float32Array; seeds: Float32Array };
    lod1: { count: number; capacity: number; matrices: Float32Array; seeds: Float32Array };
    lod1Shadow: { count: number; capacity: number; matrices: Float32Array; seeds: Float32Array };
    lod2: { count: number; capacity: number; matrices: Float32Array; seeds: Float32Array; modelIds: Float32Array };
  } {
    return {
      lod0: {
        count: this.lod0Meshes[modelIdx].count,
        capacity: this.lod0PoolState[modelIdx].capacity,
        matrices: this.lod0Meshes[modelIdx].instanceMatrix.array as Float32Array,
        seeds: this.lod0SeedAttrs[modelIdx].array as Float32Array,
      },
      lod1: {
        count: this.lod1Meshes[modelIdx].count,
        capacity: this.lod1PoolState[modelIdx].capacity,
        matrices: this.lod1Meshes[modelIdx].instanceMatrix.array as Float32Array,
        seeds: this.lod1SeedAttrs[modelIdx].array as Float32Array,
      },
      lod1Shadow: {
        count: this.lod1ShadowMeshes[modelIdx].count,
        capacity: this.lod1ShadowPoolState[modelIdx].capacity,
        matrices: this.lod1ShadowMeshes[modelIdx].instanceMatrix.array as Float32Array,
        seeds: this.lod1ShadowSeedAttrs[modelIdx].array as Float32Array,
      },
      lod2: {
        count: this.lod2HighWater,
        capacity: this.lod2PoolState.capacity,
        matrices: this.lod2Mesh.instanceMatrix.array as Float32Array,
        seeds: this.lod2SeedAttr.array as Float32Array,
        modelIds: this.lod2ModelIdAttr.array as Float32Array,
      },
    };
  }

  getNurseryInfo(): TreeNurseryModelInfo[] {
    return this.models.map((m) => ({
      modelIndex: m.modelIndex,
      speciesId: m.speciesId,
      displayName: m.displayName,
      variantIndex: m.variantIndex,
      lod0Tris: m.lod0.triCount,
      lod1Tris: m.lod1.triCount,
      lod2Tris: 2,
    }));
  }

  /**
   * Builds or updates the "Vivero" inspection row near `anchorPos`:
   * 8 species rows × 3 variants, displaying LOD0, LOD1, and LOD2 side by side with zero LOD fade discard.
   */
  setShowNursery(show: boolean, anchorPos?: { x: number; y: number; z: number }): void {
    if (!show) {
      if (this.nurseryGroup) {
        this.nurseryGroup.visible = false;
      }
      return;
    }

    if (!this.nurseryGroup) {
      this.nurseryGroup = this.buildNurseryGroup();
      this.root.add(this.nurseryGroup);
    }
    this.nurseryGroup.visible = true;
    if (anchorPos) {
      this.nurseryGroup.position.set(anchorPos.x + 14, anchorPos.y, anchorPos.z - 22);
    }
  }

  getShowNursery(): boolean {
    return Boolean(this.nurseryGroup?.visible);
  }

  private buildNurseryGroup(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'aburra-tree-nursery';

    const previewMat = new THREE.MeshLambertMaterial({
      map: this.foliageAtlas,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    this.nurseryMats.push(previewMat);

    const padGeo = new THREE.PlaneGeometry(118, 128);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshBasicMaterial({ color: 0x3b4d34, side: THREE.DoubleSide });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(48, 0.08, -52);
    group.add(pad);
    this.nurseryMats.push(padMat);

    const impGeo = this.impostorBaseGeo.clone();
    const impModelIds = new Float32Array(TREE_MODEL_COUNT);
    const impRotY = new Float32Array(TREE_MODEL_COUNT);
    const impSizes = new Float32Array(TREE_MODEL_COUNT * 2);
    const impMinY = new Float32Array(TREE_MODEL_COUNT);
    const impTints = new Float32Array(TREE_MODEL_COUNT * 3);
    impTints.fill(1.0);
    const impNoFade = new Float32Array(TREE_MODEL_COUNT);
    impNoFade.fill(1.0);
    const impSeed = new Float32Array(TREE_MODEL_COUNT);
    impGeo.setAttribute('aModelId', new THREE.InstancedBufferAttribute(impModelIds, 1));
    impGeo.setAttribute('aTreeRotY', new THREE.InstancedBufferAttribute(impRotY, 1));
    impGeo.setAttribute('aImpostorSize', new THREE.InstancedBufferAttribute(impSizes, 2));
    impGeo.setAttribute('aImpostorMinY', new THREE.InstancedBufferAttribute(impMinY, 1));
    impGeo.setAttribute('aTintColor', new THREE.InstancedBufferAttribute(impTints, 3));
    impGeo.setAttribute('aNoFade', new THREE.InstancedBufferAttribute(impNoFade, 1));
    impGeo.setAttribute('aLodSeed', new THREE.InstancedBufferAttribute(impSeed, 1));
    const impMesh = new THREE.InstancedMesh(impGeo, this.impostorMaterial, TREE_MODEL_COUNT);
    impMesh.frustumCulled = false;

    const impMatArr = impMesh.instanceMatrix.array as Float32Array;
    const metrics = this.impostorAtlas.metrics;

    for (let s = 0; s < TREE_SPECIES_LIST.length; s++) {
      const zRow = -s * 15;
      for (let v = 0; v < TREE_VARIANTS_PER_SPECIES; v++) {
        const mIdx = s * TREE_VARIANTS_PER_SPECIES + v;
        const xBase = v * 36;

        const mesh0 = new THREE.Mesh(this.lod0Geos[mIdx], previewMat);
        mesh0.position.set(xBase, 0.1, zRow);
        mesh0.castShadow = true;
        mesh0.customDepthMaterial = this.materials.depthMaterial;
        group.add(mesh0);

        const mesh1 = new THREE.Mesh(this.lod1Geos[mIdx], previewMat);
        mesh1.position.set(xBase + 10.5, 0.1, zRow);
        group.add(mesh1);

        setInstanceMatrixScaleOnly(impMatArr, mIdx, xBase + 21.0, 0.1, zRow, 1);
        impModelIds[mIdx] = mIdx;
        impRotY[mIdx] = 0;
        impSizes[mIdx * 2] = metrics[mIdx].width;
        impSizes[mIdx * 2 + 1] = metrics[mIdx].height;
        impMinY[mIdx] = metrics[mIdx].minY;
        impSeed[mIdx] = computeTreeLodSeed(12345, mIdx);
      }
    }
    impMesh.instanceMatrix.needsUpdate = true;
    group.add(impMesh);
    return group;
  }

  getStats(nowMs = this.lastStatsNowMs): TreeSystemStats {
    let activeDrawCalls = this.lod2HighWater > 0 ? 1 : 0;
    let shadowOnlyDrawCalls = 0;
    let totalCap = this.lod2PoolState.capacity;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      if (this.lod0PoolState[m].count > 0) activeDrawCalls++;
      if (this.lod1PoolState[m].count > 0) activeDrawCalls++;
      if (this.lod1ShadowPoolState[m].count > 0) shadowOnlyDrawCalls++;
      totalCap +=
        this.lod0PoolState[m].capacity +
        this.lod1PoolState[m].capacity +
        this.lod1ShadowPoolState[m].capacity;
    }

    let classifiesPerSec = 0;
    let bytesLastSec = 0;
    const cutoff = nowMs - STAT_WINDOW_MS;
    for (let i = 0; i < this.statCount; i++) {
      const idx = (this.statWrite - 1 - i + STAT_HISTORY_CAP) % STAT_HISTORY_CAP;
      const t = this.statTimes[idx];
      if (t >= cutoff && t <= nowMs + 1) {
        classifiesPerSec++;
        bytesLastSec += this.statBytes[idx];
      }
    }

    return {
      catalogBuildMs: this.catalogBuildMs,
      impostorBakeMs: this.impostorBakeMs,
      impostorVramMb: this.impostorAtlas.vramBytes / (1024 * 1024),
      impostorCombinedAtlas: this.impostorAtlas.combinedAtlas,
      registeredTrees: this.totalRegisteredTrees,
      registeredTiles: this.tiles.size,
      checkedTilesLastClassify: this.checkedTilesLastClassify,
      lod0Count: this.lastLod0Count,
      lod1Count: this.lastLod1Count,
      lod1ShadowCount: this.lastLod1ShadowCount,
      lod2Count: this.totalRegisteredTrees,
      lod2BufferSlots: this.lod2HighWater,
      lod2FreeSlots: this.lod2FreeSlotTotal,
      drawCalls: activeDrawCalls,
      maxDrawCalls: TREE_MODEL_COUNT * 2 + 1, // 73 main-pass draw calls (<= 76)
      shadowOnlyDrawCalls,
      lastClassifyMs: this.lastClassifyMs,
      lastClassifyBytes: this.lastClassifyBytes,
      totalClassifies: this.totalClassifies,
      totalUploadedBytes: this.totalUploadedBytes,
      classifiesPerSec,
      uploadKbPerSec: bytesLastSec / 1024,
      capacityTotal: totalCap,
      speciesCount: TREE_SPECIES_LIST.length,
      modelCount: TREE_MODEL_COUNT,
      impostorTileSizePx: this.impostorAtlas.tileSizePx,
      debugLodColors: this.materials.getDebugLodColors(),
    };
  }

  /** Exposes generated models and texture mipmaps for cache parity tests. */
  getDebugAssets(): {
    models: GeneratedTreeModel[];
    foliageMipmaps: ReadonlyArray<MipLevelData>;
    impostorMipmaps: ReadonlyArray<MipLevelData>;
    impostorMetrics: ReadonlyArray<ImpostorModelMetric>;
    impostorLayout: ImpostorAtlasLayout;
  } {
    const fTex = this.foliageAtlas as THREE.DataTexture;
    const iTex = this.impostorAtlas.colorTexture as THREE.DataTexture;
    const fMips = (fTex.mipmaps as unknown as MipLevelData[] | undefined) ?? [];
    const iMips = (iTex.mipmaps as unknown as MipLevelData[] | undefined) ?? [];
    return {
      models: this.models,
      foliageMipmaps: fMips,
      impostorMipmaps: iMips,
      impostorMetrics: this.impostorAtlas.metrics,
      impostorLayout: this.impostorAtlas.layout,
    };
  }

  dispose(): void {
    this.tiles.clear();
    this.tileGrid.clear();
    this.lod2FreeList.length = 0;
    this.lod2FreeSlotTotal = 0;
    this.lod2HighWater = 0;
    this.totalRegisteredTrees = 0;
    for (const m of this.lod0Meshes) {
      if (!m) continue;
      disposeInstancedGeometryWrapper(m.geometry);
      m.dispose();
    }
    for (const m of this.lod1Meshes) {
      if (!m) continue;
      disposeInstancedGeometryWrapper(m.geometry);
      m.dispose();
    }
    for (const m of this.lod1ShadowMeshes) {
      if (!m) continue;
      disposeInstancedGeometryWrapper(m.geometry);
      m.dispose();
    }
    this.lod2Mesh.dispose();
    this.lod2Mesh.geometry.dispose();
    for (const g of this.lod0Geos) {
      if (g) g.dispose();
    }
    for (const g of this.lod1Geos) {
      if (g) g.dispose();
    }
    this.impostorBaseGeo.dispose();
    if (this.nurseryGroup) {
      this.nurseryGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mm = obj as THREE.Mesh;
          if (mm.geometry && mm.geometry.type === 'PlaneGeometry') mm.geometry.dispose();
        }
      });
      this.root.remove(this.nurseryGroup);
      this.nurseryGroup = null;
    }
    for (const m of this.nurseryMats) m.dispose();
    this.nurseryMats.length = 0;
    this.materials.dispose();
    this.impostorAtlas.dispose();
    this.foliageAtlas.dispose();
    this.root.clear();
  }
}

export interface CreateTreeSystemAsyncOptions {
  renderer?: THREE.WebGLRenderer | null;
  maxAnisotropy?: number;
  enableAlphaToCoverage?: boolean;
  onStep?: (progress: number, label: string) => void;
  /** Optional yield override for deterministic timing tests. */
  yieldFn?: () => Promise<void>;
  /** Optional cache store override (defaults to IndexedDB; pass null to disable). */
  cacheStore?: TreeCacheStore | null;
  /** Allow Worker + OffscreenCanvas offloading when supported (default true). */
  useWorker?: boolean;
  /** Skip render-to-texture bake and use 1x2 fallback atlas (testing/headless). */
  skipImpostorBake?: boolean;
  /** Override impostor tile cell size for testing. */
  forcedTileSizePx?: number;
  /** Optional test hook invoked only when models are freshly generated (not on cache hit). */
  onModelsGenerated?: () => void;
}

interface TreeWorkerClient {
  request<T extends TreeWorkerResponse['type']>(
    payload:
      | { type: 'generateModels' }
      | { type: 'buildFoliageAtlas' }
      | { type: 'postProcessImpostor'; combinedData: Uint8Array; layout: ImpostorAtlasLayout },
    transfer?: Transferable[]
  ): Promise<Extract<TreeWorkerResponse, { type: T }>>;
  terminate(): void;
}

function tryCreateTreeWorker(): TreeWorkerClient | null {
  if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
    return null;
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL('./treeWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (msg: TreeWorkerResponse) => void; reject: (err: Error) => void }
  >();
  let terminated = false;

  const failAll = (err: Error) => {
    pending.forEach((p) => p.reject(err));
    pending.clear();
  };

  worker.onmessage = (ev: MessageEvent<TreeWorkerResponse>) => {
    const msg = ev.data;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (!msg.ok) {
      entry.reject(new Error(msg.error));
    } else {
      entry.resolve(msg);
    }
  };
  worker.onerror = (ev) => {
    failAll(new Error(ev.message || 'Tree worker error'));
  };

  return {
    request(payload, transfer) {
      if (terminated) {
        return Promise.reject(new Error('Tree worker already terminated'));
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, {
          resolve: resolve as (msg: TreeWorkerResponse) => void,
          reject,
        });
        try {
          worker.postMessage({ ...payload, id } as TreeWorkerRequest, transfer ?? []);
        } catch (err) {
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    },
    terminate() {
      if (terminated) return;
      terminated = true;
      failAll(new Error('Tree worker terminated'));
      try {
        worker.terminate();
      } catch {
        // Ignore terminate errors
      }
    },
  };
}

/**
 * Builds `TreeSystem` asynchronously without blocking the main thread (> ~50 ms per slice):
 * 1) Checks persistent IndexedDB cache (`cacheKey = catalogVersion + speciesHash + tileSize + generatorVersion`).
 *    On hit, restores models, foliage mipmaps, and impostor mipmaps byte-for-byte with zero bake.
 * 2) On miss, offloads model generation, foliage atlas painting/mipmaps, and impostor dilation/mipmaps
 *    to `treeWorker.ts` when `Worker` + `OffscreenCanvas` are available; otherwise chunks everything
 *    across frames on the main thread. Render-to-texture impostor baking runs in batches of 4 models.
 */
export async function createTreeSystemAsync(
  options: CreateTreeSystemAsyncOptions = {}
): Promise<TreeSystem> {
  const yieldFn = options.yieldFn ?? yieldTreeTaskFrame;
  const aniso = options.maxAnisotropy ?? 4;
  const tileSizePx =
    options.forcedTileSizePx ??
    (options.renderer ? computeImpostorTileSizePx(options.renderer.capabilities?.maxTextureSize ?? 2048) : 128);
  const layout = computeImpostorAtlasLayout(tileSizePx);
  const cacheKey = computeTreeCacheKey(tileSizePx);
  const tCat0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  options.onStep?.(0.05, 'Generando árboles…');
  const cached = await loadCachedTreeAssets(cacheKey, options.cacheStore);
  if (cached) {
    const foliageAtlas = buildFoliageAtlasFromMipmaps(cached.foliageMipmaps, aniso);
    const impostorAtlas = createImpostorAtlasFromMipmaps(
      cached.impostorMipmaps,
      cached.impostorMetrics,
      layout,
      0
    );
    const ts = new TreeSystem({
      renderer: options.renderer ?? null,
      maxAnisotropy: aniso,
      enableAlphaToCoverage: options.enableAlphaToCoverage,
      pregeneratedModels: cached.models,
      pregeneratedFoliageAtlas: foliageAtlas,
      pregeneratedImpostorAtlas: impostorAtlas,
      skipPoolBuild: true,
      catalogBuildMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tCat0,
      usedCache: true,
      isFallback: false,
    });
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      const g0 = buildTreeBufferGeometry(cached.models[m].lod0);
      const g1 = buildTreeBufferGeometry(cached.models[m].lod1);
      matchLod1LuminanceToLod0(cached.models[m].lod0, cached.models[m].lod1, g1);
      ts.initModelPoolSlot(m, g0, g1);
      if ((m + 1) % 4 === 0 && m + 1 < TREE_MODEL_COUNT) {
        await yieldFn();
      }
    }
    options.onStep?.(1, 'Generando árboles…');
    return ts;
  }

  let worker = options.useWorker !== false ? tryCreateTreeWorker() : null;
  try {
    let models: GeneratedTreeModel[] | null = null;
    if (worker) {
      try {
        const res = await worker.request<'generateModels'>({ type: 'generateModels' });
        models = res.models;
      } catch {
        worker.terminate();
        worker = null;
      }
    }

    if (!models) {
      models = [];
      let sliceT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      for (let s = 0; s < TREE_SPECIES_LIST.length; s++) {
        for (let v = 0; v < TREE_VARIANTS_PER_SPECIES; v++) {
          const mIdx = s * TREE_VARIANTS_PER_SPECIES + v;
          if (mIdx < TREE_MODEL_COUNT) {
            models.push(generateTreeModel(mIdx));
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (v + 1 < TREE_VARIANTS_PER_SPECIES && now - sliceT0 >= 14) {
              await yieldFn();
              sliceT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
            }
          }
        }
        options.onStep?.(0.05 + 0.2 * ((s + 1) / TREE_SPECIES_LIST.length), 'Generando árboles…');
        await yieldFn();
        sliceT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    } else {
      options.onStep?.(0.25, 'Generando árboles…');
      await yieldFn();
    }
    options.onModelsGenerated?.();
    const catalogBuildMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tCat0;

    let foliageMipmaps: MipLevelData[] | null = null;
    if (worker) {
      try {
        const res = await worker.request<'buildFoliageAtlas'>({ type: 'buildFoliageAtlas' });
        foliageMipmaps = res.mipmaps;
      } catch {
        worker.terminate();
        worker = null;
      }
    }
    if (!foliageMipmaps) {
      foliageMipmaps = await createFoliageAtlasMipmapsAsync(yieldFn);
    }
    const foliageAtlas = buildFoliageAtlasFromMipmaps(foliageMipmaps, aniso);
    options.onStep?.(0.35, 'Generando árboles…');
    await yieldFn();

    // Build geometry buffers in batches of 4 models before baking so bake reuses LOD0 geos directly
    const lod0Geos: THREE.BufferGeometry[] = new Array(TREE_MODEL_COUNT);
    const lod1Geos: THREE.BufferGeometry[] = new Array(TREE_MODEL_COUNT);
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      lod0Geos[m] = buildTreeBufferGeometry(models[m].lod0);
      const g1 = buildTreeBufferGeometry(models[m].lod1);
      matchLod1LuminanceToLod0(models[m].lod0, models[m].lod1, g1);
      lod1Geos[m] = g1;
      if ((m + 1) % 4 === 0 && m + 1 < TREE_MODEL_COUNT) {
        options.onStep?.(0.35 + 0.1 * ((m + 1) / TREE_MODEL_COUNT), 'Generando árboles…');
        await yieldFn();
      }
    }

    options.onStep?.(0.45, 'Horneando vegetación lejana…');
    let impostorAtlas: BakedTreeImpostorAtlas;
    let impostorMipmapsForCache: MipLevelData[] | null = null;

    if (options.renderer && !options.skipImpostorBake) {
      try {
        const postProcessFn = worker
          ? async (combinedData: Uint8Array, bakeLayout: ImpostorAtlasLayout) => {
              const res = await worker!.request<'postProcessImpostor'>(
                { type: 'postProcessImpostor', combinedData, layout: bakeLayout },
                [combinedData.buffer as ArrayBuffer]
              );
              return res.mipmaps;
            }
          : undefined;
        const baked = await bakeTreeImpostorAtlasAsync(options.renderer, models, foliageAtlas, {
          batchSize: 4,
          yieldFn,
          lod0Geometries: lod0Geos,
          postProcessFn,
          onProgress: (frac) => {
            options.onStep?.(0.45 + frac * 0.45, 'Horneando vegetación lejana…');
          },
        });
        impostorAtlas = baked.atlas;
        impostorMipmapsForCache = baked.mipmaps;
      } catch (err) {
        console.warn('[TreeSystem] Error horneando impostores; usando atlas de respaldo:', err);
        impostorAtlas = createFallbackImpostorAtlas(models);
      }
    } else {
      impostorAtlas = createFallbackImpostorAtlas(models);
    }

    const ts = new TreeSystem({
      renderer: options.renderer ?? null,
      maxAnisotropy: aniso,
      enableAlphaToCoverage: options.enableAlphaToCoverage,
      pregeneratedModels: models,
      pregeneratedFoliageAtlas: foliageAtlas,
      pregeneratedImpostorAtlas: impostorAtlas,
      skipPoolBuild: true,
      catalogBuildMs,
      usedCache: false,
      isFallback: false,
    });

    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      ts.initModelPoolSlot(m, lod0Geos[m], lod1Geos[m]);
      if ((m + 1) % 4 === 0 && m + 1 < TREE_MODEL_COUNT) {
        await yieldFn();
      }
    }

    if (impostorMipmapsForCache) {
      const record: CachedTreeAssets = {
        key: cacheKey,
        catalogVersion: TREE_CATALOG_VERSION,
        generatorVersion: TREE_GENERATOR_VERSION,
        impostorTileSizePx: impostorAtlas.tileSizePx,
        models,
        foliageMipmaps,
        impostorMipmaps: impostorMipmapsForCache,
        impostorMetrics: impostorAtlas.metrics,
      };
      void saveCachedTreeAssets(record, options.cacheStore);
    }

    options.onStep?.(1, 'Horneando vegetación lejana…');
    return ts;
  } finally {
    worker?.terminate();
  }
}
