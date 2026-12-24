import type { RenderRoad } from './types';
import { MAX_VEHICULAR_ROAD_CLASS } from './roadJunctions';

export const FREE_END_SNAP_MAX_DIST_M = 8.0;
export const FREE_END_CONNECTED_TOL_M = 0.5;
export const FREE_END_BORDER_MARGIN_M = 2.0;

export interface SnappedFreeEnd {
  roadIndex: number;
  atStart: boolean;
  targetRoadIndex: number;
  targetSegIndex: number;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  distM: number;
}

function pointToSegXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number; cx: number; cz: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-8 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + vx * t;
  const cz = az + vz * t;
  return { dist: Math.hypot(px - cx, pz - cz), t, cx, cz };
}

function rayToSegXZ(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  maxDist: number
): { dist: number; t: number; hx: number; hz: number } | null {
  const sx = bx - ax;
  const sz = bz - az;
  const denom = dx * sz - dz * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const qx = ax - ox;
  const qz = az - oz;
  const s = (qx * sz - qz * sx) / denom;
  const t = (qx * dz - qz * dx) / denom;
  if (s >= 0.05 && s <= maxDist && t >= -0.02 && t <= 1.02) {
    const tc = Math.max(0, Math.min(1, t));
    return { dist: s, t: tc, hx: ax + sx * tc, hz: az + sz * tc };
  }
  return null;
}

export interface FreeEndSnapOptions {
  /** Allow falling back to lateral closest-point snapping when forward ray misses. Default true (classic). */
  allowLateralFallback?: boolean;
}

/**
 * Extends interior free vehicular road endpoints (degree 1, > 2 m from tile border) that lie
 * within `maxDistM` (8 m) of another vehicular road, creating a clean straight T-junction
 * connection. Also splits the target road at the exact intersection point so synthetic or
 * graph-aware junction builders detect it cleanly.
 */
export function extendFreeVehicularEnds(
  roads: ReadonlyArray<RenderRoad>,
  tileSizeM: number,
  maxDistM = FREE_END_SNAP_MAX_DIST_M,
  options?: FreeEndSnapOptions
): { roads: RenderRoad[]; snaps: SnappedFreeEnd[] } {
  const allowLateralFallback = options?.allowLateralFallback ?? true;
  const half = tileSizeM * 0.5;
  const interiorLimit = half - FREE_END_BORDER_MARGIN_M;
  const out: RenderRoad[] = roads.map((r) => ({ ...r, ptsDm: r.ptsDm.slice() }));
  const snaps: SnappedFreeEnd[] = [];

  // Record vertex endpoints of all vehicular roads to identify degree <= 1
  const endpointCoords: Array<{ x: number; z: number; roadIdx: number; atStart: boolean }> = [];
  for (let i = 0; i < out.length; i++) {
    const r = out[i];
    if (r.tunnel || r.bridge || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const n = Math.floor(r.ptsDm.length / 2);
    if (n < 2) continue;
    endpointCoords.push({ x: r.ptsDm[0] * 0.1, z: r.ptsDm[1] * 0.1, roadIdx: i, atStart: true });
    endpointCoords.push({ x: r.ptsDm[(n - 1) * 2] * 0.1, z: r.ptsDm[(n - 1) * 2 + 1] * 0.1, roadIdx: i, atStart: false });
  }

  // Track splits on target roads to insert exact T-junction vertices after scanning
  const targetSplits = new Map<number, Array<{ segIdx: number; t: number; x: number; z: number }>>();

  for (let ei = 0; ei < endpointCoords.length; ei++) {
    const ep = endpointCoords[ei];
    // Skip endpoints near or outside tile border (continuations into neighbor tiles)
    if (Math.abs(ep.x) >= interiorLimit || Math.abs(ep.z) >= interiorLimit) continue;

    const r = out[ep.roadIdx];
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    const ex = ep.x;
    const ez = ep.z;

    // Check if already connected to another vehicular road or bridge vertex/edge within 0.5 m
    // (never treat a bridge abutment as a free dead-end and extend it past the bridge!)
    let alreadyConnected = false;
    for (let j = 0; j < out.length && !alreadyConnected; j++) {
      if (j === ep.roadIdx) continue;
      const o = out[j];
      if (o.tunnel || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const on = Math.floor(o.ptsDm.length / 2);
      for (let k = 0; k < on - 1; k++) {
        const res = pointToSegXZ(
          ex,
          ez,
          o.ptsDm[k * 2] * 0.1,
          o.ptsDm[k * 2 + 1] * 0.1,
          o.ptsDm[(k + 1) * 2] * 0.1,
          o.ptsDm[(k + 1) * 2 + 1] * 0.1
        );
        if (res.dist <= FREE_END_CONNECTED_TOL_M + 0.05) {
          alreadyConnected = true;
          break;
        }
      }
    }
    if (alreadyConnected) continue;

    // Compute outward tangent along the free end
    const adjIdx = ep.atStart ? 1 : n - 2;
    const txRaw = ex - pts[adjIdx * 2] * 0.1;
    const tzRaw = ez - pts[adjIdx * 2 + 1] * 0.1;
    const tLen = Math.hypot(txRaw, tzRaw);
    const ux = tLen > 1e-4 ? txRaw / tLen : 0;
    const uz = tLen > 1e-4 ? tzRaw / tLen : 0;

    // First prefer a straight forward ray hit within maxDistM; otherwise fall back to closest point within maxDistM
    let bestRay: { roadIdx: number; segIdx: number; dist: number; t: number; hx: number; hz: number } | null = null;
    let bestClose: { roadIdx: number; segIdx: number; dist: number; t: number; hx: number; hz: number } | null = null;

    const hitsSelf = (hx: number, hz: number): boolean => {
      for (let sk = 0; sk < n - 1; sk++) {
        const res = pointToSegXZ(
          hx,
          hz,
          pts[sk * 2] * 0.1,
          pts[sk * 2 + 1] * 0.1,
          pts[(sk + 1) * 2] * 0.1,
          pts[(sk + 1) * 2 + 1] * 0.1
        );
        if (res.dist <= FREE_END_CONNECTED_TOL_M + 0.05) return true;
      }
      return false;
    };

    for (let j = 0; j < out.length; j++) {
      if (j === ep.roadIdx) continue;
      const o = out[j];
      if (o.tunnel || o.bridge || o.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const on = Math.floor(o.ptsDm.length / 2);
      for (let k = 0; k < on - 1; k++) {
        const ax = o.ptsDm[k * 2] * 0.1;
        const az = o.ptsDm[k * 2 + 1] * 0.1;
        const bx = o.ptsDm[(k + 1) * 2] * 0.1;
        const bz = o.ptsDm[(k + 1) * 2 + 1] * 0.1;
        if (tLen > 1e-4) {
          const hit = rayToSegXZ(ex, ez, ux, uz, ax, az, bx, bz, maxDistM);
          if (hit && !hitsSelf(hit.hx, hit.hz) && (!bestRay || hit.dist < bestRay.dist)) {
            bestRay = { roadIdx: j, segIdx: k, dist: hit.dist, t: hit.t, hx: hit.hx, hz: hit.hz };
          }
        }
        if (allowLateralFallback) {
          const close = pointToSegXZ(ex, ez, ax, az, bx, bz);
          if (close.dist > FREE_END_CONNECTED_TOL_M && close.dist < maxDistM && !hitsSelf(close.cx, close.cz)) {
            if (!bestClose || close.dist < bestClose.dist) {
              bestClose = { roadIdx: j, segIdx: k, dist: close.dist, t: close.t, hx: close.cx, hz: close.cz };
            }
          }
        }
      }
    }

    const chosen = bestRay ?? (allowLateralFallback ? bestClose : null);
    if (!chosen) continue;

    // Snap endpoint coordinates to decimeter precision so target split and endpoint match exactly
    const hxDm = Math.round(chosen.hx * 10);
    const hzDm = Math.round(chosen.hz * 10);
    const hx = hxDm * 0.1;
    const hz = hzDm * 0.1;
    if (ep.atStart) {
      pts.unshift(hxDm, hzDm);
    } else {
      pts.push(hxDm, hzDm);
    }
    if (chosen.t > 0.02 && chosen.t < 0.98) {
      let list = targetSplits.get(chosen.roadIdx);
      if (!list) {
        list = [];
        targetSplits.set(chosen.roadIdx, list);
      }
      list.push({ segIdx: chosen.segIdx, t: chosen.t, x: hx, z: hz });
    }
    snaps.push({
      roadIndex: ep.roadIdx,
      atStart: ep.atStart,
      targetRoadIndex: chosen.roadIdx,
      targetSegIndex: chosen.segIdx,
      fromX: ex,
      fromZ: ez,
      toX: hx,
      toZ: hz,
      distM: Math.hypot(hx - ex, hz - ez),
    });
  }

  // Insert exact split vertices into target roads (in reverse segment order)
  for (const [roadIdx, splits] of targetSplits.entries()) {
    splits.sort((a, b) => b.segIdx - a.segIdx || b.t - a.t);
    const pts = out[roadIdx].ptsDm;
    for (const sp of splits) {
      const insertAt = (sp.segIdx + 1) * 2;
      const xDm = Math.round(sp.x * 10);
      const zDm = Math.round(sp.z * 10);
      // Avoid duplicate vertices
      const prevX = pts[insertAt - 2];
      const prevZ = pts[insertAt - 1];
      const nextX = pts[insertAt];
      const nextZ = pts[insertAt + 1];
      if ((prevX === xDm && prevZ === zDm) || (nextX === xDm && nextZ === zDm)) continue;
      pts.splice(insertAt, 0, xDm, zDm);
    }
  }

  return { roads: out, snaps };
}
