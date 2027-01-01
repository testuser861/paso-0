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
  makeFastLayerBuf,
  finalizeFastLayerBuf,
  pushFastTri,
  pushFastTopTriUp,
  type FastLayerBuffer,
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
  segsProperlyIntersectXZ,
  isValidSidewalkQuadXZ,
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
import { sampleLocalTileHeightY } from './terrain';
import { pointInPolyXZ, segmentsIntersect2D } from './terrainGrading';
import { buildAllConformedRoadProfiles } from './roadProfiles';
import { buildPlazaPolygonChecker } from './roadsAndJunctions';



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
    if (prof.isBridge || r.tunnel || r.unpaved || r.roadClass < 1 || r.roadClass > 3 || prof.count < 2) continue;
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

export interface RoadQuadEntry {
  profileIdx: number;
  osmId: number;
  ax: number; az: number; // L0
  bx: number; bz: number; // R0
  cx: number; cz: number; // R1
  dx: number; dz: number; // L1
  minX: number; maxX: number; minZ: number; maxZ: number;
  sx0: number; sz0: number; vx: number; vz: number; invLenSq: number; innerHalfWSq: number;
}

export function pointStrictlyInsideQuadXZ(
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

export function buildVehicularRoadOverlapChecker(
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



export function sidewalkTriOverlapsRoadOrJunction(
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

export function findCornerForLegSide(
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


export function emitSidewalkQuadWithSkirts(
  buf: FastLayerBuffer,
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
      pushFastTri(buf, i0x, i0yBot, i0z, i1x, i1yBot, i1z, i1x, i1yTop, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0, v1, 0.12, v1, 0.78, 0.76, 0.73);
      pushFastTri(buf, i0x, i0yBot, i0z, i1x, i1yTop, i1z, i0x, i0yTop, i0z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0.12, v0, 0.78, 0.76, 0.73);
    } else {
      pushFastTri(buf, i0x, i0yBot, i0z, i1x, i1yTop, i1z, i1x, i1yBot, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v1, 0, v1, 0.78, 0.76, 0.73);
      pushFastTri(buf, i0x, i0yBot, i0z, i0x, i0yTop, i0z, i1x, i1yTop, i1z, -nxAvg, 0, -nzAvg, 0, v0, 0.12, v0, 0.12, v1, 0.78, 0.76, 0.73);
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
      pushFastTri(buf, o0x, o0yTop, o0z, o0x, o0ySkirt, o0z, o1x, o1ySkirt, o1z, outNX, 0, outNZ, outerU0, v0, 0.65, v0, 0.65, v1, 0.74, 0.72, 0.69);
      pushFastTri(buf, o0x, o0yTop, o0z, o1x, o1ySkirt, o1z, o1x, o1yTop, o1z, outNX, 0, outNZ, outerU0, v0, 0.65, v1, outerU1, v1, 0.74, 0.72, 0.69);
    } else {
      pushFastTri(buf, o0x, o0yTop, o0z, o1x, o1ySkirt, o1z, o0x, o0ySkirt, o0z, outNX, 0, outNZ, outerU0, v0, 0.65, v1, 0.65, v0, 0.74, 0.72, 0.69);
      pushFastTri(buf, o0x, o0yTop, o0z, o1x, o1yTop, o1z, o1x, o1ySkirt, o1z, outNX, 0, outNZ, outerU0, v0, outerU1, v1, 0.65, v1, 0.74, 0.72, 0.69);
    }
  }
  return true;
}

/**
 * Emits a convex mitered corner sidewalk fan wrapping from (p0, o0) through the intersection
 * of the two legs' outer sidewalk lines (`apex`) to (pLast, oLast). Used whenever the curb
 * fillet radius is smaller than SIDEWALK_WIDTH_M so the naive parallel offset would invert.
 */
export function emitCornerSidewalkFan(
  buf: FastLayerBuffer,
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

  // If every top triangle was clipped/rejected because the corner lies inside road asphalt,
  // skip emitting stray vertical curbs or outer skirts across the carriageway.
  if (emitted === 0) return false;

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
    const mx = 0.5 * (px0 + px1) + nx * 0.2;
    const mz = 0.5 * (pz0 + pz1) + nz * 0.2;
    if (
      (hasSelfPoly && pointInPolyXZ(mx, mz, selfPoly!.polyX, selfPoly!.polyZ)) ||
      hitsRoadOrJunc(mx, mz, 0.1)
    ) {
      vDist += sl;
      continue;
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
      pushFastTri(buf, px0, yBot0, pz0, px1, yBot1, pz1, px1, yTop1, pz1, -nx, 0, -nz, 0, v0, 0, v1, 0.12, v1, 0.78, 0.76, 0.73);
      pushFastTri(buf, px0, yBot0, pz0, px1, yTop1, pz1, px0, yTop0, pz0, -nx, 0, -nz, 0, v0, 0.12, v1, 0.12, v0, 0.78, 0.76, 0.73);
    } else {
      pushFastTri(buf, px0, yBot0, pz0, px1, yTop1, pz1, px1, yBot1, pz1, -nx, 0, -nz, 0, v0, 0.12, v1, 0, v1, 0.78, 0.76, 0.73);
      pushFastTri(buf, px0, yBot0, pz0, px0, yTop0, pz0, px1, yTop1, pz1, -nx, 0, -nz, 0, v0, 0.12, v0, 0.12, v1, 0.78, 0.76, 0.73);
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
      if (
        (hasSelfPoly && pointInPolyXZ(midX, midZ, selfPoly!.polyX, selfPoly!.polyZ)) ||
        hitsRoadOrJunc(midX, midZ, 0.1)
      ) {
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
      pushFastTri(buf, ox0, yTop0, oz0, ox1, ySk1, oz1, ox0, ySk0, oz0, nx, 0, nz, 0.5, 0, 0.65, dl / 4, 0.65, 0, 0.74, 0.72, 0.69);
      pushFastTri(buf, ox0, yTop0, oz0, ox1, yTop1, oz1, ox1, ySk1, oz1, nx, 0, nz, 0.5, 0, 0.5, dl / 4, 0.65, dl / 4, 0.74, 0.72, 0.69);
    }
  }
  return emitted > 0;
}

export function emitSidewalkEndCap(
  buf: FastLayerBuffer,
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
    pushFastTri(buf, ix, iYBot, iz, ox, oYBot, oz, ox, oYTop, oz, capDirX, 0, capDirZ, 0, 0, 0.25, 0, 0.25, 0.12, 0.78, 0.76, 0.73);
    pushFastTri(buf, ix, iYBot, iz, ox, oYTop, oz, ix, iYTop, iz, capDirX, 0, capDirZ, 0, 0, 0.25, 0.12, 0, 0.12, 0.78, 0.76, 0.73);
  } else {
    pushFastTri(buf, ix, iYBot, iz, ox, oYTop, oz, ox, oYBot, oz, capDirX, 0, capDirZ, 0, 0, 0.25, 0.12, 0.25, 0, 0.78, 0.76, 0.73);
    pushFastTri(buf, ix, iYBot, iz, ix, iYTop, iz, ox, oYTop, oz, capDirX, 0, capDirZ, 0, 0, 0, 0.12, 0.25, 0.12, 0.78, 0.76, 0.73);
  }
}

export interface SidewalkClipPoly {
  ccw: Vec2XZ[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  junctionIndex?: number;
  profileIndex?: number;
}

export interface SidewalkClipIndex {
  query: (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    ignoreJunctionIndex?: number,
    ignoreProfileIndex?: number
  ) => Vec2XZ[][];
}

export function buildSidewalkClipIndex(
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
export function emitClippedSidewalkTopTri(
  buf: FastLayerBuffer,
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
    pushFastTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
    return true;
  }

  const clips = clipIndex.query(minX, maxX, minZ, maxZ, ignoreJunctionIndex, ignoreProfileIndex);
  if (clips.length === 0) {
    pushFastTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
    return true;
  }

  const triCCW = ensureCCWXZ([[ax, az], [bx, bz], [cx, cz]]);
  const origArea = polygonAreaXZ(triCCW);
  if (origArea < 0.005) return false;
  const sub = subtractConvexListFromPolygonXZ(triCCW, clips, preserveSlivers ? 0.01 : 0.04);
  if (sub.inside.length === 0) {
    // Untouched
    pushFastTopTriUp(buf, ax, ay, az, anx, any, anz, au, av, bx, by, bz, bnx, bny, bnz, bu, bv, cx, cy, cz, cnx, cny, cnz, cu, cv);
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
      pushFastTopTriUp(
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

export function buildSidewalksGeometryData(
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
  const buf = makeFastLayerBuf(4096);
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
              pushTri: pushFastTri,
              pushTopTriUp: pushFastTopTriUp,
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

        const savedVCount = buf.vCount;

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
          buf.vCount = savedVCount;
          emitCornerSidewalkFan(buf, c, legA, legB, evalEdgeY, hitsRoadOrJunc, jnx, jny, jnz, nearWallFn, clipIndex, ji, smoothSidewalkTransitions, smoothSidewalkTransitions, smoothSidewalkTransitions ? j : undefined);
        }
      }
    }
  }

  return finalizeFastLayerBuf(buf);
}
