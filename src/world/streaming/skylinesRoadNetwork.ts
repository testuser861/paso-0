import * as THREE from 'three';
import {
  MAX_VEHICULAR_ROAD_CLASS,
  PEDESTRIAN_Y_OFFSET_M,
  ROAD_UNIFIED_Y_OFFSET_M,
  type ComputedJunction,
  type JunctionCornerCurve,
  type JunctionDebugData,
  type JunctionLeg,
  type ProfileEndpointBinding,
} from './roadJunctions';
import type { GlobalBridgeElevationOverlay } from './globalRoadElevation';
import type {
  DecodedHeightGrid,
  RenderRoad,
  TileCrossing,
  TilePropPoint,
} from './types';
import type {
  ConformedRoadProfile,
  RawNonIndexedGeometryData,
} from './aburraGeometry';

export type RoadNetworkMode = 'clasico' | 'skylines' | 'hibrido';

export type ProfileSliceRole =
  | 'none'
  | 'sidewalk'
  | 'curb_riser'
  | 'roadway'
  | 'median'
  | 'median_curb'
  | 'footpath'
  | 'railing'
  | 'soffit';

export interface ProfileSlice {
  /** Signed transverse offset from centerline in meters (negative = left, positive = right). */
  offsetM: number;
  /** Vertical offset relative to roadway crown/surface Y (meters). */
  yM: number;
  /** Role of the strip connecting the previous slice to this slice. */
  role: ProfileSliceRole;
  /** UV U coordinate. */
  u: number;
  /** Vertex brightness tint. */
  tint: number;
  /** Optional explicit RGB vertex color (curbs, medians, railings, soffits). */
  color?: readonly [number, number, number];
}

export interface SkylinesRoadProfileSpec {
  id: string;
  roadClass: number;
  defaultWidthM: number;
  minWidthM: number;
  maxWidthM: number;
  sidewalkWidthM: number;
  curbHeightM: number;
  /** Raised central median width (applied only when two-way and wide enough). */
  medianWidthM: number;
  medianMinRoadWidthM: number;
  cornerRadiusM: number;
  hasMarkings: boolean;
  isFootpath: boolean;
  isBridgeDeck: boolean;
  deckThicknessM: number;
  parapetHeightM: number;
  parapetWidthM: number;
}

/**
 * Fixed cross-section profiles for all 6 Valle de Aburrá road classes (0..5)
 * plus the dedicated bridge deck profile.
 *
 * Every profile extrudes roadway, curb risers, optional median, and sidewalks
 * as ONE single connected cross-section so sidewalks share the exact edge
 * coordinates of the roadway and can never overlap asphalt.
 */
export const SKYLINES_ROAD_PROFILES: Readonly<Record<number, SkylinesRoadProfileSpec>> = {
  0: {
    id: 'troncal',
    roadClass: 0,
    defaultWidthM: 12.0,
    minWidthM: 6.5,
    maxWidthM: 22.0,
    sidewalkWidthM: 1.6,
    curbHeightM: 0.14,
    medianWidthM: 1.2,
    medianMinRoadWidthM: 12.0,
    cornerRadiusM: 4.5,
    hasMarkings: true,
    isFootpath: false,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
  1: {
    id: 'primaria',
    roadClass: 1,
    defaultWidthM: 9.5,
    minWidthM: 5.5,
    maxWidthM: 18.0,
    sidewalkWidthM: 2.0,
    curbHeightM: 0.14,
    medianWidthM: 0,
    medianMinRoadWidthM: 999,
    cornerRadiusM: 3.5,
    hasMarkings: true,
    isFootpath: false,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
  2: {
    id: 'secundaria',
    roadClass: 2,
    defaultWidthM: 8.0,
    minWidthM: 5.0,
    maxWidthM: 15.0,
    sidewalkWidthM: 2.0,
    curbHeightM: 0.14,
    medianWidthM: 0,
    medianMinRoadWidthM: 999,
    cornerRadiusM: 3.0,
    hasMarkings: true,
    isFootpath: false,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
  3: {
    id: 'residencial',
    roadClass: 3,
    defaultWidthM: 6.0,
    minWidthM: 4.0,
    maxWidthM: 11.0,
    sidewalkWidthM: 1.8,
    curbHeightM: 0.14,
    medianWidthM: 0,
    medianMinRoadWidthM: 999,
    cornerRadiusM: 2.2,
    hasMarkings: false,
    isFootpath: false,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
  4: {
    id: 'servicio',
    roadClass: 4,
    defaultWidthM: 4.0,
    minWidthM: 3.0,
    maxWidthM: 8.0,
    sidewalkWidthM: 0.0,
    curbHeightM: 0.08,
    medianWidthM: 0,
    medianMinRoadWidthM: 999,
    cornerRadiusM: 1.5,
    hasMarkings: false,
    isFootpath: false,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
  5: {
    id: 'sendero',
    roadClass: 5,
    defaultWidthM: 2.8,
    minWidthM: 1.6,
    maxWidthM: 5.0,
    sidewalkWidthM: 0.0,
    curbHeightM: 0.0,
    medianWidthM: 0,
    medianMinRoadWidthM: 999,
    cornerRadiusM: 1.0,
    hasMarkings: false,
    isFootpath: true,
    isBridgeDeck: false,
    deckThicknessM: 0,
    parapetHeightM: 0,
    parapetWidthM: 0,
  },
};

export const SKYLINES_BRIDGE_PROFILE: SkylinesRoadProfileSpec = {
  id: 'puente',
  roadClass: 1,
  defaultWidthM: 9.0,
  minWidthM: 3.0,
  maxWidthM: 22.0,
  sidewalkWidthM: 1.0,
  curbHeightM: 0.14,
  medianWidthM: 0,
  medianMinRoadWidthM: 999,
  cornerRadiusM: 2.0,
  hasMarkings: false,
  isFootpath: false,
  isBridgeDeck: true,
  deckThicknessM: 1.2,
  parapetHeightM: 0.85,
  parapetWidthM: 0.22,
};

export function getSkylinesRoadProfile(roadClass: number, isBridge = false): SkylinesRoadProfileSpec {
  const cls = Math.max(0, Math.min(5, Math.round(roadClass)));
  if (isBridge) {
    return {
      ...SKYLINES_BRIDGE_PROFILE,
      roadClass: cls,
      sidewalkWidthM: cls <= 3 ? SKYLINES_BRIDGE_PROFILE.sidewalkWidthM : 0.0,
      curbHeightM: cls <= 3 ? SKYLINES_BRIDGE_PROFILE.curbHeightM : 0.0,
    };
  }
  return SKYLINES_ROAD_PROFILES[cls] ?? SKYLINES_ROAD_PROFILES[3];
}

export function resolveRoadWidthM(rawWidthM: number, spec: SkylinesRoadProfileSpec): number {
  const w = Number.isFinite(rawWidthM) && rawWidthM > 0.5 ? rawWidthM : spec.defaultWidthM;
  return Math.max(spec.minWidthM, Math.min(spec.maxWidthM, w));
}

/**
 * Generates the ordered cross-section slice template from left outer edge to right outer edge.
 * Adjacent slices strictly share boundary offsets so roadway, curb, median, and sidewalk
 * form ONE watertight non-overlapping cross-section.
 */
export function buildCrossSectionSlices(
  spec: SkylinesRoadProfileSpec,
  widthM: number,
  oneway: -1 | 0 | 1,
  leftSidewalkW = spec.sidewalkWidthM,
  rightSidewalkW = spec.sidewalkWidthM
): ProfileSlice[] {
  const halfRoad = Math.max(0.8, widthM * 0.5);
  const slices: ProfileSlice[] = [];

  if (spec.isFootpath) {
    slices.push({ offsetM: -halfRoad, yM: 0, role: 'none', u: 0, tint: 1.0 });
    slices.push({ offsetM: halfRoad, yM: 0, role: 'footpath', u: 1, tint: 1.0 });
    return slices;
  }

  const curbCol: readonly [number, number, number] = [0.76, 0.74, 0.71];
  const swCol: readonly [number, number, number] = [0.88, 0.86, 0.83];
  const medCol: readonly [number, number, number] = [0.72, 0.74, 0.70];
  const roadTint = spec.roadClass <= 1 ? 0.94 : 1.0;

  // Left outer sidewalk + vertical curb riser
  if (leftSidewalkW > 0.15) {
    const outerL = -(halfRoad + leftSidewalkW);
    slices.push({ offsetM: outerL, yM: spec.curbHeightM, role: 'none', u: 0, tint: 1.0, color: swCol });
    slices.push({ offsetM: -halfRoad, yM: spec.curbHeightM, role: 'sidewalk', u: 0.5, tint: 1.0, color: swCol });
    slices.push({ offsetM: -halfRoad, yM: 0, role: 'curb_riser', u: 0.62, tint: 1.0, color: curbCol });
  } else {
    slices.push({ offsetM: -halfRoad, yM: 0, role: 'none', u: 0, tint: roadTint });
  }

  // Optional central median (split roadway strictly outside [-halfMed, +halfMed])
  const hasMedian =
    !spec.isBridgeDeck &&
    spec.medianWidthM > 0.3 &&
    oneway === 0 &&
    widthM >= spec.medianMinRoadWidthM;
  if (hasMedian) {
    const halfMed = Math.min(spec.medianWidthM * 0.5, halfRoad * 0.25);
    slices.push({ offsetM: -halfMed, yM: 0, role: 'roadway', u: 0.45, tint: roadTint });
    slices.push({ offsetM: -halfMed, yM: spec.curbHeightM, role: 'median_curb', u: 0.47, tint: 1.0, color: curbCol });
    slices.push({ offsetM: halfMed, yM: spec.curbHeightM, role: 'median', u: 0.53, tint: 1.0, color: medCol });
    slices.push({ offsetM: halfMed, yM: 0, role: 'median_curb', u: 0.55, tint: 1.0, color: curbCol });
    slices.push({ offsetM: halfRoad, yM: 0, role: 'roadway', u: 1.0, tint: roadTint });
  } else {
    slices.push({ offsetM: halfRoad, yM: 0, role: 'roadway', u: 1.0, tint: roadTint });
  }

  // Right vertical curb riser + outer sidewalk
  if (rightSidewalkW > 0.15) {
    const outerR = halfRoad + rightSidewalkW;
    slices.push({ offsetM: halfRoad, yM: spec.curbHeightM, role: 'curb_riser', u: 0.62, tint: 1.0, color: curbCol });
    slices.push({ offsetM: outerR, yM: spec.curbHeightM, role: 'sidewalk', u: 0.5, tint: 1.0, color: swCol });
  }

  return slices;
}

// ============================================================================
// 2D XZ math helpers (right-handed Y-up: +X East, +Z South)
// Facing along unit (dx, dz):
//   leftXZ(dx, dz)  = (dz, -dx)   -> North when heading East
//   rightXZ(dx, dz) = (-dz, dx)   -> South when heading East
// Upward CCW triangle (A, B, C) satisfies cross(B - A, C - A).y > 0.
// ============================================================================

function leftX(dx: number, dz: number): number {
  return dz;
}
function leftZ(dx: number, dz: number): number {
  return -dx;
}
function rightX(dx: number, dz: number): number {
  return -dz;
}
function rightZ(dx: number, dz: number): number {
  return dx;
}

function cross2D(ax: number, az: number, bx: number, bz: number): number {
  return ax * bz - az * bx;
}

function triAreaXZ(
  ax: number, az: number,
  bx: number, bz: number,
  cx: number, cz: number
): number {
  return 0.5 * Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax));
}

function orientY(
  ax: number, az: number,
  bx: number, bz: number,
  cx: number, cz: number
): number {
  // cross((B-A), (C-A)).y = (B.z - A.z)*(C.x - A.x) - (B.x - A.x)*(C.z - A.z)
  return (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
}

/**
 * Exact intersection between ray P0 + t*D0 and ray P1 + u*D1 in XZ.
 * Returns null when parallel or near-parallel.
 */
function intersectLines2D(
  p0x: number, p0z: number, d0x: number, d0z: number,
  p1x: number, p1z: number, d1x: number, d1z: number,
  minDet = 0.12
): { t: number; u: number; x: number; z: number } | null {
  const det = cross2D(d0x, d0z, d1x, d1z);
  if (Math.abs(det) < minDet) return null;
  const rx = p1x - p0x;
  const rz = p1z - p0z;
  const t = cross2D(rx, rz, d1x, d1z) / det;
  const u = cross2D(rx, rz, d0x, d0z) / det;
  return { t, u, x: p0x + d0x * t, z: p0z + d0z * t };
}

function pointToSegDistSq(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number
): { distSq: number; t: number; x: number; z: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    return { distSq: (px - ax) * (px - ax) + (pz - az) * (pz - az), t: 0, x: ax, z: az };
  }
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const x = ax + dx * t;
  const z = az + dz * t;
  return { distSq: (px - x) * (px - x) + (pz - z) * (pz - z), t, x, z };
}

function segProperIntersect(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
  eps = 1e-3
): { t: number; u: number; x: number; z: number } | null {
  const abx = bx - ax;
  const abz = bz - az;
  const cdx = dx - cx;
  const cdz = dz - cz;
  const det = cross2D(abx, abz, cdx, cdz);
  if (Math.abs(det) < 1e-6) return null;
  const acx = cx - ax;
  const acz = cz - az;
  const t = cross2D(acx, acz, cdx, cdz) / det;
  const u = cross2D(acx, acz, abx, abz) / det;
  if (t <= eps || t >= 1 - eps || u <= eps || u >= 1 - eps) return null;
  return { t, u, x: ax + abx * t, z: az + abz * t };
}

function polygonSelfIntersects(xs: number[], zs: number[]): boolean {
  const n = xs.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const i1 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const j1 = (j + 1) % n;
      if (
        segProperIntersect(
          xs[i], zs[i], xs[i1], zs[i1],
          xs[j], zs[j], xs[j1], zs[j1],
          1e-4
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function pointInPolyXZ(px: number, pz: number, xs: number[], zs: number[]): boolean {
  let inside = false;
  const n = xs.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i];
    const zi = zs[i];
    const xj = xs[j];
    const zj = zs[j];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// ============================================================================
// Cubic Bézier Spline Chain (Point 1: smooth Bézier segments between nodes)
// ============================================================================

export interface CubicBezier2D {
  p0x: number; p0z: number;
  c1x: number; c1z: number;
  c2x: number; c2z: number;
  p3x: number; p3z: number;
}

export interface SkylinesBezierCurve {
  spans: CubicBezier2D[];
  /** Uniformly sampled arc-length table (x, z, tx, tz, s) */
  sx: Float64Array;
  sz: Float64Array;
  stx: Float64Array;
  stz: Float64Array;
  ss: Float64Array;
  totalLenM: number;
}

function evalCubic(b: CubicBezier2D, t: number): { x: number; z: number; tx: number; tz: number } {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const x = mt2 * mt * b.p0x + 3 * mt2 * t * b.c1x + 3 * mt * t2 * b.c2x + t2 * t * b.p3x;
  const z = mt2 * mt * b.p0z + 3 * mt2 * t * b.c1z + 3 * mt * t2 * b.c2z + t2 * t * b.p3z;
  const dx =
    3 * mt2 * (b.c1x - b.p0x) +
    6 * mt * t * (b.c2x - b.c1x) +
    3 * t2 * (b.p3x - b.c2x);
  const dz =
    3 * mt2 * (b.c1z - b.p0z) +
    6 * mt * t * (b.c2z - b.c1z) +
    3 * t2 * (b.p3z - b.c2z);
  const len = Math.hypot(dx, dz) || 1;
  return { x, z, tx: dx / len, tz: dz / len };
}

/**
 * Fits a smooth C1 Catmull-Rom-to-cubic-Bézier spline chain through a polyline's vertices.
 * For 2-point straight segments, control points sit at 1/3 and 2/3 along the chord.
 */
export function fitBezierCurveToPolyline(ptsX: number[], ptsZ: number[]): SkylinesBezierCurve {
  const n = ptsX.length;
  const spans: CubicBezier2D[] = [];
  if (n < 2) {
    const x = ptsX[0] ?? 0;
    const z = ptsZ[0] ?? 0;
    return {
      spans: [],
      sx: new Float64Array([x]),
      sz: new Float64Array([z]),
      stx: new Float64Array([1]),
      stz: new Float64Array([0]),
      ss: new Float64Array([0]),
      totalLenM: 0,
    };
  }

  for (let i = 0; i < n - 1; i++) {
    const p0x = ptsX[i];
    const p0z = ptsZ[i];
    const p3x = ptsX[i + 1];
    const p3z = ptsZ[i + 1];
    const chordLen = Math.hypot(p3x - p0x, p3z - p0z);
    if (chordLen < 1e-4) continue;

    // Catmull-Rom tangents scaled to avoid overshoot on unequal segment lengths
    const prevX = i > 0 ? ptsX[i - 1] : p0x - (p3x - p0x);
    const prevZ = i > 0 ? ptsZ[i - 1] : p0z - (p3z - p0z);
    const nextX = i + 2 < n ? ptsX[i + 2] : p3x + (p3x - p0x);
    const nextZ = i + 2 < n ? ptsZ[i + 2] : p3z + (p3z - p0z);

    let t0x = p3x - prevX;
    let t0z = p3z - prevZ;
    let t0l = Math.hypot(t0x, t0z);
    if (t0l < 1e-4) {
      t0x = p3x - p0x;
      t0z = p3z - p0z;
      t0l = chordLen;
    }
    let t1x = nextX - p0x;
    let t1z = nextZ - p0z;
    let t1l = Math.hypot(t1x, t1z);
    if (t1l < 1e-4) {
      t1x = p3x - p0x;
      t1z = p3z - p0z;
      t1l = chordLen;
    }

    // Limit handle length to <= 0.33 * chordLen so curves never loop or bulge past sharp OSM corners
    const chx = (p3x - p0x) / chordLen;
    const chz = (p3z - p0z) / chordLen;
    const d0 = (t0x * chx + t0z * chz) / t0l;
    const d1 = (t1x * chx + t1z * chz) / t1l;
    // If tangent bends sharply away from chord, dampen handle to keep curve crisp & monotonic
    const h0 = d0 > 0.45 ? chordLen * Math.min(0.32, 0.32 * d0) : 0;
    const h1 = d1 > 0.45 ? chordLen * Math.min(0.32, 0.32 * d1) : 0;

    spans.push({
      p0x,
      p0z,
      c1x: p0x + (t0x / t0l) * h0,
      c1z: p0z + (t0z / t0l) * h0,
      c2x: p3x - (t1x / t1l) * h1,
      c2z: p3z - (t1z / t1l) * h1,
      p3x,
      p3z,
    });
  }

  // Subdivide each cubic span adaptively for accurate arc-length parameterization
  const tmpX: number[] = [];
  const tmpZ: number[] = [];
  const tmpTx: number[] = [];
  const tmpTz: number[] = [];
  const tmpS: number[] = [];
  let accum = 0;

  for (let si = 0; si < spans.length; si++) {
    const b = spans[si];
    const chord = Math.hypot(b.p3x - b.p0x, b.p3z - b.p0z);
    // Straight spans only need 2 samples; curved spans sample smoothly every ~2 m
    const ctrlDev =
      Math.hypot(
        b.c1x - (b.p0x + (b.p3x - b.p0x) / 3),
        b.c1z - (b.p0z + (b.p3z - b.p0z) / 3)
      ) +
      Math.hypot(
        b.c2x - (b.p0x + (2 * (b.p3x - b.p0x)) / 3),
        b.c2z - (b.p0z + (2 * (b.p3z - b.p0z)) / 3)
      );
    const steps = ctrlDev < 0.08 ? 1 : Math.max(3, Math.min(16, Math.ceil(chord / 2.2)));
    const startK = si === 0 ? 0 : 1;
    for (let k = startK; k <= steps; k++) {
      const t = k / steps;
      const ev = evalCubic(b, t);
      if (tmpX.length > 0) {
        accum += Math.hypot(ev.x - tmpX[tmpX.length - 1], ev.z - tmpZ[tmpZ.length - 1]);
      }
      tmpX.push(ev.x);
      tmpZ.push(ev.z);
      tmpTx.push(ev.tx);
      tmpTz.push(ev.tz);
      tmpS.push(accum);
    }
  }

  return {
    spans,
    sx: Float64Array.from(tmpX),
    sz: Float64Array.from(tmpZ),
    stx: Float64Array.from(tmpTx),
    stz: Float64Array.from(tmpTz),
    ss: Float64Array.from(tmpS),
    totalLenM: accum,
  };
}

export function evalCurveAtS(
  curve: SkylinesBezierCurve,
  s: number
): { x: number; z: number; tx: number; tz: number } {
  const n = curve.ss.length;
  if (n === 0) return { x: 0, z: 0, tx: 1, tz: 0 };
  if (n === 1 || s <= 0) {
    return { x: curve.sx[0], z: curve.sz[0], tx: curve.stx[0], tz: curve.stz[0] };
  }
  if (s >= curve.totalLenM) {
    return { x: curve.sx[n - 1], z: curve.sz[n - 1], tx: curve.stx[n - 1], tz: curve.stz[n - 1] };
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve.ss[mid] <= s) lo = mid;
    else hi = mid;
  }
  const s0 = curve.ss[lo];
  const s1 = curve.ss[hi];
  const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  const x = curve.sx[lo] + (curve.sx[hi] - curve.sx[lo]) * f;
  const z = curve.sz[lo] + (curve.sz[hi] - curve.sz[lo]) * f;
  let tx = curve.stx[lo] + (curve.stx[hi] - curve.stx[lo]) * f;
  let tz = curve.stz[lo] + (curve.stz[hi] - curve.stz[lo]) * f;
  const tl = Math.hypot(tx, tz) || 1;
  tx /= tl;
  tz /= tl;
  return { x, z, tx, tz };
}

// ============================================================================
// Graph Structures
// ============================================================================

export interface SkylinesNode {
  id: number;
  x: number;
  z: number;
  layerKey: number;
  isBridge: boolean;
  clusterId: number;
  memberNodeIds: number[];
  segmentRefs: Array<{ segId: number; atEnd: boolean }>;
  /** Populated during node shape solving */
  surfaceY: number;
  planeSlopeX: number;
  planeSlopeZ: number;
  legs: SkylinesNodeLeg[];
  corners: JunctionCornerCurve[];
  polyX: number[];
  polyZ: number[];
  polyEdgeIsLeg: boolean[];
  triIndices: number[];
  usedConvexHull: boolean;
  ownedByTile: boolean;
}

export interface SkylinesNodeLeg {
  segId: number;
  atEnd: boolean;
  /** Outgoing unit tangent from the node along the segment at the cut point */
  dirX: number;
  dirZ: number;
  angle: number;
  widthM: number;
  roadClass: number;
  spec: SkylinesRoadProfileSpec;
  trimDistM: number;
  cutX: number;
  cutZ: number;
  cutY: number;
  /** Exact shared 3D roadway edge vertices at cut point (looking outward along dir) */
  roadLeftX: number;
  roadLeftZ: number;
  roadLeftY: number;
  roadRightX: number;
  roadRightZ: number;
  roadRightY: number;
  /** Sidewalk widths active on left/right sides at this leg */
  swLeftW: number;
  swRightW: number;
  /** Exact shared outer sidewalk edge coords (if sidewalkW > 0) */
  swLeftOutX: number;
  swLeftOutZ: number;
  swRightOutX: number;
  swRightOutZ: number;
  /** Original (un-clustered) node center */
  originX: number;
  originZ: number;
  hasStopLine: boolean;
  hasCrosswalk: boolean;
  segLenM: number;
  cornerRadiusM: number;
}

export interface SkylinesSegment {
  id: number;
  osmId: number;
  name: string;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  bridge: boolean;
  tunnel: boolean;
  layerKey: number;
  spec: SkylinesRoadProfileSpec;
  nodeA: number;
  nodeB: number;
  internal: boolean;
  curve: SkylinesBezierCurve;
  /** Original per-vertex heights for bridges (if provided in RenderRoad.yDm) */
  bridgeYDms?: number[];
  rawPtsX: number[];
  rawPtsZ: number[];
  /** Trim arc-length distances from nodeA and nodeB */
  trimStartM: number;
  trimEndM: number;
  /** Effective left/right sidewalk suppression mask per output span */
  suppressLeftSw: boolean;
  suppressRightSw: boolean;
}

export interface SkylinesGraph {
  nodes: SkylinesNode[];
  segments: SkylinesSegment[];
  clusteredNodeCount: number;
  splitCrossingCount: number;
  snappedFreeEndCount: number;
}

// ============================================================================
// Step 1: Build Node-and-Segment Graph from Raw OSM RenderRoads
// ============================================================================

interface WorkingPoly {
  osmId: number;
  name: string;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  bridge: boolean;
  layerKey: number;
  spec: SkylinesRoadProfileSpec;
  ptsX: number[];
  ptsZ: number[];
  bridgeYDms?: number[];
}

function layerKeyForRoad(r: RenderRoad): number {
  if (r.roadClass > MAX_VEHICULAR_ROAD_CLASS) return -1;
  if (r.bridge) return Math.max(1, r.layer || 1);
  if ((r.layer ?? 0) > 0) return r.layer;
  return 0;
}

/**
 * Union-Find helper with path compression and deterministic smallest-root union.
 */
class UnionFind {
  parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
    return true;
  }
}

export function buildSkylinesGraph(
  renderRoads: ReadonlyArray<RenderRoad>,
  tileSizeM: number,
  trafficSignals?: ReadonlyArray<TilePropPoint>,
  crossings?: ReadonlyArray<TileCrossing>
): SkylinesGraph {
  const polys: WorkingPoly[] = [];
  for (let i = 0; i < renderRoads.length; i++) {
    const r = renderRoads[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const nPts = pts.length >> 1;
    if (nPts < 2) continue;
    const isBridge = Boolean(r.bridge);
    const spec = getSkylinesRoadProfile(r.roadClass, isBridge);
    const widthM = resolveRoadWidthM(r.widthM, spec);
    const ptsX: number[] = [];
    const ptsZ: number[] = [];
    const yDms: number[] | undefined = r.yDm && r.yDm.length === nPts ? [] : undefined;
    for (let k = 0; k < nPts; k++) {
      const x = pts[k * 2] * 0.1;
      const z = pts[k * 2 + 1] * 0.1;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (ptsX.length > 0 && Math.hypot(x - ptsX[ptsX.length - 1], z - ptsZ[ptsZ.length - 1]) < 0.08) {
        continue;
      }
      ptsX.push(x);
      ptsZ.push(z);
      if (yDms && r.yDm) yDms.push(r.yDm[k]);
    }
    if (ptsX.length < 2) continue;
    polys.push({
      osmId: r.osmId,
      name: r.name,
      roadClass: Math.max(0, Math.min(5, Math.round(r.roadClass))),
      widthM,
      oneway: r.oneway,
      bridge: isBridge,
      layerKey: layerKeyForRoad(r),
      spec,
      ptsX,
      ptsZ,
      bridgeYDms: yDms,
    });
  }

  // Deterministic ordering by osmId, then start coord
  polys.sort((a, b) => {
    if (a.layerKey !== b.layerKey) return a.layerKey - b.layerKey;
    if (a.osmId !== b.osmId) return a.osmId - b.osmId;
    if (a.ptsX[0] !== b.ptsX[0]) return a.ptsX[0] - b.ptsX[0];
    return a.ptsZ[0] - b.ptsZ[0];
  });

  // Deduplicate exact overlapping polylines on the same layer
  const seenPolyKeys = new Set<string>();
  const deduped: WorkingPoly[] = [];
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i];
    const ax = Math.round(p.ptsX[0] * 4);
    const az = Math.round(p.ptsZ[0] * 4);
    const bx = Math.round(p.ptsX[p.ptsX.length - 1] * 4);
    const bz = Math.round(p.ptsZ[p.ptsZ.length - 1] * 4);
    const forward = `${p.layerKey}:${ax},${az}->${bx},${bz}:${p.ptsX.length}`;
    const reverse = `${p.layerKey}:${bx},${bz}->${ax},${az}:${p.ptsX.length}`;
    if (seenPolyKeys.has(forward) || seenPolyKeys.has(reverse)) continue;
    seenPolyKeys.add(forward);
    deduped.push(p);
  }

  // 1a) Split ALL interior crossings between same-layer vehicular polylines (handles messy OSM)
  let splitCrossingCount = 0;
  const inserts = new Map<string, number[]>();
  const addInsert = (pi: number, si: number, t: number) => {
    const key = `${pi}:${si}`;
    let arr = inserts.get(key);
    if (!arr) {
      arr = [];
      inserts.set(key, arr);
    }
    for (let k = 0; k < arr.length; k++) {
      if (Math.abs(arr[k] - t) < 1e-3) return;
    }
    arr.push(t);
  };

  const cellSize = 24.0;
  const segGrid = new Map<string, Array<{ pi: number; si: number; ax: number; az: number; bx: number; bz: number }>>();
  const addToGrid = (pi: number, si: number, ax: number, az: number, bx: number, bz: number, layerKey: number) => {
    const c0 = Math.floor(Math.min(ax, bx) / cellSize);
    const c1 = Math.floor(Math.max(ax, bx) / cellSize);
    const r0 = Math.floor(Math.min(az, bz) / cellSize);
    const r1 = Math.floor(Math.max(az, bz) / cellSize);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = `${layerKey}:${c}:${r}`;
        let b = segGrid.get(k);
        if (!b) {
          b = [];
          segGrid.set(k, b);
        }
        b.push({ pi, si, ax, az, bx, bz });
      }
    }
  };

  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    if (p.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.layerKey !== 0) continue;
    for (let si = 0; si < p.ptsX.length - 1; si++) {
      addToGrid(pi, si, p.ptsX[si], p.ptsZ[si], p.ptsX[si + 1], p.ptsZ[si + 1], p.layerKey);
    }
  }

  const checkedPairs = new Set<string>();
  segGrid.forEach((bucket) => {
    for (let i = 0; i < bucket.length; i++) {
      const a = bucket[i];
      for (let j = i + 1; j < bucket.length; j++) {
        const b = bucket[j];
        if (a.pi === b.pi) continue;
        const pk = a.pi < b.pi ? `${a.pi}:${a.si}|${b.pi}:${b.si}` : `${b.pi}:${b.si}|${a.pi}:${a.si}`;
        if (checkedPairs.has(pk)) continue;
        checkedPairs.add(pk);
        const hit = segProperIntersect(a.ax, a.az, a.bx, a.bz, b.ax, b.az, b.bx, b.bz, 0.01);
        if (!hit) continue;
        addInsert(a.pi, a.si, hit.t);
        addInsert(b.pi, b.si, hit.u);
        splitCrossingCount++;
      }
    }
  });

  // Apply crossing splits into polylines
  if (inserts.size > 0) {
    for (let pi = 0; pi < deduped.length; pi++) {
      const p = deduped[pi];
      let modified = false;
      const newX: number[] = [];
      const newZ: number[] = [];
      const newY: number[] | undefined = p.bridgeYDms ? [] : undefined;
      for (let si = 0; si < p.ptsX.length - 1; si++) {
        newX.push(p.ptsX[si]);
        newZ.push(p.ptsZ[si]);
        if (newY && p.bridgeYDms) newY.push(p.bridgeYDms[si]);
        const ts = inserts.get(`${pi}:${si}`);
        if (ts && ts.length > 0) {
          modified = true;
          ts.sort((a, b) => a - b);
          const ax = p.ptsX[si];
          const az = p.ptsZ[si];
          const bx = p.ptsX[si + 1];
          const bz = p.ptsZ[si + 1];
          for (let k = 0; k < ts.length; k++) {
            const t = ts[k];
            newX.push(ax + (bx - ax) * t);
            newZ.push(az + (bz - az) * t);
            if (newY && p.bridgeYDms) {
              newY.push(p.bridgeYDms[si] + (p.bridgeYDms[si + 1] - p.bridgeYDms[si]) * t);
            }
          }
        }
      }
      newX.push(p.ptsX[p.ptsX.length - 1]);
      newZ.push(p.ptsZ[p.ptsZ.length - 1]);
      if (newY && p.bridgeYDms) newY.push(p.bridgeYDms[p.bridgeYDms.length - 1]);
      if (modified) {
        p.ptsX = newX;
        p.ptsZ = newZ;
        if (newY) p.bridgeYDms = newY;
      }
    }
  }

  // 1b) Snap free vehicular endpoints within 8 m to nearest same-layer segment (T-junctions)
  let snappedFreeEndCount = 0;
  const endpointCount = new Map<string, number>();
  const epKey = (layerKey: number, x: number, z: number) =>
    `${layerKey}:${Math.round(x * 2)}:${Math.round(z * 2)}`;
  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    if (p.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const k0 = epKey(p.layerKey, p.ptsX[0], p.ptsZ[0]);
    const k1 = epKey(p.layerKey, p.ptsX[p.ptsX.length - 1], p.ptsZ[p.ptsZ.length - 1]);
    endpointCount.set(k0, (endpointCount.get(k0) ?? 0) + 1);
    endpointCount.set(k1, (endpointCount.get(k1) ?? 0) + 1);
  }
  const halfTile = tileSizeM * 0.5;
  const snapInserts = new Map<string, Array<{ t: number; x: number; z: number }>>();
  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    if (p.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.layerKey !== 0) continue;
    const n = p.ptsX.length;
    for (const atEnd of [false, true]) {
      const idx = atEnd ? n - 1 : 0;
      const ex = p.ptsX[idx];
      const ez = p.ptsZ[idx];
      // Do not snap tile-clipped endpoints at the exact border
      if (Math.abs(ex) >= halfTile - 0.5 || Math.abs(ez) >= halfTile - 0.5) continue;
      if ((endpointCount.get(epKey(p.layerKey, ex, ez)) ?? 0) > 1) continue;

      // Search nearby segments in 3x3 cells
      const cx = Math.floor(ex / cellSize);
      const cz = Math.floor(ez / cellSize);
      let bestDistSq = 8.0 * 8.0;
      let bestHit: { pi: number; si: number; t: number; x: number; z: number } | null = null;
      const seenTargets = new Set<number>();
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const b = segGrid.get(`0:${cx + dx}:${cz + dz}`);
          if (!b) continue;
          for (let k = 0; k < b.length; k++) {
            const s = b[k];
            if (s.pi === pi || seenTargets.has(s.pi)) continue;
            seenTargets.add(s.pi);
            // Re-read current endpoints directly from deduped in case earlier split changed indices
            const tp = deduped[s.pi];
            for (let tsi = 0; tsi < tp.ptsX.length - 1; tsi++) {
              const proj = pointToSegDistSq(
                ex, ez,
                tp.ptsX[tsi], tp.ptsZ[tsi],
                tp.ptsX[tsi + 1], tp.ptsZ[tsi + 1]
              );
              if (proj.distSq > 0.35 * 0.35 && proj.distSq < bestDistSq) {
                bestDistSq = proj.distSq;
                bestHit = { pi: s.pi, si: tsi, t: proj.t, x: proj.x, z: proj.z };
              }
            }
          }
        }
      }
      if (bestHit) {
        p.ptsX[idx] = bestHit.x;
        p.ptsZ[idx] = bestHit.z;
        if (bestHit.t > 0.01 && bestHit.t < 0.99) {
          const k = `${bestHit.pi}:${bestHit.si}`;
          let arr = snapInserts.get(k);
          if (!arr) {
            arr = [];
            snapInserts.set(k, arr);
          }
          arr.push({ t: bestHit.t, x: bestHit.x, z: bestHit.z });
        }
        snappedFreeEndCount++;
      }
    }
  }
  if (snapInserts.size > 0) {
    for (let pi = 0; pi < deduped.length; pi++) {
      const p = deduped[pi];
      const newX: number[] = [];
      const newZ: number[] = [];
      let mod = false;
      for (let si = 0; si < p.ptsX.length - 1; si++) {
        newX.push(p.ptsX[si]);
        newZ.push(p.ptsZ[si]);
        const list = snapInserts.get(`${pi}:${si}`);
        if (list && list.length > 0) {
          mod = true;
          list.sort((a, b) => a.t - b.t);
          for (let k = 0; k < list.length; k++) {
            const it = list[k];
            if (Math.hypot(it.x - newX[newX.length - 1], it.z - newZ[newZ.length - 1]) > 0.15) {
              newX.push(it.x);
              newZ.push(it.z);
            }
          }
        }
      }
      newX.push(p.ptsX[p.ptsX.length - 1]);
      newZ.push(p.ptsZ[p.ptsZ.length - 1]);
      if (mod) {
        p.ptsX = newX;
        p.ptsZ = newZ;
      }
    }
  }

  // 1c) Weld all vertices per layer into topological graph vertices
  const vertexBuckets = new Map<string, number>();
  const vX: number[] = [];
  const vZ: number[] = [];
  const vLayer: number[] = [];
  const vIncident: Array<Array<{ pi: number; ki: number }>> = [];
  const getVertexId = (layerKey: number, x: number, z: number): number => {
    const qx = Math.round(x * 2.5); // 0.4 m weld tolerance
    const qz = Math.round(z * 2.5);
    const key = `${layerKey}:${qx}:${qz}`;
    const existing = vertexBuckets.get(key);
    if (existing !== undefined) return existing;
    const id = vX.length;
    vertexBuckets.set(key, id);
    vX.push(x);
    vZ.push(z);
    vLayer.push(layerKey);
    vIncident.push([]);
    return id;
  };

  // Map each polyline vertex to a welded vertex id
  const polyVids: number[][] = [];
  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    const vids: number[] = [];
    for (let k = 0; k < p.ptsX.length; k++) {
      const vid = getVertexId(p.layerKey, p.ptsX[k], p.ptsZ[k]);
      if (vids.length > 0 && vids[vids.length - 1] === vid) continue;
      vids.push(vid);
      vIncident[vid].push({ pi, ki: k });
    }
    polyVids.push(vids);
  }

  // Count topological degree (each polyline interior vertex contributes 2; endpoint contributes 1)
  const vDeg = new Int32Array(vX.length);
  const vMinClass = new Int32Array(vX.length).fill(99);
  const vMaxClass = new Int32Array(vX.length).fill(-1);
  const vMinW = new Float32Array(vX.length).fill(999);
  const vMaxW = new Float32Array(vX.length).fill(0);
  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    const vids = polyVids[pi];
    for (let k = 0; k < vids.length; k++) {
      const vid = vids[k];
      const inc = k === 0 || k === vids.length - 1 ? 1 : 2;
      vDeg[vid] += inc;
      if (p.roadClass < vMinClass[vid]) vMinClass[vid] = p.roadClass;
      if (p.roadClass > vMaxClass[vid]) vMaxClass[vid] = p.roadClass;
      if (p.widthM < vMinW[vid]) vMinW[vid] = p.widthM;
      if (p.widthM > vMaxW[vid]) vMaxW[vid] = p.widthM;
    }
  }

  // Identify sharp bends on degree-2 vertices (> 70° turn) so miter never spikes
  const isNodeVertex = new Uint8Array(vX.length);
  for (let vid = 0; vid < vX.length; vid++) {
    if (
      vDeg[vid] !== 2 ||
      vMinClass[vid] !== vMaxClass[vid] ||
      vMaxW[vid] - vMinW[vid] > 1.2
    ) {
      isNodeVertex[vid] = 1;
      continue;
    }
    const inc = vIncident[vid];
    if (inc.length === 1) {
      const { pi, ki } = inc[0];
      const p = deduped[pi];
      if (ki > 0 && ki < p.ptsX.length - 1) {
        const d0x = p.ptsX[ki] - p.ptsX[ki - 1];
        const d0z = p.ptsZ[ki] - p.ptsZ[ki - 1];
        const d1x = p.ptsX[ki + 1] - p.ptsX[ki];
        const d1z = p.ptsZ[ki + 1] - p.ptsZ[ki];
        const l0 = Math.hypot(d0x, d0z);
        const l1 = Math.hypot(d1x, d1z);
        if (l0 > 0.1 && l1 > 0.1) {
          const cosA = (d0x * d1x + d0z * d1z) / (l0 * l1);
          if (cosA < Math.cos((70 * Math.PI) / 180)) {
            isNodeVertex[vid] = 1;
          }
        }
      }
    }
  }

  // 1d) Split polylines at every node vertex into clean SkylinesSegments between two SkylinesNodes
  const nodeByVid = new Int32Array(vX.length).fill(-1);
  const nodes: SkylinesNode[] = [];
  const ensureNode = (vid: number, isBridge: boolean): number => {
    if (nodeByVid[vid] !== -1) return nodeByVid[vid];
    const id = nodes.length;
    nodeByVid[vid] = id;
    nodes.push({
      id,
      x: vX[vid],
      z: vZ[vid],
      layerKey: vLayer[vid],
      isBridge,
      clusterId: id,
      memberNodeIds: [id],
      segmentRefs: [],
      surfaceY: 0,
      planeSlopeX: 0,
      planeSlopeZ: 0,
      legs: [],
      corners: [],
      polyX: [],
      polyZ: [],
      polyEdgeIsLeg: [],
      triIndices: [],
      usedConvexHull: false,
      ownedByTile: true,
    });
    return id;
  };

  const segments: SkylinesSegment[] = [];
  for (let pi = 0; pi < deduped.length; pi++) {
    const p = deduped[pi];
    const vids = polyVids[pi];
    if (vids.length < 2) continue;

    // Force start/end vertices to be nodes
    let startIdx = 0;
    for (let k = 1; k < vids.length; k++) {
      const isLast = k === vids.length - 1;
      if (!isLast && !isNodeVertex[vids[k]]) continue;
      const vidA = vids[startIdx];
      const vidB = vids[k];
      if (vidA !== vidB) {
        const segX: number[] = [];
        const segZ: number[] = [];
        const segY: number[] | undefined = p.bridgeYDms ? [] : undefined;
        for (let m = startIdx; m <= k; m++) {
          const vm = vids[m];
          const px = vX[vm];
          const pz = vZ[vm];
          if (segX.length > 0 && Math.hypot(px - segX[segX.length - 1], pz - segZ[segZ.length - 1]) < 0.05) {
            continue;
          }
          segX.push(px);
          segZ.push(pz);
          if (segY && p.bridgeYDms && m < p.bridgeYDms.length) segY.push(p.bridgeYDms[m]);
        }
        if (segX.length >= 2) {
          const nodeA = ensureNode(vidA, p.bridge);
          const nodeB = ensureNode(vidB, p.bridge);
          const segId = segments.length;
          const curve = fitBezierCurveToPolyline(segX, segZ);
          if (curve.totalLenM >= 0.25) {
            segments.push({
              id: segId,
              osmId: p.osmId,
              name: p.name,
              roadClass: p.roadClass,
              widthM: p.widthM,
              oneway: p.oneway,
              bridge: p.bridge,
              tunnel: false,
              layerKey: p.layerKey,
              spec: p.spec,
              nodeA,
              nodeB,
              internal: false,
              curve,
              bridgeYDms: segY && segY.length === segX.length ? segY : undefined,
              rawPtsX: segX,
              rawPtsZ: segZ,
              trimStartM: 0,
              trimEndM: 0,
              suppressLeftSw: false,
              suppressRightSw: false,
            });
            nodes[nodeA].segmentRefs.push({ segId, atEnd: false });
            nodes[nodeB].segmentRefs.push({ segId, atEnd: true });
          }
        }
      }
      startIdx = k;
    }
  }

  // 1e) Merge very close at-grade junction nodes (e.g., dual-carriageway crossings) into one cluster node
  const uf = new UnionFind(nodes.length);
  const nodeMaxW = new Float32Array(nodes.length);
  for (let ni = 0; ni < nodes.length; ni++) {
    const nd = nodes[ni];
    let mw = 0;
    for (let k = 0; k < nd.segmentRefs.length; k++) {
      const seg = segments[nd.segmentRefs[k].segId];
      if (seg.widthM > mw) mw = seg.widthM;
    }
    nodeMaxW[ni] = mw;
  }
  const junctionNodeIds: number[] = [];
  for (let ni = 0; ni < nodes.length; ni++) {
    const nd = nodes[ni];
    if (nd.layerKey === 0 && nd.segmentRefs.length >= 3) {
      junctionNodeIds.push(ni);
    }
  }
  let clusteredNodeCount = 0;
  for (let i = 0; i < junctionNodeIds.length; i++) {
    const a = nodes[junctionNodeIds[i]];
    for (let j = i + 1; j < junctionNodeIds.length; j++) {
      const b = nodes[junctionNodeIds[j]];
      const dist = Math.hypot(b.x - a.x, b.z - a.z);
      const mergeR = Math.min(11.5, Math.max(5.5, 0.5 * (nodeMaxW[a.id] + nodeMaxW[b.id]) + 1.8));
      if (dist <= mergeR) {
        if (uf.union(a.id, b.id)) clusteredNodeCount++;
      }
    }
  }

  // Build final merged nodes list if any clusters formed
  if (clusteredNodeCount > 0) {
    const clusters = new Map<number, number[]>();
    for (let ni = 0; ni < nodes.length; ni++) {
      const root = uf.find(ni);
      let list = clusters.get(root);
      if (!list) {
        list = [];
        clusters.set(root, list);
      }
      list.push(ni);
    }

    const oldToNew = new Int32Array(nodes.length);
    const mergedNodes: SkylinesNode[] = [];
    const sortedRoots = Array.from(clusters.keys()).sort((a, b) => a - b);
    for (let ci = 0; ci < sortedRoots.length; ci++) {
      const members = clusters.get(sortedRoots[ci])!;
      let sumWX = 0;
      let sumWZ = 0;
      let sumW = 0;
      for (let m = 0; m < members.length; m++) {
        const nd = nodes[members[m]];
        const w = Math.max(1, nodeMaxW[nd.id]);
        sumWX += nd.x * w;
        sumWZ += nd.z * w;
        sumW += w;
        oldToNew[nd.id] = ci;
      }
      const rep = nodes[members[0]];
      mergedNodes.push({
        id: ci,
        x: sumWX / sumW,
        z: sumWZ / sumW,
        layerKey: rep.layerKey,
        isBridge: rep.isBridge,
        clusterId: ci,
        memberNodeIds: members,
        segmentRefs: [],
        surfaceY: 0,
        planeSlopeX: 0,
        planeSlopeZ: 0,
        legs: [],
        corners: [],
        polyX: [],
        polyZ: [],
        polyEdgeIsLeg: [],
        triIndices: [],
        usedConvexHull: false,
        ownedByTile: true,
      });
    }

    for (let si = 0; si < segments.length; si++) {
      const seg = segments[si];
      const na = oldToNew[seg.nodeA];
      const nb = oldToNew[seg.nodeB];
      seg.nodeA = na;
      seg.nodeB = nb;
      if (na === nb) {
        seg.internal = true;
      } else {
        mergedNodes[na].segmentRefs.push({ segId: si, atEnd: false });
        mergedNodes[nb].segmentRefs.push({ segId: si, atEnd: true });
      }
    }

    // Store signal/crossing hint tags (used for stop lines / crosswalk markings)
    void trafficSignals;
    void crossings;
    return {
      nodes: mergedNodes,
      segments,
      clusteredNodeCount,
      splitCrossingCount,
      snappedFreeEndCount,
    };
  }

  void trafficSignals;
  void crossings;
  return {
    nodes,
    segments,
    clusteredNodeCount: 0,
    splitCrossingCount,
    snappedFreeEndCount,
  };
}

// ============================================================================
// Step 2: Solve Node Shapes (exact ray-ray trim, rounded Bézier corners)
// ============================================================================

function fitPlane(
  cx: number,
  cz: number,
  samples: Array<{ x: number; z: number; y: number; w: number }>,
  maxSlope = 0.30
): { surfaceY: number; slopeX: number; slopeZ: number } {
  if (samples.length === 0) return { surfaceY: 0, slopeX: 0, slopeZ: 0 };
  let sumW = 0;
  let sumWY = 0;
  for (let i = 0; i < samples.length; i++) {
    sumW += samples[i].w;
    sumWY += samples[i].w * samples[i].y;
  }
  const avgY = sumWY / (sumW || 1);
  if (samples.length < 3) return { surfaceY: avgY, slopeX: 0, slopeZ: 0 };

  let sXX = 0, sXZ = 0, sZZ = 0, sXY = 0, sZY = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dx = s.x - cx;
    const dz = s.z - cz;
    const dy = s.y - avgY;
    sXX += s.w * dx * dx;
    sXZ += s.w * dx * dz;
    sZZ += s.w * dz * dz;
    sXY += s.w * dx * dy;
    sZY += s.w * dz * dy;
  }
  const det = sXX * sZZ - sXZ * sXZ;
  if (Math.abs(det) < 1e-3) return { surfaceY: avgY, slopeX: 0, slopeZ: 0 };
  let sx = (sZZ * sXY - sXZ * sZY) / det;
  let sz = (sXX * sZY - sXZ * sXY) / det;
  const mag = Math.hypot(sx, sz);
  if (mag > maxSlope) {
    const scale = maxSlope / mag;
    sx *= scale;
    sz *= scale;
  }
  return { surfaceY: avgY, slopeX: sx, slopeZ: sz };
}

function evalNodeY(node: SkylinesNode, x: number, z: number): number {
  return node.surfaceY + node.planeSlopeX * (x - node.x) + node.planeSlopeZ * (z - node.z);
}

/**
 * Computes a convex hull fallback in XZ (Andrew's monotone chain) ordered CCW viewed from +Y.
 */
function convexHullXZ(xs: number[], zs: number[]): { xs: number[]; zs: number[] } {
  const pts = xs.map((x, i) => ({ x, z: zs[i] }));
  pts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.z - b.z));
  const unique: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    if (unique.length === 0 || Math.hypot(pts[i].x - unique[unique.length - 1].x, pts[i].z - unique[unique.length - 1].z) > 0.05) {
      unique.push(pts[i]);
    }
  }
  if (unique.length <= 2) return { xs: unique.map((p) => p.x), zs: unique.map((p) => p.z) };
  const cross = (o: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }) =>
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lo: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < unique.length; i++) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], unique[i]) <= 0) lo.pop();
    lo.push(unique[i]);
  }
  const hi: Array<{ x: number; z: number }> = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], unique[i]) <= 0) hi.pop();
    hi.push(unique[i]);
  }
  lo.pop();
  hi.pop();
  const hull = lo.concat(hi);
  return { xs: hull.map((p) => p.x), zs: hull.map((p) => p.z) };
}

function solveSkylinesNodes(
  graph: SkylinesGraph,
  tileSizeM: number,
  sampleHeightY: (lx: number, lz: number, roadClass?: number) => number,
  trafficSignals?: ReadonlyArray<TilePropPoint>,
  crossings?: ReadonlyArray<TileCrossing>
): void {
  const half = tileSizeM * 0.5;
  const { nodes, segments } = graph;

  const hasSignalNear = (x: number, z: number): boolean => {
    if (!trafficSignals) return false;
    for (let i = 0; i < trafficSignals.length; i++) {
      const dx = trafficSignals[i].xDm * 0.1 - x;
      const dz = trafficSignals[i].zDm * 0.1 - z;
      if (dx * dx + dz * dz <= 25 * 25) return true;
    }
    return false;
  };
  const hasCrossingNear = (x: number, z: number): boolean => {
    if (!crossings) return false;
    for (let i = 0; i < crossings.length; i++) {
      const dx = crossings[i].xDm * 0.1 - x;
      const dz = crossings[i].zDm * 0.1 - z;
      if (dx * dx + dz * dz <= 16 * 16) return true;
    }
    return false;
  };

  for (let ni = 0; ni < nodes.length; ni++) {
    const node = nodes[ni];
    node.ownedByTile = Math.abs(node.x) <= half + 1e-3 && Math.abs(node.z) <= half + 1e-3;

    // Only build junction polygons for vehicular at-grade nodes with >= 2 legs
    if (node.layerKey !== 0 || node.segmentRefs.length === 0) continue;

    // Build initial leg directions pointing OUTWARD from node center
    const rawLegs: SkylinesNodeLeg[] = [];
    for (let li = 0; li < node.segmentRefs.length; li++) {
      const ref = node.segmentRefs[li];
      const seg = segments[ref.segId];
      if (seg.internal || seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const probeS = ref.atEnd
        ? Math.max(0, seg.curve.totalLenM - Math.min(2.0, seg.curve.totalLenM * 0.25))
        : Math.min(seg.curve.totalLenM, Math.min(2.0, seg.curve.totalLenM * 0.25));
      const ev = evalCurveAtS(seg.curve, probeS);
      const dirX = ref.atEnd ? -ev.tx : ev.tx;
      const dirZ = ref.atEnd ? -ev.tz : ev.tz;
      const originEv = ref.atEnd
        ? evalCurveAtS(seg.curve, seg.curve.totalLenM)
        : evalCurveAtS(seg.curve, 0);
      rawLegs.push({
        segId: seg.id,
        atEnd: ref.atEnd,
        dirX,
        dirZ,
        angle: Math.atan2(dirZ, dirX),
        widthM: seg.widthM,
        roadClass: seg.roadClass,
        spec: seg.spec,
        trimDistM: 0,
        cutX: originEv.x,
        cutZ: originEv.z,
        cutY: 0,
        roadLeftX: 0,
        roadLeftZ: 0,
        roadLeftY: 0,
        roadRightX: 0,
        roadRightZ: 0,
        roadRightY: 0,
        swLeftW: seg.spec.sidewalkWidthM,
        swRightW: seg.spec.sidewalkWidthM,
        swLeftOutX: 0,
        swLeftOutZ: 0,
        swRightOutX: 0,
        swRightOutZ: 0,
        originX: originEv.x,
        originZ: originEv.z,
        hasStopLine: false,
        hasCrosswalk: false,
        segLenM: seg.curve.totalLenM,
        cornerRadiusM: seg.spec.cornerRadiusM,
      });
    }

    // Sort legs by angle ascending: leg[i] RIGHT edge faces leg[j=(i+1)%k] LEFT edge!
    rawLegs.sort((a, b) => a.angle - b.angle);
    node.legs = rawLegs;

    const k = rawLegs.length;
    if (k < 2) {
      if (k === 1) {
        const leg = rawLegs[0];
        leg.trimDistM = 0;
        const y = sampleHeightY(leg.originX, leg.originZ, leg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
        node.surfaceY = y;
        updateLegCutCoords(leg, segments[leg.segId], node);
      }
      continue;
    }

    // Skip trivial collinear 2-leg nodes where widths match (segment continues seamlessly!)
    if (k === 2) {
      const a = rawLegs[0];
      const b = rawLegs[1];
      const dot = a.dirX * b.dirX + a.dirZ * b.dirZ;
      const nearlyStraight = dot < -Math.cos((22 * Math.PI) / 180);
      if (nearlyStraight && Math.abs(a.widthM - b.widthM) < 0.35 && a.roadClass === b.roadClass) {
        const y = sampleHeightY(node.x, node.z, Math.min(a.roadClass, b.roadClass)) + ROAD_UNIFIED_Y_OFFSET_M;
        node.surfaceY = y;
        a.trimDistM = 0;
        b.trimDistM = 0;
        updateLegCutCoords(a, segments[a.segId], node);
        updateLegCutCoords(b, segments[b.segId], node);
        continue;
      }
    }

    // Compute exact ray-ray edge intersections between adjacent legs (i RIGHT edge <-> j LEFT edge)
    const minTrimPerLeg = new Float64Array(k);
    const maxTrimCap = (leg: SkylinesNodeLeg) =>
      Math.min(26.0, Math.max(0.5, leg.segLenM * 0.43));

    for (let i = 0; i < k; i++) {
      const j = (i + 1) % k;
      const li = rawLegs[i];
      const lj = rawLegs[j];
      const hwi = li.widthM * 0.5;
      const hwj = lj.widthM * 0.5;

      const riX = li.originX + rightX(li.dirX, li.dirZ) * hwi;
      const riZ = li.originZ + rightZ(li.dirX, li.dirZ) * hwi;
      const ljX = lj.originX + leftX(lj.dirX, lj.dirZ) * hwj;
      const ljZ = lj.originZ + leftZ(lj.dirX, lj.dirZ) * hwj;

      const hit = intersectLines2D(riX, riZ, li.dirX, li.dirZ, ljX, ljZ, lj.dirX, lj.dirZ, 0.14);
      let dI = hwi * 0.65;
      let dJ = hwj * 0.65;
      if (hit) {
        if (hit.t > 0 && hit.t < 24.0) dI = Math.max(dI, hit.t);
        if (hit.u > 0 && hit.u < 24.0) dJ = Math.max(dJ, hit.u);
      } else {
        // Near-parallel / collinear pair: pick compact overlap distance
        const sep = Math.hypot(ljX - riX, ljZ - riZ);
        dI = Math.max(dI, Math.min(8.0, sep * 0.45));
        dJ = Math.max(dJ, Math.min(8.0, sep * 0.45));
      }

      // Add corner fillet setback for smooth sidewalk-to-sidewalk curve
      const cornerR = Math.min(li.cornerRadiusM, lj.cornerRadiusM);
      const cosDelta = Math.max(-0.98, Math.min(0.98, li.dirX * lj.dirX + li.dirZ * lj.dirZ));
      const delta = Math.acos(cosDelta); // interior angle between outgoing rays
      const halfDelta = delta * 0.5;
      const setback = delta < 2.85 ? Math.min(4.5, cornerR * Math.min(1.2, Math.max(0.25, 1 / Math.max(0.35, Math.tan(halfDelta))))) : 0.8;

      const ti = Math.min(maxTrimCap(li), dI + setback);
      const tj = Math.min(maxTrimCap(lj), dJ + setback);
      if (ti > minTrimPerLeg[i]) minTrimPerLeg[i] = ti;
      if (tj > minTrimPerLeg[j]) minTrimPerLeg[j] = tj;
    }

    // Clamp trim distance for clustered nodes so all legs clear the cluster center cleanly
    for (let i = 0; i < k; i++) {
      const leg = rawLegs[i];
      const offsetFromCenter = Math.hypot(leg.originX - node.x, leg.originZ - node.z);
      const t = Math.max(
        Math.min(maxTrimCap(leg), Math.max(1.2, leg.widthM * 0.35)),
        minTrimPerLeg[i] - offsetFromCenter * 0.0
      );
      leg.trimDistM = Math.min(maxTrimCap(leg), t);
      segments[leg.segId][leg.atEnd ? 'trimEndM' : 'trimStartM'] = leg.trimDistM;
    }

    // Fit smooth node elevation plane across all leg cut points (Part 1: simple height)
    const planeSamples: Array<{ x: number; z: number; y: number; w: number }> = [];
    let minCls = 99;
    for (let i = 0; i < k; i++) {
      const leg = rawLegs[i];
      if (leg.roadClass < minCls) minCls = leg.roadClass;
      const seg = segments[leg.segId];
      const cutS = leg.atEnd ? seg.curve.totalLenM - leg.trimDistM : leg.trimDistM;
      const ev = evalCurveAtS(seg.curve, cutS);
      const h = sampleHeightY(ev.x, ev.z, leg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
      planeSamples.push({ x: ev.x, z: ev.z, y: h, w: Math.max(1, leg.widthM) });
    }
    const plane = fitPlane(node.x, node.z, planeSamples, 0.30);
    node.surfaceY = plane.surfaceY;
    node.planeSlopeX = plane.slopeX;
    node.planeSlopeZ = plane.slopeZ;

    // Evaluate EXACT shared 3D boundary vertices on every leg cut line using node plane
    const signalized = hasSignalNear(node.x, node.z);
    const crossed = hasCrossingNear(node.x, node.z);
    for (let i = 0; i < k; i++) {
      const leg = rawLegs[i];
      updateLegCutCoords(leg, segments[leg.segId], node);
      if (k >= 3 && leg.roadClass <= 3 && leg.segLenM - leg.trimDistM >= 6.0) {
        leg.hasStopLine = signalized || leg.roadClass <= 2;
        leg.hasCrosswalk = signalized || crossed || (k >= 3 && leg.roadClass <= 2 && minCls <= 2);
      }
    }

    // Construct rounded corner curves connecting leg[i].RIGHT -> leg[j].LEFT
    buildNodePolygonAndCorners(node);
  }
}

function updateLegCutCoords(leg: SkylinesNodeLeg, seg: SkylinesSegment, node: SkylinesNode): void {
  const s = leg.atEnd ? seg.curve.totalLenM - leg.trimDistM : leg.trimDistM;
  const ev = evalCurveAtS(seg.curve, s);
  const dirX = leg.atEnd ? -ev.tx : ev.tx;
  const dirZ = leg.atEnd ? -ev.tz : ev.tz;
  const hw = leg.widthM * 0.5;
  const lx = leftX(dirX, dirZ);
  const lz = leftZ(dirX, dirZ);
  const rx = rightX(dirX, dirZ);
  const rz = rightZ(dirX, dirZ);

  leg.dirX = dirX;
  leg.dirZ = dirZ;
  leg.cutX = ev.x;
  leg.cutZ = ev.z;
  leg.cutY = evalNodeY(node, ev.x, ev.z);

  leg.roadLeftX = ev.x + lx * hw;
  leg.roadLeftZ = ev.z + lz * hw;
  leg.roadLeftY = evalNodeY(node, leg.roadLeftX, leg.roadLeftZ);

  leg.roadRightX = ev.x + rx * hw;
  leg.roadRightZ = ev.z + rz * hw;
  leg.roadRightY = evalNodeY(node, leg.roadRightX, leg.roadRightZ);

  leg.swLeftOutX = ev.x + lx * (hw + leg.swLeftW);
  leg.swLeftOutZ = ev.z + lz * (hw + leg.swLeftW);
  leg.swRightOutX = ev.x + rx * (hw + leg.swRightW);
  leg.swRightOutZ = ev.z + rz * (hw + leg.swRightW);
}

function buildNodePolygonAndCorners(node: SkylinesNode): void {
  const legs = node.legs;
  const k = legs.length;
  const corners: JunctionCornerCurve[] = [];
  const polyX: number[] = [];
  const polyZ: number[] = [];
  const polyEdgeIsLeg: boolean[] = [];

  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    const li = legs[i];
    const lj = legs[j];

    // Leg edge: left -> right
    const ax = li.roadRightX;
    const az = li.roadRightZ;
    const bx = lj.roadLeftX;
    const bz = lj.roadLeftZ;

    // Push leg mouth edge (left -> right)
    polyX.push(li.roadLeftX);
    polyZ.push(li.roadLeftZ);
    polyEdgeIsLeg.push(true);

    polyX.push(ax);
    polyZ.push(az);
    polyEdgeIsLeg.push(false);

    // Compute smooth quadratic Bézier corner curve from A (leg[i].right) to B (leg[j].left)
    // Heading INWARD along -leg[i].dir and -leg[j].dir so the tangent flows smoothly off both curbs
    const hit = intersectLines2D(ax, az, -li.dirX, -li.dirZ, bx, bz, -lj.dirX, -lj.dirZ, 0.16);
    const chord = Math.hypot(bx - ax, bz - az);
    let ctrlX = 0.5 * (ax + bx);
    let ctrlZ = 0.5 * (az + bz);
    let isStraight = true;

    if (hit && hit.t >= -0.5 && hit.u >= -0.5 && hit.t <= chord * 1.15 && hit.u <= chord * 1.15) {
      // Keep control point bounded so corner stays strictly convex/smooth without looping
      const dMid = Math.hypot(hit.x - ctrlX, hit.z - ctrlZ);
      if (dMid > 0.15 && dMid < Math.max(4.0, chord * 0.9)) {
        ctrlX = hit.x;
        ctrlZ = hit.z;
        isStraight = false;
      }
    }

    const ptsX: number[] = [];
    const ptsZ: number[] = [];
    const outNX: number[] = [];
    const outNZ: number[] = [];
    const subSteps = isStraight ? 1 : Math.max(3, Math.min(8, Math.ceil(chord / 1.4)));

    for (let s = 0; s <= subSteps; s++) {
      const t = s / subSteps;
      const mt = 1 - t;
      const px = mt * mt * ax + 2 * mt * t * ctrlX + t * t * bx;
      const pz = mt * mt * az + 2 * mt * t * ctrlZ + t * t * bz;
      ptsX.push(px);
      ptsZ.push(pz);

      // Tangent along curve A -> B
      let dtx = 2 * mt * (ctrlX - ax) + 2 * t * (bx - ctrlX);
      let dtz = 2 * mt * (ctrlZ - az) + 2 * t * (bz - ctrlZ);
      const dl = Math.hypot(dtx, dtz);
      if (dl < 1e-5) {
        dtx = bx - ax;
        dtz = bz - az;
      }
      const dLen = Math.hypot(dtx, dtz) || 1;
      dtx /= dLen;
      dtz /= dLen;

      // Outward normal away from node center
      let nx = leftX(dtx, dtz);
      let nz = leftZ(dtx, dtz);
      if (nx * (px - node.x) + nz * (pz - node.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      outNX.push(nx);
      outNZ.push(nz);
    }

    // Override exact endpoint normals so sidewalk strips match adjacent legs flush
    outNX[0] = rightX(li.dirX, li.dirZ);
    outNZ[0] = rightZ(li.dirX, li.dirZ);
    outNX[subSteps] = leftX(lj.dirX, lj.dirZ);
    outNZ[subSteps] = leftZ(lj.dirX, lj.dirZ);

    // Emit intermediate curve vertices into the junction polygon boundary
    for (let s = 1; s < subSteps; s++) {
      polyX.push(ptsX[s]);
      polyZ.push(ptsZ[s]);
      polyEdgeIsLeg.push(false);
    }

    corners.push({
      legIndexA: i,
      legIndexB: j,
      ptsX,
      ptsZ,
      outNX,
      outNZ,
      isStraight,
      effectiveRadiusM: Math.min(li.cornerRadiusM, lj.cornerRadiusM),
    });
  }

  let usedConvexHull = false;
  let finalX = polyX;
  let finalZ = polyZ;
  let finalEdgeIsLeg = polyEdgeIsLeg;

  if (finalX.length >= 3 && polygonSelfIntersects(finalX, finalZ)) {
    // Fallback to clean non-self-intersecting convex hull
    const hull = convexHullXZ(finalX, finalZ);
    if (hull.xs.length >= 3) {
      finalX = hull.xs;
      finalZ = hull.zs;
      finalEdgeIsLeg = new Array<boolean>(finalX.length).fill(false);
      usedConvexHull = true;
    }
  }

  // Triangulate with Three.js ShapeUtils ear clipping (2D XZ projected as (x, -z) for consistent CCW)
  let triIndices: number[] = [];
  if (finalX.length >= 3) {
    const contour: THREE.Vector2[] = [];
    for (let i = 0; i < finalX.length; i++) {
      contour.push(new THREE.Vector2(finalX[i], -finalZ[i]));
    }
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (let f = 0; f < faces.length; f++) {
      const [ia, ib, ic] = faces[f];
      if (
        triAreaXZ(
          finalX[ia], finalZ[ia],
          finalX[ib], finalZ[ib],
          finalX[ic], finalZ[ic]
        ) >= 0.012
      ) {
        triIndices.push(ia, ib, ic);
      }
    }
    // Fallback radial fan if ear clipping produced no faces on a very slim junction
    if (triIndices.length === 0 && !usedConvexHull && finalX.length >= 3) {
      for (let i = 1; i < finalX.length - 1; i++) {
        if (
          triAreaXZ(
            finalX[0], finalZ[0],
            finalX[i], finalZ[i],
            finalX[i + 1], finalZ[i + 1]
          ) >= 0.012
        ) {
          triIndices.push(0, i, i + 1);
        }
      }
    }
  }

  node.corners = corners;
  node.polyX = finalX;
  node.polyZ = finalZ;
  node.polyEdgeIsLeg = finalEdgeIsLeg;
  node.triIndices = triIndices;
  node.usedConvexHull = usedConvexHull;
}

// ============================================================================
// Step 3: Geometry Buffer Builders (guaranteed upward CCW, zero NaN, >= 0.012 m²)
// ============================================================================

interface LayerBuf {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
}

function makeBuf(): LayerBuf {
  return { pos: [], norm: [], uv: [], col: [] };
}

function finalizeBuf(buf: LayerBuf): RawNonIndexedGeometryData | null {
  if (buf.pos.length === 0) return null;
  return {
    positions: new Float32Array(buf.pos),
    normals: new Float32Array(buf.norm),
    uvs: new Float32Array(buf.uv),
    colors: new Float32Array(buf.col),
  };
}

function isFiniteTri(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): boolean {
  return (
    Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az) &&
    Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(bz) &&
    Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)
  );
}

/**
 * Emits a triangle guaranteed to face upward (+Y) with area >= 0.012 m².
 */
function pushUpwardTri(
  buf: LayerBuf,
  ax: number, ay: number, az: number, au: number, av: number,
  bx: number, by: number, bz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cu: number, cv: number,
  r: number, g: number, b: number,
  minAreaXZ = 0.012
): boolean {
  if (!isFiniteTri(ax, ay, az, bx, by, bz, cx, cy, cz)) return false;
  const area = triAreaXZ(ax, az, bx, bz, cx, cz);
  if (area < minAreaXZ) return false;

  // Enforce CCW winding from +Y: orientY > 0
  let p1x = bx, p1y = by, p1z = bz, p1u = bu, p1v = bv;
  let p2x = cx, p2y = cy, p2z = cz, p2u = cu, p2v = cv;
  if (orientY(ax, az, bx, bz, cx, cz) < 0) {
    p1x = cx; p1y = cy; p1z = cz; p1u = cu; p1v = cv;
    p2x = bx; p2y = by; p2z = bz; p2u = bu; p2v = bv;
  }

  // Exact face normal (guaranteed ny > 0)
  const ux = p1x - ax, uy = p1y - ay, uz = p1z - az;
  const vx = p2x - ax, vy = p2y - ay, vz = p2z - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  if (ny < 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return false;

  buf.pos.push(ax, ay, az, p1x, p1y, p1z, p2x, p2y, p2z);
  buf.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  buf.uv.push(au, av, p1u, p1v, p2u, p2v);
  buf.col.push(r, g, b, r, g, b, r, g, b);
  return true;
}

/**
 * Emits a vertical or side face triangle (ny === 0 for curb risers / parapets).
 */
function pushWallTri(
  buf: LayerBuf,
  ax: number, ay: number, az: number, au: number, av: number,
  bx: number, by: number, bz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cu: number, cv: number,
  nx: number, ny: number, nz: number,
  r: number, g: number, b: number
): void {
  if (!isFiniteTri(ax, ay, az, bx, by, bz, cx, cy, cz)) return;
  const len = Math.hypot(nx, ny, nz) || 1;
  const unx = nx / len;
  const uny = ny / len;
  const unz = nz / len;
  if (!Number.isFinite(unx) || !Number.isFinite(uny) || !Number.isFinite(unz)) return;
  buf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  buf.norm.push(unx, uny, unz, unx, uny, unz, unx, uny, unz);
  buf.uv.push(au, av, bu, bv, cu, cv);
  buf.col.push(r, g, b, r, g, b, r, g, b);
}

/**
 * Emits a box (used for tunnel portals).
 */
function pushBox(
  buf: LayerBuf,
  cx: number, minY: number, cz: number,
  halfW: number, height: number, halfD: number,
  r: number, g: number, b: number
): void {
  const x0 = cx - halfW, x1 = cx + halfW;
  const y0 = minY, y1 = minY + height;
  const z0 = cz - halfD, z1 = cz + halfD;
  // Top
  pushUpwardTri(buf, x0, y1, z0, 0, 0, x0, y1, z1, 0, 1, x1, y1, z1, 1, 1, r, g, b, 0.001);
  pushUpwardTri(buf, x0, y1, z0, 0, 0, x1, y1, z1, 1, 1, x1, y1, z0, 1, 0, r, g, b, 0.001);
  // 4 vertical sides
  pushWallTri(buf, x0, y0, z1, 0, 0, x1, y0, z1, 1, 0, x1, y1, z1, 1, 1, 0, 0, 1, r, g, b);
  pushWallTri(buf, x0, y0, z1, 0, 0, x1, y1, z1, 1, 1, x0, y1, z1, 0, 1, 0, 0, 1, r, g, b);
  pushWallTri(buf, x1, y0, z0, 0, 0, x0, y0, z0, 1, 0, x0, y1, z0, 1, 1, 0, 0, -1, r, g, b);
  pushWallTri(buf, x1, y0, z0, 0, 0, x0, y1, z0, 1, 1, x1, y1, z0, 0, 1, 0, 0, -1, r, g, b);
  pushWallTri(buf, x0, y0, z0, 0, 0, x0, y0, z1, 1, 0, x0, y1, z1, 1, 1, -1, 0, 0, r, g, b);
  pushWallTri(buf, x0, y0, z0, 0, 0, x0, y1, z1, 1, 1, x0, y1, z0, 0, 1, -1, 0, 0, r, g, b);
  pushWallTri(buf, x1, y0, z1, 0, 0, x1, y0, z0, 1, 0, x1, y1, z0, 1, 1, 1, 0, 0, r, g, b);
  pushWallTri(buf, x1, y0, z1, 0, 0, x1, y1, z0, 1, 1, x1, y1, z1, 0, 1, 1, 0, 0, r, g, b);
}

// Fast spatial lookup over all same-layer roadways & junction polygons so profile sidewalks
// automatically suppress any side that would intrude into a neighboring carriageway (dual carriageways, tight alleys).
interface RoadClearanceIndex {
  segs: Array<{ segId: number; ax: number; az: number; bx: number; bz: number; halfW: number; yMid: number }>;
  juncs: Array<{ nodeId: number; minX: number; maxX: number; minZ: number; maxZ: number; xs: number[]; zs: number[]; y: number }>;
  buckets: Map<string, number[]>;
  cellM: number;
}

function buildRoadClearanceIndex(
  graph: SkylinesGraph,
  sampleY: (x: number, z: number, rc?: number) => number
): RoadClearanceIndex {
  const cellM = 16.0;
  const segs: RoadClearanceIndex['segs'] = [];
  const juncs: RoadClearanceIndex['juncs'] = [];
  const buckets = new Map<string, number[]>();

  for (let i = 0; i < graph.segments.length; i++) {
    const seg = graph.segments[i];
    if (seg.internal || seg.bridge || seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const sStart = seg.trimStartM;
    const sEnd = seg.curve.totalLenM - seg.trimEndM;
    if (sEnd - sStart < 0.04) continue;
    const hw = seg.widthM * 0.5;
    const steps = Math.max(1, Math.ceil((sEnd - sStart) / 6.0));
    for (let k = 0; k < steps; k++) {
      const a = evalCurveAtS(seg.curve, sStart + ((sEnd - sStart) * k) / steps);
      const b = evalCurveAtS(seg.curve, sStart + ((sEnd - sStart) * (k + 1)) / steps);
      const idx = segs.length;
      const yMid = sampleY(0.5 * (a.x + b.x), 0.5 * (a.z + b.z), seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
      segs.push({ segId: seg.id, ax: a.x, az: a.z, bx: b.x, bz: b.z, halfW: hw, yMid });
      const c0 = Math.floor((Math.min(a.x, b.x) - hw - 1) / cellM);
      const c1 = Math.floor((Math.max(a.x, b.x) + hw + 1) / cellM);
      const r0 = Math.floor((Math.min(a.z, b.z) - hw - 1) / cellM);
      const r1 = Math.floor((Math.max(a.z, b.z) + hw + 1) / cellM);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = `${c}:${r}`;
          let arr = buckets.get(key);
          if (!arr) {
            arr = [];
            buckets.set(key, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  for (let i = 0; i < graph.nodes.length; i++) {
    const nd = graph.nodes[i];
    if (nd.layerKey !== 0 || nd.polyX.length < 3) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < nd.polyX.length; k++) {
      if (nd.polyX[k] < minX) minX = nd.polyX[k];
      if (nd.polyX[k] > maxX) maxX = nd.polyX[k];
      if (nd.polyZ[k] < minZ) minZ = nd.polyZ[k];
      if (nd.polyZ[k] > maxZ) maxZ = nd.polyZ[k];
    }
    juncs.push({ nodeId: nd.id, minX, maxX, minZ, maxZ, xs: nd.polyX, zs: nd.polyZ, y: nd.surfaceY });
  }

  return { segs, juncs, buckets, cellM };
}

function pointHitsOtherRoadway(
  idx: RoadClearanceIndex,
  px: number,
  pz: number,
  py: number,
  excludeSegId: number,
  excludeNodeIdA: number,
  excludeNodeIdB: number,
  marginM = 0.08
): boolean {
  const c = Math.floor(px / idx.cellM);
  const r = Math.floor(pz / idx.cellM);
  const bucket = idx.buckets.get(`${c}:${r}`);
  if (bucket) {
    for (let i = 0; i < bucket.length; i++) {
      const s = idx.segs[bucket[i]];
      if (s.segId === excludeSegId) continue;
      if (Math.abs(py - s.yMid) > 1.8) continue;
      const rad = s.halfW + marginM;
      const d = pointToSegDistSq(px, pz, s.ax, s.az, s.bx, s.bz);
      if (d.distSq <= rad * rad) return true;
    }
  }
  for (let i = 0; i < idx.juncs.length; i++) {
    const j = idx.juncs[i];
    if (j.nodeId === excludeNodeIdA || j.nodeId === excludeNodeIdB) continue;
    if (Math.abs(py - j.y) > 1.8) continue;
    if (px < j.minX - marginM || px > j.maxX + marginM || pz < j.minZ - marginM || pz > j.maxZ + marginM) continue;
    if (pointInPolyXZ(px, pz, j.xs, j.zs)) return true;
  }
  return false;
}

// ============================================================================
// Step 4: Public Entry Point — Build Complete Skylines Road Network Bundle
// ============================================================================

export interface SkylinesRoadNetworkBundle {
  roads: RawNonIndexedGeometryData | null;
  footpaths: RawNonIndexedGeometryData | null;
  intersections: RawNonIndexedGeometryData | null;
  roadMarkings: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  junctions: ComputedJunction[];
  junctionDebug: JunctionDebugData;
  collisionTris: Float32Array;
  collisionMeta: Uint8Array;
  collisionTriCount: number;
  /** Optional exported road profiles matching emitted geometry (populated when options.exportProfiles is true). */
  profiles?: ConformedRoadProfile[];
  /** Optional endpoint bindings corresponding 1:1 to `profiles`. */
  bindings?: ProfileEndpointBinding[];
  stats: {
    nodeCount: number;
    segmentCount: number;
    clusteredNodeCount: number;
    splitCrossingCount: number;
    snappedFreeEndCount: number;
  };
}

function toComputedJunction(node: SkylinesNode): ComputedJunction {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < node.polyX.length; i++) {
    const x = node.polyX[i];
    const z = node.polyZ[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  let minCls = 99;
  const legs: JunctionLeg[] = node.legs.map((l) => {
    if (l.roadClass < minCls) minCls = l.roadClass;
    return {
      fromNode: node.id,
      toNode: l.segId,
      dirX: l.dirX,
      dirZ: l.dirZ,
      angle: l.angle,
      widthM: l.widthM,
      roadClass: l.roadClass,
      edgeLenM: l.segLenM,
      cornerRadiusM: l.cornerRadiusM,
      trimDistM: l.trimDistM,
      originX: l.originX,
      originZ: l.originZ,
      cutX: l.cutX,
      cutZ: l.cutZ,
      leftX: l.roadLeftX,
      leftZ: l.roadLeftZ,
      rightX: l.roadRightX,
      rightZ: l.roadRightZ,
      hasStopLine: l.hasStopLine,
      hasCrosswalk: l.hasCrosswalk,
    };
  });
  return {
    id: `sky-j-${node.id}`,
    worldCenterX: node.x,
    worldCenterZ: node.z,
    centerX: node.x,
    centerZ: node.z,
    ownedByTile: node.ownedByTile,
    nodeIds: node.memberNodeIds,
    minRoadClass: minCls === 99 ? 3 : minCls,
    legs,
    corners: node.corners,
    polyX: node.polyX,
    polyZ: node.polyZ,
    polyEdgeIsLeg: node.polyEdgeIsLeg,
    surfaceY: node.surfaceY,
    planeSlopeX: node.planeSlopeX,
    planeSlopeZ: node.planeSlopeZ,
    minX: Number.isFinite(minX) ? minX : node.x,
    maxX: Number.isFinite(maxX) ? maxX : node.x,
    minZ: Number.isFinite(minZ) ? minZ : node.z,
    maxZ: Number.isFinite(maxZ) ? maxZ : node.z,
    usedConvexHull: node.usedConvexHull,
    triIndices: node.triIndices,
  };
}

function buildJunctionDebug(junctions: ComputedJunction[]): JunctionDebugData {
  const polyPositions: number[] = [];
  const cutPositions: number[] = [];
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (!j.ownedByTile) continue;
    const n = j.polyX.length;
    for (let e = 0; e < n; e++) {
      const e1 = (e + 1) % n;
      const y0 = j.surfaceY + j.planeSlopeX * (j.polyX[e] - j.centerX) + j.planeSlopeZ * (j.polyZ[e] - j.centerZ) + 0.15;
      const y1 = j.surfaceY + j.planeSlopeX * (j.polyX[e1] - j.centerX) + j.planeSlopeZ * (j.polyZ[e1] - j.centerZ) + 0.15;
      polyPositions.push(j.polyX[e], y0, j.polyZ[e], j.polyX[e1], y1, j.polyZ[e1]);
    }
    for (let l = 0; l < j.legs.length; l++) {
      const leg = j.legs[l];
      const y = j.surfaceY + j.planeSlopeX * (leg.cutX - j.centerX) + j.planeSlopeZ * (leg.cutZ - j.centerZ) + 0.18;
      cutPositions.push(leg.leftX, y, leg.leftZ, leg.rightX, y, leg.rightZ);
    }
  }
  return {
    polygonLines: new Float32Array(polyPositions),
    cutPointMarkers: new Float32Array(cutPositions),
  };
}

function sampleBridgeHeightY(
  seg: SkylinesSegment,
  s: number,
  sampleSimpleH: (lx: number, lz: number, rc?: number) => number
): number {
  const total = seg.curve.totalLenM;
  const f = total > 0 ? Math.max(0, Math.min(1, s / total)) : 0;
  if (seg.bridgeYDms && seg.bridgeYDms.length >= 2) {
    const m = seg.bridgeYDms.length - 1;
    const idxF = f * m;
    const i0 = Math.min(m, Math.floor(idxF));
    const i1 = Math.min(m, i0 + 1);
    const t = idxF - i0;
    return (seg.bridgeYDms[i0] + (seg.bridgeYDms[i1] - seg.bridgeYDms[i0]) * t) * 0.1 + ROAD_UNIFIED_Y_OFFSET_M;
  }
  const evA = evalCurveAtS(seg.curve, 0);
  const evB = evalCurveAtS(seg.curve, total);
  const hA = sampleSimpleH(evA.x, evA.z, seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
  const hB = sampleSimpleH(evB.x, evB.z, seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
  return hA + (hB - hA) * f;
}

/**
 * Builds the experimental Cities: Skylines-style road network for a tile:
 * 1) Node & smooth Bézier segment graph (handling un-noded crossings, free ends, dual carriageways)
 * 2) Fixed cross-section profiles extruded as ONE single piece per segment
 * 3) Exact trimmed node polygons with rounded sidewalk-to-sidewalk corners sharing exact boundary vertices
 *
 * Part 1 uses the current system's simple height lookup (`sampleHeightY`).
 */
export interface SkylinesRoadNetworkOptions {
  /**
   * Used by 'hibrido' mode: query bridges directly from `sampleHeightY` (global graph field)
   * and fade interior junction plane blends out before tile borders so neighboring tiles agree
   * tightly across borders.
   */
  useGlobalBorderSafeHeights?: boolean;
  /**
   * Optional global smooth 2D elevation field sampled inside the 12 m border transition band
   * so diagonal border triangles agree tightly across seams (I1) while interior profiles stay
   * on the exact-class global graph field (I6).
   */
  sampleBorderY?: (lx: number, lz: number) => number;
  /**
   * Optional world-space solved bridge/ramp/underpass overlay from classic `bridgeSolver`
   * fed with the common global road elevation source (used by 'hibrido' mode).
   */
  hybridBridgeOverlay?: GlobalBridgeElevationOverlay | null;
  /** Tile world-space center X/Z used to query `hybridBridgeOverlay` in world coordinates. */
  tileCenterX?: number;
  tileCenterZ?: number;
  /** When true ('hibrido' mode), trim facing lateral edges of overlapping parallel carriageways / twin bridges (I4). */
  trimOverlappingCarriageways?: boolean;
  /** When true ('hibrido' mode), export ConformedRoadProfile[] + bindings matching the emitted surface for classic terrain/wall modules. */
  exportProfiles?: boolean;
}

export function buildSkylinesRoadNetworkBundle(
  renderRoads: ReadonlyArray<RenderRoad>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  sampleHeightY: (lx: number, lz: number, roadClass?: number) => number,
  sampleRawTerrainY: (lx: number, lz: number) => number,
  trafficSignals?: ReadonlyArray<TilePropPoint>,
  crossings?: ReadonlyArray<TileCrossing>,
  includeDetails = true,
  options?: SkylinesRoadNetworkOptions
): SkylinesRoadNetworkBundle {
  void grid;
  const globalBorderSafe = Boolean(options?.useGlobalBorderSafeHeights);
  const sampleBorderY = options?.sampleBorderY;
  const bridgeOverlay = options?.hybridBridgeOverlay ?? null;
  const tileCenterX = options?.tileCenterX ?? 0;
  const tileCenterZ = options?.tileCenterZ ?? 0;
  const doTrimOverlaps = Boolean(options?.trimOverlappingCarriageways);
  const doExportProfiles = Boolean(options?.exportProfiles);
  const tileHalf = tileSizeM * 0.5;
  const bridgeLiftedNodeIds = new Set<number>();
  // Shared border-safe height blender for 'hibrido' mode so junction decks, corner fillets,
  // markings, and locked leg mouths evaluate identical world heights near tile seams.
  const blendWithGlobalBorder = (
    baseY: number,
    px: number,
    pz: number,
    rc: number,
    extraY = 0
  ): number => {
    if (!globalBorderSafe) return baseY + extraY;
    const distEdge = Math.min(tileHalf - Math.abs(px), tileHalf - Math.abs(pz));
    if (distEdge >= 8.0) return baseY + extraY;
    const classGlobalY = sampleHeightY(px, pz, rc) + ROAD_UNIFIED_Y_OFFSET_M;
    let globalPtY = sampleBorderY ? sampleBorderY(px, pz) + ROAD_UNIFIED_Y_OFFSET_M : classGlobalY;
    // Near grade-separated bridges, the 16 m smooth border surface can average overhead
    // deck nodes into the ground road beneath them (pulling underpasses up into the deck).
    if (
      bridgeOverlay &&
      Math.abs(globalPtY - classGlobalY) > 0.25 &&
      bridgeOverlay.hasBridgeEdgeNear(tileCenterX + px, tileCenterZ + pz, 22.0)
    ) {
      globalPtY = classGlobalY;
    }
    if (distEdge <= 2.5) return globalPtY + extraY;
    const bf = (distEdge - 2.5) / 5.5;
    const w = 1 - bf * bf * (3 - 2 * bf);
    return baseY * (1 - w) + globalPtY * w + extraY;
  };
  const evalNodeHybridY = (node: SkylinesNode, px: number, pz: number, extraY = 0): number => {
    if (bridgeLiftedNodeIds.has(node.id)) {
      return evalNodeY(node, px, pz) + extraY;
    }
    let minCls = 3;
    for (let li = 0; li < node.legs.length; li++) {
      if (node.legs[li].roadClass < minCls) minCls = node.legs[li].roadClass;
    }
    return blendWithGlobalBorder(evalNodeY(node, px, pz), px, pz, minCls, extraY);
  };
  const graph = buildSkylinesGraph(renderRoads, tileSizeM, trafficSignals, crossings);
  solveSkylinesNodes(graph, tileSizeM, sampleHeightY, trafficSignals, crossings);

  // When classic bridgeSolver overlay is provided ('hibrido' mode), lift any ground-layer
  // junction sitting at a bridge abutment or along a bridge-lifted approach ramp (cap <= 9 m,
  // matching classic MAX_ABUTMENT_JUNC_LIFT_M) so decks and ramps never dip into ground nodes.
  if (bridgeOverlay) {
    const MAX_ABUTMENT_JUNC_LIFT_M = 9.0;
    for (let ni = 0; ni < graph.nodes.length; ni++) {
      const node = graph.nodes[ni];
      if (node.layerKey !== 0 || node.triIndices.length === 0) continue;
      let bestDelta = 0;
      const wnx = tileCenterX + node.x;
      const wnz = tileCenterZ + node.z;
      // Only consider abutments if at least one leg actually belongs to a solved bridge or
      // its access chain, so unrelated lower roads passing right under an abutment in 2D
      // (e.g. ground highway under a footway bridge near a tile border) are never lifted.
      let nodeConnectsToBridge = false;
      let hasUnrelatedGroundLeg = false;
      for (let li = 0; li < node.legs.length; li++) {
        const leg = node.legs[li];
        const legSeg = graph.segments[leg.segId];
        if (!legSeg) continue;
        const isBridgeOrAccess =
          legSeg.bridge ||
          bridgeOverlay.bridgeGroupByOsmId.has(legSeg.osmId) ||
          bridgeOverlay.accessEdgesByOsmId.has(legSeg.osmId);
        if (isBridgeOrAccess) {
          nodeConnectsToBridge = true;
        } else if (!legSeg.spec.isFootpath) {
          hasUnrelatedGroundLeg = true;
        }
        if (legSeg.bridge) continue;
        const wlx = tileCenterX + leg.cutX;
        const wlz = tileCenterZ + leg.cutZ;
        const accY = bridgeOverlay.sampleAccessY(wlx, wlz, legSeg.osmId, 1.8);
        if (accY !== null) {
          const d = accY - evalNodeY(node, leg.cutX, leg.cutZ);
          if (d > 0.05 && d > bestDelta) bestDelta = d;
        }
      }
      // Never lift a ground intersection carrying an unrelated through-road directly beneath
      // a solved bridge deck (e.g., clustered abutment node in 19_31 under bridge 972130365).
      if (hasUnrelatedGroundLeg && bridgeOverlay.hasBridgeEdgeNear(wnx, wnz, 6.0)) {
        continue;
      }
      if (nodeConnectsToBridge) {
        const abutY = bridgeOverlay.sampleNearestAbutmentY(wnx, wnz, 1.5);
        if (abutY !== null) {
          const d = abutY - evalNodeY(node, node.x, node.z);
          if (d > 0.05 && d <= MAX_ABUTMENT_JUNC_LIFT_M && d > bestDelta) bestDelta = d;
        }
      }
      if (bestDelta > 0.05) {
        node.surfaceY += bestDelta;
        bridgeLiftedNodeIds.add(node.id);
      }
    }
  }

  const roadBuf = makeBuf();
  const footpathBuf = makeBuf();
  const juncBuf = makeBuf();
  const markBuf = makeBuf();
  const swBuf = makeBuf();
  const bridgeBuf = makeBuf();
  const portalBuf = makeBuf();
  const colTris: number[] = [];
  const colMeta: number[] = [];

  const pushCollisionTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    kind: number,
    roadClass: number
  ) => {
    colTris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    colMeta.push((kind & 3) | ((Math.max(0, Math.min(7, roadClass)) & 7) << 2));
  };

  // Build spatial clearance index so sidewalks never intrude into neighboring roadways
  const clearanceIdx = buildRoadClearanceIndex(graph, sampleHeightY);

  // Tunnel portals (same simple visual cue as classic mode)
  if (includeDetails) {
    for (let i = 0; i < renderRoads.length; i++) {
      const r = renderRoads[i];
      if (!r.tunnel || !r.tunnelPortalsDm || r.tunnelPortalsDm.length < 2) continue;
      const halfW = Math.max(3.5, r.widthM * 0.65);
      for (let p = 0; p < r.tunnelPortalsDm.length - 1; p += 2) {
        const px = r.tunnelPortalsDm[p] * 0.1;
        const pz = r.tunnelPortalsDm[p + 1] * 0.1;
        const gy = sampleRawTerrainY(px, pz);
        pushBox(portalBuf, px - halfW, gy - 1.5, pz, 0.9, 6.2, 1.4, 0.52, 0.54, 0.56);
        pushBox(portalBuf, px + halfW, gy - 1.5, pz, 0.9, 6.2, 1.4, 0.52, 0.54, 0.56);
        pushBox(portalBuf, px, gy + 4.1, pz, halfW + 1.0, 1.6, 1.6, 0.45, 0.47, 0.49);
      }
    }
  }

  // ---- Emit Node Polygons, Rounded Sidewalk Corners & Markings ----
  const computedJunctions: ComputedJunction[] = [];
  const computedJuncByNodeId = new Map<number, ComputedJunction>();
  for (let ni = 0; ni < graph.nodes.length; ni++) {
    const node = graph.nodes[ni];
    if (node.layerKey !== 0 || node.triIndices.length === 0) continue;
    const cj = toComputedJunction(node);
    computedJunctions.push(cj);
    computedJuncByNodeId.set(node.id, cj);
    if (!node.ownedByTile) continue;

    const minCls = cj.minRoadClass;
    const tint = minCls <= 1 ? 0.94 : 1.0;

    // 1) Top plain-asphalt node deck sharing exact leg mouth vertices
    for (let t = 0; t < node.triIndices.length; t += 3) {
      const ia = node.triIndices[t];
      const ib = node.triIndices[t + 1];
      const ic = node.triIndices[t + 2];
      const ax = node.polyX[ia], az = node.polyZ[ia], ay = evalNodeHybridY(node, ax, az);
      const bx = node.polyX[ib], bz = node.polyZ[ib], by = evalNodeHybridY(node, bx, bz);
      const cx = node.polyX[ic], cz = node.polyZ[ic], cy = evalNodeHybridY(node, cx, cz);
      if (
        pushUpwardTri(
          juncBuf,
          ax, ay, az, ax * 0.1, az * 0.1,
          bx, by, bz, bx * 0.1, bz * 0.1,
          cx, cy, cz, cx * 0.1, cz * 0.1,
          tint, tint, tint
        )
      ) {
        pushCollisionTri(ax, ay, az, bx, by, bz, cx, cy, cz, 0, minCls);
      }
    }

    // 2) Rounded sidewalk-to-sidewalk corner fillets + vertical curb risers
    if (!node.usedConvexHull) {
      for (let ci = 0; ci < node.corners.length; ci++) {
        const corner = node.corners[ci];
        const li = node.legs[corner.legIndexA];
        const lj = node.legs[corner.legIndexB];
        const swW0 = li.spec.sidewalkWidthM;
        const swW1 = lj.spec.sidewalkWidthM;
        if (Math.min(swW0, swW1) <= 0.15) continue;
        const curbH = Math.max(li.spec.curbHeightM, lj.spec.curbHeightM);
        const pts = corner.ptsX.length;
        const denom = Math.max(1, pts - 1);
        for (let s = 0; s < pts - 1; s++) {
          const t0 = s / denom;
          const t1 = (s + 1) / denom;
          const sw0 = swW0 + (swW1 - swW0) * t0;
          const sw1 = swW0 + (swW1 - swW0) * t1;
          const ix0 = corner.ptsX[s];
          const iz0 = corner.ptsZ[s];
          const ix1 = corner.ptsX[s + 1];
          const iz1 = corner.ptsZ[s + 1];
          const nx0 = corner.outNX[s];
          const nz0 = corner.outNZ[s];
          const nx1 = corner.outNX[s + 1];
          const nz1 = corner.outNZ[s + 1];

          const ox0 = ix0 + nx0 * sw0;
          const oz0 = iz0 + nz0 * sw0;
          const ox1 = ix1 + nx1 * sw1;
          const oz1 = iz1 + nz1 * sw1;

          // Skip corner sidewalk slice if it would intrude into a neighboring roadway/junction
          const mx = 0.5 * (ox0 + ox1);
          const mz = 0.5 * (oz0 + oz1);
          const my = evalNodeY(node, mx, mz) + curbH;
          const hitsRoad =
            pointHitsOtherRoadway(clearanceIdx, ix0, iz0, my, -1, node.id, -1, 0.20) ||
            pointHitsOtherRoadway(clearanceIdx, ix1, iz1, my, -1, node.id, -1, 0.20) ||
            pointHitsOtherRoadway(clearanceIdx, ox0, oz0, my, -1, node.id, -1, 0.20) ||
            pointHitsOtherRoadway(clearanceIdx, ox1, oz1, my, -1, node.id, -1, 0.20) ||
            pointHitsOtherRoadway(
              clearanceIdx,
              0.25 * (ix0 + ix1 + ox0 + ox1),
              0.25 * (iz0 + iz1 + oz0 + oz1),
              my,
              -1,
              node.id,
              -1,
              0.20
            );
          if (hitsRoad) continue;

          // Guard against inverted outer offset on extremely tight concave corners
          const innerLen = Math.hypot(ix1 - ix0, iz1 - iz0);
          const outerVecX = ox1 - ox0;
          const outerVecZ = oz1 - oz0;
          const innerVecX = ix1 - ix0;
          const innerVecZ = iz1 - iz0;
          if (innerLen > 0.05 && outerVecX * innerVecX + outerVecZ * innerVecZ < 0) continue;

          const iy0 = evalNodeHybridY(node, ix0, iz0);
          const iy1 = evalNodeHybridY(node, ix1, iz1);
          const oy0 = evalNodeHybridY(node, ox0, oz0, curbH);
          const oy1 = evalNodeHybridY(node, ox1, oz1, curbH);
          const sy0 = iy0 + curbH;
          const sy1 = iy1 + curbH;

          // Sidewalk top quad (exact inner edge coordinates!)
          if (
            pushUpwardTri(
              swBuf,
              ix0, sy0, iz0, 0, s * 0.25,
              ix1, sy1, iz1, 0, (s + 1) * 0.25,
              ox1, oy1, oz1, 0.5, (s + 1) * 0.25,
              0.88, 0.86, 0.83
            )
          ) {
            pushCollisionTri(ix0, sy0, iz0, ix1, sy1, iz1, ox1, oy1, oz1, 1, minCls);
          }
          if (
            pushUpwardTri(
              swBuf,
              ix0, sy0, iz0, 0, s * 0.25,
              ox1, oy1, oz1, 0.5, (s + 1) * 0.25,
              ox0, oy0, oz0, 0.5, s * 0.25,
              0.88, 0.86, 0.83
            )
          ) {
            pushCollisionTri(ix0, sy0, iz0, ox1, oy1, oz1, ox0, oy0, oz0, 1, minCls);
          }

          // Vertical curb riser (horizontal normal pointing into the roadway)
          const cnx = -0.5 * (nx0 + nx1);
          const cnz = -0.5 * (nz0 + nz1);
          pushWallTri(swBuf, ix0, iy0, iz0, 0, 0, ix1, iy1, iz1, 0, 1, ix1, sy1, iz1, 0.1, 1, cnx, 0, cnz, 0.76, 0.74, 0.71);
          pushWallTri(swBuf, ix0, iy0, iz0, 0, 0, ix1, sy1, iz1, 0.1, 1, ix0, sy0, iz0, 0.1, 0, cnx, 0, cnz, 0.76, 0.74, 0.71);
        }
      }
    }

    // 3) Stop lines & zebra crosswalk markings along node legs
    if (includeDetails) {
      for (let li = 0; li < node.legs.length; li++) {
        const leg = node.legs[li];
        if (!leg.hasStopLine && !leg.hasCrosswalk) continue;
        const dx = leg.dirX;
        const dz = leg.dirZ;
        const rx = rightX(dx, dz);
        const rz = rightZ(dx, dz);
        const hw = Math.max(1.2, leg.widthM * 0.5 - 0.2);

        const emitMarkQuad = (d0: number, d1: number, l0: number, l1: number) => {
          const ax = leg.cutX + dx * d0 + rx * l0;
          const az = leg.cutZ + dz * d0 + rz * l0;
          const bx = leg.cutX + dx * d1 + rx * l0;
          const bz = leg.cutZ + dz * d1 + rz * l0;
          const cx = leg.cutX + dx * d1 + rx * l1;
          const cz = leg.cutZ + dz * d1 + rz * l1;
          const ex = leg.cutX + dx * d0 + rx * l1;
          const ez = leg.cutZ + dz * d0 + rz * l1;
          const ay = evalNodeHybridY(node, ax, az, 0.025);
          const by = evalNodeHybridY(node, bx, bz, 0.025);
          const cy = evalNodeHybridY(node, cx, cz, 0.025);
          const ey = evalNodeHybridY(node, ex, ez, 0.025);
          pushUpwardTri(markBuf, ax, ay, az, 0, 0, bx, by, bz, 0, 1, cx, cy, cz, 1, 1, 0.94, 0.94, 0.92);
          pushUpwardTri(markBuf, ax, ay, az, 0, 0, cx, cy, cz, 1, 1, ex, ey, ez, 1, 0, 0.94, 0.94, 0.92);
        };

        if (leg.hasCrosswalk) {
          const stripeW = 0.45;
          const gap = 0.45;
          const count = Math.max(2, Math.floor((hw * 2) / (stripeW + gap)));
          const startL = -((count - 1) * (stripeW + gap) + stripeW) * 0.5;
          for (let s = 0; s < count; s++) {
            const l0 = startL + s * (stripeW + gap);
            emitMarkQuad(0.45, 2.45, l0, l0 + stripeW);
          }
        }
        if (leg.hasStopLine) {
          emitMarkQuad(2.75, 3.15, -hw, hw);
        }
      }
    }
  }

  // Build quick lookup from (nodeId, segId, atEnd) -> exact SkylinesNodeLeg
  const findLeg = (nodeId: number, segId: number, atEnd: boolean): SkylinesNodeLeg | null => {
    const nd = graph.nodes[nodeId];
    if (!nd || nd.triIndices.length === 0) return null;
    for (let i = 0; i < nd.legs.length; i++) {
      const l = nd.legs[i];
      if (l.segId === segId && l.atEnd === atEnd) return l;
    }
    return null;
  };

  // ---- Precompute Station Arrays for Every Non-Internal Segment ----
  interface PreparedSegment {
    seg: SkylinesSegment;
    legA: SkylinesNodeLeg | null;
    legB: SkylinesNodeLeg | null;
    nodeA: SkylinesNode;
    nodeB: SkylinesNode;
    sStart: number;
    sEnd: number;
    apronA: number;
    apronB: number;
    stationCount: number;
    stX: Float64Array;
    stZ: Float64Array;
    stTx: Float64Array;
    stTz: Float64Array;
    stY: Float64Array;
    stS: Float64Array;
    stBridgeControlled: Uint8Array;
    maxLeftOffM: Float32Array;
    maxRightOffM: Float32Array;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }

  const prepared: PreparedSegment[] = [];
  for (let si = 0; si < graph.segments.length; si++) {
    const seg = graph.segments[si];
    if (seg.internal) continue;
    const total = seg.curve.totalLenM;
    const sStart = seg.trimStartM;
    const sEnd = total - seg.trimEndM;
    const spanLen = sEnd - sStart;
    if (spanLen < 0.04) continue;

    const legA = findLeg(seg.nodeA, seg.id, false);
    const legB = findLeg(seg.nodeB, seg.id, true);
    const nodeA = graph.nodes[seg.nodeA];
    const nodeB = graph.nodes[seg.nodeB];

    // Cross-section stations along the trimmed Bézier segment, with short locked
    // apron stations right past each junction mouth so the roadway meets the node plane flush.
    const stepTarget = seg.spec.isFootpath ? 4.0 : 3.0;
    const apronA = legA && !seg.bridge && !seg.spec.isFootpath ? Math.min(0.55, spanLen * 0.25) : 0;
    const apronB = legB && !seg.bridge && !seg.spec.isFootpath ? Math.min(0.55, spanLen * 0.25) : 0;
    const stationS: number[] = [];
    stationS.push(sStart);
    if (apronA > 0.02) stationS.push(sStart + apronA);
    const midStart = sStart + apronA;
    const midEnd = sEnd - apronB;
    const midLen = Math.max(0, midEnd - midStart);
    if (midLen > 0.02) {
      const midSteps = Math.max(1, Math.min(60, Math.ceil(midLen / stepTarget)));
      for (let m = 1; m < midSteps; m++) {
        stationS.push(midStart + (midLen * m) / midSteps);
      }
    }
    if (apronB > 0.02 && midEnd > sStart + apronA + 0.02) stationS.push(midEnd);
    stationS.push(sEnd);
    const stationCount = stationS.length;

    const stX = new Float64Array(stationCount);
    const stZ = new Float64Array(stationCount);
    const stTx = new Float64Array(stationCount);
    const stTz = new Float64Array(stationCount);
    const stY = new Float64Array(stationCount);
    const stS = new Float64Array(stationCount);
    const stBridgeControlled = new Uint8Array(stationCount);
    const halfW = seg.widthM * 0.5;
    const maxLeftOffM = new Float32Array(stationCount);
    const maxRightOffM = new Float32Array(stationCount);
    maxLeftOffM.fill(halfW);
    maxRightOffM.fill(halfW);

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    const blendLen = Math.min(14.0, Math.max(0.5, midLen * 0.45));
    for (let k = 0; k < stationCount; k++) {
      const s = stationS[k];
      const ev = evalCurveAtS(seg.curve, s);
      stX[k] = ev.x;
      stZ[k] = ev.z;
      stTx[k] = ev.tx;
      stTz[k] = ev.tz;
      stS[k] = s;
      if (ev.x < minX) minX = ev.x;
      if (ev.x > maxX) maxX = ev.x;
      if (ev.z < minZ) minZ = ev.z;
      if (ev.z > maxZ) maxZ = ev.z;

      let y: number;
      if (seg.bridge) {
        if (bridgeOverlay) {
          const solvedY = bridgeOverlay.sampleBridgeY(tileCenterX + ev.x, tileCenterZ + ev.z, seg.osmId);
          if (solvedY !== null) {
            y = solvedY;
            stBridgeControlled[k] = 1;
          } else {
            y = sampleHeightY(ev.x, ev.z, seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
            stBridgeControlled[k] = 1;
          }
        } else {
          y = globalBorderSafe
            ? sampleHeightY(ev.x, ev.z, seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M
            : sampleBridgeHeightY(seg, s, sampleHeightY);
        }
      } else if (seg.spec.isFootpath) {
        y = sampleRawTerrainY(ev.x, ev.z) + PEDESTRIAN_Y_OFFSET_M;
      } else {
        const dA = s - sStart;
        const dB = sEnd - s;
        // In hybrid global-height mode, fade interior junction plane blends to 0 near tile borders
        // so an adjacent tile that cannot see the interior junction matches identically at the seam.
        let borderPlaneFade = 1.0;
        if (globalBorderSafe) {
          const distEdge = Math.min(tileHalf - Math.abs(ev.x), tileHalf - Math.abs(ev.z));
          if (distEdge <= 1.5) {
            borderPlaneFade = 0.0;
          } else if (distEdge < 12.0) {
            const bf = (distEdge - 1.5) / 10.5;
            borderPlaneFade = bf * bf * (3 - 2 * bf);
          }
        }
        if (legA && apronA > 0 && dA <= apronA + 1e-4) {
          y = evalNodeY(nodeA, ev.x, ev.z);
          if (bridgeLiftedNodeIds.has(nodeA.id)) stBridgeControlled[k] = 1;
        } else if (legB && apronB > 0 && dB <= apronB + 1e-4) {
          y = evalNodeY(nodeB, ev.x, ev.z);
          if (bridgeLiftedNodeIds.has(nodeB.id)) stBridgeControlled[k] = 1;
        } else {
          const baseH = sampleHeightY(ev.x, ev.z, seg.roadClass) + ROAD_UNIFIED_Y_OFFSET_M;
          y = baseH;
          if (bridgeOverlay) {
            const wx = tileCenterX + ev.x;
            const wz = tileCenterZ + ev.z;
            const accY = bridgeOverlay.sampleAccessY(wx, wz, seg.osmId, 1.8);
            if (accY !== null && accY > y + 0.005) {
              y = accY;
              stBridgeControlled[k] = 1;
            }
            const drop = bridgeOverlay.sampleUnderpassDropM(wx, wz, seg.osmId);
            if (drop > 0.005) {
              y -= drop;
              stBridgeControlled[k] = 1;
            }
          }
          const bA = dA - apronA;
          const bB = dB - apronB;
          if (legA && bA < blendLen && blendLen > 0.1) {
            const u = Math.max(0, Math.min(1, bA / blendLen));
            const w = (1 - u * u * (3 - 2 * u)) * (bridgeLiftedNodeIds.has(nodeA.id) ? 1.0 : borderPlaneFade);
            const planeYA = evalNodeY(nodeA, ev.x, ev.z);
            y = y * (1 - w) + planeYA * w;
            if (bridgeLiftedNodeIds.has(nodeA.id) && w > 0.01) stBridgeControlled[k] = 1;
          }
          if (legB && bB < blendLen && blendLen > 0.1) {
            const u = Math.max(0, Math.min(1, bB / blendLen));
            const w = (1 - u * u * (3 - 2 * u)) * (bridgeLiftedNodeIds.has(nodeB.id) ? 1.0 : borderPlaneFade);
            const planeYB = evalNodeY(nodeB, ev.x, ev.z);
            y = y * (1 - w) + planeYB * w;
            if (bridgeLiftedNodeIds.has(nodeB.id) && w > 0.01) stBridgeControlled[k] = 1;
          }
        }
      }
      stY[k] = y;
    }

    // Exact seam locking at non-junction bridge abutments (I8 <= 1 cm vertical, <= 2 cm horiz gap).
    // Restricted to segments actually in a solved bridge group or its access chain so unrelated
    // ground roads passing near a footway bridge abutment in 2D are never pulled up into the deck.
    if (
      bridgeOverlay &&
      !seg.bridge &&
      !seg.spec.isFootpath &&
      (bridgeOverlay.bridgeGroupByOsmId.has(seg.osmId) ||
        bridgeOverlay.accessEdgesByOsmId.has(seg.osmId))
    ) {
      if (!legA) {
        const abutA = bridgeOverlay.sampleNearestAbutmentY(tileCenterX + stX[0], tileCenterZ + stZ[0], 1.5);
        if (abutA !== null) {
          const dy = abutA - stY[0];
          stY[0] = abutA;
          stBridgeControlled[0] = 1;
          if (Math.abs(dy) > 0.05 && stationCount > 2) {
            for (let k = 1; k < stationCount - 1; k++) {
              const dist = stS[k] - sStart;
              if (dy > 0) {
                const floorY = abutA - dist * 0.12;
                if (stY[k] < floorY) {
                  stY[k] = floorY;
                  stBridgeControlled[k] = 1;
                } else {
                  break;
                }
              }
            }
          }
        }
      }
      const last = stationCount - 1;
      if (!legB) {
        const abutB = bridgeOverlay.sampleNearestAbutmentY(tileCenterX + stX[last], tileCenterZ + stZ[last], 1.5);
        if (abutB !== null) {
          const dy = abutB - stY[last];
          stY[last] = abutB;
          stBridgeControlled[last] = 1;
          if (Math.abs(dy) > 0.05 && stationCount > 2) {
            for (let k = last - 1; k > 0; k--) {
              const dist = sEnd - stS[k];
              if (dy > 0) {
                const floorY = abutB - dist * 0.12;
                if (stY[k] < floorY) {
                  stY[k] = floorY;
                  stBridgeControlled[k] = 1;
                } else {
                  break;
                }
              }
            }
          }
        }
      }
    }

    prepared.push({
      seg,
      legA,
      legB,
      nodeA,
      nodeB,
      sStart,
      sEnd,
      apronA,
      apronB,
      stationCount,
      stX,
      stZ,
      stTx,
      stTz,
      stY,
      stS,
      stBridgeControlled,
      maxLeftOffM,
      maxRightOffM,
      minX,
      maxX,
      minZ,
      maxZ,
    });
  }

  // ---- Optional same-layer carriageway overlap trimming ('hibrido' I4) ----
  // Trims facing lateral edges of parallel / low-angle converging vehicular carriageways
  // (both ground roads and twin bridges) to their proportional shared boundary plane.
  if (doTrimOverlaps && prepared.length >= 2) {
    const minDot = 0.50;
    const minHalfM = 0.15;
    const trimOneWay = (pi: PreparedSegment, pj: PreparedSegment, sharesNode: boolean) => {
      const hi = pi.seg.widthM * 0.5;
      const hj = pj.seg.widthM * 0.5;
      const ratio = hi / Math.max(0.5, hi + hj);
      const last = pi.stationCount - 1;
      const sharedNodeId = sharesNode
        ? pi.seg.nodeA === pj.seg.nodeA || pi.seg.nodeA === pj.seg.nodeB
          ? pi.seg.nodeA
          : pi.seg.nodeB
        : -1;
      const sharedX =
        sharedNodeId >= 0 ? (pi.seg.nodeA === sharedNodeId ? pi.nodeA.x : pi.nodeB.x) : 0;
      const sharedZ =
        sharedNodeId >= 0 ? (pi.seg.nodeA === sharedNodeId ? pi.nodeA.z : pi.nodeB.z) : 0;
      for (let k = 0; k < pi.stationCount; k++) {
        // Keep exact locked junction mouth widths untouched
        if ((k === 0 && pi.legA) || (k === last && pi.legB)) continue;
        const px = pi.stX[k];
        const pz = pi.stZ[k];
        // Leave immediate mouth around shared node untouched (handled by junction polygon)
        if (sharedNodeId >= 0 && Math.hypot(px - sharedX, pz - sharedZ) < 2.0) continue;
        const py = pi.stY[k];
        const tx = pi.stTx[k];
        const tz = pi.stTz[k];
        const rx = rightX(tx, tz);
        const rz = rightZ(tx, tz);

        for (let s = 0; s < pj.stationCount - 1; s++) {
          const ax = pj.stX[s];
          const az = pj.stZ[s];
          const bx = pj.stX[s + 1];
          const bz = pj.stZ[s + 1];
          const vx = bx - ax;
          const vz = bz - az;
          const olen = Math.hypot(vx, vz);
          if (olen < 0.05) continue;
          const odx = vx / olen;
          const odz = vz / olen;
          if (Math.abs(tx * odx + tz * odz) < minDot) continue;
          const t = ((px - ax) * odx + (pz - az) * odz) / olen;
          if (t < -0.05 || t > 1.05) continue;
          const tc = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax + vx * tc;
          const qz = az + vz * tc;
          const qy = pj.stY[s] + (pj.stY[s + 1] - pj.stY[s]) * tc;
          if (Math.abs(py - qy) >= 1.55) continue;
          const dx = qx - px;
          const dz = qz - pz;
          const dist = Math.hypot(dx, dz);
          if (dist >= hi + hj) continue;
          // Project onto right vector of pi (left = negative offset, right = positive offset)
          const lat = dx * rx + dz * rz;
          if (Math.abs(lat) < 0.08) continue;
          const allowed = Math.max(minHalfM, dist * ratio);
          if (lat > 0) {
            if (allowed < pi.maxRightOffM[k]) pi.maxRightOffM[k] = allowed;
          } else {
            if (allowed < pi.maxLeftOffM[k]) pi.maxLeftOffM[k] = allowed;
          }
        }
      }
    };

    for (let i = 0; i < prepared.length; i++) {
      const pi = prepared[i];
      if (pi.seg.spec.isFootpath || pi.seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const hi = pi.seg.widthM * 0.5;
      for (let j = i + 1; j < prepared.length; j++) {
        const pj = prepared[j];
        if (pj.seg.spec.isFootpath || pj.seg.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        if (pi.seg.bridge !== pj.seg.bridge) continue;
        if (pi.seg.osmId === pj.seg.osmId) continue;
        const sharesNode =
          pi.seg.nodeA === pj.seg.nodeA ||
          pi.seg.nodeA === pj.seg.nodeB ||
          pi.seg.nodeB === pj.seg.nodeA ||
          pi.seg.nodeB === pj.seg.nodeB;
        const pad = hi + pj.seg.widthM * 0.5 + 0.5;
        if (
          pi.maxX + pad < pj.minX ||
          pi.minX - pad > pj.maxX ||
          pi.maxZ + pad < pj.minZ ||
          pi.minZ - pad > pj.maxZ
        ) {
          continue;
        }
        trimOneWay(pi, pj, sharesNode);
        trimOneWay(pj, pi, sharesNode);
      }
    }
  }

  // ---- Extrude Unified Cross-Section Profiles Along Every Prepared Segment ----
  const exportedProfiles: ConformedRoadProfile[] = [];
  const exportedBindings: ProfileEndpointBinding[] = [];

  for (let piIdx = 0; piIdx < prepared.length; piIdx++) {
    const prep = prepared[piIdx];
    const {
      seg,
      legA,
      legB,
      nodeA,
      nodeB,
      sStart,
      sEnd,
      apronA,
      apronB,
      stationCount,
      stX,
      stZ,
      stTx,
      stTz,
      stY,
      stS,
      stBridgeControlled,
      maxLeftOffM,
      maxRightOffM,
    } = prep;

    // Check left/right sidewalk slice definitions once for the segment
    const hw = seg.widthM * 0.5;
    const isBridge = seg.bridge;
    const isFootpath = seg.spec.isFootpath;

    const effectiveSwW = doTrimOverlaps && isBridge ? 0.0 : seg.spec.sidewalkWidthM;

    // Precompute sidewalk skip flags per span so exported profiles (for classic
    // retaining walls) match the exact rendered outer edge of every road/sidewalk.
    const skipLeftSwBySpan = new Uint8Array(Math.max(0, stationCount - 1));
    const skipRightSwBySpan = new Uint8Array(Math.max(0, stationCount - 1));
    for (let k = 0; k < stationCount - 1; k++) {
      const trimmedLeftHere =
        doTrimOverlaps && (maxLeftOffM[k] < hw - 0.05 || maxLeftOffM[k + 1] < hw - 0.05);
      const trimmedRightHere =
        doTrimOverlaps && (maxRightOffM[k] < hw - 0.05 || maxRightOffM[k + 1] < hw - 0.05);
      let sL = trimmedLeftHere || effectiveSwW <= 0.15;
      let sR = trimmedRightHere || effectiveSwW <= 0.15;
      if (!isBridge && !isFootpath && effectiveSwW > 0.15) {
        const x0 = stX[k], z0 = stZ[k], y0 = stY[k];
        const x1 = stX[k + 1], z1 = stZ[k + 1], y1 = stY[k + 1];
        const rx0 = rightX(stTx[k], stTz[k]), rz0 = rightZ(stTx[k], stTz[k]);
        const rx1 = rightX(stTx[k + 1], stTz[k + 1]), rz1 = rightZ(stTx[k + 1], stTz[k + 1]);
        const testSide = (sideSign: number): boolean => {
          const inLat = sideSign * (hw + 0.05);
          const midLat = sideSign * (hw + effectiveSwW * 0.5);
          const outLat = sideSign * (hw + effectiveSwW);
          const p0iX = x0 + rx0 * inLat, p0iZ = z0 + rz0 * inLat;
          const p1iX = x1 + rx1 * inLat, p1iZ = z1 + rz1 * inLat;
          const p0mX = x0 + rx0 * midLat, p0mZ = z0 + rz0 * midLat;
          const p1mX = x1 + rx1 * midLat, p1mZ = z1 + rz1 * midLat;
          const p0oX = x0 + rx0 * outLat, p0oZ = z0 + rz0 * outLat;
          const p1oX = x1 + rx1 * outLat, p1oZ = z1 + rz1 * outLat;
          const my = 0.5 * (y0 + y1) + seg.spec.curbHeightM;
          return (
            pointHitsOtherRoadway(clearanceIdx, p0iX, p0iZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, p1iX, p1iZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, p0mX, p0mZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, p1mX, p1mZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, p0oX, p0oZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, p1oX, p1oZ, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(
              clearanceIdx,
              0.5 * (p0mX + p1mX),
              0.5 * (p0mZ + p1mZ),
              my,
              seg.id,
              seg.nodeA,
              seg.nodeB,
              0.18
            )
          );
        };
        if (!sL) sL = testSide(-1);
        if (!sR) sR = testSide(1);
      }
      skipLeftSwBySpan[k] = sL ? 1 : 0;
      skipRightSwBySpan[k] = sR ? 1 : 0;
    }

    // Export matching ConformedRoadProfile for classic terrain/wall modules ('hibrido' Stage 4)
    if (doExportProfiles && stationCount >= 2) {
      const xs = new Float32Array(stationCount);
      const zs = new Float32Array(stationCount);
      const ys = new Float32Array(stationCount);
      const leftYs = new Float32Array(stationCount);
      const rightYs = new Float32Array(stationCount);
      const perpX = new Float32Array(stationCount);
      const perpZ = new Float32Array(stationCount);
      const lOffX = new Float32Array(stationCount);
      const lOffZ = new Float32Array(stationCount);
      const rOffX = new Float32Array(stationCount);
      const rOffZ = new Float32Array(stationCount);
      const dists = new Float32Array(stationCount);
      const nxs = new Float32Array(stationCount);
      const nys = new Float32Array(stationCount);
      const nzs = new Float32Array(stationCount);
      // Classic extractRetainingWallPolylines adds +2.0 m for roadClass 1..3 and +0 otherwise.
      // Subtract classicOutPad and add the exact emitted sidewalk width so walls always sit
      // flush on the true rendered outer edge (0 m drift on trimmed roads, class 0, and class 3).
      const classicOutPad = !isBridge && !isFootpath && seg.roadClass >= 1 && seg.roadClass <= 3 ? 2.0 : 0.0;
      for (let k = 0; k < stationCount; k++) {
        const rx = rightX(stTx[k], stTz[k]);
        const rz = rightZ(stTx[k], stTz[k]);
        // Classic convention: perp points LEFT (leftX = -rx, rightX = +rx)
        const pxL = -rx;
        const pzL = -rz;
        const leftSwHere =
          !isBridge &&
          !isFootpath &&
          ((k > 0 && skipLeftSwBySpan[k - 1] === 0) ||
            (k < stationCount - 1 && skipLeftSwBySpan[k] === 0));
        const rightSwHere =
          !isBridge &&
          !isFootpath &&
          ((k > 0 && skipRightSwBySpan[k - 1] === 0) ||
            (k < stationCount - 1 && skipRightSwBySpan[k] === 0));
        const lMag = maxLeftOffM[k] + (leftSwHere ? effectiveSwW : 0) - classicOutPad;
        const rMag = maxRightOffM[k] + (rightSwHere ? effectiveSwW : 0) - classicOutPad;
        const cx = stX[k];
        const cz = stZ[k];
        const cy = stY[k];
        xs[k] = cx;
        zs[k] = cz;
        ys[k] = cy;
        let ly = cy;
        let ry = cy;
        if (!isFootpath && !stBridgeControlled[k] && globalBorderSafe) {
          ly = blendWithGlobalBorder(cy, cx + pxL * maxLeftOffM[k], cz + pzL * maxLeftOffM[k], seg.roadClass, 0);
          ry = blendWithGlobalBorder(cy, cx + rx * maxRightOffM[k], cz + rz * maxRightOffM[k], seg.roadClass, 0);
        }
        leftYs[k] = ly;
        rightYs[k] = ry;
        perpX[k] = pxL;
        perpZ[k] = pzL;
        lOffX[k] = pxL * lMag;
        lOffZ[k] = pzL * lMag;
        rOffX[k] = rx * rMag;
        rOffZ[k] = rz * rMag;
        dists[k] = stS[k] - sStart;
      }
      for (let k = 0; k < stationCount; k++) {
        const i0 = k > 0 ? k - 1 : k;
        const i1 = k < stationCount - 1 ? k + 1 : k;
        const fx = xs[i1] - xs[i0];
        const fy = ys[i1] - ys[i0];
        const fz = zs[i1] - zs[i0];
        const rdx = rOffX[k] - lOffX[k];
        const rdy = rightYs[k] - leftYs[k];
        const rdz = rOffZ[k] - lOffZ[k];
        let nx = fy * rdz - fz * rdy;
        let ny = fz * rdx - fx * rdz;
        let nz = fx * rdy - fy * rdx;
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-5) {
          nxs[k] = nx / len;
          nys[k] = ny / len;
          nzs[k] = nz / len;
        } else {
          nxs[k] = 0;
          nys[k] = 1;
          nzs[k] = 0;
        }
      }
      const startJunc = legA ? computedJuncByNodeId.get(nodeA.id) ?? null : null;
      const endJunc = legB ? computedJuncByNodeId.get(nodeB.id) ?? null : null;
      const findComputedLeg = (j: ComputedJunction | null, segId: number): ComputedJunction['legs'][number] | null => {
        if (!j) return null;
        for (let li = 0; li < j.legs.length; li++) {
          if (j.legs[li].toNode === segId) return j.legs[li];
        }
        return null;
      };
      exportedProfiles.push({
        road: {
          osmId: seg.osmId,
          ptsDm: [],
          widthM: seg.widthM,
          roadClass: seg.roadClass,
          layer: seg.layerKey,
          bridge: seg.bridge,
          tunnel: seg.tunnel,
          oneway: seg.oneway,
          name: seg.name,
        },
        count: stationCount,
        xs,
        zs,
        ys,
        leftYs,
        rightYs,
        perpX,
        perpZ,
        lOffX,
        lOffZ,
        rOffX,
        rOffZ,
        nxs,
        nys,
        nzs,
        dists,
        halfW: hw,
        isBridge,
        yOff: isFootpath ? PEDESTRIAN_Y_OFFSET_M : ROAD_UNIFIED_Y_OFFSET_M,
      });
      exportedBindings.push({
        startJunction: startJunc,
        startLeg: findComputedLeg(startJunc, seg.id),
        endJunction: endJunc,
        endLeg: findComputedLeg(endJunc, seg.id),
      });
    }

    const slices = buildCrossSectionSlices(
      seg.spec,
      seg.widthM,
      seg.oneway,
      effectiveSwW,
      effectiveSwW
    );

    // Extrude cross-section station-by-station as ONE unified piece
    for (let k = 0; k < stationCount - 1; k++) {
      const x0 = stX[k], z0 = stZ[k], y0 = stY[k];
      const x1 = stX[k + 1], z1 = stZ[k + 1], y1 = stY[k + 1];
      const rx0 = rightX(stTx[k], stTz[k]), rz0 = rightZ(stTx[k], stTz[k]);
      const rx1 = rightX(stTx[k + 1], stTz[k + 1]), rz1 = rightZ(stTx[k + 1], stTz[k + 1]);
      const v0 = stS[k] * 0.1;
      const v1 = stS[k + 1] * 0.1;

      const atStartLock = apronA > 0 && legA !== null && stS[k] - sStart <= apronA + 1e-4;
      const atEndLock = apronB > 0 && legB !== null && sEnd - stS[k + 1] <= apronB + 1e-4;

      // Helper computes EXACT vertex coords at station (stationIdx, slice)
      // Locking endpoints and the short apron to legA/legB guarantees exact shared vertices & plane flushness (I5 = 0!)
      const evalSlicePt = (
        isEnd: boolean,
        slice: ProfileSlice
      ): { x: number; y: number; z: number } => {
        const cx = isEnd ? x1 : x0;
        const cz = isEnd ? z1 : z0;
        const cy = isEnd ? y1 : y0;
        const rx = isEnd ? rx1 : rx0;
        const rz = isEnd ? rz1 : rz0;
        const idx = isEnd ? k + 1 : k;
        let latOff = slice.offsetM;
        if (doTrimOverlaps && !isFootpath) {
          if (slice.offsetM < -hw - 0.01) {
            if (maxLeftOffM[idx] < hw - 0.05 && latOff < -maxLeftOffM[idx]) latOff = -maxLeftOffM[idx];
          } else if (slice.offsetM > hw + 0.01) {
            if (maxRightOffM[idx] < hw - 0.05 && latOff > maxRightOffM[idx]) latOff = maxRightOffM[idx];
          } else {
            if (latOff < -maxLeftOffM[idx]) latOff = -maxLeftOffM[idx];
            else if (latOff > maxRightOffM[idx]) latOff = maxRightOffM[idx];
          }
        }
        const px = cx + rx * latOff;
        const pz = cz + rz * latOff;
        let py = cy + slice.yM;

        if (atStartLock && legA && (!isEnd || stS[k + 1] - sStart <= apronA + 1e-4)) {
          py = evalNodeHybridY(nodeA, px, pz, slice.yM);
        } else if (atEndLock && legB && (isEnd || sEnd - stS[k] <= apronB + 1e-4)) {
          py = evalNodeHybridY(nodeB, px, pz, slice.yM);
        } else if (globalBorderSafe && !isFootpath && !stBridgeControlled[idx]) {
          py = blendWithGlobalBorder(cy, px, pz, seg.roadClass, slice.yM);
        }
        return { x: px, y: py, z: pz };
      };

      const skipLeftSw = skipLeftSwBySpan[k] === 1;
      const skipRightSw = skipRightSwBySpan[k] === 1;

      // Emit each transverse slice strip
      for (let m = 1; m < slices.length; m++) {
        const sPrev = slices[m - 1];
        const sCurr = slices[m];
        if (sCurr.role === 'none') continue;

        const isLeftSw = sCurr.offsetM < -hw + 0.01 && sPrev.offsetM < -hw + 0.01 && sCurr.role === 'sidewalk';
        const isRightSw = sCurr.offsetM > hw - 0.01 && sPrev.offsetM > hw - 0.01 && sCurr.role === 'sidewalk';
        if ((isLeftSw && skipLeftSw) || (isRightSw && skipRightSw)) continue;
        if (
          doTrimOverlaps &&
          sCurr.role === 'curb_riser' &&
          ((sCurr.offsetM < 0 && skipLeftSw) || (sCurr.offsetM > 0 && skipRightSw))
        ) {
          continue;
        }
        if (
          doTrimOverlaps &&
          (sCurr.role === 'roadway' || sCurr.role === 'median' || sCurr.role === 'median_curb')
        ) {
          // Skip slices completely collapsed by overlap trimming
          const collapsed0 =
            Math.max(-maxLeftOffM[k], Math.min(maxRightOffM[k], sCurr.offsetM)) -
            Math.max(-maxLeftOffM[k], Math.min(maxRightOffM[k], sPrev.offsetM));
          const collapsed1 =
            Math.max(-maxLeftOffM[k + 1], Math.min(maxRightOffM[k + 1], sCurr.offsetM)) -
            Math.max(-maxLeftOffM[k + 1], Math.min(maxRightOffM[k + 1], sPrev.offsetM));
          if (Math.abs(collapsed0) < 0.01 && Math.abs(collapsed1) < 0.01) continue;
        }
        if (!isBridge && sCurr.role === 'median') {
          const midOff = 0.5 * (sPrev.offsetM + sCurr.offsetM);
          const m0x = x0 + rx0 * midOff, m0z = z0 + rz0 * midOff;
          const m1x = x1 + rx1 * midOff, m1z = z1 + rz1 * midOff;
          const my = 0.5 * (y0 + y1) + sCurr.yM;
          if (
            pointHitsOtherRoadway(clearanceIdx, m0x, m0z, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, m1x, m1z, my, seg.id, seg.nodeA, seg.nodeB, 0.18) ||
            pointHitsOtherRoadway(clearanceIdx, 0.5 * (m0x + m1x), 0.5 * (m0z + m1z), my, seg.id, seg.nodeA, seg.nodeB, 0.18)
          ) {
            continue;
          }
        }

        const a0 = evalSlicePt(false, sPrev);
        const a1 = evalSlicePt(true, sPrev);
        const b0 = evalSlicePt(false, sCurr);
        const b1 = evalSlicePt(true, sCurr);

        const colR = sCurr.color ? sCurr.color[0] : sCurr.tint;
        const colG = sCurr.color ? sCurr.color[1] : sCurr.tint;
        const colB = sCurr.color ? sCurr.color[2] : sCurr.tint;

        if (sCurr.role === 'curb_riser' || sCurr.role === 'median_curb') {
          const target = isBridge ? bridgeBuf : swBuf;
          // Outward horizontal normal perpendicular to segment centerline
          const sign = sCurr.offsetM < 0 ? 1 : -1; // curb riser faces toward center of road
          const nx = 0.5 * (rx0 + rx1) * sign;
          const nz = 0.5 * (rz0 + rz1) * sign;
          pushWallTri(target, a0.x, a0.y, a0.z, sPrev.u, v0, a1.x, a1.y, a1.z, sPrev.u, v1, b1.x, b1.y, b1.z, sCurr.u, v1, nx, 0, nz, colR, colG, colB);
          pushWallTri(target, a0.x, a0.y, a0.z, sPrev.u, v0, b1.x, b1.y, b1.z, sCurr.u, v1, b0.x, b0.y, b0.z, sCurr.u, v0, nx, 0, nz, colR, colG, colB);
          continue;
        }

        // Prevent inverted quads on ultra-sharp bends where offset > radius of curvature
        const innerLen = Math.hypot(a1.x - a0.x, a1.z - a0.z);
        const outerDot = (b1.x - b0.x) * (a1.x - a0.x) + (b1.z - b0.z) * (a1.z - a0.z);
        if (innerLen > 0.05 && outerDot < 0) continue;

        let targetBuf: LayerBuf;
        let colKind = 0; // asphalt
        if (isBridge) {
          targetBuf = bridgeBuf;
          colKind = 2; // bridge
        } else if (isFootpath) {
          targetBuf = footpathBuf;
          colKind = 1; // walkable
        } else if (sCurr.role === 'sidewalk' || sCurr.role === 'median') {
          targetBuf = swBuf;
          colKind = 1; // sidewalk
        } else {
          targetBuf = roadBuf;
          colKind = 0; // asphalt
        }

        if (
          pushUpwardTri(
            targetBuf,
            a0.x, a0.y, a0.z, sPrev.u, v0,
            a1.x, a1.y, a1.z, sPrev.u, v1,
            b1.x, b1.y, b1.z, sCurr.u, v1,
            colR, colG, colB
          )
        ) {
          pushCollisionTri(a0.x, a0.y, a0.z, a1.x, a1.y, a1.z, b1.x, b1.y, b1.z, colKind, seg.roadClass);
        }
        if (
          pushUpwardTri(
            targetBuf,
            a0.x, a0.y, a0.z, sPrev.u, v0,
            b1.x, b1.y, b1.z, sCurr.u, v1,
            b0.x, b0.y, b0.z, sCurr.u, v0,
            colR, colG, colB
          )
        ) {
          pushCollisionTri(a0.x, a0.y, a0.z, b1.x, b1.y, b1.z, b0.x, b0.y, b0.z, colKind, seg.roadClass);
        }
      }

      // Bridge underside soffit and parapet railings (part of the unified bridge deck piece!)
      if (isBridge) {
        const lHalf0 = maxLeftOffM[k] + (skipLeftSw ? 0 : seg.spec.sidewalkWidthM);
        const lHalf1 = maxLeftOffM[k + 1] + (skipLeftSw ? 0 : seg.spec.sidewalkWidthM);
        const rHalf0 = maxRightOffM[k] + (skipRightSw ? 0 : seg.spec.sidewalkWidthM);
        const rHalf1 = maxRightOffM[k + 1] + (skipRightSw ? 0 : seg.spec.sidewalkWidthM);
        const thick = seg.spec.deckThicknessM;
        const railH = seg.spec.parapetHeightM;

        const l0x = x0 - rx0 * lHalf0, l0z = z0 - rz0 * lHalf0;
        const l1x = x1 - rx1 * lHalf1, l1z = z1 - rz1 * lHalf1;
        const r0x = x0 + rx0 * rHalf0, r0z = z0 + rz0 * rHalf0;
        const r1x = x1 + rx1 * rHalf1, r1z = z1 + rz1 * rHalf1;

        // Soffit (facing downward -Y, intentionally allowed on bundle.bridges in I14)
        pushWallTri(bridgeBuf, r0x, y0 - thick, r0z, 0, v0, r1x, y1 - thick, r1z, 0, v1, l1x, y1 - thick, l1z, 1, v1, 0, -1, 0, 0.56, 0.58, 0.60);
        pushWallTri(bridgeBuf, r0x, y0 - thick, r0z, 0, v0, l1x, y1 - thick, l1z, 1, v1, l0x, y0 - thick, l0z, 1, v0, 0, -1, 0, 0.56, 0.58, 0.60);

        // Left parapet
        const lnx = -0.5 * (rx0 + rx1), lnz = -0.5 * (rz0 + rz1);
        pushWallTri(bridgeBuf, l0x, y0 - thick, l0z, 0, 0, l0x, y0 + railH, l0z, 0, 1, l1x, y1 + railH, l1z, 1, 1, lnx, 0, lnz, 0.68, 0.69, 0.70);
        pushWallTri(bridgeBuf, l0x, y0 - thick, l0z, 0, 0, l1x, y1 + railH, l1z, 1, 1, l1x, y1 - thick, l1z, 1, 0, lnx, 0, lnz, 0.68, 0.69, 0.70);

        // Right parapet
        const rnx = 0.5 * (rx0 + rx1), rnz = 0.5 * (rz0 + rz1);
        pushWallTri(bridgeBuf, r1x, y1 - thick, r1z, 0, 0, r1x, y1 + railH, r1z, 0, 1, r0x, y0 + railH, r0z, 1, 1, rnx, 0, rnz, 0.68, 0.69, 0.70);
        pushWallTri(bridgeBuf, r1x, y1 - thick, r1z, 0, 0, r0x, y0 + railH, r0z, 1, 1, r0x, y0 - thick, r0z, 1, 0, rnx, 0, rnz, 0.68, 0.69, 0.70);
      }
    }
  }

  return {
    roads: finalizeBuf(roadBuf),
    footpaths: finalizeBuf(footpathBuf),
    intersections: finalizeBuf(juncBuf),
    roadMarkings: finalizeBuf(markBuf),
    sidewalks: finalizeBuf(swBuf),
    bridges: finalizeBuf(bridgeBuf),
    tunnelPortals: finalizeBuf(portalBuf),
    junctions: computedJunctions,
    junctionDebug: buildJunctionDebug(computedJunctions),
    collisionTris: new Float32Array(colTris),
    collisionMeta: new Uint8Array(colMeta),
    collisionTriCount: colMeta.length,
    ...(doExportProfiles ? { profiles: exportedProfiles, bindings: exportedBindings } : {}),
    stats: {
      nodeCount: graph.nodes.length,
      segmentCount: graph.segments.length,
      clusteredNodeCount: graph.clusteredNodeCount,
      splitCrossingCount: graph.splitCrossingCount,
      snappedFreeEndCount: graph.snappedFreeEndCount,
    },
  };
}
