import * as THREE from 'three';
import {
  computeBuildingArchSpec,
  emitEdgeArchitecturalDetails,
  emitRooftopDetails,
  ensureOutwardPolygonWinding,
  pushVerticalQuad,
  type ArchLayerBuffer,
} from '../../game3d/buildingArchitecture';
import { sampleHeightGridBilinear } from './aburraReaders';
import {
  SURFACE_KIND_SIDEWALK,
  SURFACE_KIND_TERRAIN,
  buildTileRoadSurfaceIndex,
  extractTerrainOmitMaskFromMesh,
  extractWalkableTopTrianglesFromLayer,
  mergeExtraCollisionTriangles,
  sampleTerrainTriangleY,
  type SidewalkEmitMask,
  type TileRoadSurfaceIndex,
} from './roadSurfaceIndex';
import type { IntersectionExclusionZone } from './roadIntersections';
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
} from './roadJunctions';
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
} from './waterProfile';
import {
  detectAndHarmonizeRoadCorridors,
  rebuildCorridorMediansFromFinalProfiles,
  trimOverlappingSameLayerCarriageways,
  type CorridorAnalysisResult,
} from './roadCorridors';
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
} from './bridgeSolver';
import {
  clipJunctionsAgainstLowerLevelRoadsExperimental,
  experimentalPreprocessRoads,
  filterExperimentalJunctionNetwork,
  harmonizeChainedDegree2Transitions,
  harmonizeTightAtGradeJunctionClustersExperimental,
  miterDegree2RoadSeams,
  reconcileLegEndpointsWithClippedJunctionsExperimental,
} from './experimental/topologiaCruces';
import {
  RETAINING_WALL_EXP_TARGET_HEIGHT_M,
  applyRoundaboutRingLevelingExperimental,
  buildOverpassAbutmentsForTrenchExperimental,
  buildTrenchRetainingWalls,
  promoteOverTrenchToBridgeExperimental,
  reconcileCutWallsWithGradedTerrain,
  resolveUnsolvedMicroConnectorsExperimental,
  type OverpassAbutmentSpec,
} from './experimental/elevacionPuentes';
import {
  applyExperimentalBifurcationTrim,
  resolveOverlappingDualCarriageways,
} from './experimental/recorteCalzadas';
import {
  buildBridgeApproachSidewalkWidthMulFn,
  buildDuplicateSidewalkChecker,
  computeSmoothSidewalkCurbHeight,
  emitTaperedCornerSidewalk,
  isAcuteMixedCornerAtLegSide,
} from './experimental/andenes';
import {
  buildPlantaUnificadaDebugData,
  buildPlantaUnificadaForTile,
  type PlantaUnificadaDebugData,
  type PlantaUnificadaResult,
} from './experimental/plantaUnificada';
import {
  alignAndClipWallsToFootprint,
  buildAndenesFromPlanta,
  computeAndenesPlantaPolygonsMm,
  computeVerticalBandPlan,
  createSymmetricBorderSeamFieldY,
} from './experimental/andenesPlanta';
import {
  buildTileTunnelDiagnostics,
  type TileTunnelDiagnostics,
} from './tunnelDiagnostics';
import {
  TERRAIN_BRIDGE_GROUND_THRESHOLD_M,
  collectDepressedTrenchContainmentPolylines,
  collectOverpassAndClosingWallPolylines,
  lowerTerrainUnderFinalSurfaces,
} from './experimental/terrenoPlanta';
import {
  buildGreenClipObstacleIndex,
  clipCorridorGrassMedianQuad,
  clipGreenTriangleByBand,
  type GreenClipObstacleIndex,
} from './experimental/recorteVerde';
import {
  solveTileTunnelsExperimental,
  type SolveTileTunnelsResult,
} from './experimental/tuneles';
import {
  buildTerrainPortalCutoutPredicate,
  buildTunnelGeometryExperimental,
  lowerTerrainAtTunnelPortalsExperimental,
  type BuildTunnelGeometryResult,
} from './experimental/tunelesGeometria';

import {
  clipBuildingsAgainstRoads,
  type ClippedBuildingEntry,
} from './buildingClip';
import { extendFreeVehicularEnds } from './freeEndSnap';
import { filterRoadNoise } from './roadNoiseFilter';
import { classifyTileRurality, isRoadUnpaved } from './rurality';
import {
  CALLE_130_SUR_ANCHOR_OSM_ID,
  buildCalle130SurSidewalkGeometryData,
} from './geometry/landmarks/calle130SurBlock';
import {
  CATEDRAL_LAS_MERCEDES_OSM_ID,
  buildCatedralLasMercedesSidewalkGeometryData,
  computeCatedralPromenadeProfile,
} from './geometry/landmarks/catedralLasMercedes';

import {
  ensureCCWXZ,
  polygonAreaXZ,
  polygonBBoxXZ,
  polygonPerimeterXZ,
  polygonToConvexTrianglesCCW,
  segmentToConvexStripCCW,
  subtractConvexListFromPolygonXZ,
  type Vec2XZ,
} from './polygonClip';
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
} from './types';

export {
  RETAINING_WALL_EXP_TARGET_HEIGHT_M,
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
  MAX_TILE_TRIM_VERTS,
  graphYToGameY,
  dmToGameY,
  gameYToAltitudeM,
  createIndexedBufferGeometry,
  createNonIndexedBufferGeometry,
  type RoadNetworkMode,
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
  type TaludObstacleIndex,
} from './geometry/common';

export {
  buildRoadHeightFields,
  sampleRoadHeightFieldY,
  applyLongitudinalSlopeChangeLimiter,
  buildTileTerrainGeometryDataCore,
  buildBaseSupertileGeometryData,
  compactBaseSupertileIndices,
} from './geometry/terrain';

export {
  buildConformedRoadProfile,
  buildAllConformedRoadProfiles,
  weldRoadJunctions,
  enforceZeroClippingPostLift,
} from './geometry/roadProfiles';

export {
  buildWaterProtectionData,
  buildTaludObstacleIndex,
  extractRetainingWallPolylines,
  gradeTerrainHeightsUnderRoads,
} from './geometry/terrainGrading';

export {
  isPlazaParkName,
} from './geometry/waterAndGreen';

export {
  computeSidewalkSkipMasks,
} from './geometry/sidewalks';

export {
  resolveTrafficSignalElevationY,
  buildTilePropPlacements,
  buildLodSupertileGeometryData,
  buildCutoutLodSupertileGeometryData,
  compactLodSupertileIndices,
  type LodSupertileCutoutGeometryData,
  type TrafficSignalElevationContext,
} from './geometry/propsAndBuildings';

import {
  BUILDING_BURY_DEPTH_M,
  ROAD_NEAR_SUBDIV_STEP_M,
  ROAD_MID_SUBDIV_STEP_M,
  ROAD_MAX_CROSS_SLOPE,
  ROAD_TERRAIN_CLEARANCE_M,
  ROAD_MID_EXTRA_LIFT_M,
  TERRAIN_NEAR_SAMPLE_STEP,
  TERRAIN_MID_SAMPLE_STEP,
  RETAINING_WALL_MAX_HEIGHT_M,
  RETAINING_WALL_START_M,
  RETAINING_WALL_END_M,
  RETAINING_WALL_TALUD_MAX_M,
  RETAINING_WALL_FILL_RUN_PER_M,
  RETAINING_WALL_CUT_RUN_PER_M,
  WATER_PROTECT_BUFFER_M,
  SIDEWALK_WIDTH_M,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_SKIRT_DROP_M,
  BRIDGE_SIDEWALK_WIDTH_M,
  BRIDGE_PARAPET_THICKNESS_M,
  RETAINING_WALL_FOOT_BURY_M,
  RETAINING_WALL_MIN_LENGTH_M,
  ROAD_MAX_SLOPE_CHANGE_5M,
  dmToGameY,
  graphYToGameY,
  makeLayerBuf,
  finalizeLayerBuf,
  mergeRawNonIndexedGeometry,
  clamp,
  clamp01,
  lerp,
  smoothstep01,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RoadHeightFields,
  type RawIndexedGeometryData,
  type RawNonIndexedGeometryData,
  type RetainingWallPolyline,
  type RetainingWallSegment,
  type TileNearGeometryBundle,
  type TileMidGeometryBundle,
  type ConformedRoadProfile,
  type WaterProtectionData,
  type TaludObstacleIndex,
  type RoadNetworkMode,
} from './geometry/common';
import {
  buildRoadHeightFields,
  buildTileTerrainGeometryDataCore,
  sampleLocalTileHeightY,
  roadYOffsetForClass,
  sampleRoadHeightFieldY,
  buildBorderLockMask,
  applyLongitudinalSlopeChangeLimiter,
} from './geometry/terrain';
import {
  buildConformedRoadProfile,
  buildAllConformedRoadProfiles,
  weldRoadJunctions,
  enforceZeroClippingPostLift,
  recomputeProfileNormals,
  buildExtraBorderSurfaceMaxY,
  harmonizeBorderProfilePerps,
} from './geometry/roadProfiles';
import {
  buildWaterProtectionData,
  liftJunctionsOverWaterProtectedTerrain,
  buildTaludObstacleIndex,
  buildWallProximityChecker,
  extractRetainingWallPolylines,
  clampProfilesForMaxWallHeight,
  gradeTerrainHeightsUnderRoads,
} from './geometry/terrainGrading';
import {
  clipWallPolylinesAgainstSurfaces,
  clipServiceRoadsAtBuildings,
  buildRetainingWallsMeshFromPolylines,
  buildOverpassAbutmentsGeometry,
} from './geometry/retainingWalls';
import {
  buildRoadAndTunnelData,
  buildJunctionGeometryAndMarkings,
  fillAsphaltSeamCracks,
  redrapeNonIndexedLayerToTerrain,
  FOOTPATH_LIFT_M,
} from './geometry/roadsAndJunctions';
import {
  buildWaterGeometryData,
  buildGreenGeometryData,
  buildPlazasGeometryData,
} from './geometry/waterAndGreen';
import {
  computeSidewalkSkipMasks,
  buildSidewalksGeometryData,
} from './geometry/sidewalks';
import {
  buildTilePropPlacements,
  buildRailGeometryData,
  buildMetroStationsData,
  buildBuildingsNearData,
  buildBuildingsMidSimpleData,
} from './geometry/propsAndBuildings';


const sharedBridgeGroupCache = new Map<string, SolvedBridgeGroup>();

function buildBridgeWorldContextForTile(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors: NeighborHeightGrids | undefined,
  neighborTiles: NeighborTileData | undefined,
  waterProfiles: TileWaterProfiles | null,
  roadFields: RoadHeightFields,
  globalGraph: DecodedGraphBin | null | undefined,
  extraContext?: BridgeWorldContext | null
): BridgeWorldContext {
  const tilesMap = new Map<string, BridgeWorldTileEntry>();
  if (extraContext) {
    extraContext.tiles.forEach((entry, key) => {
      tilesMap.set(key, entry);
    });
  }
  const addEntry = (
    t: TileData | null | undefined,
    g: DecodedHeightGrid | null | undefined
  ) => {
    if (!t || !g) return;
    const key = t.id || `${t.ix}_${t.iz}`;
    if (!tilesMap.has(key)) {
      tilesMap.set(key, {
        key,
        centerX: t.centerX,
        centerZ: t.centerZ,
        tile: t,
        grid: g,
      });
    }
  };
  void roadFields;
  void waterProfiles;
  addEntry(tile, grid);
  const nbrEntries: Array<{ tile: TileData; centerX: number; centerZ: number }> = [];
  if (neighborTiles && neighbors) {
    const dirs: Array<keyof NeighborTileData & keyof NeighborHeightGrids> = [
      'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
    ];
    for (let i = 0; i < dirs.length; i++) {
      const nt = neighborTiles[dirs[i]];
      if (nt && neighbors[dirs[i]]) {
        nbrEntries.push({ tile: nt, centerX: nt.centerX, centerZ: nt.centerZ });
      }
    }
  }
  const hasRelevantBridge =
    (extraContext && extraContext.tiles.size > 1) ||
    hasBridgeInTileRectPlusMargin(
      tile,
      tile.centerX,
      tile.centerZ,
      tileSizeM,
      BRIDGE_TILE_MARGIN_M,
      nbrEntries
    );
  if (hasRelevantBridge && neighborTiles && neighbors) {
    const dirs: Array<keyof NeighborTileData & keyof NeighborHeightGrids> = [
      'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
    ];
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      addEntry(neighborTiles[d], neighbors[d]);
    }
  }
  const groupCache = extraContext?.groupCache ?? sharedBridgeGroupCache;
  while (groupCache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
    const oldest = groupCache.keys().next().value;
    if (oldest === undefined) break;
    groupCache.delete(oldest);
  }
  return {
    tiles: tilesMap,
    tileSizeM,
    heightSpacingM,
    globalGraph: globalGraph ?? extraContext?.globalGraph ?? null,
    groupCache,
    outNewlySolved: extraContext?.outNewlySolved,
  };
}

function packSolvedRoadProfilesByOsmId(
  roadProfiles: ReadonlyArray<ConformedRoadProfile>
): Record<number, number[][]> {
  const solvedRoadProfilesByOsmId: Record<number, number[][]> = {};
  for (let i = 0; i < roadProfiles.length; i++) {
    const prof = roadProfiles[i];
    if (prof.count < 2) continue;
    const packed: number[] = new Array(prof.count * 3);
    for (let k = 0; k < prof.count; k++) {
      packed[k * 3] = Math.round(prof.xs[k] * 100) * 0.01;
      packed[k * 3 + 1] = Math.round(prof.ys[k] * 100) * 0.01;
      packed[k * 3 + 2] = Math.round(prof.zs[k] * 100) * 0.01;
    }
    const existing = solvedRoadProfilesByOsmId[prof.road.osmId];
    if (existing) existing.push(packed);
    else solvedRoadProfilesByOsmId[prof.road.osmId] = [packed];
  }
  return solvedRoadProfilesByOsmId;
}

interface SolvedRoadProfilesOnlyResult {
  solvedRoadProfilesByOsmId: Record<number, number[][]>;
}

/**
 * Builds the full detailed near-ring geometry bundle for a tile (local coordinates relative to tile center).
 */
export function buildTileNearGeometryBundle(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors?: NeighborHeightGrids,
  globalGraph?: DecodedGraphBin | null,
  neighborTiles?: NeighborTileData,
  extraBridgeContext?: BridgeWorldContext | null,
  roadMode: RoadNetworkMode = 'clasico',
  hasLabEdits = false,
  skipNeighborTunnelAnchor = false,
  editedOsmIds?: ReadonlySet<number>
): TileNearGeometryBundle {
  return buildTileNearGeometryBundleInternal(
    tile,
    grid,
    tileSizeM,
    heightSpacingM,
    neighbors,
    globalGraph,
    neighborTiles,
    extraBridgeContext,
    roadMode,
    hasLabEdits,
    skipNeighborTunnelAnchor,
    false,
    editedOsmIds
  );
}

function buildTileNearGeometryBundleInternal(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors: NeighborHeightGrids | undefined,
  globalGraph: DecodedGraphBin | null | undefined,
  neighborTiles: NeighborTileData | undefined,
  extraBridgeContext: BridgeWorldContext | null | undefined,
  roadMode: RoadNetworkMode,
  hasLabEdits: boolean,
  skipNeighborTunnelAnchor: boolean,
  profilesOnly: false,
  editedOsmIds?: ReadonlySet<number>
): TileNearGeometryBundle;
function buildTileNearGeometryBundleInternal(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors: NeighborHeightGrids | undefined,
  globalGraph: DecodedGraphBin | null | undefined,
  neighborTiles: NeighborTileData | undefined,
  extraBridgeContext: BridgeWorldContext | null | undefined,
  roadMode: RoadNetworkMode,
  hasLabEdits: boolean,
  skipNeighborTunnelAnchor: boolean,
  profilesOnly: true,
  editedOsmIds?: ReadonlySet<number>
): SolvedRoadProfilesOnlyResult;
function buildTileNearGeometryBundleInternal(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors: NeighborHeightGrids | undefined,
  globalGraph: DecodedGraphBin | null | undefined,
  neighborTiles: NeighborTileData | undefined,
  extraBridgeContext: BridgeWorldContext | null | undefined,
  _roadMode: RoadNetworkMode = 'clasico',
  hasLabEdits = false,
  skipNeighborTunnelAnchor = false,
  profilesOnly = false,
  editedOsmIds?: ReadonlySet<number>
): TileNearGeometryBundle | SolvedRoadProfilesOnlyResult {
  const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
  // All road algorithm improvements are now unconditionally enabled as the single default pipeline.
  const useExp = true;
  const hasGlobalGraph = !hasLabEdits && Boolean(globalGraph && globalGraph.nodeCount > 0);
  const neighborTileList = neighborTiles
    ? (['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'] as const)
        .map((k) => neighborTiles[k])
        .filter((nt): nt is TileData => Boolean(nt))
    : undefined;
  const cleanedRoads = filterRoadNoise(tile.renderRoads, {
    tileCenterX: tile.centerX,
    tileCenterZ: tile.centerZ,
    tileSizeM,
    neighborTiles: neighborTileList,
    editedOsmIds,
  }).roads;
  const snappedFreeEnds = extendFreeVehicularEnds(
    cleanedRoads,
    tileSizeM,
    8.0,
    useExp ? { allowLateralFallback: false } : undefined
  );
  const expPre = useExp ? experimentalPreprocessRoads(snappedFreeEnds.roads) : null;
  const tileRurality = classifyTileRurality(tile, grid, tileSizeM, neighborTileList);
  const rawBaseRoads = expPre ? expPre.roads : snappedFreeEnds.roads;
  const baseRoads = rawBaseRoads.map((rd) => {
    const u = isRoadUnpaved(rd, tileRurality);
    return u === Boolean(rd.unpaved) ? rd : { ...rd, unpaved: u };
  });
  const effectiveRoads = hasGlobalGraph
    ? baseRoads
    : splitSyntheticSameLayerCrossings(baseRoads);
  const graph = hasGlobalGraph
    ? globalGraph!
    : buildSyntheticGraphFromRoads(effectiveRoads, tile.centerX, tile.centerZ, grid.heightBase);
  const roadFields = buildRoadHeightFields(grid, tileSizeM, neighbors);
  const sampleSmoothedH = (lx: number, lz: number, roadClass?: number): number =>
    sampleRoadHeightFieldY(roadFields, roadClass ?? 2, lx, lz);
  const neighborRoadSources = useExp && neighborTiles
    ? (['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'] as const)
        .map((k) => neighborTiles[k])
        .filter((nt): nt is TileData => Boolean(nt && nt.renderRoads.length > 0))
        .map((nt) => ({ centerX: nt.centerX, centerZ: nt.centerZ, renderRoads: nt.renderRoads }))
    : undefined;
  const rawJunctionNetwork = computeTileJunctionNetwork(
    graph,
    effectiveRoads,
    tile.centerX,
    tile.centerZ,
    tileSizeM,
    grid,
    ROAD_UNIFIED_Y_OFFSET_M,
    tile.trafficSignals,
    tile.crossings,
    sampleSmoothedH,
    useExp
      ? {
          pruneSyntheticStubs: !hasGlobalGraph,
          preserveBridgeConnectedStubs: true,
          preserveBorderConnectedStubs: true,
          skipStraightSameWidthDeg2: true,
          maxPlaneSlope: 0.12,
          absorbInternalDeg2Chains: true,
          fixAcuteCollapseSegCross: true,
          neighborRoadSources,
        }
      : hasGlobalGraph
        ? undefined
        : { pruneSyntheticStubs: true, skipStraightSameWidthDeg2: true }
  );
  const junctionNetwork = useExp
    ? filterExperimentalJunctionNetwork(rawJunctionNetwork, effectiveRoads, tileSizeM, hasGlobalGraph ? graph : null).network
    : rawJunctionNetwork;
  const splitRuns = splitAndTrimRoadsAtJunctions(
    effectiveRoads,
    junctionNetwork,
    useExp
      ? { preserveConnectedShortRuns: true, tileSizeM, trimCrossBorderOverlaps: true, dropPostCutStubVertices: true }
      : undefined
  );
  clipServiceRoadsAtBuildings(splitRuns, tile.buildings);
  const roadProfiles: ConformedRoadProfile[] = [];
  const bindings: ProfileEndpointBinding[] = [];
  for (let i = 0; i < splitRuns.length; i++) {
    const run = splitRuns[i];
    if (run.consumed || run.road.tunnel) continue;
    const prof = buildConformedRoadProfile(
      run.road,
      grid,
      tileSizeM,
      false,
      neighbors,
      roadFields
    );
    if (!prof) continue;
    roadProfiles.push(prof);
    bindings.push({
      startJunction: run.startJunction,
      startLeg: run.startLeg,
      endJunction: run.endJunction,
      endLeg: run.endLeg,
    });
  }
  const rawWaterProfiles = buildTileWaterProfiles(tile.water, grid, tileSizeM);
  const origWaterProfiles = useExp
    ? stitchExperimentalLinearWaterProfiles(
        tile.water,
        rawWaterProfiles,
        grid,
        tileSizeM,
        tile.centerX,
        tile.centerZ,
        neighborTiles,
        neighbors
      )
    : rawWaterProfiles;
  const culvResult = useExp
    ? filterCulvertedLinearWaterExperimental(
        tile.water,
        tile.centerX,
        tile.centerZ,
        tile,
        neighborTiles,
        origWaterProfiles
      )
    : null;
  const effectiveWater = culvResult && culvResult.changed ? culvResult.openWater : tile.water;
  const waterProfiles =
    culvResult && culvResult.changed && culvResult.openProfiles
      ? culvResult.openProfiles
      : origWaterProfiles;
  const waterProtection = buildWaterProtectionData(
    tile.water,
    grid,
    tileSizeM,
    heightSpacingM
  );
  liftJunctionsOverWaterProtectedTerrain(
    junctionNetwork.junctions,
    grid,
    tileSizeM,
    heightSpacingM,
    waterProtection
  );
  bindCrossBorderJunctionLegs(roadProfiles, bindings, junctionNetwork.junctions, tileSizeM);
  if (useExp) {
    bindShortConnectorContinuations(roadProfiles, bindings);
    harmonizeBorderProfilePerps(roadProfiles, bindings, tile, neighborTiles, tileSizeM, roadFields);
    harmonizeTightAtGradeJunctionClustersExperimental(
      junctionNetwork.junctions,
      roadProfiles,
      bindings,
      (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz, neighbors),
      ROAD_UNIFIED_Y_OFFSET_M,
      {
        globalGraph: hasGlobalGraph ? graph : null,
        tileCenterX: tile.centerX,
        tileCenterZ: tile.centerZ,
        gradeSepRoadSources: [
          { centerX: tile.centerX, centerZ: tile.centerZ, renderRoads: effectiveRoads },
          ...(neighborRoadSources ?? []),
        ],
      }
    );
  }
  applyJunctionTransitionsToProfiles(
    roadProfiles,
    bindings,
    (p) => recomputeProfileNormals(p as ConformedRoadProfile),
    sampleSmoothedH,
    tileSizeM,
    undefined,
    useExp
  );
  for (let i = 0; i < roadProfiles.length; i++) {
    const p = roadProfiles[i];
    if (!p.isBridge && !p.road.tunnel && p.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && p.count >= 3) {
      const borderLock = buildBorderLockMask(p.xs, p.zs, tileSizeM, 20.0);
      applyLongitudinalSlopeChangeLimiter(
        p.ys,
        p.leftYs,
        p.rightYs,
        p.dists,
        ROAD_MAX_SLOPE_CHANGE_5M,
        80,
        true,
        true,
        borderLock
      );
      recomputeProfileNormals(p);
    }
  }
  const corridorInfo = detectAndHarmonizeRoadCorridors(
    roadProfiles,
    sampleSmoothedH,
    (p) => recomputeProfileNormals(p),
    tileSizeM,
    20.0,
    useExp,
    useExp ? (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz) : undefined
  );
  if (useExp && expPre) {
    applyExperimentalBifurcationTrim(roadProfiles, expPre.bifurcations, corridorInfo, true);
  }
  if (corridorInfo.pairCount > 0) {
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      undefined,
      useExp
    );
  }
  if (useExp) {
    const LIM_TERRAIN_SLACK_M = 3.5;
    for (let i = 0; i < roadProfiles.length; i++) {
      const p = roadProfiles[i];
      if (!p.isBridge && !p.road.tunnel && p.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && p.count >= 3) {
        const borderLock = buildBorderLockMask(p.xs, p.zs, tileSizeM, 20.0);
        const minYs = new Float32Array(p.count);
        const maxYs = new Float32Array(p.count);
        const lastIdx = p.count - 1;
        const totalLen = p.dists[lastIdx];
        const bind = bindings[i];
        const raw0 = sampleLocalTileHeightY(grid, tileSizeM, p.xs[0], p.zs[0]) + p.yOff;
        const rawN = sampleLocalTileHeightY(grid, tileSizeM, p.xs[lastIdx], p.zs[lastIdx]) + p.yOff;
        const startSlack = bind?.startJunction ? Math.max(LIM_TERRAIN_SLACK_M, Math.abs(p.ys[0] - raw0)) : LIM_TERRAIN_SLACK_M;
        const endSlack = bind?.endJunction ? Math.max(LIM_TERRAIN_SLACK_M, Math.abs(p.ys[lastIdx] - rawN)) : LIM_TERRAIN_SLACK_M;
        for (let k = 0; k < p.count; k++) {
          const rawY = sampleLocalTileHeightY(grid, tileSizeM, p.xs[k], p.zs[k]) + p.yOff;
          const d0 = p.dists[k];
          const d1 = totalLen - d0;
          const s0 = d0 < 20 ? LIM_TERRAIN_SLACK_M + (startSlack - LIM_TERRAIN_SLACK_M) * (1 - d0 / 20) : LIM_TERRAIN_SLACK_M;
          const s1 = d1 < 20 ? LIM_TERRAIN_SLACK_M + (endSlack - LIM_TERRAIN_SLACK_M) * (1 - d1 / 20) : LIM_TERRAIN_SLACK_M;
          const slack = Math.max(s0, s1);
          minYs[k] = Math.min(rawY - slack, p.ys[k]);
          maxYs[k] = Math.max(rawY + slack, p.ys[k]);
        }
        applyLongitudinalSlopeChangeLimiter(
          p.ys,
          p.leftYs,
          p.rightYs,
          p.dists,
          ROAD_MAX_SLOPE_CHANGE_5M,
          160,
          true,
          true,
          borderLock,
          minYs,
          maxYs
        );
        recomputeProfileNormals(p);
      }
    }
  }
  const bridgeWorldCtx = buildBridgeWorldContextForTile(
    tile,
    grid,
    tileSizeM,
    heightSpacingM,
    neighbors,
    neighborTiles,
    waterProfiles,
    roadFields,
    globalGraph,
    extraBridgeContext
  );
  let bridgeSolve = solveBridgeProfilesFromApproaches(
    roadProfiles,
    bindings,
    tile.rail,
    tile.water,
    waterProfiles,
    grid,
    tileSizeM,
    (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz),
    sampleSmoothedH,
    (ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd) =>
      applyLongitudinalSlopeChangeLimiter(ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd),
    recomputeProfileNormals,
    junctionNetwork.junctions,
    bridgeWorldCtx,
    tile.centerX,
    tile.centerZ,
    tile,
    useExp
  );
  if (bridgeSolve.raisedJunctionIds && bridgeSolve.raisedJunctionIds.size > 0) {
    const skipBridgeAndAccess = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (useExp && bridgeSolve.depressedProfiles) {
      bridgeSolve.depressedProfiles.forEach((pi) => skipBridgeAndAccess.add(pi));
    }
    for (let pi = 0; pi < roadProfiles.length; pi++) {
      if (roadProfiles[pi].isBridge) skipBridgeAndAccess.add(pi);
    }
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      skipBridgeAndAccess,
      useExp
    );
  }
  if (useExp) {
    harmonizeChainedDegree2Transitions(
      roadProfiles,
      bindings,
      tileSizeM,
      recomputeProfileNormals,
      corridorInfo,
      bridgeSolve.depressedProfiles
    );
  }
  const extraBorderSurfaceMaxY = buildExtraBorderSurfaceMaxY(
    tile,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    roadFields,
    false,
    neighborTiles
  );
  const obstacleIndex = buildTaludObstacleIndex(tile.buildings, roadProfiles, tileSizeM);
  let expDepressedProfiles = useExp ? bridgeSolve.depressedProfiles : undefined;
  const collectWorldDepressedEdges = () => {
    if (!useExp) return null;
    const worldDepByOsm = new Map<number, SolvedGroupEdge[]>();
    const allEdges: SolvedGroupEdge[] = [];
    const seenEdgeKey = new Set<string>();
    const pushEdge = (edge: SolvedGroupEdge) => {
      if (seenEdgeKey.has(edge.edgeKey)) return;
      seenEdgeKey.add(edge.edgeKey);
      allEdges.push(edge);
      let arr = worldDepByOsm.get(edge.osmId);
      if (!arr) {
        arr = [];
        worldDepByOsm.set(edge.osmId, arr);
      }
      arr.push(edge);
    };
    if (bridgeSolve.worldDepressedEdges) {
      for (let i = 0; i < bridgeSolve.worldDepressedEdges.length; i++) {
        pushEdge(bridgeSolve.worldDepressedEdges[i]);
      }
    }
    if (bridgeSolve.solvedGroups && bridgeSolve.solvedGroups.size > 0) {
      bridgeSolve.solvedGroups.forEach((sg) => {
        if (!sg.desnivelDepressedEdges) return;
        for (let i = 0; i < sg.desnivelDepressedEdges.length; i++) {
          pushEdge(sg.desnivelDepressedEdges[i]);
        }
      });
    }
    if (worldDepByOsm.size === 0) return null;
    const worldHalfWByOsm = new Map<number, number>();
    const recordRoads = (list: ReadonlyArray<RenderRoad>) => {
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const hw = r.widthM * 0.5;
        const prev = worldHalfWByOsm.get(r.osmId) ?? 0;
        if (hw > prev) worldHalfWByOsm.set(r.osmId, hw);
      }
    };
    recordRoads(effectiveRoads);
    if (neighborTiles) {
      for (const k of ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'] as const) {
        const nt = neighborTiles[k];
        if (nt?.renderRoads) recordRoads(nt.renderRoads);
      }
    }
    return { worldDepByOsm, worldHalfWByOsm, allEdges };
  };
  let expWorldDep = collectWorldDepressedEdges();
  const buildExpBorderSurfaceMaxY = (): Float32Array | null => {
    if (!useExp) return extraBorderSurfaceMaxY;
    const srcN = grid.samplesPerSide;
    const total = srcN * srcN;
    const out = extraBorderSurfaceMaxY ? new Float32Array(extraBorderSurfaceMaxY) : new Float32Array(total).fill(Infinity);
    const halfTile = tileSizeM * 0.5;
    const tightClearance = ROAD_TERRAIN_CLEARANCE_M + 0.12;
    let changed = false;

    const stampBorderEdge = (
      ax: number, az: number, bx: number, bz: number,
      pad: number,
      evalY: (gx: number, gz: number, tSeg: number) => number
    ) => {
      const padSq = pad * pad;
      const minX = (ax < bx ? ax : bx) - pad;
      const maxX = (ax > bx ? ax : bx) + pad;
      const minZ = (az < bz ? az : bz) - pad;
      const maxZ = (az > bz ? az : bz) + pad;
      const touchesWest = minX <= -halfTile && maxX >= -halfTile;
      const touchesEast = minX <= halfTile && maxX >= halfTile;
      const touchesNorth = minZ <= -halfTile && maxZ >= -halfTile;
      const touchesSouth = minZ <= halfTile && maxZ >= halfTile;
      if (!touchesWest && !touchesEast && !touchesNorth && !touchesSouth) return;
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      const invLenSq = lenSq > 1e-6 ? 1 / lenSq : 0;

      const stampVert = (r: number, c: number, tSeg: number) => {
        const gx = -halfTile + c * heightSpacingM;
        const gz = -halfTile + r * heightSpacingM;
        const cap = evalY(gx, gz, tSeg) - tightClearance;
        const idx = r * srcN + c;
        if (cap < out[idx]) {
          out[idx] = cap;
          changed = true;
        }
      };

      const checkHorizBorder = (r: number, zEdge: number) => {
        const c0 = Math.max(0, Math.floor((minX + halfTile) / heightSpacingM));
        const c1 = Math.min(srcN - 1, Math.ceil((maxX + halfTile) / heightSpacingM));
        for (let c = c0; c <= c1; c++) {
          const gx = -halfTile + c * heightSpacingM;
          let t = invLenSq > 0 ? ((gx - ax) * vx + (zEdge - az) * vz) * invLenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = gx - (ax + vx * t);
          const dz = zEdge - (az + vz * t);
          if (dx * dx + dz * dz <= padSq) {
            stampVert(r, c, t);
            // If the road capsule reaches within one cell of this border vertex, lower the
            // adjacent border corner of the shared 4 m terrain triangle symmetrically too.
            if (c > 0) {
              const gxL = -halfTile + (c - 1) * heightSpacingM;
              const cx = ax + vx * t;
              if (cx < gx && gx - cx < heightSpacingM && Math.abs(zEdge - (az + vz * t)) <= pad) {
                stampVert(r, c - 1, t);
              } else if (Math.abs(zEdge - az) <= pad && az >= -halfTile && az <= halfTile && ax >= gxL && ax <= gx) {
                stampVert(r, c - 1, 0);
              }
            }
            if (c < srcN - 1) {
              const gxR = -halfTile + (c + 1) * heightSpacingM;
              const cx = ax + vx * t;
              if (cx > gx && cx - gx < heightSpacingM && Math.abs(zEdge - (az + vz * t)) <= pad) {
                stampVert(r, c + 1, t);
              } else if (Math.abs(zEdge - bz) <= pad && bx >= gx && bx <= gxR) {
                stampVert(r, c + 1, 1);
              }
            }
          } else if (c < srcN - 1) {
            // Segment midpoint between border vertex c and c+1 might sit inside capsule even when endpoints don't
            const gMid = gx + heightSpacingM * 0.5;
            let tm = invLenSq > 0 ? ((gMid - ax) * vx + (zEdge - az) * vz) * invLenSq : 0;
            if (tm < 0) tm = 0;
            else if (tm > 1) tm = 1;
            const dmx = gMid - (ax + vx * tm);
            const dmz = zEdge - (az + vz * tm);
            if (dmx * dmx + dmz * dmz <= padSq) {
              stampVert(r, c, tm);
              stampVert(r, c + 1, tm);
            }
          }
        }
      };

      const checkVertBorder = (c: number, xEdge: number) => {
        const r0 = Math.max(0, Math.floor((minZ + halfTile) / heightSpacingM));
        const r1 = Math.min(srcN - 1, Math.ceil((maxZ + halfTile) / heightSpacingM));
        for (let r = r0; r <= r1; r++) {
          const gz = -halfTile + r * heightSpacingM;
          let t = invLenSq > 0 ? ((xEdge - ax) * vx + (gz - az) * vz) * invLenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = xEdge - (ax + vx * t);
          const dz = gz - (az + vz * t);
          if (dx * dx + dz * dz <= padSq) {
            stampVert(r, c, t);
            if (r > 0) {
              const cz = az + vz * t;
              if (cz < gz && gz - cz < heightSpacingM && Math.abs(xEdge - (ax + vx * t)) <= pad) {
                stampVert(r - 1, c, t);
              } else if (Math.abs(xEdge - ax) <= pad && az >= gz - heightSpacingM && az <= gz) {
                stampVert(r - 1, c, 0);
              }
            }
            if (r < srcN - 1) {
              const cz = az + vz * t;
              if (cz > gz && cz - gz < heightSpacingM && Math.abs(xEdge - (ax + vx * t)) <= pad) {
                stampVert(r + 1, c, t);
              } else if (Math.abs(xEdge - bx) <= pad && bz >= gz && bz <= gz + heightSpacingM) {
                stampVert(r + 1, c, 1);
              }
            }
          } else if (r < srcN - 1) {
            const gMid = gz + heightSpacingM * 0.5;
            let tm = invLenSq > 0 ? ((xEdge - ax) * vx + (gMid - az) * vz) * invLenSq : 0;
            if (tm < 0) tm = 0;
            else if (tm > 1) tm = 1;
            const dmx = xEdge - (ax + vx * tm);
            const dmz = gMid - (az + vz * tm);
            if (dmx * dmx + dmz * dmz <= padSq) {
              stampVert(r, c, tm);
              stampVert(r + 1, c, tm);
            }
          }
        }
      };

      if (touchesNorth) checkHorizBorder(0, -halfTile);
      if (touchesSouth) checkHorizBorder(srcN - 1, halfTile);
      if (touchesWest) checkVertBorder(0, -halfTile);
      if (touchesEast) checkVertBorder(srcN - 1, halfTile);
    };

    // 1. World-space depressed road edges (symmetric across A and B)
    if (expWorldDep && expWorldDep.allEdges.length > 0) {
      for (let ei = 0; ei < expWorldDep.allEdges.length; ei++) {
        const e = expWorldDep.allEdges[ei];
        if (e.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        const halfW = Math.max(2.0, expWorldDep.worldHalfWByOsm.get(e.osmId) ?? e.halfW ?? 3.0);
        const swPad = e.roadClass >= 1 && e.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
        const pad = halfW + swPad + 0.75;
        const m = e.xs.length;
        for (let k = 0; k < m - 1; k++) {
          const d0 = e.groundYs[k] - e.ys[k];
          const d1 = e.groundYs[k + 1] - e.ys[k + 1];
          if (d0 <= 0.05 && d1 <= 0.05) continue;
          const y0 = e.ys[k];
          const y1 = e.ys[k + 1];
          stampBorderEdge(
            e.xs[k] - tile.centerX,
            e.zs[k] - tile.centerZ,
            e.xs[k + 1] - tile.centerX,
            e.zs[k + 1] - tile.centerZ,
            pad,
            (_gx, _gz, tSeg) => y0 + (y1 - y0) * tSeg
          );
        }
      }
    }

    // 2. All 9 tiles' non-bridge ground roads sampled on symmetric roadFields (including the
    //    shared border terrain edge corners so 4 m border triangles never poke through sidewalks)
    const roadEntries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
      [tile, 0, 0],
      [neighborTiles?.north, 0, -tileSizeM],
      [neighborTiles?.south, 0, tileSizeM],
      [neighborTiles?.west, -tileSizeM, 0],
      [neighborTiles?.east, tileSizeM, 0],
      [neighborTiles?.nw, -tileSizeM, -tileSizeM],
      [neighborTiles?.ne, tileSizeM, -tileSizeM],
      [neighborTiles?.sw, -tileSizeM, tileSizeM],
      [neighborTiles?.se, tileSizeM, tileSizeM],
    ];
    for (let ei = 0; ei < roadEntries.length; ei++) {
      const [nt, ox, oz] = roadEntries[ei];
      if (!nt || !nt.renderRoads) continue;
      for (let ri = 0; ri < nt.renderRoads.length; ri++) {
        const road = nt.renderRoads[ri];
        if (road.tunnel || road.bridge || road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        const pts = road.ptsDm;
        const n = pts.length >> 1;
        if (n < 2) continue;
        const halfW = Math.max(2.0, road.widthM * 0.5);
        const swPad = road.roadClass >= 1 && road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
        const pad = halfW + swPad + 0.75;
        for (let k = 0; k < n - 1; k++) {
          const ax = pts[k * 2] * 0.1 + ox;
          const az = pts[k * 2 + 1] * 0.1 + oz;
          const bx = pts[(k + 1) * 2] * 0.1 + ox;
          const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
          const len = Math.hypot(bx - ax, bz - az);
          const pxUnit = len > 1e-4 ? -(bz - az) / len : 0;
          const pzUnit = len > 1e-4 ? (bx - ax) / len : 1;
          stampBorderEdge(ax, az, bx, bz, pad, (gx, gz) => {
            const hC = sampleRoadHeightFieldY(roadFields, road.roadClass, gx, gz);
            const hL = sampleRoadHeightFieldY(roadFields, road.roadClass, gx + pxUnit * halfW, gz + pzUnit * halfW);
            const hR = sampleRoadHeightFieldY(roadFields, road.roadClass, gx - pxUnit * halfW, gz - pzUnit * halfW);
            const rawSlope = (hL - hR) / Math.max(2.0, halfW * 2);
            const clampedSlope = Math.max(-ROAD_MAX_CROSS_SLOPE, Math.min(ROAD_MAX_CROSS_SLOPE, rawSlope));
            return hC - Math.abs(clampedSlope) * halfW + ROAD_UNIFIED_Y_OFFSET_M;
          });
        }
      }
    }

    // 3. World-space solved bridge decks & access ramps hugging ground (symmetric across A and B)
    if (bridgeSolve.solvedGroups && bridgeSolve.solvedGroups.size > 0) {
      const seenBridgeEdgeKey = new Set<string>();
      const stampSolvedEdge = (e: SolvedGroupEdge, allowPed: boolean) => {
        if (seenBridgeEdgeKey.has(e.edgeKey)) return;
        seenBridgeEdgeKey.add(e.edgeKey);
        if (!allowPed && e.roadClass > MAX_VEHICULAR_ROAD_CLASS) return;
        const halfW = Math.max(1.5, e.halfW ?? (expWorldDep?.worldHalfWByOsm.get(e.osmId) ?? 3.0));
        const swPad = e.isBridge
          ? (e.roadClass >= 1 && e.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M + BRIDGE_PARAPET_THICKNESS_M : 0)
          : (e.roadClass >= 1 && e.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0);
        const pad = halfW + swPad + 0.75;
        const m = e.xs.length;
        for (let k = 0; k < m - 1; k++) {
          const y0 = e.ys[k];
          const y1 = e.ys[k + 1];
          const g0 = e.groundYs[k];
          const g1 = e.groundYs[k + 1];
          if (Math.min(y0 - g0, y1 - g1) > TERRAIN_BRIDGE_GROUND_THRESHOLD_M) continue;
          stampBorderEdge(
            e.xs[k] - tile.centerX,
            e.zs[k] - tile.centerZ,
            e.xs[k + 1] - tile.centerX,
            e.zs[k + 1] - tile.centerZ,
            pad,
            (_gx, _gz, tSeg) => y0 + (y1 - y0) * tSeg
          );
        }
      };
      bridgeSolve.solvedGroups.forEach((sg) => {
        for (let i = 0; i < sg.edges.length; i++) stampSolvedEdge(sg.edges[i], true);
        for (let i = 0; i < sg.accessEdges.length; i++) stampSolvedEdge(sg.accessEdges[i], false);
      });
    }

    // 4. Lowered ramp junctions touching the tile border (symmetric: both tiles own the same junction polygon)
    if (bridgeSolve.loweredJunctionIds && bridgeSolve.loweredJunctionIds.size > 0) {
      const invSp = 1 / heightSpacingM;
      for (let ji = 0; ji < junctionNetwork.junctions.length; ji++) {
        const j = junctionNetwork.junctions[ji];
        if (j.isBridgeDeck || !bridgeSolve.loweredJunctionIds.has(j.id)) continue;
        let hasSw = false;
        for (let li = 0; li < j.legs.length; li++) {
          const cls = j.legs[li].roadClass;
          if (cls >= 1 && cls <= 3) { hasSw = true; break; }
        }
        const pad = (hasSw ? SIDEWALK_WIDTH_M : 0) + 0.75 + heightSpacingM;
        const touchesBorder =
          j.minX - pad <= -halfTile || j.maxX + pad >= halfTile ||
          j.minZ - pad <= -halfTile || j.maxZ + pad >= halfTile;
        if (!touchesBorder) continue;
        const stampJ = (r: number, c: number) => {
          const gx = -halfTile + c * heightSpacingM;
          const gz = -halfTile + r * heightSpacingM;
          if (pointToPolygonSignedDistXZ(gx, gz, j.polyX, j.polyZ) > pad) return;
          const cap = evalJunctionSurfaceY(j, gx, gz) - tightClearance;
          const idx = r * srcN + c;
          if (cap < out[idx]) {
            out[idx] = cap;
            changed = true;
          }
        };
        const c0 = Math.max(0, Math.floor((j.minX - pad + halfTile) * invSp));
        const c1 = Math.min(srcN - 1, Math.ceil((j.maxX + pad + halfTile) * invSp));
        const r0 = Math.max(0, Math.floor((j.minZ - pad + halfTile) * invSp));
        const r1 = Math.min(srcN - 1, Math.ceil((j.maxZ + pad + halfTile) * invSp));
        if (j.minZ - pad <= -halfTile) for (let c = c0; c <= c1; c++) stampJ(0, c);
        if (j.maxZ + pad >= halfTile) for (let c = c0; c <= c1; c++) stampJ(srcN - 1, c);
        if (j.minX - pad <= -halfTile) for (let r = r0; r <= r1; r++) stampJ(r, 0);
        if (j.maxX + pad >= halfTile) for (let r = r0; r <= r1; r++) stampJ(r, srcN - 1);
      }
    }

    return changed ? out : extraBorderSurfaceMaxY;
  };
  const runExpOverpassPromoteAndClip = () => {
    if (!useExp) return;
    expWorldDep = collectWorldDepressedEdges();
    if (!expWorldDep) return;
    // 1) Promote hanging road spans and junctions to bridge deck BEFORE clipping
    promoteOverTrenchToBridgeExperimental({
      profiles: roadProfiles,
      depressedProfiles: expDepressedProfiles ?? new Set<number>(),
      junctions: junctionNetwork.junctions,
      worldDepressedEdgesByOsm: expWorldDep.worldDepByOsm,
      worldRoadHalfWidthByOsm: expWorldDep.worldHalfWByOsm,
      tileCenterX: tile.centerX,
      tileCenterZ: tile.centerZ,
    });
    // 2) Clip remaining non-bridge junctions overhanging lower-level roads
    clipJunctionsAgainstLowerLevelRoadsExperimental(
      junctionNetwork.junctions,
      expWorldDep.worldDepByOsm,
      tile.centerX,
      tile.centerZ,
      { worldRoadHalfWidthByOsm: expWorldDep.worldHalfWByOsm, skipBridgeDeckJunctions: true }
    );
    // 3) Reconcile direct leg endpoints with clipped junction edges to eliminate exposed gaps
    reconcileLegEndpointsWithClippedJunctionsExperimental(
      roadProfiles,
      bindings,
      junctionNetwork.junctions,
      recomputeProfileNormals,
      expDepressedProfiles
    );
  };
  runExpOverpassPromoteAndClip();
  let expRingProfiles: Set<number> | undefined;
  let expBlendedRadialProfiles: Set<number> | undefined;
  const applyExpRoundaboutLeveling = () => {
    if (!useExp || !bridgeSolve.roundaboutElevations || bridgeSolve.roundaboutElevations.length === 0) {
      expRingProfiles = undefined;
      expBlendedRadialProfiles = undefined;
      return;
    }
    const rbRes = applyRoundaboutRingLevelingExperimental(
      roadProfiles,
      bindings,
      junctionNetwork.junctions,
      bridgeSolve.roundaboutElevations,
      tile.centerX,
      tile.centerZ,
      ROAD_UNIFIED_Y_OFFSET_M,
      recomputeProfileNormals,
      expDepressedProfiles
    );
    expRingProfiles = rbRes.ringProfileIndices.size > 0 ? rbRes.ringProfileIndices : undefined;
    expBlendedRadialProfiles = rbRes.blendedRadialIndices.size > 0 ? rbRes.blendedRadialIndices : undefined;
  };
  applyExpRoundaboutLeveling();
  const buildExpLockedProfiles = (): Set<number> | undefined => {
    if (!useExp) return undefined;
    if (
      (!expDepressedProfiles || expDepressedProfiles.size === 0) &&
      (!expRingProfiles || expRingProfiles.size === 0)
    ) {
      return undefined;
    }
    const out = new Set<number>();
    if (expDepressedProfiles) expDepressedProfiles.forEach((pi) => out.add(pi));
    if (expRingProfiles) expRingProfiles.forEach((pi) => out.add(pi));
    return out;
  };
  let expLockedProfiles = buildExpLockedProfiles();
  const buildExpLockedAndBlendedProfiles = (): Set<number> | undefined => {
    if (!useExp) return undefined;
    if (!expLockedProfiles && (!expBlendedRadialProfiles || expBlendedRadialProfiles.size === 0)) {
      return undefined;
    }
    const out = new Set<number>();
    if (expLockedProfiles) expLockedProfiles.forEach((pi) => out.add(pi));
    if (expBlendedRadialProfiles) expBlendedRadialProfiles.forEach((pi) => out.add(pi));
    return out;
  };
  let expLockedAndBlendedProfiles = buildExpLockedAndBlendedProfiles();
  const buildWallProtectedProfiles = (): Set<number> => {
    const out = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (expLockedAndBlendedProfiles) expLockedAndBlendedProfiles.forEach((pi) => out.add(pi));
    return out;
  };
  let wallProtectedProfiles = buildWallProtectedProfiles();
  const expLinearWaterMask =
    useExp && effectiveWater && effectiveWater.length > 0 && waterProfiles
      ? (buildLinearWaterChannelMask(
          effectiveWater,
          waterProfiles,
          grid.samplesPerSide,
          tileSizeM,
          heightSpacingM
        )?.insideMask ?? null)
      : null;
  let wallPolylines = clampProfilesForMaxWallHeight(
    roadProfiles,
    bindings,
    grid,
    tileSizeM,
    waterProtection,
    obstacleIndex,
    junctionNetwork.junctions,
    corridorInfo,
    wallProtectedProfiles,
    useExp,
    expLinearWaterMask
  );
  let wallSurfaceClip = clipWallPolylinesAgainstSurfaces(
    wallPolylines,
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    0.5,
    corridorInfo
  );
  wallPolylines = wallSurfaceClip.polylines;
  const expBorderRiverCap = useExp
    ? computeSymmetricBorderRiverbedCaps(
        effectiveWater,
        waterProfiles,
        grid.samplesPerSide,
        tileSizeM,
        heightSpacingM,
        neighborTiles,
        neighbors
      )
    : null;
  let expBorderSurfaceMaxY = useExp ? buildExpBorderSurfaceMaxY() : extraBorderSurfaceMaxY;
  let gradedHeightsY = gradeTerrainHeightsUnderRoads(
    grid.heightsY,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    roadProfiles,
    false,
    junctionNetwork.junctions,
    wallPolylines,
    waterProtection,
    waterProfiles,
    expBorderSurfaceMaxY,
    expLockedProfiles,
    useExp ? effectiveWater : undefined,
    expBorderRiverCap,
    useExp
  );
  const lifted = enforceZeroClippingPostLift(
    roadProfiles,
    grid.heightsY,
    gradedHeightsY,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    bindings,
    true,
    expLockedProfiles
  );
  if (lifted > 0) {
    const skipBridgeProfiles = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (useExp && expLockedAndBlendedProfiles) {
      expLockedAndBlendedProfiles.forEach((pi) => skipBridgeProfiles.add(pi));
    }
    for (let pi = 0; pi < roadProfiles.length; pi++) {
      if (roadProfiles[pi].isBridge) skipBridgeProfiles.add(pi);
    }
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      skipBridgeProfiles,
      useExp
    );
    wallPolylines = clampProfilesForMaxWallHeight(
      roadProfiles,
      bindings,
      grid,
      tileSizeM,
      waterProtection,
      obstacleIndex,
      junctionNetwork.junctions,
      corridorInfo,
      wallProtectedProfiles,
      useExp,
      expLinearWaterMask
    );
    wallSurfaceClip = clipWallPolylinesAgainstSurfaces(
      wallPolylines,
      roadProfiles,
      junctionNetwork.junctions,
      tileSizeM,
      0.5,
      corridorInfo
    );
    wallPolylines = wallSurfaceClip.polylines;
    gradedHeightsY = gradeTerrainHeightsUnderRoads(
      grid.heightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      roadProfiles,
      false,
      junctionNetwork.junctions,
      wallPolylines,
      waterProtection,
      waterProfiles,
      expBorderSurfaceMaxY,
      expLockedProfiles,
      useExp ? effectiveWater : undefined,
      expBorderRiverCap,
      useExp
    );
    const lifted2 = enforceZeroClippingPostLift(
      roadProfiles,
      grid.heightsY,
      gradedHeightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      bindings,
      true,
      expLockedProfiles
    );
    if (lifted2 > 0) {
      applyJunctionTransitionsToProfiles(
        roadProfiles,
        bindings,
        (p) => recomputeProfileNormals(p as ConformedRoadProfile),
        sampleSmoothedH,
        tileSizeM,
        skipBridgeProfiles,
        useExp
      );
    }
    bridgeSolve = solveBridgeProfilesFromApproaches(
      roadProfiles,
      bindings,
      tile.rail,
      tile.water,
      waterProfiles,
      grid,
      tileSizeM,
      (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz),
      sampleSmoothedH,
      (ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd) =>
        applyLongitudinalSlopeChangeLimiter(ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd),
      recomputeProfileNormals,
      junctionNetwork.junctions,
      bridgeWorldCtx,
      tile.centerX,
      tile.centerZ,
      tile,
      useExp
    );
    if (useExp && bridgeSolve.depressedProfiles) {
      expDepressedProfiles = bridgeSolve.depressedProfiles;
    }
    runExpOverpassPromoteAndClip();
    if (useExp) expBorderSurfaceMaxY = buildExpBorderSurfaceMaxY();
    applyExpRoundaboutLeveling();
    expLockedProfiles = buildExpLockedProfiles();
    expLockedAndBlendedProfiles = buildExpLockedAndBlendedProfiles();
    wallProtectedProfiles = buildWallProtectedProfiles();
  }
  snapBorderProfilesToUnownedJunctions(
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    (p) => recomputeProfileNormals(p as ConformedRoadProfile),
    expLockedAndBlendedProfiles
  );
  relockBridgeAbutmentSeams(
    roadProfiles,
    bindings,
    recomputeProfileNormals,
    tileSizeM,
    useExp ? expLockedAndBlendedProfiles : undefined,
    useExp
  );
  if (useExp) {
    relockShortConnectorSeams(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      expLockedAndBlendedProfiles
    );
  }
  if (useExp && expPre) {
    applyExperimentalBifurcationTrim(roadProfiles, expPre.bifurcations, corridorInfo, true);
    trimOverlappingSameLayerCarriageways(
      roadProfiles,
      bindings,
      corridorInfo,
      0.65,
      true,
      (p) => recomputeProfileNormals(p)
    );
    miterDegree2RoadSeams(
      roadProfiles,
      bindings,
      tileSizeM,
      (p) => recomputeProfileNormals(p),
      expLockedAndBlendedProfiles
    );
  } else {
    trimOverlappingSameLayerCarriageways(roadProfiles, bindings, corridorInfo);
    trimOverlappingSameLayerCarriageways(roadProfiles, bindings, corridorInfo);
  }
  if (useExp) {
    corridorInfo.medians = rebuildCorridorMediansFromFinalProfiles(corridorInfo, roadProfiles);
  }
  // Fast path for neighbor tunnel portal anchor lookups: return exact solved road profiles
  // without running Clipper sidewalks, wall alignment, meshing, props, buildings, or surfaceIndex.
  if (profilesOnly) {
    const solvedRoadProfilesByOsmId = packSolvedRoadProfilesByOsmId(roadProfiles);
    if (useExp) {
      resolveUnsolvedMicroConnectorsExperimental(
        roadProfiles,
        effectiveRoads,
        solvedRoadProfilesByOsmId,
        (p) => recomputeProfileNormals(p),
        2.0,
        1.5
      );
    }
    return { solvedRoadProfilesByOsmId };
  }
  // Count any bridge decks > 12 m above raw terrain without real obstacle underneath
  let bridgeCount = 0;
  let unjustifiedHighBridgeCount = 0;
  for (let i = 0; i < roadProfiles.length; i++) {
    const bp = roadProfiles[i];
    if (!bp.isBridge || bp.count < 2) continue;
    bridgeCount++;
    if (bridgeSolve.justifiedHighBridge.has(i)) continue;
    for (let k = 0; k < bp.count; k++) {
      const gy = sampleLocalTileHeightY(grid, tileSizeM, bp.xs[k], bp.zs[k]);
      if (bp.ys[k] - gy > 12.0) {
        unjustifiedHighBridgeCount++;
        break;
      }
    }
  }
  const gradedGrid: DecodedHeightGrid =
    gradedHeightsY === grid.heightsY ? grid : { ...grid, heightsY: gradedHeightsY };
  const expSeamRoadSources = useExp
    ? [
        { centerX: tile.centerX, centerZ: tile.centerZ, renderRoads: effectiveRoads },
        ...(neighborRoadSources ?? []),
      ]
    : [];
  const expAndenesInput = useExp
    ? {
        plantaUnificada: null as PlantaUnificadaResult | null,
        profiles: roadProfiles,
        junctions: junctionNetwork.junctions,
        tileSizeM,
        tileCenterX: tile.centerX,
        tileCenterZ: tile.centerZ,
        neighborTiles,
        gradedGrid,
        sampleLocalHeightY: (lx: number, lz: number) => sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz),
        sampleSeamFieldY: createSymmetricBorderSeamFieldY({
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          tileSizeM,
          roadSources: expSeamRoadSources,
          sampleFieldByClass: (lx, lz, roadClass) => sampleRoadHeightFieldY(roadFields, roadClass, lx, lz),
          roadYOffsetM: ROAD_UNIFIED_Y_OFFSET_M,
          maxCrossSlope: ROAD_MAX_CROSS_SLOPE,
          sidewalkWidthM: SIDEWALK_WIDTH_M,
        }),
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        sidewalkCurbHeightM: SIDEWALK_CURB_HEIGHT_M,
        sidewalkSkirtDropM: SIDEWALK_SKIRT_DROP_M,
        bridgeSidewalkWidthM: BRIDGE_SIDEWALK_WIDTH_M,
        bridgeParapetThicknessM: BRIDGE_PARAPET_THICKNESS_M,
        corridorLeftInterior: corridorInfo.leftInterior,
        corridorRightInterior: corridorInfo.rightInterior,
        worldDepressedEdges: expWorldDep ? expWorldDep.allEdges : null,
      }
    : null;
  const expBandPlan = expAndenesInput
    ? computeVerticalBandPlan(
        expAndenesInput.profiles,
        expAndenesInput.junctions,
        expAndenesInput.tileSizeM,
        expAndenesInput.tileCenterX ?? 0,
        expAndenesInput.tileCenterZ ?? 0,
        expAndenesInput.sidewalkWidthM
      )
    : null;
  const expAndenesNestedMm = expAndenesInput
    ? computeAndenesPlantaPolygonsMm({
        ...expAndenesInput,
        precomputedBandPlan: expBandPlan,
      })
    : null;
  if (useExp && expAndenesNestedMm) {
    if (expDepressedProfiles && expDepressedProfiles.size > 0) {
      const trenchWalls = buildTrenchRetainingWalls({
        profiles: roadProfiles,
        depressedProfiles: expDepressedProfiles,
        rawGrid: grid,
        tileSizeM,
        sampleRawHeightY: sampleLocalTileHeightY,
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        footBuryM: RETAINING_WALL_FOOT_BURY_M,
        minLengthM: RETAINING_WALL_MIN_LENGTH_M,
        junctions: junctionNetwork.junctions,
      });
      if (trenchWalls.length > 0) {
        const depOsmIds = new Set<number>();
        expDepressedProfiles.forEach((pi) => {
          const dp = roadProfiles[pi];
          if (dp) depOsmIds.add(dp.road.osmId);
        });
        wallPolylines = wallPolylines.filter((wp) => {
          if (wp.kind !== 'cut' || wp.isTrench) return true;
          return wp.sourceRoadOsmIds.some((oid) => !depOsmIds.has(oid));
        });
        wallPolylines.push(...trenchWalls);
      }
    }
    const aligned = alignAndClipWallsToFootprint(
      wallPolylines,
      expAndenesNestedMm,
      roadProfiles,
      junctionNetwork.junctions,
      tileSizeM,
      RETAINING_WALL_MIN_LENGTH_M,
      3.2,
      0.22,
      {
        tileCenterX: tile.centerX,
        tileCenterZ: tile.centerZ,
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        footBuryM: RETAINING_WALL_FOOT_BURY_M,
        precomputedBandPlan: expBandPlan,
      }
    );
    wallPolylines = aligned.polylines;
    wallSurfaceClip = aligned;
    wallPolylines = reconcileCutWallsWithGradedTerrain(
      wallPolylines,
      gradedGrid,
      tileSizeM,
      sampleLocalTileHeightY,
      RETAINING_WALL_FOOT_BURY_M,
      RETAINING_WALL_MIN_LENGTH_M
    );
  }
  const nearWallFn = buildWallProximityChecker(wallPolylines, tileSizeM, 0.65);
  const junctionBuilt = buildJunctionGeometryAndMarkings(
    junctionNetwork.junctions,
    gradedGrid,
    tileSizeM,
    nearWallFn,
    useExp,
    roadProfiles,
    bindings
  );
  const sidewalkSkipMasks = computeSidewalkSkipMasks(
    roadProfiles,
    tileSizeM,
    undefined,
    junctionNetwork.junctions,
    corridorInfo,
    useExp
  );

  const terrainClassic = !useExp
    ? buildTileTerrainGeometryDataCore(
        grid,
        gradedHeightsY,
        tileSizeM,
        heightSpacingM,
        neighbors,
        hasUrban,
        TERRAIN_NEAR_SAMPLE_STEP
      )
    : null;
  const sampleExpTunnelWorldTerrainY = (wx: number, wz: number): number =>
    sampleLocalTileHeightY(grid, tileSizeM, wx - tile.centerX, wz - tile.centerZ, neighbors);
  const findAnchorInSolvedData = (
    lx: number,
    lz: number,
    outerSegmentId: string | undefined,
    profiles: ReadonlyArray<ConformedRoadProfile>,
    juncs: ReadonlyArray<ComputedJunction>
  ): number | null => {
    let outerOsmId: number | null = null;
    if (outerSegmentId) {
      const colonIdx = outerSegmentId.indexOf(':');
      const parsed = Number(colonIdx >= 0 ? outerSegmentId.slice(0, colonIdx) : outerSegmentId);
      if (Number.isFinite(parsed)) outerOsmId = parsed;
    }
    let bestExactD2 = 3.0 * 3.0;
    let bestExactY: number | null = null;
    let bestAnyD2 = 2.0 * 2.0;
    let bestAnyY: number | null = null;
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      if (!p || p.road.tunnel || p.count < 2) continue;
      const isExactOsm = outerOsmId !== null && p.road.osmId === outerOsmId;
      for (const endIdx of [0, p.count - 1]) {
        const dx = p.xs[endIdx] - lx;
        const dz = p.zs[endIdx] - lz;
        const d2 = dx * dx + dz * dz;
        if (isExactOsm && d2 <= bestExactD2) {
          bestExactD2 = d2;
          bestExactY = p.ys[endIdx];
        } else if (p.road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && d2 <= bestAnyD2) {
          bestAnyD2 = d2;
          bestAnyY = p.ys[endIdx];
        }
      }
    }
    if (bestExactY !== null) return bestExactY;
    if (bestAnyY !== null) return bestAnyY;
    let bestJD2 = 3.0 * 3.0;
    let bestJY: number | null = null;
    for (let i = 0; i < juncs.length; i++) {
      const j = juncs[i];
      const dx = j.centerX - lx;
      const dz = j.centerZ - lz;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestJD2) {
        bestJD2 = d2;
        bestJY = j.surfaceY;
      }
    }
    return bestJY;
  };
  const hostBundleCache = new Map<string, SolvedRoadProfilesOnlyResult>();
  const neighborSlots: ReadonlyArray<{ key: keyof NeighborTileData; dx: number; dz: number }> = [
    { key: 'north', dx: 0, dz: -1 },
    { key: 'south', dx: 0, dz: 1 },
    { key: 'west', dx: -1, dz: 0 },
    { key: 'east', dx: 1, dz: 0 },
    { key: 'nw', dx: -1, dz: -1 },
    { key: 'ne', dx: 1, dz: -1 },
    { key: 'sw', dx: -1, dz: 1 },
    { key: 'se', dx: 1, dz: 1 },
  ];
  const sampleExpTunnelAnchorY = (portal: { x: number; z: number; outerSegmentId?: string }): number => {
    const lx = portal.x - tile.centerX;
    const lz = portal.z - tile.centerZ;
    const half = tileSizeM * 0.5;
    if (Math.abs(lx) <= half + 0.5 && Math.abs(lz) <= half + 0.5) {
      const hit = findAnchorInSolvedData(lx, lz, portal.outerSegmentId, roadProfiles, junctionNetwork.junctions);
      if (hit !== null) return hit;
      return sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz, neighbors);
    }

    // Portal lives in an adjacent neighbor tile: resolve its exact solved approach road
    // elevation once (profiles only, with recursion disabled) so both tiles share identical tunnel height.
    if (!skipNeighborTunnelAnchor && neighborTiles && neighbors) {
      let outerOsmId: number | null = null;
      if (portal.outerSegmentId) {
        const colonIdx = portal.outerSegmentId.indexOf(':');
        const parsed = Number(colonIdx >= 0 ? portal.outerSegmentId.slice(0, colonIdx) : portal.outerSegmentId);
        if (Number.isFinite(parsed)) outerOsmId = parsed;
      }
      for (let si = 0; si < neighborSlots.length; si++) {
        const slot = neighborSlots[si];
        const nt = neighborTiles[slot.key];
        const ng = neighbors[slot.key];
        if (!nt || !ng) continue;
        const nlx = portal.x - nt.centerX;
        const nlz = portal.z - nt.centerZ;
        if (Math.abs(nlx) > half + 0.5 || Math.abs(nlz) > half + 0.5) continue;

        let hostBundle = hostBundleCache.get(nt.id);
        if (!hostBundle) {
          const subGrids: NeighborHeightGrids = {};
          const subTiles: NeighborTileData = {};
          for (let oi = 0; oi < neighborSlots.length; oi++) {
            const o = neighborSlots[oi];
            const rx = o.dx - slot.dx;
            const rz = o.dz - slot.dz;
            if (Math.abs(rx) > 1 || Math.abs(rz) > 1 || (rx === 0 && rz === 0)) continue;
            const dst = neighborSlots.find((s) => s.dx === rx && s.dz === rz);
            if (!dst) continue;
            subGrids[dst.key] = neighbors[o.key];
            subTiles[dst.key] = neighborTiles[o.key];
          }
          const back = neighborSlots.find((s) => s.dx === -slot.dx && s.dz === -slot.dz);
          if (back) {
            subGrids[back.key] = grid;
            subTiles[back.key] = tile;
          }
          hostBundle = buildTileNearGeometryBundleInternal(
            nt,
            ng,
            tileSizeM,
            heightSpacingM,
            subGrids,
            globalGraph,
            subTiles,
            extraBridgeContext,
            _roadMode,
            false,
            true,
            true
          );
          hostBundleCache.set(nt.id, hostBundle);
        }

        const solvedMap = hostBundle.solvedRoadProfilesByOsmId;
        if (solvedMap) {
          let bestExactD2 = 3.0 * 3.0;
          let bestExactY: number | null = null;
          let bestAnyD2 = 2.0 * 2.0;
          let bestAnyY: number | null = null;
          for (const [oidStr, polylines] of Object.entries(solvedMap)) {
            const isExactOsm = outerOsmId !== null && Number(oidStr) === outerOsmId;
            for (let pi = 0; pi < polylines.length; pi++) {
              const arr = polylines[pi];
              const cnt = Math.floor(arr.length / 3);
              if (cnt < 2) continue;
              for (const endIdx of [0, cnt - 1]) {
                const dx = arr[endIdx * 3] - nlx;
                const dz = arr[endIdx * 3 + 2] - nlz;
                const d2 = dx * dx + dz * dz;
                if (isExactOsm && d2 <= bestExactD2) {
                  bestExactD2 = d2;
                  bestExactY = arr[endIdx * 3 + 1];
                } else if (d2 <= bestAnyD2) {
                  bestAnyD2 = d2;
                  bestAnyY = arr[endIdx * 3 + 1];
                }
              }
            }
          }
          if (bestExactY !== null) return bestExactY;
          if (bestAnyY !== null) return bestAnyY;
        }
        return sampleLocalTileHeightY(ng, tileSizeM, nlx, nlz);
      }
    }

    return sampleLocalTileHeightY(gradedGrid, tileSizeM, lx, lz, neighbors);
  };
  const expTunnels: SolveTileTunnelsResult | null = useExp
    ? solveTileTunnelsExperimental({
        tile,
        neighborTiles,
        tileSizeM,
        sampleWorldTerrainY: sampleExpTunnelWorldTerrainY,
        sampleAnchorY: sampleExpTunnelAnchorY,
      })
    : null;
  const skipExpTunnelPortals =
    expTunnels && expTunnels.portalsInTile.length > 0
      ? expTunnels.portalsInTile.map((p) => ({
          lx: p.x - tile.centerX,
          lz: p.z - tile.centerZ,
        }))
      : null;
  const {
    roads,
    unpavedRoads,
    plainRoads,
    footpaths: rawFootpaths,
    bridges,
    tunnelPortals,
    bridgeSidewalks,
    bridgeMarkings,
    shoulderCollisionTris,
    shoulderCollisionMeta,
    shoulderTriCount,
    absorbedFootpathOsmIds,
  } = buildRoadAndTunnelData(
    baseRoads,
    grid,
    tileSizeM,
    roadProfiles,
    gradedGrid,
    bindings,
    junctionNetwork.junctions,
    nearWallFn,
    tile.plazas,
    tile.green,
    corridorInfo,
    bridgeSolve.pillarsByProfile,
    useExp,
    tile.buildings,
    neighborTiles,
    skipExpTunnelPortals,
    tile.centerX,
    tile.centerZ,
    tileRurality
  );
  let plantaUnificada: PlantaUnificadaResult | null = null;
  if (useExp) {
    plantaUnificada = buildPlantaUnificadaForTile({
      tile,
      tileSizeM,
      neighborTiles,
      overrideSelfRoads: effectiveRoads,
      junctions: junctionNetwork.junctions,
    });
  }
  const calle130AnchorNear = tile.buildings.find((b) => b.osmId === CALLE_130_SUR_ANCHOR_OSM_ID);
  const calle130SidewalkNear = calle130AnchorNear
    ? buildCalle130SurSidewalkGeometryData(calle130AnchorNear, gradedGrid, tileSizeM)
    : null;
  const baseGroundSidewalks =
    useExp && expAndenesInput
      ? buildAndenesFromPlanta({
          ...expAndenesInput,
          plantaUnificada,
          nearWallFn,
          precomputedNestedMm: expAndenesNestedMm,
          precomputedBandPlan: expBandPlan,
        }).geometry
      : buildSidewalksGeometryData(
          baseRoads,
          grid,
          tileSizeM,
          roadProfiles,
          sidewalkSkipMasks,
          junctionNetwork.junctions,
          bindings,
          nearWallFn,
          neighborTiles,
          false
        );
  const preCatedralSidewalks = mergeRawNonIndexedGeometry(baseGroundSidewalks, calle130SidewalkNear);
  const catedralRefSidewalks = bridgeSidewalks
    ? mergeRawNonIndexedGeometry(preCatedralSidewalks, bridgeSidewalks)
    : preCatedralSidewalks;
  const catedralAnchorNear = tile.buildings.find((b) => b.osmId === CATEDRAL_LAS_MERCEDES_OSM_ID);
  const catedralPromenadeProfile = catedralAnchorNear
    ? computeCatedralPromenadeProfile(catedralAnchorNear, catedralRefSidewalks, gradedGrid, tileSizeM)
    : null;
  const catedralSidewalkNear = catedralAnchorNear
    ? buildCatedralLasMercedesSidewalkGeometryData(
        catedralAnchorNear,
        gradedGrid,
        tileSizeM,
        undefined,
        catedralPromenadeProfile
      )
    : null;
  const groundSidewalks = mergeRawNonIndexedGeometry(preCatedralSidewalks, catedralSidewalkNear);
  const sidewalks = mergeRawNonIndexedGeometry(groundSidewalks, bridgeSidewalks);
  let finalGradedHeightsY = gradedHeightsY;
  let finalGradedGrid = gradedGrid;
  let preAbutmentSpecs: ReturnType<typeof buildOverpassAbutmentsForTrenchExperimental> | null = null;
  if (useExp) {
    preAbutmentSpecs = expWorldDep
      ? buildOverpassAbutmentsForTrenchExperimental({
          profiles: roadProfiles,
          depressedProfiles: expDepressedProfiles ?? new Set<number>(),
          junctions: junctionNetwork.junctions,
          worldDepressedEdgesByOsm: expWorldDep.worldDepByOsm,
          worldRoadHalfWidthByOsm: expWorldDep.worldHalfWByOsm,
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          tileSizeM,
          gradedGrid,
          sampleHeightY: sampleLocalTileHeightY,
          deckThicknessM: BRIDGE_DECK_THICKNESS_M,
          sidewalkWidthM: SIDEWALK_WIDTH_M,
        })
      : null;
    const extraWallPolylines = collectOverpassAndClosingWallPolylines(
      junctionNetwork.junctions,
      preAbutmentSpecs
    );
    if (expDepressedProfiles && expDepressedProfiles.size > 0) {
      extraWallPolylines.push(
        ...collectDepressedTrenchContainmentPolylines({
          profiles: roadProfiles,
          depressedProfiles: expDepressedProfiles,
          rawHeightsY: grid.heightsY,
          srcN: grid.samplesPerSide,
          tileSizeM,
          spacingM: heightSpacingM,
          sidewalkWidthM: SIDEWALK_WIDTH_M,
          minDepthM: 2.0,
          maxRoadClass: MAX_VEHICULAR_ROAD_CLASS,
        })
      );
    }
    const lowered = lowerTerrainUnderFinalSurfaces({
      rawHeightsY: grid.heightsY,
      gradedHeightsY,
      srcN: grid.samplesPerSide,
      tileSizeM,
      spacingM: heightSpacingM,
      roads,
      intersections: junctionBuilt.geometry,
      sidewalks,
      bridges,
      wallPolylines,
      extraWallPolylines,
      neighborBorderMaxY: expBorderSurfaceMaxY,
      lockBorderVertices: false,
    });
    finalGradedHeightsY = lowered.heightsY;
    finalGradedGrid = finalGradedHeightsY === grid.heightsY ? grid : { ...grid, heightsY: finalGradedHeightsY };
    if (finalGradedHeightsY !== gradedHeightsY && wallPolylines.length > 0) {
      wallPolylines = reconcileCutWallsWithGradedTerrain(
        wallPolylines,
        finalGradedGrid,
        tileSizeM,
        sampleLocalTileHeightY,
        RETAINING_WALL_FOOT_BURY_M,
        RETAINING_WALL_MIN_LENGTH_M,
        gradedGrid
      );
    }
    if (expTunnels && expTunnels.portalsInTile.length > 0) {
      const portalOpenedHeightsY = lowerTerrainAtTunnelPortalsExperimental({
        heightsY: finalGradedHeightsY,
        srcN: grid.samplesPerSide,
        tileSizeM,
        spacingM: heightSpacingM,
        portals: expTunnels.portalsInTile,
        profiles: expTunnels.profilesTouchingTile,
        tileCenterX: tile.centerX,
        tileCenterZ: tile.centerZ,
      });
      if (portalOpenedHeightsY !== finalGradedHeightsY) {
        finalGradedHeightsY = portalOpenedHeightsY;
        finalGradedGrid =
          finalGradedHeightsY === grid.heightsY ? grid : { ...grid, heightsY: finalGradedHeightsY };
      }
    }
  }
  const footpaths =
    useExp && finalGradedGrid !== gradedGrid && rawFootpaths
      ? redrapeNonIndexedLayerToTerrain(rawFootpaths, finalGradedGrid, tileSizeM, FOOTPATH_LIFT_M)
      : rawFootpaths;
  const overpassAbutmentGeom =
    useExp && expWorldDep
      ? buildOverpassAbutmentsGeometry(
          finalGradedGrid === gradedGrid && preAbutmentSpecs
            ? preAbutmentSpecs
            : buildOverpassAbutmentsForTrenchExperimental({
                profiles: roadProfiles,
                depressedProfiles: expDepressedProfiles ?? new Set<number>(),
                junctions: junctionNetwork.junctions,
                worldDepressedEdgesByOsm: expWorldDep.worldDepByOsm,
                worldRoadHalfWidthByOsm: expWorldDep.worldHalfWByOsm,
                tileCenterX: tile.centerX,
                tileCenterZ: tile.centerZ,
                tileSizeM,
                gradedGrid: finalGradedGrid,
                sampleHeightY: sampleLocalTileHeightY,
                deckThicknessM: BRIDGE_DECK_THICKNESS_M,
                sidewalkWidthM: SIDEWALK_WIDTH_M,
              })
        )
      : null;
  const sampleExpTunnelFinalTerrainY = (wx: number, wz: number): number =>
    sampleLocalTileHeightY(finalGradedGrid, tileSizeM, wx - tile.centerX, wz - tile.centerZ, neighbors);
  const expTunnelGeom: BuildTunnelGeometryResult | null =
    expTunnels && (expTunnels.portalsInTile.length > 0 || expTunnels.profilesTouchingTile.length > 0)
      ? buildTunnelGeometryExperimental({
          portals: expTunnels.portalsInTile,
          profiles: expTunnels.profilesTouchingTile,
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          tileSizeM,
          sampleTerrainY: sampleExpTunnelFinalTerrainY,
        })
      : null;
  const finalTunnelPortals = mergeRawNonIndexedGeometry(
    mergeRawNonIndexedGeometry(
      mergeRawNonIndexedGeometry(tunnelPortals, junctionBuilt.concreteGeometry),
      overpassAbutmentGeom
    ),
    expTunnelGeom?.portalAndShellGeometry ?? null
  );
  const finalRoads =
    expTunnelGeom?.floorGeometry
      ? mergeRawNonIndexedGeometry(roads, expTunnelGeom.floorGeometry)
      : roads;
  const omitTunnelPortalTerrainTri =
    useExp && expTunnels && expTunnels.portalsInTile.length > 0
      ? buildTerrainPortalCutoutPredicate({
          portals: expTunnels.portalsInTile,
          profiles: expTunnels.profilesTouchingTile,
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          spacingM: heightSpacingM,
          sampleWorldTerrainY: sampleExpTunnelFinalTerrainY,
        })
      : null;
  const terrain = terrainClassic ?? buildTileTerrainGeometryDataCore(
    grid,
    finalGradedHeightsY,
    tileSizeM,
    heightSpacingM,
    neighbors,
    hasUrban,
    TERRAIN_NEAR_SAMPLE_STEP,
    omitTunnelPortalTerrainTri
  );
  const tunnelFloorQuads: Float32Array | undefined =
    useExp && expTunnelGeom && expTunnelGeom.floorQuads.length > 0
      ? expTunnelGeom.floorQuads
      : undefined;
  let expGreenClipIndex: GreenClipObstacleIndex | null = null;
  if (useExp) {
    const depSegs: Array<{ ax: number; az: number; ay: number; bx: number; bz: number; by: number; halfW: number }> = [];
    if (expDepressedProfiles && expDepressedProfiles.size > 0) {
      expDepressedProfiles.forEach((pi) => {
        const p = roadProfiles[pi];
        if (!p || p.count < 2 || p.road.tunnel) return;
        for (let k = 0; k < p.count - 1; k++) {
          depSegs.push({
            ax: p.xs[k], az: p.zs[k], ay: p.ys[k],
            bx: p.xs[k + 1], bz: p.zs[k + 1], by: p.ys[k + 1],
            halfW: p.halfW,
          });
        }
      });
    }
    expGreenClipIndex = buildGreenClipObstacleIndex(
      [
        { geom: roads, isBridge: false },
        { geom: junctionBuilt.geometry, isBridge: false },
        { geom: sidewalks, isBridge: false },
        { geom: bridges, isBridge: true },
      ],
      depSegs
    );
  }
  const green = buildGreenGeometryData(tile.green, finalGradedGrid, tileSizeM, 4.0, corridorInfo, 6, expGreenClipIndex);
  const plazas = buildPlazasGeometryData(tile.plazas ?? [], tile.green, finalGradedGrid, tileSizeM, 4.0, corridorInfo);
  const terrainOmitMask = extractTerrainOmitMaskFromMesh(terrain, grid.samplesPerSide);
  const groundSidewalkTris = extractWalkableTopTrianglesFromLayer(groundSidewalks, {
    kind: SURFACE_KIND_SIDEWALK,
    roadClass: 2,
    elevated: false,
  });
  const bridgeSidewalkTris = extractWalkableTopTrianglesFromLayer(bridgeSidewalks, {
    kind: SURFACE_KIND_SIDEWALK,
    roadClass: 2,
    elevated: true,
  });
  const footpathTris = extractWalkableTopTrianglesFromLayer(footpaths, {
    kind: SURFACE_KIND_SIDEWALK,
    roadClass: 5,
    elevated: false,
  });
  const plazaTris = extractWalkableTopTrianglesFromLayer(plazas, {
    kind: SURFACE_KIND_TERRAIN,
    roadClass: 6,
    elevated: false,
  });
  const greenTris = extractWalkableTopTrianglesFromLayer(green, {
    kind: SURFACE_KIND_TERRAIN,
    roadClass: 7,
    elevated: false,
    skipMatchingTerrain: {
      rawHeightsY: grid.heightsY,
      gradedHeightsY: finalGradedHeightsY,
      srcN: grid.samplesPerSide,
      tileSizeM,
      spacingM: heightSpacingM,
      toleranceM: 0.028,
    },
  });
  const mergedExtraTris = mergeExtraCollisionTriangles(
    {
      tris: junctionBuilt.collisionTris,
      meta: junctionBuilt.collisionMeta,
      count: junctionBuilt.triCount,
    },
    {
      tris: shoulderCollisionTris,
      meta: shoulderCollisionMeta,
      count: shoulderTriCount,
    },
    groundSidewalkTris,
    bridgeSidewalkTris,
    footpathTris,
    plazaTris,
    greenTris
  );
  const surfaceIndex = buildTileRoadSurfaceIndex(
    tile,
    grid,
    finalGradedHeightsY,
    tileSizeM,
    heightSpacingM,
    roadProfiles,
    sidewalkSkipMasks,
    undefined,
    mergedExtraTris.tris,
    mergedExtraTris.meta,
    mergedExtraTris.count,
    tunnelFloorQuads,
    true,
    true,
    terrainOmitMask
  );
  const retainingWallBuilt = buildRetainingWallsMeshFromPolylines(
    wallPolylines,
    finalGradedGrid,
    tileSizeM,
    wallSurfaceClip.hitsSurface,
    useExp
  );
  const water = buildWaterGeometryData(effectiveWater, grid, tileSizeM, finalGradedGrid, waterProfiles, useExp);
  const rail = buildRailGeometryData(tile.rail, grid, tileSizeM);
  const { metroStationPlatforms, metroStations } = buildMetroStationsData(
    tile.pois,
    tile.rail,
    grid,
    tileSizeM
  );
  const { walls, trim, roofs, windows, clipped } = buildBuildingsNearData(
    tile.buildings,
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    finalGradedGrid,
    tile.centerX,
    tile.centerZ,
    catedralPromenadeProfile
  );
  let omittedBuildingCount = 0;
  let clippedBuildingCount = 0;
  let bridgeBuildingCount = 0;
  for (let i = 0; i < clipped.length; i++) {
    if (clipped[i].wasOmitted) omittedBuildingCount++;
    else if (clipped[i].isBridgeBuilding) bridgeBuildingCount++;
    else if (clipped[i].wasClipped) clippedBuildingCount++;
  }
  const props = buildTilePropPlacements(
    tile,
    finalGradedGrid,
    tileSizeM,
    useExp
      ? {
          roadProfiles,
          rawGrid: grid,
          sidewalkWidthM: SIDEWALK_WIDTH_M,
          maxVehicularRoadClass: MAX_VEHICULAR_ROAD_CLASS,
        }
      : undefined,
    {
      roadProfiles,
      junctions: junctionNetwork.junctions,
      sidewalkWidthM: SIDEWALK_WIDTH_M,
      bridgeSidewalkWidthM: BRIDGE_SIDEWALK_WIDTH_M,
    }
  );
  const junctionDebug = buildJunctionDebugData(junctionNetwork.junctions);

  const bridgeGroupInfoByOsmId: Record<number, BridgeGroupInfo> = {};
  bridgeSolve.groupInfoByOsmId.forEach((info, osmId) => {
    bridgeGroupInfoByOsmId[osmId] = info;
  });

  const solvedRoadProfilesByOsmId = packSolvedRoadProfilesByOsmId(roadProfiles);
  if (useExp) {
    resolveUnsolvedMicroConnectorsExperimental(
      roadProfiles,
      effectiveRoads,
      solvedRoadProfilesByOsmId,
      (p) => recomputeProfileNormals(p),
      2.0,
      1.5
    );
  }

  let plantaUnificadaDebug: PlantaUnificadaDebugData | null = null;
  if (useExp && plantaUnificada) {
    const bridgeSamples: Array<{ x: number; z: number; y: number; layer: number }> = [];
    for (let i = 0; i < roadProfiles.length; i++) {
      const prof = roadProfiles[i];
      if (!prof.road.bridge) continue;
      const lvl = prof.road.layer >= 1 ? Math.round(prof.road.layer) : 1;
      for (let k = 0; k < prof.count; k += 2) {
        bridgeSamples.push({ x: prof.xs[k], z: prof.zs[k], y: prof.ys[k], layer: lvl });
      }
    }
    plantaUnificadaDebug = buildPlantaUnificadaDebugData(plantaUnificada, (lx, lz, kind, level) => {
      const groundY = sampleLocalTileHeightY(finalGradedGrid, tileSizeM, lx, lz);
      if (kind === 'puente') {
        let bestD2 = 18 * 18;
        let bestY: number | null = null;
        for (let i = 0; i < bridgeSamples.length; i++) {
          const bs = bridgeSamples[i];
          if (bs.layer !== level) continue;
          const dx = bs.x - lx;
          const dz = bs.z - lz;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestY = bs.y;
          }
        }
        return (bestY ?? groundY + 5.0 * level) + 0.55;
      }
      if (kind === 'tunel') {
        return groundY + 0.25;
      }
      return groundY + 0.45;
    });
  }

  let tunnelDiagnostics: TileTunnelDiagnostics | null = null;
  if (useExp) {
    const depOsmIds = new Set<number>();
    if (expDepressedProfiles && expDepressedProfiles.size > 0) {
      expDepressedProfiles.forEach((pi) => {
        const dp = roadProfiles[pi];
        if (dp) depOsmIds.add(dp.road.osmId);
      });
    }
    tunnelDiagnostics = buildTileTunnelDiagnostics({
      tileKey: tile.id,
      tileCenterX: tile.centerX,
      tileCenterZ: tile.centerZ,
      expTunnels,
      expTunnelGeom,
      depressedOsmIds: depOsmIds,
      wallPolylines,
    });
  }

  const rawIntersections = mergeRawNonIndexedGeometry(junctionBuilt.geometry, plainRoads);
  const asphaltSeamCracks = fillAsphaltSeamCracks(rawIntersections, finalRoads, 100);
  const finalIntersections = mergeRawNonIndexedGeometry(rawIntersections, asphaltSeamCracks);

  return {
    terrain,
    roads: finalRoads,
    unpavedRoads,
    footpaths,
    intersections: finalIntersections,
    roadMarkings: mergeRawNonIndexedGeometry(junctionBuilt.markings, bridgeMarkings),
    sidewalks,
    bridges,
    tunnelPortals: finalTunnelPortals,
    retainingWalls: retainingWallBuilt.geometry,
    retainingWallSegments: retainingWallBuilt.segments,
    retainingWallPolylines: wallPolylines,
    water,
    green,
    plazas,
    rail,
    metroStationPlatforms,
    metroStations,
    walls,
    trim,
    roofs,
    windows,
    props,
    gradedHeightsY: finalGradedHeightsY,
    surfaceIndex,
    junctionDebug,
    junctions: junctionNetwork.junctions,
    corridorPairCount: corridorInfo.pairCount,
    bridgeGroups: bridgeSolve.groups,
    bridgeGroupInfoByOsmId,
    solvedRoadProfilesByOsmId,
    absorbedFootpathOsmIds,
    plantaUnificada,
    plantaUnificadaDebug,
    tunnelDiagnostics,
    diagnostics: {
      unjustifiedHighBridgeCount,
      bridgeCount,
      freeEndSnapCount: snappedFreeEnds.snaps.length,
      omittedBuildingCount,
      clippedBuildingCount,
      bridgeBuildingCount,
      impossibleBridges: bridgeSolve.impossibleBridges,
    },
  };
}

/**
 * Builds the lightweight mid-ring geometry bundle (simple merged buildings, no trim/windows/tunnel portals).
 */
export function buildTileMidGeometryBundle(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  neighbors?: NeighborHeightGrids,
  globalGraph?: DecodedGraphBin | null,
  neighborTiles?: NeighborTileData,
  extraBridgeContext?: BridgeWorldContext | null,
  _roadMode: RoadNetworkMode = 'clasico',
  hasLabEdits = false,
  editedOsmIds?: ReadonlySet<number>
): TileMidGeometryBundle {
  const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
  // All road algorithm improvements are now unconditionally enabled as the single default pipeline.
  const useExp = true;
  const hasGlobalGraph = !hasLabEdits && Boolean(globalGraph && globalGraph.nodeCount > 0);
  const neighborTileList = neighborTiles
    ? (['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'] as const)
        .map((k) => neighborTiles[k])
        .filter((nt): nt is TileData => Boolean(nt))
    : undefined;
  const cleanedRoads = filterRoadNoise(tile.renderRoads, {
    tileCenterX: tile.centerX,
    tileCenterZ: tile.centerZ,
    tileSizeM,
    neighborTiles: neighborTileList,
    editedOsmIds,
  }).roads;
  const snappedFreeEnds = extendFreeVehicularEnds(
    cleanedRoads,
    tileSizeM,
    8.0,
    useExp ? { allowLateralFallback: false } : undefined
  );
  const expPre = useExp ? experimentalPreprocessRoads(snappedFreeEnds.roads) : null;
  const tileRuralityMid = classifyTileRurality(tile, grid, tileSizeM, neighborTileList);
  const rawBaseRoadsMid = expPre ? expPre.roads : snappedFreeEnds.roads;
  const baseRoads = rawBaseRoadsMid.map((rd) => {
    const u = isRoadUnpaved(rd, tileRuralityMid);
    return u === Boolean(rd.unpaved) ? rd : { ...rd, unpaved: u };
  });
  const effectiveRoads = hasGlobalGraph
    ? baseRoads
    : splitSyntheticSameLayerCrossings(baseRoads);
  const graph = hasGlobalGraph
    ? globalGraph!
    : buildSyntheticGraphFromRoads(effectiveRoads, tile.centerX, tile.centerZ, grid.heightBase);
  const midYOff = ROAD_UNIFIED_Y_OFFSET_M + ROAD_MID_EXTRA_LIFT_M;
  const roadFields = buildRoadHeightFields(grid, tileSizeM, neighbors);
  const sampleSmoothedH = (lx: number, lz: number, roadClass?: number): number =>
    sampleRoadHeightFieldY(roadFields, roadClass ?? 2, lx, lz);
  const rawJunctionNetwork = computeTileJunctionNetwork(
    graph,
    effectiveRoads,
    tile.centerX,
    tile.centerZ,
    tileSizeM,
    grid,
    midYOff,
    tile.trafficSignals,
    tile.crossings,
    sampleSmoothedH,
    useExp
      ? { pruneSyntheticStubs: !hasGlobalGraph, preserveBridgeConnectedStubs: true, skipStraightSameWidthDeg2: true, maxPlaneSlope: 0.12, absorbInternalDeg2Chains: true, fixAcuteCollapseSegCross: true }
      : hasGlobalGraph
        ? undefined
        : { pruneSyntheticStubs: true, skipStraightSameWidthDeg2: true }
  );
  const junctionNetwork = useExp
    ? filterExperimentalJunctionNetwork(rawJunctionNetwork, effectiveRoads, tileSizeM, hasGlobalGraph ? graph : null).network
    : rawJunctionNetwork;
  const splitRuns = splitAndTrimRoadsAtJunctions(
    effectiveRoads,
    junctionNetwork,
    useExp ? { preserveConnectedShortRuns: true, tileSizeM, trimCrossBorderOverlaps: true } : undefined
  );
  clipServiceRoadsAtBuildings(splitRuns, tile.buildings);
  const roadProfiles: ConformedRoadProfile[] = [];
  const bindings: ProfileEndpointBinding[] = [];
  for (let i = 0; i < splitRuns.length; i++) {
    const run = splitRuns[i];
    if (run.consumed || run.road.tunnel) continue;
    const prof = buildConformedRoadProfile(
      run.road,
      grid,
      tileSizeM,
      true,
      neighbors,
      roadFields
    );
    if (!prof) continue;
    roadProfiles.push(prof);
    bindings.push({
      startJunction: run.startJunction,
      startLeg: run.startLeg,
      endJunction: run.endJunction,
      endLeg: run.endLeg,
    });
  }
  const rawWaterProfiles = buildTileWaterProfiles(tile.water, grid, tileSizeM);
  const origWaterProfiles = useExp
    ? stitchExperimentalLinearWaterProfiles(
        tile.water,
        rawWaterProfiles,
        grid,
        tileSizeM,
        tile.centerX,
        tile.centerZ,
        neighborTiles,
        neighbors
      )
    : rawWaterProfiles;
  const culvResult = useExp
    ? filterCulvertedLinearWaterExperimental(
        tile.water,
        tile.centerX,
        tile.centerZ,
        tile,
        neighborTiles,
        origWaterProfiles
      )
    : null;
  const effectiveWater = culvResult && culvResult.changed ? culvResult.openWater : tile.water;
  const waterProfiles =
    culvResult && culvResult.changed && culvResult.openProfiles
      ? culvResult.openProfiles
      : origWaterProfiles;
  const waterProtection = buildWaterProtectionData(
    tile.water,
    grid,
    tileSizeM,
    heightSpacingM
  );
  liftJunctionsOverWaterProtectedTerrain(
    junctionNetwork.junctions,
    grid,
    tileSizeM,
    heightSpacingM,
    waterProtection
  );
  bindCrossBorderJunctionLegs(roadProfiles, bindings, junctionNetwork.junctions, tileSizeM);
  if (useExp) {
    bindShortConnectorContinuations(roadProfiles, bindings);
    harmonizeBorderProfilePerps(roadProfiles, bindings, tile, neighborTiles, tileSizeM, roadFields);
  }
  applyJunctionTransitionsToProfiles(
    roadProfiles,
    bindings,
    (p) => recomputeProfileNormals(p as ConformedRoadProfile),
    sampleSmoothedH,
    tileSizeM,
    undefined,
    useExp
  );
  const corridorInfo = detectAndHarmonizeRoadCorridors(
    roadProfiles,
    sampleSmoothedH,
    (p) => recomputeProfileNormals(p),
    tileSizeM,
    20.0
  );
  if (useExp && expPre) {
    applyExperimentalBifurcationTrim(roadProfiles, expPre.bifurcations, corridorInfo);
    resolveOverlappingDualCarriageways(roadProfiles, bindings, corridorInfo);
  }
  if (corridorInfo.pairCount > 0) {
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      undefined,
      useExp
    );
  }
  const bridgeWorldCtx = buildBridgeWorldContextForTile(
    tile,
    grid,
    tileSizeM,
    heightSpacingM,
    neighbors,
    neighborTiles,
    waterProfiles,
    roadFields,
    globalGraph,
    extraBridgeContext
  );
  let bridgeSolve = solveBridgeProfilesFromApproaches(
    roadProfiles,
    bindings,
    tile.rail,
    tile.water,
    waterProfiles,
    grid,
    tileSizeM,
    (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz),
    sampleSmoothedH,
    (ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd) =>
      applyLongitudinalSlopeChangeLimiter(ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd),
    recomputeProfileNormals,
    junctionNetwork.junctions,
    bridgeWorldCtx,
    tile.centerX,
    tile.centerZ,
    tile,
    useExp
  );
  if (bridgeSolve.raisedJunctionIds && bridgeSolve.raisedJunctionIds.size > 0) {
    const skipBridgeAndAccess = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (useExp && bridgeSolve.depressedProfiles) {
      bridgeSolve.depressedProfiles.forEach((pi) => skipBridgeAndAccess.add(pi));
    }
    for (let pi = 0; pi < roadProfiles.length; pi++) {
      if (roadProfiles[pi].isBridge) skipBridgeAndAccess.add(pi);
    }
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      skipBridgeAndAccess,
      useExp
    );
  }
  const extraBorderSurfaceMaxY = buildExtraBorderSurfaceMaxY(
    tile,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    roadFields,
    true,
    neighborTiles
  );
  const obstacleIndex = buildTaludObstacleIndex(tile.buildings, roadProfiles, tileSizeM);
  let expDepressedProfiles = useExp ? bridgeSolve.depressedProfiles : undefined;
  const collectWorldDepressedEdgesMid = () => {
    if (!useExp || !bridgeSolve.solvedGroups || bridgeSolve.solvedGroups.size === 0) return null;
    const worldDepByOsm = new Map<number, SolvedGroupEdge[]>();
    const seenEdgeKey = new Set<string>();
    bridgeSolve.solvedGroups.forEach((sg) => {
      if (!sg.desnivelDepressedEdges) return;
      for (let i = 0; i < sg.desnivelDepressedEdges.length; i++) {
        const edge = sg.desnivelDepressedEdges[i];
        if (seenEdgeKey.has(edge.edgeKey)) continue;
        seenEdgeKey.add(edge.edgeKey);
        let arr = worldDepByOsm.get(edge.osmId);
        if (!arr) {
          arr = [];
          worldDepByOsm.set(edge.osmId, arr);
        }
        arr.push(edge);
      }
    });
    if (worldDepByOsm.size === 0) return null;
    const worldHalfWByOsm = new Map<number, number>();
    const recordRoads = (list: ReadonlyArray<RenderRoad>) => {
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const hw = r.widthM * 0.5;
        const prev = worldHalfWByOsm.get(r.osmId) ?? 0;
        if (hw > prev) worldHalfWByOsm.set(r.osmId, hw);
      }
    };
    recordRoads(effectiveRoads);
    if (neighborTiles) {
      for (const k of ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'] as const) {
        const nt = neighborTiles[k];
        if (nt?.renderRoads) recordRoads(nt.renderRoads);
      }
    }
    return { worldDepByOsm, worldHalfWByOsm };
  };
  const runExpOverpassPromoteAndClipMid = () => {
    if (!useExp) return;
    const expWorldDepMid = collectWorldDepressedEdgesMid();
    if (!expWorldDepMid) return;
    promoteOverTrenchToBridgeExperimental({
      profiles: roadProfiles,
      depressedProfiles: expDepressedProfiles ?? new Set<number>(),
      junctions: junctionNetwork.junctions,
      worldDepressedEdgesByOsm: expWorldDepMid.worldDepByOsm,
      worldRoadHalfWidthByOsm: expWorldDepMid.worldHalfWByOsm,
      tileCenterX: tile.centerX,
      tileCenterZ: tile.centerZ,
    });
    clipJunctionsAgainstLowerLevelRoadsExperimental(
      junctionNetwork.junctions,
      expWorldDepMid.worldDepByOsm,
      tile.centerX,
      tile.centerZ,
      { worldRoadHalfWidthByOsm: expWorldDepMid.worldHalfWByOsm, skipBridgeDeckJunctions: true }
    );
    reconcileLegEndpointsWithClippedJunctionsExperimental(
      roadProfiles,
      bindings,
      junctionNetwork.junctions,
      recomputeProfileNormals,
      expDepressedProfiles
    );
  };
  runExpOverpassPromoteAndClipMid();
  let expRingProfilesMid: Set<number> | undefined;
  let expBlendedRadialProfilesMid: Set<number> | undefined;
  const applyExpRoundaboutLevelingMid = () => {
    if (!useExp || !bridgeSolve.roundaboutElevations || bridgeSolve.roundaboutElevations.length === 0) {
      expRingProfilesMid = undefined;
      expBlendedRadialProfilesMid = undefined;
      return;
    }
    const rbRes = applyRoundaboutRingLevelingExperimental(
      roadProfiles,
      bindings,
      junctionNetwork.junctions,
      bridgeSolve.roundaboutElevations,
      tile.centerX,
      tile.centerZ,
      ROAD_UNIFIED_Y_OFFSET_M,
      recomputeProfileNormals,
      expDepressedProfiles
    );
    expRingProfilesMid = rbRes.ringProfileIndices.size > 0 ? rbRes.ringProfileIndices : undefined;
    expBlendedRadialProfilesMid = rbRes.blendedRadialIndices.size > 0 ? rbRes.blendedRadialIndices : undefined;
  };
  applyExpRoundaboutLevelingMid();
  const buildExpLockedProfilesMid = (): Set<number> | undefined => {
    if (!useExp) return undefined;
    if (
      (!expDepressedProfiles || expDepressedProfiles.size === 0) &&
      (!expRingProfilesMid || expRingProfilesMid.size === 0)
    ) {
      return undefined;
    }
    const out = new Set<number>();
    if (expDepressedProfiles) expDepressedProfiles.forEach((pi) => out.add(pi));
    if (expRingProfilesMid) expRingProfilesMid.forEach((pi) => out.add(pi));
    return out;
  };
  let expLockedProfilesMid = buildExpLockedProfilesMid();
  const buildExpLockedAndBlendedProfilesMid = (): Set<number> | undefined => {
    if (!useExp) return undefined;
    if (!expLockedProfilesMid && (!expBlendedRadialProfilesMid || expBlendedRadialProfilesMid.size === 0)) {
      return undefined;
    }
    const out = new Set<number>();
    if (expLockedProfilesMid) expLockedProfilesMid.forEach((pi) => out.add(pi));
    if (expBlendedRadialProfilesMid) expBlendedRadialProfilesMid.forEach((pi) => out.add(pi));
    return out;
  };
  let expLockedAndBlendedProfilesMid = buildExpLockedAndBlendedProfilesMid();
  const buildWallProtectedProfilesMid = (): Set<number> => {
    const out = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (expLockedAndBlendedProfilesMid) expLockedAndBlendedProfilesMid.forEach((pi) => out.add(pi));
    return out;
  };
  const wallProtectedProfiles = buildWallProtectedProfilesMid();
  let wallPolylines = clampProfilesForMaxWallHeight(
    roadProfiles,
    bindings,
    grid,
    tileSizeM,
    waterProtection,
    obstacleIndex,
    junctionNetwork.junctions,
    corridorInfo,
    wallProtectedProfiles,
    useExp
  );
  let wallSurfaceClip = clipWallPolylinesAgainstSurfaces(
    wallPolylines,
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    0.5,
    corridorInfo
  );
  wallPolylines = wallSurfaceClip.polylines;
  let gradedHeightsY = gradeTerrainHeightsUnderRoads(
    grid.heightsY,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    roadProfiles,
    true,
    junctionNetwork.junctions,
    wallPolylines,
    waterProtection,
    waterProfiles,
    extraBorderSurfaceMaxY,
    expLockedProfilesMid
  );
  const lifted = enforceZeroClippingPostLift(
    roadProfiles,
    grid.heightsY,
    gradedHeightsY,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    bindings,
    true,
    expLockedProfilesMid
  );
  if (lifted > 0) {
    const skipBridgeProfiles = new Set<number>(bridgeSolve.modifiedAccessProfiles);
    if (useExp && expLockedAndBlendedProfilesMid) {
      expLockedAndBlendedProfilesMid.forEach((pi) => skipBridgeProfiles.add(pi));
    }
    for (let pi = 0; pi < roadProfiles.length; pi++) {
      if (roadProfiles[pi].isBridge) skipBridgeProfiles.add(pi);
    }
    applyJunctionTransitionsToProfiles(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      sampleSmoothedH,
      tileSizeM,
      skipBridgeProfiles,
      useExp
    );
    wallPolylines = clampProfilesForMaxWallHeight(
      roadProfiles,
      bindings,
      grid,
      tileSizeM,
      waterProtection,
      obstacleIndex,
      junctionNetwork.junctions,
      corridorInfo,
      wallProtectedProfiles,
      useExp
    );
    wallSurfaceClip = clipWallPolylinesAgainstSurfaces(
      wallPolylines,
      roadProfiles,
      junctionNetwork.junctions,
      tileSizeM,
      0.5,
      corridorInfo
    );
    wallPolylines = wallSurfaceClip.polylines;
    gradedHeightsY = gradeTerrainHeightsUnderRoads(
      grid.heightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      roadProfiles,
      true,
      junctionNetwork.junctions,
      wallPolylines,
      waterProtection,
      waterProfiles,
      extraBorderSurfaceMaxY,
      expLockedProfilesMid
    );
    const lifted2 = enforceZeroClippingPostLift(
      roadProfiles,
      grid.heightsY,
      gradedHeightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      bindings,
      true,
      expLockedProfilesMid
    );
    if (lifted2 > 0) {
      applyJunctionTransitionsToProfiles(
        roadProfiles,
        bindings,
        (p) => recomputeProfileNormals(p as ConformedRoadProfile),
        sampleSmoothedH,
        tileSizeM,
        skipBridgeProfiles,
        useExp
      );
    }
    bridgeSolve = solveBridgeProfilesFromApproaches(
      roadProfiles,
      bindings,
      tile.rail,
      tile.water,
      waterProfiles,
      grid,
      tileSizeM,
      (lx, lz) => sampleLocalTileHeightY(grid, tileSizeM, lx, lz),
      sampleSmoothedH,
      (ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd) =>
        applyLongitudinalSlopeChangeLimiter(ys, leftYs, rightYs, dists, maxDelta5m, iters, lockStart, lockEnd),
      recomputeProfileNormals,
      junctionNetwork.junctions,
      bridgeWorldCtx,
      tile.centerX,
      tile.centerZ,
      tile,
      useExp
    );
    if (useExp && bridgeSolve.depressedProfiles) {
      expDepressedProfiles = bridgeSolve.depressedProfiles;
    }
    runExpOverpassPromoteAndClipMid();
    applyExpRoundaboutLevelingMid();
    expLockedProfilesMid = buildExpLockedProfilesMid();
    expLockedAndBlendedProfilesMid = buildExpLockedAndBlendedProfilesMid();
  }
  snapBorderProfilesToUnownedJunctions(
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    (p) => recomputeProfileNormals(p as ConformedRoadProfile),
    expLockedAndBlendedProfilesMid
  );
  relockBridgeAbutmentSeams(
    roadProfiles,
    bindings,
    recomputeProfileNormals,
    undefined,
    useExp ? expLockedAndBlendedProfilesMid : undefined,
    useExp
  );
  if (useExp) {
    relockShortConnectorSeams(
      roadProfiles,
      bindings,
      (p) => recomputeProfileNormals(p as ConformedRoadProfile),
      expLockedAndBlendedProfilesMid
    );
    miterDegree2RoadSeams(
      roadProfiles,
      bindings,
      tileSizeM,
      (p) => recomputeProfileNormals(p),
      expLockedAndBlendedProfilesMid
    );
    corridorInfo.medians = rebuildCorridorMediansFromFinalProfiles(corridorInfo, roadProfiles);
  }
  const gradedGrid: DecodedHeightGrid =
    gradedHeightsY === grid.heightsY ? grid : { ...grid, heightsY: gradedHeightsY };
  // MID ring (750–3,200 m away) uses lightweight road-edge sidewalks instead of full
  // clipper2-wasm boolean sidewalk unions/curbs, keeping distant streets crisp while slashing
  // MID build time and GPU vertex count.
  if (useExp) {
    if (expDepressedProfiles && expDepressedProfiles.size > 0) {
      const trenchWalls = buildTrenchRetainingWalls({
        profiles: roadProfiles,
        depressedProfiles: expDepressedProfiles,
        rawGrid: grid,
        tileSizeM,
        sampleRawHeightY: sampleLocalTileHeightY,
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        footBuryM: RETAINING_WALL_FOOT_BURY_M,
        minLengthM: RETAINING_WALL_MIN_LENGTH_M,
        junctions: junctionNetwork.junctions,
      });
      if (trenchWalls.length > 0) {
        const depOsmIds = new Set<number>();
        expDepressedProfiles.forEach((pi) => {
          const dp = roadProfiles[pi];
          if (dp) depOsmIds.add(dp.road.osmId);
        });
        wallPolylines = wallPolylines.filter((wp) => {
          if (wp.kind !== 'cut' || wp.isTrench) return true;
          return wp.sourceRoadOsmIds.some((oid) => !depOsmIds.has(oid));
        });
        wallPolylines.push(...trenchWalls);
      }
    }
    wallPolylines = reconcileCutWallsWithGradedTerrain(
      wallPolylines,
      gradedGrid,
      tileSizeM,
      sampleLocalTileHeightY,
      RETAINING_WALL_FOOT_BURY_M,
      RETAINING_WALL_MIN_LENGTH_M
    );
  }
  const nearWallFn = buildWallProximityChecker(wallPolylines, tileSizeM, 0.65);
  const junctionBuilt = buildJunctionGeometryAndMarkings(
    junctionNetwork.junctions,
    gradedGrid,
    tileSizeM,
    nearWallFn,
    useExp,
    roadProfiles,
    bindings
  );
  const sidewalkSkipMasks = computeSidewalkSkipMasks(
    roadProfiles,
    tileSizeM,
    undefined,
    junctionNetwork.junctions,
    corridorInfo,
    useExp
  );

  const terrain = buildTileTerrainGeometryDataCore(
    grid,
    gradedHeightsY,
    tileSizeM,
    heightSpacingM,
    neighbors,
    hasUrban,
    TERRAIN_MID_SAMPLE_STEP
  );
  const { roads, unpavedRoads: unpavedRoadsMid, plainRoads: plainRoadsMid, footpaths, bridges, bridgeSidewalks, bridgeMarkings } = buildRoadAndTunnelData(
    baseRoads,
    grid,
    tileSizeM,
    roadProfiles,
    gradedGrid,
    bindings,
    junctionNetwork.junctions,
    nearWallFn,
    tile.plazas,
    tile.green,
    corridorInfo,
    bridgeSolve.pillarsByProfile,
    useExp,
    tile.buildings,
    neighborTiles,
    null,
    tile.centerX,
    tile.centerZ,
    tileRuralityMid
  );
  const calle130AnchorMid = tile.buildings.find((b) => b.osmId === CALLE_130_SUR_ANCHOR_OSM_ID);
  const calle130SidewalkMid = calle130AnchorMid
    ? buildCalle130SurSidewalkGeometryData(calle130AnchorMid, gradedGrid, tileSizeM)
    : null;
  const sidewalks = mergeRawNonIndexedGeometry(
    mergeRawNonIndexedGeometry(
      buildSidewalksGeometryData(
        baseRoads,
        grid,
        tileSizeM,
        roadProfiles,
        sidewalkSkipMasks,
        junctionNetwork.junctions,
        bindings,
        nearWallFn,
        neighborTiles,
        false
      ),
      bridgeSidewalks
    ),
    calle130SidewalkMid
  );
  const retainingWallBuilt = buildRetainingWallsMeshFromPolylines(
    wallPolylines,
    gradedGrid,
    tileSizeM,
    wallSurfaceClip.hitsSurface,
    useExp
  );
  const water = buildWaterGeometryData(effectiveWater, grid, tileSizeM, gradedGrid, waterProfiles, useExp);
  const green = buildGreenGeometryData(tile.green, gradedGrid, tileSizeM, 28.0, corridorInfo, 2);
  const plazas = buildPlazasGeometryData(tile.plazas ?? [], tile.green, gradedGrid, tileSizeM, 28.0, corridorInfo);
  const rail = buildRailGeometryData(tile.rail, grid, tileSizeM);
  const buildingsSimple = buildBuildingsMidSimpleData(
    tile.buildings,
    roadProfiles,
    junctionNetwork.junctions,
    tileSizeM,
    gradedGrid,
    tile.centerX,
    tile.centerZ
  );
  const props = buildTilePropPlacements(tile, gradedGrid, tileSizeM);

  return {
    terrain,
    roads,
    unpavedRoads: unpavedRoadsMid,
    footpaths,
    intersections: mergeRawNonIndexedGeometry(junctionBuilt.geometry, plainRoadsMid),
    roadMarkings: mergeRawNonIndexedGeometry(junctionBuilt.markings, bridgeMarkings),
    sidewalks,
    bridges,
    retainingWalls: retainingWallBuilt.geometry,
    water,
    green,
    plazas,
    rail,
    buildingsSimple,
    props,
    gradedHeightsY,
  };
}


export function buildTileTerrainGeometryData(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  spacingM: number,
  neighbors?: NeighborHeightGrids,
  hasUrbanFeatures = false,
  sampleStep: number = TERRAIN_NEAR_SAMPLE_STEP,
  roads?: ReadonlyArray<RenderRoad>
): RawIndexedGeometryData {
  let gradedHeightsY = grid.heightsY;
  if (roads && roads.length > 0) {
    const isMidRing = sampleStep > TERRAIN_NEAR_SAMPLE_STEP;
    const profiles = buildAllConformedRoadProfiles(roads, grid, tileSizeM, isMidRing, neighbors);
    if (profiles.length > 0) {
      weldRoadJunctions(profiles);
      gradedHeightsY = gradeTerrainHeightsUnderRoads(
        grid.heightsY,
        grid.samplesPerSide,
        tileSizeM,
        spacingM,
        profiles,
        isMidRing
      );
    }
  }
  return buildTileTerrainGeometryDataCore(
    grid,
    gradedHeightsY,
    tileSizeM,
    spacingM,
    neighbors,
    hasUrbanFeatures,
    sampleStep
  );
}
