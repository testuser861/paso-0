import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FOOT_IK_SHIN_LEN,
  FOOT_IK_THIGH_LEN,
  createProceduralFootIKState,
  solveLegIK2BoneInPlace,
  stepProceduralFootIK,
} from './proceduralFootIK';

test('solveLegIK2BoneInPlace hits exact forward-kinematics foot coordinates with valid knee bend', () => {
  const sol = { hipRotX: 0, hipRotZ: 0, kneeRotZ: 0, footRotX: 0, footRotZ: 0, reachDist: 0 };
  const cases = [
    { dx: 0, dy: -0.44, dz: 0 },
    { dx: 0.24, dy: -0.44, dz: 0 },
    { dx: -0.20, dy: -0.45, dz: 0 },
    { dx: 0.12, dy: -0.36, dz: 0 },
  ];
  for (const c of cases) {
    solveLegIK2BoneInPlace(c.dx, c.dy, c.dz, sol);
    const fkX =
      FOOT_IK_THIGH_LEN * Math.sin(sol.hipRotZ) +
      FOOT_IK_SHIN_LEN * Math.sin(sol.hipRotZ + sol.kneeRotZ);
    const fkY =
      -FOOT_IK_THIGH_LEN * Math.cos(sol.hipRotZ) -
      FOOT_IK_SHIN_LEN * Math.cos(sol.hipRotZ + sol.kneeRotZ);
    assert.ok(Math.abs(fkX - c.dx) < 0.01, `FK X mismatch: got ${fkX}, expected ${c.dx}`);
    assert.ok(Math.abs(fkY - c.dy) < 0.01, `FK Y mismatch: got ${fkY}, expected ${c.dy}`);
    assert.ok(sol.kneeRotZ < 0, 'human knee must bend backward (negative rotation.z)');
  }
});

test('standing idle keeps legs straight and relaxed, and turning in place steps on real world ground', () => {
  const st = createProceduralFootIKState();
  for (let i = 0; i < 10; i++) {
    stepProceduralFootIK(st, {
      dt: 1 / 60,
      charX: 0,
      charY: 0,
      charZ: 0,
      heading: 0,
      groundHeightFn: () => 0,
      speedHint: 0,
    });
  }
  assert.ok(st.pelvisOffsetY > -0.01, `idle pelvis dropped too much: ${st.pelvisOffsetY}`);
  assert.ok(Math.abs(st.legL.kneeRotZ) < 0.12, `idle knee bent too far forward: ${st.legL.kneeRotZ}`);
  assert.ok(Math.abs(st.legL.hipRotZ) < 0.08, `idle hip poked too far forward: ${st.legL.hipRotZ}`);

  // Turn NPC body 180 deg in place: planted feet must physically lift & step to new orientation
  let heading = 0;
  let sawStep = false;
  for (let i = 0; i < 90; i++) {
    heading += Math.PI / 90;
    stepProceduralFootIK(st, {
      dt: 1 / 60,
      charX: 0,
      charY: 0,
      charZ: 0,
      heading,
      groundHeightFn: () => 0,
      speedHint: 0,
    });
    if (st.left.stepping || st.right.stepping) sawStep = true;
  }
  assert.ok(sawStep, 'turning in place should trigger real physical foot steps');
});

test('walking and running stay 1:1 synced with arm swing (walkPhase) with calm cadence and zero moonwalk', () => {
  for (const cfg of [
    { label: 'npc_stroll', speed: 1.5, rate: 1.5 * 3.1, maxCadence: 2.4 },
    { label: 'player_walk', speed: 2.4, rate: 2.9 + 2.4 * 1.18, maxCadence: 2.6 },
    { label: 'player_sprint', speed: 6.2, rate: Math.min(11.6, 2.9 + 6.2 * 1.18), maxCadence: 4.1 },
  ]) {
    const st = createProceduralFootIKState();
    let charX = 0;
    let walkPhase = 0;
    let prevRelL = 0;
    let stanceSamples = 0;
    let stanceBackCount = 0;
    let syncOk = 0;
    let syncTotal = 0;
    let touchDowns = 0;
    let wasLGround = true;

    const dt = 1 / 60;
    for (let i = 0; i < 240; i++) {
      charX += cfg.speed * dt;
      walkPhase += dt * cfg.rate;
      stepProceduralFootIK(st, {
        dt,
        charX,
        charY: 0,
        charZ: 0,
        heading: 0,
        groundHeightFn: () => 0,
        speedHint: cfg.speed,
        bodyRotZ: cfg.speed > 3.2 ? -0.14 : -0.02,
        walkPhase,
      });

      const relL = st.outLX - charX;
      const onGround = st.outLY <= 0.004;
      if (i > 60) {
        if (onGround && wasLGround) {
          stanceSamples++;
          if (relL < prevRelL) stanceBackCount++;
        }
        if (onGround && !wasLGround) touchDowns++;
        const s = Math.sin(walkPhase);
        if (Math.abs(s) > 0.28) {
          syncTotal++;
          if ((s > 0 && relL > 0) || (s < 0 && relL < 0)) syncOk++;
        }
      }
      prevRelL = relL;
      wasLGround = onGround;
    }

    const backRatio = stanceBackCount / Math.max(1, stanceSamples);
    const syncRatio = syncOk / Math.max(1, syncTotal);
    const stepsPerSec = (touchDowns * 2) / 3;

    assert.ok(
      backRatio > 0.94,
      `${cfg.label}: grounded stance foot must push backward (got ${(backRatio * 100).toFixed(1)}%)`
    );
    assert.ok(
      syncRatio > 0.94,
      `${cfg.label}: legs must stay synced 1:1 with arms/walkPhase (got ${(syncRatio * 100).toFixed(1)}%)`
    );
    assert.ok(
      stepsPerSec >= 1.1 && stepsPerSec <= cfg.maxCadence,
      `${cfg.label}: cadence must feel calm & natural (got ${stepsPerSec.toFixed(1)} steps/s, max ${cfg.maxCadence})`
    );

    // Stopping settles both feet smoothly right under the hips
    for (let i = 0; i < 70; i++) {
      stepProceduralFootIK(st, {
        dt,
        charX,
        charY: 0,
        charZ: 0,
        heading: 0,
        groundHeightFn: () => 0,
        speedHint: 0,
      });
    }
    assert.ok(
      Math.abs(st.outLX - charX) < 0.11 && Math.abs(st.outRX - charX) < 0.11,
      `${cfg.label}: stopped feet must settle cleanly under hips`
    );
  }
});

test('stepProceduralFootIK adapts foot heights and drops pelvis on curbs/slopes so lower leg never floats', () => {
  const st = createProceduralFootIKState();
  const curbGround = (_x: number, z: number) => (z >= 0 ? 0.14 : 0.0);

  for (let i = 0; i < 25; i++) {
    stepProceduralFootIK(st, {
      dt: 0.03,
      charX: 0,
      charY: 0.14,
      charZ: 0,
      heading: 0,
      groundHeightFn: curbGround,
    });
  }

  assert.ok(st.outRY > st.outLY + 0.1, 'right foot should stand on raised curb while left foot stays on street');
  assert.ok(st.pelvisOffsetY < -0.05, 'pelvis should drop smoothly so lower foot remains grounded');
  assert.ok(st.legR.kneeRotZ < st.legL.kneeRotZ, 'upper-curb leg should bend more than lower-street leg');
});

test('stair/curb climbing activates smoothly on risers, clears the step face, leans torso, and stays zero on flat ground', () => {
  // Flat ground must stay strictly at zero stair blend
  const flatSt = createProceduralFootIKState();
  for (let i = 0; i < 40; i++) {
    stepProceduralFootIK(flatSt, {
      dt: 1 / 60,
      charX: i * 0.04,
      charY: 0,
      charZ: 0,
      heading: 0,
      groundHeightFn: () => 0,
      speedHint: 2.4,
      walkPhase: i * 0.11,
    });
  }
  assert.equal(flatSt.stairStepBlend01, 0, 'flat ground must not trigger stair climbing animation');
  assert.equal(flatSt.stairBodyRotZ, 0);
  assert.equal(flatSt.stairArmLBoostZ, 0);

  // Staircase with 0.18m risers every 0.36m along +X
  const stairGround = (x: number) => Math.max(0, Math.floor(x / 0.36) * 0.18);
  const stairSt = createProceduralFootIKState();
  let maxBlend = 0;
  let minBodyPitch = 0;
  let maxArmBoost = 0;
  let maxSwingLiftOverGround = 0;
  const dt = 1 / 60;
  for (let i = 0; i < 120; i++) {
    const charX = 0.2 + i * 2.2 * dt;
    const charY = stairGround(charX);
    stepProceduralFootIK(stairSt, {
      dt,
      charX,
      charY,
      charZ: 0,
      heading: 0,
      groundHeightFn: stairGround,
      speedHint: 2.2,
      walkPhase: i * 0.1,
    });
    maxBlend = Math.max(maxBlend, stairSt.stairStepBlend01);
    minBodyPitch = Math.min(minBodyPitch, stairSt.stairBodyRotZ);
    maxArmBoost = Math.max(maxArmBoost, Math.abs(stairSt.stairArmLBoostZ));
    maxSwingLiftOverGround = Math.max(
      maxSwingLiftOverGround,
      stairSt.outLY - stairGround(stairSt.outLX),
      stairSt.outRY - stairGround(stairSt.outRX)
    );
  }

  assert.ok(maxBlend > 0.5, `expected stair climbing animation to engage on risers (maxBlend=${maxBlend})`);
  assert.equal(stairSt.stairAscentDir, 1, 'should detect ascending direction on stairs');
  assert.ok(minBodyPitch < -0.05, `expected forward torso lean ascending stairs (minPitch=${minBodyPitch})`);
  assert.ok(maxArmBoost > 0.08, `expected energetic opposite arm drive on stairs (maxArmBoost=${maxArmBoost})`);
  assert.ok(
    maxSwingLiftOverGround > 0.12,
    `expected high-knee riser clearance while climbing stairs (maxLift=${maxSwingLiftOverGround})`
  );

  // Verify biomechanical loading-dip phase on ascent: hips dip LOWER at foot strike (|sin(phase)| ≈ 1)
  // than at mid-stance push-through (|sin(phase)| ≈ 0)
  const phaseSt = createProceduralFootIKState();
  let strikeSum = 0;
  let strikeN = 0;
  let midSum = 0;
  let midN = 0;
  for (let i = 0; i < 160; i++) {
    const charX = 0.2 + i * 2.2 * dt;
    const walkPhase = i * 0.12;
    stepProceduralFootIK(phaseSt, {
      dt,
      charX,
      charY: stairGround(charX),
      charZ: 0,
      heading: 0,
      groundHeightFn: stairGround,
      speedHint: 2.2,
      walkPhase,
    });
    if (i > 40 && phaseSt.stairStepBlend01 > 0.4) {
      const sAbs = Math.abs(Math.sin(walkPhase));
      if (sAbs > 0.85) {
        strikeSum += phaseSt.stairBodyPosY;
        strikeN++;
      } else if (sAbs < 0.25) {
        midSum += phaseSt.stairBodyPosY;
        midN++;
      }
    }
  }
  assert.ok(strikeN > 0 && midN > 0, 'expected both foot-strike and mid-stance samples on stairs');
  assert.ok(
    strikeSum / strikeN < midSum / midN - 0.008,
    `hips should dip lower at foot strike than mid-stance (strike=${(strikeSum / strikeN).toFixed(4)}, mid=${(midSum / midN).toFixed(4)})`
  );

  // Staircase descent: braced upright posture, downward head gaze, and quieter balance arms
  const descGround = (x: number) => Math.max(0, 4.0 - Math.floor(Math.max(0, x) / 0.36) * 0.18);
  const descSt = createProceduralFootIKState();
  let maxDescPitch = -1;
  let minDescHead = 1;
  let maxDescArm = 0;
  for (let i = 0; i < 140; i++) {
    const charX = 0.2 + i * 2.0 * dt;
    stepProceduralFootIK(descSt, {
      dt,
      charX,
      charY: descGround(charX),
      charZ: 0,
      heading: 0,
      groundHeightFn: descGround,
      speedHint: 2.0,
      walkPhase: i * 0.11,
    });
    maxDescPitch = Math.max(maxDescPitch, descSt.stairBodyRotZ);
    minDescHead = Math.min(minDescHead, descSt.stairHeadRotZ);
    maxDescArm = Math.max(maxDescArm, Math.abs(descSt.stairArmLBoostZ));
  }
  assert.equal(descSt.stairAscentDir, -1, 'should detect descending direction on stairs');
  assert.ok(maxDescPitch > 0.02, `expected upright/braced torso on stair descent (maxPitch=${maxDescPitch.toFixed(4)})`);
  assert.ok(minDescHead < -0.03, `expected downward head gaze watching lower steps (minHead=${minDescHead.toFixed(4)})`);
  assert.ok(maxDescArm < maxArmBoost, `descent arm boost (${maxDescArm.toFixed(3)}) should be quieter than ascent (${maxArmBoost.toFixed(3)})`);
});

test('FootIK aligns ankle pitch uphill when facing up a slope, downhill when facing down, and rolls on side-slopes', () => {
  const dt = 1 / 60;
  const slopeGrade = 0.28; // 28% hill rising along +X
  const hillGround = (x: number) => x * slopeGrade;
  const expectedPitch = Math.atan(slopeGrade);

  // Facing uphill (+X, heading = 0): toes must tilt UP (footRotZ > 0)
  const upSt = createProceduralFootIKState();
  for (let i = 0; i < 45; i++) {
    stepProceduralFootIK(upSt, {
      dt,
      charX: 2,
      charY: hillGround(2),
      charZ: 0,
      heading: 0,
      groundHeightFn: hillGround,
    });
  }
  assert.ok(
    Math.abs(upSt.legL.footRotZ - expectedPitch) < 0.03 &&
      Math.abs(upSt.legR.footRotZ - expectedPitch) < 0.03,
    `uphill footRotZ should match +${expectedPitch.toFixed(3)}, got L=${upSt.legL.footRotZ.toFixed(3)} R=${upSt.legR.footRotZ.toFixed(3)}`
  );

  // Turn 180 deg to face downhill (-X, heading = PI): toes must tilt DOWN (footRotZ < 0)
  const downSt = createProceduralFootIKState();
  for (let i = 0; i < 45; i++) {
    stepProceduralFootIK(downSt, {
      dt,
      charX: 2,
      charY: hillGround(2),
      charZ: 0,
      heading: Math.PI,
      groundHeightFn: hillGround,
    });
  }
  assert.ok(
    Math.abs(downSt.legL.footRotZ + expectedPitch) < 0.03 &&
      Math.abs(downSt.legR.footRotZ + expectedPitch) < 0.03,
    `downhill footRotZ should match -${expectedPitch.toFixed(3)}, got L=${downSt.legL.footRotZ.toFixed(3)} R=${downSt.legR.footRotZ.toFixed(3)}`
  );

  // Turn 90 deg sideways (heading = PI/2): right (+Z) points downhill (-X), left (-Z) points uphill (+X)
  // -> footRotZ ≈ 0 and footRotX > 0 (lifts left edge up toward uphill side)
  const sideSt = createProceduralFootIKState();
  for (let i = 0; i < 45; i++) {
    stepProceduralFootIK(sideSt, {
      dt,
      charX: 2,
      charY: hillGround(2),
      charZ: 0,
      heading: Math.PI / 2,
      groundHeightFn: hillGround,
    });
  }
  assert.ok(Math.abs(sideSt.legL.footRotZ) < 0.02, `side-slope footRotZ should be near 0, got ${sideSt.legL.footRotZ.toFixed(3)}`);
  assert.ok(
    sideSt.legL.footRotX > 0.2 && sideSt.legR.footRotX > 0.2,
    `side-slope footRotX should lift uphill side (+), got L=${sideSt.legL.footRotX.toFixed(3)} R=${sideSt.legR.footRotX.toFixed(3)}`
  );

  // Sharp vertical curb step (> 0.14m over 0.28m) must stay level (no crazy ankle snap)
  const curbGround = (x: number) => (x >= 2.0 ? 0.17 : 0);
  const curbSt = createProceduralFootIKState();
  for (let i = 0; i < 45; i++) {
    stepProceduralFootIK(curbSt, {
      dt,
      charX: 2.0,
      charY: curbGround(2.0),
      charZ: 0,
      heading: 0,
      groundHeightFn: curbGround,
    });
  }
  assert.ok(
    Math.abs(curbSt.legL.footRotZ) < 0.02 && Math.abs(curbSt.legR.footRotZ) < 0.02,
    `curb edge should keep feet level, got L=${curbSt.legL.footRotZ.toFixed(3)} R=${curbSt.legR.footRotZ.toFixed(3)}`
  );
});


