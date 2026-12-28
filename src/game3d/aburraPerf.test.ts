import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampStreamingDt,
  createStreamingSyncGateState,
  resolveMicroDetailCullDistM,
  resolveTreeLodScale,
  shouldRunStreamingSync,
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

