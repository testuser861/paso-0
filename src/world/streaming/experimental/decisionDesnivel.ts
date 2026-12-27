import type { RenderRoad, TileData } from '../types';

/**
 * Pure, deterministic, border-invariant grade-separation decision engine (experimental only).
 *
 * Computes — WITHOUT changing any road/bridge/terrain geometry — which road stays at street
 * level (0 m), which one sinks (deprimido / túnel), and which one rises (elevado) at every
 * vehicular grade-separated crossing, plus the exact chained height offset relative to street
 * level.
 *
 * General rules (no OSM IDs, no hardcoded coordinates):
 * 1. If the upper road returns to street level (non-bridge segments of the same road or its
 *    direct continuation) in less than the length of an <= 8% ramp for the required clearance +
 *    deck thickness on EITHER side, the upper road stays at street level (0 m) and the lower
 *    road sinks (-stepM).
 * 2. If the upper road has enough ramp space on both sides, it rises (+stepM) above the lower
 *    road's resolved level.
 * 3. If OSM marks the lower road as a tunnel (`tunnel: true`) or negative layer (`layer < 0`),
 *    it ALWAYS sinks regardless of the upper road's ramp space.
 * 4. Layer numbers only order who goes over whom. Heights chain from street level (0 m) by
 *    adding `clearance + deckThickness` (`5.5 + 1.2 = 6.7 m` per vehicular level).
 * 5. World-coordinate deduplication and canonical sorting guarantee identical decisions on both
 *    sides of a tile border.
 */

export const DESNIVEL_CLEARANCE_M = 5.5;
export const DESNIVEL_DECK_THICKNESS_M = 1.2;
export const DESNIVEL_LEVEL_STEP_M = DESNIVEL_CLEARANCE_M + DESNIVEL_DECK_THICKNESS_M; // 6.7 m
export const DESNIVEL_MAX_RAMP_SLOPE = 0.08; // 8%
export const DESNIVEL_MIN_RAMP_LEN_M = DESNIVEL_LEVEL_STEP_M / DESNIVEL_MAX_RAMP_SLOPE; // 83.75 m
export const DESNIVEL_CONNECT_TOL_M = 1.5;
export const DESNIVEL_MAX_TRACE_M = 250.0;
export const DESNIVEL_MAX_VEHICULAR_CLASS = 4;
const DESNIVEL_CROSSING_SIN_MIN = 0.22; // ~>=12.7° crossing angle (ignores side-by-side lanes)
const DESNIVEL_CONTINUE_DOT_MIN = 0.25; // ~<=75° direct continuation through junctions
const DESNIVEL_LEVEL_SOLVE_MAX_ITERS = 16;

export type DesnivelDecisionMode = 'deprimido' | 'elevado' | 'tunel_o_capa_neg';
export type DesnivelRoadRole = 'a_nivel' | 'hunde' | 'sube';

export interface DesnivelRoadSeg {
  id: string;
  osmId: number;
  roadClass: number;
  widthM: number;
  name: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  oneway: number;
  xs: Float64Array;
  zs: Float64Array;
  totalLen: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface DesnivelRoadInput {
  id?: string;
  osmId: number;
  roadClass: number;
  widthM: number;
  name?: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  oneway?: number;
  worldXZ: ArrayLike<number>;
}

export interface DesnivelLevelNode {
  key: string;
  isBridgeSpan: boolean;
  osmIds: number[];
  name: string;
  layer: number;
  hasTunnelOrNegLayer: boolean;
  pinnedGround: boolean;
  offsetM: number;
  role: DesnivelRoadRole;
  /** Ground continuation lengths (m) outward from each open abutment (bridge spans only). */
  sideDistancesM: number[];
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
}

export interface DesnivelCrossingDecision {
  key: string;
  wx: number;
  wz: number;
  mode: DesnivelDecisionMode;
  reason: string;
  stepM: number;
  requiredRampM: number;
  upperKey: string;
  lowerKey: string;
  upperOsmIds: number[];
  lowerOsmIds: number[];
  upperName: string;
  lowerName: string;
  upperLayer: number;
  lowerLayer: number;
  upperOffsetM: number;
  lowerOffsetM: number;
  upperRole: DesnivelRoadRole;
  lowerRole: DesnivelRoadRole;
  /** Minimum ground-run distance across the upper span's open abutments (null if not a bridge span). */
  upperMinSideDistM: number | null;
  upperSideDistancesM: number[];
  /** Effective vertical separation between upper and lower resolved offsets (m). */
  verticalGapM: number;
}

export interface DesnivelRoundaboutRing {
  key: string;
  osmIds: number[];
  segIds: string[];
  centerX: number;
  centerZ: number;
  radiusM: number;
  perimeterM: number;
  /** Canonical world-space points sampled every ~2 m along the ring polyline. */
  samplePtsXZ: Float64Array;
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
  depressedLowerOsmIds: number[];
  aNivelCrossingKeys: string[];
}

export interface DesnivelAnalysisResult {
  nodes: DesnivelLevelNode[];
  crossings: DesnivelCrossingDecision[];
  nodeByKey: Map<string, DesnivelLevelNode>;
  requiredRampM: number;
  levelStepM: number;
  roundaboutRings?: DesnivelRoundaboutRing[];
}

function quantizeDm(v: number): number {
  return Math.round(v * 10) / 10;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function snapKey(x: number, z: number, gridM = 0.5): string {
  return `${Math.round(x / gridM)}_${Math.round(z / gridM)}`;
}

function makeSegId(osmId: number, layer: number, bridge: boolean, tunnel: boolean, x0: number, z0: number, x1: number, z1: number): string {
  const a = `${Math.round(x0 * 10)},${Math.round(z0 * 10)}`;
  const b = `${Math.round(x1 * 10)},${Math.round(z1 * 10)}`;
  const p = a <= b ? `${a}|${b}` : `${b}|${a}`;
  return `${osmId}:${layer}:${bridge ? 'b' : ''}${tunnel ? 't' : ''}:${p}`;
}

function canonicalizeSeg(input: DesnivelRoadInput): DesnivelRoadSeg | null {
  const coords = input.worldXZ;
  const nPts = Math.floor(coords.length / 2);
  if (nPts < 2) return null;
  const xs = new Float64Array(nPts);
  const zs = new Float64Array(nPts);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let totalLen = 0;
  for (let i = 0; i < nPts; i++) {
    const x = coords[i * 2];
    const z = coords[i * 2 + 1];
    xs[i] = x;
    zs[i] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (i > 0) {
      totalLen += Math.hypot(x - xs[i - 1], z - zs[i - 1]);
    }
  }
  if (totalLen < 0.05) return null;
  const startX = xs[0];
  const startZ = zs[0];
  const endX = xs[nPts - 1];
  const endZ = zs[nPts - 1];
  const id = input.id ?? makeSegId(input.osmId, input.layer, input.bridge, input.tunnel, startX, startZ, endX, endZ);
  return {
    id,
    osmId: input.osmId,
    roadClass: input.roadClass,
    widthM: Number.isFinite(input.widthM) && input.widthM > 0 ? input.widthM : 7.0,
    name: input.name ?? '',
    bridge: Boolean(input.bridge),
    tunnel: Boolean(input.tunnel),
    layer: Number.isFinite(input.layer) ? input.layer : 0,
    oneway: input.oneway === 1 || input.oneway === -1 ? input.oneway : 0,
    xs,
    zs,
    totalLen,
    startX,
    startZ,
    endX,
    endZ,
    minX,
    maxX,
    minZ,
    maxZ,
  };
}

/** Converts loaded TileData entries into deduplicated world-space vehicular road inputs. */
export function collectDesnivelRoadInputsFromTiles(
  tiles: ReadonlyArray<{ tile: TileData; centerX?: number; centerZ?: number }>
): DesnivelRoadInput[] {
  const out: DesnivelRoadInput[] = [];
  const seen = new Set<string>();
  for (let ti = 0; ti < tiles.length; ti++) {
    const entry = tiles[ti];
    const t = entry.tile;
    const cx = entry.centerX ?? t.centerX;
    const cz = entry.centerZ ?? t.centerZ;
    const rrList: ReadonlyArray<RenderRoad> = t.renderRoads;
    for (let ri = 0; ri < rrList.length; ri++) {
      const r = rrList[ri];
      if (r.roadClass > DESNIVEL_MAX_VEHICULAR_CLASS) continue;
      const pts = r.ptsDm;
      if (!pts || pts.length < 4) continue;
      const worldXZ = new Float64Array(pts.length);
      for (let p = 0; p < pts.length; p += 2) {
        worldXZ[p] = cx + pts[p] * 0.1;
        worldXZ[p + 1] = cz + pts[p + 1] * 0.1;
      }
      const x0 = worldXZ[0];
      const z0 = worldXZ[1];
      const x1 = worldXZ[worldXZ.length - 2];
      const z1 = worldXZ[worldXZ.length - 1];
      const id = makeSegId(r.osmId, r.layer ?? 0, Boolean(r.bridge), Boolean(r.tunnel), x0, z0, x1, z1);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        osmId: r.osmId,
        roadClass: r.roadClass,
        widthM: r.widthM,
        name: r.name,
        bridge: Boolean(r.bridge),
        tunnel: Boolean(r.tunnel),
        layer: r.layer ?? 0,
        oneway: r.oneway ?? 0,
        worldXZ,
      });
    }
  }
  return out;
}

interface EndpointRef {
  seg: DesnivelRoadSeg;
  atStart: boolean;
  x: number;
  z: number;
}

class EndpointSpatialGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<string, EndpointRef[]>();

  constructor(cellSize = 4.0) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cz: number): string {
    return `${cx}_${cz}`;
  }

  insert(ref: EndpointRef): void {
    const cx = Math.floor(ref.x / this.cellSize);
    const cz = Math.floor(ref.z / this.cellSize);
    const k = this.key(cx, cz);
    let arr = this.cells.get(k);
    if (!arr) {
      arr = [];
      this.cells.set(k, arr);
    }
    arr.push(ref);
  }

  findNear(x: number, z: number, radius: number, out: EndpointRef[]): void {
    out.length = 0;
    const minCx = Math.floor((x - radius) / this.cellSize);
    const maxCx = Math.floor((x + radius) / this.cellSize);
    const minCz = Math.floor((z - radius) / this.cellSize);
    const maxCz = Math.floor((z + radius) / this.cellSize);
    const r2 = radius * radius;
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const arr = this.cells.get(this.key(cx, cz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const ref = arr[i];
          const dx = ref.x - x;
          const dz = ref.z - z;
          if (dx * dx + dz * dz <= r2) out.push(ref);
        }
      }
    }
  }
}

interface SpanGroup {
  key: string;
  segs: DesnivelRoadSeg[];
  osmIds: number[];
  name: string;
  layer: number;
  bboxMinX: number;
  bboxMaxX: number;
  bboxMinZ: number;
  bboxMaxZ: number;
  sideDistancesM: number[];
  connectedOsmIds: Set<number>;
}

function segmentIntersection2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): { x: number; z: number; sinAngle: number } | null {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const rLen = Math.hypot(rx, rz);
  const sLen = Math.hypot(sx, sz);
  if (rLen < 0.05 || sLen < 0.05) return null;
  const denom = rx * sz - rz * sx;
  const sinAngle = Math.abs(denom) / (rLen * sLen);
  if (sinAngle < DESNIVEL_CROSSING_SIN_MIN) return null;
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return {
      x: ax + t * rx,
      z: az + t * rz,
      sinAngle,
    };
  }
  return null;
}

function segOutwardDir(seg: DesnivelRoadSeg, atStart: boolean): [number, number] {
  const n = seg.xs.length;
  const ax = atStart ? seg.xs[0] : seg.xs[n - 1];
  const az = atStart ? seg.zs[0] : seg.zs[n - 1];
  const bx = atStart ? seg.xs[1] : seg.xs[n - 2];
  const bz = atStart ? seg.zs[1] : seg.zs[n - 2];
  const dx = ax - bx;
  const dz = az - bz;
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

function segInwardDir(seg: DesnivelRoadSeg, enterAtStart: boolean): [number, number] {
  const n = seg.xs.length;
  const ax = enterAtStart ? seg.xs[0] : seg.xs[n - 1];
  const az = enterAtStart ? seg.zs[0] : seg.zs[n - 1];
  const bx = enterAtStart ? seg.xs[1] : seg.xs[n - 2];
  const bz = enterAtStart ? seg.zs[1] : seg.zs[n - 2];
  const dx = bx - ax;
  const dz = bz - az;
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

function pickBestName(names: ReadonlyArray<string>): string {
  const counts = new Map<string, number>();
  let best = '';
  let bestCount = 0;
  for (let i = 0; i < names.length; i++) {
    const nm = names[i].trim();
    if (!nm) continue;
    const c = (counts.get(nm) ?? 0) + 1;
    counts.set(nm, c);
    if (c > bestCount || (c === bestCount && nm.localeCompare(best) < 0)) {
      best = nm;
      bestCount = c;
    }
  }
  return best;
}

function isStrictUpperOverLower(a: DesnivelRoadSeg, b: DesnivelRoadSeg): boolean {
  if (a === b || a.osmId === b.osmId) return false;
  if (a.layer !== b.layer) return a.layer > b.layer;
  if (a.bridge !== b.bridge) return a.bridge && !b.bridge;
  if (a.tunnel !== b.tunnel) return !a.tunnel && b.tunnel;
  return false;
}

function traceGroundReturnDistance(
  abutSeg: DesnivelRoadSeg,
  atStart: boolean,
  spanSegSet: ReadonlySet<DesnivelRoadSeg>,
  endpointGrid: EndpointSpatialGrid,
  maxTraceM: number
): { distM: number; connectedOsmIds: number[] } {
  const ax = atStart ? abutSeg.startX : abutSeg.endX;
  const az = atStart ? abutSeg.startZ : abutSeg.endZ;
  const ox0 = atStart ? abutSeg.endX : abutSeg.startX;
  const oz0 = atStart ? abutSeg.endZ : abutSeg.startZ;
  const [outX, outZ] = segOutwardDir(abutSeg, atStart);
  const scratch: EndpointRef[] = [];
  endpointGrid.findNear(ax, az, DESNIVEL_CONNECT_TOL_M, scratch);

  const initial: Array<{
    seg: DesnivelRoadSeg;
    enterAtStart: boolean;
    dist: number;
    dot: number;
    sameOsm: boolean;
    sameName: boolean;
    widthDiff: number;
  }> = [];
  const connectedOsmIds: number[] = [];

  for (let i = 0; i < scratch.length; i++) {
    const nb = scratch[i];
    if (nb.seg === abutSeg) continue;
    if (spanSegSet.has(nb.seg)) continue;
    // Guard against short border-split bridge stubs catching roads attached to the opposite abutment.
    const distThis = Math.hypot(nb.x - ax, nb.z - az);
    const distOther = Math.hypot(nb.x - ox0, nb.z - oz0);
    if (distOther < distThis - 1e-4) continue;
    connectedOsmIds.push(nb.seg.osmId);
    if (nb.seg.bridge || nb.seg.tunnel) continue;
    const [inX, inZ] = segInwardDir(nb.seg, nb.atStart);
    const dot = inX * outX + inZ * outZ;
    const sameOsm = nb.seg.osmId === abutSeg.osmId;
    const sameName = abutSeg.name !== '' && nb.seg.name === abutSeg.name;
    const widthDiff = Math.abs(nb.seg.widthM - abutSeg.widthM);
    if (dot < DESNIVEL_CONTINUE_DOT_MIN && !sameOsm && !sameName) continue;
    initial.push({ seg: nb.seg, enterAtStart: nb.atStart, dist: distThis, dot, sameOsm, sameName, widthDiff });
  }

  if (initial.length === 0) {
    return { distM: 0, connectedOsmIds };
  }

  initial.sort((a, b) => {
    if (a.sameOsm !== b.sameOsm) return a.sameOsm ? -1 : 1;
    if (Math.abs(a.dist - b.dist) > 0.35) return a.dist - b.dist;
    if (a.sameName !== b.sameName) return a.sameName ? -1 : 1;
    if (Math.abs(a.widthDiff - b.widthDiff) > 1.5) return a.widthDiff - b.widthDiff;
    if (b.dot !== a.dot) return b.dot - a.dot;
    return a.seg.osmId - b.seg.osmId;
  });

  const seenSeg = new Set<DesnivelRoadSeg>();
  let curSeg = initial[0].seg;
  let enterAtStart = initial[0].enterAtStart;
  let distM = 0;

  while (distM < maxTraceM) {
    if (seenSeg.has(curSeg)) break;
    seenSeg.add(curSeg);
    distM += curSeg.totalLen;
    if (distM >= maxTraceM) break;

    const exitAtStart = !enterAtStart;
    const ox = exitAtStart ? curSeg.startX : curSeg.endX;
    const oz = exitAtStart ? curSeg.startZ : curSeg.endZ;
    const [fwdX, fwdZ] = segOutwardDir(curSeg, exitAtStart);

    endpointGrid.findNear(ox, oz, DESNIVEL_CONNECT_TOL_M, scratch);

    // If any touching segment ahead is a bridge or tunnel, the ground run ends here.
    let hitNextStructure = false;
    const nextCands: Array<{
      seg: DesnivelRoadSeg;
      enterAtStart: boolean;
      dot: number;
      sameOsm: boolean;
      sameName: boolean;
      widthDiff: number;
    }> = [];

    for (let i = 0; i < scratch.length; i++) {
      const nb = scratch[i];
      if (nb.seg === curSeg) continue;
      const [inX, inZ] = segInwardDir(nb.seg, nb.atStart);
      const dot = inX * fwdX + inZ * fwdZ;
      const sameOsm = nb.seg.osmId === curSeg.osmId;
      const sameName = curSeg.name !== '' && nb.seg.name === curSeg.name;
      const widthDiff = Math.abs(nb.seg.widthM - curSeg.widthM);
      if (nb.seg.bridge || nb.seg.tunnel) {
        if (dot >= DESNIVEL_CONTINUE_DOT_MIN || sameOsm || sameName) {
          hitNextStructure = true;
        }
        continue;
      }
      if (seenSeg.has(nb.seg)) continue;
      if (dot < DESNIVEL_CONTINUE_DOT_MIN && !sameOsm && !sameName) continue;
      nextCands.push({ seg: nb.seg, enterAtStart: nb.atStart, dot, sameOsm, sameName, widthDiff });
    }

    if (hitNextStructure) break;
    if (nextCands.length === 0) break;

    nextCands.sort((a, b) => {
      if (a.sameOsm !== b.sameOsm) return a.sameOsm ? -1 : 1;
      if (a.sameName !== b.sameName) return a.sameName ? -1 : 1;
      if (Math.abs(a.widthDiff - b.widthDiff) > 1.5) return a.widthDiff - b.widthDiff;
      if (b.dot !== a.dot) return b.dot - a.dot;
      return a.seg.osmId - b.seg.osmId;
    });

    curSeg = nextCands[0].seg;
    enterAtStart = nextCands[0].enterAtStart;
  }

  return { distM: round1(distM), connectedOsmIds };
}

function buildBridgeSpans(
  segs: ReadonlyArray<DesnivelRoadSeg>,
  endpointGrid: EndpointSpatialGrid
): { spans: SpanGroup[]; segToSpan: Map<DesnivelRoadSeg, SpanGroup> } {
  const segToSpan = new Map<DesnivelRoadSeg, SpanGroup>();
  const spans: SpanGroup[] = [];
  const visited = new Set<DesnivelRoadSeg>();
  const scratch: EndpointRef[] = [];

  for (let i = 0; i < segs.length; i++) {
    const seed = segs[i];
    if (!seed.bridge || seed.tunnel || visited.has(seed)) continue;
    const comp: DesnivelRoadSeg[] = [];
    const queue: DesnivelRoadSeg[] = [seed];
    visited.add(seed);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      const pts: Array<[number, number]> = [
        [cur.startX, cur.startZ],
        [cur.endX, cur.endZ],
      ];
      for (let pi = 0; pi < 2; pi++) {
        endpointGrid.findNear(pts[pi][0], pts[pi][1], DESNIVEL_CONNECT_TOL_M, scratch);
        for (let j = 0; j < scratch.length; j++) {
          const nb = scratch[j].seg;
          if (visited.has(nb) || !nb.bridge || nb.tunnel) continue;
          if (nb.layer !== cur.layer) continue;
          visited.add(nb);
          queue.push(nb);
        }
      }
    }

    const compSet = new Set(comp);
    const osmSet = new Set<number>();
    const names: string[] = [];
    let bboxMinX = Infinity;
    let bboxMaxX = -Infinity;
    let bboxMinZ = Infinity;
    let bboxMaxZ = -Infinity;
    for (let j = 0; j < comp.length; j++) {
      const s = comp[j];
      osmSet.add(s.osmId);
      if (s.name) names.push(s.name);
      if (s.minX < bboxMinX) bboxMinX = s.minX;
      if (s.maxX > bboxMaxX) bboxMaxX = s.maxX;
      if (s.minZ < bboxMinZ) bboxMinZ = s.minZ;
      if (s.maxZ > bboxMaxZ) bboxMaxZ = s.maxZ;
    }
    const osmIds = Array.from(osmSet).sort((a, b) => a - b);
    const key = `span:${seed.layer}:${osmIds.join(',')}:${snapKey(bboxMinX, bboxMinZ, 1.0)}`;

    // Trace ground-return distance at every open abutment of this bridge span
    const sideDistancesM: number[] = [];
    const connectedOsmIds = new Set<number>();
    for (let j = 0; j < comp.length; j++) {
      const s = comp[j];
      for (const atStart of [true, false]) {
        const ex = atStart ? s.startX : s.endX;
        const ez = atStart ? s.startZ : s.endZ;
        const ox = atStart ? s.endX : s.startX;
        const oz = atStart ? s.endZ : s.startZ;
        endpointGrid.findNear(ex, ez, DESNIVEL_CONNECT_TOL_M, scratch);
        let touchesSameSpan = false;
        for (let k = 0; k < scratch.length; k++) {
          const ref = scratch[k];
          if (ref.seg !== s && compSet.has(ref.seg)) {
            const distThis = Math.hypot(ref.x - ex, ref.z - ez);
            const distOther = Math.hypot(ref.x - ox, ref.z - oz);
            if (distThis < distOther) {
              touchesSameSpan = true;
              break;
            }
          }
        }
        if (touchesSameSpan) continue;
        const trace = traceGroundReturnDistance(s, atStart, compSet, endpointGrid, DESNIVEL_MAX_TRACE_M);
        sideDistancesM.push(trace.distM);
        for (let k = 0; k < trace.connectedOsmIds.length; k++) {
          connectedOsmIds.add(trace.connectedOsmIds[k]);
        }
      }
    }
    sideDistancesM.sort((a, b) => a - b);

    const span: SpanGroup = {
      key,
      segs: comp,
      osmIds,
      name: pickBestName(names),
      layer: seed.layer,
      bboxMinX,
      bboxMaxX,
      bboxMinZ,
      bboxMaxZ,
      sideDistancesM,
      connectedOsmIds,
    };
    spans.push(span);
    for (let j = 0; j < comp.length; j++) {
      segToSpan.set(comp[j], span);
    }
  }

  spans.sort((a, b) => a.key.localeCompare(b.key));
  return { spans, segToSpan };
}

function getRoadNodeKey(seg: DesnivelRoadSeg, segToSpan: ReadonlyMap<DesnivelRoadSeg, SpanGroup>): string {
  const span = segToSpan.get(seg);
  if (span) return span.key;
  const baseId = seg.osmId >= 0 ? String(seg.osmId) : seg.id;
  return `road:${baseId}:L${seg.layer}${seg.tunnel ? ':T' : ''}`;
}

/**
 * Computes general grade-separation decisions for a set of world-space vehicular road segments.
 * Pure, deterministic, and independent of tile boundaries when given roads covering both sides.
 */
export function computeDesnivelDecisions(
  inputs: ReadonlyArray<DesnivelRoadInput>
): DesnivelAnalysisResult {
  const segMap = new Map<string, DesnivelRoadSeg>();
  for (let i = 0; i < inputs.length; i++) {
    const raw = inputs[i];
    if (raw.roadClass > DESNIVEL_MAX_VEHICULAR_CLASS) continue;
    const seg = canonicalizeSeg(raw);
    if (!seg) continue;
    if (!segMap.has(seg.id)) segMap.set(seg.id, seg);
  }

  // Canonical sort for strict determinism across tile load orders
  const segs = Array.from(segMap.values()).sort(
    (a, b) =>
      a.osmId - b.osmId ||
      a.layer - b.layer ||
      a.id.localeCompare(b.id)
  );

  const endpointGrid = new EndpointSpatialGrid(4.0);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    endpointGrid.insert({ seg: s, atStart: true, x: s.startX, z: s.startZ });
    endpointGrid.insert({ seg: s, atStart: false, x: s.endX, z: s.endZ });
  }

  const { segToSpan } = buildBridgeSpans(segs, endpointGrid);

  // Build spatial hash grid for 2D segment crossing detection
  const SEG_CELL_M = 24.0;
  const segCells = new Map<string, DesnivelRoadSeg[]>();
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const minCx = Math.floor(s.minX / SEG_CELL_M);
    const maxCx = Math.floor(s.maxX / SEG_CELL_M);
    const minCz = Math.floor(s.minZ / SEG_CELL_M);
    const maxCz = Math.floor(s.maxZ / SEG_CELL_M);
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const k = `${cx}_${cz}`;
        let arr = segCells.get(k);
        if (!arr) {
          arr = [];
          segCells.set(k, arr);
        }
        arr.push(s);
      }
    }
  }

  const nodeByKey = new Map<string, DesnivelLevelNode>();
  const ensureNode = (seg: DesnivelRoadSeg): DesnivelLevelNode => {
    const key = getRoadNodeKey(seg, segToSpan);
    const existing = nodeByKey.get(key);
    if (existing) {
      if (seg.minX < existing.bboxMinX) existing.bboxMinX = seg.minX;
      if (seg.maxX > existing.bboxMaxX) existing.bboxMaxX = seg.maxX;
      if (seg.minZ < existing.bboxMinZ) existing.bboxMinZ = seg.minZ;
      if (seg.maxZ > existing.bboxMaxZ) existing.bboxMaxZ = seg.maxZ;
      if (!existing.name && seg.name) existing.name = seg.name;
      if (seg.tunnel || seg.layer < 0) existing.hasTunnelOrNegLayer = true;
      return existing;
    }
    const span = segToSpan.get(seg);
    const node: DesnivelLevelNode = span
      ? {
          key,
          isBridgeSpan: true,
          osmIds: [...span.osmIds],
          name: span.name,
          layer: span.layer,
          hasTunnelOrNegLayer: false,
          pinnedGround: false,
          offsetM: 0,
          role: 'a_nivel',
          sideDistancesM: [...span.sideDistancesM],
          bboxMinX: span.bboxMinX,
          bboxMaxX: span.bboxMaxX,
          bboxMinZ: span.bboxMinZ,
          bboxMaxZ: span.bboxMaxZ,
        }
      : {
          key,
          isBridgeSpan: false,
          osmIds: [seg.osmId],
          name: seg.name,
          layer: seg.layer,
          hasTunnelOrNegLayer: seg.tunnel || seg.layer < 0,
          pinnedGround: false,
          offsetM: 0,
          role: 'a_nivel',
          sideDistancesM: [],
          bboxMinX: seg.minX,
          bboxMaxX: seg.maxX,
          bboxMinZ: seg.minZ,
          bboxMaxZ: seg.maxZ,
        };
    nodeByKey.set(key, node);
    return node;
  };

  interface RawCrossing {
    key: string;
    wx: number;
    wz: number;
    upper: DesnivelLevelNode;
    lower: DesnivelLevelNode;
    mode: DesnivelDecisionMode;
    reason: string;
    stepM: number;
    upperMinSideDistM: number | null;
  }

  const pairBest = new Map<string, RawCrossing>();
  const checkedSegPairs = new Set<string>();
  const epScratch: EndpointRef[] = [];

  for (const bucket of segCells.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i++) {
      const a = bucket[i];
      for (let j = i + 1; j < bucket.length; j++) {
        const b = bucket[j];
        if (a === b || a.osmId === b.osmId) continue;
        if (a.maxX < b.minX || b.maxX < a.minX || a.maxZ < b.minZ || b.maxZ < a.minZ) continue;

        let upperSeg: DesnivelRoadSeg;
        let lowerSeg: DesnivelRoadSeg;
        if (isStrictUpperOverLower(a, b)) {
          upperSeg = a;
          lowerSeg = b;
        } else if (isStrictUpperOverLower(b, a)) {
          upperSeg = b;
          lowerSeg = a;
        } else {
          continue;
        }

        const spKey = `${upperSeg.id}>>${lowerSeg.id}`;
        if (checkedSegPairs.has(spKey)) continue;
        checkedSegPairs.add(spKey);

        // Exclude direct abutment continuations of the same road entering/leaving the bridge
        const upperSpan = segToSpan.get(upperSeg);
        if (upperSpan && upperSpan.connectedOsmIds.has(lowerSeg.osmId)) {
          let nearAbut = false;
          for (let k = 0; k < upperSpan.segs.length && !nearAbut; k++) {
            const us = upperSpan.segs[k];
            for (const [ex, ez] of [
              [us.startX, us.startZ],
              [us.endX, us.endZ],
            ]) {
              endpointGrid.findNear(ex, ez, DESNIVEL_CONNECT_TOL_M, epScratch);
              if (epScratch.some((ref) => ref.seg === lowerSeg)) {
                nearAbut = true;
                break;
              }
            }
          }
          if (nearAbut) continue;
        }

        // Check actual 2D polyline centerline intersection
        let hit: { x: number; z: number; sinAngle: number } | null = null;
        for (let ai = 1; ai < upperSeg.xs.length && !hit; ai++) {
          const ax = upperSeg.xs[ai - 1];
          const az = upperSeg.zs[ai - 1];
          const bx = upperSeg.xs[ai];
          const bz = upperSeg.zs[ai];
          for (let bi = 1; bi < lowerSeg.xs.length; bi++) {
            const cx = lowerSeg.xs[bi - 1];
            const cz = lowerSeg.zs[bi - 1];
            const dx = lowerSeg.xs[bi];
            const dz = lowerSeg.zs[bi];
            const ix = segmentIntersection2D(ax, az, bx, bz, cx, cz, dx, dz);
            if (ix) {
              hit = ix;
              break;
            }
          }
        }
        if (!hit) continue;

        const upperNode = ensureNode(upperSeg);
        const lowerNode = ensureNode(lowerSeg);
        if (upperNode.key === lowerNode.key) continue;

        const pairKey = `${upperNode.key}=>${lowerNode.key}`;
        if (pairBest.has(pairKey)) continue;

        // Apply Rules 1, 2, 3
        let mode: DesnivelDecisionMode;
        let reason: string;
        const upperMinSideDistM = upperNode.isBridgeSpan
          ? upperNode.sideDistancesM.length > 0
            ? upperNode.sideDistancesM[0]
            : 0
          : null;

        if (lowerNode.hasTunnelOrNegLayer) {
          mode = 'tunel_o_capa_neg';
          reason = 'vía inferior marcada como túnel o capa negativa';
        } else if (upperNode.isBridgeSpan && (upperMinSideDistM ?? 0) < DESNIVEL_MIN_RAMP_LEN_M) {
          mode = 'deprimido';
          reason = `superior vuelve a nivel en ${(upperMinSideDistM ?? 0).toFixed(1)} m < ${DESNIVEL_MIN_RAMP_LEN_M.toFixed(1)} m`;
        } else if (upperNode.isBridgeSpan) {
          mode = 'elevado';
          reason = `rampa libre >= ${DESNIVEL_MIN_RAMP_LEN_M.toFixed(1)} m en ambos lados (${(upperMinSideDistM ?? 0).toFixed(1)} m)`;
        } else {
          mode = 'deprimido';
          reason = 'vía superior a nivel sin rampa de puente';
        }

        pairBest.set(pairKey, {
          key: pairKey,
          wx: quantizeDm(hit.x),
          wz: quantizeDm(hit.z),
          upper: upperNode,
          lower: lowerNode,
          mode,
          reason,
          stepM: DESNIVEL_LEVEL_STEP_M,
          upperMinSideDistM,
        });
      }
    }
  }

  const rawCrossings = Array.from(pairBest.values()).sort((a, b) => a.key.localeCompare(b.key));

  // Rule 4: Chain relative heights from street level (0 m) by stepM (6.7 m per vehicular level).
  // Pass 1: Pin street-level nodes for depressed / tunnel crossings.
  for (let i = 0; i < rawCrossings.length; i++) {
    const c = rawCrossings[i];
    if (c.mode === 'deprimido' || c.mode === 'tunel_o_capa_neg') {
      c.upper.pinnedGround = true;
      c.upper.offsetM = 0;
    }
  }

  // Pass 2: Propagate depressions downward from pinned street-level nodes (top-down by layer).
  const depressCrossings = rawCrossings
    .filter((c) => c.mode === 'deprimido' || c.mode === 'tunel_o_capa_neg')
    .sort((a, b) => b.upper.layer - a.upper.layer || a.key.localeCompare(b.key));
  for (let iter = 0; iter < DESNIVEL_LEVEL_SOLVE_MAX_ITERS; iter++) {
    let changed = false;
    for (let i = 0; i < depressCrossings.length; i++) {
      const c = depressCrossings[i];
      if (c.lower.pinnedGround) continue;
      const target = round2(c.upper.offsetM - c.stepM);
      if (target < c.lower.offsetM - 1e-4) {
        c.lower.offsetM = target;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Pass 3: Propagate elevations upward from resolved lower levels (bottom-up by layer).
  const elevatedCrossings = rawCrossings
    .filter((c) => c.mode === 'elevado')
    .sort((a, b) => a.lower.layer - b.lower.layer || a.key.localeCompare(b.key));
  for (let iter = 0; iter < DESNIVEL_LEVEL_SOLVE_MAX_ITERS; iter++) {
    let changed = false;
    for (let i = 0; i < elevatedCrossings.length; i++) {
      const c = elevatedCrossings[i];
      if (c.upper.pinnedGround) continue;
      const target = round2(c.lower.offsetM + c.stepM);
      if (target > c.upper.offsetM + 1e-4) {
        c.upper.offsetM = target;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const offsetToRole = (offsetM: number): DesnivelRoadRole => {
    if (offsetM > 0.05) return 'sube';
    if (offsetM < -0.05) return 'hunde';
    return 'a_nivel';
  };

  nodeByKey.forEach((nd) => {
    nd.offsetM = round2(nd.offsetM);
    nd.role = offsetToRole(nd.offsetM);
  });

  const crossings: DesnivelCrossingDecision[] = rawCrossings.map((c) => ({
    key: c.key,
    wx: c.wx,
    wz: c.wz,
    mode: c.mode,
    reason: c.reason,
    stepM: c.stepM,
    requiredRampM: DESNIVEL_MIN_RAMP_LEN_M,
    upperKey: c.upper.key,
    lowerKey: c.lower.key,
    upperOsmIds: c.upper.osmIds,
    lowerOsmIds: c.lower.osmIds,
    upperName: c.upper.name,
    lowerName: c.lower.name,
    upperLayer: c.upper.layer,
    lowerLayer: c.lower.layer,
    upperOffsetM: c.upper.offsetM,
    lowerOffsetM: c.lower.offsetM,
    upperRole: c.upper.role,
    lowerRole: c.lower.role,
    upperMinSideDistM: c.upperMinSideDistM,
    upperSideDistancesM: c.upper.sideDistancesM,
    verticalGapM: round2(c.upper.offsetM - c.lower.offsetM),
  }));

  const nodes = Array.from(nodeByKey.values()).sort((a, b) => a.key.localeCompare(b.key));
  const roundaboutRings = detectRoundaboutRingsOverDepressedRoads(segs, crossings);
  return {
    nodes,
    crossings,
    nodeByKey,
    requiredRampM: DESNIVEL_MIN_RAMP_LEN_M,
    levelStepM: DESNIVEL_LEVEL_STEP_M,
    ...(roundaboutRings.length > 0 ? { roundaboutRings } : {}),
  };
}

const ROUNDABOUT_MIN_PERIM_M = 55.0;
const ROUNDABOUT_MAX_PERIM_M = 420.0;
const ROUNDABOUT_MIN_RADIUS_M = 10.0;
const ROUNDABOUT_MAX_RADIUS_M = 68.0;
const ROUNDABOUT_MIN_RADIUS_RATIO = 0.55;
const ROUNDABOUT_MAX_RADIUS_CV = 0.25;
const ROUNDABOUT_MAX_BBOX_ASPECT = 1.65;
const ROUNDABOUT_MAX_CYCLE_SEGS = 28;
const ROUNDABOUT_SAMPLE_SPACING_M = 2.0;

function samplePolylineWorldXZ(segsOrdered: ReadonlyArray<{ seg: DesnivelRoadSeg; forward: boolean }>, spacingM: number): Float64Array {
  const out: number[] = [];
  for (let si = 0; si < segsOrdered.length; si++) {
    const { seg, forward } = segsOrdered[si];
    const n = seg.xs.length;
    for (let k = 1; k < n; k++) {
      const i0 = forward ? k - 1 : n - k;
      const i1 = forward ? k : n - k - 1;
      const x0 = seg.xs[i0];
      const z0 = seg.zs[i0];
      const x1 = seg.xs[i1];
      const z1 = seg.zs[i1];
      const d = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(1, Math.ceil(d / spacingM));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        out.push(quantizeDm(x0 + (x1 - x0) * t), quantizeDm(z0 + (z1 - z0) * t));
      }
    }
  }
  return new Float64Array(out);
}

function minDistToSamplePtsXZ(wx: number, wz: number, ptsXZ: Float64Array): number {
  let bestSq = Infinity;
  for (let i = 0; i < ptsXZ.length; i += 2) {
    const dx = ptsXZ[i] - wx;
    const dz = ptsXZ[i + 1] - wz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestSq) bestSq = d2;
  }
  return Math.sqrt(bestSq);
}

/**
 * Pure world-space detector for closed oneway vehicular roundabout cycles (diameter ~20-120 m)
 * that contain at least one `a_nivel` span crossing over a depressed road (`deprimido` /
 * `tunel_o_capa_neg`). Deterministic and independent of tile borders when neighbor tiles are loaded.
 */
export function detectRoundaboutRingsOverDepressedRoads(
  segs: ReadonlyArray<DesnivelRoadSeg>,
  crossings: ReadonlyArray<DesnivelCrossingDecision>
): DesnivelRoundaboutRing[] {
  const depCrossings = crossings.filter(
    (c) => (c.mode === 'deprimido' || c.mode === 'tunel_o_capa_neg') && Math.abs(c.upperOffsetM) <= 0.05
  );
  if (depCrossings.length === 0) return [];

  const candSegs = segs.filter(
    (s) =>
      s.roadClass <= DESNIVEL_MAX_VEHICULAR_CLASS &&
      !s.tunnel &&
      s.layer >= 0 &&
      (s.oneway === 1 || s.oneway === -1)
  );
  if (candSegs.length < 2) return [];

  // Cluster endpoints within DESNIVEL_CONNECT_TOL_M (1.5 m) using union-find so micro-connectors
  // (< 1.5 m) and border splits merge seamlessly into a single cycle graph.
  const epCount = candSegs.length * 2;
  const epX = new Float64Array(epCount);
  const epZ = new Float64Array(epCount);
  const parent = new Int32Array(epCount);
  for (let i = 0; i < candSegs.length; i++) {
    const s = candSegs[i];
    epX[i * 2] = s.startX;
    epZ[i * 2] = s.startZ;
    epX[i * 2 + 1] = s.endX;
    epZ[i * 2 + 1] = s.endZ;
    parent[i * 2] = i * 2;
    parent[i * 2 + 1] = i * 2 + 1;
  }
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const nxt = parent[c];
      parent[c] = r;
      c = nxt;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  const cellM = 3.0;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < epCount; i++) {
    const k = `${Math.floor(epX[i] / cellM)}_${Math.floor(epZ[i] / cellM)}`;
    let arr = buckets.get(k);
    if (!arr) {
      arr = [];
      buckets.set(k, arr);
    }
    arr.push(i);
  }
  const tolSq = DESNIVEL_CONNECT_TOL_M * DESNIVEL_CONNECT_TOL_M;
  for (let i = 0; i < epCount; i++) {
    const cx = Math.floor(epX[i] / cellM);
    const cz = Math.floor(epZ[i] / cellM);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = buckets.get(`${cx + dx}_${cz + dz}`);
        if (!arr) continue;
        for (let ai = 0; ai < arr.length; ai++) {
          const j = arr[ai];
          if (j <= i) continue;
          const ddx = epX[j] - epX[i];
          const ddz = epZ[j] - epZ[i];
          if (ddx * ddx + ddz * ddz <= tolSq) union(i, j);
        }
      }
    }
  }

  interface DirEdge {
    seg: DesnivelRoadSeg;
    forward: boolean;
    from: number;
    to: number;
    inDirX: number;
    inDirZ: number;
    outDirX: number;
    outDirZ: number;
  }

  const outEdges = new Map<number, DirEdge[]>();
  const microSegs: Array<{ seg: DesnivelRoadSeg; cluster: number }> = [];
  for (let i = 0; i < candSegs.length; i++) {
    const s = candSegs[i];
    const cStart = find(i * 2);
    const cEnd = find(i * 2 + 1);
    const forward = s.oneway === 1;
    const from = forward ? cStart : cEnd;
    const to = forward ? cEnd : cStart;
    if (from === to) {
      if (s.totalLen <= DESNIVEL_CONNECT_TOL_M * 1.5) {
        microSegs.push({ seg: s, cluster: from });
      }
      continue;
    }
    const [sdx, sdz] = segInwardDir(s, forward);
    const [edx, edz] = segOutwardDir(s, !forward);
    const edge: DirEdge = {
      seg: s,
      forward,
      from,
      to,
      inDirX: sdx,
      inDirZ: sdz,
      outDirX: edx,
      outDirZ: edz,
    };
    let arr = outEdges.get(from);
    if (!arr) {
      arr = [];
      outEdges.set(from, arr);
    }
    arr.push(edge);
  }
  outEdges.forEach((arr) => {
    arr.sort((a, b) => a.seg.osmId - b.seg.osmId || a.seg.id.localeCompare(b.seg.id));
  });

  // Restrict DFS roots to clusters belonging to edges whose osmId is an `a_nivel` upper crossing
  // over a depressed road (fast & focused).
  const aNivelUpperOsmIds = new Set<number>();
  for (let i = 0; i < depCrossings.length; i++) {
    for (const oid of depCrossings[i].upperOsmIds) aNivelUpperOsmIds.add(oid);
  }
  const seedClusters: number[] = [];
  const seedSeen = new Set<number>();
  outEdges.forEach((arr, from) => {
    if (arr.some((e) => aNivelUpperOsmIds.has(e.seg.osmId)) && !seedSeen.has(from)) {
      seedSeen.add(from);
      seedClusters.push(from);
    }
  });
  seedClusters.sort((a, b) => a - b);

  const seenCycleKeys = new Set<string>();
  const results: DesnivelRoundaboutRing[] = [];
  const visitedNodes = new Set<number>();
  const pathEdges: DirEdge[] = [];

  const validateAndRecord = (cycleEdges: DirEdge[], cycleNodes: number[]) => {
    let perim = 0;
    for (let i = 0; i < cycleEdges.length; i++) perim += cycleEdges[i].seg.totalLen;
    if (perim < ROUNDABOUT_MIN_PERIM_M || perim > ROUNDABOUT_MAX_PERIM_M) return;

    const samplePtsXZ = samplePolylineWorldXZ(cycleEdges, ROUNDABOUT_SAMPLE_SPACING_M);
    const nSamples = samplePtsXZ.length / 2;
    if (nSamples < 12) return;

    let sumX = 0;
    let sumZ = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < nSamples; i++) {
      const x = samplePtsXZ[i * 2];
      const z = samplePtsXZ[i * 2 + 1];
      sumX += x;
      sumZ += z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = sumX / nSamples;
    const cz = sumZ / nSamples;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const aspect = Math.max(spanX, spanZ) / Math.max(1.0, Math.min(spanX, spanZ));
    if (aspect > ROUNDABOUT_MAX_BBOX_ASPECT) return;

    let sumR = 0;
    let minR = Infinity;
    let maxR = 0;
    for (let i = 0; i < nSamples; i++) {
      const r = Math.hypot(samplePtsXZ[i * 2] - cx, samplePtsXZ[i * 2 + 1] - cz);
      sumR += r;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
    const meanR = sumR / nSamples;
    if (meanR < ROUNDABOUT_MIN_RADIUS_M || meanR > ROUNDABOUT_MAX_RADIUS_M) return;
    if (minR / Math.max(1e-4, maxR) < ROUNDABOUT_MIN_RADIUS_RATIO) return;

    let varR = 0;
    for (let i = 0; i < nSamples; i++) {
      const dr = Math.hypot(samplePtsXZ[i * 2] - cx, samplePtsXZ[i * 2 + 1] - cz) - meanR;
      varR += dr * dr;
    }
    if (Math.sqrt(varR / nSamples) / meanR > ROUNDABOUT_MAX_RADIUS_CV) return;

    // Check monotonic angular winding around centroid (rejects figure-8s and sharp U-turns)
    let sumAngle = 0;
    let posAngle = 0;
    let negAngle = 0;
    for (let i = 0; i < nSamples; i++) {
      const j = (i + 1) % nSamples;
      const ax = samplePtsXZ[i * 2] - cx;
      const az = samplePtsXZ[i * 2 + 1] - cz;
      const bx = samplePtsXZ[j * 2] - cx;
      const bz = samplePtsXZ[j * 2 + 1] - cz;
      const ang = Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
      sumAngle += ang;
      if (ang > 0) posAngle += ang;
      else negAngle += -ang;
    }
    const absSum = Math.abs(sumAngle);
    if (absSum < 1.7 * Math.PI || absSum > 2.3 * Math.PI) return;
    if (Math.min(posAngle, negAngle) > 0.35) return;

    // Collect segment IDs & OSM IDs including micro-connectors sitting on cycle clusters
    const clusterSet = new Set<number>(cycleNodes);
    const segIdSet = new Set<string>();
    const osmIdSet = new Set<number>();
    for (let i = 0; i < cycleEdges.length; i++) {
      segIdSet.add(cycleEdges[i].seg.id);
      osmIdSet.add(cycleEdges[i].seg.osmId);
    }
    for (let i = 0; i < microSegs.length; i++) {
      if (clusterSet.has(microSegs[i].cluster)) {
        segIdSet.add(microSegs[i].seg.id);
        osmIdSet.add(microSegs[i].seg.osmId);
      }
    }

    // Must contain at least one `a_nivel` upper span crossing over a depressed road
    const aNivelCrossingKeys: string[] = [];
    const lowerOsmSet = new Set<number>();
    for (let ci = 0; ci < depCrossings.length; ci++) {
      const c = depCrossings[ci];
      if (!c.upperOsmIds.some((oid) => osmIdSet.has(oid))) continue;
      if (minDistToSamplePtsXZ(c.wx, c.wz, samplePtsXZ) > 8.0) continue;
      aNivelCrossingKeys.push(c.key);
      for (const loid of c.lowerOsmIds) lowerOsmSet.add(loid);
    }
    if (aNivelCrossingKeys.length === 0) return;

    const segIds = Array.from(segIdSet).sort();
    const key = segIds.join('|');
    if (seenCycleKeys.has(key)) return;
    seenCycleKeys.add(key);

    results.push({
      key: `rb_${segIds[0]}_${Math.round(cx)}_${Math.round(cz)}`,
      osmIds: Array.from(osmIdSet).sort((a, b) => a - b),
      segIds,
      centerX: round2(cx),
      centerZ: round2(cz),
      radiusM: round2(meanR),
      perimeterM: round1(perim),
      samplePtsXZ,
      bboxMinX: minX,
      bboxMaxX: maxX,
      bboxMinZ: minZ,
      bboxMaxZ: maxZ,
      depressedLowerOsmIds: Array.from(lowerOsmSet).sort((a, b) => a - b),
      aNivelCrossingKeys: aNivelCrossingKeys.sort(),
    });
  };

  const MAX_VISITS_PER_SEED = 6000;
  for (let si = 0; si < seedClusters.length; si++) {
    const startCluster = seedClusters[si];
    visitedNodes.clear();
    pathEdges.length = 0;
    const pathNodes: number[] = [startCluster];
    let visits = 0;

    const dfs = (cur: number, lenSoFar: number, prevOutX: number, prevOutZ: number, hasPrev: boolean) => {
      if (visits++ > MAX_VISITS_PER_SEED) return;
      if (pathEdges.length >= ROUNDABOUT_MAX_CYCLE_SEGS) return;
      const arr = outEdges.get(cur);
      if (!arr) return;
      for (let i = 0; i < arr.length; i++) {
        const e = arr[i];
        const nextLen = lenSoFar + e.seg.totalLen;
        if (nextLen > ROUNDABOUT_MAX_PERIM_M) continue;
        if (hasPrev) {
          const dot = prevOutX * e.inDirX + prevOutZ * e.inDirZ;
          if (dot < -0.15) continue;
        }
        if (e.to === startCluster && pathEdges.length >= 1) {
          // Ensure closing turn is smooth as well
          const first = pathEdges[0];
          const closeDot = e.outDirX * first.inDirX + e.outDirZ * first.inDirZ;
          if (closeDot >= -0.15) {
            pathEdges.push(e);
            validateAndRecord(pathEdges, pathNodes);
            pathEdges.pop();
          }
          continue;
        }
        if (seedSeen.has(e.to) && e.to < startCluster) continue; // canonical seed root: visit each cycle from its smallest seed cluster
        if (visitedNodes.has(e.to)) continue;
        visitedNodes.add(e.to);
        pathEdges.push(e);
        pathNodes.push(e.to);
        dfs(e.to, nextLen, e.outDirX, e.outDirZ, true);
        pathNodes.pop();
        pathEdges.pop();
        visitedNodes.delete(e.to);
      }
    };

    visitedNodes.add(startCluster);
    dfs(startCluster, 0, 0, 0, false);
  }

  results.sort((a, b) => a.key.localeCompare(b.key));
  return results;
}

function fmtSignedM(v: number): string {
  const r = Math.round(v * 10) / 10;
  return r > 0 ? `+${r.toFixed(1)}m` : `${r.toFixed(1)}m`;
}

function fmtRoadLabel(name: string, osmIds: ReadonlyArray<number>): string {
  const idText = osmIds.length <= 2 ? osmIds.join(',') : `${osmIds[0]}+${osmIds.length - 1}`;
  return name ? `${name}[${idText}]` : `[${idText}]`;
}

function fmtRoleWord(role: DesnivelRoadRole, offsetM: number): string {
  if (role === 'a_nivel') return 'NIVEL(0.0m)';
  if (role === 'hunde') return `HUNDE(${fmtSignedM(offsetM)})`;
  return `SUBE(${fmtSignedM(offsetM)})`;
}

/** Concise one-line summary for Lab Mode diagnostic footer and text dump. */
export function formatDesnivelCrossingLine(c: DesnivelCrossingDecision): string {
  const up = `${fmtRoadLabel(c.upperName, c.upperOsmIds)} L${c.upperLayer}→${fmtRoleWord(c.upperRole, c.upperOffsetM)}`;
  const lo = `${fmtRoadLabel(c.lowerName, c.lowerOsmIds)} L${c.lowerLayer}→${fmtRoleWord(c.lowerRole, c.lowerOffsetM)}`;
  const sideTxt =
    c.upperSideDistancesM.length > 0
      ? ` rampas=[${c.upperSideDistancesM.map((d) => `${d.toFixed(1)}m`).join(',')}]`
      : '';
  return `[${c.mode}] ${up} sobre ${lo} Δ=${c.verticalGapM.toFixed(1)}m${sideTxt} pos=(${c.wx.toFixed(1)},${c.wz.toFixed(1)})`;
}
