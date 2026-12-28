import ClipperLib from 'clipper-lib';
import { clipperDifferencePolyTree } from './clipperWasm';
import type { RawNonIndexedGeometryData } from '../aburraGeometry';
import type { CorridorMedianQuad } from '../roadCorridors';

/** Integer coordinate scale (centimeters) for deterministic, robust clipping. */
const GREEN_CLIP_SCALE = 100;

/** Minimum upward normal component for a rendered triangle to act as a clipping obstacle. */
const GREEN_OBSTACLE_MIN_NY = 0.65;

/** Default spatial hash cell size (m) for fast obstacle triangle lookup. */
const GREEN_GRID_CELL_M = 8.0;

/** Vertical band tolerances (m) separating green layers from roads/bridges/trenches. */
export const GREEN_GROUND_BELOW_TOL_M = 0.9;
export const GREEN_GROUND_ABOVE_TOL_M = 1.5;
export const GREEN_BRIDGE_BELOW_TOL_M = 1.2;
export const GREEN_BRIDGE_ABOVE_TOL_M = 1.5;
export const GREEN_TRENCH_VOID_ABOVE_M = 12.0;
export const GREEN_TRENCH_VOID_BELOW_M = 0.5;

/** Small outward pad (m) around obstacle triangles to eliminate sliver z-fighting on curbs/deck seams. */
const GREEN_OBSTACLE_SLIVER_AREA_M2 = 0.005;

export interface Pt2XZ {
  x: number;
  z: number;
}

export interface ClippedPoly2D {
  outer: Pt2XZ[];
  holes: Pt2XZ[][];
}

export interface GreenClipObstacleTri {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  cx: number;
  cz: number;
  ay: number;
  by: number;
  cy: number;
  det: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
  midY: number;
  isBridge: boolean;
  isDepressed: boolean;
}

export interface DepressedTrenchZoneSeg {
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  halfW: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface GreenClipObstacleIndex {
  tris: GreenClipObstacleTri[];
  cells: Map<number, number[]>;
  cellSizeM: number;
  depressedSegs: DepressedTrenchZoneSeg[];
  depCells: Map<number, number[]>;
}

export interface GreenClipLayerInput {
  geom: RawNonIndexedGeometryData | null | undefined;
  isBridge: boolean;
  isDepressed?: boolean;
}

function cellKey(cx: number, cz: number): number {
  return (cx + 16384) * 32768 + (cz + 16384);
}

let greenTriStampArr = new Int32Array(4096);
let greenTriStampToken = 0;
let greenDepStampArr = new Int32Array(512);
let greenDepStampToken = 0;

function nextTriStamp(neededLen: number): Int32Array {
  if (neededLen > greenTriStampArr.length) {
    let cap = greenTriStampArr.length;
    while (cap < neededLen) cap *= 2;
    greenTriStampArr = new Int32Array(cap);
    greenTriStampToken = 1;
    return greenTriStampArr;
  }
  greenTriStampToken++;
  if (greenTriStampToken >= 0x7fffffff) {
    greenTriStampArr.fill(0);
    greenTriStampToken = 1;
  }
  return greenTriStampArr;
}

function nextDepStamp(neededLen: number): Int32Array {
  if (neededLen > greenDepStampArr.length) {
    let cap = greenDepStampArr.length;
    while (cap < neededLen) cap *= 2;
    greenDepStampArr = new Int32Array(cap);
    greenDepStampToken = 1;
    return greenDepStampArr;
  }
  greenDepStampToken++;
  if (greenDepStampToken >= 0x7fffffff) {
    greenDepStampArr.fill(0);
    greenDepStampToken = 1;
  }
  return greenDepStampArr;
}

/**
 * Exact 2D separating-axis check between two triangles with a small safety pad (m)
 * so cm rounding inside ClipperLib never misses a real overlap while diagonal AABB
 * false hits skip ClipperLib entirely.
 */
function triAxisSeparated(
  nx: number, nz: number,
  p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number,
  q0x: number, q0z: number, q1x: number, q1z: number, q2x: number, q2z: number,
  padSq: number
): boolean {
  const nLenSq = nx * nx + nz * nz;
  if (nLenSq < 1e-16) return false;
  const pa = p0x * nx + p0z * nz;
  const pb = p1x * nx + p1z * nz;
  const pc = p2x * nx + p2z * nz;
  const pMin = pa < pb ? (pa < pc ? pa : pc) : (pb < pc ? pb : pc);
  const pMax = pa > pb ? (pa > pc ? pa : pc) : (pb > pc ? pb : pc);
  const qa = q0x * nx + q0z * nz;
  const qb = q1x * nx + q1z * nz;
  const qc = q2x * nx + q2z * nz;
  const qMin = qa < qb ? (qa < qc ? qa : qc) : (qb < qc ? qb : qc);
  const qMax = qa > qb ? (qa > qc ? qa : qc) : (qb > qc ? qb : qc);
  if (pMax < qMin) {
    const gap = qMin - pMax;
    return gap * gap > padSq * nLenSq;
  }
  if (qMax < pMin) {
    const gap = pMin - qMax;
    return gap * gap > padSq * nLenSq;
  }
  return false;
}

function tri2DOverlapsTri2D(
  a0x: number, a0z: number, a1x: number, a1z: number, a2x: number, a2z: number,
  b0x: number, b0z: number, b1x: number, b1z: number, b2x: number, b2z: number,
  padM = 0.02
): boolean {
  const padSq = padM * padM;
  if (triAxisSeparated(-(a1z - a0z), a1x - a0x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  if (triAxisSeparated(-(a2z - a1z), a2x - a1x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  if (triAxisSeparated(-(a0z - a2z), a0x - a2x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  if (triAxisSeparated(-(b1z - b0z), b1x - b0x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  if (triAxisSeparated(-(b2z - b1z), b2x - b1x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  if (triAxisSeparated(-(b0z - b2z), b0x - b2x, a0x, a0z, a1x, a1z, a2x, a2z, b0x, b0z, b1x, b1z, b2x, b2z, padSq)) return false;
  return true;
}

/**
 * Builds a spatial hash index of final rendered upward triangles (roads, intersections,
 * bridges, sidewalks) plus optional open-cut depressed trench segments so green polygons
 * and corridor grass medians are clipped strictly within matching vertical Y bands.
 */
export function buildGreenClipObstacleIndex(
  layers: ReadonlyArray<GreenClipLayerInput>,
  depressedSegs?: ReadonlyArray<{ ax: number; az: number; ay: number; bx: number; bz: number; by: number; halfW: number }> | null,
  cellSizeM = GREEN_GRID_CELL_M
): GreenClipObstacleIndex {
  const tris: GreenClipObstacleTri[] = [];
  const cells = new Map<number, number[]>();
  const invCell = 1 / cellSizeM;

  for (let li = 0; li < layers.length; li++) {
    const { geom, isBridge, isDepressed = false } = layers[li];
    if (!geom) continue;
    const pos = geom.positions;
    const norm = geom.normals;
    const len = pos.length;

    for (let i = 0; i < len; i += 9) {
      if (norm) {
        const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
        if (ny < GREEN_OBSTACLE_MIN_NY) continue;
      }
      const ax = pos[i];
      const ay = pos[i + 1];
      const az = pos[i + 2];
      const bx = pos[i + 3];
      const by = pos[i + 4];
      const bz = pos[i + 5];
      const cx = pos[i + 6];
      const cy = pos[i + 7];
      const cz = pos[i + 8];
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(det) < 2e-4) continue;

      const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
      const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
      const minY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      const maxY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);

      const idx = tris.length;
      tris.push({
        ax, az, bx, bz, cx, cz,
        ay, by, cy,
        det,
        minX, maxX, minZ, maxZ,
        minY, maxY,
        midY: (ay + by + cy) / 3,
        isBridge,
        isDepressed,
      });

      const x0 = Math.floor(minX * invCell);
      const x1 = Math.floor(maxX * invCell);
      const z0 = Math.floor(minZ * invCell);
      const z1 = Math.floor(maxZ * invCell);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = cellKey(gx, gz);
          let arr = cells.get(k);
          if (!arr) {
            arr = [];
            cells.set(k, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  const dSegs: DepressedTrenchZoneSeg[] = [];
  const depCells = new Map<number, number[]>();
  if (depressedSegs) {
    for (let i = 0; i < depressedSegs.length; i++) {
      const s = depressedSegs[i];
      const pad = s.halfW + 0.15;
      const minX = Math.min(s.ax, s.bx) - pad;
      const maxX = Math.max(s.ax, s.bx) + pad;
      const minZ = Math.min(s.az, s.bz) - pad;
      const maxZ = Math.max(s.az, s.bz) + pad;
      const idx = dSegs.length;
      dSegs.push({
        ax: s.ax, az: s.az, ay: s.ay,
        bx: s.bx, bz: s.bz, by: s.by,
        halfW: s.halfW,
        minX, maxX, minZ, maxZ,
      });
      const x0 = Math.floor(minX * invCell);
      const x1 = Math.floor(maxX * invCell);
      const z0 = Math.floor(minZ * invCell);
      const z1 = Math.floor(maxZ * invCell);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = cellKey(gx, gz);
          let arr = depCells.get(k);
          if (!arr) {
            arr = [];
            depCells.set(k, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  return { tris, cells, cellSizeM, depressedSegs: dSegs, depCells };
}

function toClipperPath(pts: ReadonlyArray<Pt2XZ>): ClipperLib.IntPoint[] {
  const path = new Array<ClipperLib.IntPoint>(pts.length);
  for (let i = 0; i < pts.length; i++) {
    path[i] = {
      X: Math.round(pts[i].x * GREEN_CLIP_SCALE),
      Y: Math.round(pts[i].z * GREEN_CLIP_SCALE),
    };
  }
  return path;
}

function ensureCCW(path: ClipperLib.IntPoint[]): ClipperLib.IntPoint[] {
  if (ClipperLib.Clipper.Area(path) < 0) path.reverse();
  return path;
}

function triToClipperPath(t: GreenClipObstacleTri): ClipperLib.IntPoint[] {
  const path: ClipperLib.IntPoint[] = [
    { X: Math.round(t.ax * GREEN_CLIP_SCALE), Y: Math.round(t.az * GREEN_CLIP_SCALE) },
    { X: Math.round(t.bx * GREEN_CLIP_SCALE), Y: Math.round(t.bz * GREEN_CLIP_SCALE) },
    { X: Math.round(t.cx * GREEN_CLIP_SCALE), Y: Math.round(t.cz * GREEN_CLIP_SCALE) },
  ];
  return ensureCCW(path);
}

function segRectToClipperPath(s: DepressedTrenchZoneSeg, padM = 0.05): ClipperLib.IntPoint[] | null {
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len < 0.05) return null;
  const nx = (-dz / len) * (s.halfW + padM);
  const nz = (dx / len) * (s.halfW + padM);
  const ex = (dx / len) * padM;
  const ez = (dz / len) * padM;
  const pts: Pt2XZ[] = [
    { x: s.ax - ex + nx, z: s.az - ez + nz },
    { x: s.bx + ex + nx, z: s.bz + ez + nz },
    { x: s.bx + ex - nx, z: s.bz + ez - nz },
    { x: s.ax - ex - nx, z: s.az - ez - nz },
  ];
  return ensureCCW(toClipperPath(pts));
}

const scratchSubjTri: ClipperLib.IntPoint[] = [
  { X: 0, Y: 0 },
  { X: 0, Y: 0 },
  { X: 0, Y: 0 },
];
const scratchSubjQuad: ClipperLib.IntPoint[] = [
  { X: 0, Y: 0 },
  { X: 0, Y: 0 },
  { X: 0, Y: 0 },
  { X: 0, Y: 0 },
];

function diffAndConvertPolys(
  subj: ClipperLib.IntPoint[],
  clipPaths: ClipperLib.IntPoint[][]
): ClippedPoly2D[] {
  const scaleInv = 1 / GREEN_CLIP_SCALE;
  const minAreaScaled = GREEN_OBSTACLE_SLIVER_AREA_M2 * GREEN_CLIP_SCALE * GREEN_CLIP_SCALE;
  const nested = clipperDifferencePolyTree([subj], clipPaths, minAreaScaled, minAreaScaled);
  const out: ClippedPoly2D[] = new Array(nested.length);
  for (let i = 0; i < nested.length; i++) {
    const np = nested[i];
    const outer = new Array<Pt2XZ>(np.outer.length);
    for (let k = 0; k < np.outer.length; k++) {
      outer[k] = { x: np.outer[k].X * scaleInv, z: np.outer[k].Y * scaleInv };
    }
    const holes: Pt2XZ[][] = new Array(np.holes.length);
    for (let h = 0; h < np.holes.length; h++) {
      const hr = np.holes[h];
      const hOut = new Array<Pt2XZ>(hr.length);
      for (let k = 0; k < hr.length; k++) {
        hOut[k] = { x: hr[k].X * scaleInv, z: hr[k].Y * scaleInv };
      }
      holes[h] = hOut;
    }
    out[i] = { outer, holes };
  }
  return out;
}

function evalTriYAt(t: GreenClipObstacleTri, x: number, z: number): number {
  const invDet = 1 / t.det;
  const w0 = ((t.bz - t.cz) * (x - t.cx) + (t.cx - t.bx) * (z - t.cz)) * invDet;
  const w1 = ((t.cz - t.az) * (x - t.cx) + (t.ax - t.cx) * (z - t.cz)) * invDet;
  const w2 = 1 - w0 - w1;
  return w0 * t.ay + w1 * t.by + w2 * t.cy;
}

/**
 * Computes whether a green triangle/quad height range overlaps an obstacle triangle's
 * vertical band. Keeps parks/grass cleanly passing underneath high viaducts (> 1.2 m below
 * deck) and keeps upper embankments cleanly above deep tunnels/trenches when supported.
 */
export function isWithinGreenClipBand(
  greenMinY: number,
  greenMaxY: number,
  obsMinY: number,
  obsMaxY: number,
  isBridge: boolean
): boolean {
  const belowTol = isBridge ? GREEN_BRIDGE_BELOW_TOL_M : GREEN_GROUND_BELOW_TOL_M;
  const aboveTol = isBridge ? GREEN_BRIDGE_ABOVE_TOL_M : GREEN_GROUND_ABOVE_TOL_M;
  return greenMaxY >= obsMinY - belowTol && greenMinY <= obsMaxY + aboveTol;
}

/**
 * Fast zero-allocation check for whether any obstacle triangle or (optionally) depressed
 * trench corridor intersects the given XZ AABB and vertical Y band. Used to skip fine
 * subdivision and Clipper calls on open park/forest triangles far from roads and trenches.
 */
export function hasGreenClipObstacleInAABB(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  minY: number,
  maxY: number,
  index: GreenClipObstacleIndex,
  options?: { clipTrenchVoid?: boolean }
): boolean {
  const triCount = index.tris.length;
  const checkDep = Boolean(options?.clipTrenchVoid && index.depressedSegs.length > 0);
  if (triCount === 0 && !checkDep) return false;

  const invCell = 1 / index.cellSizeM;
  const gx0 = Math.floor(minX * invCell);
  const gx1 = Math.floor(maxX * invCell);
  const gz0 = Math.floor(minZ * invCell);
  const gz1 = Math.floor(maxZ * invCell);

  if (triCount > 0) {
    const stamps = nextTriStamp(triCount);
    const token = greenTriStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.cells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const ti = bucket[bi];
          if (stamps[ti] === token) continue;
          stamps[ti] = token;
          const t = index.tris[ti];
          if (t.maxX < minX || t.minX > maxX || t.maxZ < minZ || t.minZ > maxZ) continue;
          if (!isWithinGreenClipBand(minY, maxY, t.minY, t.maxY, t.isBridge)) continue;
          return true;
        }
      }
    }
  }

  if (checkDep) {
    const depStamps = nextDepStamp(index.depressedSegs.length);
    const depToken = greenDepStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.depCells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const si = bucket[bi];
          if (depStamps[si] === depToken) continue;
          depStamps[si] = depToken;
          const s = index.depressedSegs[si];
          if (s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          const depMinY = s.ay < s.by ? s.ay : s.by;
          const depMaxY = s.ay > s.by ? s.ay : s.by;
          if (maxY >= depMinY - GREEN_TRENCH_VOID_BELOW_M && minY <= depMaxY + GREEN_TRENCH_VOID_ABOVE_M) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

/**
 * Clips a single green triangle (in XZ with vertex heights ay/by/cy) against overlapping
 * road/intersection/bridge/sidewalk triangles in the matching vertical Y band, and optionally
 * against open-cut depressed trench corridors.
 *
 * Returns `null` if the triangle is completely untouched (fast path, zero allocation),
 * `[]` if completely removed, or the exact difference polygons otherwise.
 */
export function clipGreenTriangleByBand(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  index: GreenClipObstacleIndex,
  options?: { clipTrenchVoid?: boolean }
): ClippedPoly2D[] | null {
  const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
  const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
  const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
  const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
  const minY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
  const maxY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
  const triCount = index.tris.length;
  const depCount = index.depressedSegs.length;
  if (triCount === 0 && (!options?.clipTrenchVoid || depCount === 0)) return null;

  const invCell = 1 / index.cellSizeM;
  const gx0 = Math.floor(minX * invCell);
  const gx1 = Math.floor(maxX * invCell);
  const gz0 = Math.floor(minZ * invCell);
  const gz1 = Math.floor(maxZ * invCell);
  const triMidY = (ay + by + cy) / 3;

  let clipPaths: ClipperLib.IntPoint[][] | null = null;
  if (triCount > 0) {
    const stamps = nextTriStamp(triCount);
    const token = greenTriStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.cells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const ti = bucket[bi];
          if (stamps[ti] === token) continue;
          stamps[ti] = token;
          const t = index.tris[ti];
          if (t.maxX < minX || t.minX > maxX || t.maxZ < minZ || t.minZ > maxZ) continue;
          if (!isWithinGreenClipBand(minY, maxY, t.minY, t.maxY, t.isBridge)) continue;
          // Refine vertical check at overlap centroid using obstacle plane height
          const ox = (minX > t.minX ? minX : t.minX) * 0.5 + (maxX < t.maxX ? maxX : t.maxX) * 0.5;
          const oz = (minZ > t.minZ ? minZ : t.minZ) * 0.5 + (maxZ < t.maxZ ? maxZ : t.maxZ) * 0.5;
          const obsY = evalTriYAt(t, ox, oz);
          if (!isWithinGreenClipBand(minY < triMidY ? minY : triMidY, maxY > triMidY ? maxY : triMidY, t.minY < obsY ? t.minY : obsY, t.maxY > obsY ? t.maxY : obsY, t.isBridge)) {
            continue;
          }
          if (!tri2DOverlapsTri2D(ax, az, bx, bz, cx, cz, t.ax, t.az, t.bx, t.bz, t.cx, t.cz)) {
            continue;
          }
          if (!clipPaths) clipPaths = [];
          clipPaths.push(triToClipperPath(t));
        }
      }
    }
  }

  if (options?.clipTrenchVoid && depCount > 0) {
    const depStamps = nextDepStamp(depCount);
    const depToken = greenDepStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.depCells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const si = bucket[bi];
          if (depStamps[si] === depToken) continue;
          depStamps[si] = depToken;
          const s = index.depressedSegs[si];
          if (s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          const depMinY = s.ay < s.by ? s.ay : s.by;
          const depMaxY = s.ay > s.by ? s.ay : s.by;
          if (triMidY >= depMinY - GREEN_TRENCH_VOID_BELOW_M && triMidY <= depMaxY + GREEN_TRENCH_VOID_ABOVE_M) {
            const p = segRectToClipperPath(s);
            if (p) {
              if (!clipPaths) clipPaths = [];
              clipPaths.push(p);
            }
          }
        }
      }
    }
  }

  if (!clipPaths || clipPaths.length === 0) return null;

  scratchSubjTri[0].X = Math.round(ax * GREEN_CLIP_SCALE); scratchSubjTri[0].Y = Math.round(az * GREEN_CLIP_SCALE);
  scratchSubjTri[1].X = Math.round(bx * GREEN_CLIP_SCALE); scratchSubjTri[1].Y = Math.round(bz * GREEN_CLIP_SCALE);
  scratchSubjTri[2].X = Math.round(cx * GREEN_CLIP_SCALE); scratchSubjTri[2].Y = Math.round(cz * GREEN_CLIP_SCALE);
  const subjArea =
    (scratchSubjTri[1].X - scratchSubjTri[0].X) * (scratchSubjTri[2].Y - scratchSubjTri[0].Y) -
    (scratchSubjTri[1].Y - scratchSubjTri[0].Y) * (scratchSubjTri[2].X - scratchSubjTri[0].X);
  if (Math.abs(subjArea) * 0.5 < GREEN_OBSTACLE_SLIVER_AREA_M2 * GREEN_CLIP_SCALE * GREEN_CLIP_SCALE) {
    return [];
  }
  if (subjArea < 0) {
    const tx = scratchSubjTri[1].X, ty = scratchSubjTri[1].Y;
    scratchSubjTri[1].X = scratchSubjTri[2].X; scratchSubjTri[1].Y = scratchSubjTri[2].Y;
    scratchSubjTri[2].X = tx; scratchSubjTri[2].Y = ty;
  }

  return diffAndConvertPolys(scratchSubjTri, clipPaths);
}

/**
 * Clips a corridor grass median quad against final rendered roads, intersections, bridges,
 * sidewalks (matching vertical Y band) and open depressed trench corridors (preventing
 * pre-bridge median quads from hovering over trench roads or cutting across bridge decks).
 *
 * Returns `null` if untouched (fast path), `[]` if completely removed, or clipped polygons.
 */
export function clipCorridorGrassMedianQuad(
  q: CorridorMedianQuad,
  index: GreenClipObstacleIndex
): ClippedPoly2D[] | null {
  const minX = Math.min(q.x0, q.x1, q.x2, q.x3);
  const maxX = Math.max(q.x0, q.x1, q.x2, q.x3);
  const minZ = Math.min(q.z0, q.z1, q.z2, q.z3);
  const maxZ = Math.max(q.z0, q.z1, q.z2, q.z3);
  const minY = Math.min(q.y0, q.y1, q.y2, q.y3);
  const maxY = Math.max(q.y0, q.y1, q.y2, q.y3);
  const midY = (q.y0 + q.y1 + q.y2 + q.y3) * 0.25;
  const triCount = index.tris.length;
  const depCount = index.depressedSegs.length;
  if (triCount === 0 && depCount === 0) return null;

  const invCell = 1 / index.cellSizeM;
  const gx0 = Math.floor(minX * invCell);
  const gx1 = Math.floor(maxX * invCell);
  const gz0 = Math.floor(minZ * invCell);
  const gz1 = Math.floor(maxZ * invCell);

  let clipPaths: ClipperLib.IntPoint[][] | null = null;
  if (triCount > 0) {
    const stamps = nextTriStamp(triCount);
    const token = greenTriStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.cells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const ti = bucket[bi];
          if (stamps[ti] === token) continue;
          stamps[ti] = token;
          const t = index.tris[ti];
          if (t.maxX < minX || t.minX > maxX || t.maxZ < minZ || t.minZ > maxZ) continue;
          const belowTol = t.isBridge ? GREEN_BRIDGE_BELOW_TOL_M : 0.65;
          const aboveTol = t.isBridge ? GREEN_BRIDGE_ABOVE_TOL_M : GREEN_GROUND_ABOVE_TOL_M;
          if (maxY < t.minY - belowTol || minY > t.maxY + aboveTol) continue;
          if (
            !tri2DOverlapsTri2D(q.x0, q.z0, q.x1, q.z1, q.x2, q.z2, t.ax, t.az, t.bx, t.bz, t.cx, t.cz) &&
            !tri2DOverlapsTri2D(q.x0, q.z0, q.x2, q.z2, q.x3, q.z3, t.ax, t.az, t.bx, t.bz, t.cx, t.cz)
          ) {
            continue;
          }
          if (!clipPaths) clipPaths = [];
          clipPaths.push(triToClipperPath(t));
        }
      }
    }
  }

  if (depCount > 0) {
    const depStamps = nextDepStamp(depCount);
    const depToken = greenDepStampToken;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.depCells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const si = bucket[bi];
          if (depStamps[si] === depToken) continue;
          depStamps[si] = depToken;
          const s = index.depressedSegs[si];
          if (s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          const depMinY = s.ay < s.by ? s.ay : s.by;
          const depMaxY = s.ay > s.by ? s.ay : s.by;
          if (midY >= depMinY - GREEN_TRENCH_VOID_BELOW_M && midY <= depMaxY + GREEN_TRENCH_VOID_ABOVE_M) {
            const p = segRectToClipperPath(s);
            if (p) {
              if (!clipPaths) clipPaths = [];
              clipPaths.push(p);
            }
          }
        }
      }
    }
  }

  if (!clipPaths || clipPaths.length === 0) return null;

  scratchSubjQuad[0].X = Math.round(q.x0 * GREEN_CLIP_SCALE); scratchSubjQuad[0].Y = Math.round(q.z0 * GREEN_CLIP_SCALE);
  scratchSubjQuad[1].X = Math.round(q.x1 * GREEN_CLIP_SCALE); scratchSubjQuad[1].Y = Math.round(q.z1 * GREEN_CLIP_SCALE);
  scratchSubjQuad[2].X = Math.round(q.x2 * GREEN_CLIP_SCALE); scratchSubjQuad[2].Y = Math.round(q.z2 * GREEN_CLIP_SCALE);
  scratchSubjQuad[3].X = Math.round(q.x3 * GREEN_CLIP_SCALE); scratchSubjQuad[3].Y = Math.round(q.z3 * GREEN_CLIP_SCALE);
  ensureCCW(scratchSubjQuad);
  if (Math.abs(ClipperLib.Clipper.Area(scratchSubjQuad)) < GREEN_OBSTACLE_SLIVER_AREA_M2 * GREEN_CLIP_SCALE * GREEN_CLIP_SCALE) {
    return [];
  }

  return diffAndConvertPolys(scratchSubjQuad, clipPaths);
}
