import {
  TREE_SPECIES_LIST,
  type CrownShape,
  type FoliageAtlasSlot,
  type TreeSpeciesId,
  type TreeSpeciesParams,
} from './treeSpecies';

/**
 * Vegetation Library & Placement Catalog
 *
 * Bridges the active 24-model runtime `TreeSystem` (`TREE_SPECIES_LIST`, 8 base species × 3 variants)
 * with future image-derived trees, palms, shrubs, hedges, and planter flora.
 *
 * IMPORTANT:
 * - Adding an entry to `CUSTOM_VEGETATION_LIBRARY` stores it in the vegetation system WITHOUT
 *   modifying `TREE_SPECIES_LIST.length === 8` or `TREE_MODEL_COUNT === 24`, keeping existing
 *   IndexedDB caches (`treeCache.ts`) and `treeSystem.test.ts` intact until a future bake/scatter
 *   algorithm promotes it to `active`.
 * - To register a new tree/plant created from a reference photo:
 *   1. Append a `CustomVegetationEntry` to `CUSTOM_VEGETATION_LIBRARY` below with `status: 'cataloged'`.
 *   2. Fill in `sourceRef` (photo/landmark), `zoneTags`, `recommendedSpacingM`, and `habitatNotes`.
 *   3. Later, a bake/scatter pass calls `toTreeSpeciesParams(entry)` to feed `treeGenerator.ts`
 *      and `treeImpostorBaker.ts`.
 */

export type VegetationZoneTag =
  | 'street'      // Alcorques en aceras y separadores viales
  | 'park'        // Parques urbanos y zonas verdes amplias
  | 'plaza'       // Plazas duras / atrios / alamedas
  | 'planter'     // Materas elevadas y jardineras comerciales
  | 'hillside'    // Laderas, taludes y bordes de quebradas
  | 'riverbank'   // Riberas del río Medellín y quebradas
  | 'courtyard';  // Patios interiores y antejardines

export type VegetationAssetStatus =
  | 'active'         // Already generated in runtime TreeSystem (8 base species)
  | 'cataloged'      // Stored from a reference photo; NOT scattered on the map yet
  | 'ready_for_bake'; // Approved parameters ready for next impostor atlas bake

export interface VegetationPlacementProfile {
  zoneTags: readonly VegetationZoneTag[];
  /** Typical spacing along avenues, parks, or linear strips (meters). */
  recommendedSpacingM: readonly [number, number];
  /** Minimum sidewalk width required before planting on a street (meters). */
  minSidewalkWidthM?: number;
  /** Minimum setback from roadway curb edge (meters). */
  curbSetbackM?: number;
  /** Soil pit / tree grate radius (meters). */
  soilPitRadiusM: number;
  /** Horizontal trunk clearance for pedestrians/vehicles (meters). */
  trunkClearanceM: number;
  /** Typical urban/geographical habitat notes for Valle de Aburrá. */
  habitatNotes: string;
}

export interface CustomVegetationEntry {
  /** Unique snake_case identifier (e.g. `'palma_reina_caldas'`, `'ficus_benjamina_parque'`). */
  id: string;
  displayName: string;
  /** Optional botanical scientific name. */
  scientificName?: string;
  /** Reference image, street view date, or landmark where this plant was observed. */
  sourceRef: string;
  status: Exclude<VegetationAssetStatus, 'active'>;
  /** Deterministic base seed for repeatable generation across accounts. */
  baseSeed: number;
  kind: TreeSpeciesParams['kind'];
  trunkHeightM: number;
  trunkRadiusM: number;
  levels: number;
  branchesPerLevel: number;
  branchAngleRad: number;
  curvature: number;
  gravity: number;
  radiusDecay: number;
  lengthDecay: number;
  crownShape: CrownShape;
  leafDensity: number;
  leafCardSizeM: number;
  minHeightM: number;
  maxHeightM: number;
  barkColor: readonly [number, number, number];
  leafColor: readonly [number, number, number];
  flowerColor?: readonly [number, number, number];
  leafSlot: FoliageAtlasSlot;
  flowerSlot?: FoliageAtlasSlot;
  flowerRatio?: number;
  lod0MaxTris: number;
  lod1MaxTris: number;
  /** Where this tree or plant typically belongs (for future placement algorithms). */
  placement: VegetationPlacementProfile;
}

/**
 * Placement rules for the 8 active Valle de Aburrá species in `TREE_SPECIES_LIST`.
 * Documents where each species typically goes without altering runtime selection.
 */
export const BASE_VEGETATION_PLACEMENT_PROFILES: Readonly<Record<TreeSpeciesId, VegetationPlacementProfile>> = {
  guayacan_amarillo: {
    zoneTags: ['street', 'park', 'plaza'],
    recommendedSpacingM: [10, 18],
    minSidewalkWidthM: 2.6,
    curbSetbackM: 0.75,
    soilPitRadiusM: 0.65,
    trunkClearanceM: 2.4,
    habitatNotes: 'Avenidas, parques principales y bulevares soleados; floración amarilla estacional.',
  },
  guayacan_rosado: {
    zoneTags: ['street', 'park', 'plaza'],
    recommendedSpacingM: [10, 18],
    minSidewalkWidthM: 2.6,
    curbSetbackM: 0.75,
    soilPitRadiusM: 0.65,
    trunkClearanceM: 2.4,
    habitatNotes: 'Separadores viales, parques barriales y alamedas; floración rosada llamativa.',
  },
  saman: {
    zoneTags: ['park', 'plaza'],
    recommendedSpacingM: [18, 32],
    soilPitRadiusM: 1.4,
    trunkClearanceM: 3.5,
    habitatNotes: 'Gran copa en sombrilla; exclusivo para parques amplios, plazas históricas o campus (no aceras angostas).',
  },
  mango: {
    zoneTags: ['street', 'park', 'courtyard'],
    recommendedSpacingM: [9, 15],
    minSidewalkWidthM: 2.8,
    curbSetbackM: 0.85,
    soilPitRadiusM: 0.75,
    trunkClearanceM: 2.2,
    habitatNotes: 'Calles residenciales amplias, patios y parques de barrio; copa densa de sombra.',
  },
  urapan: {
    zoneTags: ['street', 'hillside', 'riverbank', 'park'],
    recommendedSpacingM: [8, 14],
    minSidewalkWidthM: 2.2,
    curbSetbackM: 0.7,
    soilPitRadiusM: 0.6,
    trunkClearanceM: 3.0,
    habitatNotes: 'Corredores viales estrechos, riberas y laderas; porte alto y columnar que respeta fachadas.',
  },
  palma: {
    zoneTags: ['plaza', 'park', 'street'],
    recommendedSpacingM: [7, 14],
    minSidewalkWidthM: 2.0,
    curbSetbackM: 0.65,
    soilPitRadiusM: 0.55,
    trunkClearanceM: 5.5,
    habitatNotes: 'Esquinas de parques principales (como Caldas), bulevares y plazas cívicas; silueta vertical sin bloquear letreros.',
  },
  guadua: {
    zoneTags: ['riverbank', 'hillside', 'park'],
    recommendedSpacingM: [3, 6],
    soilPitRadiusM: 0.8,
    trunkClearanceM: 1.8,
    habitatNotes: 'Márgenes de quebradas, taludes húmedos y bordes naturales; crece en macollas agrupadas.',
  },
  arbusto: {
    zoneTags: ['planter', 'park', 'plaza', 'hillside', 'courtyard'],
    recommendedSpacingM: [1.5, 3.2],
    soilPitRadiusM: 0.4,
    trunkClearanceM: 0.5,
    habitatNotes: 'Materas de concreto, bordes de senderos en parques, jardineras de iglesias y cerramientos bajos.',
  },
};

/**
 * Storage registry for custom trees, palms, shrubs, and plants modeled from reference images.
 * Empty by default until the user asks to recreate specific flora from photography.
 */
export const CUSTOM_VEGETATION_LIBRARY: readonly CustomVegetationEntry[] = [];

/** Validates a custom photo-derived vegetation entry before baking or promoting it. */
export function validateCustomVegetationEntry(entry: CustomVegetationEntry): string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9_]+$/.test(entry.id)) {
    errors.push(`Invalid id "${entry.id}" (use snake_case lowercase letters, digits, underscores).`);
  }
  if (TREE_SPECIES_LIST.some((sp) => sp.id === entry.id)) {
    errors.push(`id "${entry.id}" collides with an existing base species in TREE_SPECIES_LIST.`);
  }
  if (!entry.sourceRef.trim()) {
    errors.push('sourceRef is required to trace the reference image or landmark.');
  }
  if (entry.minHeightM <= 0 || entry.maxHeightM < entry.minHeightM) {
    errors.push('Invalid height range (require 0 < minHeightM <= maxHeightM).');
  }
  if (entry.placement.zoneTags.length === 0) {
    errors.push('At least one zoneTag is required in placement.');
  }
  return errors;
}

/**
 * Converts a stored `CustomVegetationEntry` into the exact `TreeSpeciesParams` structure
 * consumed by `src/game3d/trees/treeGenerator.ts` and `treeImpostorBaker.ts`.
 */
export function toTreeSpeciesParams(entry: CustomVegetationEntry): TreeSpeciesParams {
  return {
    id: entry.id as TreeSpeciesId,
    displayName: entry.displayName,
    baseSeed: entry.baseSeed,
    kind: entry.kind,
    trunkHeightM: entry.trunkHeightM,
    trunkRadiusM: entry.trunkRadiusM,
    levels: entry.levels,
    branchesPerLevel: entry.branchesPerLevel,
    branchAngleRad: entry.branchAngleRad,
    curvature: entry.curvature,
    gravity: entry.gravity,
    radiusDecay: entry.radiusDecay,
    lengthDecay: entry.lengthDecay,
    crownShape: entry.crownShape,
    leafDensity: entry.leafDensity,
    leafCardSizeM: entry.leafCardSizeM,
    minHeightM: entry.minHeightM,
    maxHeightM: entry.maxHeightM,
    barkColor: entry.barkColor,
    leafColor: entry.leafColor,
    flowerColor: entry.flowerColor,
    leafSlot: entry.leafSlot,
    flowerSlot: entry.flowerSlot,
    flowerRatio: entry.flowerRatio,
    lod0MaxTris: entry.lod0MaxTris,
    lod1MaxTris: entry.lod1MaxTris,
  };
}

export interface UnifiedVegetationCatalogRecord {
  id: string;
  displayName: string;
  status: VegetationAssetStatus;
  kind: TreeSpeciesParams['kind'];
  crownShape: CrownShape;
  minHeightM: number;
  maxHeightM: number;
  sourceRef: string;
  placement: VegetationPlacementProfile;
}

/** Returns all active base species plus any stored image-derived vegetation entries. */
export function getAllVegetationCatalogEntries(): UnifiedVegetationCatalogRecord[] {
  const baseRecords: UnifiedVegetationCatalogRecord[] = TREE_SPECIES_LIST.map((sp) => ({
    id: sp.id,
    displayName: sp.displayName,
    status: 'active',
    kind: sp.kind,
    crownShape: sp.crownShape,
    minHeightM: sp.minHeightM,
    maxHeightM: sp.maxHeightM,
    sourceRef: 'runtime:TREE_SPECIES_LIST',
    placement: BASE_VEGETATION_PLACEMENT_PROFILES[sp.id],
  }));

  const customRecords: UnifiedVegetationCatalogRecord[] = CUSTOM_VEGETATION_LIBRARY.map((entry) => ({
    id: entry.id,
    displayName: entry.displayName,
    status: entry.status,
    kind: entry.kind,
    crownShape: entry.crownShape,
    minHeightM: entry.minHeightM,
    maxHeightM: entry.maxHeightM,
    sourceRef: entry.sourceRef,
    placement: entry.placement,
  }));

  return [...baseRecords, ...customRecords];
}
