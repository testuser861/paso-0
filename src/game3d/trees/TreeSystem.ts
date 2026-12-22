import * as THREE from 'three';
import {
  buildTreeBufferGeometry,
  generateAllTreeModels,
  type GeneratedTreeModel,
} from './treeGenerator';
import {
  bakeTreeImpostorAtlas,
  createFallbackImpostorAtlas,
  type BakedTreeImpostorAtlas,
} from './treeImpostorBaker';
import { createTreeMaterialSet, type TreeMaterialSet } from './treeMaterials';
import {
  TREE_CLASSIFY_INTERVAL_MS,
  TREE_CLASSIFY_MOVE_M,
  TREE_LOD0_DIST_M,
  TREE_LOD1_DIST_M,
  TREE_MAX_PROP_DIST_M,
  TREE_MODEL_COUNT,
  TREE_SPECIES_LIST,
  TREE_VARIANTS_PER_SPECIES,
  computeTreeInstanceParams,
  selectTreeModelForInstance,
} from './treeSpecies';
import { createFoliageAtlasTexture } from './treeTextures';

export interface TileTreeInput {
  x: number;
  y: number;
  z: number;
  scale: number;
  isPalm: boolean;
  rotY: number;
  colorIdx: number;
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
  registeredTrees: number;
  registeredTiles: number;
  lod0Count: number;
  lod1Count: number;
  lod2Count: number;
  drawCalls: number;
  maxDrawCalls: number;
  lastClassifyMs: number;
  capacityTotal: number;
  speciesCount: number;
  modelCount: number;
  impostorTileSizePx: number;
}

interface StoredTileRecord {
  key: string;
  count: number;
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
}

interface PoolGrowthState {
  capacity: number;
  count: number;
}

const POOL_BLOCK_SIZE = 128;
const LOD2_MAX_BLOCK = 512;
const INITIAL_LOD0_CAP = 64;
const INITIAL_LOD1_CAP = 128;
const INITIAL_LOD2_CAP = 512;

function roundUpBlock(needed: number, block: number): number {
  return Math.max(block, Math.ceil(needed / block) * block);
}

function createImpostorQuadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
  // Pivot at base center (y in [0, 1], x in [-0.5, 0.5])
  geo.translate(0, 0.5, 0);
  return geo;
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
  out[o + 1] = (cx * sz) * scale;
  out[o + 2] = (-sy * cz + cy * sx * sz) * scale;
  out[o + 3] = (-cy * sz + sy * sx * cz) * scale;
  out[o + 4] = (cx * cz) * scale;
  out[o + 5] = (sy * sz + cy * sx * cz) * scale;
  out[o + 6] = (sy * cx) * scale;
  out[o + 7] = -sx * scale;
  out[o + 8] = (cy * cx) * scale;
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

export class TreeSystem {
  readonly root = new THREE.Group();
  readonly models: GeneratedTreeModel[];
  readonly catalogBuildMs: number;
  readonly impostorBakeMs: number;

  private readonly foliageAtlas: THREE.Texture;
  private readonly materials: TreeMaterialSet;
  private readonly impostorAtlas: BakedTreeImpostorAtlas;
  private readonly impostorMaterial: THREE.ShaderMaterial;

  private readonly lod0Geos: THREE.BufferGeometry[] = [];
  private readonly lod1Geos: THREE.BufferGeometry[] = [];
  private readonly impostorBaseGeo: THREE.BufferGeometry;

  private readonly lod0Meshes: THREE.InstancedMesh[] = [];
  private readonly lod1Meshes: THREE.InstancedMesh[] = [];
  private readonly lod0PoolState: PoolGrowthState[] = [];
  private readonly lod1PoolState: PoolGrowthState[] = [];
  private lod2Mesh: THREE.InstancedMesh;
  private lod2PoolState: PoolGrowthState = { capacity: INITIAL_LOD2_CAP, count: 0 };
  private lod2ModelIdAttr!: THREE.InstancedBufferAttribute;
  private lod2RotYAttr!: THREE.InstancedBufferAttribute;
  private lod2SizeAttr!: THREE.InstancedBufferAttribute;
  private lod2TintAttr!: THREE.InstancedBufferAttribute;
  private lod2NoFadeAttr!: THREE.InstancedBufferAttribute;

  private readonly tiles = new Map<string, StoredTileRecord>();
  private totalRegisteredTrees = 0;
  private dirty = true;
  private lastClassifyMs = 0;
  private lastClassifyTimeMs = -Infinity;
  private lastCamX = Infinity;
  private lastCamZ = Infinity;
  private lastLod0Count = 0;
  private lastLod1Count = 0;
  private lastLod2Count = 0;

  // Nursery ("Vivero") inspection row group
  private nurseryGroup: THREE.Group | null = null;
  private readonly nurseryMats: THREE.Material[] = [];
  private shadowsEnabled = true;

  // Reusable scratch buffers for zero-GC classification
  private readonly lod0Desired = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod1Desired = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod0Write = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod1Write = new Int32Array(TREE_MODEL_COUNT);
  private readonly lod0MatArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1MatArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod0ColArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);
  private readonly lod1ColArrs: Array<Float32Array | null> = new Array(TREE_MODEL_COUNT).fill(null);

  constructor(options: {
    renderer?: THREE.WebGLRenderer | null;
    maxAnisotropy?: number;
    enableAlphaToCoverage?: boolean;
    pregeneratedModels?: GeneratedTreeModel[];
  } = {}) {
    this.root.name = 'aburra-tree-system';

    const tCat0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.models = options.pregeneratedModels ?? generateAllTreeModels();
    this.catalogBuildMs = options.pregeneratedModels
      ? 0
      : (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tCat0;

    const aniso = options.maxAnisotropy ?? 4;
    this.foliageAtlas = createFoliageAtlasTexture(aniso);
    const useA2C =
      options.enableAlphaToCoverage ??
      Boolean(options.renderer?.capabilities?.isWebGL2 && options.renderer?.getContextAttributes()?.antialias);
    this.materials = createTreeMaterialSet(this.foliageAtlas, useA2C);

    if (options.renderer) {
      this.impostorAtlas = bakeTreeImpostorAtlas(options.renderer, this.models, this.foliageAtlas);
    } else {
      this.impostorAtlas = createFallbackImpostorAtlas(this.models);
    }
    this.impostorBakeMs = this.impostorAtlas.bakeMs;

    this.impostorMaterial = this.materials.createImpostorMaterial(
      this.impostorAtlas.colorTexture,
      this.impostorAtlas.normalTexture,
      this.impostorAtlas.cols,
      this.impostorAtlas.rows,
      this.impostorAtlas.viewsPerModel
    );

    this.impostorBaseGeo = createImpostorQuadGeometry();

    // 24 LOD0 + 24 LOD1 InstancedMeshes
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      const g0 = buildTreeBufferGeometry(this.models[m].lod0);
      const g1 = buildTreeBufferGeometry(this.models[m].lod1);
      this.lod0Geos.push(g0);
      this.lod1Geos.push(g1);

      const m0 = this.createStandardPoolMesh(g0, this.materials.lod0Material, INITIAL_LOD0_CAP, true, `tree-lod0-${m}`);
      const m1 = this.createStandardPoolMesh(g1, this.materials.lod1Material, INITIAL_LOD1_CAP, false, `tree-lod1-${m}`);
      this.lod0Meshes.push(m0);
      this.lod1Meshes.push(m1);
      this.lod0PoolState.push({ capacity: INITIAL_LOD0_CAP, count: 0 });
      this.lod1PoolState.push({ capacity: INITIAL_LOD1_CAP, count: 0 });
      this.root.add(m0);
      this.root.add(m1);
    }

    // 1 shared LOD2 cylindrical impostor InstancedMesh -> total max draw calls = 49 (<= 70)
    this.lod2Mesh = this.createImpostorPoolMesh(INITIAL_LOD2_CAP);
    this.root.add(this.lod2Mesh);
  }

  private createStandardPoolMesh(
    geo: THREE.BufferGeometry,
    mat: THREE.MeshLambertMaterial,
    capacity: number,
    castShadow: boolean,
    name: string
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, capacity);
    mesh.name = name;
    mesh.count = 0;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Allocate instanceColor buffer upfront filled with neutral white
    const colArr = new Float32Array(capacity * 3);
    colArr.fill(1.0);
    const colAttr = new THREE.InstancedBufferAttribute(colArr, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = colAttr;
    if (castShadow) {
      mesh.customDepthMaterial = this.materials.depthMaterial;
    }
    return mesh;
  }

  private createImpostorPoolMesh(capacity: number): THREE.InstancedMesh {
    const geo = this.impostorBaseGeo.clone();
    const modelIdArr = new Float32Array(capacity);
    const rotYArr = new Float32Array(capacity);
    const sizeArr = new Float32Array(capacity * 2);
    const tintArr = new Float32Array(capacity * 3);
    tintArr.fill(1.0);
    const noFadeArr = new Float32Array(capacity);

    this.lod2ModelIdAttr = new THREE.InstancedBufferAttribute(modelIdArr, 1);
    this.lod2RotYAttr = new THREE.InstancedBufferAttribute(rotYArr, 1);
    this.lod2SizeAttr = new THREE.InstancedBufferAttribute(sizeArr, 2);
    this.lod2TintAttr = new THREE.InstancedBufferAttribute(tintArr, 3);
    this.lod2NoFadeAttr = new THREE.InstancedBufferAttribute(noFadeArr, 1);

    this.lod2ModelIdAttr.setUsage(THREE.DynamicDrawUsage);
    this.lod2RotYAttr.setUsage(THREE.DynamicDrawUsage);
    this.lod2SizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.lod2TintAttr.setUsage(THREE.DynamicDrawUsage);
    this.lod2NoFadeAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('aModelId', this.lod2ModelIdAttr);
    geo.setAttribute('aTreeRotY', this.lod2RotYAttr);
    geo.setAttribute('aImpostorSize', this.lod2SizeAttr);
    geo.setAttribute('aTintColor', this.lod2TintAttr);
    geo.setAttribute('aNoFade', this.lod2NoFadeAttr);

    const mesh = new THREE.InstancedMesh(geo, this.impostorMaterial, capacity);
    mesh.name = 'tree-lod2-impostors';
    mesh.count = 0;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return mesh;
  }

  private ensureLodPoolCapacity(lod: 0 | 1, modelIdx: number, needed: number): void {
    const state = lod === 0 ? this.lod0PoolState[modelIdx] : this.lod1PoolState[modelIdx];
    if (needed <= state.capacity) return;

    const newCap = roundUpBlock(needed, POOL_BLOCK_SIZE);
    const oldMesh = lod === 0 ? this.lod0Meshes[modelIdx] : this.lod1Meshes[modelIdx];
    const geo = lod === 0 ? this.lod0Geos[modelIdx] : this.lod1Geos[modelIdx];
    const mat = lod === 0 ? this.materials.lod0Material : this.materials.lod1Material;
    const newMesh = this.createStandardPoolMesh(
      geo,
      mat,
      newCap,
      lod === 0 && this.shadowsEnabled,
      oldMesh.name
    );
    if (lod === 0) {
      newMesh.customDepthMaterial = this.materials.depthMaterial;
    }
    this.root.remove(oldMesh);
    oldMesh.dispose();
    this.root.add(newMesh);
    if (lod === 0) {
      this.lod0Meshes[modelIdx] = newMesh;
    } else {
      this.lod1Meshes[modelIdx] = newMesh;
    }
    state.capacity = newCap;
  }

  private ensureLod2Capacity(needed: number): void {
    if (needed <= this.lod2PoolState.capacity) return;
    const newCap = roundUpBlock(needed, LOD2_MAX_BLOCK);
    const oldMesh = this.lod2Mesh;
    const oldGeo = oldMesh.geometry;
    this.root.remove(oldMesh);
    oldMesh.dispose();
    oldGeo.dispose();
    this.lod2Mesh = this.createImpostorPoolMesh(newCap);
    this.root.add(this.lod2Mesh);
    this.lod2PoolState.capacity = newCap;
  }

  /**
   * Registers all tree instances for a loaded streaming tile (local coords offset by tile center).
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

    for (let i = 0; i < n; i++) {
      const t = trees[i];
      const wx = centerX + t.x;
      const wz = centerZ + t.z;
      const isPark = isParkMask ? isParkMask[i] === 1 : false;
      const modelIdx = selectTreeModelForInstance(t.isPalm, wx, wz, isPark);
      const p = computeTreeInstanceParams(wx, wz, t.scale, t.rotY, t.colorIdx);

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
    }

    this.tiles.set(tileKey, {
      key: tileKey,
      count: n,
      modelIds,
      posX,
      posY,
      posZ,
      scale,
      rotY,
      rotMat9,
      tintR,
      tintG,
      tintB,
    });
    this.totalRegisteredTrees += n;
    this.dirty = true;
  }

  /** Unregisters a tile and guarantees zero leaked tree instances. */
  unregisterTile(tileKey: string): void {
    const rec = this.tiles.get(tileKey);
    if (!rec) return;
    this.totalRegisteredTrees -= rec.count;
    this.tiles.delete(tileKey);
    this.dirty = true;
    if (this.tiles.size === 0) {
      this.clearAllCounts();
    }
  }

  private clearAllCounts(): void {
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      this.lod0Meshes[m].count = 0;
      this.lod1Meshes[m].count = 0;
      this.lod0PoolState[m].count = 0;
      this.lod1PoolState[m].count = 0;
    }
    this.lod2Mesh.count = 0;
    this.lod2PoolState.count = 0;
    this.lastLod0Count = 0;
    this.lastLod1Count = 0;
    this.lastLod2Count = 0;
  }

  /**
   * Reclassifies instances into LOD0 / LOD1 / LOD2 ONLY when dirty, every 200 ms,
   * OR when camera moved > 5 m (zero work on intermediate frames).
   */
  update(cameraPos: { x: number; y: number; z: number }, nowMs: number, force = false): boolean {
    const moveSq =
      (cameraPos.x - this.lastCamX) * (cameraPos.x - this.lastCamX) +
      (cameraPos.z - this.lastCamZ) * (cameraPos.z - this.lastCamZ);
    const shouldClassify =
      force ||
      this.dirty ||
      nowMs - this.lastClassifyTimeMs >= TREE_CLASSIFY_INTERVAL_MS ||
      moveSq > TREE_CLASSIFY_MOVE_M * TREE_CLASSIFY_MOVE_M;

    if (!shouldClassify) {
      return false;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastClassifyTimeMs = nowMs;
    this.lastCamX = cameraPos.x;
    this.lastCamZ = cameraPos.z;
    this.dirty = false;

    const lod0DistSq = TREE_LOD0_DIST_M * TREE_LOD0_DIST_M;
    const lod1DistSq = TREE_LOD1_DIST_M * TREE_LOD1_DIST_M;
    const maxDistSq = TREE_MAX_PROP_DIST_M * TREE_MAX_PROP_DIST_M;

    this.lod0Desired.fill(0);
    this.lod1Desired.fill(0);
    let lod2Desired = 0;

    // Pass 1: count needed slots per model & LOD
    for (const tile of this.tiles.values()) {
      const n = tile.count;
      const px = tile.posX;
      const pz = tile.posZ;
      const mIds = tile.modelIds;
      for (let i = 0; i < n; i++) {
        const dx = px[i] - cameraPos.x;
        const dz = pz[i] - cameraPos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > maxDistSq) continue;
        if (dSq <= lod0DistSq) {
          this.lod0Desired[mIds[i]]++;
        } else if (dSq <= lod1DistSq) {
          this.lod1Desired[mIds[i]]++;
        } else {
          lod2Desired++;
        }
      }
    }

    // Grow pools in blocks only if capacity exceeded
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      if (this.lod0Desired[m] > this.lod0PoolState[m].capacity) {
        this.ensureLodPoolCapacity(0, m, this.lod0Desired[m]);
      }
      if (this.lod1Desired[m] > this.lod1PoolState[m].capacity) {
        this.ensureLodPoolCapacity(1, m, this.lod1Desired[m]);
      }
    }
    if (lod2Desired > this.lod2PoolState.capacity) {
      this.ensureLod2Capacity(lod2Desired);
    }

    // Pass 2: populate matrices & colors with zero heap allocation
    this.lod0Write.fill(0);
    this.lod1Write.fill(0);
    let lod2Write = 0;

    const l2MatArr = this.lod2Mesh.instanceMatrix.array as Float32Array;
    const l2MidArr = this.lod2ModelIdAttr.array as Float32Array;
    const l2RotArr = this.lod2RotYAttr.array as Float32Array;
    const l2SizeArr = this.lod2SizeAttr.array as Float32Array;
    const l2TintArr = this.lod2TintAttr.array as Float32Array;
    const l2NoFadeArr = this.lod2NoFadeAttr.array as Float32Array;
    const metrics = this.impostorAtlas.metrics;
    const l0MatArrs = this.lod0MatArrs;
    const l1MatArrs = this.lod1MatArrs;
    const l0ColArrs = this.lod0ColArrs;
    const l1ColArrs = this.lod1ColArrs;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      l0MatArrs[m] = this.lod0Meshes[m].instanceMatrix.array as Float32Array;
      l1MatArrs[m] = this.lod1Meshes[m].instanceMatrix.array as Float32Array;
      l0ColArrs[m] = this.lod0Meshes[m].instanceColor!.array as Float32Array;
      l1ColArrs[m] = this.lod1Meshes[m].instanceColor!.array as Float32Array;
    }

    for (const tile of this.tiles.values()) {
      const n = tile.count;
      const mIds = tile.modelIds;
      const px = tile.posX;
      const py = tile.posY;
      const pz = tile.posZ;
      const sc = tile.scale;
      const ry = tile.rotY;
      const rm9 = tile.rotMat9;
      const tr = tile.tintR;
      const tg = tile.tintG;
      const tb = tile.tintB;

      for (let i = 0; i < n; i++) {
        const x = px[i];
        const z = pz[i];
        const dx = x - cameraPos.x;
        const dz = z - cameraPos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > maxDistSq) continue;

        const mIdx = mIds[i];
        if (dSq <= lod0DistSq) {
          const w = this.lod0Write[mIdx]++;
          setInstanceMatrixFromRot9(l0MatArrs[mIdx]!, w, x, py[i], z, rm9, i);
          const colArr = l0ColArrs[mIdx]!;
          const co = w * 3;
          colArr[co] = tr[i];
          colArr[co + 1] = tg[i];
          colArr[co + 2] = tb[i];
        } else if (dSq <= lod1DistSq) {
          const w = this.lod1Write[mIdx]++;
          setInstanceMatrixFromRot9(l1MatArrs[mIdx]!, w, x, py[i], z, rm9, i);
          const colArr = l1ColArrs[mIdx]!;
          const co = w * 3;
          colArr[co] = tr[i];
          colArr[co + 1] = tg[i];
          colArr[co + 2] = tb[i];
        } else {
          const w = lod2Write++;
          setInstanceMatrixScaleOnly(l2MatArr, w, x, py[i], z, sc[i]);
          l2MidArr[w] = mIdx;
          l2RotArr[w] = ry[i];
          const met = metrics[mIdx];
          l2SizeArr[w * 2] = met.width;
          l2SizeArr[w * 2 + 1] = met.height;
          const co = w * 3;
          l2TintArr[co] = tr[i];
          l2TintArr[co + 1] = tg[i];
          l2TintArr[co + 2] = tb[i];
          l2NoFadeArr[w] = 0.0;
        }
      }
    }

    let total0 = 0;
    let total1 = 0;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      const c0 = this.lod0Write[m];
      const c1 = this.lod1Write[m];
      const m0 = this.lod0Meshes[m];
      const m1 = this.lod1Meshes[m];
      m0.count = c0;
      m1.count = c1;
      this.lod0PoolState[m].count = c0;
      this.lod1PoolState[m].count = c1;
      if (c0 > 0) {
        m0.instanceMatrix.needsUpdate = true;
        m0.instanceColor!.needsUpdate = true;
      }
      if (c1 > 0) {
        m1.instanceMatrix.needsUpdate = true;
        m1.instanceColor!.needsUpdate = true;
      }
      total0 += c0;
      total1 += c1;
    }

    this.lod2Mesh.count = lod2Write;
    this.lod2PoolState.count = lod2Write;
    if (lod2Write > 0) {
      this.lod2Mesh.instanceMatrix.needsUpdate = true;
      this.lod2ModelIdAttr.needsUpdate = true;
      this.lod2RotYAttr.needsUpdate = true;
      this.lod2SizeAttr.needsUpdate = true;
      this.lod2TintAttr.needsUpdate = true;
      this.lod2NoFadeAttr.needsUpdate = true;
    }

    this.lastLod0Count = total0;
    this.lastLod1Count = total1;
    this.lastLod2Count = lod2Write;
    this.lastClassifyMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return true;
  }

  updateEnvironment(params: {
    timeSec: number;
    windStrength: number;
    sunDir: THREE.Vector3;
    sunColor: THREE.Color;
    hemiSkyColor: THREE.Color;
    hemiGroundColor: THREE.Color;
    fogColor: THREE.Color;
    fogNear: number;
    fogFar: number;
    nightBlend: number;
    cameraPos: THREE.Vector3;
  }): void {
    this.materials.updateEnvironment(params);
  }

  setShadowsEnabled(enabled: boolean): void {
    if (this.shadowsEnabled === enabled) return;
    this.shadowsEnabled = enabled;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      this.lod0Meshes[m].castShadow = enabled;
    }
  }

  getShadowsEnabled(): boolean {
    return this.shadowsEnabled;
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

    // Non-fading preview material so all 3 LODs remain visible regardless of camera distance
    const previewMat = new THREE.MeshLambertMaterial({
      map: this.foliageAtlas,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    this.nurseryMats.push(previewMat);

    // Subtle ground pad beneath Vivero
    const padGeo = new THREE.PlaneGeometry(118, 128);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshBasicMaterial({ color: 0x3b4d34, side: THREE.DoubleSide });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(48, 0.08, -52);
    group.add(pad);
    this.nurseryMats.push(padMat);

    // Shared impostor preview mesh for all 24 models
    const impGeo = this.impostorBaseGeo.clone();
    const impModelIds = new Float32Array(TREE_MODEL_COUNT);
    const impRotY = new Float32Array(TREE_MODEL_COUNT);
    const impSizes = new Float32Array(TREE_MODEL_COUNT * 2);
    const impTints = new Float32Array(TREE_MODEL_COUNT * 3);
    impTints.fill(1.0);
    const impNoFade = new Float32Array(TREE_MODEL_COUNT);
    impNoFade.fill(1.0);
    impGeo.setAttribute('aModelId', new THREE.InstancedBufferAttribute(impModelIds, 1));
    impGeo.setAttribute('aTreeRotY', new THREE.InstancedBufferAttribute(impRotY, 1));
    impGeo.setAttribute('aImpostorSize', new THREE.InstancedBufferAttribute(impSizes, 2));
    impGeo.setAttribute('aTintColor', new THREE.InstancedBufferAttribute(impTints, 3));
    impGeo.setAttribute('aNoFade', new THREE.InstancedBufferAttribute(impNoFade, 1));
    const impMesh = new THREE.InstancedMesh(impGeo, this.impostorMaterial, TREE_MODEL_COUNT);
    impMesh.frustumCulled = false;

    const impMatArr = impMesh.instanceMatrix.array as Float32Array;
    const metrics = this.impostorAtlas.metrics;

    for (let s = 0; s < TREE_SPECIES_LIST.length; s++) {
      const zRow = -s * 15;
      for (let v = 0; v < TREE_VARIANTS_PER_SPECIES; v++) {
        const mIdx = s * TREE_VARIANTS_PER_SPECIES + v;
        const xBase = v * 36;

        // LOD0
        const mesh0 = new THREE.Mesh(this.lod0Geos[mIdx], previewMat);
        mesh0.position.set(xBase, 0.1, zRow);
        mesh0.castShadow = true;
        mesh0.customDepthMaterial = this.materials.depthMaterial;
        group.add(mesh0);

        // LOD1
        const mesh1 = new THREE.Mesh(this.lod1Geos[mIdx], previewMat);
        mesh1.position.set(xBase + 10.5, 0.1, zRow);
        group.add(mesh1);

        // LOD2 impostor
        setInstanceMatrixScaleOnly(impMatArr, mIdx, xBase + 21.0, 0.1, zRow, 1);
        impModelIds[mIdx] = mIdx;
        impRotY[mIdx] = 0;
        impSizes[mIdx * 2] = metrics[mIdx].width;
        impSizes[mIdx * 2 + 1] = metrics[mIdx].height;
      }
    }
    impMesh.instanceMatrix.needsUpdate = true;
    group.add(impMesh);
    return group;
  }

  getStats(): TreeSystemStats {
    let activeDrawCalls = this.lod2PoolState.count > 0 ? 1 : 0;
    let totalCap = this.lod2PoolState.capacity;
    for (let m = 0; m < TREE_MODEL_COUNT; m++) {
      if (this.lod0PoolState[m].count > 0) activeDrawCalls++;
      if (this.lod1PoolState[m].count > 0) activeDrawCalls++;
      totalCap += this.lod0PoolState[m].capacity + this.lod1PoolState[m].capacity;
    }
    return {
      catalogBuildMs: this.catalogBuildMs,
      impostorBakeMs: this.impostorBakeMs,
      registeredTrees: this.totalRegisteredTrees,
      registeredTiles: this.tiles.size,
      lod0Count: this.lastLod0Count,
      lod1Count: this.lastLod1Count,
      lod2Count: this.lastLod2Count,
      drawCalls: activeDrawCalls,
      maxDrawCalls: TREE_MODEL_COUNT * 2 + 1, // 49 <= 70
      lastClassifyMs: this.lastClassifyMs,
      capacityTotal: totalCap,
      speciesCount: TREE_SPECIES_LIST.length,
      modelCount: TREE_MODEL_COUNT,
      impostorTileSizePx: this.impostorAtlas.tileSizePx,
    };
  }

  dispose(): void {
    this.tiles.clear();
    this.totalRegisteredTrees = 0;
    for (const m of this.lod0Meshes) m.dispose();
    for (const m of this.lod1Meshes) m.dispose();
    this.lod2Mesh.dispose();
    this.lod2Mesh.geometry.dispose();
    for (const g of this.lod0Geos) g.dispose();
    for (const g of this.lod1Geos) g.dispose();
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
