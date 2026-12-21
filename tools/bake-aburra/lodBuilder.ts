import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  GLOBAL_MIN_X,
  GLOBAL_MIN_Z,
  SUPERTILE_SIZE_M,
  SUPERTILE_TILES,
  supertileKey,
  tileKey,
} from './geometry';
import type { LodSupertileData, LodVolume, TileData } from './types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const BLOCK_CELL_M = 50;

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

/**
 * Rebuilds distant 2x2 km LOD supertiles (lod/l_{sx}_{sz}.json.gz) only for the supertiles
 * touched by newly baked tiles. Merges buildings into ~50 m block volumes.
 */
export async function rebuildAffectedLodSupertiles(
  tilesDir: string,
  lodDir: string,
  affectedSupertiles: ReadonlyArray<{ sx: number; sz: number }>
): Promise<string[]> {
  if (affectedSupertiles.length === 0) return [];
  await fs.mkdir(lodDir, { recursive: true });
  const written: string[] = [];

  for (const { sx, sz } of affectedSupertiles) {
    const centerX = GLOBAL_MIN_X + (sx + 0.5) * SUPERTILE_SIZE_M;
    const centerZ = GLOBAL_MIN_Z + (sz + 0.5) * SUPERTILE_SIZE_M;
    const clusters = new Map<string, BlockCluster>();

    for (let dz = 0; dz < SUPERTILE_TILES; dz++) {
      for (let dx = 0; dx < SUPERTILE_TILES; dx++) {
        const ix = sx * SUPERTILE_TILES + dx;
        const iz = sz * SUPERTILE_TILES + dz;
        const tilePath = path.join(tilesDir, `t_${tileKey(ix, iz)}.json.gz`);
        let tile: TileData;
        try {
          const gz = await fs.readFile(tilePath);
          const raw = await gunzipAsync(gz);
          tile = JSON.parse(raw.toString('utf8')) as TileData;
        } catch {
          continue;
        }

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

    const id = supertileKey(sx, sz);
    const data: LodSupertileData = {
      id,
      sx,
      sz,
      centerX,
      centerZ,
      volumes,
    };
    const fileName = `l_${id}.json.gz`;
    const gz = await gzipAsync(Buffer.from(JSON.stringify(data), 'utf8'), { level: 9 });
    await fs.writeFile(path.join(lodDir, fileName), gz);
    written.push(fileName);
  }

  return written;
}
