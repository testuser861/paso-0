import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAndenesFromPlanta,
  createSymmetricBorderSeamFieldY,
  type AndenesPlantaProfile,
} from './experimental/andenesPlanta';
import { buildBridgeApproachSidewalkWidthMulFn } from './experimental/andenes';
import type { RenderRoad, TileData } from './types';
import type { ComputedJunction } from './roadJunctions';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function makeStraightProfile(
  osmId: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfW: number,
  roadClass: number,
  yA = 10,
  yB = 10,
  isBridge = false
): AndenesPlantaProfile {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  const px = (-dz / len) * halfW;
  const pz = (dx / len) * halfW;
  const road: RenderRoad = {
    osmId,
    name: '',
    roadClass,
    widthM: halfW * 2,
    oneway: 0,
    bridge: isBridge,
    tunnel: false,
    layer: isBridge ? 1 : 0,
    ptsDm: [Math.round(ax * 10), Math.round(az * 10), Math.round(bx * 10), Math.round(bz * 10)],
  };
  return {
    road,
    isBridge,
    halfW,
    count: 2,
    xs: new Float32Array([ax, bx]),
    zs: new Float32Array([az, bz]),
    lOffX: new Float32Array([px, px]),
    lOffZ: new Float32Array([pz, pz]),
    rOffX: new Float32Array([-px, -px]),
    rOffZ: new Float32Array([-pz, -pz]),
    leftYs: new Float32Array([yA, yB]),
    rightYs: new Float32Array([yA, yB]),
  };
}

function pointInAxisRect(x: number, z: number, minX: number, maxX: number, minZ: number, maxZ: number, inset = 0): boolean {
  return x > minX + inset && x < maxX - inset && z > minZ + inset && z < maxZ - inset;
}

function checkNoOverlapWithRects(
  geom: { positions: Float32Array; normals: Float32Array },
  rects: Array<[number, number, number, number]>,
  inset = 0.04
): void {
  const { positions: p, normals: n } = geom;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.5) continue;
    const ax = p[i], az = p[i + 2];
    const bx = p[i + 3], bz = p[i + 5];
    const cx = p[i + 6], cz = p[i + 8];
    const samples: Array<[number, number]> = [
      [(ax + bx + cx) / 3, (az + bz + cz) / 3],
      [0.6 * ax + 0.2 * bx + 0.2 * cx, 0.6 * az + 0.2 * bz + 0.2 * cz],
      [0.2 * ax + 0.6 * bx + 0.2 * cx, 0.2 * az + 0.6 * bz + 0.2 * cz],
      [0.2 * ax + 0.2 * bx + 0.6 * cx, 0.2 * az + 0.2 * bz + 0.6 * cz],
    ];
    for (const [sx, sz] of samples) {
      for (const [minX, maxX, minZ, maxZ] of rects) {
        assert.equal(
          pointInAxisRect(sx, sz, minX, maxX, minZ, maxZ, inset),
          false,
          `sidewalk top sample (${sx.toFixed(2)}, ${sz.toFixed(2)}) overlaps road rect [${minX},${maxX}]x[${minZ},${maxZ}]`
        );
      }
    }
  }
}

function checkValidMesh(geom: { positions: Float32Array; normals: Float32Array }): void {
  const { positions: p, normals: n } = geom;
  assert.ok(p.length > 0 && p.length % 9 === 0);
  for (let i = 0; i < p.length; i++) {
    assert.ok(Number.isFinite(p[i]), `non-finite position at ${i}`);
    assert.ok(Number.isFinite(n[i]), `non-finite normal at ${i}`);
  }
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    assert.ok(ny >= -1e-4, `downward normal ny=${ny} at tri ${i / 9}`);
  }
}

test('andenesPlanta: straight class-3 road creates 2 m strip outside asphalt with curb height', () => {
  const prof = makeStraightProfile(1, -20, 0, 20, 0, 3.0, 3, 12.0, 12.0);
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [prof],
    tileSizeM: 100,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  // Asphalt occupies [-20, 20] x [-3, 3]
  checkNoOverlapWithRects(res.geometry, [[-20, 20, -3, 3]], 0.02);
  // Expected area: (44 * 10) - (40 * 6) = 440 - 240 = 200 m² (with miter corners)
  assert.ok(res.totalAreaM2 > 195 && res.totalAreaM2 < 205, `unexpected area ${res.totalAreaM2}`);
  // Verify top vertices sit at roadY + 0.14 = 12.14 m
  const { positions: p, normals: n } = res.geometry;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny > 0.7) {
      assert.ok(Math.abs(p[i + 1] - 12.14) < 0.01);
      assert.ok(Math.abs(p[i + 4] - 12.14) < 0.01);
      assert.ok(Math.abs(p[i + 7] - 12.14) < 0.01);
    }
  }
});

test('andenesPlanta: crossing roads and tight parallel median produce zero asphalt overlap', () => {
  // Crossroad + tight parallel avenue (1.8 m gap -> single unified median)
  const rA = makeStraightProfile(1, -30, 0, 30, 0, 3.0, 3, 10, 10);
  const rB = makeStraightProfile(2, 0, -30, 0, 30, 3.0, 2, 10, 10);
  const rC = makeStraightProfile(3, -30, 7.8, 30, 7.8, 3.0, 3, 10.2, 10.2);
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [rA, rB, rC],
    tileSizeM: 120,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  checkNoOverlapWithRects(res.geometry, [
    [-30, 30, -3, 3],
    [-3, 3, -30, 30],
    [-30, 30, 4.8, 10.8],
  ], 0.04);
});

test('andenesPlanta: motorway (class 0) does not generate sidewalks, but is subtracted from adjacent class-3 sidewalk', () => {
  const motorway = makeStraightProfile(10, -30, 0, 30, 0, 4.0, 0, 5, 5);
  const sideSt = makeStraightProfile(11, -30, 5.2, 30, 5.2, 2.5, 3, 5, 5);
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [motorway, sideSt],
    tileSizeM: 120,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  checkNoOverlapWithRects(res.geometry, [
    [-30, 30, -4, 4],
    [-30, 30, 2.7, 7.7],
  ], 0.03);
  // Motorway alone yields null geometry
  const onlyMw = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [motorway],
    tileSizeM: 120,
  });
  assert.equal(onlyMw.geometry, null);
  assert.equal(onlyMw.totalAreaM2, 0);
});

test('andenesPlanta: bridge over ground road is ignored on suelo layer', () => {
  const ground = makeStraightProfile(1, -25, 0, 25, 0, 3.0, 3, 10, 10, false);
  const bridge = makeStraightProfile(2, 0, -25, 0, 25, 3.5, 2, 18, 18, true);
  const withBridge = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [ground, bridge],
    tileSizeM: 100,
  });
  const withoutBridge = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [ground],
    tileSizeM: 100,
  });
  assert.ok(Math.abs(withBridge.totalAreaM2 - withoutBridge.totalAreaM2) < 0.01);
});

test('andenesPlanta: adjacent tiles match across shared vertical border seam', () => {
  const tileSize = 100;
  const roadWestTile: RenderRoad = {
    osmId: 99,
    name: '',
    roadClass: 3,
    widthM: 6,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [0, 0, 500, 0], // x=0..50 in tile W
  };
  const roadEastTile: RenderRoad = {
    osmId: 99,
    name: '',
    roadClass: 3,
    widthM: 6,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-500, 0, 0, 0], // x=-50..0 in tile E
  };
  const westDummy = { renderRoads: [roadWestTile] } as unknown as TileData;
  const eastDummy = { renderRoads: [roadEastTile] } as unknown as TileData;
  const resW = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [makeStraightProfile(99, 0, 0, 50, 0, 3, 3, 10, 10)],
    tileSizeM: tileSize,
    neighborTiles: { east: eastDummy },
  });
  const resE = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [makeStraightProfile(99, -50, 0, 0, 0, 3, 3, 10, 10)],
    tileSizeM: tileSize,
    neighborTiles: { west: westDummy },
  });
  assert.ok(resW.geometry && resE.geometry);
  const borderZs = (geom: { positions: Float32Array; normals: Float32Array }, targetX: number): number[] => {
    const zs = new Set<number>();
    for (let i = 0; i < geom.positions.length; i += 9) {
      const ny = (geom.normals[i + 1] + geom.normals[i + 4] + geom.normals[i + 7]) / 3;
      if (ny < 0.7) continue;
      for (let v = 0; v < 3; v++) {
        const x = geom.positions[i + v * 3];
        const z = geom.positions[i + v * 3 + 2];
        if (Math.abs(x - targetX) < 0.02) {
          zs.add(Math.round(z * 100));
        }
      }
    }
    return [...zs].sort((a, b) => a - b);
  };
  assert.deepEqual(borderZs(resW.geometry, 50), borderZs(resE.geometry, -50));
});

test('andenesPlanta: crossing eligible roads separated by 7 m in Y keep separate vertical bands without stretched triangles', () => {
  const lower = makeStraightProfile(101, -30, 0, 30, 0, 3.0, 2, 180.15, 180.15, false);
  const upper = makeStraightProfile(102, 0, -30, 0, 30, 3.0, 2, 187.15, 187.15, false);
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [lower, upper],
    tileSizeM: 120,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  const { positions: p, normals: n } = res.geometry;
  let lowerCount = 0;
  let upperCount = 0;
  let maxTriDy = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.05) continue;
    const ys = [p[i + 1], p[i + 4], p[i + 7]];
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const dy = maxY - minY;
    if (dy > maxTriDy) maxTriDy = dy;
    assert.ok(
      dy <= 1.0,
      `unexpected stretched sidewalk triangle with dy=${dy.toFixed(3)} m (y=${minY.toFixed(2)}..${maxY.toFixed(2)}, ny=${ny.toFixed(2)})`
    );
    const avgY = (ys[0] + ys[1] + ys[2]) / 3;
    if (Math.abs(avgY - 180.29) < 0.15) lowerCount++;
    else if (Math.abs(avgY - 187.29) < 0.15) upperCount++;
    else assert.fail(`top triangle avgY=${avgY.toFixed(3)} m not near 180.29 or 187.29`);
  }
  assert.ok(lowerCount > 0 && upperCount > 0, `expected both levels (lower=${lowerCount}, upper=${upperCount})`);
  assert.ok(maxTriDy < 0.2, `expected flat bands, got maxTriDy=${maxTriDy.toFixed(3)} m`);
});

test('andenesPlanta: border seam with two vertical levels rejects averaged sampleSeamFieldY', () => {
  const tileSize = 100;
  // Both roads terminate at the east tile border (x = +50) at overlapping Z with 7 m vertical separation.
  const lower = makeStraightProfile(201, 20, 0, 50, 0, 3.0, 2, 180.15, 180.15, false);
  const upper = makeStraightProfile(202, 20, 2.0, 50, 2.0, 3.0, 2, 187.15, 187.15, false);
  // Simulated averaged field returns 183.65 m (|diff| = 3.5 m <= old 4.0 m tolerance!).
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [lower, upper],
    tileSizeM: tileSize,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
    sampleSeamFieldY: () => 183.65,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  const { positions: p, normals: n } = res.geometry;
  let borderLower = 0;
  let borderUpper = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.05) continue;
    const ys = [p[i + 1], p[i + 4], p[i + 7]];
    const dy = Math.max(...ys) - Math.min(...ys);
    assert.ok(dy <= 0.5, `border stretched sidewalk tri dy=${dy.toFixed(3)} m`);
    for (let v = 0; v < 3; v++) {
      const x = p[i + v * 3];
      const y = p[i + v * 3 + 1];
      if (Math.abs(x - 50) < 0.05) {
        if (Math.abs(y - 180.29) < 0.2) borderLower++;
        else if (Math.abs(y - 187.29) < 0.2) borderUpper++;
        else assert.fail(`border vertex y=${y.toFixed(3)} m pulled toward averaged field 183.65 m`);
      }
    }
  }
  assert.ok(
    borderLower > 0 && borderUpper > 0,
    `expected border vertices on both tiers (lower=${borderLower}, upper=${borderUpper})`
  );
});

test('andenesPlanta: junction clippedHoles and extraClippedPolys produce hole sidewalks and cover extra asphalt cleanly', () => {
  // Large ground junction polygon [-14, 14] x [-14, 14] with a central hole [-5, 5] x [-5, 5]
  // plus a separate disconnected extraClippedPoly [22, 30] x [-4, 4].
  const j: ComputedJunction = {
    id: 'j_hole_extra',
    worldCenterX: 0,
    worldCenterZ: 0,
    centerX: 0,
    centerZ: 0,
    ownedByTile: true,
    nodeIds: [1],
    minRoadClass: 2,
    legs: [
      {
        fromNode: 1,
        toNode: 2,
        dirX: 1,
        dirZ: 0,
        angle: 0,
        widthM: 6,
        roadClass: 2,
        edgeLenM: 20,
        cornerRadiusM: 4,
        trimDistM: 14,
        originX: 0,
        originZ: 0,
        cutX: 14,
        cutZ: 0,
        leftX: 14,
        leftZ: -3,
        rightX: 14,
        rightZ: 3,
        hasStopLine: false,
        hasCrosswalk: false,
      },
    ],
    corners: [],
    polyX: [-14, 14, 14, -14],
    polyZ: [-14, -14, 14, 14],
    polyEdgeIsLeg: [false, false, false, false],
    surfaceY: 100.0,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    minX: -14,
    maxX: 30,
    minZ: -14,
    maxZ: 14,
    usedConvexHull: false,
    triIndices: [],
    clippedHoles: [{ x: [-5, -5, 5, 5], z: [-5, 5, 5, -5] }],
    extraClippedPolys: [
      {
        polyX: [22, 30, 30, 22],
        polyZ: [-4, -4, 4, 4],
        polyEdgeIsLeg: [false, false, false, false],
        triIndices: [0, 1, 2, 0, 2, 3],
      },
    ],
  };
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [],
    junctions: [j],
    tileSizeM: 120,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  // Sidewalk must NOT overlap the main junction ring (outside hole) or the extraClippedPoly.
  checkNoOverlapWithRects(res.geometry, [
    [-14, 14, 5, 14],
    [-14, 14, -14, -5],
    [-14, -5, -5, 5],
    [5, 14, -5, 5],
    [22, 30, -4, 4],
  ], 0.05);

  // Verify sidewalk vertices exist inside the clippedHole (ring around [-5..5]x[-5..5]) and around extraClippedPoly.
  const { positions: p, normals: n } = res.geometry;
  let insideHoleTris = 0;
  let extraSidewalkTris = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.7) continue;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    if (Math.abs(cx) < 4.95 && Math.abs(cz) < 4.95) insideHoleTris++;
    if (cx > 19.5 && cx < 32.5 && Math.abs(cz) < 6.5) extraSidewalkTris++;
  }
  assert.ok(insideHoleTris > 0, `expected sidewalk inside clippedHoles, got ${insideHoleTris}`);
  assert.ok(extraSidewalkTris > 0, `expected sidewalk around extraClippedPolys, got ${extraSidewalkTris}`);
});

test('andenesPlanta: co-level road meeting a conflicted lower road subtracts asphalt cleanly across bands', () => {
  // roadA (y=180) crosses under roadC (y=187, conflict > 3.5 m).
  // roadB meets roadA at y=180 (dy=0) on the side where roadA's band differs from roadC's.
  const roadA = makeStraightProfile(301, -30, 0, 30, 0, 3.0, 2, 180.0, 180.0, false);
  const roadC = makeStraightProfile(302, 0, -30, 0, 30, 3.0, 2, 187.0, 187.0, false);
  const roadB = makeStraightProfile(303, 18, 0, 18, 25, 3.0, 3, 180.0, 180.0, false);
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [roadA, roadC, roadB],
    tileSizeM: 120,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  const { positions: p, normals: n } = res.geometry;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.05) continue;
    const ys = [p[i + 1], p[i + 4], p[i + 7]];
    const dy = Math.max(...ys) - Math.min(...ys);
    assert.ok(dy <= 0.5, `unexpected stretched tri dy=${dy.toFixed(3)} m`);
    const avgY = (ys[0] + ys[1] + ys[2]) / 3;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    if (Math.abs(avgY - 180.14) < 0.25) {
      // Lower sidewalk must never overlap roadA or roadB asphalt.
      assert.equal(pointInAxisRect(cx, cz, -30, 30, -3, 3, 0.05), false, `lower sidewalk overlaps roadA at (${cx.toFixed(2)}, ${cz.toFixed(2)})`);
      assert.equal(pointInAxisRect(cx, cz, 15, 21, 0, 25, 0.05), false, `lower sidewalk overlaps roadB at (${cx.toFixed(2)}, ${cz.toFixed(2)})`);
    } else if (Math.abs(avgY - 187.14) < 0.25) {
      // Upper sidewalk must never overlap roadC asphalt.
      assert.equal(pointInAxisRect(cx, cz, -3, 3, -30, 30, 0.05), false, `upper sidewalk overlaps roadC at (${cx.toFixed(2)}, ${cz.toFixed(2)})`);
    }
  }
});

test('andenesPlanta: oblique depressed border road subtracts long neighbor continuation without curb wedge', () => {
  const tileSizeM = 120;
  const half = tileSizeM * 0.5; // 60 m
  // Depressed oblique road 501 runs east across the +60 m border, slightly angled in Z
  // so its perpendicular end cap leaves a triangular wedge inside the tile unless the
  // neighbor continuation is matched to the lower vertical band.
  const depRoad = makeStraightProfile(501, 20, -2, half, 0, 3.5, 1, 178.6, 178.6, false);
  // Upper crossing road inside the same tile forces bandPlan.hasConflicts = true.
  const upperRoad = makeStraightProfile(502, 40, -30, 40, 30, 3.5, 1, 186.8, 186.8, false);

  // East neighbor tile holds the continuation of osmId=501 starting at (-60, 0) and running
  // 24 m east to (-36, 1.2) -> midpoint is 12 m past the border (> 8 m old midpoint cutoff!).
  const eastNeighbor = {
    renderRoads: [
      {
        osmId: 501,
        roadClass: 1,
        widthM: 7.0,
        oneway: 1,
        name: 'dep_cont',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-half * 10, 0, (-half + 24) * 10, 12],
      },
    ],
  };

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [depRoad, upperRoad],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.19,
    neighborTiles: { east: eastNeighbor as never },
    sampleLocalHeightY: () => 186.8, // raw un-excavated terrain (wrong band if fallback hits!)
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  const { positions: p } = res.geometry;
  for (let i = 0; i < p.length; i += 9) {
    const xs = [p[i], p[i + 3], p[i + 6]];
    const ys = [p[i + 1], p[i + 4], p[i + 7]];
    const zs = [p[i + 2], p[i + 5], p[i + 8]];
    if (Math.min(...ys) > 183) continue;
    // No sidewalk or curb triangle may cross the lower carriageway near the +60 m border.
    if (Math.max(...xs) < half - 2.0) continue;
    assert.ok(
      !(Math.min(...zs) < 1.5 && Math.max(...zs) > -1.5),
      `unexpected sidewalk/curb crossing border lane at x=[${Math.min(...xs).toFixed(2)},${Math.max(...xs).toFixed(2)}] z=[${Math.min(...zs).toFixed(2)},${Math.max(...zs).toFixed(2)}]`
    );
  }
});

test('andenes: buildBridgeApproachSidewalkWidthMulFn ignores overhead bridge separated by > 1.5 m in Y', () => {
  const mkProf = (osmId: number, x0: number, x1: number, y: number, isBridge: boolean) => {
    const p = makeStraightProfile(osmId, x0, 0, x1, 0, 3.5, 1, y, y, isBridge);
    const dists = Float32Array.from([0, Math.abs(x1 - x0)]);
    const ys = Float32Array.from([y, y]);
    return { ...p, dists, ys } as never;
  };
  const trenchRoad = mkProf(701, 0, 40, 180.2, false);
  const overheadBridge = mkProf(702, 40, 60, 187.0, true);
  const coLevelBridge = mkProf(703, 40, 60, 180.2, true);

  // Overhead bridge 6.8 m above endpoint must NOT trigger approach sidewalk tapering
  const overheadFn = buildBridgeApproachSidewalkWidthMulFn(
    0,
    [trenchRoad, overheadBridge],
    true,
    0.8,
    0.4,
    2.0
  );
  assert.equal(overheadFn, null);

  // Co-level bridge meeting at same elevation MUST still trigger tapering
  const coLevelFn = buildBridgeApproachSidewalkWidthMulFn(
    0,
    [trenchRoad, coLevelBridge],
    true,
    0.8,
    0.4,
    2.0
  );
  assert.ok(coLevelFn !== null);
  assert.ok(Math.abs(coLevelFn!(40) - 0.6) < 0.01);
});

test('andenesPlanta: co-level bridge deck removes crossing sidewalk while +6.7m viaduct leaves ground sidewalk intact', () => {
  const tileSizeM = 120;
  // Ground road branching east off the outer edge of a co-level N-S bridge deck at x=0 (halfW=7 -> east edge x=7)
  const branchRoad = makeStraightProfile(901, 7, 0, 35, 0, 3.5, 1, 185.0, 185.0, false);
  const coLevelBridge = makeStraightProfile(902, 0, -25, 0, 25, 7.0, 1, 185.0, 185.0, true);
  // Elevated viaduct crossing overhead (+6.7 m) along Z at x=22; ground sidewalk along branchRoad must remain intact!
  const overheadViaduct = makeStraightProfile(903, 22, -25, 22, 25, 4.0, 1, 191.7, 191.7, true);

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [branchRoad, coLevelBridge, overheadViaduct],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.19,
    sampleLocalHeightY: () => 185.0,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  const { positions: p, normals: n } = res.geometry;
  let foundGroundSwUnderViaduct = false;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.5) continue;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cy = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    // Zero sidewalk triangles may encroach onto the co-level bridge deck (x in [-6.8, 6.8], z in [-24, 24])
    if (cy < 187.0) {
      assert.equal(
        pointInAxisRect(cx, cz, -6.8, 6.8, -24, 24, 0.0),
        false,
        `sidewalk overlaps co-level bridge deck at (${cx.toFixed(2)}, ${cz.toFixed(2)}, y=${cy.toFixed(2)})`
      );
    }
    // Ground sidewalk north of branchRoad (z in [3.6, 5.4]) passing under the +6.7m viaduct (x in [18.5, 25.5]) must survive
    if (cy < 187.0 && cx > 19.0 && cx < 25.0 && cz > 3.6 && cz < 5.4) {
      foundGroundSwUnderViaduct = true;
    }
  }
  assert.equal(
    foundGroundSwUnderViaduct,
    true,
    'overhead +6.7 m viaduct must not notch ground sidewalk below it'
  );
});

test('andenesPlanta: neighbor eligible continuation only enters owning border band (no sidewalk cap across road)', () => {
  const tileSizeM = 120;
  const half = tileSizeM * 0.5;
  // Force multi-band (hasConflicts === true) far away from the north border:
  // lowerBandRoad sits at y=441.5 (within 1.5 m of 442.8!), upperConflictRoad sits 6.5 m above it at y=448.0.
  const lowerConflictRoad = makeStraightProfile(1101, -40, 20, -10, 20, 3.5, 1, 441.5, 441.5, false);
  const upperConflictRoad = makeStraightProfile(1102, -25, 5, -25, 35, 3.5, 1, 448.0, 448.0, false);
  // Distant lower-band road extending slightly past the north border where the neighbor segment's far end passes.
  const distantLowerBandNearNeighbor = makeStraightProfile(1103, -8, -half - 22, 4, -half - 16, 3.5, 2, 441.5, 441.5, false);
  // Border-crossing eligible road in the UPPER band (connected to upperConflictRoad so it inherits band 1, not band 0).
  const borderRoadConnector = makeStraightProfile(1104, -25, -half + 18, 0, -half + 18, 3.5, 1, 443.0, 443.0, false);
  const upperBridgeToConnector = makeStraightProfile(1105, -25, 5, -25, -half + 18, 3.5, 1, 448.0, 443.0, false);
  const borderRoad = makeStraightProfile(1001, 0, -half, 0, -half + 24, 3.5, 1, 442.8, 443.0, false);

  // North neighbor tile carries the flat-ended continuation of osmId=1001 reaching from z=-half-19 to z=-half.
  const northNeighbor = {
    renderRoads: [
      {
        osmId: 1001,
        roadClass: 1,
        widthM: 7.0,
        oneway: 1,
        name: 'border_cont',
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-10, (half - 19) * 10, 0, half * 10],
      },
    ],
  };

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [
      lowerConflictRoad,
      upperConflictRoad,
      distantLowerBandNearNeighbor,
      borderRoadConnector,
      upperBridgeToConnector,
      borderRoad,
    ],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.19,
    neighborTiles: { north: northNeighbor as never },
    sampleLocalHeightY: () => 442.8,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  const { positions: p, normals: n } = res.geometry;
  let foundWest = false;
  let foundEast = false;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.7) continue;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    // Zero upward-facing sidewalk triangles may cover the interior of the 7 m roadway crossing z=-half.
    assert.equal(
      pointInAxisRect(cx, cz, -3.2, 3.2, -half, -half + 4.0, 0.0),
      false,
      `unexpected sidewalk triangle crossing border roadway at (${cx.toFixed(2)}, ${cz.toFixed(2)})`
    );
    if (cz >= -half && cz <= -half + 3.0) {
      if (cx >= -5.3 && cx <= -3.7) foundWest = true;
      if (cx >= 3.7 && cx <= 5.3) foundEast = true;
    }
  }
  assert.equal(foundWest, true, 'west sidewalk must remain present up to the north border');
  assert.equal(foundEast, true, 'east sidewalk must remain present up to the north border');
});

test('ground sidewalk excludes co-level active bridge sidewalk and parapet footprint', () => {
  const groundRoad = makeStraightProfile(2001, -20, 0, 20, 0, 3.5, 1, 203.4, 203.4, false);
  const coLevelBridge = makeStraightProfile(2002, -20, 9.6, 20, 9.6, 4.5, 1, 203.15, 203.15, true);
  // Bridge north carriageway edge is at z = 9.6 - 4.5 = 5.1;
  // active bridgeSidewalk (0.9) + parapet (0.26) reaches z = 3.94 (trimmed at 3.96).
  // Ground road south asphalt edge is at z = 3.5; its raw 2.0 m sidewalk would reach z = 5.5
  // and overlap both the parapet (3.94..4.20) and bridgeSidewalk (4.20..5.10).
  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [groundRoad, coLevelBridge],
    tileSizeM: 120,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
    bridgeSidewalkWidthM: 0.9,
    bridgeParapetThicknessM: 0.26,
    sampleLocalHeightY: () => 203.2,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  const { positions: p, normals: n } = res.geometry;
  let foundBetween = false;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.7) continue;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    if (cx < -10 || cx > 10) continue;
    assert.ok(
      !(cz > 4.02 && cz < 5.5),
      `ground sidewalk should not overlap active bridge sidewalk/parapet at (${cx.toFixed(2)}, ${cz.toFixed(2)})`
    );
    if (cz >= 3.52 && cz <= 3.94) foundBetween = true;
  }
  assert.equal(foundBetween, true, 'ground sidewalk must still exist between road curb (3.5) and bridge parapet (3.96)');
});

test('createSymmetricBorderSeamFieldY: exact symmetry, cross-slope clamp, class offset, and smooth parallel blend', () => {
  const tileSize = 100;
  // Steep 36% cross-slope hillside (worldX) + gentle -10% longitudinal slope (worldZ), with class-1 sitting 0.45 m lower than class-2.
  const worldField = (wx: number, wz: number, cls: number) =>
    440 - 0.36 * wx - 0.1 * wz + (cls <= 1 ? -0.45 : 0);

  // Road split at shared border worldZ = 50 (south of tile A center 0, north of tile B center 100)
  const roadA: RenderRoad = {
    osmId: 101,
    roadClass: 1,
    widthM: 7.0,
    oneway: 0,
    name: 'Arterial A',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-40, 200, 0, 500], // world (-4, 20) -> (0, 50)
  };
  const roadB: RenderRoad = {
    osmId: 101,
    roadClass: 1,
    widthM: 7.0,
    oneway: 0,
    name: 'Arterial B',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [0, -500, 40, -200], // world (0, 50) -> (4, 80)
  };
  const sources = [
    { centerX: 0, centerZ: 0, renderRoads: [roadA] },
    { centerX: 0, centerZ: 100, renderRoads: [roadB] },
  ];
  const fnA = createSymmetricBorderSeamFieldY({
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: tileSize,
    roadSources: sources,
    sampleFieldByClass: (lx, lz, cls) => worldField(lx, lz, cls),
    roadYOffsetM: 0.15,
    maxCrossSlope: 0.085,
    sidewalkWidthM: 2.0,
  });
  const fnB = createSymmetricBorderSeamFieldY({
    tileCenterX: 0,
    tileCenterZ: 100,
    tileSizeM: tileSize,
    roadSources: sources,
    sampleFieldByClass: (lx, lz, cls) => worldField(lx, 100 + lz, cls),
    roadYOffsetM: 0.15,
    maxCrossSlope: 0.085,
    sidewalkWidthM: 2.0,
  });

  // Shared border worldZ = 50: local z=+50 on tile A, z=-50 on tile B
  for (const wx of [-5.5, -4.0, -3.5, 0, 3.5, 4.0, 5.5]) {
    const ya = fnA(wx, 50);
    const yb = fnB(wx, -50);
    assert.ok(Math.abs(ya - yb) < 1e-6, `border mismatch at wx=${wx}: A=${ya} B=${yb}`);
  }
  // At road centerline (0, 50), must match class-1 field + unified 0.15 m offset (not class-2).
  assert.ok(Math.abs(fnA(0, 50) - (worldField(0, 50, 1) + 0.15)) < 1e-3);
  // At ±4.0 m across road, cross-slope must be clamped near 0.085 (far below raw 0.36 hillside drop of 2.88 m).
  const spanDrop = Math.abs(fnA(-4.0, 50) - fnA(4.0, 50));
  assert.ok(spanDrop < 1.1, `expected clamped cross-slope drop < 1.1 m over 8 m, got ${spanDrop.toFixed(3)} m`);

  // Two parallel same-level roads 8.3 m apart: midpoint must blend smoothly (no discontinuous step).
  const parA: RenderRoad = { ...roadA, osmId: 201, roadClass: 3, widthM: 6.0, ptsDm: [-40, 200, -40, 500] };
  const parB: RenderRoad = { ...roadA, osmId: 202, roadClass: 3, widthM: 6.0, ptsDm: [43, 200, 43, 500] };
  const stepField = (wx: number, _wz: number, _cls: number) => (wx < 0 ? 100.0 : 101.2);
  const fnPar = createSymmetricBorderSeamFieldY({
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: tileSize,
    roadSources: [{ centerX: 0, centerZ: 0, renderRoads: [parA, parB] }],
    sampleFieldByClass: (lx, lz, cls) => stepField(lx, lz, cls),
    roadYOffsetM: 0.15,
    maxCrossSlope: 0.085,
    sidewalkWidthM: 2.0,
  });
  let maxJump = 0;
  let prev = fnPar(-2.0, 50);
  for (let x = -1.9; x <= 2.3; x += 0.1) {
    const cur = fnPar(x, 50);
    maxJump = Math.max(maxJump, Math.abs(cur - prev));
    prev = cur;
  }
  assert.ok(maxJump < 0.2, `expected smooth blend across median, got max 0.1m step ${maxJump.toFixed(3)} m`);

  // Near-tangent crossing road 100 m east on the same border must NOT extrapolate across a distant arterial.
  const mainArtA: RenderRoad = { ...roadA, osmId: 301, roadClass: 1, widthM: 7.0, ptsDm: [0, 200, 0, 500] };
  const mainArtB: RenderRoad = { ...roadA, osmId: 301, roadClass: 1, widthM: 7.0, ptsDm: [0, -500, 0, -200] };
  const tangentA: RenderRoad = { ...roadA, osmId: 302, roadClass: 3, widthM: 6.0, ptsDm: [1000, 500, 1600, 483] }; // ~1.6 deg slope along border
  const tangentB: RenderRoad = { ...roadA, osmId: 302, roadClass: 3, widthM: 6.0, ptsDm: [920, -498, 1000, -500] };
  const slopedField = (wx: number, _wz: number, _cls: number) => 440 + 0.02 * wx;
  const fnTanA = createSymmetricBorderSeamFieldY({
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: tileSize,
    roadSources: [
      { centerX: 0, centerZ: 0, renderRoads: [mainArtA, tangentA] },
      { centerX: 0, centerZ: 100, renderRoads: [mainArtB, tangentB] },
    ],
    sampleFieldByClass: (lx, lz, cls) => slopedField(lx, lz, cls),
    roadYOffsetM: 0.05,
    maxCrossSlope: 0.085,
    sidewalkWidthM: 1.8,
  });
  const fnTanB = createSymmetricBorderSeamFieldY({
    tileCenterX: 0,
    tileCenterZ: 100,
    tileSizeM: tileSize,
    roadSources: [
      { centerX: 0, centerZ: 0, renderRoads: [mainArtA, tangentA] },
      { centerX: 0, centerZ: 100, renderRoads: [mainArtB, tangentB] },
    ],
    sampleFieldByClass: (lx, lz, cls) => slopedField(lx, 100 + lz, cls),
    roadYOffsetM: 0.05,
    maxCrossSlope: 0.085,
    sidewalkWidthM: 1.8,
  });
  for (const wx of [-4.5, -3.5, 0, 3.5, 4.5]) {
    const ya = fnTanA(wx, 50);
    const yb = fnTanB(wx, -50);
    assert.ok(Math.abs(ya - yb) < 1e-6, `tangent border mismatch at wx=${wx}: A=${ya} B=${yb}`);
    assert.ok(
      Math.abs(ya - (440 + 0.05 + 0.02 * wx)) < 0.2,
      `near-tangent road pulled distant arterial sidewalk at wx=${wx}: got ${ya.toFixed(3)}, expected ~${(440.05 + 0.02 * wx).toFixed(3)}`
    );
  }
});

test('andenesPlanta: diagonal neighbor border endpoint receives round cap so sidewalks never intrude into asphalt', () => {
  const tileSize = 100;
  // Road inside tile ends diagonally at north border (z = -50), continuing in neighborTile north.
  const ownRoad = makeStraightProfile(301, 0, -50, 12, -20, 3.5, 1, 100, 100, false);
  const northRoad: RenderRoad = {
    osmId: 301,
    roadClass: 1,
    widthM: 7.0,
    oneway: 0,
    name: 'DiagBorder',
    bridge: false,
    tunnel: false,
    layer: 0,
    // Starts at (-12, +20) in north tile = (-12, -80) world, ends at (0, +50) = (0, -50) world
    ptsDm: [-120, 200, 0, 500],
  };
  const northTile: TileData = {
    key: '0_-1',
    tx: 0,
    tz: -1,
    centerX: 0,
    centerZ: -100,
    renderRoads: [northRoad],
    buildings: [],
    parks: [],
    water: [],
    rail: [],
    trees: [],
    streetLights: [],
    trafficSignals: [],
    crossings: [],
  } as unknown as TileData;

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [ownRoad],
    tileSizeM: tileSize,
    tileCenterX: 0,
    tileCenterZ: 0,
    neighborTiles: { north: northTile },
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.29,
    sampleLocalHeightY: () => 99.85,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);
  // No sidewalk triangle centroid should sit inside the north neighbor road's circular border cap (r=3.35 m).
  const { positions: p, normals: n } = res.geometry;
  for (let i = 0; i < p.length; i += 9) {
    const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
    if (ny < 0.7) continue;
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3;
    const cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
    const dCap = Math.hypot(cx - 0, cz - -50);
    assert.ok(dCap >= 3.25, `sidewalk top triangle intruded into diagonal border road cap at (${cx.toFixed(2)}, ${cz.toFixed(2)}), d=${dCap.toFixed(2)} m`);
  }
});

test('andenesPlanta: hairline quantization cracks (1 mm) and narrow seam gaps (4 cm) between road and junction never emit curb walls across asphalt', () => {
  const countOpposingCurbSlits = (geom: { positions: Float32Array; normals: Float32Array; colors: Float32Array }): number => {
    const { positions: p, normals: n, colors: c } = geom;
    const seen = new Set<string>();
    const curbs: Array<{ ax: number; az: number; bx: number; bz: number; nx: number; nz: number; yTop: number }> = [];
    for (let t = 0; t < p.length / 9; t++) {
      const i = t * 9;
      const ny = (n[i + 1] + n[i + 4] + n[i + 7]) / 3;
      if (Math.abs(ny) > 0.2 || c[i] < 0.76) continue; // curb only (0.78), skip outer skirt (0.74)
      let ax = p[i], az = p[i + 2], bx = p[i + 3], bz = p[i + 5];
      if (Math.hypot(bx - ax, bz - az) < 1e-4) {
        bx = p[i + 6];
        bz = p[i + 8];
      }
      if (Math.hypot(bx - ax, bz - az) < 0.25) continue;
      const k = `${ax.toFixed(3)},${az.toFixed(3)},${bx.toFixed(3)},${bz.toFixed(3)}`;
      const kr = `${bx.toFixed(3)},${bz.toFixed(3)},${ax.toFixed(3)},${az.toFixed(3)}`;
      if (seen.has(k) || seen.has(kr)) continue;
      seen.add(k);
      curbs.push({ ax, az, bx, bz, nx: n[i], nz: n[i + 2], yTop: Math.max(p[i + 1], p[i + 4], p[i + 7]) });
    }
    let slits = 0;
    for (let a = 0; a < curbs.length; a++) {
      const ea = curbs[a];
      const amx = (ea.ax + ea.bx) * 0.5;
      const amz = (ea.az + ea.bz) * 0.5;
      for (let b = a + 1; b < curbs.length; b++) {
        const eb = curbs[b];
        if (Math.abs(ea.yTop - eb.yTop) > 0.5) continue;
        if (ea.nx * eb.nx + ea.nz * eb.nz > -0.95) continue;
        const d = Math.hypot(amx - (eb.ax + eb.bx) * 0.5, amz - (eb.az + eb.bz) * 0.5);
        if (d <= 0.15) slits++;
      }
    }
    return slits;
  };

  for (const gapM of [0.001, 0.04]) {
    // Diagonal road ending at (0, 0) + adjacent junction polygon shifted along the road tangent by gapM.
    const roadA = makeStraightProfile(501, -20, -6, 0, 0, 3.0, 3, 10, 10);
    const len = Math.hypot(20, 6);
    const tx = 20 / len;
    const tz = 6 / len;
    const nx = -tz * 3.0;
    const nz = tx * 3.0;
    const gx = tx * gapM;
    const gz = tz * gapM;
    const endX = 10;
    const endZ = 3;
    const roadB = makeStraightProfile(502, endX + gx * 2, endZ + gz * 2, 30, 9, 3.0, 3, 10, 10);
    const junc: ComputedJunction = {
      id: `j_seam_${gapM}`,
      centerX: 5,
      centerZ: 1.5,
      surfaceY: 10,
      polyX: [gx - nx, endX + gx - nx, endX + gx + nx, gx + nx],
      polyZ: [gz - nz, endZ + gz - nz, endZ + gz + nz, gz + nz],
      isBridge: false,
      layer: 0,
      roadClass: 3,
      legs: [],
    } as unknown as ComputedJunction;

    const res = buildAndenesFromPlanta({
      plantaUnificada: null,
      profiles: [roadA, roadB],
      junctions: [junc],
      tileSizeM: 100,
      sidewalkWidthM: 2.0,
      sidewalkCurbHeightM: 0.29,
    });
    assert.ok(res.geometry);
    checkValidMesh(res.geometry);
    assert.equal(
      countOpposingCurbSlits(res.geometry),
      0,
      `expected zero opposing curb slits across road/junction seam for gap=${gapM}m`
    );
  }
});

test('andenesPlanta: mixed junction near tile border keeps convex outer corner return and matches border curb height symmetrically', () => {
  // Tile A (z in [-50, +50]) hosts a mixed T-junction 4 m north of the south border (z = +50):
  //   - class-1 avenue (w=9, halfW=4.5) running along x = 0 from z = -50 to z = +50
  //   - class-4 side street (w=4, halfW=2.0, no sidewalks) branching east (+X) at z = +45.6
  // Tile B (z in [-50, +50] local, i.e., world z in [+50, +150]) only sees the straight class-1 avenue.
  const tileSizeM = 100;
  const curbH = 0.14;
  const roadN = makeStraightProfile(601, 0, -50, 0, 41.6, 4.5, 1, 10, 10);
  const roadS = makeStraightProfile(602, 0, 47.6, 0, 50, 4.5, 1, 10, 10);
  const roadSide = makeStraightProfile(603, 6.0, 45.6, 40, 45.6, 2.0, 4, 10, 10);
  const leg0 = {
    dirX: 0, dirZ: -1, angle: -Math.PI / 2, roadClass: 1, widthM: 9, trimDistM: 4,
    cutX: 0, cutZ: 41.6, leftX: -4.5, leftZ: 41.6, rightX: 4.5, rightZ: 41.6,
  };
  const leg1 = {
    dirX: 1, dirZ: 0, angle: 0, roadClass: 4, widthM: 4, trimDistM: 6,
    cutX: 6.0, cutZ: 45.6, leftX: 6.0, leftZ: 43.6, rightX: 6.0, rightZ: 47.6,
  };
  const leg2 = {
    dirX: 0, dirZ: 1, angle: Math.PI / 2, roadClass: 1, widthM: 9, trimDistM: 2,
    cutX: 0, cutZ: 47.6, leftX: 4.5, leftZ: 47.6, rightX: -4.5, rightZ: 47.6,
  };
  const mixedJunc: ComputedJunction = {
    id: 'j_mixed_border',
    centerX: 0,
    centerZ: 45.6,
    surfaceY: 10,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    polyX: [4.5, 4.9, 5.5, 6.0, 6.0, 4.5, -4.5, -4.5],
    polyZ: [41.6, 42.6, 43.3, 43.6, 47.6, 47.6, 47.6, 41.6],
    legs: [leg0, leg1, leg2],
    corners: [
      {
        legIndexA: 0,
        legIndexB: 1,
        ptsX: [4.5, 4.9, 5.5, 6.0],
        ptsZ: [41.6, 42.6, 43.3, 43.6],
        outNX: [1, 0.85, 0.55, 0],
        outNZ: [0, -0.52, -0.83, -1],
        isStraight: false,
        effectiveRadiusM: 2.0,
      },
      {
        legIndexA: 1,
        legIndexB: 2,
        ptsX: [6.0, 5.2, 4.5],
        ptsZ: [47.6, 47.6, 47.6],
        outNX: [0, 0.71, 1],
        outNZ: [1, 0.71, 0],
        isStraight: false,
        effectiveRadiusM: 1.5,
      },
    ],
  } as unknown as ComputedJunction;

  const seamField = () => 10;
  const resA = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [roadN, roadS, roadSide],
    junctions: [mixedJunc],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: curbH,
    sampleSeamFieldY: seamField,
  });
  const tileBRoad = makeStraightProfile(604, 0, -50, 0, 50, 4.5, 1, 10, 10);
  const resB = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [tileBRoad],
    junctions: [],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: curbH,
    sampleSeamFieldY: seamField,
  });

  assert.ok(resA.geometry && resB.geometry);
  checkValidMesh(resA.geometry);
  checkValidMesh(resB.geometry);

  // 1) Shared border vertices on the east sidewalk (x in [4.5, 6.5]) must match identically (no curb cliff).
  const borderYs = (g: NonNullable<typeof resA.geometry>, targetZ: number) => {
    const out: number[] = [];
    for (let i = 0; i < g.positions.length; i += 3) {
      if (g.normals[i + 1] < 0.7) continue;
      if (Math.abs(g.positions[i + 2] - targetZ) < 0.05 && g.positions[i] >= 4.4 && g.positions[i] <= 6.6) {
        out.push(g.positions[i + 1]);
      }
    }
    return out;
  };
  const ysA = borderYs(resA.geometry, 50);
  const ysB = borderYs(resB.geometry, -50);
  assert.ok(ysA.length > 0 && ysB.length > 0, 'expected shared border sidewalk vertices on both tiles');
  for (const y of ysA) {
    assert.ok(Math.abs(y - (10 + curbH)) < 0.005, `tile A border sidewalk must match full curbH (${10 + curbH}), got ${y}`);
  }
  for (const y of ysB) {
    assert.ok(Math.abs(y - (10 + curbH)) < 0.005, `tile B border sidewalk must match full curbH (${10 + curbH}), got ${y}`);
  }

  // 2) Convex outer corner return on the north side of the side street (x=6.0, z=43.0) must be covered by sidewalk
  //    (no concave hourglass pinch and no rectangular mouthPad notch).
  const coversXZ = (g: NonNullable<typeof resA.geometry>, px: number, pz: number) => {
    const p = g.positions;
    const n = g.normals;
    for (let t = 0; t < p.length / 9; t++) {
      const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
      if ((n[i0 * 3 + 1] + n[i1 * 3 + 1] + n[i2 * 3 + 1]) / 3 < 0.7) continue;
      const ax = p[i0 * 3], az = p[i0 * 3 + 2];
      const bx = p[i1 * 3], bz = p[i1 * 3 + 2];
      const cx = p[i2 * 3], cz = p[i2 * 3 + 2];
      const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
      const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
      const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
      if (!(((d1 < -1e-4) || (d2 < -1e-4) || (d3 < -1e-4)) && ((d1 > 1e-4) || (d2 > 1e-4) || (d3 > 1e-4)))) {
        return true;
      }
    }
    return false;
  };
  assert.equal(
    coversXZ(resA.geometry, 6.0, 43.0),
    true,
    'expected convex outer corner return to cover (6.0, 43.0) without hourglass pinch'
  );
  assert.equal(
    coversXZ(resA.geometry, 5.2, 48.0),
    true,
    'expected tight mouth mask to preserve south corner sidewalk at (5.2, 48.0) without boxy bite'
  );
});

test('andenesPlanta: tight curved mixed T-junction leaves zero bowtie holes inside sidewalks', () => {
  const tileSizeM = 100;
  const curbH = 0.14;
  // Mirrors a 7 m class-1 avenue running N-S meeting a 4 m class-4 side street on the west
  // with sharp ~0.9 m fillet radii on both corners (where offset normals converge inside 2 m).
  const roadN = makeStraightProfile(701, 0, -40, 0, -3.0, 3.5, 1, 10, 10);
  const roadS = makeStraightProfile(702, 0, 3.0, 0, 40, 3.5, 1, 10, 10);
  const roadSide = makeStraightProfile(703, -4.4, 0, -40, 0, 2.0, 4, 10, 10);

  const leg0 = {
    dirX: 0, dirZ: -1, angle: -Math.PI / 2, roadClass: 1, widthM: 7, trimDistM: 3,
    cutX: 0, cutZ: -3.0, leftX: -3.5, leftZ: -3.0, rightX: 3.5, rightZ: -3.0,
  };
  const leg1 = {
    dirX: 0, dirZ: 1, angle: Math.PI / 2, roadClass: 1, widthM: 7, trimDistM: 3,
    cutX: 0, cutZ: 3.0, leftX: 3.5, leftZ: 3.0, rightX: -3.5, rightZ: 3.0,
  };
  const leg2 = {
    dirX: -1, dirZ: 0, angle: Math.PI, roadClass: 4, widthM: 4, trimDistM: 4.4,
    cutX: -4.4, cutZ: 0, leftX: -4.4, leftZ: 2.0, rightX: -4.4, rightZ: -2.0,
  };
  const junc: ComputedJunction = {
    id: 'j_tight_mixed',
    centerX: 0,
    centerZ: 0,
    surfaceY: 10,
    planeSlopeX: 0,
    planeSlopeZ: 0,
    polyX: [3.5, 3.5, -3.5, -3.85, -4.4, -4.4, -3.85, -3.5],
    polyZ: [-3.0, 3.0, 3.0, 2.25, 2.0, -2.0, -2.25, -3.0],
    legs: [leg0, leg1, leg2],
    corners: [
      {
        legIndexA: 0, legIndexB: 1,
        ptsX: [3.5, 3.5], ptsZ: [-3.0, 3.0],
        outNX: [1, 1], outNZ: [0, 0],
        isStraight: true, effectiveRadiusM: 0,
      },
      {
        legIndexA: 1, legIndexB: 2,
        ptsX: [-3.5, -3.85, -4.4], ptsZ: [3.0, 2.25, 2.0],
        outNX: [-1, -0.68, 0], outNZ: [0, 0.73, 1],
        isStraight: false, effectiveRadiusM: 0.9,
      },
      {
        legIndexA: 2, legIndexB: 0,
        ptsX: [-4.4, -3.85, -3.5], ptsZ: [-2.0, -2.25, -3.0],
        outNX: [0, -0.71, -1], outNZ: [-1, -0.71, 0],
        isStraight: false, effectiveRadiusM: 0.9,
      },
    ],
  } as unknown as ComputedJunction;

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [roadN, roadS, roadSide],
    junctions: [junc],
    tileSizeM,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: curbH,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  // Verify zero interior curb loops (holes) near either corner return.
  const p = res.geometry.positions;
  const n = res.geometry.normals;
  const edges: Array<{ ax: number; az: number; bx: number; bz: number }> = [];
  for (let t = 0; t < p.length / 9; t += 2) {
    const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
    if ((n[i0 * 3 + 1] + n[i1 * 3 + 1] + n[i2 * 3 + 1]) / 3 > 0.3) continue;
    edges.push({ ax: p[i0 * 3], az: p[i0 * 3 + 2], bx: p[i1 * 3], bz: p[i1 * 3 + 2] });
  }
  const adj = new Map<string, number[]>();
  const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  edges.forEach((e, i) => {
    const k = key(e.ax, e.az);
    let list = adj.get(k);
    if (!list) { list = []; adj.set(k, list); }
    list.push(i);
  });
  const visited = new Set<number>();
  let smallLoops = 0;
  for (let i = 0; i < edges.length; i++) {
    if (visited.has(i)) continue;
    const startK = key(edges[i].ax, edges[i].az);
    let cur = i, steps = 0, perim = 0, closed = false;
    while (steps < 20) {
      visited.add(cur);
      const e = edges[cur];
      perim += Math.hypot(e.bx - e.ax, e.bz - e.az);
      const nk = key(e.bx, e.bz);
      if (nk === startK) { closed = true; break; }
      const nxt = adj.get(nk)?.find((idx) => !visited.has(idx));
      if (nxt === undefined) break;
      cur = nxt;
      steps++;
    }
    if (closed && perim < 6.0 && steps <= 8) smallLoops++;
  }
  assert.equal(smallLoops, 0, 'tight mixed T-junction must not produce any small interior sidewalk hole loops');

  // Verify the exact spots behind both corner cut lines where bowtie negative lobes previously punched holes.
  const coversXZ = (px: number, pz: number) => {
    for (let t = 0; t < p.length / 9; t++) {
      const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
      if ((n[i0 * 3 + 1] + n[i1 * 3 + 1] + n[i2 * 3 + 1]) / 3 < 0.7) continue;
      const ax = p[i0 * 3], az = p[i0 * 3 + 2];
      const bx = p[i1 * 3], bz = p[i1 * 3 + 2];
      const cx = p[i2 * 3], cz = p[i2 * 3 + 2];
      const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
      const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
      const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
      if (!(((d1 < -1e-4) || (d2 < -1e-4) || (d3 < -1e-4)) && ((d1 > 1e-4) || (d2 > 1e-4) || (d3 > 1e-4)))) {
        return true;
      }
    }
    return false;
  };
  assert.equal(coversXZ(-5.0, -3.15), true, 'north corner sidewalk behind cut line must be solid');
  assert.equal(coversXZ(-5.0, 3.15), true, 'south corner sidewalk behind cut line must be solid');
});

test('andenesPlanta: angled road aligns sidewalk top UVs flush with curb and keeps world phase', () => {
  const angleRad = (32 * Math.PI) / 180;
  const dx = Math.cos(angleRad);
  const dz = Math.sin(angleRad);
  const halfLen = 20;
  const road = makeStraightProfile(
    9100,
    -dx * halfLen,
    -dz * halfLen,
    dx * halfLen,
    dz * halfLen,
    3.0,
    3,
    10,
    10
  );

  const runWithCenter = (cx: number, cz: number) => {
    const res = buildAndenesFromPlanta({
      plantaUnificada: null,
      profiles: [road],
      junctions: [],
      tileSizeM: 100,
      tileCenterX: cx,
      tileCenterZ: cz,
      sidewalkWidthM: 2.0,
      sidewalkCurbHeightM: 0.14,
    });
    assert.ok(res.geometry);
    checkValidMesh(res.geometry);
    return res.geometry;
  };

  const geo = runWithCenter(-5209.87, 13781.73);
  const p = geo.positions;
  const n = geo.normals;
  const uv = geo.uvs;
  let checked = 0;

  for (let i = 0; i < p.length; i += 9) {
    if (n[i + 1] < 0.8) continue;
    const x0 = p[i], z0 = p[i + 2];
    const x1 = p[i + 3], z1 = p[i + 5];
    const x2 = p[i + 6], z2 = p[i + 8];
    const mx = (x0 + x1 + x2) / 3;
    const mz = (z0 + z1 + z2) / 3;
    // Skip triangles near the straight road end-caps where closest edge is perpendicular.
    const along = Math.abs(mx * dx + mz * dz);
    if (along > halfLen - 4) continue;

    const uvi = (i / 3) * 2;
    const u0 = uv[uvi], v0 = uv[uvi + 1];
    const u1 = uv[uvi + 2], v1 = uv[uvi + 3];
    const u2 = uv[uvi + 4], v2 = uv[uvi + 5];
    const ax1 = x1 - x0, az1 = z1 - z0;
    const ax2 = x2 - x0, az2 = z2 - z0;
    const det = ax1 * az2 - ax2 * az1;
    if (Math.abs(det) < 1e-5) continue;

    const dudx = ((u1 - u0) * az2 - (u2 - u0) * az1) / det;
    const dudz = (ax1 * (u2 - u0) - ax2 * (u1 - u0)) / det;
    const dvdx = ((v1 - v0) * az2 - (v2 - v0) * az1) / det;
    const dvdz = (ax1 * (v2 - v0) - ax2 * (v1 - v0)) / det;
    const sU = Math.hypot(dudx, dudz);
    const sV = Math.hypot(dvdx, dvdz);
    const ortho = (dudx * dvdx + dudz * dvdz) / (sU * sV);
    const alignDot = Math.abs((dvdx * dx + dvdz * dz) / sV);

    assert.ok(Math.abs(sU - 0.25) < 1e-3, `expected U scale 0.25, got ${sU}`);
    assert.ok(Math.abs(sV - 0.25) < 1e-3, `expected V scale 0.25, got ${sV}`);
    assert.ok(Math.abs(ortho) < 1e-3, `expected orthogonal UVs, got dot=${ortho}`);
    assert.ok(alignDot > 0.999, `expected V aligned to road angle, got |dot|=${alignDot}`);
    assert.ok(Math.min(u0, u1, u2) >= -1e-3 && Math.max(u0, u1, u2) <= 0.501, 'expected U in [0, 0.5]');
    checked++;
  }
  assert.ok(checked >= 4, `expected angled sidewalk triangles checked, got ${checked}`);
});

test('andenesPlanta: bent 45-degree corner keeps continuous sidewalk top UVs with zero shared seams', () => {
  const halfW = 3.0;
  const pts: Array<[number, number]> = [
    [-20, 0],
    [0, 0],
    [14, 14],
  ];
  const n = pts.length;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const lOffX = new Float32Array(n);
  const lOffZ = new Float32Array(n);
  const rOffX = new Float32Array(n);
  const rOffZ = new Float32Array(n);
  const ys = new Float32Array(n).fill(10);
  const ptsDm: number[] = [];
  for (let i = 0; i < n; i++) {
    xs[i] = pts[i][0];
    zs[i] = pts[i][1];
    ptsDm.push(Math.round(pts[i][0] * 10), Math.round(pts[i][1] * 10));
    const pPrev = pts[Math.max(0, i - 1)];
    const pNext = pts[Math.min(n - 1, i + 1)];
    const dx = pNext[0] - pPrev[0];
    const dz = pNext[1] - pPrev[1];
    const len = Math.hypot(dx, dz) || 1;
    lOffX[i] = (-dz / len) * halfW;
    lOffZ[i] = (dx / len) * halfW;
    rOffX[i] = (dz / len) * halfW;
    rOffZ[i] = (-dx / len) * halfW;
  }
  const road: AndenesPlantaProfile = {
    road: {
      osmId: 9101,
      name: '',
      roadClass: 3,
      widthM: halfW * 2,
      oneway: 0,
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm,
    },
    isBridge: false,
    halfW,
    count: n,
    xs,
    zs,
    lOffX,
    lOffZ,
    rOffX,
    rOffZ,
    leftYs: ys,
    rightYs: ys,
  };

  const res = buildAndenesFromPlanta({
    plantaUnificada: null,
    profiles: [road],
    junctions: [],
    tileSizeM: 100,
    tileCenterX: -5209.87,
    tileCenterZ: 13781.73,
    sidewalkWidthM: 2.0,
    sidewalkCurbHeightM: 0.14,
  });
  assert.ok(res.geometry);
  checkValidMesh(res.geometry);

  const p = res.geometry.positions;
  const nrm = res.geometry.normals;
  const uv = res.geometry.uvs;
  const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  type EdgeRef = { va: [number, number]; vb: [number, number]; uva: [number, number]; uvb: [number, number] };
  const edgeMap = new Map<string, EdgeRef[]>();

  for (let i = 0; i < p.length; i += 9) {
    if (nrm[i + 1] < 0.8) continue;
    const uvi = (i / 3) * 2;
    const verts: Array<[number, number]> = [
      [p[i], p[i + 2]],
      [p[i + 3], p[i + 5]],
      [p[i + 6], p[i + 8]],
    ];
    const uvs: Array<[number, number]> = [
      [uv[uvi], uv[uvi + 1]],
      [uv[uvi + 2], uv[uvi + 3]],
      [uv[uvi + 4], uv[uvi + 5]],
    ];
    for (let e = 0; e < 3; e++) {
      const f = (e + 1) % 3;
      const ka = key(verts[e][0], verts[e][1]);
      const kb = key(verts[f][0], verts[f][1]);
      const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      let list = edgeMap.get(ek);
      if (!list) {
        list = [];
        edgeMap.set(ek, list);
      }
      list.push({ va: verts[e], vb: verts[f], uva: uvs[e], uvb: uvs[f] });
    }
  }

  let sharedEdges = 0;
  let seams = 0;
  const wrapDiff = (x: number) => Math.abs(x - Math.round(x));
  for (const [, list] of edgeMap) {
    if (list.length !== 2) continue;
    const [e1, e2] = list;
    const mx = (e1.va[0] + e1.vb[0]) / 2;
    const mz = (e1.va[1] + e1.vb[1]) / 2;
    // Skip open dead-end road caps where left and right curbs meet behind the road endpoints.
    if (Math.hypot(mx - (-20), mz) < 4 || Math.hypot(mx - 14, mz - 14) < 4) continue;
    sharedEdges++;
    const sameOrder = key(e1.va[0], e1.va[1]) === key(e2.va[0], e2.va[1]);
    const uv2a = sameOrder ? e2.uva : e2.uvb;
    const uv2b = sameOrder ? e2.uvb : e2.uva;
    const du = Math.max(Math.abs(e1.uva[0] - uv2a[0]), Math.abs(e1.uvb[0] - uv2b[0]));
    const dv = Math.max(wrapDiff(e1.uva[1] - uv2a[1]), wrapDiff(e1.uvb[1] - uv2b[1]));
    if (du > 0.02 || dv > 0.02) seams++;
  }
  assert.ok(sharedEdges >= 20, `expected shared interior sidewalk edges, got ${sharedEdges}`);
  assert.equal(seams, 0, `expected zero UV seams across corner bend, got ${seams}`);
});

