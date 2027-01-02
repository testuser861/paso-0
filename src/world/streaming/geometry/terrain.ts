import * as THREE from 'three';
import {
  computeBuildingArchSpec,
  emitEdgeArchitecturalDetails,
  emitRooftopDetails,
  ensureOutwardPolygonWinding,
  pushVerticalQuad,
  type ArchLayerBuffer,
} from '../../../game3d/buildingArchitecture';
import { sampleHeightGridBilinear } from '../aburraReaders';
import {
  buildTileRoadSurfaceIndex,
  sampleTerrainTriangleY,
  type SidewalkEmitMask,
  type TileRoadSurfaceIndex,
} from '../roadSurfaceIndex';
import type { IntersectionExclusionZone } from '../roadIntersections';
import {
  bindCrossBorderJunctionLegs,
  bindShortConnectorContinuations,
  relockShortConnectorSeams,
  GRADING_MAX_SLOPE,
  MAX_TERRAIN_GRADE_DELTA_M,
  MAX_VEHICULAR_ROAD_CLASS,
  PEDESTRIAN_Y_OFFSET_M,
  ROAD_UNIFIED_Y_OFFSET_M,
  applyJunctionTransitionsToProfiles,
  snapBorderProfilesToUnownedJunctions,
  buildJunctionDebugData,
  buildSyntheticGraphFromRoads,
  computeTileJunctionNetwork,
  evalJunctionSurfaceY,
  isPointInAnyJunctionPolygon,
  pointToPolygonSignedDistXZ,
  splitAndTrimRoadsAtJunctions,
  splitSyntheticSameLayerCrossings,
  type ComputedJunction,
  type JunctionDebugData,
  type ProfileEndpointBinding,
} from '../roadJunctions';
import {
  buildLinearWaterChannelMask,
  buildTileWaterProfiles,
  carveLinearRiverbedsAndBanksExperimental,
  carveRiverbedsAndBanks,
  computeSymmetricBorderRiverbedCaps,
  evalLinearWaterY,
  evalWaterProfileAt,
  filterCulvertedLinearWaterExperimental,
  stitchExperimentalLinearWaterProfiles,
  WATER_MAX_SLOPE,
  type TileWaterProfiles,
} from '../waterProfile';
import {
  detectAndHarmonizeRoadCorridors,
  rebuildCorridorMediansFromFinalProfiles,
  trimOverlappingSameLayerCarriageways,
  type CorridorAnalysisResult,
} from '../roadCorridors';
import {
  BRIDGE_DECK_THICKNESS_M,
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  BRIDGE_TILE_MARGIN_M,
  hasBridgeInTileRectPlusMargin,
  relockBridgeAbutmentSeams,
  solveBridgeProfilesFromApproaches,
  type BridgeGroupInfo,
  type BridgeImpossibleEntry,
  type BridgePillarSpec,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedBridgeGroup,
  type SolvedGroupEdge,
} from '../bridgeSolver';
import {
  clipJunctionsAgainstLowerLevelRoadsExperimental,
  experimentalPreprocessRoads,
  filterExperimentalJunctionNetwork,
  harmonizeChainedDegree2Transitions,
  miterDegree2RoadSeams,
  reconcileLegEndpointsWithClippedJunctionsExperimental,
} from '../experimental/topologiaCruces';
import {
  RETAINING_WALL_EXP_TARGET_HEIGHT_M,
  applyRoundaboutRingLevelingExperimental,
  buildOverpassAbutmentsForTrenchExperimental,
  buildTrenchRetainingWalls,
  promoteOverTrenchToBridgeExperimental,
  reconcileCutWallsWithGradedTerrain,
  resolveUnsolvedMicroConnectorsExperimental,
  type OverpassAbutmentSpec,
} from '../experimental/elevacionPuentes';
import {
  applyExperimentalBifurcationTrim,
  resolveOverlappingDualCarriageways,
} from '../experimental/recorteCalzadas';
import {
  buildBridgeApproachSidewalkWidthMulFn,
  buildDuplicateSidewalkChecker,
  computeSmoothSidewalkCurbHeight,
  emitTaperedCornerSidewalk,
  isAcuteMixedCornerAtLegSide,
} from '../experimental/andenes';
import {
  buildPlantaUnificadaDebugData,
  buildPlantaUnificadaForTile,
  type PlantaUnificadaDebugData,
  type PlantaUnificadaResult,
} from '../experimental/plantaUnificada';
import {
  alignAndClipWallsToFootprint,
  buildAndenesFromPlanta,
  computeAndenesPlantaPolygonsMm,
} from '../experimental/andenesPlanta';
import {
  collectDepressedTrenchContainmentPolylines,
  collectOverpassAndClosingWallPolylines,
  lowerTerrainUnderFinalSurfaces,
} from '../experimental/terrenoPlanta';
import {
  buildGreenClipObstacleIndex,
  clipCorridorGrassMedianQuad,
  clipGreenTriangleByBand,
  type GreenClipObstacleIndex,
} from '../experimental/recorteVerde';
import {
  solveTileTunnelsExperimental,
  type SolveTileTunnelsResult,
} from '../experimental/tuneles';
import {
  buildTunnelGeometryExperimental,
  lowerTerrainAtTunnelPortalsExperimental,
  type BuildTunnelGeometryResult,
} from '../experimental/tunelesGeometria';

import {
  clipBuildingsAgainstRoads,
  type ClippedBuildingEntry,
} from '../buildingClip';
import { extendFreeVehicularEnds } from '../freeEndSnap';

import {
  ensureCCWXZ,
  polygonAreaXZ,
  polygonBBoxXZ,
  polygonPerimeterXZ,
  polygonToConvexTrianglesCCW,
  segmentToConvexStripCCW,
  subtractConvexListFromPolygonXZ,
  type Vec2XZ,
} from '../polygonClip';
import type {
  DecodedGraphBin,
  DecodedHeightGrid,
  LodSupertileData,
  RenderRoad,
  TileBuilding,
  TileData,
  TileGreenArea,
  TilePlaza,
  TilePoi,
  TileRail,
  TileWater,
} from '../types';
import {
  BRIDGE_SIDEWALK_WIDTH_M,
  BRIDGE_PARAPET_THICKNESS_M,
  BRIDGE_PARAPET_HEIGHT_M,
  SIDEWALK_WIDTH_M,
  TREE_ROW_SPACING_M,
  BUILDING_BURY_DEPTH_M,
  TERRAIN_SKIRT_DROP_M,
  TERRAIN_NEAR_SAMPLE_STEP,
  TERRAIN_MID_SAMPLE_STEP,
  BASE_CELLS_PER_SIDE,
  ROAD_NEAR_SUBDIV_STEP_M,
  ROAD_MID_SUBDIV_STEP_M,
  ROAD_MAX_CROSS_SLOPE,
  ROAD_TERRAIN_CLEARANCE_M,
  ROAD_SHOULDER_BLEND_M,
  ROAD_SKIRT_WIDTH_M,
  ROAD_SKIRT_DROP_M,
  ROAD_MITER_LIMIT,
  ROAD_MID_EXTRA_LIFT_M,
  ROAD_CORNER_MAX_FILLET_M,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_SKIRT_DROP_M,
  ROAD_FIELD_SIGMA_SECONDARY_M,
  ROAD_FIELD_SIGMA_PRIMARY_M,
  ROAD_MAX_SLOPE_CHANGE_5M,
  RETAINING_WALL_START_M,
  RETAINING_WALL_END_M,
  RETAINING_WALL_TALUD_MAX_M,
  RETAINING_WALL_MAX_HEIGHT_M,
  RETAINING_WALL_FILL_RUN_PER_M,
  RETAINING_WALL_CUT_RUN_PER_M,
  CUT_GRADING_MAX_SLOPE,
  RETAINING_WALL_MIN_LENGTH_M,
  RETAINING_WALL_GAP_BRIDGE_M,
  RETAINING_WALL_SMOOTH_WINDOW_M,
  RETAINING_WALL_FOOT_BURY_M,
  RETAINING_WALL_COPING_H_M,
  RETAINING_WALL_COPING_HALF_W_M,
  RETAINING_WALL_WING_LEN_M,
  RETAINING_WALL_WING_ANGLE_RAD,
  RETAINING_WALL_WING_TIP_H_M,
  RETAINING_WALL_MAX_SLOPE_PER_M,
  MAX_PED_GRADE_DELTA_M,
  WATER_PROTECT_BUFFER_M,
  WATER_SURFACE_OFFSET_M,
  WATER_CLEARANCE_M,
  STYLE_WALL_COLORS,
  STYLE_ROOF_COLORS,
  STYLE_NAMES,
  MAX_TILE_TRIM_VERTS,
  MAX_TILE_TRIM_FLOATS,
  graphYToGameY,
  dmToGameY,
  gameYToAltitudeM,
  lerp,
  clamp01,
  clamp,
  smoothstep01,
  makeLayerBuf,
  finalizeLayerBuf,
  pushTri,
  pushTriSmooth,
  pushBox,
  mergeRawNonIndexedGeometry,
  signedRingAreaXZ,
  pushOrientedQuad,
  pushOrientedWallPrism,
  pushTaperedWingPrism,
  pushWaterTriUp,
  pushTopTriUp,
  pushRotatedBox,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RoadHeightFields,
  type RawIndexedGeometryData,
  type BaseSupertileGeometryData,
  type RawNonIndexedGeometryData,
  type TileTreeInstance,
  type TileOrientedPropInstance,
  type TilePropPlacements,
  type MetroStationPlacement,
  type RetainingWallSegment,
  type RetainingWallPolyline,
  type TileNearGeometryBundle,
  type TileMidGeometryBundle,
  type ConformedRoadProfile,
  type WaterProtectionData,
  type BuildingPolyEntry,
  type ObstacleRoadSegEntry,
  type TaludObstacleIndex,
  type RoadNetworkMode,
} from './common';

export function sampleLocalTileHeightY(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  lx: number,
  lz: number,
  neighbors?: NeighborHeightGrids
): number {
  const half = tileSizeM * 0.5;
  if (neighbors) {
    const srcN = grid.samplesPerSide;
    if (lx < -half && lz < -half && neighbors.nw?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.nw, tileSizeM, lx + tileSizeM, lz + tileSizeM);
    }
    if (lx > half && lz < -half && neighbors.ne?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.ne, tileSizeM, lx - tileSizeM, lz + tileSizeM);
    }
    if (lx < -half && lz > half && neighbors.sw?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.sw, tileSizeM, lx + tileSizeM, lz - tileSizeM);
    }
    if (lx > half && lz > half && neighbors.se?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.se, tileSizeM, lx - tileSizeM, lz - tileSizeM);
    }
    if (lx < -half && lz >= -half && lz <= half && neighbors.west?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.west, tileSizeM, lx + tileSizeM, lz);
    }
    if (lx > half && lz >= -half && lz <= half && neighbors.east?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.east, tileSizeM, lx - tileSizeM, lz);
    }
    if (lz < -half && lx >= -half && lx <= half && neighbors.north?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.north, tileSizeM, lx, lz + tileSizeM);
    }
    if (lz > half && lx >= -half && lx <= half && neighbors.south?.samplesPerSide === srcN) {
      return sampleLocalTileHeightY(neighbors.south, tileSizeM, lx, lz - tileSizeM);
    }
  }
  const spacing = tileSizeM / (grid.samplesPerSide - 1);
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

export function buildGaussianKernel1D(sigmaM: number, spacingM: number): { weights: Float32Array; radius: number } {
  const sigmaCells = Math.max(0.25, sigmaM / Math.max(0.25, spacingM));
  const radius = Math.max(1, Math.ceil(3.0 * sigmaCells));
  const weights = new Float32Array(radius * 2 + 1);
  const invTwoSigmaSq = 1 / (2 * sigmaCells * sigmaCells);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-i * i * invTwoSigmaSq);
    weights[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < weights.length; i++) weights[i] /= sum;
  return { weights, radius };
}

export function createPaddedHeightSampler(
  grid: DecodedHeightGrid,
  neighbors?: NeighborHeightGrids
): (cx: number, rz: number) => number {
  const srcN = grid.samplesPerSide;
  const maxC = srcN - 1;
  const west = neighbors?.west?.samplesPerSide === srcN ? neighbors.west.heightsY : null;
  const east = neighbors?.east?.samplesPerSide === srcN ? neighbors.east.heightsY : null;
  const north = neighbors?.north?.samplesPerSide === srcN ? neighbors.north.heightsY : null;
  const south = neighbors?.south?.samplesPerSide === srcN ? neighbors.south.heightsY : null;
  const nw = neighbors?.nw?.samplesPerSide === srcN ? neighbors.nw.heightsY : null;
  const ne = neighbors?.ne?.samplesPerSide === srcN ? neighbors.ne.heightsY : null;
  const sw = neighbors?.sw?.samplesPerSide === srcN ? neighbors.sw.heightsY : null;
  const se = neighbors?.se?.samplesPerSide === srcN ? neighbors.se.heightsY : null;
  const self = grid.heightsY;

  return (cx: number, rz: number): number => {
    if (cx >= 0 && cx <= maxC && rz >= 0 && rz <= maxC) {
      return self[rz * srcN + cx];
    }
    if (cx < 0 && rz < 0) {
      const lx = Math.max(0, Math.min(maxC, maxC + cx));
      const lz = Math.max(0, Math.min(maxC, maxC + rz));
      if (nw) return nw[lz * srcN + lx];
      if (west) return west[lx];
      if (north) return north[lz * srcN];
      return self[0];
    }
    if (cx > maxC && rz < 0) {
      const lx = Math.max(0, Math.min(maxC, cx - maxC));
      const lz = Math.max(0, Math.min(maxC, maxC + rz));
      if (ne) return ne[lz * srcN + lx];
      if (east) return east[lx];
      if (north) return north[lz * srcN + maxC];
      return self[maxC];
    }
    if (cx < 0 && rz > maxC) {
      const lx = Math.max(0, Math.min(maxC, maxC + cx));
      const lz = Math.max(0, Math.min(maxC, rz - maxC));
      if (sw) return sw[lz * srcN + lx];
      if (west) return west[maxC * srcN + lx];
      if (south) return south[lz * srcN];
      return self[maxC * srcN];
    }
    if (cx > maxC && rz > maxC) {
      const lx = Math.max(0, Math.min(maxC, cx - maxC));
      const lz = Math.max(0, Math.min(maxC, rz - maxC));
      if (se) return se[lz * srcN + lx];
      if (east) return east[maxC * srcN + lx];
      if (south) return south[lz * srcN + maxC];
      return self[maxC * srcN + maxC];
    }
    if (cx < 0) {
      const lx = Math.max(0, Math.min(maxC, maxC + cx));
      return west ? west[rz * srcN + lx] : self[rz * srcN];
    }
    if (cx > maxC) {
      const lx = Math.max(0, Math.min(maxC, cx - maxC));
      return east ? east[rz * srcN + lx] : self[rz * srcN + maxC];
    }
    if (rz < 0) {
      const lz = Math.max(0, Math.min(maxC, maxC + rz));
      return north ? north[lz * srcN + cx] : self[cx];
    }
    const lz = Math.max(0, Math.min(maxC, rz - maxC));
    return south ? south[lz * srcN + cx] : self[maxC * srcN + cx];
  };
}

export function buildSmoothedTerrainGrid(
  grid: DecodedHeightGrid,
  sigmaM: number,
  spacingM: number,
  marginCells: number,
  neighbors?: NeighborHeightGrids
): Float32Array {
  const srcN = grid.samplesPerSide;
  const maxC = srcN - 1;
  const { weights, radius } = buildGaussianKernel1D(sigmaM, spacingM);
  const outSide = srcN + marginCells * 2;
  const paddedH = outSide + radius * 2;
  const tmpHoriz = new Float32Array(outSide * paddedH);
  const out = new Float32Array(outSide * outSide);
  const self = grid.heightsY;
  const samplePad = createPaddedHeightSampler(grid, neighbors);

  // Horizontal separable pass: rows rz in [-margin-radius, maxC+margin+radius], cols cx in [-margin, maxC+margin]
  for (let pr = 0; pr < paddedH; pr++) {
    const rz = pr - radius - marginCells;
    const dstRow = pr * outSide;
    if (rz >= 0 && rz <= maxC) {
      const selfRow = rz * srcN;
      for (let ox = 0; ox < outSide; ox++) {
        const cx = ox - marginCells;
        let sum = 0;
        if (cx >= radius && cx <= maxC - radius) {
          for (let k = -radius; k <= radius; k++) {
            sum += self[selfRow + cx + k] * weights[k + radius];
          }
        } else {
          for (let k = -radius; k <= radius; k++) {
            sum += samplePad(cx + k, rz) * weights[k + radius];
          }
        }
        tmpHoriz[dstRow + ox] = sum;
      }
    } else {
      for (let ox = 0; ox < outSide; ox++) {
        const cx = ox - marginCells;
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          sum += samplePad(cx + k, rz) * weights[k + radius];
        }
        tmpHoriz[dstRow + ox] = sum;
      }
    }
  }

  // Vertical separable pass (cache-friendly oz -> k -> ox sequential streaming)
  for (let oz = 0; oz < outSide; oz++) {
    const dstRow = oz * outSide;
    const centerPr = oz + radius;
    const k0Weight = weights[radius];
    const centerRow = centerPr * outSide;
    for (let ox = 0; ox < outSide; ox++) {
      out[dstRow + ox] = tmpHoriz[centerRow + ox] * k0Weight;
    }
    for (let k = -radius; k <= radius; k++) {
      if (k === 0) continue;
      const w = weights[k + radius];
      const srcRow = (centerPr + k) * outSide;
      for (let ox = 0; ox < outSide; ox++) {
        out[dstRow + ox] += tmpHoriz[srcRow + ox] * w;
      }
    }
  }

  return out;
}

interface CachedRoadFieldsEntry {
  tileSizeM: number;
  spacingM: number;
  samplesPerSide: number;
  north: Float32Array | null;
  south: Float32Array | null;
  west: Float32Array | null;
  east: Float32Array | null;
  nw: Float32Array | null;
  ne: Float32Array | null;
  sw: Float32Array | null;
  se: Float32Array | null;
  fields: RoadHeightFields;
}

const roadHeightFieldsCache = new WeakMap<Float32Array, CachedRoadFieldsEntry[]>();
const MAX_ROAD_FIELDS_ENTRIES_PER_GRID = 8;

/**
 * Builds the two tile-consistent Gaussian-smoothed raw-terrain road height fields:
 * - primary (sigma = 18 m) for arterial road classes 0-1
 * - secondary (sigma = 10 m) for road classes 2-4
 * Cached per immutable height grid + neighbor grid references so near, mid, and
 * portal-neighbor solves share the exact same smoothed fields at zero extra cost.
 */
export function buildRoadHeightFields(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  neighbors?: NeighborHeightGrids
): RoadHeightFields {
  const samplesPerSide = grid.samplesPerSide;
  const spacingM = tileSizeM / Math.max(1, samplesPerSide - 1);
  const north = neighbors?.north?.samplesPerSide === samplesPerSide ? neighbors.north.heightsY : null;
  const south = neighbors?.south?.samplesPerSide === samplesPerSide ? neighbors.south.heightsY : null;
  const west = neighbors?.west?.samplesPerSide === samplesPerSide ? neighbors.west.heightsY : null;
  const east = neighbors?.east?.samplesPerSide === samplesPerSide ? neighbors.east.heightsY : null;
  const nw = neighbors?.nw?.samplesPerSide === samplesPerSide ? neighbors.nw.heightsY : null;
  const ne = neighbors?.ne?.samplesPerSide === samplesPerSide ? neighbors.ne.heightsY : null;
  const sw = neighbors?.sw?.samplesPerSide === samplesPerSide ? neighbors.sw.heightsY : null;
  const se = neighbors?.se?.samplesPerSide === samplesPerSide ? neighbors.se.heightsY : null;

  let bucket = roadHeightFieldsCache.get(grid.heightsY);
  if (bucket) {
    for (let i = 0; i < bucket.length; i++) {
      const e = bucket[i];
      if (
        e.tileSizeM === tileSizeM &&
        e.spacingM === spacingM &&
        e.samplesPerSide === samplesPerSide &&
        e.north === north &&
        e.south === south &&
        e.west === west &&
        e.east === east &&
        e.nw === nw &&
        e.ne === ne &&
        e.sw === sw &&
        e.se === se
      ) {
        return e.fields;
      }
    }
  }

  // 64 m halo margin (16 cells at 4 m spacing) covers the entire 40 m cross-border junction
  // zone + leg cuts across all 8 neighbor tiles (including diagonals) identically from either tile.
  const marginCells = Math.max(2, Math.ceil(64.0 / Math.max(0.25, spacingM)));
  const paddedSide = samplesPerSide + marginCells * 2;
  const fields: RoadHeightFields = {
    primary: buildSmoothedTerrainGrid(grid, ROAD_FIELD_SIGMA_PRIMARY_M, spacingM, marginCells, neighbors),
    secondary: buildSmoothedTerrainGrid(grid, ROAD_FIELD_SIGMA_SECONDARY_M, spacingM, marginCells, neighbors),
    samplesPerSide,
    marginCells,
    paddedSide,
    tileSizeM,
    spacingM,
  };
  if (!bucket) {
    bucket = [];
    roadHeightFieldsCache.set(grid.heightsY, bucket);
  }
  if (bucket.length >= MAX_ROAD_FIELDS_ENTRIES_PER_GRID) {
    bucket.shift();
  }
  bucket.push({
    tileSizeM,
    spacingM,
    samplesPerSide,
    north,
    south,
    west,
    east,
    nw,
    ne,
    sw,
    se,
    fields,
  });
  return fields;
}

/**
 * Samples the smoothed height field corresponding to `roadClass` (0-1 -> sigma 18 m, 2-4 -> sigma 10 m).
 */
export function sampleRoadHeightFieldY(
  fields: RoadHeightFields,
  roadClass: number,
  lx: number,
  lz: number
): number {
  const origin = -fields.tileSizeM * 0.5 - fields.marginCells * fields.spacingM;
  const grid = roadClass <= 1 ? fields.primary : fields.secondary;
  return sampleHeightGridBilinear(
    grid,
    origin,
    origin,
    fields.paddedSide,
    fields.paddedSide,
    fields.spacingM,
    lx,
    lz
  );
}

/**
 * Symmetric longitudinal slope-change limiter (vertical curve):
 * enforces |slope(i+1) - slope(i)| <= maxSlopeChange5m * avgSegLen / 5.0
 * using forward + backward passes averaged symmetrically with endpoints fixed.
 */
export function applyLongitudinalSlopeChangeLimiter(
  ys: Float32Array,
  leftYs: Float32Array,
  rightYs: Float32Array,
  dists: Float32Array,
  maxSlopeChange5m: number = ROAD_MAX_SLOPE_CHANGE_5M,
  passes = 160,
  lockStart = true,
  lockEnd = true,
  lockedMask?: Uint8Array | null,
  minYs?: Float32Array | null,
  maxYs?: Float32Array | null
): void {
  const n = ys.length;
  if (n < 3) return;
  const orig = new Float32Array(ys);
  const maxKappa = (maxSlopeChange5m / 5.0) * 0.85; // slope change per meter (margin for 5 m chord check)

  const clampBound = (i: number, v: number): number => {
    let r = v;
    if (minYs && r < minYs[i]) r = minYs[i];
    if (maxYs && r > maxYs[i]) r = maxYs[i];
    return r;
  };

  const clampInPlace = (i: number): number => {
    if (lockedMask && lockedMask[i]) return 0;
    const ds0 = dists[i] - dists[i - 1];
    const ds1 = dists[i + 1] - dists[i];
    if (ds0 < 0.05 || ds1 < 0.05) return 0;
    const sumDs = ds0 + ds1;
    const yLin = (ys[i - 1] * ds1 + ys[i + 1] * ds0) / sumDs;
    const maxDev = maxKappa * 0.5 * ds0 * ds1;
    const diff = ys[i] - yLin;
    if (diff > maxDev) {
      const ny = clampBound(i, yLin + maxDev);
      const ch = Math.abs(ny - ys[i]);
      ys[i] = ny;
      return ch;
    }
    if (diff < -maxDev) {
      const ny = clampBound(i, yLin - maxDev);
      const ch = Math.abs(ny - ys[i]);
      ys[i] = ny;
      return ch;
    }
    return 0;
  };

  for (let p = 0; p < passes; p++) {
    let maxChg = 0;
    for (let i = 1; i < n - 1; i++) {
      const c = clampInPlace(i);
      if (c > maxChg) maxChg = c;
    }
    for (let i = n - 2; i >= 1; i--) {
      const c = clampInPlace(i);
      if (c > maxChg) maxChg = c;
    }
    if (lockStart) ys[0] = orig[0];
    if (lockEnd) ys[n - 1] = orig[n - 1];
    if (lockedMask) {
      for (let i = 0; i < n; i++) {
        if (lockedMask[i]) ys[i] = orig[i];
      }
    }
    if (maxChg < 0.001) break;
  }

  for (let i = 0; i < n; i++) {
    const dy = ys[i] - orig[i];
    if (dy !== 0) {
      leftYs[i] += dy;
      rightYs[i] += dy;
    }
  }
}

/**
 * Builds a per-vertex mask locking stations within `borderMarginM` (default 20 m) of any tile border
 * so longitudinal slope-change limiting / wall clamping never diverge across tile boundaries.
 */
export function buildBorderLockMask(
  xs: Float32Array,
  zs: Float32Array,
  tileSizeM: number,
  borderMarginM = 20.0
): Uint8Array {
  const n = xs.length;
  const mask = new Uint8Array(n);
  const limit = tileSizeM * 0.5 - borderMarginM;
  for (let i = 0; i < n; i++) {
    if (Math.abs(xs[i]) >= limit || Math.abs(zs[i]) >= limit) {
      mask[i] = 1;
    }
  }
  return mask;
}

export function roadYOffsetForClass(roadClass: number): number {
  return roadClass > MAX_VEHICULAR_ROAD_CLASS ? PEDESTRIAN_Y_OFFSET_M : ROAD_UNIFIED_Y_OFFSET_M;
}

export function sampleTerrainVertexColor(
  gameY: number,
  isUrban: boolean,
  posX = 0,
  posZ = 0
): [number, number, number] {
  // Matches worldProps3d.ts terrain vertex color palette (urban gray-brown -> low/high Andean grass)
  const hNorm = clamp01(gameY / 700);
  const baseR = isUrban ? lerp(0.556, 0.361, 0.45) : 0.361;
  const baseG = isUrban ? lerp(0.533, 0.541, 0.45) : 0.541;
  const baseB = isUrban ? lerp(0.494, 0.278, 0.45) : 0.278;
  let r = lerp(baseR, 0.263, hNorm * 0.72);
  let g = lerp(baseG, 0.412, hNorm * 0.72);
  let b = lerp(baseB, 0.212, hNorm * 0.72);

  // Andean cloud-forest canopy bands (smoothly grades from foothill slopes up to distant mountain crests)
  if (!isUrban && gameY > 480) {
    const foothillForest = clamp01((gameY - 480) / 860);
    r = lerp(r, 0.175, foothillForest * 0.44);
    g = lerp(g, 0.355, foothillForest * 0.42);
    b = lerp(b, 0.160, foothillForest * 0.40);
  }
  if (gameY > 1450) {
    const cloudForest = clamp01((gameY - 1450) / 520);
    r = lerp(r, 0.145, cloudForest * 0.72);
    g = lerp(g, 0.310, cloudForest * 0.68);
    b = lerp(b, 0.142, cloudForest * 0.64);
  }
  if (gameY > 2050) {
    const upperCanopy = clamp01((gameY - 2050) / 560);
    r = lerp(r, 0.112, upperCanopy * 0.76);
    g = lerp(g, 0.260, upperCanopy * 0.72);
    b = lerp(b, 0.122, upperCanopy * 0.66);
  }
  if (gameY > 2580) {
    const crest = clamp01((gameY - 2580) / 500);
    r = lerp(r, 0.130, crest * 0.58);
    g = lerp(g, 0.242, crest * 0.58);
    b = lerp(b, 0.148, crest * 0.58);
  }

  // Subtle baked canopy dappling on forested slopes (tile-periodic for 0 seam across 500m/2000m borders; zero runtime cost)
  if (!isUrban && gameY > 480) {
    const dappleMask = clamp01((gameY - 480) / 680);
    const wave =
      Math.sin(posX * 0.05026548) * Math.cos(posZ * 0.05026548) +
      Math.sin((posX + posZ) * 0.07539822) * 0.45 +
      Math.cos((posX - posZ) * 0.12566371) * 0.25;
    const tone = 1 + wave * 0.08 * dappleMask;
    r *= tone;
    g *= 1 + wave * 0.095 * dappleMask;
    b *= tone;
  }

  const ao = 0.88 + hNorm * 0.1;
  return [r * ao, g * ao, b * ao];
}

/**
 * Builds 1D source height-grid indices for a given sampling step.
 * Always includes index 0 and the exact border index (srcN - 1) so coarser rings
 * share exact edge vertices with full-resolution neighbors.
 * For srcN = 126: step 1 -> 126 samples (0..125), step 4 -> 32 samples (0, 4, ..., 120, 125).
 */
export function buildTerrainSampleIndices(srcN: number, sampleStep: number): Int32Array {
  const step = Math.max(1, Math.floor(sampleStep));
  if (step === 1 || srcN <= 2) {
    const out = new Int32Array(srcN);
    for (let i = 0; i < srcN; i++) out[i] = i;
    return out;
  }
  const outN = Math.max(2, Math.floor((srcN - 1) / step) + 1);
  const out = new Int32Array(outN);
  for (let i = 0; i < outN - 1; i++) {
    out[i] = i * step;
  }
  out[outN - 1] = srcN - 1;
  return out;
}

/**
 * Internal terrain geometry builder operating on an already-graded heightfield
 * while preserving exact ungraded border heights and border normals for seamless tile stitching.
 */
export function buildTileTerrainGeometryDataCore(
  rawGrid: DecodedHeightGrid,
  gradedHeightsY: Float32Array,
  tileSizeM: number,
  spacingM: number,
  neighbors?: NeighborHeightGrids,
  hasUrbanFeatures = false,
  sampleStep: number = TERRAIN_NEAR_SAMPLE_STEP,
  omitSurfaceTri?: ((
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => boolean) | null
): RawIndexedGeometryData {
  const srcN = rawGrid.samplesPerSide;
  const srcSegs = srcN - 1;
  const sampleIdx = buildTerrainSampleIndices(srcN, sampleStep);
  const N = sampleIdx.length;
  const half = tileSizeM * 0.5;
  const segs = N - 1;
  const baseVertCount = N * N;
  const skirtVertCount = N * 4;
  const totalVerts = baseVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);

  const sampleRawHeightWithNeighbors = (cx: number, rz: number): number => {
    if (cx < 0) {
      if (neighbors?.west && neighbors.west.samplesPerSide === srcN) {
        return neighbors.west.heightsY[Math.max(0, Math.min(srcN - 1, rz)) * srcN + (srcN - 2)];
      }
      return rawGrid.heightsY[Math.max(0, Math.min(srcN - 1, rz)) * srcN];
    }
    if (cx >= srcN) {
      if (neighbors?.east && neighbors.east.samplesPerSide === srcN) {
        return neighbors.east.heightsY[Math.max(0, Math.min(srcN - 1, rz)) * srcN + 1];
      }
      return rawGrid.heightsY[Math.max(0, Math.min(srcN - 1, rz)) * srcN + (srcN - 1)];
    }
    if (rz < 0) {
      if (neighbors?.north && neighbors.north.samplesPerSide === srcN) {
        return neighbors.north.heightsY[(srcN - 2) * srcN + cx];
      }
      return rawGrid.heightsY[cx];
    }
    if (rz >= srcN) {
      if (neighbors?.south && neighbors.south.samplesPerSide === srcN) {
        return neighbors.south.heightsY[srcN + cx];
      }
      return rawGrid.heightsY[(srcN - 1) * srcN + cx];
    }
    return rawGrid.heightsY[rz * srcN + cx];
  };

  const sampleGradedHeight = (cx: number, rz: number): number => {
    const ccx = cx < 0 ? 0 : cx >= srcN ? srcN - 1 : cx;
    const crz = rz < 0 ? 0 : rz >= srcN ? srcN - 1 : rz;
    return gradedHeightsY[crz * srcN + ccx];
  };

  for (let rz = 0; rz < N; rz++) {
    const sz = sampleIdx[rz];
    const lz = -half + sz * spacingM;
    const vCoord = 1 - sz / srcSegs;
    const isBorderZ = sz === 0 || sz === srcN - 1;
    for (let cx = 0; cx < N; cx++) {
      const sx = sampleIdx[cx];
      const idx = rz * N + cx;
      const vi = idx * 3;
      const ui = idx * 2;
      const lx = -half + sx * spacingM;
      const isBorder = isBorderZ || sx === 0 || sx === srcN - 1;
      // Border vertices stay equal to rawGrid.heightsY EXCEPT where a road, junction, or sidewalk
      // covers them (in which case gradeTerrainHeightsUnderRoads lowers them symmetrically in both tiles).
      const y = gradedHeightsY[sz * srcN + sx];
      const borderModified = isBorder && Math.abs(y - rawGrid.heightsY[sz * srcN + sx]) > 1e-4;

      // Preserve exact neighbor-stitched normals along unmodified tile borders; compute graded normals otherwise
      const hL = isBorder && !borderModified ? sampleRawHeightWithNeighbors(sx - 1, sz) : sampleGradedHeight(sx - 1, sz);
      const hR = isBorder && !borderModified ? sampleRawHeightWithNeighbors(sx + 1, sz) : sampleGradedHeight(sx + 1, sz);
      const hD = isBorder && !borderModified ? sampleRawHeightWithNeighbors(sx, sz - 1) : sampleGradedHeight(sx, sz - 1);
      const hU = isBorder && !borderModified ? sampleRawHeightWithNeighbors(sx, sz + 1) : sampleGradedHeight(sx, sz + 1);
      const nx = hL - hR;
      const ny = spacingM * 2;
      const nz = hD - hU;
      const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);

      positions[vi] = lx;
      positions[vi + 1] = y;
      positions[vi + 2] = lz;

      normals[vi] = nx * invLen;
      normals[vi + 1] = ny * invLen;
      normals[vi + 2] = nz * invLen;

      uvs[ui] = sx / srcSegs;
      uvs[ui + 1] = vCoord;

      const [cr, cg, cb] = sampleTerrainVertexColor(y, hasUrbanFeatures, lx, lz);
      colors[vi] = cr;
      colors[vi + 1] = cg;
      colors[vi + 2] = cb;
    }
  }

  // Hanging skirts along North, South, West, East borders
  const northSkirtStart = baseVertCount;
  const southSkirtStart = northSkirtStart + N;
  const westSkirtStart = southSkirtStart + N;
  const eastSkirtStart = westSkirtStart + N;

  const copySkirtVert = (srcIdx: number, dstIdx: number, snx: number, snz: number) => {
    const sv = srcIdx * 3;
    const dv = dstIdx * 3;
    const su = srcIdx * 2;
    const du = dstIdx * 2;
    positions[dv] = positions[sv];
    positions[dv + 1] = positions[sv + 1] - TERRAIN_SKIRT_DROP_M;
    positions[dv + 2] = positions[sv + 2];
    normals[dv] = snx;
    normals[dv + 1] = 0;
    normals[dv + 2] = snz;
    uvs[du] = uvs[su];
    uvs[du + 1] = uvs[su + 1];
    colors[dv] = colors[sv] * 0.72;
    colors[dv + 1] = colors[sv + 1] * 0.72;
    colors[dv + 2] = colors[sv + 2] * 0.72;
  };

  for (let i = 0; i < N; i++) {
    copySkirtVert(i, northSkirtStart + i, 0, -1); // north (rz=0)
    copySkirtVert((N - 1) * N + i, southSkirtStart + i, 0, 1); // south (rz=N-1)
    copySkirtVert(i * N, westSkirtStart + i, -1, 0); // west (cx=0)
    copySkirtVert(i * N + (N - 1), eastSkirtStart + i, 1, 0); // east (cx=N-1)
  }

  const surfaceTriIndices = segs * segs * 6;
  const skirtTriIndices = 4 * segs * 6;
  const indices = new Uint16Array(surfaceTriIndices + skirtTriIndices);
  let ii = 0;

  // Main terrain surface (CCW looking from +Y)
  for (let rz = 0; rz < segs; rz++) {
    for (let cx = 0; cx < segs; cx++) {
      const a = rz * N + cx;
      const b = a + 1;
      const d = (rz + 1) * N + cx;
      const e = d + 1;
      if (omitSurfaceTri) {
        const av = a * 3;
        const bv = b * 3;
        const dv = d * 3;
        const ev = e * 3;
        if (
          !omitSurfaceTri(
            positions[av], positions[av + 1], positions[av + 2],
            positions[dv], positions[dv + 1], positions[dv + 2],
            positions[bv], positions[bv + 1], positions[bv + 2]
          )
        ) {
          indices[ii++] = a;
          indices[ii++] = d;
          indices[ii++] = b;
        }
        if (
          !omitSurfaceTri(
            positions[bv], positions[bv + 1], positions[bv + 2],
            positions[dv], positions[dv + 1], positions[dv + 2],
            positions[ev], positions[ev + 1], positions[ev + 2]
          )
        ) {
          indices[ii++] = b;
          indices[ii++] = d;
          indices[ii++] = e;
        }
      } else {
        indices[ii++] = a;
        indices[ii++] = d;
        indices[ii++] = b;
        indices[ii++] = b;
        indices[ii++] = d;
        indices[ii++] = e;
      }
    }
  }

  // Skirts facing outward along each border
  for (let i = 0; i < segs; i++) {
    // North edge
    const nt0 = i;
    const nt1 = i + 1;
    const nb0 = northSkirtStart + i;
    const nb1 = northSkirtStart + i + 1;
    indices[ii++] = nt0;
    indices[ii++] = nt1;
    indices[ii++] = nb0;
    indices[ii++] = nb0;
    indices[ii++] = nt1;
    indices[ii++] = nb1;

    // South edge
    const st0 = (N - 1) * N + i;
    const st1 = st0 + 1;
    const sb0 = southSkirtStart + i;
    const sb1 = southSkirtStart + i + 1;
    indices[ii++] = st0;
    indices[ii++] = sb0;
    indices[ii++] = st1;
    indices[ii++] = sb0;
    indices[ii++] = sb1;
    indices[ii++] = st1;

    // West edge
    const wt0 = i * N;
    const wt1 = (i + 1) * N;
    const wb0 = westSkirtStart + i;
    const wb1 = westSkirtStart + i + 1;
    indices[ii++] = wt0;
    indices[ii++] = wb0;
    indices[ii++] = wt1;
    indices[ii++] = wb0;
    indices[ii++] = wb1;
    indices[ii++] = wt1;

    // East edge
    const et0 = i * N + (N - 1);
    const et1 = (i + 1) * N + (N - 1);
    const eb0 = eastSkirtStart + i;
    const eb1 = eastSkirtStart + i + 1;
    indices[ii++] = et0;
    indices[ii++] = et1;
    indices[ii++] = eb0;
    indices[ii++] = eb0;
    indices[ii++] = et1;
    indices[ii++] = eb1;
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    indices: ii === indices.length ? indices : indices.slice(0, ii),
  };
}

/**
 * Builds a local-space terrain BufferGeometry payload (centered at tile center) with:
 * - Optional downsampling via `sampleStep` (1 = full resolution, 4 = 32x32 for 126x126 grids)
 *   always preserving exact border samples 0 and srcN - 1
 * - Seamless edge normals using neighboring height grids when available
 * - Optional local terrain-under-road grading when `roads` is provided so terrain never pokes through asphalt
 * - 18 m hanging skirts along all 4 sides to seal T-junctions against coarser base/neighbor terrain
 */
/**
 * Builds a 2x2 km coarse base terrain supertile partitioned into 16 (4x4) 500 m geometry groups
 * so cells covered by loaded fine terrain tiles can be masked out cleanly (0 z-fighting).
 */
export function buildBaseSupertileGeometryData(
  grid: DecodedHeightGrid,
  supertileSizeM: number,
  spacingM: number
): BaseSupertileGeometryData {
  const N = grid.samplesPerSide;
  const segs = N - 1;
  const half = supertileSizeM * 0.5;
  const vertCount = N * N;

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);

  for (let rz = 0; rz < N; rz++) {
    const lz = -half + rz * spacingM;
    const vCoord = 1 - rz / segs;
    for (let cx = 0; cx < N; cx++) {
      const idx = rz * N + cx;
      const vi = idx * 3;
      const ui = idx * 2;
      const lx = -half + cx * spacingM;
      const y = grid.heightsY[idx];

      const hL = grid.heightsY[rz * N + Math.max(0, cx - 1)];
      const hR = grid.heightsY[rz * N + Math.min(N - 1, cx + 1)];
      const hD = grid.heightsY[Math.max(0, rz - 1) * N + cx];
      const hU = grid.heightsY[Math.min(N - 1, rz + 1) * N + cx];
      const nx = hL - hR;
      const ny = spacingM * 2;
      const nz = hD - hU;
      const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);

      positions[vi] = lx;
      positions[vi + 1] = y;
      positions[vi + 2] = lz;
      normals[vi] = nx * invLen;
      normals[vi + 1] = ny * invLen;
      normals[vi + 2] = nz * invLen;
      uvs[ui] = cx / segs;
      uvs[ui + 1] = vCoord;

      const [cr, cg, cb] = sampleTerrainVertexColor(y, false, lx, lz);
      colors[vi] = cr;
      colors[vi + 1] = cg;
      colors[vi + 2] = cb;
    }
  }

  const cellsPerSide = BASE_CELLS_PER_SIDE;
  const segsPerCell = segs / cellsPerSide;
  const cellCount = cellsPerSide * cellsPerSide;
  const cellIndexOffsets = new Int32Array(cellCount);
  const cellIndexCounts = new Int32Array(cellCount);
  const fullIndices = new Uint16Array(segs * segs * 6);

  let cursor = 0;
  for (let cz = 0; cz < cellsPerSide; cz++) {
    const r0 = Math.floor(cz * segsPerCell);
    const r1 = Math.floor((cz + 1) * segsPerCell);
    for (let cx = 0; cx < cellsPerSide; cx++) {
      const c0 = Math.floor(cx * segsPerCell);
      const c1 = Math.floor((cx + 1) * segsPerCell);
      const cellIdx = cz * cellsPerSide + cx;
      cellIndexOffsets[cellIdx] = cursor;
      for (let r = r0; r < r1; r++) {
        for (let c = c0; c < c1; c++) {
          const a = r * N + c;
          const b = a + 1;
          const d = (r + 1) * N + c;
          const e = d + 1;
          fullIndices[cursor++] = a;
          fullIndices[cursor++] = d;
          fullIndices[cursor++] = b;
          fullIndices[cursor++] = b;
          fullIndices[cursor++] = d;
          fullIndices[cursor++] = e;
        }
      }
      cellIndexCounts[cellIdx] = cursor - cellIndexOffsets[cellIdx];
    }
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    indices: new Uint16Array(fullIndices),
    fullIndices,
    cellIndexOffsets,
    cellIndexCounts,
  };
}

/**
 * Rewrites a base supertile's active index buffer in-place to exclude any 500 m cell
 * whose bit is set in `hiddenMask16` (zero allocations, single draw call).
 * Returns the active index count to pass to `geometry.setDrawRange(0, count)`.
 */
export function compactBaseSupertileIndices(
  data: BaseSupertileGeometryData,
  targetIndices: Uint16Array | Uint32Array,
  hiddenMask16: number
): number {
  let write = 0;
  const full = data.fullIndices;
  for (let cellIdx = 0; cellIdx < 16; cellIdx++) {
    if ((hiddenMask16 & (1 << cellIdx)) !== 0) continue;
    const off = data.cellIndexOffsets[cellIdx];
    const end = off + data.cellIndexCounts[cellIdx];
    for (let i = off; i < end; i++) {
      targetIndices[write++] = full[i];
    }
  }
  return write;
}
