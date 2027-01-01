import type { LabWorldPoint, RoadClassId } from './roadEdits';
import type { AburraManifest, TileBuilding } from './types';

export interface LabRoadTypePreset {
  roadClass: RoadClassId;
  hotkey: string;
  label: string;
  widthM: number;
  color: string;
  sidewalkDefault: boolean;
}

export const LAB_ROAD_TYPES: ReadonlyArray<LabRoadTypePreset> = [
  { roadClass: 0, hotkey: '1', label: 'Troncal', widthM: 11.0, color: '#ef4444', sidewalkDefault: true },
  { roadClass: 1, hotkey: '2', label: 'Primaria', widthM: 9.0, color: '#f97316', sidewalkDefault: true },
  { roadClass: 2, hotkey: '3', label: 'Secundaria', widthM: 7.5, color: '#eab308', sidewalkDefault: true },
  { roadClass: 3, hotkey: '4', label: 'Residencial', widthM: 6.0, color: '#94a3b8', sidewalkDefault: true },
  { roadClass: 4, hotkey: '5', label: 'Servicio', widthM: 4.0, color: '#64748b', sidewalkDefault: false },
  { roadClass: 5, hotkey: '6', label: 'Sendero', widthM: 3.5, color: '#22c55e', sidewalkDefault: false },
];

export type LabToolId =
  | 'select'
  | 'build'
  | 'move'
  | 'upgrade'
  | 'connect'
  | 'split'
  | 'demolish'
  | 'terrain';

export type LabDrawMode = 'straight' | 'curve' | 'free';
export type LabTerrainBrushMode = 'raise' | 'lower' | 'flatten' | 'smooth';
export type LabElevationMode = 'auto' | 'ground' | 'bridge';
export type LabDemolishScope = 'segment' | 'whole';

export interface LabWorldRoad {
  osmId: number;
  label: string;
  tileKey: string;
  isLabNew: boolean;
  roadClass: RoadClassId;
  widthM: number;
  oneway: -1 | 0 | 1;
  name: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  sidewalkLeft: boolean;
  sidewalkRight: boolean;
  points: LabWorldPoint[];
  /** Solved 3D world-space centerline polylines matching the rendered road/bridge mesh. */
  solvedPolylines?: LabWorldPoint[][];
  /** True when a footpath was fully absorbed into a host road/bridge sidewalk and has no own rendered mesh. */
  isVisuallyAbsorbed?: boolean;
}

export interface LabSnapOptions {
  snapToRoads: boolean;
  snapAngles15: boolean;
  snapGuides: boolean;
  snapRadiusM?: number;
}

export interface LabSnapResult {
  x: number;
  z: number;
  y?: number;
  kind: 'none' | 'node' | 'road' | 'angle' | 'parallel' | 'perpendicular';
  roadOsmId?: number;
  nodeIndex?: number;
  guideSegment?: [LabWorldPoint, LabWorldPoint];
  label?: string;
}

export interface LabValidationMetrics {
  valid: boolean;
  reasons: string[];
  lengthM: number;
  maxSlopePct: number;
  avgSlopePct: number;
  angleDeg: number;
  autoBridge: boolean;
  autoTunnel: boolean;
  crossingRoadIds: number[];
  overlapRoadIds?: number[];
  overlapKind?: LabOverlapKind;
  maxGroundClearanceM?: number;
  maxDepthBelowTerrainM?: number;
  autoBridgeReason?: string;
  pillarCount?: number;
  pillarShiftedCount?: number;
  pillarSkippedCount?: number;
}

export type LabOverlapKind =
  | 'duplicate'
  | 'inside'
  | 'parallel'
  | 'same-road'
  | 'acute-crossing'
  | 'self-overlap';

export interface LabOverlapCheckResult {
  hasOverlap: boolean;
  kind?: LabOverlapKind;
  reason?: string;
  overlapRoadIds: number[];
}

export const LAB_SAME_LEVEL_CLEARANCE_M = 4.2;
const OVERLAP_PARALLEL_ANGLE_DEG = 25;
const OVERLAP_PARALLEL_COS = Math.cos((OVERLAP_PARALLEL_ANGLE_DEG * Math.PI) / 180);
const OVERLAP_ACUTE_CROSSING_DEG = 18;
const OVERLAP_ACUTE_CROSSING_COS = Math.cos((OVERLAP_ACUTE_CROSSING_DEG * Math.PI) / 180);

export function getRoadPreset(roadClass: number): LabRoadTypePreset {
  const idx = Math.max(0, Math.min(LAB_ROAD_TYPES.length - 1, Math.round(roadClass)));
  return LAB_ROAD_TYPES[idx];
}

export function worldToTileCoords(
  x: number,
  z: number,
  manifest: Pick<AburraManifest, 'tileSize' | 'gridOriginXZ'>
): { ix: number; iz: number; key: string; centerX: number; centerZ: number } {
  const ix = Math.floor((x - manifest.gridOriginXZ.minX) / manifest.tileSize);
  const iz = Math.floor((z - manifest.gridOriginXZ.minZ) / manifest.tileSize);
  const centerX = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
  const centerZ = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
  return { ix, iz, key: `${ix}_${iz}`, centerX, centerZ };
}

export function tileKeyToCenterWorld(
  key: string,
  manifest: Pick<AburraManifest, 'tileSize' | 'gridOriginXZ'>
): { ix: number; iz: number; centerX: number; centerZ: number } | null {
  const m = /^(-?\d+)_(-?\d+)$/.exec(key.trim());
  if (!m) return null;
  const ix = Number(m[1]);
  const iz = Number(m[2]);
  return {
    ix,
    iz,
    centerX: manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize,
    centerZ: manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize,
  };
}

/** Samples a quadratic Bezier curve from start -> control -> end. */
export function sampleQuadraticBezier(
  start: LabWorldPoint,
  control: LabWorldPoint,
  end: LabWorldPoint,
  segments = 16
): LabWorldPoint[] {
  const pts: LabWorldPoint[] = [];
  const n = Math.max(4, segments);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const it = 1 - t;
    const x = it * it * start.x + 2 * it * t * control.x + t * t * end.x;
    const z = it * it * start.z + 2 * it * t * control.z + t * t * end.z;
    let y: number | undefined;
    if (start.y !== undefined && end.y !== undefined) {
      const cy = control.y !== undefined ? control.y : (start.y + end.y) * 0.5;
      y = it * it * start.y + 2 * it * t * cy + t * t * end.y;
    }
    pts.push({ x, z, y });
  }
  return pts;
}

/** Simplifies and lightly smooths a freehand drag polyline. */
export function simplifyAndSmoothFreehand(raw: ReadonlyArray<LabWorldPoint>, minSpacingM = 4.5): LabWorldPoint[] {
  if (raw.length < 2) return raw.map((p) => ({ ...p }));
  const filtered: LabWorldPoint[] = [{ ...raw[0] }];
  for (let i = 1; i < raw.length - 1; i++) {
    const prev = filtered[filtered.length - 1];
    if (Math.hypot(raw[i].x - prev.x, raw[i].z - prev.z) >= minSpacingM) {
      filtered.push({ ...raw[i] });
    }
  }
  filtered.push({ ...raw[raw.length - 1] });
  if (filtered.length <= 2) return filtered;
  // Single Chaikin-style midpoint Laplacian pass preserving endpoints
  const out: LabWorldPoint[] = [filtered[0]];
  for (let i = 1; i < filtered.length - 1; i++) {
    const a = filtered[i - 1];
    const b = filtered[i];
    const c = filtered[i + 1];
    out.push({
      x: a.x * 0.25 + b.x * 0.5 + c.x * 0.25,
      z: a.z * 0.25 + b.z * 0.5 + c.z * 0.25,
      y: b.y,
    });
  }
  out.push(filtered[filtered.length - 1]);
  return out;
}

export function closestPointOnSegmentXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { x: number; z: number; t: number; dist: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    return { x: ax, z: az, t: 0, dist: Math.hypot(px - ax, pz - az) };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return { x: cx, z: cz, t, dist: Math.hypot(px - cx, pz - cz) };
}

export function segmentIntersectionXZ(
  a: LabWorldPoint,
  b: LabWorldPoint,
  c: LabWorldPoint,
  d: LabWorldPoint
): { x: number; z: number; t: number; u: number } | null {
  const rX = b.x - a.x;
  const rZ = b.z - a.z;
  const sX = d.x - c.x;
  const sZ = d.z - c.z;
  const denom = rX * sZ - rZ * sX;
  if (Math.abs(denom) < 1e-7) return null;
  const qpx = c.x - a.x;
  const qpz = c.z - a.z;
  const t = (qpx * sZ - qpz * sX) / denom;
  const u = (qpx * rZ - qpz * rX) / denom;
  if (t > 0.01 && t < 0.99 && u > 0.01 && u < 0.99) {
    return { x: a.x + t * rX, z: a.z + t * rZ, t, u };
  }
  return null;
}

export function computeSnapPoint(
  worldX: number,
  worldZ: number,
  roads: ReadonlyArray<LabWorldRoad>,
  anchor: LabWorldPoint | null,
  options: LabSnapOptions,
  excludeOsmId?: number
): LabSnapResult {
  const snapR = options.snapRadiusM ?? 10.0;

  if (options.snapToRoads) {
    // 1. Node snapping takes priority
    let bestNodeDist = snapR;
    let bestNode: LabSnapResult | null = null;
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (excludeOsmId !== undefined && r.osmId === excludeOsmId) continue;
      for (let j = 0; j < r.points.length; j++) {
        const p = r.points[j];
        const d = Math.hypot(p.x - worldX, p.z - worldZ);
        if (d < bestNodeDist) {
          bestNodeDist = d;
          bestNode = {
            x: p.x,
            z: p.z,
            y: p.y,
            kind: 'node',
            roadOsmId: r.osmId,
            nodeIndex: j,
            label: `Nodo ${j} (${r.label})`,
          };
        }
      }
    }
    if (bestNode) return bestNode;

    // 2. Segment snapping
    let bestSegDist = snapR * 0.85;
    let bestSeg: LabSnapResult | null = null;
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (excludeOsmId !== undefined && r.osmId === excludeOsmId) continue;
      for (let j = 0; j < r.points.length - 1; j++) {
        const a = r.points[j];
        const b = r.points[j + 1];
        const hit = closestPointOnSegmentXZ(worldX, worldZ, a.x, a.z, b.x, b.z);
        if (hit.dist < bestSegDist) {
          bestSegDist = hit.dist;
          const y = a.y !== undefined && b.y !== undefined ? a.y + (b.y - a.y) * hit.t : undefined;
          bestSeg = {
            x: hit.x,
            z: hit.z,
            y,
            kind: 'road',
            roadOsmId: r.osmId,
            label: `Sobre ${r.label}`,
          };
        }
      }
    }
    if (bestSeg) return bestSeg;
  }

  let rx = worldX;
  let rz = worldZ;

  // 3. Parallel / perpendicular guide snapping against nearest road near anchor
  if (anchor && options.snapGuides) {
    const dx = worldX - anchor.x;
    const dz = worldZ - anchor.z;
    const len = Math.hypot(dx, dz);
    if (len >= 3.0) {
      const curAngle = Math.atan2(dz, dx);
      let bestAngleDiff = (6.5 * Math.PI) / 180;
      let snappedAngle: number | null = null;
      let kind: 'parallel' | 'perpendicular' = 'parallel';
      let guideSeg: [LabWorldPoint, LabWorldPoint] | undefined;

      for (let i = 0; i < roads.length; i++) {
        const r = roads[i];
        for (let j = 0; j < r.points.length - 1; j++) {
          const a = r.points[j];
          const b = r.points[j + 1];
          const midDist = Math.hypot((a.x + b.x) * 0.5 - anchor.x, (a.z + b.z) * 0.5 - anchor.z);
          if (midDist > 120) continue;
          const segAngle = Math.atan2(b.z - a.z, b.x - a.x);
          const candidates: Array<{ ang: number; k: 'parallel' | 'perpendicular' }> = [
            { ang: segAngle, k: 'parallel' },
            { ang: segAngle + Math.PI, k: 'parallel' },
            { ang: segAngle + Math.PI * 0.5, k: 'perpendicular' },
            { ang: segAngle - Math.PI * 0.5, k: 'perpendicular' },
          ];
          for (const c of candidates) {
            let diff = c.ang - curAngle;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            const ad = Math.abs(diff);
            if (ad < bestAngleDiff) {
              bestAngleDiff = ad;
              snappedAngle = c.ang;
              kind = c.k;
              guideSeg = [anchor, { x: anchor.x + Math.cos(c.ang) * len, z: anchor.z + Math.sin(c.ang) * len }];
            }
          }
        }
      }

      if (snappedAngle !== null) {
        rx = anchor.x + Math.cos(snappedAngle) * len;
        rz = anchor.z + Math.sin(snappedAngle) * len;
        return {
          x: rx,
          z: rz,
          kind,
          guideSegment: guideSeg,
          label: kind === 'parallel' ? 'Paralelo' : 'Perpendicular',
        };
      }
    }
  }

  // 4. 15° angle snapping relative to anchor
  if (anchor && options.snapAngles15) {
    const dx = worldX - anchor.x;
    const dz = worldZ - anchor.z;
    const len = Math.hypot(dx, dz);
    if (len >= 2.0) {
      const step = (15 * Math.PI) / 180;
      const ang = Math.round(Math.atan2(dz, dx) / step) * step;
      rx = anchor.x + Math.cos(ang) * len;
      rz = anchor.z + Math.sin(ang) * len;
      return {
        x: rx,
        z: rz,
        kind: 'angle',
        guideSegment: [anchor, { x: rx, z: rz }],
        label: `${Math.round(((ang * 180) / Math.PI + 360) % 360)}°`,
      };
    }
  }

  return { x: rx, z: rz, kind: 'none' };
}

function pointInPolygonXZ(px: number, pz: number, polyWorld: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = polyWorld.length - 1; i < polyWorld.length; j = i++) {
    const xi = polyWorld[i][0];
    const zi = polyWorld[i][1];
    const xj = polyWorld[j][0];
    const zj = polyWorld[j][1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface WorldBuildingFootprint {
  osmId: number;
  polyWorld: Array<[number, number]>;
}

export function tileBuildingsToWorld(
  buildings: ReadonlyArray<TileBuilding>,
  centerX: number,
  centerZ: number
): WorldBuildingFootprint[] {
  const out: WorldBuildingFootprint[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const n = b.polyDm.length >> 1;
    if (n < 3) continue;
    const polyWorld: Array<[number, number]> = [];
    for (let j = 0; j < n; j++) {
      polyWorld.push([centerX + b.polyDm[j * 2] * 0.1, centerZ + b.polyDm[j * 2 + 1] * 0.1]);
    }
    out.push({ osmId: b.osmId, polyWorld });
  }
  return out;
}

export function computePolylineLengthM(points: ReadonlyArray<LabWorldPoint>): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z);
  }
  return total;
}

/**
 * Linearly interpolates intermediate deck stations between endpoints whenever the chord
 * passes above a valley/dip or lower road, keeping the road floating like a Cities: Skylines bridge.
 * Returns the original points (with resolved y) when terrain stays close to the line.
 */
export function interpolateFloatingDeckPoints(
  points: ReadonlyArray<LabWorldPoint>,
  sampleTerrainY: (x: number, z: number) => number,
  elevationOffsetM: number,
  opts?: { forceBridge?: boolean; minDipM?: number }
): LabWorldPoint[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const first = points[0];
  const last = points[points.length - 1];
  const y0 = first.y ?? sampleTerrainY(first.x, first.z) + elevationOffsetM;
  const y1 = last.y ?? sampleTerrainY(last.x, last.z) + elevationOffsetM;

  // Measure arc length so multi-point curves also interpolate smoothly
  const cumLen: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cumLen.push(cumLen[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  }
  const totalLen = cumLen[cumLen.length - 1];
  if (totalLen < 2.0) {
    return points.map((p) => ({ ...p, y: p.y ?? sampleTerrainY(p.x, p.z) + elevationOffsetM }));
  }

  const minDipM = opts?.minDipM ?? 5.5;
  const minSpanForAutoBridgeM = opts?.forceBridge ? 2.0 : 18.0;
  let maxGap = -Infinity;
  let minGap = Infinity;
  const stepSamples = Math.max(2, Math.ceil(totalLen / 3.0));
  for (let s = 1; s < stepSamples; s++) {
    const target = (s / stepSamples) * totalLen;
    let seg = 0;
    while (seg < points.length - 2 && cumLen[seg + 1] < target) seg++;
    const d0 = cumLen[seg];
    const d1 = cumLen[seg + 1];
    const t = d1 > d0 + 1e-5 ? (target - d0) / (d1 - d0) : 0;
    const px = points[seg].x * (1 - t) + points[seg + 1].x * t;
    const pz = points[seg].z * (1 - t) + points[seg + 1].z * t;
    const chordY = y0 + (y1 - y0) * (target / totalLen);
    const gap = chordY - sampleTerrainY(px, pz);
    if (gap > maxGap) maxGap = gap;
    if (gap < minGap) minGap = gap;
  }

  // Never auto-convert a road into a straight bridge chord that dives underground through a hill bump.
  if (!opts?.forceBridge && (totalLen < minSpanForAutoBridgeM || maxGap < minDipM || minGap < -1.2)) {
    return points.map((p) => {
      const ty = sampleTerrainY(p.x, p.z);
      return { ...p, y: Math.max(ty, p.y ?? ty + Math.max(0, elevationOffsetM)) };
    });
  }

  // Subdivide long 2-point chords every ~10 m so bridge deck heights and pillars align cleanly
  if (points.length === 2 && totalLen > 12.0) {
    const segs = Math.max(2, Math.ceil(totalLen / 10.0));
    const out: LabWorldPoint[] = [];
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const px = first.x + (last.x - first.x) * f;
      const pz = first.z + (last.z - first.z) * f;
      const ty = sampleTerrainY(px, pz);
      let py = y0 + (y1 - y0) * f;
      if (opts?.forceBridge && i > 0 && i < segs) {
        py = Math.max(py, ty + 1.2);
      } else {
        py = Math.max(py, ty);
      }
      out.push({
        x: Math.round(px * 10) / 10,
        z: Math.round(pz * 10) / 10,
        y: Math.round(py * 10) / 10,
      });
    }
    return out;
  }

  return points.map((p, i) => {
    const ty = sampleTerrainY(p.x, p.z);
    let py = y0 + (y1 - y0) * (cumLen[i] / totalLen);
    if (opts?.forceBridge && i > 0 && i < points.length - 1) {
      py = Math.max(py, ty + 1.2);
    } else {
      py = Math.max(py, ty);
    }
    return {
      x: p.x,
      z: p.z,
      y: Math.round(py * 10) / 10,
    };
  });
}

interface SampledRoadPoint {
  x: number;
  z: number;
  y: number;
  s: number;
  segIdx: number;
  dirX: number;
  dirZ: number;
}

interface PolylineSegmentGeom {
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  dx: number;
  dz: number;
  len: number;
  dirX: number;
  dirZ: number;
  midS: number;
}

function buildPolylineSegments(
  points: ReadonlyArray<LabWorldPoint>,
  sampleTerrainY: (x: number, z: number) => number,
  elevationOffsetM: number
): { segments: PolylineSegmentGeom[]; totalLen: number; minX: number; maxX: number; minZ: number; maxZ: number } {
  const segments: PolylineSegmentGeom[] = [];
  let totalLen = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const ay = a.y ?? sampleTerrainY(a.x, a.z) + elevationOffsetM;
    const by = b.y ?? sampleTerrainY(b.x, b.z) + elevationOffsetM;
    segments.push({
      ax: a.x,
      az: a.z,
      ay,
      bx: b.x,
      bz: b.z,
      by,
      dx,
      dz,
      len,
      dirX: dx / len,
      dirZ: dz / len,
      midS: totalLen + len * 0.5,
    });
    totalLen += len;
  }

  return { segments, totalLen, minX, maxX, minZ, maxZ };
}

function samplePolylinePoints(
  segments: ReadonlyArray<PolylineSegmentGeom>,
  totalLen: number
): { samples: SampledRoadPoint[]; stepM: number } {
  if (segments.length === 0 || totalLen < 1e-4) {
    return { samples: [], stepM: 1 };
  }
  const idealStep = Math.min(1.5, Math.max(0.25, totalLen / 8));
  const numIntervals = Math.max(2, Math.min(200, Math.ceil(totalLen / idealStep)));
  const stepM = totalLen / numIntervals;
  const samples: SampledRoadPoint[] = [];

  let segIdx = 0;
  let segStartS = 0;
  for (let i = 0; i <= numIntervals; i++) {
    const targetS = i === numIntervals ? totalLen : i * stepM;
    while (segIdx < segments.length - 1 && segStartS + segments[segIdx].len < targetS - 1e-6) {
      segStartS += segments[segIdx].len;
      segIdx++;
    }
    const seg = segments[segIdx];
    const localT = seg.len > 1e-6 ? Math.max(0, Math.min(1, (targetS - segStartS) / seg.len)) : 0;
    samples.push({
      x: seg.ax + seg.dx * localT,
      z: seg.az + seg.dz * localT,
      y: seg.ay + (seg.by - seg.ay) * localT,
      s: targetS,
      segIdx,
      dirX: seg.dirX,
      dirZ: seg.dirZ,
    });
  }

  return { samples, stepM };
}

function projectOntoSegmentBodyXZ(
  px: number,
  pz: number,
  seg: PolylineSegmentGeom,
  endcapSlackM = 0.25
): { dist: number; t: number; projM: number; insideBody: boolean } {
  const vx = px - seg.ax;
  const vz = pz - seg.az;
  const projM = vx * seg.dirX + vz * seg.dirZ;
  const insideBody = projM >= -endcapSlackM && projM <= seg.len + endcapSlackM;
  const t = Math.max(0, Math.min(1, projM / seg.len));
  const cx = seg.ax + seg.dx * t;
  const cz = seg.az + seg.dz * t;
  return { dist: Math.hypot(px - cx, pz - cz), t, projM, insideBody };
}

/**
 * Pure anti-overlap check for Lab Mode roads.
 * Prevents stacking roads on top of existing roads, burying micro-units inside wider carriageways,
 * grazing nearly-parallel overlaps, same-road duplicate chords, acute crossings, and self-overlaps,
 * while permitting clean T/X intersections, straight end-to-end extensions, wide loops,
 * separated dual carriageways, and grade-separated bridges (>= 4.2 m clearance).
 */
export function checkRoadOverlapRules(
  points: ReadonlyArray<LabWorldPoint>,
  widthM: number,
  elevationOffsetM: number,
  sampleTerrainY: (x: number, z: number) => number,
  existingRoads: ReadonlyArray<LabWorldRoad>,
  options?: { excludeOsmIds?: ReadonlyArray<number> }
): LabOverlapCheckResult {
  if (points.length < 2) {
    return { hasOverlap: false, overlapRoadIds: [] };
  }

  const draft = buildPolylineSegments(points, sampleTerrainY, elevationOffsetM);
  if (draft.segments.length === 0 || draft.totalLen < 0.5) {
    return { hasOverlap: false, overlapRoadIds: [] };
  }

  const { samples, stepM } = samplePolylinePoints(draft.segments, draft.totalLen);
  if (samples.length < 2) {
    return { hasOverlap: false, overlapRoadIds: [] };
  }

  const excludeSet = new Set<number>(options?.excludeOsmIds ?? []);
  const myHalfW = Math.max(1.0, widthM * 0.5);
  const overlapRoadIds: number[] = [];
  let chosenKind: LabOverlapKind | undefined;
  let chosenReason: string | undefined;
  let chosenPriority = 99;

  const registerConflict = (osmId: number | null, kind: LabOverlapKind, priority: number, reason: string) => {
    if (osmId !== null && !overlapRoadIds.includes(osmId)) {
      overlapRoadIds.push(osmId);
    }
    if (priority < chosenPriority) {
      chosenPriority = priority;
      chosenKind = kind;
      chosenReason = reason;
    }
  };

  for (let rIdx = 0; rIdx < existingRoads.length; rIdx++) {
    const other = existingRoads[rIdx];
    if (excludeSet.has(other.osmId) || other.points.length < 2) continue;

    const otherHalfW = Math.max(1.0, other.widthM * 0.5);
    const combinedHalfW = myHalfW + otherHalfW;
    const insideAsphaltDist = otherHalfW + myHalfW * 0.15;
    const parallelOverlapDist = combinedHalfW * 0.85;
    const sameRoadLoopThreshold = Math.max(combinedHalfW + 4.0, 12.0);
    const bboxPad = sameRoadLoopThreshold + 1.0;

    const otherGeom = buildPolylineSegments(other.points, sampleTerrainY, 0);
    if (otherGeom.segments.length === 0) continue;

    if (
      draft.maxX + bboxPad < otherGeom.minX ||
      draft.minX - bboxPad > otherGeom.maxX ||
      draft.maxZ + bboxPad < otherGeom.minZ ||
      draft.minZ - bboxPad > otherGeom.maxZ
    ) {
      continue;
    }

    let insideLengthM = 0;
    let parallelOverlapLengthM = 0;
    let maxDistFromOther = 0;
    let startOnOther = false;
    let endOnOther = false;

    for (let si = 0; si < samples.length; si++) {
      const sp = samples[si];
      const weightM = si === 0 || si === samples.length - 1 ? stepM * 0.5 : stepM;

      let minSameLevelDist = Infinity;
      let hitInsideBody = false;
      let hitParallelBody = false;
      let touchingBody = false;

      for (let oi = 0; oi < otherGeom.segments.length; oi++) {
        const oseg = otherGeom.segments[oi];
        const proj = projectOntoSegmentBodyXZ(sp.x, sp.z, oseg, 0.25);
        const oY = oseg.ay + (oseg.by - oseg.ay) * proj.t;
        if (Math.abs(sp.y - oY) >= LAB_SAME_LEVEL_CLEARANCE_M) continue;

        if (proj.dist < minSameLevelDist) minSameLevelDist = proj.dist;
        if (!proj.insideBody) continue;

        if (proj.dist < otherHalfW + 0.6) touchingBody = true;
        if (proj.dist < insideAsphaltDist) hitInsideBody = true;
        if (proj.dist < parallelOverlapDist) {
          const cosAng = Math.abs(sp.dirX * oseg.dirX + sp.dirZ * oseg.dirZ);
          if (cosAng >= OVERLAP_PARALLEL_COS) {
            hitParallelBody = true;
          }
        }
      }

      if (minSameLevelDist > maxDistFromOther) maxDistFromOther = minSameLevelDist;
      if (si === 0) startOnOther = touchingBody;
      if (si === samples.length - 1) endOnOther = touchingBody;
      if (hitInsideBody) insideLengthM += weightM;
      if (hitParallelBody) parallelOverlapLengthM += weightM;
    }

    // Clamp weighted sums to totalLen
    insideLengthM = Math.min(draft.totalLen, insideLengthM);
    parallelOverlapLengthM = Math.min(draft.totalLen, parallelOverlapLengthM);

    const insideRatio = insideLengthM / draft.totalLen;
    const parallelRatio = parallelOverlapLengthM / draft.totalLen;

    // 1. Acute grazing intersection check (same level)
    let acuteAngleFound: number | null = null;
    for (let i = 0; i < draft.segments.length; i++) {
      const ds = draft.segments[i];
      const a: LabWorldPoint = { x: ds.ax, z: ds.az, y: ds.ay };
      const b: LabWorldPoint = { x: ds.bx, z: ds.bz, y: ds.by };
      for (let oi = 0; oi < otherGeom.segments.length; oi++) {
        const os = otherGeom.segments[oi];
        const c: LabWorldPoint = { x: os.ax, z: os.az, y: os.ay };
        const d: LabWorldPoint = { x: os.bx, z: os.bz, y: os.by };
        const hit = segmentIntersectionXZ(a, b, c, d);
        if (!hit) continue;
        const myY = ds.ay + (ds.by - ds.ay) * hit.t;
        const oY = os.ay + (os.by - os.ay) * hit.u;
        if (Math.abs(myY - oY) >= LAB_SAME_LEVEL_CLEARANCE_M) continue;
        const cosAng = Math.max(0, Math.min(1, Math.abs(ds.dirX * os.dirX + ds.dirZ * os.dirZ)));
        if (cosAng > OVERLAP_ACUTE_CROSSING_COS) {
          const deg = Math.round((Math.acos(cosAng) * 180) / Math.PI);
          if (acuteAngleFound === null || deg < acuteAngleFound) acuteAngleFound = deg;
        }
      }
    }

    if (insideRatio >= 0.65) {
      const isParallelDup = parallelRatio >= 0.5;
      registerConflict(
        other.osmId,
        isParallelDup ? 'duplicate' : 'inside',
        1,
        'No se puede crear una calle encima o dentro de otra vía existente.'
      );
    } else if (parallelOverlapLengthM >= 4.0 || (parallelRatio >= 0.35 && parallelOverlapLengthM >= 1.5)) {
      registerConflict(
        other.osmId,
        'parallel',
        2,
        'La calle se superpone en paralelo con una vía existente. Sepárala o úsala como cruce.'
      );
    } else if (startOnOther && endOnOther && maxDistFromOther < sameRoadLoopThreshold) {
      registerConflict(
        other.osmId,
        'same-road',
        3,
        'Ambos extremos caen sobre la misma vía sin salir de su corredor.'
      );
    } else if (acuteAngleFound !== null) {
      registerConflict(
        other.osmId,
        'acute-crossing',
        4,
        `Cruce demasiado cerrado (${acuteAngleFound}°). Cruza en un ángulo más abierto (mín. ${OVERLAP_ACUTE_CROSSING_DEG}°) o eleva la vía.`
      );
    }
  }

  // 5. Self-overlap check across non-adjacent segments of the drafted polyline
  if (draft.segments.length >= 3) {
    const minArcSepM = Math.max(widthM * 1.5, 6.0);
    let selfParallelOverlapM = 0;
    let selfAcuteCrossing = false;

    for (let si = 0; si < samples.length; si++) {
      const sp = samples[si];
      const weightM = si === 0 || si === samples.length - 1 ? stepM * 0.5 : stepM;
      for (let gi = 0; gi < draft.segments.length; gi++) {
        if (Math.abs(gi - sp.segIdx) < 2) continue;
        const g = draft.segments[gi];
        if (Math.abs(sp.s - g.midS) < minArcSepM) continue;
        const proj = projectOntoSegmentBodyXZ(sp.x, sp.z, g, 0.0);
        if (!proj.insideBody) continue;
        const gY = g.ay + (g.by - g.ay) * proj.t;
        if (Math.abs(sp.y - gY) >= LAB_SAME_LEVEL_CLEARANCE_M) continue;
        if (proj.dist < widthM * 0.65) {
          const cosAng = Math.abs(sp.dirX * g.dirX + sp.dirZ * g.dirZ);
          if (cosAng >= OVERLAP_PARALLEL_COS) {
            selfParallelOverlapM += weightM;
            break;
          }
        }
      }
    }

    for (let i = 0; i < draft.segments.length; i++) {
      const ds = draft.segments[i];
      const a: LabWorldPoint = { x: ds.ax, z: ds.az, y: ds.ay };
      const b: LabWorldPoint = { x: ds.bx, z: ds.bz, y: ds.by };
      for (let j = i + 2; j < draft.segments.length; j++) {
        const os = draft.segments[j];
        const c: LabWorldPoint = { x: os.ax, z: os.az, y: os.ay };
        const d: LabWorldPoint = { x: os.bx, z: os.bz, y: os.by };
        const hit = segmentIntersectionXZ(a, b, c, d);
        if (!hit) continue;
        const y1 = ds.ay + (ds.by - ds.ay) * hit.t;
        const y2 = os.ay + (os.by - os.ay) * hit.u;
        if (Math.abs(y1 - y2) >= LAB_SAME_LEVEL_CLEARANCE_M) continue;
        const cosAng = Math.max(0, Math.min(1, Math.abs(ds.dirX * os.dirX + ds.dirZ * os.dirZ)));
        if (cosAng > OVERLAP_ACUTE_CROSSING_COS) {
          selfAcuteCrossing = true;
          break;
        }
      }
      if (selfAcuteCrossing) break;
    }

    if (selfParallelOverlapM >= 2.0 || selfAcuteCrossing) {
      registerConflict(null, 'self-overlap', 5, 'La calle se superpone consigo misma.');
    }
  }

  return {
    hasOverlap: chosenReason !== undefined,
    kind: chosenKind,
    reason: chosenReason,
    overlapRoadIds,
  };
}

export function validateRoadDraft(
  points: ReadonlyArray<LabWorldPoint>,
  widthM: number,
  elevationOffsetM: number,
  sampleTerrainY: (x: number, z: number) => number,
  existingRoads: ReadonlyArray<LabWorldRoad>,
  buildings: ReadonlyArray<WorldBuildingFootprint>,
  options?: { elevationMode?: LabElevationMode; excludeOsmIds?: ReadonlyArray<number> }
): LabValidationMetrics {
  const elevationMode = options?.elevationMode ?? 'auto';
  const excludeSet = new Set<number>(options?.excludeOsmIds ?? []);
  const reasons: string[] = [];
  if (points.length < 2) {
    return {
      valid: false,
      reasons: ['Selecciona al menos 2 puntos.'],
      lengthM: 0,
      maxSlopePct: 0,
      avgSlopePct: 0,
      angleDeg: 0,
      autoBridge: false,
      autoTunnel: false,
      crossingRoadIds: [],
      overlapRoadIds: [],
      maxGroundClearanceM: 0,
      maxDepthBelowTerrainM: 0,
    };
  }

  const lengthM = computePolylineLengthM(points);
  if (lengthM < 2.0) {
    reasons.push('Longitud demasiado corta (mínimo 2 m).');
  }

  let maxSlopePct = 0;
  let totalRise = 0;
  let maxGroundClearanceM = -Infinity;
  let maxDepthBelowTerrainM = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const ty = sampleTerrainY(points[i].x, points[i].z);
    const py = points[i].y ?? ty + elevationOffsetM;
    const diff = py - ty;
    if (diff > maxGroundClearanceM) maxGroundClearanceM = diff;
    if (-diff > maxDepthBelowTerrainM) maxDepthBelowTerrainM = -diff;
    if (i > 0) {
      const segLen = Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
      if (segLen > 0.25) {
        const prevY = points[i - 1].y ?? sampleTerrainY(points[i - 1].x, points[i - 1].z) + elevationOffsetM;
        const slope = (Math.abs(py - prevY) / segLen) * 100;
        if (slope > maxSlopePct) maxSlopePct = slope;
        totalRise += Math.abs(py - prevY);
      }
      // Sample intermediate span stations (~every 3 m) to catch floating sections over valleys/dips
      const spanSamples = Math.max(2, Math.ceil(segLen / 3.0));
      const yA = points[i - 1].y ?? sampleTerrainY(points[i - 1].x, points[i - 1].z) + elevationOffsetM;
      for (let s = 1; s < spanSamples; s++) {
        const t = s / spanSamples;
        const sx = points[i - 1].x + (points[i].x - points[i - 1].x) * t;
        const sz = points[i - 1].z + (points[i].z - points[i - 1].z) * t;
        const deckY = yA + (py - yA) * t;
        const stY = sampleTerrainY(sx, sz);
        const clearance = deckY - stY;
        if (clearance > maxGroundClearanceM) maxGroundClearanceM = clearance;
        if (-clearance > maxDepthBelowTerrainM) maxDepthBelowTerrainM = -clearance;
      }
    }
  }
  if (!Number.isFinite(maxGroundClearanceM)) maxGroundClearanceM = 0;
  if (!Number.isFinite(maxDepthBelowTerrainM)) maxDepthBelowTerrainM = 0;

  const avgSlopePct = lengthM > 0.25 ? (totalRise / lengthM) * 100 : 0;
  const angleDeg =
    ((Math.atan2(points[points.length - 1].z - points[0].z, points[points.length - 1].x - points[0].x) * 180) /
      Math.PI +
      360) %
    360;

  if (maxSlopePct > 35) {
    reasons.push(`Pendiente excesiva (${maxSlopePct.toFixed(1)}%, máx. 35%).`);
  }

  // Check impossible sharp hairpin turns
  for (let i = 1; i < points.length - 1; i++) {
    const ax = points[i].x - points[i - 1].x;
    const az = points[i].z - points[i - 1].z;
    const bx = points[i + 1].x - points[i].x;
    const bz = points[i + 1].z - points[i].z;
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la > 0.5 && lb > 0.5) {
      const cos = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)));
      const turnDeg = (Math.acos(cos) * 180) / Math.PI;
      if (turnDeg > 125) {
        reasons.push(`Curva imposible (${Math.round(turnDeg)}°).`);
        break;
      }
    }
  }

  let autoTunnel = false;
  let autoBridge = false;
  let autoBridgeReason: string | undefined;
  const crossingRoadIds: number[] = [];
  let crossingOverRoad = false;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    for (let rIdx = 0; rIdx < existingRoads.length; rIdx++) {
      const r = existingRoads[rIdx];
      if (excludeSet.has(r.osmId)) continue;
      for (let j = 0; j < r.points.length - 1; j++) {
        const hit = segmentIntersectionXZ(a, b, r.points[j], r.points[j + 1]);
        if (!hit) continue;
        if (!crossingRoadIds.includes(r.osmId)) crossingRoadIds.push(r.osmId);
        const myY =
          (a.y ?? sampleTerrainY(a.x, a.z) + elevationOffsetM) * (1 - hit.t) +
          (b.y ?? sampleTerrainY(b.x, b.z) + elevationOffsetM) * hit.t;
        const otherY =
          (r.points[j].y ?? sampleTerrainY(r.points[j].x, r.points[j].z)) * (1 - hit.u) +
          (r.points[j + 1].y ?? sampleTerrainY(r.points[j + 1].x, r.points[j + 1].z)) * hit.u;
        if (myY - otherY >= LAB_SAME_LEVEL_CLEARANCE_M) {
          crossingOverRoad = true;
        }
      }
    }
  }

  if (elevationMode === 'bridge') {
    autoBridge = true;
    autoBridgeReason = 'Modo puente';
  } else if (elevationMode === 'ground') {
    autoBridge = false;
  } else {
    if (crossingOverRoad) {
      autoBridge = true;
      autoBridgeReason = 'Cruce sobre vía';
    } else if (elevationOffsetM >= 4.5) {
      autoBridge = true;
      autoBridgeReason = 'Elevación manual';
    } else if (lengthM >= 18.0 && maxGroundClearanceM >= 5.5) {
      autoBridge = true;
      autoBridgeReason = 'Tramo elevado sobre terreno';
    }
  }
  autoTunnel = false;

  // Building collision check only when on surface (bridges above pass freely)
  if (!autoBridge && buildings.length > 0) {
    const halfW = Math.max(1.0, widthM * 0.42);
    let collided = false;
    for (let i = 0; i < points.length - 1 && !collided; i++) {
      const a = points[i];
      const b = points[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.z - a.z);
      const samples = Math.max(2, Math.ceil(segLen / 3.0));
      for (let s = 1; s < samples && !collided; s++) {
        const t = s / samples;
        const px = a.x + (b.x - a.x) * t;
        const pz = a.z + (b.z - a.z) * t;
        for (let bi = 0; bi < buildings.length; bi++) {
          const poly = buildings[bi].polyWorld;
          if (pointInPolygonXZ(px, pz, poly)) {
            reasons.push('Colisión con un edificio. Eleva la vía o rodéalo.');
            collided = true;
            break;
          }
          // Light margin check against vertices
          for (let vi = 0; vi < poly.length; vi++) {
            if (Math.hypot(px - poly[vi][0], pz - poly[vi][1]) < halfW * 0.55) {
              reasons.push('Muy cerca de un edificio. Ajusta el trazo o eleva la vía.');
              collided = true;
              break;
            }
          }
          if (collided) break;
        }
      }
    }
  }

  // Anti-overlap rules: prevent creating roads inside/on top of existing roads at the same elevation
  const overlapRes = checkRoadOverlapRules(
    points,
    widthM,
    elevationOffsetM,
    sampleTerrainY,
    existingRoads,
    { excludeOsmIds: options?.excludeOsmIds }
  );
  if (overlapRes.hasOverlap && overlapRes.reason) {
    reasons.unshift(overlapRes.reason);
  }

  return {
    valid: reasons.length === 0,
    reasons,
    lengthM,
    maxSlopePct,
    avgSlopePct,
    angleDeg,
    autoBridge,
    autoTunnel,
    crossingRoadIds,
    overlapRoadIds: overlapRes.overlapRoadIds,
    overlapKind: overlapRes.kind,
    maxGroundClearanceM: Math.max(0, maxGroundClearanceM),
    maxDepthBelowTerrainM: Math.max(0, maxDepthBelowTerrainM),
    autoBridgeReason,
  };
}

/** Smooths elevations along a polyline while preserving endpoints. */
export function smoothRoadHeights(points: ReadonlyArray<LabWorldPoint>, sampleTerrainY: (x: number, z: number) => number, passes = 2): LabWorldPoint[] {
  const out = points.map((p) => ({
    ...p,
    y: p.y ?? sampleTerrainY(p.x, p.z),
  }));
  if (out.length <= 2) return out;
  for (let pass = 0; pass < passes; pass++) {
    const nextY = out.map((p) => p.y!);
    for (let i = 1; i < out.length - 1; i++) {
      nextY[i] = out[i - 1].y! * 0.25 + out[i].y! * 0.5 + out[i + 1].y! * 0.25;
    }
    for (let i = 1; i < out.length - 1; i++) {
      out[i].y = Math.round(nextY[i] * 10) / 10;
    }
  }
  return out;
}

/** Sets constant linear slope by distance between index A and index B. */
export function applyConstantSlope(
  points: ReadonlyArray<LabWorldPoint>,
  sampleTerrainY: (x: number, z: number) => number,
  idxA = 0,
  idxB = points.length - 1
): LabWorldPoint[] {
  const out = points.map((p) => ({ ...p, y: p.y ?? sampleTerrainY(p.x, p.z) }));
  const lo = Math.max(0, Math.min(idxA, idxB));
  const hi = Math.min(out.length - 1, Math.max(idxA, idxB));
  if (hi <= lo) return out;
  const dists = [0];
  for (let i = lo + 1; i <= hi; i++) {
    dists.push(dists[dists.length - 1] + Math.hypot(out[i].x - out[i - 1].x, out[i].z - out[i - 1].z));
  }
  const total = dists[dists.length - 1] || 1;
  const y0 = out[lo].y!;
  const y1 = out[hi].y!;
  for (let i = lo; i <= hi; i++) {
    out[i].y = Math.round((y0 + (y1 - y0) * (dists[i - lo] / total)) * 10) / 10;
  }
  return out;
}

/** Splits a road polyline into two halves at the closest point to (wx, wz). */
export function splitPolylineAtPoint(
  points: ReadonlyArray<LabWorldPoint>,
  wx: number,
  wz: number,
  sampleTerrainY: (x: number, z: number) => number
): { first: LabWorldPoint[]; second: LabWorldPoint[]; splitPoint: LabWorldPoint } | null {
  if (points.length < 2) return null;
  let bestDist = Infinity;
  let bestIdx = 0;
  let bestT = 0.5;
  let bestX = wx;
  let bestZ = wz;
  for (let i = 0; i < points.length - 1; i++) {
    const hit = closestPointOnSegmentXZ(wx, wz, points[i].x, points[i].z, points[i + 1].x, points[i + 1].z);
    if (hit.dist < bestDist) {
      bestDist = hit.dist;
      bestIdx = i;
      bestT = hit.t;
      bestX = hit.x;
      bestZ = hit.z;
    }
  }
  const a = points[bestIdx];
  const b = points[bestIdx + 1];
  const y =
    a.y !== undefined && b.y !== undefined
      ? Math.round((a.y + (b.y - a.y) * bestT) * 10) / 10
      : Math.round(sampleTerrainY(bestX, bestZ) * 10) / 10;
  const splitPoint: LabWorldPoint = { x: bestX, z: bestZ, y };
  const first: LabWorldPoint[] = points.slice(0, bestIdx + 1).map((p) => ({ ...p }));
  first.push({ ...splitPoint });
  const second: LabWorldPoint[] = [{ ...splitPoint }];
  for (let i = bestIdx + 1; i < points.length; i++) second.push({ ...points[i] });
  if (first.length < 2 || second.length < 2) return null;
  return { first, second, splitPoint };
}

export interface ModularRoadSegment {
  road: LabWorldRoad;
  startIdx: number;
  endIdx: number;
  segIdx: number;
  points: LabWorldPoint[];
  before: LabWorldPoint[] | null;
  after: LabWorldPoint[] | null;
  isPartial: boolean;
  lengthM: number;
}

/** True if node `idx` of `road` sits at an intersection with any other road. */
export function isRoadJunctionNode(
  road: LabWorldRoad,
  idx: number,
  allRoads: ReadonlyArray<LabWorldRoad>,
  tolM = 3.2
): boolean {
  const pt = road.points[idx];
  if (!pt) return false;
  for (let i = 0; i < allRoads.length; i++) {
    const other = allRoads[i];
    if (other.osmId === road.osmId) continue;
    // Check shared nodes/endpoints first
    for (let j = 0; j < other.points.length; j++) {
      const op = other.points[j];
      if (Math.hypot(op.x - pt.x, op.z - pt.z) <= tolM) {
        return true;
      }
    }
    // Check T-junction touch along other road's segment
    for (let j = 0; j < other.points.length - 1; j++) {
      const a = other.points[j];
      const b = other.points[j + 1];
      const hit = closestPointOnSegmentXZ(pt.x, pt.z, a.x, a.z, b.x, b.z);
      if (hit.dist <= tolM) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Finds the modular Cities: Skylines segment ("tramo") of `road` under `(wx, wz)`.
 * Stops at adjacent intersections so deleting/editing one block never wipes the whole avenue.
 * When a road has no intersections and exceeds `maxWholeRoadLenM`, narrows to the single sub-segment under the cursor.
 * Passing `wholeRoad: true` (e.g. Shift held) returns the full polyline.
 */
export function findModularSegmentAtPoint(
  road: LabWorldRoad,
  wx: number,
  wz: number,
  allRoads: ReadonlyArray<LabWorldRoad>,
  options?: { wholeRoad?: boolean; maxWholeRoadLenM?: number }
): ModularRoadSegment {
  const pts = road.points;
  const lastIdx = pts.length - 1;
  let bestSeg = 0;
  let bestDist = Infinity;
  for (let i = 0; i < lastIdx; i++) {
    const hit = closestPointOnSegmentXZ(wx, wz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z);
    if (hit.dist < bestDist) {
      bestDist = hit.dist;
      bestSeg = i;
    }
  }

  const wholeLen = computePolylineLengthM(pts);
  if (options?.wholeRoad || pts.length <= 2) {
    return {
      road,
      startIdx: 0,
      endIdx: lastIdx,
      segIdx: bestSeg,
      points: pts.map((p) => ({ ...p })),
      before: null,
      after: null,
      isPartial: false,
      lengthM: wholeLen,
    };
  }

  let startIdx = bestSeg;
  while (startIdx > 0) {
    if (isRoadJunctionNode(road, startIdx, allRoads)) break;
    startIdx--;
  }
  let endIdx = bestSeg + 1;
  while (endIdx < lastIdx) {
    if (isRoadJunctionNode(road, endIdx, allRoads)) break;
    endIdx++;
  }

  // Fallback for very long un-intersected streets: pick just the atomic edge under the cursor
  const maxWhole = options?.maxWholeRoadLenM ?? 95;
  if (startIdx === 0 && endIdx === lastIdx && wholeLen > maxWhole && pts.length > 2) {
    startIdx = bestSeg;
    endIdx = bestSeg + 1;
  }

  const slicePts = pts.slice(startIdx, endIdx + 1).map((p) => ({ ...p }));
  const before = startIdx > 0 ? pts.slice(0, startIdx + 1).map((p) => ({ ...p })) : null;
  const after = endIdx < lastIdx ? pts.slice(endIdx).map((p) => ({ ...p })) : null;
  return {
    road,
    startIdx,
    endIdx,
    segIdx: bestSeg,
    points: slicePts,
    before,
    after,
    isPartial: startIdx > 0 || endIdx < lastIdx,
    lengthM: computePolylineLengthM(slicePts),
  };
}

export interface LinkedJunctionNode {
  road: LabWorldRoad;
  nodeIndex: number;
}

/** Finds every other road node sharing the same corner position as `(sourceRoad, nodeIdx)`. */
export function findLinkedJunctionNodes(
  sourceRoad: LabWorldRoad,
  nodeIdx: number,
  allRoads: ReadonlyArray<LabWorldRoad>,
  tolM = 2.0
): LinkedJunctionNode[] {
  const anchor = sourceRoad.points[nodeIdx];
  if (!anchor) return [];
  const linked: LinkedJunctionNode[] = [];
  for (let i = 0; i < allRoads.length; i++) {
    const r = allRoads[i];
    if (r.osmId === sourceRoad.osmId) continue;
    for (let j = 0; j < r.points.length; j++) {
      if (Math.hypot(r.points[j].x - anchor.x, r.points[j].z - anchor.z) <= tolM) {
        linked.push({ road: r, nodeIndex: j });
        break;
      }
    }
  }
  return linked;
}

/** Projects the exact cut point onto a road polyline for the Split ("Partir") tool preview. */
export function projectCutPointOnRoad(
  road: LabWorldRoad,
  wx: number,
  wz: number,
  sampleTerrainY: (x: number, z: number) => number
): { point: LabWorldPoint; dist: number } | null {
  if (road.points.length < 2) return null;
  let bestDist = Infinity;
  let bestX = wx;
  let bestZ = wz;
  let bestY = sampleTerrainY(wx, wz);
  for (let i = 0; i < road.points.length - 1; i++) {
    const a = road.points[i];
    const b = road.points[i + 1];
    const hit = closestPointOnSegmentXZ(wx, wz, a.x, a.z, b.x, b.z);
    if (hit.dist < bestDist) {
      bestDist = hit.dist;
      bestX = hit.x;
      bestZ = hit.z;
      bestY =
        a.y !== undefined && b.y !== undefined
          ? a.y + (b.y - a.y) * hit.t
          : sampleTerrainY(hit.x, hit.z);
    }
  }
  return { point: { x: bestX, z: bestZ, y: Math.round(bestY * 10) / 10 }, dist: bestDist };
}

/** Finds surface crossing points where a newly built road intersects existing roads (so they can auto-split cleanly). */
export function findRoadCrossingSplitPoints(
  newPoints: ReadonlyArray<LabWorldPoint>,
  existingRoads: ReadonlyArray<LabWorldRoad>,
  sampleTerrainY: (x: number, z: number) => number,
  elevationOffsetM: number
): Array<{ road: LabWorldRoad; x: number; z: number }> {
  const out: Array<{ road: LabWorldRoad; x: number; z: number }> = [];
  const seenOsm = new Set<number>();

  // First check if start or end snaps onto the interior of an existing road (T-junction)
  const endpoints = [newPoints[0], newPoints[newPoints.length - 1]];
  for (const ep of endpoints) {
    if (!ep) continue;
    for (let rIdx = 0; rIdx < existingRoads.length; rIdx++) {
      const r = existingRoads[rIdx];
      if (seenOsm.has(r.osmId) || r.bridge || r.tunnel) continue;
      // Skip if endpoint is already very close to an existing node of r
      let nearNode = false;
      for (let j = 0; j < r.points.length; j++) {
        if (Math.hypot(r.points[j].x - ep.x, r.points[j].z - ep.z) < 2.2) {
          nearNode = true;
          break;
        }
      }
      if (nearNode) continue;
      for (let j = 0; j < r.points.length - 1; j++) {
        const hit = closestPointOnSegmentXZ(ep.x, ep.z, r.points[j].x, r.points[j].z, r.points[j + 1].x, r.points[j + 1].z);
        if (hit.dist < 1.8 && hit.t > 0.05 && hit.t < 0.95) {
          seenOsm.add(r.osmId);
          out.push({ road: r, x: hit.x, z: hit.z });
          break;
        }
      }
    }
  }

  // Next check interior X-crossings along same surface level
  for (let i = 0; i < newPoints.length - 1; i++) {
    const a = newPoints[i];
    const b = newPoints[i + 1];
    for (let rIdx = 0; rIdx < existingRoads.length; rIdx++) {
      const r = existingRoads[rIdx];
      if (seenOsm.has(r.osmId) || r.bridge || r.tunnel) continue;
      for (let j = 0; j < r.points.length - 1; j++) {
        const hit = segmentIntersectionXZ(a, b, r.points[j], r.points[j + 1]);
        if (!hit) continue;
        const myY =
          (a.y ?? sampleTerrainY(a.x, a.z) + elevationOffsetM) * (1 - hit.t) +
          (b.y ?? sampleTerrainY(b.x, b.z) + elevationOffsetM) * hit.t;
        const otherY =
          (r.points[j].y ?? sampleTerrainY(r.points[j].x, r.points[j].z)) * (1 - hit.u) +
          (r.points[j + 1].y ?? sampleTerrainY(r.points[j + 1].x, r.points[j + 1].z)) * hit.u;
        if (Math.abs(myY - otherY) < 4.2) {
          seenOsm.add(r.osmId);
          out.push({ road: r, x: hit.x, z: hit.z });
          break;
        }
      }
    }
  }

  return out;
}

