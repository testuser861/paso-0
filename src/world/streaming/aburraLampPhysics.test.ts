import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ABURRA_LAMP_PHYSICS_SPECS,
  AburraLampSpatialIndex,
  LAMP_MAX_FALL_ANGLE_RAD,
  LAMP_NPC_CHECK_RADIUS_M,
  stepVehicleAburraLampCollisions,
  type AburraKnockableLamp,
  type LampCollisionCoordFns,
} from './aburraLampPhysics';
import type { PlayerState, Vehicle } from '../../game/types';
import type { AburraLampVariant } from './geometry/common';

const coords: LampCollisionCoordFns = {
  lngToX: (lng) => lng,
  latToZ: (lat) => lat,
  xToLng: (x) => x,
  zToLat: (z) => z,
  surfaceHeightAtXZ: () => 0,
};

function makeLamp(
  tileKey: string,
  worldX: number,
  worldZ: number,
  variant: AburraLampVariant = 'cobra',
  idx = 0
): AburraKnockableLamp {
  return {
    tileKey,
    streetLampIdx: idx,
    variant,
    variantIndex: idx,
    txIndex: -1,
    poolIndex: idx,
    poolIsSidewalk: false,
    localX: worldX,
    localY: 0,
    localZ: worldZ,
    worldX,
    worldY: 0,
    worldZ,
    rotY: 0,
    headX: worldX,
    headY: 7,
    headZ: worldZ,
    state: 'intact',
    broken: false,
    fallAngleRad: 0,
    fallAngularVel: 0,
    fallDirX: 0,
    fallDirZ: 0,
    bumpCooldown: 0,
    needsMatrixSync: false,
  };
}

function makePlayer(vehicleId: string | null = 'veh-1', x = 0, z = 0): PlayerState {
  return {
    lat: z,
    lng: x,
    vehicleId,
  } as unknown as PlayerState;
}

function makeVehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return {
    id: 'veh-1',
    kind: 'sedan',
    occupiedBy: 'player',
    lat: 0,
    lng: 0,
    heading: 0, // +X
    speed: 10,
    lateralSpeed: 0,
    maxSpeed: 28,
    mass: 1200,
    lengthM: 4.4,
    widthM: 1.9,
    hp: 100,
    frontDamage: 0,
    hitFlash: 0,
    yawVel: 0,
    pitchVel: 0,
    suspVel: 0,
    impactShudder: 0,
    bodyY: 0,
    ...overrides,
  } as unknown as Vehicle;
}

test('AburraLampSpatialIndex: register, zero-alloc queryNearbyInPlace, and removeTile reset', () => {
  const index = new AburraLampSpatialIndex(32);
  const nearA = makeLamp('0,0', 4, 2, 'cobra', 0);
  const nearB = makeLamp('0,0', 10, -3, 'ornamental', 1);
  const farTile = makeLamp('5,0', 180, 0, 'utility', 0);

  index.registerTile('0,0', [nearA, nearB]);
  index.registerTile('5,0', [farTile]);
  assert.equal(index.size, 3);

  const out: AburraKnockableLamp[] = [farTile]; // pre-populated to ensure length reset
  const count = index.queryNearbyInPlace(0, 0, 12, out);
  assert.equal(count, 2);
  assert.equal(out.length, 2);
  assert.ok(out.includes(nearA));
  assert.ok(out.includes(nearB));
  assert.ok(!out.includes(farTile));

  // Query reusing same array clears stale entries
  const countEmpty = index.queryNearbyInPlace(500, 500, 10, out);
  assert.equal(countEmpty, 0);
  assert.equal(out.length, 0);

  // Mark one lamp falling & dirty, then unload tile -> resets cleanly
  nearA.state = 'falling';
  nearA.broken = true;
  nearA.fallAngleRad = 0.7;
  nearA.fallAngularVel = 3.2;
  nearA.bumpCooldown = 0.2;
  index.markFalling(nearA);
  assert.equal(index.fallingCount, 1);
  assert.equal(index.dirtyLamps.size, 1);

  index.removeTile('0,0');
  assert.equal(index.size, 1);
  assert.equal(index.fallingCount, 0);
  assert.equal(index.dirtyLamps.size, 0);
  assert.equal(nearA.state, 'intact');
  assert.equal(nearA.broken, false);
  assert.equal(nearA.fallAngleRad, 0);
  assert.equal(nearA.fallAngularVel, 0);
  assert.equal(nearA.bumpCooldown, 0);
  assert.equal(nearA.needsMatrixSync, false);

  // Other tile stays intact in the index
  const remaining = index.queryNearbyInPlace(180, 0, 5, out);
  assert.equal(remaining, 1);
  assert.equal(out[0], farTile);
});

test('stepVehicleAburraLampCollisions: variant thresholds separate knock-down from elastic bump', () => {
  const speed = 5.5; // above ornamental (3.2) & cobra (4.5), below avenue (7.2) & utility (9.8)

  for (const variant of ['ornamental', 'cobra'] as const) {
    const index = new AburraLampSpatialIndex();
    const lamp = makeLamp('0,0', 2.2, 0, variant, 0);
    index.registerTile('0,0', [lamp]);
    const veh = makeVehicle({ speed });
    let knocked = 0;
    let bumped = 0;

    const anyKnocked = stepVehicleAburraLampCollisions(
      [veh],
      index,
      makePlayer('veh-1'),
      coords,
      0.016,
      {
        onLampKnocked: () => {
          knocked++;
        },
        onLampBump: () => {
          bumped++;
        },
      }
    );

    assert.equal(anyKnocked, true, `${variant} should knock down at ${speed} m/s`);
    assert.equal(knocked, 1);
    assert.equal(bumped, 0);
    assert.equal(lamp.state, 'falling');
    assert.equal(lamp.broken, true);
    assert.equal(index.fallingCount, 1);
  }

  for (const variant of ['avenue', 'utility'] as const) {
    const index = new AburraLampSpatialIndex();
    const lamp = makeLamp('0,0', 2.2, 0, variant, 0);
    index.registerTile('0,0', [lamp]);
    const veh = makeVehicle({ speed });
    let knocked = 0;
    let bumped = 0;

    const anyKnocked = stepVehicleAburraLampCollisions(
      [veh],
      index,
      makePlayer('veh-1'),
      coords,
      0.016,
      {
        onLampKnocked: () => {
          knocked++;
        },
        onLampBump: () => {
          bumped++;
        },
      }
    );

    assert.equal(anyKnocked, false, `${variant} should resist ${speed} m/s`);
    assert.equal(knocked, 0);
    assert.equal(bumped, 1);
    assert.equal(lamp.state, 'intact');
    assert.equal(lamp.broken, false);
    assert.ok(veh.lng < 0, `${variant} should push vehicle back`);
  }
});

test('stepVehicleAburraLampCollisions: recoil and damage scale with pole mass/variant', () => {
  const results = new Map<AburraLampVariant, { speed: number; frontDamage: number; hp: number }>();

  for (const variant of ['ornamental', 'cobra', 'avenue', 'utility'] as const) {
    const index = new AburraLampSpatialIndex();
    const lamp = makeLamp('0,0', 2.2, 0, variant, 0);
    index.registerTile('0,0', [lamp]);
    const veh = makeVehicle({ speed: 18 });

    const anyKnocked = stepVehicleAburraLampCollisions(
      [veh],
      index,
      makePlayer('veh-1'),
      coords,
      0.016
    );
    assert.equal(anyKnocked, true);
    results.set(variant, { speed: veh.speed, frontDamage: veh.frontDamage, hp: veh.hp });
  }

  assert.ok(results.get('ornamental')!.speed > results.get('cobra')!.speed);
  assert.ok(results.get('cobra')!.speed > results.get('avenue')!.speed);
  assert.ok(results.get('avenue')!.speed > results.get('utility')!.speed);
  assert.ok(results.get('utility')!.frontDamage > results.get('cobra')!.frontDamage);
  assert.ok(results.get('utility')!.hp < results.get('ornamental')!.hp);
});

test('stepVehicleAburraLampCollisions: motorcycles can knock ornamental/cobra but not utility', () => {
  const motoSpeed = 24;
  const motoMax = 26;

  const ornamentIdx = new AburraLampSpatialIndex();
  const ornamentLamp = makeLamp('0,0', 1.1, 0, 'ornamental');
  ornamentIdx.registerTile('0,0', [ornamentLamp]);
  const motoA = makeVehicle({ kind: 'moto', lengthM: 2.1, widthM: 0.8, mass: 220, maxSpeed: motoMax, speed: motoSpeed });
  assert.equal(stepVehicleAburraLampCollisions([motoA], ornamentIdx, makePlayer('veh-1'), coords, 0.016), true);
  assert.equal(ornamentLamp.broken, true);

  const utilIdx = new AburraLampSpatialIndex();
  const utilLamp = makeLamp('0,0', 1.1, 0, 'utility');
  utilIdx.registerTile('0,0', [utilLamp]);
  const motoB = makeVehicle({ kind: 'moto', lengthM: 2.1, widthM: 0.8, mass: 220, maxSpeed: motoMax, speed: motoSpeed });
  assert.ok(ABURRA_LAMP_PHYSICS_SPECS.utility.motoKnockSpeedRatio > 1);
  assert.equal(stepVehicleAburraLampCollisions([motoB], utilIdx, makePlayer('veh-1'), coords, 0.016), false);
  assert.equal(utilLamp.state, 'intact');
});

test('stepVehicleAburraLampCollisions: ignores distant non-pursuit NPCs but checks pursuing police', () => {
  const index = new AburraLampSpatialIndex();
  const farX = LAMP_NPC_CHECK_RADIUS_M + 40;
  const lampNpc = makeLamp('5,0', farX + 2.2, 0, 'cobra', 0);
  const lampCop = makeLamp('5,0', farX + 2.2, 20, 'cobra', 1);
  index.registerTile('5,0', [lampNpc, lampCop]);

  const npcVeh = makeVehicle({ id: 'npc-1', kind: 'taxi', occupiedBy: 'npc', lng: farX, lat: 0, speed: 12 });
  const copVeh = makeVehicle({ id: 'cop-1', kind: 'police', occupiedBy: 'npc', lng: farX, lat: 20, speed: 12 });
  const player = makePlayer(null, 0, 0);

  const anyKnocked = stepVehicleAburraLampCollisions([npcVeh, copVeh], index, player, coords, 0.016);
  assert.equal(anyKnocked, true);
  assert.equal(lampNpc.state, 'intact');
  assert.equal(lampCop.state, 'falling');
});

test('AburraLampSpatialIndex.stepFalling: advances fall angle with bounce and settles to fallen', () => {
  const index = new AburraLampSpatialIndex();
  const lamp = makeLamp('0,0', 0, 0, 'cobra', 0);
  index.registerTile('0,0', [lamp]);
  lamp.state = 'falling';
  lamp.broken = true;
  lamp.fallAngleRad = 0.08;
  lamp.fallAngularVel = 3.5;
  lamp.fallDirX = 1;
  lamp.fallDirZ = 0;
  index.markFalling(lamp);

  let maxAngleSeen = 0;
  let sawBounce = false;
  for (let step = 0; step < 120 && index.fallingCount > 0; step++) {
    index.stepFalling(0.03);
    if (lamp.fallAngleRad > maxAngleSeen) maxAngleSeen = lamp.fallAngleRad;
    if (lamp.fallAngularVel < 0) sawBounce = true;
  }

  assert.equal(index.fallingCount, 0);
  assert.equal(lamp.state, 'fallen');
  assert.equal(lamp.fallAngleRad, LAMP_MAX_FALL_ANGLE_RAD);
  assert.equal(maxAngleSeen, LAMP_MAX_FALL_ANGLE_RAD);
  assert.equal(sawBounce, true);
  assert.ok(index.dirtyLamps.has(lamp));
});
