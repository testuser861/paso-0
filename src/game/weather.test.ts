import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_WEATHER_TYPES,
  ALL_COLOMBIAN_WEATHER_TYPES,
  DRY_WEATHER_CATALOG,
  NIGHT_DRY_WEATHER_CATALOG,
  NIGHT_RAIN_WEATHER_CATALOG,
  NIGHT_WEATHER_CATALOG,
  RAIN_WEATHER_CATALOG,
  createInitialWeather,
  cycleWeather,
  getDominantWeather,
  getWeatherModifiers,
  getWeatherTimeRestriction,
  getWeatherTransitionDurationSec,
  getWeatherTransitionProgress,
  isNightSolarHour,
  isThunderWeather,
  isWeatherAllowedAtHour,
  mapWeatherToTimeOfDay,
  pickRandomNextWeather,
  startWeatherTransition,
  stepWeather,
} from './weather';
import { getInitialWetnessForWeather } from './puddles';
import { computeSolarLightingState, stepSolarTime } from './solarLighting';
import { computeVoxelCloudWeatherParams } from './voxelClouds';

test('natural weather transitions take a gradual extended duration instead of snapping in ~1s', () => {
  const naturalDur = getWeatherTransitionDurationSec('clear', 'rain', 'natural');
  const stormDur = getWeatherTransitionDurationSec('clear', 'storm', 'natural');
  assert.ok(naturalDur >= 45, `Expected natural clear->rain >= 45s, got ${naturalDur}`);
  assert.ok(stormDur >= 60, `Expected natural clear->storm >= 60s, got ${stormDur}`);

  const w = startWeatherTransition(createInitialWeather(), 'storm', 'natural', () => 0.5);
  assert.equal(w.current, 'clear');
  assert.equal(w.next, 'storm');
  assert.equal(w.blend, 0);

  // After 2 seconds, transition should barely have started
  for (let i = 0; i < 20; i++) stepWeather(w, 0.1);
  assert.ok(w.blend > 0 && w.blend < 0.08, `Expected gentle start after 2s, got ${w.blend}`);
  assert.equal(getDominantWeather(w), 'clear');

  // After ~half duration, transition is around mid-way
  const halfSteps = Math.round((stormDur * 0.5) / 0.5);
  for (let i = 0; i < halfSteps; i++) stepWeather(w, 0.5);
  assert.ok(w.blend > 0.4 && w.blend < 0.65, `Expected mid transition near 0.5, got ${w.blend}`);

  // Completing remaining time settles cleanly onto storm
  for (let i = 0; i < halfSteps + 10; i++) stepWeather(w, 0.5);
  assert.equal(w.current, 'storm');
  assert.equal(w.next, 'storm');
  assert.equal(w.blend, 1);
  assert.equal(getWeatherTransitionProgress(w).transitioning, false);
});

test('accelerated mode runs significantly faster than natural while remaining smooth and visible', () => {
  const natDur = getWeatherTransitionDurationSec('clear', 'rain', 'natural');
  const accDur = getWeatherTransitionDurationSec('clear', 'rain', 'accelerated');
  assert.ok(accDur >= 4.0 && accDur <= 7.5, `Expected accelerated 4..7.5s, got ${accDur}`);
  assert.ok(accDur < natDur * 0.2, `Expected accelerated much faster than natural`);

  const w = startWeatherTransition(createInitialWeather(), 'rain', 'accelerated', () => 0.5);
  stepWeather(w, 1.0);
  assert.ok(w.blend > 0.1 && w.blend < 0.4, `Expected visible partial blend at 1s, got ${w.blend}`);
  assert.equal(getWeatherTransitionProgress(w).transitioning, true);

  for (let i = 0; i < 80; i++) stepWeather(w, 0.1);
  assert.equal(w.current, 'rain');
  assert.equal(w.blend, 1);
});

test('immediate mode snaps weather immediately with zero transition', () => {
  const w = startWeatherTransition(createInitialWeather(), 'storm', 'immediate', () => 0.5);
  assert.equal(w.current, 'storm');
  assert.equal(w.next, 'storm');
  assert.equal(w.blend, 1);
  assert.equal(w.transitionDurationSec, 0);
  assert.equal(getWeatherTransitionProgress(w).transitioning, false);
});

test('mid-transition reversal preserves visual continuity and retargeting updates pace cleanly', () => {
  const w = startWeatherTransition(createInitialWeather(), 'storm', 'natural', () => 0.5);
  stepWeather(w, w.transitionDurationSec! * 0.4);
  assert.ok(Math.abs(w.blend - 0.4) < 0.01);

  // Reversing back to clear keeps continuous visual progress (0.6 remaining toward clear)
  const reversed = startWeatherTransition(w, 'clear', 'accelerated', () => 0.5);
  assert.equal(reversed.current, 'storm');
  assert.equal(reversed.next, 'clear');
  assert.ok(Math.abs(reversed.blend - 0.6) < 0.02, `Expected reversed blend ~0.6, got ${reversed.blend}`);

  // Changing pace to natural while heading to same target does not reset blend
  const slowed = startWeatherTransition(reversed, 'clear', 'natural', () => 0.5);
  assert.equal(slowed.current, 'storm');
  assert.equal(slowed.next, 'clear');
  assert.ok(Math.abs(slowed.blend - 0.6) < 0.02);
  assert.ok(slowed.transitionDurationSec! > reversed.transitionDurationSec!);
});

test('automatic weather cycle switches to natural gradual transition duration', () => {
  const w = createInitialWeather();
  w.cycleTimer = 0.05;
  stepWeather(w, 0.1, () => 0.5);
  assert.notEqual(w.current, w.next);
  assert.equal(w.blend, 0);
  assert.ok(
    (w.transitionDurationSec ?? 0) >= 40,
    `Automatic weather change must use natural gradual duration, got ${w.transitionDurationSec}`
  );
});

test('clouds gather and sky darkens ahead of rain build-up, and rain eases off before clouds clear', () => {
  const clearSolar = computeSolarLightingState(11.0, createInitialWeather());
  const rainBuilding = {
    ...createInitialWeather(),
    current: 'clear' as const,
    next: 'rain' as const,
    blend: 0.2,
    transitionDurationSec: 58,
  };
  const earlyBuildSolar = computeSolarLightingState(11.0, rainBuilding);
  const clearClouds = computeVoxelCloudWeatherParams(createInitialWeather());
  const earlyBuildClouds = computeVoxelCloudWeatherParams(rainBuilding);

  assert.ok(
    earlyBuildClouds.coverage > clearClouds.coverage + 0.04,
    'Clouds should noticeably gather at 20% transition'
  );
  assert.ok(
    earlyBuildSolar.keyLightIntensity < clearSolar.keyLightIntensity,
    'Sunlight should begin softening as clouds gather'
  );
  assert.equal(
    earlyBuildSolar.rainAmount,
    0,
    'Heavy rain should wait until clouds darken past 28% build-up'
  );

  // Mid build-up has gentle drizzle rather than instant full rain
  const midBuildSolar = computeSolarLightingState(11.0, { ...rainBuilding, blend: 0.55 });
  const fullRainSolar = computeSolarLightingState(11.0, {
    ...rainBuilding,
    current: 'rain',
    next: 'rain',
    blend: 1,
  });
  assert.ok(
    midBuildSolar.rainAmount > 0 && midBuildSolar.rainAmount < fullRainSolar.rainAmount * 0.75,
    `Expected gradual drizzle mid-transition (${midBuildSolar.rainAmount}) < full rain (${fullRainSolar.rainAmount})`
  );

  // Clearing: rain stops noticeably ahead of cloud cover lifting
  const lateClearing = {
    ...createInitialWeather(),
    current: 'rain' as const,
    next: 'clear' as const,
    blend: 0.78,
    transitionDurationSec: 52,
  };
  const lateClearingSolar = computeSolarLightingState(11.0, lateClearing);
  const lateClearingClouds = computeVoxelCloudWeatherParams(lateClearing);
  assert.equal(lateClearingSolar.rainAmount, 0, 'Rain should finish tapering off by 78% clearing');
  assert.ok(
    lateClearingClouds.coverage > clearClouds.coverage + 0.02,
    'Residual clouds should still be parting gracefully after rain stops'
  );
});

test('weather modifiers interpolate smoothly instead of snapping at blend 0.5', () => {
  const clearMods = getWeatherModifiers(createInitialWeather());
  const stormMods = getWeatherModifiers(startWeatherTransition(createInitialWeather(), 'storm', 'immediate'));
  const w25 = { ...createInitialWeather(), current: 'clear' as const, next: 'storm' as const, blend: 0.25 };
  const w75 = { ...createInitialWeather(), current: 'clear' as const, next: 'storm' as const, blend: 0.75 };
  const m25 = getWeatherModifiers(w25);
  const m75 = getWeatherModifiers(w75);

  assert.ok(clearMods.gripMultiplier > m25.gripMultiplier);
  assert.ok(m25.gripMultiplier > m75.gripMultiplier);
  assert.ok(m75.gripMultiplier > stormMods.gripMultiplier);
  assert.ok(clearMods.visibility > m25.visibility && m25.visibility > m75.visibility && m75.visibility > stormMods.visibility);
});

test('solar time glides smoothly during gradual transition to legacy night', () => {
  const w = startWeatherTransition(createInitialWeather(), 'night', 'natural', () => 0.5);
  const hStart = 12.0;
  const hAfter1s = stepSolarTime(hStart, w, 1.0);
  const delta = Math.abs(hAfter1s - hStart);
  assert.ok(delta > 0.05 && delta < 1.0, `Expected gentle gradual solar glide in 1s, got delta=${delta}`);
});

test('cycleWeather uses accelerated gradual transition across Colombian catalog without night', () => {
  assert.equal(DRY_WEATHER_CATALOG.length, 5);
  assert.equal(RAIN_WEATHER_CATALOG.length, 5);
  assert.equal(ACTIVE_WEATHER_TYPES.length, 10);
  assert.equal(ACTIVE_WEATHER_TYPES.includes('night'), false);
  assert.equal(DRY_WEATHER_CATALOG.some((w) => w.id === 'night'), false);
  assert.equal(RAIN_WEATHER_CATALOG.some((w) => w.id === 'night'), false);

  let w = createInitialWeather();
  const seen: string[] = [w.current];
  for (let i = 0; i < 10; i++) {
    w = cycleWeather(w);
    assert.notEqual(w.next, 'night');
    assert.ok((w.transitionDurationSec ?? 0) >= 3.5 && (w.transitionDurationSec ?? 0) <= 8.5);
    seen.push(w.next);
    w = startWeatherTransition(w, w.next, 'immediate');
  }
  assert.equal(seen[1], 'bochorno');
  assert.equal(seen[seen.length - 1], 'clear');
  for (const kind of ACTIVE_WEATHER_TYPES) {
    assert.ok(seen.includes(kind), `cycleWeather should visit ${kind}`);
  }
});

test('all 10 Colombian weather profiles produce distinct lighting, cloud, rain, hail, and puddle states', () => {
  const stateFor = (kind: (typeof ACTIVE_WEATHER_TYPES)[number]) =>
    startWeatherTransition(createInitialWeather(), kind, 'immediate');

  const clearSolar = computeSolarLightingState(12.0, stateFor('clear'));
  const calimaSolar = computeSolarLightingState(12.0, stateFor('calima'));
  const garuaSolar = computeSolarLightingState(12.0, stateFor('garua'));
  const orographicSolar = computeSolarLightingState(12.0, stateFor('orographic_rain'));
  const aguaceroSolar = computeSolarLightingState(12.0, stateFor('aguacero'));
  const stormSolar = computeSolarLightingState(12.0, stateFor('storm'));
  const hailSolar = computeSolarLightingState(12.0, stateFor('hail'));

  // Dry haze reduces visibility and keeps puddles dry
  assert.ok(calimaSolar.fogDensity > clearSolar.fogDensity * 2.5, 'Calima should be noticeably hazy');
  assert.equal(calimaSolar.rainAmount, 0);
  assert.equal(getInitialWetnessForWeather('calima'), 0);

  // Rain intensity hierarchy: garua < orographic < aguacero/storm
  assert.ok(garuaSolar.rainAmount > 0 && garuaSolar.rainAmount < orographicSolar.rainAmount);
  assert.ok(orographicSolar.rainAmount < aguaceroSolar.rainAmount);
  assert.ok(garuaSolar.dropLength < aguaceroSolar.dropLength);

  // Thunder applies to aguacero, storm, and hail only
  assert.equal(isThunderWeather('garua'), false);
  assert.equal(isThunderWeather('orographic_rain'), false);
  assert.equal(isThunderWeather('aguacero'), true);
  assert.equal(isThunderWeather('storm'), true);
  assert.equal(isThunderWeather('hail'), true);

  // Hailstone precipitation and lowest road grip
  assert.ok(hailSolar.hailAmount > 0.9, `Expected strong hailAmount, got ${hailSolar.hailAmount}`);
  assert.equal(stormSolar.hailAmount, 0);
  assert.ok(getWeatherModifiers(stateFor('hail')).gripMultiplier < getWeatherModifiers(stateFor('garua')).gripMultiplier);

  // Puddle initial wetness differentiates light drizzle vs downpour/storm/hail
  assert.ok(getInitialWetnessForWeather('garua') > 0 && getInitialWetnessForWeather('garua') < 0.5);
  assert.ok(getInitialWetnessForWeather('orographic_rain') > getInitialWetnessForWeather('garua'));
  assert.ok(getInitialWetnessForWeather('aguacero') > getInitialWetnessForWeather('orographic_rain'));
  assert.ok(getInitialWetnessForWeather('hail') > 0.85);

  // Cloud system reacts cleanly to all 10 profiles
  for (const kind of ACTIVE_WEATHER_TYPES) {
    const cloud = computeVoxelCloudWeatherParams(stateFor(kind));
    assert.ok(cloud.coverage > 0 && cloud.coverage <= 1.2, `Valid cloud coverage for ${kind}`);
  }

  // Bochorno naturally favors convective aguacero/storm and never picks night
  let convectiveHits = 0;
  for (let i = 0; i < 60; i++) {
    const next = pickRandomNextWeather('bochorno', () => (i + 0.5) / 60);
    assert.notEqual(next, 'night');
    if (next === 'aguacero' || next === 'storm') convectiveHits++;
  }
  assert.ok(convectiveHits >= 20, `Expected bochorno to frequently build convective storms, got ${convectiveHits}/60`);
});

test('nighttime weather catalog is strictly gated to night and day-only weather is gated to day', () => {
  assert.equal(NIGHT_DRY_WEATHER_CATALOG.length, 3);
  assert.equal(NIGHT_RAIN_WEATHER_CATALOG.length, 4);
  assert.equal(NIGHT_WEATHER_CATALOG.length, 7);
  assert.equal(ALL_COLOMBIAN_WEATHER_TYPES.length, 17);

  assert.equal(isNightSolarHour(12.5), false);
  assert.equal(isNightSolarHour(6.2), false);
  assert.equal(isNightSolarHour(17.75), false);
  assert.equal(isNightSolarHour(19.0), true);
  assert.equal(isNightSolarHour(22.5), true);
  assert.equal(isNightSolarHour(3.5), true);

  for (const w of DRY_WEATHER_CATALOG) {
    assert.equal(getWeatherTimeRestriction(w.id), 'day');
    assert.equal(isWeatherAllowedAtHour(w.id, 12.0), true);
    assert.equal(isWeatherAllowedAtHour(w.id, 22.5), false);
    const mapped = mapWeatherToTimeOfDay(w.id, true);
    assert.equal(isWeatherAllowedAtHour(mapped, 22.5), true);
  }

  for (const w of NIGHT_WEATHER_CATALOG) {
    assert.equal(getWeatherTimeRestriction(w.id), 'night');
    assert.equal(isWeatherAllowedAtHour(w.id, 22.5), true);
    assert.equal(isWeatherAllowedAtHour(w.id, 12.0), false);
    const mapped = mapWeatherToTimeOfDay(w.id, false);
    assert.equal(isWeatherAllowedAtHour(mapped, 12.0), true);
  }

  // Random picks and cycling obey day/night boundaries
  for (let i = 0; i < 40; i++) {
    const r = () => (i + 0.5) / 40;
    assert.equal(isWeatherAllowedAtHour(pickRandomNextWeather('clear', r, 12.0), 12.0), true);
    assert.equal(isWeatherAllowedAtHour(pickRandomNextWeather('night_breeze', r, 22.5), 22.5), true);
  }

  let nw = startWeatherTransition(createInitialWeather(), 'night_frost', 'immediate');
  for (let i = 0; i < 12; i++) {
    nw = cycleWeather(nw, 'accelerated', 22.5);
    assert.equal(isWeatherAllowedAtHour(nw.next, 22.5), true, `cycleWeather at night picked ${nw.next}`);
    nw = startWeatherTransition(nw, nw.next, 'immediate');
  }

  // Natural clock crossing from day to night smoothly transitions incompatible weather
  const crossing = startWeatherTransition(createInitialWeather(), 'clear', 'immediate');
  stepWeather(crossing, 0.1, () => 0.5, 22.5);
  assert.notEqual(crossing.next, 'clear');
  assert.equal(isWeatherAllowedAtHour(crossing.next, 22.5), true);
  assert.equal(crossing.blend, 0);

  // Night lighting, precipitation, thunder, cloud, and puddle differentiation
  const stateAtNight = (kind: (typeof NIGHT_WEATHER_CATALOG)[number]['id']) =>
    startWeatherTransition(createInitialWeather(), kind, 'immediate');
  const frost = computeSolarLightingState(22.5, stateAtNight('night_frost'));
  const breeze = computeSolarLightingState(22.5, stateAtNight('night_breeze'));
  const muggy = computeSolarLightingState(22.5, stateAtNight('night_muggy'));
  const nRain = computeSolarLightingState(22.5, stateAtNight('night_rain'));
  const nWind = computeSolarLightingState(22.5, stateAtNight('night_wind_rain'));
  const nFog = computeSolarLightingState(22.5, stateAtNight('night_fog'));
  const nSereno = computeSolarLightingState(22.5, stateAtNight('night_sereno'));

  assert.ok(breeze.windStrength > frost.windStrength * 5);
  assert.ok(computeVoxelCloudWeatherParams(stateAtNight('night_muggy')).coverage >
    computeVoxelCloudWeatherParams(stateAtNight('night_frost')).coverage + 0.4);
  assert.ok(nRain.rainAmount > nSereno.rainAmount && nSereno.rainAmount > nFog.rainAmount);
  assert.ok(nWind.windStrength > nRain.windStrength * 2.5);
  assert.equal(isThunderWeather('night_rain'), false);
  assert.equal(isThunderWeather('night_wind_rain'), true);
  assert.ok(nFog.fogDensity > breeze.fogDensity * 3);
  assert.ok(getInitialWetnessForWeather('night_wind_rain') > getInitialWetnessForWeather('night_sereno'));
  assert.ok(getInitialWetnessForWeather('night_sereno') > getInitialWetnessForWeather('night_frost'));
  // Ensure daytime evaluation does not let night profiles artificially darken daylight
  const muggyAtNoon = computeSolarLightingState(12.0, stateAtNight('night_muggy'));
  assert.ok(muggyAtNoon.nightAmount < 0.2, `Night profiles must not force night, got ${muggyAtNoon.nightAmount}`);
});
