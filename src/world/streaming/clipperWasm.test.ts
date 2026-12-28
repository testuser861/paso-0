import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipperDifferencePaths,
  clipperDifferencePolyTree,
  clipperInflatePaths,
  clipperIntersectPolyTree,
  clipperUnionPaths,
  getClipperEngineName,
  isClipperWasmReady,
} from './experimental/clipperWasm';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function areaInt(ring: ReadonlyArray<{ X: number; Y: number }>): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.X * b.Y - b.X * a.Y;
  }
  return s * 0.5;
}

test('Clipper2 WASM initializes in Node and reports clipper2-wasm engine', () => {
  assert.equal(isClipperWasmReady(), true);
  assert.equal(getClipperEngineName(), 'clipper2-wasm');
});

test('Clipper2 WASM boolean and offset operations preserve expected areas and winding', () => {
  const sqA = [
    { X: 0, Y: 0 },
    { X: 1000, Y: 0 },
    { X: 1000, Y: 1000 },
    { X: 0, Y: 1000 },
  ];
  const sqB = [
    { X: 500, Y: 0 },
    { X: 1500, Y: 0 },
    { X: 1500, Y: 1000 },
    { X: 500, Y: 1000 },
  ];
  const inner = [
    { X: 250, Y: 250 },
    { X: 750, Y: 250 },
    { X: 750, Y: 750 },
    { X: 250, Y: 750 },
  ];

  const union = clipperUnionPaths([sqA, sqB]);
  assert.equal(union.length, 1);
  assert.equal(Math.round(Math.abs(areaInt(union[0]))), 1_500_000);

  const diff = clipperDifferencePaths([sqA], [sqB]);
  assert.equal(diff.length, 1);
  assert.equal(Math.round(Math.abs(areaInt(diff[0]))), 500_000);

  const interTree = clipperIntersectPolyTree([sqA], [sqB]);
  assert.equal(interTree.length, 1);
  assert.ok(areaInt(interTree[0].outer) > 0, 'outer ring must be CCW');
  assert.equal(Math.round(areaInt(interTree[0].outer)), 500_000);
  assert.equal(interTree[0].holes.length, 0);

  const diffTree = clipperDifferencePolyTree([sqA], [inner]);
  assert.equal(diffTree.length, 1);
  assert.ok(areaInt(diffTree[0].outer) > 0, 'outer ring must be CCW');
  assert.equal(diffTree[0].holes.length, 1);
  assert.ok(areaInt(diffTree[0].holes[0]) < 0, 'hole ring must be CW');
  assert.equal(Math.round(areaInt(diffTree[0].outer) + areaInt(diffTree[0].holes[0])), 750_000);

  const inflatedMiter = clipperInflatePaths([sqA], 100, 2);
  assert.equal(inflatedMiter.length, 1);
  assert.equal(Math.round(Math.abs(areaInt(inflatedMiter[0]))), 1_440_000);

  const inflatedDefault = clipperInflatePaths([sqA], 100);
  assert.equal(inflatedDefault.length, 1);
  assert.ok(Math.abs(areaInt(inflatedDefault[0])) < 1_440_000 && Math.abs(areaInt(inflatedDefault[0])) > 1_400_000);
});
