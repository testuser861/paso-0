import * as THREE from 'three';
import ClipperLib from 'clipper-lib';
import {
  clipperDifferencePaths,
  clipperDifferencePolyTree,
  clipperInflatePaths,
  clipperUnionPaths,
} from '../experimental/clipperWasm';
import {
  computeBuildingArchSpec,
  emitEdgeArchitecturalDetails,
  emitRooftopDetails,
  ensureOutwardPolygonWinding,
  pushVerticalQuad,
  type ArchLayerBuffer,
} from '../../../game3d/buildingArchitecture';
import {
  CALLE_130_SUR_PEDESTRIAN_OSM_ID,
  isInsideCalle130SurPedestrianBlock,
} from '../../../game/calle130SurLayout';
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
  computeFootpathSidewalkIntegration,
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
  hasGreenClipObstacleInAABB,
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
  makeFastLayerBuf,
  finalizeFastLayerBuf,
  pushFastTri as pushTri,
  pushFastTriSmooth as pushTriSmooth,
  pushFastBox as pushBox,
  mergeRawNonIndexedGeometry,
  signedRingAreaXZ,
  pushFastOrientedQuad as pushOrientedQuad,
  pushOrientedWallPrism,
  pushTaperedWingPrism,
  pushWaterTriUp,
  pushTopTriUp,
  pushRotatedBox,
  type FastLayerBuffer,
  isPlazaParkName,
  type RoadSegMaskEntry,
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
import { sampleLocalTileHeightY, roadYOffsetForClass } from './terrain';
import { recomputeProfileNormals, buildAllConformedRoadProfiles } from './roadProfiles';
import { pointInPolyXZ, segmentsIntersect2D } from './terrainGrading';
import { isRoadUnpaved, type TileRuralityProfile } from '../rurality';

export const SKIRT_MIN_CLEARANCE_M = 0.05;

/** Narrow streets (< 5.5 m carriageway, e.g. 4 m service lanes or 3.6 m alleys) render as plain unmarked asphalt without painted lines. */
export function isPlainAsphaltRoad(road: { roadClass: number; widthM: number }): boolean {
  return road.widthM < 5.5;
}

export const MULTI_JUNC_PAIR_DIST_M = 6.5;
export const MULTI_JUNC_PAIR_MAX_DY_M = 1.5;
export const MULTI_JUNC_CONNECTOR_MAX_LEN_M = 16.0;
export const MULTI_JUNC_HULL_PAD_M = 0.35;
export const JUNCTION_POCKET_MIN_AREA_M2 = 0.05;
export const JUNCTION_POCKET_MAX_AREA_M2 = 16.0;
export const JUNCTION_POCKET_MAX_INRADIUS_M = 1.6;

export interface MultiJunctionPairHull {
  idA: string;
  idB: string;
  avgY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  hullX: number[];
  hullZ: number[];
}

export interface MultiJunctionComplexInfo {
  hulls: MultiJunctionPairHull[];
  pairedJunctionIds: Set<string>;
}

function convexHull2DXZ(xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): { x: number[]; z: number[] } {
  const n = xs.length;
  if (n < 3) return { x: xs.slice(), z: zs.slice() };
  const idx = new Array<number>(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  idx.sort((a, b) => xs[a] - xs[b] || zs[a] - zs[b]);
  const cross = (o: number, a: number, b: number) =>
    (xs[a] - xs[o]) * (zs[b] - zs[o]) - (zs[a] - zs[o]) * (xs[b] - xs[o]);
  const lower: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = idx[i];
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = idx[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const res = lower.concat(upper);
  return { x: res.map((i) => xs[i]), z: res.map((i) => zs[i]) };
}

function polyMinEdgeDistXZ(a: ComputedJunction, b: ComputedJunction): number {
  const ax = a.polyX, az = a.polyZ, bx = b.polyX, bz = b.polyZ;
  let bestSq = Infinity;
  const checkVertsToEdges = (vx: ReadonlyArray<number>, vz: ReadonlyArray<number>, ex: ReadonlyArray<number>, ez: ReadonlyArray<number>) => {
    const en = ex.length;
    for (let i = 0; i < vx.length; i++) {
      const px = vx[i], pz = vz[i];
      for (let j = 0, k = en - 1; j < en; k = j++) {
        const sx = ex[k], sz = ez[k];
        const dx = ex[j] - sx, dz = ez[j] - sz;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 1e-12 ? ((px - sx) * dx + (pz - sz) * dz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const qx = px - (sx + dx * t), qz = pz - (sz + dz * t);
        const d2 = qx * qx + qz * qz;
        if (d2 < bestSq) bestSq = d2;
      }
    }
  };
  checkVertsToEdges(ax, az, bx, bz);
  checkVertsToEdges(bx, bz, ax, az);
  return Math.sqrt(bestSq);
}

/**
 * Identifies tightly coupled co-level at-grade junction pairs (e.g. acute forks, staggered
 * intersections, split Y-nodes) and builds their pairwise convex hulls so road markings
 * (edge lines, centerlines, crosswalks, stop bars) are suppressed inside the complex until
 * roads emerge cleanly past their connection.
 */
export function computeMultiJunctionPairHulls(
  junctions: ReadonlyArray<ComputedJunction> | null | undefined
): MultiJunctionComplexInfo {
  const hulls: MultiJunctionPairHull[] = [];
  const pairedJunctionIds = new Set<string>();
  if (!junctions || junctions.length < 2) return { hulls, pairedJunctionIds };

  const elig: ComputedJunction[] = [];
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (j.isBridgeDeck || j.polyX.length < 3) continue;
    elig.push(j);
  }
  if (elig.length < 2) return { hulls, pairedJunctionIds };

  for (let i = 0; i < elig.length; i++) {
    const a = elig[i];
    for (let k = i + 1; k < elig.length; k++) {
      const b = elig[k];
      if (Math.abs(a.surfaceY - b.surfaceY) > MULTI_JUNC_PAIR_MAX_DY_M) continue;
      const gx = Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX));
      const gz = Math.max(0, Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ));
      if (Math.hypot(gx, gz) > MULTI_JUNC_PAIR_DIST_M) continue;
      if (polyMinEdgeDistXZ(a, b) > MULTI_JUNC_PAIR_DIST_M) continue;

      const combinedX = a.polyX.concat(b.polyX);
      const combinedZ = a.polyZ.concat(b.polyZ);
      const hull = convexHull2DXZ(combinedX, combinedZ);
      if (hull.x.length < 3) continue;

      hulls.push({
        idA: a.id,
        idB: b.id,
        avgY: 0.5 * (a.surfaceY + b.surfaceY),
        minX: Math.min(a.minX, b.minX),
        maxX: Math.max(a.maxX, b.maxX),
        minZ: Math.min(a.minZ, b.minZ),
        maxZ: Math.max(a.maxZ, b.maxZ),
        hullX: hull.x,
        hullZ: hull.z,
      });
      pairedJunctionIds.add(a.id);
      pairedJunctionIds.add(b.id);
    }
  }
  return { hulls, pairedJunctionIds };
}

export function isPointInAnyMultiJunctionPairHull(
  px: number,
  py: number,
  pz: number,
  hulls: ReadonlyArray<MultiJunctionPairHull>,
  padM = MULTI_JUNC_HULL_PAD_M
): boolean {
  for (let i = 0; i < hulls.length; i++) {
    const h = hulls[i];
    if (px < h.minX - padM || px > h.maxX + padM || pz < h.minZ - padM || pz > h.maxZ + padM) continue;
    if (Math.abs(py - h.avgY) > MULTI_JUNC_PAIR_MAX_DY_M) continue;
    if (pointToPolygonSignedDistXZ(px, pz, h.hullX, h.hullZ) <= padM) return true;
  }
  return false;
}

const ROAD_CLIP_SCALE_MM = 1000;
const ROAD_CLIP_MAX_DY_M = 1.5;
const ROAD_CLIP_SEAM_SNAP_M = 0.04;

function pointInSimplePolyXZ(px: number, pz: number, polyX: ReadonlyArray<number>, polyZ: ReadonlyArray<number>): boolean {
  let inside = false;
  const n = polyX.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyX[i];
    const zi = polyZ[i];
    const xj = polyX[j];
    const zj = polyZ[j];
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function minDistToPolyEdgesXZ(px: number, pz: number, polyX: ReadonlyArray<number>, polyZ: ReadonlyArray<number>): number {
  let bestSq = Infinity;
  const n = polyX.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = polyX[j];
    const az = polyZ[j];
    const vx = polyX[i] - ax;
    const vz = polyZ[i] - az;
    const lenSq = vx * vx + vz * vz;
    let t = lenSq > 1e-12 ? ((px - ax) * vx + (pz - az) * vz) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = px - (ax + vx * t);
    const dz = pz - (az + vz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

function roadTriProperlyOverlapsJunction(
  ax: number, az: number, bx: number, bz: number, cx: number, cz: number,
  j: ComputedJunction
): boolean {
  const px = j.polyX;
  const pz = j.polyZ;
  if (px.length < 3) return false;
  // 1) Any triangle vertex strictly inside junction polygon (> 2 cm deep)
  if (
    pointToPolygonSignedDistXZ(ax, az, px, pz) < -0.02 ||
    pointToPolygonSignedDistXZ(bx, bz, px, pz) < -0.02 ||
    pointToPolygonSignedDistXZ(cx, cz, px, pz) < -0.02
  ) {
    return true;
  }
  // 2) Triangle centroid strictly inside junction polygon (> 2 cm deep)
  const mx = (ax + bx + cx) / 3;
  const mz = (az + bz + cz) / 3;
  if (pointToPolygonSignedDistXZ(mx, mz, px, pz) < -0.02) {
    return true;
  }
  // 3) Any junction polygon vertex strictly inside the triangle (> 2 cm from edges)
  const e0x = bx - ax, e0z = bz - az;
  const e1x = cx - bx, e1z = cz - bz;
  const e2x = ax - cx, e2z = az - cz;
  const area2 = e0x * (cz - az) - e0z * (cx - ax);
  if (Math.abs(area2) > 1e-6) {
    const sgn = area2 > 0 ? 1 : -1;
    const l0 = Math.hypot(e0x, e0z) || 1;
    const l1 = Math.hypot(e1x, e1z) || 1;
    const l2 = Math.hypot(e2x, e2z) || 1;
    for (let i = 0; i < px.length; i++) {
      const vx = px[i];
      const vz = pz[i];
      if (vx < Math.min(ax, bx, cx) || vx > Math.max(ax, bx, cx) || vz < Math.min(az, bz, cz) || vz > Math.max(az, bz, cz)) {
        continue;
      }
      const d0 = ((e0x * (vz - az) - e0z * (vx - ax)) * sgn) / l0;
      const d1 = ((e1x * (vz - bz) - e1z * (vx - bx)) * sgn) / l1;
      const d2 = ((e2x * (vz - cz) - e2z * (vx - cx)) * sgn) / l2;
      if (d0 > 0.02 && d1 > 0.02 && d2 > 0.02) return true;
    }
  }
  // 4) Proper edge-edge intersection between any triangle edge and any junction edge
  const triEdges: ReadonlyArray<readonly [number, number, number, number]> = [
    [ax, az, bx, bz],
    [bx, bz, cx, cz],
    [cx, cz, ax, az],
  ];
  const n = px.length;
  for (let i = 0, k = n - 1; i < n; k = i++) {
    const jx0 = px[k], jz0 = pz[k], jx1 = px[i], jz1 = pz[i];
    for (let e = 0; e < 3; e++) {
      const [tx0, tz0, tx1, tz1] = triEdges[e];
      if (segmentsIntersect2D(tx0, tz0, tx1, tz1, jx0, jz0, jx1, jz1)) {
        // Verify crossing is genuine (not merely sharing a mouth endpoint)
        const d1 = (tx1 - tx0) * (jz0 - tz0) - (tz1 - tz0) * (jx0 - tx0);
        const d2 = (tx1 - tx0) * (jz1 - tz0) - (tz1 - tz0) * (jx1 - tx0);
        const d3 = (jx1 - jx0) * (tz0 - jz0) - (jz1 - jz0) * (tx0 - jx0);
        const d4 = (jx1 - jx0) * (tz1 - jz0) - (jz1 - jz0) * (tx1 - jx0);
        if (((d1 > 1e-4 && d2 < -1e-4) || (d1 < -1e-4 && d2 > 1e-4)) &&
            ((d3 > 1e-4 && d4 < -1e-4) || (d3 < -1e-4 && d4 > 1e-4))) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Clips an at-grade road top triangle against overlapping co-level junction polygons so road
 * ribbons and painted edge lines never slice across intersections (e.g. acute forks).
 * Interpolates normals and UVs barycentrically and snaps clipped seam vertices onto the
 * junction surface plane for watertight, step-free transitions.
 */
export function emitRoadTopTriClippedAgainstJunctions(
  buf: FastLayerBuffer,
  ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
  bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
  rTint: number, gTint: number, bTint: number,
  clipJunctions: ReadonlyArray<ComputedJunction> | null | undefined
): void {
  const pushUpward = (
    p0x: number, p0y: number, p0z: number, n0x: number, n0y: number, n0z: number, u0: number, v0: number,
    p1x: number, p1y: number, p1z: number, n1x: number, n1y: number, n1z: number, u1: number, v1: number,
    p2x: number, p2y: number, p2z: number, n2x: number, n2y: number, n2z: number, u2: number, v2: number
  ) => {
    const e1x = p1x - p0x, e1z = p1z - p0z;
    const e2x = p2x - p0x, e2z = p2z - p0z;
    const ny = e1z * e2x - e1x * e2z;
    if (ny < 0) {
      pushTriSmooth(
        buf,
        p0x, p0y, p0z, n0x, n0y, n0z, u0, v0,
        p2x, p2y, p2z, n2x, n2y, n2z, u2, v2,
        p1x, p1y, p1z, n1x, n1y, n1z, u1, v1,
        rTint, gTint, bTint
      );
    } else {
      pushTriSmooth(
        buf,
        p0x, p0y, p0z, n0x, n0y, n0z, u0, v0,
        p1x, p1y, p1z, n1x, n1y, n1z, u1, v1,
        p2x, p2y, p2z, n2x, n2y, n2z, u2, v2,
        rTint, gTint, bTint
      );
    }
  };

  if (!clipJunctions || clipJunctions.length === 0) {
    pushTriSmooth(
      buf,
      ax, ay, az, anx, any, anz, au, av,
      bx, by, bz, bnx, bny, bnz, bu, bv,
      cx, cy, cz, cnx, cny, cnz, cu, cv,
      rTint, gTint, bTint
    );
    return;
  }

  const tMinX = Math.min(ax, bx, cx);
  const tMaxX = Math.max(ax, bx, cx);
  const tMinZ = Math.min(az, bz, cz);
  const tMaxZ = Math.max(az, bz, cz);
  const midX = (ax + bx + cx) / 3;
  const midY = (ay + by + cy) / 3;
  const midZ = (az + bz + cz) / 3;

  let hits: ComputedJunction[] | null = null;
  for (let ji = 0; ji < clipJunctions.length; ji++) {
    const j = clipJunctions[ji];
    if (j.isBridgeDeck || j.polyX.length < 3) continue;
    if (j.maxX < tMinX || j.minX > tMaxX || j.maxZ < tMinZ || j.minZ > tMaxZ) continue;
    const jY = evalJunctionSurfaceY(j, midX, midZ);
    if (Math.abs(midY - jY) >= ROAD_CLIP_MAX_DY_M) continue;
    if (!roadTriProperlyOverlapsJunction(ax, az, bx, bz, cx, cz, j)) continue;
    if (!hits) hits = [];
    hits.push(j);
  }

  const snapYToCoLevelJunctions = (vx: number, vy: number, vz: number, list: ReadonlyArray<ComputedJunction>): number => {
    let bestEdgeD = ROAD_CLIP_SEAM_SNAP_M;
    let outY = vy;
    for (let hi = 0; hi < list.length; hi++) {
      const j = list[hi];
      if (j.isBridgeDeck || j.polyX.length < 3) continue;
      if (vx < j.minX - ROAD_CLIP_SEAM_SNAP_M || vx > j.maxX + ROAD_CLIP_SEAM_SNAP_M || vz < j.minZ - ROAD_CLIP_SEAM_SNAP_M || vz > j.maxZ + ROAD_CLIP_SEAM_SNAP_M) continue;
      const d = minDistToPolyEdgesXZ(vx, vz, j.polyX, j.polyZ);
      if (d < bestEdgeD) {
        const jY = evalJunctionSurfaceY(j, vx, vz);
        if (Math.abs(vy - jY) < ROAD_CLIP_MAX_DY_M) {
          bestEdgeD = d;
          outY = jY;
        }
      }
    }
    return outY;
  };

  if (!hits) {
    const say = snapYToCoLevelJunctions(ax, ay, az, clipJunctions);
    const sby = snapYToCoLevelJunctions(bx, by, bz, clipJunctions);
    const scy = snapYToCoLevelJunctions(cx, cy, cz, clipJunctions);
    pushTriSmooth(
      buf,
      ax, say, az, anx, any, anz, au, av,
      bx, sby, bz, bnx, bny, bnz, bu, bv,
      cx, scy, cz, cnx, cny, cnz, cu, cv,
      rTint, gTint, bTint
    );
    return;
  }

  const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(denom) < 1e-8) return;
  const invDenom = 1 / denom;

  const toMm = (x: number, z: number) => ({
    X: Math.round((x - tMinX) * ROAD_CLIP_SCALE_MM),
    Y: Math.round((z - tMinZ) * ROAD_CLIP_SCALE_MM),
  });
  const subj = [toMm(ax, az), toMm(bx, bz), toMm(cx, cz)];
  if (!ClipperLib.Clipper.Orientation(subj)) subj.reverse();
  const clipPaths: Array<Array<{ X: number; Y: number }>> = [];
  for (let hi = 0; hi < hits.length; hi++) {
    const j = hits[hi];
    const cp = new Array<{ X: number; Y: number }>(j.polyX.length);
    for (let k = 0; k < j.polyX.length; k++) {
      cp[k] = toMm(j.polyX[k], j.polyZ[k]);
    }
    if (!ClipperLib.Clipper.Orientation(cp)) cp.reverse();
    clipPaths.push(cp);
  }

  const diffPolys = clipperDifferencePolyTree([subj], clipPaths, 0, 0);
  if (diffPolys.length === 0) return;

  const evalVert = (vx: number, vz: number) => {
    const w0 = ((bz - cz) * (vx - cx) + (cx - bx) * (vz - cz)) * invDenom;
    const w1 = ((cz - az) * (vx - cx) + (ax - cx) * (vz - cz)) * invDenom;
    const w2 = 1 - w0 - w1;
    let y = w0 * ay + w1 * by + w2 * cy;
    let nx = w0 * anx + w1 * bnx + w2 * cnx;
    let ny = w0 * any + w1 * bny + w2 * cny;
    let nz = w0 * anz + w1 * bnz + w2 * cnz;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;
    const u = w0 * au + w1 * bu + w2 * cu;
    const v = w0 * av + w1 * bv + w2 * cv;
    // Snap seam vertices sitting on ANY co-level junction boundary (both subtracted hits and abutting mouths)
    y = snapYToCoLevelJunctions(vx, y, vz, clipJunctions);
    return { x: vx, y, z: vz, nx, ny, nz, u, v };
  };

  for (let pi = 0; pi < diffPolys.length; pi++) {
    const dp = diffPolys[pi];
    const outerClean = ClipperLib.Clipper.CleanPolygon(dp.outer, 5); // 5 mm
    if (outerClean.length < 3) continue;
    const outerAreaMm2 = Math.abs(ClipperLib.Clipper.Area(outerClean));
    if (outerAreaMm2 < 2000) continue; // skip < 0.002 m² slivers

    const outerPts: THREE.Vector2[] = new Array(outerClean.length);
    const allPts: Array<{ x: number; z: number }> = new Array(outerClean.length);
    for (let k = 0; k < outerClean.length; k++) {
      const vx = outerClean[k].X / ROAD_CLIP_SCALE_MM + tMinX;
      const vz = outerClean[k].Y / ROAD_CLIP_SCALE_MM + tMinZ;
      outerPts[k] = new THREE.Vector2(vx, vz);
      allPts[k] = { x: vx, z: vz };
    }
    const holeContours: THREE.Vector2[][] = [];
    for (let h = 0; h < dp.holes.length; h++) {
      const hc = ClipperLib.Clipper.CleanPolygon(dp.holes[h], 5);
      if (hc.length < 3) continue;
      const hVec: THREE.Vector2[] = new Array(hc.length);
      for (let k = 0; k < hc.length; k++) {
        const vx = hc[k].X / ROAD_CLIP_SCALE_MM + tMinX;
        const vz = hc[k].Y / ROAD_CLIP_SCALE_MM + tMinZ;
        hVec[k] = new THREE.Vector2(vx, vz);
        allPts.push({ x: vx, z: vz });
      }
      holeContours.push(hVec);
    }
    const tris = THREE.ShapeUtils.triangulateShape(outerPts, holeContours);
    const verts = allPts.map((pt) => evalVert(pt.x, pt.z));
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      const v0 = verts[i0];
      const v1 = verts[i1];
      const v2 = verts[i2];
      const area2 = (v1.x - v0.x) * (v2.z - v0.z) - (v1.z - v0.z) * (v2.x - v0.x);
      if (Math.abs(area2) < 1e-4) continue;
      pushUpward(
        v0.x, v0.y, v0.z, v0.nx, v0.ny, v0.nz, v0.u, v0.v,
        v1.x, v1.y, v1.z, v1.nx, v1.ny, v1.nz, v1.u, v1.v,
        v2.x, v2.y, v2.z, v2.nx, v2.ny, v2.nz, v2.u, v2.v
      );
    }
  }
}

export function appendConformedRoadRibbon(
  buf: FastLayerBuffer,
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
  bridgeSidewalkBuf?: FastLayerBuffer | null,
  bridgeConcreteBuf?: FastLayerBuffer | null,
  bridgeMarkingsBuf?: FastLayerBuffer | null,
  bridgeJoinedStart = false,
  bridgeJoinedEnd = false,
  smoothSkirts = false,
  shoulderTrisOut?: number[],
  shoulderMetaOut?: number[],
  tileCenterX?: number,
  tileCenterZ?: number,
  clipJunctions?: ReadonlyArray<ComputedJunction> | null,
  plainBuf?: FastLayerBuffer | null,
  segPlainMask?: Uint8Array | null,
  leftBridgeSwW?: Float32Array | null,
  rightBridgeSwW?: Float32Array | null
): void {
  const { road, isBridge, halfW, count, xs, zs, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, leftYs, rightYs, dists, nxs, nys, nzs } = prof;
  // Pre-filter co-level at-grade junctions whose bbox overlaps this profile
  let profClipJunctions: ComputedJunction[] | null = null;
  if (!isBridge && road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && clipJunctions && clipJunctions.length > 0 && count >= 2) {
    let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
    const pad = halfW + 1.0;
    for (let k = 0; k < count; k++) {
      const px = xs[k], pz = zs[k];
      if (px < pMinX) pMinX = px;
      if (px > pMaxX) pMaxX = px;
      if (pz < pMinZ) pMinZ = pz;
      if (pz > pMaxZ) pMaxZ = pz;
    }
    pMinX -= pad; pMaxX += pad; pMinZ -= pad; pMaxZ += pad;
    for (let ji = 0; ji < clipJunctions.length; ji++) {
      const j = clipJunctions[ji];
      if (j.isBridgeDeck || j.polyX.length < 3) continue;
      if (j.maxX < pMinX || j.minX > pMaxX || j.maxZ < pMinZ || j.minZ > pMaxZ) continue;
      if (!profClipJunctions) profClipJunctions = [];
      profClipJunctions.push(j);
    }
  }
  const tint = road.roadClass <= 1 ? 0.94 : road.roadClass === 5 ? 1.18 : 1.0;
  const skirtTint = tint * 0.76;
  const shoulderMetaByte = (0 & 3) | ((Math.max(0, Math.min(7, road.roadClass)) & 7) << 2);
  const pushShoulderCollisionTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number
  ) => {
    if (!shoulderTrisOut || !shoulderMetaOut) return;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const ny = e1z * e2x - e1x * e2z;
    if (ny >= 0) {
      shoulderTrisOut.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    } else {
      shoulderTrisOut.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    }
    shoulderMetaOut.push(shoulderMetaByte);
  };
  const terrainGrid = gradedGrid ?? grid;
  const hasStartJ = Boolean(binding?.startJunction && binding?.startLeg);
  const hasEndJ = Boolean(binding?.endJunction && binding?.endLeg);
  const clipPedestrian = !isBridge && road.roadClass > MAX_VEHICULAR_ROAD_CLASS && pedClipFn != null;

  // Anchor asphalt uv.v phase to canonical world border coordinates so dashed centerlines
  // and road grain continue seamlessly across tile borders (frac(vA) === frac(vB)).
  let uvShiftStart = 0;
  let uvShiftDelta = 0;
  const totalRoadDist = count >= 2 ? dists[count - 1] : 0;
  if (tileCenterX !== undefined && tileCenterZ !== undefined && count >= 2) {
    const halfTile = tileSizeM * 0.5;
    const borderTol = 1.5;
    const wrapHalf = (val: number): number => val - Math.round(val);
    const computeBorderVShift = (idx: number): number | null => {
      const lx = xs[idx];
      const lz = zs[idx];
      const absX = Math.abs(lx);
      const absZ = Math.abs(lz);
      if (absX < halfTile - borderTol && absZ < halfTile - borderTol) return null;
      const other = idx === 0 ? 1 : count - 2;
      const dx = idx === 0 ? xs[other] - lx : lx - xs[other];
      const dz = idx === 0 ? zs[other] - lz : lz - zs[other];
      const useZAxis = absZ >= absX;
      const worldCoord = useZAxis ? tileCenterZ + lz : tileCenterX + lx;
      const dirSign = (useZAxis ? dz : dx) >= 0 ? 1 : -1;
      const vTarget = (dirSign * worldCoord) / 10;
      return wrapHalf(vTarget - dists[idx] / 10);
    };
    const sStart = computeBorderVShift(0);
    const sEnd = computeBorderVShift(count - 1);
    if (sStart !== null && sEnd !== null) {
      uvShiftStart = sStart;
      uvShiftDelta = wrapHalf(sEnd - sStart);
    } else if (sStart !== null) {
      uvShiftStart = sStart;
    } else if (sEnd !== null) {
      uvShiftStart = sEnd;
    }
  }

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

    const vShift0 = totalRoadDist > 1e-4 ? uvShiftStart + uvShiftDelta * (dists[i] / totalRoadDist) : uvShiftStart;
    const vShift1 = totalRoadDist > 1e-4 ? uvShiftStart + uvShiftDelta * (dists[i + 1] / totalRoadDist) : uvShiftStart;
    const v0 = dists[i] / 10 + vShift0;
    const v1 = dists[i + 1] / 10 + vShift1;

    const n0x = nxs[i];
    const n0y = nys[i];
    const n0z = nzs[i];
    const n1x = nxs[i + 1];
    const n1y = nys[i + 1];
    const n1z = nzs[i + 1];

    // Route segments inside multi-junction complexes to plain unmarked asphalt (exact same material as junctions)
    const segBuf = plainBuf && segPlainMask && segPlainMask[i] === 1 ? plainBuf : buf;

    // Continuous mitered road deck with smooth slope-aligned normals (clipped cleanly against overlapping junctions)
    if (profClipJunctions) {
      emitRoadTopTriClippedAgainstJunctions(
        segBuf,
        lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
        lx1, ly1, lz1, n1x, n1y, n1z, 0, v1,
        rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
        tint, tint, tint,
        profClipJunctions
      );
      emitRoadTopTriClippedAgainstJunctions(
        segBuf,
        lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
        rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
        rx0, ry0, rz0, n0x, n0y, n0z, 1, v0,
        tint, tint, tint,
        profClipJunctions
      );
    } else {
      pushTriSmooth(
        segBuf,
        lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
        lx1, ly1, lz1, n1x, n1y, n1z, 0, v1,
        rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
        tint, tint, tint
      );
      pushTriSmooth(
        segBuf,
        lx0, ly0, lz0, n0x, n0y, n0z, 0, v0,
        rx1, ry1, rz1, n1x, n1y, n1z, 1, v1,
        rx0, ry0, rz0, n0x, n0y, n0z, 1, v0,
        tint, tint, tint
      );
    }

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
      const baseBridgeSwW = road.roadClass >= 1 && road.roadClass <= 3 ? BRIDGE_SIDEWALK_WIDTH_M : 0.0;
      const lSwW0 = leftBridgeSwW ? leftBridgeSwW[i] : baseBridgeSwW;
      const lSwW1 = leftBridgeSwW ? leftBridgeSwW[i + 1] : baseBridgeSwW;
      const rSwW0 = rightBridgeSwW ? rightBridgeSwW[i] : baseBridgeSwW;
      const rSwW1 = rightBridgeSwW ? rightBridgeSwW[i + 1] : baseBridgeSwW;
      const parapetThick = BRIDGE_PARAPET_THICKNESS_M;
      const parapetH = BRIDGE_PARAPET_HEIGHT_M;
      const lswX0 = lx0 + perpX[i] * lSwW0;
      const lswZ0 = lz0 + perpZ[i] * lSwW0;
      const lswX1 = lx1 + perpX[i + 1] * lSwW1;
      const lswZ1 = lz1 + perpZ[i + 1] * lSwW1;
      const rswX0 = rx0 - perpX[i] * rSwW0;
      const rswZ0 = rz0 - perpZ[i] * rSwW0;
      const rswX1 = rx1 - perpX[i + 1] * rSwW1;
      const rswZ1 = rz1 - perpZ[i + 1] * rSwW1;
      const lpOutX0 = lswX0 + perpX[i] * parapetThick;
      const lpOutZ0 = lswZ0 + perpZ[i] * parapetThick;
      const lpOutX1 = lswX1 + perpX[i + 1] * parapetThick;
      const lpOutZ1 = lswZ1 + perpZ[i + 1] * parapetThick;
      const rpOutX0 = rswX0 - perpX[i] * parapetThick;
      const rpOutZ0 = rswZ0 - perpZ[i] * parapetThick;
      const rpOutX1 = rswX1 - perpX[i + 1] * parapetThick;
      const rpOutZ1 = rswZ1 - perpZ[i + 1] * parapetThick;

      // Painted lane markings on bridge deck (white edge lines + yellow dashed centerline) — skipped on narrow or unpaved roads
      if (bridgeMarkingsBuf && !road.unpaved && !isPlainAsphaltRoad(road) && road.roadClass <= MAX_VEHICULAR_ROAD_CLASS && halfW >= 2.2) {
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
      const hasAnyBridgeSw = lSwW0 > 0 || lSwW1 > 0 || rSwW0 > 0 || rSwW1 > 0;
      const curbH = hasAnyBridgeSw ? SIDEWALK_CURB_HEIGHT_M : 0.0;
      const swV0 = smoothSkirts ? dists[i] / 4 : v0;
      const swV1 = smoothSkirts ? dists[i + 1] / 4 : v1;
      const swOuterUL0 = smoothSkirts ? 0.5 * (lSwW0 / SIDEWALK_WIDTH_M) : 0.45;
      const swOuterUL1 = smoothSkirts ? 0.5 * (lSwW1 / SIDEWALK_WIDTH_M) : 0.45;
      const swOuterUR0 = smoothSkirts ? 0.5 * (rSwW0 / SIDEWALK_WIDTH_M) : 0.45;
      const swOuterUR1 = smoothSkirts ? 0.5 * (rSwW1 / SIDEWALK_WIDTH_M) : 0.45;
      const swR = smoothSkirts ? 0.96 : 0.94;
      const swG = smoothSkirts ? 0.94 : 0.92;
      const swB = smoothSkirts ? 0.90 : 0.88;
      if (hasAnyBridgeSw) {
        if (!skipLeftSwP && (lSwW0 > 0 || lSwW1 > 0)) {
          pushTri(swOut, lswX0, ly0 + curbH, lswZ0, lswX1, ly1 + curbH, lswZ1, lx1, ly1 + curbH, lz1, 0, 1, 0, 0, swV0, 0, swV1, swOuterUL1, swV1, swR, swG, swB);
          pushTri(swOut, lswX0, ly0 + curbH, lswZ0, lx1, ly1 + curbH, lz1, lx0, ly0 + curbH, lz0, 0, 1, 0, 0, swV0, swOuterUL1, swV1, swOuterUL0, swV0, swR, swG, swB);
          pushTri(swOut, lx0, ly0, lz0, lx1, ly1 + curbH, lz1, lx1, ly1, lz1, -pnX, 0, -pnZ, 0, swV0, 0, swV1, 0.1, swV1, 0.78, 0.76, 0.73);
          pushTri(swOut, lx0, ly0, lz0, lx0, ly0 + curbH, lz0, lx1, ly1 + curbH, lz1, -pnX, 0, -pnZ, 0, swV0, 0.1, swV0, 0.1, swV1, 0.78, 0.76, 0.73);
        }
        if (!skipRightSwP && (rSwW0 > 0 || rSwW1 > 0)) {
          pushTri(swOut, rx0, ry0 + curbH, rz0, rx1, ry1 + curbH, rz1, rswX1, ry1 + curbH, rswZ1, 0, 1, 0, 0, swV0, 0, swV1, swOuterUR1, swV1, swR, swG, swB);
          pushTri(swOut, rx0, ry0 + curbH, rz0, rswX1, ry1 + curbH, rswZ1, rswX0, ry0 + curbH, rswZ0, 0, 1, 0, 0, swV0, swOuterUR1, swV1, swOuterUR0, swV0, swR, swG, swB);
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
      const edgeInCoLevelJunc = (ex: number, ey: number, ez: number): boolean => {
        if (!profClipJunctions) return false;
        for (let ji = 0; ji < profClipJunctions.length; ji++) {
          const j = profClipJunctions[ji];
          if (ex < j.minX || ex > j.maxX || ez < j.minZ || ez > j.maxZ) continue;
          if (!pointInSimplePolyXZ(ex, ez, j.polyX, j.polyZ)) continue;
          if (Math.abs(ey - evalJunctionSurfaceY(j, ex, ez)) < ROAD_CLIP_MAX_DY_M) return true;
        }
        return false;
      };
      const leftInJunc = edgeInCoLevelJunc(0.5 * (lx0 + lx1), 0.5 * (ly0 + ly1), 0.5 * (lz0 + lz1));
      const rightInJunc = edgeInCoLevelJunc(0.5 * (rx0 + rx1), 0.5 * (ry0 + ry1), 0.5 * (rz0 + rz1));
      const skipTouchJ = !smoothSkirts && touchJ;
      const skirtDropM = smoothSkirts ? Math.max(ROAD_SKIRT_DROP_M, 2.5) : ROAD_SKIRT_DROP_M;
      const emitLeftSkirt =
        !skipTouchJ && !leftNearWall && !leftInt && !leftInJunc && (ly0 - tL0 > SKIRT_MIN_CLEARANCE_M || ly1 - tL1 > SKIRT_MIN_CLEARANCE_M);
      const emitRightSkirt =
        !skipTouchJ && !rightNearWall && !rightInt && !rightInJunc && (ry0 - tR0 > SKIRT_MIN_CLEARANCE_M || ry1 - tR1 > SKIRT_MIN_CLEARANCE_M);

      if (emitLeftSkirt) {
        const lsy0 = Math.max(ly0 - skirtDropM, Math.min(ly0 - 0.05, tL0 - 0.15));
        const lsy1 = Math.max(ly1 - skirtDropM, Math.min(ly1 - 0.05, tL1 - 0.15));
        if (swPad === 0) {
          const lsx0 = lx0 + perpX[i] * ROAD_SKIRT_WIDTH_M;
          const lsz0 = lz0 + perpZ[i] * ROAD_SKIRT_WIDTH_M;
          const lsx1 = lx1 + perpX[i + 1] * ROAD_SKIRT_WIDTH_M;
          const lsz1 = lz1 + perpZ[i + 1] * ROAD_SKIRT_WIDTH_M;
          // Flat drivable asphalt shoulder (unmarked UV region outside left white edge line at u≈0.039)
          pushTriSmooth(segBuf, lsx0, ly0, lsz0, n0x, n0y, n0z, 0.005, v0, lsx1, ly1, lsz1, n1x, n1y, n1z, 0.005, v1, lx1, ly1, lz1, n1x, n1y, n1z, 0.022, v1, tint, tint, tint);
          pushTriSmooth(segBuf, lsx0, ly0, lsz0, n0x, n0y, n0z, 0.005, v0, lx1, ly1, lz1, n1x, n1y, n1z, 0.022, v1, lx0, ly0, lz0, n0x, n0y, n0z, 0.022, v0, tint, tint, tint);
          pushShoulderCollisionTri(lsx0, ly0, lsz0, lsx1, ly1, lsz1, lx1, ly1, lz1);
          pushShoulderCollisionTri(lsx0, ly0, lsz0, lx1, ly1, lz1, lx0, ly0, lz0);
          // Vertical outer drop lip into terrain (prevents floating edges without creating a diagonal bevel)
          pushTri(segBuf, lsx0, lsy0, lsz0, lsx1, lsy1, lsz1, lsx1, ly1, lsz1, perpX[i], 0, perpZ[i], 0.005, v0, 0.005, v1, 0.022, v1, skirtTint, skirtTint, skirtTint);
          pushTri(segBuf, lsx0, lsy0, lsz0, lsx1, ly1, lsz1, lsx0, ly0, lsz0, perpX[i], 0, perpZ[i], 0.005, v0, 0.022, v1, 0.022, v0, skirtTint, skirtTint, skirtTint);
        } else {
          // Road has a raised sidewalk flush at the curb: drop straight down at (lx, lz) so zero asphalt clips through the sidewalk.
          pushTri(segBuf, lx0, lsy0, lz0, lx1, lsy1, lz1, lx1, ly1, lz1, perpX[i], 0, perpZ[i], 0.005, v0, 0.005, v1, 0.022, v1, skirtTint, skirtTint, skirtTint);
          pushTri(segBuf, lx0, lsy0, lz0, lx1, ly1, lz1, lx0, ly0, lz0, perpX[i], 0, perpZ[i], 0.005, v0, 0.022, v1, 0.022, v0, skirtTint, skirtTint, skirtTint);
        }
      }

      if (emitRightSkirt) {
        const rsy0 = Math.max(ry0 - skirtDropM, Math.min(ry0 - 0.05, tR0 - 0.15));
        const rsy1 = Math.max(ry1 - skirtDropM, Math.min(ry1 - 0.05, tR1 - 0.15));
        if (swPad === 0) {
          const rsx0 = rx0 - perpX[i] * ROAD_SKIRT_WIDTH_M;
          const rsz0 = rz0 - perpZ[i] * ROAD_SKIRT_WIDTH_M;
          const rsx1 = rx1 - perpX[i + 1] * ROAD_SKIRT_WIDTH_M;
          const rsz1 = rz1 - perpZ[i + 1] * ROAD_SKIRT_WIDTH_M;
          // Flat drivable asphalt shoulder (unmarked UV region outside right white edge line at u≈0.947)
          pushTriSmooth(segBuf, rx0, ry0, rz0, n0x, n0y, n0z, 0.978, v0, rx1, ry1, rz1, n1x, n1y, n1z, 0.978, v1, rsx1, ry1, rsz1, n1x, n1y, n1z, 0.995, v1, tint, tint, tint);
          pushTriSmooth(segBuf, rx0, ry0, rz0, n0x, n0y, n0z, 0.978, v0, rsx1, ry1, rsz1, n1x, n1y, n1z, 0.995, v1, rsx0, ry0, rsz0, n0x, n0y, n0z, 0.995, v0, tint, tint, tint);
          pushShoulderCollisionTri(rx0, ry0, rz0, rx1, ry1, rz1, rsx1, ry1, rsz1);
          pushShoulderCollisionTri(rx0, ry0, rz0, rsx1, ry1, rsz1, rsx0, ry0, rsz0);
          // Vertical outer drop lip into terrain (prevents floating edges without creating a diagonal bevel)
          pushTri(segBuf, rsx0, ry0, rsz0, rsx1, ry1, rsz1, rsx1, rsy1, rsz1, -perpX[i], 0, -perpZ[i], 0.978, v0, 0.978, v1, 0.995, v1, skirtTint, skirtTint, skirtTint);
          pushTri(segBuf, rsx0, ry0, rsz0, rsx1, rsy1, rsz1, rsx0, rsy0, rsz0, -perpX[i], 0, -perpZ[i], 0.978, v0, 0.995, v1, 0.995, v0, skirtTint, skirtTint, skirtTint);
        } else {
          // Road has a raised sidewalk flush at the curb: drop straight down at (rx, rz) so zero asphalt clips through the sidewalk.
          pushTri(segBuf, rx0, ry0, rz0, rx1, ry1, rz1, rx1, rsy1, rz1, -perpX[i], 0, -perpZ[i], 0.978, v0, 0.978, v1, 0.995, v1, skirtTint, skirtTint, skirtTint);
          pushTri(segBuf, rx0, ry0, rz0, rx1, rsy1, rz1, rx0, rsy0, rz0, -perpX[i], 0, -perpZ[i], 0.978, v0, 0.995, v1, 0.995, v0, skirtTint, skirtTint, skirtTint);
        }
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

export function buildPedestrianClipChecker(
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

export function buildPlazaPolygonChecker(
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

export const FOOTPATH_LIFT_M = 0.03;

const DRAPE_STRIDE = 7; // x, z, u, v, nx, ny, nz
const DRAPE_MAX_VERTS = 24;
const _drapeA = new Float64Array(DRAPE_MAX_VERTS * DRAPE_STRIDE);
const _drapeB = new Float64Array(DRAPE_MAX_VERTS * DRAPE_STRIDE);
const _drapeC = new Float64Array(DRAPE_MAX_VERTS * DRAPE_STRIDE);
const _drapeD = new Float64Array(DRAPE_MAX_VERTS * DRAPE_STRIDE);

/**
 * Clips a convex polygon in `src` (stride 7: x,z,u,v,nx,ny,nz) against half-plane
 * `a*x + b*z + c >= 0`, writing the result into `dst` and returning vertex count.
 */
function clipPolyHalfPlane(
  src: Float64Array,
  srcCount: number,
  dst: Float64Array,
  a: number,
  b: number,
  c: number
): number {
  if (srcCount < 3) return 0;
  let outCount = 0;
  const eps = 1e-9;
  let pi = (srcCount - 1) * DRAPE_STRIDE;
  let px = src[pi];
  let pz = src[pi + 1];
  let pd = a * px + b * pz + c;
  let pIn = pd >= -eps;

  for (let i = 0; i < srcCount; i++) {
    const ci = i * DRAPE_STRIDE;
    const cx = src[ci];
    const cz = src[ci + 1];
    const cd = a * cx + b * cz + c;
    const cIn = cd >= -eps;

    if (cIn !== pIn && outCount < DRAPE_MAX_VERTS) {
      const denom = pd - cd;
      let t = Math.abs(denom) > 1e-12 ? pd / denom : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const oi = outCount * DRAPE_STRIDE;
      for (let k = 0; k < DRAPE_STRIDE; k++) {
        dst[oi + k] = src[pi + k] + t * (src[ci + k] - src[pi + k]);
      }
      outCount++;
    }
    if (cIn && outCount < DRAPE_MAX_VERTS) {
      const oi = outCount * DRAPE_STRIDE;
      for (let k = 0; k < DRAPE_STRIDE; k++) {
        dst[oi + k] = src[ci + k];
      }
      outCount++;
    }
    pi = ci;
    px = cx;
    pz = cz;
    pd = cd;
    pIn = cIn;
  }
  return outCount;
}

function emitDrapedConvexPolyOnPlane(
  buf: FastLayerBuffer,
  poly: Float64Array,
  count: number,
  evalY: (x: number, z: number) => number,
  fnx: number,
  fny: number,
  fnz: number,
  worldUv: boolean,
  useFixedNormal: boolean,
  r: number,
  g: number,
  b: number
): void {
  if (count < 3) return;
  const x0 = poly[0];
  const z0 = poly[1];
  const y0 = evalY(x0, z0);
  const u0 = worldUv ? x0 / 16 : poly[2];
  const v0 = worldUv ? z0 / 16 : poly[3];
  const n0x = useFixedNormal ? fnx : poly[4];
  const n0y = useFixedNormal ? fny : poly[5];
  const n0z = useFixedNormal ? fnz : poly[6];

  for (let i = 1; i < count - 1; i++) {
    const i1 = i * DRAPE_STRIDE;
    const i2 = (i + 1) * DRAPE_STRIDE;
    const x1 = poly[i1];
    const z1 = poly[i1 + 1];
    const x2 = poly[i2];
    const z2 = poly[i2 + 1];
    const crossY = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
    if (Math.abs(crossY) < 1e-8) continue;
    const y1 = evalY(x1, z1);
    const y2 = evalY(x2, z2);
    const u1 = worldUv ? x1 / 16 : poly[i1 + 2];
    const v1 = worldUv ? z1 / 16 : poly[i1 + 3];
    const u2 = worldUv ? x2 / 16 : poly[i2 + 2];
    const v2 = worldUv ? z2 / 16 : poly[i2 + 3];
    if (useFixedNormal) {
      if (crossY <= 0) {
        pushTri(buf, x0, y0, z0, x1, y1, z1, x2, y2, z2, fnx, fny, fnz, u0, v0, u1, v1, u2, v2, r, g, b);
      } else {
        pushTri(buf, x0, y0, z0, x2, y2, z2, x1, y1, z1, fnx, fny, fnz, u0, v0, u2, v2, u1, v1, r, g, b);
      }
    } else {
      const n1x = poly[i1 + 4], n1y = poly[i1 + 5], n1z = poly[i1 + 6];
      const n2x = poly[i2 + 4], n2y = poly[i2 + 5], n2z = poly[i2 + 6];
      if (crossY <= 0) {
        pushTriSmooth(
          buf,
          x0, y0, z0, n0x, n0y, n0z, u0, v0,
          x1, y1, z1, n1x, n1y, n1z, u1, v1,
          x2, y2, z2, n2x, n2y, n2z, u2, v2,
          r, g, b
        );
      } else {
        pushTriSmooth(
          buf,
          x0, y0, z0, n0x, n0y, n0z, u0, v0,
          x2, y2, z2, n2x, n2y, n2z, u2, v2,
          x1, y1, z1, n1x, n1y, n1z, u1, v1,
          r, g, b
        );
      }
    }
  }
}

/**
 * Drapes a single XZ triangle strictly onto the exact triangulated terrain mesh
 * matching `terrain.ts` diagonals (`(a,d,b)` for `u+v<=1`, `(b,d,e)` for `u+v>=1`),
 * offsetting every emitted vertex by `+yOffset`.
 */
export function drapeTriangleToTerrainGrid(
  buf: FastLayerBuffer,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  yOffset: number,
  ax: number, az: number, au: number, av: number, anx: number, any: number, anz: number,
  bx: number, bz: number, bu: number, bv: number, bnx: number, bny: number, bnz: number,
  cx: number, cz: number, cu: number, cv: number, cnx: number, cny: number, cnz: number,
  r: number, g: number, b: number,
  worldUv = false,
  useTerrainNormal = true
): void {
  const area2 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  if (Math.abs(area2) < 1e-8) return;

  const srcN = grid.samplesPerSide;
  const heights = grid.heightsY;
  const maxCell = srcN - 2;
  if (maxCell < 0 || heights.length < srcN * srcN) {
    const ya = sampleLocalTileHeightY(grid, tileSizeM, ax, az) + yOffset;
    const yb = sampleLocalTileHeightY(grid, tileSizeM, bx, bz) + yOffset;
    const yc = sampleLocalTileHeightY(grid, tileSizeM, cx, cz) + yOffset;
    const fnx = useTerrainNormal ? 0 : anx;
    const fny = useTerrainNormal ? 1 : any;
    const fnz = useTerrainNormal ? 0 : anz;
    if (area2 <= 0) {
      pushTriSmooth(buf, ax, ya, az, fnx, fny, fnz, worldUv ? ax / 16 : au, worldUv ? az / 16 : av, bx, yb, bz, useTerrainNormal ? 0 : bnx, useTerrainNormal ? 1 : bny, useTerrainNormal ? 0 : bnz, worldUv ? bx / 16 : bu, worldUv ? bz / 16 : bv, cx, yc, cz, useTerrainNormal ? 0 : cnx, useTerrainNormal ? 1 : cny, useTerrainNormal ? 0 : cnz, worldUv ? cx / 16 : cu, worldUv ? cz / 16 : cv, r, g, b);
    } else {
      pushTriSmooth(buf, ax, ya, az, fnx, fny, fnz, worldUv ? ax / 16 : au, worldUv ? az / 16 : av, cx, yc, cz, useTerrainNormal ? 0 : cnx, useTerrainNormal ? 1 : cny, useTerrainNormal ? 0 : cnz, worldUv ? cx / 16 : cu, worldUv ? cz / 16 : cv, bx, yb, bz, useTerrainNormal ? 0 : bnx, useTerrainNormal ? 1 : bny, useTerrainNormal ? 0 : bnz, worldUv ? bx / 16 : bu, worldUv ? bz / 16 : bv, r, g, b);
    }
    return;
  }

  const spacingM = tileSizeM / (srcN - 1);
  const invSpacing = 1 / spacingM;
  const half = tileSizeM * 0.5;

  const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
  const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
  const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
  const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);

  const inBounds = minX >= -half - 1e-6 && maxX <= half + 1e-6 && minZ >= -half - 1e-6 && maxZ <= half + 1e-6;

  // Completely outside the tile terrain mesh: emit with fallback sampling
  if (maxX <= -half + 1e-6 || minX >= half - 1e-6 || maxZ <= -half + 1e-6 || minZ >= half - 1e-6) {
    const ya = sampleLocalTileHeightY(grid, tileSizeM, ax, az) + yOffset;
    const yb = sampleLocalTileHeightY(grid, tileSizeM, bx, bz) + yOffset;
    const yc = sampleLocalTileHeightY(grid, tileSizeM, cx, cz) + yOffset;
    const ua = worldUv ? ax / 16 : au, va = worldUv ? az / 16 : av;
    const ub = worldUv ? bx / 16 : bu, vb = worldUv ? bz / 16 : bv;
    const uc = worldUv ? cx / 16 : cu, vc = worldUv ? cz / 16 : cv;
    if (useTerrainNormal) {
      let nx = (yb - ya) * (cz - az) - (bz - az) * (yc - ya);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (yc - ya) - (yb - ya) * (cx - ax);
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      if (area2 <= 0) {
        pushTri(buf, ax, ya, az, bx, yb, bz, cx, yc, cz, nx, ny, nz, ua, va, ub, vb, uc, vc, r, g, b);
      } else {
        pushTri(buf, ax, ya, az, cx, yc, cz, bx, yb, bz, nx, ny, nz, ua, va, uc, vc, ub, vb, r, g, b);
      }
    } else if (area2 <= 0) {
      pushTriSmooth(buf, ax, ya, az, anx, any, anz, ua, va, bx, yb, bz, bnx, bny, bnz, ub, vb, cx, yc, cz, cnx, cny, cnz, uc, vc, r, g, b);
    } else {
      pushTriSmooth(buf, ax, ya, az, anx, any, anz, ua, va, cx, yc, cz, cnx, cny, cnz, uc, vc, bx, yb, bz, bnx, bny, bnz, ub, vb, r, g, b);
    }
    return;
  }

  const rawCMin = Math.floor((minX + half) * invSpacing);
  let rawCMax = Math.ceil((maxX + half) * invSpacing) - 1;
  if (rawCMax < rawCMin) rawCMax = rawCMin;
  const rawRMin = Math.floor((minZ + half) * invSpacing);
  let rawRMax = Math.ceil((maxZ + half) * invSpacing) - 1;
  if (rawRMax < rawRMin) rawRMax = rawRMin;

  const cMin = rawCMin < 0 ? 0 : rawCMin > maxCell ? maxCell : rawCMin;
  const cMax = rawCMax < 0 ? 0 : rawCMax > maxCell ? maxCell : rawCMax;
  const rMin = rawRMin < 0 ? 0 : rawRMin > maxCell ? maxCell : rawRMin;
  const rMax = rawRMax < 0 ? 0 : rawRMax > maxCell ? maxCell : rawRMax;

  // Fast path 1: single terrain cell
  if (inBounds && cMin === cMax && rMin === rMax) {
    const x0 = -half + cMin * spacingM;
    const z0 = -half + rMin * spacingM;
    const iA = rMin * srcN + cMin;
    const ya = heights[iA];
    const yb = heights[iA + 1];
    const yd = heights[iA + srcN];
    const ye = heights[iA + srcN + 1];
    const sA = (ax - x0 + az - z0) * invSpacing;
    const sB = (bx - x0 + bz - z0) * invSpacing;
    const sC = (cx - x0 + cz - z0) * invSpacing;
    const allTri0 = sA <= 1 + 1e-6 && sB <= 1 + 1e-6 && sC <= 1 + 1e-6;
    const allTri1 = !allTri0 && sA >= 1 - 1e-6 && sB >= 1 - 1e-6 && sC >= 1 - 1e-6;
    if (allTri0 || allTri1 || Math.abs(ya + ye - yb - yd) <= 0.002) {
      let yva: number, yvb: number, yvc: number;
      let fnx = 0, fny = 1, fnz = 0;
      if (allTri1) {
        yva = ye + (1 - (ax - x0) * invSpacing) * (yd - ye) + (1 - (az - z0) * invSpacing) * (yb - ye) + yOffset;
        yvb = ye + (1 - (bx - x0) * invSpacing) * (yd - ye) + (1 - (bz - z0) * invSpacing) * (yb - ye) + yOffset;
        yvc = ye + (1 - (cx - x0) * invSpacing) * (yd - ye) + (1 - (cz - z0) * invSpacing) * (yb - ye) + yOffset;
        if (useTerrainNormal) {
          const nx = yd - ye, ny = spacingM, nz = yb - ye;
          const nl = Math.hypot(nx, ny, nz) || 1;
          fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
        }
      } else {
        yva = ya + (ax - x0) * invSpacing * (yb - ya) + (az - z0) * invSpacing * (yd - ya) + yOffset;
        yvb = ya + (bx - x0) * invSpacing * (yb - ya) + (bz - z0) * invSpacing * (yd - ya) + yOffset;
        yvc = ya + (cx - x0) * invSpacing * (yb - ya) + (cz - z0) * invSpacing * (yd - ya) + yOffset;
        if (useTerrainNormal) {
          const nx = ya - yb, ny = spacingM, nz = ya - yd;
          const nl = Math.hypot(nx, ny, nz) || 1;
          fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
        }
      }
      const ua = worldUv ? ax / 16 : au, va = worldUv ? az / 16 : av;
      const ub = worldUv ? bx / 16 : bu, vb = worldUv ? bz / 16 : bv;
      const uc = worldUv ? cx / 16 : cu, vc = worldUv ? cz / 16 : cv;
      if (useTerrainNormal) {
        if (area2 <= 0) {
          pushTri(buf, ax, yva, az, bx, yvb, bz, cx, yvc, cz, fnx, fny, fnz, ua, va, ub, vb, uc, vc, r, g, b);
        } else {
          pushTri(buf, ax, yva, az, cx, yvc, cz, bx, yvb, bz, fnx, fny, fnz, ua, va, uc, vc, ub, vb, r, g, b);
        }
      } else if (area2 <= 0) {
        pushTriSmooth(buf, ax, yva, az, anx, any, anz, ua, va, bx, yvb, bz, bnx, bny, bnz, ub, vb, cx, yvc, cz, cnx, cny, cnz, uc, vc, r, g, b);
      } else {
        pushTriSmooth(buf, ax, yva, az, anx, any, anz, ua, va, cx, yvc, cz, cnx, cny, cnz, uc, vc, bx, yvb, bz, bnx, bny, bnz, ub, vb, r, g, b);
      }
      return;
    }
  }

  // Fast path 2: conservative multi-cell coplanar check (guarantees max|terrY - triPlane| <= 0.002 m everywhere inside)
  if (inBounds && cMax - cMin <= 32 && rMax - rMin <= 32) {
    const tya = sampleTerrainTriangleY(heights, heights, srcN, tileSizeM, spacingM, ax, az);
    const tyb = sampleTerrainTriangleY(heights, heights, srcN, tileSizeM, spacingM, bx, bz);
    const tyc = sampleTerrainTriangleY(heights, heights, srcN, tileSizeM, spacingM, cx, cz);
    const invArea2 = 1 / area2;
    const gx = ((tyb - tya) * (cz - az) - (tyc - tya) * (bz - az)) * invArea2;
    const gz = ((bx - ax) * (tyc - tya) - (cx - ax) * (tyb - tya)) * invArea2;
    let coplanar = true;
    const rEndV = rMax + 1;
    const cEndV = cMax + 1;
    for (let rr = rMin; rr <= rEndV && coplanar; rr++) {
      const vz = -half + rr * spacingM;
      const rowOff = rr * srcN;
      const dz = vz - az;
      for (let cc = cMin; cc <= cEndV; cc++) {
        const vx = -half + cc * spacingM;
        const planeY = tya + gx * (vx - ax) + gz * dz;
        if (Math.abs(heights[rowOff + cc] - planeY) > 0.002) {
          coplanar = false;
          break;
        }
      }
    }
    if (coplanar) {
      const yva = tya + yOffset;
      const yvb = tyb + yOffset;
      const yvc = tyc + yOffset;
      const ua = worldUv ? ax / 16 : au, va = worldUv ? az / 16 : av;
      const ub = worldUv ? bx / 16 : bu, vb = worldUv ? bz / 16 : bv;
      const uc = worldUv ? cx / 16 : cu, vc = worldUv ? cz / 16 : cv;
      if (useTerrainNormal) {
        const nx = -gx, ny = 1, nz = -gz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const fnx = nx / nl, fny = ny / nl, fnz = nz / nl;
        if (area2 <= 0) {
          pushTri(buf, ax, yva, az, bx, yvb, bz, cx, yvc, cz, fnx, fny, fnz, ua, va, ub, vb, uc, vc, r, g, b);
        } else {
          pushTri(buf, ax, yva, az, cx, yvc, cz, bx, yvb, bz, fnx, fny, fnz, ua, va, uc, vc, ub, vb, r, g, b);
        }
      } else if (area2 <= 0) {
        pushTriSmooth(buf, ax, yva, az, anx, any, anz, ua, va, bx, yvb, bz, bnx, bny, bnz, ub, vb, cx, yvc, cz, cnx, cny, cnz, uc, vc, r, g, b);
      } else {
        pushTriSmooth(buf, ax, yva, az, anx, any, anz, ua, va, cx, yvc, cz, cnx, cny, cnz, uc, vc, bx, yvb, bz, bnx, bny, bnz, ub, vb, r, g, b);
      }
      return;
    }
  }

  // Load source triangle into _drapeA
  _drapeA[0] = ax; _drapeA[1] = az; _drapeA[2] = au; _drapeA[3] = av; _drapeA[4] = anx; _drapeA[5] = any; _drapeA[6] = anz;
  _drapeA[7] = bx; _drapeA[8] = bz; _drapeA[9] = bu; _drapeA[10] = bv; _drapeA[11] = bnx; _drapeA[12] = bny; _drapeA[13] = bnz;
  _drapeA[14] = cx; _drapeA[15] = cz; _drapeA[16] = cu; _drapeA[17] = cv; _drapeA[18] = cnx; _drapeA[19] = cny; _drapeA[20] = cnz;

  for (let rr = rMin; rr <= rMax; rr++) {
    const z0 = -half + rr * spacingM;
    const z1 = z0 + spacingM;
    const nZ0 = clipPolyHalfPlane(_drapeA, 3, _drapeB, 0, 1, -z0);
    if (nZ0 < 3) continue;
    const nZ1 = clipPolyHalfPlane(_drapeB, nZ0, _drapeC, 0, -1, z1);
    if (nZ1 < 3) continue;

    // Tighten column range to the z-clipped strip
    let sMinX = _drapeC[0];
    let sMaxX = sMinX;
    for (let vi = 1; vi < nZ1; vi++) {
      const vx = _drapeC[vi * DRAPE_STRIDE];
      if (vx < sMinX) sMinX = vx;
      if (vx > sMaxX) sMaxX = vx;
    }
    let cc0 = Math.floor((sMinX + half) * invSpacing);
    let cc1 = Math.ceil((sMaxX + half) * invSpacing) - 1;
    if (cc0 < cMin) cc0 = cMin;
    if (cc1 > cMax) cc1 = cMax;

    const rowOff = rr * srcN;
    for (let cc = cc0; cc <= cc1; cc++) {
      const x0 = -half + cc * spacingM;
      const x1 = x0 + spacingM;
      const nX0 = clipPolyHalfPlane(_drapeC, nZ1, _drapeB, 1, 0, -x0);
      if (nX0 < 3) continue;
      const nX1 = clipPolyHalfPlane(_drapeB, nX0, _drapeD, -1, 0, x1);
      if (nX1 < 3) continue;

      const iA = rowOff + cc;
      const ya = heights[iA];
      const yb = heights[iA + 1];
      const yd = heights[iA + srcN];
      const ye = heights[iA + srcN + 1];

      const diagC = x0 + z0 + spacingM;
      let anyT0 = false;
      let anyT1 = false;
      for (let vi = 0; vi < nX1; vi++) {
        const oi = vi * DRAPE_STRIDE;
        const s = _drapeD[oi] + _drapeD[oi + 1] - diagC;
        if (s < -1e-7) anyT0 = true;
        else if (s > 1e-7) anyT1 = true;
      }
      if (!anyT0 && !anyT1) continue;

      const evalTri0 = (px: number, pz: number): number =>
        ya + (px - x0) * invSpacing * (yb - ya) + (pz - z0) * invSpacing * (yd - ya) + yOffset;
      const evalTri1 = (px: number, pz: number): number =>
        ye + (1 - (px - x0) * invSpacing) * (yd - ye) + (1 - (pz - z0) * invSpacing) * (yb - ye) + yOffset;

      if (!anyT1 || Math.abs(ya + ye - yb - yd) <= 0.002) {
        let fnx = 0, fny = 1, fnz = 0;
        if (useTerrainNormal) {
          const nx = ya - yb, ny = spacingM, nz = ya - yd;
          const nl = Math.hypot(nx, ny, nz) || 1;
          fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
        }
        emitDrapedConvexPolyOnPlane(buf, _drapeD, nX1, evalTri0, fnx, fny, fnz, worldUv, useTerrainNormal, r, g, b);
      } else if (!anyT0) {
        let fnx = 0, fny = 1, fnz = 0;
        if (useTerrainNormal) {
          const nx = yd - ye, ny = spacingM, nz = yb - ye;
          const nl = Math.hypot(nx, ny, nz) || 1;
          fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
        }
        emitDrapedConvexPolyOnPlane(buf, _drapeD, nX1, evalTri1, fnx, fny, fnz, worldUv, useTerrainNormal, r, g, b);
      } else {
        const n0 = clipPolyHalfPlane(_drapeD, nX1, _drapeB, -1, -1, diagC);
        if (n0 >= 3) {
          let fnx = 0, fny = 1, fnz = 0;
          if (useTerrainNormal) {
            const nx = ya - yb, ny = spacingM, nz = ya - yd;
            const nl = Math.hypot(nx, ny, nz) || 1;
            fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
          }
          emitDrapedConvexPolyOnPlane(buf, _drapeB, n0, evalTri0, fnx, fny, fnz, worldUv, useTerrainNormal, r, g, b);
        }
        const n1 = clipPolyHalfPlane(_drapeD, nX1, _drapeB, 1, 1, -diagC);
        if (n1 >= 3) {
          let fnx = 0, fny = 1, fnz = 0;
          if (useTerrainNormal) {
            const nx = yd - ye, ny = spacingM, nz = yb - ye;
            const nl = Math.hypot(nx, ny, nz) || 1;
            fnx = nx / nl; fny = ny / nl; fnz = nz / nl;
          }
          emitDrapedConvexPolyOnPlane(buf, _drapeB, n1, evalTri1, fnx, fny, fnz, worldUv, useTerrainNormal, r, g, b);
        }
      }
    }
  }

  // Preserve any overhanging slivers outside [-half, half] using fallback sampling
  if (!inBounds) {
    const emitOuter = (poly: Float64Array, cnt: number): void => {
      if (cnt < 3) return;
      emitDrapedConvexPolyOnPlane(
        buf,
        poly,
        cnt,
        (px, pz) => sampleLocalTileHeightY(grid, tileSizeM, px, pz) + yOffset,
        0, 1, 0,
        worldUv,
        useTerrainNormal,
        r, g, b
      );
    };
    if (minX < -half) {
      const n = clipPolyHalfPlane(_drapeA, 3, _drapeB, -1, 0, -half);
      emitOuter(_drapeB, n);
    }
    if (maxX > half) {
      const n = clipPolyHalfPlane(_drapeA, 3, _drapeB, 1, 0, -half);
      emitOuter(_drapeB, n);
    }
    if (minZ < -half || maxZ > half) {
      const nInX0 = clipPolyHalfPlane(_drapeA, 3, _drapeB, 1, 0, half);
      const nInX1 = clipPolyHalfPlane(_drapeB, nInX0, _drapeC, -1, 0, half);
      if (nInX1 >= 3) {
        if (minZ < -half) {
          const n = clipPolyHalfPlane(_drapeC, nInX1, _drapeD, 0, -1, -half);
          emitOuter(_drapeD, n);
        }
        if (maxZ > half) {
          const n = clipPolyHalfPlane(_drapeC, nInX1, _drapeD, 0, 1, -half);
          emitOuter(_drapeD, n);
        }
      }
    }
  }
}

/**
 * Re-drapes an existing flat non-indexed surface layer (such as footpaths) onto
 * a finalized terrain height grid so every triangle conforms strictly to terrain faces.
 */
export function redrapeNonIndexedLayerToTerrain(
  geom: RawNonIndexedGeometryData | null,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  yOffset: number
): RawNonIndexedGeometryData | null {
  if (!geom || geom.positions.length < 9) return geom;
  const pos = geom.positions;
  const norm = geom.normals;
  const uv = geom.uvs;
  const col = geom.colors;
  const triCount = Math.floor(pos.length / 9);
  const buf = makeFastLayerBuf(Math.max(256, triCount * 2));
  for (let t = 0; t < triCount; t++) {
    const p = t * 9;
    const u = t * 6;
    drapeTriangleToTerrainGrid(
      buf,
      grid,
      tileSizeM,
      yOffset,
      pos[p], pos[p + 2], uv[u], uv[u + 1], norm[p], norm[p + 1], norm[p + 2],
      pos[p + 3], pos[p + 5], uv[u + 2], uv[u + 3], norm[p + 3], norm[p + 4], norm[p + 5],
      pos[p + 6], pos[p + 8], uv[u + 4], uv[u + 5], norm[p + 6], norm[p + 7], norm[p + 8],
      col[p], col[p + 1], col[p + 2],
      false,
      false
    );
  }
  return finalizeFastLayerBuf(buf);
}

/**
 * Emits a pedestrian footpath (roadClass 5) flush with the graded terrain (+3 cm),
 * no lane lines, no white edges, no skirts/curbs, skipping any portion inside plazas or vehicular roadways.
 */
export function appendFootpathRibbon(
  buf: FastLayerBuffer,
  prof: ConformedRoadProfile,
  gradedGrid: DecodedHeightGrid,
  tileSizeM: number,
  pedClipFn: ((x: number, z: number) => boolean) | null,
  plazaClipFn: ((x: number, z: number) => boolean) | null,
  dupSidewalkFn?: ((ax: number, az: number, bx: number, bz: number, fpHalfW: number, ignoreAngle?: boolean) => boolean) | null,
  precomputedSkipDup?: Uint8Array | null
): void {
  const { count, xs, zs, lOffX, lOffZ, rOffX, rOffZ, dists, nxs, nys, nzs } = prof;
  const rCol = 0.84, gCol = 0.81, bCol = 0.76; // light stone/concrete cobble tint

  let skipDup: Uint8Array | null = precomputedSkipDup ?? null;
  if (!skipDup && dupSidewalkFn && count >= 2) {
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
    if (prof.road.osmId === CALLE_130_SUR_PEDESTRIAN_OSM_ID) {
      const smx = 0.5 * (xs[i] + xs[i + 1]);
      const smz = 0.5 * (zs[i] + zs[i + 1]);
      if (isInsideCalle130SurPedestrianBlock(smx, smz)) continue;
    }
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

    // Strictly flush with exact terrain mesh triangles (+3 cm)
    const v0 = dists[i] / 4;
    const v1 = dists[i + 1] / 4;
    const n0x = nxs[i], n0y = nys[i], n0z = nzs[i];
    const n1x = nxs[i + 1], n1y = nys[i + 1], n1z = nzs[i + 1];

    drapeTriangleToTerrainGrid(
      buf, gradedGrid, tileSizeM, FOOTPATH_LIFT_M,
      lx0, lz0, 0, v0, n0x, n0y, n0z,
      lx1, lz1, 0, v1, n1x, n1y, n1z,
      rx1, rz1, 1, v1, n1x, n1y, n1z,
      rCol, gCol, bCol,
      false, false
    );
    drapeTriangleToTerrainGrid(
      buf, gradedGrid, tileSizeM, FOOTPATH_LIFT_M,
      lx0, lz0, 0, v0, n0x, n0y, n0z,
      rx1, rz1, 1, v1, n1x, n1y, n1z,
      rx0, rz0, 1, v0, n0x, n0y, n0z,
      rCol, gCol, bCol,
      false, false
    );
  }
}


export function buildRoadAndTunnelData(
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
  skipExpTunnelPortals?: ReadonlyArray<{ lx: number; lz: number }> | null,
  tileCenterX?: number,
  tileCenterZ?: number,
  rurality?: TileRuralityProfile | null
): {
  roads: RawNonIndexedGeometryData | null;
  unpavedRoads: RawNonIndexedGeometryData | null;
  plainRoads: RawNonIndexedGeometryData | null;
  footpaths: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  bridgeSidewalks: RawNonIndexedGeometryData | null;
  bridgeMarkings: RawNonIndexedGeometryData | null;
  shoulderCollisionTris: Float32Array;
  shoulderCollisionMeta: Uint8Array;
  shoulderTriCount: number;
  absorbedFootpathOsmIds?: number[];
} {
  const roadBuf = makeFastLayerBuf(2048);
  const unpavedRoadBuf = makeFastLayerBuf(512);
  const plainRoadBuf = makeFastLayerBuf(1024);
  const footpathBuf = makeFastLayerBuf(512);
  const bridgeBuf = makeFastLayerBuf(256);
  const portalBuf = makeFastLayerBuf(256);
  const bridgeSidewalkBuf = makeFastLayerBuf(256);
  const bridgeMarkingsBuf = makeFastLayerBuf(256);
  const shoulderTris: number[] = [];
  const shoulderMeta: number[] = [];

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
            if (dx * dx + dz * dz <= 16.0) {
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
  const fpIntegration = smoothSkirts
    ? computeFootpathSidewalkIntegration(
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
        SIDEWALK_CURB_HEIGHT_M,
        BRIDGE_SIDEWALK_WIDTH_M,
        MAX_VEHICULAR_ROAD_CLASS
      )
    : null;
  const dupSidewalkFn = null;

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
  const coLevelProfiles: Array<{
    op: ConformedRoadProfile;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    sX: number;
    sZ: number;
    eX: number;
    eZ: number;
  }> = [];
  if (smoothSkirts) {
    for (let oi = 0; oi < profiles.length; oi++) {
      const op = profiles[oi];
      if (op.isBridge || op.road.tunnel || op.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || op.count < 2) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let ok = 0; ok < op.count; ok++) {
        const ox = op.xs[ok], oz = op.zs[ok];
        if (ox < minX) minX = ox;
        if (ox > maxX) maxX = ox;
        if (oz < minZ) minZ = oz;
        if (oz > maxZ) maxZ = oz;
      }
      const oLast = op.count - 1;
      coLevelProfiles.push({
        op,
        minX: minX - op.halfW,
        maxX: maxX + op.halfW,
        minZ: minZ - op.halfW,
        maxZ: maxZ + op.halfW,
        sX: op.xs[0],
        sZ: op.zs[0],
        eX: op.xs[oLast],
        eZ: op.zs[oLast],
      });
    }
  }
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
    const eMinX = (p0x < p1x ? p0x : p1x) - outerPadM - 0.5;
    const eMaxX = (p0x > p1x ? p0x : p1x) + outerPadM + 0.5;
    const eMinZ = (p0z < p1z ? p0z : p1z) - outerPadM - 0.5;
    const eMaxZ = (p0z > p1z ? p0z : p1z) + outerPadM + 0.5;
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
      if ((ax < eMinX - hw && bx < eMinX - hw) || (ax > eMaxX + hw && bx > eMaxX + hw)) return false;
      if ((az < eMinZ - hw && bz < eMinZ - hw) || (az > eMaxZ + hw && bz > eMaxZ + hw)) return false;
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
    for (let oi = 0; oi < coLevelProfiles.length; oi++) {
      const cp = coLevelProfiles[oi];
      if (cp.maxX < eMinX || cp.minX > eMaxX || cp.maxZ < eMinZ || cp.minZ > eMaxZ) continue;
      const op = cp.op;
      const isApproach =
        Math.hypot(cp.sX - bStartX, cp.sZ - bStartZ) <= 2.2 ||
        Math.hypot(cp.sX - bEndX, cp.sZ - bEndZ) <= 2.2 ||
        Math.hypot(cp.eX - bStartX, cp.eZ - bStartZ) <= 2.2 ||
        Math.hypot(cp.eX - bEndX, cp.eZ - bEndZ) <= 2.2;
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

  const multiJuncComplex = computeMultiJunctionPairHulls(junctions);
  const absorbedFootpathOsmIdSet = new Set<number>();

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge) {
      // Suppress floating footpath bridges that run parallel alongside/above a vehicular bridge/road.
      // Their width is architecturally absorbed into the host bridge's widened pedestrian promenade.
      if (fpIntegration && fpIntegration.absorbedFootpathBridgeProfiles.has(i)) {
        absorbedFootpathOsmIdSet.add(prof.road.osmId);
        continue;
      }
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
      const leftBridgeSwW = fpIntegration?.leftBridgeSwWByProfile.get(i) ?? null;
      const rightBridgeSwW = fpIntegration?.rightBridgeSwWByProfile.get(i) ?? null;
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
        smoothSkirts,
        undefined,
        undefined,
        tileCenterX,
        tileCenterZ,
        undefined,
        undefined,
        undefined,
        leftBridgeSwW,
        rightBridgeSwW
      );
    } else if (prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) {
      // Footpaths (roadClass 5) go ONLY in the separate `footpaths` layer, never in `roads` or markings.
      const preSkip = fpIntegration?.skipFootpathSegByProfile.get(i) ?? null;
      if (preSkip && prof.count >= 2) {
        let allSkipped = true;
        for (let s = 0; s < prof.count - 1; s++) {
          if (preSkip[s] !== 1) {
            allSkipped = false;
            break;
          }
        }
        if (allSkipped) absorbedFootpathOsmIdSet.add(prof.road.osmId);
      }
      appendFootpathRibbon(footpathBuf, prof, terrainForFootpaths, tileSizeM, pedClipFn, plazaClipFn, dupSidewalkFn, preSkip);
    } else {
      const isBasePlain = isPlainAsphaltRoad(prof.road);
      let segPlainMask: Uint8Array | null = null;
      if (!isBasePlain && multiJuncComplex.hulls.length > 0 && prof.count >= 2) {
        const bind = bindings?.[i];
        const totalLen = prof.dists[prof.count - 1];
        const isShortComplexConnector = Boolean(
          bind?.startJunction &&
          bind?.endJunction &&
          bind.startJunction !== bind.endJunction &&
          multiJuncComplex.pairedJunctionIds.has(bind.startJunction.id) &&
          multiJuncComplex.pairedJunctionIds.has(bind.endJunction.id) &&
          totalLen <= MULTI_JUNC_CONNECTOR_MAX_LEN_M
        );
        if (isShortComplexConnector) {
          segPlainMask = new Uint8Array(prof.count - 1).fill(1);
        } else {
          const hulls = multiJuncComplex.hulls;
          const ptCount = prof.count;
          const stationInHull = new Uint8Array(ptCount);
          for (let p = 0; p < ptCount; p++) {
            const px = prof.xs[p];
            const py = prof.ys[p];
            const pz = prof.zs[p];
            if (
              isPointInAnyMultiJunctionPairHull(px, py, pz, hulls) ||
              isPointInAnyMultiJunctionPairHull(px + prof.lOffX[p], py, pz + prof.lOffZ[p], hulls) ||
              isPointInAnyMultiJunctionPairHull(px + prof.rOffX[p], py, pz + prof.rOffZ[p], hulls)
            ) {
              stationInHull[p] = 1;
            }
          }
          for (let s = 0; s < ptCount - 1; s++) {
            if (stationInHull[s] === 1 || stationInHull[s + 1] === 1) {
              if (!segPlainMask) segPlainMask = new Uint8Array(ptCount - 1);
              segPlainMask[s] = 1;
              continue;
            }
            const cxM = 0.5 * (prof.xs[s] + prof.xs[s + 1]);
            const cyM = 0.5 * (prof.ys[s] + prof.ys[s + 1]);
            const czM = 0.5 * (prof.zs[s] + prof.zs[s + 1]);
            const lxM = 0.5 * (prof.xs[s] + prof.lOffX[s] + prof.xs[s + 1] + prof.lOffX[s + 1]);
            const lzM = 0.5 * (prof.zs[s] + prof.lOffZ[s] + prof.zs[s + 1] + prof.lOffZ[s + 1]);
            const rxM = 0.5 * (prof.xs[s] + prof.rOffX[s] + prof.xs[s + 1] + prof.rOffX[s + 1]);
            const rzM = 0.5 * (prof.zs[s] + prof.rOffZ[s] + prof.zs[s + 1] + prof.rOffZ[s + 1]);
            if (
              isPointInAnyMultiJunctionPairHull(cxM, cyM, czM, hulls) ||
              isPointInAnyMultiJunctionPairHull(lxM, cyM, lzM, hulls) ||
              isPointInAnyMultiJunctionPairHull(rxM, cyM, rzM, hulls)
            ) {
              if (!segPlainMask) segPlainMask = new Uint8Array(ptCount - 1);
              segPlainMask[s] = 1;
            }
          }
        }
      }
      const isUnpaved = isRoadUnpaved(prof.road, rurality);
      if (isUnpaved) {
        appendConformedRoadRibbon(
          unpavedRoadBuf,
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
          smoothSkirts,
          shoulderTris,
          shoulderMeta,
          tileCenterX,
          tileCenterZ,
          junctions,
          null,
          null
        );
      } else {
        appendConformedRoadRibbon(
          isBasePlain ? plainRoadBuf : roadBuf,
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
          smoothSkirts,
          shoulderTris,
          shoulderMeta,
          tileCenterX,
          tileCenterZ,
          junctions,
          isBasePlain ? null : plainRoadBuf,
          segPlainMask
        );
      }

      // Flush widened ground sidewalk extensions where adjacent footpaths were absorbed outside SIDEWALK_WIDTH_M.
      if (!isUnpaved && fpIntegration && prof.count >= 2 && prof.road.roadClass >= 1 && prof.road.roadClass <= 3) {
        const emitWidenedSide = (extraArr: Float32Array | undefined, isLeft: boolean) => {
          if (!extraArr) return;
          const sign = isLeft ? 1 : -1;
          const intMask = isLeft ? corridorInfo?.leftInterior[i] : corridorInfo?.rightInterior[i];
          const swR = 0.96, swG = 0.94, swB = 0.90;
          const edgeR = 0.78, edgeG = 0.76, edgeB = 0.73;
          for (let s = 0; s < prof.count - 1; s++) {
            const e0 = extraArr[s];
            const e1 = extraArr[s + 1];
            if (e0 <= 0.05 && e1 <= 0.05) continue;
            if (intMask && (intMask[s] === 1 || intMask[s + 1] === 1)) continue;
            const inOffX0 = isLeft ? prof.lOffX[s] : prof.rOffX[s];
            const inOffZ0 = isLeft ? prof.lOffZ[s] : prof.rOffZ[s];
            const inOffX1 = isLeft ? prof.lOffX[s + 1] : prof.rOffX[s + 1];
            const inOffZ1 = isLeft ? prof.lOffZ[s + 1] : prof.rOffZ[s + 1];
            const ix0 = prof.xs[s] + inOffX0 + prof.perpX[s] * sign * SIDEWALK_WIDTH_M;
            const iz0 = prof.zs[s] + inOffZ0 + prof.perpZ[s] * sign * SIDEWALK_WIDTH_M;
            const ix1 = prof.xs[s + 1] + inOffX1 + prof.perpX[s + 1] * sign * SIDEWALK_WIDTH_M;
            const iz1 = prof.zs[s + 1] + inOffZ1 + prof.perpZ[s + 1] * sign * SIDEWALK_WIDTH_M;
            const ox0 = ix0 + prof.perpX[s] * sign * e0;
            const oz0 = iz0 + prof.perpZ[s] * sign * e0;
            const ox1 = ix1 + prof.perpX[s + 1] * sign * e1;
            const oz1 = iz1 + prof.perpZ[s + 1] * sign * e1;
            const mx = 0.25 * (ix0 + ix1 + ox0 + ox1);
            const mz = 0.25 * (iz0 + iz1 + oz0 + oz1);
            if (pedClipFn && (pedClipFn(mx, mz) || pedClipFn(0.5 * (ox0 + ox1), 0.5 * (oz0 + oz1)))) continue;
            const iy0 = (isLeft ? prof.leftYs[s] : prof.rightYs[s]) + SIDEWALK_CURB_HEIGHT_M;
            const iy1 = (isLeft ? prof.leftYs[s + 1] : prof.rightYs[s + 1]) + SIDEWALK_CURB_HEIGHT_M;
            const swV0 = prof.dists[s] / 4;
            const swV1 = prof.dists[s + 1] / 4;
            const uOut0 = 0.5 * ((SIDEWALK_WIDTH_M + e0) / SIDEWALK_WIDTH_M);
            const uOut1 = 0.5 * ((SIDEWALK_WIDTH_M + e1) / SIDEWALK_WIDTH_M);
            const uIn = 0.5;
            const dx = ox1 - ox0;
            const dz = oz1 - oz0;
            const olen = Math.hypot(dx, dz) || 1;
            const pnX = (-dz / olen) * sign;
            const pnZ = (dx / olen) * sign;
            const dropY0 = iy0 - SIDEWALK_SKIRT_DROP_M;
            const dropY1 = iy1 - SIDEWALK_SKIRT_DROP_M;
            if (isLeft) {
              pushTri(bridgeSidewalkBuf, ox0, iy0, oz0, ox1, iy1, oz1, ix1, iy1, iz1, 0, 1, 0, uOut0, swV0, uOut1, swV1, uIn, swV1, swR, swG, swB);
              pushTri(bridgeSidewalkBuf, ox0, iy0, oz0, ix1, iy1, iz1, ix0, iy0, iz0, 0, 1, 0, uOut0, swV0, uIn, swV1, uIn, swV0, swR, swG, swB);
              pushTri(bridgeSidewalkBuf, ox0, dropY0, oz0, ox1, dropY1, oz1, ox1, iy1, oz1, pnX, 0, pnZ, 0, swV0, 0, swV1, 0.12, swV1, edgeR, edgeG, edgeB);
              pushTri(bridgeSidewalkBuf, ox0, dropY0, oz0, ox1, iy1, oz1, ox0, iy0, oz0, pnX, 0, pnZ, 0, swV0, 0.12, swV1, 0.12, swV0, edgeR, edgeG, edgeB);
            } else {
              pushTri(bridgeSidewalkBuf, ix0, iy0, iz0, ix1, iy1, iz1, ox1, iy1, oz1, 0, 1, 0, uIn, swV0, uIn, swV1, uOut1, swV1, swR, swG, swB);
              pushTri(bridgeSidewalkBuf, ix0, iy0, iz0, ox1, iy1, oz1, ox0, iy0, oz0, 0, 1, 0, uIn, swV0, uOut1, swV1, uOut0, swV0, swR, swG, swB);
              pushTri(bridgeSidewalkBuf, ox1, dropY1, oz1, ox0, dropY0, oz0, ox0, iy0, oz0, pnX, 0, pnZ, 0, swV1, 0, swV0, 0.12, swV0, edgeR, edgeG, edgeB);
              pushTri(bridgeSidewalkBuf, ox1, dropY1, oz1, ox0, iy0, oz0, ox1, iy1, oz1, pnX, 0, pnZ, 0, swV1, 0.12, swV0, 0.12, swV1, edgeR, edgeG, edgeB);
            }
          }
        };
        emitWidenedSide(fpIntegration.leftGroundExtraSwWByProfile.get(i), true);
        emitWidenedSide(fpIntegration.rightGroundExtraSwWByProfile.get(i), false);
      }
    }
  }

  // Smoothly connect widened bridge promenades into tapered ground approach sidewalks so the
  // sidewalk contour stays continuous across abutments instead of pinching back to 1.16 m.
  if (fpIntegration && smoothSkirts) {
    const baseAbutW = BRIDGE_SIDEWALK_WIDTH_M + BRIDGE_PARAPET_THICKNESS_M;
    const swR = 0.96, swG = 0.94, swB = 0.90;
    const edgeR = 0.78, edgeG = 0.76, edgeB = 0.73;
    const evalSmooth = (t: number) => t * t * (3 - 2 * t);

    const fillAbutmentTransition = (
      brIdx: number,
      brAtStart: boolean,
      targetSwW: number,
      brSidePerpX: number,
      brSidePerpZ: number
    ) => {
      if (targetSwW <= baseAbutW + 0.08) return;
      const br = profiles[brIdx];
      const brEndIdx = brAtStart ? 0 : br.count - 1;
      const bx = br.xs[brEndIdx];
      const bz = br.zs[brEndIdx];
      const by = br.ys[brEndIdx];
      const outerGoalW = Math.min(Math.max(targetSwW, SIDEWALK_WIDTH_M), SIDEWALK_WIDTH_M + 0.6);

      for (let oi = 0; oi < profiles.length; oi++) {
        if (oi === brIdx) continue;
        const op = profiles[oi];
        if (op.isBridge || op.road.tunnel || op.road.roadClass < 1 || op.road.roadClass > 3 || op.count < 2) continue;
        const oLast = op.count - 1;
        const dStart = Math.hypot(op.xs[0] - bx, op.zs[0] - bz);
        const dEnd = Math.hypot(op.xs[oLast] - bx, op.zs[oLast] - bz);
        if (Math.min(dStart, dEnd) > 2.0) continue;
        const atStart = dStart <= dEnd;
        const endY = atStart ? op.ys[0] : op.ys[oLast];
        if (Math.abs(endY - by) > 1.5) continue;

        const oEndIdx = atStart ? 0 : oLast;
        const dotP = op.perpX[oEndIdx] * brSidePerpX + op.perpZ[oEndIdx] * brSidePerpZ;
        if (Math.abs(dotP) < 0.5) continue;
        const isLeft = dotP > 0;
        const sign = isLeft ? 1 : -1;
        const totalLen = op.dists[oLast];
        const taperLen = Math.min(6.0, totalLen * 0.9);
        if (taperLen < 0.5) continue;

        const sampleAtDist = (dFromEnd: number) => {
          const targetD = atStart ? dFromEnd : totalLen - dFromEnd;
          let s = 0;
          while (s < oLast - 1 && op.dists[s + 1] < targetD) s++;
          const segD0 = op.dists[s];
          const segD1 = op.dists[s + 1];
          const f = segD1 > segD0 + 1e-4 ? Math.max(0, Math.min(1, (targetD - segD0) / (segD1 - segD0))) : 0;
          const offX0 = isLeft ? op.lOffX[s] : op.rOffX[s];
          const offZ0 = isLeft ? op.lOffZ[s] : op.rOffZ[s];
          const offX1 = isLeft ? op.lOffX[s + 1] : op.rOffX[s + 1];
          const offZ1 = isLeft ? op.lOffZ[s + 1] : op.rOffZ[s + 1];
          const px = op.perpX[s] + (op.perpX[s + 1] - op.perpX[s]) * f;
          const pz = op.perpZ[s] + (op.perpZ[s + 1] - op.perpZ[s]) * f;
          const plen = Math.hypot(px, pz) || 1;
          const y0 = isLeft ? op.leftYs[s] : op.rightYs[s];
          const y1 = isLeft ? op.leftYs[s + 1] : op.rightYs[s + 1];
          return {
            cx: op.xs[s] + (op.xs[s + 1] - op.xs[s]) * f + offX0 + (offX1 - offX0) * f,
            cz: op.zs[s] + (op.zs[s + 1] - op.zs[s]) * f + offZ0 + (offZ1 - offZ0) * f,
            px: (px / plen) * sign,
            pz: (pz / plen) * sign,
            y: y0 + (y1 - y0) * f + SIDEWALK_CURB_HEIGHT_M,
            d: targetD,
          };
        };

        const steps = 6;
        for (let k = 0; k < steps; k++) {
          const d0 = (k / steps) * taperLen;
          const d1 = ((k + 1) / steps) * taperLen;
          const u0 = d0 / taperLen;
          const u1 = d1 / taperLen;
          const wIn0 = baseAbutW + (SIDEWALK_WIDTH_M - baseAbutW) * evalSmooth(u0);
          const wIn1 = baseAbutW + (SIDEWALK_WIDTH_M - baseAbutW) * evalSmooth(u1);
          const wOut0 = targetSwW + (outerGoalW - targetSwW) * evalSmooth(u0);
          const wOut1 = targetSwW + (outerGoalW - targetSwW) * evalSmooth(u1);
          if (wOut0 <= wIn0 + 0.02 && wOut1 <= wIn1 + 0.02) continue;

          const p0 = sampleAtDist(d0);
          const p1 = sampleAtDist(d1);
          const a = atStart ? p0 : p1;
          const b = atStart ? p1 : p0;
          const ai = atStart ? wIn0 : wIn1;
          const bi = atStart ? wIn1 : wIn0;
          const ao = Math.max(ai, atStart ? wOut0 : wOut1);
          const bo = Math.max(bi, atStart ? wOut1 : wOut0);

          const aix = a.cx + a.px * ai, aiz = a.cz + a.pz * ai;
          const aox = a.cx + a.px * ao, aoz = a.cz + a.pz * ao;
          const bix = b.cx + b.px * bi, biz = b.cz + b.pz * bi;
          const box = b.cx + b.px * bo, boz = b.cz + b.pz * bo;
          const swV0 = a.d / 4, swV1 = b.d / 4;
          const dropA = a.y - SIDEWALK_SKIRT_DROP_M;
          const dropB = b.y - SIDEWALK_SKIRT_DROP_M;
          const sdx = box - aox, sdz = boz - aoz;
          const slen = Math.hypot(sdx, sdz) || 1;
          const pnX = (-sdz / slen) * sign;
          const pnZ = (sdx / slen) * sign;

          if (isLeft) {
            pushTri(bridgeSidewalkBuf, aox, a.y, aoz, box, b.y, boz, bix, b.y, biz, 0, 1, 0, 0.5, swV0, 0.5, swV1, 0.35, swV1, swR, swG, swB);
            pushTri(bridgeSidewalkBuf, aox, a.y, aoz, bix, b.y, biz, aix, a.y, aiz, 0, 1, 0, 0.5, swV0, 0.35, swV1, 0.35, swV0, swR, swG, swB);
            pushTri(bridgeSidewalkBuf, aox, dropA, aoz, box, dropB, boz, box, b.y, boz, pnX, 0, pnZ, 0, swV0, 0, swV1, 0.12, swV1, edgeR, edgeG, edgeB);
            pushTri(bridgeSidewalkBuf, aox, dropA, aoz, box, b.y, boz, aox, a.y, aoz, pnX, 0, pnZ, 0, swV0, 0.12, swV1, 0.12, swV0, edgeR, edgeG, edgeB);
          } else {
            pushTri(bridgeSidewalkBuf, aix, a.y, aiz, bix, b.y, biz, box, b.y, boz, 0, 1, 0, 0.35, swV0, 0.35, swV1, 0.5, swV1, swR, swG, swB);
            pushTri(bridgeSidewalkBuf, aix, a.y, aiz, box, b.y, boz, aox, a.y, aoz, 0, 1, 0, 0.35, swV0, 0.5, swV1, 0.5, swV0, swR, swG, swB);
            pushTri(bridgeSidewalkBuf, box, dropB, boz, aox, dropA, aoz, aox, a.y, aoz, pnX, 0, pnZ, 0, swV1, 0, swV0, 0.12, swV0, edgeR, edgeG, edgeB);
            pushTri(bridgeSidewalkBuf, box, dropB, boz, aox, a.y, aoz, box, b.y, boz, pnX, 0, pnZ, 0, swV1, 0.12, swV0, 0.12, swV1, edgeR, edgeG, edgeB);
          }
        }
      }
    };

    for (const [brIdx, arr] of fpIntegration.leftBridgeSwWByProfile.entries()) {
      const br = profiles[brIdx];
      if (!br.isBridge || br.count < 2) continue;
      fillAbutmentTransition(brIdx, true, arr[0], br.perpX[0], br.perpZ[0]);
      fillAbutmentTransition(brIdx, false, arr[br.count - 1], br.perpX[br.count - 1], br.perpZ[br.count - 1]);
    }
    for (const [brIdx, arr] of fpIntegration.rightBridgeSwWByProfile.entries()) {
      const br = profiles[brIdx];
      if (!br.isBridge || br.count < 2) continue;
      fillAbutmentTransition(brIdx, true, arr[0], -br.perpX[0], -br.perpZ[0]);
      fillAbutmentTransition(brIdx, false, arr[br.count - 1], -br.perpX[br.count - 1], -br.perpZ[br.count - 1]);
    }
  }

  return {
    roads: finalizeFastLayerBuf(roadBuf),
    unpavedRoads: finalizeFastLayerBuf(unpavedRoadBuf),
    plainRoads: finalizeFastLayerBuf(plainRoadBuf),
    footpaths: finalizeFastLayerBuf(footpathBuf),
    bridges: finalizeFastLayerBuf(bridgeBuf),
    tunnelPortals: finalizeFastLayerBuf(portalBuf),
    bridgeSidewalks: finalizeFastLayerBuf(bridgeSidewalkBuf),
    bridgeMarkings: finalizeFastLayerBuf(bridgeMarkingsBuf),
    shoulderCollisionTris: new Float32Array(shoulderTris),
    shoulderCollisionMeta: new Uint8Array(shoulderMeta),
    shoulderTriCount: shoulderMeta.length,
    absorbedFootpathOsmIds:
      absorbedFootpathOsmIdSet.size > 0
        ? Array.from(absorbedFootpathOsmIdSet).sort((a, b) => a - b)
        : undefined,
  };
}


export function buildJunctionGeometryAndMarkings(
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
  const juncBuf = makeFastLayerBuf(1024);
  const markBuf = makeFastLayerBuf(512);
  const concBuf = makeFastLayerBuf(256);
  const triCoords: number[] = [];
  const triMeta: number[] = [];
  const multiJuncComplex = computeMultiJunctionPairHulls(junctions);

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

  const deckCheckProfiles: Array<{
    pr: ConformedRoadProfile;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }> = [];
  if (fixWinding && roadProfiles) {
    for (let pi = 0; pi < roadProfiles.length; pi++) {
      const pr = roadProfiles[pi];
      if (!pr || pr.isBridge || pr.road.tunnel || pr.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || pr.count < 2) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < pr.count; k++) {
        const x = pr.xs[k], z = pr.zs[k];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      deckCheckProfiles.push({
        pr,
        minX: minX - pr.halfW - 1.0,
        maxX: maxX + pr.halfW + 1.0,
        minZ: minZ - pr.halfW - 1.0,
        maxZ: maxZ + pr.halfW + 1.0,
      });
    }
  }
  const deckQx = [0, 0, 0, 0];
  const deckQz = [0, 0, 0, 0];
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
    const jDeckCandidates =
      deckCheckProfiles.length > 0
        ? deckCheckProfiles.filter(
            (dp) => dp.maxX >= j.minX - 2 && dp.minX <= j.maxX + 2 && dp.maxZ >= j.minZ - 2 && dp.minZ <= j.maxZ + 2
          )
        : [];
    const hitsAdjacentRoadDeck = (sx: number, sz: number, refY: number): boolean => {
      if (jDeckCandidates.length === 0) return false;
      for (let pi = 0; pi < jDeckCandidates.length; pi++) {
        const dp = jDeckCandidates[pi];
        if (sx < dp.minX || sx > dp.maxX || sz < dp.minZ || sz > dp.maxZ) continue;
        const pr = dp.pr;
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
          const roadMidY = 0.5 * (pr.ys[k] + pr.ys[k + 1]);
          if (roadMidY > refY + 1.2 || roadMidY < refY - 3.2) continue;
          deckQx[0] = l0x; deckQx[1] = l1x; deckQx[2] = r1x; deckQx[3] = r0x;
          deckQz[0] = l0z; deckQz[1] = l1z; deckQz[2] = r1z; deckQz[3] = r0z;
          if (pointInPolyXZ(sx, sz, deckQx, deckQz)) return true;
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
      const edgeNx = new Float64Array(pCount);
      const edgeNz = new Float64Array(pCount);
      const edgeLenArr = new Float64Array(pCount);
      for (let e = 0; e < pCount; e++) {
        const e1 = (e + 1) % pCount;
        const dx = pX[e1] - pX[e];
        const dz = pZ[e1] - pZ[e];
        const len = Math.hypot(dx, dz);
        edgeLenArr[e] = len;
        if (len < 1e-6) continue;
        // Deterministic outward normal from polygon winding (independent of tile center)
        let nx = (dz / len) * outerSign;
        let nz = (-dx / len) * outerSign;
        if (!fixWinding) {
          const mx = 0.5 * (pX[e] + pX[e1]) - j.centerX;
          const mz = 0.5 * (pZ[e] + pZ[e1]) - j.centerZ;
          if (nx * mx + nz * mz < 0) {
            nx = -nx;
            nz = -nz;
          }
        }
        edgeNx[e] = nx;
        edgeNz[e] = nz;
      }

      // Precompute shared mitered per-vertex outward offsets for !jHasSw shoulders so
      // adjacent curved segments share exact corners (no V-gaps) and leg-mouth corners
      // match the attached straight road ribbon's perpendicular shoulder offset.
      const vOffX = !jHasSw && !isBridgeDeckJ ? new Float64Array(pCount) : null;
      const vOffZ = !jHasSw && !isBridgeDeckJ ? new Float64Array(pCount) : null;
      if (vOffX && vOffZ && pCount >= 3) {
        const findAdjacentValidEdge = (startV: number, step: -1 | 1): number => {
          let e = step === -1 ? (startV - 1 + pCount) % pCount : startV;
          for (let tries = 0; tries < pCount; tries++) {
            if (pLeg[e] || edgeLenArr[e] >= 0.02) return e;
            e = (e + step + pCount) % pCount;
          }
          return step === -1 ? (startV - 1 + pCount) % pCount : startV;
        };
        for (let v = 0; v < pCount; v++) {
          const prevE = findAdjacentValidEdge(v, -1);
          const nextE = findAdjacentValidEdge(v, 1);
          const prevIsLeg = Boolean(pLeg[prevE]);
          const nextIsLeg = Boolean(pLeg[nextE]);
          if (prevIsLeg && nextIsLeg) {
            continue;
          } else if (prevIsLeg && !nextIsLeg) {
            const nNx = edgeNx[nextE];
            const nNz = edgeNz[nextE];
            const pLen = edgeLenArr[prevE];
            if (pLen > 1e-4) {
              const p1 = (prevE + 1) % pCount;
              const ox = (pX[p1] - pX[prevE]) / pLen;
              const oz = (pZ[p1] - pZ[prevE]) / pLen;
              if (ox * nNx + oz * nNz > 0.2) {
                vOffX[v] = ox;
                vOffZ[v] = oz;
                continue;
              }
            }
            vOffX[v] = nNx;
            vOffZ[v] = nNz;
          } else if (!prevIsLeg && nextIsLeg) {
            const pNx = edgeNx[prevE];
            const pNz = edgeNz[prevE];
            const lLen = edgeLenArr[nextE];
            if (lLen > 1e-4) {
              const n1 = (nextE + 1) % pCount;
              const ox = -(pX[n1] - pX[nextE]) / lLen;
              const oz = -(pZ[n1] - pZ[nextE]) / lLen;
              if (ox * pNx + oz * pNz > 0.2) {
                vOffX[v] = ox;
                vOffZ[v] = oz;
                continue;
              }
            }
            vOffX[v] = pNx;
            vOffZ[v] = pNz;
          } else {
            const n0x = edgeNx[prevE];
            const n0z = edgeNz[prevE];
            const n1x = edgeNx[nextE];
            const n1z = edgeNz[nextE];
            const bx = n0x + n1x;
            const bz = n0z + n1z;
            const bLen = Math.hypot(bx, bz);
            if (bLen > 1e-4) {
              const mx = bx / bLen;
              const mz = bz / bLen;
              const dot = mx * n1x + mz * n1z;
              const miter = dot > 0.25 ? Math.min(1.6, 1 / dot) : 1.0;
              vOffX[v] = mx * miter;
              vOffZ[v] = mz * miter;
            } else {
              vOffX[v] = n1x;
              vOffZ[v] = n1z;
            }
          }
        }
      }

      for (let e = 0; e < pCount; e++) {
        if (pLeg[e]) continue;
        const e1 = (e + 1) % pCount;
        const ax = pX[e];
        const az = pZ[e];
        const bx = pX[e1];
        const bz = pZ[e1];
        const edgeLen = edgeLenArr[e];
        if (fixWinding && edgeLen < 0.02) continue;
        const yA = evalJunctionSurfaceY(j, ax, az);
        const yB = evalJunctionSurfaceY(j, bx, bz);
        const isCutEdge = Boolean(fixWinding && pCutOverLower && pCutOverLower[e]);

        const dx = bx - ax;
        const dz = bz - az;
        const nx = edgeNx[e];
        const nz = edgeNz[e];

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
        const skirtDropM = fixWinding ? Math.max(ROAD_SKIRT_DROP_M, 2.5) : ROAD_SKIRT_DROP_M;
        const syA = Math.max(yA - skirtDropM, Math.min(yA - 0.05, tA - 0.15));
        const syB = Math.max(yB - skirtDropM, Math.min(yB - 0.05, tB - 0.15));
        if (!jHasSw) {
          let saX = ax + (vOffX ? vOffX[e] : nx) * ROAD_SKIRT_WIDTH_M;
          let saZ = az + (vOffZ ? vOffZ[e] : nz) * ROAD_SKIRT_WIDTH_M;
          let sbX = bx + (vOffX ? vOffX[e1] : nx) * ROAD_SKIRT_WIDTH_M;
          let sbZ = bz + (vOffZ ? vOffZ[e1] : nz) * ROAD_SKIRT_WIDTH_M;
          // Guard against miter self-intersection on extreme sub-meter concave notches
          if ((sbX - saX) * dx + (sbZ - saZ) * dz <= 0) {
            saX = ax + nx * ROAD_SKIRT_WIDTH_M;
            saZ = az + nz * ROAD_SKIRT_WIDTH_M;
            sbX = bx + nx * ROAD_SKIRT_WIDTH_M;
            sbZ = bz + nz * ROAD_SKIRT_WIDTH_M;
          }
          // Flat drivable junction shoulder extending outward at exact junction deck elevation (yA, yB)
          const topCrossY = (sbZ - az) * (bx - ax) - (sbX - ax) * (bz - az);
          if (topCrossY >= 0) {
            pushTri(juncBuf, ax, yA, az, sbX, yB, sbZ, bx, yB, bz, pnx, pny, pnz, ax * 0.1, az * 0.1, sbX * 0.1, sbZ * 0.1, bx * 0.1, bz * 0.1, tint, tint, tint);
            pushTri(juncBuf, ax, yA, az, saX, yA, saZ, sbX, yB, sbZ, pnx, pny, pnz, ax * 0.1, az * 0.1, saX * 0.1, saZ * 0.1, sbX * 0.1, sbZ * 0.1, tint, tint, tint);
            triCoords.push(ax, yA, az, sbX, yB, sbZ, bx, yB, bz, ax, yA, az, saX, yA, saZ, sbX, yB, sbZ);
            triMeta.push(metaByte, metaByte);
          } else {
            pushTri(juncBuf, ax, yA, az, bx, yB, bz, sbX, yB, sbZ, pnx, pny, pnz, ax * 0.1, az * 0.1, bx * 0.1, bz * 0.1, sbX * 0.1, sbZ * 0.1, tint, tint, tint);
            pushTri(juncBuf, ax, yA, az, sbX, yB, sbZ, saX, yA, saZ, pnx, pny, pnz, ax * 0.1, az * 0.1, sbX * 0.1, sbZ * 0.1, saX * 0.1, saZ * 0.1, tint, tint, tint);
            triCoords.push(ax, yA, az, bx, yB, bz, sbX, yB, sbZ, ax, yA, az, sbX, yB, sbZ, saX, yA, saZ);
            triMeta.push(metaByte, metaByte);
          }
          // Vertical outer drop lip into terrain
          pushOrientedQuad(juncBuf, saX, syA, saZ, sbX, syB, sbZ, sbX, yB, sbZ, saX, yA, saZ, nx, 0, nz, 0, 0, 0.12, 1, skirtTint, skirtTint, skirtTint);
        } else {
          // Junction has raised sidewalks flush at its outer edge: drop straight down at (ax, az)-(bx, bz) to prevent sidewalk clipping.
          pushOrientedQuad(juncBuf, ax, syA, az, bx, syB, bz, bx, yB, bz, ax, yA, az, nx, 0, nz, 0, 0, 0.12, 1, skirtTint, skirtTint, skirtTint);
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
      if (isPlainAsphaltRoad(leg)) continue;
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

      // Skip markings on short inter-junction connectors or legs lying inside a multi-junction complex.
      const inMultiJuncZone =
        multiJuncComplex.pairedJunctionIds.has(j.id) &&
        ((attached != null && attached.endsAtOtherRealJ && attached.chainLen <= MULTI_JUNC_CONNECTOR_MAX_LEN_M) ||
          isPointInAnyMultiJunctionPairHull(
            leg.cutX + dirX * 2.5,
            j.surfaceY,
            leg.cutZ + dirZ * 2.5,
            multiJuncComplex.hulls,
            0.5
          ));
      const skipStubMarkings =
        inMultiJuncZone ||
        (fixWinding && attached != null && attached.endsAtOtherRealJ && attached.chainLen < 4.0 && !j.hasTrafficSignal);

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

  // Fill narrow, fully enclosed triangular/sliver pocket holes left between tightly
  // clustered co-level junctions and their connecting roads (e.g. acute Y/triangle loops
  // too narrow for sidewalks or islands, where terrain would otherwise poke through).
  if (multiJuncComplex.hulls.length > 0 && roadProfiles && roadProfiles.length > 0) {
    const halfTile = tileSizeM * 0.5;
    const jById = new Map<string, ComputedJunction>();
    for (let ji = 0; ji < junctions.length; ji++) {
      jById.set(junctions[ji].id, junctions[ji]);
    }
    const adj = new Map<string, Set<string>>();
    for (let hi = 0; hi < multiJuncComplex.hulls.length; hi++) {
      const h = multiJuncComplex.hulls[hi];
      let sa = adj.get(h.idA);
      if (!sa) {
        sa = new Set<string>();
        adj.set(h.idA, sa);
      }
      sa.add(h.idB);
      let sb = adj.get(h.idB);
      if (!sb) {
        sb = new Set<string>();
        adj.set(h.idB, sb);
      }
      sb.add(h.idA);
    }

    const visited = new Set<string>();
    const toClipPath = (xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): ClipperLib.IntPoint[] => {
      const path: ClipperLib.IntPoint[] = new Array(xs.length);
      for (let i = 0; i < xs.length; i++) {
        path[i] = {
          X: Math.round(xs[i] * ROAD_CLIP_SCALE_MM),
          Y: Math.round(zs[i] * ROAD_CLIP_SCALE_MM),
        };
      }
      if (!ClipperLib.Clipper.Orientation(path)) path.reverse();
      return path;
    };
    const nearestEdgeLerpY = (
      px: number,
      pz: number,
      xs: ReadonlyArray<number>,
      zs: ReadonlyArray<number>,
      ys: ReadonlyArray<number>
    ): { dist: number; y: number } => {
      let bestSq = Infinity;
      let bestY = ys[0] ?? 0;
      const n = xs.length;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const ax = xs[k];
        const az = zs[k];
        const dx = xs[i] - ax;
        const dz = zs[i] - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const ex = px - (ax + dx * t);
        const ez = pz - (az + dz * t);
        const dSq = ex * ex + ez * ez;
        if (dSq < bestSq) {
          bestSq = dSq;
          bestY = ys[k] + (ys[i] - ys[k]) * t;
        }
      }
      return { dist: Math.sqrt(bestSq), y: bestY };
    };

    const emittedHoleKeys = new Set<string>();
    for (const startId of adj.keys()) {
      if (visited.has(startId)) continue;
      const queue = [startId];
      visited.add(startId);
      const compJuncs: ComputedJunction[] = [];
      let hasOwned = false;
      let hasClippedHole = false;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let sumY = 0;
      let minCls = 7;

      while (queue.length > 0) {
        const cid = queue.pop()!;
        const cj = jById.get(cid);
        if (cj && !cj.isBridgeDeck && cj.polyX.length >= 3) {
          compJuncs.push(cj);
          if (cj.ownedByTile) hasOwned = true;
          if (cj.clippedHoles && cj.clippedHoles.length > 0) hasClippedHole = true;
          if (cj.minX < minX) minX = cj.minX;
          if (cj.maxX > maxX) maxX = cj.maxX;
          if (cj.minZ < minZ) minZ = cj.minZ;
          if (cj.maxZ > maxZ) maxZ = cj.maxZ;
          sumY += cj.surfaceY;
          if (cj.minRoadClass < minCls) minCls = cj.minRoadClass;
        }
        const nbrs = adj.get(cid);
        if (nbrs) {
          for (const nid of nbrs) {
            if (!visited.has(nid)) {
              visited.add(nid);
              queue.push(nid);
            }
          }
        }
      }

      if (!hasOwned || hasClippedHole || compJuncs.length < 2) continue;

      const avgY = sumY / compJuncs.length;
      const pad = 2.0;
      const cMinX = minX - pad;
      const cMaxX = maxX + pad;
      const cMinZ = minZ - pad;
      const cMaxZ = maxZ + pad;

      const clipper = new ClipperLib.Clipper();
      const roadQuads: Array<{ xs: number[]; zs: number[]; ys: number[] }> = [];

      for (let ji = 0; ji < compJuncs.length; ji++) {
        const cj = compJuncs[ji];
        const path = toClipPath(cj.polyX, cj.polyZ);
        if (Math.abs(ClipperLib.Clipper.Area(path)) >= 100) {
          clipper.AddPath(path, ClipperLib.PolyType.ptSubject, true);
        }
      }

      for (let pi = 0; pi < roadProfiles.length; pi++) {
        const prof = roadProfiles[pi];
        if (!prof || prof.isBridge || prof.road.tunnel || prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || prof.count < 2) {
          continue;
        }
        for (let k = 0; k < prof.count - 1; k++) {
          const l0x = prof.xs[k] + prof.lOffX[k];
          const l0z = prof.zs[k] + prof.lOffZ[k];
          const r0x = prof.xs[k] + prof.rOffX[k];
          const r0z = prof.zs[k] + prof.rOffZ[k];
          const l1x = prof.xs[k + 1] + prof.lOffX[k + 1];
          const l1z = prof.zs[k + 1] + prof.lOffZ[k + 1];
          const r1x = prof.xs[k + 1] + prof.rOffX[k + 1];
          const r1z = prof.zs[k + 1] + prof.rOffZ[k + 1];
          if (Math.max(l0x, r0x, l1x, r1x) < cMinX || Math.min(l0x, r0x, l1x, r1x) > cMaxX) continue;
          if (Math.max(l0z, r0z, l1z, r1z) < cMinZ || Math.min(l0z, r0z, l1z, r1z) > cMaxZ) continue;
          const midY = 0.5 * (prof.ys[k] + prof.ys[k + 1]);
          if (Math.abs(midY - avgY) > MULTI_JUNC_PAIR_MAX_DY_M) continue;
          const qxs = [l0x, r0x, r1x, l1x];
          const qzs = [l0z, r0z, r1z, l1z];
          const qys = [prof.leftYs[k], prof.rightYs[k], prof.rightYs[k + 1], prof.leftYs[k + 1]];
          const qPath = toClipPath(qxs, qzs);
          if (Math.abs(ClipperLib.Clipper.Area(qPath)) >= 100) {
            clipper.AddPath(qPath, ClipperLib.PolyType.ptSubject, true);
            roadQuads.push({ xs: qxs, zs: qzs, ys: qys });
          }
        }
      }

      const tree = new ClipperLib.PolyTree();
      clipper.Execute(
        ClipperLib.ClipType.ctUnion,
        tree,
        ClipperLib.PolyFillType.pftNonZero,
        ClipperLib.PolyFillType.pftNonZero
      );

      const tint = minCls <= 1 ? 0.94 : minCls === 5 ? 1.18 : 1.0;
      const metaByte = (0 & 3) | ((Math.max(0, Math.min(7, minCls)) & 7) << 2);

      const sampleSurfaceY = (px: number, pz: number): number => {
        let bestDist = Infinity;
        let sumBestY = 0;
        let countBest = 0;
        const consider = (dist: number, y: number) => {
          if (dist < bestDist - 0.02) {
            bestDist = dist;
            sumBestY = y;
            countBest = 1;
          } else if (Math.abs(dist - bestDist) <= 0.02) {
            sumBestY += y;
            countBest++;
          }
        };
        for (let ji = 0; ji < compJuncs.length; ji++) {
          const cj = compJuncs[ji];
          if (px < cj.minX - 0.5 || px > cj.maxX + 0.5 || pz < cj.minZ - 0.5 || pz > cj.maxZ + 0.5) continue;
          const d = minDistToPolyEdgesXZ(px, pz, cj.polyX, cj.polyZ);
          consider(d, evalJunctionSurfaceY(cj, px, pz));
        }
        for (let qi = 0; qi < roadQuads.length; qi++) {
          const rq = roadQuads[qi];
          const res = nearestEdgeLerpY(px, pz, rq.xs, rq.zs, rq.ys);
          consider(res.dist, res.y);
        }
        return countBest > 0 ? sumBestY / countBest : avgY;
      };

      const visitNode = (node: ClipperLib.PolyNode) => {
        const children = node.Childs();
        for (let ci = 0; ci < children.length; ci++) {
          const ch = children[ci];
          if (ch.IsHole()) {
            const cleaned = ClipperLib.Clipper.CleanPolygon(ch.Contour(), 5);
            if (cleaned.length >= 3) {
              const areaM2 =
                Math.abs(ClipperLib.Clipper.Area(cleaned)) / (ROAD_CLIP_SCALE_MM * ROAD_CLIP_SCALE_MM);
              if (areaM2 >= JUNCTION_POCKET_MIN_AREA_M2 && areaM2 <= JUNCTION_POCKET_MAX_AREA_M2) {
                let perimM = 0;
                let cxSum = 0;
                let czSum = 0;
                const hxs: number[] = new Array(cleaned.length);
                const hzs: number[] = new Array(cleaned.length);
                for (let k = 0; k < cleaned.length; k++) {
                  const x0 = cleaned[k].X / ROAD_CLIP_SCALE_MM;
                  const z0 = cleaned[k].Y / ROAD_CLIP_SCALE_MM;
                  hxs[k] = x0;
                  hzs[k] = z0;
                  cxSum += x0;
                  czSum += z0;
                  const k1 = (k + 1) % cleaned.length;
                  const x1 = cleaned[k1].X / ROAD_CLIP_SCALE_MM;
                  const z1 = cleaned[k1].Y / ROAD_CLIP_SCALE_MM;
                  perimM += Math.hypot(x1 - x0, z1 - z0);
                }
                const inradiusEst = perimM > 1e-6 ? (2 * areaM2) / perimM : Infinity;
                const hcx = cxSum / cleaned.length;
                const hcz = czSum / cleaned.length;
                const dedupKey = `${Math.round(hcx * 10)}:${Math.round(hcz * 10)}`;
                if (
                  inradiusEst <= JUNCTION_POCKET_MAX_INRADIUS_M &&
                  hcx >= -halfTile &&
                  hcx < halfTile &&
                  hcz >= -halfTile &&
                  hcz < halfTile &&
                  !emittedHoleKeys.has(dedupKey) &&
                  !(nearWallFn && nearWallFn(hcx, hcz))
                ) {
                  const hys: number[] = new Array(cleaned.length);
                  let minY = Infinity;
                  let maxY = -Infinity;
                  for (let k = 0; k < cleaned.length; k++) {
                    const yv = sampleSurfaceY(hxs[k], hzs[k]);
                    hys[k] = yv;
                    if (yv < minY) minY = yv;
                    if (yv > maxY) maxY = yv;
                  }
                  if (maxY - minY <= 1.2) {
                    const contour = hxs.map((vx, k) => new THREE.Vector2(vx, hzs[k]));
                    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
                    if (tris.length > 0) {
                      emittedHoleKeys.add(dedupKey);
                      for (let ti = 0; ti < tris.length; ti++) {
                        let [ia, ib, ic] = tris[ti];
                        let ax = hxs[ia], ay = hys[ia], az = hzs[ia];
                        let bx = hxs[ib], by = hys[ib], bz = hzs[ib];
                        let cx = hxs[ic], cy = hys[ic], cz = hzs[ic];
                        const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
                        if (Math.abs(crossY) < 1e-4) continue;
                        if (crossY < 0) {
                          const tx = bx, ty = by, tz = bz;
                          bx = cx; by = cy; bz = cz;
                          cx = tx; cy = ty; cz = tz;
                        }
                        const ux = bx - ax, uy = by - ay, uz = bz - az;
                        const vx = cx - ax, vy = cy - ay, vz = cz - az;
                        let nx = uy * vz - uz * vy;
                        let ny = uz * vx - ux * vz;
                        let nz = ux * vy - uy * vx;
                        const nLen = Math.hypot(nx, ny, nz) || 1;
                        nx /= nLen;
                        ny /= nLen;
                        nz /= nLen;
                        if (ny < 0) {
                          nx = -nx;
                          ny = -ny;
                          nz = -nz;
                        }
                        pushTri(
                          juncBuf,
                          ax, ay, az,
                          bx, by, bz,
                          cx, cy, cz,
                          nx, ny, nz,
                          ax * 0.1, az * 0.1,
                          bx * 0.1, bz * 0.1,
                          cx * 0.1, cz * 0.1,
                          tint, tint, tint
                        );
                        triCoords.push(ax, ay, az, bx, by, bz, cx, cy, cz);
                        triMeta.push(metaByte);
                      }
                    }
                  }
                }
              }
            }
          }
          visitNode(ch);
        }
      };
      visitNode(tree);
    }
  }

  return {
    geometry: finalizeFastLayerBuf(juncBuf),
    markings: finalizeFastLayerBuf(markBuf),
    concreteGeometry: finalizeFastLayerBuf(concBuf),
    collisionTris: new Float32Array(triCoords),
    collisionMeta: new Uint8Array(triMeta),
    triCount: triMeta.length,
  };
}

/**
 * Emits a terrain-conformed polygon triangle recursively subdivided along long edges
 * so parks and plazas hug hillside curvature and follow the road-graded heightfield underneath streets.
 */
export function emitSubdividedConformedTri(
  buf: FastLayerBuffer,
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
  clipTrenchVoid = false,
  knownObstacleFree = false,
  drapeToTerrainGrid = true
): void {
  let skipClipCheck = knownObstacleFree || !greenClipIndex;
  if (depth > 0) {
    const dabSq = (bx - ax) * (bx - ax) + (bz - az) * (bz - az);
    const dbcSq = (cx - bx) * (cx - bx) + (cz - bz) * (cz - bz);
    const dcaSq = (ax - cx) * (ax - cx) + (az - cz) * (az - cz);
    const maxSq = dabSq > dbcSq ? (dabSq > dcaSq ? dabSq : dcaSq) : (dbcSq > dcaSq ? dbcSq : dcaSq);
    if (maxSq > maxEdgeSq) {
      let shouldSplit = true;
      let mx = 0, mz = 0, my = 0;
      let nx = 0, nz = 0, ny = 0;
      let ox = 0, oz = 0, oy = 0;
      let midsComputed = false;

      if (!skipClipCheck && greenClipIndex && maxSq <= 64.0 * 64.0) {
        const minX = (ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx)) - 0.5;
        const maxX = (ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx)) + 0.5;
        const minZ = (az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz)) - 0.5;
        const maxZ = (az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz)) + 0.5;
        const minY = (ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy)) - 0.6;
        const maxY = (ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy)) + 0.6;
        if (
          !hasGreenClipObstacleInAABB(minX, maxX, minZ, maxZ, minY, maxY, greenClipIndex, {
            clipTrenchVoid,
          })
        ) {
          skipClipCheck = true;
        }
      }

      if (skipClipCheck) {
        if (drapeToTerrainGrid) {
          // Exact terrain-triangle draping handles any slope, cell diagonal, or graded cut
          // directly without further recursive subdivision.
          shouldSplit = false;
        } else if (maxSq <= 16.0 * 16.0) {
          // Mid-ring fast path: only keep splitting if edges > 16 m or curvature > 0.08 m.
          mx = (ax + bx) * 0.5;
          mz = (az + bz) * 0.5;
          my = sampleLocalTileHeightY(grid, tileSizeM, mx, mz) + yOffset;
          nx = (bx + cx) * 0.5;
          nz = (bz + cz) * 0.5;
          ny = sampleLocalTileHeightY(grid, tileSizeM, nx, nz) + yOffset;
          ox = (cx + ax) * 0.5;
          oz = (cz + az) * 0.5;
          oy = sampleLocalTileHeightY(grid, tileSizeM, ox, oz) + yOffset;
          midsComputed = true;
          const errAB = Math.abs(my - (ay + by) * 0.5);
          const errBC = Math.abs(ny - (by + cy) * 0.5);
          const errCA = Math.abs(oy - (cy + ay) * 0.5);
          if (errAB <= 0.08 && errBC <= 0.08 && errCA <= 0.08) {
            shouldSplit = false;
          }
        }
      }

      if (shouldSplit) {
        if (!midsComputed) {
          mx = (ax + bx) * 0.5;
          mz = (az + bz) * 0.5;
          my = sampleLocalTileHeightY(grid, tileSizeM, mx, mz) + yOffset;
          nx = (bx + cx) * 0.5;
          nz = (bz + cz) * 0.5;
          ny = sampleLocalTileHeightY(grid, tileSizeM, nx, nz) + yOffset;
          ox = (cx + ax) * 0.5;
          oz = (cz + az) * 0.5;
          oy = sampleLocalTileHeightY(grid, tileSizeM, ox, oz) + yOffset;
        }
        const nextDepth = depth - 1;
        emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, ax, az, ay, mx, mz, my, ox, oz, oy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid, skipClipCheck, drapeToTerrainGrid);
        emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, mx, mz, my, bx, bz, by, nx, nz, ny, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid, skipClipCheck, drapeToTerrainGrid);
        emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, ox, oz, oy, nx, nz, ny, cx, cz, cy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid, skipClipCheck, drapeToTerrainGrid);
        emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, mx, mz, my, nx, nz, ny, ox, oz, oy, r, g, b, maxEdgeSq, nextDepth, greenClipIndex, clipTrenchVoid, skipClipCheck, drapeToTerrainGrid);
        return;
      }
    }
  }

  // Upward surface normal matching local triangle slope (used when not draping)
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

  if (greenClipIndex && !skipClipCheck) {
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
          if (drapeToTerrainGrid) {
            if (crossY <= 0) {
              drapeTriangleToTerrainGrid(buf, grid, tileSizeM, yOffset, pa.x, pa.y, 0, 0, fnx, fny, fnz, pb.x, pb.y, 0, 0, fnx, fny, fnz, pc.x, pc.y, 0, 0, fnx, fny, fnz, r, g, b, true, true);
            } else {
              drapeTriangleToTerrainGrid(buf, grid, tileSizeM, yOffset, pa.x, pa.y, 0, 0, fnx, fny, fnz, pc.x, pc.y, 0, 0, fnx, fny, fnz, pb.x, pb.y, 0, 0, fnx, fny, fnz, r, g, b, true, true);
            }
          } else {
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
      }
      return;
    }
  }

  if (drapeToTerrainGrid) {
    drapeTriangleToTerrainGrid(
      buf, grid, tileSizeM, yOffset,
      ax, az, 0, 0, fnx, fny, fnz,
      bx, bz, 0, 0, fnx, fny, fnz,
      cx, cz, 0, 0, fnx, fny, fnz,
      r, g, b, true, true
    );
    return;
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

export function appendPolygonFlat(
  buf: FastLayerBuffer,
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
  clipTrenchVoid = false,
  drapeToTerrainGrid = maxEdgeM < 20.0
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
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, a.x, a.y, vertYs[ia], bPt.x, bPt.y, vertYs[ib], c.x, c.y, vertYs[ic], r, g, b, maxEdgeSq, maxDepth, greenClipIndex, clipTrenchVoid, false, drapeToTerrainGrid);
    } else {
      emitSubdividedConformedTri(buf, grid, tileSizeM, yOffset, a.x, a.y, vertYs[ia], c.x, c.y, vertYs[ic], bPt.x, bPt.y, vertYs[ib], r, g, b, maxEdgeSq, maxDepth, greenClipIndex, clipTrenchVoid, false, drapeToTerrainGrid);
    }
  }
}

/**
 * Closes narrow co-level asphalt seam slits (<= 2 * closeRadiusMm wide) between adjacent
 * road and junction polygons using a Clipper morphological closing (closed(U) - U).
 * Only tiny gap-fill polygons whose boundary stays within a single elevation level
 * (maxY - minY <= 0.6 m) are emitted into plain unmarked asphalt.
 */
export function fillAsphaltSeamCracks(
  intersections: RawNonIndexedGeometryData | null,
  roads: RawNonIndexedGeometryData | null,
  closeRadiusMm = 100
): RawNonIndexedGeometryData | null {
  if (!intersections && !roads) return null;
  if (closeRadiusMm <= 0) return null;

  const SCALE = 1000;
  const MIN_GAP_AREA_MM2 = 3000; // 0.003 m²
  const MAX_GAP_AREA_MM2 = 2_500_000; // 2.5 m²
  const MAX_GAP_DY_M = 0.6;
  const CELL_M = 16;
  const INV_CELL = 1 / CELL_M;

  interface EdgeSample {
    ax: number; az: number; ay: number;
    bx: number; bz: number; by: number;
    nx: number; ny: number; nz: number;
  }

  const trisMm: Array<Array<{ X: number; Y: number }>> = [];
  const edges: EdgeSample[] = [];
  const buckets = new Map<number, number[]>();
  const bucketKey = (cx: number, cz: number) => ((cx + 512) << 12) | (cz + 512);
  const insertEdge = (eIdx: number, minX: number, maxX: number, minZ: number, maxZ: number) => {
    const c0 = Math.floor(minX * INV_CELL);
    const c1 = Math.floor(maxX * INV_CELL);
    const r0 = Math.floor(minZ * INV_CELL);
    const r1 = Math.floor(maxZ * INV_CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = bucketKey(c, r);
        let list = buckets.get(k);
        if (!list) { list = []; buckets.set(k, list); }
        list.push(eIdx);
      }
    }
  };

  const ingest = (geom: RawNonIndexedGeometryData | null) => {
    if (!geom) return;
    const pos = geom.positions;
    const norm = geom.normals;
    for (let i = 0; i < pos.length; i += 9) {
      const y0 = pos[i + 1], y1 = pos[i + 4], y2 = pos[i + 7];
      if (Math.max(y0, y1, y2) - Math.min(y0, y1, y2) > 1.0) continue; // skip vertical skirts
      const nyAvg = norm ? (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3 : 1;
      if (nyAvg < 0.5) continue;
      const x0 = pos[i], z0 = pos[i + 2];
      const x1 = pos[i + 3], z1 = pos[i + 5];
      const x2 = pos[i + 6], z2 = pos[i + 8];
      const path = [
        { X: Math.round(x0 * SCALE), Y: Math.round(z0 * SCALE) },
        { X: Math.round(x1 * SCALE), Y: Math.round(z1 * SCALE) },
        { X: Math.round(x2 * SCALE), Y: Math.round(z2 * SCALE) },
      ];
      const area = ClipperLib.Clipper.Area(path);
      if (Math.abs(area) < 1000) continue;
      if (area < 0) path.reverse();
      trisMm.push(path);

      const n0x = norm ? norm[i] : 0, n0y = norm ? norm[i + 1] : 1, n0z = norm ? norm[i + 2] : 0;
      const n1x = norm ? norm[i + 3] : 0, n1y = norm ? norm[i + 4] : 1, n1z = norm ? norm[i + 5] : 0;
      const n2x = norm ? norm[i + 6] : 0, n2y = norm ? norm[i + 7] : 1, n2z = norm ? norm[i + 8] : 0;
      const addE = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, anx: number, any: number, anz: number, bnx: number, bny: number, bnz: number) => {
        let nx = 0.5 * (anx + bnx), ny = 0.5 * (any + bny), nz = 0.5 * (anz + bnz);
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const ei = edges.length;
        edges.push({ ax, ay, az, bx, by, bz, nx, ny, nz });
        insertEdge(ei, Math.min(ax, bx), Math.max(ax, bx), Math.min(az, bz), Math.max(az, bz));
      };
      addE(x0, y0, z0, x1, y1, z1, n0x, n0y, n0z, n1x, n1y, n1z);
      addE(x1, y1, z1, x2, y2, z2, n1x, n1y, n1z, n2x, n2y, n2z);
      addE(x2, y2, z2, x0, y0, z0, n2x, n2y, n2z, n0x, n0y, n0z);
    }
  };

  ingest(intersections);
  ingest(roads);
  if (trisMm.length < 2) return null;

  const union = clipperUnionPaths(trisMm);
  if (union.length === 0) return null;
  const expanded = clipperInflatePaths(union, closeRadiusMm, 4.0, 80);
  if (expanded.length === 0) return null;
  const closed = clipperInflatePaths(expanded, -closeRadiusMm, 4.0, 80);
  if (closed.length === 0) return null;
  const gapsRaw = clipperDifferencePaths(closed, union);
  if (gapsRaw.length === 0) return null;

  const sampleNearestEdge = (px: number, pz: number) => {
    const cx = Math.floor(px * INV_CELL);
    const cz = Math.floor(pz * INV_CELL);
    let bestD2 = Infinity;
    let bestY = NaN;
    let bestNx = 0, bestNy = 1, bestNz = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const list = buckets.get(bucketKey(cx + dc, cz + dr));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const e = edges[list[k]];
          const vx = e.bx - e.ax, vz = e.bz - e.az;
          const lenSq = vx * vx + vz * vz;
          let t = lenSq > 1e-10 ? ((px - e.ax) * vx + (pz - e.az) * vz) / lenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const qx = e.ax + vx * t;
          const qz = e.az + vz * t;
          const dx = px - qx, dz = pz - qz;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestY = e.ay + (e.by - e.ay) * t;
            bestNx = e.nx; bestNy = e.ny; bestNz = e.nz;
          }
        }
      }
    }
    return { d2: bestD2, y: bestY, nx: bestNx, ny: bestNy, nz: bestNz };
  };

  const buf = makeFastLayerBuf(256);
  const maxVertSnapDistSq = ((closeRadiusMm * 2.5) / SCALE) ** 2;

  for (let gi = 0; gi < gapsRaw.length; gi++) {
    const raw = gapsRaw[gi];
    if (raw.length < 3) continue;
    const area = ClipperLib.Clipper.Area(raw);
    if (area <= MIN_GAP_AREA_MM2 || area > MAX_GAP_AREA_MM2) continue;
    const clean = ClipperLib.Clipper.CleanPolygon(raw, 5);
    if (clean.length < 3) continue;

    const contour: THREE.Vector2[] = [];
    const verts: Array<{ x: number; y: number; z: number; nx: number; ny: number; nz: number }> = [];
    let minY = Infinity, maxY = -Infinity;
    let valid = true;
    for (let k = 0; k < clean.length; k++) {
      const vx = clean[k].X / SCALE;
      const vz = clean[k].Y / SCALE;
      const s = sampleNearestEdge(vx, vz);
      if (!Number.isFinite(s.y) || s.d2 > maxVertSnapDistSq) {
        valid = false;
        break;
      }
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
      contour.push(new THREE.Vector2(vx, vz));
      verts.push({ x: vx, y: s.y, z: vz, nx: s.nx, ny: s.ny, nz: s.nz });
    }
    if (!valid || maxY - minY > MAX_GAP_DY_M) continue;

    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      const v0 = verts[i0], v1 = verts[i1], v2 = verts[i2];
      const crossY = (v1.z - v0.z) * (v2.x - v0.x) - (v1.x - v0.x) * (v2.z - v0.z);
      if (Math.abs(crossY) < 1e-5) continue;
      if (crossY >= 0) {
        pushTriSmooth(
          buf,
          v0.x, v0.y, v0.z, v0.nx, v0.ny, v0.nz, v0.x / 16, v0.z / 16,
          v1.x, v1.y, v1.z, v1.nx, v1.ny, v1.nz, v1.x / 16, v1.z / 16,
          v2.x, v2.y, v2.z, v2.nx, v2.ny, v2.nz, v2.x / 16, v2.z / 16,
          1, 1, 1
        );
      } else {
        pushTriSmooth(
          buf,
          v0.x, v0.y, v0.z, v0.nx, v0.ny, v0.nz, v0.x / 16, v0.z / 16,
          v2.x, v2.y, v2.z, v2.nx, v2.ny, v2.nz, v2.x / 16, v2.z / 16,
          v1.x, v1.y, v1.z, v1.nx, v1.ny, v1.nz, v1.x / 16, v1.z / 16,
          1, 1, 1
        );
      }
    }
  }

  return buf.vCount > 0 ? finalizeFastLayerBuf(buf) : null;
}

