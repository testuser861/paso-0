import regionsJson from '../../docs/aburra/regions.json';

export type MapId = 'caldas' | 'aburra';

export const ABURRA_ENGINE_READY = true;

export const ABURRA_CREDITS = [
  '© colaboradores de OpenStreetMap (ODbL)',
  'Relieve: Terrarium / AWS Open Data',
] as const;

export const ABURRA_VALLEY_ORIGIN = {
  lat: 6.2175,
  lng: -75.59,
} as const;

export const ABURRA_CALDAS_SPAWN = {
  lat: 6.09185,
  lng: -75.63567,
  headingRad: -Math.PI / 2,
} as const;

export const ABURRA_GLOBAL_RECT = {
  minLat: 6.055,
  maxLat: 6.38,
  minLng: -75.68,
  maxLng: -75.5,
} as const;

export interface AburraRegionRecord {
  id: string;
  nombre: string;
  buscar: string[];
  dentroDe: string | null;
  horneada: { fecha: string; tiles: number; adminLevel: number } | null;
  integrada: { fecha: string } | null;
  teletransporte: { lat: number; lng: number } | null;
  notas: string;
}

export const ABURRA_REGIONS: ReadonlyArray<AburraRegionRecord> = (
  regionsJson as { regiones: AburraRegionRecord[] }
).regiones;

export function getIntegratedAburraRegions(): AburraRegionRecord[] {
  return ABURRA_REGIONS.filter((r) => r.integrada !== null);
}

export function getIntegratedAburraRegionNames(): string[] {
  return getIntegratedAburraRegions().map((r) => r.nombre);
}

export function getAburraRegionTeleports(): Array<{
  id: string;
  nombre: string;
  lat: number;
  lng: number;
}> {
  return ABURRA_REGIONS.filter(
    (r): r is AburraRegionRecord & { teletransporte: { lat: number; lng: number } } =>
      r.integrada !== null && r.teletransporte !== null
  ).map((r) => ({
    id: r.id,
    nombre: r.nombre,
    lat: r.teletransporte.lat,
    lng: r.teletransporte.lng,
  }));
}

export interface AburraTunnelDepressedTeleport {
  id: string;
  nombre: string;
  tipo: 'tunel' | 'deprimido' | 'soterrado';
  lat: number;
  lng: number;
}

const ABURRA_TUNNEL_DEPRESSED_TELEPORTS: ReadonlyArray<AburraTunnelDepressedTeleport> = [
  { id: 'tp_bulerias', nombre: 'Deprimido · Rotonda Bulerías (Av. 33)', tipo: 'deprimido', lat: 6.239244, lng: -75.590433 },
  { id: 'tp_oriental', nombre: 'Túnel · Avenida Oriental', tipo: 'tunel', lat: 6.256973, lng: -75.567047 },
  { id: 'tp_oriente', nombre: 'Túnel · Conexión Aburrá - Oriente', tipo: 'tunel', lat: 6.221735, lng: -75.555734 },
  { id: 'tp_parques_rio', nombre: 'Soterrado · Parques del Río', tipo: 'soterrado', lat: 6.244146, lng: -75.579366 },
  { id: 'tp_calle67', nombre: 'Túnel · Calle 67 (Barranquilla)', tipo: 'tunel', lat: 6.265575, lng: -75.575026 },
  { id: 'tp_transv_inf', nombre: 'Túnel · Transversal Inferior', tipo: 'tunel', lat: 6.200423, lng: -75.564479 },
  { id: 'tp_calle42c', nombre: 'Túnel · Calle 42C', tipo: 'tunel', lat: 6.245007, lng: -75.579931 },
  { id: 'tp_calle49a', nombre: 'Túnel · Calle 49A', tipo: 'tunel', lat: 6.253976, lng: -75.579599 },
  { id: 'tp_occidente', nombre: 'Soterrado · Túnel de Occidente', tipo: 'soterrado', lat: 6.301131, lng: -75.659201 },
  { id: 'tp_cra22a', nombre: 'Deprimido · Carrera 22A', tipo: 'deprimido', lat: 6.291811, lng: -75.538132 },
  { id: 'tp_17_35', nombre: 'Rampas/Túnel · Nivel 0 (Laureles)', tipo: 'tunel', lat: 6.218319, lng: -75.600531 },
];

export function getAburraTunnelDepressedTeleports(): AburraTunnelDepressedTeleport[] {
  return ABURRA_TUNNEL_DEPRESSED_TELEPORTS.map((t) => ({ ...t }));
}

export interface MapCatalogEntry {
  id: MapId;
  name: string;
  subtitle: string;
  description: string;
}

export const MAP_CATALOG: ReadonlyArray<MapCatalogEntry> = [
  {
    id: 'caldas',
    name: 'Caldas clásico',
    subtitle: 'Escala Urbana 1:1 · Disponible',
    description: 'Parque Principal, calles reales, glorietas y río de Caldas, Antioquia.',
  },
  {
    id: 'aburra',
    name: 'Valle de Aburrá 1:1',
    subtitle: 'Mapa regional por streaming',
    description: 'Crecimiento por regiones desde Caldas hasta Bello a escala real 1:1.',
  },
];

export interface AburraManifestRegionSummary {
  id: string;
  nombre: string;
}

export interface AburraManifestSummary {
  regions: ReadonlyArray<AburraManifestRegionSummary>;
}

export function getMapDisplayName(mapId: MapId): string {
  return mapId === 'aburra' ? 'Valle de Aburrá 1:1' : 'Caldas clásico';
}

export function isAburraSelectable(
  engineReady: boolean,
  manifest: AburraManifestSummary | null | undefined
): boolean {
  return Boolean(engineReady && manifest && manifest.regions.length > 0);
}

export function getAburraCardStatusText(
  engineReady: boolean,
  manifest: AburraManifestSummary | null | undefined,
  integratedNames?: ReadonlyArray<string>
): string {
  if (!isAburraSelectable(engineReady, manifest)) {
    return 'En construcción';
  }
  const names =
    integratedNames && integratedNames.length > 0
      ? integratedNames
      : manifest!.regions.map((r) => r.nombre);
  return `Disponible: ${names.join(', ')}`;
}

export async function fetchAburraManifestSummary(): Promise<AburraManifestSummary | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch('/maps/aburra/manifest.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AburraManifestSummary>;
    if (!data || !Array.isArray(data.regions)) return null;
    return {
      regions: data.regions.filter(
        (r): r is AburraManifestRegionSummary =>
          Boolean(r) && typeof r.id === 'string' && typeof r.nombre === 'string'
      ),
    };
  } catch {
    return null;
  }
}
