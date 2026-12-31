import type { BridgeGroupInfo } from './bridgeSolver';
import type { LabWorldPoint } from './roadEdits';
import {
  LAB_SAME_LEVEL_CLEARANCE_M,
  closestPointOnSegmentXZ,
  computePolylineLengthM,
  segmentIntersectionXZ,
  type LabWorldRoad,
} from './labTools';

export const DIAG_METERS_PER_DEG_LAT = 110574;

/** Maximum vertical separation (m) for two roads to be flagged as a same-level !OVERLAP conflict. */
export const DIAG_OVERLAP_MAX_DELTA_Y_M = 2.5;

/** Converts world-space (x, z) meters back to WGS84 (lat, lng) using the same formula as aburraRouting.ts. */
export function worldXZToLatLng(
  x: number,
  z: number,
  origin: { lat: number; lng: number }
): { lat: number; lng: number } {
  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return {
    lat: origin.lat - z / DIAG_METERS_PER_DEG_LAT,
    lng: origin.lng + x / metersPerDegLng,
  };
}

/** Inverse of worldXZToLatLng: converts WGS84 (lat, lng) to world-space (x, z) meters. */
export function latLngToWorldXZ(
  lat: number,
  lng: number,
  origin: { lat: number; lng: number }
): { x: number; z: number } {
  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return {
    x: (lng - origin.lng) * metersPerDegLng,
    z: -(lat - origin.lat) * DIAG_METERS_PER_DEG_LAT,
  };
}

/**
 * Estimates a Web Mercator Google Maps zoom level where an ~820px satellite viewport
 * spans roughly `spanM` meters at the given latitude.
 */
export function computeSatelliteZoomForSpanM(spanM: number, lat: number, targetPx = 820): number {
  const safeSpan = Math.max(20, spanM);
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const desiredMetersPerPx = safeSpan / Math.max(200, targetPx);
  const z = Math.log2((156543.03392 * cosLat) / desiredMetersPerPx);
  return Math.max(14, Math.min(20, Math.round(z)));
}

/** Builds a direct Google Maps satellite-view URL (no API key required). */
export function buildGoogleMapsSatelliteUrl(lat: number, lng: number, zoom = 18): string {
  const safeZoom = Math.max(1, Math.min(21, Math.round(zoom)));
  return `https://www.google.com/maps/@${lat.toFixed(6)},${lng.toFixed(6)},${safeZoom}z/data=!3m1!1e3`;
}

export interface DiagnosticRoadInput extends LabWorldRoad {
  edited?: boolean;
  hasExplicitY?: boolean;
  bridgeInfo?: BridgeGroupInfo;
  /** Final solved world-space centerline polyline(s) after bridgeSolver and junction clamping. */
  solvedPolylines?: Array<Array<{ x: number; y: number; z: number }>>;
  tileCenterX?: number;
  tileCenterZ?: number;
}

export interface SolvedVsRawMetrics {
  hasSolved: boolean;
  solvedMinY: number;
  solvedMaxY: number;
  solvedStartY: number;
  solvedEndY: number;
  solvedMaxSlopePct: number;
  solvedPointCount: number;
  /** Signed (solvedY - rawY) at the point of largest absolute divergence. */
  maxSignedDiffVsRawM: number;
  maxAbsDiffVsRawM: number;
  hasDivergence: boolean;
  /** Range of (solvedY - rawTerrainY) across all solved samples. */
  solvedMinDeltaTerM: number | null;
  solvedMaxDeltaTerM: number | null;
  /** World (x, z) of the steepest solved segment, plus raw terrain slope (%) there. */
  worstSlopePos: { x: number; z: number } | null;
  worstSlopeTerrainPct: number | null;
  /** World (x, z) of the largest |solvedY - rawY| divergence. */
  worstDiffPos: { x: number; z: number } | null;
}

export interface DiagnosticRoadMetrics {
  lengthM: number;
  minY: number;
  maxY: number;
  startY: number;
  endY: number;
  maxSlopePct: number;
  avgSlopePct: number;
  groundDeltaMinM: number | null;
  groundDeltaMaxM: number | null;
  gradedDeltaMinM: number | null;
  gradedDeltaMaxM: number | null;
  isMicro: boolean;
  isSteep: boolean;
}

export interface DiagnosticJunctionSummary {
  id: string;
  x: number;
  y: number;
  z: number;
  roadIds: number[];
  roadRefs: string[];
  legs: number;
  isMicroCluster: boolean;
}

export interface DiagnosticOverlapPair {
  osmA: number;
  osmB: number;
  refA: string;
  refB: string;
  kind: 'overlap' | 'acute' | 'stacked-short';
  distM: number;
  angleDeg: number;
  x: number;
  y: number;
  z: number;
  clsA?: number;
  clsB?: number;
  lenA?: number;
  lenB?: number;
}

export interface DiagnosticScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DiagnosticLabelCandidate {
  key: string;
  refTag: string;
  anchorX: number;
  anchorY: number;
  lines: string[];
  compactLines: string[];
  priority: number;
  accentColor: string;
  isConflict: boolean;
  fullWidth: number;
  fullHeight: number;
  compactWidth: number;
  compactHeight: number;
}

export interface DiagnosticPlacedLabel {
  key: string;
  refTag: string;
  anchorX: number;
  anchorY: number;
  rect: DiagnosticScreenRect;
  lines: string[];
  accentColor: string;
  isConflict: boolean;
  mode: 'full' | 'compact';
}

export function computeDiagnosticRoadMetrics(
  road: Pick<LabWorldRoad, 'points' | 'widthM'>,
  sampleRawTerrainY: (x: number, z: number) => number,
  sampleGradedTerrainY?: (x: number, z: number) => number | null
): DiagnosticRoadMetrics {
  const pts = road.points;
  if (pts.length === 0) {
    return {
      lengthM: 0,
      minY: 0,
      maxY: 0,
      startY: 0,
      endY: 0,
      maxSlopePct: 0,
      avgSlopePct: 0,
      groundDeltaMinM: null,
      groundDeltaMaxM: null,
      gradedDeltaMinM: null,
      gradedDeltaMaxM: null,
      isMicro: true,
      isSteep: false,
    };
  }

  const lengthM = computePolylineLengthM(pts);
  let minY = Infinity;
  let maxY = -Infinity;
  let maxSlopePct = 0;
  let totalRise = 0;
  let gMin = Infinity;
  let gMax = -Infinity;
  let grdMin = Infinity;
  let grdMax = -Infinity;
  let hasRaw = false;
  let hasGrd = false;

  const ys: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const rawY = sampleRawTerrainY(p.x, p.z);
    const py = p.y ?? rawY;
    ys.push(py);
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (Number.isFinite(rawY)) {
      hasRaw = true;
      const d = py - rawY;
      if (d < gMin) gMin = d;
      if (d > gMax) gMax = d;
    }
    if (sampleGradedTerrainY) {
      const grdY = sampleGradedTerrainY(p.x, p.z);
      if (grdY !== null && Number.isFinite(grdY)) {
        hasGrd = true;
        const d = py - grdY;
        if (d < grdMin) grdMin = d;
        if (d > grdMax) grdMax = d;
      }
    }
    if (i > 0) {
      const segLen = Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      if (segLen > 0.25) {
        const rise = Math.abs(py - ys[i - 1]);
        totalRise += rise;
        const slope = (rise / segLen) * 100;
        if (slope > maxSlopePct) maxSlopePct = slope;
      }
    }
  }

  const avgSlopePct = lengthM > 0.25 ? (totalRise / lengthM) * 100 : 0;
  return {
    lengthM,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
    startY: ys[0] ?? 0,
    endY: ys[ys.length - 1] ?? 0,
    maxSlopePct,
    avgSlopePct,
    groundDeltaMinM: hasRaw ? gMin : null,
    groundDeltaMaxM: hasRaw ? gMax : null,
    gradedDeltaMinM: hasGrd ? grdMin : null,
    gradedDeltaMaxM: hasGrd ? grdMax : null,
    isMicro: lengthM < Math.max(8, road.widthM * 1.15),
    isSteep: maxSlopePct > 25,
  };
}

export function getRoadSourceTag(road: DiagnosticRoadInput): 'LAB' | 'MOD' | 'OSM' {
  if (road.isLabNew || road.osmId < 0) return 'LAB';
  if (road.edited) return 'MOD';
  return 'OSM';
}

export function formatSidewalkFlags(road: Pick<LabWorldRoad, 'sidewalkLeft' | 'sidewalkRight'>): string {
  if (road.sidewalkLeft && road.sidewalkRight) return 'LR';
  if (road.sidewalkLeft) return 'L-';
  if (road.sidewalkRight) return '-R';
  return '--';
}

/** Compares final solved centerline heights (after bridgeSolver/junctions) against baked yDm / terrain heights. */
export function computeSolvedVsRawMetrics(
  road: DiagnosticRoadInput,
  sampleRawTerrainY: (x: number, z: number) => number
): SolvedVsRawMetrics | null {
  const polys = road.solvedPolylines;
  if (!polys || polys.length === 0) return null;

  let minY = Infinity;
  let maxY = -Infinity;
  let maxSlopePct = 0;
  let pointCount = 0;
  let maxAbsDiff = 0;
  let maxSignedDiff = 0;
  let minDeltaTer = Infinity;
  let maxDeltaTer = -Infinity;
  let hasTer = false;
  let worstSlopePos: { x: number; z: number } | null = null;
  let worstSlopeTerrainPct: number | null = null;
  let worstDiffPos: { x: number; z: number } | null = null;
  let firstY: number | null = null;
  let lastY: number | null = null;

  for (let pi = 0; pi < polys.length; pi++) {
    const line = polys[pi];
    if (line.length < 2) continue;
    pointCount += line.length;
    if (firstY === null) firstY = line[0].y;
    lastY = line[line.length - 1].y;

    for (let k = 0; k < line.length; k++) {
      const sp = line[k];
      const terY = sampleRawTerrainY(sp.x, sp.z);
      if (Number.isFinite(terY)) {
        hasTer = true;
        const dt = sp.y - terY;
        if (dt < minDeltaTer) minDeltaTer = dt;
        if (dt > maxDeltaTer) maxDeltaTer = dt;
      }
      if (sp.y < minY) minY = sp.y;
      if (sp.y > maxY) maxY = sp.y;
      if (k > 0) {
        const prev = line[k - 1];
        const ds = Math.hypot(sp.x - prev.x, sp.z - prev.z);
        if (ds > 0.25) {
          const sl = (Math.abs(sp.y - prev.y) / ds) * 100;
          if (sl > maxSlopePct) {
            maxSlopePct = sl;
            worstSlopePos = { x: (prev.x + sp.x) * 0.5, z: (prev.z + sp.z) * 0.5 };
            const prevTer = sampleRawTerrainY(prev.x, prev.z);
            worstSlopeTerrainPct =
              Number.isFinite(terY) && Number.isFinite(prevTer)
                ? (Math.abs(terY - prevTer) / ds) * 100
                : null;
          }
        }
      }

      // Compare solved Y against closest raw road segment height
      let bestDist = Infinity;
      let rawY = terY;
      for (let r = 0; r < road.points.length - 1; r++) {
        const a = road.points[r];
        const b = road.points[r + 1];
        const hit = closestPointOnSegmentXZ(sp.x, sp.z, a.x, a.z, b.x, b.z);
        if (hit.dist < bestDist) {
          bestDist = hit.dist;
          const ay = a.y ?? sampleRawTerrainY(a.x, a.z);
          const by = b.y ?? sampleRawTerrainY(b.x, b.z);
          rawY = ay + (by - ay) * hit.t;
        }
      }
      const signed = sp.y - rawY;
      const absD = Math.abs(signed);
      if (absD > maxAbsDiff) {
        maxAbsDiff = absD;
        maxSignedDiff = signed;
        worstDiffPos = { x: sp.x, z: sp.z };
      }
    }
  }

  if (pointCount < 2 || !Number.isFinite(minY)) return null;
  return {
    hasSolved: true,
    solvedMinY: minY,
    solvedMaxY: maxY,
    solvedStartY: firstY ?? minY,
    solvedEndY: lastY ?? maxY,
    solvedMaxSlopePct: maxSlopePct,
    solvedPointCount: pointCount,
    maxSignedDiffVsRawM: maxSignedDiff,
    maxAbsDiffVsRawM: maxAbsDiff,
    hasDivergence: maxAbsDiff >= 0.25,
    solvedMinDeltaTerM: hasTer ? minDeltaTer : null,
    solvedMaxDeltaTerM: hasTer ? maxDeltaTer : null,
    worstSlopePos,
    worstSlopeTerrainPct,
    worstDiffPos,
  };
}

export function formatRoadOverlayLines(
  refTag: string,
  road: DiagnosticRoadInput,
  metrics: DiagnosticRoadMetrics,
  junctionIds: ReadonlyArray<string>,
  conflictNote?: string,
  solved?: SolvedVsRawMetrics | null
): { lines: string[]; compactLines: string[] } {
  const src = getRoadSourceTag(road);
  const sw = formatSidewalkFlags(road);
  const flags: string[] = [];
  if (road.bridge) flags.push('BR');
  if (road.tunnel) flags.push('TU');
  if (road.oneway !== 0) flags.push(`OW${road.oneway > 0 ? '+' : '-'}`);
  const flagStr = flags.length > 0 ? ` ${flags.join(',')}` : '';

  const line1 = `${refTag} [${src}] ${road.osmId} c${road.roadClass} w${road.widthM.toFixed(1)} L${road.layer}${flagStr}`;
  const line2 = solved?.hasSolved
    ? `sol:${solved.solvedStartY.toFixed(1)}→${solved.solvedEndY.toFixed(1)} sl:${solved.solvedMaxSlopePct.toFixed(0)}% (raw:${metrics.maxSlopePct.toFixed(0)}% Δ${fmtSigned(solved.maxSignedDiffVsRawM)})`
    : `sw:${sw} n:${road.points.length} ${metrics.lengthM.toFixed(0)}m y:${metrics.startY.toFixed(1)}→${metrics.endY.toFixed(1)} sl:${metrics.maxSlopePct.toFixed(0)}%`;

  const extras: string[] = [];
  if (solved?.hasSolved) {
    extras.push(`sw:${sw} n:${road.points.length}→${solved.solvedPointCount} ${metrics.lengthM.toFixed(0)}m`);
  }
  if (metrics.gradedDeltaMaxM !== null) {
    extras.push(`dG:${fmtSigned(metrics.gradedDeltaMinM ?? 0)}/${fmtSigned(metrics.gradedDeltaMaxM)}`);
  } else if (metrics.groundDeltaMaxM !== null) {
    extras.push(`dT:${fmtSigned(metrics.groundDeltaMinM ?? 0)}/${fmtSigned(metrics.groundDeltaMaxM)}`);
  }
  if (junctionIds.length > 0) extras.push(`J:${junctionIds.join(',')}`);
  if (road.bridgeInfo) {
    extras.push(
      road.bridgeInfo.impossible
        ? `BG:IMP(${road.bridgeInfo.impossibleCause ?? '?'})`
        : `BG:clr${road.bridgeInfo.minClearanceM !== null ? road.bridgeInfo.minClearanceM.toFixed(1) : '-'} rSl${road.bridgeInfo.maxRampSlopePct.toFixed(0)}%`
    );
  }
  if (conflictNote) extras.push(`!${conflictNote}`);

  const lines = extras.length > 0 ? [line1, line2, extras.join(' ')] : [line1, line2];
  const compactLines = [
    `${refTag} ${road.osmId} c${road.roadClass} w${road.widthM.toFixed(0)}${road.bridge ? ' BR' : ''}${solved?.hasDivergence ? ` Δ${fmtSigned(solved.maxSignedDiffVsRawM)}` : ''}${conflictNote ? ' !' : ''}`,
  ];
  return { lines, compactLines };
}

function fmtSigned(v: number): string {
  const s = v >= 0 ? '+' : '';
  return `${s}${v.toFixed(1)}`;
}

export function formatRoadFullDumpLine(
  refTag: string,
  road: DiagnosticRoadInput,
  metrics: DiagnosticRoadMetrics,
  junctionIds: ReadonlyArray<string>,
  overlapNotes: ReadonlyArray<string>,
  solved?: SolvedVsRawMetrics | null
): string {
  const src = getRoadSourceTag(road);
  const sw = formatSidewalkFlags(road);
  const yTag = road.hasExplicitY ? 'yDm' : 'yTer';
  const rawDelta =
    metrics.groundDeltaMinM !== null && metrics.groundDeltaMaxM !== null
      ? `${fmtSigned(metrics.groundDeltaMinM)}/${fmtSigned(metrics.groundDeltaMaxM)}`
      : '-';
  const grdDelta =
    metrics.gradedDeltaMinM !== null && metrics.gradedDeltaMaxM !== null
      ? `${fmtSigned(metrics.gradedDeltaMinM)}/${fmtSigned(metrics.gradedDeltaMaxM)}`
      : '-';

  const first = road.points[0];
  const last = road.points[road.points.length - 1];
  const ptsSummary =
    road.points.length <= 4
      ? road.points
          .map((p) => `(${Math.round(p.x)},${Math.round(p.z)}${p.y !== undefined ? `,${p.y.toFixed(1)}` : ''})`)
          .join('->')
      : `(${Math.round(first.x)},${Math.round(first.z)})..[${road.points.length}]..(${Math.round(last.x)},${Math.round(last.z)})`;

  let solStr = '';
  if (solved?.hasSolved) {
    solStr = ` solY=${solved.solvedMinY.toFixed(1)}..${solved.solvedMaxY.toFixed(1)} slSol=${solved.solvedMaxSlopePct.toFixed(1)}% Δraw=${fmtSigned(solved.maxSignedDiffVsRawM)}m`;
    if (solved.solvedMinDeltaTerM !== null && solved.solvedMaxDeltaTerM !== null) {
      solStr += ` solTer=${fmtSigned(solved.solvedMinDeltaTerM)}/${fmtSigned(solved.solvedMaxDeltaTerM)}`;
    }
    if (solved.worstSlopePos && solved.solvedMaxSlopePct >= 18) {
      const terPart = solved.worstSlopeTerrainPct !== null ? `,terSl=${solved.worstSlopeTerrainPct.toFixed(0)}%` : '';
      solStr += ` @sl=(${Math.round(solved.worstSlopePos.x)},${Math.round(solved.worstSlopePos.z)}${terPart})`;
    }
    if (solved.hasDivergence && solved.worstDiffPos) {
      solStr += ` @Δ=(${Math.round(solved.worstDiffPos.x)},${Math.round(solved.worstDiffPos.z)})`;
    }
    if (solved.hasDivergence && road.solvedPolylines && road.solvedPolylines.length > 0) {
      const sp = road.solvedPolylines[0];
      if (sp.length <= 6) {
        solStr += ` solPts=${sp.map((p) => `(${Math.round(p.x)},${Math.round(p.z)},${p.y.toFixed(1)})`).join('->')}`;
      } else {
        solStr += ` solPts=(${Math.round(sp[0].x)},${Math.round(sp[0].z)},${sp[0].y.toFixed(1)})..[${sp.length}]..(${Math.round(sp[sp.length - 1].x)},${Math.round(sp[sp.length - 1].z)},${sp[sp.length - 1].y.toFixed(1)})`;
      }
    }
  }

  let bgStr = '';
  if (road.bridgeInfo) {
    const bi = road.bridgeInfo;
    const clr = bi.minClearanceM !== null ? `${bi.minClearanceM.toFixed(1)}m` : '-';
    bgStr = ` bg={k:${bi.groupKey},L:${bi.layer},clr:${clr},rSl:${bi.maxRampSlopePct.toFixed(1)}%,imp:${bi.impossible ? bi.impossibleCause ?? 'yes' : 'no'}}`;
  }

  const jStr = junctionIds.length > 0 ? ` j=[${junctionIds.join(',')}]` : '';
  const ovlStr = overlapNotes.length > 0 ? ` OVL=[${overlapNotes.join('; ')}]` : '';
  const nameStr = road.name ? ` "${road.name.slice(0, 22)}"` : '';

  return (
    `${refTag} [${src}] id=${road.osmId} tile=${road.tileKey} cls=${road.roadClass} w=${road.widthM.toFixed(1)}m ` +
    `ow=${road.oneway} br=${road.bridge ? 1 : 0} tu=${road.tunnel ? 1 : 0} L=${road.layer} sw=${sw} ` +
    `len=${metrics.lengthM.toFixed(1)}m ${yTag}=${metrics.minY.toFixed(1)}..${metrics.maxY.toFixed(1)} ` +
    `slMax=${metrics.maxSlopePct.toFixed(1)}%${solStr} dRaw=${rawDelta} dGrd=${grdDelta} ` +
    `pts=${ptsSummary}${nameStr}${jStr}${bgStr}${ovlStr}`
  );
}

/** Formats a compact diagnostic summary line for a solved bridge group (including off-screen groups affecting visible streets). */
export function formatBridgeGroupSummaryLine(bi: BridgeGroupInfo): string {
  const clr = bi.minClearanceM !== null ? `${bi.minClearanceM.toFixed(1)}m` : '-';
  const flags: string[] = [];
  if (bi.relaxedSlope) flags.push('relSl');
  if (bi.relaxedClearance) flags.push('relClr');
  if (bi.extendedChain) flags.push('ext');
  if (bi.underpassDepressM && bi.underpassDepressM > 0) flags.push(`dep=${bi.underpassDepressM.toFixed(1)}m`);
  const flagStr = flags.length > 0 ? ` flags=[${flags.join(',')}]` : '';
  const chainStr =
    bi.chainSides && bi.chainSides.length > 0
      ? ` chains=[${bi.chainSides.map((c) => `${c.lengthM.toFixed(0)}m/${c.stopReason}`).join(',')}]`
      : '';
  const impStr = bi.impossible ? ` IMP(${bi.impossibleCause ?? 'yes'})` : '';
  return (
    `BG ids=[${bi.osmIds.join(',')}] L${bi.layer} span=${bi.spanM.toFixed(1)}m clr=${clr} ` +
    `rSl=${bi.maxRampSlopePct.toFixed(1)}% obs=${bi.hasObstacle ? 1 : 0}${impStr}${flagStr}${chainStr} ` +
    `bbox=[${Math.round(bi.bboxMinX)},${Math.round(bi.bboxMinZ)}..${Math.round(bi.bboxMaxX)},${Math.round(bi.bboxMaxZ)}]`
  );
}

/** Samples a road's solved 3D centerline height near (x, z) when available, falling back to raw/terrain Y. */
function sampleRoadOverlapY(
  road: DiagnosticRoadInput,
  x: number,
  z: number,
  fallbackY: number
): number {
  const polys = road.solvedPolylines;
  if (!polys || polys.length === 0) return fallbackY;
  const maxDist = Math.max(8, road.widthM * 1.2);
  let bestDist = Infinity;
  let bestY = fallbackY;
  for (let pi = 0; pi < polys.length; pi++) {
    const line = polys[pi];
    for (let k = 0; k < line.length - 1; k++) {
      const a = line[k];
      const b = line[k + 1];
      const hit = closestPointOnSegmentXZ(x, z, a.x, a.z, b.x, b.z);
      if (hit.dist < bestDist) {
        bestDist = hit.dist;
        bestY = a.y + (b.y - a.y) * hit.t;
      }
    }
  }
  return bestDist <= maxDist && Number.isFinite(bestY) ? bestY : fallbackY;
}

/**
 * Analyzes visible roads to identify junction clusters (J1, J2, ...) and
 * same-level overlapping / acute (< 18°) / stacked micro-segment conflicts.
 */
export function detectVisibleJunctionsAndOverlaps(
  roads: ReadonlyArray<DiagnosticRoadInput>,
  refTagsByIndex: ReadonlyArray<string>,
  sampleTerrainY: (x: number, z: number) => number,
  options?: { experimental?: boolean }
): {
  junctions: DiagnosticJunctionSummary[];
  junctionIdsByRoadOsmId: Map<number, string[]>;
  overlaps: DiagnosticOverlapPair[];
  overlapNotesByRoadOsmId: Map<number, string[]>;
} {
  const junctionTolM = 2.4;
  interface RawCluster {
    sumX: number;
    sumY: number;
    sumZ: number;
    count: number;
    roadIndices: Set<number>;
    legs: number;
  }
  const clusters: RawCluster[] = [];

  const addEndpointToCluster = (pt: LabWorldPoint, y: number, roadIdx: number) => {
    for (let ci = 0; ci < clusters.length; ci++) {
      const c = clusters[ci];
      const cx = c.sumX / c.count;
      const cy = c.sumY / c.count;
      const cz = c.sumZ / c.count;
      if (Math.hypot(pt.x - cx, pt.z - cz) <= junctionTolM && Math.abs(y - cy) < LAB_SAME_LEVEL_CLEARANCE_M) {
        c.sumX += pt.x;
        c.sumY += y;
        c.sumZ += pt.z;
        c.count++;
        c.legs++;
        c.roadIndices.add(roadIdx);
        return;
      }
    }
    clusters.push({
      sumX: pt.x,
      sumY: y,
      sumZ: pt.z,
      count: 1,
      roadIndices: new Set([roadIdx]),
      legs: 1,
    });
  };

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.points.length < 2) continue;
    const p0 = r.points[0];
    const p1 = r.points[r.points.length - 1];
    addEndpointToCluster(p0, p0.y ?? sampleTerrainY(p0.x, p0.z), i);
    addEndpointToCluster(p1, p1.y ?? sampleTerrainY(p1.x, p1.z), i);
  }

  // Also register T-junction touches (endpoint near interior of another road)
  for (let ci = 0; ci < clusters.length; ci++) {
    const c = clusters[ci];
    const cx = c.sumX / c.count;
    const cy = c.sumY / c.count;
    const cz = c.sumZ / c.count;
    for (let ri = 0; ri < roads.length; ri++) {
      if (c.roadIndices.has(ri)) continue;
      const r = roads[ri];
      for (let s = 0; s < r.points.length - 1; s++) {
        const a = r.points[s];
        const b = r.points[s + 1];
        const hit = closestPointOnSegmentXZ(cx, cz, a.x, a.z, b.x, b.z);
        if (hit.dist > 1.8 || hit.t <= 0.05 || hit.t >= 0.95) continue;
        const ry = (a.y ?? sampleTerrainY(a.x, a.z)) * (1 - hit.t) + (b.y ?? sampleTerrainY(b.x, b.z)) * hit.t;
        if (Math.abs(cy - ry) < LAB_SAME_LEVEL_CLEARANCE_M) {
          c.roadIndices.add(ri);
          c.legs += 2;
          break;
        }
      }
    }
  }

  // Keep only real junctions (>= 2 distinct roads or >= 3 legs)
  const rawJunctions = clusters
    .filter((c) => c.roadIndices.size >= 2 || c.legs >= 3)
    .map((c) => ({
      x: c.sumX / c.count,
      y: c.sumY / c.count,
      z: c.sumZ / c.count,
      roadIndices: Array.from(c.roadIndices),
      legs: c.legs,
    }));

  const junctions: DiagnosticJunctionSummary[] = rawJunctions.map((rj, idx) => {
    const nearAnother = rawJunctions.some(
      (other, oIdx) => oIdx !== idx && Math.hypot(other.x - rj.x, other.z - rj.z) < 10.0 && Math.abs(other.y - rj.y) < LAB_SAME_LEVEL_CLEARANCE_M
    );
    return {
      id: `J${idx + 1}`,
      x: rj.x,
      y: rj.y,
      z: rj.z,
      roadIds: rj.roadIndices.map((ri) => roads[ri].osmId),
      roadRefs: rj.roadIndices.map((ri) => refTagsByIndex[ri]),
      legs: rj.legs,
      isMicroCluster: nearAnother || rj.legs >= 5,
    };
  });

  const junctionIdsByRoadOsmId = new Map<number, string[]>();
  for (const j of junctions) {
    for (const osmId of j.roadIds) {
      let arr = junctionIdsByRoadOsmId.get(osmId);
      if (!arr) {
        arr = [];
        junctionIdsByRoadOsmId.set(osmId, arr);
      }
      if (!arr.includes(j.id)) arr.push(j.id);
    }
  }

  // Pairwise same-level overlap / acute crossing detection
  const overlaps: DiagnosticOverlapPair[] = [];
  const overlapNotesByRoadOsmId = new Map<number, string[]>();
  const addNote = (osmId: number, note: string) => {
    let arr = overlapNotesByRoadOsmId.get(osmId);
    if (!arr) {
      arr = [];
      overlapNotesByRoadOsmId.set(osmId, arr);
    }
    if (!arr.includes(note)) arr.push(note);
  };

  for (let i = 0; i < roads.length; i++) {
    const rA = roads[i];
    if (rA.points.length < 2) continue;
    const refA = refTagsByIndex[i];
    const lenA = computePolylineLengthM(rA.points);

    for (let j = i + 1; j < roads.length; j++) {
      const rB = roads[j];
      if (rB.points.length < 2 || rA.osmId === rB.osmId) continue;
      const refB = refTagsByIndex[j];
      const lenB = computePolylineLengthM(rB.points);
      const halfSum = (rA.widthM + rB.widthM) * 0.5;

      let bestConflict: DiagnosticOverlapPair | null = null;
      for (let sa = 0; sa < rA.points.length - 1; sa++) {
        const a0 = rA.points[sa];
        const a1 = rA.points[sa + 1];
        const ax = a1.x - a0.x;
        const az = a1.z - a0.z;
        const alen = Math.hypot(ax, az);
        if (alen < 0.25) continue;
        const ay0 = a0.y ?? sampleTerrainY(a0.x, a0.z);
        const ay1 = a1.y ?? sampleTerrainY(a1.x, a1.z);

        for (let sb = 0; sb < rB.points.length - 1; sb++) {
          const b0 = rB.points[sb];
          const b1 = rB.points[sb + 1];
          const bx = b1.x - b0.x;
          const bz = b1.z - b0.z;
          const blen = Math.hypot(bx, bz);
          if (blen < 0.25) continue;
          const by0 = b0.y ?? sampleTerrainY(b0.x, b0.z);
          const by1 = b1.y ?? sampleTerrainY(b1.x, b1.z);

          const cosAng = Math.max(0, Math.min(1, Math.abs((ax * bx + az * bz) / (alen * blen))));
          const angleDeg = (Math.acos(cosAng) * 180) / Math.PI;

          // Interior X-crossing check
          const hit = segmentIntersectionXZ(a0, a1, b0, b1);
          if (hit) {
            const yA = sampleRoadOverlapY(rA, hit.x, hit.z, ay0 + (ay1 - ay0) * hit.t);
            const yB = sampleRoadOverlapY(rB, hit.x, hit.z, by0 + (by1 - by0) * hit.u);
            if (Math.abs(yA - yB) <= DIAG_OVERLAP_MAX_DELTA_Y_M && angleDeg < 18) {
              bestConflict = {
                osmA: rA.osmId,
                osmB: rB.osmId,
                refA,
                refB,
                kind: 'acute',
                distM: 0,
                angleDeg,
                x: hit.x,
                y: (yA + yB) * 0.5,
                z: hit.z,
                clsA: rA.roadClass,
                clsB: rB.roadClass,
                lenA,
                lenB,
              };
              break;
            }
          }

          // Parallel overlap check on segment midpoint
          if (angleDeg < 22) {
            const mx = (a0.x + a1.x) * 0.5;
            const mz = (a0.z + a1.z) * 0.5;
            const my = sampleRoadOverlapY(rA, mx, mz, (ay0 + ay1) * 0.5);
            const ux = bx / blen;
            const uz = bz / blen;
            const proj = (mx - b0.x) * ux + (mz - b0.z) * uz;
            if (proj >= 0 && proj <= blen) {
              const t = proj / blen;
              const cx = b0.x + ux * proj;
              const cz = b0.z + uz * proj;
              const cy = sampleRoadOverlapY(rB, cx, cz, by0 + (by1 - by0) * t);
              if (Math.abs(my - cy) <= DIAG_OVERLAP_MAX_DELTA_Y_M) {
                const dist = Math.hypot(mx - cx, mz - cz);
                if (dist < halfSum * 0.72) {
                  const isStackedShort = Math.min(lenA, lenB) < 14;
                  // Experimental diagnostic mode: a pedestrian/path way (cls >= 5) running beside a
                  // vehicular road (cls <= 3) is already clipped outside vehicular carriageways during
                  // rendering, so it represents an adjacent sidewalk/footpath rather than a roadway overlap.
                  if (
                    (options?.experimental ?? true) &&
                    Math.min(rA.roadClass, rB.roadClass) <= 3 &&
                    Math.max(rA.roadClass, rB.roadClass) >= 5
                  ) {
                    continue;
                  }
                  const pair: DiagnosticOverlapPair = {
                    osmA: rA.osmId,
                    osmB: rB.osmId,
                    refA,
                    refB,
                    kind: isStackedShort ? 'stacked-short' : 'overlap',
                    distM: dist,
                    angleDeg,
                    x: mx,
                    y: my,
                    z: mz,
                    clsA: rA.roadClass,
                    clsB: rB.roadClass,
                    lenA,
                    lenB,
                  };
                  if (!bestConflict || dist < bestConflict.distM) bestConflict = pair;
                }
              }
            }
          }
        }
        if (bestConflict?.kind === 'acute') break;
      }

      if (bestConflict) {
        overlaps.push(bestConflict);
        const tag =
          bestConflict.kind === 'acute'
            ? `acute ${Math.round(bestConflict.angleDeg)}°`
            : bestConflict.kind === 'stacked-short'
              ? `micro d=${bestConflict.distM.toFixed(1)}m`
              : `par d=${bestConflict.distM.toFixed(1)}m`;
        addNote(rA.osmId, `${refB}:${tag}`);
        addNote(rB.osmId, `${refA}:${tag}`);
      }
    }
  }

  return { junctions, junctionIdsByRoadOsmId, overlaps, overlapNotesByRoadOsmId };
}

function rectsOverlap(a: DiagnosticScreenRect, b: DiagnosticScreenRect, pad = 3): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * Greedily places screen-space diagnostic labels over visible roads without overlap.
 * Tries full multi-line code cards first; falls back to compact `#k id cls w` pills in dense views.
 */
export function computeNonOverlappingLabelPlacements(
  candidates: ReadonlyArray<DiagnosticLabelCandidate>,
  viewportW: number,
  viewportH: number,
  options?: { marginPx?: number; maxFullLabels?: number }
): { placed: DiagnosticPlacedLabel[]; unplacedKeys: string[] } {
  const margin = options?.marginPx ?? 10;
  const maxFullLabels = options?.maxFullLabels ?? 22;

  const sorted = candidates.slice().sort((a, b) => b.priority - a.priority);
  const placedRects: DiagnosticScreenRect[] = [];
  const placed: DiagnosticPlacedLabel[] = [];
  const unplacedKeys: string[] = [];

  const offsets: ReadonlyArray<readonly [number, number]> = [
    [0, -28],
    [0, 28],
    [0, 0],
    [76, -18],
    [-76, -18],
    [76, 18],
    [-76, 18],
    [0, -56],
    [0, 56],
    [130, 0],
    [-130, 0],
    [110, -48],
    [-110, -48],
    [110, 48],
    [-110, 48],
    [0, -86],
    [0, 86],
  ];

  let fullCount = 0;

  const tryPlace = (
    c: DiagnosticLabelCandidate,
    w: number,
    h: number,
    lines: string[],
    mode: 'full' | 'compact'
  ): boolean => {
    for (let i = 0; i < offsets.length; i++) {
      const [ox, oy] = offsets[i];
      const rx = Math.max(margin, Math.min(viewportW - w - margin, c.anchorX + ox - w * 0.5));
      const ry = Math.max(margin, Math.min(viewportH - h - margin, c.anchorY + oy - h * 0.5));
      const rect: DiagnosticScreenRect = { x: rx, y: ry, w, h };
      let hits = false;
      for (let j = 0; j < placedRects.length; j++) {
        if (rectsOverlap(rect, placedRects[j], 4)) {
          hits = true;
          break;
        }
      }
      if (!hits) {
        placedRects.push(rect);
        placed.push({
          key: c.key,
          refTag: c.refTag,
          anchorX: c.anchorX,
          anchorY: c.anchorY,
          rect,
          lines,
          accentColor: c.accentColor,
          isConflict: c.isConflict,
          mode,
        });
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const allowFull = fullCount < maxFullLabels || c.isConflict;
    if (allowFull && tryPlace(c, c.fullWidth, c.fullHeight, c.lines, 'full')) {
      fullCount++;
      continue;
    }
    if (tryPlace(c, c.compactWidth, c.compactHeight, c.compactLines, 'compact')) {
      continue;
    }
    unplacedKeys.push(c.key);
  }

  return { placed, unplacedKeys };
}
