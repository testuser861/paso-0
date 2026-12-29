import { worldXZToLatLng, latLngToWorldXZ } from './labDiagnosticCapture';
import { worldToTileCoords } from './labTools';
import type { AburraManifest } from './types';

export type LabPlaceCategoryId =
  | 'sports'
  | 'malls'
  | 'shops'
  | 'parks'
  | 'schools'
  | 'hospitals'
  | 'landmarks';

export interface LabPlaceCategory {
  id: LabPlaceCategoryId;
  label: string;
  shortLabel: string;
  color: string;
  borderColor: string;
  glyph: string;
  /** Valid Google Places API (New) Table A place types for searchNearby. */
  includedTypes: ReadonlyArray<string>;
}

export const LAB_PLACE_CATEGORIES: ReadonlyArray<LabPlaceCategory> = [
  {
    id: 'sports',
    label: 'Estadios y canchas',
    shortLabel: 'Deportes',
    color: '#16a34a',
    borderColor: '#14532d',
    glyph: '⚽',
    includedTypes: ['stadium', 'sports_complex', 'athletic_field', 'arena'],
  },
  {
    id: 'malls',
    label: 'Centros comerciales',
    shortLabel: 'Comercial',
    color: '#d97706',
    borderColor: '#78350f',
    glyph: '🏬',
    includedTypes: ['shopping_mall', 'department_store'],
  },
  {
    id: 'shops',
    label: 'Tiendas y mercados',
    shortLabel: 'Tiendas',
    color: '#0284c7',
    borderColor: '#0c4a6e',
    glyph: '🛒',
    includedTypes: ['supermarket', 'grocery_store', 'convenience_store', 'store'],
  },
  {
    id: 'parks',
    label: 'Parques y plazas',
    shortLabel: 'Parques',
    color: '#10b981',
    borderColor: '#064e3b',
    glyph: '🌳',
    includedTypes: ['park', 'plaza', 'botanical_garden'],
  },
  {
    id: 'schools',
    label: 'Escuelas y universidades',
    shortLabel: 'Educación',
    color: '#6366f1',
    borderColor: '#312e81',
    glyph: '🎓',
    includedTypes: ['school', 'university', 'primary_school', 'secondary_school'],
  },
  {
    id: 'hospitals',
    label: 'Hospitales y clínicas',
    shortLabel: 'Salud',
    color: '#e11d48',
    borderColor: '#881337',
    glyph: '✚',
    includedTypes: ['hospital', 'pharmacy'],
  },
  {
    id: 'landmarks',
    label: 'Edificios clave',
    shortLabel: 'Edificios',
    color: '#9333ea',
    borderColor: '#4c1d95',
    glyph: '🏛',
    includedTypes: [
      'city_hall',
      'courthouse',
      'church',
      'museum',
      'library',
      'performing_arts_theater',
      'tourist_attraction',
    ],
  },
];

export const LAB_PLACE_CATEGORY_BY_ID: Record<LabPlaceCategoryId, LabPlaceCategory> = {
  sports: LAB_PLACE_CATEGORIES[0],
  malls: LAB_PLACE_CATEGORIES[1],
  shops: LAB_PLACE_CATEGORIES[2],
  parks: LAB_PLACE_CATEGORIES[3],
  schools: LAB_PLACE_CATEGORIES[4],
  hospitals: LAB_PLACE_CATEGORIES[5],
  landmarks: LAB_PLACE_CATEGORIES[6],
};

export interface LabDiscoveredPlace {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  primaryType: string;
  types: string[];
  categoryId: LabPlaceCategoryId;
  googleMapsURI: string | null;
  tileKey: string | null;
  existsInManifest: boolean;
  worldX: number | null;
  worldZ: number | null;
}

export interface InspectedLabMapPoint {
  lat: number;
  lng: number;
  worldX: number;
  worldZ: number;
  tileKey: string;
  existsInManifest: boolean;
  isEdited: boolean;
  isActive: boolean;
}

export interface TileGeoRect {
  tileKey: string;
  north: number;
  south: number;
  east: number;
  west: number;
  isActive: boolean;
  isEdited: boolean;
}

/**
 * Resolves the best matching Lab category for a Google Places (New) result based
 * on its `primaryType` first, then `types`. Falls back to `'landmarks'`.
 */
export function resolvePlaceCategory(
  primaryType: string | null | undefined,
  types: ReadonlyArray<string> | null | undefined
): LabPlaceCategoryId {
  const candidates: string[] = [];
  if (primaryType) candidates.push(primaryType);
  if (types) {
    for (let i = 0; i < types.length; i++) {
      if (types[i]) candidates.push(types[i]);
    }
  }
  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i];
    for (let c = 0; c < LAB_PLACE_CATEGORIES.length; c++) {
      if (LAB_PLACE_CATEGORIES[c].includedTypes.includes(t)) {
        return LAB_PLACE_CATEGORIES[c].id;
      }
    }
  }
  return 'landmarks';
}

/**
 * Approximates horizontal distance in meters between two WGS84 points using
 * equirectangular projection (accurate to < 0.2% across Valle de Aburrá).
 */
export function approxDistanceMeters(
  latA: number,
  lngA: number,
  latB: number,
  lngB: number
): number {
  const midLatRad = (((latA + latB) * 0.5) * Math.PI) / 180;
  const dy = (latB - latA) * 110574;
  const dx = (lngB - lngA) * (111320 * Math.cos(midLatRad));
  return Math.hypot(dx, dy);
}

/**
 * Computes a clamped circle `{ center, radius }` covering a viewport bounds box
 * for Places API (New) `Place.searchNearby` (which requires radius <= 50,000 m).
 */
export function computeSearchCircleFromBounds(
  bounds: { north: number; south: number; east: number; west: number },
  maxRadiusM = 8000,
  minRadiusM = 200
): { center: { lat: number; lng: number }; radius: number } {
  const centerLat = (bounds.north + bounds.south) * 0.5;
  const centerLng = (bounds.east + bounds.west) * 0.5;
  const halfDiag = approxDistanceMeters(centerLat, centerLng, bounds.north, bounds.east);
  const clampedMax = Math.min(50000, Math.max(minRadiusM, maxRadiusM));
  const radius = Math.round(Math.max(minRadiusM, Math.min(clampedMax, halfDiag)));
  return {
    center: { lat: centerLat, lng: centerLng },
    radius,
  };
}

/**
 * Builds a rounded session-cache key so small camera pans reuse existing Places results.
 */
export function buildPlaceCacheKey(
  categoryId: LabPlaceCategoryId,
  centerLat: number,
  centerLng: number,
  radiusM: number
): string {
  const qLat = Math.round(centerLat * 500) / 500; // ~220 m grid
  const qLng = Math.round(centerLng * 500) / 500;
  const qRad = Math.round(radiusM / 250) * 250;
  return `${categoryId}:${qLat.toFixed(3)},${qLng.toFixed(3)}:${qRad}`;
}

/**
 * Converts a clicked or searched WGS84 point into Aburrá world (x, z) and tile status.
 */
export function inspectMapPoint(
  lat: number,
  lng: number,
  manifest: AburraManifest | null,
  activeTileKey: string,
  editedTileSet: ReadonlySet<string>
): InspectedLabMapPoint | null {
  if (!manifest) return null;
  const { x, z } = latLngToWorldXZ(lat, lng, manifest.origin);
  const tc = worldToTileCoords(x, z, manifest);
  return {
    lat,
    lng,
    worldX: x,
    worldZ: z,
    tileKey: tc.key,
    existsInManifest: Boolean(manifest.tiles[tc.key]),
    isEdited: editedTileSet.has(tc.key),
    isActive: tc.key === activeTileKey,
  };
}

/**
 * Computes exact WGS84 bounding rectangles for every tile in the manifest so
 * the Aburrá tile grid aligns accurately on top of Google Maps.
 */
export function computeTileGridRects(
  manifest: AburraManifest,
  activeTileKey: string,
  editedTileSet: ReadonlySet<string>
): TileGeoRect[] {
  const rects: TileGeoRect[] = [];
  const ts = manifest.tileSize;
  const minX0 = manifest.gridOriginXZ.minX;
  const minZ0 = manifest.gridOriginXZ.minZ;
  const keys = Object.keys(manifest.tiles);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const m = /^(-?\d+)_(-?\d+)$/.exec(key);
    if (!m) continue;
    const ix = Number(m[1]);
    const iz = Number(m[2]);
    const x0 = minX0 + ix * ts;
    const x1 = x0 + ts;
    const z0 = minZ0 + iz * ts;
    const z1 = z0 + ts;
    const nw = worldXZToLatLng(x0, z0, manifest.origin);
    const se = worldXZToLatLng(x1, z1, manifest.origin);
    rects.push({
      tileKey: key,
      north: Math.max(nw.lat, se.lat),
      south: Math.min(nw.lat, se.lat),
      west: Math.min(nw.lng, se.lng),
      east: Math.max(nw.lng, se.lng),
      isActive: key === activeTileKey,
      isEdited: editedTileSet.has(key),
    });
  }
  return rects;
}

/**
 * Detects Google Maps Platform quota / auth exhaustion errors so the app can
 * trigger its single top-level quota notice without auto-retrying requests.
 */
export function isQuotaOrAuthError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const upper = msg.toUpperCase();
  return (
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('OVER_QUERY_LIMIT') ||
    upper.includes('OVERQUOTAMAPERROR') ||
    upper.includes('QUOTAEXCEEDEDERROR') ||
    upper.includes('QUOTA') ||
    upper.includes('429')
  );
}
