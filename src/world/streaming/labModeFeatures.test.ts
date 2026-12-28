import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TileEditStore,
  applyEditsToTileData,
} from './roadEdits';
import {
  BRIDGE_DECK_THICKNESS_M,
  computeSmartBridgePillars,
  relockBridgeAbutmentSeams,
  solveBridgeProfilesFromApproaches,
  type BridgeWorldContext,
  type SmartPillarRoadObstacle,
} from './bridgeSolver';
import {
  checkRoadOverlapRules,
  interpolateFloatingDeckPoints,
  validateRoadDraft,
  type LabWorldRoad,
} from './labTools';
import { buildTileNearGeometryBundle, type ConformedRoadProfile } from './aburraGeometry';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeFlatGrid(samplesPerSide: number, yVal = 0): DecodedHeightGrid {
  const count = samplesPerSide * samplesPerSide;
  const heightsDm = new Int16Array(count).fill(Math.round(yVal * 10));
  const heightsY = new Float32Array(count).fill(yVal);
  return {
    samplesPerSide,
    heightBase: 1400,
    heightsDm,
    heightsY,
    minGameY: yVal,
    maxGameY: yVal,
  };
}

function makeTile(id: string, ix: number, iz: number, centerX: number, centerZ: number, renderRoads: RenderRoad[]): TileData {
  return {
    id,
    ix,
    iz,
    centerX,
    centerZ,
    region: 'test',
    renderRoads,
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: { cellSizeM: 100, cols: 0, rows: 0, municipalityIds: [], barrioIds: [] },
  };
}

function makeRoad(osmId: number, ptsM: ReadonlyArray<readonly [number, number]>, opts: Partial<RenderRoad> = {}): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    ptsDm,
    yDm: opts.yDm,
    widthM: opts.widthM ?? 7,
    roadClass: opts.roadClass ?? 2,
    oneway: (opts.oneway ?? 0) as -1 | 0 | 1,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    name: opts.name ?? `way-${osmId}`,
  };
}

test('deleting a modified OSM road removes it completely without affecting neighbors and clears stale patches', () => {
  const store = new TileEditStore({ persistDrafts: false });
  store.modifyRoad('10_10', 111, '111', { widthM: 12 }, 'Ancho modificado');
  assert.equal(store.getTileChangeCounts('10_10').modifiedRoads, 1);

  store.deleteRoad('10_10', 111, '111', 'Vía 111 borrada por completo');
  const counts = store.getTileChangeCounts('10_10');
  assert.equal(counts.modifiedRoads, 0, 'Stale modifiedRoads patch must be removed on delete');
  assert.equal(counts.deletedRoads, 1);

  const rTarget = makeRoad(111, [[-50, 0], [50, 0]]);
  const rNeighbor = makeRoad(222, [[-50, 20], [50, 20]]);
  const tile = makeTile('10_10', 10, 10, 0, 0, [rTarget, rNeighbor]);
  const res = applyEditsToTileData(tile, makeFlatGrid(11, 0), 500, store.files);

  assert.equal(res.tile.renderRoads.length, 1);
  assert.equal(res.tile.renderRoads[0].osmId, 222);
  assert.deepEqual(res.tile.renderRoads[0].ptsDm, rNeighbor.ptsDm);
});

test('patching a cross-tile OSM road with patch.points clips cleanly inside each tile', () => {
  const store = new TileEditStore({ persistDrafts: false });
  // Tile 10_10 covers x in [-250, 250]; Tile 11_10 covers x in [250, 750].
  const rA = makeRoad(555, [[0, 0], [250, 0]]);
  const rB = makeRoad(555, [[-250, 0], [100, 0]]);
  const tileA = makeTile('10_10', 10, 10, 0, 0, [rA]);
  const tileB = makeTile('11_10', 11, 10, 500, 0, [rB]);

  // Move/shorten road in world coords so it only lies in x in [300, 420] (completely outside Tile 10_10!)
  store.modifyRoad('10_10', 555, '555', { points: [{ x: 300, z: 0, y: 0 }, { x: 420, z: 0, y: 0 }] }, 'Tramo recortado');

  const resA = applyEditsToTileData(tileA, makeFlatGrid(11, 0), 500, store.files);
  const resB = applyEditsToTileData(tileB, makeFlatGrid(11, 0), 500, store.files);

  assert.equal(resA.tile.renderRoads.length, 0, 'Road outside tile 10_10 bounds must not leak into it');
  assert.equal(resB.tile.renderRoads.length, 1);
  // Local coordinates inside tileB (centerX=500): [-200, -80]
  assert.equal(resB.tile.renderRoads[0].ptsDm[0], -2000);
  assert.equal(resB.tile.renderRoads[0].ptsDm[2], -800);
});

test('computeSmartBridgePillars places pillars on short floating spans and avoids roads and lower bridges', () => {
  const flatGround = () => 0;
  // Short 16 m viaduct floating 8 m above flat ground with no obstacles underneath
  const shortRes = computeSmartBridgePillars(
    [{ x: 0, z: 0, y: 8 }, { x: 16, z: 0, y: 8 }],
    3.5,
    -101,
    flatGround,
    { roads: [] },
    { allowShortFloatingSpan: true, minHeightM: 2.5 }
  );
  assert.ok(shortRes.pillars.length >= 1, 'Short floating viaduct should get at least 1 pillar');
  assert.ok(Math.abs(shortRes.pillars[0].groundY - 0) < 0.01);
  assert.ok(Math.abs(shortRes.pillars[0].deckY - 8) < 0.01);

  // Elevated upper bridge (y=14) crossing directly above a LOWER bridge (y=6) at x=25
  const lowerBridge: SmartPillarRoadObstacle = {
    osmId: 900,
    isBridge: true,
    tunnel: false,
    roadClass: 1,
    halfW: 4.5,
    points: [{ x: 25, z: -40, y: 6 }, { x: 25, z: 40, y: 6 }],
  };
  const upperRes = computeSmartBridgePillars(
    [{ x: 0, z: 0, y: 14 }, { x: 50, z: 0, y: 14 }],
    4.0,
    -202,
    flatGround,
    { roads: [lowerBridge] },
    { allowShortFloatingSpan: true, minHeightM: 2.5 }
  );
  assert.ok(upperRes.pillars.length >= 1);
  for (const pl of upperRes.pillars) {
    // Must stay outside lower bridge deck + sidewalk (4.5 + 2.0 + pl.halfW + 0.55)
    const minAllowedDist = lowerBridge.halfW + 2.0 + pl.halfW + 0.5;
    assert.ok(
      Math.abs(pl.x - 25) >= minAllowedDist - 0.01,
      `Pillar at x=${pl.x.toFixed(2)} collided with lower bridge at x=25 (need >= ${minAllowedDist.toFixed(2)})`
    );
  }
});

test('validateRoadDraft and interpolateFloatingDeckPoints detect floating valley bridges with zero offset', () => {
  // Terrain: hilltop y=10 at x=0 and x=60, valley dipping to y=0 in the middle
  const valleyTerrain = (x: number) => {
    const t = Math.max(0, Math.min(1, x / 60));
    return 10 * Math.abs(t * 2 - 1);
  };
  const rawPts = [{ x: 0, z: 0 }, { x: 60, z: 0 }];
  const deckPts = interpolateFloatingDeckPoints(rawPts, valleyTerrain, 0);
  assert.ok(deckPts.length > 2, 'Floating bridge chord should subdivide intermediate stations');
  const mid = deckPts[Math.floor(deckPts.length / 2)];
  assert.ok(mid.y !== undefined && mid.y > 9.5, `Expected floating mid deck near y=10, got ${mid.y}`);

  const metrics = validateRoadDraft(deckPts, 7.5, 0, valleyTerrain, [], []);
  assert.equal(metrics.valid, true);
  assert.equal(metrics.autoBridge, true, 'Valley crossing should automatically activate bridge mode');
  assert.ok((metrics.maxGroundClearanceM ?? 0) >= 8.0);
});

test('lab-authored explicit bridge preserves deck elevation through bridgeSolver and emits pillars', () => {
  const grid = makeFlatGrid(51, 0);
  const labBridge = makeRoad(-12345, [[-25, 0], [0, 0], [25, 0]], {
    bridge: true,
    layer: 1,
    yDm: [14090, 14090, 14090], // 9 m above heightBase=1400
  });
  const groundRoadBelow = makeRoad(777, [[0, -60], [0, 60]], { bridge: false, layer: 0 });
  const tile = makeTile('0_0', 0, 0, 0, 0, [labBridge, groundRoadBelow]);

  const makeProf = (road: RenderRoad, isBridge: boolean, xsArr: number[], zsArr: number[], yVal: number): ConformedRoadProfile => {
    const n = xsArr.length;
    const xs = new Float32Array(xsArr);
    const zs = new Float32Array(zsArr);
    const ys = new Float32Array(n).fill(yVal);
    const dists = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      dists[i] = dists[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    }
    return {
      road,
      xs,
      zs,
      ys,
      leftYs: new Float32Array(ys),
      rightYs: new Float32Array(ys),
      dists,
      perpX: new Float32Array(n),
      perpZ: new Float32Array(n).fill(1),
      nxs: new Float32Array(n),
      nys: new Float32Array(n).fill(1),
      nzs: new Float32Array(n),
      count: n,
      halfW: road.widthM * 0.5,
      isBridge,
      yOff: 0.15,
    } as ConformedRoadProfile;
  };

  const pLab = makeProf(labBridge, true, [-25, 0, 25], [0, 0, 0], 9.0);
  const pCross = makeProf(groundRoadBelow, false, [0, 0, 0], [-60, 0, 60], 0.15);
  const ctx: BridgeWorldContext = {
    tiles: new Map([['0_0', { key: '0_0', centerX: 0, centerZ: 0, tile, grid }]]),
    tileSizeM: 500,
    heightSpacingM: 10,
  };

  const res = solveBridgeProfilesFromApproaches(
    [pLab, pCross],
    [
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
    ],
    [],
    [],
    null,
    grid,
    500,
    () => 0,
    () => 0,
    () => {},
    () => {},
    [],
    ctx,
    0,
    0,
    tile
  );

  for (let k = 0; k < pLab.count; k++) {
    assert.ok(Math.abs(pLab.ys[k] - 9.0) < 0.05, `Lab bridge yDm must be preserved at 9 m, got ${pLab.ys[k]}`);
  }
  const pillars = res.pillarsByProfile.get(0) ?? [];
  assert.ok(pillars.length >= 1, 'Lab bridge should receive automatic pillars');
  for (const pl of pillars) {
    assert.ok(Math.abs(pl.x - 0) >= 3.5 + 2.0 + pl.halfW + 0.4, `Pillar at x=${pl.x} must avoid ground road at x=0`);
  }
});

test('TileEditStore.exportAllTileFiles exports each edited tile independently with counts and dirty flags', () => {
  const store = new TileEditStore({ persistDrafts: false });
  store.addNewRoad('22_40', {
    roadClass: 2,
    widthM: 8,
    oneway: 0,
    name: '',
    bridge: false,
    tunnel: false,
    layer: 0,
    sidewalkLeft: true,
    sidewalkRight: true,
    points: [{ x: 0, z: 0, y: 0 }, { x: 20, z: 0, y: 0 }],
    summary: 'Nueva calle en 22_40',
  });
  store.deleteRoad('23_40', 999, '999', 'Vía 999 borrada');
  store.markTileDownloaded('22_40');

  const exported = store.exportAllTileFiles();
  assert.equal(exported.length, 2);
  const t1 = exported.find((e) => e.tileId === '22_40')!;
  const t2 = exported.find((e) => e.tileId === '23_40')!;
  assert.equal(t1.fileName, '22_40.json');
  assert.equal(t1.dirty, false);
  assert.equal(t1.counts.newRoads, 1);
  assert.equal(t2.fileName, '23_40.json');
  assert.equal(t2.dirty, true);
  assert.equal(t2.counts.deletedRoads, 1);
  assert.equal(JSON.parse(t1.json).tileId, '22_40');
  assert.equal(JSON.parse(t2.json).tileId, '23_40');
});

test('T-junction and 4-way intersections cover sidewalk corners with zero curb holes', () => {
  const grid = makeFlatGrid(11, 0);
  const ptInTriXZ = (px: number, pz: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => {
    const s1 = (bz - az) * (px - ax) - (bx - ax) * (pz - az);
    const s2 = (cz - bz) * (px - bx) - (cx - bx) * (pz - bz);
    const s3 = (az - cz) * (px - cx) - (ax - cx) * (pz - cz);
    return (s1 >= -1e-4 && s2 >= -1e-4 && s3 >= -1e-4) || (s1 <= 1e-4 && s2 <= 1e-4 && s3 <= 1e-4);
  };

  const cases: Array<{ name: string; roads: RenderRoad[] }> = [
    {
      name: 'T-junction',
      roads: [
        makeRoad(-1, [[-40, 0], [0, 0]], { widthM: 7.5 }),
        makeRoad(-2, [[0, 0], [40, 0]], { widthM: 7.5 }),
        makeRoad(-3, [[0, 0], [-10, -40]], { widthM: 7.5 }),
      ],
    },
    {
      name: '4-way orthogonal',
      roads: [
        makeRoad(-1, [[-40, 0], [0, 0]], { widthM: 7.5 }),
        makeRoad(-2, [[0, 0], [40, 0]], { widthM: 7.5 }),
        makeRoad(-3, [[0, 0], [0, -40]], { widthM: 7.5 }),
        makeRoad(-4, [[0, 0], [0, 40]], { widthM: 7.5 }),
      ],
    },
  ];

  for (const c of cases) {
    const tile = makeTile('0_0', 0, 0, 0, 0, c.roads);
    const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, undefined, undefined, undefined, 'clasico');
    assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0, `${c.name}: expected sidewalks`);
    assert.ok(bundle.junctions && bundle.junctions.length === 1, `${c.name}: expected 1 junction`);

    const pos = bundle.sidewalks.positions;
    const norm = bundle.sidewalks.normals;
    const topTris: number[][] = [];
    for (let i = 0; i < pos.length; i += 9) {
      if (norm[i + 1] < 0.5) continue;
      topTris.push([pos[i], pos[i + 2], pos[i + 3], pos[i + 5], pos[i + 6], pos[i + 8]]);
    }

    const j = bundle.junctions[0];
    let holes = 0;
    for (const corner of j.corners) {
      for (let s = 0; s < corner.ptsX.length; s++) {
        for (const d of [0.25, 0.75, 1.25]) {
          const px = corner.ptsX[s] + corner.outNX[s] * d;
          const pz = corner.ptsZ[s] + corner.outNZ[s] * d;
          if (!topTris.some((t) => ptInTriXZ(px, pz, t[0], t[1], t[2], t[3], t[4], t[5]))) {
            holes++;
          }
        }
      }
    }
    assert.equal(holes, 0, `${c.name}: expected 0 sidewalk corner holes, found ${holes}`);
  }
});

test('sloped lab bridge emits markings, brick sidewalks, concrete parapets, and pillars strictly below deck soffit', () => {
  const grid = makeFlatGrid(11, 0);
  // 80 m sloped lab bridge rising from y=8 m to y=16 m (yDm is relative to heightBase=1400 in decimeters -> 80..160)
  const bridge = makeRoad(-1001, [[-40, 0], [40, 0]], {
    widthM: 7.5,
    roadClass: 2,
    bridge: true,
    layer: 1,
    yDm: [80, 160],
  });
  const tile = makeTile('0_0', 0, 0, 0, 0, [bridge]);
  const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, undefined, undefined, undefined, 'clasico');

  assert.ok(bundle.bridges && bundle.bridges.positions.length > 0, 'expected bridge deck asphalt');
  assert.ok(bundle.roadMarkings && bundle.roadMarkings.positions.length > 0, 'expected bridge lane markings');
  assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0, 'expected raised brick bridge sidewalks');
  assert.ok(bundle.tunnelPortals && bundle.tunnelPortals.positions.length > 0, 'expected concrete parapets & pillars');

  // Verify no pillar box vertex under center of bridge (|z| < 2.0, strictly inside deck width) ever rises above deckY - BRIDGE_DECK_THICKNESS_M
  const pPos = bundle.tunnelPortals.positions;
  let checkedCenterPillarVerts = 0;
  for (let i = 0; i < pPos.length; i += 3) {
    const x = pPos[i];
    const y = pPos[i + 1];
    const z = pPos[i + 2];
    if (Math.abs(z) < 2.5 && x >= -35 && x <= 35) {
      checkedCenterPillarVerts++;
      const deckAtX = 8.0 + ((x + 40) / 80) * 8.0 + 0.14;
      const maxAllowedY = deckAtX - BRIDGE_DECK_THICKNESS_M + 0.05;
      assert.ok(
        y <= maxAllowedY,
        `Pillar vertex at (${x.toFixed(1)}, ${y.toFixed(2)}, ${z.toFixed(1)}) poked above soffit ${maxAllowedY.toFixed(2)} (deck ${deckAtX.toFixed(2)})`
      );
    }
  }
  assert.ok(checkedCenterPillarVerts > 0, 'expected pillar vertices underneath the bridge deck');
});

test('gentle slope/dip in Auto 0 m mode stays on ground without triggering unintended auto-bridge', () => {
  // 3.5 m gentle dip across a 30 m road (below the tightened 5.5 m valley threshold)
  const gentleDipTerrain = (x: number) => {
    const t = Math.max(0, Math.min(1, x / 30));
    return 3.5 * Math.abs(t * 2 - 1);
  };
  const rawPts = [{ x: 0, z: 0 }, { x: 30, z: 0 }];
  const deckPts = interpolateFloatingDeckPoints(rawPts, gentleDipTerrain, 0);
  assert.equal(deckPts.length, 2, 'Gentle dip should not subdivide into a floating bridge chord');
  const metrics = validateRoadDraft(deckPts, 7.5, 0, gentleDipTerrain, [], []);
  assert.equal(metrics.autoBridge, false, 'Gentle dip in Auto 0 m must stay a ground road');
});

test('relockBridgeAbutmentSeams does not twist a ground road when a bridge meets it at an angle', () => {
  const mkProf = (osmId: number, isBridge: boolean, perpX: number, perpZ: number, y: number): ConformedRoadProfile => {
    const hw = 3.75;
    return {
      road: makeRoad(osmId, [[0, 0], [20, 0]], { bridge: isBridge }),
      isBridge,
      halfW: hw,
      yOff: 0.15,
      count: 2,
      xs: new Float32Array([0, 20]),
      zs: new Float32Array([0, 0]),
      ys: new Float32Array([y, y]),
      leftYs: new Float32Array([y, y]),
      rightYs: new Float32Array([y, y]),
      lOffX: new Float32Array([perpX * hw, perpX * hw]),
      lOffZ: new Float32Array([perpZ * hw, perpZ * hw]),
      rOffX: new Float32Array([-perpX * hw, -perpX * hw]),
      rOffZ: new Float32Array([-perpZ * hw, -perpZ * hw]),
      perpX: new Float32Array([perpX, perpX]),
      perpZ: new Float32Array([perpZ, perpZ]),
      dists: new Float32Array([0, 20]),
      nxs: new Float32Array([0, 0]),
      nys: new Float32Array([1, 1]),
      nzs: new Float32Array([0, 0]),
    } as ConformedRoadProfile;
  };

  // Bridge perpendicular = (0, 1); ground road perpendicular = (1, 0) -> 90° angled meeting
  const bridge = mkProf(-10, true, 0, 1, 5.0);
  const ground = mkProf(-11, false, 1, 0, 0.2);

  relockBridgeAbutmentSeams(
    [bridge, ground],
    [
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
    ],
    () => {},
    500
  );

  // Ground road perpendicular and elevation must NOT be twisted onto the angled bridge
  assert.equal(ground.perpX[0], 1);
  assert.equal(ground.perpZ[0], 0);
  assert.ok(Math.abs(ground.ys[0] - 0.2) < 1e-6, `expected ground.ys[0] ~= 0.2, got ${ground.ys[0]}`);
});

test('bridge markings, concrete pillars, curbs, and angled endpoint caps have outward winding', () => {
  const n = 11;
  const heights = new Float32Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x = -250 + c * 50;
      heights[r * n + c] = 0.004 * x * x;
    }
  }
  let minY = Infinity;
  let maxY = -Infinity;
  const heightsDm = new Int16Array(n * n);
  for (let i = 0; i < heights.length; i++) {
    heightsDm[i] = Math.round(heights[i] * 10);
    if (heights[i] < minY) minY = heights[i];
    if (heights[i] > maxY) maxY = heights[i];
  }
  const grid = { samplesPerSide: n, heightsDm, heightsY: heights, heightBase: 1400, minGameY: minY, maxGameY: maxY };
  const road1 = makeRoad(-2001, [[40, -30], [40, 30]], { widthM: 7.5, roadClass: 2 });
  const road2 = makeRoad(-2002, [[40, -30], [-40, 0]], { widthM: 7.5, roadClass: 2, bridge: true, layer: 1, yDm: [65, 65] });
  const road3 = makeRoad(-2003, [[40, 30], [-40, 0]], { widthM: 7.5, roadClass: 2, bridge: true, layer: 1, yDm: [65, 65] });
  const tile = makeTile('0_0', 0, 0, 0, 0, [road1, road2, road3]);
  const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, undefined, undefined, undefined, 'clasico');

  for (const key of ['bridges', 'roadMarkings', 'tunnelPortals', 'sidewalks'] as const) {
    const geom = bundle[key];
    assert.ok(geom && geom.positions.length > 0, `expected ${key} geometry`);
    const p = geom.positions;
    const nm = geom.normals;
    let opposed = 0;
    for (let i = 0; i < p.length; i += 9) {
      const e1x = p[i + 3] - p[i], e1y = p[i + 4] - p[i + 1], e1z = p[i + 5] - p[i + 2];
      const e2x = p[i + 6] - p[i], e2y = p[i + 7] - p[i + 1], e2z = p[i + 8] - p[i + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      if (cx * nm[i] + cy * nm[i + 1] + cz * nm[i + 2] < -1e-6) {
        opposed++;
      }
    }
    assert.equal(opposed, 0, `${key}: expected 0 inverted/backface triangles, found ${opposed}`);
  }
});

test('interpolateFloatingDeckPoints keeps auto roads on ground over hill crests and lifts explicit bridges', () => {
  // Terrain has both a valley (-6 m) and a hill crest (+4 m) between x=0 and x=60
  const hilly = (x: number) => {
    const t = Math.max(0, Math.min(1, x / 60));
    if (t < 0.5) return -6 * Math.sin(t * 2 * Math.PI);
    return 4 * Math.sin((t - 0.5) * 2 * Math.PI);
  };
  const raw = [{ x: 0, z: 0 }, { x: 60, z: 0 }];
  const autoPts = interpolateFloatingDeckPoints(raw, hilly, 0);
  assert.equal(autoPts.length, 2, 'Auto mode must not create a straight bridge chord cutting through a hill bump');

  const forcedPts = interpolateFloatingDeckPoints(raw, hilly, 0, { forceBridge: true });
  assert.ok(forcedPts.length > 2, 'Explicit bridge should subdivide along span');
  for (let i = 1; i < forcedPts.length - 1; i++) {
    const p = forcedPts[i];
    assert.ok((p.y ?? 0) >= hilly(p.x) + 1.1, `Explicit bridge station ${i} must stay above terrain crest`);
  }
});

test('relockBridgeAbutmentSeams blends angled ground road elevation within 3.5 m without twisting perp', () => {
  const mkProf = (
    osmId: number,
    isBridge: boolean,
    perpX: number,
    perpZ: number,
    y: number,
    xs: number[],
    zs: number[]
  ): ConformedRoadProfile => {
    const hw = 3.75;
    return {
      road: makeRoad(osmId, xs.map((x, i) => [x, zs[i]]), { bridge: isBridge }),
      isBridge,
      halfW: hw,
      yOff: 0.15,
      count: 3,
      xs: new Float32Array(xs),
      zs: new Float32Array(zs),
      ys: new Float32Array([y, y, y]),
      leftYs: new Float32Array([y, y, y]),
      rightYs: new Float32Array([y, y, y]),
      lOffX: new Float32Array([perpX * hw, perpX * hw, perpX * hw]),
      lOffZ: new Float32Array([perpZ * hw, perpZ * hw, perpZ * hw]),
      rOffX: new Float32Array([-perpX * hw, -perpX * hw, -perpX * hw]),
      rOffZ: new Float32Array([-perpZ * hw, -perpZ * hw, -perpZ * hw]),
      perpX: new Float32Array([perpX, perpX, perpX]),
      perpZ: new Float32Array([perpZ, perpZ, perpZ]),
      dists: new Float32Array([0, 10, 20]),
      nxs: new Float32Array([0, 0, 0]),
      nys: new Float32Array([1, 1, 1]),
      nzs: new Float32Array([0, 0, 0]),
    } as ConformedRoadProfile;
  };

  const bridge = mkProf(-20, true, 1, 0, 2.4, [0, 0, 0], [0, 10, 20]);
  const ground = mkProf(-21, false, 0, 1, 0.4, [0, 10, 20], [0, 0, 0]);
  relockBridgeAbutmentSeams(
    [bridge, ground],
    [
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
      { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
    ],
    () => {},
    500
  );

  assert.equal(ground.perpX[0], 0, 'lateral perpendicular X must stay untouched');
  assert.equal(ground.perpZ[0], 1, 'lateral perpendicular Z must stay untouched');
  assert.ok(Math.abs(ground.ys[0] - 2.4) < 1e-4, `expected abutment end y blended to 2.4, got ${ground.ys[0]}`);
  assert.ok(Math.abs(ground.ys[2] - 0.4) < 1e-4, `expected far end y untouched at 0.4, got ${ground.ys[2]}`);
});

test('relockBridgeAbutmentSeams preserves sloped junction cross-slope when experimental is true', () => {
  const hw = 4.5;
  const mkBridge = (y: number): ConformedRoadProfile => ({
    road: makeRoad(-30, [[0, 0], [10, 0], [20, 0]], { bridge: true, widthM: hw * 2 }),
    isBridge: true,
    halfW: hw,
    yOff: 0.15,
    count: 3,
    xs: new Float32Array([0, 10, 20]),
    zs: new Float32Array([0, 0, 0]),
    ys: new Float32Array([y, y, y]),
    leftYs: new Float32Array([y, y, y]),
    rightYs: new Float32Array([y, y, y]),
    lOffX: new Float32Array([0, 0, 0]),
    lOffZ: new Float32Array([hw, hw, hw]),
    rOffX: new Float32Array([0, 0, 0]),
    rOffZ: new Float32Array([-hw, -hw, -hw]),
    perpX: new Float32Array([0, 0, 0]),
    perpZ: new Float32Array([1, 1, 1]),
    dists: new Float32Array([0, 10, 20]),
    nxs: new Float32Array([0, 0, 0]),
    nys: new Float32Array([1, 1, 1]),
    nzs: new Float32Array([0, 0, 0]),
  } as ConformedRoadProfile);

  // Sloped ground junction (slopeZ = -0.064 -> 0.576 m drop across a 9 m bridge deck)
  const junc = {
    id: 'j_sloped',
    centerX: -10,
    centerZ: 0,
    surfaceY: 203.6,
    planeSlopeX: -0.04,
    planeSlopeZ: -0.064,
    legs: [],
    corners: [],
    polyX: [],
    polyZ: [],
  };
  const leg = { cutX: 0, cutZ: 0, leftX: 0, leftZ: -hw, rightX: 0, rightZ: hw };
  const bind = [{ startJunction: junc as never, startLeg: leg as never, endJunction: null, endLeg: null }];

  // Classic mode (experimental = false) keeps flat centerline lock
  const classicBridge = mkBridge(203.15);
  relockBridgeAbutmentSeams([classicBridge], bind, () => {}, 500, undefined, false);
  assert.ok(Math.abs(classicBridge.leftYs[0] - classicBridge.ys[0]) < 1e-4, 'classic mode keeps flat leftY');
  assert.ok(Math.abs(classicBridge.rightYs[0] - classicBridge.ys[0]) < 1e-4, 'classic mode keeps flat rightY');

  // Experimental mode matches sloped junction plane at both left and right corners
  const expBridge = mkBridge(203.15);
  relockBridgeAbutmentSeams([expBridge], bind, () => {}, 500, undefined, true);
  const expectedC = 203.6 + (-0.04) * 10 + (-0.064) * 0;
  const expectedL = expectedC + (-0.064) * hw;
  const expectedR = expectedC + (-0.064) * (-hw);
  assert.ok(Math.abs(expBridge.ys[0] - expectedC) < 1e-4, `expected center ${expectedC}, got ${expBridge.ys[0]}`);
  assert.ok(Math.abs(expBridge.leftYs[0] - expectedL) < 1e-4, `expected left ${expectedL}, got ${expBridge.leftYs[0]}`);
  assert.ok(Math.abs(expBridge.rightYs[0] - expectedR) < 1e-4, `expected right ${expectedR}, got ${expBridge.rightYs[0]}`);
});

test('acute nearly-parallel roads taper sidewalks cleanly without overhang, overlap, or inverted faces', () => {
  const grid = makeFlatGrid(11, 0);
  const deg = (d: number) => (d * Math.PI) / 180;
  const distPtSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
    const vx = bx - ax;
    const vz = bz - az;
    const lenSq = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq));
    return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
  };
  const ptInTriStrict = (px: number, pz: number, t: number[]) => {
    const e1 = Math.hypot(t[2] - t[0], t[3] - t[1]) || 1;
    const e2 = Math.hypot(t[4] - t[2], t[5] - t[3]) || 1;
    const e3 = Math.hypot(t[0] - t[4], t[1] - t[5]) || 1;
    const d1 = ((px - t[2]) * (t[1] - t[3]) - (t[0] - t[2]) * (pz - t[3])) / e1;
    const d2 = ((px - t[4]) * (t[3] - t[5]) - (t[2] - t[4]) * (pz - t[5])) / e2;
    const d3 = ((px - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (pz - t[1])) / e3;
    return (d1 > 0.08 && d2 > 0.08 && d3 > 0.08) || (d1 < -0.08 && d2 < -0.08 && d3 < -0.08);
  };
  const ptInPoly = (px: number, pz: number, xs: number[], zs: number[]) => {
    let inside = false;
    for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
      if (((zs[i] > pz) !== (zs[j] > pz)) && (px < ((xs[j] - xs[i]) * (pz - zs[i])) / (zs[j] - zs[i]) + xs[i])) {
        inside = !inside;
      }
    }
    return inside;
  };

  const scenarios: Array<{ name: string; roads: RenderRoad[]; xMin: number; xMax: number; zMin: number; zMax: number }> = [
    {
      name: '3-north-1-south (25 deg)',
      roads: [
        makeRoad(-1, [[Math.sin(deg(-25)) * 55, -Math.cos(deg(-25)) * 55], [0, 0]], { widthM: 7.5 }),
        makeRoad(-2, [[0, -55], [0, 0]], { widthM: 7.5 }),
        makeRoad(-3, [[Math.sin(deg(25)) * 55, -Math.cos(deg(25)) * 55], [0, 0]], { widthM: 7.5 }),
        makeRoad(-4, [[0, 0], [0, 55]], { widthM: 7.5 }),
      ],
      xMin: -25, xMax: 25, zMin: -40, zMax: -2,
    },
    {
      name: 'nearly-parallel-east-west (12 deg)',
      roads: [
        makeRoad(-11, [[-60, -12], [0, 0]], { widthM: 7.5 }),
        makeRoad(-12, [[-60, 12], [0, 0]], { widthM: 7.5 }),
        makeRoad(-13, [[0, 0], [60, 0]], { widthM: 7.5 }),
      ],
      xMin: -45, xMax: -2, zMin: -18, zMax: 18,
    },
  ];

  for (const s of scenarios) {
    const tile = makeTile('0_0', 0, 0, 0, 0, s.roads);
    const bundle = buildTileNearGeometryBundle(tile, grid, 500, 50, undefined, undefined, undefined, undefined, 'clasico');
    assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0, `${s.name}: expected sidewalks`);
    assert.ok(bundle.junctions && bundle.junctions.length === 1, `${s.name}: expected 1 junction`);

    const pos = bundle.sidewalks.positions;
    const norm = bundle.sidewalks.normals;
    let opposed = 0;
    const topTris: number[][] = [];
    for (let i = 0; i < pos.length; i += 9) {
      const ux = pos[i + 3] - pos[i], uy = pos[i + 4] - pos[i + 1], uz = pos[i + 5] - pos[i + 2];
      const vx = pos[i + 6] - pos[i], vy = pos[i + 7] - pos[i + 1], vz = pos[i + 8] - pos[i + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      const nx = (norm[i] + norm[i + 3] + norm[i + 6]) / 3;
      const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
      const nz = (norm[i + 2] + norm[i + 5] + norm[i + 8]) / 3;
      if (fx * nx + fy * ny + fz * nz < -1e-6) opposed++;
      if (ny > 0.7) {
        topTris.push([pos[i], pos[i + 2], pos[i + 3], pos[i + 5], pos[i + 6], pos[i + 8]]);
      }
    }
    assert.equal(opposed, 0, `${s.name}: expected 0 inverted sidewalk faces, found ${opposed}`);

    const j = bundle.junctions[0];
    let insideJunc = 0;
    let insideRoad = 0;
    let strictOverlaps = 0;
    let covered = 0;
    for (let x = s.xMin; x <= s.xMax; x += 0.5) {
      for (let z = s.zMin; z <= s.zMax; z += 0.5) {
        const onRoad = s.roads.some(
          (r) => distPtSeg(x, z, r.ptsDm[0] / 10, r.ptsDm[1] / 10, r.ptsDm[2] / 10, r.ptsDm[3] / 10) < r.widthM * 0.5 - 0.15
        );
        const onJunc = ptInPoly(x, z, j.polyX, j.polyZ);
        let hits = 0;
        for (const t of topTris) if (ptInTriStrict(x, z, t)) hits++;
        if (onRoad) {
          if (hits > 0) insideRoad++;
        } else if (onJunc) {
          if (hits > 0) insideJunc++;
        } else {
          if (hits > 1) strictOverlaps++;
          else if (hits === 1) covered++;
        }
      }
    }
    assert.equal(insideRoad, 0, `${s.name}: expected 0 sidewalk samples inside neighboring carriageways, found ${insideRoad}`);
    assert.equal(insideJunc, 0, `${s.name}: expected 0 sidewalk samples overhanging junction asphalt, found ${insideJunc}`);
    assert.equal(strictOverlaps, 0, `${s.name}: expected 0 overlapping acute sidewalk slabs, found ${strictOverlaps}`);
    assert.ok(covered > 100, `${s.name}: expected substantial sidewalk coverage, got ${covered}`);
  }
});

function makeLabRoad(
  osmId: number,
  points: ReadonlyArray<{ x: number; z: number; y?: number }>,
  opts: Partial<LabWorldRoad> = {}
): LabWorldRoad {
  return {
    osmId,
    label: `via-${osmId}`,
    tileKey: '0_0',
    isLabNew: false,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 8,
    oneway: opts.oneway ?? 0,
    name: opts.name ?? `Via ${osmId}`,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    sidewalkLeft: opts.sidewalkLeft ?? true,
    sidewalkRight: opts.sidewalkRight ?? true,
    points: points.map((p) => ({ x: p.x, z: p.z, y: p.y ?? 0 })),
  };
}

test('Lab anti-overlap rejects duplicates, buried micro-units, parallel overlaps, same-road chords, acute crossings, and self-overlaps', () => {
  const flatY = () => 0;
  const mainAve = makeLabRoad(100, [{ x: -60, z: 0, y: 0 }, { x: 60, z: 0, y: 0 }], { widthM: 10 });
  const existing = [mainAve];

  // 1. Exact duplicate on top of existing road
  const dup = validateRoadDraft([{ x: -20, z: 0, y: 0 }, { x: 20, z: 0, y: 0 }], 8, 0, flatY, existing, []);
  assert.equal(dup.valid, false);
  assert.equal(dup.overlapKind, 'duplicate');
  assert.deepEqual(dup.overlapRoadIds, [100]);

  // 2. Short micro-unit fully buried transversely inside a wider avenue
  const buried = validateRoadDraft([{ x: 0, z: -3, y: 0 }, { x: 0, z: 3, y: 0 }], 6, 0, flatY, existing, []);
  assert.equal(buried.valid, false);
  assert.equal(buried.overlapKind, 'inside');
  assert.deepEqual(buried.overlapRoadIds, [100]);

  // 3. Nearly-parallel overlapping ribbon inside combined half-widths (dist=3 < (5+4)*0.85=7.65)
  const par = validateRoadDraft([{ x: -30, z: 3, y: 0 }, { x: 30, z: 3, y: 0 }], 8, 0, flatY, existing, []);
  assert.equal(par.valid, false);
  assert.ok(par.overlapKind === 'duplicate' || par.overlapKind === 'parallel');
  assert.deepEqual(par.overlapRoadIds, [100]);

  // 4. Short parallel micro-unit (3 m) stacked on top of existing road
  const microPar = validateRoadDraft([{ x: 10, z: 0.5, y: 0 }, { x: 13, z: 0.5, y: 0 }], 6, 0, flatY, existing, []);
  assert.equal(microPar.valid, false);
  assert.deepEqual(microPar.overlapRoadIds, [100]);

  // 5. Same-road duplicate chord bowing out steeply (42 deg) without leaving corridor
  const chord = validateRoadDraft(
    [{ x: -10, z: 0, y: 0 }, { x: 0, z: 9, y: 0 }, { x: 10, z: 0, y: 0 }],
    7.5,
    0,
    flatY,
    existing,
    []
  );
  assert.equal(chord.valid, false);
  assert.equal(chord.overlapKind, 'same-road');
  assert.deepEqual(chord.overlapRoadIds, [100]);

  // 5b. Shallow same-road chord (24 deg) also rejected by parallel overlap rule
  const shallowChord = validateRoadDraft(
    [{ x: -20, z: 0, y: 0 }, { x: 0, z: 9, y: 0 }, { x: 20, z: 0, y: 0 }],
    7.5,
    0,
    flatY,
    existing,
    []
  );
  assert.equal(shallowChord.valid, false);
  assert.deepEqual(shallowChord.overlapRoadIds, [100]);

  // 6. Acute grazing crossing (10 degrees) at same level
  const rad10 = (10 * Math.PI) / 180;
  const acute = validateRoadDraft(
    [
      { x: -Math.cos(rad10) * 50, z: -Math.sin(rad10) * 50, y: 0 },
      { x: Math.cos(rad10) * 50, z: Math.sin(rad10) * 50, y: 0 },
    ],
    7.5,
    0,
    flatY,
    existing,
    []
  );
  assert.equal(acute.valid, false);
  assert.ok(acute.overlapKind === 'acute-crossing' || acute.overlapKind === 'parallel');
  assert.deepEqual(acute.overlapRoadIds, [100]);

  // 7. Bridge overlapping another bridge at the same height
  const bridge = makeLabRoad(200, [{ x: -40, z: 0, y: 8 }, { x: 40, z: 0, y: 8 }], { bridge: true, layer: 1, widthM: 8 });
  const dupBridge = validateRoadDraft([{ x: -20, z: 0, y: 8.5 }, { x: 20, z: 0, y: 8.5 }], 8, 0, flatY, [bridge], []);
  assert.equal(dupBridge.valid, false);
  assert.deepEqual(dupBridge.overlapRoadIds, [200]);

  // 8. Self-overlapping folded polyline
  const selfFold = checkRoadOverlapRules(
    [
      { x: 0, z: 0, y: 0 },
      { x: 30, z: 0, y: 0 },
      { x: 30, z: 1.5, y: 0 },
      { x: 0, z: 1.5, y: 0 },
    ],
    6,
    0,
    flatY,
    []
  );
  assert.equal(selfFold.hasOverlap, true);
  assert.equal(selfFold.kind, 'self-overlap');

  // 9. Overlapping slightly backwards into an open road endpoint
  const backOverlap = validateRoadDraft([{ x: 52, z: 0, y: 0 }, { x: 90, z: 0, y: 0 }], 8, 0, flatY, existing, []);
  assert.equal(backOverlap.valid, false);
  assert.equal(backOverlap.overlapKind, 'parallel');
});

test('Lab anti-overlap allows T/X crossings, straight extensions, wide loops, dual carriageways, bridges, and excludeOsmIds', () => {
  const flatY = () => 0;
  const mainAve = makeLabRoad(100, [{ x: -60, z: 0, y: 0 }, { x: 60, z: 0, y: 0 }], { widthM: 8 });
  const existing = [mainAve];

  // 1. Perpendicular T-junction snapped onto existing road centerline
  const tJunc = validateRoadDraft([{ x: 0, z: 0, y: 0 }, { x: 0, z: 25, y: 0 }], 7.5, 0, flatY, existing, []);
  assert.equal(tJunc.valid, true, `T-junction should be valid: ${tJunc.reasons.join('; ')}`);

  // 2. Short perpendicular T-junction (12 m)
  const shortT = validateRoadDraft([{ x: 0, z: 0, y: 0 }, { x: 0, z: 12, y: 0 }], 6, 0, flatY, existing, []);
  assert.equal(shortT.valid, true, `Short T-junction should be valid: ${shortT.reasons.join('; ')}`);

  // 3. Perpendicular X-crossing
  const xCross = validateRoadDraft([{ x: 0, z: -25, y: 0 }, { x: 0, z: 25, y: 0 }], 7.5, 0, flatY, existing, []);
  assert.equal(xCross.valid, true, `X-crossing should be valid: ${xCross.reasons.join('; ')}`);

  // 4. Diagonal 45-degree X-crossing
  const diagCross = validateRoadDraft([{ x: -25, z: -25, y: 0 }, { x: 25, z: 25, y: 0 }], 7.5, 0, flatY, existing, []);
  assert.equal(diagCross.valid, true, `45-deg X-crossing should be valid: ${diagCross.reasons.join('; ')}`);

  // 5. Straight end-to-end continuation from open endpoint (continuous chaining!)
  const ext = validateRoadDraft([{ x: 60, z: 0, y: 0 }, { x: 100, z: 0, y: 0 }], 8, 0, flatY, existing, []);
  assert.equal(ext.valid, true, `Straight extension should be valid: ${ext.reasons.join('; ')}`);

  // 6. Connect tool bridging a gap between two collinear roads
  const roadB = makeLabRoad(101, [{ x: 80, z: 0, y: 0 }, { x: 120, z: 0, y: 0 }], { widthM: 8 });
  const gapBridge = validateRoadDraft([{ x: 60, z: 0, y: 0 }, { x: 80, z: 0, y: 0 }], 8, 0, flatY, [mainAve, roadB], []);
  assert.equal(gapBridge.valid, true, `Gap connection should be valid: ${gapBridge.reasons.join('; ')}`);

  // 7. Separated parallel dual carriageway (centerline spacing 10 m >= combined half-widths 8 m)
  const dual = validateRoadDraft([{ x: -40, z: 10, y: 0 }, { x: 40, z: 10, y: 0 }], 8, 0, flatY, existing, []);
  assert.equal(dual.valid, true, `Separated dual carriageway should be valid: ${dual.reasons.join('; ')}`);

  // 8. Wide neighborhood C-loop starting and ending on the same road
  const wideLoop = validateRoadDraft(
    [
      { x: -20, z: 0, y: 0 },
      { x: -20, z: 35, y: 0 },
      { x: 20, z: 35, y: 0 },
      { x: 20, z: 0, y: 0 },
    ],
    7.5,
    0,
    flatY,
    existing,
    []
  );
  assert.equal(wideLoop.valid, true, `Wide C-loop should be valid: ${wideLoop.reasons.join('; ')}`);

  // 9. Elevated bridge passing directly above ground road (>= 4.2 m clearance)
  const overpass = validateRoadDraft(
    [{ x: -30, z: 0, y: 6.5 }, { x: 30, z: 0, y: 6.5 }],
    8,
    0,
    flatY,
    existing,
    [],
    { elevationMode: 'bridge' }
  );
  assert.equal(overpass.valid, true, `Elevated overpass should be valid: ${overpass.reasons.join('; ')}`);

  // 10. excludeOsmIds allows editing/moving a road without colliding with itself
  const selfExcluded = checkRoadOverlapRules(
    [{ x: -60, z: 0, y: 0 }, { x: 60, z: 0, y: 0 }],
    8,
    0,
    flatY,
    existing,
    { excludeOsmIds: [100] }
  );
  assert.equal(selfExcluded.hasOverlap, false);
});
