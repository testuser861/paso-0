/**
 * Offline baker for Valle de Aburrá named places, shops, businesses, malls,
 * hotels, tourism, healthcare, sports venues, and public buildings.
 *
 * Source: OpenStreetMap Overpass API (free ODbL data — zero Google Maps API key).
 * Output:
 *  1. Enriches `tile.pois` idempotently inside `public/maps/aburra/packs/p_*.bin`
 *     (leaving buildings, checksums, roads, sidewalks, terrain, and LOD untouched).
 *  2. Generates `public/maps/aburra/places_catalog.json.gz` containing a compact
 *     valley-wide searchable index of every named building, POI/business, park,
 *     plaza, pitch, and river for instant offline search in the local zone map.
 *
 * Usage:
 *   npx tsx tools/lugares/bakear_lugares.ts
 *   npx tsx tools/lugares/bakear_lugares.ts --catalog-only
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
} from '../../src/world/streaming/mapPacks';
import { decodeHeightGrid } from '../../src/world/streaming/aburraReaders';
import {
  latLngToWorldXZ,
  worldXZToLatLng,
} from '../../src/world/streaming/labDiagnosticCapture';
import { buildLabAreaIndex } from '../../src/world/streaming/labAreaLabels';
import { matchLocalFeatureCategory } from '../../src/world/streaming/labLocalMap';
import type { AburraManifest, TileData, TilePoi } from '../../src/world/streaming/types';
import type { LabPlaceCategoryId } from '../../src/world/streaming/labMapPlaces';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const ABURRA_DIR = path.resolve('public/maps/aburra');
const PACKS_DIR = path.join(ABURRA_DIR, 'packs');
const MANIFEST_PATH = path.join(ABURRA_DIR, 'manifest.json');
const CATALOG_PATH = path.join(ABURRA_DIR, 'places_catalog.json.gz');
const CACHE_DIR = path.resolve('tools/lugares/.cache');

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
] as const;

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

interface OsmJson {
  elements?: OsmElement[];
}

interface ExtractedPlace {
  osmId: number;
  name: string;
  category: string;
  lat: number;
  lng: number;
}

/** Compact tuple format for `places_catalog.json.gz` to keep download tiny. */
export interface CompactPlacesCatalog {
  version: 1;
  generatedAt: string;
  total: number;
  /** Distinct tile keys referenced by items */
  tiles: string[];
  /** Distinct human-readable type labels referenced by items */
  types: string[];
  /** Distinct accent hex colors referenced by items */
  colors: string[];
  /** Category enum order: 0=none, 1=sports, 2=malls, 3=shops, 4=parks, 5=schools, 6=hospitals, 7=landmarks */
  /** Kind enum order: 0=poi, 1=building, 2=plaza, 3=park, 4=pitch, 5=forest, 6=landuse, 7=water */
  /**
   * Each entry: [osmId, tileIdx, name, kindCode, typeIdx, colorIdx, catCode, wxRounded, wzRounded, floorsOr0, heightDmOr0, is25dFlag]
   */
  items: Array<[number, number, string, number, number, number, number, number, number, number, number, number]>;
}

const CAT_CODE_BY_ID: Record<LabPlaceCategoryId, number> = {
  sports: 1,
  malls: 2,
  shops: 3,
  parks: 4,
  schools: 5,
  hospitals: 6,
  landmarks: 7,
};

const KIND_CODE_BY_KIND: Record<string, number> = {
  poi: 0,
  building: 1,
  plaza: 2,
  park: 3,
  pitch: 4,
  forest: 5,
  landuse: 6,
  water: 7,
};

async function fetchOverpassBatch(label: string, query: string): Promise<OsmElement[]> {
  const cacheFile = path.join(CACHE_DIR, `${label}.json`);
  try {
    const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as OsmJson;
    if (Array.isArray(cached.elements)) {
      console.log(`[lugares] Cache HIT ${label}: ${cached.elements.length} elementos`);
      return cached.elements;
    }
  } catch {
    // Miss — fetch below
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const endpoint = OVERPASS_ENDPOINTS[(attempt - 1) % OVERPASS_ENDPOINTS.length];
    try {
      console.log(`[lugares] Consultando ${label} en ${endpoint} (intento ${attempt}/4)...`);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'caldas-zona-sur-aburra-places-baker/1.0',
        },
        body: new URLSearchParams({ data: query }).toString(),
        signal: AbortSignal.timeout(90_000),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = JSON.parse(text) as OsmJson & { remark?: string };
      if (data.remark && /error|runtime/i.test(data.remark)) {
        throw new Error(`Overpass remark: ${data.remark}`);
      }
      const elements = Array.isArray(data.elements) ? data.elements : [];
      await fs.mkdir(CACHE_DIR, { recursive: true });
      await fs.writeFile(cacheFile, JSON.stringify({ elements }), 'utf8');
      console.log(`[lugares] OK ${label}: ${elements.length} elementos`);
      return elements;
    } catch (err) {
      lastErr = err;
      console.warn(`[lugares] Falló ${label}: ${String(err)}`);
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  }
  throw new Error(`No se pudo consultar ${label}: ${String(lastErr)}`);
}

function classifyOsmTags(tags: Record<string, string>): string | null {
  if (tags.shop && tags.shop !== 'vacant' && tags.shop !== 'yes') return tags.shop;
  if (tags.shop === 'yes') return 'shop';
  if (tags.amenity && tags.amenity !== 'yes') return tags.amenity;
  if (tags.tourism && tags.tourism !== 'yes') return tags.tourism;
  if (tags.healthcare && tags.healthcare !== 'yes') return tags.healthcare;
  if (tags.leisure && tags.leisure !== 'yes') return tags.leisure;
  if (tags.office && tags.office !== 'yes') return tags.office === 'government' ? 'townhall' : 'office';
  if (tags.craft && tags.craft !== 'yes') return tags.craft;
  if (tags.historic && tags.historic !== 'yes') return tags.historic;
  if (tags.railway === 'station' || tags.public_transport === 'station') return 'metro_station';
  return null;
}

function buildPlaceQueries(bbox: string): Array<{ label: string; query: string }> {
  return [
    {
      label: 'shops_nwr',
      query: `[out:json][timeout:60];
(
  node["shop"]["name"](${bbox});
  way["shop"]["name"](${bbox});
);
out center tags;`,
    },
    {
      label: 'tourism_healthcare_office',
      query: `[out:json][timeout:60];
(
  node["tourism"~"^(hotel|hostel|guest_house|motel|museum|attraction|viewpoint|gallery|artwork|theme_park|zoo|information)$"]["name"](${bbox});
  way["tourism"~"^(hotel|hostel|guest_house|motel|museum|attraction|theme_park|zoo)$"]["name"](${bbox});
  node["healthcare"]["name"](${bbox});
  way["healthcare"]["name"](${bbox});
  node["office"]["name"](${bbox});
  way["office"]["name"](${bbox});
);
out center tags;`,
    },
    {
      label: 'leisure_amenities_ways',
      query: `[out:json][timeout:60];
(
  way["amenity"~"^(restaurant|fast_food|cafe|bar|pub|nightclub|bank|pharmacy|hospital|clinic|doctors|dentist|veterinary|school|college|university|kindergarten|library|marketplace|community_centre|place_of_worship|police|fire_station|townhall|courthouse|cinema|theatre|arts_centre|fuel|car_wash|parking)$"]["name"](${bbox});
  way["leisure"~"^(stadium|sports_centre|fitness_centre|swimming_pool|sports_hall|water_park|park|garden|playground)$"]["name"](${bbox});
  node["leisure"~"^(stadium|sports_centre|fitness_centre|swimming_pool|sports_hall)$"]["name"](${bbox});
  node["historic"~"^(monument|memorial|museum|castle|ruins)$"]["name"](${bbox});
);
out center tags;`,
    },
  ];
}

function sampleHeightDmAtLocalXZ(
  grid: ReturnType<typeof decodeHeightGrid> | null,
  tileSize: number,
  localXM: number,
  localZM: number
): number {
  if (!grid) return 0;
  const n = grid.samplesPerSide;
  const u = Math.max(0, Math.min(1, (localXM + tileSize * 0.5) / tileSize));
  const v = Math.max(0, Math.min(1, (localZM + tileSize * 0.5) / tileSize));
  const col = Math.min(n - 1, Math.round(u * (n - 1)));
  const row = Math.min(n - 1, Math.round(v * (n - 1)));
  return grid.heightsDm[row * n + col] ?? 0;
}

function extractUniquePlaces(batches: OsmElement[][]): ExtractedPlace[] {
  const byKey = new Map<string, ExtractedPlace>();
  for (const elements of batches) {
    for (const el of elements) {
      const tags = el.tags;
      if (!tags) continue;
      const rawName = (tags.name ?? '').trim();
      if (!rawName || rawName.length < 2) continue;
      const category = classifyOsmTags(tags);
      if (!category) continue;
      const lat = el.type === 'node' ? el.lat : el.center?.lat;
      const lng = el.type === 'node' ? el.lon : el.center?.lon;
      if (typeof lat !== 'number' || typeof lng !== 'number') continue;
      // Encode ways/relations with negative or offset osmId to avoid collisions with nodes
      const osmId = el.type === 'node' ? el.id : 10_000_000_000_000 + el.id;
      const key = `${el.type}:${el.id}`;
      if (!byKey.has(key)) {
        byKey.set(key, { osmId, name: rawName, category, lat, lng });
      }
    }
  }
  return Array.from(byKey.values());
}

async function main() {
  const startMs = Date.now();
  const catalogOnly = process.argv.includes('--catalog-only');
  const manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8')) as AburraManifest;
  const nw = worldXZToLatLng(manifest.gridOriginXZ.minX, manifest.gridOriginXZ.minZ, manifest.origin);
  const se = worldXZToLatLng(
    manifest.gridOriginXZ.minX + manifest.cols * manifest.tileSize,
    manifest.gridOriginXZ.minZ + manifest.rows * manifest.tileSize,
    manifest.origin
  );
  const south = Math.min(nw.lat, se.lat);
  const north = Math.max(nw.lat, se.lat);
  const west = Math.min(nw.lng, se.lng);
  const east = Math.max(nw.lng, se.lng);
  const bbox = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;

  let placesByTile = new Map<string, ExtractedPlace[]>();
  let fetchedTotal = 0;

  if (!catalogOnly) {
    const queries = buildPlaceQueries(bbox);
    const batches: OsmElement[][] = [];
    for (const q of queries) {
      batches.push(await fetchOverpassBatch(q.label, q.query));
    }
    const uniquePlaces = extractUniquePlaces(batches);
    fetchedTotal = uniquePlaces.length;

    for (const p of uniquePlaces) {
      const xz = latLngToWorldXZ(p.lat, p.lng, manifest.origin);
      const ix = Math.floor((xz.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
      const iz = Math.floor((xz.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
      const tileKey = `${ix}_${iz}`;
      if (!manifest.tiles[tileKey]) continue;
      let list = placesByTile.get(tileKey);
      if (!list) {
        list = [];
        placesByTile.set(tileKey, list);
      }
      list.push(p);
    }
    console.log(`[lugares] ${fetchedTotal} comercios/lugares únicos distribuidos en ${placesByTile.size} tiles.`);
  }

  const pPackFiles = (await fs.readdir(PACKS_DIR))
    .filter((f) => /^p_\d+_\d+\.bin$/.test(f))
    .sort();

  let updatedPacks = 0;
  let updatedTiles = 0;
  let addedPoisTotal = 0;
  let totalPoisAfter = 0;

  // Global compact catalog builders
  const tileIndexMap = new Map<string, number>();
  const tilesList: string[] = [];
  const typeIndexMap = new Map<string, number>();
  const typesList: string[] = [];
  const colorIndexMap = new Map<string, number>();
  const colorsList: string[] = [];
  const catalogItems: CompactPlacesCatalog['items'] = [];
  const globalDedupe = new Set<string>();

  const intern = (map: Map<string, number>, arr: string[], value: string): number => {
    const existing = map.get(value);
    if (existing !== undefined) return existing;
    const idx = arr.length;
    map.set(value, idx);
    arr.push(value);
    return idx;
  };

  for (const pName of pPackFiles) {
    const pPath = path.join(PACKS_DIR, pName);
    const pBytes = new Uint8Array(await fs.readFile(pPath));
    const parsedP = parseMapPack(pBytes);
    const outEntries: Array<{ name: string; data: Uint8Array }> = [];
    let packChanged = false;

    // Preload height grids in this pack only if we might insert new POIs
    const heightMap = new Map<string, Uint8Array>();
    if (!catalogOnly) {
      for (const name of parsedP.entries.keys()) {
        const hm = /^tiles\/h_(\d+)_(\d+)\.bin\.gz$/.exec(name);
        if (hm) {
          const b = readMapPackEntryCopy(parsedP, name);
          if (b) heightMap.set(`${hm[1]}_${hm[2]}`, b);
        }
      }
    }

    for (const entryName of Array.from(parsedP.entries.keys()).sort()) {
      const entryBytes = readMapPackEntryCopy(parsedP, entryName);
      if (!entryBytes) continue;
      const tMatch = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!tMatch) {
        outEntries.push({ name: entryName, data: entryBytes });
        continue;
      }

      const tileKey = `${tMatch[1]}_${tMatch[2]}`;
      const rawJson = (await gunzipAsync(entryBytes)).toString('utf8');
      const tile = JSON.parse(rawJson) as TileData;

      const candidates = placesByTile.get(tileKey);
      let tileChanged = false;
      if (candidates && candidates.length > 0) {
        const existingIds = new Set<number>();
        const existingNameCoord = new Set<string>();
        for (const p of tile.pois) {
          existingIds.add(p.osmId);
          existingNameCoord.add(
            `${p.name.trim().toLowerCase()}|${Math.round(p.xDm / 120)}_${Math.round(p.zDm / 120)}`
          );
        }

        let decodedGrid: ReturnType<typeof decodeHeightGrid> | null = null;
        const hBytes = heightMap.get(tileKey);
        const added: TilePoi[] = [];

        const ensureDecodedGrid = async (): Promise<ReturnType<typeof decodeHeightGrid> | null> => {
          if (decodedGrid || !hBytes) return decodedGrid;
          try {
            const rawH = new Uint8Array(await gunzipAsync(hBytes));
            const samplesPerSide = Math.round(Math.sqrt(rawH.byteLength / 2));
            if (samplesPerSide * samplesPerSide * 2 === rawH.byteLength) {
              decodedGrid = decodeHeightGrid(rawH, samplesPerSide, manifest.heightBase);
            }
          } catch {
            decodedGrid = null;
          }
          return decodedGrid;
        };

        // Backfill accurate terrain elevation for any POI previously baked with yDm === 0
        for (const existing of tile.pois) {
          if (existing.yDm === 0 && hBytes) {
            const grid = await ensureDecodedGrid();
            if (grid) {
              const nextY = sampleHeightDmAtLocalXZ(
                grid,
                manifest.tileSize,
                existing.xDm * 0.1,
                existing.zDm * 0.1
              );
              if (nextY !== 0) {
                existing.yDm = nextY;
                tileChanged = true;
              }
            }
          }
        }

        for (const c of candidates) {
          if (existingIds.has(c.osmId)) continue;
          const xz = latLngToWorldXZ(c.lat, c.lng, manifest.origin);
          const localXM = xz.x - tile.centerX;
          const localZM = xz.z - tile.centerZ;
          const xDm = Math.round(localXM * 10);
          const zDm = Math.round(localZM * 10);
          const ncKey = `${c.name.trim().toLowerCase()}|${Math.round(xDm / 120)}_${Math.round(zDm / 120)}`;
          if (existingNameCoord.has(ncKey)) continue;

          const grid = await ensureDecodedGrid();
          const yDm = sampleHeightDmAtLocalXZ(grid, manifest.tileSize, localXM, localZM);
          const poi: TilePoi = {
            osmId: c.osmId,
            name: c.name,
            category: c.category,
            xDm,
            zDm,
            yDm,
          };
          tile.pois.push(poi);
          existingIds.add(c.osmId);
          existingNameCoord.add(ncKey);
          added.push(poi);
        }

        if (added.length > 0 || tileChanged) {
          tileChanged = true;
          packChanged = true;
          updatedTiles++;
          addedPoisTotal += added.length;
        }
      }

      totalPoisAfter += tile.pois.length;

      // Index all named buildings, POIs, parks, plazas, pitches, and rivers for global offline catalog
      const areaIdx = buildLabAreaIndex([{ tileKey, tile }], { use25D: true });
      const tileIdx = intern(tileIndexMap, tilesList, tileKey);

      for (const p of areaIdx.pois) {
        const cleanName = p.name.trim();
        if (!cleanName) continue;
        const dk = `0|${cleanName.toLowerCase()}|${Math.round(p.x / 25)}_${Math.round(p.z / 25)}`;
        if (globalDedupe.has(dk)) continue;
        globalDedupe.add(dk);
        const catId = matchLocalFeatureCategory({
          kind: 'poi',
          poiCategory: p.category,
          name: cleanName,
          typeLabel: p.typeLabel,
        });
        catalogItems.push([
          p.osmId,
          tileIdx,
          cleanName,
          KIND_CODE_BY_KIND.poi,
          intern(typeIndexMap, typesList, p.typeLabel),
          intern(colorIndexMap, colorsList, p.accentColor),
          catId ? CAT_CODE_BY_ID[catId] : 0,
          Math.round(p.x),
          Math.round(p.z),
          0,
          0,
          0,
        ]);
      }

      for (const poly of areaIdx.polygons) {
        if (!poly.hasName) continue;
        const cleanName = poly.name.trim();
        if (!cleanName) continue;
        const kindStr = poly.kind === 'poi' ? 'poi' : poly.kind;
        const kindCode = KIND_CODE_BY_KIND[kindStr] ?? 1;
        const dk = `${kindCode}|${cleanName.toLowerCase()}|${Math.round(poly.cx / 35)}_${Math.round(poly.cz / 35)}`;
        if (globalDedupe.has(dk)) continue;
        globalDedupe.add(dk);
        const catId = matchLocalFeatureCategory({
          kind: kindStr as 'building' | 'poi' | 'plaza' | 'park' | 'pitch' | 'forest' | 'landuse' | 'water',
          name: cleanName,
          typeLabel: poly.typeLabel,
        });
        catalogItems.push([
          poly.osmId,
          tileIdx,
          cleanName,
          kindCode,
          intern(typeIndexMap, typesList, poly.typeLabel),
          intern(colorIndexMap, colorsList, poly.accentColor),
          catId ? CAT_CODE_BY_ID[catId] : 0,
          Math.round(poly.cx),
          Math.round(poly.cz),
          poly.floors ?? 0,
          poly.heightM ? Math.round(poly.heightM * 10) : 0,
          poly.heightSource === '2.5d' ? 1 : 0,
        ]);
      }

      for (const w of areaIdx.waterLines) {
        const cleanName = w.name.trim();
        if (!cleanName || w.ptsXZ.length < 2) continue;
        const midIdx = Math.floor(w.ptsXZ.length / 4) * 2;
        const wx = w.ptsXZ[midIdx] ?? w.ptsXZ[0];
        const wz = w.ptsXZ[midIdx + 1] ?? w.ptsXZ[1];
        const dk = `7|${cleanName.toLowerCase()}|${Math.round(wx / 250)}_${Math.round(wz / 250)}`;
        if (globalDedupe.has(dk)) continue;
        globalDedupe.add(dk);
        catalogItems.push([
          w.osmId,
          tileIdx,
          cleanName,
          KIND_CODE_BY_KIND.water,
          intern(typeIndexMap, typesList, w.isRiver ? 'Río / quebrada' : 'Agua'),
          intern(colorIndexMap, colorsList, '#0ea5e9'),
          0,
          Math.round(wx),
          Math.round(wz),
          0,
          0,
          0,
        ]);
      }

      if (tileChanged) {
        const gz = await gzipAsync(Buffer.from(JSON.stringify(tile), 'utf8'), { level: 9 });
        outEntries.push({ name: entryName, data: new Uint8Array(gz) });
      } else {
        outEntries.push({ name: entryName, data: entryBytes });
      }
    }

    if (packChanged) {
      await fs.writeFile(pPath, encodeMapPack(outEntries));
      updatedPacks++;
    }
  }

  const catalog: CompactPlacesCatalog = {
    version: 1,
    generatedAt: new Date().toISOString().slice(0, 10),
    total: catalogItems.length,
    tiles: tilesList,
    types: typesList,
    colors: colorsList,
    items: catalogItems,
  };
  const catalogJson = JSON.stringify(catalog);
  const catalogGz = await gzipAsync(Buffer.from(catalogJson, 'utf8'), { level: 9 });
  await fs.writeFile(CATALOG_PATH, catalogGz);

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        fetchedTotal,
        updatedPacks,
        updatedTiles,
        addedPoisTotal,
        totalPoisAfter,
        catalogEntries: catalogItems.length,
        catalogRawMb: Number((catalogJson.length / (1024 * 1024)).toFixed(2)),
        catalogGzKb: Number((catalogGz.byteLength / 1024).toFixed(1)),
        elapsedSec: Number(elapsedSec),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
