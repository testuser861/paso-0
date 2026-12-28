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
  buildTileRoadSurfaceIndex,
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
} from './experimental/andenesPlanta';
import {
  buildTileTunnelDiagnostics,
  type TileTunnelDiagnostics,
} from './tunnelDiagnostics';
import {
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
  type TrafficSignalElevationContext,
} from './geometry/propsAndBuildings';

import {
  BUILDING_BURY_DEPTH_M,
  ROAD_NEAR_SUBDIV_STEP_M,
  ROAD_MID_SUBDIV_STEP_M,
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
const sharedExperimentalBridgeGroupCache = new Map<string, SolvedBridgeGroup>();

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
  extraContext?: BridgeWorldContext | null,
  experimental = false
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
  const fallbackCache = experimental ? sharedExperimentalBridgeGroupCache : sharedBridgeGroupCache;
  const groupCache = extraContext?.groupCache ?? fallbackCache;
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
  experimental = false,
  skipNeighborTunnelAnchor = false
): TileNearGeometryBundle {
  const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
  const useExp = experimental && roadMode === 'clasico';
  const hasGlobalGraph = !hasLabEdits && Boolean(globalGraph && globalGraph.nodeCount > 0);
  const snappedFreeEnds = extendFreeVehicularEnds(
    tile.renderRoads,
    tileSizeM,
    8.0,
    useExp ? { allowLateralFallback: false } : undefined
  );
  const expPre = useExp ? experimentalPreprocessRoads(snappedFreeEnds.roads) : null;
  const baseRoads = expPre ? expPre.roads : snappedFreeEnds.roads;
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
    extraBridgeContext,
    useExp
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
  let expWorldDep = collectWorldDepressedEdges();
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
    extraBorderSurfaceMaxY,
    expLockedProfiles,
    useExp ? effectiveWater : undefined,
    expBorderRiverCap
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
      false,
      junctionNetwork.junctions,
      wallPolylines,
      waterProtection,
      waterProfiles,
      extraBorderSurfaceMaxY,
      expLockedProfiles,
      useExp ? effectiveWater : undefined,
      expBorderRiverCap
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
        sampleSeamFieldY: (lx: number, lz: number) => sampleSmoothedH(lx, lz, 2),
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        sidewalkCurbHeightM: SIDEWALK_CURB_HEIGHT_M,
        sidewalkSkirtDropM: SIDEWALK_SKIRT_DROP_M,
        bridgeSidewalkWidthM: BRIDGE_SIDEWALK_WIDTH_M,
        bridgeParapetThicknessM: BRIDGE_PARAPET_THICKNESS_M,
        corridorLeftInterior: corridorInfo.leftInterior,
        corridorRightInterior: corridorInfo.rightInterior,
      }
    : null;
  const expAndenesNestedMm = expAndenesInput ? computeAndenesPlantaPolygonsMm(expAndenesInput) : null;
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
  const hostBundleCache = new Map<string, TileNearGeometryBundle>();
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
    // elevation once (with recursion disabled) so both tiles share identical tunnel height.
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
          hostBundle = buildTileNearGeometryBundle(
            nt,
            ng,
            tileSizeM,
            heightSpacingM,
            subGrids,
            globalGraph,
            subTiles,
            extraBridgeContext,
            roadMode,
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
  const { roads, footpaths, bridges, tunnelPortals, bridgeSidewalks, bridgeMarkings } = buildRoadAndTunnelData(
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
    skipExpTunnelPortals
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
  const sidewalks = mergeRawNonIndexedGeometry(
    useExp && expAndenesInput
      ? buildAndenesFromPlanta({
          ...expAndenesInput,
          plantaUnificada,
          nearWallFn,
          precomputedNestedMm: expAndenesNestedMm,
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
        ),
    bridgeSidewalks
  );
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
  const surfaceIndex = buildTileRoadSurfaceIndex(
    tile,
    grid,
    finalGradedHeightsY,
    tileSizeM,
    heightSpacingM,
    roadProfiles,
    sidewalkSkipMasks,
    undefined,
    junctionBuilt.collisionTris,
    junctionBuilt.collisionMeta,
    junctionBuilt.triCount,
    tunnelFloorQuads
  );
  const retainingWallBuilt = buildRetainingWallsMeshFromPolylines(
    wallPolylines,
    finalGradedGrid,
    tileSizeM,
    wallSurfaceClip.hitsSurface,
    useExp
  );
  const water = buildWaterGeometryData(effectiveWater, grid, tileSizeM, finalGradedGrid, waterProfiles, useExp);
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
  const plazas = buildPlazasGeometryData(tile.plazas ?? [], tile.green, finalGradedGrid, tileSizeM, 16.0, corridorInfo);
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
    tileSizeM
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
      : undefined
  );
  const junctionDebug = buildJunctionDebugData(junctionNetwork.junctions);

  const bridgeGroupInfoByOsmId: Record<number, BridgeGroupInfo> = {};
  bridgeSolve.groupInfoByOsmId.forEach((info, osmId) => {
    bridgeGroupInfoByOsmId[osmId] = info;
  });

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

  return {
    terrain,
    roads: finalRoads,
    footpaths,
    intersections: junctionBuilt.geometry,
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
  roadMode: RoadNetworkMode = 'clasico',
  hasLabEdits = false,
  experimental = false
): TileMidGeometryBundle {
  const hasUrban = tile.buildings.length > 0 || tile.renderRoads.length > 0;
  const useExp = experimental && roadMode === 'clasico';
  const hasGlobalGraph = !hasLabEdits && Boolean(globalGraph && globalGraph.nodeCount > 0);
  const snappedFreeEnds = extendFreeVehicularEnds(
    tile.renderRoads,
    tileSizeM,
    8.0,
    useExp ? { allowLateralFallback: false } : undefined
  );
  const expPre = useExp ? experimentalPreprocessRoads(snappedFreeEnds.roads) : null;
  const baseRoads = expPre ? expPre.roads : snappedFreeEnds.roads;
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
    extraBridgeContext,
    useExp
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
  const midExpAndenesInput = useExp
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
        sampleSeamFieldY: (lx: number, lz: number) => sampleSmoothedH(lx, lz, 2),
        sidewalkWidthM: SIDEWALK_WIDTH_M,
        sidewalkCurbHeightM: SIDEWALK_CURB_HEIGHT_M,
        sidewalkSkirtDropM: SIDEWALK_SKIRT_DROP_M,
        bridgeSidewalkWidthM: BRIDGE_SIDEWALK_WIDTH_M,
        bridgeParapetThicknessM: BRIDGE_PARAPET_THICKNESS_M,
        corridorLeftInterior: corridorInfo.leftInterior,
        corridorRightInterior: corridorInfo.rightInterior,
      }
    : null;
  const midExpAndenesNestedMm = midExpAndenesInput ? computeAndenesPlantaPolygonsMm(midExpAndenesInput) : null;
  if (useExp && midExpAndenesNestedMm) {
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
      midExpAndenesNestedMm,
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

  const terrain = buildTileTerrainGeometryDataCore(
    grid,
    gradedHeightsY,
    tileSizeM,
    heightSpacingM,
    neighbors,
    hasUrban,
    TERRAIN_MID_SAMPLE_STEP
  );
  const { roads, footpaths, bridges, bridgeSidewalks, bridgeMarkings } = buildRoadAndTunnelData(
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
    neighborTiles
  );
  const midPlantaUnificada = useExp
    ? buildPlantaUnificadaForTile({
        tile,
        tileSizeM,
        neighborTiles,
        overrideSelfRoads: effectiveRoads,
        junctions: junctionNetwork.junctions,
      })
    : null;
  const sidewalks = mergeRawNonIndexedGeometry(
    useExp && midExpAndenesInput
      ? buildAndenesFromPlanta({
          ...midExpAndenesInput,
          plantaUnificada: midPlantaUnificada,
          nearWallFn,
          precomputedNestedMm: midExpAndenesNestedMm,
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
        ),
    bridgeSidewalks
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
    tileSizeM
  );
  const props = buildTilePropPlacements(tile, gradedGrid, tileSizeM);

  return {
    terrain,
    roads,
    footpaths,
    intersections: junctionBuilt.geometry,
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
