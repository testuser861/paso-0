import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  computeEffectiveLodDistSq,
  computeOpticalZoomFactor,
  createZoomAwareLodContext,
  evaluateZoomAwareLodTierForSphere,
  isAabbInFrustumPlanes,
  isSphereInFrustumPlanes,
  resolveZoomAwareDistance,
  resolveZoomAwareLodScale,
  updateZoomAwareLodContext,
  ZOOM_LOD_LIMITS,
} from './zoomAwareLod';

function makeCamera(fovDeg: number, aspect = 16 / 9): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fovDeg, aspect, 0.2, 4000);
  cam.position.set(0, 2, 0);
  cam.lookAt(0, 2, -100);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

test('computeOpticalZoomFactor uses exact tan(halfFov) screen-space scaling', () => {
  assert.equal(computeOpticalZoomFactor(58, 58), 1.0);
  assert.equal(computeOpticalZoomFactor(75, 58), 1.0);

  const z2x = computeOpticalZoomFactor(30, 58, 20);
  assert.ok(z2x > 2.0 && z2x < 2.15, `Expected ~2.07x at 30 deg FOV, got ${z2x}`);

  const z12x = computeOpticalZoomFactor(5, 58, 20);
  assert.ok(z12x > 12.0 && z12x < 13.0, `Expected ~12.69x at 5 deg FOV, got ${z12x}`);

  // Respects maxFactor cap
  assert.equal(computeOpticalZoomFactor(5, 58, ZOOM_LOD_LIMITS.trees), ZOOM_LOD_LIMITS.trees);
});

test('normal play leaves LOD scale and distances untouched', () => {
  const cam = makeCamera(58);
  const ctx = createZoomAwareLodContext(58);
  updateZoomAwareLodContext(ctx, cam, { zoomActive: false, referenceFovDeg: 58 });

  assert.equal(ctx.active, false);
  assert.equal(ctx.zoomFactor, 1.0);
  assert.equal(resolveZoomAwareLodScale(ctx, 0.8), 0.8);
  assert.equal(resolveZoomAwareDistance(ctx, 100), 100);
  assert.equal(computeEffectiveLodDistSq(ctx, 10000), 10000);
});

test('binocular zoom promotes LOD inside narrow frustum while capping per subsystem', () => {
  const cam = makeCamera(5);
  const ctx = createZoomAwareLodContext(58);
  updateZoomAwareLodContext(ctx, cam, { zoomActive: true, referenceFovDeg: 58 });

  assert.equal(ctx.active, true);
  assert.ok(ctx.zoomFactor > 12.0);

  // Even if dynamic FPS scaling dipped to 0.72, zoomed view stays crisp starting from 1.0x
  assert.equal(resolveZoomAwareLodScale(ctx, 0.72, ZOOM_LOD_LIMITS.trees), ZOOM_LOD_LIMITS.trees);
  assert.equal(
    resolveZoomAwareLodScale(ctx, 0.72, ZOOM_LOD_LIMITS.vehicles),
    ZOOM_LOD_LIMITS.vehicles
  );
  assert.equal(
    resolveZoomAwareDistance(ctx, 100, ZOOM_LOD_LIMITS.buildingDetail),
    100 * ZOOM_LOD_LIMITS.buildingDetail
  );

  // Equivalent squared distance shrinks cleanly by scale^2
  const scaledDistSq = computeEffectiveLodDistSq(ctx, 200 * 200, 4);
  assert.ok(Math.abs(scaledDistSq - 50 * 50) < 1e-6);
});

test('narrow binocular frustum strictly rejects off-axis spheres and AABBs', () => {
  const cam = makeCamera(5);
  const ctx = createZoomAwareLodContext(58);
  updateZoomAwareLodContext(ctx, cam, { zoomActive: true, referenceFovDeg: 58 });

  // Straight ahead at 300m -> inside 5 deg lens
  assert.equal(isSphereInFrustumPlanes(ctx.frustumPlanes, 0, 2, -300, 5), true);
  assert.equal(isAabbInFrustumPlanes(ctx.frustumPlanes, -10, 0, -320, 10, 15, -280), true);

  // Off to the right by 100m at 300m (~18.4 deg off-axis) -> well outside 5 deg lens
  assert.equal(isSphereInFrustumPlanes(ctx.frustumPlanes, 100, 2, -300, 5), false);
  assert.equal(isAabbInFrustumPlanes(ctx.frustumPlanes, 90, 0, -320, 110, 15, -280), false);

  // Behind camera -> rejected
  assert.equal(isSphereInFrustumPlanes(ctx.frustumPlanes, 0, 2, 50, 5), false);
});

test('evaluateZoomAwareLodTierForSphere upgrades visible far objects and culls off-frustum ones', () => {
  const thresholds = [50, 150]; // LOD0 <= 50m, LOD1 <= 150m, LOD2 > 150m
  const normalCam = makeCamera(58);
  const normalCtx = createZoomAwareLodContext(58);
  updateZoomAwareLodContext(normalCtx, normalCam, { zoomActive: false, referenceFovDeg: 58 });

  // At normal FOV, object 220m straight ahead is LOD2 (or culled if maxCullDistM = 200)
  assert.equal(
    evaluateZoomAwareLodTierForSphere(normalCtx, 0, 2, -220, 3, thresholds, {
      maxCullDistM: 200,
    }),
    -1
  );

  // At 12x binocular zoom (5 deg FOV), the exact same object straight ahead becomes LOD0!
  const binoCam = makeCamera(5);
  const binoCtx = createZoomAwareLodContext(58);
  updateZoomAwareLodContext(binoCtx, binoCam, { zoomActive: true, referenceFovDeg: 58 });

  assert.equal(
    evaluateZoomAwareLodTierForSphere(binoCtx, 0, 2, -220, 3, thresholds, {
      maxCullDistM: 200,
      maxZoomScale: 6,
    }),
    0
  );

  // Same 220m distance, but outside the narrow binocular lens -> culled (-1)!
  assert.equal(
    evaluateZoomAwareLodTierForSphere(binoCtx, 90, 2, -200, 3, thresholds, {
      maxCullDistM: 200,
      maxZoomScale: 6,
    }),
    -1
  );
});
