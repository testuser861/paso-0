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
  isValidSidewalkQuadXZ,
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
import { sampleLocalTileHeightY, roadYOffsetForClass, createPaddedHeightSampler, buildBorderLockMask, applyLongitudinalSlopeChangeLimiter } from './terrain';
import { recomputeProfileNormals, POST_LIFT_MARGIN_M } from './roadProfiles';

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
export function liftJunctionsOverWaterProtectedTerrain(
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

export function segmentsIntersect2D(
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


export function pointInPolyXZ(px: number, pz: number, xs: ArrayLike<number>, zs: ArrayLike<number>): boolean {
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
  const cellSize = 8.0;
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
        ya: p.ys[k],
        yb: p.ys[k + 1],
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
        if (excludeOsmIds && excludeOsmIds.length > 0) {
          let excluded = false;
          for (let ei = 0; ei < excludeOsmIds.length; ei++) {
            if (excludeOsmIds[ei] === s.osmId) { excluded = true; break; }
          }
          if (excluded) continue;
        }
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

  const pointHitsRoadObstacle = (
    px: number,
    pz: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null,
    surfaceY?: number,
    minDropM = 0.85
  ): boolean => {
    const c = Math.max(0, Math.min(gridDim - 1, Math.floor((px + half) * invCell)));
    const r = Math.max(0, Math.min(gridDim - 1, Math.floor((pz + half) * invCell)));
    const rs = rBuckets[r * gridDim + c];
    if (!rs) return false;
    for (let i = 0; i < rs.length; i++) {
      const s = rs[i];
      if (s.osmId === ownOsmId) continue;
      if (excludeOsmIds && excludeOsmIds.length > 0) {
        let excluded = false;
        for (let ei = 0; ei < excludeOsmIds.length; ei++) {
          if (excludeOsmIds[ei] === s.osmId) { excluded = true; break; }
        }
        if (excluded) continue;
      }
      let t = ((px - s.ax) * s.vx + (pz - s.az) * s.vz) * s.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (s.ax + s.vx * t);
      const dz = pz - (s.az + s.vz * t);
      if (dx * dx + dz * dz < s.padSq) {
        if (surfaceY !== undefined && s.ya !== undefined && s.yb !== undefined) {
          const otherY = s.ya + (s.yb - s.ya) * t;
          // Only treat another road as a fill-blocking obstacle when it sits genuinely lower.
          if (otherY >= surfaceY - minDropM) continue;
        }
        return true;
      }
    }
    return false;
  };

  const hitsRoadObstacle = (
    x: number,
    z: number,
    nx: number,
    nz: number,
    diff: number,
    ownOsmId: number,
    excludeOsmIds?: ReadonlyArray<number> | null,
    surfaceY?: number,
    minDropM = 0.85
  ): boolean => {
    const absDiff = Math.abs(diff);
    if (absDiff < 0.2) return false;
    const run = diff > 0 ? absDiff * RETAINING_WALL_FILL_RUN_PER_M : absDiff * RETAINING_WALL_CUT_RUN_PER_M;
    const startD = 0.6;
    if (run <= startD) {
      return pointHitsRoadObstacle(x + nx * run, z + nz * run, ownOsmId, excludeOsmIds, surfaceY, minDropM);
    }
    const steps = Math.max(1, Math.ceil((run - startD) / 1.0));
    for (let s = 0; s <= steps; s++) {
      const d = startD + ((run - startD) * s) / steps;
      if (pointHitsRoadObstacle(x + nx * d, z + nz * d, ownOsmId, excludeOsmIds, surfaceY, minDropM)) return true;
    }
    return false;
  };

  return { hitsObstacle, hitsRoadObstacle, pointHitsObstacle };
}

/**
 * Spatial proximity checker against emitted retaining wall polylines (including wing walls).
 */
export function buildWallProximityChecker(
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

export interface RawWallChainPt {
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

export interface BoundaryChainPiece {
  startKey: string | null;
  endKey: string | null;
  pts: RawWallChainPt[];
}

export function subdivideBoundarySegment(
  out: RawWallChainPt[],
  a: RawWallChainPt,
  b: RawWallChainPt,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null,
  maxStepM = 2.0
): void {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.sqrt(dx * dx + dz * dz);
  const steps = Math.max(1, Math.ceil(len / maxStepM));
  if (steps === 1) {
    out.push(b);
    return;
  }
  const invSteps = 1 / steps;
  const dnx = b.nx - a.nx;
  const dnz = b.nz - a.nz;
  const dsy = b.surfaceY - a.surfaceY;
  const sameNormal = dnx === 0 && dnz === 0;
  const hasWater = waterProtection != null;
  const sps = rawGrid.samplesPerSide;
  const spsM1 = sps - 1;
  const half = tileSizeM * 0.5;
  const invSpacing = spsM1 > 0 ? spsM1 / tileSizeM : 0;
  const heightsY = rawGrid.heightsY;
  for (let s = 1; s < steps; s++) {
    const t = s * invSteps;
    const x = a.x + dx * t;
    const z = a.z + dz * t;
    let nx = a.nx;
    let nz = a.nz;
    if (!sameNormal) {
      nx += dnx * t;
      nz += dnz * t;
      const nl = Math.sqrt(nx * nx + nz * nz) || 1;
      nx /= nl;
      nz /= nl;
    }
    const surfaceY = a.surfaceY + dsy * t;
    let fx = (x + half) * invSpacing;
    let fz = (z + half) * invSpacing;
    if (fx < 0) fx = 0;
    else if (fx > spsM1) fx = spsM1;
    if (fz < 0) fz = 0;
    else if (fz > spsM1) fz = spsM1;
    const x0 = fx | 0;
    const z0 = fz | 0;
    const x1 = x0 < spsM1 ? x0 + 1 : x0;
    const z1 = z0 < spsM1 ? z0 + 1 : z0;
    const tx = fx - x0;
    const tz = fz - z0;
    const row0 = z0 * sps;
    const row1 = z1 * sps;
    const h00 = heightsY[row0 + x0];
    const h10 = heightsY[row0 + x1];
    const h01 = heightsY[row1 + x0];
    const h11 = heightsY[row1 + x1];
    const rawY = (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
    const diff = surfaceY - rawY;
    const forceWaterCut =
      hasWater &&
      diff < -0.5 &&
      isNearWaterProtection(waterProtection!, sps, tileSizeM, x, z);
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
  out.push(b);
}

export function isNearWaterProtection(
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

export function makeChainPt(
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
  const nl = Math.sqrt(nx * nx + nz * nz) || 1;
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

export function smoothPolylineTopHeights(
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
    const dx = xs[i] - xs[i - 1];
    const dz = zs[i] - zs[i - 1];
    dists[i] = dists[i - 1] + Math.sqrt(dx * dx + dz * dz);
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
  smoothSidewalkTransitions = false,
  linearWaterMask: Uint8Array | null = null
): RetainingWallPolyline[] {
  const pieces: BoundaryChainPiece[] = [];
  const halfTile = tileSizeM * 0.5;
  const sps = rawGrid.samplesPerSide;
  const spacingM = tileSizeM / Math.max(1, sps - 1);
  const invSpacing = 1 / spacingM;
  const isWaterBlockedAt = (x: number, z: number): boolean => {
    if (waterProtection && isNearWaterProtection(waterProtection, sps, tileSizeM, x, z)) {
      return true;
    }
    if (linearWaterMask) {
      const c = Math.max(0, Math.min(sps - 1, Math.round((x + halfTile) * invSpacing)));
      const r = Math.max(0, Math.min(sps - 1, Math.round((z + halfTile) * invSpacing)));
      if (linearWaterMask[r * sps + c] === 1) return true;
    }
    return false;
  };
  const canSmoothFillPoint = (pt: RawWallChainPt): boolean => {
    if (pt.diff <= 0 || pt.diff >= SMART_FILL_TROUGH_MAX_GAP_M) return false;
    if (isWaterBlockedAt(pt.x, pt.z)) return false;
    if (
      obstacleIndex?.hitsRoadObstacle &&
      obstacleIndex.hitsRoadObstacle(
        pt.x,
        pt.z,
        pt.nx,
        pt.nz,
        pt.diff,
        pt.roadOsmId,
        pt.excludeOsmIds,
        pt.surfaceY,
        0.85
      )
    ) {
      return false;
    }
    const ctx = classifyDirectionalFillContext(
      rawGrid.heightsY,
      sps,
      tileSizeM,
      spacingM,
      pt.x,
      pt.z,
      pt.nx,
      pt.nz,
      pt.surfaceY,
      pt.rawY
    );
    const localSlope = sampleLocalGridSlope(rawGrid.heightsY, sps, tileSizeM, spacingM, pt.x, pt.z);
    const fw = computeSmartRoadFillWeight(pt.diff, localSlope, false, ctx);
    return fw >= SMART_FILL_SUPPRESS_WALL_THRESHOLD;
  };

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
  const junctionExclMap = bindings ? new Map<ComputedJunction, number[]>() : null;
  if (bindings && junctionExclMap) {
    for (let bi = 0; bi < bindings.length; bi++) {
      const b = bindings[bi];
      const osm = profiles[bi]?.road.osmId;
      if (osm === undefined) continue;
      if (b.startJunction) {
        let arr = junctionExclMap.get(b.startJunction);
        if (!arr) { arr = []; junctionExclMap.set(b.startJunction, arr); }
        if (!arr.includes(osm)) arr.push(osm);
      }
      if (b.endJunction && b.endJunction !== b.startJunction) {
        let arr = junctionExclMap.get(b.endJunction);
        if (!arr) { arr = []; junctionExclMap.set(b.endJunction, arr); }
        if (!arr.includes(osm)) arr.push(osm);
      }
    }
  }
  const emptyExcl: number[] = [];
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (!j.ownedByTile || j.usedConvexHull) continue;
    const jExcl = junctionExclMap?.get(j) ?? emptyExcl;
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
        const curPt = makeChainPt(x, z, nx, nz, sY, rawGrid, tileSizeM, waterProtection, -1, jExcl);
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
      const dx = pts[i].x - pts[i - 1].x;
      const dz = pts[i].z - pts[i - 1].z;
      arc[i] = arc[i - 1] + Math.sqrt(dx * dx + dz * dz);
    }

    // Hysteresis extraction along the chain
    interface WallRun { start: number; end: number; kind: 'cut' | 'fill' }
    const runs: WallRun[] = [];
    let activeKind: 'cut' | 'fill' | null = null;
    let runStart = -1;
    // 0 = untested, 1 = hit obstacle, 2 = no hit (reused by canBridgeGap in O(1))
    const hitObsArr = obstacleIndex ? new Uint8Array(n) : null;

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
        hitObsArr![i] = hitObs ? 1 : 2;
      }
      const smoothFillable =
        !onOuterMargin &&
        !exceedsTalud &&
        pt.diff >= RETAINING_WALL_END_M &&
        canSmoothFillPoint(pt);
      const wantCutStart =
        !onOuterMargin &&
        (pt.diff < -RETAINING_WALL_TALUD_MAX_M ||
          pt.forceWaterCut ||
          (pt.diff <= -RETAINING_WALL_START_M && hitObs));
      const wantFillStart =
        !onOuterMargin &&
        !smoothFillable &&
        (pt.diff > RETAINING_WALL_TALUD_MAX_M ||
          (pt.diff >= RETAINING_WALL_START_M && hitObs));
      const stayCut =
        !onOuterMargin &&
        (pt.diff < -RETAINING_WALL_TALUD_MAX_M ||
          pt.forceWaterCut ||
          (pt.diff <= -RETAINING_WALL_END_M && (obstacleIndex ? hitObs : true)));
      const stayFill =
        !onOuterMargin &&
        !smoothFillable &&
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
      if (!obstacleIndex || !hitObsArr) return true;
      for (let g = aIdx + 1; g < bIdx; g++) {
        const gp = pts[g];
        if (gp.forceWaterCut || Math.abs(gp.diff) > RETAINING_WALL_TALUD_MAX_M) continue;
        let state = hitObsArr[g];
        if (state === 0) {
          state = obstacleIndex.hitsObstacle(gp.x, gp.z, gp.nx, gp.nz, gp.diff, gp.roadOsmId, gp.excludeOsmIds) ? 1 : 2;
          hitObsArr[g] = state;
        }
        if (state !== 1) return false;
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

export function finalizeWallPolyline(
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
export function clampProfilesForMaxWallHeight(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  bindings: ReadonlyArray<ProfileEndpointBinding>,
  rawGrid: DecodedHeightGrid,
  tileSizeM: number,
  waterProtection: WaterProtectionData | null,
  obstacleIndex: TaludObstacleIndex | null,
  junctions: ReadonlyArray<ComputedJunction>,
  corridorInfo: CorridorAnalysisResult | null = null,
  protectedProfiles: ReadonlySet<number> | null = null,
  smoothTransitions = false,
  linearWaterMask: Uint8Array | null = null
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
    smoothTransitions,
    linearWaterMask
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
    const wCount = walls.length;
    const wMinX = new Float32Array(wCount);
    const wMaxX = new Float32Array(wCount);
    const wMinZ = new Float32Array(wCount);
    const wMaxZ = new Float32Array(wCount);
    const wTargetH = new Float32Array(wCount);
    const wHasExcess = new Uint8Array(wCount);
    for (let wi = 0; wi < wCount; wi++) {
      const wp = walls[wi];
      const th = wallTargetHeight(wp);
      wTargetH[wi] = th;
      let mnX = Infinity, mxX = -Infinity, mnZ = Infinity, mxZ = -Infinity;
      let anyEx = false;
      for (let i = 0; i < wp.xs.length; i++) {
        if (wp.yTops[i] - wp.yBots[i] <= th) continue;
        anyEx = true;
        const wx = wp.xs[i], wz = wp.zs[i];
        if (wx < mnX) mnX = wx;
        if (wx > mxX) mxX = wx;
        if (wz < mnZ) mnZ = wz;
        if (wz > mxZ) mxZ = wz;
      }
      if (anyEx) {
        wHasExcess[wi] = 1;
        wMinX[wi] = mnX - 22.0;
        wMaxX[wi] = mxX + 22.0;
        wMinZ[wi] = mnZ - 22.0;
        wMaxZ[wi] = mxZ + 22.0;
      }
    }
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
      for (let wi = 0; wi < wCount; wi++) {
        if (!wHasExcess[wi]) continue;
        if (
          j.centerX < wMinX[wi] || j.centerX > wMaxX[wi] ||
          j.centerZ < wMinZ[wi] || j.centerZ > wMaxZ[wi]
        ) {
          continue;
        }
        const wp = walls[wi];
        const targetMaxWallH = wTargetH[wi];
        for (let i = 0; i < wp.xs.length; i++) {
          const h = wp.yTops[i] - wp.yBots[i];
          if (h <= targetMaxWallH) continue;
          const dx = wp.xs[i] - j.centerX;
          const dz = wp.zs[i] - j.centerZ;
          if (dx * dx + dz * dz <= 484.0) {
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
      smoothTransitions,
      linearWaterMask
    );
  }

  return walls;
}

/** Maximum vertical gap (m) between road/sidewalk and raw ground that receives 100% upward terrain molding on open gentle ground. */
export const SMART_FILL_SMALL_GAP_M = 1.8;
/** Vertical gap (m) above which upward terrain molding tapers completely to 0 on open ground (leaves large drops, ravines, and embankments untouched). */
export const SMART_FILL_LARGE_GAP_M = 3.2;
/** Maximum vertical gap (m) receiving 100% fill when the ground forms a narrow local DEM depression/trough below both road and nearby outer terrain. */
export const SMART_FILL_TROUGH_SMALL_GAP_M = 3.4;
/** Vertical gap (m) above which even local trough molding tapers completely to 0. */
export const SMART_FILL_TROUGH_MAX_GAP_M = 4.8;
/** Local raw terrain slope (m/m, ~23°) where upward molding begins tapering off to preserve natural hillsides. */
export const SMART_FILL_STEEP_SLOPE_START = 0.42;
/** Local raw terrain slope (m/m, ~36°) above which upward molding is disabled completely. */
export const SMART_FILL_STEEP_SLOPE_FULL = 0.72;
/** Macro (~16 m radius) slope (m/m, ~17°) where local trough molding begins tapering off on hillsides. */
export const SMART_FILL_TROUGH_SLOPE_START = 0.30;
/** Macro (~16 m radius) slope (m/m, ~27°) above which even local troughs are left alone to protect steep Andean hillsides. */
export const SMART_FILL_TROUGH_SLOPE_FULL = 0.50;
/** Minimum outer terrain rise (m) relative to raw curb ground required to classify a dip as a local trough. */
export const SMART_FILL_TROUGH_MIN_RECOVERY_M = 0.65;
/** Maximum remaining drop (m) from road surface to recovered outer terrain for a dip to count as a local trough. */
export const SMART_FILL_TROUGH_MAX_RESIDUAL_M = 1.8;
/** Minimum smart-fill weight [0..1] required to suppress a non-road, non-water fill retaining wall so terrain molds flush instead. */
export const SMART_FILL_SUPPRESS_WALL_THRESHOLD = 0.70;

export interface SmartRoadFillContext {
  /** Wider-baseline slope (m/m, ~16 m radius) distinguishing real Andean hillsides from steep walls of narrow DEM dips. */
  macroSlope?: number;
  /** True when surrounding outer terrain (8–16 m away) rises back up toward/above the road without plunging far below. */
  isLocalTrough?: boolean;
  /** Height (m) of outer terrain recovery relative to local raw ground (>= 0). */
  troughRecoveryM?: number;
  /** Remaining vertical drop (m) from the road to the recovered outer ground. */
  outerResidualDropM?: number;
}

function sampleRawGridBilinearClamped(
  heightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  x: number,
  z: number
): number {
  const half = tileSizeM * 0.5;
  const maxIdx = srcN - 1;
  const invSpacing = 1 / spacingM;
  let fx = (x + half) * invSpacing;
  let fz = (z + half) * invSpacing;
  if (fx < 0) fx = 0;
  else if (fx > maxIdx) fx = maxIdx;
  if (fz < 0) fz = 0;
  else if (fz > maxIdx) fz = maxIdx;
  const x0 = fx | 0;
  const z0 = fz | 0;
  const x1 = x0 < maxIdx ? x0 + 1 : x0;
  const z1 = z0 < maxIdx ? z0 + 1 : z0;
  const tx = fx - x0;
  const tz = fz - z0;
  const r0 = z0 * srcN;
  const r1 = z1 * srcN;
  const h00 = heightsY[r0 + x0];
  const h10 = heightsY[r0 + x1];
  const h01 = heightsY[r1 + x0];
  const h11 = heightsY[r1 + x1];
  return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
}

function sampleLocalGridSlope(
  heightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  x: number,
  z: number
): number {
  const d = spacingM;
  const hx0 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x - d, z);
  const hx1 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + d, z);
  const hz0 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x, z - d);
  const hz1 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x, z + d);
  const sx = (hx1 - hx0) / (2 * d);
  const sz = (hz1 - hz0) / (2 * d);
  return Math.sqrt(sx * sx + sz * sz);
}

/**
 * Samples raw terrain in a wider neighborhood and along the outward direction `(dirX, dirZ)`
 * to distinguish narrow urban DEM troughs/curb dips from natural hillsides and open valley drops.
 */
export function classifyDirectionalFillContext(
  heightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  surfaceY: number,
  rawY: number
): SmartRoadFillContext {
  const gap = surfaceY - rawY;
  const dirLen = Math.hypot(dirX, dirZ);
  const ux = dirLen > 1e-4 ? dirX / dirLen : 0;
  const uz = dirLen > 1e-4 ? dirZ / dirLen : 0;
  const macroR = Math.max(12.0, spacingM * 4);
  const mx0 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x - macroR, z);
  const mx1 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + macroR, z);
  const mz0 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x, z - macroR);
  const mz1 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x, z + macroR);
  const macroSlope = Math.hypot((mx1 - mx0) / (2 * macroR), (mz1 - mz0) / (2 * macroR));
  if (!(gap > 0) || dirLen <= 1e-4) {
    return { macroSlope, isLocalTrough: false, troughRecoveryM: 0, outerResidualDropM: Math.max(0, gap) };
  }
  const out8 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + ux * 8, z + uz * 8);
  const out12 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + ux * 12, z + uz * 12);
  const out16 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + ux * 16, z + uz * 16);
  const out24 = sampleRawGridBilinearClamped(heightsY, srcN, tileSizeM, spacingM, x + ux * 24, z + uz * 24);
  const bestOuterY = Math.max(out8, out12, out16);
  const troughRecoveryM = Math.max(0, bestOuterY - rawY);
  const outerResidualDropM = surfaceY - bestOuterY;
  const farPlunging = out24 < rawY - 2.0;
  const minRec = Math.max(SMART_FILL_TROUGH_MIN_RECOVERY_M, gap * 0.45);
  const isLocalTrough =
    !farPlunging &&
    troughRecoveryM >= minRec &&
    outerResidualDropM <= SMART_FILL_TROUGH_MAX_RESIDUAL_M;
  return { macroSlope, isLocalTrough, troughRecoveryM, outerResidualDropM };
}

/**
 * Computes how strongly [0..1] terrain should be molded UP to meet a raised road or sidewalk edge.
 * - Small gaps (<= 1.8 m) on gentle/moderate urban ground return 1.0 (flush fit with curb).
 * - Narrow local DEM troughs/dips (where nearby outer terrain rises back up to match the road)
 *   allow smooth molding up to 4.8 m using the wider macro slope so noisy 4 m cell dips get fixed.
 * - Large open drops (>= 3.2 m), steep hillsides, plunging valley edges, and water-protected
 *   river/bank cells always return 0.
 */
export function computeSmartRoadFillWeight(
  gapM: number,
  localRawSlope: number,
  isWaterProtected: boolean,
  context?: SmartRoadFillContext
): number {
  if (isWaterProtected) return 0;
  if (!(gapM > 0)) return 0;
  const hasContext = context !== undefined;
  const macroSlope = context?.macroSlope ?? localRawSlope;
  if (context?.isLocalTrough) {
    if (gapM >= SMART_FILL_TROUGH_MAX_GAP_M) return 0;
    if (macroSlope >= SMART_FILL_TROUGH_SLOPE_FULL) return 0;
    const gapWeight =
      gapM <= SMART_FILL_TROUGH_SMALL_GAP_M
        ? 1
        : 1 - smoothstep01((gapM - SMART_FILL_TROUGH_SMALL_GAP_M) / (SMART_FILL_TROUGH_MAX_GAP_M - SMART_FILL_TROUGH_SMALL_GAP_M));
    const slopeWeight =
      macroSlope <= SMART_FILL_TROUGH_SLOPE_START
        ? 1
        : 1 - smoothstep01((macroSlope - SMART_FILL_TROUGH_SLOPE_START) / (SMART_FILL_TROUGH_SLOPE_FULL - SMART_FILL_TROUGH_SLOPE_START));
    return gapWeight * slopeWeight;
  }
  if (gapM >= SMART_FILL_LARGE_GAP_M) return 0;
  // With neighborhood context, suppress noisy 1-cell spikes on flat streets while keeping steep macro hillsides untouched.
  const effSlope = hasContext ? Math.max(macroSlope, localRawSlope * 0.4) : localRawSlope;
  if (effSlope >= SMART_FILL_STEEP_SLOPE_FULL) return 0;
  const gapWeight =
    gapM <= SMART_FILL_SMALL_GAP_M
      ? 1
      : 1 - smoothstep01((gapM - SMART_FILL_SMALL_GAP_M) / (SMART_FILL_LARGE_GAP_M - SMART_FILL_SMALL_GAP_M));
  const slopeWeight =
    effSlope <= SMART_FILL_STEEP_SLOPE_START
      ? 1
      : 1 - smoothstep01((effSlope - SMART_FILL_STEEP_SLOPE_START) / (SMART_FILL_STEEP_SLOPE_FULL - SMART_FILL_STEEP_SLOPE_START));
  return gapWeight * slopeWeight;
}

/**
 * Grades interior terrain grid vertices underneath every non-bridge conformed road profile
 * AND junction polygon, stitched directly to retaining wall polylines and water protection:
 * - Pedestrian paths (roadClass 5): gentle ±1.0 m max grading, NEVER hard cuts or walls.
 * - Retaining walls define grading:
 *   - Cut wall: 1-cell (4 m) strip behind wall stitched EXACTLY to wall top Y, blending out at 1:1.5.
 *   - Fill wall: outside foot exposed at terrain/foot height (never pulled up to road).
 * - Water protection: inside water polygons exact raw Y; within 15 m never lowered below water floor.
 * - Smart small-gap molding: raises ground smoothly up to meet small (< 1.8 m, tapered to 3.2 m)
 *   gaps on gentle/moderate ground while never molding rivers, large drops, or steep hillsides.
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
  borderRiverCap?: Float32Array | null,
  lockBorderToExtraMaxY = false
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
            const nLen = Math.sqrt(nx * nx + nz * nz) || 1;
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
  // Cut side (targetY < rawY) uses blendW/blendWY/maxFalloff; upward fill uses fillW/fillWY/maxFillFalloff
  // so smart gap/slope/water gating only affects raising terrain to meet small curb gaps.
  const blendW = new Float32Array(totalVerts);
  const blendWY = new Float32Array(totalVerts);
  const maxFalloff = new Float32Array(totalVerts);
  const fillW = new Float32Array(totalVerts);
  const fillWY = new Float32Array(totalVerts);
  const fillDirX = new Float32Array(totalVerts);
  const fillDirZ = new Float32Array(totalVerts);
  const maxFillFalloff = new Float32Array(totalVerts);
  const pedDeltaAcc = new Float32Array(totalVerts);
  const pedDeltaW = new Float32Array(totalVerts);

  const clearance = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.14 : ROAD_TERRAIN_CLEARANCE_M + 0.05;
  const tightClearance = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.22 : ROAD_TERRAIN_CLEARANCE_M + 0.12;
  const dilationM = spacingM * Math.SQRT2;
  const maxGradeDelta = MAX_TERRAIN_GRADE_DELTA_M;
  const baseBlendW = isMidRing ? ROAD_SHOULDER_BLEND_M + 6.0 : ROAD_SHOULDER_BLEND_M + 2.0;
  const maxCutShoulderM = 12.0;
  const maxFillShoulderM = 16.0;
  const maxShoulderM = Math.max(maxCutShoulderM, maxFillShoulderM);

  const accumulateShoulder = (
    idx: number,
    excess: number,
    targetY: number,
    dhAbs: number,
    outDirX = 0,
    outDirZ = 0
  ) => {
    const isCut = targetY < srcHeightsY[idx];
    if (isCut) {
      if (dhAbs > maxGradeDelta) return;
      const slopeRun = dhAbs * RETAINING_WALL_CUT_RUN_PER_M;
      const effBlend = Math.min(maxCutShoulderM, Math.max(baseBlendW, slopeRun));
      if (excess >= effBlend) return;
      const f = smoothstep01(1 - excess / effBlend);
      const w = 1 / (excess * excess + 1.0);
      blendW[idx] += w;
      blendWY[idx] += w * targetY;
      if (f > maxFalloff[idx]) maxFalloff[idx] = f;
    } else {
      // Allow candidate gaps up to SMART_FILL_TROUGH_MAX_GAP_M; per-vertex classification strictly
      // restricts gaps >= SMART_FILL_LARGE_GAP_M to confirmed local urban troughs/depressions.
      if (dhAbs <= 0 || dhAbs >= SMART_FILL_TROUGH_MAX_GAP_M) return;
      const effBlend = Math.min(maxFillShoulderM, Math.max(6.5, dhAbs * 3.0));
      if (excess >= effBlend) return;
      const f = smoothstep01(1 - excess / effBlend);
      const w = 1 / (excess * excess + 1.0);
      fillW[idx] += w;
      fillWY[idx] += w * targetY;
      const dLen = Math.hypot(outDirX, outDirZ);
      if (dLen > 1e-4) {
        fillDirX[idx] += (outDirX / dLen) * w;
        fillDirZ[idx] += (outDirZ / dLen) * w;
      }
      if (f > maxFillFalloff[idx]) maxFillFalloff[idx] = f;
    }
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
      const dly = ly1 - ly0;
      const dry = ry1 - ry0;
      const dpx = p1x - p0x;
      const dpz = p1z - p0z;
      const samePerp = Math.abs(dpx) < 1e-6 && Math.abs(dpz) < 1e-6;
      const invP0Len = samePerp ? 1 / (Math.sqrt(p0x * p0x + p0z * p0z) || 1) : 1;

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const gzAz = gz - az;
        const gzAzVz = gzAz * vz;
        const rowOff = rz * srcN;
        for (let cx = c0; cx <= c1; cx++) {
          const gx = -halfTile + cx * spacingM;
          const gxAx = gx - ax;
          const rawT = (gxAx * vx + gzAzVz) * invLenSq;
          const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
          const dx = gxAx - vx * t;
          const dz = gzAz - vz * t;
          const dSq = dx * dx + dz * dz;
          if (dSq >= influenceRSq) continue;

          const idx = rowOff + cx;
          const dist = Math.sqrt(dSq);
          let lat: number;
          if (samePerp) {
            lat = (dx * p0x + dz * p0z) * invP0Len;
          } else {
            const ipx = p0x + dpx * t;
            const ipz = p0z + dpz * t;
            const ipLen = Math.sqrt(ipx * ipx + ipz * ipz) || 1;
            lat = (dx * ipx + dz * ipz) / ipLen;
          }
          const rawFLat = 0.5 + 0.5 * lat * invHalfW;
          const fLat = rawFLat < 0 ? 0 : rawFLat > 1 ? 1 : rawFLat;
          const lY = ly0 + dly * t;
          const rY = ry0 + dry * t;
          const targetY = rY + (lY - rY) * fLat - clearance;

          if (isPed) {
            if (actualGroundRoadMask && dist <= fpHalfW && (!linearWaterMask || !linearWaterMask[idx])) {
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
            if (rawT >= -1e-4 && rawT <= 1.0001) {
              actualGroundRoadMask[idx] = 1;
            }
          }
          if (dist <= fpHalfW) {
            if (targetY < srcHeightsY[idx]) {
              inDilated[idx] = 1;
              if (targetY < minDilatedY[idx]) minDilatedY[idx] = targetY;
            } else {
              const sideSign = lat >= 0 ? 1 : -1;
              const opx = samePerp ? p0x * sideSign : (p0x + dpx * t) * sideSign;
              const opz = samePerp ? p0z * sideSign : (p0z + dpz * t) * sideSign;
              accumulateShoulder(idx, 0, targetY, targetY - srcHeightsY[idx], opx, opz);
            }
          } else if (targetY >= srcHeightsY[idx]) {
            // Measure upward fill from the real curb/sidewalk edge (fpHalfW) so the ground
            // rises right up to meet the sidewalk instead of leaving a dark gap.
            accumulateShoulder(idx, dist - fpHalfW, targetY, targetY - srcHeightsY[idx], dx, dz);
          } else if (dist > dilatedHalfW) {
            const excess = dist - dilatedHalfW;
            accumulateShoulder(idx, excess, targetY, srcHeightsY[idx] - targetY);
          }
        }
      }

      if (isPed) continue;

      // Collect exact terrain-triangle border caps where a vehicular road touches a tile edge
      // (interior triangles are clamped with exact clipped-polygon lowering after smart fill below).
      const tMinX = (ax < bx ? ax : bx) - tightPad;
      const tMaxX = (ax > bx ? ax : bx) + tightPad;
      const tMinZ = (az < bz ? az : bz) - tightPad;
      const tMaxZ = (az > bz ? az : bz) + tightPad;
      const tc0 = Math.max(0, Math.floor((tMinX + halfTile) * invSpacing));
      const tc1 = Math.min(srcN - 2, Math.floor((tMaxX + halfTile) * invSpacing));
      const tr0 = Math.max(0, Math.floor((tMinZ + halfTile) * invSpacing));
      const tr1 = Math.min(srcN - 2, Math.floor((tMaxZ + halfTile) * invSpacing));
      const fastSkipCellSq = (tightPad + spacingM * 1.42) * (tightPad + spacingM * 1.42);

      const markBorderVert = (rr: number, cc: number) => {
        if (lockBorderToExtraMaxY) return;
        if (rr > 0 && rr < srcN - 1 && cc > 0 && cc < srcN - 1) return;
        const gx = -halfTile + cc * spacingM;
        const gz = -halfTile + rr * spacingM;
        const idx = rr * srcN + cc;
        const rawT = ((gx - ax) * vx + (gz - az) * vz) * invLenSq;
        const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
        const dxx = gx - (ax + vx * t);
        const dzz = gz - (az + vz * t);
        let lat: number;
        if (samePerp) {
          lat = (dxx * p0x + dzz * p0z) * invP0Len;
        } else {
          const ipx = p0x + dpx * t;
          const ipz = p0z + dpz * t;
          const ipLen = Math.sqrt(ipx * ipx + ipz * ipz) || 1;
          lat = (dxx * ipx + dzz * ipz) / ipLen;
        }
        const rawFLat = 0.5 + 0.5 * lat * invHalfW;
        const fLat = rawFLat < 0 ? 0 : rawFLat > 1 ? 1 : rawFLat;
        const lY = ly0 + dly * t;
        const rY = ry0 + dry * t;
        const tY = rY + (lY - rY) * fLat - tightClearance;
        if (tY < borderSurfaceMaxY[idx]) borderSurfaceMaxY[idx] = tY;
      };

      if (!lockBorderToExtraMaxY) {
        for (let rCell = tr0; rCell <= tr1; rCell++) {
          const onRowB = rCell === 0 || rCell === srcN - 2;
          const zA = -halfTile + rCell * spacingM;
          const zB = zA + spacingM;
          for (let cCell = tc0; cCell <= tc1; cCell++) {
            if (!onRowB && cCell !== 0 && cCell !== srcN - 2) continue;
            const xA = -halfTile + cCell * spacingM;
            const xB = xA + spacingM;
            if (segDistSq2D(xA + spacingM * 0.5, zA + spacingM * 0.5, ax, az, bx, bz, vx, vz, invLenSq) > fastSkipCellSq) {
              continue;
            }
            if (triTouchesCapsule(xA, zA, xA, zB, xB, zA, ax, az, bx, bz, vx, vz, invLenSq, tightPadSq)) {
              markBorderVert(rCell, cCell);
              markBorderVert(rCell + 1, cCell);
              markBorderVert(rCell, cCell + 1);
            }
            if (triTouchesCapsule(xB, zA, xA, zB, xB, zB, ax, az, bx, bz, vx, vz, invLenSq, tightPadSq)) {
              markBorderVert(rCell, cCell + 1);
              markBorderVert(rCell + 1, cCell);
              markBorderVert(rCell + 1, cCell + 1);
            }
          }
        }
      }
    }
  }

  // Junction polygons (sloped least-squares planes)
  if (junctions && junctions.length > 0) {
    const sdMaxDist = SIDEWALK_WIDTH_M + dilationM + maxShoulderM;
    let sdGridBuf = new Float32Array(256);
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
      const needSd = gW * gH;
      if (needSd > sdGridBuf.length) {
        let nextLen = sdGridBuf.length * 2;
        while (nextLen < needSd) nextLen *= 2;
        sdGridBuf = new Float32Array(nextLen);
      }
      const sdGrid = sdGridBuf;
      sdGrid.fill(sdMaxDist + 10, 0, needSd);

      const maxSd = dilatedPad + maxShoulderM;
      const maxSdSq = maxSd * maxSd;
      const jMinX = j.minX;
      const jMaxX = j.maxX;
      const jMinZ = j.minZ;
      const jMaxZ = j.maxZ;
      const farFill = sdMaxDist + 10;

      for (let rz = r0; rz <= r1; rz++) {
        const gz = -halfTile + rz * spacingM;
        const rowOff = rz * srcN;
        const gRow = (rz - r0) * gW;
        const dzBox = gz < jMinZ ? jMinZ - gz : gz > jMaxZ ? gz - jMaxZ : 0;
        const dzBoxSq = dzBox * dzBox;
        for (let cx = c0; cx <= c1; cx++) {
          const gx = -halfTile + cx * spacingM;
          const dxBox = gx < jMinX ? jMinX - gx : gx > jMaxX ? gx - jMaxX : 0;
          if (dxBox * dxBox + dzBoxSq > maxSdSq) {
            sdGrid[gRow + (cx - c0)] = farFill;
            continue;
          }
          const sd = pointToPolygonSignedDistXZ(
            gx,
            gz,
            j.polyX,
            j.polyZ,
            maxSdSq,
            jMinX,
            jMaxX,
            jMinZ,
            jMaxZ
          );
          sdGrid[gRow + (cx - c0)] = sd > maxSd ? farFill : sd;
          if (rz === 0 || rz === srcN - 1 || cx === 0 || cx === srcN - 1) {
            if (!lockBorderToExtraMaxY && sd <= tightPad) {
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
          if (sd <= fpPad) {
            if (targetY < srcHeightsY[idx]) {
              inDilated[idx] = 1;
              if (targetY < minDilatedY[idx]) minDilatedY[idx] = targetY;
            } else {
              accumulateShoulder(idx, 0, targetY, targetY - srcHeightsY[idx], gx - j.centerX, gz - j.centerZ);
            }
          } else if (targetY >= srcHeightsY[idx]) {
            accumulateShoulder(idx, sd - fpPad, targetY, targetY - srcHeightsY[idx], gx - j.centerX, gz - j.centerZ);
          } else if (sd > dilatedPad) {
            const excess = sd - dilatedPad;
            accumulateShoulder(idx, excess, targetY, srcHeightsY[idx] - targetY);
          }
        }
      }

      if (!lockBorderToExtraMaxY) {
        const jc0 = Math.max(c0, Math.floor((j.minX - tightPad + halfTile) * invSpacing));
        const jc1 = Math.min(c1 - 1, Math.floor((j.maxX + tightPad + halfTile) * invSpacing));
        const jr0 = Math.max(r0, Math.floor((j.minZ - tightPad + halfTile) * invSpacing));
        const jr1 = Math.min(r1 - 1, Math.floor((j.maxZ + tightPad + halfTile) * invSpacing));
        const markJuncBorderVert = (rr: number, cc: number) => {
          if (rr > 0 && rr < srcN - 1 && cc > 0 && cc < srcN - 1) return;
          const gx = -halfTile + cc * spacingM;
          const gz = -halfTile + rr * spacingM;
          const tY = evalJunctionSurfaceY(j, gx, gz) - tightClearance;
          const idx = rr * srcN + cc;
          if (tY < borderSurfaceMaxY[idx]) borderSurfaceMaxY[idx] = tY;
        };
        const cellTouchPad = tightPad + spacingM * 0.5;
        for (let rCell = jr0; rCell <= jr1; rCell++) {
          const onRowB = rCell === 0 || rCell === srcN - 2;
          const gr0 = (rCell - r0) * gW;
          const gr1 = (rCell + 1 - r0) * gW;
          for (let cCell = jc0; cCell <= jc1; cCell++) {
            if (!onRowB && cCell !== 0 && cCell !== srcN - 2) continue;
            const gc0 = cCell - c0;
            const gc1 = gc0 + 1;
            const sd0 = sdGrid[gr0 + gc0];
            const sd1 = sdGrid[gr1 + gc0];
            const sd2 = sdGrid[gr0 + gc1];
            const sd3 = sdGrid[gr1 + gc1];
            if (sd0 > cellTouchPad && sd1 > cellTouchPad && sd2 > cellTouchPad && sd3 > cellTouchPad) continue;
            if (sd0 <= tightPad || sd1 <= tightPad || sd2 <= tightPad) {
              markJuncBorderVert(rCell, cCell);
              markJuncBorderVert(rCell + 1, cCell);
              markJuncBorderVert(rCell, cCell + 1);
            }
            if (sd2 <= tightPad || sd1 <= tightPad || sd3 <= tightPad) {
              markJuncBorderVert(rCell, cCell + 1);
              markJuncBorderVert(rCell + 1, cCell);
              markJuncBorderVert(rCell + 1, cCell + 1);
            }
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

      let isLinearWaterBank = false;
      if (linearWaterMask != null) {
        for (let dr = -1; dr <= 1 && !isLinearWaterBank; dr++) {
          const rr = rz + dr;
          if (rr < 0 || rr >= srcN) continue;
          const rOff = rr * srcN;
          for (let dc = -1; dc <= 1; dc++) {
            const cc = cx + dc;
            if (cc < 0 || cc >= srcN) continue;
            if (linearWaterMask[rOff + cc] === 1) {
              isLinearWaterBank = true;
              break;
            }
          }
        }
      }
      const isWaterProtected =
        (waterFloor != null && waterFloor[idx] > -Infinity) || isLinearWaterBank;
      const sx = (srcHeightsY[idx + 1] - srcHeightsY[idx - 1]) / (2 * spacingM);
      const sz = (srcHeightsY[idx + srcN] - srcHeightsY[idx - srcN]) / (2 * spacingM);
      const localRawSlope = Math.sqrt(sx * sx + sz * sz);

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
          // Smart upward fill: raise smoothly for small urban gaps; leave large drops, steep hillsides, and rivers alone.
          const gap = reqY - rawY;
          const fw = computeSmartRoadFillWeight(gap, localRawSlope, isWaterProtected);
          graded[idx] = rawY + gap * fw;
        } else {
          // Cut: lower strictly to reqY so zero terrain triangles ever poke through road
          graded[idx] = reqY;
          roadPinned[idx] = 1;
        }
      } else if (pinnedByFillFoot[idx]) {
        // Keep terrain at the foot of a fill retaining wall at/below raw height
        graded[idx] = rawY;
      } else {
        let nextY = rawY;
        if (fillW[idx] > 1e-6) {
          const avgFillY = fillWY[idx] / fillW[idx];
          const gap = avgFillY - rawY;
          if (gap > 0) {
            const gx = -halfTile + cx * spacingM;
            const gz = -halfTile + rz * spacingM;
            const fillCtx = classifyDirectionalFillContext(
              srcHeightsY,
              srcN,
              tileSizeM,
              spacingM,
              gx,
              gz,
              fillDirX[idx],
              fillDirZ[idx],
              avgFillY,
              rawY
            );
            const fw = computeSmartRoadFillWeight(gap, localRawSlope, isWaterProtected, fillCtx);
            const fillDelta = gap * maxFillFalloff[idx] * fw;
            if (rawY + fillDelta > nextY) nextY = rawY + fillDelta;
          }
        }
        if (nextY === rawY && blendW[idx] > 1e-6) {
          const avgCutY = blendWY[idx] / blendW[idx];
          const cutDelta = Math.max(-maxGradeDelta, Math.min(0, avgCutY - rawY)) * maxFalloff[idx];
          nextY = rawY + cutDelta;
        } else if (nextY === rawY && pedDeltaW[idx] > 1e-6) {
          const pedD = clamp(pedDeltaAcc[idx] / pedDeltaW[idx], -MAX_PED_GRADE_DELTA_M, MAX_PED_GRADE_DELTA_M);
          nextY = rawY + pedD;
        }
        graded[idx] = nextY;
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

  // Exact triangle-vs-triangle clipped clearance pass:
  // Lowers interior terrain vertices ONLY where an overlapping road, sidewalk, or junction triangle
  // actually has terrY(p) > surfY(p) - tightClearance, proportional to barycentric weights.
  // Eliminates artificial 1.5-2.5 m trenches under sloped roads while guaranteeing zero poke-through!
  const clipPolyEdge = (
    poly: Array<{ x: number; z: number }>,
    ax: number, az: number, bx: number, bz: number, sign: number
  ): Array<{ x: number; z: number }> => {
    const n = poly.length;
    if (n === 0) return poly;
    const ex = bx - ax;
    const ez = bz - az;
    const out: Array<{ x: number; z: number }> = [];
    let prev = poly[n - 1];
    let prevD = ((prev.x - ax) * ez - (prev.z - az) * ex) * sign;
    const eps = -1e-6;
    for (let i = 0; i < n; i++) {
      const cur = poly[i];
      const curD = ((cur.x - ax) * ez - (cur.z - az) * ex) * sign;
      const prevIn = prevD >= eps;
      const curIn = curD >= eps;
      if (curIn) {
        if (!prevIn) {
          const denom = prevD - curD;
          if (Math.abs(denom) > 1e-12) {
            const t = prevD / denom;
            out.push({ x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t });
          }
        }
        out.push(cur);
      } else if (prevIn) {
        const denom = prevD - curD;
        if (Math.abs(denom) > 1e-12) {
          const t = prevD / denom;
          out.push({ x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t });
        }
      }
      prev = cur;
      prevD = curD;
    }
    return out;
  };

  const preClipHeights = new Float32Array(graded);
  const clampMaxY = new Float32Array(graded);
  const clipClearanceM = isMidRing ? ROAD_TERRAIN_CLEARANCE_M + 0.22 : ROAD_TERRAIN_CLEARANCE_M + 0.08;
  const epsBary = 1e-4;
  const applyExactSurfTriCap = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number
  ) => {
    const surfDet = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(surfDet) < 2e-6) return;
    const invSurfDet = 1 / surfDet;
    const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
    const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
    if (maxX < -halfTile || minX > halfTile || maxZ < -halfTile || minZ > halfTile) return;
    const c0 = Math.max(0, Math.min(maxIdx, Math.floor((minX + halfTile) * invSpacing)));
    const c1 = Math.min(maxIdx, Math.floor((maxX + halfTile) * invSpacing));
    const r0 = Math.max(0, Math.min(maxIdx, Math.floor((minZ + halfTile) * invSpacing)));
    const r1 = Math.min(maxIdx, Math.floor((maxZ + halfTile) * invSpacing));
    const surfTri = [
      { x: ax, z: az },
      { x: bx, z: bz },
      { x: cx, z: cz },
    ];
    const checkCellTri = (
      i0: number, i1: number, i2: number,
      x0: number, z0: number,
      x1: number, z1: number,
      x2: number, z2: number
    ) => {
      const triCross = (x1 - x0) * (z2 - z0) - (z1 - z0) * (x2 - x0);
      if (Math.abs(triCross) < 1e-8) return;
      const sign = triCross > 0 ? -1 : 1;
      let poly = clipPolyEdge(surfTri, x0, z0, x1, z1, sign);
      if (poly.length < 3) return;
      poly = clipPolyEdge(poly, x1, z1, x2, z2, sign);
      if (poly.length < 3) return;
      poly = clipPolyEdge(poly, x2, z2, x0, z0, sign);
      if (poly.length < 3) return;
      const y0 = preClipHeights[i0];
      const y1 = preClipHeights[i1];
      const y2 = preClipHeights[i2];
      const invTriDen = 1 / ((z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2));
      const rA = (i0 / srcN) | 0, cA = i0 - rA * srcN;
      const rB = (i1 / srcN) | 0, cB = i1 - rB * srcN;
      const rC = (i2 / srcN) | 0, cC = i2 - rC * srcN;
      const int0 = rA > 0 && rA < srcN - 1 && cA > 0 && cA < srcN - 1 && !(waterInside && waterInside[i0]);
      const int1 = rB > 0 && rB < srcN - 1 && cB > 0 && cB < srcN - 1 && !(waterInside && waterInside[i1]);
      const int2 = rC > 0 && rC < srcN - 1 && cC > 0 && cC < srcN - 1 && !(waterInside && waterInside[i2]);
      for (let k = 0; k < poly.length; k++) {
        const px = poly[k].x;
        const pz = poly[k].z;
        const w0 = ((z1 - z2) * (px - x2) + (x2 - x1) * (pz - z2)) * invTriDen;
        const w1 = ((z2 - z0) * (px - x2) + (x0 - x2) * (pz - z2)) * invTriDen;
        const w2 = 1 - w0 - w1;
        const terrY = w0 * y0 + w1 * y1 + w2 * y2;
        const sa = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) * invSurfDet;
        const sb = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) * invSurfDet;
        const sc = 1 - sa - sb;
        const surfY = sa * ay + sb * by + sc * cy;
        const targetY = surfY - clipClearanceM;
        const deficit = terrY - targetY;
        if (deficit <= 0) continue;
        let cap = 0;
        if (int0 && w0 > epsBary && y0 > targetY) cap += w0 * (y0 - targetY);
        if (int1 && w1 > epsBary && y1 > targetY) cap += w1 * (y1 - targetY);
        if (int2 && w2 > epsBary && y2 > targetY) cap += w2 * (y2 - targetY);
        if (cap <= 1e-9) continue;
        const alpha = Math.min(1, deficit / cap);
        if (int0 && w0 > epsBary && y0 > targetY) {
          const ny = y0 - alpha * (y0 - targetY);
          if (ny < clampMaxY[i0]) { clampMaxY[i0] = ny; roadPinned[i0] = 1; inTight[i0] = 1; }
        }
        if (int1 && w1 > epsBary && y1 > targetY) {
          const ny = y1 - alpha * (y1 - targetY);
          if (ny < clampMaxY[i1]) { clampMaxY[i1] = ny; roadPinned[i1] = 1; inTight[i1] = 1; }
        }
        if (int2 && w2 > epsBary && y2 > targetY) {
          const ny = y2 - alpha * (y2 - targetY);
          if (ny < clampMaxY[i2]) { clampMaxY[i2] = ny; roadPinned[i2] = 1; inTight[i2] = 1; }
        }
      }
    };
    for (let r = r0; r <= r1; r++) {
      const zA = -halfTile + r * spacingM;
      const zB = zA + spacingM;
      const rowA = r * srcN;
      const rowB = rowA + srcN;
      for (let c = c0; c <= c1; c++) {
        const xA = -halfTile + c * spacingM;
        const xB = xA + spacingM;
        const iA = rowA + c;
        const iB = iA + 1;
        const iD = rowB + c;
        const iE = iD + 1;
        checkCellTri(iA, iD, iB, xA, zA, xA, zB, xB, zA);
        checkCellTri(iB, iD, iE, xB, zA, xA, zB, xB, zB);
      }
    }
  };

  for (let p = 0; p < profiles.length; p++) {
    if (skipProfiles && skipProfiles.has(p)) continue;
    const prof = profiles[p];
    if (prof.isBridge || prof.road.roadClass > MAX_VEHICULAR_ROAD_CLASS) continue;
    const swPad = prof.road.roadClass >= 1 && prof.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
    for (let k = 0; k < prof.count - 1; k++) {
      const lOffX0 = prof.lOffX ? prof.lOffX[k] : prof.perpX[k] * prof.halfW;
      const lOffZ0 = prof.lOffZ ? prof.lOffZ[k] : prof.perpZ[k] * prof.halfW;
      const rOffX0 = prof.rOffX ? prof.rOffX[k] : -prof.perpX[k] * prof.halfW;
      const rOffZ0 = prof.rOffZ ? prof.rOffZ[k] : -prof.perpZ[k] * prof.halfW;
      const lOffX1 = prof.lOffX ? prof.lOffX[k + 1] : prof.perpX[k + 1] * prof.halfW;
      const lOffZ1 = prof.lOffZ ? prof.lOffZ[k + 1] : prof.perpZ[k + 1] * prof.halfW;
      const rOffX1 = prof.rOffX ? prof.rOffX[k + 1] : -prof.perpX[k + 1] * prof.halfW;
      const rOffZ1 = prof.rOffZ ? prof.rOffZ[k + 1] : -prof.perpZ[k + 1] * prof.halfW;
      const l0x = prof.xs[k] + lOffX0 + prof.perpX[k] * swPad;
      const l0z = prof.zs[k] + lOffZ0 + prof.perpZ[k] * swPad;
      const r0x = prof.xs[k] + rOffX0 - prof.perpX[k] * swPad;
      const r0z = prof.zs[k] + rOffZ0 - prof.perpZ[k] * swPad;
      const l1x = prof.xs[k + 1] + lOffX1 + prof.perpX[k + 1] * swPad;
      const l1z = prof.zs[k + 1] + lOffZ1 + prof.perpZ[k + 1] * swPad;
      const r1x = prof.xs[k + 1] + rOffX1 - prof.perpX[k + 1] * swPad;
      const r1z = prof.zs[k + 1] + rOffZ1 - prof.perpZ[k + 1] * swPad;
      const ly0 = prof.leftYs[k];
      const ry0 = prof.rightYs[k];
      const ly1 = prof.leftYs[k + 1];
      const ry1 = prof.rightYs[k + 1];
      applyExactSurfTriCap(l0x, ly0, l0z, l1x, ly1, l1z, r1x, ry1, r1z);
      applyExactSurfTriCap(l0x, ly0, l0z, r1x, ry1, r1z, r0x, ry0, r0z);
    }
  }
  if (junctions && junctions.length > 0) {
    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (j.isBridgeDeck) continue;
      const pX = j.polyX;
      const pZ = j.polyZ;
      const tris = j.triIndices;
      for (let t = 0; t + 2 < tris.length; t += 3) {
        const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
        const ax = pX[i0], az = pZ[i0];
        const bx = pX[i1], bz = pZ[i1];
        const cx = pX[i2], cz = pZ[i2];
        applyExactSurfTriCap(
          ax, evalJunctionSurfaceY(j, ax, az), az,
          bx, evalJunctionSurfaceY(j, bx, bz), bz,
          cx, evalJunctionSurfaceY(j, cx, cz), cz
        );
      }
    }
  }
  for (let i = 0; i < totalVerts; i++) {
    if (clampMaxY[i] < graded[i]) {
      const minAllowed = waterFloor && waterFloor[i] > -Infinity ? waterFloor[i] : -Infinity;
      graded[i] = clampMaxY[i] < minAllowed ? minAllowed : clampMaxY[i];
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

  // First 3 passes smooth 1:1.5 deltas; pass 3 seeds an exact active-vertex frontier
  // so subsequent hard-jump passes only touch vertices adjacent to real >4m jumps.
  let activeQueue: number[] | null = null;
  let queuedFlag: Uint8Array | null = null;
  for (let pass = 0; pass < 40; pass++) {
    const hardOnly = pass >= 3;
    let maxChg = 0;
    const rev = (pass & 1) === 1;
    if (hardOnly && activeQueue !== null) {
      if (activeQueue.length === 0) break;
      const nextQueue: number[] = [];
      const flags = queuedFlag!;
      for (let qi = 0; qi < activeQueue.length; qi++) {
        const i = activeQueue[qi];
        flags[i] = 0;
      }
      const enqueueNeighbors = (idx: number, rr: number, cc: number) => {
        if (!flags[idx]) { flags[idx] = 1; nextQueue.push(idx); }
        if (cc > 0 && !flags[idx - 1]) { flags[idx - 1] = 1; nextQueue.push(idx - 1); }
        if (cc + 1 < srcN && !flags[idx + 1]) { flags[idx + 1] = 1; nextQueue.push(idx + 1); }
        if (rr > 0 && !flags[idx - srcN]) { flags[idx - srcN] = 1; nextQueue.push(idx - srcN); }
        if (rr + 1 < srcN && !flags[idx + srcN]) { flags[idx + srcN] = 1; nextQueue.push(idx + srcN); }
      };
      const start = rev ? activeQueue.length - 1 : 0;
      const end = rev ? -1 : activeQueue.length;
      const step = rev ? -1 : 1;
      for (let qi = start; qi !== end; qi += step) {
        const i = activeQueue[qi];
        const r = (i / srcN) | 0;
        const c = i - r * srcN;
        if (c + 1 < srcN) {
          const j = i + 1;
          const gI = graded[i];
          const gJ = graded[j];
          if ((gI > gJ ? gI - gJ : gJ - gI) > 4.0) {
            const ch = relaxEdge(i, r, c, j, r, c + 1, true);
            if (ch > 0) {
              if (ch > maxChg) maxChg = ch;
              enqueueNeighbors(i, r, c);
              enqueueNeighbors(j, r, c + 1);
            }
          }
        }
        if (r + 1 < srcN) {
          const j = i + srcN;
          const gI = graded[i];
          const gJ = graded[j];
          if ((gI > gJ ? gI - gJ : gJ - gI) > 4.0) {
            const ch = relaxEdge(i, r, c, j, r + 1, c, true);
            if (ch > 0) {
              if (ch > maxChg) maxChg = ch;
              enqueueNeighbors(i, r, c);
              enqueueNeighbors(j, r + 1, c);
            }
          }
        }
      }
      activeQueue = nextQueue;
      if (maxChg < 0.005) break;
      continue;
    }

    const collectFrontier = pass === 3;
    const nextQueue: number[] | null = collectFrontier ? [] : null;
    const flags: Uint8Array | null = collectFrontier ? new Uint8Array(totalVerts) : null;
    const enqueueFrontier = (idx: number, rr: number, cc: number) => {
      if (!flags || !nextQueue) return;
      if (!flags[idx]) { flags[idx] = 1; nextQueue.push(idx); }
      if (cc > 0 && !flags[idx - 1]) { flags[idx - 1] = 1; nextQueue.push(idx - 1); }
      if (cc + 1 < srcN && !flags[idx + 1]) { flags[idx + 1] = 1; nextQueue.push(idx + 1); }
      if (rr > 0 && !flags[idx - srcN]) { flags[idx - srcN] = 1; nextQueue.push(idx - srcN); }
      if (rr + 1 < srcN && !flags[idx + srcN]) { flags[idx + srcN] = 1; nextQueue.push(idx + srcN); }
    };

    if (!rev) {
      for (let r = 0; r < srcN; r++) {
        const rowOff = r * srcN;
        for (let c = 0; c < srcN; c++) {
          const i = rowOff + c;
          const gI = graded[i];
          if (c + 1 < srcN) {
            const j = i + 1;
            const gJ = graded[j];
            const grDiff = gI > gJ ? gI - gJ : gJ - gI;
            if (hardOnly) {
              if (grDiff > 4.0) {
                const ch = relaxEdge(i, r, c, j, r, c + 1, true);
                if (ch > 0) {
                  if (ch > maxChg) maxChg = ch;
                  if (collectFrontier) { enqueueFrontier(i, r, c); enqueueFrontier(j, r, c + 1); }
                }
              }
            } else {
              const dd = Math.abs((gI - srcHeightsY[i]) - (gJ - srcHeightsY[j]));
              if (grDiff > 4.0 || dd > maxStepDelta) {
                const ch = relaxEdge(i, r, c, j, r, c + 1, false);
                if (ch > maxChg) maxChg = ch;
              }
            }
          }
          if (r + 1 < srcN) {
            const j = i + srcN;
            const gI2 = graded[i];
            const gJ = graded[j];
            const grDiff = gI2 > gJ ? gI2 - gJ : gJ - gI2;
            if (hardOnly) {
              if (grDiff > 4.0) {
                const ch = relaxEdge(i, r, c, j, r + 1, c, true);
                if (ch > 0) {
                  if (ch > maxChg) maxChg = ch;
                  if (collectFrontier) { enqueueFrontier(i, r, c); enqueueFrontier(j, r + 1, c); }
                }
              }
            } else {
              const dd = Math.abs((gI2 - srcHeightsY[i]) - (gJ - srcHeightsY[j]));
              if (grDiff > 4.0 || dd > maxStepDelta) {
                const ch = relaxEdge(i, r, c, j, r + 1, c, false);
                if (ch > maxChg) maxChg = ch;
              }
            }
          }
        }
      }
    } else {
      for (let r = srcN - 1; r >= 0; r--) {
        const rowOff = r * srcN;
        for (let c = srcN - 1; c >= 0; c--) {
          const i = rowOff + c;
          const gI = graded[i];
          if (c > 0) {
            const j = i - 1;
            const gJ = graded[j];
            const grDiff = gI > gJ ? gI - gJ : gJ - gI;
            if (hardOnly) {
              if (grDiff > 4.0) {
                const ch = relaxEdge(i, r, c, j, r, c - 1, true);
                if (ch > 0) {
                  if (ch > maxChg) maxChg = ch;
                  if (collectFrontier) { enqueueFrontier(i, r, c); enqueueFrontier(j, r, c - 1); }
                }
              }
            } else {
              const dd = Math.abs((gI - srcHeightsY[i]) - (gJ - srcHeightsY[j]));
              if (grDiff > 4.0 || dd > maxStepDelta) {
                const ch = relaxEdge(i, r, c, j, r, c - 1, false);
                if (ch > maxChg) maxChg = ch;
              }
            }
          }
          if (r > 0) {
            const j = i - srcN;
            const gI2 = graded[i];
            const gJ = graded[j];
            const grDiff = gI2 > gJ ? gI2 - gJ : gJ - gI2;
            if (hardOnly) {
              if (grDiff > 4.0) {
                const ch = relaxEdge(i, r, c, j, r - 1, c, true);
                if (ch > 0) {
                  if (ch > maxChg) maxChg = ch;
                  if (collectFrontier) { enqueueFrontier(i, r, c); enqueueFrontier(j, r - 1, c); }
                }
              }
            } else {
              const dd = Math.abs((gI2 - srcHeightsY[i]) - (gJ - srcHeightsY[j]));
              if (grDiff > 4.0 || dd > maxStepDelta) {
                const ch = relaxEdge(i, r, c, j, r - 1, c, false);
                if (ch > maxChg) maxChg = ch;
              }
            }
          }
        }
      }
    }
    if (collectFrontier) {
      activeQueue = nextQueue;
      queuedFlag = flags;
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
