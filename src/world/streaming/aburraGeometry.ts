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
  buildTunnelGeometryExperimental,
  lowerTerrainAtTunnelPortalsExperimental,
  type BuildTunnelGeometryResult,
} from './experimental/tunelesGeometria';
export { RETAINING_WALL_EXP_TARGET_HEIGHT_M };
import {
  clipBuildingsAgainstRoads,
  type ClippedBuildingEntry,
} from './buildingClip';
import { extendFreeVehicularEnds } from './freeEndSnap';
export type RoadNetworkMode = 'clasico';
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

export const SIDEWALK_WIDTH_M = 2.0;
const BRIDGE_SIDEWALK_WIDTH_M = 0.9;
const BRIDGE_PARAPET_THICKNESS_M = 0.26;
const BRIDGE_PARAPET_HEIGHT_M = 0.85;
export const TREE_ROW_SPACING_M = 8.0;

export const BUILDING_BURY_DEPTH_M = 5.0;
export const TERRAIN_SKIRT_DROP_M = 18.0;
export const TERRAIN_NEAR_SAMPLE_STEP = 1;
export const TERRAIN_MID_SAMPLE_STEP = 4;
export const BASE_CELLS_PER_SIDE = 4; // 4x4 = 16 cells of 500 m inside each 2x2 km supertile

// Road conformance & anti-poke-through algorithm constants
export const ROAD_NEAR_SUBDIV_STEP_M = 4.0;
export const ROAD_MID_SUBDIV_STEP_M = 10.0;
export const ROAD_MAX_CROSS_SLOPE = 0.085; // ~4.8° smooth banking/camber on Andean hillsides
export const ROAD_TERRAIN_CLEARANCE_M = 0.03; // terrain graded 3 cm below roadbed (cut and fill)
export const ROAD_SHOULDER_BLEND_M = 3.6; // smooth cut-and-fill embankment transition width
export const ROAD_SKIRT_WIDTH_M = 0.55;
export const ROAD_SKIRT_DROP_M = 0.40;
export const ROAD_MITER_LIMIT = 1.85;
export const ROAD_MID_EXTRA_LIFT_M = 0.22; // extra clearance over coarse mid-ring terrain cells
export const ROAD_CORNER_MAX_FILLET_M = 5.5;
export const SIDEWALK_CURB_HEIGHT_M = 0.14;
export const SIDEWALK_SKIRT_DROP_M = SIDEWALK_CURB_HEIGHT_M + 0.05;
export const ROAD_FIELD_SIGMA_SECONDARY_M = 10.0; // Gaussian sigma for road classes 2-4
export const ROAD_FIELD_SIGMA_PRIMARY_M = 18.0; // Gaussian sigma for road classes 0-1
export const ROAD_MAX_SLOPE_CHANGE_5M = 0.04; // Max 4% slope change between consecutive 5 m segments

/** Converts absolute altitude in meters (as stored in graph.bin) to game Y (altitude - heightBase). */
export function graphYToGameY(graphAltitudeM: number, heightBase: number): number {
  return graphAltitudeM - heightBase;
}

/** Converts integer decimeters relative to heightBase (as stored in tiles) to game Y meters. */
export function dmToGameY(dm: number): number {
  return dm * 0.1;
}

/** Converts game Y meters back to absolute altitude in meters. */
export function gameYToAltitudeM(gameY: number, heightBase: number): number {
  return gameY + heightBase;
}

export interface NeighborHeightGrids {
  north?: DecodedHeightGrid | null;
  south?: DecodedHeightGrid | null;
  west?: DecodedHeightGrid | null;
  east?: DecodedHeightGrid | null;
  nw?: DecodedHeightGrid | null;
  ne?: DecodedHeightGrid | null;
  sw?: DecodedHeightGrid | null;
  se?: DecodedHeightGrid | null;
}

export interface NeighborTileData {
  north?: TileData | null;
  south?: TileData | null;
  west?: TileData | null;
  east?: TileData | null;
  nw?: TileData | null;
  ne?: TileData | null;
  sw?: TileData | null;
  se?: TileData | null;
}

export interface RoadHeightFields {
  /** Smoothed raw-terrain height grid (sigma = 18 m) for road classes 0-1, including halo margin. */
  primary: Float32Array;
  /** Smoothed raw-terrain height grid (sigma = 10 m) for road classes 2-4, including halo margin. */
  secondary: Float32Array;
  samplesPerSide: number;
  /** Extra cells on each border included in primary/secondary for cross-border junction sampling. */
  marginCells: number;
  paddedSide: number;
  tileSizeM: number;
  spacingM: number;
}

export interface RawIndexedGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array | Uint32Array;
}

export interface BaseSupertileGeometryData extends RawIndexedGeometryData {
  /** Index range metadata for each of the 16 (4x4) 500 m sub-cells (row-major sz*4 + sx). */
  cellIndexOffsets: Int32Array;
  cellIndexCounts: Int32Array;
  /** Full unmasked index array so toggling visible fine-tile cells compacts with zero allocations. */
  fullIndices: Uint16Array | Uint32Array;
}

export interface RawNonIndexedGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  matParams?: Float32Array;
}

export interface TileTreeInstance {
  x: number;
  y: number;
  z: number;
  scale: number;
  isPalm: boolean;
  rotY: number;
  colorIdx: number;
}

export interface TileOrientedPropInstance {
  x: number;
  y: number;
  z: number;
  rotY: number;
}

export interface TilePropPlacements {
  trees: TileTreeInstance[];
  streetLamps: TileOrientedPropInstance[];
  trafficSignals: TileOrientedPropInstance[];
}

export interface MetroStationPlacement {
  osmId: number;
  name: string;
  x: number;
  y: number;
  groundY: number;
  z: number;
  rotY: number;
  isElevated: boolean;
}

export interface RetainingWallSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  yBot: number;
  yTop: number;
  kind: 'cut' | 'fill';
  /** Index into `retainingWallPolylines` (if available) */
  polylineIndex?: number;
  /** True for the 3 m / 30° tapered wing-wall end segment */
  isWingWall?: boolean;
}

export interface RetainingWallPolyline {
  kind: 'cut' | 'fill';
  closed: boolean;
  /** Ordered main polyline vertices (excluding wing-wall end tapers) */
  xs: Float32Array;
  zs: Float32Array;
  /** Smooth outward unit normals (pointing away from road/junction) */
  nxs: Float32Array;
  nzs: Float32Array;
  /** Smoothed top edge Y (before coping cap height) */
  yTops: Float32Array;
  /** Foot edge Y (extends 1.0 m below ground/road) */
  yBots: Float32Array;
  /** Total arc length in meters */
  lengthM: number;
  /** Contributing vehicular road osmIds */
  sourceRoadOsmIds: number[];
  /** True for vertical retaining walls excavated along depressed (`hunde`) roads. */
  isTrench?: boolean;
}

export interface TileNearGeometryBundle {
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  footpaths?: RawNonIndexedGeometryData | null;
  intersections?: RawNonIndexedGeometryData | null;
  roadMarkings?: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  retainingWalls?: RawNonIndexedGeometryData | null;
  retainingWallSegments?: RetainingWallSegment[];
  retainingWallPolylines?: RetainingWallPolyline[];
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  metroStationPlatforms: RawNonIndexedGeometryData | null;
  metroStations: MetroStationPlacement[];
  walls: RawNonIndexedGeometryData | null;
  trim: RawNonIndexedGeometryData | null;
  roofs: RawNonIndexedGeometryData | null;
  windows: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  /** Road-graded terrain heightfield cached for zero-recompute border normal refreshes. */
  gradedHeightsY: Float32Array;
  /** Exact CSR spatial surface index matching rendered road/bridge/sidewalk/terrain triangles. */
  surfaceIndex: TileRoadSurfaceIndex;
  /** Optional wireframe debug geometry for "Ver cruces" developer toggle. */
  junctionDebug?: JunctionDebugData;
  /** Computed junctions affecting this tile (for diagnostics/tests). */
  junctions?: ComputedJunction[];
  /** Number of detected parallel carriageway corridor pairs. */
  corridorPairCount?: number;
  /** Bridge group metadata affecting this tile (for inspector HUD & diagnostics). */
  bridgeGroups?: BridgeGroupInfo[];
  /** Bridge group metadata indexed by road osmId (for inspector HUD). */
  bridgeGroupInfoByOsmId?: Record<number, BridgeGroupInfo>;
  /** Final solved road centerline polylines [x0,y0,z0,...] in local tile coords indexed by osmId (for Lab diagnostic captures). */
  solvedRoadProfilesByOsmId?: Record<number, number[][]>;
  /** Passive Paso 4A unified road footprint per layer (experimental mode only; not yet used for geometry). */
  plantaUnificada?: PlantaUnificadaResult | null;
  /** Lightweight 3D contour lines for Lab Mode inspection of `plantaUnificada` (experimental mode only). */
  plantaUnificadaDebug?: PlantaUnificadaDebugData | null;
  /** Optional Round-2 geometry diagnostics (omitted from serialized cache). */
  diagnostics?: {
    unjustifiedHighBridgeCount: number;
    bridgeCount: number;
    freeEndSnapCount: number;
    omittedBuildingCount: number;
    clippedBuildingCount: number;
    bridgeBuildingCount: number;
    impossibleBridges?: BridgeImpossibleEntry[];
  };
}

export interface TileMidGeometryBundle {
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  footpaths?: RawNonIndexedGeometryData | null;
  intersections?: RawNonIndexedGeometryData | null;
  roadMarkings?: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  retainingWalls?: RawNonIndexedGeometryData | null;
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  buildingsSimple: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  gradedHeightsY: Float32Array;
}

// Style palette matching Caldas clásico (src/game/geo.ts style codes)
const STYLE_WALL_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.74, 0.38, 0.27], // 0 brick
  [0.91, 0.87, 0.79], // 1 colonial
  [0.78, 0.80, 0.82], // 2 modern
  [0.92, 0.89, 0.82], // 3 church
  [0.62, 0.65, 0.69], // 4 industrial
  [0.88, 0.90, 0.92], // 5 hospital
];

const STYLE_ROOF_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.58, 0.27, 0.17], // 0 brick clay tile
  [0.62, 0.30, 0.19], // 1 colonial terracotta
  [0.44, 0.46, 0.49], // 2 modern slab
  [0.48, 0.22, 0.16], // 3 church roof
  [0.39, 0.44, 0.48], // 4 industrial zinc
  [0.52, 0.56, 0.60], // 5 hospital roof
];

const STYLE_NAMES = ['brick', 'colonial', 'modern', 'church', 'industrial', 'hospital'] as const;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function makeLayerBuf(): ArchLayerBuffer {
  return { pos: [], norm: [], uv: [], col: [], matParams: [] };
}

function finalizeLayerBuf(buf: ArchLayerBuffer, includeMatParams = false): RawNonIndexedGeometryData | null {
  if (buf.pos.length === 0) return null;
  return {
    positions: new Float32Array(buf.pos),
    normals: new Float32Array(buf.norm),
    uvs: new Float32Array(buf.uv),
    colors: new Float32Array(buf.col),
    matParams: includeMatParams && buf.matParams.length > 0 ? new Float32Array(buf.matParams) : undefined,
  };
}

function pushTri(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  nx: number, ny: number, nz: number,
  au: number, av: number,
  bu: number, bv: number,
  cu: number, cv: number,
  r: number, g: number, b: number
): void {
  buf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  buf.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  buf.uv.push(au, av, bu, bv, cu, cv);
  buf.col.push(r, g, b, r, g, b, r, g, b);
}

function pushTriSmooth(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
  r: number, g: number, b: number
): void {
  buf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  buf.norm.push(anx, any, anz, bnx, bny, bnz, cnx, cny, cnz);
  buf.uv.push(au, av, bu, bv, cu, cv);
  buf.col.push(r, g, b, r, g, b, r, g, b);
}

function pushBox(
  buf: ArchLayerBuffer,
  cx: number,
  minY: number,
  cz: number,
  halfW: number,
  height: number,
  halfD: number,
  r: number,
  g: number,
  b: number,
  topTint = 1.04,
  sideShade = 0.88
): void {
  const x0 = cx - halfW;
  const x1 = cx + halfW;
  const z0 = cz - halfD;
  const z1 = cz + halfD;
  const y0 = minY;
  const y1 = minY + height;

  // Top (+Y)
  pushTri(buf, x0, y1, z0, x0, y1, z1, x1, y1, z1, 0, 1, 0, 0, 0, 0, 1, 1, 1, r * topTint, g * topTint, b * topTint);
  pushTri(buf, x0, y1, z0, x1, y1, z1, x1, y1, z0, 0, 1, 0, 0, 0, 1, 1, 1, 0, r * topTint, g * topTint, b * topTint);
  // North (-Z)
  pushTri(buf, x1, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, 0, 0, 1, 1, 0, 1, r * sideShade, g * sideShade, b * sideShade);
  pushTri(buf, x1, y0, z0, x0, y0, z0, x0, y1, z0, 0, 0, -1, 0, 0, 1, 0, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  // South (+Z)
  pushTri(buf, x0, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, 0, 0, 1, 1, 0, 1, r * sideShade, g * sideShade, b * sideShade);
  pushTri(buf, x0, y0, z1, x1, y0, z1, x1, y1, z1, 0, 0, 1, 0, 0, 1, 0, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  // West (-X)
  pushTri(buf, x0, y0, z0, x0, y1, z1, x0, y1, z0, -1, 0, 0, 0, 0, 1, 1, 0, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushTri(buf, x0, y0, z0, x0, y0, z1, x0, y1, z1, -1, 0, 0, 0, 0, 1, 0, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  // East (+X)
  pushTri(buf, x1, y0, z1, x1, y1, z0, x1, y1, z1, 1, 0, 0, 0, 0, 1, 1, 0, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushTri(buf, x1, y0, z1, x1, y0, z0, x1, y1, z0, 1, 0, 0, 0, 0, 1, 0, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
}

function sampleLocalTileHeightY(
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

function buildGaussianKernel1D(sigmaM: number, spacingM: number): { weights: Float32Array; radius: number } {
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

function createPaddedHeightSampler(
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

function buildSmoothedTerrainGrid(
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

  // Vertical separable pass: cols ox in [0, outSide - 1], rows oz in [0, outSide - 1]
  for (let oz = 0; oz < outSide; oz++) {
    const dstRow = oz * outSide;
    const centerPr = oz + radius;
    for (let ox = 0; ox < outSide; ox++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += tmpHoriz[(centerPr + k) * outSide + ox] * weights[k + radius];
      }
      out[dstRow + ox] = sum;
    }
  }

  return out;
}

/**
 * Builds the two tile-consistent Gaussian-smoothed raw-terrain road height fields:
 * - primary (sigma = 18 m) for arterial road classes 0-1
 * - secondary (sigma = 10 m) for road classes 2-4
 */
export function buildRoadHeightFields(
  grid: DecodedHeightGrid,
  tileSizeM: number,
  neighbors?: NeighborHeightGrids
): RoadHeightFields {
  const samplesPerSide = grid.samplesPerSide;
  const spacingM = tileSizeM / Math.max(1, samplesPerSide - 1);
  // 64 m halo margin (16 cells at 4 m spacing) covers the entire 40 m cross-border junction
  // zone + leg cuts across all 8 neighbor tiles (including diagonals) identically from either tile.
  const marginCells = Math.max(2, Math.ceil(64.0 / Math.max(0.25, spacingM)));
  const paddedSide = samplesPerSide + marginCells * 2;
  return {
    primary: buildSmoothedTerrainGrid(grid, ROAD_FIELD_SIGMA_PRIMARY_M, spacingM, marginCells, neighbors),
    secondary: buildSmoothedTerrainGrid(grid, ROAD_FIELD_SIGMA_SECONDARY_M, spacingM, marginCells, neighbors),
    samplesPerSide,
    marginCells,
    paddedSide,
    tileSizeM,
    spacingM,
  };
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
function buildBorderLockMask(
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

function roadYOffsetForClass(roadClass: number): number {
  return roadClass > MAX_VEHICULAR_ROAD_CLASS ? PEDESTRIAN_Y_OFFSET_M : ROAD_UNIFIED_Y_OFFSET_M;
}

function sampleTerrainVertexColor(gameY: number, isUrban: boolean): [number, number, number] {
  // Matches worldProps3d.ts terrain vertex color palette (urban gray-brown -> low/high Andean grass)
  const hNorm = clamp01(gameY / 700);
  const baseR = isUrban ? lerp(0.556, 0.361, 0.45) : 0.361;
  const baseG = isUrban ? lerp(0.533, 0.541, 0.45) : 0.541;
  const baseB = isUrban ? lerp(0.494, 0.278, 0.45) : 0.278;
  const r = lerp(baseR, 0.263, hNorm * 0.72);
  const g = lerp(baseG, 0.412, hNorm * 0.72);
  const b = lerp(baseB, 0.212, hNorm * 0.72);
  const ao = 0.88 + hNorm * 0.1;
  return [r * ao, g * ao, b * ao];
}

/**
 * Builds 1D source height-grid indices for a given sampling step.
 * Always includes index 0 and the exact border index (srcN - 1) so coarser rings
 * share exact edge vertices with full-resolution neighbors.
 * For srcN = 126: step 1 -> 126 samples (0..125), step 4 -> 32 samples (0, 4, ..., 120, 125).
 */
function buildTerrainSampleIndices(srcN: number, sampleStep: number): Int32Array {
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
  sampleStep: number = TERRAIN_NEAR_SAMPLE_STEP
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

      const [cr, cg, cb] = sampleTerrainVertexColor(y, hasUrbanFeatures);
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
      indices[ii++] = a;
      indices[ii++] = d;
      indices[ii++] = b;
      indices[ii++] = b;
      indices[ii++] = d;
      indices[ii++] = e;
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

  return { positions, normals, uvs, colors, indices };
}

/**
 * Builds a local-space terrain BufferGeometry payload (centered at tile center) with:
 * - Optional downsampling via `sampleStep` (1 = full resolution, 4 = 32x32 for 126x126 grids)
 *   always preserving exact border samples 0 and srcN - 1
 * - Seamless edge normals using neighboring height grids when available
 * - Optional local terrain-under-road grading when `roads` is provided so terrain never pokes through asphalt
 * - 18 m hanging skirts along all 4 sides to seal T-junctions against coarser base/neighbor terrain
 */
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

      const [cr, cg, cb] = sampleTerrainVertexColor(y, false);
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

export interface ConformedRoadProfile {
  road: RenderRoad;
  isBridge: boolean;
  /** True when promoted from a ground segment to bridge deck over a depressed trench (experimental). */
  isTrenchOverpass?: boolean;
  halfW: number;
  yOff: number;
  count: number;
  xs: Float32Array;
  zs: Float32Array;
  /** Centerline Y in game meters (already includes yOff). */
  ys: Float32Array;
  /** Mitered left/right world offsets from centerline (already scaled by halfW and miter factor). */
  lOffX: Float32Array;
  lOffZ: Float32Array;
  rOffX: Float32Array;
  rOffZ: Float32Array;
  /** Unit perpendicular direction (left side) used for sidewalk and skirt projection. */
  perpX: Float32Array;
  perpZ: Float32Array;
  /** Edge elevations matching left/right mitered edges (smoothly cross-slope clamped). */
  leftYs: Float32Array;
  rightYs: Float32Array;
  /** Cumulative arc length in meters for distortion-free asphalt/sidewalk UVs. */
  dists: Float32Array;
  /** Unit upward surface normal tilted along both longitudinal pitch and cross-slope. */
  nxs: Float32Array;
  nys: Float32Array;
  nzs: Float32Array;
}

/**
 * Builds a terrain-conformed, corner-rounded, densely resampled, mitered, and longitudinally smoothed
 * road profile for a single non-tunnel RenderRoad.
 * Endpoints remain strictly locked in XZ and Y to preserve tile borders and graph intersections.
 */
export function buildConformedRoadProfile(
  road: RenderRoad,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  isMidRing = false,
  neighbors?: NeighborHeightGrids,
  roadFields?: RoadHeightFields | null,
  terrainSlackM?: number
): ConformedRoadProfile | null {
  const pts = road.ptsDm;
  const rawCount = Math.floor(pts.length / 2);
  if (rawCount < 2) return null;

  const isBridge = Boolean(road.bridge);
  const isPedestrian = road.roadClass > MAX_VEHICULAR_ROAD_CLASS;
  const halfW = Math.max(1.5, road.widthM * 0.5);
  const yOff = roadYOffsetForClass(road.roadClass) + (!isBridge && isMidRing ? ROAD_MID_EXTRA_LIFT_M : 0);
  const stepM = isMidRing ? ROAD_MID_SUBDIV_STEP_M : ROAD_NEAR_SUBDIV_STEP_M;
  const fields =
    !isBridge && !isPedestrian ? (roadFields ?? buildRoadHeightFields(grid, tileSizeM, neighbors)) : null;

  // Step 1: deduplicate consecutive points while tracking optional bridge elevation yDm
  const cleanX: number[] = [];
  const cleanZ: number[] = [];
  const cleanBridgeY: number[] = [];
  for (let i = 0; i < rawCount; i++) {
    const x = pts[i * 2] * 0.1;
    const z = pts[i * 2 + 1] * 0.1;
    const by = isBridge && road.yDm && road.yDm[i] !== undefined ? dmToGameY(road.yDm[i]) + 0.14 : NaN;
    if (cleanX.length > 0) {
      const prevIdx = cleanX.length - 1;
      const d = Math.hypot(x - cleanX[prevIdx], z - cleanZ[prevIdx]);
      if (d < 0.08 && i < rawCount - 1) continue;
      if (d < 0.02) continue;
    }
    cleanX.push(x);
    cleanZ.push(z);
    cleanBridgeY.push(by);
  }
  if (cleanX.length < 2) return null;

  // Step 2: gentle quadratic corner filleting on interior bends (locked endpoints!)
  const smoothedX: number[] = [cleanX[0]];
  const smoothedZ: number[] = [cleanZ[0]];
  const smoothedBY: number[] = [cleanBridgeY[0]];

  for (let i = 1; i < cleanX.length - 1; i++) {
    const px = cleanX[i - 1];
    const pz = cleanZ[i - 1];
    const cx = cleanX[i];
    const cz = cleanZ[i];
    const nx = cleanX[i + 1];
    const nz = cleanZ[i + 1];

    const v0x = cx - px;
    const v0z = cz - pz;
    const v1x = nx - cx;
    const v1z = nz - cz;
    const l0 = Math.hypot(v0x, v0z);
    const l1 = Math.hypot(v1x, v1z);

    if (l0 >= 2.2 && l1 >= 2.2 && !isBridge) {
      const u0x = v0x / l0;
      const u0z = v0z / l0;
      const u1x = v1x / l1;
      const u1z = v1z / l1;
      const dot = u0x * u1x + u0z * u1z;

      if (dot < 0.985 && dot > -0.85) {
        const fillet = Math.min(ROAD_CORNER_MAX_FILLET_M, l0 * 0.32, l1 * 0.32);
        const ax = cx - u0x * fillet;
        const az = cz - u0z * fillet;
        const bx = cx + u1x * fillet;
        const bz = cz + u1z * fillet;
        const samples = dot < 0.55 ? 4 : 3;
        for (let s = 0; s <= samples; s++) {
          const t = s / samples;
          const mt = 1 - t;
          const qx = mt * mt * ax + 2 * mt * t * cx + t * t * bx;
          const qz = mt * mt * az + 2 * mt * t * cz + t * t * bz;
          if (Math.hypot(qx - smoothedX[smoothedX.length - 1], qz - smoothedZ[smoothedZ.length - 1]) > 0.08) {
            smoothedX.push(qx);
            smoothedZ.push(qz);
            smoothedBY.push(NaN);
          }
        }
        continue;
      }
    }

    smoothedX.push(cx);
    smoothedZ.push(cz);
    smoothedBY.push(cleanBridgeY[i]);
  }
  const lastClean = cleanX.length - 1;
  smoothedX.push(cleanX[lastClean]);
  smoothedZ.push(cleanZ[lastClean]);
  smoothedBY.push(cleanBridgeY[lastClean]);

  // Step 3: dense arc-length resampling so roads hug hills continuously without chord poke-through
  const resX: number[] = [smoothedX[0]];
  const resZ: number[] = [smoothedZ[0]];
  const resBY: number[] = [smoothedBY[0]];
  for (let i = 0; i < smoothedX.length - 1; i++) {
    const x0 = smoothedX[i];
    const z0 = smoothedZ[i];
    const x1 = smoothedX[i + 1];
    const z1 = smoothedZ[i + 1];
    const by0 = smoothedBY[i];
    const by1 = smoothedBY[i + 1];
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    if (segLen < 0.05) continue;
    const divs = Math.max(1, Math.min(140, Math.ceil(segLen / stepM)));
    for (let d = 1; d <= divs; d++) {
      const t = d / divs;
      resX.push(lerp(x0, x1, t));
      resZ.push(lerp(z0, z1, t));
      resBY.push(Number.isFinite(by0) && Number.isFinite(by1) ? lerp(by0, by1, t) : NaN);
    }
  }

  const count = resX.length;
  if (count < 2) return null;

  const xs = new Float32Array(count);
  const zs = new Float32Array(count);
  const dists = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    xs[i] = resX[i];
    zs[i] = resZ[i];
    if (i > 0) {
      dists[i] = dists[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    }
  }

  // Step 4: compute mitered tangent & perpendicular frames at every station
  const lOffX = new Float32Array(count);
  const lOffZ = new Float32Array(count);
  const rOffX = new Float32Array(count);
  const rOffZ = new Float32Array(count);
  const perpX = new Float32Array(count);
  const perpZ = new Float32Array(count);
  const segDirX = new Float32Array(count - 1);
  const segDirZ = new Float32Array(count - 1);

  for (let i = 0; i < count - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    const dz = zs[i + 1] - zs[i];
    const len = Math.hypot(dx, dz) || 1;
    segDirX[i] = dx / len;
    segDirZ[i] = dz / len;
  }

  const halfTileBorder = tileSizeM * 0.5 - 0.25;
  for (let i = 0; i < count; i++) {
    let n0x = 0;
    let n0z = 0;
    let n1x = 0;
    let n1z = 0;
    if (i > 0) {
      n0x = -segDirZ[i - 1];
      n0z = segDirX[i - 1];
    }
    if (i < count - 1) {
      n1x = -segDirZ[i];
      n1z = segDirX[i];
    }

    let mx = i === 0 ? n1x : i === count - 1 ? n0x : n0x + n1x;
    let mz = i === 0 ? n1z : i === count - 1 ? n0z : n0z + n1z;

    if (
      (i === 0 || i === count - 1) &&
      count >= 3 &&
      (Math.abs(xs[i]) >= halfTileBorder || Math.abs(zs[i]) >= halfTileBorder)
    ) {
      const adjLen = i === 0 ? dists[1] - dists[0] : dists[count - 1] - dists[count - 2];
      if (adjLen < 0.5) {
        if (i === 0) {
          for (let k = 2; k < count; k++) {
            const dx = xs[k] - xs[0];
            const dz = zs[k] - zs[0];
            const l = Math.hypot(dx, dz);
            if (l >= 0.5) {
              mx = -dz / l;
              mz = dx / l;
              break;
            }
          }
        } else {
          const last = count - 1;
          for (let k = last - 2; k >= 0; k--) {
            const dx = xs[last] - xs[k];
            const dz = zs[last] - zs[k];
            const l = Math.hypot(dx, dz);
            if (l >= 0.5) {
              mx = -dz / l;
              mz = dx / l;
              break;
            }
          }
        }
      }
    }

    const mLen = Math.hypot(mx, mz);
    let miterScale = 1;

    if (mLen > 1e-4) {
      mx /= mLen;
      mz /= mLen;
      if (i > 0 && i < count - 1) {
        const denom = mx * n0x + mz * n0z;
        miterScale = clamp(1 / Math.max(1 / ROAD_MITER_LIMIT, denom), 1.0, ROAD_MITER_LIMIT);
      }
    } else {
      mx = n1x || n0x || 1;
      mz = n1z || n0z || 0;
    }

    perpX[i] = mx;
    perpZ[i] = mz;
    const wScaled = halfW * miterScale;
    lOffX[i] = mx * wScaled;
    lOffZ[i] = mz * wScaled;
    rOffX[i] = -mx * wScaled;
    rOffZ[i] = -mz * wScaled;
  }

  // Step 5: sample smoothed height field (for vehicular roads 0-4) or raw terrain (pedestrian) + banking
  const ys = new Float32Array(count);
  const bankDelta = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const cx = xs[i];
    const cz = zs[i];
    if (isBridge && Number.isFinite(resBY[i])) {
      ys[i] = resBY[i];
      bankDelta[i] = 0;
      continue;
    }

    if (isBridge) {
      const hC = sampleLocalTileHeightY(grid, tileSizeM, cx, cz, neighbors);
      ys[i] = hC + yOff;
      bankDelta[i] = 0;
      continue;
    }

    if (fields) {
      const hC = sampleRoadHeightFieldY(fields, road.roadClass, cx, cz);
      const hL = sampleRoadHeightFieldY(fields, road.roadClass, cx + lOffX[i], cz + lOffZ[i]);
      const hR = sampleRoadHeightFieldY(fields, road.roadClass, cx + rOffX[i], cz + rOffZ[i]);
      const rawSlope = (hL - hR) / Math.max(2.0, halfW * 2);
      const clampedSlope = clamp(rawSlope, -ROAD_MAX_CROSS_SLOPE, ROAD_MAX_CROSS_SLOPE);
      ys[i] = hC + yOff;
      bankDelta[i] = clampedSlope * halfW;
    } else {
      // Pedestrian paths follow raw terrain closely
      const hC = sampleLocalTileHeightY(grid, tileSizeM, cx, cz, neighbors);
      const hL = sampleLocalTileHeightY(grid, tileSizeM, cx + lOffX[i], cz + lOffZ[i], neighbors);
      const hR = sampleLocalTileHeightY(grid, tileSizeM, cx + rOffX[i], cz + rOffZ[i], neighbors);
      const rawSlope = (hL - hR) / Math.max(2.0, halfW * 2);
      const clampedSlope = clamp(rawSlope, -ROAD_MAX_CROSS_SLOPE, ROAD_MAX_CROSS_SLOPE);
      ys[i] = hC + yOff;
      bankDelta[i] = clampedSlope * halfW;
    }
  }

  const leftYs = new Float32Array(count);
  const rightYs = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    leftYs[i] = ys[i] + bankDelta[i];
    rightYs[i] = ys[i] - bankDelta[i];
  }

  // Step 6: symmetric longitudinal slope-change limiter (vertical curve: <= 4% per 5 m segment)
  // Never modify the last 20 m before any tile border (height field rules there for exact tile seams).
  if (!isBridge && count >= 3 && !isPedestrian) {
    const borderLock = buildBorderLockMask(xs, zs, tileSizeM, 20.0);
    if (terrainSlackM !== undefined && terrainSlackM > 0) {
      const minYs = new Float32Array(count);
      const maxYs = new Float32Array(count);
      for (let k = 0; k < count; k++) {
        const rawY = sampleLocalTileHeightY(grid, tileSizeM, xs[k], zs[k], neighbors) + yOff;
        minYs[k] = rawY - terrainSlackM;
        maxYs[k] = rawY + terrainSlackM;
      }
      applyLongitudinalSlopeChangeLimiter(
        ys,
        leftYs,
        rightYs,
        dists,
        ROAD_MAX_SLOPE_CHANGE_5M,
        160,
        true,
        true,
        borderLock,
        minYs,
        maxYs
      );
    } else {
      applyLongitudinalSlopeChangeLimiter(ys, leftYs, rightYs, dists, ROAD_MAX_SLOPE_CHANGE_5M, 160, true, true, borderLock);
    }
  }

  // Step 7: compute true slope-aligned unit normals from longitudinal tangent x transverse edge vector
  const nxs = new Float32Array(count);
  const nys = new Float32Array(count);
  const nzs = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const i0 = i > 0 ? i - 1 : i;
    const i1 = i < count - 1 ? i + 1 : i;
    const fx = xs[i1] - xs[i0];
    const fy = ys[i1] - ys[i0];
    const fz = zs[i1] - zs[i0];
    const rx = rOffX[i] - lOffX[i];
    const ry = rightYs[i] - leftYs[i];
    const rz = rOffZ[i] - lOffZ[i];
    // Cross(forward, leftToRight) points upward (+Y) with exact pitch & bank tilt
    let nx = fy * rz - fz * ry;
    let ny = fz * rx - fx * rz;
    let nz = fx * ry - fy * rx;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-5) {
      nxs[i] = nx / len;
      nys[i] = ny / len;
      nzs[i] = nz / len;
    } else {
      nxs[i] = 0;
      nys[i] = 1;
      nzs[i] = 0;
    }
  }

  return {
    road,
    isBridge,
    halfW,
    yOff,
    count,
    xs,
    zs,
    ys,
    lOffX,
    lOffZ,
    rOffX,
    rOffZ,
    perpX,
    perpZ,
    leftYs,
    rightYs,
    dists,
    nxs,
    nys,
    nzs,
  };
}

function recomputeProfileNormals(prof: ConformedRoadProfile): void {
  const { count, xs, ys, zs, lOffX, lOffZ, rOffX, rOffZ, leftYs, rightYs, nxs, nys, nzs } = prof;
  for (let i = 0; i < count; i++) {
    const i0 = i > 0 ? i - 1 : i;
    const i1 = i < count - 1 ? i + 1 : i;
    const fx = xs[i1] - xs[i0];
    const fy = ys[i1] - ys[i0];
    const fz = zs[i1] - zs[i0];
    const rx = rOffX[i] - lOffX[i];
    const ry = rightYs[i] - leftYs[i];
    const rz = rOffZ[i] - lOffZ[i];
    let nx = fy * rz - fz * ry;
    let ny = fz * rx - fx * rz;
    let nz = fx * ry - fy * rx;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-5) {
      nxs[i] = nx / len;
      nys[i] = ny / len;
      nzs[i] = nz / len;
    } else {
      nxs[i] = 0;
      nys[i] = 1;
      nzs[i] = 0;
    }
  }
}

export function buildAllConformedRoadProfiles(
  roads: ReadonlyArray<RenderRoad>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  isMidRing: boolean,
  neighbors?: NeighborHeightGrids,
  roadFields?: RoadHeightFields | null
): ConformedRoadProfile[] {
  const fields = roadFields ?? buildRoadHeightFields(grid, tileSizeM, neighbors);
  const out: ConformedRoadProfile[] = [];
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tunnel) continue;
    const prof = buildConformedRoadProfile(r, grid, tileSizeM, isMidRing, neighbors, fields);
    if (prof) out.push(prof);
  }
  return out;
}

const JUNCTION_WELD_BLEND_M = 10.0;
const JUNCTION_MAX_STEP_M = 1.5;
const JUNCTION_MAX_LIFT_M = 1.25;

/**
 * Welds matching non-bridge road endpoints (quantized to 0.25 m cells) to a shared canonical height
 * so intersections sit flush with zero vertical step. Never lowers endpoints below the max incident height
 * (avoiding new terrain poke-through) and gently levels banking into the junction center.
 */
export function weldRoadJunctions(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  flattenBank = true
): number {
  if (profiles.length < 2) return 0;

  interface EndpointRef {
    prof: ConformedRoadProfile;
    isEnd: boolean;
  }
  const buckets = new Map<number, EndpointRef[]>();

  const keyFor = (x: number, z: number): number => {
    const qx = Math.round(x * 4) + 8192;
    const qz = Math.round(z * 4) + 8192;
    return qx * 16384 + qz;
  };

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge || prof.count < 2) continue;

    const kStart = keyFor(prof.xs[0], prof.zs[0]);
    let b0 = buckets.get(kStart);
    if (!b0) {
      b0 = [];
      buckets.set(kStart, b0);
    }
    b0.push({ prof, isEnd: false });

    const last = prof.count - 1;
    const kEnd = keyFor(prof.xs[last], prof.zs[last]);
    let b1 = buckets.get(kEnd);
    if (!b1) {
      b1 = [];
      buckets.set(kEnd, b1);
    }
    b1.push({ prof, isEnd: true });
  }

  let weldedCount = 0;
  const touched = new Set<ConformedRoadProfile>();

  buckets.forEach((refs) => {
    if (refs.length < 2) return;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < refs.length; i++) {
      const { prof, isEnd } = refs[i];
      const idx = isEnd ? prof.count - 1 : 0;
      const y = prof.ys[idx];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = maxY - minY;
    if (span < 0.002 || span > JUNCTION_MAX_STEP_M) return;

    const targetY = maxY;
    weldedCount++;

    for (let i = 0; i < refs.length; i++) {
      const { prof, isEnd } = refs[i];
      const count = prof.count;
      const last = count - 1;
      const totalLen = prof.dists[last];
      const blendLen = Math.min(JUNCTION_WELD_BLEND_M, Math.max(0.5, totalLen * 0.42));
      const endIdx = isEnd ? last : 0;
      const endY = prof.ys[endIdx];
      const lift = clamp(targetY - endY, 0, JUNCTION_MAX_LIFT_M);
      if (lift <= 0.001 && !flattenBank) continue;

      const endDist = isEnd ? totalLen : 0;
      for (let k = 0; k < count; k++) {
        const d = isEnd ? endDist - prof.dists[k] : prof.dists[k];
        if (d > blendLen) {
          if (isEnd) continue;
          break;
        }
        const w = smoothstep01(1 - d / blendLen);
        const curBank = 0.5 * (prof.leftYs[k] - prof.rightYs[k]);
        const nextY = prof.ys[k] + lift * w;
        const nextBank = flattenBank ? curBank * (1 - w) : curBank;
        prof.ys[k] = nextY;
        prof.leftYs[k] = nextY + nextBank;
        prof.rightYs[k] = nextY - nextBank;
      }
      touched.add(prof);
    }
  });

  touched.forEach((prof) => {
    recomputeProfileNormals(prof);
  });

  return weldedCount;
}

const POST_LIFT_MARGIN_M = 0.04;
const POST_LIFT_RAMP_M = 6.0;

/**
 * Post-grading exact anti-clipping verification pass against the exact rendered terrain triangles
 * (`u+v<=1` / `u+v>1` diagonal with locked ungraded borders).
 * Raises any clipped road station (and smoothsteps neighbors over 12 m) WITHOUT altering `bankDelta`,
 * guaranteeing 0.00 m poke-through while strictly preserving `ROAD_MAX_CROSS_SLOPE`.
 */
export function enforceZeroClippingPostLift(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  bindings?: ReadonlyArray<ProfileEndpointBinding>,
  legacyRawBorders = true,
  skipProfiles?: ReadonlySet<number>
): number {
  let totalLiftedStations = 0;

  for (let p = 0; p < profiles.length; p++) {
    if (skipProfiles && skipProfiles.has(p)) continue;
    const prof = profiles[p];
    if (prof.isBridge || prof.count < 2) continue;
    const bind = bindings?.[p];
    const lockStart = Boolean(bind?.startJunction && bind?.startLeg);
    const lockEnd = Boolean(bind?.endJunction && bind?.endLeg);

    const { count, xs, zs, ys, lOffX, lOffZ, rOffX, rOffZ, leftYs, rightYs, dists } = prof;
    const rawLift = new Float32Array(count);
    let maxDef = 0;

    const isPed = prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS;
    const liftMargin = isPed ? 0.06 : POST_LIFT_MARGIN_M;
    const liftTrigger = 0;

    // Sample 5 lateral points at every station
    for (let i = 0; i < count; i++) {
      const cx = xs[i];
      const cz = zs[i];
      const lx = cx + lOffX[i];
      const lz = cz + lOffZ[i];
      const rx = cx + rOffX[i];
      const rz = cz + rOffZ[i];
      const cy = ys[i];
      const ly = leftYs[i];
      const ry = rightYs[i];

      const hL = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, lx, lz, legacyRawBorders);
      const hLC = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, 0.5 * (lx + cx), 0.5 * (lz + cz), legacyRawBorders);
      const hC = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, cx, cz, legacyRawBorders);
      const hCR = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, 0.5 * (cx + rx), 0.5 * (cz + rz), legacyRawBorders);
      const hR = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, rx, rz, legacyRawBorders);

      const d0 = hL - ly;
      const d1 = hLC - 0.5 * (ly + cy);
      const d2 = hC - cy;
      const d3 = hCR - 0.5 * (cy + ry);
      const d4 = hR - ry;
      const deficit = Math.max(d0, d1, d2, d3, d4);
      if (deficit > liftTrigger) {
        const needed = deficit + POST_LIFT_MARGIN_M;
        if (needed > rawLift[i]) rawLift[i] = needed;
        if (needed > maxDef) maxDef = needed;
      }
    }

    // Also sample along each segment every <= 2 m so diagonal terrain ridges between stations cannot poke through
    for (let i = 0; i < count - 1; i++) {
      const segLen = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
      const steps = Math.max(2, Math.ceil(segLen / 2.0));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const omt = 1 - t;
        const cx = xs[i] * omt + xs[i + 1] * t;
        const cz = zs[i] * omt + zs[i + 1] * t;
        const lx = (xs[i] + lOffX[i]) * omt + (xs[i + 1] + lOffX[i + 1]) * t;
        const lz = (zs[i] + lOffZ[i]) * omt + (zs[i + 1] + lOffZ[i + 1]) * t;
        const rx = (xs[i] + rOffX[i]) * omt + (xs[i + 1] + rOffX[i + 1]) * t;
        const rz = (zs[i] + rOffZ[i]) * omt + (zs[i + 1] + rOffZ[i + 1]) * t;
        const cy = ys[i] * omt + ys[i + 1] * t;
        const ly = leftYs[i] * omt + leftYs[i + 1] * t;
        const ry = rightYs[i] * omt + rightYs[i + 1] * t;

        const hL = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, lx, lz, legacyRawBorders);
        const hLC = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, 0.5 * (lx + cx), 0.5 * (lz + cz), legacyRawBorders);
        const hC = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, cx, cz, legacyRawBorders);
        const hCR = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, 0.5 * (cx + rx), 0.5 * (cz + rz), legacyRawBorders);
        const hR = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, rx, rz, legacyRawBorders);
        const deficit = Math.max(hL - ly, hLC - 0.5 * (ly + cy), hC - cy, hCR - 0.5 * (cy + ry), hR - ry);
        if (deficit > liftTrigger) {
          const needed = deficit + liftMargin;
          if (needed > rawLift[i]) rawLift[i] = needed;
          if (needed > rawLift[i + 1]) rawLift[i + 1] = needed;
          if (needed > maxDef) maxDef = needed;
        }
      }
    }

    if (maxDef <= 0.001) continue;

    // Max-envelope smoothstep ramp so every lifted point satisfies env[i] >= rawLift[i] with smooth driving grades
    const env = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const li = rawLift[i];
      if (li <= 0) continue;
      if (li > env[i]) env[i] = li;
      const di = dists[i];
      for (let j = i - 1; j >= 0; j--) {
        const d = di - dists[j];
        if (d >= POST_LIFT_RAMP_M) break;
        const w = smoothstep01(1 - d / POST_LIFT_RAMP_M);
        const val = li * w;
        if (val > env[j]) env[j] = val;
      }
      for (let j = i + 1; j < count; j++) {
        const d = dists[j] - di;
        if (d >= POST_LIFT_RAMP_M) break;
        const w = smoothstep01(1 - d / POST_LIFT_RAMP_M);
        const val = li * w;
        if (val > env[j]) env[j] = val;
      }
    }

    // Apply pure vertical lift so `bankDelta = 0.5*(leftY - rightY)` is preserved strictly.
    // Never shift endpoints locked to a junction polygon edge OR stations within 20 m of tile border.
    const borderLimit = tileSizeM * 0.5 - 20.0;
    for (let i = 0; i < count; i++) {
      if ((i === 0 && lockStart) || (i === count - 1 && lockEnd)) continue;
      if (!isPed && (Math.abs(xs[i]) >= borderLimit || Math.abs(zs[i]) >= borderLimit)) continue;
      const lift = env[i];
      if (lift <= 0.0005) continue;
      ys[i] += lift;
      leftYs[i] += lift;
      rightYs[i] += lift;
      totalLiftedStations++;
    }
    recomputeProfileNormals(prof);
  }

  return totalLiftedStations;
}

export const RETAINING_WALL_START_M = 2.0;
export const RETAINING_WALL_END_M = 1.2;
export const RETAINING_WALL_TALUD_MAX_M = 6.0;
export const RETAINING_WALL_MAX_HEIGHT_M = 8.0;
export const RETAINING_WALL_FILL_RUN_PER_M = 1.5; // fill talud 1:1.5
export const RETAINING_WALL_CUT_RUN_PER_M = 1.0; // cut talud 1:1
export const CUT_GRADING_MAX_SLOPE = 1.0;
export const RETAINING_WALL_MIN_LENGTH_M = 8.0;
export const RETAINING_WALL_GAP_BRIDGE_M = 8.0;
export const RETAINING_WALL_SMOOTH_WINDOW_M = 6.0;
export const RETAINING_WALL_FOOT_BURY_M = 1.0;
export const RETAINING_WALL_COPING_H_M = 0.30;
export const RETAINING_WALL_COPING_HALF_W_M = 0.18;
export const RETAINING_WALL_WING_LEN_M = 3.0;
export const RETAINING_WALL_WING_ANGLE_RAD = (30 * Math.PI) / 180;
export const RETAINING_WALL_WING_TIP_H_M = 0.30;
export const RETAINING_WALL_MAX_SLOPE_PER_M = 0.25;
export const MAX_PED_GRADE_DELTA_M = 0.5;
export const WATER_PROTECT_BUFFER_M = 15.0;
const WATER_SURFACE_OFFSET_M = 0.22;
const WATER_CLEARANCE_M = 0.30;

export interface WaterProtectionData {
  /** Per-vertex minimum allowed terrain Y (-Infinity outside 15 m buffer of water polygons). */
  floorY: Float32Array;
  /** Per-vertex mask: 1 if strictly inside a water polygon (keeps exact raw terrain Y). */
  insideMask: Uint8Array;
}

/**
 * Builds water protection constraints from water polygons (`w.isPolygon === true`).
 * Never lowers terrain below `waterSurfaceY + 0.30 m` (clamped at raw height when water surface
 * conforms to raw terrain at `+0.22 m`) inside water polygons or within 15 m of them.
 */
export function buildWaterProtectionData(
  water: ReadonlyArray<TileWater> | undefined,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  spacingM: number
): WaterProtectionData | null {
  if (!water || water.length === 0) return null;
  const polys: Array<{ px: number[]; pz: number[]; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    if (!w.isPolygon || w.ptsDm.length < 6) continue;
    const n = Math.floor(w.ptsDm.length / 2);
    const px: number[] = new Array(n);
    const pz: number[] = new Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = w.ptsDm[k * 2] * 0.1;
      const z = w.ptsDm[k * 2 + 1] * 0.1;
      px[k] = x;
      pz[k] = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    polys.push({ px, pz, minX, maxX, minZ, maxZ });
  }
  if (polys.length === 0) return null;

  const srcN = rawGrid.samplesPerSide;
  const totalVerts = srcN * srcN;
  const floorY = new Float32Array(totalVerts);
  floorY.fill(-Infinity);
  const insideMask = new Uint8Array(totalVerts);
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;

  for (let pi = 0; pi < polys.length; pi++) {
    const poly = polys[pi];
    const c0 = Math.max(0, Math.floor((poly.minX - WATER_PROTECT_BUFFER_M + halfTile) * invSpacing));
    const c1 = Math.min(srcN - 1, Math.ceil((poly.maxX + WATER_PROTECT_BUFFER_M + halfTile) * invSpacing));
    const r0 = Math.max(0, Math.floor((poly.minZ - WATER_PROTECT_BUFFER_M + halfTile) * invSpacing));
    const r1 = Math.min(srcN - 1, Math.ceil((poly.maxZ + WATER_PROTECT_BUFFER_M + halfTile) * invSpacing));
    for (let rz = r0; rz <= r1; rz++) {
      const gz = -halfTile + rz * spacingM;
      const rowOff = rz * srcN;
      for (let cx = c0; cx <= c1; cx++) {
        const gx = -halfTile + cx * spacingM;
        const sd = pointToPolygonSignedDistXZ(gx, gz, poly.px, poly.pz);
        if (sd <= WATER_PROTECT_BUFFER_M) {
          const idx = rowOff + cx;
          const rawY = rawGrid.heightsY[idx];
          const minAllowed = Math.min(rawY, rawY + WATER_SURFACE_OFFSET_M + WATER_CLEARANCE_M);
          if (minAllowed > floorY[idx]) floorY[idx] = minAllowed;
          if (sd <= 0.05) insideMask[idx] = 1;
        }
      }
    }
  }
  return { floorY, insideMask };
}

/**
 * When a junction sits over a water-protected riverbank (15 m buffer around water polygons),
 * terrain grading is forbidden from lowering the bank below `rawY`. Lift `j.surfaceY` (preserving
 * the fitted plane slope) so the junction deck and its corner sidewalks clear the protected bank.
 */
function liftJunctionsOverWaterProtectedTerrain(
  junctions: ReadonlyArray<ComputedJunction>,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  spacingM: number,
  waterProtection: WaterProtectionData | null
): void {
  if (!waterProtection || junctions.length === 0) return;
  const srcN = rawGrid.samplesPerSide;
  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const { floorY } = waterProtection;
  const rawY = rawGrid.heightsY;

  const isCellProtected = (px: number, pz: number): boolean => {
    const fc = (px + halfTile) * invSpacing;
    const fr = (pz + halfTile) * invSpacing;
    const c0 = Math.max(0, Math.min(srcN - 2, Math.floor(fc)));
    const r0 = Math.max(0, Math.min(srcN - 2, Math.floor(fr)));
    return (
      Number.isFinite(floorY[r0 * srcN + c0]) ||
      Number.isFinite(floorY[r0 * srcN + c0 + 1]) ||
      Number.isFinite(floorY[(r0 + 1) * srcN + c0]) ||
      Number.isFinite(floorY[(r0 + 1) * srcN + c0 + 1])
    );
  };

  const borderSafeM = halfTile - 40.0;
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    // Keep cross-border junctions (< 40 m from border) strictly identical in both tiles
    if (Math.abs(j.centerX) >= borderSafeM || Math.abs(j.centerZ) >= borderSafeM) continue;
    let maxLift = 0;
    const checkPt = (px: number, pz: number, extraOffsetY = 0) => {
      if (Math.abs(px) > halfTile - spacingM || Math.abs(pz) > halfTile - spacingM) return;
      if (!isCellProtected(px, pz)) return;
      const ty = sampleTerrainTriangleY(rawY, rawY, srcN, tileSizeM, spacingM, px, pz);
      const jy = evalJunctionSurfaceY(j, px, pz) + extraOffsetY;
      const deficit = ty + POST_LIFT_MARGIN_M - jy;
      if (deficit > maxLift) maxLift = deficit;
    };

    // Sample triangulated junction surface on ~1 m lattice plus vertices/centroid
    const pX = j.polyX;
    const pZ = j.polyZ;
    const tris = j.triIndices;
    for (let t = 0; t + 2 < tris.length; t += 3) {
      const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
      const ax = pX[i0], az = pZ[i0];
      const bx = pX[i1], bz = pZ[i1];
      const cx = pX[i2], cz = pZ[i2];
      checkPt(ax, az);
      checkPt(bx, bz);
      checkPt(cx, cz);
      checkPt((ax + bx + cx) / 3, (az + bz + cz) / 3);
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(det) < 1e-5) continue;
      const sx0 = Math.floor(Math.min(ax, bx, cx)) + 0.5;
      const sx1 = Math.max(ax, bx, cx);
      const sz0 = Math.floor(Math.min(az, bz, cz)) + 0.5;
      const sz1 = Math.max(az, bz, cz);
      for (let pz = sz0; pz <= sz1; pz += 1.0) {
        for (let px = sx0; px <= sx1; px += 1.0) {
          const u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / det;
          const v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / det;
          if (u >= 0 && v >= 0 && u + v <= 1) checkPt(px, pz);
        }
      }
    }

    // Also include corner sidewalks (outer 2 m strip at curb height +0.16 m)
    const hasSidewalk = j.legs.some((l) => l.roadClass >= 1 && l.roadClass <= 3);
    if (hasSidewalk) {
      for (let ci = 0; ci < j.corners.length; ci++) {
        const c = j.corners[ci];
        for (let k = 0; k < c.ptsX.length; k++) {
          checkPt(c.ptsX[k] + c.outNX[k] * SIDEWALK_WIDTH_M, c.ptsZ[k] + c.outNZ[k] * SIDEWALK_WIDTH_M, 0.14);
        }
      }
    }

    if (maxLift > 0.001) {
      j.surfaceY += maxLift;
    }
  }
}

function segmentsIntersect2D(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const maxABx = ax > bx ? ax : bx;
  const minABx = ax < bx ? ax : bx;
  const maxCDx = cx > dx ? cx : dx;
  const minCDx = cx < dx ? cx : dx;
  if (maxABx < minCDx || maxCDx < minABx) return false;
  const maxABz = az > bz ? az : bz;
  const minABz = az < bz ? az : bz;
  const maxCDz = cz > dz ? cz : dz;
  const minCDz = cz < dz ? cz : dz;
  if (maxABz < minCDz || maxCDz < minABz) return false;

  const rX = bx - ax;
  const rZ = bz - az;
  const sX = dx - cx;
  const sZ = dz - cz;
  const denom = rX * sZ - rZ * sX;
  if (Math.abs(denom) < 1e-8) {
    // Collinear/near-parallel fallback: check endpoint distance
    return false;
  }
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sZ - qpz * sX) / denom;
  const u = (qpx * rZ - qpz * rX) / denom;
  return t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4;
}

interface BuildingPolyEntry {
  xs: Float32Array;
  zs: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface ObstacleRoadSegEntry {
  osmId: number;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  padSq: number;
}

export interface TaludObstacleIndex {
  /**
   * Returns true if a talud starting at `(x, z)` directed along unit `(nx, nz)` with
   * vertical difference `diff = surfaceY - rawY` collides with a building footprint or
   * another vehicular road footprint.
   * Fill (`diff > 0`) uses 1:1.5 horizontal run; cut (`diff < 0`) uses 1:1 horizontal run.
   */
  hitsObstacle(
    x: number,
    z: number,
    nx: number,
    nz: number,
    diff: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null
  ): boolean;
  /** Checks whether a single point lies inside any building footprint or other road footprint. */
  pointHitsObstacle(
    px: number,
    pz: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null
  ): boolean;
}

function pointInPolyXZ(px: number, pz: number, xs: ArrayLike<number>, zs: ArrayLike<number>): boolean {
  const n = xs.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i], zi = zs[i];
    const xj = xs[j], zj = zs[j];
    const intersects = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Builds a spatial index over tile building footprints and vehicular road footprints
 * to test whether a fill (1:1.5) or cut (1:1) talud fits without colliding.
 */
export function buildTaludObstacleIndex(
  buildings: ReadonlyArray<TileBuilding> | undefined,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number
): TaludObstacleIndex {
  const cellSize = 16.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSize));
  const bBuckets: Array<BuildingPolyEntry[] | null> = new Array(gridDim * gridDim).fill(null);
  const rBuckets: Array<ObstacleRoadSegEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  if (buildings) {
    for (let bi = 0; bi < buildings.length; bi++) {
      const dm = buildings[bi].polyDm;
      const n = Math.floor(dm.length / 2);
      if (n < 3) continue;
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        const x = dm[k * 2] * 0.1;
        const z = dm[k * 2 + 1] * 0.1;
        xs[k] = x;
        zs[k] = z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const entry: BuildingPolyEntry = { xs, zs, minX, maxX, minZ, maxZ };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let list = bBuckets[ci];
          if (!list) { list = []; bBuckets[ci] = list; }
          list.push(entry);
        }
      }
    }
  }

  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) {
      continue;
    }
    const sw = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
    const pad = p.halfW + sw;
    const padSq = pad * pad;
    const { xs, zs } = p;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = xs[k], az = zs[k];
      const bx = xs[k + 1], bz = zs[k + 1];
      const vx = bx - ax, vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const entry: ObstacleRoadSegEntry = {
        osmId: p.road.osmId,
        ax,
        az,
        vx,
        vz,
        invLenSq: 1 / lenSq,
        padSq,
      };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax < bx ? ax : bx) - pad + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax > bx ? ax : bx) + pad + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az < bz ? az : bz) - pad + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az > bz ? az : bz) + pad + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let list = rBuckets[ci];
          if (!list) { list = []; rBuckets[ci] = list; }
          list.push(entry);
        }
      }
    }
  }

  const pointHitsObstacle = (
    px: number,
    pz: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null
  ): boolean => {
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((px + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((pz + half) * invCell)));
    const ci = r * gridDim + c;
    const bs = bBuckets[ci];
    if (bs) {
      for (let i = 0; i < bs.length; i++) {
        const b = bs[i];
        if (px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ) continue;
        if (pointInPolyXZ(px, pz, b.xs, b.zs)) return true;
      }
    }
    const rs = rBuckets[ci];
    if (rs) {
      for (let i = 0; i < rs.length; i++) {
        const s = rs[i];
        if (s.osmId === ownOsmId) continue;
        if (excludeOsmIds && excludeOsmIds.includes(s.osmId)) continue;
        let t = ((px - s.ax) * s.vx + (pz - s.az) * s.vz) * s.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = px - (s.ax + s.vx * t);
        const dz = pz - (s.az + s.vz * t);
        if (dx * dx + dz * dz < s.padSq) return true;
      }
    }
    return false;
  };

  const hitsObstacle = (
    x: number,
    z: number,
    nx: number,
    nz: number,
    diff: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null
  ): boolean => {
    const absDiff = Math.abs(diff);
    if (absDiff < 0.2) return false;
    const run = diff > 0 ? absDiff * RETAINING_WALL_FILL_RUN_PER_M : absDiff * RETAINING_WALL_CUT_RUN_PER_M;
    const startD = 0.6;
    if (run <= startD) {
      return pointHitsObstacle(x + nx * run, z + nz * run, ownOsmId, excludeOsmIds);
    }
    const steps = Math.max(1, Math.ceil((run - startD) / 1.0));
    for (let s = 0; s <= steps; s++) {
      const d = startD + ((run - startD) * s) / steps;
      if (pointHitsObstacle(x + nx * d, z + nz * d, ownOsmId, excludeOsmIds)) return true;
    }
    return false;
  };

  return { hitsObstacle, pointHitsObstacle };
}

/**
 * Spatial proximity checker against emitted retaining wall polylines (including wing walls).
 */
function buildWallProximityChecker(
  wallPolylines: ReadonlyArray<RetainingWallPolyline> | undefined,
  tileSizeM: number,
  radiusM = 0.65
): ((x: number, z: number) => boolean) | null {
  if (!wallPolylines || wallPolylines.length === 0) return null;
  const cellSize = 12.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSize));
  const buckets: Array<Array<{ ax: number; az: number; vx: number; vz: number; invLenSq: number }> | null> =
    new Array(gridDim * gridDim).fill(null);
  const radSq = radiusM * radiusM;
  const cos30 = Math.cos(RETAINING_WALL_WING_ANGLE_RAD);
  const sin30 = Math.sin(RETAINING_WALL_WING_ANGLE_RAD);

  const insertSeg = (ax: number, az: number, bx: number, bz: number) => {
    const vx = bx - ax, vz = bz - az;
    const lenSq = vx * vx + vz * vz;
    if (lenSq < 1e-6) return;
    const entry = { ax, az, vx, vz, invLenSq: 1 / lenSq };
    const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax < bx ? ax : bx) - radiusM + half) * invCell)));
    const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax > bx ? ax : bx) + radiusM + half) * invCell)));
    const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az < bz ? az : bz) - radiusM + half) * invCell)));
    const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az > bz ? az : bz) + radiusM + half) * invCell)));
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridDim;
      for (let c = c0; c <= c1; c++) {
        const ci = rowOff + c;
        let b = buckets[ci];
        if (!b) { b = []; buckets[ci] = b; }
        b.push(entry);
      }
    }
  };

  for (let pi = 0; pi < wallPolylines.length; pi++) {
    const wp = wallPolylines[pi];
    const n = wp.xs.length;
    if (n < 2) continue;
    for (let i = 0; i < n - 1; i++) {
      insertSeg(wp.xs[i], wp.zs[i], wp.xs[i + 1], wp.zs[i + 1]);
    }
    if (wp.closed) {
      insertSeg(wp.xs[n - 1], wp.zs[n - 1], wp.xs[0], wp.zs[0]);
    } else {
      const x0 = wp.xs[0], z0 = wp.zs[0], x1 = wp.xs[1], z1 = wp.zs[1];
      const d0 = Math.hypot(x0 - x1, z0 - z1) || 1;
      const w0x = ((x0 - x1) / d0) * cos30 + wp.nxs[0] * sin30;
      const w0z = ((z0 - z1) / d0) * cos30 + wp.nzs[0] * sin30;
      const w0l = Math.hypot(w0x, w0z) || 1;
      insertSeg(x0 + (w0x / w0l) * RETAINING_WALL_WING_LEN_M, z0 + (w0z / w0l) * RETAINING_WALL_WING_LEN_M, x0, z0);

      const last = n - 1;
      const lx0 = wp.xs[last], lz0 = wp.zs[last], lx1 = wp.xs[last - 1], lz1 = wp.zs[last - 1];
      const d1 = Math.hypot(lx0 - lx1, lz0 - lz1) || 1;
      const w1x = ((lx0 - lx1) / d1) * cos30 + wp.nxs[last] * sin30;
      const w1z = ((lz0 - lz1) / d1) * cos30 + wp.nzs[last] * sin30;
      const w1l = Math.hypot(w1x, w1z) || 1;
      insertSeg(lx0, lz0, lx0 + (w1x / w1l) * RETAINING_WALL_WING_LEN_M, lz0 + (w1z / w1l) * RETAINING_WALL_WING_LEN_M);
    }
  }

  return (x: number, z: number): boolean => {
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((z + half) * invCell)));
    const b = buckets[r * gridDim + c];
    if (!b) return false;
    for (let i = 0; i < b.length; i++) {
      const s = b[i];
      let t = ((x - s.ax) * s.vx + (z - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = x - (s.ax + s.vx * t);
      const dz = z - (s.az + s.vz * t);
      if (dx * dx + dz * dz <= radSq) return true;
    }
    return false;
  };
}

interface RawWallChainPt {
  x: number;
  z: number;
  nx: number;
  nz: number;
  surfaceY: number;
  rawY: number;
  diff: number;
  forceWaterCut: boolean;
  roadOsmId: number;
  excludeOsmIds?: number[];
}

interface BoundaryChainPiece {
  startKey: string | null;
  endKey: string | null;
  pts: RawWallChainPt[];
}

function subdivideBoundarySegment(
  out: RawWallChainPt[],
  a: RawWallChainPt,
  b: RawWallChainPt,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null,
  maxStepM = 2.0
): void {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const steps = Math.max(1, Math.ceil(len / maxStepM));
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    if (s === steps) {
      out.push(b);
      continue;
    }
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    let nx = a.nx + (b.nx - a.nx) * t;
    let nz = a.nz + (b.nz - a.nz) * t;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const surfaceY = a.surfaceY + (b.surfaceY - a.surfaceY) * t;
    const rawY = sampleLocalTileHeightY(rawGrid, tileSizeM, x, z);
    const diff = surfaceY - rawY;
    const forceWaterCut =
      waterProtection != null &&
      diff < -0.5 &&
      isNearWaterProtection(waterProtection, rawGrid.samplesPerSide, tileSizeM, x, z);
    out.push({
      x,
      z,
      nx,
      nz,
      surfaceY,
      rawY,
      diff,
      forceWaterCut,
      roadOsmId: a.roadOsmId,
      excludeOsmIds: a.excludeOsmIds,
    });
  }
}

function isNearWaterProtection(
  wp: WaterProtectionData,
  srcN: number,
  tileSizeM: number,
  x: number,
  z: number
): boolean {
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / Math.max(1, srcN - 1);
  const c = Math.max(0, Math.min(srcN - 1, Math.round((x + half) / spacing)));
  const r = Math.max(0, Math.min(srcN - 1, Math.round((z + half) / spacing)));
  return wp.floorY[r * srcN + c] > -Infinity;
}

function makeChainPt(
  x: number,
  z: number,
  nx: number,
  nz: number,
  surfaceY: number,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null,
  roadOsmId: number,
  excludeOsmIds?: number[]
): RawWallChainPt {
  const nl = Math.hypot(nx, nz) || 1;
  const unx = nx / nl;
  const unz = nz / nl;
  const rawY = sampleLocalTileHeightY(rawGrid, tileSizeM, x, z);
  const diff = surfaceY - rawY;
  const forceWaterCut =
    waterProtection != null &&
    diff < -0.5 &&
    isNearWaterProtection(waterProtection, rawGrid.samplesPerSide, tileSizeM, x, z);
  return { x, z, nx: unx, nz: unz, surfaceY, rawY, diff, forceWaterCut, roadOsmId, excludeOsmIds };
}

function smoothPolylineTopHeights(
  xs: Float32Array,
  zs: Float32Array,
  rawTop: Float32Array,
  minTop: Float32Array | null,
  windowRadiusM: number,
  maxSlopePerM: number
): Float32Array {
  const n = xs.length;
  if (n < 2) return new Float32Array(rawTop);
  const dists = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    dists[i] = dists[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  const tmp = new Float32Array(n);
  const cur = new Float32Array(rawTop);
  // 2 passes of arc-length weighted box moving average (window = 6 m => radius = 3 m)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const di = dists[i];
      let wSum = 0;
      let ySum = 0;
      for (let j = i; j >= 0; j--) {
        const d = di - dists[j];
        if (d > windowRadiusM) break;
        const w = Math.max(0.1, 1 - d / (windowRadiusM + 0.001));
        wSum += w;
        ySum += w * cur[j];
      }
      for (let j = i + 1; j < n; j++) {
        const d = dists[j] - di;
        if (d > windowRadiusM) break;
        const w = Math.max(0.1, 1 - d / (windowRadiusM + 0.001));
        wSum += w;
        ySum += w * cur[j];
      }
      tmp[i] = wSum > 0 ? ySum / wSum : cur[i];
    }
    cur.set(tmp);
  }
  if (minTop) {
    for (let i = 0; i < n; i++) {
      if (cur[i] < minTop[i]) cur[i] = minTop[i];
    }
  }
  // Strict forward/backward slope clamp so height change per 1 m is guaranteed < 0.30 m
  for (let i = 1; i < n; i++) {
    const maxStep = Math.max(0.01, (dists[i] - dists[i - 1]) * maxSlopePerM);
    if (cur[i] > cur[i - 1] + maxStep) cur[i] = cur[i - 1] + maxStep;
    else if (cur[i] < cur[i - 1] - maxStep) cur[i] = cur[i - 1] - maxStep;
  }
  for (let i = n - 2; i >= 0; i--) {
    const maxStep = Math.max(0.01, (dists[i + 1] - dists[i]) * maxSlopePerM);
    if (cur[i] > cur[i + 1] + maxStep) cur[i] = cur[i + 1] + maxStep;
    else if (cur[i] < cur[i + 1] - maxStep) cur[i] = cur[i + 1] - maxStep;
  }
  return cur;
}

/**
 * Extracts continuous retaining wall polylines ONLY along outer edges of vehicular roads
 * (`roadClass 0..4`, never `roadClass 5`) and junction corner curves (never `polyEdgeIsLeg`).
 * Chains connected street sides and junction corners, applies 2.5 m / 1.5 m hysteresis,
 * bridges short < 8 m same-kind gaps on the same chain, discards runs < 8 m, smooths top heights
 * with a 6 m arc-length moving average (< 0.30 m / m slope), and computes smooth normals.
 */
export function extractRetainingWallPolylines(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  bindings: ReadonlyArray<ProfileEndpointBinding> | undefined,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null = null,
  obstacleIndex: TaludObstacleIndex | null = null,
  corridorInfo: CorridorAnalysisResult | null = null,
  smoothSidewalkTransitions = false
): RetainingWallPolyline[] {
  const pieces: BoundaryChainPiece[] = [];
  const halfTile = tileSizeM * 0.5;

  // 1) Vehicular road outer edges (classes 0..4 ONLY; never pedestrian class 5)
  //    Skip interior edges of parallel carriageway corridors (no walls between corridor decks).
  for (let p = 0; p < profiles.length; p++) {
    const prof = profiles[p];
    if (
      prof.isBridge ||
      prof.road.tunnel ||
      prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS ||
      prof.count < 2
    ) {
      continue;
    }
    const bind = bindings?.[p];
    const hasSidewalk = prof.road.roadClass >= 1 && prof.road.roadClass <= 3;
    const outPad = hasSidewalk ? SIDEWALK_WIDTH_M : 0;
    const bridgeWMulFn = hasSidewalk
      ? buildBridgeApproachSidewalkWidthMulFn(
          p,
          profiles,
          smoothSidewalkTransitions,
          BRIDGE_SIDEWALK_WIDTH_M,
          BRIDGE_PARAPET_THICKNESS_M,
          SIDEWALK_WIDTH_M
        )
      : null;
    const curbLift = hasSidewalk ? SIDEWALK_CURB_HEIGHT_M : 0;
    const leftInt = corridorInfo?.leftInterior[p] ?? null;
    const rightInt = corridorInfo?.rightInterior[p] ?? null;

    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? 1 : -1;
      const intMask = side === 0 ? leftInt : rightInt;
      const startLegIdx =
        bind?.startJunction && bind?.startLeg
          ? bind.startJunction.legs.indexOf(bind.startLeg)
          : -1;
      const endLegIdx =
        bind?.endJunction && bind?.endLeg
          ? bind.endJunction.legs.indexOf(bind.endLeg)
          : -1;
      const startKey =
        bind?.startJunction && startLegIdx >= 0
          ? `${bind.startJunction.id}:${startLegIdx}:${side === 0 ? 'R' : 'L'}`
          : null;
      const endKey =
        bind?.endJunction && endLegIdx >= 0
          ? `${bind.endJunction.id}:${endLegIdx}:${side === 0 ? 'L' : 'R'}`
          : null;

      // Split road edge into contiguous exterior runs (never emitting walls along interior corridor edges)
      let pts: RawWallChainPt[] = [];
      let prevPt: RawWallChainPt | null = null;
      let runStartedAtZero = true;
      for (let k = 0; k < prof.count; k++) {
        if (intMask && intMask[k]) {
          if (pts.length >= 2) {
            pieces.push({ startKey: runStartedAtZero ? startKey : null, endKey: null, pts });
          }
          pts = [];
          prevPt = null;
          runStartedAtZero = false;
          continue;
        }
        const px = prof.perpX[k] * sign;
        const pz = prof.perpZ[k] * sign;
        const offX = side === 0 ? prof.lOffX[k] : prof.rOffX[k];
        const offZ = side === 0 ? prof.lOffZ[k] : prof.rOffZ[k];
        const effOutPad = bridgeWMulFn ? outPad * bridgeWMulFn(prof.dists[k]) : outPad;
        const x = prof.xs[k] + offX + px * effOutPad;
        const z = prof.zs[k] + offZ + pz * effOutPad;
        const sY = (side === 0 ? prof.leftYs[k] : prof.rightYs[k]) + curbLift;
        const curPt = makeChainPt(x, z, px, pz, sY, rawGrid, tileSizeM, waterProtection, prof.road.osmId);
        if (!prevPt) {
          pts.push(curPt);
        } else {
          subdivideBoundarySegment(pts, prevPt, curPt, rawGrid, tileSizeM, waterProtection, 2.0);
        }
        prevPt = curPt;
      }
      if (pts.length >= 2) {
        pieces.push({ startKey: runStartedAtZero ? startKey : null, endKey, pts });
      }
    }
  }

  // 2) Junction corner curves (NEVER leg mouths `polyEdgeIsLeg`)
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (!j.ownedByTile || j.usedConvexHull) continue;
    for (let ci = 0; ci < j.corners.length; ci++) {
      const c = j.corners[ci];
      const pCount = c.ptsX.length;
      if (pCount < 2) continue;
      const legA = j.legs[c.legIndexA];
      const legB = j.legs[c.legIndexB];
      const clsA = legA?.roadClass ?? 99;
      const clsB = legB?.roadClass ?? 99;
      const hasSidewalk = (clsA >= 1 && clsA <= 3) || (clsB >= 1 && clsB <= 3);
      const outPad = hasSidewalk ? SIDEWALK_WIDTH_M : 0;
      const curbLift = hasSidewalk ? SIDEWALK_CURB_HEIGHT_M : 0;

      // Avoid inverted parallel offsets on tight convex corners
      let usePad = outPad;
      if (usePad > 0) {
        for (let s = 0; s < pCount - 1; s++) {
          const ix0 = c.ptsX[s], iz0 = c.ptsZ[s];
          const ix1 = c.ptsX[s + 1], iz1 = c.ptsZ[s + 1];
          const ox0 = ix0 + c.outNX[s] * usePad;
          const oz0 = iz0 + c.outNZ[s] * usePad;
          const ox1 = ix1 + c.outNX[s + 1] * usePad;
          const oz1 = iz1 + c.outNZ[s + 1] * usePad;
          if (!isValidSidewalkQuadXZ(ix0, iz0, ox0, oz0, ox1, oz1, ix1, iz1)) {
            usePad = 0;
            break;
          }
        }
      }

      const startKey = usePad === outPad ? `${j.id}:${c.legIndexA}:R` : null;
      const endKey = usePad === outPad ? `${j.id}:${c.legIndexB}:L` : null;
      const pts: RawWallChainPt[] = [];
      let prevPt: RawWallChainPt | null = null;
      for (let s = 0; s < pCount; s++) {
        const nx = c.outNX[s];
        const nz = c.outNZ[s];
        const x = c.ptsX[s] + nx * usePad;
        const z = c.ptsZ[s] + nz * usePad;
        const sY = evalJunctionSurfaceY(j, x, z) + curbLift;
        const excl: number[] = [];
        if (bindings) {
          for (let bi = 0; bi < bindings.length; bi++) {
            const b = bindings[bi];
            if (b.startJunction === j || b.endJunction === j) {
              const osm = profiles[bi]?.road.osmId;
              if (osm !== undefined && !excl.includes(osm)) excl.push(osm);
            }
          }
        }
        const curPt = makeChainPt(x, z, nx, nz, sY, rawGrid, tileSizeM, waterProtection, -1, excl);
        if (!prevPt) {
          pts.push(curPt);
        } else {
          subdivideBoundarySegment(pts, prevPt, curPt, rawGrid, tileSizeM, waterProtection, 2.0);
        }
        prevPt = curPt;
      }
      if (pts.length >= 2) {
        pieces.push({ startKey, endKey, pts });
      }
    }
  }

  if (pieces.length === 0) return [];

  // Chain connected pieces (undirected endpoint matching on junction leg corners)
  const adjacency = new Map<string, number[]>();
  const addAdj = (k: string | null, pi: number) => {
    if (!k) return;
    let list = adjacency.get(k);
    if (!list) {
      list = [];
      adjacency.set(k, list);
    }
    list.push(pi);
  };
  for (let i = 0; i < pieces.length; i++) {
    addAdj(pieces[i].startKey, i);
    addAdj(pieces[i].endKey, i);
  }

  const used = new Uint8Array(pieces.length);
  const chains: Array<{ pts: RawWallChainPt[]; closed: boolean }> = [];

  const appendPiece = (dst: RawWallChainPt[], src: RawWallChainPt[], reverse: boolean) => {
    if (!reverse) {
      for (let k = dst.length > 0 ? 1 : 0; k < src.length; k++) dst.push(src[k]);
    } else {
      const startIdx = dst.length > 0 ? src.length - 2 : src.length - 1;
      for (let k = startIdx; k >= 0; k--) dst.push(src[k]);
    }
  };

  const traceFrom = (startPieceIdx: number, startReverse: boolean) => {
    const chainPts: RawWallChainPt[] = [];
    let curIdx = startPieceIdx;
    let rev = startReverse;
    const firstKey = rev ? pieces[curIdx].endKey : pieces[curIdx].startKey;
    let closed = false;
    while (curIdx !== -1 && !used[curIdx]) {
      used[curIdx] = 1;
      appendPiece(chainPts, pieces[curIdx].pts, rev);
      const exitKey = rev ? pieces[curIdx].startKey : pieces[curIdx].endKey;
      if (!exitKey) break;
      if (firstKey && exitKey === firstKey && chainPts.length > 3) {
        closed = true;
        break;
      }
      const nextList = adjacency.get(exitKey);
      let nextIdx = -1;
      let nextRev = false;
      if (nextList) {
        const lastPt = chainPts[chainPts.length - 1];
        for (let ni = 0; ni < nextList.length; ni++) {
          const cand = nextList[ni];
          if (used[cand]) continue;
          const candRev = pieces[cand].endKey === exitKey;
          const candEntry = candRev
            ? pieces[cand].pts[pieces[cand].pts.length - 1]
            : pieces[cand].pts[0];
          const gap = Math.hypot(lastPt.x - candEntry.x, lastPt.z - candEntry.z);
          if (gap > 0.6) continue;
          nextIdx = cand;
          nextRev = candRev;
          break;
        }
      }
      curIdx = nextIdx;
      rev = nextRev;
    }
    if (chainPts.length >= 2) {
      chains.push({ pts: chainPts, closed });
    }
  };

  // First pass: start from open endpoints (degree 1 or null key)
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const p = pieces[i];
    const degStart = p.startKey ? (adjacency.get(p.startKey)?.length ?? 0) : 0;
    const degEnd = p.endKey ? (adjacency.get(p.endKey)?.length ?? 0) : 0;
    if (degStart <= 1) {
      traceFrom(i, false);
    } else if (degEnd <= 1) {
      traceFrom(i, true);
    }
  }
  // Second pass: closed loops
  for (let i = 0; i < pieces.length; i++) {
    if (!used[i]) traceFrom(i, false);
  }

  const out: RetainingWallPolyline[] = [];

  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    const pts = chain.pts;
    const n = pts.length;
    if (n < 2) continue;
    const arc = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      arc[i] = arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    }

    // Hysteresis extraction along the chain
    interface WallRun { start: number; end: number; kind: 'cut' | 'fill' }
    const runs: WallRun[] = [];
    let activeKind: 'cut' | 'fill' | null = null;
    let runStart = -1;

    for (let i = 0; i < n; i++) {
      const pt = pts[i];
      // Stay slightly inside tile bounds so locked border edges aren't altered by border walls
      const onOuterMargin =
        Math.abs(pt.x) > halfTile - 0.5 || Math.abs(pt.z) > halfTile - 0.5;
      const absDiff = Math.abs(pt.diff);
      const exceedsTalud = absDiff > RETAINING_WALL_TALUD_MAX_M;
      let hitObs = false;
      if (!onOuterMargin && !exceedsTalud && obstacleIndex && absDiff >= RETAINING_WALL_END_M) {
        hitObs = obstacleIndex.hitsObstacle(pt.x, pt.z, pt.nx, pt.nz, pt.diff, pt.roadOsmId, pt.excludeOsmIds);
      }
      const wantCutStart =
        !onOuterMargin &&
        (pt.diff < -RETAINING_WALL_TALUD_MAX_M ||
          pt.forceWaterCut ||
          (pt.diff <= -RETAINING_WALL_START_M && hitObs));
      const wantFillStart =
        !onOuterMargin &&
        (pt.diff > RETAINING_WALL_TALUD_MAX_M ||
          (pt.diff >= RETAINING_WALL_START_M && hitObs));
      const stayCut =
        !onOuterMargin &&
        (pt.diff < -RETAINING_WALL_TALUD_MAX_M ||
          pt.forceWaterCut ||
          (pt.diff <= -RETAINING_WALL_END_M && (obstacleIndex ? hitObs : true)));
      const stayFill =
        !onOuterMargin &&
        (pt.diff > RETAINING_WALL_TALUD_MAX_M ||
          (pt.diff >= RETAINING_WALL_END_M && (obstacleIndex ? hitObs : true)));

      if (activeKind === null) {
        if (wantCutStart) {
          activeKind = 'cut';
          runStart = i;
        } else if (wantFillStart) {
          activeKind = 'fill';
          runStart = i;
        }
      } else if (activeKind === 'cut') {
        if (wantFillStart) {
          runs.push({ start: runStart, end: i, kind: 'cut' });
          activeKind = 'fill';
          runStart = i;
        } else if (!stayCut) {
          runs.push({ start: runStart, end: i, kind: 'cut' });
          activeKind = null;
          runStart = -1;
        }
      } else {
        if (wantCutStart) {
          runs.push({ start: runStart, end: i, kind: 'fill' });
          activeKind = 'cut';
          runStart = i;
        } else if (!stayFill) {
          runs.push({ start: runStart, end: i, kind: 'fill' });
          activeKind = null;
          runStart = -1;
        }
      }
    }
    if (activeKind !== null && runStart >= 0) {
      runs.push({ start: runStart, end: n - 1, kind: activeKind });
    }
    if (runs.length === 0) continue;

    // Bridge short gaps (< 8 m) only when every gap point actually needs a wall (or no obstacleIndex).
    const canBridgeGap = (aIdx: number, bIdx: number): boolean => {
      if (!obstacleIndex) return true;
      for (let g = aIdx + 1; g < bIdx; g++) {
        const gp = pts[g];
        if (gp.forceWaterCut || Math.abs(gp.diff) > RETAINING_WALL_TALUD_MAX_M) continue;
        if (!obstacleIndex.hitsObstacle(gp.x, gp.z, gp.nx, gp.nz, gp.diff, gp.roadOsmId, gp.excludeOsmIds)) {
          return false;
        }
      }
      return true;
    };
    const merged: WallRun[] = [runs[0]];
    for (let ri = 1; ri < runs.length; ri++) {
      const prev = merged[merged.length - 1];
      const cur = runs[ri];
      const gapLen = arc[cur.start] - arc[prev.end];
      if (prev.kind === cur.kind && gapLen < RETAINING_WALL_GAP_BRIDGE_M && canBridgeGap(prev.end, cur.start)) {
        prev.end = cur.end;
      } else {
        merged.push(cur);
      }
    }

    // Wrap-around merge for closed loops
    let fullClosedLoop = false;
    if (chain.closed && merged.length >= 2) {
      const first = merged[0];
      const last = merged[merged.length - 1];
      const wrapGap = arc[first.start] + (arc[n - 1] - arc[last.end]);
      if (first.kind === last.kind && wrapGap < RETAINING_WALL_GAP_BRIDGE_M) {
        if (merged.length === 2 && last.start <= first.end) {
          fullClosedLoop = true;
        } else {
          // Rotate chain points so merged run is contiguous
          const rotPts: RawWallChainPt[] = [];
          for (let i = last.start; i < n; i++) rotPts.push(pts[i]);
          for (let i = 0; i <= first.end; i++) rotPts.push(pts[i]);
          merged.pop();
          merged[0] = { start: 0, end: rotPts.length - 1, kind: first.kind };
          // Handle rotated run inline
          const built = finalizeWallPolyline(
            rotPts,
            first.kind,
            false,
            rawGrid,
            tileSizeM
          );
          if (built) out.push(built);
          merged.shift();
        }
      }
    } else if (chain.closed && merged.length === 1 && merged[0].start === 0 && merged[0].end === n - 1) {
      fullClosedLoop = true;
    }

    for (let ri = 0; ri < merged.length; ri++) {
      const r = merged[ri];
      const subLen = arc[r.end] - arc[r.start];
      if (subLen < RETAINING_WALL_MIN_LENGTH_M) continue;
      const subPts = pts.slice(r.start, r.end + 1);
      const isClosed = fullClosedLoop && merged.length === 1;
      const built = finalizeWallPolyline(subPts, r.kind, isClosed, rawGrid, tileSizeM);
      if (built) out.push(built);
    }
  }

  return out;
}

function finalizeWallPolyline(
  rawPts: ReadonlyArray<RawWallChainPt>,
  kind: 'cut' | 'fill',
  closed: boolean,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number
): RetainingWallPolyline | null {
  // Deduplicate points closer than 0.05 m
  const pts: RawWallChainPt[] = [];
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(p.x - prev.x, p.z - prev.z) < 0.05) continue;
    }
    pts.push(p);
  }
  const n = pts.length;
  if (n < 2) return null;

  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const rawTop = new Float32Array(n);
  const minTop = kind === 'cut' ? new Float32Array(n) : null;
  const yBots = new Float32Array(n);
  const osmSet = new Set<number>();

  let totalLen = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    xs[i] = p.x;
    zs[i] = p.z;
    if (i > 0) totalLen += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
    if (p.roadOsmId >= 0) osmSet.add(p.roadOsmId);

    const rawOut1 = sampleLocalTileHeightY(rawGrid, tileSizeM, p.x + p.nx * 1.5, p.z + p.nz * 1.5);
    const rawOut3 = sampleLocalTileHeightY(rawGrid, tileSizeM, p.x + p.nx * 3.5, p.z + p.nz * 3.5);
    if (kind === 'cut') {
      const behind = Math.max(p.rawY, rawOut1, rawOut3);
      rawTop[i] = Math.max(p.surfaceY + 0.35, behind + 0.25);
      minTop![i] = p.surfaceY + 0.25;
      yBots[i] = Math.min(p.surfaceY, p.rawY) - RETAINING_WALL_FOOT_BURY_M;
    } else {
      rawTop[i] = p.surfaceY;
      const foot = Math.min(p.rawY, rawOut1, rawOut3);
      yBots[i] = foot - RETAINING_WALL_FOOT_BURY_M;
    }
  }
  if (totalLen < RETAINING_WALL_MIN_LENGTH_M) return null;

  let yTops: Float32Array;
  if (kind === 'fill') {
    // Fill wall top matches the exact outer sidewalk/road edge (< 2 cm error).
    yTops = new Float32Array(rawTop);
  } else {
    yTops = smoothPolylineTopHeights(
      xs,
      zs,
      rawTop,
      minTop,
      RETAINING_WALL_SMOOTH_WINDOW_M * 0.5,
      RETAINING_WALL_MAX_SLOPE_PER_M
    );
  }
  // Guarantee yBot is strictly below yTop - 0.3
  for (let i = 0; i < n; i++) {
    if (yBots[i] > yTops[i] - 0.3) yBots[i] = yTops[i] - 0.3;
  }

  // Smooth outward unit normals along the polyline (averaging adjacent segment normals)
  const segNx = new Float32Array(n - 1);
  const segNz = new Float32Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    const dz = zs[i + 1] - zs[i];
    const len = Math.hypot(dx, dz) || 1;
    let nx = dz / len;
    let nz = -dx / len;
    const refNx = 0.5 * (pts[i].nx + pts[i + 1].nx);
    const refNz = 0.5 * (pts[i].nz + pts[i + 1].nz);
    if (nx * refNx + nz * refNz < 0) {
      nx = -nx;
      nz = -nz;
    }
    segNx[i] = nx;
    segNz[i] = nz;
  }
  const nxs = new Float32Array(n);
  const nzs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sx = 0;
    let sz = 0;
    if (i > 0) {
      sx += segNx[i - 1];
      sz += segNz[i - 1];
    }
    if (i < n - 1) {
      sx += segNx[i];
      sz += segNz[i];
    }
    const nl = Math.hypot(sx, sz) || 1;
    nxs[i] = sx / nl;
    nzs[i] = sz / nl;
  }

  return {
    kind,
    closed,
    xs,
    zs,
    nxs,
    nzs,
    yTops,
    yBots,
    lengthM: totalLen,
    sourceRoadOsmIds: Array.from(osmSet),
  };
}

/**
 * Pulls road profile elevations smoothly closer to raw terrain wherever a retaining wall
 * would otherwise exceed `RETAINING_WALL_MAX_HEIGHT_M` (8 m), keeping tile-border and
 * junction endpoints fixed.
 */
function clampProfilesForMaxWallHeight(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null,
  obstacleIndex: TaludObstacleIndex | null,
  junctions: ReadonlyArray<ComputedJunction>,
  corridorInfo: CorridorAnalysisResult | null = null,
  protectedProfiles: ReadonlySet<number> | null = null,
  smoothTransitions = false
): RetainingWallPolyline[] {
  const halfTile = tileSizeM * 0.5;
  const maxIter = 8;
  let walls = extractRetainingWallPolylines(
    profiles,
    junctions,
    bindings,
    rawGrid,
    tileSizeM,
    waterProtection,
    obstacleIndex,
    corridorInfo,
    smoothTransitions
  );

  const roadClassByOsm = new Map<number, number>();
  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    const prev = roadClassByOsm.get(p.road.osmId);
    if (prev === undefined || p.road.roadClass < prev) {
      roadClassByOsm.set(p.road.osmId, p.road.roadClass);
    }
  }
  const wallTargetHeight = (wp: RetainingWallPolyline): number => {
    if (!smoothTransitions) return RETAINING_WALL_MAX_HEIGHT_M;
    let minCls = 99;
    for (let oi = 0; oi < wp.sourceRoadOsmIds.length; oi++) {
      const cls = roadClassByOsm.get(wp.sourceRoadOsmIds[oi]);
      if (cls !== undefined && cls < minCls) minCls = cls;
    }
    return minCls <= 1 ? RETAINING_WALL_MAX_HEIGHT_M : RETAINING_WALL_EXP_TARGET_HEIGHT_M;
  };
  for (let iter = 0; iter < maxIter; iter++) {
    let worstExcess = 0;
    const roadHotspots = new Map<number, Array<{ x: number; z: number; weight: number; ex: number; kind: 'cut' | 'fill' }>>();

    for (let wi = 0; wi < walls.length; wi++) {
      const wp = walls[wi];
      const targetMaxWallH = wallTargetHeight(wp);
      for (let i = 0; i < wp.xs.length; i++) {
        const h = wp.yTops[i] - wp.yBots[i];
        if (h <= targetMaxWallH) continue;
        const ex = h - targetMaxWallH;
        if (ex > worstExcess) worstExcess = ex;
        const wx = wp.xs[i];
        const wz = wp.zs[i];
        // Blend strength grows with excess so local sigma shrinks smoothly toward raw terrain
        const weight = clamp01(0.45 + ex * 0.25);
        for (let oi = 0; oi < wp.sourceRoadOsmIds.length; oi++) {
          const osm = wp.sourceRoadOsmIds[oi];
          let arr = roadHotspots.get(osm);
          if (!arr) { arr = []; roadHotspots.set(osm, arr); }
          arr.push({ x: wx, z: wz, weight, ex, kind: wp.kind });
        }
      }
    }

    if (worstExcess <= 0.01) break;

    let changed = false;
    // Also relax interior owned junctions toward raw terrain when an attached wall exceeds target height.
    // Never touch junctions within 40 m of a tile border (exact cross-border symmetry) or
    // junctions attached to any bridge or protected bridge-access ramp profile.
    const protectedJunctions = new Set<ComputedJunction>();
    const skipForTransitions = new Set<number>();
    for (let pi = 0; pi < profiles.length; pi++) {
      const isProt = profiles[pi].isBridge || Boolean(protectedProfiles && protectedProfiles.has(pi));
      if (!isProt) continue;
      skipForTransitions.add(pi);
      const b = bindings[pi];
      if (b?.startJunction) protectedJunctions.add(b.startJunction);
      if (b?.endJunction) protectedJunctions.add(b.endJunction);
    }
    const borderSafeM = halfTile - 40.0;
    let junctionChanged = false;
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (!j.ownedByTile) continue;
      if (protectedJunctions.has(j)) continue;
      if (Math.abs(j.centerX) >= borderSafeM || Math.abs(j.centerZ) >= borderSafeM) continue;
      const rawJ = sampleLocalTileHeightY(rawGrid, tileSizeM, j.centerX, j.centerZ) + ROAD_UNIFIED_Y_OFFSET_M;
      const jDiff = rawJ - j.surfaceY;
      if (Math.abs(jDiff) < 0.25) continue;
      let jWorstEx = 0;
      let jCutEx = 0;
      let jFillEx = 0;
      for (let wi = 0; wi < walls.length; wi++) {
        const wp = walls[wi];
        const targetMaxWallH = wallTargetHeight(wp);
        for (let i = 0; i < wp.xs.length; i++) {
          const h = wp.yTops[i] - wp.yBots[i];
          if (h <= targetMaxWallH) continue;
          const d = Math.hypot(wp.xs[i] - j.centerX, wp.zs[i] - j.centerZ);
          if (d <= 22.0) {
            const ex = h - targetMaxWallH;
            if (ex > jWorstEx) jWorstEx = ex;
            if (wp.kind === 'cut' && ex > jCutEx) jCutEx = ex;
            if (wp.kind === 'fill' && ex > jFillEx) jFillEx = ex;
          }
        }
      }
      if (jWorstEx > 0.05) {
        const alpha = clamp01(0.45 + jWorstEx * 0.2);
        let step = jDiff * alpha;
        if (smoothTransitions) {
          // Minimax cap: never push a junction deeper than needed to lower the worst nearby wall,
          // and never overshoot past the balance point between opposing cut and fill walls.
          if (step < 0) {
            const maxDown = jCutEx > 0 ? Math.max(0, 0.5 * (jFillEx - jCutEx)) : jFillEx;
            if (-step > maxDown) step = -maxDown;
          } else if (step > 0) {
            const maxUp = jFillEx > 0 ? Math.max(0, 0.5 * (jCutEx - jFillEx)) : jCutEx;
            if (step > maxUp) step = maxUp;
          }
          if (Math.abs(step) <= 0.05) continue;
        }
        j.surfaceY += step;
        junctionChanged = true;
        changed = true;
      }
    }
    if (junctionChanged) {
      applyJunctionTransitionsToProfiles(
        profiles as ConformedRoadProfile[],
        bindings,
        (p) => recomputeProfileNormals(p as ConformedRoadProfile),
        undefined,
        tileSizeM,
        skipForTransitions,
        smoothTransitions
      );
    }

    const borderRoadLimit = halfTile - 20.0;
    for (let pi = 0; pi < profiles.length; pi++) {
      const prof = profiles[pi];
      if (prof.isBridge || prof.road.tunnel || prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      if (protectedProfiles && protectedProfiles.has(pi)) continue;
      const pts = roadHotspots.get(prof.road.osmId);
      if (!pts || pts.length === 0) continue;
      const bind = bindings[pi];
      const lockStart = Boolean(bind?.startJunction) || Math.abs(prof.xs[0]) >= halfTile - 1.5 || Math.abs(prof.zs[0]) >= halfTile - 1.5;
      const last = prof.count - 1;
      const lockEnd = Boolean(bind?.endJunction) || Math.abs(prof.xs[last]) >= halfTile - 1.5 || Math.abs(prof.zs[last]) >= halfTile - 1.5;

      const delta = new Float32Array(prof.count);
      const radiusM = 28.0;
      const invTwoR2 = 1 / (2 * 12.0 * 12.0);
      for (let k = 0; k < prof.count; k++) {
        if ((k === 0 && lockStart) || (k === last && lockEnd)) continue;
        const px = prof.xs[k];
        const pz = prof.zs[k];
        if (Math.abs(px) >= borderRoadLimit || Math.abs(pz) >= borderRoadLimit) continue;
        let bestAlpha = 0;
        let bestCutEx = 0;
        let bestFillEx = 0;
        for (let m = 0; m < pts.length; m++) {
          const pt = pts[m];
          const d2 = (px - pt.x) * (px - pt.x) + (pz - pt.z) * (pz - pt.z);
          if (d2 > radiusM * radiusM) continue;
          const falloff = Math.exp(-d2 * invTwoR2);
          const a = pt.weight * falloff;
          if (a > bestAlpha) bestAlpha = a;
          const effEx = pt.ex * falloff;
          if (pt.kind === 'cut' && effEx > bestCutEx) bestCutEx = effEx;
          if (pt.kind === 'fill' && effEx > bestFillEx) bestFillEx = effEx;
        }
        if (smoothTransitions && bestAlpha > 0) {
          const borderDist = halfTile - Math.max(Math.abs(px), Math.abs(pz));
          const uB = clamp01((borderDist - 20.0) / 20.0);
          bestAlpha *= uB * uB * (3 - 2 * uB);
        }
        if (bestAlpha > 0.02) {
          const rawTargetY = sampleLocalTileHeightY(rawGrid, tileSizeM, px, pz) + prof.yOff;
          const diff = rawTargetY - prof.ys[k];
          if (Math.abs(diff) > 0.05) {
            let step = diff * bestAlpha;
            if (smoothTransitions) {
              if (step < 0) {
                const maxDown = bestCutEx > 0 ? Math.max(0, 0.5 * (bestFillEx - bestCutEx)) : bestFillEx;
                if (-step > maxDown) step = -maxDown;
              } else if (step > 0) {
                const maxUp = bestFillEx > 0 ? Math.max(0, 0.5 * (bestCutEx - bestFillEx)) : bestCutEx;
                if (step > maxUp) step = maxUp;
              }
              if (Math.abs(step) <= 0.05) continue;
            }
            delta[k] = step;
          }
        }
      }
      let profChanged = false;
      for (let k = 0; k < prof.count; k++) {
        if (delta[k] === 0) continue;
        prof.ys[k] += delta[k];
        prof.leftYs[k] += delta[k];
        prof.rightYs[k] += delta[k];
        profChanged = true;
      }
      if (profChanged) {
        // Symmetric longitudinal smoothing preserving the 20 m border lock
        const bLock = buildBorderLockMask(prof.xs, prof.zs, tileSizeM, 20.0);
        if (smoothTransitions) {
          const minYs = new Float32Array(prof.count);
          const maxYs = new Float32Array(prof.count);
          const totalLen = prof.dists[last];
          const raw0 = sampleLocalTileHeightY(rawGrid, tileSizeM, prof.xs[0], prof.zs[0]) + prof.yOff;
          const rawN = sampleLocalTileHeightY(rawGrid, tileSizeM, prof.xs[last], prof.zs[last]) + prof.yOff;
          const startSlack = lockStart ? Math.max(3.5, Math.abs(prof.ys[0] - raw0)) : 3.5;
          const endSlack = lockEnd ? Math.max(3.5, Math.abs(prof.ys[last] - rawN)) : 3.5;
          for (let k = 0; k < prof.count; k++) {
            const rawY = sampleLocalTileHeightY(rawGrid, tileSizeM, prof.xs[k], prof.zs[k]) + prof.yOff;
            const y = prof.ys[k];
            const d0 = prof.dists[k];
            const d1 = totalLen - d0;
            const s0 = d0 < 20 ? 3.5 + (startSlack - 3.5) * (1 - d0 / 20) : 3.5;
            const s1 = d1 < 20 ? 3.5 + (endSlack - 3.5) * (1 - d1 / 20) : 3.5;
            const slack = Math.max(s0, s1);
            minYs[k] = Math.min(rawY - slack, y);
            maxYs[k] = Math.max(rawY + slack, y);
          }
          applyLongitudinalSlopeChangeLimiter(
            prof.ys,
            prof.leftYs,
            prof.rightYs,
            prof.dists,
            ROAD_MAX_SLOPE_CHANGE_5M,
            32,
            true,
            true,
            bLock,
            minYs,
            maxYs
          );
        } else {
          applyLongitudinalSlopeChangeLimiter(prof.ys, prof.leftYs, prof.rightYs, prof.dists, ROAD_MAX_SLOPE_CHANGE_5M, 2, true, true, bLock);
        }
        recomputeProfileNormals(prof);
        changed = true;
      }
    }

    if (!changed) break;
    walls = extractRetainingWallPolylines(
      profiles,
      junctions,
      bindings,
      rawGrid,
      tileSizeM,
      waterProtection,
      obstacleIndex,
      corridorInfo,
      smoothTransitions
    );
  }

  return walls;
}

/**
 * Grades interior terrain grid vertices underneath every non-bridge conformed road profile
 * AND junction polygon, stitched directly to retaining wall polylines and water protection:
 * - Pedestrian paths (roadClass 5): gentle ±1.0 m max grading, NEVER hard cuts or walls.
 * - Retaining walls define grading:
 *   - Cut wall: 1-cell (4 m) strip behind wall stitched EXACTLY to wall top Y, blending out at 1:1.5.
 *   - Fill wall: outside foot exposed at terrain/foot height (never pulled up to road).
 * - Water protection: inside water polygons exact raw Y; within 15 m never lowered below water floor.
 * - Slope relaxation: NO edge NOT crossing a wall line may gain a new jump > 4 m (delta >= 2 m).
 * - Border vertices remain strictly locked to raw terrain.
 */
export function gradeTerrainHeightsUnderRoads(
  srcHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  isMidRing = false,
  junctions?: ReadonlyArray<ComputedJunction>,
  wallPolylines?: ReadonlyArray<RetainingWallPolyline>,
  waterProtection?: WaterProtectionData | null,
  waterProfiles?: TileWaterProfiles | null,
  extraBorderSurfaceMaxY?: Float32Array | null,
  skipProfiles?: ReadonlySet<number>,
  experimentalLinearWater?: ReadonlyArray<TileWater> | null,
  borderRiverCap?: Float32Array | null
): Float32Array {
  let hasGroundRoad = false;
  for (let i = 0; i < profiles.length; i++) {
    if (skipProfiles && skipProfiles.has(i)) continue;
    if (!profiles[i].isBridge) {
      hasGroundRoad = true;
      break;
    }
  }
  const hasJunctions = Boolean(junctions && junctions.length > 0);
  const hasWalls = Boolean(wallPolylines && wallPolylines.length > 0);
  const hasWaterPolys = Boolean(waterProfiles && waterProfiles.polygons.length > 0);
  const hasLinearWater = Boolean(
    experimentalLinearWater && experimentalLinearWater.length > 0 && waterProfiles
  );
  if (
    !hasGroundRoad &&
    !hasJunctions &&
    !hasWalls &&
    !hasWaterPolys &&
    !hasLinearWater &&
    !extraBorderSurfaceMaxY &&
    !borderRiverCap
  ) {
    return srcHeightsY;
  }

  const totalVerts = srcHeightsY.length;
  const graded = new Float32Array(srcHeightsY);
  // Tracks minimum allowed Y for border vertices covered by a road, junction, or sidewalk (in either tile).
  const borderSurfaceMaxY = new Float32Array(totalVerts);
  borderSurfaceMaxY.fill(Infinity);
  if (extraBorderSurfaceMaxY) {
    for (let i = 0; i < totalVerts; i++) {
      if (extraBorderSurfaceMaxY[i] < borderSurfaceMaxY[i]) {
        borderSurfaceMaxY[i] = extraBorderSurfaceMaxY[i];
      }
    }
  }

  // Build wall-crossing edge mask & wall stitch masks
  const horizCrossWall = new Uint8Array(srcN * Math.max(0, srcN - 1));
  const vertCrossWall = new Uint8Array(Math.max(0, srcN - 1) * srcN);
  const pinnedByCutWall = new Uint8Array(totalVerts);
  const cutWallMaxY = new Float32Array(totalVerts);
  cutWallMaxY.fill(Infinity);
  const pinnedByFillFoot = new Uint8Array(totalVerts);

  const halfTile = tileSizeM * 0.5;
  const invSpacing = 1 / spacingM;
  const maxIdx = srcN - 2;
  if (maxIdx < 1) return srcHeightsY;

  if (hasWalls) {
    const stitchStripM = spacingM + 0.05; // 1-cell strip (4 m) behind cut wall
    for (let wi = 0; wi < wallPolylines!.length; wi++) {
      const wp = wallPolylines![wi];
      const count = wp.xs.length;
      for (let k = 0; k < count - 1; k++) {
        const ax = wp.xs[k];
        const az = wp.zs[k];
        const bx = wp.xs[k + 1];
        const bz = wp.zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 1e-5) continue;
        const invLenSq = 1 / lenSq;

        // Mark all grid edges intersecting this wall segment
        const minX = (ax < bx ? ax : bx) - spacingM;
        const maxX = (ax > bx ? ax : bx) + spacingM;
        const minZ = (az < bz ? az : bz) - spacingM;
        const maxZ = (az > bz ? az : bz) + spacingM;
        const c0 = Math.max(0, Math.floor((minX + halfTile) * invSpacing));
        const c1 = Math.min(srcN - 1, Math.ceil((maxX + halfTile) * invSpacing));
        const r0 = Math.max(0, Math.floor((minZ + halfTile) * invSpacing));
        const r1 = Math.min(srcN - 1, Math.ceil((maxZ + halfTile) * invSpacing));

        for (let r = r0; r <= r1; r++) {
          const gz = -halfTile + r * spacingM;
          for (let c = c0; c < c1; c++) {
            const gx0 = -halfTile + c * spacingM;
            const gx1 = gx0 + spacingM;
            if (segmentsIntersect2D(gx0, gz, gx1, gz, ax, az, bx, bz)) {
              horizCrossWall[r * (srcN - 1) + c] = 1;
            }
          }
        }
        for (let r = r0; r < r1; r++) {
          const gz0 = -halfTile + r * spacingM;
          const gz1 = gz0 + spacingM;
          for (let c = c0; c <= c1; c++) {
            const gx = -halfTile + c * spacingM;
            if (segmentsIntersect2D(gx, gz0, gx, gz1, ax, az, bx, bz)) {
              vertCrossWall[r * srcN + c] = 1;
            }
          }
        }

        // Stitch terrain 1-cell strip behind cut wall or outside fill wall
        const sc0 = Math.max(1, Math.floor(((ax < bx ? ax : bx) - stitchStripM + halfTile) * invSpacing));
        const sc1 = Math.min(maxIdx, Math.ceil(((ax > bx ? ax : bx) + stitchStripM + halfTile) * invSpacing));
        const sr0 = Math.max(1, Math.floor(((az < bz ? az : bz) - stitchStripM + halfTile) * invSpacing));
        const sr1 = Math.min(maxIdx, Math.ceil(((az > bz ? az : bz) + stitchStripM + halfTile) * invSpacing));

        const nx0 = wp.nxs[k];
        const nz0 = wp.nzs[k];
        const nx1 = wp.nxs[k + 1];
        const nz1 = wp.nzs[k + 1];
        const yt0 = wp.yTops[k];
        const yt1 = wp.yTops[k + 1];

        for (let rz = sr0; rz <= sr1; rz++) {
          const gz = -halfTile + rz * spacingM;
          const rowOff = rz * srcN;
          for (let cx = sc0; cx <= sc1; cx++) {
            const gx = -halfTile + cx * spacingM;
            const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
            if (rawT < -0.15 || rawT > 1.15) continue;
            const t = clamp01(rawT);
            const px = ax + vx * t;
            const pz = az + vz * t;
            const nx = nx0 + (nx1 - nx0) * t;
            const nz = nz0 + (nz1 - nz0) * t;
            const nLen = Math.hypot(nx, nz) || 1;
            const dx = gx - px;
            const dz = gz - pz;
            const signedOut = (dx * nx + dz * nz) / nLen;
            if (signedOut <= 0.02 || signedOut > stitchStripM) continue;
            const distSq = dx * dx + dz * dz;
            if (distSq > stitchStripM * stitchStripM) continue;

            const idx = rowOff + cx;
            if (wp.kind === 'cut') {
              const wallTopY = yt0 + (yt1 - yt0) * t;
              pinnedByCutWall[idx] = 1;
              if (wallTopY < cutWallMaxY[idx]) cutWallMaxY[idx] = wallTopY;
            } else {
              pinnedByFillFoot[idx] = 1;
            }
          }
        }
      }
    }
  }

  // Rule (a): footprint coverage & minimum target Y across ALL vehicular surfaces
  const inTight = new Uint8Array(totalVerts);
  const actualGroundRoadMask = hasLinearWater ? new Uint8Array(totalVerts) : null;
  const linearWaterMask = hasLinearWater
    ? (buildLinearWaterChannelMask(
        experimentalLinearWater!,
        waterProfiles ?? null,
        srcN,
        tileSizeM,
        spacingM
      )?.insideMask ?? null)
    : null;
  const minTightY = new Float32Array(totalVerts);
  minTightY.fill(Infinity);
  const inDilated = new Uint8Array(totalVerts);
  const minDilatedY = new Float32Array(totalVerts);
  minDilatedY.fill(Infinity);

  // Rule (b): distance-weighted blend accumulators outside footprints
  const blendW = new Float32Array(totalVerts);
  const blendWY = new Float32Array(totalVerts);
  const maxFalloff = new Float32Array(totalVerts);
  const pedDeltaAcc = new Float32Array(totalVerts);
  const pedDeltaW = new Float32Array(totalVerts);

  const clearance = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.14 : ROAD_TERRAIN_CLEARANCE_M + 0.05;
  const tightClearance = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.22 : ROAD_TERRAIN_CLEARANCE_M + 0.12;
  const dilationM = spacingM * Math.SQRT2;
  const maxGradeDelta = MAX_TERRAIN_GRADE_DELTA_M;
  const baseBlendW = isMidRing ? ROAD_SHOULDER_BLEND_M + 6.0 : ROAD_SHOULDER_BLEND_M + 2.0;
  const maxShoulderM = 12.0;

  const accumulateShoulder = (idx: number, excess: number, targetY: number, dhAbs: number) => {
    if (dhAbs > maxGradeDelta) return;
    // Fill talud 1:1.5, cut talud 1:1
    const isCut = targetY < srcHeightsY[idx];
    const slopeRun = isCut ? dhAbs * RETAINING_WALL_CUT_RUN_PER_M : dhAbs * RETAINING_WALL_FILL_RUN_PER_M;
    const effBlend = Math.min(maxShoulderM, Math.max(baseBlendW, slopeRun));
    if (excess >= effBlend) return;
    const f = smoothstep01(1 - excess / effBlend);
    const w = 1 / (excess * excess + 1.0);
    blendW[idx] += w;
    blendWY[idx] += w * targetY;
    if (f > maxFalloff[idx]) maxFalloff[idx] = f;
  };

  const segDistSq2D = (
    px: number, pz: number,
    ax: number, az: number, bx: number, bz: number,
    vx: number, vz: number, invLenSq: number
  ): number => {
    let t = ((px - ax) * vx + (pz - az) * vz) * invLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - (ax + vx * t);
    const dz = pz - (az + vz * t);
    return dx * dx + dz * dz;
  };

  const triTouchesCapsule = (
    x0: number, z0: number, x1: number, z1: number, x2: number, z2: number,
    ax: number, az: number, bx: number, bz: number,
    vx: number, vz: number, invLenSq: number, padSq: number
  ): boolean => {
    if (segDistSq2D(x0, z0, ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    if (segDistSq2D(x1, z1, ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    if (segDistSq2D(x2, z2, ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    const cx = (x0 + x1 + x2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    if (segDistSq2D(cx, cz, ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    if (segDistSq2D(0.5 * (x0 + x1), 0.5 * (z0 + z1), ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    if (segDistSq2D(0.5 * (x1 + x2), 0.5 * (z1 + z2), ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    if (segDistSq2D(0.5 * (x2 + x0), 0.5 * (z2 + z0), ax, az, bx, bz, vx, vz, invLenSq) <= padSq) return true;
    const s = (az - z2) * (x1 - x2) - (ax - x2) * (z1 - z2);
    const t = (az - z0) * (x2 - x0) - (ax - x0) * (z2 - z0);
    const u = (az - z1) * (x0 - x1) - (ax - x1) * (z0 - z1);
    if ((s >= 0 && t >= 0 && u >= 0) || (s <= 0 && t <= 0 && u <= 0)) return true;
    return false;
  };

  for (let p = 0; p < profiles.length; p++) {
    if (skipProfiles && skipProfiles.has(p)) continue;
    const prof = profiles[p];
    if (prof.isBridge) continue;
    const isPed = prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS;
    const sidewalkPad =
      prof.road.roadClass >= 1 && prof.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
    const fpHalfW = prof.halfW + sidewalkPad + (isMidRing ? 1.0 : 0.0);
    const tightPad = fpHalfW + 0.1;
    const tightPadSq = tightPad * tightPad;
    const dilatedHalfW = fpHalfW + dilationM;
    const influenceR = isPed ? fpHalfW + 4.0 : dilatedHalfW + maxShoulderM;
    const influenceRSq = influenceR * influenceR;
    const invHalfW = 1 / Math.max(0.5, prof.halfW);

    for (let k = 0; k < prof.count - 1; k++) {
      const ax = prof.xs[k];
      const az = prof.zs[k];
      const bx = prof.xs[k + 1];
      const bz = prof.zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-5) continue;
      const invLenSq = 1 / lenSq;

      const minX = (ax < bx ? ax : bx) - influenceR;
      const maxX = (ax > bx ? ax : bx) + influenceR;
      const minZ = (az < bz ? az : bz) - influenceR;
      const maxZ = (az > bz ? az : bz) + influenceR;

      const c0 = Math.max(1, Math.floor((minX + halfTile) * invSpacing));
      const c1 = Math.min(maxIdx, Math.ceil((maxX + halfTile) * invSpacing));
      const r0 = Math.max(1, Math.floor((minZ + halfTile) * invSpacing));
      const r1 = Math.min(maxIdx, Math.ceil((maxZ + halfTile) * invSpacing));

      const ly0 = prof.leftYs[k];
      const ly1 = prof.leftYs[k + 1];
      const ry0 = prof.rightYs[k];
      const ry1 = prof.rightYs[k + 1];
      const p0x = prof.perpX[k];
      const p0z = prof.perpZ[k];
      const p1x = prof.perpX[k + 1];
      const p1z = prof.perpZ[k + 1];

      const evalSegTargetY = (gx: number, gz: number, clr: number): number => {
        const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
        const t = clamp01(rawT);
        const dxx = gx - (ax + vx * t);
        const dzz = gz - (az + vz * t);
        const ipx = p0x + (p1x - p0x) * t;
        const ipz = p0z + (p1z - p0z) * t;
        const ipLen = Math.hypot(ipx, ipz) || 1;
        const lat = (dxx * ipx + dzz * ipz) / ipLen;
        const rawFLat = 0.5 + 0.5 * lat * invHalfW;
        const fLat = clamp01(rawFLat);
        const lY = ly0 + (ly1 - ly0) * t;
        const rY = ry0 + (ry1 - ry0) * t;
        const clampedEdgeY = rY + (lY - rY) * fLat;
        const extFLat = rawFLat < -0.6 ? -0.6 : rawFLat > 1.6 ? 1.6 : rawFLat;
        const planeLatY = rY + (lY - rY) * extFLat;
        const segSlope = ((ly1 + ry1) - (ly0 + ry0)) * 0.5;
        const extT = rawT - t;
        const longDrop = segSlope * extT;
        const effY = Math.min(clampedEdgeY, planeLatY) + (longDrop < 0 ? Math.max(-1.5, longDrop) : 0);
        return effY - clr;
      };

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const rowOff = rz * srcN;
        for (let cx = c0; cx <= c1; cx++) {
          const gx = -halfTile + cx * spacingM;
          let t = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = ax + vx * t;
          const pz = az + vz * t;
          const dx = gx - px;
          const dz = gz - pz;
          const dSq = dx * dx + dz * dz;
          if (dSq >= influenceRSq) continue;

          const idx = rowOff + cx;
          const dist = Math.sqrt(dSq);
          const ipx = p0x + (p1x - p0x) * t;
          const ipz = p0z + (p1z - p0z) * t;
          const ipLen = Math.hypot(ipx, ipz) || 1;
          const lat = (dx * ipx + dz * ipz) / ipLen;
          const fLat = clamp01(0.5 + 0.5 * lat * invHalfW);
          const lY = ly0 + (ly1 - ly0) * t;
          const rY = ry0 + (ry1 - ry0) * t;
          const targetY = rY + (lY - rY) * fLat - clearance;

          if (isPed) {
            if (actualGroundRoadMask && dist <= fpHalfW && (!linearWaterMask || !linearWaterMask[idx])) {
              const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
              if (rawT >= -1e-4 && rawT <= 1.0001) {
                actualGroundRoadMask[idx] = 1;
              }
            }
            // Pedestrian paths follow terrain with at most ±1.0 m grading
            const dRaw = clamp(targetY - srcHeightsY[idx], -MAX_PED_GRADE_DELTA_M, MAX_PED_GRADE_DELTA_M);
            const f = dist <= fpHalfW ? 1.0 : smoothstep01(1 - (dist - fpHalfW) / 4.0);
            const w = f * (1 / (Math.max(0, dist - fpHalfW) + 1.0));
            pedDeltaAcc[idx] += w * dRaw * f;
            pedDeltaW[idx] += w;
            continue;
          }

          if (actualGroundRoadMask && dist <= fpHalfW) {
            const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
            if (rawT >= -1e-4 && rawT <= 1.0001) {
              actualGroundRoadMask[idx] = 1;
            }
          }
          if (dist <= dilatedHalfW) {
            inDilated[idx] = 1;
            if (targetY < minDilatedY[idx]) minDilatedY[idx] = targetY;
          } else {
            const excess = dist - dilatedHalfW;
            accumulateShoulder(idx, excess, targetY, Math.abs(srcHeightsY[idx] - targetY));
          }
        }
      }

      if (isPed) continue;

      // Exact terrain-triangle overlap pass for vehicular roads ONLY
      const tMinX = (ax < bx ? ax : bx) - tightPad;
      const tMaxX = (ax > bx ? ax : bx) + tightPad;
      const tMinZ = (az < bz ? az : bz) - tightPad;
      const tMaxZ = (az > bz ? az : bz) + tightPad;
      const tc0 = Math.max(0, Math.floor((tMinX + halfTile) * invSpacing));
      const tc1 = Math.min(srcN - 2, Math.floor((tMaxX + halfTile) * invSpacing));
      const tr0 = Math.max(0, Math.floor((tMinZ + halfTile) * invSpacing));
      const tr1 = Math.min(srcN - 2, Math.floor((tMaxZ + halfTile) * invSpacing));

      const markTightVert = (rr: number, cc: number) => {
        const gx = -halfTile + cc * spacingM;
        const gz = -halfTile + rr * spacingM;
        const idx = rr * srcN + cc;
        if (rr <= 0 || rr >= srcN - 1 || cc <= 0 || cc >= srcN - 1) {
          // On border vertices, clamp t and fLat without extrapolation so both tiles agree cleanly
          const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
          const t = clamp01(rawT);
          const dxx = gx - (ax + vx * t);
          const dzz = gz - (az + vz * t);
          const ipx = p0x + (p1x - p0x) * t;
          const ipz = p0z + (p1z - p0z) * t;
          const ipLen = Math.hypot(ipx, ipz) || 1;
          const lat = (dxx * ipx + dzz * ipz) / ipLen;
          const fLat = clamp01(0.5 + 0.5 * lat * invHalfW);
          const lY = ly0 + (ly1 - ly0) * t;
          const rY = ry0 + (ry1 - ry0) * t;
          const tY = rY + (lY - rY) * fLat - tightClearance;
          if (tY < borderSurfaceMaxY[idx]) borderSurfaceMaxY[idx] = tY;
          return;
        }
        const tY = evalSegTargetY(gx, gz, tightClearance);
        inTight[idx] = 1;
        inDilated[idx] = 1;
        if (tY < minTightY[idx]) minTightY[idx] = tY;
        if (tY < minDilatedY[idx]) minDilatedY[idx] = tY;
      };

      for (let rCell = tr0; rCell <= tr1; rCell++) {
        const zA = -halfTile + rCell * spacingM;
        const zB = zA + spacingM;
        for (let cCell = tc0; cCell <= tc1; cCell++) {
          const xA = -halfTile + cCell * spacingM;
          const xB = xA + spacingM;
          if (triTouchesCapsule(xA, zA, xA, zB, xB, zA, ax, az, bx, bz, vx, vz, invLenSq, tightPadSq)) {
            markTightVert(rCell, cCell);
            markTightVert(rCell + 1, cCell);
            markTightVert(rCell, cCell + 1);
          }
          if (triTouchesCapsule(xB, zA, xA, zB, xB, zB, ax, az, bx, bz, vx, vz, invLenSq, tightPadSq)) {
            markTightVert(rCell, cCell + 1);
            markTightVert(rCell + 1, cCell);
            markTightVert(rCell + 1, cCell + 1);
          }
        }
      }
    }
  }

  // Junction polygons (sloped least-squares planes)
  if (junctions && junctions.length > 0) {
    const sdMaxDist = SIDEWALK_WIDTH_M + dilationM + maxShoulderM;
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (j.isBridgeDeck) continue;
      let hasSidewalkLeg = false;
      for (let li = 0; li < j.legs.length; li++) {
        const cls = j.legs[li].roadClass;
        if (cls >= 1 && cls <= 3) {
          hasSidewalkLeg = true;
          break;
        }
      }
      const fpPad = hasSidewalkLeg ? SIDEWALK_WIDTH_M : 0;
      const tightPad = fpPad + 0.1;
      const dilatedPad = fpPad + dilationM;
      const searchPad = dilatedPad + maxShoulderM;

      const c0 = Math.max(0, Math.min(srcN - 1, Math.floor((j.minX - searchPad + halfTile) * invSpacing)));
      const c1 = Math.min(srcN - 1, Math.max(0, Math.ceil((j.maxX + searchPad + halfTile) * invSpacing)));
      const r0 = Math.max(0, Math.min(srcN - 1, Math.floor((j.minZ - searchPad + halfTile) * invSpacing)));
      const r1 = Math.min(srcN - 1, Math.max(0, Math.ceil((j.maxZ + searchPad + halfTile) * invSpacing)));
      const gW = c1 - c0 + 1;
      const gH = r1 - r0 + 1;
      const sdGrid = new Float32Array(gW * gH);
      sdGrid.fill(sdMaxDist + 10);

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const rowOff = rz * srcN;
        const gRow = (rz - r0) * gW;
        for (let cx = c0; cx <= c1; cx++) {
          const gx = -halfTile + cx * spacingM;
          const sd = pointToPolygonSignedDistXZ(gx, gz, j.polyX, j.polyZ);
          sdGrid[gRow + (cx - c0)] = sd;
          if (rz === 0 || rz === srcN - 1 || cx === 0 || cx === srcN - 1) {
            if (sd <= tightPad) {
              const bIdx = rowOff + cx;
              const bY = evalJunctionSurfaceY(j, gx, gz) - tightClearance;
              if (bY < borderSurfaceMaxY[bIdx]) borderSurfaceMaxY[bIdx] = bY;
            }
            continue;
          }
          if (sd > dilatedPad + maxShoulderM) continue;
          const idx = rowOff + cx;
          const targetY = evalJunctionSurfaceY(j, gx, gz) - clearance;
          if (actualGroundRoadMask && sd <= fpPad) {
            actualGroundRoadMask[idx] = 1;
          }
          if (sd <= dilatedPad) {
            inDilated[idx] = 1;
            if (targetY < minDilatedY[idx]) minDilatedY[idx] = targetY;
          } else {
            const excess = sd - dilatedPad;
            accumulateShoulder(idx, excess, targetY, Math.abs(srcHeightsY[idx] - targetY));
          }
        }
      }

      const jc0 = Math.max(c0, Math.floor((j.minX - tightPad + halfTile) * invSpacing));
      const jc1 = Math.min(c1 - 1, Math.floor((j.maxX + tightPad + halfTile) * invSpacing));
      const jr0 = Math.max(r0, Math.floor((j.minZ - tightPad + halfTile) * invSpacing));
      const jr1 = Math.min(r1 - 1, Math.floor((j.maxZ + tightPad + halfTile) * invSpacing));
      const markJuncVert = (rr: number, cc: number) => {
        const gx = -halfTile + cc * spacingM;
        const gz = -halfTile + rr * spacingM;
        const tY = evalJunctionSurfaceY(j, gx, gz) - tightClearance;
        const idx = rr * srcN + cc;
        if (rr <= 0 || rr >= srcN - 1 || cc <= 0 || cc >= srcN - 1) {
          if (tY < borderSurfaceMaxY[idx]) borderSurfaceMaxY[idx] = tY;
          return;
        }
        inTight[idx] = 1;
        inDilated[idx] = 1;
        if (tY < minTightY[idx]) minTightY[idx] = tY;
        if (tY < minDilatedY[idx]) minDilatedY[idx] = tY;
      };
      const cellTouchPad = tightPad + spacingM * 0.5;
      for (let rCell = jr0; rCell <= jr1; rCell++) {
        const gr0 = (rCell - r0) * gW;
        const gr1 = (rCell + 1 - r0) * gW;
        for (let cCell = jc0; cCell <= jc1; cCell++) {
          const gc0 = cCell - c0;
          const gc1 = gc0 + 1;
          const sd0 = sdGrid[gr0 + gc0];
          const sd1 = sdGrid[gr1 + gc0];
          const sd2 = sdGrid[gr0 + gc1];
          const sd3 = sdGrid[gr1 + gc1];
          if (sd0 > cellTouchPad && sd1 > cellTouchPad && sd2 > cellTouchPad && sd3 > cellTouchPad) continue;
          if (sd0 <= tightPad || sd1 <= tightPad || sd2 <= tightPad) {
            markJuncVert(rCell, cCell);
            markJuncVert(rCell + 1, cCell);
            markJuncVert(rCell, cCell + 1);
          }
          if (sd2 <= tightPad || sd1 <= tightPad || sd3 <= tightPad) {
            markJuncVert(rCell, cCell + 1);
            markJuncVert(rCell + 1, cCell);
            markJuncVert(rCell + 1, cCell + 1);
          }
        }
      }
    }
  }

  // Combine rules per interior vertex
  const roadPinned = new Uint8Array(totalVerts);
  const waterFloor = waterProtection?.floorY ?? null;
  const waterInside = waterProtection?.insideMask ?? null;

  for (let rz = 1; rz <= maxIdx; rz++) {
    const rowOff = rz * srcN;
    for (let cx = 1; cx <= maxIdx; cx++) {
      const idx = rowOff + cx;
      const rawY = srcHeightsY[idx];

      if (waterInside && waterInside[idx]) {
        graded[idx] = rawY;
        continue;
      }

      if (pinnedByCutWall[idx]) {
        // Cut wall dictates terrain height behind wall (never above wall top!)
        let targetY = cutWallMaxY[idx];
        if (inTight[idx] && minTightY[idx] < targetY) {
          // If vertex is also directly under a lower road, keep below road (still <= wall top)
          targetY = minTightY[idx];
          roadPinned[idx] = 1;
        }
        graded[idx] = targetY;
      } else if (inTight[idx]) {
        const reqY = Math.min(minTightY[idx], minDilatedY[idx]);
        if (reqY >= rawY) {
          // Fill: raise up to +maxGradeDelta (excess handled by fill wall)
          if (reqY - rawY <= maxGradeDelta) {
            graded[idx] = reqY;
          }
        } else {
          // Cut: lower strictly to reqY so zero terrain triangles ever poke through road
          graded[idx] = reqY;
          roadPinned[idx] = 1;
        }
      } else if (pinnedByFillFoot[idx]) {
        // Keep terrain at the foot of a fill retaining wall at/below raw height
        graded[idx] = rawY;
      } else if (inDilated[idx]) {
        const tY = minDilatedY[idx];
        const diff = tY - rawY;
        if (Math.abs(diff) <= maxGradeDelta) {
          graded[idx] = tY;
        }
      } else if (blendW[idx] > 1e-6) {
        const avgTargetY = blendWY[idx] / blendW[idx];
        const rawDelta = avgTargetY - rawY;
        const clamped = Math.max(-maxGradeDelta, Math.min(maxGradeDelta, rawDelta)) * maxFalloff[idx];
        graded[idx] = rawY + clamped;
      } else if (pedDeltaW[idx] > 1e-6) {
        const pedD = clamp(pedDeltaAcc[idx] / pedDeltaW[idx], -MAX_PED_GRADE_DELTA_M, MAX_PED_GRADE_DELTA_M);
        graded[idx] = rawY + pedD;
      }

      if (waterFloor && waterFloor[idx] > -Infinity && graded[idx] < waterFloor[idx]) {
        graded[idx] = waterFloor[idx];
      }
      if (
        linearWaterMask &&
        linearWaterMask[idx] &&
        !(actualGroundRoadMask && actualGroundRoadMask[idx]) &&
        graded[idx] > rawY
      ) {
        graded[idx] = rawY;
      }
      if (pinnedByCutWall[idx] && graded[idx] > cutWallMaxY[idx]) {
        graded[idx] = cutWallMaxY[idx];
      }
    }
  }

  // Iterative relaxation:
  // 1) NO edge NOT crossing a wall line may have jg > 4.0 && jg - jr >= 2.0 (enforces <= max(4.0, jr + 1.90)).
  // 2) Outside cut-wall tops and road footprints, relax grading delta slope toward 1:1.5.
  const maxStepDelta = spacingM * GRADING_MAX_SLOPE; // 2.667 m at 4 m
  const edgeCrossesWall = (rA: number, cA: number, rB: number, cB: number): boolean => {
    if (!hasWalls) return false;
    if (rA === rB) {
      const cMin = cA < cB ? cA : cB;
      return horizCrossWall[rA * (srcN - 1) + cMin] === 1;
    }
    const rMin = rA < rB ? rA : rB;
    return vertCrossWall[rMin * srcN + cA] === 1;
  };
  const borderRampLocked = new Uint8Array(totalVerts);
  const isMovableDown = (idx: number, r: number, c: number): boolean => {
    if (r <= 0 || r >= srcN - 1 || c <= 0 || c >= srcN - 1) return false;
    if (borderRampLocked[idx]) return false;
    if (waterInside && waterInside[idx]) return false;
    if (waterFloor && waterFloor[idx] > -Infinity && graded[idx] <= waterFloor[idx] + 1e-4) return false;
    return true;
  };
  const isMovableUp = (idx: number, r: number, c: number): boolean => {
    if (r <= 0 || r >= srcN - 1 || c <= 0 || c >= srcN - 1) return false;
    if (waterInside && waterInside[idx]) return false;
    if (linearWaterMask && linearWaterMask[idx] && !(actualGroundRoadMask && actualGroundRoadMask[idx])) {
      return false;
    }
    if (roadPinned[idx]) return false;
    if (pinnedByCutWall[idx] && graded[idx] >= cutWallMaxY[idx] - 1e-4) return false;
    return true;
  };

  const relaxEdge = (
    i: number, rI: number, cI: number,
    j: number, rJ: number, cJ: number,
    hardJumpOnly: boolean
  ): number => {
    if (edgeCrossesWall(rI, cI, rJ, cJ)) return 0;
    const gI = graded[i];
    const gJ = graded[j];
    const rawDiff = Math.abs(srcHeightsY[i] - srcHeightsY[j]);
    const grDiff = Math.abs(gI - gJ);
    let maxChange = 0;

    // Hard rule: never create a new > 4 m jump outside wall-crossing edges
    if (grDiff > 4.0 && grDiff - rawDiff >= 1.90) {
      const limit = Math.max(3.98, rawDiff + 1.85);
      const excess = grDiff - limit;
      if (excess > 0) {
        const hi = gI > gJ ? i : j;
        const rHi = gI > gJ ? rI : rJ;
        const cHi = gI > gJ ? cI : cJ;
        const lo = gI > gJ ? j : i;
        const rLo = gI > gJ ? rJ : rI;
        const cLo = gI > gJ ? cJ : cI;
        const canDown = isMovableDown(hi, rHi, cHi);
        const canUp = isMovableUp(lo, rLo, cLo);
        // Prefer lowering hi whenever hi is movable and either lo is pinned,
        // lo is already below raw terrain (avoiding 2-cycle oscillation against cuts),
        // or hi was pushed above raw terrain.
        if (canDown && (!canUp || graded[lo] < srcHeightsY[lo] - 1e-4 || graded[hi] > srcHeightsY[hi] + 1e-4)) {
          let nextHi = graded[hi] - excess;
          if (waterFloor && waterFloor[hi] > -Infinity && nextHi < waterFloor[hi]) {
            nextHi = waterFloor[hi];
          }
          maxChange = Math.max(maxChange, Math.abs(graded[hi] - nextHi));
          graded[hi] = nextHi;
        } else if (canUp) {
          let nextLo = graded[lo] + excess;
          if (pinnedByCutWall[lo] && nextLo > cutWallMaxY[lo]) nextLo = cutWallMaxY[lo];
          if (!canDown) borderRampLocked[lo] = 1;
          maxChange = Math.max(maxChange, Math.abs(nextLo - graded[lo]));
          graded[lo] = nextLo;
        } else if (
          rLo > 0 &&
          rLo < srcN - 1 &&
          cLo > 0 &&
          cLo < srcN - 1 &&
          !(waterInside && waterInside[lo]) &&
          !(linearWaterMask && linearWaterMask[lo] && !(actualGroundRoadMask && actualGroundRoadMask[lo]))
        ) {
          // Last resort: hi is immovable (locked border / water) and lo was road-pinned;
          // raise lo and lock it against being pushed back down so the ramp propagates inward.
          let nextLo = graded[lo] + excess;
          if (pinnedByCutWall[lo] && nextLo > cutWallMaxY[lo]) nextLo = cutWallMaxY[lo];
          borderRampLocked[lo] = 1;
          maxChange = Math.max(maxChange, Math.abs(nextLo - graded[lo]));
          graded[lo] = nextLo;
        }
      }
      return maxChange;
    }

    if (hardJumpOnly) return 0;

    // Soft 1:1.5 delta slope smoothing outside cut-wall tops and road footprints
    const dI = gI - srcHeightsY[i];
    const dJ = gJ - srcHeightsY[j];
    const dd = Math.abs(dI - dJ);
    if (dd > maxStepDelta) {
      const ex = dd - maxStepDelta;
      if (dI > dJ) {
        if (isMovableDown(i, rI, cI) && !pinnedByCutWall[i]) {
          let next = graded[i] - ex * 0.5;
          if (waterFloor && waterFloor[i] > -Infinity && next < waterFloor[i]) next = waterFloor[i];
          if (Math.abs(graded[i] - next) > maxChange) maxChange = Math.abs(graded[i] - next);
          graded[i] = next;
        } else if (isMovableUp(j, rJ, cJ) && !inTight[j] && !pinnedByFillFoot[j]) {
          let next = graded[j] + ex * 0.5;
          if (pinnedByCutWall[j] && next > cutWallMaxY[j]) next = cutWallMaxY[j];
          if (Math.abs(next - graded[j]) > maxChange) maxChange = Math.abs(next - graded[j]);
          graded[j] = next;
        }
      } else {
        if (isMovableDown(j, rJ, cJ) && !pinnedByCutWall[j]) {
          let next = graded[j] - ex * 0.5;
          if (waterFloor && waterFloor[j] > -Infinity && next < waterFloor[j]) next = waterFloor[j];
          if (Math.abs(graded[j] - next) > maxChange) maxChange = Math.abs(graded[j] - next);
          graded[j] = next;
        } else if (isMovableUp(i, rI, cI) && !inTight[i] && !pinnedByFillFoot[i]) {
          let next = graded[i] + ex * 0.5;
          if (pinnedByCutWall[i] && next > cutWallMaxY[i]) next = cutWallMaxY[i];
          if (Math.abs(next - graded[i]) > maxChange) maxChange = Math.abs(next - graded[i]);
          graded[i] = next;
        }
      }
    }
    return maxChange;
  };

  // First 3 passes smooth 1:1.5 deltas; then hard-jump relaxation converges to 0 new >4m jumps
  for (let pass = 0; pass < 40; pass++) {
    const hardOnly = pass >= 3;
    let maxChg = 0;
    const rev = (pass & 1) === 1;
    if (!rev) {
      for (let r = 0; r < srcN; r++) {
        for (let c = 0; c < srcN; c++) {
          const i = r * srcN + c;
          if (c + 1 < srcN) {
            const ch = relaxEdge(i, r, c, i + 1, r, c + 1, hardOnly);
            if (ch > maxChg) maxChg = ch;
          }
          if (r + 1 < srcN) {
            const ch = relaxEdge(i, r, c, i + srcN, r + 1, c, hardOnly);
            if (ch > maxChg) maxChg = ch;
          }
        }
      }
    } else {
      for (let r = srcN - 1; r >= 0; r--) {
        for (let c = srcN - 1; c >= 0; c--) {
          const i = r * srcN + c;
          if (c > 0) {
            const ch = relaxEdge(i, r, c, i - 1, r, c - 1, hardOnly);
            if (ch > maxChg) maxChg = ch;
          }
          if (r > 0) {
            const ch = relaxEdge(i, r, c, i - srcN, r - 1, c, hardOnly);
            if (ch > maxChg) maxChg = ch;
          }
        }
      }
    }
    if (hardOnly && maxChg < 0.005) break;
  }

  // Final strict safety clamps: border vertices (exact raw Y UNLESS covered by road/junction/sidewalk),
  // riverbed carving inside water polygons with 1:1.5 banks, and cut-wall tops.
  const applyBorderIdx = (idx: number) => {
    const rawY = srcHeightsY[idx];
    let maxSurf = borderSurfaceMaxY[idx];
    const isSymmetricRoadBorder = Boolean(
      extraBorderSurfaceMaxY && Number.isFinite(extraBorderSurfaceMaxY[idx])
    );
    if (
      borderRiverCap &&
      !isSymmetricRoadBorder &&
      Number.isFinite(borderRiverCap[idx]) &&
      borderRiverCap[idx] < maxSurf
    ) {
      maxSurf = borderRiverCap[idx];
    }
    graded[idx] = Number.isFinite(maxSurf) && maxSurf < rawY ? maxSurf : rawY;
  };
  for (let i = 0; i < srcN; i++) {
    applyBorderIdx(i);
    applyBorderIdx((srcN - 1) * srcN + i);
    applyBorderIdx(i * srcN);
    applyBorderIdx(i * srcN + (srcN - 1));
  }
  if (waterProfiles && waterProfiles.polygons.length > 0) {
    carveRiverbedsAndBanks(graded, srcHeightsY, srcN, tileSizeM, spacingM, waterProfiles);
    // Keep border vertices strictly symmetric if a road or shared river sits over them
    for (let i = 0; i < srcN; i++) {
      applyBorderIdx(i);
      applyBorderIdx((srcN - 1) * srcN + i);
      applyBorderIdx(i * srcN);
      applyBorderIdx(i * srcN + (srcN - 1));
    }
  } else if (waterInside || waterFloor) {
    for (let i = 0; i < totalVerts; i++) {
      if (waterInside && waterInside[i]) graded[i] = srcHeightsY[i];
      else if (waterFloor && waterFloor[i] > -Infinity && graded[i] < waterFloor[i]) {
        graded[i] = waterFloor[i];
      }
    }
  }
  if (hasLinearWater && (linearWaterMask || borderRiverCap)) {
    const protectedMask = new Uint8Array(totalVerts);
    for (let i = 0; i < totalVerts; i++) {
      if ((actualGroundRoadMask && actualGroundRoadMask[i]) || pinnedByCutWall[i]) {
        protectedMask[i] = 1;
      }
    }
    if (borderRiverCap && extraBorderSurfaceMaxY) {
      const bMax = srcN - 1;
      const markProtectedBorder = (idx: number) => {
        if (Number.isFinite(extraBorderSurfaceMaxY[idx])) protectedMask[idx] = 1;
      };
      for (let i = 0; i < srcN; i++) {
        markProtectedBorder(i);
        markProtectedBorder(bMax * srcN + i);
        markProtectedBorder(i * srcN);
        markProtectedBorder(i * srcN + bMax);
      }
    }
    const bridgeNearMask = new Uint8Array(totalVerts);
    const bridgePadM = 12.0;
    for (let pi = 0; pi < profiles.length; pi++) {
      if (skipProfiles && skipProfiles.has(pi)) continue;
      const prof = profiles[pi];
      if (!prof.isBridge || prof.count < 2) continue;
      const brRadius = Math.max(2.0, prof.halfW) + bridgePadM;
      const brRadiusSq = brRadius * brRadius;
      for (let k = 0; k < prof.count - 1; k++) {
        const ax = prof.xs[k];
        const az = prof.zs[k];
        const bx = prof.xs[k + 1];
        const bz = prof.zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 1e-5) continue;
        const invLenSq = 1 / lenSq;
        const c0 = Math.max(1, Math.floor(((ax < bx ? ax : bx) - brRadius + halfTile) * invSpacing));
        const c1 = Math.min(maxIdx, Math.ceil(((ax > bx ? ax : bx) + brRadius + halfTile) * invSpacing));
        const r0 = Math.max(1, Math.floor(((az < bz ? az : bz) - brRadius + halfTile) * invSpacing));
        const r1 = Math.min(maxIdx, Math.ceil(((az > bz ? az : bz) + brRadius + halfTile) * invSpacing));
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
            if (dx * dx + dz * dz <= brRadiusSq) {
              bridgeNearMask[rowOff + cx] = 1;
            }
          }
        }
      }
    }
    carveLinearRiverbedsAndBanksExperimental(
      graded,
      srcHeightsY,
      srcN,
      tileSizeM,
      spacingM,
      experimentalLinearWater!,
      waterProfiles ?? null,
      protectedMask,
      hasWalls ? { horiz: horizCrossWall, vert: vertCrossWall } : null,
      bridgeNearMask,
      borderRiverCap
    );
  }
  if (hasWalls) {
    for (let i = 0; i < totalVerts; i++) {
      if (pinnedByCutWall[i] && graded[i] > cutWallMaxY[i]) {
        graded[i] = cutWallMaxY[i];
      }
    }
  }

  return graded;
}

function pushWallTri(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number, anx: number, anz: number, au: number, av: number, ar: number, ag: number, ab: number,
  bx: number, by: number, bz: number, bnx: number, bnz: number, bu: number, bv: number, br: number, bg: number, bb: number,
  cx: number, cy: number, cz: number, cnx: number, cnz: number, cu: number, cv: number, cr: number, cg: number, cb: number
): void {
  buf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  buf.norm.push(anx, 0, anz, bnx, 0, bnz, cnx, 0, cnz);
  buf.uv.push(au, av, bu, bv, cu, cv);
  buf.col.push(ar, ag, ab, br, bg, bb, cr, cg, cb);
}

function appendContinuousWallSegment(
  buf: ArchLayerBuffer,
  ax: number, az: number, yBotA: number, yTopA: number, nxA: number, nzA: number, uA: number,
  bx: number, bz: number, yBotB: number, yTopB: number, nxB: number, nzB: number, uB: number
): void {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 0.04) return;
  const vTopA = Math.max(0.05, (yTopA - yBotA) * 0.5);
  const vTopB = Math.max(0.05, (yTopB - yBotB) * 0.5);
  const rTop = 0.96, gTop = 0.94, bTop = 0.90;
  const rBot = 0.68, gBot = 0.66, bBot = 0.62;

  // Front face (smooth vertex normals along polyline)
  pushWallTri(
    buf,
    ax, yBotA, az, nxA, nzA, uA, 0, rBot, gBot, bBot,
    bx, yBotB, bz, nxB, nzB, uB, 0, rBot, gBot, bBot,
    bx, yTopB, bz, nxB, nzB, uB, vTopB, rTop, gTop, bTop
  );
  pushWallTri(
    buf,
    ax, yBotA, az, nxA, nzA, uA, 0, rBot, gBot, bBot,
    bx, yTopB, bz, nxB, nzB, uB, vTopB, rTop, gTop, bTop,
    ax, yTopA, az, nxA, nzA, uA, vTopA, rTop, gTop, bTop
  );
  // Back face
  pushWallTri(
    buf,
    ax, yBotA, az, -nxA, -nzA, uA, 0, rBot, gBot, bBot,
    bx, yTopB, bz, -nxB, -nzB, uB, vTopB, rTop, gTop, bTop,
    bx, yBotB, bz, -nxB, -nzB, uB, 0, rBot, gBot, bBot
  );
  pushWallTri(
    buf,
    ax, yBotA, az, -nxA, -nzA, uA, 0, rBot, gBot, bBot,
    ax, yTopA, az, -nxA, -nzA, uA, vTopA, rTop, gTop, bTop,
    bx, yTopB, bz, -nxB, -nzB, uB, vTopB, rTop, gTop, bTop
  );

  // Flush 0.30 m coping cap overhang (top face flush at yTop so fill wall top matches sidewalk/road edge < 2 cm)
  const cTopA = yTopA;
  const cTopB = yTopB;
  const cBotA = Math.max(yBotA, yTopA - RETAINING_WALL_COPING_H_M);
  const cBotB = Math.max(yBotB, yTopB - RETAINING_WALL_COPING_H_M);
  const fxA = nxA * RETAINING_WALL_COPING_HALF_W_M;
  const fzA = nzA * RETAINING_WALL_COPING_HALF_W_M;
  const fxB = nxB * RETAINING_WALL_COPING_HALF_W_M;
  const fzB = nzB * RETAINING_WALL_COPING_HALF_W_M;
  const a0x = ax + fxA, a0z = az + fzA;
  const a1x = ax - fxA, a1z = az - fzA;
  const b0x = bx + fxB, b0z = bz + fzB;
  const b1x = bx - fxB, b1z = bz - fzB;
  const cr = 0.86, cg = 0.84, cb = 0.80;
  // Cap top
  pushTri(buf, a0x, cTopA, a0z, b0x, cTopB, b0z, b1x, cTopB, b1z, 0, 1, 0, uA, 0, uB, 0, uB, 0.2, cr, cg, cb);
  pushTri(buf, a0x, cTopA, a0z, b1x, cTopB, b1z, a1x, cTopA, a1z, 0, 1, 0, uA, 0, uB, 0.2, uA, 0.2, cr, cg, cb);
  // Cap sides
  pushWallTri(
    buf,
    a0x, cBotA, a0z, nxA, nzA, uA, 0, cr, cg, cb,
    b0x, cBotB, b0z, nxB, nzB, uB, 0, cr, cg, cb,
    b0x, cTopB, b0z, nxB, nzB, uB, 0.15, cr, cg, cb
  );
  pushWallTri(
    buf,
    a0x, cBotA, a0z, nxA, nzA, uA, 0, cr, cg, cb,
    b0x, cTopB, b0z, nxB, nzB, uB, 0.15, cr, cg, cb,
    a0x, cTopA, a0z, nxA, nzA, uA, 0.15, cr, cg, cb
  );
  pushWallTri(
    buf,
    b1x, cBotB, b1z, -nxB, -nzB, uB, 0, cr, cg, cb,
    a1x, cBotA, a1z, -nxA, -nzA, uA, 0, cr, cg, cb,
    a1x, cTopA, a1z, -nxA, -nzA, uA, 0.15, cr, cg, cb
  );
  pushWallTri(
    buf,
    b1x, cBotB, b1z, -nxB, -nzB, uB, 0, cr, cg, cb,
    a1x, cTopA, a1z, -nxA, -nzA, uA, 0.15, cr, cg, cb,
    b1x, cTopB, b1z, -nxB, -nzB, uB, 0.15, cr, cg, cb
  );
}

/**
 * Builds the single merged retaining-wall mesh for a tile from continuous wall polylines:
 * - UV: u = arc distance / 2 m, v = height / 2 m
 * - Smooth vertex normals along the polyline
 * - Continuous 0.30 m coping cap
 * - Foot buried 1.0 m below ground/road
 * - Open ends tapered down to 0.30 m above terrain over 3.0 m, turning 30° into the hillside (wing wall)
 */
/**
 * Spatial checker returning true if `(x, z)` lies inside the footprint of any vehicular road,
 * sidewalk, or junction polygon dilated by `dilationM` (0.5 m), ignoring `excludeOsmIds`.
 */
function buildWallSurfaceClipChecker(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  dilationM = 0.5,
  corridorInfo?: CorridorAnalysisResult | null
): (x: number, z: number, excludeOsmIds: ReadonlyArray<number>) => boolean {
  const cellSize = 16.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSize));
  const rBuckets: Array<ObstacleRoadSegEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) {
      continue;
    }
    const sw = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
    const pad = p.halfW + sw + dilationM;
    const padSq = pad * pad;
    const { xs, zs } = p;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = xs[k], az = zs[k];
      const bx = xs[k + 1], bz = zs[k + 1];
      const vx = bx - ax, vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const entry: ObstacleRoadSegEntry = {
        osmId: p.road.osmId,
        ax,
        az,
        vx,
        vz,
        invLenSq: 1 / lenSq,
        padSq,
      };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax < bx ? ax : bx) - pad + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax > bx ? ax : bx) + pad + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az < bz ? az : bz) - pad + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az > bz ? az : bz) + pad + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let list = rBuckets[ci];
          if (!list) { list = []; rBuckets[ci] = list; }
          list.push(entry);
        }
      }
    }
  }

  return (x: number, z: number, excludeOsmIds: ReadonlyArray<number>): boolean => {
    // Check junction polygons dilated by `dilationM` (skip if point lies strictly outside bbox)
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (
        x < j.minX - dilationM || x > j.maxX + dilationM ||
        z < j.minZ - dilationM || z > j.maxZ + dilationM
      ) {
        continue;
      }
      if (pointToPolygonSignedDistXZ(x, z, j.polyX, j.polyZ) <= dilationM) {
        return true;
      }
    }
    // Check corridor median polygons (no walls allowed between parallel carriageways)
    const medians = corridorInfo?.medians;
    if (medians && medians.length > 0) {
      const qx = [0, 0, 0, 0];
      const qz = [0, 0, 0, 0];
      for (let mi = 0; mi < medians.length; mi++) {
        const q = medians[mi];
        const minX = Math.min(q.x0, q.x1, q.x2, q.x3) - dilationM;
        if (x < minX) continue;
        const maxX = Math.max(q.x0, q.x1, q.x2, q.x3) + dilationM;
        if (x > maxX) continue;
        const minZ = Math.min(q.z0, q.z1, q.z2, q.z3) - dilationM;
        if (z < minZ) continue;
        const maxZ = Math.max(q.z0, q.z1, q.z2, q.z3) + dilationM;
        if (z > maxZ) continue;
        qx[0] = q.x0; qx[1] = q.x1; qx[2] = q.x2; qx[3] = q.x3;
        qz[0] = q.z0; qz[1] = q.z1; qz[2] = q.z2; qz[3] = q.z3;
        if (pointToPolygonSignedDistXZ(x, z, qx, qz) <= dilationM) {
          return true;
        }
      }
    }
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((z + half) * invCell)));
    const rs = rBuckets[r * gridDim + c];
    if (!rs) return false;
    for (let i = 0; i < rs.length; i++) {
      const s = rs[i];
      if (excludeOsmIds.includes(s.osmId)) continue;
      let t = ((x - s.ax) * s.vx + (z - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = x - (s.ax + s.vx * t);
      const dz = z - (s.az + s.vz * t);
      if (dx * dx + dz * dz < s.padSq) return true;
    }
    return false;
  };
}

/**
 * Splits retaining wall polylines wherever they cross another vehicular road, junction, or
 * sidewalk footprint dilated by 0.5 m. Keeps sub-runs >= 1.5 m with clean open endpoints.
 */
function clipWallPolylinesAgainstSurfaces(
  polylines: ReadonlyArray<RetainingWallPolyline>,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  dilationM = 0.5,
  corridorInfo?: CorridorAnalysisResult | null
): {
  polylines: RetainingWallPolyline[];
  hitsSurface: (x: number, z: number, excludeOsmIds: ReadonlyArray<number>) => boolean;
} {
  const hitsSurface = buildWallSurfaceClipChecker(profiles, junctions, tileSizeM, dilationM, corridorInfo);
  if (polylines.length === 0) return { polylines: [], hitsSurface };
  const out: RetainingWallPolyline[] = [];

  for (let pi = 0; pi < polylines.length; pi++) {
    const wp = polylines[pi];
    const n = wp.xs.length;
    if (n < 2) continue;

    // Resample each segment at <= 1.0 m so thin surface crossings are always caught cleanly
    interface SamplePt { x: number; z: number; nx: number; nz: number; yt: number; yb: number; blocked: boolean }
    const samples: SamplePt[] = [];
    for (let i = 0; i < n; i++) {
      const blocked = hitsSurface(wp.xs[i], wp.zs[i], wp.sourceRoadOsmIds);
      samples.push({
        x: wp.xs[i], z: wp.zs[i],
        nx: wp.nxs[i], nz: wp.nzs[i],
        yt: wp.yTops[i], yb: wp.yBots[i],
        blocked,
      });
      if (i < n - 1) {
        const len = Math.hypot(wp.xs[i + 1] - wp.xs[i], wp.zs[i + 1] - wp.zs[i]);
        const steps = Math.ceil(len / 1.0);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const x = wp.xs[i] + (wp.xs[i + 1] - wp.xs[i]) * t;
          const z = wp.zs[i] + (wp.zs[i + 1] - wp.zs[i]) * t;
          const nx = wp.nxs[i] + (wp.nxs[i + 1] - wp.nxs[i]) * t;
          const nz = wp.nzs[i] + (wp.nzs[i + 1] - wp.nzs[i]) * t;
          const nl = Math.hypot(nx, nz) || 1;
          samples.push({
            x, z,
            nx: nx / nl, nz: nz / nl,
            yt: wp.yTops[i] + (wp.yTops[i + 1] - wp.yTops[i]) * t,
            yb: wp.yBots[i] + (wp.yBots[i + 1] - wp.yBots[i]) * t,
            blocked: hitsSurface(x, z, wp.sourceRoadOsmIds),
          });
        }
      }
    }

    let anyBlocked = false;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].blocked) { anyBlocked = true; break; }
    }
    if (!anyBlocked) {
      out.push(wp);
      continue;
    }

    let run: SamplePt[] = [];
    const flushRun = () => {
      if (run.length < 2) { run = []; return; }
      let len = 0;
      for (let i = 1; i < run.length; i++) {
        len += Math.hypot(run[i].x - run[i - 1].x, run[i].z - run[i - 1].z);
      }
      if (len >= RETAINING_WALL_MIN_LENGTH_M) {
        const m = run.length;
        const xs = new Float32Array(m);
        const zs = new Float32Array(m);
        const nxs = new Float32Array(m);
        const nzs = new Float32Array(m);
        const yTops = new Float32Array(m);
        const yBots = new Float32Array(m);
        for (let i = 0; i < m; i++) {
          xs[i] = run[i].x; zs[i] = run[i].z;
          nxs[i] = run[i].nx; nzs[i] = run[i].nz;
          yTops[i] = run[i].yt; yBots[i] = run[i].yb;
        }
        out.push({
          kind: wp.kind,
          closed: false,
          xs, zs, nxs, nzs, yTops, yBots,
          lengthM: len,
          sourceRoadOsmIds: wp.sourceRoadOsmIds,
        });
      }
      run = [];
    };

    for (let i = 0; i < samples.length; i++) {
      if (samples[i].blocked) {
        flushRun();
      } else {
        run.push(samples[i]);
      }
    }
    flushRun();
  }

  return { polylines: out, hitsSurface };
}

/**
 * Clips `roadClass === 4` service roads whose free endpoint (no junction) ends inside a
 * building footprint polygon so the service road stops cleanly at the building edge.
 */
function clipServiceRoadsAtBuildings(
  runs: Array<{
    road: RenderRoad;
    startJunction: ComputedJunction | null;
    startLeg: unknown;
    endJunction: ComputedJunction | null;
    endLeg: unknown;
    consumed: boolean;
  }>,
  buildings: ReadonlyArray<TileBuilding> | undefined
): void {
  if (!buildings || buildings.length === 0) return;
  const polys: Array<{ xs: Float32Array; zs: Float32Array; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  for (let i = 0; i < buildings.length; i++) {
    const dm = buildings[i].polyDm;
    const n = Math.floor(dm.length / 2);
    if (n < 3) continue;
    const xs = new Float32Array(n);
    const zs = new Float32Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = dm[k * 2] * 0.1;
      const z = dm[k * 2 + 1] * 0.1;
      xs[k] = x; zs[k] = z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    polys.push({ xs, zs, minX, maxX, minZ, maxZ });
  }
  if (polys.length === 0) return;

  const isInsideAnyBuilding = (x: number, z: number): boolean => {
    for (let i = 0; i < polys.length; i++) {
      const p = polys[i];
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (pointInPolyXZ(x, z, p.xs, p.zs)) return true;
    }
    return false;
  };

  for (let ri = 0; ri < runs.length; ri++) {
    const run = runs[ri];
    if (run.consumed || run.road.roadClass !== 4 || run.road.tunnel || run.road.bridge) continue;
    const pts = run.road.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;
    const xs: number[] = [];
    const zs: number[] = [];
    for (let k = 0; k < n; k++) {
      xs.push(pts[k * 2] * 0.1);
      zs.push(pts[k * 2 + 1] * 0.1);
    }
    let modified = false;

    // Trim free end inside building
    if (!run.endJunction && xs.length >= 2 && isInsideAnyBuilding(xs[xs.length - 1], zs[zs.length - 1])) {
      while (xs.length >= 2 && isInsideAnyBuilding(xs[xs.length - 1], zs[zs.length - 1])) {
        const last = xs.length - 1;
        if (!isInsideAnyBuilding(xs[last - 1], zs[last - 1])) {
          // Binary search boundary crossing between last-1 (outside) and last (inside)
          let lo = 0, hi = 1;
          for (let it = 0; it < 8; it++) {
            const mid = 0.5 * (lo + hi);
            const mx = xs[last - 1] + (xs[last] - xs[last - 1]) * mid;
            const mz = zs[last - 1] + (zs[last] - zs[last - 1]) * mid;
            if (isInsideAnyBuilding(mx, mz)) hi = mid;
            else lo = mid;
          }
          xs[last] = xs[last - 1] + (xs[last] - xs[last - 1]) * lo;
          zs[last] = zs[last - 1] + (zs[last] - zs[last - 1]) * lo;
          modified = true;
          break;
        }
        xs.pop();
        zs.pop();
        modified = true;
      }
    }

    // Trim free start inside building
    if (!run.startJunction && xs.length >= 2 && isInsideAnyBuilding(xs[0], zs[0])) {
      while (xs.length >= 2 && isInsideAnyBuilding(xs[0], zs[0])) {
        if (!isInsideAnyBuilding(xs[1], zs[1])) {
          let lo = 0, hi = 1;
          for (let it = 0; it < 8; it++) {
            const mid = 0.5 * (lo + hi);
            const mx = xs[1] + (xs[0] - xs[1]) * mid;
            const mz = zs[1] + (zs[0] - zs[1]) * mid;
            if (isInsideAnyBuilding(mx, mz)) hi = mid;
            else lo = mid;
          }
          xs[0] = xs[1] + (xs[0] - xs[1]) * lo;
          zs[0] = zs[1] + (zs[0] - zs[1]) * lo;
          modified = true;
          break;
        }
        xs.shift();
        zs.shift();
        modified = true;
      }
    }

    if (!modified) continue;
    let remLen = 0;
    for (let k = 1; k < xs.length; k++) remLen += Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]);
    if (xs.length < 2 || (remLen < 3.0 && !(run.startJunction && run.endJunction))) {
      run.consumed = true;
      continue;
    }
    const nextDm: number[] = new Array(xs.length * 2);
    for (let k = 0; k < xs.length; k++) {
      nextDm[k * 2] = Math.round(xs[k] * 10);
      nextDm[k * 2 + 1] = Math.round(zs[k] * 10);
    }
    run.road = { ...run.road, ptsDm: nextDm };
  }
}

function buildRetainingWallsMeshFromPolylines(
  polylines: ReadonlyArray<RetainingWallPolyline>,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  surfaceCheckFn?: ((x: number, z: number, excludeOsmIds: ReadonlyArray<number>, y?: number) => boolean) | null,
  sanitizeWingWalls = false
): { geometry: RawNonIndexedGeometryData | null; segments: RetainingWallSegment[] } {
  if (polylines.length === 0) return { geometry: null, segments: [] };
  const buf = makeLayerBuf();
  const segments: RetainingWallSegment[] = [];
  const cos30 = Math.cos(RETAINING_WALL_WING_ANGLE_RAD);
  const sin30 = Math.sin(RETAINING_WALL_WING_ANGLE_RAD);

  const wingHitsSurface = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    excl: ReadonlyArray<number>,
    refY?: number
  ): boolean => {
    if (!surfaceCheckFn) return false;
    for (let s = 1; s <= 4; s++) {
      const t = s / 4;
      if (surfaceCheckFn(ax + (bx - ax) * t, az + (bz - az) * t, excl, refY)) return true;
    }
    return false;
  };

  const resolveWingTip = (
    kind: 'cut' | 'fill',
    yBotEnd: number,
    yTopEnd: number,
    tipGround: number
  ): { tipBot: number; tipTop: number } | null => {
    if (!sanitizeWingWalls) {
      return {
        tipTop: tipGround + RETAINING_WALL_WING_TIP_H_M,
        tipBot: Math.min(tipGround, yBotEnd) - RETAINING_WALL_FOOT_BURY_M,
      };
    }
    const wallH = yTopEnd - yBotEnd;
    if (kind === 'cut') {
      // Cut wing must enter rising ground above the road base, never stick out over empty air.
      if (tipGround < yBotEnd + RETAINING_WALL_FOOT_BURY_M + 0.25) return null;
    } else {
      // Fill wing must not plunge off a cliff far below the wall's base.
      if (tipGround < yBotEnd - 0.5) return null;
    }
    const tipBot = Math.max(yBotEnd - 0.5, Math.min(tipGround - RETAINING_WALL_FOOT_BURY_M, yBotEnd));
    const tipTop = Math.min(yTopEnd, Math.max(tipBot + 0.3, tipGround + RETAINING_WALL_WING_TIP_H_M));
    if (Math.max(yTopEnd, tipTop) - Math.min(yBotEnd, tipBot) > wallH + 1.0) return null;
    return { tipBot, tipTop };
  };

  const halfTile = tileSizeM * 0.5;
  const isBorderEnd = (x: number, z: number): boolean =>
    Math.abs(x) >= halfTile - 1.5 || Math.abs(z) >= halfTile - 1.5;
  const tipHitsBorder = (x: number, z: number): boolean =>
    Math.abs(x) >= halfTile - 1.5 || Math.abs(z) >= halfTile - 1.5;

  for (let pi = 0; pi < polylines.length; pi++) {
    const wp = polylines[pi];
    const n = wp.xs.length;
    if (n < 2) continue;

    // Emit optional start wing wall ONLY at true interior ends (never at tile borders or crossing surfaces)
    if (!wp.closed) {
      const x0 = wp.xs[0], z0 = wp.zs[0];
      const x1 = wp.xs[1], z1 = wp.zs[1];
      const dx = x0 - x1, dz = z0 - z1;
      const dLen = Math.hypot(dx, dz) || 1;
      const tx = dx / dLen, tz = dz / dLen;
      const nx0 = wp.nxs[0], nz0 = wp.nzs[0];
      const wDirX = tx * cos30 + nx0 * sin30;
      const wDirZ = tz * cos30 + nz0 * sin30;
      const wLen = Math.hypot(wDirX, wDirZ) || 1;
      const tipX = x0 + (wDirX / wLen) * RETAINING_WALL_WING_LEN_M;
      const tipZ = z0 + (wDirZ / wLen) * RETAINING_WALL_WING_LEN_M;
      const startRefY = sanitizeWingWalls && wp.isTrench ? wp.yBots[0] + RETAINING_WALL_FOOT_BURY_M : undefined;
      if (
        !isBorderEnd(x0, z0) &&
        !tipHitsBorder(tipX, tipZ) &&
        !wingHitsSurface(x0, z0, tipX, tipZ, wp.sourceRoadOsmIds, startRefY)
      ) {
        const tipGround = sampleLocalTileHeightY(gradedGrid, tileSizeM, tipX, tipZ);
        const wing = resolveWingTip(wp.kind, wp.yBots[0], wp.yTops[0], tipGround);
        if (wing) {
          const { tipBot, tipTop } = wing;
          appendContinuousWallSegment(
            buf,
            tipX, tipZ, tipBot, tipTop, nx0, nz0, -RETAINING_WALL_WING_LEN_M * 0.5,
            x0, z0, wp.yBots[0], wp.yTops[0], nx0, nz0, 0
          );
          segments.push({
            ax: tipX, az: tipZ, bx: x0, bz: z0,
            yBot: Math.min(tipBot, wp.yBots[0]),
            yTop: Math.max(tipTop, wp.yTops[0]),
            kind: wp.kind,
            polylineIndex: pi,
            isWingWall: true,
          });
        }
      }
    }

    // Main continuous wall polyline
    let arcDist = 0;
    for (let i = 0; i < n - 1; i++) {
      const ax = wp.xs[i], az = wp.zs[i];
      const bx = wp.xs[i + 1], bz = wp.zs[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      const uA = arcDist * 0.5;
      arcDist += segLen;
      const uB = arcDist * 0.5;
      const yBotA = wp.yBots[i];
      const yBotB = wp.yBots[i + 1];
      const yTopA = wp.yTops[i];
      const yTopB = wp.yTops[i + 1];
      appendContinuousWallSegment(
        buf,
        ax, az, yBotA, yTopA, wp.nxs[i], wp.nzs[i], uA,
        bx, bz, yBotB, yTopB, wp.nxs[i + 1], wp.nzs[i + 1], uB
      );
      segments.push({
        ax, az, bx, bz,
        yBot: Math.min(yBotA, yBotB),
        yTop: Math.max(yTopA, yTopB),
        kind: wp.kind,
        polylineIndex: pi,
      });
    }

    // Emit optional end wing wall ONLY at true interior ends (never at tile borders or crossing surfaces)
    if (!wp.closed) {
      const last = n - 1;
      const x0 = wp.xs[last], z0 = wp.zs[last];
      const x1 = wp.xs[last - 1], z1 = wp.zs[last - 1];
      const dx = x0 - x1, dz = z0 - z1;
      const dLen = Math.hypot(dx, dz) || 1;
      const tx = dx / dLen, tz = dz / dLen;
      const nxL = wp.nxs[last], nzL = wp.nzs[last];
      const wDirX = tx * cos30 + nxL * sin30;
      const wDirZ = tz * cos30 + nzL * sin30;
      const wLen = Math.hypot(wDirX, wDirZ) || 1;
      const tipX = x0 + (wDirX / wLen) * RETAINING_WALL_WING_LEN_M;
      const tipZ = z0 + (wDirZ / wLen) * RETAINING_WALL_WING_LEN_M;
      const endRefY = sanitizeWingWalls && wp.isTrench ? wp.yBots[last] + RETAINING_WALL_FOOT_BURY_M : undefined;
      if (
        !isBorderEnd(x0, z0) &&
        !tipHitsBorder(tipX, tipZ) &&
        !wingHitsSurface(x0, z0, tipX, tipZ, wp.sourceRoadOsmIds, endRefY)
      ) {
        const tipGround = sampleLocalTileHeightY(gradedGrid, tileSizeM, tipX, tipZ);
        const wing = resolveWingTip(wp.kind, wp.yBots[last], wp.yTops[last], tipGround);
        if (wing) {
          const { tipBot, tipTop } = wing;
          const uEnd = arcDist * 0.5;
          appendContinuousWallSegment(
            buf,
            x0, z0, wp.yBots[last], wp.yTops[last], nxL, nzL, uEnd,
            tipX, tipZ, tipBot, tipTop, nxL, nzL, uEnd + RETAINING_WALL_WING_LEN_M * 0.5
          );
          segments.push({
            ax: x0, az: z0, bx: tipX, bz: tipZ,
            yBot: Math.min(tipBot, wp.yBots[last]),
            yTop: Math.max(tipTop, wp.yTops[last]),
            kind: wp.kind,
            polylineIndex: pi,
            isWingWall: true,
          });
        }
      }
    }
  }

  return { geometry: finalizeLayerBuf(buf), segments };
}

const SKIRT_MIN_CLEARANCE_M = 0.05;

function appendConformedRoadRibbon(
  buf: ArchLayerBuffer,
  prof: ConformedRoadProfile,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  gradedGrid?: DecodedHeightGrid,
  binding?: ProfileEndpointBinding,
  pedClipFn?: ((x: number, z: number) => boolean) | null,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  leftInterior?: Uint8Array | null,
  rightInterior?: Uint8Array | null,
  bridgePillars?: ReadonlyArray<BridgePillarSpec> | null,
  bridgeSidewalkBuf?: ArchLayerBuffer | null,
  bridgeConcreteBuf?: ArchLayerBuffer | null,
  bridgeMarkingsBuf?: ArchLayerBuffer | null,
  bridgeJoinedStart = false,
  bridgeJoinedEnd = false,
  smoothSkirts = false
): void {
  const { road, isBridge, halfW, count, xs, zs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, leftYs, rightYs, dists, nxs, nys, nzs } = prof;
  const tint = road.roadClass <= 1 ? 0.94 : road.roadClass === 5 ? 1.18 : 1.0;
  const skirtTint = tint * 0.76;
  const terrainGrid = gradedGrid ?? grid;
  const hasStartJ = Boolean(binding?.startJunction && binding?.startLeg);
  const hasEndJ = Boolean(binding?.endJunction && binding?.endLeg);
  const clipPedestrian = !isBridge && road.roadClass > MAX_VEHICULAR_ROAD_CLASS && pedClipFn != null;

  for (let i = 0; i < count - 1; i++) {
    const lx0 = xs[i] + lOffX[i];
    const lz0 = zs[i] + lOffZ[i];
    const rx0 = xs[i] + rOffX[i];
    const rz0 = zs[i] + rOffZ[i];
    const ly0 = leftYs[i];
    const ry0 = rightYs[i];

    const lx1 = xs[i + 1] + lOffX[i + 1];
    const lz1 = zs[i + 1] + lOffZ[i + 1];
    const rx1 = xs[i + 1] + rOffX[i + 1];
    const rz1 = zs[i + 1] + rOffZ[i + 1];
    const ly1 = leftYs[i + 1];
    const ry1 = rightYs[i + 1];

    // Pedestrian ribbons (roadClass 5) are never drawn inside vehicular roadways or junction polygons
    if (clipPedestrian) {
      let blocked = false;
      const segLen = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
      const steps = Math.max(2, Math.ceil(segLen / 1.5));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const clx = lx0 + (lx1 - lx0) * t;
        const clz = lz0 + (lz1 - lz0) * t;
        const crx = rx0 + (rx1 - rx0) * t;
        const crz = rz0 + (rz1 - rz0) * t;
        const cmx = 0.5 * (clx + crx);
        const cmz = 0.5 * (clz + crz);
        if (pedClipFn(clx, clz) || pedClipFn(crx, crz) || pedClipFn(cmx, cmz)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
    }

    const v0 = dists[i] / 10;
    const v1 = dists[i + 1] / 10;

    const n0x = nxs[i];
    const n0y = nys[i];
    const n0z = nzs[i];
    const n1x = nxs[i + 1];
    const n1y = nys[i + 1];
    const n1z = nzs[i + 1];

    // Continuous mitered road deck with smooth slope-aligned normals (no outer gaps, no inner z-fighting)
    pushTriSmooth(
      buf,
      lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
      lx1, ly1, lz1, n1x, n1y, n1z, 0, v1,
      rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
      tint, tint, tint
    );
    pushTriSmooth(
      buf,
      lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
      rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
      rx0, ry0, rz0, n0x, n0y, n0z, 1, v0,
      tint, tint, tint
    );

    if (isBridge) {
      const swOut = bridgeSidewalkBuf ?? buf;
      const concOut = bridgeConcreteBuf ?? buf;
      const deckThick = BRIDGE_DECK_THICKNESS_M;
      const dx = xs[i + 1] - xs[i];
      const dz = zs[i + 1] - zs[i];
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const pnX = -dirZ;
      const pnZ = dirX;
      const bridgeSwW = road.roadClass >= 1 && road.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M : 0.0;
      const parapetThick = BRIDGE_PARAPET_THICKNESS_M;
      const parapetH = BRIDGE_PARAPET_HEIGHT_M;
      const lswX0 = lx0 + perpX[i] * bridgeSwW;
      const lswZ0 = lz0 + perpZ[i] * bridgeSwW;
      const lswX1 = lx1 + perpX[i + 1] * bridgeSwW;
      const lswZ1 = lz1 + perpZ[i + 1] * bridgeSwW;
      const rswX0 = rx0 - perpX[i] * bridgeSwW;
      const rswZ0 = rz0 - perpZ[i] * bridgeSwW;
      const rswX1 = rx1 - perpX[i + 1] * bridgeSwW;
      const rswZ1 = rz1 - perpZ[i + 1] * bridgeSwW;
      const lpOutX0 = lswX0 + perpX[i] * parapetThick;
      const lpOutZ0 = lswZ0 + perpZ[i] * parapetThick;
      const lpOutX1 = lswX1 + perpX[i + 1] * parapetThick;
      const lpOutZ1 = lswZ1 + perpZ[i + 1] * parapetThick;
      const rpOutX0 = rswX0 - perpX[i] * parapetThick;
      const rpOutZ0 = rswZ0 - perpZ[i] * parapetThick;
      const rpOutX1 = rswX1 - perpX[i + 1] * parapetThick;
      const rpOutZ1 = rswZ1 - perpZ[i + 1] * parapetThick;

      // Painted lane markings on bridge deck (white edge lines + yellow dashed centerline)
      if (bridgeMarkingsBuf && road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && halfW >= 2.2) {
        const edgeInset = Math.min(0.28, halfW * 0.08);
        const lineW = 0.14;
        const mLift = 0.025;
        const emitStrip = (off0: number, off1: number, rC: number, gC: number, bC: number, tA: number, tB: number) => {
          const sx0 = xs[i] + (xs[i + 1] - xs[i]) * tA;
          const sz0 = zs[i] + (zs[i + 1] - zs[i]) * tA;
          const sx1 = xs[i] + (xs[i + 1] - xs[i]) * tB;
          const sz1 = zs[i] + (zs[i + 1] - zs[i]) * tB;
          const lOffAt0 = lOffX[i] * (1 - tA) + lOffX[i + 1] * tA;
          const lOffZAt0 = lOffZ[i] * (1 - tA) + lOffZ[i + 1] * tA;
          const lOffAt1 = lOffX[i] * (1 - tB) + lOffX[i + 1] * tB;
          const lOffZAt1 = lOffZ[i] * (1 - tB) + lOffZ[i + 1] * tB;
          const pFrac0 = off0 / halfW;
          const pFrac1 = off1 / halfW;
          const yA0 = (ly0 * (1 - tA) + ly1 * tA) * 0.5 + (ry0 * (1 - tA) + ry1 * tA) * 0.5 + mLift;
          const yB0 = (ly0 * (1 - tB) + ly1 * tB) * 0.5 + (ry0 * (1 - tB) + ry1 * tB) * 0.5 + mLift;
          const ax = sx0 + lOffAt0 * pFrac0, az = sz0 + lOffZAt0 * pFrac0;
          const bx = sx0 + lOffAt0 * pFrac1, bz = sz0 + lOffZAt0 * pFrac1;
          const cx = sx1 + lOffAt1 * pFrac1, cz = sz1 + lOffZAt1 * pFrac1;
          const dxp = sx1 + lOffAt1 * pFrac0, dzp = sz1 + lOffZAt1 * pFrac0;
          pushTriSmooth(bridgeMarkingsBuf, ax, yA0, az, n0x, n0y, n0z, 0, v0, bx, yA0, bz, n0x, n0y, n0z, 1, v0, cx, yB0, cz, n1x, n1y, n1z, 1, v1, rC, gC, bC);
          pushTriSmooth(bridgeMarkingsBuf, ax, yA0, az, n0x, n0y, n0z, 0, v0, cx, yB0, cz, n1x, n1y, n1z, 1, v1, dxp, yB0, dzp, n1x, n1y, n1z, 0, v1, rC, gC, bC);
        };
        const edgeOff = halfW - edgeInset;
        // White solid edge lines
        emitStrip(edgeOff - lineW, edgeOff, 0.92, 0.92, 0.90, 0, 1);
        emitStrip(-edgeOff, -edgeOff + lineW, 0.92, 0.92, 0.90, 0, 1);
        // Yellow dashed centerline (every 6 m: 3 m dash, 3 m gap)
        if (halfW >= 2.8) {
          const d0 = dists[i];
          const d1 = dists[i + 1];
          const period = 6.0;
          const dashLen = 3.0;
          const cColR = road.oneway === 0 ? 0.95 : 0.92;
          const cColG = road.oneway === 0 ? 0.78 : 0.92;
          const cColB = road.oneway === 0 ? 0.16 : 0.90;
          let dashStart = Math.floor(d0 / period) * period;
          while (dashStart < d1) {
            const sA = Math.max(d0, dashStart);
            const sB = Math.min(d1, dashStart + dashLen);
            if (sB - sA > 0.15) {
              emitStrip(-lineW * 0.55, lineW * 0.55, cColR, cColG, cColB, (sA - d0) / (d1 - d0 || 1), (sB - d0) / (d1 - d0 || 1));
            }
            dashStart += period;
          }
        }
      }

      const skipLeftSwP = smoothSkirts && leftInterior != null && leftInterior[i] === 1;
      const skipRightSwP = smoothSkirts && rightInterior != null && rightInterior[i] === 1;
      // Deck underside soffit (kept on bridgeBuf; downward normals are valid on bridges).
      // Pull the soffit edge back to the carriageway edge when the outer sidewalk/parapet is suppressed.
      const soffitLX0 = skipLeftSwP ? lx0 : lswX0;
      const soffitLZ0 = skipLeftSwP ? lz0 : lswZ0;
      const soffitLX1 = skipLeftSwP ? lx1 : lswX1;
      const soffitLZ1 = skipLeftSwP ? lz1 : lswZ1;
      const soffitRX0 = skipRightSwP ? rx0 : rswX0;
      const soffitRZ0 = skipRightSwP ? rz0 : rswZ0;
      const soffitRX1 = skipRightSwP ? rx1 : rswX1;
      const soffitRZ1 = skipRightSwP ? rz1 : rswZ1;
      pushTri(buf, soffitRX0, ry0 - deckThick, soffitRZ0, soffitRX1, ry1 - deckThick, soffitRZ1, soffitLX1, ly1 - deckThick, soffitLZ1, 0, -1, 0, 0, v0, 0, v1, 1, v1, 0.68, 0.69, 0.70);
      pushTri(buf, soffitRX0, ry0 - deckThick, soffitRZ0, soffitLX1, ly1 - deckThick, soffitLZ1, soffitLX0, ly0 - deckThick, soffitLZ0, 0, -1, 0, 0, v0, 0, v1, 1, v0, 0.68, 0.69, 0.70);

      // Integrated raised bridge sidewalks (roadClass <= 3) rendered with sidewalk material
      const curbH = bridgeSwW > 0 ? SIDEWALK_CURB_HEIGHT_M : 0.0;
      const swV0 = smoothSkirts ? dists[i] / 4 : v0;
      const swV1 = smoothSkirts ? dists[i + 1] / 4 : v1;
      const swOuterU = smoothSkirts ? 0.5 * (bridgeSwW / SIDEWALK_WIDTH_M) : 0.45;
      const swR = smoothSkirts ? 0.96 : 0.94;
      const swG = smoothSkirts ? 0.94 : 0.92;
      const swB = smoothSkirts ? 0.90 : 0.88;
      if (bridgeSwW > 0) {
        if (!skipLeftSwP) {
          pushTri(swOut, lswX0, ly0 + curbH, lswZ0, lswX1, ly1 + curbH, lswZ1, lx1, ly1 + curbH, lz1, 0, 1, 0, 0, swV0, 0, swV1, swOuterU, swV1, swR, swG, swB);
          pushTri(swOut, lswX0, ly0 + curbH, lswZ0, lx1, ly1 + curbH, lz1, lx0, ly0 + curbH, lz0, 0, 1, 0, 0, swV0, swOuterU, swV1, swOuterU, swV0, swR, swG, swB);
          pushTri(swOut, lx0, ly0, lz0, lx1, ly1 + curbH, lz1, lx1, ly1, lz1, -pnX, 0, -pnZ, 0, swV0, 0, swV1, 0.1, swV1, 0.78, 0.76, 0.73);
          pushTri(swOut, lx0, ly0, lz0, lx0, ly0 + curbH, lz0, lx1, ly1 + curbH, lz1, -pnX, 0, -pnZ, 0, swV0, 0.1, swV0, 0.1, swV1, 0.78, 0.76, 0.73);
        }
        if (!skipRightSwP) {
          pushTri(swOut, rx0, ry0 + curbH, rz0, rx1, ry1 + curbH, rz1, rswX1, ry1 + curbH, rswZ1, 0, 1, 0, 0, swV0, 0, swV1, swOuterU, swV1, swR, swG, swB);
          pushTri(swOut, rx0, ry0 + curbH, rz0, rswX1, ry1 + curbH, rswZ1, rswX0, ry0 + curbH, rswZ0, 0, 1, 0, 0, swV0, swOuterU, swV1, swOuterU, swV0, swR, swG, swB);
          pushTri(swOut, rx1, ry1, rz1, rx0, ry0 + curbH, rz0, rx0, ry0, rz0, pnX, 0, pnZ, 0, swV1, 0, swV0, 0.1, swV0, 0.78, 0.76, 0.73);
          pushTri(swOut, rx1, ry1, rz1, rx1, ry1 + curbH, rz1, rx0, ry0 + curbH, rz0, pnX, 0, pnZ, 0, swV1, 0.1, swV1, 0.1, swV0, 0.78, 0.76, 0.73);
        }
      }

      // Solid 3D concrete parapet walls + box girder fascia (both sides visible, outward normals)
      const pR = 0.85, pG = 0.84, pB = 0.81;
      const gR = 0.78, gG = 0.77, gB = 0.74;
      const pTopR = 0.90, pTopG = 0.89, pTopB = 0.86;
      const totalBridgeLen = dists[count - 1];
      const parapetRampLen = smoothSkirts ? Math.min(2.5, totalBridgeLen * 0.28) : 0;
      const evalParapetHAtDist = (d: number): number => {
        if (!smoothSkirts || parapetRampLen <= 0.05) return parapetH;
        let mul = 1;
        if (bridgeJoinedStart && d < parapetRampLen) {
          mul = Math.min(mul, smoothstep01(Math.max(0, d) / parapetRampLen));
        }
        if (bridgeJoinedEnd && totalBridgeLen - d < parapetRampLen) {
          mul = Math.min(mul, smoothstep01(Math.max(0, totalBridgeLen - d) / parapetRampLen));
        }
        return curbH + (parapetH - curbH) * mul;
      };
      const lerpP = (a: number, b: number, t: number) => a + (b - a) * t;
      const segD0 = dists[i];
      const segD1 = dists[i + 1];
      const hasRampOnSeg =
        smoothSkirts &&
        parapetRampLen > 0.05 &&
        ((bridgeJoinedStart && segD0 < parapetRampLen) ||
          (bridgeJoinedEnd && totalBridgeLen - segD1 < parapetRampLen));
      const pSteps = hasRampOnSeg ? Math.max(2, Math.min(6, Math.ceil((segD1 - segD0) / 0.65))) : 1;
      for (let ps = 0; ps < pSteps; ps++) {
        const t0 = ps / pSteps;
        const t1 = (ps + 1) / pSteps;
        const dA = lerpP(segD0, segD1, t0);
        const dB = lerpP(segD0, segD1, t1);
        const pH0 = evalParapetHAtDist(dA);
        const pH1 = evalParapetHAtDist(dB);
        const pv0 = lerpP(v0, v1, t0);
        const pv1 = lerpP(v0, v1, t1);
        const aLswX = lerpP(lswX0, lswX1, t0), aLswZ = lerpP(lswZ0, lswZ1, t0);
        const bLswX = lerpP(lswX0, lswX1, t1), bLswZ = lerpP(lswZ0, lswZ1, t1);
        const aLpOutX = lerpP(lpOutX0, lpOutX1, t0), aLpOutZ = lerpP(lpOutZ0, lpOutZ1, t0);
        const bLpOutX = lerpP(lpOutX0, lpOutX1, t1), bLpOutZ = lerpP(lpOutZ0, lpOutZ1, t1);
        const aRswX = lerpP(rswX0, rswX1, t0), aRswZ = lerpP(rswZ0, rswZ1, t0);
        const bRswX = lerpP(rswX0, rswX1, t1), bRswZ = lerpP(rswZ0, rswZ1, t1);
        const aRpOutX = lerpP(rpOutX0, rpOutX1, t0), aRpOutZ = lerpP(rpOutZ0, rpOutZ1, t0);
        const bRpOutX = lerpP(rpOutX0, rpOutX1, t1), bRpOutZ = lerpP(rpOutZ0, rpOutZ1, t1);
        const aLy = lerpP(ly0, ly1, t0), bLy = lerpP(ly0, ly1, t1);
        const aRy = lerpP(ry0, ry1, t0), bRy = lerpP(ry0, ry1, t1);

        // Left parapet: inner face (toward road), outer face (fascia down to soffit), top cap
        if (!skipLeftSwP) {
          pushTri(concOut, aLswX, aLy + curbH, aLswZ, aLswX, aLy + pH0, aLswZ, bLswX, bLy + pH1, bLswZ, -pnX, 0, -pnZ, 0, pv0, 0, pv0, 1, pv1, pR, pG, pB);
          pushTri(concOut, aLswX, aLy + curbH, aLswZ, bLswX, bLy + pH1, bLswZ, bLswX, bLy + curbH, bLswZ, -pnX, 0, -pnZ, 0, pv0, 1, pv1, 1, pv0, pR, pG, pB);
          pushTri(concOut, bLpOutX, bLy - deckThick, bLpOutZ, bLpOutX, bLy + pH1, bLpOutZ, aLpOutX, aLy + pH0, aLpOutZ, pnX, 0, pnZ, 0, pv1, 0, pv1, 1, pv0, gR, gG, gB);
          pushTri(concOut, bLpOutX, bLy - deckThick, bLpOutZ, aLpOutX, aLy + pH0, aLpOutZ, aLpOutX, aLy - deckThick, aLpOutZ, pnX, 0, pnZ, 0, pv1, 1, pv0, 1, pv0, gR, gG, gB);
          pushTri(concOut, aLpOutX, aLy + pH0, aLpOutZ, bLpOutX, bLy + pH1, bLpOutZ, bLswX, bLy + pH1, bLswZ, 0, 1, 0, 0, pv0, 0, pv1, 1, pv1, pTopR, pTopG, pTopB);
          pushTri(concOut, aLpOutX, aLy + pH0, aLpOutZ, bLswX, bLy + pH1, bLswZ, aLswX, aLy + pH0, aLswZ, 0, 1, 0, 0, pv0, 1, pv1, 1, pv0, pTopR, pTopG, pTopB);
        }
        // Right parapet: inner face (toward road), outer face (fascia down to soffit), top cap
        if (!skipRightSwP) {
          pushTri(concOut, bRswX, bRy + curbH, bRswZ, bRswX, bRy + pH1, bRswZ, aRswX, aRy + pH0, aRswZ, pnX, 0, pnZ, 0, pv1, 0, pv1, 1, pv0, pR, pG, pB);
          pushTri(concOut, bRswX, bRy + curbH, bRswZ, aRswX, aRy + pH0, aRswZ, aRswX, aRy + curbH, aRswZ, pnX, 0, pnZ, 0, pv1, 1, pv0, 1, pv0, pR, pG, pB);
          pushTri(concOut, aRpOutX, aRy - deckThick, aRpOutZ, aRpOutX, aRy + pH0, aRpOutZ, bRpOutX, bRy + pH1, bRpOutZ, -pnX, 0, -pnZ, 0, pv0, 0, pv0, 1, pv1, gR, gG, gB);
          pushTri(concOut, aRpOutX, aRy - deckThick, aRpOutZ, bRpOutX, bRy + pH1, bRpOutZ, bRpOutX, bRy - deckThick, bRpOutZ, -pnX, 0, -pnZ, 0, pv0, 1, pv1, 1, pv0, gR, gG, gB);
          pushTri(concOut, aRswX, aRy + pH0, aRswZ, bRswX, bRy + pH1, bRswZ, bRpOutX, bRy + pH1, bRpOutZ, 0, 1, 0, 0, pv0, 0, pv1, 1, pv1, pTopR, pTopG, pTopB);
          pushTri(concOut, aRswX, aRy + pH0, aRswZ, bRpOutX, bRy + pH1, bRpOutZ, aRpOutX, aRy + pH0, aRpOutZ, 0, 1, 0, 0, pv0, 1, pv1, 1, pv0, pTopR, pTopG, pTopB);
        }
      }

      // Solid end caps at free abutments (suppress at joined bridge mouths or open co-level sides so lanes stay open)
      if (i === 0 && !bridgeJoinedStart) {
        if (!skipLeftSwP) {
          pushTri(concOut, lswX0, ly0 - deckThick, lswZ0, lpOutX0, ly0 - deckThick, lpOutZ0, lpOutX0, ly0 + parapetH, lpOutZ0, -dirX, 0, -dirZ, 0, 0, 1, 0, 1, 1, gR, gG, gB);
          pushTri(concOut, lswX0, ly0 - deckThick, lswZ0, lpOutX0, ly0 + parapetH, lpOutZ0, lswX0, ly0 + parapetH, lswZ0, -dirX, 0, -dirZ, 0, 0, 1, 1, 0, 1, gR, gG, gB);
        }
        if (!skipRightSwP) {
          pushTri(concOut, rpOutX0, ry0 - deckThick, rpOutZ0, rswX0, ry0 - deckThick, rswZ0, rswX0, ry0 + parapetH, rswZ0, -dirX, 0, -dirZ, 0, 0, 1, 0, 1, 1, gR, gG, gB);
          pushTri(concOut, rpOutX0, ry0 - deckThick, rpOutZ0, rswX0, ry0 + parapetH, rswZ0, rpOutX0, ry0 + parapetH, rpOutZ0, -dirX, 0, -dirZ, 0, 0, 1, 1, 0, 1, gR, gG, gB);
        }
      }
      if (i === count - 2 && !bridgeJoinedEnd) {
        if (!skipLeftSwP) {
          pushTri(concOut, lpOutX1, ly1 - deckThick, lpOutZ1, lswX1, ly1 - deckThick, lswZ1, lswX1, ly1 + parapetH, lswZ1, dirX, 0, dirZ, 0, 0, 1, 0, 1, 1, gR, gG, gB);
          pushTri(concOut, lpOutX1, ly1 - deckThick, lpOutZ1, lswX1, ly1 + parapetH, lswZ1, lpOutX1, ly1 + parapetH, lpOutZ1, dirX, 0, dirZ, 0, 0, 1, 1, 0, 1, gR, gG, gB);
        }
        if (!skipRightSwP) {
          pushTri(concOut, rswX1, ry1 - deckThick, rswZ1, rpOutX1, ry1 - deckThick, rpOutZ1, rpOutX1, ry1 + parapetH, rpOutZ1, dirX, 0, dirZ, 0, 0, 1, 0, 1, 1, gR, gG, gB);
          pushTri(concOut, rswX1, ry1 - deckThick, rswZ1, rpOutX1, ry1 + parapetH, rpOutZ1, rswX1, ry1 + parapetH, rswZ1, dirX, 0, dirZ, 0, 0, 1, 1, 0, 1, gR, gG, gB);
        }
      }
    } else {
      // Cut-and-fill shoulder skirts drawn ONLY where roadway is > 5 cm above terrain,
      // capped at <= 0.40 m tall, and NEVER on edges touching a junction mouth or retaining wall.
      const touchJ = (hasStartJ && i === 0) || (hasEndJ && i === count - 2);
      const tL0 = sampleLocalTileHeightY(terrainGrid, tileSizeM, lx0, lz0);
      const tL1 = sampleLocalTileHeightY(terrainGrid, tileSizeM, lx1, lz1);
      const tR0 = sampleLocalTileHeightY(terrainGrid, tileSizeM, rx0, rz0);
      const tR1 = sampleLocalTileHeightY(terrainGrid, tileSizeM, rx1, rz1);

      const swPad = road.roadClass >= 1 && road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
      const leftNearWall =
        nearWallFn != null &&
        (nearWallFn(lx0, lz0) ||
          nearWallFn(lx1, lz1) ||
          nearWallFn(0.5 * (lx0 + lx1), 0.5 * (lz0 + lz1)) ||
          (swPad > 0 &&
            (nearWallFn(lx0 + perpX[i] * swPad, lz0 + perpZ[i] * swPad) ||
              nearWallFn(lx1 + perpX[i + 1] * swPad, lz1 + perpZ[i + 1] * swPad) ||
              nearWallFn(
                0.5 * (lx0 + perpX[i] * swPad + lx1 + perpX[i + 1] * swPad),
                0.5 * (lz0 + perpZ[i] * swPad + lz1 + perpZ[i + 1] * swPad)
              ))));
      const rightNearWall =
        nearWallFn != null &&
        (nearWallFn(rx0, rz0) ||
          nearWallFn(rx1, rz1) ||
          nearWallFn(0.5 * (rx0 + rx1), 0.5 * (rz0 + rz1)) ||
          (swPad > 0 &&
            (nearWallFn(rx0 - perpX[i] * swPad, rz0 - perpZ[i] * swPad) ||
              nearWallFn(rx1 - perpX[i + 1] * swPad, rz1 - perpZ[i + 1] * swPad) ||
              nearWallFn(
                0.5 * (rx0 - perpX[i] * swPad + rx1 - perpX[i + 1] * swPad),
                0.5 * (rz0 - perpZ[i] * swPad + rz1 - perpZ[i + 1] * swPad)
              ))));

      const leftInt = Boolean(leftInterior && (leftInterior[i] || leftInterior[i + 1]));
      const rightInt = Boolean(rightInterior && (rightInterior[i] || rightInterior[i + 1]));
      const skipTouchJ = !smoothSkirts && touchJ;
      const skirtDropM = smoothSkirts ? Math.max(ROAD_SKIRT_DROP_M, 2.5) : ROAD_SKIRT_DROP_M;
      const emitLeftSkirt =
        !skipTouchJ && !leftNearWall && !leftInt && (ly0 - tL0 > SKIRT_MIN_CLEARANCE_M || ly1 - tL1 > SKIRT_MIN_CLEARANCE_M);
      const emitRightSkirt =
        !skipTouchJ && !rightNearWall && !rightInt && (ry0 - tR0 > SKIRT_MIN_CLEARANCE_M || ry1 - tR1 > SKIRT_MIN_CLEARANCE_M);

      if (emitLeftSkirt) {
        const lsx0 = lx0 + perpX[i] * ROAD_SKIRT_WIDTH_M;
        const lsz0 = lz0 + perpZ[i] * ROAD_SKIRT_WIDTH_M;
        const lsx1 = lx1 + perpX[i + 1] * ROAD_SKIRT_WIDTH_M;
        const lsz1 = lz1 + perpZ[i + 1] * ROAD_SKIRT_WIDTH_M;
        const lsy0 = Math.max(ly0 - skirtDropM, Math.min(ly0 - 0.05, tL0 - 0.15));
        const lsy1 = Math.max(ly1 - skirtDropM, Math.min(ly1 - 0.05, tL1 - 0.15));
        pushTri(buf, lsx0, lsy0, lsz0, lsx1, lsy1, lsz1, lx1, ly1, lz1, perpX[i] * 0.85, 0.52, perpZ[i] * 0.85, 0, v0, 0, v1, 0.12, v1, skirtTint, skirtTint, skirtTint);
        pushTri(buf, lsx0, lsy0, lsz0, lx1, ly1, lz1, lx0, ly0, lz0, perpX[i] * 0.85, 0.52, perpZ[i] * 0.85, 0, v0, 0.12, v1, 0.12, v0, skirtTint, skirtTint, skirtTint);
      }

      if (emitRightSkirt) {
        const rsx0 = rx0 - perpX[i] * ROAD_SKIRT_WIDTH_M;
        const rsz0 = rz0 - perpZ[i] * ROAD_SKIRT_WIDTH_M;
        const rsx1 = rx1 - perpX[i + 1] * ROAD_SKIRT_WIDTH_M;
        const rsz1 = rz1 - perpZ[i + 1] * ROAD_SKIRT_WIDTH_M;
        const rsy0 = Math.max(ry0 - skirtDropM, Math.min(ry0 - 0.05, tR0 - 0.15));
        const rsy1 = Math.max(ry1 - skirtDropM, Math.min(ry1 - 0.05, tR1 - 0.15));
        pushTri(buf, rx0, ry0, rz0, rx1, ry1, rz1, rsx1, rsy1, rsz1, -perpX[i] * 0.85, 0.52, -perpZ[i] * 0.85, 0.88, v0, 0.88, v1, 1, v1, skirtTint, skirtTint, skirtTint);
        pushTri(buf, rx0, ry0, rz0, rsx1, rsy1, rsz1, rsx0, rsy0, rsz0, -perpX[i] * 0.85, 0.52, -perpZ[i] * 0.85, 0.88, v0, 1, v1, 1, v0, skirtTint, skirtTint, skirtTint);
      }
    }
  }

  // Bridge support pillars computed strictly from approach-solved spans; stop strictly below the
  // lowest deck soffit across the pier-cap footprint so sloped piers never poke through the soffit or deck.
  if (isBridge && bridgePillars && bridgePillars.length > 0) {
    const concOut = bridgeConcreteBuf ?? buf;
    for (let i = 0; i < bridgePillars.length; i++) {
      const pl = bridgePillars[i];
      const capHW = pl.halfW * 1.35;
      // Estimate local longitudinal slope from the nearest profile segment to prevent downhill cap edges poking through.
      let bestDistSq = Infinity;
      let localSlope = 0;
      for (let s = 0; s < count - 1; s++) {
        const sx0 = xs[s];
        const sz0 = zs[s];
        const sdx = xs[s + 1] - sx0;
        const sdz = zs[s + 1] - sz0;
        const segLenSq = sdx * sdx + sdz * sdz;
        if (segLenSq < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((pl.x - sx0) * sdx + (pl.z - sz0) * sdz) / segLenSq));
        const px = sx0 + sdx * t;
        const pz = sz0 + sdz * t;
        const dSq = (pl.x - px) * (pl.x - px) + (pl.z - pz) * (pl.z - pz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          const segLen = Math.sqrt(segLenSq);
          const y0 = 0.5 * (leftYs[s] + rightYs[s]);
          const y1 = 0.5 * (leftYs[s + 1] + rightYs[s + 1]);
          localSlope = Math.abs(y1 - y0) / segLen;
        }
      }
      const slopeDrop = Math.min(0.85, localSlope * capHW * 1.42);
      const soffitY = pl.deckY - BRIDGE_DECK_THICKNESS_M - slopeDrop;
      const baseY = pl.groundY - 1.5;
      const colH = soffitY - baseY;
      if (colH <= 0.1) continue;
      pushBox(concOut, pl.x, baseY, pl.z, pl.halfW, colH, pl.halfW, 0.74, 0.74, 0.72);
      const capH = 0.45;
      if (colH > capH + 0.5) {
        pushBox(concOut, pl.x, soffitY - capH, pl.z, capHW, capH, capHW, 0.68, 0.69, 0.70);
      }
    }
  }
}

function buildPedestrianClipChecker(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  junctions?: ReadonlyArray<ComputedJunction>
): ((x: number, z: number) => boolean) | null {
  const hasJunc = Boolean(junctions && junctions.length > 0);
  let hasPed = false;
  let hasVeh = false;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.count < 2) continue;
    if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) hasPed = true;
    else hasVeh = true;
  }
  if (!hasPed || (!hasVeh && !hasJunc)) return null;

  const cellSize = 16;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSize));
  const buckets: Array<RoadSegMaskEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  if (hasVeh) {
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
      const pad = p.halfW + 0.12;
      const threshSq = pad * pad;
      const { xs, zs } = p;
      for (let k = 0; k < p.count - 1; k++) {
        const ax = xs[k];
        const az = zs[k];
        const bx = xs[k + 1];
        const bz = zs[k + 1];
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 1e-4) continue;
        const entry: RoadSegMaskEntry = { osmId: p.road.osmId, ax, az, vx, vz, invLenSq: 1 / lenSq, threshSq };
        const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax < bx ? ax : bx) - pad + half) * invCell)));
        const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax > bx ? ax : bx) + pad + half) * invCell)));
        const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az < bz ? az : bz) - pad + half) * invCell)));
        const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az > bz ? az : bz) + pad + half) * invCell)));
        for (let r = r0; r <= r1; r++) {
          const rowOff = r * gridDim;
          for (let c = c0; c <= c1; c++) {
            const ci = rowOff + c;
            let b = buckets[ci];
            if (!b) {
              b = [];
              buckets[ci] = b;
            }
            b.push(entry);
          }
        }
      }
    }
  }

  return (x: number, z: number): boolean => {
    if (hasJunc && isPointInAnyJunctionPolygon(x, z, junctions!, 0.08)) return true;
    if (!hasVeh) return false;
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((z + half) * invCell)));
    const b = buckets[r * gridDim + c];
    if (!b) return false;
    for (let i = 0; i < b.length; i++) {
      const s = b[i];
      let t = ((x - s.ax) * s.vx + (z - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = x - (s.ax + s.vx * t);
      const dz = z - (s.az + s.vz * t);
      if (dx * dx + dz * dz < s.threshSq) return true;
    }
    return false;
  };
}

function buildPlazaPolygonChecker(
  plazas: ReadonlyArray<TilePlaza> | undefined,
  green: ReadonlyArray<TileGreenArea> | undefined
): ((x: number, z: number) => boolean) | null {
  const polys: Array<{ xs: Float32Array; zs: Float32Array; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  const pushPoly = (dm: ReadonlyArray<number>) => {
    const n = Math.floor(dm.length / 2);
    if (n < 3) return;
    const xs = new Float32Array(n);
    const zs = new Float32Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = dm[k * 2] * 0.1;
      const z = dm[k * 2 + 1] * 0.1;
      xs[k] = x; zs[k] = z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    polys.push({ xs, zs, minX, maxX, minZ, maxZ });
  };
  if (plazas) {
    for (let i = 0; i < plazas.length; i++) pushPoly(plazas[i].ptsDm);
  }
  if (green) {
    for (let i = 0; i < green.length; i++) {
      if (green[i].kind === 0 && isPlazaParkName(green[i].name)) pushPoly(green[i].ptsDm);
    }
  }
  if (polys.length === 0) return null;
  return (x: number, z: number): boolean => {
    for (let i = 0; i < polys.length; i++) {
      const p = polys[i];
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (pointInPolyXZ(x, z, p.xs, p.zs)) return true;
    }
    return false;
  };
}

/**
 * Emits a pedestrian footpath (roadClass 5) flush with the graded terrain (+3 cm),
 * no lane lines, no white edges, no skirts/curbs, skipping any portion inside plazas or vehicular roadways.
 */
function appendFootpathRibbon(
  buf: ArchLayerBuffer,
  prof: ConformedRoadProfile,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  pedClipFn: ((x: number, z: number) => boolean) | null,
  plazaClipFn: ((x: number, z: number) => boolean) | null,
  dupSidewalkFn?: ((ax: number, az: number, bx: number, bz: number, fpHalfW: number, ignoreAngle?: boolean) => boolean) | null
): void {
  const { count, xs, zs, lOffX, lOffZ, rOffX, rOffZ, dists, nxs, nys, nzs } = prof;
  const rCol = 0.84, gCol = 0.81, bCol = 0.76; // light stone/concrete cobble tint
  const FOOTPATH_LIFT_M = 0.03;

  let skipDup: Uint8Array | null = null;
  if (dupSidewalkFn && count >= 2) {
    skipDup = new Uint8Array(count - 1);
    for (let i = 0; i < count - 1; i++) {
      if (dupSidewalkFn(xs[i], zs[i], xs[i + 1], zs[i + 1], prof.halfW)) {
        skipDup[i] = 1;
      }
    }
    // Also suppress short corner-chamfer turns (<= 3.5 m) sandwiched between two
    // suppressed parallel duplicate sidewalks when they still overlap the road sidewalk.
    for (let i = 1; i < count - 2; i++) {
      if (skipDup[i] === 0 && skipDup[i - 1] === 1 && skipDup[i + 1] === 1) {
        const segLen = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
        if (segLen <= 3.5 && dupSidewalkFn(xs[i], zs[i], xs[i + 1], zs[i + 1], prof.halfW, true)) {
          skipDup[i] = 1;
        }
      }
    }
  }

  for (let i = 0; i < count - 1; i++) {
    if (skipDup && skipDup[i] === 1) continue;
    const lx0 = xs[i] + lOffX[i];
    const lz0 = zs[i] + lOffZ[i];
    const rx0 = xs[i] + rOffX[i];
    const rz0 = zs[i] + rOffZ[i];
    const lx1 = xs[i + 1] + lOffX[i + 1];
    const lz1 = zs[i + 1] + lOffZ[i + 1];
    const rx1 = xs[i + 1] + rOffX[i + 1];
    const rz1 = zs[i + 1] + rOffZ[i + 1];

    // Skip segments inside plazas, parks, vehicular roadways, or junctions
    let blocked = false;
    const segLen = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
    const steps = Math.max(2, Math.ceil(segLen / 1.5));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const mx = 0.5 * ((lx0 + (lx1 - lx0) * t) + (rx0 + (rx1 - rx0) * t));
      const mz = 0.5 * ((lz0 + (lz1 - lz0) * t) + (rz0 + (rz1 - rz0) * t));
      if (plazaClipFn && plazaClipFn(mx, mz)) { blocked = true; break; }
      if (pedClipFn) {
        const clx = lx0 + (lx1 - lx0) * t;
        const clz = lz0 + (lz1 - lz0) * t;
        const crx = rx0 + (rx1 - rx0) * t;
        const crz = rz0 + (rz1 - rz0) * t;
        if (pedClipFn(clx, clz) || pedClipFn(crx, crz) || pedClipFn(mx, mz)) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked) continue;

    // Strictly flush with graded terrain (+3 cm)
    const ly0 = sampleLocalTileHeightY(gradedGrid, tileSizeM, lx0, lz0) + FOOTPATH_LIFT_M;
    const ry0 = sampleLocalTileHeightY(gradedGrid, tileSizeM, rx0, rz0) + FOOTPATH_LIFT_M;
    const ly1 = sampleLocalTileHeightY(gradedGrid, tileSizeM, lx1, lz1) + FOOTPATH_LIFT_M;
    const ry1 = sampleLocalTileHeightY(gradedGrid, tileSizeM, rx1, rz1) + FOOTPATH_LIFT_M;

    const v0 = dists[i] / 4;
    const v1 = dists[i + 1] / 4;
    const n0x = nxs[i], n0y = nys[i], n0z = nzs[i];
    const n1x = nxs[i + 1], n1y = nys[i + 1], n1z = nzs[i + 1];

    pushTriSmooth(
      buf,
      lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
      lx1, ly1, lz1, n1x, n1y, n1z, 0, v1,
      rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
      rCol, gCol, bCol
    );
    pushTriSmooth(
      buf,
      lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
      rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
      rx0, ry0, rz0, n0x, n0y, n0z, 1, v0,
      rCol, gCol, bCol
    );
  }
}

function mergeRawNonIndexedGeometry(
  a: RawNonIndexedGeometryData | null | undefined,
  b: RawNonIndexedGeometryData | null | undefined
): RawNonIndexedGeometryData | null {
  if (!a || a.positions.length === 0) return b ?? null;
  if (!b || b.positions.length === 0) return a;
  const concatF32 = (x: Float32Array, y: Float32Array): Float32Array => {
    const out = new Float32Array(x.length + y.length);
    out.set(x, 0);
    out.set(y, x.length);
    return out;
  };
  return {
    positions: concatF32(a.positions, b.positions),
    normals: concatF32(a.normals, b.normals),
    uvs: concatF32(a.uvs, b.uvs),
    colors: concatF32(a.colors, b.colors),
  };
}

function buildRoadAndTunnelData(
  roads: ReadonlyArray<RenderRoad>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  precomputedProfiles?: ReadonlyArray<ConformedRoadProfile>,
  gradedGrid?: DecodedHeightGrid,
  bindings?: ReadonlyArray<ProfileEndpointBinding>,
  junctions?: ReadonlyArray<ComputedJunction>,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  plazas?: ReadonlyArray<TilePlaza>,
  green?: ReadonlyArray<TileGreenArea>,
  corridorInfo?: CorridorAnalysisResult | null,
  bridgePillarsByProfile?: Map<number, BridgePillarSpec[]> | null,
  smoothSkirts = false,
  buildings?: ReadonlyArray<TileBuilding>,
  neighborTiles?: NeighborTileData,
  skipExpTunnelPortals?: ReadonlyArray<{ lx: number; lz: number }> | null
): {
  roads: RawNonIndexedGeometryData | null;
  footpaths: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  bridgeSidewalks: RawNonIndexedGeometryData | null;
  bridgeMarkings: RawNonIndexedGeometryData | null;
} {
  const roadBuf = makeLayerBuf();
  const footpathBuf = makeLayerBuf();
  const bridgeBuf = makeLayerBuf();
  const portalBuf = makeLayerBuf();
  const bridgeSidewalkBuf = makeLayerBuf();
  const bridgeMarkingsBuf = makeLayerBuf();

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tunnel && r.tunnelPortalsDm && r.tunnelPortalsDm.length >= 2) {
      const halfW = Math.max(3.5, r.widthM * 0.65);
      for (let p = 0; p < r.tunnelPortalsDm.length - 1; p += 2) {
        const px = r.tunnelPortalsDm[p] * 0.1;
        const pz = r.tunnelPortalsDm[p + 1] * 0.1;
        if (smoothSkirts && skipExpTunnelPortals && skipExpTunnelPortals.length > 0) {
          let replaced = false;
          for (let sp = 0; sp < skipExpTunnelPortals.length; sp++) {
            const dx = px - skipExpTunnelPortals[sp].lx;
            const dz = pz - skipExpTunnelPortals[sp].lz;
            if (dx * dx + dz * dz <= 9.0) {
              replaced = true;
              break;
            }
          }
          if (replaced) continue;
        }
        const gy = sampleLocalTileHeightY(grid, tileSizeM, px, pz);
        pushBox(portalBuf, px - halfW, gy - 1.5, pz, 0.9, 6.2, 1.4, 0.52, 0.54, 0.56);
        pushBox(portalBuf, px + halfW, gy - 1.5, pz, 0.9, 6.2, 1.4, 0.52, 0.54, 0.56);
        pushBox(portalBuf, px, gy + 4.1, pz, halfW + 1.0, 1.6, 1.6, 0.45, 0.47, 0.49);
      }
    }
  }

  const profiles = precomputedProfiles ?? buildAllConformedRoadProfiles(roads, grid, tileSizeM, false);
  const pedClipFn = buildPedestrianClipChecker(profiles, tileSizeM, junctions);
  const plazaClipFn = buildPlazaPolygonChecker(plazas, green);
  const terrainForFootpaths = gradedGrid ?? grid;
  const dupSidewalkFn = smoothSkirts
    ? buildDuplicateSidewalkChecker(
        profiles,
        terrainForFootpaths,
        tileSizeM,
        green,
        plazas,
        buildings,
        nearWallFn,
        sampleLocalTileHeightY,
        pointInPolyXZ,
        SIDEWALK_WIDTH_M,
        SIDEWALK_CURB_HEIGHT_M
      )
    : null;

  // Detect shared bridge endpoints (bridge-to-bridge or bridge-to-road meets) so we suppress blocking
  // abutment end caps and emit a clean asphalt deck cap connecting angled meeting roads.
  type BridgeEpRef = { profIdx: number; endIdx: number; x: number; z: number; y: number };
  const epClusters: Array<{ cx: number; cz: number; cy: number; members: BridgeEpRef[]; hasBridge: boolean }> = [];
  const joinedBridgeStart = new Uint8Array(profiles.length);
  const joinedBridgeEnd = new Uint8Array(profiles.length);
  if (smoothSkirts && bindings) {
    for (let i = 0; i < profiles.length; i++) {
      if (!profiles[i].isBridge) continue;
      const b = bindings[i];
      if (b?.startJunction && b?.startLeg) joinedBridgeStart[i] = 1;
      if (b?.endJunction && b?.endLeg) joinedBridgeEnd[i] = 1;
    }
  }
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    for (const endIdx of [0, p.count - 1]) {
      const ex = p.xs[endIdx];
      const ez = p.zs[endIdx];
      const ey = p.ys[endIdx];
      let matched = -1;
      for (let c = 0; c < epClusters.length; c++) {
        const cl = epClusters[c];
        if (Math.hypot(ex - cl.cx, ez - cl.cz) <= 2.2 && Math.abs(ey - cl.cy) <= 2.5) {
          matched = c;
          break;
        }
      }
      if (matched < 0) {
        epClusters.push({ cx: ex, cz: ez, cy: ey, members: [{ profIdx: i, endIdx, x: ex, z: ez, y: ey }], hasBridge: p.isBridge });
      } else {
        const cl = epClusters[matched];
        cl.members.push({ profIdx: i, endIdx, x: ex, z: ez, y: ey });
        const n = cl.members.length;
        cl.cx += (ex - cl.cx) / n;
        cl.cz += (ez - cl.cz) / n;
        if (p.isBridge) {
          cl.hasBridge = true;
          cl.cy = Math.max(cl.cy, ey);
        }
      }
    }
  }
  for (let c = 0; c < epClusters.length; c++) {
    const cl = epClusters[c];
    if (!cl.hasBridge || cl.members.length < 2) continue;
    const ringPts: Array<{ x: number; z: number; y: number; ang: number }> = [];
    for (const m of cl.members) {
      const mp = profiles[m.profIdx];
      if (mp.isBridge) {
        if (m.endIdx === 0) joinedBridgeStart[m.profIdx] = 1;
        else joinedBridgeEnd[m.profIdx] = 1;
      }
      const lx = mp.xs[m.endIdx] + mp.lOffX[m.endIdx];
      const lz = mp.zs[m.endIdx] + mp.lOffZ[m.endIdx];
      const rx = mp.xs[m.endIdx] + mp.rOffX[m.endIdx];
      const rz = mp.zs[m.endIdx] + mp.rOffZ[m.endIdx];
      const ly = mp.leftYs[m.endIdx];
      const ry = mp.rightYs[m.endIdx];
      ringPts.push({ x: lx, z: lz, y: ly, ang: Math.atan2(lz - cl.cz, lx - cl.cx) });
      ringPts.push({ x: rx, z: rz, y: ry, ang: Math.atan2(rz - cl.cz, rx - cl.cx) });
    }
    if (smoothSkirts && cl.members.length === 2) {
      const m0 = cl.members[0];
      const m1 = cl.members[1];
      const p0 = profiles[m0.profIdx];
      const p1 = profiles[m1.profIdx];
      const e0 = m0.endIdx;
      const e1 = m1.endIdx;
      const o0 = e0 === 0 ? 1 : e0 - 1;
      const o1 = e1 === 0 ? 1 : e1 - 1;
      const v0x = p0.xs[o0] - p0.xs[e0], v0z = p0.zs[o0] - p0.zs[e0];
      const v1x = p1.xs[o1] - p1.xs[e1], v1z = p1.zs[o1] - p1.zs[e1];
      const l0 = Math.hypot(v0x, v0z) || 1;
      const l1 = Math.hypot(v1x, v1z) || 1;
      const dot = (v0x * v1x + v0z * v1z) / (l0 * l1);
      const centerGap = Math.hypot(p0.xs[e0] - p1.xs[e1], p0.zs[e0] - p1.zs[e1]);
      if (dot < -0.92 && centerGap <= 0.35) {
        // Straight 2-member bridge abutment seam already matches edge-to-edge; avoid raised cap wedge.
        continue;
      }
    }
    if (ringPts.length >= 3) {
      ringPts.sort((a, b) => a.ang - b.ang);
      if (smoothSkirts) {
        const lift = 0.005;
        let avgY = 0;
        for (let k = 0; k < ringPts.length; k++) avgY += ringPts[k].y;
        avgY /= ringPts.length;
        const cTopY = avgY + lift;
        const cBotY = avgY - BRIDGE_DECK_THICKNESS_M;
        for (let k = 0; k < ringPts.length; k++) {
          const a = ringPts[k];
          const b = ringPts[(k + 1) % ringPts.length];
          const aTopY = a.y + lift;
          const bTopY = b.y + lift;
          const aBotY = a.y - BRIDGE_DECK_THICKNESS_M;
          const bBotY = b.y - BRIDGE_DECK_THICKNESS_M;
          // Compute true top normal for tilted bridge aprons (classic stays flat +Y)
          const ux = b.x - cl.cx, uy = bTopY - cTopY, uz = b.z - cl.cz;
          const vx = a.x - cl.cx, vy = aTopY - cTopY, vz = a.z - cl.cz;
          let nx = uy * vz - uz * vy;
          let ny = uz * vx - ux * vz;
          let nz = ux * vy - uy * vx;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen; ny /= nLen; nz /= nLen;
          if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
          pushTri(bridgeBuf, cl.cx, cTopY, cl.cz, b.x, bTopY, b.z, a.x, aTopY, a.z, nx, ny, nz, 0.5, 0.5, 0, 1, 1, 1, 0.96, 0.96, 0.96);
          pushTri(bridgeBuf, cl.cx, cBotY, cl.cz, a.x, aBotY, a.z, b.x, bBotY, b.z, -nx, -ny, -nz, 0.5, 0.5, 0, 1, 1, 1, 0.68, 0.69, 0.70);
        }
      } else {
        const capY = cl.cy + 0.03;
        const soffitY = cl.cy - BRIDGE_DECK_THICKNESS_M;
        for (let k = 0; k < ringPts.length; k++) {
          const a = ringPts[k];
          const b = ringPts[(k + 1) % ringPts.length];
          // Top asphalt junction apron (+Y winding: center -> b -> a since ang increases CCW in XZ)
          pushTri(bridgeBuf, cl.cx, capY, cl.cz, b.x, capY, b.z, a.x, capY, a.z, 0, 1, 0, 0.5, 0.5, 0, 1, 1, 1, 0.96, 0.96, 0.96);
          // Underside concrete soffit (-Y winding)
          pushTri(bridgeBuf, cl.cx, soffitY, cl.cz, a.x, soffitY, a.z, b.x, soffitY, b.z, 0, -1, 0, 0.5, 0.5, 0, 1, 1, 1, 0.68, 0.69, 0.70);
        }
      }
    }
  }

  // Collect neighbor border ground-road continuations (matching own ground profiles by osmId + endpoint)
  // so exit/branch roads crossing a tile border cleanly open a bridge parapet/sidewalk across the seam.
  const borderCoLevelSegs: Array<{
    ax: number;
    az: number;
    bx: number;
    bz: number;
    y: number;
    halfW: number;
  }> = [];
  if (smoothSkirts && neighborTiles) {
    const ownGroundByOsm = new Map<number, ConformedRoadProfile[]>();
    for (let pi = 0; pi < profiles.length; pi++) {
      const p = profiles[pi];
      if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
      let list = ownGroundByOsm.get(p.road.osmId);
      if (!list) {
        list = [];
        ownGroundByOsm.set(p.road.osmId, list);
      }
      list.push(p);
    }
    const nEntries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
      [neighborTiles.north, 0, -tileSizeM],
      [neighborTiles.south, 0, tileSizeM],
      [neighborTiles.west, -tileSizeM, 0],
      [neighborTiles.east, tileSizeM, 0],
      [neighborTiles.nw, -tileSizeM, -tileSizeM],
      [neighborTiles.ne, tileSizeM, -tileSizeM],
      [neighborTiles.sw, -tileSizeM, tileSizeM],
      [neighborTiles.se, tileSizeM, tileSizeM],
    ];
    for (let ei = 0; ei < nEntries.length; ei++) {
      const [nt, ox, oz] = nEntries[ei];
      if (!nt || !nt.renderRoads) continue;
      for (let ri = 0; ri < nt.renderRoads.length; ri++) {
        const rd = nt.renderRoads[ri];
        if (rd.bridge || rd.tunnel || rd.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        const ownList = ownGroundByOsm.get(rd.osmId);
        if (!ownList) continue;
        const pts = rd.ptsDm;
        const n = pts.length >> 1;
        if (n < 2) continue;
        const halfW = Math.max(0.5, rd.widthM * 0.5);
        for (let k = 0; k < n - 1; k++) {
          const ax = pts[k * 2] * 0.1 + ox;
          const az = pts[k * 2 + 1] * 0.1 + oz;
          const bx = pts[(k + 1) * 2] * 0.1 + ox;
          const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
          const vx = bx - ax;
          const vz = bz - az;
          const l2 = vx * vx + vz * vz;
          let bestD = 12.0;
          let bestY: number | null = null;
          for (let li = 0; li < ownList.length; li++) {
            const p = ownList[li];
            for (const idx of [0, p.count - 1]) {
              const px = p.xs[idx];
              const pz = p.zs[idx];
              const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
              const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
              if (d < bestD) {
                bestD = d;
                bestY = p.ys[idx];
              }
            }
          }
          if (bestY !== null && Number.isFinite(bestY)) {
            borderCoLevelSegs.push({ ax, az, bx, bz, y: bestY, halfW });
          }
        }
      }
    }
  }

  // In experimental mode, open bridge sidewalks & parapets on any outer edge segment crossed by
  // or colliding with a co-level non-bridge vehicular road (e.g. an exit/branch ramp leaving a
  // roundabout bridge deck or a frontage road departing side-by-side from the same junction).
  const isBridgeEdgeOpenByCoLevelRoad = (
    p0x: number,
    p0z: number,
    p0y: number,
    p1x: number,
    p1z: number,
    p1y: number,
    bDirX: number,
    bDirZ: number,
    outerPadM = 0,
    bStartX = Infinity,
    bStartZ = Infinity,
    bEndX = Infinity,
    bEndZ = Infinity
  ): boolean => {
    const testSeg = (
      ax: number,
      az: number,
      ay: number,
      bx: number,
      bz: number,
      by: number,
      hw: number,
      isAbutmentApproach = false
    ): boolean => {
      const vx = bx - ax;
      const vz = bz - az;
      const len = Math.hypot(vx, vz);
      if (len < 1e-3) return false;
      const absDot = Math.abs((vx / len) * bDirX + (vz / len) * bDirZ);
      const isParallel = absDot >= 0.92;
      if (isParallel && isAbutmentApproach) return false;
      const l2 = len * len;
      const tol = isParallel ? Math.max(0.5, hw + outerPadM - 0.05) : Math.max(0.5, hw - 0.15 + outerPadM);
      const coreTol = Math.max(0.4, hw + 0.05);
      const maxDy = isParallel ? 2.2 : 1.5;
      let hitCount = 0;
      for (const s of [0, 0.25, 0.5, 0.75, 1.0]) {
        const px = p0x + (p1x - p0x) * s;
        const pz = p0z + (p1z - p0z) * s;
        const py = p0y + (p1y - p0y) * s;
        const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2));
        const cx = ax + vx * t;
        const cz = az + vz * t;
        const cy = ay + (by - ay) * t;
        if (Math.abs(py - cy) <= maxDy) {
          const d = Math.hypot(px - cx, pz - cz);
          if (d <= tol) {
            hitCount++;
            if (hitCount >= 2) return true;
            if (s > 0 && s < 1 && d <= coreTol) return true;
          }
        }
      }
      return false;
    };
    for (let oi = 0; oi < profiles.length; oi++) {
      const op = profiles[oi];
      if (op.isBridge || op.road.tunnel || op.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || op.count < 2) continue;
      const oLast = op.count - 1;
      const isApproach =
        Math.hypot(op.xs[0] - bStartX, op.zs[0] - bStartZ) <= 2.2 ||
        Math.hypot(op.xs[0] - bEndX, op.zs[0] - bEndZ) <= 2.2 ||
        Math.hypot(op.xs[oLast] - bStartX, op.zs[oLast] - bStartZ) <= 2.2 ||
        Math.hypot(op.xs[oLast] - bEndX, op.zs[oLast] - bEndZ) <= 2.2;
      for (let ok = 0; ok < op.count - 1; ok++) {
        if (
          testSeg(
            op.xs[ok],
            op.zs[ok],
            op.ys[ok],
            op.xs[ok + 1],
            op.zs[ok + 1],
            op.ys[ok + 1],
            op.halfW,
            isApproach
          )
        ) {
          return true;
        }
      }
    }
    for (let bi = 0; bi < borderCoLevelSegs.length; bi++) {
      const bs = borderCoLevelSegs[bi];
      const isApproach =
        Math.hypot(bs.ax - bStartX, bs.az - bStartZ) <= 2.2 ||
        Math.hypot(bs.ax - bEndX, bs.az - bEndZ) <= 2.2 ||
        Math.hypot(bs.bx - bStartX, bs.bz - bStartZ) <= 2.2 ||
        Math.hypot(bs.bx - bEndX, bs.bz - bEndZ) <= 2.2;
      if (testSeg(bs.ax, bs.az, bs.y, bs.bx, bs.bz, bs.y, bs.halfW, isApproach)) {
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge) {
      let brSkipL: Uint8Array | null = null;
      let brSkipR: Uint8Array | null = null;
      if (smoothSkirts && prof.count >= 2) {
        const segCount = prof.count - 1;
        const bLast = prof.count - 1;
        const bSx = prof.xs[0];
        const bSz = prof.zs[0];
        const bEx = prof.xs[bLast];
        const bEz = prof.zs[bLast];
        const outerPadM =
          (prof.road.roadClass >= 1 && prof.road.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M : 0) +
          BRIDGE_PARAPET_THICKNESS_M;
        const corrL = corridorInfo?.leftInterior[i] ?? null;
        const corrR = corridorInfo?.rightInterior[i] ?? null;
        for (let s = 0; s < segCount; s++) {
          const dx = prof.xs[s + 1] - prof.xs[s];
          const dz = prof.zs[s + 1] - prof.zs[s];
          const len = Math.hypot(dx, dz) || 1;
          const bdx = dx / len;
          const bdz = dz / len;
          if (
            (corrL != null && (corrL[s] === 1 || corrL[s + 1] === 1)) ||
            isBridgeEdgeOpenByCoLevelRoad(
              prof.xs[s] + prof.lOffX[s],
              prof.zs[s] + prof.lOffZ[s],
              prof.leftYs[s],
              prof.xs[s + 1] + prof.lOffX[s + 1],
              prof.zs[s + 1] + prof.lOffZ[s + 1],
              prof.leftYs[s + 1],
              bdx,
              bdz,
              outerPadM,
              bSx,
              bSz,
              bEx,
              bEz
            )
          ) {
            if (!brSkipL) brSkipL = new Uint8Array(segCount);
            brSkipL[s] = 1;
          }
          if (
            (corrR != null && (corrR[s] === 1 || corrR[s + 1] === 1)) ||
            isBridgeEdgeOpenByCoLevelRoad(
              prof.xs[s] + prof.rOffX[s],
              prof.zs[s] + prof.rOffZ[s],
              prof.rightYs[s],
              prof.xs[s + 1] + prof.rOffX[s + 1],
              prof.zs[s + 1] + prof.rOffZ[s + 1],
              prof.rightYs[s + 1],
              bdx,
              bdz,
              outerPadM,
              bSx,
              bSz,
              bEx,
              bEz
            )
          ) {
            if (!brSkipR) brSkipR = new Uint8Array(segCount);
            brSkipR[s] = 1;
          }
        }
      }
      appendConformedRoadRibbon(
        bridgeBuf,
        prof,
        grid,
        tileSizeM,
        gradedGrid,
        bindings?.[i],
        null,
        null,
        brSkipL,
        brSkipR,
        bridgePillarsByProfile?.get(i) ?? null,
        bridgeSidewalkBuf,
        portalBuf,
        bridgeMarkingsBuf,
        joinedBridgeStart[i] === 1,
        joinedBridgeEnd[i] === 1,
        smoothSkirts
      );
    } else if (prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) {
      // Footpaths (roadClass 5) go ONLY in the separate `footpaths` layer, never in `roads` or markings.
      appendFootpathRibbon(footpathBuf, prof, terrainForFootpaths, tileSizeM, pedClipFn, plazaClipFn, dupSidewalkFn);
    } else {
      appendConformedRoadRibbon(
        roadBuf,
        prof,
        grid,
        tileSizeM,
        gradedGrid,
        bindings?.[i],
        pedClipFn,
        nearWallFn,
        corridorInfo?.leftInterior[i] ?? null,
        corridorInfo?.rightInterior[i] ?? null,
        null,
        null,
        null,
        null,
        false,
        false,
        smoothSkirts
      );
    }
  }

  return {
    roads: finalizeLayerBuf(roadBuf),
    footpaths: finalizeLayerBuf(footpathBuf),
    bridges: finalizeLayerBuf(bridgeBuf),
    tunnelPortals: finalizeLayerBuf(portalBuf),
    bridgeSidewalks: finalizeLayerBuf(bridgeSidewalkBuf),
    bridgeMarkings: finalizeLayerBuf(bridgeMarkingsBuf),
  };
}

/**
 * Builds visual junction polygon meshes (owned by this tile only), collision triangles for
 * TileRoadSurfaceIndex (SURFACE_KIND_ASPHALT, upward normal), and stop line / zebra crosswalk markings.
 */
function signedRingAreaXZ(xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): number {
  const n = Math.min(xs.length, zs.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += xs[i] * zs[j] - xs[j] * zs[i];
  }
  return 0.5 * sum;
}

function pushOrientedQuad(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  nx: number, ny: number, nz: number,
  u0: number, v0: number, u1: number, v1: number,
  r: number, g: number, b: number
): void {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const fx = uy * vz - uz * vy;
  const fy = uz * vx - ux * vz;
  const fz = ux * vy - uy * vx;
  if (fx * nx + fy * ny + fz * nz >= 0) {
    pushTri(buf, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, u0, v0, u1, v0, u1, v1, r, g, b);
    pushTri(buf, ax, ay, az, cx, cy, cz, dx, dy, dz, nx, ny, nz, u0, v0, u1, v1, u0, v1, r, g, b);
  } else {
    pushTri(buf, ax, ay, az, cx, cy, cz, bx, by, bz, nx, ny, nz, u0, v0, u1, v1, u1, v0, r, g, b);
    pushTri(buf, ax, ay, az, dx, dy, dz, cx, cy, cz, nx, ny, nz, u0, v0, u0, v1, u1, v1, r, g, b);
  }
}

function pushOrientedWallPrism(
  buf: ArchLayerBuffer,
  cx: number,
  cz: number,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
  halfSpan: number,
  halfThick: number,
  botY: number,
  topY: number,
  r: number,
  g: number,
  b: number
): void {
  const c0x = cx - tx * halfSpan - nx * halfThick;
  const c0z = cz - tz * halfSpan - nz * halfThick;
  const c1x = cx + tx * halfSpan - nx * halfThick;
  const c1z = cz + tz * halfSpan - nz * halfThick;
  const c2x = cx + tx * halfSpan + nx * halfThick;
  const c2z = cz + tz * halfSpan + nz * halfThick;
  const c3x = cx - tx * halfSpan + nx * halfThick;
  const c3z = cz - tz * halfSpan + nz * halfThick;
  const s = 0.88;
  const uSpan = Math.max(0.5, (halfSpan * 2) / 3);
  const vH = Math.max(0.5, (topY - botY) / 3);
  // Front (+n), back (-n)
  pushOrientedQuad(buf, c3x, botY, c3z, c2x, botY, c2z, c2x, topY, c2z, c3x, topY, c3z, nx, 0, nz, 0, 0, uSpan, vH, r * s, g * s, b * s);
  pushOrientedQuad(buf, c1x, botY, c1z, c0x, botY, c0z, c0x, topY, c0z, c1x, topY, c1z, -nx, 0, -nz, 0, 0, uSpan, vH, r * s, g * s, b * s);
  // End caps (+t, -t)
  pushOrientedQuad(buf, c2x, botY, c2z, c1x, botY, c1z, c1x, topY, c1z, c2x, topY, c2z, tx, 0, tz, 0, 0, 0.5, vH, r * 0.82, g * 0.82, b * 0.82);
  pushOrientedQuad(buf, c0x, botY, c0z, c3x, botY, c3z, c3x, topY, c3z, c0x, topY, c0z, -tx, 0, -tz, 0, 0, 0.5, vH, r * 0.82, g * 0.82, b * 0.82);
  // Top (+Y) & bottom (-Y)
  pushOrientedQuad(buf, c0x, topY, c0z, c1x, topY, c1z, c2x, topY, c2z, c3x, topY, c3z, 0, 1, 0, 0, 0, uSpan, 0.5, r * 1.03, g * 1.03, b * 1.03);
  pushOrientedQuad(buf, c3x, botY, c3z, c2x, botY, c2z, c1x, botY, c1z, c0x, botY, c0z, 0, -1, 0, 0, 0, uSpan, 0.5, r * 0.72, g * 0.72, b * 0.72);
}

function pushTaperedWingPrism(
  buf: ArchLayerBuffer,
  anchorX: number,
  anchorZ: number,
  wtx: number,
  wtz: number,
  wnx: number,
  wnz: number,
  wingLen: number,
  halfThick: number,
  botY: number,
  anchorTopY: number,
  tipTopY: number,
  r: number,
  g: number,
  b: number
): void {
  const tipX = anchorX + wtx * wingLen;
  const tipZ = anchorZ + wtz * wingLen;
  const c0x = anchorX - wnx * halfThick;
  const c0z = anchorZ - wnz * halfThick;
  const c1x = tipX - wnx * halfThick;
  const c1z = tipZ - wnz * halfThick;
  const c2x = tipX + wnx * halfThick;
  const c2z = tipZ + wnz * halfThick;
  const c3x = anchorX + wnx * halfThick;
  const c3z = anchorZ + wnz * halfThick;
  const s = 0.88;
  const uSpan = Math.max(0.4, wingLen / 3);
  const vH = Math.max(0.5, (anchorTopY - botY) / 3);
  const vTip = Math.max(0.2, (tipTopY - botY) / 3);
  // Side faces (+n, -n)
  pushOrientedQuad(buf, c3x, botY, c3z, c2x, botY, c2z, c2x, tipTopY, c2z, c3x, anchorTopY, c3z, wnx, 0, wnz, 0, 0, uSpan, vTip, r * s, g * s, b * s);
  pushOrientedQuad(buf, c1x, botY, c1z, c0x, botY, c0z, c0x, anchorTopY, c0z, c1x, tipTopY, c1z, -wnx, 0, -wnz, 0, 0, uSpan, vH, r * s, g * s, b * s);
  // Outer tip cap (+t) and inner cap (-t)
  pushOrientedQuad(buf, c2x, botY, c2z, c1x, botY, c1z, c1x, tipTopY, c1z, c2x, tipTopY, c2z, wtx, 0, wtz, 0, 0, 0.4, vTip, r * 0.82, g * 0.82, b * 0.82);
  pushOrientedQuad(buf, c0x, botY, c0z, c3x, botY, c3z, c3x, anchorTopY, c3z, c0x, anchorTopY, c0z, -wtx, 0, -wtz, 0, 0, 0.4, vH, r * 0.82, g * 0.82, b * 0.82);
  // Sloped top & flat bottom
  pushOrientedQuad(buf, c0x, anchorTopY, c0z, c1x, tipTopY, c1z, c2x, tipTopY, c2z, c3x, anchorTopY, c3z, 0, 1, 0, 0, 0, uSpan, 0.4, r * 1.03, g * 1.03, b * 1.03);
  pushOrientedQuad(buf, c3x, botY, c3z, c2x, botY, c2z, c1x, botY, c1z, c0x, botY, c0z, 0, -1, 0, 0, 0, uSpan, 0.4, r * 0.72, g * 0.72, b * 0.72);
}

function buildOverpassAbutmentsGeometry(
  specs: ReadonlyArray<OverpassAbutmentSpec>
): RawNonIndexedGeometryData | null {
  if (specs.length === 0) return null;
  const buf = makeLayerBuf();
  const cR = 0.78, cG = 0.77, cB = 0.74;
  const wingAngleRad = (30 * Math.PI) / 180;
  const cosA = Math.cos(wingAngleRad);
  const sinA = Math.sin(wingAngleRad);

  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const halfT = sp.thicknessM * 0.5;
    pushOrientedWallPrism(buf, sp.x, sp.z, sp.tx, sp.tz, sp.nx, sp.nz, sp.halfSpanM, halfT, sp.botY, sp.topY, cR, cG, cB);
    if (sp.wingLenM > 0.25) {
      const wingT = Math.max(0.24, halfT * 0.72);
      const wallH = sp.topY - sp.botY;
      const tipTopY = Math.max(sp.botY + Math.min(1.2, wallH * 0.45), sp.topY - wallH * 0.45);
      // Left and right wing walls angled 30 deg outward toward the embankment (+n), tapering downward
      for (const side of [-1, 1] as const) {
        const wtx = side * sp.tx * cosA + sp.nx * sinA;
        const wtz = side * sp.tz * cosA + sp.nz * sinA;
        const wnx = -wtz;
        const wnz = wtx;
        const anchorX = sp.x + side * sp.tx * sp.halfSpanM;
        const anchorZ = sp.z + side * sp.tz * sp.halfSpanM;
        pushTaperedWingPrism(buf, anchorX, anchorZ, wtx, wtz, wnx, wnz, sp.wingLenM, wingT, sp.botY, sp.topY, tipTopY, cR * 0.96, cG * 0.96, cB * 0.96);
      }
    }
  }
  return finalizeLayerBuf(buf);
}

function buildJunctionGeometryAndMarkings(
  junctions: ReadonlyArray<ComputedJunction>,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  fixWinding = false,
  roadProfiles?: ReadonlyArray<ConformedRoadProfile>,
  bindings?: ReadonlyArray<ProfileEndpointBinding>
): {
  geometry: RawNonIndexedGeometryData | null;
  markings: RawNonIndexedGeometryData | null;
  concreteGeometry: RawNonIndexedGeometryData | null;
  collisionTris: Float32Array;
  collisionMeta: Uint8Array;
  triCount: number;
} {
  const juncBuf = makeLayerBuf();
  const markBuf = makeLayerBuf();
  const concBuf = makeLayerBuf();
  const triCoords: number[] = [];
  const triMeta: number[] = [];

  // Map each (junction, leg) to its attached real road profile when fixWinding (experimental) is active
  // so crosswalks and stop lines sit flush on the actual road deck and skip short inter-junction stubs.
  const legRoadMap =
    fixWinding && roadProfiles && bindings
      ? (() => {
          const map = new Map<string, { prof: ConformedRoadProfile; atStart: boolean; chainLen: number; endsAtOtherRealJ: boolean }>();
          const findSingleBoundPeer = (pIdx: number, fx: number, fz: number): { len: number; otherRealJ: boolean } | null => {
            for (let k = 0; k < roadProfiles.length; k++) {
              if (k === pIdx) continue;
              const o = roadProfiles[k];
              const ob = bindings[k];
              if (!o || !ob || o.isBridge || o.road.tunnel || o.count < 2) continue;
              const oLast = o.count - 1;
              if (Math.hypot(o.xs[0] - fx, o.zs[0] - fz) <= 0.5) {
                return {
                  len: o.dists[oLast],
                  otherRealJ: Boolean(ob.endJunction && ob.endLeg && (ob.endVirtualDistM ?? 0) === 0),
                };
              }
              if (Math.hypot(o.xs[oLast] - fx, o.zs[oLast] - fz) <= 0.5) {
                return {
                  len: o.dists[oLast],
                  otherRealJ: Boolean(ob.startJunction && ob.startLeg && (ob.startVirtualDistM ?? 0) === 0),
                };
              }
            }
            return null;
          };
          for (let pi = 0; pi < roadProfiles.length; pi++) {
            const p = roadProfiles[pi];
            const b = bindings[pi];
            if (!p || !b || p.isBridge || p.road.tunnel || p.count < 2) continue;
            const len = p.dists[p.count - 1];
            const sReal = Boolean(b.startJunction && b.startLeg && (b.startVirtualDistM ?? 0) === 0);
            const eReal = Boolean(b.endJunction && b.endLeg && (b.endVirtualDistM ?? 0) === 0);
            if (sReal) {
              let chainLen = len;
              let endsAtOther = eReal;
              if (!eReal && len < 3.0) {
                const peer = findSingleBoundPeer(pi, p.xs[p.count - 1], p.zs[p.count - 1]);
                if (peer) {
                  chainLen += peer.len;
                  endsAtOther = peer.otherRealJ;
                }
              }
              const key = `${b.startJunction!.id}:${b.startLeg!.cutX.toFixed(2)}:${b.startLeg!.cutZ.toFixed(2)}`;
              map.set(key, { prof: p, atStart: true, chainLen, endsAtOtherRealJ: endsAtOther });
            }
            if (eReal) {
              let chainLen = len;
              let endsAtOther = sReal;
              if (!sReal && len < 3.0) {
                const peer = findSingleBoundPeer(pi, p.xs[0], p.zs[0]);
                if (peer) {
                  chainLen += peer.len;
                  endsAtOther = peer.otherRealJ;
                }
              }
              const key = `${b.endJunction!.id}:${b.endLeg!.cutX.toFixed(2)}:${b.endLeg!.cutZ.toFixed(2)}`;
              map.set(key, { prof: p, atStart: false, chainLen, endsAtOtherRealJ: endsAtOther });
            }
          }
          return map;
        })()
      : null;

  const sampleProfileDeckY = (prof: ConformedRoadProfile, atStart: boolean, x: number, z: number): number => {
    const n = prof.count;
    let bestSeg = atStart ? 0 : Math.max(0, n - 2);
    let bestD2 = Infinity;
    let bestY = atStart ? prof.ys[0] : prof.ys[n - 1];
    for (let s = 0; s < n - 1; s++) {
      const ax = prof.xs[s], az = prof.zs[s];
      const bx = prof.xs[s + 1], bz = prof.zs[s + 1];
      const vx = bx - ax, vz = bz - az;
      const l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0;
      const px = ax + vx * t, pz = az + vz * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSeg = s;
        const l0x = prof.xs[s] + prof.lOffX[s], l0z = prof.zs[s] + prof.lOffZ[s];
        const r0x = prof.xs[s] + prof.rOffX[s], r0z = prof.zs[s] + prof.rOffZ[s];
        const l1x = prof.xs[s + 1] + prof.lOffX[s + 1], l1z = prof.zs[s + 1] + prof.lOffZ[s + 1];
        const r1x = prof.xs[s + 1] + prof.rOffX[s + 1], r1z = prof.zs[s + 1] + prof.rOffZ[s + 1];
        const lx = l0x + (l1x - l0x) * t, lz = l0z + (l1z - l0z) * t;
        const rx = r0x + (r1x - r0x) * t, rz = r0z + (r1z - r0z) * t;
        const ly = prof.leftYs[s] + (prof.leftYs[s + 1] - prof.leftYs[s]) * t;
        const ry = prof.rightYs[s] + (prof.rightYs[s + 1] - prof.rightYs[s]) * t;
        const lrx = rx - lx, lrz = rz - lz;
        const lr2 = lrx * lrx + lrz * lrz;
        const u = lr2 > 1e-8 ? Math.max(0, Math.min(1, ((x - lx) * lrx + (z - lz) * lrz) / lr2)) : 0.5;
        bestY = ly + (ry - ly) * u;
      }
    }
    void bestSeg;
    return bestY;
  };

  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (!j.ownedByTile) continue;

    const tint = j.minRoadClass <= 1 ? 0.94 : j.minRoadClass === 5 ? 1.18 : 1.0;
    const skirtTint = tint * 0.76;
    const metaByte = (0 & 3) | ((Math.max(0, Math.min(7, j.minRoadClass)) & 7) << 2); // SURFACE_KIND_ASPHALT = 0
    // Exact upward unit normal for sloped plane y = a + bx*(x-cx) + bz*(z-cz)
    const pNormLen = Math.hypot(-j.planeSlopeX, 1, -j.planeSlopeZ) || 1;
    const pnx = -j.planeSlopeX / pNormLen;
    const pny = 1 / pNormLen;
    const pnz = -j.planeSlopeZ / pNormLen;

    const jHasSw = j.legs.some((l) => l.roadClass >= 1 && l.roadClass <= 3);
    const jSwPad = jHasSw ? SIDEWALK_WIDTH_M : 0;
    const hitsAdjacentRoadDeck = (sx: number, sz: number, refY: number): boolean => {
      if (!fixWinding || !roadProfiles) return false;
      for (let pi = 0; pi < roadProfiles.length; pi++) {
        const pr = roadProfiles[pi];
        if (!pr || pr.isBridge || pr.road.tunnel || pr.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || pr.count < 2) continue;
        for (let k = 0; k < pr.count - 1; k++) {
          const l0x = pr.xs[k] + pr.lOffX[k], l0z = pr.zs[k] + pr.lOffZ[k];
          const r0x = pr.xs[k] + pr.rOffX[k], r0z = pr.zs[k] + pr.rOffZ[k];
          const l1x = pr.xs[k + 1] + pr.lOffX[k + 1], l1z = pr.zs[k + 1] + pr.lOffZ[k + 1];
          const r1x = pr.xs[k + 1] + pr.rOffX[k + 1], r1z = pr.zs[k + 1] + pr.rOffZ[k + 1];
          const minX = Math.min(l0x, r0x, l1x, r1x) - 0.1;
          const maxX = Math.max(l0x, r0x, l1x, r1x) + 0.1;
          if (sx < minX || sx > maxX) continue;
          const minZ = Math.min(l0z, r0z, l1z, r1z) - 0.1;
          const maxZ = Math.max(l0z, r0z, l1z, r1z) + 0.1;
          if (sz < minZ || sz > maxZ) continue;
          if (Math.abs(0.5 * (pr.ys[k] + pr.ys[k + 1]) - refY) > 1.2) continue;
          const qx = [l0x, l1x, r1x, r0x];
          const qz = [l0z, l1z, r1z, r0z];
          if (pointInPolyXZ(sx, sz, qx, qz)) return true;
        }
      }
      return false;
    };

    const emitPolyPiece = (
      pX: ReadonlyArray<number>,
      pZ: ReadonlyArray<number>,
      pLeg: ReadonlyArray<boolean>,
      tris: ReadonlyArray<number>,
      holes?: ReadonlyArray<{ x: number[]; z: number[] }>,
      pCutOverLower?: ReadonlyArray<boolean>,
      holeCutFlags?: ReadonlyArray<ReadonlyArray<boolean>>
    ) => {
      let vX: ReadonlyArray<number> = pX;
      let vZ: ReadonlyArray<number> = pZ;
      if (holes && holes.length > 0) {
        const allX = pX.slice();
        const allZ = pZ.slice();
        for (let h = 0; h < holes.length; h++) {
          const hx = holes[h].x;
          const hz = holes[h].z;
          for (let q = 0; q < hx.length; q++) {
            allX.push(hx[q]);
            allZ.push(hz[q]);
          }
        }
        vX = allX;
        vZ = allZ;
      }

      const isBridgeDeckJ = Boolean(fixWinding && j.isBridgeDeck);
      const deckThick = BRIDGE_DECK_THICKNESS_M;
      const gR = 0.78, gG = 0.77, gB = 0.74;
      const pR = 0.85, pG = 0.84, pB = 0.81;
      const pTopR = 0.90, pTopG = 0.89, pTopB = 0.86;
      // Signed area sign makes outward normals symmetric across tile borders regardless of center offset
      const outerSign = signedRingAreaXZ(pX, pZ) >= 0 ? 1 : -1;

      // Top plain-asphalt sloped polygon deck
      for (let t = 0; t < tris.length; t += 3) {
        const ia = tris[t];
        const ib = tris[t + 1];
        const ic = tris[t + 2];
        const ax = vX[ia];
        const az = vZ[ia];
        const bx = vX[ib];
        const bz = vZ[ib];
        const cx = vX[ic];
        const cz = vZ[ic];
        if (fixWinding && Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-4) {
          continue;
        }
        const ay = evalJunctionSurfaceY(j, ax, az);
        const by = evalJunctionSurfaceY(j, bx, bz);
        const cy = evalJunctionSurfaceY(j, cx, cz);

        pushTri(
          juncBuf,
          ax, ay, az,
          bx, by, bz,
          cx, cy, cz,
          pnx, pny, pnz,
          ax * 0.1, az * 0.1,
          bx * 0.1, bz * 0.1,
          cx * 0.1, cz * 0.1,
          tint, tint, tint
        );

        // Concrete underside soffit for promoted bridge-deck junctions (emitted to concrete buffer, not juncBuf)
        if (isBridgeDeckJ) {
          const crossY = (cz - az) * (bx - ax) - (cx - ax) * (bz - az);
          if (crossY >= 0) {
            pushTri(
              concBuf,
              ax, ay - deckThick, az,
              cx, cy - deckThick, cz,
              bx, by - deckThick, bz,
              -pnx, -pny, -pnz,
              ax * 0.1, az * 0.1,
              cx * 0.1, cz * 0.1,
              bx * 0.1, bz * 0.1,
              0.68, 0.69, 0.70
            );
          } else {
            pushTri(
              concBuf,
              ax, ay - deckThick, az,
              bx, by - deckThick, bz,
              cx, cy - deckThick, cz,
              -pnx, -pny, -pnz,
              ax * 0.1, az * 0.1,
              bx * 0.1, bz * 0.1,
              cx * 0.1, cz * 0.1,
              0.68, 0.69, 0.70
            );
          }
        }

        triCoords.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        triMeta.push(metaByte);
      }

      // Outer edges: bridge deck fascia/parapet, cut-over-lower-road vertical slab closure, or earth skirt
      const pCount = pX.length;
      for (let e = 0; e < pCount; e++) {
        if (pLeg[e]) continue;
        const e1 = (e + 1) % pCount;
        const ax = pX[e];
        const az = pZ[e];
        const bx = pX[e1];
        const bz = pZ[e1];
        const edgeLen = Math.hypot(bx - ax, bz - az);
        if (fixWinding && edgeLen < 0.02) continue;
        const yA = evalJunctionSurfaceY(j, ax, az);
        const yB = evalJunctionSurfaceY(j, bx, bz);
        const isCutEdge = Boolean(fixWinding && pCutOverLower && pCutOverLower[e]);

        const dx = bx - ax;
        const dz = bz - az;
        const len = edgeLen || 1;
        // Deterministic outward normal from polygon winding (independent of tile center)
        let nx = (dz / len) * outerSign;
        let nz = (-dx / len) * outerSign;
        if (!fixWinding) {
          const mx = 0.5 * (ax + bx) - j.centerX;
          const mz = 0.5 * (az + bz) - j.centerZ;
          if (nx * mx + nz * mz < 0) {
            nx = -nx;
            nz = -nz;
          }
        }

        // Promoted bridge-deck junction: solid concrete slab fascia + parapet curb/rail
        if (isBridgeDeckJ) {
          const pt = BRIDGE_PARAPET_THICKNESS_M;
          const ph = BRIDGE_PARAPET_HEIGHT_M;
          const aoX = ax + nx * pt, aoZ = az + nz * pt;
          const boX = bx + nx * pt, boZ = bz + nz * pt;
          const v0 = 0, v1 = edgeLen * 0.25;
          // Outer girder fascia + parapet face
          pushOrientedQuad(concBuf, ax + nx * pt, yA - deckThick, az + nz * pt, boX, yB - deckThick, boZ, boX, yB + ph, boZ, aoX, yA + ph, aoZ, nx, 0, nz, v0, 0, v1, 1, gR, gG, gB);
          // Inner parapet face
          pushOrientedQuad(concBuf, bx, yB, bz, ax, yA, az, ax, yA + ph, az, bx, yB + ph, bz, -nx, 0, -nz, v0, 0, v1, 1, pR, pG, pB);
          // Parapet top cap
          pushOrientedQuad(concBuf, ax, yA + ph, az, bx, yB + ph, bz, boX, yB + ph, boZ, aoX, yA + ph, aoZ, 0, 1, 0, v0, 0, v1, 0.2, pTopR, pTopG, pTopB);
          // Underside parapet lip
          pushOrientedQuad(concBuf, ax, yA - deckThick, az, aoX, yA - deckThick, aoZ, boX, yB - deckThick, boZ, bx, yB - deckThick, bz, 0, -1, 0, v0, 0, v1, 0.2, 0.68, 0.69, 0.70);
          continue;
        }

        // Clipped edge overhanging a lower road: emit solid vertical concrete slab closure instead of dangling skirt
        if (isCutEdge) {
          const v0 = 0, v1 = edgeLen * 0.25;
          pushOrientedQuad(concBuf, ax, yA - deckThick, az, bx, yB - deckThick, bz, bx, yB, bz, ax, yA, az, nx, 0, nz, v0, 0, v1, 0.5, gR, gG, gB);
          continue;
        }

        const tA = sampleLocalTileHeightY(gradedGrid, tileSizeM, ax, az);
        const tB = sampleLocalTileHeightY(gradedGrid, tileSizeM, bx, bz);
        if (yA - tA <= SKIRT_MIN_CLEARANCE_M && yB - tB <= SKIRT_MIN_CLEARANCE_M) continue;

        if (
          fixWinding &&
          hitsAdjacentRoadDeck(0.5 * (ax + bx) + nx * 0.25, 0.5 * (az + bz) + nz * 0.25, 0.5 * (yA + yB))
        ) {
          continue;
        }
        if (
          nearWallFn &&
          (nearWallFn(ax, az) ||
            nearWallFn(bx, bz) ||
            nearWallFn(0.5 * (ax + bx), 0.5 * (az + bz)) ||
            (jSwPad > 0 &&
              (nearWallFn(ax + nx * jSwPad, az + nz * jSwPad) ||
                nearWallFn(bx + nx * jSwPad, bz + nz * jSwPad))))
        ) {
          continue;
        }
        const saX = ax + nx * ROAD_SKIRT_WIDTH_M;
        const saZ = az + nz * ROAD_SKIRT_WIDTH_M;
        const sbX = bx + nx * ROAD_SKIRT_WIDTH_M;
        const sbZ = bz + nz * ROAD_SKIRT_WIDTH_M;
        const skirtDropM = fixWinding ? Math.max(ROAD_SKIRT_DROP_M, 2.5) : ROAD_SKIRT_DROP_M;
        const syA = Math.max(yA - skirtDropM, Math.min(yA - 0.05, tA - 0.15));
        const syB = Math.max(yB - skirtDropM, Math.min(yB - 0.05, tB - 0.15));
        if (fixWinding) {
          const ux = sbX - ax, uy = syB - yA, uz = sbZ - az;
          const vx = bx - ax, vy = yB - yA, vz = bz - az;
          const fnx = uy * vz - uz * vy;
          const fny = uz * vx - ux * vz;
          const fnz = ux * vy - uy * vx;
          if (fnx * nx + fny * 0.52 + fnz * nz < 0) {
            pushTri(juncBuf, ax, yA, az, bx, yB, bz, sbX, syB, sbZ, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0.12, 0, 0.12, 1, skirtTint, skirtTint, skirtTint);
            pushTri(juncBuf, ax, yA, az, sbX, syB, sbZ, saX, syA, saZ, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0.12, 1, 0, 1, skirtTint, skirtTint, skirtTint);
          } else {
            pushTri(juncBuf, ax, yA, az, sbX, syB, sbZ, bx, yB, bz, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0.12, 1, 0.12, 0, skirtTint, skirtTint, skirtTint);
            pushTri(juncBuf, ax, yA, az, saX, syA, saZ, sbX, syB, sbZ, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0, 1, 0.12, 1, skirtTint, skirtTint, skirtTint);
          }
        } else {
          pushTri(juncBuf, ax, yA, az, sbX, syB, sbZ, bx, yB, bz, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0.12, 1, 0.12, 0, skirtTint, skirtTint, skirtTint);
          pushTri(juncBuf, ax, yA, az, saX, syA, saZ, sbX, syB, sbZ, nx * 0.85, 0.52, nz * 0.85, 0, 0, 0, 1, 0.12, 1, skirtTint, skirtTint, skirtTint);
        }
      }

      // Close clipped interior holes over lower roads with solid vertical concrete slab thickness
      if (fixWinding && holes && holeCutFlags) {
        for (let hi = 0; hi < holes.length; hi++) {
          const hx = holes[hi].x;
          const hz = holes[hi].z;
          const hf = holeCutFlags[hi];
          if (!hf || hx.length < 3) continue;
          const holeSign = signedRingAreaXZ(hx, hz) >= 0 ? -1 : 1; // point inward toward hole void
          for (let e = 0; e < hx.length; e++) {
            if (!hf[e]) continue;
            const e1 = (e + 1) % hx.length;
            const ax = hx[e], az = hz[e];
            const bx = hx[e1], bz = hz[e1];
            const edgeLen = Math.hypot(bx - ax, bz - az);
            if (edgeLen < 0.02) continue;
            const yA = evalJunctionSurfaceY(j, ax, az);
            const yB = evalJunctionSurfaceY(j, bx, bz);
            const hnx = ((bz - az) / edgeLen) * holeSign;
            const hnz = (-(bx - ax) / edgeLen) * holeSign;
            pushOrientedQuad(concBuf, ax, yA - deckThick, az, bx, yB - deckThick, bz, bx, yB, bz, ax, yA, az, hnx, 0, hnz, 0, 0, edgeLen * 0.25, 0.5, gR, gG, gB);
          }
        }
      }
    };

    const primaryTris =
      j.clippedHoles && j.clippedHoles.length > 0 && j.clippedTriIndices
        ? j.clippedTriIndices
        : j.triIndices;
    emitPolyPiece(
      j.polyX,
      j.polyZ,
      j.polyEdgeIsLeg,
      primaryTris,
      j.clippedHoles,
      j.polyEdgeIsCutOverLowerRoad,
      j.cutOverLowerRoadHoleEdges
    );
    if (j.extraClippedPolys) {
      for (let ep = 0; ep < j.extraClippedPolys.length; ep++) {
        const piece = j.extraClippedPolys[ep];
        emitPolyPiece(
          piece.polyX,
          piece.polyZ,
          piece.polyEdgeIsLeg,
          piece.triIndices,
          piece.holes,
          piece.polyEdgeIsCutOverLowerRoad,
          piece.cutOverLowerRoadHoleEdges
        );
      }
    }

    // Road markings OUTSIDE the junction polygon (following attached road deck in experimental mode)
    for (let li = 0; li < j.legs.length; li++) {
      const leg = j.legs[li];
      if (!leg.hasStopLine && !leg.hasCrosswalk) continue;
      const attached = legRoadMap?.get(`${j.id}:${leg.cutX.toFixed(2)}:${leg.cutZ.toFixed(2)}`) ?? null;
      if (fixWinding && !attached) continue;
      const dirX = leg.dirX;
      const dirZ = leg.dirZ;
      const rx = -dirZ;
      const rz = dirX;
      const halfW = Math.max(1.5, leg.widthM * 0.5);

      const sampleMarkY = (x: number, z: number): number => {
        if (attached) {
          return sampleProfileDeckY(attached.prof, attached.atStart, x, z) + 0.018;
        }
        return evalJunctionSurfaceY(j, x, z) + 0.018;
      };

      const emitQuad = (d0: number, d1: number, lat0: number, lat1: number) => {
        const ax = leg.cutX + dirX * d0 + rx * lat0;
        const az = leg.cutZ + dirZ * d0 + rz * lat0;
        const bx = leg.cutX + dirX * d1 + rx * lat0;
        const bz = leg.cutZ + dirZ * d1 + rz * lat0;
        const cx = leg.cutX + dirX * d1 + rx * lat1;
        const cz = leg.cutZ + dirZ * d1 + rz * lat1;
        const dxp = leg.cutX + dirX * d0 + rx * lat1;
        const dzp = leg.cutZ + dirZ * d0 + rz * lat1;
        const ay = sampleMarkY(ax, az);
        const by = sampleMarkY(bx, bz);
        const cy = sampleMarkY(cx, cz);
        const dy = sampleMarkY(dxp, dzp);
        if (fixWinding) {
          pushTri(markBuf, ax, ay, az, cx, cy, cz, bx, by, bz, pnx, pny, pnz, 0, 0, 1, 1, 0, 1, 0.94, 0.95, 0.96);
          pushTri(markBuf, ax, ay, az, dxp, dy, dzp, cx, cy, cz, pnx, pny, pnz, 0, 0, 1, 0, 1, 1, 0.94, 0.95, 0.96);
        } else {
          pushTri(markBuf, ax, ay, az, bx, by, bz, cx, cy, cz, pnx, pny, pnz, 0, 0, 0, 1, 1, 1, 0.94, 0.95, 0.96);
          pushTri(markBuf, ax, ay, az, cx, cy, cz, dxp, dy, dzp, pnx, pny, pnz, 0, 0, 1, 1, 1, 0, 0.94, 0.95, 0.96);
        }
      };

      // Skip markings on short inter-junction connectors where a stop bar or zebra would land on the neighboring junction or transition kink.
      const skipStubMarkings =
        fixWinding && attached != null && attached.endsAtOtherRealJ && attached.chainLen < 4.0 && !j.hasTrafficSignal;

      // Zebra crosswalk (stripes parallel to leg direction)
      if (leg.hasCrosswalk && !skipStubMarkings && (!fixWinding || !attached || attached.prof.dists[attached.prof.count - 1] >= 3.2)) {
        const stripeW = 0.60;
        const gapW = 0.65;
        const step = stripeW + gapW;
        const startLat = -halfW + 0.45;
        const endLat = halfW - 0.45;
        for (let lat = startLat; lat + stripeW <= endLat + 0.01; lat += step) {
          emitQuad(0.6, 3.0, lat, Math.min(lat + stripeW, endLat));
        }
      }

      // Stop line (transverse bar before crosswalk or cut point)
      if (leg.hasStopLine && !skipStubMarkings) {
        const stopD0 = leg.hasCrosswalk ? 3.6 : 0.55;
        const stopD1 = stopD0 + 0.42;
        if (!fixWinding || !attached || attached.prof.dists[attached.prof.count - 1] >= stopD1 + 0.25) {
          emitQuad(stopD0, stopD1, -halfW + 0.25, halfW - 0.25);
        }
      }
    }
  }

  return {
    geometry: finalizeLayerBuf(juncBuf),
    markings: finalizeLayerBuf(markBuf),
    concreteGeometry: finalizeLayerBuf(concBuf),
    collisionTris: new Float32Array(triCoords),
    collisionMeta: new Uint8Array(triMeta),
    triCount: triMeta.length,
  };
}

/**
 * Emits a terrain-conformed polygon triangle recursively subdivided along long edges
 * so parks and plazas hug hillside curvature and follow the road-graded heightfield underneath streets.
 */
function emitSubdividedConformedTri(
  buf: ArchLayerBuffer,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  yOffset: number,
  ax: number, az: number, ay: number,
  bx: number, bz: number, by: number,
  cx: number, cz: number, cy: number,
  r: number, g: number, b: number,
  maxEdgeSq: number,
  depth: number,
  greenClipIndex?: GreenClipObstacleIndex | null,
  clipTrenchVoid = false
): void {
  if (depth > 0) {
    const dabSq = (bx - ax) * (bx - ax) + (bz - az) * (bz - az);
    const dbcSq = (cx - bx) * (cx - bx) + (cz - bz) * (cz - bz);
    const dcaSq = (ax - cx) * (ax - cx) + (az - cz) * (az - cz);
    if (dabSq > maxEdgeSq || dbcSq > maxEdgeSq || dcaSq > maxEdgeSq) {
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const my = sampleLocalTileHeightY(grid, tileSizeM, mx, mz) + yOffset;
      const nx = (bx + cx) * 0.5;
      const nz = (bz + cz) * 0.5;
      const ny = sampleLocalTileHeightY(grid, tileSizeM, nx, nz) + yOffset;
      const ox = (cx + ax) * 0.5;
      const oz = (cz + az) * 0.5;
      const oy = sampleLocalTileHeightY(grid, tileSizeM, ox, oz) + yOffset;
      const nextDepth = depth - 1;
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, ax, az, ay, mx, mz, my, ox, oz, oy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid);
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, mx, mz, my, bx, bz, by, nx, nz, ny, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid);
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, ox, oz, oy, nx, nz, ny, cx, cz, cy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid);
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, mx, mz, my, nx, nz, ny, ox, oz, oy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid);
      return;
    }
  }

  // Upward surface normal matching local triangle slope
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  let normX = uy * vz - uz * vy;
  let normY = uz * vx - ux * vz;
  let normZ = ux * vy - uy * vx;
  if (normY < 0) {
    normX = -normX;
    normY = -normY;
    normZ = -normZ;
  }
  const len = Math.hypot(normX, normY, normZ) || 1;
  const fnx = normX / len;
  const fny = normY / len;
  const fnz = normZ / len;

  if (greenClipIndex) {
    const clipped = clipGreenTriangleByBand(
      ax, ay, az, bx, by, bz, cx, cy, cz, greenClipIndex, { clipTrenchVoid }
    );
    if (clipped !== null) {
      if (clipped.length === 0) return;
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      const invDet = Math.abs(det) > 1e-8 ? 1 / det : 0;
      const evalY = (px: number, pz: number): number => {
        if (invDet === 0) return (ay + by + cy) / 3;
        const w0 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) * invDet;
        const w1 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) * invDet;
        const w2 = 1 - w0 - w1;
        return w0 * ay + w1 * by + w2 * cy;
      };
      for (let pi = 0; pi < clipped.length; pi++) {
        const poly = clipped[pi];
        const contour = poly.outer.map((p) => new THREE.Vector2(p.x, p.z));
        const holes = poly.holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.z)));
        const allPts = contour.slice();
        for (let hi = 0; hi < holes.length; hi++) allPts.push(...holes[hi]);
        const subTris = THREE.ShapeUtils.triangulateShape(contour, holes);
        for (let ti = 0; ti < subTris.length; ti++) {
          const [ia, ib, ic] = subTris[ti];
          const pa = allPts[ia];
          const pb = allPts[ib];
          const pc = allPts[ic];
          const crossY = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
          const ya = evalY(pa.x, pa.y);
          const yb = evalY(pb.x, pb.y);
          const yc = evalY(pc.x, pc.y);
          if (crossY <= 0) {
            pushTri(buf, pa.x, ya, pa.y, pb.x, yb, pb.y, pc.x, yc, pc.y, fnx, fny, fnz, pa.x / 16, pa.y / 16, pb.x / 16, pb.y / 16, pc.x / 16, pc.y / 16, r, g, b);
          } else {
            pushTri(buf, pa.x, ya, pa.y, pc.x, yc, pc.y, pb.x, yb, pb.y, fnx, fny, fnz, pa.x / 16, pa.y / 16, pc.x / 16, pc.y / 16, pb.x / 16, pb.y / 16, r, g, b);
          }
        }
      }
      return;
    }
  }

  pushTri(
    buf,
    ax, ay, az,
    bx, by, bz,
    cx, cy, cz,
    fnx, fny, fnz,
    ax / 16, az / 16,
    bx / 16, bz / 16,
    cx / 16, cz / 16,
    r, g, b
  );
}

function appendPolygonFlat(
  buf: ArchLayerBuffer,
  ptsDm: ReadonlyArray<number>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  yOffset: number,
  r: number,
  g: number,
  b: number,
  conformToTerrain = false,
  maxEdgeM = 18.0,
  maxDepth = 2,
  greenClipIndex?: GreenClipObstacleIndex | null,
  clipTrenchVoid = false
): void {
  const n = Math.floor(ptsDm.length / 2);
  if (n < 3) return;
  const contour: THREE.Vector2[] = [];
  const vertYs: number[] = [];
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    const x = ptsDm[i * 2] * 0.1;
    const z = ptsDm[i * 2 + 1] * 0.1;
    contour.push(new THREE.Vector2(x, z));
    const h = sampleLocalTileHeightY(grid, tileSizeM, x, z);
    vertYs.push(h + yOffset);
    sumY += h;
  }
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const avgY = sumY / n + yOffset;
  const maxEdgeSq = maxEdgeM * maxEdgeM;
  for (let t = 0; t < tris.length; t++) {
    const [ia, ib, ic] = tris[t];
    const a = contour[ia];
    const bPt = contour[ib];
    const c = contour[ic];
    // Ensure upward-facing winding (+Y)
    const crossY = (bPt.x - a.x) * (c.y - a.y) - (bPt.y - a.y) * (c.x - a.x);
    if (!conformToTerrain) {
      if (crossY <= 0) {
        pushTri(buf, a.x, avgY, a.y, bPt.x, avgY, bPt.y, c.x, avgY, c.y, 0, 1, 0, a.x / 16, a.y / 16, bPt.x / 16, bPt.y / 16, c.x / 16, c.y / 16, r, g, b);
      } else {
        pushTri(buf, a.x, avgY, a.y, c.x, avgY, c.y, bPt.x, avgY, bPt.y, 0, 1, 0, a.x / 16, a.y / 16, c.x / 16, c.y / 16, bPt.x / 16, bPt.y / 16, r, g, b);
      }
    } else if (crossY <= 0) {
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, a.x, a.y, vertYs[ia], bPt.x, bPt.y, vertYs[ib], c.x, c.y, vertYs[ic], r, g, b, maxEdgeSq, maxDepth, greenClipIndex, clipTrenchVoid);
    } else {
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, a.x, a.y, vertYs[ia], c.x, c.y, vertYs[ic], bPt.x, bPt.y, vertYs[ib], r, g, b, maxEdgeSq, maxDepth, greenClipIndex, clipTrenchVoid);
    }
  }
}

function pushWaterTriUp(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number, au: number, av: number,
  bx: number, by: number, bz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cu: number, cv: number
): void {
  const crossY = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  if (Math.abs(crossY) < 1e-6) return;
  if (crossY <= 0) {
    pushTri(buf, ax, ay, az, bx, by, bz, cx, cy, cz, 0, 1, 0, au, av, bu, bv, cu, cv, 1, 1, 1);
  } else {
    pushTri(buf, ax, ay, az, cx, cy, cz, bx, by, bz, 0, 1, 0, au, av, cu, cv, bu, bv, 1, 1, 1);
  }
}

function appendContinuousLinearWaterRibbon(
  buf: ArchLayerBuffer,
  w: TileWater,
  prof: TileWaterProfiles['byWaterIndex'][number],
  grid: DecodedHeightGrid,
  tileSizeM: number
): void {
  const pts = w.ptsDm;
  const rawN = Math.floor(pts.length / 2);
  if (rawN < 2) return;

  // Deduplicate consecutive vertices closer than 0.05 m while preserving exact arc lengths
  const xs: number[] = [];
  const zs: number[] = [];
  const sArr: number[] = [];
  const ys: number[] = [];
  let sAccum = 0;
  for (let k = 0; k < rawN; k++) {
    const x = pts[k * 2] * 0.1;
    const z = pts[k * 2 + 1] * 0.1;
    if (k > 0) {
      const seg = Math.hypot(x - pts[(k - 1) * 2] * 0.1, z - pts[(k - 1) * 2 + 1] * 0.1);
      sAccum += seg;
      if (xs.length > 0 && Math.hypot(x - xs[xs.length - 1], z - zs[zs.length - 1]) < 0.05) {
        if (k === rawN - 1) {
          xs[xs.length - 1] = x;
          zs[zs.length - 1] = z;
          sArr[sArr.length - 1] = sAccum;
          ys[ys.length - 1] = prof ? evalLinearWaterY(prof, sAccum) : sampleLocalTileHeightY(grid, tileSizeM, x, z);
        }
        continue;
      }
    }
    xs.push(x);
    zs.push(z);
    sArr.push(sAccum);
    ys.push(prof ? evalLinearWaterY(prof, sAccum) : sampleLocalTileHeightY(grid, tileSizeM, x, z));
  }

  const n = xs.length;
  if (n < 2) return;
  const halfW = Math.max(1.2, (w.widthDm * 0.1) * 0.5);

  const segCount = n - 1;
  const dirX = new Float64Array(segCount);
  const dirZ = new Float64Array(segCount);
  const normX = new Float64Array(segCount);
  const normZ = new Float64Array(segCount);
  const segLen = new Float64Array(segCount);
  for (let k = 0; k < segCount; k++) {
    const dx = xs[k + 1] - xs[k];
    const dz = zs[k + 1] - zs[k];
    const len = Math.hypot(dx, dz);
    segLen[k] = len;
    const inv = len > 1e-6 ? 1 / len : 0;
    dirX[k] = dx * inv;
    dirZ[k] = dz * inv;
    // Left perpendicular (matches upward winding with (L0, L1, R1))
    normX[k] = -dirZ[k];
    normZ[k] = dirX[k];
  }

  // Per-segment start/end left/right offsets (shared exactly on miter joints, beveled on sharp turns)
  const startLX = new Float64Array(segCount);
  const startLZ = new Float64Array(segCount);
  const startRX = new Float64Array(segCount);
  const startRZ = new Float64Array(segCount);
  const endLX = new Float64Array(segCount);
  const endLZ = new Float64Array(segCount);
  const endRX = new Float64Array(segCount);
  const endRZ = new Float64Array(segCount);

  startLX[0] = xs[0] + normX[0] * halfW;
  startLZ[0] = zs[0] + normZ[0] * halfW;
  startRX[0] = xs[0] - normX[0] * halfW;
  startRZ[0] = zs[0] - normZ[0] * halfW;
  endLX[segCount - 1] = xs[n - 1] + normX[segCount - 1] * halfW;
  endLZ[segCount - 1] = zs[n - 1] + normZ[segCount - 1] * halfW;
  endRX[segCount - 1] = xs[n - 1] - normX[segCount - 1] * halfW;
  endRZ[segCount - 1] = zs[n - 1] - normZ[segCount - 1] * halfW;

  for (let k = 1; k < n - 1; k++) {
    const n0x = normX[k - 1], n0z = normZ[k - 1];
    const n1x = normX[k], n1z = normZ[k];
    const bx = n0x + n1x;
    const bz = n0z + n1z;
    const bLen = Math.hypot(bx, bz);
    const minLen = segLen[k - 1] < segLen[k] ? segLen[k - 1] : segLen[k];
    let useMiter = false;
    let ox = 0;
    let oz = 0;
    if (bLen > 1e-4) {
      const mx = bx / bLen;
      const mz = bz / bLen;
      const cosHalf = mx * n0x + mz * n0z;
      const miterTooWideForShortSeg = minLen < halfW * 1.2 && cosHalf < 0.96;
      if (cosHalf >= 0.45 && !miterTooWideForShortSeg) {
        const scale = Math.min(2.0, 1.0 / cosHalf) * halfW;
        ox = mx * scale;
        oz = mz * scale;
        useMiter = true;
      }
    }
    if (useMiter) {
      const lx = xs[k] + ox, lz = zs[k] + oz;
      const rx = xs[k] - ox, rz = zs[k] - oz;
      endLX[k - 1] = lx; endLZ[k - 1] = lz;
      endRX[k - 1] = rx; endRZ[k - 1] = rz;
      startLX[k] = lx; startLZ[k] = lz;
      startRX[k] = rx; startRZ[k] = rz;
    } else {
      endLX[k - 1] = xs[k] + n0x * halfW; endLZ[k - 1] = zs[k] + n0z * halfW;
      endRX[k - 1] = xs[k] - n0x * halfW; endRZ[k - 1] = zs[k] - n0z * halfW;
      startLX[k] = xs[k] + n1x * halfW; startLZ[k] = zs[k] + n1z * halfW;
      startRX[k] = xs[k] - n1x * halfW; startRZ[k] = zs[k] - n1z * halfW;
      // Watertight bevel fan sharing exact center elevation y[k]
      const vk = sArr[k] / 18;
      pushWaterTriUp(
        buf,
        xs[k], ys[k], zs[k], 0.5, vk,
        endLX[k - 1], ys[k], endLZ[k - 1], 0, vk,
        startLX[k], ys[k], startLZ[k], 0, vk
      );
      pushWaterTriUp(
        buf,
        xs[k], ys[k], zs[k], 0.5, vk,
        endRX[k - 1], ys[k], endRZ[k - 1], 1, vk,
        startRX[k], ys[k], startRZ[k], 1, vk
      );
    }
  }

  for (let k = 0; k < segCount; k++) {
    const y0 = ys[k];
    const y1 = ys[k + 1];
    const v0 = sArr[k] / 18;
    const v1 = sArr[k + 1] / 18;
    pushWaterTriUp(
      buf,
      startLX[k], y0, startLZ[k], 0, v0,
      endLX[k], y1, endLZ[k], 0, v1,
      endRX[k], y1, endRZ[k], 1, v1
    );
    pushWaterTriUp(
      buf,
      startLX[k], y0, startLZ[k], 0, v0,
      endRX[k], y1, endRZ[k], 1, v1,
      startRX[k], y0, startRZ[k], 1, v0
    );
  }
}

function buildWaterGeometryData(
  water: ReadonlyArray<TileWater>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  _gradedGrid?: DecodedHeightGrid,
  waterProfiles?: TileWaterProfiles | null,
  continuousRibbon = false
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  const profiles = waterProfiles ?? buildTileWaterProfiles(water, grid, tileSizeM);

  for (let i = 0; i < water.length; i++) {
    const w = water[i];
    const prof = profiles.byWaterIndex[i];
    if (w.isPolygon) {
      const n = Math.floor(w.ptsDm.length / 2);
      if (n < 3) continue;
      const contour: THREE.Vector2[] = [];
      const vertYs: number[] = [];
      for (let k = 0; k < n; k++) {
        const x = w.ptsDm[k * 2] * 0.1;
        const z = w.ptsDm[k * 2 + 1] * 0.1;
        contour.push(new THREE.Vector2(x, z));
        const y = prof ? evalWaterProfileAt(prof, x, z) : sampleLocalTileHeightY(grid, tileSizeM, x, z);
        vertYs.push(y);
      }
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      for (let t = 0; t < tris.length; t++) {
        const [ia, ib, ic] = tris[t];
        const a = contour[ia];
        const bPt = contour[ib];
        const c = contour[ic];
        const ya = vertYs[ia];
        const yb = vertYs[ib];
        const yc = vertYs[ic];
        const crossY = (bPt.x - a.x) * (c.y - a.y) - (bPt.y - a.y) * (c.x - a.x);
        if (crossY <= 0) {
          pushTri(buf, a.x, ya, a.y, bPt.x, yb, bPt.y, c.x, yc, c.y, 0, 1, 0, a.x / 16, a.y / 16, bPt.x / 16, bPt.y / 16, c.x / 16, c.y / 16, 0.9, 0.96, 1.0);
        } else {
          pushTri(buf, a.x, ya, a.y, c.x, yc, c.y, bPt.x, yb, bPt.y, 0, 1, 0, a.x / 16, a.y / 16, c.x / 16, c.y / 16, bPt.x / 16, bPt.y / 16, 0.9, 0.96, 1.0);
        }
      }
    } else if (continuousRibbon) {
      appendContinuousLinearWaterRibbon(buf, w, prof, grid, tileSizeM);
    } else {
      const pts = w.ptsDm;
      const n = Math.floor(pts.length / 2);
      if (n < 2) continue;
      const halfW = Math.max(1.2, (w.widthDm * 0.1) * 0.5);
      const segY: number[] = new Array(n);
      let sAccum = 0;
      for (let k = 0; k < n; k++) {
        const x = pts[k * 2] * 0.1;
        const z = pts[k * 2 + 1] * 0.1;
        if (k > 0) {
          sAccum += Math.hypot(x - pts[(k - 1) * 2] * 0.1, z - pts[(k - 1) * 2 + 1] * 0.1);
        }
        segY[k] = prof ? evalLinearWaterY(prof, sAccum) : sampleLocalTileHeightY(grid, tileSizeM, x, z);
      }

      // Clamp consecutive vertex delta using shortest quad edge (bend-safe <= WATER_MAX_SLOPE < 2%)
      let vDist = 0;
      for (let k = 0; k < n - 1; k++) {
        const x0 = pts[k * 2] * 0.1;
        const z0 = pts[k * 2 + 1] * 0.1;
        const x1 = pts[(k + 1) * 2] * 0.1;
        const z1 = pts[(k + 1) * 2 + 1] * 0.1;
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const px = (-dz / len) * halfW;
        const pz = (dx / len) * halfW;
        let y0 = segY[k];
        let y1 = segY[k + 1];
        const maxDy = len * WATER_MAX_SLOPE;
        if (Math.abs(y1 - y0) > maxDy) {
          const mid = 0.5 * (y0 + y1);
          const sign = y1 >= y0 ? 1 : -1;
          y0 = mid - sign * 0.5 * maxDy;
          y1 = mid + sign * 0.5 * maxDy;
        }
        const v0 = vDist / 18;
        vDist += len;
        const v1 = vDist / 18;
        pushTri(buf, x0 + px, y0, z0 + pz, x1 + px, y1, z1 + pz, x1 - px, y1, z1 - pz, 0, 1, 0, 0, v0, 0, v1, 1, v1, 1, 1, 1);
        pushTri(buf, x0 + px, y0, z0 + pz, x1 - px, y1, z1 - pz, x0 - px, y0, z0 - pz, 0, 1, 0, 0, v0, 1, v1, 1, v0, 1, 1, 1);
      }
    }
  }
  return finalizeLayerBuf(buf);
}

export function isPlazaParkName(name: string): boolean {
  if (!name) return false;
  const n = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return n.includes('parque principal') || n.includes('plaza');
}

function appendCorridorMediansToBuf(
  buf: ArchLayerBuffer,
  corridorInfo: CorridorAnalysisResult | null | undefined,
  kind: 'grass' | 'concrete',
  greenClipIndex?: GreenClipObstacleIndex | null
): void {
  if (!corridorInfo || corridorInfo.medians.length === 0) return;
  const r = kind === 'grass' ? 0.34 : 0.80;
  const g = kind === 'grass' ? 0.56 : 0.79;
  const b = kind === 'grass' ? 0.30 : 0.76;
  for (let i = 0; i < corridorInfo.medians.length; i++) {
    const q = corridorInfo.medians[i];
    if (q.kind !== kind) continue;
    if (kind === 'grass' && greenClipIndex) {
      const clipped = clipCorridorGrassMedianQuad(q, greenClipIndex);
      if (clipped !== null) {
        if (clipped.length === 0) continue;
        const det = (q.z1 - q.z2) * (q.x0 - q.x2) + (q.x2 - q.x1) * (q.z0 - q.z2);
        const invDet = Math.abs(det) > 1e-8 ? 1 / det : 0;
        const evalY = (px: number, pz: number): number => {
          if (invDet === 0) return (q.y0 + q.y1 + q.y2 + q.y3) * 0.25;
          const w0 = ((q.z1 - q.z2) * (px - q.x2) + (q.x2 - q.x1) * (pz - q.z2)) * invDet;
          const w1 = ((q.z2 - q.z0) * (px - q.x2) + (q.x0 - q.x2) * (pz - q.z2)) * invDet;
          const w2 = 1 - w0 - w1;
          return w0 * q.y0 + w1 * q.y1 + w2 * q.y2;
        };
        for (let pi = 0; pi < clipped.length; pi++) {
          const poly = clipped[pi];
          const contour = poly.outer.map((p) => new THREE.Vector2(p.x, p.z));
          const holes = poly.holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.z)));
          const allPts = contour.slice();
          for (let hi = 0; hi < holes.length; hi++) allPts.push(...holes[hi]);
          const subTris = THREE.ShapeUtils.triangulateShape(contour, holes);
          for (let ti = 0; ti < subTris.length; ti++) {
            const [ia, ib, ic] = subTris[ti];
            const pa = allPts[ia];
            const pb = allPts[ib];
            const pc = allPts[ic];
            const crossY = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
            const ya = evalY(pa.x, pa.y);
            const yb = evalY(pb.x, pb.y);
            const yc = evalY(pc.x, pc.y);
            if (crossY <= 0) {
              pushTriSmooth(buf, pa.x, ya, pa.y, q.nx, q.ny, q.nz, 0, 0, pb.x, yb, pb.y, q.nx, q.ny, q.nz, 0, 1, pc.x, yc, pc.y, q.nx, q.ny, q.nz, 1, 1, r, g, b);
            } else {
              pushTriSmooth(buf, pa.x, ya, pa.y, q.nx, q.ny, q.nz, 0, 0, pc.x, yc, pc.y, q.nx, q.ny, q.nz, 1, 1, pb.x, yb, pb.y, q.nx, q.ny, q.nz, 0, 1, r, g, b);
            }
          }
        }
        continue;
      }
    }
    const crossY = (q.x1 - q.x0) * (q.z2 - q.z0) - (q.z1 - q.z0) * (q.x2 - q.x0);
    if (crossY <= 0) {
      pushTriSmooth(buf, q.x0, q.y0, q.z0, q.nx, q.ny, q.nz, 0, 0, q.x1, q.y1, q.z1, q.nx, q.ny, q.nz, 0, 1, q.x2, q.y2, q.z2, q.nx, q.ny, q.nz, 1, 1, r, g, b);
      pushTriSmooth(buf, q.x0, q.y0, q.z0, q.nx, q.ny, q.nz, 0, 0, q.x2, q.y2, q.z2, q.nx, q.ny, q.nz, 1, 1, q.x3, q.y3, q.z3, q.nx, q.ny, q.nz, 1, 0, r, g, b);
    } else {
      pushTriSmooth(buf, q.x0, q.y0, q.z0, q.nx, q.ny, q.nz, 0, 0, q.x2, q.y2, q.z2, q.nx, q.ny, q.nz, 1, 1, q.x1, q.y1, q.z1, q.nx, q.ny, q.nz, 0, 1, r, g, b);
      pushTriSmooth(buf, q.x0, q.y0, q.z0, q.nx, q.ny, q.nz, 0, 0, q.x3, q.y3, q.z3, q.nx, q.ny, q.nz, 1, 0, q.x2, q.y2, q.z2, q.nx, q.ny, q.nz, 1, 1, r, g, b);
    }
  }
}

function buildGreenGeometryData(
  green: ReadonlyArray<TileGreenArea>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  maxEdgeM = 4.0,
  corridorInfo?: CorridorAnalysisResult | null,
  maxDepth = 6,
  greenClipIndex?: GreenClipObstacleIndex | null
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  for (let i = 0; i < green.length; i++) {
    const g = green[i];
    if (g.kind === 3) continue; // skip broad urban landuse tint to avoid covering terrain/roads
    if (g.kind === 0 && isPlazaParkName(g.name)) continue; // plazas draw with stone floor instead of grass
    const r = g.kind === 0 ? 0.34 : g.kind === 1 ? 0.28 : 0.30;
    const gr = g.kind === 0 ? 0.56 : g.kind === 1 ? 0.62 : 0.52;
    const b = g.kind === 0 ? 0.30 : g.kind === 1 ? 0.26 : 0.24;
    // Conformed tightly onto the road-graded heightfield (edges <= 4 m) at +0.02 m
    appendPolygonFlat(buf, g.ptsDm, grid, tileSizeM, 0.02, r, gr, b, true, maxEdgeM, maxDepth, greenClipIndex, g.kind === 2);
  }
  appendCorridorMediansToBuf(buf, corridorInfo, 'grass', greenClipIndex);
  return finalizeLayerBuf(buf);
}

function buildPlazasGeometryData(
  plazas: ReadonlyArray<TilePlaza>,
  green: ReadonlyArray<TileGreenArea>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  maxEdgeM = 16.0,
  corridorInfo?: CorridorAnalysisResult | null
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  const seenIds = new Set<number>();
  for (let i = 0; i < plazas.length; i++) {
    const pl = plazas[i];
    seenIds.add(pl.osmId);
    appendPolygonFlat(buf, pl.ptsDm, grid, tileSizeM, 0.055, 0.95, 0.92, 0.88, true, maxEdgeM);
  }
  // Defensive fallback for legacy baked tiles where "Parque Principal" or "Plaza" still sits in tile.green
  for (let i = 0; i < green.length; i++) {
    const g = green[i];
    if (g.kind === 0 && isPlazaParkName(g.name) && !seenIds.has(g.osmId)) {
      appendPolygonFlat(buf, g.ptsDm, grid, tileSizeM, 0.055, 0.95, 0.92, 0.88, true, maxEdgeM);
    }
  }
  appendCorridorMediansToBuf(buf, corridorInfo, 'concrete');
  return finalizeLayerBuf(buf);
}

interface RoadSegMaskEntry {
  osmId: number;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  threshSq: number;
}

/**
 * Computes per-station left/right sidewalk skip masks where a sidewalk quad would cut across
 * another non-bridge road's asphalt deck at an intersection. Shared identically between the
 * rendered sidewalk mesh and the physics `TileRoadSurfaceIndex`.
 */
export function computeSidewalkSkipMasks(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  exclusionZones?: ReadonlyArray<IntersectionExclusionZone>,
  junctions?: ReadonlyArray<ComputedJunction>,
  corridorInfo?: CorridorAnalysisResult | null,
  smoothSidewalkTransitions = false
): Array<SidewalkEmitMask | null> {
  const masks: Array<SidewalkEmitMask | null> = new Array(profiles.length).fill(null);
  if (
    profiles.length < 2 &&
    (!exclusionZones || exclusionZones.length === 0) &&
    (!junctions || junctions.length === 0)
  ) {
    return masks;
  }

  const cellSize = 16;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSize));
  const buckets: Array<RoadSegMaskEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge || prof.road.tunnel || prof.road.roadClass > 4 || prof.count < 2) continue;
    const osmId = prof.road.osmId;
    const pad = prof.halfW + 0.15;
    const threshSq = pad * pad;
    const { xs, zs } = prof;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = xs[k];
      const az = zs[k];
      const bx = xs[k + 1];
      const bz = zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const entry: RoadSegMaskEntry = { osmId, ax, az, vx, vz, invLenSq: 1 / lenSq, threshSq };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax < bx ? ax : bx) - pad + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((ax > bx ? ax : bx) + pad + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az < bz ? az : bz) - pad + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor(((az > bz ? az : bz) + pad + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let b = buckets[ci];
          if (!b) {
            b = [];
            buckets[ci] = b;
          }
          b.push(entry);
        }
      }
    }
  }

  const hitsExclusionZone = (x: number, z: number): boolean => {
    if (junctions && junctions.length > 0 && isPointInAnyJunctionPolygon(x, z, junctions, 0.05)) {
      return true;
    }
    if (!exclusionZones || exclusionZones.length === 0) return false;
    for (let i = 0; i < exclusionZones.length; i++) {
      const ez = exclusionZones[i];
      const dx = x - ez.x;
      const dz = z - ez.z;
      if (dx * dx + dz * dz < ez.rSq) return true;
    }
    return false;
  };

  const hitsOtherRoad = (x: number, z: number, selfOsmId: number): boolean => {
    if (hitsExclusionZone(x, z)) return true;
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((z + half) * invCell)));
    const b = buckets[r * gridDim + c];
    if (!b) return false;
    for (let i = 0; i < b.length; i++) {
      const seg = b[i];
      if (seg.osmId === selfOsmId) continue;
      const wx = x - seg.ax;
      const wz = z - seg.az;
      let t = (wx * seg.vx + wz * seg.vz) * seg.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = wx - t * seg.vx;
      const dz = wz - t * seg.vz;
      if (dx * dx + dz * dz < seg.threshSq) return true;
    }
    return false;
  };

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const r = prof.road;
    if (prof.isBridge || r.tunnel || r.roadClass < 1 || r.roadClass > 3 || prof.count < 2) continue;
    const segs = prof.count - 1;
    const leftSkip = new Uint8Array(segs);
    const rightSkip = new Uint8Array(segs);
    const leftSkipHitRoad = smoothSidewalkTransitions ? new Uint8Array(segs) : undefined;
    const rightSkipHitRoad = smoothSidewalkTransitions ? new Uint8Array(segs) : undefined;
    const { xs, zs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ } = prof;
    const selfOsmId = r.osmId;

    for (let k = 0; k < segs; k++) {
      // Only skip a straight sidewalk segment when the curb edge itself (0.25 m) is already inside
      // another road or junction; outer overlaps (acute V-wedges) are trimmed precisely by clipIndex
      // and dynamic median-width clamping so no green triangular holes open beside the white line.
      {
        const ix0 = xs[k] + lOffX[k];
        const iz0 = zs[k] + lOffZ[k];
        const ix1 = xs[k + 1] + lOffX[k + 1];
        const iz1 = zs[k + 1] + lOffZ[k + 1];
        const px = 0.5 * (perpX[k] + perpX[k + 1]);
        const pz = 0.5 * (perpZ[k] + perpZ[k + 1]);
        const mx = 0.5 * (ix0 + ix1);
        const mz = 0.5 * (iz0 + iz1);
        if (hitsOtherRoad(mx + px * 0.25, mz + pz * 0.25, selfOsmId)) {
          leftSkip[k] = 1;
          if (leftSkipHitRoad) leftSkipHitRoad[k] = 1;
        }
      }
      {
        const ix0 = xs[k] + rOffX[k];
        const iz0 = zs[k] + rOffZ[k];
        const ix1 = xs[k + 1] + rOffX[k + 1];
        const iz1 = zs[k + 1] + rOffZ[k + 1];
        const px = -0.5 * (perpX[k] + perpX[k + 1]);
        const pz = -0.5 * (perpZ[k] + perpZ[k + 1]);
        const mx = 0.5 * (ix0 + ix1);
        const mz = 0.5 * (iz0 + iz1);
        if (hitsOtherRoad(mx + px * 0.25, mz + pz * 0.25, selfOsmId)) {
          rightSkip[k] = 1;
          if (rightSkipHitRoad) rightSkipHitRoad[k] = 1;
        }
      }
      // Suppress sidewalks on interior edges of parallel carriageway corridors.
      // In smooth experimental mode, only suppress a quad when BOTH endpoints are interior
      // so single-vertex junction/fork boundaries feather smoothly down instead of opening a bald gap.
      if (smoothSidewalkTransitions) {
        if (corridorInfo?.leftInterior[i]?.[k] && corridorInfo?.leftInterior[i]?.[k + 1]) {
          leftSkip[k] = 1;
          if (leftSkipHitRoad) leftSkipHitRoad[k] = 1;
        }
        if (corridorInfo?.rightInterior[i]?.[k] && corridorInfo?.rightInterior[i]?.[k + 1]) {
          rightSkip[k] = 1;
          if (rightSkipHitRoad) rightSkipHitRoad[k] = 1;
        }
      } else {
        if (corridorInfo?.leftInterior[i]?.[k] || corridorInfo?.leftInterior[i]?.[k + 1]) {
          leftSkip[k] = 1;
        }
        if (corridorInfo?.rightInterior[i]?.[k] || corridorInfo?.rightInterior[i]?.[k + 1]) {
          rightSkip[k] = 1;
        }
      }
    }

    masks[i] = leftSkipHitRoad && rightSkipHitRoad
      ? { leftSkip, rightSkip, leftSkipHitRoad, rightSkipHitRoad }
      : { leftSkip, rightSkip };
  }

  return masks;
}

interface RoadQuadEntry {
  profileIdx: number;
  osmId: number;
  ax: number; az: number; // L0
  bx: number; bz: number; // R0
  cx: number; cz: number; // R1
  dx: number; dz: number; // L1
  minX: number; maxX: number; minZ: number; maxZ: number;
  sx0: number; sz0: number; vx: number; vz: number; invLenSq: number; innerHalfWSq: number;
}

function pointStrictlyInsideQuadXZ(
  px: number, pz: number,
  q: RoadQuadEntry,
  insetM: number
): boolean {
  if (px < q.minX + insetM || px > q.maxX - insetM || pz < q.minZ + insetM || pz > q.maxZ - insetM) {
    return false;
  }
  const ex = [q.bx - q.ax, q.cx - q.bx, q.dx - q.cx, q.ax - q.dx];
  const ez = [q.bz - q.az, q.cz - q.bz, q.dz - q.cz, q.az - q.dz];
  const vx = [px - q.ax, px - q.bx, px - q.cx, px - q.dx];
  const vz = [pz - q.az, pz - q.bz, pz - q.cz, pz - q.dz];
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const elen = Math.hypot(ex[i], ez[i]);
    if (elen < 1e-5) return false;
    const cross = ex[i] * vz[i] - ez[i] * vx[i];
    const dist = cross / elen;
    if (Math.abs(dist) <= insetM) return false;
    const s = dist > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function buildVehicularRoadOverlapChecker(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  junctions?: ReadonlyArray<ComputedJunction>
): (x: number, z: number, insetM?: number) => boolean {
  const cellSize = 16;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5 + 32;
  const gridDim = Math.max(1, Math.ceil((tileSizeM + 64) / cellSize));
  const buckets: Array<RoadQuadEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge || prof.road.tunnel || prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || prof.count < 2) continue;
    const { xs, zs, lOffX, lOffZ, rOffX, rOffZ } = prof;
    const innerHW = Math.max(0, prof.halfW - 0.03);
    const innerHalfWSq = innerHW * innerHW;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = xs[k] + lOffX[k];
      const az = zs[k] + lOffZ[k];
      const bx = xs[k] + rOffX[k];
      const bz = zs[k] + rOffZ[k];
      const cx = xs[k + 1] + rOffX[k + 1];
      const cz = zs[k + 1] + rOffZ[k + 1];
      const dx = xs[k + 1] + lOffX[k + 1];
      const dz = zs[k + 1] + lOffZ[k + 1];
      const minX = Math.min(ax, bx, cx, dx);
      const maxX = Math.max(ax, bx, cx, dx);
      const minZ = Math.min(az, bz, cz, dz);
      const maxZ = Math.max(az, bz, cz, dz);
      const vx = xs[k + 1] - xs[k];
      const vz = zs[k + 1] - zs[k];
      const lenSq = vx * vx + vz * vz;
      const entry: RoadQuadEntry = {
        profileIdx: i,
        osmId: prof.road.osmId,
        ax, az, bx, bz, cx, cz, dx, dz,
        minX, maxX, minZ, maxZ,
        sx0: xs[k], sz0: zs[k], vx, vz, invLenSq: lenSq > 1e-6 ? 1 / lenSq : 0, innerHalfWSq,
      };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let b = buckets[ci];
          if (!b) {
            b = [];
            buckets[ci] = b;
          }
          b.push(entry);
        }
      }
    }
  }

  return (x: number, z: number, insetM = 0.03): boolean => {
    if (junctions && junctions.length > 0) {
      for (let ji = 0; ji < junctions.length; ji++) {
        const j = junctions[ji];
        if (x < j.minX || x > j.maxX || z < j.minZ || z > j.maxZ) continue;
        if (pointToPolygonSignedDistXZ(x, z, j.polyX, j.polyZ) < -insetM) {
          return true;
        }
      }
    }
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((x + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((z + half) * invCell)));
    const b = buckets[r * gridDim + c];
    if (!b) return false;
    for (let i = 0; i < b.length; i++) {
      if (pointStrictlyInsideQuadXZ(x, z, b[i], insetM)) {
        return true;
      }
    }
    return false;
  };
}

function segsProperlyIntersectXZ(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const d1x = bx - ax;
  const d1z = bz - az;
  const d2x = dx - cx;
  const d2z = dz - cz;
  const denom = d1x * d2z - d1z * d2x;
  if (Math.abs(denom) < 1e-9) return false;
  const acx = cx - ax;
  const acz = cz - az;
  const t = (acx * d2z - acz * d2x) / denom;
  const u = (acx * d1z - acz * d1x) / denom;
  return t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4;
}

/**
 * Checks that quad (i0, o0, o1, i1) is simple (no crossed opposite edges), non-inverted
 * (outer edge follows inner edge direction), and both triangles share the same winding sign.
 */
function isValidSidewalkQuadXZ(
  i0x: number, i0z: number,
  o0x: number, o0z: number,
  o1x: number, o1z: number,
  i1x: number, i1z: number
): boolean {
  // Inner vs outer longitudinal inversion check
  const dix = i1x - i0x;
  const diz = i1z - i0z;
  const dox = o1x - o0x;
  const doz = o1z - o0z;
  const diLen = Math.hypot(dix, diz);
  const doLen = Math.hypot(dox, doz);
  if (diLen < 0.01 && doLen < 0.01) return false;
  if (diLen >= 0.02 && doLen >= 0.02 && dix * dox + diz * doz <= 0) return false;
  // Opposite edges must not cross
  if (segsProperlyIntersectXZ(i0x, i0z, o0x, o0z, o1x, o1z, i1x, i1z)) return false;
  if (segsProperlyIntersectXZ(o0x, o0z, o1x, o1z, i1x, i1z, i0x, i0z)) return false;
  // Both triangles (i0, o0, o1) and (i0, o1, i1) must have the same non-degenerate sign
  const c1 = (o0z - i0z) * (o1x - i0x) - (o0x - i0x) * (o1z - i0z);
  const c2 = (o1z - i0z) * (i1x - i0x) - (o1x - i0x) * (i1z - i0z);
  if (Math.abs(c1) < 1e-5 && Math.abs(c2) < 1e-5) return false;
  if (c1 > 1e-5 && c2 < -1e-5) return false;
  if (c1 < -1e-5 && c2 > 1e-5) return false;
  return true;
}

function sidewalkTriOverlapsRoadOrJunction(
  ax: number, az: number,
  bx: number, bz: number,
  cx: number, cz: number,
  hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean
): boolean {
  const mx = (ax + bx + cx) / 3;
  const my = (az + bz + cz) / 3;
  if (hitsRoadOrJunc(mx, my, 0.03)) return true;
  // Check interior points biased toward each vertex & edge midpoint (avoids false positives on exact touching boundary)
  if (hitsRoadOrJunc(ax * 0.7 + mx * 0.3, az * 0.7 + my * 0.3, 0.03)) return true;
  if (hitsRoadOrJunc(bx * 0.7 + mx * 0.3, bz * 0.7 + my * 0.3, 0.03)) return true;
  if (hitsRoadOrJunc(cx * 0.7 + mx * 0.3, cz * 0.7 + my * 0.3, 0.03)) return true;
  const mABx = 0.5 * (ax + bx), mABz = 0.5 * (az + bz);
  const mBCx = 0.5 * (bx + cx), mBCz = 0.5 * (bz + cz);
  const mCAx = 0.5 * (cx + ax), mCAz = 0.5 * (cz + az);
  if (hitsRoadOrJunc(mABx * 0.8 + mx * 0.2, mABz * 0.8 + my * 0.2, 0.03)) return true;
  if (hitsRoadOrJunc(mBCx * 0.8 + mx * 0.2, mBCz * 0.8 + my * 0.2, 0.03)) return true;
  if (hitsRoadOrJunc(mCAx * 0.8 + mx * 0.2, mCAz * 0.8 + my * 0.2, 0.03)) return true;
  return false;
}

function findCornerForLegSide(
  j: ComputedJunction,
  leg: ComputedJunction['legs'][number],
  wantStartAtLegRight: boolean
): { ix: number; iz: number; ox: number; oz: number; nx: number; nz: number } | null {
  const legIdx = j.legs.indexOf(leg);
  if (legIdx < 0) return null;
  for (let ci = 0; ci < j.corners.length; ci++) {
    const c = j.corners[ci];
    if (wantStartAtLegRight && c.legIndexA === legIdx && c.ptsX.length >= 1) {
      const ix = c.ptsX[0];
      const iz = c.ptsZ[0];
      const nx = c.outNX[0];
      const nz = c.outNZ[0];
      return { ix, iz, ox: ix + nx * SIDEWALK_WIDTH_M, oz: iz + nz * SIDEWALK_WIDTH_M, nx, nz };
    }
    if (!wantStartAtLegRight && c.legIndexB === legIdx && c.ptsX.length >= 1) {
      const last = c.ptsX.length - 1;
      const ix = c.ptsX[last];
      const iz = c.ptsZ[last];
      const nx = c.outNX[last];
      const nz = c.outNZ[last];
      return { ix, iz, ox: ix + nx * SIDEWALK_WIDTH_M, oz: iz + nz * SIDEWALK_WIDTH_M, nx, nz };
    }
  }
  return null;
}

function pushTopTriUp(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number
): void {
  // Geometric normal ny for (B-A)x(C-A) in (x, 0, z) is (bz-az)*(cx-ax) - (bx-ax)*(cz-az)
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  if (Math.abs(ny) < 1e-6) return;
  if (ny >= 0) {
    pushTriSmooth(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv, 0.96, 0.94, 0.90);
  } else {
    pushTriSmooth(buf, ax, ay, az, anx, any, anz, au, av, cx, cy, cz, cnx, cny, cnz, cu, cv, bx, by, bz, bnx, bny, bnz, bu, bv, 0.96, 0.94, 0.90);
  }
}

function emitSidewalkQuadWithSkirts(
  buf: ArchLayerBuffer,
  i0x: number, i0z: number, i0yTop: number, i0yBot: number,
  o0x: number, o0z: number, o0yTop: number, o0ySkirt: number,
  o1x: number, o1z: number, o1yTop: number, o1ySkirt: number,
  i1x: number, i1z: number, i1yTop: number, i1yBot: number,
  nx0: number, nz0: number, nx1: number, nz1: number,
  topN0x: number, topN0y: number, topN0z: number,
  topN1x: number, topN1y: number, topN1z: number,
  v0: number, v1: number,
  hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  clipIndex?: SidewalkClipIndex | null,
  ignoreJunctionIndex?: number,
  preserveSlivers = false,
  ignoreProfileIndex?: number,
  suppressOuterSkirt = false,
  outerU0 = 0.5,
  outerU1 = 0.5,
  fixOuterSkirtWinding = false
): boolean {
  if (!isValidSidewalkQuadXZ(i0x, i0z, o0x, o0z, o1x, o1z, i1x, i1z)) return false;

  // Choose the non-folding diagonal between (i0, o1) and (o0, i1)
  const cA1 = (o0z - i0z) * (o1x - i0x) - (o0x - i0x) * (o1z - i0z);
  const cA2 = (o1z - i0z) * (i1x - i0x) - (o1x - i0x) * (i1z - i0z);
  const diagAOk =
    !(Math.abs(cA1) < 1e-5 && Math.abs(cA2) < 1e-5) &&
    !(cA1 > 1e-5 && cA2 < -1e-5) &&
    !(cA1 < -1e-5 && cA2 > 1e-5);

  const cB1 = (i0z - o0z) * (i1x - o0x) - (i0x - o0x) * (i1z - o0z);
  const cB2 = (i1z - o0z) * (o1x - o0x) - (i1x - o0x) * (o1z - o0z);
  const diagBOk =
    !(Math.abs(cB1) < 1e-5 && Math.abs(cB2) < 1e-5) &&
    !(cB1 > 1e-5 && cB2 < -1e-5) &&
    !(cB1 < -1e-5 && cB2 > 1e-5);

  if (!diagAOk && !diagBOk) return false;

  const useDiagA = diagAOk;
  let emittedTop = false;
  if (useDiagA) {
    const e1 = emitClippedSidewalkTopTri(buf, i0x, i0yTop, i0z, topN0x, topN0y, topN0z, 0, v0, o0x, o0yTop, o0z, topN0x, topN0y, topN0z, outerU0, v0, o1x, o1yTop, o1z, topN1x, topN1y, topN1z, outerU1, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, preserveSlivers, ignoreProfileIndex);
    const e2 = emitClippedSidewalkTopTri(buf, i0x, i0yTop, i0z, topN0x, topN0y, topN0z, 0, v0, o1x, o1yTop, o1z, topN1x, topN1y, topN1z, outerU1, v1, i1x, i1yTop, i1z, topN1x, topN1y, topN1z, 0, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, preserveSlivers, ignoreProfileIndex);
    emittedTop = e1 || e2;
  } else {
    const e1 = emitClippedSidewalkTopTri(buf, o0x, o0yTop, o0z, topN0x, topN0y, topN0z, outerU0, v0, i0x, i0yTop, i0z, topN0x, topN0y, topN0z, 0, v0, i1x, i1yTop, i1z, topN1x, topN1y, topN1z, 0, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, preserveSlivers, ignoreProfileIndex);
    const e2 = emitClippedSidewalkTopTri(buf, o0x, o0yTop, o0z, topN0x, topN0y, topN0z, outerU0, v0, i1x, i1yTop, i1z, topN1x, topN1y, topN1z, 0, v1, o1x, o1yTop, o1z, topN1x, topN1y, topN1z, outerU1, v1, clipIndex ?? null, hitsRoadOrJunc, ignoreJunctionIndex, preserveSlivers, ignoreProfileIndex);
    emittedTop = e1 || e2;
  }
  if (!emittedTop) return false;

  const nxAvg = 0.5 * (nx0 + nx1);
  const nzAvg = 0.5 * (nz0 + nz1);
  const flipVert = (i1z - i0z) * nxAvg - (i1x - i0x) * nzAvg < 0;
  const innerOnWall =
    nearWallFn != null &&
    (nearWallFn(i0x, i0z) || nearWallFn(i1x, i1z) || nearWallFn(0.5 * (i0x + i1x), 0.5 * (i0z + i1z)));
  if (!innerOnWall) {
    // Inner curb face toward road/junction
    if (!flipVert) {
      pushTri(buf, i0x, i0yBot, i0z, i1x, i1yBot, i1z, i1x, i1yTop, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0, v1, 0.12, v1, 0.78, 0.76, 0.73);
      pushTri(buf, i0x, i0yBot, i0z, i1x, i1yTop, i1z, i0x, i0yTop, i0z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0.12, v0, 0.78, 0.76, 0.73);
    } else {
      pushTri(buf, i0x, i0yBot, i0z, i1x, i1yTop, i1z, i1x, i1yBot, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0, v1, 0.78, 0.76, 0.73);
      pushTri(buf, i0x, i0yBot, i0z, i0x, i0yTop, i0z, i1x, i1yTop, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v0, 0.12, v1, 0.78, 0.76, 0.73);
    }
  }
  const outerOnWall =
    suppressOuterSkirt ||
    (nearWallFn != null &&
      (nearWallFn(o0x, o0z) || nearWallFn(o1x, o1z) || nearWallFn(0.5 * (o0x + o1x), 0.5 * (o0z + o1z))));
  if (!outerOnWall) {
    // Outer retaining skirt (only where there is no retaining wall or shared V-wedge seam)
    let outNX = nxAvg;
    let outNZ = nzAvg;
    let flipOuter = flipVert;
    if (fixOuterSkirtWinding) {
      const odx = o1x - o0x;
      const odz = o1z - o0z;
      const ol = Math.hypot(odx, odz);
      if (ol > 1e-4) {
        outNX = -odz / ol;
        outNZ = odx / ol;
        const iMidX = 0.5 * (i0x + i1x);
        const iMidZ = 0.5 * (i0z + i1z);
        const oMidX = 0.5 * (o0x + o1x);
        const oMidZ = 0.5 * (o0z + o1z);
        if (outNX * (oMidX - iMidX) + outNZ * (oMidZ - iMidZ) < 0) {
          outNX = -outNX;
          outNZ = -outNZ;
        }
        flipOuter = odz * outNX - odx * outNZ < 0;
      }
    }
    if (flipOuter) {
      pushTri(buf, o0x, o0yTop, o0z, o0x, o0ySkirt, o0z, o1x, o1ySkirt, o1z, outNX, 0, outNZ, outerU0, v0, 0.65, v0, 0.65, v1, 0.74, 0.72, 0.69);
      pushTri(buf, o0x, o0yTop, o0z, o1x, o1ySkirt, o1z, o1x, o1yTop, o1z, outNX, 0, outNZ, outerU0, v0, 0.65, v1, outerU1, v1, 0.74, 0.72, 0.69);
    } else {
      pushTri(buf, o0x, o0yTop, o0z, o1x, o1ySkirt, o1z, o0x, o0ySkirt, o0z, outNX, 0, outNZ, outerU0, v0, 0.65, v1, 0.65, v0, 0.74, 0.72, 0.69);
      pushTri(buf, o0x, o0yTop, o0z, o1x, o1yTop, o1z, o1x, o1ySkirt, o1z, outNX, 0, outNZ, outerU0, v0, outerU1, v1, 0.65, v1, 0.74, 0.72, 0.69);
    }
  }
  return true;
}

/**
 * Emits a convex mitered corner sidewalk fan wrapping from (p0, o0) through the intersection
 * of the two legs' outer sidewalk lines (`apex`) to (pLast, oLast). Used whenever the curb
 * fillet radius is smaller than SIDEWALK_WIDTH_M so the naive parallel offset would invert.
 */
function emitCornerSidewalkFan(
  buf: ArchLayerBuffer,
  c: ComputedJunction['corners'][number],
  legA: ComputedJunction['legs'][number],
  legB: ComputedJunction['legs'][number],
  evalEdgeY: (x: number, z: number) => number,
  hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
  jnx = 0,
  jny = 1,
  jnz = 0,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  clipIndex?: SidewalkClipIndex | null,
  ignoreJunctionIndex?: number,
  flatOuterY = false,
  smoothCornerPlane = false,
  selfPoly?: { polyX: ArrayLike<number>; polyZ: ArrayLike<number> }
): boolean {
  const pCount = c.ptsX.length;
  if (pCount < 2) return false;
  const last = pCount - 1;
  const i0x = c.ptsX[0], i0z = c.ptsZ[0];
  const i1x = c.ptsX[last], i1z = c.ptsZ[last];
  const n0x = c.outNX[0], n0z = c.outNZ[0];
  const n1x = c.outNX[last], n1z = c.outNZ[last];

  let gap = Math.PI;
  gap = legB.angle - legA.angle;
  while (gap <= 0) gap += Math.PI * 2;
  while (gap > Math.PI * 2) gap -= Math.PI * 2;

  const hasSelfPoly = Boolean(smoothCornerPlane && selfPoly && selfPoly.polyX.length >= 3);
  if (hasSelfPoly) {
    const spX = selfPoly!.polyX;
    const spZ = selfPoly!.polyZ;
    const o0In = pointInPolyXZ(i0x + n0x * 0.5, i0z + n0z * 0.5, spX, spZ);
    const o1In = pointInPolyXZ(i1x + n1x * 0.5, i1z + n1z * 0.5, spX, spZ);
    // Acute corner whose outward normal points back into its own junction polygon
    // (typical when parallel/overlapping legs leave no exterior sidewalk pocket).
    if (gap < 0.65 && (o0In || o1In)) return false;
  }

  // Clamp acute corner sidewalk widths to the exact Voronoi bisector between leg A and leg B curbs
  // so nearly-parallel corner offsets never shoot across the neighboring carriageway.
  const distToLegRay = (px: number, pz: number, ox: number, oz: number, dx: number, dz: number): number => {
    const t = Math.max(0, (px - ox) * dx + (pz - oz) * dz);
    return Math.hypot(px - (ox + t * dx), pz - (oz + t * dz));
  };
  const voronoiLegWidth = (ix: number, iz: number, nx: number, nz: number, ox: number, oz: number, odx: number, odz: number): { w: number; clamped: boolean } => {
    if (gap >= 1.45) return { w: SIDEWALK_WIDTH_M, clamped: false };
    const d0 = distToLegRay(ix, iz, ox, oz, odx, odz);
    const d1 = distToLegRay(ix + nx * 0.25, iz + nz * 0.25, ox, oz, odx, odz);
    if (d1 >= d0 - 0.01) return { w: SIDEWALK_WIDTH_M, clamped: false };
    if (distToLegRay(ix + nx * SIDEWALK_WIDTH_M, iz + nz * SIDEWALK_WIDTH_M, ox, oz, odx, odz) >= SIDEWALK_WIDTH_M) {
      return { w: SIDEWALK_WIDTH_M, clamped: false };
    }
    let lo = 0;
    let hi = SIDEWALK_WIDTH_M;
    for (let it = 0; it < 8; it++) {
      const mid = 0.5 * (lo + hi);
      if (distToLegRay(ix + nx * mid, iz + nz * mid, ox, oz, odx, odz) > mid) lo = mid;
      else hi = mid;
    }
    return { w: Math.max(0.02, lo), clamped: true };
  };

  const w0Info = voronoiLegWidth(i0x, i0z, n0x, n0z, i1x, i1z, legB.dirX, legB.dirZ);
  const w1Info = voronoiLegWidth(i1x, i1z, n1x, n1z, i0x, i0z, legA.dirX, legA.dirZ);
  const isAcuteClamped = w0Info.clamped || w1Info.clamped;
  const o0x = i0x + n0x * w0Info.w;
  const o0z = i0z + n0z * w0Info.w;
  const o1x = i1x + n1x * w1Info.w;
  const o1z = i1z + n1z * w1Info.w;

  // Rays from o0 along -legA.dir and from o1 along -legB.dir toward building corner apex
  const d0x = -legA.dirX, d0z = -legA.dirZ;
  const d1x = -legB.dirX, d1z = -legB.dirZ;
  const denom = d0x * d1z - d0z * d1x;
  let apexPts: Array<[number, number]>;
  if (isAcuteClamped) {
    // In a tight acute V-wedge, converge directly to the Voronoi midline nose between o0 and o1
    // (never project backward into the junction interior).
    apexPts = [[0.5 * (o0x + o1x), 0.5 * (o0z + o1z)]];
  } else if (Math.abs(denom) > 1e-4) {
    const dx = o1x - o0x;
    const dz = o1z - o0z;
    const u = (dx * d1z - dz * d1x) / denom;
    const v = (dx * d0z - dz * d0x) / denom;
    const maxMiter = SIDEWALK_WIDTH_M * 1.8;
    if (u > 0.01 && v > 0.01 && u <= maxMiter && v <= maxMiter) {
      apexPts = [[o0x + d0x * u, o0z + d0z * u]];
    } else if (u > 0.01 && v > 0.01) {
      const uc = Math.min(u, maxMiter);
      const vc = Math.min(v, maxMiter);
      apexPts = [
        [o0x + d0x * uc, o0z + d0z * uc],
        [o1x + d1x * vc, o1z + d1z * vc],
      ];
    } else if (
      gap >= 1.45 &&
      u >= (smoothCornerPlane ? -SIDEWALK_WIDTH_M * 0.75 : -0.35) &&
      v >= (smoothCornerPlane ? -SIDEWALK_WIDTH_M * 0.75 : -0.35) &&
      u <= maxMiter &&
      v <= maxMiter
    ) {
      apexPts = [[o0x + d0x * u, o0z + d0z * u]];
    } else {
      apexPts = [[0.5 * (o0x + o1x), 0.5 * (o0z + o1z)]];
    }
  } else {
    apexPts = [[0.5 * (o0x + o1x), 0.5 * (o0z + o1z)]];
  }

  const refMidIdx = Math.floor(last * 0.5);
  const refY = evalEdgeY(c.ptsX[refMidIdx], c.ptsZ[refMidIdx]);
  const e0InnerY = evalEdgeY(i0x, i0z);
  const e1InnerY = evalEdgeY(i1x, i1z);
  const apexY = apexPts.length === 2
    ? [e0InnerY, e1InnerY]
    : [0.5 * (e0InnerY + e1InnerY)];
  const evalClampedCornerY = (x: number, z: number) => {
    const raw = evalEdgeY(x, z);
    return Math.max(refY - 0.45, Math.min(refY + 0.45, raw));
  };

  // Build candidate triangles of the corner polygon:
  // outer chain: o0 -> apexPts... -> o1
  // inner chain: p0 -> p1 -> ... -> pLast
  const a0x = apexPts[0][0], a0z = apexPts[0][1];
  const aLastX = apexPts[apexPts.length - 1][0], aLastZ = apexPts[apexPts.length - 1][1];
  const midIdx = Math.floor(last * 0.5);
  const tris: Array<[number, number, number, number, number, number]> = [];
  const evalFanVertY = (x: number, z: number): number => {
    if (!flatOuterY || smoothCornerPlane) return evalClampedCornerY(x, z);
    if (x === o0x && z === o0z) return e0InnerY;
    if (x === o1x && z === o1z) return e1InnerY;
    if (x === a0x && z === a0z) return apexY[0];
    if (apexPts.length === 2 && x === aLastX && z === aLastZ) return apexY[1];
    return evalEdgeY(x, z);
  };
  tris.push([i0x, i0z, o0x, o0z, a0x, a0z]);
  for (let s = 0; s < last; s++) {
    const px0 = c.ptsX[s], pz0 = c.ptsZ[s];
    const px1 = c.ptsX[s + 1], pz1 = c.ptsZ[s + 1];
    if (apexPts.length === 2 && s >= midIdx) {
      if (s === midIdx) {
        tris.push([px0, pz0, a0x, a0z, aLastX, aLastZ]);
      }
      tris.push([px0, pz0, aLastX, aLastZ, px1, pz1]);
    } else {
      tris.push([px0, pz0, a0x, a0z, px1, pz1]);
    }
  }
  if (apexPts.length === 2 && last <= midIdx) {
    tris.push([i1x, i1z, a0x, a0z, aLastX, aLastZ]);
  }
  tris.push([i1x, i1z, aLastX, aLastZ, o1x, o1z]);

  let emitted = 0;
  for (let ti = 0; ti < tris.length; ti++) {
    const [ax, az, bx, bz, cx, cz] = tris[ti];
    if (hasSelfPoly) {
      const mx = (ax + bx + cx) / 3;
      const mz = (az + bz + cz) / 3;
      if (pointInPolyXZ(mx, mz, selfPoly!.polyX, selfPoly!.polyZ)) continue;
    }
    const ay = evalFanVertY(ax, az) + SIDEWALK_CURB_HEIGHT_M;
    const by = evalFanVertY(bx, bz) + SIDEWALK_CURB_HEIGHT_M;
    const cy = evalFanVertY(cx, cz) + SIDEWALK_CURB_HEIGHT_M;
    if (
      emitClippedSidewalkTopTri(
        buf,
        ax, ay, az, jnx, jny, jnz, ax * 0.25, az * 0.25,
        bx, by, bz, jnx, jny, jnz, bx * 0.25, bz * 0.25,
        cx, cy, cz, jnx, jny, jnz, cx * 0.25, cz * 0.25,
        clipIndex ?? null,
        hitsRoadOrJunc,
        ignoreJunctionIndex,
        true
      )
    ) {
      emitted++;
    }
  }

  // In experimental mode, if every top triangle was clipped/rejected because the corner lies inside road asphalt,
  // skip emitting stray vertical curbs or outer skirts across the carriageway.
  if (hasSelfPoly && emitted === 0) return false;

  // Inner curb along corner curve (with dynamic outward-winding guard)
  let vDist = 0;
  for (let s = 0; s < last; s++) {
    const px0 = c.ptsX[s], pz0 = c.ptsZ[s];
    const px1 = c.ptsX[s + 1], pz1 = c.ptsZ[s + 1];
    const sl = Math.hypot(px1 - px0, pz1 - pz0);
    if (sl < 0.02) continue;
    if (nearWallFn && (nearWallFn(px0, pz0) || nearWallFn(px1, pz1))) continue;
    const nx = 0.5 * (c.outNX[s] + c.outNX[s + 1]);
    const nz = 0.5 * (c.outNZ[s] + c.outNZ[s + 1]);
    if (hasSelfPoly) {
      const mx = 0.5 * (px0 + px1) + nx * 0.2;
      const mz = 0.5 * (pz0 + pz1) + nz * 0.2;
      if (pointInPolyXZ(mx, mz, selfPoly!.polyX, selfPoly!.polyZ) || hitsRoadOrJunc(mx, mz, 0.1)) {
        vDist += sl;
        continue;
      }
    }
    const e0 = evalEdgeY(px0, pz0);
    const e1 = evalEdgeY(px1, pz1);
    const yTop0 = e0 + SIDEWALK_CURB_HEIGHT_M;
    const yTop1 = e1 + SIDEWALK_CURB_HEIGHT_M;
    const yBot0 = e0 - 0.15;
    const yBot1 = e1 - 0.15;
    const v0 = vDist / 4;
    vDist += sl;
    const v1 = vDist / 4;
    const flipCurb = (pz1 - pz0) * nx - (px1 - px0) * nz < 0;
    if (!flipCurb) {
      pushTri(buf, px0, yBot0, pz0, px1, yBot1, pz1, px1, yTop1, pz1, -nx, 0, -nz, 0, v0, 0, v1, 0.12, v1, 0.78, 0.76, 0.73);
      pushTri(buf, px0, yBot0, pz0, px1, yTop1, pz1, px0, yTop0, pz0, -nx, 0, -nz, 0, v0, 0.12, v1, 0.12, v0, 0.78, 0.76, 0.73);
    } else {
      pushTri(buf, px0, yBot0, pz0, px1, yTop1, pz1, px1, yBot1, pz1, -nx, 0, -nz, 0, v0, 0.12, v1, 0, v1, 0.78, 0.76, 0.73);
      pushTri(buf, px0, yBot0, pz0, px0, yTop0, pz0, px1, yTop1, pz1, -nx, 0, -nz, 0, v0, 0.12, v0, 0.12, v1, 0.78, 0.76, 0.73);
    }
  }
  // Outer retaining skirt along outer chain (skip edges tucked inside adjacent straight sidewalks, walls, or acute shared seams)
  if (!isAcuteClamped) {
    const outerChain: Array<[number, number]> = [[o0x, o0z], ...apexPts, [o1x, o1z]];
    for (let s = 0; s < outerChain.length - 1; s++) {
      const [ox0, oz0] = outerChain[s];
      const [ox1, oz1] = outerChain[s + 1];
      const dx = ox1 - ox0, dz = oz1 - oz0;
      const dl = Math.hypot(dx, dz);
      if (dl < 0.05) continue;
      const midX = 0.5 * (ox0 + ox1);
      const midZ = 0.5 * (oz0 + oz1);
      if (hasSelfPoly && pointInPolyXZ(midX, midZ, selfPoly!.polyX, selfPoly!.polyZ)) {
        continue;
      }
      if (
        nearWallFn &&
        (nearWallFn(ox0, oz0) || nearWallFn(ox1, oz1) || nearWallFn(midX, midZ))
      ) {
        continue;
      }
      // Skip outer skirt if the edge is just bridging an acute seam inside the adjacent sidewalk pocket
      const alongA = (midX - i0x) * legA.dirX + (midZ - i0z) * legA.dirZ;
      const alongB = (midX - i1x) * legB.dirX + (midZ - i1z) * legB.dirZ;
      if (alongA > 0.05 && alongB > 0.05) continue;
      const nx = dz / dl, nz = -dx / dl;
      const yTop0 = evalFanVertY(ox0, oz0) + SIDEWALK_CURB_HEIGHT_M;
      const yTop1 = evalFanVertY(ox1, oz1) + SIDEWALK_CURB_HEIGHT_M;
      const ySk0 = yTop0 - SIDEWALK_SKIRT_DROP_M;
      const ySk1 = yTop1 - SIDEWALK_SKIRT_DROP_M;
      // Geometric normal of (ox0,yTop)->(ox1,ySk)->(ox0,ySk) is (dz, 0, -dx), matching (nx, 0, nz)
      pushTri(buf, ox0, yTop0, oz0, ox1, ySk1, oz1, ox0, ySk0, oz0, nx, 0, nz, 0.5, 0, 0.65, dl / 4, 0.65, 0, 0.74, 0.72, 0.69);
      pushTri(buf, ox0, yTop0, oz0, ox1, yTop1, oz1, ox1, ySk1, oz1, nx, 0, nz, 0.5, 0, 0.5, dl / 4, 0.65, dl / 4, 0.74, 0.72, 0.69);
    }
  }
  return emitted > 0;
}

function emitSidewalkEndCap(
  buf: ArchLayerBuffer,
  ix: number, iz: number, iYTop: number, iYBot: number,
  ox: number, oz: number, oYTop: number, oYBot: number,
  capDirX: number, capDirZ: number,
  minHeightM = 0.006
): void {
  const dx = ox - ix;
  const dz = oz - iz;
  const w = Math.hypot(dx, dz);
  if (w < 0.015) return;
  const hI = iYTop - iYBot;
  const hO = oYTop - oYBot;
  if (hI < minHeightM && hO < minHeightM) return;
  // Geometric normal of (iBot, oBot, oTop) in XZ is proportional to (capDirX, capDirZ) when oriented outward.
  const crossY = (oz - iz) * capDirX - (ox - ix) * capDirZ;
  if (crossY >= 0) {
    pushTri(buf, ix, iYBot, iz, ox, oYBot, oz, ox, oYTop, oz, capDirX, 0, capDirZ, 0, 0, 0.25, 0, 0.25, 0.12, 0.78, 0.76, 0.73);
    pushTri(buf, ix, iYBot, iz, ox, oYTop, oz, ix, iYTop, iz, capDirX, 0, capDirZ, 0, 0, 0.25, 0.12, 0, 0.12, 0.78, 0.76, 0.73);
  } else {
    pushTri(buf, ix, iYBot, iz, ox, oYTop, oz, ox, oYBot, oz, capDirX, 0, capDirZ, 0, 0, 0.25, 0.12, 0.25, 0, 0.78, 0.76, 0.73);
    pushTri(buf, ix, iYBot, iz, ix, iYTop, iz, ox, oYTop, oz, capDirX, 0, capDirZ, 0, 0, 0, 0.12, 0.25, 0.12, 0.78, 0.76, 0.73);
  }
}

interface SidewalkClipPoly {
  ccw: Vec2XZ[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  junctionIndex?: number;
  profileIndex?: number;
}

interface SidewalkClipIndex {
  query: (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    ignoreJunctionIndex?: number,
    ignoreProfileIndex?: number
  ) => Vec2XZ[][];
}

function buildSidewalkClipIndex(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  junctions?: ReadonlyArray<ComputedJunction>,
  neighborTiles?: NeighborTileData,
  tightSeam = false
): SidewalkClipIndex {
  const cellSize = 20.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5 + 32.0;
  const dim = Math.max(1, Math.ceil((half * 2) / cellSize));
  const buckets: Array<SidewalkClipPoly[] | null> = new Array(dim * dim).fill(null);
  const pad = tightSeam ? 0.0 : 0.06;
  const segCapExt = tightSeam ? 0.0 : 0.08;

  const insert = (ccw: Vec2XZ[], junctionIndex?: number, profileIndex?: number) => {
    const bb = polygonBBoxXZ(ccw);
    const item: SidewalkClipPoly = { ccw, ...bb, junctionIndex, profileIndex };
    const c0 = Math.max(0, Math.min(dim - 1, Math.floor((bb.minX + half) * invCell)));
    const c1 = Math.max(0, Math.min(dim - 1, Math.floor((bb.maxX + half) * invCell)));
    const r0 = Math.max(0, Math.min(dim - 1, Math.floor((bb.minZ + half) * invCell)));
    const r1 = Math.max(0, Math.min(dim - 1, Math.floor((bb.maxZ + half) * invCell)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * dim + c;
        let list = buckets[idx];
        if (!list) { list = []; buckets[idx] = list; }
        list.push(item);
      }
    }
  };

  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const hw = p.halfW + pad;
    for (let k = 0; k < p.count - 1; k++) {
      if (tightSeam) {
        const lx0 = p.xs[k] + p.lOffX[k];
        const lz0 = p.zs[k] + p.lOffZ[k];
        const rx0 = p.xs[k] + p.rOffX[k];
        const rz0 = p.zs[k] + p.rOffZ[k];
        const rx1 = p.xs[k + 1] + p.rOffX[k + 1];
        const rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
        const lx1 = p.xs[k + 1] + p.lOffX[k + 1];
        const lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
        const t0 = ensureCCWXZ([[lx0, lz0], [rx0, rz0], [rx1, rz1]]);
        const t1 = ensureCCWXZ([[lx0, lz0], [rx1, rz1], [lx1, lz1]]);
        if (polygonAreaXZ(t0) > 1e-4) insert(t0, undefined, i);
        if (polygonAreaXZ(t1) > 1e-4) insert(t1, undefined, i);
      } else {
        insert(segmentToConvexStripCCW(p.xs[k], p.zs[k], p.xs[k + 1], p.zs[k + 1], hw, segCapExt), undefined, i);
      }
    }
  }

  if (junctions && junctions.length > 0) {
    for (let i = 0; i < junctions.length; i++) {
      const j = junctions[i];
      const tris = polygonToConvexTrianglesCCW(j.polyX, j.polyZ, j.triIndices, pad);
      for (let t = 0; t < tris.length; t++) insert(tris[t], i);
    }
  }

  if (neighborTiles) {
    const tileHalf = tileSizeM * 0.5;
    const nbEntries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
      [neighborTiles.north, 0, -tileSizeM],
      [neighborTiles.south, 0, tileSizeM],
      [neighborTiles.west, -tileSizeM, 0],
      [neighborTiles.east, tileSizeM, 0],
      [neighborTiles.nw, -tileSizeM, -tileSizeM],
      [neighborTiles.ne, tileSizeM, -tileSizeM],
      [neighborTiles.sw, -tileSizeM, tileSizeM],
      [neighborTiles.se, tileSizeM, tileSizeM],
    ];
    for (let ei = 0; ei < nbEntries.length; ei++) {
      const [nt, ox, oz] = nbEntries[ei];
      if (!nt || !nt.renderRoads) continue;
      for (let ri = 0; ri < nt.renderRoads.length; ri++) {
        const rd = nt.renderRoads[ri];
        if (rd.tunnel || rd.bridge || rd.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        const pts = rd.ptsDm;
        const n = Math.floor(pts.length / 2);
        const hw = Math.max(2.0, rd.widthM * 0.5) + pad;
        for (let k = 0; k < n - 1; k++) {
          const ax = pts[k * 2] * 0.1 + ox;
          const az = pts[k * 2 + 1] * 0.1 + oz;
          const bx = pts[(k + 1) * 2] * 0.1 + ox;
          const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
          if (Math.max(ax, bx) < -tileHalf - 20 || Math.min(ax, bx) > tileHalf + 20) continue;
          if (Math.max(az, bz) < -tileHalf - 20 || Math.min(az, bz) > tileHalf + 20) continue;
          insert(segmentToConvexStripCCW(ax, az, bx, bz, hw, 0.25));
        }
      }
    }
  }

  return {
    query: (minX, maxX, minZ, maxZ, ignoreJunctionIndex, ignoreProfileIndex) => {
      const seen = new Set<SidewalkClipPoly>();
      const out: Vec2XZ[][] = [];
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const list = buckets[r * dim + c];
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const it = list[k];
            if (seen.has(it)) continue;
            if (ignoreJunctionIndex !== undefined && it.junctionIndex === ignoreJunctionIndex) continue;
            if (ignoreProfileIndex !== undefined && it.profileIndex === ignoreProfileIndex) continue;
            if (it.maxX < minX || it.minX > maxX || it.maxZ < minZ || it.minZ > maxZ) continue;
            seen.add(it);
            out.push(it.ccw);
          }
        }
      }
      return out;
    },
  };
}

/**
 * Clips a single sidewalk top triangle against overlapping road/junction convex polygons.
 * Surviving fragments narrower than 1.0 m or shorter than 2.0 m are discarded unless `preserveSlivers` is true
 * (used for junction corner sidewalks so no triangular green holes open along the curb).
 */
function emitClippedSidewalkTopTri(
  buf: ArchLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
  clipIndex: SidewalkClipIndex | null,
  hitsRoadOrJunc: (x: number, z: number, insetM?: number) => boolean,
  ignoreJunctionIndex?: number,
  preserveSlivers = false,
  ignoreProfileIndex?: number
): boolean {
  const minX = Math.min(ax, bx, cx);
  const maxX = Math.max(ax, bx, cx);
  const minZ = Math.min(az, bz, cz);
  const maxZ = Math.max(az, bz, cz);
  if (!clipIndex) {
    if (!preserveSlivers && sidewalkTriOverlapsRoadOrJunction(ax, az, bx, bz, cx, cz, hitsRoadOrJunc)) return false;
    pushTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
    return true;
  }

  const clips = clipIndex.query(minX, maxX, minZ, maxZ, ignoreJunctionIndex, ignoreProfileIndex);
  if (clips.length === 0) {
    pushTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
    return true;
  }

  const triCCW = ensureCCWXZ([[ax, az], [bx, bz], [cx, cz]]);
  const origArea = polygonAreaXZ(triCCW);
  if (origArea < 0.005) return false;
  const sub = subtractConvexListFromPolygonXZ(triCCW, clips, preserveSlivers ? 0.01 : 0.04);
  if (sub.inside.length === 0) {
    // Untouched
    pushTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
    return true;
  }

  // Barycentric helper on original (a, b, c)
  const v0x = bx - ax, v0z = bz - az;
  const v1x = cx - ax, v1z = cz - az;
  const denom = v0x * v1z - v1x * v0z;
  if (Math.abs(denom) < 1e-8) return false;
  const invD = 1 / denom;

  const interp = (px: number, pz: number) => {
    const v2x = px - ax, v2z = pz - az;
    const wB = (v2x * v1z - v1x * v2z) * invD;
    const wC = (v0x * v2z - v2x * v0z) * invD;
    const wA = 1 - wB - wC;
    return {
      y: wA * ay + wB * by + wC * cy,
      nx: wA * anx + wB * bnx + wC * cnx,
      ny: wA * any + wB * bny + wC * cny,
      nz: wA * anz + wB * bnz + wC * cnz,
      u: wA * au + wB * bu + wC * cu,
      v: wA * av + wB * bv + wC * cv,
    };
  };

  let emittedAny = false;
  for (let pi = 0; pi < sub.outside.length; pi++) {
    const poly = sub.outside[pi];
    const area = polygonAreaXZ(poly);
    if (area < (preserveSlivers ? 0.01 : 0.25)) continue;
    if (!preserveSlivers) {
      const bb = polygonBBoxXZ(poly);
      const dimMin = Math.min(bb.maxX - bb.minX, bb.maxZ - bb.minZ);
      const dimMax = Math.max(bb.maxX - bb.minX, bb.maxZ - bb.minZ);
      const perim = polygonPerimeterXZ(poly);
      const approxWidth = perim > 1e-4 ? (4 * area) / perim : 0;
      // Discard thin/short sliver fragments (< 1 m wide or < 2 m long, unless triangle itself was shorter)
      if (approxWidth < 0.65 && dimMin < 1.0) continue;
      if (dimMax < 2.0 && origArea > 2.5) continue;
    }

    // Fan triangulate convex clipped piece
    const p0 = poly[0];
    const i0 = interp(p0[0], p0[1]);
    for (let k = 1; k < poly.length - 1; k++) {
      const p1 = poly[k];
      const p2 = poly[k + 1];
      const i1 = interp(p1[0], p1[1]);
      const i2 = interp(p2[0], p2[1]);
      pushTopTriUp(
        buf,
        p0[0], i0.y, p0[1], i0.nx, i0.ny, i0.nz, i0.u, i0.v,
        p1[0], i1.y, p1[1], i1.nx, i1.ny, i1.nz, i1.u, i1.v,
        p2[0], i2.y, p2[1], i2.nx, i2.ny, i2.nz, i2.u, i2.v
      );
      emittedAny = true;
    }
  }
  return emittedAny;
}

function buildSidewalksGeometryData(
  roads: ReadonlyArray<RenderRoad>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  precomputedProfiles?: ReadonlyArray<ConformedRoadProfile>,
  skipMasks?: ReadonlyArray<SidewalkEmitMask | null>,
  junctions?: ReadonlyArray<ComputedJunction>,
  bindings?: ReadonlyArray<ProfileEndpointBinding>,
  nearWallFn?: ((x: number, z: number) => boolean) | null,
  neighborTiles?: NeighborTileData,
  smoothSidewalkTransitions = false
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  const profiles = precomputedProfiles ?? buildAllConformedRoadProfiles(roads, grid, tileSizeM, false);
  const hitsRoadOrJunc = buildVehicularRoadOverlapChecker(profiles, tileSizeM, junctions);
  const clipIndex = buildSidewalkClipIndex(profiles, tileSizeM, junctions, neighborTiles, smoothSidewalkTransitions);
  const minStraightRunM = 2 * SIDEWALK_WIDTH_M;
  const cornerAngle160Rad = (160 * Math.PI) / 180;

  // Spatial index of ground vehicular road segments for dynamic median-width tapering of facing acute sidewalks
  type SwSeg = { profIdx: number; segIdx: number; roadClass: number; ax: number; az: number; vx: number; vz: number; invLenSq: number; dx: number; dz: number; halfW: number };
  const swCell = 16.0;
  const swInvCell = 1 / swCell;
  const swHalf = tileSizeM * 0.5 + 32.0;
  const swDim = Math.max(1, Math.ceil((swHalf * 2) / swCell));
  const swBuckets: Array<SwSeg[] | null> = new Array(swDim * swDim).fill(null);
  for (let pi = 0; pi < profiles.length; pi++) {
    const p = profiles[pi];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    for (let k = 0; k < p.count - 1; k++) {
      const ax = p.xs[k];
      const az = p.zs[k];
      const vx = p.xs[k + 1] - ax;
      const vz = p.zs[k + 1] - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const len = Math.sqrt(lenSq);
      const seg: SwSeg = { profIdx: pi, segIdx: k, roadClass: p.road.roadClass, ax, az, vx, vz, invLenSq: 1 / lenSq, dx: vx / len, dz: vz / len, halfW: p.halfW };
      const padR = p.halfW + SIDEWALK_WIDTH_M * 2.5;
      const c0 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.min(ax, ax + vx) - padR + swHalf) * swInvCell)));
      const c1 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.max(ax, ax + vx) + padR + swHalf) * swInvCell)));
      const r0 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.min(az, az + vz) - padR + swHalf) * swInvCell)));
      const r1 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.max(az, az + vz) + padR + swHalf) * swInvCell)));
      for (let rr = r0; rr <= r1; rr++) {
        for (let cc = c0; cc <= c1; cc++) {
          const idx = rr * swDim + cc;
          let list = swBuckets[idx];
          if (!list) { list = []; swBuckets[idx] = list; }
          list.push(seg);
        }
      }
    }
  }
  if (smoothSidewalkTransitions && neighborTiles) {
    const tileHalf = tileSizeM * 0.5;
    const nbEntries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
      [neighborTiles.north, 0, -tileSizeM],
      [neighborTiles.south, 0, tileSizeM],
      [neighborTiles.west, -tileSizeM, 0],
      [neighborTiles.east, tileSizeM, 0],
      [neighborTiles.nw, -tileSizeM, -tileSizeM],
      [neighborTiles.ne, tileSizeM, -tileSizeM],
      [neighborTiles.sw, -tileSizeM, tileSizeM],
      [neighborTiles.se, tileSizeM, tileSizeM],
    ];
    for (let ei = 0; ei < nbEntries.length; ei++) {
      const [nt, ox, oz] = nbEntries[ei];
      if (!nt || !nt.renderRoads) continue;
      for (let ri = 0; ri < nt.renderRoads.length; ri++) {
        const rd = nt.renderRoads[ri];
        if (rd.tunnel || rd.bridge || rd.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
        const pts = rd.ptsDm;
        const n = Math.floor(pts.length / 2);
        const halfW = Math.max(1.5, rd.widthM * 0.5);
        for (let k = 0; k < n - 1; k++) {
          const ax = pts[k * 2] * 0.1 + ox;
          const az = pts[k * 2 + 1] * 0.1 + oz;
          const bx = pts[(k + 1) * 2] * 0.1 + ox;
          const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
          if (Math.max(ax, bx) < -tileHalf - 20 || Math.min(ax, bx) > tileHalf + 20) continue;
          if (Math.max(az, bz) < -tileHalf - 20 || Math.min(az, bz) > tileHalf + 20) continue;
          const vx = bx - ax;
          const vz = bz - az;
          const lenSq = vx * vx + vz * vz;
          if (lenSq < 1e-4) continue;
          const len = Math.sqrt(lenSq);
          const seg: SwSeg = { profIdx: -1, segIdx: -1, roadClass: rd.roadClass, ax, az, vx, vz, invLenSq: 1 / lenSq, dx: vx / len, dz: vz / len, halfW };
          const padR = halfW + SIDEWALK_WIDTH_M * 2.5;
          const c0 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.min(ax, bx) - padR + swHalf) * swInvCell)));
          const c1 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.max(ax, bx) + padR + swHalf) * swInvCell)));
          const r0 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.min(az, bz) - padR + swHalf) * swInvCell)));
          const r1 = Math.max(0, Math.min(swDim - 1, Math.floor((Math.max(az, bz) + padR + swHalf) * swInvCell)));
          for (let rr = r0; rr <= r1; rr++) {
            for (let cc = c0; cc <= c1; cc++) {
              const idx = rr * swDim + cc;
              let list = swBuckets[idx];
              if (!list) { list = []; swBuckets[idx] = list; }
              list.push(seg);
            }
          }
        }
      }
    }
  }
  const distToSegCurb = (px: number, pz: number, s: SwSeg): number => {
    let t = ((px - s.ax) * s.vx + (pz - s.az) * s.vz) * s.invLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - (s.ax + t * s.vx);
    const dz = pz - (s.az + t * s.vz);
    return Math.hypot(dx, dz) - s.halfW;
  };
  const sampleMiteredEdgeHitOnSeg = (
    ix: number,
    iz: number,
    nx: number,
    nz: number,
    maxW: number,
    s: SwSeg
  ): { width: number; y: number } | null => {
    const p = profiles[s.profIdx];
    const k = s.segIdx;
    // Choose whichever edge (left or right) faces (ix, iz).
    const lx0 = p.xs[k] + p.lOffX[k];
    const lz0 = p.zs[k] + p.lOffZ[k];
    const lx1 = p.xs[k + 1] + p.lOffX[k + 1];
    const lz1 = p.zs[k + 1] + p.lOffZ[k + 1];
    const rx0 = p.xs[k] + p.rOffX[k];
    const rz0 = p.zs[k] + p.rOffZ[k];
    const rx1 = p.xs[k + 1] + p.rOffX[k + 1];
    const rz1 = p.zs[k + 1] + p.rOffZ[k + 1];
    const dLSq = (ix - 0.5 * (lx0 + lx1)) ** 2 + (iz - 0.5 * (lz0 + lz1)) ** 2;
    const dRSq = (ix - 0.5 * (rx0 + rx1)) ** 2 + (iz - 0.5 * (rz0 + rz1)) ** 2;
    const useLeft = dLSq <= dRSq;
    const ex0 = useLeft ? lx0 : rx0;
    const ez0 = useLeft ? lz0 : rz0;
    const ex1 = useLeft ? lx1 : rx1;
    const ez1 = useLeft ? lz1 : rz1;
    const ey0 = useLeft ? p.leftYs[k] : p.rightYs[k];
    const ey1 = useLeft ? p.leftYs[k + 1] : p.rightYs[k + 1];
    const evx = ex1 - ex0;
    const evz = ez1 - ez0;
    const denom = nx * evz - nz * evx;
    if (Math.abs(denom) > 1e-5) {
      const dx = ex0 - ix;
      const dz = ez0 - iz;
      const tDist = (dx * evz - dz * evx) / denom;
      const u = (dx * nz - dz * nx) / denom;
      if (u >= -0.002 && u <= 1.002 && tDist >= 0 && tDist <= maxW) {
        const uc = Math.max(0, Math.min(1, u));
        return { width: tDist, y: ey0 + (ey1 - ey0) * uc };
      }
    }
    return null;
  };
  const sampleEdgeYOnSeg = (px: number, pz: number, s: SwSeg): number => {
    const p = profiles[s.profIdx];
    const k = s.segIdx;
    const lx0 = p.xs[k] + p.lOffX[k];
    const lz0 = p.zs[k] + p.lOffZ[k];
    const lvx = p.xs[k + 1] + p.lOffX[k + 1] - lx0;
    const lvz = p.zs[k + 1] + p.lOffZ[k + 1] - lz0;
    const lLenSq = lvx * lvx + lvz * lvz;
    const tL = lLenSq > 1e-8 ? Math.max(0, Math.min(1, ((px - lx0) * lvx + (pz - lz0) * lvz) / lLenSq)) : 0;
    const dLSq = (px - (lx0 + lvx * tL)) ** 2 + (pz - (lz0 + lvz * tL)) ** 2;

    const rx0 = p.xs[k] + p.rOffX[k];
    const rz0 = p.zs[k] + p.rOffZ[k];
    const rvx = p.xs[k + 1] + p.rOffX[k + 1] - rx0;
    const rvz = p.zs[k + 1] + p.rOffZ[k + 1] - rz0;
    const rLenSq = rvx * rvx + rvz * rvz;
    const tR = rLenSq > 1e-8 ? Math.max(0, Math.min(1, ((px - rx0) * rvx + (pz - rz0) * rvz) / rLenSq)) : 0;
    const dRSq = (px - (rx0 + rvx * tR)) ** 2 + (pz - (rz0 + rvz * tR)) ** 2;

    if (dLSq <= dRSq) {
      return p.leftYs[k] + (p.leftYs[k + 1] - p.leftYs[k]) * tL;
    }
    return p.rightYs[k] + (p.rightYs[k + 1] - p.rightYs[k]) * tR;
  };
  const sampleClampedSidewalkWidth = (
    ix: number,
    iz: number,
    nx: number,
    nz: number,
    selfDx: number,
    selfDz: number,
    selfIdx: number
  ): { width: number; sharedSeam: boolean; outerY: number | null } => {
    const c = Math.max(0, Math.min(swDim - 1, Math.floor((ix + swHalf) * swInvCell)));
    const r = Math.max(0, Math.min(swDim - 1, Math.floor((iz + swHalf) * swInvCell)));
    const list = swBuckets[r * swDim + c];
    if (!list) return { width: SIDEWALK_WIDTH_M, sharedSeam: false, outerY: null };
    let bestWidth = SIDEWALK_WIDTH_M;
    let shared = false;
    let matchedOuterY: number | null = null;
    for (let li = 0; li < list.length; li++) {
      const seg = list[li];
      if (seg.profIdx === selfIdx) continue;
      // Only taper against acute / nearly parallel facing roads (angle < ~70°)
      if (Math.abs(selfDx * seg.dx + selfDz * seg.dz) < 0.35) continue;
      const otherHasSidewalk = seg.roadClass >= 1 && seg.roadClass <= 3;
      const d0 = distToSegCurb(ix, iz, seg);
      if (d0 >= SIDEWALK_WIDTH_M * 2.2) continue;
      const d1 = distToSegCurb(ix + nx * 0.25, iz + nz * 0.25, seg);
      // Only clamp against roads lying on the outward side of this curb
      if (d1 >= d0 - 0.01) continue;
      if (d0 <= 0.04) {
        bestWidth = 0;
        shared = true;
        matchedOuterY = smoothSidewalkTransitions && !otherHasSidewalk && seg.profIdx >= 0
          ? sampleEdgeYOnSeg(ix, iz, seg)
          : null;
        break;
      }
      if (smoothSidewalkTransitions && !otherHasSidewalk && seg.profIdx >= 0) {
        // Facing road has NO sidewalk: intersect the exact rendered mitered road edge so both XZ
        // and Y meet flush with zero terrain sliver visible underneath or between the two surfaces.
        const exactHit = sampleMiteredEdgeHitOnSeg(ix, iz, nx, nz, bestWidth, seg);
        if (exactHit) {
          bestWidth = exactHit.width;
          shared = true;
          matchedOuterY = exactHit.y;
          continue;
        }
        const clearanceM = 0.0;
        if (distToSegCurb(ix + nx * bestWidth, iz + nz * bestWidth, seg) >= clearanceM) continue;
        let lo = 0;
        let hi = bestWidth;
        for (let it = 0; it < 14; it++) {
          const mid = 0.5 * (lo + hi);
          if (distToSegCurb(ix + nx * mid, iz + nz * mid, seg) > clearanceM) lo = mid;
          else hi = mid;
        }
        bestWidth = lo;
        shared = true;
        matchedOuterY = sampleEdgeYOnSeg(ix + nx * lo, iz + nz * lo, seg);
        continue;
      }
      // Exact Voronoi bisector along ray P(t) = (ix, iz) + t*(nx, nz):
      // solve distToSegCurb(P(t), seg) - t = 0 so both facing sidewalks meet flush with zero overlap.
      if (distToSegCurb(ix + nx * bestWidth, iz + nz * bestWidth, seg) >= bestWidth) continue;
      let lo = 0;
      let hi = bestWidth;
      for (let it = 0; it < 8; it++) {
        const mid = 0.5 * (lo + hi);
        if (distToSegCurb(ix + nx * mid, iz + nz * mid, seg) > mid) lo = mid;
        else hi = mid;
      }
      bestWidth = lo;
      shared = true;
      matchedOuterY = null;
    }
    if (!shared) return { width: SIDEWALK_WIDTH_M, sharedSeam: false, outerY: null };
    return {
      width: Math.max(0.0, Math.min(SIDEWALK_WIDTH_M, bestWidth)),
      sharedSeam: true,
      outerY: matchedOuterY,
    };
  };

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const r = prof.road;
    if (prof.isBridge || r.tunnel || r.roadClass < 1 || r.roadClass > 3) continue;

    const mask = skipMasks?.[i] ?? null;
    const bind = bindings?.[i];
    const { count, xs, zs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, leftYs, rightYs, dists, nxs, nys, nzs } = prof;
    const totalLen = count >= 2 ? dists[count - 1] : 0;

    // Short segment between two close REAL junctions: do NOT emit straight sidewalk; link corner sidewalks directly.
    // Never bridge across a tile border to a virtual cross-border junction (otherwise a 1–2 m stub spawns a ~30 m diagonal slab).
    const hasRealStartJ = Boolean(
      bind?.startJunction &&
      bind?.startLeg &&
      (!smoothSidewalkTransitions || (bind.startVirtualDistM ?? 0) === 0)
    );
    const hasRealEndJ = Boolean(
      bind?.endJunction &&
      bind?.endLeg &&
      (!smoothSidewalkTransitions || (bind.endVirtualDistM ?? 0) === 0)
    );
    if (hasRealStartJ && hasRealEndJ && totalLen < minStraightRunM) {
      const sj = bind!.startJunction!;
      const ej = bind!.endJunction!;
      const sLeg = bind!.startLeg!;
      const eLeg = bind!.endLeg!;

      // Profile left side (+perp) connects startLeg.right (corner A) -> endLeg.left (corner B)
      const slCorner = findCornerForLegSide(sj, sLeg, true);
      const elCorner = findCornerForLegSide(ej, eLeg, false);
      const sLenN = smoothSidewalkTransitions ? Math.hypot(-sj.planeSlopeX, 1, -sj.planeSlopeZ) || 1 : 1;
      const snx = smoothSidewalkTransitions ? -sj.planeSlopeX / sLenN : 0;
      const sny = smoothSidewalkTransitions ? 1 / sLenN : 1;
      const snz = smoothSidewalkTransitions ? -sj.planeSlopeZ / sLenN : 0;
      const eLenN = smoothSidewalkTransitions ? Math.hypot(-ej.planeSlopeX, 1, -ej.planeSlopeZ) || 1 : 1;
      const enx = smoothSidewalkTransitions ? -ej.planeSlopeX / eLenN : 0;
      const eny = smoothSidewalkTransitions ? 1 / eLenN : 1;
      const enz = smoothSidewalkTransitions ? -ej.planeSlopeZ / eLenN : 0;
      if (slCorner && elCorner) {
        const siY = evalJunctionSurfaceY(sj, slCorner.ix, slCorner.iz);
        const soY = smoothSidewalkTransitions
          ? siY + Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(sj, slCorner.ox, slCorner.oz) - siY))
          : evalJunctionSurfaceY(sj, slCorner.ox, slCorner.oz);
        const eiY = evalJunctionSurfaceY(ej, elCorner.ix, elCorner.iz);
        const eoY = smoothSidewalkTransitions
          ? eiY + Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(ej, elCorner.ox, elCorner.oz) - eiY))
          : evalJunctionSurfaceY(ej, elCorner.ox, elCorner.oz);
        emitSidewalkQuadWithSkirts(
          buf,
          slCorner.ix, slCorner.iz, siY + SIDEWALK_CURB_HEIGHT_M, siY - 0.15,
          slCorner.ox, slCorner.oz, soY + SIDEWALK_CURB_HEIGHT_M, soY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
          elCorner.ox, elCorner.oz, eoY + SIDEWALK_CURB_HEIGHT_M, eoY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
          elCorner.ix, elCorner.iz, eiY + SIDEWALK_CURB_HEIGHT_M, eiY - 0.15,
          slCorner.nx, slCorner.nz, elCorner.nx, elCorner.nz,
          snx, sny, snz, enx, eny, enz,
          0, totalLen / 4,
          hitsRoadOrJunc,
          nearWallFn,
          clipIndex,
          undefined,
          true,
          i,
          false,
          0.5,
          0.5,
          smoothSidewalkTransitions
        );
      }

      // Profile right side (-perp) connects startLeg.left (corner B) -> endLeg.right (corner A)
      const srCorner = findCornerForLegSide(sj, sLeg, false);
      const erCorner = findCornerForLegSide(ej, eLeg, true);
      if (srCorner && erCorner) {
        const siY = evalJunctionSurfaceY(sj, srCorner.ix, srCorner.iz);
        const soY = smoothSidewalkTransitions
          ? siY + Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(sj, srCorner.ox, srCorner.oz) - siY))
          : evalJunctionSurfaceY(sj, srCorner.ox, srCorner.oz);
        const eiY = evalJunctionSurfaceY(ej, erCorner.ix, erCorner.iz);
        const eoY = smoothSidewalkTransitions
          ? eiY + Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(ej, erCorner.ox, erCorner.oz) - eiY))
          : evalJunctionSurfaceY(ej, erCorner.ox, erCorner.oz);
        emitSidewalkQuadWithSkirts(
          buf,
          srCorner.ix, srCorner.iz, siY + SIDEWALK_CURB_HEIGHT_M, siY - 0.15,
          srCorner.ox, srCorner.oz, soY + SIDEWALK_CURB_HEIGHT_M, soY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
          erCorner.ox, erCorner.oz, eoY + SIDEWALK_CURB_HEIGHT_M, eoY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
          erCorner.ix, erCorner.iz, eiY + SIDEWALK_CURB_HEIGHT_M, eiY - 0.15,
          srCorner.nx, srCorner.nz, erCorner.nx, erCorner.nz,
          snx, sny, snz, enx, eny, enz,
          0, totalLen / 4,
          hitsRoadOrJunc,
          nearWallFn,
          clipIndex,
          undefined,
          true,
          i,
          false,
          0.5,
          0.5,
          smoothSidewalkTransitions
        );
      }
      continue;
    }

    const tileHalf = tileSizeM * 0.5;
    const isOnBorder = (x: number, z: number): boolean =>
      Math.abs(x) >= tileHalf - 1.5 || Math.abs(z) >= tileHalf - 1.5;
    const hasContinuingSidewalkEndpoint = (x: number, z: number, selfIdx: number): boolean => {
      for (let oi = 0; oi < profiles.length; oi++) {
        if (oi === selfIdx) continue;
        const op = profiles[oi];
        if (op.road.tunnel || op.road.roadClass < 1 || op.road.roadClass > 3 || op.count < 2) continue;
        if (!smoothSidewalkTransitions && op.isBridge) continue;
        const tol = op.isBridge ? 0.6 : 0.45;
        if (Math.hypot(op.xs[0] - x, op.zs[0] - z) <= tol) return true;
        const ol = op.count - 1;
        if (Math.hypot(op.xs[ol] - x, op.zs[ol] - z) <= tol) return true;
      }
      return false;
    };

    const evalBridgeApproachWidthMul = buildBridgeApproachSidewalkWidthMulFn(
      i,
      profiles,
      smoothSidewalkTransitions,
      BRIDGE_SIDEWALK_WIDTH_M,
      BRIDGE_PARAPET_THICKNESS_M,
      SIDEWALK_WIDTH_M
    );

    const isInsideJunctionOrSidewalkRoad = (x: number, z: number, selfIdx: number): boolean => {
      if (junctions && junctions.length > 0 && isPointInAnyJunctionPolygon(x, z, junctions, 0.35)) {
        return true;
      }
      const c = Math.max(0, Math.min(swDim - 1, Math.floor((x + swHalf) * swInvCell)));
      const r = Math.max(0, Math.min(swDim - 1, Math.floor((z + swHalf) * swInvCell)));
      const bucket = swBuckets[r * swDim + c];
      if (!bucket) return false;
      for (let bi = 0; bi < bucket.length; bi++) {
        const seg = bucket[bi];
        if (seg.profIdx === selfIdx) continue;
        if (seg.roadClass < 1 || seg.roadClass > 3) continue;
        if (distToSegCurb(x, z, seg) <= 0.5) return true;
      }
      return false;
    };

    const computeSideTaperArrays = (isLeft: boolean): { startExposed: Array<{ sStart: number; sEnd: number; len: number }>; endExposed: Array<{ sStart: number; sEnd: number; len: number }>; wMul: Float32Array; hMul: Float32Array; endCapStart: boolean[]; endCapEnd: boolean[]; runStartD: Float32Array; runEndD: Float32Array; runTaperLen: Float32Array; runStartAcuteMixed: Uint8Array; runEndAcuteMixed: Uint8Array } | null => {
      if (!smoothSidewalkTransitions || count < 2) return null;
      const wMul = new Float32Array(count).fill(1);
      const hMul = new Float32Array(count).fill(1);
      const runStartD = new Float32Array(count).fill(-1);
      const runEndD = new Float32Array(count).fill(-1);
      const runTaperLen = new Float32Array(count).fill(0);
      const runStartAcuteMixed = new Uint8Array(count);
      const runEndAcuteMixed = new Uint8Array(count);
      const endCapStart = new Array<boolean>(count).fill(false);
      const endCapEnd = new Array<boolean>(count).fill(false);
      const startExposedRuns: Array<{ sStart: number; sEnd: number; len: number }> = [];
      const endExposedRuns: Array<{ sStart: number; sEnd: number; len: number }> = [];
      const skipArr = mask ? (isLeft ? mask.leftSkip : mask.rightSkip) : null;
      const skipHitRoadArr = mask ? (isLeft ? mask.leftSkipHitRoad : mask.rightSkipHitRoad) : null;
      let k = 0;
      while (k < count - 1) {
        if (skipArr && skipArr[k]) {
          k++;
          continue;
        }
        const sStart = k;
        while (k < count - 1 && (!skipArr || !skipArr[k])) k++;
        const sEnd = k; // vertex index inclusive
        const intervalLen = dists[sEnd] - dists[sStart];
        if (intervalLen < 0.6) continue;

        const startX = xs[sStart] + (isLeft ? lOffX[sStart] : rOffX[sStart]);
        const startZ = zs[sStart] + (isLeft ? lOffZ[sStart] : rOffZ[sStart]);
        const startHitRoad = sStart > 0 && Boolean(skipHitRoadArr && skipHitRoadArr[sStart - 1]);
        const startAcuteMixed =
          sStart === 0 &&
          (!smoothSidewalkTransitions || (bind?.startVirtualDistM ?? 0) === 0) &&
          isAcuteMixedCornerAtLegSide(bind?.startJunction, bind?.startLeg, isLeft);
        const startExposed =
          !isOnBorder(startX, startZ) &&
          (startAcuteMixed ||
            (!startHitRoad &&
              !(sStart === 0 && bind?.startJunction) &&
              !isInsideJunctionOrSidewalkRoad(xs[sStart], zs[sStart], i))) &&
          !hasContinuingSidewalkEndpoint(xs[sStart], zs[sStart], i);

        const endX = xs[sEnd] + (isLeft ? lOffX[sEnd] : rOffX[sEnd]);
        const endZ = zs[sEnd] + (isLeft ? lOffZ[sEnd] : rOffZ[sEnd]);
        const endHitRoad = sEnd < count - 1 && Boolean(skipHitRoadArr && skipHitRoadArr[sEnd]);
        const endAcuteMixed =
          sEnd === count - 1 &&
          (!smoothSidewalkTransitions || (bind?.endVirtualDistM ?? 0) === 0) &&
          isAcuteMixedCornerAtLegSide(bind?.endJunction, bind?.endLeg, !isLeft);
        const endExposed =
          !isOnBorder(endX, endZ) &&
          (endAcuteMixed ||
            (!endHitRoad &&
              !(sEnd === count - 1 && bind?.endJunction) &&
              !isInsideJunctionOrSidewalkRoad(xs[sEnd], zs[sEnd], i))) &&
          !hasContinuingSidewalkEndpoint(xs[sEnd], zs[sEnd], i);

        if (!startExposed && !endExposed) continue;
        const desiredTaper = startAcuteMixed || endAcuteMixed ? 6.0 : 4.5;
        const maxTaper = Math.min(desiredTaper, intervalLen * (startExposed && endExposed ? 0.45 : 0.72));
        if (startExposed) {
          endCapStart[sStart] = true;
          startExposedRuns.push({ sStart, sEnd, len: maxTaper });
        }
        if (endExposed) {
          endCapEnd[sEnd] = true;
          endExposedRuns.push({ sStart, sEnd, len: maxTaper });
        }

        for (let vi = sStart; vi <= sEnd; vi++) {
          if (startExposed) {
            runStartD[vi] = dists[sStart];
            if (startAcuteMixed) runStartAcuteMixed[vi] = 1;
          }
          if (endExposed) {
            runEndD[vi] = dists[sEnd];
            if (endAcuteMixed) runEndAcuteMixed[vi] = 1;
          }
          runTaperLen[vi] = maxTaper;
          let wFactor = 1;
          let hFactor = 1;
          if (startExposed) {
            const dFromStart = dists[vi] - dists[sStart];
            if (dFromStart < maxTaper) {
              const u = dFromStart / maxTaper;
              if (!startAcuteMixed) {
                wFactor = Math.min(wFactor, Math.max(0.015, smoothstep01(u)));
              }
              hFactor = Math.min(hFactor, Math.max(0.01, smoothstep01(Math.min(1, u / 0.85))));
            }
          }
          if (endExposed) {
            const dFromEnd = dists[sEnd] - dists[vi];
            if (dFromEnd < maxTaper) {
              const u = dFromEnd / maxTaper;
              if (!endAcuteMixed) {
                wFactor = Math.min(wFactor, Math.max(0.015, smoothstep01(u)));
              }
              hFactor = Math.min(hFactor, Math.max(0.01, smoothstep01(Math.min(1, u / 0.85))));
            }
          }
          wMul[vi] = wFactor;
          hMul[vi] = hFactor;
        }
      }
      return { startExposed: startExposedRuns, endExposed: endExposedRuns, wMul, hMul, endCapStart, endCapEnd, runStartD, runEndD, runTaperLen, runStartAcuteMixed, runEndAcuteMixed };
    };

    const evalTaperAtDist = (
      taper: ReturnType<typeof computeSideTaperArrays>,
      k: number,
      dist: number
    ): { wFactor: number; hFactor: number } => {
      let wFactor = 1;
      let hFactor = 1;
      if (evalBridgeApproachWidthMul) {
        wFactor = Math.min(wFactor, evalBridgeApproachWidthMul(dist));
      }
      if (!taper) return { wFactor, hFactor };
      const tLen = taper.runTaperLen[k];
      if (tLen <= 1e-4) return { wFactor, hFactor };
      const sD = taper.runStartD[k];
      if (sD >= 0) {
        const dFromStart = dist - sD;
        if (dFromStart < tLen) {
          const u = Math.max(0, Math.min(1, dFromStart / tLen));
          if (!taper.runStartAcuteMixed[k]) {
            wFactor = Math.min(wFactor, Math.max(0.015, smoothstep01(u)));
          }
          hFactor = Math.min(hFactor, Math.max(0.01, smoothstep01(Math.min(1, u / 0.85))));
        }
      }
      const eD = taper.runEndD[k];
      if (eD >= 0) {
        const dFromEnd = eD - dist;
        if (dFromEnd < tLen) {
          const u = Math.max(0, Math.min(1, dFromEnd / tLen));
          if (!taper.runEndAcuteMixed[k]) {
            wFactor = Math.min(wFactor, Math.max(0.015, smoothstep01(u)));
          }
          hFactor = Math.min(hFactor, Math.max(0.01, smoothstep01(Math.min(1, u / 0.85))));
        }
      }
      return { wFactor, hFactor };
    };

    const emitSideSegment = (
      k: number,
      isLeft: boolean,
      taper: ReturnType<typeof computeSideTaperArrays>,
      selfDx: number,
      selfDz: number,
      sLen: number
    ) => {
      const offX = isLeft ? lOffX : rOffX;
      const offZ = isLeft ? lOffZ : rOffZ;
      const sideYs = isLeft ? leftYs : rightYs;
      const sign = isLeft ? 1 : -1;

      const d0Seg = dists[k];
      const d1Seg = dists[k + 1];
      const ix0Base = xs[k] + offX[k];
      const iz0Base = zs[k] + offZ[k];
      const ix1Base = xs[k + 1] + offX[k + 1];
      const iz1Base = zs[k + 1] + offZ[k + 1];

      const p0x = perpX[k] * sign;
      const p0z = perpZ[k] * sign;
      const p1x = perpX[k + 1] * sign;
      const p1z = perpZ[k + 1] * sign;

      const w0Base = sampleClampedSidewalkWidth(ix0Base, iz0Base, p0x, p0z, selfDx, selfDz, i);
      const w1Base = sampleClampedSidewalkWidth(ix1Base, iz1Base, p1x, p1z, selfDx, selfDz, i);
      const tf0 = evalTaperAtDist(taper, k, d0Seg);
      const tf1 = evalTaperAtDist(taper, k, d1Seg);
      const wm0 = tf0.wFactor;
      const wm1 = tf1.wFactor;
      const hm0 = tf0.hFactor;
      const hm1 = tf1.hFactor;
      const w0Raw = Math.min(w0Base.width, SIDEWALK_WIDTH_M * wm0);
      const w1Raw = Math.min(w1Base.width, SIDEWALK_WIDTH_M * wm1);
      if (w0Raw <= 0.025 && w1Raw <= 0.025) return;

      const jStartBlend = smoothSidewalkTransitions && hasRealStartJ ? bind!.startJunction! : null;
      const jEndBlend = smoothSidewalkTransitions && hasRealEndJ ? bind!.endJunction! : null;
      const startBlendLen = jStartBlend ? Math.min(4.0, Math.max(0.5, jEndBlend ? totalLen * 0.45 : totalLen * 0.8)) : 0;
      const endBlendLen = jEndBlend ? Math.min(4.0, Math.max(0.5, jStartBlend ? totalLen * 0.45 : totalLen * 0.8)) : 0;
      const evalJuncOuterDelta = (d: number, ox: number, oz: number, yBase: number): number => {
        if (!jStartBlend && !jEndBlend) return 0;
        let delta = 0;
        if (jStartBlend && d < startBlendLen) {
          const w = 1 - smoothstep01(Math.max(0, d) / startBlendLen);
          delta += w * Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(jStartBlend, ox, oz) - yBase));
        }
        if (jEndBlend && totalLen - d < endBlendLen) {
          const w = 1 - smoothstep01(Math.max(0, totalLen - d) / endBlendLen);
          delta += w * Math.max(-0.45, Math.min(0.45, evalJunctionSurfaceY(jEndBlend, ox, oz) - yBase));
        }
        return delta;
      };
      const d0JDelta = evalJuncOuterDelta(d0Seg, ix0Base + p0x * Math.max(0.03, w0Raw), iz0Base + p0z * Math.max(0.03, w0Raw), sideYs[k]);
      const d1JDelta = evalJuncOuterDelta(d1Seg, ix1Base + p1x * Math.max(0.03, w1Raw), iz1Base + p1z * Math.max(0.03, w1Raw), sideYs[k + 1]);

      const needsSubdiv =
        smoothSidewalkTransitions &&
        sLen > 1.0 &&
        (Math.abs(w1Raw - w0Raw) > 0.15 ||
          Math.abs(d1JDelta - d0JDelta) > 0.03 ||
          wm0 < 0.999 ||
          wm1 < 0.999 ||
          hm0 < 0.999 ||
          hm1 < 0.999 ||
          (w0Base.outerY != null) !== (w1Base.outerY != null) ||
          (w0Base.outerY != null && w1Base.outerY != null && Math.abs(w1Base.outerY - w0Base.outerY) > 0.05));
      const subSteps = needsSubdiv ? Math.max(2, Math.min(10, Math.ceil(sLen / 1.05))) : 1;

      const sampleSub = (t: number) => {
        const d = d0Seg + (d1Seg - d0Seg) * t;
        const ix = ix0Base + (ix1Base - ix0Base) * t;
        const iz = iz0Base + (iz1Base - iz0Base) * t;
        const yBase = sideYs[k] + (sideYs[k + 1] - sideYs[k]) * t;
        let px = p0x + (p1x - p0x) * t;
        let pz = p0z + (p1z - p0z) * t;
        const pl = Math.hypot(px, pz);
        if (pl > 1e-5) { px /= pl; pz /= pl; } else { px = p0x; pz = p0z; }
        const nx = nxs[k] + (nxs[k + 1] - nxs[k]) * t;
        const ny = nys[k] + (nys[k + 1] - nys[k]) * t;
        const nz = nzs[k] + (nzs[k + 1] - nzs[k]) * t;
        const wSample = subSteps === 1 ? (t === 0 ? w0Base : w1Base) : sampleClampedSidewalkWidth(ix, iz, px, pz, selfDx, selfDz, i);
        const tf = subSteps === 1
          ? (t === 0 ? tf0 : tf1)
          : evalTaperAtDist(taper, k, d);
        const wRaw = Math.min(wSample.width, SIDEWALK_WIDTH_M * tf.wFactor);
        const wEff = Math.max(smoothSidewalkTransitions ? 0.03 : 0.02, wRaw);
        const curbH = smoothSidewalkTransitions
          ? computeSmoothSidewalkCurbHeight(wEff, tf.hFactor, SIDEWALK_CURB_HEIGHT_M)
          : SIDEWALK_CURB_HEIGHT_M;
        const yTop = yBase + curbH;
        const snapOuter =
          smoothSidewalkTransitions &&
          wSample.outerY != null &&
          wSample.width <= SIDEWALK_WIDTH_M * tf.wFactor + 0.05;
        const ox = ix + px * wEff;
        const oz = iz + pz * wEff;
        const oYTop = snapOuter
          ? yTop + Math.max(-0.45, Math.min(0.45, wSample.outerY! - yTop))
          : (smoothSidewalkTransitions
              ? yTop + evalJuncOuterDelta(d, ox, oz, yBase)
              : yTop);
        return {
          d,
          ix,
          iz,
          ox: ix + px * wEff,
          oz: iz + pz * wEff,
          px,
          pz,
          nx,
          ny,
          nz,
          yBase,
          yTop,
          oYTop,
          yBot: smoothSidewalkTransitions ? yBase - 0.15 * smoothstep01(Math.min(1, curbH / 0.05)) : yBase - 0.15,
          ySkirt: oYTop - (smoothSidewalkTransitions ? Math.max(0.03, curbH + 0.04) : SIDEWALK_SKIRT_DROP_M),
          wEff,
          curbH,
          sharedSeam: wSample.sharedSeam,
        };
      };

      let prev = sampleSub(0);
      let anyEmitted = false;
      let firstEmitted = false;
      let lastEmitted = false;
      for (let ss = 1; ss <= subSteps; ss++) {
        const cur = sampleSub(ss / subSteps);
        const emitted = emitSidewalkQuadWithSkirts(
          buf,
          prev.ix, prev.iz, prev.yTop, prev.yBot,
          prev.ox, prev.oz, prev.oYTop, prev.ySkirt,
          cur.ox, cur.oz, cur.oYTop, cur.ySkirt,
          cur.ix, cur.iz, cur.yTop, cur.yBot,
          prev.px, prev.pz, cur.px, cur.pz,
          prev.nx, prev.ny, prev.nz, cur.nx, cur.ny, cur.nz,
          prev.d / 4, cur.d / 4,
          hitsRoadOrJunc,
          nearWallFn,
          clipIndex,
          undefined,
          true,
          i,
          prev.sharedSeam && cur.sharedSeam,
          0.5 * (prev.wEff / SIDEWALK_WIDTH_M),
          0.5 * (cur.wEff / SIDEWALK_WIDTH_M)
        );
        if (emitted) {
          anyEmitted = true;
          if (ss === 1) firstEmitted = true;
          if (ss === subSteps) lastEmitted = true;
        }
        prev = cur;
      }
      if (anyEmitted && taper) {
        const capMinH = smoothSidewalkTransitions ? 0.03 : 0.006;
        if (firstEmitted && taper.endCapStart[k]) {
          const s0 = sampleSub(0);
          emitSidewalkEndCap(buf, s0.ix, s0.iz, s0.yTop, s0.yBase, s0.ox, s0.oz, s0.oYTop, s0.yBase, -selfDx, -selfDz, capMinH);
        }
        if (lastEmitted && taper.endCapEnd[k + 1]) {
          emitSidewalkEndCap(buf, prev.ix, prev.iz, prev.yTop, prev.yBase, prev.ox, prev.oz, prev.oYTop, prev.yBase, selfDx, selfDz, capMinH);
        }
      }
    };

    const leftTaper = computeSideTaperArrays(true);
    const rightTaper = computeSideTaperArrays(false);

    for (let k = 0; k < count - 1; k++) {
      const sdx = xs[k + 1] - xs[k];
      const sdz = zs[k + 1] - zs[k];
      const sLen = Math.hypot(sdx, sdz) || 1;
      const selfDx = sdx / sLen;
      const selfDz = sdz / sLen;

      // Left sidewalk (+perp) mated seamlessly to mitered road left edge and tapered cleanly in acute wedges
      if (!mask || !mask.leftSkip[k]) {
        emitSideSegment(k, true, leftTaper, selfDx, selfDz, sLen);
      }

      // Right sidewalk (-perp) mated seamlessly to mitered road right edge and tapered cleanly in acute wedges
      if (!mask || !mask.rightSkip[k]) {
        emitSideSegment(k, false, rightTaper, selfDx, selfDz, sLen);
      }
    }
  }

  // Emit curved sidewalks following junction corner curves, pinned to sloped junction polygon edge + curb
  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (!j.ownedByTile) continue;
      const evalEdgeY = (x: number, z: number) => evalJunctionSurfaceY(j, x, z);
      const pNormLen = Math.hypot(-j.planeSlopeX, 1, -j.planeSlopeZ) || 1;
      const jnx = -j.planeSlopeX / pNormLen;
      const jny = 1 / pNormLen;
      const jnz = -j.planeSlopeZ / pNormLen;
      for (let ci = 0; ci < j.corners.length; ci++) {
        const c = j.corners[ci];
        const legA = j.legs[c.legIndexA];
        const legB = j.legs[c.legIndexB];
        const clsA = legA?.roadClass ?? 99;
        const clsB = legB?.roadClass ?? 99;
        let gap = Math.PI;
        if (legA && legB) {
          gap = legB.angle - legA.angle;
          while (gap <= 0) gap += Math.PI * 2;
          while (gap > Math.PI * 2) gap -= Math.PI * 2;
        }
        const hasA = clsA >= 1 && clsA <= 3;
        const hasB = clsB >= 1 && clsB <= 3;
        const wantsSidewalk = smoothSidewalkTransitions
          ? hasA || hasB
          : hasA || hasB || gap < cornerAngle160Rad;
        if (!wantsSidewalk) continue;
        const pCount = c.ptsX.length;
        if (pCount < 2) continue;

        if (smoothSidewalkTransitions && legA && legB && hasA !== hasB) {
          emitTaperedCornerSidewalk(
            buf,
            c,
            legA,
            legB,
            hasA,
            evalEdgeY,
            hitsRoadOrJunc,
            jnx,
            jny,
            jnz,
            nearWallFn,
            clipIndex,
            ji,
            {
              sidewalkWidthM: SIDEWALK_WIDTH_M,
              sidewalkCurbHeightM: SIDEWALK_CURB_HEIGHT_M,
              sidewalkSkirtDropM: SIDEWALK_SKIRT_DROP_M,
              pushTri,
              pushTopTriUp,
              segsProperlyIntersectXZ,
              emitClippedSidewalkTopTri,
              emitSidewalkQuadWithSkirts,
              emitSidewalkEndCap,
            }
          );
          continue;
        }

        // Check whether the naive parallel offset strip inverts anywhere along this corner
        let stripInverted = false;
        for (let s = 0; s < pCount - 1; s++) {
          const ix0 = c.ptsX[s], iz0 = c.ptsZ[s];
          const ix1 = c.ptsX[s + 1], iz1 = c.ptsZ[s + 1];
          const ox0 = ix0 + c.outNX[s] * SIDEWALK_WIDTH_M;
          const oz0 = iz0 + c.outNZ[s] * SIDEWALK_WIDTH_M;
          const ox1 = ix1 + c.outNX[s + 1] * SIDEWALK_WIDTH_M;
          const oz1 = iz1 + c.outNZ[s + 1] * SIDEWALK_WIDTH_M;
          if (!isValidSidewalkQuadXZ(ix0, iz0, ox0, oz0, ox1, oz1, ix1, iz1)) {
            stripInverted = true;
            break;
          }
        }

        // For convex junction corners (T-junctions and 4-way intersections), always use the mitered
        // corner fan wrapping out to the intersection of the two legs' outer sidewalk lines so no
        // triangular green holes open between the curved curb fillet and the straight sidewalks.
        if (legA && legB && gap < Math.PI - 0.15) {
          emitCornerSidewalkFan(buf, c, legA, legB, evalEdgeY, hitsRoadOrJunc, jnx, jny, jnz, nearWallFn, clipIndex, ji, smoothSidewalkTransitions, smoothSidewalkTransitions, smoothSidewalkTransitions ? j : undefined);
          continue;
        }

        if (stripInverted) {
          continue;
        }

        let vDist = 0;
        let prevOx = c.ptsX[0] + c.outNX[0] * SIDEWALK_WIDTH_M;
        let prevOz = c.ptsZ[0] + c.outNZ[0] * SIDEWALK_WIDTH_M;
        let prevIx = c.ptsX[0];
        let prevIz = c.ptsZ[0];
        let prevNx = c.outNX[0];
        let prevNz = c.outNZ[0];
        let allOk = true;

        const savedPosLen = buf.pos.length;
        const savedNormLen = buf.norm.length;
        const savedUvLen = buf.uv.length;
        const savedColLen = buf.col.length;

        for (let s = 0; s < pCount - 1; s++) {
          const ix1 = c.ptsX[s + 1];
          const iz1 = c.ptsZ[s + 1];
          const segLen = Math.hypot(ix1 - prevIx, iz1 - prevIz);
          if (segLen < 0.02 && s < pCount - 2) continue;
          const nx1 = c.outNX[s + 1];
          const nz1 = c.outNZ[s + 1];
          const ox1 = ix1 + nx1 * SIDEWALK_WIDTH_M;
          const oz1 = iz1 + nz1 * SIDEWALK_WIDTH_M;
          const v0 = vDist / 4;
          vDist += segLen;
          const v1 = vDist / 4;

          const i0EdgeY = evalEdgeY(prevIx, prevIz);
          const i1EdgeY = evalEdgeY(ix1, iz1);
          const o0EdgeY = evalEdgeY(prevOx, prevOz);
          const o1EdgeY = evalEdgeY(ox1, oz1);

          const ok = emitSidewalkQuadWithSkirts(
            buf,
            prevIx, prevIz, i0EdgeY + SIDEWALK_CURB_HEIGHT_M, i0EdgeY - 0.15,
            prevOx, prevOz, o0EdgeY + SIDEWALK_CURB_HEIGHT_M, o0EdgeY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
            ox1, oz1, o1EdgeY + SIDEWALK_CURB_HEIGHT_M, o1EdgeY + SIDEWALK_CURB_HEIGHT_M - SIDEWALK_SKIRT_DROP_M,
            ix1, iz1, i1EdgeY + SIDEWALK_CURB_HEIGHT_M, i1EdgeY - 0.15,
            prevNx, prevNz, nx1, nz1,
            jnx, jny, jnz, jnx, jny, jnz,
            v0, v1,
            hitsRoadOrJunc,
            nearWallFn,
            clipIndex,
            ji,
            true
          );
          if (!ok) allOk = false;

          prevIx = ix1;
          prevIz = iz1;
          prevOx = ox1;
          prevOz = oz1;
          prevNx = nx1;
          prevNz = nz1;
        }

        // If any sub-quad of a convex corner was rejected/inverted, fall back to outer-apex fan for continuity
        if (!allOk && legA && legB && gap < Math.PI - 0.15) {
          buf.pos.length = savedPosLen;
          buf.norm.length = savedNormLen;
          buf.uv.length = savedUvLen;
          buf.col.length = savedColLen;
          emitCornerSidewalkFan(buf, c, legA, legB, evalEdgeY, hitsRoadOrJunc, jnx, jny, jnz, nearWallFn, clipIndex, ji, smoothSidewalkTransitions, smoothSidewalkTransitions, smoothSidewalkTransitions ? j : undefined);
        }
      }
    }
  }

  return finalizeLayerBuf(buf);
}

function hashPropSeed(osmId: number, idx: number): number {
  let h = (Math.imul(osmId | 0, 374761393) + Math.imul(idx + 1, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function findNearestRoadOrientation(
  x: number,
  z: number,
  roads: ReadonlyArray<RenderRoad>,
  mode: 'toward' | 'along'
): number {
  let bestDistSq = Infinity;
  let bestRotY = 0;
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.bridge || r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1;
      const az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1;
      const bz = pts[(k + 1) * 2 + 1] * 0.1;
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / lenSq));
      const px = ax + vx * t;
      const pz = az + vz * t;
      const dx = px - x;
      const dz = pz - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        if (mode === 'toward' && dSq > 1e-4) {
          bestRotY = Math.atan2(-dz, dx);
        } else {
          bestRotY = Math.atan2(-vz, vx);
        }
      }
    }
  }
  return bestRotY;
}

export interface TrafficSignalElevationContext {
  roadProfiles: ReadonlyArray<ConformedRoadProfile>;
  rawGrid: DecodedHeightGrid;
  sidewalkWidthM: number;
  maxVehicularRoadClass?: number;
}

/**
 * Resolves a traffic signal's base elevation against nearby solved vehicular road profiles
 * when the graded terrain underneath has been excavated (e.g. a trench under a grade-level
 * roundabout) or cut downward. Uses the ungraded reference height (`sg.yDm * 0.1` or `rawGrid`)
 * to disambiguate vertically stacked layers without lifting ground signals onto high viaducts.
 */
export function resolveTrafficSignalElevationY(
  x: number,
  z: number,
  sgYDm: number | undefined,
  gradedY: number,
  tileSizeM: number,
  ctx: TrafficSignalElevationContext
): number {
  const maxCls = ctx.maxVehicularRoadClass ?? MAX_VEHICULAR_ROAD_CLASS;
  const rawY = sampleLocalTileHeightY(ctx.rawGrid, tileSizeM, x, z);
  const refY = typeof sgYDm === 'number' && Number.isFinite(sgYDm) && sgYDm !== 0 ? sgYDm * 0.1 : rawY;

  let bestY: number | null = null;
  let bestDeltaRef = Infinity;
  let bestDist = Infinity;

  for (let i = 0; i < ctx.roadProfiles.length; i++) {
    const prof = ctx.roadProfiles[i];
    if (!prof || prof.count < 2 || prof.road.tunnel || prof.road.roadClass > maxCls) continue;
    const swW = prof.road.roadClass >= 1 && prof.road.roadClass <= 3 ? ctx.sidewalkWidthM : 0;
    const maxDist = prof.halfW + swW + 3.0;
    const maxDistSq = maxDist * maxDist;

    let profBestDistSq = Infinity;
    let profBestY = 0;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = prof.xs[k];
      const az = prof.zs[k];
      const bx = prof.xs[k + 1];
      const bz = prof.zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      let t = lenSq > 1e-8 ? ((x - ax) * vx + (z - az) * vz) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + vx * t;
      const pz = az + vz * t;
      const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (dSq < profBestDistSq) {
        profBestDistSq = dSq;
        profBestY = prof.ys[k] + (prof.ys[k + 1] - prof.ys[k]) * t;
      }
    }
    if (profBestDistSq > maxDistSq) continue;

    const deltaRef = Math.abs(profBestY - refY);
    if (deltaRef > 2.5) continue;
    const dist = Math.sqrt(profBestDistSq);
    if (
      bestY === null ||
      deltaRef < bestDeltaRef - 0.5 ||
      (Math.abs(deltaRef - bestDeltaRef) <= 0.5 && dist < bestDist)
    ) {
      bestY = profBestY;
      bestDeltaRef = deltaRef;
      bestDist = dist;
    }
  }

  if (bestY !== null && bestY > gradedY + 0.35) {
    return bestY;
  }
  return gradedY;
}

export function buildTilePropPlacements(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  signalElevContext?: TrafficSignalElevationContext
): TilePropPlacements {
  const trees: TileTreeInstance[] = [];
  const rawTrees = tile.trees ?? [];
  for (let i = 0; i < rawTrees.length; i++) {
    const entry = rawTrees[i];
    if (entry.kind === 'tree' && entry.ptsDm.length >= 2) {
      const x = entry.ptsDm[0] * 0.1;
      const z = entry.ptsDm[1] * 0.1;
      const h0 = hashPropSeed(entry.osmId, 0);
      const h1 = hashPropSeed(entry.osmId, 1);
      const h2 = hashPropSeed(entry.osmId, 2);
      trees.push({
        x,
        y: sampleLocalTileHeightY(grid, tileSizeM, x, z),
        z,
        scale: 0.8 + h0 * 0.55,
        isPalm: h1 < 0.25,
        rotY: h2 * Math.PI * 2,
        colorIdx: Math.floor(h2 * 5) % 5,
      });
    } else if (entry.kind === 'tree_row' && entry.ptsDm.length >= 4) {
      const count = Math.floor(entry.ptsDm.length / 2);
      let nextDist = 0;
      let accum = 0;
      let localIdx = 0;
      for (let k = 0; k < count - 1; k++) {
        const ax = entry.ptsDm[k * 2] * 0.1;
        const az = entry.ptsDm[k * 2 + 1] * 0.1;
        const bx = entry.ptsDm[(k + 1) * 2] * 0.1;
        const bz = entry.ptsDm[(k + 1) * 2 + 1] * 0.1;
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 0.2) continue;
        while (accum + segLen >= nextDist) {
          const t = Math.max(0, Math.min(1, (nextDist - accum) / segLen));
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const h0 = hashPropSeed(entry.osmId, localIdx * 3);
          const h1 = hashPropSeed(entry.osmId, localIdx * 3 + 1);
          const h2 = hashPropSeed(entry.osmId, localIdx * 3 + 2);
          trees.push({
            x,
            y: sampleLocalTileHeightY(grid, tileSizeM, x, z),
            z,
            scale: 0.8 + h0 * 0.55,
            isPalm: h1 < 0.25,
            rotY: h2 * Math.PI * 2,
            colorIdx: Math.floor(h2 * 5) % 5,
          });
          localIdx++;
          nextDist += TREE_ROW_SPACING_M;
        }
        accum += segLen;
      }
    }
  }

  const streetLamps: TileOrientedPropInstance[] = [];
  const rawLamps = tile.streetLamps ?? [];
  for (let i = 0; i < rawLamps.length; i++) {
    const lp = rawLamps[i];
    const x = lp.xDm * 0.1;
    const z = lp.zDm * 0.1;
    streetLamps.push({
      x,
      y: sampleLocalTileHeightY(grid, tileSizeM, x, z),
      z,
      rotY: findNearestRoadOrientation(x, z, tile.renderRoads, 'toward'),
    });
  }

  const trafficSignals: TileOrientedPropInstance[] = [];
  const rawSignals = tile.trafficSignals ?? [];
  for (let i = 0; i < rawSignals.length; i++) {
    const sg = rawSignals[i];
    const x = sg.xDm * 0.1;
    const z = sg.zDm * 0.1;
    const grdY = sampleLocalTileHeightY(grid, tileSizeM, x, z);
    const y = signalElevContext
      ? resolveTrafficSignalElevationY(x, z, sg.yDm, grdY, tileSizeM, signalElevContext)
      : grdY;
    trafficSignals.push({
      x,
      y,
      z,
      rotY: findNearestRoadOrientation(x, z, tile.renderRoads, 'along'),
    });
  }

  return { trees, streetLamps, trafficSignals };
}

function buildRailGeometryData(
  rail: ReadonlyArray<TileRail>,
  grid: DecodedHeightGrid,
  tileSizeM: number
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  for (let i = 0; i < rail.length; i++) {
    const r = rail[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = Math.floor(pts.length / 2);
    if (n < 2) continue;
    const halfW = r.kind === 'gondola' || r.kind === 'cable_car' ? 0.45 : 3.2;
    for (let k = 0; k < n - 1; k++) {
      const x0 = pts[k * 2] * 0.1;
      const z0 = pts[k * 2 + 1] * 0.1;
      const x1 = pts[(k + 1) * 2] * 0.1;
      const z1 = pts[(k + 1) * 2 + 1] * 0.1;
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const px = (-dz / len) * halfW;
      const pz = (dx / len) * halfW;
      const y0 =
        r.bridge && r.yDm && r.yDm[k] !== undefined
          ? dmToGameY(r.yDm[k])
          : sampleLocalTileHeightY(grid, tileSizeM, x0, z0) + 0.22;
      const y1 =
        r.bridge && r.yDm && r.yDm[k + 1] !== undefined
          ? dmToGameY(r.yDm[k + 1])
          : sampleLocalTileHeightY(grid, tileSizeM, x1, z1) + 0.22;
      pushTri(buf, x0 + px, y0, z0 + pz, x1 + px, y1, z1 + pz, x1 - px, y1, z1 - pz, 0, 1, 0, 0, 0, 0, 1, 1, 1, 0.56, 0.58, 0.62);
      pushTri(buf, x0 + px, y0, z0 + pz, x1 - px, y1, z1 - pz, x0 - px, y0, z0 - pz, 0, 1, 0, 0, 0, 1, 1, 1, 0, 0.56, 0.58, 0.62);
      if (r.bridge) {
        pushTri(buf, x0 - px, y0 - 1.2, z0 - pz, x1 - px, y1 - 1.2, z1 - pz, x1 + px, y1 - 1.2, z1 + pz, 0, -1, 0, 0, 0, 0, 1, 1, 1, 0.44, 0.46, 0.49);
        pushTri(buf, x0 - px, y0 - 1.2, z0 - pz, x1 + px, y1 - 1.2, z1 + pz, x0 + px, y0 - 1.2, z0 + pz, 0, -1, 0, 0, 0, 1, 1, 1, 0, 0.44, 0.46, 0.49);
      }
    }
    if (r.bridge && r.pillarsDm && r.pillarsDm.length >= 2) {
      for (let p = 0; p < r.pillarsDm.length - 1; p += 2) {
        const px = r.pillarsDm[p] * 0.1;
        const pz = r.pillarsDm[p + 1] * 0.1;
        const gy = sampleLocalTileHeightY(grid, tileSizeM, px, pz);
        const h = Math.max(4, 8.0);
        pushBox(buf, px, gy - 1.5, pz, 1.0, h + 1.5, 1.0, 0.62, 0.63, 0.66);
      }
    }
  }
  return finalizeLayerBuf(buf);
}

function pushRotatedBox(
  buf: ArchLayerBuffer,
  cx: number,
  minY: number,
  cz: number,
  tx: number,
  tz: number,
  halfLen: number,
  halfW: number,
  height: number,
  r: number,
  g: number,
  b: number,
  topTint = 1.04,
  sideShade = 0.88
): void {
  const nx = -tz;
  const nz = tx;
  const y0 = minY;
  const y1 = minY + height;

  const p00x = cx - tx * halfLen - nx * halfW;
  const p00z = cz - tz * halfLen - nz * halfW;
  const p10x = cx + tx * halfLen - nx * halfW;
  const p10z = cz + tz * halfLen - nz * halfW;
  const p11x = cx + tx * halfLen + nx * halfW;
  const p11z = cz + tz * halfLen + nz * halfW;
  const p01x = cx - tx * halfLen + nx * halfW;
  const p01z = cz - tz * halfLen + nz * halfW;

  // Top (+Y)
  pushTri(buf, p00x, y1, p00z, p01x, y1, p01z, p11x, y1, p11z, 0, 1, 0, 0, 0, 0, 1, 1, 1, r * topTint, g * topTint, b * topTint);
  pushTri(buf, p00x, y1, p00z, p11x, y1, p11z, p10x, y1, p10z, 0, 1, 0, 0, 0, 1, 1, 1, 0, r * topTint, g * topTint, b * topTint);
  // Side -n
  pushTri(buf, p10x, y0, p10z, p10x, y1, p10z, p00x, y1, p00z, -nx, 0, -nz, 0, 0, 0, 1, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  pushTri(buf, p10x, y0, p10z, p00x, y1, p00z, p00x, y0, p00z, -nx, 0, -nz, 0, 0, 1, 1, 1, 0, r * sideShade, g * sideShade, b * sideShade);
  // Side +n
  pushTri(buf, p01x, y0, p01z, p01x, y1, p01z, p11x, y1, p11z, nx, 0, nz, 0, 0, 0, 1, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  pushTri(buf, p01x, y0, p01z, p11x, y1, p11z, p11x, y0, p11z, nx, 0, nz, 0, 0, 1, 1, 1, 0, r * sideShade, g * sideShade, b * sideShade);
  // End -t
  pushTri(buf, p00x, y0, p00z, p00x, y1, p00z, p01x, y1, p01z, -tx, 0, -tz, 0, 0, 0, 1, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushTri(buf, p00x, y0, p00z, p01x, y1, p01z, p01x, y0, p01z, -tx, 0, -tz, 0, 0, 1, 1, 1, 0, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  // End +t
  pushTri(buf, p11x, y0, p11z, p11x, y1, p11z, p10x, y1, p10z, tx, 0, tz, 0, 0, 0, 1, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushTri(buf, p11x, y0, p11z, p10x, y1, p10z, p10x, y0, p10z, tx, 0, tz, 0, 0, 1, 1, 1, 0, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
}

function buildMetroStationsData(
  pois: ReadonlyArray<TilePoi>,
  rail: ReadonlyArray<TileRail>,
  grid: DecodedHeightGrid,
  tileSizeM: number
): {
  metroStationPlatforms: RawNonIndexedGeometryData | null;
  metroStations: MetroStationPlacement[];
} {
  const stations: MetroStationPlacement[] = [];
  const buf = makeLayerBuf();

  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    if (p.category !== 'metro_station') continue;

    const px = p.xDm * 0.1;
    const pz = p.zDm * 0.1;
    const groundY = sampleLocalTileHeightY(grid, tileSizeM, px, pz);

    // Find nearest non-tunnel rail segment to align platform alongside the line
    let bestDistSq = Infinity;
    let bestTx = 0;
    let bestTz = 1;
    let bestRailX = px;
    let bestRailZ = pz;
    let bestRailY: number | null = null;
    let hasRail = false;

    for (let rIdx = 0; rIdx < rail.length; rIdx++) {
      const r = rail[rIdx];
      if (r.tunnel) continue;
      const isTransit = r.kind !== 'gondola' && r.kind !== 'cable_car';
      const pts = r.ptsDm;
      const n = Math.floor(pts.length / 2);
      for (let k = 0; k < n - 1; k++) {
        const x0 = pts[k * 2] * 0.1;
        const z0 = pts[k * 2 + 1] * 0.1;
        const x1 = pts[(k + 1) * 2] * 0.1;
        const z1 = pts[(k + 1) * 2 + 1] * 0.1;
        const vx = x1 - x0;
        const vz = z1 - z0;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 0.01) continue;
        const t = Math.max(0, Math.min(1, ((px - x0) * vx + (pz - z0) * vz) / lenSq));
        const projX = x0 + t * vx;
        const projZ = z0 + t * vz;
        const dx = px - projX;
        const dz = pz - projZ;
        const dSq = (dx * dx + dz * dz) * (isTransit ? 1 : 4);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          const len = Math.sqrt(lenSq);
          bestTx = vx / len;
          bestTz = vz / len;
          bestRailX = projX;
          bestRailZ = projZ;
          if (r.bridge && r.yDm && r.yDm[k] !== undefined && r.yDm[k + 1] !== undefined) {
            bestRailY = dmToGameY(r.yDm[k] * (1 - t) + r.yDm[k + 1] * t);
          } else {
            bestRailY = null;
          }
          hasRail = true;
        }
      }
    }

    const nx = -bestTz;
    const nz = bestTx;
    let cx = px;
    let cz = pz;
    let trackSide = -1;
    if (hasRail) {
      const signedDist = (px - bestRailX) * nx + (pz - bestRailZ) * nz;
      const absDist = Math.abs(signedDist);
      if (absDist < 5.5) {
        const sign = signedDist < 0 ? -1 : 1;
        cx = bestRailX + nx * sign * 5.8;
        cz = bestRailZ + nz * sign * 5.8;
        trackSide = -sign;
      } else {
        trackSide = signedDist >= 0 ? -1 : 1;
      }
    }

    const deckGroundY = sampleLocalTileHeightY(grid, tileSizeM, cx, cz);
    const deckTopY =
      bestRailY !== null && bestRailY > deckGroundY + 2.5 ? bestRailY + 0.6 : deckGroundY + 8.0;
    const deckBottomY = deckTopY - 0.9;
    const halfLen = 22.0;
    const halfW = 2.5;

    // 1. Concrete elevated deck
    pushRotatedBox(buf, cx, deckBottomY, cz, bestTx, bestTz, halfLen, halfW, 0.9, 0.76, 0.78, 0.80);

    // 2. Metro green trackside safety strip
    const edgeOffset = trackSide * (halfW - 0.25);
    pushRotatedBox(
      buf,
      cx + nx * edgeOffset,
      deckTopY,
      cz + nz * edgeOffset,
      bestTx,
      bestTz,
      halfLen,
      0.22,
      0.18,
      0.10,
      0.56,
      0.32
    );

    // 3. Support pillars down to ground (buried 1.5 m)
    const pillarBaseY = Math.min(groundY, deckGroundY) - 1.5;
    const pillarH = Math.max(2.0, deckBottomY - pillarBaseY);
    for (const along of [-13.0, 13.0]) {
      pushRotatedBox(
        buf,
        cx + bestTx * along,
        pillarBaseY,
        cz + bestTz * along,
        bestTx,
        bestTz,
        1.1,
        1.1,
        pillarH,
        0.64,
        0.66,
        0.70
      );
    }

    // 4. Canopy posts & roof
    const canopyH = 3.6;
    const canopyTopY = deckTopY + canopyH;
    for (const along of [-13.0, -4.3, 4.3, 13.0]) {
      pushRotatedBox(
        buf,
        cx + bestTx * along,
        deckTopY,
        cz + bestTz * along,
        bestTx,
        bestTz,
        0.22,
        0.22,
        canopyH,
        0.34,
        0.38,
        0.43
      );
    }
    pushRotatedBox(buf, cx, canopyTopY, cz, bestTx, bestTz, 17.0, 2.7, 0.35, 0.86, 0.89, 0.92);
    // Metro green fascia strips on both canopy edges
    for (const side of [-1, 1]) {
      pushRotatedBox(
        buf,
        cx + nx * side * 2.68,
        canopyTopY - 0.1,
        cz + nz * side * 2.68,
        bestTx,
        bestTz,
        17.0,
        0.12,
        0.48,
        0.10,
        0.56,
        0.32
      );
    }

    stations.push({
      osmId: p.osmId,
      name: p.name || 'Estación Metro',
      x: cx,
      y: deckTopY,
      groundY: deckGroundY,
      z: cz,
      rotY: Math.atan2(bestTx, bestTz),
      isElevated: true,
    });
  }

  return {
    metroStationPlatforms: finalizeLayerBuf(buf),
    metroStations: stations,
  };
}

function buildingToLocalRing(b: TileBuilding): Array<[number, number]> {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < b.polyDm.length - 1; i += 2) {
    ring.push([b.polyDm[i] * 0.1, b.polyDm[i + 1] * 0.1]);
  }
  return ring;
}

export const MAX_TILE_TRIM_VERTS = 24_000;
const MAX_TILE_TRIM_FLOATS = MAX_TILE_TRIM_VERTS * 3;

function buildBuildingsNearData(
  buildings: ReadonlyArray<TileBuilding>,
  profiles?: ReadonlyArray<ConformedRoadProfile>,
  junctions?: ReadonlyArray<ComputedJunction>,
  tileSizeM = 500
): {
  walls: RawNonIndexedGeometryData | null;
  trim: RawNonIndexedGeometryData | null;
  roofs: RawNonIndexedGeometryData | null;
  windows: RawNonIndexedGeometryData | null;
  clipped: ClippedBuildingEntry[];
} {
  const wallsBuf = makeLayerBuf();
  const trimBuf = makeLayerBuf();
  const roofBuf = makeLayerBuf();
  const winBuf = makeLayerBuf();

  const clipped =
    profiles && junctions
      ? clipBuildingsAgainstRoads(buildings, profiles, junctions, tileSizeM, BUILDING_BURY_DEPTH_M)
      : buildings.map((b): ClippedBuildingEntry => ({
          source: b,
          pieces: [
            {
              ring: ensureCCWXZ(buildingToLocalRing(b)),
              bottomY: dmToGameY(b.baseYdm) - BUILDING_BURY_DEPTH_M,
              isBridgeSpan: false,
            },
          ],
          wasClipped: false,
          wasOmitted: false,
          isBridgeBuilding: false,
        }));

  // Prioritize landmark styles (church, industrial, hospital) and taller buildings
  // when allocating the per-tile architectural trim vertex budget.
  const trimAllowed = new Uint8Array(clipped.length);
  if (clipped.length <= 40) {
    trimAllowed.fill(1);
  } else {
    const candidates: number[] = [];
    for (let i = 0; i < clipped.length; i++) {
      const b = clipped[i].source;
      if (b.floors >= 4 || b.styleCode >= 3) {
        candidates.push(i);
      }
    }
    candidates.sort((ia, ib) => {
      const a = clipped[ia].source;
      const b = clipped[ib].source;
      const pa = (a.styleCode >= 3 ? 100 : 0) + a.floors;
      const pb = (b.styleCode >= 3 ? 100 : 0) + b.floors;
      return pb - pa || ia - ib;
    });
    for (let i = 0; i < candidates.length; i++) {
      trimAllowed[candidates[i]] = 1;
    }
  }

  for (let i = 0; i < clipped.length; i++) {
    const entry = clipped[i];
    if (entry.wasOmitted || entry.pieces.length === 0) continue;
    const b = entry.source;
    const baseGameY = dmToGameY(b.baseYdm);
    const height = Math.max(2.6, b.heightDm * 0.1);
    const topY = baseGameY + height;
    const styleIdx = Math.max(0, Math.min(5, b.styleCode));
    const styleName = STYLE_NAMES[styleIdx];
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const [rr, rg, rb] = STYLE_ROOF_COLORS[styleIdx];

    for (let pi = 0; pi < entry.pieces.length; pi++) {
      const piece = entry.pieces[pi];
      if (piece.ring.length < 3) continue;
      const poly = ensureOutwardPolygonWinding(piece.ring);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < poly.length; k++) {
        const px = poly[k][0];
        const pz = poly[k][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }

      const pieceBotY = piece.bottomY;
      if (topY <= pieceBotY + 0.25) continue;
      const arch = computeBuildingArchSpec(
        String(b.osmId),
        styleName,
        maxX - minX,
        maxZ - minZ,
        height,
        Math.max(1, b.floors)
      );

      const contour: THREE.Vector2[] = [];
      for (let k = 0; k < poly.length; k++) {
        contour.push(new THREE.Vector2(poly[k][0], poly[k][1]));
      }

      const canEmitTrim =
        !piece.isBridgeSpan &&
        arch.isHighDetail &&
        trimAllowed[i] === 1 &&
        trimBuf.pos.length < MAX_TILE_TRIM_FLOATS;

      const winBaseY = piece.isBridgeSpan ? pieceBotY + 0.3 : baseGameY;

      // Extruded walls
      for (let e = 0; e < poly.length; e++) {
        const p0 = poly[e];
        const p1 = poly[(e + 1) % poly.length];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const edgeLen = Math.hypot(dx, dz);
        if (edgeLen < 0.25) continue;
        const nx = dz / edgeLen;
        const nz = -dx / edgeLen;
        const shade = 0.9 + 0.1 * Math.abs(nx);

        pushVerticalQuad(
          wallsBuf,
          p0[0], p0[1],
          p1[0], p1[1],
          pieceBotY,
          topY,
          nx, nz,
          {
            r: wr * shade,
            g: wg * shade,
            b: wb * shade,
            ao0: piece.isBridgeSpan ? 0.92 : 0.72,
            ao1: 1.0,
            u0: 0,
            u1: edgeLen / 4,
            v0: 0,
            v1: (topY - pieceBotY) / 4,
            styleNorm: arch.styleNorm,
            seed: arch.seed,
          }
        );

        if (canEmitTrim && trimBuf.pos.length < MAX_TILE_TRIM_FLOATS) {
          const zocTopY = Math.min(topY - 0.5, baseGameY + 1.55);
          emitEdgeArchitecturalDetails(
            trimBuf,
            p0[0], p0[1],
            p1[0], p1[1],
            nx, nz,
            edgeLen,
            pieceBotY,
            baseGameY,
            topY,
            zocTopY,
            Math.max(1, b.floors),
            arch,
            e,
            wr, wg, wb,
            wr * 0.76, wg * 0.76, wb * 0.78
          );
        }

        // Simple glazed window strip per floor
        const floorCount = Math.min(20, Math.max(1, b.floors));
        if (edgeLen >= 3.2 && height >= 2.8) {
          const floorH = height / floorCount;
          const winCount = Math.max(1, Math.min(8, Math.floor(edgeLen / 3.4)));
          const winW = Math.min(1.5, (edgeLen / winCount) * 0.52);
          const winH = Math.min(1.45, floorH * 0.52);
          for (let f = 0; f < floorCount; f++) {
            const wy0 = baseGameY + f * floorH + floorH * 0.28;
            if (wy0 < winBaseY) continue;
            const wy1 = wy0 + winH;
            if (wy1 > topY - 0.15) continue;
            for (let wIdx = 0; wIdx < winCount; wIdx++) {
              const tCenter = (wIdx + 0.5) / winCount;
              const tHalf = (winW * 0.5) / edgeLen;
              const wx0 = p0[0] + dx * (tCenter - tHalf) + nx * 0.04;
              const wz0 = p0[1] + dz * (tCenter - tHalf) + nz * 0.04;
              const wx1 = p0[0] + dx * (tCenter + tHalf) + nx * 0.04;
              const wz1 = p0[1] + dz * (tCenter + tHalf) + nz * 0.04;
              pushTri(winBuf, wx0, wy0, wz0, wx1, wy0, wz1, wx1, wy1, wz1, nx, 0, nz, 0, 0, 1, 0, 1, 1, 0.78, 0.86, 0.94);
              pushTri(winBuf, wx0, wy0, wz0, wx1, wy1, wz1, wx0, wy1, wz0, nx, 0, nz, 0, 0, 1, 1, 0, 1, 0.78, 0.86, 0.94);
            }
          }
        }
      }

      // Triangulated flat/cap roof (and underside ceiling for bridge-building spans)
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      for (let t = 0; t < tris.length; t++) {
        const [ia, ib, ic] = tris[t];
        const a = contour[ia];
        const bPt = contour[ib];
        const c = contour[ic];
        const crossY = (bPt.x - a.x) * (c.y - a.y) - (bPt.y - a.y) * (c.x - a.x);
        if (crossY <= 0) {
          pushTri(roofBuf, a.x, topY, a.y, bPt.x, topY, bPt.y, c.x, topY, c.y, 0, 1, 0, a.x / 6, a.y / 6, bPt.x / 6, bPt.y / 6, c.x / 6, c.y / 6, rr, rg, rb);
          if (piece.isBridgeSpan) {
            pushTri(wallsBuf, a.x, pieceBotY, a.y, c.x, pieceBotY, c.y, bPt.x, pieceBotY, bPt.y, 0, -1, 0, a.x / 6, a.y / 6, c.x / 6, c.y / 6, bPt.x / 6, bPt.y / 6, wr * 0.72, wg * 0.72, wb * 0.72);
          }
        } else {
          pushTri(roofBuf, a.x, topY, a.y, c.x, topY, c.y, bPt.x, topY, bPt.y, 0, 1, 0, a.x / 6, a.y / 6, c.x / 6, c.y / 6, bPt.x / 6, bPt.y / 6, rr, rg, rb);
          if (piece.isBridgeSpan) {
            pushTri(wallsBuf, a.x, pieceBotY, a.y, bPt.x, pieceBotY, bPt.y, c.x, pieceBotY, c.y, 0, -1, 0, a.x / 6, a.y / 6, bPt.x / 6, bPt.y / 6, c.x / 6, c.y / 6, wr * 0.72, wg * 0.72, wb * 0.72);
          }
        }
      }

      if (
        !piece.isBridgeSpan &&
        arch.hasRooftopDetails &&
        !arch.isPitched &&
        trimBuf.pos.length < MAX_TILE_TRIM_FLOATS
      ) {
        const cx = (minX + maxX) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        const spanW = maxX - minX;
        const spanD = maxZ - minZ;
        if (spanW >= 5 && spanD >= 5) {
          emitRooftopDetails(trimBuf, cx, cz, topY, spanW, spanD, 0, arch, wr, wg, wb);
        }
      }
    }
  }

  return {
    walls: finalizeLayerBuf(wallsBuf, true),
    trim: finalizeLayerBuf(trimBuf),
    roofs: finalizeLayerBuf(roofBuf),
    windows: finalizeLayerBuf(winBuf),
    clipped,
  };
}

function buildBuildingsMidSimpleData(
  buildings: ReadonlyArray<TileBuilding>,
  profiles?: ReadonlyArray<ConformedRoadProfile>,
  junctions?: ReadonlyArray<ComputedJunction>,
  tileSizeM = 500
): RawNonIndexedGeometryData | null {
  const buf = makeLayerBuf();
  const clipped =
    profiles && junctions
      ? clipBuildingsAgainstRoads(buildings, profiles, junctions, tileSizeM, BUILDING_BURY_DEPTH_M)
      : buildings.map((b): ClippedBuildingEntry => ({
          source: b,
          pieces: [
            {
              ring: ensureCCWXZ(buildingToLocalRing(b)),
              bottomY: dmToGameY(b.baseYdm) - BUILDING_BURY_DEPTH_M,
              isBridgeSpan: false,
            },
          ],
          wasClipped: false,
          wasOmitted: false,
          isBridgeBuilding: false,
        }));

  for (let i = 0; i < clipped.length; i++) {
    const entry = clipped[i];
    if (entry.wasOmitted || entry.pieces.length === 0) continue;
    const b = entry.source;
    const baseGameY = dmToGameY(b.baseYdm);
    const topY = baseGameY + Math.max(2.6, b.heightDm * 0.1);
    const styleIdx = Math.max(0, Math.min(5, b.styleCode));
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const [rr, rg, rb] = STYLE_ROOF_COLORS[styleIdx];

    for (let pi = 0; pi < entry.pieces.length; pi++) {
      const piece = entry.pieces[pi];
      const poly = ensureOutwardPolygonWinding(piece.ring);
      if (poly.length < 3) continue;
      const pieceBotY = piece.bottomY;
      if (topY <= pieceBotY + 0.25) continue;

      const contour: THREE.Vector2[] = [];
      for (let k = 0; k < poly.length; k++) {
        contour.push(new THREE.Vector2(poly[k][0], poly[k][1]));
        const p0 = poly[k];
        const p1 = poly[(k + 1) % poly.length];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const len = Math.hypot(dx, dz);
        if (len < 0.25) continue;
        const nx = dz / len;
        const nz = -dx / len;
        const shade = 0.85 + 0.15 * Math.abs(nx);
        pushTri(buf, p0[0], pieceBotY, p0[1], p1[0], pieceBotY, p1[1], p1[0], topY, p1[1], nx, 0, nz, 0, 0, 1, 0, 1, 1, wr * shade, wg * shade, wb * shade);
        pushTri(buf, p0[0], pieceBotY, p0[1], p1[0], topY, p1[1], p0[0], topY, p0[1], nx, 0, nz, 0, 0, 1, 1, 0, 1, wr * shade, wg * shade, wb * shade);
      }

      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      for (let t = 0; t < tris.length; t++) {
        const [ia, ib, ic] = tris[t];
        const a = contour[ia];
        const bPt = contour[ib];
        const c = contour[ic];
        const crossY = (bPt.x - a.x) * (c.y - a.y) - (bPt.y - a.y) * (c.x - a.x);
        if (crossY <= 0) {
          pushTri(buf, a.x, topY, a.y, bPt.x, topY, bPt.y, c.x, topY, c.y, 0, 1, 0, 0, 0, 1, 0, 0, 1, rr, rg, rb);
        } else {
          pushTri(buf, a.x, topY, a.y, c.x, topY, c.y, bPt.x, topY, bPt.y, 0, 1, 0, 0, 0, 0, 1, 1, 0, rr, rg, rb);
        }
      }
    }
  }
  return finalizeLayerBuf(buf);
}

function buildExtraBorderSurfaceMaxY(
  selfTile: TileData,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  roadFields: RoadHeightFields,
  isMidRing: boolean,
  neighborTiles?: NeighborTileData
): Float32Array | null {
  const entries: ReadonlyArray<readonly [TileData | null | undefined, number, number]> = [
    [selfTile, 0, 0],
    [neighborTiles?.north, 0, -tileSizeM],
    [neighborTiles?.south, 0, tileSizeM],
    [neighborTiles?.west, -tileSizeM, 0],
    [neighborTiles?.east, tileSizeM, 0],
    [neighborTiles?.nw, -tileSizeM, -tileSizeM],
    [neighborTiles?.ne, tileSizeM, -tileSizeM],
    [neighborTiles?.sw, -tileSizeM, tileSizeM],
    [neighborTiles?.se, tileSizeM, tileSizeM],
  ];
  const halfTile = tileSizeM * 0.5;
  const tightClearance = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.22 : ROAD_TERRAIN_CLEARANCE_M + 0.12;
  const yOff = isMidRing ? ROAD_UNIFIED_Y_OFFSET_M + ROAD_MID_EXTRA_LIFT_M : ROAD_UNIFIED_Y_OFFSET_M;
  let out: Float32Array | null = null;

  const ensureOut = () => {
    if (!out) {
      out = new Float32Array(srcN * srcN);
      out.fill(Infinity);
    }
    return out;
  };

  for (let ei = 0; ei < entries.length; ei++) {
    const [nt, ox, oz] = entries[ei];
    if (!nt || !nt.renderRoads || nt.renderRoads.length === 0) continue;
    const roads = nt.renderRoads;
    for (let ri = 0; ri < roads.length; ri++) {
      const road = roads[ri];
      if (road.tunnel || road.bridge || road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = road.ptsDm;
      const n = Math.floor(pts.length / 2);
      if (n < 2) continue;
      const halfW = Math.max(2.0, road.widthM * 0.5);
      const pad = halfW + SIDEWALK_WIDTH_M + 0.75;
      const padSq = pad * pad;

      for (let k = 0; k < n - 1; k++) {
        const ax = pts[k * 2] * 0.1 + ox;
        const az = pts[k * 2 + 1] * 0.1 + oz;
        const bx = pts[(k + 1) * 2] * 0.1 + ox;
        const bz = pts[(k + 1) * 2 + 1] * 0.1 + oz;
        const minX = (ax < bx ? ax : bx) - pad;
        const maxX = (ax > bx ? ax : bx) + pad;
        const minZ = (az < bz ? az : bz) - pad;
        const maxZ = (az > bz ? az : bz) + pad;

        // Quick reject if segment bbox doesn't come near any of this tile's 4 borders
        const touchesWest = minX <= -halfTile && maxX >= -halfTile;
        const touchesEast = minX <= halfTile && maxX >= halfTile;
        const touchesNorth = minZ <= -halfTile && maxZ >= -halfTile;
        const touchesSouth = minZ <= halfTile && maxZ >= halfTile;
        if (!touchesWest && !touchesEast && !touchesNorth && !touchesSouth) continue;

        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        const len = Math.sqrt(lenSq);
        const invLenSq = lenSq > 1e-6 ? 1 / lenSq : 0;
        const pxUnit = len > 1e-4 ? -vz / len : 0;
        const pzUnit = len > 1e-4 ? vx / len : 1;

        const checkBorderVert = (r: number, c: number) => {
          const gx = -halfTile + c * spacingM;
          const gz = -halfTile + r * spacingM;
          if (gx < minX || gx > maxX || gz < minZ || gz > maxZ) return;
          let t = invLenSq > 0 ? ((gx - ax) * vx + (gz - az) * vz) * invLenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = ax + vx * t;
          const pz = az + vz * t;
          const dx = gx - px;
          const dz = gz - pz;
          if (dx * dx + dz * dz > padSq) return;
          const hC = sampleRoadHeightFieldY(roadFields, road.roadClass, gx, gz);
          const hL = sampleRoadHeightFieldY(roadFields, road.roadClass, gx + pxUnit * halfW, gz + pzUnit * halfW);
          const hR = sampleRoadHeightFieldY(roadFields, road.roadClass, gx - pxUnit * halfW, gz - pzUnit * halfW);
          const rawSlope = (hL - hR) / Math.max(2.0, halfW * 2);
          const clampedSlope = clamp(rawSlope, -ROAD_MAX_CROSS_SLOPE, ROAD_MAX_CROSS_SLOPE);
          const lowEdgeDrop = Math.abs(clampedSlope) * halfW;
          const surfY = hC - lowEdgeDrop + yOff - tightClearance;
          const arr = ensureOut();
          const idx = r * srcN + c;
          if (surfY < arr[idx]) arr[idx] = surfY;
        };

        if (touchesNorth || touchesSouth) {
          const c0 = Math.max(0, Math.floor((minX + halfTile) / spacingM));
          const c1 = Math.min(srcN - 1, Math.ceil((maxX + halfTile) / spacingM));
          if (touchesNorth) {
            for (let c = c0; c <= c1; c++) checkBorderVert(0, c);
          }
          if (touchesSouth) {
            for (let c = c0; c <= c1; c++) checkBorderVert(srcN - 1, c);
          }
        }
        if (touchesWest || touchesEast) {
          const r0 = Math.max(0, Math.floor((minZ + halfTile) / spacingM));
          const r1 = Math.min(srcN - 1, Math.ceil((maxZ + halfTile) / spacingM));
          if (touchesWest) {
            for (let r = r0; r <= r1; r++) checkBorderVert(r, 0);
          }
          if (touchesEast) {
            for (let r = r0; r <= r1; r++) checkBorderVert(r, srcN - 1);
          }
        }
      }
    }
  }
  return out;
}

/**
 * Harmonizes road edge perpendicular offsets (`perpX/perpZ`, `lOffX/lOffZ`, `rOffX/rOffZ`)
 * and banking heights (`leftYs/rightYs`) at shared tile borders so a road split across
 * two tiles (including a short junction-trimmed stub meeting a full continuation) produces
 * a single symmetric mitered cross-section with 0.00 cm XZ crack.
 */
function harmonizeBorderProfilePerps(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  tile: TileData,
  neighborTiles: NeighborTileData | undefined,
  tileSizeM: number,
  roadFields: RoadHeightFields
): number {
  if (!neighborTiles || profiles.length === 0) return 0;
  const halfTile = tileSizeM * 0.5;
  const borderTol = 1.5;
  const matchTol = 0.4;
  const dirs: Array<keyof NeighborTileData> = [
    'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
  ];

  const isOnBorder = (x: number, z: number): boolean =>
    Math.abs(x) >= halfTile - borderTol || Math.abs(z) >= halfTile - borderTol;

  const findInwardDir = (
    roads: ReadonlyArray<RenderRoad>,
    offsetX: number,
    offsetZ: number,
    ex: number,
    ez: number,
    osmId: number | string | undefined,
    widthM: number,
    forbidDirX?: number,
    forbidDirZ?: number
  ): { ux: number; uz: number } | null => {
    let best: { ux: number; uz: number; dist: number } | null = null;
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (r.tunnel || r.bridge || r.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
      if (Math.abs(r.widthM - widthM) >= 0.05) continue;
      if (osmId !== undefined && r.osmId !== undefined && r.osmId !== osmId) continue;
      const p = r.ptsDm;
      const m = Math.floor(p.length / 2);
      if (m < 2) continue;

      const checkEnd = (atStart: boolean) => {
        const bx = (atStart ? p[0] : p[(m - 1) * 2]) * 0.1 + offsetX;
        const bz = (atStart ? p[1] : p[(m - 1) * 2 + 1]) * 0.1 + offsetZ;
        const d = Math.hypot(bx - ex, bz - ez);
        if (d > matchTol) return;
        let ux = 0;
        let uz = 0;
        if (atStart) {
          for (let k = 1; k < m; k++) {
            const dx = p[k * 2] * 0.1 + offsetX - bx;
            const dz = p[k * 2 + 1] * 0.1 + offsetZ - bz;
            const l = Math.hypot(dx, dz);
            if (l >= 0.5) {
              ux = dx / l;
              uz = dz / l;
              break;
            }
          }
        } else {
          for (let k = m - 2; k >= 0; k--) {
            const dx = p[k * 2] * 0.1 + offsetX - bx;
            const dz = p[k * 2 + 1] * 0.1 + offsetZ - bz;
            const l = Math.hypot(dx, dz);
            if (l >= 0.5) {
              ux = dx / l;
              uz = dz / l;
              break;
            }
          }
        }
        if (ux === 0 && uz === 0) return;
        // Neighbor segment must continue opposite to self inward direction (not fold back).
        if (forbidDirX !== undefined && forbidDirZ !== undefined) {
          if (ux * forbidDirX + uz * forbidDirZ > -0.5) return;
        }
        if (!best || d < best.dist) {
          best = { ux, uz, dist: d };
        }
      };
      checkEnd(true);
      checkEnd(false);
    }
    const found = best as { ux: number; uz: number; dist: number } | null;
    return found ? { ux: found.ux, uz: found.uz } : null;
  };

  let adjusted = 0;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    const bind = bindings[i];
    if (!p || !bind || p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) {
      continue;
    }
    const last = p.count - 1;
    const halfW = Math.max(1.5, p.road.widthM * 0.5);
    let dirty = false;

    const tryEnd = (atStart: boolean) => {
      const idx = atStart ? 0 : last;
      const isRealJ = atStart
        ? Boolean(bind.startJunction && bind.startLeg && (bind.startVirtualDistM ?? 0) === 0)
        : Boolean(bind.endJunction && bind.endLeg && (bind.endVirtualDistM ?? 0) === 0);
      if (isRealJ) return;
      const ex = p.xs[idx];
      const ez = p.zs[idx];
      if (!isOnBorder(ex, ez)) return;

      const selfRaw = findInwardDir(tile.renderRoads, 0, 0, ex, ez, p.road.osmId, p.road.widthM);
      if (!selfRaw) return;

      let nbrRaw: { ux: number; uz: number } | null = null;
      for (let di = 0; di < dirs.length; di++) {
        const nt = neighborTiles[dirs[di]];
        if (!nt) continue;
        const hit = findInwardDir(
          nt.renderRoads,
          nt.centerX - tile.centerX,
          nt.centerZ - tile.centerZ,
          ex,
          ez,
          p.road.osmId,
          p.road.widthM,
          selfRaw.ux,
          selfRaw.uz
        );
        if (hit) {
          nbrRaw = hit;
          break;
        }
      }
      if (!nbrRaw) return;

      // Symmetric miter between self inward dir (uA) and neighbor inward dir (uB):
      // nA = left(uA) = (-uAz, uAx), nB = right(uB) = (uBz, -uBx) -> same side when uA ≈ -uB.
      const nAx = -selfRaw.uz;
      const nAz = selfRaw.ux;
      const nBx = nbrRaw.uz;
      const nBz = -nbrRaw.ux;
      let mx = nAx + nBx;
      let mz = nAz + nBz;
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-4) return;
      mx /= ml;
      mz /= ml;
      if (mx * p.perpX[idx] + mz * p.perpZ[idx] < 0) {
        mx = -mx;
        mz = -mz;
      }
      const denom = Math.abs(mx * nAx + mz * nAz);
      const miterScale = clamp(1 / Math.max(1 / ROAD_MITER_LIMIT, denom), 1.0, ROAD_MITER_LIMIT);
      const wScaled = halfW * miterScale;

      p.perpX[idx] = mx;
      p.perpZ[idx] = mz;
      p.lOffX[idx] = mx * wScaled;
      p.lOffZ[idx] = mz * wScaled;
      p.rOffX[idx] = -mx * wScaled;
      p.rOffZ[idx] = -mz * wScaled;

      const hL = sampleRoadHeightFieldY(roadFields, p.road.roadClass, ex + p.lOffX[idx], ez + p.lOffZ[idx]);
      const hR = sampleRoadHeightFieldY(roadFields, p.road.roadClass, ex + p.rOffX[idx], ez + p.rOffZ[idx]);
      const rawSlope = (hL - hR) / Math.max(2.0, halfW * 2);
      const clampedSlope = clamp(rawSlope, -ROAD_MAX_CROSS_SLOPE, ROAD_MAX_CROSS_SLOPE);
      const bank = clampedSlope * halfW;
      p.leftYs[idx] = p.ys[idx] + bank;
      p.rightYs[idx] = p.ys[idx] - bank;
      dirty = true;
      adjusted++;
    };

    tryEnd(true);
    tryEnd(false);
    if (dirty) recomputeProfileNormals(p);
  }
  return adjusted;
}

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
  experimental = false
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
  const expTunnels: SolveTileTunnelsResult | null = useExp
    ? solveTileTunnelsExperimental({
        tile,
        neighborTiles,
        tileSizeM,
        sampleWorldTerrainY: (wx, wz) =>
          sampleLocalTileHeightY(grid, tileSizeM, wx - tile.centerX, wz - tile.centerZ, neighbors),
      })
    : null;
  const expTunnelGeom: BuildTunnelGeometryResult | null =
    expTunnels && (expTunnels.portalsInTile.length > 0 || expTunnels.profilesTouchingTile.length > 0)
      ? buildTunnelGeometryExperimental({
          portals: expTunnels.portalsInTile,
          profiles: expTunnels.profilesTouchingTile,
          tileCenterX: tile.centerX,
          tileCenterZ: tile.centerZ,
          tileSizeM,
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
  const terrain = terrainClassic ?? buildTileTerrainGeometryDataCore(
    grid,
    finalGradedHeightsY,
    tileSizeM,
    heightSpacingM,
    neighbors,
    hasUrban,
    TERRAIN_NEAR_SAMPLE_STEP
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

/**
 * Merges a 2x2 km LOD supertile's block volumes into a single lightweight geometry payload.
 */
export function buildLodSupertileGeometryData(lod: LodSupertileData): RawNonIndexedGeometryData | null {
  if (lod.volumes.length === 0) return null;
  const buf = makeLayerBuf();
  for (let i = 0; i < lod.volumes.length; i++) {
    const v = lod.volumes[i];
    const styleIdx = Math.max(0, Math.min(5, v.styleCode));
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const cx = v.cxDm * 0.1;
    const cz = v.czDm * 0.1;
    const hw = Math.max(1.0, v.widthDm * 0.05);
    const hd = Math.max(1.0, v.depthDm * 0.05);
    const baseGameY = dmToGameY(v.baseYdm) - BUILDING_BURY_DEPTH_M;
    const h = Math.max(3.0, v.heightDm * 0.1) + BUILDING_BURY_DEPTH_M;
    pushBox(buf, cx, baseGameY, cz, hw, h, hd, wr, wg, wb, 1.0, 0.86);
  }
  return finalizeLayerBuf(buf);
}

/**
 * Creates a Three.js BufferGeometry from a raw indexed payload.
 */
export function createIndexedBufferGeometry(data: RawIndexedGeometryData): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geom.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Creates a Three.js BufferGeometry from a raw non-indexed payload.
 */
export function createNonIndexedBufferGeometry(data: RawNonIndexedGeometryData): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geom.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  if (data.matParams) {
    geom.setAttribute('aMatParams', new THREE.BufferAttribute(data.matParams, 2));
  }
  geom.computeBoundingSphere();
  return geom;
}
