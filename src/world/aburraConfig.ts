export type MapId = 'caldas' | 'aburra';

export const ABURRA_ENGINE_READY = false;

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
