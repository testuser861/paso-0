import assert from 'node:assert/strict';
import test from 'node:test';
import { getVehicleMirrorGloss } from '../game3d/carBodyMirror3d';
import { SALANTO_BADGE_COPY } from '../game3d/models3d';
import { ALL_DEV_VEHICLE_OPTIONS, spawnDevVehicleInFront } from './devTools';
import { pickVehicleKindForRoadClass } from './geo';
import { getVehicleCabinBallisticSpec } from './vehicleBallistics';
import { getExitVehicleAnchors } from './vehicleExit';
import {
  applyVehiclePanelImpact,
  getVehicleDoorWorldSegment,
  stepVehicleDoorPhysics,
  stepVehicleHoodTrunkPhysics,
} from './vehiclePanelDamage';
import { getVehicleChassisSpec, getVehicleHullBounds } from './vehicleSuspension';
import { createInitialPlayer, createInitialVehicles, VEHICLE_SPECS } from './worldInit';

const EXPECTED_COLORS = ['#64748b', '#f8fafc', '#cbd5e1', '#18181b', '#1d4ed8', '#b91c1c'];

test('Mía Salanto has compact 5-door hatchback specs, exact 6-color palette, and spawns on Calle 129 Sur', () => {
  const spec = VEHICLE_SPECS.salanto;
  assert.equal(spec.name, 'Mía Salanto');
  assert.deepEqual(spec.colors, EXPECTED_COLORS);
  assert.ok(spec.lengthM >= 3.50 && spec.lengthM <= 3.70);
  assert.ok(spec.lengthM < VEHICLE_SPECS.memeo.lengthM);
  assert.ok(spec.mass < VEHICLE_SPECS.memeo.mass);
  assert.ok(spec.hp >= 240);

  const chassis = getVehicleChassisSpec('salanto');
  assert.equal(chassis.wheels.length, 4);
  assert.equal(chassis.headlightCount, 2);
  assert.equal(chassis.taillightCount, 2);

  const hull = getVehicleHullBounds('salanto');
  assert.ok(hull.halfL < getVehicleHullBounds('memeo').halfL);
  assert.ok(hull.hullH >= 1.48 && hull.hullH <= 1.56);

  assert.ok(getVehicleMirrorGloss('salanto') >= 1.0);

  const seenColors = new Set<string>();
  const player = createInitialPlayer();
  for (let i = 0; i < 6; i++) {
    const devVeh = spawnDevVehicleInFront(player, [], 'salanto', i);
    assert.ok(EXPECTED_COLORS.includes(devVeh.color), `Unexpected color: ${devVeh.color}`);
    seenColors.add(devVeh.color);
  }
  assert.equal(seenColors.size, 6, 'Expected dev spawns to cover all 6 requested colors');

  const initial = createInitialVehicles();
  const hero = initial.find((v) => v.id === 'veh-hero-salanto');
  assert.ok(hero, 'Expected hero Mía Salanto spawned near Parque Principal');
  assert.equal(hero.kind, 'salanto');
  assert.equal(hero.name, 'Mía Salanto');
  assert.ok(EXPECTED_COLORS.includes(hero.color), `Unexpected hero color: ${hero.color}`);
});

test('Mía Salanto integrates with ballistics, exits, door segments, and panel damage physics', () => {
  const ballistic = getVehicleCabinBallisticSpec('salanto');
  assert.ok(ballistic.roofY > 1.45);
  assert.ok(ballistic.halfCabW > 0.65);

  const initial = createInitialVehicles();
  const veh = initial.find((v) => v.kind === 'salanto')!;
  const anchors = getExitVehicleAnchors(veh);
  assert.ok(Number.isFinite(anchors.standX) && Number.isFinite(anchors.seatX));

  const leftSeg = getVehicleDoorWorldSegment(veh, 'left', 0.4);
  assert.ok(leftSeg.doorLen > 0.8 && leftSeg.doorLen < 1.1);

  assert.ok(applyVehiclePanelImpact(veh, 'front', -1, 24) > 0);
  assert.equal(veh.hoodDamaged, true);
  assert.ok(applyVehiclePanelImpact(veh, 'rear', 1, 24) > 0);
  assert.equal(veh.trunkDamaged, true);
  assert.ok(applyVehiclePanelImpact(veh, 'side', -1, 24) > 0);
  assert.equal(veh.leftDoorDamaged, true);

  veh.speed = 20;
  stepVehicleHoodTrunkPhysics(veh, 0.04);
  stepVehicleDoorPhysics(veh, 0.04);
  assert.ok((veh.hoodAngle ?? 0) > 0);
  assert.ok((veh.trunkAngle ?? 0) > 0);
});

test('Mía Salanto circulates across all drivable road classes', () => {
  const seen = new Set<number>();
  for (const roadClass of [0, 1, 2, 3, 4]) {
    for (let i = 0; i < 80; i++) {
      if (pickVehicleKindForRoadClass(roadClass, i / 80) === 'salanto') {
        seen.add(roadClass);
        break;
      }
    }
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4]);
});

test('Mía Salanto name and rear badges contain zero Kia, Picanto, or Ion trademarks', () => {
  const devName = ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'salanto')?.name ?? '';
  const allCopy = [
    VEHICLE_SPECS.salanto.name,
    devName,
    ...Object.values(SALANTO_BADGE_COPY),
  ];
  for (const label of allCopy) {
    assert.doesNotMatch(label, /\bkia\b/i, `Forbidden real brand found: ${label}`);
    assert.doesNotMatch(label, /picanto/i, `Forbidden real model name found: ${label}`);
    assert.doesNotMatch(label, /\bion\b/i, `Forbidden trim name found: ${label}`);
  }
  assert.equal(SALANTO_BADGE_COPY.brand, 'MÍA');
  assert.equal(SALANTO_BADGE_COPY.model, 'SALANTO');
});
