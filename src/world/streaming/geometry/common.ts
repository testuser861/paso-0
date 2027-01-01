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
import type { TileTunnelDiagnostics } from '../tunnelDiagnostics';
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
export { RETAINING_WALL_EXP_TARGET_HEIGHT_M };
export type RoadNetworkMode = 'clasico';

export const SIDEWALK_WIDTH_M = 2.0;
export const BRIDGE_SIDEWALK_WIDTH_M = 0.9;
export const BRIDGE_PARAPET_THICKNESS_M = 0.26;
export const BRIDGE_PARAPET_HEIGHT_M = 0.85;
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
  speciesId?: string;
}

export type AburraLampVariant = 'avenue' | 'cobra' | 'utility' | 'ornamental';

export interface TileOrientedPropInstance {
  x: number;
  y: number;
  z: number;
  rotY: number;
  /** True when mounted on a raised sidewalk curb (uses stepped light pool). */
  hasSidewalk?: boolean;
  /** Longitudinal terrain/road slope gradient dy/dx for tilting ground pools on hills. */
  slopeX?: number;
  /** Longitudinal terrain/road slope gradient dy/dz for tilting ground pools on hills. */
  slopeZ?: number;
  /** Optional Medellín-style pole/luminaire variant for Valle de Aburrá streetlamps. */
  lampVariant?: AburraLampVariant;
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
  unpavedRoads?: RawNonIndexedGeometryData | null;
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
  /** Footpath OSM IDs fully absorbed into parallel host road/bridge sidewalks (no own rendered mesh). */
  absorbedFootpathOsmIds?: number[];
  /** Passive Paso 4A unified road footprint per layer (experimental mode only; not yet used for geometry). */
  plantaUnificada?: PlantaUnificadaResult | null;
  /** Lightweight 3D contour lines for Lab Mode inspection of `plantaUnificada` (experimental mode only). */
  plantaUnificadaDebug?: PlantaUnificadaDebugData | null;
  /** Compact tunnel & depressed-road diagnostics for Lab Mode tunnel captures (experimental mode only). */
  tunnelDiagnostics?: TileTunnelDiagnostics | null;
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
  unpavedRoads?: RawNonIndexedGeometryData | null;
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
export const STYLE_WALL_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.74, 0.38, 0.27], // 0 brick
  [0.91, 0.87, 0.79], // 1 colonial
  [0.78, 0.80, 0.82], // 2 modern
  [0.92, 0.89, 0.82], // 3 church
  [0.62, 0.65, 0.69], // 4 industrial
  [0.88, 0.90, 0.92], // 5 hospital
];

export const STYLE_ROOF_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.58, 0.27, 0.17], // 0 brick clay tile
  [0.62, 0.30, 0.19], // 1 colonial terracotta
  [0.44, 0.46, 0.49], // 2 modern slab
  [0.48, 0.22, 0.16], // 3 church roof
  [0.39, 0.44, 0.48], // 4 industrial zinc
  [0.52, 0.56, 0.60], // 5 hospital roof
];

export const STYLE_NAMES = ['brick', 'colonial', 'modern', 'church', 'industrial', 'hospital'] as const;

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

export function makeLayerBuf(): ArchLayerBuffer {
  return { pos: [], norm: [], uv: [], col: [], matParams: [] };
}

export function finalizeLayerBuf(buf: ArchLayerBuffer, includeMatParams = false): RawNonIndexedGeometryData | null {
  if (buf.pos.length === 0) return null;
  return {
    positions: new Float32Array(buf.pos),
    normals: new Float32Array(buf.norm),
    uvs: new Float32Array(buf.uv),
    colors: new Float32Array(buf.col),
    matParams: includeMatParams && buf.matParams.length > 0 ? new Float32Array(buf.matParams) : undefined,
  };
}

export interface FastLayerBuffer {
  pos: Float32Array;
  norm: Float32Array;
  uv: Float32Array;
  col: Float32Array;
  vCount: number;
}

export function makeFastLayerBuf(initialVerts = 512): FastLayerBuffer {
  const cap = initialVerts > 0 ? initialVerts : 64;
  return {
    pos: new Float32Array(cap * 3),
    norm: new Float32Array(cap * 3),
    uv: new Float32Array(cap * 2),
    col: new Float32Array(cap * 3),
    vCount: 0,
  };
}

export function ensureFastLayerCap(buf: FastLayerBuffer, addVerts: number): void {
  const need = buf.vCount + addVerts;
  const cap = buf.uv.length >>> 1;
  if (need <= cap) return;
  let nextCap = cap > 0 ? cap : 64;
  while (nextCap < need) nextCap *= 2;
  const nPos = new Float32Array(nextCap * 3);
  nPos.set(buf.pos);
  buf.pos = nPos;
  const nNorm = new Float32Array(nextCap * 3);
  nNorm.set(buf.norm);
  buf.norm = nNorm;
  const nUv = new Float32Array(nextCap * 2);
  nUv.set(buf.uv);
  buf.uv = nUv;
  const nCol = new Float32Array(nextCap * 3);
  nCol.set(buf.col);
  buf.col = nCol;
}

export function finalizeFastLayerBuf(buf: FastLayerBuffer): RawNonIndexedGeometryData | null {
  const vc = buf.vCount;
  if (vc === 0) return null;
  const v3 = vc * 3;
  const v2 = vc * 2;
  return {
    positions: buf.pos.slice(0, v3),
    normals: buf.norm.slice(0, v3),
    uvs: buf.uv.slice(0, v2),
    colors: buf.col.slice(0, v3),
  };
}

export function pushFastTri(
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  nx: number, ny: number, nz: number,
  au: number, av: number,
  bu: number, bv: number,
  cu: number, cv: number,
  r: number, g: number, b: number
): void {
  const v = buf.vCount;
  if (v + 3 > (buf.uv.length >>> 1)) ensureFastLayerCap(buf, 3);
  const p = buf.pos;
  const n = buf.norm;
  const u = buf.uv;
  const c = buf.col;
  const i3 = v * 3;
  const i2 = v * 2;
  p[i3] = ax; p[i3 + 1] = ay; p[i3 + 2] = az;
  p[i3 + 3] = bx; p[i3 + 4] = by; p[i3 + 5] = bz;
  p[i3 + 6] = cx; p[i3 + 7] = cy; p[i3 + 8] = cz;
  n[i3] = nx; n[i3 + 1] = ny; n[i3 + 2] = nz;
  n[i3 + 3] = nx; n[i3 + 4] = ny; n[i3 + 5] = nz;
  n[i3 + 6] = nx; n[i3 + 7] = ny; n[i3 + 8] = nz;
  u[i2] = au; u[i2 + 1] = av;
  u[i2 + 2] = bu; u[i2 + 3] = bv;
  u[i2 + 4] = cu; u[i2 + 5] = cv;
  c[i3] = r; c[i3 + 1] = g; c[i3 + 2] = b;
  c[i3 + 3] = r; c[i3 + 4] = g; c[i3 + 5] = b;
  c[i3 + 6] = r; c[i3 + 7] = g; c[i3 + 8] = b;
  buf.vCount = v + 3;
}

export function pushFastTriSmooth(
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
  r: number, g: number, b: number
): void {
  const v = buf.vCount;
  if (v + 3 > (buf.uv.length >>> 1)) ensureFastLayerCap(buf, 3);
  const p = buf.pos;
  const n = buf.norm;
  const u = buf.uv;
  const c = buf.col;
  const i3 = v * 3;
  const i2 = v * 2;
  p[i3] = ax; p[i3 + 1] = ay; p[i3 + 2] = az;
  p[i3 + 3] = bx; p[i3 + 4] = by; p[i3 + 5] = bz;
  p[i3 + 6] = cx; p[i3 + 7] = cy; p[i3 + 8] = cz;
  n[i3] = anx; n[i3 + 1] = any; n[i3 + 2] = anz;
  n[i3 + 3] = bnx; n[i3 + 4] = bny; n[i3 + 5] = bnz;
  n[i3 + 6] = cnx; n[i3 + 7] = cny; n[i3 + 8] = cnz;
  u[i2] = au; u[i2 + 1] = av;
  u[i2 + 2] = bu; u[i2 + 3] = bv;
  u[i2 + 4] = cu; u[i2 + 5] = cv;
  c[i3] = r; c[i3 + 1] = g; c[i3 + 2] = b;
  c[i3 + 3] = r; c[i3 + 4] = g; c[i3 + 5] = b;
  c[i3 + 6] = r; c[i3 + 7] = g; c[i3 + 8] = b;
  buf.vCount = v + 3;
}

export function pushFastBox(
  buf: FastLayerBuffer,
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
  ensureFastLayerCap(buf, 30);
  // Top (+Y)
  pushFastTri(buf, x0, y1, z0, x0, y1, z1, x1, y1, z1, 0, 1, 0, 0, 0, 0, 1, 1, 1, r * topTint, g * topTint, b * topTint);
  pushFastTri(buf, x0, y1, z0, x1, y1, z1, x1, y1, z0, 0, 1, 0, 0, 0, 1, 1, 1, 0, r * topTint, g * topTint, b * topTint);
  // North (-Z)
  pushFastTri(buf, x1, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, 0, 0, 1, 1, 0, 1, r * sideShade, g * sideShade, b * sideShade);
  pushFastTri(buf, x1, y0, z0, x0, y0, z0, x0, y1, z0, 0, 0, -1, 0, 0, 1, 0, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  // South (+Z)
  pushFastTri(buf, x0, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, 0, 0, 1, 1, 0, 1, r * sideShade, g * sideShade, b * sideShade);
  pushFastTri(buf, x0, y0, z1, x1, y0, z1, x1, y1, z1, 0, 0, 1, 0, 0, 1, 0, 1, 1, r * sideShade, g * sideShade, b * sideShade);
  // West (-X)
  pushFastTri(buf, x0, y0, z0, x0, y1, z1, x0, y1, z0, -1, 0, 0, 0, 0, 1, 1, 0, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushFastTri(buf, x0, y0, z0, x0, y0, z1, x0, y1, z1, -1, 0, 0, 0, 0, 1, 0, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  // East (+X)
  pushFastTri(buf, x1, y0, z1, x1, y1, z0, x1, y1, z1, 1, 0, 0, 0, 0, 1, 1, 0, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
  pushFastTri(buf, x1, y0, z1, x1, y0, z0, x1, y1, z0, 1, 0, 0, 0, 0, 1, 0, 1, 1, r * (sideShade * 0.94), g * (sideShade * 0.94), b * (sideShade * 0.94));
}

export function pushFastOrientedQuad(
  buf: FastLayerBuffer,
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
    pushFastTri(buf, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, u0, v0, u1, v0, u1, v1, r, g, b);
    pushFastTri(buf, ax, ay, az, cx, cy, cz, dx, dy, dz, nx, ny, nz, u0, v0, u1, v1, u0, v1, r, g, b);
  } else {
    pushFastTri(buf, ax, ay, az, cx, cy, cz, bx, by, bz, nx, ny, nz, u0, v0, u1, v1, u1, v0, r, g, b);
    pushFastTri(buf, ax, ay, az, dx, dy, dz, cx, cy, cz, nx, ny, nz, u0, v0, u0, v1, u1, v1, r, g, b);
  }
}

export function pushFastWaterTriUp(
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number, au: number, av: number,
  bx: number, by: number, bz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cu: number, cv: number
): void {
  const crossY = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  if (Math.abs(crossY) < 1e-6) return;
  if (crossY <= 0) {
    pushFastTri(buf, ax, ay, az, bx, by, bz, cx, cy, cz, 0, 1, 0, au, av, bu, bv, cu, cv, 1, 1, 1);
  } else {
    pushFastTri(buf, ax, ay, az, cx, cy, cz, bx, by, bz, 0, 1, 0, au, av, cu, cv, bu, bv, 1, 1, 1);
  }
}

export function pushFastTopTriUp(
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number
): void {
  // Geometric normal ny for (B-A)x(C-A) in (x, 0, z) is (bz-az)*(cx-ax) - (bx-ax)*(cz-az)
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  if (Math.abs(ny) < 1e-6) return;
  if (ny >= 0) {
    pushFastTriSmooth(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv, 0.96, 0.94, 0.90);
  } else {
    pushFastTriSmooth(buf, ax, ay, az, anx, any, anz, au, av, cx, cy, cz, cnx, cny, cnz, cu, cv, bx, by, bz, bnx, bny, bnz, bu, bv, 0.96, 0.94, 0.90);
  }
}

export function pushTri(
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

export function pushTriSmooth(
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

export function pushBox(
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
export const WATER_SURFACE_OFFSET_M = 0.22;
export const WATER_CLEARANCE_M = 0.30;

export interface WaterProtectionData {
  /** Per-vertex minimum allowed terrain Y (-Infinity outside 15 m buffer of water polygons). */
  floorY: Float32Array;
  /** Per-vertex mask: 1 if strictly inside a water polygon (keeps exact raw terrain Y). */
  insideMask: Uint8Array;
}

export interface BuildingPolyEntry {
  xs: Float32Array;
  zs: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface ObstacleRoadSegEntry {
  osmId: number;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  padSq: number;
  /** Segment endpoint elevations in game meters (optional for elevation-aware lower-road checks). */
  ya?: number;
  yb?: number;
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
  /** Checks whether a fill/cut talud collides specifically with another vehicular road footprint (ignoring buildings). */
  hitsRoadObstacle?(
    x: number,
    z: number,
    nx: number,
    nz: number,
    diff: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null,
    surfaceY?: number,
    minDropM?: number
  ): boolean;
  /** Checks whether a single point lies inside any building footprint or other road footprint. */
  pointHitsObstacle(
    px: number,
    pz: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null
  ): boolean;
}

export function mergeRawNonIndexedGeometry(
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

export function signedRingAreaXZ(xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): number {
  const n = Math.min(xs.length, zs.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += xs[i] * zs[j] - xs[j] * zs[i];
  }
  return 0.5 * sum;
}

export function pushOrientedQuad(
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

export function pushOrientedWallPrism(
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

export function pushTaperedWingPrism(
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

export function pushWaterTriUp(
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


export function pushTopTriUp(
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


export function pushRotatedBox(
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

export const MAX_TILE_TRIM_VERTS = 14_000;
export const MAX_TILE_TRIM_FLOATS = MAX_TILE_TRIM_VERTS * 3;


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

export function isPlazaParkName(name: string): boolean {
  if (!name) return false;
  const n = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return n.includes('parque principal') || n.includes('plaza');
}

export interface RoadSegMaskEntry {
  osmId: number;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  threshSq: number;
}

export function segsProperlyIntersectXZ(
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
export function isValidSidewalkQuadXZ(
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
