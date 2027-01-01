import {
  decodeGraphBytes,
  decodeTileBytes,
  parseAburraManifest,
} from './streaming/aburraReaders';
import { createPackAwareFetchBytes } from './streaming/mapPacks';
import {
  generateProceduralTileData,
  isInsideExtendedMapRect,
  isOuterMountainRingTile,
  MOUNTAIN_RING_TILES,
  synthesizeTileHeightGrid,
} from './streaming/proceduralTileGenerator';
import type { AburraManifest, DecodedGraphBin, TileData } from './streaming/types';
import { ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from './aburraConfig';

export const VALLE_METERS_PER_DEG_LAT = 110574;

/** Road segments grouped by roadClass (0..5) as packed [x0, z0, x1, z1, ...]. */
export type GraphRoadBuckets = [
  Float32Array,
  Float32Array,
  Float32Array,
  Float32Array,
  Float32Array,
  Float32Array,
];

export interface ValleOverviewData {
  manifest: AburraManifest;
  graph: DecodedGraphBin | null;
  roadBuckets: GraphRoadBuckets | null;
  /** Bounds in local Valle meters (x East, z South). */
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  metersPerDegLng: number;
}

export interface ZoneLabelPoint {
  text: string;
  x: number;
  z: number;
  kind: 'region' | 'barrio' | 'municipality' | 'metro' | 'plaza';
  priority: number;
  integrated?: boolean;
}

const DEFAULT_MAX_TILE_CACHE = 180;
const BASE_URL = '/maps/aburra';

let overviewPromise: Promise<ValleOverviewData | null> | null = null;
let cachedOverview: ValleOverviewData | null = null;

const rawFetchBytes = async (url: string, signal?: AbortSignal): Promise<Uint8Array> => {
  const res = await fetch(url, { signal, cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return new Uint8Array(await res.arrayBuffer());
};

const packFetchBytes = createPackAwareFetchBytes(rawFetchBytes, {
  maxCacheBytes: 48 * 1024 * 1024,
});

const tileCache = new Map<string, TileData>();
const inFlightTiles = new Map<string, Promise<TileData | null>>();

export function valleLatLngToXZ(
  lat: number,
  lng: number,
  origin: { lat: number; lng: number } = ABURRA_VALLEY_ORIGIN
): { x: number; z: number } {
  const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return {
    x: (lng - origin.lng) * mPerDegLng,
    z: -(lat - origin.lat) * VALLE_METERS_PER_DEG_LAT,
  };
}

export function valleXZToLatLng(
  x: number,
  z: number,
  origin: { lat: number; lng: number } = ABURRA_VALLEY_ORIGIN
): { lat: number; lng: number } {
  const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return {
    lat: origin.lat - z / VALLE_METERS_PER_DEG_LAT,
    lng: origin.lng + x / mPerDegLng,
  };
}

/**
 * Extracts unique undirected road edges from the global CSR graph into flat
 * Float32Array buckets by roadClass (0 trunk .. 5 pedestrian) for fast Canvas2D rendering.
 */
export function buildGraphRoadBuckets(graph: DecodedGraphBin): GraphRoadBuckets {
  const counts = [0, 0, 0, 0, 0, 0];
  const n = graph.nodeCount;
  const offsets = graph.offsets;
  const neighbors = graph.neighbors;
  const roadClass = graph.roadClass;

  for (let u = 0; u < n; u++) {
    const start = offsets[u];
    const end = offsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (v <= u) continue; // deduplicate undirected edges
      const rc = roadClass[e];
      if (rc >= 0 && rc <= 5) counts[rc]++;
    }
  }

  const buckets: GraphRoadBuckets = [
    new Float32Array(counts[0] * 4),
    new Float32Array(counts[1] * 4),
    new Float32Array(counts[2] * 4),
    new Float32Array(counts[3] * 4),
    new Float32Array(counts[4] * 4),
    new Float32Array(counts[5] * 4),
  ];
  const cursors = [0, 0, 0, 0, 0, 0];
  const xs = graph.x;
  const zs = graph.z;

  for (let u = 0; u < n; u++) {
    const ux = xs[u];
    const uz = zs[u];
    const start = offsets[u];
    const end = offsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (v <= u) continue;
      const rc = roadClass[e];
      if (rc < 0 || rc > 5) continue;
      const c = cursors[rc];
      const arr = buckets[rc];
      arr[c] = ux;
      arr[c + 1] = uz;
      arr[c + 2] = xs[v];
      arr[c + 3] = zs[v];
      cursors[rc] = c + 4;
    }
  }

  return buckets;
}

/**
 * Loads and caches manifest.json + graph.bin.gz (bucketed roads for instant full-valley view).
 */
export function loadValleOverviewData(): Promise<ValleOverviewData | null> {
  if (cachedOverview) return Promise.resolve(cachedOverview);
  if (overviewPromise) return overviewPromise;

  overviewPromise = (async () => {
    try {
      const manifestBytes = await rawFetchBytes(`${BASE_URL}/manifest.json`);
      const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
      const manifest = parseAburraManifest(manifestText);
      packFetchBytes.setPackLayout(BASE_URL, manifest.packLayout);
      const origin = manifest.origin ?? ABURRA_VALLEY_ORIGIN;
      const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);

      let graph: DecodedGraphBin | null = null;
      let roadBuckets: GraphRoadBuckets | null = null;
      try {
        const graphBytes = await rawFetchBytes(`${BASE_URL}/graph.bin.gz`);
        graph = await decodeGraphBytes(graphBytes);
        roadBuckets = buildGraphRoadBuckets(graph);
      } catch {
        // Still allow manifest-only fallback if graph.bin.gz cannot decode
      }

      const ringPadM = MOUNTAIN_RING_TILES * manifest.tileSize;
      const data: ValleOverviewData = {
        manifest,
        graph,
        roadBuckets,
        minX: manifest.gridOriginXZ.minX - ringPadM,
        minZ: manifest.gridOriginXZ.minZ - ringPadM,
        maxX: manifest.gridOriginXZ.minX + manifest.cols * manifest.tileSize + ringPadM,
        maxZ: manifest.gridOriginXZ.minZ + manifest.rows * manifest.tileSize + ringPadM,
        metersPerDegLng,
      };
      cachedOverview = data;
      return data;
    } catch {
      overviewPromise = null;
      return null;
    }
  })();

  return overviewPromise;
}

export function getCachedValleTile(id: string): TileData | null {
  const hit = tileCache.get(id);
  if (!hit) return null;
  // Touch LRU order
  tileCache.delete(id);
  tileCache.set(id, hit);
  return hit;
}

function putCachedTile(id: string, tile: TileData, maxCache = DEFAULT_MAX_TILE_CACHE): void {
  if (tileCache.has(id)) tileCache.delete(id);
  tileCache.set(id, tile);
  while (tileCache.size > maxCache) {
    const oldest = tileCache.keys().next().value;
    if (oldest === undefined) break;
    tileCache.delete(oldest);
  }
}

export function requestValleTile(id: string): Promise<TileData | null> {
  const hit = getCachedValleTile(id);
  if (hit) return Promise.resolve(hit);
  const existing = inFlightTiles.get(id);
  if (existing) return existing;

  const manifest = cachedOverview?.manifest;
  if (manifest && !manifest.tiles[id]) {
    const sep = id.indexOf('_');
    const ix = Number(id.slice(0, sep));
    const iz = Number(id.slice(sep + 1));
    if (
      Number.isInteger(ix) &&
      Number.isInteger(iz) &&
      isInsideExtendedMapRect(ix, iz, manifest, MOUNTAIN_RING_TILES)
    ) {
      const grid = synthesizeTileHeightGrid(ix, iz, manifest, null);
      const tile = generateProceduralTileData(ix, iz, manifest, grid, {
        north: getCachedValleTile(`${ix}_${iz - 1}`),
        south: getCachedValleTile(`${ix}_${iz + 1}`),
        west: getCachedValleTile(`${ix - 1}_${iz}`),
        east: getCachedValleTile(`${ix + 1}_${iz}`),
      });
      putCachedTile(id, tile);
      return Promise.resolve(tile);
    }
    return Promise.resolve(null);
  }

  const url = `${BASE_URL}/tiles/t_${id}.json.gz`;
  const promise = packFetchBytes(url)
    .then((bytes) => decodeTileBytes(bytes))
    .then((tile) => {
      putCachedTile(id, tile);
      inFlightTiles.delete(id);
      return tile;
    })
    .catch(() => {
      inFlightTiles.delete(id);
      return null;
    });

  inFlightTiles.set(id, promise);
  return promise;
}

export function shortRegionLabel(nombre: string): string {
  return nombre
    .replace(/^Medellín:\s*/i, '')
    .replace(/\s+y\s+Buenos Aires$/i, ' · Buenos Aires')
    .trim();
}

export function formatShortBarrioLabel(name: string): string {
  return name.replace(/^Comuna\s+\d+\s*-\s*/i, '').trim();
}

/**
 * Returns region label points positioned at each region's teleport (or tile centroid).
 */
export function buildValleRegionLabels(manifest: AburraManifest): ZoneLabelPoint[] {
  const origin = manifest.origin ?? ABURRA_VALLEY_ORIGIN;
  const tileSize = manifest.tileSize;
  const out: ZoneLabelPoint[] = [];

  for (let i = 0; i < ABURRA_REGIONS.length; i++) {
    const reg = ABURRA_REGIONS[i];
    let x = 0;
    let z = 0;
    if (reg.teletransporte) {
      const xz = valleLatLngToXZ(reg.teletransporte.lat, reg.teletransporte.lng, origin);
      x = xz.x;
      z = xz.z;
    } else {
      const mReg = manifest.regions.find((r) => r.id === reg.id);
      if (!mReg || mReg.tiles.length === 0) continue;
      let sx = 0;
      let sz = 0;
      for (let t = 0; t < mReg.tiles.length; t++) {
        const key = mReg.tiles[t];
        const sep = key.indexOf('_');
        const ix = Number(key.slice(0, sep));
        const iz = Number(key.slice(sep + 1));
        sx += manifest.gridOriginXZ.minX + (ix + 0.5) * tileSize;
        sz += manifest.gridOriginXZ.minZ + (iz + 0.5) * tileSize;
      }
      x = sx / mReg.tiles.length;
      z = sz / mReg.tiles.length;
    }

    const isMajor =
      reg.id === 'caldas' ||
      reg.id === 'bello' ||
      reg.id === 'envigado' ||
      reg.id === 'itagui' ||
      reg.id === 'sabaneta' ||
      reg.id === 'la-estrella' ||
      reg.id === 'medellin-centro';

    out.push({
      text: shortRegionLabel(reg.nombre),
      x,
      z,
      kind: 'region',
      priority: isMajor ? 100 : 85,
      integrated: reg.integrada !== null,
    });
  }

  return out;
}

/**
 * Computes centroid labels for real barrios/comunas, municipalities, Metro stations,
 * and named plazas inside the visible tiles.
 */
export function buildVisibleZoneLabels(
  tiles: ReadonlyArray<TileData>,
  manifest: AburraManifest,
  includeLandmarks: boolean
): ZoneLabelPoint[] {
  const barrioAcc = new Map<number, { sx: number; sz: number; count: number }>();
  const muniAcc = new Map<number, { sx: number; sz: number; count: number }>();
  const out: ZoneLabelPoint[] = [];
  const seenMetro = new Set<string>();
  const seenPlaza = new Set<string>();
  const tileSize = manifest.tileSize;

  for (let t = 0; t < tiles.length; t++) {
    const tile = tiles[t];
    const bg = tile.boundaryGrid;
    if (bg && bg.cols > 0 && bg.rows > 0) {
      const cellSize = bg.cellSizeM || tileSize / bg.cols;
      const startX = tile.centerX - tileSize * 0.5 + cellSize * 0.5;
      const startZ = tile.centerZ - tileSize * 0.5 + cellSize * 0.5;

      // Sample every 2nd cell (100 m) for fast smooth centroiding
      const step = 2;
      for (let r = 0; r < bg.rows; r += step) {
        const cz = startZ + r * cellSize;
        const rowOff = r * bg.cols;
        for (let c = 0; c < bg.cols; c += step) {
          const idx = rowOff + c;
          const cx = startX + c * cellSize;
          const bId = bg.barrioIds[idx];
          if (bId >= 0 && bId < manifest.barrios.length && manifest.barrios[bId]) {
            let entry = barrioAcc.get(bId);
            if (!entry) {
              entry = { sx: 0, sz: 0, count: 0 };
              barrioAcc.set(bId, entry);
            }
            entry.sx += cx;
            entry.sz += cz;
            entry.count++;
          } else {
            const mId = bg.municipalityIds[idx];
            if (mId >= 0 && mId < manifest.municipalities.length && manifest.municipalities[mId]) {
              let entry = muniAcc.get(mId);
              if (!entry) {
                entry = { sx: 0, sz: 0, count: 0 };
                muniAcc.set(mId, entry);
              }
              entry.sx += cx;
              entry.sz += cz;
              entry.count++;
            }
          }
        }
      }
    }

    if (includeLandmarks) {
      for (let i = 0; i < tile.pois.length; i++) {
        const p = tile.pois[i];
        if (p.category !== 'metro_station' || !p.name) continue;
        const key = p.name.trim().toLowerCase();
        if (seenMetro.has(key)) continue;
        seenMetro.add(key);
        out.push({
          text: `M · ${p.name}`,
          x: tile.centerX + p.xDm * 0.1,
          z: tile.centerZ + p.zDm * 0.1,
          kind: 'metro',
          priority: 72,
        });
      }

      const plazas = tile.plazas ?? [];
      for (let i = 0; i < plazas.length; i++) {
        const pl = plazas[i];
        if (!pl.name || pl.ptsDm.length < 6) continue;
        const key = pl.name.trim().toLowerCase();
        if (seenPlaza.has(key)) continue;
        seenPlaza.add(key);
        let sx = 0;
        let sz = 0;
        const nPts = pl.ptsDm.length >> 1;
        for (let k = 0; k < pl.ptsDm.length - 1; k += 2) {
          sx += pl.ptsDm[k] * 0.1;
          sz += pl.ptsDm[k + 1] * 0.1;
        }
        out.push({
          text: pl.name,
          x: tile.centerX + sx / nPts,
          z: tile.centerZ + sz / nPts,
          kind: 'plaza',
          priority: 52,
        });
      }
    }
  }

  for (const [bId, acc] of barrioAcc) {
    if (acc.count < 2) continue;
    const raw = manifest.barrios[bId];
    if (!raw) continue;
    out.push({
      text: raw,
      x: acc.sx / acc.count,
      z: acc.sz / acc.count,
      kind: 'barrio',
      priority: 60 + Math.min(20, acc.count * 0.2),
    });
  }

  for (const [mId, acc] of muniAcc) {
    if (acc.count < 12) continue;
    const raw = manifest.municipalities[mId];
    if (!raw || raw === 'Medellín: Belén y Guayabal') continue;
    out.push({
      text: raw,
      x: acc.sx / acc.count,
      z: acc.sz / acc.count,
      kind: 'municipality',
      priority: 45 + Math.min(15, acc.count * 0.05),
    });
  }

  out.sort((a, b) => b.priority - a.priority);
  return out;
}

/**
 * Resolves the zone name ("Barrio, Municipio" or region fallback) at a world XZ coordinate
 * using already-loaded cached tiles first, then manifest tile region lookup.
 */
export function resolveValleZoneNameAtXZ(
  wx: number,
  wz: number,
  manifest: AburraManifest
): string | null {
  const tileSize = manifest.tileSize;
  const ix = Math.floor((wx - manifest.gridOriginXZ.minX) / tileSize);
  const iz = Math.floor((wz - manifest.gridOriginXZ.minZ) / tileSize);
  if (!isInsideExtendedMapRect(ix, iz, manifest, MOUNTAIN_RING_TILES)) return null;
  const id = `${ix}_${iz}`;
  const meta = manifest.tiles[id];
  if (!meta) {
    return isOuterMountainRingTile(ix, iz, manifest)
      ? `Cordillera perimetral (tile ${id})`
      : `Zona rural (tile ${id})`;
  }

  const cached = tileCache.get(id);
  if (cached && cached.boundaryGrid && cached.boundaryGrid.cols > 0) {
    const bg = cached.boundaryGrid;
    const cellSize = bg.cellSizeM || tileSize / bg.cols;
    const lx = wx - (cached.centerX - tileSize * 0.5);
    const lz = wz - (cached.centerZ - tileSize * 0.5);
    const c = Math.max(0, Math.min(bg.cols - 1, Math.floor(lx / cellSize)));
    const r = Math.max(0, Math.min(bg.rows - 1, Math.floor(lz / cellSize)));
    const idx = r * bg.cols + c;
    const mId = bg.municipalityIds[idx];
    const bId = bg.barrioIds[idx];
    const m = mId >= 0 ? manifest.municipalities[mId] ?? '' : '';
    const b = bId >= 0 ? manifest.barrios[bId] ?? '' : '';
    if (b && m) return `${b}, ${m}`;
    if (m) return m;
    if (b) return b;
  }

  const reg = ABURRA_REGIONS.find((r) => r.id === meta.region);
  return reg ? reg.nombre : meta.region;
}
