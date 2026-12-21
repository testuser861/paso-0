import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getClosestMotoBoardingSide,
  getMotoPickupMode,
  getMotoPickupStandAnchors,
  getVehicleSideAnchors,
  startHijackSequence,
  stepHijackSequence,
} from './hijack';
import {
  computeMotoPickupLiftEase,
  rotateBikeLocalPointByFall,
  solveMotoPickupPose,
} from './motoPickupIK';
import { planPathToVehicleDoor, startVehicleApproach, stepVehicleApproach } from './vehicleApproach';
import { resolveCollisions } from './physics';
import { CALDAS_URBAN_BOUNDS, latToZ, lngToX, metersXZToLatLng } from './geo';
import { createInitialPlayer } from './worldInit';
import { spawnDevVehicleInFront } from './devTools';
import type { Pedestrian, Vehicle } from './types';

function placePlayerAtXZ(x: number, z: number) {
  const player = createInitialPlayer();
  const ll = metersXZToLatLng(x, z);
  player.lat = ll.lat;
  player.lng = ll.lng;
  player.hp = player.maxHp;
  player.vehicleId = null;
  return player;
}

function makeMotoAtXZ(kind: 'moto' | 'police_moto', x: number, z: number, heading = 0): Vehicle {
  const p = placePlayerAtXZ(x, z);
  p.heading = heading;
  const v = spawnDevVehicleInFront(p, [], kind, 10, { autoBoard: false, spawnDistanceM: 0 });
  const ll = metersXZToLatLng(x, z);
  v.lat = ll.lat;
  v.lng = ll.lng;
  v.heading = heading;
  v.speed = 0;
  v.occupiedBy = 'none';
  v.fallen = false;
  v.fallAngle = 0;
  v.fallSide = undefined;
  return v;
}

test('getClosestMotoBoardingSide picks shortest side for moto and police_moto at any heading', () => {
  for (const kind of ['moto', 'police_moto'] as const) {
    for (const heading of [0, Math.PI * 0.5, Math.PI, -0.7]) {
      const v = makeMotoAtXZ(kind, 0, 0, heading);
      const left = getVehicleSideAnchors(v, -1);
      const right = getVehicleSideAnchors(v, 1);

      const nearLeftX = left.standX + left.outDirX * 1.5;
      const nearLeftZ = left.standZ + left.outDirZ * 1.5;
      assert.equal(getClosestMotoBoardingSide(nearLeftX, nearLeftZ, v), -1);

      const nearRightX = right.standX + right.outDirX * 1.5;
      const nearRightZ = right.standZ + right.outDirZ * 1.5;
      assert.equal(getClosestMotoBoardingSide(nearRightX, nearRightZ, v), 1);
    }
  }
});

test('pathfinding routes directly to the closest side of a motorcycle and keeps cars on driver side', () => {
  const moto = makeMotoAtXZ('police_moto', 0, -24, 0);
  const rightA = getVehicleSideAnchors(moto, 1);
  const leftA = getVehicleSideAnchors(moto, -1);

  // Player standing clearly on right (+Z) side of the bike
  const pRight = placePlayerAtXZ(rightA.standX, rightA.standZ + 2.5);
  const appRight = startVehicleApproach(pRight, moto, [moto]);
  assert.ok(appRight);
  assert.equal(appRight.boardingSide, 1);
  assert.equal(appRight.waypoints.length, 1);
  assert.ok(Math.hypot(appRight.goalX - rightA.standX, appRight.goalZ - rightA.standZ) < 0.15);

  // Player standing clearly on left (-Z) side of the bike
  const pLeft = placePlayerAtXZ(leftA.standX, leftA.standZ - 2.5);
  const appLeft = startVehicleApproach(pLeft, moto, [moto]);
  assert.ok(appLeft);
  assert.equal(appLeft.boardingSide, -1);
  assert.equal(appLeft.waypoints.length, 1);
  assert.ok(Math.hypot(appLeft.goalX - leftA.standX, appLeft.goalZ - leftA.standZ) < 0.15);

  // Cars must continue boarding from driver side (-1)
  const pCar = placePlayerAtXZ(0, -20);
  const sedan = spawnDevVehicleInFront(pCar, [], 'wolverine', 20, { autoBoard: false, spawnDistanceM: 0 });
  const ll = metersXZToLatLng(0, -24);
  sedan.lat = ll.lat;
  sedan.lng = ll.lng;
  sedan.heading = 0;
  const sedanPlan = planPathToVehicleDoor(0, -21, sedan, [sedan]);
  assert.equal(sedanPlan.side, -1);
});

test('upright motorcycle uses identical moto_mount animation duration from left and right', () => {
  for (const side of [-1, 1] as const) {
    const moto = makeMotoAtXZ('police_moto', 0, -24, 0);
    const a = getVehicleSideAnchors(moto, side);
    const player = placePlayerAtXZ(a.standX, a.standZ);
    const seq = startHijackSequence(player, moto, () => 0.5, {
      skipApproach: true,
      boardingSide: side,
    });
    assert.ok(seq);
    assert.equal(seq.boardingSide, side);
    assert.equal(seq.motoPickupMode, 'none');
    assert.equal(seq.phase, 'moto_mount');
    assert.equal(seq.pose, 'moto_mount');

    const peds: Pedestrian[] = [];
    let steps = 0;
    let done = false;
    while (!done && steps < 120) {
      done = stepHijackSequence(seq, player, moto, peds, 1 / 60).done;
      steps++;
    }
    assert.equal(done, true);
    assert.equal(steps, 22, `Expected identical mount duration on side ${side}`);
    assert.equal(player.vehicleId, moto.id);
    assert.equal(moto.occupiedBy, 'player');
  }
});

test('getMotoPickupMode maps fallen side vs boarding side to pull (high) or push (low)', () => {
  const motoRight = makeMotoAtXZ('moto', 0, 0, 0);
  motoRight.fallen = true;
  motoRight.fallSide = 1;
  motoRight.fallAngle = 1.24;
  assert.equal(getMotoPickupMode(motoRight, -1), 'pull');
  assert.equal(getMotoPickupMode(motoRight, 1), 'push');

  const motoLeft = makeMotoAtXZ('police_moto', 0, 0, 0);
  motoLeft.fallen = true;
  motoLeft.fallSide = -1;
  motoLeft.fallAngle = -1.24;
  assert.equal(getMotoPickupMode(motoLeft, -1), 'push');
  assert.equal(getMotoPickupMode(motoLeft, 1), 'pull');

  // When fallSide is omitted, infer from fallAngle sign
  const motoAngleOnly = makeMotoAtXZ('moto', 0, 0, 0);
  motoAngleOnly.fallen = true;
  motoAngleOnly.fallSide = undefined;
  motoAngleOnly.fallAngle = -1.1;
  assert.equal(getMotoPickupMode(motoAngleOnly, -1), 'push');
  assert.equal(getMotoPickupMode(motoAngleOnly, 1), 'pull');
});

test('fallen motorcycle plays pull or push pickup phase before mounting and uprights smoothly', () => {
  const cases: Array<{ fallSide: -1 | 1; side: -1 | 1; expectedPose: 'moto_pickup_pull' | 'moto_pickup_push' }> = [
    { fallSide: 1, side: -1, expectedPose: 'moto_pickup_pull' },
    { fallSide: 1, side: 1, expectedPose: 'moto_pickup_push' },
    { fallSide: -1, side: -1, expectedPose: 'moto_pickup_push' },
    { fallSide: -1, side: 1, expectedPose: 'moto_pickup_pull' },
  ];

  for (const c of cases) {
    const moto = makeMotoAtXZ('police_moto', 0, -24, 0);
    moto.fallen = true;
    moto.fallSide = c.fallSide;
    moto.fallAngle = c.fallSide * 1.24;
    const a = getVehicleSideAnchors(moto, c.side);
    const player = placePlayerAtXZ(a.standX, a.standZ);
    const seq = startHijackSequence(player, moto, () => 0.5, {
      skipApproach: true,
      boardingSide: c.side,
    });
    assert.ok(seq);
    assert.equal(seq.pose, c.expectedPose);

    const peds: Pedestrian[] = [];
    let sawPickup = false;
    let sawMount = false;
    let maxAbsFallDuringPickup = 0;
    let minAbsFallDuringPickup = Infinity;
    let done = false;

    for (let i = 0; i < 160 && !done; i++) {
      const res = stepHijackSequence(seq, player, moto, peds, 1 / 60);
      const curPose: string = seq.pose;
      if (curPose === c.expectedPose) {
        sawPickup = true;
        const mag = Math.abs(moto.fallAngle ?? 0);
        maxAbsFallDuringPickup = Math.max(maxAbsFallDuringPickup, mag);
        minAbsFallDuringPickup = Math.min(minAbsFallDuringPickup, mag);
      } else if (curPose === 'moto_mount') {
        sawMount = true;
        assert.equal(moto.fallen, false, 'moto must be upright before leg swing');
      }
      done = res.done;
    }

    assert.equal(sawPickup, true, `Expected ${c.expectedPose} phase`);
    assert.equal(sawMount, true, 'Expected moto_mount after pickup');
    assert.equal(done, true);
    assert.ok(maxAbsFallDuringPickup > 1.0, 'Bike should start lying down during pickup');
    assert.ok(minAbsFallDuringPickup < 0.2, 'Bike should finish nearly upright before mount');
    assert.equal(moto.fallen, false);
    assert.equal(moto.fallAngle, 0);
    assert.equal(moto.fallSide, undefined);
    assert.equal(player.vehicleId, moto.id);
    // Player ends seated cleanly on motorcycle center
    assert.ok(Math.hypot(lngToX(player.lng) - lngToX(moto.lng), latToZ(player.lat) - latToZ(moto.lat)) < 0.05);
  }
});

test('pickup IK locks both palms onto the bike, grounds feet on asphalt, and keeps body outside fallen hull', () => {
  for (const kind of ['moto', 'police_moto'] as const) {
    for (const fallSide of [-1, 1] as const) {
      for (const boardingSide of [-1, 1] as const) {
        const mode = boardingSide === fallSide ? 'push' : 'pull';
        for (const t of [0.28, 0.45, 0.65, 0.85, 1.0]) {
          const ang = fallSide * 1.24 * (1 - computeMotoPickupLiftEase(t));
          const sol = solveMotoPickupPose(kind, ang, boardingSide, mode, t);

          // Both palms locked onto the actual rotated tank & seat grip points (< 2.5 cm error)
          assert.ok(
            sol.handErrL < 0.025 && sol.handErrR < 0.025,
            `${kind} ${mode} fall=${fallSide} side=${boardingSide} t=${t}: hand err L=${sol.handErrL.toFixed(3)} R=${sol.handErrR.toFixed(3)}`
          );

          // Both shoe soles stay planted flush on asphalt (ankleY == RIG_SOLE_OFFSET = 0.06)
          assert.ok(
            Math.abs(sol.legL.ankleY - 0.06) < 0.01 && Math.abs(sol.legR.ankleY - 0.06) < 0.01,
            `${kind} ${mode} t=${t}: feet left ground ankY=${sol.legL.ankleY.toFixed(3)}/${sol.legR.ankleY.toFixed(3)}`
          );

          // PUSH side: hips and shoulders remain strictly outside the fallen bike's outer seat/tank edge
          if (mode === 'push') {
            const seatY = kind === 'police_moto' ? 0.88 : 0.78;
            const seatHalfW = kind === 'police_moto' ? 0.16 : 0.15;
            const seatOuter = rotateBikeLocalPointByFall(-0.15, seatY, seatHalfW * fallSide, ang);
            const seatOuterAbs = Math.abs(seatOuter.z);
            const hipDist = sol.hipLatAbs;
            const shDist = sol.standLat - Math.max(sol.shoulderLRoot.x, sol.shoulderRRoot.x);
            assert.ok(
              hipDist > seatOuterAbs + 0.15,
              `${kind} push t=${t}: hips clipped bike hip=${hipDist.toFixed(2)} seat=${seatOuterAbs.toFixed(2)}`
            );
            assert.ok(
              shDist > seatOuterAbs + 0.005 || Math.min(sol.shoulderLRoot.y, sol.shoulderRRoot.y) > seatOuter.y + 0.25,
              `${kind} push t=${t}: shoulders clipped bike sh=${shDist.toFixed(2)} seat=${seatOuterAbs.toFixed(2)}`
            );
          }
        }
      }
    }
  }
});

test('pathfinding to a fallen motorcycle routes outside the fallen hull on push side and close on pull side', () => {
  const moto = makeMotoAtXZ('police_moto', 0, -24, 0);
  moto.fallen = true;
  moto.fallSide = 1;
  moto.fallAngle = 1.24;

  const pushAnchor = getMotoPickupStandAnchors(moto, 1);
  const pullAnchor = getMotoPickupStandAnchors(moto, -1);

  assert.ok(pushAnchor.standLat > 1.15, `Push standLat should clear fallen hull, got ${pushAnchor.standLat}`);
  assert.ok(pullAnchor.standLat < 0.25, `Pull standLat should be inside arm reach, got ${pullAnchor.standLat}`);

  const pPush = placePlayerAtXZ(pushAnchor.standX, pushAnchor.standZ + 2.0);
  const appPush = startVehicleApproach(pPush, moto, [moto]);
  assert.ok(appPush);
  assert.equal(appPush.boardingSide, 1);
  assert.ok(Math.hypot(appPush.goalX - pushAnchor.standX, appPush.goalZ - pushAnchor.standZ) < 0.08);

  const pPull = placePlayerAtXZ(pullAnchor.standX, pullAnchor.standZ - 2.0);
  const appPull = startVehicleApproach(pPull, moto, [moto]);
  assert.ok(appPull);
  assert.equal(appPull.boardingSide, -1);
  assert.ok(Math.hypot(appPull.goalX - pullAnchor.standX, appPull.goalZ - pullAnchor.standZ) < 0.08);
});

test('autonomous approach walks cleanly to both PULL and PUSH sides of a fallen moto and triggers pickup + mount', () => {
  const emptyInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    sprintOrBrake: false,
    jumpJustPressed: false,
    interactJustPressed: false,
    honkJustPressed: false,
  };

  for (const kind of ['moto', 'police_moto'] as const) {
    for (const fallSide of [-1, 1] as const) {
      for (const side of [-1, 1] as const) {
        const expectedPose = side === fallSide ? 'moto_pickup_push' : 'moto_pickup_pull';
        const moto = makeMotoAtXZ(kind, 0, -24, 0);
        moto.fallen = true;
        moto.fallSide = fallSide;
        moto.fallAngle = fallSide * 1.24;

        const targetAnchor = getMotoPickupStandAnchors(moto, side);
        const startX = targetAnchor.standX;
        const startZ = targetAnchor.standZ + side * 3.2;
        const player = placePlayerAtXZ(startX, startZ);

        const approach = startVehicleApproach(player, moto, [moto]);
        assert.ok(approach, `Expected approach plan for ${kind} fall=${fallSide} side=${side}`);
        assert.equal(approach.boardingSide, side);

        let status: 'walking' | 'arrived' | 'cancelled' | 'aborted' = 'walking';
        for (let i = 0; i < 180 && status === 'walking'; i++) {
          const res = stepVehicleApproach(
            approach,
            player,
            moto,
            [moto],
            emptyInput,
            1 / 60,
            CALDAS_URBAN_BOUNDS
          );
          status = res.status;
          // Run the exact same collision step GameEngine runs (exempting target fallen moto)
          resolveCollisions([moto], player, [], 1 / 60, undefined, moto.id, false);
        }

        assert.equal(
          status,
          'arrived',
          `Player got stuck approaching ${kind} ${expectedPose} (fall=${fallSide}, side=${side}), status=${status}`
        );

        const seq = startHijackSequence(player, moto, () => 0.5, {
          skipApproach: true,
          boardingSide: approach.boardingSide,
        });
        assert.ok(seq);
        assert.equal(seq.pose, expectedPose);

        let sawPickup = false;
        let sawMount = false;
        let done = false;
        for (let i = 0; i < 160 && !done; i++) {
          const res = stepHijackSequence(seq, player, moto, [], 1 / 60);
          const cur: string = seq.pose;
          if (cur === expectedPose) sawPickup = true;
          if (cur === 'moto_mount') sawMount = true;
          done = res.done;
        }
        assert.equal(sawPickup, true, `Expected ${expectedPose}`);
        assert.equal(sawMount, true, 'Expected moto_mount');
        assert.equal(done, true);
        assert.equal(player.vehicleId, moto.id);
        assert.equal(moto.fallen, false);
      }
    }
  }
});

