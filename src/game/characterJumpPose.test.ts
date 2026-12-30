import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyJumpDynamicsToPose,
  computeCharacterJumpPoseInPlace,
  createJumpDynamicsState,
  exactHipDrop,
  resetJumpDynamicsState,
  stepJumpDynamics,
} from './characterJumpPose';
import { createCharacterRunPoseScratch } from './characterRunPose';
import { createInitialPlayer } from './worldInit.ts';
import { stepPlayerOnFoot } from './physics.ts';
import { CALDAS_URBAN_BOUNDS, latLngToMetersXZ, surfaceHeightAtXZ, xToLng, zToLat } from './geo.ts';
import type { InputSnapshot } from './types.ts';

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    sprintOrBrake: false,
    sprint: false,
    jumpJustPressed: false,
    interactJustPressed: false,
    honkJustPressed: false,
    ...overrides,
  };
}

test('standing jump wind-up performs symmetrical two-foot squat with arm backswing, then pushes straight up', () => {
  const squat = createCharacterRunPoseScratch();
  const pushoff = createCharacterRunPoseScratch();

  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 0,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'standing',
      windup01: 0.68,
    },
    squat
  );

  // Symmetrical deep two-knee counter-movement squat with exact foot-flush hip drop
  assert.equal(squat.legLRotZ, squat.legRRotZ);
  assert.equal(squat.kneeLRotZ, squat.kneeRRotZ);
  assert.ok(squat.legLRotZ > 0.55, `standing squat should flex hips forward, got ${squat.legLRotZ}`);
  assert.ok(squat.kneeLRotZ < -1.1, `standing squat should bend both knees deeply, got ${squat.kneeLRotZ}`);
  assert.ok(
    Math.abs(squat.bodyPosY - exactHipDrop(squat.legLRotZ, squat.kneeLRotZ)) < 1e-6,
    'hips must drop by exact foot-flush distance'
  );
  assert.ok(squat.bodyRotZ < -0.25, 'torso should hinge forward during counter-movement squat');
  assert.ok(squat.headRotZ > 0.2, 'head should stay level looking forward');
  assert.ok(squat.armLRotZ < -0.35 && squat.armRRotZ < -0.35, 'both arms should swing back during load');
  assert.equal(squat.bodyRotY, 0);

  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 0,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'standing',
      windup01: 1.0,
    },
    pushoff
  );

  // Push-off extends both knees, raises hips, and swings both arms forward/upward
  assert.ok(pushoff.kneeLRotZ > squat.kneeLRotZ + 0.8, 'knees must extend explosively at push-off');
  assert.ok(pushoff.bodyPosY > squat.bodyPosY + 0.1, 'hips must rise cleanly on push-off');
  assert.ok(pushoff.armLRotZ > 0.6 && pushoff.armRRotZ > 0.6, 'arms whip upward to create lift');
});

test('moving directional jump plants forward foot, swings rear leg through seamlessly, and uses contralateral arm opposition', () => {
  const start = createCharacterRunPoseScratch();
  const plant = createCharacterRunPoseScratch();
  const pushoff = createCharacterRunPoseScratch();
  const launch = createCharacterRunPoseScratch();

  // leadSide = -1 => left leg drives from behind, right leg plants from forward stride
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 6.5,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'moving',
      windup01: 0.05,
    },
    start
  );
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 6.5,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'moving',
      windup01: 0.45,
    },
    plant
  );
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 6.5,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'moving',
      windup01: 1.0,
    },
    pushoff
  );

  // Start matches sprint stride: planted right leg ahead, free left leg behind (NOT both bent forward!)
  assert.ok(start.legRRotZ > 0.3, `stance leg should start ahead matching sprint, got ${start.legRRotZ}`);
  assert.ok(start.legLRotZ < -0.3, `drive leg should start behind matching sprint, got ${start.legLRotZ}`);

  // Mid-plant: stance right knee bends deeply (~55-60 deg) under COM with torso dip & weight shift
  assert.ok(plant.kneeRRotZ < -0.82 && plant.kneeRRotZ > -1.10, `planted right knee should bend clearly, got ${plant.kneeRRotZ}`);
  assert.ok(plant.bodyRotZ < -0.20, `torso should dip forward to load takeoff, got ${plant.bodyRotZ}`);
  assert.ok(plant.bodyRotX > 0.04, `torso should shift slightly onto planted right leg, got ${plant.bodyRotX}`);
  assert.ok(plant.bodyPosY < -0.055, `hips should drop visibly onto the loaded knee, got ${plant.bodyPosY}`);
  assert.ok(plant.legLRotZ > start.legLRotZ, 'free left leg must swing forward from behind');
  assert.ok(
    Math.abs(plant.bodyPosY - exactHipDrop(plant.legRRotZ, plant.kneeRRotZ)) < 1e-4,
    'hips must match planted foot height during load'
  );

  // Push-off: stance right leg trails back with a slight soft bend, left drive leg lifts forward,
  // opposite right arm drives forward tucked in, left arm swings back flared out
  assert.ok(pushoff.legRRotZ < -0.32, `push-off right leg should extend back, got ${pushoff.legRRotZ}`);
  assert.ok(pushoff.legLRotZ > 0.55, `drive left leg should lift forward, got ${pushoff.legLRotZ}`);
  assert.ok(pushoff.armRRotZ > 0.55 && pushoff.armLRotZ < -0.30, 'push-off arms must oppose legs');
  assert.ok(pushoff.armRRotX < -0.20, `right arm should open outward at push-off, got ${pushoff.armRRotX}`);
  assert.ok(pushoff.armLRotX > 0.25, `left arm should open outward at push-off, got ${pushoff.armLRotX}`);
  assert.ok(pushoff.bodyRotY > 0.08, `contralateral yaw should be positive for left lead, got ${pushoff.bodyRotY}`);

  // Airborne launch seamlessly continues push-off (zero snap!)
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 6.4,
      verticalY: 0.25,
      speed: 7.5,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'moving',
      windup01: 0,
    },
    launch
  );

  assert.ok(Math.abs(launch.legLRotZ - pushoff.legLRotZ) < 0.12, 'drive leg must flow seamlessly from push-off into air');
  assert.ok(Math.abs(launch.legRRotZ - pushoff.legRRotZ) < 0.12, 'trail leg must flow seamlessly from push-off into air');
  assert.ok(Math.abs(launch.armLRotZ - pushoff.armLRotZ) < 0.12, 'same-side arm must flow seamlessly into air');
  assert.ok(Math.abs(launch.armRRotZ - pushoff.armRRotZ) < 0.12, 'opposite arm must flow seamlessly into air');
  assert.ok(launch.armRRotX < -0.20 && launch.armLRotX > 0.25, 'airborne launch opens both arms outward for balance');
  assert.ok(launch.bodyRotY > 0.08, 'airborne torso yaw must stay contralateral');
  assert.equal(launch.bodyRotX, 0);
  assert.equal(launch.headRotX, 0);
});

test('moving jump pose keeps push-off leg lifted behind while lead leg extends forward to land first', () => {
  const launch = createCharacterRunPoseScratch();
  const apex = createCharacterRunPoseScratch();
  const descent = createCharacterRunPoseScratch();

  // leadSide = 1 => right leg leads & lands first; left leg pushed off and trails behind
  computeCharacterJumpPoseInPlace(
    { verticalVel: 6.2, verticalY: 0.2, speed: 7.0, leadSide: 1, landRecover01: 0, landImpact: 0, mode: 'moving' },
    launch
  );
  computeCharacterJumpPoseInPlace(
    { verticalVel: 0.0, verticalY: 0.9, speed: 6.8, leadSide: 1, landRecover01: 0, landImpact: 0, mode: 'moving' },
    apex
  );
  computeCharacterJumpPoseInPlace(
    { verticalVel: -5.5, verticalY: 0.3, speed: 6.5, leadSide: 1, landRecover01: 0, landImpact: 0, mode: 'moving' },
    descent
  );

  // Push-off (left) leg lifts with clear knee flexion and stays trailing behind the landing leg
  assert.ok(launch.legLRotZ < -0.32);
  assert.ok(apex.kneeLRotZ < -0.85, `push-off knee should flex clearly at apex, got ${apex.kneeLRotZ}`);
  assert.ok(apex.kneeRRotZ < -0.82, `lead knee should flex clearly at apex, got ${apex.kneeRRotZ}`);
  assert.ok(apex.armLRotZ > 0.55 && apex.armRRotZ < -0.05, 'opposite arm should reach slightly forward at apex');
  assert.ok(descent.legLRotZ < -0.10 && descent.kneeLRotZ < -0.60, 'push-off leg stays slightly lifted behind on descent');

  // Landing (right) leg extends down ahead to catch the ground first
  assert.ok(descent.legRRotZ > 0.30, 'landing leg should stay forward ready to touch down');
  assert.ok(descent.kneeRRotZ > launch.kneeRRotZ + 0.5, 'landing leg should straighten down for touchdown');

  // Torso eases more upright toward descent
  assert.ok(launch.bodyRotZ < apex.bodyRotZ && apex.bodyRotZ < descent.bodyRotZ);
  // High-contrast opposite arm eases toward balanced landing prep
  assert.ok(launch.armLRotZ > apex.armLRotZ && apex.armLRotZ > descent.armLRotZ);
});

test('landing absorption is symmetrical foot-flush when standing and staggered stride-through when moving', () => {
  const standLight = createCharacterRunPoseScratch();
  const standHeavy = createCharacterRunPoseScratch();
  const movingLand = createCharacterRunPoseScratch();

  computeCharacterJumpPoseInPlace(
    { verticalVel: 0, verticalY: 0, speed: 0, leadSide: -1, landRecover01: 1.0, landImpact: 0.35, mode: 'standing' },
    standLight
  );
  computeCharacterJumpPoseInPlace(
    { verticalVel: 0, verticalY: 0, speed: 0, leadSide: -1, landRecover01: 1.0, landImpact: 1.0, mode: 'standing' },
    standHeavy
  );
  computeCharacterJumpPoseInPlace(
    { verticalVel: 0, verticalY: 0, speed: 6.5, leadSide: -1, landRecover01: 1.0, landImpact: 0.8, mode: 'moving' },
    movingLand
  );

  assert.equal(standHeavy.legLRotZ, standHeavy.legRRotZ);
  assert.ok(standHeavy.bodyPosY < standLight.bodyPosY, 'heavier landing must crouch deeper');
  assert.ok(
    Math.abs(standHeavy.bodyPosY - exactHipDrop(standHeavy.legLRotZ, standHeavy.kneeLRotZ)) < 1e-6,
    'standing landing hips must keep both feet flush'
  );
  assert.ok(
    Math.abs(movingLand.legLRotZ - movingLand.legRRotZ) > 0.45,
    'moving landing should absorb in a staggered stride'
  );
  assert.ok(
    Math.abs(movingLand.bodyPosY - exactHipDrop(movingLand.legLRotZ, movingLand.kneeLRotZ)) < 1e-6,
    'moving landing hips must match catching lead foot'
  );
  assert.ok(movingLand.bodyRotZ < -0.21, `moving landing torso should pitch into momentum, got ${movingLand.bodyRotZ}`);
  assert.ok(movingLand.bodyRotY > 0.14, `moving landing shoulders should counter-twist with legs, got ${movingLand.bodyRotY}`);
  assert.ok(movingLand.bodyRotX < -0.04, `moving landing torso should shift slightly over catching left leg, got ${movingLand.bodyRotX}`);
  assert.ok(movingLand.headRotX > 0, 'head should counter-level laterally');
});

test('stepPlayerOnFoot delays liftoff for grounded knee-bend wind-up and launches vertically when standing', () => {
  const player = createInitialPlayer();
  player.heading = 0;
  player.speed = 0;

  // Frame 1: pressing jump from standstill starts grounded two-foot wind-up (NO frame-0 launch!)
  stepPlayerOnFoot(player, makeInput({ jumpJustPressed: true }), 0.04, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(player.jumpMode, 'standing');
  assert.ok((player.jumpWindupTimer ?? 0) > 0.08, 'standing jump must bend knees on the ground before leaving');
  assert.equal(player.verticalY ?? 0, 0, 'character must stay grounded during wind-up');

  // Step through wind-up until liftoff
  let liftedOff = false;
  for (let i = 0; i < 14; i++) {
    stepPlayerOnFoot(player, makeInput(), 0.04, CALDAS_URBAN_BOUNDS, 0);
    if ((player.verticalY ?? 0) > 0.05) {
      liftedOff = true;
      break;
    }
  }
  assert.equal(liftedOff, true, 'standing jump should lift off once wind-up completes');
  assert.ok(player.speed < 0.6, `standing vertical jump must not rocket forward, got speed=${player.speed}`);

  // Complete flight and verify clean landing recovery
  let landed = false;
  for (let i = 0; i < 30; i++) {
    stepPlayerOnFoot(player, makeInput(), 0.04, CALDAS_URBAN_BOUNDS, 0);
    if ((player.verticalY ?? 0) === 0) {
      landed = true;
      break;
    }
  }
  assert.equal(landed, true);
  assert.ok((player.jumpLandTimer ?? 0) > 0.15);
  assert.ok((player.jumpLandImpact ?? 0) > 0.2);
});

test('stepPlayerOnFoot directional jump uses quick single-foot wind-up and preserves forward momentum', () => {
  const player = createInitialPlayer();
  player.heading = 0;
  player.speed = 6.2;
  const startXZ = latLngToMetersXZ(player.lat, player.lng);

  stepPlayerOnFoot(player, makeInput({ up: true, jumpJustPressed: true }), 0.04, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(player.jumpMode, 'moving');
  assert.ok((player.jumpWindupTimer ?? 0) > 0.02, 'moving jump should briefly load stance leg on ground');
  assert.equal(player.verticalY ?? 0, 0);

  // Finish short moving wind-up -> liftoff carries real momentum forward
  let liftedOff = false;
  for (let i = 0; i < 10; i++) {
    stepPlayerOnFoot(player, makeInput({ up: true }), 0.04, CALDAS_URBAN_BOUNDS, 0);
    if ((player.verticalY ?? 0) > 0.05) {
      liftedOff = true;
      break;
    }
  }
  assert.equal(liftedOff, true, 'moving jump should lift off after short plant wind-up');
  assert.ok(player.speed > 4.0, `moving jump should carry running speed forward, got ${player.speed}`);

  let landed = false;
  let maxDist = 0;
  for (let i = 0; i < 30; i++) {
    stepPlayerOnFoot(player, makeInput(), 0.04, CALDAS_URBAN_BOUNDS, 0);
    const curXZ = latLngToMetersXZ(player.lat, player.lng);
    maxDist = Math.max(maxDist, curXZ.x - startXZ.x);
    if ((player.verticalY ?? 0) === 0) {
      landed = true;
      break;
    }
  }
  assert.equal(landed, true);
  assert.ok(maxDist > 2.0, `moving jump should cover forward distance ballistically, got ${maxDist}`);
  assert.equal(player.airVx, undefined);
  assert.equal(player.airVz, undefined);
  assert.ok((player.jumpLandDuration ?? 0) > 0.4, 'moving landing should schedule run-out recovery duration');

  // Even with zero directional keys held, touchdown must carry the character forward for a short braking run-out
  const landXZ = latLngToMetersXZ(player.lat, player.lng);
  const landPhase = player.walkPhase;
  const landSpd = player.speed;
  assert.ok(landSpd > 2.0, `moving landing should preserve forward momentum for run-out, got ${landSpd}`);
  for (let i = 0; i < 10; i++) {
    stepPlayerOnFoot(player, makeInput(), 0.04, CALDAS_URBAN_BOUNDS, 0);
  }
  const afterRunoutXZ = latLngToMetersXZ(player.lat, player.lng);
  const runoutDist = afterRunoutXZ.x - landXZ.x;
  assert.ok(runoutDist > 0.30, `landing run-out should advance forward to bleed momentum, got ${runoutDist}`);
  assert.ok(player.walkPhase > landPhase + 0.5, 'landing run-out must advance walkPhase for visible recovery steps');
  assert.ok(player.speed < landSpd, 'landing run-out must decelerate smoothly over time');
});

test('stepJumpDynamics transitions seamlessly from wind-up through takeoff to landing and resets cleanly', () => {
  const dyn = createJumpDynamicsState();
  stepJumpDynamics(dyn, {
    dt: 0.016,
    inAir: false,
    verticalVel: 0,
    verticalY: 0,
    speed: 6.5,
    leadSide: -1,
    landRecover01: 0,
    landImpact: 0,
    mode: 'moving',
    windup01: 0,
  });
  assert.equal(dyn.windupBlend01, 0);
  assert.equal(dyn.airBlend01, 0);

  // Mid wind-up ramps windupBlend01 up while keeping airBlend01 at 0
  for (let i = 1; i <= 4; i++) {
    stepJumpDynamics(dyn, {
      dt: 0.016,
      inAir: false,
      verticalVel: 0,
      verticalY: 0,
      speed: 6.5,
      leadSide: -1,
      landRecover01: 0,
      landImpact: 0,
      mode: 'moving',
      windup01: i * 0.22,
    });
  }
  assert.ok(dyn.windupBlend01 > 0.5, `windup should ramp blend smoothly, got ${dyn.windupBlend01}`);
  assert.equal(dyn.airBlend01, 0);

  // Liftoff straight out of wind-up keeps high continuity (never dips back to 0!)
  stepJumpDynamics(dyn, {
    dt: 0.016,
    inAir: true,
    verticalVel: 6.2,
    verticalY: 0.12,
    speed: 6.8,
    leadSide: -1,
    landRecover01: 0,
    landImpact: 0,
    mode: 'moving',
    windup01: 0,
  });
  assert.ok(dyn.airBlend01 >= 0.78, `liftoff from wind-up must stay seamless, got ${dyn.airBlend01}`);
  assert.equal(dyn.windupBlend01, 0);
  assert.equal(dyn.jumpCount, 1);

  // Touchdown triggers cushioned downward hip spring impulse
  stepJumpDynamics(dyn, {
    dt: 0.016,
    inAir: false,
    verticalVel: 0,
    verticalY: 0,
    speed: 5.0,
    leadSide: -1,
    landRecover01: 1.0,
    landImpact: 0.85,
    mode: 'moving',
    windup01: 0,
  });
  assert.ok(dyn.hipDropVel < -0.9, `touchdown should inject downward spring impulse, got ${dyn.hipDropVel}`);

  const pose = createCharacterRunPoseScratch();
  computeCharacterJumpPoseInPlace(
    { verticalVel: 0, verticalY: 0, speed: 5.0, leadSide: -1, landRecover01: 0.9, landImpact: 0.85, mode: 'moving' },
    pose
  );
  const beforeY = pose.bodyPosY;
  applyJumpDynamicsToPose(pose, dyn);
  assert.ok(pose.bodyPosY <= beforeY);

  resetJumpDynamicsState(dyn);
  assert.equal(dyn.initialized, false);
  assert.equal(dyn.windupBlend01, 0);
  assert.equal(dyn.airBlend01, 0);
});

test('high-fall descent engages defensive knee tuck in both standing and moving modes', () => {
  for (const mode of ['standing', 'moving'] as const) {
    const gentle = createCharacterRunPoseScratch();
    const deep = createCharacterRunPoseScratch();

    computeCharacterJumpPoseInPlace(
      { verticalVel: -3.0, verticalY: 1.2, speed: mode === 'moving' ? 4.0 : 0, leadSide: -1, landRecover01: 0, landImpact: 0, mode },
      gentle
    );
    computeCharacterJumpPoseInPlace(
      { verticalVel: -11.5, verticalY: 4.0, speed: mode === 'moving' ? 4.0 : 0, leadSide: -1, landRecover01: 0, landImpact: 0, mode },
      deep
    );
    assert.ok(deep.kneeLRotZ < gentle.kneeLRotZ - 0.15, `${mode}: deep fall should tuck left knee tighter`);
    assert.ok(deep.kneeRRotZ < gentle.kneeRRotZ - 0.15, `${mode}: deep fall should tuck right knee tighter`);
    assert.ok(deep.elbowLRotZ > gentle.elbowLRotZ, `${mode}: deep fall should draw forearms closer`);
  }
});

test('sloped terrain rounding noise never cancels jumps or triggers false landings while sprinting', () => {
  const player = createInitialPlayer();
  player.lng = xToLng(135);
  player.lat = zToLat(113.4);
  player.bodyY = surfaceHeightAtXZ(135, 113.4);
  player.verticalY = 0;
  player.verticalVel = 0;
  player.heading = Math.PI / 2;

  let jumped = 0;
  let falseLandings = 0;
  let maxSpeed = 0;
  const dt = 1 / 60;
  for (let i = 0; i < 180; i++) {
    const prevLand = player.jumpLandTimer ?? 0;
    const prevVertY = player.verticalY ?? 0;
    stepPlayerOnFoot(
      player,
      makeInput({
        up: true,
        sprint: true,
        sprintOrBrake: true,
        sprintRamp01: 1,
        jumpJustPressed: i === 40 || i === 110,
      }),
      dt,
      CALDAS_URBAN_BOUNDS,
      Math.PI / 2,
      { onJump: () => jumped++ }
    );
    if ((player.jumpLandTimer ?? 0) > prevLand && prevVertY <= 0 && (player.verticalVel ?? 0) === 0) {
      falseLandings++;
    }
    maxSpeed = Math.max(maxSpeed, player.speed);
  }

  assert.equal(falseLandings, 0, 'microscopic slope rounding noise must not trigger landing reset');
  assert.equal(jumped, 2, 'player must still be able to jump cleanly on sloped streets');
  assert.ok(maxSpeed > 6.5, `player must still reach sprint speed on slopes, got ${maxSpeed}`);
});

