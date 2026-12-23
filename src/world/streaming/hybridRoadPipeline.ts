import type { RawNonIndexedGeometryData } from './aburraGeometry';
import {
  getOrBuildGlobalRoadElevation,
  sampleGlobalRoadElevationY,
  sampleGlobalSmoothBorderY,
  type GlobalRoadElevationField,
} from './globalRoadElevation';
import {
  buildSkylinesRoadNetworkBundle,
  type SkylinesRoadNetworkBundle,
} from './skylinesRoadNetwork';
import type { DecodedGraphBin, DecodedHeightGrid, RenderRoad, TileData } from './types';

/**
 * Staged 'hibrido' road pipeline (Round 1).
 *
 * Stages are cleanly decoupled so Rounds 2 and 3 can plug in classic modules
 * (full slopes/retaining walls, classic bridgeSolver, building clipping, footpaths)
 * without touching the shared global road elevation contract:
 *
 *   Stage 1 (globalRoadElevation.ts): Single global road elevation field on DecodedGraphBin.
 *   Stage 2 (simplifyHybridRenderRoads): Fixed deterministic OSM road cleanup rules.
 *   Stage 3 (buildHybridRoadSurface): Skylines graph, profiles, junctions, curbs, sidewalks
 *                                     evaluated strictly from Stage 1's global heights.
 *   Stage 4 (lowerTerrainUnderHybridSurface): Simple downward-only terrain clearing under
 *                                             roadways/junctions/sidewalks with smooth ramp.
 */

export const HYBRID_SPUR_MAX_LEN_M = 6.0;
export const HYBRID_ZIGZAG_MAX_DEV_M = 0.45;
export const HYBRID_ZIGZAG_MAX_TURN_DEG = 18.0;
export const HYBRID_TERRAIN_CLEARANCE_M = 0.14;
export const HYBRID_TERRAIN_SIDEWALK_CLEARANCE_M = 0.12;
export const HYBRID_TERRAIN_TRANSITION_SLOPE = 0.667; // 1:1.5 simple transition slope
export const HYBRID_TERRAIN_TRANSITION_PASSES = 10;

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

  const out: RenderRoad[] = [];
  let spursRemoved = 0;
  let zigzagVerticesRemoved = 0;

  for (let i = 0; i < renderRoads.length; i++) {
    const r = renderRoads[i];
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    if (n < 2) continue;

    // Never touch tunnels, bridges, or footpaths in simplification
    if (r.tunnel || r.bridge || r.roadClass > 4) {
      out.push(r);
      continue;
    }

    const layer = r.layer || 0;
    const ax = pts[0];
    const az = pts[1];
    const bx = pts[(n - 1) * 2];
    const bz = pts[(n - 1) * 2 + 1];
    const aBorder = Math.abs(ax) >= borderGuardDm || Math.abs(az) >= borderGuardDm;
    const bBorder = Math.abs(bx) >= borderGuardDm || Math.abs(bz) >= borderGuardDm;
    const aDeg = getEpDeg(layer, ax, az);
    const bDeg = getEpDeg(layer, bx, bz);

    // Rule S1: Drop tiny dangling spurs (< 6 m) strictly inside tile
    if (!aBorder && !bBorder && (aDeg === 1 || bDeg === 1) && polylineLengthM(pts) < HYBRID_SPUR_MAX_LEN_M) {
      spursRemoved++;
      continue;
    }

    // Rule S2: Remove small zigzag interior vertices (never touch endpoints or border vertices)
    if (n <= 2) {
      out.push(r);
      continue;
    }

    const keepIdx: number[] = [0];
    for (let k = 1; k < n - 1; k++) {
      const prev = keepIdx[keepIdx.length - 1];
      const kx = pts[k * 2];
      const kz = pts[k * 2 + 1];
      if (Math.abs(kx) >= borderGuardDm || Math.abs(kz) >= borderGuardDm) {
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
 * Stage 4 (Round 1): Simple downward-only terrain clearing under rendered
 * ground-level roadways, intersections, and sidewalks so terrain stops piercing
 * the road surface (I2).
 *
 * Uses exact triangle-cell coverage with a modest clearance margin so bilinear
 * interpolation between surrounding terrain vertices stays strictly beneath the
 * road plane, followed by a gentle 1:1.5 outward ramp back to original terrain.
 *
 * NOTE: Full slopes/berms, retaining walls, and building cuts connect here in Rounds 2–3.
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

      // Compute triangle plane Y(x, z) for tight sloping-road clearing
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const pnx = uy * vz - uz * vy;
      const pny = uz * vx - ux * vz;
      const pnz = ux * vy - uy * vx;
      const validPlane = Math.abs(pny) > 0.25;

      // Expand to all 4 corners of every grid cell touching the triangle bbox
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

  // Simple downward-only outward transition ramp (1:1.5) so unpinned neighbors drop smoothly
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
        // Relax only downward relative to adjacent lowered vertices (never lift road floors!)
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

export interface HybridRoadStageOutput {
  sky: SkylinesRoadNetworkBundle;
  gradedHeightsY: Float32Array;
  elevationField: GlobalRoadElevationField | null;
  simplification: HybridSimplificationStats;
}

/**
 * Executes Stages 1–4 of the 'hibrido' road pipeline for a tile.
 *
 * When `globalGraph` is available, ALL road heights come strictly from the single
 * cached GlobalRoadElevationField queried in world coordinates (wx, wz).
 * Neighbor tiles therefore read identical elevations at every border point.
 */
export function buildHybridRoadStages(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  heightSpacingM: number,
  fallbackSampleSmoothedH: (lx: number, lz: number, roadClass?: number) => number,
  sampleRawTerrainY: (lx: number, lz: number) => number,
  globalGraph?: DecodedGraphBin | null,
  includeDetails = true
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
    }
  );

  // Stage 4: Simple downward-only terrain clearing under road/junction/sidewalk footprints
  const gradedHeightsY = lowerTerrainUnderHybridSurface(
    grid.heightsY,
    grid.samplesPerSide,
    tileSizeM,
    heightSpacingM,
    sky
  );

  return { sky, gradedHeightsY, elevationField, simplification };
}
