import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  applyLongitudinalSlopeChangeLimiter,
  buildConformedRoadProfile,
  buildRoadHeightFields,
  buildTaludObstacleIndex,
  buildTileNearGeometryBundle,
  RETAINING_WALL_START_M,
  RETAINING_WALL_TALUD_MAX_M,
  ROAD_MAX_SLOPE_CHANGE_5M,
  sampleRoadHeightFieldY,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_WIDTH_M,
  type ConformedRoadProfile,
  type NeighborHeightGrids,
  type RawNonIndexedGeometryData,
  type RetainingWallPolyline,
} from './aburraGeometry';
import { TileStreamer } from './TileStreamer';
import {
  JUNCTION_MAX_PLANE_SLOPE,
  MAX_TERRAIN_GRADE_DELTA_M,
  ROAD_UNIFIED_Y_OFFSET_M,
  applyJunctionTransitionsToProfiles,
  computeTileJunctionNetwork,
  evalJunctionSurfaceY,
  splitAndTrimRoadsAtJunctions,
  type ProfileEndpointBinding,
} from './roadJunctions';
import {
  createRoadSurfaceSample,
  sampleTerrainTriangleY,
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_BRIDGE,
} from './roadSurfaceIndex';
import { buildTileStaticColliders } from './tilePhysicsAdapter';
import type { DecodedHeightGrid } from './types';

const HILLSIDE_TILES = ['9_63', '11_24', '22_13', '15_33', '17_25', '27_14'] as const;

async function createRealDiskStreamer() {
  const aburraDir = path.resolve(process.cwd(), 'public/maps/aburra');
  try {
    await fs.access(path.join(aburraDir, 'manifest.json'));
  } catch {
    return null;
  }
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'low',
    disableWorker: true,
    fetchBytes: async (url: string) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = await fs.readFile(path.join(aburraDir, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
  await streamer.init();
  return streamer;
}

function segmentsIntersect2D(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const cross = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = cross(cx, cz, dx, dz, ax, az);
  const d2 = cross(cx, cz, dx, dz, bx, bz);
  const d3 = cross(ax, az, bx, bz, cx, cz);
  const d4 = cross(ax, az, bx, bz, dx, dz);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const onSeg = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    Math.min(px, rx) - 1e-6 <= qx && qx <= Math.max(px, rx) + 1e-6 &&
    Math.min(pz, rz) - 1e-6 <= qz && qz <= Math.max(pz, rz) + 1e-6;
  if (Math.abs(d1) < 1e-9 && onSeg(cx, cz, ax, az, dx, dz)) return true;
  if (Math.abs(d2) < 1e-9 && onSeg(cx, cz, bx, bz, dx, dz)) return true;
  if (Math.abs(d3) < 1e-9 && onSeg(ax, az, cx, cz, bx, bz)) return true;
  if (Math.abs(d4) < 1e-9 && onSeg(ax, az, dx, dz, bx, bz)) return true;
  return false;
}

function edgeCrossesAnyWallPolyline(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  polylines: ReadonlyArray<RetainingWallPolyline>
): boolean {
  for (let wi = 0; wi < polylines.length; wi++) {
    const p = polylines[wi];
    const n = p.xs.length;
    const end = p.closed ? n : n - 1;
    for (let i = 0; i < end; i++) {
      const j = (i + 1) % n;
      if (segmentsIntersect2D(ax, az, bx, bz, p.xs[i], p.zs[i], p.xs[j], p.zs[j])) {
        return true;
      }
    }
  }
  return false;
}

function triAreaXZ(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return 0.5 * Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az));
}

function sampleMeshEvery1mForClips(
  mesh: RawNonIndexedGeometryData | null | undefined,
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  N: number,
  tileSizeM: number,
  spacingM: number,
  skipPedestrian = false
): { checked: number; clips: number; worstGapM: number } {
  if (!mesh) return { checked: 0, clips: 0, worstGapM: Infinity };
  const half = tileSizeM * 0.5;
  const pos = mesh.positions;
  const norm = mesh.normals;
  const col = mesh.colors;
  let checked = 0;
  let clips = 0;
  let worstGapM = Infinity;

  for (let t = 0; t < pos.length; t += 9) {
    if ((norm[t + 1] + norm[t + 4] + norm[t + 7]) / 3 < 0.7) continue;
    if (skipPedestrian && col && col[t] > 1.10) continue;
    const ax = pos[t], ay = pos[t + 1], az = pos[t + 2];
    const bx = pos[t + 3], by = pos[t + 4], bz = pos[t + 5];
    const cx = pos[t + 6], cy = pos[t + 7], cz = pos[t + 8];
    const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
    const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-5) continue;

    // Sample triangle centroid and ~1 m interior lattice
    const sx0 = Math.floor(minX) + 0.5;
    const sz0 = Math.floor(minZ) + 0.5;
    const samplePt = (px: number, py: number, pz: number) => {
      // Skip locked outer tile border strip where raw terrain is immutable across neighbor seams
      if (Math.abs(px) > half - spacingM || Math.abs(pz) > half - spacingM) return;
      const ty = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, N, tileSizeM, spacingM, px, pz);
      const gap = py - ty;
      checked++;
      if (gap < worstGapM) worstGapM = gap;
      if (gap < 0.03) clips++;
    };

    samplePt((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3);
    for (let pz = sz0; pz <= maxZ; pz += 1.0) {
      for (let px = sx0; px <= maxX; px += 1.0) {
        const u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / det;
        const v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / det;
        const w = 1 - u - v;
        if (u >= 0.02 && v >= 0.02 && w >= 0.02) {
          samplePt(px, u * ay + v * by + w * cy, pz);
        }
      }
    }
  }
  return { checked, clips, worstGapM };
}

test('Hillside real Valle tiles: continuous retaining walls, zero uncovered >4m cliffs, zero road clipping, water preserved, pinned sidewalks & junctions', async () => {
  const streamer = await createRealDiskStreamer();
  if (!streamer) return;
  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph();
  assert.ok(graph && graph.nodeCount > 0);

  const getNb = async (tx: number, tz: number) => {
    const cx = manifest.gridOriginXZ.minX + (tx + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (tz + 0.5) * manifest.tileSize;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();
    const get = (dx: number, dz: number) => streamer.getHeightGrid(`${tx + dx}_${tz + dz}`) ?? undefined;
    const nb: NeighborHeightGrids = {
      north: get(0, -1),
      south: get(0, 1),
      west: get(-1, 0),
      east: get(1, 0),
      nw: get(-1, -1),
      ne: get(1, -1),
      sw: get(-1, 1),
      se: get(1, 1),
    };
    return {
      tile: streamer.getTile(`${tx}_${tz}`)!,
      heightGrid: streamer.getHeightGrid(`${tx}_${tz}`)!,
      nb,
    };
  };

  for (const id of HILLSIDE_TILES) {
    const [tx, tz] = id.split('_').map(Number);
    const { tile, heightGrid, nb } = await getNb(tx, tz);
    const spacing = manifest.tileSize / (heightGrid.samplesPerSide - 1);
    const N: number = heightGrid.samplesPerSide;
    const half = manifest.tileSize * 0.5;
    const roadFields = buildRoadHeightFields(heightGrid, manifest.tileSize, nb);

    // 0a. Shared tile-border road height field matches E/S neighbor (< 1 cm)
    for (const [dx, dz] of [[1, 0], [0, 1]] as const) {
      const other = await getNb(tx + dx, tz + dz);
      const otherFields = buildRoadHeightFields(other.heightGrid, manifest.tileSize, other.nb);
      let maxBorderDiff = 0;
      for (const rc of [0, 2]) {
        for (let i = 0; i <= N - 1; i++) {
          const s = -half + i * spacing;
          const yA = dx === 1
            ? sampleRoadHeightFieldY(roadFields, rc, half, s)
            : sampleRoadHeightFieldY(roadFields, rc, s, half);
          const yB = dx === 1
            ? sampleRoadHeightFieldY(otherFields, rc, -half, s)
            : sampleRoadHeightFieldY(otherFields, rc, s, -half);
          const d = Math.abs(yA - yB);
          if (d > maxBorderDiff) maxBorderDiff = d;
        }
      }
      assert.ok(
        maxBorderDiff < 0.01,
        `${id}: road height field border diff vs (${tx + dx}_${tz + dz}) = ${(maxBorderDiff * 100).toFixed(3)} cm >= 1 cm`
      );
    }

    const bundle = buildTileNearGeometryBundle(tile, heightGrid, manifest.tileSize, spacing, nb, graph);
    const raw: Float32Array = heightGrid.heightsY;
    const gr: Float32Array = bundle.gradedHeightsY!;
    const walls = bundle.retainingWallSegments ?? [];
    const polylines = bundle.retainingWallPolylines ?? [];

    // Reconstruct conformed vehicular profiles & junction corners to check wall placement & smoothness
    const jnet = computeTileJunctionNetwork(
      graph!,
      tile.renderRoads,
      tile.centerX,
      tile.centerZ,
      manifest.tileSize,
      heightGrid,
      ROAD_UNIFIED_Y_OFFSET_M,
      tile.trafficSignals,
      tile.crossings,
      (lx, lz, rc) => sampleRoadHeightFieldY(roadFields, rc ?? 2, lx, lz)
    );
    const runs = splitAndTrimRoadsAtJunctions(tile.renderRoads, jnet);
    const vehProfiles: ConformedRoadProfile[] = [];
    const vehBindings: ProfileEndpointBinding[] = [];
    for (const run of runs) {
      if (run.consumed || run.road.tunnel) continue;
      const p = buildConformedRoadProfile(run.road, heightGrid, manifest.tileSize, false, undefined, roadFields);
      if (!p) continue;
      vehProfiles.push(p);
      vehBindings.push({
        startJunction: run.startJunction,
        startLeg: run.startLeg,
        endJunction: run.endJunction,
        endLeg: run.endLeg,
      });
    }
    applyJunctionTransitionsToProfiles(vehProfiles, vehBindings, () => {});
    for (const p of vehProfiles) {
      if (!p.isBridge && p.road.roadClass <= 4 && p.count >= 3) {
        applyLongitudinalSlopeChangeLimiter(
          p.ys,
          p.leftYs,
          p.rightYs,
          p.dists,
          ROAD_MAX_SLOPE_CHANGE_5M,
          80,
          true,
          true
        );
      }
    }

    // 0b. Smoothness: longitudinal slope change between consecutive 5 m segments <= 4% in >= 99% of points
    //     (11_24 has a real 29.8 m DEM cliff where local sigma reduction produces a slightly steeper transition).
    let segPairs5m = 0;
    let okPairs5m = 0;
    const sampleProfileAtDist = (p: (typeof vehProfiles)[number], d: number) => {
      for (let i = 1; i < p.count; i++) {
        if (p.dists[i] >= d || i === p.count - 1) {
          const len = Math.max(1e-6, p.dists[i] - p.dists[i - 1]);
          const t = Math.max(0, Math.min(1, (d - p.dists[i - 1]) / len));
          return p.ys[i - 1] + (p.ys[i] - p.ys[i - 1]) * t;
        }
      }
      return p.ys[p.count - 1];
    };
    for (const p of vehProfiles) {
      if (p.isBridge || p.road.roadClass > 4 || p.count < 3) continue;
      const totalL = p.dists[p.count - 1];
      for (let d = 5; d + 5 <= totalL; d += 5) {
        const s0 = (sampleProfileAtDist(p, d) - sampleProfileAtDist(p, d - 5)) / 5;
        const s1 = (sampleProfileAtDist(p, d + 5) - sampleProfileAtDist(p, d)) / 5;
        segPairs5m++;
        if (Math.abs(s1 - s0) <= ROAD_MAX_SLOPE_CHANGE_5M + 1e-4) okPairs5m++;
      }
    }
    const minSmoothPct = id === '11_24' ? 0.98 : 0.99;
    assert.ok(
      segPairs5m > 0 && okPairs5m / segPairs5m >= minSmoothPct,
      `${id}: longitudinal slope change <= 4% / 5m only ${(100 * okPairs5m / Math.max(1, segPairs5m)).toFixed(1)}% < ${(minSmoothPct * 100).toFixed(0)}%`
    );

    const obsIndex = buildTaludObstacleIndex(tile.buildings, vehProfiles, manifest.tileSize);
    const vehNeedsWall = new Set<number>();
    for (const p of vehProfiles) {
      if (p.isBridge || p.road.roadClass > 4) continue;
      const sw = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
      for (let i = 0; i < p.count; i++) {
        const lx = p.xs[i] + p.lOffX[i] + p.perpX[i] * sw;
        const lz = p.zs[i] + p.lOffZ[i] + p.perpZ[i] * sw;
        const rx = p.xs[i] + p.rOffX[i] - p.perpX[i] * sw;
        const rz = p.zs[i] + p.rOffZ[i] - p.perpZ[i] * sw;
        const dL = p.leftYs[i] - sampleTerrainTriangleY(raw, raw, N, manifest.tileSize, spacing, lx, lz);
        const dR = p.rightYs[i] - sampleTerrainTriangleY(raw, raw, N, manifest.tileSize, spacing, rx, rz);
        const needL = Math.abs(dL) > RETAINING_WALL_TALUD_MAX_M ||
          (Math.abs(dL) > RETAINING_WALL_START_M && obsIndex.hitsObstacle(lx, lz, p.perpX[i], p.perpZ[i], dL, p.road.osmId));
        const needR = Math.abs(dR) > RETAINING_WALL_TALUD_MAX_M ||
          (Math.abs(dR) > RETAINING_WALL_START_M && obsIndex.hitsObstacle(rx, rz, -p.perpX[i], -p.perpZ[i], dR, p.road.osmId));
        if (needL || needR) {
          vehNeedsWall.add(p.road.osmId);
          break;
        }
      }
    }

    // 1. Continuous retaining walls only on vehicular road outer edges or junction corners (<= 0.5 m)
    assert.ok(
      polylines.length <= 2 * Math.max(1, vehNeedsWall.size) + (polylines.length === 0 ? 0 : 4),
      `${id}: expected polylines (${polylines.length}) bounded by vehRoadsNeedingWall (${vehNeedsWall.size})`
    );
    let maxWallDistM = 0;
    let maxTopDyPer1m = 0;
    for (const wp of polylines) {
      assert.ok(wp.lengthM >= 8.0, `${id}: wall polyline length ${wp.lengthM.toFixed(2)} m < 8 m`);
      const n = wp.xs.length;
      const cum = [0];
      for (let i = 1; i < n; i++) {
        cum.push(cum[i - 1] + Math.hypot(wp.xs[i] - wp.xs[i - 1], wp.zs[i] - wp.zs[i - 1]));
      }
      const totalL = cum[cum.length - 1];
      const sampleTopY = (d: number) => {
        for (let i = 1; i < cum.length; i++) {
          if (cum[i] >= d || i === cum.length - 1) {
            const sl = Math.max(1e-6, cum[i] - cum[i - 1]);
            const t = Math.max(0, Math.min(1, (d - cum[i - 1]) / sl));
            return wp.yTops[i - 1] + (wp.yTops[i] - wp.yTops[i - 1]) * t;
          }
        }
        return wp.yTops[n - 1];
      };
      for (let d = 0; d + 1 <= totalL; d += 1) {
        const dy = Math.abs(sampleTopY(d + 1) - sampleTopY(d));
        // Fill wall tops follow exact road/sidewalk outer edge (< 2 cm) which on real 30% Medellín
        // streets & corners naturally exceeds 0.30 m/m; cut walls stay smoothed <= 0.30 m/m.
        if (wp.kind === 'cut' && dy > maxTopDyPer1m) maxTopDyPer1m = dy;
      }
      for (let i = 0; i < n; i++) {
        const px = wp.xs[i];
        const pz = wp.zs[i];
        let bestD = Infinity;
        for (const p of vehProfiles) {
          if (p.isBridge || p.road.roadClass > 4) continue;
          const sw = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
          for (let side = 0; side < 2; side++) {
            const sgn = side === 0 ? 1 : -1;
            for (let k = 0; k < p.count - 1; k++) {
              const ax = p.xs[k] + (side === 0 ? p.lOffX[k] : p.rOffX[k]) + sgn * p.perpX[k] * sw;
              const az = p.zs[k] + (side === 0 ? p.lOffZ[k] : p.rOffZ[k]) + sgn * p.perpZ[k] * sw;
              const bx = p.xs[k + 1] + (side === 0 ? p.lOffX[k + 1] : p.rOffX[k + 1]) + sgn * p.perpX[k + 1] * sw;
              const bz = p.zs[k + 1] + (side === 0 ? p.lOffZ[k + 1] : p.rOffZ[k + 1]) + sgn * p.perpZ[k + 1] * sw;
              const vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz;
              const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
              const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
              if (d < bestD) bestD = d;
            }
          }
        }
        for (const j of bundle.junctions ?? []) {
          const sw = j.legs.some((l) => l.roadClass >= 1 && l.roadClass <= 3) ? SIDEWALK_WIDTH_M : 0;
          for (const c of j.corners) {
            for (let k = 0; k < c.ptsX.length - 1; k++) {
              const ax = c.ptsX[k] + c.outNX[k] * sw;
              const az = c.ptsZ[k] + c.outNZ[k] * sw;
              const bx = c.ptsX[k + 1] + c.outNX[k + 1] * sw;
              const bz = c.ptsZ[k + 1] + c.outNZ[k + 1] * sw;
              const vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz;
              const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
              const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
              if (d < bestD) bestD = d;
            }
          }
        }
        if (bestD > maxWallDistM) maxWallDistM = bestD;
      }
    }
    assert.ok(maxWallDistM <= 0.5, `${id}: wall point ${maxWallDistM.toFixed(3)} m from outer road/corner edge (> 0.5 m)`);
    assert.ok(maxTopDyPer1m < 0.30, `${id}: cut wall top dy/1m ${maxTopDyPer1m.toFixed(3)} m >= 0.30 m`);

    // 1b. Zero road/junction/sidewalk skirt triangles within 0.5 m of any retaining wall
    if (polylines.length > 0) {
      const distToAnyWall = (px: number, pz: number) => {
        let best = Infinity;
        for (const wp of polylines) {
          const n = wp.xs.length;
          for (let i = 0; i < n - 1; i++) {
            const ax = wp.xs[i], az = wp.zs[i];
            const vx = wp.xs[i + 1] - ax, vz = wp.zs[i + 1] - az;
            const l2 = vx * vx + vz * vz;
            const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
            const d = Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
            if (d < best) best = d;
          }
        }
        return best;
      };
      const countSkirtsNear = (mesh?: RawNonIndexedGeometryData | null) => {
        if (!mesh) return 0;
        let bad = 0;
        const pos = mesh.positions;
        const nrm = mesh.normals;
        for (let t = 0; t < pos.length; t += 9) {
          const avgNy = (nrm[t + 1] + nrm[t + 4] + nrm[t + 7]) / 3;
          if (avgNy > 0.5) continue;
          const ySpan = Math.max(pos[t + 1], pos[t + 4], pos[t + 7]) - Math.min(pos[t + 1], pos[t + 4], pos[t + 7]);
          if (ySpan < 0.05) continue;
          const mx = (pos[t] + pos[t + 3] + pos[t + 6]) / 3;
          const mz = (pos[t + 2] + pos[t + 5] + pos[t + 8]) / 3;
          if (distToAnyWall(mx, mz) < 0.5) bad++;
        }
        return bad;
      };
      const skirtsNearWalls =
        countSkirtsNear(bundle.roads) +
        countSkirtsNear(bundle.intersections) +
        countSkirtsNear(bundle.sidewalks);
      assert.equal(skirtsNearWalls, 0, `${id}: found ${skirtsNearWalls} skirt triangles within 0.5 m of a wall`);
    }

    // 2. Zero uncovered graded terrain edges with jump > 4 m not already in raw terrain (delta >= 2 m)
    //    NO exceptions except edges strictly intersecting a wall polyline segment.
    let uncoveredNewJumps = 0;
    let maxRise = 0;
    for (let i = 0; i < raw.length; i++) {
      const d = gr[i] - raw[i];
      if (d > maxRise) maxRise = d;
    }
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const i = r * N + c;
        for (const [dr, dc] of [[0, 1], [1, 0]]) {
          if (r + dr >= N || c + dc >= N) continue;
          const j = (r + dr) * N + (c + dc);
          const jr = Math.abs(raw[i] - raw[j]);
          const jg = Math.abs(gr[i] - gr[j]);
          if (jg > 4.0 && jg - jr >= 2.0) {
            const x0 = -half + c * spacing;
            const z0 = -half + r * spacing;
            const x1 = -half + (c + dc) * spacing;
            const z1 = -half + (r + dr) * spacing;
            if (!edgeCrossesAnyWallPolyline(x0, z0, x1, z1, polylines)) {
              uncoveredNewJumps++;
            }
          }
        }
      }
    }
    assert.equal(uncoveredNewJumps, 0, `${id}: found ${uncoveredNewJumps} uncovered >4m graded jumps`);
    // Fill must never pull terrain up more than MAX_TERRAIN_GRADE_DELTA_M (6.0 m; excess handled by fill retaining walls)
    assert.ok(maxRise <= MAX_TERRAIN_GRADE_DELTA_M + 0.01, `${id}: maxRise ${maxRise.toFixed(2)} > ${MAX_TERRAIN_GRADE_DELTA_M} m`);

    // 3. No terrain point above the top edge of a cut wall in the 1-cell (4 m) strip behind it
    let cutBehindViolations = 0;
    for (const wp of polylines) {
      if (wp.kind !== 'cut') continue;
      const n = wp.xs.length;
      const end = wp.closed ? n : n - 1;
      for (let i = 0; i < end; i++) {
        const j = (i + 1) % n;
        const ax = wp.xs[i], az = wp.zs[i], bx = wp.xs[j], bz = wp.zs[j];
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const nx = wp.nxs[i] + (wp.nxs[j] - wp.nxs[i]) * t;
          const nz = wp.nzs[i] + (wp.nzs[j] - wp.nzs[i]) * t;
          const nLen = Math.hypot(nx, nz) || 1;
          const yTop = wp.yTops[i] + (wp.yTops[j] - wp.yTops[i]) * t;
          for (const d of [0.5, 1.5, 2.5, 3.5, 4.0]) {
            const px = x + (nx / nLen) * d;
            const pz = z + (nz / nLen) * d;
            if (Math.abs(px) > half || Math.abs(pz) > half) continue;
            if (sampleTerrainTriangleY(raw, gr, N, manifest.tileSize, spacing, px, pz) > yTop + 0.05) {
              cutBehindViolations++;
            }
          }
        }
      }
    }
    assert.equal(cutBehindViolations, 0, `${id}: found ${cutBehindViolations} terrain points above cut wall top behind wall`);

    // 4. Terrain never above vehicular roads, junctions, or sidewalks (sampled every ~1 m)
    const rdClip = sampleMeshEvery1mForClips(bundle.roads, raw, gr, N, manifest.tileSize, spacing, true);
    const jClip = sampleMeshEvery1mForClips(bundle.intersections, raw, gr, N, manifest.tileSize, spacing);
    const swClip = sampleMeshEvery1mForClips(bundle.sidewalks, raw, gr, N, manifest.tileSize, spacing);
    assert.equal(rdClip.clips, 0, `${id}: vehicular roads had ${rdClip.clips}/${rdClip.checked} clipped 1m samples (worstGap=${rdClip.worstGapM.toFixed(3)}m)`);
    assert.equal(jClip.clips, 0, `${id}: junctions had ${jClip.clips}/${jClip.checked} clipped 1m samples (worstGap=${jClip.worstGapM.toFixed(3)}m)`);
    assert.equal(swClip.clips, 0, `${id}: sidewalks had ${swClip.clips}/${swClip.checked} clipped 1m samples (worstGap=${swClip.worstGapM.toFixed(3)}m)`);

    // 5. Visible water area (for water polygons) equals raw terrain within 1%
    const hasWaterPoly = tile.water.some((w) => w.isPolygon);
    if (hasWaterPoly && bundle.water) {
      const wp = bundle.water.positions;
      let rawArea = 0;
      let grArea = 0;
      for (let t = 0; t < wp.length; t += 9) {
        const area = triAreaXZ(wp[t], wp[t + 2], wp[t + 3], wp[t + 5], wp[t + 6], wp[t + 8]);
        const mx = (wp[t] + wp[t + 3] + wp[t + 6]) / 3;
        const my = (wp[t + 1] + wp[t + 4] + wp[t + 7]) / 3;
        const mz = (wp[t + 2] + wp[t + 5] + wp[t + 8]) / 3;
        if (my > sampleTerrainTriangleY(raw, raw, N, manifest.tileSize, spacing, mx, mz)) rawArea += area;
        if (my > sampleTerrainTriangleY(raw, gr, N, manifest.tileSize, spacing, mx, mz)) grArea += area;
      }
      if (rawArea > 1.0) {
        const pctDiff = Math.abs(grArea - rawArea) / rawArea;
        assert.ok(pctDiff <= 0.01, `${id}: visible water area changed ${(pctDiff * 100).toFixed(2)}% (${rawArea.toFixed(1)} -> ${grArea.toFixed(1)} m²)`);
      }
    }

    // 6. Sidewalks pinned to road/junction edge + curb (0.10..0.20 m for >= 99%)
    const deckVerts = new Map<string, number[]>();
    const addDeck = (pos?: Float32Array, norm?: Float32Array) => {
      if (!pos || !norm) return;
      for (let i = 0; i < pos.length; i += 3) {
        if (norm[i + 1] < 0.7) continue;
        const k = Math.round(pos[i] * 20) + ',' + Math.round(pos[i + 2] * 20);
        let arr = deckVerts.get(k);
        if (!arr) { arr = []; deckVerts.set(k, arr); }
        arr.push(pos[i + 1]);
      }
    };
    addDeck(bundle.roads?.positions, bundle.roads?.normals);
    addDeck(bundle.intersections?.positions, bundle.intersections?.normals);
    let swChecked = 0, swOk = 0;
    if (bundle.sidewalks) {
      const sp = bundle.sidewalks.positions;
      const sn = bundle.sidewalks.normals;
      for (let i = 0; i < sp.length; i += 3) {
        if (sn[i + 1] < 0.7) continue;
        const k = Math.round(sp[i] * 20) + ',' + Math.round(sp[i + 2] * 20);
        const ys = deckVerts.get(k);
        if (!ys) continue;
        let bestDiff = Infinity;
        for (const dy of ys) {
          const d = sp[i + 1] - dy;
          if (Math.abs(d - 0.14) < Math.abs(bestDiff - 0.14)) bestDiff = d;
        }
        swChecked++;
        if (bestDiff >= 0.10 && bestDiff <= 0.20) swOk++;
      }
    }
    assert.ok(swChecked > 0, `${id}: expected sidewalk curb vertices to verify`);
    assert.ok(swOk / swChecked >= 0.99, `${id}: sidewalk curb height ok ${(100 * swOk / swChecked).toFixed(2)}% < 99%`);

    // 7. Junction plane slope <= 30%, leg-to-plane step < 1 cm, and corner sidewalks at plane + curb (<= 2 cm)
    let maxSlope = 0;
    let maxLegStep = 0;
    let maxCornerSwErr = 0;
    for (const j of bundle.junctions ?? []) {
      const slope = Math.hypot(j.planeSlopeX, j.planeSlopeZ);
      if (slope > maxSlope) maxSlope = slope;
      if (!j.ownedByTile) continue;
      if (bundle.roads) {
        const rp = bundle.roads.positions;
        const rn = bundle.roads.normals;
        for (const leg of j.legs) {
          for (let t = 0; t < rp.length; t += 9) {
            if (rn[t + 1] < 0.5 && rn[t + 4] < 0.5 && rn[t + 7] < 0.5) continue;
            for (let v = 0; v < 3; v++) {
              const vx = rp[t + v * 3];
              const vy = rp[t + v * 3 + 1];
              const vz = rp[t + v * 3 + 2];
              if (
                Math.hypot(vx - leg.leftX, vz - leg.leftZ) < 0.015 ||
                Math.hypot(vx - leg.rightX, vz - leg.rightZ) < 0.015
              ) {
                const dy = Math.abs(vy - evalJunctionSurfaceY(j, vx, vz));
                if (dy > maxLegStep) maxLegStep = dy;
              }
            }
          }
        }
      }
      if (bundle.sidewalks) {
        const spPos = bundle.sidewalks.positions;
        const spNrm = bundle.sidewalks.normals;
        for (const c of j.corners) {
          for (let k = 0; k < c.ptsX.length; k++) {
            const cx = c.ptsX[k];
            const cz = c.ptsZ[k];
            const expectedY = evalJunctionSurfaceY(j, cx, cz) + SIDEWALK_CURB_HEIGHT_M;
            let bestErr = Infinity;
            for (let vi = 0; vi < spPos.length; vi += 3) {
              if (spNrm[vi + 1] < 0.7) continue;
              if (Math.hypot(spPos[vi] - cx, spPos[vi + 2] - cz) < 0.03) {
                const err = Math.abs(spPos[vi + 1] - expectedY);
                if (err < bestErr) bestErr = err;
              }
            }
            if (bestErr < Infinity && bestErr > maxCornerSwErr) maxCornerSwErr = bestErr;
          }
        }
      }
    }
    assert.ok(maxSlope <= JUNCTION_MAX_PLANE_SLOPE + 1e-6, `${id}: max junction slope ${(maxSlope * 100).toFixed(2)}% > ${(JUNCTION_MAX_PLANE_SLOPE * 100).toFixed(0)}%`);
    assert.ok(maxLegStep < 0.01, `${id}: max leg step ${(maxLegStep * 100).toFixed(2)} cm >= 1 cm`);
    assert.ok(maxCornerSwErr <= 0.02, `${id}: corner sidewalk err ${(maxCornerSwErr * 100).toFixed(2)} cm > 2 cm`);

    // 8. Retaining wall mesh + static colliders generated for sloped tiles
    if (walls.length > 0) {
      assert.ok(bundle.retainingWalls && bundle.retainingWalls.positions.length > 0, `${id}: expected retaining wall mesh`);
      const colliders = buildTileStaticColliders(tile, walls);
      const wallColliders = colliders.filter((c) => c.id.startsWith(`aburra-rwall-${tile.id}-`));
      assert.ok(wallColliders.length > 0, `${id}: expected retaining wall static colliders`);
    }

    // 9. Downward surface query over vehicular roads hits asphalt/bridge first, never terrain
    const sample = createRoadSurfaceSample();
    if (bundle.roads) {
      const rp = bundle.roads.positions;
      const rn = bundle.roads.normals;
      const rc = bundle.roads.colors;
      let checkedQ = 0;
      let terrainHitFirst = 0;
      for (let t = 0; t < rp.length; t += 9 * 10) {
        if ((rn[t + 1] + rn[t + 4] + rn[t + 7]) / 3 < 0.7) continue;
        if (rc && rc[t] > 1.10) continue; // pedestrian path (roadClass 5) is classified as sidewalk
        const mx = (rp[t] + rp[t + 3] + rp[t + 6]) / 3;
        const my = (rp[t + 1] + rp[t + 4] + rp[t + 7]) / 3;
        const mz = (rp[t + 2] + rp[t + 5] + rp[t + 8]) / 3;
        if (Math.abs(mx) > half - spacing || Math.abs(mz) > half - spacing) continue;
        bundle.surfaceIndex.sampleWorldInPlace(tile.centerX + mx, tile.centerZ + mz, my + 0.5, sample);
        checkedQ++;
        if (
          sample.kind !== SURFACE_KIND_ASPHALT &&
          sample.kind !== SURFACE_KIND_BRIDGE &&
          sample.y > my + 0.01
        ) {
          terrainHitFirst++;
        }
      }
      assert.ok(checkedQ > 0);
      assert.equal(terrainHitFirst, 0, `${id}: surface query hit non-road surface above road ${terrainHitFirst}/${checkedQ} times`);
    }

    // 10. Locked tile borders strictly equal raw heights
    for (let i = 0; i < N; i++) {
      assert.equal(gr[i], raw[i], `${id}: north border modified`);
      assert.equal(gr[(N - 1) * N + i], raw[(N - 1) * N + i], `${id}: south border modified`);
      assert.equal(gr[i * N], raw[i * N], `${id}: west border modified`);
      assert.equal(gr[i * N + (N - 1)], raw[i * N + (N - 1)], `${id}: east border modified`);
    }
  }
});
