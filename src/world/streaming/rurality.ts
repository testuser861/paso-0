import type { DecodedHeightGrid, RenderRoad, TileData, TileGreenArea } from './types';

export type RuralityLevel = 'urban' | 'suburban' | 'semi_rural' | 'rural' | 'wilderness';

export interface RuralityMetricsInput {
  buildingCount: number;
  roadCount: number;
  roadLengthM: number;
  avgFloors: number;
  greenCoverage: number;
  meanElevationM: number;
  meanSlope: number;
}

export interface TileRuralityProfile {
  /** Normalized rurality score in [0, 1] where 0 = dense urban core and 1 = pristine mountain wilderness. */
  score: number;
  level: RuralityLevel;
  buildingCount: number;
  avgFloors: number;
  dominantStyleCode: number;
  meanSpacingM: number;
  avgFootprintM: number;
  meanElevationM: number;
  meanSlope: number;
  roadLengthM: number;
  greenCoverage: number;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function polyAreaM2(ptsDm: ReadonlyArray<number>): number {
  const n = ptsDm.length >> 1;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ptsDm[i * 2] * 0.1;
    const z0 = ptsDm[i * 2 + 1] * 0.1;
    const x1 = ptsDm[j * 2] * 0.1;
    const z1 = ptsDm[j * 2 + 1] * 0.1;
    sum += x0 * z1 - x1 * z0;
  }
  return Math.abs(sum) * 0.5;
}

function polylineLengthM(ptsDm: ReadonlyArray<number>): number {
  const n = ptsDm.length >> 1;
  if (n < 2) return 0;
  let len = 0;
  for (let i = 0; i < n - 1; i++) {
    const dx = (ptsDm[(i + 1) * 2] - ptsDm[i * 2]) * 0.1;
    const dz = (ptsDm[(i + 1) * 2 + 1] - ptsDm[i * 2 + 1]) * 0.1;
    len += Math.hypot(dx, dz);
  }
  return len;
}

function estimateBuildingFootprintSpanM(polyDm: ReadonlyArray<number>): number {
  const n = polyDm.length >> 1;
  if (n < 3) return 8;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = polyDm[i * 2] * 0.1;
    const z = polyDm[i * 2 + 1] * 0.1;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return Math.max(4, Math.min(60, 0.5 * ((maxX - minX) + (maxZ - minZ))));
}

function computeGreenCoverage(green: ReadonlyArray<TileGreenArea> | undefined, tileAreaM2: number): number {
  if (!green || green.length === 0 || tileAreaM2 <= 0) return 0;
  let total = 0;
  for (let i = 0; i < green.length; i++) {
    total += polyAreaM2(green[i].ptsDm);
  }
  return clamp01(total / tileAreaM2);
}

function sampleElevationStats(
  grid: DecodedHeightGrid,
  tileSizeM: number
): { meanElevationM: number; meanSlope: number } {
  const n = grid.samplesPerSide;
  const ys = grid.heightsY;
  if (n < 2 || ys.length < n * n) {
    return { meanElevationM: grid.heightBase, meanSlope: 0 };
  }
  const spacing = tileSizeM / (n - 1);
  const step = Math.max(1, Math.floor((n - 1) / 16));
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
    meanSlope: slopeCount > 0 ? slopeSum / slopeCount : 0,
  };
}

export function ruralityLevelFromScore(score: number): RuralityLevel {
  if (score < 0.25) return 'urban';
  if (score < 0.48) return 'suburban';
  if (score < 0.68) return 'semi_rural';
  if (score < 0.86) return 'rural';
  return 'wilderness';
}

/**
 * Pure rurality scorer calibrated to Aburrá Valley baked tiles (500 x 500 m).
 * Works for both full decoded tiles and lightweight manifest statistics.
 */
export function computeRuralityScoreFromMetrics(input: RuralityMetricsInput): number {
  const b = Math.max(0, input.buildingCount);
  const roadLen = Math.max(0, input.roadLengthM);
  const floors = Math.max(0, input.avgFloors);
  const green = clamp01(input.greenCoverage);
  const elev = input.meanElevationM;
  const slope = Math.max(0, input.meanSlope);

  // Building density dominates urbanization (log curve separates 0, 2, 20, 80, 400+ cleanly)
  const bUrban = clamp01(Math.log1p(b) / Math.log1p(450));
  // Road network length (dense city tile ~3000-7000 m, semi-rural ~500-1500 m, rural ~0-400 m)
  const rUrban = clamp01(Math.log1p(roadLen) / Math.log1p(4200));
  // Height factor (low single-story fincas stay rural; 3+ story corridors are urban)
  const hUrban = b > 0 ? clamp01((floors - 1.0) / 3.5) : 0;

  let urbanity = bUrban * 0.62 + rUrban * 0.28 + hUrban * 0.10;

  // Boost genuinely dense neighborhood cores without needing skyscrapers
  if (b >= 400) urbanity = Math.max(urbanity, 0.82);
  else if (b >= 150 && roadLen >= 1500) urbanity = Math.max(urbanity, 0.72);
  else if (b >= 60) urbanity = Math.max(urbanity, 0.56);
  else if (b >= 15) urbanity = Math.max(urbanity, 0.36);

  // Gentle rural pushers from mountain terrain and green cover
  const greenRural = green * 0.10;
  const slopeRural = clamp01((slope - 0.16) / 0.38) * 0.11;
  const elevRural = clamp01((elev - 1750) / 900) * 0.08;

  // Keep true wilderness near 1.0 when empty of buildings and roads
  if (b === 0 && roadLen < 120) {
    return clamp01(0.88 + Math.min(0.12, slopeRural * 0.6 + elevRural * 0.6 + green * 0.04));
  }

  return clamp01(1.0 - urbanity + greenRural + slopeRural + elevRural - 0.04);
}

/**
 * Computes structural metrics and rurality profile for a decoded tile.
 */
export function classifySingleTileRurality(
  tile: TileData,
  grid: DecodedHeightGrid | null | undefined,
  tileSizeM: number
): TileRuralityProfile {
  const bCount = tile.buildings.length;
  let floorsSum = 0;
  let spanSum = 0;
  const styleCounts = new Map<number, number>();
  for (let i = 0; i < bCount; i++) {
    const b = tile.buildings[i];
    floorsSum += Math.max(1, b.floors || 1);
    spanSum += estimateBuildingFootprintSpanM(b.polyDm);
    const sc = b.styleCode ?? 0;
    styleCounts.set(sc, (styleCounts.get(sc) ?? 0) + 1);
  }
  const avgFloors = bCount > 0 ? floorsSum / bCount : 1.0;
  const avgFootprintM = bCount > 0 ? spanSum / bCount : 9.0;
  let dominantStyleCode = 0;
  let bestStyleCount = -1;
  styleCounts.forEach((cnt, code) => {
    if (cnt > bestStyleCount) {
      bestStyleCount = cnt;
      dominantStyleCode = code;
    }
  });

  // Estimate typical nearest-neighbor center-to-center building spacing (fast grid-free approximation)
  const tileAreaM2 = tileSizeM * tileSizeM;
  const meanSpacingM = bCount >= 2 ? Math.max(6, Math.min(180, Math.sqrt(tileAreaM2 / bCount))) : 160;

  let roadLengthM = 0;
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (r.tunnel || r.roadClass > 4) continue;
    roadLengthM += polylineLengthM(r.ptsDm);
  }

  const greenCoverage = computeGreenCoverage(tile.green, tileAreaM2);
  const { meanElevationM, meanSlope } = grid
    ? sampleElevationStats(grid, tileSizeM)
    : { meanElevationM: 1550, meanSlope: 0.12 };

  const score = computeRuralityScoreFromMetrics({
    buildingCount: bCount,
    roadCount: tile.renderRoads.length,
    roadLengthM,
    avgFloors,
    greenCoverage,
    meanElevationM,
    meanSlope,
  });

  return {
    score,
    level: ruralityLevelFromScore(score),
    buildingCount: bCount,
    avgFloors,
    dominantStyleCode,
    meanSpacingM,
    avgFootprintM,
    meanElevationM,
    meanSlope,
    roadLengthM,
    greenCoverage,
  };
}

/**
 * Classifies a tile's rurality, gently smoothing (20%) with loaded neighbors
 * so road paving transitions feel natural across tile boundaries.
 */
export function classifyTileRurality(
  tile: TileData,
  grid: DecodedHeightGrid | null | undefined,
  tileSizeM: number,
  neighborTiles?: ReadonlyArray<TileData>
): TileRuralityProfile {
  const self = classifySingleTileRurality(tile, grid, tileSizeM);
  if (!neighborTiles || neighborTiles.length === 0) return self;

  let sum = 0;
  let count = 0;
  for (let i = 0; i < neighborTiles.length; i++) {
    const nt = neighborTiles[i];
    if (!nt) continue;
    const np = classifySingleTileRurality(nt, null, tileSizeM);
    sum += np.score;
    count++;
  }
  if (count === 0) return self;

  const neighborAvg = sum / count;
  const blended = clamp01(self.score * 0.8 + neighborAvg * 0.2);
  return {
    ...self,
    score: blended,
    level: ruralityLevelFromScore(blended),
  };
}

/**
 * Determines whether a road should be rendered as an unpaved dirt/gravel road
 * ("vía destapada") with zero painted lane markings and zero raised concrete sidewalks.
 *
 * Explicit `road.unpaved` always wins when set.
 */
export function isRoadUnpaved(
  road: Pick<RenderRoad, 'roadClass' | 'widthM' | 'unpaved'>,
  rurality?: Pick<TileRuralityProfile, 'score'> | null
): boolean {
  if (road.unpaved === true) return true;
  if (road.unpaved === false) return false;
  if (!rurality) return false;
  const s = rurality.score;
  const cls = road.roadClass;
  if (cls <= 1) return false; // Motorways, trunks, and primaries remain paved
  if (cls === 2) return s >= 0.88 && road.widthM <= 7.0;
  if (cls === 3) return s >= 0.62 && road.widthM <= 6.5;
  if (cls === 4) return s >= 0.42;
  return s >= 0.55; // Rural footpaths/trails
}
