import { BASILICA_METROPOLITANA_OSM_ID } from './basilicaMetropolitana';
import { CALLE_130_SUR_ANCHOR_OSM_ID } from './calle130SurBlock';
import { CATEDRAL_LAS_MERCEDES_OSM_ID } from './catedralLasMercedes';
import { EDIFICIO_COLTEJER_OSM_ID } from './edificioColtejer';
import { PARQUE_PRINCIPAL_ANCHOR_OSM_ID } from './parquePrincipalCaldas';

/**
 * Offset used by `places_catalog.json.gz` for synthetic POI entries generated from OSM building ways.
 */
const SYNTHETIC_BUILDING_POI_OFFSET = 10_000_000_000_000;

/**
 * Semantic architectural part categories backed by shared modules in `./kit/`.
 * When improving any part (doors, windows, roofs, crosses, benches, etc.), edit the
 * corresponding module in `./kit/` so every remodeled landmark upgrades together.
 */
export type LandmarkPartCategory =
  | 'core'
  | 'openings'
  | 'roofs'
  | 'facade'
  | 'props'
  | 'materials'
  | 'traffic_signs'
  | 'sidewalk_details'
  | 'road_details'
  | 'vegetation'
  | 'surroundings'
  | 'colliders';

export interface RemodeledLandmarkEntry {
  osmId: number;
  name: string;
  tile: string;
  module: string;
  parts: readonly LandmarkPartCategory[];
  /** True when also wired into the standalone Caldas clásico map. */
  inCaldasClasico?: boolean;
  /**
   * Collision strategy attached to the landmark asset:
   * - `'solid_building'` (default): keep the anchor polygon collider plus any extra hulls.
   * - `'custom_walkable'`: omit the blanket anchor polygon collider because the landmark provides exact walkable floors, stairs, walls, and rails.
   */
  collisionMode?: 'solid_building' | 'custom_walkable';
}

/**
 * Structured catalog of all custom-remodeled landmarks and the shared `./kit/*` parts
 * each model consumes. Single source of truth for cross-account collaboration.
 */
export const REMODELED_LANDMARK_CATALOG: readonly RemodeledLandmarkEntry[] = [
  {
    osmId: BASILICA_METROPOLITANA_OSM_ID,
    name: 'Basílica Metropolitana de Medellín',
    tile: '25_27',
    module: 'src/world/streaming/geometry/landmarks/basilicaMetropolitana.ts',
    parts: ['core', 'openings', 'roofs', 'facade', 'props'],
  },
  {
    osmId: EDIFICIO_COLTEJER_OSM_ID,
    name: 'Edificio Coltejer',
    tile: '25_28',
    module: 'src/world/streaming/geometry/landmarks/edificioColtejer.ts',
    parts: ['core', 'facade', 'props'],
  },
  {
    osmId: CATEDRAL_LAS_MERCEDES_OSM_ID,
    name: 'Catedral Nuestra Señora de las Mercedes (Caldas)',
    tile: '9_63',
    module: 'src/world/streaming/geometry/landmarks/catedralLasMercedes.ts',
    parts: ['core', 'openings', 'roofs', 'facade', 'props', 'surroundings', 'colliders'],
    inCaldasClasico: true,
  },
  {
    osmId: CALLE_130_SUR_ANCHOR_OSM_ID,
    name: 'Corredor Calle 130 Sur — Parque Principal de Caldas',
    tile: '9_63',
    module: 'src/world/streaming/geometry/landmarks/calle130SurBlock.ts',
    parts: ['core', 'openings', 'roofs', 'facade', 'materials', 'surroundings'],
  },
  {
    osmId: PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
    name: 'Parque Principal de Caldas — Quiosco Central y Plaza',
    tile: '9_63',
    module: 'src/world/streaming/geometry/landmarks/parquePrincipalCaldas.ts',
    parts: ['core', 'roofs', 'props', 'vegetation', 'surroundings', 'colliders'],
    collisionMode: 'custom_walkable',
  },
];

/**
 * Registry of OSM way IDs whose 3D geometry has been custom-remodeled.
 * Add each newly remodeled landmark OSM ID to `REMODELED_LANDMARK_CATALOG` above so
 * the Zona dropdown automatically marks it as completed.
 */
export const REMODELED_LANDMARK_OSM_IDS: ReadonlySet<number> = new Set<number>(
  REMODELED_LANDMARK_CATALOG.map((entry) => entry.osmId)
);

/** Returns true if the given building or synthetic POI OSM ID corresponds to a remodeled landmark. */
export function isRemodeledLandmarkOsmId(osmId: number): boolean {
  if (REMODELED_LANDMARK_OSM_IDS.has(osmId)) return true;
  if (osmId >= SYNTHETIC_BUILDING_POI_OFFSET) {
    return REMODELED_LANDMARK_OSM_IDS.has(osmId - SYNTHETIC_BUILDING_POI_OFFSET);
  }
  return false;
}
