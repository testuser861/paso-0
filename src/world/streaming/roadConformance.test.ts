import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROAD_MAX_CROSS_SLOPE,
  ROAD_MITER_LIMIT,
  ROAD_TERRAIN_CLEARANCE_M,
  SIDEWALK_CURB_HEIGHT_M,
  TERRAIN_NEAR_SAMPLE_STEP,
  buildConformedRoadProfile,
  buildTileMidGeometryBundle,
  buildTileNearGeometryBundle,
  buildTileTerrainGeometryData,
  gradeTerrainHeightsUnderRoads,
} from './aburraGeometry';
import { getSurfaceAtXZ, setDynamicSurfaceRoadSegments } from '../../game/geo';
import { computeVehicleSurfaceRumble } from '../../game/gamepad';
import type { RoadSegment } from '../../game/types';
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
    name: opts?.name ?? 'Vía de Prueba',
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

function makeTile(renderRoads: RenderRoad[], green: TileData['green'] = []): TileData {
  return {
    id: 'test-tile',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    region: 'caldas',
    boundaryGrid: { cellSizeM: 100, cols: 5, rows: 5, municipalityIds: new Array(25).fill(0), barrioIds: new Array(25).fill(0) },
    renderRoads,
    graphEdges: [],
    buildings: [],
    water: [],
    green,
    plazas: [],
    rail: [],
    pois: [],
  };
}

test('Convex hill road subdivides densely, depresses terrain roadbed, and keeps tile borders locked', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Steep convex bump right at tile center (peak +6.5 m over 35 m radius)
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => {
    const r2 = lx * lx + lz * lz;
    return 180 + 6.5 * Math.exp(-r2 / (35 * 35));
  });
  const road = makeRoad([[-250, 0], [250, 0]], { widthM: 10, roadClass: 1 });

  const prof = buildConformedRoadProfile(road, grid, tileSize, false);
  assert.ok(prof !== null);
  assert.ok(prof.count >= 100, `expected dense subdivision along 500 m road, got ${prof.count}`);

  // Endpoints remain strictly locked to tile edges
  assert.ok(Math.abs(prof.xs[0] - -250) < 0.01);
  assert.ok(Math.abs(prof.xs[prof.count - 1] - 250) < 0.01);

  // Check peak height tracks the Gaussian-smoothed hill (sigma=18 m for roadClass 1 -> ~184.3 m peak,
  // never flat chord tunneling at 180 m).
  const midIdx = Math.floor(prof.count / 2);
  assert.ok(prof.ys[midIdx] > 184.0, `road midpoint must climb convex hill, got ${prof.ys[midIdx]}`);

  // Verify terrain grading depresses every interior terrain vertex under the roadbed below roadY - clearance
  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, [prof], false);
  let checkedCorridorVerts = 0;
  const half = tileSize * 0.5;
  for (let rz = 1; rz < N - 1; rz++) {
    const lz = -half + rz * spacing;
    if (Math.abs(lz) > prof.halfW) continue;
    for (let cx = 1; cx < N - 1; cx++) {
      const lx = -half + cx * spacing;
      // Find nearest road profile station X
      let bestK = 0;
      let bestDx = Infinity;
      for (let k = 0; k < prof.count; k++) {
        const dx = Math.abs(prof.xs[k] - lx);
        if (dx < bestDx) {
          bestDx = dx;
          bestK = k;
        }
      }
      const roadLow = Math.min(prof.leftYs[bestK], prof.rightYs[bestK]);
      const terrainY = graded[rz * N + cx];
      assert.ok(
        terrainY <= roadLow - ROAD_TERRAIN_CLEARANCE_M + 0.05,
        `terrain poke-through at (${lx.toFixed(1)}, ${lz.toFixed(1)}): terrain=${terrainY.toFixed(3)} roadLow=${roadLow.toFixed(3)}`
      );
      checkedCorridorVerts++;
    }
  }
  assert.ok(checkedCorridorVerts > 100);

  // Tile border vertices MUST remain strictly unmodified for zero inter-tile seams
  for (let i = 0; i < N; i++) {
    assert.equal(graded[i], grid.heightsY[i]); // north
    assert.equal(graded[(N - 1) * N + i], grid.heightsY[(N - 1) * N + i]); // south
    assert.equal(graded[i * N], grid.heightsY[i * N]); // west
    assert.equal(graded[i * N + (N - 1)], grid.heightsY[i * N + (N - 1)]); // east
  }

  // buildTileTerrainGeometryData with optional roads matches exact border contract
  const terrainGeom = buildTileTerrainGeometryData(
    grid,
    tileSize,
    spacing,
    undefined,
    true,
    TERRAIN_NEAR_SAMPLE_STEP,
    [road]
  );
  assert.equal(terrainGeom.positions[0], -half);
  assert.equal(terrainGeom.positions[1], grid.heightsY[0]);
});

test('Steep Andean side-slope clamps road cross-slope banking and emits tilted unit normals', () => {
  const N = 126;
  const tileSize = 500;
  // Road runs along +X across a 35% hillside sloping steeply in Z
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 220 + lz * 0.35 + Math.sin(lx * 0.03) * 2.5);
  const road = makeRoad([[-150, 0], [150, 0]], { widthM: 12, roadClass: 0 });

  const prof = buildConformedRoadProfile(road, grid, tileSize, false);
  assert.ok(prof !== null);

  let maxCrossSlope = 0;
  let sawTiltedNormal = false;
  for (let i = 0; i < prof.count; i++) {
    const slope = Math.abs(prof.leftYs[i] - prof.rightYs[i]) / (prof.halfW * 2);
    if (slope > maxCrossSlope) maxCrossSlope = slope;

    const nLen = Math.hypot(prof.nxs[i], prof.nys[i], prof.nzs[i]);
    assert.ok(Math.abs(nLen - 1) < 1e-4, `non-unit normal at ${i}: len=${nLen}`);
    assert.ok(prof.nys[i] > 0.7, `normal must point upward at ${i}: ny=${prof.nys[i]}`);
    if (Math.hypot(prof.nxs[i], prof.nzs[i]) > 0.03) sawTiltedNormal = true;
  }

  assert.ok(
    maxCrossSlope <= ROAD_MAX_CROSS_SLOPE + 1e-3,
    `cross-slope ${maxCrossSlope.toFixed(4)} exceeded limit ${ROAD_MAX_CROSS_SLOPE}`
  );
  assert.ok(sawTiltedNormal, 'sloped hillside road normals should tilt with terrain/banking');
});

test('Curved road with 90-degree bend and tight hairpin stays miter-bounded without spikes or NaNs', () => {
  const N = 126;
  const tileSize = 500;
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 150 + lx * 0.04 - lz * 0.03);
  const curvedRoad = makeRoad(
    [
      [-120, -40],
      [-20, -40],
      [20, -40],
      [20, 40],
      [10, 40], // tight hairpin back
      [10, 100],
    ],
    { widthM: 8, roadClass: 2 }
  );

  const prof = buildConformedRoadProfile(curvedRoad, grid, tileSize, false);
  assert.ok(prof !== null);
  assert.ok(prof.count > 15, 'corner filleting + resampling should smooth bends');
  assert.ok(Math.abs(prof.xs[0] - -120) < 0.01 && Math.abs(prof.zs[0] - -40) < 0.01);
  assert.ok(
    Math.abs(prof.xs[prof.count - 1] - 10) < 0.01 && Math.abs(prof.zs[prof.count - 1] - 100) < 0.01
  );

  const maxOffset = prof.halfW * ROAD_MITER_LIMIT + 1e-3;
  for (let i = 0; i < prof.count; i++) {
    assert.ok(Number.isFinite(prof.xs[i]) && Number.isFinite(prof.ys[i]) && Number.isFinite(prof.zs[i]));
    assert.ok(Math.hypot(prof.lOffX[i], prof.lOffZ[i]) <= maxOffset, 'miter spike detected on left edge');
    assert.ok(Math.hypot(prof.rOffX[i], prof.rOffZ[i]) <= maxOffset, 'miter spike detected on right edge');
  }
});

test('Near & mid bundles conform parks beneath roads, build mitered sidewalks, and emit zero NaNs', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Sloped hill with a park spanning the road
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 200 + lx * 0.08 + lz * 0.06);
  const road = makeRoad([[-100, 0], [0, 0], [40, 40], [100, 60]], { widthM: 8, roadClass: 2 });
  const park: TileData['green'][number] = {
    osmId: 500,
    kind: 1,
    name: 'Parque Ladera',
    ptsDm: [-600, -400, 600, -400, 600, 400, -600, 400],
  };
  const tile = makeTile([road], [park]);

  const near = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);
  assert.ok(near.roads !== null && near.roads.positions.length > 0);
  assert.ok(near.sidewalks !== null && near.sidewalks.positions.length > 0);
  assert.ok(near.green !== null && near.green.positions.length > 0);

  // Park vertices MUST follow the hillside (NOT a flat avgY slab!)
  let minGreenY = Infinity;
  let maxGreenY = -Infinity;
  for (let i = 1; i < near.green.positions.length; i += 3) {
    const y = near.green.positions[i];
    assert.ok(Number.isFinite(y));
    if (y < minGreenY) minGreenY = y;
    if (y > maxGreenY) maxGreenY = y;
  }
  assert.ok(
    maxGreenY - minGreenY > 8.0,
    `sloped park must conform to hill instead of flat avgY (span=${(maxGreenY - minGreenY).toFixed(2)} m)`
  );

  // Park vertices directly under the road corridor must stay BELOW the actual emitted road surface
  const rPos = near.roads.positions;
  const rNrm = near.roads.normals;
  const sampleActualRoadY = (qx: number, qz: number): number | null => {
    for (let t = 0; t < rPos.length; t += 9) {
      if ((rNrm[t + 1] + rNrm[t + 4] + rNrm[t + 7]) / 3 < 0.7) continue;
      const ax = rPos[t], ay = rPos[t + 1], az = rPos[t + 2];
      const bx = rPos[t + 3], by = rPos[t + 4], bz = rPos[t + 5];
      const cx = rPos[t + 6], cy = rPos[t + 7], cz = rPos[t + 8];
      const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(denom) < 1e-6) continue;
      const u = ((bz - cz) * (qx - cx) + (cx - bx) * (qz - cz)) / denom;
      const v = ((cz - az) * (qx - cx) + (ax - cx) * (qz - cz)) / denom;
      const w = 1 - u - v;
      if (u >= -1e-4 && v >= -1e-4 && w >= -1e-4) {
        return u * ay + v * by + w * cy;
      }
    }
    return null;
  };
  for (let i = 0; i < near.green.positions.length; i += 3) {
    const gx = near.green.positions[i];
    const gy = near.green.positions[i + 1];
    const gz = near.green.positions[i + 2];
    if (gx >= -80 && gx <= -10 && Math.abs(gz) < 2.5) {
      const roadAtPt = sampleActualRoadY(gx, gz);
      assert.ok(roadAtPt !== null, `expected road deck triangle under (${gx.toFixed(1)}, ${gz.toFixed(1)})`);
      assert.ok(
        gy < roadAtPt + 0.002,
        `park vertex poked above road at (${gx.toFixed(1)}, ${gz.toFixed(1)}): green=${gy.toFixed(3)} road=${roadAtPt.toFixed(3)}`
      );
    }
  }

  // Sidewalk top sits cleanly above road edge by SIDEWALK_CURB_HEIGHT_M
  let maxSidewalkY = -Infinity;
  for (let i = 1; i < near.sidewalks.positions.length; i += 3) {
    assert.ok(Number.isFinite(near.sidewalks.positions[i]));
    if (near.sidewalks.positions[i] > maxSidewalkY) maxSidewalkY = near.sidewalks.positions[i];
  }
  let maxRoadY = -Infinity;
  for (let i = 1; i < near.roads.positions.length; i += 3) {
    assert.ok(Number.isFinite(near.roads.positions[i]));
    if (near.roads.positions[i] > maxRoadY) maxRoadY = near.roads.positions[i];
  }
  assert.ok(
    maxSidewalkY >= maxRoadY + SIDEWALK_CURB_HEIGHT_M - 0.05,
    `sidewalk top (${maxSidewalkY.toFixed(3)}) must clear road (${maxRoadY.toFixed(3)})`
  );

  // Mid-ring bundle builds cleanly with higher clearance lift than near-ring
  const mid = buildTileMidGeometryBundle(tile, grid, tileSize, spacing);
  assert.ok(mid.roads !== null && mid.roads.positions.length > 0);
  const prof = buildConformedRoadProfile(road, grid, tileSize, false)!;
  const midProf = buildConformedRoadProfile(road, grid, tileSize, true)!;
  assert.ok(midProf.yOff > prof.yOff, 'mid-ring roads should carry extra clearance lift over coarse terrain');
});

test('Valle dynamic road segments classify asphalt cleanly with zero controller vibration on asphalt', () => {
  const segs: RoadSegment[] = [
    {
      id: 'aburra-test-hwy',
      aId: 'osm_1',
      bId: 'osm_2',
      ax: 1000,
      az: 2000,
      bx: 1120,
      bz: 2000,
      widthM: 10,
      roadClass: 1,
      isMain: true,
      roadName: 'Autopista Sur',
    },
    {
      id: 'aburra-test-street',
      aId: 'osm_3',
      bId: 'osm_4',
      ax: 1000,
      az: 2100,
      bx: 1100,
      bz: 2100,
      widthM: 7,
      roadClass: 3,
      isMain: false,
      roadName: 'Calle Prueba',
    },
  ];

  // Before registering dynamic segments, coordinates far outside Caldas clásico read as offroad
  setDynamicSurfaceRoadSegments(null);
  assert.equal(getSurfaceAtXZ(1060, 2000), 'offroad');

  try {
    setDynamicSurfaceRoadSegments(segs);

    const hwySurface = getSurfaceAtXZ(1060, 2000);
    const streetSurface = getSurfaceAtXZ(1050, 2100);
    const sidewalkSurface = getSurfaceAtXZ(1060, 2006.2); // just outside halfW (5 m + 0.35 m)
    const offroadSurface = getSurfaceAtXZ(1060, 2040);

    assert.equal(hwySurface, 'asphalt_smooth');
    assert.equal(streetSurface, 'asphalt_urban');
    assert.equal(sidewalkSurface, 'cobblestone');
    assert.equal(offroadSurface, 'offroad');

    const hwyRumble = computeVehicleSurfaceRumble({
      surface: hwySurface,
      prevSurface: hwySurface,
      speedMs: 22,
      maxSpeedMs: 36,
      lateralSpeedMs: 0,
      handbrake: false,
      vehicleKind: 'taxi',
      distTraveledM: 140,
      suspVel: 0,
    });
    assert.equal(hwyRumble.weakMagnitude, 0, 'Valle highway asphalt must not vibrate controller');
    assert.equal(hwyRumble.strongMagnitude, 0, 'Valle highway asphalt must not vibrate controller');

    const streetRumble = computeVehicleSurfaceRumble({
      surface: streetSurface,
      prevSurface: streetSurface,
      speedMs: 14,
      maxSpeedMs: 36,
      lateralSpeedMs: 0,
      handbrake: false,
      vehicleKind: 'taxi',
      distTraveledM: 60,
      suspVel: 0,
    });
    assert.equal(streetRumble.weakMagnitude, 0, 'Valle urban asphalt must not vibrate controller');
    assert.equal(streetRumble.strongMagnitude, 0, 'Valle urban asphalt must not vibrate controller');

    const offroadRumble = computeVehicleSurfaceRumble({
      surface: offroadSurface,
      prevSurface: offroadSurface,
      speedMs: 14,
      maxSpeedMs: 36,
      lateralSpeedMs: 0,
      handbrake: false,
      vehicleKind: 'taxi',
      distTraveledM: 60,
      suspVel: 0,
    });
    assert.ok(offroadRumble.strongMagnitude > 0.1, 'Offroad outside Valle streets must still vibrate');
  } finally {
    // Always restore Caldas clásico grid
    setDynamicSurfaceRoadSegments(null);
  }
});
