import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { decodeTileBytes } from '../../src/world/streaming/aburraReaders';
import {
  BUILDING_HEIGHTS_25D_YEAR,
  computeBuildingsOsmChecksum,
  encodeBuildingHeights25d,
  estimateBuildingHeightFromGrid,
  latLngToUtm18N,
  type BuildingHeights25dTileEntry,
} from '../../src/world/streaming/buildingHeights25d';
import { worldXZToLatLng } from '../../src/world/streaming/labDiagnosticCapture';
import { createPackAwareFetchBytes } from '../../src/world/streaming/mapPacks';
import type { AburraManifest } from '../../src/world/streaming/types';

export const GCS_BASE_URL = 'https://storage.googleapis.com/open-buildings-temporal-data/v1/';
export const MANIFEST_URL = `${GCS_BASE_URL}manifests/8f_EPSG_32618_2023_06_30.json`;
export const MANIFEST_CACHE_PATH = '/tmp/m8f.json';
const OUTPUT_PATH = path.resolve('public/maps/aburra/building_heights_25d.bin.gz');
const CONCURRENCY = 28;
const SAMPLE_STEP_M = 2.5;
const TILE_MARGIN_M = 12;
const MAX_RETRIES = 3;
const CHECKPOINT_PATH = '/tmp/bh25_checkpoint.ndjson';

export interface ManifestSource {
  uris: string[];
  affineTransform: {
    scaleX: number;
    translateX: number;
    scaleY: number;
    translateY: number;
  };
  dimensions: {
    width: number;
    height: number;
  };
  minE: number;
  maxE: number;
  minN: number;
  maxN: number;
  url: string;
}

interface TileWorkItem {
  key: string;
  ix: number;
  iz: number;
  buildingsCount: number;
  centerE: number;
  centerN: number;
  minE: number;
  maxE: number;
  minN: number;
  maxN: number;
  source: ManifestSource;
  fallbacks: ManifestSource[];
}

export function loadManifestSources(): ManifestSource[] {
  let rawJson: string;
  if (fs.existsSync(MANIFEST_CACHE_PATH) && fs.statSync(MANIFEST_CACHE_PATH).size > 100_000) {
    rawJson = fs.readFileSync(MANIFEST_CACHE_PATH, 'utf8');
  } else {
    throw new Error(
      `Manifest cache ${MANIFEST_CACHE_PATH} missing. Download ${MANIFEST_URL} first.`
    );
  }
  const m = JSON.parse(rawJson) as {
    uriPrefix: string;
    tilesets: Array<{
      sources: Array<{
        uris: string[];
        affineTransform: {
          scaleX: number;
          translateX: number;
          scaleY: number;
          translateY: number;
        };
        dimensions: { width: number; height: number };
      }>;
    }>;
  };
  const httpsPrefix = m.uriPrefix.replace('gs://open-buildings-temporal-data/v1/', GCS_BASE_URL);
  const out: ManifestSource[] = [];
  for (const s of m.tilesets[0].sources) {
    const t = s.affineTransform;
    const d = s.dimensions;
    if (!t || !d || !s.uris?.[0]) continue;
    const xA = t.translateX;
    const xB = t.translateX + d.width * t.scaleX;
    const yA = t.translateY;
    const yB = t.translateY + d.height * t.scaleY;
    out.push({
      uris: s.uris,
      affineTransform: t,
      dimensions: d,
      minE: Math.min(xA, xB),
      maxE: Math.max(xA, xB),
      minN: Math.min(yA, yB),
      maxN: Math.max(yA, yB),
      url: httpsPrefix + s.uris[0],
    });
  }
  return out;
}

export function findCoveringSources(
  minE: number,
  maxE: number,
  minN: number,
  maxN: number,
  sources: ReadonlyArray<ManifestSource>
): ManifestSource[] {
  const full: Array<{ s: ManifestSource; margin: number }> = [];
  const partial: Array<{ s: ManifestSource; overlap: number }> = [];
  for (const s of sources) {
    const ox = Math.min(maxE, s.maxE) - Math.max(minE, s.minE);
    const oy = Math.min(maxN, s.maxN) - Math.max(minN, s.minN);
    if (ox <= 0 || oy <= 0) continue;
    if (minE >= s.minE && maxE <= s.maxE && minN >= s.minN && maxN <= s.maxN) {
      const margin = Math.min(minE - s.minE, s.maxE - maxE, minN - s.minN, s.maxN - maxN);
      full.push({ s, margin });
    } else {
      partial.push({ s, overlap: ox * oy });
    }
  }
  // Prefer the 444/46c tiles that contain the tile with maximum edge margin.
  full.sort((a, b) => b.margin - a.margin);
  partial.sort((a, b) => b.overlap - a.overlap);
  return [...full.map((x) => x.s), ...partial.map((x) => x.s)];
}

export async function sampleWindow(
  img: GeoTIFFImage,
  source: ManifestSource,
  reqMinE: number,
  reqMaxE: number,
  reqMinN: number,
  reqMaxN: number
) {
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

  const width = Math.max(16, Math.round((actualMaxE - actualMinE) / SAMPLE_STEP_M));
  const height = Math.max(16, Math.round((actualMaxN - actualMinN) / SAMPLE_STEP_M));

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

export async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw new Error(`${label} failed after ${MAX_RETRIES} retries: ${String(lastErr)}`);
}

async function main() {
  const tStart = Date.now();
  const manifest = JSON.parse(
    fs.readFileSync('public/maps/aburra/manifest.json', 'utf8')
  ) as AburraManifest;
  const diskFetch = createPackAwareFetchBytes(
    async (url) => new Uint8Array(fs.readFileSync(url)),
    { maxCacheBytes: 64 * 1024 * 1024 }
  );

  const allSources = loadManifestSources();
  const work: TileWorkItem[] = [];
  const usedSourceUrls = new Set<string>();

  const half = manifest.tileSize * 0.5 + TILE_MARGIN_M;
  for (const [key, entry] of Object.entries(manifest.tiles)) {
    if (!entry.buildings || entry.buildings <= 0) continue;
    const [ixStr, izStr] = key.split('_');
    const ix = Number(ixStr);
    const iz = Number(izStr);
    const centerX = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
    const centerZ = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
    const corners = [
      worldXZToLatLng(centerX - half, centerZ - half, manifest.origin),
      worldXZToLatLng(centerX + half, centerZ - half, manifest.origin),
      worldXZToLatLng(centerX - half, centerZ + half, manifest.origin),
      worldXZToLatLng(centerX + half, centerZ + half, manifest.origin),
    ].map((ll) => latLngToUtm18N(ll.lat, ll.lng));
    const centerLL = worldXZToLatLng(centerX, centerZ, manifest.origin);
    const centerUtm = latLngToUtm18N(centerLL.lat, centerLL.lng);
    const minE = Math.min(...corners.map((c) => c.E));
    const maxE = Math.max(...corners.map((c) => c.E));
    const minN = Math.min(...corners.map((c) => c.N));
    const maxN = Math.max(...corners.map((c) => c.N));
    const covering = findCoveringSources(minE, maxE, minN, maxN, allSources);
    if (covering.length === 0) {
      throw new Error(`No 2.5D GeoTIFF source found for tile ${key}`);
    }
    usedSourceUrls.add(covering[0].url);
    work.push({
      key,
      ix,
      iz,
      buildingsCount: entry.buildings,
      centerE: centerUtm.E,
      centerN: centerUtm.N,
      minE,
      maxE,
      minN,
      maxN,
      source: covering[0],
      fallbacks: covering.slice(1, 4),
    });
  }

  // Sort by source URL then row-major so adjacent 500m tiles share COG 512x512 block hits.
  work.sort((a, b) => a.source.url.localeCompare(b.source.url) || a.iz - b.iz || a.ix - b.ix);

  const retryLow = process.argv.includes('--retry-low');
  const maxTilesArg = process.argv.find((a) => a.startsWith('--max-tiles='));
  const maxTilesThisRun = maxTilesArg ? Number(maxTilesArg.split('=')[1]) : Infinity;

  const doneMap = new Map<string, BuildingHeights25dTileEntry>();
  if (fs.existsSync(CHECKPOINT_PATH)) {
    const lines = fs.readFileSync(CHECKPOINT_PATH, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as {
          ix: number;
          iz: number;
          count: number;
          checksumOsmId: number;
          heightsDm: number[];
        };
        doneMap.set(`${rec.ix}_${rec.iz}`, {
          ix: rec.ix,
          iz: rec.iz,
          count: rec.count,
          checksumOsmId: rec.checksumOsmId,
          heightsDm: Uint16Array.from(rec.heightsDm),
        });
      } catch {
        // Ignore partial trailing line
      }
    }
  }

  const isLowMatch = (rec: BuildingHeights25dTileEntry): boolean => {
    if (rec.heightsDm.length === 0) return false;
    let m = 0;
    for (let i = 0; i < rec.heightsDm.length; i++) if (rec.heightsDm[i] > 0) m++;
    return m / rec.heightsDm.length < 0.7;
  };

  const remaining = work.filter((w) => {
    const cached = doneMap.get(w.key);
    if (!cached) return true;
    return retryLow && isLowMatch(cached);
  });
  const batch = Number.isFinite(maxTilesThisRun) ? remaining.slice(0, maxTilesThisRun) : remaining;
  const activeUrls = new Set<string>();
  for (const b of batch) {
    activeUrls.add(b.source.url);
    for (const fb of b.fallbacks) activeUrls.add(fb.url);
  }

  console.log(
    `Extracting Google Open Buildings 2.5D (${BUILDING_HEIGHTS_25D_YEAR}): ${doneMap.size} cached, ${batch.length} this run (${remaining.length} remaining / ${work.length} total, retryLow=${retryLow})...`
  );

  const imageCache = new Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>();
  const getImage = (url: string) => {
    let p = imageCache.get(url);
    if (!p) {
      p = withRetry(`open ${url}`, async () => {
        const tiff = await fromUrl(url, { allowFullFile: false });
        const img = await tiff.getImage(0);
        return { tiff, img };
      });
      imageCache.set(url, p);
    }
    return p;
  };

  if (activeUrls.size > 0) {
    await Promise.all([...activeUrls].map((u) => getImage(u)));
    console.log(`Opened ${activeUrls.size} GeoTIFF headers in ${Date.now() - tStart} ms`);
  }

  const ckptFd = fs.openSync(CHECKPOINT_PATH, 'a');
  let cursor = 0;
  let doneThisRun = 0;
  let batchBuildings = 0;
  let batchMatched = 0;
  const spotChecks: string[] = [];
  const SPOT_REGEX = /coltejer|furatena|aguinaga|vásquez|vasquez|carré|carre|alcaldía|alcaldia|comfama|catedral nuestra señora de las mercedes/i;

  const hasStrongPresenceCoverage = (grid: { heights: Float32Array; presence: Float32Array }): boolean => {
    let nonZero = 0;
    const total = grid.presence.length;
    if (total === 0) return false;
    const step = Math.max(1, Math.floor(total / 80));
    let samples = 0;
    for (let i = 0; i < total; i += step) {
      samples++;
      if (Number.isFinite(grid.presence[i]) && grid.presence[i] > 0.01) nonZero++;
    }
    return samples > 0 && nonZero / samples >= 0.35;
  };

  const processTile = async (item: TileWorkItem) => {
    const tileBytes = await diskFetch(`public/maps/aburra/tiles/t_${item.key}.json.gz`);
    const tile = await decodeTileBytes(tileBytes);
    const blds = tile.buildings;
    const heightsDm = new Uint16Array(blds.length);
    if (blds.length === 0) return;

    const { img } = await getImage(item.source.url);
    const grid = await withRetry(`read ${item.key}`, () =>
      sampleWindow(img, item.source, item.minE, item.maxE, item.minN, item.maxN)
    );
    if (!grid) return;

    let tileMatched = 0;
    for (let i = 0; i < blds.length; i++) {
      const hDm = estimateBuildingHeightFromGrid(
        blds[i].polyDm,
        tile.centerX,
        tile.centerZ,
        manifest.origin,
        grid
      );
      heightsDm[i] = hDm;
      if (hDm > 0) tileMatched++;
    }

    // S2 shard masks leave zeros inside GeoTIFF bounding rectangles along cell seams.
    // Whenever match ratio is low or coverage is sparse, try ALL overlapping GeoTIFF sources!
    const needsFallback =
      item.fallbacks.length > 0 &&
      (tileMatched / blds.length < 0.85 || !hasStrongPresenceCoverage(grid));

    if (needsFallback) {
      for (const fb of item.fallbacks) {
        const fbImg = (await getImage(fb.url)).img;
        const fg = await withRetry(`read-fb ${item.key}`, () =>
          sampleWindow(fbImg, fb, item.minE, item.maxE, item.minN, item.maxN)
        );
        if (!fg) continue;
        for (let i = 0; i < blds.length; i++) {
          if (heightsDm[i] > 0) continue;
          const hDm = estimateBuildingHeightFromGrid(
            blds[i].polyDm,
            tile.centerX,
            tile.centerZ,
            manifest.origin,
            fg
          );
          if (hDm > 0) {
            heightsDm[i] = hDm;
            tileMatched++;
          }
        }
        if (tileMatched === blds.length) break;
      }
    }

    for (let i = 0; i < blds.length; i++) {
      const b = blds[i];
      const hDm = heightsDm[i];
      if (b.name && SPOT_REGEX.test(b.name) && spotChecks.length < 18) {
        spotChecks.push(
          `  ${item.key} "${b.name}": OSM=${(b.heightDm * 0.1).toFixed(1)}m (${b.floors}p) -> 2.5D=${hDm > 0 ? (hDm * 0.1).toFixed(1) + 'm' : 'nodata'}`
        );
      }
    }

    const rec: BuildingHeights25dTileEntry = {
      ix: item.ix,
      iz: item.iz,
      count: blds.length,
      checksumOsmId: computeBuildingsOsmChecksum(blds),
      heightsDm,
    };
    doneMap.set(item.key, rec);
    fs.writeSync(
      ckptFd,
      JSON.stringify({
        ix: rec.ix,
        iz: rec.iz,
        count: rec.count,
        checksumOsmId: rec.checksumOsmId,
        heightsDm: Array.from(rec.heightsDm),
      }) + '\n'
    );

    batchBuildings += blds.length;
    batchMatched += tileMatched;
    doneThisRun++;
    if (doneThisRun % 50 === 0 || doneThisRun === batch.length) {
      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      const pct = ((batchMatched / Math.max(1, batchBuildings)) * 100).toFixed(1);
      console.log(
        `[${doneThisRun}/${batch.length}] (${doneMap.size}/${work.length} total) ${elapsed}s | batch matched ${batchMatched}/${batchBuildings} (${pct}%)`
      );
    }
  };

  try {
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= batch.length) break;
        await processTile(batch[idx]);
      }
    });
    await Promise.all(workers);
  } finally {
    fs.closeSync(ckptFd);
  }

  const stillMissing = work.filter((w) => !doneMap.has(w.key)).length;
  if (stillMissing > 0) {
    console.log(
      `Checkpoint saved (${doneMap.size}/${work.length} tiles). Re-run to finish the remaining ${stillMissing} tiles.`
    );
    return;
  }

  const entries = [...doneMap.values()];
  let totalBuildings = 0;
  let totalMatched = 0;
  for (const e of entries) {
    totalBuildings += e.heightsDm.length;
    for (let i = 0; i < e.heightsDm.length; i++) if (e.heightsDm[i] > 0) totalMatched++;
  }

  const raw = encodeBuildingHeights25d(entries, BUILDING_HEIGHTS_25D_YEAR);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, gz);

  const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
  console.log('\n=== DONE ===');
  console.log(`Tiles: ${entries.length}`);
  console.log(
    `Buildings matched: ${totalMatched} / ${totalBuildings} (${((totalMatched / Math.max(1, totalBuildings)) * 100).toFixed(1)}%)`
  );
  console.log(
    `Output: ${OUTPUT_PATH} (${(raw.byteLength / 1024).toFixed(1)} KB raw -> ${(gz.byteLength / 1024).toFixed(1)} KB gzipped)`
  );
  console.log(`Total time: ${elapsed}s`);
  if (spotChecks.length > 0) {
    console.log('\nSpot checks:');
    for (const line of spotChecks) console.log(line);
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
