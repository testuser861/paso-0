import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTileNearGeometryBundle } from './aburraGeometry';
import {
  classifyPedestrianOverTrenchOrANivel,
  solveBridgeGroupsInWorld,
  type BridgeWorldContext,
  type SolvedBridgeGroup,
  type SolvedGroupEdge,
} from './bridgeSolver';
import type { DecodedHeightGrid, RenderRoad, TileData, TileWater } from './types';

const TILE_SIZE_M = 500;
const HEIGHT_SPACING_M = 5;
const SAMPLES_PER_SIDE = Math.round(TILE_SIZE_M / HEIGHT_SPACING_M) + 1;
const BASE_Y = 100;

function makeFlatGrid(y = BASE_Y): DecodedHeightGrid {
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  heightsY.fill(y);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  heightsDm.fill(Math.round(y * 10));
  return {
    samplesPerSide: SAMPLES_PER_SIDE,
    heightBase: 1400,
    heightsY,
    heightsDm,
    minGameY: y,
    maxGameY: y,
  };
}

function makeRoad(
  osmId: number,
  ptsM: ReadonlyArray<readonly [number, number]>,
  opts: Partial<RenderRoad> = {}
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 7,
    oneway: opts.oneway ?? 0,
    name: opts.name ?? `way_${osmId}`,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? (opts.bridge ? 1 : 0),
    ptsDm,
  };
}

function makeStream(
  osmId: number,
  ptsM: ReadonlyArray<readonly [number, number]>,
  widthM = 4
): TileWater {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    isRiver: false,
    isPolygon: false,
    widthDm: Math.round(widthM * 10),
    name: `quebrada_${osmId}`,
    ptsDm,
  };
}

function makeTile(renderRoads: RenderRoad[], water: TileWater[] = []): TileData {
  return {
    id: '0_0',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    region: 'synthetic',
    renderRoads,
    graphEdges: [],
    buildings: [],
    water,
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: {
      cellSizeM: 50,
      cols: 1,
      rows: 1,
      municipalityIds: [0],
      barrioIds: [0],
    },
  };
}

function makeWorldCtx(tile: TileData, grid: DecodedHeightGrid): BridgeWorldContext {
  const tiles = new Map([
    [
      '0_0',
      {
        key: '0_0',
        centerX: 0,
        centerZ: 0,
        tile,
        grid,
      },
    ],
  ]);
  return {
    tiles,
    tileSizeM: TILE_SIZE_M,
    heightSpacingM: HEIGHT_SPACING_M,
    originTileKey: '0_0',
  };
}

function getSingleGroup(map: Map<string, SolvedBridgeGroup>): SolvedBridgeGroup {
  assert.equal(map.size, 1, `Expected 1 bridge group, got ${map.size}`);
  return map.values().next().value as SolvedBridgeGroup;
}

test('a) synthetic short bridge over a stream keeps endpoints flush with terrain', () => {
  // Approach -> 12 m bridge -> Approach, crossing a 4 m stream perpendicular at x = 0.
  // Also include a parallel ground road right beside the abutment (not crossing the bridge)
  // to make sure experimental mode does not confuse it with an underpass.
  const tile = makeTile(
    [
      makeRoad(101, [[-60, 0], [-6, 0]]),
      makeRoad(102, [[-6, 0], [6, 0]], { bridge: true, layer: 1 }),
      makeRoad(103, [[6, 0], [60, 0]]),
      makeRoad(104, [[-11, -40], [-11, 40]], { roadClass: 3, widthM: 6 }),
    ],
    [makeStream(9001, [[0, -60], [0, 60]], 4)]
  );
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      const dStream = Math.abs(lx);
      const y = dStream <= 3 ? BASE_Y - 3.0 : BASE_Y;
      heightsY[iz * SAMPLES_PER_SIDE + ix] = y;
      heightsDm[iz * SAMPLES_PER_SIDE + ix] = Math.round(y * 10);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const grid: DecodedHeightGrid = {
    samplesPerSide: SAMPLES_PER_SIDE,
    heightBase: 1400,
    heightsY,
    heightsDm,
    minGameY: minY,
    maxGameY: maxY,
  };
  const ctx = makeWorldCtx(tile, grid);

  const solved = getSingleGroup(solveBridgeGroupsInWorld(ctx, true));
  const rel = solved.info.underpassRelation;
  assert.ok(rel, 'Expected explicit underpassRelation on experimental bridge group');
  assert.equal(rel.hasRoadOrRailCrossing, false, 'Stream bridge should not report road/rail crossing');
  assert.equal(rel.hasWaterCrossing, true, 'Stream bridge should report water crossing');
  assert.equal(rel.groundOrWaterOnly, true, 'Stream bridge should be marked groundOrWaterOnly');
  assert.equal(solved.info.fallbackToClassic, undefined, 'Stream bridge should not fall back to classic');

  const bridgeEdge = solved.bridgeEdges[0];
  assert.ok(bridgeEdge, 'Expected solved bridge edge');
  const startDelta = Math.abs(bridgeEdge.ys[0] - bridgeEdge.groundYs[0]);
  const endDelta = Math.abs(
    bridgeEdge.ys[bridgeEdge.ys.length - 1] - bridgeEdge.groundYs[bridgeEdge.groundYs.length - 1]
  );
  assert.ok(
    startDelta < 0.5 && endDelta < 0.5,
    `Expected stream bridge endpoints < 0.5 m from terrain, got start=${startDelta.toFixed(3)} m end=${endDelta.toFixed(3)} m`
  );
});

test('b) synthetic bridge over a road with long approaches achieves >= 5.5 m clearance and <= 12% slope', () => {
  // Long 150 m approaches on both sides of a 20 m bridge crossing a perpendicular road at x = 0.
  const tile = makeTile([
    makeRoad(201, [[-160, 0], [-10, 0]], { roadClass: 2 }),
    makeRoad(202, [[-10, 0], [10, 0]], { roadClass: 2, bridge: true, layer: 1 }),
    makeRoad(203, [[10, 0], [160, 0]], { roadClass: 2 }),
    makeRoad(204, [[0, -80], [0, 80]], { roadClass: 2, widthM: 8 }),
  ]);
  const grid = makeFlatGrid(BASE_Y);
  const ctx = makeWorldCtx(tile, grid);

  const solved = getSingleGroup(solveBridgeGroupsInWorld(ctx, true));
  const rel = solved.info.underpassRelation;
  assert.ok(rel, 'Expected explicit underpassRelation');
  assert.equal(rel.hasRoadOrRailCrossing, true, 'Expected road crossing detected');
  assert.equal(rel.groundOrWaterOnly, false, 'Road crossing cannot be groundOrWaterOnly');
  assert.equal(solved.info.impossible, false, 'Expected bridge with long approaches to be feasible');
  assert.equal(solved.info.fallbackToClassic, undefined, 'Long-approach bridge should solve natively');
  assert.ok(
    solved.info.minClearanceM !== null && solved.info.minClearanceM >= 5.5,
    `Expected clearance >= 5.5 m, got ${solved.info.minClearanceM}`
  );
  assert.ok(
    solved.info.maxRampSlopePct <= 12.0,
    `Expected max ramp slope <= 12%, got ${solved.info.maxRampSlopePct}%`
  );
});

test('c) synthetic bridge over a road with short approaches stays at street level and depresses lower road ~6.7 m', () => {
  // With decisionDesnivel integrated, a short-approach bridge (62 m < 83.75 m on each side)
  // stays at street level (`a_nivel`) while the crossing road below is depressed ~6.7 m.
  const tile = makeTile([
    makeRoad(301, [[-70, 0], [-8, 0]], { roadClass: 2 }),
    makeRoad(302, [[-8, 0], [8, 0]], { roadClass: 2, bridge: true, layer: 1 }),
    makeRoad(303, [[8, 0], [70, 0]], { roadClass: 2 }),
    makeRoad(304, [[0, -60], [0, 60]], { roadClass: 2, widthM: 8 }),
    // Parallel road outside the bridge deck footprint (does not physically sit under 302)
    makeRoad(305, [[-80, 12.0], [80, 12.0]], { roadClass: 2, widthM: 4 }),
  ]);
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      const y = BASE_Y - Math.min(20, Math.abs(lx)) * 0.15;
      heightsY[iz * SAMPLES_PER_SIDE + ix] = y;
      heightsDm[iz * SAMPLES_PER_SIDE + ix] = Math.round(y * 10);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const grid: DecodedHeightGrid = {
    samplesPerSide: SAMPLES_PER_SIDE,
    heightBase: 1400,
    heightsY,
    heightsDm,
    minGameY: minY,
    maxGameY: maxY,
  };
  const ctxExp = makeWorldCtx(tile, grid);
  const expSolved = getSingleGroup(solveBridgeGroupsInWorld(ctxExp, true));

  assert.equal(expSolved.info.desnivelRole, 'a_nivel', 'Expected short-approach bridge to stay a_nivel');
  assert.equal(expSolved.info.hasObstacle, false, 'Expected depressed lower road to be skipped as obstacle');
  const eb = expSolved.bridgeEdges[0];
  // Gen 49: a_nivel bridge stays straight between its street-level abutments (<= 8% slope)
  // rather than copying an interior terrain hump or depression.
  assert.ok(
    Math.abs(eb.ys[0] - eb.groundYs[0]) <= 0.25 &&
      Math.abs(eb.ys[eb.ys.length - 1] - eb.groundYs[eb.groundYs.length - 1]) <= 0.25,
    `Expected a_nivel abutments near ground level: start=${eb.ys[0]}/${eb.groundYs[0]} end=${eb.ys[eb.ys.length - 1]}/${eb.groundYs[eb.groundYs.length - 1]}`
  );
  for (let i = 1; i < eb.ys.length; i++) {
    const ds = eb.dists[i] - eb.dists[i - 1];
    if (ds < 0.25) continue;
    const slope = Math.abs(eb.ys[i] - eb.ys[i - 1]) / ds;
    assert.ok(slope <= 0.08, `Expected straight a_nivel bridge slope <= 8%, got ${(slope * 100).toFixed(2)}%`);
  }
  const depEdges = expSolved.desnivelDepressedEdges?.filter((e) => e.osmId === 304) ?? [];
  assert.ok(depEdges.length > 0, 'Expected depressed edges for lower road 304');
  let maxDrop = 0;
  for (const de of depEdges) {
    for (let i = 0; i < de.ys.length; i++) {
      const d = de.groundYs[i] - de.ys[i];
      if (d > maxDrop) maxDrop = d;
    }
  }
  assert.ok(maxDrop >= 6.4 && maxDrop <= 7.2, `Expected lower road drop ~6.7 m, got ${maxDrop.toFixed(2)} m`);
});

test('d) synthetic side street connected to a bridge ramp is NOT lifted in experimental mode', () => {
  // Bridge crosses a road at x = 0 with long approaches (x = -150..-10 and x = 10..150).
  // A perpendicular side street connects into the ramp chain at x = -40, z = 0 going north to z = 80.
  const tile = makeTile([
    makeRoad(401, [[-150, 0], [-40, 0]], { roadClass: 2 }),
    makeRoad(402, [[-40, 0], [-10, 0]], { roadClass: 2 }),
    makeRoad(403, [[-10, 0], [10, 0]], { roadClass: 2, bridge: true, layer: 1 }),
    makeRoad(404, [[10, 0], [150, 0]], { roadClass: 2 }),
    // Lower road crossing under bridge at x = 0
    makeRoad(405, [[0, -80], [0, 80]], { roadClass: 2, widthM: 8 }),
    // Side street joining the ramp at x = -40 (must NOT be lifted!)
    makeRoad(406, [[-40, 0], [-40, 80]], { roadClass: 3, widthM: 6 }),
  ]);
  const grid = makeFlatGrid(BASE_Y);
  const neighbors = {
    north: null,
    south: null,
    west: null,
    east: null,
    nw: null,
    ne: null,
    sw: null,
    se: null,
  };
  const neighborTiles = {
    north: null,
    south: null,
    west: null,
    east: null,
    nw: null,
    ne: null,
    sw: null,
    se: null,
  };

  const bundle = buildTileNearGeometryBundle(
    tile,
    grid,
    TILE_SIZE_M,
    HEIGHT_SPACING_M,
    neighbors,
    null,
    neighborTiles,
    null,
    'clasico',
    false,
    true
  );

  // Confirm the bridge itself IS lifted above the crossing road.
  const bridgeProfiles = bundle.solvedRoadProfilesByOsmId?.[403];
  assert.ok(bridgeProfiles && bridgeProfiles.length > 0, 'Expected solved profile for bridge 403');
  let maxBridgeY = -Infinity;
  for (const seg of bridgeProfiles) {
    for (let i = 1; i < seg.length; i += 3) {
      if (seg[i] > maxBridgeY) maxBridgeY = seg[i];
    }
  }
  assert.ok(
    maxBridgeY >= BASE_Y + 6.0,
    `Expected bridge 403 lifted well above ground (${BASE_Y}), got maxY=${maxBridgeY.toFixed(2)}`
  );

  // Confirm the side street 406 connected to the ramp node is NOT lifted anywhere.
  const sideProfiles = bundle.solvedRoadProfilesByOsmId?.[406];
  assert.ok(sideProfiles && sideProfiles.length > 0, 'Expected solved profile for side street 406');
  let maxSideLift = -Infinity;
  for (const seg of sideProfiles) {
    for (let i = 1; i < seg.length; i += 3) {
      const lift = seg[i] - BASE_Y;
      if (lift > maxSideLift) maxSideLift = lift;
    }
  }
  assert.ok(
    maxSideLift < 0.5,
    `Expected side street 406 not to be lifted by bridge ramp (< 0.5 m above ground), got maxLift=${maxSideLift.toFixed(3)} m`
  );
});

test('e) classifyPedestrianOverTrenchOrANivel distinguishes depressed-only, parallel a_nivel, and at-grade crossings', () => {
  const mkSeg = (
    osmId: number,
    roadClass: number,
    halfW: number,
    ax: number,
    az: number,
    bx: number,
    bz: number,
    isBridge = false
  ) => ({
    osmId,
    roadClass,
    halfW,
    isBridge,
    isTunnel: false,
    xs: Float64Array.from([ax, bx]),
    zs: Float64Array.from([az, bz]),
    minX: Math.min(ax, bx),
    maxX: Math.max(ax, bx),
    minZ: Math.min(az, bz),
    maxZ: Math.max(az, bz),
  });

  const depressedEdge: SolvedGroupEdge = {
    edgeKey: '0_0:501',
    osmId: 501,
    tileKey: '0_0',
    roadIdx: 0,
    isBridge: false,
    layer: 0,
    roadClass: 1,
    halfW: 3.5,
    xs: Float64Array.from([0, 0, 0]),
    zs: Float64Array.from([-40, 0, 40]),
    ys: Float64Array.from([BASE_Y - 6.7, BASE_Y - 6.7, BASE_Y - 6.7]),
    groundYs: Float64Array.from([BASE_Y, BASE_Y, BASE_Y]),
    dists: Float64Array.from([0, 40, 80]),
    reqMinYs: Float64Array.from([BASE_Y - 6.7, BASE_Y - 6.7, BASE_Y - 6.7]),
    totalLen: 80,
    minClearanceM: null,
  };

  const pedSeg = mkSeg(510, 5, 1.5, -10, 0, 10, 0, true);
  const depressedRoad = mkSeg(501, 1, 3.5, 0, -40, 0, 40, false);
  const atGradeRoad = mkSeg(502, 2, 4.0, 0, -40, 0, 40, false);
  const parallelANivel = mkSeg(503, 1, 7.0, -12, 8, 12, 8, true);
  const sampleFieldY = () => BASE_Y;

  // Case A: c5 bridge crossing ONLY a depressed vehicular road
  const resDep = classifyPedestrianOverTrenchOrANivel({
    bridgeSegs: [pedSeg],
    selfOsmIds: new Set([510]),
    groundRoads: [depressedRoad],
    depressedEdgesByOsm: new Map([[501, [depressedEdge]]]),
    aNivelBridgeSegs: [],
    sampleFieldY,
  });
  assert.equal(resDep.keepNearGrade, true);
  assert.equal(resDep.reason, 'over_depressed_only');
  assert.deepEqual(resDep.matchedDepressedOsmIds, [501]);
  assert.equal(resDep.matchedDepressedEdges.length, 1);

  // Case B: c5 bridge parallel alongside an a_nivel vehicular bridge (even if touching another road)
  const resPar = classifyPedestrianOverTrenchOrANivel({
    bridgeSegs: [pedSeg],
    selfOsmIds: new Set([510]),
    groundRoads: [depressedRoad, atGradeRoad],
    depressedEdgesByOsm: new Map([[501, [depressedEdge]]]),
    aNivelBridgeSegs: [parallelANivel],
    sampleFieldY,
  });
  assert.equal(resPar.keepNearGrade, true);
  assert.equal(resPar.reason, 'parallel_a_nivel');

  // Case C: c5 bridge crossing a non-depressed at-grade road with no parallel a_nivel bridge
  const resAtGrade = classifyPedestrianOverTrenchOrANivel({
    bridgeSegs: [pedSeg],
    selfOsmIds: new Set([510]),
    groundRoads: [atGradeRoad],
    depressedEdgesByOsm: new Map(),
    aNivelBridgeSegs: [],
    sampleFieldY,
  });
  assert.equal(resAtGrade.keepNearGrade, false);
  assert.equal(resAtGrade.reason, 'none');
  assert.deepEqual(resAtGrade.matchedDepressedOsmIds, []);

  // Case D: rail crossing prevents over_depressed_only bypass
  const resRail = classifyPedestrianOverTrenchOrANivel({
    bridgeSegs: [pedSeg],
    selfOsmIds: new Set([510]),
    groundRoads: [depressedRoad],
    depressedEdgesByOsm: new Map([[501, [depressedEdge]]]),
    aNivelBridgeSegs: [],
    sampleFieldY,
    hasRailCrossing: true,
  });
  assert.equal(resRail.keepNearGrade, false);
  assert.equal(resRail.reason, 'none');
});

test('f) experimental pedestrian bridge alongside a_nivel roundabout over depressed road stays near grade with gentle slope', () => {
  const tile = makeTile([
    // Short-approach vehicular bridge (a_nivel) crossing road 604 -> forces 604 into ~6.7 m trench
    makeRoad(601, [[-65, 0], [-9, 0]], { roadClass: 1, widthM: 14 }),
    makeRoad(602, [[-9, 0], [9, 0]], { roadClass: 1, widthM: 14, bridge: true, layer: 1 }),
    makeRoad(603, [[9, 0], [65, 0]], { roadClass: 1, widthM: 14 }),
    makeRoad(604, [[0, -70], [0, 70]], { roadClass: 1, widthM: 7 }),
    // Parallel c5 footbridge hugging the a_nivel bridge over the same depressed road 604
    makeRoad(611, [[-35, -10], [-9, -10]], { roadClass: 5, widthM: 3 }),
    makeRoad(612, [[-9, -10], [9, -10]], { roadClass: 5, widthM: 3, bridge: true, layer: 1 }),
    makeRoad(613, [[9, -10], [35, -10]], { roadClass: 5, widthM: 3 }),
  ]);
  const grid = makeFlatGrid(BASE_Y);
  const ctx = makeWorldCtx(tile, grid);

  const solved = solveBridgeGroupsInWorld(ctx, true);
  let vehGroup: SolvedBridgeGroup | null = null;
  let pedGroup: SolvedBridgeGroup | null = null;
  for (const g of solved.values()) {
    if (g.info.osmIds.includes(602)) vehGroup = g;
    if (g.info.osmIds.includes(612)) pedGroup = g;
  }
  assert.ok(vehGroup, 'Expected vehicular bridge group for 602');
  assert.ok(pedGroup, 'Expected pedestrian bridge group for 612');
  assert.equal(vehGroup.info.desnivelRole, 'a_nivel');
  assert.equal(pedGroup.info.desnivelRole, 'a_nivel');
  assert.equal(pedGroup.info.impossible, false);

  const pedEdge = pedGroup.bridgeEdges[0];
  let maxPedLift = -Infinity;
  for (let i = 0; i < pedEdge.ys.length; i++) {
    const lift = pedEdge.ys[i] - BASE_Y;
    if (lift > maxPedLift) maxPedLift = lift;
  }
  assert.ok(
    maxPedLift < 1.0,
    `Expected pedestrian bridge 612 to stay near grade (< 1.0 m above ${BASE_Y}), got maxLift=${maxPedLift.toFixed(2)} m`
  );
  assert.ok(
    pedGroup.info.maxRampSlopePct <= 25.0,
    `Expected pedestrian bridge 612 max ramp slope <= 25%, got ${pedGroup.info.maxRampSlopePct}%`
  );
});

