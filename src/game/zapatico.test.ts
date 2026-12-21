import assert from 'node:assert/strict';
import test from 'node:test';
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
import { createInitialVehicles, VEHICLE_SPECS } from './worldInit';

test('Taxi Zapatico has compact tall hatchback specs and spawns near Parque Principal', () => {
  const spec = VEHICLE_SPECS.zapatico;
  assert.equal(spec.name, 'Taxi Zapatico');
  assert.ok(spec.lengthM < VEHICLE_SPECS.taxi.lengthM, 'Zapatico should be shorter than sedan taxi');
  assert.ok(spec.widthM < VEHICLE_SPECS.taxi.widthM, 'Zapatico should be narrower than sedan taxi');
  assert.ok(spec.mass < VEHICLE_SPECS.taxi.mass, 'Zapatico should be lighter than sedan taxi');
  assert.ok(spec.turnRate > VEHICLE_SPECS.taxi.turnRate, 'Zapatico should turn more nimbly');

  const chassis = getVehicleChassisSpec('zapatico');
  assert.equal(chassis.wheels.length, 4);
  assert.equal(chassis.headlightCount, 2);
  assert.equal(chassis.taillightCount, 2);
  assert.ok(chassis.wheelRadius < getVehicleChassisSpec('taxi').wheelRadius);

  const hull = getVehicleHullBounds('zapatico');
  assert.ok(hull.hullH > getVehicleHullBounds('taxi').hullH, 'Zapatico cabin should be taller');
  assert.ok(hull.halfL < getVehicleHullBounds('taxi').halfL);

  const initial = createInitialVehicles();
  const hero = initial.find((v) => v.id === 'veh-hero-zapatico');
  assert.ok(hero, 'Expected hero Taxi Zapatico spawned near Parque Principal');
  assert.equal(hero.kind, 'zapatico');
  assert.equal(hero.name, 'Taxi Zapatico');
});

test('Taxi Zapatico integrates with ballistics, exits, door segments, and panel damage physics', () => {
  const ballistic = getVehicleCabinBallisticSpec('zapatico');
  assert.ok(ballistic.roofY > getVehicleCabinBallisticSpec('taxi').roofY);
  assert.ok(ballistic.halfCabW < getVehicleCabinBallisticSpec('taxi').halfCabW);

  const initial = createInitialVehicles();
  const veh = initial.find((v) => v.kind === 'zapatico')!;
  const anchors = getExitVehicleAnchors(veh);
  assert.ok(Number.isFinite(anchors.standX) && Number.isFinite(anchors.seatX));
  assert.ok(anchors.seatLat < getExitVehicleAnchors(initial.find((v) => v.kind === 'taxi')!).seatLat);

  const leftSeg = getVehicleDoorWorldSegment(veh, 'left', 0.4);
  assert.ok(leftSeg.doorLen > 0.8 && leftSeg.doorLen < 1.1);

  const multFront = applyVehiclePanelImpact(veh, 'front', -1, 24);
  assert.ok(multFront > 0);
  assert.equal(veh.hoodDamaged, true);

  const multRear = applyVehiclePanelImpact(veh, 'rear', 1, 24);
  assert.ok(multRear > 0);
  assert.equal(veh.trunkDamaged, true);

  const multSide = applyVehiclePanelImpact(veh, 'side', -1, 24);
  assert.ok(multSide > 0);
  assert.equal(veh.leftDoorDamaged, true);

  veh.speed = 18;
  stepVehicleHoodTrunkPhysics(veh, 0.04);
  stepVehicleDoorPhysics(veh, 0.04);
  assert.ok((veh.hoodAngle ?? 0) > 0);
  assert.ok((veh.trunkAngle ?? 0) > 0);
});

test('Taxi Zapatico appears in road traffic mix across urban and service streets', () => {
  const seen = new Set<number>();
  for (const roadClass of [1, 2, 4]) {
    for (let i = 0; i < 40; i++) {
      if (pickVehicleKindForRoadClass(roadClass, i / 40) === 'zapatico') {
        seen.add(roadClass);
        break;
      }
    }
  }
  assert.deepEqual([...seen].sort(), [1, 2, 4]);
});
