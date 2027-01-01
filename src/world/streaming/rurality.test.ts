import assert from 'node:assert/strict';
import {
  classifyTileRurality,
  computeRuralityScoreFromMetrics,
  isRoadUnpaved,
  ruralityLevelFromScore,
} from './rurality';
import { buildRoadAndTunnelData } from './geometry/roadsAndJunctions';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeFlatGrid(samples = 126, y = 200, heightBase = 1300): DecodedHeightGrid {
  const heightsY = new Float32Array(samples * samples).fill(y);
  const heightsDm = new Int16Array(samples * samples).fill(Math.round(y * 10));
  return { heightsY, heightsDm, samplesPerSide: samples, heightBase, minGameY: y, maxGameY: y };
}

function makeTile(overrides: Partial<TileData>): TileData {
  return {
    id: '0_0',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    region: 'test',
    renderRoads: [],
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: { cellSizeM: 125, cols: 4, rows: 4, municipalityIds: [], barrioIds: [] },
    ...overrides,
  };
}

function makeRoad(osmId: number, roadClass: number, widthM: number, unpaved?: boolean): RenderRoad {
  return {
    osmId,
    roadClass,
    widthM,
    oneway: 0,
    name: `Road ${osmId}`,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-400, 0, 0, 0, 400, 0],
    unpaved,
  };
}

// 1. Score monotonicity: urban < suburban < semi_rural < rural < wilderness
const sUrban = computeRuralityScoreFromMetrics({
  buildingCount: 520,
  roadCount: 65,
  roadLengthM: 4200,
  avgFloors: 3.4,
  greenCoverage: 0.06,
  meanElevationM: 1490,
  meanSlope: 0.05,
});
const sSuburban = computeRuralityScoreFromMetrics({
  buildingCount: 95,
  roadCount: 18,
  roadLengthM: 1400,
  avgFloors: 2.1,
  greenCoverage: 0.25,
  meanElevationM: 1620,
  meanSlope: 0.12,
});
const sSemiRural = computeRuralityScoreFromMetrics({
  buildingCount: 22,
  roadCount: 6,
  roadLengthM: 650,
  avgFloors: 1.5,
  greenCoverage: 0.55,
  meanElevationM: 1820,
  meanSlope: 0.22,
});
const sRural = computeRuralityScoreFromMetrics({
  buildingCount: 2,
  roadCount: 2,
  roadLengthM: 280,
  avgFloors: 1.0,
  greenCoverage: 0.78,
  meanElevationM: 2100,
  meanSlope: 0.30,
});
const sWild = computeRuralityScoreFromMetrics({
  buildingCount: 0,
  roadCount: 0,
  roadLengthM: 0,
  avgFloors: 1.0,
  greenCoverage: 0.92,
  meanElevationM: 2450,
  meanSlope: 0.38,
});

assert.ok(sUrban < sSuburban, `Expected urban (${sUrban}) < suburban (${sSuburban})`);
assert.ok(sSuburban < sSemiRural, `Expected suburban (${sSuburban}) < semi_rural (${sSemiRural})`);
assert.ok(sSemiRural < sRural, `Expected semi_rural (${sSemiRural}) < rural (${sRural})`);
assert.ok(sRural < sWild, `Expected rural (${sRural}) < wilderness (${sWild})`);
assert.equal(ruralityLevelFromScore(sUrban), 'urban');
assert.equal(ruralityLevelFromScore(sWild), 'wilderness');

// 2. isRoadUnpaved policy: highways paved, rural cls 3/4 unpaved, explicit flag respected
const urbanProf = { score: sUrban };
const ruralProf = { score: sRural };
assert.equal(isRoadUnpaved({ roadClass: 1, widthM: 10 }, ruralProf), false, 'primary highways stay paved');
assert.equal(isRoadUnpaved({ roadClass: 3, widthM: 5.5 }, ruralProf), true, 'rural cls 3 <= 6.5m is unpaved');
assert.equal(isRoadUnpaved({ roadClass: 4, widthM: 4.0 }, ruralProf), true, 'rural cls 4 is unpaved');
assert.equal(isRoadUnpaved({ roadClass: 3, widthM: 6.0 }, urbanProf), false, 'urban cls 3 is paved');
assert.equal(isRoadUnpaved({ roadClass: 4, widthM: 4.0 }, urbanProf), false, 'urban cls 4 is paved');
assert.equal(isRoadUnpaved({ roadClass: 4, widthM: 4.0, unpaved: false }, ruralProf), false, 'explicit false wins');
assert.equal(isRoadUnpaved({ roadClass: 1, widthM: 10.0, unpaved: true }, urbanProf), true, 'explicit true wins');

// 3. buildRoadAndTunnelData routes unpaved roads into unpavedRoads layer with zero asphalt/markings
const ruralTile = makeTile({
  renderRoads: [makeRoad(101, 4, 4.0, true)],
});
const grid = makeFlatGrid(126, 400);
const rurality = classifyTileRurality(ruralTile, grid, 500);
const builtUnpaved = buildRoadAndTunnelData(
  ruralTile.renderRoads,
  grid,
  500,
  undefined,
  grid,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  false,
  undefined,
  undefined,
  undefined,
  0,
  0,
  rurality
);
assert.ok(builtUnpaved.unpavedRoads && builtUnpaved.unpavedRoads.positions.length > 0, 'unpaved road geometry emitted');
assert.equal(builtUnpaved.roads, null, 'unpaved road must not emit paved asphalt mesh');
assert.equal(builtUnpaved.bridgeMarkings, null, 'unpaved road must not emit painted markings');

// Paved urban road must emit roads (or plainRoads) and zero unpavedRoads
const pavedRoad = makeRoad(202, 2, 8.0, false);
const builtPaved = buildRoadAndTunnelData(
  [pavedRoad],
  grid,
  500,
  undefined,
  grid,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  false,
  undefined,
  undefined,
  undefined,
  0,
  0,
  { ...rurality, score: sUrban, level: 'urban' }
);
assert.ok(builtPaved.roads && builtPaved.roads.positions.length > 0, 'paved road emitted in roads layer');
assert.equal(builtPaved.unpavedRoads, null, 'paved road must not emit unpavedRoads layer');

console.log('rurality.test.ts PASSED');
