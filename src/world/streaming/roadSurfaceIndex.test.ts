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
  SMART_FILL_LARGE_GAP_M,
  SMART_FILL_SMALL_GAP_M,
  SMART_FILL_STEEP_SLOPE_FULL,
  SMART_FILL_TROUGH_MAX_GAP_M,
  SMART_FILL_TROUGH_SLOPE_FULL,
  buildTaludObstacleIndex,
  classifyDirectionalFillContext,
  computeSmartRoadFillWeight,
  extractRetainingWallPolylines,
} from './geometry/terrainGrading';
import {
  AburraRoadSurfaceManager,
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_BRIDGE,
  SURFACE_KIND_SIDEWALK,
  SURFACE_KIND_TERRAIN,
  SURFACE_META_ELEVATED_BIT,
  buildTileRoadSurfaceIndex,
  createRoadSurfaceSample,
  extractTerrainOmitMaskFromMesh,
  extractWalkableTopTrianglesFromLayer,
  mergeExtraCollisionTriangles,
  sampleTerrainTriangleY,
} from './roadSurfaceIndex';
import {
  decodeGeometryBundleFromCache,
  encodeGeometryBundleForCache,
} from './geometryCache';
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

test('extractWalkableTopTrianglesFromLayer keeps upward faces, fixes winding, rejects curbs/soffits/slivers, and marks elevated bit', () => {
  const positions = new Float32Array([
    // 0: Upward top triangle (CCW -> ny > 0)
    0, 10, 0,   0, 10, 4,   4, 10, 0,
    // 1: Upward top triangle with reversed winding (should be flipped upward)
    10, 10, 0,  14, 10, 0,  10, 10, 4,
    // 2: Vertical curb wall (ny = 0 -> rejected)
    0, 10, 0,   4, 10, 0,   0, 10.2, 0,
    // 3: Downward bridge soffit (stored normal ny = -1 -> rejected)
    20, 9, 0,   24, 9, 0,   20, 9, 4,
    // 4: Degenerate sliver (area ~0 -> rejected)
    30, 10, 0,  30.0001, 10, 0,  30.0002, 10, 0,
  ]);
  const normals = new Float32Array([
    0, 1, 0,   0, 1, 0,   0, 1, 0,
    0, 1, 0,   0, 1, 0,   0, 1, 0,
    0, 0, 1,   0, 0, 1,   0, 0, 1,
    0, -1, 0,  0, -1, 0,  0, -1, 0,
    0, 1, 0,   0, 1, 0,   0, 1, 0,
  ]);

  const chunk = extractWalkableTopTrianglesFromLayer(
    { positions, normals },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2, elevated: true }
  );

  assert.equal(chunk.count, 2);
  assert.equal(chunk.tris.length, 18);
  assert.equal(chunk.meta.length, 2);
  const expectedMeta = (SURFACE_KIND_SIDEWALK & 3) | ((2 & 7) << 2) | SURFACE_META_ELEVATED_BIT;
  assert.equal(chunk.meta[0], expectedMeta);
  assert.equal(chunk.meta[1], expectedMeta);

  // Confirm both emitted triangles have positive geometric Y normal (upward winding)
  for (let i = 0; i < chunk.count; i++) {
    const o = i * 9;
    const e1x = chunk.tris[o + 3] - chunk.tris[o];
    const e1y = chunk.tris[o + 4] - chunk.tris[o + 1];
    const e1z = chunk.tris[o + 5] - chunk.tris[o + 2];
    const e2x = chunk.tris[o + 6] - chunk.tris[o];
    const e2y = chunk.tris[o + 7] - chunk.tris[o + 1];
    const e2z = chunk.tris[o + 8] - chunk.tris[o + 2];
    const ny = e1z * e2x - e1x * e2z;
    assert.ok(ny > 0, `triangle ${i} must have upward winding, got ny=${ny}`);
  }
});

test('skipSyntheticSidewalks uses exact rendered sidewalk and elevated bridge sidewalk triangles', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const graded = new Float32Array(grid.heightsY);
  const road = makeRoad([[-40, 0], [40, 0]], { osmId: 500, roadClass: 2, widthM: 8 });
  const tile = makeTile([road], 2, 2, tileSize);
  const profiles = buildAllConformedRoadProfiles([road], grid, tileSize, false);
  profiles[0].leftYs.fill(100.14);
  profiles[0].rightYs.fill(100.14);

  // Ground sidewalk ONLY on the south side (+Z) at 5..7 m with height 100.28 m
  const groundSw = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -10, 100.28, 5,   -10, 100.28, 7,   10, 100.28, 5,
        10, 100.28, 5,    -10, 100.28, 7,   10, 100.28, 7,
      ]),
      normals: new Float32Array([
        0, 1, 0,  0, 1, 0,  0, 1, 0,
        0, 1, 0,  0, 1, 0,  0, 1, 0,
      ]),
    },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2, elevated: false }
  );

  // Elevated bridge sidewalk above the road deck at +108.28 m
  const bridgeSw = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -5, 108.28, -2,   -5, 108.28, 2,   5, 108.28, -2,
        5, 108.28, -2,    -5, 108.28, 2,   5, 108.28, 2,
      ]),
      normals: new Float32Array([
        0, 1, 0,  0, 1, 0,  0, 1, 0,
        0, 1, 0,  0, 1, 0,  0, 1, 0,
      ]),
    },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2, elevated: true }
  );

  const merged = mergeExtraCollisionTriangles(groundSw, bridgeSw);
  const idx = buildTileRoadSurfaceIndex(
    tile,
    grid,
    graded,
    tileSize,
    spacing,
    profiles,
    undefined,
    undefined,
    merged.tris,
    merged.meta,
    merged.count,
    undefined,
    true,
    true
  );

  const s = createRoadSurfaceSample();
  // North side (-Z) has NO rendered sidewalk mesh -> must fall back to terrain (no synthetic ghost sidewalk!)
  idx.sampleWorldInPlace(tile.centerX, tile.centerZ - 5.2, 100.2, s);
  assert.equal(s.kind, SURFACE_KIND_TERRAIN);

  // South side (+Z) hits exact rendered ground sidewalk mesh at 100.28 m
  idx.sampleWorldInPlace(tile.centerX, tile.centerZ + 6.0, 100.3, s);
  assert.equal(s.kind, SURFACE_KIND_SIDEWALK);
  assert.ok(Math.abs(s.y - 100.28) < 0.02);

  // Without refY: elevated bridge sidewalk must NOT hijack ground asphalt at center
  idx.sampleWorldInPlace(tile.centerX, tile.centerZ, undefined, s);
  assert.equal(s.kind, SURFACE_KIND_ASPHALT);
  assert.ok(Math.abs(s.y - 100.14) < 0.05);

  // With refY near bridge sidewalk: hits exact elevated bridge sidewalk
  idx.sampleWorldInPlace(tile.centerX, tile.centerZ, 108.4, s);
  assert.equal(s.kind, SURFACE_KIND_SIDEWALK);
  assert.ok(Math.abs(s.y - 108.28) < 0.02);
});

test('AburraRoadSurfaceManager seam fallback queries adjacent mounted tile within 2.5m of border', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const graded = new Float32Array(grid.heightsY);

  // Tile (0,0) has NO roads at all (only terrain).
  const emptyTile = makeTile([], 0, 0, tileSize);
  const idx0 = buildTileRoadSurfaceIndex(emptyTile, grid, graded, tileSize, spacing, [], undefined, undefined, undefined, undefined, 0, undefined, true, true);

  // Tile (1,0) has a sidewalk triangle that overhangs 1.2m into tile (0,0) across x = 500.
  const roadTile = makeTile([], 1, 0, tileSize);
  const overhangSw = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -251.2, 100.25, -4,  -251.2, 100.25, 4,  -246, 100.25, -4,
        -246, 100.25, -4,    -251.2, 100.25, 4,  -246, 100.25, 4,
      ]),
      normals: new Float32Array([
        0, 1, 0,  0, 1, 0,  0, 1, 0,
        0, 1, 0,  0, 1, 0,  0, 1, 0,
      ]),
    },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2, elevated: false }
  );
  const idx1 = buildTileRoadSurfaceIndex(
    roadTile,
    grid,
    graded,
    tileSize,
    spacing,
    [],
    undefined,
    undefined,
    overhangSw.tris,
    overhangSw.meta,
    overhangSw.count,
    undefined,
    true,
    true
  );

  const mgr = new AburraRoadSurfaceManager();
  mgr.insertTile(idx0);
  mgr.insertTile(idx1);
  try {
    setDynamicSurfaceProvider(mgr);
    // Point x = 499.4 is inside empty tile (0,0), 0.6m from the east border (< 2.5m seam margin)
    assert.equal(getSurfaceAtXZ(499.4, 250, 100.3), 'cobblestone');
    assert.ok(Math.abs(surfaceHeightAtXZ(499.4, 250, 100.3) - 100.25) < 0.02);
  } finally {
    setDynamicSurfaceProvider(null);
  }
});

test('geometryCache encode/decode round-trips allowPinchedRoadSlivers flag', async () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const road = makeRoad([[-40, 0], [40, 0]], { osmId: 777, roadClass: 2, widthM: 8 });
  const tile = makeTile([road], 3, 3, tileSize);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);

  const encoded = await encodeGeometryBundleForCache({
    ...bundle,
    ring: 'near',
    surfaceIndex: {
      ...bundle.surfaceIndex,
      allowPinchedRoadSlivers: true,
    },
  } as Parameters<typeof encodeGeometryBundleForCache>[0]);
  const decoded = await decodeGeometryBundleFromCache(encoded);
  assert.equal(decoded.ring, 'near');
  if (decoded.ring === 'near') {
    assert.equal(decoded.surfaceIndex.allowPinchedRoadSlivers, true);
  }
});

test('raised road emits flat drivable asphalt shoulders with vertical anchor lip instead of diagonal bevel skirt', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Lower terrain around z=0 by 0.35 m so the road ribbon clears terrain by > SKIRT_MIN_CLEARANCE_M
  const grid = makeHeightGrid(N, tileSize, (_lx, lz) => (Math.abs(lz) > 2 ? 99.65 : 100.0));
  const road = makeRoad([[-40, 0], [40, 0]], { osmId: 888, roadClass: 4, widthM: 4 });
  const tile = makeTile([road], 4, 4, tileSize);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);

  // Narrow roads (< 5.5 m) route to bundle.intersections (plain unmarked asphalt, no painted lines)
  assert.equal(bundle.roads, null, 'narrow road (< 5.5 m) must not use lined asphalt layer');
  assert.ok(bundle.intersections && bundle.intersections.positions.length > 0);
  const pos = bundle.intersections.positions;
  const nrm = bundle.intersections.normals;
  const uv = bundle.intersections.uvs;

  // Verify NO diagonal beveled skirt triangles exist (normals must be either flat top ny >= 0.85 or vertical lip |ny| <= 0.15)
  let flatShoulderCount = 0;
  let verticalLipCount = 0;
  let diagonalBevelCount = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const avgNy = (nrm[i + 1] + nrm[i + 4] + nrm[i + 7]) / 3;
    const avgU = (uv[Math.floor(i / 9) * 6] + uv[Math.floor(i / 9) * 6 + 2] + uv[Math.floor(i / 9) * 6 + 4]) / 3;
    if (avgNy > 0.2 && avgNy < 0.8) {
      diagonalBevelCount++;
    } else if (Math.abs(avgNy) <= 0.15) {
      verticalLipCount++;
    } else if (avgNy >= 0.85 && (avgU < 0.03 || avgU > 0.97)) {
      flatShoulderCount++;
    }
  }
  assert.equal(diagonalBevelCount, 0, `expected zero diagonal beveled skirt triangles, found ${diagonalBevelCount}`);
  assert.ok(flatShoulderCount >= 4, `expected flat drivable shoulder triangles, found ${flatShoulderCount}`);
  assert.ok(verticalLipCount >= 4, `expected vertical anchor lip triangles, found ${verticalLipCount}`);

  // Confirm collision index treats the flat outer shoulder (halfW + 0.30 m) as drivable asphalt
  const sample = createRoadSurfaceSample();
  bundle.surfaceIndex.sampleWorldInPlace(tile.centerX, tile.centerZ + 2.0 + 0.30, 100.3, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);

  // Standard 6 m residential streets (e.g. Parque Principal de Caldas) KEEP painted lane lines in bundle.roads,
  // raise the sidewalk cleanly at the curb, and emit ZERO outward asphalt shoulder triangles under the sidewalk.
  const roadWithSw = makeRoad([[-40, 0], [40, 0]], { osmId: 889, roadClass: 3, widthM: 6 });
  const swBundle = buildTileNearGeometryBundle(makeTile([roadWithSw], 4, 4, tileSize), grid, tileSize, spacing);
  assert.ok(swBundle.roads && swBundle.roads.positions.length > 0, '6 m residential streets (Parque Principal) must keep lined asphalt');
  let swOutwardShoulderCount = 0;
  for (let i = 0; i < swBundle.roads.positions.length; i += 9) {
    const avgNy = (swBundle.roads.normals[i + 1] + swBundle.roads.normals[i + 4] + swBundle.roads.normals[i + 7]) / 3;
    const uBase = Math.floor(i / 9) * 6;
    const avgU = (swBundle.roads.uvs[uBase] + swBundle.roads.uvs[uBase + 2] + swBundle.roads.uvs[uBase + 4]) / 3;
    if (avgNy >= 0.85 && (avgU < 0.03 || avgU > 0.97)) swOutwardShoulderCount++;
  }
  assert.equal(swOutwardShoulderCount, 0, 'sidewalk-bearing roads must not protrude asphalt shoulders under the sidewalk');
  swBundle.surfaceIndex.sampleWorldInPlace(tile.centerX, tile.centerZ + 3.0 + 0.30, 100.3, sample);
  assert.equal(sample.kind, SURFACE_KIND_SIDEWALK);

  // Ultra-narrow residential alleys (< 5.5 m, e.g. 3.6 m) also render as plain unmarked asphalt
  const alley = makeRoad([[-40, 0], [40, 0]], { osmId: 891, roadClass: 3, widthM: 3.6 });
  const alleyBundle = buildTileNearGeometryBundle(makeTile([alley], 4, 4, tileSize), grid, tileSize, spacing);
  assert.equal(alleyBundle.roads, null, '3.6 m alley must use plain unmarked asphalt');
  assert.ok(alleyBundle.intersections && alleyBundle.intersections.positions.length > 0);
});

test('narrow (< 5.5 m) crossing suppresses stop lines and crosswalk markings while 6 m residential crossing keeps them', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const nA = makeRoad([[-40, 0], [0, 0]], { osmId: 910, roadClass: 4, widthM: 4 });
  const nB = makeRoad([[0, 0], [40, 0]], { osmId: 911, roadClass: 4, widthM: 4 });
  const nC = makeRoad([[0, -40], [0, 0]], { osmId: 912, roadClass: 4, widthM: 4 });
  const nD = makeRoad([[0, 0], [0, 40]], { osmId: 913, roadClass: 4, widthM: 4 });
  const narrowBundle = buildTileNearGeometryBundle(makeTile([nA, nB, nC, nD], 5, 5, tileSize), grid, tileSize, spacing);

  assert.equal(narrowBundle.roads, null);
  assert.ok(narrowBundle.intersections && narrowBundle.intersections.positions.length > 0);
  assert.equal(narrowBundle.roadMarkings, null, 'narrow (< 5.5 m) intersection must emit zero stop/crosswalk markings');

  const rA = makeRoad([[-40, 0], [0, 0]], { osmId: 920, roadClass: 3, widthM: 6 });
  const rB = makeRoad([[0, 0], [40, 0]], { osmId: 921, roadClass: 3, widthM: 6 });
  const rC = makeRoad([[0, -40], [0, 0]], { osmId: 922, roadClass: 3, widthM: 6 });
  const rD = makeRoad([[0, 0], [0, 40]], { osmId: 923, roadClass: 3, widthM: 6 });
  const resBundle = buildTileNearGeometryBundle(makeTile([rA, rB, rC, rD], 5, 5, tileSize), grid, tileSize, spacing);
  assert.ok(resBundle.roads && resBundle.roads.positions.length > 0, '6 m residential intersection keeps lined asphalt');
});

test('smart terrain molding fills small urban gaps while leaving large drops, steep slopes, and water untouched', () => {
  // 1) Pure gating function checks
  assert.equal(computeSmartRoadFillWeight(0.8, 0.1, false), 1);
  assert.equal(computeSmartRoadFillWeight(SMART_FILL_SMALL_GAP_M, 0.2, false), 1);
  const mid = computeSmartRoadFillWeight(2.5, 0.1, false);
  assert.ok(mid > 0 && mid < 1, `Expected smooth taper in medium gap band, got ${mid}`);
  assert.equal(computeSmartRoadFillWeight(SMART_FILL_LARGE_GAP_M, 0.1, false), 0);
  assert.equal(computeSmartRoadFillWeight(5.0, 0.1, false), 0);
  assert.equal(computeSmartRoadFillWeight(0.8, SMART_FILL_STEEP_SLOPE_FULL, false), 0);
  assert.equal(computeSmartRoadFillWeight(0.8, 0.1, true), 0);
  assert.equal(computeSmartRoadFillWeight(-0.5, 0.1, false), 0);

  // 2) Full terrain grading behavior on synthetic 126x126 flat tile (y = 100)
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const half = tileSize * 0.5;
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const sampleGrid = (arr: Float32Array, lx: number, lz: number) => {
    const cx = Math.round((lx + half) / spacing);
    const rz = Math.round((lz + half) / spacing);
    return arr[rz * N + cx];
  };

  // Road A: small 1.2 m gap above flat ground (z = 0, x in [-40, 40]) -> ground must rise smoothly near curb!
  const roadSmall = makeRoad([[-40, 0], [40, 0]], { osmId: 950, roadClass: 3, widthM: 6 });
  const profSmall = buildAllConformedRoadProfiles([roadSmall], grid, tileSize, false);
  for (let k = 0; k < profSmall[0].count; k++) {
    profSmall[0].ys[k] = 101.2;
    profSmall[0].leftYs[k] = 101.2;
    profSmall[0].rightYs[k] = 101.2;
  }
  const grdSmall = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profSmall);
  const nearCurbY = sampleGrid(grdSmall, 0, 4.0);
  assert.ok(nearCurbY > 100.8, `Expected small 1.2m gap to mold ground up near road (got ${nearCurbY.toFixed(2)})`);

  // Road B: large 4.5 m gap above flat ground -> ground must stay natural (100 m)!
  const profLarge = buildAllConformedRoadProfiles([roadSmall], grid, tileSize, false);
  for (let k = 0; k < profLarge[0].count; k++) {
    profLarge[0].ys[k] = 104.5;
    profLarge[0].leftYs[k] = 104.5;
    profLarge[0].rightYs[k] = 104.5;
  }
  const grdLarge = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profLarge);
  assert.ok(
    Math.abs(sampleGrid(grdLarge, 0, 4.0) - 100) < 0.05,
    `Expected large 4.5m gap to leave ground untouched (got ${sampleGrid(grdLarge, 0, 4.0).toFixed(2)})`
  );

  // Road C: small 1.2 m gap over water-protected area -> riverbed/bank must stay untouched!
  const waterFloor = new Float32Array(N * N).fill(-Infinity);
  const waterInside = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) waterFloor[i] = 100;
  const grdWater = gradeTerrainHeightsUnderRoads(
    grid.heightsY,
    N,
    tileSize,
    spacing,
    profSmall,
    false,
    undefined,
    undefined,
    { floorY: waterFloor, insideMask: waterInside }
  );
  assert.ok(
    Math.abs(sampleGrid(grdWater, 0, 4.0) - 100) < 0.05,
    `Expected water-protected ground to stay untouched (got ${sampleGrid(grdWater, 0, 4.0).toFixed(2)})`
  );
});

test('context-aware terrain fill eliminates narrow urban troughs and co-level walls while preserving hillsides, rivers, deep drops, and lower roads', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const half = tileSize * 0.5;
  const sampleGrid = (arr: Float32Array, lx: number, lz: number) => {
    const cx = Math.round((lx + half) / spacing);
    const rz = Math.round((lz + half) / spacing);
    return arr[rz * N + cx];
  };

  // 1) Pure context-aware weighting checks
  const troughFw = computeSmartRoadFillWeight(3.0, 0.85, false, {
    macroSlope: 0.12,
    isLocalTrough: true,
    troughRecoveryM: 2.8,
    outerResidualDropM: 0.2,
  });
  assert.equal(troughFw, 1, 'narrow DEM trough with flat macro terrain must fill fully even with steep 4m local cell slope');
  assert.equal(
    computeSmartRoadFillWeight(SMART_FILL_TROUGH_MAX_GAP_M, 0.1, false, { macroSlope: 0.1, isLocalTrough: true }),
    0,
    'trough gap >= SMART_FILL_TROUGH_MAX_GAP_M must return 0'
  );
  assert.equal(
    computeSmartRoadFillWeight(2.6, 0.6, false, { macroSlope: SMART_FILL_TROUGH_SLOPE_FULL, isLocalTrough: true }),
    0,
    'steep Andean macro hillside must never be filled even if locally dipped'
  );
  assert.equal(
    computeSmartRoadFillWeight(2.6, 0.1, true, { macroSlope: 0.05, isLocalTrough: true }),
    0,
    'water-protected river/bank must never be filled even inside a trough'
  );

  // 2) Synthetic narrow 2.8 m urban DEM trough running beside a road (road y=100, trough drops to 97.2 right along sidewalk edge, rises back to 100 at ~11.5 m)
  const troughGrid = makeHeightGrid(N, tileSize, (_x, z) => {
    const az = Math.abs(z);
    if (az <= 11.5) {
      const u = Math.max(0, 1 - Math.abs(az - 5.5) / 6.0);
      return 100 - 2.8 * u * u;
    }
    return 100;
  });
  const ctxTrough = classifyDirectionalFillContext(troughGrid.heightsY, N, tileSize, spacing, 0, 5.0, 0, 1, 100, sampleGrid(troughGrid.heightsY, 0, 5.0));
  assert.equal(ctxTrough.isLocalTrough, true, `expected local trough classification, got ${JSON.stringify(ctxTrough)}`);
  assert.ok((ctxTrough.macroSlope ?? 1) < 0.25, `expected gentle macro slope, got ${ctxTrough.macroSlope}`);

  const road = makeRoad([[-40, 0], [40, 0]], { osmId: 960, roadClass: 2, widthM: 7 });
  const prof = buildAllConformedRoadProfiles([road], troughGrid, tileSize, false);
  for (let k = 0; k < prof[0].count; k++) {
    prof[0].ys[k] = 100;
    prof[0].leftYs[k] = 100;
    prof[0].rightYs[k] = 100;
  }

  // Adjacent building at z=7.5..15 (would normally trigger a 2.6 m fill wall), PLUS co-level parallel carriageway at z=-10 (y=99.8)
  const bldg = {
    osmId: 1,
    styleCode: 0,
    heightDm: 80,
    baseYdm: 1000,
    floors: 3,
    name: '',
    polyDm: [-300, 75, 300, 75, 300, 150, -300, 150],
  };
  const coLevelRoad = makeRoad([[-40, -10.5], [40, -10.5]], { osmId: 961, roadClass: 2, widthM: 7 });
  const coProfs = buildAllConformedRoadProfiles([road, coLevelRoad], troughGrid, tileSize, false);
  for (const p of coProfs) {
    for (let k = 0; k < p.count; k++) {
      p.ys[k] = p.road.osmId === 960 ? 100 : 99.8;
      p.leftYs[k] = p.ys[k];
      p.rightYs[k] = p.ys[k];
    }
  }
  const obsCoLevel = buildTaludObstacleIndex([bldg], coProfs, tileSize);
  const wallsCoLevel = extractRetainingWallPolylines(coProfs, [], undefined, troughGrid, tileSize, null, obsCoLevel, null, true, null);
  assert.equal(wallsCoLevel.filter((w) => w.kind === 'fill').length, 0, 'fillable urban trough near building & co-level carriageway must emit zero fill walls');

  const gradedTrough = gradeTerrainHeightsUnderRoads(troughGrid.heightsY, N, tileSize, spacing, coProfs, false, [], wallsCoLevel);
  const filledY = sampleGrid(gradedTrough, 0, 4.0);
  assert.ok(filledY > 99.1, `expected urban trough next to sidewalk to mold up close to road y=100 (got ${filledY.toFixed(2)})`);

  // 3) Lower adjacent vehicular road (y=97.0, 3.0 m below y=100) MUST preserve the fill retaining wall
  const lowerRoad = makeRoad([[-40, -9.5], [40, -9.5]], { osmId: 962, roadClass: 3, widthM: 6 });
  const lowerProfs = buildAllConformedRoadProfiles([road, lowerRoad], troughGrid, tileSize, false);
  for (const p of lowerProfs) {
    for (let k = 0; k < p.count; k++) {
      p.ys[k] = p.road.osmId === 960 ? 100 : 97.0;
      p.leftYs[k] = p.ys[k];
      p.rightYs[k] = p.ys[k];
    }
  }
  const obsLower = buildTaludObstacleIndex([bldg], lowerProfs, tileSize);
  const wallsLower = extractRetainingWallPolylines(lowerProfs, [], undefined, troughGrid, tileSize, null, obsLower, null, true, null);
  assert.ok(wallsLower.some((w) => w.kind === 'fill'), 'lower adjacent vehicular road MUST keep its fill retaining wall');

  // 4) Plunging valley drop (drops far below road and keeps dropping outward) MUST NOT classify as trough or fill
  const dropGrid = makeHeightGrid(N, tileSize, (_x, z) => (z <= 0 ? 100 : 100 - Math.min(20, z * 0.55)));
  const ctxDrop = classifyDirectionalFillContext(dropGrid.heightsY, N, tileSize, spacing, 0, 6.0, 0, 1, 100, sampleGrid(dropGrid.heightsY, 0, 6.0));
  assert.equal(ctxDrop.isLocalTrough, false, 'plunging valley drop must NOT classify as local trough');
  assert.equal(computeSmartRoadFillWeight(3.8, 0.55, false, ctxDrop), 0, 'large plunging drop must return fill weight 0');

  // 5) Water-protected creek/linearWaterMask MUST keep fill wall and refuse upward fill
  const fullLinearWater = new Uint8Array(N * N);
  fullLinearWater.fill(1);
  const wallsWater = extractRetainingWallPolylines(coProfs, [], undefined, troughGrid, tileSize, null, obsCoLevel, null, true, fullLinearWater);
  assert.ok(wallsWater.some((w) => w.kind === 'fill'), 'linearWaterMask must preserve fill walls along rivers/creeks');
});

test('extractTerrainOmitMaskFromMesh detects omitted portal triangles and prevents phantom terrain snap over tunnel floor', () => {
  const N = 11;
  const tileSize = 40;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 110);
  const tile = makeTile([], 1, 1, tileSize);

  const segs = N - 1;
  const skirtIndices = 4 * segs * 6;
  // Build full terrain indices then omit cell (5, 5) triangle (a,d,b) -> triIdx = (5*10+5)*2 = 110
  const omittedR = 5;
  const omittedC = 5;
  const fullList: number[] = [];
  for (let r = 0; r < segs; r++) {
    for (let c = 0; c < segs; c++) {
      const a = r * N + c;
      const b = a + 1;
      const d = (r + 1) * N + c;
      const e = d + 1;
      if (!(r === omittedR && c === omittedC)) {
        fullList.push(a, d, b);
      }
      fullList.push(b, d, e);
    }
  }
  const fullIndices = new Uint16Array(fullList.length + skirtIndices);
  fullIndices.set(fullList);

  const fullOnlyIndices = new Uint16Array(segs * segs * 6 + skirtIndices);
  assert.equal(extractTerrainOmitMaskFromMesh({ indices: fullOnlyIndices }, N), null);

  const omitMask = extractTerrainOmitMaskFromMesh({ indices: fullIndices }, N);
  assert.ok(omitMask && omitMask.length > 0, 'expected non-null omitMask when a triangle is omitted');

  // Tunnel floor quad sitting 10m below terrain inside cell (5, 5)
  const x0 = -tileSize * 0.5 + omittedC * spacing;
  const z0 = -tileSize * 0.5 + omittedR * spacing;
  const tunnelQuads = new Float32Array([
    x0 - 1, 100, z0 - 1,
    x0 + spacing + 1, 100, z0 - 1,
    x0 - 1, 100, z0 + spacing + 1,
    x0 + spacing + 1, 100, z0 + spacing + 1,
  ]);
  const idx = buildTileRoadSurfaceIndex(
    tile,
    grid,
    grid.heightsY,
    tileSize,
    spacing,
    [],
    undefined,
    8,
    undefined,
    undefined,
    0,
    tunnelQuads,
    true,
    true,
    omitMask
  );

  const sample = createRoadSurfaceSample();
  // Point inside triangle (a,d,b) of omitted cell (5,5): u=0.25, v=0.25 -> u+v=0.5 <= 1
  const lxOmit = x0 + 0.25 * spacing;
  const lzOmit = z0 + 0.25 * spacing;
  assert.equal(idx.isTerrainTriangleOmittedAtLocal(lxOmit, lzOmit), true);
  // Even with refY near the deleted 110m hill, omitted terrain must NOT hijack the tunnel floor!
  idx.sampleWorldInPlace(tile.centerX + lxOmit, tile.centerZ + lzOmit, 109.5, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
  assert.ok(Math.abs(sample.y - 100) < 0.05);

  // Adjacent triangle (b,d,e) in the same cell is NOT omitted -> refY=109.5 hits terrain at 110m
  const lxSolid = x0 + 0.75 * spacing;
  const lzSolid = z0 + 0.75 * spacing;
  assert.equal(idx.isTerrainTriangleOmittedAtLocal(lxSolid, lzSolid), false);
  idx.sampleWorldInPlace(tile.centerX + lxSolid, tile.centerZ + lzSolid, 109.5, sample);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN);
  assert.ok(Math.abs(sample.y - 110) < 0.05);
});

test('extractWalkableTopTrianglesFromLayer skipMatchingTerrain keeps raised medians, skips flat 2cm turf, and preserves road/sidewalk priority', () => {
  const N = 11;
  const tileSize = 40;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const tile = makeTile([], 2, 2, tileSize);

  const positions = new Float32Array([
    // Tri 0: flat turf sitting +0.02 m above terrain -> should be skipped by toleranceM=0.028
    -10, 100.02, -10, -10, 100.02, -6, -6, 100.02, -6,
    // Tri 1: raised grass median sitting +0.65 m above terrain -> MUST be kept
    2, 100.65, -4, 2, 100.65, 4, 8, 100.65, 4,
    // Tri 2: plaza slab sitting +0.055 m (above toleranceM) -> MUST be kept
    -8, 100.055, 2, -8, 100.055, 8, -2, 100.055, 8,
  ]);
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;

  const greenChunk = extractWalkableTopTrianglesFromLayer(
    { positions, normals },
    {
      kind: SURFACE_KIND_TERRAIN,
      roadClass: 7,
      skipMatchingTerrain: {
        rawHeightsY: grid.heightsY,
        gradedHeightsY: grid.heightsY,
        srcN: N,
        tileSizeM: tileSize,
        spacingM: spacing,
        toleranceM: 0.028,
      },
    }
  );
  assert.equal(greenChunk.count, 2, 'flat +2cm turf skipped while raised median and +5.5cm plaza kept');

  // Coplanar priority test: sidewalk (kind=1) must beat plaza/green overlay (kind=3) within 4 cm
  const swOverlay = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -8, 100.06, 2, -8, 100.06, 8, -2, 100.06, 8,
      ]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2 }
  );
  // Road quad overlapping same spot at 100.065 -> road must beat BOTH sidewalk and terrain overlay
  const merged = mergeExtraCollisionTriangles(greenChunk, swOverlay);
  const idx = buildTileRoadSurfaceIndex(
    tile,
    grid,
    grid.heightsY,
    tileSize,
    spacing,
    [],
    undefined,
    8,
    merged.tris,
    merged.meta,
    merged.count,
    undefined,
    true,
    true
  );

  const sample = createRoadSurfaceSample();
  // On raised grass median -> exact visual height 100.65
  idx.sampleWorldInPlace(tile.centerX + 4, tile.centerZ + 2, 100.6, sample);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN);
  assert.ok(Math.abs(sample.y - 100.65) < 0.01);

  // On overlapping plaza (100.055) + sidewalk (100.06) -> sidewalk wins coplanar priority
  idx.sampleWorldInPlace(tile.centerX - 6, tile.centerZ + 6, 100.06, sample);
  assert.equal(sample.kind, SURFACE_KIND_SIDEWALK);
});

test('non-elevated sidewalk above underlying terrain/plaza overlay wins even when refY is at the lower terrain', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const tile = makeTile([], 0, 0, tileSize);

  const plaza = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -10, 100.0, -10, -10, 100.0, 10, 10, 100.0, 10,
      ]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    },
    { kind: SURFACE_KIND_TERRAIN, roadClass: 6 }
  );
  const sidewalk = extractWalkableTopTrianglesFromLayer(
    {
      positions: new Float32Array([
        -10, 100.32, -10, -10, 100.32, 10, 10, 100.32, 10,
      ]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
    },
    { kind: SURFACE_KIND_SIDEWALK, roadClass: 2 }
  );
  const merged = mergeExtraCollisionTriangles(sidewalk, plaza);
  const idx = buildTileRoadSurfaceIndex(
    tile,
    grid,
    grid.heightsY,
    tileSize,
    spacing,
    [],
    undefined,
    8,
    merged.tris,
    merged.meta,
    merged.count,
    undefined,
    true,
    true
  );

  const sample = createRoadSurfaceSample();
  idx.sampleWorldInPlace(tile.centerX - 4, tile.centerZ + 4, 100.0, sample);
  assert.equal(sample.kind, SURFACE_KIND_SIDEWALK, 'sidewalk must beat hidden terrain 32cm below');
  assert.ok(Math.abs(sample.y - 100.32) < 0.01);
});

test('geometryCache encode/decode round-trips terrainOmitMask', async () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 100);
  const road = makeRoad([[-40, 0], [40, 0]], { osmId: 778, roadClass: 2, widthM: 8 });
  const tile = makeTile([road], 3, 4, tileSize);
  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);

  const mask = new Uint8Array(Math.ceil(((N - 1) * (N - 1) * 2) / 8));
  mask[0] = 0b00000101;
  mask[17] = 0b10100010;
  const encoded = await encodeGeometryBundleForCache({
    ...bundle,
    ring: 'near',
    surfaceIndex: {
      ...bundle.surfaceIndex,
      terrainOmitMask: mask,
    },
  } as Parameters<typeof encodeGeometryBundleForCache>[0]);
  const decoded = await decodeGeometryBundleFromCache(encoded);
  assert.equal(decoded.ring, 'near');
  if (decoded.ring === 'near') {
    assert.ok(decoded.surfaceIndex.terrainOmitMask instanceof Uint8Array);
    assert.equal(decoded.surfaceIndex.terrainOmitMask[0], 0b00000101);
    assert.equal(decoded.surfaceIndex.terrainOmitMask[17], 0b10100010);
  }
});





