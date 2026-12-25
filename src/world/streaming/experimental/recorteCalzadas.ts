import type { ConformedRoadProfile } from '../aburraGeometry';
import type { CorridorAnalysisResult } from '../roadCorridors';
import type { ProfileEndpointBinding } from '../roadJunctions';
import {
  type AcuteBifurcationInfo,
  pointToSegDist2D,
  unitDir2D,
} from './topologiaCruces';

/**
 * Experimental road trimming & dual-carriageway corridor module:
 * acute bifurcation trimming, overlapping dual carriageways, smooth corridor elevation blending,
 * interior median wall suppression, and junction-vertex synchronization for smooth trim.
 *
 * Moved verbatim from experimentalRoads.ts and roadCorridors.ts.
 * Active ONLY under the experimental flag.
 */

export const EXPERIMENTAL_DUAL_MIN_SEPARATOR_M = 0.4;
export const EXPERIMENTAL_DUAL_MIN_HALF_W_M = 0.65;

export interface CorridorHitLike {
  otherSegIdx: number;
  otherT: number;
  otherSideIsLeft: boolean;
  projX: number;
  projZ: number;
}

export interface CorridorRunLike {
  i: number;
  j: number;
  hits: ReadonlyArray<{ k: number; hit: CorridorHitLike }>;
}

/**
 * Rule 4: Trims/extends acute bifurcation legs cleanly to the separation nose where the
 * diverging carriageways stop overlapping, and marks facing interior edges so stray
 * sidewalk wedges are suppressed.
 */
export function applyExperimentalBifurcationTrim(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bifurcations: ReadonlyArray<AcuteBifurcationInfo>,
  corridorInfo: CorridorAnalysisResult,
  markInteriorOnly = false
): number {
  if (bifurcations.length === 0 || profiles.length === 0) return 0;
  let adjusted = 0;

  for (let bi = 0; bi < bifurcations.length; bi++) {
    const bf = bifurcations[bi];
    const [idA, idB] = bf.branchOsmIds;
    const profsA: Array<{ idx: number; p: ConformedRoadProfile; atStart: boolean }> = [];
    const profsB: Array<{ idx: number; p: ConformedRoadProfile; atStart: boolean }> = [];

    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      if (p.isBridge || p.road.tunnel || p.count < 2) continue;
      if (p.road.osmId !== idA && p.road.osmId !== idB) continue;
      const dStart = Math.hypot(p.xs[0] - bf.apexX, p.zs[0] - bf.apexZ);
      const last = p.count - 1;
      const dEnd = Math.hypot(p.xs[last] - bf.apexX, p.zs[last] - bf.apexZ);
      if (Math.min(dStart, dEnd) > bf.noseDistM + 10.0) continue;
      const entry = { idx: i, p, atStart: dStart <= dEnd };
      if (p.road.osmId === idA) profsA.push(entry);
      else profsB.push(entry);
    }

    if (profsA.length === 0 || profsB.length === 0) continue;
    const minDistToNose = (p: ConformedRoadProfile): number => {
      let best = Infinity;
      for (let k = 0; k < p.count; k++) {
        const d = Math.hypot(p.xs[k] - bf.noseX, p.zs[k] - bf.noseZ);
        if (d < best) best = d;
      }
      return best;
    };
    profsA.sort((x, y) => minDistToNose(x.p) - minDistToNose(y.p));
    profsB.sort((x, y) => minDistToNose(x.p) - minDistToNose(y.p));
    const a = profsA[0];
    const b = profsB[0];

    // Along the acute overlap zone (from apex to separation nose), proportionally trim the
    // facing inner edges of both branches AND suppress facing sidewalks/curbs so the split
    // nose reads cleanly without loose asphalt or sidewalk slivers.
    const markAndTrimBranch = (
      selfIdx: number,
      self: ConformedRoadProfile,
      other: ConformedRoadProfile
    ) => {
      let lMask = corridorInfo.leftInterior[selfIdx];
      let rMask = corridorInfo.rightInterior[selfIdx];
      for (let k = 0; k < self.count; k++) {
        const px = self.xs[k];
        const pz = self.zs[k];
        if (Math.hypot(px - bf.apexX, pz - bf.apexZ) > bf.noseDistM + 6.0) continue;

        let bestDist = Infinity;
        let qx = px;
        let qz = pz;
        let otherHalfW = other.halfW;
        for (let s = 0; s < other.count - 1; s++) {
          const hit = pointToSegDist2D(
            px,
            pz,
            other.xs[s],
            other.zs[s],
            other.xs[s + 1],
            other.zs[s + 1]
          );
          if (hit.dist < bestDist) {
            bestDist = hit.dist;
            qx = hit.qx;
            qz = hit.qz;
            otherHalfW = 0.5 * (
              Math.hypot(other.lOffX[s], other.lOffZ[s]) +
              Math.hypot(other.rOffX[s], other.rOffZ[s])
            );
          }
        }
        const sumHalf = self.halfW + otherHalfW;
        if (bestDist >= sumHalf + 0.5) continue;

        const vx = qx - px;
        const vz = qz - pz;
        const facesLeft = vx * self.perpX[k] + vz * self.perpZ[k] >= 0;
        if (facesLeft) {
          const curMag = Math.hypot(self.lOffX[k], self.lOffZ[k]);
          if (bestDist + 0.05 < sumHalf) {
            if (!lMask) {
              lMask = new Uint8Array(self.count);
              corridorInfo.leftInterior[selfIdx] = lMask;
            }
            lMask[k] = 1;
            if (!markInteriorOnly && curMag > 1e-4) {
              const target = Math.max(
                EXPERIMENTAL_DUAL_MIN_HALF_W_M,
                Math.min(curMag, (self.halfW * Math.max(0.4, bestDist)) / Math.max(1e-3, sumHalf) - 0.1)
              );
              if (target < curMag - 0.02) {
                const sc = target / curMag;
                self.lOffX[k] *= sc;
                self.lOffZ[k] *= sc;
                adjusted++;
              }
            }
          }
        } else {
          const curMag = Math.hypot(self.rOffX[k], self.rOffZ[k]);
          if (bestDist + 0.05 < sumHalf) {
            if (!rMask) {
              rMask = new Uint8Array(self.count);
              corridorInfo.rightInterior[selfIdx] = rMask;
            }
            rMask[k] = 1;
            if (!markInteriorOnly && curMag > 1e-4) {
              const target = Math.max(
                EXPERIMENTAL_DUAL_MIN_HALF_W_M,
                Math.min(curMag, (self.halfW * Math.max(0.4, bestDist)) / Math.max(1e-3, sumHalf) - 0.1)
              );
              if (target < curMag - 0.02) {
                const sc = target / curMag;
                self.rOffX[k] *= sc;
                self.rOffZ[k] *= sc;
                adjusted++;
              }
            }
          }
        }
      }
    };

    markAndTrimBranch(a.idx, a.p, b.p);
    markAndTrimBranch(b.idx, b.p, a.p);
  }

  return adjusted;
}

/**
 * Rule 3: Resolves overlapping parallel one-way carriageways (e.g., divided trunk highways
 * whose centerlines sit closer than the sum of their half-widths).
 * Narrowing is symmetric and leaves a minimum separator (`EXPERIMENTAL_DUAL_MIN_SEPARATOR_M`)
 * while marking the facing sides interior so no stray sidewalks/walls appear between them.
 */
export function resolveOverlappingDualCarriageways(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  corridorInfo: CorridorAnalysisResult
): number {
  const n = profiles.length;
  if (n < 2) return 0;

  const minX = new Float32Array(n);
  const maxX = new Float32Array(n);
  const minZ = new Float32Array(n);
  const maxZ = new Float32Array(n);
  const elig = new Uint8Array(n);
  const capL: Array<Float32Array | null> = new Array(n).fill(null);
  const capR: Array<Float32Array | null> = new Array(n).fill(null);
  const origL: Array<Float32Array | null> = new Array(n).fill(null);
  const origR: Array<Float32Array | null> = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.road.roadClass > 2 || p.road.oneway === 0 || p.count < 2) continue;
    elig[i] = 1;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const cl = new Float32Array(p.count);
    const cr = new Float32Array(p.count);
    const ol = new Float32Array(p.count);
    const or = new Float32Array(p.count);
    for (let k = 0; k < p.count; k++) {
      const x = p.xs[k];
      const z = p.zs[k];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      const mL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
      const mR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
      cl[k] = mL;
      cr[k] = mR;
      ol[k] = mL;
      or[k] = mR;
    }
    minX[i] = x0;
    maxX[i] = x1;
    minZ[i] = z0;
    maxZ[i] = z1;
    capL[i] = cl;
    capR[i] = cr;
    origL[i] = ol;
    origR[i] = or;
  }

  const PARALLEL_COS = Math.cos((28 * Math.PI) / 180);

  const narrowOneWay = (i: number, j: number) => {
    const pi = profiles[i];
    const pj = profiles[j];
    const bindI = bindings[i];
    const lockStart = Boolean(bindI?.startJunction && bindI?.startLeg);
    const lockEnd = Boolean(bindI?.endJunction && bindI?.endLeg);
    const cl = capL[i]!;
    const cr = capR[i]!;
    const oLI = origL[i]!;
    const oRI = origR[i]!;
    const oLJ = origL[j]!;
    const oRJ = origR[j]!;

    for (let k = 0; k < pi.count; k++) {
      if ((k === 0 && lockStart) || (k === pi.count - 1 && lockEnd)) continue;
      const px = pi.xs[k];
      const pz = pi.zs[k];
      const py = pi.ys[k];
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(pi.count - 1, k + 1);
      const [tx, tz] = unitDir2D(pi.xs[k1] - pi.xs[k0], pi.zs[k1] - pi.zs[k0]);

      for (let s = 0; s < pj.count - 1; s++) {
        const ax = pj.xs[s];
        const az = pj.zs[s];
        const bx = pj.xs[s + 1];
        const bz = pj.zs[s + 1];
        const [odx, odz, olen] = unitDir2D(bx - ax, bz - az);
        if (olen < 0.05) continue;
        // Parallel same- or opposite-direction one-way carriageways
        if (Math.abs(tx * odx + tz * odz) < PARALLEL_COS) continue;

        const t = ((px - ax) * odx + (pz - az) * odz) / olen;
        if (t < -0.05 || t > 1.05) continue;
        const tc = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + odx * olen * tc;
        const qz = az + odz * olen * tc;
        const qy = pj.ys[s] * (1 - tc) + pj.ys[s + 1] * tc;
        if (Math.abs(py - qy) > 2.2) continue;

        const vx = qx - px;
        const vz = qz - pz;
        const cd = Math.hypot(vx, vz);
        if (cd < 0.25) continue;

        const facesLeft = vx * pi.perpX[k] + vz * pi.perpZ[k] >= 0;
        const iHalf = facesLeft ? oLI[k] : oRI[k];
        const jPerpX = pj.perpX[s] * (1 - tc) + pj.perpX[s + 1] * tc;
        const jPerpZ = pj.perpZ[s] * (1 - tc) + pj.perpZ[s + 1] * tc;
        const jFacesLeft = -vx * jPerpX - vz * jPerpZ >= 0;
        const jHalf = jFacesLeft
          ? oLJ[s] * (1 - tc) + oLJ[s + 1] * tc
          : oRJ[s] * (1 - tc) + oRJ[s + 1] * tc;
        const sumHalf = iHalf + jHalf;
        if (sumHalf < 1e-3 || cd >= sumHalf + EXPERIMENTAL_DUAL_MIN_SEPARATOR_M) continue;

        const allowed = Math.max(
          EXPERIMENTAL_DUAL_MIN_HALF_W_M,
          ((iHalf * cd) / sumHalf) - EXPERIMENTAL_DUAL_MIN_SEPARATOR_M * 0.5
        );
        if (facesLeft) {
          if (allowed < cl[k]) {
            cl[k] = allowed;
            let mask = corridorInfo.leftInterior[i];
            if (!mask) {
              mask = new Uint8Array(pi.count);
              corridorInfo.leftInterior[i] = mask;
            }
            mask[k] = 1;
          }
        } else {
          if (allowed < cr[k]) {
            cr[k] = allowed;
            let mask = corridorInfo.rightInterior[i];
            if (!mask) {
              mask = new Uint8Array(pi.count);
              corridorInfo.rightInterior[i] = mask;
            }
            mask[k] = 1;
          }
        }
      }
    }
  };

  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const pi = profiles[i];
    for (let j = i + 1; j < n; j++) {
      if (!elig[j]) continue;
      const pj = profiles[j];
      if (pi.isBridge !== pj.isBridge) continue;
      if (pi.road.osmId === pj.road.osmId) continue;
      const pad = pi.halfW + pj.halfW + EXPERIMENTAL_DUAL_MIN_SEPARATOR_M + 0.5;
      if (
        maxX[i] + pad < minX[j] ||
        maxX[j] + pad < minX[i] ||
        maxZ[i] + pad < minZ[j] ||
        maxZ[j] + pad < minZ[i]
      ) {
        continue;
      }
      narrowOneWay(i, j);
      narrowOneWay(j, i);
    }
  }

  let modified = 0;
  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const p = profiles[i];
    const cl = capL[i]!;
    const cr = capR[i]!;
    for (let k = 0; k < p.count; k++) {
      const oL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
      const oR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
      if (cl[k] < oL - 0.01 && oL > 1e-4) {
        const sc = cl[k] / oL;
        p.lOffX[k] *= sc;
        p.lOffZ[k] *= sc;
        modified++;
      }
      if (cr[k] < oR - 0.01 && oR > 1e-4) {
        const sc = cr[k] / oR;
        p.rOffX[k] *= sc;
        p.rOffZ[k] *= sc;
        modified++;
      }
    }
  }
  return modified;
}

/**
 * Compute smooth arc-length fade (0 at unmatched/border-locked boundary -> 1 at >= corridorTransitionM)
 * and blend carriageway heights toward the harmonized corridor surface.
 *
 * Moved verbatim from roadCorridors.ts.
 */
export function applySmoothCorridorBlendExperimental(
  prof: ConformedRoadProfile,
  wArr: Float32Array,
  vdArr: Float32Array | null | undefined,
  cur: Float32Array,
  isLockedStation: (prof: ConformedRoadProfile, k: number) => boolean,
  corridorTransitionM: number,
  fadeStartM: number,
  fadeEndM: number
): { blendArr: Float32Array; changed: boolean } {
  const n = prof.count;
  const distToBound = new Float32Array(n);
  const isBound = (k: number) => wArr[k] <= 0 || isLockedStation(prof, k);
  for (let k = 0; k < n; k++) {
    distToBound[k] = isBound(k) ? 0 : Infinity;
  }
  for (let k = 1; k < n; k++) {
    const d = distToBound[k - 1] + (prof.dists[k] - prof.dists[k - 1]);
    if (d < distToBound[k]) distToBound[k] = d;
  }
  for (let k = n - 2; k >= 0; k--) {
    const d = distToBound[k + 1] + (prof.dists[k + 1] - prof.dists[k]);
    if (d < distToBound[k]) distToBound[k] = d;
  }
  const blendArr = new Float32Array(n);
  let changed = false;
  for (let k = 0; k < n; k++) {
    if (isBound(k)) continue;
    const uEdge = Math.max(0, Math.min(1, distToBound[k] / corridorTransitionM));
    const edgeW = uEdge * uEdge * (3 - 2 * uEdge);
    const vd = vdArr ? vdArr[k] : 0;
    let vertW = 1.0;
    if (vd > fadeStartM) {
      const uV = Math.max(
        0,
        Math.min(1, (fadeEndM - vd) / (fadeEndM - fadeStartM))
      );
      vertW = uV * uV * (3 - 2 * uV);
    }
    const blend = edgeW * vertW;
    blendArr[k] = blend;
    if (blend <= 1e-4) continue;
    const origY = prof.ys[k];
    const origL = prof.leftYs[k];
    const origR = prof.rightYs[k];
    const sharedBaseY = origY + (cur[k] - origY) * blend;
    const dy = sharedBaseY - origY;
    prof.ys[k] = sharedBaseY;
    prof.leftYs[k] = origL + dy;
    prof.rightYs[k] = origR + dy;
    changed = true;
  }
  return { blendArr, changed };
}

/**
 * In smoothTransitions mode, mark interior masks & flatten facing edges strictly where the
 * two harmonized carriageways actually meet within `medianMaxDyM` (avoids vertical
 * grass cliffs or missing walls between separate-grade hillside terraces).
 *
 * Moved verbatim from roadCorridors.ts.
 */
export function markSmoothCorridorInteriorsAndFlattenExperimental(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  validatedRuns: ReadonlyArray<CorridorRunLike>,
  appliedBlends: ReadonlyMap<number, Float32Array> | null,
  leftInterior: Array<Uint8Array | null>,
  rightInterior: Array<Uint8Array | null>,
  ensureMask: (arr: Array<Uint8Array | null>, idx: number, len: number) => Uint8Array,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  wallSuppressMaxDyM: number,
  medianMaxDyM: number
): void {
  const touchedProfiles = new Set<number>();
  for (let ri = 0; ri < validatedRuns.length; ri++) {
    const { i, j, hits } = validatedRuns[ri];
    const pi = profiles[i];
    const pj = profiles[j];
    const bi = appliedBlends?.get(i);
    const bj = appliedBlends?.get(j);
    for (let hi = 0; hi < hits.length; hi++) {
      const { k, hit } = hits[hi];
      const dx = hit.projX - pi.xs[k];
      const dz = hit.projZ - pi.zs[k];
      const iLeft = dx * pi.perpX[k] + dz * pi.perpZ[k] >= 0;
      const iy = iLeft ? pi.leftYs[k] : pi.rightYs[k];
      const o0 = hit.otherSegIdx;
      const o1 = Math.min(pj.count - 1, o0 + 1);
      const t = hit.otherT;
      const oy = hit.otherSideIsLeft
        ? pj.leftYs[o0] + (pj.leftYs[o1] - pj.leftYs[o0]) * t
        : pj.rightYs[o0] + (pj.rightYs[o1] - pj.rightYs[o0]) * t;
      const edgeDy = Math.abs(iy - oy);
      const isArterialPair = pi.road.roadClass <= 1 && pj.road.roadClass <= 1;
      // Suppress interior concrete median walls between parallel arterial carriageways on hillsides
      // (grassy embankment fills the narrow median naturally instead of a canyon wall).
      if (isArterialPair && edgeDy <= wallSuppressMaxDyM) {
        const liMask = ensureMask(leftInterior, i, pi.count);
        const riMask = ensureMask(rightInterior, i, pi.count);
        if (iLeft) liMask[k] = 1;
        else riMask[k] = 1;
        const ljMask = ensureMask(leftInterior, j, pj.count);
        const rjMask = ensureMask(rightInterior, j, pj.count);
        if (hit.otherSideIsLeft) {
          ljMask[o0] = 1;
          if (o1 < pj.count) ljMask[o1] = 1;
        } else {
          rjMask[o0] = 1;
          if (o1 < pj.count) rjMask[o1] = 1;
        }
      }
      if (edgeDy > medianMaxDyM) continue;
      // Gently flatten interior edges to match the corridor center only when fully harmonized
      const wI = bi ? bi[k] : 0;
      const wJ = bj ? bj[o0] * (1 - t) + bj[o1] * t : 0;
      if (wI > 0.5 && wJ > 0.5) {
        const midY = 0.5 * (iy + oy);
        const f = Math.min(1, (Math.min(wI, wJ) - 0.5) * 2);
        if (iLeft) pi.leftYs[k] += (midY - pi.leftYs[k]) * f;
        else pi.rightYs[k] += (midY - pi.rightYs[k]) * f;
        touchedProfiles.add(i);
        const liMask = ensureMask(leftInterior, i, pi.count);
        const riMask = ensureMask(rightInterior, i, pi.count);
        if (iLeft) liMask[k] = 1;
        else riMask[k] = 1;
        const ljMask = ensureMask(leftInterior, j, pj.count);
        const rjMask = ensureMask(rightInterior, j, pj.count);
        if (hit.otherSideIsLeft) {
          ljMask[o0] = 1;
          if (o1 < pj.count) ljMask[o1] = 1;
        } else {
          rjMask[o0] = 1;
          if (o1 < pj.count) rjMask[o1] = 1;
        }
      }
    }
  }
  touchedProfiles.forEach((pi) => recomputeNormals(profiles[pi]));
}

/**
 * Synchronizes trimmed endpoint vertices of parallel sibling roads with their shared junction polygon
 * and straightens intermediate arc vertices of acute parallel corners onto the new seam chord.
 *
 * Moved verbatim from roadCorridors.ts.
 */
export function syncTrimmedJunctionVertexExperimental(
  p: ConformedRoadProfile,
  bindI: { startJunction: unknown | null; endJunction: unknown | null; startLeg?: unknown | null; endLeg?: unknown | null } | undefined,
  k: number,
  oldOx: number,
  oldOz: number,
  newOx: number,
  newOz: number
): void {
  const junc = (k === 0 ? bindI?.startJunction : k === p.count - 1 ? bindI?.endJunction : null) as
    | {
        polyX?: number[];
        polyZ?: number[];
        triIndices?: number[];
        legs?: Array<{ angle: number }>;
        corners?: Array<{ legIndexA: number; legIndexB: number; ptsX: number[]; ptsZ: number[] }>;
      }
    | null;
  if (!junc || !junc.polyX || !junc.polyZ) return;
  const px0 = p.xs[k] + oldOx;
  const pz0 = p.zs[k] + oldOz;
  const px1 = p.xs[k] + newOx;
  const pz1 = p.zs[k] + newOz;
  const pX = junc.polyX;
  const pZ = junc.polyZ;
  const matchVerts: number[] = [];
  for (let v = 0; v < pX.length; v++) {
    if (Math.hypot(pX[v] - px0, pZ[v] - pz0) <= 0.08) {
      matchVerts.push(v);
    }
  }
  if (matchVerts.length === 0) return;

  // Save all poly edits (endpoint + straightened intermediate vertices of acute parallel corners)
  const polyUpdates = new Map<number, [number, number]>();
  const savedPoly = new Map<number, [number, number]>();
  const cornerUpdates: Array<{ c: { ptsX: number[]; ptsZ: number[] }; oldX: number[]; oldZ: number[]; newX: number[]; newZ: number[] }> = [];
  const cornerPolyVertSet = new Set<number>();
  for (const v of matchVerts) {
    savedPoly.set(v, [pX[v], pZ[v]]);
    polyUpdates.set(v, [px1, pz1]);
  }

  if (junc.corners) {
    for (const c of junc.corners) {
      const cl = c.ptsX.length;
      if (cl < 2) continue;
      const hitStart = Math.hypot(c.ptsX[0] - px0, c.ptsZ[0] - pz0) <= 0.08;
      const hitEnd = Math.hypot(c.ptsX[cl - 1] - px0, c.ptsZ[cl - 1] - pz0) <= 0.08;
      if (!hitStart && !hitEnd) continue;
      const oldCX = c.ptsX.slice();
      const oldCZ = c.ptsZ.slice();
      const newCX = c.ptsX.slice();
      const newCZ = c.ptsZ.slice();
      if (hitStart) {
        newCX[0] = px1;
        newCZ[0] = pz1;
      }
      if (hitEnd) {
        newCX[cl - 1] = px1;
        newCZ[cl - 1] = pz1;
      }
      // Straighten intermediate arc vertices of acute parallel corners onto the new shared seam chord
      const legA = junc.legs?.[c.legIndexA];
      const legB = junc.legs?.[c.legIndexB];
      let isAcuteCorner = false;
      if (legA && legB && cl > 2) {
        let gap = legB.angle - legA.angle;
        while (gap <= 0) gap += Math.PI * 2;
        while (gap > Math.PI * 2) gap -= Math.PI * 2;
        isAcuteCorner = gap < 0.65;
      }
      if (isAcuteCorner) {
        for (const v of matchVerts) cornerPolyVertSet.add(v);
        const cum = new Array<number>(cl).fill(0);
        for (let m = 1; m < cl; m++) {
          cum[m] = cum[m - 1] + Math.hypot(oldCX[m] - oldCX[m - 1], oldCZ[m] - oldCZ[m - 1]);
        }
        const total = cum[cl - 1] || 1;
        for (let m = 1; m < cl - 1; m++) {
          const alpha = cum[m] / total;
          const nx = newCX[0] + (newCX[cl - 1] - newCX[0]) * alpha;
          const nz = newCZ[0] + (newCZ[cl - 1] - newCZ[0]) * alpha;
          newCX[m] = nx;
          newCZ[m] = nz;
          for (let v = 0; v < pX.length; v++) {
            if (Math.hypot(pX[v] - oldCX[m], pZ[v] - oldCZ[m]) <= 0.08) {
              if (!savedPoly.has(v)) savedPoly.set(v, [pX[v], pZ[v]]);
              polyUpdates.set(v, [nx, nz]);
              cornerPolyVertSet.add(v);
            }
          }
        }
        // Include the opposite corner endpoint in the corner-tri set so collinear collapses are allowed
        for (let v = 0; v < pX.length; v++) {
          if (
            Math.hypot(pX[v] - oldCX[0], pZ[v] - oldCZ[0]) <= 0.08 ||
            Math.hypot(pX[v] - oldCX[cl - 1], pZ[v] - oldCZ[cl - 1]) <= 0.08
          ) {
            cornerPolyVertSet.add(v);
          }
        }
      }
      cornerUpdates.push({ c, oldX: oldCX, oldZ: oldCZ, newX: newCX, newZ: newCZ });
    }
  }

  // Apply tentatively and verify no triangle in triIndices flips orientation
  const tris = junc.triIndices;
  if (tris && tris.length >= 3) {
    const triArea = (a: number, b: number, c: number) =>
      (pX[b] - pX[a]) * (pZ[c] - pZ[a]) - (pZ[b] - pZ[a]) * (pX[c] - pX[a]);
    const oldAreas = new Array<number>(tris.length / 3);
    for (let t = 0; t < tris.length; t += 3) {
      oldAreas[t / 3] = triArea(tris[t], tris[t + 1], tris[t + 2]);
    }
    for (const [v, [nx, nz]] of polyUpdates) {
      pX[v] = nx;
      pZ[v] = nz;
    }
    let flipped = false;
    for (let t = 0; t < tris.length; t += 3) {
      const ta = tris[t];
      const tb = tris[t + 1];
      const tc = tris[t + 2];
      const oa = oldAreas[t / 3];
      const na = triArea(ta, tb, tc);
      const allInCorner =
        cornerPolyVertSet.size > 0 &&
        cornerPolyVertSet.has(ta) &&
        cornerPolyVertSet.has(tb) &&
        cornerPolyVertSet.has(tc);
      if (allInCorner) {
        if (Math.abs(oa) > 1e-4 && oa * na < -1e-5) {
          flipped = true;
          break;
        }
      } else if (Math.abs(oa) > 1e-4 && oa * na <= 1e-6) {
        flipped = true;
        break;
      }
    }
    if (flipped) {
      for (const [v, [ox, oz]] of savedPoly) {
        pX[v] = ox;
        pZ[v] = oz;
      }
      return;
    }
  } else {
    for (const [v, [nx, nz]] of polyUpdates) {
      pX[v] = nx;
      pZ[v] = nz;
    }
  }
  for (const upd of cornerUpdates) {
    for (let m = 0; m < upd.newX.length; m++) {
      upd.c.ptsX[m] = upd.newX[m];
      upd.c.ptsZ[m] = upd.newZ[m];
    }
  }
}
