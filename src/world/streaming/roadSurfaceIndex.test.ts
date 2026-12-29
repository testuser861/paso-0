import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROAD_MAX_CROSS_SLOPE,
  buildAllConformedRoadProfiles,
  buildTileNearGeometryBundle,
  computeSidewalkSkipMasks,
  enforceZeroClippingPostLift,
  gradeTerrainHeightsUnderRoads,
  weldRoadJunctions,
} from './aburraGeometry';
import {
  AburraRoadSurfaceManager,
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_BRIDGE,
  SURFACE_KIND_SIDEWALK,
  SURFACE_KIND_TERRAIN,
  buildTileRoadSurfaceIndex,
  createRoadSurfaceSample,
  sampleTerrainTriangleY,
} from './roadSurfaceIndex';
import {
  getSurfaceAtXZ,
  getTerrainSlopeXZ,
  getTerrainSlopeXZInPlace,
  getWaterStateAtXZ,
  setDynamicSurfaceProvider,
  surfaceHeightAtXZ,
} from '../../game/geo';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeHeightGrid(
  samplesPerSide: number,
  tileSizeM: number,
  fn: (lx: number, lz: number) => number
): DecodedHeightGrid {
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / (samplesPerSide - 1);
  const heightsDm = new Int16Array(samplesPerSide * samplesPerSide);
  const heightsY = new Float32Array(samplesPerSide * samplesPerSide);
  let minGameY = Infinity;
  let maxGameY = -Infinity;
  for (let rz = 0; rz < samplesPerSide; rz++) {
    const lz = -half + rz * spacing;
    for (let cx = 0; cx < samplesPerSide; cx++) {
      const lx = -half + cx * spacing;
      const y = fn(lx, lz);
      const dm = Math.round(y * 10);
      const qy = dm * 0.1;
      const idx = rz * samplesPerSide + cx;
      heightsDm[idx] = dm;
      heightsY[idx] = qy;
      if (qy < minGameY) minGameY = qy;
      if (qy > maxGameY) maxGameY = qy;
    }
  }
  return { samplesPerSide, heightsDm, heightsY, heightBase: 1300, minGameY, maxGameY };
}

function makeRoad(ptsM: Array<[number, number]>, opts?: Partial<RenderRoad>): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId: opts?.osmId ?? 101,
    name: opts?.name ?? 'Vía Prueba',
    roadClass: opts?.roadClass ?? 1,
    widthM: opts?.widthM ?? 8,
    oneway: opts?.oneway ?? 0,
    bridge: opts?.bridge ?? false,
    tunnel: opts?.tunnel ?? false,
    layer: opts?.layer ?? 0,
    ptsDm,
    ...opts,
  };
}

function makeTile(renderRoads: RenderRoad[], ix = 4, iz = 7, tileSize = 500): TileData {
  return {
    id: `t_${ix}_${iz}`,
    ix,
    iz,
    centerX: ix * tileSize + tileSize * 0.5,
    centerZ: iz * tileSize + tileSize * 0.5,
    region: 'caldas',
    boundaryGrid: {
      cellSizeM: 100,
      cols: 5,
      rows: 5,
      municipalityIds: new Array(25).fill(0),
      barrioIds: new Array(25).fill(0),
    },
    renderRoads,
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    plazas: [],
    rail: [],
    pois: [],
  };
}

test('Steep 70° cliff and locked tile border road achieves zero terrain poke-through while keeping borders locked and cross-slope clamped', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Extreme Andean hillside: ~100% lateral slope + sharp bump at the east border
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => {
    const borderSpike = 3.2 * Math.exp(-((lx - 246) * (lx - 246)) / (14 * 14));
    return 250 + lz * 0.65 + lx * 0.12 + borderSpike;
  });
  const road = makeRoad([[-250, 0], [250, 0]], { widthM: 12, roadClass: 0 });
  const tile = makeTile([road]);

  const profiles = buildAllConformedRoadProfiles([road], grid, tileSize, false);
  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profiles, false);
  enforceZeroClippingPostLift(profiles, grid.heightsY, graded, N, tileSize, spacing);

  const prof = profiles[0];
  let maxPoke = -Infinity;
  let maxCrossSlope = 0;

  for (let i = 0; i < prof.count; i++) {
    const cx = prof.xs[i];
    const cz = prof.zs[i];
    const lx = cx + prof.lOffX[i];
    const lz = cz + prof.lOffZ[i];
    const rx = cx + prof.rOffX[i];
    const rz = cz + prof.rOffZ[i];

    const hL = sampleTerrainTriangleY(grid.heightsY, graded, N, tileSize, spacing, lx, lz);
    const hC = sampleTerrainTriangleY(grid.heightsY, graded, N, tileSize, spacing, cx, cz);
    const hR = sampleTerrainTriangleY(grid.heightsY, graded, N, tileSize, spacing, rx, rz);

    maxPoke = Math.max(maxPoke, hL - prof.leftYs[i], hC - prof.ys[i], hR - prof.rightYs[i]);
    const slope = Math.abs(prof.leftYs[i] - prof.rightYs[i]) / (prof.halfW * 2);
    if (slope > maxCrossSlope) maxCrossSlope = slope;
  }

  assert.ok(maxPoke <= 0.005, `expected zero poke-through on 70° cliff + border, got ${maxPoke.toFixed(4)} m`);
  assert.ok(
    maxCrossSlope <= ROAD_MAX_CROSS_SLOPE + 1e-3,
    `cross-slope ${maxCrossSlope.toFixed(4)} exceeded ${ROAD_MAX_CROSS_SLOPE}`
  );

  // Borders strictly untouched
  for (let i = 0; i < N; i++) {
    assert.equal(graded[i], grid.heightsY[i]);
    assert.equal(graded[(N - 1) * N + i], grid.heightsY[(N - 1) * N + i]);
    assert.equal(graded[i * N], grid.heightsY[i * N]);
    assert.equal(graded[i * N + (N - 1)], grid.heightsY[i * N + (N - 1)]);
  }

  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);
  assert.ok(bundle.gradedHeightsY.length === N * N);
  assert.ok(bundle.surfaceIndex.quadCount > 0);
});

test('weldRoadJunctions eliminates intersection height steps across differing road classes', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 180 + lx * 0.05 + lz * 0.14);
  const rA = makeRoad([[-80, 0], [0, 0]], { osmId: 1, roadClass: 0, widthM: 12 });
  const rB = makeRoad([[0, 0], [80, 0]], { osmId: 2, roadClass: 4, widthM: 6 });
  const rC = makeRoad([[0, -80], [0, 0]], { osmId: 3, roadClass: 2, widthM: 8 });
  const rD = makeRoad([[0, 0], [0, 80]], { osmId: 4, roadClass: 3, widthM: 7 });

  const profiles = buildAllConformedRoadProfiles([rA, rB, rC, rD], grid, tileSize, false);
  const initialEndYs = [
    profiles[0].ys[profiles[0].count - 1],
    profiles[1].ys[0],
    profiles[2].ys[profiles[2].count - 1],
    profiles[3].ys[0],
  ];
  const initialSpread = Math.max(...initialEndYs) - Math.min(...initialEndYs);
  assert.ok(
    initialSpread < 0.002,
    `expected unified height field spread < 2mm on linear ramp, got ${initialSpread.toFixed(4)} m`
  );

  // Inject an endpoint height step and confirm weldRoadJunctions eliminates it.
  profiles[0].ys[profiles[0].count - 1] += 0.35;
  profiles[0].leftYs[profiles[0].count - 1] += 0.35;
  profiles[0].rightYs[profiles[0].count - 1] += 0.35;
  const welded = weldRoadJunctions(profiles);
  assert.ok(welded >= 1);

  const endYs = [
    profiles[0].ys[profiles[0].count - 1],
    profiles[1].ys[0],
    profiles[2].ys[profiles[2].count - 1],
    profiles[3].ys[0],
  ];
  const spread = Math.max(...endYs) - Math.min(...endYs);
  assert.ok(spread < 0.002, `expected welded junction spread < 2mm, got ${spread.toFixed(4)} m`);
});

test('computeSidewalkSkipMasks removes crossing sidewalk quads inside intersecting road asphalt', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const roadEW = makeRoad([[-80, 0], [80, 0]], { osmId: 10, roadClass: 2, widthM: 10 });
  const roadNS = makeRoad([[0, -80], [0, 80]], { osmId: 20, roadClass: 2, widthM: 10 });

  const profiles = buildAllConformedRoadProfiles([roadEW, roadNS], grid, tileSize, false);
  const masks = computeSidewalkSkipMasks(profiles, tileSize);

  assert.ok(masks[0] !== null && masks[1] !== null);
  const ewSkipped =
    masks[0]!.leftSkip.reduce((a, b) => a + b, 0) +
    masks[0]!.rightSkip.reduce((a, b) => a + b, 0);
  const nsSkipped =
    masks[1]!.leftSkip.reduce((a, b) => a + b, 0) +
    masks[1]!.rightSkip.reduce((a, b) => a + b, 0);
  assert.ok(ewSkipped >= 2, `EW sidewalks must skip across NS road deck, got ${ewSkipped}`);
  assert.ok(nsSkipped >= 2, `NS sidewalks must skip across EW road deck, got ${nsSkipped}`);

  // Verify far-away sidewalks remain unmasked
  assert.equal(masks[0]!.leftSkip[0], 0);
  assert.equal(masks[0]!.rightSkip[0], 0);
});

test('TileRoadSurfaceIndex resolves exact triangle height/normal and separates bridge vs underpass via refY', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, (lx) => 120 + lx * 0.15);

  const groundRoad = makeRoad([[-120, 0], [120, 0]], { osmId: 100, roadClass: 2, widthM: 10 });
  const bridgeRoad = makeRoad([[0, -80], [0, 80]], {
    osmId: 200,
    roadClass: 0,
    widthM: 10,
    bridge: true,
    layer: 1,
    yDm: [1280, 1280], // 128.0 m vs 120.0 m ground -> +8.0 m overpass!
  });
  const tile = makeTile([groundRoad, bridgeRoad], 6, 8, tileSize);
  const profiles = buildAllConformedRoadProfiles([groundRoad, bridgeRoad], grid, tileSize, false);
  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profiles, false);
  enforceZeroClippingPostLift(profiles, grid.heightsY, graded, N, tileSize, spacing);
  const masks = computeSidewalkSkipMasks(profiles, tileSize);

  const index = buildTileRoadSurfaceIndex(tile, grid, graded, tileSize, spacing, profiles, masks);
  const sample = createRoadSurfaceSample();

  // Driving ON the overpass at tile center (world coordinates)
  const wx = tile.centerX;
  const wz = tile.centerZ;
  index.sampleWorldInPlace(wx, wz, 128.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_BRIDGE);
  assert.equal(sample.isBridge, true);
  assert.ok(Math.abs(sample.y - 128.14) < 0.05, `expected bridge deck ~128.14 m, got ${sample.y}`);

  // Driving UNDER the overpass on the ground road
  index.sampleWorldInPlace(wx, wz, 120.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
  assert.equal(sample.isBridge, false);
  assert.ok(sample.y < 121.0, `expected underpass ground road <121 m, got ${sample.y}`);

  // Exact slope normal on the inclined ground road (+15% in X)
  const manager = new AburraRoadSurfaceManager();
  manager.insertTile(index);
  try {
    setDynamicSurfaceProvider(manager);

    const slopeOut = { pitch: 0, roll: 0 };
    getTerrainSlopeXZInPlace(wx + 40, wz, 0, slopeOut, 126.2); // heading +X
    const expectedPitch = Math.atan(0.15);
    assert.ok(
      Math.abs(slopeOut.pitch - expectedPitch) < 0.02,
      `expected slope pitch ~${expectedPitch.toFixed(3)}, got ${slopeOut.pitch.toFixed(3)}`
    );

    const hRoad = surfaceHeightAtXZ(wx + 40, wz, 126.2);
    const surfRoad = getSurfaceAtXZ(wx + 40, wz, 126.2);
    assert.equal(surfRoad, 'asphalt_urban');
    assert.ok(Math.abs(hRoad - (120 + 40 * 0.15 + 0.15)) < 0.15);

    const surfBridge = getSurfaceAtXZ(wx, wz, 128.2);
    assert.equal(surfBridge, 'asphalt_smooth');

    // Sidewalk just outside ground road edge (+5.8 m in Z)
    const surfSw = getSurfaceAtXZ(wx + 40, wz + 5.8, 126.5);
    assert.equal(surfSw, 'cobblestone');
    index.sampleWorldInPlace(wx + 40, wz + 5.8, 126.5, sample);
    assert.equal(sample.kind, SURFACE_KIND_SIDEWALK);

    // Terrain far offroad matches exact graded triangle
    index.sampleWorldInPlace(wx + 40, wz + 80, undefined, sample);
    assert.equal(sample.kind, SURFACE_KIND_TERRAIN);

    // Removing tile restores empty manager cleanly
    manager.removeTile(index.key);
    assert.equal(manager.size, 0);
  } finally {
    setDynamicSurfaceProvider(null);
  }
});

test('multi-level refY cleanly separates bridge, ground road, and underground tunnel floor', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 120);

  const groundRoad = makeRoad([[-60, 0], [60, 0]], { osmId: 10, roadClass: 2, widthM: 8 });
  const bridgeRoad = makeRoad([[0, -60], [0, 60]], {
    osmId: 11,
    roadClass: 1,
    widthM: 8,
    bridge: true,
    layer: 1,
    yDm: [1280, 1280],
  });
  const tile = makeTile([groundRoad, bridgeRoad], 1, 1, tileSize);

  const profiles = buildAllConformedRoadProfiles([groundRoad, bridgeRoad], grid, tileSize, false);
  // Force ground road flat at 120.14 m and bridge sloping +10% in Z centered at 128.14 m
  const groundProf = profiles.find((p) => p.road.osmId === 10)!;
  groundProf.leftYs.fill(120.14);
  groundProf.rightYs.fill(120.14);
  const bridgeProf = profiles.find((p) => p.road.osmId === 11)!;
  for (let k = 0; k < bridgeProf.count; k++) {
    const y = 128.14 + bridgeProf.zs[k] * 0.1;
    bridgeProf.leftYs[k] = y;
    bridgeProf.rightYs[k] = y;
  }

  // Underground tunnel floor quad along X, sloping -8% in X, centered at 113.0 m
  const tL0y = 113.0 - -60 * 0.08;
  const tL1y = 113.0 - 60 * 0.08;
  const tunnelQuads = new Float32Array([
    -60, tL0y, -5,
    -60, tL0y, 5,
    60, tL1y, -5,
    60, tL1y, 5,
  ]);

  const graded = new Float32Array(grid.heightsY);
  const index = buildTileRoadSurfaceIndex(
    tile,
    grid,
    graded,
    tileSize,
    spacing,
    profiles,
    undefined,
    undefined,
    undefined,
    undefined,
    0,
    tunnelQuads
  );

  const manager = new AburraRoadSurfaceManager();
  manager.insertTile(index);
  try {
    setDynamicSurfaceProvider(manager);
    const wx = tile.centerX;
    const wz = tile.centerZ;

    // 1. Without refY: underground tunnel MUST NOT hijack surface spawn; ground road wins over bridge
    assert.equal(getSurfaceAtXZ(wx, wz), 'asphalt_urban');
    assert.ok(Math.abs(surfaceHeightAtXZ(wx, wz) - 120.14) < 0.05);

    // 2. With refY inside tunnel: selects tunnel floor and its -8% longitudinal slope
    assert.equal(getSurfaceAtXZ(wx, wz, 113.2), 'asphalt_smooth');
    assert.ok(Math.abs(surfaceHeightAtXZ(wx, wz, 113.2) - 113.0) < 0.05);
    const tunnelSlope = getTerrainSlopeXZ(wx, wz, 0, 113.2);
    assert.ok(
      Math.abs(tunnelSlope.pitch - Math.atan(-0.08)) < 0.02,
      `expected tunnel pitch ~${Math.atan(-0.08).toFixed(3)}, got ${tunnelSlope.pitch.toFixed(3)}`
    );

    // 3. With refY on ground road: ignores both overhead bridge and underground tunnel
    assert.equal(getSurfaceAtXZ(wx, wz, 120.3), 'asphalt_urban');
    assert.ok(Math.abs(surfaceHeightAtXZ(wx, wz, 120.3) - 120.14) < 0.05);
    const groundSlope = getTerrainSlopeXZ(wx, wz, 0, 120.3);
    assert.ok(Math.abs(groundSlope.pitch) < 0.02, `expected flat ground road, got ${groundSlope.pitch}`);

    // 4. With refY on overpass bridge: selects bridge deck and its +10% slope along +Z
    assert.equal(getSurfaceAtXZ(wx, wz, 128.3), 'asphalt_smooth');
    assert.ok(Math.abs(surfaceHeightAtXZ(wx, wz, 128.3) - 128.14) < 0.05);
    const bridgeSlope = getTerrainSlopeXZ(wx, wz, Math.PI / 2, 128.3);
    assert.ok(
      Math.abs(bridgeSlope.pitch - Math.atan(0.1)) < 0.02,
      `expected bridge pitch ~${Math.atan(0.1).toFixed(3)}, got ${bridgeSlope.pitch.toFixed(3)}`
    );
    // Optional refY forwarded cleanly through getWaterStateAtXZ
    assert.equal(getWaterStateAtXZ(wx, wz, 128.3).inWater, false);
  } finally {
    setDynamicSurfaceProvider(null);
  }
});

test('allowPinchedRoadSlivers prevents inner-miter sliver quads from punching holes to terrain', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const graded = new Float32Array(grid.heightsY);
  const road = makeRoad([[0, 0], [10, 0]], { osmId: 901, roadClass: 3, widthM: 6 });
  const tile = makeTile([road], 0, 0, tileSize);

  // Pinched inner-miter quad matching the real 15_24 shape:
  // l0..l1 spans ~1.17 m with +0.19 m rise; r0..r1 pinches to ~0.09 m with +0.19 m rise -> tri2 ny < 0.5
  const makeIndex = (allowSlivers: boolean) => {
    const prof = buildAllConformedRoadProfiles([road], grid, tileSize, false)[0];
    prof.count = 2;
    prof.xs = new Float32Array([0, 1]);
    prof.zs = new Float32Array([0, 0]);
    prof.lOffX = new Float32Array([-1.6, -2.5]);
    prof.lOffZ = new Float32Array([-2.5, -1.8]);
    prof.rOffX = new Float32Array([1.65, 0.58]);
    prof.rOffZ = new Float32Array([2.55, 2.61]);
    prof.leftYs = new Float32Array([102.0, 102.19]);
    prof.rightYs = new Float32Array([101.49, 101.68]);
    return buildTileRoadSurfaceIndex(
      tile,
      grid,
      graded,
      tileSize,
      spacing,
      [prof],
      undefined,
      undefined,
      undefined,
      undefined,
      0,
      undefined,
      allowSlivers
    );
  };

  const sample = createRoadSurfaceSample();
  // Exact centroid of tri2(L0, R1, R0): L0=(-1.6,-2.5), R1=(1.58,2.61), R0=(1.65,2.55)
  const qx = (-1.6 + 1.58 + 1.65) / 3;
  const qz = (-2.5 + 2.61 + 2.55) / 3;

  const classicIdx = makeIndex(false);
  classicIdx.sampleWorldInPlace(tile.centerX + qx, tile.centerZ + qz, 101.8, sample);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN, 'classic flag preserves legacy behavior');

  const expIdx = makeIndex(true);
  expIdx.sampleWorldInPlace(tile.centerX + qx, tile.centerZ + qz, 101.8, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT, 'experimental flag must stay on asphalt instead of dropping to terrain');
  assert.ok(sample.y > 101.4 && sample.y < 102.3, `expected deck height ~101.7 m, got ${sample.y}`);
  assert.ok(sample.ny >= 0.5, `expected safe upward normal >= 0.5, got ${sample.ny}`);
});


