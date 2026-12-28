import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveTrafficSignalElevationY,
  type ConformedRoadProfile,
  type RawNonIndexedGeometryData,
} from './aburraGeometry';
import {
  alignAndClipWallsToFootprint,
  computeAndenesPlantaPolygonsMm,
} from './experimental/andenesPlanta';
import {
  buildOverpassAbutmentsForTrenchExperimental,
  buildTrenchRetainingWalls,
  lowerJunctionsForDepressedRampsExperimental,
  promoteOverTrenchToBridgeExperimental,
  reconcileCutWallsWithGradedTerrain,
  straightenANivelBridgeNodes,
  TRENCH_WALL_MIN_DEPTH_M,
  type StraightenANivelEdgeLike,
  type StraightenANivelNodeLike,
} from './experimental/elevacionPuentes';
import {
  clipJunctionsAgainstLowerLevelRoadsExperimental,
  reconcileLegEndpointsWithClippedJunctionsExperimental,
} from './experimental/topologiaCruces';
import type { SolvedGroupEdge } from './bridgeSolver';
import {
  collectDepressedTrenchContainmentPolylines,
  lowerTerrainUnderFinalSurfaces,
  TERRAIN_SURFACE_CLEARANCE_M,
} from './experimental/terrenoPlanta';
import { evalJunctionSurfaceY, type ComputedJunction, type ProfileEndpointBinding } from './roadJunctions';
import type { DecodedHeightGrid } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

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

function makeTestJunction(
  id: string,
  cx: number,
  cz: number,
  y: number,
  polyX: number[],
  polyZ: number[],
  opts?: {
    clippedHoles?: Array<{ x: number[]; z: number[] }>;
    extraClippedPolys?: Array<{ polyX: number[]; polyZ: number[]; holes?: Array<{ x: number[]; z: number[] }> }>;
    roadClass?: number;
  }
): ComputedJunction {
  return {
    id,
    centerX: cx,
    centerZ: cz,
    centerY: y,
    surfaceY: y,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    polyX,
    polyZ,
    polyEdgeIsLeg: polyX.map(() => false),
    legs: [
      { roadClass: opts?.roadClass ?? 1, widthM: 7, dirX: 1, dirZ: 0 },
    ],
    corners: [],
    clippedHoles: opts?.clippedHoles,
    extraClippedPolys: opts?.extraClippedPolys,
  } as unknown as ComputedJunction;
}

test('alignAndClipWallsToFootprint ignores upper-level road/sidewalk when aligning and clipping trench walls', () => {
  const tileSizeM = 200;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 100);
  // Lower depressed road running east-west at z = 0, y = 93.5 (depth 6.5 m)
  const lower = makeStraightDepressedProfile(501, -50, 50, 0, 3.5, 1, 51, () => 6.5, 100);
  // Upper surface street running slightly offset at z = 5.0 (right over lower's south edge z = 5.5!) at y = 100.0
  const upper = makeStraightDepressedProfile(502, -50, 50, 5.0, 4.0, 1, 51, () => 0.0, 100);
  const profiles = [lower, upper];
  const andenesMm = computeAndenesPlantaPolygonsMm({
    plantaUnificada: null,
    profiles,
    tileSizeM,
    sidewalkWidthM: 2.0,
  });

  const trenchWalls = buildTrenchRetainingWalls({
    profiles,
    depressedProfiles: new Set([0]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });
  assert.equal(trenchWalls.length, 2);

  const aligned = alignAndClipWallsToFootprint(
    trenchWalls,
    andenesMm,
    profiles,
    undefined,
    tileSizeM,
    8.0,
    3.2,
    0.22,
    { tileCenterX: 0, tileCenterZ: 0, sidewalkWidthM: 2.0, footBuryM: 1.0 }
  );

  // Both trench walls MUST survive and stay at z = ±5.5 (not pulled to upper edge z = 11.0 or deleted!)
  assert.equal(aligned.polylines.length, 2, `expected 2 trench walls preserved, got ${aligned.polylines.length}`);
  const north = aligned.polylines.find((w) => w.zs[0] < 0)!;
  const south = aligned.polylines.find((w) => w.zs[0] > 0)!;
  assert.ok(north && south, 'expected both north and south trench walls');
  for (let i = 0; i < south.zs.length; i++) {
    assert.ok(
      Math.abs(south.zs[i] - 5.54) < 0.25,
      `south trench wall was displaced to z=${south.zs[i].toFixed(3)} instead of staying near 5.54`
    );
  }
  // Y-aware hitsSurface returns false at the lower level outside Band 0, true at the upper level inside Band 1
  assert.equal(aligned.hitsSurface(0, 5.54, [], 93.5), false);
  assert.equal(aligned.hitsSurface(0, 5.54, [], 100.0), true);
});

test('alignAndClipWallsToFootprint honors junction clippedHoles and extraClippedPolys', () => {
  const tileSizeM = 200;
  // Junction with a large central hole [-12,12] x [-12,12] and an extra polygon at x in [30,46], z in [-6,6]
  const j = makeTestJunction(
    'j_hole_extra',
    0,
    0,
    93.5,
    [-20, 20, 20, -20],
    [-20, -20, 20, 20],
    {
      clippedHoles: [{ x: [-12, -12, 12, 12], z: [-12, 12, 12, -12] }],
      extraClippedPolys: [{ polyX: [30, 46, 46, 30], polyZ: [-6, -6, 6, 6] }],
    }
  );
  const aligned = alignAndClipWallsToFootprint(
    [],
    [],
    [],
    [j],
    tileSizeM,
    8.0,
    3.2,
    0.22,
    { tileCenterX: 0, tileCenterZ: 0, sidewalkWidthM: 2.0, footBuryM: 1.0 }
  );
  // Point inside the junction hole must NOT be treated as solid surface
  assert.equal(aligned.hitsSurface(0, 0, []), false);
  // Point on the main ring asphalt outside the hole IS solid surface
  assert.equal(aligned.hitsSurface(0, 16, []), true);
  // Point inside extraClippedPolys IS solid surface
  assert.equal(aligned.hitsSurface(38, 0, []), true);
});

test('buildTrenchRetainingWalls suppresses walls facing a co-level sunken junction while keeping outer and upper-junction walls', () => {
  const tileSizeM = 200;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 100);
  // Depressed road along z = -5, y = 93.5 (south wall would sit at z = +0.5 facing +Z, north wall at z = -10.5 facing -Z)
  const dep = makeStraightDepressedProfile(601, -60, 60, -5, 3.5, 1, 61, () => 6.5, 100);
  // Co-level sunken junction sitting south of the road across its sidewalk: z in [2.0, 16.0], x in [-20, 20], y = 93.5
  const sunkenJ = makeTestJunction(
    'j_sunken_test',
    0,
    9,
    93.5,
    [-20, 20, 20, -20],
    [2.0, 2.0, 16.0, 16.0]
  );
  // Upper surface junction directly over the north wall at y = 100.0 (must NOT suppress!)
  const upperJ = makeTestJunction(
    'j_upper_test',
    0,
    -11,
    100.0,
    [-20, 20, 20, -20],
    [-18, -18, -4, -4]
  );

  const walls = buildTrenchRetainingWalls({
    profiles: [dep],
    depressedProfiles: new Set([0]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
    junctions: [sunkenJ, upperJ],
  });

  // North outer wall stays completely intact (not suppressed by upperJ)
  const north = walls.find((w) => w.zs[0] < -5);
  assert.ok(north, 'north outer wall must be preserved under upper-level junction');
  assert.ok(north.lengthM > 110, `expected continuous north wall ~120 m, got ${north.lengthM}`);

  // South wall facing sunkenJ MUST have a gap across x in [-20, 20]
  const southWalls = walls.filter((w) => w.zs[0] > -5);
  assert.equal(southWalls.length, 2, `expected south wall split around sunken junction, got ${southWalls.length}`);
  for (const sw of southWalls) {
    for (let i = 0; i < sw.xs.length; i++) {
      assert.ok(
        sw.xs[i] < -19.5 || sw.xs[i] > 19.5,
        `south wall station leaked facing sunken junction at x=${sw.xs[i].toFixed(2)}`
      );
    }
  }
});

test('reconcileCutWallsWithGradedTerrain clamps trench wall tops to graded terrain and drops unsupported fins', () => {
  const tileSizeM = 200;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 100);
  const prof = makeStraightDepressedProfile(701, -50, 50, 0, 3.5, 1, 51, () => 6.5, 100);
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
  assert.equal(walls.length, 2);

  // Build graded terrain where:
  // - For x < -10: behind ground dropped all the way down to road level 93.5 (unsupported fin -> must be dropped!)
  // - For x >= -10: behind ground lowered from 100.0 to 96.5 (3.0 m retained -> kept, yTops clamped to ~96.65!)
  const graded = makeFlatGrid(tileSizeM, 4, 96.5);
  const sps = graded.samplesPerSide;
  const half = tileSizeM * 0.5;
  const sp = tileSizeM / (sps - 1);
  for (let r = 0; r < sps; r++) {
    for (let c = 0; c < sps; c++) {
      const wx = -half + c * sp;
      if (wx < -10) graded.heightsY[r * sps + c] = 93.5;
    }
  }

  const reconciled = reconcileCutWallsWithGradedTerrain(
    walls,
    graded,
    tileSizeM,
    sampleConstGrid,
    1.0,
    8.0
  );
  assert.equal(reconciled.length, 2);
  for (const w of reconciled) {
    assert.equal(w.isTrench, true, 'isTrench flag must be preserved on reconciled sub-runs');
    for (let i = 0; i < w.xs.length; i++) {
      assert.ok(w.xs[i] >= -12.5, `unsupported fin station kept at x=${w.xs[i].toFixed(2)}`);
      assert.ok(w.yTops[i] <= 96.75, `expected yTop clamped near 96.65, got ${w.yTops[i].toFixed(3)}`);
      if (w.xs[i] >= -6) {
        assert.ok(w.yTops[i] >= 96.5, `expected yTop >= graded ground 96.5 at x=${w.xs[i].toFixed(2)}, got ${w.yTops[i].toFixed(3)}`);
      }
    }
  }
});

function makeWorldDepMap(
  osmId: number,
  xs: number[],
  zs: number[],
  ys: number[],
  halfW: number
): Map<number, SolvedGroupEdge[]> {
  const edge: SolvedGroupEdge = {
    edgeKey: `e_${osmId}`,
    osmId,
    halfW,
    xs: Float64Array.from(xs),
    zs: Float64Array.from(zs),
    ys: Float64Array.from(ys),
  } as unknown as SolvedGroupEdge;
  return new Map([[osmId, [edge]]]);
}

test('promoteOverTrenchToBridgeExperimental promotes hanging spans and junctions while ignoring co-level and distant roads', () => {
  const depMap = makeWorldDepMap(9001, [-40, 40], [0, 0], [93, 93], 4.0);
  // Crossing upper road (N-S at x = 0, y = 100) -> MUST be promoted
  const crossing = makeStraightDepressedProfile(9002, -20, 20, 0, 3.5, 1, 21, () => 0, 100);
  for (let i = 0; i < crossing.count; i++) {
    const tmp = crossing.xs[i];
    (crossing.xs as Float32Array)[i] = crossing.zs[i];
    (crossing.zs as Float32Array)[i] = tmp;
  }
  // Distant parallel road at z = 35 -> must NOT be promoted
  const distant = makeStraightDepressedProfile(9003, -30, 30, 35, 3.5, 1, 21, () => 0, 100);
  // Depressed road itself -> must NOT be promoted
  const depProf = makeStraightDepressedProfile(9001, -40, 40, 0, 4.0, 1, 21, () => 7.0, 100);

  const hangingJ = makeTestJunction('j_hang', 0, 0, 100, [-8, 8, 8, -8], [-8, -8, 8, 8]);
  const sunkenJ = makeTestJunction('j_sunk', 0, 0, 93, [-8, 8, 8, -8], [-8, -8, 8, 8]);

  const res = promoteOverTrenchToBridgeExperimental({
    profiles: [depProf, crossing, distant],
    depressedProfiles: new Set([0]),
    junctions: [hangingJ, sunkenJ],
    worldDepressedEdgesByOsm: depMap,
    tileCenterX: 0,
    tileCenterZ: 0,
  });

  assert.equal(res.promotedProfileIndices.has(0), false, 'depressed profile must not be promoted');
  assert.equal(res.promotedProfileIndices.has(1), true, 'crossing profile must be promoted');
  assert.equal(res.promotedProfileIndices.has(2), false, 'distant parallel profile must not be promoted');
  assert.equal(crossing.isBridge, true);
  assert.equal(crossing.isTrenchOverpass, true);
  assert.equal(distant.isBridge, false);
  assert.equal(res.promotedJunctionIds.has('j_hang'), true, 'hanging junction must be promoted');
  assert.equal(res.promotedJunctionIds.has('j_sunk'), false, 'co-level sunken junction must not be promoted');
  assert.equal(hangingJ.isBridgeDeck, true);
  assert.equal(Boolean(sunkenJ.isBridgeDeck), false);
});

test('clipJunctionsAgainstLowerLevelRoadsExperimental separates polyEdgeIsCutOverLowerRoad from polyEdgeIsLeg and skips bridge decks', () => {
  const depMap = makeWorldDepMap(9101, [-40, 40], [0, 0], [93, 93], 3.5);
  // Regular upper junction overhanging depressed road on its south half (clipped, not promoted)
  const jRegular = makeTestJunction(
    'j_clip_sep',
    0,
    10,
    100,
    [-12, 12, 12, -12],
    [-2, -2, 22, 22]
  );
  jRegular.polyEdgeIsLeg = [false, false, true, false];
  // Promoted bridge-deck junction centered directly over depressed road -> MUST be skipped
  const jBridge = makeTestJunction(
    'j_bridge_skip',
    0,
    0,
    100,
    [-12, 12, 12, -12],
    [-12, -12, 12, 12]
  );
  jBridge.isBridgeDeck = true;

  const clipped = clipJunctionsAgainstLowerLevelRoadsExperimental(
    [jRegular, jBridge],
    depMap,
    0,
    0,
    { skipBridgeDeckJunctions: true }
  );

  assert.equal(clipped, 1, 'only non-bridge junction should be clipped');
  assert.equal(jBridge.polyX.length, 4, 'bridge deck junction polygon must stay unclipped');
  assert.ok(jRegular.polyEdgeIsCutOverLowerRoad, 'cut flags array must be populated');
  assert.equal(jRegular.polyEdgeIsCutOverLowerRoad!.length, jRegular.polyX.length);
  let cutCount = 0;
  for (let i = 0; i < jRegular.polyX.length; i++) {
    if (jRegular.polyEdgeIsCutOverLowerRoad![i]) {
      cutCount++;
      assert.equal(
        jRegular.polyEdgeIsLeg[i],
        false,
        `cut edge ${i} must NOT overload polyEdgeIsLeg=true`
      );
    }
  }
  assert.ok(cutCount > 0, 'expected at least one clipped edge flagged as cutOverLowerRoad');
});

test('reconcileLegEndpointsWithClippedJunctionsExperimental snaps exposed leg flush into clipped junction boundary', () => {
  const j = makeTestJunction(
    'j_rec',
    0,
    12,
    100,
    [-10, 10, 10, -10],
    [4, 4, 20, 20]
  );
  j.polyEdgeIsCutOverLowerRoad = [true, false, false, false];
  // Leg starts at z = 1.5 (2.5 m gap outside the clipped z = 4 edge!) and runs to z = -20
  const leg = makeStraightDepressedProfile(9201, -20, 1.5, 0, 3.0, 1, 10, () => 0, 100);
  for (let i = 0; i < leg.count; i++) {
    const tmp = leg.xs[i];
    (leg.xs as Float32Array)[i] = leg.zs[i];
    (leg.zs as Float32Array)[i] = tmp;
  }
  const binding = {
    startJunction: null,
    startLeg: null,
    endJunction: j,
    endLeg: { cutX: 0, cutZ: 1.5 },
    startVirtualDistM: 0,
    endVirtualDistM: 0,
  } as unknown as ProfileEndpointBinding;

  const adjusted = reconcileLegEndpointsWithClippedJunctionsExperimental([leg], [binding], [j]);
  assert.equal(adjusted, 1);
  const last = leg.count - 1;
  assert.ok(
    leg.zs[last] >= 4.0 && leg.zs[last] <= 4.1,
    `expected leg end snapped flush into junction (4.00..4.10), got z=${leg.zs[last].toFixed(3)}`
  );
  assert.ok(Math.abs(leg.ys[last] - 100) < 0.05);
});

test('buildOverpassAbutmentsForTrenchExperimental places abutments strictly outside depressed carriageway', () => {
  const tileSizeM = 200;
  const graded = makeFlatGrid(tileSizeM, 4, 93.0);
  const depMap = makeWorldDepMap(9301, [-50, 50], [0, 0], [93, 93], 4.0);
  const overpass = makeStraightDepressedProfile(9302, -25, 25, 0, 3.5, 1, 21, () => 0, 100);
  for (let i = 0; i < overpass.count; i++) {
    const tmp = overpass.xs[i];
    (overpass.xs as Float32Array)[i] = overpass.zs[i];
    (overpass.zs as Float32Array)[i] = tmp;
  }
  overpass.isBridge = true;
  overpass.isTrenchOverpass = true;

  const specs = buildOverpassAbutmentsForTrenchExperimental({
    profiles: [overpass],
    depressedProfiles: new Set<number>(),
    junctions: [],
    worldDepressedEdgesByOsm: depMap,
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM,
    gradedGrid: graded,
    sampleHeightY: sampleConstGrid,
    deckThicknessM: 1.0,
    sidewalkWidthM: 2.0,
  });

  assert.equal(specs.length, 2, `expected 2 abutments (one on each bank), got ${specs.length}`);
  for (const sp of specs) {
    assert.ok(
      Math.abs(sp.z) >= 4.55,
      `abutment at z=${sp.z.toFixed(2)} must stay outside depressed carriageway (halfW=4.0 + margin)`
    );
    assert.ok(sp.botY <= 92.5, `abutment footing must extend below trench floor, got botY=${sp.botY.toFixed(2)}`);
    assert.ok(Math.abs(sp.topY - 99.05) < 0.1, `expected abutment top near soffit 99.05, got ${sp.topY.toFixed(2)}`);
    assert.ok(sp.wingLenM > 0, 'expected wing walls on trench abutment');
  }
});

test('promoteOverTrenchToBridgeExperimental ignores long frontage roads and edge-grazing junctions', () => {
  const depMap = makeWorldDepMap(9401, [-80, 80], [0, 0], [93, 93], 4.0);
  // Long 120 m parallel frontage road at z = 6.0 (merges near x = 80 with a tiny diagonal tip)
  const frontage = makeStraightDepressedProfile(9402, -40, 80, 6.0, 3.5, 1, 25, () => 0, 100);
  (frontage.zs as Float32Array)[24] = 0.0; // tip touches depressed centerline at one end only
  // Edge-grazing ground junction centered at z = 12 (only south corner overlaps depressed road)
  const grazingJ = makeTestJunction(
    'j_graze',
    0,
    12,
    100,
    [-10, 10, 10, -10],
    [2.5, 2.5, 21.5, 21.5]
  );

  const res = promoteOverTrenchToBridgeExperimental({
    profiles: [frontage],
    depressedProfiles: new Set<number>(),
    junctions: [grazingJ],
    worldDepressedEdgesByOsm: depMap,
    tileCenterX: 0,
    tileCenterZ: 0,
  });

  assert.equal(res.promotedProfileIndices.has(0), false, 'long frontage road must NOT be promoted');
  assert.equal(frontage.isBridge, false);
  assert.equal(res.promotedJunctionIds.has('j_graze'), false, 'edge-grazing junction must NOT be promoted');
  assert.equal(Boolean(grazingJ.isBridgeDeck), false);
});

test('buildOverpassAbutmentsForTrenchExperimental skips non-overpass viaducts, overly tall decks, and border-crossing spans', () => {
  const tileSizeM = 200;
  const graded = makeFlatGrid(tileSizeM, 4, 93.0);
  const depMap = makeWorldDepMap(9501, [-100, 100], [0, 0], [93, 93], 4.0);

  // Regular elevated viaduct (isBridge=true, isTrenchOverpass=false/undefined) -> MUST be skipped
  const viaduct = makeStraightDepressedProfile(9502, -25, 25, 0, 4.5, 1, 21, () => 0, 108);
  for (let i = 0; i < viaduct.count; i++) {
    const tmp = viaduct.xs[i];
    (viaduct.xs as Float32Array)[i] = viaduct.zs[i];
    (viaduct.zs as Float32Array)[i] = tmp;
  }
  viaduct.isBridge = true;

  // Promoted overpass near the east tile border (x = 98) whose 7 m wide wall would cross x = 100 -> MUST be skipped
  const borderOverpass = makeStraightDepressedProfile(9503, -25, 25, 0, 3.5, 1, 21, () => 0, 100);
  for (let i = 0; i < borderOverpass.count; i++) {
    const tmp = borderOverpass.xs[i];
    (borderOverpass.xs as Float32Array)[i] = 98;
    (borderOverpass.zs as Float32Array)[i] = tmp;
  }
  borderOverpass.isBridge = true;
  borderOverpass.isTrenchOverpass = true;

  // Promoted overpass that is way too tall (> 10.5 m) -> MUST be skipped
  const tallOverpass = makeStraightDepressedProfile(9504, -25, 25, 0, 3.5, 1, 21, () => 0, 112);
  for (let i = 0; i < tallOverpass.count; i++) {
    const tmp = tallOverpass.xs[i];
    (tallOverpass.xs as Float32Array)[i] = -30;
    (tallOverpass.zs as Float32Array)[i] = tmp;
  }
  tallOverpass.isBridge = true;
  tallOverpass.isTrenchOverpass = true;

  const specs = buildOverpassAbutmentsForTrenchExperimental({
    profiles: [viaduct, borderOverpass, tallOverpass],
    depressedProfiles: new Set<number>(),
    junctions: [],
    worldDepressedEdgesByOsm: depMap,
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM,
    gradedGrid: graded,
    sampleHeightY: sampleConstGrid,
    deckThicknessM: 1.0,
    sidewalkWidthM: 2.0,
  });

  assert.equal(specs.length, 0, `expected 0 abutments for viaduct/border/tall overpasses, got ${specs.length}`);
});

test('collectDepressedTrenchContainmentPolylines + lowerTerrainUnderFinalSurfaces keep upper terrace intact and trenchReferenceGrid preserves wall tops', () => {
  const tileSizeM = 64;
  const spacingM = 4;
  const rawGrid = makeFlatGrid(tileSizeM, spacingM, 100);
  const preLowerGraded = makeFlatGrid(tileSizeM, spacingM, 100);
  const sps = rawGrid.samplesPerSide;
  const half = tileSizeM * 0.5;

  // Depressed road along z = 0 at y = 93 (-7 m below flat 100 m terrain)
  const depProf = makeStraightDepressedProfile(9601, -30, 30, 0, 3.5, 1, 31, () => 7.0, 100);
  const walls = buildTrenchRetainingWalls({
    profiles: [depProf],
    depressedProfiles: new Set([0]),
    rawGrid,
    tileSizeM,
    sampleRawHeightY: sampleConstGrid,
    sidewalkWidthM: 2.0,
    footBuryM: 1.0,
    minLengthM: 8.0,
  });
  assert.equal(walls.length, 2, 'expected north and south trench walls');

  const containment = collectDepressedTrenchContainmentPolylines({
    profiles: [depProf],
    depressedProfiles: new Set([0]),
    rawHeightsY: rawGrid.heightsY,
    srcN: sps,
    tileSizeM,
    spacingM,
    sidewalkWidthM: 2.0,
    minDepthM: 2.0,
  });
  assert.equal(containment.length, 2, 'expected continuous containment barrier on both sides');

  // Depressed trench carriageway floor at y = 93.0 (z in [-3.5, 3.5])
  const trenchRoad = makeFlatUpwardQuad(-24, -3.5, 24, 3.5, 93.0);
  // Grade-level road / terrace at y = 100.0 north of the trench (z in [-14, -6])
  const upperRoad = makeFlatUpwardQuad(-20, -14, 20, -6, 100.0);
  const roads: RawNonIndexedGeometryData = {
    positions: new Float32Array([...trenchRoad.positions, ...upperRoad.positions]),
    normals: new Float32Array([...trenchRoad.normals!, ...upperRoad.normals!]),
    uvs: new Float32Array([...trenchRoad.uvs, ...upperRoad.uvs]),
    colors: new Float32Array([...trenchRoad.colors!, ...upperRoad.colors!]),
  };

  // Even without retaining wall meshes passed in, containment + upper-terrace protection must hold
  const res = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: rawGrid.heightsY,
    gradedHeightsY: new Float32Array(preLowerGraded.heightsY),
    srcN: sps,
    tileSizeM,
    spacingM,
    roads,
    wallPolylines: [],
    extraWallPolylines: containment,
  });

  const idxAt = (x: number, z: number) =>
    Math.round((z + half) / spacingM) * sps + Math.round((x + half) / spacingM);

  // Trench floor at (0, 0) must be excavated below 93.0 - clearance
  assert.ok(
    res.heightsY[idxAt(0, 0)] <= 93.0 - TERRAIN_SURFACE_CLEARANCE_M + 1e-4,
    `expected trench floor <= ${(93.0 - TERRAIN_SURFACE_CLEARANCE_M).toFixed(3)}, got ${res.heightsY[idxAt(0, 0)].toFixed(3)}`
  );
  // Grade-level terrace under upperRoad at (0, -8) and (0, -12) must remain at 100.0 (not collapse -7 m)
  assert.ok(
    res.heightsY[idxAt(0, -8)] >= 99.9,
    `expected upper terrace at (0,-8) intact near 100.0, got ${res.heightsY[idxAt(0, -8)].toFixed(3)}`
  );
  assert.ok(
    res.heightsY[idxAt(0, -12)] >= 99.9,
    `expected upper terrace at (0,-12) intact near 100.0, got ${res.heightsY[idxAt(0, -12)].toFixed(3)}`
  );

  // Simulate post-lowering terrain collapsed down to 95.5 right behind the trench walls
  const collapsedGrid = makeFlatGrid(tileSizeM, spacingM, 95.5);
  const sampleBilinear = (g: DecodedHeightGrid, ts: number, lx: number, lz: number) => {
    const h = ts * 0.5;
    const sp = ts / (g.samplesPerSide - 1);
    const c = Math.max(0, Math.min(g.samplesPerSide - 1, Math.round((lx + h) / sp)));
    const r = Math.max(0, Math.min(g.samplesPerSide - 1, Math.round((lz + h) / sp)));
    return g.heightsY[r * g.samplesPerSide + c];
  };
  const reconciled = reconcileCutWallsWithGradedTerrain(
    walls,
    collapsedGrid,
    tileSizeM,
    sampleBilinear,
    1.0,
    8.0,
    preLowerGraded
  );
  assert.equal(reconciled.length, 2, 'trench walls must remain intact against pre-lowering reference grid');
  for (const w of reconciled) {
    for (let i = 0; i < w.yTops.length; i++) {
      assert.ok(
        w.yTops[i] >= 100.0,
        `expected trench wall top preserved >= 100.0 using trenchReferenceGrid, got ${w.yTops[i].toFixed(3)}`
      );
    }
  }
});

test('resolveTrafficSignalElevationY anchors signal to matching road level instead of trench floor or high viaduct', () => {
  const tileSizeM = 64;
  const rawGrid = makeFlatGrid(tileSizeM, 4, 186.8);
  const trench = makeStraightDepressedProfile(9701, -20, 20, 4, 3.5, 1, 21, () => 6.6, 186.8);
  const upperRoad = makeStraightDepressedProfile(9702, -20, 20, -4, 3.5, 1, 21, () => -0.2, 186.8);
  const viaduct = makeStraightDepressedProfile(9703, -20, 20, 0, 3.5, 1, 21, () => -6.5, 186.8);
  viaduct.isBridge = true;

  // Signal near (0, -1) with raw OSM y = 186.8 above excavated trench terrain y = 180.3
  const ySolved = resolveTrafficSignalElevationY(0, -1, 1868, 180.3, tileSizeM, {
    roadProfiles: [trench, upperRoad, viaduct],
    rawGrid,
    sidewalkWidthM: 2.0,
  });
  assert.ok(Math.abs(ySolved - 187.0) < 0.05, `expected signal at upper road ~187.0, got ${ySolved.toFixed(3)}`);

  // If only trench + high viaduct exist (no matching road near 186.8), never jump onto viaduct
  const yNoViaduct = resolveTrafficSignalElevationY(0, -1, 1868, 180.3, tileSizeM, {
    roadProfiles: [trench, viaduct],
    rawGrid,
    sidewalkWidthM: 2.0,
  });
  assert.equal(yNoViaduct, 180.3, 'must not lift ground signal onto high viaduct');

  // If graded terrain already matches the upper road within 0.35 m, keep gradedY unchanged
  const yFlush = resolveTrafficSignalElevationY(0, -1, 1868, 186.8, tileSizeM, {
    roadProfiles: [upperRoad],
    rawGrid,
    sidewalkWidthM: 2.0,
  });
  assert.equal(yFlush, 186.8, 'must keep gradedY when terrain already matches road');
});

test('lowerJunctionsForDepressedRampsExperimental locks leftYs/rightYs to tilted plane even when centerline residual is 0', () => {
  // 3 non-collinear depressed legs meeting at an all-depressed junction (like j_99325):
  // the fitted plane passes EXACTLY through all 3 leg centers (residual = 0) while tilting
  // cross-wise in Z (~3% slope -> ±10.5 cm across a 7 m road width).
  const halfW = 3.5;
  const makeLegProf = (
    osmId: number,
    ax: number,
    az: number,
    bx: number,
    bz: number,
    ay: number,
    by: number
  ): ConformedRoadProfile => {
    const n = 11;
    const xs = new Float32Array(n);
    const zs = new Float32Array(n);
    const ys = new Float32Array(n);
    const leftYs = new Float32Array(n);
    const rightYs = new Float32Array(n);
    const dists = new Float32Array(n);
    const nxs = new Float32Array(n);
    const nzs = new Float32Array(n);
    const total = Math.hypot(bx - ax, bz - az);
    const nx = -(bz - az) / total;
    const nz = (bx - ax) / total;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      xs[i] = ax + (bx - ax) * t;
      zs[i] = az + (bz - az) * t;
      const y = ay + (by - ay) * t;
      ys[i] = y;
      leftYs[i] = y; // flat cross-section initially
      rightYs[i] = y;
      dists[i] = total * t;
      nxs[i] = nx;
      nzs[i] = nz;
    }
    return {
      road: {
        osmId,
        roadClass: 1,
        widthM: halfW * 2,
        oneway: 1,
        name: `dep_${osmId}`,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [],
      },
      count: n,
      xs,
      zs,
      ys,
      leftYs,
      rightYs,
      dists,
      nxs,
      nzs,
      halfW,
      isBridge: false,
    } as unknown as ConformedRoadProfile;
  };

  // True tilted plane: y(x, z) = 180.0 - 0.08 * x - 0.03 * z
  const planeY = (x: number, z: number) => 180.0 - 0.08 * x - 0.03 * z;

  const p0 = makeLegProf(1001, -30, 0, -6, 0, planeY(-30, 0), planeY(-6, 0)); // ends at (-6, 0)
  const p1 = makeLegProf(1002, 6, 0, 30, 0, planeY(6, 0), planeY(30, 0)); // starts at (6, 0)
  const p2 = makeLegProf(1003, 0, -7, 0, -30, planeY(0, -7), planeY(0, -30)); // starts at (0, -7)

  const mkLeg = (cx: number, cz: number, dx: number, dz: number) => {
    const rx = -dz;
    const rz = dx;
    return {
      cutX: cx,
      cutZ: cz,
      dirX: dx,
      dirZ: dz,
      leftX: cx - rx * halfW,
      leftZ: cz - rz * halfW,
      rightX: cx + rx * halfW,
      rightZ: cz + rz * halfW,
      widthM: halfW * 2,
    };
  };

  const leg0 = mkLeg(-6, 0, -1, 0);
  const leg1 = mkLeg(6, 0, 1, 0);
  const leg2 = mkLeg(0, -7, 0, -1);

  const junction = {
    id: 'j_dep_tilted',
    centerX: 0,
    centerZ: -2,
    surfaceY: 187.0, // raw at-grade height before lowering
    planeSlopeX: 0,
    planeSlopeZ: 0,
    legs: [leg0, leg1, leg2],
  } as unknown as ComputedJunction;

  const bindings = [
    { endJunction: junction, endLeg: leg0, endVirtualDistM: 0 },
    { startJunction: junction, startLeg: leg1, startVirtualDistM: 0 },
    { startJunction: junction, startLeg: leg2, startVirtualDistM: 0 },
  ] as unknown as ProfileEndpointBinding[];

  const res = lowerJunctionsForDepressedRampsExperimental(
    [p0, p1, p2],
    bindings,
    [junction],
    new Set([0, 1, 2]),
    0,
    0,
    () => {}
  );

  assert.equal(res.loweredJunctionIds.has('j_dep_tilted'), true);

  // Verify every leg's leftYs and rightYs match the fitted tilted junction plane within 1 mm
  const checks = [
    { prof: p0, atStart: false, leg: leg0, endIdx: p0.count - 1 },
    { prof: p1, atStart: true, leg: leg1, endIdx: 0 },
    { prof: p2, atStart: true, leg: leg2, endIdx: 0 },
  ];
  for (const c of checks) {
    const tL = evalJunctionSurfaceY(
      junction,
      c.atStart ? c.leg.rightX : c.leg.leftX,
      c.atStart ? c.leg.rightZ : c.leg.leftZ
    );
    const tR = evalJunctionSurfaceY(
      junction,
      c.atStart ? c.leg.leftX : c.leg.rightX,
      c.atStart ? c.leg.leftZ : c.leg.rightZ
    );
    assert.ok(
      Math.abs(c.prof.leftYs[c.endIdx] - tL) < 0.001,
      `osm ${c.prof.road.osmId} leftY=${c.prof.leftYs[c.endIdx].toFixed(4)} expected ${tL.toFixed(4)}`
    );
    assert.ok(
      Math.abs(c.prof.rightYs[c.endIdx] - tR) < 0.001,
      `osm ${c.prof.road.osmId} rightY=${c.prof.rightYs[c.endIdx].toFixed(4)} expected ${tR.toFixed(4)}`
    );
  }
  // Confirm p0 and p1 truly tilted by ~±10.5 cm across their 7 m width
  assert.ok(
    Math.abs(p1.leftYs[0] - p1.rightYs[0]) > 0.15,
    `expected cross-slope > 15 cm across 7 m width, got ${Math.abs(p1.leftYs[0] - p1.rightYs[0]).toFixed(3)} m`
  );
});


