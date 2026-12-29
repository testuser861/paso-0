/**
 * Offline idempotent enricher for `source === 'google_ob'` filler buildings.
 *
 * Cross-references every unnamed `google_ob` footprint inside `public/maps/aburra/packs/p_*.bin`
 * against already-baked OpenStreetMap POIs (`tile.pois`, ODbL) strictly within the same tile
 * (exact point-in-polygon first, then nearest POI within 2.0 m that is not inside an OSM building).
 *
 * Never touches OSM buildings, OSM checksums, roads, sidewalks, terrain, or `obConfidence`.
 * Usage:
 *   npx tsx tools/edificios/enriquecer_ob.ts [--dry-run]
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
import type { TileBuilding, TileData, TilePoi } from '../../src/world/streaming/types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const PACKS_DIR = path.resolve('public/maps/aburra/packs');
const NEARBY_MATCH_MARGIN_DM = 20; // 2.0 meters

interface PolyBBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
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

function pointToPolyEdgeDistSqDm(px: number, pz: number, poly: ReadonlyArray<number>): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const ax = poly[j];
    const az = poly[j + 1];
    const bx = poly[i];
    const bz = poly[i + 1];
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    let dSq: number;
    if (lenSq < 1e-6) {
      const dx = px - ax;
      const dz = pz - az;
      dSq = dx * dx + dz * dz;
    } else {
      const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
      const dx = px - (ax + t * abx);
      const dz = pz - (az + t * abz);
      dSq = dx * dx + dz * dz;
    }
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * Maps OSM POI category onto existing `TileBuilding.styleCode` enum:
 *   0 brick, 1 colonial, 2 modern, 3 church, 4 industrial, 5 hospital
 */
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

/** Ranks POI relevance when multiple POIs sit inside the same building footprint. */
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

async function writePackAtomic(packPath: string, bytes: Uint8Array): Promise<void> {
  const tmpPath = `${packPath}.tmp.${process.pid}`;
  await fs.writeFile(tmpPath, bytes);
  await fs.rename(tmpPath, packPath);
}

async function main() {
  const startMs = Date.now();
  const dryRun = process.argv.includes('--dry-run');

  const packFiles = (await fs.readdir(PACKS_DIR))
    .filter((f) => /^p_\d+_\d+\.bin$/.test(f))
    .sort();

  let packsModified = 0;
  let tilesModified = 0;
  let obTotal = 0;
  let obNamedBefore = 0;
  let obNamedInside = 0;
  let obNamedNearby = 0;
  let obStyleUpdated = 0;

  for (const pName of packFiles) {
    const pPath = path.join(PACKS_DIR, pName);
    const pBytes = new Uint8Array(await fs.readFile(pPath));
    const parsed = parseMapPack(pBytes);
    const outEntries: MapPackEntryInput[] = [];
    let packChanged = false;

    for (const entryName of Array.from(parsed.entries.keys()).sort()) {
      const rawEntry = readMapPackEntryCopy(parsed, entryName);
      if (!rawEntry) continue;
      const m = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!m) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      const tile = JSON.parse((await gunzipAsync(rawEntry)).toString('utf8')) as TileData;
      const pois = tile.pois ?? [];
      if (pois.length === 0 || tile.buildings.length === 0) {
        for (const b of tile.buildings) {
          if (b.source === 'google_ob') {
            obTotal++;
            if (b.name && b.name.trim()) obNamedBefore++;
          }
        }
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      // Track OSM building polygons so a POI belonging to an OSM building isn't stolen by a nearby fill footprint.
      const osmPolys: Array<{ poly: number[]; bbox: PolyBBox }> = [];
      const obEntries: Array<{ idx: number; b: TileBuilding; bbox: PolyBBox }> = [];
      for (let i = 0; i < tile.buildings.length; i++) {
        const b = tile.buildings[i];
        if (b.polyDm.length < 6) continue;
        if (b.source === 'google_ob') {
          obTotal++;
          if (b.name && b.name.trim()) obNamedBefore++;
          obEntries.push({ idx: i, b, bbox: polyBBoxDm(b.polyDm) });
        } else {
          osmPolys.push({ poly: b.polyDm, bbox: polyBBoxDm(b.polyDm) });
        }
      }

      if (obEntries.length === 0) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      // Filter POIs that are NOT strictly inside any OSM building footprint.
      const freePois: TilePoi[] = [];
      for (let pi = 0; pi < pois.length; pi++) {
        const p = pois[pi];
        if (!p.name || p.name.trim().length < 2) continue;
        let insideOsm = false;
        for (let oi = 0; oi < osmPolys.length; oi++) {
          const ob = osmPolys[oi];
          if (
            p.xDm >= ob.bbox.minX &&
            p.xDm <= ob.bbox.maxX &&
            p.zDm >= ob.bbox.minZ &&
            p.zDm <= ob.bbox.maxZ &&
            pointInPolyDm(p.xDm, p.zDm, ob.poly)
          ) {
            insideOsm = true;
            break;
          }
        }
        if (!insideOsm) freePois.push(p);
      }

      if (freePois.length === 0) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      const claimedPoiIdx = new Set<number>();
      let tileChanged = false;
      const nextBuildings = tile.buildings.slice();

      // Pass 1: exact point-in-polygon matches (highest priority POI wins)
      for (const entry of obEntries) {
        if (entry.b.name && entry.b.name.trim()) continue;
        let bestPi = -1;
        let bestScore = -1;
        for (let pi = 0; pi < freePois.length; pi++) {
          if (claimedPoiIdx.has(pi)) continue;
          const p = freePois[pi];
          if (
            p.xDm < entry.bbox.minX ||
            p.xDm > entry.bbox.maxX ||
            p.zDm < entry.bbox.minZ ||
            p.zDm > entry.bbox.maxZ
          ) {
            continue;
          }
          if (!pointInPolyDm(p.xDm, p.zDm, entry.b.polyDm)) continue;
          const sc = poiPriority(p.category);
          if (sc > bestScore) {
            bestScore = sc;
            bestPi = pi;
          }
        }
        if (bestPi >= 0) {
          const poi = freePois[bestPi];
          claimedPoiIdx.add(bestPi);
          const nextStyle = styleCodeForPoiCategory(poi.category, entry.b.styleCode);
          if (nextStyle !== entry.b.styleCode) obStyleUpdated++;
          nextBuildings[entry.idx] = {
            ...entry.b,
            name: poi.name.trim(),
            styleCode: nextStyle,
          };
          obNamedInside++;
          tileChanged = true;
        }
      }

      // Pass 2: unclaimed free POIs within 2.0 m of an unnamed fill building's edge
      const maxDistSq = NEARBY_MATCH_MARGIN_DM * NEARBY_MATCH_MARGIN_DM;
      for (let pi = 0; pi < freePois.length; pi++) {
        if (claimedPoiIdx.has(pi)) continue;
        const p = freePois[pi];
        let bestEntryIdx = -1;
        let bestDistSq = maxDistSq;
        for (let ei = 0; ei < obEntries.length; ei++) {
          const entry = obEntries[ei];
          const cur = nextBuildings[entry.idx];
          if (cur.name && cur.name.trim()) continue;
          if (
            p.xDm < entry.bbox.minX - NEARBY_MATCH_MARGIN_DM ||
            p.xDm > entry.bbox.maxX + NEARBY_MATCH_MARGIN_DM ||
            p.zDm < entry.bbox.minZ - NEARBY_MATCH_MARGIN_DM ||
            p.zDm > entry.bbox.maxZ + NEARBY_MATCH_MARGIN_DM
          ) {
            continue;
          }
          const dSq = pointToPolyEdgeDistSqDm(p.xDm, p.zDm, cur.polyDm);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestEntryIdx = entry.idx;
          }
        }
        if (bestEntryIdx >= 0) {
          const cur = nextBuildings[bestEntryIdx];
          const nextStyle = styleCodeForPoiCategory(p.category, cur.styleCode);
          if (nextStyle !== cur.styleCode) obStyleUpdated++;
          nextBuildings[bestEntryIdx] = {
            ...cur,
            name: p.name.trim(),
            styleCode: nextStyle,
          };
          claimedPoiIdx.add(pi);
          obNamedNearby++;
          tileChanged = true;
        }
      }

      if (tileChanged) {
        packChanged = true;
        tilesModified++;
        const nextTile: TileData = { ...tile, buildings: nextBuildings };
        const gz = await gzipAsync(Buffer.from(JSON.stringify(nextTile), 'utf8'), { level: 9 });
        outEntries.push({ name: entryName, data: new Uint8Array(gz) });
      } else {
        outEntries.push({ name: entryName, data: rawEntry });
      }
    }

    if (packChanged) {
      packsModified++;
      if (!dryRun) {
        await writePackAtomic(pPath, encodeMapPack(outEntries));
      }
    }
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        dryRun,
        packsChecked: packFiles.length,
        packsModified,
        tilesModified,
        obTotal,
        obNamedBefore,
        obNamedInside,
        obNamedNearby,
        obNamedAfter: obNamedBefore + obNamedInside + obNamedNearby,
        obStyleUpdated,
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
