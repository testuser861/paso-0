import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECORDING_HEIGHT,
  RECORDING_WIDTH,
  buildRecordingFilename,
  computeContainFitRect,
  formatRecordingDuration,
} from './gameRecorder';

test('gameRecorder: contain-fit scales 16:9 cleanly and letterboxes non-16:9 viewports inside 1280x720', () => {
  assert.equal(RECORDING_WIDTH, 1280);
  assert.equal(RECORDING_HEIGHT, 720);

  const exact = computeContainFitRect(1920, 1080, 1280, 720);
  assert.deepEqual(exact, { x: 0, y: 0, w: 1280, h: 720 });

  const tall = computeContainFitRect(800, 900, 1280, 720);
  assert.equal(tall.h, 720);
  assert.equal(tall.y, 0);
  assert.equal(tall.w, 640);
  assert.equal(tall.x, 320);

  const ultrawide = computeContainFitRect(2560, 720, 1280, 720);
  assert.equal(ultrawide.w, 1280);
  assert.equal(ultrawide.x, 0);
  assert.equal(ultrawide.h, 360);
  assert.equal(ultrawide.y, 180);
});

test('gameRecorder: formats filename and duration consistently', () => {
  const dt = new Date(2026, 11, 21, 18, 5, 9);
  assert.equal(buildRecordingFilename(dt, 'video/webm;codecs=vp9,opus'), 'caldas-720p-20261221-180509.webm');
  assert.equal(buildRecordingFilename(dt, 'video/mp4'), 'caldas-720p-20261221-180509.mp4');

  assert.equal(formatRecordingDuration(0), '00:00');
  assert.equal(formatRecordingDuration(65.9), '01:05');
  assert.equal(formatRecordingDuration(-4), '00:00');
});
