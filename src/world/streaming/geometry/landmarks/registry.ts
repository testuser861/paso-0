import { BASILICA_METROPOLITANA_OSM_ID } from './basilicaMetropolitana';
import { EDIFICIO_COLTEJER_OSM_ID } from './edificioColtejer';

/**
 * Offset used by `places_catalog.json.gz` for synthetic POI entries generated from OSM building ways.
 */
const SYNTHETIC_BUILDING_POI_OFFSET = 10_000_000_000_000;

/**
 * Registry of OSM way IDs whose 3D geometry has been custom-remodeled.
 * Add each newly remodeled landmark OSM ID here so the Zona dropdown marks it as completed.
 */
export const REMODELED_LANDMARK_OSM_IDS: ReadonlySet<number> = new Set<number>([
  BASILICA_METROPOLITANA_OSM_ID,
  EDIFICIO_COLTEJER_OSM_ID,
]);

/** Returns true if the given building or synthetic POI OSM ID corresponds to a remodeled landmark. */
export function isRemodeledLandmarkOsmId(osmId: number): boolean {
  if (REMODELED_LANDMARK_OSM_IDS.has(osmId)) return true;
  if (osmId >= SYNTHETIC_BUILDING_POI_OFFSET) {
    return REMODELED_LANDMARK_OSM_IDS.has(osmId - SYNTHETIC_BUILDING_POI_OFFSET);
  }
  return false;
}
