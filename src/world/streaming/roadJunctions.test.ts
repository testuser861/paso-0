import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  buildTileNearGeometryBundle,
  buildTileMidGeometryBundle,
  buildConformedRoadProfile,
  gradeTerrainHeightsUnderRoads,
  ROAD_TERRAIN_CLEARANCE_M,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_SKIRT_DROP_M,
  SIDEWALK_WIDTH_M,
  type RawNonIndexedGeometryData,
  type NeighborHeightGrids,
} from './aburraGeometry';
import {
  type DecodedGraphBin,
  type DecodedHeightGrid,
  type RenderRoad,
  type TileData,
} from './types';
import { TileStreamer } from './TileStreamer';
import { makeFastLayerBuf } from './geometry/common';
import {
  computeMultiJunctionPairHulls,
  emitRoadTopTriClippedAgainstJunctions,
  isPointInAnyMultiJunctionPairHull,
} from './geometry/roadsAndJunctions';
import { trimOverlappingSameLayerCarriageways } from './roadCorridors';
import {
  GRADING_MAX_SLOPE,
  JUNCTION_MAX_CLUSTER_DIST_M,
  JUNCTION_MAX_PLANE_SLOPE,
  JUNCTION_MAX_SLOPE,
  JUNCTION_TERRAIN_SINK_M,
  MAX_VEHICULAR_ROAD_CLASS,
  PEDESTRIAN_Y_OFFSET_M,
  ROAD_UNIFIED_Y_OFFSET_M,
  applyJunctionTransitionsToProfiles,
  buildSyntheticGraphFromRoads,
  computeTileJunctionNetwork,
  evalJunctionSurfaceY,
  isPointInAnyJunctionPolygon,
  isPolygonSelfIntersecting,
  pointToPolygonSignedDistXZ,
  pointToSegmentDistSq,
  splitAndTrimRoadsAtJunctions,
  type ComputedJunction,
  type ProfileEndpointBinding,
} from './roadJunctions';
import { createRoadSurfaceSample, SURFACE_KIND_ASPHALT, SURFACE_KIND_BRIDGE } from './roadSurfaceIndex';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function makeHeightGrid(
  samplesPerSide: number,
  tileSizeM: number,
  fn: (lx: number, lz: number) => number,
  heightBase = 1300
): DecodedHeightGrid {
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / (samplesPerSide - 1);
  const heightsY = new Float32Array(samplesPerSide * samplesPerSide);
  const heightsDm = new Int16Array(samplesPerSide * samplesPerSide);
  for (let r = 0; r < samplesPerSide; r++) {
    const lz = -half + r * spacing;
    for (let c = 0; c < samplesPerSide; c++) {
      const lx = -half + c * spacing;
      const y = fn(lx, lz);
      heightsY[r * samplesPerSide + c] = y;
      heightsDm[r * samplesPerSide + c] = Math.round((y - heightBase) * 10);
    }
  }
  return {
    samplesPerSide,
    heightBase,
    minGameY: 0,
    maxGameY: 3000,
    heightsDm,
    heightsY,
  };
}

function makeRoad(
  ptsLocal: ReadonlyArray<readonly [number, number]>,
  opts: Partial<RenderRoad> = {}
): RenderRoad {
  const ptsDm: number[] = new Array(ptsLocal.length * 2);
  for (let i = 0; i < ptsLocal.length; i++) {
    ptsDm[i * 2] = Math.round(ptsLocal[i][0] * 10);
    ptsDm[i * 2 + 1] = Math.round(ptsLocal[i][1] * 10);
  }
  return {
    osmId: opts.osmId ?? 1,
    roadClass: opts.roadClass ?? 3,
    widthM: opts.widthM ?? 8,
    oneway: opts.oneway ?? 0,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    name: opts.name ?? '',
    ptsDm,
    yDm: opts.yDm,
  };
}

function makeTile(
  renderRoads: RenderRoad[],
  opts: {
    tx?: number;
    tz?: number;
    centerX?: number;
    centerZ?: number;
    trafficSignals?: ReadonlyArray<readonly [number, number]>;
    crossings?: ReadonlyArray<readonly [number, number]>;
  } = {}
): TileData {
  const ts = opts.trafficSignals ?? [];
  const cs = opts.crossings ?? [];
  const trafficSignals = ts.map(([x, z], i) => ({
    osmId: 9000 + i,
    xDm: Math.round(x * 10),
    zDm: Math.round(z * 10),
    yDm: 1400,
  }));
  const crossings = cs.map(([x, z], i) => ({
    osmId: 9500 + i,
    kind: 'crossing' as const,
    xDm: Math.round(x * 10),
    zDm: Math.round(z * 10),
    yDm: 1400,
  }));

  const ix = opts.tx ?? 0;
  const iz = opts.tz ?? 0;
  return {
    id: `${ix}_${iz}`,
    ix,
    iz,
    centerX: opts.centerX ?? 0,
    centerZ: opts.centerZ ?? 0,
    region: 'test',
    buildings: [],
    graphEdges: [],
    renderRoads,
    water: [],
    green: [],
    rail: [],
    trees: [],
    streetLamps: [],
    trafficSignals,
    crossings,
    pois: [],
    boundaryGrid: {
      cellSizeM: 100,
      cols: 5,
      rows: 5,
      municipalityIds: new Array(25).fill(0),
      barrioIds: new Array(25).fill(0),
    },
  };
}

/**
 * Estimates overlap area between upward-facing road ribbon triangles and a junction polygon
 * using deterministic sub-grid sampling inside the triangle bounding box (exact enough to
 * catch anything >= 0.005 m²).
 */
function measureRoadIntoJunctionOverlapArea(
  roads: RawNonIndexedGeometryData | null,
  junctions: ReadonlyArray<ComputedJunction>
): number {
  if (!roads || junctions.length === 0) return 0;
  const pos = roads.positions;
  const nrm = roads.normals;
  const triCount = Math.floor(pos.length / 9);
  let overlapArea = 0;

  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    // Skip side skirts / vertical triangles — only check drivable deck triangles
    if (nrm[o + 1] < 0.5 && nrm[o + 4] < 0.5 && nrm[o + 7] < 0.5) continue;

    const ax = pos[o], az = pos[o + 2];
    const bx = pos[o + 3], bz = pos[o + 5];
    const cx = pos[o + 6], cz = pos[o + 8];
    const minX = Math.min(ax, bx, cx);
    const maxX = Math.max(ax, bx, cx);
    const minZ = Math.min(az, bz, cz);
    const maxZ = Math.max(az, bz, cz);

    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5;
    if (area < 1e-4) continue;

    for (let ji = 0; ji < junctions.length; ji++) {
      const j = junctions[ji];
      if (maxX < j.minX || minX > j.maxX || maxZ < j.minZ || minZ > j.maxZ) continue;
      // 12-point barycentric interior sampling inside triangle (avoids touching exact mouth boundary)
      const samples = [
        [0.3333, 0.3333],
        [0.6, 0.2], [0.2, 0.6], [0.2, 0.2],
        [0.45, 0.45], [0.45, 0.1], [0.1, 0.45],
        [0.75, 0.125], [0.125, 0.75], [0.125, 0.125],
        [0.5, 0.25], [0.25, 0.5],
      ];
      let inside = 0;
      for (const [u, v] of samples) {
        const w = 1 - u - v;
        const px = u * ax + v * bx + w * cx;
        const pz = u * az + v * bz + w * cz;
        // Strict interior margin of 4 cm (SDF is negative inside, positive outside)
        if (pointToPolygonSignedDistXZ(px, pz, j.polyX, j.polyZ) < -0.04) {
          inside++;
        }
      }
      if (inside > 0) {
        overlapArea += area * (inside / samples.length);
      }
    }
  }
  return overlapArea;
}

function assertAllMarkingsOutsideJunctions(
  markings: RawNonIndexedGeometryData | null | undefined,
  junctions: ReadonlyArray<ComputedJunction>
) {
  if (!markings || junctions.length === 0) return;
  const pos = markings.positions;
  const triCount = Math.floor(pos.length / 9);
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const mx = (pos[o] + pos[o + 3] + pos[o + 6]) / 3;
    const mz = (pos[o + 2] + pos[o + 5] + pos[o + 8]) / 3;
    for (const j of junctions) {
      const sd = pointToPolygonSignedDistXZ(mx, mz, j.polyX, j.polyZ);
      assert.ok(
        sd >= -0.02,
        `road marking centroid (${mx.toFixed(2)}, ${mz.toFixed(2)}) sits inside junction ${j.id} (signed dist ${sd.toFixed(3)} m)`
      );
    }
  }
}

function assertJunctionInvariants(
  label: string,
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  globalGraph?: DecodedGraphBin | null
) {
  const spacing = tileSizeM / (grid.samplesPerSide - 1);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSizeM, spacing, undefined, globalGraph, undefined, null, 'clasico', false);
  const junctions = bundle.junctions ?? [];
  assert.ok(junctions.length >= 1, `${label}: expected at least 1 junction`);

  for (const j of junctions) {
    assert.ok(
      !isPolygonSelfIntersecting(j.polyX, j.polyZ),
      `${label}: junction ${j.id} polygon is self-intersecting`
    );
    assert.ok(j.triIndices.length >= 3, `${label}: junction ${j.id} has no triangles`);
    assert.ok(Number.isFinite(j.surfaceY), `${label}: junction ${j.id} has non-finite surfaceY`);

    // Leg mouths must coincide with polygon vertices (zero gaps)
    for (const leg of j.legs) {
      let minLeftDist = Infinity;
      let minRightDist = Infinity;
      for (let k = 0; k < j.polyX.length; k++) {
        minLeftDist = Math.min(minLeftDist, Math.hypot(j.polyX[k] - leg.leftX, j.polyZ[k] - leg.leftZ));
        minRightDist = Math.min(minRightDist, Math.hypot(j.polyX[k] - leg.rightX, j.polyZ[k] - leg.rightZ));
      }
      assert.ok(minLeftDist < 0.01, `${label}: leg left edge gap ${minLeftDist.toFixed(4)} m`);
      assert.ok(minRightDist < 0.01, `${label}: leg right edge gap ${minRightDist.toFixed(4)} m`);
    }
  }

  // Ribbon-into-junction overlap < 0.01 m²
  const overlap = measureRoadIntoJunctionOverlapArea(bundle.roads, junctions);
  assert.ok(
    overlap < 0.01,
    `${label}: ribbon-into-junction overlap ${overlap.toFixed(4)} m² exceeds 0.01 m²`
  );

  // Zero painted markings inside junction polygon
  assertAllMarkingsOutsideJunctions(bundle.roadMarkings, junctions);

  // All road ribbon deck vertices touching a junction mouth must share the sloped junction plane within < 1 cm
  if (bundle.roads) {
    const pos = bundle.roads.positions;
    const nrm = bundle.roads.normals;
    const triCount = Math.floor(pos.length / 9);
    for (const j of junctions) {
      const slope = Math.hypot(j.planeSlopeX, j.planeSlopeZ);
      assert.ok(
        slope <= JUNCTION_MAX_PLANE_SLOPE + 1e-6,
        `${label}: junction ${j.id} plane slope ${(slope * 100).toFixed(2)}% exceeds ${(JUNCTION_MAX_PLANE_SLOPE * 100).toFixed(0)}%`
      );
      for (const leg of j.legs) {
        let matched = 0;
        let maxDy = 0;
        for (let t = 0; t < triCount; t++) {
          const o = t * 9;
          if (nrm[o + 1] < 0.5 && nrm[o + 4] < 0.5 && nrm[o + 7] < 0.5) continue;
          for (let v = 0; v < 3; v++) {
            const vx = pos[o + v * 3];
            const vy = pos[o + v * 3 + 1];
            const vz = pos[o + v * 3 + 2];
            const dL = Math.hypot(vx - leg.leftX, vz - leg.leftZ);
            const dR = Math.hypot(vx - leg.rightX, vz - leg.rightZ);
            if (dL < 0.02 || dR < 0.02) {
              matched++;
              maxDy = Math.max(maxDy, Math.abs(vy - evalJunctionSurfaceY(j, vx, vz)));
            }
          }
        }
        assert.ok(
          matched > 0,
          `${label}: leg mouth at (${leg.cutX.toFixed(2)}, ${leg.cutZ.toFixed(2)}) has no coincident road vertex`
        );
        assert.ok(
          maxDy < 0.01,
          `${label}: leg mouth vertical step ${maxDy.toFixed(4)} m exceeds 1 cm`
        );
      }
    }
  }

  // Vehicle surface: driving from each leg outward into the junction never steps > 0.6 m and never hits walls
  const sample = createRoadSurfaceSample();
  for (const j of junctions) {
    for (const leg of j.legs) {
      let prevY: number | null = null;
      const steps = 16;
      for (let s = 0; s <= steps; s++) {
        const frac = s / steps;
        // Start 14 m outside along leg, drive straight into junction center
        const dist = 14 * (1 - frac);
        const px = leg.cutX + leg.dirX * dist;
        const pz = leg.cutZ + leg.dirZ * dist;
        const hit = bundle.surfaceIndex.sampleWorldInPlace(
          tile.centerX + px,
          tile.centerZ + pz,
          j.surfaceY + 0.2,
          sample
        );
        if (hit) {
          assert.ok(
            sample.ny >= 0.5,
            `${label}: vehicle snapped to steep wall ny=${sample.ny.toFixed(3)} near junction ${j.id}`
          );
          if (prevY !== null) {
            assert.ok(
              Math.abs(sample.y - prevY) <= 0.6,
              `${label}: vehicle vertical step ${Math.abs(sample.y - prevY).toFixed(3)} m > 0.6 m`
            );
          }
          prevY = sample.y;
        }
      }
    }
  }

  return bundle;
}

test('Synthetic junctions: T, X, Y, 5-leg, interior through-road, dual carriageway cluster, and roundabout', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, (x, z) => 140 + x * 0.015 + z * 0.01);

  // 1) T-junction
  assertJunctionInvariants(
    'T-junction',
    makeTile([
      makeRoad([[-100, 0], [0, 0], [100, 0]], { osmId: 1, roadClass: 2, widthM: 10 }),
      makeRoad([[0, 0], [0, 100]], { osmId: 2, roadClass: 3, widthM: 8 }),
    ]),
    grid,
    tileSize
  );

  // 2) X-junction
  assertJunctionInvariants(
    'X-junction',
    makeTile([
      makeRoad([[-120, 0], [0, 0], [120, 0]], { osmId: 10, roadClass: 2, widthM: 10 }),
      makeRoad([[0, -120], [0, 0], [0, 120]], { osmId: 11, roadClass: 3, widthM: 8 }),
    ]),
    grid,
    tileSize
  );

  // 3) Y-junction
  assertJunctionInvariants(
    'Y-junction',
    makeTile([
      makeRoad([[0, -100], [0, 0]], { osmId: 20, roadClass: 2, widthM: 10 }),
      makeRoad([[0, 0], [70, 70]], { osmId: 21, roadClass: 3, widthM: 8 }),
      makeRoad([[0, 0], [-70, 70]], { osmId: 22, roadClass: 3, widthM: 8 }),
    ]),
    grid,
    tileSize
  );

  // 4) 5-leg junction
  const legAngles = [0, 1.25, 2.5, 3.75, 5.0];
  assertJunctionInvariants(
    '5-leg-junction',
    makeTile(
      legAngles.map((a, i) =>
        makeRoad([[0, 0], [Math.cos(a) * 110, Math.sin(a) * 110]], {
          osmId: 30 + i,
          roadClass: i % 2 === 0 ? 2 : 3,
          widthM: i % 2 === 0 ? 10 : 7,
        })
      )
    ),
    grid,
    tileSize
  );

  // 5) Through-road passing through an interior junction vertex
  const throughBundle = assertJunctionInvariants(
    'through-road-interior',
    makeTile([
      makeRoad([[-140, 0], [-40, 0], [0, 0], [40, 0], [140, 0]], {
        osmId: 40,
        roadClass: 1,
        widthM: 12,
      }),
      makeRoad([[0, -100], [0, 0]], { osmId: 41, roadClass: 3, widthM: 7 }),
      makeRoad([[0, 0], [0, 100]], { osmId: 42, roadClass: 3, widthM: 7 }),
    ]),
    grid,
    tileSize
  );
  assert.equal(throughBundle.junctions!.length, 1);
  assert.equal(throughBundle.junctions![0].legs.length, 4);

  // 6) Dual carriageway clustered into ONE junction (< 0.6 * (w1 + w2))
  // Two nodes 8 m apart with width 10 m each -> threshold = 0.6 * 20 = 12 m > 8 m
  const dualBundle = assertJunctionInvariants(
    'dual-carriageway-cluster',
    makeTile([
      makeRoad([[-120, -4], [0, -4], [120, -4]], { osmId: 50, roadClass: 1, widthM: 10, oneway: 1 }),
      makeRoad([[120, 4], [0, 4], [-120, 4]], { osmId: 51, roadClass: 1, widthM: 10, oneway: 1 }),
      makeRoad([[0, -100], [0, -4], [0, 4], [0, 100]], { osmId: 52, roadClass: 2, widthM: 10 }),
    ]),
    grid,
    tileSize
  );
  assert.equal(dualBundle.junctions!.length, 1, 'dual carriageway nodes should cluster into 1 junction');

  // 7) Roundabout (4 T-junctions around a 36 m radius ring)
  const r = 36;
  const ringPts: Array<[number, number]> = [];
  for (let k = 0; k <= 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    ringPts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const rbBundle = assertJunctionInvariants(
    'roundabout',
    makeTile([
      makeRoad(ringPts, { osmId: 60, roadClass: 2, widthM: 8, oneway: 1 }),
      makeRoad([[r, 0], [140, 0]], { osmId: 61, roadClass: 2, widthM: 8 }),
      makeRoad([[0, r], [0, 140]], { osmId: 62, roadClass: 2, widthM: 8 }),
      makeRoad([[-r, 0], [-140, 0]], { osmId: 63, roadClass: 2, widthM: 8 }),
      makeRoad([[0, -r], [0, -140]], { osmId: 64, roadClass: 2, widthM: 8 }),
    ]),
    grid,
    tileSize
  );
  assert.equal(rbBundle.junctions!.length, 4, 'roundabout should form 4 T-junctions around ring');
});

test('Terrain grading (-2 cm), markings (signals/crossings outside poly), curved sidewalks, and <= 8% transition slope', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Sloped hill to exercise smoothstep transition & slope cap
  const grid = makeHeightGrid(N, tileSize, (x, z) => 140 + Math.sin(x * 0.025) * 4 + z * 0.02);

  const tile = makeTile(
    [
      makeRoad([[-140, 0], [0, 0], [140, 0]], { osmId: 100, roadClass: 2, widthM: 10 }),
      makeRoad([[0, -140], [0, 0], [0, 140]], { osmId: 101, roadClass: 3, widthM: 8 }),
    ],
    {
      trafficSignals: [[8, 8]],
      crossings: [[12, 0]],
    }
  );

  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);
  assert.ok(bundle.junctions && bundle.junctions.length === 1);
  const j = bundle.junctions[0];

  // Terrain directly under junction center is graded >= 1.5 cm below surfaceY (target: -2 cm)
  const midIdx = Math.floor(N / 2) * N + Math.floor(N / 2);
  assert.ok(
    bundle.gradedHeightsY[midIdx] <= j.surfaceY - JUNCTION_TERRAIN_SINK_M + 0.015,
    `graded terrain ${bundle.gradedHeightsY[midIdx].toFixed(4)} not sunk beneath surfaceY ${j.surfaceY.toFixed(4)}`
  );

  // Stop lines & zebra crosswalks exist and sit strictly outside the junction polygon
  assert.ok(bundle.roadMarkings && bundle.roadMarkings.positions.length > 0, 'expected road markings');
  assertAllMarkingsOutsideJunctions(bundle.roadMarkings, bundle.junctions);

  // Sidewalks exist (curved corner sidewalks + leg sidewalks) and stay outside junction interiors
  assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0, 'expected curved sidewalks');

  // Verify debug wireframe data emitted for "Ver cruces"
  assert.ok(bundle.junctionDebug && bundle.junctionDebug.polygonLines.length > 0);
  assert.ok(bundle.junctionDebug.cutPointMarkers.length > 0);

  // Verify transition slope cap (<= 8%) via direct transition check on synthetic profiles
  const graph = buildSyntheticGraphFromRoads(tile.renderRoads, tile.centerX, tile.centerZ, grid.heightBase);
  const net = computeTileJunctionNetwork(graph, tile.renderRoads, tile.centerX, tile.centerZ, tileSize, grid, ROAD_UNIFIED_Y_OFFSET_M);
  const runs = splitAndTrimRoadsAtJunctions(tile.renderRoads, net);
  assert.ok(runs.length >= 4);

  const syntheticProfiles = runs.map((run) => {
    const pts = run.road.ptsDm;
    const x0 = pts[0] * 0.1, z0 = pts[1] * 0.1;
    const x1 = pts[pts.length - 2] * 0.1, z1 = pts[pts.length - 1] * 0.1;
    const steps = 20;
    const count = steps + 1;
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const zs = new Float32Array(count);
    const leftYs = new Float32Array(count);
    const rightYs = new Float32Array(count);
    const lOffX = new Float32Array(count);
    const lOffZ = new Float32Array(count);
    const rOffX = new Float32Array(count);
    const rOffZ = new Float32Array(count);
    const dists = new Float32Array(count);
    const totalLen = Math.hypot(x1 - x0, z1 - z0) || 1;
    const dirX = (x1 - x0) / totalLen;
    const dirZ = (z1 - z0) / totalLen;
    const halfW = run.road.widthM * 0.5;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      xs[i] = x0 + (x1 - x0) * t;
      zs[i] = z0 + (z1 - z0) * t;
      dists[i] = totalLen * t;
      // Deliberate 1.0 m vertical mismatch against junction surface to test slope clamping
      const baseY = j.surfaceY + (run.startJunction ? 1.0 : -1.0);
      ys[i] = baseY;
      leftYs[i] = baseY + 0.15;
      rightYs[i] = baseY - 0.15;
      lOffX[i] = dirZ * halfW;
      lOffZ[i] = -dirX * halfW;
      rOffX[i] = -dirZ * halfW;
      rOffZ[i] = dirX * halfW;
    }
    return {
      count,
      xs,
      zs,
      ys,
      leftYs,
      rightYs,
      lOffX,
      lOffZ,
      rOffX,
      rOffZ,
      dists,
      halfW,
      road: run.road,
    };
  });
  const bindings: ProfileEndpointBinding[] = runs.map((r) => ({
    startJunction: r.startJunction,
    startLeg: r.startLeg,
    endJunction: r.endJunction,
    endLeg: r.endLeg,
  }));
  applyJunctionTransitionsToProfiles(syntheticProfiles, bindings, () => {});
  for (const p of syntheticProfiles) {
    for (let i = 0; i < p.count - 1; i++) {
      const ds = p.dists[i + 1] - p.dists[i];
      if (ds < 0.25) continue;
      const slope = Math.abs(p.ys[i + 1] - p.ys[i]) / ds;
      assert.ok(
        slope <= JUNCTION_MAX_SLOPE + 0.015,
        `transition slope ${(slope * 100).toFixed(2)}% exceeds 8% budget`
      );
    }
  }
});

test('Determinism: neighbor order independence and identical junctions across shared tile border', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);

  const worldHeight = (wx: number, wz: number) => 140 + Math.sin(wx * 0.01) * 3 + Math.cos(wz * 0.012) * 2;
  const gA = makeHeightGrid(N, tileSize, (lx, lz) => worldHeight(lx, lz));
  const gB = makeHeightGrid(N, tileSize, (lx, lz) => worldHeight(lx + 500, lz));
  const gN = makeHeightGrid(N, tileSize, (lx, lz) => worldHeight(lx, lz - 500));
  const gS = makeHeightGrid(N, tileSize, (lx, lz) => worldHeight(lx, lz + 500));
  const gW = makeHeightGrid(N, tileSize, (lx, lz) => worldHeight(lx - 500, lz));

  // Shared road crossing right across the border between tile A (center 0,0) and tile B (center 500,0)
  const tileA = makeTile(
    [
      makeRoad([[150, 0], [250, 0]], { osmId: 1, roadClass: 2, widthM: 10 }),
      makeRoad([[250, -90], [250, 0], [250, 90]], { osmId: 2, roadClass: 3, widthM: 8 }),
    ],
    { tx: 0, tz: 0, centerX: 0, centerZ: 0 }
  );
  const tileB = makeTile(
    [
      makeRoad([[-250, 0], [-150, 0]], { osmId: 1, roadClass: 2, widthM: 10 }),
      makeRoad([[-250, -90], [-250, 0], [-250, 90]], { osmId: 2, roadClass: 3, widthM: 8 }),
    ],
    { tx: 1, tz: 0, centerX: 500, centerZ: 0 }
  );

  // Build global graph spanning both tiles
  const globalGraph = buildSyntheticGraphFromRoads(
    [
      makeRoad([[150, 0], [250, 0], [350, 0]], { osmId: 1, roadClass: 2, widthM: 10 }),
      makeRoad([[250, -90], [250, 0], [250, 90]], { osmId: 2, roadClass: 3, widthM: 8 }),
    ],
    0,
    0,
    1300
  );

  const nOrder1: NeighborHeightGrids = { north: gN, east: gB, south: gS, west: gW };
  const nOrder2: NeighborHeightGrids = { west: gW, south: gS, east: gB, north: gN };

  const b1 = buildTileNearGeometryBundle(tileA, gA, tileSize, spacing, nOrder1, globalGraph);
  const b2 = buildTileNearGeometryBundle(tileA, gA, tileSize, spacing, nOrder2, globalGraph);

  assert.ok(b1.roads && b2.roads);
  assert.deepEqual(b1.roads.positions, b2.roads.positions, 'road positions must be byte-identical');
  assert.deepEqual(b1.gradedHeightsY, b2.gradedHeightsY, 'graded terrain must be byte-identical');

  // Compare junction computed on tile A vs tile B across the shared border (world X = 250)
  const bOther = buildTileNearGeometryBundle(tileB, gB, tileSize, spacing, { west: gA }, globalGraph);
  assert.ok(bOther.intersections, 'border junction owner (tile B) must emit intersection mesh');
  const jA = b1.junctions![0];
  const jB = bOther.junctions![0];
  assert.ok(Math.abs(jA.surfaceY - jB.surfaceY) < 0.001, `border junction Y mismatch: ${jA.surfaceY} vs ${jB.surfaceY}`);
  assert.equal(jA.legs.length, jB.legs.length);
  assert.equal(jA.polyX.length, jB.polyX.length);
  for (let i = 0; i < jA.polyX.length; i++) {
    assert.ok(Math.abs((jA.polyX[i] + tileA.centerX) - (jB.polyX[i] + tileB.centerX)) < 1e-4);
    assert.ok(Math.abs((jA.polyZ[i] + tileA.centerZ) - (jB.polyZ[i] + tileB.centerZ)) < 1e-4);
  }
  // Ownership check: exactly one of the two tiles owns the border junction (no double rendering)
  assert.notEqual(jA.ownedByTile, jB.ownedByTile, 'border junction must be owned by exactly one tile');
});

test('Elevated bridge over ground junction stays isolated', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 140);

  const tile = makeTile([
    makeRoad([[-120, 0], [0, 0], [120, 0]], { osmId: 1, roadClass: 2, widthM: 10 }),
    makeRoad([[0, -120], [0, 0], [0, 120]], { osmId: 2, roadClass: 3, widthM: 8 }),
    makeRoad([[-120, 0], [120, 0]], { osmId: 3, roadClass: 1, widthM: 10, bridge: true, layer: 1, yDm: [1480, 1480] }),
  ]);

  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);
  const sample = createRoadSurfaceSample();
  bundle.surfaceIndex.sampleWorldInPlace(0, 0, 148.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_BRIDGE);
  bundle.surfaceIndex.sampleWorldInPlace(0, 0, 140.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
});

test('Real baked Valle tiles: Caldas 9_63 & Medellin Centro 23_31 invariants and performance', async () => {
  const aburraDir = path.resolve(process.cwd(), 'public/maps/aburra');
  try {
    await fs.access(path.join(aburraDir, 'manifest.json'));
  } catch {
    return; // Skip if baked data not present
  }

  const makeDiskFetchBytes =
    (rootDir: string) =>
    async (url: string): Promise<Uint8Array> => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = await fs.readFile(path.join(rootDir, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    };

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    disableWorker: true,
    fetchBytes: makeDiskFetchBytes(aburraDir),
  });
  await streamer.init();
  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph();
  assert.ok(graph && graph.nodeCount > 0, 'expected real global graph.bin');

  const tileIds = [
    { id: '9_63', label: 'Caldas Parque Principal' },
    { id: '23_31', label: 'Medellin Centro (densest deg-4+)' },
  ];

  for (const { id, label } of tileIds) {
    const [tx, tz] = id.split('_').map(Number);
    const cx = manifest.gridOriginXZ.minX + (tx + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (tz + 0.5) * manifest.tileSize;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();

    const tile = streamer.getTile(id);
    const grid = streamer.getHeightGrid(id);
    assert.ok(tile && grid, `${label} (${id}): failed to load tile/height via TileStreamer`);
    const spacing = manifest.tileSize / (grid.samplesPerSide - 1);

    // Measure build with real global graph
    const t0 = performance.now();
    const bundle = buildTileNearGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph, undefined, null, 'clasico', false);
    const buildMs = performance.now() - t0;

    // Also build mid ring to ensure mid bundles never produce NaNs
    const midBundle = buildTileMidGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph, undefined, null, 'clasico', false);
    assert.ok(midBundle.terrain.positions.length > 0);

    const junctions = bundle.junctions ?? [];
    assert.ok(junctions.length > 0, `${label} (${id}): expected real junctions`);

    let selfIntersecting = 0;
    for (const j of junctions) {
      if (isPolygonSelfIntersecting(j.polyX, j.polyZ)) selfIntersecting++;
      assert.ok(Number.isFinite(j.surfaceY), `${label} (${id}): non-finite surfaceY`);
      assert.ok(j.triIndices.length >= 3, `${label} (${id}): empty triangulation`);
    }
    assert.equal(selfIntersecting, 0, `${label} (${id}): found ${selfIntersecting} self-intersecting junction polygons`);

    // Check NaNs in roads, intersections, markings, sidewalks
    for (const [name, g] of [
      ['roads', bundle.roads],
      ['intersections', bundle.intersections],
      ['roadMarkings', bundle.roadMarkings],
      ['sidewalks', bundle.sidewalks],
    ] as const) {
      if (!g) continue;
      for (let i = 0; i < g.positions.length; i++) {
        assert.ok(Number.isFinite(g.positions[i]), `${label} (${id}): NaN/Inf in ${name}`);
      }
    }

    // Check step <= 1 cm on owned junction leg mouths matched to road ribbon deck vertices
    let maxLegStep = 0;
    if (bundle.roads) {
      const pos = bundle.roads.positions;
      const nrm = bundle.roads.normals;
      const triCount = Math.floor(pos.length / 9);
      for (const j of junctions) {
        if (!j.ownedByTile) continue;
        for (const leg of j.legs) {
          for (let t = 0; t < triCount; t++) {
            const o = t * 9;
            if (nrm[o + 1] < 0.5 && nrm[o + 4] < 0.5 && nrm[o + 7] < 0.5) continue;
            for (let v = 0; v < 3; v++) {
              const vx = pos[o + v * 3];
              const vy = pos[o + v * 3 + 1];
              const vz = pos[o + v * 3 + 2];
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
    }
    assert.ok(
      maxLegStep < 0.01,
      `${label} (${id}): max leg-to-junction step ${(maxLegStep * 100).toFixed(2)} cm exceeds 1 cm`
    );

    const roadVerts = bundle.roads ? bundle.roads.positions.length / 3 : 0;
    const juncVerts = bundle.intersections ? bundle.intersections.positions.length / 3 : 0;
    const markVerts = bundle.roadMarkings ? bundle.roadMarkings.positions.length / 3 : 0;
    const totalBaseVerts =
      bundle.terrain.positions.length / 3 +
      roadVerts +
      (bundle.sidewalks ? bundle.sidewalks.positions.length / 3 : 0) +
      (bundle.walls ? bundle.walls.positions.length / 3 : 0) +
      (bundle.roofs ? bundle.roofs.positions.length / 3 : 0);
    const overheadPct = totalBaseVerts > 0 ? ((juncVerts + markVerts) / totalBaseVerts) * 100 : 0;

    console.log(
      `[roadJunctions bench] ${id} (${label}): junctions=${junctions.length} (owned=${junctions.filter((j) => j.ownedByTile).length}), buildMs=${buildMs.toFixed(1)} ms, juncVerts=${juncVerts}, markVerts=${markVerts}, roadVerts=${roadVerts}, overhead=${overheadPct.toFixed(1)}%, maxLegStep=${(maxLegStep * 100).toFixed(3)} cm, tx=${tx}, tz=${tz}`
    );
  }
});

test('Short block (> 12 m) between wide vehicular junctions never clusters together', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 140);
  // Two 4-way intersections at x = -7 and x = +7 (14 m apart > 12 m) with 12 m wide roads
  // (0.6 * (12 + 12) = 14.4 m would erroneously cluster without the 12 m cap).
  const roads = [
    makeRoad([[-100, 0], [-7, 0], [7, 0], [100, 0]], { osmId: 1, roadClass: 0, widthM: 12 }),
    makeRoad([[-7, -80], [-7, 0], [-7, 80]], { osmId: 2, roadClass: 0, widthM: 12 }),
    makeRoad([[7, -80], [7, 0], [7, 80]], { osmId: 3, roadClass: 0, widthM: 12 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  const net = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid);
  assert.equal(net.ownedJunctions.length, 2, 'two junctions 14 m apart must remain separate');
  for (const j of net.ownedJunctions) {
    assert.equal(j.nodeIds.length, 1);
    assert.ok(JUNCTION_MAX_CLUSTER_DIST_M <= 12.0);
  }
});

test('Pedestrian ways (roadClass 5) never create junction legs, sit 4 cm lower, and clip out of roads/junctions', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 140);
  const roads = [
    makeRoad([[-80, 0], [0, 0], [80, 0]], { osmId: 1, roadClass: 2, widthM: 8 }),
    makeRoad([[0, -80], [0, 0], [0, 80]], { osmId: 2, roadClass: 3, widthM: 7 }),
    // Pedestrian path crossing both the junction center and a straight vehicular arm
    makeRoad([[-40, -40], [0, 0], [40, 40]], { osmId: 3, roadClass: 5, widthM: 2.5 }),
    makeRoad([[35, -35], [35, 0], [35, 35]], { osmId: 4, roadClass: 5, widthM: 2.5 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  // Pedestrian edges must still be kept out of junction topology without mutating vehicular graph edges
  const tile = makeTile(roads);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing, undefined, graph, undefined, null, 'clasico', false);
  const junctions = bundle.junctions ?? [];
  assert.equal(junctions.length, 1, 'only the single vehicular X-crossing should form a junction');
  assert.equal(junctions[0].legs.length, 4);
  for (const leg of junctions[0].legs) {
    assert.ok(leg.roadClass <= MAX_VEHICULAR_ROAD_CLASS, 'no pedestrian leg allowed in junction');
  }
  assert.ok(Math.abs(PEDESTRIAN_Y_OFFSET_M - (ROAD_UNIFIED_Y_OFFSET_M - 0.04)) < 1e-6);

  // Check emitted pedestrian triangles (vertex color tint 1.18 > 1.10) sit strictly outside junction and vehicular deck
  assert.ok(bundle.roads && bundle.roads.colors);
  const pos = bundle.roads.positions;
  const nrm = bundle.roads.normals;
  const col = bundle.roads.colors;
  const triCount = Math.floor(pos.length / 9);
  let pedTris = 0;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    if (nrm[o + 1] < 0.5 && nrm[o + 4] < 0.5 && nrm[o + 7] < 0.5) continue;
    if (col[o] < 1.10) continue;
    pedTris++;
    const mx = (pos[o] + pos[o + 3] + pos[o + 6]) / 3;
    const my = (pos[o + 1] + pos[o + 4] + pos[o + 7]) / 3;
    const mz = (pos[o + 2] + pos[o + 5] + pos[o + 8]) / 3;
    assert.ok(
      Math.abs(my - (140 + PEDESTRIAN_Y_OFFSET_M)) < 0.015,
      `pedestrian deck Y (${my.toFixed(3)}) must be at terrain + PEDESTRIAN_Y_OFFSET_M`
    );
    assert.ok(
      pointToPolygonSignedDistXZ(mx, mz, junctions[0].polyX, junctions[0].polyZ) >= -0.02,
      'pedestrian ribbon triangle must not sit inside junction polygon'
    );
    const dToEW = Math.sqrt(pointToSegmentDistSq(mx, mz, -80, 0, 80, 0));
    const dToNS = Math.sqrt(pointToSegmentDistSq(mx, mz, 0, -80, 0, 80));
    assert.ok(dToEW >= 4.0 - 0.05 && dToNS >= 3.5 - 0.05, 'pedestrian ribbon triangle must not overlap vehicular ribbon');
  }
  assert.ok(pedTris > 0, 'non-overlapping pedestrian path segments should still be rendered');
});

test('Real baked Valle acceptance criteria: 9_63 (Caldas Parque Principal) & 21_28 (Medellin Centro max junctions)', async () => {
  const aburraDir = path.resolve(process.cwd(), 'public/maps/aburra');
  try {
    await fs.access(path.join(aburraDir, 'manifest.json'));
  } catch {
    return;
  }

  const fetchBytes = async (url: string): Promise<Uint8Array> => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = await fs.readFile(path.join(aburraDir, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    disableWorker: true,
    fetchBytes,
  });
  await streamer.init();
  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph()!;

  const polyArea = (px: ReadonlyArray<number>, pz: ReadonlyArray<number>): number => {
    let a = 0;
    for (let i = 0; i < px.length; i++) {
      const j = (i + 1) % px.length;
      a += px[i] * pz[j] - px[j] * pz[i];
    }
    return Math.abs(a) * 0.5;
  };

  for (const { id, label } of [
    { id: '9_63', label: 'Caldas Parque Principal' },
    { id: '21_28', label: 'Medellin Centro (max vehicular junctions)' },
  ]) {
    const [tx, tz] = id.split('_').map(Number);
    const cx = manifest.gridOriginXZ.minX + (tx + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (tz + 0.5) * manifest.tileSize;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();

    const tile = streamer.getTile(id)!;
    const grid = streamer.getHeightGrid(id)!;
    const spacing = manifest.tileSize / (grid.samplesPerSide - 1);
    const bundle = buildTileNearGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph, undefined, null, 'clasico', false);
    const owned = (bundle.junctions ?? []).filter((j) => j.ownedByTile);

    let pedLegs = 0;
    let maxLegs = 0;
    let hulls = 0;
    let jArea = 0;
    let maxClusterDiam = 0;
    const trims: number[] = [];

    for (const j of owned) {
      assert.ok(!isPolygonSelfIntersecting(j.polyX, j.polyZ), `${label} (${id}): self-intersecting ${j.id}`);
      if (j.usedConvexHull) hulls++;
      if (j.legs.length > maxLegs) maxLegs = j.legs.length;
      for (const l of j.legs) {
        if (l.roadClass > MAX_VEHICULAR_ROAD_CLASS) pedLegs++;
        trims.push(l.trimDistM);
      }
      jArea += polyArea(j.polyX, j.polyZ);
      for (let a = 0; a < j.nodeIds.length; a++) {
        for (let b = a + 1; b < j.nodeIds.length; b++) {
          const d = Math.hypot(graph.x[j.nodeIds[a]] - graph.x[j.nodeIds[b]], graph.z[j.nodeIds[a]] - graph.z[j.nodeIds[b]]);
          if (d > maxClusterDiam) maxClusterDiam = d;
        }
      }
    }

    trims.sort((a, b) => a - b);
    const medTrim = trims[Math.floor(trims.length / 2)];
    const hullPct = (100 * hulls) / owned.length;

    let vehRoadArea = 0;
    const vehSegs: Array<{ ax: number; az: number; bx: number; bz: number; hw: number }> = [];
    for (const r of tile.renderRoads) {
      if (r.roadClass > MAX_VEHICULAR_ROAD_CLASS || r.tunnel || r.bridge) continue;
      const n = Math.floor(r.ptsDm.length / 2);
      for (let k = 0; k < n - 1; k++) {
        const ax = r.ptsDm[k * 2] * 0.1;
        const az = r.ptsDm[k * 2 + 1] * 0.1;
        const bx = r.ptsDm[(k + 1) * 2] * 0.1;
        const bz = r.ptsDm[(k + 1) * 2 + 1] * 0.1;
        vehRoadArea += Math.hypot(bx - ax, bz - az) * r.widthM;
        vehSegs.push({ ax, az, bx, bz, hw: r.widthM * 0.5 });
      }
    }
    const jAreaPct = (100 * jArea) / vehRoadArea;

    // Verify zero roadClass 5 ribbon triangles sit inside any junction polygon or on top of a vehicular ribbon
    let pedInJunc = 0;
    let pedOnVeh = 0;
    if (bundle.roads && bundle.roads.colors) {
      const p = bundle.roads.positions;
      const n = bundle.roads.normals;
      const c = bundle.roads.colors;
      const triCount = Math.floor(p.length / 9);
      for (let t = 0; t < triCount; t++) {
        const o = t * 9;
        if (n[o + 1] < 0.5 && n[o + 4] < 0.5 && n[o + 7] < 0.5) continue;
        if (c[o] < 1.10) continue; // Only roadClass 5 (tint 1.18)
        const mx = (p[o] + p[o + 3] + p[o + 6]) / 3;
        const mz = (p[o + 2] + p[o + 5] + p[o + 8]) / 3;
        for (const j of bundle.junctions ?? []) {
          if (mx >= j.minX && mx <= j.maxX && mz >= j.minZ && mz <= j.maxZ) {
            if (pointToPolygonSignedDistXZ(mx, mz, j.polyX, j.polyZ) < -0.02) {
              pedInJunc++;
              break;
            }
          }
        }
        for (const sg of vehSegs) {
          const thresh = Math.max(0, sg.hw - 0.05);
          if (pointToSegmentDistSq(mx, mz, sg.ax, sg.az, sg.bx, sg.bz) < thresh * thresh) {
            pedOnVeh++;
            break;
          }
        }
      }
    }

    assert.equal(pedLegs, 0, `${label} (${id}): expected 0 pedestrian legs, got ${pedLegs}`);
    assert.ok(maxLegs <= 6, `${label} (${id}): max legs ${maxLegs} exceeds 6`);
    assert.ok(hullPct < 5, `${label} (${id}): convex hull fallback ${hullPct.toFixed(1)}% >= 5%`);
    assert.ok(medTrim >= 3 && medTrim <= 10, `${label} (${id}): median trim ${medTrim.toFixed(2)} m outside [3, 10] m`);
    assert.ok(jAreaPct < 15, `${label} (${id}): junction area ${jAreaPct.toFixed(1)}% >= 15% of vehicular road area`);
    assert.ok(maxClusterDiam <= JUNCTION_MAX_CLUSTER_DIST_M + 1e-3, `${label} (${id}): cluster diameter ${maxClusterDiam.toFixed(2)} m > 12 m`);
    assert.equal(pedInJunc, 0, `${label} (${id}): ${pedInJunc} pedestrian triangles inside junction polygons`);
    assert.equal(pedOnVeh, 0, `${label} (${id}): ${pedOnVeh} pedestrian triangles overlapping vehicular ribbons`);
  }
});

test('Two-way terrain grading cuts AND fills beneath clearance, caps shoulder slope at 1:1.5, and uses MIN across overlapping footprints', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Valley / ridge profile: left side x < 0 is LOW (needs fill), right side x > 0 is HIGH (needs cut)
  const grid = makeHeightGrid(N, tileSize, (lx) => (lx < 0 ? 138 : 142));
  const road = makeRoad([[-80, 0], [80, 0]], { osmId: 1, roadClass: 2, widthM: 8 });
  const prof = buildConformedRoadProfile(road, grid, tileSize, false)!;
  // Pin road flat at y = 140 so left half needs +2 m fill and right half needs -2 m cut
  for (let k = 0; k < prof.count; k++) {
    prof.ys[k] = 140;
    prof.leftYs[k] = 140;
    prof.rightYs[k] = 140;
  }
  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, [prof], false, []);
  const maxAllowedCoreY = 140 - ROAD_TERRAIN_CLEARANCE_M;
  const half = tileSize * 0.5;
  const coreHalfW = prof.halfW + SIDEWALK_WIDTH_M + 0.5;

  // Check cut AND fill inside core, and locked border vertices
  let sawFill = false;
  let sawCut = false;
  for (let rz = 0; rz < N; rz++) {
    const gz = -half + rz * spacing;
    for (let cx = 0; cx < N; cx++) {
      const gx = -half + cx * spacing;
      const idx = rz * N + cx;
      if (cx === 0 || cx === N - 1 || rz === 0 || rz === N - 1) {
        assert.equal(graded[idx], grid.heightsY[idx], 'tile border must stay strictly untouched');
        continue;
      }
      if (Math.abs(gx) <= 60 && Math.abs(gz) <= coreHalfW) {
        assert.ok(
          graded[idx] <= maxAllowedCoreY + 1e-4,
          `core vertex (${gx.toFixed(1)}, ${gz.toFixed(1)}) ${graded[idx].toFixed(3)} exceeds ${maxAllowedCoreY.toFixed(3)}`
        );
        if (graded[idx] > grid.heightsY[idx] + 0.5) sawFill = true;
        if (graded[idx] < grid.heightsY[idx] - 0.5) sawCut = true;
      }
    }
  }
  assert.ok(sawFill, 'two-way grading must fill low terrain beneath targetY');
  assert.ok(sawCut, 'two-way grading must cut high terrain beneath targetY');

  // Check shoulder max slope <= 1:1.5 outside dilated footprint
  const dilatedHalfW = prof.halfW + SIDEWALK_WIDTH_M + spacing * Math.SQRT2;
  for (let rz = 1; rz < N - 1; rz++) {
    const gz = -half + rz * spacing;
    if (Math.abs(gz) <= dilatedHalfW) continue;
    const excess = Math.abs(gz) - dilatedHalfW;
    for (const gx of [-40, 40]) {
      const cx = Math.round((gx + half) / spacing);
      const idx = rz * N + cx;
      const slope = Math.abs(graded[idx] - maxAllowedCoreY) / excess;
      assert.ok(
        slope <= GRADING_MAX_SLOPE + 0.05,
        `shoulder slope ${slope.toFixed(3)} at x=${gx}, z=${gz.toFixed(1)} exceeds 1:1.5 (${GRADING_MAX_SLOPE.toFixed(3)})`
      );
    }
  }

  // Unified MIN rule: two parallel roads 16 m apart, one at y=140 and one at y=142
  // Their dilated footprints (halfW=3 + sw=2 + 5.66 = 10.66 m) overlap in the middle, so shared
  // vertices take MIN(surfaceY - clearance) rather than snapping to winner-take-all neighbors.
  const flatGrid = makeHeightGrid(N, tileSize, () => 139);
  const lowRoad = makeRoad([[-60, -8], [60, -8]], { osmId: 10, roadClass: 2, widthM: 6 });
  const highRoad = makeRoad([[-60, 8], [60, 8]], { osmId: 11, roadClass: 2, widthM: 6 });
  const pLow = buildConformedRoadProfile(lowRoad, flatGrid, tileSize, false)!;
  const pHigh = buildConformedRoadProfile(highRoad, flatGrid, tileSize, false)!;
  for (let k = 0; k < pLow.count; k++) {
    pLow.ys[k] = 140; pLow.leftYs[k] = 140; pLow.rightYs[k] = 140;
  }
  for (let k = 0; k < pHigh.count; k++) {
    pHigh.ys[k] = 142; pHigh.leftYs[k] = 142; pHigh.rightYs[k] = 142;
  }
  const gradedPair = gradeTerrainHeightsUnderRoads(flatGrid.heightsY, N, tileSize, spacing, [pLow, pHigh], false, []);
  const cx0 = Math.round((0 + half) / spacing);
  const rzMid = Math.round((0 + half) / spacing);
  const rzLow = Math.round((-8 + half) / spacing);
  assert.ok(
    gradedPair[rzLow * N + cx0] <= 140 - ROAD_TERRAIN_CLEARANCE_M + 1e-4,
    'vertex under lower road must stay beneath lower road clearance'
  );
  assert.ok(
    gradedPair[rzMid * N + cx0] <= 140 - ROAD_TERRAIN_CLEARANCE_M + 1e-4,
    'overlapping dilated footprint vertex must take MIN of covering surfaces (never jump up to higher road)'
  );
});

test('Short segment (< 2 * SIDEWALK_WIDTH_M) omits straight sidewalk and links corners cleanly without crossing', () => {
  assert.equal(SIDEWALK_SKIRT_DROP_M, SIDEWALK_CURB_HEIGHT_M + 0.05);
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 140);
  // Two 4-way junctions separated by 13 m center-to-center (trimmed run < 2 * SIDEWALK_WIDTH_M = 4 m)
  const roads = [
    makeRoad([[-90, 0], [-6.5, 0], [6.5, 0], [90, 0]], { osmId: 1, roadClass: 2, widthM: 8 }),
    makeRoad([[-6.5, -70], [-6.5, 0], [-6.5, 70]], { osmId: 2, roadClass: 2, widthM: 8 }),
    makeRoad([[6.5, -70], [6.5, 0], [6.5, 70]], { osmId: 3, roadClass: 2, widthM: 8 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  const tile = makeTile(roads);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing, undefined, graph);
  assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0);
  const swPos = bundle.sidewalks.positions;
  const swNrm = bundle.sidewalks.normals;
  for (let t = 0; t < swPos.length; t += 9) {
    const ny = (swNrm[t + 1] + swNrm[t + 4] + swNrm[t + 7]) / 3;
    if (ny < 0.7) continue;
    const ax = swPos[t + 3] - swPos[t];
    const az = swPos[t + 5] - swPos[t + 2];
    const bx = swPos[t + 6] - swPos[t];
    const bz = swPos[t + 8] - swPos[t + 2];
    const crossY = az * bx - ax * bz;
    assert.ok(crossY > 0, `flipped/crossed sidewalk top triangle detected (crossY=${crossY})`);
  }
});

test('Real baked Valle terrain & sidewalks: 9_63 (Caldas) & 21_28 (Medellin Centro) and neighbor border continuity', async () => {
  const aburraDir = path.resolve(process.cwd(), 'public/maps/aburra');
  try {
    await fs.access(path.join(aburraDir, 'manifest.json'));
  } catch {
    return;
  }

  const fetchBytes = async (url: string): Promise<Uint8Array> => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = await fs.readFile(path.join(aburraDir, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };

  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    disableWorker: true,
    fetchBytes,
  });
  await streamer.init();
  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph()!;
  const tileSizeM = manifest.tileSize;

  const sampleBilinear = (h: Float32Array, N: number, lx: number, lz: number): number => {
    const u = Math.max(0, Math.min(N - 1, ((lx + tileSizeM * 0.5) / tileSizeM) * (N - 1)));
    const v = Math.max(0, Math.min(N - 1, ((lz + tileSizeM * 0.5) / tileSizeM) * (N - 1)));
    const x0 = Math.min(N - 2, Math.floor(u));
    const z0 = Math.min(N - 2, Math.floor(v));
    const fx = u - x0;
    const fz = v - z0;
    const a = h[z0 * N + x0];
    const b = h[z0 * N + x0 + 1];
    const c = h[(z0 + 1) * N + x0];
    const d = h[(z0 + 1) * N + x0 + 1];
    return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
  };

  const isMonotonic = (xs: ReadonlyArray<number>, zs: ReadonlyArray<number>): boolean => {
    let sign = 0;
    for (let i = 0; i < xs.length - 2; i++) {
      const ax = xs[i + 1] - xs[i];
      const az = zs[i + 1] - zs[i];
      const bx = xs[i + 2] - xs[i + 1];
      const bz = zs[i + 2] - zs[i + 1];
      const cross = ax * bz - az * bx;
      if (Math.abs(cross) < 1e-6) continue;
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
    return true;
  };

  const ptInTriXZ = (px: number, pz: number, tr: ReadonlyArray<number>): boolean => {
    const [x0, z0, x1, z1, x2, z2] = tr;
    const d1 = (px - x1) * (z0 - z1) - (x0 - x1) * (pz - z1);
    const d2 = (px - x2) * (z1 - z2) - (x1 - x2) * (pz - z2);
    const d3 = (px - x0) * (z2 - z0) - (x2 - x0) * (pz - z0);
    return !((d1 < -1e-4 || d2 < -1e-4 || d3 < -1e-4) && (d1 > 1e-4 || d2 > 1e-4 || d3 > 1e-4));
  };

  const pct = (sorted: ReadonlyArray<number>, p: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

  const swP90Max: Record<string, number> = {
    // Under MIN-over-dilated-footprint grading (5.66 m band + downward cross-slope extrapolation),
    // terrain sits below the lowest nearby surface so sidewalks hover slightly higher above graded terrain
    // while remaining pinned to the exact road edge + 0.14 m curb.
    '9_63': 1.25,
    '21_28': 1.75,
  };

  let graded9_63: Float32Array | null = null;
  let N9_63 = 0;

  for (const { id, label } of [
    { id: '9_63', label: 'Caldas Parque Principal' },
    { id: '21_28', label: 'Medellin Centro (max vehicular junctions)' },
  ]) {
    const [tx, tz] = id.split('_').map(Number);
    const cx = manifest.gridOriginXZ.minX + (tx + 0.5) * tileSizeM;
    const cz = manifest.gridOriginXZ.minZ + (tz + 0.5) * tileSizeM;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();

    const tile = streamer.getTile(id)!;
    const grid = streamer.getHeightGrid(id)!;
    const spacing = tileSizeM / (grid.samplesPerSide - 1);
    const bundle = buildTileNearGeometryBundle(tile, grid, tileSizeM, spacing, undefined, graph, undefined, null, 'clasico', false);
    const gh = bundle.gradedHeightsY!;
    const N = grid.samplesPerSide;
    if (id === '9_63') {
      graded9_63 = gh;
      N9_63 = N;
    }

    // Road deck height over gradedHeightsY (exclude pedestrian ways)
    const rPos = bundle.roads!.positions;
    const rNrm = bundle.roads!.normals;
    const rCol = bundle.roads!.colors!;
    const roadDiffs: number[] = [];
    const vehTris: Array<number[]> = [];
    for (let t = 0; t < rPos.length; t += 9) {
      if ((rNrm[t + 1] + rNrm[t + 4] + rNrm[t + 7]) / 3 < 0.7) continue;
      if (rCol[t] > 1.10) continue;
      const mx = (rPos[t] + rPos[t + 3] + rPos[t + 6]) / 3;
      const my = (rPos[t + 1] + rPos[t + 4] + rPos[t + 7]) / 3;
      const mz = (rPos[t + 2] + rPos[t + 5] + rPos[t + 8]) / 3;
      roadDiffs.push(my - sampleBilinear(gh, N, mx, mz));
      vehTris.push([rPos[t], rPos[t + 2], rPos[t + 3], rPos[t + 5], rPos[t + 6], rPos[t + 8]]);
    }
    roadDiffs.sort((a, b) => a - b);
    assert.ok(pct(roadDiffs, 0.1) >= 0.02, `${label} (${id}): road p10 ${pct(roadDiffs, 0.1).toFixed(3)} < 0.02 m (terrain clipping)`);
    assert.ok(pct(roadDiffs, 0.5) <= 0.65, `${label} (${id}): road median ${pct(roadDiffs, 0.5).toFixed(3)} > 0.65 m`);
    assert.ok(pct(roadDiffs, 0.9) <= 1.50, `${label} (${id}): road p90 ${pct(roadDiffs, 0.9).toFixed(3)} > 1.50 m`);

    // Sidewalk deck height, orientation, and overlap checks
    const swPos = bundle.sidewalks!.positions;
    const swNrm = bundle.sidewalks!.normals;
    const swDiffs: number[] = [];
    const swCenters: Array<[number, number]> = [];
    let flippedSwTris = 0;
    let swInJunc = 0;
    let swOnRoad = 0;
    for (let t = 0; t < swPos.length; t += 9) {
      if ((swNrm[t + 1] + swNrm[t + 4] + swNrm[t + 7]) / 3 < 0.7) continue;
      const ax = swPos[t + 3] - swPos[t];
      const az = swPos[t + 5] - swPos[t + 2];
      const bx = swPos[t + 6] - swPos[t];
      const bz = swPos[t + 8] - swPos[t + 2];
      if (az * bx - ax * bz <= 0) flippedSwTris++;
      const mx = (swPos[t] + swPos[t + 3] + swPos[t + 6]) / 3;
      const my = (swPos[t + 1] + swPos[t + 4] + swPos[t + 7]) / 3;
      const mz = (swPos[t + 2] + swPos[t + 5] + swPos[t + 8]) / 3;
      swDiffs.push(my - sampleBilinear(gh, N, mx, mz));
      swCenters.push([mx, mz]);

      for (const j of bundle.junctions ?? []) {
        if (mx >= j.minX && mx <= j.maxX && mz >= j.minZ && mz <= j.maxZ) {
          if (pointToPolygonSignedDistXZ(mx, mz, j.polyX, j.polyZ) < -0.02) {
            swInJunc++;
            break;
          }
        }
      }
      for (const tr of vehTris) {
        const minX = Math.min(tr[0], tr[2], tr[4]);
        const maxX = Math.max(tr[0], tr[2], tr[4]);
        const minZ = Math.min(tr[1], tr[3], tr[5]);
        const maxZ = Math.max(tr[1], tr[3], tr[5]);
        if (mx >= minX && mx <= maxX && mz >= minZ && mz <= maxZ && ptInTriXZ(mx, mz, tr)) {
          swOnRoad++;
          break;
        }
      }
    }
    swDiffs.sort((a, b) => a - b);
    assert.ok(
      pct(swDiffs, 0.1) >= 0.05,
      `${label} (${id}): sidewalk p10 ${pct(swDiffs, 0.1).toFixed(3)} < 0.05 m (terrain clipping)`
    );
    assert.ok(
      pct(swDiffs, 0.5) <= 0.85,
      `${label} (${id}): sidewalk median ${pct(swDiffs, 0.5).toFixed(3)} > 0.85 m`
    );
    assert.ok(
      pct(swDiffs, 0.9) <= swP90Max[id],
      `${label} (${id}): sidewalk p90 ${pct(swDiffs, 0.9).toFixed(3)} > ${swP90Max[id].toFixed(2)} m`
    );
    assert.equal(flippedSwTris, 0, `${label} (${id}): ${flippedSwTris} flipped/crossed sidewalk triangles`);
    assert.equal(swInJunc, 0, `${label} (${id}): ${swInJunc} sidewalk triangles inside junction polygons`);
    assert.equal(swOnRoad, 0, `${label} (${id}): ${swOnRoad} sidewalk triangles overlapping vehicular roadways`);

    // Corner curves must be monotonic and corners < 160 deg must have continuous sidewalk unless blocked by another road/junction
    const owned = (bundle.junctions ?? []).filter((j) => j.ownedByTile);
    const deg160 = (160 * Math.PI) / 180;
    let nonMono = 0;
    let missingUnobstructed = 0;
    for (const j of owned) {
      for (const c of j.corners) {
        if (!isMonotonic(c.ptsX, c.ptsZ)) nonMono++;
        const legA = j.legs[c.legIndexA];
        const legB = j.legs[c.legIndexB];
        if (!legA || !legB) continue;
        let gap = legB.angle - legA.angle;
        while (gap <= 0) gap += Math.PI * 2;
        while (gap > Math.PI * 2) gap -= Math.PI * 2;
        if (gap >= deg160) continue;
        const mid = Math.floor(c.ptsX.length / 2);
        const px = c.ptsX[mid] + c.outNX[mid] * 0.5;
        const pz = c.ptsZ[mid] + c.outNZ[mid] * 0.5;
        const hasSw = swCenters.some(([mx, mz]) => Math.hypot(mx - px, mz - pz) < SIDEWALK_WIDTH_M + 0.8);
        if (!hasSw) {
          const qx = c.ptsX[mid] + c.outNX[mid] * 0.3;
          const qz = c.ptsZ[mid] + c.outNZ[mid] * 0.3;
          const inJ = (bundle.junctions ?? []).some(
            (jj) =>
              qx >= jj.minX &&
              qx <= jj.maxX &&
              qz >= jj.minZ &&
              qz <= jj.maxZ &&
              pointToPolygonSignedDistXZ(qx, qz, jj.polyX, jj.polyZ) < -0.02
          );
          const onR = vehTris.some((tr) => ptInTriXZ(qx, qz, tr));
          if (!inJ && !onR) missingUnobstructed++;
        }
      }
    }
    assert.equal(nonMono, 0, `${label} (${id}): ${nonMono} non-monotonic corner curves`);
    assert.equal(missingUnobstructed, 0, `${label} (${id}): ${missingUnobstructed} unobstructed corners (< 160 deg) missing sidewalk`);
  }

  // Neighboring tiles 9_63 (east edge) and 10_63 (west edge) must match exactly on graded terrain border
  const cxEast = manifest.gridOriginXZ.minX + (10 + 0.5) * tileSizeM;
  const czEast = manifest.gridOriginXZ.minZ + (63 + 0.5) * tileSizeM;
  streamer.update(cxEast, czEast, 0, 0, false);
  await streamer.waitForIdle();
  const tileEast = streamer.getTile('10_63')!;
  const gridEast = streamer.getHeightGrid('10_63')!;
  const bundleEast = buildTileNearGeometryBundle(
    tileEast,
    gridEast,
    tileSizeM,
    tileSizeM / (gridEast.samplesPerSide - 1),
    undefined,
    graph,
    undefined,
    null,
    'clasico',
    false
  );
  const gradedEast = bundleEast.gradedHeightsY!;
  let maxBorderDiff = 0;
  for (let rz = 0; rz < N9_63; rz++) {
    const d = Math.abs(graded9_63![rz * N9_63 + (N9_63 - 1)] - gradedEast[rz * N9_63 + 0]);
    if (d > maxBorderDiff) maxBorderDiff = d;
  }
  assert.equal(maxBorderDiff, 0, `shared graded border 9_63 east vs 10_63 west differs by ${maxBorderDiff} m`);
});

test('absorbInternalDeg2Chains absorbs internal degree-2 curve node in clustered junctions without changing classic mode', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 140);
  // Two degree-3 junctions at (-4.5, 0) and (+4.5, 0) connected by a degree-2 curvature vertex at (0, -0.6)
  // (chord = 9.0 m < 12 m cluster radius, so both degree-3 nodes cluster together).
  const roads = [
    makeRoad([[-60, 0], [-4.5, 0], [0, -0.6], [4.5, 0], [60, 0]], { osmId: 101, roadClass: 1, widthM: 10.5 }),
    makeRoad([[-4.5, 0], [-20, 45]], { osmId: 102, roadClass: 1, widthM: 7.0 }),
    makeRoad([[4.5, 0], [20, 45]], { osmId: 103, roadClass: 1, widthM: 7.0 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);

  // Classic (option omitted): keeps the leaked degree-2 vertex as a 5th bogus internal leg
  const classicNet = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid);
  assert.equal(classicNet.ownedJunctions.length, 1);
  assert.equal(classicNet.ownedJunctions[0].legs.length, 5, 'classic mode behavior must remain untouched');

  // Experimental (absorbInternalDeg2Chains: true): absorbs the intermediate deg-2 node and both internal edges
  const expNet = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid, undefined, undefined, undefined, undefined, {
    absorbInternalDeg2Chains: true,
  });
  assert.equal(expNet.ownedJunctions.length, 1);
  const j = expNet.ownedJunctions[0];
  assert.equal(j.legs.length, 4, `expected 4 clean external legs after absorbing internal deg-2 chain, got ${j.legs.length}`);
  assert.ok(j.prunedEdgeKeys && j.prunedEdgeKeys.size === 2, 'both internal edges of the deg-2 chain must be marked pruned');
  // Intermediate deg-2 vertex must map to the junction in nodeToJunction so splitAndTrim drops it cleanly
  const midNode = expNet.matcher.match(0, -0.6);
  assert.ok(midNode >= 0, 'intermediate deg-2 node must exist in graph');
  assert.equal(expNet.nodeToJunction.get(midNode), j, 'absorbed deg-2 node must map to owning junction');
  // Ensure no leg points inward to the cluster center with a short cut
  for (const leg of j.legs) {
    assert.ok(Math.hypot(leg.cutX - j.centerX, leg.cutZ - j.centerZ) >= 3.0, 'all surviving legs must exit the junction');
  }
});

test('absorbInternalDeg2Chains does not absorb long (> 18 m) degree-2 detours returning to the same cluster', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 140);
  // Two degree-3 nodes 7 m apart joined by a smooth circular degree-2 detour (~28 m path length > 18 m)
  // with 10 hops and turn angles < 25° so every intermediate vertex stays a non-candidate deg-2 node.
  const arcPts: [number, number][] = [[-3.5, 0]];
  const cx = 0;
  const cz = -5.5;
  const radius = Math.hypot(-3.5 - cx, 0 - cz); // ~6.52 m
  const startA = Math.atan2(0 - cz, -3.5 - cx);
  // Go clockwise through the negative-Z half (cz = -12) around to (3.5, 0)
  const endA = Math.atan2(0 - cz, 3.5 - cx);
  const sweep = (Math.PI * 2) - (startA - endA); // ~245° > 180° => arcLen ≈ 28 m
  const arcSteps = 10;
  for (let s = 1; s < arcSteps; s++) {
    const a = startA + (sweep * s) / arcSteps;
    arcPts.push([
      Math.round((cx + Math.cos(a) * radius) * 10) / 10,
      Math.round((cz + Math.sin(a) * radius) * 10) / 10,
    ]);
  }
  arcPts.push([3.5, 0]);
  const roads = [
    makeRoad([[-60, 0], [-3.5, 0]], { osmId: 201, roadClass: 1, widthM: 10.5 }),
    makeRoad([[3.5, 0], [60, 0]], { osmId: 202, roadClass: 1, widthM: 10.5 }),
    makeRoad(arcPts, { osmId: 203, roadClass: 1, widthM: 7.0 }),
    makeRoad([[-3.5, 0], [-10, 40]], { osmId: 204, roadClass: 1, widthM: 7.0 }),
    makeRoad([[3.5, 0], [10, 40]], { osmId: 205, roadClass: 1, widthM: 7.0 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  const net = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid, undefined, undefined, undefined, undefined, {
    absorbInternalDeg2Chains: true,
  });
  assert.equal(net.ownedJunctions.length, 1);
  // Both ends of the long (> 18 m) detour must remain external legs (not silently eaten)
  assert.equal(net.ownedJunctions[0].legs.length, 6, 'long (> 18 m) deg-2 loop must NOT be absorbed');
});

test('fixAcuteCollapseSegCross preserves separated leg mouths and prevents triangular sidewalk intrusion (experimental)', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 200);
  // Multi-leg junction with two genuinely crossing acute-fork legs (east ~10° and ~28°)
  // plus a well-separated adjacent south leg (~103°) whose right/left mouths are > 10 m apart.
  // The old bogus segCross check falsely collapsed the ~28° leg's right edge with the ~103° leg's left edge,
  // carving a concave notch into the junction that experimental sidewalks filled as a blocking triangle.
  const roads = [
    makeRoad([[-60, -10], [0, 0]], { osmId: 301, roadClass: 1, widthM: 9.0 }),
    makeRoad([[0, 0], [8, -45]], { osmId: 302, roadClass: 2, widthM: 7.0 }),
    makeRoad([[0, 0], [50, 9]], { osmId: 303, roadClass: 1, widthM: 9.0 }),
    makeRoad([[0, 0], [50, 26]], { osmId: 304, roadClass: 1, widthM: 7.0 }),
    makeRoad([[0, 0], [-14, 58]], { osmId: 305, roadClass: 2, widthM: 7.0 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);

  const classicNet = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid);
  const expNet = computeTileJunctionNetwork(
    graph,
    roads,
    0,
    0,
    tileSize,
    grid,
    undefined,
    undefined,
    undefined,
    undefined,
    { fixAcuteCollapseSegCross: true }
  );
  assert.equal(classicNet.ownedJunctions.length, 1);
  assert.equal(expNet.ownedJunctions.length, 1);
  const jExp = expNet.ownedJunctions[0];
  assert.equal(jExp.usedConvexHull, false);

  // Every leg's full mouth outer corners must remain on the experimental junction polygon boundary
  // when not genuinely overlapping its neighbor.
  const distToPoly = (px: number, pz: number, xs: number[], zs: number[]) => {
    let best = Infinity;
    for (let i = 0; i < xs.length; i++) {
      const k = (i + 1) % xs.length;
      const vx = xs[k] - xs[i];
      const vz = zs[k] - zs[i];
      const l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - xs[i]) * vx + (pz - zs[i]) * vz) / l2)) : 0;
      const d = Math.hypot(px - (xs[i] + vx * t), pz - (zs[i] + vz * t));
      if (d < best) best = d;
    }
    return best;
  };
  const leg28 = jExp.legs.find((l) => Math.abs(l.dirX - 0.88) < 0.08 && l.dirZ > 0.35)!;
  const legSouth = jExp.legs.find((l) => l.dirZ > 0.85)!;
  assert.ok(leg28 && legSouth, 'expected both the ~28° and south legs');
  assert.ok(
    distToPoly(leg28.rightX, leg28.rightZ, jExp.polyX, jExp.polyZ) < 0.05,
    `~28° leg right mouth corner must stay on junction boundary (got ${distToPoly(leg28.rightX, leg28.rightZ, jExp.polyX, jExp.polyZ).toFixed(2)} m)`
  );
  assert.ok(
    distToPoly(legSouth.leftX, legSouth.leftZ, jExp.polyX, jExp.polyZ) < 0.05,
    `south leg left mouth corner must stay on junction boundary (got ${distToPoly(legSouth.leftX, legSouth.leftZ, jExp.polyX, jExp.polyZ).toFixed(2)} m)`
  );

  // Full experimental bundle must emit zero sidewalk top triangles inside the junction polygon.
  const tile = makeTile(roads);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, 50, undefined, graph, undefined, null, 'clasico', false);
  const swPos = bundle.sidewalks?.positions;
  assert.ok(swPos && swPos.length > 0, 'expected experimental sidewalks');
  const pip = (x: number, z: number, xs: number[], zs: number[]) => {
    let inside = false;
    for (let i = 0, k = xs.length - 1; i < xs.length; k = i++) {
      if ((zs[i] > z) !== (zs[k] > z) && x < ((xs[k] - xs[i]) * (z - zs[i])) / (zs[k] - zs[i]) + xs[i]) {
        inside = !inside;
      }
    }
    return inside;
  };
  let insideTris = 0;
  for (let t = 0; t < swPos.length / 9; t++) {
    const i = t * 9;
    const x0 = swPos[i], y0 = swPos[i + 1], z0 = swPos[i + 2];
    const x1 = swPos[i + 3], y1 = swPos[i + 4], z1 = swPos[i + 5];
    const x2 = swPos[i + 6], y2 = swPos[i + 7], z2 = swPos[i + 8];
    const ny = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    const nlen = Math.hypot((y1 - y0) * (z2 - z0) - (z1 - z0) * (y2 - y0), ny, (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0));
    if (nlen < 1e-6 || Math.abs(ny / nlen) < 0.5) continue;
    const cx = (x0 + x1 + x2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    if (pip(cx, cz, jExp.polyX, jExp.polyZ)) insideTris++;
  }
  assert.equal(insideTris, 0, 'expected zero sidewalk triangles intruding into the junction');
});

test('fixAcuteCollapseSegCross preserves offset parallel carriageway mouths when innerGap > PI without self-intersection', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 200);
  // Two offset eastbound one-way legs (like dual carriageways entering parallel bridges) where
  // the southern leg exits farther east so its left mouth corner has a slightly smaller polar angle
  // around the junction center than the northern leg's right mouth corner (innerGap > PI, realSeg = false,
  // separated by > 5 m), plus an acute southern branch that genuinely overlaps the southern leg.
  const roads = [
    makeRoad([[-60, -8], [-10, -2]], { osmId: 401, roadClass: 1, widthM: 9.0 }),
    makeRoad([[-10, -2], [-4, 5]], { osmId: 407, roadClass: 1, widthM: 9.0 }),   // internal cluster connector (9.22 m)
    makeRoad([[-10, -2], [45, 8]], { osmId: 402, roadClass: 1, widthM: 9.0 }),   // northern carriageway
    makeRoad([[-4, 5], [50, 15]], { osmId: 403, roadClass: 1, widthM: 9.0 }),    // southern carriageway (offset east)
    makeRoad([[-4, 5], [45, 28]], { osmId: 404, roadClass: 1, widthM: 7.0 }),    // acute branch crossing 403
    makeRoad([[-10, -2], [-12, 48]], { osmId: 405, roadClass: 2, widthM: 7.0 }),
    makeRoad([[-10, -2], [-8, -50]], { osmId: 406, roadClass: 2, widthM: 7.0 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  const expNet = computeTileJunctionNetwork(
    graph,
    roads,
    0,
    0,
    tileSize,
    grid,
    undefined,
    undefined,
    undefined,
    undefined,
    { fixAcuteCollapseSegCross: true, absorbInternalDeg2Chains: true }
  );
  assert.equal(expNet.ownedJunctions.length, 1);
  const j = expNet.ownedJunctions[0];
  assert.equal(j.usedConvexHull, false);

  const distToPoly = (px: number, pz: number, xs: number[], zs: number[]) => {
    let best = Infinity;
    for (let i = 0; i < xs.length; i++) {
      const k = (i + 1) % xs.length;
      const vx = xs[k] - xs[i];
      const vz = zs[k] - zs[i];
      const l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - xs[i]) * vx + (pz - zs[i]) * vz) / l2)) : 0;
      best = Math.min(best, Math.hypot(px - (xs[i] + vx * t), pz - (zs[i] + vz * t)));
    }
    return best;
  };
  // Identify the two parallel eastbound legs (slope ~0.18, excluding the steeper acute southern branch ~0.47)
  const eastLegs = j.legs
    .filter((l) => l.dirX > 0.9 && Math.abs(l.dirZ / l.dirX) < 0.25)
    .sort((a, b) => a.cutZ - b.cutZ);
  assert.equal(eastLegs.length, 2, 'expected two parallel eastbound legs');
  const northLeg = eastLegs[0];
  const southLeg = eastLegs[1];
  assert.ok(
    distToPoly(northLeg.rightX, northLeg.rightZ, j.polyX, j.polyZ) < 0.05,
    `northern carriageway right corner must not collapse (got ${distToPoly(northLeg.rightX, northLeg.rightZ, j.polyX, j.polyZ).toFixed(2)} m)`
  );
  assert.ok(
    distToPoly(southLeg.leftX, southLeg.leftZ, j.polyX, j.polyZ) < 0.05,
    `southern carriageway left corner must not collapse (got ${distToPoly(southLeg.leftX, southLeg.leftZ, j.polyX, j.polyZ).toFixed(2)} m)`
  );
});

test('preserveBorderConnectedStubs keeps short cross-border leg on near-border synthetic junction', () => {
  const N = 101;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 120);
  // T-junction at (0, 247.9) only 2.1 m from the south tile border (z = 250).
  const roads = [
    makeRoad([[0, 200], [0, 247.9], [0, 250]], { osmId: 401, roadClass: 1, widthM: 7 }),
    makeRoad([[-40, 247.9], [0, 247.9]], { osmId: 402, roadClass: 3, widthM: 6 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);

  const withoutProtect = computeTileJunctionNetwork(
    graph, roads, 0, 0, tileSize, grid, ROAD_UNIFIED_Y_OFFSET_M, undefined, undefined, undefined,
    { pruneSyntheticStubs: true, skipStraightSameWidthDeg2: true }
  );
  const withProtect = computeTileJunctionNetwork(
    graph, roads, 0, 0, tileSize, grid, ROAD_UNIFIED_Y_OFFSET_M, undefined, undefined, undefined,
    { pruneSyntheticStubs: true, preserveBorderConnectedStubs: true, skipStraightSameWidthDeg2: true }
  );

  // Without protection, the 2.1 m border stub is pruned so the junction collapses into a 2-leg elbow.
  assert.equal(withoutProtect.ownedJunctions.length, 1);
  assert.equal(withoutProtect.ownedJunctions[0].legs.length, 2);
  // With preserveBorderConnectedStubs, the 3-leg junction and its south border leg are preserved.
  assert.equal(withProtect.ownedJunctions.length, 1);
  assert.equal(withProtect.ownedJunctions[0].legs.length, 3);
  assert.ok(
    withProtect.ownedJunctions[0].legs.some((l) => l.dirZ > 0.9),
    'expected south border-crossing leg to be preserved'
  );
});

test('adjacent acute-fork junctions separate cleanly without polygon overlap or exceeding cluster distance', () => {
  const N = 101;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, (x, z) => 120 - 0.05 * x + 0.03 * z);
  // Two degree-3/4 junctions ~15.5 m apart (> JUNCTION_MAX_CLUSTER_DIST_M = 12 m)
  // with an acute ~25 deg fork leaving the west junction directly toward the east junction.
  const roads = [
    makeRoad([[-60, 0], [0, 0], [15.5, 0.8], [60, 2.0]], { osmId: 901, roadClass: 3, widthM: 6 }),
    makeRoad([[-3, -45], [0, 0], [12, 48]], { osmId: 902, roadClass: 3, widthM: 6 }),
    makeRoad([[0, 0], [45, 22]], { osmId: 903, roadClass: 3, widthM: 6 }),
    makeRoad([[15.5, 0.8], [48, 46]], { osmId: 904, roadClass: 3, widthM: 6 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0);
  const net = computeTileJunctionNetwork(graph, roads, 0, 0, tileSize, grid, ROAD_UNIFIED_Y_OFFSET_M);
  const netRev = computeTileJunctionNetwork(graph, roads.slice().reverse(), 0, 0, tileSize, grid, ROAD_UNIFIED_Y_OFFSET_M);

  assert.equal(net.ownedJunctions.length, 2, 'adjacent junctions > 12 m apart must stay separate');
  assert.equal(netRev.ownedJunctions.length, 2);

  const [jA, jB] = net.ownedJunctions;
  assert.ok(!isPolygonSelfIntersecting(jA.polyX, jA.polyZ), `junction ${jA.id} must not self-intersect`);
  assert.ok(!isPolygonSelfIntersecting(jB.polyX, jB.polyZ), `junction ${jB.id} must not self-intersect`);

  // Check no proper edge crossing between jA and jB
  const segCross = (
    ax: number, az: number, bx: number, bz: number,
    cx: number, cz: number, dx: number, dz: number
  ) => {
    const d1x = bx - ax, d1z = bz - az;
    const d2x = dx - cx, d2z = dz - cz;
    const denom = d1x * d2z - d1z * d2x;
    if (Math.abs(denom) < 1e-9) return false;
    const acx = cx - ax, acz = cz - az;
    const t = (acx * d2z - acz * d2x) / denom;
    const u = (acx * d1z - acz * d1x) / denom;
    return t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4;
  };
  for (let i = 0; i < jA.polyX.length; i++) {
    const i1 = (i + 1) % jA.polyX.length;
    for (let j = 0; j < jB.polyX.length; j++) {
      const j1 = (j + 1) % jB.polyX.length;
      assert.ok(
        !segCross(jA.polyX[i], jA.polyZ[i], jA.polyX[i1], jA.polyZ[i1], jB.polyX[j], jB.polyZ[j], jB.polyX[j1], jB.polyZ[j1]),
        'adjacent junction polygon edges must not cross'
      );
    }
  }
  // Check deterministic trim regardless of road input order
  assert.equal(net.ownedJunctions.map((j) => j.legs.map((l) => l.trimDistM.toFixed(4)).join(',')).join('|'),
    netRev.ownedJunctions.map((j) => j.legs.map((l) => l.trimDistM.toFixed(4)).join(',')).join('|'));
});

test('emitRoadTopTriClippedAgainstJunctions clips overhanging road triangles cleanly and snaps seam Y', () => {
  const buf = makeFastLayerBuf(16);
  const junc = {
    id: 'j_foreign',
    isBridgeDeck: false,
    polyX: [0, 6, 6, 0],
    polyZ: [0, 0, 6, 6],
    minX: 0,
    maxX: 6,
    minZ: 0,
    maxZ: 6,
    centerX: 3,
    centerZ: 3,
    surfaceY: 100.0,
    planeSlopeX: 0.0,
    planeSlopeZ: 0.0,
  } as unknown as Parameters<typeof emitRoadTopTriClippedAgainstJunctions>[28] extends ReadonlyArray<infer T> | null | undefined ? T : never;

  // Triangle overlaps [0..4, 0..4] of j_foreign at y=100.05 (5 cm higher than junction)
  emitRoadTopTriClippedAgainstJunctions(
    buf,
    -4, 100.05, 0, 0, 1, 0, 0, 0,
    4, 100.05, 0, 0, 1, 0, 1, 0,
    -4, 100.05, 8, 0, 1, 0, 0, 1,
    1, 1, 1,
    [junc]
  );

  assert.ok(buf.vCount >= 3, 'outside portion of road triangle must still be emitted');
  const pos = buf.pos;
  for (let i = 0; i < buf.vCount * 3; i += 9) {
    const cx = (pos[i] + pos[i + 3] + pos[i + 6]) / 3;
    const cz = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
    assert.ok(
      pointToPolygonSignedDistXZ(cx, cz, junc.polyX, junc.polyZ) >= -0.01,
      `clipped road tri centroid (${cx.toFixed(2)}, ${cz.toFixed(2)}) must lie outside junction polygon`
    );
    for (let k = 0; k < 3; k++) {
      const vx = pos[i + k * 3];
      const vy = pos[i + k * 3 + 1];
      const vz = pos[i + k * 3 + 2];
      const d = pointToPolygonSignedDistXZ(vx, vz, junc.polyX, junc.polyZ);
      if (Math.abs(d) < 0.03) {
        assert.ok(Math.abs(vy - 100.0) < 0.005, `seam vertex y=${vy} must snap to junction plane 100.0`);
      }
    }
  }
});

test('trimOverlappingSameLayerCarriageways(smoothTrim) does not collapse a junction mouth via staggered-end extrapolation', () => {
  const sharedJ = {
    id: 'j_fork',
    centerX: -8,
    centerZ: 0,
    surfaceY: 470,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    corners: [],
    legs: [],
  };
  const legMain = { dirX: 1, dirZ: 0 };
  const legFork = { dirX: 0.87, dirZ: 0.49 };
  sharedJ.legs = [legMain, legFork] as never[];

  const makeProf = (osmId: number, xs: number[], zs: number[], halfW: number) => {
    const count = xs.length;
    const dists = new Float32Array(count);
    const lOffX = new Float32Array(count);
    const lOffZ = new Float32Array(count);
    const rOffX = new Float32Array(count);
    const rOffZ = new Float32Array(count);
    const perpX = new Float32Array(count);
    const perpZ = new Float32Array(count);
    const ys = new Float32Array(count).fill(470);
    for (let k = 0; k < count; k++) {
      if (k > 0) dists[k] = dists[k - 1] + Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]);
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(count - 1, k + 1);
      const dx = xs[k1] - xs[k0];
      const dz = zs[k1] - zs[k0];
      const len = Math.hypot(dx, dz) || 1;
      const px = -dz / len;
      const pz = dx / len;
      perpX[k] = px;
      perpZ[k] = pz;
      lOffX[k] = px * halfW;
      lOffZ[k] = pz * halfW;
      rOffX[k] = -px * halfW;
      rOffZ[k] = -pz * halfW;
    }
    return {
      road: { osmId, roadClass: 3, widthM: halfW * 2, oneway: 0, name: '', bridge: false, tunnel: false, layer: 0, ptsDm: new Int32Array() },
      count,
      isBridge: false,
      halfW,
      xs: Float32Array.from(xs),
      ys,
      zs: Float32Array.from(zs),
      dists,
      perpX,
      perpZ,
      lOffX,
      lOffZ,
      rOffX,
      rOffZ,
      leftYs: ys.slice(),
      rightYs: ys.slice(),
    } as unknown as Parameters<typeof trimOverlappingSameLayerCarriageways>[0][number];
  };

  // Main road starts at x=-3.5 (mouth k=0 bound to sharedJ), fork starts further out at x=0 (leaving staggered gap)
  const pMain = makeProf(1, [-3.5, 0, 4, 8], [0, 0, 0, 0], 3.0);
  const pFork = makeProf(2, [0, 3.5, 7], [4.9, 6.9, 8.9], 3.0);
  const bindings = [
    { startJunction: sharedJ, startLeg: legMain, endJunction: null, endLeg: null },
    { startJunction: sharedJ, startLeg: legFork, endJunction: null, endLeg: null },
  ];

  trimOverlappingSameLayerCarriageways([pMain, pFork], bindings, null, 0.65, true, undefined, false);
  const lMouth = Math.hypot(pMain.lOffX[0], pMain.lOffZ[0]);
  const rMouth = Math.hypot(pMain.rOffX[0], pMain.rOffZ[0]);
  assert.ok(
    Math.abs(lMouth - 3.0) < 1e-3 && Math.abs(rMouth - 3.0) < 1e-3,
    `junction mouth at k=0 must keep full 3.0 m half-width, got L=${lMouth.toFixed(2)} R=${rMouth.toFixed(2)}`
  );
});

test('computeMultiJunctionPairHulls pairs co-level nearby junctions without swallowing L-corners, bridges, or distant nodes', () => {
  const mkJ = (id: string, cx: number, cz: number, y: number, r = 2.5, isBridgeDeck = false): ComputedJunction => {
    const polyX = [cx - r, cx + r, cx + r, cx - r];
    const polyZ = [cz - r, cz - r, cz + r, cz + r];
    return {
      id,
      nodeId: 0,
      centerX: cx,
      centerZ: cz,
      surfaceY: y,
      planeSlopeX: 0,
      planeSlopeZ: 0,
      polyX,
      polyZ,
      minX: cx - r,
      maxX: cx + r,
      minZ: cz - r,
      maxZ: cz + r,
      isBridgeDeck,
      legs: [],
      corners: [],
      hasTrafficSignal: false,
    } as unknown as ComputedJunction;
  };

  // L-shaped trio: A(0,0) - B(9,0) edge gap = 4.0m (paired); B(9,0) - C(9,9) edge gap = 4.0m (paired);
  // A-C edge gap = hypot(4,4) = 5.66m <= 6.5m! Use r=2, spacing=10 so A-C gap = hypot(6,6)=8.49m > 6.5m.
  const jA = mkJ('jA', 0, 0, 100, 2);
  const jB = mkJ('jB', 10, 0, 100, 2); // edge gap to A = 6.0m <= 6.5m
  const jC = mkJ('jC', 10, 10, 100.5, 2); // edge gap to B = 6.0m <= 6.5m; to A = 8.49m > 6.5m
  const jFar = mkJ('jFar', 35, 0, 100, 2);
  const jHigh = mkJ('jHigh', 0, 3, 104, 2); // |dy| = 4.0m > 1.5m
  const jBridge = mkJ('jBridge', 0, -3, 100, 2, true);

  const complex = computeMultiJunctionPairHulls([jA, jB, jC, jFar, jHigh, jBridge]);
  assert.equal(complex.hulls.length, 2, 'only A-B and B-C should pair');
  assert.ok(complex.pairedJunctionIds.has('jA'));
  assert.ok(complex.pairedJunctionIds.has('jB'));
  assert.ok(complex.pairedJunctionIds.has('jC'));
  assert.ok(!complex.pairedJunctionIds.has('jFar'));
  assert.ok(!complex.pairedJunctionIds.has('jHigh'));
  assert.ok(!complex.pairedJunctionIds.has('jBridge'));

  // Connector midpoints between A-B and B-C lie inside the hulls
  assert.ok(isPointInAnyMultiJunctionPairHull(5, 100, 0, complex.hulls));
  assert.ok(isPointInAnyMultiJunctionPairHull(10, 100.25, 5, complex.hulls));
  // Empty interior corner of the L at (1, 9) must stay outside
  assert.ok(!isPointInAnyMultiJunctionPairHull(1, 100.2, 9, complex.hulls));
  // Vertically separated point at same XZ as A-B connector must stay outside
  assert.ok(!isPointInAnyMultiJunctionPairHull(5, 104, 0, complex.hulls));
});

test('multi-junction complex suppresses road lines and crosswalk markings until roads clear the complex', () => {
  // Two 3-way junctions 11m apart at (0,0) and (11,0), plus a long exiting road past x=11 and x=0.
  const roads: RenderRoad[] = [
    // East-west arterial passing through both junctions (x=-60..70)
    makeRoad([[-60, 0], [0, 0], [11, 0], [70, 0]], { osmId: 100, roadClass: 3, widthM: 6 }),
    // North branch at x=0
    makeRoad([[0, 0], [0, -50]], { osmId: 101, roadClass: 3, widthM: 6 }),
    // South branch at x=11
    makeRoad([[11, 0], [11, 50]], { osmId: 102, roadClass: 3, widthM: 6 }),
  ];
  const tile = makeTile(roads, {
    crossings: [[5.5, 0], [1.5, 0], [9.5, 0]],
  });
  const grid = makeHeightGrid(26, 500, () => 100, 0);
  const graph = buildSyntheticGraphFromRoads(tile.renderRoads, tile.centerX, tile.centerZ, grid.heightBase);
  const bundle = buildTileNearGeometryBundle(tile, grid, 500, 20, {}, graph);

  // Confirm both junctions were created and paired
  const junctions = bundle.junctions ?? [];
  assert.equal(junctions.length, 2);
  const complex = computeMultiJunctionPairHulls(junctions);
  assert.equal(complex.pairedJunctionIds.size, 2);

  // Connector top triangles around x=[3..8], z=[-2..2] must be in intersections (plain), NEVER in roads (marked)
  const hasTopTriNear = (buf: RawNonIndexedGeometryData | null | undefined, x0: number, x1: number, z0: number, z1: number) => {
    if (!buf) return false;
    const p = buf.positions;
    for (let i = 0; i < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vz = p[i + 8] - p[i + 2];
      if (Math.abs(ux * vz - uz * vx) < 0.01) continue;
      const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
      const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
      if (mx >= x0 && mx <= x1 && mz >= z0 && mz <= z1) return true;
    }
    return false;
  };

  assert.ok(!hasTopTriNear(bundle.roads, 2, 9, -2, 2), 'connector between paired junctions must not have marked road triangles');
  assert.ok(hasTopTriNear(bundle.intersections, 2, 9, -2, 2), 'connector between paired junctions must render as unmarked asphalt');
  assert.ok(hasTopTriNear(bundle.roads, 30, 50, -3, 3), 'road outside the complex must retain marked asphalt');
  assert.ok(!hasTopTriNear(bundle.roadMarkings, 1, 10, -3, 3), 'no crosswalk/stop markings should emit inside the complex');
});

test('sharp degree-2 bends prioritize symmetric drivable circular fillets and clamp safely on short edges', () => {
  // 65° interior angle (115° turn), matching tile 10_66 road 1426629425 (w=4m, cls=4)
  const rad65 = (65 * Math.PI) / 180;
  const grid = makeHeightGrid(26, 500, () => 100, 0);

  const longBendRoad = makeRoad(
    [
      [50, 0],
      [0, 0],
      [Math.cos(rad65) * 50, Math.sin(rad65) * 50],
    ],
    { osmId: 9001, roadClass: 4, widthM: 4 }
  );
  const longGraph = buildSyntheticGraphFromRoads([longBendRoad], 0, 0, 0);
  const longNet = computeTileJunctionNetwork(
    longGraph,
    [longBendRoad],
    0,
    0,
    500,
    grid,
    ROAD_UNIFIED_Y_OFFSET_M
  );
  assert.equal(longNet.junctions.length, 1);
  const jLong = longNet.junctions[0];
  assert.equal(jLong.legs.length, 2);
  assert.equal(jLong.usedConvexHull, false);
  assert.ok(
    Math.abs(jLong.legs[0].trimDistM - jLong.legs[1].trimDistM) < 0.05,
    `expected symmetric trim, got ${jLong.legs[0].trimDistM.toFixed(2)} vs ${jLong.legs[1].trimDistM.toFixed(2)}`
  );
  const innerR = Math.min(...jLong.corners.map((c) => c.effectiveRadiusM));
  const outerR = Math.max(...jLong.corners.map((c) => c.effectiveRadiusM));
  assert.ok(innerR >= 3.9, `expected drivable inner curb radius >= 4m (Rc=6m), got ${innerR.toFixed(2)}m`);
  assert.ok(outerR >= 7.9, `expected outer curb radius >= 8m (Rc=6m), got ${outerR.toFixed(2)}m`);
  assert.ok(jLong.corners.every((c) => !c.isStraight && c.ptsX.length >= 5), 'both inner and outer curves must be smoothly sampled arcs');

  // Short-edge bend (one leg = 10m): must stay symmetric and never trim past 45% of the short leg
  const shortBendRoad = makeRoad(
    [
      [10, 0],
      [0, 0],
      [Math.cos(rad65) * 50, Math.sin(rad65) * 50],
    ],
    { osmId: 9002, roadClass: 4, widthM: 4 }
  );
  const shortGraph = buildSyntheticGraphFromRoads([shortBendRoad], 0, 0, 0);
  const shortNet = computeTileJunctionNetwork(
    shortGraph,
    [shortBendRoad],
    0,
    0,
    500,
    grid,
    ROAD_UNIFIED_Y_OFFSET_M
  );
  assert.equal(shortNet.junctions.length, 1);
  const jShort = shortNet.junctions[0];
  assert.equal(jShort.usedConvexHull, false);
  assert.ok(Math.abs(jShort.legs[0].trimDistM - jShort.legs[1].trimDistM) < 0.05);
  assert.ok(jShort.legs[0].trimDistM <= 4.55, `short leg must clamp to 45% of 10m, got ${jShort.legs[0].trimDistM.toFixed(2)}m`);
});

test('curved !jHasSw junction shoulders use shared mitered vertices with zero V-gaps and match road leg seams', () => {
  const rad65 = (65 * Math.PI) / 180;
  // Slightly depress terrain at the bend so the entire inner and outer shoulder skirt is emitted (> 5cm clearance)
  const grid = makeHeightGrid(51, 500, (x, z) => {
    const d = Math.hypot(x, z);
    return d < 40 ? 99.6 : 100.0;
  }, 0);
  const roads = [
    makeRoad(
      [
        [50, 0],
        [0, 0],
      ],
      { osmId: 9101, roadClass: 4, widthM: 4 }
    ),
    makeRoad(
      [
        [0, 0],
        [Math.cos(rad65) * 50, Math.sin(rad65) * 50],
      ],
      { osmId: 9102, roadClass: 4, widthM: 4 }
    ),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0, 0);
  const tile = makeTile(roads);
  const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, graph, undefined, null, 'clasico', false);
  const pos = bundle.intersections?.positions;
  const nrm = bundle.intersections?.normals;
  assert.ok(pos && nrm && pos.length > 0, 'expected cls=4 bend geometry in intersections buffer');

  // Collect all unique vertical drop-lip upper edges across the bend zone
  const edges: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[] = [];
  let badWinding = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const cx = (pos[i] + pos[i + 3] + pos[i + 6]) / 3;
    const cz = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
    if (Math.hypot(cx, cz) > 35) continue;
    const ny = (nrm[i + 1] + nrm[i + 4] + nrm[i + 7]) / 3;
    if (Math.abs(ny) > 0.5) {
      const ux = pos[i + 3] - pos[i];
      const uz = pos[i + 5] - pos[i + 2];
      const vx = pos[i + 6] - pos[i];
      const vz = pos[i + 8] - pos[i + 2];
      if (uz * vx - ux * vz <= 0) badWinding++;
      continue;
    }
    if (Math.abs(ny) >= 0.3) continue;
    const cols: { x: number; y: number; z: number }[] = [];
    for (let k = 0; k < 3; k++) {
      const x = pos[i + k * 3];
      const y = pos[i + k * 3 + 1];
      const z = pos[i + k * 3 + 2];
      const found = cols.find((c) => Math.hypot(c.x - x, c.z - z) < 0.005);
      if (found) found.y = Math.max(found.y, y);
      else cols.push({ x, y, z });
    }
    if (cols.length !== 2) continue;
    const key = cols.map((c) => `${c.x.toFixed(3)},${c.z.toFixed(3)}`).sort().join('|');
    if (
      edges.some(
        (ed) =>
          [`${ed.ax.toFixed(3)},${ed.az.toFixed(3)}`, `${ed.bx.toFixed(3)},${ed.bz.toFixed(3)}`]
            .sort()
            .join('|') === key
      )
    ) {
      continue;
    }
    edges.push({ ax: cols[0].x, ay: cols[0].y, az: cols[0].z, bx: cols[1].x, by: cols[1].y, bz: cols[1].z });
  }

  assert.ok(edges.length >= 16, `expected continuous vertical shoulder lip quads around bend, got ${edges.length}`);
  assert.equal(badWinding, 0, 'expected all flat deck/shoulder triangles to face upward');

  const pts: { x: number; z: number; ei: number }[] = [];
  edges.forEach((ed, ei) => {
    pts.push({ x: ed.ax, z: ed.az, ei });
    pts.push({ x: ed.bx, z: ed.bz, ei });
  });
  const gaps: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    let bestD = Infinity;
    let bestJ = -1;
    for (let j = 0; j < pts.length; j++) {
      if (pts[i].ei === pts[j].ei) continue;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
      if (d < bestD) {
        bestD = d;
        bestJ = j;
      }
    }
    if (bestJ > i && bestD > 0.002 && bestD < 0.25) {
      gaps.push(`${(bestD * 100).toFixed(2)}cm`);
    }
  }
  assert.deepEqual(gaps, [], `expected zero shoulder V-gaps or seam steps, found: ${gaps.join(', ')}`);
});

test('narrow enclosed triangular pocket holes inside co-level 3-junction loops are filled flush with asphalt', () => {
  const grid = makeHeightGrid(51, 500, () => 458.5, 0);
  // Tight 3-junction triangle reproducing the Caldas Parque Principal corner geometry:
  // three co-level one-way streets (~15–24 m apart) leaving a narrow ~3 m² triangular void.
  const roads = [
    makeRoad([[192.0, 110.0], [192.0, 133.4]], { osmId: 9201, roadClass: 3, widthM: 6 }),
    makeRoad([[160.0, 148.0], [182.3, 145.7]], { osmId: 9202, roadClass: 2, widthM: 8 }),
    makeRoad([[202.2, 155.4], [228.0, 154.0]], { osmId: 9203, roadClass: 2, widthM: 8 }),
    makeRoad([[202.2, 155.4], [203.0, 182.0]], { osmId: 9204, roadClass: 3, widthM: 6 }),
    makeRoad([[192.0, 133.4], [193.5, 140.5], [196.0, 146.9], [202.2, 155.4]], { osmId: 9205, roadClass: 3, widthM: 6 }),
    makeRoad([[192.0, 133.4], [189.6, 139.0], [187.1, 141.7], [182.3, 145.7]], { osmId: 9206, roadClass: 3, widthM: 6 }),
    makeRoad([[202.2, 155.4], [192.3, 149.1], [188.0, 147.1], [182.3, 145.7]], { osmId: 9207, roadClass: 2, widthM: 8 }),
  ];
  const graph = buildSyntheticGraphFromRoads(roads, 0, 0, 0);
  const tile = makeTile(roads);
  const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, graph, undefined, null, 'clasico', false);
  const buffers = [bundle.roads?.positions, bundle.intersections?.positions];

  const ptInTri = (px: number, pz: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => {
    const s1 = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
    const s2 = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
    const s3 = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
    return !((s1 < -1e-6 || s2 < -1e-6 || s3 < -1e-6) && (s1 > 1e-6 || s2 > 1e-6 || s3 > 1e-6));
  };
  const covered = (x: number, z: number) => {
    for (const p of buffers) {
      if (!p) continue;
      for (let i = 0; i < p.length; i += 9) {
        if (Math.min(p[i], p[i + 3], p[i + 6]) > x || Math.max(p[i], p[i + 3], p[i + 6]) < x) continue;
        if (Math.min(p[i + 2], p[i + 5], p[i + 8]) > z || Math.max(p[i + 2], p[i + 5], p[i + 8]) < z) continue;
        if (ptInTri(x, z, p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8])) return true;
      }
    }
    return false;
  };

  let holeSamples = 0;
  for (let z = 140.5; z <= 146.5; z += 0.5) {
    for (let x = 186.5; x <= 195.5; x += 0.5) {
      if (!covered(x, z)) holeSamples++;
    }
  }
  assert.equal(holeSamples, 0, `expected zero uncovered asphalt holes inside 3-junction triangle, got ${holeSamples}`);

  // Also ensure upward winding for all flat triangles inside the complex
  const jPos = bundle.intersections?.positions;
  const jNrm = bundle.intersections?.normals;
  assert.ok(jPos && jNrm && jPos.length > 0);
  let badWinding = 0;
  for (let i = 0; i < jPos.length; i += 9) {
    const cx = (jPos[i] + jPos[i + 3] + jPos[i + 6]) / 3;
    const cz = (jPos[i + 2] + jPos[i + 5] + jPos[i + 8]) / 3;
    if (cx < 180 || cx > 205 || cz < 130 || cz > 160) continue;
    const ny = (jNrm[i + 1] + jNrm[i + 4] + jNrm[i + 7]) / 3;
    if (Math.abs(ny) < 0.5) continue;
    const ux = jPos[i + 3] - jPos[i];
    const uz = jPos[i + 5] - jPos[i + 2];
    const vx = jPos[i + 6] - jPos[i];
    const vz = jPos[i + 8] - jPos[i + 2];
    if (uz * vx - ux * vz <= 0) badWinding++;
  }
  assert.equal(badWinding, 0, 'expected all flat asphalt triangles inside the complex to face upward');
});

