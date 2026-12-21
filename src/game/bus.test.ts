import assert from 'node:assert/strict';
import test from 'node:test';
import { getVehicleMirrorGloss } from '../game3d/carBodyMirror3d';
import { BUS_LIVERY_COPY } from '../game3d/models3d';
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

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(collectStrings);
  return [];
}

test('Bus La Valeria has Marcopolo Senior specs, mirror gloss, and spawns near Parque Principal', () => {
  const spec = VEHICLE_SPECS.bus;
  assert.equal(spec.name, 'Bus La Valeria');
  assert.ok(spec.lengthM > VEHICLE_SPECS.suv.lengthM);
  assert.ok(spec.widthM > VEHICLE_SPECS.taxi.widthM);
  assert.ok(spec.mass > VEHICLE_SPECS.suv.mass);
  assert.ok(spec.hp >= 600);
  assert.equal(spec.colors[0], '#f8fafc');
  assert.equal(spec.accentColor, '#d61f26');

  const chassis = getVehicleChassisSpec('bus');
  assert.equal(chassis.wheels.length, 4);
  assert.equal(chassis.headlightCount, 2);
  assert.equal(chassis.taillightCount, 2);
  assert.ok(chassis.wheelRadius > getVehicleChassisSpec('taxi').wheelRadius);

  const hull = getVehicleHullBounds('bus');
  assert.ok(hull.hullH >= 2.8);
  assert.ok(hull.halfL >= 3.8);

  const gloss = getVehicleMirrorGloss('bus');
  assert.ok(gloss >= 0.8 && gloss <= 1.0);

  const initial = createInitialVehicles();
  const hero = initial.find((v) => v.id === 'veh-hero-bus');
  assert.ok(hero, 'Expected hero Bus La Valeria spawned near Parque Principal');
  assert.equal(hero.kind, 'bus');
  assert.equal(hero.name, 'Bus La Valeria');
});

test('Bus La Valeria integrates with ballistics, exits, door segments, and panel damage physics', () => {
  const ballistic = getVehicleCabinBallisticSpec('bus');
  assert.ok(ballistic.roofY > getVehicleCabinBallisticSpec('zapatico').roofY);
  assert.ok(ballistic.halfCabW > getVehicleCabinBallisticSpec('taxi').halfCabW);

  const initial = createInitialVehicles();
  const veh = initial.find((v) => v.kind === 'bus')!;
  const anchors = getExitVehicleAnchors(veh);
  assert.ok(Number.isFinite(anchors.standX) && Number.isFinite(anchors.seatX));
  const taxi = initial.find((v) => v.kind === 'taxi')!;
  const taxiAnchors = getExitVehicleAnchors(taxi);
  assert.ok(
    anchors.seatLocalX > taxiAnchors.seatLocalX,
    'Bus driver seat should sit further forward than taxi driver seat'
  );

  const leftSeg = getVehicleDoorWorldSegment(veh, 'left', 0.4);
  assert.ok(leftSeg.doorLen >= 1.2 && leftSeg.doorLen <= 1.4);

  const multFront = applyVehiclePanelImpact(veh, 'front', -1, 28);
  assert.ok(multFront > 0);
  assert.equal(veh.hoodDamaged, true);

  const multRear = applyVehiclePanelImpact(veh, 'rear', 1, 28);
  assert.ok(multRear > 0);
  assert.equal(veh.trunkDamaged, true);

  const multSide = applyVehiclePanelImpact(veh, 'side', -1, 28);
  assert.ok(multSide > 0);
  assert.equal(veh.leftDoorDamaged, true);

  veh.speed = 16;
  stepVehicleHoodTrunkPhysics(veh, 0.04);
  stepVehicleDoorPhysics(veh, 0.04);
  assert.ok((veh.hoodAngle ?? 0) > 0);
  assert.ok((veh.trunkAngle ?? 0) > 0);
});

test('Bus La Valeria appears on major/urban roads and skips narrow service alleys', () => {
  const seen = new Set<number>();
  for (const roadClass of [0, 1, 2, 3, 4]) {
    for (let i = 0; i < 80; i++) {
      if (pickVehicleKindForRoadClass(roadClass, i / 80) === 'bus') {
        seen.add(roadClass);
        break;
      }
    }
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
});

test('Bus La Valeria livery contains zero Metro, Vamos, or Transporte Integrado branding', () => {
  const allCopy = [VEHICLE_SPECS.bus.name, ...collectStrings(BUS_LIVERY_COPY)];
  for (const label of allCopy) {
    assert.doesNotMatch(label, /metro/i, `Unexpected Metro text on non-Metro bus: ${label}`);
    assert.doesNotMatch(label, /vamos/i, `Unexpected Vamos text on non-Metro bus: ${label}`);
    assert.doesNotMatch(
      label,
      /transporte\s+integrado/i,
      `Unexpected Transporte Integrado text on non-Metro bus: ${label}`
    );
  }
  assert.equal(BUS_LIVERY_COPY.brand, 'LA VALERIA');
  assert.equal(BUS_LIVERY_COPY.city, 'CALDAS');
});
