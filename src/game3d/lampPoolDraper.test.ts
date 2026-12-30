import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConformedLampPoolGeometryData } from './lampPoolDraper';
import { ABURRA_LAMP_VARIANT_SPECS } from '../world/streaming/aburraStreetLamps';
import type {
  RawIndexedGeometryData,
  RawNonIndexedGeometryData,
  TileOrientedPropInstance,
} from '../world/streaming/geometry/common';

function makeQuadNonIndexed(
  x0: number, z0: number, y0: number,
  x1: number, z1: number, y1: number,
  x2: number, z2: number, y2: number,
  x3: number, z3: number, y3: number,
  flipWinding = false
): RawNonIndexedGeometryData {
  // Quad vertices in XZ order: 0=(x0,z0), 1=(x1,z1), 2=(x2,z2), 3=(x3,z3)
  const tris = flipWinding
    ? [
        x0, y0, z0, x1, y1, z1, x2, y2, z2,
        x0, y0, z0, x2, y2, z2, x3, y3, z3,
      ]
    : [
        x0, y0, z0, x2, y2, z2, x1, y1, z1,
        x0, y0, z0, x3, y3, z3, x2, y2, z2,
      ];
  const vCount = tris.length / 3;
  return {
    positions: new Float32Array(tris),
    normals: new Float32Array(vCount * 3),
    uvs: new Float32Array(vCount * 2),
    colors: new Float32Array(vCount * 3).fill(1),
  };
}

function mergeNonIndexed(...parts: RawNonIndexedGeometryData[]): RawNonIndexedGeometryData {
  let totalPos = 0;
  for (const p of parts) totalPos += p.positions.length;
  const positions = new Float32Array(totalPos);
  let off = 0;
  for (const p of parts) {
    positions.set(p.positions, off);
    off += p.positions.length;
  }
  const vCount = totalPos / 3;
  return {
    positions,
    normals: new Float32Array(vCount * 3),
    uvs: new Float32Array(vCount * 2),
    colors: new Float32Array(vCount * 3).fill(1),
  };
}

function assertAllTrisCCWUpward(positions: Float32Array): void {
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i];
    const az = positions[i + 2];
    const bx = positions[i + 3];
    const bz = positions[i + 5];
    const cx = positions[i + 6];
    const cz = positions[i + 8];
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    assert.ok(ny > 0, `expected upward CCW triangle winding, got ny=${ny}`);
  }
}

test('conforms lamp pool exactly onto stepped road and sidewalk meshes without bridging the curb', () => {
  const lamp: TileOrientedPropInstance = {
    x: 0,
    y: 0.14,
    z: 0,
    rotY: 0, // +X points toward road
    hasSidewalk: true,
    slopeX: 0,
    slopeZ: 0,
    lampVariant: 'cobra',
  };
  const sidewalk = makeQuadNonIndexed(-4, -12, 0.14, 0.45, -12, 0.14, 0.45, 12, 0.14, -4, 12, 0.14);
  const curbFace = makeQuadNonIndexed(0.45, -12, 0.0, 0.45, -12, 0.14, 0.45, 12, 0.14, 0.45, 12, 0.0);
  const road = makeQuadNonIndexed(0.45, -12, 0.0, 12, -12, 0.0, 12, 12, 0.0, 0.45, 12, 0.0);

  const built = buildConformedLampPoolGeometryData(
    [lamp],
    { sidewalks: mergeNonIndexed(sidewalk, curbFace), roads: road },
    500
  );
  assert.ok(built, 'expected conformed lamp pool geometry');
  assert.ok(built.triangleCount >= 4);
  assert.equal(built.ranges.length, 1);
  assert.equal(built.ranges[0].startVert, 0);
  assert.equal(built.ranges[0].vertCount, built.vertexCount);
  assertAllTrisCCWUpward(built.positions);

  let swTris = 0;
  let rdTris = 0;
  for (let i = 0; i < built.vertexCount; i++) {
    assert.equal(built.poolOn[i], 1.0);
    assert.ok(built.poolLit[i] > 0.5, `expected strong illumination on flat ground, got ${built.poolLit[i]}`);
  }
  for (let i = 0; i < built.vertexCount; i += 3) {
    const x0 = built.positions[i * 3];
    const x1 = built.positions[(i + 1) * 3];
    const x2 = built.positions[(i + 2) * 3];
    const y0 = built.positions[i * 3 + 1];
    const y1 = built.positions[(i + 1) * 3 + 1];
    const y2 = built.positions[(i + 2) * 3 + 1];
    const minX = Math.min(x0, x1, x2);
    const maxX = Math.max(x0, x1, x2);
    const cx = (x0 + x1 + x2) / 3;
    assert.ok(!(minX < 0.449 && maxX > 0.451), `triangle bridges curb: [${minX}, ${maxX}]`);
    if (cx < 0.45) {
      for (const y of [y0, y1, y2]) {
        assert.ok(Math.abs(y - (0.14 + 0.032)) < 1e-4, `sidewalk tri y mismatch: ${y} at cx=${cx}`);
      }
      swTris++;
    } else {
      for (const y of [y0, y1, y2]) {
        assert.ok(Math.abs(y - 0.032) < 1e-4, `road tri y mismatch: ${y} at cx=${cx}`);
      }
      rdTris++;
    }
  }
  assert.ok(swTris > 0 && rdTris > 0, 'expected pool triangles on both sidewalk and road');
});

test('hugs curved/crowned road profile tightly and normalizes flipped triangle winding', () => {
  const lamp: TileOrientedPropInstance = {
    x: 0,
    y: 10.0,
    z: 0,
    rotY: 0,
    hasSidewalk: false,
    slopeX: 0,
    slopeZ: 0.08,
    lampVariant: 'cobra',
  };
  const segs: RawNonIndexedGeometryData[] = [];
  const curveY = (z: number) => 10.0 + z * 0.06 + Math.sin(z * 0.18) * 0.35;
  for (let z = -14; z < 14; z += 2) {
    const y0 = curveY(z);
    const y1 = curveY(z + 2);
    // Intentionally flip winding on every other segment to verify CW->CCW correction
    segs.push(makeQuadNonIndexed(-4, z, y0, 10, z, y0, 10, z + 2, y1, -4, z + 2, y1, (z / 2) % 2 === 0));
  }
  const built = buildConformedLampPoolGeometryData([lamp], { roads: mergeNonIndexed(...segs) }, 500);
  assert.ok(built);
  assertAllTrisCCWUpward(built.positions);

  for (let i = 0; i < built.vertexCount; i++) {
    const x = built.positions[i * 3];
    const y = built.positions[i * 3 + 1];
    const z = built.positions[i * 3 + 2];
    const spec = ABURRA_LAMP_VARIANT_SPECS.cobra;
    assert.ok(x >= spec.poolXMin - 0.05 && x <= spec.poolXMax + 0.05, `x=${x} outside clip bounds`);
    assert.ok(z >= -spec.poolRZ - 0.05 && z <= spec.poolRZ + 0.05, `z=${z} outside clip bounds`);
    // Each vertex must lie very close to the curved road mesh (within triangle chord + lift)
    assert.ok(Math.abs(y - (curveY(z) + 0.032)) < 0.08, `vertex floated/sank at z=${z}: y=${y} vs ${curveY(z)}`);
  }
});

test('excludes overpasses, underpasses, soffits, and narrow bridge parapet top caps', () => {
  const lamp: TileOrientedPropInstance = {
    x: 0,
    y: 5.0,
    z: 0,
    rotY: 0,
    hasSidewalk: false,
    slopeX: 0,
    slopeZ: 0,
    lampVariant: 'avenue',
  };
  const bridgeDeck = makeQuadNonIndexed(-2, -14, 5.0, 12, -14, 5.0, 12, 14, 5.0, -2, 14, 5.0);
  const parapetCap = makeQuadNonIndexed(-0.3, -14, 5.85, 0.05, -14, 5.85, 0.05, 14, 5.85, -0.3, 14, 5.85);
  const lowerStreet = makeQuadNonIndexed(-4, -14, -0.5, 14, -14, -0.5, 14, 14, -0.5, -4, 14, -0.5);
  const upperOverpass = makeQuadNonIndexed(-4, -14, 10.8, 14, -14, 10.8, 14, 14, 10.8, -4, 14, 10.8);

  const built = buildConformedLampPoolGeometryData(
    [lamp],
    {
      bridges: mergeNonIndexed(bridgeDeck, parapetCap, upperOverpass),
      roads: lowerStreet,
    },
    500
  );
  assert.ok(built);
  assert.ok(built.triangleCount > 0);
  for (let i = 0; i < built.vertexCount; i++) {
    const y = built.positions[i * 3 + 1];
    assert.ok(Math.abs(y - 5.032) < 1e-4, `unexpected bleed onto non-deck surface: y=${y}`);
  }
});

test('supports indexed terrain meshes, rotated lamps, and independent per-lamp vertex ranges', () => {
  const terrain: RawIndexedGeometryData = {
    positions: new Float32Array([
      -40, 2.0, -40,
      40, 2.0, -40,
      40, 2.0, 40,
      -40, 2.0, 40,
    ]),
    normals: new Float32Array(12),
    uvs: new Float32Array(8),
    colors: new Float32Array(12).fill(1),
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
  };
  const lamps: TileOrientedPropInstance[] = [
    { x: -15, y: 2.0, z: 0, rotY: Math.PI * 0.5, lampVariant: 'ornamental' },
    { x: 15, y: 2.0, z: 0, rotY: -Math.PI * 0.25, lampVariant: 'cobra' },
  ];
  const built = buildConformedLampPoolGeometryData(lamps, { terrain }, 500);
  assert.ok(built);
  assert.equal(built.ranges.length, 2);
  assert.ok(built.ranges[0].vertCount > 0 && built.ranges[1].vertCount > 0);
  assert.equal(built.ranges[0].startVert + built.ranges[0].vertCount, built.ranges[1].startVert);
  assert.equal(built.ranges[1].startVert + built.ranges[1].vertCount, built.vertexCount);
});

test('handles a dense 96-lamp tile within streaming budget', () => {
  const roadSegs: RawNonIndexedGeometryData[] = [];
  for (let lane = -160; lane <= 160; lane += 80) {
    for (let z = -220; z < 220; z += 10) {
      const y0 = Math.sin((z + lane) * 0.02) * 2.0;
      const y1 = Math.sin((z + 10 + lane) * 0.02) * 2.0;
      roadSegs.push(makeQuadNonIndexed(lane - 5, z, y0, lane + 5, z, y0, lane + 5, z + 10, y1, lane - 5, z + 10, y1));
    }
  }
  const lamps: TileOrientedPropInstance[] = [];
  for (let i = 0; i < 96; i++) {
    const lane = -160 + (i % 5) * 80;
    const z = -200 + Math.floor(i / 5) * 22;
    const y = Math.sin((z + lane) * 0.02) * 2.0;
    lamps.push({
      x: lane - 5.4,
      y: y + 0.14,
      z,
      rotY: 0,
      hasSidewalk: true,
      slopeX: 0,
      slopeZ: Math.cos((z + lane) * 0.02) * 0.04,
      lampVariant: i % 3 === 0 ? 'avenue' : 'cobra',
    });
  }
  const roads = mergeNonIndexed(...roadSegs);
  const t0 = performance.now();
  const built = buildConformedLampPoolGeometryData(lamps, { roads }, 500);
  const ms = performance.now() - t0;
  assert.ok(built && built.triangleCount > 200);
  assert.ok(ms < 100, `dense 96-lamp draping too slow: ${ms.toFixed(1)} ms`);
});
