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
import { computePlayerFallDamage, stepPlayerOnFoot } from './physics.ts';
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

test('parkour landing roll triggers cleanly on high drops, preserves momentum, cuts fall damage, and spins COM-centered above ground', () => {
  // 1) Low step/hop (~1.3m, 7.8 m/s) uses clean cushion instead of an awkward full somersault
  const lowDrop = createInitialPlayer();
  lowDrop.heading = 0;
  lowDrop.speed = 5.0;
  lowDrop.verticalY = 0.08;
  lowDrop.verticalVel = -7.8;
  lowDrop.jumpMode = 'moving';
  stepPlayerOnFoot(lowDrop, makeInput({ up: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(Boolean(lowDrop.jumpLandRoll), false, 'low hop/step drop should not force a full 360° roll');

  // 2) Moving high fall (above 9.0 m/s) triggers readable agile roll without ragdolling & preserves forward speed
  const mover = createInitialPlayer();
  mover.heading = 0;
  mover.speed = 6.2;
  mover.verticalY = 0.08;
  mover.verticalVel = -10.8;
  mover.jumpMode = 'moving';
  mover.jumpLeadSide = 1;
  mover.hp = 100;
  stepPlayerOnFoot(mover, makeInput({ up: true, sprint: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(mover.jumpLandRoll, true, 'moving high drop should trigger parkour shoulder roll');
  assert.equal(mover.jumpLandRollSide, 1);
  assert.ok(
    (mover.jumpLandDuration ?? 0) >= 0.50 && (mover.jumpLandDuration ?? 0) <= 0.66,
    `parkour roll should be snappy yet clearly readable (got ${mover.jumpLandDuration})`
  );
  assert.ok(
    mover.speed >= 5.0,
    `parkour roll should preserve brisk forward momentum (got ${mover.speed})`
  );

  // 3) Rolling into a damaging drop halves fall damage vs raw computePlayerFallDamage
  const rawDmg = computePlayerFallDamage(12.6, false, 0);
  const rolled = createInitialPlayer();
  rolled.heading = 0;
  rolled.speed = 5.5;
  rolled.verticalY = 0.08;
  rolled.verticalVel = -12.6;
  rolled.jumpMode = 'moving';
  rolled.hp = 100;
  stepPlayerOnFoot(rolled, makeInput({ up: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  const actualDmg = 100 - rolled.hp;
  assert.equal(rolled.jumpLandRoll, true);
  assert.ok(actualDmg > 0 && actualDmg < rawDmg * 0.65, `expected ~50% roll mitigation (raw=${rawDmg}, actual=${actualDmg})`);

  // 4) Moving parkour roll survives 15.2 m/s without ragdoll (whereas straight standing 15.2 m/s ragdolls)
  const hardRoll = createInitialPlayer();
  hardRoll.heading = 0;
  hardRoll.speed = 6.0;
  hardRoll.verticalY = 0.08;
  hardRoll.verticalVel = -15.2;
  hardRoll.jumpMode = 'moving';
  hardRoll.hp = 120;
  stepPlayerOnFoot(hardRoll, makeInput({ up: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(hardRoll.jumpLandRoll, true, 'moving roll should absorb 15.2 m/s drop without ragdolling');
  assert.equal(Boolean(hardRoll.ragdoll), false);

  const hardStand = createInitialPlayer();
  hardStand.heading = 0;
  hardStand.speed = 0;
  hardStand.verticalY = 0.08;
  hardStand.verticalVel = -15.2;
  hardStand.jumpMode = 'standing';
  hardStand.hp = 120;
  stepPlayerOnFoot(hardStand, makeInput(), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.ok(hardStand.ragdoll, 'standing unprepared 15.2 m/s drop should still trigger ragdoll');

  // 5) Standing high drop (>= 10.6 m/s) also rolls forward to shed vertical shock & clears cleanly when finished
  const standRoll = createInitialPlayer();
  standRoll.heading = 0;
  standRoll.speed = 0;
  standRoll.verticalY = 0.08;
  standRoll.verticalVel = -11.0;
  standRoll.jumpMode = 'standing';
  standRoll.hp = 100;
  stepPlayerOnFoot(standRoll, makeInput(), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(standRoll.jumpLandRoll, true);
  assert.ok(standRoll.speed >= 3.8, `standing dive-roll should carry forward (got ${standRoll.speed})`);
  for (let i = 0; i < 80 && (standRoll.jumpLandTimer ?? 0) > 0; i++) {
    stepPlayerOnFoot(standRoll, makeInput(), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  }
  assert.equal(standRoll.jumpLandRoll, false, 'roll flag must clear cleanly once recovery completes');

  // 6) Verify exact COM-centered geometry across ALL 60 angles (zero skull/shoulder/hip ground clipping!)
  const pose = createCharacterRunPoseScratch();
  const dyn = createJumpDynamicsState();
  stepJumpDynamics(dyn, {
    dt: 1 / 60,
    inAir: true,
    verticalVel: -9.5,
    verticalY: 0.3,
    speed: 6.0,
    leadSide: 1,
    landRecover01: 0,
    landImpact: 0,
    mode: 'moving',
  });
  stepJumpDynamics(dyn, {
    dt: 1 / 60,
    inAir: false,
    verticalVel: 0,
    verticalY: 0,
    speed: 5.5,
    leadSide: 1,
    landRecover01: 0.54,
    landImpact: 0.9,
    mode: 'moving',
    landRoll: true,
  });

  let minSkullWorldY = Infinity;
  let minShoulderWorldY = Infinity;
  let minBodyPosX = Infinity;
  let maxBodyPosX = -Infinity;
  let maxBodyPosY = -Infinity;

  for (let i = 0; i <= 60; i++) {
    const rec = Math.max(0.01, 1 - i / 60);
    computeCharacterJumpPoseInPlace(
      {
        verticalVel: 0,
        verticalY: 0,
        speed: 5.5,
        leadSide: 1,
        landRecover01: rec,
        landImpact: 0.9,
        mode: 'moving',
        landRoll: true,
        landRollSide: 1,
      },
      pose
    );
    applyJumpDynamicsToPose(pose, dyn);
    const th = pose.bodyRotZ;
    const bx = pose.bodyPosX ?? 0;
    minBodyPosX = Math.min(minBodyPosX, bx);
    maxBodyPosX = Math.max(maxBodyPosX, bx);
    maxBodyPosY = Math.max(maxBodyPosY, pose.bodyPosY);

    // Actual rig head crown in bodyPivot local space (headPivot=1.24 + crown offset rotated by headRotZ)
    const crownX = 0.365 * -Math.sin(pose.headRotZ);
    const crownY = 1.24 + 0.365 * Math.cos(pose.headRotZ);
    const skullWorldY = pose.bodyPosY + crownX * Math.sin(th) + crownY * Math.cos(th);
    const shoulderWorldY = pose.bodyPosY + 1.18 * Math.cos(th);
    minSkullWorldY = Math.min(minSkullWorldY, skullWorldY);
    minShoulderWorldY = Math.min(minShoulderWorldY, shoulderWorldY);
  }

  assert.ok(
    minSkullWorldY >= 0.0,
    `tucked skull crown must NEVER clip underground during roll (minY=${minSkullWorldY.toFixed(3)})`
  );
  assert.ok(
    minShoulderWorldY >= 0.25,
    `shoulders must stay cleanly above concrete across the roll (minY=${minShoulderWorldY.toFixed(3)})`
  );
  assert.ok(
    minBodyPosX < -0.75 && maxBodyPosX > 0.75,
    `COM-centering bodyPosX must cancel feet-pivot whip (range=[${minBodyPosX.toFixed(2)}, ${maxBodyPosX.toFixed(2)}])`
  );
  assert.ok(maxBodyPosY > 1.35, `inverted roll pivot must clear full tucked height (maxY=${maxBodyPosY.toFixed(2)})`);

  // At end of roll, torso completes full -2*PI forward rotation and returns centered on ground
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 5.5,
      leadSide: 1,
      landRecover01: 0.02,
      landImpact: 0.9,
      mode: 'moving',
      landRoll: true,
      landRollSide: 1,
    },
    pose
  );
  assert.ok(Math.abs(pose.bodyRotZ + Math.PI * 2) < 0.02, `roll should finish cleanly at -2*PI (got ${pose.bodyRotZ.toFixed(3)})`);
  assert.ok(Math.abs(pose.bodyPosX ?? 0) < 0.02, `roll should exit centered at x=0 (got ${pose.bodyPosX})`);
  assert.ok(Math.abs(pose.bodyPosY) < 0.08, `roll should exit back flush near ground height (got ${pose.bodyPosY.toFixed(3)})`);
});

test('parkour roll preserves momentum and redirects heading smoothly while rolling', () => {
  // 1) Redirecting 90° mid-roll without holding sprint steers heading & preserves nearly full speed
  const p = createInitialPlayer();
  p.heading = 0; // facing +X
  p.speed = 7.4;
  p.verticalY = 0.08;
  p.verticalVel = -10.8;
  p.jumpMode = 'moving';
  p.jumpLeadSide = 1;
  p.hp = 100;
  // Touchdown heading +X
  stepPlayerOnFoot(p, makeInput({ up: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(p.jumpLandRoll, true);
  assert.ok(p.speed >= 7.39, `touchdown must keep full incoming momentum (got ${p.speed.toFixed(2)})`);

  // Steer 90° sideways (right = +Z / +X relative? Use world right input with heading 0) for ~0.25s while rolling
  for (let i = 0; i < 15; i++) {
    stepPlayerOnFoot(p, makeInput({ right: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  }
  assert.equal(p.jumpLandRoll, true, 'should still be mid-roll after 0.25s');
  assert.ok(
    Math.abs(p.heading) > 1.2,
    `player should redirect briskly toward held direction mid-roll (heading=${p.heading.toFixed(2)} rad)`
  );
  assert.ok(
    p.speed >= 6.9,
    `redirecting mid-roll must NOT trigger pivot braking (speed=${p.speed.toFixed(2)})`
  );

  // 2) Releasing all keys mid-roll still carries momentum smoothly through the roll
  const coaster = createInitialPlayer();
  coaster.heading = 0;
  coaster.speed = 7.0;
  coaster.verticalY = 0.08;
  coaster.verticalVel = -10.8;
  coaster.jumpMode = 'moving';
  coaster.hp = 100;
  stepPlayerOnFoot(coaster, makeInput({ up: true }), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  assert.equal(coaster.jumpLandRoll, true);
  for (let i = 0; i < 18; i++) {
    stepPlayerOnFoot(coaster, makeInput(), 1 / 60, CALDAS_URBAN_BOUNDS, 0);
  }
  assert.equal(coaster.jumpLandRoll, true, 'coaster should still be rolling at 0.30s');
  assert.ok(
    coaster.speed >= 6.6,
    `releasing input during roll should preserve kinetic momentum (speed=${coaster.speed.toFixed(2)})`
  );

  // 3) Instantaneous entry: frame 0 engages 100% blend and t=0.06 is already clearly pitching forward
  const dyn = createJumpDynamicsState();
  stepJumpDynamics(dyn, {
    dt: 1 / 60,
    inAir: true,
    verticalVel: -10.5,
    verticalY: 0.25,
    speed: 6.5,
    leadSide: 1,
    landRecover01: 0,
    landImpact: 0,
    mode: 'moving',
  });
  stepJumpDynamics(dyn, {
    dt: 1 / 60,
    inAir: false,
    verticalVel: 0,
    verticalY: 0,
    speed: 6.5,
    leadSide: 1,
    landRecover01: 0.98,
    landImpact: 0.9,
    mode: 'moving',
    landRoll: true,
  });
  assert.equal(dyn.landBlend01, 1, 'roll blend must snap to 1 on the exact touchdown frame');
  assert.equal(dyn.airBlend01, 0, 'air blend must clear immediately on roll entry');
  const pose = createCharacterRunPoseScratch();
  computeCharacterJumpPoseInPlace(
    {
      verticalVel: 0,
      verticalY: 0,
      speed: 6.5,
      leadSide: 1,
      landRecover01: 0.94,
      landImpact: 0.9,
      mode: 'moving',
      landRoll: true,
      landRollSide: 1,
    },
    pose
  );
  assert.ok(
    pose.bodyRotZ < -0.5,
    `roll must already be pitching clearly forward at t=0.06 (got ${(pose.bodyRotZ * 180 / Math.PI).toFixed(1)}°)`
  );
});
