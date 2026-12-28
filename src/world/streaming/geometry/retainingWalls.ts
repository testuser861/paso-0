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
import { sampleLocalTileHeightY } from './terrain';
import { pointInPolyXZ } from './terrainGrading';

export function pushWallTri(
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

export function appendContinuousWallSegment(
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
export function buildWallSurfaceClipChecker(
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
export function clipWallPolylinesAgainstSurfaces(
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
export function clipServiceRoadsAtBuildings(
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

export function buildRetainingWallsMeshFromPolylines(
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

export function buildOverpassAbutmentsGeometry(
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
