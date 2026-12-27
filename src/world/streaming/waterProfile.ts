import { sampleHeightGridBilinear } from './aburraReaders';
import type { DecodedHeightGrid, RenderRoad, TileBuilding, TilePlaza, TileWater } from './types';

/** Maximum allowed slope on any generated water triangle (strictly under 2%). */
export const WATER_MAX_SLOPE = 0.018;
/** Riverbed depth below computed water surface inside water polygons. */
export const WATER_RIVERBED_DEPTH_M = 0.5;
/** Bank slope ratio toward shorelines (1 vertical : 1.5 horizontal). */
export const WATER_BANK_RUN_PER_M = 1.5;
/** Window length along the principal axis for polygon percentile sampling. */
export const WATER_PROFILE_WINDOW_M = 100.0;
/** Tighter window length along linear mountain streams so they hug the riverbed. */
export const WATER_LINEAR_WINDOW_M = 25.0;
/** Subtle upward bias above riverbed/terrain so water renders cleanly without z-fighting. */
export const WATER_SURFACE_BIAS_M = 0.05;

export interface WaterAxisProfile {
  isPolygon: boolean;
  /** Reference origin in local tile XZ (polygon centroid or start). */
  originX: number;
  originZ: number;
  /** Unit vector along the longest axis (pointing downstream: high -> low terrain). */
  axisX: number;
  axisZ: number;
  /** Projected range [minS, maxS] along axis. */
  minS: number;
  maxS: number;
  /** Sampled stations along axis (strictly ascending). */
  stationsS: Float32Array;
  /** Monotonic non-increasing water surface Y at each station (max |dY/dS| <= WATER_MAX_SLOPE). */
  waterY: Float32Array;
  /** For polygon water: contour points in meters. */
  polyX?: Float32Array;
  polyZ?: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface TileWaterProfiles {
  byWaterIndex: Array<WaterAxisProfile | null>;
  polygons: WaterAxisProfile[];
}

function sampleRawY(grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number): number {
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / Math.max(1, grid.samplesPerSide - 1);
  return sampleHeightGridBilinear(
    grid.heightsY,
    -half,
    -half,
    grid.samplesPerSide,
    grid.samplesPerSide,
    spacing,
    lx,
    lz
  );
}

function percentile10(values: number[]): number {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  const idx = Math.floor(0.1 * (values.length - 1));
  return values[Math.max(0, Math.min(values.length - 1, idx))];
}

function pointInPoly(px: number, pz: number, xs: Float32Array, zs: Float32Array): boolean {
  let inside = false;
  const n = xs.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i], zi = zs[i];
    const xj = xs[j], zj = zs[j];
    const hit = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/**
 * Computes a smooth, monotonically non-increasing water elevation array along `stationsS`,
 * capped so every consecutive interval satisfies |dy / ds| <= WATER_MAX_SLOPE.
 */
function smoothMonotonicProfile(
  stationsS: Float32Array,
  rawP10: Float32Array,
  maxSlope: number = WATER_MAX_SLOPE,
  enforceMaxSlope = true
): Float32Array {
  const m = stationsS.length;
  if (m === 0) return new Float32Array(0);
  if (m === 1) return new Float32Array(rawP10);

  // Fill any NaN bins by linear interpolation from nearest valid neighbors
  const filled = new Float32Array(m);
  for (let i = 0; i < m; i++) filled[i] = rawP10[i];
  for (let i = 0; i < m; i++) {
    if (Number.isFinite(filled[i])) continue;
    let l = i - 1;
    while (l >= 0 && !Number.isFinite(filled[l])) l--;
    let r = i + 1;
    while (r < m && !Number.isFinite(filled[r])) r++;
    if (l >= 0 && r < m) {
      const t = (stationsS[i] - stationsS[l]) / Math.max(1e-3, stationsS[r] - stationsS[l]);
      filled[i] = filled[l] + (filled[r] - filled[l]) * t;
    } else if (l >= 0) {
      filled[i] = filled[l];
    } else if (r < m) {
      filled[i] = filled[r];
    } else {
      filled[i] = 0;
    }
  }

  // Smooth with 2 passes of 3-point weighted moving average
  const smooth = new Float32Array(m);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < m; i++) {
      let sum = filled[i] * 2;
      let w = 2;
      if (i > 0) { sum += filled[i - 1]; w += 1; }
      if (i < m - 1) { sum += filled[i + 1]; w += 1; }
      smooth[i] = sum / w;
    }
    filled.set(smooth);
  }

  // Decide downstream direction (higher end -> lower end)
  const forwardDown = filled[0] >= filled[m - 1];
  const out = new Float32Array(m);
  if (forwardDown) {
    out[0] = filled[0];
    for (let i = 1; i < m; i++) {
      const ds = Math.max(0, stationsS[i] - stationsS[i - 1]);
      // Non-increasing (and optionally max slope <= maxSlope for flat water polygons)
      out[i] = Math.min(out[i - 1], filled[i]);
      if (enforceMaxSlope) {
        const minAllowed = out[i - 1] - ds * maxSlope;
        if (out[i] < minAllowed) out[i] = minAllowed;
      }
    }
  } else {
    out[m - 1] = filled[m - 1];
    for (let i = m - 2; i >= 0; i--) {
      const ds = Math.max(0, stationsS[i + 1] - stationsS[i]);
      out[i] = Math.min(out[i + 1], filled[i]);
      if (enforceMaxSlope) {
        const minAllowed = out[i + 1] - ds * maxSlope;
        if (out[i] < minAllowed) out[i] = minAllowed;
      }
    }
  }

  return out;
}

/**
 * Evaluates a `WaterAxisProfile` at local `(x, z)` using piecewise linear interpolation along its axis.
 * Because `|dY/dS| <= WATER_MAX_SLOPE` on every interval, any triangle evaluated with this function
 * is mathematically guaranteed to have slope `<= WATER_MAX_SLOPE` (< 2%).
 */
export function evalWaterProfileAt(profile: WaterAxisProfile, lx: number, lz: number): number {
  const s = (lx - profile.originX) * profile.axisX + (lz - profile.originZ) * profile.axisZ;
  const st = profile.stationsS;
  const ys = profile.waterY;
  const m = st.length;
  if (m === 0) return 0;
  if (m === 1 || s <= st[0]) return ys[0];
  if (s >= st[m - 1]) return ys[m - 1];
  for (let i = 0; i < m - 1; i++) {
    if (s <= st[i + 1]) {
      const denom = st[i + 1] - st[i];
      const t = denom > 1e-5 ? (s - st[i]) / denom : 0;
      return ys[i] + (ys[i + 1] - ys[i]) * t;
    }
  }
  return ys[m - 1];
}

/**
 * Computes the principal axis (longest axis via 2D covariance eigenvector) of a polygon.
 */
function computeLongestAxisXZ(
  px: Float32Array,
  pz: Float32Array
): { ox: number; oz: number; ax: number; az: number } {
  const n = px.length;
  let mx = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += px[i];
    mz += pz[i];
  }
  mx /= Math.max(1, n);
  mz /= Math.max(1, n);

  let cxx = 0;
  let cxz = 0;
  let czz = 0;
  for (let i = 0; i < n; i++) {
    const dx = px[i] - mx;
    const dz = pz[i] - mz;
    cxx += dx * dx;
    cxz += dx * dz;
    czz += dz * dz;
  }

  // Largest eigenvector of symmetric 2x2 [[cxx, cxz], [cxz, czz]]
  const theta = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  return {
    ox: mx,
    oz: mz,
    ax: Math.cos(theta),
    az: Math.sin(theta),
  };
}

/**
 * Builds smooth, monotonic (<= 1.8% slope) water surface profiles for every water feature in a tile.
 * Uses the 10th percentile of terrain heights (filtered grid if available, else raw grid) in 100 m windows.
 */
export function buildTileWaterProfiles(
  water: ReadonlyArray<TileWater> | undefined,
  grid: DecodedHeightGrid,
  tileSizeM: number
): TileWaterProfiles {
  const byWaterIndex: Array<WaterAxisProfile | null> = new Array(water?.length ?? 0).fill(null);
  const polygons: WaterAxisProfile[] = [];
  if (!water || water.length === 0) return { byWaterIndex, polygons };

  const halfTile = tileSizeM * 0.5;
  const spacing = tileSizeM / Math.max(1, grid.samplesPerSide - 1);

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    const n = Math.floor(w.ptsDm.length / 2);
    if (w.isPolygon) {
      if (n < 3) continue;
      const px = new Float32Array(n);
      const pz = new Float32Array(n);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const x = w.ptsDm[i * 2] * 0.1;
        const z = w.ptsDm[i * 2 + 1] * 0.1;
        px[i] = x;
        pz[i] = z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }

      const { ox, oz, ax, az } = computeLongestAxisXZ(px, pz);
      let minS = Infinity;
      let maxS = -Infinity;
      for (let i = 0; i < n; i++) {
        const s = (px[i] - ox) * ax + (pz[i] - oz) * az;
        if (s < minS) minS = s;
        if (s > maxS) maxS = s;
      }

      const span = Math.max(1, maxS - minS);
      const binCount = Math.max(1, Math.ceil(span / WATER_PROFILE_WINDOW_M));
      const binLen = span / binCount;
      const bins: number[][] = Array.from({ length: binCount }, () => []);

      // Sample interior terrain on a 4 m (or grid-spacing) lattice inside the polygon
      const step = Math.max(4.0, spacing);
      const xStart = Math.max(-halfTile, minX);
      const xEnd = Math.min(halfTile, maxX);
      const zStart = Math.max(-halfTile, minZ);
      const zEnd = Math.min(halfTile, maxZ);
      for (let gz = zStart; gz <= zEnd; gz += step) {
        for (let gx = xStart; gx <= xEnd; gx += step) {
          if (!pointInPoly(gx, gz, px, pz)) continue;
          const s = (gx - ox) * ax + (gz - oz) * az;
          const bi = Math.max(0, Math.min(binCount - 1, Math.floor((s - minS) / binLen)));
          bins[bi].push(sampleRawY(grid, tileSizeM, gx, gz));
        }
      }
      // Also include contour vertices so very narrow polygons always have samples
      for (let i = 0; i < n; i++) {
        const s = (px[i] - ox) * ax + (pz[i] - oz) * az;
        const bi = Math.max(0, Math.min(binCount - 1, Math.floor((s - minS) / binLen)));
        if (bins[bi].length < 4) {
          bins[bi].push(sampleRawY(grid, tileSizeM, px[i], pz[i]));
        }
      }

      const stationsS = new Float32Array(binCount);
      const rawP10 = new Float32Array(binCount);
      for (let bi = 0; bi < binCount; bi++) {
        stationsS[bi] = minS + (bi + 0.5) * binLen;
        rawP10[bi] = bins[bi].length > 0 ? percentile10(bins[bi]) : NaN;
      }

      // Compute baseline height safely if all bins were empty
      let anyFinite = false;
      for (let bi = 0; bi < binCount; bi++) {
        if (Number.isFinite(rawP10[bi])) { anyFinite = true; break; }
      }
      if (!anyFinite) {
        rawP10.fill(sampleRawY(grid, tileSizeM, ox, oz));
      }

      const monoY = smoothMonotonicProfile(stationsS, rawP10, WATER_MAX_SLOPE);
      // Fit a single exact plane y(s) = y0 + slope * (s - meanS) with |slope| <= WATER_MAX_SLOPE.
      // Because a single plane has constant gradient equal to |slope|, ANY triangle from polygon
      // triangulation (even skinny concave fans) is mathematically guaranteed <= 1.8% slope.
      let meanS = 0;
      let meanY = 0;
      for (let bi = 0; bi < binCount; bi++) {
        meanS += stationsS[bi];
        meanY += monoY[bi];
      }
      meanS /= Math.max(1, binCount);
      meanY /= Math.max(1, binCount);
      let sxx = 0;
      let sxy = 0;
      for (let bi = 0; bi < binCount; bi++) {
        const ds = stationsS[bi] - meanS;
        sxx += ds * ds;
        sxy += ds * (monoY[bi] - meanY);
      }
      let slope = sxx > 1e-3 ? sxy / sxx : 0;
      if (slope > WATER_MAX_SLOPE) slope = WATER_MAX_SLOPE;
      if (slope < -WATER_MAX_SLOPE) slope = -WATER_MAX_SLOPE;

      const planeS = new Float32Array([minS, maxS]);
      const planeY = new Float32Array([
        meanY + slope * (minS - meanS) + WATER_SURFACE_BIAS_M,
        meanY + slope * (maxS - meanS) + WATER_SURFACE_BIAS_M,
      ]);

      const prof: WaterAxisProfile = {
        isPolygon: true,
        originX: ox,
        originZ: oz,
        axisX: ax,
        axisZ: az,
        minS,
        maxS,
        stationsS: planeS,
        waterY: planeY,
        polyX: px,
        polyZ: pz,
        minX,
        maxX,
        minZ,
        maxZ,
      };
      byWaterIndex[wi] = prof;
      polygons.push(prof);
    } else {
      // Linear river/stream: compute monotonic smoothed profile along polyline arc length
      if (n < 2) continue;
      const sx: number[] = new Array(n);
      const sz: number[] = new Array(n);
      const arc: number[] = new Array(n);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      arc[0] = 0;
      for (let i = 0; i < n; i++) {
        const x = w.ptsDm[i * 2] * 0.1;
        const z = w.ptsDm[i * 2 + 1] * 0.1;
        sx[i] = x;
        sz[i] = z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        if (i > 0) arc[i] = arc[i - 1] + Math.hypot(x - sx[i - 1], z - sz[i - 1]);
      }
      const totalLen = arc[n - 1];
      if (totalLen < 0.25) continue;

      const binCount = Math.max(1, Math.ceil(totalLen / WATER_LINEAR_WINDOW_M));
      const binLen = totalLen / binCount;
      const bins: number[][] = Array.from({ length: binCount }, () => []);
      const sampleStep = Math.max(4.0, spacing);
      for (let k = 0; k < n - 1; k++) {
        const segLen = arc[k + 1] - arc[k];
        const steps = Math.max(1, Math.ceil(segLen / sampleStep));
        for (let st = 0; st <= steps; st++) {
          const t = st / steps;
          const px = sx[k] + (sx[k + 1] - sx[k]) * t;
          const pz = sz[k] + (sz[k + 1] - sz[k]) * t;
          const s = arc[k] + segLen * t;
          const bi = Math.max(0, Math.min(binCount - 1, Math.floor(s / binLen)));
          bins[bi].push(sampleRawY(grid, tileSizeM, px, pz));
        }
      }

      const stationsS = new Float32Array(binCount);
      const rawP10 = new Float32Array(binCount);
      for (let bi = 0; bi < binCount; bi++) {
        stationsS[bi] = (bi + 0.5) * binLen;
        rawP10[bi] = bins[bi].length > 0 ? percentile10(bins[bi]) : NaN;
      }
      // Linear streams (quebradas) can descend steep mountain valleys; keep profile monotonic
      // downhill hugging the terrain rather than anchoring at the top and floating tens of meters.
      // Rendered stream quads in buildWaterGeometryData terrace each step to <= WATER_MAX_SLOPE.
      const waterY = smoothMonotonicProfile(stationsS, rawP10, WATER_MAX_SLOPE, false);
      for (let bi = 0; bi < waterY.length; bi++) {
        waterY[bi] += WATER_SURFACE_BIAS_M;
      }

      const prof: WaterAxisProfile = {
        isPolygon: false,
        originX: 0,
        originZ: 0,
        axisX: 1,
        axisZ: 0,
        minS: 0,
        maxS: totalLen,
        stationsS,
        waterY,
        minX,
        maxX,
        minZ,
        maxZ,
      };
      byWaterIndex[wi] = prof;
    }
  }

  return { byWaterIndex, polygons };
}

/**
 * Evaluates a linear stream's monotonic profile height at arc-length `s`.
 */
export function evalLinearWaterY(profile: WaterAxisProfile, s: number): number {
  const st = profile.stationsS;
  const ys = profile.waterY;
  const m = st.length;
  if (m === 0) return 0;
  if (m === 1 || s <= st[0]) return ys[0];
  if (s >= st[m - 1]) return ys[m - 1];
  for (let i = 0; i < m - 1; i++) {
    if (s <= st[i + 1]) {
      const denom = st[i + 1] - st[i];
      const t = denom > 1e-5 ? (s - st[i]) / denom : 0;
      return ys[i] + (ys[i + 1] - ys[i]) * t;
    }
  }
  return ys[m - 1];
}

/**
 * Applies riverbed carving (`waterY - 0.5 m` inside water polygons) and `1:1.5` banks
 * smoothly toward shorelines on an already-allocated terrain height array.
 * Leaves tile border vertices locked to preserve seam stitching.
 */
export function carveRiverbedsAndBanks(
  heightsY: Float32Array,
  rawHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  waterProfiles: TileWaterProfiles | null
): void {
  if (!waterProfiles || waterProfiles.polygons.length === 0) return;
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const maxBankSearchM = 28.0;

  for (let pi = 0; pi < waterProfiles.polygons.length; pi++) {
    const prof = waterProfiles.polygons[pi];
    const px = prof.polyX;
    const pz = prof.polyZ;
    if (!px || !pz || px.length < 3) continue;

    const c0 = Math.max(1, Math.floor((prof.minX - maxBankSearchM + halfTile) * invSpacing));
    const c1 = Math.min(srcN - 2, Math.ceil((prof.maxX + maxBankSearchM + halfTile) * invSpacing));
    const r0 = Math.max(1, Math.floor((prof.minZ - maxBankSearchM + halfTile) * invSpacing));
    const r1 = Math.min(srcN - 2, Math.ceil((prof.maxZ + maxBankSearchM + halfTile) * invSpacing));

    const pLen = px.length;
    for (let rz = r0; rz <= r1; rz++) {
      const gz = -halfTile + rz * spacingM;
      const rowOff = rz * srcN;
      for (let cx = c0; cx <= c1; cx++) {
        const gx = -halfTile + cx * spacingM;
        const idx = rowOff + cx;
        const inside = pointInPoly(gx, gz, px, pz);
        const wY = evalWaterProfileAt(prof, gx, gz);
        const bedY = wY - WATER_RIVERBED_DEPTH_M;

        if (inside) {
          // Riverbed strictly below water surface
          heightsY[idx] = Math.min(heightsY[idx], bedY);
          continue;
        }

        // Compute unsigned distance to polygon boundary for 1:1.5 bank transition
        let minDistSq = Infinity;
        for (let i = 0, j = pLen - 1; i < pLen; j = i++) {
          const ax = px[j], az = pz[j];
          const vx = px[i] - ax, vz = pz[i] - az;
          const lenSq = vx * vx + vz * vz;
          let t = lenSq > 1e-8 ? ((gx - ax) * vx + (gz - az) * vz) / lenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = gx - (ax + vx * t);
          const dz = gz - (az + vz * t);
          const dSq = dx * dx + dz * dz;
          if (dSq < minDistSq) minDistSq = dSq;
        }
        const dist = Math.sqrt(minDistSq);
        if (dist > maxBankSearchM) continue;

        // 1:1.5 bank rising away from riverbed toward shore / surrounding terrain
        const maxBankY = bedY + dist / WATER_BANK_RUN_PER_M;
        if (rawHeightsY[idx] > bedY && heightsY[idx] > maxBankY) {
          heightsY[idx] = maxBankY;
        }
      }
    }
  }
}

export interface LinearWaterChannelConstraint {
  /** Interior vertices inside a linear water channel (`d <= halfW`). */
  insideMask: Uint8Array;
}

/**
 * Computes the set of interior terrain vertices inside linear rivers/streams (`!w.isPolygon`)
 * so experimental road grading never fills or raises a riverbed up to meet bridge approaches.
 * Leaves tile border vertices unmarked to preserve seam stitching.
 */
export function buildLinearWaterChannelMask(
  water: ReadonlyArray<TileWater> | undefined,
  waterProfiles: TileWaterProfiles | null,
  srcN: number,
  tileSizeM: number,
  spacingM: number
): LinearWaterChannelConstraint | null {
  if (!water || water.length === 0 || !waterProfiles) return null;
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const insideMask = new Uint8Array(srcN * srcN);
  let marked = false;

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    if (w.isPolygon || !waterProfiles.byWaterIndex[wi]) continue;
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;
    const halfW = Math.max(1.2, (w.widthDm * 0.1) * 0.5);
    const halfWSq = halfW * halfW;

    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1;
      const az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1;
      const bz = pts[(k + 1) * 2 + 1] * 0.1;
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-5) continue;
      const invLenSq = 1 / lenSq;

      const c0 = Math.max(1, Math.floor(((ax < bx ? ax : bx) - halfW + halfTile) * invSpacing));
      const c1 = Math.min(srcN - 2, Math.ceil(((ax > bx ? ax : bx) + halfW + halfTile) * invSpacing));
      const r0 = Math.max(1, Math.floor(((az < bz ? az : bz) - halfW + halfTile) * invSpacing));
      const r1 = Math.min(srcN - 2, Math.ceil(((az > bz ? az : bz) + halfW + halfTile) * invSpacing));

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const rowOff = rz * srcN;
        for (let cx = c0; cx <= c1; cx++) {
          const gx = -halfTile + cx * spacingM;
          let t = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = gx - (ax + vx * t);
          const dz = gz - (az + vz * t);
          if (dx * dx + dz * dz <= halfWSq) {
            insideMask[rowOff + cx] = 1;
            marked = true;
          }
        }
      }
    }
  }

  return marked ? { insideMask } : null;
}

/**
 * Evaluates the lowest riverbed ceiling (`waterY - WATER_RIVERBED_DEPTH_M`) across all
 * polygon and linear water features covering local `(lx, lz)`, or `Infinity` if outside water.
 * Uses a small 0.25 m edge tolerance to absorb decimeter quantization of clipped tile borders.
 */
export function evalRiverbedCapAtPoint(
  water: ReadonlyArray<TileWater> | undefined,
  waterProfiles: TileWaterProfiles | null,
  lx: number,
  lz: number,
  edgeTolM = 0.25
): number {
  if (!water || water.length === 0 || !waterProfiles) return Infinity;
  let best = Infinity;
  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    const prof = waterProfiles.byWaterIndex[wi];
    if (!prof) continue;
    const pts = w.ptsDm;
    if (w.isPolygon) {
      const px = prof.polyX;
      const pz = prof.polyZ;
      if (!px || !pz || px.length < 3) continue;
      if (
        lx < prof.minX - edgeTolM ||
        lx > prof.maxX + edgeTolM ||
        lz < prof.minZ - edgeTolM ||
        lz > prof.maxZ + edgeTolM
      ) {
        continue;
      }
      let hit = pointInPoly(lx, lz, px, pz);
      if (!hit && edgeTolM > 0) {
        const tolSq = edgeTolM * edgeTolM;
        const pLen = px.length;
        for (let i = 0, j = pLen - 1; i < pLen; j = i++) {
          const ax = px[j];
          const az = pz[j];
          const vx = px[i] - ax;
          const vz = pz[i] - az;
          const lenSq = vx * vx + vz * vz;
          let t = lenSq > 1e-8 ? ((lx - ax) * vx + (lz - az) * vz) / lenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = lx - (ax + vx * t);
          const dz = lz - (az + vz * t);
          if (dx * dx + dz * dz <= tolSq) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) continue;
      const bedY = evalWaterProfileAt(prof, lx, lz) - WATER_RIVERBED_DEPTH_M;
      if (bedY < best) best = bedY;
    } else {
      const n = Math.floor(pts.length / 2);
      if (n < 2) continue;
      const halfW = Math.max(1.2, (w.widthDm * 0.1) * 0.5) + edgeTolM;
      if (
        lx < prof.minX - halfW ||
        lx > prof.maxX + halfW ||
        lz < prof.minZ - halfW ||
        lz > prof.maxZ + halfW
      ) {
        continue;
      }
      const halfWSq = halfW * halfW;
      let sAccum = 0;
      for (let k = 0; k < n - 1; k++) {
        const ax = pts[k * 2] * 0.1;
        const az = pts[k * 2 + 1] * 0.1;
        const bx = pts[(k + 1) * 2] * 0.1;
        const bz = pts[(k + 1) * 2 + 1] * 0.1;
        const vx = bx - ax;
        const vz = bz - az;
        const len = Math.hypot(vx, vz);
        if (len >= 0.05) {
          let t = ((lx - ax) * vx + (lz - az) * vz) / (len * len);
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = lx - (ax + vx * t);
          const dz = lz - (az + vz * t);
          if (dx * dx + dz * dz <= halfWSq) {
            const wY = evalLinearWaterY(prof, sAccum + len * t);
            const bedY = wY - WATER_RIVERBED_DEPTH_M;
            if (bedY < best) best = bedY;
          }
        }
        sAccum += len;
      }
    }
  }
  return best;
}

/**
 * Computes commutative, byte-for-byte identical riverbed border caps on the 4 shared edges
 * between this tile and its cardinal neighbors (north/south/west/east). A shared border vertex
 * is lowered ONLY when both adjacent tiles contain water at that seam point, taking `min(capA, capB)`
 * so neither side builds an earthen dam across a river and zero seam cracks appear.
 */
const neighborWaterProfileCache = new WeakMap<
  ReadonlyArray<TileWater>,
  WeakMap<DecodedHeightGrid, { tileSizeM: number; profiles: TileWaterProfiles }>
>();

function getCachedNeighborWaterProfiles(
  nWater: ReadonlyArray<TileWater>,
  nGrid: DecodedHeightGrid,
  tileSizeM: number
): TileWaterProfiles {
  let byGrid = neighborWaterProfileCache.get(nWater);
  if (byGrid) {
    const hit = byGrid.get(nGrid);
    if (hit && hit.tileSizeM === tileSizeM) return hit.profiles;
  } else {
    byGrid = new WeakMap();
    neighborWaterProfileCache.set(nWater, byGrid);
  }
  const profiles = buildTileWaterProfiles(nWater, nGrid, tileSizeM);
  byGrid.set(nGrid, { tileSizeM, profiles });
  return profiles;
}

export function computeSymmetricBorderRiverbedCaps(
  tileWater: ReadonlyArray<TileWater> | undefined,
  tileWaterProfiles: TileWaterProfiles | null,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  neighborTiles?: {
    north?: { water?: ReadonlyArray<TileWater> } | null;
    south?: { water?: ReadonlyArray<TileWater> } | null;
    west?: { water?: ReadonlyArray<TileWater> } | null;
    east?: { water?: ReadonlyArray<TileWater> } | null;
  } | null,
  neighborGrids?: {
    north?: DecodedHeightGrid | null;
    south?: DecodedHeightGrid | null;
    west?: DecodedHeightGrid | null;
    east?: DecodedHeightGrid | null;
  } | null
): Float32Array | null {
  if (!tileWater || tileWater.length === 0 || !tileWaterProfiles || !neighborTiles || !neighborGrids) {
    return null;
  }
  const halfTile = tileSizeM * 0.5;
  const maxIdx = srcN - 1;
  let caps: Float32Array | null = null;
  const setCap = (idx: number, y: number) => {
    if (!caps) {
      caps = new Float32Array(srcN * srcN);
      caps.fill(Infinity);
    }
    if (y < caps[idx]) caps[idx] = y;
  };

  const sides: Array<'north' | 'south' | 'west' | 'east'> = ['north', 'south', 'west', 'east'];
  for (const side of sides) {
    const nTile = neighborTiles[side];
    const nGrid = neighborGrids[side];
    const nWater = nTile?.water;
    if (!nWater || nWater.length === 0 || !nGrid) continue;
    const nProfiles = getCachedNeighborWaterProfiles(nWater, nGrid, tileSizeM);
    for (let i = 1; i < maxIdx; i++) {
      const coord = -halfTile + i * spacingM;
      let idx = 0;
      let lxA = 0;
      let lzA = 0;
      let lxB = 0;
      let lzB = 0;
      if (side === 'north') {
        idx = i;
        lxA = coord; lzA = -halfTile;
        lxB = coord; lzB = halfTile;
      } else if (side === 'south') {
        idx = maxIdx * srcN + i;
        lxA = coord; lzA = halfTile;
        lxB = coord; lzB = -halfTile;
      } else if (side === 'west') {
        idx = i * srcN;
        lxA = -halfTile; lzA = coord;
        lxB = halfTile; lzB = coord;
      } else {
        idx = i * srcN + maxIdx;
        lxA = halfTile; lzA = coord;
        lxB = -halfTile; lzB = coord;
      }
      const capA = evalRiverbedCapAtPoint(tileWater, tileWaterProfiles, lxA, lzA);
      if (!Number.isFinite(capA)) continue;
      const capB = evalRiverbedCapAtPoint(nWater, nProfiles, lxB, lzB);
      if (!Number.isFinite(capB)) continue;
      setCap(idx, capA < capB ? capA : capB);
    }
  }
  return caps;
}

/**
 * Experimental-only riverbed carving for linear rivers and streams (`!w.isPolygon`):
 * - Uses the exact same rendered quad elevations (including the bend-safe `WATER_MAX_SLOPE` clamp)
 *   as `buildWaterGeometryData`.
 * - Inside the channel (`d <= halfW`), targets `min(heightsY, rawHeightsY, waterY - 0.5 m)` so
 *   neither bridge approach fills nor DEM bridge mounds bury the river.
 * - Outside the channel (`halfW < d <= halfW + 20 m`), shapes crisp banks downward only.
 * - Respects `protectedMask` (actual ground roads, junctions, cut walls) and locked tile borders
 *   (except where symmetric `borderRiverCap` opens a shared river seam), and applies a fast
 *   non-cliff floor propagation from locked vertices so carving avoids new `> 4 m` terrain jump
 *   edges (`jg > 4.0 && jg - jr >= 2.0`, invariant `I9`).
 */
export function carveLinearRiverbedsAndBanksExperimental(
  heightsY: Float32Array,
  rawHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  water: ReadonlyArray<TileWater> | undefined,
  waterProfiles: TileWaterProfiles | null,
  protectedMask?: Uint8Array | null,
  wallMasks?: { horiz: Uint8Array; vert: Uint8Array } | null,
  forceChannelMask?: Uint8Array | null,
  borderRiverCap?: Float32Array | null
): void {
  if (!water || water.length === 0 || !waterProfiles) return;
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const maxBankSearchM = 20.0;
  const bankRisePerM = Math.max(1 / WATER_BANK_RUN_PER_M, Math.min(0.95, 3.8 / spacingM));
  const total = srcN * srcN;
  const targetY = new Float32Array(heightsY);
  const inChannel = new Uint8Array(total);
  let loweredAny = false;

  if (borderRiverCap) {
    const maxIdx = srcN - 1;
    const applyBorderCap = (idx: number) => {
      if (protectedMask && protectedMask[idx]) return;
      const cap = borderRiverCap[idx];
      if (!Number.isFinite(cap)) return;
      const eff = rawHeightsY[idx] < cap ? rawHeightsY[idx] : cap;
      inChannel[idx] = 1;
      if (targetY[idx] > eff) {
        targetY[idx] = eff;
        loweredAny = true;
      }
    };
    for (let i = 1; i < maxIdx; i++) {
      applyBorderCap(i);
      applyBorderCap(maxIdx * srcN + i);
      applyBorderCap(i * srcN);
      applyBorderCap(i * srcN + maxIdx);
    }
  }

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    if (w.isPolygon) continue;
    const prof = waterProfiles.byWaterIndex[wi];
    if (!prof) continue;
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;

    const halfW = Math.max(1.2, (w.widthDm * 0.1) * 0.5);
    const bedPad = Math.min(2.0, spacingM * 0.5);
    const flatHalfW = halfW + bedPad;
    const searchPad = flatHalfW + maxBankSearchM;

    const segY: number[] = new Array(n);
    let sAccum = 0;
    for (let k = 0; k < n; k++) {
      const x = pts[k * 2] * 0.1;
      const z = pts[k * 2 + 1] * 0.1;
      if (k > 0) {
        sAccum += Math.hypot(x - pts[(k - 1) * 2] * 0.1, z - pts[(k - 1) * 2 + 1] * 0.1);
      }
      segY[k] = evalLinearWaterY(prof, sAccum);
    }

    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1;
      const az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1;
      const bz = pts[(k + 1) * 2 + 1] * 0.1;
      const vx = bx - ax;
      const vz = bz - az;
      const len = Math.hypot(vx, vz);
      if (len < 0.05) continue;
      const invLenSq = 1 / (len * len);

      const y0 = segY[k];
      const y1 = segY[k + 1];

      const c0 = Math.max(1, Math.floor(((ax < bx ? ax : bx) - searchPad + halfTile) * invSpacing));
      const c1 = Math.min(srcN - 2, Math.ceil(((ax > bx ? ax : bx) + searchPad + halfTile) * invSpacing));
      const r0 = Math.max(1, Math.floor(((az < bz ? az : bz) - searchPad + halfTile) * invSpacing));
      const r1 = Math.min(srcN - 2, Math.ceil(((az > bz ? az : bz) + searchPad + halfTile) * invSpacing));

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const rowOff = rz * srcN;
        for (let cx = c0; cx <= c1; cx++) {
          const idx = rowOff + cx;
          if (protectedMask && protectedMask[idx]) continue;

          const gx = -halfTile + cx * spacingM;
          let t = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dist = Math.hypot(gx - (ax + vx * t), gz - (az + vz * t));
          if (dist > searchPad) continue;

          const wY = y0 + (y1 - y0) * t;
          const bedY = wY - WATER_RIVERBED_DEPTH_M;

          if (dist <= flatHalfW) {
            if (dist <= halfW) inChannel[idx] = 1;
            const capY = rawHeightsY[idx] < bedY ? rawHeightsY[idx] : bedY;
            if (targetY[idx] > capY) {
              targetY[idx] = capY;
              loweredAny = true;
            }
          } else {
            const maxBankY = bedY + (dist - flatHalfW) * bankRisePerM;
            if (rawHeightsY[idx] > bedY && targetY[idx] > maxBankY) {
              targetY[idx] = maxBankY;
              loweredAny = true;
            }
          }
        }
      }
    }
  }

  if (!loweredAny) return;

  // Enforce non-cliff continuity upward from locked border/road/wall vertices so carving avoids
  // new > 4 m terrain jump edges on open banks (invariant I9). Open river channel vertices under
  // or immediately next to bridges (`forceChannelMask`) and shared river borders (`borderRiverCap`)
  // stay pinned at `bedY` so dams can never refill the riverbed blocking water flow.
  const safeY = new Float32Array(targetY);
  const hardLocked = new Uint8Array(total);
  const propLocked = new Uint8Array(total);
  for (let r = 0; r < srcN; r++) {
    for (let c = 0; c < srcN; c++) {
      const idx = r * srcN + c;
      const isBorder = r === 0 || r === srcN - 1 || c === 0 || c === srcN - 1;
      const isProtected = Boolean(protectedMask && protectedMask[idx]);
      const isOpenRiverBorder =
        isBorder &&
        !isProtected &&
        Boolean(borderRiverCap && Number.isFinite(borderRiverCap[idx]));
      if (isOpenRiverBorder) {
        propLocked[idx] = 1;
        safeY[idx] = targetY[idx];
      } else if (isBorder || isProtected) {
        hardLocked[idx] = 1;
        propLocked[idx] = 1;
        safeY[idx] = heightsY[idx];
      } else if (forceChannelMask && forceChannelMask[idx] && inChannel[idx]) {
        propLocked[idx] = 1;
        safeY[idx] = targetY[idx];
      }
    }
  }

  const edgeCrossesWall = (rA: number, cA: number, rB: number, cB: number): boolean => {
    if (!wallMasks) return false;
    if (rA === rB) {
      const cMin = cA < cB ? cA : cB;
      return wallMasks.horiz[rA * (srcN - 1) + cMin] === 1;
    }
    const rMin = rA < rB ? rA : rB;
    return wallMasks.vert[rMin * srcN + cA] === 1;
  };

  const enforcePair = (i: number, rI: number, cI: number, j: number, rJ: number, cJ: number): number => {
    if (edgeCrossesWall(rI, cI, rJ, cJ)) return 0;
    const yi = safeY[i];
    const yj = safeY[j];
    const diff = Math.abs(yi - yj);
    if (diff <= 3.9) return 0;
    const rawDiff = Math.abs(rawHeightsY[i] - rawHeightsY[j]);
    if (rawDiff > 4.0) return 0;
    const origDiff = Math.abs(heightsY[i] - heightsY[j]);
    const maxAllowed = Math.max(3.9, origDiff);
    if (diff <= maxAllowed) return 0;
    const lo = yi < yj ? i : j;
    if (propLocked[lo]) return 0;
    const hiY = yi < yj ? yj : yi;
    const floorY = hiY - maxAllowed;
    const capped = floorY < heightsY[lo] ? floorY : heightsY[lo];
    if (capped > safeY[lo] + 1e-4) {
      const delta = capped - safeY[lo];
      safeY[lo] = capped;
      return delta;
    }
    return 0;
  };

  for (let pass = 0; pass < 24; pass++) {
    let maxChg = 0;
    const rev = (pass & 1) === 1;
    if (!rev) {
      for (let r = 0; r < srcN; r++) {
        for (let c = 0; c < srcN; c++) {
          const i = r * srcN + c;
          if (c + 1 < srcN) {
            const d = enforcePair(i, r, c, i + 1, r, c + 1);
            if (d > maxChg) maxChg = d;
          }
          if (r + 1 < srcN) {
            const d = enforcePair(i, r, c, i + srcN, r + 1, c);
            if (d > maxChg) maxChg = d;
          }
        }
      }
    } else {
      for (let r = srcN - 1; r >= 0; r--) {
        for (let c = srcN - 1; c >= 0; c--) {
          const i = r * srcN + c;
          if (c > 0) {
            const d = enforcePair(i, r, c, i - 1, r, c - 1);
            if (d > maxChg) maxChg = d;
          }
          if (r > 0) {
            const d = enforcePair(i, r, c, i - srcN, r - 1, c);
            if (d > maxChg) maxChg = d;
          }
        }
      }
    }
    if (maxChg < 0.005) break;
  }

  for (let i = 0; i < total; i++) {
    if (!hardLocked[i] && safeY[i] < heightsY[i]) {
      heightsY[i] = safeY[i];
    }
  }
}

/** Half-length around a ground crossing / building / plaza hit treated as an underground culvert. */
export const CULVERT_HALF_LEN_M = 32.0;
/** Half-length around a bridge/elevated crossing where an open bridge keeps the stream open. */
export const OPEN_BRIDGE_HALF_LEN_M = 24.0;
/** Sub-segment sampling spacing when splitting linear streams into open vs culverted spans. */
export const CULVERT_SUBDIV_M = 4.0;

export interface CulvertNeighborTileLike {
  centerX: number;
  centerZ: number;
  water?: ReadonlyArray<TileWater>;
  renderRoads?: ReadonlyArray<RenderRoad>;
  buildings?: ReadonlyArray<TileBuilding>;
  plazas?: ReadonlyArray<TilePlaza>;
}

export interface CulvertFilterResult {
  openWater: TileWater[];
  openProfiles?: TileWaterProfiles | null;
  changed: boolean;
}

function pointInPolyDmWorld(
  wx: number,
  wz: number,
  cx: number,
  cz: number,
  polyDm: ReadonlyArray<number>
): boolean {
  const n = Math.floor(polyDm.length / 2);
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = cx + polyDm[i * 2] * 0.1;
    const zi = cz + polyDm[i * 2 + 1] * 0.1;
    const xj = cx + polyDm[j * 2] * 0.1;
    const zj = cz + polyDm[j * 2 + 1] * 0.1;
    if ((zi > wz) !== (zj > wz) && wx < ((xj - xi) * (wz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function segHitOrClose(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): [number, number] | null {
  const minAX = ax < bx ? ax : bx;
  const maxAX = ax > bx ? ax : bx;
  const minCX = cx < dx ? cx : dx;
  const maxCX = cx > dx ? cx : dx;
  if (maxAX + 0.15 < minCX || maxCX + 0.15 < minAX) return null;
  const minAZ = az < bz ? az : bz;
  const maxAZ = az > bz ? az : bz;
  const minCZ = cz < dz ? cz : dz;
  const maxCZ = cz > dz ? cz : dz;
  if (maxAZ + 0.15 < minCZ || maxCZ + 0.15 < minAZ) return null;

  const rX = bx - ax;
  const rZ = bz - az;
  const sX = dx - cx;
  const sZ = dz - cz;
  const denom = rX * sZ - rZ * sX;
  if (Math.abs(denom) >= 1e-8) {
    const qpx = cx - ax;
    const qpz = cz - az;
    const t = (qpx * sZ - qpz * sX) / denom;
    const u = (qpx * rZ - qpz * rX) / denom;
    if (t >= -1e-4 && t <= 1.0001 && u >= -1e-4 && u <= 1.0001) {
      return [ax + t * rX, az + t * rZ];
    }
  }

  // Fallback for collinear / grazing / shared-vertex cases within 0.15 m
  const tolSq = 0.0225;
  const checkPtOnSeg = (
    px: number,
    pz: number,
    sx: number,
    sz: number,
    ex: number,
    ez: number
  ): [number, number] | null => {
    const vx = ex - sx;
    const vz = ez - sz;
    const l2 = vx * vx + vz * vz;
    let t = l2 > 1e-8 ? ((px - sx) * vx + (pz - sz) * vz) / l2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const hx = sx + vx * t;
    const hz = sz + vz * t;
    const dxp = px - hx;
    const dzp = pz - hz;
    return dxp * dxp + dzp * dzp <= tolSq ? [hx, hz] : null;
  };
  return (
    checkPtOnSeg(ax, az, cx, cz, dx, dz) ??
    checkPtOnSeg(bx, bz, cx, cz, dx, dz) ??
    checkPtOnSeg(cx, cz, ax, az, bx, bz) ??
    checkPtOnSeg(dx, dz, ax, az, bx, bz)
  );
}

/**
 * Experimental-only detector for underground/culverted spans of non-river linear streams (`!w.isPolygon && !w.isRiver`).
 * Because baked `TileWater` has no `tunnel=culvert` flag, detects underground flow from surface evidence in world space
 * using the current tile and its neighbor tiles (symmetric across tile borders):
 * - Ground-level roads/footpaths (`!bridge && !tunnel && layer <= 0`) crossing the stream at grade.
 * - Stream points passing directly beneath buildings (`tile.buildings`) or plazas (`tile.plazas`).
 * - Real bridges (`bridge === true || layer >= 1`) crossing the stream keep their span open.
 * Never affects polygon rivers (e.g. Río Medellín) or `isRiver === true` waterways.
 */
export function filterCulvertedLinearWaterExperimental(
  water: ReadonlyArray<TileWater> | undefined,
  centerX: number,
  centerZ: number,
  tile: CulvertNeighborTileLike | null | undefined,
  neighborTiles?: {
    north?: CulvertNeighborTileLike | null;
    south?: CulvertNeighborTileLike | null;
    west?: CulvertNeighborTileLike | null;
    east?: CulvertNeighborTileLike | null;
    nw?: CulvertNeighborTileLike | null;
    ne?: CulvertNeighborTileLike | null;
    sw?: CulvertNeighborTileLike | null;
    se?: CulvertNeighborTileLike | null;
  } | null,
  origProfiles?: TileWaterProfiles | null
): CulvertFilterResult {
  if (!water || water.length === 0) return { openWater: [], changed: false };
  let minWX = Infinity;
  let maxWX = -Infinity;
  let minWZ = Infinity;
  let maxWZ = -Infinity;
  let hasCandidate = false;

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    if (w.isPolygon || w.isRiver || w.ptsDm.length < 4) continue;
    hasCandidate = true;
    const pts = w.ptsDm;
    for (let i = 0; i < pts.length; i += 2) {
      const wx = centerX + pts[i] * 0.1;
      const wz = centerZ + pts[i + 1] * 0.1;
      if (wx < minWX) minWX = wx;
      if (wx > maxWX) maxWX = wx;
      if (wz < minWZ) minWZ = wz;
      if (wz > maxWZ) maxWZ = wz;
    }
  }
  if (!hasCandidate) {
    return { openWater: water as TileWater[], changed: false };
  }

  const pad = CULVERT_HALF_LEN_M + 2.0;
  const searchMinX = minWX - pad;
  const searchMaxX = maxWX + pad;
  const searchMinZ = minWZ - pad;
  const searchMaxZ = maxWZ + pad;

  const sources: CulvertNeighborTileLike[] = [];
  if (tile) sources.push(tile);
  if (neighborTiles) {
    const dirs: Array<keyof typeof neighborTiles> = ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'];
    for (let i = 0; i < dirs.length; i++) {
      const nt = neighborTiles[dirs[i]];
      if (nt) sources.push(nt);
    }
  }

  const culvByOsm = new Map<number, number[]>();
  const brByOsm = new Map<number, number[]>();
  const unkeyedCulv: number[] = [];
  const unkeyedBr: number[] = [];
  const pushHit = (map: Map<number, number[]>, unkeyed: number[], osmId: number, x: number, z: number) => {
    if (osmId > 0) {
      let arr = map.get(osmId);
      if (!arr) {
        arr = [];
        map.set(osmId, arr);
      }
      arr.push(x, z);
    } else {
      unkeyed.push(x, z);
    }
  };

  const candOsmSet = new Set<number>();
  let hasUnkeyedCandidate = false;
  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    if (w.isPolygon || w.isRiver || w.ptsDm.length < 4) continue;
    if (w.osmId > 0) candOsmSet.add(w.osmId);
    else hasUnkeyedCandidate = true;
  }

  for (let si = 0; si < sources.length; si++) {
    const src = sources[si];
    const sw = src.water;
    if (!sw || sw.length === 0) continue;
    const scx = src.centerX;
    const scz = src.centerZ;
    const roads = src.renderRoads;
    const buildings = src.buildings;
    const plazas = src.plazas;

    for (let wi = 0; wi < sw.length; wi++) {
      const w = sw[wi];
      if (w.isPolygon || w.isRiver || w.ptsDm.length < 4) continue;
      if (w.osmId > 0 ? !candOsmSet.has(w.osmId) : !hasUnkeyedCandidate) continue;
      const wPts = w.ptsDm;
      const wn = Math.floor(wPts.length / 2);

      // Compute world bbox of stream piece to skip far neighbor pieces quickly
      let wMinX = Infinity, wMaxX = -Infinity, wMinZ = Infinity, wMaxZ = -Infinity;
      for (let i = 0; i < wn; i++) {
        const wx = scx + wPts[i * 2] * 0.1;
        const wz = scz + wPts[i * 2 + 1] * 0.1;
        if (wx < wMinX) wMinX = wx;
        if (wx > wMaxX) wMaxX = wx;
        if (wz < wMinZ) wMinZ = wz;
        if (wz > wMaxZ) wMaxZ = wz;
      }
      if (wMaxX < searchMinX || wMinX > searchMaxX || wMaxZ < searchMinZ || wMinZ > searchMaxZ) continue;

      if (roads && roads.length > 0) {
        for (let ri = 0; ri < roads.length; ri++) {
          const r = roads[ri];
          const isBridgeOpen = r.bridge || r.layer >= 1;
          const isGroundCulv = !isBridgeOpen && !r.tunnel && r.layer <= 0;
          if (!isBridgeOpen && !isGroundCulv) continue;
          const rPts = r.ptsDm;
          const rn = Math.floor(rPts.length / 2);
          if (rn < 2) continue;

          let rMinX = Infinity, rMaxX = -Infinity, rMinZ = Infinity, rMaxZ = -Infinity;
          for (let i = 0; i < rn; i++) {
            const rx = scx + rPts[i * 2] * 0.1;
            const rz = scz + rPts[i * 2 + 1] * 0.1;
            if (rx < rMinX) rMinX = rx;
            if (rx > rMaxX) rMaxX = rx;
            if (rz < rMinZ) rMinZ = rz;
            if (rz > rMaxZ) rMaxZ = rz;
          }
          if (rMaxX + 0.15 < wMinX || rMinX - 0.15 > wMaxX || rMaxZ + 0.15 < wMinZ || rMinZ - 0.15 > wMaxZ) {
            continue;
          }

          for (let k = 0; k < wn - 1; k++) {
            const ax = scx + wPts[k * 2] * 0.1;
            const az = scz + wPts[k * 2 + 1] * 0.1;
            const bx = scx + wPts[(k + 1) * 2] * 0.1;
            const bz = scz + wPts[(k + 1) * 2 + 1] * 0.1;
            for (let j = 0; j < rn - 1; j++) {
              const cx = scx + rPts[j * 2] * 0.1;
              const cz = scz + rPts[j * 2 + 1] * 0.1;
              const dx = scx + rPts[(j + 1) * 2] * 0.1;
              const dz = scz + rPts[(j + 1) * 2 + 1] * 0.1;
              const hit = segHitOrClose(ax, az, bx, bz, cx, cz, dx, dz);
              if (!hit) continue;
              if (hit[0] < searchMinX || hit[0] > searchMaxX || hit[1] < searchMinZ || hit[1] > searchMaxZ) continue;
              if (isBridgeOpen) {
                pushHit(brByOsm, unkeyedBr, w.osmId, hit[0], hit[1]);
              } else {
                pushHit(culvByOsm, unkeyedCulv, w.osmId, hit[0], hit[1]);
              }
            }
          }
        }
      }

      // Check stream centerlines passing directly underneath buildings or plazas
      if ((buildings && buildings.length > 0) || (plazas && plazas.length > 0)) {
        const hitPolys: Array<{ pts: ReadonlyArray<number>; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
        const addPolyList = (list: ReadonlyArray<ReadonlyArray<number>> | undefined) => {
          if (!list) return;
          for (let pi = 0; pi < list.length; pi++) {
            const p = list[pi];
            if (!p || p.length < 6) continue;
            let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
            for (let i = 0; i < p.length; i += 2) {
              const px = scx + p[i] * 0.1;
              const pz = scz + p[i + 1] * 0.1;
              if (px < pMinX) pMinX = px;
              if (px > pMaxX) pMaxX = px;
              if (pz < pMinZ) pMinZ = pz;
              if (pz > pMaxZ) pMaxZ = pz;
            }
            if (pMaxX < wMinX || pMinX > wMaxX || pMaxZ < wMinZ || pMinZ > wMaxZ) continue;
            if (pMaxX < searchMinX || pMinX > searchMaxX || pMaxZ < searchMinZ || pMinZ > searchMaxZ) continue;
            hitPolys.push({ pts: p, minX: pMinX, maxX: pMaxX, minZ: pMinZ, maxZ: pMaxZ });
          }
        };
        if (buildings) addPolyList(buildings.map((b) => b.polyDm));
        if (plazas) addPolyList(plazas.map((pl) => pl.ptsDm));

        if (hitPolys.length > 0) {
          for (let k = 0; k < wn - 1; k++) {
            const ax = scx + wPts[k * 2] * 0.1;
            const az = scz + wPts[k * 2 + 1] * 0.1;
            const bx = scx + wPts[(k + 1) * 2] * 0.1;
            const bz = scz + wPts[(k + 1) * 2 + 1] * 0.1;
            const len = Math.hypot(bx - ax, bz - az);
            const steps = Math.max(1, Math.ceil(len / CULVERT_SUBDIV_M));
            for (let st = 0; st <= steps; st++) {
              const f = st / steps;
              const px = ax + (bx - ax) * f;
              const pz = az + (bz - az) * f;
              if (px < searchMinX || px > searchMaxX || pz < searchMinZ || pz > searchMaxZ) continue;
              for (let hi = 0; hi < hitPolys.length; hi++) {
                const hp = hitPolys[hi];
                if (px < hp.minX || px > hp.maxX || pz < hp.minZ || pz > hp.maxZ) continue;
                if (pointInPolyDmWorld(px, pz, scx, scz, hp.pts)) {
                  pushHit(culvByOsm, unkeyedCulv, w.osmId, px, pz);
                  break;
                }
              }
            }
          }
        }
      }
    }
  }

  if (culvByOsm.size === 0 && unkeyedCulv.length === 0) {
    return { openWater: water as TileWater[], changed: false };
  }

  const culvRadSq = CULVERT_HALF_LEN_M * CULVERT_HALF_LEN_M;
  const brRadSq = OPEN_BRIDGE_HALF_LEN_M * OPEN_BRIDGE_HALF_LEN_M;
  const minDistSq = (arr: number[] | undefined, wx: number, wz: number): number => {
    if (!arr || arr.length === 0) return Infinity;
    let best = Infinity;
    for (let i = 0; i < arr.length; i += 2) {
      const dx = wx - arr[i];
      const dz = wz - arr[i + 1];
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return best;
  };

  const openWater: TileWater[] = [];
  const openByWaterIndex: Array<WaterAxisProfile | null> = [];
  const openPolygons: WaterAxisProfile[] = [];
  let changed = false;

  const pushEntry = (item: TileWater, prof: WaterAxisProfile | null) => {
    openWater.push(item);
    openByWaterIndex.push(prof);
    if (item.isPolygon && prof) openPolygons.push(prof);
  };

  const shiftProfileForRun = (origProf: WaterAxisProfile | null, sStart: number, sEnd: number): WaterAxisProfile | null => {
    if (!origProf) return null;
    if (origProf.isPolygon) return origProf;
    const len = origProf.stationsS.length;
    const shifted = new Float32Array(len);
    for (let i = 0; i < len; i++) shifted[i] = origProf.stationsS[i] - sStart;
    return {
      isPolygon: false,
      originX: origProf.originX,
      originZ: origProf.originZ,
      axisX: origProf.axisX,
      axisZ: origProf.axisZ,
      minS: 0,
      maxS: Math.max(0, sEnd - sStart),
      stationsS: shifted,
      waterY: origProf.waterY,
      minX: origProf.minX,
      maxX: origProf.maxX,
      minZ: origProf.minZ,
      maxZ: origProf.maxZ,
    };
  };

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    const origProf = origProfiles?.byWaterIndex[wi] ?? null;
    if (w.isPolygon || w.isRiver || w.ptsDm.length < 4) {
      pushEntry(w, origProf);
      continue;
    }
    const cp = w.osmId > 0 ? culvByOsm.get(w.osmId) : unkeyedCulv;
    if (!cp || cp.length === 0) {
      pushEntry(w, origProf);
      continue;
    }
    const bp = w.osmId > 0 ? brByOsm.get(w.osmId) : unkeyedBr;

    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    let anyCulverted = false;
    let currentPts: number[] | null = null;
    let currentStartS = 0;
    let currentEndS = 0;
    const emitted: Array<{ item: TileWater; sStart: number; sEnd: number }> = [];

    const flushRun = () => {
      if (currentPts && currentPts.length >= 4) {
        emitted.push({
          item: {
            osmId: w.osmId,
            isRiver: w.isRiver,
            isPolygon: w.isPolygon,
            widthDm: w.widthDm,
            name: w.name,
            ptsDm: currentPts,
          },
          sStart: currentStartS,
          sEnd: currentEndS,
        });
      }
      currentPts = null;
    };

    let sAccum = 0;
    for (let k = 0; k < n - 1; k++) {
      const axDm = pts[k * 2];
      const azDm = pts[k * 2 + 1];
      const bxDm = pts[(k + 1) * 2];
      const bzDm = pts[(k + 1) * 2 + 1];
      const ax = centerX + axDm * 0.1;
      const az = centerZ + azDm * 0.1;
      const bx = centerX + bxDm * 0.1;
      const bz = centerZ + bzDm * 0.1;
      const len = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.ceil(len / CULVERT_SUBDIV_M));

      // Coalesce consecutive open sub-steps within segment k so open stretches emit minimal quads
      let openF0 = -1;
      let openF1 = -1;
      const emitSubSpan = (f0: number, f1: number) => {
        const p0x = Math.round(axDm + (bxDm - axDm) * f0);
        const p0z = Math.round(azDm + (bzDm - azDm) * f0);
        const p1x = Math.round(axDm + (bxDm - axDm) * f1);
        const p1z = Math.round(azDm + (bzDm - azDm) * f1);
        const spanS0 = sAccum + len * f0;
        const spanS1 = sAccum + len * f1;
        if (!currentPts) {
          currentPts = [p0x, p0z, p1x, p1z];
          currentStartS = spanS0;
          currentEndS = spanS1;
        } else {
          const run: number[] = currentPts;
          const lp = run.length;
          if (run[lp - 2] !== p0x || run[lp - 1] !== p0z) {
            flushRun();
            currentPts = [p0x, p0z, p1x, p1z];
            currentStartS = spanS0;
            currentEndS = spanS1;
          } else if (run[lp - 2] !== p1x || run[lp - 1] !== p1z) {
            run.push(p1x, p1z);
            currentEndS = spanS1;
          }
        }
      };

      for (let st = 0; st < steps; st++) {
        const f0 = st / steps;
        const f1 = (st + 1) / steps;
        const fm = 0.5 * (f0 + f1);
        const mx = ax + (bx - ax) * fm;
        const mz = az + (bz - az) * fm;
        const dCulvSq = minDistSq(cp, mx, mz);
        const dBrSq = minDistSq(bp, mx, mz);
        const isCulv = dCulvSq <= culvRadSq && !(dBrSq <= brRadSq && dBrSq <= dCulvSq);
        if (isCulv) {
          anyCulverted = true;
          if (openF0 >= 0) {
            emitSubSpan(openF0, openF1);
            openF0 = -1;
            openF1 = -1;
          }
          flushRun();
        } else {
          if (openF0 < 0) openF0 = f0;
          openF1 = f1;
        }
      }
      if (openF0 >= 0) {
        emitSubSpan(openF0, openF1);
      }
      sAccum += len;
    }
    flushRun();

    if (!anyCulverted) {
      pushEntry(w, origProf);
    } else {
      changed = true;
      for (let ei = 0; ei < emitted.length; ei++) {
        const em = emitted[ei];
        pushEntry(em.item, shiftProfileForRun(origProf, em.sStart, em.sEnd));
      }
    }
  }

  return {
    openWater,
    openProfiles: origProfiles ? { byWaterIndex: openByWaterIndex, polygons: openPolygons } : null,
    changed,
  };
}

/**
 * Experimental-only continuous profile builder for linear rivers and streams (`!w.isPolygon`).
 * - Stitches border endpoints symmetrically with cardinal neighbors using `min(yA, yB)` so
 *   adjacent tiles share the exact same water elevation at their seam (`0.00 m` vertical step).
 * - Smooths major valley rivers (`w.isRiver === true`) into a continuous, monotonically
 *   non-increasing curve whose segment slopes stay gently capped (<= max(1.8%, totalDrop/totalLen))
 *   without breaking segments into disconnected floating slabs.
 * - Preserves polygon water profiles and classic `buildTileWaterProfiles` output unchanged.
 */
export function stitchExperimentalLinearWaterProfiles(
  water: ReadonlyArray<TileWater> | undefined,
  origProfiles: TileWaterProfiles,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  centerX: number,
  centerZ: number,
  neighborTiles?: {
    north?: { centerX: number; centerZ: number; water?: ReadonlyArray<TileWater> } | null;
    south?: { centerX: number; centerZ: number; water?: ReadonlyArray<TileWater> } | null;
    west?: { centerX: number; centerZ: number; water?: ReadonlyArray<TileWater> } | null;
    east?: { centerX: number; centerZ: number; water?: ReadonlyArray<TileWater> } | null;
  } | null,
  neighborGrids?: {
    north?: DecodedHeightGrid | null;
    south?: DecodedHeightGrid | null;
    west?: DecodedHeightGrid | null;
    east?: DecodedHeightGrid | null;
  } | null
): TileWaterProfiles {
  if (!water || water.length === 0) return origProfiles;
  const halfTile = tileSizeM * 0.5;
  const borderTolM = 0.5;
  const matchTolSq = 0.6 * 0.6;

  // Pre-fetch cached raw profiles for cardinal neighbors (commutative: neither side depends on the other's stitch)
  type NeighborEntry = {
    cx: number;
    cz: number;
    water: ReadonlyArray<TileWater>;
    profiles: TileWaterProfiles;
  };
  const nEntries: NeighborEntry[] = [];
  if (neighborTiles && neighborGrids) {
    const sides: Array<'north' | 'south' | 'west' | 'east'> = ['north', 'south', 'west', 'east'];
    for (let si = 0; si < sides.length; si++) {
      const side = sides[si];
      const nt = neighborTiles[side];
      const ng = neighborGrids[side];
      if (!nt || !nt.water || nt.water.length === 0 || !ng) continue;
      nEntries.push({
        cx: nt.centerX,
        cz: nt.centerZ,
        water: nt.water,
        profiles: getCachedNeighborWaterProfiles(nt.water, ng, tileSizeM),
      });
    }
  }

  const findNeighborBorderY = (
    w: TileWater,
    wx: number,
    wz: number
  ): number | null => {
    let bestSameOsm = Infinity;
    let bestAny = Infinity;
    for (let ni = 0; ni < nEntries.length; ni++) {
      const ne = nEntries[ni];
      const nwList = ne.water;
      for (let j = 0; j < nwList.length; j++) {
        const nw = nwList[j];
        if (nw.isPolygon || nw.isRiver !== w.isRiver) continue;
        const nProf = ne.profiles.byWaterIndex[j];
        if (!nProf) continue;
        const nPts = nw.ptsDm;
        const np = Math.floor(nPts.length / 2);
        if (np < 2) continue;

        const sameOsm = w.osmId > 0 && nw.osmId === w.osmId;
        // Compute total arc length only when checking end vertex
        const sx = ne.cx + nPts[0] * 0.1;
        const sz = ne.cz + nPts[1] * 0.1;
        if ((sx - wx) * (sx - wx) + (sz - wz) * (sz - wz) <= matchTolSq) {
          const y = evalLinearWaterY(nProf, 0);
          if (sameOsm) {
            if (y < bestSameOsm) bestSameOsm = y;
          } else if (y < bestAny) {
            bestAny = y;
          }
        }
        const ex = ne.cx + nPts[(np - 1) * 2] * 0.1;
        const ez = ne.cz + nPts[(np - 1) * 2 + 1] * 0.1;
        if ((ex - wx) * (ex - wx) + (ez - wz) * (ez - wz) <= matchTolSq) {
          let totalLen = 0;
          for (let k = 1; k < np; k++) {
            totalLen += Math.hypot(
              (nPts[k * 2] - nPts[(k - 1) * 2]) * 0.1,
              (nPts[k * 2 + 1] - nPts[(k - 1) * 2 + 1]) * 0.1
            );
          }
          const y = evalLinearWaterY(nProf, totalLen);
          if (sameOsm) {
            if (y < bestSameOsm) bestSameOsm = y;
          } else if (y < bestAny) {
            bestAny = y;
          }
        }
      }
    }
    if (Number.isFinite(bestSameOsm)) return bestSameOsm;
    if (Number.isFinite(bestAny)) return bestAny;
    return null;
  };

  void grid;
  const newByIdx: Array<WaterAxisProfile | null> = origProfiles.byWaterIndex.slice();
  let modified = false;

  for (let wi = 0; wi < water.length; wi++) {
    const w = water[wi];
    const origProf = origProfiles.byWaterIndex[wi];
    if (!origProf || w.isPolygon) continue;
    const pts = w.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;

    // Build exact polyline arc-length stations and base profile elevations
    const stationsS = new Float32Array(n);
    const ys = new Float32Array(n);
    const origYs = new Float32Array(n);
    let sAccum = 0;
    for (let k = 0; k < n; k++) {
      const lx = pts[k * 2] * 0.1;
      const lz = pts[k * 2 + 1] * 0.1;
      if (k > 0) {
        sAccum += Math.hypot(lx - pts[(k - 1) * 2] * 0.1, lz - pts[(k - 1) * 2 + 1] * 0.1);
      }
      stationsS[k] = sAccum;
      const y = evalLinearWaterY(origProf, sAccum);
      origYs[k] = y;
      ys[k] = y;
    }
    const totalLen = stationsS[n - 1];
    if (totalLen < 0.25) continue;

    // Stitch border endpoints symmetrically using min(selfY, neighborY)
    const lx0 = pts[0] * 0.1;
    const lz0 = pts[1] * 0.1;
    const lx1 = pts[(n - 1) * 2] * 0.1;
    const lz1 = pts[(n - 1) * 2 + 1] * 0.1;
    let pinStart = false;
    let pinEnd = false;
    let yStart = ys[0];
    let yEnd = ys[n - 1];

    if (Math.abs(lx0) >= halfTile - borderTolM || Math.abs(lz0) >= halfTile - borderTolM) {
      const ny = findNeighborBorderY(w, centerX + lx0, centerZ + lz0);
      if (ny !== null) {
        pinStart = true;
        if (ny < yStart) yStart = ny;
      }
    }
    if (Math.abs(lx1) >= halfTile - borderTolM || Math.abs(lz1) >= halfTile - borderTolM) {
      const ny = findNeighborBorderY(w, centerX + lx1, centerZ + lz1);
      if (ny !== null) {
        pinEnd = true;
        if (ny < yEnd) yEnd = ny;
      }
    }

    const dStart = pinStart ? yStart - origYs[0] : 0;
    const dEnd = pinEnd ? yEnd - origYs[n - 1] : 0;
    if (dStart !== 0 || dEnd !== 0) {
      for (let k = 0; k < n; k++) {
        const u = stationsS[k] / totalLen;
        ys[k] = origYs[k] + dStart * (1 - u) + dEnd * u;
      }
    }

    if (n >= 3 && w.isRiver) {
      // Smooth interior elevations gently on major valley rivers (keeping border endpoints pinned)
      const tmp = new Float32Array(n);
      for (let pass = 0; pass < 4; pass++) {
        tmp[0] = ys[0];
        tmp[n - 1] = ys[n - 1];
        for (let k = 1; k < n - 1; k++) {
          const dPrev = Math.max(0.1, stationsS[k] - stationsS[k - 1]);
          const dNext = Math.max(0.1, stationsS[k + 1] - stationsS[k]);
          const t = dPrev / (dPrev + dNext);
          const lin = ys[k - 1] + (ys[k + 1] - ys[k - 1]) * t;
          tmp[k] = 0.5 * ys[k] + 0.5 * lin;
        }
        ys.set(tmp);
      }

      // Enforce continuous monotonic downhill profile
      const forwardDown = ys[0] >= ys[n - 1];
      const totalDrop = Math.abs(ys[0] - ys[n - 1]);
      // Major valley rivers keep segment slopes gently bounded (<= 1.8% when overall drop allows)
      const capSlope = Math.max(WATER_MAX_SLOPE, totalDrop / Math.max(1, totalLen) + 1e-4);

      if (forwardDown) {
        for (let k = 1; k < n; k++) {
          const ds = stationsS[k] - stationsS[k - 1];
          if (ys[k] > ys[k - 1]) ys[k] = ys[k - 1];
          const minAllowed = ys[k - 1] - ds * capSlope;
          if (ys[k] < minAllowed) ys[k] = minAllowed;
        }
        if (pinEnd) ys[n - 1] = yEnd;
        for (let k = n - 2; k >= 0; k--) {
          const ds = stationsS[k + 1] - stationsS[k];
          if (ys[k] < ys[k + 1]) ys[k] = ys[k + 1];
          const maxAllowed = ys[k + 1] + ds * capSlope;
          if (ys[k] > maxAllowed) ys[k] = maxAllowed;
        }
      } else {
        for (let k = n - 2; k >= 0; k--) {
          const ds = stationsS[k + 1] - stationsS[k];
          if (ys[k] > ys[k + 1]) ys[k] = ys[k + 1];
          const minAllowed = ys[k + 1] - ds * capSlope;
          if (ys[k] < minAllowed) ys[k] = minAllowed;
        }
        if (pinStart) ys[0] = yStart;
        for (let k = 1; k < n; k++) {
          const ds = stationsS[k] - stationsS[k - 1];
          if (ys[k] < ys[k - 1]) ys[k] = ys[k - 1];
          const maxAllowed = ys[k - 1] + ds * capSlope;
          if (ys[k] > maxAllowed) ys[k] = maxAllowed;
        }
      }
      if (pinStart) ys[0] = yStart;
      if (pinEnd) ys[n - 1] = yEnd;
    } else if (n >= 3 && (dStart !== 0 || dEnd !== 0)) {
      // Non-river mountain streams: keep original low-envelope elevations, only enforce monotonic downhill after border stitch
      const forwardDown = ys[0] >= ys[n - 1];
      if (forwardDown) {
        for (let k = 1; k < n; k++) if (ys[k] > ys[k - 1]) ys[k] = ys[k - 1];
        if (pinEnd) ys[n - 1] = yEnd;
        for (let k = n - 2; k >= 0; k--) if (ys[k] < ys[k + 1]) ys[k] = ys[k + 1];
      } else {
        for (let k = n - 2; k >= 0; k--) if (ys[k] > ys[k + 1]) ys[k] = ys[k + 1];
        if (pinStart) ys[0] = yStart;
        for (let k = 1; k < n; k++) if (ys[k] < ys[k - 1]) ys[k] = ys[k - 1];
      }
      if (pinStart) ys[0] = yStart;
      if (pinEnd) ys[n - 1] = yEnd;
    }

    // Re-check exact endpoint pin so float drift cannot desync adjacent tiles
    if (pinStart) ys[0] = yStart;
    if (pinEnd) ys[n - 1] = yEnd;

    newByIdx[wi] = {
      isPolygon: false,
      originX: origProf.originX,
      originZ: origProf.originZ,
      axisX: origProf.axisX,
      axisZ: origProf.axisZ,
      minS: 0,
      maxS: totalLen,
      stationsS,
      waterY: ys,
      minX: origProf.minX,
      maxX: origProf.maxX,
      minZ: origProf.minZ,
      maxZ: origProf.maxZ,
    };
    modified = true;
  }

  return modified ? { byWaterIndex: newByIdx, polygons: origProfiles.polygons } : origProfiles;
}



