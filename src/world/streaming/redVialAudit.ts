import type {
  NeighborHeightGrids,
  RawIndexedGeometryData,
  RawNonIndexedGeometryData,
  TileNearGeometryBundle,
} from './aburraGeometry';
import { MAX_VEHICULAR_ROAD_CLASS, evalJunctionSurfaceY } from './roadJunctions';
import { sampleTerrainTriangleY } from './roadSurfaceIndex';
import type { DecodedHeightGrid, TileData } from './types';

export type InvariantId =
  | 'I1'
  | 'I2'
  | 'I3'
  | 'I4'
  | 'I5'
  | 'I6'
  | 'I7'
  | 'I8'
  | 'I9'
  | 'I10'
  | 'I11'
  | 'I12'
  | 'I13'
  | 'I14'
  | 'I15'
  | 'I16';

export const ALL_INVARIANT_IDS: ReadonlyArray<InvariantId> = [
  'I1',
  'I2',
  'I3',
  'I4',
  'I5',
  'I6',
  'I7',
  'I8',
  'I9',
  'I10',
  'I11',
  'I12',
  'I13',
  'I14',
  'I15',
  'I16',
];

/** RGB (0..1) colors for the in-game "Colorear por invariante violado" overlay. */
export const INVARIANT_COLORS: Record<InvariantId, readonly [number, number, number]> = {
  I1: [1.0, 0.15, 0.15], // red
  I2: [1.0, 0.55, 0.0], // orange
  I3: [1.0, 0.9, 0.05], // yellow
  I4: [0.95, 0.0, 0.75], // magenta
  I5: [0.0, 0.9, 1.0], // cyan
  I6: [0.6, 0.35, 1.0], // violet
  I7: [1.0, 0.3, 0.45], // coral-red
  I8: [0.1, 0.95, 0.45], // mint
  I9: [0.65, 0.42, 0.2], // brown
  I10: [1.0, 0.68, 0.25], // amber
  I11: [0.15, 0.45, 1.0], // blue
  I12: [0.85, 0.1, 0.25], // crimson
  I13: [0.5, 0.95, 0.15], // lime
  I14: [1.0, 0.0, 0.95], // hot pink
  I15: [0.9, 0.9, 0.9], // white-gray
  I16: [0.4, 0.7, 0.85], // steel
};

export interface AuditViolationMarker {
  invariant: InvariantId;
  x: number;
  y: number;
  z: number;
  value?: number;
  /** Optional single triangle (tile-local XYZ, length 9) for crisp mesh highlighting. */
  tri?: [number, number, number, number, number, number, number, number, number];
}

export interface TileInvariantCounts {
  i2Violations: number;
  i2Samples: number;
  i2BorderViolations: number;
  i2BridgeViolations: number;
  i2BridgeSamples: number;
  i2BridgeBorderViolations: number;
  i3OverlapAreaM2: number;
  i3TotalSidewalkM2: number;
  i4OverlapAreaM2: number;
  i5Violations: number;
  i5LegMouthChecks: number;
  i5BridgeJoinChecks: number;
  i5SidewalkJoinChecks: number;
  i6OkSamples: number;
  i6TotalSamples: number;
  i7Violations: number;
  i7BridgeOverRoad: number;
  i7BridgeOverWater: number;
  i7TunnelClearance: number;
  i7UnjustifiedHighBridges: number;
  i8Violations: number;
  i8EndpointsChecked: number;
  i9Violations: number;
  i10Violations: number;
  i10WallsTotal: number;
  i10BorderWings: number;
  i10ShortWalls: number;
  i10CrossingWalls: number;
  i10FarWalls: number;
  i11Violations: number;
  i11SteepWaterTris: number;
  i11WaterTrisTotal: number;
  i11WaterOverRoad: number;
  i12OverlapAreaM2: number;
  i12ViolatingBuildings: number;
  i12TotalBuildings: number;
  i12BridgeBuildings: number;
  i13Violations: number;
  i13FootpathHeightViol: number;
  i13Class5InRoads: number;
  i13Class5Walls: number;
  i14Violations: number;
  i14NanCount: number;
  i14DegenerateTris: number;
  i14DownwardNormals: number;
  i14SelfIntersectingJunctions: number;
  i15DrawnLengthM: number;
  i15OsmLengthM: number;
  i16UrbanWindowCount: number;
  i16DsmStdDevSum: number;
  i16DtmWindowCount: number;
  i16DtmStdDevSum: number;
}

export interface TileAuditResult {
  tileKey: string;
  counts: TileInvariantCounts;
  violations: AuditViolationMarker[];
  /** Worst I2-puentes violation coordinate (tile-local XZ and depth in m) when > 0. */
  i2BridgeWorst?: { x: number; z: number; value: number };
}

export interface BorderAuditResult {
  tileA: string;
  tileB: string;
  dir: 'east' | 'south';
  pointsChecked: number;
  violGt1cm: number;
  violGt2cm: number;
  violGt5cm: number;
  maxDiffM: number;
  byLayer: Record<'roads' | 'intersections' | 'sidewalks' | 'bridges', { checked: number; gt1cm: number; maxM: number }>;
  /** Violation markers in tileA local coords */
  violationsA: AuditViolationMarker[];
  /** Violation markers in tileB local coords */
  violationsB: AuditViolationMarker[];
}

export interface AuditTileOptions {
  /** Cap stored violation markers (for memory in --completo). Default: 4000. */
  maxMarkers?: number;
  /** Include triangle coordinates on markers (needed for in-game overlay). Default: false. */
  captureTriangles?: boolean;
  /** Optional raw DSM grid (h_) for I16 baseline when heightGrid is already DTM (d_). */
  dsmGrid?: DecodedHeightGrid | null;
  /** Optional Phase 1 DTM grid (d_) for I16 reduction calculation. */
  dtmGrid?: DecodedHeightGrid | null;
}

interface Tri2D {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  area: number;
  layer: number; // 0=roads, 1=intersections, 2=sidewalks, 3=bridges, 4=water, 5=footpaths
  triIdx: number;
  compId?: number;
}

class SpatialTriGrid {
  private readonly cell: number;
  private readonly inv: number;
  private readonly half: number;
  private readonly dim: number;
  private readonly buckets: Array<Tri2D[] | null>;

  constructor(tileSizeM: number, cellSizeM = 16) {
    this.cell = cellSizeM;
    this.inv = 1 / cellSizeM;
    this.half = tileSizeM * 0.5 + 32;
    this.dim = Math.ceil((this.half * 2) / cellSizeM);
    this.buckets = new Array(this.dim * this.dim).fill(null);
  }

  insert(t: Tri2D): void {
    const minX = Math.min(t.ax, t.bx, t.cx);
    const maxX = Math.max(t.ax, t.bx, t.cx);
    const minZ = Math.min(t.az, t.bz, t.cz);
    const maxZ = Math.max(t.az, t.bz, t.cz);
    const c0 = Math.max(0, Math.min(this.dim - 1, Math.floor((minX + this.half) * this.inv)));
    const c1 = Math.max(0, Math.min(this.dim - 1, Math.floor((maxX + this.half) * this.inv)));
    const r0 = Math.max(0, Math.min(this.dim - 1, Math.floor((minZ + this.half) * this.inv)));
    const r1 = Math.max(0, Math.min(this.dim - 1, Math.floor((maxZ + this.half) * this.inv)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * this.dim + c;
        let b = this.buckets[idx];
        if (!b) {
          b = [];
          this.buckets[idx] = b;
        }
        b.push(t);
      }
    }
  }

  getAt(x: number, z: number): Tri2D[] | null {
    const c = Math.floor((x + this.half) * this.inv);
    const r = Math.floor((z + this.half) * this.inv);
    if (c < 0 || c >= this.dim || r < 0 || r >= this.dim) return null;
    return this.buckets[r * this.dim + c];
  }

  sampleTopY(x: number, z: number, eps = 0.02): number | null {
    const b = this.getAt(x, z);
    if (!b) return null;
    let best: number | null = null;
    for (let i = 0; i < b.length; i++) {
      const y = evalTriYIfInside(b[i], x, z, eps);
      if (y !== null && (best === null || y > best)) best = y;
    }
    return best;
  }

  sampleClosestY(x: number, z: number, refY: number, maxDz = Infinity): number | null {
    const b = this.getAt(x, z);
    if (!b) return null;
    let best: number | null = null;
    let bestD = maxDz;
    for (let i = 0; i < b.length; i++) {
      const y = evalTriYIfInside(b[i], x, z, 0.03);
      if (y === null) continue;
      const d = Math.abs(y - refY);
      if (d < bestD) {
        bestD = d;
        best = y;
      }
    }
    return best;
  }

  sampleMaxYBelow(x: number, z: number, ceilingY: number, minGap = 0.5): number | null {
    const b = this.getAt(x, z);
    if (!b) return null;
    let best: number | null = null;
    for (let i = 0; i < b.length; i++) {
      const y = evalTriYIfInside(b[i], x, z, 0.02);
      if (y === null) continue;
      if (y <= ceilingY - minGap && (best === null || y > best)) best = y;
    }
    return best;
  }

  hasAnyNear(x: number, z: number, radius = 0.5): boolean {
    const c0 = Math.max(0, Math.min(this.dim - 1, Math.floor((x - radius + this.half) * this.inv)));
    const c1 = Math.max(0, Math.min(this.dim - 1, Math.floor((x + radius + this.half) * this.inv)));
    const r0 = Math.max(0, Math.min(this.dim - 1, Math.floor((z - radius + this.half) * this.inv)));
    const r1 = Math.max(0, Math.min(this.dim - 1, Math.floor((z + radius + this.half) * this.inv)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const b = this.buckets[r * this.dim + c];
        if (!b) continue;
        for (let i = 0; i < b.length; i++) {
          if (pointToTriDistXZ(x, z, b[i]) <= radius) return true;
        }
      }
    }
    return false;
  }

  samplePlaneYNearest(
    x: number,
    z: number,
    maxDist = 0.05
  ): { y: number; dist: number; tri: Tri2D } | null {
    const c0 = Math.max(0, Math.min(this.dim - 1, Math.floor((x - maxDist + this.half) * this.inv)));
    const c1 = Math.max(0, Math.min(this.dim - 1, Math.floor((x + maxDist + this.half) * this.inv)));
    const r0 = Math.max(0, Math.min(this.dim - 1, Math.floor((z - maxDist + this.half) * this.inv)));
    const r1 = Math.max(0, Math.min(this.dim - 1, Math.floor((z + maxDist + this.half) * this.inv)));
    let best: { y: number; dist: number; tri: Tri2D } | null = null;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const b = this.buckets[r * this.dim + c];
        if (!b) continue;
        for (let i = 0; i < b.length; i++) {
          const t = b[i];
          const dist = pointToTriDistXZ(x, z, t);
          if (dist > maxDist) continue;
          const v0x = t.bx - t.ax;
          const v0z = t.bz - t.az;
          const v1x = t.cx - t.ax;
          const v1z = t.cz - t.az;
          const denom = v0x * v1z - v1x * v0z;
          if (Math.abs(denom) < 1e-6) continue;
          const v2x = x - t.ax;
          const v2z = z - t.az;
          const wB = (v2x * v1z - v1x * v2z) / denom;
          const wC = (v0x * v2z - v2x * v0z) / denom;
          const wA = 1 - wB - wC;
          const y = wA * t.ay + wB * t.by + wC * t.cy;
          if (!Number.isFinite(y)) continue;
          if (
            !best ||
            dist < best.dist - 1e-4 ||
            (Math.abs(dist - best.dist) <= 1e-4 && y > best.y)
          ) {
            best = { y, dist, tri: t };
          }
        }
      }
    }
    return best;
  }
}

function evalTriYIfInside(t: Tri2D, qx: number, qz: number, eps: number): number | null {
  const minX = Math.min(t.ax, t.bx, t.cx) - eps;
  const maxX = Math.max(t.ax, t.bx, t.cx) + eps;
  if (qx < minX || qx > maxX) return null;
  const minZ = Math.min(t.az, t.bz, t.cz) - eps;
  const maxZ = Math.max(t.az, t.bz, t.cz) + eps;
  if (qz < minZ || qz > maxZ) return null;
  const v0x = t.bx - t.ax;
  const v0z = t.bz - t.az;
  const v1x = t.cx - t.ax;
  const v1z = t.cz - t.az;
  const denom = v0x * v1z - v1x * v0z;
  if (Math.abs(denom) < 1e-6) return null;
  const v2x = qx - t.ax;
  const v2z = qz - t.az;
  const wB = (v2x * v1z - v1x * v2z) / denom;
  const wC = (v0x * v2z - v2x * v0z) / denom;
  const wA = 1 - wB - wC;
  if (wA >= -0.02 && wB >= -0.02 && wC >= -0.02) {
    return wA * t.ay + wB * t.by + wC * t.cy;
  }
  return null;
}

function pointInTriStrictXZ(px: number, pz: number, t: Tri2D, inset = 0.0): boolean {
  const c1 = (t.bx - t.ax) * (pz - t.az) - (t.bz - t.az) * (px - t.ax);
  const c2 = (t.cx - t.bx) * (pz - t.bz) - (t.cz - t.bz) * (px - t.bx);
  const c3 = (t.ax - t.cx) * (pz - t.cz) - (t.az - t.cz) * (px - t.cx);
  if (inset === 0) {
    const hasNeg = c1 < 0 || c2 < 0 || c3 < 0;
    const hasPos = c1 > 0 || c2 > 0 || c3 > 0;
    return !(hasNeg && hasPos);
  }
  const l1 = Math.hypot(t.bx - t.ax, t.bz - t.az) || 1;
  const l2 = Math.hypot(t.cx - t.bx, t.cz - t.bz) || 1;
  const l3 = Math.hypot(t.ax - t.cx, t.az - t.cz) || 1;
  const d1 = c1 / l1;
  const d2 = c2 / l2;
  const d3 = c3 / l3;
  return (d1 > inset && d2 > inset && d3 > inset) || (d1 < -inset && d2 < -inset && d3 < -inset);
}

function pointToSegDistXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-10) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function pointToTriDistXZ(px: number, pz: number, t: Tri2D): number {
  if (pointInTriStrictXZ(px, pz, t, 0)) return 0;
  return Math.min(
    pointToSegDistXZ(px, pz, t.ax, t.az, t.bx, t.bz),
    pointToSegDistXZ(px, pz, t.bx, t.bz, t.cx, t.cz),
    pointToSegDistXZ(px, pz, t.cx, t.cz, t.ax, t.az)
  );
}

function segsIntersectProperXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const cross = (ux: number, uz: number, vx: number, vz: number) => ux * vz - uz * vx;
  const d1 = cross(dx - cx, dz - cz, ax - cx, az - cz);
  const d2 = cross(dx - cx, dz - cz, bx - cx, bz - cz);
  const d3 = cross(bx - ax, bz - az, cx - ax, cz - az);
  const d4 = cross(bx - ax, bz - az, dx - ax, dz - az);
  return ((d1 > 1e-5 && d2 < -1e-5) || (d1 < -1e-5 && d2 > 1e-5)) &&
    ((d3 > 1e-5 && d4 < -1e-5) || (d3 < -1e-5 && d4 > 1e-5));
}

function extractUpwardTris(
  geom: RawNonIndexedGeometryData | null | undefined,
  layer: number,
  minNy = 0.7
): Tri2D[] {
  if (!geom) return [];
  const { positions: p, normals: n } = geom;
  const out: Tri2D[] = [];
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < minNy) continue;
    const ax = p[i];
    const ay = p[i + 1];
    const az = p[i + 2];
    const bx = p[i + 3];
    const by = p[i + 4];
    const bz = p[i + 5];
    const cx = p[i + 6];
    const cy = p[i + 7];
    const cz = p[i + 8];
    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
    if (area < 1e-6) continue;
    out.push({ ax, ay, az, bx, by, bz, cx, cy, cz, area, layer, triIdx: i / 9 });
  }
  return out;
}

/** Union-find connected components of triangles sharing rounded XZ+Y vertices (tolerance 0.08 m). */
function assignConnectedComponents(tris: Tri2D[]): void {
  const n = tris.length;
  if (n === 0) return;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const vertMap = new Map<string, number>();
  const reg = (x: number, y: number, z: number, ti: number) => {
    const key = `${Math.round(x * 12.5)}_${Math.round(y * 5)}_${Math.round(z * 12.5)}`;
    const prev = vertMap.get(key);
    if (prev !== undefined) unite(prev, ti);
    else vertMap.set(key, ti);
  };

  for (let i = 0; i < n; i++) {
    const t = tris[i];
    reg(t.ax, t.ay, t.az, i);
    reg(t.bx, t.by, t.bz, i);
    reg(t.cx, t.cy, t.cz, i);
  }
  for (let i = 0; i < n; i++) {
    tris[i].compId = find(i);
  }
}

function makeTriTuple(t: Tri2D): [number, number, number, number, number, number, number, number, number] {
  return [t.ax, t.ay, t.az, t.bx, t.by, t.bz, t.cx, t.cy, t.cz];
}

function sampleTerrainSafe(
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  lx: number,
  lz: number
): number {
  return sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, lx, lz);
}

/**
 * Generates deterministic barycentric interior sample points for a triangle
 * at approximately `stepM` spacing (returns array of [wA, wB, wC]).
 */
function triangleSampleWeights(t: Tri2D, stepM: number, maxN = 12): Array<[number, number, number]> {
  const maxEdge = Math.max(
    Math.hypot(t.bx - t.ax, t.bz - t.az),
    Math.hypot(t.cx - t.bx, t.cz - t.bz),
    Math.hypot(t.ax - t.cx, t.az - t.cz)
  );
  const n = Math.max(1, Math.min(maxN, Math.ceil(maxEdge / stepM)));
  if (n === 1) return [[1 / 3, 1 / 3, 1 / 3]];
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - i; j++) {
      const u = (i + 1 / 3) / n;
      const v = (j + 1 / 3) / n;
      const w = 1 - u - v;
      if (w >= 0) pts.push([w, u, v]);
    }
  }
  return pts.length > 0 ? pts : [[1 / 3, 1 / 3, 1 / 3]];
}

function createEmptyCounts(): TileInvariantCounts {
  return {
    i2Violations: 0,
    i2Samples: 0,
    i2BorderViolations: 0,
    i2BridgeViolations: 0,
    i2BridgeSamples: 0,
    i2BridgeBorderViolations: 0,
    i3OverlapAreaM2: 0,
    i3TotalSidewalkM2: 0,
    i4OverlapAreaM2: 0,
    i5Violations: 0,
    i5LegMouthChecks: 0,
    i5BridgeJoinChecks: 0,
    i5SidewalkJoinChecks: 0,
    i6OkSamples: 0,
    i6TotalSamples: 0,
    i7Violations: 0,
    i7BridgeOverRoad: 0,
    i7BridgeOverWater: 0,
    i7TunnelClearance: 0,
    i7UnjustifiedHighBridges: 0,
    i8Violations: 0,
    i8EndpointsChecked: 0,
    i9Violations: 0,
    i10Violations: 0,
    i10WallsTotal: 0,
    i10BorderWings: 0,
    i10ShortWalls: 0,
    i10CrossingWalls: 0,
    i10FarWalls: 0,
    i11Violations: 0,
    i11SteepWaterTris: 0,
    i11WaterTrisTotal: 0,
    i11WaterOverRoad: 0,
    i12OverlapAreaM2: 0,
    i12ViolatingBuildings: 0,
    i12TotalBuildings: 0,
    i12BridgeBuildings: 0,
    i13Violations: 0,
    i13FootpathHeightViol: 0,
    i13Class5InRoads: 0,
    i13Class5Walls: 0,
    i14Violations: 0,
    i14NanCount: 0,
    i14DegenerateTris: 0,
    i14DownwardNormals: 0,
    i14SelfIntersectingJunctions: 0,
    i15DrawnLengthM: 0,
    i15OsmLengthM: 0,
    i16UrbanWindowCount: 0,
    i16DsmStdDevSum: 0,
    i16DtmWindowCount: 0,
    i16DtmStdDevSum: 0,
  };
}

function pointInPolyXZ(x: number, z: number, polyDm: ReadonlyArray<number>): boolean {
  let inside = false;
  const n = polyDm.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyDm[i * 2] * 0.1;
    const zi = polyDm[i * 2 + 1] * 0.1;
    const xj = polyDm[j * 2] * 0.1;
    const zj = polyDm[j * 2 + 1] * 0.1;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function polyAreaM2FromDm(polyDm: ReadonlyArray<number>): number {
  const n = polyDm.length >> 1;
  if (n < 3) return 0;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += (polyDm[i * 2] * 0.1) * (polyDm[j * 2 + 1] * 0.1) - (polyDm[j * 2] * 0.1) * (polyDm[i * 2 + 1] * 0.1);
  }
  return Math.abs(a) * 0.5;
}

function checkPolySelfIntersection(xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): boolean {
  const n = xs.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const j2 = (j + 1) % n;
      if (segsIntersectProperXZ(xs[i], zs[i], xs[i2], zs[i2], xs[j], zs[j], xs[j2], zs[j2])) {
        return true;
      }
    }
  }
  return false;
}

function evalMaxGradeForClass(roadClass: number): number {
  if (roadClass <= 1) return 0.08;
  if (roadClass === 2) return 0.12;
  if (roadClass === 3) return 0.25;
  return 0.30;
}

function edgeKey2(ax: number, ay: number, az: number, bx: number, by: number, bz: number): string {
  const ka = `${Math.round(ax * 20)},${Math.round(ay * 20)},${Math.round(az * 20)}`;
  const kb = `${Math.round(bx * 20)},${Math.round(by * 20)},${Math.round(bz * 20)}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/**
 * Audits invariants I2–I16 on a single tile's rendered geometry bundle.
 * No hidden exceptions are applied; only explicit contract exclusions (modeled walls in I9,
 * modeled bridge-buildings >= 5.5 m in I12).
 */
export function auditTileBundle(
  tile: TileData,
  grid: DecodedHeightGrid,
  bundle: TileNearGeometryBundle,
  tileSizeM: number,
  heightSpacingM: number,
  _neighbors?: NeighborHeightGrids,
  opts: AuditTileOptions = {}
): TileAuditResult {
  const half = tileSizeM * 0.5;
  const srcN = grid.samplesPerSide;
  const counts = createEmptyCounts();
  const violations: AuditViolationMarker[] = [];
  const maxMarkers = opts.maxMarkers ?? 4000;
  const captureTris = opts.captureTriangles ?? false;

  const pushViol = (
    invariant: InvariantId,
    x: number,
    y: number,
    z: number,
    value?: number,
    tri?: Tri2D
  ) => {
    if (violations.length >= maxMarkers) return;
    const m: AuditViolationMarker = { invariant, x, y, z };
    if (value !== undefined) m.value = value;
    if (captureTris && tri) m.tri = makeTriTuple(tri);
    violations.push(m);
  };

  // Build triangle lists & spatial grids directly from rendered bundle
  const roadTris = extractUpwardTris(bundle.roads, 0, 0.7);
  const juncTris = extractUpwardTris(bundle.intersections, 1, 0.7);
  const swTris = extractUpwardTris(bundle.sidewalks, 2, 0.7);
  const bridgeTris = extractUpwardTris(bundle.bridges, 3, 0.7);
  const waterTris = extractUpwardTris(bundle.water, 4, 0.5);
  const footTris = extractUpwardTris(bundle.footpaths, 5, 0.7);

  assignConnectedComponents(roadTris);
  assignConnectedComponents(bridgeTris);

  const roadGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < roadTris.length; i++) roadGrid.insert(roadTris[i]);

  const juncGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < juncTris.length; i++) juncGrid.insert(juncTris[i]);

  const roadAndJuncGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < roadTris.length; i++) roadAndJuncGrid.insert(roadTris[i]);
  for (let i = 0; i < juncTris.length; i++) roadAndJuncGrid.insert(juncTris[i]);

  const swGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < swTris.length; i++) swGrid.insert(swTris[i]);

  const bridgeGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < bridgeTris.length; i++) bridgeGrid.insert(bridgeTris[i]);

  const waterGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < waterTris.length; i++) waterGrid.insert(waterTris[i]);

  const drivableGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < roadTris.length; i++) drivableGrid.insert(roadTris[i]);
  for (let i = 0; i < juncTris.length; i++) drivableGrid.insert(juncTris[i]);
  for (let i = 0; i < bridgeTris.length; i++) drivableGrid.insert(bridgeTris[i]);

  const rawY = grid.heightsY;
  const gradedY = bundle.gradedHeightsY;

  // --- I2: Terreno nunca sobre una superficie (muestreo cada 1 m en huellas al nivel del suelo) ---
  const checkI2Layer = (tris: Tri2D[]) => {
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      const weights = triangleSampleWeights(t, 1.0, 10);
      let triMarked = false;
      for (let w = 0; w < weights.length; w++) {
        const [wa, wb, wc] = weights[w];
        const x = wa * t.ax + wb * t.bx + wc * t.cx;
        const y = wa * t.ay + wb * t.by + wc * t.cy;
        const z = wa * t.az + wb * t.bz + wc * t.cz;
        if (Math.abs(x) > half + 0.05 || Math.abs(z) > half + 0.05) continue;
        const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, x, z);
        counts.i2Samples++;
        if (terrY > y - 0.03 + 1e-4) {
          counts.i2Violations++;
          if (Math.abs(x) >= half - 1.0 || Math.abs(z) >= half - 1.0) {
            counts.i2BorderViolations++;
          }
          if (!triMarked) {
            pushViol('I2', x, y, z, terrY - (y - 0.03), t);
            triMarked = true;
          }
        }
      }
    }
  };
  checkI2Layer(roadTris);
  checkI2Layer(juncTris);
  checkI2Layer(swTris);

  // --- I2 puentes (separado): terreno nunca sobre un tablero de puente (misma regla que I2) ---
  let i2BridgeWorst: { x: number; z: number; value: number } | undefined;
  for (let i = 0; i < bridgeTris.length; i++) {
    const t = bridgeTris[i];
    const weights = triangleSampleWeights(t, 1.0, 10);
    for (let w = 0; w < weights.length; w++) {
      const [wa, wb, wc] = weights[w];
      const x = wa * t.ax + wb * t.bx + wc * t.cx;
      const y = wa * t.ay + wb * t.by + wc * t.cy;
      const z = wa * t.az + wb * t.bz + wc * t.cz;
      if (Math.abs(x) > half + 0.05 || Math.abs(z) > half + 0.05) continue;
      const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, x, z);
      counts.i2BridgeSamples++;
      const depth = terrY - (y - 0.03);
      if (depth > 1e-4) {
        counts.i2BridgeViolations++;
        if (Math.abs(x) >= half - 1.0 || Math.abs(z) >= half - 1.0) {
          counts.i2BridgeBorderViolations++;
        }
        if (!i2BridgeWorst || depth > i2BridgeWorst.value) {
          i2BridgeWorst = { x, z, value: depth };
        }
      }
    }
  }

  // --- I3: Andén nunca sobre la calzada ---
  for (let i = 0; i < swTris.length; i++) {
    const t = swTris[i];
    counts.i3TotalSidewalkM2 += t.area;
    const weights = triangleSampleWeights(t, 0.5, 8);
    const wArea = t.area / weights.length;
    let overlapCount = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    for (let w = 0; w < weights.length; w++) {
      const [wa, wb, wc] = weights[w];
      const x = wa * t.ax + wb * t.bx + wc * t.cx;
      const y = wa * t.ay + wb * t.by + wc * t.cy;
      const z = wa * t.az + wb * t.bz + wc * t.cz;
      const bucket = roadAndJuncGrid.getAt(x, z);
      if (!bucket) continue;
      let hit = false;
      for (let k = 0; k < bucket.length; k++) {
        const rt = bucket[k];
        if (!pointInTriStrictXZ(x, z, rt, 0.04)) continue;
        const ry = evalTriYIfInside(rt, x, z, 0.01);
        if (ry !== null && Math.abs(y - ry) <= 1.5) {
          hit = true;
          break;
        }
      }
      if (hit) {
        overlapCount++;
        vx = x;
        vy = y;
        vz = z;
      }
    }
    if (overlapCount > 0) {
      const area = overlapCount * wArea;
      counts.i3OverlapAreaM2 += area;
      pushViol('I3', vx, vy, vz, area, t);
    }
  }

  // --- I4: Sin solapes en la misma capa (calzada ∩ calzada de otra componente) ---
  const checkSameLayerOverlap = (tris: Tri2D[], gridRef: SpatialTriGrid) => {
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      const weights = triangleSampleWeights(t, 1.0, 5);
      const wArea = t.area / weights.length;
      let hitCount = 0;
      let vx = 0;
      let vy = 0;
      let vz = 0;
      for (let w = 0; w < weights.length; w++) {
        const [wa, wb, wc] = weights[w];
        const x = wa * t.ax + wb * t.bx + wc * t.cx;
        const y = wa * t.ay + wb * t.by + wc * t.cy;
        const z = wa * t.az + wb * t.bz + wc * t.cz;
        const bucket = gridRef.getAt(x, z);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const ot = bucket[k];
          if (ot.triIdx <= t.triIdx) continue;
          if (ot.compId !== undefined && t.compId !== undefined && ot.compId === t.compId) continue;
          if (!pointInTriStrictXZ(x, z, ot, 0.08)) continue;
          const oy = evalTriYIfInside(ot, x, z, 0.01);
          if (oy !== null && Math.abs(y - oy) < 1.5) {
            hitCount++;
            vx = x;
            vy = y;
            vz = z;
            break;
          }
        }
      }
      if (hitCount > 0) {
        const area = hitCount * wArea;
        counts.i4OverlapAreaM2 += area;
        pushViol('I4', vx, vy, vz, area, t);
      }
    }
  };
  checkSameLayerOverlap(roadTris, roadGrid);
  checkSameLayerOverlap(bridgeTris, bridgeGrid);

  // --- I5: Uniones exactas (calzada-cruce, calzada-puente, andén-andén) ---
  if (bundle.junctions) {
    for (let j = 0; j < bundle.junctions.length; j++) {
      const junc = bundle.junctions[j];
      if (!junc.ownedByTile) continue;
      for (let l = 0; l < junc.legs.length; l++) {
        const leg = junc.legs[l];
        if (Math.abs(leg.cutX) > half - 0.5 || Math.abs(leg.cutZ) > half - 0.5) continue;
        const jY = evalJunctionSurfaceY(junc, leg.cutX, leg.cutZ);
        const probeX = leg.cutX + leg.dirX * 0.25;
        const probeZ = leg.cutZ + leg.dirZ * 0.25;
        const rY = roadGrid.sampleClosestY(probeX, probeZ, jY, 2.0) ??
          bridgeGrid.sampleClosestY(probeX, probeZ, jY, 2.0);
        counts.i5LegMouthChecks++;
        if (rY === null) {
          counts.i5Violations++;
          pushViol('I5', leg.cutX, jY, leg.cutZ, 1.0);
        } else {
          const diff = Math.abs(rY - jY);
          if (diff > 0.01) {
            counts.i5Violations++;
            pushViol('I5', leg.cutX, jY, leg.cutZ, diff);
          }
        }
      }
    }
  }

  // Sidewalk–sidewalk boundary step checks (open edges very close horizontally)
  const swEdgeCounts = new Map<string, number>();
  for (let i = 0; i < swTris.length; i++) {
    const t = swTris[i];
    const k1 = edgeKey2(t.ax, t.ay, t.az, t.bx, t.by, t.bz);
    const k2 = edgeKey2(t.bx, t.by, t.bz, t.cx, t.cy, t.cz);
    const k3 = edgeKey2(t.cx, t.cy, t.cz, t.ax, t.ay, t.az);
    swEdgeCounts.set(k1, (swEdgeCounts.get(k1) ?? 0) + 1);
    swEdgeCounts.set(k2, (swEdgeCounts.get(k2) ?? 0) + 1);
    swEdgeCounts.set(k3, (swEdgeCounts.get(k3) ?? 0) + 1);
  }
  const checkedSwSamples = new Set<string>();
  for (let i = 0; i < swTris.length; i++) {
    const t = swTris[i];
    const edges: Array<[number, number, number, number, number, number]> = [
      [t.ax, t.ay, t.az, t.bx, t.by, t.bz],
      [t.bx, t.by, t.bz, t.cx, t.cy, t.cz],
      [t.cx, t.cy, t.cz, t.ax, t.ay, t.az],
    ];
    for (let e = 0; e < 3; e++) {
      const [ax, ay, az, bx, by, bz] = edges[e];
      if ((swEdgeCounts.get(edgeKey2(ax, ay, az, bx, by, bz)) ?? 0) > 1) continue;
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      const mz = (az + bz) * 0.5;
      if (Math.abs(mx) > half - 0.5 || Math.abs(mz) > half - 0.5) continue;
      const sk = `${Math.round(mx * 4)}_${Math.round(mz * 4)}`;
      if (checkedSwSamples.has(sk)) continue;
      checkedSwSamples.add(sk);
      const bucket = swGrid.getAt(mx, mz);
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const ot = bucket[k];
        if (ot.triIdx === t.triIdx) continue;
        if (pointToTriDistXZ(mx, mz, ot) <= 0.12) {
          const oy = evalTriYIfInside(ot, mx, mz, 0.15);
          if (oy === null) continue;
          const diff = Math.abs(oy - my);
          if (diff <= 0.5) {
            counts.i5SidewalkJoinChecks++;
            if (diff > 0.01) {
              counts.i5Violations++;
              pushViol('I5', mx, my, mz, diff, t);
            }
            break;
          }
        }
      }
    }
  }

  // --- I6: Perfil suave (every 5 m along vehicular renderRoads on rendered surface) ---
  for (let r = 0; r < tile.renderRoads.length; r++) {
    const road = tile.renderRoads[r];
    if (road.roadClass > MAX_VEHICULAR_ROAD_CLASS || road.tunnel) continue;
    const pts = road.ptsDm;
    const nPts = pts.length >> 1;
    if (nPts < 2) continue;
    // Build arc-length samples every 5 m
    const samples: Array<{ x: number; z: number; y: number }> = [];
    let carry = 0;
    for (let i = 0; i < nPts - 1; i++) {
      const ax = pts[i * 2] * 0.1;
      const az = pts[i * 2 + 1] * 0.1;
      const bx = pts[(i + 1) * 2] * 0.1;
      const bz = pts[(i + 1) * 2 + 1] * 0.1;
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.05) continue;
      let d = carry;
      while (d <= segLen) {
        const t = d / segLen;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        if (Math.abs(x) <= half && Math.abs(z) <= half) {
          const y = road.bridge
            ? bridgeGrid.sampleTopY(x, z, 0.2) ?? drivableGrid.sampleTopY(x, z, 0.2)
            : roadAndJuncGrid.sampleTopY(x, z, 0.2) ?? bridgeGrid.sampleTopY(x, z, 0.2);
          if (y !== null) samples.push({ x, z, y });
        }
        d += 5.0;
      }
      carry = d - segLen;
    }
    const maxGrade = evalMaxGradeForClass(road.roadClass);
    const maxSlopeDelta = road.roadClass <= 2 ? 0.04 : 0.06;
    let prevSlope: number | null = null;
    for (let s = 1; s < samples.length; s++) {
      const a = samples[s - 1];
      const b = samples[s];
      const dist = Math.hypot(b.x - a.x, b.z - a.z);
      if (dist < 2.0 || dist > 8.0) {
        prevSlope = null;
        continue;
      }
      const slope = (b.y - a.y) / dist;
      counts.i6TotalSamples++;
      let ok = true;
      if (Math.abs(slope) > maxGrade + 1e-4) {
        ok = false;
      }
      if (prevSlope !== null && Math.abs(slope - prevSlope) > maxSlopeDelta + 1e-4) {
        ok = false;
      }
      if (ok) {
        counts.i6OkSamples++;
      } else {
        pushViol('I6', b.x, b.y, b.z, Math.abs(slope));
      }
      prevSlope = slope;
    }
  }

  // --- I7: Gálibos (bridge over road >= 5.5 m, over water >= 1.5 m, tunnel >= 6 m) ---
  for (let i = 0; i < bridgeTris.length; i++) {
    const t = bridgeTris[i];
    const cx = (t.ax + t.bx + t.cx) / 3;
    const cy = (t.ay + t.by + t.cy) / 3;
    const cz = (t.az + t.bz + t.cz) / 3;
    const belowRoadY = roadAndJuncGrid.sampleMaxYBelow(cx, cz, cy, 0.5);
    if (belowRoadY !== null) {
      const clr = cy - belowRoadY;
      if (clr < 5.5) {
        counts.i7Violations++;
        counts.i7BridgeOverRoad++;
        pushViol('I7', cx, cy, cz, clr, t);
      }
    }
    const belowWaterY = waterGrid.sampleMaxYBelow(cx, cz, cy, 0.1);
    if (belowWaterY !== null) {
      const clr = cy - belowWaterY;
      if (clr < 1.5) {
        counts.i7Violations++;
        counts.i7BridgeOverWater++;
        pushViol('I7', cx, cy, cz, clr, t);
      }
    }
  }
  if (bundle.diagnostics) {
    counts.i7UnjustifiedHighBridges = bundle.diagnostics.unjustifiedHighBridgeCount;
  }

  // Tunnel clearance check
  for (let r = 0; r < tile.renderRoads.length; r++) {
    const road = tile.renderRoads[r];
    if (!road.tunnel || road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const pts = road.ptsDm;
    const nPts = pts.length >> 1;
    for (let i = 0; i < nPts; i++) {
      const x = pts[i * 2] * 0.1;
      const z = pts[i * 2 + 1] * 0.1;
      if (Math.abs(x) > half - 2 || Math.abs(z) > half - 2) continue;
      // Ignore portal ends
      if (i === 0 || i === nPts - 1) continue;
      const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, x, z);
      const tY = road.yDm && road.yDm[i] !== undefined
        ? road.yDm[i] * 0.1
        : roadGrid.sampleClosestY(x, z, terrY - 6, 30);
      if (tY !== null && terrY - tY < 6.0) {
        counts.i7Violations++;
        counts.i7TunnelClearance++;
        pushViol('I7', x, tY, z, terrY - tY);
      }
    }
  }

  // --- I8: Puentes conectados (desnivel <= 1 cm y hueco horizontal <= 2 cm en el extremo exacto del eje) ---
  for (let r = 0; r < tile.renderRoads.length; r++) {
    const road = tile.renderRoads[r];
    if (!road.bridge || road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const pts = road.ptsDm;
    const nPts = pts.length >> 1;
    if (nPts < 2) continue;
    const ends: Array<[number, number, number, number]> = [
      [pts[0] * 0.1, pts[1] * 0.1, pts[2] * 0.1, pts[3] * 0.1],
      [pts[(nPts - 1) * 2] * 0.1, pts[(nPts - 1) * 2 + 1] * 0.1, pts[(nPts - 2) * 2] * 0.1, pts[(nPts - 2) * 2 + 1] * 0.1],
    ];
    for (let e = 0; e < 2; e++) {
      const [ex, ez, nx, nz] = ends[e];
      if (Math.abs(ex) > half - 1.0 || Math.abs(ez) > half - 1.0) continue;
      const dx = nx - ex;
      const dz = nz - ez;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len;
      const uz = dz / len;
      // Only check true bridge abutment ends (not mid-bridge node split with another bridge)
      const outsideBridgeY = bridgeGrid.sampleTopY(ex - ux * 0.6, ez - uz * 0.6, 0.25);
      if (outsideBridgeY !== null) continue;
      counts.i8EndpointsChecked++;
      const deckSample = bridgeGrid.samplePlaneYNearest(ex, ez, 0.05);
      const accessSample = roadAndJuncGrid.samplePlaneYNearest(ex, ez, 0.05);
      if (!deckSample || !accessSample) {
        counts.i8Violations++;
        counts.i5BridgeJoinChecks++;
        counts.i5Violations++;
        const fallbackY = deckSample?.y ?? accessSample?.y ?? sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, ex, ez);
        pushViol('I8', ex, fallbackY, ez, 1.0);
        pushViol('I5', ex, deckSample?.y ?? accessSample?.y ?? 0, ez, 1.0);
      } else {
        const vertDiff = Math.abs(deckSample.y - accessSample.y);
        const horizGap = deckSample.dist + accessSample.dist;
        counts.i5BridgeJoinChecks++;
        if (vertDiff > 0.01 || horizGap > 0.02) {
          const val = vertDiff > 0.01 ? vertDiff : horizGap;
          counts.i8Violations++;
          counts.i5Violations++;
          pushViol('I8', ex, deckSample.y, ez, val);
          pushViol('I5', ex, deckSample.y, ez, val);
        }
      }
    }
  }

  // --- I9: Terreno sin saltos artificiales (> 4 m que no estaban en raw DEM, salvo muro modelado) ---
  const wallSegs = bundle.retainingWallSegments ?? [];
  const wallGrid = new Map<string, typeof wallSegs>();
  for (let i = 0; i < wallSegs.length; i++) {
    const s = wallSegs[i];
    const c0 = Math.floor((Math.min(s.ax, s.bx) - 1 + half) / 16);
    const c1 = Math.floor((Math.max(s.ax, s.bx) + 1 + half) / 16);
    const r0 = Math.floor((Math.min(s.az, s.bz) - 1 + half) / 16);
    const r1 = Math.floor((Math.max(s.az, s.bz) + 1 + half) / 16);
    for (let rr = r0; rr <= r1; rr++) {
      for (let cc = c0; cc <= c1; cc++) {
        const k = `${cc}_${rr}`;
        let list = wallGrid.get(k);
        if (!list) {
          list = [];
          wallGrid.set(k, list);
        }
        list.push(s);
      }
    }
  }
  const hasWallCrossing = (ax: number, az: number, bx: number, bz: number): boolean => {
    const c0 = Math.floor((Math.min(ax, bx) - 1 + half) / 16);
    const c1 = Math.floor((Math.max(ax, bx) + 1 + half) / 16);
    const r0 = Math.floor((Math.min(az, bz) - 1 + half) / 16);
    const r1 = Math.floor((Math.max(az, bz) + 1 + half) / 16);
    for (let rr = r0; rr <= r1; rr++) {
      for (let cc = c0; cc <= c1; cc++) {
        const list = wallGrid.get(`${cc}_${rr}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const w = list[i];
          if (
            segsIntersectProperXZ(ax, az, bx, bz, w.ax, w.az, w.bx, w.bz) ||
            pointToSegDistXZ((ax + bx) * 0.5, (az + bz) * 0.5, w.ax, w.az, w.bx, w.bz) <= 2.5
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };
  for (let r = 0; r < srcN; r++) {
    for (let c = 0; c < srcN; c++) {
      const idx = r * srcN + c;
      const ax = -half + c * heightSpacingM;
      const az = -half + r * heightSpacingM;
      const checkEdge = (nIdx: number, bx: number, bz: number) => {
        const rawJump = Math.abs(rawY[nIdx] - rawY[idx]);
        if (rawJump > 4.0) return;
        const gradedJump = Math.abs(gradedY[nIdx] - gradedY[idx]);
        if (gradedJump > 4.0) {
          if (!hasWallCrossing(ax, az, bx, bz)) {
            counts.i9Violations++;
            pushViol('I9', (ax + bx) * 0.5, Math.max(gradedY[idx], gradedY[nIdx]), (az + bz) * 0.5, gradedJump);
          }
        }
      };
      if (c + 1 < srcN) checkEdge(idx + 1, ax + heightSpacingM, az);
      if (r + 1 < srcN) checkEdge(idx + srcN, ax, az + heightSpacingM);
    }
  }

  // --- I10: Muros válidos (<= 0.5 m de borde exterior, >= 8 m, no cruza superficie, sin remates en borde) ---
  const wallPolys = bundle.retainingWallPolylines ?? [];
  const footprintGrid = new SpatialTriGrid(tileSizeM, 16);
  for (let i = 0; i < roadTris.length; i++) footprintGrid.insert(roadTris[i]);
  for (let i = 0; i < juncTris.length; i++) footprintGrid.insert(juncTris[i]);
  for (let i = 0; i < swTris.length; i++) footprintGrid.insert(swTris[i]);

  for (let i = 0; i < wallPolys.length; i++) {
    const wp = wallPolys[i];
    counts.i10WallsTotal++;
    let wallFailed = false;
    if (!wp.closed && wp.lengthM < 8.0) {
      counts.i10ShortWalls++;
      wallFailed = true;
      pushViol('I10', wp.xs[0], wp.yTops[0], wp.zs[0], wp.lengthM);
    }
    for (let v = 0; v < wp.xs.length; v++) {
      const wx = wp.xs[v];
      const wz = wp.zs[v];
      const wy = wp.yTops[v];
      // Check inside any surface interior (crossing a surface)
      const bucket = footprintGrid.getAt(wx, wz);
      let insideSurf = false;
      if (bucket) {
        for (let k = 0; k < bucket.length; k++) {
          if (pointInTriStrictXZ(wx, wz, bucket[k], 0.25)) {
            insideSurf = true;
            break;
          }
        }
      }
      if (insideSurf) {
        counts.i10CrossingWalls++;
        wallFailed = true;
        pushViol('I10', wx, wy, wz, -1);
        break;
      }
      // Check distance <= 0.5 m from footprint outer edge (sampled every ~4th vertex for speed)
      if (v % 4 === 0 && !footprintGrid.hasAnyNear(wx, wz, 0.55)) {
        counts.i10FarWalls++;
        wallFailed = true;
        pushViol('I10', wx, wy, wz, 1.0);
        break;
      }
    }
    if (wallFailed) counts.i10Violations++;
  }
  for (let i = 0; i < wallSegs.length; i++) {
    const s = wallSegs[i];
    if (s.isWingWall) {
      const atBorder =
        Math.abs(s.ax) >= half - 1.0 ||
        Math.abs(s.az) >= half - 1.0 ||
        Math.abs(s.bx) >= half - 1.0 ||
        Math.abs(s.bz) >= half - 1.0;
      if (atBorder) {
        counts.i10BorderWings++;
        counts.i10Violations++;
        pushViol('I10', (s.ax + s.bx) * 0.5, s.yTop, (s.az + s.bz) * 0.5, 2.0);
      }
    }
  }

  // --- I11: Agua coherente (pendiente <= 2%, nunca dibujada sobre una calzada) ---
  if (bundle.water) {
    const { positions: p, normals: n } = bundle.water;
    for (let i = 0; i < p.length; i += 9) {
      const nx = (n[i] + n[i + 3] + n[i + 6]) / 3;
      const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
      const nz = (n[i + 2] + n[i + 5] + n[i + 8]) / 3;
      const ax = p[i];
      const ay = p[i + 1];
      const az = p[i + 2];
      const bx = p[i + 3];
      const by = p[i + 4];
      const bz = p[i + 5];
      const cx = p[i + 6];
      const cy = p[i + 7];
      const cz = p[i + 8];
      const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
      if (area < 0.01) continue;
      counts.i11WaterTrisTotal++;
      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      const slope = ny > 1e-4 ? Math.hypot(nx, nz) / ny : 99;
      if (slope > 0.02 + 1e-4) {
        counts.i11SteepWaterTris++;
        counts.i11Violations++;
        pushViol('I11', mx, my, mz, slope, { ax, ay, az, bx, by, bz, cx, cy, cz, area, layer: 4, triIdx: i / 9 });
      }
      const roadBelow = roadAndJuncGrid.sampleClosestY(mx, mz, my, 1.5);
      if (roadBelow !== null && my > roadBelow - 0.05) {
        counts.i11WaterOverRoad++;
        counts.i11Violations++;
        pushViol('I11', mx, my, mz, my - roadBelow, { ax, ay, az, bx, by, bz, cx, cy, cz, area, layer: 4, triIdx: i / 9 });
      }
    }
  }

  // --- I12: Edificios fuera de las vías (huella final en geometría renderizada vs calzada/cruce) ---
  counts.i12TotalBuildings = tile.buildings.length;
  if (bundle.diagnostics) {
    counts.i12BridgeBuildings = bundle.diagnostics.bridgeBuildingCount;
  }
  // Measure directly from rendered building wall bottoms (base quads sitting < 5.5 m above road)
  const violBldgSet = new Set<number>();
  if (bundle.walls) {
    const p = bundle.walls.positions;
    for (let i = 0; i < p.length; i += 9) {
      const y0 = p[i + 1];
      const y1 = p[i + 4];
      const y2 = p[i + 7];
      const minY = Math.min(y0, y1, y2);
      const maxY = Math.max(y0, y1, y2);
      if (maxY - minY < 0.2) continue;
      // Check midpoint at bottom of wall triangle
      const ax = p[i];
      const az = p[i + 2];
      const bx = p[i + 3];
      const bz = p[i + 5];
      const cx = p[i + 6];
      const cz = p[i + 8];
      const mx = (ax + bx + cx) / 3;
      const mz = (az + bz + cz) / 3;
      const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, mx, mz);
      // Only check walls reaching down near ground level (bridge-buildings start >= 5.5 m above road)
      if (minY > terrY + 5.0) continue;
      const bucket = roadAndJuncGrid.getAt(mx, mz);
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const rt = bucket[k];
        if (!pointInTriStrictXZ(mx, mz, rt, 0.1)) continue;
        const ry = evalTriYIfInside(rt, mx, mz, 0.01);
        if (ry !== null && minY < ry + 5.5) {
          const segLen = Math.max(
            Math.hypot(bx - ax, bz - az),
            Math.hypot(cx - bx, cz - bz),
            Math.hypot(ax - cx, az - cz)
          );
          counts.i12OverlapAreaM2 += segLen * 0.25;
          pushViol('I12', mx, minY, mz, ry + 5.5 - minY);
          break;
        }
      }
    }
  }
  // Count distinct OSM buildings whose original footprint sits over a road for diagnostic comparison
  for (let b = 0; b < tile.buildings.length; b++) {
    const bldg = tile.buildings[b];
    if (bldg.polyDm.length < 6) continue;
    const area = polyAreaM2FromDm(bldg.polyDm);
    if (area < 4) continue;
    const n = bldg.polyDm.length >> 1;
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < n; i++) {
      cx += bldg.polyDm[i * 2] * 0.1;
      cz += bldg.polyDm[i * 2 + 1] * 0.1;
    }
    cx /= n;
    cz /= n;
    // Check if rendered walls actually exist inside this building over a road
    if (roadAndJuncGrid.sampleTopY(cx, cz, 0.0) !== null && bundle.walls) {
      let hasLowWall = false;
      const p = bundle.walls.positions;
      for (let i = 0; i < p.length; i += 9) {
        const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
        const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
        if (Math.abs(mx - cx) > 25 || Math.abs(mz - cz) > 25) continue;
        if (pointInPolyXZ(mx, mz, bldg.polyDm)) {
          const minY = Math.min(p[i + 1], p[i + 4], p[i + 7]);
          const ry = roadAndJuncGrid.sampleTopY(mx, mz, 0.05);
          if (ry !== null && minY < ry + 5.5) {
            hasLowWall = true;
            break;
          }
        }
      }
      if (hasLowWall) violBldgSet.add(b);
    }
  }
  counts.i12ViolatingBuildings = violBldgSet.size;

  // --- I13: Senderos peatonales (clase 5: sin marcas, al ras del terreno <= 5 cm, sin muros) ---
  const class5OsmIds = new Set<number>();
  for (let r = 0; r < tile.renderRoads.length; r++) {
    const road = tile.renderRoads[r];
    if (road.roadClass !== 5) continue;
    class5OsmIds.add(road.osmId);
    const pts = road.ptsDm;
    const nPts = pts.length >> 1;
    for (let i = 0; i < nPts - 1; i++) {
      const mx = (pts[i * 2] + pts[(i + 1) * 2]) * 0.05;
      const mz = (pts[i * 2 + 1] + pts[(i + 1) * 2 + 1]) * 0.05;
      if (Math.abs(mx) > half - 0.5 || Math.abs(mz) > half - 0.5) continue;
      const bucket = roadGrid.getAt(mx, mz);
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        if (pointInTriStrictXZ(mx, mz, bucket[k], 0.1)) {
          const fy = evalTriYIfInside(bucket[k], mx, mz, 0.02);
          if (fy !== null) {
            const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, mx, mz);
            if (Math.abs(fy - terrY) < 0.15) {
              // Footpath should be in bundle.footpaths, not bundle.roads
              counts.i13Class5InRoads++;
              counts.i13Violations++;
              pushViol('I13', mx, fy, mz, 1.0, bucket[k]);
              break;
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < footTris.length; i++) {
    const t = footTris[i];
    const verts: Array<[number, number, number]> = [
      [t.ax, t.ay, t.az],
      [t.bx, t.by, t.bz],
      [t.cx, t.cy, t.cz],
    ];
    for (let v = 0; v < 3; v++) {
      const [vx, vy, vz] = verts[v];
      if (Math.abs(vx) > half + 0.05 || Math.abs(vz) > half + 0.05) continue;
      const terrY = sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, vx, vz);
      const delta = Math.abs(vy - terrY);
      if (delta > 0.05 + 1e-4) {
        counts.i13FootpathHeightViol++;
        counts.i13Violations++;
        pushViol('I13', vx, vy, vz, delta, t);
        break;
      }
    }
  }
  for (let i = 0; i < wallPolys.length; i++) {
    const wp = wallPolys[i];
    if (
      wp.sourceRoadOsmIds.length > 0 &&
      wp.sourceRoadOsmIds.every((id) => class5OsmIds.has(id))
    ) {
      counts.i13Class5Walls++;
      counts.i13Violations++;
      pushViol('I13', wp.xs[0], wp.yTops[0], wp.zs[0], wp.lengthM);
    }
  }

  // --- I14: Geometría válida (sin NaN, sin tris degenerados < 0.01 m², normales arriba, sin autointersección) ---
  const scanNonIndexed = (
    geom: RawNonIndexedGeometryData | null | undefined,
    isWalkableSurface: boolean
  ) => {
    if (!geom) return;
    const { positions: p, normals: n } = geom;
    for (let i = 0; i < p.length; i += 9) {
      let hasNan = false;
      for (let k = 0; k < 9; k++) {
        if (!Number.isFinite(p[i + k]) || !Number.isFinite(n[i + k])) {
          hasNan = true;
          break;
        }
      }
      if (hasNan) {
        counts.i14NanCount++;
        counts.i14Violations++;
        continue;
      }
      if (!isWalkableSurface) continue;
      const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
      const ax = p[i];
      const ay = p[i + 1];
      const az = p[i + 2];
      const bx = p[i + 3];
      const by = p[i + 4];
      const bz = p[i + 5];
      const cx = p[i + 6];
      const cy = p[i + 7];
      const cz = p[i + 8];
      const areaXZ = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      // Ignore vertical skirt/curb/railing triangles when checking upward top-surface normals & area
      if (ny > 0.3) {
        if (areaXZ < 0.01) {
          counts.i14DegenerateTris++;
          counts.i14Violations++;
          pushViol('I14', mx, my, mz, areaXZ);
        }
      } else if (ny < -0.3 && areaXZ >= 0.01) {
        // Note: underside of bridge deck intentionally faces down; skip only clearly horizontal undersides in bridges
        if (geom !== bundle.bridges) {
          counts.i14DownwardNormals++;
          counts.i14Violations++;
          pushViol('I14', mx, my, mz, ny);
        }
      }
    }
  };
  scanNonIndexed(bundle.roads, true);
  scanNonIndexed(bundle.intersections, true);
  scanNonIndexed(bundle.sidewalks, true);
  scanNonIndexed(bundle.bridges, true);
  scanNonIndexed(bundle.footpaths, true);
  scanNonIndexed(bundle.roadMarkings, false);
  scanNonIndexed(bundle.tunnelPortals, false);
  scanNonIndexed(bundle.retainingWalls, false);
  scanNonIndexed(bundle.water, false);
  scanNonIndexed(bundle.walls, false);
  scanNonIndexed(bundle.roofs, false);

  const scanIndexed = (geom: RawIndexedGeometryData) => {
    const { positions: p, normals: n } = geom;
    for (let i = 0; i < p.length; i++) {
      if (!Number.isFinite(p[i]) || !Number.isFinite(n[i])) {
        counts.i14NanCount++;
        counts.i14Violations++;
        break;
      }
    }
  };
  scanIndexed(bundle.terrain);

  if (bundle.junctions) {
    for (let i = 0; i < bundle.junctions.length; i++) {
      const j = bundle.junctions[i];
      if (!j.ownedByTile) continue;
      if (checkPolySelfIntersection(j.polyX, j.polyZ)) {
        counts.i14SelfIntersectingJunctions++;
        counts.i14Violations++;
        pushViol('I14', j.centerX, j.surfaceY, j.centerZ, 0);
      }
    }
  }

  // --- I15: Cobertura (longitud dibujada vehicular / longitud OSM vehicular) ---
  for (let r = 0; r < tile.renderRoads.length; r++) {
    const road = tile.renderRoads[r];
    if (road.roadClass > MAX_VEHICULAR_ROAD_CLASS || road.tunnel) continue;
    const pts = road.ptsDm;
    const nPts = pts.length >> 1;
    for (let i = 0; i < nPts - 1; i++) {
      const ax = pts[i * 2] * 0.1;
      const az = pts[i * 2 + 1] * 0.1;
      const bx = pts[(i + 1) * 2] * 0.1;
      const bz = pts[(i + 1) * 2 + 1] * 0.1;
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.05) continue;
      const steps = Math.max(1, Math.ceil(segLen / 2.0));
      const stepLen = segLen / steps;
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        if (Math.abs(x) > half || Math.abs(z) > half) continue;
        counts.i15OsmLengthM += stepLen;
        if (drivableGrid.hasAnyNear(x, z, 0.5)) {
          counts.i15DrawnLengthM += stepLen;
        } else {
          pushViol('I15', x, sampleTerrainSafe(rawY, gradedY, srcN, tileSizeM, heightSpacingM, x, z), z, stepLen);
        }
      }
    }
  }

  // --- I16: DTM urbano (reducción de rugosidad en ventanas de 50 m con edificios) ---
  const dsmHeightsI16 = opts.dsmGrid ? opts.dsmGrid.heightsY : rawY;
  const dtmHeightsI16 = opts.dtmGrid ? opts.dtmGrid.heightsY : (grid.isDtm ? rawY : null);
  const winCells = Math.max(2, Math.round(50 / heightSpacingM));
  for (let r0 = 0; r0 + winCells <= srcN; r0 += winCells) {
    for (let c0 = 0; c0 + winCells <= srcN; c0 += winCells) {
      const wx = -half + (c0 + winCells * 0.5) * heightSpacingM;
      const wz = -half + (r0 + winCells * 0.5) * heightSpacingM;
      // Only consider urban windows (at least 2 buildings within 40 m of window center)
      let bCount = 0;
      for (let b = 0; b < tile.buildings.length; b++) {
        const poly = tile.buildings[b].polyDm;
        if (poly.length < 6) continue;
        const bx = poly[0] * 0.1;
        const bz = poly[1] * 0.1;
        if (Math.abs(bx - wx) <= 30 && Math.abs(bz - wz) <= 30) {
          bCount++;
          if (bCount >= 2) break;
        }
      }
      if (bCount < 2) continue;
      let sum = 0;
      let cnt = 0;
      for (let r = r0; r < r0 + winCells; r++) {
        for (let c = c0; c < c0 + winCells; c++) {
          sum += dsmHeightsI16[r * srcN + c];
          cnt++;
        }
      }
      const mean = sum / cnt;
      let varSum = 0;
      for (let r = r0; r < r0 + winCells; r++) {
        for (let c = c0; c < c0 + winCells; c++) {
          const d = dsmHeightsI16[r * srcN + c] - mean;
          varSum += d * d;
        }
      }
      const std = Math.sqrt(varSum / cnt);
      // Only count relatively flat urban windows (std <= 5 m so mountain cliffs don't dominate)
      if (std <= 5.0) {
        counts.i16UrbanWindowCount++;
        counts.i16DsmStdDevSum += std;
        if (dtmHeightsI16 && dtmHeightsI16.length === rawY.length) {
          let dtmSum = 0;
          for (let r = r0; r < r0 + winCells; r++) {
            for (let c = c0; c < c0 + winCells; c++) {
              dtmSum += dtmHeightsI16[r * srcN + c];
            }
          }
          const dtmMean = dtmSum / cnt;
          let dtmVar = 0;
          for (let r = r0; r < r0 + winCells; r++) {
            for (let c = c0; c < c0 + winCells; c++) {
              const d = dtmHeightsI16[r * srcN + c] - dtmMean;
              dtmVar += d * d;
            }
          }
          counts.i16DtmWindowCount++;
          counts.i16DtmStdDevSum += Math.sqrt(dtmVar / cnt);
        }
      }
    }
  }

  return {
    tileKey: tile.id,
    counts,
    violations,
    ...(i2BridgeWorst ? { i2BridgeWorst } : {}),
  };
}

function sampleExactTopAt(
  layer: RawNonIndexedGeometryData | null | undefined,
  qx: number,
  qz: number,
  eps = 0.02
): number | null {
  if (!layer) return null;
  const { positions: pos, normals: norm } = layer;
  let bestY: number | null = null;
  for (let i = 0; i < pos.length; i += 9) {
    const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
    if (ny < 0.7) continue;
    const ax = pos[i];
    const ay = pos[i + 1];
    const az = pos[i + 2];
    const bx = pos[i + 3];
    const by = pos[i + 4];
    const bz = pos[i + 5];
    const cx = pos[i + 6];
    const cy = pos[i + 7];
    const cz = pos[i + 8];
    const minX = Math.min(ax, bx, cx) - eps;
    const maxX = Math.max(ax, bx, cx) + eps;
    if (qx < minX || qx > maxX) continue;
    const minZ = Math.min(az, bz, cz) - eps;
    const maxZ = Math.max(az, bz, cz) + eps;
    if (qz < minZ || qz > maxZ) continue;
    const v0x = bx - ax;
    const v0z = bz - az;
    const v1x = cx - ax;
    const v1z = cz - az;
    const denom = v0x * v1z - v1x * v0z;
    if (Math.abs(denom) < 1e-6) continue;
    const v2x = qx - ax;
    const v2z = qz - az;
    const wB = (v2x * v1z - v1x * v2z) / denom;
    const wC = (v0x * v2z - v2x * v0z) / denom;
    const wA = 1 - wB - wC;
    if (wA >= -0.02 && wB >= -0.02 && wC >= -0.02) {
      const y = wA * ay + wB * by + wC * cy;
      if (bestY === null || y > bestY) bestY = y;
    }
  }
  return bestY;
}

/**
 * Audits I1 (border surface continuity) across a shared edge between two adjacent tiles.
 * Compares roads, intersections, sidewalks, and bridges at 0.01 m inside the seam.
 */
export function auditBorderPair(
  tileAKey: string,
  bundleA: TileNearGeometryBundle,
  tileBKey: string,
  bundleB: TileNearGeometryBundle,
  dir: 'east' | 'south',
  tileSizeM: number
): BorderAuditResult {
  const half = tileSizeM * 0.5;
  const seamPos = half - 0.01;
  const seamNeg = -half + 0.01;

  const byLayer: BorderAuditResult['byLayer'] = {
    roads: { checked: 0, gt1cm: 0, maxM: 0 },
    intersections: { checked: 0, gt1cm: 0, maxM: 0 },
    sidewalks: { checked: 0, gt1cm: 0, maxM: 0 },
    bridges: { checked: 0, gt1cm: 0, maxM: 0 },
  };
  const violationsA: AuditViolationMarker[] = [];
  const violationsB: AuditViolationMarker[] = [];
  let pointsChecked = 0;
  let violGt1cm = 0;
  let violGt2cm = 0;
  let violGt5cm = 0;
  let maxDiffM = 0;

  const layerNames: ReadonlyArray<'roads' | 'intersections' | 'sidewalks' | 'bridges'> = [
    'roads',
    'intersections',
    'sidewalks',
    'bridges',
  ];

  const getLayer = (b: TileNearGeometryBundle, name: typeof layerNames[number]) => b[name] ?? null;

  for (const name of layerNames) {
    const lA = getLayer(bundleA, name);
    const lB = getLayer(bundleB, name);
    if (!lA && !lB) continue;

    // Collect crossing along-seam coordinates every 0.5 m quantized
    const alongCoords = new Set<number>();
    const collectFrom = (layer: RawNonIndexedGeometryData | null, nearBorder: number) => {
      if (!layer) return;
      const { positions: pos, normals: norm } = layer;
      for (let i = 0; i < pos.length; i += 9) {
        const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
        if (ny < 0.7) continue;
        const pts: Array<[number, number]> = [
          [pos[i], pos[i + 2]],
          [pos[i + 3], pos[i + 5]],
          [pos[i + 6], pos[i + 8]],
        ];
        let minP = Infinity;
        let maxP = -Infinity;
        let minAl = Infinity;
        let maxAl = -Infinity;
        for (let k = 0; k < 3; k++) {
          const perp = dir === 'east' ? pts[k][0] : pts[k][1];
          const along = dir === 'east' ? pts[k][1] : pts[k][0];
          if (perp < minP) minP = perp;
          if (perp > maxP) maxP = perp;
          if (along < minAl) minAl = along;
          if (along > maxAl) maxAl = along;
        }
        if (nearBorder < minP - 0.1 || nearBorder > maxP + 0.1) continue;
        const a0 = Math.max(-half + 0.25, Math.floor(minAl));
        const a1 = Math.min(half - 0.25, Math.ceil(maxAl));
        for (let c = a0; c <= a1; c += 2) {
          alongCoords.add(Math.round(c * 2) / 2);
        }
      }
    };
    collectFrom(lA, seamPos);
    collectFrom(lB, seamNeg);

    const ls = byLayer[name];
    for (const al of alongCoords) {
      const qAx = dir === 'east' ? seamPos : al;
      const qAz = dir === 'east' ? al : seamPos;
      const qBx = dir === 'east' ? seamNeg : al;
      const qBz = dir === 'east' ? al : seamNeg;

      // For roads/intersections, compare against combined (roads ∪ intersections) on the neighbor
      // because a road can transition cleanly into an intersection owned by the neighbor tile.
      let yA: number | null;
      let yB: number | null;
      if (name === 'roads' || name === 'intersections') {
        yA = sampleExactTopAt(lA, qAx, qAz, 0.02);
        if (yA === null) continue;
        yB =
          sampleExactTopAt(bundleB.roads, qBx, qBz, 0.02) ??
          sampleExactTopAt(bundleB.intersections, qBx, qBz, 0.02);
      } else {
        yA = sampleExactTopAt(lA, qAx, qAz, 0.02);
        yB = sampleExactTopAt(lB, qBx, qBz, 0.02);
      }
      if (yA === null || yB === null) continue;

      const diff = Math.abs(yA - yB);
      pointsChecked++;
      ls.checked++;
      if (diff > maxDiffM) maxDiffM = diff;
      if (diff > ls.maxM) ls.maxM = diff;
      if (diff > 0.05) violGt5cm++;
      if (diff > 0.02) violGt2cm++;
      if (diff > 0.01) {
        violGt1cm++;
        ls.gt1cm++;
        violationsA.push({ invariant: 'I1', x: qAx, y: yA, z: qAz, value: diff });
        violationsB.push({ invariant: 'I1', x: qBx, y: yB, z: qBz, value: diff });
      }
    }
  }

  return {
    tileA: tileAKey,
    tileB: tileBKey,
    dir,
    pointsChecked,
    violGt1cm,
    violGt2cm,
    violGt5cm,
    maxDiffM,
    byLayer,
    violationsA,
    violationsB,
  };
}

export interface InvariantOverlayData {
  /** Colored triangle soup (non-indexed XYZ) lifted slightly above surface. */
  positions: Float32Array;
  /** Per-vertex RGB (0..1) colors matching INVARIANT_COLORS. */
  colors: Float32Array;
  /** Violation count per invariant for legend display. */
  countsByInvariant: Partial<Record<InvariantId, number>>;
}

/**
 * Builds a non-indexed colored overlay BufferGeometry source highlighting every violated
 * piece/location on the current tile without mutating any real mesh or material.
 */
export function buildInvariantOverlayData(result: TileAuditResult): InvariantOverlayData {
  const posArr: number[] = [];
  const colArr: number[] = [];
  const countsByInvariant: Partial<Record<InvariantId, number>> = {};

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    r: number,
    g: number,
    b: number
  ) => {
    posArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    colArr.push(r, g, b, r, g, b, r, g, b);
  };

  for (let i = 0; i < result.violations.length; i++) {
    const v = result.violations[i];
    countsByInvariant[v.invariant] = (countsByInvariant[v.invariant] ?? 0) + 1;
    const [r, g, b] = INVARIANT_COLORS[v.invariant];
    if (v.tri) {
      const lift = 0.16;
      pushTri(
        v.tri[0],
        v.tri[1] + lift,
        v.tri[2],
        v.tri[3],
        v.tri[4] + lift,
        v.tri[5],
        v.tri[6],
        v.tri[7] + lift,
        v.tri[8],
        r,
        g,
        b
      );
    } else {
      // Draw a crisp floating diamond marker (4 triangles) at (x, y + 0.35, z)
      const rad = 1.4;
      const y = v.y + 0.35;
      pushTri(v.x, y + 1.8, v.z, v.x + rad, y, v.z, v.x, y, v.z + rad, r, g, b);
      pushTri(v.x, y + 1.8, v.z, v.x, y, v.z + rad, v.x - rad, y, v.z, r, g, b);
      pushTri(v.x, y + 1.8, v.z, v.x - rad, y, v.z, v.x, y, v.z - rad, r, g, b);
      pushTri(v.x, y + 1.8, v.z, v.x, y, v.z - rad, v.x + rad, y, v.z, r, g, b);
    }
  }

  return {
    positions: new Float32Array(posArr),
    colors: new Float32Array(colArr),
    countsByInvariant,
  };
}
