import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABURRA_LAMP_MIN_SPACING_ANY_M,
  ABURRA_LAMP_TILE_BORDER_INSET_M,
  generateAburraTileStreetLamps,
  getAburraLampSpacingForRoadClass,
} from './aburraStreetLamps';
import { SIDEWALK_CURB_HEIGHT_M, type ConformedRoadProfile } from './geometry/common';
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
