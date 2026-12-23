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
  maxGroundClearanceM?: number;
  maxDepthBelowTerrainM?: number;
  autoBridgeReason?: string;
  pillarCount?: number;
  pillarShiftedCount?: number;
  pillarSkippedCount?: number;
}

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

export function validateRoadDraft(
  points: ReadonlyArray<LabWorldPoint>,
  widthM: number,
  elevationOffsetM: number,
  sampleTerrainY: (x: number, z: number) => number,
  existingRoads: ReadonlyArray<LabWorldRoad>,
  buildings: ReadonlyArray<WorldBuildingFootprint>,
  options?: { elevationMode?: LabElevationMode }
): LabValidationMetrics {
  const elevationMode = options?.elevationMode ?? 'auto';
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
        if (myY - otherY >= 4.2) {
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

