import assert from 'node:assert/strict';
import test from 'node:test';
import { getVehicleMirrorGloss } from '../game3d/carBodyMirror3d';
import { WOLVERINE_BADGE_COPY } from '../game3d/models3d';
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

test('Renol Wolverine has compact 3-box sedan specs, exact 6-color palette, and spawns on Calle 129 Sur', () => {
  const spec = VEHICLE_SPECS.wolverine;
  assert.equal(spec.name, 'Renol Wolverine');
  assert.deepEqual(spec.colors, EXPECTED_COLORS);
  assert.ok(spec.lengthM > VEHICLE_SPECS.zapatico.lengthM);
  assert.ok(spec.lengthM < VEHICLE_SPECS.suv.lengthM);
  assert.ok(spec.widthM > VEHICLE_SPECS.zapatico.widthM);
  assert.ok(spec.hp >= 280);

  const chassis = getVehicleChassisSpec('wolverine');
  assert.equal(chassis.wheels.length, 4);
  assert.equal(chassis.headlightCount, 2);
  assert.equal(chassis.taillightCount, 2);

  const hull = getVehicleHullBounds('wolverine');
  assert.ok(hull.hullH > getVehicleHullBounds('taxi').hullH);
  assert.ok(hull.halfL < getVehicleHullBounds('taxi').halfL);

  assert.ok(getVehicleMirrorGloss('wolverine') >= 1.0);

  const seenColors = new Set<string>();
  const player = createInitialPlayer();
  for (let i = 0; i < 6; i++) {
    const devVeh = spawnDevVehicleInFront(player, [], 'wolverine', i);
    assert.ok(EXPECTED_COLORS.includes(devVeh.color), `Unexpected color: ${devVeh.color}`);
    seenColors.add(devVeh.color);
  }
  assert.equal(seenColors.size, 6, 'Expected dev spawns to cover all 6 requested colors');

  const initial = createInitialVehicles();
  const hero = initial.find((v) => v.id === 'veh-hero-wolverine');
  assert.ok(hero, 'Expected hero Renol Wolverine spawned near Parque Principal');
  assert.equal(hero.kind, 'wolverine');
  assert.equal(hero.name, 'Renol Wolverine');
  assert.ok(EXPECTED_COLORS.includes(hero.color), `Unexpected hero color: ${hero.color}`);
});

test('Renol Wolverine integrates with ballistics, exits, door segments, and panel damage physics', () => {
  const ballistic = getVehicleCabinBallisticSpec('wolverine');
  assert.ok(ballistic.roofY > 1.5);
  assert.ok(ballistic.halfCabW > 0.7);

  const initial = createInitialVehicles();
  const veh = initial.find((v) => v.kind === 'wolverine')!;
  const anchors = getExitVehicleAnchors(veh);
  assert.ok(Number.isFinite(anchors.standX) && Number.isFinite(anchors.seatX));

  const leftSeg = getVehicleDoorWorldSegment(veh, 'left', 0.4);
  assert.ok(leftSeg.doorLen > 0.85 && leftSeg.doorLen < 1.1);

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

test('Renol Wolverine circulates across all drivable road classes', () => {
  const seen = new Set<number>();
  for (const roadClass of [0, 1, 2, 3, 4]) {
    for (let i = 0; i < 80; i++) {
      if (pickVehicleKindForRoadClass(roadClass, i / 80) === 'wolverine') {
        seen.add(roadClass);
        break;
      }
    }
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4]);
});

test('Renol Wolverine name and rear badges contain zero Renault or Logan trademarks', () => {
  const devName = ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'wolverine')?.name ?? '';
  const allCopy = [
    VEHICLE_SPECS.wolverine.name,
    devName,
    ...Object.values(WOLVERINE_BADGE_COPY),
  ];
  for (const label of allCopy) {
    assert.doesNotMatch(label, /renault/i, `Forbidden real brand found: ${label}`);
    assert.doesNotMatch(label, /logan/i, `Forbidden real model name found: ${label}`);
  }
  assert.equal(WOLVERINE_BADGE_COPY.brand, 'RENOL');
  assert.equal(WOLVERINE_BADGE_COPY.model, 'WOLVERINE');
});
