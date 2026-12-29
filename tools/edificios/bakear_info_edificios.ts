/**
 * Offline idempotent baker that attaches rich building metadata directly into
 * `public/maps/aburra/packs/p_*.bin` AND rebuilds `public/maps/aburra/places_catalog.json.gz`:
 *
 * - Source: free OpenStreetMap Overpass API (ODbL) — zero Google Maps API key, 100% offline.
 * - Never alters OSM building `osmId`, `polyDm`, `heightDm`, `floors`, `styleCode`, or existing `name`.
 * - Never alters `computeBuildingsOsmChecksum`, roads, sidewalks, terrain, or `f_*.bin`.
 * - Bakes onto BOTH OSM buildings and `google_ob` fill buildings:
 *     1. `address` (from `addr:street` + `addr:housenumber` on matching OSM way or enclosed node)
 *     2. `poisInside` (businesses, shops, restaurants, clinics, banks, etc. strictly inside footprint)
 *     3. `name` (ONLY when the building currently has no name and a POI sits strictly inside it)
 *
 * Usage:
 *   npx tsx tools/edificios/bakear_info_edificios.ts [--dry-run]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  type MapPackEntryInput,
} from '../../src/world/streaming/mapPacks';
import { decodeHeightGrid } from '../../src/world/streaming/aburraReaders';
import {
  latLngToWorldXZ,
  worldXZToLatLng,
} from '../../src/world/streaming/labDiagnosticCapture';
import { buildLabAreaIndex } from '../../src/world/streaming/labAreaLabels';
import {
  matchLocalFeatureCategory,
  type CompactPlacesCatalog,
} from '../../src/world/streaming/labLocalMap';
import type { AburraManifest, TileBuilding, TileData, TilePoi } from '../../src/world/streaming/types';
import type { LabPlaceCategoryId } from '../../src/world/streaming/labMapPlaces';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const ABURRA_DIR = path.resolve('public/maps/aburra');
const PACKS_DIR = path.join(ABURRA_DIR, 'packs');
const MANIFEST_PATH = path.join(ABURRA_DIR, 'manifest.json');
const CATALOG_PATH = path.join(ABURRA_DIR, 'places_catalog.json.gz');
const CACHE_DIR = path.resolve('tools/edificios/.cache_info');

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
] as const;

const MAX_POIS_INSIDE_PER_BUILDING = 12;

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

interface ExtraPoi {
  osmId: number;
  name: string;
  category: string;
  lat: number;
  lng: number;
  address?: string;
}

interface AddressPoint {
  lat: number;
  lng: number;
  address: string;
}

interface PolyBBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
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

function formatOsmAddress(tags: Record<string, string>): string | undefined {
  const street = (tags['addr:street'] ?? '').trim();
  const houseNumber = (tags['addr:housenumber'] ?? '').trim();
  if (!street && !houseNumber) return undefined;
  if (street && houseNumber) {
    // Colombian addresses often omit '#' when already present
    const sep = houseNumber.startsWith('#') || houseNumber.startsWith('No') ? ' ' : ' #';
    return `${street}${sep}${houseNumber}`;
  }
  return street || undefined;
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

function poiPriority(cat: string): number {
  const c = cat.trim().toLowerCase();
  if (
    c === 'mall' ||
    c === 'hospital' ||
    c === 'university' ||
    c === 'school' ||
    c === 'college' ||
    c === 'place_of_worship' ||
    c === 'hotel' ||
    c === 'supermarket' ||
    c === 'stadium' ||
    c === 'townhall' ||
    c === 'courthouse' ||
    c === 'police' ||
    c === 'fire_station' ||
    c === 'library' ||
    c === 'museum'
  ) {
    return 3;
  }
  if (
    c === 'clinic' ||
    c === 'bank' ||
    c === 'restaurant' ||
    c === 'pharmacy' ||
    c === 'fuel' ||
    c === 'sports_centre' ||
    c === 'fitness_centre' ||
    c === 'cinema' ||
    c === 'theatre' ||
    c === 'marketplace'
  ) {
    return 2;
  }
  return 1;
}

function styleCodeForPoiCategory(category: string, fallbackStyle: number): number {
  const cat = category.trim().toLowerCase();
  if (cat === 'place_of_worship') return 3;
  if (
    cat === 'hospital' ||
    cat === 'clinic' ||
    cat === 'doctors' ||
    cat === 'dentist' ||
    cat === 'healthcare'
  ) {
    return 5;
  }
  if (
    cat === 'industrial' ||
    cat === 'warehouse' ||
    cat === 'car_wash' ||
    cat === 'vehicle_inspection'
  ) {
    return 4;
  }
  if (
    cat === 'mall' ||
    cat === 'supermarket' ||
    cat === 'department_store' ||
    cat === 'hotel' ||
    cat === 'bank' ||
    cat === 'university' ||
    cat === 'cinema' ||
    cat === 'theatre' ||
    cat === 'museum' ||
    cat === 'office'
  ) {
    return 2;
  }
  return fallbackStyle;
}

function polyBBoxDm(polyDm: ReadonlyArray<number>): PolyBBox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < polyDm.length; i += 2) {
    const x = polyDm[i];
    const z = polyDm[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function pointInPolyDm(px: number, pz: number, poly: ReadonlyArray<number>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i];
    const zi = poly[i + 1];
    const xj = poly[j];
    const zj = poly[j + 1];
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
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

async function fetchOverpassBatch(label: string, query: string): Promise<OsmElement[]> {
  const cacheFile = path.join(CACHE_DIR, `${label}.json`);
  try {
    const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as OsmJson;
    if (Array.isArray(cached.elements)) {
      console.log(`[info-edif] Cache HIT ${label}: ${cached.elements.length} elementos`);
      return cached.elements;
    }
  } catch {
    // Miss — fetch below
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const endpoint = OVERPASS_ENDPOINTS[(attempt - 1) % OVERPASS_ENDPOINTS.length];
    try {
      console.log(`[info-edif] Consultando ${label} en ${endpoint} (intento ${attempt}/4)...`);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'caldas-zona-sur-aburra-info-baker/1.0',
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
      console.log(`[info-edif] OK ${label}: ${elements.length} elementos`);
      return elements;
    } catch (err) {
      lastErr = err;
      console.warn(`[info-edif] Falló ${label}: ${String(err)}`);
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  }
  throw new Error(`No se pudo consultar ${label}: ${String(lastErr)}`);
}

async function writePackAtomic(packPath: string, bytes: Uint8Array): Promise<void> {
  const tmpPath = `${packPath}.tmp.${process.pid}`;
  await fs.writeFile(tmpPath, bytes);
  await fs.rename(tmpPath, packPath);
}

function samePoisInside(
  a: ReadonlyArray<{ name: string; category: string }> | undefined,
  b: ReadonlyArray<{ name: string; category: string }> | undefined
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (lenA === 0) return true;
  for (let i = 0; i < lenA; i++) {
    if (a![i].name !== b![i].name || a![i].category !== b![i].category) return false;
  }
  return true;
}

async function main() {
  const startMs = Date.now();
  const dryRun = process.argv.includes('--dry-run');
  const manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8')) as AburraManifest;

  const nw = worldXZToLatLng(manifest.gridOriginXZ.minX, manifest.gridOriginXZ.minZ, manifest.origin);
  const se = worldXZToLatLng(
    manifest.gridOriginXZ.minX + manifest.cols * manifest.tileSize,
    manifest.gridOriginXZ.minZ + manifest.rows * manifest.tileSize,
    manifest.origin
  );
  const bbox = `${Math.min(nw.lat, se.lat).toFixed(6)},${Math.min(nw.lng, se.lng).toFixed(6)},${Math.max(nw.lat, se.lat).toFixed(6)},${Math.max(nw.lng, se.lng).toFixed(6)}`;

  const [addrElements, extraPoiElements] = await Promise.all([
    fetchOverpassBatch(
      'building_addresses',
      `[out:json][timeout:60];
(
  way["building"]["addr:street"](${bbox});
  way["building"]["addr:housename"](${bbox});
  relation["building"]["name"](${bbox});
  relation["building"]["addr:street"](${bbox});
);
out center tags;`
    ),
    fetchOverpassBatch(
      'extra_brands_crafts_relations',
      `[out:json][timeout:60];
(
  node["shop"]["brand"]["!name"](${bbox});
  way["shop"]["brand"]["!name"](${bbox});
  node["amenity"]["brand"]["!name"](${bbox});
  node["craft"]["name"](${bbox});
  way["craft"]["name"](${bbox});
  relation["shop"="mall"]["name"](${bbox});
  relation["amenity"]["name"](${bbox});
  relation["tourism"]["name"](${bbox});
  relation["leisure"~"^(stadium|sports_centre|park)$"]["name"](${bbox});
);
out center tags;`
    ),
  ]);

  // Index building addresses by OSM way/relation id AND as fallback points
  const addressByOsmId = new Map<number, string>();
  const housenameByOsmId = new Map<number, string>();
  const addrPointsByTile = new Map<string, AddressPoint[]>();

  for (const el of addrElements) {
    const tags = el.tags;
    if (!tags) continue;
    const addr = formatOsmAddress(tags);
    const housename = (tags['addr:housename'] ?? tags.name ?? '').trim();
    if (addr) {
      addressByOsmId.set(el.id, addr);
      if (el.type === 'relation') {
        addressByOsmId.set(10_000_000_000_000 + el.id, addr);
      }
      const lat = el.type === 'node' ? el.lat : el.center?.lat;
      const lng = el.type === 'node' ? el.lon : el.center?.lon;
      if (typeof lat === 'number' && typeof lng === 'number') {
        const xz = latLngToWorldXZ(lat, lng, manifest.origin);
        const ix = Math.floor((xz.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
        const iz = Math.floor((xz.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
        const tileKey = `${ix}_${iz}`;
        if (manifest.tiles[tileKey]) {
          let list = addrPointsByTile.get(tileKey);
          if (!list) {
            list = [];
            addrPointsByTile.set(tileKey, list);
          }
          list.push({ lat, lng, address: addr });
        }
      }
    }
    if (housename.length >= 2) {
      housenameByOsmId.set(el.id, housename);
    }
  }

  // Also grab addresses from already-cached extra POIs
  const extraPoisByTile = new Map<string, ExtraPoi[]>();
  const seenExtra = new Set<string>();
  for (const el of extraPoiElements) {
    const tags = el.tags;
    if (!tags) continue;
    const name = (tags.name ?? tags.brand ?? '').trim();
    if (name.length < 2) continue;
    const category = classifyOsmTags(tags);
    if (!category) continue;
    const lat = el.type === 'node' ? el.lat : el.center?.lat;
    const lng = el.type === 'node' ? el.lon : el.center?.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    const key = `${el.type}:${el.id}`;
    if (seenExtra.has(key)) continue;
    seenExtra.add(key);
    const osmId = el.type === 'node' ? el.id : el.type === 'way' ? 10_000_000_000_000 + el.id : 20_000_000_000_000 + el.id;
    const address = formatOsmAddress(tags);
    const xz = latLngToWorldXZ(lat, lng, manifest.origin);
    const ix = Math.floor((xz.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
    const iz = Math.floor((xz.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
    const tileKey = `${ix}_${iz}`;
    if (!manifest.tiles[tileKey]) continue;
    let list = extraPoisByTile.get(tileKey);
    if (!list) {
      list = [];
      extraPoisByTile.set(tileKey, list);
    }
    list.push({ osmId, name, category, lat, lng, address });
    if (address) {
      let alist = addrPointsByTile.get(tileKey);
      if (!alist) {
        alist = [];
        addrPointsByTile.set(tileKey, alist);
      }
      alist.push({ lat, lng, address });
    }
  }

  // Also load addresses from tools/lugares/.cache if present (0 extra network requests!)
  const lugaresCacheDir = path.resolve('tools/lugares/.cache');
  try {
    const cacheFiles = await fs.readdir(lugaresCacheDir);
    for (const cf of cacheFiles) {
      if (!cf.endsWith('.json')) continue;
      const raw = JSON.parse(await fs.readFile(path.join(lugaresCacheDir, cf), 'utf8')) as OsmJson;
      for (const el of raw.elements ?? []) {
        const tags = el.tags;
        if (!tags) continue;
        const addr = formatOsmAddress(tags);
        if (!addr) continue;
        const lat = el.type === 'node' ? el.lat : el.center?.lat;
        const lng = el.type === 'node' ? el.lon : el.center?.lon;
        if (typeof lat !== 'number' || typeof lng !== 'number') continue;
        const xz = latLngToWorldXZ(lat, lng, manifest.origin);
        const ix = Math.floor((xz.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
        const iz = Math.floor((xz.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
        const tileKey = `${ix}_${iz}`;
        if (!manifest.tiles[tileKey]) continue;
        let alist = addrPointsByTile.get(tileKey);
        if (!alist) {
          alist = [];
          addrPointsByTile.set(tileKey, alist);
        }
        alist.push({ lat, lng, address: addr });
      }
    }
  } catch {
    // Optional cache
  }

  const pPackFiles = (await fs.readdir(PACKS_DIR))
    .filter((f) => /^p_\d+_\d+\.bin$/.test(f))
    .sort();

  let updatedPacks = 0;
  let updatedTiles = 0;
  let addedPoisTotal = 0;
  let buildingsWithAddress = 0;
  let buildingsWithPoisInside = 0;
  let buildingsNamedFromPoi = 0;
  let osmBuildingsNamedFromPoi = 0;
  let obBuildingsNamedFromPoi = 0;
  let totalPoisInsideLinks = 0;

  // Valley-wide compact catalog builders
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
    const outEntries: MapPackEntryInput[] = [];
    let packChanged = false;

    const heightMap = new Map<string, Uint8Array>();
    for (const name of parsedP.entries.keys()) {
      const hm = /^tiles\/h_(\d+)_(\d+)\.bin\.gz$/.exec(name);
      if (hm) {
        const b = readMapPackEntryCopy(parsedP, name);
        if (b) heightMap.set(`${hm[1]}_${hm[2]}`, b);
      }
    }

    for (const entryName of Array.from(parsedP.entries.keys()).sort()) {
      const rawEntry = readMapPackEntryCopy(parsedP, entryName);
      if (!rawEntry) continue;
      const tMatch = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!tMatch) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      const tileKey = `${tMatch[1]}_${tMatch[2]}`;
      const tile = JSON.parse((await gunzipAsync(rawEntry)).toString('utf8')) as TileData;
      let tileChanged = false;

      // 1. Add missing extra POIs (brands/crafts/relations)
      const extras = extraPoisByTile.get(tileKey);
      if (extras && extras.length > 0) {
        const existingIds = new Set<number>();
        const existingNC = new Set<string>();
        for (const p of tile.pois) {
          existingIds.add(p.osmId);
          existingNC.add(
            `${p.name.trim().toLowerCase()}|${Math.round(p.xDm / 120)}_${Math.round(p.zDm / 120)}`
          );
        }
        let decodedGrid: ReturnType<typeof decodeHeightGrid> | null = null;
        const hBytes = heightMap.get(tileKey);
        for (const e of extras) {
          if (existingIds.has(e.osmId)) continue;
          const xz = latLngToWorldXZ(e.lat, e.lng, manifest.origin);
          const localXM = xz.x - tile.centerX;
          const localZM = xz.z - tile.centerZ;
          const xDm = Math.round(localXM * 10);
          const zDm = Math.round(localZM * 10);
          const ncKey = `${e.name.trim().toLowerCase()}|${Math.round(xDm / 120)}_${Math.round(zDm / 120)}`;
          if (existingNC.has(ncKey)) continue;

          if (!decodedGrid && hBytes) {
            try {
              const rawH = new Uint8Array(await gunzipAsync(hBytes));
              const s = Math.round(Math.sqrt(rawH.byteLength / 2));
              if (s * s * 2 === rawH.byteLength) {
                decodedGrid = decodeHeightGrid(rawH, s, manifest.heightBase);
              }
            } catch {
              decodedGrid = null;
            }
          }
          const poi: TilePoi = {
            osmId: e.osmId,
            name: e.name,
            category: e.category,
            xDm,
            zDm,
            yDm: sampleHeightDmAtLocalXZ(decodedGrid, manifest.tileSize, localXM, localZM),
          };
          tile.pois.push(poi);
          existingIds.add(e.osmId);
          existingNC.add(ncKey);
          addedPoisTotal++;
          tileChanged = true;
        }
      }

      // 2. Convert address points in this tile to local decimeters
      const localAddrPts: Array<{ xDm: number; zDm: number; address: string }> = [];
      for (const ap of addrPointsByTile.get(tileKey) ?? []) {
        const xz = latLngToWorldXZ(ap.lat, ap.lng, manifest.origin);
        localAddrPts.push({
          xDm: Math.round((xz.x - tile.centerX) * 10),
          zDm: Math.round((xz.z - tile.centerZ) * 10),
          address: ap.address,
        });
      }

      // 3. Cross-reference ALL buildings (OSM + google_ob) with addresses and enclosed POIs
      const nextBuildings: TileBuilding[] = tile.buildings.slice();
      for (let i = 0; i < nextBuildings.length; i++) {
        const b = nextBuildings[i];
        if (b.polyDm.length < 6) continue;
        const bboxDm = polyBBoxDm(b.polyDm);
        const isGoogleOb = b.source === 'google_ob';

        // Match address: exact OSM id first, otherwise enclosed address point
        let nextAddr = b.address;
        if (!nextAddr && !isGoogleOb && b.osmId > 0) {
          nextAddr = addressByOsmId.get(b.osmId);
        }
        if (!nextAddr && localAddrPts.length > 0) {
          for (let ai = 0; ai < localAddrPts.length; ai++) {
            const ap = localAddrPts[ai];
            if (
              ap.xDm >= bboxDm.minX &&
              ap.xDm <= bboxDm.maxX &&
              ap.zDm >= bboxDm.minZ &&
              ap.zDm <= bboxDm.maxZ &&
              pointInPolyDm(ap.xDm, ap.zDm, b.polyDm)
            ) {
              nextAddr = ap.address;
              break;
            }
          }
        }

        // Collect ALL POIs strictly inside this building footprint
        const inside: Array<{ name: string; category: string; prio: number }> = [];
        const seenNames = new Set<string>();
        for (let pi = 0; pi < tile.pois.length; pi++) {
          const p = tile.pois[pi];
          const pName = (p.name ?? '').trim();
          if (pName.length < 2) continue;
          if (
            p.xDm < bboxDm.minX ||
            p.xDm > bboxDm.maxX ||
            p.zDm < bboxDm.minZ ||
            p.zDm > bboxDm.maxZ
          ) {
            continue;
          }
          if (!pointInPolyDm(p.xDm, p.zDm, b.polyDm)) continue;
          const lower = pName.toLowerCase();
          if (seenNames.has(lower)) continue;
          seenNames.add(lower);
          inside.push({ name: pName, category: p.category, prio: poiPriority(p.category) });
        }

        let nextPoisInside: Array<{ name: string; category: string }> | undefined;
        let nextName = b.name;
        let nextStyle = b.styleCode;

        if (!nextName && !isGoogleOb && b.osmId > 0) {
          const hn = housenameByOsmId.get(b.osmId);
          if (hn) nextName = hn;
        }

        if (inside.length > 0) {
          inside.sort((a, c) => c.prio - a.prio || a.name.localeCompare(c.name, 'es'));
          nextPoisInside = inside
            .slice(0, MAX_POIS_INSIDE_PER_BUILDING)
            .map(({ name, category }) => ({ name, category }));

          // Promote top enclosed POI name ONLY when building currently has no name
          if (!nextName || !nextName.trim()) {
            nextName = inside[0].name;
            buildingsNamedFromPoi++;
            if (isGoogleOb) {
              obBuildingsNamedFromPoi++;
              nextStyle = styleCodeForPoiCategory(inside[0].category, nextStyle);
            } else {
              osmBuildingsNamedFromPoi++;
            }
          }
        }

        if (nextAddr) buildingsWithAddress++;
        if (nextPoisInside && nextPoisInside.length > 0) {
          buildingsWithPoisInside++;
          totalPoisInsideLinks += nextPoisInside.length;
        }

        if (
          nextAddr !== b.address ||
          nextName !== b.name ||
          nextStyle !== b.styleCode ||
          !samePoisInside(nextPoisInside, b.poisInside)
        ) {
          const updated: TileBuilding = { ...b, name: nextName, styleCode: nextStyle };
          if (nextAddr) updated.address = nextAddr;
          if (nextPoisInside && nextPoisInside.length > 0) {
            updated.poisInside = nextPoisInside;
          } else {
            delete updated.poisInside;
          }
          nextBuildings[i] = updated;
          tileChanged = true;
        }
      }

      const finalTile: TileData = tileChanged ? { ...tile, buildings: nextBuildings } : tile;

      // 4. Rebuild global valley-wide offline search catalog entry list from finalTile
      const areaIdx = buildLabAreaIndex([{ tileKey, tile: finalTile }], { use25D: true });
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
        packChanged = true;
        updatedTiles++;
        const gz = await gzipAsync(Buffer.from(JSON.stringify(finalTile), 'utf8'), { level: 9 });
        outEntries.push({ name: entryName, data: new Uint8Array(gz) });
      } else {
        outEntries.push({ name: entryName, data: rawEntry });
      }
    }

    if (packChanged) {
      updatedPacks++;
      if (!dryRun) {
        await writePackAtomic(pPath, encodeMapPack(outEntries));
      }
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
  if (!dryRun) {
    await fs.writeFile(CATALOG_PATH, catalogGz);
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        dryRun,
        updatedPacks,
        updatedTiles,
        addedPoisTotal,
        buildingsWithAddress,
        buildingsWithPoisInside,
        totalPoisInsideLinks,
        buildingsNamedFromPoi,
        osmBuildingsNamedFromPoi,
        obBuildingsNamedFromPoi,
        catalogEntries: catalogItems.length,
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
