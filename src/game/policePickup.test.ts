import test from 'node:test';
import assert from 'node:assert/strict';
import { VEHICLE_SPECS, createInitialPlayer, createInitialVehicles } from './worldInit';
import { getVehicleChassisSpec, getVehicleHullBounds } from './vehicleSuspension';
import { getVehicleCabinBallisticSpec } from './vehicleBallistics';
import { getVehicleDoorWorldSegment } from './vehiclePanelDamage';
import { getExitVehicleAnchors } from './vehicleExit';
import { getVehicleAnchors } from './hijack';
import { getVehicleArrestOfficerCoords } from './policeArrest';
import { getVehicleMirrorGloss } from '../game3d/carBodyMirror3d';
import { computeVehicleSurfaceRumble } from './gamepad';
import { stepRagdoll } from './ragdollPhysics';
import { CALDAS_URBAN_BOUNDS } from './geo';
import type { Pedestrian, Vehicle } from './types';

function makePolicePickup(): Vehicle {
  const existing = createInitialVehicles().find((v) => v.kind === 'police');
  if (existing) return { ...existing };
  const base = createInitialVehicles()[0];
  const spec = VEHICLE_SPECS.police;
  return {
    ...base,
    id: 'test-police-pickup',
    kind: 'police',
    name: spec.name,
    heading: 0,
    speed: 0,
    maxSpeed: spec.maxSpeed,
    accel: spec.accel,
    turnRate: spec.turnRate,
    lengthM: spec.lengthM,
    widthM: spec.widthM,
    mass: spec.mass,
    hp: spec.hp,
    maxHp: spec.hp,
    color: spec.colors[0],
    accentColor: spec.accentColor,
    occupiedBy: 'npc',
    policeCrewCount: 2,
    policeDriverPresent: true,
    policePassengerPresent: true,
  };
}

test('police pickup spec is slightly larger and heavier than sedan and SUV', () => {
  const police = VEHICLE_SPECS.police;
  const sedan = VEHICLE_SPECS.wolverine;
  const suv = VEHICLE_SPECS.suv;

  assert.ok(police.lengthM > sedan.lengthM && police.lengthM > suv.lengthM);
  assert.ok(police.widthM > sedan.widthM && police.widthM >= suv.widthM);
  assert.ok(police.mass > sedan.mass && police.mass > suv.mass);
  assert.ok(police.mass > 1950 && police.mass <= 2400);
  assert.ok(police.hp >= 400);
  assert.equal(police.colors[0], '#f8fafc');
  assert.equal(police.accentColor, '#1e3a8a');
});

test('police pickup suspension, hull bounds, and wheel layout match double-cab pickup', () => {
  const chassis = getVehicleChassisSpec('police');
  const sedanChassis = getVehicleChassisSpec('wolverine');
  const hull = getVehicleHullBounds('police');

  assert.equal(chassis.lengthM, VEHICLE_SPECS.police.lengthM);
  assert.equal(chassis.widthM, VEHICLE_SPECS.police.widthM);
  assert.equal(chassis.wheels.length, 4);
  assert.ok(chassis.wheelRadius > sedanChassis.wheelRadius);
  assert.ok(chassis.rideHeight > sedanChassis.rideHeight);
  assert.ok(hull.hullH > getVehicleHullBounds('wolverine').hullH);
  assert.ok(hull.halfL > getVehicleHullBounds('suv').halfL);
  assert.ok(chassis.headlightX > 2.4 && chassis.taillightX < -2.4);
});

test('police pickup door segments, ballistic cabin, exit, hijack, and arrest anchors stay aligned', () => {
  const cop = makePolicePickup();
  const cabin = getVehicleCabinBallisticSpec('police');
  const leftDoor = getVehicleDoorWorldSegment(cop, 'left', 0);
  const exit = getExitVehicleAnchors(cop);
  const hijack = getVehicleAnchors(cop);
  const arrest = getVehicleArrestOfficerCoords(cop);

  assert.ok(cabin.roofY > getVehicleCabinBallisticSpec('wolverine').roofY);
  assert.equal(cabin.seatX, exit.seatLocalX);
  assert.equal(hijack.seatX, exit.seatX);
  assert.equal(hijack.seatZ, exit.seatZ);
  assert.equal(exit.seatLat, hijack.seatLat);
  assert.ok(Math.abs(leftDoor.doorLen - 0.96) < 0.01);
  assert.ok(arrest.pullLat > arrest.gripLat);
  assert.ok(arrest.gripLat > cop.widthM * 0.5);
  assert.ok(getVehicleMirrorGloss('police') >= getVehicleMirrorGloss('wolverine'));
});

test('police pickup spawns cleanly and carries pickup haptic weighting', () => {
  const vehs = createInitialVehicles();
  const patrol = vehs.find((v) => v.kind === 'police');
  if (patrol) {
    assert.equal(patrol.mass, VEHICLE_SPECS.police.mass);
    assert.equal(patrol.lengthM, VEHICLE_SPECS.police.lengthM);
  }
  const hapticsPolice = computeVehicleSurfaceRumble({
    speedMs: 18,
    maxSpeedMs: 40,
    lateralSpeedMs: 0,
    handbrake: false,
    distTraveledM: 12,
    suspVel: 0,
    surface: 'cobblestone',
    prevSurface: 'asphalt_urban',
    vehicleKind: 'police',
  });
  const hapticsSuv = computeVehicleSurfaceRumble({
    speedMs: 18,
    maxSpeedMs: 40,
    lateralSpeedMs: 0,
    handbrake: false,
    distTraveledM: 12,
    suspVel: 0,
    surface: 'cobblestone',
    prevSurface: 'asphalt_urban',
    vehicleKind: 'suv',
  });
  assert.ok(hapticsPolice.strongMagnitude >= hapticsSuv.strongMagnitude);
});

test('police pickup ragdoll open-bed profile does not trap ped under cab roof height', () => {
  const cop = makePolicePickup();
  const ped: Pedestrian = {
    id: 'ped-bed-test',
    role: 'citizen',
    lat: cop.lat,
    lng: cop.lng,
    heading: 0,
    speed: 0,
    walkSpeed: 1.5,
    state: 'ko',
    koTimer: 1.5,
    hitFlash: 0,
    targetNodeId: '',
    hp: 0,
    maxHp: 100,
    shirtColor: '#2563eb',
    hairColor: '#1f2937',
    walkPhase: 0,
    dialogueText: '',
    dialogueTimer: 0,
  };
  const player = createInitialPlayer();
  assert.equal(
    stepRagdoll(ped, 1 / 60, CALDAS_URBAN_BOUNDS, (x, z) => ({ x, z, hit: false }), false, () => 0, [cop]),
    false
  );
  assert.ok(player.hp > 0);
});
