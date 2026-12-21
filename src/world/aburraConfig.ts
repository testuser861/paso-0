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
