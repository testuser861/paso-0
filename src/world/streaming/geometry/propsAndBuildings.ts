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
  makeFastLayerBuf,
  finalizeFastLayerBuf,
  pushFastTri,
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
  isPlazaParkName,
} from './common';
import { sampleLocalTileHeightY } from './terrain';
import { pointInPolyXZ } from './terrainGrading';
import { buildPlazaPolygonChecker } from './roadsAndJunctions';
import { generateAburraTileStreetLamps } from '../aburraStreetLamps';
import {
  BASILICA_METROPOLITANA_OSM_ID,
  emitBasilicaMetropolitanaMid,
  emitBasilicaMetropolitanaNear,
} from './landmarks/basilicaMetropolitana';
import {
  CATEDRAL_LAS_MERCEDES_OSM_ID,
  CATEDRAL_LAS_MERCEDES_SURROUNDING_OSM_IDS,
  emitCatedralLasMercedesMid,
  emitCatedralLasMercedesNear,
  type CatedralPromenadeEdgeSample,
} from './landmarks/catedralLasMercedes';
import {
  CALLE_130_SUR_ANCHOR_OSM_ID,
  CALLE_130_SUR_SURROUNDING_OSM_IDS,
  emitCalle130SurMid,
  emitCalle130SurNear,
} from './landmarks/calle130SurBlock';
import {
  EDIFICIO_COLTEJER_OSM_ID,
  emitEdificioColtejerMid,
  emitEdificioColtejerNear,
} from './landmarks/edificioColtejer';
import {
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  emitParquePrincipalMid,
  emitParquePrincipalNear,
  resolveCentralGazeboBaseY,
  resolveParquePrincipalFrame,
} from './landmarks/parquePrincipalCaldas';
import {
  PARQUE_PRINCIPAL_LAMPS,
  PARQUE_PRINCIPAL_PLAZA_OSM_ID,
  PARQUE_PRINCIPAL_TREES,
  resolveParquePrincipalCenterFromPts,
  resolveParqueTreeBaseY,
} from '../../../game/parquePrincipalLayout';
import { centroFlattenWeight } from '../centroTerrain';

function resolveCentroAlignedBaseY(
  b: TileBuilding,
  rawBaseGameY: number,
  gradedGrid: DecodedHeightGrid | undefined,
  tileSizeM: number,
  tileCenterX: number | undefined,
  tileCenterZ: number | undefined
): number {
  if (!gradedGrid || tileCenterX === undefined || tileCenterZ === undefined) {
    return rawBaseGameY;
  }
  const poly = b.polyDm;
  const n = Math.floor(poly.length / 2);
  if (n < 3) return rawBaseGameY;
  let cx = 0;
  let cz = 0;
  for (let k = 0; k < n; k++) {
    cx += poly[k * 2] * 0.1;
    cz += poly[k * 2 + 1] * 0.1;
  }
  cx /= n;
  cz /= n;
  const w = centroFlattenWeight(tileCenterX + cx, tileCenterZ + cz);
  if (w <= 0.001) return rawBaseGameY;
  const terrainY = sampleLocalTileHeightY(gradedGrid, tileSizeM, cx, cz);
  return rawBaseGameY + (terrainY - 0.15 - rawBaseGameY) * w;
}

export function hashPropSeed(osmId: number, idx: number): number {
  let h = (Math.imul(osmId | 0, 374761393) + Math.imul(idx + 1, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function findNearestRoadOrientation(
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

export interface TileStreetLampContext {
  roadProfiles: ReadonlyArray<ConformedRoadProfile>;
  junctions?: ReadonlyArray<ComputedJunction>;
  sidewalkWidthM: number;
  bridgeSidewalkWidthM: number;
}

export function buildTilePropPlacements(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  signalElevContext?: TrafficSignalElevationContext,
  streetLampContext?: TileStreetLampContext
): TilePropPlacements {
  const trees: TileTreeInstance[] = [];
  const rawTrees = tile.trees ?? [];
  const smoothstep01 = (edge0: number, edge1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };
  const pickMountainTreeSpecies = (h: number): TileTreeInstance['speciesId'] => {
    if (h < 0.46) return 'saman';
    if (h < 0.76) return 'mango';
    if (h < 0.92) return 'urapan';
    return 'araucaria';
  };
  const pickFoothillTreeSpecies = (h: number, elevMasl: number): TileTreeInstance['speciesId'] => {
    if (elevMasl >= 2050) return pickMountainTreeSpecies(h);
    if (elevMasl >= 1760) {
      if (h < 0.42) return 'saman';
      if (h < 0.70) return 'mango';
      if (h < 0.88) return 'urapan';
      if (h < 0.94) return 'araucaria';
      if (h < 0.97) return 'guayacan_amarillo';
      return 'guayacan_rosado';
    }
    if (h < 0.34) return 'saman';
    if (h < 0.60) return 'mango';
    if (h < 0.78) return 'urapan';
    if (h < 0.89) return 'guayacan_amarillo';
    return 'guayacan_rosado';
  };
  const makeTreeInstance = (
    osmId: number,
    seedOffset: number,
    x: number,
    z: number
  ): TileTreeInstance => {
    const y = sampleLocalTileHeightY(grid, tileSizeM, x, z);
    const h0 = hashPropSeed(osmId, seedOffset);
    const h1 = hashPropSeed(osmId, seedOffset + 1);
    const h2 = hashPropSeed(osmId, seedOffset + 2);
    const elevMasl = grid.heightBase + y;
    const isHighMountain = elevMasl >= 2100 || (tile.isSynthetic === true && elevMasl >= 1950);
    if (isHighMountain) {
      const mtnScale = tile.isSynthetic === true ? 1.24 + h0 * 0.52 : 1.05 + h0 * 0.42;
      return {
        x,
        y,
        z,
        scale: mtnScale,
        isPalm: false,
        rotY: h2 * Math.PI * 2,
        colorIdx: Math.floor(h2 * 5) % 5,
        speciesId: pickMountainTreeSpecies(h1),
      };
    }
    // Smooth mid-slope transition (1620–2100m): gradually phase out palms and scale up canopies
    const forestT = smoothstep01(1620, 2100, elevMasl);
    if (forestT > 0.02) {
      const palmProb = 0.25 * (1 - smoothstep01(1620, 1800, elevMasl));
      const baseScale = 0.8 + h0 * 0.55;
      const forestScale = 1.05 + h0 * 0.42;
      const isPalm = h1 < palmProb;
      return {
        x,
        y,
        z,
        scale: baseScale + (forestScale - baseScale) * forestT,
        isPalm,
        rotY: h2 * Math.PI * 2,
        colorIdx: Math.floor(h2 * 5) % 5,
        speciesId: isPalm ? undefined : pickFoothillTreeSpecies(h1, elevMasl),
      };
    }
    return {
      x,
      y,
      z,
      scale: 0.8 + h0 * 0.55,
      isPalm: h1 < 0.25,
      rotY: h2 * Math.PI * 2,
      colorIdx: Math.floor(h2 * 5) % 5,
    };
  };

  for (let i = 0; i < rawTrees.length; i++) {
    const entry = rawTrees[i];
    if (entry.kind === 'tree' && entry.ptsDm.length >= 2) {
      const x = entry.ptsDm[0] * 0.1;
      const z = entry.ptsDm[1] * 0.1;
      trees.push(makeTreeInstance(entry.osmId, 0, x, z));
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
          trees.push(makeTreeInstance(entry.osmId, localIdx * 3, x, z));
          localIdx++;
          nextDist += TREE_ROW_SPACING_M;
        }
        accum += segLen;
      }
    }
  }

  // Curated lush shade trees & royal palms for remodeled Parque Principal de Caldas (tile 9_63),
  // reusing the instanced tree renderer (zero extra draw calls).
  let parqueCenter: { cx: number; cz: number } | null = null;
  const parqueAnchor = tile.buildings.find((b) => b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID);
  if (parqueAnchor) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < parqueAnchor.polyDm.length; i += 2) {
      pts.push([parqueAnchor.polyDm[i] * 0.1, parqueAnchor.polyDm[i + 1] * 0.1]);
    }
    parqueCenter = resolveParquePrincipalCenterFromPts(pts);
    const parqueFrame = resolveParquePrincipalFrame(parqueAnchor, grid, tileSizeM);
    const gazeboBaseY = resolveCentralGazeboBaseY(parqueFrame);
    for (const pt of PARQUE_PRINCIPAL_TREES) {
      const tx = parqueCenter.cx + pt.u;
      const tz = parqueCenter.cz + pt.w;
      trees.push({
        x: tx,
        y: resolveParqueTreeBaseY(pt, parqueFrame.sampleY, gazeboBaseY),
        z: tz,
        scale: pt.scale,
        isPalm: pt.isPalm,
        rotY: pt.rotY,
        colorIdx: pt.colorIdx,
        speciesId: pt.speciesId,
      });
    }
  }

  // Graded natural forest descent across real baked hillside & valley tiles:
  // Dense canopy on upper mountain walls tapering smoothly down toward the valley center,
  // strictly respecting buildings, urban blocks, roads, junctions, plazas, water, and rails.
  if (!tile.isSynthetic && tileSizeM >= 100) {
    const half = tileSizeM * 0.5;
    const minTileElev = grid.heightBase + grid.minGameY;
    const maxTileElev = grid.heightBase + grid.maxGameY;

    const isSportsOrStadiumName = (rawName: string): boolean => {
      if (!rawName) return false;
      const n = rawName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      return /cancha|chancha|chacha|estadio|deportiv|polideport|complejo deportivo|coliseo|futbol|baloncesto|tenis|piscina|atletism|patinaje|patinodrom|velodrom|skatepark|placa|sintetic|bicicross|stadium|pitch|sports/.test(
        n
      );
    };

    const SPORTS_POLY_CLEAR_M = 3.0;
    const SPORTS_POLY_CLEAR_SQ = SPORTS_POLY_CLEAR_M * SPORTS_POLY_CLEAR_M;
    const sportsPolys: Array<{
      xs: Float32Array;
      zs: Float32Array;
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
    }> = [];
    const greenPolys: Array<{
      kind: number;
      xs: Float32Array;
      zs: Float32Array;
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
    }> = [];
    for (let i = 0; i < tile.green.length; i++) {
      const g = tile.green[i];
      if (g.kind === 3) continue; // ignore broad urban landuse tint
      if (g.kind === 0 && isPlazaParkName(g.name)) continue;
      const n = g.ptsDm.length >> 1;
      if (n < 3) continue;
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        const px = g.ptsDm[k * 2] * 0.1;
        const pz = g.ptsDm[k * 2 + 1] * 0.1;
        xs[k] = px;
        zs[k] = pz;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      // kind === 1 covers all OSM pitches/canchas & playgrounds (including unnamed ones)
      if (g.kind === 1 || isSportsOrStadiumName(g.name)) {
        sportsPolys.push({ xs, zs, minX, maxX, minZ, maxZ });
        continue;
      }
      greenPolys.push({ kind: g.kind, xs, zs, minX, maxX, minZ, maxZ });
    }

    const sportsCircles: Array<{ x: number; z: number; rSq: number }> = [];
    const tilePois = tile.pois ?? [];
    for (let i = 0; i < tilePois.length; i++) {
      const p = tilePois[i];
      const cat = p.category;
      const isComplexName = /unidad\s*a?d?\s*deportiv|complejo\s*deportiv|polideport|atletism|estadio|stadium/i.test(
        (p.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      );
      let rad = 0;
      if (cat === 'stadium') {
        rad = isComplexName ? 68 : 55;
      } else if (cat === 'sports_centre') {
        rad = isComplexName ? 68 : 48;
      } else if (cat === 'sports_hall') {
        rad = 38;
      } else if (cat === 'swimming_pool' || cat === 'water_park' || cat === 'sports') {
        rad = 28;
      } else if (
        cat !== 'shop' &&
        cat !== 'bicycle_rental' &&
        cat !== 'restaurant' &&
        cat !== 'fast_food' &&
        cat !== 'cafe' &&
        isSportsOrStadiumName(p.name)
      ) {
        rad = isComplexName ? 55 : 28;
      }
      if (rad > 0) {
        sportsCircles.push({ x: p.xDm * 0.1, z: p.zDm * 0.1, rSq: rad * rad });
      }
    }

    const skipDenseFlatTile =
      tile.buildings.length >= 280 && maxTileElev < 1680 && greenPolys.length === 0;

    if (!skipDenseFlatTile && maxTileElev > 1420) {
      const hash2i = (a: number, b: number, salt: number): number => {
        let h =
          (Math.imul(a + 1013, 374761393) ^
            Math.imul(b + 2029, 668265263) ^
            Math.imul(salt + 17, 2246822519)) >>>
          0;
        h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
      };
      const valueNoise2D = (x: number, z: number, salt: number): number => {
        const ix0 = Math.floor(x);
        const iz0 = Math.floor(z);
        const fx = x - ix0;
        const fz = z - iz0;
        const u = fx * fx * (3 - 2 * fx);
        const v = fz * fz * (3 - 2 * fz);
        const n00 = hash2i(ix0, iz0, salt);
        const n10 = hash2i(ix0 + 1, iz0, salt);
        const n01 = hash2i(ix0, iz0 + 1, salt);
        const n11 = hash2i(ix0 + 1, iz0 + 1, salt);
        const nx0 = n00 + (n10 - n00) * u;
        const nx1 = n01 + (n11 - n01) * u;
        return nx0 + (nx1 - nx0) * v;
      };
      const pointToSegDistSqXZ = (
        px: number,
        pz: number,
        ax: number,
        az: number,
        bx: number,
        bz: number
      ): number => {
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        let t = lenSq > 1e-8 ? ((px - ax) * vx + (pz - az) * vz) / lenSq : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = px - (ax + vx * t);
        const dz = pz - (az + vz * t);
        return dx * dx + dz * dz;
      };
      const isNearPolyEdge = (
        px: number,
        pz: number,
        xs: Float32Array,
        zs: Float32Array,
        clearSq: number
      ): boolean => {
        const n = xs.length;
        for (let k = 0; k < n; k++) {
          const nk = k + 1 < n ? k + 1 : 0;
          if (pointToSegDistSqXZ(px, pz, xs[k], zs[k], xs[nk], zs[nk]) <= clearSq) return true;
        }
        return false;
      };

      // 50m spatial grid for fast O(1) obstacle lookups and urban-density smoothing
      const U_CELL = 50;
      const uCols = Math.max(1, Math.ceil(tileSizeM / U_CELL));
      const uRows = uCols;
      const urbanRaw = new Float32Array(uCols * uRows);
      const cellIdxOf = (x: number, z: number): number => {
        const cx = Math.max(0, Math.min(uCols - 1, Math.floor((x + half) / U_CELL)));
        const cz = Math.max(0, Math.min(uRows - 1, Math.floor((z + half) / U_CELL)));
        return cz * uCols + cx;
      };
      const addUrbanHeat = (x: number, z: number, weight: number): void => {
        const cx = Math.max(0, Math.min(uCols - 1, Math.floor((x + half) / U_CELL)));
        const cz = Math.max(0, Math.min(uRows - 1, Math.floor((z + half) / U_CELL)));
        urbanRaw[cz * uCols + cx] += weight;
      };

      const BLDG_CLEAR_M = 4.2;
      const BLDG_CLEAR_SQ = BLDG_CLEAR_M * BLDG_CLEAR_M;
      type PolyEntry = {
        xs: Float32Array;
        zs: Float32Array;
        minX: number;
        maxX: number;
        minZ: number;
        maxZ: number;
      };
      const bldgGrid: PolyEntry[][] = Array.from({ length: uCols * uRows }, () => []);
      for (let i = 0; i < tile.buildings.length; i++) {
        const b = tile.buildings[i];
        const n = b.polyDm.length >> 1;
        if (n < 3) continue;
        const xs = new Float32Array(n);
        const zs = new Float32Array(n);
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        let sumX = 0;
        let sumZ = 0;
        for (let k = 0; k < n; k++) {
          const px = b.polyDm[k * 2] * 0.1;
          const pz = b.polyDm[k * 2 + 1] * 0.1;
          xs[k] = px;
          zs[k] = pz;
          sumX += px;
          sumZ += pz;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
        }
        addUrbanHeat(sumX / n, sumZ / n, 0.42);
        const entry: PolyEntry = { xs, zs, minX, maxX, minZ, maxZ };
        const x0 = Math.max(0, Math.min(uCols - 1, Math.floor((minX - BLDG_CLEAR_M + half) / U_CELL)));
        const x1 = Math.max(0, Math.min(uCols - 1, Math.floor((maxX + BLDG_CLEAR_M + half) / U_CELL)));
        const z0 = Math.max(0, Math.min(uRows - 1, Math.floor((minZ - BLDG_CLEAR_M + half) / U_CELL)));
        const z1 = Math.max(0, Math.min(uRows - 1, Math.floor((maxZ + BLDG_CLEAR_M + half) / U_CELL)));
        for (let gz = z0; gz <= z1; gz++) {
          const row = gz * uCols;
          for (let gx = x0; gx <= x1; gx++) bldgGrid[row + gx].push(entry);
        }
      }

      type SegEntry = { ax: number; az: number; bx: number; bz: number; padSq: number };
      const roadGrid: SegEntry[][] = Array.from({ length: uCols * uRows }, () => []);
      const pushSegToGrid = (
        targetGrid: SegEntry[][],
        ax: number,
        az: number,
        bx: number,
        bz: number,
        padM: number
      ): void => {
        const entry: SegEntry = { ax, az, bx, bz, padSq: padM * padM };
        const x0 = Math.max(0, Math.min(uCols - 1, Math.floor((Math.min(ax, bx) - padM + half) / U_CELL)));
        const x1 = Math.max(0, Math.min(uCols - 1, Math.floor((Math.max(ax, bx) + padM + half) / U_CELL)));
        const z0 = Math.max(0, Math.min(uRows - 1, Math.floor((Math.min(az, bz) - padM + half) / U_CELL)));
        const z1 = Math.max(0, Math.min(uRows - 1, Math.floor((Math.max(az, bz) + padM + half) / U_CELL)));
        for (let gz = z0; gz <= z1; gz++) {
          const row = gz * uCols;
          for (let gx = x0; gx <= x1; gx++) targetGrid[row + gx].push(entry);
        }
      };

      for (let i = 0; i < tile.renderRoads.length; i++) {
        const r = tile.renderRoads[i];
        if (r.tunnel) continue;
        const padM = Math.max(2.0, r.widthM * 0.5) + 4.4;
        const pts = r.ptsDm;
        const n = pts.length >> 1;
        const roadHeat = r.roadClass <= 4 ? 0.16 : 0.06;
        for (let k = 0; k < n - 1; k++) {
          const ax = pts[k * 2] * 0.1;
          const az = pts[k * 2 + 1] * 0.1;
          const bx = pts[(k + 1) * 2] * 0.1;
          const bz = pts[(k + 1) * 2 + 1] * 0.1;
          pushSegToGrid(roadGrid, ax, az, bx, bz, padM);
          addUrbanHeat((ax + bx) * 0.5, (az + bz) * 0.5, roadHeat);
        }
      }
      const rails = tile.rail ?? [];
      for (let i = 0; i < rails.length; i++) {
        const rl = rails[i];
        if (rl.tunnel) continue;
        const pts = rl.ptsDm;
        const n = pts.length >> 1;
        for (let k = 0; k < n - 1; k++) {
          pushSegToGrid(
            roadGrid,
            pts[k * 2] * 0.1,
            pts[k * 2 + 1] * 0.1,
            pts[(k + 1) * 2] * 0.1,
            pts[(k + 1) * 2 + 1] * 0.1,
            5.5
          );
        }
      }

      const waterPolys: PolyEntry[] = [];
      const waterSegGrid: SegEntry[][] = Array.from({ length: uCols * uRows }, () => []);
      const WATER_POLY_CLEAR_M = 2.8;
      const WATER_POLY_CLEAR_SQ = WATER_POLY_CLEAR_M * WATER_POLY_CLEAR_M;
      for (let i = 0; i < tile.water.length; i++) {
        const w = tile.water[i];
        const pts = w.ptsDm;
        const n = pts.length >> 1;
        if (w.isPolygon && n >= 3) {
          const xs = new Float32Array(n);
          const zs = new Float32Array(n);
          let minX = Infinity;
          let maxX = -Infinity;
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (let k = 0; k < n; k++) {
            const px = pts[k * 2] * 0.1;
            const pz = pts[k * 2 + 1] * 0.1;
            xs[k] = px;
            zs[k] = pz;
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (pz < minZ) minZ = pz;
            if (pz > maxZ) maxZ = pz;
          }
          waterPolys.push({ xs, zs, minX, maxX, minZ, maxZ });
        } else if (n >= 2) {
          const padM = Math.max(1.8, (w.widthDm * 0.1) * 0.5) + 3.0;
          for (let k = 0; k < n - 1; k++) {
            pushSegToGrid(
              waterSegGrid,
              pts[k * 2] * 0.1,
              pts[k * 2 + 1] * 0.1,
              pts[(k + 1) * 2] * 0.1,
              pts[(k + 1) * 2 + 1] * 0.1,
              padM
            );
          }
        }
      }

      // 3x3 smoothed urban heat field so forest tapers gently before meeting neighborhoods
      const urbanSmooth = new Float32Array(uCols * uRows);
      for (let gz = 0; gz < uRows; gz++) {
        for (let gx = 0; gx < uCols; gx++) {
          let sum = 0;
          let wSum = 0;
          for (let dz = -1; dz <= 1; dz++) {
            const nz = gz + dz;
            if (nz < 0 || nz >= uRows) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = gx + dx;
              if (nx < 0 || nx >= uCols) continue;
              const w = dx === 0 && dz === 0 ? 1.0 : dx === 0 || dz === 0 ? 0.45 : 0.25;
              sum += Math.min(1.5, urbanRaw[nz * uCols + nx]) * w;
              wSum += w;
            }
          }
          urbanSmooth[gz * uCols + gx] = wSum > 0 ? Math.min(1.0, sum / wSum) : 0;
        }
      }

      const plazaCheck = buildPlazaPolygonChecker(tile.plazas, tile.green);
      const junctions = streetLampContext?.junctions;

      // Fast spatial hash for minimum tree spacing against existing OSM & supplemental trees
      const T_CELL = 16;
      const tCols = Math.max(1, Math.ceil(tileSizeM / T_CELL));
      const treeHash: Array<Array<{ x: number; z: number }>> = Array.from(
        { length: tCols * tCols },
        () => []
      );
      const insertTreePos = (x: number, z: number): void => {
        const cx = Math.max(0, Math.min(tCols - 1, Math.floor((x + half) / T_CELL)));
        const cz = Math.max(0, Math.min(tCols - 1, Math.floor((z + half) / T_CELL)));
        treeHash[cz * tCols + cx].push({ x, z });
      };
      const isNearAnyTree = (x: number, z: number, minDistM: number): boolean => {
        const dSq = minDistM * minDistM;
        const cx = Math.floor((x + half) / T_CELL);
        const cz = Math.floor((z + half) / T_CELL);
        for (let dz = -1; dz <= 1; dz++) {
          const nz = cz + dz;
          if (nz < 0 || nz >= tCols) continue;
          const row = nz * tCols;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= tCols) continue;
            const bucket = treeHash[row + nx];
            for (let i = 0; i < bucket.length; i++) {
              const b = bucket[i];
              const ox = x - b.x;
              const oz = z - b.z;
              if (ox * ox + oz * oz < dSq) return true;
            }
          }
        }
        return false;
      };
      for (let i = 0; i < trees.length; i++) {
        insertTreePos(trees[i].x, trees[i].z);
      }

      const greenKindAt = (x: number, z: number): number => {
        let best = -1;
        for (let i = 0; i < greenPolys.length; i++) {
          const gp = greenPolys[i];
          if (x < gp.minX || x > gp.maxX || z < gp.minZ || z > gp.maxZ) continue;
          if (pointInPolyXZ(x, z, gp.xs, gp.zs)) {
            if (gp.kind === 2) return 2;
            if (gp.kind === 0) best = 0;
            else if (best < 0) best = 1;
          }
        }
        return best;
      };

      const isBlockedByObstacles = (x: number, z: number): boolean => {
        if (parqueCenter && Math.hypot(x - parqueCenter.cx, z - parqueCenter.cz) < 110) {
          return true;
        }
        if (plazaCheck && plazaCheck(x, z)) return true;
        if (junctions && junctions.length > 0 && isPointInAnyJunctionPolygon(x, z, junctions, 3.8)) {
          return true;
        }
        const ci = cellIdxOf(x, z);
        const rList = roadGrid[ci];
        for (let i = 0; i < rList.length; i++) {
          const s = rList[i];
          if (pointToSegDistSqXZ(x, z, s.ax, s.az, s.bx, s.bz) <= s.padSq) return true;
        }
        const bList = bldgGrid[ci];
        for (let i = 0; i < bList.length; i++) {
          const b = bList[i];
          if (
            x < b.minX - BLDG_CLEAR_M ||
            x > b.maxX + BLDG_CLEAR_M ||
            z < b.minZ - BLDG_CLEAR_M ||
            z > b.maxZ + BLDG_CLEAR_M
          ) {
            continue;
          }
          if (pointInPolyXZ(x, z, b.xs, b.zs)) return true;
          if (isNearPolyEdge(x, z, b.xs, b.zs, BLDG_CLEAR_SQ)) return true;
        }
        const wList = waterSegGrid[ci];
        for (let i = 0; i < wList.length; i++) {
          const s = wList[i];
          if (pointToSegDistSqXZ(x, z, s.ax, s.az, s.bx, s.bz) <= s.padSq) return true;
        }
        for (let i = 0; i < waterPolys.length; i++) {
          const wp = waterPolys[i];
          if (
            x < wp.minX - WATER_POLY_CLEAR_M ||
            x > wp.maxX + WATER_POLY_CLEAR_M ||
            z < wp.minZ - WATER_POLY_CLEAR_M ||
            z > wp.maxZ + WATER_POLY_CLEAR_M
          ) {
            continue;
          }
          if (pointInPolyXZ(x, z, wp.xs, wp.zs)) return true;
          if (isNearPolyEdge(x, z, wp.xs, wp.zs, WATER_POLY_CLEAR_SQ)) return true;
        }
        for (let i = 0; i < sportsCircles.length; i++) {
          const sc = sportsCircles[i];
          const dx = x - sc.x;
          const dz = z - sc.z;
          if (dx * dx + dz * dz <= sc.rSq) return true;
        }
        for (let i = 0; i < sportsPolys.length; i++) {
          const sp = sportsPolys[i];
          if (
            x < sp.minX - SPORTS_POLY_CLEAR_M ||
            x > sp.maxX + SPORTS_POLY_CLEAR_M ||
            z < sp.minZ - SPORTS_POLY_CLEAR_M ||
            z > sp.maxZ + SPORTS_POLY_CLEAR_M
          ) {
            continue;
          }
          if (pointInPolyXZ(x, z, sp.xs, sp.zs)) return true;
          if (isNearPolyEdge(x, z, sp.xs, sp.zs, SPORTS_POLY_CLEAR_SQ)) return true;
        }
        return false;
      };

      // World-aligned jittered lattice ensures seamless cross-tile density with zero clustering
      const CELL_M = 17.5;
      const worldMinX = tile.centerX - half + 5.0;
      const worldMaxX = tile.centerX + half - 5.0;
      const worldMinZ = tile.centerZ - half + 5.0;
      const worldMaxZ = tile.centerZ + half - 5.0;
      const gx0 = Math.floor(worldMinX / CELL_M);
      const gx1 = Math.floor(worldMaxX / CELL_M);
      const gz0 = Math.floor(worldMinZ / CELL_M);
      const gz1 = Math.floor(worldMaxZ / CELL_M);
      const tileEdgeMargin = half - 3.5;

      // Skip quick check when the whole tile is completely below valley baseline (never happens in Aburrá)
      if (minTileElev < 4650) {
        for (let gz = gz0; gz <= gz1; gz++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            const jx = hash2i(gx, gz, 1301) * 0.82 + 0.09;
            const jz = hash2i(gx, gz, 2707) * 0.82 + 0.09;
            const wx = (gx + jx) * CELL_M;
            const wz = (gz + jz) * CELL_M;
            const lx = wx - tile.centerX;
            const lz = wz - tile.centerZ;
            if (Math.abs(lx) > tileEdgeMargin || Math.abs(lz) > tileEdgeMargin) continue;

            const y = sampleLocalTileHeightY(grid, tileSizeM, lx, lz);
            const elevMasl = grid.heightBase + y;
            if (elevMasl > 4600) continue;

            const elevT = smoothstep01(1460, 2220, elevMasl);
            const elevDensity = 0.05 + 0.95 * Math.pow(elevT, 1.08);
            const grove =
              0.62 * valueNoise2D(wx * 0.004, wz * 0.004, 4111) +
              0.38 * valueNoise2D(wx * 0.011, wz * 0.011, 8821);
            let keepProb = elevDensity * (0.56 + 0.68 * grove);
            if (elevMasl > 2000) {
              keepProb = Math.max(keepProb, smoothstep01(2000, 2320, elevMasl) * 0.88);
            }

            const gKind = greenPolys.length > 0 ? greenKindAt(lx, lz) : -1;
            const localUrban = urbanSmooth[cellIdxOf(lx, lz)];
            if (gKind === 2) {
              keepProb = Math.max(keepProb, 0.70 + 0.22 * grove);
            } else if (gKind === 0) {
              keepProb = Math.max(keepProb, 0.26 + 0.24 * grove);
            } else {
              // Fade supplemental trees gracefully away before reaching urban neighborhoods
              keepProb *= 1 - smoothstep01(0.08, 0.58, localUrban);
            }

            if (keepProb <= 0.02) continue;
            if (hash2i(gx, gz, 9913) >= keepProb) continue;

            const minSpace = 9.0 + (1 - elevT) * 4.5;
            if (isNearAnyTree(lx, lz, minSpace)) continue;
            if (isBlockedByObstacles(lx, lz)) continue;

            const h0 = hash2i(gx, gz, 4391);
            const h1 = hash2i(gx, gz, 6133);
            const h2 = hash2i(gx, gz, 7547);
            const baseScale = elevMasl >= 2050 ? 1.05 + h0 * 0.42 : 0.82 + (0.23 * elevT) + h0 * (0.34 + 0.08 * elevT);
            trees.push({
              x: lx,
              y,
              z: lz,
              scale: baseScale,
              isPalm: false,
              rotY: h2 * Math.PI * 2,
              colorIdx: Math.floor(h2 * 5) % 5,
              speciesId: pickFoothillTreeSpecies(h1, elevMasl),
            });
            insertTreePos(lx, lz);
          }
        }
      }
    }
  }

  let streetLamps: TileOrientedPropInstance[];
  if (streetLampContext) {
    streetLamps = generateAburraTileStreetLamps({
      tile,
      roadProfiles: streetLampContext.roadProfiles,
      junctions: streetLampContext.junctions,
      gradedGrid: grid,
      tileSizeM,
      sidewalkWidthM: streetLampContext.sidewalkWidthM,
      bridgeSidewalkWidthM: streetLampContext.bridgeSidewalkWidthM,
    });
  } else {
    streetLamps = [];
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
  }

  // Inject curated cast-iron park lanterns for Parque Principal de Caldas so they receive
  // real emissive glass lanterns, volumetric cones, SpotLights, and projected ground pools.
  if (parqueCenter) {
    const cx = parqueCenter.cx;
    const cz = parqueCenter.cz;
    const parquePlaza = (tile.plazas ?? []).find((p) => p.osmId === PARQUE_PRINCIPAL_PLAZA_OSM_ID);
    const parquePlazaPoly = parquePlaza ? parquePlaza.ptsDm : null;
    let plazaXs: number[] | null = null;
    let plazaZs: number[] | null = null;
    if (parquePlazaPoly && parquePlazaPoly.length >= 6) {
      plazaXs = [];
      plazaZs = [];
      for (let i = 0; i + 1 < parquePlazaPoly.length; i += 2) {
        plazaXs.push(parquePlazaPoly[i] * 0.1);
        plazaZs.push(parquePlazaPoly[i + 1] * 0.1);
      }
    }
    const dedupDistSq = 11.5 * 11.5;
    streetLamps = streetLamps.filter((existing) => {
      if (existing.lampVariant !== 'ornamental') return true;
      if (plazaXs && plazaZs && pointInPolyXZ(existing.x, existing.z, plazaXs, plazaZs)) return false;
      for (let i = 0; i < PARQUE_PRINCIPAL_LAMPS.length; i++) {
        const pl = PARQUE_PRINCIPAL_LAMPS[i];
        const dx = existing.x - (cx + pl.u);
        const dz = existing.z - (cz + pl.w);
        if (dx * dx + dz * dz < dedupDistSq) return false;
      }
      return true;
    });
    for (let i = 0; i < PARQUE_PRINCIPAL_LAMPS.length; i++) {
      const pl = PARQUE_PRINCIPAL_LAMPS[i];
      const lx = cx + pl.u;
      const lz = cz + pl.w;
      const ly = sampleLocalTileHeightY(grid, tileSizeM, lx, lz);
      const yPx = sampleLocalTileHeightY(grid, tileSizeM, lx + 1.0, lz);
      const yNx = sampleLocalTileHeightY(grid, tileSizeM, lx - 1.0, lz);
      const yPz = sampleLocalTileHeightY(grid, tileSizeM, lx, lz + 1.0);
      const yNz = sampleLocalTileHeightY(grid, tileSizeM, lx, lz - 1.0);
      streetLamps.push({
        x: lx,
        y: ly,
        z: lz,
        rotY: Math.atan2(pl.w, -pl.u),
        hasSidewalk: false,
        lampVariant: 'ornamental',
        slopeX: (yPx - yNx) * 0.5,
        slopeZ: (yPz - yNz) * 0.5,
      });
    }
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

export function buildRailGeometryData(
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


export function buildMetroStationsData(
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

export function buildingToLocalRing(b: TileBuilding): Array<[number, number]> {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < b.polyDm.length - 1; i += 2) {
    ring.push([b.polyDm[i] * 0.1, b.polyDm[i + 1] * 0.1]);
  }
  return ring;
}


export const MAX_TILE_WINDOW_VERTS = 28_000;

function isConvexQuadXZ(poly: ReadonlyArray<readonly [number, number]>): boolean {
  const ax = poly[0][0], az = poly[0][1];
  const bx = poly[1][0], bz = poly[1][1];
  const cx = poly[2][0], cz = poly[2][1];
  const dx = poly[3][0], dz = poly[3][1];
  const c0 = (bx - ax) * (cz - bz) - (bz - az) * (cx - bx);
  const c1 = (cx - bx) * (dz - cz) - (cz - bz) * (dx - cx);
  const c2 = (dx - cx) * (az - dz) - (dz - cz) * (ax - dx);
  const c3 = (ax - dx) * (bz - az) - (az - dz) * (bx - ax);
  return (c0 >= 0 && c1 >= 0 && c2 >= 0 && c3 >= 0) || (c0 <= 0 && c1 <= 0 && c2 <= 0 && c3 <= 0);
}

function pushRoofTriFast(
  roofBuf: ReturnType<typeof makeFastLayerBuf>,
  wallsBuf: ReturnType<typeof makeLayerBuf> | null,
  ax: number, az: number,
  bx: number, bz: number,
  cx: number, cz: number,
  topY: number,
  pieceBotY: number,
  rr: number, rg: number, rb: number,
  wr: number, wg: number, wb: number,
  isBridgeSpan: boolean,
  worldUv: boolean
): void {
  const crossY = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  if (crossY <= 0) {
    if (worldUv) {
      pushFastTri(roofBuf, ax, topY, az, bx, topY, bz, cx, topY, cz, 0, 1, 0, ax / 6, az / 6, bx / 6, bz / 6, cx / 6, cz / 6, rr, rg, rb);
      if (isBridgeSpan && wallsBuf) {
        pushTri(wallsBuf, ax, pieceBotY, az, cx, pieceBotY, cz, bx, pieceBotY, bz, 0, -1, 0, ax / 6, az / 6, cx / 6, cz / 6, bx / 6, bz / 6, wr * 0.72, wg * 0.72, wb * 0.72);
      }
    } else {
      pushFastTri(roofBuf, ax, topY, az, bx, topY, bz, cx, topY, cz, 0, 1, 0, 0, 0, 1, 0, 0, 1, rr, rg, rb);
    }
  } else {
    if (worldUv) {
      pushFastTri(roofBuf, ax, topY, az, cx, topY, cz, bx, topY, bz, 0, 1, 0, ax / 6, az / 6, cx / 6, cz / 6, bx / 6, bz / 6, rr, rg, rb);
      if (isBridgeSpan && wallsBuf) {
        pushTri(wallsBuf, ax, pieceBotY, az, bx, pieceBotY, bz, cx, pieceBotY, cz, 0, -1, 0, ax / 6, az / 6, bx / 6, bz / 6, cx / 6, cz / 6, wr * 0.72, wg * 0.72, wb * 0.72);
      }
    } else {
      pushFastTri(roofBuf, ax, topY, az, cx, topY, cz, bx, topY, bz, 0, 1, 0, 0, 0, 0, 1, 1, 0, rr, rg, rb);
    }
  }
}

function emitBuildingRoof(
  poly: ReadonlyArray<readonly [number, number]>,
  roofBuf: ReturnType<typeof makeFastLayerBuf>,
  wallsBuf: ReturnType<typeof makeLayerBuf> | null,
  topY: number,
  pieceBotY: number,
  rr: number, rg: number, rb: number,
  wr: number, wg: number, wb: number,
  isBridgeSpan: boolean,
  worldUv: boolean
): void {
  const n = poly.length;
  if (n === 3) {
    pushRoofTriFast(
      roofBuf, wallsBuf,
      poly[0][0], poly[0][1], poly[1][0], poly[1][1], poly[2][0], poly[2][1],
      topY, pieceBotY, rr, rg, rb, wr, wg, wb, isBridgeSpan, worldUv
    );
    return;
  }
  if (n === 4 && isConvexQuadXZ(poly)) {
    pushRoofTriFast(
      roofBuf, wallsBuf,
      poly[0][0], poly[0][1], poly[1][0], poly[1][1], poly[2][0], poly[2][1],
      topY, pieceBotY, rr, rg, rb, wr, wg, wb, isBridgeSpan, worldUv
    );
    pushRoofTriFast(
      roofBuf, wallsBuf,
      poly[0][0], poly[0][1], poly[2][0], poly[2][1], poly[3][0], poly[3][1],
      topY, pieceBotY, rr, rg, rb, wr, wg, wb, isBridgeSpan, worldUv
    );
    return;
  }
  const contour: THREE.Vector2[] = new Array(n);
  for (let k = 0; k < n; k++) {
    contour[k] = new THREE.Vector2(poly[k][0], poly[k][1]);
  }
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  for (let t = 0; t < tris.length; t++) {
    const [ia, ib, ic] = tris[t];
    const a = contour[ia];
    const bPt = contour[ib];
    const c = contour[ic];
    pushRoofTriFast(
      roofBuf, wallsBuf,
      a.x, a.y, bPt.x, bPt.y, c.x, c.y,
      topY, pieceBotY, rr, rg, rb, wr, wg, wb, isBridgeSpan, worldUv
    );
  }
}

export function buildBuildingsNearData(
  buildings: ReadonlyArray<TileBuilding>,
  profiles?: ReadonlyArray<ConformedRoadProfile>,
  junctions?: ReadonlyArray<ComputedJunction>,
  tileSizeM = 500,
  gradedGrid?: DecodedHeightGrid,
  tileCenterX?: number,
  tileCenterZ?: number,
  catedralPromenadeProfile?: ReadonlyArray<CatedralPromenadeEdgeSample> | null
): {
  walls: RawNonIndexedGeometryData | null;
  trim: RawNonIndexedGeometryData | null;
  roofs: RawNonIndexedGeometryData | null;
  windows: RawNonIndexedGeometryData | null;
  clipped: ClippedBuildingEntry[];
} {
  const wallsBuf = makeLayerBuf();
  const trimBuf = makeLayerBuf();
  const roofBuf = makeFastLayerBuf(Math.max(256, Math.min(40_000, buildings.length * 8)));
  const winBuf = makeFastLayerBuf(Math.max(512, Math.min(MAX_TILE_WINDOW_VERTS, buildings.length * 24)));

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

  // Prioritize OSM landmarks (church, industrial, hospital) and taller buildings
  // ahead of background Open Buildings fills when allocating trim and window budgets.
  const trimAllowed = new Uint8Array(clipped.length);
  const windowAllowed = new Uint8Array(clipped.length);
  if (clipped.length <= 40) {
    trimAllowed.fill(1);
    windowAllowed.fill(1);
  } else {
    const trimCandidates: number[] = [];
    const winCandidates: number[] = [];
    for (let i = 0; i < clipped.length; i++) {
      const b = clipped[i].source;
      const isOb = b.source === 'google_ob';
      if ((!isOb && (b.floors >= 4 || b.styleCode >= 3)) || b.floors >= 8) {
        trimCandidates.push(i);
      }
      if (!isOb || b.floors >= 2 || b.styleCode >= 2) {
        winCandidates.push(i);
      }
    }
    trimCandidates.sort((ia, ib) => {
      const a = clipped[ia].source;
      const b = clipped[ib].source;
      const pa = (a.source === 'google_ob' ? 0 : 200) + (a.styleCode >= 3 ? 100 : 0) + a.floors;
      const pb = (b.source === 'google_ob' ? 0 : 200) + (b.styleCode >= 3 ? 100 : 0) + b.floors;
      return pb - pa || ia - ib;
    });
    for (let i = 0; i < trimCandidates.length; i++) {
      trimAllowed[trimCandidates[i]] = 1;
    }
    if (clipped.length <= 120) {
      windowAllowed.fill(1);
    } else {
      winCandidates.sort((ia, ib) => {
        const a = clipped[ia].source;
        const b = clipped[ib].source;
        const pa = (a.source === 'google_ob' ? 0 : 50) + (a.styleCode >= 3 ? 25 : 0) + Math.min(20, a.floors);
        const pb = (b.source === 'google_ob' ? 0 : 50) + (b.styleCode >= 3 ? 25 : 0) + Math.min(20, b.floors);
        return pb - pa || ia - ib;
      });
      // Budget generously across the top prioritized buildings while capping per-tile window verts.
      const maxWinBlds = Math.min(winCandidates.length, 420);
      for (let i = 0; i < maxWinBlds; i++) {
        windowAllowed[winCandidates[i]] = 1;
      }
    }
  }

  const deferredBasilicas: TileBuilding[] = [];
  const deferredColtejers: TileBuilding[] = [];
  const deferredCatedrales: TileBuilding[] = [];
  const deferredCalle130: TileBuilding[] = [];
  const deferredParques: TileBuilding[] = [];
  for (let i = 0; i < clipped.length; i++) {
    const entry = clipped[i];
    if (entry.wasOmitted || entry.pieces.length === 0) continue;
    const b = entry.source;
    if (b.osmId === BASILICA_METROPOLITANA_OSM_ID) {
      deferredBasilicas.push(b);
      continue;
    }
    if (b.osmId === EDIFICIO_COLTEJER_OSM_ID) {
      deferredColtejers.push(b);
      continue;
    }
    if (b.osmId === CATEDRAL_LAS_MERCEDES_OSM_ID) {
      deferredCatedrales.push(b);
      continue;
    }
    if (CATEDRAL_LAS_MERCEDES_SURROUNDING_OSM_IDS.has(b.osmId)) {
      continue;
    }
    if (b.osmId === CALLE_130_SUR_ANCHOR_OSM_ID) {
      deferredCalle130.push(b);
      continue;
    }
    if (CALLE_130_SUR_SURROUNDING_OSM_IDS.has(b.osmId)) {
      continue;
    }
    if (b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID) {
      deferredParques.push(b);
      continue;
    }
    const isOb = b.source === 'google_ob';
    const rawBaseGameY = dmToGameY(b.baseYdm);
    const baseGameY = resolveCentroAlignedBaseY(
      b,
      rawBaseGameY,
      gradedGrid,
      tileSizeM,
      tileCenterX,
      tileCenterZ
    );
    const height = Math.max(2.6, b.heightDm * 0.1);
    const topY = baseGameY + height;
    const styleIdx = Math.max(0, Math.min(5, b.styleCode));
    const styleName = STYLE_NAMES[styleIdx];
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const [rr, rg, rb] = STYLE_ROOF_COLORS[styleIdx];
    const minWinEdgeM = styleIdx === 4 ? 6.0 : isOb ? 4.8 : 3.8;
    const maxWinsPerEdge = isOb ? 3 : 6;
    const winStepM = isOb ? 5.2 : 3.8;
    const canEmitWinBase = windowAllowed[i] === 1 && height >= 2.8 && winBuf.vCount < MAX_TILE_WINDOW_VERTS;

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

      const pieceBotY = piece.isBridgeSpan
        ? piece.bottomY
        : baseGameY !== rawBaseGameY
          ? baseGameY - BUILDING_BURY_DEPTH_M
          : piece.bottomY;
      if (topY <= pieceBotY + 0.25) continue;
      const arch = computeBuildingArchSpec(
        String(b.osmId),
        styleName,
        maxX - minX,
        maxZ - minZ,
        height,
        Math.max(1, b.floors)
      );

      const canEmitTrim =
        !piece.isBridgeSpan &&
        arch.isHighDetail &&
        trimAllowed[i] === 1 &&
        trimBuf.pos.length < MAX_TILE_TRIM_FLOATS;

      const winBaseY = piece.isBridgeSpan ? pieceBotY + 0.3 : baseGameY;
      const floorCount = Math.min(16, Math.max(1, b.floors));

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

        // Glazed window quads bounded by per-tile budget for stable FPS on ultra-dense urban tiles
        if (canEmitWinBase && edgeLen >= minWinEdgeM && winBuf.vCount < MAX_TILE_WINDOW_VERTS) {
          const floorH = height / floorCount;
          const winCount = Math.max(1, Math.min(maxWinsPerEdge, Math.floor(edgeLen / winStepM)));
          const winW = Math.min(1.5, (edgeLen / winCount) * 0.52);
          const winH = Math.min(1.45, floorH * 0.52);
          const tHalf = (winW * 0.5) / edgeLen;
          const offX = nx * 0.04;
          const offZ = nz * 0.04;
          for (let f = 0; f < floorCount; f++) {
            const wy0 = baseGameY + f * floorH + floorH * 0.28;
            if (wy0 < winBaseY) continue;
            const wy1 = wy0 + winH;
            if (wy1 > topY - 0.15) continue;
            for (let wIdx = 0; wIdx < winCount; wIdx++) {
              if (winBuf.vCount >= MAX_TILE_WINDOW_VERTS) break;
              const tCenter = (wIdx + 0.5) / winCount;
              const wx0 = p0[0] + dx * (tCenter - tHalf) + offX;
              const wz0 = p0[1] + dz * (tCenter - tHalf) + offZ;
              const wx1 = p0[0] + dx * (tCenter + tHalf) + offX;
              const wz1 = p0[1] + dz * (tCenter + tHalf) + offZ;
              pushFastTri(winBuf, wx0, wy0, wz0, wx1, wy0, wz1, wx1, wy1, wz1, nx, 0, nz, 0, 0, 1, 0, 1, 1, 0.78, 0.86, 0.94);
              pushFastTri(winBuf, wx0, wy0, wz0, wx1, wy1, wz1, wx0, wy1, wz0, nx, 0, nz, 0, 0, 1, 1, 0, 1, 0.78, 0.86, 0.94);
            }
            if (winBuf.vCount >= MAX_TILE_WINDOW_VERTS) break;
          }
        }
      }

      // Triangulated flat/cap roof (fast path for tris & convex quads; underside ceiling for bridge spans)
      emitBuildingRoof(
        poly, roofBuf, wallsBuf,
        topY, pieceBotY,
        rr, rg, rb,
        wr, wg, wb,
        piece.isBridgeSpan,
        true
      );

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

  for (let i = 0; i < deferredBasilicas.length; i++) {
    emitBasilicaMetropolitanaNear(deferredBasilicas[i], wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM);
  }
  for (let i = 0; i < deferredColtejers.length; i++) {
    emitEdificioColtejerNear(deferredColtejers[i], wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM);
  }
  for (let i = 0; i < deferredCatedrales.length; i++) {
    emitCatedralLasMercedesNear(
      deferredCatedrales[i],
      wallsBuf,
      trimBuf,
      roofBuf,
      gradedGrid,
      tileSizeM,
      undefined,
      catedralPromenadeProfile
    );
  }
  for (let i = 0; i < deferredCalle130.length; i++) {
    emitCalle130SurNear(deferredCalle130[i], wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM);
  }
  for (let i = 0; i < deferredParques.length; i++) {
    emitParquePrincipalNear(deferredParques[i], wallsBuf, trimBuf, roofBuf, gradedGrid, tileSizeM);
  }

  return {
    walls: finalizeLayerBuf(wallsBuf, true),
    trim: finalizeLayerBuf(trimBuf),
    roofs: finalizeFastLayerBuf(roofBuf),
    windows: finalizeFastLayerBuf(winBuf),
    clipped,
  };
}

function emitMidObbBox(
  poly: ReadonlyArray<readonly [number, number]>,
  buf: ReturnType<typeof makeFastLayerBuf>,
  pieceBotY: number,
  topY: number,
  wr: number, wg: number, wb: number,
  rr: number, rg: number, rb: number
): boolean {
  const n = poly.length;
  // Choose dominant longest edge direction as OBB axis so rotated buildings keep exact silhouette.
  let bestLenSq = 0;
  let ux = 1;
  let uz = 0;
  for (let k = 0; k < n; k++) {
    const p0 = poly[k];
    const p1 = poly[(k + 1) % n];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const l2 = dx * dx + dz * dz;
    if (l2 > bestLenSq) {
      bestLenSq = l2;
      ux = dx;
      uz = dz;
    }
  }
  if (bestLenSq < 1e-4) return false;
  const invL = 1 / Math.sqrt(bestLenSq);
  ux *= invL;
  uz *= invL;
  const vx = -uz;
  const vz = ux;

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let k = 0; k < n; k++) {
    const x = poly[k][0];
    const z = poly[k][1];
    const u = x * ux + z * uz;
    const v = x * vx + z * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (maxU - minU < 0.25 || maxV - minV < 0.25) return false;

  // 4 CCW corners in XZ (cross((c1-c0),(c3-c0)).y <= 0 for upward roof & outward walls)
  const c0x = ux * minU + vx * minV;
  const c0z = uz * minU + vz * minV;
  const c1x = ux * maxU + vx * minV;
  const c1z = uz * maxU + vz * minV;
  const c2x = ux * maxU + vx * maxV;
  const c2z = uz * maxU + vz * maxV;
  const c3x = ux * minU + vx * maxV;
  const c3z = uz * minU + vz * maxV;

  // Ensure outward wall normals with consistent winding
  const s0 = 0.85 + 0.15 * Math.abs(-vx);
  const s1 = 0.85 + 0.15 * Math.abs(ux);
  // Wall c0->c1 normal (-vx, -vz)
  pushFastTri(buf, c1x, pieceBotY, c1z, c0x, pieceBotY, c0z, c0x, topY, c0z, -vx, 0, -vz, 0, 0, 1, 0, 1, 1, wr * s0, wg * s0, wb * s0);
  pushFastTri(buf, c1x, pieceBotY, c1z, c0x, topY, c0z, c1x, topY, c1z, -vx, 0, -vz, 0, 0, 1, 1, 0, 1, wr * s0, wg * s0, wb * s0);
  // Wall c1->c2 normal (ux, uz)
  pushFastTri(buf, c2x, pieceBotY, c2z, c1x, pieceBotY, c1z, c1x, topY, c1z, ux, 0, uz, 0, 0, 1, 0, 1, 1, wr * s1, wg * s1, wb * s1);
  pushFastTri(buf, c2x, pieceBotY, c2z, c1x, topY, c1z, c2x, topY, c2z, ux, 0, uz, 0, 0, 1, 1, 0, 1, wr * s1, wg * s1, wb * s1);
  // Wall c2->c3 normal (vx, vz)
  pushFastTri(buf, c3x, pieceBotY, c3z, c2x, pieceBotY, c2z, c2x, topY, c2z, vx, 0, vz, 0, 0, 1, 0, 1, 1, wr * s0, wg * s0, wb * s0);
  pushFastTri(buf, c3x, pieceBotY, c3z, c2x, topY, c2z, c3x, topY, c3z, vx, 0, vz, 0, 0, 1, 1, 0, 1, wr * s0, wg * s0, wb * s0);
  // Wall c3->c0 normal (-ux, -uz)
  pushFastTri(buf, c0x, pieceBotY, c0z, c3x, pieceBotY, c3z, c3x, topY, c3z, -ux, 0, -uz, 0, 0, 1, 0, 1, 1, wr * s1, wg * s1, wb * s1);
  pushFastTri(buf, c0x, pieceBotY, c0z, c3x, topY, c3z, c0x, topY, c0z, -ux, 0, -uz, 0, 0, 1, 1, 0, 1, wr * s1, wg * s1, wb * s1);
  // Roof (2 tris, normal +Y)
  pushFastTri(buf, c0x, topY, c0z, c2x, topY, c2z, c1x, topY, c1z, 0, 1, 0, 0, 0, 1, 1, 1, 0, rr, rg, rb);
  pushFastTri(buf, c0x, topY, c0z, c3x, topY, c3z, c2x, topY, c2z, 0, 1, 0, 0, 0, 0, 1, 1, 1, rr, rg, rb);
  return true;
}

export function buildBuildingsMidSimpleData(
  buildings: ReadonlyArray<TileBuilding>,
  profiles?: ReadonlyArray<ConformedRoadProfile>,
  junctions?: ReadonlyArray<ComputedJunction>,
  tileSizeM = 500,
  gradedGrid?: DecodedHeightGrid,
  tileCenterX?: number,
  tileCenterZ?: number
): RawNonIndexedGeometryData | null {
  const buf = makeFastLayerBuf(Math.max(256, Math.min(72_000, buildings.length * 30)));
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
    if (
      b.osmId === BASILICA_METROPOLITANA_OSM_ID &&
      emitBasilicaMetropolitanaMid(b, buf, gradedGrid, tileSizeM)
    ) {
      continue;
    }
    if (
      b.osmId === EDIFICIO_COLTEJER_OSM_ID &&
      emitEdificioColtejerMid(b, buf, gradedGrid, tileSizeM)
    ) {
      continue;
    }
    if (
      b.osmId === CATEDRAL_LAS_MERCEDES_OSM_ID &&
      emitCatedralLasMercedesMid(b, buf, gradedGrid, tileSizeM)
    ) {
      continue;
    }
    if (CATEDRAL_LAS_MERCEDES_SURROUNDING_OSM_IDS.has(b.osmId)) {
      continue;
    }
    if (
      b.osmId === CALLE_130_SUR_ANCHOR_OSM_ID &&
      emitCalle130SurMid(b, buf, gradedGrid, tileSizeM)
    ) {
      continue;
    }
    if (CALLE_130_SUR_SURROUNDING_OSM_IDS.has(b.osmId)) {
      continue;
    }
    if (
      b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID &&
      emitParquePrincipalMid(b, buf, gradedGrid, tileSizeM)
    ) {
      continue;
    }
    const rawBaseGameY = dmToGameY(b.baseYdm);
    const baseGameY = resolveCentroAlignedBaseY(
      b,
      rawBaseGameY,
      gradedGrid,
      tileSizeM,
      tileCenterX,
      tileCenterZ
    );
    const height = Math.max(2.6, b.heightDm * 0.1);
    const topY = baseGameY + height;
    const styleIdx = Math.max(0, Math.min(5, b.styleCode));
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const [rr, rg, rb] = STYLE_ROOF_COLORS[styleIdx];

    for (let pi = 0; pi < entry.pieces.length; pi++) {
      const piece = entry.pieces[pi];
      const polyRaw = piece.ring;
      if (polyRaw.length < 3) continue;
      const pieceBotY = piece.isBridgeSpan
        ? piece.bottomY
        : baseGameY !== rawBaseGameY
          ? baseGameY - BUILDING_BURY_DEPTH_M
          : piece.bottomY;
      if (topY <= pieceBotY + 0.25) continue;

      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < polyRaw.length; k++) {
        const px = polyRaw[k][0];
        const pz = polyRaw[k][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      const bboxArea = (maxX - minX) * (maxZ - minZ);
      // Sub-pixel footprint at 750-3200m mid-ring distance (50% internal res)
      if (bboxArea < 30 && height < 5.5) continue;

      // Replace multi-edge ordinary mid-ring buildings with a tight oriented box (30 verts, zero earcut).
      if (polyRaw.length > 4 && (height < 16 || bboxArea < 500)) {
        if (emitMidObbBox(polyRaw, buf, pieceBotY, topY, wr, wg, wb, rr, rg, rb)) {
          continue;
        }
      }

      const poly = ensureOutwardPolygonWinding(polyRaw);
      for (let k = 0; k < poly.length; k++) {
        const p0 = poly[k];
        const p1 = poly[(k + 1) % poly.length];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const len = Math.sqrt(dx * dx + dz * dz);
        if (len < 0.25) continue;
        const nx = dz / len;
        const nz = -dx / len;
        const shade = 0.85 + 0.15 * Math.abs(nx);
        const sr = wr * shade;
        const sg = wg * shade;
        const sb = wb * shade;
        // Match pushVerticalQuad outward CCW winding so dot(cross(b-a, c-a), n) > 0
        pushFastTri(buf, p0[0], pieceBotY, p0[1], p1[0], topY, p1[1], p1[0], pieceBotY, p1[1], nx, 0, nz, 0, 0, 1, 1, 1, 0, sr, sg, sb);
        pushFastTri(buf, p0[0], pieceBotY, p0[1], p0[0], topY, p0[1], p1[0], topY, p1[1], nx, 0, nz, 0, 0, 0, 1, 1, 1, sr, sg, sb);
      }

      emitBuildingRoof(
        poly, buf, null,
        topY, pieceBotY,
        rr, rg, rb,
        wr, wg, wb,
        false,
        false
      );
    }
  }
  return finalizeFastLayerBuf(buf);
}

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

export interface LodSupertileCutoutGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array | Uint32Array;
  fullIndices: Uint16Array | Uint32Array;
  /** 16-bit mask of every 500 m cell (sz*4 + sx) overlapped by each volume's footprint. */
  volumeCellMasks: Uint16Array;
  volumeCount: number;
}

const LOD_INDICES_PER_VOLUME = 30;
const LOD_VERTS_PER_VOLUME = 20;

function writeLodQuad(
  pos: Float32Array,
  nrm: Float32Array,
  col: Float32Array,
  vOff: number,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  nx: number, ny: number, nz: number,
  r: number, g: number, b: number
): void {
  const p = vOff * 3;
  pos[p] = x0; pos[p + 1] = y0; pos[p + 2] = z0;
  pos[p + 3] = x1; pos[p + 4] = y1; pos[p + 5] = z1;
  pos[p + 6] = x2; pos[p + 7] = y2; pos[p + 8] = z2;
  pos[p + 9] = x3; pos[p + 10] = y3; pos[p + 11] = z3;
  for (let k = 0; k < 12; k += 3) {
    nrm[p + k] = nx; nrm[p + k + 1] = ny; nrm[p + k + 2] = nz;
    col[p + k] = r; col[p + k + 1] = g; col[p + k + 2] = b;
  }
}

/**
 * Builds an indexed 5-face box batch for a 2x2 km LOD supertile with terracotta/slab roof colors,
 * directional face shading, subtle deterministic tone jitter, and a 16-bit per-volume cell mask
 * so any 500 m cell covered by a loaded near/mid tile (including straddling boxes) is masked out.
 */
export function buildCutoutLodSupertileGeometryData(
  lod: LodSupertileData,
  supertileSizeM = 2000
): LodSupertileCutoutGeometryData | null {
  const volumeCount = lod.volumes.length;
  if (volumeCount === 0) return null;

  const vertCount = volumeCount * LOD_VERTS_PER_VOLUME;
  const idxCount = volumeCount * LOD_INDICES_PER_VOLUME;
  const useUint32 = vertCount > 65535;

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const fullIndices = useUint32 ? new Uint32Array(idxCount) : new Uint16Array(idxCount);
  const volumeCellMasks = new Uint16Array(volumeCount);

  const half = supertileSizeM * 0.5;
  const cellSize = supertileSizeM / BASE_CELLS_PER_SIDE;
  const maxCell = BASE_CELLS_PER_SIDE - 1;

  for (let i = 0; i < volumeCount; i++) {
    const v = lod.volumes[i];
    const styleIdx = Math.max(0, Math.min(5, v.styleCode));
    const [wr, wg, wb] = STYLE_WALL_COLORS[styleIdx];
    const [rr, rg, rb] = STYLE_ROOF_COLORS[styleIdx];

    const cx = v.cxDm * 0.1;
    const cz = v.czDm * 0.1;
    const hw = Math.max(1.0, v.widthDm * 0.05);
    const hd = Math.max(1.0, v.depthDm * 0.05);
    const x0 = cx - hw;
    const x1 = cx + hw;
    const z0 = cz - hd;
    const z1 = cz + hd;
    const y0 = dmToGameY(v.baseYdm) - BUILDING_BURY_DEPTH_M;
    const h = Math.max(3.0, v.heightDm * 0.1) + BUILDING_BURY_DEPTH_M;
    const y1 = y0 + h;

    // 16-bit mask of all 500 m cells touched by this volume's bounding box
    const minCx = Math.max(0, Math.min(maxCell, Math.floor((x0 + half) / cellSize)));
    const maxCx = Math.max(0, Math.min(maxCell, Math.floor((x1 + half) / cellSize)));
    const minCz = Math.max(0, Math.min(maxCell, Math.floor((z0 + half) / cellSize)));
    const maxCz = Math.max(0, Math.min(maxCell, Math.floor((z1 + half) / cellSize)));
    let mask = 0;
    for (let czIdx = minCz; czIdx <= maxCz; czIdx++) {
      for (let cxIdx = minCx; cxIdx <= maxCx; cxIdx++) {
        mask |= 1 << (czIdx * BASE_CELLS_PER_SIDE + cxIdx);
      }
    }
    volumeCellMasks[i] = mask;

    // Deterministic integer hash for subtle per-volume variation (zero sin() hashes)
    const hash = Math.imul((v.cxDm * 73856093) ^ (v.czDm * 19349663) ^ (styleIdx * 83492791), 2654435761) >>> 0;
    const jitter = 0.89 + (hash / 4294967295) * 0.19; // [0.89 .. 1.08]
    const nsShade = 0.90 * jitter;
    const ewShade = 0.82 * jitter;
    const roofShade = 0.96 * jitter;

    const vb = i * LOD_VERTS_PER_VOLUME;
    // Top (+Y)
    writeLodQuad(positions, normals, colors, vb,
      x0, y1, z0, x0, y1, z1, x1, y1, z1, x1, y1, z0,
      0, 1, 0, rr * roofShade, rg * roofShade, rb * roofShade);
    // North (-Z)
    writeLodQuad(positions, normals, colors, vb + 4,
      x1, y0, z0, x0, y1, z0, x1, y1, z0, x0, y0, z0,
      0, 0, -1, wr * nsShade, wg * nsShade, wb * nsShade);
    // South (+Z)
    writeLodQuad(positions, normals, colors, vb + 8,
      x0, y0, z1, x1, y1, z1, x0, y1, z1, x1, y0, z1,
      0, 0, 1, wr * nsShade, wg * nsShade, wb * nsShade);
    // West (-X)
    writeLodQuad(positions, normals, colors, vb + 12,
      x0, y0, z0, x0, y1, z1, x0, y1, z0, x0, y0, z1,
      -1, 0, 0, wr * ewShade, wg * ewShade, wb * ewShade);
    // East (+X)
    writeLodQuad(positions, normals, colors, vb + 16,
      x1, y0, z1, x1, y1, z0, x1, y1, z1, x1, y0, z0,
      1, 0, 0, wr * ewShade, wg * ewShade, wb * ewShade);

    const ib = i * LOD_INDICES_PER_VOLUME;
    // Top: (0,1,2), (0,2,3)
    fullIndices[ib] = vb; fullIndices[ib + 1] = vb + 1; fullIndices[ib + 2] = vb + 2;
    fullIndices[ib + 3] = vb; fullIndices[ib + 4] = vb + 2; fullIndices[ib + 5] = vb + 3;
    // 4 sides: (0,1,2), (0,3,1)
    for (let f = 0; f < 4; f++) {
      const fv = vb + 4 + f * 4;
      const fi = ib + 6 + f * 6;
      fullIndices[fi] = fv; fullIndices[fi + 1] = fv + 1; fullIndices[fi + 2] = fv + 2;
      fullIndices[fi + 3] = fv; fullIndices[fi + 4] = fv + 3; fullIndices[fi + 5] = fv + 1;
    }
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    indices: useUint32 ? new Uint32Array(fullIndices) : new Uint16Array(fullIndices),
    fullIndices,
    volumeCellMasks,
    volumeCount,
  };
}

/**
 * Rewrites a LOD supertile's active index buffer in-place to exclude any volume overlapping
 * a loaded fine-tile cell in `hiddenMask16` (zero allocations, single draw call).
 */
export function compactLodSupertileIndices(
  data: LodSupertileCutoutGeometryData,
  targetIndices: Uint16Array | Uint32Array,
  hiddenMask16: number
): number {
  const full = data.fullIndices;
  const masks = data.volumeCellMasks;
  if (hiddenMask16 === 0) {
    targetIndices.set(full);
    return full.length;
  }
  let write = 0;
  for (let i = 0; i < data.volumeCount; i++) {
    if ((masks[i] & hiddenMask16) !== 0) continue;
    const off = i * LOD_INDICES_PER_VOLUME;
    for (let k = 0; k < LOD_INDICES_PER_VOLUME; k++) {
      targetIndices[write++] = full[off + k];
    }
  }
  return write;
}
