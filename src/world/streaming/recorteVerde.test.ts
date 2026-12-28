import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGreenClipObstacleIndex,
  clipCorridorGrassMedianQuad,
  clipGreenTriangleByBand,
  isWithinGreenClipBand,
} from './experimental/recorteVerde';
import {
  buildWallEdgeMasks,
  collectOverpassAndClosingWallPolylines,
  lowerTerrainUnderFinalSurfaces,
} from './experimental/terrenoPlanta';
import type { ConformedRoadProfile, RawNonIndexedGeometryData } from './aburraGeometry';
import {
  detectAndHarmonizeRoadCorridors,
  rebuildCorridorMediansFromFinalProfiles,
  type CorridorMedianQuad,
} from './roadCorridors';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function makeFlatQuadGeom(
  x0: number, z0: number, x1: number, z1: number, y: number
): RawNonIndexedGeometryData {
  return {
    positions: new Float32Array([
      x0, y, z0, x0, y, z1, x1, y, z1,
      x0, y, z0, x1, y, z1, x1, y, z0,
    ]),
    normals: new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0,
    ]),
    uvs: new Float32Array(12),
    colors: new Float32Array(18).fill(1),
  };
}

function areaOfPolys(polys: Array<{ outer: Array<{ x: number; z: number }>; holes: Array<Array<{ x: number; z: number }>> }>): number {
  const ringArea = (pts: Array<{ x: number; z: number }>) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      s += a.x * b.z - b.x * a.z;
    }
    return Math.abs(s) * 0.5;
  };
  let total = 0;
  for (const p of polys) {
    total += ringArea(p.outer);
    for (const h of p.holes) total -= ringArea(h);
  }
  return total;
}

test('isWithinGreenClipBand clips same-level obstacles and preserves ground under high viaducts', () => {
  // Same-level bridge deck
  assert.equal(isWithinGreenClipBand(186.2, 186.5, 186.0, 186.3, true), true);
  // Grass passing 7 m below high viaduct
  assert.equal(isWithinGreenClipBand(179.0, 179.5, 186.5, 187.0, true), false);
  // Ground sidewalk slightly above terrain-conformed grass
  assert.equal(isWithinGreenClipBand(185.4, 185.5, 185.8, 185.9, false), true);
  // Ground embankment 6 m above deep road
  assert.equal(isWithinGreenClipBand(186.0, 186.5, 179.5, 180.0, false), false);
});

test('clipGreenTriangleByBand removes overlap with same-level bridge/road and keeps park under viaduct', () => {
  const lowBridge = makeFlatQuadGeom(2, -2, 6, 6, 10.0);
  const highViaduct = makeFlatQuadGeom(2, -2, 6, 6, 20.0);

  const idxLow = buildGreenClipObstacleIndex([{ geom: lowBridge, isBridge: true }]);
  const clippedLow = clipGreenTriangleByBand(0, 10.2, 0, 10, 10.2, 0, 0, 10.2, 10, idxLow);
  assert.ok(clippedLow !== null);
  assert.ok(areaOfPolys(clippedLow) < 50 - 5, `expected overlap clipped, got area ${areaOfPolys(clippedLow)}`);

  const idxHigh = buildGreenClipObstacleIndex([{ geom: highViaduct, isBridge: true }]);
  const clippedHigh = clipGreenTriangleByBand(0, 10.2, 0, 10, 10.2, 0, 0, 10.2, 10, idxHigh);
  assert.equal(clippedHigh, null, 'park 10 m below high viaduct must stay untouched');
});

test('clipGreenTriangleByBand removes kind=2 grass hovering inside open-cut trench void', () => {
  const idx = buildGreenClipObstacleIndex(
    [],
    [{ ax: -10, az: 0, ay: 179.0, bx: 10, bz: 0, by: 179.0, halfW: 3.5 }]
  );
  // Inside trench void at ground level (186.5 m, 7.5 m above trench road at 179 m)
  const resClip = clipGreenTriangleByBand(-5, 186.5, -5, 5, 186.5, -5, 0, 186.5, 5, idx, { clipTrenchVoid: true });
  assert.ok(resClip !== null);
  assert.ok(areaOfPolys(resClip) < 50 - 15);
  // Outside trench void (clipTrenchVoid = false) stays untouched
  const resKeep = clipGreenTriangleByBand(-5, 186.5, -5, 5, 186.5, -5, 0, 186.5, 5, idx, { clipTrenchVoid: false });
  assert.equal(resKeep, null);
});

test('clipCorridorGrassMedianQuad removes pre-bridge median overlapping bridge deck and depressed trench', () => {
  const bridge = makeFlatQuadGeom(-10, -2, 10, 2, 186.35);
  const idx = buildGreenClipObstacleIndex(
    [{ geom: bridge, isBridge: true }],
    [{ ax: -10, az: 10, ay: 179.0, bx: 10, bz: 10, by: 179.0, halfW: 4.0 }]
  );

  // Median floating right on top of the bridge deck (+0.25 m)
  const onBridge: CorridorMedianQuad = {
    kind: 'grass',
    x0: -6, y0: 186.6, z0: -1.5,
    x1: 6, y1: 186.6, z1: -1.5,
    x2: 6, y2: 186.6, z2: 1.5,
    x3: -6, y3: 186.6, z3: 1.5,
    nx: 0, ny: 1, nz: 0,
  };
  const rBridge = clipCorridorGrassMedianQuad(onBridge, idx);
  assert.ok(rBridge !== null);
  assert.equal(rBridge.length, 0);

  // Median hovering over an open-cut trench road
  const overTrench: CorridorMedianQuad = {
    kind: 'grass',
    x0: -6, y0: 186.6, z0: 8.5,
    x1: 6, y1: 186.6, z1: 8.5,
    x2: 6, y2: 186.6, z2: 11.5,
    x3: -6, y3: 186.6, z3: 11.5,
    nx: 0, ny: 1, nz: 0,
  };
  const rTrench = clipCorridorGrassMedianQuad(overTrench, idx);
  assert.ok(rTrench !== null);
  assert.equal(rTrench.length, 0);

  // Legitimate grass median on open ground between parallel carriageways stays intact
  const validMedian: CorridorMedianQuad = {
    kind: 'grass',
    x0: -6, y0: 186.6, z0: -20,
    x1: 6, y1: 186.6, z1: -20,
    x2: 6, y2: 186.6, z2: -17,
    x3: -6, y3: 186.6, z3: -17,
    nx: 0, ny: 1, nz: 0,
  };
  assert.equal(clipCorridorGrassMedianQuad(validMedian, idx), null);
});

test('collectOverpassAndClosingWallPolylines extracts outer/hole cut edges and abutment wings', () => {
  const lines = collectOverpassAndClosingWallPolylines(
    [
      {
        polyX: [0, 4, 4, 0],
        polyZ: [0, 0, 4, 4],
        polyEdgeIsLeg: [false, true, false, false],
        polyEdgeIsCutOverLowerRoad: [true, true, false, false],
        clippedHoles: [{ x: [1, 2, 2, 1], z: [1, 1, 2, 2] }],
        cutOverLowerRoadHoleEdges: [[true, false, false, false]],
      },
    ],
    [
      { x: 10, z: 0, tx: 1, tz: 0, nx: 0, nz: 1, halfSpanM: 3.0, wingLenM: 1.5 },
    ]
  );
  // 1 outer non-leg cut edge + 1 hole cut edge + 1 main abutment span + 2 wing walls = 5
  assert.equal(lines.length, 5);
});

test('lowerTerrainUnderFinalSurfaces blocks downward relaxation across extraWallPolylines (abutment/closing walls)', () => {
  const srcN = 7;
  const tileSizeM = 24;
  const spacingM = 4;
  // Grid coords: -12, -8, -4, 0, 4, 8, 12
  const raw = new Float32Array(srcN * srcN).fill(10);
  const graded = new Float32Array(raw);
  // Depressed road at y=3 strictly inside z in [-12..-4.5] (touches r=0..2 only, NOT r=3)
  const depRoad = makeFlatQuadGeom(-4, -12, 4, -4.5, 3.0);
  // Extra wall along z = -2 separating depressed trench (r<=2, z<=-4) from ground side (r>=3, z>=0)
  const extraWallPolylines = [{ xs: [-8, 8], zs: [-2, -2] }];

  const masks = buildWallEdgeMasks(null, srcN, tileSizeM, spacingM, extraWallPolylines);
  assert.ok(masks !== null);
  assert.ok(masks.vert.some((v) => v === 1), 'closing wall must stamp vertical grid edge mask');

  const withWall = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: raw,
    gradedHeightsY: graded,
    srcN,
    tileSizeM,
    spacingM,
    roads: depRoad,
    extraWallPolylines,
  });
  const withoutWall = lowerTerrainUnderFinalSurfaces({
    rawHeightsY: raw,
    gradedHeightsY: graded,
    srcN,
    tileSizeM,
    spacingM,
    roads: depRoad,
  });

  // Interior vertex at (x=0, z=-4) -> r=2, c=3 (inside depressed trench)
  const idxTrench = 2 * srcN + 3;
  // Interior vertex at (x=0, z=0) -> r=3, c=3 (ground side just south of wall at z=-2)
  const idxGround = 3 * srcN + 3;

  assert.ok(withWall.heightsY[idxTrench] <= 3.0 - 0.055 + 1e-4, 'trench interior lowers cleanly under road');
  assert.equal(withWall.heightsY[idxGround], 10.0, 'ground vertex behind closing wall stays intact (no wedge)');
  assert.ok(withoutWall.heightsY[idxGround] < 10.0, 'without wall mask, relaxation drags ground vertex down');
});

function makeParallelProfile(osmId: number, z: number, y: number, halfW = 3.5): ConformedRoadProfile {
  const n = 11;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const ys = new Float32Array(n);
  const leftYs = new Float32Array(n);
  const rightYs = new Float32Array(n);
  const dists = new Float32Array(n);
  const lOffX = new Float32Array(n);
  const lOffZ = new Float32Array(n);
  const rOffX = new Float32Array(n);
  const rOffZ = new Float32Array(n);
  const perpX = new Float32Array(n);
  const perpZ = new Float32Array(n);
  const nxs = new Float32Array(n);
  const nys = new Float32Array(n);
  const nzs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = -25 + i * 5;
    zs[i] = z;
    ys[i] = y;
    leftYs[i] = y;
    rightYs[i] = y;
    dists[i] = i * 5;
    lOffZ[i] = -halfW;
    rOffZ[i] = halfW;
    perpZ[i] = -1;
    nys[i] = 1;
  }
  return {
    road: {
      osmId,
      roadClass: 1,
      widthM: halfW * 2,
      oneway: 1,
      name: `way-${osmId}`,
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm: new Int32Array(0),
    },
    isBridge: false,
    halfW,
    yOff: 0,
    count: n,
    xs,
    zs,
    ys,
    leftYs,
    rightYs,
    dists,
    lOffX,
    lOffZ,
    rOffX,
    rOffZ,
    perpX,
    perpZ,
    nxs,
    nys,
    nzs,
  } as unknown as ConformedRoadProfile;
}

test('rebuildCorridorMediansFromFinalProfiles tracks depressed trenches and suppresses split-grade/bridge quads (classic unchanged)', () => {
  const sample192 = () => 192.0;
  const noop = () => {};

  // Classic mode: unchanged behavior and no validatedRuns stored
  const classicA = makeParallelProfile(101, -5.5, 192.0);
  const classicB = makeParallelProfile(102, 5.5, 192.0);
  const classicCorr = detectAndHarmonizeRoadCorridors([classicA, classicB], sample192, noop, 500, 20, false);
  assert.ok(classicCorr.medians.length > 0);
  assert.equal(classicCorr.validatedRuns, undefined);
  assert.ok(classicCorr.medians.every((q) => Math.abs(q.y0 - (192.0 - 0.015)) < 1e-3));

  // Experimental mode: both carriageways initially ~192 m, then lowered to ~183 m
  const expA = makeParallelProfile(201, -5.5, 192.0);
  const expB = makeParallelProfile(202, 5.5, 192.0);
  const expCorr = detectAndHarmonizeRoadCorridors([expA, expB], sample192, noop, 500, 20, true, sample192);
  assert.ok(expCorr.medians.length > 0);
  assert.ok(expCorr.validatedRuns && expCorr.validatedRuns.length > 0);

  // Twin trench depression to 183 m: rebuilt medians follow 183 m (none left floating > 188 m)
  expA.ys.fill(183.0); expA.leftYs.fill(183.0); expA.rightYs.fill(183.0);
  expB.ys.fill(183.0); expB.leftYs.fill(183.0); expB.rightYs.fill(183.0);
  const lowered = rebuildCorridorMediansFromFinalProfiles(expCorr, [expA, expB]);
  assert.ok(lowered.length > 0);
  assert.ok(lowered.every((q) => Math.max(q.y0, q.y1, q.y2, q.y3) < 188.0));
  assert.ok(lowered.every((q) => Math.abs(q.y0 - (183.0 - 0.015)) < 1e-3));

  // Split-grade (one depressed to 183 m, other stays 192 m): median suppressed
  expB.ys.fill(192.0); expB.leftYs.fill(192.0); expB.rightYs.fill(192.0);
  assert.equal(rebuildCorridorMediansFromFinalProfiles(expCorr, [expA, expB]).length, 0);

  // Bridge conversion at equal height: median suppressed
  expB.ys.fill(183.0); expB.leftYs.fill(183.0); expB.rightYs.fill(183.0);
  expA.isBridge = true;
  assert.equal(rebuildCorridorMediansFromFinalProfiles(expCorr, [expA, expB]).length, 0);
});
