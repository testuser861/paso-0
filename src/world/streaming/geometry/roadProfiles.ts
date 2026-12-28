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
import { sampleLocalTileHeightY, sampleRoadHeightFieldY, applyLongitudinalSlopeChangeLimiter, roadYOffsetForClass, createPaddedHeightSampler, buildSmoothedTerrainGrid, buildRoadHeightFields, buildBorderLockMask } from './terrain';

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

export function recomputeProfileNormals(prof: ConformedRoadProfile): void {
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

export const JUNCTION_WELD_BLEND_M = 10.0;
export const JUNCTION_MAX_STEP_M = 1.5;
export const JUNCTION_MAX_LIFT_M = 1.25;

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

export const POST_LIFT_MARGIN_M = 0.04;
export const POST_LIFT_RAMP_M = 6.0;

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

export function buildExtraBorderSurfaceMaxY(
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
export function harmonizeBorderProfilePerps(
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
