import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAB_DEFAULT_CAMERA_NEAR,
  LAB_MAX_CAMERA_Y_OFFSET_M,
  LAB_MAX_DISTANCE_M,
  LAB_MAX_PITCH_RAD,
  LAB_MIN_CAMERA_NEAR,
  LAB_MIN_CAMERA_Y_OFFSET_M,
  LAB_MIN_DISTANCE_M,
  LAB_MIN_PITCH_RAD,
  clampLabCameraYOffset,
  clampLabDistance,
  clampLabPitch,
  computeLabCameraNear,
  computeLabPanSpeed,
  computeLabVerticalSpeed,
  resolveLabWheelDelta,
  stepLabCameraYOffsetByWheel,
  stepLabDistanceByWheel,
} from './labCameraMath';

test('clampLabDistance allows ultra-close zoom down to 0.3 m and caps far zoom', () => {
  assert.equal(clampLabDistance(0.05), LAB_MIN_DISTANCE_M);
  assert.equal(clampLabDistance(0.5), 0.5);
  assert.equal(clampLabDistance(12), 12);
  assert.equal(clampLabDistance(9999), LAB_MAX_DISTANCE_M);
  assert.equal(clampLabDistance(Number.NaN), 175);
});

test('stepLabDistanceByWheel zooms smoothly below old 2.5 m floor', () => {
  let d = 2.5;
  for (let i = 0; i < 25; i++) {
    d = stepLabDistanceByWheel(d, -100);
  }
  assert.equal(d, LAB_MIN_DISTANCE_M);
  assert.ok(stepLabDistanceByWheel(1.0, 100) > 1.0);
});

test('clampLabPitch permits negative pitch for looking below ground', () => {
  assert.equal(clampLabPitch(-3), LAB_MIN_PITCH_RAD);
  assert.equal(clampLabPitch(-0.75), -0.75);
  assert.equal(clampLabPitch(0), 0);
  assert.equal(clampLabPitch(2.5), LAB_MAX_PITCH_RAD);
  assert.equal(clampLabPitch(Number.POSITIVE_INFINITY), 0.78);
});

test('clampLabCameraYOffset supports underground and elevated targets', () => {
  assert.equal(clampLabCameraYOffset(-500), LAB_MIN_CAMERA_Y_OFFSET_M);
  assert.equal(clampLabCameraYOffset(-12), -12);
  assert.equal(clampLabCameraYOffset(0), 0);
  assert.equal(clampLabCameraYOffset(500), LAB_MAX_CAMERA_Y_OFFSET_M);
  assert.equal(clampLabCameraYOffset(Number.NaN), 0);
});

test('resolveLabWheelDelta falls back to deltaX when Shift swaps wheel axis', () => {
  assert.equal(resolveLabWheelDelta(120, 0), 120);
  assert.equal(resolveLabWheelDelta(0, -100), -100);
  assert.equal(resolveLabWheelDelta(5, -80), -80);
});

test('stepLabCameraYOffsetByWheel lowers on scroll down and raises on scroll up', () => {
  const lowered = stepLabCameraYOffsetByWheel(0, 10, 100);
  const raised = stepLabCameraYOffsetByWheel(lowered, 10, -100);
  assert.ok(lowered < 0);
  assert.equal(raised, 0);
  assert.ok(stepLabCameraYOffsetByWheel(0, 0.5, 100) === -0.5);
});

test('computeLabCameraNear scales down close to surface and preserves 0.5 m far out', () => {
  assert.equal(computeLabCameraNear(100), LAB_DEFAULT_CAMERA_NEAR);
  assert.equal(computeLabCameraNear(10), LAB_DEFAULT_CAMERA_NEAR);
  assert.equal(computeLabCameraNear(1.0), 0.15);
  assert.equal(computeLabCameraNear(0.3), LAB_MIN_CAMERA_NEAR);
});

test('computeLabPanSpeed and computeLabVerticalSpeed scale gracefully with zoom', () => {
  const closePan = computeLabPanSpeed(0.5, 0.016);
  const farPan = computeLabPanSpeed(100, 0.016);
  assert.ok(closePan < 0.02);
  assert.ok(farPan > closePan * 50);

  const closeVert = computeLabVerticalSpeed(1, 0.016);
  const midVert = computeLabVerticalSpeed(40, 0.016);
  const farVert = computeLabVerticalSpeed(500, 0.016);
  assert.ok(closeVert > 0);
  assert.ok(midVert > closeVert);
  assert.ok(farVert <= 48 * 0.016 + 1e-9);
});
