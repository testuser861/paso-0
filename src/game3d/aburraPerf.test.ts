import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampStreamingDt,
  createStreamingSyncGateState,
  resolveBuildingDetailCullDistM,
  resolveLampConeFadeRange,
  resolveLampPoolFadeRange,
  resolveMicroDetailCullDistM,
  resolveTreeLodScale,
  shouldRunStreamingSync,
  shouldShowTileBuildingDetail,
  shouldShowTileLampCones,
  shouldShowTileMicroDetail,
  shouldShowTileStreetFurniture,
} from './aburraPerf';

test('clampStreamingDt clamps invalid, ultra-fast, and stalled frame times safely', () => {
  assert.equal(clampStreamingDt(0), 1 / 60);
  assert.equal(clampStreamingDt(-1), 1 / 60);
  assert.equal(clampStreamingDt(Number.NaN), 1 / 60);
  assert.equal(clampStreamingDt(0.001), 1 / 120);
  assert.equal(clampStreamingDt(1 / 60), 1 / 60);
  assert.equal(clampStreamingDt(2.5), 0.25);
});

test('shouldRunStreamingSync gates redundant updates and fires immediately on move, speed change, force, or interval', () => {
  const gate = createStreamingSyncGateState();

  // First call always runs
  assert.equal(shouldRunStreamingSync(gate, 100, 200, false, 1000), true);

  // Tiny movement within cooldown skips sync
  assert.equal(shouldRunStreamingSync(gate, 102, 201, false, 1016), false);
  assert.equal(shouldRunStreamingSync(gate, 105, 203, false, 1080), false);

  // Speed-tier transition runs immediately even with tiny movement
  assert.equal(shouldRunStreamingSync(gate, 105, 203, true, 1090), true);

  // Movement >= 8 m runs immediately
  assert.equal(shouldRunStreamingSync(gate, 114, 203, true, 1100), true);

  // Forced sync (teleport) runs immediately
  assert.equal(shouldRunStreamingSync(gate, 114, 203, true, 1105, true), true);

  // After interval elapses (>= 140 ms), sync runs even when standing still
  assert.equal(shouldRunStreamingSync(gate, 114, 203, true, 1200), false);
  assert.equal(shouldRunStreamingSync(gate, 114, 203, true, 1246), true);
});

test('shouldShowTileMicroDetail applies hysteresis cleanly without flickering', () => {
  // Currently visible: stays visible up to 1150 m, hides beyond 1150 m
  assert.equal(shouldShowTileMicroDetail(1140 * 1140, true, 1150, 150), true);
  assert.equal(shouldShowTileMicroDetail(1160 * 1160, true, 1150, 150), false);

  // Currently hidden: stays hidden between 1000..1150 m, reappears at <= 1000 m
  assert.equal(shouldShowTileMicroDetail(1100 * 1100, false, 1150, 150), false);
  assert.equal(shouldShowTileMicroDetail(1001 * 1001, false, 1150, 150), false);
  assert.equal(shouldShowTileMicroDetail(999 * 999, false, 1150, 150), true);
});

test('shouldShowTileStreetFurniture applies hysteresis cleanly', () => {
  assert.equal(shouldShowTileStreetFurniture(600 * 600, true, 620, 80), true);
  assert.equal(shouldShowTileStreetFurniture(630 * 630, true, 620, 80), false);
  assert.equal(shouldShowTileStreetFurniture(580 * 580, false, 620, 80), false);
  assert.equal(shouldShowTileStreetFurniture(535 * 535, false, 620, 80), true);
});

test('resolveMicroDetailCullDistM scales monotonically with preset, dynamicLodScale, and resolutionScale', () => {
  const low = resolveMicroDetailCullDistM('low', 1);
  const med = resolveMicroDetailCullDistM('medium', 1);
  const high = resolveMicroDetailCullDistM('high', 1);
  const ultra = resolveMicroDetailCullDistM('ultra', 1);
  assert.ok(low < med && med < high && high < ultra);
  assert.ok(resolveMicroDetailCullDistM('medium', 0.7) < med);
  assert.ok(resolveMicroDetailCullDistM('medium', 1.0) === med);
  // At 50% (360p) and 65% internal resolution, distant mid micro-detail culls tighter than at 100%
  const med50 = resolveMicroDetailCullDistM('medium', 1, 0.5);
  const med65 = resolveMicroDetailCullDistM('medium', 1, 0.65);
  const med100 = resolveMicroDetailCullDistM('medium', 1, 1.0);
  assert.ok(med50 < med65 && med65 < med100);
  assert.equal(med100, med);
});

test('resolveTreeLodScale combines dynamicLodScale and resolutionScale cleanly within bounds', () => {
  assert.equal(resolveTreeLodScale(1.0, 1.0), 1.0);
  assert.ok(resolveTreeLodScale(1.0, 0.5) < resolveTreeLodScale(1.0, 0.65));
  assert.ok(resolveTreeLodScale(1.0, 0.65) < resolveTreeLodScale(1.0, 1.0));
  assert.equal(resolveTreeLodScale(0.5, 0.5), 0.65);
  assert.equal(resolveTreeLodScale(1.5, 1.0), 1.05);
  assert.equal(resolveTreeLodScale(Number.NaN, Number.NaN), 1.0);
});

test('resolveLampConeFadeRange and resolveLampPoolFadeRange scale for 360p while keeping avenue pools readable', () => {
  const cone50 = resolveLampConeFadeRange(1.0, 0.5);
  const cone65 = resolveLampConeFadeRange(1.0, 0.65);
  const cone100 = resolveLampConeFadeRange(1.0, 1.0);
  assert.equal(cone100.start, 24);
  assert.equal(cone100.end, 58);
  assert.ok(cone50.end < cone65.end && cone65.end < cone100.end);
  assert.ok(cone50.start < cone50.end);
  assert.ok(resolveLampConeFadeRange(0.7, 0.5).end <= cone50.end);

  const pool50 = resolveLampPoolFadeRange(1.0, 0.5);
  const pool65 = resolveLampPoolFadeRange(1.0, 0.65);
  const pool100 = resolveLampPoolFadeRange(1.0, 1.0);
  assert.equal(pool100.start, 210);
  assert.equal(pool100.end, 380);
  assert.ok(pool50.end < pool65.end && pool65.end < pool100.end);
  // Pools remain far more distant than cones so avenues stay lit across the valley
  assert.ok(pool50.end > cone50.end * 6);
});

test('shouldShowTileLampCones applies hysteresis cleanly without flickering', () => {
  assert.equal(shouldShowTileLampCones(390 * 390, true, 400, 25), true);
  assert.equal(shouldShowTileLampCones(405 * 405, true, 400, 25), false);
  assert.equal(shouldShowTileLampCones(385 * 385, false, 400, 25), false);
  assert.equal(shouldShowTileLampCones(370 * 370, false, 400, 25), true);
});

test('shouldShowTileBuildingDetail and resolveBuildingDetailCullDistM scale and apply hysteresis cleanly', () => {
  assert.equal(shouldShowTileBuildingDetail(530 * 530, true, 540, 80), true);
  assert.equal(shouldShowTileBuildingDetail(550 * 550, true, 540, 80), false);
  assert.equal(shouldShowTileBuildingDetail(500 * 500, false, 540, 80), false);
  assert.equal(shouldShowTileBuildingDetail(455 * 455, false, 540, 80), true);

  const low = resolveBuildingDetailCullDistM('low', 1, 1);
  const med = resolveBuildingDetailCullDistM('medium', 1, 1);
  const high = resolveBuildingDetailCullDistM('high', 1, 1);
  const ultra = resolveBuildingDetailCullDistM('ultra', 1, 1);
  assert.ok(low < med && med < high && high < ultra);
  assert.ok(resolveBuildingDetailCullDistM('medium', 0.7, 1) < med);
  assert.ok(resolveBuildingDetailCullDistM('medium', 1, 0.5) < med);
});

