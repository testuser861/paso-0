import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHeroShadowMultiplier } from './heroShadow3d';
import { computeSolarLightingState } from '../game/solarLighting';

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

test('computeHeroShadowMultiplier stays strictly neutral under white lights', () => {
  const out = computeHeroShadowMultiplier(
    {
      sunColor: { r: 1, g: 1, b: 1 },
      sunIntensity: 3.0,
      hemiSkyColor: { r: 1, g: 1, b: 1 },
      hemiIntensity: 1.0,
      nightAmbientColor: { r: 1, g: 1, b: 1 },
      nightAmbientIntensity: 0,
      keyDirY: 1,
      environmentIntensity: 0,
      nightAmount: 0,
    },
    { r: 0, g: 0, b: 0 }
  );
  assert.ok(Math.abs(out.r - out.g) < 1e-6);
  assert.ok(Math.abs(out.g - out.b) < 1e-6);
  assert.ok(out.r > 0.2 && out.r < 0.35);
});

test('computeHeroShadowMultiplier approaches white when direct sun disappears', () => {
  const out = computeHeroShadowMultiplier(
    {
      sunColor: { r: 1, g: 0.9, b: 0.8 },
      sunIntensity: 0,
      hemiSkyColor: { r: 0.5, g: 0.6, b: 0.8 },
      hemiIntensity: 0.6,
      nightAmbientColor: { r: 0.1, g: 0.15, b: 0.2 },
      nightAmbientIntensity: 0.2,
      keyDirY: 0.8,
      environmentIntensity: 0.3,
      nightAmount: 0,
    },
    { r: 0, g: 0, b: 0 }
  );
  assert.ok(out.r > 0.999 && out.g > 0.999 && out.b > 0.999);
});

test('computeHeroShadowMultiplier adapts cleanly across morning, sunset, and night lighting', () => {
  const sample = (hours: number) => {
    const s = computeSolarLightingState(hours, {
      current: 'clear',
      next: 'clear',
      blend: 1,
      cycleTimer: 120,
      lightningFlash: 0,
      nextLightningDelay: 6,
    });
    return computeHeroShadowMultiplier(
      {
        sunColor: {
          r: srgbToLinear(s.keyLightRgb[0]),
          g: srgbToLinear(s.keyLightRgb[1]),
          b: srgbToLinear(s.keyLightRgb[2]),
        },
        sunIntensity: s.keyLightIntensity,
        hemiSkyColor: {
          r: srgbToLinear(s.hemiSkyRgb[0]),
          g: srgbToLinear(s.hemiSkyRgb[1]),
          b: srgbToLinear(s.hemiSkyRgb[2]),
        },
        hemiIntensity: s.hemiIntensity,
        nightAmbientColor: {
          r: srgbToLinear(s.nightBaseAmbientRgb[0]),
          g: srgbToLinear(s.nightBaseAmbientRgb[1]),
          b: srgbToLinear(s.nightBaseAmbientRgb[2]),
        },
        nightAmbientIntensity: s.nightBaseAmbientIntensity,
        keyDirY: s.keyLightDir.y,
        environmentIntensity: s.environmentIntensity,
        nightAmount: s.nightAmount,
      },
      { r: 0, g: 0, b: 0 }
    );
  };

  const morning = sample(10.25);
  const sunset = sample(17.5);
  const night = sample(22.5);

  for (const c of [morning, sunset, night]) {
    assert.ok(c.r >= 0 && c.r <= 1);
    assert.ok(c.g >= 0 && c.g <= 1);
    assert.ok(c.b >= 0 && c.b <= 1);
  }
  // Low sunset key light produces softer shadows than high morning sun
  assert.ok(sunset.r > morning.r && sunset.g > morning.g);
  // IBL + ambient keeps daytime shadow multiplier meaningfully above the old hardcoded 0.012 blue
  assert.ok(morning.r > 0.06 && morning.g > 0.10);
});
