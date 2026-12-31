import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  computeHeroShadowMultiplier,
  createHeroShadowProjector,
  heroShadowMatrixChanged,
} from './heroShadow3d';
import type { CharacterRig } from './models3d';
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

test('heroShadowMatrixChanged ignores sub-texel jitter and catches rotation or translation', () => {
  const a = new THREE.Matrix4().identity();
  const b = new THREE.Matrix4().identity();
  assert.equal(heroShadowMatrixChanged(a.elements, b.elements), false);

  b.elements[12] = 0.004;
  assert.equal(heroShadowMatrixChanged(a.elements, b.elements), false);

  b.elements[12] = 0.02;
  assert.equal(heroShadowMatrixChanged(a.elements, b.elements), true);

  b.identity().makeRotationY(0.05);
  assert.equal(heroShadowMatrixChanged(a.elements, b.elements), true);
});

test('createHeroShadowProjector caches RT render when idle and invalidates on move, rotate, limb pose, visibility, or sun change', () => {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  const limb = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.8, 0.4));
  root.add(limb);
  scene.add(root);
  root.updateMatrixWorld(true);

  const rig = { root, shadowCasts: [limb] } as unknown as CharacterRig;
  const projector = createHeroShadowProjector(scene, rig);

  let renderCalls = 0;
  let clearCalls = 0;
  const fakeRenderer = {
    autoClear: true,
    shadowMap: { autoUpdate: true, needsUpdate: false },
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getClearAlpha: () => 1,
    getClearColor: (target: THREE.Color) => target.setHex(0x000000),
    setClearColor: () => {},
    clear: () => {
      clearCalls++;
    },
    render: () => {
      renderCalls++;
    },
  } as unknown as THREE.WebGLRenderer;

  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
  const nightAmb = new THREE.AmbientLight(0x223344, 0.1);
  const dir = new THREE.Vector3(0.4, 0.8, 0.4).normalize();

  // First frame renders once
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 1);
  assert.equal(clearCalls, 1);

  // Stationary frames hit cache
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 1);
  assert.equal(clearCalls, 1);

  // Sub-texel jitter stays cached
  root.position.set(0.002, 0, 0.002);
  root.updateMatrixWorld(true);
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 1);

  // Root translation invalidates
  root.position.set(0.25, 0, 0);
  root.updateMatrixWorld(true);
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 2);

  // Root rotation invalidates
  root.rotation.y = 0.4;
  root.updateMatrixWorld(true);
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 3);

  // Limb pose change while root is stationary invalidates
  limb.rotation.x = 0.5;
  root.updateMatrixWorld(true);
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 4);

  // Visibility toggle on a shadow-casting child invalidates
  limb.visible = false;
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 5);

  // Sun direction change invalidates
  dir.set(-0.4, 0.8, 0.4).normalize();
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 6);

  // Back to steady state hits cache again
  projector.updateAndRender(fakeRenderer, sun, hemi, nightAmb, dir, true, 0, 0);
  assert.equal(renderCalls, 6);

  projector.dispose();
});
