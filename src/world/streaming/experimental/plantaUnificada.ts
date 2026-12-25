import ClipperLib from 'clipper-lib';
import type { ComputedJunction } from '../roadJunctions';
import type { RenderRoad, TileData } from '../types';

/** Integer coordinate scale: 1000 = 1 mm precision (fits safely in 32-bit signed ints for ±2,000 km). */
export const PLANTA_SCALE = 1000;
/** Default world-space neighbor margin (meters) so border edges match identically between adjacent tiles. */
export const PLANTA_DEFAULT_MARGIN_M = 40;
/** Minimum road half-width fallback in millimeters (1.5 m -> 3.0 m total width). */
const MIN_HALF_WIDTH_MM = 1500;
/** Quantization grid for shared-endpoint detection in millimeters (10 cm). */
const ENDPOINT_BUCKET_MM = 100;
/** Max miter extension multiplier to prevent spikes on sharp corners. */
const MAX_MITER_MULT = 1.4;
/** Number of segments for circular corner/cap disks (12 gives ~3.4% max chord sag and low vertex count). */
const CAP_DISK_SEGMENTS = 12;
/** Skip tiny degenerate polygons below this area (mm² = 1 cm²). */
const MIN_POLY_AREA_MM2 = 100;

export type PlantaLayerKind = 'suelo' | 'puente' | 'tunel';
export type PlantaLayerKey = string;

interface IntPt {
  X: number;
  Y: number;
}

export interface PlantaRingMm {
  /** Interleaved world-space integer millimeter coords [x0, z0, x1, z1, ...]. */
  ptsMm: Int32Array;
}

export interface PlantaPolygonMm {
  outer: PlantaRingMm;
  holes: PlantaRingMm[];
  /** Exact polygon area in square meters (outer minus holes). */
  areaM2: number;
}

export interface PlantaLayerResult {
  key: PlantaLayerKey;
  kind: PlantaLayerKind;
  /** 0 for suelo, positive 1..N for bridge levels, negative -1..-N for tunnels. */
  level: number;
  polygons: PlantaPolygonMm[];
  totalAreaM2: number;
  /** Interleaved tile-local line segments [x0, z0, x1, z1, ...] in meters. */
  outlineSegmentsLocalM: Float32Array;
  sourceRoadCount: number;
  sourceJunctionCount: number;
}

export interface PlantaUnificadaResult {
  tileKey: string;
  tileCenterX: number;
  tileCenterZ: number;
  tileSizeM: number;
  boundsMm: { minX: number; minZ: number; maxX: number; maxZ: number };
  layers: PlantaLayerResult[];
  computeMs: number;
}

export interface PlantaUnificadaLayerDebug {
  key: PlantaLayerKey;
  kind: PlantaLayerKind;
  level: number;
  /** Interleaved tile-local 3D line segments [x0, y0, z0, x1, y1, z1, ...] in meters. */
  lines: Float32Array;
  areaM2: number;
  polygonCount: number;
  holeCount: number;
}

export interface PlantaUnificadaDebugData {
  layers: PlantaUnificadaLayerDebug[];
  computeMs: number;
}

export interface PlantaRoadSource {
  centerX: number;
  centerZ: number;
  renderRoads: ReadonlyArray<RenderRoad>;
}

export interface BuildPlantaUnificadaInput {
  tile: Pick<TileData, 'id' | 'ix' | 'iz' | 'centerX' | 'centerZ' | 'renderRoads'>;
  tileSizeM: number;
  neighborTiles?:
    | Partial<
        Record<
          'north' | 'south' | 'west' | 'east' | 'nw' | 'ne' | 'sw' | 'se',
          Pick<TileData, 'centerX' | 'centerZ' | 'renderRoads'> | null | undefined
        >
      >
    | ReadonlyArray<PlantaRoadSource | null | undefined>
    | null;
  /** Optional precomputed junctions (in `tile`'s local coordinates). */
  junctions?: ReadonlyArray<ComputedJunction> | null;
  /** Optional neighbor junction sets paired with their source tile world center. */
  extraJunctionSources?: ReadonlyArray<{
    centerX: number;
    centerZ: number;
    junctions: ReadonlyArray<ComputedJunction>;
  }> | null;
  /** Override world margin around tile border in meters (default 40 m). */
  marginM?: number;
  /** Override tile-local roads list (e.g. preprocessed experimental roads). */
  overrideSelfRoads?: ReadonlyArray<RenderRoad> | null;
}

interface WorldRoadPoly {
  layerKey: PlantaLayerKey;
  kind: PlantaLayerKind;
  level: number;
  halfWidthMm: number;
  /** Flat world integer mm coords [x0, z0, x1, z1, ...]. */
  ptsMm: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface LayerMeta {
  key: PlantaLayerKey;
  kind: PlantaLayerKind;
  level: number;
  roads: WorldRoadPoly[];
  junctionPaths: IntPt[][];
}

export function toIntMm(meters: number): number {
  return Math.round(meters * PLANTA_SCALE);
}

export function fromIntMm(mm: number): number {
  return mm / PLANTA_SCALE;
}

function defaultWidthForRoadClass(roadClass: number): number {
  switch (roadClass) {
    case 0:
      return 12.0;
    case 1:
      return 9.0;
    case 2:
      return 7.0;
    case 3:
      return 6.0;
    case 4:
      return 4.5;
    default:
      return 4.5;
  }
}

export function classifyRoadLayer(road: Pick<RenderRoad, 'bridge' | 'tunnel' | 'layer'>): {
  key: PlantaLayerKey;
  kind: PlantaLayerKind;
  level: number;
} {
  if (road.tunnel) {
    const lvl = road.layer < 0 ? Math.round(road.layer) : -1;
    return {
      key: lvl === -1 ? 'tunel' : `tunel:${lvl}`,
      kind: 'tunel',
      level: lvl,
    };
  }
  if (road.bridge) {
    const lvl = road.layer >= 1 ? Math.round(road.layer) : 1;
    return {
      key: `puente:${lvl}`,
      kind: 'puente',
      level: lvl,
    };
  }
  return { key: 'suelo', kind: 'suelo', level: 0 };
}

function layerSortOrder(a: { kind: PlantaLayerKind; level: number }, b: { kind: PlantaLayerKind; level: number }): number {
  const rank = (k: PlantaLayerKind): number => (k === 'tunel' ? 0 : k === 'suelo' ? 1 : 2);
  const ra = rank(a.kind);
  const rb = rank(b.kind);
  if (ra !== rb) return ra - rb;
  return a.level - b.level;
}

function signedArea2Mm(path: ReadonlyArray<IntPt>): number {
  const n = path.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    sum += a.X * b.Y - b.X * a.Y;
  }
  return sum;
}

function ensurePositivePath(path: IntPt[]): IntPt[] | null {
  if (path.length < 3) return null;
  const area2 = signedArea2Mm(path);
  if (Math.abs(area2) < MIN_POLY_AREA_MM2 * 2) return null;
  if (area2 < 0) path.reverse();
  return path;
}

function makeDiskPath(cx: number, cz: number, radiusMm: number): IntPt[] {
  const pts: IntPt[] = new Array(CAP_DISK_SEGMENTS);
  for (let i = 0; i < CAP_DISK_SEGMENTS; i++) {
    const ang = (i * Math.PI * 2) / CAP_DISK_SEGMENTS;
    pts[i] = {
      X: Math.round(cx + Math.cos(ang) * radiusMm),
      Y: Math.round(cz + Math.sin(ang) * radiusMm),
    };
  }
  if (signedArea2Mm(pts) < 0) pts.reverse();
  return pts;
}

function endpointBucketKey(xMm: number, zMm: number): string {
  return `${Math.round(xMm / ENDPOINT_BUCKET_MM)}_${Math.round(zMm / ENDPOINT_BUCKET_MM)}`;
}

function roadDedupKey(ptsMm: number[], halfWidthMm: number, layerKey: string): string {
  const n = ptsMm.length;
  if (n < 4) return '';
  const fx = ptsMm[0];
  const fz = ptsMm[1];
  const lx = ptsMm[n - 2];
  const lz = ptsMm[n - 1];
  const forward = fx < lx || (fx === lx && fz <= lz);
  let key = `${layerKey}|${halfWidthMm}|${n >> 1}`;
  if (forward) {
    for (let i = 0; i < n; i += 2) {
      key += `|${ptsMm[i]},${ptsMm[i + 1]}`;
    }
  } else {
    for (let i = n - 2; i >= 0; i -= 2) {
      key += `|${ptsMm[i]},${ptsMm[i + 1]}`;
    }
  }
  return key;
}

function emitRibbonSubchain(
  xs: number[],
  zs: number[],
  startIdx: number,
  endIdx: number,
  hw: number,
  out: IntPt[][]
): void {
  const count = endIdx - startIdx + 1;
  if (count < 2) return;

  const segN = count - 1;
  const nxArr = new Float64Array(segN);
  const nzArr = new Float64Array(segN);
  for (let s = 0; s < segN; s++) {
    const i = startIdx + s;
    const dx = xs[i + 1] - xs[i];
    const dz = zs[i + 1] - zs[i];
    const len = Math.hypot(dx, dz) || 1;
    nxArr[s] = -dz / len;
    nzArr[s] = dx / len;
  }

  const left: IntPt[] = new Array(count);
  const right: IntPt[] = new Array(count);

  left[0] = {
    X: Math.round(xs[startIdx] + nxArr[0] * hw),
    Y: Math.round(zs[startIdx] + nzArr[0] * hw),
  };
  right[0] = {
    X: Math.round(xs[startIdx] - nxArr[0] * hw),
    Y: Math.round(zs[startIdx] - nzArr[0] * hw),
  };

  for (let k = 1; k < segN; k++) {
    const i = startIdx + k;
    const n0x = nxArr[k - 1];
    const n0z = nzArr[k - 1];
    const n1x = nxArr[k];
    const n1z = nzArr[k];
    const dot = Math.max(-1, Math.min(1, n0x * n1x + n0z * n1z));
    const bx = n0x + n1x;
    const bz = n0z + n1z;
    const bLen = Math.hypot(bx, bz);
    if (bLen > 1e-5) {
      const halfCos = Math.sqrt(Math.max(0.05, (1 + dot) * 0.5));
      const miterLen = Math.min(hw * MAX_MITER_MULT, hw / halfCos);
      const mx = (bx / bLen) * miterLen;
      const mz = (bz / bLen) * miterLen;
      left[k] = { X: Math.round(xs[i] + mx), Y: Math.round(zs[i] + mz) };
      right[k] = { X: Math.round(xs[i] - mx), Y: Math.round(zs[i] - mz) };
    } else {
      left[k] = { X: Math.round(xs[i] + n1x * hw), Y: Math.round(zs[i] + n1z * hw) };
      right[k] = { X: Math.round(xs[i] - n1x * hw), Y: Math.round(zs[i] - n1z * hw) };
    }
  }

  const lastS = segN - 1;
  left[segN] = {
    X: Math.round(xs[endIdx] + nxArr[lastS] * hw),
    Y: Math.round(zs[endIdx] + nzArr[lastS] * hw),
  };
  right[segN] = {
    X: Math.round(xs[endIdx] - nxArr[lastS] * hw),
    Y: Math.round(zs[endIdx] - nzArr[lastS] * hw),
  };

  const ring: IntPt[] = new Array(count * 2);
  for (let k = 0; k < count; k++) ring[k] = left[k];
  for (let k = 0; k < count; k++) ring[count + k] = right[count - 1 - k];

  const area2 = signedArea2Mm(ring);
  if (area2 > MIN_POLY_AREA_MM2 * 2) {
    out.push(ring);
    return;
  }
  if (Math.abs(area2) > MIN_POLY_AREA_MM2 * 2 && count === 2) {
    ring.reverse();
    out.push(ring);
    return;
  }
  for (let s = 0; s < segN; s++) {
    const i = startIdx + s;
    const ox = nxArr[s] * hw;
    const oz = nzArr[s] * hw;
    const quad: IntPt[] = [
      { X: Math.round(xs[i] + ox), Y: Math.round(zs[i] + oz) },
      { X: Math.round(xs[i + 1] + ox), Y: Math.round(zs[i + 1] + oz) },
      { X: Math.round(xs[i + 1] - ox), Y: Math.round(zs[i + 1] - oz) },
      { X: Math.round(xs[i] - ox), Y: Math.round(zs[i] - oz) },
    ];
    const pos = ensurePositivePath(quad);
    if (pos) out.push(pos);
  }
}

function buildRoadStrokePaths(roads: ReadonlyArray<WorldRoadPoly>): IntPt[][] {
  const out: IntPt[][] = [];
  if (roads.length === 0) return out;

  interface EndRef {
    dx: number;
    dz: number;
    hw: number;
    x: number;
    z: number;
  }
  const endBuckets = new Map<string, EndRef[]>();
  const registerEnd = (x: number, z: number, nx: number, nz: number, hw: number): void => {
    const dx = nx - x;
    const dz = nz - z;
    const len = Math.hypot(dx, dz);
    if (len < 1) return;
    const key = endpointBucketKey(x, z);
    let list = endBuckets.get(key);
    if (!list) {
      list = [];
      endBuckets.set(key, list);
    }
    list.push({ dx: dx / len, dz: dz / len, hw, x, z });
  };

  for (let rIdx = 0; rIdx < roads.length; rIdx++) {
    const road = roads[rIdx];
    const pts = road.ptsMm;
    const nVerts = pts.length >> 1;
    if (nVerts < 2) continue;
    const hw = road.halfWidthMm;

    const xs: number[] = [pts[0]];
    const zs: number[] = [pts[1]];
    const txArr: number[] = [];
    const tzArr: number[] = [];
    const lenArr: number[] = [];

    for (let i = 1; i < nVerts; i++) {
      const cx = pts[i * 2];
      const cz = pts[i * 2 + 1];
      const px = xs[xs.length - 1];
      const pz = zs[zs.length - 1];
      const dx = cx - px;
      const dz = cz - pz;
      const len = Math.hypot(dx, dz);
      if (len < 2) continue;
      xs.push(cx);
      zs.push(cz);
      txArr.push(dx / len);
      tzArr.push(dz / len);
      lenArr.push(len);
    }

    const segCount = txArr.length;
    if (segCount === 0) continue;

    registerEnd(xs[0], zs[0], xs[1], zs[1], hw);
    registerEnd(xs[segCount], zs[segCount], xs[segCount - 1], zs[segCount - 1], hw);

    let chainStart = 0;
    for (let s = 1; s < segCount; s++) {
      const dot = txArr[s - 1] * txArr[s] + tzArr[s - 1] * tzArr[s];
      const minSegLen = Math.min(lenArr[s - 1], lenArr[s]);
      if (dot < 0.25 || (dot < 0.65 && minSegLen < hw * 0.9)) {
        emitRibbonSubchain(xs, zs, chainStart, s, hw, out);
        out.push(makeDiskPath(xs[s], zs[s], hw));
        chainStart = s;
      }
    }
    emitRibbonSubchain(xs, zs, chainStart, segCount, hw, out);
  }

  endBuckets.forEach((refs) => {
    if (refs.length < 2) return;
    if (refs.length === 2) {
      const a = refs[0];
      const b = refs[1];
      const dot = a.dx * b.dx + a.dz * b.dz;
      if (dot < -0.985 && Math.abs(a.hw - b.hw) <= 10) return;
    }
    let maxHw = 0;
    let sumX = 0;
    let sumZ = 0;
    for (let i = 0; i < refs.length; i++) {
      if (refs[i].hw > maxHw) maxHw = refs[i].hw;
      sumX += refs[i].x;
      sumZ += refs[i].z;
    }
    const cx = Math.round(sumX / refs.length);
    const cz = Math.round(sumZ / refs.length);
    out.push(makeDiskPath(cx, cz, maxHw));
  });

  return out;
}

function normalizeNeighborSources(
  neighborTiles: BuildPlantaUnificadaInput['neighborTiles']
): PlantaRoadSource[] {
  if (!neighborTiles) return [];
  const out: PlantaRoadSource[] = [];
  if (Array.isArray(neighborTiles)) {
    for (let i = 0; i < neighborTiles.length; i++) {
      const s = neighborTiles[i];
      if (s && s.renderRoads.length > 0) out.push(s);
    }
    return out;
  }
  const dirMap = neighborTiles as Record<string, PlantaRoadSource | null | undefined>;
  const dirs = ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'];
  for (let i = 0; i < dirs.length; i++) {
    const s = dirMap[dirs[i]];
    if (s && s.renderRoads.length > 0) out.push(s);
  }
  return out;
}

function classifyJunctionLayerFromRoads(
  j: ComputedJunction,
  jCenterX: number,
  jCenterZ: number,
  allRoads: ReadonlyArray<WorldRoadPoly>
): { key: PlantaLayerKey; kind: PlantaLayerKind; level: number } {
  const counts = new Map<PlantaLayerKey, { kind: PlantaLayerKind; level: number; count: number }>();
  const jwxMm = toIntMm(jCenterX + j.centerX);
  const jwzMm = toIntMm(jCenterZ + j.centerZ);
  const searchRadiusMm = 35_000;

  const probes: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < j.legs.length; i++) {
    probes.push({
      x: toIntMm(jCenterX + j.legs[i].originX),
      z: toIntMm(jCenterZ + j.legs[i].originZ),
    });
  }
  if (probes.length === 0) probes.push({ x: jwxMm, z: jwzMm });

  for (let p = 0; p < probes.length; p++) {
    const px = probes[p].x;
    const pz = probes[p].z;
    let bestDistSq = 1_500 * 1_500;
    let bestRoad: WorldRoadPoly | null = null;
    for (let r = 0; r < allRoads.length; r++) {
      const road = allRoads[r];
      if (
        road.maxX < jwxMm - searchRadiusMm ||
        road.minX > jwxMm + searchRadiusMm ||
        road.maxZ < jwzMm - searchRadiusMm ||
        road.minZ > jwzMm + searchRadiusMm
      ) {
        continue;
      }
      const pts = road.ptsMm;
      for (let k = 0; k < pts.length; k += 2) {
        const dx = pts[k] - px;
        const dz = pts[k + 1] - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestRoad = road;
        }
      }
    }
    if (bestRoad) {
      const existing = counts.get(bestRoad.layerKey);
      if (existing) existing.count++;
      else counts.set(bestRoad.layerKey, { kind: bestRoad.kind, level: bestRoad.level, count: 1 });
    }
  }

  if (counts.size === 0) return { key: 'suelo', kind: 'suelo', level: 0 };

  let bestKey: PlantaLayerKey = 'suelo';
  let bestMeta = { kind: 'suelo' as PlantaLayerKind, level: 0, count: -1 };
  counts.forEach((meta, key) => {
    if (meta.count > bestMeta.count) {
      bestKey = key;
      bestMeta = meta;
    }
  });
  return { key: bestKey, kind: bestMeta.kind, level: bestMeta.level };
}

function trimExactCollinear(raw: ReadonlyArray<IntPt>): IntPt[] {
  const dedup: IntPt[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const x = Math.round(p.X);
    const y = Math.round(p.Y);
    if (dedup.length === 0 || dedup[dedup.length - 1].X !== x || dedup[dedup.length - 1].Y !== y) {
      dedup.push({ X: x, Y: y });
    }
  }
  while (
    dedup.length > 1 &&
    dedup[0].X === dedup[dedup.length - 1].X &&
    dedup[0].Y === dedup[dedup.length - 1].Y
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  const out: IntPt[] = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const a = dedup[(i + n - 1) % n];
    const b = dedup[i];
    const c = dedup[(i + 1) % n];
    const cross = (b.X - a.X) * (c.Y - b.Y) - (b.Y - a.Y) * (c.X - b.X);
    if (cross !== 0) out.push(b);
  }
  return out.length >= 3 ? out : [];
}

function pathToInt32Mm(path: ReadonlyArray<IntPt>): Int32Array {
  const arr = new Int32Array(path.length * 2);
  for (let i = 0; i < path.length; i++) {
    arr[i * 2] = path[i].X;
    arr[i * 2 + 1] = path[i].Y;
  }
  return arr;
}

function appendRingSegments(
  ptsMm: Int32Array,
  tileCenterXMm: number,
  tileCenterZMm: number,
  outSegs: number[]
): void {
  const n = ptsMm.length >> 1;
  if (n < 2) return;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    outSegs.push(
      (ptsMm[i * 2] - tileCenterXMm) / PLANTA_SCALE,
      (ptsMm[i * 2 + 1] - tileCenterZMm) / PLANTA_SCALE,
      (ptsMm[j * 2] - tileCenterXMm) / PLANTA_SCALE,
      (ptsMm[j * 2 + 1] - tileCenterZMm) / PLANTA_SCALE
    );
  }
}

function collectPolyNode(
  node: ClipperLib.PolyNode,
  outPolygons: PlantaPolygonMm[],
  tileCenterXMm: number,
  tileCenterZMm: number,
  outlineSegs: number[]
): void {
  const outerRaw = node.Contour();
  const outerClean = outerRaw && outerRaw.length >= 3 ? trimExactCollinear(outerRaw) : [];
  if (outerClean.length >= 3) {
    const outerArea = Math.abs(ClipperLib.Clipper.Area(outerClean));
    if (outerArea >= MIN_POLY_AREA_MM2) {
      const outerArr = pathToInt32Mm(outerClean);
      appendRingSegments(outerArr, tileCenterXMm, tileCenterZMm, outlineSegs);

      let holeAreaSum = 0;
      const holes: PlantaRingMm[] = [];
      const holeNodes = node.Childs();
      for (let c = 0; c < holeNodes.length; c++) {
        const holeNode = holeNodes[c];
        const holeRaw = holeNode.Contour();
        const holeClean = holeRaw && holeRaw.length >= 3 ? trimExactCollinear(holeRaw) : [];
        if (holeClean.length >= 3) {
          const ha = Math.abs(ClipperLib.Clipper.Area(holeClean));
          if (ha >= MIN_POLY_AREA_MM2) {
            holeAreaSum += ha;
            const holeArr = pathToInt32Mm(holeClean);
            holes.push({ ptsMm: holeArr });
            appendRingSegments(holeArr, tileCenterXMm, tileCenterZMm, outlineSegs);
          }
        }
        const islandNodes = holeNode.Childs();
        for (let g = 0; g < islandNodes.length; g++) {
          collectPolyNode(islandNodes[g], outPolygons, tileCenterXMm, tileCenterZMm, outlineSegs);
        }
      }

      const netAreaM2 = Math.max(0, (outerArea - holeAreaSum) / (PLANTA_SCALE * PLANTA_SCALE));
      outPolygons.push({
        outer: { ptsMm: outerArr },
        holes,
        areaM2: netAreaM2,
      });
      return;
    }
  }
  const children = node.Childs();
  for (let c = 0; c < children.length; c++) {
    collectPolyNode(children[c], outPolygons, tileCenterXMm, tileCenterZMm, outlineSegs);
  }
}

/**
 * Computes the exact integer-millimeter unified asphalt footprint per layer for a tile,
 * uniting vehicular roads (and optional junctions) in world coordinates including neighbor
 * strips inside `marginM`, then clipping cleanly to the exact tile rectangle.
 *
 * NOTE (Paso 4, Parte A): Pure read-only analysis output. Does NOT alter existing geometry.
 */
export function buildPlantaUnificadaForTile(input: BuildPlantaUnificadaInput): PlantaUnificadaResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { tile, tileSizeM } = input;
  const marginM = input.marginM ?? PLANTA_DEFAULT_MARGIN_M;
  const halfSizeM = tileSizeM * 0.5;

  const tileCenterXMm = toIntMm(tile.centerX);
  const tileCenterZMm = toIntMm(tile.centerZ);
  const minXMm = toIntMm(tile.centerX - halfSizeM);
  const maxXMm = toIntMm(tile.centerX + halfSizeM);
  const minZMm = toIntMm(tile.centerZ - halfSizeM);
  const maxZMm = toIntMm(tile.centerZ + halfSizeM);

  const marginMm = toIntMm(marginM);
  const expMinX = minXMm - marginMm;
  const expMaxX = maxXMm + marginMm;
  const expMinZ = minZMm - marginMm;
  const expMaxZ = maxZMm + marginMm;

  const selfRoads = input.overrideSelfRoads ?? tile.renderRoads;
  const sources: PlantaRoadSource[] = [
    { centerX: tile.centerX, centerZ: tile.centerZ, renderRoads: selfRoads },
    ...normalizeNeighborSources(input.neighborTiles),
  ];

  const layerMap = new Map<PlantaLayerKey, LayerMeta>();
  const getOrCreateLayer = (key: PlantaLayerKey, kind: PlantaLayerKind, level: number): LayerMeta => {
    let m = layerMap.get(key);
    if (!m) {
      m = { key, kind, level, roads: [], junctionPaths: [] };
      layerMap.set(key, m);
    }
    return m;
  };

  const seenRoads = new Set<string>();
  const allCollectedRoads: WorldRoadPoly[] = [];

  for (let s = 0; s < sources.length; s++) {
    const src = sources[s];
    const roads = src.renderRoads;
    for (let r = 0; r < roads.length; r++) {
      const road = roads[r];
      if (road.roadClass > 4) continue;
      const ptsDm = road.ptsDm;
      if (ptsDm.length < 4) continue;

      const widthM = road.widthM > 0 ? road.widthM : defaultWidthForRoadClass(road.roadClass);
      const halfWidthMm = Math.max(MIN_HALF_WIDTH_MM, Math.round(widthM * 0.5 * PLANTA_SCALE));

      let rMinX = Infinity;
      let rMaxX = -Infinity;
      let rMinZ = Infinity;
      let rMaxZ = -Infinity;
      const ptsMm: number[] = new Array(ptsDm.length);
      for (let k = 0; k < ptsDm.length; k += 2) {
        const wxMm = toIntMm(src.centerX + ptsDm[k] * 0.1);
        const wzMm = toIntMm(src.centerZ + ptsDm[k + 1] * 0.1);
        ptsMm[k] = wxMm;
        ptsMm[k + 1] = wzMm;
        if (wxMm < rMinX) rMinX = wxMm;
        if (wxMm > rMaxX) rMaxX = wxMm;
        if (wzMm < rMinZ) rMinZ = wzMm;
        if (wzMm > rMaxZ) rMaxZ = wzMm;
      }

      if (
        rMaxX + halfWidthMm < expMinX ||
        rMinX - halfWidthMm > expMaxX ||
        rMaxZ + halfWidthMm < expMinZ ||
        rMinZ - halfWidthMm > expMaxZ
      ) {
        continue;
      }

      const layerInfo = classifyRoadLayer(road);
      const dKey = roadDedupKey(ptsMm, halfWidthMm, layerInfo.key);
      if (!dKey || seenRoads.has(dKey)) continue;
      seenRoads.add(dKey);

      const entry: WorldRoadPoly = {
        layerKey: layerInfo.key,
        kind: layerInfo.kind,
        level: layerInfo.level,
        halfWidthMm,
        ptsMm,
        minX: rMinX,
        maxX: rMaxX,
        minZ: rMinZ,
        maxZ: rMaxZ,
      };
      allCollectedRoads.push(entry);
      getOrCreateLayer(layerInfo.key, layerInfo.kind, layerInfo.level).roads.push(entry);
    }
  }

  const seenJunctions = new Set<string>();
  const junctionSets: Array<{ centerX: number; centerZ: number; junctions: ReadonlyArray<ComputedJunction> }> = [];
  if (input.junctions && input.junctions.length > 0) {
    junctionSets.push({ centerX: tile.centerX, centerZ: tile.centerZ, junctions: input.junctions });
  }
  if (input.extraJunctionSources) {
    for (let i = 0; i < input.extraJunctionSources.length; i++) {
      const js = input.extraJunctionSources[i];
      if (js && js.junctions.length > 0) junctionSets.push(js);
    }
  }

  for (let jsIdx = 0; jsIdx < junctionSets.length; jsIdx++) {
    const js = junctionSets[jsIdx];
    for (let jIdx = 0; jIdx < js.junctions.length; jIdx++) {
      const j = js.junctions[jIdx];
      if (j.polyX.length < 3 || j.polyX.length !== j.polyZ.length) continue;
      const jMinX = toIntMm(js.centerX + j.minX);
      const jMaxX = toIntMm(js.centerX + j.maxX);
      const jMinZ = toIntMm(js.centerZ + j.minZ);
      const jMaxZ = toIntMm(js.centerZ + j.maxZ);
      if (jMaxX < expMinX || jMinX > expMaxX || jMaxZ < expMinZ || jMinZ > expMaxZ) continue;

      const jcxMm = toIntMm(js.centerX + j.centerX);
      const jczMm = toIntMm(js.centerZ + j.centerZ);
      const jKey = `${Math.round(jcxMm / 50)}_${Math.round(jczMm / 50)}_${j.polyX.length}`;
      if (seenJunctions.has(jKey)) continue;
      seenJunctions.add(jKey);

      const rawPath: IntPt[] = new Array(j.polyX.length);
      for (let k = 0; k < j.polyX.length; k++) {
        rawPath[k] = {
          X: toIntMm(js.centerX + j.polyX[k]),
          Y: toIntMm(js.centerZ + j.polyZ[k]),
        };
      }
      const posPath = ensurePositivePath(rawPath);
      if (!posPath) continue;

      const layerInfo = classifyJunctionLayerFromRoads(j, js.centerX, js.centerZ, allCollectedRoads);
      getOrCreateLayer(layerInfo.key, layerInfo.kind, layerInfo.level).junctionPaths.push(posPath);
    }
  }

  const tileRectPath: IntPt[] = [
    { X: minXMm, Y: minZMm },
    { X: maxXMm, Y: minZMm },
    { X: maxXMm, Y: maxZMm },
    { X: minXMm, Y: maxZMm },
  ];

  const sortedLayers = Array.from(layerMap.values()).sort(layerSortOrder);
  const layers: PlantaLayerResult[] = [];

  for (let i = 0; i < sortedLayers.length; i++) {
    const meta = sortedLayers[i];
    const subjectPaths = buildRoadStrokePaths(meta.roads);
    for (let j = 0; j < meta.junctionPaths.length; j++) {
      subjectPaths.push(meta.junctionPaths[j]);
    }
    if (subjectPaths.length === 0) continue;

    // Step 1: exact integer boolean union across world-space roads + junctions in this layer
    const unionClipper = new ClipperLib.Clipper();
    unionClipper.AddPaths(subjectPaths, ClipperLib.PolyType.ptSubject, true);
    const unionPaths: IntPt[][] = [];
    unionClipper.Execute(
      ClipperLib.ClipType.ctUnion,
      unionPaths,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero
    );
    if (unionPaths.length === 0) continue;

    // Step 2: exact integer clip to tile border rectangle preserving outer/hole hierarchy via PolyTree
    const clipClipper = new ClipperLib.Clipper();
    clipClipper.AddPaths(unionPaths, ClipperLib.PolyType.ptSubject, true);
    clipClipper.AddPath(tileRectPath, ClipperLib.PolyType.ptClip, true);
    const polyTree = new ClipperLib.PolyTree();
    clipClipper.Execute(
      ClipperLib.ClipType.ctIntersection,
      polyTree,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero
    );

    const polygons: PlantaPolygonMm[] = [];
    const outlineSegs: number[] = [];
    const topNodes = polyTree.Childs();
    for (let c = 0; c < topNodes.length; c++) {
      collectPolyNode(topNodes[c], polygons, tileCenterXMm, tileCenterZMm, outlineSegs);
    }
    if (polygons.length === 0) continue;

    let totalAreaM2 = 0;
    for (let p = 0; p < polygons.length; p++) totalAreaM2 += polygons[p].areaM2;

    layers.push({
      key: meta.key,
      kind: meta.kind,
      level: meta.level,
      polygons,
      totalAreaM2,
      outlineSegmentsLocalM: new Float32Array(outlineSegs),
      sourceRoadCount: meta.roads.length,
      sourceJunctionCount: meta.junctionPaths.length,
    });
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    tileKey: tile.id || `${tile.ix}_${tile.iz}`,
    tileCenterX: tile.centerX,
    tileCenterZ: tile.centerZ,
    tileSizeM,
    boundsMm: { minX: minXMm, minZ: minZMm, maxX: maxXMm, maxZ: maxZMm },
    layers,
    computeMs: t1 - t0,
  };
}

/**
 * Extracts all boundary vertices (in world integer mm) that lie exactly on a vertical or horizontal
 * seam line (`axis === 'x'` or `'z'`, coordinate `coordMm`), sorted deterministically along the seam.
 */
export function extractSeamVerticesMm(
  result: PlantaUnificadaResult,
  layerKey: PlantaLayerKey,
  axis: 'x' | 'z',
  coordMm: number
): Array<{ u: number; v: number }> {
  const layer = result.layers.find((l) => l.key === layerKey);
  if (!layer) return [];
  const pts: Array<{ u: number; v: number }> = [];
  const collectRing = (ring: PlantaRingMm): void => {
    const arr = ring.ptsMm;
    const n = arr.length >> 1;
    for (let i = 0; i < n; i++) {
      const x = arr[i * 2];
      const z = arr[i * 2 + 1];
      if (axis === 'x' && x === coordMm) pts.push({ u: x, v: z });
      else if (axis === 'z' && z === coordMm) pts.push({ u: x, v: z });
    }
  };
  for (let p = 0; p < layer.polygons.length; p++) {
    collectRing(layer.polygons[p].outer);
    for (let h = 0; h < layer.polygons[p].holes.length; h++) {
      collectRing(layer.polygons[p].holes[h]);
    }
  }
  pts.sort((a, b) => a.u - b.u || a.v - b.v);
  return pts;
}

/**
 * Extracts exact clipped border intervals along a seam line (`axis === 'x'` or `'z'`, coordinate `coordMm`)
 * sorted deterministically. Two adjacent tiles share the exact same intervals iff their borders match.
 */
export function extractSeamIntervalsMm(
  result: PlantaUnificadaResult,
  layerKey: PlantaLayerKey,
  axis: 'x' | 'z',
  coordMm: number
): Array<[number, number]> {
  const layer = result.layers.find((l) => l.key === layerKey);
  if (!layer) return [];
  const segs: Array<[number, number]> = [];
  const collectRing = (ring: PlantaRingMm): void => {
    const arr = ring.ptsMm;
    const n = arr.length >> 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = arr[i * 2];
      const z0 = arr[i * 2 + 1];
      const x1 = arr[j * 2];
      const z1 = arr[j * 2 + 1];
      if (axis === 'x' && x0 === coordMm && x1 === coordMm && z0 !== z1) {
        segs.push(z0 < z1 ? [z0, z1] : [z1, z0]);
      } else if (axis === 'z' && z0 === coordMm && z1 === coordMm && x0 !== x1) {
        segs.push(x0 < x1 ? [x0, x1] : [x1, x0]);
      }
    }
  };
  for (let p = 0; p < layer.polygons.length; p++) {
    collectRing(layer.polygons[p].outer);
    for (let h = 0; h < layer.polygons[p].holes.length; h++) {
      collectRing(layer.polygons[p].holes[h]);
    }
  }
  segs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (let i = 0; i < segs.length; i++) {
    const cur = segs[i];
    if (merged.length > 0 && cur[0] <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

/**
 * Converts a `PlantaUnificadaResult` into compact 3D tile-local line segments for Lab Mode visualization.
 */
export function buildPlantaUnificadaDebugData(
  result: PlantaUnificadaResult,
  sampleLayerY: (localX: number, localZ: number, kind: PlantaLayerKind, level: number) => number
): PlantaUnificadaDebugData {
  const layers: PlantaUnificadaLayerDebug[] = [];
  for (let i = 0; i < result.layers.length; i++) {
    const layer = result.layers[i];
    const seg2d = layer.outlineSegmentsLocalM;
    const segCount = seg2d.length >> 2;
    if (segCount === 0) continue;
    const lines = new Float32Array(segCount * 6);
    for (let s = 0; s < segCount; s++) {
      const x0 = seg2d[s * 4];
      const z0 = seg2d[s * 4 + 1];
      const x1 = seg2d[s * 4 + 2];
      const z1 = seg2d[s * 4 + 3];
      const y0 = sampleLayerY(x0, z0, layer.kind, layer.level);
      const y1 = sampleLayerY(x1, z1, layer.kind, layer.level);
      const base = s * 6;
      lines[base] = x0;
      lines[base + 1] = y0;
      lines[base + 2] = z0;
      lines[base + 3] = x1;
      lines[base + 4] = y1;
      lines[base + 5] = z1;
    }
    let holeCount = 0;
    for (let p = 0; p < layer.polygons.length; p++) {
      holeCount += layer.polygons[p].holes.length;
    }
    layers.push({
      key: layer.key,
      kind: layer.kind,
      level: layer.level,
      lines,
      areaM2: layer.totalAreaM2,
      polygonCount: layer.polygons.length,
      holeCount,
    });
  }
  return { layers, computeMs: result.computeMs };
}
