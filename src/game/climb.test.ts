import assert from 'node:assert/strict';
import test from 'node:test';
import { createCharacterRunPoseScratch } from './characterRunPose';
import {
  CLIMB_HIGH_MAX_M,
  CLIMB_MIN_HEIGHT_M,
  _climbSupportScratch,
  _climbTrajScratch,
  applyClimbDynamicsToPose,
  classifyClimbHeight,
  computeCharacterClimbPoseInPlace,
  createClimbDynamicsState,
  detectClimbTarget,
  getVehicleTopYAtWorldXZ,
  queryElevatedSupportInPlace,
  sampleClimbTrajectoryInPlace,
  stepClimbDynamics,
} from './climb';
import { ENTITY_SCALE } from './entityScale';
import { latToZ, lngToX, surfaceHeightAtXZ, xToLng, zToLat } from './geo';
import { stepPlayerOnFoot } from './physics';
import type { ClimbState, InputSnapshot, PlayerState, UrbanBounds, Vehicle } from './types';

function makeVehicle(overrides: Partial<Vehicle> & { id: string; kind: Vehicle['kind'] }): Vehicle {
  const lat = overrides.lat ?? 6.091;
  const lng = overrides.lng ?? -75.636;
  const vx = lngToX(lng);
  const vz = latToZ(lat);
  const baseY = surfaceHeightAtXZ(vx, vz);
  return {
    heading: 0,
    speed: 0,
    lateralSpeed: 0,
    steerAngle: 0,
    lengthM: overrides.kind === 'bus' ? 8.2 : overrides.kind === 'suv' ? 4.6 : 4.2,
    widthM: overrides.kind === 'bus' ? 2.4 : 1.9,
    hp: 100,
    maxHp: 100,
    color: '#ffffff',
    occupiedBy: 'none',
    pitchImpulse: 0,
    rollAngle: 0,
    suspOffset: 0,
    bodyY: baseY,
    verticalY: 0,
    ...overrides,
    lat,
    lng,
  } as Vehicle;
}

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    sprintOrBrake: false,
    sprint: false,
    fastWalk: false,
    jumpJustPressed: false,
    interactJustPressed: false,
    honkJustPressed: false,
    handbrake: false,
    aiming: false,
    ...overrides,
  };
}

function makePlayerAtXZ(x: number, z: number): PlayerState {
  const y = surfaceHeightAtXZ(x, z);
  return {
    lat: zToLat(z),
    lng: xToLng(x),
    heading: 0,
    speed: 0,
    hp: 100,
    maxHp: 100,
    stamina: 100,
    cash: 0,
    wantedLevel: 0,
    wantedState: 'none',
    wantedTimer: 0,
    wantedEscaping: false,
    wantedEvadeProgress: 0,
    wantedCooldownLeft: 0,
    wantedSightLostTimer: 0,
    wantedDispatchLeft: 0,
    policeCatchupLeft: 0,
    crimeLat: null,
    crimeLng: null,
    crimeRadiusM: 75,
    bustedProgress: 0,
    vehicleId: null,
    walkPhase: 0,
    hitFlash: 0,
    verticalY: 0,
    verticalVel: 0,
    bodyY: y,
  };
}

const TEST_BOUNDS: UrbanBounds = {
  south: 6.08,
  north: 6.11,
  west: -75.65,
  east: -75.62,
};

test('classifyClimbHeight enforces minimum and maximum reach thresholds', () => {
  assert.equal(classifyClimbHeight(0.25), null);
  assert.equal(classifyClimbHeight(CLIMB_MIN_HEIGHT_M - 0.02), null);
  assert.equal(classifyClimbHeight(0.65)?.kind, 'step_up');
  assert.equal(classifyClimbHeight(1.05)?.kind, 'vault_low');
  assert.equal(classifyClimbHeight(1.65)?.kind, 'climb_mid');
  assert.equal(classifyClimbHeight(2.20)?.kind, 'climb_high');
  assert.equal(classifyClimbHeight(CLIMB_HIGH_MAX_M + 0.15), null);

  // Mid-air reach is tighter so jumping only reaches slightly higher ledges relative to feet
  assert.equal(classifyClimbHeight(1.70, true)?.kind, 'climb_mid');
  assert.equal(classifyClimbHeight(2.05, true), null);

  // Higher climbs take longer than lower climbs
  const stepDur = classifyClimbHeight(0.65)!.duration;
  const vaultDur = classifyClimbHeight(1.15)!.duration;
  const midDur = classifyClimbHeight(1.65)!.duration;
  const highDur = classifyClimbHeight(2.25)!.duration;
  assert.ok(stepDur < vaultDur && vaultDur < midDur && midDur < highDur);
});

test('detectClimbTarget handles vehicle hood, roof, step-up onto roof, and rejects bus from ground', () => {
  const vx = 0;
  const vz = 0;
  const baseY = surfaceHeightAtXZ(vx, vz);
  const vLat = zToLat(vz);
  const vLng = xToLng(vx);

  const sedan = makeVehicle({ id: 'sedan-1', kind: 'taxi', lat: vLat, lng: vLng, heading: 0, bodyY: baseY });
  // Stand in front of the hood facing -X (toward the sedan)
  const frontDist = sedan.lengthM * 0.5 * ENTITY_SCALE + 0.45;
  const hoodClimb = detectClimbTarget({
    x: frontDist,
    z: 0,
    feetY: baseY,
    dirX: -1,
    dirZ: 0,
    airborne: false,
    leadSide: 1,
    vehicles: [sedan],
  });
  assert.ok(hoodClimb, 'should climb onto sedan hood from front');
  assert.equal(hoodClimb.targetType, 'vehicle');
  assert.equal(hoodClimb.kind, 'vault_low');
  assert.ok(Math.abs(hoodClimb.endY - (baseY + 0.96 * ENTITY_SCALE)) < 0.05);

  // From the hood, climbing onto the sedan roof is a short step_up
  const hoodY = baseY + 0.96 * ENTITY_SCALE;
  const roofFromHood = detectClimbTarget({
    x: 1.05,
    z: 0,
    feetY: hoodY,
    dirX: -1,
    dirZ: 0,
    airborne: false,
    leadSide: -1,
    vehicles: [sedan],
  });
  assert.ok(roofFromHood, 'should climb from sedan hood onto roof');
  assert.equal(roofFromHood.kind, 'step_up');
  assert.ok(Math.abs(roofFromHood.endY - (baseY + 1.64 * ENTITY_SCALE)) < 0.05);

  // From the road next to the sedan cabin, climb directly onto the roof (climb_mid)
  const sideDist = sedan.widthM * 0.5 * ENTITY_SCALE + 0.42;
  const sideRoofClimb = detectClimbTarget({
    x: -0.1,
    z: sideDist,
    feetY: baseY,
    dirX: 0,
    dirZ: -1,
    airborne: false,
    leadSide: 1,
    vehicles: [sedan],
  });
  assert.ok(sideRoofClimb, 'should climb directly onto sedan roof from side');
  assert.equal(sideRoofClimb.kind, 'climb_mid');

  // Bus roof (2.66 m) is too tall directly from ground
  const bus = makeVehicle({ id: 'bus-1', kind: 'bus', lat: vLat, lng: vLng, heading: 0, bodyY: baseY });
  const busSideDist = bus.widthM * 0.5 * ENTITY_SCALE + 0.42;
  const busFromGround = detectClimbTarget({
    x: 0,
    z: busSideDist,
    feetY: baseY,
    dirX: 0,
    dirZ: -1,
    airborne: false,
    leadSide: 1,
    vehicles: [bus],
  });
  assert.equal(busFromGround, null, 'bus roof should be too tall to climb from ground');

  // Bus roof IS reachable when jumping (airborne feet elevated ~0.8 m world)
  const busFromAir = detectClimbTarget({
    x: 0,
    z: busSideDist,
    feetY: baseY + 0.85,
    dirX: 0,
    dirZ: -1,
    airborne: true,
    leadSide: 1,
    vehicles: [bus],
  });
  assert.ok(busFromAir, 'bus roof should be reachable while airborne mid-jump');
  assert.equal(busFromAir.targetVehicleId, 'bus-1');

  // Fast moving vehicle cannot be climbed
  const fastCar = makeVehicle({
    id: 'fast-1',
    kind: 'taxi',
    lat: vLat,
    lng: vLng,
    heading: 0,
    speed: 9.0,
    bodyY: baseY,
  });
  const fastClimb = detectClimbTarget({
    x: -0.1,
    z: sideDist,
    feetY: baseY,
    dirX: 0,
    dirZ: -1,
    airborne: false,
    leadSide: 1,
    vehicles: [fastCar],
  });
  assert.equal(fastClimb, null, 'fast moving vehicle should reject climbing');
});

test('detectClimbTarget handles static landmark colliders and rejects tall buildings', () => {
  // prop-caldas-sign is at (10.5, -21.5), halfW 3.1, halfD 0.9, height 2.2 -> climb_high
  const signX = 10.5;
  const signZ = -21.5 + 0.9 + 0.48;
  const signY = surfaceHeightAtXZ(signX, signZ);
  const signClimb = detectClimbTarget({
    x: signX,
    z: signZ,
    feetY: signY,
    dirX: 0,
    dirZ: -1,
    airborne: false,
    leadSide: 1,
  });
  assert.ok(signClimb, 'Caldas monument sign (2.2 m) should be climbable');
  assert.equal(signClimb.targetType, 'collider');
  assert.equal(signClimb.kind, 'climb_high');

  // prop-kiosco is at (-1, 2), radius 5.2, height 5.0 -> too tall!
  const kX = -1;
  const kZ = 2 + 5.2 + 0.48;
  const kY = surfaceHeightAtXZ(kX, kZ);
  const kioscoClimb = detectClimbTarget({
    x: kX,
    z: kZ,
    feetY: kY,
    dirX: 0,
    dirZ: -1,
    airborne: false,
    leadSide: 1,
  });
  assert.equal(kioscoClimb, null, 'tall kiosco/building (5.0 m) should reject ground climb');
});

test('computeCharacterClimbPoseInPlace scales arm reach and knee lift with height and finishes upright', () => {
  const out = createCharacterRunPoseScratch();
  const baseClimb: ClimbState = {
    kind: 'step_up',
    targetType: 'vehicle',
    startX: 0,
    startY: 0,
    startZ: 0,
    ledgeX: 0.5,
    ledgeY: 0.6,
    ledgeZ: 0,
    endX: 0.85,
    endY: 0.6,
    endZ: 0,
    heading: 0,
    heightDeltaM: 0.70,
    worldHeightDeltaM: 0.70 * ENTITY_SCALE,
    leadSide: 1,
    elapsed: 0.08,
    duration: 0.35,
  };

  computeCharacterClimbPoseInPlace(baseClimb, out);
  const stepArmZ = Math.max(out.armLRotZ, out.armRRotZ);

  const highClimb: ClimbState = {
    ...baseClimb,
    kind: 'climb_high',
    ledgeY: 2.25 * ENTITY_SCALE,
    endY: 2.25 * ENTITY_SCALE,
    heightDeltaM: 2.25,
    worldHeightDeltaM: 2.25 * ENTITY_SCALE,
    elapsed: 0.16,
    duration: 0.82,
  };
  computeCharacterClimbPoseInPlace(highClimb, out);
  const highArmZ = Math.max(out.armLRotZ, out.armRRotZ);

  assert.ok(highArmZ > stepArmZ + 1.0, `expected overhead reach for high climb (high=${highArmZ}, step=${stepArmZ})`);

  // High climb trajectory lifts vertically before pushing forward into the wall
  const traj = sampleClimbTrajectoryInPlace(
    { ...highClimb, elapsed: highClimb.duration * 0.4 },
    _climbTrajScratch
  );
  const hFrac = (traj.x - highClimb.startX) / (highClimb.endX - highClimb.startX);
  const vFrac = (traj.y - highClimb.startY) / (highClimb.endY - highClimb.startY);
  assert.ok(vFrac > hFrac + 0.35, `expected vertical-first pull-up (v=${vFrac}, h=${hFrac})`);

  // All climb kinds settle smoothly to upright neutral pose at p = 1
  for (const kind of ['step_up', 'vault_low', 'climb_mid', 'climb_high'] as const) {
    computeCharacterClimbPoseInPlace({ ...baseClimb, kind, elapsed: 1, duration: 1 }, out);
    assert.ok(Math.abs(out.bodyPosY) < 0.02, `${kind} should finish with neutral bodyPosY`);
    assert.ok(Math.abs(out.bodyRotZ) < 0.02, `${kind} should finish with upright torso`);
    assert.ok(Math.abs(out.legLRotZ) < 0.02 && Math.abs(out.legRRotZ) < 0.02, `${kind} legs upright`);
  }
});

test('stepPlayerOnFoot climbs onto a parked car, stays supported on top, and walks off cleanly', () => {
  const vx = 0;
  const vz = 0;
  const baseY = surfaceHeightAtXZ(vx, vz);
  const sedan = makeVehicle({
    id: 'parked-taxi',
    kind: 'taxi',
    lat: zToLat(vz),
    lng: xToLng(vx),
    heading: 0,
    bodyY: baseY,
  });

  const startX = sedan.lengthM * 0.5 * ENTITY_SCALE + 0.45;
  const player = makePlayerAtXZ(startX, 0);
  player.heading = Math.PI; // facing -X toward car hood

  // Press Jump facing the hood -> starts climb
  stepPlayerOnFoot(player, makeInput({ jumpJustPressed: true }), 1 / 60, TEST_BOUNDS, Math.PI, undefined, [sedan]);
  assert.ok(player.climb, 'player should initiate climb onto car hood');
  assert.equal(player.climb.targetVehicleId, sedan.id);
  assert.ok(
    player.climb.duration > 0.4 && player.climb.duration < 0.95,
    `expected snappy mechanical climb duration (0.4..0.95s), got ${player.climb.duration}`
  );

  // Advance until climb completes
  for (let i = 0; i < 240 && player.climb; i++) {
    stepPlayerOnFoot(player, makeInput(), 1 / 60, TEST_BOUNDS, Math.PI, undefined, [sedan]);
  }
  assert.equal(player.climb, undefined, 'climb should finish cleanly');
  const expectedHoodY = getVehicleTopYAtWorldXZ(sedan, lngToX(player.lng), latToZ(player.lat), 0.2)!;
  assert.ok(expectedHoodY > baseY + 0.5, 'player should land inside car hood footprint');
  assert.equal(player.supportVehicleId, sedan.id, 'player should be supported by the sedan');
  assert.ok(Math.abs((player.bodyY ?? 0) - expectedHoodY) < 0.06, 'feet should sit flush on hood');

  // Stand still for 0.5 s: player stays supported on top of the hood without falling through
  for (let i = 0; i < 30; i++) {
    stepPlayerOnFoot(player, makeInput(), 1 / 60, TEST_BOUNDS, Math.PI, undefined, [sedan]);
  }
  assert.equal(player.supportVehicleId, sedan.id);
  assert.ok(Math.abs((player.bodyY ?? 0) - expectedHoodY) < 0.06);

  // Check elevated support query reports the car
  const sup = queryElevatedSupportInPlace(
    lngToX(player.lng),
    latToZ(player.lat),
    baseY,
    player.bodyY!,
    [sedan],
    _climbSupportScratch
  );
  assert.equal(sup.found, true);
  assert.equal(sup.vehicleId, sedan.id);

  // Walk backward off the hood (+X) until no longer over the car; player falls back down cleanly
  for (let i = 0; i < 90; i++) {
    stepPlayerOnFoot(player, makeInput({ up: true }), 1 / 60, TEST_BOUNDS, 0, undefined, [sedan]);
  }
  assert.equal(player.supportVehicleId, null, 'player should leave car support after walking off');
  const roadY = surfaceHeightAtXZ(lngToX(player.lng), latToZ(player.lat));
  assert.ok(Math.abs((player.bodyY ?? 0) - roadY) < 0.08, 'player should land back on road');
});

test('angled climb generates grounded approach pathfinding waypoint and turns heading smoothly without snapping', () => {
  const vx = 0;
  const vz = 0;
  const baseY = surfaceHeightAtXZ(vx, vz);
  const sedan = makeVehicle({
    id: 'angled-sedan',
    kind: 'taxi',
    lat: zToLat(vz),
    lng: xToLng(vx),
    heading: 0,
    bodyY: baseY,
  });

  // Start slightly farther out and angled away from the hood normal
  const startX = sedan.lengthM * 0.5 * ENTITY_SCALE + 1.05;
  const startZ = 0.25;
  const initialHeading = Math.PI - 0.85;
  const target = detectClimbTarget({
    x: startX,
    z: startZ,
    feetY: baseY,
    dirX: -0.92,
    dirZ: -0.35,
    airborne: false,
    leadSide: 1,
    currentHeading: initialHeading,
    entrySpeed: 2.4,
    entryWalkPhase: 0.7,
    vehicles: [sedan],
    surfaceHeightFn: surfaceHeightAtXZ,
  });

  assert.ok(target, 'expected angled climb target onto car hood');
  assert.ok(target.approachX !== undefined && target.approachZ !== undefined, 'expected approach waypoint');
  assert.ok((target.approachEndT ?? 0) > 0.1, `expected visible approach phase, got ${target.approachEndT}`);
  assert.ok(target.startHeading !== undefined, 'expected startHeading to be recorded');

  const t0 = sampleClimbTrajectoryInPlace({ ...target, elapsed: 0 }, _climbTrajScratch);
  const h0 = t0.heading;
  const tMidApp = sampleClimbTrajectoryInPlace(
    { ...target, elapsed: target.duration * (target.approachEndT! * 0.5) },
    _climbTrajScratch
  );
  const hMidApp = tMidApp.heading;
  const tEndApp = sampleClimbTrajectoryInPlace(
    { ...target, elapsed: target.duration * target.approachEndT! },
    _climbTrajScratch
  );
  const hEndApp = tEndApp.heading;

  const angleDist = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  assert.ok(angleDist(h0, initialHeading) < 1e-4, 'heading should start at player entry heading without snapping');
  assert.ok(
    angleDist(hMidApp, target.heading) < angleDist(h0, target.heading),
    'heading should smoothly turn toward obstacle normal during approach'
  );
  assert.ok(
    angleDist(hEndApp, target.heading) < 0.05,
    `heading should square up to obstacle by end of approach (diff=${angleDist(hEndApp, target.heading)})`
  );

  // Grounded approach pose should stay smooth across the transition into the climb
  const pA = createCharacterRunPoseScratch();
  const pB = createCharacterRunPoseScratch();
  const appEndSec = target.duration * target.approachEndT!;
  computeCharacterClimbPoseInPlace({ ...target, elapsed: Math.max(0, appEndSec - 1 / 60) }, pA);
  computeCharacterClimbPoseInPlace({ ...target, elapsed: appEndSec + 1 / 60 }, pB);
  assert.ok(Math.abs(pB.bodyPosY - pA.bodyPosY) < 0.08, 'bodyPosY should transition smoothly out of approach');
  assert.ok(Math.abs(pB.bodyRotZ - pA.bodyRotZ) < 0.14, 'torso pitch should transition smoothly out of approach');
  assert.ok(Math.abs(pB.armRRotZ - pA.armRRotZ) < 0.28, 'right arm should blend smoothly out of approach');
  assert.ok(Math.abs(pB.armLRotZ - pA.armLRotZ) < 0.28, 'left arm should blend smoothly out of approach');
});

test('climb spring-damper dynamics add smooth secondary motion and settle cleanly to neutral at completion', () => {
  const climb: ClimbState = {
    kind: 'climb_mid',
    targetType: 'collider',
    startX: 0,
    startY: 0,
    startZ: 0,
    approachX: 0.45,
    approachY: 0,
    approachZ: 0,
    approachEndT: 0.22,
    ledgeX: 1.0,
    ledgeY: 1.25,
    ledgeZ: 0,
    endX: 1.65,
    endY: 1.25,
    endZ: 0,
    heading: 0,
    heightDeltaM: 1.25,
    worldHeightDeltaM: 1.25,
    startHeading: 0.35,
    entrySpeed: 1.8,
    entryWalkPhase: 0.2,
    elapsed: 0,
    duration: 2.0,
    leadSide: 1,
  };

  const dyn = createClimbDynamicsState();
  const basePose = createCharacterRunPoseScratch();
  const dynPose = createCharacterRunPoseScratch();
  let sawSecondaryMotion = false;
  let maxBodyStep = 0;
  let prevBodyY = 0;

  const steps = 120;
  const dt = climb.duration / steps;
  for (let i = 0; i <= steps; i++) {
    climb.elapsed = i * dt;
    stepClimbDynamics(dyn, climb, dt);
    computeCharacterClimbPoseInPlace(climb, basePose);
    computeCharacterClimbPoseInPlace(climb, dynPose);
    applyClimbDynamicsToPose(dynPose, climb, dyn);
    if (i > 0) {
      maxBodyStep = Math.max(maxBodyStep, Math.abs(dynPose.bodyPosY - prevBodyY));
    }
    prevBodyY = dynPose.bodyPosY;
    if (
      Math.abs(dynPose.bodyPosY - basePose.bodyPosY) > 0.002 ||
      Math.abs(dynPose.headRotZ - basePose.headRotZ) > 0.002
    ) {
      sawSecondaryMotion = true;
    }
  }

  assert.ok(sawSecondaryMotion, 'expected spring-damper secondary motion during climb');
  assert.ok(maxBodyStep < 0.08, `expected smooth frame-to-frame bodyPosY motion, got step=${maxBodyStep}`);
  assert.ok(Math.abs(dynPose.bodyPosY) < 0.02, 'climb with dynamics should settle upright at p = 1');
  assert.ok(Math.abs(dynPose.bodyRotZ) < 0.02, 'torso pitch should settle upright at p = 1');
  assert.ok(Math.abs(dynPose.headRotZ) < 0.02, 'head pitch should settle level at p = 1');
});

test('wall climbs stay strictly outside the obstacle face until vertical height clears the rim', () => {
  const outPose = createCharacterRunPoseScratch();
  for (const kind of ['vault_low', 'climb_mid', 'climb_high'] as const) {
    const wallX = 1.0;
    const wallH = kind === 'vault_low' ? 0.95 : kind === 'climb_mid' ? 1.35 : 1.85;
    const climb: ClimbState = {
      kind,
      targetType: 'collider',
      startX: 0.2,
      startY: 0,
      startZ: 0,
      approachX: wallX - 0.62,
      approachY: 0,
      approachZ: 0,
      approachEndT: 0.22,
      ledgeNormalX: -1,
      ledgeNormalZ: 0,
      ledgeX: wallX,
      ledgeY: wallH,
      ledgeZ: 0,
      endX: wallX + 0.44,
      endY: wallH,
      endZ: 0,
      heading: 0,
      heightDeltaM: wallH / ENTITY_SCALE,
      worldHeightDeltaM: wallH,
      startHeading: 0,
      entrySpeed: 1.5,
      entryWalkPhase: 0,
      elapsed: 0,
      duration: 2.2,
      leadSide: 1,
    };

    const samples = 120;
    for (let i = 0; i <= samples; i++) {
      climb.elapsed = (i / samples) * climb.duration;
      const tr = sampleClimbTrajectoryInPlace(climb, _climbTrajScratch);
      computeCharacterClimbPoseInPlace(climb, outPose);

      // While feet are meaningfully below the rim, both origin AND pitched head projection must stay outside wallX
      if (tr.y < wallH - 0.14) {
        const originClearance = wallX - tr.x;
        const headForwardShift = Math.sin(Math.max(0, -outPose.bodyRotZ)) * (1.48 * ENTITY_SCALE);
        const headClearance = originClearance - headForwardShift;
        assert.ok(
          originClearance > 0.45,
          `${kind} origin clipped close to wall at t=${(i / samples).toFixed(2)}: clearance=${originClearance.toFixed(3)}`
        );
        assert.ok(
          headClearance > 0.22,
          `${kind} pitched head clipped toward wall at t=${(i / samples).toFixed(2)}: headClearance=${headClearance.toFixed(3)}`
        );
      }
      // During top-out mantle, pose bodyPosY must stay gentle so feet don't sink into the rim
      assert.ok(
        outPose.bodyPosY >= -0.12,
        `${kind} bodyPosY dipped too low (${outPose.bodyPosY.toFixed(3)}) and would sink into top surface`
      );
    }
  }
});

test('hand-anchored vault/climbs aim palms directly at the rim and step_up stays leg-driven', () => {
  const pose = createCharacterRunPoseScratch();
  const wallX = 1.0;

  // step_up: legs lead and plant, arms stay low for balance (not overhead grabbing)
  const stepClimb: ClimbState = {
    kind: 'step_up',
    targetType: 'collider',
    startX: wallX - 0.50,
    startY: 0,
    startZ: 0,
    approachX: wallX - 0.48,
    approachY: 0,
    approachZ: 0,
    approachEndT: 0,
    ledgeX: wallX,
    ledgeY: 0.55,
    ledgeZ: 0,
    endX: wallX + 0.40,
    endY: 0.55,
    endZ: 0,
    heading: 0,
    heightDeltaM: 0.55 / ENTITY_SCALE,
    worldHeightDeltaM: 0.55,
    leadSide: 1,
    elapsed: 0.14,
    duration: 0.44,
  };
  const stepTraj = sampleClimbTrajectoryInPlace(stepClimb, _climbTrajScratch);
  assert.ok(stepTraj.y <= 0.08, `step_up must keep body grounded while planting lead leg (y=${stepTraj.y})`);
  computeCharacterClimbPoseInPlace(stepClimb, pose);
  assert.ok(
    pose.legRRotZ > 0.35 && pose.kneeRRotZ < -0.5,
    `step_up lead leg should actively bend up toward the top surface (leg=${pose.legRRotZ}, knee=${pose.kneeRRotZ})`
  );
  assert.ok(
    Math.max(pose.armLRotZ, pose.armRRotZ) < 0.85,
    'step_up should use legs as base rather than grabbing overhead'
  );

  // vault_low: hands stay planted toward the ledge rim while feet remain grounded initially
  const vaultClimb: ClimbState = {
    ...stepClimb,
    kind: 'vault_low',
    approachX: wallX - 0.58,
    ledgeY: 0.96,
    endY: 0.96,
    heightDeltaM: 0.96 / ENTITY_SCALE,
    worldHeightDeltaM: 0.96,
    elapsed: 0.12,
    duration: 0.62,
  };
  const vaultTraj = sampleClimbTrajectoryInPlace(vaultClimb, _climbTrajScratch);
  assert.ok(vaultTraj.y <= 0.04, `vault_low should keep feet grounded during hand plant (y=${vaultTraj.y})`);
  computeCharacterClimbPoseInPlace(vaultClimb, pose);
  assert.ok(
    pose.armRRotZ > 0.7 && pose.armLRotZ > 0.7,
    `vault_low palms should reach forward/up to plant on the rim (L=${pose.armLRotZ}, R=${pose.armRRotZ})`
  );
});

test('climb realism adds asymmetric hand catch, torso counter-rotation, catch dip, and accurate gaze tracking', () => {
  const pose = createCharacterRunPoseScratch();
  const wallX = 1.0;

  // High climb (leadSide = 1 -> right hand leads)
  const highClimb: ClimbState = {
    kind: 'climb_high',
    targetType: 'collider',
    startX: wallX - 0.62,
    startY: 0,
    startZ: 0,
    approachX: wallX - 0.62,
    approachY: 0,
    approachZ: 0,
    approachEndT: 0,
    ledgeNormalX: -1,
    ledgeNormalZ: 0,
    ledgeX: wallX,
    ledgeY: 1.9,
    ledgeZ: 0,
    endX: wallX + 0.44,
    endY: 1.9,
    endZ: 0,
    heading: 0,
    heightDeltaM: 1.9 / ENTITY_SCALE,
    worldHeightDeltaM: 1.9,
    leadSide: 1,
    elapsed: 0.08,
    duration: 1.15,
  };

  // Asymmetric catch: leading right arm reaches/plants noticeably ahead of trailing left arm
  computeCharacterClimbPoseInPlace(highClimb, pose);
  assert.ok(
    pose.armRRotZ > pose.armLRotZ + 0.12,
    `lead right arm should reach ahead of trailing left arm on catch (R=${pose.armRRotZ.toFixed(3)}, L=${pose.armLRotZ.toFixed(3)})`
  );

  // Dead-hang catch deceleration: vertical velocity slows around c ≈ 0.22 relative to initial jump impulse
  const dt = 0.02;
  const y0 = sampleClimbTrajectoryInPlace({ ...highClimb, elapsed: highClimb.duration * 0.08 }, _climbTrajScratch).y;
  const y1 = sampleClimbTrajectoryInPlace({ ...highClimb, elapsed: highClimb.duration * 0.08 + dt }, _climbTrajScratch).y;
  const y2 = sampleClimbTrajectoryInPlace({ ...highClimb, elapsed: highClimb.duration * 0.21 }, _climbTrajScratch).y;
  const y3 = sampleClimbTrajectoryInPlace({ ...highClimb, elapsed: highClimb.duration * 0.21 + dt }, _climbTrajScratch).y;
  const jumpVel = (y1 - y0) / dt;
  const catchVel = (y3 - y2) / dt;
  assert.ok(
    catchVel < jumpVel,
    `climb_high should absorb body weight with catch deceleration (jumpVel=${jumpVel.toFixed(2)}, catchVel=${catchVel.toFixed(2)})`
  );

  // Gaze tracking: look UP (+Z) at the high rim on jump-catch, then DOWN toward landing surface on mantle
  computeCharacterClimbPoseInPlace({ ...highClimb, elapsed: highClimb.duration * 0.14 }, pose);
  const catchHeadZ = pose.headRotZ;
  assert.ok(catchHeadZ > 0.15, `expected head pitched UP toward high rim on catch (got ${catchHeadZ.toFixed(3)})`);

  // Mid-climb torso counter-rotation makes the ascent fluid & human
  computeCharacterClimbPoseInPlace({ ...highClimb, elapsed: highClimb.duration * 0.36 }, pose);
  assert.ok(Math.abs(pose.bodyRotY) > 0.08, `expected natural torso counter-rotation mid-climb (got ${pose.bodyRotY.toFixed(3)})`);

  computeCharacterClimbPoseInPlace({ ...highClimb, elapsed: highClimb.duration * 0.72 }, pose);
  const mantleHeadZ = pose.headRotZ;
  assert.ok(
    mantleHeadZ < catchHeadZ - 0.25 && mantleHeadZ < 0.02,
    `expected gaze to shift DOWN toward landing surface during mantle (catch=${catchHeadZ.toFixed(3)}, mantle=${mantleHeadZ.toFixed(3)})`
  );

  // Counter-rotation settles cleanly to 0 at completion
  computeCharacterClimbPoseInPlace({ ...highClimb, elapsed: highClimb.duration }, pose);
  assert.ok(Math.abs(pose.bodyRotY) < 0.01 && Math.abs(pose.headRotZ) < 0.02);
});

