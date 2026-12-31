import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_DEV_VEHICLE_OPTIONS,
  createDevMenuComboState,
  DEV_MENU_COMBO_HOLD_SEC,
  DEV_TELEPORT_SPOTS,
  exitNoclipSafely,
  getDevMenuComboLabel,
  isDevMenuComboHeld,
  isDevMenuToggleKey,
  spawnDevPedestriansInFront,
  spawnDevVehicleInFront,
  stepDevMenuCombo,
  stepDevMenuTab,
  stepNoclipMovement,
} from './devTools';
import { createChaseCameraState, stepChaseCamera } from './camera';
import { CALDAS_URBAN_BOUNDS, latToZ, lngToX, surfaceHeightAtXZ } from './geo';
import { stepPlayerOnFoot } from './physics';
import type { InputSnapshot, Pedestrian, Vehicle } from './types';
import { createInitialPlayer } from './worldInit';

test('developer menu lists all 10 game vehicles and key ñ/Ñ detection works', () => {
  assert.deepEqual(
    ALL_DEV_VEHICLE_OPTIONS.map((v) => v.kind),
    ['taxi', 'zapatico', 'wolverine', 'memeo', 'salanto', 'suv', 'police', 'police_moto', 'bus', 'moto']
  );
  assert.equal(ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'zapatico')?.name, 'Taxi Zapatico');
  assert.equal(ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'wolverine')?.name, 'Renol Wolverine');
  assert.equal(ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'memeo')?.name, 'Cheveroni Memeo');
  assert.equal(ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'salanto')?.name, 'Mía Salanto');
  assert.equal(ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'bus')?.name, 'Bus La Valeria');
  assert.ok(DEV_TELEPORT_SPOTS.length >= 4);
  assert.equal(isDevMenuToggleKey('ñ'), true);
  assert.equal(isDevMenuToggleKey('Ñ'), true);
  assert.equal(isDevMenuToggleKey('n'), false);
  assert.equal(isDevMenuToggleKey('Escape'), false);
});

test('gamepad combo requires LB+RB+B+Y (and PS/Switch equivalents) held for 0.5s, triggers once, and resets on release', () => {
  const combo = createDevMenuComboState();
  const allHeld = { lb: true, rb: true, missionOrBack: true, boardVehicle: true };
  const missingY = { lb: true, rb: true, missionOrBack: true, boardVehicle: false };
  const noneHeld = { lb: false, rb: false, missionOrBack: false, boardVehicle: false };

  assert.equal(DEV_MENU_COMBO_HOLD_SEC, 0.5);
  assert.equal(isDevMenuComboHeld(allHeld), true);
  assert.equal(isDevMenuComboHeld(missingY), false);

  assert.equal(getDevMenuComboLabel('xbox'), 'LB+RB+B+Y');
  assert.equal(getDevMenuComboLabel('generic'), 'LB+RB+B+Y');
  assert.equal(getDevMenuComboLabel('playstation'), 'L1+R1+○+△');
  assert.equal(getDevMenuComboLabel('switch'), 'L+R+A+X');

  // Initial contact frame starts timing at 0 even if prior frame took a long time
  const rStart = stepDevMenuCombo(combo, allHeld, 1.8);
  assert.equal(rStart.triggered, false);
  assert.equal(rStart.holding, true);
  assert.equal(rStart.progress01, 0);

  // Partial hold resets cleanly if any button is released early
  const r1 = stepDevMenuCombo(combo, allHeld, 0.275);
  assert.equal(r1.triggered, false);
  assert.equal(r1.holding, true);
  assert.ok(r1.progress01 > 0.5 && r1.progress01 < 0.6);

  const rAbort = stepDevMenuCombo(combo, missingY, 0.1);
  assert.equal(rAbort.triggered, false);
  assert.equal(rAbort.holding, false);
  assert.equal(rAbort.progress01, 0);

  // Full 0.5s hold triggers exactly once (first frame arms, next frames accumulate)
  assert.equal(stepDevMenuCombo(combo, allHeld, 0.016).progress01, 0);
  assert.equal(stepDevMenuCombo(combo, allHeld, 0.3).triggered, false);
  const rFire = stepDevMenuCombo(combo, allHeld, 0.2);
  assert.equal(rFire.triggered, true);
  assert.equal(rFire.progress01, 1);
  assert.equal(rFire.holding, false);

  // Staying held does not re-trigger / flicker
  const rLatch = stepDevMenuCombo(combo, allHeld, 0.5);
  assert.equal(rLatch.triggered, false);
  assert.equal(rLatch.holding, false);

  // Releasing re-arms the combo for the next toggle
  stepDevMenuCombo(combo, noneHeld, 0.05);
  assert.equal(stepDevMenuCombo(combo, allHeld, 0.016).triggered, false);
  const rAgain = stepDevMenuCombo(combo, allHeld, 0.5);
  assert.equal(rAgain.triggered, true);
});

test('stepDevMenuTab wraps around cleanly in both directions', () => {
  assert.equal(stepDevMenuTab('player', 1), 'vehicles');
  assert.equal(stepDevMenuTab('player', -1), 'tp');
  assert.equal(stepDevMenuTab('tp', 1), 'player');
  assert.equal(stepDevMenuTab('world', 2), 'tp');
});

test('spawnDevVehicleInFront spawns every vehicle kind safely ahead and supports autoBoard', () => {
  const player = createInitialPlayer();
  const vehicles: Vehicle[] = [];

  for (let i = 0; i < ALL_DEV_VEHICLE_OPTIONS.length; i++) {
    const kind = ALL_DEV_VEHICLE_OPTIONS[i].kind;
    const spawned = spawnDevVehicleInFront(player, vehicles, kind, i + 1, {
      autoBoard: kind === 'bus',
    });
    assert.equal(spawned.kind, kind);
    assert.equal(vehicles.includes(spawned), true);
    assert.equal(spawned.hp, spawned.maxHp);
    if (kind === 'bus') {
      assert.equal(player.vehicleId, spawned.id);
      assert.equal(spawned.occupiedBy, 'player');
    }
  }
});

test('spawnDevPedestriansInFront spawns requested NPC roles cleanly without overlapping player', () => {
  const player = createInitialPlayer();
  const peds: Pedestrian[] = [];
  const px = lngToX(player.lng);
  const pz = latToZ(player.lat);

  const spawned = spawnDevPedestriansInFront(player, peds, 'police', 3, 1);
  assert.equal(spawned.length, 3);
  assert.equal(peds.length, 3);
  for (const ped of spawned) {
    assert.equal(ped.role, 'police');
    const dist = Math.hypot(lngToX(ped.lng) - px, latToZ(ped.lat) - pz);
    assert.ok(dist > 2.5, `Expected NPC to spawn in front of player, got dist=${dist.toFixed(2)}`);
  }
});

test('stepNoclipMovement flies freely through 3D space and exitNoclipSafely prevents underground clipping', () => {
  const player = createInitialPlayer();
  const startX = lngToX(player.lng);
  const startZ = latToZ(player.lat);

  stepNoclipMovement(
    player,
    null,
    {
      forward: 1,
      strafe: 0,
      ascend: 1,
      fast: true,
      camYaw: 0,
      camPitch: -0.25,
    },
    0.5
  );

  const movedX = lngToX(player.lng) - startX;
  assert.ok(movedX > 10, `Expected fast noclip forward flight along +X, got ${movedX.toFixed(2)}`);
  assert.ok((player.verticalY ?? 0) > 5, `Expected noclip vertical lift, got ${player.verticalY}`);

  // Simulate dipping below ground while noclip is active, then exiting safely
  const gx = lngToX(player.lng);
  const gz = latToZ(player.lat);
  player.verticalY = -4.5;
  player.verticalVel = -20;
  player.fallTime = 2;
  exitNoclipSafely(player, null);
  assert.equal(player.verticalY, 0);
  assert.equal(player.verticalVel, 0);
  assert.equal(player.fallTime, 0);
  assert.ok(Number.isFinite(surfaceHeightAtXZ(gx, gz)));
});

test('exiting noclip from high altitude syncs player.bodyY during ragdoll fall and never teleports back up', () => {
  const player = createInitialPlayer();
  player.hp = 1000;
  player.maxHp = 1000;
  const idleInput: InputSnapshot = {
    up: false,
    down: false,
    left: false,
    right: false,
    sprintOrBrake: false,
    interactJustPressed: false,
    honkJustPressed: false,
  };

  // Start high in the air as if noclip was disabled above the street
  const startGroundY = surfaceHeightAtXZ(lngToX(player.lng), latToZ(player.lat));
  player.verticalY = 25;
  player.bodyY = startGroundY + 25;
  exitNoclipSafely(player, null);

  let enteredRagdoll = false;
  let ragdollExited = false;
  let sawLowBodyYInRagdoll = false;
  let minBodyY = Infinity;
  let prevBodyYAfterGround = Infinity;
  const dt = 1 / 60;

  for (let i = 0; i < 60 * 8; i++) {
    stepPlayerOnFoot(player, idleInput, dt, CALDAS_URBAN_BOUNDS, 0);
    const curGroundY = surfaceHeightAtXZ(lngToX(player.lng), latToZ(player.lat));
    const effBodyY = player.bodyY ?? curGroundY + (player.verticalY ?? 0);
    const inRagdoll = Boolean(player.ragdoll && player.ragdoll.phase !== 'none');

    if (inRagdoll) {
      enteredRagdoll = true;
      if (effBodyY < curGroundY + 2) {
        sawLowBodyYInRagdoll = true;
      }
      assert.ok(
        effBodyY < startGroundY + 27,
        `player.bodyY must track downward during ragdoll (got ${effBodyY.toFixed(2)})`
      );
      const pelvisY = player.ragdoll!.pos[1];
      assert.ok(
        Math.abs(effBodyY - pelvisY) < 1.5,
        `player.bodyY (${effBodyY.toFixed(2)}) must stay close to falling ragdoll pelvisY (${pelvisY.toFixed(2)})`
      );
    } else if (enteredRagdoll && !ragdollExited) {
      ragdollExited = true;
      prevBodyYAfterGround = effBodyY;
      assert.ok(
        effBodyY < curGroundY + 0.5,
        `player must remain grounded after ragdoll exit, not respawn at ${effBodyY.toFixed(2)}`
      );
    } else if (ragdollExited) {
      assert.ok(
        effBodyY < curGroundY + 0.5 && effBodyY - prevBodyYAfterGround < 0.5,
        `player must never teleport back into the sky after ragdoll recovery (got ${effBodyY.toFixed(2)})`
      );
      prevBodyYAfterGround = effBodyY;
    }

    if (effBodyY < minBodyY) {
      minBodyY = effBodyY;
    }
  }

  assert.equal(enteredRagdoll, true, 'expected high fall after noclip exit to enter ragdoll');
  assert.equal(sawLowBodyYInRagdoll, true, 'expected player.bodyY to follow ragdoll all the way down near ground');
  assert.equal(ragdollExited, true, 'expected living player to recover cleanly from ragdoll');
  const finalGroundY = surfaceHeightAtXZ(lngToX(player.lng), latToZ(player.lat));
  assert.ok(Math.abs((player.bodyY ?? 0) - finalGroundY) < 0.2, 'expected final bodyY flush with ground');
  assert.ok((player.verticalY ?? 0) < 0.05, 'expected final verticalY grounded');
});

test('on-foot chase camera stays vertically centered during fast freefall', () => {
  const cam = createChaseCameraState(0);
  const dt = 1 / 60;
  let targetY = 30;
  let maxVerticalLag = 0;

  // Prime camera at starting height
  stepChaseCamera(cam, {
    targetX: 0,
    targetY,
    targetZ: 0,
    heading: 0,
    speed: 0,
    lateralSpeed: 0,
    inVehicle: false,
    isMoto: false,
    preset: 'chase',
    userOrbitOffset: 0,
    cameraPitch: 0.15,
    lookBehind: false,
    orbitIdleTime: 0,
    draggingLook: false,
    trauma: 0,
    timeSec: 0,
    dt,
    groundHeightFn: () => 0,
  });

  // Simulate fast freefall at 24 m/s downward
  for (let i = 1; i <= 60; i++) {
    targetY -= 24 * dt;
    stepChaseCamera(cam, {
      targetX: 0,
      targetY,
      targetZ: 0,
      heading: 0,
      speed: 0,
      lateralSpeed: 0,
      inVehicle: false,
      isMoto: false,
      preset: 'chase',
      userOrbitOffset: 0,
      cameraPitch: 0.15,
      lookBehind: false,
      orbitIdleTime: 0,
      draggingLook: false,
      trauma: 0,
      timeSec: i * dt,
      dt,
      groundHeightFn: () => 0,
    });
    const lag = Math.abs(cam.smoothTargetY - targetY);
    if (lag > maxVerticalLag) maxVerticalLag = lag;
  }

  assert.ok(
    maxVerticalLag <= 0.061,
    `expected camera vertical lag <= 0.06m during fast fall, got ${maxVerticalLag.toFixed(3)}m`
  );
});


