import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import {
  estimateBuildingHeightFromGrid,
  heightDmToFloors25d,
  latLngToUtm18N,
  type BuildingHeight25dSampleGrid,
} from '../../src/world/streaming/buildingHeights25d';
import { worldXZToLatLng } from '../../src/world/streaming/labDiagnosticCapture';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  type MapPackEntryInput,
} from '../../src/world/streaming/mapPacks';
import type { AburraManifest, TileBuilding, TileData } from '../../src/world/streaming/types';
import {
  MANIFEST_CACHE_PATH,
  MANIFEST_URL,
  findCoveringSources,
  loadManifestSources,
  withRetry,
  type ManifestSource,
} from './extraer_25d';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAPS_DIR = path.resolve('public/maps/aburra');
const PACKS_DIR = path.join(MAPS_DIR, 'packs');
const MANIFEST_PATH = path.join(MAPS_DIR, 'manifest.json');

const TILE_MARGIN_25D_M = 12;
const RECHECK_MIN_AREA_M2 = 140;
const RECHECK_SAMPLE_STEP_M = 2.0;
const PRIMARY_MIN_PRESENCE = 0.35;
const SECONDARY_MIN_PRESENCE = 0.25;
const FETCH_CONCURRENCY = 16;

function polyAreaM2(polyDm: ReadonlyArray<number>): number {
  const n = polyDm.length >> 1;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyDm[i * 2] * 0.1;
    const zi = polyDm[i * 2 + 1] * 0.1;
    const xj = polyDm[j * 2] * 0.1;
    const zj = polyDm[j * 2 + 1] * 0.1;
    sum += xj * zi - xi * zj;
  }
  return Math.abs(sum) * 0.5;
}

function estimateFallbackHeightDm(areaM2: number): number {
  if (areaM2 < 45) return 32;
  if (areaM2 < 140) return 64;
  if (areaM2 < 320) return 96;
  return 75;
}

function chooseStyleCode(areaM2: number, heightDm: number, floors: number): number {
  const heightM = heightDm * 0.1;
  if (areaM2 >= 320 && heightM <= 12.5) return 4;
  if (floors >= 5 || heightM >= 15.0) return 2;
  return 0;
}

async function ensureManifest25dCache(): Promise<ManifestSource[]> {
  if (!fs.existsSync(MANIFEST_CACHE_PATH) || fs.statSync(MANIFEST_CACHE_PATH).size < 100_000) {
    const res = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      throw new Error(`No se pudo descargar el manifiesto 2.5D: HTTP ${res.status}`);
    }
    const text = await res.text();
    fs.writeFileSync(MANIFEST_CACHE_PATH, text, 'utf8');
  }
  return loadManifestSources();
}

async function sampleWindowFine(
  img: GeoTIFFImage,
  source: ManifestSource,
  reqMinE: number,
  reqMaxE: number,
  reqMinN: number,
  reqMaxN: number
): Promise<BuildingHeight25dSampleGrid | null> {
  const t = source.affineTransform;
  const d = source.dimensions;
  const px0 = Math.max(0, Math.floor((reqMinE - t.translateX) / t.scaleX));
  const px1 = Math.min(d.width, Math.ceil((reqMaxE - t.translateX) / t.scaleX));
  const py0 = Math.max(0, Math.floor((reqMaxN - t.translateY) / t.scaleY));
  const py1 = Math.min(d.height, Math.ceil((reqMinN - t.translateY) / t.scaleY));
  if (px1 <= px0 || py1 <= py0) return null;

  const actualMinE = t.translateX + px0 * t.scaleX;
  const actualMaxE = t.translateX + px1 * t.scaleX;
  const actualMaxN = t.translateY + py0 * t.scaleY;
  const actualMinN = t.translateY + py1 * t.scaleY;

  const width = Math.max(16, Math.round((actualMaxE - actualMinE) / RECHECK_SAMPLE_STEP_M));
  const height = Math.max(16, Math.round((actualMaxN - actualMinN) / RECHECK_SAMPLE_STEP_M));

  const rasters = await img.readRasters({
    window: [px0, py0, px1, py1],
    samples: [1, 2],
    width,
    height,
  });

  return {
    minE: actualMinE,
    maxN: actualMaxN,
    stepE: (actualMaxE - actualMinE) / width,
    stepN: (actualMaxN - actualMinN) / height,
    width,
    height,
    heights: rasters[0] as Float32Array,
    presence: rasters[1] as Float32Array,
  };
}

function getOrOpenImage(
  url: string,
  cache: Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>
): Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }> {
  let promise = cache.get(url);
  if (!promise) {
    promise = withRetry(`open ${url}`, async () => {
      const tiff = await fromUrl(url);
      const img = await tiff.getImage();
      return { tiff, img };
    });
    cache.set(url, promise);
  }
  return promise;
}

async function sample25dForTile(
  centerX: number,
  centerZ: number,
  tileSize: number,
  manifest: AburraManifest,
  sources: ReadonlyArray<ManifestSource>,
  imageCache: Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>
): Promise<BuildingHeight25dSampleGrid | null> {
  const half = tileSize * 0.5 + TILE_MARGIN_25D_M;
  const corners = [
    worldXZToLatLng(centerX - half, centerZ - half, manifest.origin),
    worldXZToLatLng(centerX + half, centerZ - half, manifest.origin),
    worldXZToLatLng(centerX - half, centerZ + half, manifest.origin),
    worldXZToLatLng(centerX + half, centerZ + half, manifest.origin),
  ];
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  for (const c of corners) {
    const u = latLngToUtm18N(c.lat, c.lng);
    if (u.E < minE) minE = u.E;
    if (u.E > maxE) maxE = u.E;
    if (u.N < minN) minN = u.N;
    if (u.N > maxN) maxN = u.N;
  }

  const covering = findCoveringSources(minE, maxE, minN, maxN, sources);
  if (covering.length === 0) return null;

  for (const src of covering.slice(0, 2)) {
    try {
      const { img } = await getOrOpenImage(src.url, imageCache);
      const grid = await withRetry(`window ${src.uris[0]}`, () =>
        sampleWindowFine(img, src, minE, maxE, minN, maxN)
      );
      if (!grid) continue;
      let validCount = 0;
      const p = grid.presence;
      for (let i = 0; i < p.length; i++) {
        if (Number.isFinite(p[i]) && p[i] >= SECONDARY_MIN_PRESENCE) validCount++;
      }
      if (validCount > 0 || src === covering[0]) {
        return grid;
      }
    } catch {
      // try next covering source
    }
  }
  return null;
}

interface PendingTileRecheck {
  packName: string;
  entryName: string;
  centerX: number;
  centerZ: number;
  candidates: number;
}

async function runPool<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  fn: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function main() {
  const t0 = Date.now();
  const manifest = JSON.parse(await fsp.readFile(MANIFEST_PATH, 'utf8')) as AburraManifest;
  const sources25d = await ensureManifest25dCache();
  const imageCache = new Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>();

  const packFiles = fs
    .readdirSync(PACKS_DIR)
    .filter((f) => f.startsWith('p_') && f.endsWith('.bin'))
    .sort();

  // Pass 1: Discover tiles that have >=1 fallback google_ob building with area >= 140 m²
  const recheckList: PendingTileRecheck[] = [];
  for (const packName of packFiles) {
    const pBytes = new Uint8Array(await fsp.readFile(path.join(PACKS_DIR, packName)));
    const parsed = parseMapPack(pBytes);
    for (const entryName of parsed.entries.keys()) {
      if (!entryName.startsWith('tiles/') || entryName.startsWith('tiles/h_') || !entryName.endsWith('.json.gz')) {
        continue;
      }
      const gz = readMapPackEntryCopy(parsed, entryName);
      if (!gz) continue;
      const tile = JSON.parse((await gunzipAsync(gz)).toString('utf8')) as TileData;
      let count = 0;
      for (const b of tile.buildings) {
        if (b.source !== 'google_ob') continue;
        const areaM2 = polyAreaM2(b.polyDm);
        if (areaM2 >= RECHECK_MIN_AREA_M2 && b.heightDm === estimateFallbackHeightDm(areaM2)) {
          count++;
        }
      }
      if (count > 0) {
        recheckList.push({
          packName,
          entryName,
          centerX: tile.centerX,
          centerZ: tile.centerZ,
          candidates: count,
        });
      }
    }
  }

  console.log(
    `Fase 1: ${recheckList.length} tiles con edificios google_ob fallback >= ${RECHECK_MIN_AREA_M2} m² (total candidatos=${recheckList.reduce((a, b) => a + b.candidates, 0)})`
  );

  // Pass 2: Fetch fine 2.5D raster grids concurrently for those tiles only
  const gridsByTileKey = new Map<string, BuildingHeight25dSampleGrid | null>();
  let fetched = 0;
  await runPool(recheckList, FETCH_CONCURRENCY, async (item) => {
    const grid = await sample25dForTile(
      item.centerX,
      item.centerZ,
      manifest.tileSize,
      manifest,
      sources25d,
      imageCache
    );
    gridsByTileKey.set(`${item.packName}::${item.entryName}`, grid);
    fetched++;
    if (fetched % 100 === 0 || fetched === recheckList.length) {
      console.log(`  2.5D fetched ${fetched}/${recheckList.length} tiles (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  });

  // Pass 3: Rewrite packs cleanly — stamp heightSource: '2.5d' on verified 2.5D google_ob,
  // recheck >=140m² fallbacks against fine 2.5D grid, and leave OSM buildings 100% untouched.
  let obTotal = 0;
  let stampedExisting25d = 0;
  let recoveredPrimary35 = 0;
  let recoveredSecondary25 = 0;
  let recoveredLarge320 = 0;
  let recoveredMedium140 = 0;
  let heightActuallyChanged = 0;
  let stillFallback = 0;
  let packsUpdated = 0;
  let tilesUpdated = 0;

  for (const packName of packFiles) {
    const pPath = path.join(PACKS_DIR, packName);
    const pBytes = new Uint8Array(await fsp.readFile(pPath));
    const parsed = parseMapPack(pBytes);
    const outEntries: MapPackEntryInput[] = [];
    let packChanged = false;

    for (const entryName of parsed.entries.keys()) {
      const rawEntry = readMapPackEntryCopy(parsed, entryName);
      if (!rawEntry) continue;
      if (!entryName.startsWith('tiles/') || entryName.startsWith('tiles/h_') || !entryName.endsWith('.json.gz')) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      const tile = JSON.parse((await gunzipAsync(rawEntry)).toString('utf8')) as TileData;
      const grid = gridsByTileKey.get(`${packName}::${entryName}`) ?? null;
      let tileChanged = false;

      const nextBuildings: TileBuilding[] = tile.buildings.map((b) => {
        if (b.source !== 'google_ob') {
          return b; // Preserve OSM buildings bit-for-bit
        }
        obTotal++;
        const areaM2 = polyAreaM2(b.polyDm);
        const fbHeightDm = estimateFallbackHeightDm(areaM2);

        if (b.heightDm !== fbHeightDm) {
          stampedExisting25d++;
          if (b.heightSource !== '2.5d') {
            tileChanged = true;
            return { ...b, heightSource: '2.5d' as const };
          }
          return b;
        }

        // Matches area-based fallback height. If >= 140 m², re-check against fine 2.5D grid.
        if (areaM2 >= RECHECK_MIN_AREA_M2 && grid) {
          let newHeightDm = estimateBuildingHeightFromGrid(
            b.polyDm,
            tile.centerX,
            tile.centerZ,
            manifest.origin,
            grid,
            { minPresence: PRIMARY_MIN_PRESENCE }
          );
          let usedSecondary = false;
          if (newHeightDm <= 0) {
            newHeightDm = estimateBuildingHeightFromGrid(
              b.polyDm,
              tile.centerX,
              tile.centerZ,
              manifest.origin,
              grid,
              { minPresence: SECONDARY_MIN_PRESENCE }
            );
            usedSecondary = newHeightDm > 0;
          }
          if (newHeightDm > 0) {
            if (usedSecondary) recoveredSecondary25++;
            else recoveredPrimary35++;
            if (areaM2 >= 320) recoveredLarge320++;
            else recoveredMedium140++;
            if (newHeightDm !== b.heightDm) heightActuallyChanged++;
            const newFloors = heightDmToFloors25d(newHeightDm);
            const newStyle = chooseStyleCode(areaM2, newHeightDm, newFloors);
            tileChanged = true;
            return {
              ...b,
              heightDm: newHeightDm,
              floors: newFloors,
              styleCode: newStyle,
              heightSource: '2.5d' as const,
            };
          }
        }

        stillFallback++;
        if (b.heightSource === '2.5d') {
          tileChanged = true;
          const copy = { ...b };
          delete copy.heightSource;
          return copy;
        }
        return b;
      });

      if (tileChanged) {
        packChanged = true;
        tilesUpdated++;
        const nextTile: TileData = { ...tile, buildings: nextBuildings };
        const gz = new Uint8Array(
          await gzipAsync(Buffer.from(JSON.stringify(nextTile)), { level: 9 })
        );
        outEntries.push({ name: entryName, data: gz });
      } else {
        outEntries.push({ name: entryName, data: rawEntry });
      }
    }

    if (packChanged) {
      const packed = encodeMapPack(outEntries);
      await fsp.writeFile(pPath, packed);
      packsUpdated++;
    }
  }

  console.log(
    JSON.stringify(
      {
        elapsedSec: +((Date.now() - t0) / 1000).toFixed(1),
        packsUpdated,
        tilesUpdated,
        obTotal,
        stampedExisting25d,
        recoveredPrimary35,
        recoveredSecondary25,
        recoveredLarge320,
        recoveredMedium140,
        heightActuallyChanged,
        totalWith25dNow: stampedExisting25d + recoveredPrimary35 + recoveredSecondary25,
        totalWith25dPct: +(
          ((stampedExisting25d + recoveredPrimary35 + recoveredSecondary25) / Math.max(1, obTotal)) *
          100
        ).toFixed(2),
        stillFallback,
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
