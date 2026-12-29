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
  pushFastTri as pushTri,
  pushFastTriSmooth as pushTriSmooth,
  pushBox,
  mergeRawNonIndexedGeometry,
  signedRingAreaXZ,
  pushOrientedQuad,
  pushOrientedWallPrism,
  pushTaperedWingPrism,
  pushFastWaterTriUp as pushWaterTriUp,
  pushTopTriUp,
  pushRotatedBox,
  type FastLayerBuffer,
  isPlazaParkName,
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
import { emitSubdividedConformedTri, appendPolygonFlat } from './roadsAndJunctions';

export function appendContinuousLinearWaterRibbon(
  buf: FastLayerBuffer,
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

export function buildWaterGeometryData(
  water: ReadonlyArray<TileWater>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  _gradedGrid?: DecodedHeightGrid,
  waterProfiles?: TileWaterProfiles | null,
  continuousRibbon = false
): RawNonIndexedGeometryData | null {
  const buf = makeFastLayerBuf(256);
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
  return finalizeFastLayerBuf(buf);
}



export function appendCorridorMediansToBuf(
  buf: FastLayerBuffer,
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

export function buildGreenGeometryData(
  green: ReadonlyArray<TileGreenArea>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  maxEdgeM = 8.0,
  corridorInfo?: CorridorAnalysisResult | null,
  maxDepth = 5,
  greenClipIndex?: GreenClipObstacleIndex | null
): RawNonIndexedGeometryData | null {
  const buf = makeFastLayerBuf(8192);
  for (let i = 0; i < green.length; i++) {
    const g = green[i];
    if (g.kind === 3) continue; // skip broad urban landuse tint to avoid covering terrain/roads
    if (g.kind === 0 && isPlazaParkName(g.name)) continue; // plazas draw with stone floor instead of grass
    const r = g.kind === 0 ? 0.34 : g.kind === 1 ? 0.28 : 0.30;
    const gr = g.kind === 0 ? 0.56 : g.kind === 1 ? 0.62 : 0.52;
    const b = g.kind === 0 ? 0.30 : g.kind === 1 ? 0.26 : 0.24;
    // Parks conform at <= 8 m; broad forests (kind === 2) conform at <= 12 m.
    // Triangles near roads, bridges, or depressed trenches still run exact Clipper2 subtraction.
    const polyMaxEdgeM = g.kind === 2 ? Math.max(maxEdgeM, 12.0) : maxEdgeM;
    const polyMaxDepth = g.kind === 2 ? Math.min(maxDepth, 4) : maxDepth;
    const drapeToTerrainGrid = maxEdgeM < 20.0;
    appendPolygonFlat(buf, g.ptsDm, grid, tileSizeM, 0.02, r, gr, b, true, polyMaxEdgeM, polyMaxDepth, greenClipIndex, g.kind === 2, drapeToTerrainGrid);
  }
  appendCorridorMediansToBuf(buf, corridorInfo, 'grass', greenClipIndex);
  return finalizeFastLayerBuf(buf);
}

export function buildPlazasGeometryData(
  plazas: ReadonlyArray<TilePlaza>,
  green: ReadonlyArray<TileGreenArea>,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  maxEdgeM = 4.0,
  corridorInfo?: CorridorAnalysisResult | null
): RawNonIndexedGeometryData | null {
  const buf = makeFastLayerBuf(512);
  const seenIds = new Set<number>();
  const drapeToTerrainGrid = maxEdgeM < 20.0;
  for (let i = 0; i < plazas.length; i++) {
    const pl = plazas[i];
    seenIds.add(pl.osmId);
    appendPolygonFlat(buf, pl.ptsDm, grid, tileSizeM, 0.055, 0.95, 0.92, 0.88, true, maxEdgeM, 2, undefined, false, drapeToTerrainGrid);
  }
  // Defensive fallback for legacy baked tiles where "Parque Principal" or "Plaza" still sits in tile.green
  for (let i = 0; i < green.length; i++) {
    const g = green[i];
    if (g.kind === 0 && isPlazaParkName(g.name) && !seenIds.has(g.osmId)) {
      appendPolygonFlat(buf, g.ptsDm, grid, tileSizeM, 0.055, 0.95, 0.92, 0.88, true, maxEdgeM, 2, undefined, false, drapeToTerrainGrid);
    }
  }
  appendCorridorMediansToBuf(buf, corridorInfo, 'concrete');
  return finalizeFastLayerBuf(buf);
}

export { isPlazaParkName };
