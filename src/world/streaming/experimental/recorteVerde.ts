import ClipperLib from 'clipper-lib';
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
  const len = Math.hypot(dx, dz);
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

function extractClippedPolys(tree: ClipperLib.PolyTree): ClippedPoly2D[] {
  const out: ClippedPoly2D[] = [];
  const scaleInv = 1 / GREEN_CLIP_SCALE;
  const scaleArea = GREEN_CLIP_SCALE * GREEN_CLIP_SCALE;
  const minAreaScaled = GREEN_OBSTACLE_SLIVER_AREA_M2 * scaleArea;

  const visitOuter = (node: ClipperLib.PolyNode) => {
    const contour = node.Contour();
    if (contour.length >= 3 && Math.abs(ClipperLib.Clipper.Area(contour)) >= minAreaScaled) {
      const outer = contour.map((p) => ({ x: p.X * scaleInv, z: p.Y * scaleInv }));
      const holes: Pt2XZ[][] = [];
      const kids = node.Childs();
      for (let i = 0; i < kids.length; i++) {
        const holeNode = kids[i];
        const hc = holeNode.Contour();
        if (hc.length >= 3 && Math.abs(ClipperLib.Clipper.Area(hc)) >= minAreaScaled) {
          holes.push(hc.map((p) => ({ x: p.X * scaleInv, z: p.Y * scaleInv })));
        }
        const grandKids = holeNode.Childs();
        for (let j = 0; j < grandKids.length; j++) {
          visitOuter(grandKids[j]);
        }
      }
      out.push({ outer, holes });
    }
  };

  const roots = tree.Childs();
  for (let i = 0; i < roots.length; i++) {
    visitOuter(roots[i]);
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
  const invCell = 1 / index.cellSizeM;
  const gx0 = Math.floor(minX * invCell);
  const gx1 = Math.floor(maxX * invCell);
  const gz0 = Math.floor(minZ * invCell);
  const gz1 = Math.floor(maxZ * invCell);

  const clipPaths: ClipperLib.IntPoint[][] = [];
  const seen = new Set<number>();

  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gz = gz0; gz <= gz1; gz++) {
      const bucket = index.cells.get(cellKey(gx, gz));
      if (!bucket) continue;
      for (let bi = 0; bi < bucket.length; bi++) {
        const ti = bucket[bi];
        if (seen.has(ti)) continue;
        seen.add(ti);
        const t = index.tris[ti];
        if (t.maxX < minX || t.minX > maxX || t.maxZ < minZ || t.minZ > maxZ) continue;
        if (!isWithinGreenClipBand(minY, maxY, t.minY, t.maxY, t.isBridge)) continue;
        // Refine vertical check at overlap centroid using obstacle plane height
        const ox = Math.max(minX, t.minX) * 0.5 + Math.min(maxX, t.maxX) * 0.5;
        const oz = Math.max(minZ, t.minZ) * 0.5 + Math.min(maxZ, t.maxZ) * 0.5;
        const obsY = evalTriYAt(t, ox, oz);
        const triMidY = (ay + by + cy) / 3;
        if (!isWithinGreenClipBand(Math.min(minY, triMidY), Math.max(maxY, triMidY), Math.min(t.minY, obsY), Math.max(t.maxY, obsY), t.isBridge)) {
          continue;
        }
        clipPaths.push(triToClipperPath(t));
      }
    }
  }

  if (options?.clipTrenchVoid && index.depressedSegs.length > 0) {
    const seenDep = new Set<number>();
    const midY = (ay + by + cy) / 3;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.depCells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const si = bucket[bi];
          if (seenDep.has(si)) continue;
          seenDep.add(si);
          const s = index.depressedSegs[si];
          if (s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          const depMinY = Math.min(s.ay, s.by);
          const depMaxY = Math.max(s.ay, s.by);
          if (midY >= depMinY - GREEN_TRENCH_VOID_BELOW_M && midY <= depMaxY + GREEN_TRENCH_VOID_ABOVE_M) {
            const p = segRectToClipperPath(s);
            if (p) clipPaths.push(p);
          }
        }
      }
    }
  }

  if (clipPaths.length === 0) return null;

  const subj = ensureCCW(toClipperPath([
    { x: ax, z: az },
    { x: bx, z: bz },
    { x: cx, z: cz },
  ]));
  if (Math.abs(ClipperLib.Clipper.Area(subj)) < GREEN_OBSTACLE_SLIVER_AREA_M2 * GREEN_CLIP_SCALE * GREEN_CLIP_SCALE) {
    return [];
  }

  const c = new ClipperLib.Clipper();
  c.AddPath(subj, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(
    ClipperLib.ClipType.ctDifference,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return extractClippedPolys(tree);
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
  const invCell = 1 / index.cellSizeM;
  const gx0 = Math.floor(minX * invCell);
  const gx1 = Math.floor(maxX * invCell);
  const gz0 = Math.floor(minZ * invCell);
  const gz1 = Math.floor(maxZ * invCell);

  const clipPaths: ClipperLib.IntPoint[][] = [];
  const seen = new Set<number>();

  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gz = gz0; gz <= gz1; gz++) {
      const bucket = index.cells.get(cellKey(gx, gz));
      if (!bucket) continue;
      for (let bi = 0; bi < bucket.length; bi++) {
        const ti = bucket[bi];
        if (seen.has(ti)) continue;
        seen.add(ti);
        const t = index.tris[ti];
        if (t.maxX < minX || t.minX > maxX || t.maxZ < minZ || t.minZ > maxZ) continue;
        const belowTol = t.isBridge ? GREEN_BRIDGE_BELOW_TOL_M : 0.65;
        const aboveTol = t.isBridge ? GREEN_BRIDGE_ABOVE_TOL_M : GREEN_GROUND_ABOVE_TOL_M;
        if (maxY < t.minY - belowTol || minY > t.maxY + aboveTol) continue;
        clipPaths.push(triToClipperPath(t));
      }
    }
  }

  if (index.depressedSegs.length > 0) {
    const seenDep = new Set<number>();
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const bucket = index.depCells.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const si = bucket[bi];
          if (seenDep.has(si)) continue;
          seenDep.add(si);
          const s = index.depressedSegs[si];
          if (s.maxX < minX || s.minX > maxX || s.maxZ < minZ || s.minZ > maxZ) continue;
          const depMinY = Math.min(s.ay, s.by);
          const depMaxY = Math.max(s.ay, s.by);
          if (midY >= depMinY - GREEN_TRENCH_VOID_BELOW_M && midY <= depMaxY + GREEN_TRENCH_VOID_ABOVE_M) {
            const p = segRectToClipperPath(s);
            if (p) clipPaths.push(p);
          }
        }
      }
    }
  }

  if (clipPaths.length === 0) return null;

  const subj = ensureCCW(toClipperPath([
    { x: q.x0, z: q.z0 },
    { x: q.x1, z: q.z1 },
    { x: q.x2, z: q.z2 },
    { x: q.x3, z: q.z3 },
  ]));
  if (Math.abs(ClipperLib.Clipper.Area(subj)) < GREEN_OBSTACLE_SLIVER_AREA_M2 * GREEN_CLIP_SCALE * GREEN_CLIP_SCALE) {
    return [];
  }

  const c = new ClipperLib.Clipper();
  c.AddPath(subj, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(
    ClipperLib.ClipType.ctDifference,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return extractClippedPolys(tree);
}
