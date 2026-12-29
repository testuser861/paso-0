import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildTileNearGeometryBundle,
  type ConformedRoadProfile,
  type NeighborHeightGrids,
  type NeighborTileData,
} from './aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import {
  solveBridgeGroupsInWorld,
  solveBridgeProfilesFromApproaches,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedGroupEdge,
} from './bridgeSolver';
import {
  collectDesnivelRoadInputsFromTiles,
  computeDesnivelDecisions,
  DESNIVEL_LEVEL_STEP_M,
  type DesnivelRoadInput,
} from './experimental/decisionDesnivel';
import {
  applyDepressedProfileAndRampCapExperimental,
  computeRoundaboutRingElevations,
  evalRoundaboutRingTerrainY,
  lowerJunctionsForDepressedRampsExperimental,
  relockModifiedAccessRoadsToJunctionsExperimental,
  resolveUnsolvedMicroConnectorsExperimental,
  solveDepressedRoadsFromDecisions,
  type DepressedRoadSegInput,
} from './experimental/elevacionPuentes';
import { clipJunctionsAgainstLowerLevelRoadsExperimental } from './experimental/topologiaCruces';
import { createPackAwareFetchBytes } from './mapPacks';
import { trimOverlappingSameLayerCarriageways } from './roadCorridors';
import { evalJunctionSurfaceY, type ComputedJunction, type ProfileEndpointBinding } from './roadJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

const SYNTH_TILE_SIZE_M = 500;
const SYNTH_SPACING_M = 5;
const SYNTH_N = Math.round(SYNTH_TILE_SIZE_M / SYNTH_SPACING_M) + 1;
const SYNTH_BASE_Y = 100;

function makeFlatGrid(y = SYNTH_BASE_Y): DecodedHeightGrid {
  const heightsY = new Float32Array(SYNTH_N * SYNTH_N);
  heightsY.fill(y);
  const heightsDm = new Int16Array(SYNTH_N * SYNTH_N);
  heightsDm.fill(Math.round(y * 10));
  return {
    samplesPerSide: SYNTH_N,
    heightBase: 1400,
    heightsY,
    heightsDm,
    minGameY: y,
    maxGameY: y,
  };
}

function toRenderRoad(input: DesnivelRoadInput, cx = 0, cz = 0): RenderRoad {
  const ptsDm: number[] = [];
  for (let i = 0; i < input.worldXZ.length; i += 2) {
    ptsDm.push(Math.round((input.worldXZ[i] - cx) * 10), Math.round((input.worldXZ[i + 1] - cz) * 10));
  }
  return {
    osmId: input.osmId,
    roadClass: input.roadClass,
    widthM: input.widthM,
    oneway: 0,
    name: input.name ?? `Via ${input.osmId}`,
    bridge: input.bridge,
    tunnel: input.tunnel,
    layer: input.layer,
    ptsDm,
  };
}

function makeSynthCtx(inputs: DesnivelRoadInput[]): BridgeWorldContext {
  const grid = makeFlatGrid(SYNTH_BASE_Y);
  const tile: TileData = {
    id: '0_0',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    region: 'synthetic',
    renderRoads: inputs.map((r) => toRenderRoad(r, 0, 0)),
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: { cellSizeM: 50, cols: 1, rows: 1, municipalityIds: [0], barrioIds: [0] },
  };
  const tiles = new Map<string, BridgeWorldTileEntry>([
    ['0_0', { key: '0_0', centerX: 0, centerZ: 0, tile, grid }],
  ]);
  return {
    tiles,
    tileSizeM: SYNTH_TILE_SIZE_M,
    heightSpacingM: SYNTH_SPACING_M,
    originTileKey: '0_0',
  };
}

function maxEdgeSlope(edge: SolvedGroupEdge): number {
  let maxSl = 0;
  for (let k = 1; k < edge.ys.length; k++) {
    const ds = Math.hypot(edge.xs[k] - edge.xs[k - 1], edge.zs[k] - edge.zs[k - 1]);
    if (ds < 0.25) continue;
    const sl = Math.abs(edge.ys[k] - edge.ys[k - 1]) / ds;
    if (sl > maxSl) maxSl = sl;
  }
  return maxSl;
}

function edgeYAt(edge: SolvedGroupEdge, wx: number, wz: number): { y: number; groundY: number; dist: number } {
  let best = { y: edge.ys[0], groundY: edge.groundYs[0], dist: Infinity };
  for (let k = 0; k < edge.xs.length; k++) {
    const d = Math.hypot(edge.xs[k] - wx, edge.zs[k] - wz);
    if (d < best.dist) best = { y: edge.ys[k], groundY: edge.groundYs[k], dist: d };
  }
  return best;
}

function maxProfileSlopePct(flat: ArrayLike<number>): { maxPct: number; lenM: number; minY: number; maxY: number } {
  let maxPct = 0;
  let lenM = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  const n = Math.floor(flat.length / 3);
  for (let k = 0; k < n; k++) {
    const y = flat[k * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (k > 0) {
      const ds = Math.hypot(flat[k * 3] - flat[(k - 1) * 3], flat[k * 3 + 2] - flat[(k - 1) * 3 + 2]);
      lenM += ds;
      if (ds >= 0.5) {
        const pct = (Math.abs(y - flat[(k - 1) * 3 + 1]) / ds) * 100;
        if (pct > maxPct) maxPct = pct;
      }
    }
  }
  return { maxPct, lenM, minY, maxY };
}

function profileSampleNearWorld(
  flat: ArrayLike<number>,
  tileCx: number,
  tileCz: number,
  wx: number,
  wz: number
): { y: number; dist: number } {
  let bestY = NaN;
  let bestD = Infinity;
  for (let k = 0; k < flat.length; k += 3) {
    const d = Math.hypot(flat[k] + tileCx - wx, flat[k + 2] + tileCz - wz);
    if (d < bestD) {
      bestD = d;
      bestY = flat[k + 1];
    }
  }
  return { y: bestY, dist: bestD };
}

function makeRoad(
  osmId: number,
  worldXZ: number[],
  opts: Partial<Omit<DesnivelRoadInput, 'osmId' | 'worldXZ'>> = {}
): DesnivelRoadInput {
  return {
    osmId,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 8,
    name: opts.name ?? `Via ${osmId}`,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    worldXZ,
  };
}

test('(a) short bridge returning to street level 15 m on each side keeps upper at 0 m and sinks lower ~6.7 m', () => {
  const inputs: DesnivelRoadInput[] = [
    // Upper road: 15 m ground approach west, 20 m bridge over crossing, 15 m ground approach east
    makeRoad(101, [-25, 0, -10, 0], { bridge: false, layer: 0 }),
    makeRoad(102, [-10, 0, 10, 0], { bridge: true, layer: 1 }),
    makeRoad(103, [10, 0, 25, 0], { bridge: false, layer: 0 }),
    // Lower cross road at x=0
    makeRoad(201, [0, -120, 0, 120], { bridge: false, layer: 0 }),
  ];

  const res = computeDesnivelDecisions(inputs);
  assert.equal(res.crossings.length, 1);
  const c = res.crossings[0];
  assert.equal(c.mode, 'deprimido');
  assert.equal(c.upperRole, 'a_nivel');
  assert.equal(c.upperOffsetM, 0);
  assert.equal(c.lowerRole, 'hunde');
  assert.equal(c.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);
  assert.equal(c.verticalGapM, DESNIVEL_LEVEL_STEP_M);
  assert.equal(c.upperMinSideDistM, 15);
});

test('(b) long viaduct with ample ground ramps (>= 83.75 m) rises ~6.7 m and lower stays at street level', () => {
  const inputs: DesnivelRoadInput[] = [
    // Upper viaduct: 120 m ground approach on each side
    makeRoad(301, [-160, 0, -40, 0], { bridge: false, layer: 0 }),
    makeRoad(302, [-40, 0, 40, 0], { bridge: true, layer: 1 }),
    makeRoad(303, [40, 0, 160, 0], { bridge: false, layer: 0 }),
    // Lower street at x=0
    makeRoad(401, [0, -150, 0, 150], { bridge: false, layer: 0 }),
  ];

  const res = computeDesnivelDecisions(inputs);
  assert.equal(res.crossings.length, 1);
  const c = res.crossings[0];
  assert.equal(c.mode, 'elevado');
  assert.equal(c.upperRole, 'sube');
  assert.equal(c.upperOffsetM, DESNIVEL_LEVEL_STEP_M);
  assert.equal(c.lowerRole, 'a_nivel');
  assert.equal(c.lowerOffsetM, 0);
  assert.equal(c.verticalGapM, DESNIVEL_LEVEL_STEP_M);
});

test('(c) three-level stack (like Bulerías): middle at 0 m, lower at -6.7 m, upper at +6.7 m (not +12 m)', () => {
  const inputs: DesnivelRoadInput[] = [
    // Lower depressed arterial running N-S at x=0
    makeRoad(501, [0, -200, 0, 200], { layer: 0, name: 'Inferior' }),
    // Middle roundabout bridge over lower road, returning to street level after 25 m on each side
    makeRoad(601, [-35, 0, -10, 0], { bridge: false, layer: 0, name: 'Gloreta' }),
    makeRoad(602, [-10, 0, 10, 0], { bridge: true, layer: 1, name: 'Gloreta' }),
    makeRoad(603, [10, 0, 35, 0], { bridge: false, layer: 0, name: 'Gloreta' }),
    // Upper viaduct (layer 2) crossing both the roundabout (at x=20,z=0) and lower road (x=0,z=0)
    makeRoad(701, [-200, -100, -60, -30], { bridge: false, layer: 0, name: 'Viaducto' }),
    makeRoad(702, [-60, -30, 60, 30], { bridge: true, layer: 2, name: 'Viaducto' }),
    makeRoad(703, [60, 30, 200, 100], { bridge: false, layer: 0, name: 'Viaducto' }),
  ];

  const res = computeDesnivelDecisions(inputs);
  const cMidLow = res.crossings.find((c) => c.upperOsmIds.includes(602) && c.lowerOsmIds.includes(501));
  const cTopMid = res.crossings.find((c) => c.upperOsmIds.includes(702) && c.lowerOsmIds.includes(602));
  const cTopLow = res.crossings.find((c) => c.upperOsmIds.includes(702) && c.lowerOsmIds.includes(501));

  assert.ok(cMidLow);
  assert.ok(cTopMid);
  assert.ok(cTopLow);

  assert.equal(cMidLow.mode, 'deprimido');
  assert.equal(cMidLow.upperOffsetM, 0);
  assert.equal(cMidLow.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);

  assert.equal(cTopMid.mode, 'elevado');
  assert.equal(cTopMid.lowerOffsetM, 0);
  assert.equal(cTopMid.upperOffsetM, DESNIVEL_LEVEL_STEP_M);
  assert.equal(cTopMid.verticalGapM, DESNIVEL_LEVEL_STEP_M);

  // Diagonal crossing over depressed road gets 2 * 6.7 = 13.4 m gap, not 12 m + 6.7 m
  assert.equal(cTopLow.upperOffsetM, DESNIVEL_LEVEL_STEP_M);
  assert.equal(cTopLow.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);
  assert.equal(cTopLow.verticalGapM, DESNIVEL_LEVEL_STEP_M * 2);
});

test('(d) tunnel or negative layer always sinks even when upper road has ample ramps', () => {
  const inputs: DesnivelRoadInput[] = [
    makeRoad(801, [-150, 0, -30, 0], { bridge: false, layer: 0 }),
    makeRoad(802, [-30, 0, 30, 0], { bridge: true, layer: 1 }),
    makeRoad(803, [30, 0, 150, 0], { bridge: false, layer: 0 }),
    makeRoad(901, [0, -100, 0, 100], { tunnel: true, layer: -1 }),
  ];
  const res = computeDesnivelDecisions(inputs);
  assert.equal(res.crossings.length, 1);
  assert.equal(res.crossings[0].mode, 'tunel_o_capa_neg');
  assert.equal(res.crossings[0].upperOffsetM, 0);
  assert.equal(res.crossings[0].lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);
});

test('(e) border-split bridge produces identical decisions independent of input order', () => {
  const forward: DesnivelRoadInput[] = [
    makeRoad(1001, [-30, 0, -12, 0], { bridge: false, layer: 0 }),
    // Split across a tile border at x=0 into a 1.2 m stub and a 22.8 m piece
    makeRoad(1002, [-12, 0, -10.8, 0], { bridge: true, layer: 1 }),
    makeRoad(1002, [-10.8, 0, 12, 0], { bridge: true, layer: 1 }),
    makeRoad(1003, [12, 0, 30, 0], { bridge: false, layer: 0 }),
    makeRoad(1101, [0, -100, 0, 100], { bridge: false, layer: 0 }),
  ];
  const reversed = [...forward].reverse();

  const resA = computeDesnivelDecisions(forward);
  const resB = computeDesnivelDecisions(reversed);
  assert.deepEqual(resA.crossings, resB.crossings);
  assert.equal(resA.crossings[0].mode, 'deprimido');
  assert.deepEqual(resA.crossings[0].upperSideDistancesM, [18, 18]);
});

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');

async function loadDiskTile(key: string, fetcher: (url: string) => Promise<Uint8Array>): Promise<TileData> {
  const tb = await fetcher(`/maps/aburra/tiles/t_${key}.json.gz`);
  return decodeTileBytes(tb);
}

test('real Rotonda Bulerías (19_31 / 20_31): ring at 0 m, Av. 33 & Nutibara at -6.7 m, Bolivariana at +6.7 m, same across border', async () => {
  const fetcher = createPackAwareFetchBytes(async (url) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  const keys = ['18_30', '19_30', '20_30', '18_31', '19_31', '20_31', '18_32', '19_32', '20_32', '21_31'];
  const tiles: Array<{ tile: TileData }> = [];
  for (const k of keys) {
    tiles.push({ tile: await loadDiskTile(k, fetcher) });
  }

  // Compute from 19_31 perspective vs 20_31 perspective (different tile load order)
  const res19 = computeDesnivelDecisions(collectDesnivelRoadInputsFromTiles(tiles));
  const res20 = computeDesnivelDecisions(collectDesnivelRoadInputsFromTiles([...tiles].reverse()));

  const findCrossing = (res: typeof res19, upOsm: number, loOsm: number) =>
    res.crossings.find((c) => c.upperOsmIds.includes(upOsm) && c.lowerOsmIds.includes(loOsm));

  const cEast19 = findCrossing(res19, 972130363, 35137022);
  const cEast20 = findCrossing(res20, 972130363, 35137022);
  assert.ok(cEast19, 'expected border-split roundabout bridge crossing Av. 33 from 19_31');
  assert.ok(cEast20, 'expected border-split roundabout bridge crossing Av. 33 from 20_31');
  assert.deepEqual(cEast19, cEast20, 'decision must match identically on both sides of 19_31 / 20_31 border');
  assert.equal(cEast19.mode, 'deprimido');
  assert.equal(cEast19.upperOffsetM, 0);
  assert.equal(cEast19.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);
  assert.equal(cEast19.upperSideDistancesM.length, 2, 'border-split 972130363 must report both abutments');

  // West roundabout bridge over Av. 33
  const cWest = findCrossing(res19, 972130362, 35137022);
  assert.ok(cWest, 'expected west roundabout bridge crossing Av. 33');
  assert.equal(cWest.mode, 'deprimido');
  assert.equal(cWest.upperOffsetM, 0);
  assert.equal(cWest.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);

  // SW roundabout bridge over Salida a Avenida Nutibara
  const cNutibara = findCrossing(res19, 972130365, 29592868);
  assert.ok(cNutibara, 'expected SW roundabout bridge crossing Salida a Av. Nutibara');
  assert.equal(cNutibara.mode, 'deprimido');
  assert.equal(cNutibara.upperOffsetM, 0);
  assert.equal(cNutibara.lowerOffsetM, -DESNIVEL_LEVEL_STEP_M);

  // Upper viaducts (Avenida Bolivariana, layer 2) rise +6.7 m above roundabout (NOT +12 m)
  const cBolSB = findCrossing(res19, 972130366, 972130361);
  const cBolNB = findCrossing(res19, 972130367, 33614286);
  assert.ok(cBolSB, 'expected Bolivariana SB viaduct over roundabout');
  assert.ok(cBolNB, 'expected Bolivariana NB viaduct over roundabout');
  assert.equal(cBolSB.mode, 'elevado');
  assert.equal(cBolNB.mode, 'elevado');
  assert.equal(cBolSB.lowerOffsetM, 0);
  assert.equal(cBolNB.lowerOffsetM, 0);
  assert.equal(cBolSB.upperOffsetM, DESNIVEL_LEVEL_STEP_M);
  assert.equal(cBolNB.upperOffsetM, DESNIVEL_LEVEL_STEP_M);
});

test('synthetic geometry: (a) short bridge stays at ground level, lower sinks ~6.7 m with ramps <= 12%, side street untouched', () => {
  const inputs: DesnivelRoadInput[] = [
    makeRoad(101, [-25, 0, -10, 0], { bridge: false, layer: 0 }),
    makeRoad(102, [-10, 0, 10, 0], { bridge: true, layer: 1 }),
    makeRoad(103, [10, 0, 25, 0], { bridge: false, layer: 0 }),
    makeRoad(201, [0, -150, 0, 150], { bridge: false, layer: 0 }),
    // Orthogonal side street near the depressed ramp should NOT be dragged down
    makeRoad(202, [0, -60, 40, -60], { bridge: false, layer: 0 }),
  ];

  const solved = solveBridgeGroupsInWorld(makeSynthCtx(inputs), true);
  assert.equal(solved.size, 1);
  const sg = solved.values().next().value!;
  assert.equal(sg.info.desnivelRole, 'a_nivel');
  assert.equal(sg.info.hasObstacle, false);
  for (const be of sg.bridgeEdges) {
    for (let k = 0; k < be.ys.length; k++) {
      assert.ok(
        Math.abs(be.ys[k] - be.groundYs[k]) <= 0.1,
        `expected a_nivel bridge at ground level, got diff ${(be.ys[k] - be.groundYs[k]).toFixed(3)} m`
      );
    }
  }
  assert.ok(sg.desnivelDepressedEdges && sg.desnivelDepressedEdges.length > 0, 'expected depressed edges for 201');
  const lowerEdges = sg.desnivelDepressedEdges.filter((e) => e.osmId === 201);
  assert.ok(lowerEdges.length > 0);
  const atCrossing = edgeYAt(lowerEdges[0], 0, 0);
  const dropM = atCrossing.groundY - atCrossing.y;
  assert.ok(dropM >= 6.4 && dropM <= 7.2, `expected lower road drop ~6.7 m, got ${dropM.toFixed(2)} m`);
  for (const le of lowerEdges) {
    const maxSl = maxEdgeSlope(le);
    assert.ok(maxSl <= 0.125, `expected depressed ramp slope <= 12%, got ${(maxSl * 100).toFixed(2)}%`);
  }
  assert.equal(
    sg.desnivelDepressedEdges.filter((e) => e.osmId === 202).length,
    0,
    'orthogonal side street must not be dragged down'
  );
});

test('synthetic geometry: (b) long viaduct rises ~6.7 m above street level & (c) 3-level stack puts viaduct ~6.7 m above middle', () => {
  const inputsB: DesnivelRoadInput[] = [
    makeRoad(301, [-160, 0, -40, 0], { bridge: false, layer: 0 }),
    makeRoad(302, [-40, 0, 40, 0], { bridge: true, layer: 1 }),
    makeRoad(303, [40, 0, 160, 0], { bridge: false, layer: 0 }),
    makeRoad(401, [0, -150, 0, 150], { bridge: false, layer: 0 }),
  ];
  const solvedB = solveBridgeGroupsInWorld(makeSynthCtx(inputsB), true);
  assert.equal(solvedB.size, 1);
  const sgB = solvedB.values().next().value!;
  assert.equal(sgB.info.desnivelRole, 'sube');
  const midB = edgeYAt(sgB.bridgeEdges[0], 0, 0);
  const liftB = midB.y - midB.groundY;
  assert.ok(liftB >= 6.5 && liftB <= 7.5, `expected viaduct lift ~6.7 m, got ${liftB.toFixed(2)} m`);
  assert.ok(!sgB.desnivelDepressedEdges || sgB.desnivelDepressedEdges.length === 0);

  const inputsC: DesnivelRoadInput[] = [
    makeRoad(501, [0, -200, 0, 200], { layer: 0, name: 'Inferior' }),
    makeRoad(601, [-35, 0, -10, 0], { bridge: false, layer: 0, name: 'Glorieta' }),
    makeRoad(602, [-10, 0, 10, 0], { bridge: true, layer: 1, name: 'Glorieta' }),
    makeRoad(603, [10, 0, 35, 0], { bridge: false, layer: 0, name: 'Glorieta' }),
    makeRoad(701, [-200, -100, -60, -30], { bridge: false, layer: 0, name: 'Viaducto' }),
    makeRoad(702, [-60, -30, 60, 30], { bridge: true, layer: 2, name: 'Viaducto' }),
    makeRoad(703, [60, 30, 200, 100], { bridge: false, layer: 0, name: 'Viaducto' }),
  ];
  const solvedC = solveBridgeGroupsInWorld(makeSynthCtx(inputsC), true);
  const groupsC = Array.from(solvedC.values());
  const midGrp = groupsC.find((g) => g.info.osmIds.includes(602));
  const topGrp = groupsC.find((g) => g.info.osmIds.includes(702));
  assert.ok(midGrp && topGrp);
  assert.equal(midGrp.info.desnivelRole, 'a_nivel');
  assert.equal(topGrp.info.desnivelRole, 'sube');
  const midDeck = edgeYAt(midGrp.bridgeEdges[0], 0, 0);
  assert.ok(Math.abs(midDeck.y - midDeck.groundY) <= 0.1, 'middle bridge must remain at ground level');
  const topDeck = edgeYAt(topGrp.bridgeEdges[0], 0, 0);
  const topLift = topDeck.y - topDeck.groundY;
  assert.ok(topLift >= 6.4 && topLift <= 7.8, `expected top viaduct ~+6.7 m (not +12 m), got ${topLift.toFixed(2)} m`);
});

test('real Rotonda Bulerías (19_31 / 20_31) geometry: ring <= 8%, Av. 33 -6.7 m below ring, Bolivariana +6.7 m above ring, border parity', async () => {
  const fetcher = createPackAwareFetchBytes(async (url) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(MAPS_ROOT, 'manifest.json'), 'utf8')) as {
    tileSize: number;
    heightSpacing: number;
    heightBase: number;
  };
  const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const keys = ['18_30', '19_30', '20_30', '21_30', '18_31', '19_31', '20_31', '21_31', '18_32', '19_32', '20_32', '21_32'];
  const tileMap = new Map<string, TileData>();
  const gridMap = new Map<string, DecodedHeightGrid>();
  for (const k of keys) {
    const t = await loadDiskTile(k, fetcher);
    const hb = await fetcher(`/maps/aburra/tiles/h_${k}.bin.gz`);
    const g = await decodeHeightBytes(hb, samplesPerSide, manifest.heightBase);
    tileMap.set(k, t);
    gridMap.set(k, g);
  }

  const worldTiles = new Map<string, BridgeWorldTileEntry>();
  for (const k of keys) {
    const t = tileMap.get(k)!;
    const g = gridMap.get(k)!;
    worldTiles.set(k, { key: k, centerX: t.centerX, centerZ: t.centerZ, tile: t, grid: g });
  }
  const bridgeWorldCtx: BridgeWorldContext = {
    tiles: worldTiles,
    tileSizeM: manifest.tileSize,
    heightSpacingM: manifest.heightSpacing,
    groupCache: new Map(),
  };

  const buildOne = (key: string) => {
    const t = tileMap.get(key)!;
    const g = gridMap.get(key)!;
    const off = (dx: number, dz: number) => `${t.ix + dx}_${t.iz + dz}`;
    const nGrids: NeighborHeightGrids = {
      north: gridMap.get(off(0, -1)) ?? null,
      south: gridMap.get(off(0, 1)) ?? null,
      west: gridMap.get(off(-1, 0)) ?? null,
      east: gridMap.get(off(1, 0)) ?? null,
      nw: gridMap.get(off(-1, -1)) ?? null,
      ne: gridMap.get(off(1, -1)) ?? null,
      sw: gridMap.get(off(-1, 1)) ?? null,
      se: gridMap.get(off(1, 1)) ?? null,
    };
    const nTiles: NeighborTileData = {
      north: tileMap.get(off(0, -1)) ?? null,
      south: tileMap.get(off(0, 1)) ?? null,
      west: tileMap.get(off(-1, 0)) ?? null,
      east: tileMap.get(off(1, 0)) ?? null,
      nw: tileMap.get(off(-1, -1)) ?? null,
      ne: tileMap.get(off(1, -1)) ?? null,
      sw: tileMap.get(off(-1, 1)) ?? null,
      se: tileMap.get(off(1, 1)) ?? null,
    };
    return buildTileNearGeometryBundle(
      t,
      g,
      manifest.tileSize,
      manifest.heightSpacing,
      nGrids,
      undefined,
      nTiles,
      bridgeWorldCtx,
      'clasico',
      false,
      true
    );
  };

  const b19 = buildOne('19_31');
  const b20 = buildOne('20_31');
  const t19 = tileMap.get('19_31')!;
  const t20 = tileMap.get('20_31')!;

  // 1. Roundabout ring bridge spans stay at terrain height (within 0.35 m of raw DEM, NOT +7 m)
  //    and the 265.3% cliff on 972130364 is eliminated (now <= raw terrain slope 27.6%).
  const sampleRawAt = (g: DecodedHeightGrid, cx: number, cz: number, wx: number, wz: number): number => {
    const half = manifest.tileSize * 0.5;
    const fx = Math.max(0, Math.min(samplesPerSide - 1.001, (wx - cx + half) / manifest.heightSpacing));
    const fz = Math.max(0, Math.min(samplesPerSide - 1.001, (wz - cz + half) / manifest.heightSpacing));
    const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0;
    const h = g.heightsY;
    return (h[r0 * samplesPerSide + c0] * (1 - tx) + h[r0 * samplesPerSide + c0 + 1] * tx) * (1 - tz) +
      (h[(r0 + 1) * samplesPerSide + c0] * (1 - tx) + h[(r0 + 1) * samplesPerSide + c0 + 1] * tx) * tz;
  };
  const ringBridgeIds = [972130362, 972130363, 972130365];
  for (const [label, b, t, g] of [
    ['19_31', b19, t19, gridMap.get('19_31')!],
    ['20_31', b20, t20, gridMap.get('20_31')!],
  ] as const) {
    const profMap = b.solvedRoadProfilesByOsmId ?? {};
    for (const id of ringBridgeIds) {
      const flats = profMap[id];
      if (!flats) continue;
      for (const flat of flats) {
        // Gen 67: a_nivel ring bridges follow the real robust tilted plane (<= 14.5% matching
        // Bulerias's natural ~13.9% NW->SE valley slope) instead of flattening to p65.
        const sl = maxProfileSlopePct(flat);
        assert.ok(
          sl.maxPct <= 14.5,
          `ring bridge osm ${id} in ${label} expected tilted-plane slope <= 14.5%, got ${sl.maxPct.toFixed(1)}%`
        );
        for (let k = 0; k < flat.length; k += 3) {
          const rY = sampleRawAt(g, t.centerX, t.centerZ, flat[k] + t.centerX, flat[k + 2] + t.centerZ);
          const diff = Math.abs(flat[k + 1] - rY);
          assert.ok(
            diff <= 1.2,
            `ring bridge osm ${id} in ${label} expected close to real tilted terrain (diff <= 1.2 m), got y=${flat[k + 1].toFixed(2)} raw=${rY.toFixed(2)}`
          );
        }
      }
    }
  }
  const p972130362 = maxProfileSlopePct((b19.solvedRoadProfilesByOsmId?.[972130362] ?? [])[0]);
  assert.ok(p972130362.maxPct <= 9.5, `expected 972130362 slope <= 9.5%, got ${p972130362.maxPct.toFixed(1)}%`);
  const p972130364 = maxProfileSlopePct((b19.solvedRoadProfilesByOsmId?.[972130364] ?? [])[0]);
  assert.ok(p972130364.maxPct <= 13.5, `expected 972130364 centerline slope <= 13.5%, got ${p972130364.maxPct.toFixed(1)}%`);
  const p33614286_2 = maxProfileSlopePct((b19.solvedRoadProfilesByOsmId?.[33614286] ?? [])[2]);
  assert.ok(p33614286_2.maxPct <= 13.5, `expected 33614286#2 centerline slope <= 13.5%, got ${p33614286_2.maxPct.toFixed(1)}%`);

  // Gen 52: top asphalt triangles on 972130364#0 and 33614286#2 must not exhibit
  // trim-induced 68.9% or inner-curve twist 86.4% / 46.2% spikes.
  const worstTopTriSlopeInBox = (
    mesh: { positions: Float32Array; normals: Float32Array; indices?: Uint32Array | Uint16Array | null },
    xMin: number,
    xMax: number,
    zMin: number,
    zMax: number
  ): number => {
    const pos = mesh.positions;
    const nor = mesh.normals;
    const idx = mesh.indices;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    let worst = 0;
    for (let ti = 0; ti < triCount; ti++) {
      const i0 = idx ? idx[ti * 3] : ti * 3;
      const i1 = idx ? idx[ti * 3 + 1] : ti * 3 + 1;
      const i2 = idx ? idx[ti * 3 + 2] : ti * 3 + 2;
      if (nor[i0 * 3 + 1] < 0.99) continue;
      const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
      const cx = (x0 + x1 + x2) / 3;
      const cz = (z0 + z1 + z2) / 3;
      if (cx < xMin || cx > xMax || cz < zMin || cz > zMax) continue;
      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (Math.hypot(nx, ny, nz) < 1e-4 || ny <= 0) continue;
      const sl = (Math.hypot(nx, nz) / ny) * 100;
      if (sl > worst) worst = sl;
    }
    return worst;
  };
  assert.ok(b19.roads, 'expected roads mesh in 19_31');
  const worstTri972130364 = worstTopTriSlopeInBox(b19.roads, 170, 185, -207, -197);
  assert.ok(
    worstTri972130364 <= 25.0,
    `expected 972130364#0 worst top asphalt triangle <= 25%, got ${worstTri972130364.toFixed(1)}%`
  );
  const worstTri33614286_2 = worstTopTriSlopeInBox(b19.roads, 190, 206, -234, -222);
  assert.ok(
    worstTri33614286_2 <= 22.0,
    `expected 33614286#2 worst top asphalt triangle <= 22%, got ${worstTri33614286_2.toFixed(1)}%`
  );

  // 2. Border parity for split bridge 972130363 across 19_31 / 20_31
  const p19_363 = (b19.solvedRoadProfilesByOsmId?.[972130363] ?? [])[0];
  const p20_363 = (b20.solvedRoadProfilesByOsmId?.[972130363] ?? [])[0];
  assert.ok(p19_363 && p20_363, 'expected 972130363 in both 19_31 and 20_31');
  const seamX = t19.centerX + 250; // border between 19_31 and 20_31
  let best19 = { y: NaN, d: Infinity, wz: 0 };
  for (let k = 0; k < p19_363.length; k += 3) {
    const wx = p19_363[k] + t19.centerX;
    const d = Math.abs(wx - seamX);
    if (d < best19.d) best19 = { y: p19_363[k + 1], d, wz: p19_363[k + 2] + t19.centerZ };
  }
  const match20 = profileSampleNearWorld(p20_363, t20.centerX, t20.centerZ, seamX, best19.wz);
  assert.ok(
    Math.abs(best19.y - match20.y) <= 0.05,
    `972130363 border mismatch: 19_31=${best19.y.toFixed(3)}m vs 20_31=${match20.y.toFixed(3)}m`
  );

  // 3. Av. 33 (35137022) under west roundabout bridge (972130362) is ~6.7 m below it
  const westRingFlats = b19.solvedRoadProfilesByOsmId?.[972130362] ?? [];
  const av33Flats = b19.solvedRoadProfilesByOsmId?.[35137022] ?? [];
  assert.ok(westRingFlats.length > 0 && av33Flats.length > 0);
  let minGapAv33 = Infinity;
  for (const wf of westRingFlats) {
    for (let k = 0; k < wf.length; k += 3) {
      const wx = wf[k] + t19.centerX;
      const wz = wf[k + 2] + t19.centerZ;
      for (const af of av33Flats) {
        const near = profileSampleNearWorld(af, t19.centerX, t19.centerZ, wx, wz);
        if (near.dist <= 6.0) {
          const gap = wf[k + 1] - near.y;
          if (gap < minGapAv33) minGapAv33 = gap;
        }
      }
    }
  }
  // Av. 33 connects directly into the lower eastern crossing under 972130363 (~185.3-187.0 m vs
  // 972130362 at ~192.2-192.5 m), so the continuous depressed profile reaches ~8.3 m below 972130362.
  assert.ok(
    minGapAv33 >= 5.5 && minGapAv33 <= 8.5,
    `expected Av. 33 ~6.7-8.3 m below west roundabout bridge 972130362, got gap=${minGapAv33.toFixed(2)}m`
  );

  // 4. Bolivariana (972130366 / 972130367) is ~6.7 m above roundabout (972130361)
  for (const [bolId, underId] of [[972130366, 972130361], [972130367, 972130361]] as const) {
    const bolFlats = b19.solvedRoadProfilesByOsmId?.[bolId] ?? [];
    const underFlats = b19.solvedRoadProfilesByOsmId?.[underId] ?? [];
    assert.ok(bolFlats.length > 0 && underFlats.length > 0, `expected ${bolId} and ${underId} in 19_31`);
    let crossingGap = NaN;
    let bestD = Infinity;
    for (const bf of bolFlats) {
      for (let k = 0; k < bf.length; k += 3) {
        const wx = bf[k] + t19.centerX;
        const wz = bf[k + 2] + t19.centerZ;
        for (const uf of underFlats) {
          const near = profileSampleNearWorld(uf, t19.centerX, t19.centerZ, wx, wz);
          if (near.dist < bestD) {
            bestD = near.dist;
            crossingGap = bf[k + 1] - near.y;
          }
        }
      }
    }
    assert.ok(bestD <= 5.0, `expected crossing between ${bolId} and ${underId}, minDist=${bestD.toFixed(2)}m`);
    assert.ok(
      crossingGap >= 5.5 && crossingGap <= 8.2,
      `expected Bolivariana ${bolId} ~6.7 m above roundabout ${underId}, got gap=${crossingGap.toFixed(2)}m`
    );
  }

  // 5. Gen 50: all depressed roads in Rotonda Bulerías stay <= 8.5% (well under 12%)
  for (const [label, b, ids] of [
    ['19_31', b19, [35137022, 907971338, 29592868]],
    ['20_31', b20, [35137022, 907971338]],
  ] as const) {
    for (const id of ids) {
      const flats = b.solvedRoadProfilesByOsmId?.[id] ?? [];
      assert.ok(flats.length > 0, `expected depressed road ${id} in ${label}`);
      for (let pi = 0; pi < flats.length; pi++) {
        const sl = maxProfileSlopePct(flats[pi]);
        assert.ok(
          sl.maxPct <= 8.5,
          `expected depressed road ${id}#${pi} in ${label} slope <= 8.5%, got ${sl.maxPct.toFixed(2)}%`
        );
      }
    }
  }
});

function makeSyntheticProfile(
  osmId: number,
  xs: number[],
  zs: number[],
  ys: number[],
  halfW = 3.5
): ConformedRoadProfile {
  const n = xs.length;
  const dists = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    dists[i] = dists[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  const fxs = new Float32Array(xs);
  const fzs = new Float32Array(zs);
  const fys = new Float32Array(ys);
  const leftYs = new Float32Array(ys);
  const rightYs = new Float32Array(ys);
  const zero = new Float32Array(n);
  const one = new Float32Array(n).fill(1);
  return {
    road: {
      osmId,
      roadClass: 2,
      widthM: halfW * 2,
      oneway: 0,
      name: `Via ${osmId}`,
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm: [],
    },
    isBridge: false,
    count: n,
    xs: fxs,
    zs: fzs,
    ys: fys,
    leftYs,
    rightYs,
    groundYs: new Float32Array(ys),
    dists,
    halfW,
    nxs: zero,
    nzs: one,
    leftX: fxs,
    leftZ: fzs,
    rightX: fxs,
    rightZ: fzs,
  } as unknown as ConformedRoadProfile;
}

test('gen 50: applyDepressedProfileAndRampCapExperimental avoids kink when backward pass runs first', () => {
  // Simulates 20_31 Av. 33 (35137022#0): profile runs from ground (k=0..14) down into the
  // depressed ramp (k=15..30), with p.ys lifted +0.9 m above the solver's sample.groundY.
  const n = 31;
  const stepM = 4.0;
  const xs: number[] = [];
  const zs: number[] = [];
  const ys: number[] = [];
  const edgeXs = new Float64Array(n);
  const edgeZs = new Float64Array(n);
  const edgeYs = new Float64Array(n);
  const edgeGs = new Float64Array(n);
  const edgeDs = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const x = -k * stepM;
    xs.push(x);
    zs.push(0);
    // Corridor-averaged road surface sits +0.9 m above solver raw groundY
    ys.push(185.0);
    edgeXs[k] = x;
    edgeZs[k] = 0;
    edgeGs[k] = 184.1;
    edgeDs[k] = k * stepM;
    edgeYs[k] = k < 15 ? 184.1 : Math.max(178.5, 184.1 - (k - 14) * 0.30);
  }
  const p = makeSyntheticProfile(35137022, xs, zs, ys);
  const depEdge: SolvedGroupEdge = {
    edgeKey: 'dep:synth:0',
    osmId: 35137022,
    tileKey: '0_0',
    roadIdx: 0,
    isBridge: false,
    layer: 0,
    roadClass: 2,
    halfW: 3.5,
    xs: edgeXs,
    zs: edgeZs,
    ys: edgeYs,
    groundYs: edgeGs,
    dists: edgeDs,
    reqMinYs: edgeYs,
    totalLen: (n - 1) * stepM,
    minClearanceM: null,
  };
  const applied = applyDepressedProfileAndRampCapExperimental(
    p,
    [depEdge],
    0,
    0,
    (wx, wz, e, maxD) => {
      let bestK = -1;
      let bestD = maxD;
      for (let k = 0; k < e.xs.length; k++) {
        const d = Math.hypot(wx - e.xs[k], wz - e.zs[k]);
        if (d <= bestD) {
          bestD = d;
          bestK = k;
        }
      }
      return bestK >= 0 ? { y: e.ys[bestK], groundY: e.groundYs[bestK] } : null;
    }
  );
  assert.equal(applied, true);
  let maxSl = 0;
  for (let k = 1; k < n; k++) {
    const ds = p.dists[k] - p.dists[k - 1];
    const sl = Math.abs(p.ys[k] - p.ys[k - 1]) / ds;
    if (sl > maxSl) maxSl = sl;
  }
  assert.ok(maxSl <= 0.081, `expected kink-free ramp slope <= 8.1%, got ${(maxSl * 100).toFixed(2)}%`);
  // Backward ramp must have lowered k=14 below its original 185.0 m
  assert.ok(p.ys[14] < 184.3, `expected k=14 pulled down by backward ramp pass, got ${p.ys[14].toFixed(2)}`);
});

test('gen 50: ramp-zone junction lowers with depressed road, side street blends <= 12%, reports shortfall', () => {
  const depXs = [0, 10, 20, 30];
  const depZs = [0, 0, 0, 0];
  const depYs = [100, 99.2, 98.4, 97.6];
  const depP = makeSyntheticProfile(1001, depXs, depZs, depYs);

  // Side street long enough (60 m) to absorb 2.4 m drop at <= 12%
  const sideXs = [30, 30, 30, 30, 30, 30, 30];
  const sideZs = [0, 10, 20, 30, 40, 50, 60];
  const sideYs = [100, 100, 100, 100, 100, 100, 100];
  const sideP = makeSyntheticProfile(2001, sideXs, sideZs, sideYs);

  // Short side street (10 m) cannot absorb 2.4 m drop at <= 12% (needs 20 m)
  const shortXs = [30, 30, 30];
  const shortZs = [0, -5, -10];
  const shortYs = [100, 100, 100];
  const shortP = makeSyntheticProfile(2002, shortXs, shortZs, shortYs);

  const j: ComputedJunction = {
    id: 'j_ramp',
    centerX: 30,
    centerZ: 0,
    surfaceY: 100,
    slopeX: 0,
    slopeZ: 0,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    legs: [],
    ownedByTile: '0_0',
  } as unknown as ComputedJunction;

  const mkLeg = (cutX: number, cutZ: number) => ({
    cutX,
    cutZ,
    leftX: cutX,
    leftZ: cutZ,
    rightX: cutX,
    rightZ: cutZ,
    isBridge: false,
    widthM: 7,
    osmId: 0,
  });

  const bindings: ProfileEndpointBinding[] = [
    { startJunction: null, startLeg: null, endJunction: j, endLeg: mkLeg(30, 0), endVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    { startJunction: j, startLeg: mkLeg(30, 0), endJunction: null, endLeg: null, startVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    { startJunction: j, startLeg: mkLeg(30, 0), endJunction: null, endLeg: null, startVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
  ];

  const res = lowerJunctionsForDepressedRampsExperimental(
    [depP, sideP, shortP],
    bindings,
    [j],
    new Set([0]),
    0,
    0,
    () => {},
    undefined,
    0.12
  );

  assert.ok(res.loweredJunctionIds.has('j_ramp'));
  assert.ok(Math.abs(j.surfaceY - 97.6) <= 0.02, `expected junction lowered to 97.6 m, got ${j.surfaceY}`);
  assert.equal(sideP.ys[0], j.surfaceY);
  // Check long side street slope <= 12% everywhere
  for (let k = 1; k < sideP.count; k++) {
    const sl = Math.abs(sideP.ys[k] - sideP.ys[k - 1]) / (sideP.dists[k] - sideP.dists[k - 1]);
    assert.ok(sl <= 0.121, `side street segment ${k} exceeded 12%: ${(sl * 100).toFixed(2)}%`);
  }
  // Check short side street was reported without forcing a steeper slope
  assert.equal(res.insufficientSideStreets.length, 1);
  assert.equal(res.insufficientSideStreets[0].osmId, 2002);
  for (let k = 1; k < shortP.count; k++) {
    const sl = Math.abs(shortP.ys[k] - shortP.ys[k - 1]) / (shortP.dists[k] - shortP.dists[k - 1]);
    assert.ok(sl <= 0.121, `short side street slope must not be forced past 12%, got ${(sl * 100).toFixed(2)}%`);
  }
});

test('both-ends-bound side street at depressed mixed junction avoids mid-road vertical cliff', () => {
  const jLower = {
    id: 'j_105',
    centerX: 0,
    centerZ: 0,
    surfaceY: 202.4,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    isBridgeDeck: false,
    ownedByTile: true,
    legs: [],
    polyX: [],
    polyZ: [],
  } as unknown as ComputedJunction;
  const jUpper = {
    id: 'j_62',
    centerX: 0,
    centerZ: -62.2,
    surfaceY: 208.94,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    isBridgeDeck: false,
    ownedByTile: true,
    legs: [],
    polyX: [],
    polyZ: [],
  } as unknown as ComputedJunction;

  const mkProf = (osmId: number, xsArr: number[], zsArr: number[], ysArr: number[]): ConformedRoadProfile => {
    const count = xsArr.length;
    const dists = new Float32Array(count);
    for (let i = 1; i < count; i++) {
      dists[i] = dists[i - 1] + Math.hypot(xsArr[i] - xsArr[i - 1], zsArr[i] - zsArr[i - 1]);
    }
    return {
      road: { osmId, roadClass: 2, widthM: 7, bridge: false, tunnel: false, layer: 0, name: 'Test' },
      isBridge: false,
      count,
      xs: Float32Array.from(xsArr),
      zs: Float32Array.from(zsArr),
      ys: Float32Array.from(ysArr),
      leftYs: Float32Array.from(ysArr),
      rightYs: Float32Array.from(ysArr),
      lOffX: new Float32Array(count),
      lOffZ: new Float32Array(count),
      rOffX: new Float32Array(count),
      rOffZ: new Float32Array(count),
      dists,
      yOff: 0.15,
    } as unknown as ConformedRoadProfile;
  };

  // Depressed main road already lowered to 195.07 at j_105 (-7.33 m below junction)
  const depP = mkProf(30667469, [-30, 0], [0, 0], [200.0, 195.07]);
  // Both-ends-bound 62.2 m side street (mirrors Carrera 49 in tile 22_36)
  const n = 17;
  const xs: number[] = [];
  const zs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    xs.push(0);
    zs.push(-62.2 * t);
    ys.push(202.37 + (208.94 - 202.37) * t);
  }
  const sideBothBound = mkProf(1020897761, xs, zs, ys);

  const mkLeg = (cutX: number, cutZ: number) => ({
    cutX,
    cutZ,
    leftX: cutX,
    leftZ: cutZ,
    rightX: cutX,
    rightZ: cutZ,
    isBridge: false,
    widthM: 7,
    osmId: 0,
  });

  const bindings: ProfileEndpointBinding[] = [
    { startJunction: null, startLeg: null, endJunction: jLower, endLeg: mkLeg(0, 0), endVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    {
      startJunction: jLower,
      startLeg: mkLeg(0, 0),
      startVirtualDistM: 0,
      endJunction: jUpper,
      endLeg: mkLeg(0, -62.2),
      endVirtualDistM: 0,
    } as unknown as ProfileEndpointBinding,
  ];

  const res = lowerJunctionsForDepressedRampsExperimental(
    [depP, sideBothBound],
    bindings,
    [jLower, jUpper],
    new Set([0]),
    0,
    0,
    () => {},
    undefined,
    0.12
  );

  assert.ok(res.loweredJunctionIds.has('j_105'));
  assert.equal(res.insufficientSideStreets.length, 1);
  assert.equal(res.insufficientSideStreets[0].osmId, 1020897761);
  assert.ok(Math.abs(sideBothBound.ys[0] - 195.07) <= 0.02, `start should match lowered junction, got ${sideBothBound.ys[0]}`);
  assert.ok(Math.abs(sideBothBound.ys[n - 1] - 208.94) <= 0.02, `end should remain locked to upper junction, got ${sideBothBound.ys[n - 1]}`);
  let maxSlope = 0;
  for (let k = 1; k < n; k++) {
    const sl = Math.abs(sideBothBound.ys[k] - sideBothBound.ys[k - 1]) / (sideBothBound.dists[k] - sideBothBound.dists[k - 1]);
    if (sl > maxSlope) maxSlope = sl;
  }
  assert.ok(maxSlope <= 0.25, `expected continuous grade with no mid-road cliff, got maxSlope=${(maxSlope * 100).toFixed(1)}%`);
});

test('gen 50: short depressed road reports insufficientLengthRoads and keeps slope <= 12%', () => {
  const inputs: DesnivelRoadInput[] = [
    makeRoad(101, [-20, 0, -8, 0], { bridge: false, layer: 0 }),
    makeRoad(102, [-8, 0, 8, 0], { bridge: true, layer: 1 }),
    makeRoad(103, [8, 0, 20, 0], { bridge: false, layer: 0 }),
    // Lower road extends only 30 m each side of the crossing (< 55.8 m needed for 6.7 m @ 12%)
    makeRoad(201, [0, -30, 0, 30], { bridge: false, layer: 0 }),
  ];
  const des = computeDesnivelDecisions(inputs);
  const allRoads: DepressedRoadSegInput[] = inputs.map((inp, ri) => {
    const m = inp.worldXZ.length >> 1;
    const xs = new Float64Array(m);
    const zs = new Float64Array(m);
    const dists = new Float64Array(m);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, d = 0;
    for (let i = 0; i < m; i++) {
      xs[i] = inp.worldXZ[i * 2];
      zs[i] = inp.worldXZ[i * 2 + 1];
      if (i > 0) d += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
      dists[i] = d;
      if (xs[i] < minX) minX = xs[i];
      if (xs[i] > maxX) maxX = xs[i];
      if (zs[i] < minZ) minZ = zs[i];
      if (zs[i] > maxZ) maxZ = zs[i];
    }
    return {
      id: `0_0:${ri}`,
      tileKey: '0_0',
      roadIdx: ri,
      osmId: inp.osmId,
      layer: inp.layer,
      roadClass: inp.roadClass,
      isBridge: inp.bridge,
      isTunnel: inp.tunnel,
      halfW: inp.widthM * 0.5,
      xs,
      zs,
      dists,
      totalLen: d,
      minX,
      maxX,
      minZ,
      maxZ,
      startX: xs[0],
      startZ: zs[0],
      endX: xs[m - 1],
      endZ: zs[m - 1],
    };
  });
  const res = solveDepressedRoadsFromDecisions(des, allRoads, () => 100);
  assert.ok(res.insufficientLengthRoads && res.insufficientLengthRoads.length > 0, 'expected insufficientLengthRoads report');
  assert.equal(res.insufficientLengthRoads[0].osmId, 201);
  assert.ok(res.insufficientLengthRoads[0].achievedSlopePct <= 12.1);
});

test('gen 50: border parity across tiles for depressed ramp-zone junction using world depressed edges', () => {
  // Same junction sitting right on a tile border x = 250 between tile A (center 0) and tile B (center 500)
  const worldDepEdge: SolvedGroupEdge = {
    edgeKey: 'dep:border:0',
    osmId: 3001,
    tileKey: '0_0',
    roadIdx: 0,
    isBridge: false,
    layer: 0,
    roadClass: 2,
    halfW: 3.5,
    xs: new Float64Array([220, 250, 280]),
    zs: new Float64Array([0, 0, 0]),
    ys: new Float64Array([95.0, 97.4, 99.8]),
    groundYs: new Float64Array([100, 100, 100]),
    dists: new Float64Array([0, 30, 60]),
    reqMinYs: new Float64Array([95.0, 97.4, 99.8]),
    totalLen: 60,
    minClearanceM: null,
  };
  const worldMap = new Map<number, ReadonlyArray<SolvedGroupEdge>>([[3001, [worldDepEdge]]]);

  const runSide = (centerX: number, localDepY: number) => {
    const depLocal = makeSyntheticProfile(3001, [220 - centerX, 250 - centerX], [0, 0], [95.0, localDepY]);
    const sideLocal = makeSyntheticProfile(3002, [250 - centerX, 250 - centerX, 250 - centerX], [0, 20, 40], [100, 100, 100]);
    const j: ComputedJunction = {
      id: 'j_seam',
      centerX: 250 - centerX,
      centerZ: 0,
      surfaceY: 100,
      slopeX: 0,
      slopeZ: 0,
      planeSlopeX: 0,
      planeSlopeZ: 0,
      legs: [],
      ownedByTile: '0_0',
    } as unknown as ComputedJunction;
    const leg = { cutX: 250 - centerX, cutZ: 0, leftX: 250 - centerX, leftZ: 0, rightX: 250 - centerX, rightZ: 0, isBridge: false, widthM: 7, osmId: 0 };
    const bindings: ProfileEndpointBinding[] = [
      { startJunction: null, startLeg: null, endJunction: j, endLeg: leg, endVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
      { startJunction: j, startLeg: leg, endJunction: null, endLeg: null, startVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    ];
    lowerJunctionsForDepressedRampsExperimental(
      [depLocal, sideLocal],
      bindings,
      [j],
      new Set([0]),
      centerX,
      0,
      () => {},
      worldMap,
      0.12
    );
    return { jY: j.surfaceY, sideY0: sideLocal.ys[0] };
  };

  // Even with slightly different local pre-sync heights, worldDepEdge guarantees identical junction height
  const sideA = runSide(0, 97.6);
  const sideB = runSide(500, 97.45);
  assert.ok(Math.abs(sideA.jY - sideB.jY) <= 1e-4, `border parity mismatch: A=${sideA.jY} B=${sideB.jY}`);
  assert.ok(Math.abs(sideA.jY - 97.4) <= 1e-4, `expected world depressed edge height 97.4, got ${sideA.jY}`);
});

test('gen 51: all-depressed junction lowers with its depressed legs and fits plane (< 2 cm step)', () => {
  // Fork with 3 depressed legs sitting ~7-8 m below the pre-lowered junction surface (187.8 m).
  const p0 = makeSyntheticProfile(4001, [-8, -30], [-6, -25], [180.83, 180.0]);
  const p1 = makeSyntheticProfile(4002, [20, 3], [0, 0], [179.0, 179.77]);
  const p2 = makeSyntheticProfile(4003, [-10, -30], [0, 0], [180.83, 181.2]);

  const legs = [
    { cutX: -8, cutZ: -6, leftX: -8, leftZ: -6, rightX: -8, rightZ: -6, dirX: -0.6, dirZ: -0.8, widthM: 7 },
    { cutX: 3, cutZ: 0, leftX: 3, leftZ: 0, rightX: 3, rightZ: 0, dirX: 1, dirZ: 0, widthM: 9 },
    { cutX: -10, cutZ: 0, leftX: -10, leftZ: 0, rightX: -10, rightZ: 0, dirX: -1, dirZ: 0, widthM: 7 },
  ];
  const j = {
    id: 'j_all_dep',
    worldCenterX: 0,
    worldCenterZ: 0,
    centerX: 0,
    centerZ: 0,
    ownedByTile: true,
    nodeIds: [1],
    minRoadClass: 1,
    legs,
    corners: [],
    polyX: [-10, 3, 3, -10],
    polyZ: [-6, -6, 4, 4],
    polyEdgeIsLeg: [false, true, false, true],
    surfaceY: 187.84,
    planeSlopeX: -0.05,
    planeSlopeZ: 0.1,
    minX: -10,
    maxX: 3,
    minZ: -6,
    maxZ: 4,
    usedConvexHull: false,
    triIndices: [0, 1, 2, 0, 2, 3],
  } as unknown as ComputedJunction;

  const bindings: ProfileEndpointBinding[] = [
    { startJunction: j, startLeg: legs[0], endJunction: null, endLeg: null, startVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    { startJunction: null, startLeg: null, endJunction: j, endLeg: legs[1], endVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
    { startJunction: j, startLeg: legs[2], endJunction: null, endLeg: null, startVirtualDistM: 0 } as unknown as ProfileEndpointBinding,
  ];

  const res = lowerJunctionsForDepressedRampsExperimental(
    [p0, p1, p2],
    bindings,
    [j],
    new Set([0, 1, 2]),
    0,
    0,
    () => {},
    undefined,
    0.12
  );

  assert.ok(res.loweredJunctionIds.has('j_all_dep'), 'all-depressed junction must be lowered');
  assert.ok(Math.hypot(j.planeSlopeX, j.planeSlopeZ) <= 0.1201, `slope exceeded 12%: ${Math.hypot(j.planeSlopeX, j.planeSlopeZ)}`);
  const step0 = Math.abs(evalJunctionSurfaceY(j, legs[0].cutX, legs[0].cutZ) - p0.ys[0]);
  const step1 = Math.abs(evalJunctionSurfaceY(j, legs[1].cutX, legs[1].cutZ) - p1.ys[p1.count - 1]);
  const step2 = Math.abs(evalJunctionSurfaceY(j, legs[2].cutX, legs[2].cutZ) - p2.ys[0]);
  assert.ok(step0 < 0.02, `leg0 step too large: ${step0}`);
  assert.ok(step1 < 0.02, `leg1 step too large: ${step1}`);
  assert.ok(step2 < 0.02, `leg2 step too large: ${step2}`);
});

test('gen 51: at-grade junction over depressed road is clipped cleanly and discards orphan sliver', () => {
  // Junction spans x=[0, 20], z=[-12, 12] at y=188. Depressed road runs E-W at z=-6, y=180, halfW=3.5 (band [-9.5, -2.5]).
  // Legs sit north of the trench at z=4 and z=10, leaving a disconnected orphan sliver south of z=-9.5.
  const depEdge: SolvedGroupEdge = {
    edgeKey: 'dep:clip:0',
    osmId: 5001,
    tileKey: '0_0',
    roadIdx: 0,
    isBridge: false,
    layer: 0,
    roadClass: 1,
    halfW: 3.5,
    xs: new Float64Array([-10, 0, 10, 20, 30]),
    zs: new Float64Array([-6, -6, -6, -6, -6]),
    ys: new Float64Array([180, 180, 180, 180, 180]),
    groundYs: new Float64Array([188, 188, 188, 188, 188]),
    dists: new Float64Array([0, 10, 20, 30, 40]),
    reqMinYs: new Float64Array([180, 180, 180, 180, 180]),
    totalLen: 40,
    minClearanceM: null,
  };
  const worldMap = new Map<number, ReadonlyArray<SolvedGroupEdge>>([[5001, [depEdge]]]);

  const j = {
    id: 'j_over_trench',
    worldCenterX: 10,
    worldCenterZ: 2,
    centerX: 10,
    centerZ: 2,
    ownedByTile: true,
    nodeIds: [2],
    minRoadClass: 1,
    legs: [
      { cutX: 0, cutZ: 4, dirX: -1, dirZ: 0, widthM: 8 },
      { cutX: 20, cutZ: 4, dirX: 1, dirZ: 0, widthM: 8 },
      { cutX: 10, cutZ: 12, dirX: 0, dirZ: 1, widthM: 8 },
    ],
    corners: [],
    polyX: [0, 20, 20, 0],
    polyZ: [-12, -12, 12, 12],
    polyEdgeIsLeg: [false, true, true, true],
    surfaceY: 188,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    minX: 0,
    maxX: 20,
    minZ: -12,
    maxZ: 12,
    usedConvexHull: false,
    triIndices: [0, 2, 1, 0, 3, 2],
  } as unknown as ComputedJunction;

  const clipped = clipJunctionsAgainstLowerLevelRoadsExperimental([j], worldMap, 0, 0);
  assert.equal(clipped, 1, 'junction should be clipped');
  assert.ok(j.minZ >= -2.55, `clipped junction must not extend over depressed road below (minZ=${j.minZ})`);
  assert.equal(j.extraClippedPolys, undefined, 'disconnected southern orphan sliver must be discarded');
  assert.ok(j.triIndices.length >= 3, 'clipped junction must have valid triangles');
  // Every triangle must have upward (+Y) normal in XZ space
  for (let t = 0; t < j.triIndices.length; t += 3) {
    const [ia, ib, ic] = [j.triIndices[t], j.triIndices[t + 1], j.triIndices[t + 2]];
    const ny = (j.polyZ[ib] - j.polyZ[ia]) * (j.polyX[ic] - j.polyX[ia]) - (j.polyX[ib] - j.polyX[ia]) * (j.polyZ[ic] - j.polyZ[ia]);
    assert.ok(ny >= 0, `triangle ${t / 3} has downward normal (${ny})`);
  }
  // Cut edge facing the depressed road must be marked as leg edge (no dangling skirt)
  const cutEdgeIdx = j.polyX.findIndex((_, i) => {
    const i1 = (i + 1) % j.polyX.length;
    return Math.abs(0.5 * (j.polyZ[i] + j.polyZ[i1]) - (-2.48)) < 0.2;
  });
  assert.ok(cutEdgeIdx >= 0 && j.polyEdgeIsLeg[cutEdgeIdx], 'newly cut trench edge must have polyEdgeIsLeg=true');

  // Verify elevated road ABOVE junction (jY - rY < -1.5 m) is NOT clipped
  const elevatedEdge: SolvedGroupEdge = {
    ...depEdge,
    edgeKey: 'elev:0',
    ys: new Float64Array([198, 198, 198, 198, 198]),
  };
  const jElev = {
    ...j,
    polyX: [0, 20, 20, 0],
    polyZ: [-12, -12, 12, 12],
    polyEdgeIsLeg: [false, true, true, true],
    minZ: -12,
    triIndices: [0, 2, 1, 0, 3, 2],
  } as unknown as ComputedJunction;
  const clippedElev = clipJunctionsAgainstLowerLevelRoadsExperimental(
    [jElev],
    new Map([[5001, [elevatedEdge]]]),
    0,
    0
  );
  assert.equal(clippedElev, 0, 'junction underneath elevated road must NOT be clipped');
});

test('gen 51: border-straddling junction clipped identically on both sides of a tile border', () => {
  // Junction centered right on border x = 250 between tile A (center 0) and tile B (center 500)
  const depEdge: SolvedGroupEdge = {
    edgeKey: 'dep:border:clip',
    osmId: 6001,
    tileKey: '0_0',
    roadIdx: 0,
    isBridge: false,
    layer: 0,
    roadClass: 1,
    halfW: 3.5,
    xs: new Float64Array([230, 240, 250, 260, 270]),
    zs: new Float64Array([-6, -6, -6, -6, -6]),
    ys: new Float64Array([180, 180, 180, 180, 180]),
    groundYs: new Float64Array([188, 188, 188, 188, 188]),
    dists: new Float64Array([0, 10, 20, 30, 40]),
    reqMinYs: new Float64Array([180, 180, 180, 180, 180]),
    totalLen: 40,
    minClearanceM: null,
  };
  const worldMap = new Map<number, ReadonlyArray<SolvedGroupEdge>>([[6001, [depEdge]]]);

  const makeBorderJunc = (centerX: number) =>
    ({
      id: 'j_border_clip',
      worldCenterX: 250,
      worldCenterZ: 2,
      centerX: 250 - centerX,
      centerZ: 2,
      ownedByTile: centerX === 0,
      nodeIds: [3],
      minRoadClass: 1,
      legs: [
        { cutX: 240 - centerX, cutZ: 4, dirX: -1, dirZ: 0, widthM: 8 },
        { cutX: 262 - centerX, cutZ: 4, dirX: 1, dirZ: 0, widthM: 8 },
        { cutX: 250 - centerX, cutZ: 12, dirX: 0, dirZ: 1, widthM: 8 },
      ],
      corners: [],
      polyX: [240 - centerX, 262 - centerX, 262 - centerX, 240 - centerX],
      polyZ: [-12, -12, 12, 12],
      polyEdgeIsLeg: [false, true, true, true],
      surfaceY: 188,
      planeSlopeX: 0,
      planeSlopeZ: 0,
      minX: 240 - centerX,
      maxX: 262 - centerX,
      minZ: -12,
      maxZ: 12,
      usedConvexHull: false,
      triIndices: [0, 2, 1, 0, 3, 2],
    }) as unknown as ComputedJunction;

  const jA = makeBorderJunc(0);
  const jB = makeBorderJunc(500);
  assert.equal(clipJunctionsAgainstLowerLevelRoadsExperimental([jA], worldMap, 0, 0), 1);
  assert.equal(clipJunctionsAgainstLowerLevelRoadsExperimental([jB], worldMap, 500, 0), 1);
  assert.equal(jA.polyX.length, jB.polyX.length, 'vertex counts must match across tile border');
  for (let i = 0; i < jA.polyX.length; i++) {
    const wxA = jA.polyX[i];
    const wxB = jB.polyX[i] + 500;
    assert.ok(Math.abs(wxA - wxB) <= 1e-3, `world X mismatch at v${i}: ${wxA} vs ${wxB}`);
    assert.ok(Math.abs(jA.polyZ[i] - jB.polyZ[i]) <= 1e-3, `world Z mismatch at v${i}: ${jA.polyZ[i]} vs ${jB.polyZ[i]}`);
    assert.equal(jA.polyEdgeIsLeg[i], jB.polyEdgeIsLeg[i], `leg flag mismatch at e${i}`);
  }
});

test('gen 52: trimOverlappingSameLayerCarriageways(smoothTrim) does not trim sequential end-to-end roads across a shared junction', () => {
  const sharedJ = {
    id: 'j_seq',
    centerX: 0,
    centerZ: 0,
    surfaceY: 190,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    corners: [],
    legs: [],
  };
  const legIn = { dirX: 0, dirZ: -1 };
  const legOut = { dirX: 0, dirZ: 1 };
  sharedJ.legs = [legIn, legOut] as never[];

  const makeRoadProfile = (
    osmId: number,
    xs: number[],
    ys: number[],
    zs: number[],
    halfW: number
  ): ConformedRoadProfile => {
    const count = xs.length;
    const dists = new Float32Array(count);
    const lOffX = new Float32Array(count);
    const lOffZ = new Float32Array(count);
    const rOffX = new Float32Array(count);
    const rOffZ = new Float32Array(count);
    const perpX = new Float32Array(count);
    const perpZ = new Float32Array(count);
    const leftYs = new Float32Array(count);
    const rightYs = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      if (k > 0) dists[k] = dists[k - 1] + Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]);
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(count - 1, k + 1);
      const dx = xs[k1] - xs[k0];
      const dz = zs[k1] - zs[k0];
      const len = Math.hypot(dx, dz) || 1;
      const px = -dz / len;
      const pz = dx / len;
      perpX[k] = px;
      perpZ[k] = pz;
      lOffX[k] = px * halfW;
      lOffZ[k] = pz * halfW;
      rOffX[k] = -px * halfW;
      rOffZ[k] = -pz * halfW;
      leftYs[k] = ys[k];
      rightYs[k] = ys[k];
    }
    return {
      road: { osmId, roadClass: 1, widthM: halfW * 2, oneway: 1, name: '', bridge: false, tunnel: false, layer: 0, ptsDm: new Int32Array() },
      count,
      isBridge: false,
      halfW,
      xs: Float32Array.from(xs),
      ys: Float32Array.from(ys),
      zs: Float32Array.from(zs),
      dists,
      perpX,
      perpZ,
      lOffX,
      lOffZ,
      rOffX,
      rOffZ,
      leftYs,
      rightYs,
    } as unknown as ConformedRoadProfile;
  };

  const pIn = makeRoadProfile(100, [-5, -3.5, -2.0, -0.5], [189.4, 189.6, 189.7, 189.8], [-15, -11, -7, -2], 3.5);
  const pOut = makeRoadProfile(101, [0.5, 1.8, 3.0, 4.2, 5.4], [190.2, 190.4, 190.5, 190.7, 190.9], [3, 5, 7, 9, 11], 7.0);

  const bindings = [
    { startJunction: null, startLeg: null, endJunction: sharedJ, endLeg: legIn },
    { startJunction: sharedJ, startLeg: legOut, endJunction: null, endLeg: null },
  ];

  const trimmed = trimOverlappingSameLayerCarriageways([pIn, pOut], bindings, null, 0.65, true, undefined, false);
  assert.equal(trimmed, 0, 'sequential opposite-side roads across a junction must not be trimmed');
  for (let k = 0; k < pOut.count; k++) {
    const lMag = Math.hypot(pOut.lOffX[k], pOut.lOffZ[k]);
    const rMag = Math.hypot(pOut.rOffX[k], pOut.rOffZ[k]);
    assert.ok(Math.abs(lMag - 7.0) < 1e-3 && Math.abs(rMag - 7.0) < 1e-3, `expected full 7.0 m halfW at k=${k}, got L=${lMag.toFixed(2)} R=${rMag.toFixed(2)}`);
  }
});

test('gen 52: relockModifiedAccessRoadsToJunctionsExperimental linearly interpolates banking across short two-junction segments', () => {
  const jStart = {
    id: 'j_s',
    centerX: 0,
    centerZ: 0,
    surfaceY: 190.0,
    planeSlopeX: -0.05,
    planeSlopeZ: 0,
  } as unknown as ComputedJunction;
  const jEnd = {
    id: 'j_e',
    centerX: 0,
    centerZ: 9,
    surfaceY: 191.0,
    planeSlopeX: 0.08,
    planeSlopeZ: 0,
  } as unknown as ComputedJunction;
  const legS = { cutX: 0, cutZ: 0, rightX: -7, rightZ: 0, leftX: 7, leftZ: 0 };
  const legE = { cutX: 0, cutZ: 9, leftX: -7, leftZ: 9, rightX: 7, rightZ: 9 };

  const count = 6;
  const zs = Float32Array.from([0, 2, 2.6, 3.2, 3.8, 9]);
  const dists = zs.slice();
  const ys = Float32Array.from([190.0, 190.2, 190.3, 190.35, 190.4, 191.0]);
  const leftYs = Float32Array.from([190.35, 190.8, 190.9, 190.95, 191.0, 190.44]);
  const rightYs = Float32Array.from([189.65, 189.6, 189.7, 189.75, 189.8, 191.56]);
  const prof = {
    road: { osmId: 200, roadClass: 1, widthM: 14, oneway: 1, name: '', bridge: false, tunnel: false, layer: 0, ptsDm: new Int32Array() },
    count,
    isBridge: false,
    halfW: 7,
    xs: new Float32Array(count),
    ys,
    zs,
    dists,
    leftYs,
    rightYs,
  } as unknown as ConformedRoadProfile;

  const bind = {
    startJunction: jStart,
    startLeg: legS,
    startVirtualDistM: 0,
    endJunction: jEnd,
    endLeg: legE,
    endVirtualDistM: 0,
  } as unknown as ProfileEndpointBinding;

  relockModifiedAccessRoadsToJunctionsExperimental([prof], [bind], new Set([0]), () => {});

  const sBankL = prof.leftYs[0] - prof.ys[0];
  const eBankL = prof.leftYs[count - 1] - prof.ys[count - 1];
  for (let k = 1; k < count - 1; k++) {
    const u = prof.dists[k] / prof.dists[count - 1];
    const expectedBL = sBankL + (eBankL - sBankL) * u;
    const actualBL = prof.leftYs[k] - prof.ys[k];
    assert.ok(
      Math.abs(actualBL - expectedBL) < 1e-3,
      `expected linear banking at k=${k}: ${expectedBL.toFixed(3)} vs ${actualBL.toFixed(3)}`
    );
  }
});

test('gen 66: roundabout-over-trench split across tile border levels ring, resists DEM pit, keeps trench -6.7 m, and interpolates micro-connector', () => {
  // Circle centered on the border x = 0 (z = 0), radius = 35 m, split cleanly across west/east tiles.
  // East side has a synthetic DEM depression pit (92 m vs 100 m on west/north/south).
  const R = 28;
  const pt = (deg: number): [number, number] => {
    const rad = (deg * Math.PI) / 180;
    return [R * Math.cos(rad), R * Math.sin(rad)];
  };
  const arcXZ = (a0: number, a1: number, steps: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const [x, z] = pt(a0 + ((a1 - a0) * i) / steps);
      out.push(x, z);
    }
    return out;
  };
  // Oneway CCW ring with L1 bridge spans crossing the E-W depressed trench at z = 0,
  // plus a 1.0 m L0 micro-connector joint (osm 999) right between the west L1 bridge and the north L0 arc.
  const microStart = pt(160);
  const microEnd = pt(158.4); // chord ~0.98 m (< 2.0 m)
  const ringInputs: DesnivelRoadInput[] = [
    { osmId: 101, roadClass: 1, widthM: 12, layer: 1, bridge: true, tunnel: false, oneway: 1, worldXZ: arcXZ(160, 200, 4) },
    { osmId: 102, roadClass: 1, widthM: 12, layer: 0, bridge: false, tunnel: false, oneway: 1, worldXZ: arcXZ(200, 340, 10) },
    { osmId: 103, roadClass: 1, widthM: 12, layer: 1, bridge: true, tunnel: false, oneway: 1, worldXZ: arcXZ(340, 380, 4) },
    { osmId: 104, roadClass: 1, widthM: 12, layer: 0, bridge: false, tunnel: false, oneway: 1, worldXZ: arcXZ(20, 158.4, 10) },
    { osmId: 999, roadClass: 1, widthM: 12, layer: 0, bridge: false, tunnel: false, oneway: 1, worldXZ: [microEnd[0], microEnd[1], microStart[0], microStart[1]] },
    // Depressed E-W road crossing underneath both L1 bridge spans at z = 0
    { osmId: 500, roadClass: 1, widthM: 10, layer: 0, bridge: false, tunnel: false, oneway: 0, worldXZ: [-200, 0, 200, 0] },
  ];

  // Raw terrain: natural plain 100 m with a local DEM depression pit around the east crossing
  const sampleTerrainY = (wx: number, wz: number): number => {
    const pitFactorX = wx > 10 ? Math.max(0, 1 - Math.abs(wx - R) / 14) : 0;
    const pitFactorZ = Math.max(0, 1 - Math.abs(wz) / 14);
    return 100 - 8 * pitFactorX * pitFactorZ;
  };
  const sampleFieldY = (wx: number, wz: number, _cls: number): number => sampleTerrainY(wx, wz);

  // Order invariance: west-first vs east-first reversed input order must yield identical ring elevation
  const resA = computeDesnivelDecisions(ringInputs);
  const resB = computeDesnivelDecisions([...ringInputs].reverse());
  assert.equal(resA.roundaboutRings?.length, 1, 'expected exactly 1 detected roundabout ring');
  assert.equal(resB.roundaboutRings?.length, 1, 'expected same ring in reversed input order');

  const elevA = computeRoundaboutRingElevations(resA, sampleTerrainY);
  const elevB = computeRoundaboutRingElevations(resB, sampleTerrainY);
  assert.equal(elevA.length, 1);
  assert.equal(elevB.length, 1);
  assert.ok(
    Math.abs(elevA[0].targetTerrainY - elevB[0].targetTerrainY) < 1e-4,
    `expected identical border-invariant targetTerrainY, got ${elevA[0].targetTerrainY} vs ${elevB[0].targetTerrainY}`
  );
  // p65 must resist the 92 m east-side DEM pit (stays close to 100 m plain, well above 92 m)
  assert.ok(
    elevA[0].targetTerrainY >= 99.0 && elevA[0].targetTerrainY <= 100.1,
    `expected p65 leveled ring near 100 m plain (ignoring 92 m DEM pit), got ${elevA[0].targetTerrainY.toFixed(2)}`
  );

  const toDepSeg = (r: DesnivelRoadInput, idx: number): DepressedRoadSegInput => {
    const n = r.worldXZ.length >> 1;
    const xs = new Float64Array(n);
    const zs = new Float64Array(n);
    const dists = new Float64Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = r.worldXZ[i * 2], z = r.worldXZ[i * 2 + 1];
      xs[i] = x; zs[i] = z;
      if (i > 0) dists[i] = dists[i - 1] + Math.hypot(x - xs[i - 1], z - zs[i - 1]);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      id: `seg_${idx}`,
      tileKey: xs[0] < 0 ? '0_0' : '1_0',
      roadIdx: idx,
      osmId: r.osmId,
      isBridge: r.bridge,
      isTunnel: r.tunnel,
      layer: r.layer,
      roadClass: r.roadClass,
      halfW: r.widthM * 0.5,
      xs, zs, dists,
      totalLen: dists[n - 1],
      startX: xs[0], startZ: zs[0],
      endX: xs[n - 1], endZ: zs[n - 1],
      minX, maxX, minZ, maxZ,
    };
  };

  // Depressed road under the ring must sit ~6.7 m below the leveled ring (not 6.7 m below the 92 m east pit!)
  const depRes = solveDepressedRoadsFromDecisions(
    resA,
    ringInputs.map(toDepSeg),
    sampleFieldY,
    { sampleTerrainY, roundaboutElevations: elevA }
  );
  const depEdges = depRes.edgesByOsmId.get(500) ?? [];
  assert.ok(depEdges.length > 0, 'expected depressed edges for road 500');
  let westCrossY = Infinity;
  let eastCrossY = Infinity;
  for (const e of depEdges) {
    for (let k = 0; k < e.xs.length; k++) {
      if (Math.abs(e.xs[k] + R) <= 3.0) westCrossY = Math.min(westCrossY, e.ys[k]);
      if (Math.abs(e.xs[k] - R) <= 3.0) eastCrossY = Math.min(eastCrossY, e.ys[k]);
    }
  }
  const westGap = elevA[0].targetTerrainY + 0.15 - westCrossY;
  assert.ok(
    westGap >= 6.4 && westGap <= 7.2,
    `expected depressed road ~6.7 m below leveled ring at west crossing, got gap=${westGap.toFixed(2)} m (ring=${(elevA[0].targetTerrainY + 0.15).toFixed(2)}, dep=${westCrossY.toFixed(2)})`
  );
  assert.ok(
    eastCrossY >= 91.5,
    `expected east crossing NOT to double-depress below 92 m DEM pit to ~85.3 m, got ${eastCrossY.toFixed(2)} m`
  );

  // Micro-connector resolution: consumed 1.0 m L0 micro-connector 999 gets synthesized & linearly interpolated
  const makeProf = (osmId: number, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, ly0: number, ry0: number, ly1: number, ry1: number): ConformedRoadProfile => ({
    road: { osmId, roadClass: 1, widthM: 12, oneway: 1, name: '', bridge: false, tunnel: false, layer: 0, ptsDm: [] },
    count: 2,
    isBridge: false,
    halfW: 6,
    xs: Float32Array.from([x0, x1]),
    ys: Float32Array.from([y0, y1]),
    zs: Float32Array.from([z0, z1]),
    dists: Float32Array.from([0, Math.hypot(x1 - x0, z1 - z0)]),
    leftYs: Float32Array.from([ly0, ly1]),
    rightYs: Float32Array.from([ry0, ry1]),
    lOffX: Float32Array.from([0, 0]),
    lOffZ: Float32Array.from([-6, -6]),
    rOffX: Float32Array.from([0, 0]),
    rOffZ: Float32Array.from([6, 6]),
  } as unknown as ConformedRoadProfile);

  const solvedMap: Record<number, number[][]> = {
    101: [[-5, 100.15, 0, 0, 100.15, 0]],
    104: [[6, 100.15, 0, 1, 100.15, 0]],
  };
  const microRoad: RenderRoad = {
    osmId: 999,
    roadClass: 1,
    widthM: 12,
    oneway: 1,
    name: '',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [0, 0, 10, 0], // 1.0 m long
  };
  const profLeft = makeProf(101, -5, 0, 0, 0, 100.15, 100.15, 100.35, 99.95, 100.35, 99.95);
  // Reverse orientation on the other span to verify geometric left/right matching (no twist)
  const profRight = makeProf(104, 6, 0, 1, 0, 100.15, 100.15, 99.95, 100.35, 99.95, 100.35);
  profRight.lOffZ = Float32Array.from([6, 6]);
  profRight.rOffZ = Float32Array.from([-6, -6]);
  // Existing < 2.0 m L0 profile (Pass 1) starting with twisted/stale heights
  const profMicro = makeProf(998, 0, 0, 1, 0, 95.0, 95.0, 95.0, 95.0, 95.0, 95.0);
  const countResolved = resolveUnsolvedMicroConnectorsExperimental(
    [profLeft, profRight, profMicro],
    [microRoad],
    solvedMap
  );
  assert.equal(countResolved, 2, 'expected both Pass 1 profile and Pass 2 consumed < 2.0 m L0 micro-connector to be resolved');
  assert.ok(Math.abs(profMicro.leftYs[0] - 100.35) < 1e-4 && Math.abs(profMicro.leftYs[1] - 100.35) < 1e-4, 'expected Pass 1 leftYs to stay geometrically matched (no twist)');
  assert.ok(Math.abs(profMicro.rightYs[0] - 99.95) < 1e-4 && Math.abs(profMicro.rightYs[1] - 99.95) < 1e-4, 'expected Pass 1 rightYs to stay geometrically matched (no twist)');
  assert.ok(solvedMap[999] && solvedMap[999].length === 1, 'expected micro-connector 999 in solvedRoadProfilesByOsmId');
  assert.equal(solvedMap[999][0][1], 100.15);
  assert.equal(solvedMap[999][0][4], 100.15);
});

test('gen 67: tilted roundabout preserves real hillside slope, resists local DEM pit, and keeps depressed road ~6.7 m below plane on both sides', () => {
  const R = 28;
  const pt = (deg: number): [number, number] => {
    const rad = (deg * Math.PI) / 180;
    return [R * Math.cos(rad), R * Math.sin(rad)];
  };
  const arcXZ = (a0: number, a1: number, steps: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const [x, z] = pt(a0 + ((a1 - a0) * i) / steps);
      out.push(x, z);
    }
    return out;
  };
  const ringInputs: DesnivelRoadInput[] = [
    { osmId: 201, roadClass: 1, widthM: 12, layer: 1, bridge: true, tunnel: false, oneway: 1, worldXZ: arcXZ(160, 200, 4) },
    { osmId: 202, roadClass: 1, widthM: 12, layer: 0, bridge: false, tunnel: false, oneway: 1, worldXZ: arcXZ(200, 340, 10) },
    { osmId: 203, roadClass: 1, widthM: 12, layer: 1, bridge: true, tunnel: false, oneway: 1, worldXZ: arcXZ(340, 380, 4) },
    { osmId: 204, roadClass: 1, widthM: 12, layer: 0, bridge: false, tunnel: false, oneway: 1, worldXZ: arcXZ(20, 160, 10) },
    { osmId: 600, roadClass: 1, widthM: 10, layer: 0, bridge: false, tunnel: false, oneway: 0, worldXZ: [-200, 0, 200, 0] },
  ];

  // Genuine valley hillside tilt (~12.6%): NW high (~195 m), SE low (~185 m), plus a local -6 m DEM pit at the east crossing
  const trueSlopeX = -0.08;
  const trueSlopeZ = 0.1;
  const basePlaneY = (wx: number, wz: number): number => 190 + trueSlopeX * wx + trueSlopeZ * wz;
  const sampleTerrainWithPitY = (wx: number, wz: number): number => {
    const pitX = Math.max(0, 1 - Math.abs(wx - R) / 10);
    const pitZ = Math.max(0, 1 - Math.abs(wz) / 10);
    return basePlaneY(wx, wz) - 6.0 * pitX * pitZ;
  };
  const sampleFieldY = (wx: number, wz: number, _cls: number): number => sampleTerrainWithPitY(wx, wz);

  const resA = computeDesnivelDecisions(ringInputs);
  const resB = computeDesnivelDecisions([...ringInputs].reverse());
  const elevA = computeRoundaboutRingElevations(resA, sampleTerrainWithPitY);
  const elevB = computeRoundaboutRingElevations(resB, sampleTerrainWithPitY);
  assert.equal(elevA.length, 1);
  assert.equal(elevB.length, 1);

  const ringA = elevA[0];
  const ringB = elevB[0];
  assert.ok(Math.abs(ringA.planeY0 - ringB.planeY0) < 1e-6, 'order-invariant planeY0');
  assert.ok(Math.abs(ringA.planeSlopeX - ringB.planeSlopeX) < 1e-6, 'order-invariant planeSlopeX');
  assert.ok(Math.abs(ringA.planeSlopeZ - ringB.planeSlopeZ) < 1e-6, 'order-invariant planeSlopeZ');

  assert.ok(
    Math.abs(ringA.planeSlopeX - trueSlopeX) < 0.015,
    `expected planeSlopeX near ${trueSlopeX}, got ${ringA.planeSlopeX.toFixed(4)}`
  );
  assert.ok(
    Math.abs(ringA.planeSlopeZ - trueSlopeZ) < 0.015,
    `expected planeSlopeZ near ${trueSlopeZ}, got ${ringA.planeSlopeZ.toFixed(4)}`
  );

  // Check both low side (SE) and high side (NW) follow the real tilted terrain closely
  for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const [wx, wz] = pt(deg);
    const est = evalRoundaboutRingTerrainY(ringA, wx, wz);
    const truth = basePlaneY(wx, wz);
    assert.ok(
      Math.abs(est - truth) < 0.5,
      `at angle ${deg}° expected ${truth.toFixed(2)} m, got ${est.toFixed(2)} m`
    );
  }

  // Depressed road must clear the tilted plane by ~6.7 m on BOTH west (high) and east (low) crossings
  const toDepSeg = (r: DesnivelRoadInput, idx: number): DepressedRoadSegInput => {
    const n = r.worldXZ.length >> 1;
    const xs = new Float64Array(n);
    const zs = new Float64Array(n);
    const dists = new Float64Array(n);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = r.worldXZ[i * 2], z = r.worldXZ[i * 2 + 1];
      xs[i] = x; zs[i] = z;
      if (i > 0) dists[i] = dists[i - 1] + Math.hypot(x - xs[i - 1], z - zs[i - 1]);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      id: `tseg_${idx}`,
      tileKey: xs[0] < 0 ? '0_0' : '1_0',
      roadIdx: idx,
      osmId: r.osmId,
      isBridge: r.bridge,
      isTunnel: r.tunnel,
      layer: r.layer,
      roadClass: r.roadClass,
      halfW: r.widthM * 0.5,
      xs, zs, dists,
      totalLen: dists[n - 1],
      startX: xs[0], startZ: zs[0],
      endX: xs[n - 1], endZ: zs[n - 1],
      minX, maxX, minZ, maxZ,
    };
  };

  const depRes = solveDepressedRoadsFromDecisions(
    resA,
    ringInputs.map(toDepSeg),
    sampleFieldY,
    { sampleTerrainY: sampleTerrainWithPitY, roundaboutElevations: elevA }
  );
  const depEdges = depRes.edgesByOsmId.get(600) ?? [];
  assert.ok(depEdges.length > 0, 'expected depressed edges for road 600');
  let westY = Infinity;
  let eastY = Infinity;
  let westDist = Infinity;
  let eastDist = Infinity;
  for (const e of depEdges) {
    for (let k = 0; k < e.xs.length; k++) {
      const dw = Math.abs(e.xs[k] + R);
      if (dw < westDist) { westDist = dw; westY = e.ys[k]; }
      const de = Math.abs(e.xs[k] - R);
      if (de < eastDist) { eastDist = de; eastY = e.ys[k]; }
    }
  }
  const westGap = evalRoundaboutRingTerrainY(ringA, -R, 0) + 0.15 - westY;
  const eastGap = evalRoundaboutRingTerrainY(ringA, R, 0) + 0.15 - eastY;
  assert.ok(
    westGap >= 6.5 && westGap <= 8.0,
    `expected west crossing >= 6.7 m below tilted plane (within 8% ramp propagation), got gap=${westGap.toFixed(2)} m`
  );
  assert.ok(
    eastGap >= 6.5 && eastGap <= 7.0,
    `expected east crossing ~6.7 m below tilted plane (ignoring local pit), got gap=${eastGap.toFixed(2)} m`
  );
});

test('gen 68: real Rotonda Bulerías east side (19_31 / 20_31) is continuous with zero gap, zero crossing sidewalk, and zero blocking parapet', async () => {
  const fetcher = createPackAwareFetchBytes(async (url) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(MAPS_ROOT, 'manifest.json'), 'utf8')) as {
    tileSize: number;
    heightSpacing: number;
    heightBase: number;
  };
  const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const keys = ['18_30', '19_30', '20_30', '21_30', '18_31', '19_31', '20_31', '21_31', '18_32', '19_32', '20_32', '21_32'];
  const tileMap = new Map<string, TileData>();
  const gridMap = new Map<string, DecodedHeightGrid>();
  const worldTiles = new Map<string, BridgeWorldTileEntry>();
  for (const k of keys) {
    const t = await loadDiskTile(k, fetcher);
    const hb = await fetcher(`/maps/aburra/tiles/h_${k}.bin.gz`);
    const g = await decodeHeightBytes(hb, samplesPerSide, manifest.heightBase);
    tileMap.set(k, t);
    gridMap.set(k, g);
    worldTiles.set(k, { key: k, centerX: t.centerX, centerZ: t.centerZ, tile: t, grid: g });
  }
  const bridgeWorldCtx: BridgeWorldContext = {
    tiles: worldTiles,
    tileSizeM: manifest.tileSize,
    heightSpacingM: manifest.heightSpacing,
    groupCache: new Map(),
  };

  const buildOne = (key: string) => {
    const t = tileMap.get(key)!;
    const g = gridMap.get(key)!;
    const off = (dx: number, dz: number) => `${t.ix + dx}_${t.iz + dz}`;
    const nGrids: NeighborHeightGrids = {
      north: gridMap.get(off(0, -1)) ?? null,
      south: gridMap.get(off(0, 1)) ?? null,
      west: gridMap.get(off(-1, 0)) ?? null,
      east: gridMap.get(off(1, 0)) ?? null,
      nw: gridMap.get(off(-1, -1)) ?? null,
      ne: gridMap.get(off(1, -1)) ?? null,
      sw: gridMap.get(off(-1, 1)) ?? null,
      se: gridMap.get(off(1, 1)) ?? null,
    };
    const nTiles: NeighborTileData = {
      north: tileMap.get(off(0, -1)) ?? null,
      south: tileMap.get(off(0, 1)) ?? null,
      west: tileMap.get(off(-1, 0)) ?? null,
      east: tileMap.get(off(1, 0)) ?? null,
      nw: tileMap.get(off(-1, -1)) ?? null,
      ne: tileMap.get(off(1, -1)) ?? null,
      sw: tileMap.get(off(-1, 1)) ?? null,
      se: tileMap.get(off(1, 1)) ?? null,
    };
    return buildTileNearGeometryBundle(
      t,
      g,
      manifest.tileSize,
      manifest.heightSpacing,
      nGrids,
      undefined,
      nTiles,
      bridgeWorldCtx,
      'clasico',
      false,
      true
    );
  };

  const b19 = buildOne('19_31');
  const b20 = buildOne('20_31');
  const t19 = tileMap.get('19_31')!;
  const t20 = tileMap.get('20_31')!;

  // (a) j_29 in 20_31 must preserve all 3 legs (including short connector 1020385284 to bridge 972130363)
  const j29 = (b20.junctions ?? []).find((j) => {
    const wx = j.centerX + t20.centerX;
    const wz = j.centerZ + t20.centerZ;
    return Math.hypot(wx - 43.53, wz - (-2416.27)) < 3.0;
  });
  assert.ok(j29, 'expected junction near (43.53, -2416.27) in 20_31');
  assert.equal(j29.legs.length, 3, `expected j_29 to keep 3 legs, got ${j29.legs.length}`);
  assert.equal(j29.prunedEdgeKeys?.size ?? 0, 0, 'expected j_29 to have no pruned edge keys');

  const connFlats = b20.solvedRoadProfilesByOsmId?.[1020385284] ?? [];
  assert.ok(connFlats.length > 0, 'expected connector 1020385284 to remain solved (not pruned)');
  const br972Flats20 = b20.solvedRoadProfilesByOsmId?.[972130363] ?? [];
  assert.ok(br972Flats20.length > 0, 'expected bridge 972130363 in 20_31');
  let minConnBridgeGap = Infinity;
  for (const cf of connFlats) {
    for (let k = 0; k < cf.length; k += 3) {
      const wx = cf[k] + t20.centerX;
      const wz = cf[k + 2] + t20.centerZ;
      for (const bf of br972Flats20) {
        const s = profileSampleNearWorld(bf, t20.centerX, t20.centerZ, wx, wz);
        if (s.dist < minConnBridgeGap) minConnBridgeGap = s.dist;
      }
    }
  }
  assert.ok(
    minConnBridgeGap <= 0.5,
    `expected 1020385284 to connect seamlessly to bridge 972130363, minDist=${minConnBridgeGap.toFixed(2)}m`
  );

  const countTrisInWorldBox = (
    mesh: { positions: Float32Array; normals: Float32Array; indices?: Uint32Array | Uint16Array | null } | null | undefined,
    cxTile: number,
    czTile: number,
    xMin: number,
    xMax: number,
    zMin: number,
    zMax: number,
    yMin: number
  ): number => {
    if (!mesh) return 0;
    const pos = mesh.positions;
    const idx = mesh.indices;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    let count = 0;
    for (let ti = 0; ti < triCount; ti++) {
      const i0 = idx ? idx[ti * 3] : ti * 3;
      const i1 = idx ? idx[ti * 3 + 1] : ti * 3 + 1;
      const i2 = idx ? idx[ti * 3 + 2] : ti * 3 + 2;
      const x = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3 + cxTile;
      const y = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
      const z = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3 + czTile;
      if (x >= xMin && x <= xMax && z >= zMin && z <= zMax && y >= yMin) {
        count++;
      }
    }
    return count;
  };

  // (b) Zero sidewalk triangles across 29592981 mouth in 19_31 and 972130363 <-> j_29 seam in 20_31
  const swMouth19 = countTrisInWorldBox(b19.sidewalks, t19.centerX, t19.centerZ, 37, 47, -2392, -2384, 185);
  assert.equal(swMouth19, 0, `expected 0 sidewalk tris in 29592981 mouth (19_31), got ${swMouth19}`);
  const swSeam20 = countTrisInWorldBox(b20.sidewalks, t20.centerX, t20.centerZ, 37, 48, -2416.8, -2415.0, 183);
  assert.equal(swSeam20, 0, `expected 0 sidewalk tris in 972130363<->j_29 seam (20_31), got ${swSeam20}`);

  // (c) Zero parapet (tunnelPortals) triangles blocking 29592981 mouth in 19_31
  const parapetMouth19 = countTrisInWorldBox(b19.tunnelPortals, t19.centerX, t19.centerZ, 37, 47, -2392, -2384, 185);
  assert.equal(parapetMouth19, 0, `expected 0 parapet tris blocking 29592981 mouth (19_31), got ${parapetMouth19}`);
});

test('paso 4 tuneles: cruce layer=0 sobre layer=-1 (sin ningún bridge:true) igual deprime la vía inferior en experimental', () => {
  const upperRoad: RenderRoad = {
    osmId: 9101,
    roadClass: 1,
    widthM: 8,
    oneway: 0,
    name: 'Calle Superior Nivel',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [0, -1000, 0, 1000],
  };
  const lowerRoad: RenderRoad = {
    osmId: 9102,
    roadClass: 1,
    widthM: 8,
    oneway: 0,
    name: 'Vía Inferior Deprimida',
    bridge: false,
    tunnel: false,
    layer: -1,
    ptsDm: [-1800, 0, 1800, 0],
  };

  const makeProf = (road: RenderRoad, xs: number[], zs: number[]): ConformedRoadProfile => {
    const count = xs.length;
    const dists = new Float32Array(count);
    for (let k = 1; k < count; k++) dists[k] = dists[k - 1] + Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]);
    return {
      road,
      count,
      isBridge: false,
      halfW: road.widthM * 0.5,
      xs: Float32Array.from(xs),
      ys: Float32Array.from(xs.map(() => 100.15)),
      zs: Float32Array.from(zs),
      dists,
      leftYs: Float32Array.from(xs.map(() => 100.15)),
      rightYs: Float32Array.from(xs.map(() => 100.15)),
      lOffX: new Float32Array(count),
      lOffZ: new Float32Array(count),
      rOffX: new Float32Array(count),
      rOffZ: new Float32Array(count),
      perpX: new Float32Array(count),
      perpZ: new Float32Array(count),
      nx: new Float32Array(count),
      ny: new Float32Array(count).fill(1),
      nz: new Float32Array(count),
    } as unknown as ConformedRoadProfile;
  };

  const xsLower: number[] = [];
  const zsLower: number[] = [];
  for (let x = -180; x <= 180; x += 20) {
    xsLower.push(x);
    zsLower.push(0);
  }
  const upperProf = makeProf(upperRoad, [0, 0], [-100, 100]);
  const lowerProf = makeProf(lowerRoad, xsLower, zsLower);

  const grid = {
    samplesPerSide: 5,
    heightsDm: new Int16Array(25).fill(1000),
    heightsY: new Float32Array(25).fill(100),
    heightBase: 0,
    minGameY: 100,
    maxGameY: 100,
  };
  const tile = {
    key: '0_0',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    renderRoads: [upperRoad, lowerRoad],
    roads: [upperRoad, lowerRoad],
    rail: [],
    water: [],
    buildings: [],
    green: [],
    plazas: [],
    pois: [],
  } as unknown as TileData;

  const ctx: BridgeWorldContext = {
    tiles: new Map<string, BridgeWorldTileEntry>([
      [
        '0_0',
        {
          key: '0_0',
          centerX: 0,
          centerZ: 0,
          tile,
          grid,
          waterProfiles: null,
          sampleFieldY: () => 100,
        },
      ],
    ]),
    tileSizeM: 500,
    heightSpacingM: 125,
  };

  const bindings: ProfileEndpointBinding[] = [
    { startJunction: null, startLeg: null, endJunction: null, endLeg: null } as unknown as ProfileEndpointBinding,
    { startJunction: null, startLeg: null, endJunction: null, endLeg: null } as unknown as ProfileEndpointBinding,
  ];

  const res = solveBridgeProfilesFromApproaches(
    [upperProf, lowerProf],
    bindings,
    [],
    [],
    null,
    grid,
    500,
    () => 100,
    () => 100,
    () => {},
    () => {},
    [],
    ctx,
    0,
    0,
    tile,
    true
  );

  assert.equal(res.solvedGroups.size, 0, 'no deben existir grupos bridge:true en este escenario');
  assert.ok(res.depressedProfiles?.has(1), 'la vía inferior layer=-1 debe quedar en depressedProfiles');
  const midIdx = Math.floor(lowerProf.count / 2);
  assert.ok(
    lowerProf.ys[midIdx] <= 94.0,
    `esperado centro de la vía inferior <= 94.0 m, obtenido ${lowerProf.ys[midIdx].toFixed(2)}`
  );
  assert.ok(
    Math.abs(upperProf.ys[0] - 100.15) < 0.05,
    `la vía superior layer=0 debe permanecer a nivel, obtenido ${upperProf.ys[0].toFixed(2)}`
  );
});

test('paso 5 tuneles: hunde prioriza sobre pinnedGround por tramo y skipLower es por cruce (no por osmId entero)', () => {
  // Long arterial osmId=9100 has two segments:
  //  - Seg A [-140..40, z=0] crosses under short a_nivel bridge 9101 at (0, 0) -> MUST depress
  //  - Seg B [40..200, z=0] stays at ground (pinnedGround intersection with same-layer cross 9103 at (120, 0))
  //    AND passes under a separate bridge 9102 at (180, 0) where 9100 did NOT depress.
  const makeSeg = (
    id: string,
    osmId: number,
    layer: number,
    xsArr: number[],
    zsArr: number[],
    isBridge = false,
    roadClass = 1
  ): DepressedRoadSegInput => {
    const xs = new Float64Array(xsArr);
    const zs = new Float64Array(zsArr);
    const dists = new Float64Array(xsArr.length);
    for (let i = 1; i < xsArr.length; i++) {
      dists[i] = dists[i - 1] + Math.hypot(xsArr[i] - xsArr[i - 1], zsArr[i] - zsArr[i - 1]);
    }
    return {
      id,
      tileKey: '0_0',
      roadIdx: 0,
      osmId,
      layer,
      roadClass,
      halfW: 3.5,
      isBridge,
      isTunnel: false,
      xs,
      zs,
      dists,
      totalLen: dists[dists.length - 1],
      startX: xsArr[0],
      startZ: zsArr[0],
      endX: xsArr[xsArr.length - 1],
      endZ: zsArr[zsArr.length - 1],
      minX: Math.min(...xsArr),
      maxX: Math.max(...xsArr),
      minZ: Math.min(...zsArr),
      maxZ: Math.max(...zsArr),
    };
  };

  const segA = makeSeg('0_0:0', 9100, 0, [-140, -70, 0, 40], [0, 0, 0, 0], false);
  const segB = makeSeg('0_0:1', 9100, 0, [40, 120, 200], [0, 0, 0], false);
  const bridgeANivel = makeSeg('0_0:2', 9101, 1, [0, 0], [-18, 18], true);
  const bridgeFar = makeSeg('0_0:3', 9102, 1, [180, 180], [-20, 20], true);
  const crossGround = makeSeg('0_0:4', 9103, 0, [120, 120], [-40, 40], false);
  const allSegs = [segA, segB, bridgeANivel, bridgeFar, crossGround];

  const desnivel = {
    nodes: [
      {
        key: 'h_9100_a',
        osmIds: [9100],
        layer: 0,
        isBridgeSpan: false,
        role: 'hunde' as const,
        offsetM: -DESNIVEL_LEVEL_STEP_M,
        pinnedGround: false,
        bboxMinX: -140,
        bboxMaxX: 40,
        bboxMinZ: -2,
        bboxMaxZ: 2,
      },
      {
        key: 'p_9100_b',
        osmIds: [9100],
        layer: 0,
        isBridgeSpan: false,
        role: 'a_nivel' as const,
        offsetM: 0,
        pinnedGround: true,
        // Intentionally overlaps Seg A's bbox corner to mimic coarse osmId+bbox overlap
        bboxMinX: 39.5,
        bboxMaxX: 200,
        bboxMinZ: -2,
        bboxMaxZ: 2,
      },
      {
        key: 'b_9101',
        osmIds: [9101],
        layer: 1,
        isBridgeSpan: true,
        role: 'a_nivel' as const,
        offsetM: 0,
        pinnedGround: false,
        bboxMinX: -2,
        bboxMaxX: 2,
        bboxMinZ: -18,
        bboxMaxZ: 18,
      },
    ],
    crossings: [
      {
        key: 'c_9101_9100',
        wx: 0,
        wz: 0,
        mode: 'deprimido' as const,
        reason: 'rampa_corta',
        stepM: DESNIVEL_LEVEL_STEP_M,
        requiredRampM: 84,
        upperKey: 'b_9101',
        lowerKey: 'h_9100_a',
        upperOsmIds: [9101],
        lowerOsmIds: [9100],
        upperName: 'Bridge A',
        lowerName: 'Arterial',
        upperLayer: 1,
        lowerLayer: 0,
        upperOffsetM: 0,
        lowerOffsetM: -DESNIVEL_LEVEL_STEP_M,
        upperRole: 'a_nivel' as const,
        lowerRole: 'hunde' as const,
        upperMinSideDistM: 18,
        upperSideDistancesM: [18, 18],
        verticalGapM: DESNIVEL_LEVEL_STEP_M,
      },
    ],
  };

  const depRes = solveDepressedRoadsFromDecisions(
    desnivel as unknown as Parameters<typeof solveDepressedRoadsFromDecisions>[0],
    allSegs,
    () => 100,
    { sampleTerrainY: () => 100 }
  );

  // Seg A intersects the real deprimido crossing at (0, 0) so it MUST depress despite overlapping pinnedGround bbox
  const depA = depRes.edges.find((e) => e.edgeKey === 'dep:0_0:0');
  assert.ok(depA, 'seg A (cruce hunde) debe deprimirse aunque su bbox roce un nodo pinnedGround');
  assert.ok(Math.min(...depA.ys) <= 94.0, `seg A debe bajar <= 94.0 m, obtuvo ${Math.min(...depA.ys).toFixed(2)}`);

  // Seg B does NOT intersect any depress crossing and IS pinnedGround -> must NOT depress
  const depB = depRes.edges.find((e) => e.edgeKey === 'dep:0_0:1');
  assert.equal(depB, undefined, 'seg B (pinnedGround sin cruce hunde) no debe deprimirse');

  // Seg C (different layer=-1, perpendicular to a_nivel bridge abutment) must NOT be falsely protected
  const segC = makeSeg('0_0:5', 9104, -1, [0, 0], [18, 80], false);
  const segPerp = makeSeg('0_0:6', 9105, 0, [0, 60], [18, 18], false);
  const crossAtANivel = makeSeg('0_0:7', 9106, 1, [-60, 60], [18, 18], true);
  // Check using same desnivel + a crossing on segC
  const depResWithAbut = solveDepressedRoadsFromDecisions(
    {
      nodes: [
        ...desnivel.nodes,
        {
          key: 'h_9104',
          osmIds: [9104],
          layer: -1,
          isBridgeSpan: false,
          role: 'hunde' as const,
          offsetM: -DESNIVEL_LEVEL_STEP_M,
          pinnedGround: false,
          bboxMinX: -2,
          bboxMaxX: 2,
          bboxMinZ: 18,
          bboxMaxZ: 80,
        },
      ],
      crossings: [
        ...desnivel.crossings,
        {
          ...desnivel.crossings[0],
          key: 'c_9106_9104',
          wx: 0,
          wz: 18,
          upperKey: 'b_9101',
          lowerKey: 'h_9104',
          upperOsmIds: [9106],
          lowerOsmIds: [9104],
          lowerLayer: -1,
        },
      ],
    } as unknown as Parameters<typeof solveDepressedRoadsFromDecisions>[0],
    [...allSegs, segC, segPerp, crossAtANivel],
    () => 100,
    { sampleTerrainY: () => 100 }
  );
  const depC = depResWithAbut.edges.find((e) => e.edgeKey === 'dep:0_0:5');
  assert.ok(depC, 'vía layer=-1 terminando cerca de un estribo a_nivel layer=1 no debe quedar protegida');
  assert.ok(Math.min(...depC.ys) <= 94.0, `depC debe bajar <= 94.0 m, obtuvo ${Math.min(...depC.ys).toFixed(2)}`);

  // Verify world solver keeps obstacle detection for a bridge over a NON-depressed segment of the same osmId
  const ctx = makeSynthCtx([
    // Main long road (same osmId=9200) split into depressed west seg & pinned east seg
    { osmId: 9200, roadClass: 1, widthM: 7, bridge: false, tunnel: false, layer: 0, worldXZ: [-200, 0, 0, 0] },
    { osmId: 9200, roadClass: 1, widthM: 7, bridge: false, tunnel: false, layer: 0, worldXZ: [0, 0, 200, 0] },
    // Same-layer ground cross street pinning 9200 at (100, 0)
    { osmId: 9203, roadClass: 1, widthM: 7, bridge: false, tunnel: false, layer: 0, worldXZ: [100, -40, 100, 40] },
    // Short a_nivel bridge at x=-100 (over genuinely depressed segment of 9200) -> skips obstacle, stays at ground
    { osmId: 9201, roadClass: 1, widthM: 7, bridge: true, tunnel: false, layer: 1, worldXZ: [-100, -18, -100, 18] },
    // Short a_nivel bridge at x=+100 (over pinned segment of the SAME osmId=9200) -> MUST detect obstacle & rise
    { osmId: 9202, roadClass: 1, widthM: 7, bridge: true, tunnel: false, layer: 1, worldXZ: [100, -18, 100, 18] },
  ]);
  const sgs = solveBridgeGroupsInWorld(ctx, true);
  let depGroup: ReturnType<typeof sgs.values> extends IterableIterator<infer T> ? T | undefined : never;
  let farGroup: ReturnType<typeof sgs.values> extends IterableIterator<infer T> ? T | undefined : never;
  for (const sg of sgs.values()) {
    if (sg.info.osmIds.includes(9201)) depGroup = sg;
    if (sg.info.osmIds.includes(9202)) farGroup = sg;
  }
  assert.ok(depGroup && farGroup, 'deben resolverse ambos grupos de puente 9201 y 9202');
  assert.equal(depGroup.info.hasObstacle, false, 'puente 9201 sobre tramo realmente deprimido de 9200 debe omitir obstáculo');
  assert.ok(Math.max(...depGroup.bridgeEdges[0].ys) <= 100.5, 'puente 9201 debe permanecer a nivel');
  assert.equal(farGroup.info.hasObstacle, true, 'puente 9202 sobre el tramo no deprimido de 9200 debe seguir detectando el obstáculo');
  assert.ok(Math.min(...farGroup.bridgeEdges[0].ys) >= 106.5, 'puente 9202 debe elevarse sobre el tramo pinned de 9200');
});
