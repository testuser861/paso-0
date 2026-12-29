import type { LocalMapSearchItem } from './labLocalMap';

export type LandmarkGroupId =
  | 'churches'
  | 'malls'
  | 'parks'
  | 'buildings'
  | 'stadiums'
  | 'courts';

export interface LandmarkGroupMeta {
  id: LandmarkGroupId;
  label: string;
  shortLabel: string;
  color: string;
  description: string;
}

export const LANDMARK_GROUPS: ReadonlyArray<LandmarkGroupMeta> = [
  {
    id: 'churches',
    label: 'Iglesias y templos',
    shortLabel: 'Iglesias',
    color: '#c084fc',
    description: 'Catedrales, basílicas, parroquias, capillas y santuarios',
  },
  {
    id: 'malls',
    label: 'Centros comerciales',
    shortLabel: 'C. comerciales',
    color: '#f59e0b',
    description: 'Centros comerciales, malls y pasajes principales',
  },
  {
    id: 'parks',
    label: 'Parques y plazas',
    shortLabel: 'Parques',
    color: '#34d399',
    description: 'Parques emblemáticos, plazas, plazoletas, cerros y miradores',
  },
  {
    id: 'buildings',
    label: 'Edificios importantes',
    shortLabel: 'Edificios',
    color: '#38bdf8',
    description: 'Torres icónicas, museos, teatros, alcaldías, universidades, hospitales y estaciones',
  },
  {
    id: 'stadiums',
    label: 'Estadios y coliseos',
    shortLabel: 'Estadios',
    color: '#fb7185',
    description: 'Estadios, coliseos, velódromos, unidades y centros deportivos',
  },
  {
    id: 'courts',
    label: 'Canchas deportivas',
    shortLabel: 'Canchas',
    color: '#a3e635',
    description: 'Canchas, placas polideportivas y escenarios barriales',
  },
];

export const LANDMARK_GROUP_BY_ID: Record<LandmarkGroupId, LandmarkGroupMeta> = Object.fromEntries(
  LANDMARK_GROUPS.map((g) => [g.id, g])
) as Record<LandmarkGroupId, LandmarkGroupMeta>;

export interface IndexedLandmarkItem {
  id: string;
  osmId: number;
  name: string;
  normalizedName: string;
  groupId: LandmarkGroupId;
  groupLabel: string;
  typeLabel: string;
  accentColor: string;
  tileKey: string;
  wx: number;
  wz: number;
  floors?: number;
  heightM?: number;
  heightSource?: '2.5d' | 'osm';
  subtitle: string;
  importanceScore: number;
  isIconic: boolean;
}

export interface LandmarksIndex {
  items: IndexedLandmarkItem[];
  byGroup: Record<LandmarkGroupId, IndexedLandmarkItem[]>;
  counts: Record<LandmarkGroupId, number>;
  total: number;
}

const DEDUPE_DISTANCE_M_BY_GROUP: Record<LandmarkGroupId, number> = {
  churches: 300,
  malls: 350,
  parks: 1600,
  buildings: 280,
  stadiums: 450,
  courts: 220,
};

const ICONIC_REGEX =
  /\b(catedral|bas[ií]lica|metropolitana|santuario|coltejer|camacol|alpujarra|gobernaci[oó]n|museo de antioquia|plaza botero|pies descalzos|pueblito paisa|nutibara|volador|explora|bot[aá]nico|planetario|parque norte|aeroparque|atanasio|polideportivo sur|ditaires|tulio ospina|cincuentenario|santaf[eé]|santa fe|oviedo|el tesoro|mayorca|viva envigado|arkadia|premium plaza|san diego|puerta del norte|los molinos|unicentro|la central|florida parque|monterrey|eafit|udea|universidad de antioquia|bolivariana|upb|san vicente|pablo tob[oó]n|las vegas|somer|berr[ií]o|cisneros|plaza botero|lleras|provenza|la frontera|parque de envigado|parque de sabaneta|parque de bello|parque de itag[uü][ií]|parque de caldas|parque de la estrella|parque de copacabana|parque de girardota|parque de barbosa|parque principal|santa mar[ií]a de los [aá]ngeles|mar[ií]a auxiliadora|candelaria|san jos[eé]|veracruz|teatro metropolitano|pablo tob[oó]n uribe|orquideorama|comfama|comfenalco)\b/i;

const GENERIC_EXACT_NAMES = new Set([
  'iglesia',
  'iglesia catolica',
  'igleasia catolica',
  'iglesia cristiana',
  'iglesia evangelica',
  'iglesia pentecostal',
  'iglesia bautista',
  'iglesia adventista',
  'parroquia',
  'capilla',
  'templo',
  'parque',
  'park',
  'plaza',
  'plazoleta',
  'playground',
  'parque infantil',
  'zona verde',
  'jardin',
  'mirador',
  'cancha',
  'cancha sintetica',
  'cancha de futbol',
  'cancha polideportiva',
  'placa deportiva',
  'placa polideportiva',
  'estadio',
  'coliseo',
  'polideportivo',
  'centro comercial',
  'mall',
  'edificio',
  'torre',
  'high rise building',
  'building',
  'urbanizacion',
  'conjunto residencial',
  'unidad residencial',
  'cami',
  'sede',
  'oficina',
  'quebrada',
  'rio',
]);

const NOISE_NAME_REGEX =
  /^(?:high rise|edificio residencial|urbanizaci[oó]n|unidad residencia(?:l)?|conjunto residencial|condominio|reserva del|finca |casa de |casa cural |apartamentos|apto |lote |parqueadero|droguer[ií]a|farmacia|cruz verde|bancolombia|davivienda|bbva|banco |d1 |ara |justo|oxxo|tiendas |panader[ií]a|peluquer[ií]a|barber[ií]a|restaurante|pizza(?:s)? |caf[eé] |empanadas |supermercado|registradur[ií]a|notar[ií]a|juzgado|cai |estaci[oó]n de servicio|terpel|primax|shell|esso|bodega |tr[aá]nsito y transporte|brisas del )/i;

const RESIDENTIAL_TOWER_SUFFIX_REGEX =
  /\b(?:torre\s*\d+|bloque\s*\d+|etapa\s*\d+|int(?:erior)?\s*\d+|apartahotel|residencial|residencia|vivienda|condominio|urbanizacion)\b/i;

const BUILDING_CIVIC_TYPES = new Set([
  'Alcaldía / sede pública',
  'Museo',
  'Teatro',
  'Biblioteca',
  'Centro cultural',
  'Obra / monumento',
  'Monumento',
  'Monumento / memorial',
  'Atracción turística',
  'Estación de Metro',
  'Centro de eventos',
  'Universidad',
  'Hospital',
  'Edificación colonial',
  'Planetarium',
  'Zoológico / bioparque',
  'Exhibition centre',
  'Castle',
]);

export function normalizeLandmarkText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isGenericOrNoiseName(rawName: string, normalized: string): boolean {
  if (normalized.length < 4) return true;
  if (/^\d+\s*[a-z]?$/i.test(rawName.trim())) return true;
  if (GENERIC_EXACT_NAMES.has(normalized)) return true;
  if (NOISE_NAME_REGEX.test(rawName.trim())) return true;
  return false;
}

/** Classifies a catalog item into one of the 6 landmark/church groups, or null if not notable. */
export function classifyLandmarkGroup(item: LocalMapSearchItem): LandmarkGroupId | null {
  const rawName = (item.name ?? '').trim();
  const norm = normalizeLandmarkText(rawName);
  if (isGenericOrNoiseName(rawName, norm)) return null;

  const t = item.typeLabel ?? '';
  const nameLower = norm;
  const isIconic = ICONIC_REGEX.test(rawName);

  // Skip rivers, creeks, water bodies, generic landuse zones, commercial shops/food
  if (item.kind === 'water' || item.kind === 'landuse' || item.kind === 'forest') {
    if (
      item.kind === 'forest' &&
      /\b(cerro|parque|reserva|mirador|arvi|botanico|volador|nutibara|pan de azucar)\b/.test(
        nameLower
      )
    ) {
      return 'parks';
    }
    return null;
  }

  // 1. Churches & temples (highest priority for religious buildings & POIs)
  const isReligiousType = t === 'Templo / iglesia' || t === 'Iglesia / templo' || t === 'Religion';
  const isNonReligiousType =
    t === 'Restaurante' ||
    t === 'Café' ||
    t === 'Comida rápida' ||
    t === 'Bar' ||
    t === 'Bar / pub' ||
    t === 'Panadería' ||
    t === 'Heladería' ||
    t === 'Hotel' ||
    t === 'Hostal' ||
    t === 'Droguería / farmacia' ||
    t === 'Tienda' ||
    t === 'Supermercado' ||
    t === 'Banco' ||
    t === 'Parqueadero' ||
    t === 'Ruins' ||
    t === 'Estación de servicio' ||
    t === 'Peluquería / barbería';
  if (
    isReligiousType ||
    (!isNonReligiousType &&
      /\b(catedral|basilica|parroquia|iglesia|capilla|santuario|templo|ermita|convento|monasterio)\b/.test(
        nameLower
      ))
  ) {
    // Skip auxiliary parish offices/houses/streets/ruins that just mention a church
    if (/\b(casa cural|despacho|salon|parqueadero|finca|barrio|estacion|la catedral)\b/.test(nameLower)) {
      if (!isReligiousType) return null;
      if (/\bcasa cural|despacho|parqueadero\b/.test(nameLower)) return null;
    }
    if (
      (item.kind === 'park' || item.kind === 'plaza') &&
      !/\b(catedral|basilica|santuario|capilla|iglesia)\b/.test(nameLower)
    ) {
      return 'parks';
    }
    return 'churches';
  }

  // 2. Shopping malls (actual mall buildings/entries, never shops inside malls)
  if (
    t === 'Centro comercial' ||
    t === 'Plazoleta de comidas' ||
    (/\b(centro comercial|mall|pasaje comercial|cc )\b/.test(nameLower) &&
      !t.includes('Droguería') &&
      !t.includes('Banco') &&
      !t.includes('Restaurante') &&
      !t.includes('Café') &&
      !t.includes('Parqueadero') &&
      !t.includes('Ropa') &&
      !t.includes('Tienda') &&
      !t.includes('Supermercado') &&
      !t.includes('Hotel') &&
      !t.includes('Comida') &&
      !t.includes('Heladería') &&
      !t.includes('Peluquería') &&
      !t.includes('Gimnasio') &&
      !t.includes('Cine'))
  ) {
    if (RESIDENTIAL_TOWER_SUFFIX_REGEX.test(nameLower) && !nameLower.includes('centro comercial')) {
      return null;
    }
    return 'malls';
  }

  // 3. Stadiums, coliseums & major sports complexes
  if (
    t === 'Estadio' ||
    t === 'Coliseo / escenario deportivo' ||
    (/\b(estadio|coliseo|velodromo|unidad deportiva|polideportivo|diamante de beisbol|pista de bmx|patinodromo|complejo acuatico)\b/.test(
      nameLower
    ) &&
      !RESIDENTIAL_TOWER_SUFFIX_REGEX.test(nameLower) &&
      (item.kind !== 'building' ||
        /^(estadio|coliseo|velodromo|unidad deportiva|polideportivo|diamante|pista|patinodromo|complejo)\b/.test(
          nameLower
        )))
  ) {
    if (/\bplaca (?:deportiva|polideportiva|auxiliar)\b/.test(nameLower)) {
      return 'courts';
    }
    if (t === 'Coliseo / escenario deportivo' && /\bplaca\b/.test(nameLower)) {
      return 'courts';
    }
    return 'stadiums';
  }

  // 4. Sports courts & pitches
  if (
    t === 'Cancha / espacio deportivo' ||
    t === 'Prado / zona deportiva' ||
    t === 'Centro deportivo' ||
    item.kind === 'pitch' ||
    /\b(cancha|placa deportiva|placa polideportiva|sintetica|futbol|baloncesto|microfutbol|voleibol|tenis)\b/.test(
      nameLower
    )
  ) {
    if (/\b(tienda|almacen|restaurante|bar|hotel|colegio|escuela)\b/.test(nameLower)) return null;
    return 'courts';
  }

  // 5. Notable parks, plazas, squares, hills & viewpoints
  if (
    item.kind === 'park' ||
    item.kind === 'plaza' ||
    t === 'Parque / zona verde' ||
    t === 'Park' ||
    t === 'Plaza / espacio público' ||
    t === 'Mirador' ||
    t === 'Garden' ||
    t === 'Zoológico / bioparque' ||
    t === 'Planetarium' ||
    t === 'Parque acuático'
  ) {
    if (t === 'Playground' && !isIconic) return null;
    if (/\b(mall|centro comercial)\b/.test(nameLower)) return 'malls';
    if (/\b(estadio|coliseo|polideportivo|unidad deportiva)\b/.test(nameLower)) return 'stadiums';
    if (/\b(cancha)\b/.test(nameLower)) return 'courts';
    return 'parks';
  }

  // 6. Important / iconic buildings (civic, cultural, monuments, universities, major hospitals, metro stations, skyscrapers)
  if (BUILDING_CIVIC_TYPES.has(t)) {
    if (t === 'Centro de eventos' && !isIconic) return null;
    if (t === 'Monumento' && /\bfinca|casa grande\b/.test(nameLower)) return null;
    if (t === 'Obra / monumento' && nameLower.length < 6 && !isIconic) return null;
    if (t === 'Alcaldía / sede pública' && /\bcasa de \b|\bregistraduria\b|\bjuzgado\b/i.test(rawName)) {
      return null;
    }
    return 'buildings';
  }

  // Tall notable towers / skyscrapers (exclude apartment blocks & generic numbered towers)
  if (
    item.kind === 'building' &&
    (item.heightM ?? 0) >= 48 &&
    !RESIDENTIAL_TOWER_SUFFIX_REGEX.test(nameLower) &&
    t !== 'Relleno Open Buildings' &&
    (isIconic ||
      /\b(edificio|torre|centro empresarial|centro ejecutivo|world trade|banco|bancolombia|suramericana|sura|epm|empresarial|corporativo|clinica|hospital|hotel|universidad|teatro|museo|biblioteca)\b/.test(
        nameLower
      ))
  ) {
    return 'buildings';
  }

  // Famous landmarks even if tagged with a generic building type
  if (
    isIconic &&
    item.kind !== 'poi' &&
    !RESIDENTIAL_TOWER_SUFFIX_REGEX.test(nameLower) &&
    t !== 'Relleno Open Buildings' &&
    (t === 'Edificio moderno' || t === 'Edificación (ladrillo)' || t === 'Edificación colonial')
  ) {
    return 'buildings';
  }

  return null;
}

function computeImportanceScore(item: LocalMapSearchItem, groupId: LandmarkGroupId): number {
  let score = 0;
  const rawName = item.name ?? '';
  const t = item.typeLabel ?? '';

  if (ICONIC_REGEX.test(rawName)) score += 120;

  if (groupId === 'churches') {
    if (/\bcatedral\b/i.test(rawName)) score += 160;
    else if (/\bbas[ií]lica\b/i.test(rawName)) score += 140;
    else if (/\bsantuario\b/i.test(rawName)) score += 100;
    else if (/\bparroquia\b/i.test(rawName)) score += 55;
    else if (/\biglesia\b/i.test(rawName)) score += 45;
    else if (/\bcapilla\b/i.test(rawName)) score += 30;
  } else if (groupId === 'malls') {
    if (/^centro comercial\b/i.test(rawName) || /\bcentro comercial\b/i.test(rawName)) score += 60;
    else if (/\bmall\b/i.test(rawName)) score += 35;
  } else if (groupId === 'stadiums') {
    if (/\bestadio\b/i.test(rawName)) score += 90;
    else if (/\bcoliseo\b/i.test(rawName)) score += 65;
    else if (/\bunidad deportiva|polideportivo\b/i.test(rawName)) score += 55;
  } else if (groupId === 'buildings') {
    if (t === 'Museo' || t === 'Teatro' || t === 'Alcaldía / sede pública') score += 70;
    if (t === 'Estación de Metro' || t === 'Universidad' || t === 'Hospital') score += 65;
    if (t === 'Biblioteca' || t === 'Edificación colonial' || t === 'Zoológico / bioparque' || t === 'Planetarium') {
      score += 60;
    }
    if (t === 'Centro cultural' || t === 'Monumento' || t === 'Atracción turística') score += 45;
  } else if (groupId === 'parks') {
    if (/\bparque principal|plaza mayor|parque explora|jardin botanico|parque norte|cerro\b/i.test(normalizeLandmarkText(rawName))) {
      score += 80;
    } else if (t === 'Plaza / espacio público' || t === 'Mirador') {
      score += 45;
    } else if (t === 'Parque / zona verde' || t === 'Park') {
      score += 30;
    }
  }

  // Prefer building footprints & real 2.5D height data (richer for 3D modeling!)
  if (item.kind === 'building') score += 20;
  else if (item.kind === 'plaza' || item.kind === 'park' || item.kind === 'pitch') score += 10;

  if (item.heightM && item.heightM > 0) {
    score += Math.min(80, Math.round(item.heightM * 0.9));
  }
  if (item.floors && item.floors > 0) {
    score += Math.min(25, item.floors);
  }
  if (item.heightSource === '2.5d') score += 8;

  return score;
}

/**
 * Builds a clean, deduplicated, importance-ranked index of landmarks & churches
 * from the offline Valle de Aburrá search catalog.
 */
export function buildLandmarksIndex(items: ReadonlyArray<LocalMapSearchItem>): LandmarksIndex {
  const byGroup: Record<LandmarkGroupId, IndexedLandmarkItem[]> = {
    churches: [],
    malls: [],
    parks: [],
    buildings: [],
    stadiums: [],
    courts: [],
  };

  // Dedupe bucket per (groupId, normalizedName) merging entries within DEDUPE_DISTANCE_M
  const buckets = new Map<string, IndexedLandmarkItem[]>();

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    const groupId = classifyLandmarkGroup(raw);
    if (!groupId) continue;

    const normalizedName = normalizeLandmarkText(raw.name);
    const meta = LANDMARK_GROUP_BY_ID[groupId];
    const score = computeImportanceScore(raw, groupId);
    const isIconic = ICONIC_REGEX.test(raw.name);

    const parts: string[] = [raw.typeLabel];
    if (raw.floors) parts.push(`${raw.floors}p`);
    if (raw.heightM !== undefined && raw.heightM >= 2) {
      parts.push(`${raw.heightSource === '2.5d' ? raw.heightM.toFixed(1) : Math.round(raw.heightM)} m`);
    }
    if (raw.tileKey) parts.push(`Tile ${raw.tileKey}`);

    const candidate: IndexedLandmarkItem = {
      id: `lm_${groupId}_${raw.osmId}_${raw.tileKey}_${i}`,
      osmId: raw.osmId,
      name: raw.name.trim(),
      normalizedName,
      groupId,
      groupLabel: meta.label,
      typeLabel: raw.typeLabel,
      accentColor: meta.color,
      tileKey: raw.tileKey,
      wx: raw.wx,
      wz: raw.wz,
      floors: raw.floors,
      heightM: raw.heightM,
      heightSource: raw.heightSource,
      subtitle: parts.join(' · '),
      importanceScore: score,
      isIconic,
    };

    const dedupeKey = normalizedName.replace(/\b(de|del|la|el|los|las|y)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const bucketKey = `${groupId}|${dedupeKey || normalizedName}`;
    const maxDist = DEDUPE_DISTANCE_M_BY_GROUP[groupId];
    const existingList = buckets.get(bucketKey);
    if (!existingList) {
      buckets.set(bucketKey, [candidate]);
      continue;
    }

    let merged = false;
    for (let j = 0; j < existingList.length; j++) {
      const prev = existingList[j];
      const dx = candidate.wx - prev.wx;
      const dz = candidate.wz - prev.wz;
      if (dx * dx + dz * dz <= maxDist * maxDist) {
        // Keep the richer entry (higher score / building height)
        if (candidate.importanceScore > prev.importanceScore) {
          existingList[j] = candidate;
        } else if (prev.heightM === undefined && candidate.heightM !== undefined) {
          existingList[j] = {
            ...prev,
            heightM: candidate.heightM,
            floors: prev.floors ?? candidate.floors,
            heightSource: candidate.heightSource,
            subtitle: candidate.subtitle,
          };
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      existingList.push(candidate);
    }
  }

  const allItems: IndexedLandmarkItem[] = [];
  for (const list of buckets.values()) {
    for (const item of list) {
      byGroup[item.groupId].push(item);
      allItems.push(item);
    }
  }

  const compare = (a: IndexedLandmarkItem, b: IndexedLandmarkItem) => {
    if (b.importanceScore !== a.importanceScore) return b.importanceScore - a.importanceScore;
    return a.name.localeCompare(b.name, 'es');
  };

  const counts: Record<LandmarkGroupId, number> = {
    churches: 0,
    malls: 0,
    parks: 0,
    buildings: 0,
    stadiums: 0,
    courts: 0,
  };

  for (const meta of LANDMARK_GROUPS) {
    byGroup[meta.id].sort(compare);
    counts[meta.id] = byGroup[meta.id].length;
  }
  allItems.sort(compare);

  return {
    items: allItems,
    byGroup,
    counts,
    total: allItems.length,
  };
}

/** Filters an indexed landmark catalog by group and optional accent-insensitive query. */
export function filterLandmarks(
  index: LandmarksIndex,
  groupId: LandmarkGroupId | 'all',
  query: string,
  limit = 150
): IndexedLandmarkItem[] {
  const source = groupId === 'all' ? index.items : index.byGroup[groupId];
  const normQ = normalizeLandmarkText(query);
  if (!normQ) {
    return source.slice(0, limit);
  }
  const tokens = normQ.split(' ').filter(Boolean);
  const out: IndexedLandmarkItem[] = [];
  for (let i = 0; i < source.length; i++) {
    const it = source[i];
    const haystack = `${it.normalizedName} ${normalizeLandmarkText(it.typeLabel)} ${it.tileKey.toLowerCase()}`;
    let ok = true;
    for (let t = 0; t < tokens.length; t++) {
      if (!haystack.includes(tokens[t])) {
        ok = false;
        break;
      }
    }
    if (ok) {
      out.push(it);
      if (out.length >= limit) break;
    }
  }
  return out;
}
