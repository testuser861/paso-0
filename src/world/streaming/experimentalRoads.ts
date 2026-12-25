/**
 * Thin compatibility barrel for the modularized experimental road pipeline.
 * All implementation lives in `./experimental/*`.
 */
export {
  EXPERIMENTAL_ACUTE_BIFURCATION_MAX_DEG,
  EXPERIMENTAL_ACUTE_COS_MIN,
  EXPERIMENTAL_BORDER_TOL_M,
  EXPERIMENTAL_STRAIGHT_DOT_THRESHOLD,
  EXPERIMENTAL_TRAPPED_SEGMENT_MAX_LEN_M,
  countOwnedBorderSameWayDeg2,
  evalProfileInsideJunctionDist,
  experimentalPreprocessRoads,
  filterDiagnosticJunctionsExperimental,
  filterExperimentalJunctionNetwork,
  getLegAngleDiffDeg,
  harmonizeChainedDegree2Transitions,
  isFalseContinuationJunction,
  isLocalPointOnTileBorder,
  miterDegree2RoadSeams,
  type AcuteBifurcationInfo,
  type ExperimentalDiagnosticStats,
  type ExperimentalPreprocessResult,
} from './experimental/topologiaCruces';

export {
  EXPERIMENTAL_BRIDGE_CROSSING_SIN_MIN,
  RETAINING_WALL_EXP_TARGET_HEIGHT_M,
  isDirectBridgeAccessContinuation,
  isRealRoadCrossingUnderBridge,
  reconcileCutWallsWithGradedTerrain,
  shouldLiftJunctionAtBridgeAbutmentExperimental,
  type ExperimentalBridgeCrossingCheck,
} from './experimental/elevacionPuentes';

export {
  EXPERIMENTAL_DUAL_MIN_HALF_W_M,
  EXPERIMENTAL_DUAL_MIN_SEPARATOR_M,
  applyExperimentalBifurcationTrim,
  resolveOverlappingDualCarriageways,
} from './experimental/recorteCalzadas';

export {
  MIN_MIXED_CORNER_TAPER_ARC_M,
  buildBridgeApproachSidewalkWidthMulFn,
  buildDuplicateSidewalkChecker,
  computeCornerArcLength,
  computeSmoothSidewalkCurbHeight,
  emitTaperedCornerSidewalk,
  isAcuteMixedCornerAtLegSide,
} from './experimental/andenes';

export {
  PLANTA_DEFAULT_MARGIN_M,
  PLANTA_SCALE,
  buildPlantaUnificadaDebugData,
  buildPlantaUnificadaForTile,
  classifyRoadLayer,
  extractSeamIntervalsMm,
  extractSeamVerticesMm,
  fromIntMm,
  toIntMm,
  type BuildPlantaUnificadaInput,
  type PlantaLayerKey,
  type PlantaLayerKind,
  type PlantaLayerResult,
  type PlantaPolygonMm,
  type PlantaRingMm,
  type PlantaRoadSource,
  type PlantaUnificadaDebugData,
  type PlantaUnificadaLayerDebug,
  type PlantaUnificadaResult,
} from './experimental/plantaUnificada';

