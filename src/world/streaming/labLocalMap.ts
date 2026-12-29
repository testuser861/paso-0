import {
  buildLabAreaIndex,
  findHoveredLabArea,
  type LabAreaIndex,
  type LabAreaPolygon,
  type LabAreaPoi,
  type LabHoveredAreaInfo,
} from './labAreaLabels';
import {
  LAB_PLACE_CATEGORIES,
  type LabPlaceCategoryId,
} from './labMapPlaces';
import type { BuildingHeights25dDataset } from './buildingHeights25d';
import type { AburraManifest, TileData } from './types';

export type LocalMapStyleId = 'flat' | 'relief' | 'heights25d';

export interface LocalMapViewport {
  /** World X (meters) at the center of the canvas. */
  centerX: number;
  /** World Z (meters) at the center of the canvas. */
  centerZ: number;
  /** Pixels per world meter (e.g. 0.04 = whole valley, 2.0 = building detail). */
  zoom: number;
  widthPx: number;
  heightPx: number;
}

export interface LocalMapWorldPoint {
  wx: number;
  wz: number;
}

export interface LocalMapScreenPoint {
  x: number;
  y: number;
}

export interface LocalMapBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface LocalMapSearchItem {
  id: string;
  osmId: number;
  tileKey: string;
  name: string;
  kind: 'building' | 'poi' | 'plaza' | 'park' | 'pitch' | 'forest' | 'landuse' | 'water';
  typeLabel: string;
  accentColor: string;
  categoryId: LabPlaceCategoryId | null;
  wx: number;
  wz: number;
  floors?: number;
  heightM?: number;
  heightSource?: '2.5d' | 'osm';
  subtitle: string;
  score?: number;
  distanceM?: number;
}

export interface LocalTtlCacheEntry<T> {
  value: T;
  savedAtMs: number;
  expiresAtMs: number;
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** Max TTL allowed for optional Google Maps height lookups (30 days ToS limit). */
export const GOOGLE_HEIGHT_CACHE_TTL_MS = 30 * 24 * 60 * 60_000;
export const GOOGLE_HEIGHT_STORAGE_KEY = 'aburra_lab_google_height_cache_v1';
export const LOCAL_MAP_INDEX_STORAGE_KEY = 'aburra_lab_local_places_cache_v1';
export const OFFLINE_PLACES_CATALOG_URL = '/maps/aburra/places_catalog.json.gz';
export const LOCAL_MAP_MIN_ZOOM = 0.02;
export const LOCAL_MAP_MAX_ZOOM = 6.0;

/**
 * Projects a world-space XZ coordinate to canvas pixel space.
 * North (-Z) points UP on screen to match real geography and Zenital captures.
 */
export function worldToScreen(
  wx: number,
  wz: number,
  vp: LocalMapViewport
): LocalMapScreenPoint {
  return {
    x: vp.widthPx * 0.5 + (wx - vp.centerX) * vp.zoom,
    y: vp.heightPx * 0.5 + (wz - vp.centerZ) * vp.zoom,
  };
}

/** Converts a canvas pixel coordinate back into world-space XZ meters. */
export function screenToWorld(
  sx: number,
  sy: number,
  vp: LocalMapViewport
): LocalMapWorldPoint {
  return {
    wx: vp.centerX + (sx - vp.widthPx * 0.5) / vp.zoom,
    wz: vp.centerZ + (sy - vp.heightPx * 0.5) / vp.zoom,
  };
}

export function clampLocalMapZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 0.55;
  return Math.max(LOCAL_MAP_MIN_ZOOM, Math.min(LOCAL_MAP_MAX_ZOOM, zoom));
}

/** Zooms toward a fixed screen cursor coordinate so the world point under the pointer stays pinned. */
export function zoomAroundScreenPoint(
  vp: LocalMapViewport,
  sx: number,
  sy: number,
  nextZoomRaw: number
): Pick<LocalMapViewport, 'centerX' | 'centerZ' | 'zoom'> {
  const nextZoom = clampLocalMapZoom(nextZoomRaw);
  const anchor = screenToWorld(sx, sy, vp);
  const centerX = anchor.wx - (sx - vp.widthPx * 0.5) / nextZoom;
  const centerZ = anchor.wz - (sy - vp.heightPx * 0.5) / nextZoom;
  return { centerX, centerZ, zoom: nextZoom };
}

/** Computes visible world-space XZ bounds with an optional pixel margin converted to meters. */
export function getViewportWorldBounds(
  vp: LocalMapViewport,
  marginPx = 0
): LocalMapBoundsXZ {
  const halfW = (vp.widthPx * 0.5 + marginPx) / Math.max(vp.zoom, 1e-6);
  const halfH = (vp.heightPx * 0.5 + marginPx) / Math.max(vp.zoom, 1e-6);
  return {
    minX: vp.centerX - halfW,
    maxX: vp.centerX + halfW,
    minZ: vp.centerZ - halfH,
    maxZ: vp.centerZ + halfH,
  };
}

/** Computes the world bounds and a fitting viewport center/zoom for all tiles in the manifest. */
export function computeManifestFitView(
  manifest: AburraManifest,
  widthPx: number,
  heightPx: number,
  paddingFraction = 0.08
): Pick<LocalMapViewport, 'centerX' | 'centerZ' | 'zoom'> {
  let minIx = Infinity;
  let maxIx = -Infinity;
  let minIz = Infinity;
  let maxIz = -Infinity;

  for (const key of Object.keys(manifest.tiles)) {
    const parts = key.split('_');
    if (parts.length !== 2) continue;
    const ix = Number(parts[0]);
    const iz = Number(parts[1]);
    if (!Number.isFinite(ix) || !Number.isFinite(iz)) continue;
    if (ix < minIx) minIx = ix;
    if (ix > maxIx) maxIx = ix;
    if (iz < minIz) minIz = iz;
    if (iz > maxIz) maxIz = iz;
  }

  if (!Number.isFinite(minIx)) {
    return { centerX: 0, centerZ: 0, zoom: 0.05 };
  }

  const ts = manifest.tileSize;
  const ox = manifest.gridOriginXZ.minX;
  const oz = manifest.gridOriginXZ.minZ;
  const minX = ox + minIx * ts;
  const maxX = ox + (maxIx + 1) * ts;
  const minZ = oz + minIz * ts;
  const maxZ = oz + (maxIz + 1) * ts;
  const spanX = Math.max(ts, maxX - minX);
  const spanZ = Math.max(ts, maxZ - minZ);
  const usableW = Math.max(120, widthPx * (1 - paddingFraction * 2));
  const usableH = Math.max(120, heightPx * (1 - paddingFraction * 2));
  const zoom = clampLocalMapZoom(Math.min(usableW / spanX, usableH / spanZ));

  return {
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
    zoom,
  };
}

/**
 * Lists manifest tile keys intersecting the viewport, sorted closest-first to center.
 * Respects a max cap so extreme valley zoom-outs stay responsive and never spam fetches.
 */
export function getVisibleTileKeys(
  manifest: AburraManifest,
  vp: LocalMapViewport,
  options?: { marginPx?: number; maxTiles?: number }
): string[] {
  const marginPx = options?.marginPx ?? 160;
  const maxTiles = options?.maxTiles ?? 64;
  const b = getViewportWorldBounds(vp, marginPx);
  const ts = manifest.tileSize;
  const ox = manifest.gridOriginXZ.minX;
  const oz = manifest.gridOriginXZ.minZ;

  const ix0 = Math.max(0, Math.floor((b.minX - ox) / ts));
  const ix1 = Math.min(manifest.cols - 1, Math.floor((b.maxX - ox) / ts));
  const iz0 = Math.max(0, Math.floor((b.minZ - oz) / ts));
  const iz1 = Math.min(manifest.rows - 1, Math.floor((b.maxZ - oz) / ts));

  const hits: Array<{ key: string; d2: number }> = [];
  for (let iz = iz0; iz <= iz1; iz++) {
    const cz = oz + (iz + 0.5) * ts;
    const dz = cz - vp.centerZ;
    for (let ix = ix0; ix <= ix1; ix++) {
      const key = `${ix}_${iz}`;
      if (!manifest.tiles[key]) continue;
      const cx = ox + (ix + 0.5) * ts;
      const dx = cx - vp.centerX;
      hits.push({ key, d2: dx * dx + dz * dz });
    }
  }

  hits.sort((a, bItem) => a.d2 - bItem.d2);
  if (hits.length > maxTiles) {
    return hits.slice(0, maxTiles).map((h) => h.key);
  }
  return hits.map((h) => h.key);
}

/**
 * Classifies an OSM/local tile feature (POI category, polygon kind, or building styleCode)
 * into one of the Lab map's local filter categories.
 */
export function matchLocalFeatureCategory(input: {
  kind: LocalMapSearchItem['kind'];
  poiCategory?: string;
  name?: string;
  typeLabel?: string;
  styleCode?: number;
}): LabPlaceCategoryId | null {
  const cat = (input.poiCategory ?? '').toLowerCase();
  const nameLower = (input.name ?? '').toLowerCase();
  const typeLower = (input.typeLabel ?? '').toLowerCase();

  if (input.kind === 'pitch') return 'sports';
  if (
    cat === 'stadium' ||
    cat === 'sports_centre' ||
    cat === 'pitch' ||
    cat === 'fitness_centre' ||
    cat === 'swimming_pool' ||
    cat === 'sports_hall' ||
    cat === 'track' ||
    /\b(estadio|coliseo|cancha|polideportivo|unidad deportiva|piscina)\b/.test(nameLower)
  ) {
    return 'sports';
  }

  if (
    cat === 'mall' ||
    cat === 'department_store' ||
    /\b(centro comercial|c\.c\.|mall|plaza mayor|outlet)\b/.test(nameLower)
  ) {
    return 'malls';
  }

  if (
    cat === 'supermarket' ||
    cat === 'convenience' ||
    cat === 'marketplace' ||
    cat === 'bakery' ||
    cat === 'pastry' ||
    cat === 'confectionery' ||
    cat === 'deli' ||
    cat === 'shop' ||
    cat === 'butcher' ||
    cat === 'greengrocer' ||
    cat === 'clothes' ||
    cat === 'shoes' ||
    cat === 'beauty' ||
    cat === 'hairdresser' ||
    cat === 'cosmetics' ||
    cat === 'perfumery' ||
    cat === 'hardware' ||
    cat === 'doityourself' ||
    cat === 'electronics' ||
    cat === 'mobile_phone' ||
    cat === 'computer' ||
    cat === 'furniture' ||
    cat === 'jewelry' ||
    cat === 'books' ||
    cat === 'stationery' ||
    cat === 'florist' ||
    cat === 'gift' ||
    cat === 'pet' ||
    cat === 'alcohol' ||
    cat === 'beverages' ||
    cat === 'variety_store' ||
    cat === 'kiosk' ||
    cat === 'houseware' ||
    cat === 'toys' ||
    cat === 'sports' ||
    cat === 'laundry' ||
    cat === 'dry_cleaning' ||
    cat === 'copyshop' ||
    cat === 'bicycle' ||
    cat === 'car' ||
    cat === 'car_repair' ||
    cat === 'car_parts' ||
    cat === 'motorcycle' ||
    cat === 'motorcycle_repair' ||
    cat === 'tyres' ||
    cat === 'restaurant' ||
    cat === 'cafe' ||
    cat === 'fast_food' ||
    cat === 'ice_cream' ||
    cat === 'juice_bar' ||
    cat === 'food_court' ||
    cat === 'bar' ||
    cat === 'pub' ||
    /\b(supermercado|exito|éxito|carulla|jumbo|d1|ara|plaza de mercado|tienda|mercado|panader[ií]a|ferreter[ií]a|restaurante)\b/.test(
      nameLower
    )
  ) {
    return 'shops';
  }

  if (input.kind === 'park' || input.kind === 'plaza' || input.kind === 'forest') {
    return 'parks';
  }
  if (
    cat === 'park' ||
    cat === 'garden' ||
    cat === 'playground' ||
    cat === 'nature_reserve' ||
    /\b(parque|plaza|plazoleta|jardín|jardin|mirador|sendero|cerro)\b/.test(nameLower)
  ) {
    return 'parks';
  }

  if (
    cat === 'school' ||
    cat === 'college' ||
    cat === 'university' ||
    cat === 'kindergarten' ||
    cat === 'driving_school' ||
    /\b(universidad|colegio|escuela|instituci[oó]n educativa|instituto|sena|eafit|upb|udea|i\.e\.)\b/.test(
      nameLower
    )
  ) {
    return 'schools';
  }

  if (
    input.styleCode === 5 ||
    cat === 'hospital' ||
    cat === 'clinic' ||
    cat === 'doctors' ||
    cat === 'dentist' ||
    cat === 'pharmacy' ||
    cat === 'veterinary' ||
    typeLower.includes('hospital') ||
    typeLower.includes('salud') ||
    /\b(hospital|cl[ií]nica|ips|eps|centro de salud|san vicente|pablo tob[oó]n|droguer[ií]a)\b/.test(
      nameLower
    )
  ) {
    return 'hospitals';
  }

  if (
    input.styleCode === 3 ||
    cat === 'place_of_worship' ||
    cat === 'townhall' ||
    cat === 'courthouse' ||
    cat === 'library' ||
    cat === 'museum' ||
    cat === 'theatre' ||
    cat === 'arts_centre' ||
    cat === 'cinema' ||
    cat === 'police' ||
    cat === 'fire_station' ||
    cat === 'community_centre' ||
    cat === 'attraction' ||
    cat === 'monument' ||
    typeLower.includes('iglesia') ||
    typeLower.includes('templo') ||
    /\b(catedral|iglesia|parroquia|bas[ií]lica|capilla|alcald[ií]a|gobernaci[oó]n|museo|biblioteca|teatro|edificio|torre)\b/.test(
      nameLower
    )
  ) {
    return 'landmarks';
  }

  return null;
}

/** Builds a fast per-tile LabAreaIndex paired with named searchable entries. */
export function buildTileLocalIndex(
  tileKey: string,
  tile: TileData,
  heights25d?: BuildingHeights25dDataset | null,
  use25D = true
): { areaIndex: LabAreaIndex; searchItems: LocalMapSearchItem[] } {
  const areaIndex = buildLabAreaIndex([{ tileKey, tile }], {
    heights25d,
    use25D,
  });

  const searchItems: LocalMapSearchItem[] = [];
  const seenKey = new Set<string>();

  const pushUnique = (item: LocalMapSearchItem) => {
    const k = `${item.tileKey}|${item.kind}|${item.name.toLowerCase()}`;
    if (seenKey.has(k)) return;
    seenKey.add(k);
    searchItems.push(item);
  };

  for (let i = 0; i < areaIndex.pois.length; i++) {
    const p: LabAreaPoi = areaIndex.pois[i];
    const cleanName = p.name.trim();
    if (!cleanName) continue;
    const categoryId = matchLocalFeatureCategory({
      kind: 'poi',
      poiCategory: p.category,
      name: cleanName,
      typeLabel: p.typeLabel,
    });
    pushUnique({
      id: p.id,
      osmId: p.osmId,
      tileKey: p.tileKey,
      name: cleanName,
      kind: 'poi',
      typeLabel: p.typeLabel,
      accentColor: p.accentColor,
      categoryId,
      wx: p.x,
      wz: p.z,
      subtitle: `${p.typeLabel} · Tile ${p.tileKey}`,
    });
  }

  for (let i = 0; i < areaIndex.polygons.length; i++) {
    const poly: LabAreaPolygon = areaIndex.polygons[i];
    if (!poly.hasName) continue;
    const cleanName = poly.name.trim();
    if (!cleanName) continue;
    const categoryId = matchLocalFeatureCategory({
      kind: poly.kind === 'poi' ? 'poi' : poly.kind,
      name: cleanName,
      typeLabel: poly.typeLabel,
    });
    const parts: string[] = [poly.typeLabel];
    if (poly.floors) parts.push(`${poly.floors}p`);
    if (poly.heightM && poly.heightM >= 2) {
      parts.push(
        `${poly.heightSource === '2.5d' ? poly.heightM.toFixed(1) : Math.round(poly.heightM)} m`
      );
    }
    parts.push(`Tile ${poly.tileKey}`);
    pushUnique({
      id: poly.id,
      osmId: poly.osmId,
      tileKey: poly.tileKey,
      name: cleanName,
      kind: poly.kind === 'poi' ? 'poi' : poly.kind,
      typeLabel: poly.typeLabel,
      accentColor: poly.accentColor,
      categoryId,
      wx: poly.cx,
      wz: poly.cz,
      floors: poly.floors,
      heightM: poly.heightM,
      heightSource: poly.heightSource,
      subtitle: parts.join(' · '),
    });
  }

  for (let i = 0; i < areaIndex.waterLines.length; i++) {
    const w = areaIndex.waterLines[i];
    const cleanName = w.name.trim();
    if (!cleanName || w.ptsXZ.length < 2) continue;
    const midIdx = Math.floor(w.ptsXZ.length / 4) * 2;
    const wx = w.ptsXZ[midIdx] ?? w.ptsXZ[0];
    const wz = w.ptsXZ[midIdx + 1] ?? w.ptsXZ[1];
    pushUnique({
      id: w.id,
      osmId: w.osmId,
      tileKey: w.tileKey,
      name: cleanName,
      kind: 'water',
      typeLabel: w.isRiver ? 'Río / quebrada' : 'Agua',
      accentColor: '#0ea5e9',
      categoryId: null,
      wx,
      wz,
      subtitle: `${w.isRiver ? 'Río / quebrada' : 'Corriente de agua'} · Tile ${w.tileKey}`,
    });
  }

  return { areaIndex, searchItems };
}

/**
 * Looks up the hovered building/place/park/plaza/water in a per-tile cache.
 * Falls back to checking the target tile and its immediate 3x3 neighbor tiles (for polygons crossing borders).
 */
export function findHoveredInTileIndexes(
  wx: number,
  wz: number,
  manifest: AburraManifest | null,
  tileIndexes: ReadonlyMap<string, LabAreaIndex>
): LabHoveredAreaInfo | null {
  const candidates: LabAreaIndex[] = [];
  if (manifest) {
    const ix = Math.floor((wx - manifest.gridOriginXZ.minX) / manifest.tileSize);
    const iz = Math.floor((wz - manifest.gridOriginXZ.minZ) / manifest.tileSize);
    const primaryKey = `${ix}_${iz}`;
    const primary = tileIndexes.get(primaryKey);
    if (primary) candidates.push(primary);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const idx = tileIndexes.get(`${ix + dx}_${iz + dz}`);
        if (idx) candidates.push(idx);
      }
    }
  } else {
    tileIndexes.forEach((idx) => candidates.push(idx));
  }

  for (let i = 0; i < candidates.length; i++) {
    const hit = findHoveredLabArea(wx, wz, candidates[i]);
    if (hit) return hit;
  }
  return null;
}

function normalizeSearchText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Searches local Valle de Aburrá indexed items by query and/or category, ranked by relevance & distance. */
export function searchLocalMapItems(
  items: ReadonlyArray<LocalMapSearchItem>,
  options: {
    query?: string;
    categoryId?: LabPlaceCategoryId | null;
    refX?: number;
    refZ?: number;
    bounds?: LocalMapBoundsXZ | null;
    limit?: number;
  }
): LocalMapSearchItem[] {
  const qNorm = normalizeSearchText(options.query ?? '');
  const categoryId = options.categoryId ?? null;
  const refX = options.refX ?? 0;
  const refZ = options.refZ ?? 0;
  const bounds = options.bounds ?? null;
  const limit = options.limit ?? 40;

  if (!qNorm && !categoryId) return [];

  const matched: LocalMapSearchItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (categoryId && item.categoryId !== categoryId) continue;
    if (
      bounds &&
      (item.wx < bounds.minX || item.wx > bounds.maxX || item.wz < bounds.minZ || item.wz > bounds.maxZ)
    ) {
      continue;
    }

    let score = 0;
    if (qNorm) {
      const nameNorm = normalizeSearchText(item.name);
      const typeNorm = normalizeSearchText(item.typeLabel);
      if (nameNorm === qNorm) score += 120;
      else if (nameNorm.startsWith(qNorm)) score += 90;
      else if (nameNorm.includes(qNorm)) score += 60;
      else if (typeNorm.includes(qNorm)) score += 25;
      else if (item.tileKey.includes(qNorm)) score += 20;
      else continue;
    } else {
      score += 50;
    }

    if (item.kind === 'building') score += 8;
    if (item.kind === 'plaza' || item.kind === 'park') score += 6;
    if (item.kind === 'pitch') score += 5;

    const dedupeKey = `${item.name.toLowerCase()}|${item.categoryId ?? item.kind}|${Math.round(item.wx / 40)}_${Math.round(item.wz / 40)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const dx = item.wx - refX;
    const dz = item.wz - refZ;
    const distanceM = Math.hypot(dx, dz);

    matched.push({ ...item, score, distanceM });
  }

  matched.sort((a, b) => {
    const sDiff = (b.score ?? 0) - (a.score ?? 0);
    if (sDiff !== 0) return sDiff;
    return (a.distanceM ?? 0) - (b.distanceM ?? 0);
  });

  return matched.slice(0, limit);
}

/** Returns color tint for building footprints based on style or height mode. */
export function getLocalBuildingFillColor(
  styleCode: number,
  heightM: number,
  mode: LocalMapStyleId
): string {
  if (mode === 'heights25d') {
    if (heightM >= 60) return '#f43f5e';
    if (heightM >= 35) return '#f97316';
    if (heightM >= 20) return '#f59e0b';
    if (heightM >= 12) return '#eab308';
    if (heightM >= 7) return '#38bdf8';
    return '#334155';
  }
  switch (styleCode) {
    case 3:
      return '#6d28d9'; // Church / temple
    case 4:
      return '#475569'; // Industrial
    case 5:
      return '#be123c'; // Hospital / health
    case 2:
      return '#1d4ed8'; // Modern tower
    case 1:
      return '#854d0e'; // Colonial
    case 0:
    default:
      return mode === 'relief' ? '#57534e' : '#3b4a62';
  }
}

/** Returns the accent color for a category id. */
export function getLocalCategoryColor(catId: LabPlaceCategoryId): string {
  const found = LAB_PLACE_CATEGORIES.find((c) => c.id === catId);
  return found?.color ?? '#38bdf8';
}

/** Reads an item from a JSON TTL cache stored in localStorage/storage adapter. */
export function readLocalTtlCache<T>(
  storage: KeyValueStorageLike | null | undefined,
  storageKey: string,
  entryKey: string,
  nowMs = Date.now()
): T | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, LocalTtlCacheEntry<T>>;
    const entry = map?.[entryKey];
    if (!entry || typeof entry.expiresAtMs !== 'number') return null;
    if (nowMs > entry.expiresAtMs) return null;
    return entry.value ?? null;
  } catch {
    return null;
  }
}

/** Writes an item to a JSON TTL cache in localStorage/storage adapter, pruning expired & oldest entries. */
export function writeLocalTtlCache<T>(
  storage: KeyValueStorageLike | null | undefined,
  storageKey: string,
  entryKey: string,
  value: T,
  options?: { ttlMs?: number; maxEntries?: number; nowMs?: number }
): void {
  if (!storage) return;
  const ttlMs = options?.ttlMs ?? GOOGLE_HEIGHT_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? 250;
  const nowMs = options?.nowMs ?? Date.now();
  try {
    const raw = storage.getItem(storageKey);
    const parsed: Record<string, LocalTtlCacheEntry<T>> = raw ? JSON.parse(raw) : {};
    const next: Record<string, LocalTtlCacheEntry<T>> = {};
    const liveKeys: Array<{ key: string; savedAtMs: number }> = [];

    for (const [k, v] of Object.entries(parsed)) {
      if (k === entryKey) continue;
      if (v && typeof v.expiresAtMs === 'number' && v.expiresAtMs > nowMs) {
        next[k] = v;
        liveKeys.push({ key: k, savedAtMs: v.savedAtMs || 0 });
      }
    }

    if (liveKeys.length >= maxEntries) {
      liveKeys.sort((a, b) => a.savedAtMs - b.savedAtMs);
      const dropCount = liveKeys.length - maxEntries + 1;
      for (let i = 0; i < dropCount; i++) {
        delete next[liveKeys[i].key];
      }
    }

    next[entryKey] = {
      value,
      savedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
    };

    storage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // Ignore storage quota or serialization errors silently.
  }
}

/** Counts how many non-expired entries are stored in a JSON TTL cache. */
export function countLocalTtlCacheEntries(
  storage: KeyValueStorageLike | null | undefined,
  storageKey: string,
  nowMs = Date.now()
): number {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as Record<string, LocalTtlCacheEntry<unknown>>;
    let count = 0;
    for (const v of Object.values(parsed)) {
      if (v && typeof v.expiresAtMs === 'number' && v.expiresAtMs > nowMs) {
        count++;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/** Serializes a compact catalog of named local places/buildings for instant search cache across reloads. */
export function loadPersistedLocalSearchCatalog(
  storage: KeyValueStorageLike | null | undefined
): LocalMapSearchItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LOCAL_MAP_INDEX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { version?: number; items?: LocalMapSearchItem[] };
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items;
  } catch {
    return [];
  }
}

/** Persists a bounded catalog of named local Valle de Aburrá items for instant offline search. */
export function savePersistedLocalSearchCatalog(
  storage: KeyValueStorageLike | null | undefined,
  items: ReadonlyArray<LocalMapSearchItem>,
  maxItems = 2500
): void {
  if (!storage) return;
  try {
    const trimmed = items.length > maxItems ? items.slice(0, maxItems) : items;
    storage.setItem(
      LOCAL_MAP_INDEX_STORAGE_KEY,
      JSON.stringify({ version: 1, savedAtMs: Date.now(), items: trimmed })
    );
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

/** Safely picks the best tooltip anchor point keeping the card inside the container bounds. */
export function clampTooltipPosition(
  cursorX: number,
  cursorY: number,
  tooltipW: number,
  tooltipH: number,
  containerW: number,
  containerH: number,
  offsetPx = 16
): { left: number; top: number } {
  let left = cursorX + offsetPx;
  let top = cursorY + offsetPx;
  if (left + tooltipW > containerW - 12) {
    left = Math.max(12, cursorX - tooltipW - offsetPx);
  }
  if (top + tooltipH > containerH - 12) {
    top = Math.max(12, cursorY - tooltipH - offsetPx);
  }
  return { left: Math.round(left), top: Math.round(top) };
}

/** Compact tuple format stored in `public/maps/aburra/places_catalog.json.gz`. */
export interface CompactPlacesCatalog {
  version: 1;
  generatedAt: string;
  total: number;
  tiles: string[];
  types: string[];
  colors: string[];
  items: Array<[number, number, string, number, number, number, number, number, number, number, number, number]>;
}

const CAT_ID_BY_CODE: ReadonlyArray<LabPlaceCategoryId | null> = [
  null,
  'sports',
  'malls',
  'shops',
  'parks',
  'schools',
  'hospitals',
  'landmarks',
];

const KIND_BY_CODE: ReadonlyArray<LocalMapSearchItem['kind']> = [
  'poi',
  'building',
  'plaza',
  'park',
  'pitch',
  'forest',
  'landuse',
  'water',
];

/** Expands a compact valley-wide offline catalog JSON into `LocalMapSearchItem[]`. */
export function decodeCompactPlacesCatalog(raw: CompactPlacesCatalog): LocalMapSearchItem[] {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) return [];
  const out: LocalMapSearchItem[] = new Array(raw.items.length);
  let count = 0;
  for (let i = 0; i < raw.items.length; i++) {
    const row = raw.items[i];
    if (!Array.isArray(row) || row.length < 9) continue;
    const osmId = row[0] ?? 0;
    const tileKey = raw.tiles[row[1]] ?? '';
    const name = row[2] ?? '';
    if (!name) continue;
    const kind = KIND_BY_CODE[row[3]] ?? 'poi';
    const typeLabel = raw.types[row[4]] ?? 'Lugar';
    const accentColor = raw.colors[row[5]] ?? '#38bdf8';
    const categoryId = CAT_ID_BY_CODE[row[6]] ?? null;
    const wx = row[7] ?? 0;
    const wz = row[8] ?? 0;
    const floors = (row[9] ?? 0) > 0 ? row[9] : undefined;
    const heightM = (row[10] ?? 0) > 0 ? row[10] * 0.1 : undefined;
    const heightSource: '2.5d' | 'osm' | undefined =
      heightM !== undefined ? (row[11] === 1 ? '2.5d' : 'osm') : undefined;

    const parts: string[] = [typeLabel];
    if (floors) parts.push(`${floors}p`);
    if (heightM !== undefined && heightM >= 2) {
      parts.push(`${heightSource === '2.5d' ? heightM.toFixed(1) : Math.round(heightM)} m`);
    }
    if (tileKey) parts.push(`Tile ${tileKey}`);

    out[count++] = {
      id: `cat_${kind}_${osmId}_${tileKey}_${i}`,
      osmId,
      tileKey,
      name,
      kind,
      typeLabel,
      accentColor,
      categoryId,
      wx,
      wz,
      floors,
      heightM,
      heightSource,
      subtitle: parts.join(' · '),
    };
  }
  out.length = count;
  return out;
}

/** Loads and decodes the local offline valley-wide places catalog once via fetch + DecompressionStream. */
export async function loadOfflinePlacesCatalog(
  url = OFFLINE_PLACES_CATALOG_URL
): Promise<LocalMapSearchItem[]> {
  const res = await fetch(url, { cache: 'force-cache' });
  if (!res.ok) {
    throw new Error(`No se pudo cargar el catálogo local de lugares (HTTP ${res.status})`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  let text: string;
  if (isGzip && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder().decode(buf);
  }
  const parsed = JSON.parse(text) as CompactPlacesCatalog;
  return decodeCompactPlacesCatalog(parsed);
}

