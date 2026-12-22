import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  buildTileNearGeometryBundle,
  buildTileMidGeometryBundle,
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
import {
  JUNCTION_MAX_CLUSTER_DIST_M,
  JUNCTION_MAX_SLOPE,
  JUNCTION_TERRAIN_SINK_M,
  MAX_VEHICULAR_ROAD_CLASS,
  PEDESTRIAN_Y_OFFSET_M,
  ROAD_UNIFIED_Y_OFFSET_M,
  applyJunctionTransitionsToProfiles,
  buildSyntheticGraphFromRoads,
  computeTileJunctionNetwork,
  isPointInAnyJunctionPolygon,
  isPolygonSelfIntersecting,
  pointToPolygonSignedDistXZ,
  pointToSegmentDistSq,
  splitAndTrimRoadsAtJunctions,
  type ComputedJunction,
  type ProfileEndpointBinding,
} from './roadJunctions';
import { createRoadSurfaceSample, SURFACE_KIND_ASPHALT, SURFACE_KIND_BRIDGE } from './roadSurfaceIndex';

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
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSizeM, spacing, undefined, globalGraph);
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

  // All road ribbon deck vertices touching a junction mouth must share junction surfaceY within < 1 cm
  if (bundle.roads) {
    const pos = bundle.roads.positions;
    const nrm = bundle.roads.normals;
    const triCount = Math.floor(pos.length / 9);
    for (const j of junctions) {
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
              maxDy = Math.max(maxDy, Math.abs(vy - j.surfaceY));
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
    const bundle = buildTileNearGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph);
    const buildMs = performance.now() - t0;

    // Also build mid ring to ensure mid bundles never produce NaNs
    const midBundle = buildTileMidGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph);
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
                const dy = Math.abs(vy - j.surfaceY);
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
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing, undefined, graph);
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
    const bundle = buildTileNearGeometryBundle(tile, grid, manifest.tileSize, spacing, undefined, graph);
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
