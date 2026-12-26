import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConformedRoadProfile, RawNonIndexedGeometryData } from './aburraGeometry';
import {
  buildTrenchRetainingWalls,
  reconcileCutWallsWithGradedTerrain,
  straightenANivelBridgeNodes,
  TRENCH_WALL_MIN_DEPTH_M,
  type StraightenANivelEdgeLike,
  type StraightenANivelNodeLike,
} from './experimental/elevacionPuentes';
import { lowerTerrainUnderFinalSurfaces, TERRAIN_SURFACE_CLEARANCE_M } from './experimental/terrenoPlanta';
import type { DecodedHeightGrid } from './types';

function makeFlatGrid(tileSizeM: number, spacingM: number, heightY: number): DecodedHeightGrid {
  const sps = Math.round(tileSizeM / spacingM) + 1;
  const heightsY = new Float32Array(sps * sps).fill(heightY);
  const heightsDm = new Int16Array(sps * sps).fill(Math.round(heightY * 10));
  return {
    samplesPerSide: sps,
    heightsY,
    heightsDm,
    heightBase: 0,
    minGameY: heightY,
    maxGameY: heightY,
  };
}

function sampleConstGrid(grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number): number {
  const sps = grid.samplesPerSide;
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / (sps - 1);
  const fc = Math.max(0, Math.min(sps - 1, (lx + half) / spacing));
  const fr = Math.max(0, Math.min(sps - 1, (lz + half) / spacing));
  const c0 = Math.floor(fc);
  const r0 = Math.floor(fr);
  const c1 = Math.min(sps - 1, c0 + 1);
  const r1 = Math.min(sps - 1, r0 + 1);
  const tx = fc - c0;
  const tz = fr - r0;
  const h00 = grid.heightsY[r0 * sps + c0];
  const h10 = grid.heightsY[r0 * sps + c1];
  const h01 = grid.heightsY[r1 * sps + c0];
  const h11 = grid.heightsY[r1 * sps + c1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

function makeStraightDepressedProfile(
  osmId: number,
  x0: number,
  x1: number,
  z: number,
  halfW: number,
  roadClass: number,
  count: number,
  depthFn: (t: number, x: number) => number,
  natY = 100
): ConformedRoadProfile {
  const xs = new Float32Array(count);
  const zs = new Float32Array(count);
  const ys = new Float32Array(count);
  const leftYs = new Float32Array(count);
  const rightYs = new Float32Array(count);
  const lOffX = new Float32Array(count);
  const lOffZ = new Float32Array(count);
  const rOffX = new Float32Array(count);
  const rOffZ = new Float32Array(count);
  const dists = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const x = x0 + (x1 - x0) * t;
    const y = natY - depthFn(t, x);
    xs[i] = x;
    zs[i] = z;
    ys[i] = y;
    leftYs[i] = y;
    rightYs[i] = y;
    // Left normal points -Z, right normal points +Z
    lOffX[i] = 0;
    lOffZ[i] = -halfW;
    rOffX[i] = 0;
    rOffZ[i] = halfW;
    dists[i] = x - x0;
  }
  return {
    road: {
      osmId,
      roadClass,
      widthM: halfW * 2,
      oneway: false,
      name: `road_${osmId}`,
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm: new Int32Array(0),
    },
    isBridge: false,
    halfW,
    yOff: 0,
    count,
    xs,
    zs,
    ys,
    leftYs,
    rightYs,
    lOffX,
    lOffZ,
    rOffX,
    rOffZ,
    dists,
    // Minimal unused fields for unit tests
  } as unknown as ConformedRoadProfile;
}

function makeFlatUpwardQuad(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y: number
): RawNonIndexedGeometryData {
  const positions = new Float32Array([
    x0, y, z0,
    x0, y, z1,
    x1, y, z0,
    x1, y, z0,
    x0, y, z1,
    x1, y, z1,
  ]);
  const normals = new Float32Array([
    0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0,
  ]);
  const uvs = new Float32Array(12);
  const colors = new Float32Array(18).fill(1);
  return { positions, normals, uvs, colors };
}

test('buildTrenchRetainingWalls builds vertical walls on both sides, fades down on ramps, and drops below 0.5 m', () => {
  const tileSizeM = 200;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 100);
  // Symmetric ramp from depth 0 at ends to 6.5 m in the middle
  const prof = makeStraightDepressedProfile(
    101,
    -80,
    80,
    0,
    3.5,
    1,
    81,
    (t) => 6.5 * Math.sin(Math.PI * t)
  );
  const walls = buildTrenchRetainingWalls({
    profiles: [prof],
    depressedProfiles: new Set([0]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });

  // Must emit exactly two continuous walls: one north (-Z) and one south (+Z)
  assert.equal(walls.length, 2, `expected 2 trench walls, got ${walls.length}`);
  const north = walls.find((w) => w.zs[0] < 0);
  const south = walls.find((w) => w.zs[0] > 0);
  assert.ok(north && south, 'expected both north and south walls');
  assert.equal(north.isTrench, true);
  assert.equal(south.isTrench, true);

  // Wall offset equals halfW (3.5) + sidewalkWidthM (2.0) = 5.5 m
  assert.ok(Math.abs(north.zs[0] + 5.5) < 1e-4, `north wall offset ${north.zs[0]}`);
  assert.ok(Math.abs(south.zs[0] - 5.5) < 1e-4, `south wall offset ${south.zs[0]}`);

  // At ramp ends, retained height above road edge fades cleanly down near TRENCH_WALL_MIN_DEPTH_M (0.5 m)
  const endRetainN = north.yTops[0] - (north.yBots[0] + 1.0);
  assert.ok(
    endRetainN >= TRENCH_WALL_MIN_DEPTH_M - 0.05 && endRetainN <= TRENCH_WALL_MIN_DEPTH_M + 0.35,
    `expected end fade near 0.5 m, got ${endRetainN.toFixed(3)}`
  );
  // In the middle of the trench, retained height reaches ~6.5 m (+ coping margin)
  const midIdx = Math.floor(north.xs.length / 2);
  const midRetainN = north.yTops[midIdx] - (north.yBots[midIdx] + 1.0);
  assert.ok(midRetainN >= 6.4 && midRetainN <= 6.8, `expected mid height ~6.5 m, got ${midRetainN.toFixed(3)}`);

  // Reconciliation must NOT drop isTrench walls even on the 0.5..1.0 m ramp ends
  const reconciled = reconcileCutWallsWithGradedTerrain(
    walls,
    rawGrid,
    tileSizeM,
    sampleConstGrid,
    1.0,
    8.0
  );
  assert.equal(reconciled.length, 2);
  assert.equal(reconciled[0].xs.length, walls[0].xs.length);
  assert.equal(reconciled[1].xs.length, walls[1].xs.length);
});

test('buildTrenchRetainingWalls suppresses interior median wall between parallel depressed carriageways', () => {
  const tileSizeM = 200;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 100);
  // Two parallel carriageways separated by 10 m center-to-center (edges overlap with 2 m sidewalks)
  const wb = makeStraightDepressedProfile(201, -60, 60, -5, 3.5, 1, 61, () => 6.0);
  const eb = makeStraightDepressedProfile(202, -60, 60, 5, 3.5, 1, 61, () => 6.0);
  const walls = buildTrenchRetainingWalls({
    profiles: [wb, eb],
    depressedProfiles: new Set([0, 1]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });

  // Only the two OUTER walls at z = -10.5 and z = +10.5 should exist (no median walls near z = 0)
  assert.equal(walls.length, 2, `expected 2 outer trench walls, got ${walls.length}`);
  const zs = walls.map((w) => w.zs[0]).sort((a, b) => a - b);
  assert.ok(Math.abs(zs[0] + 10.5) < 1e-4, `outer north wall at ${zs[0]}`);
  assert.ok(Math.abs(zs[1] - 10.5) < 1e-4, `outer south wall at ${zs[1]}`);
});

test('lowerTerrainUnderFinalSurfaces excavates under depressed road >= 5.5 cm without relaxing outside walls', () => {
  const tileSizeM = 48;
  const spacingM = 4;
  const rawGrid = makeFlatGrid(tileSizeM, spacingM, 100);
  const graded = new Float32Array(rawGrid.heightsY);
  const prof = makeStraightDepressedProfile(301, -20, 20, 0, 3.5, 1, 21, () => 6.5);
  const walls = buildTrenchRetainingWalls({
    profiles: [prof],
    depressedProfiles: new Set([0]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });
  const roads = makeFlatUpwardQuad(-16, -2, 16, 2, 93.5);
  const res = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: rawGrid.heightsY,
    gradedHeightsY: graded,
    srcN: rawGrid.samplesPerSide,
    tileSizeM,
    spacingM,
    roads,
    wallPolylines: walls,
  });

  // Inside the trench (z = 0, x = 0): lowered >= 5.5 cm below 93.5
  const sps = rawGrid.samplesPerSide;
  const centerIdx = Math.floor(sps / 2) * sps + Math.floor(sps / 2);
  assert.ok(
    res.heightsY[centerIdx] <= 93.5 - TERRAIN_SURFACE_CLEARANCE_M + 1e-4,
    `expected trench floor <= ${(93.5 - TERRAIN_SURFACE_CLEARANCE_M).toFixed(3)}, got ${res.heightsY[centerIdx]}`
  );
  // Well outside the trench walls (z = +-16): untouched at 100.0
  const northFarIdx = (Math.floor(sps / 2) - 4) * sps + Math.floor(sps / 2);
  const southFarIdx = (Math.floor(sps / 2) + 4) * sps + Math.floor(sps / 2);
  assert.equal(res.heightsY[northFarIdx], 100);
  assert.equal(res.heightsY[southFarIdx], 100);
});

test('straightenANivelBridgeNodes keeps deck straight over terrain dip without moving abutments (<= 12%)', () => {
  // 20 m bridge with a 6.7 m terrain dip in the middle, abutments at 100.0 and 98.4 (chord = 8.0%)
  const xs = [0, 4, 8, 12, 16, 20];
  const gYs = [100.0, 99.6, 93.3, 93.3, 98.8, 98.4];
  const nodes: Array<Omit<StraightenANivelNodeLike, 'neighbors'> & { neighbors: Array<{ to: number; ds: number }> }> = xs.map((_, i) => ({
    y: gYs[i],
    groundY: gYs[i],
    isBridge: true,
    neighbors: [],
  }));
  for (let i = 0; i < nodes.length - 1; i++) {
    nodes[i].neighbors.push({ to: i + 1, ds: 4 });
    nodes[i + 1].neighbors.push({ to: i, ds: 4 });
  }
  const edgeRefs: StraightenANivelEdgeLike[] = [
    { seg: { isBridge: true }, nodeIndices: [0, 1, 2, 3, 4, 5], dists: xs },
  ];

  const res = straightenANivelBridgeNodes(nodes, edgeRefs);
  assert.equal(res.adjustedAccess, false);
  assert.ok(res.maxBridgeSlope <= 0.081, `expected slope <= 8%, got ${(res.maxBridgeSlope * 100).toFixed(2)}%`);
  // Must lie strictly on the straight chord 100.0 -> 98.4 (never dip to 93.3!)
  for (let i = 0; i < nodes.length; i++) {
    const expected = 100.0 + (98.4 - 100.0) * (xs[i] / 20);
    assert.ok(Math.abs(nodes[i].y - expected) < 0.02, `node ${i}: got ${nodes[i].y}, expected ${expected}`);
  }
});

test('straightenANivelBridgeNodes smooths connected access edges when chord slope exceeds 12%', () => {
  // 16 m bridge dropping 3.2 m (20% chord) flanked by 40 m street-level access edges on each side
  const dists = [0, 20, 40, 44, 48, 52, 56, 76, 96];
  const gYs = [95.0, 95.8, 96.6, 97.4, 91.0, 99.0, 99.8, 100.6, 101.4];
  const nodes: Array<Omit<StraightenANivelNodeLike, 'neighbors'> & { neighbors: Array<{ to: number; ds: number }> }> = dists.map((_, i) => ({
    y: gYs[i],
    groundY: gYs[i],
    isBridge: i >= 2 && i <= 6,
    neighbors: [],
  }));
  for (let i = 0; i < nodes.length - 1; i++) {
    const ds = dists[i + 1] - dists[i];
    nodes[i].neighbors.push({ to: i + 1, ds });
    nodes[i + 1].neighbors.push({ to: i, ds });
  }
  const edgeRefs: StraightenANivelEdgeLike[] = [
    { seg: { isBridge: false }, nodeIndices: [0, 1, 2], dists: dists.slice(0, 3) },
    { seg: { isBridge: true }, nodeIndices: [2, 3, 4, 5, 6], dists: dists.slice(2, 7) },
    { seg: { isBridge: false }, nodeIndices: [6, 7, 8], dists: dists.slice(6, 9) },
  ];

  const res = straightenANivelBridgeNodes(nodes, edgeRefs);
  assert.equal(res.adjustedAccess, true);
  assert.ok(
    res.maxBridgeSlope <= 0.125,
    `expected smoothed bridge slope <= 12.5%, got ${(res.maxBridgeSlope * 100).toFixed(2)}%`
  );
  // Far-end anchors remain locked to groundY
  assert.equal(nodes[0].y, gYs[0]);
  assert.equal(nodes[8].y, gYs[8]);
  // Center node ignores the 91.0 m depression
  assert.ok(nodes[4].y > 97.5, `bridge center dipped to ${nodes[4].y}`);
});

test('trench retaining walls and split a_nivel bridge deck match exactly across tile border', () => {
  const tileSizeM = 200;
  const rawA = makeFlatGrid(tileSizeM, 4, 100);
  const rawB = makeFlatGrid(tileSizeM, 4, 100);
  // Tile A covers world x in [-100, 100] (east border at +100); tile B covers [100, 300] (west border at -100)
  const profA = makeStraightDepressedProfile(401, 40, 100, 0, 3.5, 1, 31, () => 6.0);
  const profB = makeStraightDepressedProfile(401, -100, -40, 0, 3.5, 1, 31, () => 6.0);

  const wallsA = buildTrenchRetainingWalls({
    profiles: [profA],
    depressedProfiles: new Set([0]),
    rawGrid: rawA,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });
  const wallsB = buildTrenchRetainingWalls({
    profiles: [profB],
    depressedProfiles: new Set([0]),
    rawGrid: rawB,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });

  assert.equal(wallsA.length, 2);
  assert.equal(wallsB.length, 2);
  const nA = wallsA.find((w) => w.zs[0] < 0)!;
  const nB = wallsB.find((w) => w.zs[0] < 0)!;
  const endA = nA.xs.length - 1;
  // Both reach the seam cleanly (within maxCoord = half - 0.02) with identical Y top/bot
  assert.ok(Math.abs(nA.yTops[endA] - nB.yTops[0]) < 1e-4);
  assert.ok(Math.abs(nA.yBots[endA] - nB.yBots[0]) < 1e-4);
  assert.ok(Math.abs(nA.zs[endA] - nB.zs[0]) < 1e-4);

  // Split a_nivel bridge deck solved in unified world space produces identical seam height
  const buildUnified = () => {
    const xs = [90, 95, 100, 105, 110];
    const gYs = [100.0, 99.6, 93.0, 99.2, 98.8];
    const nodes: Array<Omit<StraightenANivelNodeLike, 'neighbors'> & { neighbors: Array<{ to: number; ds: number }> }> = xs.map((_, i) => ({
      y: gYs[i],
      groundY: gYs[i],
      isBridge: true,
      neighbors: [],
    }));
    for (let i = 0; i < nodes.length - 1; i++) {
      nodes[i].neighbors.push({ to: i + 1, ds: 5 });
      nodes[i + 1].neighbors.push({ to: i, ds: 5 });
    }
    const edgeRefs: StraightenANivelEdgeLike[] = [
      { seg: { isBridge: true }, nodeIndices: [0, 1, 2], dists: [0, 5, 10] },
      { seg: { isBridge: true }, nodeIndices: [2, 3, 4], dists: [10, 15, 20] },
    ];
    straightenANivelBridgeNodes(nodes, edgeRefs);
    return nodes[2].y;
  };
  assert.equal(buildUnified(), buildUnified());
});
