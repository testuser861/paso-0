import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  applyBuildingHeights25dToTile,
  decodeBuildingHeights25d,
} from '../../src/world/streaming/buildingHeights25d';
import {
  SUPERTILE_TILE_SPAN,
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
} from '../../src/world/streaming/mapPacks';
import type {
  AburraManifest,
  LodSupertileData,
  LodVolume,
  TileData,
} from '../../src/world/streaming/types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const BLOCK_CELL_M = 50;
const MAPS_DIR = path.resolve('public/maps/aburra');
const PACKS_DIR = path.join(MAPS_DIR, 'packs');
const HEIGHTS_25D_PATH = path.join(MAPS_DIR, 'building_heights_25d.bin.gz');
const MANIFEST_PATH = path.join(MAPS_DIR, 'manifest.json');

interface BlockCluster {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minBaseYdm: number;
  heightSumWeighted: number;
  count: number;
  styleCounts: number[];
}

function buildLodSupertileFromTiles(
  sx: number,
  sz: number,
  centerX: number,
  centerZ: number,
  tiles: ReadonlyArray<TileData>
): LodSupertileData {
  const clusters = new Map<string, BlockCluster>();

  for (const tile of tiles) {
    for (const b of tile.buildings) {
      if (b.polyDm.length < 6) continue;
      let bMinX = Infinity;
      let bMaxX = -Infinity;
      let bMinZ = Infinity;
      let bMaxZ = -Infinity;
      for (let i = 0; i < b.polyDm.length; i += 2) {
        const wx = tile.centerX + b.polyDm[i] * 0.1;
        const wz = tile.centerZ + b.polyDm[i + 1] * 0.1;
        if (wx < bMinX) bMinX = wx;
        if (wx > bMaxX) bMaxX = wx;
        if (wz < bMinZ) bMinZ = wz;
        if (wz > bMaxZ) bMaxZ = wz;
      }
      const bCx = (bMinX + bMaxX) * 0.5;
      const bCz = (bMinZ + bMaxZ) * 0.5;
      const cellKey = `${Math.floor(bCx / BLOCK_CELL_M)}_${Math.floor(bCz / BLOCK_CELL_M)}`;
      let c = clusters.get(cellKey);
      if (!c) {
        c = {
          minX: bMinX,
          maxX: bMaxX,
          minZ: bMinZ,
          maxZ: bMaxZ,
          minBaseYdm: b.baseYdm,
          heightSumWeighted: 0,
          count: 0,
          styleCounts: [0, 0, 0, 0, 0, 0],
        };
        clusters.set(cellKey, c);
      } else {
        if (bMinX < c.minX) c.minX = bMinX;
        if (bMaxX > c.maxX) c.maxX = bMaxX;
        if (bMinZ < c.minZ) c.minZ = bMinZ;
        if (bMaxZ > c.maxZ) c.maxZ = bMaxZ;
        if (b.baseYdm < c.minBaseYdm) c.minBaseYdm = b.baseYdm;
      }
      c.heightSumWeighted += b.heightDm;
      c.count++;
      if (b.styleCode >= 0 && b.styleCode < 6) c.styleCounts[b.styleCode]++;
    }
  }

  const volumes: LodVolume[] = [];
  for (const c of clusters.values()) {
    let bestStyle = 0;
    let bestCount = -1;
    for (let s = 0; s < 6; s++) {
      if (c.styleCounts[s] > bestCount) {
        bestCount = c.styleCounts[s];
        bestStyle = s;
      }
    }
    const cx = (c.minX + c.maxX) * 0.5;
    const cz = (c.minZ + c.maxZ) * 0.5;
    volumes.push({
      cxDm: Math.round((cx - centerX) * 10),
      czDm: Math.round((cz - centerZ) * 10),
      widthDm: Math.max(20, Math.round((c.maxX - c.minX) * 10)),
      depthDm: Math.max(20, Math.round((c.maxZ - c.minZ) * 10)),
      baseYdm: c.minBaseYdm,
      heightDm: Math.round(c.heightSumWeighted / Math.max(1, c.count)),
      styleCode: bestStyle,
    });
  }

  return {
    id: `${sx}_${sz}`,
    sx,
    sz,
    centerX,
    centerZ,
    volumes,
  };
}

async function main() {
  const startMs = Date.now();
  const manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8')) as AburraManifest;
  const supertileSizeM = manifest.tileSize * SUPERTILE_TILE_SPAN;

  const bhGz = await fs.readFile(HEIGHTS_25D_PATH);
  const bhRaw = await gunzipAsync(bhGz);
  const ds = decodeBuildingHeights25d(new Uint8Array(bhRaw));

  const packFiles = (await fs.readdir(PACKS_DIR)).sort();
  const pPackFiles = packFiles.filter((f) => /^p_\d+_\d+\.bin$/.test(f));

  let updatedPPacks = 0;
  let updatedFPacks = 0;
  let tilesTotal = 0;
  let tilesUpdated = 0;
  let buildingsTotal = 0;
  let buildingsBaked = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;

  for (const pName of pPackFiles) {
    const match = /^p_(\d+)_(\d+)\.bin$/.exec(pName)!;
    const sx = Number(match[1]);
    const sz = Number(match[2]);
    const pPath = path.join(PACKS_DIR, pName);
    const pBytes = new Uint8Array(await fs.readFile(pPath));
    bytesBefore += pBytes.byteLength;
    const parsedP = parseMapPack(pBytes);

    const outEntries: Array<{ name: string; data: Uint8Array }> = [];
    const updatedTilesInSupertile: TileData[] = [];
    let packChanged = false;

    for (const entryName of Array.from(parsedP.entries.keys()).sort()) {
      const entryBytes = readMapPackEntryCopy(parsedP, entryName);
      if (!entryBytes) {
        throw new Error(`Missing entry ${entryName} in ${pName}`);
      }
      const tMatch = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!tMatch) {
        outEntries.push({ name: entryName, data: entryBytes });
        continue;
      }

      tilesTotal++;
      const key = `${tMatch[1]}_${tMatch[2]}`;
      const rawJson = (await gunzipAsync(entryBytes)).toString('utf8');
      const tile = JSON.parse(rawJson) as TileData;
      buildingsTotal += tile.buildings.length;

      const { tile: patched, appliedCount } = applyBuildingHeights25dToTile(tile, ds, key);
      if (appliedCount > 0) {
        // Check if anything actually changed (idempotent re-runs!)
        let actuallyModified = false;
        for (let i = 0; i < tile.buildings.length; i++) {
          const prev = tile.buildings[i];
          const next = patched.buildings[i];
          if (
            prev.heightDm !== next.heightDm ||
            prev.floors !== next.floors ||
            prev.heightSource !== next.heightSource ||
            prev.osmHeightDm !== next.osmHeightDm ||
            prev.osmFloors !== next.osmFloors
          ) {
            actuallyModified = true;
            break;
          }
        }
        buildingsBaked += appliedCount;
        updatedTilesInSupertile.push(patched);
        if (actuallyModified) {
          tilesUpdated++;
          packChanged = true;
          const gz = await gzipAsync(Buffer.from(JSON.stringify(patched), 'utf8'), { level: 9 });
          outEntries.push({ name: entryName, data: new Uint8Array(gz) });
        } else {
          outEntries.push({ name: entryName, data: entryBytes });
        }
      } else {
        updatedTilesInSupertile.push(tile);
        outEntries.push({ name: entryName, data: entryBytes });
      }
    }

    if (packChanged) {
      const encoded = encodeMapPack(outEntries);
      await fs.writeFile(pPath, encoded);
      bytesAfter += encoded.byteLength;
      updatedPPacks++;

      // Rebuild matching distant LOD supertile inside f_{sx}_{sz}.bin so horizon skyline also matches 2.5D!
      const fPath = path.join(PACKS_DIR, `f_${sx}_${sz}.bin`);
      try {
        const fBytes = new Uint8Array(await fs.readFile(fPath));
        const parsedF = parseMapPack(fBytes);
        const centerX = manifest.gridOriginXZ.minX + (sx + 0.5) * supertileSizeM;
        const centerZ = manifest.gridOriginXZ.minZ + (sz + 0.5) * supertileSizeM;
        const lodData = buildLodSupertileFromTiles(sx, sz, centerX, centerZ, updatedTilesInSupertile);
        const lodEntryName = `lod/l_${sx}_${sz}.json.gz`;
        const lodGz = await gzipAsync(Buffer.from(JSON.stringify(lodData), 'utf8'), { level: 9 });
        const fEntries: Array<{ name: string; data: Uint8Array }> = [];
        let wroteLod = false;
        for (const fn of Array.from(parsedF.entries.keys()).sort()) {
          if (fn === lodEntryName) {
            fEntries.push({ name: fn, data: new Uint8Array(lodGz) });
            wroteLod = true;
          } else {
            const fEntryBytes = readMapPackEntryCopy(parsedF, fn);
            if (!fEntryBytes) {
              throw new Error(`Missing entry ${fn} in f_${sx}_${sz}.bin`);
            }
            fEntries.push({ name: fn, data: fEntryBytes });
          }
        }
        if (!wroteLod) {
          fEntries.push({ name: lodEntryName, data: new Uint8Array(lodGz) });
        }
        await fs.writeFile(fPath, encodeMapPack(fEntries));
        updatedFPacks++;
      } catch {
        // Optional f_ pack missing for edge supertiles
      }
    } else {
      bytesAfter += pBytes.byteLength;
    }
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        year: ds.year,
        pPacksChecked: pPackFiles.length,
        updatedPPacks,
        updatedFPacks,
        tilesTotal,
        tilesUpdated,
        buildingsTotal,
        buildingsBaked,
        coveragePct: Number(((buildingsBaked / Math.max(1, buildingsTotal)) * 100).toFixed(2)),
        pPacksMbBefore: Number((bytesBefore / (1024 * 1024)).toFixed(2)),
        pPacksMbAfter: Number((bytesAfter / (1024 * 1024)).toFixed(2)),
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
