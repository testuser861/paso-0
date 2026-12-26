import ClipperLib from 'clipper-lib';
import * as THREE from 'three';
import type { ArchLayerBuffer } from '../../../game3d/buildingArchitecture';
import { evalJunctionSurfaceY, MAX_VEHICULAR_ROAD_CLASS, type ComputedJunction } from '../roadJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData } from '../types';
import {
  buildBridgeApproachSidewalkWidthMulFn,
  computeCornerArcLength,
  computeSmoothSidewalkCurbHeight,
  MIN_MIXED_CORNER_TAPER_ARC_M,
} from './andenes';
import { PLANTA_SCALE, type PlantaUnificadaResult } from './plantaUnificada';

const SW_DEFAULT_WIDTH_M = 2.0;
const SW_DEFAULT_CURB_HEIGHT_M = 0.14;
const SW_DEFAULT_SKIRT_DROP_M = 0.19;
const SW_DEFAULT_BRIDGE_SIDEWALK_WIDTH_M = 0.9;
const SW_DEFAULT_BRIDGE_PARAPET_THICKNESS_M = 0.26;
const SW_OFFSET_MARGIN_M = 24;
const SW_MIN_HALF_WIDTH_M = 1.5;
const SW_CLEAN_TOLERANCE_MM = 15; // 1.5 cm cleanup (keeps curb flush for zero I3 overlap)
const SW_MAX_EDGE_SUBDIV_M = 4.0;
const SW_CELL_SIZE_M = 16; // World-aligned grid cell size (fast clipping; Lawson flip keeps diagonals short)
const SW_SEAM_GRID_M = 4.0; // Fixed world grid station spacing along cell borders (prevents T-junctions)
const SW_SEAM_BORDER_GRID_M = 2.0; // Finer shared station spacing along tile borders (prevents seam chord steps)
const SW_SEAM_END_MARGIN_M = 0.5; // Avoid inserting grid stations too close to existing endpoints (prevents slivers)
const SW_MIN_POLY_AREA_MM2 = 50_000; // 0.05 m²
const SW_MIN_HOLE_AREA_MM2 = 15_000; // 0.015 m²
const SW_MIN_TRI_AREA_XZ = 1e-4;
const SW_COLLINEAR_SLIVER_AREA_XZ = 0.01;
const SW_COLLINEAR_SLIVER_MAX_H_M = 0.03;
const SW_CURB_DETECT_DIST_M = 0.18;
const SW_TILE_BORDER_EPS_M = 0.04;
const SW_SEAM_BLEND_DIST_M = 2.0; // Smoothly transition seam crossing Y to interior road-edge Y over 2 m
const SW_SEAM_ENDPOINT_SNAP_M = 0.25;
const SW_SEAM_SEARCH_RADIUS_M = 12.0;
const SW_COLOR_TOP: readonly [number, number, number] = [0.96, 0.94, 0.90];
const SW_COLOR_CURB: readonly [number, number, number] = [0.78, 0.76, 0.73];
const SW_COLOR_SKIRT: readonly [number, number, number] = [0.74, 0.72, 0.69];

interface IntPt {
  X: number;
  Y: number;
}

type IntPath = IntPt[];

export interface RawNonIndexedGeom {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  matParams?: Float32Array;
}

export interface AndenesPlantaProfile {
  road: RenderRoad;
  isBridge: boolean;
  halfW: number;
  count: number;
  xs: Float32Array;
  zs: Float32Array;
  lOffX: Float32Array;
  lOffZ: Float32Array;
  rOffX: Float32Array;
  rOffZ: Float32Array;
  ys?: Float32Array;
  leftYs: Float32Array;
  rightYs: Float32Array;
}

export interface AndenesPlantaNeighborTiles {
  north?: TileData | null;
  south?: TileData | null;
  west?: TileData | null;
  east?: TileData | null;
  nw?: TileData | null;
  ne?: TileData | null;
  sw?: TileData | null;
  se?: TileData | null;
}

export interface BuildAndenesPlantaInput {
  plantaUnificada: PlantaUnificadaResult | null;
  profiles: ReadonlyArray<AndenesPlantaProfile>;
  junctions?: ReadonlyArray<ComputedJunction>;
  tileSizeM: number;
  tileCenterX?: number;
  tileCenterZ?: number;
  neighborTiles?: AndenesPlantaNeighborTiles;
  nearWallFn?: ((x: number, z: number) => boolean) | null;
  gradedGrid?: DecodedHeightGrid | null;
  sampleLocalHeightY?: ((lx: number, lz: number) => number) | null;
  /** World-symmetric smooth road height field sampled near tile borders for exact I1 continuity. */
  sampleSeamFieldY?: ((lx: number, lz: number) => number) | null;
  sidewalkWidthM?: number;
  sidewalkCurbHeightM?: number;
  sidewalkSkirtDropM?: number;
  bridgeSidewalkWidthM?: number;
  bridgeParapetThicknessM?: number;
  /** Optional precomputed boolean sidewalk polygons (in tile-local mm) from computeAndenesPlantaPolygonsMm. */
  precomputedNestedMm?: NestedPolyMm[] | null;
}

export interface AndenesPlantaPolygon {
  outerLocalM: Float32Array;
  holesLocalM: Float32Array[];
  areaM2: number;
}

export interface BuildAndenesPlantaResult {
  geometry: RawNonIndexedGeom | null;
  polygons: AndenesPlantaPolygon[];
  totalAreaM2: number;
}

interface NestedPolyMm {
  outer: IntPath;
  holes: IntPath[];
}

interface EdgeRef {
  ownerId: number;
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  vx: number;
  vz: number;
  invLenSq: number;
  isEligibleClass: boolean;
}

function toMm(v: number): number {
  return Math.round(v * PLANTA_SCALE);
}

function ringSignedAreaMm2(path: IntPath): number {
  const n = path.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    sum += a.X * b.Y - b.X * a.Y;
  }
  return sum * 0.5;
}

function ringFromFlatLocalMm(pts: ReadonlyArray<number>): IntPath | null {
  const n = pts.length >> 1;
  if (n < 3) return null;
  const path: IntPath = [];
  for (let i = 0; i < n; i++) {
    const X = Math.round(pts[i * 2]);
    const Y = Math.round(pts[i * 2 + 1]);
    if (path.length === 0 || path[path.length - 1].X !== X || path[path.length - 1].Y !== Y) {
      path.push({ X, Y });
    }
  }
  if (path.length >= 2 && path[0].X === path[path.length - 1].X && path[0].Y === path[path.length - 1].Y) {
    path.pop();
  }
  return path.length >= 3 ? path : null;
}

function ensureOrientation(path: IntPath, wantPositive: boolean): IntPath {
  const a = ringSignedAreaMm2(path);
  if ((wantPositive && a < 0) || (!wantPositive && a > 0)) {
    return path.slice().reverse();
  }
  return path;
}

function makeQuadMm(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  x3: number,
  z3: number
): IntPath | null {
  const raw = ringFromFlatLocalMm([
    toMm(x0), toMm(z0),
    toMm(x1), toMm(z1),
    toMm(x2), toMm(z2),
    toMm(x3), toMm(z3),
  ]);
  if (!raw) return null;
  const a = ringSignedAreaMm2(raw);
  if (Math.abs(a) < 100) return null;
  return a > 0 ? raw : raw.slice().reverse();
}

function makeSegmentCapsulePathMm(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfW: number
): IntPath | null {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return null;
  const nx = (-dz / len) * halfW;
  const nz = (dx / len) * halfW;
  return makeQuadMm(
    ax + nx, az + nz,
    bx + nx, bz + nz,
    bx - nx, bz - nz,
    ax - nx, az - nz
  );
}

function makeRoundCapMm(cx: number, cz: number, radiusM: number, segments = 8): IntPath {
  const path: IntPath = [];
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    path.push({
      X: toMm(cx + Math.cos(ang) * radiusM),
      Y: toMm(cz + Math.sin(ang) * radiusM),
    });
  }
  return ensureOrientation(path, true);
}

export interface MixedCornerTaperInfo {
  srcX: number[];
  srcZ: number[];
  srcNX: number[];
  srcNZ: number[];
  srcD: number[];
  arcLen: number;
  startW: number;
  leadIn: number;
  taperEnd: number;
  taperSpan: number;
}

function smoothstep01Sw(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function isEligibleRoadClass(cls: number): boolean {
  return cls >= 1 && cls <= 3;
}

function classifyJunctionForSidewalk(j: ComputedJunction): 'pure' | 'mixed' | 'none' {
  if (!j.legs || j.legs.length === 0) return 'none';
  let hasEligible = false;
  let hasIneligible = false;
  let hasMotorway = false;
  for (let i = 0; i < j.legs.length; i++) {
    const cls = j.legs[i].roadClass;
    if (isEligibleRoadClass(cls)) hasEligible = true;
    else hasIneligible = true;
    if (cls === 0) hasMotorway = true;
  }
  if (!hasEligible || hasMotorway) return 'none';
  return hasIneligible ? 'mixed' : 'pure';
}

function junctionWantsSidewalkOffset(j: ComputedJunction): boolean {
  return classifyJunctionForSidewalk(j) === 'pure';
}

function buildMixedCornerTaperInfo(
  j: ComputedJunction,
  c: ComputedJunction['corners'][number],
  sidewalkWidthM: number
): MixedCornerTaperInfo | null {
  const legA = j.legs[c.legIndexA];
  const legB = j.legs[c.legIndexB];
  if (!legA || !legB) return null;
  const eligA = isEligibleRoadClass(legA.roadClass);
  const eligB = isEligibleRoadClass(legB.roadClass);
  if (eligA === eligB) return null;
  const pCount = c.ptsX.length;
  if (pCount < 2) return null;
  const arcLen = computeCornerArcLength(c);
  if (arcLen < MIN_MIXED_CORNER_TAPER_ARC_M) return null;

  const sidewalkAtStart = eligA;
  const srcX = new Array<number>(pCount);
  const srcZ = new Array<number>(pCount);
  const srcNX = new Array<number>(pCount);
  const srcNZ = new Array<number>(pCount);
  const srcD = new Array<number>(pCount);
  srcD[0] = 0;
  for (let k = 0; k < pCount; k++) {
    const idx = sidewalkAtStart ? k : pCount - 1 - k;
    srcX[k] = c.ptsX[idx];
    srcZ[k] = c.ptsZ[idx];
    srcNX[k] = c.outNX[idx];
    srcNZ[k] = c.outNZ[idx];
    if (k > 0) {
      srcD[k] = srcD[k - 1] + Math.hypot(srcX[k] - srcX[k - 1], srcZ[k] - srcZ[k - 1]);
    }
  }

  let gap = legB.angle - legA.angle;
  while (gap <= 0) gap += Math.PI * 2;
  while (gap > Math.PI * 2) gap -= Math.PI * 2;

  const otherLeg = sidewalkAtStart ? legB : legA;
  const distToLegRay = (px: number, pz: number, ox: number, oz: number, dx: number, dz: number): number => {
    const t = Math.max(0, (px - ox) * dx + (pz - oz) * dz);
    return Math.hypot(px - (ox + t * dx), pz - (oz + t * dz));
  };
  let startW = sidewalkWidthM;
  if (gap < 1.45) {
    const ix = srcX[0], iz = srcZ[0];
    const nx = srcNX[0], nz = srcNZ[0];
    const ox = srcX[pCount - 1], oz = srcZ[pCount - 1];
    const d0 = distToLegRay(ix, iz, ox, oz, otherLeg.dirX, otherLeg.dirZ);
    const d1 = distToLegRay(ix + nx * 0.25, iz + nz * 0.25, ox, oz, otherLeg.dirX, otherLeg.dirZ);
    if (
      d1 < d0 - 0.01 &&
      distToLegRay(ix + nx * sidewalkWidthM, iz + nz * sidewalkWidthM, ox, oz, otherLeg.dirX, otherLeg.dirZ) < sidewalkWidthM
    ) {
      let lo = 0;
      let hi = sidewalkWidthM;
      for (let it = 0; it < 8; it++) {
        const mid = 0.5 * (lo + hi);
        if (distToLegRay(ix + nx * mid, iz + nz * mid, ox, oz, otherLeg.dirX, otherLeg.dirZ) > mid) lo = mid;
        else hi = mid;
      }
      startW = Math.max(0.04, lo);
    }
  }
  if (startW < 0.22 && arcLen < 2.2) return null;

  const isAcute = gap < 1.05 || arcLen < 2.0;
  const leadIn = isAcute ? 0 : arcLen <= 6.0 ? 0 : Math.min(1.8, arcLen * 0.15);
  const taperEnd = isAcute
    ? arcLen
    : arcLen <= 6.0
      ? arcLen
      : Math.min(arcLen, leadIn + Math.max(4.5, Math.min(8.0, arcLen * 0.5)));
  const taperSpan = Math.max(0.2, taperEnd - leadIn);

  return { srcX, srcZ, srcNX, srcNZ, srcD, arcLen, startW, leadIn, taperEnd, taperSpan };
}

function sampleMixedCornerAtArc(
  info: MixedCornerTaperInfo,
  d: number
): { ix: number; iz: number; nx: number; nz: number; width: number } {
  const n = info.srcX.length;
  let ix: number, iz: number, nx: number, nz: number;
  if (d <= 0) {
    ix = info.srcX[0];
    iz = info.srcZ[0];
    nx = info.srcNX[0];
    nz = info.srcNZ[0];
  } else if (d >= info.arcLen) {
    ix = info.srcX[n - 1];
    iz = info.srcZ[n - 1];
    nx = info.srcNX[n - 1];
    nz = info.srcNZ[n - 1];
  } else {
    let lo = 0;
    while (lo < n - 2 && info.srcD[lo + 1] < d) lo++;
    const segLen = Math.max(1e-6, info.srcD[lo + 1] - info.srcD[lo]);
    const t = Math.max(0, Math.min(1, (d - info.srcD[lo]) / segLen));
    ix = info.srcX[lo] + (info.srcX[lo + 1] - info.srcX[lo]) * t;
    iz = info.srcZ[lo] + (info.srcZ[lo + 1] - info.srcZ[lo]) * t;
    nx = info.srcNX[lo] + (info.srcNX[lo + 1] - info.srcNX[lo]) * t;
    nz = info.srcNZ[lo] + (info.srcNZ[lo + 1] - info.srcNZ[lo]) * t;
    const nl = Math.hypot(nx, nz);
    if (nl > 1e-5) {
      nx /= nl;
      nz /= nl;
    } else {
      nx = info.srcNX[lo];
      nz = info.srcNZ[lo];
    }
  }
  const u = (d - info.leadIn) / info.taperSpan;
  const width = d >= info.taperEnd ? 0 : info.startW * (1 - smoothstep01Sw(u));
  return { ix, iz, nx, nz, width };
}

function appendTaperedCornerStripMm(
  info: MixedCornerTaperInfo,
  outPaths: IntPath[]
): void {
  const stepM = 0.8;
  const steps = Math.max(4, Math.ceil(info.taperEnd / stepM));
  for (let s = 0; s < steps; s++) {
    const d0 = (s / steps) * info.taperEnd;
    const d1 = ((s + 1) / steps) * info.taperEnd;
    const a = sampleMixedCornerAtArc(info, d0);
    const b = sampleMixedCornerAtArc(info, d1);
    const w0 = Math.max(0, a.width);
    const w1 = Math.max(0, b.width);
    if (w0 < 0.02 && w1 < 0.02) continue;
    // Slight inward overlap (-0.05 m) seals against the junction curb cleanly before fullAsphalt subtraction.
    const iax = a.ix - a.nx * 0.05;
    const iaz = a.iz - a.nz * 0.05;
    const ibx = b.ix - b.nx * 0.05;
    const ibz = b.iz - b.nz * 0.05;
    const oax = a.ix + a.nx * w0;
    const oaz = a.iz + a.nz * w0;
    const obx = b.ix + b.nx * w1;
    const obz = b.iz + b.nz * w1;
    const q = makeQuadMm(iax, iaz, oax, oaz, obx, obz, ibx, ibz);
    if (q) outPaths.push(q);
  }
}

function buildMixedCornerTaperList(
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  sidewalkWidthM: number
): MixedCornerTaperInfo[] {
  const list: MixedCornerTaperInfo[] = [];
  if (!junctions) return list;
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (classifyJunctionForSidewalk(j) !== 'mixed') continue;
    for (let ci = 0; ci < j.corners.length; ci++) {
      const info = buildMixedCornerTaperInfo(j, j.corners[ci], sidewalkWidthM);
      if (info) list.push(info);
    }
  }
  return list;
}

function evalMixedCornerCurbHeightM(
  x: number,
  z: number,
  tapers: ReadonlyArray<MixedCornerTaperInfo>,
  curbHeightM: number
): number | null {
  let bestD = Infinity;
  let bestH: number | null = null;
  for (let ti = 0; ti < tapers.length; ti++) {
    const info = tapers[ti];
    const n = info.srcX.length;
    for (let k = 0; k < n - 1; k++) {
      const ax = info.srcX[k], az = info.srcZ[k];
      const bx = info.srcX[k + 1], bz = info.srcZ[k + 1];
      const vx = bx - ax, vz = bz - az;
      const l2 = vx * vx + vz * vz;
      if (l2 < 1e-8) continue;
      let t = ((x - ax) * vx + (z - az) * vz) / l2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + vx * t;
      const pz = az + vz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d > info.startW + 0.35 || d >= bestD) continue;
      // Only match points on the outward side of the corner curve.
      const nx = info.srcNX[k] + (info.srcNX[k + 1] - info.srcNX[k]) * t;
      const nz = info.srcNZ[k] + (info.srcNZ[k + 1] - info.srcNZ[k]) * t;
      if ((x - px) * nx + (z - pz) * nz < -0.15) continue;
      const arcD = info.srcD[k] + (info.srcD[k + 1] - info.srcD[k]) * t;
      const u = (arcD - info.leadIn) / info.taperSpan;
      const w = arcD >= info.taperEnd ? 0 : info.startW * (1 - smoothstep01Sw(u));
      bestD = d;
      bestH = computeSmoothSidewalkCurbHeight(w, 1.0, curbHeightM);
    }
  }
  return bestH;
}

function collectPolysFromPolyTree(
  root: ClipperLib.PolyNode,
  out: NestedPolyMm[],
  minOuterMm2 = SW_MIN_POLY_AREA_MM2,
  minHoleMm2 = SW_MIN_HOLE_AREA_MM2
): void {
  const stack: ClipperLib.PolyNode[] = root.Childs().slice();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!node.IsHole()) {
      const outer = ensureOrientation(node.Contour(), true);
      const outerArea = ringSignedAreaMm2(outer);
      if (outerArea >= minOuterMm2) {
        const holes: IntPath[] = [];
        const childs = node.Childs();
        for (let i = 0; i < childs.length; i++) {
          const hNode = childs[i];
          const hole = ensureOrientation(hNode.Contour(), false);
          if (Math.abs(ringSignedAreaMm2(hole)) >= minHoleMm2) {
            holes.push(hole);
          }
          const grandChilds = hNode.Childs();
          for (let g = 0; g < grandChilds.length; g++) {
            stack.push(grandChilds[g]);
          }
        }
        out.push({ outer, holes });
      }
    } else {
      const childs = node.Childs();
      for (let i = 0; i < childs.length; i++) stack.push(childs[i]);
    }
  }
}

function unionPathsToPaths(paths: IntPath[]): IntPath[] {
  if (paths.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const sol: IntPath[] = [];
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    sol,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return sol;
}

function appendNeighborGroundRoads(
  neighborTiles: AndenesPlantaNeighborTiles | undefined,
  tileSizeM: number,
  maxBoundM: number,
  eligibleOut: IntPath[],
  allOut: IntPath[]
): void {
  if (!neighborTiles) return;
  const entries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
    [neighborTiles.north, 0, -tileSizeM],
    [neighborTiles.south, 0, tileSizeM],
    [neighborTiles.west, -tileSizeM, 0],
    [neighborTiles.east, tileSizeM, 0],
    [neighborTiles.nw, -tileSizeM, -tileSizeM],
    [neighborTiles.ne, tileSizeM, -tileSizeM],
    [neighborTiles.sw, -tileSizeM, tileSizeM],
    [neighborTiles.se, tileSizeM, tileSizeM],
  ];
  for (let ei = 0; ei < entries.length; ei++) {
    const [nt, ox, oz] = entries[ei];
    if (!nt || !nt.renderRoads) continue;
    for (let ri = 0; ri < nt.renderRoads.length; ri++) {
      const rd = nt.renderRoads[ri];
      if (rd.tunnel || rd.bridge || rd.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = rd.ptsDm;
      const n = pts.length >> 1;
      if (n < 2) continue;
      const halfW = Math.max(SW_MIN_HALF_WIDTH_M, rd.widthM * 0.5);
      const isElig = rd.roadClass >= 1 && rd.roadClass <= 3;
      const pad = halfW + 2.0;
      for (let k = 0; k < n - 1; k++) {
        const ax = pts[k * 2] * 0.1 + ox;
        const az = pts[k * 2 + 1] * 0.1 + oz;
        const bx = pts[(k + 1) * 2] * 0.1 + ox;
        const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
        if (Math.max(ax, bx) < -maxBoundM - pad || Math.min(ax, bx) > maxBoundM + pad) continue;
        if (Math.max(az, bz) < -maxBoundM - pad || Math.min(az, bz) > maxBoundM + pad) continue;
        const q = makeSegmentCapsulePathMm(ax, az, bx, bz, halfW);
        if (!q) continue;
        allOut.push(q);
        if (isElig) eligibleOut.push(q);
        if (n > 2 && k < n - 2) {
          const cap = makeRoundCapMm(bx, bz, halfW, 8);
          allOut.push(cap);
          if (isElig) eligibleOut.push(cap);
        }
      }
    }
  }
}

function getProfileDists(p: AndenesPlantaProfile): Float32Array {
  const anyP = p as AndenesPlantaProfile & { dists?: Float32Array };
  if (anyP.dists && anyP.dists.length === p.count) return anyP.dists;
  const dists = new Float32Array(p.count);
  for (let k = 1; k < p.count; k++) {
    dists[k] = dists[k - 1] + Math.hypot(p.xs[k] - p.xs[k - 1], p.zs[k] - p.zs[k - 1]);
  }
  return dists;
}

/**
 * Pure boolean sidewalk band builder using integer-mm ClipperLib operations:
 * `sidewalk = ((offset(eligibleAsphalt, widthM) ∪ taperedStrips) - fullAsphalt - exclusions) ∩ tileRect`.
 *
 * Subtracts exact rendered ground road quads, junctions, and neighbor ground roads (NOT
 * untrimmed `plantaUnificada` capsules) so trimmed road seams never leave bare-grass voids.
 * Mixed junctions (cls 1..3 meeting cls 4) and bridge abutments taper smoothly in width.
 */
export function computeAndenesPlantaPolygonsMm(input: BuildAndenesPlantaInput): NestedPolyMm[] {
  const {
    profiles,
    junctions,
    tileSizeM,
    neighborTiles,
    sidewalkWidthM = SW_DEFAULT_WIDTH_M,
    bridgeSidewalkWidthM = SW_DEFAULT_BRIDGE_SIDEWALK_WIDTH_M,
    bridgeParapetThicknessM = SW_DEFAULT_BRIDGE_PARAPET_THICKNESS_M,
  } = input;

  const halfM = tileSizeM * 0.5;
  const maxBoundM = halfM + SW_OFFSET_MARGIN_M;

  const eligiblePaths: IntPath[] = [];
  const fullAsphaltPaths: IntPath[] = [];
  const taperedBandPaths: IntPath[] = [];
  const exclusionMasks: IntPath[] = [];

  // 1. Add exact rendered ground road quads (lOff/rOff) so trimmed/mitered edges match 1:1.
  //    Eligible profiles approaching a connected bridge abutment emit exact tapered strips
  //    instead of full-width offset rectangles, with an outer wedge mask so adjacent segments
  //    do not spill past the bridge parapet width.
  const hasBridgeProfile = profiles.some((op) => op.isBridge && !op.road.tunnel && op.count >= 2);
  const profilesForBridgeCheck = hasBridgeProfile
    ? profiles.map((op) =>
        (op as { dists?: Float32Array }).dists ? op : { ...op, dists: getProfileDists(op) }
      )
    : null;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const isElig = isEligibleRoadClass(p.road.roadClass);
    const bridgeWMulFn =
      isElig && profilesForBridgeCheck
        ? buildBridgeApproachSidewalkWidthMulFn(
            i,
            profilesForBridgeCheck as never,
            true,
            bridgeSidewalkWidthM,
            bridgeParapetThicknessM,
            sidewalkWidthM
          )
        : null;
    const dists = bridgeWMulFn ? getProfileDists(p) : null;

    for (let k = 0; k < p.count - 1; k++) {
      const lx0 = p.xs[k] + p.lOffX[k];
      const lz0 = p.zs[k] + p.lOffZ[k];
      const rx0 = p.xs[k] + p.rOffX[k];
      const rz0 = p.zs[k] + p.rOffZ[k];
      const rx1 = p.xs[k + 1] + p.rOffX[k + 1];
      const rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
      const lx1 = p.xs[k + 1] + p.lOffX[k + 1];
      const lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
      const q = makeQuadMm(lx0, lz0, rx0, rz0, rx1, rz1, lx1, lz1);
      if (!q) continue;
      fullAsphaltPaths.push(q);
      if (!isElig) continue;

      if (bridgeWMulFn && dists) {
        const m0 = bridgeWMulFn(dists[k]);
        const m1 = bridgeWMulFn(dists[k + 1]);
        if (m0 < 0.999 || m1 < 0.999) {
          const w0 = sidewalkWidthM * m0;
          const w1 = sidewalkWidthM * m1;
          const lenL = Math.hypot(p.lOffX[k], p.lOffZ[k]) || 1;
          const lenR = Math.hypot(p.rOffX[k], p.rOffZ[k]) || 1;
          const lenL1 = Math.hypot(p.lOffX[k + 1], p.lOffZ[k + 1]) || 1;
          const lenR1 = Math.hypot(p.rOffX[k + 1], p.rOffZ[k + 1]) || 1;
          const lnx0 = p.lOffX[k] / lenL, lnz0 = p.lOffZ[k] / lenL;
          const rnx0 = p.rOffX[k] / lenR, rnz0 = p.rOffZ[k] / lenR;
          const lnx1 = p.lOffX[k + 1] / lenL1, lnz1 = p.lOffZ[k + 1] / lenL1;
          const rnx1 = p.rOffX[k + 1] / lenR1, rnz1 = p.rOffZ[k + 1] / lenR1;

          const lStrip = makeQuadMm(
            lx0, lz0,
            lx0 + lnx0 * w0, lz0 + lnz0 * w0,
            lx1 + lnx1 * w1, lz1 + lnz1 * w1,
            lx1, lz1
          );
          if (lStrip) taperedBandPaths.push(lStrip);
          const rStrip = makeQuadMm(
            rx0, rz0,
            rx1, rz1,
            rx1 + rnx1 * w1, rz1 + rnz1 * w1,
            rx0 + rnx0 * w0, rz0 + rnz0 * w0
          );
          if (rStrip) taperedBandPaths.push(rStrip);

          // Mask out the outer wedge between tapered width and full sidewalk width (+0.5 m margin).
          const outerPad = sidewalkWidthM + 0.55;
          const lMask = makeQuadMm(
            lx0 + lnx0 * (w0 + 0.01), lz0 + lnz0 * (w0 + 0.01),
            lx0 + lnx0 * outerPad, lz0 + lnz0 * outerPad,
            lx1 + lnx1 * outerPad, lz1 + lnz1 * outerPad,
            lx1 + lnx1 * (w1 + 0.01), lz1 + lnz1 * (w1 + 0.01)
          );
          if (lMask) exclusionMasks.push(lMask);
          const rMask = makeQuadMm(
            rx0 + rnx0 * (w0 + 0.01), rz0 + rnz0 * (w0 + 0.01),
            rx1 + rnx1 * (w1 + 0.01), rz1 + rnz1 * (w1 + 0.01),
            rx1 + rnx1 * outerPad, rz1 + rnz1 * outerPad,
            rx0 + rnx0 * outerPad, rz0 + rnz0 * outerPad
          );
          if (rMask) exclusionMasks.push(rMask);
          continue;
        }
      }
      eligiblePaths.push(q);
    }
  }

  // 2. Add exact rendered ground junction polygons.
  //    - Pure eligible junctions (all legs cls 1..3): offset whole junction polygon.
  //    - Mixed junctions (cls 1..3 meeting cls 4, no motorway): emit tapered corner strips
  //      and mask ineligible leg mouths so no blunt slab juts across cls 4 entrances.
  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const n = j.polyX.length;
      if (n < 3) continue;
      const path: IntPath = [];
      for (let i = 0; i < n; i++) {
        const X = toMm(j.polyX[i]);
        const Y = toMm(j.polyZ[i]);
        if (path.length === 0 || path[path.length - 1].X !== X || path[path.length - 1].Y !== Y) {
          path.push({ X, Y });
        }
      }
      if (path.length >= 2 && path[0].X === path[path.length - 1].X && path[0].Y === path[path.length - 1].Y) {
        path.pop();
      }
      if (path.length < 3) continue;
      const area = ringSignedAreaMm2(path);
      if (Math.abs(area) < 100) continue;
      const ccw = area > 0 ? path : path.slice().reverse();
      fullAsphaltPaths.push(ccw);

      const jKind = classifyJunctionForSidewalk(j);
      if (jKind === 'pure') {
        eligiblePaths.push(ccw);
      } else if (jKind === 'mixed') {
        for (let ci = 0; ci < j.corners.length; ci++) {
          const c = j.corners[ci];
          const legA = j.legs[c.legIndexA];
          const legB = j.legs[c.legIndexB];
          const eligA = isEligibleRoadClass(legA?.roadClass ?? 99);
          const eligB = isEligibleRoadClass(legB?.roadClass ?? 99);
          if (eligA && eligB) {
            for (let s = 0; s < c.ptsX.length - 1; s++) {
              const q = makeQuadMm(
                c.ptsX[s] - c.outNX[s] * 0.05, c.ptsZ[s] - c.outNZ[s] * 0.05,
                c.ptsX[s] + c.outNX[s] * sidewalkWidthM, c.ptsZ[s] + c.outNZ[s] * sidewalkWidthM,
                c.ptsX[s + 1] + c.outNX[s + 1] * sidewalkWidthM, c.ptsZ[s + 1] + c.outNZ[s + 1] * sidewalkWidthM,
                c.ptsX[s + 1] - c.outNX[s + 1] * 0.05, c.ptsZ[s + 1] - c.outNZ[s + 1] * 0.05
              );
              if (q) taperedBandPaths.push(q);
            }
          } else if (eligA !== eligB) {
            const info = buildMixedCornerTaperInfo(j, c, sidewalkWidthM);
            if (info) appendTaperedCornerStripMm(info, taperedBandPaths);
          }
        }
        // Mask out the front of every ineligible (cls=4/0) leg mouth so no adjacent eligible offset spills across it.
        const mouthPadOut = sidewalkWidthM + 0.6;
        const mouthPadSide = 0.55;
        for (let li = 0; li < j.legs.length; li++) {
          const leg = j.legs[li];
          if (isEligibleRoadClass(leg.roadClass)) continue;
          const hw = Math.max(1.5, (leg.widthM ?? 4.0) * 0.5) + mouthPadSide;
          const dx = leg.dirX;
          const dz = leg.dirZ;
          const px = -dz;
          const pz = dx;
          const mx = leg.cutX;
          const mz = leg.cutZ;
          const mQuad = makeQuadMm(
            mx - px * hw - dx * 0.25, mz - pz * hw - dz * 0.25,
            mx + px * hw - dx * 0.25, mz + pz * hw - dz * 0.25,
            mx + px * hw + dx * mouthPadOut, mz + pz * hw + dz * mouthPadOut,
            mx - px * hw + dx * mouthPadOut, mz - pz * hw + dz * mouthPadOut
          );
          if (mQuad) exclusionMasks.push(mQuad);
        }
      }
    }
  }

  // 3. Add neighbor ground roads ONLY to fullAsphaltPaths (subtraction mask), NOT eligiblePaths.
  // Offsetting neighbor-only roads across a tile border creates phantom sidewalk strips whose
  // heights cannot match the neighbor's conformed road profiles (causing I1/I2 border steps).
  appendNeighborGroundRoads(neighborTiles, tileSizeM, maxBoundM, [], fullAsphaltPaths);

  if (eligiblePaths.length === 0 && taperedBandPaths.length === 0) return [];

  // 4. Build combined sidewalk band = offset(eligibleAsphalt, sidewalkWidthM) ∪ taperedBandPaths.
  const combinedBandInputs: IntPath[] = [];
  if (eligiblePaths.length > 0) {
    const eligibleUnionRaw = unionPathsToPaths(eligiblePaths);
    if (eligibleUnionRaw.length > 0) {
      const eligibleClean = ClipperLib.Clipper.CleanPolygons(eligibleUnionRaw, SW_CLEAN_TOLERANCE_MM);
      const offset = new ClipperLib.ClipperOffset(1.25, 80);
      offset.AddPaths(
        eligibleClean,
        ClipperLib.JoinType.jtMiter,
        ClipperLib.EndType.etClosedPolygon
      );
      const bandPaths: IntPath[] = [];
      offset.Execute(bandPaths, Math.round(sidewalkWidthM * PLANTA_SCALE));
      for (let i = 0; i < bandPaths.length; i++) combinedBandInputs.push(bandPaths[i]);
    }
  }
  for (let i = 0; i < taperedBandPaths.length; i++) combinedBandInputs.push(taperedBandPaths[i]);
  if (combinedBandInputs.length === 0) return [];

  // 5. Subtract full asphalt union + taper/mouth exclusion masks.
  const bandUnion = unionPathsToPaths(combinedBandInputs);
  if (bandUnion.length === 0) return [];
  const subtractAll = unionPathsToPaths(
    exclusionMasks.length > 0 ? fullAsphaltPaths.concat(exclusionMasks) : fullAsphaltPaths
  );
  const diffClipper = new ClipperLib.Clipper();
  diffClipper.AddPaths(bandUnion, ClipperLib.PolyType.ptSubject, true);
  if (subtractAll.length > 0) {
    diffClipper.AddPaths(subtractAll, ClipperLib.PolyType.ptClip, true);
  }
  const diffPaths: IntPath[] = [];
  diffClipper.Execute(
    ClipperLib.ClipType.ctDifference,
    diffPaths,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  if (diffPaths.length === 0) return [];

  // 6. Intersect with exact tile bounds in integer mm to form clean tile seams.
  const halfMm = toMm(halfM);
  const tileRect: IntPath = [
    { X: -halfMm, Y: -halfMm },
    { X: halfMm, Y: -halfMm },
    { X: halfMm, Y: halfMm },
    { X: -halfMm, Y: halfMm },
  ];
  const cleanedDiff = ClipperLib.Clipper.CleanPolygons(diffPaths, SW_CLEAN_TOLERANCE_MM);
  const clipClipper = new ClipperLib.Clipper();
  clipClipper.AddPaths(cleanedDiff, ClipperLib.PolyType.ptSubject, true);
  clipClipper.AddPath(tileRect, ClipperLib.PolyType.ptClip, true);
  const polyTree = new ClipperLib.PolyTree();
  clipClipper.Execute(
    ClipperLib.ClipType.ctIntersection,
    polyTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );

  const nested: NestedPolyMm[] = [];
  collectPolysFromPolyTree(polyTree, nested);
  return nested;
}

function buildElevationSampler(
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  tileSizeM: number,
  sampleLocalHeightY: ((lx: number, lz: number) => number) | null | undefined,
  sampleSeamFieldY: ((lx: number, lz: number) => number) | null | undefined,
  curbHeightM: number,
  mixedCornerTapers: ReadonlyArray<MixedCornerTaperInfo>
): {
  evalSidewalkY: (x: number, z: number) => number;
  distToAsphaltEdge: (x: number, z: number) => number;
} {
  const tileHalfM = tileSizeM * 0.5;
  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const half = tileHalfM + 24.0;
  const dim = Math.max(1, Math.ceil((half * 2) / cellSize));
  const edgeBuckets: Array<EdgeRef[] | null> = new Array(dim * dim).fill(null);
  const juncBuckets: Array<ComputedJunction[] | null> = new Array(dim * dim).fill(null);

  // Exact border-crossing points along the 4 tile seam lines so adjacent tiles evaluate
  // identical sidewalk Y at every shared seam vertex (matching roads to < 1 cm).
  interface SeamCrossPt { along: number; y: number; elig: boolean }
  const seamEast: SeamCrossPt[] = [];
  const seamWest: SeamCrossPt[] = [];
  const seamSouth: SeamCrossPt[] = [];
  const seamNorth: SeamCrossPt[] = [];
  const recordEdgeSeamCrossings = (
    ax: number, az: number, ay: number,
    bx: number, bz: number, by: number,
    elig: boolean
  ) => {
    const checkAxis = (
      aPerp: number, bPerp: number, aAl: number, bAl: number,
      target: number, out: SeamCrossPt[]
    ) => {
      const da = aPerp - target;
      const db = bPerp - target;
      if (Math.abs(da) <= SW_SEAM_ENDPOINT_SNAP_M && Number.isFinite(ay)) {
        out.push({ along: aAl, y: ay, elig });
      }
      if (Math.abs(db) <= SW_SEAM_ENDPOINT_SNAP_M && Number.isFinite(by)) {
        out.push({ along: bAl, y: by, elig });
      }
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = -da / (db - da);
        const y = ay + (by - ay) * t;
        if (Number.isFinite(y)) {
          out.push({ along: aAl + (bAl - aAl) * t, y, elig });
        }
      }
    };
    checkAxis(ax, bx, az, bz, tileHalfM, seamEast);
    checkAxis(ax, bx, az, bz, -tileHalfM, seamWest);
    checkAxis(az, bz, ax, bx, tileHalfM, seamSouth);
    checkAxis(az, bz, ax, bx, -tileHalfM, seamNorth);
  };

  const insertEdge = (e: EdgeRef) => {
    const pad = 4.0;
    const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(e.ax, e.bx) - pad + half) * invCell)));
    const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(e.ax, e.bx) + pad + half) * invCell)));
    const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(e.az, e.bz) - pad + half) * invCell)));
    const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(e.az, e.bz) + pad + half) * invCell)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * dim + c;
        let b = edgeBuckets[idx];
        if (!b) {
          b = [];
          edgeBuckets[idx] = b;
        }
        b.push(e);
      }
    }
  };

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const isElig = p.road.roadClass >= 1 && p.road.roadClass <= 3;
    for (let k = 0; k < p.count - 1; k++) {
      const lax = p.xs[k] + p.lOffX[k];
      const laz = p.zs[k] + p.lOffZ[k];
      const lbx = p.xs[k + 1] + p.lOffX[k + 1];
      const lbz = p.zs[k + 1] + p.lOffZ[k + 1];
      const lvx = lbx - lax;
      const lvz = lbz - laz;
      const lLenSq = lvx * lvx + lvz * lvz;
      if (lLenSq > 1e-6) {
        insertEdge({
          ownerId: i,
          ax: lax, az: laz, ay: p.leftYs[k],
          bx: lbx, bz: lbz, by: p.leftYs[k + 1],
          vx: lvx, vz: lvz, invLenSq: 1 / lLenSq,
          isEligibleClass: isElig,
        });
      }
      const rax = p.xs[k] + p.rOffX[k];
      const raz = p.zs[k] + p.rOffZ[k];
      const rbx = p.xs[k + 1] + p.rOffX[k + 1];
      const rbz = p.zs[k + 1] + p.rOffZ[k + 1];
      const rvx = rbx - rax;
      const rvz = rbz - raz;
      const rLenSq = rvx * rvx + rvz * rvz;
      if (rLenSq > 1e-6) {
        insertEdge({
          ownerId: i,
          ax: rax, az: raz, ay: p.rightYs[k],
          bx: rbx, bz: rbz, by: p.rightYs[k + 1],
          vx: rvx, vz: rvz, invLenSq: 1 / rLenSq,
          isEligibleClass: isElig,
        });
      }
      // Record CENTERLINE border crossings (not curb-offset edges) because tile export snaps
      // the road centerline symmetrically to ±halfM on both tiles, whereas curb offsets shift
      // past the border on only one side.
      const cy0 = p.ys ? p.ys[k] : 0.5 * (p.leftYs[k] + p.rightYs[k]);
      const cy1 = p.ys ? p.ys[k + 1] : 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]);
      recordEdgeSeamCrossings(p.xs[k], p.zs[k], cy0, p.xs[k + 1], p.zs[k + 1], cy1, isElig);
    }
  }

  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const n = j.polyX.length;
      if (n < 3) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        if (j.polyX[i] < minX) minX = j.polyX[i];
        if (j.polyX[i] > maxX) maxX = j.polyX[i];
        if (j.polyZ[i] < minZ) minZ = j.polyZ[i];
        if (j.polyZ[i] > maxZ) maxZ = j.polyZ[i];
      }
      const pad = 4.0;
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((minX - pad + half) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((maxX + pad + half) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((minZ - pad + half) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((maxZ + pad + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let b = juncBuckets[idx];
          if (!b) {
            b = [];
            juncBuckets[idx] = b;
          }
          b.push(j);
        }
      }
      const jElig = junctionWantsSidewalkOffset(j);
      for (let i = 0; i < n; i++) {
        const k = (i + 1) % n;
        const ax = j.polyX[i];
        const az = j.polyZ[i];
        const bx = j.polyX[k];
        const bz = j.polyZ[k];
        if (
          Math.max(Math.abs(ax), Math.abs(bx)) >= tileHalfM - SW_SEAM_ENDPOINT_SNAP_M ||
          Math.max(Math.abs(az), Math.abs(bz)) >= tileHalfM - SW_SEAM_ENDPOINT_SNAP_M
        ) {
          recordEdgeSeamCrossings(
            ax, az, evalJunctionSurfaceY(j, ax, az),
            bx, bz, evalJunctionSurfaceY(j, bx, bz),
            jElig
          );
        }
      }
    }
  }

  const distToJunctionPoly = (x: number, z: number, j: ComputedJunction): number => {
    const n = j.polyX.length;
    let bestSq = Infinity;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = j.polyX[i];
      const az = j.polyZ[i];
      const vx = j.polyX[k] - ax;
      const vz = j.polyZ[k] - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((x - ax) * vx + (z - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = x - (ax + vx * t);
      const dz = z - (az + vz * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < bestSq) bestSq = d2;
    }
    return Math.sqrt(bestSq);
  };

  const sampleFallbackY = (x: number, z: number): number => {
    if (!sampleLocalHeightY) return curbHeightM;
    const h = sampleLocalHeightY(x, z);
    return (Number.isFinite(h) ? h : 0) + curbHeightM;
  };

  const gatherCandidates = (x: number, z: number): Array<{ d: number; y: number; elig: boolean }> => {
    const c = Math.max(0, Math.min(dim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((z + half) * invCell)));
    // Keep only the single closest hit per road profile / junction so IDW never
    // averages consecutive segments along the same road (which creates border tilt & hill sag).
    const bestByOwner = new Map<number, { d: number; y: number; elig: boolean }>();
    const eList = edgeBuckets[r * dim + c];
    if (eList) {
      for (let i = 0; i < eList.length; i++) {
        const e = eList[i];
        let t = ((x - e.ax) * e.vx + (z - e.az) * e.vz) * e.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = x - (e.ax + e.vx * t);
        const dz = z - (e.az + e.vz * t);
        const d = Math.hypot(dx, dz);
        if (d <= 4.5) {
          const y = e.ay + (e.by - e.ay) * t;
          if (Number.isFinite(y)) {
            const prev = bestByOwner.get(e.ownerId);
            if (!prev || d < prev.d) {
              bestByOwner.set(e.ownerId, { d, y, elig: e.isEligibleClass });
            }
          }
        }
      }
    }
    const jList = juncBuckets[r * dim + c];
    if (jList) {
      for (let i = 0; i < jList.length; i++) {
        const j = jList[i];
        const d = distToJunctionPoly(x, z, j);
        if (d <= 4.5) {
          const y = evalJunctionSurfaceY(j, x, z);
          if (Number.isFinite(y)) {
            const ownerId = -(i + 1) - (r * dim + c) * 1000;
            bestByOwner.set(ownerId, { d, y, elig: junctionWantsSidewalkOffset(j) });
          }
        }
      }
    }
    return [...bestByOwner.values()];
  };

  const pickSeamY = (pts: SeamCrossPt[], along: number): number | null => {
    let best: SeamCrossPt | null = null;
    let bestD = SW_SEAM_SEARCH_RADIUS_M;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const d = Math.abs(p.along - along);
      if (d < bestD - 1e-4 || (Math.abs(d - bestD) <= 1e-4 && best && p.elig && !best.elig)) {
        bestD = d;
        best = p;
      }
    }
    return best ? best.y : null;
  };

  const evalSidewalkY = (x: number, z: number): number => {
    // Check distance to the closest tile border and evaluate the world-symmetric continuous
    // road height field (fallback to seam crossings when no field sampler is provided).
    // Smoothstep over [0, SW_SEAM_BLEND_DIST_M] guarantees exact neighbor match at the border
    // with zero step-function jumps between nearby crossings (fixes I1).
    const dEast = Math.abs(tileHalfM - x);
    const dWest = Math.abs(x + tileHalfM);
    const dSouth = Math.abs(tileHalfM - z);
    const dNorth = Math.abs(z + tileHalfM);
    const minBorderD = Math.min(dEast, dWest, dSouth, dNorth);
    const localCurbH =
      mixedCornerTapers.length > 0
        ? (evalMixedCornerCurbHeightM(x, z, mixedCornerTapers, curbHeightM) ?? curbHeightM)
        : curbHeightM;
    let seamY: number | null = null;
    if (minBorderD < SW_SEAM_BLEND_DIST_M) {
      let crossY: number | null = null;
      if (minBorderD === dEast) crossY = pickSeamY(seamEast, z);
      else if (minBorderD === dWest) crossY = pickSeamY(seamWest, z);
      else if (minBorderD === dSouth) crossY = pickSeamY(seamSouth, x);
      else crossY = pickSeamY(seamNorth, x);
      let fieldY: number | null = null;
      if (sampleSeamFieldY) {
        const fy = sampleSeamFieldY(x, z);
        if (Number.isFinite(fy)) fieldY = fy;
      }
      // Prefer the world-symmetric smoothed road height field so neighbor tiles agree to <1 cm.
      // Only fall back to the actual border crossing Y when the road sits far (> 4 m) from the
      // smoothed terrain field (e.g., elevated/cut road corridor), avoiding a multi-meter cliff
      // at the tile edge while keeping the branch symmetric between both tiles.
      if (fieldY !== null && (crossY === null || Math.abs(fieldY - crossY) <= 4.0)) {
        seamY = fieldY;
      } else if (crossY !== null) {
        seamY = crossY;
      } else {
        seamY = fieldY;
      }
    }
    const rawCands = gatherCandidates(x, z);
    if (rawCands.length === 0) {
      if (seamY !== null) return seamY + localCurbH;
      return sampleFallbackY(x, z);
    }
    // Find the closest eligible (sidewalk-owning) candidate; ignore ineligible roads on a
    // different vertical tier (> 1.2 m away) so a lower alley/ramp cannot fold an upper street's
    // sidewalk edge downward along a retaining wall (keeps mixed at-grade junctions intact).
    let bestElig: { d: number; y: number; elig: boolean } | null = null;
    for (let i = 0; i < rawCands.length; i++) {
      const c = rawCands[i];
      if (!c.elig) continue;
      if (!bestElig || c.d < bestElig.d) bestElig = c;
    }
    const cands = bestElig
      ? rawCands.filter((c) => c.elig || Math.abs(c.y - bestElig!.y) <= 1.2)
      : rawCands;
    let best = cands[0];
    for (let i = 1; i < cands.length; i++) {
      const c = cands[i];
      if (c.d < best.d - 1e-4 || (Math.abs(c.d - best.d) <= 1e-4 && c.elig && !best.elig)) {
        best = c;
      }
    }
    const blendBand = best.d + 0.45;
    let wSum = 0;
    let ySum = 0;
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      if (c.d > blendBand) continue;
      if (Math.abs(c.y - best.y) > 1.2) continue;
      const w = 1 / ((c.d + 0.15) * (c.d + 0.15));
      wSum += w;
      ySum += w * c.y;
    }
    const interiorY = wSum > 0 ? ySum / wSum : best.y;
    if (seamY !== null && minBorderD < SW_SEAM_BLEND_DIST_M) {
      if (minBorderD <= SW_TILE_BORDER_EPS_M) {
        return seamY + localCurbH;
      }
      const u = minBorderD / SW_SEAM_BLEND_DIST_M;
      const t = u * u * (3 - 2 * u);
      const blended = seamY * (1 - t) + interiorY * t;
      return (Number.isFinite(blended) ? blended : 0) + localCurbH;
    }
    return (Number.isFinite(interiorY) ? interiorY : 0) + localCurbH;
  };

  const distToAsphaltEdge = (x: number, z: number): number => {
    const cands = gatherCandidates(x, z);
    let best = Infinity;
    for (let i = 0; i < cands.length; i++) {
      if (cands[i].d < best) best = cands[i].d;
    }
    return best;
  };

  return { evalSidewalkY, distToAsphaltEdge };
}

/**
 * Subdivides a ring with max step `maxEdgeM`. For axis-aligned edges lying on a
 * cell/tile grid line (e.g. x = k * cellSize or x = ±halfM), stations are snapped
 * to exact `SW_SEAM_GRID_M` multiples so adjacent cells and adjacent tiles share
 * identical vertices with zero T-junctions.
 */
function subdivideRingLocalM(
  path: IntPath,
  maxEdgeM: number,
  worldCenterX: number,
  worldCenterZ: number,
  snapLineMm?: (valMm: number, isX: boolean) => boolean,
  borderHalfMm?: number
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = path.length;
  const inv = 1 / PLANTA_SCALE;
  const pushPt = (px: number, pz: number) => {
    if (
      out.length === 0 ||
      Math.hypot(px - out[out.length - 1][0], pz - out[out.length - 1][1]) >= 0.03
    ) {
      out.push([px, pz]);
    }
  };
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const ax = a.X * inv;
    const az = a.Y * inv;
    const bx = b.X * inv;
    const bz = b.Y * inv;
    pushPt(ax, az);

    if (snapLineMm && a.X === b.X && snapLineMm(a.X, true)) {
      const isTileBorder = borderHalfMm !== undefined && Math.abs(Math.abs(a.X) - borderHalfMm) <= 2;
      const step = isTileBorder ? SW_SEAM_BORDER_GRID_M : SW_SEAM_GRID_M;
      const z0 = a.Y * inv + worldCenterZ;
      const z1 = b.Y * inv + worldCenterZ;
      if (Math.abs(z1 - z0) > SW_SEAM_END_MARGIN_M * 2) {
        const dir = z1 > z0 ? 1 : -1;
        const first = dir > 0
          ? Math.floor(z0 / step) * step + step
          : Math.ceil(z0 / step) * step - step;
        for (let wz = first; dir > 0 ? wz < z1 - SW_SEAM_END_MARGIN_M : wz > z1 + SW_SEAM_END_MARGIN_M; wz += dir * step) {
          if (Math.abs(wz - z0) >= SW_SEAM_END_MARGIN_M) {
            pushPt(ax, wz - worldCenterZ);
          }
        }
      }
      continue;
    }
    if (snapLineMm && a.Y === b.Y && snapLineMm(a.Y, false)) {
      const isTileBorder = borderHalfMm !== undefined && Math.abs(Math.abs(a.Y) - borderHalfMm) <= 2;
      const step = isTileBorder ? SW_SEAM_BORDER_GRID_M : SW_SEAM_GRID_M;
      const x0 = a.X * inv + worldCenterX;
      const x1 = b.X * inv + worldCenterX;
      if (Math.abs(x1 - x0) > SW_SEAM_END_MARGIN_M * 2) {
        const dir = x1 > x0 ? 1 : -1;
        const first = dir > 0
          ? Math.floor(x0 / step) * step + step
          : Math.ceil(x0 / step) * step - step;
        for (let wx = first; dir > 0 ? wx < x1 - SW_SEAM_END_MARGIN_M : wx > x1 + SW_SEAM_END_MARGIN_M; wx += dir * step) {
          if (Math.abs(wx - x0) >= SW_SEAM_END_MARGIN_M) {
            pushPt(wx - worldCenterX, az);
          }
        }
      }
      continue;
    }

    const len = Math.hypot(bx - ax, bz - az);
    const steps = len > maxEdgeM ? Math.ceil(len / maxEdgeM) : 1;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      pushPt(ax + (bx - ax) * t, az + (bz - az) * t);
    }
  }
  if (
    out.length >= 2 &&
    Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 0.03
  ) {
    out.pop();
  }
  return out;
}

function isSameTileBorderEdge(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfM: number
): boolean {
  const lim = halfM - SW_TILE_BORDER_EPS_M;
  if (Math.abs(ax) >= lim && Math.abs(bx) >= lim && Math.sign(ax) === Math.sign(bx)) return true;
  if (Math.abs(az) >= lim && Math.abs(bz) >= lim && Math.sign(az) === Math.sign(bz)) return true;
  return false;
}

function emitTopTri(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): void {
  if (
    !Number.isFinite(ay) ||
    !Number.isFinite(by) ||
    !Number.isFinite(cy)
  ) {
    return;
  }
  const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const areaXZ = Math.abs(crossY) * 0.5;
  if (areaXZ < SW_MIN_TRI_AREA_XZ) return;
  if (areaXZ < SW_COLLINEAR_SLIVER_AREA_XZ) {
    const maxEdge = Math.max(
      Math.hypot(bx - ax, bz - az),
      Math.hypot(cx - bx, cz - bz),
      Math.hypot(ax - cx, az - cz)
    );
    if (maxEdge > 1e-4 && (2 * areaXZ) / maxEdge < SW_COLLINEAR_SLIVER_MAX_H_M) return;
  }
  const p = crossY >= 0 ? [ax, ay, az, bx, by, bz, cx, cy, cz] : [ax, ay, az, cx, cy, cz, bx, by, bz];
  const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
  const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz);
  if (nl > 1e-6) {
    nx /= nl;
    ny /= nl;
    nz /= nl;
  } else {
    nx = 0; ny = 1; nz = 0;
  }
  if (ny < 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }
  const [r, g, b] = SW_COLOR_TOP;
  buf.pos.push(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8]);
  buf.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  buf.uv.push(
    p[0] * 0.25, p[2] * 0.25,
    p[3] * 0.25, p[5] * 0.25,
    p[6] * 0.25, p[8] * 0.25
  );
  buf.col.push(r, g, b, r, g, b, r, g, b);
}

function emitVerticalEdgeQuad(
  buf: ArchLayerBuffer,
  ax: number, aTopY: number, aBotY: number, az: number,
  bx: number, bTopY: number, bBotY: number, bz: number,
  outNX: number, outNZ: number,
  u0: number, u1: number,
  color: readonly [number, number, number]
): void {
  if (!Number.isFinite(aTopY) || !Number.isFinite(bTopY)) return;
  if (aTopY <= aBotY + 1e-4 && bTopY <= bBotY + 1e-4) return;
  const [r, g, b] = color;
  const dot = -(bz - az) * outNX + (bx - ax) * outNZ;
  if (dot >= 0) {
    buf.pos.push(ax, aBotY, az, bx, bBotY, bz, bx, bTopY, bz);
    buf.pos.push(ax, aBotY, az, bx, bTopY, bz, ax, aTopY, az);
    buf.uv.push(0, u0, 0, u1, 0.12, u1, 0, u0, 0.12, u1, 0.12, u0);
  } else {
    buf.pos.push(ax, aBotY, az, bx, bTopY, bz, bx, bBotY, bz);
    buf.pos.push(ax, aBotY, az, ax, aTopY, az, bx, bTopY, bz);
    buf.uv.push(0, u0, 0.12, u1, 0, u1, 0, u0, 0.12, u0, 0.12, u1);
  }
  for (let i = 0; i < 6; i++) {
    buf.norm.push(outNX, 0, outNZ);
    buf.col.push(r, g, b);
  }
}

function ringToFloat32LocalM(path: IntPath): Float32Array {
  const out = new Float32Array(path.length * 2);
  const inv = 1 / PLANTA_SCALE;
  for (let i = 0; i < path.length; i++) {
    out[i * 2] = path[i].X * inv;
    out[i * 2 + 1] = path[i].Y * inv;
  }
  return out;
}

function computePathBBoxMm(path: IntPath): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (p.X < minX) minX = p.X;
    if (p.X > maxX) maxX = p.X;
    if (p.Y < minY) minY = p.Y;
    if (p.Y > maxY) maxY = p.Y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Conformal short-diagonal edge flip over a 2D triangulation indexed into `verts`.
 * Only flips strictly-convex interior quads where the new diagonal is strictly shorter,
 * so total squared edge length decreases monotonically (guaranteed termination),
 * polygon boundaries & vertex heights are 100% untouched, and skinny ear-clip diagonals
 * become compact cross-strip triangles.
 */
function flipLongInteriorDiagonals(verts: ReadonlyArray<[number, number]>, tris: number[][]): void {
  const nTris = tris.length;
  if (nTris < 2) return;
  const maxPasses = 4;
  const orient = (a: number, b: number, c: number): number => {
    const va = verts[a], vb = verts[b], vc = verts[c];
    return (vb[0] - va[0]) * (vc[1] - va[1]) - (vb[1] - va[1]) * (vc[0] - va[0]);
  };
  const d2 = (a: number, b: number): number => {
    const dx = verts[b][0] - verts[a][0];
    const dz = verts[b][1] - verts[a][1];
    return dx * dx + dz * dz;
  };
  const edgeKey = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);

  // Normalize all triangles to positive orientation once for clean convex quad checks.
  for (let i = 0; i < nTris; i++) {
    const t = tris[i];
    if (orient(t[0], t[1], t[2]) < 0) {
      const tmp = t[1];
      t[1] = t[2];
      t[2] = tmp;
    }
  }

  for (let pass = 0; pass < maxPasses; pass++) {
    const adj = new Map<string, number[]>();
    for (let ti = 0; ti < nTris; ti++) {
      const t = tris[ti];
      for (let e = 0; e < 3; e++) {
        const k = edgeKey(t[e], t[(e + 1) % 3]);
        let list = adj.get(k);
        if (!list) {
          list = [ti];
          adj.set(k, list);
        } else {
          list.push(ti);
        }
      }
    }
    let flipped = 0;
    const touched = new Uint8Array(nTris);
    for (const [, list] of adj) {
      if (list.length !== 2) continue;
      const t0i = list[0];
      const t1i = list[1];
      if (touched[t0i] || touched[t1i]) continue;
      const t0 = tris[t0i];
      const t1 = tris[t1i];
      // Find shared edge (a, b) and opposite vertices c (in t0), d (in t1).
      let a = -1, b = -1, c = -1, d = -1;
      for (let e = 0; e < 3; e++) {
        const u = t0[e];
        const v = t0[(e + 1) % 3];
        if (t1.includes(u) && t1.includes(v)) {
          a = u;
          b = v;
          c = t0[(e + 2) % 3];
          break;
        }
      }
      if (a < 0) continue;
      for (let e = 0; e < 3; e++) {
        if (t1[e] !== a && t1[e] !== b) {
          d = t1[e];
          break;
        }
      }
      if (d < 0 || d === c) continue;
      // Only flip if new diagonal (c, d) is strictly shorter than shared diagonal (a, b).
      if (d2(c, d) >= d2(a, b) - 1e-4) continue;
      // Ensure quad (a, d, b, c) is strictly convex (both new triangles keep positive orientation).
      const o0 = orient(c, a, d);
      const o1 = orient(d, b, c);
      if (o0 <= 1e-6 || o1 <= 1e-6) continue;
      tris[t0i] = [c, a, d];
      tris[t1i] = [d, b, c];
      touched[t0i] = 1;
      touched[t1i] = 1;
      flipped++;
    }
    if (flipped === 0) break;
  }
}

/**
 * Generates experimental ground sidewalks directly from the unified asphalt footprint
 * (`andén = offset(eligibleAsphalt, 2 m) - fullAsphalt`) clipped to the tile bounds.
 * Top surfaces are clipped to a world-aligned 12 m cell grid before triangulation so no
 * long diagonal triangles sag across hills, while keeping cell/tile seams T-junction-free.
 * Elevations are sampled strictly from the existing elevation stage (`profiles` & `junctions`).
 */
export function buildAndenesFromPlanta(input: BuildAndenesPlantaInput): BuildAndenesPlantaResult {
  const nested = input.precomputedNestedMm ?? computeAndenesPlantaPolygonsMm(input);
  if (nested.length === 0) {
    return { geometry: null, polygons: [], totalAreaM2: 0 };
  }

  const curbHeightM = input.sidewalkCurbHeightM ?? SW_DEFAULT_CURB_HEIGHT_M;
  const skirtDropM = input.sidewalkSkirtDropM ?? SW_DEFAULT_SKIRT_DROP_M;
  const sidewalkWidthM = input.sidewalkWidthM ?? SW_DEFAULT_WIDTH_M;
  const halfM = input.tileSizeM * 0.5;
  const halfMm = toMm(halfM);
  const worldCenterX = input.tileCenterX ?? input.plantaUnificada?.tileCenterX ?? 0;
  const worldCenterZ = input.tileCenterZ ?? input.plantaUnificada?.tileCenterZ ?? 0;
  const nearWallFn = input.nearWallFn ?? null;
  const mixedCornerTapers = buildMixedCornerTaperList(input.junctions, sidewalkWidthM);

  const { evalSidewalkY, distToAsphaltEdge } = buildElevationSampler(
    input.profiles,
    input.junctions,
    input.tileSizeM,
    input.sampleLocalHeightY,
    input.sampleSeamFieldY,
    curbHeightM,
    mixedCornerTapers
  );

  const buf: ArchLayerBuffer = { pos: [], norm: [], uv: [], col: [], matParams: [] };
  const outPolys: AndenesPlantaPolygon[] = [];
  let totalAreaM2 = 0;

  const yCache = new Map<string, number>();
  const getY = (x: number, z: number): number => {
    const key = `${Math.round(x * 1000)}_${Math.round(z * 1000)}`;
    const hit = yCache.get(key);
    if (hit !== undefined) return hit;
    const y = evalSidewalkY(x, z);
    yCache.set(key, y);
    return y;
  };

  // Bucket un-gridded nested polygons into world-aligned SW_CELL_SIZE_M cells for bounded triangulation.
  const cellMm = SW_CELL_SIZE_M * PLANTA_SCALE;
  const cxMin = Math.floor(-halfM / SW_CELL_SIZE_M);
  const cxMax = Math.ceil(halfM / SW_CELL_SIZE_M) - 1;
  const czMin = Math.floor(-halfM / SW_CELL_SIZE_M);
  const czMax = Math.ceil(halfM / SW_CELL_SIZE_M) - 1;
  const cellPolys = new Map<string, NestedPolyMm[]>();

  const emitRingEdges = (ring: Array<[number, number]>, isHole: boolean) => {
    let vDist = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.02) continue;
      const v0 = vDist * 0.25;
      vDist += len;
      const v1 = vDist * 0.25;
      if (isSameTileBorderEdge(a[0], a[1], b[0], b[1], halfM)) continue;
      const mx = 0.5 * (a[0] + b[0]);
      const mz = 0.5 * (a[1] + b[1]);
      if (nearWallFn && (nearWallFn(a[0], a[1]) || nearWallFn(b[0], b[1]) || nearWallFn(mx, mz))) continue;

      const outNX = dz / len;
      const outNZ = -dx / len;
      const aTop = getY(a[0], a[1]);
      const bTop = getY(b[0], b[1]);
      const isCurb = isHole || distToAsphaltEdge(mx, mz) <= SW_CURB_DETECT_DIST_M;
      if (isCurb) {
        const drop = curbHeightM + 0.15;
        emitVerticalEdgeQuad(
          buf,
          a[0], aTop, aTop - drop, a[1],
          b[0], bTop, bTop - drop, b[1],
          outNX, outNZ,
          v0, v1,
          SW_COLOR_CURB
        );
      } else {
        emitVerticalEdgeQuad(
          buf,
          a[0], aTop, aTop - skirtDropM, a[1],
          b[0], bTop, bTop - skirtDropM, b[1],
          outNX, outNZ,
          v0, v1,
          SW_COLOR_SKIRT
        );
      }
    }
  };

  const snapTileBorderMm = (valMm: number): boolean => Math.abs(Math.abs(valMm) - halfMm) <= 2;

  for (let pi = 0; pi < nested.length; pi++) {
    const poly = nested[pi];
    let areaMm2 = ringSignedAreaMm2(poly.outer);
    for (let hi = 0; hi < poly.holes.length; hi++) {
      areaMm2 -= Math.abs(ringSignedAreaMm2(poly.holes[hi]));
    }
    const areaM2 = Math.max(0, areaMm2 / (PLANTA_SCALE * PLANTA_SCALE));
    totalAreaM2 += areaM2;
    outPolys.push({
      outerLocalM: ringToFloat32LocalM(poly.outer),
      holesLocalM: poly.holes.map(ringToFloat32LocalM),
      areaM2,
    });

    // Curb / skirt vertical faces come ONLY from the un-gridded outer/hole rings (never internal cell cuts).
    emitRingEdges(subdivideRingLocalM(poly.outer, SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapTileBorderMm, halfMm), false);
    for (let hi = 0; hi < poly.holes.length; hi++) {
      emitRingEdges(subdivideRingLocalM(poly.holes[hi], SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapTileBorderMm, halfMm), true);
    }

    const bb = computePathBBoxMm(poly.outer);
    const c0 = Math.max(cxMin, Math.floor(bb.minX / cellMm));
    const c1 = Math.min(cxMax, Math.floor(bb.maxX / cellMm));
    const r0 = Math.max(czMin, Math.floor(bb.minY / cellMm));
    const r1 = Math.min(czMax, Math.floor(bb.maxY / cellMm));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = `${c}_${r}`;
        let list = cellPolys.get(key);
        if (!list) {
          list = [];
          cellPolys.set(key, list);
        }
        list.push(poly);
      }
    }
  }

  // Triangulate each occupied cell independently against its exact local rectangle.
  for (const [key, polys] of cellPolys) {
    const sep = key.indexOf('_');
    const c = Number(key.slice(0, sep));
    const r = Number(key.slice(sep + 1));
    const x0 = Math.max(-halfMm, c * cellMm);
    const x1 = Math.min(halfMm, (c + 1) * cellMm);
    const z0 = Math.max(-halfMm, r * cellMm);
    const z1 = Math.min(halfMm, (r + 1) * cellMm);
    if (x1 <= x0 || z1 <= z0) continue;

    const cellRect: IntPath = [
      { X: x0, Y: z0 },
      { X: x1, Y: z0 },
      { X: x1, Y: z1 },
      { X: x0, Y: z1 },
    ];
    const clipper = new ClipperLib.Clipper();
    for (let i = 0; i < polys.length; i++) {
      clipper.AddPath(polys[i].outer, ClipperLib.PolyType.ptSubject, true);
      for (let hi = 0; hi < polys[i].holes.length; hi++) {
        clipper.AddPath(polys[i].holes[hi], ClipperLib.PolyType.ptSubject, true);
      }
    }
    clipper.AddPath(cellRect, ClipperLib.PolyType.ptClip, true);
    const cellTree = new ClipperLib.PolyTree();
    clipper.Execute(
      ClipperLib.ClipType.ctIntersection,
      cellTree,
      ClipperLib.PolyFillType.pftNonZero,
      ClipperLib.PolyFillType.pftNonZero
    );

    const cellNested: NestedPolyMm[] = [];
    collectPolysFromPolyTree(cellTree, cellNested, 25_000, 10_000);
    if (cellNested.length === 0) continue;

    const snapCellEdgeMm = (valMm: number, isX: boolean): boolean =>
      isX ? Math.abs(valMm - x0) <= 2 || Math.abs(valMm - x1) <= 2 : Math.abs(valMm - z0) <= 2 || Math.abs(valMm - z1) <= 2;

    for (let i = 0; i < cellNested.length; i++) {
      const cp = cellNested[i];
      const outerPts = subdivideRingLocalM(cp.outer, SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapCellEdgeMm, halfMm);
      if (outerPts.length < 3) continue;
      const holesPts: Array<Array<[number, number]>> = [];
      for (let hi = 0; hi < cp.holes.length; hi++) {
        const hp = subdivideRingLocalM(cp.holes[hi], SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapCellEdgeMm, halfMm);
        if (hp.length >= 3) holesPts.push(hp);
      }

      const contourV2 = outerPts.map(([x, z]) => new THREE.Vector2(x, z));
      const holesV2 = holesPts.map((h) => h.map(([x, z]) => new THREE.Vector2(x, z)));
      const allVerts: Array<[number, number]> = [...outerPts];
      for (let hi = 0; hi < holesPts.length; hi++) {
        for (let vi = 0; vi < holesPts[hi].length; vi++) {
          allVerts.push(holesPts[hi][vi]);
        }
      }

      let tris: number[][];
      try {
        tris = THREE.ShapeUtils.triangulateShape(contourV2, holesV2);
      } catch {
        continue;
      }
      flipLongInteriorDiagonals(allVerts, tris);

      const vertYs = new Float64Array(allVerts.length);
      for (let vi = 0; vi < allVerts.length; vi++) {
        vertYs[vi] = getY(allVerts[vi][0], allVerts[vi][1]);
      }

      for (let ti = 0; ti < tris.length; ti++) {
        const [ia, ib, ic] = tris[ti];
        const a = allVerts[ia];
        const b = allVerts[ib];
        const cPt = allVerts[ic];
        emitTopTri(buf, a[0], vertYs[ia], a[1], b[0], vertYs[ib], b[1], cPt[0], vertYs[ic], cPt[1]);
      }
    }
  }

  if (buf.pos.length === 0) {
    return { geometry: null, polygons: outPolys, totalAreaM2 };
  }
  return {
    geometry: {
      positions: new Float32Array(buf.pos),
      normals: new Float32Array(buf.norm),
      uvs: new Float32Array(buf.uv),
      colors: new Float32Array(buf.col),
    },
    polygons: outPolys,
    totalAreaM2,
  };
}

export interface RetainingWallPolylineLike {
  kind: 'cut' | 'fill';
  closed: boolean;
  xs: Float32Array;
  zs: Float32Array;
  nxs: Float32Array;
  nzs: Float32Array;
  yTops: Float32Array;
  yBots: Float32Array;
  lengthM: number;
  sourceRoadOsmIds: number[];
  /** True for vertical retaining walls excavated along depressed (`hunde`) roads. */
  isTrench?: boolean;
}

interface ExtBoundarySeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  vx: number;
  vz: number;
  invLenSq: number;
  nx: number;
  nz: number;
}

/**
 * Derives retaining wall positions directly from the exterior boundary of the unified
 * road + junction + new-sidewalk footprint (`andenesPlanta`) in experimental mode:
 * - Snaps wall vertices onto the nearest true exterior edge within `snapMaxDistM`.
 * - Clips out any vertex/run strictly inside the footprint (> `interiorInsetM`) so no wall
 *   ever crosses a sidewalk, road, or junction.
 * - Discards resulting open sub-runs shorter than `minLengthM`.
 * Also returns a `hitsSurface` checker for the mesh builder that uses the same unified footprint.
 */
export function alignAndClipWallsToFootprint<T extends RetainingWallPolylineLike>(
  wallPolylines: ReadonlyArray<T>,
  andenesNestedMm: ReadonlyArray<NestedPolyMm>,
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  tileSizeM: number,
  minLengthM = 8.0,
  snapMaxDistM = 3.2,
  interiorInsetM = 0.22
): {
  polylines: T[];
  hitsSurface: (x: number, z: number, excludeOsmIds: ReadonlyArray<number>) => boolean;
} {
  const halfM = tileSizeM * 0.5;
  const footInputs: IntPath[] = [];

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    for (let k = 0; k < p.count - 1; k++) {
      const q = makeQuadMm(
        p.xs[k] + p.lOffX[k], p.zs[k] + p.lOffZ[k],
        p.xs[k] + p.rOffX[k], p.zs[k] + p.rOffZ[k],
        p.xs[k + 1] + p.rOffX[k + 1], p.zs[k + 1] + p.rOffZ[k + 1],
        p.xs[k + 1] + p.lOffX[k + 1], p.zs[k + 1] + p.lOffZ[k + 1]
      );
      if (q) footInputs.push(q);
    }
  }
  if (junctions) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const n = j.polyX.length;
      if (n < 3) continue;
      const path: IntPath = [];
      for (let i = 0; i < n; i++) {
        const X = toMm(j.polyX[i]);
        const Y = toMm(j.polyZ[i]);
        if (path.length === 0 || path[path.length - 1].X !== X || path[path.length - 1].Y !== Y) {
          path.push({ X, Y });
        }
      }
      if (path.length >= 2 && path[0].X === path[path.length - 1].X && path[0].Y === path[path.length - 1].Y) {
        path.pop();
      }
      if (path.length < 3) continue;
      const area = ringSignedAreaMm2(path);
      if (Math.abs(area) < 100) continue;
      footInputs.push(area > 0 ? path : path.slice().reverse());
    }
  }
  for (let i = 0; i < andenesNestedMm.length; i++) {
    const poly = andenesNestedMm[i];
    footInputs.push(poly.outer);
    for (let hi = 0; hi < poly.holes.length; hi++) footInputs.push(poly.holes[hi]);
  }

  if (footInputs.length === 0) {
    return { polylines: wallPolylines.slice(), hitsSurface: () => false };
  }

  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(footInputs, ClipperLib.PolyType.ptSubject, true);
  const footTree = new ClipperLib.PolyTree();
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    footTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  const footNested: NestedPolyMm[] = [];
  collectPolysFromPolyTree(footTree, footNested, 10_000, 10_000);
  if (footNested.length === 0) {
    return { polylines: wallPolylines.slice(), hitsSurface: () => false };
  }

  // Extract all exterior boundary segments (excluding tile-border edges) into a fast spatial grid.
  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const padHalf = halfM + 24.0;
  const dim = Math.max(1, Math.ceil((padHalf * 2) / cellSize));
  const segBuckets: Array<ExtBoundarySeg[] | null> = new Array(dim * dim).fill(null);
  const invScale = 1 / PLANTA_SCALE;

  const insertSeg = (seg: ExtBoundarySeg) => {
    const pad = snapMaxDistM + 0.5;
    const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(seg.ax, seg.bx) - pad + padHalf) * invCell)));
    const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(seg.ax, seg.bx) + pad + padHalf) * invCell)));
    const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(seg.az, seg.bz) - pad + padHalf) * invCell)));
    const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(seg.az, seg.bz) + pad + padHalf) * invCell)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * dim + c;
        let b = segBuckets[idx];
        if (!b) {
          b = [];
          segBuckets[idx] = b;
        }
        b.push(seg);
      }
    }
  };

  const addRingSegs = (ring: IntPath) => {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const ax = a.X * invScale;
      const az = a.Y * invScale;
      const bx = b.X * invScale;
      const bz = b.Y * invScale;
      if (isSameTileBorderEdge(ax, az, bx, bz, halfM)) continue;
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-6) continue;
      const len = Math.sqrt(lenSq);
      // CCW outer / CW hole: outward normal points to the right of (vx, vz) -> (vz/len, -vx/len).
      insertSeg({
        ax, az, bx, bz, vx, vz, invLenSq: 1 / lenSq,
        nx: vz / len, nz: -vx / len,
      });
    }
  };

  // Spatial bucket of footprint polygons for fast point-in-footprint checks.
  interface FootPolyBBox {
    poly: NestedPolyMm;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }
  const polyBoxes: FootPolyBBox[] = [];
  for (let i = 0; i < footNested.length; i++) {
    const fp = footNested[i];
    addRingSegs(fp.outer);
    for (let hi = 0; hi < fp.holes.length; hi++) addRingSegs(fp.holes[hi]);
    const bb = computePathBBoxMm(fp.outer);
    polyBoxes.push({
      poly: fp,
      minX: bb.minX * invScale,
      maxX: bb.maxX * invScale,
      minZ: bb.minY * invScale,
      maxZ: bb.maxY * invScale,
    });
  }

  const findClosestBoundary = (
    x: number,
    z: number,
    maxDist: number
  ): { x: number; z: number; nx: number; nz: number; dist: number } | null => {
    const c = Math.max(0, Math.min(dim - 1, Math.floor((x + padHalf) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((z + padHalf) * invCell)));
    const list = segBuckets[r * dim + c];
    if (!list) return null;
    let bestD = maxDist;
    let best: { x: number; z: number; nx: number; nz: number; dist: number } | null = null;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      let t = ((x - s.ax) * s.vx + (z - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = s.ax + s.vx * t;
      const cz = s.az + s.vz * t;
      const d = Math.hypot(x - cx, z - cz);
      if (d <= bestD) {
        bestD = d;
        best = { x: cx, z: cz, nx: s.nx, nz: s.nz, dist: d };
      }
    }
    return best;
  };

  const isStrictlyInsideFootprint = (x: number, z: number, insetM: number): boolean => {
    const xm = toMm(x);
    const zm = toMm(z);
    let inside = false;
    for (let i = 0; i < polyBoxes.length; i++) {
      const pb = polyBoxes[i];
      if (x < pb.minX || x > pb.maxX || z < pb.minZ || z > pb.maxZ) continue;
      if (ClipperLib.Clipper.PointInPolygon({ X: xm, Y: zm }, pb.poly.outer) === 1) {
        let inHole = false;
        for (let hi = 0; hi < pb.poly.holes.length; hi++) {
          if (ClipperLib.Clipper.PointInPolygon({ X: xm, Y: zm }, pb.poly.holes[hi]) === 1) {
            inHole = true;
            break;
          }
        }
        if (!inHole) {
          inside = true;
          break;
        }
      }
    }
    if (!inside) return false;
    if (insetM <= 0) return true;
    const hit = findClosestBoundary(x, z, insetM);
    return hit === null;
  };

  const hitsSurface = (x: number, z: number, _excludeOsmIds: ReadonlyArray<number>): boolean =>
    isStrictlyInsideFootprint(x, z, interiorInsetM);

  const out: T[] = [];
  for (let pi = 0; pi < wallPolylines.length; pi++) {
    const wp = wallPolylines[pi];
    const n = wp.xs.length;
    if (n < 2) continue;

    interface AlignedPt {
      x: number;
      z: number;
      nx: number;
      nz: number;
      yt: number;
      yb: number;
    }
    const runs: AlignedPt[][] = [];
    let curRun: AlignedPt[] = [];
    const flushRun = () => {
      if (curRun.length >= 2) runs.push(curRun);
      curRun = [];
    };

    for (let i = 0; i < n; i++) {
      const wx = wp.xs[i];
      const wz = wp.zs[i];
      const hit = findClosestBoundary(wx, wz, snapMaxDistM);
      if (!hit) {
        flushRun();
        continue;
      }
      // Small outward nudge (0.04 m) keeps wall strictly outside polygon interior while staying <= 0.05 m from edge.
      const sx = hit.x + hit.nx * 0.04;
      const sz = hit.z + hit.nz * 0.04;
      if (isStrictlyInsideFootprint(sx, sz, 0.12)) {
        flushRun();
        continue;
      }
      if (curRun.length > 0) {
        const prev = curRun[curRun.length - 1];
        const segLen = Math.hypot(sx - prev.x, sz - prev.z);
        if (segLen < 0.05) continue;
        // Split run if snapping jumped across a gap > 4 m or segment midpoint cuts strictly inside footprint.
        if (segLen > 4.5) {
          flushRun();
        } else if (isStrictlyInsideFootprint(0.5 * (prev.x + sx), 0.5 * (prev.z + sz), interiorInsetM)) {
          flushRun();
        }
      }
      curRun.push({
        x: sx,
        z: sz,
        nx: hit.nx,
        nz: hit.nz,
        yt: wp.yTops[i],
        yb: wp.yBots[i],
      });
    }
    flushRun();

    for (let ri = 0; ri < runs.length; ri++) {
      const run = runs[ri];
      let len = 0;
      for (let i = 1; i < run.length; i++) {
        len += Math.hypot(run[i].x - run[i - 1].x, run[i].z - run[i - 1].z);
      }
      if (!wp.closed && len < minLengthM) continue;
      if (run.length < 2) continue;
      const m = run.length;
      const xs = new Float32Array(m);
      const zs = new Float32Array(m);
      const nxs = new Float32Array(m);
      const nzs = new Float32Array(m);
      const yTops = new Float32Array(m);
      const yBots = new Float32Array(m);
      for (let i = 0; i < m; i++) {
        xs[i] = run[i].x;
        zs[i] = run[i].z;
        nxs[i] = run[i].nx;
        nzs[i] = run[i].nz;
        yTops[i] = run[i].yt;
        yBots[i] = run[i].yb;
      }
      out.push({
        ...wp,
        closed: false,
        xs,
        zs,
        nxs,
        nzs,
        yTops,
        yBots,
        lengthM: len,
      });
    }
  }

  return { polylines: out, hitsSurface };
}
