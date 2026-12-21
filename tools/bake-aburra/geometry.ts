import type { BBoxLatLng, BBoxXZ, LatLng, MultiPolygonXZ, PointXZ, RingXZ } from './types';

// Exact projection constants matching src/game/geo.ts and docs/aburra/PLAN.md §3
export const METERS_PER_DEG_LAT = 110574;
export const ABURRA_ORIGIN: LatLng = { lat: 6.2175, lng: -75.59 };
export const METERS_PER_DEG_LNG = 111320 * Math.cos((ABURRA_ORIGIN.lat * Math.PI) / 180);

export const ABURRA_BBOX_LATLNG: BBoxLatLng = {
  south: 6.055,
  west: -75.68,
  north: 6.38,
  east: -75.5,
};

export const TILE_SIZE_M = 500;
export const SUPERTILE_TILES = 4; // 4x4 tiles = 2 km
export const SUPERTILE_SIZE_M = TILE_SIZE_M * SUPERTILE_TILES; // 2000 m

export const HEIGHT_BASE_M = 1300;
export const HEIGHT_SPACING_M = 4;
export const HEIGHT_SAMPLES_PER_SIDE = TILE_SIZE_M / HEIGHT_SPACING_M + 1; // 126

export const BASE_SPACING_M = 20;
export const BASE_SAMPLES_PER_SIDE = SUPERTILE_SIZE_M / BASE_SPACING_M + 1; // 101

export const BOUNDARY_CELL_M = 50;
export const BOUNDARY_GRID_SIDE = TILE_SIZE_M / BOUNDARY_CELL_M; // 10

export function lngToX(lng: number): number {
  return (lng - ABURRA_ORIGIN.lng) * METERS_PER_DEG_LNG;
}

export function latToZ(lat: number): number {
  return -(lat - ABURRA_ORIGIN.lat) * METERS_PER_DEG_LAT;
}

export function xToLng(x: number): number {
  return ABURRA_ORIGIN.lng + x / METERS_PER_DEG_LNG;
}

export function zToLat(z: number): number {
  return ABURRA_ORIGIN.lat - z / METERS_PER_DEG_LAT;
}

export const GLOBAL_MIN_X = lngToX(ABURRA_BBOX_LATLNG.west);
export const GLOBAL_MAX_X = lngToX(ABURRA_BBOX_LATLNG.east);
export const GLOBAL_MIN_Z = latToZ(ABURRA_BBOX_LATLNG.north);
export const GLOBAL_MAX_Z = latToZ(ABURRA_BBOX_LATLNG.south);

export const GLOBAL_BBOX_XZ: BBoxXZ = {
  minX: GLOBAL_MIN_X,
  maxX: GLOBAL_MAX_X,
  minZ: GLOBAL_MIN_Z,
  maxZ: GLOBAL_MAX_Z,
};

export const GRID_COLS = Math.ceil((GLOBAL_MAX_X - GLOBAL_MIN_X) / TILE_SIZE_M);
export const GRID_ROWS = Math.ceil((GLOBAL_MAX_Z - GLOBAL_MIN_Z) / TILE_SIZE_M);
export const SUPERTILE_COLS = Math.ceil(GRID_COLS / SUPERTILE_TILES);
export const SUPERTILE_ROWS = Math.ceil(GRID_ROWS / SUPERTILE_TILES);

export function tileKey(ix: number, iz: number): string {
  return `${ix}_${iz}`;
}

export function supertileKey(sx: number, sz: number): string {
  return `${sx}_${sz}`;
}

export function parseTileKey(key: string): { ix: number; iz: number } {
  const [ixStr, izStr] = key.split('_');
  return { ix: Number(ixStr), iz: Number(izStr) };
}

export function tileBoundsXZ(ix: number, iz: number): BBoxXZ {
  const minX = GLOBAL_MIN_X + ix * TILE_SIZE_M;
  const minZ = GLOBAL_MIN_Z + iz * TILE_SIZE_M;
  return {
    minX,
    maxX: minX + TILE_SIZE_M,
    minZ,
    maxZ: minZ + TILE_SIZE_M,
  };
}

export function tileCenterXZ(ix: number, iz: number): { x: number; z: number } {
  return {
    x: GLOBAL_MIN_X + (ix + 0.5) * TILE_SIZE_M,
    z: GLOBAL_MIN_Z + (iz + 0.5) * TILE_SIZE_M,
  };
}

export function worldToTileIndex(x: number, z: number): { ix: number; iz: number } {
  return {
    ix: Math.floor((x - GLOBAL_MIN_X) / TILE_SIZE_M),
    iz: Math.floor((z - GLOBAL_MIN_Z) / TILE_SIZE_M),
  };
}

export function isValidTileIndex(ix: number, iz: number): boolean {
  return ix >= 0 && ix < GRID_COLS && iz >= 0 && iz < GRID_ROWS;
}

export function tileToSupertile(ix: number, iz: number): { sx: number; sz: number } {
  return {
    sx: Math.floor(ix / SUPERTILE_TILES),
    sz: Math.floor(iz / SUPERTILE_TILES),
  };
}

export function normalizeName(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function pointInRingXZ(x: number, z: number, ring: ReadonlyArray<PointXZ>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygonXZ(x: number, z: number, polygon: ReadonlyArray<RingXZ>): boolean {
  if (polygon.length === 0) return false;
  if (!pointInRingXZ(x, z, polygon[0])) return false;
  for (let h = 1; h < polygon.length; h++) {
    if (pointInRingXZ(x, z, polygon[h])) return false;
  }
  return true;
}

export function pointInMultiPolygonXZ(x: number, z: number, multi: MultiPolygonXZ): boolean {
  for (let i = 0; i < multi.length; i++) {
    if (pointInPolygonXZ(x, z, multi[i])) return true;
  }
  return false;
}

export function ringAreaXZ(ring: ReadonlyArray<PointXZ>): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return sum * 0.5;
}

export function ringCentroidXZ(ring: ReadonlyArray<PointXZ>): PointXZ {
  if (ring.length === 0) return [0, 0];
  let area2 = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x0 = ring[j][0];
    const z0 = ring[j][1];
    const x1 = ring[i][0];
    const z1 = ring[i][1];
    const cross = x0 * z1 - x1 * z0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cz += (z0 + z1) * cross;
  }
  if (Math.abs(area2) < 1e-6) {
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < ring.length; i++) {
      sx += ring[i][0];
      sz += ring[i][1];
    }
    return [sx / ring.length, sz / ring.length];
  }
  return [cx / (3 * area2), cz / (3 * area2)];
}

export function bboxOfPointsXZ(pts: ReadonlyArray<PointXZ>): BBoxXZ {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0];
    const z = pts[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

export function bboxOfMultiPolygonXZ(multi: MultiPolygonXZ): BBoxXZ {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let p = 0; p < multi.length; p++) {
    const outer = multi[p][0];
    if (!outer) continue;
    for (let i = 0; i < outer.length; i++) {
      const x = outer[i][0];
      const z = outer[i][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return { minX, maxX, minZ, maxZ };
}

export function bboxesOverlapXZ(a: BBoxXZ, b: BBoxXZ): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxZ >= b.minZ && a.minZ <= b.maxZ;
}

/**
 * Sutherland-Hodgman polygon clipping against an axis-aligned XZ box.
 */
export function clipRingToBBoxXZ(ring: ReadonlyArray<PointXZ>, bbox: BBoxXZ): RingXZ {
  let output: PointXZ[] = ring.map((p) => [p[0], p[1]]);
  if (output.length < 3) return [];

  const clipEdge = (
    pts: PointXZ[],
    inside: (p: PointXZ) => boolean,
    intersect: (a: PointXZ, b: PointXZ) => PointXZ
  ): PointXZ[] => {
    const res: PointXZ[] = [];
    if (pts.length === 0) return res;
    let prev = pts[pts.length - 1];
    let prevIn = inside(prev);
    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) res.push(intersect(prev, curr));
        res.push(curr);
      } else if (prevIn) {
        res.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return res;
  };

  output = clipEdge(
    output,
    (p) => p[0] >= bbox.minX,
    (a, b) => {
      const t = (bbox.minX - a[0]) / (b[0] - a[0] || 1e-12);
      return [bbox.minX, a[1] + t * (b[1] - a[1])];
    }
  );
  output = clipEdge(
    output,
    (p) => p[0] <= bbox.maxX,
    (a, b) => {
      const t = (bbox.maxX - a[0]) / (b[0] - a[0] || 1e-12);
      return [bbox.maxX, a[1] + t * (b[1] - a[1])];
    }
  );
  output = clipEdge(
    output,
    (p) => p[1] >= bbox.minZ,
    (a, b) => {
      const t = (bbox.minZ - a[1]) / (b[1] - a[1] || 1e-12);
      return [a[0] + t * (b[0] - a[0]), bbox.minZ];
    }
  );
  output = clipEdge(
    output,
    (p) => p[1] <= bbox.maxZ,
    (a, b) => {
      const t = (bbox.maxZ - a[1]) / (b[1] - a[1] || 1e-12);
      return [a[0] + t * (b[0] - a[0]), bbox.maxZ];
    }
  );

  return output.length >= 3 ? output : [];
}

export function clipMultiPolygonToBBoxXZ(multi: MultiPolygonXZ, bbox: BBoxXZ): MultiPolygonXZ {
  const out: MultiPolygonXZ = [];
  for (let i = 0; i < multi.length; i++) {
    const poly = multi[i];
    if (!poly || poly.length === 0) continue;
    const outer = clipRingToBBoxXZ(poly[0], bbox);
    if (outer.length < 3 || Math.abs(ringAreaXZ(outer)) < 1e-3) continue;
    const clipped: RingXZ[] = [outer];
    for (let h = 1; h < poly.length; h++) {
      const hole = clipRingToBBoxXZ(poly[h], bbox);
      if (hole.length >= 3 && Math.abs(ringAreaXZ(hole)) >= 1e-3) {
        clipped.push(hole);
      }
    }
    out.push(clipped);
  }
  return out;
}

export interface ClippedSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  t0: number;
  t1: number;
}

/**
 * Liang-Barsky line segment clipping against an axis-aligned XZ rectangle.
 * Half-open right/bottom rule prevents segments lying directly on shared borders
 * from being emitted into two neighboring tiles.
 */
export function clipSegmentToBBoxXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  bbox: BBoxXZ
): ClippedSegment | null {
  const dx = bx - ax;
  const dz = bz - az;

  const eps = 1e-6;
  // Reject collinear edge sitting exactly on maxX or maxZ (belongs to east/south neighbor)
  if (Math.abs(dx) < 1e-9 && Math.abs(ax - bbox.maxX) < eps) return null;
  if (Math.abs(dz) < 1e-9 && Math.abs(az - bbox.maxZ) < eps) return null;

  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dz, dz];
  const q = [
    ax - bbox.minX + eps,
    bbox.maxX - ax + eps,
    az - bbox.minZ + eps,
    bbox.maxZ - az + eps,
  ];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }

  if (t1 - t0 < 1e-6) return null;
  const cx0 = Math.max(bbox.minX, Math.min(bbox.maxX, ax + t0 * dx));
  const cz0 = Math.max(bbox.minZ, Math.min(bbox.maxZ, az + t0 * dz));
  const cx1 = Math.max(bbox.minX, Math.min(bbox.maxX, ax + t1 * dx));
  const cz1 = Math.max(bbox.minZ, Math.min(bbox.maxZ, az + t1 * dz));
  if (Math.hypot(cx1 - cx0, cz1 - cz0) < 0.05) return null;

  return { ax: cx0, az: cz0, bx: cx1, bz: cz1, t0, t1 };
}

function pointToLineDistSq(p: PointXZ, a: PointXZ, b: PointXZ): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-12) {
    const wx = p[0] - a[0];
    const wz = p[1] - a[1];
    return wx * wx + wz * wz;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / lenSq));
  const px = a[0] + t * dx;
  const pz = a[1] + t * dz;
  return (p[0] - px) * (p[0] - px) + (p[1] - pz) * (p[1] - pz);
}

function douglasPeucker(pts: ReadonlyArray<PointXZ>, tolSq: number): PointXZ[] {
  if (pts.length <= 2) return pts.map((p) => [p[0], p[1]]);
  let maxDistSq = -1;
  let index = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const dSq = pointToLineDistSq(pts[i], first, last);
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      index = i;
    }
  }
  if (maxDistSq > tolSq) {
    const left = douglasPeucker(pts.slice(0, index + 1), tolSq);
    const right = douglasPeucker(pts.slice(index), tolSq);
    return [...left.slice(0, -1), ...right];
  }
  return [
    [first[0], first[1]],
    [last[0], last[1]],
  ];
}

/**
 * Simplifies a closed building polygon with Douglas-Peucker (default tolerance 0.3m,
 * max 32 vertices) without dropping below 3 vertices.
 */
export function simplifyPolygonRing(
  rawRing: ReadonlyArray<PointXZ>,
  toleranceM = 0.3,
  maxVertices = 32
): RingXZ {
  if (rawRing.length < 3) return [];
  // Strip duplicate closing vertex if present
  const pts: PointXZ[] = rawRing.map((p) => [p[0], p[1]]);
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4) {
      pts.pop();
    }
  }
  if (pts.length < 3) return [];

  let tol = toleranceM;
  let best = pts;
  for (let attempt = 0; attempt < 8; attempt++) {
    const closed = [...pts, pts[0]];
    const simplified = douglasPeucker(closed, tol * tol);
    simplified.pop();
    if (simplified.length >= 3) {
      best = simplified;
      if (simplified.length <= maxVertices) break;
    }
    tol *= 1.6;
  }

  if (best.length > maxVertices) {
    // Uniform decimation fallback if still over cap
    const step = best.length / maxVertices;
    const decimated: PointXZ[] = [];
    for (let i = 0; i < maxVertices; i++) {
      decimated.push(best[Math.floor(i * step)]);
    }
    best = decimated;
  }

  return best.length >= 3 ? best : [];
}

/**
 * Splits a list of tile indices into non-overlapping 2x2 km cells (with marginM expansion)
 * for bounded Overpass requests.
 */
export function buildDownloadCellsForTiles(
  tiles: ReadonlyArray<{ ix: number; iz: number }>,
  marginM = 250
): Array<{ key: string; bbox: BBoxLatLng }> {
  const cellSet = new Set<string>();
  const cells: Array<{ key: string; bbox: BBoxLatLng }> = [];
  for (const t of tiles) {
    const { sx, sz } = tileToSupertile(t.ix, t.iz);
    const key = supertileKey(sx, sz);
    if (cellSet.has(key)) continue;
    cellSet.add(key);

    const minX = GLOBAL_MIN_X + sx * SUPERTILE_SIZE_M - marginM;
    const maxX = GLOBAL_MIN_X + (sx + 1) * SUPERTILE_SIZE_M + marginM;
    const minZ = GLOBAL_MIN_Z + sz * SUPERTILE_SIZE_M - marginM;
    const maxZ = GLOBAL_MIN_Z + (sz + 1) * SUPERTILE_SIZE_M + marginM;
    cells.push({
      key,
      bbox: {
        south: zToLat(maxZ),
        west: xToLng(minX),
        north: zToLat(minZ),
        east: xToLng(maxX),
      },
    });
  }
  cells.sort((a, b) => a.key.localeCompare(b.key));
  return cells;
}

export function pointToSegmentDistSqXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq <= 1e-8) {
    const wx = px - ax;
    const wz = pz - az;
    return wx * wx + wz * wz;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq));
  const dx = px - (ax + t * vx);
  const dz = pz - (az + t * vz);
  return dx * dx + dz * dz;
}
