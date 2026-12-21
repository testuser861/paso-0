import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_DEV_VEHICLE_OPTIONS,
  spawnDevVehicleInFront,
} from './devTools';
import { pickVehicleKindForRoadClass } from './geo';
import {
  POLICE_MOTO_PURSUIT_CHANCE,
  POLICE_SINGLE_OFFICER_CHANCE,
  getPoliceSeatAndDoorAnchors,
  rollPoliceCrewCount,
  rollPolicePursuitVehicleKind,
} from './policeCrew';
import { stepPoliceDisembark } from './physics';
import { isMotoKind, isPoliceCarKind, isPoliceKind, type Pedestrian, type Vehicle } from './types';
import { getVehicleChassisSpec, getVehicleHullBounds } from './vehicleSuspension';
import { VEHICLE_SPECS, createInitialPlayer } from './worldInit';

test('police_moto is recognized as both a motorcycle and police vehicle', () => {
  assert.equal(isMotoKind('police_moto'), true);
  assert.equal(isMotoKind('moto'), true);
  assert.equal(isMotoKind('police'), false);
  assert.equal(isPoliceKind('police_moto'), true);
  assert.equal(isPoliceKind('police'), true);
  assert.equal(isPoliceKind('moto'), false);
  assert.equal(isPoliceCarKind('police_moto'), false);
  assert.equal(isPoliceCarKind('police'), true);
});

test('police_moto specs match Colombian Policía Nacional neon lime-green dual-sport profile', () => {
  const spec = VEHICLE_SPECS.police_moto;
  assert.ok(spec);
  assert.equal(spec.name, 'Moto Policía Caldas');
  assert.equal(spec.colors[0], '#9ae600');
  assert.equal(spec.accentColor, '#0d2042');
  const chassis = getVehicleChassisSpec('police_moto');
  assert.equal(chassis.wheels.length, 2);
  const hull = getVehicleHullBounds('police_moto');
  assert.ok(hull.hullH > getVehicleHullBounds('moto').hullH);
});

test('developer menu includes police_moto and spawns it with 2 grounded wheels', () => {
  const opt = ALL_DEV_VEHICLE_OPTIONS.find((v) => v.kind === 'police_moto');
  assert.ok(opt, 'ALL_DEV_VEHICLE_OPTIONS should contain police_moto');
  assert.equal(opt.name, 'Moto Policía Caldas');

  const player = createInitialPlayer();
  const vehicles: Vehicle[] = [];
  const spawned = spawnDevVehicleInFront(player, vehicles, 'police_moto', 42, { autoBoard: false });
  assert.equal(spawned.kind, 'police_moto');
  assert.equal(spawned.groundedWheelCount, 2);
  assert.equal(spawned.color, '#9ae600');
  assert.equal(spawned.driverHp, 110);
  assert.equal(spawned.policeCrewCount, 2);
  assert.equal(vehicles.length, 1);
});

test('police motorcycles carry 2 officers most of the time with low solo probability', () => {
  assert.equal(rollPoliceCrewCount(() => 0.05), 1);
  assert.equal(rollPoliceCrewCount(() => POLICE_SINGLE_OFFICER_CHANCE - 0.01), 1);
  assert.equal(rollPoliceCrewCount(() => POLICE_SINGLE_OFFICER_CHANCE + 0.01), 2);
  assert.equal(rollPoliceCrewCount(() => 0.95), 2);
});

test('pursuit reinforcement spawning favors police motorcycles over police cars', () => {
  assert.ok(POLICE_MOTO_PURSUIT_CHANCE > 0.5);
  let motoCount = 0;
  let carCount = 0;
  const total = 1000;
  for (let i = 0; i < total; i++) {
    const k = rollPolicePursuitVehicleKind(() => i / total);
    if (k === 'police_moto') motoCount++;
    else carCount++;
  }
  assert.ok(motoCount > carCount, `Expected more police motos (${motoCount}) than cars (${carCount})`);
});

test('urban road traffic spawns police motorcycles more often than police cars', () => {
  for (let roadClass = 0; roadClass <= 4; roadClass++) {
    let motoCount = 0;
    let carCount = 0;
    const samples = 200;
    for (let i = 0; i < samples; i++) {
      const k = pickVehicleKindForRoadClass(roadClass, i / samples);
      if (k === 'police_moto') motoCount++;
      if (k === 'police') carCount++;
    }
    assert.ok(motoCount >= samples * 0.1, `Expected >=10% police motos on roadClass ${roadClass} (got ${motoCount}/${samples})`);
    assert.ok(carCount > 0, `Expected police cars to still appear on roadClass ${roadClass}`);
    assert.ok(motoCount > carCount * 1.8, `Expected police motos (${motoCount}) clearly above police cars (${carCount}) on roadClass ${roadClass}`);
  }
});

test('police_moto disembark spawns 2 helmeted officers without swinging car doors', () => {
  const player = createInitialPlayer();
  player.wantedLevel = 2;
  player.wantedState = 'active';
  player.wantedDispatchLeft = 0;

  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 1, { autoBoard: false });
  moto.occupiedBy = 'npc';
  moto.speed = 0;
  moto.sirenOn = true;
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;

  const driverAnchor = getPoliceSeatAndDoorAnchors(moto, 'left');
  const passengerAnchor = getPoliceSeatAndDoorAnchors(moto, 'right');
  assert.equal(driverAnchor.doorOpenAngle, 0);
  assert.equal(passengerAnchor.doorOpenAngle, 0);
  assert.ok(
    Math.hypot(driverAnchor.seatX - passengerAnchor.seatX, driverAnchor.seatZ - passengerAnchor.seatZ) > 0.35,
    'Tandem seats should be distinct front/rear positions'
  );

  const peds: Pedestrian[] = [];
  let seq = 1;
  const disembarked = stepPoliceDisembark([moto], peds, player, () => seq++, () => 0.8);
  assert.equal(disembarked.length, 2);
  assert.equal(disembarked[0].wearsPoliceHelmet, true);
  assert.equal(disembarked[1].wearsPoliceHelmet, true);
  assert.equal(moto.doorOpenAngle, 0);
  assert.equal(moto.rightDoorOpenAngle ?? 0, 0);
});

test('police_moto crash ejects both helmeted officers into ragdoll and clears seated flags', async () => {
  const { triggerMotoCrashEjection } = await import('./vehicleImpactPhysics');
  const { CALDAS_URBAN_BOUNDS, metersXZToLatLng } = await import('./geo');
  const player = createInitialPlayer();
  const ll = metersXZToLatLng(0, -36);

  // 2-officer police motorcycle
  const duoMoto = spawnDevVehicleInFront(player, [], 'police_moto', 10, { autoBoard: false });
  duoMoto.lat = ll.lat;
  duoMoto.lng = ll.lng;
  duoMoto.heading = 0;
  duoMoto.speed = 6;
  duoMoto.lateralSpeed = 0;
  duoMoto.occupiedBy = 'npc';
  duoMoto.policeCrewCount = 2;
  duoMoto.policeDriverPresent = true;
  duoMoto.policePassengerPresent = true;
  duoMoto.aiPoliceDisembarked = false;

  const peds: Pedestrian[] = [];
  const ejected = triggerMotoCrashEjection(duoMoto, 0, 1, 14, player, peds, {
    preVx: 6,
    preVz: 0,
    otherPreVx: 0,
    otherPreVz: 18,
    otherMass: 1400,
    otherKind: 'wolverine',
  });

  assert.equal(ejected, true);
  assert.equal(duoMoto.fallen, true);
  assert.equal(duoMoto.occupiedBy, 'none');
  assert.equal(duoMoto.policeDriverPresent, false);
  assert.equal(duoMoto.policePassengerPresent, false);
  assert.equal(duoMoto.aiPoliceDisembarked, true);
  assert.equal(peds.length, 2, 'Both police officers on a tandem police_moto must be ejected');

  const sides = peds.map((p) => p.sourceSeatSide).sort();
  assert.deepEqual(sides, ['left', 'right']);
  for (const cop of peds) {
    assert.equal(cop.role, 'police');
    assert.equal(cop.wearsPoliceHelmet, true);
    assert.equal(cop.shirtColor, '#15803d');
    assert.equal(cop.state, 'ko');
    assert.equal(cop.ragdoll?.phase, 'ragdoll');
    assert.ok((cop.verticalVel ?? 0) > 2.0, 'Ejected officer must launch ballistically');
    assert.equal(cop.equippedWeapon, 'pistol');
  }
  assert.ok(
    Math.hypot(peds[0].lat - peds[1].lat, peds[0].lng - peds[1].lng) > 0,
    'Driver and passenger must eject from distinct positions'
  );

  // stepPoliceDisembark must NOT spawn duplicate officers after crash ejection
  let seq = 100;
  const extra = stepPoliceDisembark([duoMoto], peds, player, () => seq++, () => 0.8);
  assert.equal(extra.length, 0);

  // 1-officer solo police motorcycle
  const soloMoto = spawnDevVehicleInFront(player, [], 'police_moto', 11, { autoBoard: false });
  soloMoto.lat = ll.lat;
  soloMoto.lng = ll.lng;
  soloMoto.heading = 0;
  soloMoto.speed = 4;
  soloMoto.lateralSpeed = 0;
  soloMoto.occupiedBy = 'npc';
  soloMoto.policeCrewCount = 1;
  soloMoto.policeDriverPresent = true;
  soloMoto.policePassengerPresent = false;
  soloMoto.aiPoliceDisembarked = false;

  const soloPeds: Pedestrian[] = [];
  const soloEjected = triggerMotoCrashEjection(soloMoto, 1, 0, 12, player, soloPeds, {
    preVx: 4,
    preVz: 0,
    otherMass: 1400,
    otherKind: 'wolverine',
  });
  assert.equal(soloEjected, true);
  assert.equal(soloPeds.length, 1);
  assert.equal(soloPeds[0].role, 'police');
  assert.equal(soloPeds[0].wearsPoliceHelmet, true);
  assert.equal(soloPeds[0].ragdoll?.phase, 'ragdoll');
  assert.ok(soloPeds[0].lat >= CALDAS_URBAN_BOUNDS.south && soloPeds[0].lat <= CALDAS_URBAN_BOUNDS.north);
});

test('sedan colliding with police_moto triggers ragdoll ejection end-to-end via resolveCollisions', async () => {
  const { resolveCollisions } = await import('./physics');
  const { CALDAS_URBAN_BOUNDS, metersXZToLatLng } = await import('./geo');
  const player = createInitialPlayer();
  const sedan = spawnDevVehicleInFront(player, [], 'wolverine', 20, { autoBoard: true });
  const policeMoto = spawnDevVehicleInFront(player, [], 'police_moto', 21, { autoBoard: false });

  const carLL = metersXZToLatLng(0, -36);
  const motoLL = metersXZToLatLng(2.6, -36);
  sedan.lat = carLL.lat;
  sedan.lng = carLL.lng;
  sedan.heading = 0;
  sedan.speed = 20;
  sedan.lateralSpeed = 0;
  sedan.occupiedBy = 'player';
  player.vehicleId = sedan.id;
  player.lat = sedan.lat;
  player.lng = sedan.lng;

  policeMoto.lat = motoLL.lat;
  policeMoto.lng = motoLL.lng;
  policeMoto.heading = 0;
  policeMoto.speed = 0;
  policeMoto.lateralSpeed = 0;
  policeMoto.occupiedBy = 'npc';
  policeMoto.policeCrewCount = 2;
  policeMoto.policeDriverPresent = true;
  policeMoto.policePassengerPresent = true;
  policeMoto.aiPoliceDisembarked = false;

  const peds: Pedestrian[] = [];
  let ejectCallbacks = 0;
  resolveCollisions([sedan, policeMoto], player, peds, 1 / 60, {
    onMotoEject: () => {
      ejectCallbacks++;
    },
  });

  assert.equal(ejectCallbacks, 1);
  assert.equal(policeMoto.fallen, true);
  assert.equal(policeMoto.occupiedBy, 'none');
  assert.equal(policeMoto.policeDriverPresent, false);
  assert.equal(policeMoto.policePassengerPresent, false);
  assert.equal(peds.length, 2);
  assert.equal(peds[0].role, 'police');
  assert.equal(peds[0].ragdoll?.phase, 'ragdoll');
  assert.equal(peds[1].role, 'police');
  assert.equal(peds[1].ragdoll?.phase, 'ragdoll');
});

test('walking police with helmets are much rarer than normal police and reset on recycle', async () => {
  const { WALKING_POLICE_HELMET_CHANCE } = await import('./populationStreaming');
  const { createInitialPedestrians } = await import('./worldInit');

  assert.equal(WALKING_POLICE_HELMET_CHANCE, 0.01);

  const initialCops = createInitialPedestrians().filter((p) => p.role === 'police');
  assert.ok(initialCops.length > 0);
  const helmetCops = initialCops.filter((p) => p.wearsPoliceHelmet).length;
  const normalCops = initialCops.length - helmetCops;
  assert.ok(normalCops > 0, 'Expected street police to wear regular caps');
  assert.ok(
    helmetCops <= Math.floor(initialCops.length * 0.01),
    `Expected at most 1% helmeted walking cops (${helmetCops}/${initialCops.length})`
  );

  // Verify recycling a helmeted police officer resets sourceSeatSide and re-rolls wearsPoliceHelmet
  const { syncWorldPopulationBubble } = await import('./populationStreaming');
  const { CALDAS_URBAN_BOUNDS, metersXZToLatLng } = await import('./geo');
  const player = createInitialPlayer();
  const farLL = metersXZToLatLng(250, 250);
  const farCop: Pedestrian = {
    id: 'ped-moto-fall-recycle',
    lat: Math.min(CALDAS_URBAN_BOUNDS.north, farLL.lat),
    lng: Math.min(CALDAS_URBAN_BOUNDS.east, farLL.lng),
    heading: 0,
    speed: 1.85,
    walkSpeed: 1.85,
    shirtColor: '#15803d',
    hairColor: '#111827',
    role: 'police',
    wearsPoliceHelmet: true,
    sourceVehicleId: 'veh-pm-1',
    sourceSeatSide: 'left',
    state: 'walk',
    koTimer: 0,
    walkPhase: 0,
    hitFlash: 0,
    targetNodeId: 'n1',
    prevNodeId: 'n0',
    sidewalkSide: 1,
    hp: 130,
    maxHp: 130,
    dialogueText: null,
    dialogueKind: 'calm',
    dialogueTimer: 0,
  };
  const peds = [farCop];
  syncWorldPopulationBubble(
    player,
    [],
    peds,
    {
      targetNpcVehicles: 0,
      targetPeds: 1,
      vehicleDespawnDistM: 120,
      vehicleSpawnMinM: 40,
      vehicleSpawnMaxM: 90,
      pedDespawnDistM: 80,
      pedSpawnMinM: 25,
      pedSpawnMaxM: 60,
    },
    { vehicle: 1, ped: 1 },
    () => 0.99
  );
  if (peds[0].id === 'ped-moto-fall-recycle' && peds[0].sourceVehicleId === undefined) {
    assert.equal(peds[0].wearsPoliceHelmet, false, 'Recycled moto cop must re-roll wearsPoliceHelmet instead of keeping true');
    assert.equal(peds[0].sourceSeatSide, undefined);
  }
});

test('hijacking a 2-officer police_moto clears both seated silhouettes, ejects 1 driver, and dismounts passenger without freezing player bike', async () => {
  const { startHijackSequence, stepHijackSequence } = await import('./hijack');
  const { stepPoliceDoorAnimation } = await import('./policeCrew');
  const { metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const ll = metersXZToLatLng(0, -36);
  player.lat = ll.lat;
  player.lng = ll.lng;

  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 50, { autoBoard: false });
  moto.lat = ll.lat;
  moto.lng = ll.lng;
  moto.heading = 0;
  moto.speed = 0;
  moto.occupiedBy = 'npc';
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;
  moto.aiPoliceDisembarked = false;

  const seq = startHijackSequence(player, moto, () => 0.5, { skipApproach: true, boardingSide: 1 });
  assert.ok(seq);
  assert.equal(seq.hadDriver, true);

  const peds: Pedestrian[] = [];

  // First pull tick: both seated silhouettes must clear immediately, and passenger starts dismounting
  const r1 = stepHijackSequence(seq, player, moto, peds, 0.05);
  assert.equal(r1.done, false);
  assert.equal(seq.phase, 'pull_driver');
  assert.equal(moto.occupiedBy, 'none');
  assert.equal(moto.policeDriverPresent, false, 'Seated driver silhouette must clear immediately on hijack');
  assert.equal(moto.policePassengerPresent, false, 'Seated passenger silhouette must clear immediately on hijack');
  assert.equal(moto.aiPoliceDisembarked, true);
  assert.equal(peds.length, 1, 'Rear passenger must dismount right as driver is yanked off');

  const passenger = peds[0];
  assert.equal(passenger.role, 'police');
  assert.equal(passenger.wearsPoliceHelmet, true);
  assert.equal(passenger.sourceSeatSide, 'right');
  assert.equal(passenger.sourceVehicleId, moto.id);
  assert.equal(passenger.policeDoorPhase, 'exiting_step');
  assert.ok(seq.ejectedDriver?.active, 'Single real driver pull animation must run without duplicate seated driver');
  assert.equal(seq.ejectedDriver?.wearsPoliceHelmet, true, 'Police motorcycle driver must keep helmet during pull_driver animation');

  // Step through the rest of the hijack until player mounts the bike
  let guard = 0;
  let done = false;
  while (!done && guard++ < 60) {
    done = stepHijackSequence(seq, player, moto, peds, 0.05).done;
  }
  assert.equal(done, true);
  assert.equal(moto.occupiedBy, 'player');
  assert.equal(player.vehicleId, moto.id);
  assert.equal(peds.length, 2, 'Exactly 2 real police officers total (1 ejected driver + 1 dismounted passenger)');

  const driver = peds.find((p) => p.sourceSeatSide === 'left');
  assert.ok(driver, 'Ejected driver must be present as real left-seat police officer');
  assert.equal(driver.role, 'police');
  assert.equal(driver.wearsPoliceHelmet, true);
  assert.equal(driver.equippedWeapon, 'pistol');

  // stepPoliceDisembark must NOT spawn duplicate officers
  let nextId = 900;
  const dupes = stepPoliceDisembark([moto], peds, player, () => nextId++, () => 0.8);
  assert.equal(dupes.length, 0);

  // Passenger finishing exiting_step while player drives must NEVER freeze player's bike speed
  moto.speed = 14;
  moto.handbraking = false;
  stepPoliceDoorAnimation(passenger, moto, player, [moto], 0.1, (x, z) => ({ x, z, hit: false }));
  assert.equal(moto.speed, 14, 'Dismounting passenger must not freeze the hijacked bike');
  assert.equal(moto.handbraking, false);
  assert.equal(passenger.policeDoorPhase, 'cover');
});

test('stealing a driverless police_moto that still has a seated passenger dismounts the passenger cleanly', async () => {
  const { startHijackSequence, stepHijackSequence } = await import('./hijack');
  const { metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const ll = metersXZToLatLng(0, -36);
  player.lat = ll.lat;
  player.lng = ll.lng;

  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 51, { autoBoard: false });
  moto.lat = ll.lat;
  moto.lng = ll.lng;
  moto.heading = 0;
  moto.occupiedBy = 'none';
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = false;
  moto.policePassengerPresent = true;
  moto.aiPoliceDisembarked = false;

  const seq = startHijackSequence(player, moto, () => 0.5, { skipApproach: true, boardingSide: -1 });
  assert.ok(seq);
  const peds: Pedestrian[] = [];
  let done = false;
  let guard = 0;
  while (!done && guard++ < 40) {
    done = stepHijackSequence(seq, player, moto, peds, 0.05).done;
  }
  assert.equal(done, true);
  assert.equal(moto.occupiedBy, 'player');
  assert.equal(moto.policePassengerPresent, false);
  assert.equal(moto.aiPoliceDisembarked, true);
  assert.equal(peds.length, 1);
  assert.equal(peds[0].role, 'police');
  assert.equal(peds[0].sourceSeatSide, 'right');
  assert.equal(peds[0].wearsPoliceHelmet, true);
});

test('driverless police_moto with seated passenger keeps passenger until bike tips over into ragdoll', async () => {
  const { triggerDriverlessCoasting, stepPassiveVehiclePhysics, triggerMotoCrashEjection } = await import('./vehicleImpactPhysics');
  const { CALDAS_URBAN_BOUNDS, metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const ll = metersXZToLatLng(0, -36);
  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 60, { autoBoard: false });
  moto.lat = ll.lat;
  moto.lng = ll.lng;
  moto.heading = 0;
  moto.speed = 6;
  moto.lateralSpeed = 0;
  moto.occupiedBy = 'npc';
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;
  moto.aiPoliceDisembarked = false;

  // Simulate driver being shot off (weapons.ts sets occupiedBy = 'none' before triggerDriverlessCoasting)
  moto.occupiedBy = 'none';
  triggerDriverlessCoasting(moto, 1);
  moto.policeDriverPresent = false;
  assert.equal(moto.occupiedBy, 'none');
  assert.equal(moto.policePassengerPresent, true, 'Passenger stays seated while bike coasts upright');

  const peds: Pedestrian[] = [];
  const noWall = (x: number, z: number) => ({ x, z, hit: false, normalX: 0, normalZ: 0 });
  for (let i = 0; i < 120 && !moto.fallen; i++) {
    stepPassiveVehiclePhysics(moto, 1.0, 1 / 60, CALDAS_URBAN_BOUNDS, noWall, undefined, {
      player,
      peds,
      rng: () => 0.5,
    });
    if (!moto.fallen) {
      assert.equal(moto.policePassengerPresent, true, 'Passenger must stay seated until bike falls');
      assert.equal(peds.length, 0);
    }
  }
  assert.equal(moto.fallen, true, 'Driverless police_moto must tip over');
  assert.equal(moto.policePassengerPresent, false, 'Passenger flag clears once bike falls');
  assert.equal(moto.aiPoliceDisembarked, true);
  assert.equal(peds.length, 1, 'Exactly 1 passenger officer becomes a ragdoll on tip-over');
  assert.equal(peds[0].role, 'police');
  assert.equal(peds[0].sourceSeatSide, 'right');
  assert.equal(peds[0].wearsPoliceHelmet, true);
  assert.equal(peds[0].ragdoll?.phase, 'ragdoll');

  // Verify crash ejection on a driverless bike with stranded passenger ejects ONLY the passenger
  const crashMoto = spawnDevVehicleInFront(player, [], 'police_moto', 61, { autoBoard: false });
  crashMoto.lat = ll.lat;
  crashMoto.lng = ll.lng;
  crashMoto.heading = 0;
  crashMoto.speed = 8;
  crashMoto.occupiedBy = 'none';
  crashMoto.policeCrewCount = 2;
  crashMoto.policeDriverPresent = false;
  crashMoto.policePassengerPresent = true;
  crashMoto.aiPoliceDisembarked = false;

  const crashPeds: Pedestrian[] = [];
  const ejected = triggerMotoCrashEjection(crashMoto, 0, 1, 14, player, crashPeds, {
    preVx: 8,
    preVz: 0,
    otherMass: 1400,
    otherKind: 'wolverine',
  });
  assert.equal(ejected, true);
  assert.equal(crashMoto.fallen, true);
  assert.equal(crashMoto.policePassengerPresent, false);
  assert.equal(crashPeds.length, 1, 'Must eject ONLY the remaining passenger, never a phantom driver');
  assert.equal(crashPeds[0].sourceSeatSide, 'right');
  assert.equal(crashPeds[0].role, 'police');
  assert.equal(crashPeds[0].wearsPoliceHelmet, true);
  assert.equal(crashPeds[0].ragdoll?.phase, 'ragdoll');
});

test('shooting driver of a 2-officer police_moto ejects a helmeted police driver and leaves passenger seated', async () => {
  const { applyWeaponShotImpact } = await import('./weapons');
  const { stepPassiveVehiclePhysics } = await import('./vehicleImpactPhysics');
  const { CALDAS_URBAN_BOUNDS, metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 70, { autoBoard: false });
  const pLL = metersXZToLatLng(0, -36);
  const mLL = metersXZToLatLng(6.5, -36);
  player.lat = pLL.lat;
  player.lng = pLL.lng;
  player.heading = 0;

  moto.lat = mLL.lat;
  moto.lng = mLL.lng;
  moto.heading = Math.PI * 0.5;
  moto.speed = 6;
  moto.lateralSpeed = 0;
  moto.occupiedBy = 'npc';
  moto.driverHp = 10;
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;
  moto.aiPoliceDisembarked = false;

  const peds: Pedestrian[] = [];
  const res = applyWeaponShotImpact(
    {
      kind: 'occupant',
      distance: 6.5,
      x: 6.5,
      y: 1.25,
      z: -36,
      nx: -1,
      ny: 0,
      nz: 0,
      targetId: moto.id,
      isHeadshot: true,
    },
    0,
    -36,
    player,
    [moto],
    peds,
    () => 0.5
  );

  assert.equal(res.pedKilled, true);
  assert.equal(moto.occupiedBy, 'none');
  assert.equal(moto.policeDriverPresent, false, 'Driver silhouette must clear when shot off');
  assert.equal(moto.policePassengerPresent, true, 'Rear passenger must stay seated after driver is shot');

  const koDriver = peds.find((p) => p.id === `ped-rider-ko-${moto.id}`);
  assert.ok(koDriver, 'Shot driver must spawn as ragdoll ped');
  assert.equal(koDriver.role, 'police', 'Shot police_moto driver must be police, not citizen');
  assert.equal(koDriver.wearsPoliceHelmet, true);
  assert.equal(koDriver.shirtColor, '#15803d');
  assert.equal(koDriver.sourceSeatSide, 'left');
  assert.equal(koDriver.ragdoll?.phase, 'ragdoll');

  // Now let the coasting driverless bike tip over — the seated passenger must turn into a ragdoll with the fall
  const noWall = (x: number, z: number) => ({ x, z, hit: false, normalX: 0, normalZ: 0 });
  for (let i = 0; i < 180 && !moto.fallen; i++) {
    stepPassiveVehiclePhysics(moto, 1.0, 1 / 60, CALDAS_URBAN_BOUNDS, noWall, undefined, {
      player,
      peds,
      rng: () => 0.5,
    });
  }
  assert.equal(moto.fallen, true);
  assert.equal(moto.policePassengerPresent, false);
  const fallenPassenger = peds.find((p) => p.sourceVehicleId === moto.id && p.sourceSeatSide === 'right');
  assert.ok(fallenPassenger, 'Passenger must eject as ragdoll when driverless bike falls');
  assert.equal(fallenPassenger.role, 'police');
  assert.equal(fallenPassenger.wearsPoliceHelmet, true);
  assert.equal(fallenPassenger.ragdoll?.phase, 'ragdoll');
});

test('shooting rear officer on a 2-officer police_moto kills passenger, brakes bike to a stop, and disembarks only driver', async () => {
  const { castWeaponRay, applyWeaponShotImpact } = await import('./weapons');
  const { stepTrafficAI, stepPoliceDisembark } = await import('./physics');
  const { groundHeightAtXZ, metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 80, { autoBoard: false });
  const pLL = metersXZToLatLng(-6, -36);
  const mLL = metersXZToLatLng(0, -36);
  player.lat = pLL.lat;
  player.lng = pLL.lng;
  player.heading = 0;

  // Moto heading +X (0 rad), moving forward at 14 m/s
  moto.lat = mLL.lat;
  moto.lng = mLL.lng;
  moto.heading = 0;
  moto.speed = 14;
  moto.lateralSpeed = 0;
  moto.occupiedBy = 'npc';
  moto.driverHp = 110;
  moto.passengerHp = 110;
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;
  moto.policePassengerDownBrake = false;
  moto.aiPoliceDisembarked = false;

  const mgy = groundHeightAtXZ(0, -36) + 0.14;
  const peds: Pedestrian[] = [];

  // Ray from directly behind (-X -> +X) at passenger head height must hit the rear passenger first
  const rearHit = castWeaponRay(-6, mgy + 1.50, -36, 1, 0, 0, 20, [moto], peds, null);
  assert.equal(rearHit.kind, 'occupant');
  assert.equal(rearHit.occupantSeat, 'passenger');
  assert.equal(rearHit.isHeadshot, true);
  assert.equal(rearHit.throughGlass, false);

  const res = applyWeaponShotImpact(rearHit, -6, -36, player, [moto], peds, () => 0.5);
  assert.equal(res.pedKilled, true);
  assert.equal(moto.occupiedBy, 'npc', 'Driver remains on the bike while braking');
  assert.equal(moto.policeDriverPresent, true);
  assert.equal(moto.policePassengerPresent, false);
  assert.equal(moto.passengerHp, 0);
  assert.equal(moto.policePassengerDownBrake, true);

  const koPass = peds.find((p) => p.id === `ped-passenger-ko-${moto.id}`);
  assert.ok(koPass, 'Killed rear officer must spawn as ragdoll');
  assert.equal(koPass.role, 'police');
  assert.equal(koPass.wearsPoliceHelmet, true);
  assert.equal(koPass.sourceSeatSide, 'right');
  assert.equal(koPass.ragdoll?.phase, 'ragdoll');

  // While still moving fast, driver should NOT disembark yet
  let seq = 1;
  assert.equal(stepPoliceDisembark([moto], peds, player, () => seq++, () => 0.5).length, 0);

  // Advance traffic AI so the driver brakes to a stop, then disembarks alone
  let disembarked: Pedestrian[] = [];
  for (let i = 0; i < 120 && disembarked.length === 0; i++) {
    stepTrafficAI([moto], player, 1.0, 1 / 60, i / 60, undefined, null, peds);
    disembarked = stepPoliceDisembark([moto], peds, player, () => seq++, () => 0.5);
  }

  assert.equal(moto.aiPoliceDisembarked, true);
  assert.equal(moto.policePassengerDownBrake, false);
  assert.equal(moto.speed, 0);
  assert.equal(disembarked.length, 1, 'Only the living driver should disembark');
  assert.equal(disembarked[0].sourceSeatSide, 'left');
  assert.equal(disembarked[0].wearsPoliceHelmet, true);
  assert.equal(disembarked[0].equippedWeapon, 'pistol');
});

test('non-lethal shot to rear police_moto officer triggers braking and disembarks both officers preserving wounded HP', async () => {
  const { castWeaponRay, applyWeaponShotImpact } = await import('./weapons');
  const { stepTrafficAI, stepPoliceDisembark } = await import('./physics');
  const { groundHeightAtXZ, metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 81, { autoBoard: false });
  const mLL = metersXZToLatLng(0, -36);
  const pLL = metersXZToLatLng(-0.50, -30);
  player.lat = pLL.lat;
  player.lng = pLL.lng;
  player.heading = 0;

  moto.lat = mLL.lat;
  moto.lng = mLL.lng;
  moto.heading = 0;
  moto.speed = 10;
  moto.lateralSpeed = 0;
  moto.occupiedBy = 'npc';
  moto.driverHp = 110;
  moto.passengerHp = 110;
  moto.policeCrewCount = 2;
  moto.policeDriverPresent = true;
  moto.policePassengerPresent = true;
  moto.policePassengerDownBrake = false;
  moto.aiPoliceDisembarked = false;

  const mgy = groundHeightAtXZ(0, -36) + 0.14;
  const peds: Pedestrian[] = [];

  // Side torso shot aimed at the rear seat (-0.50 local X) hits passenger non-lethally
  const sideHit = castWeaponRay(-0.50, mgy + 1.15, -30, 0, 0, -1, 20, [moto], peds, null);
  assert.equal(sideHit.kind, 'occupant');
  assert.equal(sideHit.occupantSeat, 'passenger');
  assert.equal(sideHit.isHeadshot, false);

  const res = applyWeaponShotImpact(sideHit, -0.50, -30, player, [moto], peds, () => 0.5, {
    isAimed: true,
  });
  assert.equal(res.pedKilled, false);
  assert.ok((moto.passengerHp ?? 110) > 0 && (moto.passengerHp ?? 110) < 110);
  assert.equal(moto.policePassengerPresent, true);
  assert.equal(moto.policePassengerDownBrake, true);

  const expectedHp = moto.passengerHp!;
  let seq = 100;
  let disembarked: Pedestrian[] = [];
  for (let i = 0; i < 120 && disembarked.length === 0; i++) {
    stepTrafficAI([moto], player, 1.0, 1 / 60, i / 60, undefined, null, peds);
    disembarked = stepPoliceDisembark([moto], peds, player, () => seq++, () => 0.5);
  }

  assert.equal(disembarked.length, 2);
  const driver = disembarked.find((p) => p.sourceSeatSide === 'left');
  const passenger = disembarked.find((p) => p.sourceSeatSide === 'right');
  assert.ok(driver && passenger);
  assert.equal(driver.hp, 130);
  assert.equal(passenger.hp, expectedHp);
});

test('stranded rear officer on a driverless police_moto can still be shot off', async () => {
  const { castWeaponRay, applyWeaponShotImpact } = await import('./weapons');
  const { groundHeightAtXZ, metersXZToLatLng } = await import('./geo');

  const player = createInitialPlayer();
  const moto = spawnDevVehicleInFront(player, [], 'police_moto', 82, { autoBoard: false });
  const mLL = metersXZToLatLng(0, -36);
  moto.lat = mLL.lat;
  moto.lng = mLL.lng;
  moto.heading = 0;
  moto.speed = 4;
  moto.occupiedBy = 'none';
  moto.policeDriverPresent = false;
  moto.policePassengerPresent = true;
  moto.passengerHp = 110;

  const mgy = groundHeightAtXZ(0, -36) + 0.14;
  const peds: Pedestrian[] = [];
  const hit = castWeaponRay(-6, mgy + 1.50, -36, 1, 0, 0, 20, [moto], peds, null);
  assert.equal(hit.kind, 'occupant');
  assert.equal(hit.occupantSeat, 'passenger');

  const res = applyWeaponShotImpact(hit, -6, -36, player, [moto], peds, () => 0.5);
  assert.equal(res.pedKilled, true);
  assert.equal(moto.policePassengerPresent, false);
  const koPass = peds.find((p) => p.id === `ped-passenger-ko-${moto.id}`);
  assert.ok(koPass);
  assert.equal(koPass.wearsPoliceHelmet, true);
  assert.equal(koPass.ragdoll?.phase, 'ragdoll');
});
