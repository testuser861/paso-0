import assert from 'node:assert/strict';
import test from 'node:test';
import { createCharacterRunPoseScratch } from './characterRunPose';
import {
  CLIMB_HIGH_MAX_M,
  CLIMB_MIN_HEIGHT_M,
  _climbSupportScratch,
  _climbTrajScratch,
  classifyClimbHeight,
  computeCharacterClimbPoseInPlace,
  detectClimbTarget,
  getVehicleTopYAtWorldXZ,
  queryElevatedSupportInPlace,
  sampleClimbTrajectoryInPlace,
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

  // Advance until climb completes
  for (let i = 0; i < 60 && player.climb; i++) {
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
