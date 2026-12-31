export type TreeSpeciesId =
  | 'guayacan_amarillo'
  | 'guayacan_rosado'
  | 'saman'
  | 'mango'
  | 'urapan'
  | 'palma'
  | 'guadua'
  | 'arbusto'
  | 'araucaria'
  | 'palma_abanico'
  | 'veranera'
  | 'duranta';

export type CrownShape = 'round' | 'umbrella' | 'conical' | 'columnar';

export type FoliageAtlasSlot =
  | 0 // Broad tropical leaf cluster (guayacán/mango)
  | 1 // Wide compound leaf cluster (samán/ceiba)
  | 2 // Narrow elongated leaf cluster (urapán/eucalipto)
  | 3 // Palm frond leaflet fan
  | 4 // Yellow guayacán flower cluster
  | 5 // Pink guayacán flower cluster
  | 6 // Fine shrub/bamboo leaf tuft
  | 7; // Solid opaque neutral white (used for wood/bark in shared material)

export const SOLID_WOOD_ATLAS_SLOT: FoliageAtlasSlot = 7;

export interface TreeSpeciesParams {
  id: TreeSpeciesId;
  displayName: string;
  /** Deterministic base seed for variant 0 (variants add prime offsets). */
  baseSeed: number;
  /** Generator mode. */
  kind: 'recursive' | 'palm' | 'fan_palm' | 'guadua' | 'shrub' | 'araucaria';
  /** Base trunk height in meters (before variant jitter). */
  trunkHeightM: number;
  /** Base trunk radius at ground level (meters). */
  trunkRadiusM: number;
  /** Total recursive branching levels (3 or 4 for recursive trees). */
  levels: number;
  /** Child branches spawned per node. */
  branchesPerLevel: number;
  /** Outward branching angle in radians. */
  branchAngleRad: number;
  /** Branch curvature amount (0..1). */
  curvature: number;
  /** Gravity / droop factor (0..1). */
  gravity: number;
  /** Radius shrink factor per recursion level. */
  radiusDecay: number;
  /** Length shrink factor per recursion level. */
  lengthDecay: number;
  /** Crown silhouette shape. */
  crownShape: CrownShape;
  /** Target leaf card count at LOD0. */
  leafDensity: number;
  /** Leaf card width/length in meters at LOD0. */
  leafCardSizeM: number;
  /** Minimum expected bounding box height (m) for validation. */
  minHeightM: number;
  /** Maximum expected bounding box height (m) for validation. */
  maxHeightM: number;
  /** Trunk/bark RGB colors (0..1 linear-ish sRGB base). */
  barkColor: readonly [number, number, number];
  /** Primary foliage tint RGB colors (0..1). */
  leafColor: readonly [number, number, number];
  /** Optional accent/flower tint RGB colors (0..1). */
  flowerColor?: readonly [number, number, number];
  /** Foliage atlas slot (0..6) for leaf cards. */
  leafSlot: FoliageAtlasSlot;
  /** Optional secondary atlas slot (flowers for guayacanes). */
  flowerSlot?: FoliageAtlasSlot;
  /** Ratio of flower cards vs leaf cards (0..1). */
  flowerRatio?: number;
  /** Triangle budget for LOD0. */
  lod0MaxTris: number;
  /** Triangle budget for LOD1. */
  lod1MaxTris: number;
  /** Physical trunk collision contract attached directly to the tree species asset. */
  collision: TreeCollisionSpec;
}

export interface TreeCollisionSpec {
  /** Base trunk collision radius at 1.0x scale (meters). */
  trunkRadiusM: number;
  /** Effective blocking height in meters at 1.0x scale. */
  colliderHeightM: number;
  /** True for solid trunks/palms/guadua clumps; false for soft walk-through shrubs. */
  blocksMovement: boolean;
}

export const TREE_VARIANTS_PER_SPECIES = 3;
export const TREE_LOD0_FADE_START_M = 45;
export const TREE_LOD0_DIST_M = 65;
export const TREE_LOD1_FADE_START_M = 150;
export const TREE_LOD1_DIST_M = 190;
export const TREE_SHADOW_DIST_M = 80;
export const TREE_MAX_FADE_START_M = 2200;
export const TREE_MAX_PROP_DIST_M = 2500;
export const TREE_CLASSIFY_INTERVAL_MS = 200;
export const TREE_CLASSIFY_MOVE_M = 5;
export const TREE_CLASSIFY_IDLE_MOVE_M = 1;
export const TREE_CLASSIFY_ROT_DEG = 8;
export const TREE_CLASSIFY_MARGIN_M = TREE_CLASSIFY_MOVE_M + 2;
export const TREE_FRUSTUM_PAD_M = 15;

export const TREE_SPECIES_LIST: ReadonlyArray<TreeSpeciesParams> = [
  {
    id: 'guayacan_amarillo',
    displayName: 'Guayacán Amarillo',
    baseSeed: 1013,
    kind: 'recursive',
    trunkHeightM: 3.9,
    trunkRadiusM: 0.31,
    levels: 4,
    branchesPerLevel: 3,
    branchAngleRad: 0.62,
    curvature: 0.26,
    gravity: 0.14,
    radiusDecay: 0.62,
    lengthDecay: 0.72,
    crownShape: 'round',
    leafDensity: 130,
    leafCardSizeM: 1.55,
    minHeightM: 6.5,
    maxHeightM: 14.5,
    barkColor: [0.34, 0.26, 0.19],
    leafColor: [0.27, 0.46, 0.21],
    flowerColor: [0.98, 0.80, 0.12],
    leafSlot: 0,
    flowerSlot: 4,
    flowerRatio: 0.72,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.34, colliderHeightM: 4.0, blocksMovement: true },
  },
  {
    id: 'guayacan_rosado',
    displayName: 'Guayacán Rosado',
    baseSeed: 2027,
    kind: 'recursive',
    trunkHeightM: 3.7,
    trunkRadiusM: 0.30,
    levels: 4,
    branchesPerLevel: 3,
    branchAngleRad: 0.65,
    curvature: 0.28,
    gravity: 0.16,
    radiusDecay: 0.61,
    lengthDecay: 0.71,
    crownShape: 'round',
    leafDensity: 135,
    leafCardSizeM: 1.55,
    minHeightM: 6.0,
    maxHeightM: 14.0,
    barkColor: [0.35, 0.27, 0.21],
    leafColor: [0.25, 0.44, 0.20],
    flowerColor: [0.93, 0.45, 0.66],
    leafSlot: 0,
    flowerSlot: 5,
    flowerRatio: 0.76,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.33, colliderHeightM: 3.8, blocksMovement: true },
  },
  {
    id: 'saman',
    displayName: 'Samán / Ceiba',
    baseSeed: 3037,
    kind: 'recursive',
    trunkHeightM: 4.5,
    trunkRadiusM: 0.58,
    levels: 4,
    branchesPerLevel: 3,
    branchAngleRad: 0.88,
    curvature: 0.24,
    gravity: 0.12,
    radiusDecay: 0.62,
    lengthDecay: 0.76,
    crownShape: 'umbrella',
    leafDensity: 165,
    leafCardSizeM: 2.25,
    minHeightM: 8.5,
    maxHeightM: 18.0,
    barkColor: [0.32, 0.27, 0.22],
    leafColor: [0.22, 0.46, 0.20],
    leafSlot: 1,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.60, colliderHeightM: 4.6, blocksMovement: true },
  },
  {
    id: 'mango',
    displayName: 'Mango',
    baseSeed: 4049,
    kind: 'recursive',
    trunkHeightM: 3.1,
    trunkRadiusM: 0.40,
    levels: 4,
    branchesPerLevel: 3,
    branchAngleRad: 0.72,
    curvature: 0.22,
    gravity: 0.18,
    radiusDecay: 0.63,
    lengthDecay: 0.70,
    crownShape: 'round',
    leafDensity: 170,
    leafCardSizeM: 1.65,
    minHeightM: 5.5,
    maxHeightM: 12.5,
    barkColor: [0.30, 0.23, 0.17],
    leafColor: [0.18, 0.42, 0.17],
    leafSlot: 0,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.42, colliderHeightM: 3.2, blocksMovement: true },
  },
  {
    id: 'urapan',
    displayName: 'Urapán / Eucalipto',
    baseSeed: 5059,
    kind: 'recursive',
    trunkHeightM: 6.2,
    trunkRadiusM: 0.34,
    levels: 3,
    branchesPerLevel: 3,
    branchAngleRad: 0.42,
    curvature: 0.30,
    gravity: 0.22,
    radiusDecay: 0.58,
    lengthDecay: 0.68,
    crownShape: 'columnar',
    leafDensity: 145,
    leafCardSizeM: 1.75,
    minHeightM: 10.5,
    maxHeightM: 22.0,
    barkColor: [0.36, 0.31, 0.26],
    leafColor: [0.24, 0.43, 0.24],
    leafSlot: 2,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.36, colliderHeightM: 6.2, blocksMovement: true },
  },
  {
    id: 'palma',
    displayName: 'Palma',
    baseSeed: 6067,
    kind: 'palm',
    trunkHeightM: 9.8,
    trunkRadiusM: 0.24,
    levels: 1,
    branchesPerLevel: 14,
    branchAngleRad: 1.05,
    curvature: 0.35,
    gravity: 0.42,
    radiusDecay: 0.72,
    lengthDecay: 1.0,
    crownShape: 'umbrella',
    leafDensity: 14,
    leafCardSizeM: 4.1,
    minHeightM: 8.5,
    maxHeightM: 15.5,
    barkColor: [0.34, 0.28, 0.22],
    leafColor: [0.22, 0.44, 0.19],
    leafSlot: 3,
    lod0MaxTris: 2000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.27, colliderHeightM: 9.8, blocksMovement: true },
  },
  {
    id: 'guadua',
    displayName: 'Guadua',
    baseSeed: 7079,
    kind: 'guadua',
    trunkHeightM: 8.8,
    trunkRadiusM: 0.095,
    levels: 2,
    branchesPerLevel: 5,
    branchAngleRad: 0.48,
    curvature: 0.36,
    gravity: 0.28,
    radiusDecay: 0.70,
    lengthDecay: 0.60,
    crownShape: 'conical',
    leafDensity: 90,
    leafCardSizeM: 1.55,
    minHeightM: 6.5,
    maxHeightM: 14.5,
    barkColor: [0.30, 0.41, 0.21],
    leafColor: [0.25, 0.46, 0.20],
    leafSlot: 6,
    lod0MaxTris: 2000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.30, colliderHeightM: 8.8, blocksMovement: true },
  },
  {
    id: 'arbusto',
    displayName: 'Arbusto',
    baseSeed: 8089,
    kind: 'shrub',
    trunkHeightM: 0.38,
    trunkRadiusM: 0.08,
    levels: 3,
    branchesPerLevel: 3,
    branchAngleRad: 0.82,
    curvature: 0.28,
    gravity: 0.14,
    radiusDecay: 0.64,
    lengthDecay: 0.74,
    crownShape: 'round',
    leafDensity: 112,
    leafCardSizeM: 1.05,
    minHeightM: 1.0,
    maxHeightM: 3.4,
    barkColor: [0.32, 0.24, 0.17],
    leafColor: [0.22, 0.46, 0.19],
    leafSlot: 6,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.28, colliderHeightM: 1.1, blocksMovement: false },
  },
  {
    id: 'araucaria',
    displayName: 'Araucaria',
    baseSeed: 9091,
    kind: 'araucaria',
    trunkHeightM: 12.8,
    trunkRadiusM: 0.28,
    levels: 2,
    branchesPerLevel: 5,
    branchAngleRad: 1.48,
    curvature: 0.14,
    gravity: 0.10,
    radiusDecay: 0.45,
    lengthDecay: 0.62,
    crownShape: 'conical',
    leafDensity: 135,
    leafCardSizeM: 1.55,
    minHeightM: 10.5,
    maxHeightM: 19.5,
    barkColor: [0.30, 0.23, 0.18],
    leafColor: [0.18, 0.38, 0.18],
    leafSlot: 6,
    lod0MaxTris: 2600,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.32, colliderHeightM: 12.8, blocksMovement: true },
  },
  {
    id: 'palma_abanico',
    displayName: 'Palma de Abanico',
    baseSeed: 10111,
    kind: 'fan_palm',
    trunkHeightM: 12.4,
    trunkRadiusM: 0.22,
    levels: 1,
    branchesPerLevel: 14,
    branchAngleRad: 0.95,
    curvature: 0.22,
    gravity: 0.48,
    radiusDecay: 0.78,
    lengthDecay: 1.0,
    crownShape: 'round',
    leafDensity: 26,
    leafCardSizeM: 2.35,
    minHeightM: 10.5,
    maxHeightM: 17.5,
    barkColor: [0.33, 0.27, 0.22],
    leafColor: [0.23, 0.42, 0.20],
    leafSlot: 3,
    lod0MaxTris: 2200,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.26, colliderHeightM: 12.4, blocksMovement: true },
  },
  {
    id: 'veranera',
    displayName: 'Veranera',
    baseSeed: 11213,
    kind: 'shrub',
    trunkHeightM: 0.44,
    trunkRadiusM: 0.085,
    levels: 3,
    branchesPerLevel: 3,
    branchAngleRad: 0.88,
    curvature: 0.34,
    gravity: 0.22,
    radiusDecay: 0.62,
    lengthDecay: 0.74,
    crownShape: 'round',
    leafDensity: 124,
    leafCardSizeM: 1.02,
    minHeightM: 1.0,
    maxHeightM: 3.4,
    barkColor: [0.31, 0.22, 0.16],
    leafColor: [0.18, 0.40, 0.16],
    flowerColor: [1.0, 0.44, 0.82],
    leafSlot: 6,
    flowerSlot: 5,
    flowerRatio: 0.48,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.28, colliderHeightM: 1.15, blocksMovement: false },
  },
  {
    id: 'duranta',
    displayName: 'Duranta Dorada Podada',
    baseSeed: 12323,
    kind: 'shrub',
    trunkHeightM: 0.30,
    trunkRadiusM: 0.075,
    levels: 2,
    branchesPerLevel: 4,
    branchAngleRad: 0.72,
    curvature: 0.12,
    gravity: 0.02,
    radiusDecay: 0.65,
    lengthDecay: 0.65,
    crownShape: 'round',
    leafDensity: 260,
    leafCardSizeM: 0.34,
    minHeightM: 0.75,
    maxHeightM: 1.55,
    barkColor: [0.30, 0.23, 0.16],
    leafColor: [0.30, 0.54, 0.13],
    flowerColor: [0.56, 0.74, 0.17],
    leafSlot: 6,
    lod0MaxTris: 3000,
    lod1MaxTris: 500,
    collision: { trunkRadiusM: 0.28, colliderHeightM: 0.95, blocksMovement: false },
  },
];

export const TREE_MODEL_COUNT = TREE_SPECIES_LIST.length * TREE_VARIANTS_PER_SPECIES;

interface WeightedSpeciesEntry {
  speciesIndex: number;
  weight: number;
}

// Keep flowering guayacanes (amarillo = 0, rosado = 1) as rare, well-separated accents
// rather than clustering together: ~9% on streets and ~7% in parks before spatial spacing.
export const GUAYACAN_MIN_SPACING_M = 48;

const STREET_SPECIES_WEIGHTS: ReadonlyArray<WeightedSpeciesEntry> = [
  { speciesIndex: 0, weight: 4.5 }, // guayacán amarillo (4.5%)
  { speciesIndex: 1, weight: 4.5 }, // guayacán rosado (4.5%)
  { speciesIndex: 3, weight: 45.5 }, // mango (45.5%)
  { speciesIndex: 4, weight: 45.5 }, // urapán (45.5%)
];

const PARK_SPECIES_WEIGHTS: ReadonlyArray<WeightedSpeciesEntry> = [
  { speciesIndex: 0, weight: 3.5 }, // guayacán amarillo (3.5%)
  { speciesIndex: 1, weight: 3.5 }, // guayacán rosado (3.5%)
  { speciesIndex: 2, weight: 16.5 }, // samán / ceiba (16.5%)
  { speciesIndex: 3, weight: 16.5 }, // mango (16.5%)
  { speciesIndex: 4, weight: 14.5 }, // urapán (14.5%)
  { speciesIndex: 5, weight: 11 }, // palma (11%)
  { speciesIndex: 6, weight: 9 }, // guadua (9%)
  { speciesIndex: 7, weight: 4 }, // arbusto (4%)
  { speciesIndex: 8, weight: 8.5 }, // araucaria (8.5%)
  { speciesIndex: 9, weight: 7 }, // palma de abanico (7%)
  { speciesIndex: 10, weight: 3 }, // veranera (3%)
  { speciesIndex: 11, weight: 3 }, // duranta dorada podada (3%)
];

const PALM_SPECIES_INDEX = 5;

const SPECIES_INDEX_BY_ID: Readonly<Record<TreeSpeciesId, number>> = {
  guayacan_amarillo: 0,
  guayacan_rosado: 1,
  saman: 2,
  mango: 3,
  urapan: 4,
  palma: 5,
  guadua: 6,
  arbusto: 7,
  araucaria: 8,
  palma_abanico: 9,
  veranera: 10,
  duranta: 11,
};

function sumWeights(pool: ReadonlyArray<WeightedSpeciesEntry>): number {
  let total = 0;
  for (let i = 0; i < pool.length; i++) total += pool[i].weight;
  return total;
}

const STREET_TOTAL_WEIGHT = sumWeights(STREET_SPECIES_WEIGHTS);
const PARK_TOTAL_WEIGHT = sumWeights(PARK_SPECIES_WEIGHTS);

function pickWeightedSpeciesIndex(
  pool: ReadonlyArray<WeightedSpeciesEntry>,
  totalWeight: number,
  sample01: number
): number {
  const target = Math.max(0, Math.min(0.9999999, sample01)) * totalWeight;
  let acc = 0;
  for (let i = 0; i < pool.length; i++) {
    acc += pool[i].weight;
    if (target < acc) return pool[i].speciesIndex;
  }
  return pool[pool.length - 1].speciesIndex;
}

export function getTreeModelIndex(speciesIndex: number, variantIndex: number): number {
  return speciesIndex * TREE_VARIANTS_PER_SPECIES + (variantIndex % TREE_VARIANTS_PER_SPECIES);
}

export function getTreeModelMeta(modelIndex: number): {
  species: TreeSpeciesParams;
  speciesIndex: number;
  variantIndex: number;
  seed: number;
} {
  const speciesIndex = Math.floor(modelIndex / TREE_VARIANTS_PER_SPECIES) % TREE_SPECIES_LIST.length;
  const variantIndex = modelIndex % TREE_VARIANTS_PER_SPECIES;
  const species = TREE_SPECIES_LIST[speciesIndex];
  const seed = (species.baseSeed + variantIndex * 7919) >>> 0;
  return { species, speciesIndex, variantIndex, seed };
}

/** Fast deterministic hash returning [0, 1). */
export function hashTreeCoord(x: number, z: number, salt: number): number {
  let h = (Math.imul(Math.round(x * 10), 374761393) ^ Math.imul(Math.round(z * 10), 668265263) ^ Math.imul(salt | 0, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Returns the catalog `TreeSpeciesParams` for a given species ID, or `null` if unknown. */
export function getTreeSpeciesById(speciesId: string | undefined): TreeSpeciesParams | null {
  if (!speciesId) return null;
  const idx = SPECIES_INDEX_BY_ID[speciesId as TreeSpeciesId];
  return idx !== undefined ? TREE_SPECIES_LIST[idx] : null;
}

/**
 * Resolves the scaled trunk collision radius & height directly from the species asset metadata,
 * clamping scale identically to `computeTreeInstanceParams`.
 * Returns `null` when the species does not block movement (e.g., soft shrubs).
 */
export function getTreeColliderSpec(
  speciesId: string | undefined,
  rawScale: number,
  isPalmFallback = false
): { radius: number; height: number } | null {
  const species =
    getTreeSpeciesById(speciesId) ??
    TREE_SPECIES_LIST[isPalmFallback ? PALM_SPECIES_INDEX : 3]; // default mango when unspecified
  if (!species.collision.blocksMovement) return null;
  const clampedScale = Math.max(0.8, Math.min(1.25, rawScale));
  return {
    radius: Math.max(0.18, species.collision.trunkRadiusM * clampedScale),
    height: Math.max(1.8, species.collision.colliderHeightM * clampedScale),
  };
}

/** Deterministic mapping from an explicit species ID (if valid) to one of its 3 catalog variants. */
export function selectTreeModelBySpeciesId(
  speciesId: string,
  x: number,
  z: number
): number | null {
  const idx = SPECIES_INDEX_BY_ID[speciesId as TreeSpeciesId];
  if (idx === undefined) return null;
  const hVar = hashTreeCoord(x, z, 11);
  const variant = Math.floor(hVar * TREE_VARIANTS_PER_SPECIES) % TREE_VARIANTS_PER_SPECIES;
  return getTreeModelIndex(idx, variant);
}

/** Deterministic mapping from existing TileTreeInstance attributes to one of 30 catalog models. */
export function selectTreeModelForInstance(
  isPalm: boolean,
  x: number,
  z: number,
  isPark: boolean
): number {
  const hVar = hashTreeCoord(x, z, 11);
  const variant = Math.floor(hVar * TREE_VARIANTS_PER_SPECIES) % TREE_VARIANTS_PER_SPECIES;
  if (isPalm) {
    return getTreeModelIndex(PALM_SPECIES_INDEX, variant);
  }
  const hSp = hashTreeCoord(x, z, 23);
  const speciesIdx = isPark
    ? pickWeightedSpeciesIndex(PARK_SPECIES_WEIGHTS, PARK_TOTAL_WEIGHT, hSp)
    : pickWeightedSpeciesIndex(STREET_SPECIES_WEIGHTS, STREET_TOTAL_WEIGHT, hSp);
  return getTreeModelIndex(speciesIdx, variant);
}

/** True when `modelIndex` belongs to `guayacan_amarillo` or `guayacan_rosado`. */
export function isGuayacanModelIndex(modelIndex: number): boolean {
  return modelIndex >= 0 && modelIndex < 2 * TREE_VARIANTS_PER_SPECIES;
}

/** Deterministic non-flowering canopy replacement used when a guayacán would spawn too close to another. */
export function selectNonGuayacanFallbackModel(
  x: number,
  z: number,
  isPark: boolean
): number {
  const variant = Math.floor(hashTreeCoord(x, z, 11) * TREE_VARIANTS_PER_SPECIES) % TREE_VARIANTS_PER_SPECIES;
  const h = hashTreeCoord(x, z, 97);
  if (!isPark) {
    return getTreeModelIndex(h < 0.5 ? 3 : 4, variant); // mango or urapán
  }
  const parkChoices = [2, 3, 4, 8]; // samán, mango, urapán, araucaria
  return getTreeModelIndex(parkChoices[Math.floor(h * parkChoices.length) % parkChoices.length], variant);
}

/** Computes clamped scale (0.8..1.25), tilt (<= 4 deg), and leaf tint color from existing instance hash. */
export function computeTreeInstanceParams(
  x: number,
  z: number,
  rawScale: number,
  rawRotY: number,
  colorIdx: number
): {
  scale: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  tintR: number;
  tintG: number;
  tintB: number;
} {
  const maxTiltRad = (4 * Math.PI) / 180;
  const hTiltX = hashTreeCoord(x, z, 37) * 2 - 1;
  const hTiltZ = hashTreeCoord(x, z, 53) * 2 - 1;
  const hTint = hashTreeCoord(x, z, 71 + (colorIdx | 0));
  const scale = Math.max(0.8, Math.min(1.25, rawScale));
  // Cohesive natural leaf color variation around neutral white so vegetation shares one aesthetic
  const warm = (hTint - 0.5) * 0.12;
  const bright = 0.90 + hTint * 0.18;
  return {
    scale,
    rotY: rawRotY,
    tiltX: hTiltX * maxTiltRad,
    tiltZ: hTiltZ * maxTiltRad,
    tintR: Math.max(0.80, Math.min(1.12, bright + warm * 0.50)),
    tintG: Math.max(0.80, Math.min(1.12, bright + warm * 0.12)),
    tintB: Math.max(0.80, Math.min(1.12, bright - warm * 0.40)),
  };
}

/** Seeded Mulberry32 PRNG for byte-for-byte deterministic tree generation. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
