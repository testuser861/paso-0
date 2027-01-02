import { isPlazaParkName } from '../../world/streaming/geometry/common';
import type { TileData } from '../../world/streaming/types';
import { PARQUE_PRINCIPAL_ANCHOR_OSM_ID } from '../../world/streaming/geometry/landmarks/parquePrincipalCaldas';
import { resolveParquePrincipalCenterFromPts } from '../../game/parquePrincipalLayout';

export const GRASS_MASK_RES = 192;

export interface TileGrassMask {
  res: number;
  tileSizeM: number;
  data: Uint8Array;
}

const SPORTS_NAME_RE =
  /cancha|chancha|chacha|estadio|deportiv|polideport|complejo deportivo|coliseo|futbol|baloncesto|tenis|piscina|atletism|patinaje|patinodrom|velodrom|skatepark|placa|sintetic|bicicross|stadium|pitch|sports/;

function isSportsOrStadiumName(rawName: string): boolean {
  if (!rawName) return false;
  const n = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return SPORTS_NAME_RE.test(n);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Rasterizes a filled polygon into `data` (res x res) using scanline fill + optional edge padding.
 */
function rasterizePolygon(
  data: Uint8Array,
  res: number,
  tileSizeM: number,
  ptsDm: ReadonlyArray<number>,
  value: number,
  mode: 'set' | 'max' | 'min',
  padM = 0
): void {
  const n = ptsDm.length >> 1;
  if (n < 3) return;
  const half = tileSizeM * 0.5;
  const invCell = res / tileSizeM;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ptsDm[i * 2] * 0.1;
    const z = ptsDm[i * 2 + 1] * 0.1;
    xs[i] = x;
    zs[i] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const r0 = clampInt(Math.floor((minZ + half) * invCell), 0, res - 1);
  const r1 = clampInt(Math.ceil((maxZ + half) * invCell), 0, res - 1);
  const xIntersects: number[] = [];

  const apply = (idx: number): void => {
    if (mode === 'set') data[idx] = value;
    else if (mode === 'max') {
      if (value > data[idx]) data[idx] = value;
    } else if (value < data[idx]) {
      data[idx] = value;
    }
  };

  for (let r = r0; r <= r1; r++) {
    const cz = -half + (r + 0.5) / invCell;
    xIntersects.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const zi = zs[i];
      const zj = zs[j];
      if ((zi > cz) !== (zj > cz)) {
        const t = (cz - zi) / (zj - zi);
        xIntersects.push(xs[i] + (xs[j] - xs[i]) * t);
      }
    }
    if (xIntersects.length < 2) continue;
    xIntersects.sort((a, b) => a - b);
    const row = r * res;
    for (let k = 0; k + 1 < xIntersects.length; k += 2) {
      const c0 = clampInt(Math.floor((xIntersects[k] + half) * invCell), 0, res - 1);
      const c1 = clampInt(Math.ceil((xIntersects[k + 1] + half) * invCell), 0, res - 1);
      for (let c = c0; c <= c1; c++) {
        apply(row + c);
      }
    }
  }

  // Stamp padded edges so grass blades never clip polygon rims (buildings, curbs, courts, water).
  if (padM > 0) {
    for (let i = 0; i < n; i++) {
      const ni = i + 1 < n ? i + 1 : 0;
      rasterizeSegment(data, res, tileSizeM, xs[i], zs[i], xs[ni], zs[ni], padM, value, mode);
    }
  }
}

function rasterizeSegment(
  data: Uint8Array,
  res: number,
  tileSizeM: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  radiusM: number,
  value: number,
  mode: 'set' | 'max' | 'min'
): void {
  const half = tileSizeM * 0.5;
  const invCell = res / tileSizeM;
  const cellM = tileSizeM / res;
  const rSq = radiusM * radiusM;

  const c0 = clampInt(Math.floor((Math.min(ax, bx) - radiusM + half) * invCell), 0, res - 1);
  const c1 = clampInt(Math.ceil((Math.max(ax, bx) + radiusM + half) * invCell), 0, res - 1);
  const r0 = clampInt(Math.floor((Math.min(az, bz) - radiusM + half) * invCell), 0, res - 1);
  const r1 = clampInt(Math.ceil((Math.max(az, bz) + radiusM + half) * invCell), 0, res - 1);

  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;

  for (let r = r0; r <= r1; r++) {
    const pz = -half + (r + 0.5) * cellM;
    const row = r * res;
    for (let c = c0; c <= c1; c++) {
      const px = -half + (c + 0.5) * cellM;
      let t = lenSq > 1e-8 ? ((px - ax) * vx + (pz - az) * vz) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (ax + vx * t);
      const dz = pz - (az + vz * t);
      if (dx * dx + dz * dz <= rSq) {
        const idx = row + c;
        if (mode === 'set') data[idx] = value;
        else if (mode === 'max') {
          if (value > data[idx]) data[idx] = value;
        } else if (value < data[idx]) {
          data[idx] = value;
        }
      }
    }
  }
}

function rasterizeDisc(
  data: Uint8Array,
  res: number,
  tileSizeM: number,
  cx: number,
  cz: number,
  radiusM: number,
  value: number
): void {
  const half = tileSizeM * 0.5;
  const invCell = res / tileSizeM;
  const cellM = tileSizeM / res;
  const rSq = radiusM * radiusM;
  const c0 = clampInt(Math.floor((cx - radiusM + half) * invCell), 0, res - 1);
  const c1 = clampInt(Math.ceil((cx + radiusM + half) * invCell), 0, res - 1);
  const r0 = clampInt(Math.floor((cz - radiusM + half) * invCell), 0, res - 1);
  const r1 = clampInt(Math.ceil((cz + radiusM + half) * invCell), 0, res - 1);
  for (let r = r0; r <= r1; r++) {
    const dz = -half + (r + 0.5) * cellM - cz;
    const dzSq = dz * dz;
    const row = r * res;
    for (let c = c0; c <= c1; c++) {
      const dx = -half + (c + 0.5) * cellM - cx;
      if (dx * dx + dzSq <= rSq) {
        data[row + c] = value;
      }
    }
  }
}

/**
 * Builds a fast per-tile grass density mask (0 = no grass, 255 = lush meadow).
 * Respects roads, sidewalks, buildings, plazas, water, rails, urban blocks,
 * sports courts (kind === 1), stadiums, sports complexes, and Parque Principal.
 */
export function buildTileGrassMask(
  tile: TileData,
  tileSizeM: number,
  res = GRASS_MASK_RES
): TileGrassMask {
  const data = new Uint8Array(res * res);
  const half = tileSizeM * 0.5;

  // Base meadow density: lush in open countryside/mountains, softened in dense urban core
  const bCount = tile.buildings.length;
  const urbanTileFactor = clamp((bCount - 40) / 220, 0, 1);
  const baseVal = Math.round(235 * (1 - urbanTileFactor * 0.85));
  data.fill(baseVal);

  // Local 10x10 urban suppression so grass tapers naturally before dense city blocks
  if (bCount > 0) {
    const U_CELL = 50;
    const uCols = Math.max(1, Math.ceil(tileSizeM / U_CELL));
    const uRaw = new Float32Array(uCols * uCols);
    for (let i = 0; i < bCount; i++) {
      const poly = tile.buildings[i].polyDm;
      if (poly.length < 6) continue;
      const bx = poly[0] * 0.1;
      const bz = poly[1] * 0.1;
      const cx = clampInt(Math.floor((bx + half) / U_CELL), 0, uCols - 1);
      const cz = clampInt(Math.floor((bz + half) / U_CELL), 0, uCols - 1);
      uRaw[cz * uCols + cx] += 0.45;
    }
    const invRes = 1 / res;
    for (let r = 0; r < res; r++) {
      const lz = -half + (r + 0.5) * invRes * tileSizeM;
      const uz = clampInt(Math.floor((lz + half) / U_CELL), 0, uCols - 1);
      const row = r * res;
      for (let c = 0; c < res; c++) {
        const lx = -half + (c + 0.5) * invRes * tileSizeM;
        const ux = clampInt(Math.floor((lx + half) / U_CELL), 0, uCols - 1);
        const h = Math.min(1, uRaw[uz * uCols + ux]);
        if (h > 0.25) {
          const damp = 1 - clamp((h - 0.25) / 0.75, 0, 1) * 0.9;
          data[row + c] = Math.round(data[row + c] * damp);
        }
      }
    }
  }

  // Paint green areas: boost woods/meadows (kind=2) and non-plaza/non-sports parks (kind=0)
  for (let i = 0; i < tile.green.length; i++) {
    const g = tile.green[i];
    if (g.kind === 3) continue;
    if (g.kind === 0 && !isPlazaParkName(g.name) && !isSportsOrStadiumName(g.name)) {
      rasterizePolygon(data, res, tileSizeM, g.ptsDm, 240, 'max', 0);
    } else if (g.kind === 2 && !isSportsOrStadiumName(g.name)) {
      rasterizePolygon(data, res, tileSizeM, g.ptsDm, 255, 'max', 0);
    }
  }

  // HARD ZERO EXCLUSIONS:
  // 1) All buildings (+1.2m wall clearance)
  for (let i = 0; i < tile.buildings.length; i++) {
    rasterizePolygon(data, res, tileSizeM, tile.buildings[i].polyDm, 0, 'set', 1.2);
  }

  // 2) All non-tunnel roads (+sidewalk clearance so grass never pokes through asphalt/curbs)
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (r.tunnel) continue;
    const radM = Math.max(1.8, r.widthM * 0.5) + (r.roadClass <= 4 ? 2.4 : 1.5);
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    for (let k = 0; k < n - 1; k++) {
      rasterizeSegment(
        data,
        res,
        tileSizeM,
        pts[k * 2] * 0.1,
        pts[k * 2 + 1] * 0.1,
        pts[(k + 1) * 2] * 0.1,
        pts[(k + 1) * 2 + 1] * 0.1,
        radM,
        0,
        'set'
      );
    }
  }

  // 3) All non-tunnel rails
  const rails = tile.rail ?? [];
  for (let i = 0; i < rails.length; i++) {
    const rl = rails[i];
    if (rl.tunnel) continue;
    const pts = rl.ptsDm;
    const n = pts.length >> 1;
    for (let k = 0; k < n - 1; k++) {
      rasterizeSegment(
        data,
        res,
        tileSizeM,
        pts[k * 2] * 0.1,
        pts[k * 2 + 1] * 0.1,
        pts[(k + 1) * 2] * 0.1,
        pts[(k + 1) * 2 + 1] * 0.1,
        3.5,
        0,
        'set'
      );
    }
  }

  // 4) Plazas & legacy plaza-named parks
  const plazas = tile.plazas ?? [];
  for (let i = 0; i < plazas.length; i++) {
    rasterizePolygon(data, res, tileSizeM, plazas[i].ptsDm, 0, 'set', 0.9);
  }
  for (let i = 0; i < tile.green.length; i++) {
    const g = tile.green[i];
    if (g.kind === 0 && isPlazaParkName(g.name)) {
      rasterizePolygon(data, res, tileSizeM, g.ptsDm, 0, 'set', 0.9);
    }
  }

  // 5) Water bodies & river/quebrada channels
  for (let i = 0; i < tile.water.length; i++) {
    const w = tile.water[i];
    if (w.isPolygon) {
      rasterizePolygon(data, res, tileSizeM, w.ptsDm, 0, 'set', 1.0);
    } else {
      const radM = Math.max(1.5, w.widthDm * 0.05) + 1.4;
      const pts = w.ptsDm;
      const n = pts.length >> 1;
      for (let k = 0; k < n - 1; k++) {
        rasterizeSegment(
          data,
          res,
          tileSizeM,
          pts[k * 2] * 0.1,
          pts[k * 2 + 1] * 0.1,
          pts[(k + 1) * 2] * 0.1,
          pts[(k + 1) * 2 + 1] * 0.1,
          radM,
          0,
          'set'
        );
      }
    }
  }

  // 6) Sports courts/pitches (all kind === 1), sports-named polygons, stadiums & sports complexes
  for (let i = 0; i < tile.green.length; i++) {
    const g = tile.green[i];
    if (g.kind === 1 || (g.kind !== 3 && isSportsOrStadiumName(g.name))) {
      rasterizePolygon(data, res, tileSizeM, g.ptsDm, 0, 'set', 1.8);
    }
  }
  const pois = tile.pois ?? [];
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    const cat = p.category;
    const isComplex =
      /unidad\s*a?d?\s*deportiv|complejo\s*deportiv|polideport|atletism|estadio|stadium/i.test(
        (p.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      );
    let rad = 0;
    if (cat === 'stadium') rad = isComplex ? 68 : 55;
    else if (cat === 'sports_centre') rad = isComplex ? 68 : 48;
    else if (cat === 'sports_hall') rad = 38;
    else if (cat === 'swimming_pool' || cat === 'water_park' || cat === 'sports') rad = 28;
    else if (
      cat !== 'shop' &&
      cat !== 'bicycle_rental' &&
      cat !== 'restaurant' &&
      cat !== 'fast_food' &&
      cat !== 'cafe' &&
      isSportsOrStadiumName(p.name)
    ) {
      rad = isComplex ? 55 : 28;
    }
    if (rad > 0) {
      rasterizeDisc(data, res, tileSizeM, p.xDm * 0.1, p.zDm * 0.1, rad, 0);
    }
  }

  // 7) Remodeled Parque Principal de Caldas cobble plaza area
  const parqueAnchor = tile.buildings.find((b) => b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID);
  if (parqueAnchor) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < parqueAnchor.polyDm.length; i += 2) {
      pts.push([parqueAnchor.polyDm[i] * 0.1, parqueAnchor.polyDm[i + 1] * 0.1]);
    }
    const pc = resolveParquePrincipalCenterFromPts(pts);
    rasterizeDisc(data, res, tileSizeM, pc.cx, pc.cz, 74, 0);
  }

  return { res, tileSizeM, data };
}

/** Fast nearest/bilinear lookup of a tile's grass mask in local tile coords [-tileSize/2, +tileSize/2]. */
export function sampleTileGrassMask(mask: TileGrassMask, lx: number, lz: number): number {
  const half = mask.tileSizeM * 0.5;
  const fx = ((lx + half) / mask.tileSizeM) * mask.res - 0.5;
  const fz = ((lz + half) / mask.tileSizeM) * mask.res - 0.5;
  const c = clampInt(Math.round(fx), 0, mask.res - 1);
  const r = clampInt(Math.round(fz), 0, mask.res - 1);
  return mask.data[r * mask.res + c] / 255;
}

/** Bilinear sample of a tile's graded terrain height grid (gameY) in local tile coords. */
export function sampleGradedHeightsYBilinear(
  heightsY: Float32Array,
  tileSizeM: number,
  lx: number,
  lz: number
): number {
  const side = Math.round(Math.sqrt(heightsY.length));
  if (side < 2) return heightsY[0] ?? 0;
  const half = tileSizeM * 0.5;
  const u = clamp(((lx + half) / tileSizeM) * (side - 1), 0, side - 1);
  const v = clamp(((lz + half) / tileSizeM) * (side - 1), 0, side - 1);
  const x0 = Math.floor(u);
  const z0 = Math.floor(v);
  const x1 = x0 + 1 < side ? x0 + 1 : x0;
  const z1 = z0 + 1 < side ? z0 + 1 : z0;
  const tx = u - x0;
  const tz = v - z0;
  const i00 = z0 * side + x0;
  const i10 = z0 * side + x1;
  const i01 = z1 * side + x0;
  const i11 = z1 * side + x1;
  const a = heightsY[i00] + (heightsY[i10] - heightsY[i00]) * tx;
  const b = heightsY[i01] + (heightsY[i11] - heightsY[i01]) * tx;
  return a + (b - a) * tz;
}
