import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTileNearGeometryBundle, type ConformedRoadProfile } from './aburraGeometry';
import {
  applyPostResolutionGapGuard,
  classifyPedestrianOverTrenchOrANivel,
  solveBridgeGroupsInWorld,
  type BridgeWorldContext,
  type SolvedBridgeGroup,
  type SolvedGroupEdge,
} from './bridgeSolver';
import { isRealRoadCrossingUnderBridge } from './experimental/elevacionPuentes';
import { applyPendingLegContinuationsExperimental } from './experimental/topologiaCruces';
import { trimOverlappingSameLayerCarriageways } from './roadCorridors';
import type { ComputedJunction, JunctionLeg, SplitRoadSegment } from './roadJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData, TileWater } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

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

test('g) straight (non-roundabout) a_nivel grade-separation stays flat across excavated pit over hunde road', () => {
  // Straight road crossing (NOT a circular roundabout) with short approaches -> role `a_nivel`.
  // Terrain has a 6.0 m pit beneath the bridge (even slightly past the abutments at x = +-10).
  const tile = makeTile([
    makeRoad(701, [[-70, 0], [-10, 0]], { roadClass: 2, widthM: 8 }),
    makeRoad(702, [[-10, 0], [10, 0]], { roadClass: 2, widthM: 8, bridge: true, layer: 1 }),
    makeRoad(703, [[10, 0], [70, 0]], { roadClass: 2, widthM: 8 }),
    makeRoad(704, [[0, -65], [0, 65]], { roadClass: 2, widthM: 8 }),
  ]);
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      const lz = -TILE_SIZE_M * 0.5 + iz * HEIGHT_SPACING_M;
      const inPit = Math.abs(lx) <= 11 && Math.abs(lz) <= 25;
      const y = inPit ? BASE_Y - 6.0 : BASE_Y;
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
  assert.equal(solved.info.desnivelRole, 'a_nivel', 'Expected straight grade-separation to stay a_nivel');
  assert.equal(solved.info.hasObstacle, false, 'Expected depressed lower road to be skipped as obstacle');
  assert.equal(solved.info.gapWarning, undefined, 'Expected no gap warning over full ~6.7 m trench');

  const eb = solved.bridgeEdges[0];
  assert.ok(eb && eb.ys.length >= 2, 'Expected solved bridge edge');
  for (let i = 0; i < eb.ys.length; i++) {
    assert.ok(
      Math.abs(eb.ys[i] - (BASE_Y + 0.15)) <= 0.35,
      `Expected straight a_nivel bridge vertex ${i} to stay flat near ${BASE_Y + 0.15} (outside pit), got ${eb.ys[i].toFixed(2)}`
    );
  }
  assert.ok(
    solved.info.gapMinM !== undefined && solved.info.gapMinM >= 5.5,
    `Expected post-resolution gapMinM >= 5.5 m, got ${solved.info.gapMinM}`
  );
});

test('h) post-resolution clearance guard reacts cleanly when lower road only descends 2.5 m', () => {
  // Build a straight a_nivel bridge graph: [-outerX .. -8] (access), [-8 .. 8] (bridge), [8 .. outerX] (access)
  const buildBridgeGraph = (outerX: number, initialDeckY = BASE_Y) => {
    const xs: number[] = [];
    for (let x = -outerX; x <= outerX; x += 4) xs.push(x);
    if (xs[xs.length - 1] !== outerX) xs.push(outerX);
    if (!xs.includes(-8)) xs.push(-8);
    if (!xs.includes(8)) xs.push(8);
    xs.sort((a, b) => a - b);

    const nodes = xs.map((x, idx) => {
      const isBridge = x >= -8 && x <= 8;
      const isAnchor = idx === 0 || idx === xs.length - 1;
      const y = isBridge ? initialDeckY : BASE_Y;
      return {
        idx,
        wx: x,
        wz: 0,
        groundY: BASE_Y,
        anchorY: BASE_Y,
        isBridge,
        isAnchor,
        isJunction: false,
        reqMinY: -Infinity,
        reqBaseY: 0,
        reqClr: 0,
        hasObstacle: false,
        obstacleKind: null as string | null,
        obstacleOsmId: -1,
        obstacleRoadClass: -1,
        obstacleX: x,
        obstacleZ: 0,
        y,
        envY: y,
        capY: Infinity,
        neighbors: [] as Array<{ to: number; ds: number; natSlope: number; isBridgeEdge: boolean }>,
        distFromAbutment: isBridge ? 0 : Math.min(Math.abs(x + 8), Math.abs(x - 8)),
      };
    });

    for (let i = 0; i < nodes.length - 1; i++) {
      const ds = Math.max(0.05, nodes[i + 1].wx - nodes[i].wx);
      const isBridgeEdge = nodes[i].isBridge && nodes[i + 1].isBridge;
      nodes[i].neighbors.push({ to: i + 1, ds, natSlope: 0, isBridgeEdge });
      nodes[i + 1].neighbors.push({ to: i, ds, natSlope: 0, isBridgeEdge });
    }

    const mkEdgeRef = (id: string, osmId: number, isBridge: boolean, lo: number, hi: number) => {
      const idxs: number[] = [];
      const dists: number[] = [];
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].wx >= lo && nodes[i].wx <= hi) {
          idxs.push(i);
          dists.push(nodes[i].wx - lo);
        }
      }
      const xsArr = Float64Array.from(idxs.map((i) => nodes[i].wx));
      const zsArr = Float64Array.from(idxs.map(() => 0));
      const distsArr = Float64Array.from(dists);
      const totalLen = dists[dists.length - 1] ?? 0;
      const road = makeRoad(
        osmId,
        idxs.map((i) => [nodes[i].wx, 0] as const),
        { roadClass: 2, widthM: 8, bridge: isBridge, layer: isBridge ? 1 : 0 }
      );
      return {
        seg: {
          id,
          osmId,
          tileKey: '0_0',
          tileCenterX: 0,
          tileCenterZ: 0,
          roadIdx: 0,
          road,
          isBridge,
          isTunnel: false,
          layer: isBridge ? 1 : 0,
          roadClass: 2,
          halfW: 4,
          xs: xsArr,
          zs: zsArr,
          dists: distsArr,
          totalLen,
          minX: lo,
          maxX: hi,
          minZ: 0,
          maxZ: 0,
          startX: lo,
          startZ: 0,
          endX: hi,
          endZ: 0,
          startKey: `${lo},0`,
          endKey: `${hi},0`,
          startOsmKey: `${osmId}:${lo},0`,
          endOsmKey: `${osmId}:${hi},0`,
        },
        nodeIndices: idxs,
        dists,
      };
    };

    const edgeRefs = [
      mkEdgeRef('0_0:801', 801, false, -outerX, -8),
      mkEdgeRef('0_0:802', 802, true, -8, 8),
      mkEdgeRef('0_0:803', 803, false, 8, outerX),
    ];
    return { nodes, edgeRefs };
  };

  // Lower road at x = 0 only descends 2.5 m (short ramp capped at <= 12%).
  const shortLowerDropEdge: SolvedGroupEdge = {
    edgeKey: '0_0:804',
    osmId: 804,
    tileKey: '0_0',
    roadIdx: 3,
    isBridge: false,
    layer: 0,
    roadClass: 2,
    halfW: 4,
    xs: Float64Array.from([0, 0, 0]),
    zs: Float64Array.from([-21, 0, 21]),
    ys: Float64Array.from([BASE_Y, BASE_Y - 2.5, BASE_Y]),
    groundYs: Float64Array.from([BASE_Y, BASE_Y, BASE_Y]),
    dists: Float64Array.from([0, 21, 42]),
    reqMinYs: Float64Array.from([BASE_Y, BASE_Y - 2.5, BASE_Y]),
    totalLen: 42,
    minClearanceM: null,
  };

  // Case 1: bridge has ample approach length (44 m -> 36 m each side, 3.0 m / 36 m = 8.3% <= 12%)
  // Guard lifts deck minimally so gap >= 5.5 m with zero warning.
  const gLift = buildBridgeGraph(44);
  const resLift = applyPostResolutionGapGuard({
    nodes: gLift.nodes,
    edgeRefs: gLift.edgeRefs,
    depressedEdges: [shortLowerDropEdge],
    selfOsmIds: new Set([802]),
    role: 'a_nivel',
    anyObstacle: false,
  });
  assert.equal(resLift.gapGuardAction, 'lifted', 'Expected guard to minimally lift feasible bridge');
  assert.equal(resLift.gapWarning, undefined, 'Expected no gap_insuficiente warning once lifted');
  assert.ok(
    resLift.gapMinM !== undefined && resLift.gapMinM >= 5.45,
    `Expected lifted gap >= 5.5 m, got ${resLift.gapMinM}`
  );
  const centerNode = gLift.nodes.find((nd) => nd.wx === 0)!;
  assert.ok(
    centerNode.y >= BASE_Y + 2.95 && centerNode.y <= BASE_Y + 3.25,
    `Expected minimal lift ~3.0 m above BASE_Y, got ${(centerNode.y - BASE_Y).toFixed(2)} m`
  );

  // Case 2: bridge approaches are too short (16 m -> 8 m each side, 3.0 m / 8 m = 37.5% > 12%)
  // Guard cannot reach 5.5 m under 12% cap -> emits clear diagnostic warning `gap_insuficiente`.
  const gShort = buildBridgeGraph(16);
  const resWarn = applyPostResolutionGapGuard({
    nodes: gShort.nodes,
    edgeRefs: gShort.edgeRefs,
    depressedEdges: [shortLowerDropEdge],
    selfOsmIds: new Set([802]),
    role: 'a_nivel',
    anyObstacle: false,
  });
  assert.equal(resWarn.gapWarning, 'gap_insuficiente', 'Expected gap_insuficiente warning on very short ramp');
  assert.equal(resWarn.gapGuardAction, 'gap_insuficiente');
  assert.ok(
    resWarn.gapMinM !== undefined && resWarn.gapMinM < 5.5,
    `Expected reported gapMinM < 5.5 m, got ${resWarn.gapMinM}`
  );
  assert.ok(
    resWarn.pendingNote?.includes('gap_insuficiente'),
    `Expected pendingNote mentioning gap_insuficiente, got ${resWarn.pendingNote}`
  );

  // Case 3 (anti-floating): `a_nivel` deck pushed > 7.5 m over a surface road with no obstacle is re-seated.
  const surfaceLowerEdge: SolvedGroupEdge = {
    ...shortLowerDropEdge,
    ys: Float64Array.from([BASE_Y, BASE_Y, BASE_Y]),
    reqMinYs: Float64Array.from([BASE_Y, BASE_Y, BASE_Y]),
  };
  const gFloat = buildBridgeGraph(44, BASE_Y + 8.5);
  const resReseat = applyPostResolutionGapGuard({
    nodes: gFloat.nodes,
    edgeRefs: gFloat.edgeRefs,
    depressedEdges: [surfaceLowerEdge],
    selfOsmIds: new Set([802]),
    role: 'a_nivel',
    anyObstacle: false,
  });
  assert.equal(resReseat.gapGuardAction, 'reseated_a_nivel');
  assert.ok(
    Math.abs(gFloat.nodes.find((nd) => nd.wx === 0)!.y - BASE_Y) < 0.01,
    'Expected floating a_nivel deck to be re-seated at BASE_Y'
  );
});

test('i) vehicular bridge over deep river canyon stays at bank height and lifts collinear 3-leg abutment junction without cliffs', () => {
  // High flat land banks at BASE_Y (100 m) separated by a deep 10 m river canyon centered at x = 0.
  const river: TileWater = {
    osmId: 9001,
    isRiver: true,
    isPolygon: false,
    widthDm: 220, // 22 m wide
    name: 'Río Test',
    ptsDm: [0, -2000, 0, 2000],
  };
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      let y = BASE_Y;
      if (Math.abs(lx) <= 11) {
        y = BASE_Y - 10;
      } else if (Math.abs(lx) < 22) {
        const u = (Math.abs(lx) - 11) / 11;
        y = BASE_Y - 10 * (1 - u);
      }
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

  // West approach -> bridge [-10..10] -> short east connector [10..15] -> 3-leg junction at (15, 0)
  // with east continuation [15..80] and short north stub [15,0..15,-12] -> continuation [15,-12..15,-65].
  const tile = makeTile(
    [
      makeRoad(901, [[-80, 0], [-10, 0]], { roadClass: 2, widthM: 8 }),
      makeRoad(902, [[-10, 0], [10, 0]], { roadClass: 2, widthM: 8, bridge: true, layer: 1 }),
      makeRoad(903, [[10, 0], [15, 0], [80, 0]], { roadClass: 2, widthM: 8 }),
      makeRoad(904, [[15, 0], [15, -12]], { roadClass: 4, widthM: 4 }),
      makeRoad(905, [[15, -12], [15, -65]], { roadClass: 4, widthM: 4 }),
    ],
    [river]
  );

  const bundle = buildTileNearGeometryBundle(
    tile,
    grid,
    TILE_SIZE_M,
    HEIGHT_SPACING_M,
    { north: null, south: null, west: null, east: null, nw: null, ne: null, sw: null, se: null },
    null,
    undefined,
    null,
    'clasico',
    false,
    true
  );

  const solvedMap = bundle.solvedRoadProfilesByOsmId ?? {};
  const bridgePts = solvedMap[902]?.[0];
  assert.ok(bridgePts && bridgePts.length >= 6, 'Expected solved river bridge 902');
  const maxSlopeOf = (flat: Float32Array | number[]) => {
    let maxSl = 0;
    for (let i = 0; i + 5 < flat.length; i += 3) {
      const ds = Math.hypot(flat[i + 3] - flat[i], flat[i + 5] - flat[i + 2]);
      if (ds > 0.05) {
        const sl = (Math.abs(flat[i + 4] - flat[i + 1]) / ds) * 100;
        if (sl > maxSl) maxSl = sl;
      }
    }
    return maxSl;
  };
  for (let i = 1; i < bridgePts.length; i += 3) {
    assert.ok(
      bridgePts[i] >= BASE_Y - 1.0,
      `Bridge 902 plunged into river canyon at pt ${(i - 1) / 3}: y=${bridgePts[i].toFixed(2)} vs bank ${BASE_Y}`
    );
  }
  assert.ok(maxSlopeOf(bridgePts) <= 10, `Expected flat bridge deck, got maxSl=${maxSlopeOf(bridgePts).toFixed(1)}%`);

  for (const osmId of [901, 903, 904, 905]) {
    const segs = solvedMap[osmId] ?? [];
    for (const seg of segs) {
      const sl = maxSlopeOf(seg);
      assert.ok(sl <= 20, `Expected smooth road ${osmId}, got maxSl=${sl.toFixed(1)}%`);
    }
  }
});

test('j) closed-loop pedestrian bridge crossing river twice keeps planar tilted shape and locks interior footpath', () => {
  const river: TileWater = {
    osmId: 9101,
    isRiver: true,
    isPolygon: false,
    widthDm: 200, // 20 m wide along x = 0
    name: 'Río Ped Test',
    ptsDm: [0, -2000, 0, 2000],
  };
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      // Asymmetric banks: west bank = 103 m, east bank = 100 m, deep canyon in middle = 90 m.
      let y = lx < 0 ? BASE_Y + 3.0 : BASE_Y;
      if (Math.abs(lx) <= 10) {
        y = BASE_Y - 10.0;
      } else if (Math.abs(lx) < 18) {
        const bank = lx < 0 ? BASE_Y + 3.0 : BASE_Y;
        const u = (Math.abs(lx) - 10) / 8;
        y = (BASE_Y - 10.0) + (bank - (BASE_Y - 10.0)) * u;
      }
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

  // Closed circle radius 22 m centered on river (x = 0, z = 0) with 24 segments
  // (west/east crests lie cleanly on the flat 103 m / 100 m plateaus outside the 18 m canyon rim)
  const loopPts: Array<[number, number]> = [];
  const N = 24;
  const R = 22;
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2;
    loopPts.push([Math.round(Math.cos(a) * R * 10) / 10, Math.round(Math.sin(a) * R * 10) / 10]);
  }
  loopPts.push(loopPts[0]);
  // East bank interior vertex is k = 0 at (22, 0); footpath branches eastward onto flat east bank
  const tile = makeTile(
    [
      makeRoad(911, loopPts, { roadClass: 5, widthM: 3, bridge: true, layer: 1 }),
      makeRoad(912, [[22, 0], [40, 0]], { roadClass: 5, widthM: 3 }),
    ],
    [river]
  );

  const bundle = buildTileNearGeometryBundle(
    tile,
    grid,
    TILE_SIZE_M,
    HEIGHT_SPACING_M,
    { north: null, south: null, west: null, east: null, nw: null, ne: null, sw: null, se: null },
    null,
    undefined,
    null,
    'clasico',
    false,
    true
  );

  const solvedMap = bundle.solvedRoadProfilesByOsmId ?? {};
  const loopFlat = solvedMap[911]?.[0];
  assert.ok(loopFlat && loopFlat.length >= 12, 'Expected solved closed-loop pedestrian bridge 911');
  let minLoopY = Infinity;
  let maxLoopY = -Infinity;
  let maxLoopSlope = 0;
  for (let i = 0; i + 2 < loopFlat.length; i += 3) {
    const y = loopFlat[i + 1];
    if (y < minLoopY) minLoopY = y;
    if (y > maxLoopY) maxLoopY = y;
    if (i + 5 < loopFlat.length) {
      const ds = Math.hypot(loopFlat[i + 3] - loopFlat[i], loopFlat[i + 5] - loopFlat[i + 2]);
      if (ds > 0.05) {
        const sl = (Math.abs(loopFlat[i + 4] - loopFlat[i + 1]) / ds) * 100;
        if (sl > maxLoopSlope) maxLoopSlope = sl;
      }
    }
  }
  // Zero hammock sag below the lower east bank (100 m)
  assert.ok(
    minLoopY >= BASE_Y - 0.15,
    `Expected circular pedestrian bridge to stay planar without sagging into river, got minY=${minLoopY.toFixed(2)}`
  );
  assert.ok(maxLoopY >= BASE_Y + 2.5, `Expected west crest near 103 m, got maxY=${maxLoopY.toFixed(2)}`);
  assert.ok(maxLoopSlope <= 15, `Expected smooth planar circle slope <= 15%, got ${maxLoopSlope.toFixed(1)}%`);

  // Footpath 912 connects cleanly at (22, 0) to the bridge ring
  const fpFlat = solvedMap[912]?.[0];
  assert.ok(fpFlat && fpFlat.length >= 6, 'Expected solved footpath 912');
  let nearestBridgeY = loopFlat[1];
  let bestD = Infinity;
  for (let i = 0; i + 2 < loopFlat.length; i += 3) {
    const d = Math.hypot(loopFlat[i] - fpFlat[0], loopFlat[i + 2] - fpFlat[2]);
    if (d < bestD) { bestD = d; nearestBridgeY = loopFlat[i + 1]; }
  }
  assert.ok(
    Math.abs(fpFlat[1] - nearestBridgeY) <= 0.15,
    `Expected footpath 912 start (${fpFlat[1].toFixed(2)}) locked to bridge (${nearestBridgeY.toFixed(2)})`
  );
});

test('isRealRoadCrossingUnderBridge ignores parallel frontage roads grazing a bridge deck edge near the abutment', () => {
  // Bridge runs along +X at z=0 (halfW=4.5). A parallel service road runs along +X at z=5.0
  // (halfW=3.5), grazing only the outer deck edge (probe at z=4.5) while diverging from the
  // same ground junction near the abutment (distAbut=3.9..15.6 m).
  for (const distAbut of [3.9, 7.8, 11.7, 15.6]) {
    const hit = isRealRoadCrossingUnderBridge(
      1, 0, // bridge dir +X
      distAbut, 0, // bridge center
      4.5, // bridgeHalfW
      -10, 5.0, // parallel road start
      60, 5.0, // parallel road end
      3.5, // roadHalfW
      distAbut,
      false, // not in abutmentOsmIds (merges at the ground junction)
      distAbut, 4.5 // outer deck-edge probe grazing the service road
    );
    assert.equal(hit, false, `parallel frontage road at distAbut=${distAbut} m must NOT lift the abutment`);
  }
});

test('isRealRoadCrossingUnderBridge still detects stacked parallel roads directly underneath the bridge centerline', () => {
  // Double-decker / stacked viaduct: parallel lower road sits at z=0.8 (directly under the
  // bridge centerline at z=0, inside roadHalfW=3.5). Must still require full clearance.
  const hit = isRealRoadCrossingUnderBridge(
    1, 0,
    8.0, 0,
    4.5,
    -10, 0.8,
    60, 0.8,
    3.5,
    8.0,
    false,
    8.0, 0.0
  );
  assert.equal(hit, true, 'parallel road directly under bridge centerline must still be treated as an obstacle');
});

test('isRealRoadCrossingUnderBridge ignores roads touching an abutment or starting strictly past the abutment plane', () => {
  // Bridge runs from (-9.2, 0) to (0, 0); open abutment at (0, 0) with outward dir (+1, 0).
  // 1) Cross-street starting 2.0 m PAST the abutment at (2.0, 0) -> (2.0, 50.0) (T-junction past end).
  assert.equal(
    isRealRoadCrossingUnderBridge(
      1, 0,
      0, 0,
      3.0,
      2.0, 0,
      2.0, 50,
      3.0,
      0.0,
      false,
      0, 2.5,
      0, 0,
      1, 0
    ),
    false,
    'road starting 2 m past the abutment must NOT be treated as passing under the bridge'
  );
  // Same road checked from the bridge node 1.16 m inside the abutment:
  assert.equal(
    isRealRoadCrossingUnderBridge(
      1, 0,
      -1.16, 0,
      3.0,
      2.0, 0,
      2.0, 50,
      3.0,
      1.16,
      false,
      -1.16, 2.5,
      0, 0,
      1, 0
    ),
    false,
    'road strictly past the abutment plane must NOT trigger from an adjacent deck sample'
  );
  // 2) Road whose endpoint terminates right onto the abutment node (class mismatch case).
  assert.equal(
    isRealRoadCrossingUnderBridge(
      1, 0,
      0, 0,
      1.5,
      0, 0,
      20, 15,
      2.0,
      0.0,
      false,
      0, 0,
      0, 0,
      1, 0
    ),
    false,
    'road terminating right on the abutment node must NOT be treated as an underpass'
  );
  // 3) Real crossing strictly inside the span (-1.0 m inside the abutment) MUST still be detected.
  assert.equal(
    isRealRoadCrossingUnderBridge(
      1, 0,
      0, 0,
      3.0,
      -1.0, -30,
      -1.0, 30,
      3.0,
      0.0,
      false,
      0, 0,
      0, 0,
      1, 0
    ),
    true,
    'road crossing strictly inside the bridge span near an abutment MUST still be detected'
  );
});

test('short creek bridge with a T-junction 2 m past its abutment stays flush with terrain (no floating cliff)', () => {
  const tile = makeTile(
    [
      makeRoad(1001, [[-60, 0], [-12, 0]], { roadClass: 3, widthM: 6 }),
      makeRoad(1002, [[-12, 0], [0, 0]], { roadClass: 3, widthM: 6, bridge: true, layer: 1 }),
      makeRoad(1003, [[0, 0], [2, 0], [80, 0]], { roadClass: 3, widthM: 6 }),
      // Side street joining 1003 at a ground T-junction just 2.0 m past the bridge abutment
      makeRoad(1004, [[2, 0], [2, 60]], { roadClass: 3, widthM: 6 }),
    ],
    [makeStream(10001, [[-6, -60], [-6, 60]], 4)]
  );
  const heightsY = new Float32Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  const heightsDm = new Int16Array(SAMPLES_PER_SIDE * SAMPLES_PER_SIDE);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let iz = 0; iz < SAMPLES_PER_SIDE; iz++) {
    for (let ix = 0; ix < SAMPLES_PER_SIDE; ix++) {
      const lx = -TILE_SIZE_M * 0.5 + ix * HEIGHT_SPACING_M;
      const y = Math.abs(lx + 6) <= 2.5 ? BASE_Y - 5.0 : BASE_Y;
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
  const solved = getSingleGroup(solveBridgeGroupsInWorld(makeWorldCtx(tile, grid), true));
  const rel = solved.info.underpassRelation!;
  assert.equal(rel.hasRoadOrRailCrossing, false, 'T-junction 2 m past abutment must not be flagged as road crossing');
  assert.equal(rel.hasWaterCrossing, true);
  assert.equal(rel.groundOrWaterOnly, true);
  const be = solved.bridgeEdges[0];
  assert.ok(
    Math.abs(be.ys[0] - be.groundYs[0]) < 0.5 &&
      Math.abs(be.ys[be.ys.length - 1] - be.groundYs[be.groundYs.length - 1]) < 0.5,
    `Bridge endpoints must stay flush with terrain, got start=${(be.ys[0] - be.groundYs[0]).toFixed(2)}m end=${(be.ys[be.ys.length - 1] - be.groundYs[be.groundYs.length - 1]).toFixed(2)}m`
  );
});

test('applyPendingLegContinuationsExperimental trims and binds a vehicular bridge continuation directly after a consumed ground leg', () => {
  const fakeJunc = { id: 'j_test' } as ComputedJunction;
  const fakeLeg: JunctionLeg = {
    fromNode: 1,
    toNode: 2,
    dirX: 1,
    dirZ: 0,
    angle: 0,
    widthM: 9,
    roadClass: 1,
    edgeLenM: 50,
    cornerRadiusM: 4,
    trimDistM: 18,
    originX: 0,
    originZ: 0,
    cutX: 18,
    cutZ: 0,
    leftX: 18,
    leftZ: -4.5,
    rightX: 18,
    rightZ: 4.5,
    hasStopLine: false,
    hasCrosswalk: false,
  };
  const bridgeSeg: SplitRoadSegment = {
    road: makeRoad(200, [[10, 0], [60, 0]], { bridge: true, layer: 1, widthM: 9, roadClass: 1 }),
    startJunction: null,
    startLeg: null,
    endJunction: null,
    endLeg: null,
    consumed: false,
  };
  const shortBridgeSeg: SplitRoadSegment = {
    road: makeRoad(201, [[10, 20], [15, 20]], { bridge: true, layer: 1, widthM: 9, roadClass: 1 }),
    startJunction: null,
    startLeg: null,
    endJunction: null,
    endLeg: null,
    consumed: false,
  };
  const sourceGround = makeRoad(100, [[0, 0], [10, 0]], { bridge: false, layer: 0, widthM: 9, roadClass: 1 });
  const sourceGround2 = makeRoad(101, [[0, 20], [10, 20]], { bridge: false, layer: 0, widthM: 9, roadClass: 1 });
  const out = [bridgeSeg, shortBridgeSeg];
  applyPendingLegContinuationsExperimental(
    out,
    [
      {
        junction: fakeJunc,
        leg: fakeLeg,
        tipX: 10,
        tipZ: 0,
        remainingTrimM: 8,
        sourceRoad: sourceGround,
      },
      {
        junction: fakeJunc,
        leg: { ...fakeLeg, cutX: 18, cutZ: 20, originZ: 20, leftZ: 15.5, rightZ: 24.5 },
        tipX: 10,
        tipZ: 20,
        remainingTrimM: 8,
        sourceRoad: sourceGround2,
      },
    ],
    () => {}
  );
  assert.equal(bridgeSeg.consumed, false);
  assert.equal(bridgeSeg.startJunction, fakeJunc);
  assert.equal(bridgeSeg.startLeg, fakeLeg);
  assert.equal(bridgeSeg.road.ptsDm[0], 180, 'bridge start should be trimmed onto junction cutX=18 m');
  assert.equal(bridgeSeg.road.ptsDm[1], 0);
  // Short bridge stub must never be deleted as consumed
  assert.equal(shortBridgeSeg.consumed, false);
  assert.equal(shortBridgeSeg.startJunction, null);
});

test('trimOverlappingSameLayerCarriageways trims co-level parallel bridge-vs-ground pair only in smoothTrim mode and ignores viaducts', () => {
  const makeStraightProfile = (
    osmId: number,
    z: number,
    y: number,
    halfW: number,
    isBridge: boolean
  ): ConformedRoadProfile => {
    const xs = new Float32Array([0, 10, 20]);
    const zs = new Float32Array([z, z, z]);
    const ys = new Float32Array([y, y, y]);
    const lOffX = new Float32Array([0, 0, 0]);
    const lOffZ = new Float32Array([-halfW, -halfW, -halfW]);
    const rOffX = new Float32Array([0, 0, 0]);
    const rOffZ = new Float32Array([halfW, halfW, halfW]);
    const perpX = new Float32Array([0, 0, 0]);
    const perpZ = new Float32Array([-1, -1, -1]);
    return {
      road: makeRoad(osmId, [[0, z], [20, z]], { bridge: isBridge, layer: isBridge ? 1 : 0, widthM: halfW * 2, roadClass: 1 }),
      isBridge,
      halfW,
      count: 3,
      xs,
      zs,
      ys,
      leftYs: ys.slice(),
      rightYs: ys.slice(),
      lOffX,
      lOffZ,
      rOffX,
      rOffZ,
      perpX,
      perpZ,
      dists: new Float32Array([0, 10, 20]),
      nxs: new Float32Array([0, 0, 0]),
      nys: new Float32Array([1, 1, 1]),
      nzs: new Float32Array([0, 0, 0]),
      yOff: 0,
    } as ConformedRoadProfile;
  };

  // Classic mode (smoothTrim=false) must NOT trim bridge-vs-ground pairs
  const brClassic = makeStraightProfile(300, 0, 100.5, 4.5, true);
  const grClassic = makeStraightProfile(301, 5.5, 100.0, 3.5, false);
  assert.equal(trimOverlappingSameLayerCarriageways([brClassic, grClassic], undefined, null, 0.65, false), 0);
  assert.ok(Math.abs(brClassic.rOffZ[1] - 4.5) < 1e-4);

  // Experimental mode (smoothTrim=true) trims co-level overlap symmetrically and marks facing interior edges
  const brExp = makeStraightProfile(300, 0, 100.5, 4.5, true);
  const grExp = makeStraightProfile(301, 5.5, 100.0, 3.5, false);
  const corr = {
    pairCount: 0,
    leftInterior: [null, null] as Array<Uint8Array | null>,
    rightInterior: [null, null] as Array<Uint8Array | null>,
    medians: [],
  };
  const trimmed = trimOverlappingSameLayerCarriageways([brExp, grExp], undefined, corr as any, 0.65, true);
  assert.ok(trimmed > 0, 'Expected co-level bridge and frontage road overlap to be trimmed');
  assert.ok(brExp.rOffZ[1] < 4.5 && grExp.lOffZ[1] > -3.5, 'Facing inner edges must pull back');
  assert.equal(corr.rightInterior[0]?.[1], 1, 'Bridge facing side must be marked interior');
  assert.equal(corr.leftInterior[1]?.[1], 1, 'Ground road facing side must be marked interior');

  // Viaduct (ΔY = 5.7 m) must NOT be trimmed in either mode
  const brHigh = makeStraightProfile(302, 0, 105.7, 4.5, true);
  const grLow = makeStraightProfile(303, 5.5, 100.0, 3.5, false);
  assert.equal(trimOverlappingSameLayerCarriageways([brHigh, grLow], undefined, null, 0.65, true), 0);
  assert.ok(Math.abs(brHigh.rOffZ[1] - 4.5) < 1e-4);
});

