import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  decodeHeightGrid,
  parseAburraManifest,
  parseTileData,
} from '../../src/world/streaming/aburraReaders';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  SUPERTILE_TILE_SPAN,
} from '../../src/world/streaming/mapPacks';
import type {
  AburraManifest,
  DecodedHeightGrid,
  NetIndex,
  TileData,
  TileWater,
} from '../../src/world/streaming/types';

export interface DtmParams {
  spacingM: number;
  buildingDilateM: number;
  bridgeRailDilateM: number;
  urbanDensityRadiusM: number;
  urbanSmoothstep: [number, number];
  urbanGaussianSigmaM: number;
  morphOpenRadiusM: number;
  morphOpenOctagon: { axisCells: number; diagCells: number };
  morphGaussianSigmaM: number;
  maxDropM: number;
  riverWindowM: number;
  riverPercentile: number;
  riverCarveDepthM: number;
  riverBankSlope: string;
  heightBase: number;
  unit: 'cm';
  int16OffsetRef: string;
}

export const DEFAULT_DTM_PARAMS: Readonly<DtmParams> = {
  spacingM: 4,
  buildingDilateM: 6,
  bridgeRailDilateM: 12,
  urbanDensityRadiusM: 60,
  urbanSmoothstep: [0.05, 0.25],
  urbanGaussianSigmaM: 30,
  morphOpenRadiusM: 28,
  morphOpenOctagon: { axisCells: 3, diagCells: 2 },
  morphGaussianSigmaM: 8,
  maxDropM: 15,
  riverWindowM: 100,
  riverPercentile: 10,
  riverCarveDepthM: 0.5,
  riverBankSlope: '1:1.5',
  heightBase: 1300,
  unit: 'cm',
  int16OffsetRef: 'heightBase + tileOffsetsCm[tileKey]',
};

export interface BorderMismatchSummary {
  count: number;
  maxDiffCm: number;
  samples: Array<{ gx: number; gz: number; diffCm: number }>;
}

export interface MunicipalityDropStats {
  municipio: string;
  cells: number;
  loweredCells: number;
  meanDropM: number;
  p50DropM: number;
  p95DropM: number;
  maxDropM: number;
}

export interface TopDropCell {
  tile: string;
  localX: number;
  localZ: number;
  worldX: number;
  worldZ: number;
  lat: number;
  lng: number;
  dsmM: number;
  dtmM: number;
  dropM: number;
  municipio: string;
}

export interface DtmReport {
  fechaGeneracion: string;
  duracionS: number;
  mapsRoot: string;
  outDir: string;
  hashEntrada: string;
  packsLeidos: number;
  packsGenerados: number;
  tilesProcesados: number;
  tamanoNetMb: number;
  borderMismatchesH: BorderMismatchSummary;
  celdasTotales: number;
  celdasBajadas: number;
  celdasSubidas: number;
  celdasLimitadas15m: number;
  bajadaGlobal: {
    meanM: number;
    p50M: number;
    p95M: number;
    maxM: number;
  };
  cauces: {
    poligonos: number;
    lineas: number;
    celdasTalladas: number;
  };
  porMunicipio: MunicipalityDropStats[];
  top20Bajadas: TopDropCell[];
  validacion: {
    nanCount: number;
    raisedCount: number;
    overMaxDropCount: number;
    borderDiffCount: number;
  };
}

export interface DtmOptions {
  mapsRoot?: string;
  outDir?: string;
  reportMdPath?: string;
  reportJsonPath?: string;
  /** Optional subset of supertiles ("sx_sz") for deterministic tests. */
  supertiles?: string[];
  /** Optional fixed ISO timestamp for deterministic net/index.json output. */
  fechaGeneracion?: string;
  /** Skip writing markdown/json report files. */
  skipReports?: boolean;
  /** Silence console progress logs. */
  quiet?: boolean;
}

export interface DtmResult {
  netIndex: NetIndex;
  report: DtmReport;
}

export interface DtmValidationResult {
  ok: boolean;
  tilesChecked: number;
  packsChecked: number;
  nanCount: number;
  raisedCount: number;
  overMaxDropCount: number;
  borderDiffCount: number;
  maxBorderDiffCm: number;
  errors: string[];
}

const METERS_PER_DEG_LAT = 110574;

function parsePairKey(key: string): [number, number] {
  const sep = key.indexOf('_');
  return [Number(key.slice(0, sep)), Number(key.slice(sep + 1))];
}

function compareStringsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function decompressGzipIfNeeded(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const buf = zlib.gunzipSync(bytes);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return bytes;
}

function gzipDeterministic(bytes: Uint8Array): Uint8Array {
  const buf = zlib.gzipSync(bytes, { level: 6 });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (denom <= 0) return x >= edge1 ? 1 : 0;
  let t = (x - edge0) / denom;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/**
 * Computes quantile `pct` (0..100) from an array of numbers (mutates/sorts copy).
 */
function percentileValue(sorted: Float32Array | number[], pct: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const rank = (pct / 100) * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(n - 1, lo + 1);
  const frac = rank - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Exact percentile from a histogram of quantized non-negative drops in centimeters (0..1500).
 */
function histogramPercentileCm(hist: Uint32Array, total: number, pct: number): number {
  if (total === 0) return 0;
  const target = (pct / 100) * total;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return hist.length - 1;
}

/**
 * Monotonic deque 1D sliding window min or max along a single directed line.
 * Skips invalid cells (valid[idx] === 0) so unbaked exterior never corrupts tiles.
 */
function slideWindowLine(
  src: Float32Array,
  valid: Uint8Array,
  out: Float32Array,
  startX: number,
  startZ: number,
  dx: number,
  dz: number,
  length: number,
  gridW: number,
  radius: number,
  isMax: boolean,
  dequePos: Int32Array,
  dequeVal: Float32Array
): void {
  let head = 0;
  let tail = 0;
  const totalSteps = length + radius;

  for (let step = 0; step < totalSteps; step++) {
    if (step < length) {
      const gx = startX + step * dx;
      const gz = startZ + step * dz;
      const idx = gz * gridW + gx;
      if (valid[idx] !== 0) {
        const v = src[idx];
        if (isMax) {
          while (tail > head && v >= dequeVal[tail - 1]) tail--;
        } else {
          while (tail > head && v <= dequeVal[tail - 1]) tail--;
        }
        dequePos[tail] = step;
        dequeVal[tail] = v;
        tail++;
      }
    }

    const outStep = step - radius;
    if (outStep >= 0) {
      const minAllowed = outStep - radius;
      while (head < tail && dequePos[head] < minAllowed) head++;
      const ox = startX + outStep * dx;
      const oz = startZ + outStep * dz;
      const oIdx = oz * gridW + ox;
      if (valid[oIdx] !== 0) {
        out[oIdx] = head < tail ? dequeVal[head] : src[oIdx];
      } else {
        out[oIdx] = NaN;
      }
    }
  }
}

function applySeparablePass(
  src: Float32Array,
  valid: Uint8Array,
  out: Float32Array,
  width: number,
  height: number,
  dir: 'h' | 'v' | 'd1' | 'd2',
  radius: number,
  isMax: boolean,
  dequePos: Int32Array,
  dequeVal: Float32Array
): void {
  if (radius <= 0) {
    out.set(src);
    return;
  }
  if (dir === 'h') {
    for (let z = 0; z < height; z++) {
      slideWindowLine(src, valid, out, 0, z, 1, 0, width, width, radius, isMax, dequePos, dequeVal);
    }
  } else if (dir === 'v') {
    for (let x = 0; x < width; x++) {
      slideWindowLine(src, valid, out, x, 0, 0, 1, height, width, radius, isMax, dequePos, dequeVal);
    }
  } else if (dir === 'd1') {
    // (1, 1) diagonals
    for (let z = height - 1; z >= 0; z--) {
      const len = Math.min(width, height - z);
      slideWindowLine(src, valid, out, 0, z, 1, 1, len, width, radius, isMax, dequePos, dequeVal);
    }
    for (let x = 1; x < width; x++) {
      const len = Math.min(width - x, height);
      slideWindowLine(src, valid, out, x, 0, 1, 1, len, width, radius, isMax, dequePos, dequeVal);
    }
  } else {
    // (1, -1) anti-diagonals
    for (let z = 0; z < height; z++) {
      const len = Math.min(width, z + 1);
      slideWindowLine(src, valid, out, 0, z, 1, -1, len, width, radius, isMax, dequePos, dequeVal);
    }
    for (let x = 1; x < width; x++) {
      const len = Math.min(width - x, height);
      slideWindowLine(src, valid, out, x, height - 1, 1, -1, len, width, radius, isMax, dequePos, dequeVal);
    }
  }
}

/**
 * Octagon morphological erosion (min) using separable H, V, D1, D2 passes.
 * For axisCells=3, diagCells=2 on a 4 m grid: apothem = 7 cells (28 m) axially and ~7.07 diagonally.
 */
export function computeOctagonErosion(
  src: Float32Array,
  valid: Uint8Array,
  tmp: Float32Array,
  out: Float32Array,
  width: number,
  height: number,
  axisCells = 3,
  diagCells = 2
): void {
  const maxLen = Math.max(width, height);
  const dequePos = new Int32Array(maxLen + Math.max(axisCells, diagCells) + 4);
  const dequeVal = new Float32Array(maxLen + Math.max(axisCells, diagCells) + 4);
  applySeparablePass(src, valid, tmp, width, height, 'h', axisCells, false, dequePos, dequeVal);
  applySeparablePass(tmp, valid, out, width, height, 'v', axisCells, false, dequePos, dequeVal);
  applySeparablePass(out, valid, tmp, width, height, 'd1', diagCells, false, dequePos, dequeVal);
  applySeparablePass(tmp, valid, out, width, height, 'd2', diagCells, false, dequePos, dequeVal);
}

/**
 * Octagon morphological dilation (max) using separable H, V, D1, D2 passes.
 */
export function computeOctagonDilation(
  src: Float32Array,
  valid: Uint8Array,
  tmp: Float32Array,
  out: Float32Array,
  width: number,
  height: number,
  axisCells = 3,
  diagCells = 2
): void {
  const maxLen = Math.max(width, height);
  const dequePos = new Int32Array(maxLen + Math.max(axisCells, diagCells) + 4);
  const dequeVal = new Float32Array(maxLen + Math.max(axisCells, diagCells) + 4);
  applySeparablePass(src, valid, tmp, width, height, 'h', axisCells, true, dequePos, dequeVal);
  applySeparablePass(tmp, valid, out, width, height, 'v', axisCells, true, dequePos, dequeVal);
  applySeparablePass(out, valid, tmp, width, height, 'd1', diagCells, true, dequePos, dequeVal);
  applySeparablePass(tmp, valid, out, width, height, 'd2', diagCells, true, dequePos, dequeVal);
}

/**
 * Normalized separable Gaussian blur skipping invalid cells.
 */
export function computeGaussianBlur(
  src: Float32Array,
  valid: Uint8Array,
  tmp: Float32Array,
  out: Float32Array,
  width: number,
  height: number,
  sigmaCells: number
): void {
  const radius = Math.max(1, Math.ceil(sigmaCells * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  const inv2s2 = 1 / (2 * sigmaCells * sigmaCells);
  for (let i = -radius; i <= radius; i++) {
    kernel[i + radius] = Math.exp(-i * i * inv2s2);
  }

  // Horizontal pass
  for (let z = 0; z < height; z++) {
    const rowOff = z * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (valid[idx] === 0) {
        tmp[idx] = NaN;
        continue;
      }
      const kStart = Math.max(-radius, -x);
      const kEnd = Math.min(radius, width - 1 - x);
      let sum = 0;
      let wSum = 0;
      for (let k = kStart; k <= kEnd; k++) {
        const nIdx = idx + k;
        if (valid[nIdx] !== 0) {
          const w = kernel[k + radius];
          sum += src[nIdx] * w;
          wSum += w;
        }
      }
      tmp[idx] = wSum > 0 ? sum / wSum : src[idx];
    }
  }

  // Vertical pass
  for (let z = 0; z < height; z++) {
    const rowOff = z * width;
    const kStart = Math.max(-radius, -z);
    const kEnd = Math.min(radius, height - 1 - z);
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (valid[idx] === 0) {
        out[idx] = NaN;
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let k = kStart; k <= kEnd; k++) {
        const nIdx = (z + k) * width + x;
        if (valid[nIdx] !== 0) {
          const w = kernel[k + radius];
          sum += tmp[nIdx] * w;
          wSum += w;
        }
      }
      out[idx] = wSum > 0 ? sum / wSum : tmp[idx];
    }
  }
}

/**
 * Computes urban building footprint density in an exact Euclidean disk of radius `radiusCells`
 * using a sliding row-prefix-sum ring buffer (low memory, exact disk).
 */
function computeUrbanWeight(
  bldgMask: Uint8Array,
  valid: Uint8Array,
  outWeight: Float32Array,
  tmpBlur: Float32Array,
  width: number,
  height: number,
  radiusCells: number,
  edge0: number,
  edge1: number,
  sigmaCells: number
): void {
  const chord = new Int32Array(radiusCells * 2 + 1);
  for (let dy = -radiusCells; dy <= radiusCells; dy++) {
    chord[dy + radiusCells] = Math.floor(Math.sqrt(radiusCells * radiusCells - dy * dy));
  }

  const rowStride = width + 1;
  const ringCount = radiusCells * 2 + 1;
  const bldgPrefix = new Int32Array(ringCount * rowStride);
  const validPrefix = new Int32Array(ringCount * rowStride);

  const fillPrefixRow = (z: number) => {
    const slot = ((z % ringCount) + ringCount) % ringCount;
    const pOff = slot * rowStride;
    const srcOff = z * width;
    let bAcc = 0;
    let vAcc = 0;
    bldgPrefix[pOff] = 0;
    validPrefix[pOff] = 0;
    for (let x = 0; x < width; x++) {
      bAcc += bldgMask[srcOff + x];
      vAcc += valid[srcOff + x];
      bldgPrefix[pOff + x + 1] = bAcc;
      validPrefix[pOff + x + 1] = vAcc;
    }
  };

  // Pre-fill initial rows [0 .. min(height-1, radiusCells)]
  const initMax = Math.min(height - 1, radiusCells);
  for (let z = 0; z <= initMax; z++) {
    fillPrefixRow(z);
  }

  for (let z = 0; z < height; z++) {
    const nextRow = z + radiusCells;
    if (nextRow > initMax && nextRow < height) {
      fillPrefixRow(nextRow);
    }

    const rowOff = z * width;
    const dyMin = Math.max(-radiusCells, -z);
    const dyMax = Math.min(radiusCells, height - 1 - z);

    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (valid[idx] === 0) {
        outWeight[idx] = 0;
        continue;
      }
      let bSum = 0;
      let vSum = 0;
      for (let dy = dyMin; dy <= dyMax; dy++) {
        const hw = chord[dy + radiusCells];
        const x0 = x - hw;
        const x1 = x + hw + 1;
        const c0 = x0 < 0 ? 0 : x0;
        const c1 = x1 > width ? width : x1;
        const slot = (((z + dy) % ringCount) + ringCount) % ringCount;
        const pOff = slot * rowStride;
        bSum += bldgPrefix[pOff + c1] - bldgPrefix[pOff + c0];
        vSum += validPrefix[pOff + c1] - validPrefix[pOff + c0];
      }
      const density = vSum > 0 ? bSum / vSum : 0;
      outWeight[idx] = smoothstep(edge0, edge1, density);
    }
  }

  // Smooth urban weight with Gaussian sigma=30 m
  computeGaussianBlur(outWeight, valid, tmpBlur, outWeight, width, height, sigmaCells);
}

/**
 * Scanline fills a polygon (in local grid coordinates) into a Uint8Array mask.
 */
function rasterizePolygonMask(
  polyGridXZ: number[],
  mask: Uint8Array,
  width: number,
  height: number
): void {
  const n = polyGridXZ.length >> 1;
  if (n < 3) return;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const px = polyGridXZ[i * 2];
    const pz = polyGridXZ[i * 2 + 1];
    cx += px;
    cz += pz;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const z0 = Math.max(0, Math.ceil(minZ));
  const z1 = Math.min(height - 1, Math.floor(maxZ));
  const xs: number[] = [];
  let filledAny = false;

  for (let z = z0; z <= z1; z++) {
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = polyGridXZ[i * 2];
      const zi = polyGridXZ[i * 2 + 1];
      const xj = polyGridXZ[j * 2];
      const zj = polyGridXZ[j * 2 + 1];
      if ((zi > z) !== (zj > z)) {
        const ix = xi + ((z - zi) * (xj - xi)) / (zj - zi);
        xs.push(ix);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = z * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k]));
      const x1 = Math.min(width - 1, Math.floor(xs[k + 1]));
      for (let x = x0; x <= x1; x++) {
        mask[rowOff + x] = 1;
        filledAny = true;
      }
    }
  }

  // Ensure very small buildings (< 4 m) still mark their nearest cell
  if (!filledAny && maxX >= 0 && minX <= width - 1 && maxZ >= 0 && minZ <= height - 1) {
    const gx = Math.max(0, Math.min(width - 1, Math.round(cx / n)));
    const gz = Math.max(0, Math.min(height - 1, Math.round(cz / n)));
    mask[gz * width + gx] = 1;
  }
}

/**
 * Marks all grid cells within Euclidean radius `radiusCells` of a polyline segment list.
 */
function rasterizePolylineCapsule(
  ptsGridXZ: number[],
  mask: Uint8Array,
  width: number,
  height: number,
  radiusCells: number
): void {
  const n = ptsGridXZ.length >> 1;
  if (n === 0) return;
  const rSq = radiusCells * radiusCells;
  if (n === 1) {
    const px = ptsGridXZ[0];
    const pz = ptsGridXZ[1];
    const x0 = Math.max(0, Math.floor(px - radiusCells));
    const x1 = Math.min(width - 1, Math.ceil(px + radiusCells));
    const z0 = Math.max(0, Math.floor(pz - radiusCells));
    const z1 = Math.min(height - 1, Math.ceil(pz + radiusCells));
    for (let z = z0; z <= z1; z++) {
      const dz = z - pz;
      for (let x = x0; x <= x1; x++) {
        const dx = x - px;
        if (dx * dx + dz * dz <= rSq) mask[z * width + x] = 1;
      }
    }
    return;
  }

  for (let i = 0; i < n - 1; i++) {
    const ax = ptsGridXZ[i * 2];
    const az = ptsGridXZ[i * 2 + 1];
    const bx = ptsGridXZ[(i + 1) * 2];
    const bz = ptsGridXZ[(i + 1) * 2 + 1];
    const abx = bx - ax;
    const abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - radiusCells));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radiusCells));
    const z0 = Math.max(0, Math.floor(Math.min(az, bz) - radiusCells));
    const z1 = Math.min(height - 1, Math.ceil(Math.max(az, bz) + radiusCells));
    for (let z = z0; z <= z1; z++) {
      const rowOff = z * width;
      for (let x = x0; x <= x1; x++) {
        let t = 0;
        if (abLenSq > 1e-8) {
          t = ((x - ax) * abx + (z - az) * abz) / abLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        const dx = x - (ax + t * abx);
        const dz = z - (az + t * abz);
        if (dx * dx + dz * dz <= rSq) {
          mask[rowOff + x] = 1;
        }
      }
    }
  }
}

/**
 * Dilates binary mask by exact Euclidean radius `radiusCells`.
 */
function dilateBinaryMaskDisk(
  src: Uint8Array,
  out: Uint8Array,
  width: number,
  height: number,
  radiusCells: number
): void {
  const offsets: Array<[number, number]> = [];
  const rCeil = Math.ceil(radiusCells);
  const rSq = radiusCells * radiusCells;
  for (let dz = -rCeil; dz <= rCeil; dz++) {
    for (let dx = -rCeil; dx <= rCeil; dx++) {
      if (dx * dx + dz * dz <= rSq) offsets.push([dx, dz]);
    }
  }
  for (let z = 0; z < height; z++) {
    const rowOff = z * width;
    for (let x = 0; x < width; x++) {
      if (src[rowOff + x] === 0) continue;
      for (let k = 0; k < offsets.length; k++) {
        const nx = x + offsets[k][0];
        const nz = z + offsets[k][1];
        if (nx >= 0 && nx < width && nz >= 0 && nz < height) {
          out[nz * width + nx] = 1;
        }
      }
    }
  }
}

/**
 * Computes a monotonically non-increasing downstream water surface profile using the
 * given percentile (default 10th) of DTM elevations inside sliding `windowM` windows.
 */
export function computeMonotoneWaterProfile(
  stationsS: ReadonlyArray<number>,
  samples: ReadonlyArray<{ s: number; y: number }>,
  windowM = 100,
  percentile = 10
): number[] {
  const n = stationsS.length;
  if (n === 0) return [];
  if (samples.length === 0) return new Array<number>(n).fill(NaN);

  const halfWin = windowM * 0.5;
  const raw: number[] = new Array<number>(n);
  const scratch: number[] = [];

  for (let i = 0; i < n; i++) {
    const s0 = stationsS[i] - halfWin;
    const s1 = stationsS[i] + halfWin;
    scratch.length = 0;
    for (let k = 0; k < samples.length; k++) {
      const sp = samples[k];
      if (sp.s >= s0 && sp.s <= s1 && Number.isFinite(sp.y)) {
        scratch.push(sp.y);
      }
    }
    if (scratch.length === 0) {
      // Fallback: nearest sample
      let bestY = samples[0].y;
      let bestD = Infinity;
      for (let k = 0; k < samples.length; k++) {
        const d = Math.abs(samples[k].s - stationsS[i]);
        if (d < bestD && Number.isFinite(samples[k].y)) {
          bestD = d;
          bestY = samples[k].y;
        }
      }
      raw[i] = bestY;
    } else {
      scratch.sort((a, b) => a - b);
      raw[i] = percentileValue(scratch, percentile);
    }
  }

  // Enforce downstream monotonicity (non-increasing along s)
  const mono: number[] = new Array<number>(n);
  mono[0] = raw[0];
  for (let i = 1; i < n; i++) {
    mono[i] = Math.min(mono[i - 1], raw[i]);
  }
  return mono;
}

function interpolateProfile(stationsS: ReadonlyArray<number>, profileY: ReadonlyArray<number>, s: number): number {
  const n = stationsS.length;
  if (n === 0) return NaN;
  if (n === 1 || s <= stationsS[0]) return profileY[0];
  if (s >= stationsS[n - 1]) return profileY[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (stationsS[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = stationsS[hi] - stationsS[lo];
  const t = span > 1e-6 ? (s - stationsS[lo]) / span : 0;
  return profileY[lo] * (1 - t) + profileY[hi] * t;
}

function buildStations(sMin: number, sMax: number, stepM = 25): number[] {
  if (sMax <= sMin) return [sMin];
  const out: number[] = [];
  for (let s = sMin; s < sMax; s += stepM) {
    out.push(s);
  }
  out.push(sMax);
  return out;
}

function computeMajorAxis(ptsXZ: ReadonlyArray<number>): { cx: number; cz: number; ux: number; uz: number } {
  const n = ptsXZ.length >> 1;
  if (n < 2) return { cx: ptsXZ[0] ?? 0, cz: ptsXZ[1] ?? 0, ux: 1, uz: 0 };
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += ptsXZ[i * 2];
    cz += ptsXZ[i * 2 + 1];
  }
  cx /= n;
  cz /= n;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (let i = 0; i < n; i++) {
    const dx = ptsXZ[i * 2] - cx;
    const dz = ptsXZ[i * 2 + 1] - cz;
    sxx += dx * dx;
    szz += dz * dz;
    sxz += dx * dz;
  }
  const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  return { cx, cz, ux: Math.cos(theta), uz: Math.sin(theta) };
}

function rasterizePolygonCells(polyGridXZ: number[], width: number, height: number, outIdx: number[]): void {
  const n = polyGridXZ.length >> 1;
  if (n < 3) return;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const pz = polyGridXZ[i * 2 + 1];
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const z0 = Math.max(0, Math.ceil(minZ));
  const z1 = Math.min(height - 1, Math.floor(maxZ));
  const xs: number[] = [];
  for (let z = z0; z <= z1; z++) {
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = polyGridXZ[i * 2];
      const zi = polyGridXZ[i * 2 + 1];
      const xj = polyGridXZ[j * 2];
      const zj = polyGridXZ[j * 2 + 1];
      if ((zi > z) !== (zj > z)) {
        xs.push(xi + ((z - zi) * (xj - xi)) / (zj - zi));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = z * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k]));
      const x1 = Math.min(width - 1, Math.floor(xs[k + 1]));
      for (let x = x0; x <= x1; x++) {
        outIdx.push(rowOff + x);
      }
    }
  }
}

interface WaterLineEntry {
  osmId: number;
  widthM: number;
  ptsGridXZ: number[];
}

interface WaterPolyEntry {
  osmId: number;
  ringsGridXZ: number[][];
}

/**
 * Stitches polyline segments sharing the same osmId into continuous ordered chains
 * when endpoints fall within `snapCells`.
 */
function stitchWaterChains(segments: WaterLineEntry[], snapCells = 0.75): WaterLineEntry[] {
  const remaining = segments.map((s) => ({
    widthM: s.widthM,
    osmId: s.osmId,
    pts: s.ptsGridXZ.slice(),
  }));
  const chains: WaterLineEntry[] = [];
  const snapSq = snapCells * snapCells;

  const distSq = (ax: number, az: number, bx: number, bz: number) => {
    const dx = ax - bx;
    const dz = az - bz;
    return dx * dx + dz * dz;
  };

  while (remaining.length > 0) {
    const seed = remaining.shift()!;
    let merged = true;
    while (merged && remaining.length > 0) {
      merged = false;
      const sx = seed.pts[0];
      const sz = seed.pts[1];
      const ex = seed.pts[seed.pts.length - 2];
      const ez = seed.pts[seed.pts.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        const csx = cand.pts[0];
        const csz = cand.pts[1];
        const cex = cand.pts[cand.pts.length - 2];
        const cez = cand.pts[cand.pts.length - 1];
        if (distSq(ex, ez, csx, csz) <= snapSq) {
          for (let k = 2; k < cand.pts.length; k++) seed.pts.push(cand.pts[k]);
          if (cand.widthM > seed.widthM) seed.widthM = cand.widthM;
          remaining.splice(i, 1);
          merged = true;
          break;
        }
        if (distSq(cex, cez, sx, sz) <= snapSq) {
          const prefix = cand.pts.slice(0, cand.pts.length - 2);
          seed.pts = prefix.concat(seed.pts);
          if (cand.widthM > seed.widthM) seed.widthM = cand.widthM;
          remaining.splice(i, 1);
          merged = true;
          break;
        }
        if (distSq(ex, ez, cex, cez) <= snapSq) {
          for (let k = cand.pts.length - 4; k >= 0; k -= 2) {
            seed.pts.push(cand.pts[k], cand.pts[k + 1]);
          }
          if (cand.widthM > seed.widthM) seed.widthM = cand.widthM;
          remaining.splice(i, 1);
          merged = true;
          break;
        }
        if (distSq(csx, csz, sx, sz) <= snapSq) {
          const rev: number[] = [];
          for (let k = cand.pts.length - 2; k >= 2; k -= 2) {
            rev.push(cand.pts[k], cand.pts[k + 1]);
          }
          seed.pts = rev.concat(seed.pts);
          if (cand.widthM > seed.widthM) seed.widthM = cand.widthM;
          remaining.splice(i, 1);
          merged = true;
          break;
        }
      }
    }
    chains.push({ osmId: seed.osmId, widthM: seed.widthM, ptsGridXZ: seed.pts });
  }
  return chains;
}

/**
 * Loads a tile's height grid and JSON data from its supertile pack (or loose fallback).
 */
class PackReader {
  private readonly cache = new Map<string, ReturnType<typeof parseMapPack> | null>();
  private readonly packHash = crypto.createHash('sha1');
  private readonly hashedPacks = new Set<string>();
  public packsReadCount = 0;

  constructor(private readonly mapsRoot: string) {}

  private getPack(sx: number, sz: number): ReturnType<typeof parseMapPack> | null {
    const fileName = `p_${sx}_${sz}.bin`;
    if (this.cache.has(fileName)) return this.cache.get(fileName)!;
    const packPath = path.join(this.mapsRoot, 'packs', fileName);
    if (!fs.existsSync(packPath)) {
      this.cache.set(fileName, null);
      return null;
    }
    const buf = fs.readFileSync(packPath);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    if (!this.hashedPacks.has(fileName)) {
      this.hashedPacks.add(fileName);
      this.packHash.update(fileName);
      this.packHash.update(bytes);
      this.packsReadCount++;
    }
    const parsed = parseMapPack(bytes);
    this.cache.set(fileName, parsed);
    return parsed;
  }

  public prehashPacks(supertileKeys: ReadonlyArray<string>): void {
    const sorted = [...supertileKeys].sort(compareStringsAsc);
    for (const sk of sorted) {
      const [sx, sz] = parsePairKey(sk);
      this.getPack(sx, sz);
    }
  }

  public getInputHashHex(): string {
    return this.packHash.digest('hex');
  }

  public getReadPackFiles(): string[] {
    return Array.from(this.hashedPacks).sort(compareStringsAsc);
  }

  public readHeightGrid(ix: number, iz: number, samplesPerSide: number, heightBase: number): DecodedHeightGrid {
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const entryName = `tiles/h_${ix}_${iz}.bin.gz`;
    const pack = this.getPack(sx, sz);
    let gzBytes: Uint8Array | null = null;
    if (pack) {
      gzBytes = readMapPackEntryCopy(pack, entryName);
    }
    if (!gzBytes) {
      const loosePath = path.join(this.mapsRoot, entryName);
      if (!fs.existsSync(loosePath)) {
        throw new Error(`No se encontró ${entryName} en pack p_${sx}_${sz}.bin ni archivo suelto.`);
      }
      const buf = fs.readFileSync(loosePath);
      gzBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      if (!this.hashedPacks.has(entryName)) {
        this.hashedPacks.add(entryName);
        this.packHash.update(entryName);
        this.packHash.update(gzBytes);
      }
    }
    const raw = decompressGzipIfNeeded(gzBytes);
    return decodeHeightGrid(raw, samplesPerSide, heightBase);
  }

  public readTileData(ix: number, iz: number): TileData {
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const entryName = `tiles/t_${ix}_${iz}.json.gz`;
    const pack = this.getPack(sx, sz);
    let gzBytes: Uint8Array | null = null;
    if (pack) {
      gzBytes = readMapPackEntryCopy(pack, entryName);
    }
    if (!gzBytes) {
      const loosePath = path.join(this.mapsRoot, entryName);
      if (!fs.existsSync(loosePath)) {
        throw new Error(`No se encontró ${entryName} en pack p_${sx}_${sz}.bin ni archivo suelto.`);
      }
      const buf = fs.readFileSync(loosePath);
      gzBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const raw = decompressGzipIfNeeded(gzBytes);
    const text = new TextDecoder('utf-8').decode(raw);
    return parseTileData(text);
  }
}

function getMunicipioAtLocal(
  tile: TileData,
  tileSize: number,
  municipalities: ReadonlyArray<string>,
  localX: number,
  localZ: number
): string {
  const bg = tile.boundaryGrid;
  if (!bg || bg.cols <= 0 || bg.rows <= 0 || bg.cellSizeM <= 0) return tile.region;
  const half = tileSize * 0.5;
  const gx = Math.max(0, Math.min(bg.cols - 1, Math.floor((localX + half) / bg.cellSizeM)));
  const gz = Math.max(0, Math.min(bg.rows - 1, Math.floor((localZ + half) / bg.cellSizeM)));
  const id = bg.municipalityIds[gz * bg.cols + gx] ?? -1;
  const name = id >= 0 && id < municipalities.length ? municipalities[id].trim() : '';
  return name || tile.region;
}

function xToLng(x: number, origin: { lat: number; lng: number }): number {
  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return origin.lng + x / metersPerDegLng;
}

function zToLat(z: number, origin: { lat: number; lng: number }): number {
  return origin.lat - z / METERS_PER_DEG_LAT;
}

function formatReportMarkdown(r: DtmReport): string {
  const lines: string[] = [];
  lines.push('# Reporte DTM Global — Fase 1 (Red Vial)');
  lines.push('');
  lines.push(`- **Fecha**: \`${r.fechaGeneracion}\``);
  lines.push(`- **Tiempo total**: \`${r.duracionS.toFixed(1)} s\``);
  lines.push(`- **Tamaño \`public/maps/aburra/net/\`**: \`${r.tamanoNetMb.toFixed(2)} MB\` (\`${r.packsGenerados}\` packs \`n_*.bin\` + \`index.json\`)`);
  lines.push(`- **Tiles procesados**: \`${r.tilesProcesados}\` (packs leídos: \`${r.packsLeidos}\`)`);
  lines.push(`- **Hash de entrada (SHA-1)**: \`${r.hashEntrada}\``);
  lines.push(`- **Discrepancias en bordes de \`h_\` promediadas**: \`${r.borderMismatchesH.count}\` (máx \`${r.borderMismatchesH.maxDiffCm} cm\`)`);
  lines.push('');
  lines.push('## Validación de invariantes del DTM');
  lines.push('');
  lines.push(`- Celdas totales: \`${r.celdasTotales}\``);
  lines.push(`- Celdas bajadas (> 0 cm): \`${r.celdasBajadas}\` (\`${((r.celdasBajadas / Math.max(1, r.celdasTotales)) * 100).toFixed(2)}%\`)`);
  lines.push(`- Celdas limitadas al tope de 15 m: \`${r.celdasLimitadas15m}\``);
  lines.push(`- Bajada global: media \`${r.bajadaGlobal.meanM.toFixed(3)} m\` | p50 \`${r.bajadaGlobal.p50M.toFixed(3)} m\` | p95 \`${r.bajadaGlobal.p95M.toFixed(3)} m\` | máx \`${r.bajadaGlobal.maxM.toFixed(3)} m\``);
  lines.push(`- Cauces procesados: \`${r.cauces.poligonos}\` polígonos, \`${r.cauces.lineas}\` líneas, \`${r.cauces.celdasTalladas}\` celdas talladas`);
  lines.push(`- NaN: \`${r.validacion.nanCount}\` | Subidas (\`d_ > h_\`): \`${r.validacion.raisedCount}\` | Bajadas > 15 m: \`${r.validacion.overMaxDropCount}\` | Diferencias de borde \`d_\`: \`${r.validacion.borderDiffCount}\``);
  lines.push('');
  lines.push('## Estadísticas de bajada por municipio');
  lines.push('');
  lines.push('| Municipio | Celdas | Bajadas | % bajadas | Media (m) | p50 (m) | p95 (m) | Máx (m) |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const m of r.porMunicipio) {
    const pct = ((m.loweredCells / Math.max(1, m.cells)) * 100).toFixed(1);
    lines.push(
      `| ${m.municipio} | ${m.cells} | ${m.loweredCells} | ${pct}% | ${m.meanDropM.toFixed(3)} | ${m.p50DropM.toFixed(2)} | ${m.p95DropM.toFixed(2)} | ${m.maxDropM.toFixed(2)} |`
    );
  }
  lines.push('');
  lines.push('## Top 20 celdas más bajadas');
  lines.push('');
  lines.push('| # | Tile | Municipio | Local (x, z) | (lat, lng) | DSM (m) | DTM (m) | Bajada (m) |');
  lines.push('|---:|---|---|---|---:|---:|---:|---:|');
  r.top20Bajadas.forEach((c, idx) => {
    lines.push(
      `| ${idx + 1} | \`${c.tile}\` | ${c.municipio} | (${c.localX.toFixed(0)}, ${c.localZ.toFixed(0)}) | (${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}) | ${c.dsmM.toFixed(2)} | ${c.dtmM.toFixed(2)} | ${c.dropM.toFixed(2)} |`
    );
  });
  lines.push('');
  return lines.join('\n');
}

export function generateDtm(options: DtmOptions = {}): DtmResult {
  const tStart = Date.now();
  const mapsRoot = path.resolve(options.mapsRoot ?? path.join(process.cwd(), 'public/maps/aburra'));
  const outDir = path.resolve(options.outDir ?? path.join(mapsRoot, 'net'));
  const log = options.quiet ? () => {} : (msg: string) => console.log(`[red-vial/dtm] ${msg}`);

  const manifestPath = path.join(mapsRoot, 'manifest.json');
  const manifest: AburraManifest = parseAburraManifest(fs.readFileSync(manifestPath, 'utf8'));
  const spacing = manifest.heightSpacing; // 4 m
  const cellsPerTile = Math.round(manifest.tileSize / spacing); // 125
  const samplesPerSide = cellsPerTile + 1; // 126
  const heightBase = manifest.heightBase; // 1300

  // Select tiles (all baked tiles, or restricted to requested supertiles)
  const supertileFilter = options.supertiles ? new Set(options.supertiles) : null;
  const tileKeys = Object.keys(manifest.tiles)
    .filter((k) => {
      if (!supertileFilter) return true;
      const [ix, iz] = parsePairKey(k);
      const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
      const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
      return supertileFilter.has(`${sx}_${sz}`);
    })
    .sort(compareStringsAsc);

  if (tileKeys.length === 0) {
    throw new Error('No hay tiles seleccionados para generar DTM.');
  }

  // Compute grid bounds in tile coordinates (0..cols-1, 0..rows-1 for full valley)
  let minTx = 0;
  let maxTx = manifest.cols - 1;
  let minTz = 0;
  let maxTz = manifest.rows - 1;
  if (supertileFilter) {
    minTx = Infinity;
    maxTx = -Infinity;
    minTz = Infinity;
    maxTz = -Infinity;
    for (const k of tileKeys) {
      const [ix, iz] = parsePairKey(k);
      if (ix < minTx) minTx = ix;
      if (ix > maxTx) maxTx = ix;
      if (iz < minTz) minTz = iz;
      if (iz > maxTz) maxTz = iz;
    }
  }

  const gridColsTiles = maxTx - minTx + 1;
  const gridRowsTiles = maxTz - minTz + 1;
  const gridW = gridColsTiles * cellsPerTile + 1;
  const gridH = gridRowsTiles * cellsPerTile + 1;
  const totalCells = gridW * gridH;
  const gridOriginCellX = minTx * cellsPerTile;
  const gridOriginCellZ = minTz * cellsPerTile;

  log(`Mosaico global: ${gridW}x${gridH} (${totalCells.toLocaleString('es-CO')} celdas, ${tileKeys.length} tiles)`);

  const supertileKeysSet = new Set<string>();
  for (const k of tileKeys) {
    const [ix, iz] = parsePairKey(k);
    supertileKeysSet.add(`${Math.floor(ix / SUPERTILE_TILE_SPAN)}_${Math.floor(iz / SUPERTILE_TILE_SPAN)}`);
  }
  const supertileKeys = Array.from(supertileKeysSet).sort(compareStringsAsc);

  const reader = new PackReader(mapsRoot);
  reader.prehashPacks(supertileKeys);
  const hashEntrada = reader.getInputHashHex();

  // 1a) Build global DSM mosaic from h_ grids, averaging any shared border discrepancies
  const dsm = new Float32Array(totalCells);
  dsm.fill(NaN);
  const valid = new Uint8Array(totalCells);
  const borderCount = new Map<number, { sum: number; count: number; min: number; max: number }>();
  const mismatchSamples: Array<{ gx: number; gz: number; diffCm: number }> = [];
  let borderMismatchCount = 0;
  let borderMaxDiffCm = 0;

  // Store integer DSM in cm (dsmDm * 10) for exact border/quantization comparisons via a tile lookup later
  const dsmCounts = new Uint8Array(totalCells); // tracks how many tiles wrote this vertex (for Welford mean)

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const grid = reader.readHeightGrid(ix, iz, samplesPerSide, heightBase);
    const tileOx = (ix - minTx) * cellsPerTile;
    const tileOz = (iz - minTz) * cellsPerTile;

    for (let rz = 0; rz < samplesPerSide; rz++) {
      const gz = tileOz + rz;
      const dstRow = gz * gridW;
      const srcRow = rz * samplesPerSide;
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const gx = tileOx + cx;
        const gIdx = dstRow + gx;
        const y = grid.heightsY[srcRow + cx];
        if (!Number.isFinite(y)) {
          throw new Error(`Altura no finita en tile ${key} (${cx}, ${rz})`);
        }
        const prevCount = dsmCounts[gIdx];
        if (prevCount === 0) {
          dsm[gIdx] = y;
          valid[gIdx] = 1;
          dsmCounts[gIdx] = 1;
        } else {
          // Shared border vertex between neighboring tiles
          let acc = borderCount.get(gIdx);
          if (!acc) {
            const prevY = dsm[gIdx];
            acc = { sum: prevY * prevCount, count: prevCount, min: prevY, max: prevY };
            borderCount.set(gIdx, acc);
          }
          acc.sum += y;
          acc.count++;
          if (y < acc.min) acc.min = y;
          if (y > acc.max) acc.max = y;
          dsm[gIdx] = acc.sum / acc.count;
          dsmCounts[gIdx] = Math.min(255, acc.count);
        }
      }
    }
  }

  borderCount.forEach((acc, gIdx) => {
    const diffCm = Math.round((acc.max - acc.min) * 100);
    if (diffCm > 0) {
      borderMismatchCount++;
      if (diffCm > borderMaxDiffCm) borderMaxDiffCm = diffCm;
      if (mismatchSamples.length < 20) {
        const gz = Math.floor(gIdx / gridW);
        const gx = gIdx - gz * gridW;
        mismatchSamples.push({ gx: gx + gridOriginCellX, gz: gz + gridOriginCellZ, diffCm });
      }
    }
  });
  borderCount.clear();
  if (borderMismatchCount > 0) {
    log(`Advertencia: ${borderMismatchCount} vértices de borde con diferencias en h_ (máx ${borderMaxDiffCm} cm), promediados.`);
  }

  // Keep a Float32 exact DSM copy (Wait: we need original DSM for final DTM = DSM - weight * max(0, DSM - open) and stats!)
  // 1b) Rasterize building footprints, elevated mask (bridges & all rail), and collect water features
  const bldgMask = new Uint8Array(totalCells);
  const elevatedMask = new Uint8Array(totalCells);
  const waterPolysByOsm = new Map<number, WaterPolyEntry>();
  const waterLinesByOsm = new Map<number, WaterLineEntry[]>();

  const bridgeRailRadiusCells = DEFAULT_DTM_PARAMS.bridgeRailDilateM / spacing; // 12 / 4 = 3 cells
  const buildingDilateCells = DEFAULT_DTM_PARAMS.buildingDilateM / spacing; // 6 / 4 = 1.5 cells
  const minWorldX = manifest.gridOriginXZ.minX + gridOriginCellX * spacing;
  const minWorldZ = manifest.gridOriginXZ.minZ + gridOriginCellZ * spacing;

  const convertLocalDmToGrid = (ptsDm: number[], tile: TileData): number[] => {
    const out = new Array<number>(ptsDm.length);
    const ox = tile.centerX - minWorldX;
    const oz = tile.centerZ - minWorldZ;
    const inv = 1 / spacing;
    for (let i = 0; i < ptsDm.length; i += 2) {
      out[i] = (ox + ptsDm[i] * 0.1) * inv;
      out[i + 1] = (oz + ptsDm[i + 1] * 0.1) * inv;
    }
    return out;
  };

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const tile = reader.readTileData(ix, iz);

    // Buildings
    for (let i = 0; i < tile.buildings.length; i++) {
      const b = tile.buildings[i];
      if (b.polyDm.length < 6) continue;
      const gPoly = convertLocalDmToGrid(b.polyDm, tile);
      rasterizePolygonMask(gPoly, bldgMask, gridW, gridH);
    }

    // Bridge roads
    for (let i = 0; i < tile.renderRoads.length; i++) {
      const r = tile.renderRoads[i];
      if (!r.bridge || r.ptsDm.length < 4) continue;
      const gPts = convertLocalDmToGrid(r.ptsDm, tile);
      rasterizePolylineCapsule(gPts, elevatedMask, gridW, gridH, bridgeRailRadiusCells);
    }

    // All rail elements dilated 12 m
    for (let i = 0; i < tile.rail.length; i++) {
      const rl = tile.rail[i];
      if (rl.ptsDm.length < 4) continue;
      const gPts = convertLocalDmToGrid(rl.ptsDm, tile);
      rasterizePolylineCapsule(gPts, elevatedMask, gridW, gridH, bridgeRailRadiusCells);
    }

    // Collect water features grouped by osmId
    for (let i = 0; i < tile.water.length; i++) {
      const w: TileWater = tile.water[i];
      if (!w || w.ptsDm.length < 4) continue;
      const gPts = convertLocalDmToGrid(w.ptsDm, tile);
      if (w.isPolygon && w.ptsDm.length >= 6) {
        let entry = waterPolysByOsm.get(w.osmId);
        if (!entry) {
          entry = { osmId: w.osmId, ringsGridXZ: [] };
          waterPolysByOsm.set(w.osmId, entry);
        }
        entry.ringsGridXZ.push(gPts);
      } else {
        let list = waterLinesByOsm.get(w.osmId);
        if (!list) {
          list = [];
          waterLinesByOsm.set(w.osmId, list);
        }
        list.push({
          osmId: w.osmId,
          widthM: Math.max(1.0, (w.widthDm || 20) * 0.1),
          ptsGridXZ: gPts,
        });
      }
    }
  }

  // Dilate building footprints by 6 m (1.5 cells) into elevatedMask
  dilateBinaryMaskDisk(bldgMask, elevatedMask, gridW, gridH, buildingDilateCells);
  log('Máscara de objetos elevados rasterizada (edificios +6 m, puentes y rail +12 m).');

  // Urban weight = smoothstep(0.05, 0.25, density_60m) smoothed with Gaussian sigma=30 m
  const weight = new Float32Array(totalCells);
  const workA = new Float32Array(totalCells);
  const workB = new Float32Array(totalCells);
  computeUrbanWeight(
    bldgMask,
    valid,
    weight,
    workA,
    gridW,
    gridH,
    Math.round(DEFAULT_DTM_PARAMS.urbanDensityRadiusM / spacing), // 15
    DEFAULT_DTM_PARAMS.urbanSmoothstep[0],
    DEFAULT_DTM_PARAMS.urbanSmoothstep[1],
    DEFAULT_DTM_PARAMS.urbanGaussianSigmaM / spacing // 7.5
  );
  // Final weight = max(urban, elevatedMask ? 1 : 0)
  for (let i = 0; i < totalCells; i++) {
    if (elevatedMask[i] !== 0) weight[i] = 1;
  }
  log('Peso urbano y máscara final calculados.');

  // 1c) Morphological opening (erosion -> dilation with octagon apothem 7 cells = 28 m)
  const { axisCells, diagCells } = DEFAULT_DTM_PARAMS.morphOpenOctagon;
  computeOctagonErosion(dsm, valid, workA, workB, gridW, gridH, axisCells, diagCells);
  // workB now holds eroded DSM; run dilation into workA (using workB as src, wait: pass separate tmp)
  // Reuse dsm? NO, keep dsm intact! Compute dilation using a single-pass swap:
  // Allocate one more Float32Array? Wait: bldgMask & elevatedMask are no longer needed, but we can overwrite
  // weight? No, we need weight! To stay low memory, run the 4 dilation passes directly with ping-pong using
  // a temporary copy of dsm? No, simplest is: erosion stored in workB, then allocate ONE temp array?
  // Wait: peak would be 4 Float32Arrays (720 MB) + 2 Uint8 (90 MB) = 810 MB -> super reasonable on Node!
  const workC = new Float32Array(totalCells);
  computeOctagonDilation(workB, valid, workC, workA, gridW, gridH, axisCells, diagCells);
  // workA now holds opened DSM; Gaussian blur sigma=8 m (2 cells) into workB
  computeGaussianBlur(
    workA,
    valid,
    workC,
    workB,
    gridW,
    gridH,
    DEFAULT_DTM_PARAMS.morphGaussianSigmaM / spacing // 2.0
  );
  log('Apertura morfológica (octágono 28 m) y gaussiano (sigma 8 m) completados.');

  // DTM = DSM - weight * max(0, DSM - opened), clamped so drop <= 15 m and never raises
  const maxDropM = DEFAULT_DTM_PARAMS.maxDropM;
  const dtm = workA; // reuse workA to store final DTM
  for (let i = 0; i < totalCells; i++) {
    if (valid[i] === 0) {
      dtm[i] = NaN;
      continue;
    }
    const dsmVal = dsm[i];
    const openVal = workB[i];
    const rawDrop = dsmVal - openVal;
    if (rawDrop <= 0 || weight[i] <= 0) {
      dtm[i] = dsmVal;
    } else {
      let weightedDrop = weight[i] * rawDrop;
      if (weightedDrop > maxDropM) weightedDrop = maxDropM;
      dtm[i] = dsmVal - weightedDrop;
    }
  }

  // 1d) Rivers / streams: monotone downstream profile (p10 in 100 m windows), carve water - 0.5 m, 1:1.5 banks (only lowering)
  const waterEnv = workB; // reuse workB as Chamfer envelope
  waterEnv.fill(Infinity);
  const carveDepthM = DEFAULT_DTM_PARAMS.riverCarveDepthM;
  const windowM = DEFAULT_DTM_PARAMS.riverWindowM;
  const pct = DEFAULT_DTM_PARAMS.riverPercentile;

  let waterPolyCount = 0;
  let waterLineCount = 0;
  let waterCarvedCells = 0;

  // Water polygons grouped by osmId (sorted deterministically)
  const polyIds = Array.from(waterPolysByOsm.keys()).sort((a, b) => a - b);
  const polyCellsScratch: number[] = [];
  for (const osmId of polyIds) {
    const entry = waterPolysByOsm.get(osmId)!;
    waterPolyCount++;
    polyCellsScratch.length = 0;
    const allPts: number[] = [];
    for (let r = 0; r < entry.ringsGridXZ.length; r++) {
      const ring = entry.ringsGridXZ[r];
      rasterizePolygonCells(ring, gridW, gridH, polyCellsScratch);
      for (let k = 0; k < ring.length; k++) allPts.push(ring[k]);
    }
    if (polyCellsScratch.length === 0) continue;

    // Major axis via PCA
    const axis = computeMajorAxis(allPts);
    // Project cells onto axis (in meters)
    let sMin = Infinity;
    let sMax = -Infinity;
    const cellS = new Float32Array(polyCellsScratch.length);
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const idx = polyCellsScratch[i];
      const gz = Math.floor(idx / gridW);
      const gx = idx - gz * gridW;
      const s = ((gx - axis.cx) * axis.ux + (gz - axis.cz) * axis.uz) * spacing;
      cellS[i] = s;
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }

    // Choose direction that goes DOWN in DSM
    const span = sMax - sMin;
    let loSum = 0;
    let loCnt = 0;
    let hiSum = 0;
    let hiCnt = 0;
    const loThresh = sMin + span * 0.25;
    const hiThresh = sMax - span * 0.25;
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const idx = polyCellsScratch[i];
      if (valid[idx] === 0) continue;
      const s = cellS[i];
      if (s <= loThresh) {
        loSum += dsm[idx];
        loCnt++;
      } else if (s >= hiThresh) {
        hiSum += dsm[idx];
        hiCnt++;
      }
    }
    const flip = hiCnt > 0 && loCnt > 0 && hiSum / hiCnt > loSum / loCnt;
    const samples: Array<{ s: number; y: number }> = [];
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const idx = polyCellsScratch[i];
      if (valid[idx] === 0) continue;
      const s = flip ? sMax - cellS[i] : cellS[i] - sMin;
      cellS[i] = s;
      samples.push({ s, y: dtm[idx] });
    }
    if (samples.length === 0) continue;

    const stations = buildStations(0, Math.max(0, span), 25);
    const profile = computeMonotoneWaterProfile(stations, samples, windowM, pct);
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const idx = polyCellsScratch[i];
      if (valid[idx] === 0) continue;
      const waterY = interpolateProfile(stations, profile, cellS[i]);
      const targetY = waterY - carveDepthM;
      if (targetY < waterEnv[idx]) waterEnv[idx] = targetY;
      waterCarvedCells++;
    }
  }

  // Water lines grouped by osmId, stitched into continuous chains
  const lineIds = Array.from(waterLinesByOsm.keys()).sort((a, b) => a - b);
  for (const osmId of lineIds) {
    const rawSegs = waterLinesByOsm.get(osmId)!;
    const chains = stitchWaterChains(rawSegs, 0.75);
    for (const chain of chains) {
      const pts = chain.ptsGridXZ;
      const nPts = pts.length >> 1;
      if (nPts < 2) continue;
      waterLineCount++;

      // Sample DSM at start vs end 20% to choose downstream direction
      const sampleGridDsm = (gxF: number, gzF: number): number => {
        const gx = Math.max(0, Math.min(gridW - 1, Math.round(gxF)));
        const gz = Math.max(0, Math.min(gridH - 1, Math.round(gzF)));
        const idx = gz * gridW + gx;
        return valid[idx] !== 0 ? dsm[idx] : NaN;
      };
      const endWin = Math.max(1, Math.floor(nPts * 0.2));
      let sSum = 0;
      let sCnt = 0;
      let eSum = 0;
      let eCnt = 0;
      for (let i = 0; i < endWin; i++) {
        const y0 = sampleGridDsm(pts[i * 2], pts[i * 2 + 1]);
        if (Number.isFinite(y0)) {
          sSum += y0;
          sCnt++;
        }
        const j = nPts - 1 - i;
        const y1 = sampleGridDsm(pts[j * 2], pts[j * 2 + 1]);
        if (Number.isFinite(y1)) {
          eSum += y1;
          eCnt++;
        }
      }
      const orderedPts =
        eCnt > 0 && sCnt > 0 && eSum / eCnt > sSum / sCnt
          ? (() => {
              const rev = new Array<number>(pts.length);
              for (let i = 0; i < nPts; i++) {
                rev[i * 2] = pts[(nPts - 1 - i) * 2];
                rev[i * 2 + 1] = pts[(nPts - 1 - i) * 2 + 1];
              }
              return rev;
            })()
          : pts;

      // Cumulative arc length in meters
      const cumS = new Float32Array(nPts);
      for (let i = 1; i < nPts; i++) {
        const dx = (orderedPts[i * 2] - orderedPts[(i - 1) * 2]) * spacing;
        const dz = (orderedPts[i * 2 + 1] - orderedPts[(i - 1) * 2 + 1]) * spacing;
        cumS[i] = cumS[i - 1] + Math.hypot(dx, dz);
      }
      const totalLenM = cumS[nPts - 1];
      const halfWidthCells = Math.max(0.5, (chain.widthM * 0.5) / spacing);
      const rSq = halfWidthCells * halfWidthCells;

      // Collect channel cells and nearest arc-length s
      const cellMap = new Map<number, number>();
      for (let i = 0; i < nPts - 1; i++) {
        const ax = orderedPts[i * 2];
        const az = orderedPts[i * 2 + 1];
        const bx = orderedPts[(i + 1) * 2];
        const bz = orderedPts[(i + 1) * 2 + 1];
        const abx = bx - ax;
        const abz = bz - az;
        const abLenSq = abx * abx + abz * abz;
        const segLenM = cumS[i + 1] - cumS[i];
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - halfWidthCells));
        const x1 = Math.min(gridW - 1, Math.ceil(Math.max(ax, bx) + halfWidthCells));
        const z0 = Math.max(0, Math.floor(Math.min(az, bz) - halfWidthCells));
        const z1 = Math.min(gridH - 1, Math.ceil(Math.max(az, bz) + halfWidthCells));
        for (let z = z0; z <= z1; z++) {
          const rowOff = z * gridW;
          for (let x = x0; x <= x1; x++) {
            const idx = rowOff + x;
            if (valid[idx] === 0) continue;
            let t = 0;
            if (abLenSq > 1e-8) {
              t = ((x - ax) * abx + (z - az) * abz) / abLenSq;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
            }
            const dx = x - (ax + t * abx);
            const dz = z - (az + t * abz);
            if (dx * dx + dz * dz <= rSq) {
              const sVal = cumS[i] + t * segLenM;
              if (!cellMap.has(idx)) cellMap.set(idx, sVal);
            }
          }
        }
      }

      if (cellMap.size === 0) continue;
      const samples: Array<{ s: number; y: number }> = [];
      cellMap.forEach((sVal, idx) => {
        samples.push({ s: sVal, y: dtm[idx] });
      });
      const stations = buildStations(0, totalLenM, 25);
      const profile = computeMonotoneWaterProfile(stations, samples, windowM, pct);
      cellMap.forEach((sVal, idx) => {
        const waterY = interpolateProfile(stations, profile, sVal);
        const targetY = waterY - carveDepthM;
        if (targetY < waterEnv[idx]) waterEnv[idx] = targetY;
        waterCarvedCells++;
      });
    }
  }

  // 1:1.5 bank slopes via 2-pass Chamfer distance envelope (only lowering!)
  const slopeCard = spacing / 1.5; // 2.6667 m rise per 4 m cardinal step
  const slopeDiag = (spacing * Math.SQRT2) / 1.5; // 3.7712 m rise per diagonal step
  for (let pass = 0; pass < 2; pass++) {
    // Forward sweep
    for (let z = 0; z < gridH; z++) {
      const rowOff = z * gridW;
      for (let x = 0; x < gridW; x++) {
        const idx = rowOff + x;
        let best = waterEnv[idx];
        if (x > 0) {
          const v = waterEnv[idx - 1] + slopeCard;
          if (v < best) best = v;
        }
        if (z > 0) {
          const up = idx - gridW;
          let v = waterEnv[up] + slopeCard;
          if (v < best) best = v;
          if (x > 0) {
            v = waterEnv[up - 1] + slopeDiag;
            if (v < best) best = v;
          }
          if (x < gridW - 1) {
            v = waterEnv[up + 1] + slopeDiag;
            if (v < best) best = v;
          }
        }
        waterEnv[idx] = best;
      }
    }
    // Backward sweep
    for (let z = gridH - 1; z >= 0; z--) {
      const rowOff = z * gridW;
      for (let x = gridW - 1; x >= 0; x--) {
        const idx = rowOff + x;
        let best = waterEnv[idx];
        if (x < gridW - 1) {
          const v = waterEnv[idx + 1] + slopeCard;
          if (v < best) best = v;
        }
        if (z < gridH - 1) {
          const dn = idx + gridW;
          let v = waterEnv[dn] + slopeCard;
          if (v < best) best = v;
          if (x < gridW - 1) {
            v = waterEnv[dn + 1] + slopeDiag;
            if (v < best) best = v;
          }
          if (x > 0) {
            v = waterEnv[dn - 1] + slopeDiag;
            if (v < best) best = v;
          }
        }
        waterEnv[idx] = best;
      }
    }
  }

  // Apply river carving & bank envelope (only lowering, capped at maxDropM = 15 m)
  for (let i = 0; i < totalCells; i++) {
    if (valid[i] === 0) continue;
    const envY = waterEnv[i];
    if (envY < dtm[i]) {
      const minAllowed = dsm[i] - maxDropM;
      dtm[i] = envY < minAllowed ? minAllowed : envY;
    }
  }
  log(`Cauces tallados (${waterPolyCount} polígonos, ${waterLineCount} líneas, ${waterCarvedCells} celdas).`);

  // 1e) Quantize to Int16 cm (with per-tile offsetCm when altitude > 1627.67 m so 1 cm precision never overflows Int16)
  // Also compute exact validation, global drop histogram, per-municipality stats, and Top 20 drops!
  const globalHist = new Uint32Array(1501); // 0..1500 cm
  let globalCells = 0;
  let globalLowered = 0;
  let globalRaised = 0;
  let globalOver15m = 0;
  let globalAt15m = 0;
  let globalNan = 0;
  let globalDropSumM = 0;
  let globalMaxDropM = 0;

  const muniStatsMap = new Map<
    string,
    { cells: number; lowered: number; dropSumM: number; maxDropM: number; hist: Uint32Array }
  >();
  const topDrops: TopDropCell[] = [];
  let minTopDropM = -1;

  // Build integer cm mosaic for exact shared border & never-raise enforcement
  const dtmCmAll = new Int32Array(totalCells);
  const dsmCmAll = new Int32Array(totalCells);
  for (let i = 0; i < totalCells; i++) {
    if (valid[i] === 0) continue;
    const sVal = dsm[i];
    const tVal = dtm[i];
    if (!Number.isFinite(sVal) || !Number.isFinite(tVal)) {
      globalNan++;
      throw new Error(`Valor NaN/Inf detectado en celda global ${i}`);
    }
    const sCm = Math.round(sVal * 100);
    let tCm = Math.round(tVal * 100);
    if (tCm > sCm) tCm = sCm;
    if (tCm < sCm - 1500) tCm = sCm - 1500;
    dsmCmAll[i] = sCm;
    dtmCmAll[i] = tCm;
  }

  // Group output tile entries by supertile
  fs.mkdirSync(outDir, { recursive: true });
  const tileOffsetsCm: Record<string, number> = {};
  const packBuckets = new Map<string, Array<{ name: string; data: Uint8Array }>>();

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const tile = reader.readTileData(ix, iz);
    const tileOx = (ix - minTx) * cellsPerTile;
    const tileOz = (iz - minTz) * cellsPerTile;

    let minCm = Infinity;
    let maxCm = -Infinity;
    for (let rz = 0; rz < samplesPerSide; rz++) {
      const gRow = (tileOz + rz) * gridW + tileOx;
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const cm = dtmCmAll[gRow + cx];
        if (cm < minCm) minCm = cm;
        if (cm > maxCm) maxCm = cm;
      }
    }

    if (maxCm - minCm > 65534) {
      throw new Error(
        `Tile ${key} excede rango Int16 en cm (min=${minCm}, max=${maxCm}, span=${maxCm - minCm}).`
      );
    }

    // Offset = 0 whenever raw cm above heightBase already fits signed Int16!
    const offsetCm =
      minCm >= -32768 && maxCm <= 32767
        ? 0
        : Math.round(((minCm + maxCm) * 0.5) / 10) * 10;
    tileOffsetsCm[key] = offsetCm;

    const i16 = new Int16Array(samplesPerSide * samplesPerSide);
    const tileHalf = manifest.tileSize * 0.5;
    for (let rz = 0; rz < samplesPerSide; rz++) {
      const gRow = (tileOz + rz) * gridW + tileOx;
      const dstRow = rz * samplesPerSide;
      const localZ = -tileHalf + rz * spacing;
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const gIdx = gRow + cx;
        const tCm = dtmCmAll[gIdx];
        const sCm = dsmCmAll[gIdx];
        const rel = tCm - offsetCm;
        if (rel < -32768 || rel > 32767) {
          throw new Error(`Desbordamiento Int16 en tile ${key} (${cx},${rz}): rel=${rel}`);
        }
        i16[dstRow + cx] = rel;

        const dropCm = sCm - tCm;
        if (dropCm < 0) globalRaised++;
        if (dropCm > 1500) globalOver15m++;
        if (dropCm >= 1500) globalAt15m++;
        const histBin = Math.max(0, Math.min(1500, dropCm));
        globalHist[histBin]++;
        globalCells++;
        const dropM = dropCm * 0.01;
        globalDropSumM += dropM;
        if (dropCm > 0) globalLowered++;
        if (dropM > globalMaxDropM) globalMaxDropM = dropM;

        // Per-municipality stats (exclude border duplicate? Keep tile sample for full stats)
        const localX = -tileHalf + cx * spacing;
        const muni = getMunicipioAtLocal(tile, manifest.tileSize, manifest.municipalities, localX, localZ);
        let ms = muniStatsMap.get(muni);
        if (!ms) {
          ms = { cells: 0, lowered: 0, dropSumM: 0, maxDropM: 0, hist: new Uint32Array(1501) };
          muniStatsMap.set(muni, ms);
        }
        ms.cells++;
        ms.hist[histBin]++;
        ms.dropSumM += dropM;
        if (dropCm > 0) ms.lowered++;
        if (dropM > ms.maxDropM) ms.maxDropM = dropM;

        // Track top 20 drops deterministically
        if (dropCm > 0 && (topDrops.length < 20 || dropM > minTopDropM)) {
          const worldX = tile.centerX + localX;
          const worldZ = tile.centerZ + localZ;
          topDrops.push({
            tile: key,
            localX,
            localZ,
            worldX,
            worldZ,
            lat: zToLat(worldZ, manifest.origin),
            lng: xToLng(worldX, manifest.origin),
            dsmM: heightBase + sCm * 0.01,
            dtmM: heightBase + tCm * 0.01,
            dropM,
            municipio: muni,
          });
          topDrops.sort((a, b) => {
            if (b.dropM !== a.dropM) return b.dropM - a.dropM;
            const tc = compareStringsAsc(a.tile, b.tile);
            if (tc !== 0) return tc;
            if (a.localZ !== b.localZ) return a.localZ - b.localZ;
            return a.localX - b.localX;
          });
          if (topDrops.length > 20) topDrops.length = 20;
          minTopDropM = topDrops[topDrops.length - 1].dropM;
        }
      }
    }

    // Little-endian raw Int16 bytes -> gzip
    const rawBuf = new Uint8Array(i16.byteLength);
    const dv = new DataView(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    for (let i = 0; i < i16.length; i++) {
      dv.setInt16(i * 2, i16[i], true);
    }
    const gz = gzipDeterministic(rawBuf);

    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const packKey = `${sx}_${sz}`;
    let bucket = packBuckets.get(packKey);
    if (!bucket) {
      bucket = [];
      packBuckets.set(packKey, bucket);
    }
    bucket.push({ name: `d_${ix}_${iz}`, data: gz });
  }

  // Write deterministic ABPK packs n_{sx}_{sz}.bin
  const sortedPackKeys = Array.from(packBuckets.keys()).sort(compareStringsAsc);
  let totalNetBytes = 0;
  for (const pk of sortedPackKeys) {
    const entries = packBuckets.get(pk)!;
    const abpk = encodeMapPack(entries);
    const outPath = path.join(outDir, `n_${pk}.bin`);
    fs.writeFileSync(outPath, abpk);
    totalNetBytes += abpk.byteLength;
  }

  // Write net/index.json
  const fechaGeneracion = options.fechaGeneracion ?? new Date().toISOString();
  const netIndex: NetIndex = {
    version: 1,
    fechaGeneracion,
    fuentes: {
      manifest: 'public/maps/aburra/manifest.json',
      packs: reader.getReadPackFiles(),
      tilesTotal: tileKeys.length,
    },
    hashEntrada,
    parametros: { ...DEFAULT_DTM_PARAMS, heightBase },
    tileOffsetsCm,
    tiles: tileKeys,
  };
  const indexJson = JSON.stringify(netIndex, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, 'index.json'), indexJson, 'utf8');
  totalNetBytes += Buffer.byteLength(indexJson, 'utf8');

  // Verify border equality between adjacent d_ outputs
  const borderValidation = validateDtmOutput({ mapsRoot, netDir: outDir, tileKeys });
  if (!borderValidation.ok) {
    throw new Error(`Validación DTM falló: ${borderValidation.errors.slice(0, 5).join(' | ')}`);
  }

  const porMunicipio: MunicipalityDropStats[] = Array.from(muniStatsMap.entries())
    .map(([municipio, ms]) => ({
      municipio,
      cells: ms.cells,
      loweredCells: ms.lowered,
      meanDropM: ms.cells > 0 ? ms.dropSumM / ms.cells : 0,
      p50DropM: histogramPercentileCm(ms.hist, ms.cells, 50) * 0.01,
      p95DropM: histogramPercentileCm(ms.hist, ms.cells, 95) * 0.01,
      maxDropM: ms.maxDropM,
    }))
    .sort((a, b) => b.cells - a.cells || compareStringsAsc(a.municipio, b.municipio));

  const report: DtmReport = {
    fechaGeneracion,
    duracionS: (Date.now() - tStart) / 1000,
    mapsRoot: path.relative(process.cwd(), mapsRoot) || mapsRoot,
    outDir: path.relative(process.cwd(), outDir) || outDir,
    hashEntrada,
    packsLeidos: reader.packsReadCount,
    packsGenerados: sortedPackKeys.length,
    tilesProcesados: tileKeys.length,
    tamanoNetMb: totalNetBytes / (1024 * 1024),
    borderMismatchesH: {
      count: borderMismatchCount,
      maxDiffCm: borderMaxDiffCm,
      samples: mismatchSamples,
    },
    celdasTotales: globalCells,
    celdasBajadas: globalLowered,
    celdasSubidas: globalRaised,
    celdasLimitadas15m: globalAt15m,
    bajadaGlobal: {
      meanM: globalCells > 0 ? globalDropSumM / globalCells : 0,
      p50M: histogramPercentileCm(globalHist, globalCells, 50) * 0.01,
      p95M: histogramPercentileCm(globalHist, globalCells, 95) * 0.01,
      maxM: globalMaxDropM,
    },
    cauces: {
      poligonos: waterPolyCount,
      lineas: waterLineCount,
      celdasTalladas: waterCarvedCells,
    },
    porMunicipio,
    top20Bajadas: topDrops,
    validacion: {
      nanCount: globalNan + borderValidation.nanCount,
      raisedCount: globalRaised + borderValidation.raisedCount,
      overMaxDropCount: globalOver15m + borderValidation.overMaxDropCount,
      borderDiffCount: borderValidation.borderDiffCount,
    },
  };

  if (!options.skipReports) {
    const mdPath = path.resolve(options.reportMdPath ?? path.join(process.cwd(), 'tools/red-vial/dtm-report.md'));
    const jsonPath = path.resolve(options.reportJsonPath ?? path.join(process.cwd(), 'tools/red-vial/dtm-report.json'));
    fs.mkdirSync(path.dirname(mdPath), { recursive: true });
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(mdPath, formatReportMarkdown(report), 'utf8');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    log(`Reportes guardados en ${mdPath} y ${jsonPath}`);
  }

  log(
    `Listo en ${report.duracionS.toFixed(1)} s | ${report.packsGenerados} packs | ${report.tamanoNetMb.toFixed(2)} MB | bajada máx ${report.bajadaGlobal.maxM.toFixed(2)} m`
  );
  return { netIndex, report };
}

/**
 * Validates generated net/n_*.bin packs against source h_ grids:
 * - No NaN / invalid sizes
 * - 0 cells where d_ > h_
 * - 0 cells where h_ - d_ > 15 m
 * - 0 cm difference on shared borders between adjacent d_ tiles
 */
export function validateDtmOutput(options: {
  mapsRoot?: string;
  netDir?: string;
  tileKeys?: string[];
}): DtmValidationResult {
  const mapsRoot = path.resolve(options.mapsRoot ?? path.join(process.cwd(), 'public/maps/aburra'));
  const netDir = path.resolve(options.netDir ?? path.join(mapsRoot, 'net'));
  const errors: string[] = [];

  const indexPath = path.join(netDir, 'index.json');
  if (!fs.existsSync(indexPath)) {
    return {
      ok: false,
      tilesChecked: 0,
      packsChecked: 0,
      nanCount: 0,
      raisedCount: 0,
      overMaxDropCount: 0,
      borderDiffCount: 0,
      maxBorderDiffCm: 0,
      errors: [`Falta ${indexPath}`],
    };
  }

  const manifest: AburraManifest = parseAburraManifest(
    fs.readFileSync(path.join(mapsRoot, 'manifest.json'), 'utf8')
  );
  const netIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as NetIndex;
  const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const reader = new PackReader(mapsRoot);
  const netPacks = new Map<string, ReturnType<typeof parseMapPack>>();
  const tileKeys = (options.tileKeys ?? netIndex.tiles).slice().sort(compareStringsAsc);
  const tileSet = new Set(tileKeys);
  const offsets = netIndex.tileOffsetsCm ?? {};

  const getNetPack = (sx: number, sz: number) => {
    const fn = `n_${sx}_${sz}.bin`;
    let p = netPacks.get(fn);
    if (!p) {
      const fp = path.join(netDir, fn);
      if (!fs.existsSync(fp)) {
        throw new Error(`Falta pack DTM ${fn}`);
      }
      const buf = fs.readFileSync(fp);
      p = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      netPacks.set(fn, p);
    }
    return p;
  };

  // Store only edge strips (N/S/W/E) in cm for O(tiles) memory border validation
  const northEdge = new Map<string, Int32Array>();
  const southEdge = new Map<string, Int32Array>();
  const westEdge = new Map<string, Int32Array>();
  const eastEdge = new Map<string, Int32Array>();

  let nanCount = 0;
  let raisedCount = 0;
  let overMaxDropCount = 0;
  let borderDiffCount = 0;
  let maxBorderDiffCm = 0;

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const np = getNetPack(sx, sz);
    const gz = readMapPackEntryCopy(np, `d_${ix}_${iz}`);
    if (!gz) {
      errors.push(`Falta entrada d_${ix}_${iz} en n_${sx}_${sz}.bin`);
      continue;
    }
    const raw = decompressGzipIfNeeded(gz);
    if (raw.byteLength !== samplesPerSide * samplesPerSide * 2) {
      errors.push(`Tamaño inválido de d_${ix}_${iz}: ${raw.byteLength} bytes`);
      continue;
    }
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const offsetCm = offsets[key] ?? 0;

    // Compare against source h_
    const hGrid = reader.readHeightGrid(ix, iz, samplesPerSide, manifest.heightBase);
    const nEdge = new Int32Array(samplesPerSide);
    const sEdge = new Int32Array(samplesPerSide);
    const wEdge = new Int32Array(samplesPerSide);
    const eEdge = new Int32Array(samplesPerSide);

    for (let rz = 0; rz < samplesPerSide; rz++) {
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const i = rz * samplesPerSide + cx;
        const dCm = offsetCm + dv.getInt16(i * 2, true);
        const hCm = hGrid.heightsDm[i] * 10;
        if (!Number.isFinite(dCm) || !Number.isFinite(hCm)) {
          nanCount++;
          continue;
        }
        if (dCm > hCm) raisedCount++;
        if (hCm - dCm > 1500) overMaxDropCount++;
        if (rz === 0) nEdge[cx] = dCm;
        if (rz === samplesPerSide - 1) sEdge[cx] = dCm;
        if (cx === 0) wEdge[rz] = dCm;
        if (cx === samplesPerSide - 1) eEdge[rz] = dCm;
      }
    }
    northEdge.set(key, nEdge);
    southEdge.set(key, sEdge);
    westEdge.set(key, wEdge);
    eastEdge.set(key, eEdge);
  }

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const eastKey = `${ix + 1}_${iz}`;
    if (tileSet.has(eastKey)) {
      const a = eastEdge.get(key);
      const b = westEdge.get(eastKey);
      if (a && b) {
        for (let rz = 0; rz < samplesPerSide; rz++) {
          const diff = Math.abs(a[rz] - b[rz]);
          if (diff > 0) {
            borderDiffCount++;
            if (diff > maxBorderDiffCm) maxBorderDiffCm = diff;
          }
        }
      }
    }
    const southKey = `${ix}_${iz + 1}`;
    if (tileSet.has(southKey)) {
      const a = southEdge.get(key);
      const b = northEdge.get(southKey);
      if (a && b) {
        for (let cx = 0; cx < samplesPerSide; cx++) {
          const diff = Math.abs(a[cx] - b[cx]);
          if (diff > 0) {
            borderDiffCount++;
            if (diff > maxBorderDiffCm) maxBorderDiffCm = diff;
          }
        }
      }
    }
  }

  if (nanCount > 0) errors.push(`NaN encontrados: ${nanCount}`);
  if (raisedCount > 0) errors.push(`Celdas con d_ > h_: ${raisedCount}`);
  if (overMaxDropCount > 0) errors.push(`Celdas con bajada > 15 m: ${overMaxDropCount}`);
  if (borderDiffCount > 0) errors.push(`Diferencias en bordes compartidos: ${borderDiffCount} (máx ${maxBorderDiffCm} cm)`);

  return {
    ok: errors.length === 0,
    tilesChecked: tileKeys.length,
    packsChecked: netPacks.size,
    nanCount,
    raisedCount,
    overMaxDropCount,
    borderDiffCount,
    maxBorderDiffCm,
    errors,
  };
}

function getArg(args: string[], prefix: string): string | undefined {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(`${path.sep}dtm.ts`);

if (isDirectRun) {
  const args = process.argv.slice(2);
  const mapsRoot = getArg(args, '--maps-root=');
  const outDir = getArg(args, '--out-dir=');
  if (args.includes('--validar')) {
    const res = validateDtmOutput({ mapsRoot, netDir: outDir });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
  } else {
    const supertilesArg = getArg(args, '--supertiles=');
    const supertiles = supertilesArg
      ? supertilesArg.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    generateDtm({
      mapsRoot,
      outDir,
      reportMdPath: getArg(args, '--report-md='),
      reportJsonPath: getArg(args, '--report-json='),
      supertiles,
      fechaGeneracion: getArg(args, '--fecha='),
      skipReports: args.includes('--sin-reporte'),
    });
  }
}
