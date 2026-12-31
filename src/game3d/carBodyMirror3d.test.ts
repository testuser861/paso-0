import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCarMirrorAboveGroundWeight,
  computeCarMirrorClearcoatFresnel,
  computeCarMirrorDayClearBoost,
  computeCarMirrorEnvBoost,
  computeCarMirrorEnvObjectBoost,
  computeCarMirrorEnvSideMask,
  computeCarMirrorLayerWeights,
  computeCarMirrorRayValidity,
  computeCarMirrorSelfExclusion,
  computeCarMirrorSolarPresence,
  computeCarMirrorTopMask,
  computeCarMirrorUniformStrength,
  computeDamagedMirrorGloss,
  CAR_MIRROR_UPDATE_INTERVAL_FRAMES,
  computeMirrorTargetSize,
  getVehicleMirrorGloss,
  shouldUpdateCarMirrorBuffer,
} from './carBodyMirror3d';
import { computeSolarLightingState } from '../game/solarLighting';

test('computeMirrorTargetSize produces smooth bounded low-res dimensions for GPU and software WebGL', () => {
  const gpuStd = computeMirrorTargetSize(1280, 720, false);
  assert.equal(gpuStd.width, 192);
  assert.equal(gpuStd.height, 108);

  const gpuHalf = computeMirrorTargetSize(720, 450, false);
  assert.ok(gpuHalf.width >= 128 && gpuHalf.width <= 192);
  assert.ok(gpuHalf.height >= 72 && gpuHalf.height <= 108);

  const gpu4k = computeMirrorTargetSize(3840, 2160, false);
  assert.ok(gpu4k.width <= 192 && gpu4k.height <= 108);
  assert.equal(gpu4k.width, 192);
  assert.equal(gpu4k.height, 108);

  const sw = computeMirrorTargetSize(1440, 900, true);
  assert.ok(sw.width <= 160 && sw.height <= 90);
  assert.ok(sw.width >= 128 && sw.height >= 72);

  const tiny = computeMirrorTargetSize(64, 48, false);
  assert.ok(tiny.width >= 32 && tiny.height >= 32);
});

test('computeCarMirrorUniformStrength returns 0 when unready/disabled and scales subtly up to 0.68', () => {
  assert.equal(computeCarMirrorUniformStrength(0, true), 0);
  assert.equal(computeCarMirrorUniformStrength(50, false), 0);
  assert.equal(computeCarMirrorUniformStrength(NaN, true), 0);

  const subtle = computeCarMirrorUniformStrength(35, true);
  assert.ok(subtle > 0.20 && subtle < 0.28, `expected subtle strength, got ${subtle}`);
  assert.equal(computeCarMirrorUniformStrength(100, true), 0.68);
  assert.equal(computeCarMirrorUniformStrength(250, true), 0.68);
});

test('vehicle mirror gloss reflects material type and fades down cleanly on damage or explosion', () => {
  assert.ok(getVehicleMirrorGloss('bus') < getVehicleMirrorGloss('taxi'));
  assert.ok(getVehicleMirrorGloss('police') >= getVehicleMirrorGloss('taxi'));
  assert.equal(getVehicleMirrorGloss('zapatico'), getVehicleMirrorGloss('taxi'));

  assert.equal(computeDamagedMirrorGloss('taxi', 100, 100, false), 0.96);
  assert.equal(computeDamagedMirrorGloss('zapatico', 100, 100, false), 0.96);
  assert.ok(computeDamagedMirrorGloss('taxi', 20, 100, false) < 0.65);
  assert.equal(computeDamagedMirrorGloss('taxi', 0, 100, true), 0);
  assert.equal(computeDamagedMirrorGloss('zapatico', 0, 100, true), 0);
});

test('daytime clear-sky mirror boost peaks on clear noon and drops with clouds, rain, storm, and night', () => {
  const weather = (kind: 'clear' | 'fog' | 'rain' | 'storm' | 'night') => ({
    current: kind,
    next: kind,
    blend: 1,
    cycleTimer: 60,
    lightningFlash: 0,
    nextLightningDelay: 6,
  });

  const clearNoon = computeSolarLightingState(12.0, weather('clear'));
  const fogNoon = computeSolarLightingState(12.0, weather('fog'));
  const rainNoon = computeSolarLightingState(12.0, weather('rain'));
  const stormNoon = computeSolarLightingState(12.0, weather('storm'));
  const clearNight = computeSolarLightingState(23.0, weather('night'));

  assert.equal(clearNoon.clearSkyFactor, 1);
  assert.ok(fogNoon.clearSkyFactor < clearNoon.clearSkyFactor);
  assert.ok(rainNoon.clearSkyFactor < fogNoon.clearSkyFactor);
  assert.ok(stormNoon.clearSkyFactor < rainNoon.clearSkyFactor);

  assert.equal(computeCarMirrorDayClearBoost(clearNoon.nightAmount, clearNoon.clearSkyFactor), 1);
  assert.equal(computeCarMirrorDayClearBoost(clearNight.nightAmount, clearNight.clearSkyFactor), 0);
  assert.equal(computeCarMirrorDayClearBoost(NaN, NaN), 0);

  const boostClearDay = computeCarMirrorEnvBoost(clearNoon.nightAmount, clearNoon.rainAmount, clearNoon.clearSkyFactor);
  const boostFogDay = computeCarMirrorEnvBoost(fogNoon.nightAmount, fogNoon.rainAmount, fogNoon.clearSkyFactor);
  const boostRainDay = computeCarMirrorEnvBoost(rainNoon.nightAmount, rainNoon.rainAmount, rainNoon.clearSkyFactor);
  const boostStormDay = computeCarMirrorEnvBoost(stormNoon.nightAmount, stormNoon.rainAmount, stormNoon.clearSkyFactor);
  const boostNight = computeCarMirrorEnvBoost(clearNight.nightAmount, clearNight.rainAmount, clearNight.clearSkyFactor);

  assert.ok(boostClearDay > boostFogDay, `clear ${boostClearDay} should exceed fog ${boostFogDay}`);
  assert.ok(boostFogDay > boostRainDay, `fog ${boostFogDay} should exceed rain ${boostRainDay}`);
  assert.ok(boostRainDay > boostStormDay, `rain ${boostRainDay} should exceed storm ${boostStormDay}`);
  assert.ok(boostStormDay > boostNight, `storm ${boostStormDay} should exceed night ${boostNight}`);
  assert.ok(boostClearDay > 1.45, `clear day boost should be noticeably higher than baseline, got ${boostClearDay}`);
});

test('skybox stays prominent 24/7 while environment-object reflections scale with sky clarity and sun elevation', () => {
  const clearNoon = computeCarMirrorLayerWeights(0.0, 1.0, 12.0, 0.97);
  const clearAfternoon = computeCarMirrorLayerWeights(0.0, 1.0, 15.5, 0.62);
  const sunset = computeCarMirrorLayerWeights(0.35, 1.0, 17.8, 0.22);
  const fogNoon = computeCarMirrorLayerWeights(0.06, 0.516, 12.0, 0.97);
  const rainNoon = computeCarMirrorLayerWeights(0.16, 0.366, 12.0, 0.97);
  const stormNoon = computeCarMirrorLayerWeights(0.42, 0.208, 12.0, 0.97);
  const night = computeCarMirrorLayerWeights(1.0, 0.965, 22.5, -0.80);

  // Skybox remains active in all conditions (weights stay normalized to 1)
  assert.ok(Math.abs(clearNoon.skyWeight + clearNoon.screenWeight - 1) < 1e-9);
  assert.ok(clearNoon.skyWeight > 0.32);
  assert.ok(night.skyWeight > 0.38, `expected skybox reflection to remain active at night, got ${night.skyWeight}`);

  // Environment-object reflections scale strongly on clear, high-sun days and remain strong at night
  assert.ok(clearNoon.screenWeight > clearAfternoon.screenWeight);
  assert.ok(clearNoon.screenWeight > fogNoon.screenWeight);
  assert.ok(fogNoon.screenWeight > rainNoon.screenWeight);
  assert.ok(clearNoon.screenWeight > night.screenWeight);
  assert.ok(clearNoon.screenWeight > 0.58, `expected strong clear high-sun object reflection > 0.58, got ${clearNoon.screenWeight}`);
  assert.ok(night.screenWeight > 0.52, `expected strong nighttime environment-object reflection > 0.52, got ${night.screenWeight}`);

  // Pure boost checks
  assert.equal(computeCarMirrorEnvObjectBoost(1.0, -0.5, 1.0), 0);
  assert.equal(computeCarMirrorEnvObjectBoost(0.0, 0.9, 0.0), 0);
  assert.ok(computeCarMirrorEnvObjectBoost(1.0, 0.95, 0.0) > computeCarMirrorEnvObjectBoost(1.0, 0.25, 0.0));
  assert.ok(computeCarMirrorEnvObjectBoost(1.0, 0.95, 0.0) > computeCarMirrorEnvObjectBoost(0.5, 0.95, 0.0));
});

test('environment side mask lets doors and fenders reflect the world while keeping skirts and underside at zero', () => {
  assert.equal(computeCarMirrorEnvSideMask(1.64, 1.0), 1);
  assert.equal(computeCarMirrorEnvSideMask(0.0, 0.98), 1);
  assert.ok(computeCarMirrorEnvSideMask(0.96, 0.0) > 0.85, 'upper door should reflect passing environment');
  assert.ok(computeCarMirrorEnvSideMask(0.72, 0.0) > 0.85, 'mid door should reflect passing environment');
  assert.ok(computeCarMirrorEnvSideMask(0.52, 0.0) > 0.1 && computeCarMirrorEnvSideMask(0.52, 0.0) < 0.7);
  assert.equal(computeCarMirrorEnvSideMask(0.35, 0.0), 0);
  assert.equal(computeCarMirrorEnvSideMask(0.90, -0.35), 0);
  assert.equal(computeCarMirrorEnvSideMask(NaN, 0.0), 0);
});

test('solar-hour mirror presence fades gradually across sunset into night and back up at dawn', () => {
  assert.equal(computeCarMirrorSolarPresence(12.0), 1.0);
  assert.equal(computeCarMirrorSolarPresence(16.5), 1.0);

  const p1730 = computeCarMirrorSolarPresence(17.5);
  const p1800 = computeCarMirrorSolarPresence(18.0);
  const p1830 = computeCarMirrorSolarPresence(18.5);
  const p1930 = computeCarMirrorSolarPresence(19.5);
  const p2300 = computeCarMirrorSolarPresence(23.0);
  const p0000 = computeCarMirrorSolarPresence(0.0);
  const p0430 = computeCarMirrorSolarPresence(4.5);

  assert.ok(p1730 < 1.0 && p1730 > p1800);
  assert.ok(p1800 > p1830 && p1830 > p1930);
  assert.equal(p1930, p2300);
  assert.equal(p2300, p0000);
  assert.equal(p0000, p0430);
  assert.ok(p1930 > 0.70 && p1930 < 0.85, `expected prominent active night presence, got ${p1930}`);

  const p0500 = computeCarMirrorSolarPresence(5.0);
  const p0600 = computeCarMirrorSolarPresence(6.0);
  const p0700 = computeCarMirrorSolarPresence(7.0);
  assert.ok(p0500 < p0600 && p0600 < p0700);
  assert.equal(p0700, 1.0);

  assert.equal(computeCarMirrorSolarPresence(24.0), p0000);
  assert.equal(computeCarMirrorSolarPresence(-1.0), p2300);
  assert.equal(computeCarMirrorSolarPresence(NaN), 1.0);

  const boostNoon = computeCarMirrorEnvBoost(0.0, 0.0, 1.0, 12.0);
  const boostOvercastDay = computeCarMirrorEnvBoost(0.2, 0.0, 0.25, 12.0);
  const boostSunset = computeCarMirrorEnvBoost(0.45, 0.0, 1.0, 18.0);
  const boostNight = computeCarMirrorEnvBoost(1.0, 0.0, 0.965, 22.5);
  assert.ok(boostNoon > boostOvercastDay && boostOvercastDay > boostNight);
  assert.ok(boostNoon > boostSunset && boostSunset > boostNight);
  assert.ok(boostNoon > 2.1, `expected stronger daytime mirror boost > 2.1, got ${boostNoon}`);
  assert.ok(boostOvercastDay > 1.4, `expected overcast daytime mirror boost > 1.4, got ${boostOvercastDay}`);
  assert.ok(boostNight > 1.0 && boostNight < 1.25, `expected stronger active night boost, got ${boostNight}`);
});

test('mirror top mask focuses strongly on roof, hood, and trunk and fades smoothly to zero downward', () => {
  const roof = computeCarMirrorTopMask(1.64, 1.0);
  const hood = computeCarMirrorTopMask(0.0, 0.98); // hinged hood uses local y near 0
  const trunk = computeCarMirrorTopMask(0.0, 0.99);
  const upperShoulder = computeCarMirrorTopMask(1.28, 0.55);
  const upperPillar = computeCarMirrorTopMask(1.45, 0.0);
  const upperDoor = computeCarMirrorTopMask(0.96, 0.0);
  const midDoor = computeCarMirrorTopMask(0.72, 0.0);
  const lowerSkirt = computeCarMirrorTopMask(0.42, 0.0);
  const underside = computeCarMirrorTopMask(0.30, -0.5);

  assert.equal(roof, 1);
  assert.equal(hood, 1);
  assert.equal(trunk, 1);
  assert.ok(upperShoulder > 0.5 && upperShoulder < 1);
  assert.ok(upperPillar > upperDoor && upperDoor > midDoor);
  assert.ok(midDoor < 0.05, `mid door should be nearly faded out, got ${midDoor}`);
  assert.equal(lowerSkirt, 0);
  assert.equal(underside, 0);
  assert.equal(computeCarMirrorTopMask(NaN, 1), 0);
});

test('oblique angle weight keeps broadside doors visibly reflective and boosts grazing angles to full strength', () => {
  const broadside = computeCarMirrorRayValidity(0.95);
  const mid = computeCarMirrorRayValidity(0.65);
  const grazing = computeCarMirrorRayValidity(0.30);
  assert.ok(broadside >= 0.72 && broadside < 0.80, `broadside must keep visible reflections, got ${broadside}`);
  assert.ok(mid > broadside && mid < 1.0, `expected smooth oblique increase, got ${mid}`);
  assert.equal(grazing, 1);
  assert.equal(computeCarMirrorRayValidity(NaN), 0);
});

test('compact self-exclusion and downward ground-ring suppression preserve surrounding city reflections', () => {
  assert.equal(computeCarMirrorSelfExclusion(0.0, false), 0);
  assert.equal(computeCarMirrorSelfExclusion(0.015, false), 0);
  const mid = computeCarMirrorSelfExclusion(0.05, false);
  assert.ok(mid > 0.3 && mid < 0.7, `expected smooth self-exclusion edge, got ${mid}`);
  assert.equal(computeCarMirrorSelfExclusion(0.10, true), 1);
  assert.equal(computeCarMirrorSelfExclusion(NaN, false), 0);

  assert.equal(computeCarMirrorAboveGroundWeight(-0.45), 0);
  assert.equal(computeCarMirrorAboveGroundWeight(-0.38), 0);
  const lowRay = computeCarMirrorAboveGroundWeight(-0.22);
  assert.ok(lowRay > 0.3 && lowRay < 0.7, `expected soft downward fade, got ${lowRay}`);
  assert.equal(computeCarMirrorAboveGroundWeight(0.0), 1);
  assert.equal(computeCarMirrorAboveGroundWeight(0.25), 1);
  assert.equal(computeCarMirrorAboveGroundWeight(NaN), 0);
});

test('clearcoat Fresnel stays visibly glossy broadside and ramps strongly toward grazing angles', () => {
  const straightNight = computeCarMirrorClearcoatFresnel(0.96, 0.0, 0.9, 1.0);
  const grazingNight = computeCarMirrorClearcoatFresnel(0.20, 0.0, 0.9, 1.0);
  const straightDay = computeCarMirrorClearcoatFresnel(0.96, 1.0, 1.0, 0.0);
  const grazingDay = computeCarMirrorClearcoatFresnel(0.20, 1.0, 1.0, 0.0);

  assert.ok(straightNight > 0.45 && straightNight < 0.65, `expected visible glossy night sheen without erasing paint, got ${straightNight}`);
  assert.ok(straightDay > 0.38 && straightDay < 0.58, `expected visible glossy day sheen, got ${straightDay}`);
  assert.ok(grazingNight > 0.78, `grazing night angle should shine strongly, got ${grazingNight}`);
  assert.ok(grazingDay > 0.78, `grazing day angle should shine strongly, got ${grazingDay}`);
  assert.equal(computeCarMirrorClearcoatFresnel(NaN, 1, 1, 0), 0);
});

test('shouldUpdateCarMirrorBuffer skips unused passes, refreshes immediately on appearance or camera jumps, and throttles steady frames', () => {
  assert.equal(CAR_MIRROR_UPDATE_INTERVAL_FRAMES, 2);

  // Skips completely when no vehicle/wet road needs the mirror
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: false,
      mirrorValid: false,
      framesSinceCapture: 100,
      cameraMovedDistSq: 100,
      cameraForwardDot: -1,
    }),
    false
  );

  // Captures immediately on first appearance (mirrorValid = false)
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: true,
      mirrorValid: false,
      framesSinceCapture: 0,
      cameraMovedDistSq: 0,
      cameraForwardDot: 1,
    }),
    true
  );

  // Skips alternate steady frame (framesSinceCapture = 1, small camera delta)
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: true,
      mirrorValid: true,
      framesSinceCapture: 1,
      cameraMovedDistSq: 0.4,
      cameraForwardDot: 0.999,
    }),
    false
  );

  // Refreshes on interval frame (framesSinceCapture = 2)
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: true,
      mirrorValid: true,
      framesSinceCapture: 2,
      cameraMovedDistSq: 0,
      cameraForwardDot: 1,
    }),
    true
  );

  // Refreshes immediately on large camera move (> 2.5 m)
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: true,
      mirrorValid: true,
      framesSinceCapture: 1,
      cameraMovedDistSq: 3.0 * 3.0,
      cameraForwardDot: 1,
    }),
    true
  );

  // Refreshes immediately on sharp camera turn (dot < 0.985)
  assert.equal(
    shouldUpdateCarMirrorBuffer({
      mirrorNeeded: true,
      mirrorValid: true,
      framesSinceCapture: 1,
      cameraMovedDistSq: 0,
      cameraForwardDot: 0.95,
    }),
    true
  );
});
