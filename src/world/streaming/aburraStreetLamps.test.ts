import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABURRA_LAMP_CROSSING_CLEARANCE_M,
  ABURRA_LAMP_MIN_SPACING_ANY_M,
  ABURRA_LAMP_RAIL_CABLE_CLEARANCE_M,
  ABURRA_LAMP_RAIL_SURFACE_CLEARANCE_M,
  ABURRA_LAMP_RAIL_VIADUCT_CLEARANCE_M,
  ABURRA_LAMP_SIGNAL_CLEARANCE_M,
  ABURRA_LAMP_TILE_BORDER_INSET_M,
  ABURRA_LAMP_TREE_CLEARANCE_M,
  ABURRA_LAMP_UTILITY_SLOPE_THRESHOLD,
  ABURRA_LAMP_VARIANT_SPECS,
  classifyAburraLampVariant,
  computeCurvatureSpacingFactor,
  generateAburraTileStreetLamps,
  getAburraLampSpacingForRoadClass,
  hasUtilityTransformer,
} from './aburraStreetLamps';
import { createAburraPropGeometries } from '../../game3d/aburraPropModels';
import {
  createLampPoolLightmap,
  LAMP_LIGHTMAP_TEX_SIZE,
  LAMP_LIGHTMAP_WORLD_SIZE_M,
  sampleLampLightmapCPU,
} from '../../game3d/lampPoolLightmap';
import {
  PARQUE_MONUMENTS,
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  PARQUE_PRINCIPAL_LAMPS,
  PARQUE_SIDE_KIOSKS,
} from '../../game/parquePrincipalLayout';
import { buildTilePropPlacements } from './geometry/propsAndBuildings';
import { SIDEWALK_CURB_HEIGHT_M, type ConformedRoadProfile } from './geometry/common';
import type { ComputedJunction } from './roadJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeFlatGrid(tileSizeM = 500, heightY = 10): DecodedHeightGrid {
  const cells = 10;
  const side = cells + 1;
  const heightsY = new Float32Array(side * side);
  heightsY.fill(heightY);
  return {
    cells,
    heightsY,
    minY: heightY,
    maxY: heightY,
  } as unknown as DecodedHeightGrid;
}

function makeSlopedGrid(tileSizeM = 500, baseHeightY = 10, slopeX = 0.1): DecodedHeightGrid {
  const cells = 10;
  const side = cells + 1;
  const heightsY = new Float32Array(side * side);
  for (let iz = 0; iz < side; iz++) {
    for (let ix = 0; ix < side; ix++) {
      const x = -tileSizeM * 0.5 + (ix / cells) * tileSizeM;
      heightsY[iz * side + ix] = baseHeightY + x * slopeX;
    }
  }
  return {
    cells,
    heightsY,
    minY: baseHeightY - tileSizeM * 0.5 * Math.abs(slopeX),
    maxY: baseHeightY + tileSizeM * 0.5 * Math.abs(slopeX),
  } as unknown as DecodedHeightGrid;
}

function makeProfile(
  osmId: number,
  roadClass: number,
  widthM: number,
  pts: Array<[number, number, number]>,
  opts: { bridge?: boolean; tunnel?: boolean; layer?: number } = {}
): ConformedRoadProfile {
  const count = pts.length;
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const zs = new Float32Array(count);
  const nxs = new Float32Array(count);
  const nzs = new Float32Array(count);
  const dists = new Float32Array(count);
  const ptsDm: number[] = [];
  let acc = 0;
  for (let i = 0; i < count; i++) {
    xs[i] = pts[i][0];
    ys[i] = pts[i][1];
    zs[i] = pts[i][2];
    ptsDm.push(Math.round(pts[i][0] * 10), Math.round(pts[i][2] * 10));
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
    dists[i] = acc;
    nxs[i] = 0;
    nzs[i] = 1;
  }
  const road: RenderRoad = {
    osmId,
    roadClass,
    widthM,
    oneway: 0,
    name: `Via ${osmId}`,
    bridge: Boolean(opts.bridge),
    tunnel: Boolean(opts.tunnel),
    layer: opts.layer ?? (opts.bridge ? 1 : opts.tunnel ? -1 : 0),
    ptsDm,
  };
  return {
    road,
    halfW: widthM * 0.5,
    xs,
    ys,
    zs,
    nxs,
    nzs,
    dists,
    count,
  } as unknown as ConformedRoadProfile;
}

function makeBaseTile(overrides: Partial<TileData> = {}): TileData {
  return {
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    tileSize: 500,
    renderRoads: [],
    buildings: [],
    water: [],
    green: [],
    plazas: [],
    rail: [],
    pois: [],
    trees: [],
    streetLamps: [],
    trafficSignals: [],
    ...overrides,
  } as unknown as TileData;
}

test('getAburraLampSpacingForRoadClass skips footways/narrow service lanes and spaces bridges wider', () => {
  assert.equal(getAburraLampSpacingForRoadClass(5, 3.0).skip, true);
  assert.equal(getAburraLampSpacingForRoadClass(4, 3.5).skip, true);
  assert.equal(getAburraLampSpacingForRoadClass(4, 5.0).skip, false);
  assert.equal(getAburraLampSpacingForRoadClass(4, 5.0).alternateSides, false);
  assert.ok(getAburraLampSpacingForRoadClass(0, 10, true).spacingM > getAburraLampSpacingForRoadClass(0, 10, false).spacingM);
  assert.ok(getAburraLampSpacingForRoadClass(2, 7).alternateSides);
});

test('generates alternating sidewalk lamps facing road centerline with raised curb elevation', () => {
  const prof = makeProfile(100, 2, 7.0, [
    [-120, 10, 0],
    [120, 10, 0],
  ]);
  const tile = makeBaseTile();
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [prof],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  assert.ok(lamps.length >= 6, `expected >= 6 lamps along 240m street, got ${lamps.length}`);
  let posSide = 0;
  let negSide = 0;
  for (let i = 0; i < lamps.length; i++) {
    const l = lamps[i];
    assert.equal(l.hasSidewalk, true);
    assert.ok(Math.abs(l.y - (10 + SIDEWALK_CURB_HEIGHT_M)) < 1e-3);
    // Facing vector (cos rotY, -sin rotY) must point back toward z = 0
    const fz = -Math.sin(l.rotY);
    if (l.z > 0) {
      posSide++;
      assert.ok(fz < -0.95, `expected lamp on +Z side to face -Z, got fz=${fz}`);
    } else {
      negSide++;
      assert.ok(fz > 0.95, `expected lamp on -Z side to face +Z, got fz=${fz}`);
    }
    // Check spacing against all later lamps
    for (let j = i + 1; j < lamps.length; j++) {
      const dist = Math.hypot(l.x - lamps[j].x, l.z - lamps[j].z);
      assert.ok(dist >= ABURRA_LAMP_MIN_SPACING_ANY_M - 1e-3, `lamps too close: ${dist}`);
    }
  }
  assert.ok(posSide > 0 && negSide > 0, 'expected alternating lamps on both sidewalks');
});

test('skips tunnels and places bridge lamps elevated over water without dropping to river level', () => {
  const tunnel = makeProfile(1, 1, 7.0, [[-100, 10, -40], [100, 10, -40]], { tunnel: true });
  const bridge = makeProfile(2, 1, 8.0, [[-100, 22, 40], [100, 22, 40]], { bridge: true });
  const tile = makeBaseTile({
    water: [
      {
        osmId: 99,
        isRiver: true,
        isPolygon: false,
        widthDm: 300,
        name: 'Rio Medellin',
        ptsDm: [0, -1000, 0, 1000],
      },
    ],
  });
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [tunnel, bridge],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  assert.ok(lamps.length >= 4);
  for (const l of lamps) {
    assert.ok(l.z > 30, `tunnel should have no lamps, got z=${l.z}`);
    assert.equal(l.hasSidewalk, false);
    assert.ok(Math.abs(l.y - 22.04) < 1e-3, `bridge lamp should sit on deck y=22.04, got ${l.y}`);
  }
});

test('preserves real OSM street lamps, avoids buildings/water, and respects border inset', () => {
  const road = makeProfile(10, 2, 7.0, [[-248, 10, 0], [248, 10, 0]]);
  const tile = makeBaseTile({
    streetLamps: [{ osmId: 500, xDm: 0, zDm: 40, yDm: 100 }],
    buildings: [
      {
        osmId: 600,
        styleCode: 0,
        floors: 4,
        heightDm: 120,
        baseYdm: 100,
        name: 'Edificio',
        polyDm: [200, 20, 600, 20, 600, 200, 200, 200],
      },
    ],
    water: [
      {
        osmId: 700,
        isRiver: true,
        isPolygon: false,
        widthDm: 180,
        name: 'Quebrada',
        ptsDm: [-1000, -500, -1000, 500],
      },
    ],
  });
  const grid = makeFlatGrid(500, 10);
  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [road],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  // Real OSM lamp preserved at (0, 4)
  assert.ok(lamps.some((l) => Math.abs(l.x) < 0.01 && Math.abs(l.z - 4.0) < 0.01));

  // Procedural lamps respect border inset and avoid building + river + OSM lamp proximity
  const half = 250 - ABURRA_LAMP_TILE_BORDER_INSET_M;
  for (const l of lamps) {
    if (Math.abs(l.x) < 0.01 && Math.abs(l.z - 4.0) < 0.01) continue;
    assert.ok(Math.abs(l.x) <= half + 1e-3 && Math.abs(l.z) <= half + 1e-3);
    // Not inside building [20..60] x [2..20]
    assert.ok(!(l.x >= 20 && l.x <= 60 && l.z >= 2 && l.z <= 20));
    // Not in river centered at x = -100 (width 18 => halfW ~ 9.5)
    assert.ok(Math.abs(l.x + 100) > 8.0);
    // Respects spacing around real OSM lamp at (0, 4)
    const distOsm = Math.hypot(l.x - 0, l.z - 4.0);
    assert.ok(distOsm >= ABURRA_LAMP_MIN_SPACING_ANY_M - 1e-3);
  }
});

test('computes hillside longitudinal slope gradient cleanly for pool alignment and is deterministic', () => {
  const slopedRoad = makeProfile(55, 2, 7.0, [
    [-100, 0, 0],
    [100, 20, 0],
  ]);
  const tile = makeBaseTile();
  const grid = makeSlopedGrid(500, 10, 0.1);

  const runA = generateAburraTileStreetLamps({ tile, roadProfiles: [slopedRoad], gradedGrid: grid, tileSizeM: 500 });
  const runB = generateAburraTileStreetLamps({ tile, roadProfiles: [slopedRoad], gradedGrid: grid, tileSizeM: 500 });
  assert.deepEqual(runA, runB);
  assert.ok(runA.length >= 4);
  for (const l of runA) {
    assert.ok(Math.abs((l.slopeX ?? 0) - 0.1) < 1e-3, `expected slopeX ~0.1, got ${l.slopeX}`);
    assert.ok(Math.abs(l.slopeZ ?? 0) < 1e-3);
  }
});

test('excludes crossings, traffic signals, single trees, and tree rows with real clearances', () => {
  const road = makeProfile(201, 2, 7.0, [[-120, 10, 0], [120, 10, 0]]);
  // Nominal stations for roadClass=2 (spacing 30, first at 10): x = -110, -80, -50, -20, 10, 40, 70, 100
  const tile = makeBaseTile({
    crossings: [{ osmId: 1, kind: 'crossing', xDm: -1100, zDm: 40, yDm: 100 }], // (-110, 4)
    trafficSignals: [{ osmId: 2, xDm: -800, zDm: -40, yDm: 100 }], // (-80, -4)
    trees: [
      { osmId: 3, kind: 'tree', ptsDm: [-500, 40] }, // (-50, 4)
      { osmId: 4, kind: 'tree_row', ptsDm: [100, -40, 400, -40] }, // (10,-4)..(40,-4) every 8m
    ],
  });
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [road],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  assert.ok(lamps.length >= 4, `expected nudged/remaining lamps, got ${lamps.length}`);
  for (const l of lamps) {
    assert.ok(
      Math.hypot(l.x - -110, l.z - 4) >= ABURRA_LAMP_CROSSING_CLEARANCE_M - 1e-3,
      `lamp too close to crossing: (${l.x}, ${l.z})`
    );
    assert.ok(
      Math.hypot(l.x - -80, l.z - -4) >= ABURRA_LAMP_SIGNAL_CLEARANCE_M - 1e-3,
      `lamp too close to traffic signal: (${l.x}, ${l.z})`
    );
    assert.ok(
      Math.hypot(l.x - -50, l.z - 4) >= ABURRA_LAMP_TREE_CLEARANCE_M - 1e-3,
      `lamp too close to tree: (${l.x}, ${l.z})`
    );
    // Tree row runs x = 10..40 at z = -4 every 8 m (10, 18, 26, 34)
    for (const tx of [10, 18, 26, 34]) {
      assert.ok(
        Math.hypot(l.x - tx, l.z - -4) >= ABURRA_LAMP_TREE_CLEARANCE_M - 1e-3,
        `lamp too close to tree_row trunk (${tx}, -4): (${l.x}, ${l.z})`
      );
    }
  }
});

test('excludes surface/viaduct/cable rail corridors, ignores tunnels, and allows poles far beneath elevated lines', () => {
  const roadGround = makeProfile(301, 1, 7.0, [[-120, 10, 0], [120, 10, 0]]);
  const roadBridge = makeProfile(302, 1, 7.0, [[-120, 10, 60], [120, 10, 60]], { bridge: true });
  const tile = makeBaseTile({
    rail: [
      // Surface tram crossing at x = -80 (y = 10, within 8.5 m)
      { osmId: 10, kind: 'tram', bridge: false, tunnel: false, layer: 0, name: 'Tranvia', ptsDm: [-800, -400, -800, 1000], yDm: [100, 100] },
      // Elevated subway viaduct at x = -20 (y = 15, within 8.5 m => blocked)
      { osmId: 11, kind: 'subway', bridge: true, tunnel: false, layer: 1, name: 'Metro', ptsDm: [-200, -400, -200, 1000], yDm: [150, 150] },
      // Very high Metrocable directly over nominal station x = 52 (y = 28, delta 18 m > 8.5 m => allowed underneath)
      { osmId: 12, kind: 'gondola', bridge: false, tunnel: false, layer: 2, name: 'Metrocable', ptsDm: [520, -400, 520, 1000], yDm: [280, 280] },
      // Cable car at low elevation x = 100 (y = 14, within 8.5 m => blocked)
      { osmId: 13, kind: 'cable_car', bridge: false, tunnel: false, layer: 1, name: 'Cable bajo', ptsDm: [1000, -400, 1000, 1000], yDm: [140, 140] },
      // Underground tunnel at x = -50 (ignored)
      { osmId: 14, kind: 'subway', bridge: false, tunnel: true, layer: -1, name: 'Tunel', ptsDm: [-500, -400, -500, 1000], yDm: [100, 100] },
    ],
  });
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [roadGround, roadBridge],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  assert.ok(lamps.length >= 6);
  for (const l of lamps) {
    assert.ok(Math.abs(l.x - -80) >= ABURRA_LAMP_RAIL_SURFACE_CLEARANCE_M - 0.05, `tram blocked failed at x=${l.x}`);
    assert.ok(Math.abs(l.x - -20) >= ABURRA_LAMP_RAIL_VIADUCT_CLEARANCE_M - 0.05, `subway viaduct blocked failed at x=${l.x}`);
    assert.ok(Math.abs(l.x - 100) >= ABURRA_LAMP_RAIL_CABLE_CLEARANCE_M - 0.05, `low cable car blocked failed at x=${l.x}`);
  }
  // High cable car at x = 52 should NOT suppress the nominal station right underneath it
  assert.ok(lamps.some((l) => Math.abs(l.x - 52) < 1.0), 'expected lamp underneath high gondola cable');
});

test('places priority corner lamps facing inward at owned junctions and rejects junction interiors', () => {
  const mkCorner = (px: number, pz: number, outNx: number, outNz: number) => ({
    ptsX: [px - outNz * 2, px, px + outNz * 2],
    ptsZ: [pz + outNx * 2, pz, pz - outNx * 2],
    outNX: [outNx, outNx, outNx],
    outNZ: [outNz, outNz, outNz],
  });

  const junction = {
    id: 'j_test_1',
    centerX: 0,
    centerZ: 0,
    ownedByTile: true,
    minRoadClass: 2,
    legs: [{}, {}, {}, {}],
    corners: [
      mkCorner(8, 8, Math.SQRT1_2, Math.SQRT1_2),
      mkCorner(-8, 8, -Math.SQRT1_2, Math.SQRT1_2),
    ],
    polyX: [-10, 10, 10, -10],
    polyZ: [-10, -10, 10, 10],
    surfaceY: 10,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    minX: -10,
    maxX: 10,
    minZ: -10,
    maxZ: 10,
  } as unknown as ComputedJunction;

  const roadA = makeProfile(401, 2, 7.0, [[-80, 10, 0], [80, 10, 0]]);
  const tile = makeBaseTile();
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [roadA],
    gradedGrid: grid,
    tileSizeM: 500,
    junctions: [junction],
  });

  // Expect corner lamps near (±8, 8) facing inward toward (0, 0)
  const cornerLamps = lamps.filter((l) => Math.hypot(Math.abs(l.x) - 8, l.z - 8) < 4.0);
  assert.equal(cornerLamps.length, 2, `expected 2 corner lamps, got ${cornerLamps.length}`);
  for (const l of cornerLamps) {
    const fx = Math.cos(l.rotY);
    const fz = -Math.sin(l.rotY);
    const toCenterDot = fx * -l.x + fz * -l.z;
    assert.ok(toCenterDot > 0, `expected corner lamp to face inward toward junction center`);
  }
  // No lamp placed inside junction interior polygon [-10..10] x [-10..10]
  for (const l of lamps) {
    assert.ok(
      !(Math.abs(l.x) < 9.9 && Math.abs(l.z) < 9.9),
      `lamp placed inside junction interior: (${l.x}, ${l.z})`
    );
  }
});

test('computeCurvatureSpacingFactor compresses spacing monotonically up to 28% on tight curves', () => {
  const straight = computeCurvatureSpacingFactor(1, 0, 1, 0);
  const gentle = computeCurvatureSpacingFactor(1, 0, Math.cos(Math.PI / 18), Math.sin(Math.PI / 18)); // 10 deg
  const medium = computeCurvatureSpacingFactor(1, 0, Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)); // 30 deg
  const sharp = computeCurvatureSpacingFactor(1, 0, Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)); // 60 deg
  assert.equal(straight, 1.0);
  assert.equal(gentle, 1.0);
  assert.ok(medium < 1.0 && medium > 0.72, `expected intermediate curve factor, got ${medium}`);
  assert.equal(sharp, 0.72);

  // Curved polyline should yield more lamps than a straight polyline of identical length
  const straightPts: Array<[number, number, number]> = [
    [-100, 10, 0],
    [-50, 10, 0],
    [0, 10, 0],
    [50, 10, 0],
    [100, 10, 0],
  ];
  const curvedPts: Array<[number, number, number]> = [];
  const segs = 8;
  const radius = 65;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI;
    curvedPts.push([Math.cos(a) * radius, 10, Math.sin(a) * radius]);
  }
  const tile = makeBaseTile();
  const grid = makeFlatGrid(500, 10);
  const straightLamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [makeProfile(501, 2, 7.0, straightPts)],
    gradedGrid: grid,
    tileSizeM: 500,
  });
  const curvedLamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [makeProfile(502, 2, 7.0, curvedPts)],
    gradedGrid: grid,
    tileSizeM: 500,
  });
  assert.ok(
    curvedLamps.length >= straightLamps.length,
    `expected curved road (${curvedLamps.length}) to have >= lamps than straight (${straightLamps.length})`
  );
});

test('nudges lamps longitudinally by +-1.5/3.0m instead of dropping or flipping sides on point obstacles', () => {
  const road = makeProfile(601, 2, 7.0, [[-40, 10, 0], [40, 10, 0]]);
  // First nominal station is s=10 => x = -30, preferred side = +1 => z = -lateralDist (~ -3.98)
  // Place a single tree right on (-30, -4)
  const tile = makeBaseTile({
    trees: [{ osmId: 901, kind: 'tree', ptsDm: [-300, -40] }],
  });
  const grid = makeFlatGrid(500, 10);
  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [road],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  // Lamp should still exist near x = -30 on the same side (z < 0), nudged ~3.0 m away from (-30, -4)
  const nudged = lamps.find((l) => l.x > -34 && l.x < -26 && l.z < 0);
  assert.ok(nudged, `expected nudged lamp near (-30, -4) on z<0 side, got ${JSON.stringify(lamps)}`);
  const offset = Math.abs(nudged.x - -30);
  assert.ok(offset >= ABURRA_LAMP_TREE_CLEARANCE_M - 0.1, `expected nudge to clear tree radius, got offset=${offset}`);
});

test('balances limited tile lamp budget fairly across quadrants before backfilling', () => {
  // Primary avenue running across -X half (Q0 and Q2)
  const westAve = makeProfile(701, 0, 10.0, [[-200, 10, -180], [-200, 10, 180]]);
  const westAve2 = makeProfile(702, 0, 10.0, [[-120, 10, -180], [-120, 10, 180]]);
  // Secondary road running across +X half (Q1 and Q3)
  const eastRoad = makeProfile(703, 2, 7.0, [[120, 10, -180], [120, 10, 180]]);
  const tile = makeBaseTile();
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [westAve, westAve2, eastRoad],
    gradedGrid: grid,
    tileSizeM: 500,
    maxLampsPerTile: 16,
  });

  assert.equal(lamps.length, 16);
  const eastCount = lamps.filter((l) => l.x > 0).length;
  const westCount = lamps.filter((l) => l.x < 0).length;
  assert.ok(eastCount >= 4, `expected soft quadrant cap to preserve east road lamps, got east=${eastCount}, west=${westCount}`);
  assert.ok(westCount >= 4, `expected west road lamps too, got east=${eastCount}, west=${westCount}`);
});

test('assigns Medellín lamp variants deterministically across avenue, cobra, utility, and ornamental plaza lamps', () => {
  assert.equal(classifyAburraLampVariant({ roadClass: 0 }), 'avenue');
  assert.equal(classifyAburraLampVariant({ roadClass: 1 }), 'avenue');
  assert.equal(classifyAburraLampVariant({ roadClass: 2, isBridge: true }), 'avenue');
  assert.equal(classifyAburraLampVariant({ roadClass: 2, slopeMag: 0.02 }), 'cobra');
  assert.equal(classifyAburraLampVariant({ roadClass: 2, slopeMag: ABURRA_LAMP_UTILITY_SLOPE_THRESHOLD }), 'utility');
  assert.equal(classifyAburraLampVariant({ roadClass: 3 }), 'utility');
  assert.equal(classifyAburraLampVariant({ roadClass: 4 }), 'utility');
  assert.equal(classifyAburraLampVariant({ roadClass: 3, inPlazaOrPark: true }), 'ornamental');

  // Transformer hash is deterministic and produces a realistic ~22% subset
  let txCount = 0;
  for (let i = 0; i < 400; i++) {
    const a = hasUtilityTransformer(i * 17.5, -i * 11.25);
    const b = hasUtilityTransformer(i * 17.5, -i * 11.25);
    assert.equal(a, b);
    if (a) txCount++;
  }
  assert.ok(txCount > 45 && txCount < 140, `expected ~22% utility transformers out of 400, got ${txCount}`);

  // Generate a tile containing an avenue, standard road, local hillside road, and plaza
  const ave = makeProfile(801, 0, 10.0, [[-150, 10, -100], [150, 10, -100]]);
  const collector = makeProfile(802, 2, 7.0, [[-150, 10, -30], [150, 10, -30]]);
  const local = makeProfile(803, 3, 6.0, [[-150, 10, 40], [150, 10, 40]]);
  const tile = makeBaseTile({
    plazas: [
      {
        osmId: 999,
        name: 'Parque Central',
        ptsDm: [-300, 900, 300, 900, 300, 1500, -300, 1500], // 60m x 60m plaza
      },
    ],
  });
  const grid = makeFlatGrid(500, 10);

  const lamps = generateAburraTileStreetLamps({
    tile,
    roadProfiles: [ave, collector, local],
    gradedGrid: grid,
    tileSizeM: 500,
  });

  const variants = new Set(lamps.map((l) => l.lampVariant));
  assert.ok(variants.has('avenue'), 'expected avenue lamps');
  assert.ok(variants.has('cobra'), 'expected cobra lamps');
  assert.ok(variants.has('utility'), 'expected utility lamps');
  assert.ok(variants.has('ornamental'), 'expected ornamental plaza lamps');
});

test('variant geometries and shared specs stay aligned, non-empty, low-poly, and disposable', () => {
  assert.ok(ABURRA_LAMP_VARIANT_SPECS.avenue.lensHeightM > ABURRA_LAMP_VARIANT_SPECS.utility.lensHeightM);
  assert.ok(ABURRA_LAMP_VARIANT_SPECS.utility.lensHeightM > ABURRA_LAMP_VARIANT_SPECS.cobra.lensHeightM);
  assert.ok(ABURRA_LAMP_VARIANT_SPECS.cobra.lensHeightM > ABURRA_LAMP_VARIANT_SPECS.ornamental.lensHeightM);
  assert.equal(ABURRA_LAMP_VARIANT_SPECS.ornamental.armReachM, 0);

  const geos = createAburraPropGeometries();
  try {
    const poles = [
      geos.lampPoleGeo,
      geos.lampAvenuePoleGeo,
      geos.lampUtilityPoleGeo,
      geos.lampUtilityArmGeo,
      geos.lampUtilityTxGeo,
      geos.lampOrnamentalPoleGeo,
    ];
    for (const g of poles) {
      const pos = g.getAttribute('position');
      assert.ok(pos && pos.count > 0 && pos.count < 1600, `pole geo vertex count out of low-poly range: ${pos?.count}`);
    }
    for (const c of [geos.lampConeGeo, geos.lampAvenueConeGeo, geos.lampUtilityConeGeo, geos.lampOrnamentalConeGeo]) {
      assert.ok(c.getAttribute('aConeT'), 'cone geometry missing aConeT attribute for shared ShaderMaterial');
    }
    for (const p of [
      geos.lampPoolSidewalkGeo,
      geos.lampPoolFlatGeo,
      geos.lampAvenuePoolSidewalkGeo,
      geos.lampAvenuePoolFlatGeo,
      geos.lampUtilityPoolSidewalkGeo,
      geos.lampUtilityPoolFlatGeo,
      geos.lampOrnamentalPoolGeo,
    ]) {
      assert.ok(p.getAttribute('uv'), 'pool geometry missing uv attribute for shared ShaderMaterial');
    }
  } finally {
    geos.dispose();
  }
});

test('Parque Principal de Caldas lanterns are clear of park obstacles, injected as ornamental streetlamps, and emit ground light', () => {
  assert.equal(PARQUE_PRINCIPAL_LAMPS.length, 16);
  for (let i = 0; i < PARQUE_PRINCIPAL_LAMPS.length; i++) {
    const lamp = PARQUE_PRINCIPAL_LAMPS[i];
    // Must sit outside the central gazebo octagonal podium (~4.6m radius)
    assert.ok(Math.hypot(lamp.u, lamp.w) > 6.0, `lamp (${lamp.u}, ${lamp.w}) too close to central gazebo`);
    for (let j = i + 1; j < PARQUE_PRINCIPAL_LAMPS.length; j++) {
      const other = PARQUE_PRINCIPAL_LAMPS[j];
      const d = Math.hypot(lamp.u - other.u, lamp.w - other.w);
      assert.ok(d >= 8.5, `lamps #${i} and #${j} unnecessarily close (${d.toFixed(2)}m)`);
    }
    for (const k of PARQUE_SIDE_KIOSKS) {
      assert.ok(
        Math.hypot(lamp.u - k.u, lamp.w - k.w) > k.radius + 1.0,
        `lamp (${lamp.u}, ${lamp.w}) overlaps kiosk ${k.id}`
      );
    }
    for (const m of PARQUE_MONUMENTS) {
      assert.ok(
        Math.hypot(lamp.u - m.u, lamp.w - m.w) > m.radius + 1.0,
        `lamp (${lamp.u}, ${lamp.w}) overlaps monument ${m.id}`
      );
    }
  }
  // All four outer corners must sit within an ornamental lamp pool (~8.2m radius)
  for (const [cu, cw] of [[-22, -18], [20, -18], [-22, 18], [20, 18]] as const) {
    const minD = Math.min(...PARQUE_PRINCIPAL_LAMPS.map((l) => Math.hypot(cu - l.u, cw - l.w)));
    assert.ok(minD <= 8.5, `park corner (${cu}, ${cw}) too dark (nearest lamp ${minD.toFixed(2)}m)`);
  }

  const cx = 154.6;
  const cz = 113.4;
  const anchorPolyDm = [
    Math.round((cx - 4) * 10), Math.round((cz - 4) * 10),
    Math.round((cx + 4) * 10), Math.round((cz - 4) * 10),
    Math.round((cx + 4) * 10), Math.round((cz + 4) * 10),
    Math.round((cx - 4) * 10), Math.round((cz + 4) * 10),
  ];
  const tile = makeBaseTile({
    buildings: [
      {
        osmId: PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
        polyDm: anchorPolyDm,
        baseYdm: 100,
        heightDm: 60,
        styleCode: 0,
        floors: 1,
        name: 'Parque Principal',
      },
    ],
  });
  const side = 11;
  const grid: DecodedHeightGrid = {
    heightsDm: new Int16Array(side * side).fill(100),
    heightsY: new Float32Array(side * side).fill(10),
    samplesPerSide: side,
    heightBase: 0,
    minGameY: 10,
    maxGameY: 10,
  };
  const props = buildTilePropPlacements(tile, grid, 500);
  const ornamental = props.streetLamps.filter((lp) => lp.lampVariant === 'ornamental');
  assert.equal(ornamental.length, PARQUE_PRINCIPAL_LAMPS.length);
  for (const lp of ornamental) {
    assert.ok(Number.isFinite(lp.y) && Math.abs(lp.y - 10) < 0.01);
    assert.ok(Number.isFinite(lp.slopeX ?? NaN) && Number.isFinite(lp.slopeZ ?? NaN));
  }

  const lm = createLampPoolLightmap();
  try {
    lm.setOpacity(0.34);
    lm.setTileLamps('9_63', 0, 0, props.streetLamps);
    lm.updateCenter(cx, cz);
    lm.flushIfDirty();
    assert.ok(lm.getBakeCount() >= 1, 'expected lightmap bake after updateCenter');
    const origin = lm.getOriginXZ();
    const poolData = lm.poolTexture.image.data as Uint8Array;
    const heightData = lm.heightTexture.image.data as Uint8Array;
    for (const lp of ornamental) {
      const sample = sampleLampLightmapCPU(
        poolData,
        heightData,
        LAMP_LIGHTMAP_TEX_SIZE,
        origin.x,
        origin.z,
        LAMP_LIGHTMAP_WORLD_SIZE_M,
        lm.getBaseY(),
        lp.x,
        lp.y,
        lp.z
      );
      assert.ok(sample.glow > 0.65, `expected strong glow beneath park lamp (${lp.x}, ${lp.z}), got ${sample.glow}`);
    }
    // Verify expanded omnidirectional reach around outer cardinal entrance lamp (0, +21)
    assert.equal(ABURRA_LAMP_VARIANT_SPECS.ornamental.coneBottomRadiusM, 0);
    assert.ok(ABURRA_LAMP_VARIANT_SPECS.ornamental.poolRX >= 8.0);
    const farSample = sampleLampLightmapCPU(
      poolData,
      heightData,
      LAMP_LIGHTMAP_TEX_SIZE,
      origin.x,
      origin.z,
      LAMP_LIGHTMAP_WORLD_SIZE_M,
      lm.getBaseY(),
      cx,
      10,
      cz + 21.0 + 5.5
    );
    assert.ok(farSample.glow > 0.12, `expected extended park lamp glow at 5.5m radius, got ${farSample.glow}`);
  } finally {
    lm.dispose();
  }
});
