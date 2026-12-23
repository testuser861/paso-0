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
  borderLockM = 20.0
): CorridorAnalysisResult {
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
  const stationCorridorCls = new Int32Array(pCount).fill(99);
  const harmonizedProfiles = new Set<number>();

  const accumCenter = (pi: number, k: number, mx: number, mz: number, cls: number) => {
    const n = profiles[pi].count;
    if (!stationMidX[pi]) {
      stationMidX[pi] = new Float32Array(n);
      stationMidZ[pi] = new Float32Array(n);
      stationMidW[pi] = new Float32Array(n);
    }
    stationMidX[pi]![k] += mx;
    stationMidZ[pi]![k] += mz;
    stationMidW[pi]![k] += 1;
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
      const liMask = ensureMask(leftInterior, i, pi.count);
      const riMask = ensureMask(rightInterior, i, pi.count);
      const ljMask = ensureMask(leftInterior, j, pj.count);
      const rjMask = ensureMask(rightInterior, j, pj.count);

      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        if (run.len < 8.0) continue; // Ignore tiny fringe touches
        const runHits: Array<{ k: number; hit: SegHit }> = [];
        for (let k = run.s; k <= run.e; k++) {
          const h = hits[k];
          if (!h) continue;
          runHits.push({ k, hit: h });
          const dx = h.projX - pi.xs[k];
          const dz = h.projZ - pi.zs[k];
          const iLeftFacesJ = dx * pi.perpX[k] + dz * pi.perpZ[k] >= 0;
          if (iLeftFacesJ) liMask[k] = 1;
          else riMask[k] = 1;

          // Flag facing side on profile j
          const oj = h.otherSegIdx;
          if (h.otherSideIsLeft) {
            ljMask[oj] = 1;
            if (oj + 1 < pj.count) ljMask[oj + 1] = 1;
          } else {
            rjMask[oj] = 1;
            if (oj + 1 < pj.count) rjMask[oj + 1] = 1;
          }

          accumCenter(i, k, h.cx, h.cz, sharedCls);
          accumCenter(j, oj, h.cx, h.cz, sharedCls);
          if (oj + 1 < pj.count) {
            accumCenter(j, oj + 1, h.cx, h.cz, sharedCls);
          }
          pairLinks.push({ aP: i, aK: k, bP: j, bS: oj, bT: h.otherT });
        }
        if (runHits.length >= 2) {
          validatedRuns.push({ i, j, hits: runHits });
        }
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

  harmonizedProfiles.forEach((pi) => {
    const prof = profiles[pi];
    const wArr = stationMidW[pi];
    const cur = baseHeights.get(pi);
    if (!wArr || !cur) return;
    const li = leftInterior[pi];
    const ri = rightInterior[pi];
    let changed = false;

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

    if (changed) {
      recomputeNormals(prof);
    }
  });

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
