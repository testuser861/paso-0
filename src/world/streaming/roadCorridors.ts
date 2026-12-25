import { MAX_VEHICULAR_ROAD_CLASS } from './roadJunctions';
import type { ConformedRoadProfile } from './aburraGeometry';

/** Maximum heading difference between nearly parallel carriageways (degrees). */
export const CORRIDOR_MAX_ANGLE_DEG = 20.0;
/** Maximum edge-to-edge gap between parallel carriageways (meters). */
export const CORRIDOR_MAX_GAP_M = 6.0;
/** Minimum overlap length along parallel carriageways to form a corridor (meters). */
export const CORRIDOR_MIN_OVERLAP_M = 30.0;
/** Minimum gap width to paint median as grass rather than concrete (meters). */
export const CORRIDOR_GRASS_MEDIAN_MIN_M = 2.5;
/** Vertical separation above which paired carriageways begin tapering out of flat-deck harmonization (meters). */
const CORRIDOR_VERT_FADE_START_M = 2.0;
/** Vertical separation at or above which parallel carriageways stay on their own hillside terraces (meters). */
const CORRIDOR_VERT_FADE_END_M = 3.5;
/** When measuring true raw terrain difference (without Gaussian cross-slope bias), start fading at 4.5 m. */
const CORRIDOR_RAW_VERT_FADE_START_M = 4.5;
/** When measuring true raw terrain difference, allow divided highways on steep slopes up to 8.5 m to harmonize cleanly. */
const CORRIDOR_RAW_VERT_FADE_END_M = 8.5;
/** Arc-length ramp distance over which corridor harmonization fades smoothly to zero at run/border edges (meters). */
const CORRIDOR_TRANSITION_M = 32.0;
/** Maximum vertical delta between facing edges for emitting a flat median and flattening edges (meters). */
const CORRIDOR_MEDIAN_MAX_DY_M = 0.85;
/** Maximum vertical delta between facing edges of parallel arterial carriageways (cls 0..1) for suppressing interior median retaining walls (meters). */
const CORRIDOR_WALL_SUPPRESS_MAX_DY_M = 8.5;

const CORRIDOR_COS_THRESH = Math.cos((CORRIDOR_MAX_ANGLE_DEG * Math.PI) / 180);

export interface CorridorMedianQuad {
  /** Whether the median uses grass ('green') or concrete ('plazas'). */
  kind: 'grass' | 'concrete';
  /** Four corner vertices in XZ (ordered CCW/CW; builder guarantees +Y normal). */
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  x2: number; y2: number; z2: number;
  x3: number; y3: number; z3: number;
  /** Corridor surface normal (upward). */
  nx: number; ny: number; nz: number;
}

export interface CorridorAnalysisResult {
  /** Per-profile per-station boolean mask: true if left side (+perp) faces another carriageway in the same corridor. */
  leftInterior: Array<Uint8Array | null>;
  /** Per-profile per-station boolean mask: true if right side (-perp) faces another carriageway in the same corridor. */
  rightInterior: Array<Uint8Array | null>;
  /** Median quads bridging adjacent parallel carriageways at their shared corridor height. */
  medians: CorridorMedianQuad[];
  /** Number of detected parallel carriageway pairs forming corridors. */
  pairCount: number;
}

interface SegHit {
  otherProfileIdx: number;
  otherSegIdx: number;
  otherT: number;
  otherSideIsLeft: boolean;
  gapM: number;
  cx: number;
  cz: number;
  projX: number;
  projZ: number;
}

function unitDir(dx: number, dz: number): [number, number, number] {
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return [1, 0, 0];
  return [dx / len, dz / len, len];
}

/**
 * Detects parallel vehicular carriageways forming multi-carriageway corridors (e.g., Autopista Sur,
 * Avenida de Las Palmas):
 * - Two vehicular non-bridge, non-tunnel profiles with heading diff < 20° (either same or opposite direction)
 * - Edge-to-edge gap <= 6 m over > 30 m of cumulative overlap.
 *
 * When a corridor pair is found:
 * - Both profiles share the same corridor elevation sampled at their mutual centerline (+ cross slope)
 * - Facing interior edges are flagged so walls, skirts, and sidewalks are suppressed there
 * - A median quad strip (grass if gap >= 2.5 m, else concrete) is emitted between them at the same height.
 */
export function detectAndHarmonizeRoadCorridors(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  sampleCorridorHeightY: (lx: number, lz: number, roadClass: number) => number,
  recomputeNormals: (prof: ConformedRoadProfile) => void,
  tileSizeM?: number,
  borderLockM = 20.0,
  smoothTransitions = false,
  sampleRawY?: (lx: number, lz: number) => number
): CorridorAnalysisResult {
  const fadeStartM = sampleRawY ? CORRIDOR_RAW_VERT_FADE_START_M : CORRIDOR_VERT_FADE_START_M;
  const fadeEndM = sampleRawY ? CORRIDOR_RAW_VERT_FADE_END_M : CORRIDOR_VERT_FADE_END_M;
  const pCount = profiles.length;
  const leftInterior: Array<Uint8Array | null> = new Array(pCount).fill(null);
  const rightInterior: Array<Uint8Array | null> = new Array(pCount).fill(null);
  const medians: CorridorMedianQuad[] = [];

  // Compute AABBs for eligible vehicular profiles
  const eligible: boolean[] = new Array(pCount).fill(false);
  const minX = new Float32Array(pCount);
  const maxX = new Float32Array(pCount);
  const minZ = new Float32Array(pCount);
  const maxZ = new Float32Array(pCount);
  let eligCount = 0;

  for (let i = 0; i < pCount; i++) {
    const p = profiles[i];
    if (
      p.isBridge ||
      p.road.tunnel ||
      p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS ||
      p.count < 2 ||
      p.road.roadClass > 2 // Multi-carriageway corridors apply to arterials/collectors (0..2)
    ) {
      continue;
    }
    eligible[i] = true;
    eligCount++;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < p.count; k++) {
      const x = p.xs[k];
      const z = p.zs[k];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    minX[i] = x0;
    maxX[i] = x1;
    minZ[i] = z0;
    maxZ[i] = z1;
  }

  if (eligCount < 2) {
    return { leftInterior, rightInterior, medians, pairCount: 0 };
  }

  const ensureMask = (arr: Array<Uint8Array | null>, idx: number, len: number): Uint8Array => {
    let m = arr[idx];
    if (!m) {
      m = new Uint8Array(len);
      arr[idx] = m;
    }
    return m;
  };

  // Track which station sides have already been harmonized to a corridor centerline height
  const stationMidX: Array<Float32Array | null> = new Array(pCount).fill(null);
  const stationMidZ: Array<Float32Array | null> = new Array(pCount).fill(null);
  const stationMidW: Array<Float32Array | null> = new Array(pCount).fill(null);
  const stationMaxVertDiff: Array<Float32Array | null> = new Array(pCount).fill(null);
  const stationCorridorCls = new Int32Array(pCount).fill(99);
  const harmonizedProfiles = new Set<number>();

  const accumCenter = (pi: number, k: number, mx: number, mz: number, cls: number, vertDiff = 0) => {
    const n = profiles[pi].count;
    if (!stationMidX[pi]) {
      stationMidX[pi] = new Float32Array(n);
      stationMidZ[pi] = new Float32Array(n);
      stationMidW[pi] = new Float32Array(n);
      stationMaxVertDiff[pi] = new Float32Array(n);
    }
    stationMidX[pi]![k] += mx;
    stationMidZ[pi]![k] += mz;
    stationMidW[pi]![k] += 1;
    if (vertDiff > stationMaxVertDiff[pi]![k]) stationMaxVertDiff[pi]![k] = vertDiff;
    if (cls < stationCorridorCls[pi]) stationCorridorCls[pi] = cls;
    harmonizedProfiles.add(pi);
  };

  const findBestHitForStation = (
    pIdx: number,
    k: number,
    oIdx: number
  ): SegHit | null => {
    const p = profiles[pIdx];
    const o = profiles[oIdx];
    const px = p.xs[k];
    const pz = p.zs[k];
    const k0 = Math.max(0, k - 1);
    const k1 = Math.min(p.count - 1, k + 1);
    const [tx, tz] = unitDir(p.xs[k1] - p.xs[k0], p.zs[k1] - p.zs[k0]);

    let best: SegHit | null = null;
    let bestGap = CORRIDOR_MAX_GAP_M + 0.01;
    const maxCenterDist = p.halfW + o.halfW + CORRIDOR_MAX_GAP_M;

    for (let j = 0; j < o.count - 1; j++) {
      const ax = o.xs[j], az = o.zs[j];
      const bx = o.xs[j + 1], bz = o.zs[j + 1];
      const [odx, odz, olen] = unitDir(bx - ax, bz - az);
      if (olen < 0.05) continue;
      // Check heading alignment (< 20 deg, same or opposite direction)
      const dot = Math.abs(tx * odx + tz * odz);
      if (dot < CORRIDOR_COS_THRESH) continue;

      const t = ((px - ax) * odx + (pz - az) * odz) / olen;
      if (t < -0.05 || t > 1.05) continue;
      const tc = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + odx * olen * tc;
      const qz = az + odz * olen * tc;
      const cd = Math.hypot(qx - px, qz - pz);
      if (cd > maxCenterDist) continue;
      const gap = cd - (p.halfW + o.halfW);
      if (gap > CORRIDOR_MAX_GAP_M || gap >= bestGap) continue;

      // Determine which side of `o` faces `p`
      const oPerpX = o.perpX[j] + (o.perpX[j + 1] - o.perpX[j]) * tc;
      const oPerpZ = o.perpZ[j] + (o.perpZ[j + 1] - o.perpZ[j]) * tc;
      const otherSideIsLeft = (px - qx) * oPerpX + (pz - qz) * oPerpZ >= 0;

      bestGap = gap;
      best = {
        otherProfileIdx: oIdx,
        otherSegIdx: j,
        otherT: tc,
        otherSideIsLeft,
        gapM: Math.max(0, gap),
        cx: 0.5 * (px + qx),
        cz: 0.5 * (pz + qz),
        projX: qx,
        projZ: qz,
      };
    }
    return best;
  };

  // Track pair links so multi-carriageway corridors (e.g. 3-way Autopista Sur) converge to one exact height
  interface PairLink {
    aP: number;
    aK: number;
    bP: number;
    bS: number;
    bT: number;
  }
  const pairLinks: PairLink[] = [];
  interface ValidatedCorridorRun {
    i: number;
    j: number;
    hits: Array<{ k: number; hit: SegHit }>;
  }
  const validatedRuns: ValidatedCorridorRun[] = [];

  let pairCount = 0;

  for (let i = 0; i < pCount; i++) {
    if (!eligible[i]) continue;
    const pi = profiles[i];
    const padI = pi.halfW + CORRIDOR_MAX_GAP_M;

    for (let j = i + 1; j < pCount; j++) {
      if (!eligible[j]) continue;
      const pj = profiles[j];
      // Do not pair the same OSM way with itself
      if (pi.road.osmId === pj.road.osmId) continue;
      // Never harmonize roads on different vertical layers (e.g. L0 ground arterial next to L1 viaduct ramp)
      if (smoothTransitions && (pi.road.layer ?? 0) !== (pj.road.layer ?? 0)) continue;

      const pad = padI + pj.halfW;
      if (
        maxX[i] + pad < minX[j] ||
        maxX[j] + pad < minX[i] ||
        maxZ[i] + pad < minZ[j] ||
        maxZ[j] + pad < minZ[i]
      ) {
        continue;
      }

      // Evaluate parallel overlap length from `i` to `j`
      const hits: Array<SegHit | null> = new Array(pi.count).fill(null);
      let overlapLen = 0;
      let segStart = -1;
      const runs: Array<{ s: number; e: number; len: number }> = [];

      for (let k = 0; k < pi.count; k++) {
        const hit = findBestHitForStation(i, k, j);
        hits[k] = hit;
        if (hit) {
          if (segStart < 0) segStart = k;
          if (k > segStart && hits[k - 1]) {
            overlapLen += pi.dists[k] - pi.dists[k - 1];
          }
        } else if (segStart >= 0) {
          const runLen = pi.dists[k - 1] - pi.dists[segStart];
          if (runLen > 0) runs.push({ s: segStart, e: k - 1, len: runLen });
          segStart = -1;
        }
      }
      if (segStart >= 0) {
        const runLen = pi.dists[pi.count - 1] - pi.dists[segStart];
        if (runLen > 0) runs.push({ s: segStart, e: pi.count - 1, len: runLen });
      }

      if (overlapLen < CORRIDOR_MIN_OVERLAP_M) continue;

      pairCount++;
      const sharedCls = Math.min(pi.road.roadClass, pj.road.roadClass);
      let anyRunAdded = false;
      const liMask = smoothTransitions ? null : ensureMask(leftInterior, i, pi.count);
      const riMask = smoothTransitions ? null : ensureMask(rightInterior, i, pi.count);
      const ljMask = smoothTransitions ? null : ensureMask(leftInterior, j, pj.count);
      const rjMask = smoothTransitions ? null : ensureMask(rightInterior, j, pj.count);

      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        if (run.len < 8.0) continue; // Ignore tiny fringe touches
        const runHits: Array<{ k: number; hit: SegHit }> = [];
        for (let k = run.s; k <= run.e; k++) {
          const h = hits[k];
          if (!h) continue;
          const oj = h.otherSegIdx;
          const o1 = Math.min(pj.count - 1, oj + 1);
          const otherY = pj.ys[oj] + (pj.ys[o1] - pj.ys[oj]) * h.otherT;
          const vertDiff =
            smoothTransitions && sampleRawY
              ? Math.abs(sampleRawY(pi.xs[k], pi.zs[k]) - sampleRawY(h.projX, h.projZ))
              : Math.abs(pi.ys[k] - otherY);
          // On steep hillsides, split-grade dual carriageways sit on separate terraces;
          // forcing them onto a single height creates severe cuts/fills and step cliffs.
          if (smoothTransitions && vertDiff >= fadeEndM) continue;
          runHits.push({ k, hit: h });
          if (!smoothTransitions) {
            const dx = h.projX - pi.xs[k];
            const dz = h.projZ - pi.zs[k];
            const iLeftFacesJ = dx * pi.perpX[k] + dz * pi.perpZ[k] >= 0;
            if (iLeftFacesJ) liMask![k] = 1;
            else riMask![k] = 1;

            // Flag facing side on profile j
            if (h.otherSideIsLeft) {
              ljMask![oj] = 1;
              if (oj + 1 < pj.count) ljMask![oj + 1] = 1;
            } else {
              rjMask![oj] = 1;
              if (oj + 1 < pj.count) rjMask![oj + 1] = 1;
            }
          }

          accumCenter(i, k, h.cx, h.cz, sharedCls, vertDiff);
          accumCenter(j, oj, h.cx, h.cz, sharedCls, vertDiff);
          if (oj + 1 < pj.count) {
            accumCenter(j, oj + 1, h.cx, h.cz, sharedCls, vertDiff);
          }
          pairLinks.push({ aP: i, aK: k, bP: j, bS: oj, bT: h.otherT });
          anyRunAdded = true;
        }
        if (runHits.length >= 2) {
          validatedRuns.push({ i, j, hits: runHits });
        }
      }
      if (smoothTransitions && !anyRunAdded) {
        pairCount--;
      }
    }
  }

  // Harmonize elevations of all corridor stations using the shared corridor centerline heightfield
  // plus iterative partner relaxation so 3+ carriageway corridors share one uniform height.
  const borderLimit = tileSizeM && tileSizeM > 0 ? tileSizeM * 0.5 - borderLockM : Infinity;
  const isLockedStation = (prof: ConformedRoadProfile, k: number) =>
    Math.abs(prof.xs[k]) >= borderLimit || Math.abs(prof.zs[k]) >= borderLimit;

  const baseHeights = new Map<number, Float32Array>();
  harmonizedProfiles.forEach((pi) => {
    const prof = profiles[pi];
    const mxArr = stationMidX[pi];
    const mzArr = stationMidZ[pi];
    const wArr = stationMidW[pi];
    if (!mxArr || !mzArr || !wArr) return;
    const cls = stationCorridorCls[pi] < 99 ? stationCorridorCls[pi] : prof.road.roadClass;
    const arr = new Float32Array(prof.count);
    for (let k = 0; k < prof.count; k++) {
      const w = wArr[k];
      if (w <= 0 || isLockedStation(prof, k)) {
        arr[k] = prof.ys[k];
      } else {
        arr[k] = sampleCorridorHeightY(mxArr[k] / w, mzArr[k] / w, cls) + prof.yOff;
      }
    }
    baseHeights.set(pi, arr);
  });

  // Relax paired station heights toward each other across the entire corridor component
  if (pairLinks.length > 0) {
    const accumY = new Map<number, Float64Array>();
    const accumW = new Map<number, Float64Array>();
    harmonizedProfiles.forEach((pi) => {
      accumY.set(pi, new Float64Array(profiles[pi].count));
      accumW.set(pi, new Float64Array(profiles[pi].count));
    });

    for (let iter = 0; iter < 48; iter++) {
      harmonizedProfiles.forEach((pi) => {
        const ay = accumY.get(pi)!;
        const aw = accumW.get(pi)!;
        ay.fill(0);
        aw.fill(0);
      });

      for (let li = 0; li < pairLinks.length; li++) {
        const link = pairLinks[li];
        const aArr = baseHeights.get(link.aP)!;
        const bArr = baseHeights.get(link.bP)!;
        const b1 = Math.min(bArr.length - 1, link.bS + 1);
        const bVal = bArr[link.bS] * (1 - link.bT) + bArr[b1] * link.bT;
        const aVal = aArr[link.aK];
        const avg = 0.5 * (aVal + bVal);

        const aAy = accumY.get(link.aP)!;
        const aAw = accumW.get(link.aP)!;
        aAy[link.aK] += avg;
        aAw[link.aK] += 1.0;

        const bAy = accumY.get(link.bP)!;
        const bAw = accumW.get(link.bP)!;
        const w0 = 1 - link.bT;
        const w1 = link.bT;
        bAy[link.bS] += avg * w0;
        bAw[link.bS] += w0;
        if (b1 !== link.bS) {
          bAy[b1] += avg * w1;
          bAw[b1] += w1;
        }
      }

      harmonizedProfiles.forEach((pi) => {
        const prof = profiles[pi];
        const wArr = stationMidW[pi]!;
        const cur = baseHeights.get(pi)!;
        const ay = accumY.get(pi)!;
        const aw = accumW.get(pi)!;
        for (let k = 0; k < prof.count; k++) {
          if (wArr[k] <= 0 || isLockedStation(prof, k)) continue;
          if (aw[k] > 1e-6) {
            cur[k] = ay[k] / aw[k];
          }
        }
      });
    }
  }

  const appliedBlends = smoothTransitions ? new Map<number, Float32Array>() : null;

  harmonizedProfiles.forEach((pi) => {
    const prof = profiles[pi];
    const wArr = stationMidW[pi];
    const vdArr = stationMaxVertDiff[pi];
    const cur = baseHeights.get(pi);
    if (!wArr || !cur) return;
    const li = leftInterior[pi];
    const ri = rightInterior[pi];
    let changed = false;

    if (smoothTransitions) {
      // Compute smooth arc-length fade (0 at unmatched/border-locked boundary -> 1 at >= CORRIDOR_TRANSITION_M)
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
      for (let k = 0; k < n; k++) {
        if (isBound(k)) continue;
        const uEdge = Math.max(0, Math.min(1, distToBound[k] / CORRIDOR_TRANSITION_M));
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
      appliedBlends!.set(pi, blendArr);
    } else {
      for (let k = 0; k < prof.count; k++) {
        if (wArr[k] <= 0) continue;
        // Do not alter stations inside the 20 m border lock zone (keeps cross-border heights exact)
        if (isLockedStation(prof, k)) continue;
        const sharedBaseY = cur[k];
        // Flatten facing interior edges to sharedBaseY so paired carriageways meet the median flush;
        // preserve gentle cross-slope on exterior edges.
        const curL = prof.leftYs[k] - prof.ys[k];
        const curR = prof.rightYs[k] - prof.ys[k];
        prof.ys[k] = sharedBaseY;
        prof.leftYs[k] = li && li[k] ? sharedBaseY : sharedBaseY + curL;
        prof.rightYs[k] = ri && ri[k] ? sharedBaseY : sharedBaseY + curR;
        changed = true;
      }
    }

    if (changed) {
      recomputeNormals(prof);
    }
  });

  // In smoothTransitions mode, mark interior masks & flatten facing edges strictly where the
  // two harmonized carriageways actually meet within CORRIDOR_MEDIAN_MAX_DY_M (avoids vertical
  // grass cliffs or missing walls between separate-grade hillside terraces).
  if (smoothTransitions) {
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
        if (isArterialPair && edgeDy <= CORRIDOR_WALL_SUPPRESS_MAX_DY_M) {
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
        if (edgeDy > CORRIDOR_MEDIAN_MAX_DY_M) continue;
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

  // Build median quads strictly from validated corridor runs at the harmonized height
  for (let ri = 0; ri < validatedRuns.length; ri++) {
    const { i, j, hits } = validatedRuns[ri];
    const pi = profiles[i];
    const pj = profiles[j];
    let prev: { ix: number; iy: number; iz: number; ox: number; oy: number; oz: number; gap: number; nx: number; ny: number; nz: number } | null = null;
    for (let hi = 0; hi < hits.length; hi++) {
      const { k, hit } = hits[hi];
      // Skip overlapping carriageways (gap <= 0.1 m)
      if (hit.gapM <= 0.1) {
        prev = null;
        continue;
      }
      const dx = hit.projX - pi.xs[k];
      const dz = hit.projZ - pi.zs[k];
      const iLeft = dx * pi.perpX[k] + dz * pi.perpZ[k] >= 0;
      const ix = pi.xs[k] + (iLeft ? pi.lOffX[k] : pi.rOffX[k]);
      const iz = pi.zs[k] + (iLeft ? pi.lOffZ[k] : pi.rOffZ[k]);
      const iy = iLeft ? pi.leftYs[k] : pi.rightYs[k];

      const o0 = hit.otherSegIdx;
      const o1 = Math.min(pj.count - 1, o0 + 1);
      const t = hit.otherT;
      const olOffX = pj.lOffX[o0] + (pj.lOffX[o1] - pj.lOffX[o0]) * t;
      const olOffZ = pj.lOffZ[o0] + (pj.lOffZ[o1] - pj.lOffZ[o0]) * t;
      const orOffX = pj.rOffX[o0] + (pj.rOffX[o1] - pj.rOffX[o0]) * t;
      const orOffZ = pj.rOffZ[o0] + (pj.rOffZ[o1] - pj.rOffZ[o0]) * t;
      const oLeftY = pj.leftYs[o0] + (pj.leftYs[o1] - pj.leftYs[o0]) * t;
      const oRightY = pj.rightYs[o0] + (pj.rightYs[o1] - pj.rightYs[o0]) * t;
      const ox = hit.projX + (hit.otherSideIsLeft ? olOffX : orOffX);
      const oz = hit.projZ + (hit.otherSideIsLeft ? olOffZ : orOffZ);
      const oy = hit.otherSideIsLeft ? oLeftY : oRightY;

      if (smoothTransitions && Math.abs(iy - oy) > CORRIDOR_MEDIAN_MAX_DY_M) {
        prev = null;
        continue;
      }

      // Median sits 1.5 cm below carriageway edge (flush without z-fighting)
      const cur = {
        ix, iy: iy - 0.015, iz,
        ox, oy: oy - 0.015, oz,
        gap: hit.gapM,
        nx: pi.nxs[k], ny: pi.nys[k], nz: pi.nzs[k],
      };

      if (prev) {
        const avgGap = 0.5 * (prev.gap + cur.gap);
        medians.push({
          kind: avgGap >= CORRIDOR_GRASS_MEDIAN_MIN_M ? 'grass' : 'concrete',
          x0: prev.ix, y0: prev.iy, z0: prev.iz,
          x1: cur.ix, y1: cur.iy, z1: cur.iz,
          x2: cur.ox, y2: cur.oy, z2: cur.oz,
          x3: prev.ox, y3: prev.oy, z3: prev.oz,
          nx: 0.5 * (prev.nx + cur.nx),
          ny: 0.5 * (prev.ny + cur.ny),
          nz: 0.5 * (prev.nz + cur.nz),
        });
      }
      prev = cur;
    }
  }

  return { leftInterior, rightInterior, medians, pairCount };
}

/**
 * Deterministically trims the facing lateral edge of overlapping parallel or low-angle converging
 * same-layer vehicular carriageways (both at-grade roads AND twin bridges) to their shared
 * proportional boundary plane, eliminating same-layer asphalt overlaps (I4) while preserving
 * exact junction mouth locking and order-independent cross-border symmetry.
 */
export function trimOverlappingSameLayerCarriageways(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings?: ReadonlyArray<{ startJunction: unknown | null; endJunction: unknown | null; startLeg: unknown | null; endLeg: unknown | null }>,
  corridorInfo?: CorridorAnalysisResult | null,
  minDot = 0.65,
  smoothTrim = false,
  onModified?: (p: ConformedRoadProfile) => void,
  syncJunctionPolys = true
): number {
  const n = profiles.length;
  if (n < 2) return 0;

  const minX = new Float32Array(n);
  const maxX = new Float32Array(n);
  const minZ = new Float32Array(n);
  const maxZ = new Float32Array(n);
  const elig = new Uint8Array(n);

  const origLMag: Array<Float32Array | null> = new Array(n).fill(null);
  const origRMag: Array<Float32Array | null> = new Array(n).fill(null);
  const capLMag: Array<Float32Array | null> = new Array(n).fill(null);
  const capRMag: Array<Float32Array | null> = new Array(n).fill(null);
  const seamLYSum: Array<Float32Array | null> | null = smoothTrim ? new Array(n).fill(null) : null;
  const seamLYCnt: Array<Uint16Array | null> | null = smoothTrim ? new Array(n).fill(null) : null;
  const seamRYSum: Array<Float32Array | null> | null = smoothTrim ? new Array(n).fill(null) : null;
  const seamRYCnt: Array<Uint16Array | null> | null = smoothTrim ? new Array(n).fill(null) : null;
  const touched: Uint8Array | null = smoothTrim ? new Uint8Array(n) : null;

  for (let i = 0; i < n; i++) {
    const p = profiles[i];
    if (p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    elig[i] = 1;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const lm = new Float32Array(p.count);
    const rm = new Float32Array(p.count);
    const cl = new Float32Array(p.count);
    const cr = new Float32Array(p.count);
    for (let k = 0; k < p.count; k++) {
      const x = p.xs[k];
      const z = p.zs[k];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      const mL = Math.hypot(p.lOffX[k], p.lOffZ[k]);
      const mR = Math.hypot(p.rOffX[k], p.rOffZ[k]);
      lm[k] = mL;
      rm[k] = mR;
      cl[k] = mL;
      cr[k] = mR;
    }
    minX[i] = x0;
    maxX[i] = x1;
    minZ[i] = z0;
    maxZ[i] = z1;
    origLMag[i] = lm;
    origRMag[i] = rm;
    capLMag[i] = cl;
    capRMag[i] = cr;
    if (smoothTrim && seamLYSum && seamLYCnt && seamRYSum && seamRYCnt) {
      seamLYSum[i] = new Float32Array(p.count);
      seamLYCnt[i] = new Uint16Array(p.count);
      seamRYSum[i] = new Float32Array(p.count);
      seamRYCnt[i] = new Uint16Array(p.count);
    }
  }

  const trimOneWay = (i: number, j: number) => {
    const pi = profiles[i];
    const pj = profiles[j];
    const bindI = bindings?.[i];
    const bindJ = bindings?.[j];
    const hasStartJI = Boolean(bindI?.startJunction && bindI?.startLeg);
    const hasEndJI = Boolean(bindI?.endJunction && bindI?.endLeg);
    const sharesStartJ = Boolean(
      hasStartJI &&
      bindJ &&
      (bindJ.startJunction === bindI!.startJunction || bindJ.endJunction === bindI!.startJunction)
    );
    const sharesEndJ = Boolean(
      hasEndJI &&
      bindJ &&
      (bindJ.startJunction === bindI!.endJunction || bindJ.endJunction === bindI!.endJunction)
    );
    const sharesAnyJ = sharesStartJ || sharesEndJ;
    const oLMagI = origLMag[i]!;
    const oRMagI = origRMag[i]!;
    const oLMagJ = origLMag[j]!;
    const oRMagJ = origRMag[j]!;
    const cLMagI = capLMag[i]!;
    const cRMagI = capRMag[i]!;

    for (let k = 0; k < pi.count; k++) {
      if (!smoothTrim) {
        if ((k === 0 && hasStartJI) || (k === pi.count - 1 && hasEndJI)) continue;
      }
      const px = pi.xs[k];
      const pz = pi.zs[k];
      const py = pi.ys[k];
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(pi.count - 1, k + 1);
      const [tx, tz] = unitDir(pi.xs[k1] - pi.xs[k0], pi.zs[k1] - pi.zs[k0]);
      const pPerpX = pi.perpX[k];
      const pPerpZ = pi.perpZ[k];

      let bestSmoothSeg = -1;
      let bestSmoothExtM = Infinity;
      let bestSmoothCd = Infinity;
      let bestSmoothTc = 0;
      let bestSmoothIFacesLeft = false;
      let bestSmoothJFacesLeft = false;
      let bestSmoothAllowed = Infinity;
      let bestSmoothQy = py;
      let bestSmoothDot = 0;

      for (let s = 0; s < pj.count - 1; s++) {
        const ax = pj.xs[s];
        const az = pj.zs[s];
        const bx = pj.xs[s + 1];
        const bz = pj.zs[s + 1];
        const [odx, odz, olen] = unitDir(bx - ax, bz - az);
        if (olen < 0.05) continue;
        // Only trim parallel or low-angle converging carriageways (never perpendicular crossings)
        const dot = Math.abs(tx * odx + tz * odz);
        if (dot < minDot) continue;

        const t = ((px - ax) * odx + (pz - az) * odz) / olen;
        if (!smoothTrim) {
          if (t < -0.05 || t > 1.05) continue;
          const tc = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax + odx * olen * tc;
          const qz = az + odz * olen * tc;
          const qy = pj.ys[s] * (1 - tc) + pj.ys[s + 1] * tc;
          // Same-layer vertical tolerance (matches I4's 1.5 m window with margin)
          if (Math.abs(py - qy) > 1.8) continue;

          const vx = qx - px;
          const vz = qz - pz;
          const cd = Math.hypot(vx, vz);
          if (cd < 0.5) continue;

          // Which side of pi faces pj?
          const iFacesLeft = vx * pPerpX + vz * pPerpZ >= 0;
          const iCurMag = iFacesLeft ? oLMagI[k] : oRMagI[k];
          // Which side of pj faces pi?
          const jPerpX = pj.perpX[s] * (1 - tc) + pj.perpX[s + 1] * tc;
          const jPerpZ = pj.perpZ[s] * (1 - tc) + pj.perpZ[s + 1] * tc;
          const jFacesLeft = -vx * jPerpX - vz * jPerpZ >= 0;
          const jCurMag = jFacesLeft
            ? oLMagJ[s] * (1 - tc) + oLMagJ[s + 1] * tc
            : oRMagJ[s] * (1 - tc) + oRMagJ[s + 1] * tc;

          const sumMag = iCurMag + jCurMag;
          if (sumMag <= cd + 0.02) continue;

          // Project onto perpendicular normal between the two parallel carriageways
          // Proportional split avoids starving wide carriageways and is symmetric between i and j.
          const allowedMag = Math.max(0.9, (iCurMag * cd) / sumMag - 0.06);
          if (iFacesLeft) {
            if (allowedMag < cLMagI[k]) {
              cLMagI[k] = allowedMag;
              if (corridorInfo) {
                let mask = corridorInfo.leftInterior[i];
                if (!mask) {
                  mask = new Uint8Array(pi.count);
                  corridorInfo.leftInterior[i] = mask;
                }
                mask[k] = 1;
              }
            }
          } else {
            if (allowedMag < cRMagI[k]) {
              cRMagI[k] = allowedMag;
              if (corridorInfo) {
                let mask = corridorInfo.rightInterior[i];
                if (!mask) {
                  mask = new Uint8Array(pi.count);
                  corridorInfo.rightInterior[i] = mask;
                }
                mask[k] = 1;
              }
            }
          }
        } else {
          // Smooth experimental trim:
          // - True perpendicular distance to segment line (no endpoint Euclidean inflation)
          // - Symmetric untrimmed halfW ratio with 0 m seam gap (no 12 cm crack)
          // - Allow longitudinal overshoot for parallel sibling legs sharing a junction
          const isStaggeredEnd =
            sharesAnyJ &&
            dot >= 0.80 &&
            ((s === 0 && t < 0) || (s === pj.count - 2 && t > 1));
          const maxStaggerM = sharesAnyJ ? Math.max(3.5, (pi.halfW + pj.halfW) * 1.4) : 3.5;
          const extM = t < 0 ? -t * olen : t > 1 ? (t - 1) * olen : 0;
          if (extM > (isStaggeredEnd ? maxStaggerM : 0.25)) continue;

          const tc = t < 0 ? 0 : t > 1 ? 1 : t;
          const qy = pj.ys[s] * (1 - tc) + pj.ys[s + 1] * tc;

          // Perpendicular vector from pi(px,pz) onto line of segment s
          const qLineX = ax + odx * olen * t;
          const qLineZ = az + odz * olen * t;
          const vx = qLineX - px;
          const vz = qLineZ - pz;
          const perpDist = Math.hypot(vx, vz);
          if (perpDist < 0.5) continue;

          const iFacesLeft = vx * pPerpX + vz * pPerpZ >= 0;
          const jPerpX = pj.perpX[s] * (1 - tc) + pj.perpX[s + 1] * tc;
          const jPerpZ = pj.perpZ[s] * (1 - tc) + pj.perpZ[s + 1] * tc;
          const jFacesLeft = -vx * jPerpX - vz * jPerpZ >= 0;
          if (Math.abs(py - qy) > 1.8) {
            const iEdgeY = iFacesLeft ? pi.leftYs[k] : pi.rightYs[k];
            const jEdgeY = jFacesLeft
              ? pj.leftYs[s] * (1 - tc) + pj.leftYs[s + 1] * tc
              : pj.rightYs[s] * (1 - tc) + pj.rightYs[s + 1] * tc;
            if (Math.abs(iEdgeY - jEdgeY) > 1.6) continue;
          }

          // Require true half-width overlap using actual current edge magnitudes (respects degree-2 tapers)
          const iCurHalf = iFacesLeft ? oLMagI[k] : oRMagI[k];
          const jCurHalf = jFacesLeft
            ? oLMagJ[s] * (1 - tc) + oLMagJ[s + 1] * tc
            : oRMagJ[s] * (1 - tc) + oRMagJ[s + 1] * tc;
          const sumHalf = iCurHalf + jCurHalf;
          if (sumHalf <= perpDist + 0.02) continue;

          // Avoid trimming a junction mouth against a different non-parallel leg
          if ((k === 0 && hasStartJI) || (k === pi.count - 1 && hasEndJI)) {
            if (dot < 0.80) continue;
          }

          // Solve along pi's actual offset ray (handles angled converging roads & skewed junction cuts)
          // so r * projI / iCurHalf == (perpDist - r * projJ) / jCurHalf.
          const iOffX = iFacesLeft ? pi.lOffX[k] : pi.rOffX[k];
          const iOffZ = iFacesLeft ? pi.lOffZ[k] : pi.rOffZ[k];
          const iOffLen = Math.hypot(iOffX, iOffZ);
          let rawAllowed = (iCurHalf * perpDist) / sumHalf;
          if (iOffLen > 1e-4 && perpDist > 1e-4) {
            const uix = iOffX / iOffLen;
            const uiz = iOffZ / iOffLen;
            const iSign = iFacesLeft ? 1 : -1;
            const nTowardJX = pPerpX * iSign;
            const nTowardJZ = pPerpZ * iSign;
            const projI = uix * nTowardJX + uiz * nTowardJZ;
            const projJ = (uix * vx + uiz * vz) / perpDist;
            const denom = jCurHalf * projI + iCurHalf * projJ;
            if (projI > 0.25 && projJ > 0.25 && denom > 1e-4) {
              rawAllowed = (iCurHalf * perpDist) / denom;
            }
          }
          const allowedMag = Math.max(0.9, rawAllowed + 0.004);
          // Prefer exact longitudinal overlap (extM === 0), then smallest perpendicular distance
          if (
            extM < bestSmoothExtM - 0.01 ||
            (Math.abs(extM - bestSmoothExtM) <= 0.01 && perpDist < bestSmoothCd)
          ) {
            bestSmoothSeg = s;
            bestSmoothExtM = extM;
            bestSmoothCd = perpDist;
            bestSmoothTc = tc;
            bestSmoothIFacesLeft = iFacesLeft;
            bestSmoothJFacesLeft = jFacesLeft;
            bestSmoothAllowed = allowedMag;
            bestSmoothQy = qy;
            bestSmoothDot = dot;
          }
        }
      }

      if (smoothTrim && bestSmoothSeg >= 0) {
        const s = bestSmoothSeg;
        const tc = bestSmoothTc;
        const iFacesLeft = bestSmoothIFacesLeft;
        const jFacesLeft = bestSmoothJFacesLeft;
        const allowedMag = bestSmoothAllowed;
        const iOrigMag = iFacesLeft ? oLMagI[k] : oRMagI[k];
        const jOrigMag = jFacesLeft
          ? oLMagJ[s] * (1 - tc) + oLMagJ[s + 1] * tc
          : oRMagJ[s] * (1 - tc) + oRMagJ[s + 1] * tc;
        const jAllowed = Math.max(0.9, (jOrigMag * bestSmoothCd) / Math.max(1e-3, iOrigMag + jOrigMag));
        const iSc = iOrigMag > 1e-4 ? Math.min(1, allowedMag / iOrigMag) : 1;
        const jSc = jOrigMag > 1e-4 ? Math.min(1, jAllowed / jOrigMag) : 1;
        const iOrigEdgeY = iFacesLeft ? pi.leftYs[k] : pi.rightYs[k];
        const jOrigEdgeY = jFacesLeft
          ? pj.leftYs[s] * (1 - tc) + pj.leftYs[s + 1] * tc
          : pj.rightYs[s] * (1 - tc) + pj.rightYs[s + 1] * tc;
        const iTrimY = pi.ys[k] + (iOrigEdgeY - pi.ys[k]) * iSc;
        const jTrimY = bestSmoothQy + (jOrigEdgeY - bestSmoothQy) * jSc;
        let seamY = 0.5 * (iTrimY + jTrimY);

        // When a station sits on a junction shared with the parallel sibling (or along the staggered
        // chord between the two junction cuts), keep its trimmed seam edge flush with the junction plane.
        type JunctionPlaneLike = {
          surfaceY?: number;
          planeSlopeX?: number;
          planeSlopeZ?: number;
          centerX?: number;
          centerZ?: number;
          corners?: Array<{ legIndexA: number; legIndexB: number; ptsX: number[]; ptsZ: number[] }>;
          legs?: Array<unknown>;
        };
        let sharedPlaneJ: JunctionPlaneLike | null = null;
        if (k === 0 && sharesStartJ) {
          sharedPlaneJ = bindI!.startJunction as JunctionPlaneLike;
        } else if (k === pi.count - 1 && sharesEndJ) {
          sharedPlaneJ = bindI!.endJunction as JunctionPlaneLike;
        } else if (bestSmoothExtM > 0.25 && sharesAnyJ) {
          if (s === 0 && bindJ?.startJunction && (bindJ.startJunction === bindI?.startJunction || bindJ.startJunction === bindI?.endJunction)) {
            sharedPlaneJ = bindJ.startJunction as JunctionPlaneLike;
          } else if (s === pj.count - 2 && bindJ?.endJunction && (bindJ.endJunction === bindI?.startJunction || bindJ.endJunction === bindI?.endJunction)) {
            sharedPlaneJ = bindJ.endJunction as JunctionPlaneLike;
          }
        }
        // In the staggered overlap zone between two sibling legs sharing a junction,
        // the facing road edge should hug the junction corner chord connecting those two legs
        // rather than cutting inside past the chord to an extrapolated centerline behind the other leg.
        let effectiveAllowed = allowedMag;
        if (k > 0 && k < pi.count - 1 && bestSmoothExtM > 0.25 && sharesAnyJ && sharedPlaneJ?.corners && sharedPlaneJ?.legs) {
          const iLeg =
            sharedPlaneJ === bindI?.startJunction
              ? bindI?.startLeg
              : sharedPlaneJ === bindI?.endJunction
                ? bindI?.endLeg
                : null;
          const jLeg =
            sharedPlaneJ === bindJ?.startJunction
              ? bindJ?.startLeg
              : sharedPlaneJ === bindJ?.endJunction
                ? bindJ?.endLeg
                : null;
          const iLegIdx = iLeg ? sharedPlaneJ.legs.indexOf(iLeg) : -1;
          const jLegIdx = jLeg ? sharedPlaneJ.legs.indexOf(jLeg) : -1;
          if (iLegIdx >= 0 && jLegIdx >= 0) {
            const rayOx = pi.xs[k];
            const rayOz = pi.zs[k];
            const offX = iFacesLeft ? pi.lOffX[k] : pi.rOffX[k];
            const offZ = iFacesLeft ? pi.lOffZ[k] : pi.rOffZ[k];
            const offLen = Math.hypot(offX, offZ);
            if (offLen > 1e-4) {
              const rdx = offX / offLen;
              const rdz = offZ / offLen;
              for (let ci = 0; ci < sharedPlaneJ.corners.length; ci++) {
                const corner = sharedPlaneJ.corners[ci];
                const matchPair =
                  (corner.legIndexA === iLegIdx && corner.legIndexB === jLegIdx) ||
                  (corner.legIndexA === jLegIdx && corner.legIndexB === iLegIdx);
                if (!matchPair || corner.ptsX.length < 2) continue;
                const ax = corner.ptsX[0];
                const az = corner.ptsZ[0];
                let bx = corner.ptsX[corner.ptsX.length - 1];
                let bz = corner.ptsZ[corner.ptsZ.length - 1];
                let cAx = ax;
                let cAz = az;
                const jEndIdx = s === 0 ? 0 : pj.count - 1;
                const jEndOx = jFacesLeft ? pj.lOffX[jEndIdx] : pj.rOffX[jEndIdx];
                const jEndOz = jFacesLeft ? pj.lOffZ[jEndIdx] : pj.rOffZ[jEndIdx];
                const jRawEndX = pj.xs[jEndIdx] + jEndOx;
                const jRawEndZ = pj.zs[jEndIdx] + jEndOz;
                const jEstEndX = pj.xs[jEndIdx] + jEndOx * jSc;
                const jEstEndZ = pj.zs[jEndIdx] + jEndOz * jSc;
                if (Math.hypot(bx - jRawEndX, bz - jRawEndZ) < 0.15) {
                  bx = jEstEndX;
                  bz = jEstEndZ;
                } else if (Math.hypot(cAx - jRawEndX, cAz - jRawEndZ) < 0.15) {
                  cAx = jEstEndX;
                  cAz = jEstEndZ;
                }
                const sdx = bx - cAx;
                const sdz = bz - cAz;
                const denom = rdx * sdz - rdz * sdx;
                if (Math.abs(denom) > 1e-6) {
                  const qpx = cAx - rayOx;
                  const qpz = cAz - rayOz;
                  const tRay = (qpx * sdz - qpz * sdx) / denom;
                  const uSeg = (qpx * rdz - qpz * rdx) / denom;
                  if (uSeg >= -0.05 && uSeg <= 1.05 && tRay >= 0.9) {
                    const chordAllowed = Math.min(iOrigMag, Math.max(0.9, tRay + 0.02));
                    if (chordAllowed > effectiveAllowed) {
                      effectiveAllowed = chordAllowed;
                    }
                  }
                }
              }
            }
          }
        }
        const effISc = iOrigMag > 1e-4 ? Math.min(1, effectiveAllowed / iOrigMag) : 1;
        if (
          sharedPlaneJ &&
          typeof sharedPlaneJ.surfaceY === 'number' &&
          typeof sharedPlaneJ.planeSlopeX === 'number' &&
          typeof sharedPlaneJ.planeSlopeZ === 'number' &&
          typeof sharedPlaneJ.centerX === 'number' &&
          typeof sharedPlaneJ.centerZ === 'number'
        ) {
          const ex = pi.xs[k] + (iFacesLeft ? pi.lOffX[k] : pi.rOffX[k]) * effISc;
          const ez = pi.zs[k] + (iFacesLeft ? pi.lOffZ[k] : pi.rOffZ[k]) * effISc;
          seamY =
            sharedPlaneJ.surfaceY +
            sharedPlaneJ.planeSlopeX * (ex - sharedPlaneJ.centerX) +
            sharedPlaneJ.planeSlopeZ * (ez - sharedPlaneJ.centerZ);
        }

        if (iFacesLeft) {
          if (effectiveAllowed < cLMagI[k] + 0.01) {
            if (effectiveAllowed < cLMagI[k]) cLMagI[k] = effectiveAllowed;
            if (bestSmoothDot >= 0.85 && Math.abs(py - bestSmoothQy) <= 1.8 && seamLYSum && seamLYCnt) {
              seamLYSum[i]![k] += seamY;
              seamLYCnt[i]![k]++;
            }
            if (corridorInfo) {
              let mask = corridorInfo.leftInterior[i];
              if (!mask) {
                mask = new Uint8Array(pi.count);
                corridorInfo.leftInterior[i] = mask;
              }
              mask[k] = 1;
            }
          }
        } else {
          if (effectiveAllowed < cRMagI[k] + 0.01) {
            if (effectiveAllowed < cRMagI[k]) cRMagI[k] = effectiveAllowed;
            if (bestSmoothDot >= 0.85 && Math.abs(py - bestSmoothQy) <= 1.8 && seamRYSum && seamRYCnt) {
              seamRYSum[i]![k] += seamY;
              seamRYCnt[i]![k]++;
            }
            if (corridorInfo) {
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
    }
  };

  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const pi = profiles[i];
    const padI = pi.halfW + 1.5;
    for (let j = i + 1; j < n; j++) {
      if (!elig[j]) continue;
      const pj = profiles[j];
      if (pi.isBridge !== pj.isBridge) continue;
      if (pi.road.osmId === pj.road.osmId) continue;
      const pad = padI + pj.halfW;
      if (
        maxX[i] + pad < minX[j] ||
        maxX[j] + pad < minX[i] ||
        maxZ[i] + pad < minZ[j] ||
        maxZ[j] + pad < minZ[i]
      ) {
        continue;
      }
      trimOneWay(i, j);
      trimOneWay(j, i);
    }
  }

  let trimmedStations = 0;
  for (let i = 0; i < n; i++) {
    if (!elig[i]) continue;
    const p = profiles[i];
    const oL = origLMag[i]!;
    const oR = origRMag[i]!;
    const cL = capLMag[i]!;
    const cR = capRMag[i]!;
    const lSum = seamLYSum?.[i];
    const lCnt = seamLYCnt?.[i];
    const rSum = seamRYSum?.[i];
    const rCnt = seamRYCnt?.[i];
    const syncJunctionVertex = (k: number, oldOx: number, oldOz: number, newOx: number, newOz: number) => {
      if (!smoothTrim || !syncJunctionPolys) return;
      const bindI = bindings?.[i];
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
    };
    for (let k = 0; k < p.count; k++) {
      if (cL[k] < oL[k] - 0.01 && oL[k] > 1e-4) {
        const sc = cL[k] / oL[k];
        const oldOx = p.lOffX[k];
        const oldOz = p.lOffZ[k];
        p.lOffX[k] *= sc;
        p.lOffZ[k] *= sc;
        if (k === 0 || k === p.count - 1) {
          syncJunctionVertex(k, oldOx, oldOz, p.lOffX[k], p.lOffZ[k]);
        }
        if (smoothTrim && lCnt && lSum && lCnt[k] > 0) {
          p.leftYs[k] = lSum[k] / lCnt[k];
        } else if (smoothTrim) {
          p.leftYs[k] = p.ys[k] + (p.leftYs[k] - p.ys[k]) * sc;
        }
        if (touched) touched[i] = 1;
        trimmedStations++;
      }
      if (cR[k] < oR[k] - 0.01 && oR[k] > 1e-4) {
        const sc = cR[k] / oR[k];
        const oldOx = p.rOffX[k];
        const oldOz = p.rOffZ[k];
        p.rOffX[k] *= sc;
        p.rOffZ[k] *= sc;
        if (k === 0 || k === p.count - 1) {
          syncJunctionVertex(k, oldOx, oldOz, p.rOffX[k], p.rOffZ[k]);
        }
        if (smoothTrim && rCnt && rSum && rCnt[k] > 0) {
          p.rightYs[k] = rSum[k] / rCnt[k];
        } else if (smoothTrim) {
          p.rightYs[k] = p.ys[k] + (p.rightYs[k] - p.ys[k]) * sc;
        }
        if (touched) touched[i] = 1;
        trimmedStations++;
      }
    }
    if (smoothTrim && touched && touched[i] && onModified) {
      onModified(p);
    }
  }
  return trimmedStations;
}

