import type {
  ConformedRoadProfile,
  NeighborTileData,
  RawNonIndexedGeometryData,
  RetainingWallPolyline,
  RetainingWallSegment,
  TaludObstacleIndex,
  WaterProtectionData,
} from './aburraGeometry';
import type { TileWaterProfiles } from './waterProfile';
import {
  solveBridgeGroupsInWorld,
  type BridgeGroupInfo,
  type BridgeImpossibleEntry,
  type BridgeWorldContext,
  type SolvedBridgeGroup,
} from './bridgeSolver';
import {
  buildGlobalBridgeElevationOverlay,
  getHybridBridgeGroupCache,
  getOrBuildGlobalRoadElevation,
  sampleGlobalRoadElevationY,
  sampleGlobalSmoothBorderY,
  type GlobalBridgeElevationOverlay,
  type GlobalRoadElevationField,
} from './globalRoadElevation';
import type { ComputedJunction, ProfileEndpointBinding } from './roadJunctions';
import {
  buildSkylinesRoadNetworkBundle,
  type SkylinesRoadNetworkBundle,
} from './skylinesRoadNetwork';
import type {
  DecodedGraphBin,
  DecodedHeightGrid,
  RenderRoad,
  TileData,
} from './types';

/**
 * Staged 'hibrido' road pipeline (Round 2).
 *
 * Stages are cleanly decoupled while sharing a single world-space elevation contract:
 *
 *   Stage 1  (globalRoadElevation.ts): Single global road elevation field on DecodedGraphBin.
 *   Stage 1b (bridgeSolver.ts):        Classic world-space bridge solver fed strictly from
 *                                      Stage 1's global field (isolated cache).
 *   Stage 2  (simplifyHybridRenderRoads): Fixed deterministic OSM road cleanup rules.
 *   Stage 3  (buildSkylinesRoadNetworkBundle): Skylines graph, profiles, junctions, curbs,
 *                                      sidewalks with bridge overlay & parallel-edge trimming.
 *   Stage 4  (classic terrain & walls): Water protection, talud obstacle index, retaining
 *                                      wall extraction/clipping, cut/fill terrain grading obeying
 *                                      the hybrid road surface, and retaining wall mesh generation.
 */

export const HYBRID_SPUR_MAX_LEN_M = 6.0;
export const HYBRID_ZIGZAG_MAX_DEV_M = 0.45;
export const HYBRID_ZIGZAG_MAX_TURN_DEG = 18.0;
export const HYBRID_TERRAIN_CLEARANCE_M = 0.14;
export const HYBRID_TERRAIN_SIDEWALK_CLEARANCE_M = 0.12;
export const HYBRID_TERRAIN_TRANSITION_SLOPE = 0.667; // 1:1.5 simple transition slope
export const HYBRID_TERRAIN_TRANSITION_PASSES = 10;

const HYBRID_ROAD_UNIFIED_Y_OFFSET_M = 0.15;
const HYBRID_ROAD_TERRAIN_CLEARANCE_M = 0.03;
const HYBRID_ROAD_MID_EXTRA_LIFT_M = 0.22;
const HYBRID_MAX_VEHICULAR_ROAD_CLASS = 4;

function hybridSidewalkWidthForClass(roadClass: number): number {
  if (roadClass === 0) return 1.6;
  if (roadClass === 1 || roadClass === 2) return 2.0;
  if (roadClass === 3) return 1.8;
  return 0.0;
}

export interface HybridSimplificationStats {
  inputRoads: number;
  outputRoads: number;
  spursRemoved: number;
  zigzagVerticesRemoved: number;
}

const ZIGZAG_COS_MIN = Math.cos((HYBRID_ZIGZAG_MAX_TURN_DEG * Math.PI) / 180);

function pointToLineDistM(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return Math.hypot(px - ax, pz - az);
  return Math.abs((px - ax) * dz - (pz - az) * dx) / len;
}

function polylineLengthM(ptsDm: ReadonlyArray<number>): number {
  const n = ptsDm.length >> 1;
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += Math.hypot(
      (ptsDm[i * 2] - ptsDm[(i - 1) * 2]) * 0.1,
      (ptsDm[i * 2 + 1] - ptsDm[(i - 1) * 2 + 1]) * 0.1
    );
  }
  return total;
}

function quantEpKey(xDm: number, zDm: number): string {
  // 0.5 m tolerance bucket matching graph snapping
  return `${Math.round(xDm / 5)}:${Math.round(zDm / 5)}`;
}

/**
 * Stage 2: Deterministic fixed simplification rules preserving Medellín's street layout.
 *
 * Rules:
 *  - S1: Remove very short dangling dead-end vehicular spurs (< 6 m, non-bridge,
 *        non-tunnel, one endpoint degree-1 strictly inside the tile interior).
 *  - S2: Smooth tiny zigzag interior vertices (lateral deviation < 0.45 m and turn
 *        angle < 18 deg), never moving endpoints or tile-border crossings.
 *  - (S3 & S4 — merging close at-grade junction nodes and harmonizing tight parallel
 *     dual carriageways — run inside globalRoadElevation & buildSkylinesRoadNetworkBundle.)
 */
export function simplifyHybridRenderRoads(
  renderRoads: ReadonlyArray<RenderRoad>,
  tileSizeM: number
): { roads: RenderRoad[]; stats: HybridSimplificationStats } {
  const halfDm = tileSizeM * 5; // half tile in decimeters
  const borderGuardDm = halfDm - 10; // 1.0 m inside tile edge

  // Endpoint degree map across same-layer vehicular ways (to detect true dangling spurs)
  const epDeg = new Map<string, number>();
  const bumpEp = (layer: number, xDm: number, zDm: number) => {
    const k = `${layer}:${quantEpKey(xDm, zDm)}`;
    epDeg.set(k, (epDeg.get(k) ?? 0) + 1);
  };
  const getEpDeg = (layer: number, xDm: number, zDm: number): number =>
    epDeg.get(`${layer}:${quantEpKey(xDm, zDm)}`) ?? 0;

  for (let i = 0; i < renderRoads.length; i++) {
    const r = renderRoads[i];
    if (r.tunnel || r.roadClass > 4) continue;
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    if (n < 2) continue;
    const layer = r.bridge ? Math.max(1, r.layer || 1) : r.layer || 0;
    bumpEp(layer, pts[0], pts[1]);
    bumpEp(layer, pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
  }

  // Pass 1 (Rule S1): Drop tiny dangling spurs (< 6 m) strictly inside tile
  const surviving: RenderRoad[] = [];
  let spursRemoved = 0;
  for (let i = 0; i < renderRoads.length; i++) {
    const r = renderRoads[i];
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    if (n < 2) continue;
    if (!r.tunnel && !r.bridge && r.roadClass <= 4) {
      const layer = r.layer || 0;
      const ax = pts[0];
      const az = pts[1];
      const bx = pts[(n - 1) * 2];
      const bz = pts[(n - 1) * 2 + 1];
      const aBorder = Math.abs(ax) >= borderGuardDm || Math.abs(az) >= borderGuardDm;
      const bBorder = Math.abs(bx) >= borderGuardDm || Math.abs(bz) >= borderGuardDm;
      const aDeg = getEpDeg(layer, ax, az);
      const bDeg = getEpDeg(layer, bx, bz);
      if (!aBorder && !bBorder && (aDeg === 1 || bDeg === 1) && polylineLengthM(pts) < HYBRID_SPUR_MAX_LEN_M) {
        spursRemoved++;
        continue;
      }
    }
    surviving.push(r);
  }

  // Build shared vertex-use map across surviving roads so Rule S2 NEVER deletes
  // any real T-junction, 4-way crossing, or split-way join vertex.
  const sharedVertexUse = new Map<string, number>();
  for (let i = 0; i < surviving.length; i++) {
    const r = surviving[i];
    if (r.tunnel) continue;
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    const layer = r.bridge ? Math.max(1, r.layer || 1) : r.layer || 0;
    const seenInPoly = new Set<string>();
    for (let k = 0; k < n; k++) {
      const vk = `${layer}:${quantEpKey(pts[k * 2], pts[k * 2 + 1])}`;
      if (seenInPoly.has(vk)) continue;
      seenInPoly.add(vk);
      sharedVertexUse.set(vk, (sharedVertexUse.get(vk) ?? 0) + 1);
    }
  }

  // Pass 2 (Rule S2): Remove small zigzag interior vertices (never touch endpoints, borders, or shared junctions)
  const out: RenderRoad[] = [];
  let zigzagVerticesRemoved = 0;

  for (let i = 0; i < surviving.length; i++) {
    const r = surviving[i];
    const pts = r.ptsDm;
    const n = pts.length >> 1;

    // Never touch tunnels, bridges, or footpaths in simplification
    if (r.tunnel || r.bridge || r.roadClass > 4 || n <= 2) {
      out.push(r);
      continue;
    }

    const layer = r.layer || 0;
    const keepIdx: number[] = [0];
    for (let k = 1; k < n - 1; k++) {
      const prev = keepIdx[keepIdx.length - 1];
      const kx = pts[k * 2];
      const kz = pts[k * 2 + 1];
      if (
        Math.abs(kx) >= borderGuardDm ||
        Math.abs(kz) >= borderGuardDm ||
        (sharedVertexUse.get(`${layer}:${quantEpKey(kx, kz)}`) ?? 0) >= 2
      ) {
        keepIdx.push(k);
        continue;
      }
      const px = pts[prev * 2] * 0.1;
      const pz = pts[prev * 2 + 1] * 0.1;
      const cx = kx * 0.1;
      const cz = kz * 0.1;
      const nx = pts[(k + 1) * 2] * 0.1;
      const nz = pts[(k + 1) * 2 + 1] * 0.1;

      const d0x = cx - px;
      const d0z = cz - pz;
      const d1x = nx - cx;
      const d1z = nz - cz;
      const l0 = Math.hypot(d0x, d0z);
      const l1 = Math.hypot(d1x, d1z);
      if (l0 < 0.1 || l1 < 0.1) {
        zigzagVerticesRemoved++;
        continue;
      }
      const cosTurn = (d0x * d1x + d0z * d1z) / (l0 * l1);
      const latDev = pointToLineDistM(cx, cz, px, pz, nx, nz);
      if (cosTurn >= ZIGZAG_COS_MIN && latDev < HYBRID_ZIGZAG_MAX_DEV_M) {
        zigzagVerticesRemoved++;
        continue;
      }
      keepIdx.push(k);
    }
    keepIdx.push(n - 1);

    if (keepIdx.length === n) {
      out.push(r);
    } else {
      const newPts: number[] = new Array(keepIdx.length * 2);
      const hasY = Boolean(r.yDm && r.yDm.length === n);
      const newY: number[] | undefined = hasY ? new Array(keepIdx.length) : undefined;
      for (let j = 0; j < keepIdx.length; j++) {
        const src = keepIdx[j];
        newPts[j * 2] = pts[src * 2];
        newPts[j * 2 + 1] = pts[src * 2 + 1];
        if (newY && r.yDm) newY[j] = r.yDm[src];
      }
      out.push({
        ...r,
        ptsDm: newPts,
        ...(newY ? { yDm: newY } : {}),
      });
    }
  }

  return {
    roads: out,
    stats: {
      inputRoads: renderRoads.length,
      outputRoads: out.length,
      spursRemoved,
      zigzagVerticesRemoved,
    },
  };
}

/**
 * Stage 4 (legacy Round 1 fallback): Simple downward-only terrain clearing under rendered
 * ground-level roadways, intersections, and sidewalks. Retained for backward compatibility
 * with unit tests and callers that do not pass classic terrain callbacks.
 */
export function lowerTerrainUnderHybridSurface(
  srcHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  sky: Pick<SkylinesRoadNetworkBundle, 'roads' | 'intersections' | 'sidewalks'>
): Float32Array {
  if (srcN < 2 || (!sky.roads && !sky.intersections && !sky.sidewalks)) {
    return srcHeightsY;
  }

  const graded = new Float32Array(srcHeightsY);
  const pinned = new Uint8Array(srcHeightsY.length);
  const half = tileSizeM * 0.5;
  const invSpacing = 1 / Math.max(1e-4, spacingM);

  const stampLayer = (geo: RawNonIndexedGeometryData | null, clearanceM: number) => {
    if (!geo || geo.positions.length < 9) return;
    const pos = geo.positions;
    const norm = geo.normals;
    for (let i = 0; i < pos.length; i += 9) {
      // Ignore vertical curb risers (ny near 0)
      const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
      if (ny < 0.35) continue;

      const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
      const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
      const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];

      const minX = Math.min(ax, bx, cx);
      const maxX = Math.max(ax, bx, cx);
      const minZ = Math.min(az, bz, cz);
      const maxZ = Math.max(az, bz, cz);
      if (maxX < -half || minX > half || maxZ < -half || minZ > half) continue;

      const minTriY = Math.min(ay, by, cy);
      const maxTriY = Math.max(ay, by, cy);

      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const pnx = uy * vz - uz * vy;
      const pny = uz * vx - ux * vz;
      const pnz = ux * vy - uy * vx;
      const validPlane = Math.abs(pny) > 0.25;

      const c0 = Math.max(0, Math.floor((minX + half) * invSpacing));
      const c1 = Math.min(srcN - 1, Math.ceil((maxX + half) * invSpacing));
      const r0 = Math.max(0, Math.floor((minZ + half) * invSpacing));
      const r1 = Math.min(srcN - 1, Math.ceil((maxZ + half) * invSpacing));

      for (let r = r0; r <= r1; r++) {
        const gz = -half + r * spacingM;
        const rowOff = r * srcN;
        for (let c = c0; c <= c1; c++) {
          const gx = -half + c * spacingM;
          let targetY = minTriY - clearanceM;
          if (validPlane) {
            const planeY = ay - (pnx * (gx - ax) + pnz * (gz - az)) / pny;
            const clampedPlaneY = Math.max(minTriY - 0.5, Math.min(maxTriY + 0.5, planeY));
            targetY = Math.min(targetY, clampedPlaneY - clearanceM);
          }
          const idx = rowOff + c;
          if (targetY < graded[idx]) {
            graded[idx] = targetY;
            pinned[idx] = 1;
          }
        }
      }
    }
  };

  stampLayer(sky.roads, HYBRID_TERRAIN_CLEARANCE_M);
  stampLayer(sky.intersections, HYBRID_TERRAIN_CLEARANCE_M);
  stampLayer(sky.sidewalks, HYBRID_TERRAIN_SIDEWALK_CLEARANCE_M);

  const maxStep = spacingM * HYBRID_TERRAIN_TRANSITION_SLOPE;
  const maxDiagStep = maxStep * Math.SQRT2;
  let anyPinned = false;
  for (let i = 0; i < pinned.length; i++) {
    if (pinned[i]) {
      anyPinned = true;
      break;
    }
  }
  if (!anyPinned) return srcHeightsY;

  for (let pass = 0; pass < HYBRID_TERRAIN_TRANSITION_PASSES; pass++) {
    let changed = false;
    const forward = (pass & 1) === 0;
    const rStart = forward ? 0 : srcN - 1;
    const rEnd = forward ? srcN : -1;
    const rStep = forward ? 1 : -1;
    const cStart = forward ? 0 : srcN - 1;
    const cEnd = forward ? srcN : -1;
    const cStep = forward ? 1 : -1;

    for (let r = rStart; r !== rEnd; r += rStep) {
      const rowOff = r * srcN;
      for (let c = cStart; c !== cEnd; c += cStep) {
        const idx = rowOff + c;
        const cur = graded[idx];
        let best = cur;
        if (c > 0) {
          const lim = graded[idx - 1] + maxStep;
          if (lim < best) best = lim;
        }
        if (c + 1 < srcN) {
          const lim = graded[idx + 1] + maxStep;
          if (lim < best) best = lim;
        }
        if (r > 0) {
          const lim = graded[idx - srcN] + maxStep;
          if (lim < best) best = lim;
        }
        if (r + 1 < srcN) {
          const lim = graded[idx + srcN] + maxStep;
          if (lim < best) best = lim;
        }
        if (c > 0 && r > 0) {
          const lim = graded[idx - srcN - 1] + maxDiagStep;
          if (lim < best) best = lim;
        }
        if (c + 1 < srcN && r > 0) {
          const lim = graded[idx - srcN + 1] + maxDiagStep;
          if (lim < best) best = lim;
        }
        if (c > 0 && r + 1 < srcN) {
          const lim = graded[idx + srcN - 1] + maxDiagStep;
          if (lim < best) best = lim;
        }
        if (c + 1 < srcN && r + 1 < srcN) {
          const lim = graded[idx + srcN + 1] + maxDiagStep;
          if (lim < best) best = lim;
        }
        if (best < cur - 1e-4) {
          graded[idx] = best;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  return graded;
}

/**
 * Builds the shared border ceiling map so adjacent tiles grade their border vertices
 * below the exact same global hybrid road elevation field (plus underpass depressions).
 */
export function buildHybridExtraBorderSurfaceMaxY(
  selfTile: TileData,
  srcN: number,
  tileSizeM: number,
  spacingM: number,
  elevationField: GlobalRoadElevationField | null,
  fallbackSampleH: (lx: number, lz: number, roadClass?: number) => number,
  bridgeOverlay: GlobalBridgeElevationOverlay | null,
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
  const tightClearance = isMidRing
    ? HYBRID_ROAD_TERRAIN_CLEARANCE_M + 0.22
    : HYBRID_ROAD_TERRAIN_CLEARANCE_M + 0.14;
  const yOff = isMidRing
    ? HYBRID_ROAD_UNIFIED_Y_OFFSET_M + HYBRID_ROAD_MID_EXTRA_LIFT_M
    : HYBRID_ROAD_UNIFIED_Y_OFFSET_M;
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
      if (road.tunnel || road.bridge || road.roadClass > HYBRID_MAX_VEHICULAR_ROAD_CLASS) continue;
      const pts = road.ptsDm;
      const n = Math.floor(pts.length / 2);
      if (n < 2) continue;
      const halfW = Math.max(2.0, road.widthM * 0.5);
      const swW = hybridSidewalkWidthForClass(road.roadClass);
      const pad = halfW + swW + 0.75;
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

        const touchesWest = minX <= -halfTile && maxX >= -halfTile;
        const touchesEast = minX <= halfTile && maxX >= halfTile;
        const touchesNorth = minZ <= -halfTile && maxZ >= -halfTile;
        const touchesSouth = minZ <= halfTile && maxZ >= halfTile;
        if (!touchesWest && !touchesEast && !touchesNorth && !touchesSouth) continue;

        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        const invLenSq = lenSq > 1e-6 ? 1 / lenSq : 0;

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

          const wx = selfTile.centerX + gx;
          const wz = selfTile.centerZ + gz;
          let h = fallbackSampleH(gx, gz, road.roadClass);
          if (elevationField) {
            const gY = sampleGlobalRoadElevationY(elevationField, wx, wz, road.roadClass);
            const bY = sampleGlobalSmoothBorderY(elevationField, wx, wz);
            if (gY !== null && bY !== null) {
              h = Math.min(gY, bY);
            } else if (bY !== null) {
              h = bY;
            } else if (gY !== null) {
              h = gY;
            }
          }
          if (bridgeOverlay) {
            const drop = bridgeOverlay.sampleUnderpassDropM(wx, wz, road.osmId);
            if (drop > 0) h -= drop;
          }
          const surfY = h + yOff - tightClearance;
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

export interface HybridTerrainPipelineCallbacks {
  buildWaterProtectionData: (
    water: TileData['water'] | undefined,
    rawGrid: DecodedHeightGrid,
    tileSizeM: number,
    spacingM: number
  ) => WaterProtectionData | null;
  buildTaludObstacleIndex: (
    buildings: TileData['buildings'] | undefined,
    profiles: ReadonlyArray<ConformedRoadProfile>,
    tileSizeM: number
  ) => TaludObstacleIndex;
  extractRetainingWallPolylines: (
    profiles: ReadonlyArray<ConformedRoadProfile>,
    junctions: ReadonlyArray<ComputedJunction>,
    bindings: ReadonlyArray<ProfileEndpointBinding> | undefined,
    rawGrid: DecodedHeightGrid,
    tileSizeM: number,
    waterProtection?: WaterProtectionData | null,
    obstacleIndex?: TaludObstacleIndex | null
  ) => RetainingWallPolyline[];
  clipWallPolylinesAgainstSurfaces: (
    polylines: ReadonlyArray<RetainingWallPolyline>,
    profiles: ReadonlyArray<ConformedRoadProfile>,
    junctions: ReadonlyArray<ComputedJunction>,
    tileSizeM: number,
    dilationM?: number
  ) => {
    polylines: RetainingWallPolyline[];
    hitsSurface: (x: number, z: number, excludeOsmIds: ReadonlyArray<number>) => boolean;
  };
  gradeTerrainHeightsUnderRoads: (
    srcHeightsY: Float32Array,
    srcN: number,
    tileSizeM: number,
    spacingM: number,
    profiles: ReadonlyArray<ConformedRoadProfile>,
    isMidRing?: boolean,
    junctions?: ReadonlyArray<ComputedJunction>,
    wallPolylines?: ReadonlyArray<RetainingWallPolyline>,
    waterProtection?: WaterProtectionData | null,
    waterProfiles?: TileWaterProfiles | null,
    extraBorderSurfaceMaxY?: Float32Array | null
  ) => Float32Array;
  buildRetainingWallsMeshFromPolylines?: (
    polylines: ReadonlyArray<RetainingWallPolyline>,
    gradedGrid: DecodedHeightGrid,
    tileSizeM: number,
    surfaceCheckFn?: ((x: number, z: number, excludeOsmIds: ReadonlyArray<number>) => boolean) | null
  ) => { geometry: RawNonIndexedGeometryData | null; segments: RetainingWallSegment[] };
}

export interface HybridRoadStagesOptions {
  bridgeWorldContext?: BridgeWorldContext | null;
  waterProfiles?: TileWaterProfiles | null;
  terrainCallbacks?: HybridTerrainPipelineCallbacks | null;
  neighborTiles?: NeighborTileData;
  isMidRing?: boolean;
  includeRetainingWalls?: boolean;
}

export interface HybridRoadStageOutput {
  sky: SkylinesRoadNetworkBundle;
  gradedHeightsY: Float32Array;
  elevationField: GlobalRoadElevationField | null;
  simplification: HybridSimplificationStats;
  bridgeOverlay: GlobalBridgeElevationOverlay | null;
  bridgeGroups: BridgeGroupInfo[];
  bridgeGroupInfoByOsmId: Record<number, BridgeGroupInfo>;
  impossibleBridges: BridgeImpossibleEntry[];
  bridgeCount: number;
  unjustifiedHighBridgeCount: number;
  retainingWalls: RawNonIndexedGeometryData | null;
  retainingWallSegments: RetainingWallSegment[];
  retainingWallPolylines: RetainingWallPolyline[];
  waterProtection: WaterProtectionData | null;
}

/**
 * Non-mutating Stage 1b post-pass for 'hibrido' mode:
 * Ensures footway bridge decks (roadClass >= 5) maintain >= 5.75 m vertical clearance above
 * raised access ramps belonging to unrelated vehicular bridge groups (which often share
 * OSM layer = 1 and therefore bypass classic multi-layer fixed-point clearance passes).
 * Clones only affected groups so the shared world bridge cache stays immutable.
 */
function ensureFootwayBridgeClearanceOverAccessEdges(
  solvedGroups: Map<string, SolvedBridgeGroup>,
  bridgeWorldCtx: BridgeWorldContext,
  selfTile: TileData
): void {
  const MIN_CLEARANCE_M = 5.75;
  const MAX_DIST_M = 5.5;
  const MAX_FOOTWAY_LIFT_M = 7.5;

  // Map osmId -> roadClass across all loaded bridge-context tiles + selfTile
  const roadClassByOsmId = new Map<number, number>();
  const registerRoads = (t: TileData) => {
    const rr = t.renderRoads;
    for (let i = 0; i < rr.length; i++) {
      const r = rr[i];
      const prev = roadClassByOsmId.get(r.osmId);
      if (prev === undefined || r.roadClass < prev) {
        roadClassByOsmId.set(r.osmId, r.roadClass);
      }
    }
  };
  registerRoads(selfTile);
  bridgeWorldCtx.tiles.forEach((entry) => registerRoads(entry.tile));

  // Collect all vehicular access edges with their owning groupKey
  const vehAccess: Array<{
    groupKey: string;
    xs: Float64Array | Float32Array | number[];
    zs: Float64Array | Float32Array | number[];
    ys: Float64Array | Float32Array | number[];
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }> = [];

  solvedGroups.forEach((sg) => {
    for (let i = 0; i < sg.accessEdges.length; i++) {
      const ae = sg.accessEdges[i];
      const rc = roadClassByOsmId.get(ae.osmId);
      if (rc !== undefined && rc >= 5) continue;
      const xs = ae.xs;
      const zs = ae.zs;
      const n = xs.length;
      if (n < 2) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < n; k++) {
        if (xs[k] < minX) minX = xs[k];
        if (xs[k] > maxX) maxX = xs[k];
        if (zs[k] < minZ) minZ = zs[k];
        if (zs[k] > maxZ) maxZ = zs[k];
      }
      vehAccess.push({
        groupKey: sg.groupKey,
        xs,
        zs,
        ys: ae.ys,
        minX: minX - MAX_DIST_M,
        maxX: maxX + MAX_DIST_M,
        minZ: minZ - MAX_DIST_M,
        maxZ: maxZ + MAX_DIST_M,
      });
    }
  });
  if (vehAccess.length === 0) return;

  const updates: Array<[string, SolvedBridgeGroup]> = [];

  solvedGroups.forEach((sg) => {
    if (sg.info.osmIds.length === 0 || sg.bridgeEdges.length === 0) return;
    // Only adjust pure footway bridge groups (every osmId in group is roadClass >= 5)
    for (let i = 0; i < sg.info.osmIds.length; i++) {
      const rc = roadClassByOsmId.get(sg.info.osmIds[i]);
      if (rc === undefined || rc < 5) return;
    }

    let maxNeed = 0;
    for (let bi = 0; bi < sg.bridgeEdges.length; bi++) {
      const be = sg.bridgeEdges[bi];
      const bxs = be.xs;
      const bzs = be.zs;
      const bys = be.ys;
      for (let k = 0; k < bxs.length; k++) {
        const bx = bxs[k];
        const bz = bzs[k];
        const by = bys[k];
        for (let ai = 0; ai < vehAccess.length; ai++) {
          const va = vehAccess[ai];
          if (va.groupKey === sg.groupKey) continue;
          if (bx < va.minX || bx > va.maxX || bz < va.minZ || bz > va.maxZ) continue;
          const axs = va.xs;
          const azs = va.zs;
          const ays = va.ys;
          for (let j = 0; j < axs.length - 1; j++) {
            const ax = axs[j];
            const az = azs[j];
            const vx = axs[j + 1] - ax;
            const vz = azs[j + 1] - az;
            const l2 = vx * vx + vz * vz;
            let t = l2 > 1e-10 ? ((bx - ax) * vx + (bz - az) * vz) / l2 : 0;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const dist = Math.hypot(bx - (ax + vx * t), bz - (az + vz * t));
            if (dist <= MAX_DIST_M) {
              const accY = ays[j] * (1 - t) + ays[j + 1] * t;
              const need = accY + MIN_CLEARANCE_M - by;
              if (need > maxNeed) maxNeed = need;
            }
          }
        }
      }
    }

    if (maxNeed <= 0.05 || maxNeed > MAX_FOOTWAY_LIFT_M) return;

    // Clone bridgeEdges with uniform deck lift so abutments remain crisp
    const abutPts: Array<{ x: number; z: number }> = [];
    const newBridgeEdges = sg.bridgeEdges.map((be) => {
      const last = be.xs.length - 1;
      if (last >= 0) {
        abutPts.push({ x: be.xs[0], z: be.zs[0] });
        abutPts.push({ x: be.xs[last], z: be.zs[last] });
      }
      const newYs = be.ys.map((y) => y + maxNeed);
      return { ...be, ys: newYs };
    });

    // Clone accessEdges tapering lift linearly from abutment -> 0
    const isNearAbut = (x: number, z: number): boolean => {
      for (let i = 0; i < abutPts.length; i++) {
        if (Math.hypot(x - abutPts[i].x, z - abutPts[i].z) <= 0.75) return true;
      }
      return false;
    };
    const newAccessEdges = sg.accessEdges.map((ae) => {
      const n = ae.xs.length;
      if (n < 2) return ae;
      const a0 = isNearAbut(ae.xs[0], ae.zs[0]);
      const a1 = isNearAbut(ae.xs[n - 1], ae.zs[n - 1]);
      if (!a0 && !a1) return ae;
      const cum = new Float64Array(n);
      for (let k = 1; k < n; k++) {
        cum[k] = cum[k - 1] + Math.hypot(ae.xs[k] - ae.xs[k - 1], ae.zs[k] - ae.zs[k - 1]);
      }
      const total = cum[n - 1];
      if (total < 1e-4) return ae;
      const newYs = ae.ys.map((y, k) => {
        const u = cum[k] / total;
        let w = 0;
        if (a0 && a1) w = 1;
        else if (a0) w = 1 - u;
        else w = u;
        return y + maxNeed * w;
      });
      return { ...ae, ys: newYs };
    });

    updates.push([
      sg.groupKey,
      {
        ...sg,
        bridgeEdges: newBridgeEdges,
        accessEdges: newAccessEdges,
      },
    ]);
  });

  for (let i = 0; i < updates.length; i++) {
    solvedGroups.set(updates[i][0], updates[i][1]);
  }
}

/**
 * Executes Stages 1–4 of the 'hibrido' road pipeline for a tile.
 *
 * When `globalGraph` is available, ALL road heights come strictly from the single
 * cached GlobalRoadElevationField queried in world coordinates (wx, wz).
 * Neighbor tiles therefore read identical elevations at every border point.
 *
 * When `bridgeWorldContext` is supplied, classic world-space `solveBridgeGroupsInWorld`
 * solves every bridge group using the global elevation field and an isolated cache.
 *
 * When `terrainCallbacks` are supplied, classic water protection, talud obstacles,
 * retaining wall extraction/clipping, and cut/fill terrain grading run against the
 * hybrid road profiles & junctions.
 */
export function buildHybridRoadStages(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  fallbackSampleSmoothedH: (lx: number, lz: number, roadClass?: number) => number,
  sampleRawTerrainY: (lx: number, lz: number) => number,
  globalGraph?: DecodedGraphBin | null,
  includeDetails = true,
  options?: HybridRoadStagesOptions
): HybridRoadStageOutput {
  // Stage 1: Single global common height source (computed once per graph, cached)
  const elevationField =
    globalGraph && globalGraph.nodeCount > 0
      ? getOrBuildGlobalRoadElevation(globalGraph, grid.heightBase)
      : null;

  const sampleGlobalH = elevationField
    ? (lx: number, lz: number, roadClass?: number): number => {
        const y = sampleGlobalRoadElevationY(
          elevationField,
          tile.centerX + lx,
          tile.centerZ + lz,
          roadClass
        );
        return y !== null ? y : fallbackSampleSmoothedH(lx, lz, roadClass);
      }
    : fallbackSampleSmoothedH;

  // Stage 1b: Classic world-coord bridgeSolver fed strictly from global elevation field
  let bridgeOverlay: GlobalBridgeElevationOverlay | null = null;
  const bridgeGroups: BridgeGroupInfo[] = [];
  const bridgeGroupInfoByOsmId: Record<number, BridgeGroupInfo> = {};
  const impossibleBridges: BridgeImpossibleEntry[] = [];

  const bridgeWorldCtx = options?.bridgeWorldContext;
  if (bridgeWorldCtx && bridgeWorldCtx.tiles.size > 0) {
    const isolatedCache = getHybridBridgeGroupCache(elevationField);
    const solvedGroups = solveBridgeGroupsInWorld({
      ...bridgeWorldCtx,
      groupCache: isolatedCache,
    });
    if (solvedGroups.size > 0) {
      // Footway bridges (roadClass >= 5) and vehicular bridges often share layer = 1 in OSM,
      // so classic single-layer solveBridgeGroupsInWorld may not raise a footway bridge over
      // a nearby vehicular bridge's lifted access ramp (e.g. 22_46: 1150201086 over 576533578).
      ensureFootwayBridgeClearanceOverAccessEdges(solvedGroups, bridgeWorldCtx, tile);
      bridgeOverlay = buildGlobalBridgeElevationOverlay(solvedGroups);

      const halfTile = tileSizeM * 0.5;
      const tMinX = tile.centerX - halfTile;
      const tMaxX = tile.centerX + halfTile;
      const tMinZ = tile.centerZ - halfTile;
      const tMaxZ = tile.centerZ + halfTile;

      solvedGroups.forEach((sg) => {
        const touchesTile =
          sg.bboxMaxX >= tMinX &&
          sg.bboxMinX <= tMaxX &&
          sg.bboxMaxZ >= tMinZ &&
          sg.bboxMinZ <= tMaxZ;
        if (!touchesTile) return;
        bridgeGroups.push(sg.info);
        for (let i = 0; i < sg.info.osmIds.length; i++) {
          bridgeGroupInfoByOsmId[sg.info.osmIds[i]] = sg.info;
        }
        if (sg.info.impossible) {
          impossibleBridges.push({
            groupKey: sg.groupKey,
            osmIds: sg.info.osmIds,
            layer: sg.info.layer,
            cause: sg.info.impossibleCause ?? 'inviable',
            maxRampSlope: sg.info.maxRampSlopePct,
            minAchievedClearanceM: sg.info.minClearanceM ?? 0,
            requiredClearanceM: sg.info.relaxedClearance ? 4.5 : 5.5,
            centerX: (sg.bboxMinX + sg.bboxMaxX) * 0.5,
            centerZ: (sg.bboxMinZ + sg.bboxMaxZ) * 0.5,
            chainSides: sg.info.chainSides,
          });
        }
      });
      bridgeGroups.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));
      impossibleBridges.sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));
    }
  }

  // Stage 2: Fixed deterministic road simplification
  const { roads: simplifiedRoads, stats: simplification } = simplifyHybridRenderRoads(
    tile.renderRoads,
    tileSizeM
  );

  const sampleBorderY = elevationField
    ? (lx: number, lz: number): number => {
        const y = sampleGlobalSmoothBorderY(
          elevationField,
          tile.centerX + lx,
          tile.centerZ + lz
        );
        return y !== null ? y : sampleGlobalH(lx, lz);
      }
    : undefined;

  const terrainCallbacks = options?.terrainCallbacks ?? null;

  // Stage 3: Skylines graph + cross-section profiles + junction polygons + sidewalks
  const sky = buildSkylinesRoadNetworkBundle(
    simplifiedRoads,
    grid,
    tileSizeM,
    sampleGlobalH,
    sampleRawTerrainY,
    tile.trafficSignals,
    tile.crossings,
    includeDetails,
    {
      useGlobalBorderSafeHeights: Boolean(elevationField),
      sampleBorderY,
      hybridBridgeOverlay: bridgeOverlay,
      tileCenterX: tile.centerX,
      tileCenterZ: tile.centerZ,
      trimOverlappingCarriageways: true,
      exportProfiles: Boolean(terrainCallbacks),
    }
  );

  // Count bridge diagnostics matching classic criteria
  let bridgeCount = 0;
  let unjustifiedHighBridgeCount = 0;
  if (sky.profiles) {
    for (let i = 0; i < sky.profiles.length; i++) {
      const bp = sky.profiles[i];
      if (!bp.isBridge || bp.count < 2) continue;
      bridgeCount++;
      const info = bridgeOverlay?.bridgeGroupByOsmId.get(bp.road.osmId);
      if (info?.hasObstacle) continue;
      for (let k = 0; k < bp.count; k++) {
        const gy = sampleRawTerrainY(bp.xs[k], bp.zs[k]);
        if (bp.ys[k] - gy > 12.0) {
          unjustifiedHighBridgeCount++;
          break;
        }
      }
    }
  }

  // Stage 4: Classic terrain grading (taludes, retaining walls, water protection)
  let gradedHeightsY: Float32Array;
  let retainingWalls: RawNonIndexedGeometryData | null = null;
  let retainingWallSegments: RetainingWallSegment[] = [];
  let retainingWallPolylines: RetainingWallPolyline[] = [];
  let waterProtection: WaterProtectionData | null = null;

  if (terrainCallbacks && sky.profiles && sky.profiles.length > 0) {
    const isMidRing = Boolean(options?.isMidRing);
    const includeWalls = options?.includeRetainingWalls !== false;
    waterProtection = terrainCallbacks.buildWaterProtectionData(
      tile.water,
      grid,
      tileSizeM,
      heightSpacingM
    );
    // Classic gradeTerrainHeightsUnderRoads and extractRetainingWallPolylines use sidewalkPad = 0
    // for roadClass === 0, whereas Skylines emits 1.6 m sidewalks on class 0 highways. Pad class 0
    // profile half-widths here so walls never slice through sidewalks (I10) and terrain clears them (I2).
    const terrainProfiles: ConformedRoadProfile[] = sky.profiles.map((p) =>
      !p.isBridge && p.road.roadClass === 0
        ? { ...p, halfW: p.halfW + hybridSidewalkWidthForClass(0) }
        : p
    );
    const obstacleIndex = terrainCallbacks.buildTaludObstacleIndex(
      tile.buildings,
      terrainProfiles,
      tileSizeM
    );
    let wallPolylines = terrainCallbacks.extractRetainingWallPolylines(
      terrainProfiles,
      sky.junctions,
      sky.bindings,
      grid,
      tileSizeM,
      waterProtection,
      obstacleIndex
    );
    const wallClip = terrainCallbacks.clipWallPolylinesAgainstSurfaces(
      wallPolylines,
      terrainProfiles,
      sky.junctions,
      tileSizeM,
      0.5
    );
    wallPolylines = wallClip.polylines;

    const extraBorderSurfaceMaxY = buildHybridExtraBorderSurfaceMaxY(
      tile,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      elevationField,
      fallbackSampleSmoothedH,
      bridgeOverlay,
      isMidRing,
      options?.neighborTiles
    );

    gradedHeightsY = terrainCallbacks.gradeTerrainHeightsUnderRoads(
      grid.heightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      terrainProfiles,
      isMidRing,
      sky.junctions,
      wallPolylines,
      waterProtection,
      options?.waterProfiles ?? null,
      extraBorderSurfaceMaxY
    );

    retainingWallPolylines = wallPolylines;
    if (
      includeWalls &&
      terrainCallbacks.buildRetainingWallsMeshFromPolylines &&
      wallPolylines.length > 0
    ) {
      const gradedGrid: DecodedHeightGrid =
        gradedHeightsY === grid.heightsY ? grid : { ...grid, heightsY: gradedHeightsY };
      const builtWalls = terrainCallbacks.buildRetainingWallsMeshFromPolylines(
        wallPolylines,
        gradedGrid,
        tileSizeM,
        wallClip.hitsSurface
      );
      retainingWalls = builtWalls.geometry;
      retainingWallSegments = builtWalls.segments;
    }
  } else {
    gradedHeightsY = lowerTerrainUnderHybridSurface(
      grid.heightsY,
      grid.samplesPerSide,
      tileSizeM,
      heightSpacingM,
      sky
    );
  }

  return {
    sky,
    gradedHeightsY,
    elevationField,
    simplification,
    bridgeOverlay,
    bridgeGroups,
    bridgeGroupInfoByOsmId,
    impossibleBridges,
    bridgeCount,
    unjustifiedHighBridgeCount,
    retainingWalls,
    retainingWallSegments,
    retainingWallPolylines,
    waterProtection,
  };
}
