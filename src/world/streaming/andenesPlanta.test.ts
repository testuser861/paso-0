import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAndenesFromPlanta,
  type AndenesPlantaProfile,
} from './experimental/andenesPlanta';
import type { RenderRoad, TileData } from './types';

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
