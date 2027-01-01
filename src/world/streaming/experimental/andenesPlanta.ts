import ClipperLib from 'clipper-lib';
import {
  clipperDifferencePaths,
  clipperInflatePaths,
  clipperIntersectPolyTree,
  clipperUnionPaths,
} from './clipperWasm';
import * as THREE from 'three';
import { ensureFastLayerCap, finalizeFastLayerBuf, makeFastLayerBuf, type FastLayerBuffer } from '../geometry/common';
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
// Morphological close radius for the asphalt subtraction mask: heals sub-mm to ~20 cm
// road/junction quantization cracks and narrow converging seam slits without eroding sidewalks.
const SW_ASPHALT_CLOSE_MM = 100;
const SW_ASPHALT_CLOSE_MITER_LIMIT = 4.0;
// Tiny sidewalk islands pinched completely between converging roads with no wide core
// (max width < 1.60 m, below the 2.0 m sidewalk width) are unusable wedge scraps.
const SW_TRAPPED_ISLAND_MAX_AREA_MM2 = 6_000_000; // 6.0 m²
const SW_TRAPPED_ISLAND_ERODE_MM = 800; // 1.60 m diameter threshold
const SW_TRAPPED_ISLAND_CURB_DIST_MM = 250; // 25 cm from asphalt mask counts as curb-bordered
const SW_TRAPPED_ISLAND_CURB_FRAC = 0.85;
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
const SW_VERTICAL_BAND_M = 1.5; // Keep evalSidewalkY and co-level asphalt subtraction strictly within 1.5 m
const SW_BAND_CONFLICT_DY_M = 3.5; // Only split 2D sidewalk unions across genuine multi-level separations (> 3.5 m), not terraced hillsides
const SW_SEAM_FIELD_TOL_M = 1.5; // Never snap a border vertex to a smoothed field from another elevation tier
const SW_SEAM_TRENCH_TOL_M = 4.0; // Preserve deep depressed trenches (e.g. Avenida 33) whose road sits well below raw fieldY
const SW_MULTI_LEVEL_SEAM_ALONG_M = 4.0; // Two seam crossings must be horizontally co-located (<= 4 m) to count as multi-level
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
  /** Optional corridor interior masks matching buildRoadAndTunnelData so suppressed bridge sidewalks aren't carved from ground sidewalks. */
  corridorLeftInterior?: ReadonlyArray<Uint8Array | null>;
  corridorRightInterior?: ReadonlyArray<Uint8Array | null>;
  /** Optional precomputed boolean sidewalk polygons (in tile-local mm) from computeAndenesPlantaPolygonsMm. */
  precomputedNestedMm?: NestedPolyMm[] | null;
  /** Optional precomputed vertical band plan from computeVerticalBandPlan to avoid redundant spatial bucketing. */
  precomputedBandPlan?: VerticalBandPlan | null;
  /** Optional world-space depressed road edges so adjacent tiles agree identically on trench border seam heights. */
  worldDepressedEdges?: ReadonlyArray<{
    xs: Float64Array;
    zs: Float64Array;
    ys: Float64Array;
    groundYs: Float64Array;
    roadClass: number;
  }> | null;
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
  /** Vertical elevation-band ID so multi-level sidewalks are clipped and sampled independently. */
  bandId?: number;
}

interface EdgeRef {
  ownerId: number;
  bandId: number;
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

interface JunctionSubPolyMm {
  outer: IntPath;
  holes: IntPath[];
  outerX: number[];
  outerZ: number[];
  holesXZ: Array<{ x: number[]; z: number[] }>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  y: number;
  yMin: number;
  yMax: number;
}

interface JunctionRef {
  ownerId: number;
  bandId: number;
  j: ComputedJunction;
  elig: boolean;
  outerX: number[];
  outerZ: number[];
  holesXZ: Array<{ x: number[]; z: number[] }>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface VerticalBandPlan {
  hasConflicts: boolean;
  bandCount: number;
  /** Map `${profIdx}_${segIdx}` -> bandId for ground vehicular road quads. */
  roadQuadBand: Map<string, number>;
  /** Map `${juncIdx}_${subIdx}` -> bandId for ground junction sub-polygons. */
  juncSubBand: Map<string, number>;
  /** Extra bands whose sidewalk union must also subtract this co-level road quad (|ΔY| <= SW_VERTICAL_BAND_M). */
  extraSubtractRoadBands: Map<string, number[]>;
  /** Extra bands whose sidewalk union must also subtract this co-level junction sub-poly (|ΔY| <= SW_VERTICAL_BAND_M). */
  extraSubtractJuncBands: Map<string, number[]>;
  /** All primitive bboxes + Y range per band (used to filter co-level bridge and neighbor road masks per band). */
  bandPrims: Array<Array<{ minX: number; maxX: number; minZ: number; maxZ: number; y: number; yMin: number; yMax: number }>>;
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

function intersectProperSegmentsMm(
  a: IntPt,
  b: IntPt,
  c: IntPt,
  d: IntPt
): IntPt | null {
  const rx = b.X - a.X;
  const ry = b.Y - a.Y;
  const sx = d.X - c.X;
  const sy = d.Y - c.Y;
  const denom = rx * sy - ry * sx;
  if (denom === 0) return null;
  const qpx = c.X - a.X;
  const qpy = c.Y - a.Y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return {
      X: Math.round(a.X + t * rx),
      Y: Math.round(a.Y + t * ry),
    };
  }
  return null;
}

/**
 * Builds one positively-oriented simple quad, or splits a self-intersecting bowtie
 * quad (common on tight curved corner offsets where normals converge within sidewalkWidthM)
 * into two positively-oriented triangles. Passing a raw bowtie into Clipper's NonZero
 * union injects a negative-winding lobe that carves triangular holes through adjacent sidewalks.
 */
function pushPositiveQuadPartsMm(
  outPaths: IntPath[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  x3: number,
  z3: number
): number {
  const raw = ringFromFlatLocalMm([
    toMm(x0), toMm(z0),
    toMm(x1), toMm(z1),
    toMm(x2), toMm(z2),
    toMm(x3), toMm(z3),
  ]);
  if (!raw) return 0;
  if (raw.length === 4) {
    const [p0, p1, p2, p3] = raw;
    const x0123 = intersectProperSegmentsMm(p0, p1, p2, p3);
    if (x0123) {
      let pushed = 0;
      const triA: IntPath = [p0, p1, x0123];
      if (Math.abs(ringSignedAreaMm2(triA)) >= 100) {
        outPaths.push(ensureOrientation(triA, true));
        pushed++;
      }
      const triB: IntPath = [x0123, p2, p3];
      if (Math.abs(ringSignedAreaMm2(triB)) >= 100) {
        outPaths.push(ensureOrientation(triB, true));
        pushed++;
      }
      return pushed;
    }
    const x1230 = intersectProperSegmentsMm(p1, p2, p3, p0);
    if (x1230) {
      let pushed = 0;
      const triA: IntPath = [p1, p2, x1230];
      if (Math.abs(ringSignedAreaMm2(triA)) >= 100) {
        outPaths.push(ensureOrientation(triA, true));
        pushed++;
      }
      const triB: IntPath = [x1230, p3, p0];
      if (Math.abs(ringSignedAreaMm2(triB)) >= 100) {
        outPaths.push(ensureOrientation(triB, true));
        pushed++;
      }
      return pushed;
    }
  }
  const a = ringSignedAreaMm2(raw);
  if (Math.abs(a) < 100) return 0;
  outPaths.push(a > 0 ? raw : raw.slice().reverse());
  return 1;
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
  refY?: number;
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
    pushPositiveQuadPartsMm(outPaths, iax, iaz, oax, oaz, obx, obz, ibx, ibz);
  }
}

/**
 * On regular street corners (60°-135°, arc <= 6 m) where a sidewalk-bearing avenue meets
 * a narrow side street without sidewalks, tapering width down with smoothstep around the
 * fillet bends the outer sidewalk edge sharply inward into a concave hourglass waist.
 * Fill the convex outer corner wedge between the straight outer sidewalk line of the
 * eligible leg and the curb ray of the ineligible leg so the corner stays flush and clean
 * after subtracting the full asphalt union and mouth mask.
 */
function appendMixedOuterCornerReturnMm(
  j: ComputedJunction,
  c: ComputedJunction['corners'][number],
  info: MixedCornerTaperInfo,
  sidewalkWidthM: number,
  outPaths: IntPath[]
): void {
  const legA = j.legs[c.legIndexA];
  const legB = j.legs[c.legIndexB];
  if (!legA || !legB) return;
  let gap = legB.angle - legA.angle;
  while (gap <= 0) gap += Math.PI * 2;
  while (gap > Math.PI * 2) gap -= Math.PI * 2;
  if (gap < 1.05 || gap > 2.35 || info.arcLen > 6.0 || info.startW < 0.35) return;

  const eligAtStart = isEligibleRoadClass(legA.roadClass);
  const eligLeg = eligAtStart ? legA : legB;
  const ineligLeg = eligAtStart ? legB : legA;
  const n = info.srcX.length;
  if (n < 2) return;

  // Line 1: straight outer edge of the eligible leg's sidewalk running inward toward the corner.
  const o0x = info.srcX[0] + info.srcNX[0] * info.startW;
  const o0z = info.srcZ[0] + info.srcNZ[0] * info.startW;
  const d1x = -eligLeg.dirX;
  const d1z = -eligLeg.dirZ;

  // Line 2: curb edge of the ineligible leg running outward from the junction corner.
  const p1x = info.srcX[n - 1];
  const p1z = info.srcZ[n - 1];
  const d2x = ineligLeg.dirX;
  const d2z = ineligLeg.dirZ;

  const denom = d1x * d2z - d1z * d2x;
  if (Math.abs(denom) < 0.25) return;
  const rx = p1x - o0x;
  const rz = p1z - o0z;
  const t = (rx * d2z - rz * d2x) / denom;
  const u = (rx * d1z - rz * d1x) / denom;
  if (t < 0 || t > sidewalkWidthM + 4.5 || u < -0.5 || u > sidewalkWidthM + 2.0) return;

  const qx = o0x + d1x * t;
  const qz = o0z + d1z * t;
  const poly: IntPath = [];
  for (let k = 0; k < n; k++) {
    poly.push({
      X: toMm(info.srcX[k] - info.srcNX[k] * 0.05),
      Y: toMm(info.srcZ[k] - info.srcNZ[k] * 0.05),
    });
  }
  poly.push({ X: toMm(qx), Y: toMm(qz) });
  poly.push({ X: toMm(o0x), Y: toMm(o0z) });
  if (Math.abs(ringSignedAreaMm2(poly)) > SW_MIN_POLY_AREA_MM2) {
    outPaths.push(ensureOrientation(poly, true));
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
      if (info) {
        const c = j.corners[ci];
        if (c.ptsX.length > 0) {
          info.refY = evalJunctionSurfaceY(j, c.ptsX[0], c.ptsZ[0]);
        }
        list.push(info);
      }
    }
  }
  return list;
}

function evalMixedCornerCurbHeightM(
  x: number,
  z: number,
  tapers: ReadonlyArray<MixedCornerTaperInfo>,
  curbHeightM: number,
  refY?: number
): number | null {
  let bestD = Infinity;
  let bestH: number | null = null;
  for (let ti = 0; ti < tapers.length; ti++) {
    const info = tapers[ti];
    if (refY !== undefined && info.refY !== undefined && Math.abs(info.refY - refY) > SW_VERTICAL_BAND_M) {
      continue;
    }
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
      // Only let the ineligible endpoint pull curb height down inside a tight neighborhood
      // of the corner itself; further along the adjacent straight eligible sidewalk, leave
      // the full curb intact so straight avenues do not dip near side streets or tile borders.
      const isPastIneligEnd = k === n - 2 && t >= 0.999;
      if (isPastIneligEnd && d > 0.65) continue;
      const u = (arcD - info.leadIn) / info.taperSpan;
      const w = arcD >= info.taperEnd ? 0 : info.startW * (1 - smoothstep01Sw(u));
      bestD = d;
      bestH = computeSmoothSidewalkCurbHeight(w, 1.0, curbHeightM);
    }
  }
  return bestH;
}

function simplifyRingExactCollinearMm(ring: IntPath): IntPath {
  const n = ring.length;
  if (n <= 3) return ring;
  const dedup: IntPath = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    if (dedup.length === 0 || dedup[dedup.length - 1].X !== p.X || dedup[dedup.length - 1].Y !== p.Y) {
      dedup.push(p);
    }
  }
  while (dedup.length > 1 && dedup[0].X === dedup[dedup.length - 1].X && dedup[0].Y === dedup[dedup.length - 1].Y) {
    dedup.pop();
  }
  if (dedup.length <= 3) return dedup;
  const m = dedup.length;
  const out: IntPath = [];
  for (let i = 0; i < m; i++) {
    const a = dedup[(i + m - 1) % m];
    const b = dedup[i];
    const c = dedup[(i + 1) % m];
    const cross = (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
    if (cross === 0) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : dedup;
}

function simplifyPathsExactCollinearMm(paths: IntPath[]): IntPath[] {
  const out: IntPath[] = new Array(paths.length);
  let w = 0;
  for (let i = 0; i < paths.length; i++) {
    const s = simplifyRingExactCollinearMm(paths[i]);
    if (s.length >= 3) out[w++] = s;
  }
  out.length = w;
  return out;
}

function unionPathsToPaths(paths: IntPath[]): IntPath[] {
  if (paths.length === 0) return [];
  const cleaned = simplifyPathsExactCollinearMm(paths);
  if (cleaned.length === 0) return [];
  return clipperUnionPaths(cleaned);
}

function ringFromXZArraysMm(xs: ReadonlyArray<number>, zs: ReadonlyArray<number>, wantCCW: boolean): IntPath | null {
  const n = Math.min(xs.length, zs.length);
  if (n < 3) return null;
  const path: IntPath = [];
  for (let i = 0; i < n; i++) {
    const X = toMm(xs[i]);
    const Y = toMm(zs[i]);
    if (path.length === 0 || path[path.length - 1].X !== X || path[path.length - 1].Y !== Y) {
      path.push({ X, Y });
    }
  }
  if (path.length >= 2 && path[0].X === path[path.length - 1].X && path[0].Y === path[path.length - 1].Y) {
    path.pop();
  }
  if (path.length < 3) return null;
  const area = ringSignedAreaMm2(path);
  if (Math.abs(area) < 100) return null;
  return ensureOrientation(path, wantCCW);
}

function buildJunctionSubPolyMm(
  j: ComputedJunction,
  outerX: number[],
  outerZ: number[],
  rawHoles: ReadonlyArray<{ x: number[]; z: number[] }> | undefined
): JunctionSubPolyMm | null {
  const outer = ringFromXZArraysMm(outerX, outerZ, true);
  if (!outer) return null;
  const holes: IntPath[] = [];
  const holesXZ: Array<{ x: number[]; z: number[] }> = [];
  if (rawHoles && rawHoles.length > 0) {
    for (let hi = 0; hi < rawHoles.length; hi++) {
      const h = rawHoles[hi];
      const hPath = ringFromXZArraysMm(h.x, h.z, false);
      if (hPath) {
        holes.push(hPath);
        holesXZ.push(h);
      }
    }
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let sumX = 0, sumZ = 0;
  const n = outerX.length;
  for (let i = 0; i < n; i++) {
    const x = outerX[i];
    const z = outerZ[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    sumX += x;
    sumZ += z;
    const vy = evalJunctionSurfaceY(j, x, z);
    if (vy < yMin) yMin = vy;
    if (vy > yMax) yMax = vy;
  }
  const cx = n > 0 ? sumX / n : j.centerX;
  const cz = n > 0 ? sumZ / n : j.centerZ;
  const y = evalJunctionSurfaceY(j, cx, cz);
  return { outer, holes, outerX, outerZ, holesXZ, minX, maxX, minZ, maxZ, cx, cz, y, yMin, yMax };
}

function extractJunctionSubPolysMm(j: ComputedJunction): JunctionSubPolyMm[] {
  const out: JunctionSubPolyMm[] = [];
  const main = buildJunctionSubPolyMm(j, j.polyX, j.polyZ, j.clippedHoles);
  if (main) out.push(main);
  if (j.extraClippedPolys && j.extraClippedPolys.length > 0) {
    for (let ei = 0; ei < j.extraClippedPolys.length; ei++) {
      const ep = j.extraClippedPolys[ei];
      const sub = buildJunctionSubPolyMm(j, ep.polyX, ep.polyZ, ep.holes);
      if (sub) out.push(sub);
    }
  }
  return out;
}

/** Subtracts interior hole rings from an outer ring so ClipperOffset/union respect clippedHoles cleanly. */
function pushSubPolyPathsMm(sub: JunctionSubPolyMm, out: IntPath[]): void {
  if (sub.holes.length === 0) {
    out.push(sub.outer);
    return;
  }
  const holeClips: IntPath[] = new Array(sub.holes.length);
  for (let hi = 0; hi < sub.holes.length; hi++) {
    holeClips[hi] = ensureOrientation(sub.holes[hi], true);
  }
  const sol = clipperDifferencePaths([sub.outer], holeClips);
  for (let i = 0; i < sol.length; i++) out.push(sol[i]);
}

export function computeVerticalBandPlan(
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  tileSizeM: number,
  tileCenterX: number,
  tileCenterZ: number,
  sidewalkWidthM: number = SW_DEFAULT_WIDTH_M
): VerticalBandPlan {
  return assignVerticalBands(profiles, junctions, tileSizeM, tileCenterX, tileCenterZ, sidewalkWidthM);
}

function assignVerticalBands(
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  tileSizeM: number,
  tileCenterX: number,
  tileCenterZ: number,
  sidewalkWidthM: number
): VerticalBandPlan {
  interface BandPrim {
    id: number;
    ownerKey: string;
    isRoad: boolean;
    ownerIdx: number;
    segIdx: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    cx: number;
    cz: number;
    y: number;
    // For roads: centerline segment (x0,z0,y0)->(x1,z1,y1). For junctions: plane slopes.
    x0: number;
    z0: number;
    y0: number;
    x1: number;
    z1: number;
    y1: number;
    slopeX: number;
    slopeZ: number;
    yMin: number;
    yMax: number;
  }

  const samplePrimY = (pr: BandPrim, x: number, z: number): number => {
    if (!pr.isRoad) {
      return pr.y + pr.slopeX * (x - pr.cx) + pr.slopeZ * (z - pr.cz);
    }
    const dx = pr.x1 - pr.x0;
    const dz = pr.z1 - pr.z0;
    const len2 = dx * dx + dz * dz;
    if (len2 <= 1e-8) return pr.y;
    const t = Math.max(0, Math.min(1, ((x - pr.x0) * dx + (z - pr.z0) * dz) / len2));
    return pr.y0 + (pr.y1 - pr.y0) * t;
  };

  const prims: BandPrim[] = [];
  const roadPrimIdx = new Map<string, number>();
  const juncPrimIdx = new Map<string, number>();

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    for (let k = 0; k < p.count - 1; k++) {
      const lx0 = p.xs[k] + p.lOffX[k];
      const lz0 = p.zs[k] + p.lOffZ[k];
      const rx0 = p.xs[k] + p.rOffX[k];
      const rz0 = p.zs[k] + p.rOffZ[k];
      const rx1 = p.xs[k + 1] + p.rOffX[k + 1];
      const rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
      const lx1 = p.xs[k + 1] + p.lOffX[k + 1];
      const lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
      const y0 = 0.5 * (p.leftYs[k] + p.rightYs[k]);
      const y1 = 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]);
      const y = 0.5 * (y0 + y1);
      if (!Number.isFinite(y)) continue;
      const minX = Math.min(lx0, rx0, rx1, lx1);
      const maxX = Math.max(lx0, rx0, rx1, lx1);
      const minZ = Math.min(lz0, rz0, rz1, lz1);
      const maxZ = Math.max(lz0, rz0, rz1, lz1);
      const id = prims.length;
      const key = `${i}_${k}`;
      prims.push({
        id,
        ownerKey: `r_${i}`,
        isRoad: true,
        ownerIdx: i,
        segIdx: k,
        minX,
        maxX,
        minZ,
        maxZ,
        cx: 0.5 * (minX + maxX),
        cz: 0.5 * (minZ + maxZ),
        y,
        x0: p.xs[k],
        z0: p.zs[k],
        y0,
        x1: p.xs[k + 1],
        z1: p.zs[k + 1],
        y1,
        slopeX: 0,
        slopeZ: 0,
        yMin: Math.min(p.leftYs[k], p.rightYs[k], p.leftYs[k + 1], p.rightYs[k + 1]),
        yMax: Math.max(p.leftYs[k], p.rightYs[k], p.leftYs[k + 1], p.rightYs[k + 1]),
      });
      roadPrimIdx.set(key, id);
    }
  }

  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const subs = extractJunctionSubPolysMm(j);
      for (let si = 0; si < subs.length; si++) {
        const sub = subs[si];
        if (!Number.isFinite(sub.y)) continue;
        const id = prims.length;
        const key = `${ji}_${si}`;
        prims.push({
          id,
          ownerKey: `j_${ji}`,
          isRoad: false,
          ownerIdx: ji,
          segIdx: si,
          minX: sub.minX,
          maxX: sub.maxX,
          minZ: sub.minZ,
          maxZ: sub.maxZ,
          cx: sub.cx,
          cz: sub.cz,
          y: sub.y,
          x0: sub.cx,
          z0: sub.cz,
          y0: sub.y,
          x1: sub.cx,
          z1: sub.cz,
          y1: sub.y,
          slopeX: j.planeSlopeX,
          slopeZ: j.planeSlopeZ,
          yMin: sub.yMin,
          yMax: sub.yMax,
        });
        juncPrimIdx.set(key, id);
      }
    }
  }

  const roadQuadBand = new Map<string, number>();
  const juncSubBand = new Map<string, number>();
  const extraSubtractRoadBands = new Map<string, number[]>();
  const extraSubtractJuncBands = new Map<string, number[]>();
  if (prims.length === 0) {
    return {
      hasConflicts: false,
      bandCount: 1,
      roadQuadBand,
      juncSubBand,
      extraSubtractRoadBands,
      extraSubtractJuncBands,
      bandPrims: [[]],
    };
  }

  // Two sidewalks overlap whenever the asphalt-to-asphalt gap is < 2 * sidewalkWidthM.
  const pad = Math.max(0.5, sidewalkWidthM * 2 + 0.6);
  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5 + SW_OFFSET_MARGIN_M;
  const dim = Math.max(1, Math.ceil((half * 2) / cellSize));
  const buckets: Array<number[] | null> = new Array(dim * dim).fill(null);
  for (let i = 0; i < prims.length; i++) {
    const pr = prims[i];
    const c0 = Math.max(0, Math.min(dim - 1, Math.floor((pr.minX - pad + half) * invCell)));
    const c1 = Math.max(0, Math.min(dim - 1, Math.floor((pr.maxX + pad + half) * invCell)));
    const r0 = Math.max(0, Math.min(dim - 1, Math.floor((pr.minZ - pad + half) * invCell)));
    const r1 = Math.max(0, Math.min(dim - 1, Math.floor((pr.maxZ + pad + half) * invCell)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * dim + c;
        let b = buckets[idx];
        if (!b) {
          b = [];
          buckets[idx] = b;
        }
        b.push(i);
      }
    }
  }

  const conflictAdj: number[][] = Array.from({ length: prims.length }, () => []);
  const compatAdj: Array<Array<{ to: number; dy: number; sameOwner: boolean }>> = Array.from(
    { length: prims.length },
    () => []
  );
  let hasConflicts = false;
  const seenPairs = new Set<number>();
  const stride = prims.length;

  for (let bi = 0; bi < buckets.length; bi++) {
    const b = buckets[bi];
    if (!b || b.length < 2) continue;
    for (let ii = 0; ii < b.length; ii++) {
      const aId = b[ii];
      const a = prims[aId];
      for (let jj = ii + 1; jj < b.length; jj++) {
        const bId = b[jj];
        const lo = aId < bId ? aId : bId;
        const hi = aId < bId ? bId : aId;
        const pairKey = lo * stride + hi;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        const c = prims[bId];
        const sameOwner = a.ownerKey === c.ownerKey;
        if (sameOwner && a.isRoad && Math.abs(a.segIdx - c.segIdx) <= 1) {
          compatAdj[aId].push({ to: bId, dy: Math.abs(a.y - c.y), sameOwner: true });
          compatAdj[bId].push({ to: aId, dy: Math.abs(a.y - c.y), sameOwner: true });
          continue;
        }
        if (sameOwner && !a.isRoad) {
          compatAdj[aId].push({ to: bId, dy: Math.abs(a.y - c.y), sameOwner: true });
          compatAdj[bId].push({ to: aId, dy: Math.abs(a.y - c.y), sameOwner: true });
          continue;
        }
        if (
          a.maxX + pad < c.minX ||
          c.maxX + pad < a.minX ||
          a.maxZ + pad < c.minZ ||
          c.maxZ + pad < a.minZ
        ) {
          continue;
        }
        const ox = 0.5 * (Math.max(a.minX, c.minX) + Math.min(a.maxX, c.maxX));
        const oz = 0.5 * (Math.max(a.minZ, c.minZ) + Math.min(a.maxZ, c.maxZ));
        const dy = Math.abs(samplePrimY(a, ox, oz) - samplePrimY(c, ox, oz));
        if (dy > SW_BAND_CONFLICT_DY_M) {
          conflictAdj[aId].push(bId);
          conflictAdj[bId].push(aId);
          hasConflicts = true;
        } else {
          compatAdj[aId].push({ to: bId, dy, sameOwner });
          compatAdj[bId].push({ to: aId, dy, sameOwner });
        }
      }
    }
  }

  const tiers = new Int32Array(prims.length);
  if (!hasConflicts) {
    for (const [k, id] of roadPrimIdx) roadQuadBand.set(k, 0);
    for (const [k, id] of juncPrimIdx) juncSubBand.set(k, 0);
    const allBox = prims.map((pr) => ({
      minX: pr.minX,
      maxX: pr.maxX,
      minZ: pr.minZ,
      maxZ: pr.maxZ,
      y: pr.y,
      yMin: pr.yMin,
      yMax: pr.yMax,
    }));
    return {
      hasConflicts: false,
      bandCount: 1,
      roadQuadBand,
      juncSubBand,
      extraSubtractRoadBands,
      extraSubtractJuncBands,
      bandPrims: [allBox],
    };
  }

  // Deterministic height-ordered tiering on conflicted primitives (world-order tie-break for border symmetry).
  tiers.fill(-1);
  const conflictedIds: number[] = [];
  for (let i = 0; i < prims.length; i++) {
    if (conflictAdj[i].length > 0) conflictedIds.push(i);
  }
  conflictedIds.sort((aId, bId) => {
    const a = prims[aId];
    const b = prims[bId];
    if (Math.abs(a.y - b.y) > 1e-4) return a.y - b.y;
    const ax = a.cx + tileCenterX;
    const bx = b.cx + tileCenterX;
    if (Math.abs(ax - bx) > 1e-4) return ax - bx;
    return (a.cz + tileCenterZ) - (b.cz + tileCenterZ);
  });

  let maxTier = 0;
  for (let ci = 0; ci < conflictedIds.length; ci++) {
    const u = conflictedIds[ci];
    const uy = prims[u].y;
    let t = 0;
    const nb = conflictAdj[u];
    for (let ni = 0; ni < nb.length; ni++) {
      const v = nb[ni];
      const vt = tiers[v];
      if (vt >= 0 && prims[v].y < uy - 1e-4 && vt + 1 > t) {
        t = vt + 1;
      }
    }
    tiers[u] = t;
    if (t > maxTier) maxTier = t;
  }

  // Propagate tiers from conflicted seeds to adjacent compatible primitives (ascending cost:
  // same-road/junction first, then smallest |ΔY|) so continuous ramps and upper streets stay
  // seamless without dragging a sidewalk across a vertical separation > SW_VERTICAL_BAND_M.
  interface HeapItem {
    id: number;
    tier: number;
    cost: number;
  }
  const heap: HeapItem[] = [];
  const pushHeap = (item: HeapItem) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].cost <= heap[i].cost) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };
  const popHeap = (): HeapItem => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      const n = heap.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && heap[l].cost < heap[s].cost) s = l;
        if (r < n && heap[r].cost < heap[s].cost) s = r;
        if (s === i) break;
        const tmp = heap[s];
        heap[s] = heap[i];
        heap[i] = tmp;
        i = s;
      }
    }
    return top;
  };

  for (let ci = 0; ci < conflictedIds.length; ci++) {
    const u = conflictedIds[ci];
    const ut = tiers[u];
    const edges = compatAdj[u];
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      if (tiers[e.to] >= 0) continue;
      if (!e.sameOwner && e.dy > SW_VERTICAL_BAND_M) continue;
      pushHeap({ id: e.to, tier: ut, cost: (e.sameOwner ? 0 : 0.25) + e.dy });
    }
  }

  while (heap.length > 0) {
    const item = popHeap();
    if (tiers[item.id] >= 0) continue;
    tiers[item.id] = item.tier;
    const edges = compatAdj[item.id];
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      if (tiers[e.to] >= 0) continue;
      if (!e.sameOwner && e.dy > SW_VERTICAL_BAND_M) continue;
      pushHeap({ id: e.to, tier: item.tier, cost: (e.sameOwner ? 0 : 0.25) + e.dy });
    }
  }

  // 1-hop tier inheritance for non-conflicted junctions that connect to an already-tiered road (|ΔY| <= 1.5 m).
  for (let i = 0; i < prims.length; i++) {
    if (tiers[i] >= 0 || prims[i].isRoad) continue;
    const edges = compatAdj[i];
    let bestDy = SW_VERTICAL_BAND_M + 1e-6;
    let bestTier = -1;
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      const nt = tiers[e.to];
      if (nt < 0 || e.dy > SW_VERTICAL_BAND_M) continue;
      if (e.dy < bestDy - 1e-4 || (Math.abs(e.dy - bestDy) <= 1e-4 && nt > bestTier)) {
        bestDy = e.dy;
        bestTier = nt;
      }
    }
    if (bestTier >= 0) tiers[i] = bestTier;
  }

  for (let i = 0; i < prims.length; i++) {
    if (tiers[i] < 0) tiers[i] = 0;
  }

  const bandCount = maxTier + 1;
  const bandPrims: Array<Array<{ minX: number; maxX: number; minZ: number; maxZ: number; y: number; yMin: number; yMax: number }>> =
    Array.from({ length: bandCount }, () => []);
  for (let i = 0; i < prims.length; i++) {
    const pr = prims[i];
    bandPrims[tiers[i]].push({
      minX: pr.minX,
      maxX: pr.maxX,
      minZ: pr.minZ,
      maxZ: pr.maxZ,
      y: pr.y,
      yMin: pr.yMin,
      yMax: pr.yMax,
    });
  }
  const addExtraBand = (map: Map<string, number[]>, key: string, band: number) => {
    let arr = map.get(key);
    if (!arr) {
      arr = [band];
      map.set(key, arr);
    } else if (!arr.includes(band)) {
      arr.push(band);
    }
  };
  for (let aId = 0; aId < prims.length; aId++) {
    const ta = tiers[aId];
    const pa = prims[aId];
    const edges = compatAdj[aId];
    for (let ei = 0; ei < edges.length; ei++) {
      const edge = edges[ei];
      const bId = edge.to;
      const tb = tiers[bId];
      if (ta === tb) continue;
      const pb = prims[bId];
      // Check vertical interval proximity so sloped/long segments that come within 1.5 m anywhere
      // still subtract each other's asphalt cleanly (zero I3 overlap).
      const intervalGap = Math.max(0, pa.yMin - pb.yMax, pb.yMin - pa.yMax);
      if (edge.dy > SW_VERTICAL_BAND_M && intervalGap > SW_VERTICAL_BAND_M) continue;
      const bKey = `${pb.ownerIdx}_${pb.segIdx}`;
      addExtraBand(pb.isRoad ? extraSubtractRoadBands : extraSubtractJuncBands, bKey, ta);
    }
  }
  for (const [k, id] of roadPrimIdx) roadQuadBand.set(k, tiers[id]);
  for (const [k, id] of juncPrimIdx) juncSubBand.set(k, tiers[id]);

  return {
    hasConflicts: true,
    bandCount,
    roadQuadBand,
    juncSubBand,
    extraSubtractRoadBands,
    extraSubtractJuncBands,
    bandPrims,
  };
}

function appendNeighborGroundRoads(
  neighborTiles: AndenesPlantaNeighborTiles | undefined,
  tileSizeM: number,
  maxBoundM: number,
  bandPlan: VerticalBandPlan,
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  sampleLocalHeightY: ((lx: number, lz: number) => number) | null | undefined,
  sidewalkWidthM: number,
  fullAsphaltByBand: IntPath[][],
  eligibleByBand: IntPath[][],
  ensureCoLevelOwnAsphaltInBand?: (
    bandId: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    segY: number
  ) => void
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

  // Index own ground & bridge profile vertices by OSM ID so neighbor border-crossing roads inherit
  // the exact solved road Y (avoiding phantom notches into upper/lower bands), co-level neighbor
  // bridges subtract cleanly from ground sidewalks, and eligible continuations extend into eligibleByBand.
  const ownByOsm = new Map<number, Array<{ profileIdx: number; p: AndenesPlantaProfile }>>();
  const ownBridgesByOsm = new Map<number, AndenesPlantaProfile[]>();
  const ownGroundProfiles: AndenesPlantaProfile[] = [];
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    if (p.isBridge) {
      let blist = ownBridgesByOsm.get(p.road.osmId);
      if (!blist) {
        blist = [];
        ownBridgesByOsm.set(p.road.osmId, blist);
      }
      blist.push(p);
      continue;
    }
    ownGroundProfiles.push(p);
    let list = ownByOsm.get(p.road.osmId);
    if (!list) {
      list = [];
      ownByOsm.set(p.road.osmId, list);
    }
    list.push({ profileIdx: i, p });
  }
  const pad = Math.max(0.5, sidewalkWidthM + 0.6);
  const sampleFromProfileList = (
    list: ReadonlyArray<AndenesPlantaProfile>,
    ax: number,
    az: number,
    bx: number,
    bz: number,
    maxDistM: number
  ): number | null => {
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz;
    let bestD = maxDistM;
    let bestY: number | null = null;
    for (let li = 0; li < list.length; li++) {
      const p = list[li];
      for (let k = 0; k < p.count; k++) {
        const px = p.xs[k];
        const pz = p.zs[k];
        const t =
          l2 > 1e-8
            ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2))
            : 0;
        const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
        if (d < bestD) {
          bestD = d;
          bestY = p.ys ? p.ys[k] : 0.5 * (p.leftYs[k] + p.rightYs[k]);
        }
      }
    }
    return bestY !== null && Number.isFinite(bestY) ? bestY : null;
  };
  const estimateNeighborSegY = (
    osmId: number,
    ax: number,
    az: number,
    bx: number,
    bz: number
  ): number | null => {
    const list = ownByOsm.get(osmId);
    if (list) {
      const y = sampleFromProfileList(list.map((e) => e.p), ax, az, bx, bz, 8.0);
      if (y !== null) return y;
    }
    if (sampleLocalHeightY) {
      const hy = sampleLocalHeightY(0.5 * (ax + bx), 0.5 * (az + bz));
      if (Number.isFinite(hy)) return hy;
    }
    return null;
  };
  // Strict Y lookup for neighbor bridge decks: NEVER fall back to ground terrain Y so
  // elevated viaducts without a matching own bridge/abutment never notch ground sidewalks.
  const estimateNeighborBridgeY = (
    osmId: number,
    ax: number,
    az: number,
    bx: number,
    bz: number
  ): number | null => {
    const blist = ownBridgesByOsm.get(osmId);
    if (blist) {
      const y = sampleFromProfileList(blist, ax, az, bx, bz, 8.0);
      if (y !== null) return y;
    }
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz;
    let bestD = 1.5;
    let bestY: number | null = null;
    for (let li = 0; li < ownGroundProfiles.length; li++) {
      const p = ownGroundProfiles[li];
      for (const idx of [0, p.count - 1]) {
        const px = p.xs[idx];
        const pz = p.zs[idx];
        const t =
          l2 > 1e-8
            ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2))
            : 0;
        const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
        if (d < bestD) {
          bestD = d;
          bestY = p.ys ? p.ys[idx] : 0.5 * (p.leftYs[idx] + p.rightYs[idx]);
        }
      }
    }
    return bestY !== null && Number.isFinite(bestY) ? bestY : null;
  };
  const pushToMatchingBands = (
    path: IntPath,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    segY: number | null,
    eligBands: ReadonlySet<number> | null,
    strictVerticalBand = false,
    forceEligBands = false
  ) => {
    if (!bandPlan.hasConflicts && !strictVerticalBand) {
      fullAsphaltByBand[0].push(path);
      if (eligBands !== null && eligBands.has(0)) eligibleByBand[0].push(path);
      return;
    }
    const ensureForBand = (b: number) => {
      if (ensureCoLevelOwnAsphaltInBand && eligBands !== null && eligBands.has(b) && segY !== null) {
        const swPad = sidewalkWidthM + 0.6;
        ensureCoLevelOwnAsphaltInBand(b, minX - swPad, maxX + swPad, minZ - swPad, maxZ + swPad, segY);
      }
    };
    let matched = false;
    for (let b = 0; b < bandPlan.bandCount; b++) {
      const list = bandPlan.bandPrims[b];
      let overlap = false;
      for (let i = 0; i < list.length; i++) {
        const pr = list[i];
        if (pr.maxX + pad < minX || maxX + pad < pr.minX || pr.maxZ + pad < minZ || maxZ + pad < pr.minZ) {
          continue;
        }
        if (
          segY === null ||
          (segY >= pr.yMin - SW_VERTICAL_BAND_M && segY <= pr.yMax + SW_VERTICAL_BAND_M)
        ) {
          overlap = true;
          break;
        }
      }
      if (overlap) {
        fullAsphaltByBand[b].push(path);
        if (eligBands !== null && eligBands.has(b)) {
          ensureForBand(b);
          eligibleByBand[b].push(path);
        }
        matched = true;
      }
    }
    if (!matched && forceEligBands && eligBands !== null && !strictVerticalBand) {
      for (const b of eligBands) {
        fullAsphaltByBand[b].push(path);
        ensureForBand(b);
        eligibleByBand[b].push(path);
      }
      matched = true;
    }
    if (!matched && segY === null && !strictVerticalBand) {
      for (let b = 0; b < bandPlan.bandCount; b++) {
        fullAsphaltByBand[b].push(path);
        if (eligBands !== null && eligBands.has(b)) eligibleByBand[b].push(path);
      }
    }
  };

  // Return ONLY the owning vertical band(s) of the matched own eligible road border endpoint(s)
  // so a neighbor segment's offset endcap is NEVER emitted in an unrelated band that lacks the
  // own road quad in fullAsphaltByBand (e.g. a distant band overlapping the neighbor's far end).
  const getOwnEligibleBorderMatchBands = (
    osmId: number,
    ax: number,
    az: number,
    bx: number,
    bz: number
  ): Set<number> | null => {
    const list = ownByOsm.get(osmId);
    if (!list) return null;
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz;
    let bands: Set<number> | null = null;
    for (let li = 0; li < list.length; li++) {
      const { profileIdx, p } = list[li];
      if (!isEligibleRoadClass(p.road.roadClass)) continue;
      for (const idx of [0, p.count - 1]) {
        const px = p.xs[idx];
        const pz = p.zs[idx];
        const t =
          l2 > 1e-8
            ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2))
            : 0;
        if (Math.hypot(px - (ax + vx * t), pz - (az + vz * t)) <= 2.0) {
          const quadIdx = idx === 0 ? 0 : p.count - 2;
          const bandId = bandPlan.roadQuadBand.get(`${profileIdx}_${quadIdx}`) ?? 0;
          if (!bands) bands = new Set();
          bands.add(bandId);
        }
      }
    }
    return bands;
  };

  const halfM = tileSizeM * 0.5;
  const singleBand0 = new Set<number>([0]);
  const resolveSpilloverBands = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    halfW: number,
    segY: number | null
  ): { bands: Set<number> | null; forceNoOverlap: boolean } => {
    if (!bandPlan.hasConflicts) return { bands: singleBand0, forceNoOverlap: false };
    if (segY === null) return { bands: null, forceNoOverlap: false };
    const minX = Math.min(ax, bx) - halfW;
    const maxX = Math.max(ax, bx) + halfW;
    const minZ = Math.min(az, bz) - halfW;
    const maxZ = Math.max(az, bz) + halfW;
    let bestBand = -1;
    let bestDist = Infinity;
    let bestDy = Infinity;
    let anySpatialOverlap = false;
    for (let b = 0; b < bandPlan.bandCount; b++) {
      const list = bandPlan.bandPrims[b];
      for (let i = 0; i < list.length; i++) {
        const pr = list[i];
        if (pr.maxX + pad < minX || maxX + pad < pr.minX || pr.maxZ + pad < minZ || maxZ + pad < pr.minZ) {
          continue;
        }
        anySpatialOverlap = true;
        if (segY < pr.yMin - SW_VERTICAL_BAND_M || segY > pr.yMax + SW_VERTICAL_BAND_M) {
          continue;
        }
        const dx = Math.max(0, pr.minX - maxX, minX - pr.maxX);
        const dz = Math.max(0, pr.minZ - maxZ, minZ - pr.maxZ);
        const dist = Math.hypot(dx, dz);
        const dy = Math.abs(segY - pr.y);
        if (
          dist < bestDist - 1e-3 ||
          (Math.abs(dist - bestDist) <= 1e-3 && dy < bestDy - 1e-3)
        ) {
          bestDist = dist;
          bestDy = dy;
          bestBand = b;
        }
      }
    }
    if (bestBand >= 0) {
      return { bands: new Set<number>([bestBand]), forceNoOverlap: false };
    }
    // No nearby own primitives at all in this conflicted tile: safe to emit in ground band 0.
    return anySpatialOverlap
      ? { bands: null, forceNoOverlap: false }
      : { bands: singleBand0, forceNoOverlap: true };
  };

  for (let ei = 0; ei < entries.length; ei++) {
    const [nt, ox, oz] = entries[ei];
    if (!nt || !nt.renderRoads) continue;
    for (let ri = 0; ri < nt.renderRoads.length; ri++) {
      const rd = nt.renderRoads[ri];
      if (rd.tunnel || rd.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = rd.ptsDm;
      const n = pts.length >> 1;
      if (n < 2) continue;
      const isBridge = rd.bridge === true;
      const isElig = !isBridge && isEligibleRoadClass(rd.roadClass);
      const halfW = Math.max(SW_MIN_HALF_WIDTH_M, rd.widthM * 0.5);
      const qPad = halfW + 2.0;
      const spillPad = halfW + sidewalkWidthM + 0.5;
      for (let k = 0; k < n - 1; k++) {
        const ax = pts[k * 2] * 0.1 + ox;
        const az = pts[k * 2 + 1] * 0.1 + oz;
        const bx = pts[(k + 1) * 2] * 0.1 + ox;
        const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
        if (Math.max(ax, bx) < -maxBoundM - qPad || Math.min(ax, bx) > maxBoundM + qPad) continue;
        if (Math.max(az, bz) < -maxBoundM - qPad || Math.min(az, bz) > maxBoundM + qPad) continue;
        const q = makeSegmentCapsulePathMm(ax, az, bx, bz, halfW);
        if (!q) continue;
        const segY = isBridge
          ? estimateNeighborBridgeY(rd.osmId, ax, az, bx, bz)
          : bandPlan.hasConflicts
            ? estimateNeighborSegY(rd.osmId, ax, az, bx, bz)
            : null;
        if (isBridge && segY === null) continue;
        let eligBands = isElig ? getOwnEligibleBorderMatchBands(rd.osmId, ax, az, bx, bz) : null;
        let forceSpill = false;
        const touchesBorderSpill =
          isElig &&
          Math.max(ax, bx) >= -halfM - spillPad &&
          Math.min(ax, bx) <= halfM + spillPad &&
          Math.max(az, bz) >= -halfM - spillPad &&
          Math.min(az, bz) <= halfM + spillPad;
        if (!eligBands && touchesBorderSpill) {
          const spill = resolveSpilloverBands(ax, az, bx, bz, halfW, segY);
          eligBands = spill.bands;
          forceSpill = spill.forceNoOverlap;
        }
        pushToMatchingBands(
          q,
          Math.min(ax, bx) - halfW,
          Math.max(ax, bx) + halfW,
          Math.min(az, bz) - halfW,
          Math.max(az, bz) + halfW,
          segY,
          eligBands,
          isBridge,
          forceSpill
        );
        if (k === 0 && (Math.abs(Math.abs(ax) - halfM) <= 1.5 || Math.abs(Math.abs(az) - halfM) <= 1.5)) {
          const cap = makeRoundCapMm(ax, az, halfW, 16);
          const capY = isBridge
            ? estimateNeighborBridgeY(rd.osmId, ax, az, ax, az)
            : bandPlan.hasConflicts
              ? estimateNeighborSegY(rd.osmId, ax, az, ax, az)
              : null;
          if (!isBridge || capY !== null) {
            pushToMatchingBands(
              cap,
              ax - halfW,
              ax + halfW,
              az - halfW,
              az + halfW,
              capY,
              null,
              isBridge,
              false
            );
          }
        }
        if (k === n - 2 && (Math.abs(Math.abs(bx) - halfM) <= 1.5 || Math.abs(Math.abs(bz) - halfM) <= 1.5)) {
          const cap = makeRoundCapMm(bx, bz, halfW, 16);
          const capY = isBridge
            ? estimateNeighborBridgeY(rd.osmId, bx, bz, bx, bz)
            : bandPlan.hasConflicts
              ? estimateNeighborSegY(rd.osmId, bx, bz, bx, bz)
              : null;
          if (!isBridge || capY !== null) {
            pushToMatchingBands(
              cap,
              bx - halfW,
              bx + halfW,
              bz - halfW,
              bz + halfW,
              capY,
              null,
              isBridge,
              false
            );
          }
        }
        if (n > 2 && k < n - 2) {
          const cap = makeRoundCapMm(bx, bz, halfW, 8);
          const capY = isBridge
            ? estimateNeighborBridgeY(rd.osmId, bx, bz, bx, bz)
            : bandPlan.hasConflicts
              ? estimateNeighborSegY(rd.osmId, bx, bz, bx, bz)
              : null;
          if (isBridge && capY === null) continue;
          const capTouchesSpill =
            isElig &&
            Math.abs(bx) <= halfM + spillPad &&
            Math.abs(bz) <= halfM + spillPad;
          pushToMatchingBands(
            cap,
            bx - halfW,
            bx + halfW,
            bz - halfW,
            bz + halfW,
            capY,
            capTouchesSpill ? eligBands : null,
            isBridge,
            capTouchesSpill ? forceSpill : false
          );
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
    sampleLocalHeightY,
    sidewalkWidthM = SW_DEFAULT_WIDTH_M,
    bridgeSidewalkWidthM = SW_DEFAULT_BRIDGE_SIDEWALK_WIDTH_M,
    bridgeParapetThicknessM = SW_DEFAULT_BRIDGE_PARAPET_THICKNESS_M,
  } = input;

  const worldCenterX = input.tileCenterX ?? input.plantaUnificada?.tileCenterX ?? 0;
  const worldCenterZ = input.tileCenterZ ?? input.plantaUnificada?.tileCenterZ ?? 0;
  const halfM = tileSizeM * 0.5;
  const maxBoundM = halfM + SW_OFFSET_MARGIN_M;

  const bandPlan =
    input.precomputedBandPlan ??
    assignVerticalBands(profiles, junctions, tileSizeM, worldCenterX, worldCenterZ, sidewalkWidthM);
  const bc = bandPlan.bandCount;

  const eligibleByBand: IntPath[][] = Array.from({ length: bc }, () => []);
  const fullAsphaltByBand: IntPath[][] = Array.from({ length: bc }, () => []);
  const taperedBandByBand: IntPath[][] = Array.from({ length: bc }, () => []);
  const exclusionByBand: IntPath[][] = Array.from({ length: bc }, () => []);
  const ownSubPrims: Array<{
    key: string;
    ownerBand: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    yMin: number;
    yMax: number;
    paths: IntPath[];
  }> = [];

  // 1. Add exact rendered ground road quads (lOff/rOff) into their owning vertical band.
  const hasBridgeProfile = profiles.some((op) => op.isBridge && !op.road.tunnel && op.count >= 2);
  const profilesForBridgeCheck = hasBridgeProfile
    ? profiles.map((op) =>
        (op as { dists?: Float32Array }).dists ? op : { ...op, dists: getProfileDists(op) }
      )
    : null;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const isElig = !p.road.unpaved && isEligibleRoadClass(p.road.roadClass);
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
      const bandId = bandPlan.roadQuadBand.get(`${i}_${k}`) ?? 0;
      const eligiblePaths = eligibleByBand[bandId];
      const fullAsphaltPaths = fullAsphaltByBand[bandId];
      const taperedBandPaths = taperedBandByBand[bandId];
      const exclusionMasks = exclusionByBand[bandId];

      const lx0 = p.xs[k] + p.lOffX[k];
      const lz0 = p.zs[k] + p.lOffZ[k];
      const rx0 = p.xs[k] + p.rOffX[k];
      const rz0 = p.zs[k] + p.rOffZ[k];
      const rx1 = p.xs[k + 1] + p.rOffX[k + 1];
      const rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
      const lx1 = p.xs[k + 1] + p.lOffX[k + 1];
      const lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
      const qParts: IntPath[] = [];
      if (pushPositiveQuadPartsMm(qParts, lx0, lz0, rx0, rz0, rx1, rz1, lx1, lz1) === 0) continue;
      for (let qi = 0; qi < qParts.length; qi++) fullAsphaltPaths.push(qParts[qi]);
      const extraRoadBands = bandPlan.extraSubtractRoadBands.get(`${i}_${k}`);
      if (extraRoadBands) {
        for (let ei = 0; ei < extraRoadBands.length; ei++) {
          const target = fullAsphaltByBand[extraRoadBands[ei]];
          for (let qi = 0; qi < qParts.length; qi++) target.push(qParts[qi]);
        }
      }
      if (bandPlan.hasConflicts) {
        const y0 = p.ys ? p.ys[k] : 0.5 * (p.leftYs[k] + p.rightYs[k]);
        const y1 = p.ys ? p.ys[k + 1] : 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]);
        if (Number.isFinite(y0) && Number.isFinite(y1)) {
          ownSubPrims.push({
            key: `r_${i}_${k}`,
            ownerBand: bandId,
            minX: Math.min(lx0, rx0, lx1, rx1),
            maxX: Math.max(lx0, rx0, lx1, rx1),
            minZ: Math.min(lz0, rz0, rz1, lz1),
            maxZ: Math.max(lz0, rz0, rz1, lz1),
            yMin: Math.min(y0, y1),
            yMax: Math.max(y0, y1),
            paths: qParts,
          });
        }
      }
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

          pushPositiveQuadPartsMm(
            taperedBandPaths,
            lx0, lz0,
            lx0 + lnx0 * w0, lz0 + lnz0 * w0,
            lx1 + lnx1 * w1, lz1 + lnz1 * w1,
            lx1, lz1
          );
          pushPositiveQuadPartsMm(
            taperedBandPaths,
            rx0, rz0,
            rx1, rz1,
            rx1 + rnx1 * w1, rz1 + rnz1 * w1,
            rx0 + rnx0 * w0, rz0 + rnz0 * w0
          );

          const outerPad = sidewalkWidthM + 0.55;
          pushPositiveQuadPartsMm(
            exclusionMasks,
            lx0 + lnx0 * (w0 + 0.01), lz0 + lnz0 * (w0 + 0.01),
            lx0 + lnx0 * outerPad, lz0 + lnz0 * outerPad,
            lx1 + lnx1 * outerPad, lz1 + lnz1 * outerPad,
            lx1 + lnx1 * (w1 + 0.01), lz1 + lnz1 * (w1 + 0.01)
          );
          pushPositiveQuadPartsMm(
            exclusionMasks,
            rx0 + rnx0 * (w0 + 0.01), rz0 + rnz0 * (w0 + 0.01),
            rx1 + rnx1 * (w1 + 0.01), rz1 + rnz1 * (w1 + 0.01),
            rx1 + rnx1 * outerPad, rz1 + rnz1 * outerPad,
            rx0 + rnx0 * outerPad, rz0 + rnz0 * outerPad
          );
          continue;
        }
      }
      for (let qi = 0; qi < qParts.length; qi++) eligiblePaths.push(qParts[qi]);
    }
  }

  // 2. Add exact rendered ground junction polygons (including clippedHoles & extraClippedPolys)
  //    into their owning vertical band.
  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const subs = extractJunctionSubPolysMm(j);
      if (subs.length === 0) continue;
      const jKind = classifyJunctionForSidewalk(j);
      for (let si = 0; si < subs.length; si++) {
        const sub = subs[si];
        const bandId = bandPlan.juncSubBand.get(`${ji}_${si}`) ?? 0;
        const fullAsphaltPaths = fullAsphaltByBand[bandId];
        const eligiblePaths = eligibleByBand[bandId];
        pushSubPolyPathsMm(sub, fullAsphaltPaths);
        const extraJuncBands = bandPlan.extraSubtractJuncBands.get(`${ji}_${si}`);
        if (extraJuncBands) {
          for (let ei = 0; ei < extraJuncBands.length; ei++) {
            pushSubPolyPathsMm(sub, fullAsphaltByBand[extraJuncBands[ei]]);
          }
        }
        if (bandPlan.hasConflicts) {
          const jPaths: IntPath[] = [];
          pushSubPolyPathsMm(sub, jPaths);
          ownSubPrims.push({
            key: `j_${ji}_${si}`,
            ownerBand: bandId,
            minX: sub.minX,
            maxX: sub.maxX,
            minZ: sub.minZ,
            maxZ: sub.maxZ,
            yMin: sub.yMin,
            yMax: sub.yMax,
            paths: jPaths,
          });
        }
        if (jKind === 'pure') {
          pushSubPolyPathsMm(sub, eligiblePaths);
        }
      }
      if (jKind === 'mixed') {
        const bandId = bandPlan.juncSubBand.get(`${ji}_0`) ?? 0;
        const taperedBandPaths = taperedBandByBand[bandId];
        const exclusionMasks = exclusionByBand[bandId];
        for (let ci = 0; ci < j.corners.length; ci++) {
          const c = j.corners[ci];
          const legA = j.legs[c.legIndexA];
          const legB = j.legs[c.legIndexB];
          const eligA = isEligibleRoadClass(legA?.roadClass ?? 99);
          const eligB = isEligibleRoadClass(legB?.roadClass ?? 99);
          if (eligA && eligB) {
            for (let s = 0; s < c.ptsX.length - 1; s++) {
              pushPositiveQuadPartsMm(
                taperedBandPaths,
                c.ptsX[s] - c.outNX[s] * 0.05, c.ptsZ[s] - c.outNZ[s] * 0.05,
                c.ptsX[s] + c.outNX[s] * sidewalkWidthM, c.ptsZ[s] + c.outNZ[s] * sidewalkWidthM,
                c.ptsX[s + 1] + c.outNX[s + 1] * sidewalkWidthM, c.ptsZ[s + 1] + c.outNZ[s + 1] * sidewalkWidthM,
                c.ptsX[s + 1] - c.outNX[s + 1] * 0.05, c.ptsZ[s + 1] - c.outNZ[s + 1] * 0.05
              );
            }
          } else if (eligA !== eligB) {
            const info = buildMixedCornerTaperInfo(j, c, sidewalkWidthM);
            if (info) {
              appendTaperedCornerStripMm(info, taperedBandPaths);
              appendMixedOuterCornerReturnMm(j, c, info, sidewalkWidthM, taperedBandPaths);
            }
          }
        }
        const mouthPadOut = sidewalkWidthM + 0.6;
        // Keep the ineligible-leg mouth mask tight against the actual carriageway edge so it
        // clears sidewalk caps inside the side-street mouth without carving rectangular notches
        // and sharp spikes out of the adjacent curved corner returns.
        const mouthPadSide = 0.04;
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
            mx - px * hw - dx * 0.05, mz - pz * hw - dz * 0.05,
            mx + px * hw - dx * 0.05, mz + pz * hw - dz * 0.05,
            mx + px * hw + dx * mouthPadOut, mz + pz * hw + dz * mouthPadOut,
            mx - px * hw + dx * mouthPadOut, mz - pz * hw + dz * mouthPadOut
          );
          if (mQuad) exclusionMasks.push(mQuad);
        }
      }
    }
  }

  // 2b. Subtract own co-level vehicular bridge decks (plus active bridge sidewalk/parapet on
  //     sides that are not opened for a co-level road or interior twin corridor) from
  //     fullAsphaltByBand ONLY (never eligibleByBand) so ground sidewalks meeting a co-level
  //     bridge neither wrap across the bridge deck nor slice through/float above the parapet
  //     and bridge sidewalk, while elevated viaducts (> SW_VERTICAL_BAND_M away) leave ground
  //     sidewalks intact.
  const bridgePad = Math.max(0.5, sidewalkWidthM + 0.6);
  const corrLeftArr = input.corridorLeftInterior;
  const corrRightArr = input.corridorRightInterior;
  const isBridgeEdgeOpen = (
    p0x: number,
    p0z: number,
    p0y: number,
    p1x: number,
    p1z: number,
    p1y: number,
    bDirX: number,
    bDirZ: number,
    outerPadM: number,
    bStartX: number,
    bStartZ: number,
    bEndX: number,
    bEndZ: number
  ): boolean => {
    for (let oi = 0; oi < profiles.length; oi++) {
      const op = profiles[oi];
      if (op.isBridge || op.road.tunnel || op.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || op.count < 2) continue;
      const oLast = op.count - 1;
      const isApproach =
        Math.hypot(op.xs[0] - bStartX, op.zs[0] - bStartZ) <= 2.2 ||
        Math.hypot(op.xs[0] - bEndX, op.zs[0] - bEndZ) <= 2.2 ||
        Math.hypot(op.xs[oLast] - bStartX, op.zs[oLast] - bStartZ) <= 2.2 ||
        Math.hypot(op.xs[oLast] - bEndX, op.zs[oLast] - bEndZ) <= 2.2;
      const hw = op.halfW;
      const coreTol = Math.max(0.4, hw + 0.05);
      for (let ok = 0; ok < op.count - 1; ok++) {
        const ax = op.xs[ok];
        const az = op.zs[ok];
        const bx = op.xs[ok + 1];
        const bz = op.zs[ok + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const len = Math.hypot(vx, vz);
        if (len < 1e-3) continue;
        const absDot = Math.abs((vx / len) * bDirX + (vz / len) * bDirZ);
        const isParallel = absDot >= 0.92;
        if (isParallel && isApproach) continue;
        const l2 = len * len;
        const tol = isParallel ? Math.max(0.5, hw + outerPadM - 0.05) : Math.max(0.5, hw - 0.15 + outerPadM);
        const maxDy = isParallel ? 2.2 : 1.5;
        const ay = op.ys ? op.ys[ok] : 0.5 * (op.leftYs[ok] + op.rightYs[ok]);
        const by = op.ys ? op.ys[ok + 1] : 0.5 * (op.leftYs[ok + 1] + op.rightYs[ok + 1]);
        let hitCount = 0;
        for (const s of [0, 0.25, 0.5, 0.75, 1.0]) {
          const px = p0x + (p1x - p0x) * s;
          const pz = p0z + (p1z - p0z) * s;
          const py = p0y + (p1y - p0y) * s;
          const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2));
          const cx = ax + vx * t;
          const cz = az + vz * t;
          const cy = ay + (by - ay) * t;
          if (Math.abs(py - cy) <= maxDy) {
            const d = Math.hypot(px - cx, pz - cz);
            if (d <= tol) {
              hitCount++;
              if (hitCount >= 2 || (s > 0 && s < 1 && d <= coreTol)) return true;
            }
          }
        }
      }
    }
    return false;
  };
  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    if (!p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const hasBrSw = p.road.roadClass >= 1 && p.road.roadClass <= 3;
    const outerPadFull = hasBrSw ? bridgeSidewalkWidthM + bridgeParapetThicknessM : 0;
    const outerTrimM = hasBrSw ? bridgeSidewalkWidthM + Math.max(0, bridgeParapetThicknessM - 0.02) : 0;
    const bLast = p.count - 1;
    const bSx = p.xs[0];
    const bSz = p.zs[0];
    const bEx = p.xs[bLast];
    const bEz = p.zs[bLast];
    const corrL = corrLeftArr?.[pi] ?? null;
    const corrR = corrRightArr?.[pi] ?? null;
    for (let k = 0; k < p.count - 1; k++) {
      let lx0 = p.xs[k] + p.lOffX[k];
      let lz0 = p.zs[k] + p.lOffZ[k];
      let rx0 = p.xs[k] + p.rOffX[k];
      let rz0 = p.zs[k] + p.rOffZ[k];
      let rx1 = p.xs[k + 1] + p.rOffX[k + 1];
      let rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
      let lx1 = p.xs[k + 1] + p.lOffX[k + 1];
      let lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
      const y0 = p.ys ? p.ys[k] : 0.5 * (p.leftYs[k] + p.rightYs[k]);
      const y1 = p.ys ? p.ys[k + 1] : 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]);
      if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
      if (outerTrimM > 0) {
        const dx = p.xs[k + 1] - p.xs[k];
        const dz = p.zs[k + 1] - p.zs[k];
        const len = Math.hypot(dx, dz) || 1;
        const bdx = dx / len;
        const bdz = dz / len;
        const openL =
          (corrL != null && (corrL[k] === 1 || corrL[k + 1] === 1)) ||
          isBridgeEdgeOpen(lx0, lz0, p.leftYs[k], lx1, lz1, p.leftYs[k + 1], bdx, bdz, outerPadFull, bSx, bSz, bEx, bEz);
        const openR =
          (corrR != null && (corrR[k] === 1 || corrR[k + 1] === 1)) ||
          isBridgeEdgeOpen(rx0, rz0, p.rightYs[k], rx1, rz1, p.rightYs[k + 1], bdx, bdz, outerPadFull, bSx, bSz, bEx, bEz);
        if (!openL) {
          const l0 = Math.hypot(p.lOffX[k], p.lOffZ[k]) || 1;
          const l1 = Math.hypot(p.lOffX[k + 1], p.lOffZ[k + 1]) || 1;
          lx0 += (p.lOffX[k] / l0) * outerTrimM;
          lz0 += (p.lOffZ[k] / l0) * outerTrimM;
          lx1 += (p.lOffX[k + 1] / l1) * outerTrimM;
          lz1 += (p.lOffZ[k + 1] / l1) * outerTrimM;
        }
        if (!openR) {
          const r0 = Math.hypot(p.rOffX[k], p.rOffZ[k]) || 1;
          const r1 = Math.hypot(p.rOffX[k + 1], p.rOffZ[k + 1]) || 1;
          rx0 += (p.rOffX[k] / r0) * outerTrimM;
          rz0 += (p.rOffZ[k] / r0) * outerTrimM;
          rx1 += (p.rOffX[k + 1] / r1) * outerTrimM;
          rz1 += (p.rOffZ[k + 1] / r1) * outerTrimM;
        }
      }
      const qMinX = Math.min(lx0, rx0, rx1, lx1);
      const qMaxX = Math.max(lx0, rx0, rx1, lx1);
      const qMinZ = Math.min(lz0, rz0, rz1, lz1);
      const qMaxZ = Math.max(lz0, rz0, rz1, lz1);
      if (qMaxX < -maxBoundM || qMinX > maxBoundM || qMaxZ < -maxBoundM || qMinZ > maxBoundM) continue;
      const qMinY = Math.min(y0, y1);
      const qMaxY = Math.max(y0, y1);
      const qParts: IntPath[] = [];
      if (pushPositiveQuadPartsMm(qParts, lx0, lz0, rx0, rz0, rx1, rz1, lx1, lz1) === 0) continue;
      for (let b = 0; b < bandPlan.bandCount; b++) {
        const list = bandPlan.bandPrims[b];
        let matched = false;
        for (let i = 0; i < list.length; i++) {
          const pr = list[i];
          if (pr.maxX + bridgePad < qMinX || qMaxX + bridgePad < pr.minX || pr.maxZ + bridgePad < qMinZ || qMaxZ + bridgePad < pr.minZ) {
            continue;
          }
          const yGap = qMinY > pr.yMax ? qMinY - pr.yMax : pr.yMin > qMaxY ? pr.yMin - qMaxY : 0;
          if (yGap <= SW_VERTICAL_BAND_M) {
            matched = true;
            break;
          }
        }
        if (matched) {
          for (let qi = 0; qi < qParts.length; qi++) fullAsphaltByBand[b].push(qParts[qi]);
        }
      }
    }
  }

  // 3. Add neighbor ground roads as subtraction masks (and eligible same-OSM continuations
  //    or border-adjacent spillover segments into eligibleByBand so borders never suffer abrupt cutoffs).
  const ensuredInBand = bandPlan.hasConflicts ? Array.from({ length: bc }, () => new Set<string>()) : null;
  const ensureCoLevelOwnAsphaltInBand = ensuredInBand
    ? (bandId: number, minX: number, maxX: number, minZ: number, maxZ: number, segY: number) => {
        const seen = ensuredInBand[bandId];
        const target = fullAsphaltByBand[bandId];
        for (let i = 0; i < ownSubPrims.length; i++) {
          const sp = ownSubPrims[i];
          if (sp.ownerBand === bandId) continue;
          if (sp.maxX < minX || maxX < sp.minX || sp.maxZ < minZ || maxZ < sp.minZ) continue;
          if (segY < sp.yMin - SW_VERTICAL_BAND_M || segY > sp.yMax + SW_VERTICAL_BAND_M) continue;
          if (seen.has(sp.key)) continue;
          seen.add(sp.key);
          for (let pi = 0; pi < sp.paths.length; pi++) target.push(sp.paths[pi]);
        }
      }
    : undefined;
  appendNeighborGroundRoads(
    neighborTiles,
    tileSizeM,
    maxBoundM,
    bandPlan,
    profiles,
    sampleLocalHeightY,
    sidewalkWidthM,
    fullAsphaltByBand,
    eligibleByBand,
    ensureCoLevelOwnAsphaltInBand
  );

  const halfMm = toMm(halfM);
  const tileRect: IntPath = [
    { X: -halfMm, Y: -halfMm },
    { X: halfMm, Y: -halfMm },
    { X: halfMm, Y: halfMm },
    { X: -halfMm, Y: halfMm },
  ];

  const nested: NestedPolyMm[] = [];
  for (let bandId = 0; bandId < bc; bandId++) {
    const eligiblePaths = eligibleByBand[bandId];
    const fullAsphaltPaths = fullAsphaltByBand[bandId];
    const taperedBandPaths = taperedBandByBand[bandId];
    const exclusionMasks = exclusionByBand[bandId];
    if (eligiblePaths.length === 0 && taperedBandPaths.length === 0) continue;

    // 4. Build combined sidewalk band = offset(eligibleAsphalt, sidewalkWidthM) ∪ taperedBandPaths.
    const combinedBandInputs: IntPath[] = [];
    if (eligiblePaths.length > 0) {
      const eligibleUnionRaw = unionPathsToPaths(eligiblePaths);
      if (eligibleUnionRaw.length > 0) {
        const eligibleClean = ClipperLib.Clipper.CleanPolygons(eligibleUnionRaw, SW_CLEAN_TOLERANCE_MM);
        const bandPaths = clipperInflatePaths(
          eligibleClean,
          Math.round(sidewalkWidthM * PLANTA_SCALE),
          1.25,
          80
        );
        for (let i = 0; i < bandPaths.length; i++) combinedBandInputs.push(bandPaths[i]);
      }
    }
    for (let i = 0; i < taperedBandPaths.length; i++) combinedBandInputs.push(taperedBandPaths[i]);
    if (combinedBandInputs.length === 0) continue;

    // 5. Subtract full asphalt union + taper/mouth exclusion masks within this vertical band only.
    const bandUnion = unionPathsToPaths(combinedBandInputs);
    if (bandUnion.length === 0) continue;
    const subtractRaw = unionPathsToPaths(
      exclusionMasks.length > 0 ? fullAsphaltPaths.concat(exclusionMasks) : fullAsphaltPaths
    );
    const subtractAll = closeAsphaltSubtractMask(subtractRaw, SW_ASPHALT_CLOSE_MM);
    const diffPaths = subtractAll.length > 0
      ? clipperDifferencePaths(bandUnion, subtractAll)
      : bandUnion;
    if (diffPaths.length === 0) continue;

    // 6. Drop tiny narrow wedge islands trapped between converging roads BEFORE clipping to tile bounds.
    const cleanedDiffRaw = ClipperLib.Clipper.CleanPolygons(diffPaths, SW_CLEAN_TOLERANCE_MM);
    const cleanedDiff = filterNarrowTrappedSidewalkIslands(cleanedDiffRaw, subtractAll, maxBoundM);
    const bandNested: NestedPolyMm[] = clipperIntersectPolyTree(
      cleanedDiff,
      [tileRect],
      SW_MIN_POLY_AREA_MM2,
      SW_MIN_HOLE_AREA_MM2
    );
    for (let i = 0; i < bandNested.length; i++) {
      bandNested[i].bandId = bandId;
      nested.push(bandNested[i]);
    }
  }
  return nested;
}

/**
 * Drops tiny isolated sidewalk outer rings (area < 6 m², not touching the buffered domain edge,
 * nowhere >= 1.60 m wide) whose perimeter is overwhelmingly bordered by asphalt. These are acute
 * wedge scraps trapped between converging roads rather than usable pedestrian sidewalks.
 */
function filterNarrowTrappedSidewalkIslands(
  paths: IntPath[],
  asphaltMask: IntPath[],
  maxBoundM: number
): IntPath[] {
  if (paths.length === 0 || asphaltMask.length === 0) return paths;
  const boundMm = toMm(maxBoundM - 2.0);
  const candidates: number[] = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    if (p.length < 3) continue;
    const area = ClipperLib.Clipper.Area(p);
    if (area <= 0 || area >= SW_TRAPPED_ISLAND_MAX_AREA_MM2) continue;
    let touchesBound = false;
    for (let k = 0; k < p.length; k++) {
      if (Math.abs(p[k].X) >= boundMm || Math.abs(p[k].Y) >= boundMm) {
        touchesBound = true;
        break;
      }
    }
    if (touchesBound) continue;
    candidates.push(i);
  }
  if (candidates.length === 0) return paths;

  const maskBboxes = asphaltMask.map((m) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let k = 0; k < m.length; k++) {
      const pt = m[k];
      if (pt.X < minX) minX = pt.X;
      if (pt.X > maxX) maxX = pt.X;
      if (pt.Y < minY) minY = pt.Y;
      if (pt.Y > maxY) maxY = pt.Y;
    }
    return { path: m, minX, maxX, minY, maxY };
  });

  const distSqToMask = (px: number, py: number, maxD: number): number => {
    let bestSq = maxD * maxD + 1;
    for (let mi = 0; mi < maskBboxes.length; mi++) {
      const mb = maskBboxes[mi];
      if (px < mb.minX - maxD || px > mb.maxX + maxD || py < mb.minY - maxD || py > mb.maxY + maxD) continue;
      const ring = mb.path;
      const n = ring.length;
      for (let e = 0, j = n - 1; e < n; j = e++) {
        const ax = ring[j].X, ay = ring[j].Y;
        const vx = ring[e].X - ax, vy = ring[e].Y - ay;
        const lenSq = vx * vx + vy * vy;
        let t = lenSq > 1e-6 ? ((px - ax) * vx + (py - ay) * vy) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = px - (ax + vx * t);
        const dy = py - (ay + vy * t);
        const dSq = dx * dx + dy * dy;
        if (dSq < bestSq) bestSq = dSq;
      }
    }
    return bestSq;
  };

  const dropIndices = new Set<number>();
  const curbDistSq = SW_TRAPPED_ISLAND_CURB_DIST_MM * SW_TRAPPED_ISLAND_CURB_DIST_MM;
  for (let ci = 0; ci < candidates.length; ci++) {
    const idx = candidates[ci];
    const p = paths[idx];
    // Keep any island that has a core at least 1.60 m wide anywhere (real 2.0 m sidewalk stub).
    if (clipperInflatePaths([p], -SW_TRAPPED_ISLAND_ERODE_MM, 2.0, 80).length > 0) continue;
    // Check fraction of perimeter bordered by asphalt (within 25 cm).
    let totalLen = 0;
    let curbLen = 0;
    const n = p.length;
    for (let e = 0, j = n - 1; e < n; j = e++) {
      const ax = p[j].X, ay = p[j].Y;
      const bx = p[e].X, by = p[e].Y;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1) continue;
      const steps = Math.max(1, Math.min(8, Math.ceil(len / 750)));
      const segStep = len / steps;
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const sx = ax + (bx - ax) * t;
        const sy = ay + (by - ay) * t;
        totalLen += segStep;
        if (distSqToMask(sx, sy, SW_TRAPPED_ISLAND_CURB_DIST_MM) <= curbDistSq) {
          curbLen += segStep;
        }
      }
    }
    if (totalLen > 0 && curbLen / totalLen >= SW_TRAPPED_ISLAND_CURB_FRAC) {
      dropIndices.add(idx);
    }
  }
  if (dropIndices.size === 0) return paths;

  // Also drop any hole rings that happen to be fully nested inside a dropped outer? (Trapped <6m² wedges have none.)
  return paths.filter((_, i) => !dropIndices.has(i));
}

/**
 * Morphologically closes the asphalt subtraction mask (inflate +r, deflate -r) and unions
 * it with the original mask so it strictly remains a superset of the asphalt while healing
 * hairline rounding cracks and narrow seam slits between adjacent road/junction polygons.
 */
function closeAsphaltSubtractMask(paths: IntPath[], radiusMm: number): IntPath[] {
  if (paths.length === 0 || radiusMm <= 0) return paths;
  const expanded = clipperInflatePaths(paths, radiusMm, SW_ASPHALT_CLOSE_MITER_LIMIT, 80);
  if (expanded.length === 0) return paths;
  const closed = clipperInflatePaths(expanded, -radiusMm, SW_ASPHALT_CLOSE_MITER_LIMIT, 80);
  if (closed.length === 0) return paths;
  return unionPathsToPaths(paths.concat(closed));
}

export interface SymmetricBorderSeamFieldInput {
  tileCenterX: number;
  tileCenterZ: number;
  tileSizeM: number;
  roadSources: ReadonlyArray<{
    centerX: number;
    centerZ: number;
    renderRoads: ReadonlyArray<RenderRoad>;
  }>;
  sampleFieldByClass: (lx: number, lz: number, roadClass: number) => number;
  roadYOffsetM: number;
  maxCrossSlope: number;
  sidewalkWidthM: number;
}

/**
 * Evaluates a strictly tile-symmetric border elevation field that tracks each
 * crossing vehicular road's actual roadClass, longitudinal slope, unified Y
 * offset, and clamped cross-slope instead of pulling border sidewalks onto the
 * raw class-2 hillside field. Both adjacent tiles read the same world-space
 * road segments and merged crossing tangents, so shared border vertices match
 * identically (Δ = 0).
 */
export function createSymmetricBorderSeamFieldY(
  input: SymmetricBorderSeamFieldInput
): (lx: number, lz: number) => number {
  const {
    tileCenterX,
    tileCenterZ,
    tileSizeM,
    roadSources,
    sampleFieldByClass,
    roadYOffsetM,
    maxCrossSlope,
    sidewalkWidthM,
  } = input;
  const tileHalfM = tileSizeM * 0.5;
  const snapBorderM = 0.25;
  const mergeWidthM = 0.15;
  const dupEpsM = 0.05;
  const outerBlendM = 4.0;

  interface BorderRoadSeg {
    ax: number; // world X start
    az: number; // world Z start
    bx: number; // world X end
    bz: number; // world Z end
    vx: number; // bx - ax
    vz: number; // bz - az
    invLenSq: number;
    px: number; // canonical unit normal X
    pz: number; // canonical unit normal Z
    halfW: number;
    roadClass: number;
  }

  const eastList: BorderRoadSeg[] = [];
  const westList: BorderRoadSeg[] = [];
  const southList: BorderRoadSeg[] = [];
  const northList: BorderRoadSeg[] = [];

  const eastX = tileCenterX + tileHalfM;
  const westX = tileCenterX - tileHalfM;
  const southZ = tileCenterZ + tileHalfM;
  const northZ = tileCenterZ - tileHalfM;

  const addSeg = (
    list: BorderRoadSeg[],
    ax: number,
    az: number,
    bx: number,
    bz: number,
    halfW: number,
    roadClass: number
  ) => {
    const vx = bx - ax;
    const vz = bz - az;
    const lenSq = vx * vx + vz * vz;
    if (lenSq < 1e-8) return;
    // Canonical endpoint order so duplicate segments from overlapping tile sources match identically.
    let sAx = ax, sAz = az, sBx = bx, sBz = bz;
    if (sAx > sBx + 1e-6 || (Math.abs(sAx - sBx) <= 1e-6 && sAz > sBz)) {
      sAx = bx; sAz = bz; sBx = ax; sBz = az;
    }
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (
        e.roadClass === roadClass &&
        Math.abs(e.halfW - halfW) <= mergeWidthM * 0.5 &&
        Math.abs(e.ax - sAx) <= dupEpsM &&
        Math.abs(e.az - sAz) <= dupEpsM &&
        Math.abs(e.bx - sBx) <= dupEpsM &&
        Math.abs(e.bz - sBz) <= dupEpsM
      ) {
        return;
      }
    }
    const len = Math.sqrt(lenSq);
    let ux = (sBx - sAx) / len;
    let uz = (sBz - sAz) / len;
    if (ux < -1e-6 || (Math.abs(ux) <= 1e-6 && uz < 0)) {
      ux = -ux;
      uz = -uz;
    }
    list.push({
      ax: sAx,
      az: sAz,
      bx: sBx,
      bz: sBz,
      vx: sBx - sAx,
      vz: sBz - sAz,
      invLenSq: 1 / lenSq,
      px: -uz,
      pz: ux,
      halfW,
      roadClass,
    });
  };

  const checkAxisCross = (
    list: BorderRoadSeg[],
    targetPerp: number,
    aPerp: number, bPerp: number,
    aAl: number, bAl: number,
    isXBorder: boolean,
    ax: number, az: number,
    bx: number, bz: number,
    halfW: number,
    roadClass: number
  ) => {
    const da = aPerp - targetPerp;
    const db = bPerp - targetPerp;
    // Skip segments whose along-border span lies completely outside this tile's border + margin.
    const minAl = Math.min(aAl, bAl);
    const maxAl = Math.max(aAl, bAl);
    const spanCenter = isXBorder ? tileCenterZ : tileCenterX;
    const spanPad = tileHalfM + halfW + sidewalkWidthM + outerBlendM + 4.0;
    if (maxAl < spanCenter - spanPad || minAl > spanCenter + spanPad) return;

    if (
      (da < 0 && db > 0) ||
      (da > 0 && db < 0) ||
      Math.abs(da) <= snapBorderM ||
      Math.abs(db) <= snapBorderM
    ) {
      addSeg(list, ax, az, bx, bz, halfW, roadClass);
    }
  };

  for (let si = 0; si < roadSources.length; si++) {
    const src = roadSources[si];
    const roads = src.renderRoads;
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (r.tunnel || r.bridge || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = r.ptsDm;
      const n = pts.length >> 1;
      if (n < 2) continue;
      const halfW = Math.max(1.5, r.widthM * 0.5);
      for (let k = 0; k < n - 1; k++) {
        const ax = src.centerX + pts[k * 2] * 0.1;
        const az = src.centerZ + pts[k * 2 + 1] * 0.1;
        const bx = src.centerX + pts[(k + 1) * 2] * 0.1;
        const bz = src.centerZ + pts[(k + 1) * 2 + 1] * 0.1;
        if (Math.hypot(bx - ax, bz - az) < 1e-4) continue;
        checkAxisCross(eastList, eastX, ax, bx, az, bz, true, ax, az, bx, bz, halfW, r.roadClass);
        checkAxisCross(westList, westX, ax, bx, az, bz, true, ax, az, bx, bz, halfW, r.roadClass);
        checkAxisCross(southList, southZ, az, bz, ax, bx, false, ax, az, bx, bz, halfW, r.roadClass);
        checkAxisCross(northList, northZ, az, bz, ax, bx, false, ax, az, bx, bz, halfW, r.roadClass);
      }
    }
  }

  const evalList = (list: BorderRoadSeg[], wx: number, wz: number, lx: number, lz: number): number => {
    let best: { seg: BorderRoadSeg; dSeg: number; planeY: number; innerR: number; norm: number } | null = null;
    const candidates: Array<{ gap: number; planeY: number }> = [];
    for (let i = 0; i < list.length; i++) {
      const seg = list[i];
      const innerR = seg.halfW + sidewalkWidthM;
      const outerR = innerR + outerBlendM;
      let t = ((wx - seg.ax) * seg.vx + (wz - seg.az) * seg.vz) * seg.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const qx = seg.ax + seg.vx * t;
      const qz = seg.az + seg.vz * t;
      const dqx = wx - qx;
      const dqz = wz - qz;
      const dSeg = Math.hypot(dqx, dqz);
      if (dSeg > outerR) continue;
      const qlx = qx - tileCenterX;
      const qlz = qz - tileCenterZ;
      const hC = sampleFieldByClass(qlx, qlz, seg.roadClass) + roadYOffsetM;
      const hL = sampleFieldByClass(qlx + seg.px * seg.halfW, qlz + seg.pz * seg.halfW, seg.roadClass) + roadYOffsetM;
      const hR = sampleFieldByClass(qlx - seg.px * seg.halfW, qlz - seg.pz * seg.halfW, seg.roadClass) + roadYOffsetM;
      const rawCs = (hL - hR) / (2 * seg.halfW);
      const cs = Math.max(-maxCrossSlope, Math.min(maxCrossSlope, rawCs));
      const safeHC = Number.isFinite(hC) ? hC : 0;
      const safeCs = Number.isFinite(cs) ? cs : 0;
      const dPerp = dqx * seg.px + dqz * seg.pz;
      const clampedPerp = Math.max(-innerR, Math.min(innerR, dPerp));
      const planeY = safeHC + safeCs * clampedPerp;
      const gap = Math.max(0, dSeg - seg.halfW);
      candidates.push({ gap, planeY });
      const norm = dSeg / innerR;
      if (!best || norm < best.norm - 1e-6 || (Math.abs(norm - best.norm) <= 1e-6 && seg.roadClass < best.seg.roadClass)) {
        best = { seg, dSeg, planeY, innerR, norm };
      }
    }
    if (!best) {
      return sampleFieldByClass(lx, lz, 2) + roadYOffsetM;
    }
    const refPlaneY = best.planeY;
    let roadPlaneY = refPlaneY;
    if (candidates.length > 1) {
      let wSum = 0;
      let ySum = 0;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        // Never average two vertically separated road levels (e.g., overpass vs ground street)
        if (Math.abs(cand.planeY - refPlaneY) > SW_VERTICAL_BAND_M) continue;
        const w = 1 / ((cand.gap + 0.25) * (cand.gap + 0.25));
        wSum += w;
        ySum += w * cand.planeY;
      }
      if (wSum > 0) roadPlaneY = ySum / wSum;
    }
    if (best.dSeg <= best.innerR) {
      return roadPlaneY;
    }
    const u = Math.min(1, (best.dSeg - best.innerR) / outerBlendM);
    const t = u * u * (3 - 2 * u);
    const baseY = sampleFieldByClass(lx, lz, best.seg.roadClass) + roadYOffsetM;
    return roadPlaneY * (1 - t) + baseY * t;
  };

  return (lx: number, lz: number): number => {
    const dEast = Math.abs(tileHalfM - lx);
    const dWest = Math.abs(lx + tileHalfM);
    const dSouth = Math.abs(tileHalfM - lz);
    const dNorth = Math.abs(lz + tileHalfM);
    const minD = Math.min(dEast, dWest, dSouth, dNorth);
    const wx = tileCenterX + lx;
    const wz = tileCenterZ + lz;
    if (minD === dEast && eastList.length > 0) return evalList(eastList, wx, wz, lx, lz);
    if (minD === dWest && westList.length > 0) return evalList(westList, wx, wz, lx, lz);
    if (minD === dSouth && southList.length > 0) return evalList(southList, wx, wz, lx, lz);
    if (minD === dNorth && northList.length > 0) return evalList(northList, wx, wz, lx, lz);
    return sampleFieldByClass(lx, lz, 2) + roadYOffsetM;
  };
}

const SW_UV_SCALE = 0.25;

interface CurbPolyline {
  /** Interleaved local-meter polyline points [x0, z0, x1, z1, ...]. */
  pts: number[];
  /** Cumulative arc-length at each vertex [0, s1, ..., totalLen]. */
  arcLen: number[];
  /** Total arc-length in meters. */
  totalLen: number;
  /** True when the whole ring is asphalt curb and closes seamlessly. */
  isClosed: boolean;
  /** Effective UV scale along arc-length (adjusted slightly on closed loops for seamless tiling). */
  vScale: number;
  /** Period in V units for closed loops (0 for open runs). */
  vPeriod: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface CurbProjResult {
  d: number;
  s: number;
  segIdx: number;
}

function projectPointToCurbPolyline(
  x: number,
  z: number,
  poly: CurbPolyline,
  out: CurbProjResult
): void {
  const pts = poly.pts;
  const arcLen = poly.arcLen;
  const nSeg = arcLen.length - 1;
  let bestDSq = Infinity;
  let bestS = 0;
  let bestSeg = 0;
  for (let i = 0; i < nSeg; i++) {
    const ax = pts[i * 2];
    const az = pts[i * 2 + 1];
    const bx = pts[i * 2 + 2];
    const bz = pts[i * 2 + 3];
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz;
    let t = l2 > 1e-8 ? ((x - ax) * vx + (z - az) * vz) / l2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = x - (ax + vx * t);
    const dz = z - (az + vz * t);
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDSq) {
      bestDSq = d2;
      bestS = arcLen[i] + t * (arcLen[i + 1] - arcLen[i]);
      bestSeg = i;
    }
  }
  out.d = Math.sqrt(bestDSq);
  out.s = bestS;
  out.segIdx = bestSeg;
}

function buildCurbPolylinesForRing(
  ring: Array<[number, number]>,
  isCurbEdge: boolean[]
): CurbPolyline[] {
  const n = ring.length;
  if (n < 2) return [];
  let curbCount = 0;
  for (let i = 0; i < n; i++) {
    if (isCurbEdge[i]) curbCount++;
  }
  if (curbCount === 0) return [];

  const finalizeRun = (pts: number[], isClosed: boolean): CurbPolyline | null => {
    const nv = pts.length >> 1;
    if (nv < 2) return null;
    const arcLen = new Array<number>(nv);
    arcLen[0] = 0;
    let total = 0;
    let minX = pts[0], maxX = pts[0], minZ = pts[1], maxZ = pts[1];
    for (let i = 1; i < nv; i++) {
      const px = pts[i * 2];
      const pz = pts[i * 2 + 1];
      total += Math.hypot(px - pts[i * 2 - 2], pz - pts[i * 2 - 1]);
      arcLen[i] = total;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    if (total < 0.05) return null;
    const vPeriod = isClosed ? Math.max(1, Math.round(total * SW_UV_SCALE)) : 0;
    const vScale = isClosed ? vPeriod / total : SW_UV_SCALE;
    return { pts, arcLen, totalLen: total, isClosed, vScale, vPeriod, minX, maxX, minZ, maxZ };
  };

  // All segments are asphalt curb -> single seamlessly closed loop.
  if (curbCount === n) {
    const pts: number[] = [];
    for (let i = 0; i < n; i++) pts.push(ring[i][0], ring[i][1]);
    pts.push(ring[0][0], ring[0][1]);
    const r = finalizeRun(pts, true);
    return r ? [r] : [];
  }

  // Start walking right after a non-curb edge so contiguous runs never split across index 0.
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (!isCurbEdge[i]) {
      start = (i + 1) % n;
      break;
    }
  }
  const out: CurbPolyline[] = [];
  let cur: number[] | null = null;
  for (let step = 0; step < n; step++) {
    const i = (start + step) % n;
    if (isCurbEdge[i]) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if (!cur) {
        cur = [a[0], a[1], b[0], b[1]];
      } else {
        cur.push(b[0], b[1]);
      }
    } else if (cur) {
      const r = finalizeRun(cur, false);
      if (r) out.push(r);
      cur = null;
    }
  }
  if (cur) {
    const r = finalizeRun(cur, false);
    if (r) out.push(r);
  }
  return out;
}

function buildElevationSampler(
  profiles: ReadonlyArray<AndenesPlantaProfile>,
  junctions: ReadonlyArray<ComputedJunction> | undefined,
  tileSizeM: number,
  sampleLocalHeightY: ((lx: number, lz: number) => number) | null | undefined,
  sampleSeamFieldY: ((lx: number, lz: number) => number) | null | undefined,
  curbHeightM: number,
  mixedCornerTapers: ReadonlyArray<MixedCornerTaperInfo>,
  bandPlan: VerticalBandPlan,
  worldCenterX = 0,
  worldCenterZ = 0,
  worldDepressedEdges?: BuildAndenesPlantaInput['worldDepressedEdges']
): {
  evalSidewalkY: (x: number, z: number, bandId?: number) => number;
  distToAsphaltEdge: (x: number, z: number, bandId?: number) => number;
} {
  const tileHalfM = tileSizeM * 0.5;
  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const half = tileHalfM + 24.0;
  const dim = Math.max(1, Math.ceil((half * 2) / cellSize));
  const edgeBuckets: Array<EdgeRef[] | null> = new Array(dim * dim).fill(null);
  const juncBuckets: Array<JunctionRef[] | null> = new Array(dim * dim).fill(null);

  // Exact border-crossing points along the 4 tile seam lines tagged with bandId so adjacent tiles
  // evaluate identical sidewalk Y at every shared seam vertex without mixing elevation levels.
  interface SeamCrossPt { along: number; y: number; elig: boolean; bandId: number; fromWorldDep?: boolean }
  const seamEast: SeamCrossPt[] = [];
  const seamWest: SeamCrossPt[] = [];
  const seamSouth: SeamCrossPt[] = [];
  const seamNorth: SeamCrossPt[] = [];
  const recordEdgeSeamCrossings = (
    ax: number, az: number, ay: number,
    bx: number, bz: number, by: number,
    elig: boolean,
    bandId: number,
    fromWorldDep = false
  ) => {
    const checkAxis = (
      aPerp: number, bPerp: number, aAl: number, bAl: number,
      target: number, out: SeamCrossPt[]
    ) => {
      const da = aPerp - target;
      const db = bPerp - target;
      if (Math.abs(da) <= SW_SEAM_ENDPOINT_SNAP_M && Number.isFinite(ay)) {
        out.push({ along: aAl, y: ay, elig, bandId, fromWorldDep });
      }
      if (Math.abs(db) <= SW_SEAM_ENDPOINT_SNAP_M && Number.isFinite(by)) {
        out.push({ along: bAl, y: by, elig, bandId, fromWorldDep });
      }
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = -da / (db - da);
        const y = ay + (by - ay) * t;
        if (Number.isFinite(y)) {
          out.push({ along: aAl + (bAl - aAl) * t, y, elig, bandId, fromWorldDep });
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
      const bandId = bandPlan.roadQuadBand.get(`${i}_${k}`) ?? 0;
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
          bandId,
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
          bandId,
          ax: rax, az: raz, ay: p.rightYs[k],
          bx: rbx, bz: rbz, by: p.rightYs[k + 1],
          vx: rvx, vz: rvz, invLenSq: 1 / rLenSq,
          isEligibleClass: isElig,
        });
      }
      const cy0 = p.ys ? p.ys[k] : 0.5 * (p.leftYs[k] + p.rightYs[k]);
      const cy1 = p.ys ? p.ys[k + 1] : 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]);
      recordEdgeSeamCrossings(p.xs[k], p.zs[k], cy0, p.xs[k + 1], p.zs[k + 1], cy1, isElig, bandId);
      recordEdgeSeamCrossings(lax, laz, p.leftYs[k], lbx, lbz, p.leftYs[k + 1], isElig, bandId);
      recordEdgeSeamCrossings(rax, raz, p.rightYs[k], rbx, rbz, p.rightYs[k + 1], isElig, bandId);
      // Record transverse end chords at endpoints near a tile border so diagonal crossings share
      // the exact same cross-sloped road surface height on both tiles.
      if (k === 0) {
        recordEdgeSeamCrossings(lax, laz, p.leftYs[0], rax, raz, p.rightYs[0], isElig, bandId);
      }
      if (k === p.count - 2) {
        recordEdgeSeamCrossings(lbx, lbz, p.leftYs[k + 1], rbx, rbz, p.rightYs[k + 1], isElig, bandId);
      }
    }
  }

  if (junctions && junctions.length > 0) {
    let nextJOwner = -1;
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const subs = extractJunctionSubPolysMm(j);
      if (subs.length === 0) continue;
      const jElig = junctionWantsSidewalkOffset(j);
      for (let si = 0; si < subs.length; si++) {
        const sub = subs[si];
        const bandId = bandPlan.juncSubBand.get(`${ji}_${si}`) ?? 0;
        const jRef: JunctionRef = {
          ownerId: nextJOwner--,
          bandId,
          j,
          elig: jElig,
          outerX: sub.outerX,
          outerZ: sub.outerZ,
          holesXZ: sub.holesXZ,
          minX: sub.minX,
          maxX: sub.maxX,
          minZ: sub.minZ,
          maxZ: sub.maxZ,
        };
        const pad = 4.0;
        const c0 = Math.max(0, Math.min(dim - 1, Math.floor((sub.minX - pad + half) * invCell)));
        const c1 = Math.max(0, Math.min(dim - 1, Math.floor((sub.maxX + pad + half) * invCell)));
        const r0 = Math.max(0, Math.min(dim - 1, Math.floor((sub.minZ - pad + half) * invCell)));
        const r1 = Math.max(0, Math.min(dim - 1, Math.floor((sub.maxZ + pad + half) * invCell)));
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const idx = r * dim + c;
            let b = juncBuckets[idx];
            if (!b) {
              b = [];
              juncBuckets[idx] = b;
            }
            b.push(jRef);
          }
        }
        const recordRingSeam = (rx: number[], rz: number[]) => {
          const n = rx.length;
          for (let i = 0; i < n; i++) {
            const k = (i + 1) % n;
            const ax = rx[i];
            const az = rz[i];
            const bx = rx[k];
            const bz = rz[k];
            if (
              Math.max(Math.abs(ax), Math.abs(bx)) >= tileHalfM - SW_SEAM_ENDPOINT_SNAP_M ||
              Math.max(Math.abs(az), Math.abs(bz)) >= tileHalfM - SW_SEAM_ENDPOINT_SNAP_M
            ) {
              recordEdgeSeamCrossings(
                ax, az, evalJunctionSurfaceY(j, ax, az),
                bx, bz, evalJunctionSurfaceY(j, bx, bz),
                jElig,
                bandId
              );
            }
          }
        };
        recordRingSeam(sub.outerX, sub.outerZ);
        for (let hi = 0; hi < sub.holesXZ.length; hi++) {
          recordRingSeam(sub.holesXZ[hi].x, sub.holesXZ[hi].z);
        }
      }
    }
  }

  // Record world-space depressed road crossings symmetrically on both sides of every tile seam
  // so a depressed trench ending at the border never causes one tile to pick crossY and the
  // neighbor tile to pick fieldY across SW_SEAM_TRENCH_TOL_M.
  if (worldDepressedEdges && worldDepressedEdges.length > 0) {
    for (let ei = 0; ei < worldDepressedEdges.length; ei++) {
      const e = worldDepressedEdges[ei];
      if (e.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const isElig = e.roadClass >= 1 && e.roadClass <= 3;
      const m = e.xs.length;
      for (let k = 0; k < m - 1; k++) {
        const drop0 = e.groundYs[k] - e.ys[k];
        const drop1 = e.groundYs[k + 1] - e.ys[k + 1];
        if (drop0 <= 0.25 && drop1 <= 0.25) continue;
        recordEdgeSeamCrossings(
          e.xs[k] - worldCenterX,
          e.zs[k] - worldCenterZ,
          e.ys[k],
          e.xs[k + 1] - worldCenterX,
          e.zs[k + 1] - worldCenterZ,
          e.ys[k + 1],
          isElig,
          0,
          true
        );
      }
    }
  }

  const distToRingSq = (x: number, z: number, rx: number[], rz: number[]): number => {
    const n = rx.length;
    let bestSq = Infinity;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = rx[i];
      const az = rz[i];
      const vx = rx[k] - ax;
      const vz = rz[k] - az;
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((x - ax) * vx + (z - az) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = x - (ax + vx * t);
      const dz = z - (az + vz * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < bestSq) bestSq = d2;
    }
    return bestSq;
  };

  const distToJunctionRef = (x: number, z: number, jRef: JunctionRef): number => {
    let bestSq = distToRingSq(x, z, jRef.outerX, jRef.outerZ);
    for (let hi = 0; hi < jRef.holesXZ.length; hi++) {
      const d2 = distToRingSq(x, z, jRef.holesXZ[hi].x, jRef.holesXZ[hi].z);
      if (d2 < bestSq) bestSq = d2;
    }
    return Math.sqrt(bestSq);
  };

  const sampleFallbackY = (x: number, z: number): number => {
    if (!sampleLocalHeightY) return curbHeightM;
    const h = sampleLocalHeightY(x, z);
    return (Number.isFinite(h) ? h : 0) + curbHeightM;
  };

  const candOwnerIds: number[] = [];
  const candDs: number[] = [];
  const candYs: number[] = [];
  const candEligs: number[] = [];
  const otherBandYsScratch: number[] = [];
  const gatherMaxDistSq = 4.5 * 4.5;

  const upsertCand = (ownerId: number, d: number, y: number, elig: boolean, overwrite: boolean): void => {
    for (let k = 0; k < candOwnerIds.length; k++) {
      if (candOwnerIds[k] === ownerId) {
        if (overwrite || d < candDs[k]) {
          candDs[k] = d;
          candYs[k] = y;
          candEligs[k] = elig ? 1 : 0;
        }
        return;
      }
    }
    candOwnerIds.push(ownerId);
    candDs.push(d);
    candYs.push(y);
    candEligs.push(elig ? 1 : 0);
  };

  const gatherCandidatesScratch = (
    x: number,
    z: number,
    bandId: number | undefined
  ): number => {
    candOwnerIds.length = 0;
    candDs.length = 0;
    candYs.length = 0;
    candEligs.length = 0;
    otherBandYsScratch.length = 0;
    const c = Math.max(0, Math.min(dim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((z + half) * invCell)));
    const filterByBand = bandId !== undefined && bandPlan.hasConflicts;
    const cellIdx = r * dim + c;
    const eList = edgeBuckets[cellIdx];
    if (eList) {
      for (let i = 0; i < eList.length; i++) {
        const e = eList[i];
        let t = ((x - e.ax) * e.vx + (z - e.az) * e.vz) * e.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = x - (e.ax + e.vx * t);
        const dz = z - (e.az + e.vz * t);
        const dSq = dx * dx + dz * dz;
        if (dSq <= gatherMaxDistSq) {
          const y = e.ay + (e.by - e.ay) * t;
          if (filterByBand && e.bandId !== bandId) {
            if (Number.isFinite(y)) otherBandYsScratch.push(y);
            continue;
          }
          if (Number.isFinite(y)) {
            upsertCand(e.ownerId, Math.sqrt(dSq), y, e.isEligibleClass, false);
          }
        }
      }
    }
    const jList = juncBuckets[cellIdx];
    if (jList) {
      for (let i = 0; i < jList.length; i++) {
        const jRef = jList[i];
        const d = distToJunctionRef(x, z, jRef);
        if (d <= 4.5) {
          const y = evalJunctionSurfaceY(jRef.j, x, z);
          if (filterByBand && jRef.bandId !== bandId) {
            if (Number.isFinite(y)) otherBandYsScratch.push(y);
            continue;
          }
          if (Number.isFinite(y)) {
            upsertCand(jRef.ownerId, d, y, jRef.elig, true);
          }
        }
      }
    }
    return candOwnerIds.length;
  };

  const pickSeamY = (
    pts: SeamCrossPt[],
    along: number,
    bandId: number | undefined,
    refY: number | null
  ): number | null => {
    const filterByBand = bandId !== undefined && bandPlan.hasConflicts;
    let best: SeamCrossPt | null = null;
    let bestD = SW_SEAM_SEARCH_RADIUS_M;
    const scan = (requireSameBand: boolean) => {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (requireSameBand && p.bandId !== bandId) continue;
        if (refY !== null && Math.abs(p.y - refY) > SW_VERTICAL_BAND_M) continue;
        const d = Math.abs(p.along - along);
        if (d < bestD - 1e-4 || (Math.abs(d - bestD) <= 1e-4 && best && p.elig && !best.elig)) {
          bestD = d;
          best = p;
        }
      }
    };
    if (filterByBand) {
      scan(true);
      if (best) return (best as SeamCrossPt).y;
    }
    scan(false);
    return best ? (best as SeamCrossPt).y : null;
  };

  const evalSidewalkY = (x: number, z: number, bandId?: number): number => {
    const dEast = Math.abs(tileHalfM - x);
    const dWest = Math.abs(x + tileHalfM);
    const dSouth = Math.abs(tileHalfM - z);
    const dNorth = Math.abs(z + tileHalfM);
    const minBorderD = Math.min(dEast, dWest, dSouth, dNorth);

    let candCount = gatherCandidatesScratch(x, z, bandId);
    if (candCount === 0 && bandId !== undefined && bandPlan.hasConflicts) {
      // Fallback only if precomputed polygons lacked a matching band entry.
      candCount = gatherCandidatesScratch(x, z, undefined);
    }
    let interiorY: number | null = null;
    if (candCount > 0) {
      // Find closest eligible (sidewalk-owning) candidate in this band first; if none, closest overall.
      // Then strictly keep ALL candidates (including other eligible roads!) within SW_VERTICAL_BAND_M
      // of that owning level so a road at another elevation (~7 m away) can never pull vertices diagonally.
      let bestEligIdx = -1;
      let nearestAnyIdx = 0;
      for (let i = 0; i < candCount; i++) {
        const d = candDs[i];
        if (d < candDs[nearestAnyIdx]) nearestAnyIdx = i;
        if (!candEligs[i]) continue;
        if (bestEligIdx < 0 || d < candDs[bestEligIdx]) bestEligIdx = i;
      }
      const refOwnerY = bestEligIdx >= 0 ? candYs[bestEligIdx] : candYs[nearestAnyIdx];
      let bestIdx = -1;
      for (let i = 0; i < candCount; i++) {
        if (Math.abs(candYs[i] - refOwnerY) > SW_VERTICAL_BAND_M) continue;
        if (
          bestIdx < 0 ||
          candDs[i] < candDs[bestIdx] - 1e-4 ||
          (Math.abs(candDs[i] - candDs[bestIdx]) <= 1e-4 && candEligs[i] && !candEligs[bestIdx])
        ) {
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const bestD = candDs[bestIdx];
        const bestY = candYs[bestIdx];
        const blendBand = bestD + 0.45;
        let wSum = 0;
        let ySum = 0;
        for (let i = 0; i < candCount; i++) {
          const cy = candYs[i];
          if (Math.abs(cy - refOwnerY) > SW_VERTICAL_BAND_M) continue;
          const cd = candDs[i];
          if (cd > blendBand) continue;
          if (Math.abs(cy - bestY) > 1.2) continue;
          const w = 1 / ((cd + 0.15) * (cd + 0.15));
          wSum += w;
          ySum += w * cy;
        }
        interiorY = wSum > 0 ? ySum / wSum : bestY;
      }
    }

    const localCurbH =
      mixedCornerTapers.length > 0
        ? (evalMixedCornerCurbHeightM(x, z, mixedCornerTapers, curbHeightM, interiorY ?? undefined) ?? curbHeightM)
        : curbHeightM;

    const hasMultiLevelSeamCrossing = (pts: SeamCrossPt[], along: number): boolean => {
      for (let i = 0; i < pts.length; i++) {
        const pi = pts[i];
        if (Math.abs(pi.along - along) > SW_MULTI_LEVEL_SEAM_ALONG_M) continue;
        for (let j = i + 1; j < pts.length; j++) {
          const pj = pts[j];
          if (Math.abs(pj.along - along) > SW_MULTI_LEVEL_SEAM_ALONG_M) continue;
          if (
            Math.abs(pi.along - pj.along) <= SW_MULTI_LEVEL_SEAM_ALONG_M &&
            Math.abs(pi.y - pj.y) > SW_BAND_CONFLICT_DY_M
          ) {
            return true;
          }
        }
      }
      return false;
    };

    let hasRealOtherBand = false;
    if (interiorY !== null) {
      for (let i = 0; i < otherBandYsScratch.length; i++) {
        if (Math.abs(otherBandYsScratch[i] - interiorY) > SW_BAND_CONFLICT_DY_M) {
          hasRealOtherBand = true;
          break;
        }
      }
    }

    let seamY: number | null = null;
    if (minBorderD < SW_SEAM_BLEND_DIST_M) {
      let seamPts: SeamCrossPt[];
      let along: number;
      if (minBorderD === dEast) {
        seamPts = seamEast;
        along = z;
      } else if (minBorderD === dWest) {
        seamPts = seamWest;
        along = z;
      } else if (minBorderD === dSouth) {
        seamPts = seamSouth;
        along = x;
      } else {
        seamPts = seamNorth;
        along = x;
      }
      const isLocalMultiLevel = hasRealOtherBand || hasMultiLevelSeamCrossing(seamPts, along);
      const crossY = pickSeamY(seamPts, along, bandId, isLocalMultiLevel ? interiorY : null);

      let fieldY: number | null = null;
      if (sampleSeamFieldY) {
        const fy = sampleSeamFieldY(x, z);
        if (Number.isFinite(fy)) fieldY = fy;
      }

      if (isLocalMultiLevel) {
        // Multi-level border seam: never pull upper/lower decks toward their averaged road field.
        const fieldAgreesWithLevel =
          fieldY !== null &&
          (interiorY === null || Math.abs(fieldY - interiorY) <= SW_SEAM_FIELD_TOL_M) &&
          (crossY === null || Math.abs(fieldY - crossY) <= SW_SEAM_FIELD_TOL_M);
        if (fieldAgreesWithLevel) {
          seamY = fieldY;
        } else if (crossY !== null) {
          seamY = crossY;
        } else if (interiorY !== null) {
          seamY = interiorY;
        } else {
          seamY = fieldY;
        }
      } else {
        // Single-level border seam: prefer the strictly symmetric fieldY (Δ = 0.000 m across
        // both tiles) so tile-local interiorY differences on sloped hills never cause vertical
        // steps or warped triangles at the border. Keep crossY only for true world-space
        // depressed trenches (when worldDepressedEdges is supplied, both tiles agree identically).
        const hasWorldDepList = worldDepressedEdges !== undefined;
        let depCrossY: number | null = null;
        if (hasWorldDepList) {
          let bestDepD = SW_SEAM_SEARCH_RADIUS_M;
          for (let i = 0; i < seamPts.length; i++) {
            const p = seamPts[i];
            if (!p.fromWorldDep) continue;
            const d = Math.abs(p.along - along);
            if (d < bestDepD - 1e-4) {
              bestDepD = d;
              depCrossY = p.y;
            }
          }
        } else {
          depCrossY = crossY;
        }
        const isDepressedTrenchSeam =
          depCrossY !== null && fieldY !== null && fieldY - depCrossY > SW_SEAM_TRENCH_TOL_M;
        if (isDepressedTrenchSeam) {
          seamY = depCrossY;
        } else if (fieldY !== null) {
          seamY = fieldY;
        } else if (crossY !== null) {
          seamY = crossY;
        } else {
          seamY = interiorY;
        }
      }
    }

    if (interiorY === null) {
      if (seamY !== null) {
        if (minBorderD <= SW_TILE_BORDER_EPS_M) return seamY + curbHeightM;
        const u = Math.max(0, Math.min(1, minBorderD / SW_SEAM_BLEND_DIST_M));
        const t = u * u * (3 - 2 * u);
        return seamY + curbHeightM * (1 - t) + localCurbH * t;
      }
      return sampleFallbackY(x, z);
    }
    if (seamY !== null && minBorderD < SW_SEAM_BLEND_DIST_M) {
      if (minBorderD <= SW_TILE_BORDER_EPS_M) {
        return seamY + curbHeightM;
      }
      const u = minBorderD / SW_SEAM_BLEND_DIST_M;
      const t = u * u * (3 - 2 * u);
      const blended = seamY * (1 - t) + interiorY * t;
      const blendedCurbH = curbHeightM * (1 - t) + localCurbH * t;
      return (Number.isFinite(blended) ? blended : 0) + blendedCurbH;
    }
    return (Number.isFinite(interiorY) ? interiorY : 0) + localCurbH;
  };

  const distToAsphaltEdge = (x: number, z: number, bandId?: number): number => {
    let count = gatherCandidatesScratch(x, z, bandId);
    if (count === 0 && bandId !== undefined && bandPlan.hasConflicts) {
      count = gatherCandidatesScratch(x, z, undefined);
    }
    let best = Infinity;
    for (let i = 0; i < count; i++) {
      if (candDs[i] < best) best = candDs[i];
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
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number, au: number, av: number,
  bx: number, by: number, bz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cu: number, cv: number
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
    const e0x = bx - ax, e0z = bz - az;
    const e1x = cx - bx, e1z = cz - bz;
    const e2x = ax - cx, e2z = az - cz;
    const maxEdgeSq = Math.max(e0x * e0x + e0z * e0z, e1x * e1x + e1z * e1z, e2x * e2x + e2z * e2z);
    if (maxEdgeSq > 1e-8 && (2 * areaXZ) / Math.sqrt(maxEdgeSq) < SW_COLLINEAR_SLIVER_MAX_H_M) return;
  }
  const p1x = crossY >= 0 ? bx : cx;
  const p1y = crossY >= 0 ? by : cy;
  const p1z = crossY >= 0 ? bz : cz;
  const p1u = crossY >= 0 ? bu : cu;
  const p1v = crossY >= 0 ? bv : cv;
  const p2x = crossY >= 0 ? cx : bx;
  const p2y = crossY >= 0 ? cy : by;
  const p2z = crossY >= 0 ? cz : bz;
  const p2u = crossY >= 0 ? cu : bu;
  const p2v = crossY >= 0 ? cv : bv;
  const ux = p1x - ax, uy = p1y - ay, uz = p1z - az;
  const vx = p2x - ax, vy = p2y - ay, vz = p2z - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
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
  const v = buf.vCount;
  if (v + 3 > (buf.uv.length >>> 1)) ensureFastLayerCap(buf, 3);
  const pos = buf.pos;
  const norm = buf.norm;
  const uv = buf.uv;
  const col = buf.col;
  const i3 = v * 3;
  const i2 = v * 2;
  const r = SW_COLOR_TOP[0];
  const g = SW_COLOR_TOP[1];
  const b = SW_COLOR_TOP[2];
  pos[i3] = ax; pos[i3 + 1] = ay; pos[i3 + 2] = az;
  pos[i3 + 3] = p1x; pos[i3 + 4] = p1y; pos[i3 + 5] = p1z;
  pos[i3 + 6] = p2x; pos[i3 + 7] = p2y; pos[i3 + 8] = p2z;
  norm[i3] = nx; norm[i3 + 1] = ny; norm[i3 + 2] = nz;
  norm[i3 + 3] = nx; norm[i3 + 4] = ny; norm[i3 + 5] = nz;
  norm[i3 + 6] = nx; norm[i3 + 7] = ny; norm[i3 + 8] = nz;
  const vBase = Math.floor((av + p1v + p2v) / 3);
  uv[i2] = au; uv[i2 + 1] = av - vBase;
  uv[i2 + 2] = p1u; uv[i2 + 3] = p1v - vBase;
  uv[i2 + 4] = p2u; uv[i2 + 5] = p2v - vBase;
  col[i3] = r; col[i3 + 1] = g; col[i3 + 2] = b;
  col[i3 + 3] = r; col[i3 + 4] = g; col[i3 + 5] = b;
  col[i3 + 6] = r; col[i3 + 7] = g; col[i3 + 8] = b;
  buf.vCount = v + 3;
}

function emitVerticalEdgeQuad(
  buf: FastLayerBuffer,
  ax: number, aTopY: number, aBotY: number, az: number,
  bx: number, bTopY: number, bBotY: number, bz: number,
  outNX: number, outNZ: number,
  u0: number, u1: number,
  color: readonly [number, number, number]
): void {
  if (!Number.isFinite(aTopY) || !Number.isFinite(bTopY)) return;
  if (aTopY <= aBotY + 1e-4 && bTopY <= bBotY + 1e-4) return;
  const v = buf.vCount;
  if (v + 6 > (buf.uv.length >>> 1)) ensureFastLayerCap(buf, 6);
  const pos = buf.pos;
  const norm = buf.norm;
  const uv = buf.uv;
  const col = buf.col;
  const i3 = v * 3;
  const i2 = v * 2;
  const r = color[0];
  const g = color[1];
  const b = color[2];
  const dot = -(bz - az) * outNX + (bx - ax) * outNZ;
  if (dot >= 0) {
    pos[i3] = ax; pos[i3 + 1] = aBotY; pos[i3 + 2] = az;
    pos[i3 + 3] = bx; pos[i3 + 4] = bBotY; pos[i3 + 5] = bz;
    pos[i3 + 6] = bx; pos[i3 + 7] = bTopY; pos[i3 + 8] = bz;
    pos[i3 + 9] = ax; pos[i3 + 10] = aBotY; pos[i3 + 11] = az;
    pos[i3 + 12] = bx; pos[i3 + 13] = bTopY; pos[i3 + 14] = bz;
    pos[i3 + 15] = ax; pos[i3 + 16] = aTopY; pos[i3 + 17] = az;
    uv[i2] = 0; uv[i2 + 1] = u0;
    uv[i2 + 2] = 0; uv[i2 + 3] = u1;
    uv[i2 + 4] = 0.12; uv[i2 + 5] = u1;
    uv[i2 + 6] = 0; uv[i2 + 7] = u0;
    uv[i2 + 8] = 0.12; uv[i2 + 9] = u1;
    uv[i2 + 10] = 0.12; uv[i2 + 11] = u0;
  } else {
    pos[i3] = ax; pos[i3 + 1] = aBotY; pos[i3 + 2] = az;
    pos[i3 + 3] = bx; pos[i3 + 4] = bTopY; pos[i3 + 5] = bz;
    pos[i3 + 6] = bx; pos[i3 + 7] = bBotY; pos[i3 + 8] = bz;
    pos[i3 + 9] = ax; pos[i3 + 10] = aBotY; pos[i3 + 11] = az;
    pos[i3 + 12] = ax; pos[i3 + 13] = aTopY; pos[i3 + 14] = az;
    pos[i3 + 15] = bx; pos[i3 + 16] = bTopY; pos[i3 + 17] = bz;
    uv[i2] = 0; uv[i2 + 1] = u0;
    uv[i2 + 2] = 0.12; uv[i2 + 3] = u1;
    uv[i2 + 4] = 0; uv[i2 + 5] = u1;
    uv[i2 + 6] = 0; uv[i2 + 7] = u0;
    uv[i2 + 8] = 0.12; uv[i2 + 9] = u0;
    uv[i2 + 10] = 0.12; uv[i2 + 11] = u1;
  }
  for (let i = 0; i < 6; i++) {
    const o = i3 + i * 3;
    norm[o] = outNX; norm[o + 1] = 0; norm[o + 2] = outNZ;
    col[o] = r; col[o + 1] = g; col[o + 2] = b;
  }
  buf.vCount = v + 6;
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
  const vertStride = verts.length;
  const edgeKey = (a: number, b: number): number => (a < b ? a * vertStride + b : b * vertStride + a);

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
    const adj = new Map<number, number[]>();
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

  const bandPlan =
    input.precomputedBandPlan ??
    assignVerticalBands(
      input.profiles,
      input.junctions,
      input.tileSizeM,
      worldCenterX,
      worldCenterZ,
      sidewalkWidthM
    );
  const { evalSidewalkY, distToAsphaltEdge } = buildElevationSampler(
    input.profiles,
    input.junctions,
    input.tileSizeM,
    input.sampleLocalHeightY,
    input.sampleSeamFieldY,
    curbHeightM,
    mixedCornerTapers,
    bandPlan,
    worldCenterX,
    worldCenterZ,
    input.worldDepressedEdges
  );

  const buf = makeFastLayerBuf(16384);
  const outPolys: AndenesPlantaPolygon[] = [];
  let totalAreaM2 = 0;

  const yCacheNum = new Map<number, number>();
  let yCacheStr: Map<string, number> | null = null;
  const getY = (x: number, z: number, bandId: number): number => {
    const ix = Math.round(x * 1000);
    const iz = Math.round(z * 1000);
    if (bandId >= 0 && bandId < 8192 && ix >= -524288 && ix < 524288 && iz >= -524288 && iz < 524288) {
      const key = bandId * 1_099_511_627_776 + (ix + 524288) * 1_048_576 + (iz + 524288);
      const hit = yCacheNum.get(key);
      if (hit !== undefined) return hit;
      const y = evalSidewalkY(x, z, bandId);
      yCacheNum.set(key, y);
      return y;
    }
    if (!yCacheStr) yCacheStr = new Map<string, number>();
    const key = `${bandId}_${ix}_${iz}`;
    const hit = yCacheStr.get(key);
    if (hit !== undefined) return hit;
    const y = evalSidewalkY(x, z, bandId);
    yCacheStr.set(key, y);
    return y;
  };

  // Bucket un-gridded nested polygons per (bandId, cellX, cellZ) so different elevation bands
  // are never merged or triangulated together.
  const cellMm = SW_CELL_SIZE_M * PLANTA_SCALE;
  const cxMin = Math.floor(-halfM / SW_CELL_SIZE_M);
  const cxMax = Math.ceil(halfM / SW_CELL_SIZE_M) - 1;
  const czMin = Math.floor(-halfM / SW_CELL_SIZE_M);
  const czMax = Math.ceil(halfM / SW_CELL_SIZE_M) - 1;
  interface IndexedNestedPoly {
    poly: NestedPolyMm;
    holeBoxes: Array<{ minX: number; maxX: number; minY: number; maxY: number }>;
    curbRuns: CurbPolyline[];
  }
  const cSpan = cxMax - cxMin + 2;
  const rSpan = czMax - czMin + 2;
  const crSpan = cSpan * rSpan;
  const cellPolys = new Map<number, { bandId: number; c: number; r: number; polys: IndexedNestedPoly[] }>();

  const emitRingEdges = (ring: Array<[number, number]>, isHole: boolean, bandId: number): CurbPolyline[] => {
    let vDist = 0;
    const isAsphaltCurbFlags = new Array<boolean>(ring.length);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.sqrt(dx * dx + dz * dz);
      const mx = 0.5 * (a[0] + b[0]);
      const mz = 0.5 * (a[1] + b[1]);
      const onTileBorder = isSameTileBorderEdge(a[0], a[1], b[0], b[1], halfM);
      const isAsphaltCurb = !onTileBorder && distToAsphaltEdge(mx, mz, bandId) <= SW_CURB_DETECT_DIST_M;
      isAsphaltCurbFlags[i] = isAsphaltCurb;
      if (len < 0.02) continue;
      const v0 = vDist * 0.25;
      vDist += len;
      const v1 = vDist * 0.25;
      if (onTileBorder) continue;
      if (nearWallFn && (nearWallFn(a[0], a[1]) || nearWallFn(b[0], b[1]) || nearWallFn(mx, mz))) continue;

      const outNX = dz / len;
      const outNZ = -dx / len;
      const aTop = getY(a[0], a[1], bandId);
      const bTop = getY(b[0], b[1], bandId);
      const isCurb = isHole || isAsphaltCurb;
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
    return buildCurbPolylinesForRing(ring, isAsphaltCurbFlags);
  };

  const snapTileBorderMm = (valMm: number): boolean => Math.abs(Math.abs(valMm) - halfMm) <= 2;

  for (let pi = 0; pi < nested.length; pi++) {
    const poly = nested[pi];
    const bandId = poly.bandId ?? 0;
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

    // Curb / skirt vertical faces and continuous UV runs come from un-gridded outer/hole rings.
    const curbRuns: CurbPolyline[] = [
      ...emitRingEdges(subdivideRingLocalM(poly.outer, SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapTileBorderMm, halfMm), false, bandId),
    ];
    for (let hi = 0; hi < poly.holes.length; hi++) {
      const hRuns = emitRingEdges(subdivideRingLocalM(poly.holes[hi], SW_MAX_EDGE_SUBDIV_M, worldCenterX, worldCenterZ, snapTileBorderMm, halfMm), true, bandId);
      for (let ri = 0; ri < hRuns.length; ri++) curbRuns.push(hRuns[ri]);
    }

    const bb = computePathBBoxMm(poly.outer);
    const holeBoxes = poly.holes.length > 0 ? poly.holes.map(computePathBBoxMm) : [];
    const indexed: IndexedNestedPoly = { poly, holeBoxes, curbRuns };
    const c0 = Math.max(cxMin, Math.floor(bb.minX / cellMm));
    const c1 = Math.min(cxMax, Math.floor(bb.maxX / cellMm));
    const r0 = Math.max(czMin, Math.floor(bb.minY / cellMm));
    const r1 = Math.min(czMax, Math.floor(bb.maxY / cellMm));
    for (let r = r0; r <= r1; r++) {
      const rOff = (r - czMin) * cSpan;
      for (let c = c0; c <= c1; c++) {
        const key = bandId * crSpan + rOff + (c - cxMin);
        let entry = cellPolys.get(key);
        if (!entry) {
          entry = { bandId, c, r, polys: [] };
          cellPolys.set(key, entry);
        }
        entry.polys.push(indexed);
      }
    }
  }

  // Triangulate each (band, cell) independently against its exact local rectangle.
  const cellRect: IntPath = [
    { X: 0, Y: 0 },
    { X: 0, Y: 0 },
    { X: 0, Y: 0 },
    { X: 0, Y: 0 },
  ];
  const cellSubjects: IntPath[] = [];
  for (const [, entry] of cellPolys) {
    const { bandId, c, r, polys } = entry;
    const x0 = Math.max(-halfMm, c * cellMm);
    const x1 = Math.min(halfMm, (c + 1) * cellMm);
    const z0 = Math.max(-halfMm, r * cellMm);
    const z1 = Math.min(halfMm, (r + 1) * cellMm);
    if (x1 <= x0 || z1 <= z0) continue;

    cellRect[0].X = x0; cellRect[0].Y = z0;
    cellRect[1].X = x1; cellRect[1].Y = z0;
    cellRect[2].X = x1; cellRect[2].Y = z1;
    cellRect[3].X = x0; cellRect[3].Y = z1;
    cellSubjects.length = 0;
    for (let i = 0; i < polys.length; i++) {
      const { poly, holeBoxes } = polys[i];
      cellSubjects.push(poly.outer);
      for (let hi = 0; hi < poly.holes.length; hi++) {
        const hb = holeBoxes[hi];
        if (hb.maxX < x0 || hb.minX > x1 || hb.maxY < z0 || hb.minY > z1) continue;
        cellSubjects.push(poly.holes[hi]);
      }
    }
    const cellNested: NestedPolyMm[] = clipperIntersectPolyTree(
      cellSubjects,
      [cellRect],
      25_000,
      10_000
    );
    if (cellNested.length === 0) continue;

    const snapCellEdgeMm = (valMm: number, isX: boolean): boolean =>
      isX ? Math.abs(valMm - x0) <= 2 || Math.abs(valMm - x1) <= 2 : Math.abs(valMm - z0) <= 2 || Math.abs(valMm - z1) <= 2;

    const cellRuns: CurbPolyline[] = [];
    const cx0M = x0 / PLANTA_SCALE - 6.0;
    const cx1M = x1 / PLANTA_SCALE + 6.0;
    const cz0M = z0 / PLANTA_SCALE - 6.0;
    const cz1M = z1 / PLANTA_SCALE + 6.0;
    for (let i = 0; i < polys.length; i++) {
      const runs = polys[i].curbRuns;
      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        if (run.maxX < cx0M || run.minX > cx1M || run.maxZ < cz0M || run.minZ > cz1M) continue;
        cellRuns.push(run);
      }
    }
    const projScratch: CurbProjResult = { d: 0, s: 0, segIdx: 0 };
    const projA: CurbProjResult = { d: 0, s: 0, segIdx: 0 };
    const projB: CurbProjResult = { d: 0, s: 0, segIdx: 0 };
    const projC: CurbProjResult = { d: 0, s: 0, segIdx: 0 };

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

      const nVerts = allVerts.length;
      const vertYs = new Float64Array(nVerts);
      const vertRunIdx = new Int32Array(nVerts).fill(-1);
      const vertU = new Float64Array(nVerts);
      const vertV = new Float64Array(nVerts);
      const vertSeg = new Int32Array(nVerts);

      for (let vi = 0; vi < nVerts; vi++) {
        const vx = allVerts[vi][0];
        const vz = allVerts[vi][1];
        vertYs[vi] = getY(vx, vz, bandId);
        let bestRun = -1;
        let bestD = Infinity;
        let bestS = 0;
        let bestSeg = 0;
        for (let ri = 0; ri < cellRuns.length; ri++) {
          const run = cellRuns[ri];
          if (vx < run.minX - 6.0 || vx > run.maxX + 6.0 || vz < run.minZ - 6.0 || vz > run.maxZ + 6.0) continue;
          projectPointToCurbPolyline(vx, vz, run, projScratch);
          if (projScratch.d < bestD) {
            bestD = projScratch.d;
            bestS = projScratch.s;
            bestSeg = projScratch.segIdx;
            bestRun = ri;
          }
        }
        if (bestRun >= 0 && bestD <= 6.0) {
          vertRunIdx[vi] = bestRun;
          vertU[vi] = bestD * SW_UV_SCALE;
          vertV[vi] = bestS * cellRuns[bestRun].vScale;
          vertSeg[vi] = bestSeg;
        } else {
          vertU[vi] = (vx + worldCenterX) * SW_UV_SCALE;
          vertV[vi] = (vz + worldCenterZ) * SW_UV_SCALE;
        }
      }

      let cpMaxU = 0;
      let cpHasRun = false;
      let cpDomRunIdx = -1;
      let cpDomSegIdx = 0;
      let cpDomSegLen = -1;
      for (let vi = 0; vi < nVerts; vi++) {
        const ri = vertRunIdx[vi];
        if (ri < 0) continue;
        cpHasRun = true;
        if (vertU[vi] > cpMaxU) cpMaxU = vertU[vi];
        const run = cellRuns[ri];
        const si = vertSeg[vi];
        const sLen = run.arcLen[si + 1] - run.arcLen[si];
        if (sLen > cpDomSegLen) {
          cpDomSegLen = sLen;
          cpDomRunIdx = ri;
          cpDomSegIdx = si;
        }
      }
      // Narrow median / splitter island (< ~0.6 m from curb everywhere): use one planar curb-aligned frame for the whole polygon.
      const cpIsNarrowStrip = cpHasRun && cpDomRunIdx >= 0 && cpMaxU < 0.15;

      const emitSegTangentTri = (
        run: CurbPolyline,
        segIdx: number,
        a: [number, number], ya: number,
        b: [number, number], yb: number,
        cPt: [number, number], yc: number
      ) => {
        const ax0 = run.pts[segIdx * 2];
        const az0 = run.pts[segIdx * 2 + 1];
        const bx0 = run.pts[segIdx * 2 + 2];
        const bz0 = run.pts[segIdx * 2 + 3];
        const vx = bx0 - ax0;
        const vz = bz0 - az0;
        const len = Math.hypot(vx, vz) || 1;
        const tx = vx / len;
        const tz = vz / len;
        let nx = -tz;
        let nz = tx;
        if (!cpIsNarrowStrip) {
          const mx = (a[0] + b[0] + cPt[0]) / 3;
          const mz = (a[1] + b[1] + cPt[1]) / 3;
          if ((mx - ax0) * nx + (mz - az0) * nz < 0) {
            nx = -nx;
            nz = -nz;
          }
        }
        const s0 = run.arcLen[segIdx];
        const au = ((a[0] - ax0) * nx + (a[1] - az0) * nz) * SW_UV_SCALE;
        const bu = ((b[0] - ax0) * nx + (b[1] - az0) * nz) * SW_UV_SCALE;
        const cu = ((cPt[0] - ax0) * nx + (cPt[1] - az0) * nz) * SW_UV_SCALE;
        const av = (s0 + (a[0] - ax0) * tx + (a[1] - az0) * tz) * run.vScale;
        const bv = (s0 + (b[0] - ax0) * tx + (b[1] - az0) * tz) * run.vScale;
        const cv = (s0 + (cPt[0] - ax0) * tx + (cPt[1] - az0) * tz) * run.vScale;
        emitTopTri(buf, a[0], ya, a[1], au, av, b[0], yb, b[1], bu, bv, cPt[0], yc, cPt[1], cu, cv);
      };

      for (let ti = 0; ti < tris.length; ti++) {
        const [ia, ib, ic] = tris[ti];
        const a = allVerts[ia];
        const b = allVerts[ib];
        const cPt = allVerts[ic];
        if (cpIsNarrowStrip) {
          emitSegTangentTri(cellRuns[cpDomRunIdx], cpDomSegIdx, a, vertYs[ia], b, vertYs[ib], cPt, vertYs[ic]);
          continue;
        }
        const ra = vertRunIdx[ia];
        const rb = vertRunIdx[ib];
        const rc = vertRunIdx[ic];

        if (ra >= 0 && ra === rb && rb === rc) {
          const run = cellRuns[ra];
          let au = vertU[ia], av = vertV[ia];
          let bu = vertU[ib], bv = vertV[ib];
          let cu = vertU[ic], cv = vertV[ic];
          if (run.isClosed) {
            const vMin = Math.min(av, bv, cv);
            const vMax = Math.max(av, bv, cv);
            if (vMax - vMin > 0.5 * run.vPeriod) {
              const halfP = 0.5 * run.vPeriod;
              if (av < halfP) av += run.vPeriod;
              if (bv < halfP) bv += run.vPeriod;
              if (cv < halfP) cv += run.vPeriod;
            }
          }
          // Guard against true medial-axis jumps on wide islands (opposite curbs) and all-curb slivers (du ~ 0).
          const uSpan = Math.max(au, bu, cu) - Math.min(au, bu, cu);
          const eAB = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const eBC = Math.hypot(cPt[0] - b[0], cPt[1] - b[1]);
          const eCA = Math.hypot(a[0] - cPt[0], a[1] - cPt[1]);
          const stretched =
            uSpan < 0.005 ||
            Math.abs(bv - av) > Math.max(5.0 * eAB * run.vScale, 0.75) ||
            Math.abs(cv - bv) > Math.max(5.0 * eBC * run.vScale, 0.75) ||
            Math.abs(av - cv) > Math.max(5.0 * eCA * run.vScale, 0.75);
          if (stretched) {
            let bestVi = ia;
            if (vertU[ib] < vertU[bestVi]) bestVi = ib;
            if (vertU[ic] < vertU[bestVi]) bestVi = ic;
            emitSegTangentTri(run, vertSeg[bestVi], a, vertYs[ia], b, vertYs[ib], cPt, vertYs[ic]);
          } else {
            emitTopTri(buf, a[0], vertYs[ia], a[1], au, av, b[0], vertYs[ib], b[1], bu, bv, cPt[0], vertYs[ic], cPt[1], cu, cv);
          }
        } else if (ra >= 0 || rb >= 0 || rc >= 0) {
          // Triangle spans two separate curb runs inside the cell: project all 3 vertices onto the nearest vertex's run.
          let bestRun = -1;
          let bestU = Infinity;
          let bestSeg = 0;
          if (ra >= 0 && vertU[ia] < bestU) { bestU = vertU[ia]; bestRun = ra; bestSeg = vertSeg[ia]; }
          if (rb >= 0 && vertU[ib] < bestU) { bestU = vertU[ib]; bestRun = rb; bestSeg = vertSeg[ib]; }
          if (rc >= 0 && vertU[ic] < bestU) { bestU = vertU[ic]; bestRun = rc; bestSeg = vertSeg[ic]; }
          const run = cellRuns[bestRun];
          projectPointToCurbPolyline(a[0], a[1], run, projA);
          projectPointToCurbPolyline(b[0], b[1], run, projB);
          projectPointToCurbPolyline(cPt[0], cPt[1], run, projC);
          const au = projA.d * SW_UV_SCALE;
          const bu = projB.d * SW_UV_SCALE;
          const cu = projC.d * SW_UV_SCALE;
          let av = projA.s * run.vScale;
          let bv = projB.s * run.vScale;
          let cv = projC.s * run.vScale;
          if (run.isClosed) {
            const vMin = Math.min(av, bv, cv);
            const vMax = Math.max(av, bv, cv);
            if (vMax - vMin > 0.5 * run.vPeriod) {
              const halfP = 0.5 * run.vPeriod;
              if (av < halfP) av += run.vPeriod;
              if (bv < halfP) bv += run.vPeriod;
              if (cv < halfP) cv += run.vPeriod;
            }
          }
          const uSpan = Math.max(au, bu, cu) - Math.min(au, bu, cu);
          const eAB = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const eBC = Math.hypot(cPt[0] - b[0], cPt[1] - b[1]);
          const eCA = Math.hypot(a[0] - cPt[0], a[1] - cPt[1]);
          const stretched =
            uSpan < 0.005 ||
            Math.abs(bv - av) > Math.max(5.0 * eAB * run.vScale, 0.75) ||
            Math.abs(cv - bv) > Math.max(5.0 * eBC * run.vScale, 0.75) ||
            Math.abs(av - cv) > Math.max(5.0 * eCA * run.vScale, 0.75);
          if (stretched) {
            emitSegTangentTri(run, bestSeg, a, vertYs[ia], b, vertYs[ib], cPt, vertYs[ic]);
          } else {
            emitTopTri(
              buf,
              a[0], vertYs[ia], a[1], au, av,
              b[0], vertYs[ib], b[1], bu, bv,
              cPt[0], vertYs[ic], cPt[1], cu, cv
            );
          }
        } else {
          emitTopTri(
            buf,
            a[0], vertYs[ia], a[1], vertU[ia], vertV[ia],
            b[0], vertYs[ib], b[1], vertU[ib], vertV[ib],
            cPt[0], vertYs[ic], cPt[1], vertU[ic], vertV[ic]
          );
        }
      }
    }
  }

  return {
    geometry: finalizeFastLayerBuf(buf),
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

export interface AlignAndClipWallsOptions {
  /** World X center of the tile for deterministic cross-tile vertical band ordering. */
  tileCenterX?: number;
  /** World Z center of the tile for deterministic cross-tile vertical band ordering. */
  tileCenterZ?: number;
  /** Sidewalk width used by andenesPlanta / vertical band conflict detection. */
  sidewalkWidthM?: number;
  /** Retaining wall bury depth below road edge (used to recover road-edge Y from yBots). */
  footBuryM?: number;
  /** Optional precomputed vertical band plan from computeVerticalBandPlan. */
  precomputedBandPlan?: VerticalBandPlan | null;
}

const WALL_TRENCH_LEVEL_TOL_M = 1.75; // Keep trench walls strictly bound to their own road level (even on 2-3 m ramps)
const WALL_DEFAULT_FOOT_BURY_M = 1.0;

interface WallSurfPrim {
  isRoad: boolean;
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  vx: number;
  vz: number;
  invLenSq: number;
  halfW: number;
  j?: ComputedJunction;
  sub?: JunctionSubPolyMm;
}

interface FootRingBBox {
  ring: IntPath;
  isHole: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BandFootprint {
  segBuckets: Array<ExtBoundarySeg[] | null>;
  primBuckets: Array<WallSurfPrim[] | null>;
  ringBoxes: FootRingBBox[];
}

function pointInRingMm(xm: number, zm: number, ring: IntPath): boolean {
  return ClipperLib.Clipper.PointInPolygon({ X: xm, Y: zm }, ring) === 1;
}

function distToRingXZ(x: number, z: number, xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): number {
  const n = Math.min(xs.length, zs.length);
  let bestSq = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = xs[i];
    const az = zs[i];
    const vx = xs[j] - ax;
    const vz = zs[j] - az;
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
}

function evalWallSurfPrim(
  pr: WallSurfPrim,
  x: number,
  z: number
): { dist: number; y: number } {
  if (pr.isRoad) {
    let t = pr.invLenSq > 0 ? ((x - pr.ax) * pr.vx + (z - pr.az) * pr.vz) * pr.invLenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = pr.ax + pr.vx * t;
    const pz = pr.az + pr.vz * t;
    const rawD = Math.hypot(x - px, z - pz);
    const dist = Math.max(0, rawD - pr.halfW);
    const y = pr.ay + (pr.by - pr.ay) * t;
    return { dist, y };
  }
  const j = pr.j!;
  const sub = pr.sub!;
  const xm = toMm(x);
  const zm = toMm(z);
  let inside = pointInRingMm(xm, zm, sub.outer);
  if (inside && sub.holes.length > 0) {
    for (let hi = 0; hi < sub.holes.length; hi++) {
      if (pointInRingMm(xm, zm, sub.holes[hi])) {
        inside = false;
        break;
      }
    }
  }
  let dist = 0;
  if (!inside) {
    dist = distToRingXZ(x, z, sub.outerX, sub.outerZ);
    for (let hi = 0; hi < sub.holesXZ.length; hi++) {
      const dH = distToRingXZ(x, z, sub.holesXZ[hi].x, sub.holesXZ[hi].z);
      if (dH < dist) dist = dH;
    }
  }
  return { dist, y: evalJunctionSurfaceY(j, x, z) };
}

/**
 * Derives retaining wall positions directly from the exterior boundary of the unified
 * road + junction + new-sidewalk footprint (`andenesPlanta`) in experimental mode:
 * - Splits footprints by vertical band (`assignVerticalBands`) and honors junction
 *   `clippedHoles` / `extraClippedPolys`.
 * - Snaps wall vertices onto the nearest true same-level exterior edge within `snapMaxDistM`.
 * - Clips out any vertex/run strictly inside the same-level footprint (> `interiorInsetM`) so no
 *   wall ever crosses a co-level sidewalk, road, or junction while trench walls are never pulled
 *   toward or deleted by upper-level streets/sidewalks.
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
  interiorInsetM = 0.22,
  options?: AlignAndClipWallsOptions
): {
  polylines: T[];
  hitsSurface: (x: number, z: number, excludeOsmIds: ReadonlyArray<number>, y?: number) => boolean;
} {
  const halfM = tileSizeM * 0.5;
  const tileCenterX = options?.tileCenterX ?? 0;
  const tileCenterZ = options?.tileCenterZ ?? 0;
  const sidewalkWidthM = options?.sidewalkWidthM ?? SW_DEFAULT_WIDTH_M;
  const footBuryM = options?.footBuryM ?? WALL_DEFAULT_FOOT_BURY_M;

  const bandPlan =
    options?.precomputedBandPlan ??
    assignVerticalBands(
      profiles,
      junctions,
      tileSizeM,
      tileCenterX,
      tileCenterZ,
      sidewalkWidthM
    );
  const bc = bandPlan.bandCount;

  const footInputsByBand: IntPath[][] = Array.from({ length: bc }, () => []);
  const primsByBand: WallSurfPrim[][] = Array.from({ length: bc }, () => []);
  let totalInputs = 0;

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
      if (!q) continue;
      const bandId = bandPlan.roadQuadBand.get(`${i}_${k}`) ?? 0;
      const ax = p.xs[k];
      const az = p.zs[k];
      const bx = p.xs[k + 1];
      const bz = p.zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      const prim: WallSurfPrim = {
        isRoad: true,
        ax,
        az,
        ay: 0.5 * (p.leftYs[k] + p.rightYs[k]),
        bx,
        bz,
        by: 0.5 * (p.leftYs[k + 1] + p.rightYs[k + 1]),
        vx,
        vz,
        invLenSq: lenSq > 1e-8 ? 1 / lenSq : 0,
        halfW: p.halfW,
      };
      footInputsByBand[bandId].push(q);
      primsByBand[bandId].push(prim);
      totalInputs++;
      const extraRoadBands = bandPlan.extraSubtractRoadBands.get(`${i}_${k}`);
      if (extraRoadBands) {
        for (let ei = 0; ei < extraRoadBands.length; ei++) {
          const eb = extraRoadBands[ei];
          footInputsByBand[eb].push(q);
          primsByBand[eb].push(prim);
        }
      }
    }
  }
  if (junctions) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      const subs = extractJunctionSubPolysMm(j);
      for (let si = 0; si < subs.length; si++) {
        const sub = subs[si];
        const bandId = bandPlan.juncSubBand.get(`${ji}_${si}`) ?? 0;
        const prim: WallSurfPrim = {
          isRoad: false,
          ax: sub.cx,
          az: sub.cz,
          ay: sub.y,
          bx: sub.cx,
          bz: sub.cz,
          by: sub.y,
          vx: 0,
          vz: 0,
          invLenSq: 0,
          halfW: 0,
          j,
          sub,
        };
        pushSubPolyPathsMm(sub, footInputsByBand[bandId]);
        primsByBand[bandId].push(prim);
        totalInputs++;
        const extraJuncBands = bandPlan.extraSubtractJuncBands.get(`${ji}_${si}`);
        if (extraJuncBands) {
          for (let ei = 0; ei < extraJuncBands.length; ei++) {
            const eb = extraJuncBands[ei];
            pushSubPolyPathsMm(sub, footInputsByBand[eb]);
            primsByBand[eb].push(prim);
          }
        }
      }
    }
  }
  for (let i = 0; i < andenesNestedMm.length; i++) {
    const poly = andenesNestedMm[i];
    const bandId = Math.max(0, Math.min(bc - 1, poly.bandId ?? 0));
    footInputsByBand[bandId].push(poly.outer);
    for (let hi = 0; hi < poly.holes.length; hi++) footInputsByBand[bandId].push(poly.holes[hi]);
    totalInputs++;
  }

  if (totalInputs === 0) {
    return { polylines: wallPolylines.slice(), hitsSurface: () => false };
  }

  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const padHalf = halfM + 24.0;
  const dim = Math.max(1, Math.ceil((padHalf * 2) / cellSize));
  const invScale = 1 / PLANTA_SCALE;
  const primSearchPad = Math.max(snapMaxDistM, sidewalkWidthM) + 2.0;

  const bandFootprints: Array<BandFootprint | null> = new Array(bc).fill(null);
  let validBandCount = 0;

  for (let b = 0; b < bc; b++) {
    const inputs = footInputsByBand[b];
    if (inputs.length === 0) continue;

    // Avoid PolyTree during the large ctUnion: flat output keeps exact CCW-outer / CW-hole
    // orientation and routes through Clipper2 WASM when initialized.
    const footSol = clipperUnionPaths(simplifyPathsExactCollinearMm(inputs));
    const keptRings: Array<{ ring: IntPath; isHole: boolean }> = [];
    for (let i = 0; i < footSol.length; i++) {
      const ring = footSol[i];
      const area = ringSignedAreaMm2(ring);
      if (Math.abs(area) < 10_000) continue;
      keptRings.push({ ring, isHole: area < 0 });
    }
    if (keptRings.length === 0) continue;

    const segBuckets: Array<ExtBoundarySeg[] | null> = new Array(dim * dim).fill(null);
    const insertSeg = (seg: ExtBoundarySeg) => {
      const pad = snapMaxDistM + 0.5;
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(seg.ax, seg.bx) - pad + padHalf) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(seg.ax, seg.bx) + pad + padHalf) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(seg.az, seg.bz) - pad + padHalf) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(seg.az, seg.bz) + pad + padHalf) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let list = segBuckets[idx];
          if (!list) {
            list = [];
            segBuckets[idx] = list;
          }
          list.push(seg);
        }
      }
    };

    const addRingSegs = (ring: IntPath) => {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const bPt = ring[(i + 1) % n];
        const ax = a.X * invScale;
        const az = a.Y * invScale;
        const bx = bPt.X * invScale;
        const bz = bPt.Y * invScale;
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

    const ringBoxes: FootRingBBox[] = [];
    for (let i = 0; i < keptRings.length; i++) {
      const kr = keptRings[i];
      addRingSegs(kr.ring);
      const bb = computePathBBoxMm(kr.ring);
      ringBoxes.push({
        ring: kr.ring,
        isHole: kr.isHole,
        minX: bb.minX * invScale,
        maxX: bb.maxX * invScale,
        minZ: bb.minY * invScale,
        maxZ: bb.maxY * invScale,
      });
    }

    const primBuckets: Array<WallSurfPrim[] | null> = new Array(dim * dim).fill(null);
    const prims = primsByBand[b];
    for (let i = 0; i < prims.length; i++) {
      const pr = prims[i];
      const minX = (pr.isRoad ? Math.min(pr.ax, pr.bx) - pr.halfW : pr.sub!.minX) - primSearchPad;
      const maxX = (pr.isRoad ? Math.max(pr.ax, pr.bx) + pr.halfW : pr.sub!.maxX) + primSearchPad;
      const minZ = (pr.isRoad ? Math.min(pr.az, pr.bz) - pr.halfW : pr.sub!.minZ) - primSearchPad;
      const maxZ = (pr.isRoad ? Math.max(pr.az, pr.bz) + pr.halfW : pr.sub!.maxZ) + primSearchPad;
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((minX + padHalf) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((maxX + padHalf) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((minZ + padHalf) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((maxZ + padHalf) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let list = primBuckets[idx];
          if (!list) {
            list = [];
            primBuckets[idx] = list;
          }
          list.push(pr);
        }
      }
    }

    bandFootprints[b] = { segBuckets, primBuckets, ringBoxes };
    validBandCount++;
  }

  if (validBandCount === 0) {
    return { polylines: wallPolylines.slice(), hitsSurface: () => false };
  }

  const findClosestBoundaryInBand = (
    bf: BandFootprint,
    x: number,
    z: number,
    maxDist: number,
    refY?: number,
    levelTolM?: number
  ): { x: number; z: number; nx: number; nz: number; dist: number } | null => {
    const c = Math.max(0, Math.min(dim - 1, Math.floor((x + padHalf) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((z + padHalf) * invCell)));
    const list = bf.segBuckets[r * dim + c];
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
        if (refY !== undefined && levelTolM !== undefined) {
          const compat = pointLevelCompatibilityInBand(bf, cx, cz, refY, levelTolM);
          if (compat === 'other') continue;
        }
        bestD = d;
        best = { x: cx, z: cz, nx: s.nx, nz: s.nz, dist: d };
      }
    }
    return best;
  };

  /**
   * Classifies whether `(x, z)` inside band `bf` belongs to `refY` (`'match'`), belongs to a
   * different vertical level (`'other'`), or has no nearby surface primitive (`'unknown'`).
   */
  const pointLevelCompatibilityInBand = (
    bf: BandFootprint,
    x: number,
    z: number,
    refY: number,
    levelTolM: number
  ): 'match' | 'other' | 'unknown' => {
    const c = Math.max(0, Math.min(dim - 1, Math.floor((x + padHalf) * invCell)));
    const r = Math.max(0, Math.min(dim - 1, Math.floor((z + padHalf) * invCell)));
    const prims = bf.primBuckets[r * dim + c];
    if (!prims || prims.length === 0) return 'unknown';

    const maxOwnerDist = sidewalkWidthM + 1.25;
    let bestAnyD = Infinity;
    let bestAnyDy = Infinity;
    let bestMatchD = Infinity;
    for (let i = 0; i < prims.length; i++) {
      const res = evalWallSurfPrim(prims[i], x, z);
      if (res.dist > maxOwnerDist || !Number.isFinite(res.y)) continue;
      const dy = Math.abs(res.y - refY);
      if (res.dist < bestAnyD - 1e-4 || (Math.abs(res.dist - bestAnyD) <= 1e-4 && dy < bestAnyDy)) {
        bestAnyD = res.dist;
        bestAnyDy = dy;
      }
      if (dy <= levelTolM && res.dist < bestMatchD) {
        bestMatchD = res.dist;
      }
    }
    if (!Number.isFinite(bestAnyD)) return 'unknown';
    if (Number.isFinite(bestMatchD) && bestMatchD <= bestAnyD + 0.35) return 'match';
    return 'other';
  };

  const isStrictlyInsideBand = (
    bf: BandFootprint,
    x: number,
    z: number,
    insetM: number,
    refY?: number,
    levelTolM?: number
  ): boolean => {
    const xm = toMm(x);
    const zm = toMm(z);
    let winding = 0;
    for (let i = 0; i < bf.ringBoxes.length; i++) {
      const rb = bf.ringBoxes[i];
      if (x < rb.minX || x > rb.maxX || z < rb.minZ || z > rb.maxZ) continue;
      if (pointInRingMm(xm, zm, rb.ring)) {
        winding += rb.isHole ? -1 : 1;
      }
    }
    const inside = winding > 0;
    if (!inside) return false;
    if (refY !== undefined && levelTolM !== undefined) {
      if (pointLevelCompatibilityInBand(bf, x, z, refY, levelTolM) === 'other') {
        return false;
      }
    }
    if (insetM <= 0) return true;
    const hit = findClosestBoundaryInBand(bf, x, z, insetM);
    return hit === null;
  };

  const findMatchingBands = (
    x: number,
    z: number,
    refY: number,
    levelTolM: number
  ): number[] => {
    const matched: number[] = [];
    for (let b = 0; b < bc; b++) {
      const bf = bandFootprints[b];
      if (!bf) continue;
      const compat = pointLevelCompatibilityInBand(bf, x, z, refY, levelTolM);
      if (compat === 'match') matched.push(b);
    }
    return matched;
  };

  const isStrictlyInsideFootprint = (
    x: number,
    z: number,
    insetM: number,
    refY?: number,
    levelTolM?: number,
    strictLevel = false
  ): boolean => {
    if (refY !== undefined && levelTolM !== undefined) {
      const matching = findMatchingBands(x, z, refY, levelTolM);
      if (matching.length > 0) {
        for (let mi = 0; mi < matching.length; mi++) {
          const bf = bandFootprints[matching[mi]]!;
          if (isStrictlyInsideBand(bf, x, z, insetM, refY, levelTolM)) return true;
        }
        return false;
      }
      if (strictLevel) return false;
    }
    for (let b = 0; b < bc; b++) {
      const bf = bandFootprints[b];
      if (!bf) continue;
      if (isStrictlyInsideBand(bf, x, z, insetM, refY, levelTolM)) return true;
    }
    return false;
  };

  const findClosestBoundary = (
    x: number,
    z: number,
    maxDist: number,
    refY?: number,
    levelTolM?: number,
    strictLevel = false
  ): { x: number; z: number; nx: number; nz: number; dist: number; bandIdx: number } | null => {
    const useLevel = refY !== undefined && levelTolM !== undefined;
    const candidateBands: number[] = [];
    if (useLevel) {
      const matched = findMatchingBands(x, z, refY, levelTolM);
      if (matched.length > 0) {
        for (let i = 0; i < matched.length; i++) candidateBands.push(matched[i]);
      } else if (strictLevel) {
        return null;
      }
    }
    if (candidateBands.length === 0) {
      for (let b = 0; b < bc; b++) {
        if (bandFootprints[b]) candidateBands.push(b);
      }
    }
    let bestD = maxDist;
    let best: { x: number; z: number; nx: number; nz: number; dist: number; bandIdx: number } | null = null;
    for (let ci = 0; ci < candidateBands.length; ci++) {
      const b = candidateBands[ci];
      const bf = bandFootprints[b]!;
      const hit = findClosestBoundaryInBand(
        bf,
        x,
        z,
        bestD,
        useLevel ? refY : undefined,
        useLevel ? levelTolM : undefined
      );
      if (hit && hit.dist <= bestD) {
        bestD = hit.dist;
        best = { ...hit, bandIdx: b };
      }
    }
    return best;
  };

  const hitsSurface = (
    x: number,
    z: number,
    _excludeOsmIds: ReadonlyArray<number>,
    y?: number
  ): boolean => {
    if (y !== undefined && Number.isFinite(y)) {
      return isStrictlyInsideFootprint(x, z, interiorInsetM, y, WALL_TRENCH_LEVEL_TOL_M, true);
    }
    return isStrictlyInsideFootprint(x, z, interiorInsetM);
  };

  const out: T[] = [];
  for (let pi = 0; pi < wallPolylines.length; pi++) {
    const wp = wallPolylines[pi];
    const n = wp.xs.length;
    if (n < 2) continue;

    const isTrench = Boolean(wp.isTrench);
    const useLevelFilter = isTrench || bandPlan.hasConflicts;
    const levelTolM = isTrench ? WALL_TRENCH_LEVEL_TOL_M : SW_BAND_CONFLICT_DY_M;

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
      const refY = useLevelFilter
        ? wp.kind === 'fill'
          ? wp.yTops[i]
          : wp.yBots[i] + footBuryM
        : undefined;
      const hit = findClosestBoundary(
        wx,
        wz,
        snapMaxDistM,
        refY,
        useLevelFilter ? levelTolM : undefined,
        isTrench
      );
      if (!hit) {
        flushRun();
        continue;
      }
      // Small outward nudge (0.04 m) keeps wall strictly outside polygon interior while staying <= 0.05 m from edge.
      const sx = hit.x + hit.nx * 0.04;
      const sz = hit.z + hit.nz * 0.04;
      if (
        isStrictlyInsideFootprint(
          sx,
          sz,
          0.12,
          refY,
          useLevelFilter ? levelTolM : undefined,
          isTrench
        )
      ) {
        flushRun();
        continue;
      }
      if (curRun.length > 0) {
        const prev = curRun[curRun.length - 1];
        const segLen = Math.hypot(sx - prev.x, sz - prev.z);
        if (segLen < 0.05) continue;
        // Split run if snapping jumped across a gap > 4 m or segment midpoint cuts strictly inside same-level footprint.
        const midRefY =
          refY !== undefined
            ? wp.kind === 'fill'
              ? 0.5 * (prev.yt + wp.yTops[i])
              : 0.5 * (prev.yb + wp.yBots[i]) + footBuryM
            : undefined;
        if (segLen > 4.5) {
          flushRun();
        } else if (
          isStrictlyInsideFootprint(
            0.5 * (prev.x + sx),
            0.5 * (prev.z + sz),
            interiorInsetM,
            midRefY,
            useLevelFilter ? levelTolM : undefined,
            isTrench
          )
        ) {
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
