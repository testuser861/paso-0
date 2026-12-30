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

export type DtmObjectKind = 'ninguno' | 'edificio' | 'puente' | 'viaducto' | 'cauce' | 'borde';

const OBJ_NONE = 0;
const OBJ_BUILDING = 1;
const OBJ_BRIDGE = 2;
const OBJ_VIADUCT = 3;
const OBJ_WATER = 4;
const OBJ_BORDER = 5;

function objKindLabel(code: number): DtmObjectKind {
  switch (code) {
    case OBJ_BUILDING:
      return 'edificio';
    case OBJ_BRIDGE:
      return 'puente';
    case OBJ_VIADUCT:
      return 'viaducto';
    case OBJ_WATER:
      return 'cauce';
    case OBJ_BORDER:
      return 'borde';
    default:
      return 'ninguno';
  }
}

export interface DtmParams {
  metodo: 'laplace';
  spacingM: number;
  buildingDilateM: number;
  bridgeExtraDilateM: number;
  viaductExtraDilateM: number;
  buildingCapExtraM: number;
  bridgeCapM: number;
  viaductCapM: number;
  laplaceToleranceM: number;
  laplaceMaxIters: number;
  borderFeatherSigmaM: number;
  borderFeatherMaxDistM: number;
  riverSmoothSigmaM: number;
  riverMaxCutLineM: number;
  riverMaxCutPolyM: number;
  riverBankSlope: string;
  riverBankMaxDistM: number;
  unit: 'cm';
  format: 'Uint16Array bajada (DSM - DTM)';
}

export const DEFAULT_DTM_PARAMS: Readonly<DtmParams> = {
  metodo: 'laplace',
  spacingM: 4,
  buildingDilateM: 4,
  bridgeExtraDilateM: 8,
  viaductExtraDilateM: 8,
  buildingCapExtraM: 2,
  bridgeCapM: 15,
  viaductCapM: 15,
  laplaceToleranceM: 0.01,
  laplaceMaxIters: 2500,
  borderFeatherSigmaM: 4,
  borderFeatherMaxDistM: 8,
  riverSmoothSigmaM: 10,
  riverMaxCutLineM: 1.5,
  riverMaxCutPolyM: 3.0,
  riverBankSlope: '1:1.5',
  riverBankMaxDistM: 6,
  unit: 'cm',
  format: 'Uint16Array bajada (DSM - DTM)',
};

export interface BorderMismatchSummary {
  count: number;
  maxDiffCm: number;
  samples: Array<{ gx: number; gz: number; diffCm: number }>;
}

export interface DropStatsEntry {
  cells: number;
  loweredCells: number;
  meanDropM: number;
  p50DropM: number;
  p95DropM: number;
  maxDropM: number;
}

export interface MunicipalityDropStats extends DropStatsEntry {
  municipio: string;
}

export interface ObjectTypeDropStats extends DropStatsEntry {
  tipo: 'edificio' | 'puente' | 'viaducto' | 'cauce' | 'borde';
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
  causa: {
    tipo: DtmObjectKind;
    osmId: number;
    nombre: string;
  };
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
  celdasEnMascaraM: number;
  celdasBajadas: number;
  celdasSubidas: number;
  porcentajeBajadaFueraDeM: number;
  porcentajeBajadaFueraDeMyBordeYCauce: number;
  laplace: {
    componentes: number;
    iteracionesMax: number;
    residualMaxM: number;
  };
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
  porTipoObjeto: ObjectTypeDropStats[];
  porMunicipio: MunicipalityDropStats[];
  top20Bajadas: TopDropCell[];
  validacion: {
    nanCount: number;
    raisedCount: number;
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
  totalBytes: number;
  totalMb: number;
  nanCount: number;
  raisedCount: number;
  borderDiffCount: number;
  maxBorderDiffCm: number;
  errors: string[];
}

interface ObjectCauseMeta {
  kind: number;
  osmId: number;
  name: string;
}

interface WaterLineEntry {
  osmId: number;
  name: string;
  widthM: number;
  ptsGrid: number[];
}

interface WaterPolyEntry {
  osmId: number;
  name: string;
  ptsGrid: number[];
}

const METERS_PER_DEG_LAT = 110574;

function parsePairKey(key: string): [number, number] {
  const idx = key.indexOf('_');
  return [Number(key.slice(0, idx)), Number(key.slice(idx + 1))];
}

function compareStringsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function decompressGzipIfNeeded(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const out = zlib.gunzipSync(bytes);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  return bytes;
}

function gzipDeterministic(bytes: Uint8Array): Uint8Array {
  const out = zlib.gzipSync(bytes, { level: 9, mtime: 0 } as zlib.ZlibOptions & { mtime: number });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function histogramPercentileCm(hist: Uint32Array, total: number, pct: number): number {
  if (total <= 0) return 0;
  const target = Math.ceil((pct / 100) * total);
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return hist.length - 1;
}

function xToLng(x: number, origin: { lat: number; lng: number }): number {
  const mPerDegLng = METERS_PER_DEG_LAT * Math.cos((origin.lat * Math.PI) / 180);
  return origin.lng + x / mPerDegLng;
}

function zToLat(z: number, origin: { lat: number; lng: number }): number {
  return origin.lat - z / METERS_PER_DEG_LAT;
}

function getMunicipioAtLocal(
  tile: TileData,
  tileSize: number,
  municipalities: ReadonlyArray<string>,
  lx: number,
  lz: number
): string {
  const bg = tile.boundaryGrid;
  if (bg.cols <= 0 || bg.rows <= 0 || bg.cellSizeM <= 0) return tile.region;
  const half = tileSize * 0.5;
  const gx = Math.max(0, Math.min(bg.cols - 1, Math.floor((lx + half) / bg.cellSizeM)));
  const gz = Math.max(0, Math.min(bg.rows - 1, Math.floor((lz + half) / bg.cellSizeM)));
  const muniId = bg.municipalityIds[gz * bg.cols + gx] ?? -1;
  if (muniId >= 0 && muniId < municipalities.length) {
    const name = municipalities[muniId].trim();
    if (name) return name;
  }
  return tile.region;
}

class PackReader {
  private readonly mapsRoot: string;
  private readonly nearBundleSpan: number | undefined;
  private readonly cache = new Map<string, ReturnType<typeof parseMapPack>>();
  private readonly readFiles = new Set<string>();
  public packsReadCount = 0;

  constructor(mapsRoot: string) {
    this.mapsRoot = mapsRoot;
    try {
      const mPath = path.join(mapsRoot, 'manifest.json');
      if (fs.existsSync(mPath)) {
        const m = JSON.parse(fs.readFileSync(mPath, 'utf8')) as {
          packLayout?: { nearBundleSpan?: number };
        };
        const s = m.packLayout?.nearBundleSpan;
        if (typeof s === 'number' && Number.isInteger(s) && s > 1) {
          this.nearBundleSpan = s;
        }
      }
    } catch {
      // Fallback to per-supertile p_*.bin
    }
  }

  private resolvePackFileName(sx: number, sz: number): string {
    if (this.nearBundleSpan) {
      return `r_${Math.floor(sx / this.nearBundleSpan)}_${Math.floor(sz / this.nearBundleSpan)}.bin`;
    }
    return `p_${sx}_${sz}.bin`;
  }

  private loadPack(sx: number, sz: number): ReturnType<typeof parseMapPack> | null {
    const fileName = this.resolvePackFileName(sx, sz);
    const cached = this.cache.get(fileName);
    if (cached) return cached;
    let fp = path.join(this.mapsRoot, 'packs', fileName);
    let actualName = fileName;
    if (!fs.existsSync(fp) && this.nearBundleSpan) {
      actualName = `p_${sx}_${sz}.bin`;
      fp = path.join(this.mapsRoot, 'packs', actualName);
    }
    if (!fs.existsSync(fp)) return null;
    const buf = fs.readFileSync(fp);
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    this.cache.set(actualName, parsed);
    if (actualName !== fileName) this.cache.set(fileName, parsed);
    this.readFiles.add(`public/maps/aburra/packs/${actualName}`);
    this.packsReadCount++;
    return parsed;
  }

  readRawPackBytes(sx: number, sz: number): Uint8Array | null {
    const fileName = this.resolvePackFileName(sx, sz);
    let fp = path.join(this.mapsRoot, 'packs', fileName);
    if (!fs.existsSync(fp) && this.nearBundleSpan) {
      fp = path.join(this.mapsRoot, 'packs', `p_${sx}_${sz}.bin`);
    }
    if (!fs.existsSync(fp)) return null;
    const buf = fs.readFileSync(fp);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  readHeightGrid(ix: number, iz: number, samplesPerSide: number, heightBase: number): DecodedHeightGrid {
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const pack = this.loadPack(sx, sz);
    if (!pack) {
      throw new Error(`No se encontró el pack p_${sx}_${sz}.bin para el tile ${ix}_${iz}`);
    }
    const gz = readMapPackEntryCopy(pack, `tiles/h_${ix}_${iz}.bin.gz`);
    if (!gz) {
      throw new Error(`Falta tiles/h_${ix}_${iz}.bin.gz en p_${sx}_${sz}.bin`);
    }
    return decodeHeightGrid(decompressGzipIfNeeded(gz), samplesPerSide, heightBase);
  }

  readTileData(ix: number, iz: number): TileData {
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const pack = this.loadPack(sx, sz);
    if (!pack) {
      throw new Error(`No se encontró el pack p_${sx}_${sz}.bin para el tile ${ix}_${iz}`);
    }
    const gz = readMapPackEntryCopy(pack, `tiles/t_${ix}_${iz}.json.gz`);
    if (!gz) {
      throw new Error(`Falta tiles/t_${ix}_${iz}.json.gz en p_${sx}_${sz}.bin`);
    }
    const json = Buffer.from(decompressGzipIfNeeded(gz)).toString('utf8');
    return parseTileData(json);
  }

  getReadPackFiles(): string[] {
    return Array.from(this.readFiles).sort(compareStringsAsc);
  }
}

/**
 * Computes a cumulative downstream minimum profile from DSM elevations along a river
 * polyline or polygon major axis, followed by a deterministic Gaussian smoothing (default 10 m)
 * and final monotonic clamping so the water profile never rises downstream.
 */
export function computeCumulativeDownstreamWaterProfile(
  stationsS: ReadonlyArray<number>,
  dsmAtStation: ReadonlyArray<number>,
  smoothSigmaM = 10
): number[] {
  const n = stationsS.length;
  if (n === 0) return [];
  const cumMin = new Float64Array(n);
  let cur = Number.isFinite(dsmAtStation[0]) ? dsmAtStation[0] : 0;
  cumMin[0] = cur;
  for (let i = 1; i < n; i++) {
    const v = dsmAtStation[i];
    if (Number.isFinite(v) && v < cur) cur = v;
    cumMin[i] = cur;
  }

  if (smoothSigmaM <= 0 || n === 1) {
    return Array.from(cumMin);
  }

  const out = new Array<number>(n);
  const twoSigmaSq = 2 * smoothSigmaM * smoothSigmaM;
  const maxDist = smoothSigmaM * 3;
  let runningMin = Infinity;

  for (let i = 0; i < n; i++) {
    const si = stationsS[i];
    let wSum = 0;
    let vSum = 0;
    for (let j = i; j >= 0; j--) {
      const ds = si - stationsS[j];
      if (ds > maxDist) break;
      const w = Math.exp(-(ds * ds) / twoSigmaSq);
      wSum += w;
      vSum += w * cumMin[j];
    }
    for (let j = i + 1; j < n; j++) {
      const ds = stationsS[j] - si;
      if (ds > maxDist) break;
      const w = Math.exp(-(ds * ds) / twoSigmaSq);
      wSum += w;
      vSum += w * cumMin[j];
    }
    const smoothed = wSum > 0 ? vSum / wSum : cumMin[i];
    // Guarantee strict monotonic non-increasing downstream profile
    const clamped = i === 0 ? smoothed : Math.min(runningMin, smoothed);
    runningMin = clamped;
    out[i] = clamped;
  }
  return out;
}

/**
 * Stamps a polygon footprint (grid coordinates) with optional disk dilation in cells onto
 * the object mask M, recording the highest-priority kind, max cap, and causing object index.
 */
function rasterizeObjectPolygon(
  polyGridXZ: ReadonlyArray<number>,
  width: number,
  height: number,
  dilateCells: number,
  kindCode: number,
  capM: number,
  causeId: number,
  maskObj: Uint8Array,
  capArr: Float32Array,
  causeArr: Int32Array
): void {
  const nVerts = polyGridXZ.length >> 1;
  if (nVerts < 3) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const x = polyGridXZ[i * 2];
    const z = polyGridXZ[i * 2 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const x0 = Math.max(0, Math.floor(minX - dilateCells));
  const x1 = Math.min(width - 1, Math.ceil(maxX + dilateCells));
  const z0 = Math.max(0, Math.floor(minZ - dilateCells));
  const z1 = Math.min(height - 1, Math.ceil(maxZ + dilateCells));
  const dilSq = dilateCells * dilateCells;

  const stampCell = (idx: number) => {
    const prevKind = maskObj[idx];
    if (prevKind === OBJ_NONE || kindCode > prevKind || (kindCode === prevKind && capM > capArr[idx])) {
      maskObj[idx] = kindCode;
      causeArr[idx] = causeId;
    }
    if (capM > capArr[idx]) {
      capArr[idx] = capM;
    }
  };

  for (let gz = z0; gz <= z1; gz++) {
    for (let gx = x0; gx <= x1; gx++) {
      // Point-in-polygon check
      let inside = false;
      for (let i = 0, j = nVerts - 1; i < nVerts; j = i++) {
        const xi = polyGridXZ[i * 2];
        const zi = polyGridXZ[i * 2 + 1];
        const xj = polyGridXZ[j * 2];
        const zj = polyGridXZ[j * 2 + 1];
        if ((zi > gz) !== (zj > gz) && gx < ((xj - xi) * (gz - zi)) / (zj - zi + 1e-12) + xi) {
          inside = !inside;
        }
      }
      if (inside) {
        stampCell(gz * width + gx);
        continue;
      }
      if (dilateCells > 0) {
        let minDistSq = Infinity;
        for (let i = 0, j = nVerts - 1; i < nVerts; j = i++) {
          const ax = polyGridXZ[j * 2];
          const az = polyGridXZ[j * 2 + 1];
          const bx = polyGridXZ[i * 2];
          const bz = polyGridXZ[i * 2 + 1];
          const dx = bx - ax;
          const dz = bz - az;
          const lenSq = dx * dx + dz * dz;
          let t = 0;
          if (lenSq > 1e-12) {
            t = ((gx - ax) * dx + (gz - az) * dz) / lenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          const px = ax + dx * t - gx;
          const pz = az + dz * t - gz;
          const dSq = px * px + pz * pz;
          if (dSq < minDistSq) minDistSq = dSq;
        }
        if (minDistSq <= dilSq + 1e-9) {
          stampCell(gz * width + gx);
        }
      }
    }
  }
}

/**
 * Stamps a polyline capsule (radius in grid cells) onto the object mask M.
 */
function rasterizeObjectCapsule(
  ptsGridXZ: ReadonlyArray<number>,
  width: number,
  height: number,
  radiusCells: number,
  kindCode: number,
  capM: number,
  causeId: number,
  maskObj: Uint8Array,
  capArr: Float32Array,
  causeArr: Int32Array
): void {
  const nPts = ptsGridXZ.length >> 1;
  if (nPts < 2) return;
  const rSq = radiusCells * radiusCells;
  const pad = Math.ceil(radiusCells);

  for (let i = 0; i < nPts - 1; i++) {
    const ax = ptsGridXZ[i * 2];
    const az = ptsGridXZ[i * 2 + 1];
    const bx = ptsGridXZ[(i + 1) * 2];
    const bz = ptsGridXZ[(i + 1) * 2 + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;

    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
    const z0 = Math.max(0, Math.floor(Math.min(az, bz) - pad));
    const z1 = Math.min(height - 1, Math.ceil(Math.max(az, bz) + pad));

    for (let gz = z0; gz <= z1; gz++) {
      for (let gx = x0; gx <= x1; gx++) {
        let t = 0;
        if (lenSq > 1e-12) {
          t = ((gx - ax) * dx + (gz - az) * dz) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        const px = ax + dx * t - gx;
        const pz = az + dz * t - gz;
        if (px * px + pz * pz <= rSq + 1e-9) {
          const idx = gz * width + gx;
          const prevKind = maskObj[idx];
          if (prevKind === OBJ_NONE || kindCode > prevKind || (kindCode === prevKind && capM > capArr[idx])) {
            maskObj[idx] = kindCode;
            causeArr[idx] = causeId;
          }
          if (capM > capArr[idx]) {
            capArr[idx] = capM;
          }
        }
      }
    }
  }
}

function rasterizePolygonCellList(polyGridXZ: ReadonlyArray<number>, width: number, height: number, outIdx: number[]): void {
  outIdx.length = 0;
  const nVerts = polyGridXZ.length >> 1;
  if (nVerts < 3) return;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const z = polyGridXZ[i * 2 + 1];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const z0 = Math.max(0, Math.ceil(minZ));
  const z1 = Math.min(height - 1, Math.floor(maxZ));
  const interX: number[] = [];

  for (let gz = z0; gz <= z1; gz++) {
    interX.length = 0;
    for (let i = 0, j = nVerts - 1; i < nVerts; j = i++) {
      const xi = polyGridXZ[i * 2];
      const zi = polyGridXZ[i * 2 + 1];
      const xj = polyGridXZ[j * 2];
      const zj = polyGridXZ[j * 2 + 1];
      if ((zi <= gz && zj > gz) || (zj <= gz && zi > gz)) {
        const t = (gz - zi) / (zj - zi);
        interX.push(xi + t * (xj - xi));
      }
    }
    if (interX.length < 2) continue;
    interX.sort((a, b) => a - b);
    for (let k = 0; k + 1 < interX.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(interX[k]));
      const xEnd = Math.min(width - 1, Math.floor(interX[k + 1]));
      const rowOff = gz * width;
      for (let gx = xStart; gx <= xEnd; gx++) {
        outIdx.push(rowOff + gx);
      }
    }
  }
}

function computeMajorAxis(ptsXZ: ReadonlyArray<number>): { cx: number; cz: number; ux: number; uz: number } {
  const n = ptsXZ.length >> 1;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += ptsXZ[i * 2];
    cz += ptsXZ[i * 2 + 1];
  }
  cx /= Math.max(1, n);
  cz /= Math.max(1, n);
  let cxx = 0;
  let czz = 0;
  let cxz = 0;
  for (let i = 0; i < n; i++) {
    const dx = ptsXZ[i * 2] - cx;
    const dz = ptsXZ[i * 2 + 1] - cz;
    cxx += dx * dx;
    czz += dz * dz;
    cxz += dx * dz;
  }
  const angle = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  return { cx, cz, ux: Math.cos(angle), uz: Math.sin(angle) };
}

function stitchWaterChains(segments: WaterLineEntry[], snapCells = 0.75): WaterLineEntry[] {
  const byOsm = new Map<number, WaterLineEntry[]>();
  for (const s of segments) {
    let arr = byOsm.get(s.osmId);
    if (!arr) {
      arr = [];
      byOsm.set(s.osmId, arr);
    }
    arr.push(s);
  }

  const out: WaterLineEntry[] = [];
  const snapSq = snapCells * snapCells;
  const osmIds = Array.from(byOsm.keys()).sort((a, b) => a - b);

  for (const osmId of osmIds) {
    const list = byOsm.get(osmId)!;
    const used = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const pts = list[i].ptsGrid.slice();
      let widthM = list[i].widthM;
      const name = list[i].name;

      let extended = true;
      while (extended) {
        extended = false;
        const endX = pts[pts.length - 2];
        const endZ = pts[pts.length - 1];
        for (let j = 0; j < list.length; j++) {
          if (used[j]) continue;
          const cand = list[j].ptsGrid;
          const dx = cand[0] - endX;
          const dz = cand[1] - endZ;
          if (dx * dx + dz * dz <= snapSq) {
            used[j] = 1;
            for (let k = 2; k < cand.length; k++) pts.push(cand[k]);
            if (list[j].widthM > widthM) widthM = list[j].widthM;
            extended = true;
            break;
          }
        }
      }
      out.push({ osmId, name, widthM, ptsGrid: pts });
    }
  }
  return out;
}

function interpolateProfile(stationsS: ReadonlyArray<number>, profileY: ReadonlyArray<number>, s: number): number {
  const n = stationsS.length;
  if (n === 0) return 0;
  if (s <= stationsS[0]) return profileY[0];
  if (s >= stationsS[n - 1]) return profileY[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (stationsS[mid] <= s) lo = mid;
    else hi = mid;
  }
  const s0 = stationsS[lo];
  const s1 = stationsS[hi];
  const t = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  return profileY[lo] + (profileY[hi] - profileY[lo]) * t;
}

/**
 * Deterministic Laplace harmonic interpolation over all connected components of `maskObj > 0`
 * with Dirichlet boundary condition `u = dsm` on valid cells outside M touching M.
 * Uses fixed row-major cell order and SOR stopping at maxDelta <= toleranceM.
 */
export function solveLaplaceOnMask(
  dsm: Float32Array,
  valid: Uint8Array,
  maskObj: Uint8Array,
  width: number,
  height: number,
  toleranceM = 0.01,
  maxIters = 2500
): {
  /** Harmonic fill heights (valid values defined on cells in maskObj > 0) */
  dropOut: Float32Array;
  components: number;
  maxItersUsed: number;
  maxResidualM: number;
} {
  const total = width * height;
  const visited = new Uint8Array(total);
  const globalToLocal = new Int32Array(total);
  globalToLocal.fill(-1);
  const dropOut = new Float32Array(total);

  // Reusable BFS queue buffer sized dynamically per component
  const bfsQueue: number[] = [];
  const compCells: number[] = [];

  let components = 0;
  let maxItersUsed = 0;
  let maxResidualM = 0;

  // Tight internal convergence criterion (< 1 mm change guarantees <= 1 cm true error even with SOR)
  const internalTol = Math.min(toleranceM * 0.1, 0.001);

  for (let start = 0; start < total; start++) {
    if (maskObj[start] === OBJ_NONE || valid[start] === 0 || visited[start] !== 0) continue;

    // 1) Collect connected component (4-neighborhood)
    bfsQueue.length = 0;
    compCells.length = 0;
    bfsQueue.push(start);
    visited[start] = 1;
    let head = 0;

    let minX = width;
    let maxX = -1;
    let minZ = height;
    let maxZ = -1;

    while (head < bfsQueue.length) {
      const idx = bfsQueue[head++];
      compCells.push(idx);
      const gz = Math.floor(idx / width);
      const gx = idx - gz * width;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gz < minZ) minZ = gz;
      if (gz > maxZ) maxZ = gz;

      if (gx > 0) {
        const nb = idx - 1;
        if (maskObj[nb] !== OBJ_NONE && valid[nb] !== 0 && visited[nb] === 0) {
          visited[nb] = 1;
          bfsQueue.push(nb);
        }
      }
      if (gx + 1 < width) {
        const nb = idx + 1;
        if (maskObj[nb] !== OBJ_NONE && valid[nb] !== 0 && visited[nb] === 0) {
          visited[nb] = 1;
          bfsQueue.push(nb);
        }
      }
      if (gz > 0) {
        const nb = idx - width;
        if (maskObj[nb] !== OBJ_NONE && valid[nb] !== 0 && visited[nb] === 0) {
          visited[nb] = 1;
          bfsQueue.push(nb);
        }
      }
      if (gz + 1 < height) {
        const nb = idx + width;
        if (maskObj[nb] !== OBJ_NONE && valid[nb] !== 0 && visited[nb] === 0) {
          visited[nb] = 1;
          bfsQueue.push(nb);
        }
      }
    }

    components++;
    // Deterministic ascending global index order
    compCells.sort((a, b) => a - b);
    const n = compCells.length;
    for (let k = 0; k < n; k++) {
      globalToLocal[compCells[k]] = k;
    }

    // 2) Precompute sparse 4-neighbor stencil + Dirichlet RHS from DSM outside M
    const adj = new Int32Array(n * 4);
    adj.fill(-1);
    const rhs = new Float64Array(n);
    const invDeg = new Float64Array(n);
    let bcSum = 0;
    let bcCount = 0;

    for (let k = 0; k < n; k++) {
      const idx = compCells[k];
      const gz = Math.floor(idx / width);
      const gx = idx - gz * width;
      const base = k * 4;
      let deg = 0;
      let r = 0;

      // West
      if (gx > 0) {
        const nb = idx - 1;
        const l = globalToLocal[nb];
        if (l >= 0) {
          adj[base] = l;
          deg++;
        } else if (valid[nb] !== 0) {
          const val = dsm[nb];
          r += val;
          bcSum += val;
          bcCount++;
          deg++;
        }
      }
      // East
      if (gx + 1 < width) {
        const nb = idx + 1;
        const l = globalToLocal[nb];
        if (l >= 0) {
          adj[base + 1] = l;
          deg++;
        } else if (valid[nb] !== 0) {
          const val = dsm[nb];
          r += val;
          bcSum += val;
          bcCount++;
          deg++;
        }
      }
      // North
      if (gz > 0) {
        const nb = idx - width;
        const l = globalToLocal[nb];
        if (l >= 0) {
          adj[base + 2] = l;
          deg++;
        } else if (valid[nb] !== 0) {
          const val = dsm[nb];
          r += val;
          bcSum += val;
          bcCount++;
          deg++;
        }
      }
      // South
      if (gz + 1 < height) {
        const nb = idx + width;
        const l = globalToLocal[nb];
        if (l >= 0) {
          adj[base + 3] = l;
          deg++;
        } else if (valid[nb] !== 0) {
          const val = dsm[nb];
          r += val;
          bcSum += val;
          bcCount++;
          deg++;
        }
      }

      rhs[k] = r;
      invDeg[k] = deg > 0 ? 1 / deg : 0;
    }

    if (bcCount === 0) {
      // Degenerate component with zero outside boundary -> leave drop = 0
      for (let k = 0; k < n; k++) globalToLocal[compCells[k]] = -1;
      continue;
    }

    const u = new Float64Array(n);
    const initVal = bcSum / bcCount;
    u.fill(initVal);

    // Deterministic SOR relaxation factor tuned to component's narrow span
    const span = Math.max(2, Math.min(maxX - minX + 1, maxZ - minZ + 1));
    const omega = n <= 4
      ? 1.0
      : Math.min(1.92, Math.max(1.2, 2 / (1 + Math.sin(Math.PI / (span + 2)))));

    let iter = 0;
    let lastMaxDelta = Infinity;
    while (iter < maxIters) {
      iter++;
      let maxDelta = 0;
      for (let k = 0; k < n; k++) {
        const base = k * 4;
        let s = rhs[k];
        const a0 = adj[base];
        if (a0 >= 0) s += u[a0];
        const a1 = adj[base + 1];
        if (a1 >= 0) s += u[a1];
        const a2 = adj[base + 2];
        if (a2 >= 0) s += u[a2];
        const a3 = adj[base + 3];
        if (a3 >= 0) s += u[a3];
        const target = s * invDeg[k];
        const old = u[k];
        const next = old + omega * (target - old);
        u[k] = next;
        const delta = next >= old ? next - old : old - next;
        if (delta > maxDelta) maxDelta = delta;
      }
      lastMaxDelta = maxDelta;
      if (maxDelta <= internalTol) break;
    }

    if (iter > maxItersUsed) maxItersUsed = iter;
    if (lastMaxDelta > maxResidualM) maxResidualM = lastMaxDelta;

    for (let k = 0; k < n; k++) {
      const idx = compCells[k];
      const fillY = u[k];
      const dsmY = dsm[idx];
      // DTM = min(DSM, relleno) => drop = max(0, DSM - fillY)
      if (fillY < dsmY) {
        dropOut[idx] = dsmY - fillY;
      }
      globalToLocal[idx] = -1;
    }
  }

  return { dropOut, components, maxItersUsed, maxResidualM };
}

function formatStatsRow(label: string, s: DropStatsEntry): string {
  return `| ${label} | ${s.cells} | ${s.loweredCells} | ${s.meanDropM.toFixed(3)} m | ${s.p50DropM.toFixed(2)} m | ${s.p95DropM.toFixed(2)} m | ${s.maxDropM.toFixed(2)} m |`;
}

function formatReportMarkdown(r: DtmReport): string {
  const lines: string[] = [
    '# Reporte Fase 1 — DTM global (Laplace)',
    '',
    `- **Fecha:** ${r.fechaGeneracion}`,
    `- **Duración:** ${r.duracionS.toFixed(1)} s`,
    `- **Tamaño \`net/\`:** ${r.tamanoNetMb.toFixed(2)} MB (meta ≤ 8.00 MB)`,
    `- **Packs leídos / generados:** ${r.packsLeidos} / ${r.packsGenerados}`,
    `- **Tiles procesados:** ${r.tilesProcesados}`,
    `- **Hash entrada (SHA-1):** \`${r.hashEntrada}\``,
    `- **Diferencias en bordes de \`h_\` (promediadas):** ${r.borderMismatchesH.count} (máx ${r.borderMismatchesH.maxDiffCm} cm)`,
    `- **Celdas en máscara M:** ${r.celdasEnMascaraM} / ${r.celdasTotales} (${r.celdasTotales > 0 ? ((r.celdasEnMascaraM / r.celdasTotales) * 100).toFixed(2) : '0.00'}%)`,
    `- **Celdas bajadas / subidas:** ${r.celdasBajadas} / ${r.celdasSubidas}`,
    `- **% de la bajada fuera de M (incl. borde y cauces):** ${r.porcentajeBajadaFueraDeM.toFixed(2)}%`,
    `- **% de la bajada fuera de M, borde (≤ 8 m) y cauces:** ${r.porcentajeBajadaFueraDeMyBordeYCauce.toFixed(4)}% (meta 0%)`,
    `- **Laplace:** ${r.laplace.componentes} componentes, máx ${r.laplace.iteracionesMax} iters, delta final máx ${r.laplace.residualMaxM.toFixed(5)} m`,
    `- **Bajada global:** media ${r.bajadaGlobal.meanM.toFixed(3)} m | p50 ${r.bajadaGlobal.p50M.toFixed(2)} m | p95 ${r.bajadaGlobal.p95M.toFixed(2)} m | máx ${r.bajadaGlobal.maxM.toFixed(2)} m`,
    `- **Cauces:** ${r.cauces.poligonos} polígonos, ${r.cauces.lineas} líneas, ${r.cauces.celdasTalladas} celdas talladas`,
    '',
    '## Bajada por tipo de objeto',
    '',
    '| Tipo | Celdas | Celdas bajadas | Media | p50 | p95 | Máx |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...r.porTipoObjeto.map((o) => formatStatsRow(o.tipo, o)),
    '',
    '## Bajada por municipio',
    '',
    '| Municipio | Celdas | Celdas bajadas | Media | p50 | p95 | Máx |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...r.porMunicipio.map((m) => formatStatsRow(m.municipio, m)),
    '',
    '## Top 20 celdas más bajadas',
    '',
    '| # | Tile | Local (x, z) | Coordenadas (lat, lng) | DSM (m) | DTM (m) | Bajada (m) | Causa | Municipio |',
    '|---:|---|---|---|---|---:|---:|---|---|',
    ...r.top20Bajadas.map(
      (c, i) =>
        `| ${i + 1} | \`${c.tile}\` | (${c.localX}, ${c.localZ}) | ${c.lat.toFixed(6)}, ${c.lng.toFixed(6)} | ${c.dsmM.toFixed(2)} | ${c.dtmM.toFixed(2)} | ${c.dropM.toFixed(2)} | ${c.causa.tipo} #${c.causa.osmId}${c.causa.nombre ? ` (${c.causa.nombre})` : ''} | ${c.municipio} |`
    ),
    '',
    '## Validación',
    '',
    `- NaN: ${r.validacion.nanCount}`,
    `- Celdas con DTM > DSM: ${r.validacion.raisedCount}`,
    `- Diferencias en bordes compartidos: ${r.validacion.borderDiffCount}`,
    '',
  ];
  return lines.join('\n');
}

function makeDropAcc(): {
  cells: number;
  lowered: number;
  dropSumM: number;
  maxDropM: number;
  hist: Uint32Array;
} {
  return {
    cells: 0,
    lowered: 0,
    dropSumM: 0,
    maxDropM: 0,
    hist: new Uint32Array(2501), // 0..25.00 m in 1 cm bins
  };
}

function finalizeDropAcc(acc: ReturnType<typeof makeDropAcc>): DropStatsEntry {
  return {
    cells: acc.cells,
    loweredCells: acc.lowered,
    meanDropM: acc.cells > 0 ? acc.dropSumM / acc.cells : 0,
    p50DropM: histogramPercentileCm(acc.hist, acc.cells, 50) * 0.01,
    p95DropM: histogramPercentileCm(acc.hist, acc.cells, 95) * 0.01,
    maxDropM: acc.maxDropM,
  };
}

export function generateDtm(options: DtmOptions = {}): DtmResult {
  const tStart = Date.now();
  const log = (msg: string) => {
    if (!options.quiet) console.log(`[red-vial/dtm] ${msg}`);
  };

  const mapsRoot = path.resolve(options.mapsRoot ?? path.join(process.cwd(), 'public/maps/aburra'));
  const outDir = path.resolve(options.outDir ?? path.join(mapsRoot, 'net'));
  const manifestPath = path.join(mapsRoot, 'manifest.json');
  const manifest: AburraManifest = parseAburraManifest(fs.readFileSync(manifestPath, 'utf8'));

  const tileSize = manifest.tileSize;
  const spacingM = manifest.heightSpacing; // 4 m
  const samplesPerSide = Math.round(tileSize / spacingM) + 1; // 126
  const stepCells = samplesPerSide - 1; // 125
  const heightBase = manifest.heightBase;

  const supertileFilter = options.supertiles && options.supertiles.length > 0
    ? new Set(options.supertiles)
    : null;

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

  let minIx = Infinity;
  let maxIx = -Infinity;
  let minIz = Infinity;
  let maxIz = -Infinity;
  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    if (ix < minIx) minIx = ix;
    if (ix > maxIx) maxIx = ix;
    if (iz < minIz) minIz = iz;
    if (iz > maxIz) maxIz = iz;
  }

  const width = (maxIx - minIx + 1) * stepCells + 1;
  const height = (maxIz - minIz + 1) * stepCells + 1;
  const totalCells = width * height;
  log(`Mosaico global: ${width}×${height} (${(totalCells / 1e6).toFixed(2)}M celdas) para ${tileKeys.length} tiles...`);

  const reader = new PackReader(mapsRoot);
  const dsm = new Float32Array(totalCells);
  const valid = new Uint8Array(totalCells);
  const dsmCounts = new Uint8Array(totalCells);

  let borderMismatchCount = 0;
  let borderMaxDiffCm = 0;
  const mismatchSamples: Array<{ gx: number; gz: number; diffCm: number }> = [];

  // Input SHA-1 hash across manifest + read supertile packs in sorted order
  const packCoordSet = new Set<string>();
  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    packCoordSet.add(`${Math.floor(ix / SUPERTILE_TILE_SPAN)}_${Math.floor(iz / SUPERTILE_TILE_SPAN)}`);
  }
  const hasher = crypto.createHash('sha1');
  hasher.update(fs.readFileSync(manifestPath));
  for (const pk of Array.from(packCoordSet).sort(compareStringsAsc)) {
    const [sx, sz] = parsePairKey(pk);
    const raw = reader.readRawPackBytes(sx, sz);
    if (raw) {
      hasher.update(pk);
      hasher.update(raw);
    }
  }
  const hashEntrada = hasher.digest('hex');

  // 1) Assemble global 4 m DSM mosaic from h_ grids
  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const g = reader.readHeightGrid(ix, iz, samplesPerSide, heightBase);
    const ox = (ix - minIx) * stepCells;
    const oz = (iz - minIz) * stepCells;

    for (let rz = 0; rz < samplesPerSide; rz++) {
      const gz = oz + rz;
      const rowOff = gz * width + ox;
      const srcOff = rz * samplesPerSide;
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const gi = rowOff + cx;
        const valM = g.heightsY[srcOff + cx];
        const cnt = dsmCounts[gi];
        if (cnt === 0) {
          dsm[gi] = valM;
          dsmCounts[gi] = 1;
          valid[gi] = 1;
        } else {
          const prevMean = dsm[gi];
          const diffCm = Math.round(Math.abs(valM - prevMean) * 100);
          if (diffCm > 0) {
            borderMismatchCount++;
            if (diffCm > borderMaxDiffCm) borderMaxDiffCm = diffCm;
            if (mismatchSamples.length < 20) {
              mismatchSamples.push({ gx: ox + cx, gz, diffCm });
            }
          }
          dsm[gi] = (prevMean * cnt + valM) / (cnt + 1);
          dsmCounts[gi] = Math.min(255, cnt + 1);
        }
      }
    }
  }
  log(`DSM ensamblado (diferencias en borde h_: ${borderMismatchCount}, máx ${borderMaxDiffCm} cm).`);

  // 2) Build object mask M, per-object drop cap, cause metadata, and collect water features
  const maskObj = new Uint8Array(totalCells);
  const capArr = new Float32Array(totalCells);
  const causeArr = new Int32Array(totalCells);
  causeArr.fill(-1);
  const objectMeta: ObjectCauseMeta[] = [];

  const waterLinesRaw: WaterLineEntry[] = [];
  const waterPolys: WaterPolyEntry[] = [];

  const buildingDilateCells = DEFAULT_DTM_PARAMS.buildingDilateM / spacingM; // 1.0 cell (4 m)

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const tile = reader.readTileData(ix, iz);
    const tileCenterGX = (ix - minIx) * stepCells + stepCells * 0.5;
    const tileCenterGZ = (iz - minIz) * stepCells + stepCells * 0.5;

    // Buildings: footprint dilated 4 m, cap = height + 2 m (heightDm/10 or floors*3)
    for (let b = 0; b < tile.buildings.length; b++) {
      const bldg = tile.buildings[b];
      const poly = bldg.polyDm;
      if (poly.length < 6) continue;
      const polyGrid = new Array<number>(poly.length);
      for (let i = 0; i < poly.length; i += 2) {
        polyGrid[i] = tileCenterGX + (poly[i] * 0.1) / spacingM;
        polyGrid[i + 1] = tileCenterGZ + (poly[i + 1] * 0.1) / spacingM;
      }
      const bldgHeightM = bldg.heightDm > 0
        ? bldg.heightDm * 0.1
        : Math.max(1, bldg.floors || 1) * 3;
      const capM = bldgHeightM + DEFAULT_DTM_PARAMS.buildingCapExtraM;
      const causeId = objectMeta.length;
      objectMeta.push({ kind: OBJ_BUILDING, osmId: bldg.osmId, name: bldg.name || '' });
      rasterizeObjectPolygon(
        polyGrid,
        width,
        height,
        buildingDilateCells,
        OBJ_BUILDING,
        capM,
        causeId,
        maskObj,
        capArr,
        causeArr
      );
    }

    // Bridge roads: dilated halfWidth + 8 m, cap = 15 m
    for (let r = 0; r < tile.renderRoads.length; r++) {
      const road = tile.renderRoads[r];
      if (!road.bridge || road.ptsDm.length < 4) continue;
      const ptsGrid = new Array<number>(road.ptsDm.length);
      for (let i = 0; i < road.ptsDm.length; i += 2) {
        ptsGrid[i] = tileCenterGX + (road.ptsDm[i] * 0.1) / spacingM;
        ptsGrid[i + 1] = tileCenterGZ + (road.ptsDm[i + 1] * 0.1) / spacingM;
      }
      const radiusCells = (Math.max(1, road.widthM) * 0.5 + DEFAULT_DTM_PARAMS.bridgeExtraDilateM) / spacingM;
      const causeId = objectMeta.length;
      objectMeta.push({ kind: OBJ_BRIDGE, osmId: road.osmId, name: road.name || '' });
      rasterizeObjectCapsule(
        ptsGrid,
        width,
        height,
        radiusCells,
        OBJ_BRIDGE,
        DEFAULT_DTM_PARAMS.bridgeCapM,
        causeId,
        maskObj,
        capArr,
        causeArr
      );
    }

    // Elevated rail (bridge=true or layer>0): dilated halfWidth + 8 m, cap = 15 m
    for (let r = 0; r < tile.rail.length; r++) {
      const rl = tile.rail[r];
      if ((!rl.bridge && rl.layer <= 0) || rl.ptsDm.length < 4) continue;
      const ptsGrid = new Array<number>(rl.ptsDm.length);
      for (let i = 0; i < rl.ptsDm.length; i += 2) {
        ptsGrid[i] = tileCenterGX + (rl.ptsDm[i] * 0.1) / spacingM;
        ptsGrid[i + 1] = tileCenterGZ + (rl.ptsDm[i + 1] * 0.1) / spacingM;
      }
      const halfW = rl.kind === 'gondola' || rl.kind === 'cable_car' ? 0.45 : 3.2;
      const radiusCells = (halfW + DEFAULT_DTM_PARAMS.viaductExtraDilateM) / spacingM;
      const causeId = objectMeta.length;
      objectMeta.push({ kind: OBJ_VIADUCT, osmId: rl.osmId, name: rl.name || '' });
      rasterizeObjectCapsule(
        ptsGrid,
        width,
        height,
        radiusCells,
        OBJ_VIADUCT,
        DEFAULT_DTM_PARAMS.viaductCapM,
        causeId,
        maskObj,
        capArr,
        causeArr
      );
    }

    // Collect water features
    for (let w = 0; w < tile.water.length; w++) {
      const wf: TileWater = tile.water[w];
      if (wf.ptsDm.length < 4) continue;
      const ptsGrid = new Array<number>(wf.ptsDm.length);
      for (let i = 0; i < wf.ptsDm.length; i += 2) {
        ptsGrid[i] = tileCenterGX + (wf.ptsDm[i] * 0.1) / spacingM;
        ptsGrid[i + 1] = tileCenterGZ + (wf.ptsDm[i + 1] * 0.1) / spacingM;
      }
      if (wf.isPolygon && wf.ptsDm.length >= 6) {
        waterPolys.push({ osmId: wf.osmId, name: wf.name || '', ptsGrid });
      } else {
        const widthM = wf.widthDm > 0 ? wf.widthDm * 0.1 : wf.isRiver ? 6 : 2.5;
        waterLinesRaw.push({ osmId: wf.osmId, name: wf.name || '', widthM, ptsGrid });
      }
    }
  }

  let maskCount = 0;
  for (let i = 0; i < totalCells; i++) {
    if (maskObj[i] !== OBJ_NONE && valid[i] !== 0) maskCount++;
  }
  log(`Máscara M: ${maskCount} celdas (${((maskCount / totalCells) * 100).toFixed(2)}%) | ${objectMeta.length} objetos.`);

  // 3) Solve Laplace harmonic interpolation inside M (Dirichlet BC = DSM outside M)
  const laplace = solveLaplaceOnMask(
    dsm,
    valid,
    maskObj,
    width,
    height,
    DEFAULT_DTM_PARAMS.laplaceToleranceM,
    DEFAULT_DTM_PARAMS.laplaceMaxIters
  );
  const rawDrop = laplace.dropOut;
  log(
    `Laplace listo: ${laplace.components} componentes | máx ${laplace.maxItersUsed} iters | delta máx ${laplace.maxResidualM.toFixed(5)} m.`
  );

  // Apply per-object cap inside M; outside M rawDrop is already 0 exact
  for (let i = 0; i < totalCells; i++) {
    if (maskObj[i] !== OBJ_NONE) {
      const cap = capArr[i];
      if (rawDrop[i] > cap) rawDrop[i] = cap;
      if (rawDrop[i] < 0) rawDrop[i] = 0;
    } else {
      rawDrop[i] = 0;
    }
  }

  // 4) Outward border smoothing: Gaussian sigma=4m (1 cell), ONLY outside M up to 8m (2 cells),
  //    clamped to <= max original drop of any neighbor within the window.
  const finalDrop = new Float32Array(rawDrop);
  const featherSigmaCells = DEFAULT_DTM_PARAMS.borderFeatherSigmaM / spacingM; // 1.0
  const featherRadius = Math.round(DEFAULT_DTM_PARAMS.borderFeatherMaxDistM / spacingM); // 2
  const twoSigmaSq = 2 * featherSigmaCells * featherSigmaCells;
  const maxDistSq = featherRadius * featherRadius + 1e-6;

  const kernelOffsets: Array<{ dx: number; dz: number; w: number }> = [];
  for (let dz = -featherRadius; dz <= featherRadius; dz++) {
    for (let dx = -featherRadius; dx <= featherRadius; dx++) {
      const dSq = dx * dx + dz * dz;
      if (dSq <= maxDistSq) {
        kernelOffsets.push({ dx, dz, w: Math.exp(-dSq / twoSigmaSq) });
      }
    }
  }

  for (let gz = 0; gz < height; gz++) {
    const rowOff = gz * width;
    for (let gx = 0; gx < width; gx++) {
      const gi = rowOff + gx;
      if (valid[gi] === 0 || maskObj[gi] !== OBJ_NONE) continue;

      let touchesM = false;
      let maxNbDrop = 0;
      let bestCause = -1;
      let bestNbDrop = -1;
      let wSum = 0;
      let vSum = 0;

      for (let k = 0; k < kernelOffsets.length; k++) {
        const ko = kernelOffsets[k];
        const nx = gx + ko.dx;
        const nz = gz + ko.dz;
        if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
        const ni = nz * width + nx;
        if (valid[ni] === 0) continue;
        wSum += ko.w;
        const d = rawDrop[ni];
        if (maskObj[ni] !== OBJ_NONE) {
          touchesM = true;
          vSum += ko.w * d;
          if (d > maxNbDrop) maxNbDrop = d;
          if (d > bestNbDrop) {
            bestNbDrop = d;
            bestCause = causeArr[ni];
          }
        }
      }

      if (touchesM && maxNbDrop > 0 && wSum > 0) {
        const smoothed = Math.min(maxNbDrop, vSum / wSum);
        if (smoothed > 0) {
          finalDrop[gi] = smoothed;
          maskObj[gi] = OBJ_BORDER;
          causeArr[gi] = bestCause;
        }
      }
    }
  }

  // 5) Rivers & streams: cumulative downstream min of DSM + 10 m smoothing,
  //    max cut 1.5 m (lines) / 3.0 m (polygons) added on top of post-Laplace DTM,
  //    1:1.5 bank slopes strictly within 6 m of shoreline.
  const waterLines = stitchWaterChains(waterLinesRaw, 0.75);
  waterPolys.sort((a, b) => a.osmId - b.osmId);

  const waterCarve = new Float32Array(totalCells);
  const waterCauseArr = new Int32Array(totalCells);
  waterCauseArr.fill(-1);
  const bankMaxDistM = DEFAULT_DTM_PARAMS.riverBankMaxDistM; // 6 m
  const bankMaxCells = bankMaxDistM / spacingM; // 1.5 cells
  const bankPad = Math.ceil(bankMaxCells);
  const polyCellsScratch: number[] = [];

  const applyWaterCarve = (gi: number, carveM: number, causeId: number) => {
    if (carveM > waterCarve[gi]) {
      waterCarve[gi] = carveM;
      waterCauseArr[gi] = causeId;
    }
  };

  // Helper to sample bilinear DSM at continuous grid coordinate
  const sampleDsm = (gx: number, gz: number): number => {
    const cx = Math.max(0, Math.min(width - 1.0001, gx));
    const cz = Math.max(0, Math.min(height - 1.0001, gz));
    const x0 = Math.floor(cx);
    const z0 = Math.floor(cz);
    const tx = cx - x0;
    const tz = cz - z0;
    const i00 = z0 * width + x0;
    const i10 = i00 + 1;
    const i01 = i00 + width;
    const i11 = i01 + 1;
    if (valid[i00] === 0 && valid[i10] === 0 && valid[i01] === 0 && valid[i11] === 0) return NaN;
    const v00 = valid[i00] ? dsm[i00] : dsm[i00];
    const v10 = valid[i10] ? dsm[i10] : v00;
    const v01 = valid[i01] ? dsm[i01] : v00;
    const v11 = valid[i11] ? dsm[i11] : v00;
    return (v00 * (1 - tx) + v10 * tx) * (1 - tz) + (v01 * (1 - tx) + v11 * tx) * tz;
  };

  // 5a) Water lines (max cut 1.5 m)
  for (let wi = 0; wi < waterLines.length; wi++) {
    const wl = waterLines[wi];
    const pts = wl.ptsGrid;
    const nPts = pts.length >> 1;
    if (nPts < 2) continue;

    // Sample DSM along polyline in forward order
    const rawS: number[] = [0];
    const rawY: number[] = [sampleDsm(pts[0], pts[1])];
    let totalLenM = 0;
    for (let k = 0; k < nPts - 1; k++) {
      const ax = pts[k * 2];
      const az = pts[k * 2 + 1];
      const bx = pts[(k + 1) * 2];
      const bz = pts[(k + 1) * 2 + 1];
      const segM = Math.hypot(bx - ax, bz - az) * spacingM;
      if (segM < 0.1) continue;
      const steps = Math.max(1, Math.ceil(segM / spacingM));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        rawS.push(totalLenM + segM * t);
        rawY.push(sampleDsm(ax + (bx - ax) * t, az + (bz - az) * t));
      }
      totalLenM += segM;
    }
    if (rawS.length < 2) continue;

    // Orient downhill in DSM
    const startAvg = rawY[0];
    const endAvg = rawY[rawY.length - 1];
    const reverse = Number.isFinite(startAvg) && Number.isFinite(endAvg) && startAvg < endAvg;
    const stationsS = reverse ? rawS.map((s) => totalLenM - s).reverse() : rawS;
    const dsmAtS = reverse ? rawY.slice().reverse() : rawY;
    const waterProf = computeCumulativeDownstreamWaterProfile(
      stationsS,
      dsmAtS,
      DEFAULT_DTM_PARAMS.riverSmoothSigmaM
    );

    const causeId = objectMeta.length;
    objectMeta.push({ kind: OBJ_WATER, osmId: wl.osmId, name: wl.name || '' });
    const halfWM = Math.max(0.5, wl.widthM * 0.5);
    const maxCutM = DEFAULT_DTM_PARAMS.riverMaxCutLineM; // 1.5 m
    const maxRadCells = (halfWM + bankMaxDistM) / spacingM;
    const pad = Math.ceil(maxRadCells);

    let accM = 0;
    for (let k = 0; k < nPts - 1; k++) {
      const ax = pts[k * 2];
      const az = pts[k * 2 + 1];
      const bx = pts[(k + 1) * 2];
      const bz = pts[(k + 1) * 2 + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const segCells = Math.hypot(dx, dz);
      const segM = segCells * spacingM;
      const lenSq = dx * dx + dz * dz;

      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
      const z0 = Math.max(0, Math.floor(Math.min(az, bz) - pad));
      const z1 = Math.min(height - 1, Math.ceil(Math.max(az, bz) + pad));

      for (let gz = z0; gz <= z1; gz++) {
        for (let gx = x0; gx <= x1; gx++) {
          const gi = gz * width + gx;
          if (valid[gi] === 0) continue;
          let t = 0;
          if (lenSq > 1e-12) {
            t = ((gx - ax) * dx + (gz - az) * dz) / lenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          const distM = Math.hypot(gx - (ax + dx * t), gz - (az + dz * t)) * spacingM;
          if (distM > halfWM + bankMaxDistM) continue;
          const sFwd = accM + t * segM;
          const sProf = reverse ? totalLenM - sFwd : sFwd;
          const waterY = interpolateProfile(stationsS, waterProf, sProf);
          if (!Number.isFinite(waterY)) continue;
          const distFromBankM = Math.max(0, distM - halfWM);
          const targetY = waterY + distFromBankM / 1.5;
          const postLaplaceY = dsm[gi] - finalDrop[gi];
          if (targetY < postLaplaceY) {
            const carve = Math.min(maxCutM, postLaplaceY - targetY);
            applyWaterCarve(gi, carve, causeId);
          }
        }
      }
      accM += segM;
    }
  }

  // 5b) Water polygons (max cut 3.0 m)
  for (let wi = 0; wi < waterPolys.length; wi++) {
    const wp = waterPolys[wi];
    rasterizePolygonCellList(wp.ptsGrid, width, height, polyCellsScratch);
    if (polyCellsScratch.length === 0) continue;

    const axis = computeMajorAxis(wp.ptsGrid);
    let pMin = Infinity;
    let pMax = -Infinity;
    let lowSum = 0;
    let lowCnt = 0;
    let highSum = 0;
    let highCnt = 0;
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const gi = polyCellsScratch[i];
      if (valid[gi] === 0) continue;
      const gz = Math.floor(gi / width);
      const gx = gi - gz * width;
      const p = ((gx - axis.cx) * axis.ux + (gz - axis.cz) * axis.uz) * spacingM;
      if (p < pMin) pMin = p;
      if (p > pMax) pMax = p;
    }
    if (!Number.isFinite(pMin) || !Number.isFinite(pMax)) continue;
    const spanM = Math.max(4, pMax - pMin);
    const binSizeM = spacingM;
    const binCount = Math.max(2, Math.ceil(spanM / binSizeM) + 1);
    const binMin = new Float64Array(binCount);
    binMin.fill(Infinity);

    for (let i = 0; i < polyCellsScratch.length; i++) {
      const gi = polyCellsScratch[i];
      if (valid[gi] === 0) continue;
      const gz = Math.floor(gi / width);
      const gx = gi - gz * width;
      const p = ((gx - axis.cx) * axis.ux + (gz - axis.cz) * axis.uz) * spacingM;
      const bi = Math.max(0, Math.min(binCount - 1, Math.floor((p - pMin) / binSizeM)));
      if (dsm[gi] < binMin[bi]) binMin[bi] = dsm[gi];
      if (p - pMin <= spanM * 0.25) {
        lowSum += dsm[gi];
        lowCnt++;
      } else if (pMax - p <= spanM * 0.25) {
        highSum += dsm[gi];
        highCnt++;
      }
    }

    const reverse = lowCnt > 0 && highCnt > 0 && lowSum / lowCnt < highSum / highCnt;
    const stationsS: number[] = [];
    const dsmAtS: number[] = [];
    for (let b = 0; b < binCount; b++) {
      const bi = reverse ? binCount - 1 - b : b;
      const val = binMin[bi];
      if (!Number.isFinite(val)) continue;
      stationsS.push(b * binSizeM);
      dsmAtS.push(val);
    }
    if (stationsS.length === 0) continue;
    const waterProf = computeCumulativeDownstreamWaterProfile(
      stationsS,
      dsmAtS,
      DEFAULT_DTM_PARAMS.riverSmoothSigmaM
    );

    const causeId = objectMeta.length;
    objectMeta.push({ kind: OBJ_WATER, osmId: wp.osmId, name: wp.name || '' });
    const maxCutM = DEFAULT_DTM_PARAMS.riverMaxCutPolyM; // 3.0 m

    // Carve interior & apply 1:1.5 bank within 6 m of shoreline
    for (let i = 0; i < polyCellsScratch.length; i++) {
      const gi = polyCellsScratch[i];
      if (valid[gi] === 0) continue;
      const gz = Math.floor(gi / width);
      const gx = gi - gz * width;
      const p = ((gx - axis.cx) * axis.ux + (gz - axis.cz) * axis.uz) * spacingM;
      const sProf = reverse ? pMax - p : p - pMin;
      const waterY = interpolateProfile(stationsS, waterProf, sProf);
      const postLaplaceY = dsm[gi] - finalDrop[gi];
      if (waterY < postLaplaceY) {
        const carve = Math.min(maxCutM, postLaplaceY - waterY);
        applyWaterCarve(gi, carve, causeId);
      }

      // Bank slope 1:1.5 only within 6 m outside shoreline
      for (let dz = -bankPad; dz <= bankPad; dz++) {
        const nz = gz + dz;
        if (nz < 0 || nz >= height) continue;
        for (let dx = -bankPad; dx <= bankPad; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= width) continue;
          const distM = Math.hypot(dx, dz) * spacingM;
          if (distM === 0 || distM > bankMaxDistM) continue;
          const ni = nz * width + nx;
          if (valid[ni] === 0) continue;
          const np = ((nx - axis.cx) * axis.ux + (nz - axis.cz) * axis.uz) * spacingM;
          const nS = reverse ? pMax - np : np - pMin;
          const nWaterY = interpolateProfile(stationsS, waterProf, nS);
          const bankTargetY = nWaterY + distM / 1.5;
          const nPostY = dsm[ni] - finalDrop[ni];
          if (bankTargetY < nPostY) {
            const carve = Math.min(maxCutM, nPostY - bankTargetY);
            applyWaterCarve(ni, carve, causeId);
          }
        }
      }
    }
  }

  // Combine water carve onto finalDrop
  let waterCarvedCells = 0;
  for (let i = 0; i < totalCells; i++) {
    const wc = waterCarve[i];
    if (wc > 0) {
      finalDrop[i] += wc;
      waterCarvedCells++;
    }
  }

  // 6) Quantize drops to Uint16 centimeters per tile, pack into net/n_{sx}_{sz}.bin, and compute stats
  fs.mkdirSync(outDir, { recursive: true });
  const packBuckets = new Map<string, Array<{ name: string; data: Uint8Array }>>();

  const globalAcc = makeDropAcc();
  const typeAcc = new Map<number, ReturnType<typeof makeDropAcc>>([
    [OBJ_BUILDING, makeDropAcc()],
    [OBJ_BRIDGE, makeDropAcc()],
    [OBJ_VIADUCT, makeDropAcc()],
    [OBJ_WATER, makeDropAcc()],
    [OBJ_BORDER, makeDropAcc()],
  ]);
  const muniStatsMap = new Map<string, ReturnType<typeof makeDropAcc>>();
  const topDrops: TopDropCell[] = [];
  let minTopDropM = 0;

  let totalDropSumM = 0;
  let outsideMDropSumM = 0;
  let outsideMAllDropSumM = 0; // outside M, border, and water (MUST be 0!)
  let globalNan = 0;
  let globalRaised = 0;

  // Quantize globally so shared borders are guaranteed byte-identical
  const dropCmAll = new Uint16Array(totalCells);
  for (let i = 0; i < totalCells; i++) {
    if (valid[i] === 0) continue;
    const d = finalDrop[i];
    if (!Number.isFinite(d)) {
      globalNan++;
      continue;
    }
    if (d < 0) {
      globalRaised++;
      dropCmAll[i] = 0;
      continue;
    }
    const cm = Math.min(65535, Math.round(d * 100));
    dropCmAll[i] = cm;
  }

  // Track unique cells (no double counting on borders) for global & object stats
  const counted = new Uint8Array(totalCells);
  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const tile = reader.readTileData(ix, iz);
    const ox = (ix - minIx) * stepCells;
    const oz = (iz - minIz) * stepCells;
    const tileMinX = manifest.gridOriginXZ.minX + ix * tileSize;
    const tileMinZ = manifest.gridOriginXZ.minZ + iz * tileSize;

    const u16 = new Uint16Array(samplesPerSide * samplesPerSide);
    const rawBuf = new Uint8Array(u16.byteLength);
    const dv = new DataView(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);

    for (let rz = 0; rz < samplesPerSide; rz++) {
      const gz = oz + rz;
      const gRow = gz * width + ox;
      const tRow = rz * samplesPerSide;
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const gi = gRow + cx;
        const cm = dropCmAll[gi];
        u16[tRow + cx] = cm;
        dv.setUint16((tRow + cx) * 2, cm, true);

        if (counted[gi] !== 0) continue;
        counted[gi] = 1;

        const dropM = cm * 0.01;
        const bin = Math.min(2500, cm);
        const wc = waterCarve[gi];
        const mk = maskObj[gi];

        globalAcc.cells++;
        globalAcc.hist[bin]++;
        if (cm > 0) {
          globalAcc.lowered++;
          globalAcc.dropSumM += dropM;
          totalDropSumM += dropM;
          if (dropM > globalAcc.maxDropM) globalAcc.maxDropM = dropM;
          if (mk === OBJ_NONE || mk === OBJ_BORDER) {
            outsideMDropSumM += dropM;
            if (mk === OBJ_NONE && wc <= 0) {
              outsideMAllDropSumM += dropM;
            }
          }
        }

        // Attribute to object type stats
        const isCoreM = mk === OBJ_BUILDING || mk === OBJ_BRIDGE || mk === OBJ_VIADUCT;
        const attrKind = isCoreM ? mk : wc > 0 ? OBJ_WATER : mk === OBJ_BORDER ? OBJ_BORDER : OBJ_NONE;
        if (attrKind !== OBJ_NONE) {
          const ta = typeAcc.get(attrKind)!;
          ta.cells++;
          ta.hist[bin]++;
          if (cm > 0) {
            ta.lowered++;
            ta.dropSumM += dropM;
            if (dropM > ta.maxDropM) ta.maxDropM = dropM;
          }
        }

        const localX = -tileSize * 0.5 + cx * spacingM;
        const localZ = -tileSize * 0.5 + rz * spacingM;
        const muni = getMunicipioAtLocal(tile, tileSize, manifest.municipalities, localX, localZ);
        let ms = muniStatsMap.get(muni);
        if (!ms) {
          ms = makeDropAcc();
          muniStatsMap.set(muni, ms);
        }
        ms.cells++;
        ms.hist[bin]++;
        if (cm > 0) {
          ms.lowered++;
          ms.dropSumM += dropM;
          if (dropM > ms.maxDropM) ms.maxDropM = dropM;
        }

        // Top 20 drops with causing object
        if (cm > 0 && (topDrops.length < 20 || dropM > minTopDropM)) {
          const worldX = tileMinX + cx * spacingM;
          const worldZ = tileMinZ + rz * spacingM;
          const cIdx = isCoreM
            ? causeArr[gi]
            : wc > 0
              ? waterCauseArr[gi]
              : causeArr[gi];
          const meta = cIdx >= 0 && cIdx < objectMeta.length ? objectMeta[cIdx] : null;
          const causaTipo: DtmObjectKind = meta
            ? objKindLabel(meta.kind)
            : mk === OBJ_BORDER
              ? 'borde'
              : wc > 0
                ? 'cauce'
                : 'ninguno';
          topDrops.push({
            tile: key,
            localX,
            localZ,
            worldX,
            worldZ,
            lat: zToLat(worldZ, manifest.origin),
            lng: xToLng(worldX, manifest.origin),
            dsmM: heightBase + dsm[gi],
            dtmM: heightBase + dsm[gi] - dropM,
            dropM,
            municipio: muni,
            causa: {
              tipo: causaTipo,
              osmId: meta?.osmId ?? 0,
              nombre: meta?.name ?? '',
            },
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

    const gz = gzipDeterministic(rawBuf);
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const packKey = `${sx}_${sz}`;
    let bucket = packBuckets.get(packKey);
    if (!bucket) {
      bucket = [];
      packBuckets.set(packKey, bucket);
    }
    bucket.push({ name: `b_${ix}_${iz}`, data: gz });
  }

  // Write deterministic ABPK packs n_{sx}_{sz}.bin
  const sortedPackKeys = Array.from(packBuckets.keys()).sort(compareStringsAsc);
  let totalNetBytes = 0;
  for (const pk of sortedPackKeys) {
    const abpk = encodeMapPack(packBuckets.get(pk)!);
    fs.writeFileSync(path.join(outDir, `n_${pk}.bin`), abpk);
    totalNetBytes += abpk.byteLength;
  }

  // Remove any stale packs in outDir when running full valley? Keep untouched if filtered.
  const fechaGeneracion = options.fechaGeneracion ?? new Date().toISOString();
  const netIndex: NetIndex = {
    version: 2,
    fechaGeneracion,
    fuentes: {
      manifest: 'public/maps/aburra/manifest.json',
      packs: reader.getReadPackFiles(),
      tilesTotal: tileKeys.length,
    },
    hashEntrada,
    parametros: { ...DEFAULT_DTM_PARAMS },
    tiles: tileKeys,
  };
  const indexJson = JSON.stringify(netIndex, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, 'index.json'), indexJson, 'utf8');
  totalNetBytes += Buffer.byteLength(indexJson, 'utf8');

  // Verify borders & invariants on written packs
  const validation = validateDtmOutput({ mapsRoot, netDir: outDir, tileKeys });
  if (!validation.ok) {
    throw new Error(`Validación DTM falló: ${validation.errors.slice(0, 5).join(' | ')}`);
  }

  const porTipoObjeto: ObjectTypeDropStats[] = (
    [
      [OBJ_BUILDING, 'edificio'],
      [OBJ_BRIDGE, 'puente'],
      [OBJ_VIADUCT, 'viaducto'],
      [OBJ_WATER, 'cauce'],
      [OBJ_BORDER, 'borde'],
    ] as const
  ).map(([code, tipo]) => ({
    tipo,
    ...finalizeDropAcc(typeAcc.get(code)!),
  }));

  const porMunicipio: MunicipalityDropStats[] = Array.from(muniStatsMap.entries())
    .map(([municipio, ms]) => ({ municipio, ...finalizeDropAcc(ms) }))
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
    celdasTotales: globalAcc.cells,
    celdasEnMascaraM: maskCount,
    celdasBajadas: globalAcc.lowered,
    celdasSubidas: globalRaised,
    porcentajeBajadaFueraDeM: totalDropSumM > 0 ? (outsideMDropSumM / totalDropSumM) * 100 : 0,
    porcentajeBajadaFueraDeMyBordeYCauce:
      totalDropSumM > 0 ? (outsideMAllDropSumM / totalDropSumM) * 100 : 0,
    laplace: {
      componentes: laplace.components,
      iteracionesMax: laplace.maxItersUsed,
      residualMaxM: laplace.maxResidualM,
    },
    bajadaGlobal: (() => {
      const gs = finalizeDropAcc(globalAcc);
      return { meanM: gs.meanDropM, p50M: gs.p50DropM, p95M: gs.p95DropM, maxM: gs.maxDropM };
    })(),
    cauces: {
      poligonos: waterPolys.length,
      lineas: waterLines.length,
      celdasTalladas: waterCarvedCells,
    },
    porTipoObjeto,
    porMunicipio,
    top20Bajadas: topDrops,
    validacion: {
      nanCount: globalNan + validation.nanCount,
      raisedCount: globalRaised + validation.raisedCount,
      borderDiffCount: validation.borderDiffCount,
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
    `Listo en ${report.duracionS.toFixed(1)} s | ${report.packsGenerados} packs | ${report.tamanoNetMb.toFixed(2)} MB | fuera M+borde+cauce: ${report.porcentajeBajadaFueraDeMyBordeYCauce.toFixed(4)}%`
  );
  return { netIndex, report };
}

/**
 * Validates generated net/n_*.bin packs containing Uint16 bajada grids (b_{ix}_{iz}):
 * - Exact 126×126 Uint16 payload size, no NaN
 * - 0 cm difference on shared borders between adjacent b_ tiles
 * - Reports total net/ size in bytes/MB
 */
export function validateDtmOutput(options: {
  mapsRoot?: string;
  netDir?: string;
  tileKeys?: string[];
  maxNetMb?: number;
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
      totalBytes: 0,
      totalMb: 0,
      nanCount: 0,
      raisedCount: 0,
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
  const netPacks = new Map<string, ReturnType<typeof parseMapPack>>();
  const tileKeys = (options.tileKeys ?? netIndex.tiles).slice().sort(compareStringsAsc);
  const tileSet = new Set(tileKeys);

  let totalBytes = fs.statSync(indexPath).size;
  const getNetPack = (sx: number, sz: number) => {
    const fn = `n_${sx}_${sz}.bin`;
    let p = netPacks.get(fn);
    if (!p) {
      const fp = path.join(netDir, fn);
      if (!fs.existsSync(fp)) {
        throw new Error(`Falta pack DTM ${fn}`);
      }
      const buf = fs.readFileSync(fp);
      totalBytes += buf.byteLength;
      p = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      netPacks.set(fn, p);
    }
    return p;
  };

  const northEdge = new Map<string, Uint16Array>();
  const southEdge = new Map<string, Uint16Array>();
  const westEdge = new Map<string, Uint16Array>();
  const eastEdge = new Map<string, Uint16Array>();

  let nanCount = 0;
  let raisedCount = 0;
  let borderDiffCount = 0;
  let maxBorderDiffCm = 0;

  for (const key of tileKeys) {
    const [ix, iz] = parsePairKey(key);
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    const np = getNetPack(sx, sz);
    const gz = readMapPackEntryCopy(np, `b_${ix}_${iz}`);
    if (!gz) {
      errors.push(`Falta entrada b_${ix}_${iz} en n_${sx}_${sz}.bin`);
      continue;
    }
    const raw = decompressGzipIfNeeded(gz);
    if (raw.byteLength !== samplesPerSide * samplesPerSide * 2) {
      errors.push(`Tamaño inválido de b_${ix}_${iz}: ${raw.byteLength} bytes`);
      continue;
    }
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

    const nEdge = new Uint16Array(samplesPerSide);
    const sEdge = new Uint16Array(samplesPerSide);
    const wEdge = new Uint16Array(samplesPerSide);
    const eEdge = new Uint16Array(samplesPerSide);

    for (let rz = 0; rz < samplesPerSide; rz++) {
      for (let cx = 0; cx < samplesPerSide; cx++) {
        const i = rz * samplesPerSide + cx;
        const dropCm = dv.getUint16(i * 2, true);
        if (!Number.isFinite(dropCm)) {
          nanCount++;
          continue;
        }
        if (dropCm < 0) raisedCount++;
        if (rz === 0) nEdge[cx] = dropCm;
        if (rz === samplesPerSide - 1) sEdge[cx] = dropCm;
        if (cx === 0) wEdge[rz] = dropCm;
        if (cx === samplesPerSide - 1) eEdge[rz] = dropCm;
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

  const totalMb = totalBytes / (1024 * 1024);
  if (nanCount > 0) errors.push(`NaN encontrados: ${nanCount}`);
  if (raisedCount > 0) errors.push(`Celdas con bajada negativa: ${raisedCount}`);
  if (borderDiffCount > 0) errors.push(`Diferencias en bordes compartidos: ${borderDiffCount} (máx ${maxBorderDiffCm} cm)`);
  if (options.maxNetMb !== undefined && totalMb > options.maxNetMb) {
    errors.push(`Tamaño net/ (${totalMb.toFixed(2)} MB) supera el límite de ${options.maxNetMb.toFixed(2)} MB`);
  }

  return {
    ok: errors.length === 0,
    tilesChecked: tileKeys.length,
    packsChecked: netPacks.size,
    totalBytes,
    totalMb,
    nanCount,
    raisedCount,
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
    const maxMbArg = getArg(args, '--max-mb=');
    const maxNetMb = maxMbArg ? Number(maxMbArg) : undefined;
    const res = validateDtmOutput({ mapsRoot, netDir: outDir, maxNetMb });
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
