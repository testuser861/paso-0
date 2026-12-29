import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import {
  decodeHeightGrid,
  decodeTileBytes,
  sampleHeightGridBilinear,
} from '../../src/world/streaming/aburraReaders';
import {
  heightDmToFloors25d,
  estimateBuildingHeightFromGrid,
  latLngToUtm18N,
  type BuildingHeight25dSampleGrid,
} from '../../src/world/streaming/buildingHeights25d';
import {
  DIAG_METERS_PER_DEG_LAT,
  worldXZToLatLng,
} from '../../src/world/streaming/labDiagnosticCapture';
import {
  SUPERTILE_TILE_SPAN,
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  type MapPackEntryInput,
} from '../../src/world/streaming/mapPacks';
import type {
  AburraManifest,
  TileBuilding,
  TileData,
} from '../../src/world/streaming/types';
import {
  MANIFEST_CACHE_PATH,
  MANIFEST_URL,
  findCoveringSources,
  loadManifestSources,
  sampleWindow,
  withRetry,
  type ManifestSource,
} from './extraer_25d';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAPS_DIR = path.resolve('public/maps/aburra');
const PACKS_DIR = path.join(MAPS_DIR, 'packs');
const MANIFEST_PATH = path.join(MAPS_DIR, 'manifest.json');

const OB_V3_SHARD_URL =
  'https://storage.googleapis.com/open-buildings-data/v3/polygons_s2_level_4_gzip/8e5_buildings.csv.gz';

const DEFAULT_MIN_CONFIDENCE = 0.72;
const MIN_AREA_M2 = 16;
const SIMPLIFY_COLLINEAR_TOL_M = 0.25;
const MAX_OSM_OVERLAP_RATIO = 0.15;
const ROAD_CLEARANCE_MARGIN_M = 0.8;
const WATER_LINE_MIN_HALF_M = 2.0;
const WATER_LINE_MARGIN_M = 1.0;
const RAIL_CLEARANCE_HALF_M = 4.0;
const GREEN_MAX_OVERLAP_RATIO = 0.05;
const PLAZA_MAX_OVERLAP_RATIO = 0.05;
const WATER_POLY_MAX_OVERLAP_RATIO = 0.02;
const TILE_MARGIN_25D_M = 12;
const SPARSE_MIN_ROADS = 3;
const SPARSE_MAX_OSM_BUILDINGS = 15;

// Negative OSM ID base: -(10_000_000 + (ix * 100 + iz) * 100_000 + localSeq)
// Max for ix<=39, iz<=71 is ~407M, safely inside signed 32-bit int and never colliding with OSM.
const NEG_ID_BASE = 10_000_000;
const NEG_ID_TILE_STRIDE = 100_000;

interface CliOptions {
  dryRun: boolean;
  revert: boolean;
  all: boolean;
  sparseOnly: boolean;
  tiles: Set<string> | null;
  minConfidence: number;
  obCsvPath: string | null;
}

interface Poly2D {
  /** Local tile meters [x0, z0, x1, z1, ...], no repeated closing vertex */
  pts: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  areaM2: number;
}

interface LineObstacle {
  pts: number[];
  halfW: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface CandidateBuilding {
  plusCode: string;
  confidence: number;
  csvAreaM2: number;
  poly: Poly2D;
}

type RejectReason =
  | 'invalid_poly'
  | 'area_after_simplify'
  | 'outside_tile'
  | 'overlap_osm'
  | 'overlap_ob'
  | 'road'
  | 'water'
  | 'plaza'
  | 'green'
  | 'rail';

interface TileStats {
  tileKey: string;
  osmPreserved: number;
  prevObCount: number;
  nextObCount: number;
  candidates: number;
  accepted: number;
  rejected: Record<RejectReason, number>;
  heights25d: number;
  heightsFallback: number;
  styles: Record<number, number>;
  changed: boolean;
}

function emptyRejects(): Record<RejectReason, number> {
  return {
    invalid_poly: 0,
    area_after_simplify: 0,
    outside_tile: 0,
    overlap_osm: 0,
    overlap_ob: 0,
    road: 0,
    water: 0,
    plaza: 0,
    green: 0,
    rail: 0,
  };
}

function printUsage(): void {
  console.log(`Uso:
  npx tsx tools/edificios/rellenar_ob.ts [opciones]

Modos de selección (requiere al menos uno):
  --tiles=7_43,4_47       Procesa solo los tiles indicados
  --sparse-only           Solo tiles con >= ${SPARSE_MIN_ROADS} vías y < ${SPARSE_MAX_OSM_BUILDINGS} edificios OSM
  --all                   Todos los tiles presentes en public/maps/aburra/packs/p_*.bin
  --revert                Elimina todos los edificios con source === 'google_ob'

Opciones:
  --dry-run               No escribe ningún archivo; muestra reporte completo
  --min-confidence=0.72   Confianza mínima de Google Open Buildings v3 (defecto: ${DEFAULT_MIN_CONFIDENCE})
  --ob-csv=/ruta/al.gz    Usa un CSV.gz (o CSV) local en vez de transmitir 8e5_buildings.csv.gz`);
}

function parseCliArgs(argv: ReadonlyArray<string>): CliOptions | null {
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    return null;
  }

  let dryRun = false;
  let revert = false;
  let all = false;
  let sparseOnly = false;
  let tiles: Set<string> | null = null;
  let minConfidence = DEFAULT_MIN_CONFIDENCE;
  let obCsvPath: string | null = null;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--revert') {
      revert = true;
    } else if (arg === '--all') {
      all = true;
    } else if (arg === '--sparse-only') {
      sparseOnly = true;
    } else if (arg.startsWith('--tiles=')) {
      const raw = arg.slice('--tiles='.length).trim();
      tiles = new Set(
        raw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => /^\d+_\d+$/.test(s))
      );
      if (tiles.size === 0) {
        throw new Error(`--tiles no contiene claves válidas (ej. --tiles=7_43,4_47): "${raw}"`);
      }
    } else if (arg.startsWith('--min-confidence=')) {
      const v = Number(arg.slice('--min-confidence='.length));
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw new Error(`--min-confidence inválido: ${arg}`);
      }
      minConfidence = v;
    } else if (arg.startsWith('--ob-csv=')) {
      obCsvPath = arg.slice('--ob-csv='.length).trim();
    } else {
      throw new Error(`Opción desconocida: ${arg}`);
    }
  }

  if (!revert && !all && !sparseOnly && !tiles) {
    printUsage();
    throw new Error('Debes indicar --tiles=..., --sparse-only, --all o --revert.');
  }

  return { dryRun, revert, all, sparseOnly, tiles, minConfidence, obCsvPath };
}

function latLngToWorldXZ(
  lat: number,
  lng: number,
  origin: { lat: number; lng: number },
  metersPerDegLng: number
): { x: number; z: number } {
  return {
    x: (lng - origin.lng) * metersPerDegLng,
    z: -(lat - origin.lat) * DIAG_METERS_PER_DEG_LAT,
  };
}

function computePolygonMetrics(pts: ReadonlyArray<number>): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  areaM2: number;
} | null {
  const n = pts.length >> 1;
  if (n < 3) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let doubleArea = 0;
  let cxNum = 0;
  let czNum = 0;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = pts[i * 2];
    const z0 = pts[i * 2 + 1];
    const x1 = pts[j * 2];
    const z1 = pts[j * 2 + 1];
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (z0 < minZ) minZ = z0;
    if (z0 > maxZ) maxZ = z0;
    const cross = x0 * z1 - x1 * z0;
    doubleArea += cross;
    cxNum += (x0 + x1) * cross;
    czNum += (z0 + z1) * cross;
  }

  const areaM2 = Math.abs(doubleArea) * 0.5;
  if (areaM2 < 1e-4) return null;

  const inv = 1 / (3 * doubleArea);
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    cx: cxNum * inv,
    cz: czNum * inv,
    areaM2,
  };
}

function makePolyFromDm(ptsDm: ReadonlyArray<number>): Poly2D | null {
  const raw: number[] = [];
  const n = ptsDm.length >> 1;
  for (let i = 0; i < n; i++) {
    raw.push(ptsDm[i * 2] * 0.1, ptsDm[i * 2 + 1] * 0.1);
  }
  stripClosingVertex(raw);
  const metrics = computePolygonMetrics(raw);
  if (!metrics) return null;
  return { pts: raw, ...metrics };
}

function stripClosingVertex(pts: number[]): void {
  while (pts.length >= 8) {
    const dx = pts[pts.length - 2] - pts[0];
    const dz = pts[pts.length - 1] - pts[1];
    if (dx * dx + dz * dz < 1e-4) {
      pts.length -= 2;
    } else {
      break;
    }
  }
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-10) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  const dx = px - (ax + t * abx);
  const dz = pz - (az + t * abz);
  return dx * dx + dz * dz;
}

/**
 * Removes nearly collinear ring vertices while keeping closed polygon shape intact
 * and dropping consecutive duplicate vertices that would collapse after decimeter rounding.
 */
function simplifyRingCollinear(pts: ReadonlyArray<number>, tolM: number): number[] {
  const n = pts.length >> 1;
  if (n <= 3) return [...pts];

  const verts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const z = pts[i * 2 + 1];
    const prev = verts[verts.length - 1];
    if (!prev || Math.hypot(x - prev[0], z - prev[1]) >= 0.15) {
      verts.push([x, z]);
    }
  }
  while (
    verts.length >= 4 &&
    Math.hypot(verts[verts.length - 1][0] - verts[0][0], verts[verts.length - 1][1] - verts[0][1]) < 0.15
  ) {
    verts.pop();
  }

  const tolSq = tolM * tolM;
  let removed = true;
  while (removed && verts.length > 4) {
    removed = false;
    for (let i = 0; i < verts.length && verts.length > 4; i++) {
      const prev = verts[(i - 1 + verts.length) % verts.length];
      const curr = verts[i];
      const next = verts[(i + 1) % verts.length];
      const dSq = pointToSegmentDistSq(curr[0], curr[1], prev[0], prev[1], next[0], next[1]);
      if (dSq <= tolSq) {
        verts.splice(i, 1);
        removed = true;
        i--;
      }
    }
  }

  const out: number[] = [];
  for (const [x, z] of verts) {
    out.push(x, z);
  }
  return out;
}

function roundPolyToDm(pts: ReadonlyArray<number>): { polyDm: number[]; ptsM: number[] } | null {
  const dm: number[] = [];
  const n = pts.length >> 1;
  for (let i = 0; i < n; i++) {
    const x = Math.round(pts[i * 2] * 10);
    const z = Math.round(pts[i * 2 + 1] * 10);
    if (dm.length >= 2 && dm[dm.length - 2] === x && dm[dm.length - 1] === z) continue;
    dm.push(x, z);
  }
  while (dm.length >= 8 && dm[dm.length - 2] === dm[0] && dm[dm.length - 1] === dm[1]) {
    dm.length -= 2;
  }
  if (dm.length < 6) return null;
  const ptsM = dm.map((v) => v * 0.1);
  return { polyDm: dm, ptsM };
}

function pointInPolygon(px: number, pz: number, poly: ReadonlyArray<number>): boolean {
  const n = poly.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2];
    const zi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const zj = poly[j * 2 + 1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const o1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const o2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const o3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const o4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
    if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) return true;
  }
  const eps = 1e-9;
  if (Math.abs(o1) < eps && pointToSegmentDistSq(cx, cz, ax, az, bx, bz) < eps) return true;
  if (Math.abs(o2) < eps && pointToSegmentDistSq(dx, dz, ax, az, bx, bz) < eps) return true;
  if (Math.abs(o3) < eps && pointToSegmentDistSq(ax, az, cx, cz, dx, dz) < eps) return true;
  if (Math.abs(o4) < eps && pointToSegmentDistSq(bx, bz, cx, cz, dx, dz) < eps) return true;
  return false;
}

function bboxesOverlap(a: { minX: number; maxX: number; minZ: number; maxZ: number }, b: { minX: number; maxX: number; minZ: number; maxZ: number }): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxZ >= b.minZ && a.minZ <= b.maxZ;
}

/**
 * Estimates overlap ratio (intersectionArea / candidate.areaM2) using stratified sampling
 * over the bbox intersection, supporting arbitrary concave polygons accurately.
 */
function polygonOverlapRatioExceeds(
  cand: Poly2D,
  obs: Poly2D,
  maxRatio: number,
  checkCentroidInside: boolean
): boolean {
  if (!bboxesOverlap(cand, obs)) return false;
  if (checkCentroidInside && pointInPolygon(cand.cx, cand.cz, obs.pts)) return true;

  const ox0 = Math.max(cand.minX, obs.minX);
  const ox1 = Math.min(cand.maxX, obs.maxX);
  const oz0 = Math.max(cand.minZ, obs.minZ);
  const oz1 = Math.min(cand.maxZ, obs.maxZ);
  const ow = ox1 - ox0;
  const oz = oz1 - oz0;
  if (ow <= 1e-4 || oz <= 1e-4) return false;

  const overlapBoxArea = ow * oz;
  if (overlapBoxArea / cand.areaM2 <= maxRatio) return false;

  const nx = Math.max(10, Math.min(24, Math.ceil(ow / 0.75)));
  const nz = Math.max(10, Math.min(24, Math.ceil(oz / 0.75)));
  const totalSamples = nx * nz;
  const maxAllowedHits = Math.floor((maxRatio * cand.areaM2 * totalSamples) / overlapBoxArea);

  let hits = 0;
  const stepX = ow / nx;
  const stepZ = oz / nz;
  for (let iz = 0; iz < nz; iz++) {
    const z = oz0 + (iz + 0.5) * stepZ;
    for (let ix = 0; ix < nx; ix++) {
      const x = ox0 + (ix + 0.5) * stepX;
      if (pointInPolygon(x, z, cand.pts) && pointInPolygon(x, z, obs.pts)) {
        hits++;
        if (hits > maxAllowedHits) return true;
      }
    }
  }
  return false;
}

function polygonTouchesLineObstacle(cand: Poly2D, line: LineObstacle): boolean {
  if (
    cand.maxX < line.minX - line.halfW ||
    cand.minX > line.maxX + line.halfW ||
    cand.maxZ < line.minZ - line.halfW ||
    cand.minZ > line.maxZ + line.halfW
  ) {
    return false;
  }

  const hwSq = line.halfW * line.halfW;
  const pPts = cand.pts;
  const pN = pPts.length >> 1;
  const lPts = line.pts;
  const lN = lPts.length >> 1;

  for (let s = 0; s < lN - 1; s++) {
    const ax = lPts[s * 2];
    const az = lPts[s * 2 + 1];
    const bx = lPts[(s + 1) * 2];
    const bz = lPts[(s + 1) * 2 + 1];

    const segMinX = Math.min(ax, bx) - line.halfW;
    const segMaxX = Math.max(ax, bx) + line.halfW;
    const segMinZ = Math.min(az, bz) - line.halfW;
    const segMaxZ = Math.max(az, bz) + line.halfW;
    if (cand.maxX < segMinX || cand.minX > segMaxX || cand.maxZ < segMinZ || cand.minZ > segMaxZ) {
      continue;
    }

    if (pointToSegmentDistSq(cand.cx, cand.cz, ax, az, bx, bz) < hwSq) return true;
    if (pointInPolygon(ax, az, pPts) || pointInPolygon(bx, bz, pPts)) return true;

    for (let i = 0; i < pN; i++) {
      const j = (i + 1) % pN;
      const px = pPts[i * 2];
      const pz = pPts[i * 2 + 1];
      const qx = pPts[j * 2];
      const qz = pPts[j * 2 + 1];

      if (pointToSegmentDistSq(px, pz, ax, az, bx, bz) < hwSq) return true;
      if (pointToSegmentDistSq((px + qx) * 0.5, (pz + qz) * 0.5, ax, az, bx, bz) < hwSq) return true;
      if (segmentsIntersect(px, pz, qx, qz, ax, az, bx, bz)) return true;
    }
  }

  return false;
}

function makeLineObstacle(ptsDm: ReadonlyArray<number>, halfW: number): LineObstacle | null {
  const n = ptsDm.length >> 1;
  if (n < 2) return null;
  const pts: number[] = new Array(n * 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = ptsDm[i * 2] * 0.1;
    const z = ptsDm[i * 2 + 1] * 0.1;
    pts[i * 2] = x;
    pts[i * 2 + 1] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { pts, halfW, minX, maxX, minZ, maxZ };
}

/** Parses outer ring of a WKT POLYGON / MULTIPOLYGON into [lng, lat, ...]. */
function parseWktOuterRingLngLat(wkt: string): number[] | null {
  const trimmed = wkt.trim();
  const isPoly = /^POLYGON\s*\(/i.test(trimmed);
  const isMulti = /^MULTIPOLYGON\s*\(/i.test(trimmed);
  if (!isPoly && !isMulti) return null;

  const firstOpen = trimmed.indexOf(isMulti ? '(((' : '((');
  if (firstOpen < 0) return null;
  const start = firstOpen + (isMulti ? 3 : 2);
  const end = trimmed.indexOf(')', start);
  if (end < 0) return null;

  const ringStr = trimmed.slice(start, end);
  const coords = ringStr.split(',');
  const out: number[] = [];
  for (let i = 0; i < coords.length; i++) {
    const parts = coords[i].trim().split(/\s+/);
    if (parts.length < 2) continue;
    const lng = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    out.push(lng, lat);
  }
  return out.length >= 6 ? out : null;
}

/** Splits a single CSV line handling double-quoted fields containing commas. */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const len = line.length;
  while (i <= len) {
    if (i === len) {
      out.push('');
      break;
    }
    if (line[i] === '"') {
      i++;
      let field = '';
      while (i < len) {
        if (line[i] === '"') {
          if (i + 1 < len && line[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          field += line[i++];
        }
      }
      out.push(field);
      if (i < len && line[i] === ',') i++;
    } else {
      const nextComma = line.indexOf(',', i);
      if (nextComma < 0) {
        out.push(line.slice(i));
        break;
      }
      out.push(line.slice(i, nextComma));
      i = nextComma + 1;
    }
  }
  return out;
}

function estimateFallbackHeightDm(areaM2: number): number {
  if (areaM2 < 45) return 32; // 1 floor (~3.2 m)
  if (areaM2 < 140) return 64; // 2 floors (~6.4 m)
  if (areaM2 < 320) return 96; // 3 floors (~9.6 m)
  return 75; // large footprint warehouse/nave (~7.5 m)
}

function chooseStyleCode(areaM2: number, heightDm: number, floors: number): number {
  const heightM = heightDm * 0.1;
  if (areaM2 >= 320 && heightM <= 12.5) return 4; // industrial / bodega
  if (floors >= 5 || heightM >= 15.0) return 2; // moderno
  return 0; // residencial / ladrillo
}

function makeNegativeOsmId(ix: number, iz: number, localSeq: number): number {
  return -(NEG_ID_BASE + (ix * 100 + iz) * NEG_ID_TILE_STRIDE + localSeq);
}

function isBuildingArrayEqual(
  prev: ReadonlyArray<TileBuilding>,
  next: ReadonlyArray<TileBuilding>
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.osmId !== b.osmId ||
      a.source !== b.source ||
      a.obConfidence !== b.obConfidence ||
      a.styleCode !== b.styleCode ||
      a.floors !== b.floors ||
      a.heightDm !== b.heightDm ||
      a.baseYdm !== b.baseYdm ||
      a.polyDm.length !== b.polyDm.length
    ) {
      return false;
    }
    for (let j = 0; j < a.polyDm.length; j++) {
      if (a.polyDm[j] !== b.polyDm[j]) return false;
    }
  }
  return true;
}

async function ensureManifest25dCache(): Promise<ManifestSource[]> {
  if (!fs.existsSync(MANIFEST_CACHE_PATH) || fs.statSync(MANIFEST_CACHE_PATH).size < 100_000) {
    console.log(`Descargando manifiesto 2.5D -> ${MANIFEST_CACHE_PATH}...`);
    const res = await fetch(MANIFEST_URL);
    if (!res.ok) {
      throw new Error(`No se pudo descargar ${MANIFEST_URL} (HTTP ${res.status})`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(MANIFEST_CACHE_PATH, buf);
  }
  return loadManifestSources();
}

async function openObLineStream(obCsvPath: string | null): Promise<readline.Interface> {
  if (obCsvPath) {
    const resolved = path.resolve(obCsvPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`No existe el archivo --ob-csv=${resolved}`);
    }
    const rawStream = fs.createReadStream(resolved);
    const input = resolved.endsWith('.gz') ? rawStream.pipe(zlib.createGunzip()) : rawStream;
    return readline.createInterface({ input, crlfDelay: Infinity });
  }

  console.log(`Streaming Google Open Buildings v3 desde ${OB_V3_SHARD_URL}...`);
  const res = await fetch(OB_V3_SHARD_URL);
  if (!res.ok || !res.body) {
    throw new Error(`Error al descargar ${OB_V3_SHARD_URL} (HTTP ${res.status})`);
  }
  const nodeStream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  const gunzip = nodeStream.pipe(zlib.createGunzip());
  return readline.createInterface({ input: gunzip, crlfDelay: Infinity });
}

interface TargetTileInfo {
  key: string;
  ix: number;
  iz: number;
  sx: number;
  sz: number;
  packName: string;
  centerX: number;
  centerZ: number;
  tileMinX: number;
  tileMinZ: number;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

function makeTargetTileInfo(key: string, manifest: AburraManifest): TargetTileInfo {
  const [ixStr, izStr] = key.split('_');
  const ix = Number(ixStr);
  const iz = Number(izStr);
  const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
  const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
  const centerX = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
  const centerZ = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
  const half = manifest.tileSize * 0.5;
  const sw = worldXZToLatLng(centerX - half, centerZ + half, manifest.origin);
  const ne = worldXZToLatLng(centerX + half, centerZ - half, manifest.origin);
  return {
    key,
    ix,
    iz,
    sx,
    sz,
    packName: `p_${sx}_${sz}.bin`,
    centerX,
    centerZ,
    tileMinX: centerX - half,
    tileMinZ: centerZ - half,
    minLat: Math.min(sw.lat, ne.lat),
    maxLat: Math.max(sw.lat, ne.lat),
    minLng: Math.min(sw.lng, ne.lng),
    maxLng: Math.max(sw.lng, ne.lng),
  };
}

async function sample25dForTile(
  info: TargetTileInfo,
  manifest: AburraManifest,
  allSources: ReadonlyArray<ManifestSource>,
  imageCache: Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>
): Promise<BuildingHeight25dSampleGrid | null> {
  const half = manifest.tileSize * 0.5 + TILE_MARGIN_25D_M;
  const corners = [
    worldXZToLatLng(info.centerX - half, info.centerZ - half, manifest.origin),
    worldXZToLatLng(info.centerX + half, info.centerZ - half, manifest.origin),
    worldXZToLatLng(info.centerX - half, info.centerZ + half, manifest.origin),
    worldXZToLatLng(info.centerX + half, info.centerZ + half, manifest.origin),
  ].map((ll) => latLngToUtm18N(ll.lat, ll.lng));

  const minE = Math.min(...corners.map((c) => c.E));
  const maxE = Math.max(...corners.map((c) => c.E));
  const minN = Math.min(...corners.map((c) => c.N));
  const maxN = Math.max(...corners.map((c) => c.N));
  const covering = findCoveringSources(minE, maxE, minN, maxN, allSources);
  if (covering.length === 0) return null;

  for (const src of covering.slice(0, 3)) {
    try {
      let handlePromise = imageCache.get(src.url);
      if (!handlePromise) {
        handlePromise = withRetry(`open ${src.url}`, async () => {
          const tiff = await fromUrl(src.url, { allowFullFile: false });
          const img = await tiff.getImage();
          return { tiff, img };
        });
        imageCache.set(src.url, handlePromise);
      }
      const { img } = await handlePromise;
      const win = await withRetry(`read ${info.key}`, () =>
        sampleWindow(img, src, minE, maxE, minN, maxN)
      );
      if (win) return win;
    } catch (err) {
      console.warn(`  [2.5D warn] tile ${info.key} (${src.uris[0]}): ${String(err)}`);
    }
  }
  return null;
}

async function writePackAtomic(packPath: string, bytes: Uint8Array): Promise<void> {
  const tmpPath = `${packPath}.tmp.${process.pid}`;
  await fsp.writeFile(tmpPath, bytes);
  await fsp.rename(tmpPath, packPath);
}

async function runRevert(opts: CliOptions): Promise<void> {
  const packFiles = (await fsp.readdir(PACKS_DIR))
    .filter((f) => /^p_\d+_\d+\.bin$/.test(f))
    .sort();

  let targetPackFiles = packFiles;
  if (opts.tiles) {
    const neededPacks = new Set<string>();
    for (const key of opts.tiles) {
      const [ix, iz] = key.split('_').map(Number);
      neededPacks.add(`p_${Math.floor(ix / SUPERTILE_TILE_SPAN)}_${Math.floor(iz / SUPERTILE_TILE_SPAN)}.bin`);
    }
    targetPackFiles = packFiles.filter((f) => neededPacks.has(f));
  }

  let packsModified = 0;
  let tilesModified = 0;
  let removedTotal = 0;

  for (const pName of targetPackFiles) {
    const pPath = path.join(PACKS_DIR, pName);
    const parsed = parseMapPack(new Uint8Array(await fsp.readFile(pPath)));
    const outEntries: MapPackEntryInput[] = [];
    let packChanged = false;

    for (const entryName of parsed.entries.keys()) {
      const rawEntry = readMapPackEntryCopy(parsed, entryName);
      if (!rawEntry) continue;
      const match = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!match) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }
      const key = `${match[1]}_${match[2]}`;
      if (opts.tiles && !opts.tiles.has(key)) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }
      const tile = await decodeTileBytes(rawEntry);
      const kept = tile.buildings.filter((b) => b.source !== 'google_ob');
      const removed = tile.buildings.length - kept.length;
      if (removed === 0) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }
      removedTotal += removed;
      tilesModified++;
      packChanged = true;
      const nextTile: TileData = { ...tile, buildings: kept };
      const gz = new Uint8Array(await gzipAsync(Buffer.from(JSON.stringify(nextTile)), { level: 9 }));
      outEntries.push({ name: entryName, data: gz });
    }

    if (packChanged) {
      packsModified++;
      if (!opts.dryRun) {
        const encoded = encodeMapPack(outEntries);
        await writePackAtomic(pPath, encoded);
      }
    }
  }

  console.log(
    `\n=== REVERT ${opts.dryRun ? '(DRY-RUN) ' : ''}COMPLETADO ===\n` +
      `Packs revisados: ${targetPackFiles.length} | Packs modificados: ${packsModified}\n` +
      `Tiles modificados: ${tilesModified} | Edificios google_ob eliminados: ${removedTotal}`
  );
}

async function discoverTargetTiles(
  opts: CliOptions,
  manifest: AburraManifest
): Promise<TargetTileInfo[]> {
  const tileKeys: string[] = [];

  if (opts.tiles) {
    for (const key of [...opts.tiles].sort()) {
      if (!manifest.tiles[key]) {
        console.warn(`[warn] Tile ${key} no figura en manifest.json; se omite.`);
        continue;
      }
      tileKeys.push(key);
    }
    return tileKeys.map((k) => makeTargetTileInfo(k, manifest));
  }

  if (opts.all) {
    for (const key of Object.keys(manifest.tiles).sort()) {
      tileKeys.push(key);
    }
    return tileKeys.map((k) => makeTargetTileInfo(k, manifest));
  }

  // --sparse-only: inspect p_*.bin for tiles with >= 3 renderRoads and < 15 OSM buildings
  const packFiles = (await fsp.readdir(PACKS_DIR))
    .filter((f) => /^p_\d+_\d+\.bin$/.test(f))
    .sort();
  for (const pName of packFiles) {
    const parsed = parseMapPack(new Uint8Array(await fsp.readFile(path.join(PACKS_DIR, pName))));
    for (const entryName of parsed.entries.keys()) {
      const m = /^tiles\/t_(\d+)_(\d+)\.json\.gz$/.exec(entryName);
      if (!m) continue;
      const rawEntry = readMapPackEntryCopy(parsed, entryName);
      if (!rawEntry) continue;
      const tile = await decodeTileBytes(rawEntry);
      const osmCount = tile.buildings.reduce((acc, b) => acc + (b.source === 'google_ob' ? 0 : 1), 0);
      if (tile.renderRoads.length >= SPARSE_MIN_ROADS && osmCount < SPARSE_MAX_OSM_BUILDINGS) {
        tileKeys.push(`${m[1]}_${m[2]}`);
      }
    }
  }
  tileKeys.sort();
  return tileKeys.map((k) => makeTargetTileInfo(k, manifest));
}

async function main(): Promise<void> {
  const tStart = Date.now();
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts) return;

  if (opts.revert) {
    await runRevert(opts);
    return;
  }

  const manifest = JSON.parse(await fsp.readFile(MANIFEST_PATH, 'utf8')) as AburraManifest;
  const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const metersPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
  const tileHalf = manifest.tileSize * 0.5;

  const targets = await discoverTargetTiles(opts, manifest);
  if (targets.length === 0) {
    console.log('No hay tiles seleccionados para procesar.');
    return;
  }

  const targetMap = new Map<string, TargetTileInfo>();
  let globalMinLat = Infinity;
  let globalMaxLat = -Infinity;
  let globalMinLng = Infinity;
  let globalMaxLng = -Infinity;
  for (const t of targets) {
    targetMap.set(t.key, t);
    if (t.minLat < globalMinLat) globalMinLat = t.minLat;
    if (t.maxLat > globalMaxLat) globalMaxLat = t.maxLat;
    if (t.minLng < globalMinLng) globalMinLng = t.minLng;
    if (t.maxLng > globalMaxLng) globalMaxLng = t.maxLng;
  }

  console.log(
    `Objetivo: ${targets.length} tile(s) | minConf=${opts.minConfidence} | minArea=${MIN_AREA_M2}m² | modo=${opts.dryRun ? 'DRY-RUN' : 'ESCRITURA'}`
  );

  // Small padding for centroid-vs-bbox matching of polygons straddling tile borders
  const padLat = 0.0008;
  const padLng = 0.0008;

  // Phase 1: Stream Google Open Buildings v3 and bucket candidate polygons by owning tile
  const candidatesByTile = new Map<string, CandidateBuilding[]>();
  const rl = await openObLineStream(opts.obCsvPath);

  let rowsTotal = 0;
  let rowsInGlobalBox = 0;
  let rowsPassedFilter = 0;
  let rowsMatchedTile = 0;
  let headerChecked = false;
  let latCol = 0;
  let lngCol = 1;
  let areaCol = 2;
  let confCol = 3;
  let geomCol = 4;
  let plusCol = 5;

  for await (const line of rl) {
    if (!line) continue;
    if (!headerChecked) {
      headerChecked = true;
      const cols = parseCsvLine(line);
      const idx = (name: string, fallback: number) => {
        const k = cols.indexOf(name);
        return k >= 0 ? k : fallback;
      };
      if (cols[0] === 'latitude' || cols.includes('geometry')) {
        latCol = idx('latitude', 0);
        lngCol = idx('longitude', 1);
        areaCol = idx('area_in_meters', 2);
        confCol = idx('confidence', 3);
        geomCol = idx('geometry', 4);
        plusCol = idx('full_plus_code', 5);
        continue;
      }
    }

    rowsTotal++;
    // Fast pre-check before full CSV quote parsing: extract first 4 comma fields (numeric).
    const c1 = line.indexOf(',');
    if (c1 < 0) continue;
    const c2 = line.indexOf(',', c1 + 1);
    if (c2 < 0) continue;
    const c3 = line.indexOf(',', c2 + 1);
    if (c3 < 0) continue;
    const c4 = line.indexOf(',', c3 + 1);
    if (c4 < 0) continue;

    if (latCol === 0 && lngCol === 1 && areaCol === 2 && confCol === 3) {
      const lat = Number(line.slice(0, c1));
      if (lat < globalMinLat - padLat || lat > globalMaxLat + padLat) continue;
      const lng = Number(line.slice(c1 + 1, c2));
      if (lng < globalMinLng - padLng || lng > globalMaxLng + padLng) continue;
      rowsInGlobalBox++;

      const csvArea = Number(line.slice(c2 + 1, c3));
      const conf = Number(line.slice(c3 + 1, c4));
      if (!Number.isFinite(csvArea) || csvArea < MIN_AREA_M2) continue;
      if (!Number.isFinite(conf) || conf < opts.minConfidence) continue;
      rowsPassedFilter++;

      const world = latLngToWorldXZ(lat, lng, manifest.origin, metersPerDegLng);
      const ix = Math.floor((world.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
      const iz = Math.floor((world.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
      const tileInfo = targetMap.get(`${ix}_${iz}`);
      if (!tileInfo) continue;

      const fields = parseCsvLine(line);
      const ringLL = parseWktOuterRingLngLat(fields[geomCol] ?? '');
      if (!ringLL) continue;

      const localPts: number[] = new Array(ringLL.length);
      for (let i = 0; i < ringLL.length; i += 2) {
        const w = latLngToWorldXZ(ringLL[i + 1], ringLL[i], manifest.origin, metersPerDegLng);
        localPts[i] = w.x - tileInfo.centerX;
        localPts[i + 1] = w.z - tileInfo.centerZ;
      }
      stripClosingVertex(localPts);
      const simplified = simplifyRingCollinear(localPts, SIMPLIFY_COLLINEAR_TOL_M);
      const metrics = computePolygonMetrics(simplified);
      if (!metrics) continue;

      // Re-check owning tile by exact polygon centroid
      if (
        metrics.cx < -tileHalf ||
        metrics.cx >= tileHalf ||
        metrics.cz < -tileHalf ||
        metrics.cz >= tileHalf
      ) {
        continue;
      }

      let bucket = candidatesByTile.get(tileInfo.key);
      if (!bucket) {
        bucket = [];
        candidatesByTile.set(tileInfo.key, bucket);
      }
      bucket.push({
        plusCode: fields[plusCol] ?? '',
        confidence: conf,
        csvAreaM2: csvArea,
        poly: { pts: simplified, ...metrics },
      });
      rowsMatchedTile++;
    } else {
      const fields = parseCsvLine(line);
      const lat = Number(fields[latCol]);
      const lng = Number(fields[lngCol]);
      if (
        lat < globalMinLat - padLat ||
        lat > globalMaxLat + padLat ||
        lng < globalMinLng - padLng ||
        lng > globalMaxLng + padLng
      ) {
        continue;
      }
      rowsInGlobalBox++;
      const csvArea = Number(fields[areaCol]);
      const conf = Number(fields[confCol]);
      if (!Number.isFinite(csvArea) || csvArea < MIN_AREA_M2 || !Number.isFinite(conf) || conf < opts.minConfidence) {
        continue;
      }
      rowsPassedFilter++;
      const world = latLngToWorldXZ(lat, lng, manifest.origin, metersPerDegLng);
      const ix = Math.floor((world.x - manifest.gridOriginXZ.minX) / manifest.tileSize);
      const iz = Math.floor((world.z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
      const tileInfo = targetMap.get(`${ix}_${iz}`);
      if (!tileInfo) continue;

      const ringLL = parseWktOuterRingLngLat(fields[geomCol] ?? '');
      if (!ringLL) continue;
      const localPts: number[] = new Array(ringLL.length);
      for (let i = 0; i < ringLL.length; i += 2) {
        const w = latLngToWorldXZ(ringLL[i + 1], ringLL[i], manifest.origin, metersPerDegLng);
        localPts[i] = w.x - tileInfo.centerX;
        localPts[i + 1] = w.z - tileInfo.centerZ;
      }
      stripClosingVertex(localPts);
      const simplified = simplifyRingCollinear(localPts, SIMPLIFY_COLLINEAR_TOL_M);
      const metrics = computePolygonMetrics(simplified);
      if (!metrics) continue;
      if (
        metrics.cx < -tileHalf ||
        metrics.cx >= tileHalf ||
        metrics.cz < -tileHalf ||
        metrics.cz >= tileHalf
      ) {
        continue;
      }
      let bucket = candidatesByTile.get(tileInfo.key);
      if (!bucket) {
        bucket = [];
        candidatesByTile.set(tileInfo.key, bucket);
      }
      bucket.push({
        plusCode: fields[plusCol] ?? '',
        confidence: conf,
        csvAreaM2: csvArea,
        poly: { pts: simplified, ...metrics },
      });
      rowsMatchedTile++;
    }
  }

  console.log(
    `CSV leído en ${((Date.now() - tStart) / 1000).toFixed(1)}s | filas=${rowsTotal.toLocaleString()} | en bbox=${rowsInGlobalBox.toLocaleString()} | >=conf/área=${rowsPassedFilter.toLocaleString()} | en tiles=${rowsMatchedTile.toLocaleString()}`
  );

  // Phase 2: Prepare 2.5D manifest sources for tiles that have at least 1 candidate
  const tilesWithCandidates = targets.filter((t) => (candidatesByTile.get(t.key)?.length ?? 0) > 0);
  let sources25d: ManifestSource[] = [];
  if (tilesWithCandidates.length > 0) {
    try {
      sources25d = await ensureManifest25dCache();
    } catch (err) {
      console.warn(`[2.5D warn] No se pudo cargar el manifiesto 2.5D; se usará respaldo por área: ${String(err)}`);
    }
  }
  const imageCache = new Map<string, Promise<{ tiff: GeoTIFF; img: GeoTIFFImage }>>();

  // Group target tiles by p_{sx}_{sz}.bin pack
  const byPack = new Map<string, TargetTileInfo[]>();
  for (const t of targets) {
    let list = byPack.get(t.packName);
    if (!list) {
      list = [];
      byPack.set(t.packName, list);
    }
    list.push(t);
  }

  const allStats: TileStats[] = [];
  let packsWritten = 0;
  let totalBytesBefore = 0;
  let totalBytesAfter = 0;

  const packEntries = [...byPack.entries()].sort();
  let packIdx = 0;

  for (const [packName, packTargets] of packEntries) {
    packIdx++;
    const pPath = path.join(PACKS_DIR, packName);
    if (!fs.existsSync(pPath)) {
      console.warn(`[warn] Falta pack ${packName}; se omite.`);
      continue;
    }
    const pBytes = new Uint8Array(await fsp.readFile(pPath));
    totalBytesBefore += pBytes.byteLength;
    const parsed = parseMapPack(pBytes);

    // Prefetch 2.5D COG windows in parallel for this supertile (<= 16 tiles) to keep runtime short and RAM low.
    const packGrid25d = new Map<string, BuildingHeight25dSampleGrid | null>();
    if (sources25d.length > 0) {
      const toFetch = packTargets.filter((t) => (candidatesByTile.get(t.key)?.length ?? 0) > 0);
      await Promise.all(
        toFetch.map(async (t) => {
          const g = await sample25dForTile(t, manifest, sources25d, imageCache);
          packGrid25d.set(t.key, g);
        })
      );
    }

    const targetEntrySet = new Set(packTargets.map((t) => `tiles/t_${t.ix}_${t.iz}.json.gz`));
    const targetByEntry = new Map(packTargets.map((t) => [`tiles/t_${t.ix}_${t.iz}.json.gz`, t]));

    const outEntries: MapPackEntryInput[] = [];
    let packChanged = false;

    for (const entryName of parsed.entries.keys()) {
      const rawEntry = readMapPackEntryCopy(parsed, entryName);
      if (!rawEntry) continue;
      if (!targetEntrySet.has(entryName)) {
        outEntries.push({ name: entryName, data: rawEntry });
        continue;
      }

      const info = targetByEntry.get(entryName)!;
      const tile = await decodeTileBytes(rawEntry);
      const osmBuildings = tile.buildings.filter((b) => b.source !== 'google_ob');
      const prevObCount = tile.buildings.length - osmBuildings.length;

      const stats: TileStats = {
        tileKey: info.key,
        osmPreserved: osmBuildings.length,
        prevObCount,
        nextObCount: 0,
        candidates: 0,
        accepted: 0,
        rejected: emptyRejects(),
        heights25d: 0,
        heightsFallback: 0,
        styles: {},
        changed: false,
      };

      const rawCandidates = candidatesByTile.get(info.key) ?? [];
      stats.candidates = rawCandidates.length;

      // Sort deterministically so IDs and output remain identical across runs (idempotent)
      rawCandidates.sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        if (b.poly.areaM2 !== a.poly.areaM2) return b.poly.areaM2 - a.poly.areaM2;
        if (a.plusCode !== b.plusCode) return a.plusCode < b.plusCode ? -1 : 1;
        return a.poly.cx - b.poly.cx || a.poly.cz - b.poly.cz;
      });

      // Build obstacle sets in local tile meters
      const osmPolys: Poly2D[] = [];
      for (const b of osmBuildings) {
        const p = makePolyFromDm(b.polyDm);
        if (p) osmPolys.push(p);
      }

      const roadLines: LineObstacle[] = [];
      for (const r of tile.renderRoads) {
        if (r.tunnel) continue; // Underground tunnels run beneath surface buildings
        const hw = Math.max(1.5, r.widthM * 0.5) + ROAD_CLEARANCE_MARGIN_M;
        const line = makeLineObstacle(r.ptsDm, hw);
        if (line) roadLines.push(line);
      }

      const waterPolys: Poly2D[] = [];
      const waterLines: LineObstacle[] = [];
      for (const w of tile.water) {
        if (w.isPolygon) {
          const p = makePolyFromDm(w.ptsDm);
          if (p) waterPolys.push(p);
        } else {
          const hw = Math.max(WATER_LINE_MIN_HALF_M, w.widthDm * 0.05 + WATER_LINE_MARGIN_M);
          const line = makeLineObstacle(w.ptsDm, hw);
          if (line) waterLines.push(line);
        }
      }

      const plazaPolys: Poly2D[] = [];
      for (const pl of tile.plazas ?? []) {
        const p = makePolyFromDm(pl.ptsDm);
        if (p) plazaPolys.push(p);
      }

      const greenPolys: Poly2D[] = [];
      for (const g of tile.green) {
        if (g.kind === 0 || g.kind === 1) {
          const p = makePolyFromDm(g.ptsDm);
          if (p) greenPolys.push(p);
        }
      }

      const railLines: LineObstacle[] = [];
      for (const r of tile.rail) {
        if (r.tunnel) continue; // Underground metro tunnel below surface blocks
        const line = makeLineObstacle(r.ptsDm, RAIL_CLEARANCE_HALF_M);
        if (line) railLines.push(line);
      }

      const acceptedCandidates: Array<{ cand: CandidateBuilding; polyDm: number[]; polyM: Poly2D }> = [];
      const acceptedPolys: Poly2D[] = [];

      for (const cand of rawCandidates) {
        const rounded = roundPolyToDm(cand.poly.pts);
        if (!rounded) {
          stats.rejected.invalid_poly++;
          continue;
        }
        const metricsM = computePolygonMetrics(rounded.ptsM);
        if (!metricsM) {
          stats.rejected.invalid_poly++;
          continue;
        }
        if (metricsM.areaM2 < MIN_AREA_M2) {
          stats.rejected.area_after_simplify++;
          continue;
        }
        const polyM: Poly2D = { pts: rounded.ptsM, ...metricsM };
        if (
          polyM.cx < -tileHalf ||
          polyM.cx >= tileHalf ||
          polyM.cz < -tileHalf ||
          polyM.cz >= tileHalf
        ) {
          stats.rejected.outside_tile++;
          continue;
        }

        let rejected = false;
        for (let i = 0; i < osmPolys.length; i++) {
          if (polygonOverlapRatioExceeds(polyM, osmPolys[i], MAX_OSM_OVERLAP_RATIO, true)) {
            stats.rejected.overlap_osm++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < acceptedPolys.length; i++) {
          if (polygonOverlapRatioExceeds(polyM, acceptedPolys[i], MAX_OSM_OVERLAP_RATIO, true)) {
            stats.rejected.overlap_ob++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < roadLines.length; i++) {
          if (polygonTouchesLineObstacle(polyM, roadLines[i])) {
            stats.rejected.road++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < waterPolys.length; i++) {
          if (polygonOverlapRatioExceeds(polyM, waterPolys[i], WATER_POLY_MAX_OVERLAP_RATIO, true)) {
            stats.rejected.water++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < waterLines.length; i++) {
          if (polygonTouchesLineObstacle(polyM, waterLines[i])) {
            stats.rejected.water++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < plazaPolys.length; i++) {
          if (polygonOverlapRatioExceeds(polyM, plazaPolys[i], PLAZA_MAX_OVERLAP_RATIO, true)) {
            stats.rejected.plaza++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < greenPolys.length; i++) {
          if (polygonOverlapRatioExceeds(polyM, greenPolys[i], GREEN_MAX_OVERLAP_RATIO, true)) {
            stats.rejected.green++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        for (let i = 0; i < railLines.length; i++) {
          if (polygonTouchesLineObstacle(polyM, railLines[i])) {
            stats.rejected.rail++;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;

        acceptedPolys.push(polyM);
        acceptedCandidates.push({ cand, polyDm: rounded.polyDm, polyM });
      }

      // Decode tile height grid for baseYdm and fetch 2.5D window if we have accepted polygons
      let heightGrid: ReturnType<typeof decodeHeightGrid> | null = null;
      let grid25d: BuildingHeight25dSampleGrid | null = null;

      if (acceptedCandidates.length > 0) {
        const hEntryName = `tiles/h_${info.ix}_${info.iz}.bin.gz`;
        if (parsed.entries.has(hEntryName)) {
          const hGz = readMapPackEntryCopy(parsed, hEntryName);
          if (hGz) {
            const hRaw = new Uint8Array(await gunzipAsync(hGz));
            heightGrid = decodeHeightGrid(hRaw, samplesPerSide, manifest.heightBase);
          }
        }
        if (sources25d.length > 0) {
          grid25d = packGrid25d.has(info.key)
            ? (packGrid25d.get(info.key) ?? null)
            : await sample25dForTile(info, manifest, sources25d, imageCache);
        }
      }

      const newObBuildings: TileBuilding[] = [];
      let localSeq = 0;
      for (const acc of acceptedCandidates) {
        localSeq++;
        let minBaseGameY = 0;
        if (heightGrid) {
          minBaseGameY = Infinity;
          for (let i = 0; i < acc.polyM.pts.length; i += 2) {
            const wx = info.centerX + acc.polyM.pts[i];
            const wz = info.centerZ + acc.polyM.pts[i + 1];
            const y = sampleHeightGridBilinear(
              heightGrid.heightsY,
              info.tileMinX,
              info.tileMinZ,
              samplesPerSide,
              samplesPerSide,
              manifest.heightSpacing,
              wx,
              wz
            );
            if (y < minBaseGameY) minBaseGameY = y;
          }
          if (!Number.isFinite(minBaseGameY)) minBaseGameY = 0;
        }
        const baseYdm = Math.round(minBaseGameY * 10);

        let heightDm = 0;
        if (grid25d) {
          heightDm = estimateBuildingHeightFromGrid(
            acc.polyDm,
            info.centerX,
            info.centerZ,
            manifest.origin,
            grid25d
          );
        }
        let is25dHeight = false;
        if (heightDm > 0) {
          is25dHeight = true;
          stats.heights25d++;
        } else {
          heightDm = estimateFallbackHeightDm(acc.polyM.areaM2);
          stats.heightsFallback++;
        }

        const floors = heightDmToFloors25d(heightDm);
        const styleCode = chooseStyleCode(acc.polyM.areaM2, heightDm, floors);
        stats.styles[styleCode] = (stats.styles[styleCode] ?? 0) + 1;

        newObBuildings.push({
          osmId: makeNegativeOsmId(info.ix, info.iz, localSeq),
          styleCode,
          floors,
          heightDm,
          baseYdm,
          name: '',
          polyDm: acc.polyDm,
          source: 'google_ob',
          ...(is25dHeight ? { heightSource: '2.5d' as const } : {}),
          obConfidence: Math.round(acc.cand.confidence * 1000) / 1000,
        });
      }

      stats.accepted = newObBuildings.length;
      stats.nextObCount = newObBuildings.length;

      // Exact OSM buildings first (untouched reference & order), followed by new fills
      const nextBuildings: TileBuilding[] = [...osmBuildings, ...newObBuildings];
      const changed = !isBuildingArrayEqual(tile.buildings, nextBuildings);
      stats.changed = changed;
      allStats.push(stats);

      if (!changed) {
        outEntries.push({ name: entryName, data: rawEntry });
      } else {
        packChanged = true;
        const nextTile: TileData = { ...tile, buildings: nextBuildings };
        const gz = new Uint8Array(
          await gzipAsync(Buffer.from(JSON.stringify(nextTile)), { level: 9 })
        );
        outEntries.push({ name: entryName, data: gz });
      }
    }

    if (packChanged) {
      const encoded = encodeMapPack(outEntries);
      totalBytesAfter += encoded.byteLength;
      if (!opts.dryRun) {
        await writePackAtomic(pPath, encoded);
        packsWritten++;
      }
    } else {
      totalBytesAfter += pBytes.byteLength;
    }
    if (packEntries.length >= 10 && (packIdx % 10 === 0 || packIdx === packEntries.length)) {
      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      console.log(`  [progreso] packs ${packIdx}/${packEntries.length} | escritos=${packsWritten} | ${elapsed}s`);
    }
  }

  // Summary output
  let totalOsm = 0;
  let totalCandidates = 0;
  let totalAccepted = 0;
  let total25d = 0;
  let totalFallback = 0;
  let totalChanged = 0;
  const totalRejects = emptyRejects();
  const totalStyles: Record<number, number> = {};

  console.log('\n=== DETALLE POR TILE ===');
  for (const s of allStats) {
    totalOsm += s.osmPreserved;
    totalCandidates += s.candidates;
    totalAccepted += s.accepted;
    total25d += s.heights25d;
    totalFallback += s.heightsFallback;
    if (s.changed) totalChanged++;
    for (const k of Object.keys(totalRejects) as RejectReason[]) {
      totalRejects[k] += s.rejected[k];
    }
    for (const [sc, cnt] of Object.entries(s.styles)) {
      const n = Number(sc);
      totalStyles[n] = (totalStyles[n] ?? 0) + cnt;
    }
    if (allStats.length <= 40 || s.accepted > 0) {
      const rejStr = Object.entries(s.rejected)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k}:${v}`)
        .join(', ');
      console.log(
        `  ${s.tileKey}: OSM=${s.osmPreserved} | cand=${s.candidates} -> acept=${s.accepted} ` +
          `(2.5D=${s.heights25d}, fb=${s.heightsFallback}) | estilos=${JSON.stringify(s.styles)} | ` +
          `rechazos=[${rejStr}]${s.changed ? '' : ' (sin cambios)'}`
      );
    }
  }

  const deltaBytes = totalBytesAfter - totalBytesBefore;
  const deltaKB = (deltaBytes / 1024).toFixed(1);
  const pct25d = ((total25d / Math.max(1, totalAccepted)) * 100).toFixed(1);
  const elapsedS = ((Date.now() - tStart) / 1000).toFixed(1);

  console.log(`\n=== RESUMEN ${opts.dryRun ? '(DRY-RUN - CERO ARCHIVOS ESCRITOS) ' : ''}===`);
  console.log(`Tiles procesados: ${allStats.length} | Con cambios: ${totalChanged} | Packs escritos: ${packsWritten}`);
  console.log(`Edificios OSM preservados intactos: ${totalOsm}`);
  console.log(`Candidatos OB v3 evaluados: ${totalCandidates} | Aceptados: ${totalAccepted}`);
  console.log(`Alturas 2.5D: ${total25d} (${pct25d}%) | Respaldo por área: ${totalFallback}`);
  console.log(`Estilos asignados: ${JSON.stringify(totalStyles)}`);
  console.log(`Rechazos: ${JSON.stringify(totalRejects)}`);
  console.log(`Peso estimado packs: ${(totalBytesBefore / 1024).toFixed(1)} KB -> ${(totalBytesAfter / 1024).toFixed(1)} KB (${deltaBytes >= 0 ? '+' : ''}${deltaKB} KB)`);
  console.log(`Tiempo total: ${elapsedS}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
