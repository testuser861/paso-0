import assert from 'node:assert/strict';
import test from 'node:test';
import { computeBloomPassParams, shouldUseHalfFloatSceneTarget } from './postProcess3d';
import { getPresetSettings } from '../game/graphicsSettings';

test('shouldUseHalfFloatSceneTarget reserves HalfFloatType exclusively for TAA', () => {
  // Default / preset modes without TAA use UnsignedByteType (halves VRAM & bandwidth)
  assert.equal(shouldUseHalfFloatSceneTarget(true, getPresetSettings('low')), false);
  assert.equal(shouldUseHalfFloatSceneTarget(true, getPresetSettings('medium')), false);
  assert.equal(shouldUseHalfFloatSceneTarget(true, getPresetSettings('high')), false);
  assert.equal(shouldUseHalfFloatSceneTarget(true, getPresetSettings('ultra')), false);

  // Explicit FXAA / off stay UnsignedByteType
  assert.equal(shouldUseHalfFloatSceneTarget(true, { antiAliasing: 'off' }), false);
  assert.equal(shouldUseHalfFloatSceneTarget(true, { antiAliasing: 'fxaa' }), false);

  // TAA uses HalfFloatType only when the GPU supports half-float color buffers
  assert.equal(shouldUseHalfFloatSceneTarget(true, { antiAliasing: 'taa' }), true);
  assert.equal(shouldUseHalfFloatSceneTarget(false, { antiAliasing: 'taa' }), false);
});

test('computeBloomPassParams skips bloom in bright clear daylight and ramps cleanly into twilight, rain, and night', () => {
  const clearDay = computeBloomPassParams(false, 0, 0, 0);
  assert.equal(clearDay.enabled, false);
  assert.equal(clearDay.strength, 0);

  const clearDayHdr = computeBloomPassParams(true, 0, 0, 0);
  assert.equal(clearDayHdr.enabled, false);
  assert.equal(clearDayHdr.strength, 0);

  // Smooth transition ramp during early dusk
  const earlyDusk = computeBloomPassParams(false, 0, 0.09, 0);
  assert.equal(earlyDusk.enabled, true);
  assert.ok(earlyDusk.strength > 0 && earlyDusk.strength < 0.25);

  // Full twilight / rain / night preserve previous thresholds & strengths
  const dusk = computeBloomPassParams(false, 0, 0.5, 0);
  assert.equal(dusk.enabled, true);
  assert.ok(Math.abs(dusk.strength - (0.20 + 0.5 * 0.16)) < 1e-6);

  const rain = computeBloomPassParams(false, 0, 0, 0.8);
  assert.equal(rain.enabled, true);
  assert.ok(rain.threshold < clearDay.threshold);
  assert.ok(Math.abs(rain.strength - (0.20 + 0.8 * 0.14)) < 1e-6);

  const night = computeBloomPassParams(false, 1, 0, 0);
  assert.equal(night.enabled, true);
  assert.ok(night.threshold < rain.threshold);
  assert.ok(Math.abs(night.strength - (0.20 + 0.34)) < 1e-6);

  const nightHdr = computeBloomPassParams(true, 1, 0, 0);
  assert.equal(nightHdr.enabled, true);
  assert.ok(Math.abs(nightHdr.strength - (0.24 + 0.34)) < 1e-6);
});
