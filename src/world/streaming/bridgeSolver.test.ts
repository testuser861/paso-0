import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRIDGE_APPROACH_MAX_SLOPE,
  BRIDGE_LAYER_CLEARANCE_M,
  BRIDGE_ROAD_CLEARANCE_M,
  solveBridgeGroupsInWorld,
  solveBridgeProfilesFromApproaches,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
} from './bridgeSolver';
import type { ConformedRoadProfile } from './aburraGeometry';
import type { ComputedJunction, ProfileEndpointBinding } from './roadJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeFlatGrid(samplesPerSide: number, yVal = 0): DecodedHeightGrid {
  const count = samplesPerSide * samplesPerSide;
  const heightsDm = new Int16Array(count);
  const heightsY = new Float32Array(count);
  heightsDm.fill(Math.round(yVal * 10));
  heightsY.fill(yVal);
  return {
    samplesPerSide,
    heightBase: 1400,
    heightsDm,
    heightsY,
    minGameY: yVal,
    maxGameY: yVal,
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
    ptsDm,
    widthM: opts.widthM ?? 7,
    roadClass: opts.roadClass ?? 2,
    oneway: (opts.oneway ?? 0) as -1 | 0 | 1,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    name: opts.name ?? `way-${osmId}`,
  };
}

function makeTile(
  id: string,
  ix: number,
  iz: number,
  centerX: number,
  centerZ: number,
  renderRoads: RenderRoad[]
): TileData {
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

function makeCtx(entries: BridgeWorldTileEntry[], tileSizeM = 500): BridgeWorldContext {
  const tiles = new Map<string, BridgeWorldTileEntry>();
  for (const e of entries) tiles.set(e.key, e);
  return { tiles, tileSizeM, heightSpacingM: 10 };
}

function bytesOfFloat64(arr: Float64Array): Uint8Array {
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}

test('cross-border bridge group produces byte-for-byte identical deck samples from both tiles', () => {
  const grid = makeFlatGrid(51, 0);
  // Tile A centered at (-250, 0), Tile B centered at (+250, 0); shared border at world x = 0.
  const tileA = makeTile('0_0', 0, 0, -250, 0, [
    makeRoad(100, [[50, 0], [210, 0]], { bridge: false, layer: 0 }),
    makeRoad(200, [[210, 0], [250, 0]], { bridge: true, layer: 1 }),
    // Ground road underneath inside Tile A near the border
    makeRoad(300, [[230, -80], [230, 80]], { bridge: false, layer: 0 }),
  ]);
  const tileB = makeTile('1_0', 1, 0, 250, 0, [
    makeRoad(200, [[-250, 0], [-210, 0]], { bridge: true, layer: 1 }),
    makeRoad(101, [[-210, 0], [-50, 0]], { bridge: false, layer: 0 }),
  ]);

  const ctxFromA = makeCtx([
    { key: '0_0', centerX: -250, centerZ: 0, tile: tileA, grid },
    { key: '1_0', centerX: 250, centerZ: 0, tile: tileB, grid },
  ]);
  const ctxFromB = makeCtx([
    { key: '1_0', centerX: 250, centerZ: 0, tile: tileB, grid },
    { key: '0_0', centerX: -250, centerZ: 0, tile: tileA, grid },
  ]);

  const solvedA = solveBridgeGroupsInWorld(ctxFromA);
  const solvedB = solveBridgeGroupsInWorld(ctxFromB);
  assert.equal(solvedA.size, 1);
  assert.equal(solvedB.size, 1);

  const gA = Array.from(solvedA.values())[0];
  const gB = Array.from(solvedB.values())[0];
  assert.equal(gA.groupKey, gB.groupKey);
  assert.deepEqual(bytesOfFloat64(gA.profileSamplesByteView), bytesOfFloat64(gB.profileSamplesByteView));
  assert.ok(gA.info.minClearanceM !== null && gA.info.minClearanceM >= BRIDGE_ROAD_CLEARANCE_M - 0.05);
});

test('synthetic overpass clears at-grade road by >= 5.5 m with ramp slope <= 8%', () => {
  const grid = makeFlatGrid(51, 0);
  const tile = makeTile('0_0', 0, 0, 0, 0, [
    // Give >= 90 m approaches on both sides so a 1.2 m thick beam achieves >= 5.5 m soffit clearance at <= 8%
    makeRoad(10, [[-115, 0], [-20, 0]], { bridge: false, layer: 0 }),
    makeRoad(20, [[-20, 0], [20, 0]], { bridge: true, layer: 1 }),
    makeRoad(30, [[20, 0], [115, 0]], { bridge: false, layer: 0 }),
    // Crossing at-grade road underneath
    makeRoad(40, [[0, -100], [0, 100]], { bridge: false, layer: 0 }),
  ]);

  const solved = solveBridgeGroupsInWorld(makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile, grid }]));
  assert.equal(solved.size, 1);
  const g = Array.from(solved.values())[0];
  assert.equal(g.info.impossible, false, g.info.impossibleCause ?? '');
  assert.ok(
    g.info.minClearanceM !== null && g.info.minClearanceM >= BRIDGE_ROAD_CLEARANCE_M - 0.02,
    `Expected clearance >= 5.5 m, got ${g.info.minClearanceM}`
  );
  assert.ok(
    g.info.maxRampSlopePct <= BRIDGE_APPROACH_MAX_SLOPE * 100 + 0.5,
    `Expected ramp slope <= 8%, got ${g.info.maxRampSlopePct.toFixed(2)}%`
  );
});

test('synthetic 3-layer interchange respects clearances between all layers', () => {
  const grid = makeFlatGrid(51, 0);
  const tile = makeTile('0_0', 0, 0, 0, 0, [
    // Layer 0 ground road
    makeRoad(1, [[-200, 0], [200, 0]], { bridge: false, layer: 0 }),
    // Layer 1 bridge running N-S over Layer 0 at (0,0)
    makeRoad(10, [[-10, -220], [-10, -25]], { bridge: false, layer: 0 }),
    makeRoad(11, [[-10, -25], [-10, 25]], { bridge: true, layer: 1 }),
    makeRoad(12, [[-10, 25], [-10, 220]], { bridge: false, layer: 0 }),
    // Layer 2 bridge running E-W (slightly offset in Z=0) over Layer 1 at (-10, 0) and Layer 0
    makeRoad(20, [[-230, 0], [-40, 0]], { bridge: false, layer: 0 }),
    makeRoad(21, [[-40, 0], [40, 0]], { bridge: true, layer: 2 }),
    makeRoad(22, [[40, 0], [230, 0]], { bridge: false, layer: 0 }),
  ]);

  const solved = solveBridgeGroupsInWorld(makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile, grid }]));
  assert.equal(solved.size, 2);
  const byLayer = Array.from(solved.values()).sort((a, b) => a.info.layer - b.info.layer);
  const g1 = byLayer[0];
  const g2 = byLayer[1];
  assert.equal(g1.info.layer, 1);
  assert.equal(g2.info.layer, 2);

  // Sample heights at crossing (-10, 0)
  const yAt = (g: typeof g1, tx: number, tz: number) => {
    let best = 0;
    let bestD = Infinity;
    for (const e of g.bridgeEdges) {
      for (let k = 0; k < e.xs.length; k++) {
        const d = Math.hypot(e.xs[k] - tx, e.zs[k] - tz);
        if (d < bestD) {
          bestD = d;
          best = e.ys[k];
        }
      }
    }
    return best;
  };
  const y1 = yAt(g1, -10, 0);
  const y2 = yAt(g2, -10, 0);
  assert.ok(y1 >= BRIDGE_ROAD_CLEARANCE_M - 0.1, `Layer 1 height expected >= 5.5 m, got ${y1.toFixed(2)} m`);
  assert.ok(
    y2 - y1 >= BRIDGE_LAYER_CLEARANCE_M - 0.25,
    `Layer 2 - Layer 1 clearance expected >= 5.5 m, got ${(y2 - y1).toFixed(2)} m (y1=${y1.toFixed(2)}, y2=${y2.toFixed(2)})`
  );
});

test('access meeting an anchored junction stays anchored at the junction and rises after it with no step', () => {
  const grid = makeFlatGrid(51, 0);
  // Junction at (-120, 0), access road from (-120, 0) to (-20, 0), bridge from (-20, 0) to (20, 0) over road at x=0
  const rAccL = makeRoad(100, [[-120, 0], [-20, 0]], { bridge: false, layer: 0 });
  const rBridge = makeRoad(101, [[-20, 0], [20, 0]], { bridge: true, layer: 1 });
  const rAccR = makeRoad(102, [[20, 0], [180, 0]], { bridge: false, layer: 0 });
  const rCross = makeRoad(103, [[0, -100], [0, 100]], { bridge: false, layer: 0 });
  const tile = makeTile('0_0', 0, 0, 0, 0, [rAccL, rBridge, rAccR, rCross]);

  const makeProf = (road: RenderRoad, isBridge: boolean, xsArr: number[], zsArr: number[]): ConformedRoadProfile => {
    const n = xsArr.length;
    const xs = new Float32Array(xsArr);
    const zs = new Float32Array(zsArr);
    const ys = new Float32Array(n);
    const leftYs = new Float32Array(n);
    const rightYs = new Float32Array(n);
    const dists = new Float32Array(n);
    const perpX = new Float32Array(n);
    const perpZ = new Float32Array(n);
    const nxs = new Float32Array(n);
    const nys = new Float32Array(n).fill(1);
    const nzs = new Float32Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      ys[i] = 0.15;
      leftYs[i] = 0.15;
      rightYs[i] = 0.15;
      if (i > 0) acc += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
      dists[i] = acc;
      const dx = i < n - 1 ? xs[i + 1] - xs[i] : xs[i] - xs[i - 1];
      const dz = i < n - 1 ? zs[i + 1] - zs[i] : zs[i] - zs[i - 1];
      const len = Math.hypot(dx, dz) || 1;
      perpX[i] = -dz / len;
      perpZ[i] = dx / len;
    }
    return {
      road,
      xs,
      zs,
      ys,
      leftYs,
      rightYs,
      dists,
      perpX,
      perpZ,
      nxs,
      nys,
      nzs,
      count: n,
      halfW: road.widthM * 0.5,
      isBridge,
      yOff: 0.15,
    } as ConformedRoadProfile;
  };

  const pAccL = makeProf(rAccL, false, [-120, -100, -80, -60, -40, -20], [0, 0, 0, 0, 0, 0]);
  const pBridge = makeProf(rBridge, true, [-20, 0, 20], [0, 0, 0]);
  const pAccR = makeProf(rAccR, false, [20, 60, 100, 140, 180], [0, 0, 0, 0, 0]);
  const pCross = makeProf(rCross, false, [0, 0, 0], [-100, 0, 100]);

  const fakeJunction = {
    centerX: -120,
    centerZ: 0,
    surfaceY: 0.15,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    maxRadiusM: 6,
    ownedByTile: true,
    hasTrafficSignal: false,
    polygon: [],
    legs: [],
    cutEdges: [],
    nodeIds: [1],
  } as unknown as ComputedJunction;
  const fakeLeg = {
    roadIdx: 0,
    osmId: 100,
    isStart: true,
    cutX: -120,
    cutZ: 0,
    leftX: -120,
    leftZ: -3.5,
    rightX: -120,
    rightZ: 3.5,
    dirX: 1,
    dirZ: 0,
    halfW: 3.5,
    roadClass: 2,
    layer: 0,
  };
  const bindings: ProfileEndpointBinding[] = [
    { startJunction: fakeJunction, startLeg: fakeLeg as never, endJunction: null, endLeg: null },
    { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
    { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
    { startJunction: null, startLeg: null, endJunction: null, endLeg: null },
  ];

  solveBridgeProfilesFromApproaches(
    [pAccL, pBridge, pAccR, pCross],
    bindings,
    [],
    [],
    null,
    grid,
    500,
    () => 0,
    () => 0,
    () => {},
    () => {},
    [fakeJunction],
    makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile, grid }]),
    0,
    0,
    tile
  );

  // Access start stays pinned at junction surfaceY (0.15 m), rises toward bridge, zero step at abutment (-20, 0)
  assert.ok(Math.abs(pAccL.ys[0] - 0.15) < 0.005, `Expected junction anchor 0.15 m, got ${pAccL.ys[0]}`);
  assert.ok(pAccL.ys[pAccL.count - 1] > 4.5, `Expected raised abutment > 4.5 m, got ${pAccL.ys[pAccL.count - 1]}`);
  assert.ok(
    Math.abs(pAccL.ys[pAccL.count - 1] - pBridge.ys[0]) < 0.01,
    `Expected abutment seam < 1 cm, got ${Math.abs(pAccL.ys[pAccL.count - 1] - pBridge.ys[0])}`
  );
});

test('bridge with nothing underneath stays at approach height and emits no pillars', () => {
  const grid = makeFlatGrid(51, 5);
  const rAccL = makeRoad(1, [[-100, 0], [-20, 0]], { bridge: false, layer: 0 });
  const rBridge = makeRoad(2, [[-20, 0], [20, 0]], { bridge: true, layer: 0 });
  const rAccR = makeRoad(3, [[20, 0], [100, 0]], { bridge: false, layer: 0 });
  const tile = makeTile('0_0', 0, 0, 0, 0, [rAccL, rBridge, rAccR]);

  const makeProf = (road: RenderRoad, isBridge: boolean, xsArr: number[]): ConformedRoadProfile => {
    const n = xsArr.length;
    const xs = new Float32Array(xsArr);
    const zs = new Float32Array(n);
    const ys = new Float32Array(n).fill(5.15);
    const dists = new Float32Array(n);
    for (let i = 1; i < n; i++) dists[i] = dists[i - 1] + Math.abs(xs[i] - xs[i - 1]);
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
      halfW: 3.5,
      isBridge,
      yOff: 0.15,
    } as ConformedRoadProfile;
  };

  const pAccL = makeProf(rAccL, false, [-100, -60, -20]);
  const pBridge = makeProf(rBridge, true, [-20, 0, 20]);
  const pAccR = makeProf(rAccR, false, [20, 60, 100]);

  const res = solveBridgeProfilesFromApproaches(
    [pAccL, pBridge, pAccR],
    [{ startJunction: null, startLeg: null, endJunction: null, endLeg: null }, { startJunction: null, startLeg: null, endJunction: null, endLeg: null }, { startJunction: null, startLeg: null, endJunction: null, endLeg: null }],
    [],
    [],
    null,
    grid,
    500,
    () => 5,
    () => 5,
    () => {},
    () => {},
    [],
    makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile, grid }]),
    0,
    0,
    tile
  );

  for (let k = 0; k < pBridge.count; k++) {
    assert.ok(Math.abs(pBridge.ys[k] - 5.15) < 0.05, `Expected deck near approach 5.15 m, got ${pBridge.ys[k]}`);
  }
  assert.equal(res.pillarsByProfile.get(1)?.length ?? 0, 0, 'Expected zero pillars on flat bridge <= 3 m above ground');
});

test('solver is strictly deterministic across repeated runs and reversed input ordering', () => {
  const grid = makeFlatGrid(51, 0);
  const roads = [
    makeRoad(10, [[-180, 0], [-25, 0]], { bridge: false, layer: 0 }),
    makeRoad(20, [[-25, 0], [25, 0]], { bridge: true, layer: 1 }),
    makeRoad(30, [[25, 0], [180, 0]], { bridge: false, layer: 0 }),
    makeRoad(40, [[0, -100], [0, 100]], { bridge: false, layer: 0 }),
  ];
  const tile1 = makeTile('0_0', 0, 0, 0, 0, roads);
  const tile2 = makeTile('0_0', 0, 0, 0, 0, roads.slice().reverse());

  const r1 = solveBridgeGroupsInWorld(makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile: tile1, grid }]));
  const r2 = solveBridgeGroupsInWorld(makeCtx([{ key: '0_0', centerX: 0, centerZ: 0, tile: tile2, grid }]));
  const g1 = Array.from(r1.values())[0];
  const g2 = Array.from(r2.values())[0];

  assert.equal(g1.groupKey, g2.groupKey);
  assert.deepEqual(bytesOfFloat64(g1.profileSamplesByteView), bytesOfFloat64(g2.profileSamplesByteView));
  assert.equal(g1.info.minClearanceM, g2.info.minClearanceM);
  assert.equal(g1.info.maxRampSlopePct, g2.info.maxRampSlopePct);
});
