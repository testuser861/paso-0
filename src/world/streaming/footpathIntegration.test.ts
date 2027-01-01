import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRIDGE_SIDEWALK_MIN_PROMENADE_M,
  computeFootpathSidewalkIntegration,
} from './experimental/andenes';
import {
  BRIDGE_SIDEWALK_WIDTH_M,
  SIDEWALK_CURB_HEIGHT_M,
  SIDEWALK_WIDTH_M,
} from './geometry/common';
import { sampleLocalTileHeightY } from './geometry/terrain';
import { pointInPolyXZ } from './geometry/terrainGrading';
import { buildRoadAndTunnelData } from './geometry/roadsAndJunctions';
import type { ConformedRoadProfile } from './aburraGeometry';
import type { DecodedHeightGrid, RenderRoad } from './types';

function makeFlatGrid(y = 445): DecodedHeightGrid {
  const n = 5;
  const heightsY = new Float32Array(n * n).fill(y);
  const heightsDm = new Int16Array(n * n).fill(Math.round(y * 10));
  return {
    samplesPerSide: n,
    heightsY,
    heightsDm,
    heightBase: y,
    minGameY: y,
    maxGameY: y,
  };
}

function makeStraightProfile(
  osmId: number,
  roadClass: number,
  widthM: number,
  isBridge: boolean,
  xsArr: number[],
  zsArr: number[],
  ysArr: number[]
): ConformedRoadProfile {
  const count = xsArr.length;
  const halfW = widthM * 0.5;
  const xs = Float32Array.from(xsArr);
  const zs = Float32Array.from(zsArr);
  const ys = Float32Array.from(ysArr);
  const leftYs = Float32Array.from(ysArr);
  const rightYs = Float32Array.from(ysArr);
  const perpX = new Float32Array(count);
  const perpZ = new Float32Array(count);
  const lOffX = new Float32Array(count);
  const lOffZ = new Float32Array(count);
  const rOffX = new Float32Array(count);
  const rOffZ = new Float32Array(count);
  const dists = new Float32Array(count);
  const nxs = new Float32Array(count);
  const nys = new Float32Array(count).fill(1);
  const nzs = new Float32Array(count);

  let d = 0;
  for (let i = 0; i < count; i++) {
    if (i > 0) d += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    dists[i] = d;
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(count - 1, i + 1);
    const dx = xs[i1] - xs[i0];
    const dz = zs[i1] - zs[i0];
    const len = Math.hypot(dx, dz) || 1;
    // Left perpendicular matching roadsAndJunctions convention: (+perpX, +perpZ) = (dz/len, -dx/len) or (-dz, dx)
    const px = dz / len;
    const pz = -dx / len;
    perpX[i] = px;
    perpZ[i] = pz;
    lOffX[i] = px * halfW;
    lOffZ[i] = pz * halfW;
    rOffX[i] = -px * halfW;
    rOffZ[i] = -pz * halfW;
  }

  const ptsDm: number[] = [];
  for (let i = 0; i < count; i++) ptsDm.push(Math.round(xs[i] * 10), Math.round(zs[i] * 10));

  const road: RenderRoad = {
    osmId,
    name: `road_${osmId}`,
    roadClass,
    widthM,
    oneway: 0,
    bridge: isBridge,
    tunnel: false,
    ptsDm,
  } as RenderRoad;

  return {
    road,
    isBridge,
    halfW,
    count,
    xs,
    zs,
    ys,
    leftYs,
    rightYs,
    perpX,
    perpZ,
    lOffX,
    lOffZ,
    rOffX,
    rOffZ,
    dists,
    nxs,
    nys,
    nzs,
  } as ConformedRoadProfile;
}

test('floating footpath bridge parallel above vehicular bridge is suppressed and widens bridge promenade', () => {
  const grid = makeFlatGrid(445);
  // Vehicular bridge along X from -20 to +20 at z = 0, width 8 m (north edge at z = -4)
  const vehBridge = makeStraightProfile(1001, 2, 8.0, true, [-20, 0, 20], [0, 0, 0], [445, 445, 445]);
  // Floating footpath bridge directly beside/above north edge at z = -4.5, rising to +4 m
  const fpBridge = makeStraightProfile(1002, 5, 3.0, true, [-20, 0, 20], [-4.5, -4.5, -4.5], [449, 447, 445.5]);

  const res = computeFootpathSidewalkIntegration(
    [vehBridge, fpBridge],
    grid,
    500,
    [],
    [],
    [],
    null,
    sampleLocalTileHeightY,
    pointInPolyXZ,
    SIDEWALK_WIDTH_M,
    SIDEWALK_CURB_HEIGHT_M,
    BRIDGE_SIDEWALK_WIDTH_M
  );

  assert.ok(res.absorbedFootpathBridgeProfiles.has(1), 'Floating footpath bridge should be absorbed');
  const widenedLeft = res.leftBridgeSwWByProfile.get(0);
  assert.ok(widenedLeft, 'Vehicular bridge north/left sidewalk should be widened');
  assert.ok(
    widenedLeft[0] >= BRIDGE_SIDEWALK_MIN_PROMENADE_M - 1e-4,
    `Expected promenade >= ${BRIDGE_SIDEWALK_MIN_PROMENADE_M}m, got ${widenedLeft[0]}`
  );
  assert.equal(res.rightBridgeSwWByProfile.get(0), undefined, 'Opposite bridge side stays standard width');

  const built = buildRoadAndTunnelData(
    [vehBridge.road, fpBridge.road],
    grid,
    500,
    [vehBridge, fpBridge],
    grid,
    undefined,
    undefined,
    null,
    [],
    [],
    null,
    null,
    true
  );

  // Confirm no floating bridge triangles above y = 446.5 remain in bridges layer
  const bp = built.bridges?.positions ?? new Float32Array();
  let maxBridgeY = -Infinity;
  for (let i = 1; i < bp.length; i += 3) if (bp[i] > maxBridgeY) maxBridgeY = bp[i];
  assert.ok(maxBridgeY < 446.5, `Expected floating footpath bridge removed, maxBridgeY=${maxBridgeY}`);
});

test('standalone pedestrian bridge far from vehicular roads is preserved untouched', () => {
  const grid = makeFlatGrid(445);
  const vehBridge = makeStraightProfile(2001, 2, 8.0, true, [-20, 0, 20], [0, 0, 0], [445, 445, 445]);
  // Standalone pedestrian bridge 12 m away (curbDist = 8 m >> 3.0 m threshold)
  const standaloneFpBridge = makeStraightProfile(2002, 5, 3.0, true, [-20, 0, 20], [-12, -12, -12], [450, 450, 450]);

  const res = computeFootpathSidewalkIntegration(
    [vehBridge, standaloneFpBridge],
    grid,
    500,
    [],
    [],
    [],
    null,
    sampleLocalTileHeightY,
    pointInPolyXZ,
    SIDEWALK_WIDTH_M,
    SIDEWALK_CURB_HEIGHT_M,
    BRIDGE_SIDEWALK_WIDTH_M
  );

  assert.equal(res.absorbedFootpathBridgeProfiles.size, 0, 'Standalone pedestrian bridge must stay preserved');
  assert.equal(res.leftBridgeSwWByProfile.size, 0);
  assert.equal(res.rightBridgeSwWByProfile.size, 0);
});

test('at-grade footpath hugging curb is absorbed while building-separated footpath is preserved', () => {
  const grid = makeFlatGrid(445);
  const street = makeStraightProfile(3001, 2, 8.0, false, [-20, 0, 20], [0, 0, 0], [445, 445, 445]);
  // Footpath sitting just centimeters beside the 2.0 m sidewalk outer edge (curbDist = 3.7 m, edgeGap = 0.2 m)
  const huggingFp = makeStraightProfile(3002, 5, 3.0, false, [-20, 0, 20], [-7.7, -7.7, -7.7], [445, 445, 445]);
  // Parallel footpath separated by a building strip right between curb and footpath
  const sepFp = makeStraightProfile(3003, 5, 3.0, false, [-20, 0, 20], [7.7, 7.7, 7.7], [445, 445, 445]);

  const res = computeFootpathSidewalkIntegration(
    [street, huggingFp, sepFp],
    grid,
    500,
    [],
    [],
    [
      {
        osmId: 9999,
        heightM: 10,
        polyDm: [-200, 42, 200, 42, 200, 68, -200, 68],
      } as any,
    ],
    null,
    sampleLocalTileHeightY,
    pointInPolyXZ,
    SIDEWALK_WIDTH_M,
    SIDEWALK_CURB_HEIGHT_M,
    BRIDGE_SIDEWALK_WIDTH_M
  );

  const hugSkip = res.skipFootpathSegByProfile.get(1);
  assert.ok(hugSkip && hugSkip[0] === 1 && hugSkip[1] === 1, 'Curb-hugging footpath should be absorbed');
  assert.equal(res.skipFootpathSegByProfile.get(2), undefined, 'Building-separated footpath must be preserved');
});
