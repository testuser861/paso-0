import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGodRaysState, projectLightToScreenUv } from './godRays';
import { computeSolarLightingState } from './solarLighting';
import type { WeatherState } from './types';

function makeWeather(current: WeatherState['current'], next = current, blend = 1): WeatherState {
  return {
    current,
    next,
    blend,
    cycleTimer: 90,
    lightningFlash: 0,
    nextLightningDelay: 6,
  };
}

test('screen-space god rays peak during broken clouds, haze, and golden hour while turning off in storms', () => {
  const partlyGolden = computeSolarLightingState(17.1, makeWeather('partly_cloudy'));
  const goldenRays = computeGodRaysState(partlyGolden, makeWeather('partly_cloudy'), true);
  assert.equal(goldenRays.enabled, true);
  assert.equal(goldenRays.isMoon, false);
  assert.ok(goldenRays.intensity > 0.55, `expected strong golden-hour rays, got ${goldenRays.intensity}`);
  assert.ok(goldenRays.discRadius >= 0.08 && goldenRays.discRadius <= 0.14);

  const calimaNoon = computeSolarLightingState(11.5, makeWeather('calima'));
  const calimaRays = computeGodRaysState(calimaNoon, makeWeather('calima'), true);
  assert.ok(calimaRays.intensity > 0.45, `expected calima rays, got ${calimaRays.intensity}`);

  const storm = computeSolarLightingState(15.0, makeWeather('storm'));
  const stormRays = computeGodRaysState(storm, makeWeather('storm'), true);
  assert.equal(stormRays.enabled, false);
  assert.equal(stormRays.intensity, 0);

  const hail = computeSolarLightingState(15.0, makeWeather('hail'));
  const hailRays = computeGodRaysState(hail, makeWeather('hail'), true);
  assert.equal(hailRays.enabled, false);
});

test('god rays respect quality toggle and clear moonlit nights emit cool silver moonbeams', () => {
  const clearNight = computeSolarLightingState(22.5, makeWeather('night_breeze'));
  const nightRays = computeGodRaysState(clearNight, makeWeather('night_breeze'), true);
  assert.equal(nightRays.enabled, true);
  assert.equal(nightRays.isMoon, true);
  assert.ok(nightRays.intensity > 0.1 && nightRays.intensity < 0.65);
  assert.ok(nightRays.colorB > nightRays.colorR, 'moonbeams should be cool blue-silver');
  assert.ok(nightRays.discRadius < 0.09, 'moon emitter disc radius should stay tight');

  const fogNight = computeSolarLightingState(22.5, makeWeather('night_fog'));
  const fogRays = computeGodRaysState(fogNight, makeWeather('night_fog'), true);
  assert.equal(fogRays.enabled, false);
  assert.equal(fogRays.intensity, 0);

  const off = computeGodRaysState(clearNight, makeWeather('night_breeze'), false);
  assert.equal(off.enabled, false);
  assert.equal(off.intensity, 0);
});

test('projectLightToScreenUv handles centered, offscreen-faded, and behind-camera light directions', () => {
  // Simple identity-like column-major view-proj mapping world (x, y, z) -> clip (x, y, -z, -z)
  // so looking down -Z projects (0, 0, -2000) to NDC (0, 0) -> UV (0.5, 0.5)
  const vp = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, -1, -1,
    0, 0, 0, 0,
  ];

  const center = projectLightToScreenUv(0, 0, 0, 0, 0, -1, vp);
  assert.equal(center.visible, true);
  assert.ok(Math.abs(center.u - 0.5) < 1e-4);
  assert.ok(Math.abs(center.v - 0.5) < 1e-4);
  assert.equal(center.edgeFade, 1);

  const behind = projectLightToScreenUv(0, 0, 0, 0, 0, 1, vp);
  assert.equal(behind.visible, false);
  assert.equal(behind.edgeFade, 0);

  const edge = projectLightToScreenUv(0, 0, 0, 0.85, 0.1, -0.52, vp);
  assert.equal(edge.visible, true);
  assert.ok(edge.edgeFade > 0 && edge.edgeFade < 1, `expected partial edgeFade, got ${edge.edgeFade}`);

  const farSide = projectLightToScreenUv(0, 0, 0, 1, 0, -0.1, vp);
  assert.equal(farSide.visible, false);
  assert.equal(farSide.edgeFade, 0);
});
