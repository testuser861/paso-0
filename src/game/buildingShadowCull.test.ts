import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldBuildingChunkCastShadow,
  shouldRefreshDynamicShadowMap,
} from './buildingShadowCull';
import { sampleOutdoorEnvHdr } from './outdoorEnvMath';
import { computeSolarArc } from './solarLighting';

test('building directly between sun and player casts shadow even far beyond camera frustum', () => {
  // Sun is to the East (+X); building is 130m East of player (sunward corridor)
  const cast = shouldBuildingChunkCastShadow(
    130, 0, 28,
    0, 0,
    0.85, 0,
    62, 172,
    true
  );
  assert.equal(cast, true);
});

test('building directly behind the shadow box away from the sun is culled from shadow pass', () => {
  // Sun is to the East (+X); building is 150m West (-X, opposite side of sun)
  const cast = shouldBuildingChunkCastShadow(
    -150, 0, 28,
    0, 0,
    0.85, 0,
    62, 172,
    true
  );
  assert.equal(cast, false);
});

test('building far off to the perpendicular side of the sun corridor is culled', () => {
  // Sun is East (+X); building is 180m North (+Z)
  const cast = shouldBuildingChunkCastShadow(
    20, 180, 22,
    0, 0,
    0.9, 0,
    62, 172,
    true
  );
  assert.equal(cast, false);
});

test('building straddling the shadow frustum casts shadow regardless of sun angle', () => {
  const cast = shouldBuildingChunkCastShadow(
    -50, 50, 25,
    0, 0,
    0.9, 0,
    62, 172,
    true
  );
  assert.equal(cast, true);
});

test('disabling shadows immediately disables all building shadow casters', () => {
  assert.equal(
    shouldBuildingChunkCastShadow(20, 0, 25, 0, 0, 1, 0, 62, 172, false),
    false
  );
});

test('night environment cubemap has no harsh hardcoded overhead moon hotspot', () => {
  const moonPeak = sampleOutdoorEnvHdr(-0.46, 0.72, -0.52, 'night');
  assert.ok(
    moonPeak[0] < 0.45 && moonPeak[1] < 0.5 && moonPeak[2] < 0.6,
    `Night cubemap peak (${moonPeak.map((v) => v.toFixed(2)).join(',')}) must stay soft so unshadowed IBL does not mimic an overhead moon`
  );
});

test('directional key light matches low moon direction rather than floating overhead', () => {
  for (const hour of [18.7, 19.0, 5.0, 5.3]) {
    const arc = computeSolarArc(hour);
    const dot =
      arc.keyLightDir.x * arc.moonDir.x +
      arc.keyLightDir.y * arc.moonDir.y +
      arc.keyLightDir.z * arc.moonDir.z;
    assert.ok(
      dot > 0.999,
      `At ${hour}h keyLightDir should match moonDir (dot=${dot.toFixed(4)})`
    );
  }
});

test('shadow map refreshes immediately when driving straight along low sun ray even if light snap did not move', () => {
  // Simulates driving 0.33m forward (~20 m/s @ 60fps) straight away from a low sun before minIntervalSec elapses
  const refresh = shouldRefreshDynamicShadowMap({
    settingsChanged: false,
    hasPreviousRefresh: true,
    shadowLightMoved: false,
    simTimeSec: 10.016,
    lastRefreshTimeSec: 10.0,
    minIntervalSec: 0.06,
    focusX: 0.33,
    focusY: 0,
    focusZ: 0,
    lastFocusX: 0,
    lastFocusY: 0,
    lastFocusZ: 0,
    inVehicle: true,
    vehicleMoving: true,
  });
  assert.equal(refresh, true);
});

test('shadow map refreshes on vehicle motion or 3D displacement even at low speed along light axis', () => {
  assert.equal(
    shouldRefreshDynamicShadowMap({
      settingsChanged: false,
      hasPreviousRefresh: true,
      shadowLightMoved: false,
      simTimeSec: 10.016,
      lastRefreshTimeSec: 10.0,
      minIntervalSec: 0.06,
      focusX: 0.025,
      focusY: 0,
      focusZ: 0,
      lastFocusX: 0,
      lastFocusY: 0,
      lastFocusZ: 0,
      inVehicle: true,
      vehicleMoving: false,
    }),
    true
  );

  // Stationary parked car keeps throttling between refreshes
  assert.equal(
    shouldRefreshDynamicShadowMap({
      settingsChanged: false,
      hasPreviousRefresh: true,
      shadowLightMoved: false,
      simTimeSec: 10.016,
      lastRefreshTimeSec: 10.0,
      minIntervalSec: 0.06,
      focusX: 0,
      focusY: 0,
      focusZ: 0,
      lastFocusX: 0,
      lastFocusY: 0,
      lastFocusZ: 0,
      inVehicle: true,
      vehicleMoving: false,
    }),
    false
  );
});

test('shadow map refreshes on foot displacement and throttles when standing still', () => {
  assert.equal(
    shouldRefreshDynamicShadowMap({
      settingsChanged: false,
      hasPreviousRefresh: true,
      shadowLightMoved: false,
      simTimeSec: 10.016,
      lastRefreshTimeSec: 10.0,
      minIntervalSec: 0.12,
      focusX: 0.05,
      focusY: 0,
      focusZ: 0,
      lastFocusX: 0,
      lastFocusY: 0,
      lastFocusZ: 0,
      inVehicle: false,
      vehicleMoving: false,
    }),
    true
  );
  assert.equal(
    shouldRefreshDynamicShadowMap({
      settingsChanged: false,
      hasPreviousRefresh: true,
      shadowLightMoved: false,
      simTimeSec: 10.05,
      lastRefreshTimeSec: 10.0,
      minIntervalSec: 0.12,
      focusX: 0,
      focusY: 0,
      focusZ: 0,
      lastFocusX: 0,
      lastFocusY: 0,
      lastFocusZ: 0,
      inVehicle: false,
      vehicleMoving: false,
    }),
    false
  );
});

