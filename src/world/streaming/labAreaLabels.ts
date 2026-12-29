import {
  lookupBuildingHeight25d,
  type BuildingHeights25dDataset,
} from './buildingHeights25d';
import type { TileData } from './types';

export type LabAreaKind =
  | 'building'
  | 'plaza'
  | 'park'
  | 'pitch'
  | 'forest'
  | 'landuse'
  | 'poi'
  | 'water';

export interface LabAreaPolygon {
  id: string;
  osmId: number;
  tileKey: string;
  kind: LabAreaKind;
  name: string;
  hasName: boolean;
  typeLabel: string;
  accentColor: string;
  /** World-space polygon vertices [x0, z0, x1, z1, ...] */
  polyXZ: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  areaSqM: number;
  cx: number;
  cz: number;
  floors?: number;
  heightM?: number;
  heightSource?: '2.5d' | 'osm';
  source?: 'osm' | 'google_ob';
  obConfidence?: number;
  osmHeightM?: number;
  osmFloors?: number;
  baseY?: number;
  address?: string;
  containedPois?: LabHoveredPoiSummary[];
}

export interface LabAreaPoi {
  id: string;
  osmId: number;
  tileKey: string;
  name: string;
  category: string;
  typeLabel: string;
  accentColor: string;
  x: number;
  z: number;
  y?: number;
}

export interface LabAreaWaterLine {
  id: string;
  osmId: number;
  tileKey: string;
  name: string;
  isRiver: boolean;
  ptsXZ: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  halfWidthM: number;
}

export interface LabAreaIndex {
  polygons: LabAreaPolygon[];
  pois: LabAreaPoi[];
  waterLines: LabAreaWaterLine[];
}

export interface LabHoveredPoiSummary {
  name: string;
  typeLabel: string;
  distanceM: number;
}

export interface LabHoveredAreaInfo {
  id: string;
  osmId: number;
  tileKey: string;
  kind: LabAreaKind;
  title: string;
  subtitle: string;
  isUnnamed: boolean;
  accentColor: string;
  floors?: number;
  heightM?: number;
  heightSource?: '2.5d' | 'osm';
  source?: 'osm' | 'google_ob';
  obConfidence?: number;
  osmHeightM?: number;
  osmFloors?: number;
  centerX: number;
  centerZ: number;
  worldY?: number;
  /** World-space polygon ring [x0, z0, ...] when hovering an area/building polygon */
  outlineXZ?: Float32Array;
  /** Radius in meters when hovering a point POI without a building polygon */
  pointRadiusM?: number;
  /** Baked street address from OpenStreetMap ODbL */
  address?: string;
  /** Baked businesses/shops/amenities located strictly inside this building */
  containedPois: LabHoveredPoiSummary[];
  nearbyPois: LabHoveredPoiSummary[];
}

const BUILDING_STYLE_INFO: Readonly<Record<number, { label: string; color: string }>> = {
  0: { label: 'Edificación (ladrillo)', color: '#f59e0b' },
  1: { label: 'Edificación colonial', color: '#eab308' },
  2: { label: 'Edificio moderno', color: '#38bdf8' },
  3: { label: 'Iglesia / templo', color: '#a855f7' },
  4: { label: 'Bodega / industrial', color: '#94a3b8' },
  5: { label: 'Hospital / salud', color: '#f43f5e' },
};

const POI_CATEGORY_LABELS: Readonly<Record<string, { label: string; color: string }>> = {
  restaurant: { label: 'Restaurante', color: '#f97316' },
  fast_food: { label: 'Comida rápida', color: '#f97316' },
  cafe: { label: 'Café', color: '#d97706' },
  bar: { label: 'Bar', color: '#ec4899' },
  pub: { label: 'Bar / pub', color: '#ec4899' },
  nightclub: { label: 'Discoteca', color: '#c084fc' },
  bakery: { label: 'Panadería', color: '#f59e0b' },
  supermarket: { label: 'Supermercado', color: '#0284c7' },
  convenience: { label: 'Tienda', color: '#0ea5e9' },
  marketplace: { label: 'Plaza de mercado', color: '#0284c7' },
  mall: { label: 'Centro comercial', color: '#d97706' },
  department_store: { label: 'Tienda por departamentos', color: '#d97706' },
  school: { label: 'Colegio / escuela', color: '#6366f1' },
  college: { label: 'Instituto / colegio', color: '#6366f1' },
  university: { label: 'Universidad', color: '#6366f1' },
  kindergarten: { label: 'Jardín infantil', color: '#818cf8' },
  driving_school: { label: 'Escuela de conducción', color: '#6366f1' },
  library: { label: 'Biblioteca', color: '#8b5cf6' },
  hospital: { label: 'Hospital', color: '#f43f5e' },
  clinic: { label: 'Clínica / IPS', color: '#f43f5e' },
  doctors: { label: 'Consultorio médico', color: '#fb7185' },
  dentist: { label: 'Odontología', color: '#fb7185' },
  pharmacy: { label: 'Droguería / farmacia', color: '#e11d48' },
  veterinary: { label: 'Veterinaria', color: '#14b8a6' },
  bank: { label: 'Banco', color: '#22c55e' },
  atm: { label: 'Cajero automático', color: '#22c55e' },
  post_office: { label: 'Correos / mensajería', color: '#eab308' },
  police: { label: 'Estación de policía', color: '#3b82f6' },
  fire_station: { label: 'Bomberos', color: '#ef4444' },
  townhall: { label: 'Alcaldía / sede pública', color: '#a855f7' },
  courthouse: { label: 'Juzgado', color: '#a855f7' },
  community_centre: { label: 'Centro comunitario', color: '#10b981' },
  place_of_worship: { label: 'Templo / iglesia', color: '#a855f7' },
  parking: { label: 'Parqueadero', color: '#64748b' },
  fuel: { label: 'Estación de servicio', color: '#f97316' },
  car_wash: { label: 'Lavadero', color: '#06b6d4' },
  vehicle_inspection: { label: 'CDA', color: '#64748b' },
  bicycle_rental: { label: 'Estación EnCicla', color: '#10b981' },
  bus_station: { label: 'Estación de buses', color: '#38bdf8' },
  cinema: { label: 'Cine', color: '#c084fc' },
  theatre: { label: 'Teatro', color: '#c084fc' },
  museum: { label: 'Museo', color: '#a855f7' },
  arts_centre: { label: 'Centro cultural', color: '#a855f7' },
  stadium: { label: 'Estadio', color: '#16a34a' },
  sports_centre: { label: 'Centro deportivo', color: '#16a34a' },
  pitch: { label: 'Cancha deportiva', color: '#16a34a' },
  swimming_pool: { label: 'Piscina', color: '#06b6d4' },
  hotel: { label: 'Hotel', color: '#38bdf8' },
  hostel: { label: 'Hostal', color: '#38bdf8' },
  guest_house: { label: 'Casa de huéspedes / hospedaje', color: '#38bdf8' },
  motel: { label: 'Motel / hospedaje', color: '#f472b6' },
  love_hotel: { label: 'Motel / hospedaje', color: '#f472b6' },
  shop: { label: 'Comercio / tienda', color: '#0ea5e9' },
  clothes: { label: 'Tienda de ropa', color: '#0ea5e9' },
  shoes: { label: 'Calzado', color: '#0ea5e9' },
  beauty: { label: 'Belleza / estética', color: '#ec4899' },
  hairdresser: { label: 'Peluquería / barbería', color: '#ec4899' },
  butcher: { label: 'Carnicería', color: '#ef4444' },
  greengrocer: { label: 'Fruver / verduras', color: '#22c55e' },
  deli: { label: 'Charcutería / tienda gourmet', color: '#f59e0b' },
  confectionery: { label: 'Dulcería / repostería', color: '#f59e0b' },
  pastry: { label: 'Pastelería / repostería', color: '#f59e0b' },
  alcohol: { label: 'Licorera', color: '#a855f7' },
  beverages: { label: 'Bebidas / distribuidora', color: '#0ea5e9' },
  pet: { label: 'Tienda de mascotas', color: '#14b8a6' },
  hardware: { label: 'Ferretería', color: '#64748b' },
  doityourself: { label: 'Ferretería / hogar', color: '#64748b' },
  electronics: { label: 'Electrónica / tecnología', color: '#38bdf8' },
  mobile_phone: { label: 'Celulares / tecnología', color: '#38bdf8' },
  computer: { label: 'Computadores / tecnología', color: '#38bdf8' },
  furniture: { label: 'Mueblería', color: '#d97706' },
  jewelry: { label: 'Joyería', color: '#eab308' },
  books: { label: 'Librería', color: '#8b5cf6' },
  stationery: { label: 'Papelería', color: '#6366f1' },
  florist: { label: 'Floristería', color: '#10b981' },
  gift: { label: 'Tienda de regalos', color: '#ec4899' },
  optician: { label: 'Óptica', color: '#06b6d4' },
  car: { label: 'Concesionario / autos', color: '#64748b' },
  car_repair: { label: 'Taller automotriz', color: '#64748b' },
  car_parts: { label: 'Repuestos automotrices', color: '#64748b' },
  motorcycle: { label: 'Concesionario / motos', color: '#f97316' },
  motorcycle_repair: { label: 'Taller de motos', color: '#f97316' },
  bicycle: { label: 'Tienda de bicicletas', color: '#10b981' },
  laundry: { label: 'Lavandería', color: '#06b6d4' },
  dry_cleaning: { label: 'Tintorería / lavandería', color: '#06b6d4' },
  variety_store: { label: 'Miscelánea / tienda', color: '#0ea5e9' },
  kiosk: { label: 'Quiosco / tienda', color: '#0ea5e9' },
  cosmetics: { label: 'Cosméticos', color: '#ec4899' },
  sports: { label: 'Artículos deportivos', color: '#16a34a' },
  toys: { label: 'Juguetería', color: '#f59e0b' },
  copyshop: { label: 'Fotocopias / papelería', color: '#6366f1' },
  chemist: { label: 'Tienda de cuidado personal', color: '#e11d48' },
  travel_agency: { label: 'Agencia de viajes', color: '#38bdf8' },
  houseware: { label: 'Artículos del hogar', color: '#d97706' },
  tyres: { label: 'Llantas / montallantas', color: '#64748b' },
  massage: { label: 'Spa / masajes', color: '#ec4899' },
  tattoo: { label: 'Estudio de tatuajes', color: '#a855f7' },
  perfumery: { label: 'Perfumería', color: '#ec4899' },
  office: { label: 'Oficina / empresa', color: '#94a3b8' },
  attraction: { label: 'Atracción turística', color: '#a855f7' },
  viewpoint: { label: 'Mirador', color: '#10b981' },
  gallery: { label: 'Galería de arte', color: '#a855f7' },
  artwork: { label: 'Obra / monumento', color: '#a855f7' },
  theme_park: { label: 'Parque temático', color: '#10b981' },
  zoo: { label: 'Zoológico / bioparque', color: '#10b981' },
  monument: { label: 'Monumento', color: '#a855f7' },
  memorial: { label: 'Monumento / memorial', color: '#a855f7' },
  fitness_centre: { label: 'Gimnasio', color: '#16a34a' },
  sports_hall: { label: 'Coliseo / escenario deportivo', color: '#16a34a' },
  water_park: { label: 'Parque acuático', color: '#06b6d4' },
  ice_cream: { label: 'Heladería', color: '#f59e0b' },
  juice_bar: { label: 'Juguera / café', color: '#f97316' },
  food_court: { label: 'Plazoleta de comidas', color: '#f97316' },
  laboratory: { label: 'Laboratorio clínico', color: '#f43f5e' },
  physiotherapist: { label: 'Fisioterapia', color: '#f43f5e' },
  optometrist: { label: 'Optometría', color: '#06b6d4' },
  alternative: { label: 'Medicina alternativa', color: '#f43f5e' },
  psychotherapist: { label: 'Consultorio psicológico', color: '#fb7185' },
  social_facility: { label: 'Centro social', color: '#10b981' },
  metro_station: { label: 'Estación de Metro', color: '#38bdf8' },
  coworking_space: { label: 'Coworking', color: '#38bdf8' },
  events_venue: { label: 'Centro de eventos', color: '#a855f7' },
  casino: { label: 'Casino', color: '#eab308' },
  money_transfer: { label: 'Giros / pagos', color: '#22c55e' },
  payment_centre: { label: 'Centro de pagos', color: '#22c55e' },
};

export function formatBuildingStyleLabel(styleCode: number): { label: string; color: string } {
  return BUILDING_STYLE_INFO[styleCode] ?? { label: 'Edificación', color: '#38bdf8' };
}

export function formatPoiCategoryLabel(category: string): { label: string; color: string } {
  const key = (category ?? '').trim().toLowerCase();
  const known = POI_CATEGORY_LABELS[key];
  if (known) return known;
  if (!key) return { label: 'Punto de interés', color: '#38bdf8' };
  const human = key.replace(/_/g, ' ');
  return { label: human.charAt(0).toUpperCase() + human.slice(1), color: '#38bdf8' };
}

function classifyGreenKind(kind: number, name: string): { areaKind: LabAreaKind; label: string; color: string } {
  const lower = name.trim().toLowerCase();
  if (lower.includes('cancha') || lower.includes('sintética') || lower.includes('sintetica') || lower.includes('estadio') || lower.includes('polideport')) {
    return { areaKind: 'pitch', label: 'Cancha / espacio deportivo', color: '#22c55e' };
  }
  if (lower.includes('parque') || lower.includes('plaza') || lower.includes('jardín') || lower.includes('jardin')) {
    return { areaKind: 'park', label: 'Parque / zona verde', color: '#10b981' };
  }
  if (kind === 1) return { areaKind: 'pitch', label: 'Prado / zona deportiva', color: '#22c55e' };
  if (kind === 2) return { areaKind: 'forest', label: 'Bosque / área natural', color: '#15803d' };
  if (kind === 3) return { areaKind: 'landuse', label: 'Sector / manzana urbana', color: '#94a3b8' };
  return { areaKind: 'park', label: 'Parque / zona verde', color: '#10b981' };
}

function computePolygonMetrics(ptsDm: ReadonlyArray<number>, centerX: number, centerZ: number): {
  polyXZ: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  areaSqM: number;
  cx: number;
  cz: number;
} | null {
  const n = ptsDm.length >> 1;
  if (n < 3) return null;
  const polyXZ = new Float32Array(n * 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumZ = 0;
  let twiceArea = 0;

  for (let i = 0; i < n; i++) {
    const x = centerX + ptsDm[i * 2] * 0.1;
    const z = centerZ + ptsDm[i * 2 + 1] * 0.1;
    polyXZ[i * 2] = x;
    polyXZ[i * 2 + 1] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    sumX += x;
    sumZ += z;
  }

  for (let i = 0, j = n - 1; i < n; j = i++) {
    twiceArea += polyXZ[j * 2] * polyXZ[i * 2 + 1] - polyXZ[i * 2] * polyXZ[j * 2 + 1];
  }

  return {
    polyXZ,
    minX,
    maxX,
    minZ,
    maxZ,
    areaSqM: Math.abs(twiceArea) * 0.5,
    cx: sumX / n,
    cz: sumZ / n,
  };
}

/** Fast ray-casting point-in-polygon check on interleaved XZ array. */
export function pointInPolygonXZ(x: number, z: number, polyXZ: Float32Array): boolean {
  const n = polyXZ.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyXZ[i * 2];
    const zi = polyXZ[i * 2 + 1];
    const xj = polyXZ[j * 2];
    const zj = polyXZ[j * 2 + 1];
    const intersects = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distToPolylineXZ(x: number, z: number, ptsXZ: Float32Array): number {
  const n = ptsXZ.length >> 1;
  let bestSq = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const ax = ptsXZ[i * 2];
    const az = ptsXZ[i * 2 + 1];
    const bx = ptsXZ[(i + 1) * 2];
    const bz = ptsXZ[(i + 1) * 2 + 1];
    const vx = bx - ax;
    const vz = bz - az;
    const lenSq = vx * vx + vz * vz;
    let t = lenSq > 1e-6 ? ((x - ax) * vx + (z - az) * vz) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = x - (ax + vx * t);
    const dz = z - (az + vz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

/**
 * Builds a fast world-space lookup index of buildings, plazas, green areas,
 * POIs, and named water features from the currently mounted near tiles.
 */
export function buildLabAreaIndex(
  tiles: ReadonlyArray<{ tileKey: string; tile: TileData }>,
  options?: {
    heights25d?: BuildingHeights25dDataset | null;
    use25D?: boolean;
  }
): LabAreaIndex {
  const polygons: LabAreaPolygon[] = [];
  const pois: LabAreaPoi[] = [];
  const waterLines: LabAreaWaterLine[] = [];
  const seenBuildingIds = new Set<string>();
  const seenPoiIds = new Set<string>();
  const heights25d = options?.use25D ? options.heights25d ?? null : null;

  for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
    const { tileKey, tile } = tiles[tIdx];
    const cx0 = tile.centerX;
    const cz0 = tile.centerZ;

    // Buildings
    for (let i = 0; i < tile.buildings.length; i++) {
      const b = tile.buildings[i];
      const isGoogleOb = b.source === 'google_ob';
      const uid = isGoogleOb ? `gob:${b.osmId}` : `b:${b.osmId}`;
      if (b.osmId !== 0 && seenBuildingIds.has(uid)) continue;
      const metrics = computePolygonMetrics(b.polyDm, cx0, cz0);
      if (!metrics) continue;
      if (b.osmId !== 0) seenBuildingIds.add(uid);
      const name = (b.name ?? '').trim();
      const styleInfo = formatBuildingStyleLabel(b.styleCode);
      const h25d = isGoogleOb ? null : lookupBuildingHeight25d(heights25d, tileKey, tile, i);
      const isBaked25d = b.heightSource === '2.5d';
      const use25d = options?.use25D !== false;
      const effectiveHeightM = h25d
        ? h25d.heightM
        : isBaked25d && !use25d && b.osmHeightDm !== undefined
        ? b.osmHeightDm * 0.1
        : b.heightDm > 0
        ? b.heightDm * 0.1
        : undefined;
      const effectiveFloors = h25d
        ? h25d.floors
        : isBaked25d && !use25d && b.osmFloors !== undefined
        ? b.osmFloors
        : b.floors > 0
        ? b.floors
        : undefined;
      const effectiveSource: '2.5d' | 'osm' = h25d
        ? '2.5d'
        : isBaked25d && use25d
        ? '2.5d'
        : 'osm';
      const origOsmHeightM = isGoogleOb
        ? undefined
        : b.osmHeightDm !== undefined && b.osmHeightDm > 0
        ? b.osmHeightDm * 0.1
        : b.heightDm > 0
        ? b.heightDm * 0.1
        : undefined;
      const origOsmFloors = isGoogleOb
        ? undefined
        : b.osmFloors !== undefined && b.osmFloors > 0
        ? b.osmFloors
        : b.floors > 0
        ? b.floors
        : undefined;

      polygons.push({
        id: `${uid}:${tileKey}:${i}`,
        osmId: b.osmId,
        tileKey,
        kind: 'building',
        name,
        hasName: name.length > 0,
        typeLabel: isGoogleOb ? 'Relleno Open Buildings' : styleInfo.label,
        accentColor: isGoogleOb ? '#fbbf24' : styleInfo.color,
        ...metrics,
        floors: effectiveFloors,
        heightM: effectiveHeightM,
        heightSource: isGoogleOb ? (b.heightSource === '2.5d' ? '2.5d' : undefined) : effectiveSource,
        source: b.source,
        obConfidence: b.obConfidence,
        osmHeightM: origOsmHeightM,
        osmFloors: origOsmFloors,
        baseY: Number.isFinite(b.baseYdm) ? b.baseYdm * 0.1 : undefined,
        address: b.address ? b.address.trim() : undefined,
        containedPois:
          Array.isArray(b.poisInside) && b.poisInside.length > 0
            ? b.poisInside.map((item) => ({
                name: item.name,
                typeLabel: formatPoiCategoryLabel(item.category).label,
                distanceM: 0,
              }))
            : undefined,
      });
    }

    // Plazas
    const plazas = tile.plazas ?? [];
    for (let i = 0; i < plazas.length; i++) {
      const p = plazas[i];
      const metrics = computePolygonMetrics(p.ptsDm, cx0, cz0);
      if (!metrics) continue;
      const name = (p.name ?? '').trim();
      polygons.push({
        id: `pl:${p.osmId}:${tileKey}:${i}`,
        osmId: p.osmId,
        tileKey,
        kind: 'plaza',
        name,
        hasName: name.length > 0,
        typeLabel: 'Plaza / espacio público',
        accentColor: '#14b8a6',
        ...metrics,
      });
    }

    // Green areas, pitches, forests, and named urban landuse blocks
    for (let i = 0; i < tile.green.length; i++) {
      const g = tile.green[i];
      const name = (g.name ?? '').trim();
      // Skip unnamed broad urban landuse polygons so empty ground doesn't highlight huge swathes
      if (g.kind === 3 && !name) continue;
      const metrics = computePolygonMetrics(g.ptsDm, cx0, cz0);
      if (!metrics) continue;
      const info = classifyGreenKind(g.kind, name);
      polygons.push({
        id: `g:${g.osmId}:${tileKey}:${i}`,
        osmId: g.osmId,
        tileKey,
        kind: info.areaKind,
        name,
        hasName: name.length > 0,
        typeLabel: info.label,
        accentColor: info.color,
        ...metrics,
      });
    }

    // Water polygons & named rivers/creeks
    for (let i = 0; i < tile.water.length; i++) {
      const w = tile.water[i];
      const name = (w.name ?? '').trim();
      if (!name) continue;
      if (w.isPolygon) {
        const metrics = computePolygonMetrics(w.ptsDm, cx0, cz0);
        if (!metrics) continue;
        polygons.push({
          id: `w:${w.osmId}:${tileKey}:${i}`,
          osmId: w.osmId,
          tileKey,
          kind: 'water',
          name,
          hasName: true,
          typeLabel: w.isRiver ? 'Río / quebrada' : 'Cuerpo de agua',
          accentColor: '#0ea5e9',
          ...metrics,
        });
      } else {
        const n = w.ptsDm.length >> 1;
        if (n < 2) continue;
        const ptsXZ = new Float32Array(n * 2);
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let j = 0; j < n; j++) {
          const x = cx0 + w.ptsDm[j * 2] * 0.1;
          const z = cz0 + w.ptsDm[j * 2 + 1] * 0.1;
          ptsXZ[j * 2] = x;
          ptsXZ[j * 2 + 1] = z;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        const halfWidthM = Math.max(4, Math.min(28, (w.widthDm > 0 ? w.widthDm * 0.1 : 6) * 0.5 + 3));
        waterLines.push({
          id: `wl:${w.osmId}:${tileKey}:${i}`,
          osmId: w.osmId,
          tileKey,
          name,
          isRiver: w.isRiver,
          ptsXZ,
          minX: minX - halfWidthM,
          maxX: maxX + halfWidthM,
          minZ: minZ - halfWidthM,
          maxZ: maxZ + halfWidthM,
          halfWidthM,
        });
      }
    }

    // POIs
    for (let i = 0; i < tile.pois.length; i++) {
      const p = tile.pois[i];
      const name = (p.name ?? '').trim();
      if (!name) continue;
      const uid = `p:${p.osmId}`;
      if (p.osmId !== 0 && seenPoiIds.has(uid)) continue;
      if (p.osmId !== 0) seenPoiIds.add(uid);
      const info = formatPoiCategoryLabel(p.category);
      pois.push({
        id: `${uid}:${tileKey}:${i}`,
        osmId: p.osmId,
        tileKey,
        name,
        category: p.category,
        typeLabel: info.label,
        accentColor: info.color,
        x: cx0 + p.xDm * 0.1,
        z: cz0 + p.zDm * 0.1,
        y: Number.isFinite(p.yDm) ? p.yDm * 0.1 : undefined,
      });
    }
  }

  return { polygons, pois, waterLines };
}

function findNearbyPois(
  x: number,
  z: number,
  pois: ReadonlyArray<LabAreaPoi>,
  maxRadiusM: number,
  limit = 4,
  excludeName?: string
): LabHoveredPoiSummary[] {
  const excludedLower = excludeName?.trim().toLowerCase() ?? '';
  const candidates: LabHoveredPoiSummary[] = [];
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    if (Math.abs(p.x - x) > maxRadiusM || Math.abs(p.z - z) > maxRadiusM) continue;
    const dist = Math.hypot(p.x - x, p.z - z);
    if (dist > maxRadiusM) continue;
    if (excludedLower && p.name.trim().toLowerCase() === excludedLower) continue;
    candidates.push({ name: p.name, typeLabel: p.typeLabel, distanceM: dist });
  }
  candidates.sort((a, b) => a.distanceM - b.distanceM);

  const unique: LabHoveredPoiSummary[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < candidates.length && unique.length < limit; i++) {
    const key = candidates[i].name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidates[i]);
  }
  return unique;
}

function excludeNamesFromNearby(
  nearby: LabHoveredPoiSummary[],
  contained: ReadonlyArray<LabHoveredPoiSummary>
): LabHoveredPoiSummary[] {
  if (contained.length === 0) return nearby;
  const blocked = new Set(contained.map((c) => c.name.trim().toLowerCase()));
  return nearby.filter((n) => !blocked.has(n.name.trim().toLowerCase()));
}

function buildPolygonSubtitle(poly: LabAreaPolygon): string {
  const parts: string[] = [poly.typeLabel];
  if (poly.kind === 'building') {
    if (poly.floors) parts.push(`${poly.floors} ${poly.floors === 1 ? 'piso' : 'pisos'}`);
    if (poly.heightM && poly.heightM >= 2) {
      parts.push(`${poly.heightSource === '2.5d' ? poly.heightM.toFixed(1) : Math.round(poly.heightM)} m`);
    }
  }
  parts.push(`Tile ${poly.tileKey}`);
  return parts.join(' · ');
}

function polygonMatchPriority(p: LabAreaPolygon): number {
  if (p.kind === 'building' && p.hasName) return 1;
  if (p.kind === 'building' && !p.hasName) return 3;
  if (p.kind === 'plaza' && p.hasName) return 4;
  if ((p.kind === 'pitch' || p.kind === 'park') && p.hasName) return 5;
  if (p.kind === 'water' && p.hasName) return 6;
  if (p.kind === 'landuse' && p.hasName) return 7;
  if (p.kind === 'forest' && p.hasName) return 8;
  if (p.kind === 'plaza') return 9;
  if (p.kind === 'pitch') return 10;
  if (p.kind === 'park') return 11;
  return 12;
}

/**
 * Finds the best matching building, plaza, green area, POI, or named water
 * feature beneath world coordinate (wx, wz).
 */
export function findHoveredLabArea(
  wx: number,
  wz: number,
  index: LabAreaIndex
): LabHoveredAreaInfo | null {
  let bestPoly: LabAreaPolygon | null = null;
  let bestPriority = Infinity;
  let bestArea = Infinity;

  for (let i = 0; i < index.polygons.length; i++) {
    const p = index.polygons[i];
    if (wx < p.minX || wx > p.maxX || wz < p.minZ || wz > p.maxZ) continue;
    const prio = polygonMatchPriority(p);
    if (prio > bestPriority) continue;
    if (prio === bestPriority && p.areaSqM >= bestArea) continue;
    if (!pointInPolygonXZ(wx, wz, p.polyXZ)) continue;
    bestPoly = p;
    bestPriority = prio;
    bestArea = p.areaSqM;
  }

  // Direct POI check within 16 m
  let closestPoi: LabAreaPoi | null = null;
  let closestPoiDist = 16;
  for (let i = 0; i < index.pois.length; i++) {
    const p = index.pois[i];
    if (Math.abs(p.x - wx) > closestPoiDist || Math.abs(p.z - wz) > closestPoiDist) continue;
    const d = Math.hypot(p.x - wx, p.z - wz);
    if (d < closestPoiDist) {
      closestPoiDist = d;
      closestPoi = p;
    }
  }

  // Named building ALWAYS wins over nearby POI (and lists contained + nearby POIs)
  if (bestPoly && bestPoly.kind === 'building' && bestPoly.hasName) {
    const contained = bestPoly.containedPois ?? [];
    const rawNearby = findNearbyPois(bestPoly.cx, bestPoly.cz, index.pois, 28, 3, bestPoly.name);
    return {
      id: bestPoly.id,
      osmId: bestPoly.osmId,
      tileKey: bestPoly.tileKey,
      kind: bestPoly.kind,
      title: bestPoly.name,
      subtitle: buildPolygonSubtitle(bestPoly),
      isUnnamed: false,
      accentColor: bestPoly.accentColor,
      floors: bestPoly.floors,
      heightM: bestPoly.heightM,
      heightSource: bestPoly.heightSource,
      source: bestPoly.source,
      obConfidence: bestPoly.obConfidence,
      osmHeightM: bestPoly.osmHeightM,
      osmFloors: bestPoly.osmFloors,
      centerX: bestPoly.cx,
      centerZ: bestPoly.cz,
      worldY:
        bestPoly.baseY !== undefined && bestPoly.heightM !== undefined
          ? bestPoly.baseY + bestPoly.heightM
          : bestPoly.baseY,
      outlineXZ: bestPoly.polyXZ,
      address: bestPoly.address,
      containedPois: contained,
      nearbyPois: excludeNamesFromNearby(rawNearby, contained),
    };
  }

  // POI inside an unnamed building or directly hovered in open ground
  if (closestPoi && (!bestPoly || bestPoly.kind === 'building' ? closestPoiDist <= 14 : closestPoiDist <= 16)) {
    const hostingBuilding = bestPoly && bestPoly.kind === 'building' ? bestPoly : null;
    const contained = hostingBuilding?.containedPois ?? [];
    const extraParts: string[] = [closestPoi.typeLabel];
    if (hostingBuilding?.floors) {
      extraParts.push(`${hostingBuilding.floors} ${hostingBuilding.floors === 1 ? 'piso' : 'pisos'}`);
    }
    extraParts.push(`Tile ${closestPoi.tileKey}`);
    const rawNearby = findNearbyPois(
      hostingBuilding?.cx ?? closestPoi.x,
      hostingBuilding?.cz ?? closestPoi.z,
      index.pois,
      30,
      3,
      closestPoi.name
    );
    return {
      id: hostingBuilding ? `${hostingBuilding.id}|${closestPoi.id}` : closestPoi.id,
      osmId: hostingBuilding?.osmId ?? closestPoi.osmId,
      tileKey: closestPoi.tileKey,
      kind: hostingBuilding ? 'building' : 'poi',
      title: closestPoi.name,
      subtitle: extraParts.join(' · '),
      isUnnamed: false,
      accentColor: closestPoi.accentColor,
      floors: hostingBuilding?.floors,
      heightM: hostingBuilding?.heightM,
      heightSource: hostingBuilding?.heightSource,
      source: hostingBuilding?.source,
      obConfidence: hostingBuilding?.obConfidence,
      osmHeightM: hostingBuilding?.osmHeightM,
      osmFloors: hostingBuilding?.osmFloors,
      centerX: hostingBuilding?.cx ?? closestPoi.x,
      centerZ: hostingBuilding?.cz ?? closestPoi.z,
      worldY:
        hostingBuilding && hostingBuilding.baseY !== undefined && hostingBuilding.heightM !== undefined
          ? hostingBuilding.baseY + hostingBuilding.heightM
          : closestPoi.y,
      outlineXZ: hostingBuilding?.polyXZ,
      pointRadiusM: hostingBuilding ? undefined : 6,
      address: hostingBuilding?.address,
      containedPois: contained,
      nearbyPois: excludeNamesFromNearby(rawNearby, contained),
    };
  }

  // Any matched polygon (unnamed building, named/unnamed plaza/park/pitch/water/landuse)
  if (bestPoly) {
    const contained = bestPoly.containedPois ?? [];
    const nearbyRadius = bestPoly.kind === 'building' ? 24 : 36;
    const rawNearby = findNearbyPois(bestPoly.cx, bestPoly.cz, index.pois, nearbyRadius, 3, bestPoly.name);
    return {
      id: bestPoly.id,
      osmId: bestPoly.osmId,
      tileKey: bestPoly.tileKey,
      kind: bestPoly.kind,
      title: bestPoly.hasName ? bestPoly.name : bestPoly.typeLabel,
      subtitle: bestPoly.hasName
        ? buildPolygonSubtitle(bestPoly)
        : [
            bestPoly.source === 'google_ob'
              ? 'Relleno Open Buildings'
              : bestPoly.kind === 'building'
              ? 'Sin nombre en el mapa'
              : 'Área sin nombre',
            ...(bestPoly.floors ? [`${bestPoly.floors} ${bestPoly.floors === 1 ? 'piso' : 'pisos'}`] : []),
            ...(bestPoly.heightM && bestPoly.heightM >= 2
              ? [`${bestPoly.heightSource === '2.5d' ? bestPoly.heightM.toFixed(1) : Math.round(bestPoly.heightM)} m`]
              : []),
            `Tile ${bestPoly.tileKey}`,
          ].join(' · '),
      isUnnamed: !bestPoly.hasName,
      accentColor: bestPoly.accentColor,
      floors: bestPoly.floors,
      heightM: bestPoly.heightM,
      heightSource: bestPoly.heightSource,
      source: bestPoly.source,
      obConfidence: bestPoly.obConfidence,
      osmHeightM: bestPoly.osmHeightM,
      osmFloors: bestPoly.osmFloors,
      centerX: bestPoly.cx,
      centerZ: bestPoly.cz,
      worldY:
        bestPoly.baseY !== undefined && bestPoly.heightM !== undefined
          ? bestPoly.baseY + bestPoly.heightM
          : bestPoly.baseY,
      outlineXZ: bestPoly.polyXZ,
      address: bestPoly.address,
      containedPois: contained,
      nearbyPois: excludeNamesFromNearby(rawNearby, contained),
    };
  }

  // Named river/creek line fallback
  let bestWater: LabAreaWaterLine | null = null;
  let bestWaterDist = Infinity;
  for (let i = 0; i < index.waterLines.length; i++) {
    const w = index.waterLines[i];
    if (wx < w.minX || wx > w.maxX || wz < w.minZ || wz > w.maxZ) continue;
    const d = distToPolylineXZ(wx, wz, w.ptsXZ);
    if (d <= w.halfWidthM && d < bestWaterDist) {
      bestWaterDist = d;
      bestWater = w;
    }
  }
  if (bestWater) {
    return {
      id: bestWater.id,
      osmId: bestWater.osmId,
      tileKey: bestWater.tileKey,
      kind: 'water',
      title: bestWater.name,
      subtitle: `${bestWater.isRiver ? 'Río / quebrada' : 'Corriente de agua'} · Tile ${bestWater.tileKey}`,
      isUnnamed: false,
      accentColor: '#0ea5e9',
      centerX: wx,
      centerZ: wz,
      pointRadiusM: bestWater.halfWidthM,
      containedPois: [],
      nearbyPois: [],
    };
  }

  return null;
}
