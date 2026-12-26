import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { decodeTileBytes } from './aburraReaders';
import {
  collectDesnivelRoadInputsFromTiles,
  computeDesnivelDecisions,
  DESNIVEL_LEVEL_STEP_M,
  type DesnivelRoadInput,
} from './experimental/decisionDesnivel';
import { createPackAwareFetchBytes } from './mapPacks';
import type { TileData } from './types';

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
