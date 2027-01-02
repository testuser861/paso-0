import {
  computeRuralityScoreFromMetrics,
  isRoadUnpaved,
  ruralityLevelFromScore,
  type RuralityLevel,
  type TileRuralityProfile,
} from './rurality';
import type {
  AburraManifest,
  DecodedHeightGrid,
  RenderRoad,
  TileBuilding,
  TileData,
  TileGreenArea,
  TileTree,
} from './types';

export interface ProceduralNeighborGrids {
  north?: DecodedHeightGrid | null;
  south?: DecodedHeightGrid | null;
  west?: DecodedHeightGrid | null;
  east?: DecodedHeightGrid | null;
}

export interface ProceduralNeighborTiles {
  north?: TileData | null;
  south?: TileData | null;
  west?: TileData | null;
  east?: TileData | null;
  nw?: TileData | null;
  ne?: TileData | null;
  sw?: TileData | null;
  se?: TileData | null;
}

export interface SurroundingContext {
  ruralityScore: number;
  level: RuralityLevel;
  region: string;
  avgBuildingsPerTile: number;
  avgRoadsPerTile: number;
  avgFloors: number;
  avgFootprintM: number;
  meanSpacingM: number;
  avgRoadWidthM: number;
  dominantRoadClass: number;
  styleWeights: ReadonlyArray<{ styleCode: number; weight: number }>;
  greenCoverage: number;
  meanElevationM: number;
  meanSlope: number;
  hasBakedNeighbor: boolean;
}

const SUPERTILE_TILES = 4;
const BORDER_STITCH_DIST_M = 20.0;
const BORDER_FEATHER_CELLS = 16;
const ROAD_BORDER_INSET_M = 12.0;

/** Procedural outer mountain wall extending around all 4 sides of the core rectangle (4 * 500m = 2 km). */
export const MOUNTAIN_RING_TILES = 4;
/** Playable foothold band extending into the rising mountain slopes before the hard crest rim stops entities. */
export const MOUNTAIN_PLAYABLE_EXTEND_TILES = 3;
/** Realistic Andean elevation cutoff (m s.n.m.) where roads stop climbing. */
export const ROAD_MAX_ALTITUDE_MASL = 2900;
/** Hard slope cutoff where synthetic roads terminate naturally. */
export const ROAD_MAX_SLOPE = 0.44;
/** Elevation cutoff (m s.n.m.) for placing synthetic houses/fincas. */
export const BUILDING_MAX_ALTITUDE_MASL = 2720;
/** Andean treeline start / end elevations (m s.n.m.) kept above boundary crests for lush forested peaks. */
export const TREELINE_START_MASL = 4350;
export const TREELINE_END_MASL = 4750;
/** Ceiling below outer cordillera peaks (3,880–4,340 m s.n.m.) so aircraft cannot fly over the boundary. */
export const MAX_FLIGHT_ALTITUDE_MASL = 3750;
/** Safe upper bound for gameY stored in Int16 decimeters (`32767 / 10 = 3276.7 m`). */
const MAX_CORDILLERA_GAME_Y = 3120;

/** Deterministic scalar hash mapped cleanly to [0, 1). */
function hash01(a: number, b: number, salt = 0): number {
  let h = (Math.imul(a + 1013, 374761393) ^ Math.imul(b + 2029, 668265263) ^ Math.imul(salt + 17, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Deterministic PRNG (Mulberry32) seeded cleanly from tile grid coordinates. */
function makeTileRng(ix: number, iz: number, salt = 0): () => number {
  let a = (Math.imul(ix + 1013, 374761393) ^ Math.imul(iz + 2029, 668265263) ^ Math.imul(salt + 17, 2246822519)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function makeSyntheticId(ix: number, iz: number, seq: number): number {
  // Shift by +16 so negative outer-ring tile coordinates (-4..-1) stay strictly negative and disjoint from OSM IDs.
  return -(((ix + 16) * 100 + (iz + 16)) * 100_000 + (seq + 1));
}

function sampleGridBilinearLocal(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  lx: number,
  lz: number
): number {
  const n = grid.samplesPerSide;
  if (n < 2) return grid.heightsY[0] ?? 0;
  const half = tileSizeM * 0.5;
  const u = clamp((lx + half) / tileSizeM, 0, 1) * (n - 1);
  const v = clamp((lz + half) / tileSizeM, 0, 1) * (n - 1);
  const c0 = Math.min(n - 2, Math.floor(u));
  const r0 = Math.min(n - 2, Math.floor(v));
  const fc = u - c0;
  const fr = v - r0;
  const ys = grid.heightsY;
  const y00 = ys[r0 * n + c0];
  const y10 = ys[r0 * n + c0 + 1];
  const y01 = ys[(r0 + 1) * n + c0];
  const y11 = ys[(r0 + 1) * n + c0 + 1];
  const yTop = y00 + (y10 - y00) * fc;
  const yBot = y01 + (y11 - y01) * fc;
  return yTop + (yBot - yTop) * fr;
}

function sampleGridSlopeLocal(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  lx: number,
  lz: number,
  stepM = 6.0
): number {
  const hx0 = sampleGridBilinearLocal(grid, tileSizeM, lx - stepM, lz);
  const hx1 = sampleGridBilinearLocal(grid, tileSizeM, lx + stepM, lz);
  const hz0 = sampleGridBilinearLocal(grid, tileSizeM, lx, lz - stepM);
  const hz1 = sampleGridBilinearLocal(grid, tileSizeM, lx, lz + stepM);
  return Math.hypot((hx1 - hx0) / (2 * stepM), (hz1 - hz0) / (2 * stepM));
}

function sampleElevationStats(
  grid: DecodedHeightGrid,
  tileSizeM: number
): { meanElevationM: number; meanSlope: number } {
  const n = grid.samplesPerSide;
  const ys = grid.heightsY;
  if (n < 2 || ys.length < n * n) {
    return { meanElevationM: grid.heightBase, meanSlope: 0.14 };
  }
  const spacing = tileSizeM / (n - 1);
  const step = Math.max(1, Math.floor((n - 1) / 14));
  let elevSum = 0;
  let elevCount = 0;
  let slopeSum = 0;
  let slopeCount = 0;
  for (let r = 0; r < n; r += step) {
    for (let c = 0; c < n; c += step) {
      const y = ys[r * n + c];
      elevSum += grid.heightBase + y;
      elevCount++;
      if (r + step < n && c + step < n) {
        const dx = (ys[r * n + (c + step)] - y) / (spacing * step);
        const dz = (ys[(r + step) * n + c] - y) / (spacing * step);
        slopeSum += Math.hypot(dx, dz);
        slopeCount++;
      }
    }
  }
  return {
    meanElevationM: elevCount > 0 ? elevSum / elevCount : grid.heightBase,
    meanSlope: slopeCount > 0 ? slopeSum / slopeCount : 0.14,
  };
}

interface ElevSample {
  fx: number;
  fz: number;
  y: number;
}

const manifestElevCache = new WeakMap<AburraManifest, ElevSample[]>();

function getManifestElevSamples(manifest: AburraManifest): ElevSample[] {
  const cached = manifestElevCache.get(manifest);
  if (cached) return cached;
  const samples: ElevSample[] = [];
  for (const [key, ent] of Object.entries(manifest.tiles)) {
    const sep = key.indexOf('_');
    if (sep <= 0) continue;
    const ix = Number(key.slice(0, sep));
    const iz = Number(key.slice(sep + 1));
    if (!Number.isFinite(ix) || !Number.isFinite(iz)) continue;
    samples.push({
      fx: ix + 0.5,
      fz: iz + 0.5,
      y: (ent.minY + ent.maxY) * 0.5 - manifest.heightBase,
    });
  }
  manifestElevCache.set(manifest, samples);
  return samples;
}

/**
 * Evaluates a smooth continuous 2D inverse-distance-weighted elevation (game Y)
 * at fractional tile coordinates `(fx, fz)` using surrounding real manifest tiles.
 */
export function estimateManifestIdwElevationY(
  fx: number,
  fz: number,
  manifest: AburraManifest
): number {
  const samples = getManifestElevSamples(manifest);
  if (samples.length === 0) return 450;

  let localSum = 0;
  let localW = 0;
  let nearSum = 0;
  let nearW = 0;
  let globalSum = 0;
  let globalW = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dx = s.fx - fx;
    const dz = s.fz - fz;
    const d2 = dx * dx + dz * dz;
    const w = 1 / Math.pow(d2 + 0.45, 1.35);
    globalSum += s.y * w;
    globalW += w;
    if (d2 <= 144) {
      nearSum += s.y * w;
      nearW += w;
      if (d2 <= 36) {
        localSum += s.y * w;
        localW += w;
      }
    }
  }

  if (localW > 0) return localSum / localW;
  if (nearW > 0) return nearSum / nearW;
  return globalW > 0 ? globalSum / globalW : 450;
}

/**
 * Returns Euclidean distance (in tile units) outside the core `[0, cols] × [0, rows]`
 * rectangle. Always `0` inside and exactly along the outer core border so transition
 * height/slope stays seamless (`0.00 m` step) into the surrounding cordillera wall.
 */
export function getOuterMountainRingDist(
  fx: number,
  fz: number,
  manifest: Pick<AburraManifest, 'cols' | 'rows'>
): number {
  const dx = fx < 0 ? -fx : fx > manifest.cols ? fx - manifest.cols : 0;
  const dz = fz < 0 ? -fz : fz > manifest.rows ? fz - manifest.rows : 0;
  return Math.hypot(dx, dz);
}

/**
 * Applies the natural towering Andean cordillera wall lift to `baseY` (game Y) at
 * fractional tile coordinates `(fx, fz)`.
 * - Strictly zero lift & zero slope discontinuity right along the core border (`d = 0`)
 * - Smooth organic foothills rising across the first tile (`0 < d <= 1`)
 * - Dramatic multi-octave ridged sierra peaks reaching `~2,580–3,040 m` gameY
 *   (`3,880–4,340 m` s.n.m.) across the outer ring (`d = 4`), blocking both cars & aircraft.
 */
export function applyMountainRingHeightY(
  fx: number,
  fz: number,
  baseY: number,
  manifest: Pick<AburraManifest, 'cols' | 'rows'>
): number {
  const rawDist = getOuterMountainRingDist(fx, fz, manifest);
  if (rawDist <= 1e-6) return baseY;

  const wT = clamp01(rawDist / 1.15);
  const wobbleMask = wT * wT * wT * (wT * (wT * 6 - 15) + 10);
  const wNoise = organicNoise2D(fx * 0.27, fz * 0.27, 709) * 2 - 1;
  const dEff = Math.max(0, rawDist + wNoise * 0.28 * wobbleMask);

  const t = clamp01(dEff / MOUNTAIN_RING_TILES);
  // C2 quintic smoothstep: zero slope AND zero curvature right at the valley border (d = 0)
  const liftRamp = t * t * t * (t * (t * 6 - 15) + 10);

  // Ridged multi-octave Andean peaks & spurs (never a flat box wall)
  const n1 = 1 - Math.abs(organicNoise2D(fx * 0.34, fz * 0.34, 1511) * 2 - 1);
  const n2 = 1 - Math.abs(organicNoise2D(fx * 0.78, fz * 0.78, 1933) * 2 - 1);
  const n3 = organicNoise2D(fx * 1.45, fz * 1.45, 2281);
  const ridge = n1 * n1 * 0.58 + n2 * n2 * 0.30 + n3 * 0.12;

  const targetCrestY = 2580 + ridge * 460;
  const peakY = Math.min(MAX_CORDILLERA_GAME_Y, Math.max(baseY + 1050, targetCrestY));
  const midSlopeDetail = Math.sin(Math.PI * t) * t * t * (ridge - 0.38) * 260;
  return clamp(baseY + (peakY - baseY) * liftRamp + midSlopeDetail * wobbleMask, -3000, MAX_CORDILLERA_GAME_Y);
}

/** Fast manifest-only estimated elevation (game Y) including the outer mountain ring lift. */
export function estimateSyntheticTileGameY(
  fx: number,
  fz: number,
  manifest: AburraManifest
): number {
  const baseY = estimateManifestIdwElevationY(fx, fz, manifest);
  return applyMountainRingHeightY(fx, fz, baseY, manifest);
}

/** True if tile `(ix, iz)` lies inside the extended map bounds including the outer mountain ring. */
export function isInsideExtendedMapRect(
  ix: number,
  iz: number,
  manifest: Pick<AburraManifest, 'cols' | 'rows'>,
  extendTiles = MOUNTAIN_RING_TILES
): boolean {
  return (
    ix >= -extendTiles &&
    ix < manifest.cols + extendTiles &&
    iz >= -extendTiles &&
    iz < manifest.rows + extendTiles
  );
}

/** True if tile `(ix, iz)` lies strictly inside the outer mountain ring (outside core `[0, cols) × [0, rows)`). */
export function isOuterMountainRingTile(
  ix: number,
  iz: number,
  manifest: Pick<AburraManifest, 'cols' | 'rows'>
): boolean {
  return ix < 0 || ix >= manifest.cols || iz < 0 || iz >= manifest.rows;
}

/**
 * Synthesizes a 4 m (126x126) fine height grid for an unbaked tile `(ix, iz)` by
 * upsampling its parent 20 m `baseGrid` supertile (or smoothly evaluating a continuous
 * 2D IDW terrain surface from surrounding real tiles when no base supertile exists),
 * adding gentle edge-tapered micro-relief, and stitching shared borders seamlessly
 * against any loaded neighbors.
 */
export function synthesizeTileHeightGrid(
  ix: number,
  iz: number,
  manifest: AburraManifest,
  baseGrid: DecodedHeightGrid | null,
  neighborGrids?: ProceduralNeighborGrids,
  sampleCoreBorderBaseY?: ((fx: number, fz: number) => number | null) | null
): DecodedHeightGrid {
  const tileSizeM = manifest.tileSize;
  const spacingM = manifest.heightSpacing;
  const samplesPerSide = Math.round(tileSizeM / spacingM) + 1;
  const total = samplesPerSide * samplesPerSide;
  const heightsY = new Float32Array(total);
  const heightsDm = new Int16Array(total);

  const localSx = ((ix % SUPERTILE_TILES) + SUPERTILE_TILES) % SUPERTILE_TILES;
  const localSz = ((iz % SUPERTILE_TILES) + SUPERTILE_TILES) % SUPERTILE_TILES;
  const baseN = baseGrid?.samplesPerSide ?? 0;
  const baseSpan = baseN > 1 ? (baseN - 1) / SUPERTILE_TILES : 0;
  const hasRealBase = Boolean(baseGrid && baseN >= 2);
  const isOuterTile = isOuterMountainRingTile(ix, iz, manifest);

  // When no real baseGrid is available:
  // - For outer mountain-ring tiles with a live `sampleCoreBorderBaseY` callback, sample the
  //   clamped core border DIRECTLY per vertex so outer foothills match the real 20 m terrain
  //   curve to 0.00 m (no coarse 6×6 chord gap of 10–40 m, and no missed narrow features).
  // - Otherwise precompute a smooth 6×6 IDW lattice fallback across this tile.
  const idwRes = 6;
  let idwLattice: Float32Array | null = null;
  const ensureIdwLattice = (): Float32Array => {
    if (idwLattice) return idwLattice;
    idwLattice = new Float32Array(idwRes * idwRes);
    for (let rz = 0; rz < idwRes; rz++) {
      const v = rz / (idwRes - 1);
      for (let cx = 0; cx < idwRes; cx++) {
        const u = cx / (idwRes - 1);
        const fx = ix + u;
        const fz = iz + v;
        let anchorY: number | null = null;
        if (sampleCoreBorderBaseY) {
          if (isOuterTile) {
            const clampedFx = clamp(fx, 0, manifest.cols - 1e-4);
            const clampedFz = clamp(fz, 0, manifest.rows - 1e-4);
            anchorY = sampleCoreBorderBaseY(clampedFx, clampedFz);
          } else {
            anchorY = sampleCoreBorderBaseY(fx, fz);
          }
        }
        idwLattice[rz * idwRes + cx] =
          anchorY !== null && Number.isFinite(anchorY)
            ? anchorY
            : estimateManifestIdwElevationY(fx, fz, manifest);
      }
    }
    return idwLattice;
  };
  if (!hasRealBase && !(isOuterTile && sampleCoreBorderBaseY)) {
    ensureIdwLattice();
  }

  // Deterministic world-space coordinates for continuous organic micro-relief
  const worldMinX = manifest.gridOriginXZ.minX + ix * tileSizeM;
  const worldMinZ = manifest.gridOriginXZ.minZ + iz * tileSizeM;

  for (let r = 0; r < samplesPerSide; r++) {
    const v = r / (samplesPerSide - 1);
    const envV = Math.sin(Math.PI * v);
    const wz = worldMinZ + v * tileSizeM;
    for (let c = 0; c < samplesPerSide; c++) {
      const u = c / (samplesPerSide - 1);
      const env = envV * Math.sin(Math.PI * u);
      const wx = worldMinX + u * tileSizeM;

      let y: number;
      if (hasRealBase && baseGrid) {
        const bx = clamp((localSx + u) * baseSpan, 0, baseN - 1 - 1e-5);
        const bz = clamp((localSz + v) * baseSpan, 0, baseN - 1 - 1e-5);
        const c0 = Math.floor(bx);
        const r0 = Math.floor(bz);
        const fc = bx - c0;
        const fr = bz - r0;
        const by = baseGrid.heightsY;
        const y00 = by[r0 * baseN + c0];
        const y10 = by[r0 * baseN + c0 + 1];
        const y01 = by[(r0 + 1) * baseN + c0];
        const y11 = by[(r0 + 1) * baseN + c0 + 1];
        const yTop = y00 + (y10 - y00) * fc;
        const yBot = y01 + (y11 - y01) * fc;
        y = yTop + (yBot - yTop) * fr;
      } else {
        // Damp broad synthetic hills right at the core border so outer ring anchors stay exact
        const hillScale = isOuterTile ? clamp01(getOuterMountainRingDist(ix + u, iz + v, manifest) / 1.0) : 1.0;
        const hill =
          (Math.sin(wx * 0.0041 + wz * 0.0029) * 14.0 +
            Math.cos(wx * 0.0023 - wz * 0.0053) * 10.5) *
          hillScale;
        let anchorY: number | null = null;
        if (isOuterTile && sampleCoreBorderBaseY) {
          const clampedFx = clamp(ix + u, 0, manifest.cols - 1e-4);
          const clampedFz = clamp(iz + v, 0, manifest.rows - 1e-4);
          const s = sampleCoreBorderBaseY(clampedFx, clampedFz);
          if (s !== null && Number.isFinite(s)) anchorY = s;
        }
        if (anchorY !== null) {
          y = anchorY + hill;
        } else {
          const lx = clamp(u * (idwRes - 1), 0, idwRes - 1 - 1e-5);
          const lz = clamp(v * (idwRes - 1), 0, idwRes - 1 - 1e-5);
          const c0 = Math.floor(lx);
          const r0 = Math.floor(lz);
          const fc = lx - c0;
          const fr = lz - r0;
          const lat = ensureIdwLattice();
          const y00 = lat[r0 * idwRes + c0];
          const y10 = lat[r0 * idwRes + c0 + 1];
          const y01 = lat[(r0 + 1) * idwRes + c0];
          const y11 = lat[(r0 + 1) * idwRes + c0 + 1];
          const yTop = y00 + (y10 - y00) * fc;
          const yBot = y01 + (y11 - y01) * fc;
          y = yTop + (yBot - yTop) * fr + hill;
        }
      }

      // Gentle edge-tapered micro-relief breaks up coarse facets naturally
      const micro =
        Math.sin(wx * 0.031 + wz * 0.017) * 0.35 +
        Math.cos(wx * 0.019 - wz * 0.037) * 0.25 +
        Math.sin(wx * 0.073 + wz * 0.061) * 0.12;
      const raisedY = applyMountainRingHeightY(ix + u, iz + v, y + micro * env, manifest);
      heightsY[r * samplesPerSide + c] = raisedY;
    }
  }

  // Exact border stitching against any already-loaded cardinal fine height grids
  if (neighborGrids) {
    const blend = (r: number, c: number, targetY: number, distFromEdge: number) => {
      const idx = r * samplesPerSide + c;
      const t = 1 - distFromEdge / (BORDER_FEATHER_CELLS + 1);
      const w = t * t * (3 - 2 * t);
      heightsY[idx] = heightsY[idx] * (1 - w) + targetY * w;
    };

    const nGrid = neighborGrids.north;
    if (nGrid && nGrid.samplesPerSide === samplesPerSide) {
      for (let c = 0; c < samplesPerSide; c++) {
        const edgeY = nGrid.heightsY[(samplesPerSide - 1) * samplesPerSide + c];
        const delta = edgeY - heightsY[c];
        for (let r = 0; r <= BORDER_FEATHER_CELLS && r < samplesPerSide; r++) {
          if (r === 0) heightsY[c] = edgeY;
          else blend(r, c, heightsY[r * samplesPerSide + c] + delta, r);
        }
      }
    }
    const sGrid = neighborGrids.south;
    if (sGrid && sGrid.samplesPerSide === samplesPerSide) {
      for (let c = 0; c < samplesPerSide; c++) {
        const edgeY = sGrid.heightsY[c];
        const delta = edgeY - heightsY[(samplesPerSide - 1) * samplesPerSide + c];
        for (let r = 0; r <= BORDER_FEATHER_CELLS && r < samplesPerSide; r++) {
          const rr = samplesPerSide - 1 - r;
          if (r === 0) heightsY[rr * samplesPerSide + c] = edgeY;
          else blend(rr, c, heightsY[rr * samplesPerSide + c] + delta, r);
        }
      }
    }
    const wGrid = neighborGrids.west;
    if (wGrid && wGrid.samplesPerSide === samplesPerSide) {
      for (let r = 0; r < samplesPerSide; r++) {
        const edgeY = wGrid.heightsY[r * samplesPerSide + (samplesPerSide - 1)];
        const delta = edgeY - heightsY[r * samplesPerSide];
        for (let c = 0; c <= BORDER_FEATHER_CELLS && c < samplesPerSide; c++) {
          if (c === 0) heightsY[r * samplesPerSide] = edgeY;
          else blend(r, c, heightsY[r * samplesPerSide + c] + delta, c);
        }
      }
    }
    const eGrid = neighborGrids.east;
    if (eGrid && eGrid.samplesPerSide === samplesPerSide) {
      for (let r = 0; r < samplesPerSide; r++) {
        const edgeY = eGrid.heightsY[r * samplesPerSide];
        const delta = edgeY - heightsY[r * samplesPerSide + (samplesPerSide - 1)];
        for (let c = 0; c <= BORDER_FEATHER_CELLS && c < samplesPerSide; c++) {
          const cc = samplesPerSide - 1 - c;
          if (c === 0) heightsY[r * samplesPerSide + cc] = edgeY;
          else blend(r, cc, heightsY[r * samplesPerSide + cc] + delta, c);
        }
      }
    }
  }

  let minGameY = Infinity;
  let maxGameY = -Infinity;
  for (let i = 0; i < total; i++) {
    const y = heightsY[i];
    if (y < minGameY) minGameY = y;
    if (y > maxGameY) maxGameY = y;
    const dm = Math.round(y * 10);
    heightsDm[i] = clamp(dm, -32768, 32767);
  }
  if (!Number.isFinite(minGameY)) minGameY = 0;
  if (!Number.isFinite(maxGameY)) maxGameY = 0;

  return {
    heightsDm,
    heightsY,
    samplesPerSide,
    heightBase: manifest.heightBase,
    minGameY,
    maxGameY,
  };
}

/**
 * Gathers weighted surrounding context from manifest tiles (radius <= 4) and
 * any already-loaded neighbor tiles to inform architecture, spacing, roads, and rurality.
 */
export function analyzeSurroundingTileContext(
  ix: number,
  iz: number,
  manifest: AburraManifest,
  loadedNeighborTiles?: ProceduralNeighborTiles,
  heightGrid?: DecodedHeightGrid | null
): SurroundingContext {
  const tileSizeM = manifest.tileSize;
  let bWeight = 0;
  let bSum = 0;
  let rWeight = 0;
  let rSum = 0;
  let elevSum = 0;
  let elevW = 0;
  const regionWeights = new Map<string, number>();
  let hasBakedNeighbor = false;

  for (let dz = -4; dz <= 4; dz++) {
    for (let dx = -4; dx <= 4; dx++) {
      if (dx === 0 && dz === 0) continue;
      const distSq = dx * dx + dz * dz;
      if (distSq > 16) continue;
      const ent = manifest.tiles[`${ix + dx}_${iz + dz}`];
      if (!ent) continue;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) hasBakedNeighbor = true;
      const w = 1 / (1 + distSq * 0.85);
      bSum += ent.buildings * w;
      bWeight += w;
      rSum += ent.roads * w;
      rWeight += w;
      elevSum += (ent.minY + ent.maxY) * 0.5 * w;
      elevW += w;
      const reg = ent.region || 'unknown';
      regionWeights.set(reg, (regionWeights.get(reg) ?? 0) + w);
    }
  }

  let bestRegion = 'aburra-rural';
  let bestRegW = -1;
  regionWeights.forEach((w, reg) => {
    if (reg !== 'unknown' && w > bestRegW) {
      bestRegW = w;
      bestRegion = reg;
    }
  });
  if (bestRegW <= 0) {
    regionWeights.forEach((w, reg) => {
      if (w > bestRegW) {
        bestRegW = w;
        bestRegion = reg;
      }
    });
  }

  const avgBuildingsPerTile = bWeight > 0 ? bSum / bWeight : 0;
  const avgRoadsPerTile = rWeight > 0 ? rSum / rWeight : 0;

  // Enrich architectural details from loaded real (non-synthetic) neighbor tiles
  let floorsSum = 0;
  let floorsW = 0;
  let footprintSum = 0;
  let footprintW = 0;
  let roadWSum = 0;
  let roadWW = 0;
  let roadClsSum = 0;
  let greenSum = 0;
  let greenCnt = 0;
  const styleCounts = new Map<number, number>();

  if (loadedNeighborTiles) {
    const dirs: ReadonlyArray<{ tile?: TileData | null; weight: number }> = [
      { tile: loadedNeighborTiles.north, weight: 1.0 },
      { tile: loadedNeighborTiles.south, weight: 1.0 },
      { tile: loadedNeighborTiles.west, weight: 1.0 },
      { tile: loadedNeighborTiles.east, weight: 1.0 },
      { tile: loadedNeighborTiles.nw, weight: 0.6 },
      { tile: loadedNeighborTiles.ne, weight: 0.6 },
      { tile: loadedNeighborTiles.sw, weight: 0.6 },
      { tile: loadedNeighborTiles.se, weight: 0.6 },
    ];
    for (const { tile, weight } of dirs) {
      if (!tile || tile.isSynthetic) continue;
      for (let i = 0; i < tile.buildings.length; i++) {
        const b = tile.buildings[i];
        floorsSum += Math.max(1, b.floors || 1) * weight;
        floorsW += weight;
        const n = b.polyDm.length >> 1;
        if (n >= 3) {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (let p = 0; p < n; p++) {
            const x = b.polyDm[p * 2] * 0.1;
            const z = b.polyDm[p * 2 + 1] * 0.1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
          footprintSum += clamp(0.5 * ((maxX - minX) + (maxZ - minZ)), 5, 28) * weight;
          footprintW += weight;
        }
        const sc = b.styleCode ?? 0;
        styleCounts.set(sc, (styleCounts.get(sc) ?? 0) + weight);
      }
      for (let i = 0; i < tile.renderRoads.length; i++) {
        const r = tile.renderRoads[i];
        if (r.tunnel || r.roadClass > 4) continue;
        roadWSum += clamp(r.widthM, 3.2, 9.0) * weight;
        roadClsSum += r.roadClass * weight;
        roadWW += weight;
      }
      if (tile.green.length > 0) {
        let gArea = 0;
        for (let i = 0; i < tile.green.length; i++) {
          const pts = tile.green[i].ptsDm;
          const n = pts.length >> 1;
          let sum = 0;
          for (let p = 0; p < n; p++) {
            const q = (p + 1) % n;
            sum += pts[p * 2] * 0.01 * pts[q * 2 + 1] - pts[q * 2] * 0.01 * pts[p * 2 + 1];
          }
          gArea += Math.abs(sum) * 0.5;
        }
        greenSum += clamp01(gArea / (tileSizeM * tileSizeM));
      }
      greenCnt++;
    }
  }

  const avgFloors = floorsW > 0 ? clamp(floorsSum / floorsW, 1.0, 6.0) : 1.7;
  const avgFootprintM = footprintW > 0 ? clamp(footprintSum / footprintW, 6.5, 20.0) : 10.0;
  const avgRoadWidthM = roadWW > 0 ? clamp(roadWSum / roadWW, 3.6, 7.6) : 4.8;
  const dominantRoadClass = roadWW > 0 ? Math.round(clamp(roadClsSum / roadWW, 3, 4)) : 4;

  // Build normalized architectural style weights (real Aburrá fringes are predominantly brick = 0)
  const styleWeights: Array<{ styleCode: number; weight: number }> = [];
  if (styleCounts.size > 0) {
    styleCounts.forEach((weight, styleCode) => styleWeights.push({ styleCode, weight }));
    styleWeights.sort((a, b) => b.weight - a.weight);
  } else {
    styleWeights.push({ styleCode: 0, weight: 0.85 }, { styleCode: 1, weight: 0.1 }, { styleCode: 4, weight: 0.05 });
  }

  const { meanElevationM, meanSlope } = heightGrid
    ? sampleElevationStats(heightGrid, tileSizeM)
    : {
        meanElevationM: elevW > 0 ? elevSum / elevW : 1750,
        meanSlope: 0.18,
      };

  // Smooth fade toward rural/wilderness when far from any baked urban tiles
  const distanceDamp = hasBakedNeighbor ? 0.72 : 0.42;
  const projectedBuildings = Math.round(avgBuildingsPerTile * distanceDamp);
  const projectedRoadLenM = avgRoadsPerTile * 95 * distanceDamp;
  const greenCoverage =
    greenCnt > 0
      ? clamp01(Math.max(greenSum / greenCnt, 0.35))
      : clamp01(0.45 + (1 - clamp01(projectedBuildings / 180)) * 0.45);

  const ruralityScore = computeRuralityScoreFromMetrics({
    buildingCount: projectedBuildings,
    roadCount: Math.round(avgRoadsPerTile * distanceDamp),
    roadLengthM: projectedRoadLenM,
    avgFloors,
    greenCoverage,
    meanElevationM,
    meanSlope,
  });

  const meanSpacingM =
    projectedBuildings >= 2
      ? clamp(Math.sqrt((tileSizeM * tileSizeM) / projectedBuildings), 10, 120)
      : 120;

  return {
    ruralityScore,
    level: ruralityLevelFromScore(ruralityScore),
    region: bestRegion,
    avgBuildingsPerTile: projectedBuildings,
    avgRoadsPerTile,
    avgFloors,
    avgFootprintM,
    meanSpacingM,
    avgRoadWidthM,
    dominantRoadClass,
    styleWeights,
    greenCoverage,
    meanElevationM,
    meanSlope,
    hasBakedNeighbor,
  };
}

export interface SharedEdgePortal {
  /** Offset along the shared edge (local meters in [-maxOffset, +maxOffset]). */
  offsetM: number;
  widthM: number;
  roadClass: number;
  unpaved: boolean;
}

/**
 * Pure manifest-only rurality estimator for a shared edge midpoint `(fx, fz)`.
 * Both tiles sharing the edge evaluate this exact function so road class, width,
 * and paved/unpaved material match seamlessly regardless of load order.
 */
function estimateEdgeRurality(fx: number, fz: number, manifest: AburraManifest): {
  level: RuralityLevel;
  score: number;
} {
  let bSum = 0;
  let bW = 0;
  let rSum = 0;
  let rW = 0;
  let elevSum = 0;
  let elevW = 0;
  let hasCloseBaked = false;

  const cx = Math.floor(fx);
  const cz = Math.floor(fz);
  for (let dz = -4; dz <= 4; dz++) {
    for (let dx = -4; dx <= 4; dx++) {
      const tx = cx + dx;
      const tz = cz + dz;
      const ent = manifest.tiles[`${tx}_${tz}`];
      if (!ent) continue;
      const ddx = tx + 0.5 - fx;
      const ddz = tz + 0.5 - fz;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 > 18) continue;
      if (d2 <= 2.25) hasCloseBaked = true;
      const w = 1 / (1 + d2 * 0.85);
      bSum += ent.buildings * w;
      bW += w;
      rSum += ent.roads * w;
      rW += w;
      elevSum += (ent.minY + ent.maxY) * 0.5 * w;
      elevW += w;
    }
  }
  const damp = hasCloseBaked ? 0.72 : 0.42;
  const avgB = bW > 0 ? (bSum / bW) * damp : 0;
  const avgR = rW > 0 ? (rSum / rW) * damp : 0;
  const score = computeRuralityScoreFromMetrics({
    buildingCount: Math.round(avgB),
    roadCount: Math.round(avgR),
    roadLengthM: avgR * 95,
    avgFloors: 1.7,
    greenCoverage: clamp01(0.45 + (1 - clamp01(avgB / 180)) * 0.45),
    meanElevationM: elevW > 0 ? elevSum / elevW : 1750,
    meanSlope: 0.18,
  });
  return { score, level: ruralityLevelFromScore(score) };
}

/** Smooth 2D value noise mapped to [0, 1] using deterministic hash01. */
function organicNoise2D(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const n00 = hash01(x0, z0, seed);
  const n10 = hash01(x0 + 1, z0, seed);
  const n01 = hash01(x0, z0 + 1, seed);
  const n11 = hash01(x0 + 1, z0 + 1, seed);
  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return nx0 + (nx1 - nx0) * uz;
}

/** Deterministic shared portal on the vertical border between `(ix, iz)` (west) and `(ix+1, iz)` (east). */
export function getVerticalEdgePortal(
  westIx: number,
  iz: number,
  manifest: AburraManifest
): SharedEdgePortal {
  const maxOff = Math.min(185, manifest.tileSize * 0.37);
  const nBias = organicNoise2D(westIx * 0.45, iz * 0.45, 313) * 2 - 1;
  const raw = (hash01(westIx, iz, 41) * 2 - 1) * 0.68 + nBias * 0.52;
  const offsetM = Math.round(clamp(raw, -1, 1) * maxOff * 10) * 0.1;
  const { level } = estimateEdgeRurality(westIx + 1, iz + 0.5, manifest);
  if (level === 'urban') return { offsetM, widthM: 6.2, roadClass: 3, unpaved: false };
  if (level === 'suburban') return { offsetM, widthM: 5.4, roadClass: 3, unpaved: false };
  if (level === 'semi_rural') return { offsetM, widthM: 4.4, roadClass: 4, unpaved: true };
  return { offsetM, widthM: 4.0, roadClass: 4, unpaved: true };
}

/** Deterministic shared portal on the horizontal border between `(ix, iz)` (north) and `(ix, iz+1)` (south). */
export function getHorizontalEdgePortal(
  ix: number,
  northIz: number,
  manifest: AburraManifest
): SharedEdgePortal {
  const maxOff = Math.min(185, manifest.tileSize * 0.37);
  const nBias = organicNoise2D(ix * 0.45, northIz * 0.45, 617) * 2 - 1;
  const raw = (hash01(ix, northIz, 97) * 2 - 1) * 0.68 + nBias * 0.52;
  const offsetM = Math.round(clamp(raw, -1, 1) * maxOff * 10) * 0.1;
  const { level } = estimateEdgeRurality(ix + 0.5, northIz + 1, manifest);
  if (level === 'urban') return { offsetM, widthM: 6.2, roadClass: 3, unpaved: false };
  if (level === 'suburban') return { offsetM, widthM: 5.4, roadClass: 3, unpaved: false };
  if (level === 'semi_rural') return { offsetM, widthM: 4.4, roadClass: 4, unpaved: true };
  return { offsetM, widthM: 4.0, roadClass: 4, unpaved: true };
}

/** Deterministic central road hub coordinates (local meters) for synthetic tile `(ix, iz)`. */
export function getSyntheticHubLocalXZ(
  ix: number,
  iz: number,
  tileSizeM: number
): { hubX: number; hubZ: number } {
  const maxJit = Math.min(115, tileSizeM * 0.23);
  return {
    hubX: Math.round((hash01(ix, iz, 211) * 2 - 1) * maxJit * 10) * 0.1,
    hubZ: Math.round((hash01(ix, iz, 307) * 2 - 1) * maxJit * 10) * 0.1,
  };
}

export interface SyntheticTileEdgeMask {
  north: boolean;
  south: boolean;
  west: boolean;
  east: boolean;
  degree: number;
  level: RuralityLevel;
}

export interface SyntheticRoadGraph {
  cols: number;
  rows: number;
  /** Bitmask per cell index `iz * cols + ix`: 1=N, 2=S, 4=W, 8=E. */
  edgeMask: Uint8Array;
  levels: RuralityLevel[];
  activeTileCount: number;
  emptySyntheticCount: number;
  degreeCounts: [number, number, number, number, number];
}

const BIT_N = 1;
const BIT_S = 2;
const BIT_W = 4;
const BIT_E = 8;

const syntheticRoadGraphCache = new WeakMap<AburraManifest, SyntheticRoadGraph>();

/**
 * Builds a deterministic, genuinely organic road network across all synthetic tiles:
 * - Clustered roadless wilderness/rural areas driven by multi-octave smooth noise
 * - Randomized Kruskal MST producing long sweeping degree-2 roads and degree-1 spurs
 * - Selective baked-frontier links and rare non-boxy loop edges (avoiding 4-way checkerboards)
 * - Isolated active clusters bridged minimally so connected roads remain drivable
 */
export function getSyntheticRoadGraph(manifest: AburraManifest): SyntheticRoadGraph {
  const cached = syntheticRoadGraphCache.get(manifest);
  if (cached) return cached;

  const cols = manifest.cols;
  const rows = manifest.rows;
  const total = cols * rows;
  const idx = (ix: number, iz: number) => iz * cols + ix;

  const isBaked = new Uint8Array(total);
  const bakedHasRoads = new Uint8Array(total);
  const isActive = new Uint8Array(total);
  const levels: RuralityLevel[] = new Array<RuralityLevel>(total);
  const edgeMask = new Uint8Array(total);

  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < cols; ix++) {
      const id = idx(ix, iz);
      const ent = manifest.tiles[`${ix}_${iz}`];
      if (ent) {
        isBaked[id] = 1;
        if (ent.roads > 0) bakedHasRoads[id] = 1;
        levels[id] = 'urban';
        continue;
      }
      const { level } = estimateEdgeRurality(ix + 0.5, iz + 0.5, manifest);
      levels[id] = level;

      // Stop synthetic roads cleanly where terrain gets too high for drivable mountain roads
      const estMasl = manifest.heightBase + estimateSyntheticTileGameY(ix + 0.5, iz + 0.5, manifest);
      if (estMasl >= ROAD_MAX_ALTITUDE_MASL) {
        isActive[id] = 0;
        continue;
      }

      // Multi-octave organic density field creates natural empty mountain basins & winding corridors
      const macro = organicNoise2D(ix * 0.22, iz * 0.22, 503);
      const meso = organicNoise2D(ix * 0.51, iz * 0.51, 811);
      const micro = hash01(ix, iz, 919);
      const field = macro * 0.56 + meso * 0.28 + micro * 0.16;

      let active = false;
      if (level === 'urban') active = micro > 0.06;
      else if (level === 'suburban') active = field > 0.22;
      else if (level === 'semi_rural') active = field > 0.40;
      else if (level === 'rural') active = field > 0.50;
      else active = field > 0.56;

      if (active) isActive[id] = 1;
    }
  }

  // Selective frontier activation: only a subset of tiles touching baked roads sprout tracks
  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < cols; ix++) {
      const id = idx(ix, iz);
      if (isBaked[id] || isActive[id]) continue;
      const estMasl = manifest.heightBase + estimateSyntheticTileGameY(ix + 0.5, iz + 0.5, manifest);
      if (estMasl >= ROAD_MAX_ALTITUDE_MASL) continue;
      let touchesBakedRoad = false;
      if (iz > 0 && bakedHasRoads[idx(ix, iz - 1)]) touchesBakedRoad = true;
      else if (iz < rows - 1 && bakedHasRoads[idx(ix, iz + 1)]) touchesBakedRoad = true;
      else if (ix > 0 && bakedHasRoads[idx(ix - 1, iz)]) touchesBakedRoad = true;
      else if (ix < cols - 1 && bakedHasRoads[idx(ix + 1, iz)]) touchesBakedRoad = true;
      if (!touchesBakedRoad) continue;
      const lvl = levels[id];
      const p = lvl === 'urban' ? 0.85 : lvl === 'suburban' ? 0.55 : lvl === 'semi_rural' ? 0.30 : 0.20;
      if (hash01(ix, iz, 1217) < p) isActive[id] = 1;
    }
  }

  // Union-Find for Kruskal MST & component tracking
  const parent = new Int32Array(total);
  for (let i = 0; i < total; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== r) {
      const next = parent[c];
      parent[c] = r;
      c = next;
    }
    return r;
  };
  const union = (a: number, b: number): boolean => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    parent[ra] = rb;
    return true;
  };

  // Unify all baked tiles with roads into a single conceptual anchor component
  let bakedAnchor = -1;
  for (let i = 0; i < total; i++) {
    if (bakedHasRoads[i]) {
      if (bakedAnchor === -1) bakedAnchor = i;
      else union(bakedAnchor, i);
    }
  }

  const degOf = (id: number): number => {
    const m = edgeMask[id];
    return (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);
  };

  const addUndirectedEdge = (ax: number, az: number, bx: number, bz: number): void => {
    const a = idx(ax, az);
    const b = idx(bx, bz);
    if (bx === ax + 1 && bz === az) {
      edgeMask[a] |= BIT_E;
      edgeMask[b] |= BIT_W;
    } else if (bz === az + 1 && bx === ax) {
      edgeMask[a] |= BIT_S;
      edgeMask[b] |= BIT_N;
    }
  };

  const hasEdge = (ax: number, az: number, bx: number, bz: number): boolean => {
    if (ax < 0 || ax >= cols || az < 0 || az >= rows || bx < 0 || bx >= cols || bz < 0 || bz >= rows) {
      return false;
    }
    const a = idx(ax, az);
    if (bx === ax + 1 && bz === az) return (edgeMask[a] & BIT_E) !== 0;
    if (bx === ax - 1 && bz === az) return (edgeMask[a] & BIT_W) !== 0;
    if (bz === az + 1 && bx === ax) return (edgeMask[a] & BIT_S) !== 0;
    if (bz === az - 1 && bx === ax) return (edgeMask[a] & BIT_N) !== 0;
    return false;
  };

  const wouldForm2x2Box = (ax: number, az: number, bx: number, bz: number): boolean => {
    if (bz === az && bx === ax + 1) {
      const top =
        hasEdge(ax, az, ax, az - 1) &&
        hasEdge(bx, az, bx, az - 1) &&
        hasEdge(ax, az - 1, bx, az - 1);
      const bot =
        hasEdge(ax, az, ax, az + 1) &&
        hasEdge(bx, az, bx, az + 1) &&
        hasEdge(ax, az + 1, bx, az + 1);
      return top || bot;
    }
    if (bx === ax && bz === az + 1) {
      const left =
        hasEdge(ax, az, ax - 1, az) &&
        hasEdge(ax, bz, ax - 1, bz) &&
        hasEdge(ax - 1, az, ax - 1, bz);
      const right =
        hasEdge(ax, az, ax + 1, az) &&
        hasEdge(ax, bz, ax + 1, bz) &&
        hasEdge(ax + 1, az, ax + 1, bz);
      return left || right;
    }
    return false;
  };

  interface CandEdge {
    ax: number;
    az: number;
    bx: number;
    bz: number;
    weight: number;
    frontier: boolean;
  }

  const activeEdges: CandEdge[] = [];

  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < cols; ix++) {
      const a = idx(ix, iz);
      const pushPair = (bx: number, bz: number, salt: number) => {
        const b = idx(bx, bz);
        if (isBaked[a] && isBaked[b]) return;
        const aBakedR = bakedHasRoads[a] === 1;
        const bBakedR = bakedHasRoads[b] === 1;
        if ((isBaked[a] && !aBakedR) || (isBaked[b] && !bBakedR)) return;

        // High-variance organic weight with smooth directional bias destroys grid alignment
        const rnd = hash01(ix, iz, salt);
        const ridge = organicNoise2D((ix + bx) * 0.28, (iz + bz) * 0.28, salt + 401);
        const weight = 0.08 + Math.pow(rnd, 0.72) * 3.0 + ridge * 1.1;

        const aAct = isActive[a] === 1;
        const bAct = isActive[b] === 1;
        if ((aAct && bAct) || (aAct && bBakedR) || (bAct && aBakedR)) {
          activeEdges.push({
            ax: ix,
            az: iz,
            bx,
            bz,
            weight,
            frontier: aBakedR || bBakedR,
          });
        }
      };
      if (ix + 1 < cols) pushPair(ix + 1, iz, 1451);
      if (iz + 1 < rows) pushPair(ix, iz + 1, 1787);
    }
  }

  activeEdges.sort((p, q) => p.weight - q.weight);

  // Pass 1: Kruskal MST among active tiles & baked road anchors
  const unusedActive: CandEdge[] = [];
  for (let i = 0; i < activeEdges.length; i++) {
    const e = activeEdges[i];
    const a = idx(e.ax, e.az);
    const b = idx(e.bx, e.bz);
    if (union(a, b)) {
      addUndirectedEdge(e.ax, e.az, e.bx, e.bz);
    } else {
      unusedActive.push(e);
    }
  }

  // Pass 2: Bridge any isolated active clusters via minimal corridor tiles so roads remain integral
  // while leaving vast areas of wilderness untouched.

  // Lightweight multi-pass Dijkstra only for components still disconnected from bakedAnchor
  if (bakedAnchor !== -1) {
    const anchorRoot = find(bakedAnchor);
    const compNodes = new Map<number, number[]>();
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const id = idx(ix, iz);
        if (isBaked[id] || !isActive[id]) continue;
        const r = find(id);
        if (r === anchorRoot) continue;
        let arr = compNodes.get(r);
        if (!arr) {
          arr = [];
          compNodes.set(r, arr);
        }
        arr.push(id);
      }
    }

    const dirs: ReadonlyArray<[number, number, number]> = [
      [1, 0, 1451],
      [-1, 0, 1451],
      [0, 1, 1787],
      [0, -1, 1787],
    ];
    for (const nodes of compNodes.values()) {
      const startId = nodes[0];
      if (find(startId) === find(bakedAnchor)) continue;

      // Simple Dijkstra over the 40x72 grid (~2880 cells max) from this isolated component
      const dist = new Float32Array(total);
      const prev = new Int32Array(total);
      const visited = new Uint8Array(total);
      dist.fill(1e9);
      prev.fill(-1);
      const startRoot = find(startId);
      const queue: Array<{ id: number; d: number }> = [];
      for (const nid of nodes) {
        dist[nid] = 0;
        queue.push({ id: nid, d: 0 });
      }
      let target = -1;
      while (queue.length > 0) {
        let bestI = 0;
        for (let i = 1; i < queue.length; i++) {
          if (queue[i].d < queue[bestI].d) bestI = i;
        }
        const cur = queue[bestI];
        queue[bestI] = queue[queue.length - 1];
        queue.pop();
        if (visited[cur.id]) continue;
        visited[cur.id] = 1;

        if (find(cur.id) === find(bakedAnchor)) {
          target = cur.id;
          break;
        }

        const cx = cur.id % cols;
        const cz = (cur.id - cx) / cols;
        for (const [dx, dz, salt] of dirs) {
          const nx = cx + dx;
          const nz = cz + dz;
          if (nx < 0 || nx >= cols || nz < 0 || nz >= rows) continue;
          const nid = idx(nx, nz);
          if (visited[nid]) continue;
          if (isBaked[nid] && !bakedHasRoads[nid]) continue;
          const nMasl = manifest.heightBase + estimateSyntheticTileGameY(nx + 0.5, nz + 0.5, manifest);
          if (nMasl >= ROAD_MAX_ALTITUDE_MASL) continue;
          const ex = Math.min(cx, nx);
          const ez = Math.min(cz, nz);
          const stepCost =
            (isBaked[nid] || isActive[nid] ? 0.4 : 4.5) +
            hash01(ex, ez, salt) * 2.2 +
            organicNoise2D(nx * 0.35, nz * 0.35, salt + 99) * 1.4;
          const nd = cur.d + stepCost;
          if (nd < dist[nid]) {
            dist[nid] = nd;
            prev[nid] = cur.id;
            queue.push({ id: nid, d: nd });
          }
        }
      }

      if (target !== -1) {
        let curr = target;
        while (prev[curr] !== -1) {
          const p = prev[curr];
          const cx = curr % cols;
          const cz = (curr - cx) / cols;
          const px = p % cols;
          const pz = (p - px) / cols;
          const ax = Math.min(cx, px);
          const az = Math.min(cz, pz);
          const bx = Math.max(cx, px);
          const bz = Math.max(cz, pz);
          addUndirectedEdge(ax, az, bx, bz);
          if (!isBaked[curr]) isActive[curr] = 1;
          if (!isBaked[p]) isActive[p] = 1;
          union(curr, p);
          curr = p;
        }
        union(startRoot, bakedAnchor);
      }
    }
  }

  const removeUndirectedEdge = (ax: number, az: number, bx: number, bz: number): void => {
    const a = idx(ax, az);
    const b = idx(bx, bz);
    if (bx === ax + 1 && bz === az) {
      edgeMask[a] &= ~BIT_E;
      edgeMask[b] &= ~BIT_W;
    } else if (bx === ax - 1 && bz === az) {
      edgeMask[a] &= ~BIT_W;
      edgeMask[b] &= ~BIT_E;
    } else if (bz === az + 1 && bx === ax) {
      edgeMask[a] &= ~BIT_S;
      edgeMask[b] &= ~BIT_N;
    } else if (bz === az - 1 && bx === ax) {
      edgeMask[a] &= ~BIT_N;
      edgeMask[b] &= ~BIT_S;
    }
  };

  // BFS shortest path distance over currently connected synthetic/baked edges (capped at maxHops).
  // Used to form large irregular winding mountain loops instead of tight 2x2 boxes or repeated patterns.
  const shortestPathAtLeast = (startId: number, goalId: number, minHops: number): boolean => {
    if (startId === goalId) return false;
    const seen = new Uint8Array(total);
    const qId: number[] = [startId];
    const qD: number[] = [0];
    seen[startId] = 1;
    let head = 0;
    while (head < qId.length) {
      const cur = qId[head];
      const d = qD[head];
      head++;
      if (d >= minHops - 1) continue;
      const cx = cur % cols;
      const cz = (cur - cx) / cols;
      const m = edgeMask[cur];
      const tryNext = (nx: number, nz: number) => {
        const nid = idx(nx, nz);
        if (nid === goalId) return true;
        if (seen[nid]) return false;
        // Baked tiles act as a unified road anchor for loop distance checks
        if (isBaked[nid]) return false;
        seen[nid] = 1;
        qId.push(nid);
        qD.push(d + 1);
        return false;
      };
      if ((m & BIT_N) && cz > 0 && tryNext(cx, cz - 1)) return false;
      if ((m & BIT_S) && cz + 1 < rows && tryNext(cx, cz + 1)) return false;
      if ((m & BIT_W) && cx > 0 && tryNext(cx - 1, cz)) return false;
      if ((m & BIT_E) && cx + 1 < cols && tryNext(cx + 1, cz)) return false;
    }
    return true;
  };

  // Pass 3a: Turn dangling dead-end leaves into long irregular winding circuits & through-corridors.
  // Phase 1 connects deg=1 -> deg=1 (forming smooth deg=2 corridors without adding T-junctions).
  // Phase 2 closes remaining deg=1 leaves into sparse deg=3 junctions with wide non-repetitive spacing.
  const leafLoopCandidates = unusedActive
    .slice()
    .sort((p, q) => {
      const score = (e: CandEdge) => {
        const salt = e.bx > e.ax ? 4111 : 4219;
        return hash01(e.ax, e.az, salt) + organicNoise2D(e.ax * 0.31, e.az * 0.31, salt + 71) * 0.7;
      };
      return score(p) - score(q);
    });

  const hasAdjacentDeg3 = (ix: number, iz: number): boolean => {
    if (iz > 0 && !isBaked[idx(ix, iz - 1)] && degOf(idx(ix, iz - 1)) >= 3) return true;
    if (iz + 1 < rows && !isBaked[idx(ix, iz + 1)] && degOf(idx(ix, iz + 1)) >= 3) return true;
    if (ix > 0 && !isBaked[idx(ix - 1, iz)] && degOf(idx(ix - 1, iz)) >= 3) return true;
    if (ix + 1 < cols && !isBaked[idx(ix + 1, iz)] && degOf(idx(ix + 1, iz)) >= 3) return true;
    return false;
  };

  for (let phase = 0; phase < 2; phase++) {
    for (let i = 0; i < leafLoopCandidates.length; i++) {
      const e = leafLoopCandidates[i];
      if (hasEdge(e.ax, e.az, e.bx, e.bz)) continue;
      const a = idx(e.ax, e.az);
      const b = idx(e.bx, e.bz);
      const aSyn = !isBaked[a];
      const bSyn = !isBaked[b];
      const da = aSyn ? degOf(a) : 0;
      const db = bSyn ? degOf(b) : 0;

      if (phase === 0) {
        if (!(aSyn && bSyn && da === 1 && db === 1)) continue;
      } else {
        if (!((aSyn && da === 1) || (bSyn && db === 1))) continue;
      }

      const lvlA = levels[a];
      const lvlB = levels[b];
      const isUrbanish = lvlA === 'urban' || lvlB === 'urban' || lvlA === 'suburban' || lvlB === 'suburban';
      if (!isUrbanish) {
        if (da >= 3 || db >= 3) continue;
        // Prevent clustered T-junction blocks in rural hills so roads stay sweeping & varied
        if (phase === 1 && aSyn && da === 2 && hasAdjacentDeg3(e.ax, e.az)) continue;
        if (phase === 1 && bSyn && db === 2 && hasAdjacentDeg3(e.bx, e.bz)) continue;
        if (wouldForm2x2Box(e.ax, e.az, e.bx, e.bz)) continue;
      } else {
        if (da >= 4 || db >= 4) continue;
        if (phase === 1 && da >= 3 && db >= 3) continue;
      }
      if (aSyn && bSyn && !shortestPathAtLeast(a, b, isUrbanish ? 4 : 6)) continue;
      const keepBias = phase === 0 ? 0.94 : isUrbanish ? 0.85 : e.frontier ? 0.76 : 0.64;
      if (hash01(e.ax, e.az, e.bx * 43 + e.bz * 19 + 4603 + phase * 97) > keepBias) continue;
      addUndirectedEdge(e.ax, e.az, e.bx, e.bz);
    }
  }

  // Pass 3b: Sparse organic loop edges (strictly avoiding 2x2 boxes and 4-way checkerboards in rural zones)
  for (let i = 0; i < unusedActive.length; i++) {
    const e = unusedActive[i];
    const a = idx(e.ax, e.az);
    const b = idx(e.bx, e.bz);
    if (hasEdge(e.ax, e.az, e.bx, e.bz)) continue;

    const lvlA = levels[a];
    const lvlB = levels[b];
    const isUrbanish = lvlA === 'urban' || lvlB === 'urban' || lvlA === 'suburban' || lvlB === 'suburban';
    const da = isBaked[a] ? 0 : degOf(a);
    const db = isBaked[b] ? 0 : degOf(b);

    // Strongly forbid creating 4-way intersections in rural/wilderness; keep loops very sparse
    if (!isUrbanish) {
      if (da >= 3 || db >= 3) continue;
      if (da >= 2 && db >= 2 && hash01(e.ax, e.az, 2311) > 0.16) continue;
      if (da === 2 && hasAdjacentDeg3(e.ax, e.az)) continue;
      if (db === 2 && hasAdjacentDeg3(e.bx, e.bz)) continue;
      if (wouldForm2x2Box(e.ax, e.az, e.bx, e.bz)) continue;
    } else {
      if (da >= 4 || db >= 4) continue;
      if (da >= 3 && db >= 3) continue;
    }

    const pLoop =
      e.frontier
        ? lvlA === 'urban' || lvlB === 'urban'
          ? 0.36
          : lvlA === 'suburban' || lvlB === 'suburban'
            ? 0.18
            : 0.08
        : lvlA === 'urban' || lvlB === 'urban'
          ? 0.24
          : lvlA === 'suburban' || lvlB === 'suburban'
            ? 0.12
            : lvlA === 'semi_rural' || lvlB === 'semi_rural'
              ? 0.05
              : lvlA === 'rural' || lvlB === 'rural'
                ? 0.03
                : 0.02;

    if (hash01(e.ax, e.az, e.bx * 31 + e.bz * 17 + 2903) < pLoop) {
      addUndirectedEdge(e.ax, e.az, e.bx, e.bz);
    }
  }

  // Pass 4: Remove any synthetic component still disconnected from baked road anchors
  // (e.g. high-altitude mountain pockets unreachable via Dijkstra below ROAD_MAX_ALTITUDE_MASL).
  if (bakedAnchor !== -1) {
    const reach = new Uint8Array(total);
    const q: number[] = [];
    for (let i = 0; i < total; i++) {
      if (bakedHasRoads[i]) {
        reach[i] = 1;
        q.push(i);
      }
    }
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cx = cur % cols;
      const cz = (cur - cx) / cols;
      const m = edgeMask[cur];
      const pushN = (nx: number, nz: number) => {
        const nid = idx(nx, nz);
        if (!reach[nid]) {
          reach[nid] = 1;
          q.push(nid);
        }
      };
      if ((m & BIT_N) && cz > 0) pushN(cx, cz - 1);
      if ((m & BIT_S) && cz + 1 < rows) pushN(cx, cz + 1);
      if ((m & BIT_W) && cx > 0) pushN(cx - 1, cz);
      if ((m & BIT_E) && cx + 1 < cols) pushN(cx + 1, cz);
    }
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const id = idx(ix, iz);
        if (isBaked[id] || reach[id]) continue;
        if (edgeMask[id] === 0) continue;
        if (iz > 0 && (edgeMask[id] & BIT_N)) removeUndirectedEdge(ix, iz, ix, iz - 1);
        if (iz + 1 < rows && (edgeMask[id] & BIT_S)) removeUndirectedEdge(ix, iz, ix, iz + 1);
        if (ix > 0 && (edgeMask[id] & BIT_W)) removeUndirectedEdge(ix, iz, ix - 1, iz);
        if (ix + 1 < cols && (edgeMask[id] & BIT_E)) removeUndirectedEdge(ix, iz, ix + 1, iz);
        isActive[id] = 0;
      }
    }
  }

  // Pass 5: Iteratively prune dangling synthetic dead-end leaves (deg === 1) so every synthetic
  // road connects meaningfully between real anchors, junctions, or sweeping organic loops.
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const id = idx(ix, iz);
        if (isBaked[id]) continue;
        const m = edgeMask[id];
        if (m === 0 || degOf(id) !== 1) continue;
        if (iz > 0 && (m & BIT_N)) removeUndirectedEdge(ix, iz, ix, iz - 1);
        else if (iz + 1 < rows && (m & BIT_S)) removeUndirectedEdge(ix, iz, ix, iz + 1);
        else if (ix > 0 && (m & BIT_W)) removeUndirectedEdge(ix, iz, ix - 1, iz);
        else if (ix + 1 < cols && (m & BIT_E)) removeUndirectedEdge(ix, iz, ix + 1, iz);
        isActive[id] = 0;
        pruned = true;
      }
    }
  }

  let activeTileCount = 0;
  let emptySyntheticCount = 0;
  const degreeCounts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (let i = 0; i < total; i++) {
    if (isBaked[i]) continue;
    const d = degOf(i);
    degreeCounts[Math.min(4, d)]++;
    if (d === 0) emptySyntheticCount++;
    else activeTileCount++;
  }

  const graph: SyntheticRoadGraph = {
    cols,
    rows,
    edgeMask,
    levels,
    activeTileCount,
    emptySyntheticCount,
    degreeCounts,
  };
  syntheticRoadGraphCache.set(manifest, graph);
  return graph;
}

export function getSyntheticTileEdgeMask(
  ix: number,
  iz: number,
  manifest: AburraManifest
): SyntheticTileEdgeMask {
  const g = getSyntheticRoadGraph(manifest);
  if (ix < 0 || ix >= g.cols || iz < 0 || iz >= g.rows) {
    return { north: false, south: false, west: false, east: false, degree: 0, level: 'wilderness' };
  }
  const id = iz * g.cols + ix;
  const m = g.edgeMask[id];
  const north = (m & BIT_N) !== 0;
  const south = (m & BIT_S) !== 0;
  const west = (m & BIT_W) !== 0;
  const east = (m & BIT_E) !== 0;
  return {
    north,
    south,
    west,
    east,
    degree: (north ? 1 : 0) + (south ? 1 : 0) + (west ? 1 : 0) + (east ? 1 : 0),
    level: g.levels[id],
  };
}

interface BorderRoadEntry {
  edge: 'north' | 'south' | 'west' | 'east';
  lx: number;
  lz: number;
  inDirX: number;
  inDirZ: number;
  roadClass: number;
  widthM: number;
  unpaved: boolean;
  fromRealNeighbor: boolean;
}

/** Collects real border road endpoints from a single loaded baked cardinal neighbor. */
function scanBakedNeighborEdge(
  nt: TileData,
  edge: BorderRoadEntry['edge'],
  tileSizeM: number,
  rurality: TileRuralityProfile
): BorderRoadEntry[] {
  const half = tileSizeM * 0.5;
  const out: BorderRoadEntry[] = [];
  if (!nt.renderRoads || nt.renderRoads.length === 0) return out;
  for (let i = 0; i < nt.renderRoads.length; i++) {
    const r = nt.renderRoads[i];
    if (r.tunnel || r.roadClass > 4 || r.ptsDm.length < 4) continue;
    const n = r.ptsDm.length >> 1;
    const endpoints = [0, n - 1];
    for (const idx of endpoints) {
      const rx = r.ptsDm[idx * 2] * 0.1;
      const rz = r.ptsDm[idx * 2 + 1] * 0.1;
      const adj = idx === 0 ? 1 : n - 2;
      const ax = r.ptsDm[adj * 2] * 0.1;
      const az = r.ptsDm[adj * 2 + 1] * 0.1;

      let match = false;
      let lx = 0;
      let lz = 0;
      let inDirX = 0;
      let inDirZ = 0;

      if (edge === 'north' && rz >= half - BORDER_STITCH_DIST_M) {
        match = true;
        lx = clamp(rx, -half + ROAD_BORDER_INSET_M, half - ROAD_BORDER_INSET_M);
        lz = -half;
        inDirX = rx - ax;
        inDirZ = Math.max(0.25, rz - az);
      } else if (edge === 'south' && rz <= -half + BORDER_STITCH_DIST_M) {
        match = true;
        lx = clamp(rx, -half + ROAD_BORDER_INSET_M, half - ROAD_BORDER_INSET_M);
        lz = half;
        inDirX = rx - ax;
        inDirZ = Math.min(-0.25, rz - az);
      } else if (edge === 'west' && rx >= half - BORDER_STITCH_DIST_M) {
        match = true;
        lx = -half;
        lz = clamp(rz, -half + ROAD_BORDER_INSET_M, half - ROAD_BORDER_INSET_M);
        inDirX = Math.max(0.25, rx - ax);
        inDirZ = rz - az;
      } else if (edge === 'east' && rx <= -half + BORDER_STITCH_DIST_M) {
        match = true;
        lx = half;
        lz = clamp(rz, -half + ROAD_BORDER_INSET_M, half - ROAD_BORDER_INSET_M);
        inDirX = Math.min(-0.25, rx - ax);
        inDirZ = rz - az;
      }

      if (!match) continue;
      if (out.some((e) => Math.hypot(e.lx - lx, e.lz - lz) < 16.0)) continue;

      const dLen = Math.hypot(inDirX, inDirZ) || 1;
      const widthM = clamp(r.widthM, 3.8, 8.0);
      const cls = clamp(r.roadClass, 2, 4);
      out.push({
        edge,
        lx,
        lz,
        inDirX: inDirX / dLen,
        inDirZ: inDirZ / dLen,
        roadClass: cls,
        widthM,
        unpaved: isRoadUnpaved({ roadClass: cls, widthM, unpaved: r.unpaved }, rurality),
        fromRealNeighbor: true,
      });
    }
  }
  return out.slice(0, 3);
}

/**
 * Resolves only the active organic graph border portals for synthetic tile `(ix, iz)`
 * (plus any real loaded baked neighbor border roads touching this tile).
 */
function resolveAllBorderPortals(
  ix: number,
  iz: number,
  manifest: AburraManifest,
  neighborTiles: ProceduralNeighborTiles | undefined,
  rurality: TileRuralityProfile
): BorderRoadEntry[] {
  const half = manifest.tileSize * 0.5;
  const mask = getSyntheticTileEdgeMask(ix, iz, manifest);
  const entries: BorderRoadEntry[] = [];

  const handleEdge = (
    edge: BorderRoadEntry['edge'],
    activeInGraph: boolean,
    nx: number,
    nz: number,
    nt: TileData | null | undefined,
    inDirX: number,
    inDirZ: number
  ) => {
    if (nx < 0 || nx >= manifest.cols || nz < 0 || nz >= manifest.rows) return;
    const nMeta = manifest.tiles[`${nx}_${nz}`];
    if (nMeta) {
      // Cardinal neighbor is a real baked tile: honor its real border roads seamlessly
      if (nt && !nt.isSynthetic) {
        const realHits = scanBakedNeighborEdge(nt, edge, manifest.tileSize, rurality);
        if (realHits.length > 0) {
          for (const h of realHits) entries.push(h);
        }
        return;
      }
      if (!activeInGraph || nMeta.roads === 0) return;
    } else if (!activeInGraph) {
      return;
    }

    // Shared deterministic edge portal (synthetic-to-synthetic OR unloaded baked neighbor)
    const portal =
      edge === 'north'
        ? getHorizontalEdgePortal(ix, iz - 1, manifest)
        : edge === 'south'
          ? getHorizontalEdgePortal(ix, iz, manifest)
          : edge === 'west'
            ? getVerticalEdgePortal(ix - 1, iz, manifest)
            : getVerticalEdgePortal(ix, iz, manifest);

    const lx = edge === 'west' ? -half : edge === 'east' ? half : portal.offsetM;
    const lz = edge === 'north' ? -half : edge === 'south' ? half : portal.offsetM;

    entries.push({
      edge,
      lx,
      lz,
      inDirX,
      inDirZ,
      roadClass: portal.roadClass,
      widthM: portal.widthM,
      unpaved: portal.unpaved,
      fromRealNeighbor: false,
    });
  };

  handleEdge('north', mask.north, ix, iz - 1, neighborTiles?.north, 0, 1);
  handleEdge('south', mask.south, ix, iz + 1, neighborTiles?.south, 0, -1);
  handleEdge('west', mask.west, ix - 1, iz, neighborTiles?.west, 1, 0);
  handleEdge('east', mask.east, ix + 1, iz, neighborTiles?.east, -1, 0);

  return entries;
}

interface SyntheticRoadCurve {
  pts: Array<[number, number]>;
  roadClass: number;
  widthM: number;
  unpaved: boolean;
}

/** Sample a cubic Bezier curve clamped safely inside `[-half, half]`. */
function sampleCubicBezierLocal(
  x0: number,
  z0: number,
  c1x: number,
  c1z: number,
  c2x: number,
  c2z: number,
  x3: number,
  z3: number,
  half: number,
  steps: number
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const w0 = mt * mt * mt;
    const w1 = 3 * mt * mt * t;
    const w2 = 3 * mt * t * t;
    const w3 = t * t * t;
    const lx = i === 0 ? x0 : i === steps ? x3 : clamp(w0 * x0 + w1 * c1x + w2 * c2x + w3 * x3, -half, half);
    const lz = i === 0 ? z0 : i === steps ? z3 : clamp(w0 * z0 + w1 * c1z + w2 * c2z + w3 * z3, -half, half);
    out.push([lx, lz]);
  }
  return out;
}

/**
 * Pure degree-aware curve synthesizer shared identically between the 3D tile generator
 * and the 2D overview renderer:
 * - Degree 0: empty (no roads)
 * - Degree 1: winding dead-end finca/vereda spur
 * - Degree 2: ONE continuous sweeping Bezier curve (NO central hub kink!)
 * - Degree >= 3: organic junction hub skewed toward the centroid of active portals
 */
function buildSyntheticTileRoadCurves(
  ix: number,
  iz: number,
  tileSizeM: number,
  entries: BorderRoadEntry[],
  level: RuralityLevel,
  stepsPerCurve = 12
): { hubX: number; hubZ: number; curves: SyntheticRoadCurve[] } {
  const half = tileSizeM * 0.5;
  const fallbackHub = getSyntheticHubLocalXZ(ix, iz, tileSizeM);
  if (entries.length === 0) {
    return { hubX: fallbackHub.hubX, hubZ: fallbackHub.hubZ, curves: [] };
  }

  const isRuralLike = level === 'semi_rural' || level === 'rural' || level === 'wilderness';
  const r0 = hash01(ix, iz, 3109);
  const r1 = hash01(ix, iz, 3323);
  const r2 = hash01(ix, iz, 3557);

  // Degree 1 (only from a real baked road border entry or neighbor mismatch):
  // short graceful turnaround curving gently inward instead of a long track to nowhere
  if (entries.length === 1) {
    const e = entries[0];
    const spurLen = (isRuralLike ? 46 : 56) + r0 * (isRuralLike ? 38 : 34);
    const bendAng = (r1 * 2 - 1) * (isRuralLike ? 0.65 : 0.35);
    const cosB = Math.cos(bendAng);
    const sinB = Math.sin(bendAng);
    const tx = e.inDirX * cosB - e.inDirZ * sinB;
    const tz = e.inDirX * sinB + e.inDirZ * cosB;
    const endX = clamp(e.lx + tx * spurLen, -half + 42, half - 42);
    const endZ = clamp(e.lz + tz * spurLen, -half + 42, half - 42);

    const perpX = -e.inDirZ;
    const perpZ = e.inDirX;
    const sSide = (r2 * 2 - 1) * (isRuralLike ? 22 : 12);
    const c1x = clamp(e.lx + e.inDirX * spurLen * 0.38 + perpX * sSide * 0.5, -half + 24, half - 24);
    const c1z = clamp(e.lz + e.inDirZ * spurLen * 0.38 + perpZ * sSide * 0.5, -half + 24, half - 24);
    const c2x = clamp(endX - tx * spurLen * 0.32 - perpX * sSide * 0.4, -half + 24, half - 24);
    const c2z = clamp(endZ - tz * spurLen * 0.32 - perpZ * sSide * 0.4, -half + 24, half - 24);

    return {
      hubX: endX,
      hubZ: endZ,
      curves: [
        {
          pts: sampleCubicBezierLocal(e.lx, e.lz, c1x, c1z, c2x, c2z, endX, endZ, half, stepsPerCurve),
          roadClass: e.roadClass,
          widthM: e.widthM,
          unpaved: e.unpaved,
        },
      ],
    };
  }

  // Degree 2: ONE continuous smooth sweeping curve directly between the two portals!
  if (entries.length === 2) {
    const a = entries[0];
    const b = entries[1];
    const chord = Math.hypot(b.lx - a.lx, b.lz - a.lz) || 1;
    const handle = clamp(chord * (isRuralLike ? 0.36 : 0.32), 55, 195);
    const nx = -(b.lz - a.lz) / chord;
    const nz = (b.lx - a.lx) / chord;
    const sweep = (r0 * 2 - 1) * (isRuralLike ? Math.min(82, chord * 0.24) : Math.min(28, chord * 0.1));
    const sTwist = (r1 * 2 - 1) * (isRuralLike ? 32 : 10);

    const c1x = clamp(a.lx + a.inDirX * handle + nx * (sweep + sTwist), -half + 20, half - 20);
    const c1z = clamp(a.lz + a.inDirZ * handle + nz * (sweep + sTwist), -half + 20, half - 20);
    const c2x = clamp(b.lx + b.inDirX * handle + nx * (sweep - sTwist), -half + 20, half - 20);
    const c2z = clamp(b.lz + b.inDirZ * handle + nz * (sweep - sTwist), -half + 20, half - 20);

    const pts = sampleCubicBezierLocal(
      a.lx,
      a.lz,
      c1x,
      c1z,
      c2x,
      c2z,
      b.lx,
      b.lz,
      half,
      stepsPerCurve + 4
    );
    const mid = pts[pts.length >> 1];
    return {
      hubX: mid[0],
      hubZ: mid[1],
      curves: [
        {
          pts,
          roadClass: Math.min(a.roadClass, b.roadClass),
          widthM: Math.max(a.widthM, b.widthM),
          unpaved: a.unpaved || b.unpaved,
        },
      ],
    };
  }

  // Degree 3 or 4 (actual T-junction or rare 4-way crossing):
  // Skew hub toward the centroid of the active portals + organic jitter
  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < entries.length; i++) {
    sumX += entries[i].lx;
    sumZ += entries[i].lz;
  }
  const cx = sumX / entries.length;
  const cz = sumZ / entries.length;
  const hubX = clamp(cx * 0.55 + fallbackHub.hubX * 0.65, -half + 68, half - 68);
  const hubZ = clamp(cz * 0.55 + fallbackHub.hubZ * 0.65, -half + 68, half - 68);

  const curves: SyntheticRoadCurve[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const dist = Math.hypot(hubX - e.lx, hubZ - e.lz) || 1;
    const h = clamp(dist * 0.36, 28, 120);
    const perpX = -(hubZ - e.lz) / dist;
    const perpZ = (hubX - e.lx) / dist;
    const wiggle = (hash01(ix, iz, 4001 + i * 97) * 2 - 1) * (isRuralLike ? 26 : 9);
    const c1x = clamp(e.lx + e.inDirX * h + perpX * wiggle * 0.45, -half + 16, half - 16);
    const c1z = clamp(e.lz + e.inDirZ * h + perpZ * wiggle * 0.45, -half + 16, half - 16);
    const c2x = clamp((e.lx + hubX) * 0.5 + hubX * 0.0 + perpX * wiggle * 0.65, -half + 16, half - 16);
    const c2z = clamp((e.lz + hubZ) * 0.5 + hubZ * 0.0 + perpZ * wiggle * 0.65, -half + 16, half - 16);
    curves.push({
      pts: sampleCubicBezierLocal(e.lx, e.lz, c1x, c1z, c2x, c2z, hubX, hubZ, half, stepsPerCurve),
      roadClass: e.roadClass,
      widthM: e.widthM,
      unpaved: e.unpaved,
    });
  }

  return { hubX, hubZ, curves };
}

/**
 * Generates packed world-XZ road segments (`[x0, z0, x1, z1, ...]`) for all synthetic
 * tiles inside the manifest rectangle using the exact same organic graph & degree-aware
 * curves as the 3D world generator.
 */
export function generateOverviewSyntheticRoadSegments(
  manifest: AburraManifest
): { paved: Float32Array; unpaved: Float32Array } {
  const paved: number[] = [];
  const unpaved: number[] = [];
  const ts = manifest.tileSize;
  const half = ts * 0.5;
  const ox = manifest.gridOriginXZ.minX;
  const oz = manifest.gridOriginXZ.minZ;
  const graph = getSyntheticRoadGraph(manifest);

  for (let iz = 0; iz < manifest.rows; iz++) {
    for (let ix = 0; ix < manifest.cols; ix++) {
      if (manifest.tiles[`${ix}_${iz}`]) continue;
      const id = iz * graph.cols + ix;
      const m = graph.edgeMask[id];
      if (m === 0) continue;

      const entries: BorderRoadEntry[] = [];
      if (m & BIT_N) {
        const p = getHorizontalEdgePortal(ix, iz - 1, manifest);
        entries.push({ edge: 'north', lx: p.offsetM, lz: -half, inDirX: 0, inDirZ: 1, roadClass: p.roadClass, widthM: p.widthM, unpaved: p.unpaved, fromRealNeighbor: false });
      }
      if (m & BIT_S) {
        const p = getHorizontalEdgePortal(ix, iz, manifest);
        entries.push({ edge: 'south', lx: p.offsetM, lz: half, inDirX: 0, inDirZ: -1, roadClass: p.roadClass, widthM: p.widthM, unpaved: p.unpaved, fromRealNeighbor: false });
      }
      if (m & BIT_W) {
        const p = getVerticalEdgePortal(ix - 1, iz, manifest);
        entries.push({ edge: 'west', lx: -half, lz: p.offsetM, inDirX: 1, inDirZ: 0, roadClass: p.roadClass, widthM: p.widthM, unpaved: p.unpaved, fromRealNeighbor: false });
      }
      if (m & BIT_E) {
        const p = getVerticalEdgePortal(ix, iz, manifest);
        entries.push({ edge: 'east', lx: half, lz: p.offsetM, inDirX: -1, inDirZ: 0, roadClass: p.roadClass, widthM: p.widthM, unpaved: p.unpaved, fromRealNeighbor: false });
      }

      const cx = ox + (ix + 0.5) * ts;
      const cz = oz + (iz + 0.5) * ts;
      const { curves } = buildSyntheticTileRoadCurves(ix, iz, ts, entries, graph.levels[id], 7);
      for (let ci = 0; ci < curves.length; ci++) {
        const c = curves[ci];
        const target = c.unpaved ? unpaved : paved;
        for (let k = 0; k < c.pts.length - 1; k++) {
          target.push(
            cx + c.pts[k][0],
            cz + c.pts[k][1],
            cx + c.pts[k + 1][0],
            cz + c.pts[k + 1][1]
          );
        }
      }
    }
  }

  return {
    paved: new Float32Array(paved),
    unpaved: new Float32Array(unpaved),
  };
}

function pointToSegDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-6 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = clamp01(t);
  const dx = px - (ax + vx * t);
  const dz = pz - (az + vz * t);
  return dx * dx + dz * dz;
}

function pickStyleCode(
  weights: ReadonlyArray<{ styleCode: number; weight: number }>,
  rng: () => number
): number {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i].weight;
  if (total <= 0) return 0;
  let target = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    target -= weights[i].weight;
    if (target <= 0) return weights[i].styleCode;
  }
  return weights[0].styleCode;
}

function buildRotatedRectPolyDm(
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  angleRad: number
): number[] {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const corners: ReadonlyArray<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ];
  const poly: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [lx, lz] = corners[i];
    const x = cx + lx * cos - lz * sin;
    const z = cz + lx * sin + lz * cos;
    poly.push(Math.round(x * 10), Math.round(z * 10));
  }
  return poly;
}

/**
 * Generates a full deterministic `TileData` object for an unbaked slot `(ix, iz)`
 * inside the 40x72 Aburrá Valley rectangle, seamlessly reflecting surrounding
 * terrain, rurality, road continuity, building typology, and vegetation.
 */
export function generateProceduralTileData(
  ix: number,
  iz: number,
  manifest: AburraManifest,
  heightGrid: DecodedHeightGrid,
  neighborTiles?: ProceduralNeighborTiles
): TileData {
  const tileSizeM = manifest.tileSize;
  const half = tileSizeM * 0.5;
  const centerX = manifest.gridOriginXZ.minX + (ix + 0.5) * tileSizeM;
  const centerZ = manifest.gridOriginXZ.minZ + (iz + 0.5) * tileSizeM;
  const rng = makeTileRng(ix, iz, 1337);

  const ctx = analyzeSurroundingTileContext(ix, iz, manifest, neighborTiles, heightGrid);
  const ruralityProfile: TileRuralityProfile = {
    score: ctx.ruralityScore,
    level: ctx.level,
    buildingCount: Math.round(ctx.avgBuildingsPerTile),
    avgFloors: ctx.avgFloors,
    dominantStyleCode: ctx.styleWeights[0]?.styleCode ?? 0,
    meanSpacingM: ctx.meanSpacingM,
    avgFootprintM: ctx.avgFootprintM,
    meanElevationM: ctx.meanElevationM,
    meanSlope: ctx.meanSlope,
    roadLengthM: ctx.avgRoadsPerTile * 95,
    greenCoverage: ctx.greenCoverage,
  };

  let idSeq = 1;
  const renderRoads: RenderRoad[] = [];
  const buildings: TileBuilding[] = [];
  const green: TileGreenArea[] = [];
  const trees: TileTree[] = [];

  const isNearRoad = (px: number, pz: number, clearanceM: number): boolean => {
    for (let i = 0; i < renderRoads.length; i++) {
      const r = renderRoads[i];
      const padSq = (r.widthM * 0.5 + clearanceM) ** 2;
      const pts = r.ptsDm;
      const n = pts.length >> 1;
      for (let k = 0; k < n - 1; k++) {
        if (
          pointToSegDistSq(
            px,
            pz,
            pts[k * 2] * 0.1,
            pts[k * 2 + 1] * 0.1,
            pts[(k + 1) * 2] * 0.1,
            pts[(k + 1) * 2 + 1] * 0.1
          ) <= padSq
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const placedCenters: Array<{ x: number; z: number; r: number }> = [];
  const isNearBuilding = (px: number, pz: number, radiusM: number): boolean => {
    for (let i = 0; i < placedCenters.length; i++) {
      const b = placedCenters[i];
      const minD = b.r + radiusM;
      const dx = px - b.x;
      const dz = pz - b.z;
      if (dx * dx + dz * dz < minD * minD) return true;
    }
    return false;
  };

  // 1. Organic Degree-Aware Road Network (synced identically with 2D overview maps)
  // - Outer cordillera mountain ring tiles & terrain above ROAD_MAX_ALTITUDE_MASL stay roadless
  // - Degree 0: completely empty roadless mountain/forest tile
  // - Degree 1: winding dead-end finca/vereda spur
  // - Degree 2: ONE continuous smooth Bezier through-road (NO central hub kink!)
  // - Degree >= 3: organic T-junction or rare 4-way crossing
  const isOuterRing = isOuterMountainRingTile(ix, iz, manifest);
  const maxRoadGameY = ROAD_MAX_ALTITUDE_MASL - manifest.heightBase;
  const maxBuildingGameY = BUILDING_MAX_ALTITUDE_MASL - manifest.heightBase;
  const graphMask = getSyntheticTileEdgeMask(ix, iz, manifest);
  const entries = isOuterRing
    ? []
    : resolveAllBorderPortals(ix, iz, manifest, neighborTiles, ruralityProfile);
  const isRuralLike = ctx.level === 'semi_rural' || ctx.level === 'rural' || ctx.level === 'wilderness';
  const { curves } = buildSyntheticTileRoadCurves(
    ix,
    iz,
    tileSizeM,
    entries,
    graphMask.level,
    12
  );

  // Connected corridors (degree >= 2) are already constrained below ROAD_MAX_ALTITUDE_MASL
  // in the road graph; keep them unbroken border-to-border so neighbors never disconnect mid-tile.
  const isThroughCorridor = entries.length >= 2;
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    let trimmed: Array<[number, number]> = [];
    if (isThroughCorridor) {
      trimmed = c.pts;
    } else {
      for (let k = 0; k < c.pts.length; k++) {
        const [px, pz] = c.pts[k];
        const py = sampleGridBilinearLocal(heightGrid, tileSizeM, px, pz);
        const slope = sampleGridSlopeLocal(heightGrid, tileSizeM, px, pz);
        if (py > maxRoadGameY + 120 || slope > 0.95) {
          if (k >= 2) break;
          trimmed = [];
          break;
        }
        trimmed.push([px, pz]);
      }
    }
    if (trimmed.length < 2) continue;

    const ptsDm: number[] = [];
    for (let k = 0; k < trimmed.length; k++) {
      ptsDm.push(Math.round(trimmed[k][0] * 10), Math.round(trimmed[k][1] * 10));
    }
    renderRoads.push({
      osmId: makeSyntheticId(ix, iz, idSeq++),
      roadClass: c.roadClass,
      widthM: c.widthM,
      oneway: 0,
      name: c.unpaved ? (ctx.level === 'semi_rural' ? 'Vía Veredal' : 'Trocha Rural') : 'Vía Local',
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm,
      unpaved: c.unpaved,
    });
  }

  // 3. Place context-matched buildings (urban blocks along roads vs sparse rural fincas)
  const targetBuildings =
    ctx.level === 'wilderness'
      ? 0
      : ctx.level === 'rural'
        ? Math.min(10, Math.max(1, Math.round(ctx.avgBuildingsPerTile || 2 + rng() * 4)))
        : ctx.level === 'semi_rural'
          ? Math.min(34, Math.max(6, Math.round(ctx.avgBuildingsPerTile || 12 + rng() * 14)))
          : ctx.level === 'suburban'
            ? Math.min(90, Math.max(20, Math.round(ctx.avgBuildingsPerTile * 0.6)))
            : Math.min(140, Math.max(40, Math.round(ctx.avgBuildingsPerTile * 0.45)));

  const maxSlope = ctx.level === 'urban' ? 0.40 : 0.34;
  const tryPlaceBuilding = (cx: number, cz: number, angleRad: number, maxFloorsOverride?: number): boolean => {
    const halfMargin = half - 22;
    if (Math.abs(cx) > halfMargin || Math.abs(cz) > halfMargin) return false;
    const slope = sampleGridSlopeLocal(heightGrid, tileSizeM, cx, cz);
    if (slope > maxSlope) return false;

    const baseSpan = clamp(ctx.avgFootprintM * (0.78 + rng() * 0.46), 6.0, isRuralLike ? 13.5 : 17.0);
    const halfW = baseSpan * (0.42 + rng() * 0.22);
    const halfD = baseSpan * (0.36 + rng() * 0.22);
    const radius = Math.hypot(halfW, halfD);

    if (isNearRoad(cx, cz, radius + 2.8)) return false;
    const minSpacingPad = isRuralLike ? Math.max(12, ctx.meanSpacingM * 0.28) : 2.5;
    if (isNearBuilding(cx, cz, radius + minSpacingPad)) return false;

    const groundY = sampleGridBilinearLocal(heightGrid, tileSizeM, cx, cz);
    if (isOuterRing || groundY > maxBuildingGameY) return false;
    const styleCode = pickStyleCode(ctx.styleWeights, rng);
    const rawFloors = Math.round(ctx.avgFloors + (rng() - 0.45) * 1.4);
    const floors = clamp(rawFloors, 1, maxFloorsOverride ?? (isRuralLike ? 2 : 5));
    const heightDm = Math.round((floors * 3.0 + (rng() - 0.5) * 0.5) * 10);

    buildings.push({
      osmId: makeSyntheticId(ix, iz, idSeq++),
      styleCode,
      floors,
      heightDm,
      baseYdm: Math.round(groundY * 10),
      name: '',
      polyDm: buildRotatedRectPolyDm(cx, cz, halfW, halfD, angleRad),
    });
    placedCenters.push({ x: cx, z: cz, r: radius });
    return true;
  };

  // First try placing buildings neatly along generated roads
  if (renderRoads.length > 0 && targetBuildings > 0) {
    const setback = isRuralLike ? 18.0 : 12.5;
    for (let ri = 0; ri < renderRoads.length && buildings.length < targetBuildings; ri++) {
      const r = renderRoads[ri];
      const pts = r.ptsDm;
      const n = pts.length >> 1;
      for (let k = 0; k < n - 1 && buildings.length < targetBuildings; k++) {
        const ax = pts[k * 2] * 0.1;
        const az = pts[k * 2 + 1] * 0.1;
        const bx = pts[(k + 1) * 2] * 0.1;
        const bz = pts[(k + 1) * 2 + 1] * 0.1;
        const dx = bx - ax;
        const dz = bz - az;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 12) continue;
        const ang = Math.atan2(dz, dx);
        const nx = -dz / segLen;
        const nz = dx / segLen;
        const step = isRuralLike ? Math.max(38, ctx.meanSpacingM * 0.65) : Math.max(16, ctx.avgFootprintM + 6);
        const count = Math.floor(segLen / step);
        for (let s = 0; s <= count && buildings.length < targetBuildings; s++) {
          const t = count > 0 ? s / count : 0.5;
          const mx = ax + dx * t;
          const mz = az + dz * t;
          for (const side of [-1, 1]) {
            if (buildings.length >= targetBuildings) break;
            if (isRuralLike && rng() > 0.42) continue;
            const dOff = r.widthM * 0.5 + setback + (rng() - 0.3) * (isRuralLike ? 14 : 3.5);
            tryPlaceBuilding(mx + nx * side * dOff, mz + nz * side * dOff, ang);
          }
        }
      }
    }
  }

  // Fill remaining rural fincas organically across flatter benches
  let attempts = 0;
  const maxAttempts = targetBuildings * 10 + 20;
  while (buildings.length < targetBuildings && attempts < maxAttempts) {
    attempts++;
    const cx = (rng() * 2 - 1) * (half - 32);
    const cz = (rng() * 2 - 1) * (half - 32);
    tryPlaceBuilding(cx, cz, rng() * Math.PI, isRuralLike ? 2 : 4);
  }

  // 4. Lush Andean cloud-forest vegetation (dense canopy across outer mountain boundaries & wilderness)
  const outerRingDist = isOuterRing ? getOuterMountainRingDist(ix + 0.5, iz + 0.5, manifest) : 0;
  const ringRamp = clamp01(outerRingDist / 2.2);
  const forestNoiseTile = organicNoise2D(ix * 0.42, iz * 0.42, 7331);
  const targetTrees = isOuterRing
    ? Math.round(620 + ringRamp * 240 + forestNoiseTile * 140)
    : ctx.level === 'wilderness'
      ? Math.round(460 + forestNoiseTile * 120)
      : ctx.level === 'rural'
        ? Math.round(240 + forestNoiseTile * 70)
        : ctx.level === 'semi_rural'
          ? Math.round(120 + forestNoiseTile * 35)
          : ctx.level === 'suburban'
            ? Math.round(48 + forestNoiseTile * 18)
            : 16;
  const isDenseForestTile = isOuterRing || ctx.level === 'wilderness';
  const maxTreeAttempts = isDenseForestTile ? Math.round(targetTrees * 2.6) : targetTrees * 2;
  for (let i = 0; i < maxTreeAttempts && trees.length < targetTrees; i++) {
    const tx = (rng() * 2 - 1) * (half - 10);
    const tz = (rng() * 2 - 1) * (half - 10);
    const tyMasl = manifest.heightBase + sampleGridBilinearLocal(heightGrid, tileSizeM, tx, tz);
    if (tyMasl >= TREELINE_END_MASL) continue;
    if (tyMasl > TREELINE_START_MASL) {
      const keepProb = 1 - (tyMasl - TREELINE_START_MASL) / (TREELINE_END_MASL - TREELINE_START_MASL);
      if (rng() > keepProb) continue;
    }
    if (isDenseForestTile) {
      // Gentle canopy clustering so boundary mountains read as continuous lush cloud forest
      const grove = organicNoise2D((centerX + tx) * 0.011, (centerZ + tz) * 0.011, 8821);
      if (grove < 0.14 && rng() > 0.65) continue;
    }
    if (isNearRoad(tx, tz, 5.0)) continue;
    if (isNearBuilding(tx, tz, 5.5)) continue;
    trees.push({
      osmId: makeSyntheticId(ix, iz, idSeq++),
      kind: 'tree',
      ptsDm: [Math.round(tx * 10), Math.round(tz * 10)],
    });
  }

  return {
    id: `${ix}_${iz}`,
    ix,
    iz,
    centerX,
    centerZ,
    region: ctx.region,
    renderRoads,
    graphEdges: [],
    buildings,
    water: [],
    green,
    rail: [],
    pois: [],
    trees,
    streetLamps: [],
    trafficSignals: [],
    crossings: [],
    plazas: [],
    boundaryGrid: {
      cellSizeM: tileSizeM / 4,
      cols: 4,
      rows: 4,
      municipalityIds: new Array<number>(16).fill(-1),
      barrioIds: new Array<number>(16).fill(-1),
    },
    isSynthetic: true,
  };
}
