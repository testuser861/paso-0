import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePartialContactWeightTransferInPlace,
  createPartialContactWeightTransferScratch,
} from './vehicleLandingAssist';
import { stepWheelDrivenVehiclePhysics } from './vehicleImpactPhysics';
import { stepVehiclePhysics } from './physics';
import { createInitialVehicles } from './worldInit';
import { CALDAS_URBAN_BOUNDS, metersXZToLatLng } from './geo';
import type { Vehicle } from './types';

function makeSedan(overrides: Partial<Vehicle>): Vehicle {
  const ll = metersXZToLatLng(0, 0);
  return {
    ...createInitialVehicles()[0],
    id: 'weight-transfer-sedan',
    kind: 'wolverine',
    lat: ll.lat,
    lng: ll.lng,
    heading: 0,
    speed: 14,
    lateralSpeed: 0,
    verticalY: 0,
    bodyY: 0,
    verticalVel: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    pitchVel: 0,
    rollVel: 0,
    pitchImpulse: 0,
    rollAngle: 0,
    yawVel: 0,
    groundedWheelCount: 4,
    wasAirborne: false,
    hp: 240,
    maxHp: 240,
    occupiedBy: 'player',
    onFire: false,
    exploded: false,
    waterDamaged: false,
    fallen: false,
    ...overrides,
  } as Vehicle;
}

function makeMoto(overrides: Partial<Vehicle>): Vehicle {
  const ll = metersXZToLatLng(0, 0);
  const baseMoto =
    createInitialVehicles().find((veh) => veh.kind === 'moto') ?? createInitialVehicles()[0];
  return {
    ...baseMoto,
    id: 'air-control-moto',
    kind: 'moto',
    lat: ll.lat,
    lng: ll.lng,
    heading: 0,
    speed: 18,
    lateralSpeed: 0,
    verticalY: 2.8,
    bodyY: 2.8,
    verticalVel: 2.0,
    bodyPitch: 0.05,
    bodyRoll: 0,
    pitchVel: 0,
    rollVel: 0,
    pitchImpulse: 0,
    rollAngle: 0,
    yawVel: 0,
    groundedWheelCount: 0,
    wasAirborne: true,
    hp: 150,
    maxHp: 150,
    occupiedBy: 'player',
    onFire: false,
    exploded: false,
    waterDamaged: false,
    fallen: false,
    ...overrides,
  } as Vehicle;
}

test('computePartialContactWeightTransferInPlace transfers downward momentum into rotation on partial wheel contact', () => {
  const out = createPartialContactWeightTransferScratch();

  // Rear 2 tires grounded, nose high (+0.32 rad): must pitch nose DOWN (deltaPitchVel < 0)
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 5.5,
      meanGroundedX: -1.3,
      meanGroundedZ: 0,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: 0.32,
      relRoll: 0,
      frontGrounded: 0,
      rearGrounded: 2,
      leftGrounded: 1,
      rightGrounded: 1,
    },
    out
  );
  assert.ok(out.deltaPitchVel < -1.0, `rear-2 landing should drop nose, got ${out.deltaPitchVel}`);
  assert.equal(out.deltaRollVel, 0);
  assert.ok(out.vertVelScale < 0.92 && out.vertVelScale >= 0.48, `expected absorbed vertVelScale, got ${out.vertVelScale}`);

  // Steeper angle transfers more rotational impulse than shallow angle
  const steepPitchDelta = out.deltaPitchVel;
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 5.5,
      meanGroundedX: -1.3,
      meanGroundedZ: 0,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: 0.08,
      relRoll: 0,
      frontGrounded: 0,
      rearGrounded: 2,
      leftGrounded: 1,
      rightGrounded: 1,
    },
    out
  );
  assert.ok(
    Math.abs(steepPitchDelta) > Math.abs(out.deltaPitchVel),
    `steeper rear landing (${steepPitchDelta}) should transfer more than shallow (${out.deltaPitchVel})`
  );

  // Front 2 tires grounded, tail high (-0.28 rad): must pitch tail DOWN (deltaPitchVel > 0)
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 5.0,
      meanGroundedX: 1.3,
      meanGroundedZ: 0,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: -0.28,
      relRoll: 0,
      frontGrounded: 2,
      rearGrounded: 0,
      leftGrounded: 1,
      rightGrounded: 1,
    },
    out
  );
  assert.ok(out.deltaPitchVel > 1.0, `front-2 landing should drop tail, got ${out.deltaPitchVel}`);

  // Right 2 tires grounded (+0.25 rad roll): must drop left side (deltaRollVel < 0)
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 4.8,
      meanGroundedX: 0,
      meanGroundedZ: 0.85,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: 0,
      relRoll: 0.25,
      frontGrounded: 1,
      rearGrounded: 1,
      leftGrounded: 0,
      rightGrounded: 2,
    },
    out
  );
  assert.ok(out.deltaRollVel < -1.0, `right-2 landing should drop left side, got ${out.deltaRollVel}`);

  // Left 2 tires grounded (-0.25 rad roll): must drop right side (deltaRollVel > 0)
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 4.8,
      meanGroundedX: 0,
      meanGroundedZ: -0.85,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: 0,
      relRoll: -0.25,
      frontGrounded: 1,
      rearGrounded: 1,
      leftGrounded: 2,
      rightGrounded: 0,
    },
    out
  );
  assert.ok(out.deltaRollVel > 1.0, `left-2 landing should drop right side, got ${out.deltaRollVel}`);

  // All 4 tires grounded -> zero transfer
  computePartialContactWeightTransferInPlace(
    {
      impactVy: 6.0,
      meanGroundedX: 0,
      meanGroundedZ: 0,
      halfWheelbase: 1.3,
      halfTrack: 0.85,
      relPitch: 0.2,
      relRoll: 0.2,
      frontGrounded: 2,
      rearGrounded: 2,
      leftGrounded: 2,
      rightGrounded: 2,
    },
    out
  );
  assert.equal(out.deltaPitchVel, 0);
  assert.equal(out.deltaRollVel, 0);
  assert.equal(out.vertVelScale, 1);
});

test('rear-2 and side-2 falling car landings transfer weight onto all 4 wheels without floating', () => {
  const flat = () => 0;

  // Rear 2 tires touchdown at speed (previously broken by clearingRampLip suppressing nose-down torque)
  const rearCar = makeSedan({
    speed: 16,
    verticalY: 0.42,
    bodyY: 0.42,
    verticalVel: -5.5,
    bodyPitch: 0.35,
    pitchVel: 0,
    wasAirborne: true,
    groundedWheelCount: 0,
  });

  let sawNegativePitchVel = false;
  for (let i = 0; i < 60; i++) {
    stepWheelDrivenVehiclePhysics(rearCar, i * 0.25, 0, 1 / 60, flat);
    if ((rearCar.pitchVel ?? 0) < -1.0) sawNegativePitchVel = true;
  }
  assert.ok(sawNegativePitchVel, 'rear-2 touchdown should transfer weight forward with negative pitchVel');
  assert.ok(Math.abs(rearCar.bodyPitch ?? 0) < 0.08, `rear-2 landing should settle flat, got pitch=${rearCar.bodyPitch}`);
  assert.equal(rearCar.groundedWheelCount, 4, 'car should settle onto all 4 wheels');
  assert.ok(!rearCar.fallen, 'controlled rear-2 landing must not flip over');

  // Side 2 tires touchdown with mild lateral speed pivots cleanly onto all 4 wheels
  const sideCar = makeSedan({
    speed: 12,
    lateralSpeed: 2.0,
    verticalY: 0.34,
    bodyY: 0.34,
    verticalVel: -4.6,
    bodyRoll: 0.28,
    rollVel: 0,
    wasAirborne: true,
    groundedWheelCount: 0,
  });

  let sawNegativeRollVel = false;
  for (let i = 0; i < 60; i++) {
    stepWheelDrivenVehiclePhysics(sideCar, i * 0.2, 0, 1 / 60, flat);
    if ((sideCar.rollVel ?? 0) < -0.8) sawNegativeRollVel = true;
  }
  assert.ok(sawNegativeRollVel, 'right-2 touchdown should pivot left side down with negative rollVel');
  assert.ok(Math.abs(sideCar.bodyRoll ?? 0) < 0.08, `side-2 landing should settle flat, got roll=${sideCar.bodyRoll}`);
  assert.equal(sideCar.groundedWheelCount, 4, 'car should settle onto all 4 wheels');
  assert.ok(!sideCar.fallen, 'mild side-2 landing must not flip over');
});

test('descending cars fall under full gravity rather than floaty ascent gravity', () => {
  const flat = () => 0;
  const ascending = makeSedan({
    verticalY: 4.0,
    bodyY: 4.0,
    verticalVel: 6.0,
    wasAirborne: true,
    launchedFromStuntRamp: true,
    groundedWheelCount: 0,
  });
  const descending = makeSedan({
    verticalY: 4.0,
    bodyY: 4.0,
    verticalVel: -2.0,
    wasAirborne: true,
    launchedFromStuntRamp: true,
    groundedWheelCount: 0,
  });

  const dt = 1 / 60;
  stepWheelDrivenVehiclePhysics(ascending, 0, 0, dt, flat);
  stepWheelDrivenVehiclePhysics(descending, 0, 0, dt, flat);

  const ascDrop = Math.abs(ascending.verticalVel! - 6.0);
  const descDrop = Math.abs(descending.verticalVel! - -2.0);
  assert.ok(
    descDrop > ascDrop * 1.5,
    `descent gravity decel (${descDrop.toFixed(4)}) should be much stronger than ascent (${ascDrop.toFixed(4)})`
  );
});

test('small steps, curbs, single-wheel edges, and seam spikes never sky-launch vehicles', () => {
  const measurePeakVertY = (
    kind: import('./types').VehicleKind,
    spd: number,
    hFn: (x: number, z: number) => number,
    dt = 1 / 60,
    steps = 120
  ): number => {
    const car = makeSedan({ kind, speed: spd });
    let x = 0;
    for (let i = 0; i < 30; i++) {
      stepWheelDrivenVehiclePhysics(car, x, 0, dt, hFn);
    }
    let peak = 0;
    for (let i = 0; i < steps; i++) {
      x += spd * dt;
      stepWheelDrivenVehiclePhysics(car, x, 0, dt, hFn);
      if ((car.verticalY ?? 0) > peak) peak = car.verticalY ?? 0;
    }
    return peak;
  };

  const curb14 = (x: number) => (x < 8 ? 0 : 0.14);
  const curb20 = (x: number) => (x < 8 ? 0 : 0.20);
  const oneWheel30 = (x: number, z: number) => (x >= 8 && z > 0.2 ? 0.30 : 0);
  const step50 = (x: number) => (x < 8 ? 0 : 0.50);
  const spike50 = (x: number) => (x > 8 && x < 8.5 ? 0.50 : 0);

  assert.ok(measurePeakVertY('wolverine', 20, curb14) < 0.05, 'sedan must not hop on 14cm curb');
  assert.ok(measurePeakVertY('salanto', 20, curb14) < 0.05, 'salanto must not hop on 14cm curb');
  assert.ok(measurePeakVertY('moto', 20, curb14) < 0.05, 'moto must not hop on 14cm curb');
  assert.ok(measurePeakVertY('wolverine', 40, curb20) < 0.08, 'sedan must not launch on 20cm curb even at 40 m/s');
  assert.ok(measurePeakVertY('wolverine', 20, oneWheel30) < 0.08, 'single wheel clipping 30cm edge must not launch car');
  assert.ok(measurePeakVertY('wolverine', 20, step50, 1 / 60, 120) < 0.18, '50cm step at 60 FPS must not sky-launch');
  assert.ok(measurePeakVertY('wolverine', 20, step50, 1 / 30, 60) < 0.18, '50cm step at 30 FPS must not sky-launch');
  assert.ok(measurePeakVertY('moto', 20, step50, 1 / 60, 120) < 0.18, 'moto hitting 50cm step must not sky-launch');
  assert.ok(measurePeakVertY('wolverine', 25, spike50, 1 / 60, 120) < 0.35, '50cm seam spike must not sky-launch');

  // Non-stunt accidental airborne cars fall under full gravity immediately (not floaty ascent gravity)
  const flat = () => 0;
  const nonStuntAsc = makeSedan({
    verticalY: 4.0,
    bodyY: 4.0,
    verticalVel: 6.0,
    wasAirborne: true,
    groundedWheelCount: 0,
  });
  const nonStuntDesc = makeSedan({
    verticalY: 4.0,
    bodyY: 4.0,
    verticalVel: -2.0,
    wasAirborne: true,
    groundedWheelCount: 0,
  });
  stepWheelDrivenVehiclePhysics(nonStuntAsc, 0, 0, 1 / 60, flat);
  stepWheelDrivenVehiclePhysics(nonStuntDesc, 0, 0, 1 / 60, flat);
  assert.ok(
    Math.abs(Math.abs(nonStuntAsc.verticalVel! - 6.0) - Math.abs(nonStuntDesc.verticalVel! - -2.0)) < 0.01,
    'non-stunt airborne cars must use full gravity on both ascent and descent'
  );
});

test('airborne cars ignore steering and pitch controls while motorcycles keep mid-air control', () => {
  const carSteerRight = makeSedan({
    verticalY: 3.0,
    bodyY: 3.0,
    verticalVel: 2.0,
    groundedWheelCount: 0,
    wasAirborne: true,
    heading: 0.1,
    yawVel: 0,
    bodyPitch: 0.05,
    pitchVel: 0,
    bodyRoll: 0,
    rollVel: 0,
  });
  const carNeutral = makeSedan({
    ...carSteerRight,
    id: 'weight-transfer-sedan-neutral',
  });

  for (let i = 0; i < 20; i++) {
    stepVehiclePhysics(carSteerRight, 1, 1, false, 1, 1 / 60, CALDAS_URBAN_BOUNDS, undefined, undefined, undefined, 1, i / 60);
    stepVehiclePhysics(carNeutral, 0, 0, false, 1, 1 / 60, CALDAS_URBAN_BOUNDS, undefined, undefined, undefined, 0, i / 60);
  }

  assert.equal(carSteerRight.heading, carNeutral.heading, 'airborne car heading must ignore steer input');
  assert.equal(carSteerRight.bodyPitch, carNeutral.bodyPitch, 'airborne car pitch must ignore pitch input');
  assert.equal(carSteerRight.bodyRoll, carNeutral.bodyRoll, 'airborne car roll must ignore steer input');
  assert.equal(carSteerRight.pitchVel, carNeutral.pitchVel, 'airborne car pitchVel must ignore pitch input');

  // Motorcycles MUST still respond to mid-air pitch control (stored on motoPitchAngle / motoPitchVel)
  const motoTilt = makeMoto({ motoPitchAngle: 0, motoPitchVel: 0 });
  const motoNeutral = makeMoto({ id: 'air-control-moto-neutral', motoPitchAngle: 0, motoPitchVel: 0 });
  for (let i = 0; i < 20; i++) {
    stepVehiclePhysics(motoTilt, 0, 0, false, 1, 1 / 60, CALDAS_URBAN_BOUNDS, undefined, undefined, undefined, 1, i / 60);
    stepVehiclePhysics(motoNeutral, 0, 0, false, 1, 1 / 60, CALDAS_URBAN_BOUNDS, undefined, undefined, undefined, 0, i / 60);
  }
  const pitchDiff = Math.abs((motoTilt.motoPitchAngle ?? 0) - (motoNeutral.motoPitchAngle ?? 0));
  assert.ok(pitchDiff > 0.05, `airborne motorcycle must retain mid-air pitch control (diff=${pitchDiff})`);
});
