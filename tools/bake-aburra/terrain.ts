import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import {
  BASE_SAMPLES_PER_SIDE,
  BASE_SPACING_M,
  GLOBAL_MIN_X,
  GLOBAL_MIN_Z,
  HEIGHT_BASE_M,
  HEIGHT_SAMPLES_PER_SIDE,
  HEIGHT_SPACING_M,
  SUPERTILE_COLS,
  SUPERTILE_ROWS,
  SUPERTILE_SIZE_M,
  supertileKey,
  tileKey,
  xToLng,
  zToLat,
} from './geometry';
import type { BaseTerrainIndex } from './types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const TERRARIUM_ZOOM = 14;
const TERRARIUM_TILE_PX = 256;
const TERRARIUM_URL_TEMPLATE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/14/{x}/{y}.png';

export interface DecodedTile {
  x: number;
  y: number;
  elevations: Float32Array; // 256*256 meters
}

export interface NeighborLockedEdges {
  north: Int16Array | null; // iz - 1, south row -> our row 0 (iz=0 local)
  south: Int16Array | null; // iz + 1, north row -> our row N-1
  west: Int16Array | null;  // ix - 1, east col -> our col 0
  east: Int16Array | null;  // ix + 1, west col -> our col N-1
  nw?: number | null; // (ix - 1, iz - 1) SE corner -> our [0]
  ne?: number | null; // (ix + 1, iz - 1) SW corner -> our [N-1]
  sw?: number | null; // (ix - 1, iz + 1) NE corner -> our [(N-1)*N]
  se?: number | null; // (ix + 1, iz + 1) NW corner -> our [N*N-1]
}

function lngLatToTilePixel(lng: number, lat: number, zoom: number): { tx: number; ty: number; px: number; py: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const fx = ((lng + 180) / 360) * n * TERRARIUM_TILE_PX;
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n * TERRARIUM_TILE_PX;
  const tx = Math.floor(fx / TERRARIUM_TILE_PX);
  const ty = Math.floor(fy / TERRARIUM_TILE_PX);
  return {
    tx,
    ty,
    px: fx - tx * TERRARIUM_TILE_PX,
    py: fy - ty * TERRARIUM_TILE_PX,
  };
}

function cubicHermite(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3;
  const b = p0 - 2.5 * p1 + 2.0 * p2 - 0.5 * p3;
  const c = -0.5 * p0 + 0.5 * p2;
  const d = p1;
  return ((a * t + b) * t + c) * t + d;
}

/**
 * Light 3x3 smoothing pass to reduce ~30 m DEM stair-stepping while keeping edges intact.
 */
export function smoothElevationGrid(grid: Float32Array, cols: number, rows: number, passes = 1): Float32Array {
  let src = new Float32Array(grid);
  let dst = new Float32Array(grid.length);
  for (let p = 0; p < passes; p++) {
    for (let rz = 0; rz < rows; rz++) {
      for (let cx = 0; cx < cols; cx++) {
        const idx = rz * cols + cx;
        if (rz === 0 || rz === rows - 1 || cx === 0 || cx === cols - 1) {
          dst[idx] = src[idx];
          continue;
        }
        const sum =
          src[(rz - 1) * cols + (cx - 1)] * 1 +
          src[(rz - 1) * cols + cx] * 2 +
          src[(rz - 1) * cols + (cx + 1)] * 1 +
          src[rz * cols + (cx - 1)] * 2 +
          src[idx] * 4 +
          src[rz * cols + (cx + 1)] * 2 +
          src[(rz + 1) * cols + (cx - 1)] * 1 +
          src[(rz + 1) * cols + cx] * 2 +
          src[(rz + 1) * cols + (cx + 1)] * 1;
        dst[idx] = sum / 16;
      }
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  return src;
}

export class TerrariumElevationSampler {
  private readonly cacheDir: string;
  private readonly tileCache = new Map<string, DecodedTile>();

  constructor(cacheDir: string) {
    this.cacheDir = cacheDir;
  }

  private async loadTile(tx: number, ty: number): Promise<DecodedTile> {
    const key = `${tx}_${ty}`;
    const mem = this.tileCache.get(key);
    if (mem) return mem;

    const cacheFile = path.join(this.cacheDir, 'terrarium', `${key}.png`);
    let pngBuffer: Buffer;
    try {
      pngBuffer = await fs.readFile(cacheFile);
    } catch {
      const url = TERRARIUM_URL_TEMPLATE.replace('{x}', String(tx)).replace('{y}', String(ty));
      let lastErr: unknown;
      let downloaded: Buffer | null = null;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'caldas-zona-sur-aburra-baker/1.0' },
          });
          if (!res.ok) {
            throw new Error(`Terrarium HTTP ${res.status} for ${url}`);
          }
          downloaded = Buffer.from(await res.arrayBuffer());
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 4) {
            await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)));
          }
        }
      }
      if (!downloaded) {
        throw new Error(`Failed downloading Terrarium tile ${key}: ${String(lastErr)}`);
      }
      pngBuffer = downloaded;
      await fs.mkdir(path.dirname(cacheFile), { recursive: true });
      await fs.writeFile(cacheFile, pngBuffer);
    }

    const png = PNG.sync.read(pngBuffer);
    const elevations = new Float32Array(TERRARIUM_TILE_PX * TERRARIUM_TILE_PX);
    for (let i = 0; i < TERRARIUM_TILE_PX * TERRARIUM_TILE_PX; i++) {
      const o = i * 4;
      const r = png.data[o];
      const g = png.data[o + 1];
      const b = png.data[o + 2];
      elevations[i] = r * 256 + g + b / 256 - 32768;
    }

    const decoded: DecodedTile = { x: tx, y: ty, elevations };
    this.tileCache.set(key, decoded);
    return decoded;
  }

  private async sampleGlobalPixel(gx: number, gy: number): Promise<number> {
    const n = Math.pow(2, TERRARIUM_ZOOM);
    const maxPx = n * TERRARIUM_TILE_PX - 1;
    const clampedX = Math.max(0, Math.min(maxPx, gx));
    const clampedY = Math.max(0, Math.min(maxPx, gy));
    const tx = Math.floor(clampedX / TERRARIUM_TILE_PX);
    const ty = Math.floor(clampedY / TERRARIUM_TILE_PX);
    const lx = clampedX - tx * TERRARIUM_TILE_PX;
    const ly = clampedY - ty * TERRARIUM_TILE_PX;
    const tile = await this.loadTile(tx, ty);
    return tile.elevations[ly * TERRARIUM_TILE_PX + lx];
  }

  async sampleGrid(
    minX: number,
    minZ: number,
    cols: number,
    rows: number,
    spacingM: number
  ): Promise<Float32Array> {
    const raw = new Float32Array(cols * rows);

    // Pre-fetch all tiles touched by this grid bbox
    const maxX = minX + (cols - 1) * spacingM;
    const maxZ = minZ + (rows - 1) * spacingM;
    const nw = lngLatToTilePixel(xToLng(minX - 60), zToLat(minZ - 60), TERRARIUM_ZOOM);
    const se = lngLatToTilePixel(xToLng(maxX + 60), zToLat(maxZ + 60), TERRARIUM_ZOOM);
    const minTx = Math.min(nw.tx, se.tx);
    const maxTx = Math.max(nw.tx, se.tx);
    const minTy = Math.min(nw.ty, se.ty);
    const maxTy = Math.max(nw.ty, se.ty);
    const preload: Promise<DecodedTile>[] = [];
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        preload.push(this.loadTile(tx, ty));
      }
    }
    await Promise.all(preload);

    for (let rz = 0; rz < rows; rz++) {
      const z = minZ + rz * spacingM;
      const lat = zToLat(z);
      for (let cx = 0; cx < cols; cx++) {
        const x = minX + cx * spacingM;
        const lng = xToLng(x);
        const pos = lngLatToTilePixel(lng, lat, TERRARIUM_ZOOM);
        const gxf = pos.tx * TERRARIUM_TILE_PX + pos.px;
        const gyf = pos.ty * TERRARIUM_TILE_PX + pos.py;
        const gx0 = Math.floor(gxf);
        const gy0 = Math.floor(gyf);
        const fx = gxf - gx0;
        const fy = gyf - gy0;

        // Bicubic interpolation over 4x4 neighborhood
        const rowVals = [0, 0, 0, 0];
        for (let j = -1; j <= 2; j++) {
          const p0 = await this.sampleGlobalPixel(gx0 - 1, gy0 + j);
          const p1 = await this.sampleGlobalPixel(gx0, gy0 + j);
          const p2 = await this.sampleGlobalPixel(gx0 + 1, gy0 + j);
          const p3 = await this.sampleGlobalPixel(gx0 + 2, gy0 + j);
          rowVals[j + 1] = cubicHermite(p0, p1, p2, p3, fx);
        }
        raw[rz * cols + cx] = cubicHermite(rowVals[0], rowVals[1], rowVals[2], rowVals[3], fy);
      }
    }

    return smoothElevationGrid(raw, cols, rows, 1);
  }
}

export async function writeHeightTileGz(filePath: string, gridDm: Int16Array): Promise<number> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const rawBuf = Buffer.from(gridDm.buffer, gridDm.byteOffset, gridDm.byteLength);
  const gz = await gzipAsync(rawBuf, { level: 9 });
  await fs.writeFile(filePath, gz);
  return gz.byteLength;
}

export async function readHeightTileGz(filePath: string): Promise<Int16Array | null> {
  try {
    const gz = await fs.readFile(filePath);
    const raw = await gunzipAsync(gz);
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength / 2);
  } catch {
    return null;
  }
}

export function floatMetersToHeightDm(meters: Float32Array): Int16Array {
  const out = new Int16Array(meters.length);
  for (let i = 0; i < meters.length; i++) {
    const v = meters[i];
    const dm = Math.round((v - HEIGHT_BASE_M) * 10);
    out[i] = Math.max(-32768, Math.min(32767, dm));
  }
  return out;
}

export function heightDmToFloatMeters(gridDm: Int16Array): Float32Array {
  const out = new Float32Array(gridDm.length);
  for (let i = 0; i < gridDm.length; i++) {
    out[i] = HEIGHT_BASE_M + gridDm[i] * 0.1;
  }
  return out;
}

export function detectNanInFloatGrid(grid: Float32Array): boolean {
  for (let i = 0; i < grid.length; i++) {
    if (!Number.isFinite(grid[i])) return true;
  }
  return false;
}

export function sampleHeightGridBilinear(
  heightsM: Float32Array,
  minX: number,
  minZ: number,
  cols: number,
  rows: number,
  spacingM: number,
  x: number,
  z: number
): number {
  const fx = Math.max(0, Math.min(cols - 1.0001, (x - minX) / spacingM));
  const fz = Math.max(0, Math.min(rows - 1.0001, (z - minZ) / spacingM));
  const cx = Math.floor(fx);
  const rz = Math.floor(fz);
  const tx = fx - cx;
  const tz = fz - rz;
  const i00 = rz * cols + cx;
  const i10 = i00 + 1;
  const i01 = i00 + cols;
  const i11 = i01 + 1;
  const a = heightsM[i00] * (1 - tx) + heightsM[i10] * tx;
  const b = heightsM[i01] * (1 - tx) + heightsM[i11] * tx;
  return a * (1 - tz) + b * tz;
}

export async function loadExistingNeighborEdges(
  tilesDir: string,
  ix: number,
  iz: number
): Promise<NeighborLockedEdges> {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  const [nGrid, sGrid, wGrid, eGrid, nwGrid, neGrid, swGrid, seGrid] = await Promise.all([
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix, iz - 1)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix, iz + 1)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix - 1, iz)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix + 1, iz)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix - 1, iz - 1)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix + 1, iz - 1)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix - 1, iz + 1)}.bin.gz`)),
    readHeightTileGz(path.join(tilesDir, `h_${tileKey(ix + 1, iz + 1)}.bin.gz`)),
  ]);

  let north: Int16Array | null = null;
  if (nGrid && nGrid.length === N * N) {
    north = nGrid.slice((N - 1) * N, N * N);
  }

  let south: Int16Array | null = null;
  if (sGrid && sGrid.length === N * N) {
    south = sGrid.slice(0, N);
  }

  let west: Int16Array | null = null;
  if (wGrid && wGrid.length === N * N) {
    west = new Int16Array(N);
    for (let rz = 0; rz < N; rz++) {
      west[rz] = wGrid[rz * N + (N - 1)];
    }
  }

  let east: Int16Array | null = null;
  if (eGrid && eGrid.length === N * N) {
    east = new Int16Array(N);
    for (let rz = 0; rz < N; rz++) {
      east[rz] = eGrid[rz * N];
    }
  }

  const nw = nwGrid && nwGrid.length === N * N ? nwGrid[(N - 1) * N + (N - 1)] : null;
  const ne = neGrid && neGrid.length === N * N ? neGrid[(N - 1) * N] : null;
  const sw = swGrid && swGrid.length === N * N ? swGrid[N - 1] : null;
  const se = seGrid && seGrid.length === N * N ? seGrid[0] : null;

  return { north, south, west, east, nw, ne, sw, se };
}

export function buildLockedBorderMask(edges: NeighborLockedEdges): Uint8Array {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  const mask = new Uint8Array(N * N);
  if (edges.north) {
    for (let cx = 0; cx < N; cx++) mask[cx] = 1;
  }
  if (edges.south) {
    const off = (N - 1) * N;
    for (let cx = 0; cx < N; cx++) mask[off + cx] = 1;
  }
  if (edges.west) {
    for (let rz = 0; rz < N; rz++) mask[rz * N] = 1;
  }
  if (edges.east) {
    for (let rz = 0; rz < N; rz++) mask[rz * N + (N - 1)] = 1;
  }
  if (edges.nw != null) mask[0] = 1;
  if (edges.ne != null) mask[N - 1] = 1;
  if (edges.sw != null) mask[(N - 1) * N] = 1;
  if (edges.se != null) mask[(N - 1) * N + (N - 1)] = 1;
  return mask;
}

/**
 * Applies locked neighbor edge and diagonal corner heights strictly so shared borders match
 * to 0.0 m (exact Int16 dm).
 */
export function applyLockedBordersToMeters(heightsM: Float32Array, edges: NeighborLockedEdges): void {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  if (edges.nw != null) heightsM[0] = HEIGHT_BASE_M + edges.nw * 0.1;
  if (edges.ne != null) heightsM[N - 1] = HEIGHT_BASE_M + edges.ne * 0.1;
  if (edges.sw != null) heightsM[(N - 1) * N] = HEIGHT_BASE_M + edges.sw * 0.1;
  if (edges.se != null) heightsM[(N - 1) * N + (N - 1)] = HEIGHT_BASE_M + edges.se * 0.1;
  if (edges.west) {
    for (let rz = 0; rz < N; rz++) {
      heightsM[rz * N] = HEIGHT_BASE_M + edges.west[rz] * 0.1;
    }
  }
  if (edges.east) {
    for (let rz = 0; rz < N; rz++) {
      heightsM[rz * N + (N - 1)] = HEIGHT_BASE_M + edges.east[rz] * 0.1;
    }
  }
  if (edges.north) {
    for (let cx = 0; cx < N; cx++) {
      heightsM[cx] = HEIGHT_BASE_M + edges.north[cx] * 0.1;
    }
  }
  if (edges.south) {
    const off = (N - 1) * N;
    for (let cx = 0; cx < N; cx++) {
      heightsM[off + cx] = HEIGHT_BASE_M + edges.south[cx] * 0.1;
    }
  }
}

export function applyLockedBordersToDm(gridDm: Int16Array, edges: NeighborLockedEdges): void {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  if (edges.nw != null) gridDm[0] = edges.nw;
  if (edges.ne != null) gridDm[N - 1] = edges.ne;
  if (edges.sw != null) gridDm[(N - 1) * N] = edges.sw;
  if (edges.se != null) gridDm[(N - 1) * N + (N - 1)] = edges.se;
  if (edges.west) {
    for (let rz = 0; rz < N; rz++) {
      gridDm[rz * N] = edges.west[rz];
    }
  }
  if (edges.east) {
    for (let rz = 0; rz < N; rz++) {
      gridDm[rz * N + (N - 1)] = edges.east[rz];
    }
  }
  if (edges.north) {
    for (let cx = 0; cx < N; cx++) {
      gridDm[cx] = edges.north[cx];
    }
  }
  if (edges.south) {
    const off = (N - 1) * N;
    for (let cx = 0; cx < N; cx++) {
      gridDm[off + cx] = edges.south[cx];
    }
  }
}

/**
 * Verifies exact Int16 height equality across all shared orthogonal edges and diagonal corners
 * for the given baked tiles. Each shared edge (E/S) and diagonal corner (SE/SW) is checked once.
 */
export async function verifyAllTileBorders(
  tilesDir: string,
  tileIds: ReadonlyArray<string>
): Promise<{
  checkedEdges: number;
  checkedCorners: number;
  edgeDiffs: number;
  cornerDiffs: number;
  mismatches: string[];
}> {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  const uniqueIds = Array.from(new Set(tileIds)).sort();
  const grids = new Map<string, Int16Array>();

  for (const tid of uniqueIds) {
    const g = await readHeightTileGz(path.join(tilesDir, `h_${tid}.bin.gz`));
    if (g && g.length === N * N) {
      grids.set(tid, g);
    }
  }

  let checkedEdges = 0;
  let checkedCorners = 0;
  let edgeDiffs = 0;
  let cornerDiffs = 0;
  const mismatches: string[] = [];

  for (const tid of uniqueIds) {
    const g = grids.get(tid);
    if (!g) continue;
    const [ix, iz] = tid.split('_').map(Number);

    const eastId = tileKey(ix + 1, iz);
    const eastG = grids.get(eastId);
    if (eastG) {
      checkedEdges++;
      for (let rz = 0; rz < N; rz++) {
        const a = g[rz * N + (N - 1)];
        const b = eastG[rz * N];
        if (a !== b) {
          edgeDiffs++;
          if (mismatches.length < 50) {
            mismatches.push(
              `Borde ${tid} E ${eastId} fila=${rz}: ${a} vs ${b} (${((a - b) * 0.1).toFixed(1)} m)`
            );
          }
        }
      }
    }

    const southId = tileKey(ix, iz + 1);
    const southG = grids.get(southId);
    if (southG) {
      checkedEdges++;
      for (let cx = 0; cx < N; cx++) {
        const a = g[(N - 1) * N + cx];
        const b = southG[cx];
        if (a !== b) {
          edgeDiffs++;
          if (mismatches.length < 50) {
            mismatches.push(
              `Borde ${tid} S ${southId} col=${cx}: ${a} vs ${b} (${((a - b) * 0.1).toFixed(1)} m)`
            );
          }
        }
      }
    }

    const seId = tileKey(ix + 1, iz + 1);
    const seG = grids.get(seId);
    if (seG) {
      checkedCorners++;
      const a = g[(N - 1) * N + (N - 1)];
      const b = seG[0];
      if (a !== b) {
        cornerDiffs++;
        if (mismatches.length < 50) {
          mismatches.push(
            `Esquina ${tid} SE ${seId}: ${a} vs ${b} (${((a - b) * 0.1).toFixed(1)} m)`
          );
        }
      }
    }

    const swId = tileKey(ix - 1, iz + 1);
    const swG = grids.get(swId);
    if (swG) {
      checkedCorners++;
      const a = g[(N - 1) * N];
      const b = swG[N - 1];
      if (a !== b) {
        cornerDiffs++;
        if (mismatches.length < 50) {
          mismatches.push(
            `Esquina ${tid} SW ${swId}: ${a} vs ${b} (${((a - b) * 0.1).toFixed(1)} m)`
          );
        }
      }
    }
  }

  return { checkedEdges, checkedCorners, edgeDiffs, cornerDiffs, mismatches };
}

/**
 * Generates coarse 20 m base terrain supertiles (2x2 km) and base/index.json only if missing.
 */
export async function ensureBaseTerrain(
  outputDir: string,
  sampleElevationGrid: (
    minX: number,
    minZ: number,
    cols: number,
    rows: number,
    spacingM: number
  ) => Promise<Float32Array>,
  cols = SUPERTILE_COLS,
  rows = SUPERTILE_ROWS
): Promise<BaseTerrainIndex> {
  const baseDir = path.join(outputDir, 'base');
  const indexPath = path.join(baseDir, 'index.json');
  try {
    const existing = await fs.readFile(indexPath, 'utf8');
    return JSON.parse(existing) as BaseTerrainIndex;
  } catch {
    // Missing -> generate base terrain
  }

  await fs.mkdir(baseDir, { recursive: true });
  const files: string[] = [];

  for (let sz = 0; sz < rows; sz++) {
    for (let sx = 0; sx < cols; sx++) {
      const minX = GLOBAL_MIN_X + sx * SUPERTILE_SIZE_M;
      const minZ = GLOBAL_MIN_Z + sz * SUPERTILE_SIZE_M;
      const fileName = `b_${supertileKey(sx, sz)}.bin.gz`;
      const fullPath = path.join(baseDir, fileName);
      let exists = false;
      try {
        await fs.access(fullPath);
        exists = true;
      } catch {
        exists = false;
      }
      if (!exists) {
        const meters = await sampleElevationGrid(
          minX,
          minZ,
          BASE_SAMPLES_PER_SIDE,
          BASE_SAMPLES_PER_SIDE,
          BASE_SPACING_M
        );
        if (detectNanInFloatGrid(meters)) {
          throw new Error(`NaN detected in base terrain supertile ${supertileKey(sx, sz)}`);
        }
        const dm = floatMetersToHeightDm(meters);
        await writeHeightTileGz(fullPath, dm);
      }
      files.push(fileName);
    }
  }

  const index: BaseTerrainIndex = {
    version: 1,
    tileSize: SUPERTILE_SIZE_M,
    spacing: BASE_SPACING_M,
    samplesPerSide: BASE_SAMPLES_PER_SIDE,
    heightBase: HEIGHT_BASE_M,
    gridOriginXZ: { minX: GLOBAL_MIN_X, minZ: GLOBAL_MIN_Z },
    cols,
    rows,
    files,
  };
  await fs.writeFile(indexPath, JSON.stringify(index, null, 2), 'utf8');
  return index;
}

export { HEIGHT_SPACING_M, HEIGHT_SAMPLES_PER_SIDE };
