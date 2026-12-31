import type { CharacterRunPoseOutput } from './characterRunPose';
import { clamp, clamp01 } from './mathUtils';

export type JumpMode = 'standing' | 'moving';

export interface CharacterJumpPoseInput {
  /** Current vertical velocity in m/s (+ ascending, - descending) */
  verticalVel: number;
  /** Current elevation above ground in meters */
  verticalY: number;
  /** Current horizontal speed in m/s */
  speed: number;
  /**
   * Which leg drives/leads the leap (-1 = left leg leads / right foot plants,
   * +1 = right leg leads / left foot plants). Ignored symmetrically for standing jumps.
   */
  leadSide: 1 | -1;
  /** 1 right at touchdown decaying smoothly to 0 as knees finish absorbing impact */
  landRecover01: number;
  /** Normalized landing impact severity (0..1) from actual touchdown downward speed */
  landImpact: number;
  /** Two-foot standing vertical jump vs one-foot directional/moving jump */
  mode?: JumpMode;
  /** Grounded knee-bend anticipation progress in [0..1] before leaving the ground */
  windup01?: number;
  /** True when the current landing recovery executes an agile parkour shoulder roll */
  landRoll?: boolean;
  /** Leading shoulder side (+1 right, -1 left) for the diagonal parkour roll */
  landRollSide?: 1 | -1;
}

/**
 * Pure, zero-GC secondary spring-damper state for jumping & landing,
 * mirroring the biomechanical techniques in `locomotionDynamics.ts`:
 *  - Smooth grounded wind-up -> takeoff -> landing C1 blends (zero hard snaps)
 *  - Weighted spring-damper torso pitch, hip compression & elastic rebound on touchdown
 *  - Secondary head horizon stabilization lag & trailing arm swing follow-through
 *  - High-fall defensive tuck & organic micro-asymmetry across consecutive jumps
 */
export interface JumpDynamicsState {
  initialized: boolean;
  prevInAir: boolean;
  prevWindup01: number;
  prevLandRecover01: number;
  prevVerticalVel: number;
  airTimeSec: number;
  timeSec: number;
  jumpCount: number;

  /** Smooth 0..1 gait -> grounded knee-bend wind-up blend. */
  windupBlend01: number;
  /** Smooth 0..1 gait/wind-up -> airborne pose blend. */
  airBlend01: number;
  /** Smooth 0..1 landing crouch recovery envelope with natural elastic decay. */
  landBlend01: number;
  /** Filtered vertical flight progress in [0..1] (0 launch, 0.5 apex, 1 descent). */
  flightU: number;
  /** Brief explosive push-off extension envelope right after leaving the ground. */
  takeoffDrive01: number;
  /** High-speed fall defensive tuck envelope (0 normal jump, 1 deep drop from roof/ledge). */
  fallTuck01: number;
  /** True while an active parkour shoulder roll drives bodyPivot height and full 360° spin. */
  isRolling: boolean;

  // Secondary spring-damper offsets layered on top of base jump pose
  hipDrop: number;
  hipDropVel: number;
  torsoPitch: number;
  torsoPitchVel: number;
  headLagPitch: number;
  headLagPitchVel: number;
  armLag: number;
  armLagVel: number;
  armFlare: number;
  armFlareVel: number;
  microAsym: number;
}

export interface JumpDynamicsInput {
  dt: number;
  inAir: boolean;
  verticalVel: number;
  verticalY: number;
  speed: number;
  leadSide: 1 | -1;
  landRecover01: number;
  landImpact: number;
  mode?: JumpMode;
  windup01?: number;
  landRoll?: boolean;
}

const THIGH_LEN_M = 0.31;
const SHIN_LEN_M = 0.31;

/**
 * Exact hip drop required to keep a planted foot flush on the ground (zero floor clipping)
 * given hip flexion `legZ` (+ forward) and knee flexion `kneeZ` (- backward).
 */
export function exactHipDrop(legZ: number, kneeZ: number): number {
  const drop =
    THIGH_LEN_M * (1 - Math.cos(legZ)) +
    SHIN_LEN_M * (1 - Math.cos(legZ + kneeZ));
  return -clamp(drop, 0, 0.24);
}

export function createJumpDynamicsState(): JumpDynamicsState {
  return {
    initialized: false,
    prevInAir: false,
    prevWindup01: 0,
    prevLandRecover01: 0,
    prevVerticalVel: 0,
    airTimeSec: 0,
    timeSec: 0,
    jumpCount: 0,

    windupBlend01: 0,
    airBlend01: 0,
    landBlend01: 0,
    flightU: 0,
    takeoffDrive01: 0,
    fallTuck01: 0,
    isRolling: false,

    hipDrop: 0,
    hipDropVel: 0,
    torsoPitch: 0,
    torsoPitchVel: 0,
    headLagPitch: 0,
    headLagPitchVel: 0,
    armLag: 0,
    armLagVel: 0,
    armFlare: 0,
    armFlareVel: 0,
    microAsym: 0,
  };
}

export function resetJumpDynamicsState(state: JumpDynamicsState): void {
  state.initialized = false;
  state.prevInAir = false;
  state.prevWindup01 = 0;
  state.prevLandRecover01 = 0;
  state.prevVerticalVel = 0;
  state.airTimeSec = 0;

  state.windupBlend01 = 0;
  state.airBlend01 = 0;
  state.landBlend01 = 0;
  state.flightU = 0;
  state.takeoffDrive01 = 0;
  state.fallTuck01 = 0;
  state.isRolling = false;

  state.hipDrop = 0;
  state.hipDropVel = 0;
  state.torsoPitch = 0;
  state.torsoPitchVel = 0;
  state.headLagPitch = 0;
  state.headLagPitchVel = 0;
  state.armLag = 0;
  state.armLagVel = 0;
  state.armFlare = 0;
  state.armFlareVel = 0;
  state.microAsym = 0;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function stepSpring(
  value: number,
  vel: number,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): [number, number] {
  const force = (target - value) * stiffness - vel * damping;
  const nextVel = vel + force * dt;
  const nextVal = value + nextVel * dt;
  return [nextVal, nextVel];
}

/**
 * Advances the spring-damper jump physics state for one simulation step.
 * Scales seamlessly with slow-mo because callers pass `frameSimDt`.
 */
export function stepJumpDynamics(
  state: JumpDynamicsState,
  input: JumpDynamicsInput
): JumpDynamicsState {
  const rawDt = input.dt;
  if (!(rawDt > 0) || !Number.isFinite(rawDt)) {
    return state;
  }

  const dt = Math.min(rawDt, 0.05);
  const inAir = Boolean(input.inAir);
  const mode: JumpMode = input.mode ?? 'standing';
  const windup01 = Number.isFinite(input.windup01) ? clamp01(input.windup01!) : 0;
  const inWindup = !inAir && windup01 > 0.001;
  const vertVel = Number.isFinite(input.verticalVel) ? input.verticalVel : 0;
  const speed = Number.isFinite(input.speed) && input.speed > 0 ? input.speed : 0;
  const landRecover = Number.isFinite(input.landRecover01) ? clamp01(input.landRecover01) : 0;
  const landImpact = Number.isFinite(input.landImpact) ? clamp01(input.landImpact) : 0;
  const isRolling = !inAir && !inWindup && Boolean(input.landRoll) && landRecover > 0.005;
  state.isRolling = isRolling;

  if (!state.initialized) {
    state.initialized = true;
    state.prevInAir = inAir;
    state.prevWindup01 = windup01;
    state.prevLandRecover01 = landRecover;
    state.prevVerticalVel = vertVel;
  }

  state.timeSec += dt;
  const speedNorm = clamp(speed / 7.8, 0, 1.15);

  const justStartedWindup = inWindup && state.prevWindup01 <= 0.001;
  const justTookOff = inAir && !state.prevInAir;
  const justLanded =
    (!inAir && state.prevInAir) ||
    (!inAir && !inWindup && landRecover > 0.25 && state.prevLandRecover01 < 0.15);

  if (justStartedWindup) {
    // Weighted downward loading kick into the knees & chest anticipation
    state.hipDropVel -= mode === 'standing' ? 0.35 : 0.46;
    if (mode === 'moving') {
      state.torsoPitchVel -= 0.44;
      state.headLagPitchVel += 0.28;
    }
    state.landBlend01 = 0;
  }

  if (justTookOff) {
    const cameFromWindup = state.prevWindup01 > 0.05 || state.windupBlend01 > 0.25;
    state.airTimeSec = 0;
    state.jumpCount += 1;
    state.flightU = smoothstep01((5.8 - vertVel) / 11.6);
    state.takeoffDrive01 = 1;

    // Carry blend straight out of grounded wind-up push-off so liftoff never dips back into gait
    if (cameFromWindup) {
      state.airBlend01 = Math.max(state.airBlend01, 0.78);
    }

    const fwdScale = mode === 'moving' ? 0.5 + 0.5 * speedNorm : 0.16;
    state.hipDropVel += mode === 'standing' ? 0.42 : 0.54;
    state.torsoPitchVel += mode === 'moving' ? 0.34 - 0.18 * fwdScale : -(0.24 + 0.42 * fwdScale);
    state.headLagPitchVel += mode === 'moving' ? -0.18 : 0.22 + 0.34 * fwdScale;
    state.armLagVel -= mode === 'standing' ? 0.35 : 0.48;
    state.windupBlend01 = 0;
    state.landBlend01 = 0;
  }

  if (justLanded) {
    const impactSev = clamp(Math.max(landImpact, Math.abs(state.prevVerticalVel) / 9.5), 0.2, 1.0);
    // Parkour rolls redirect vertical shock cleanly into forward spin instead of downward hip slam
    const rollDamp = isRolling ? 0.15 : 1.0;
    state.hipDropVel -= (0.72 + 1.25 * impactSev) * rollDamp;
    state.torsoPitchVel -= (mode === 'moving' ? 0.95 + 1.25 * impactSev : 0.62 + 0.85 * impactSev) * rollDamp;
    state.headLagPitchVel -= (mode === 'moving' ? 0.55 + 0.72 * impactSev : 0.40 + 0.56 * impactSev) * rollDamp;
    state.armLagVel += (0.48 + 0.58 * impactSev) * rollDamp;
    state.armFlareVel += 0.28 * impactSev * rollDamp;
    state.landBlend01 = Math.max(
      state.landBlend01,
      isRolling ? 1 : clamp01(landRecover * 0.92 + impactSev * 0.2)
    );
    if (isRolling) {
      state.airBlend01 = 0;
      state.windupBlend01 = 0;
    }
    state.takeoffDrive01 = 0;
    state.airTimeSec = 0;
  }

  // Grounded wind-up blend envelope
  if (inWindup) {
    // Standing wind-up already eases from exact idle (0) at windup01=0, so blend immediately.
    // Moving wind-up eases smoothly out of the live walk/jog/sprint stride.
    const wTarget = mode === 'standing' ? 1 : smoothstep01(windup01 / 0.26);
    const wRate = mode === 'standing' ? 38.0 : 28.0;
    state.windupBlend01 += (wTarget - state.windupBlend01) * (1 - Math.exp(-wRate * dt));
    state.airBlend01 *= Math.exp(-24.0 * dt);
    state.landBlend01 *= Math.exp(-22.0 * dt);
    state.takeoffDrive01 *= Math.exp(-16.0 * dt);
  } else {
    state.windupBlend01 *= Math.exp(-26.0 * dt);
    if (state.windupBlend01 < 0.004) state.windupBlend01 = 0;

    // Smooth C1 airborne blend envelope
    const airBlendRate = inAir ? 17.0 : 22.0;
    const airBlendTarget = inAir ? 1 : 0;
    state.airBlend01 += (airBlendTarget - state.airBlend01) * (1 - Math.exp(-airBlendRate * dt));
    if (!inAir && state.airBlend01 < 0.004) state.airBlend01 = 0;

    if (inAir) {
      state.airTimeSec += dt;
      state.takeoffDrive01 *= Math.exp(-8.2 * dt);
      const rawU = smoothstep01((5.8 - vertVel) / 11.6);
      state.flightU += (rawU - state.flightU) * (1 - Math.exp(-14.5 * dt));
      state.landBlend01 *= Math.exp(-18.0 * dt);
    } else {
      state.takeoffDrive01 *= Math.exp(-16.0 * dt);
      // Standing landing holds the full two-foot crouch through recovery;
      // moving landing absorbs the initial catch then smoothly hands off into forward run-out strides.
      const landTarget =
        landRecover > 0.01
          ? isRolling
            ? smoothstep01(landRecover / 0.16)
            : mode === 'moving'
              ? smoothstep01((landRecover - 0.16) / 0.56)
              : smoothstep01(landRecover)
          : 0;
      if (isRolling && landRecover > 0.16) {
        // Engage roll blend on the exact touchdown frame with zero lag
        state.landBlend01 = 1;
        state.airBlend01 = 0;
      } else {
        const landRate = isRolling
          ? 18.0
          : landTarget > state.landBlend01
            ? 26.0
            : mode === 'moving'
              ? 9.5
              : 12.0;
        state.landBlend01 += (landTarget - state.landBlend01) * (1 - Math.exp(-landRate * dt));
        if (landTarget === 0 && state.landBlend01 < 0.004) state.landBlend01 = 0;
      }
    }
  }

  // Deep-fall defensive tuck when dropping fast from elevated ledges/buildings
  const rawFallTuck = inAir ? smoothstep01((-vertVel - 6.2) / 5.5) : 0;
  state.fallTuck01 += (rawFallTuck - state.fallTuck01) * (1 - Math.exp(-9.0 * dt));

  // Subtle organic micro-asymmetry so consecutive jumps never feel stamped
  const asymPhase = state.timeSec * 1.4 + state.jumpCount * 2.13;
  state.microAsym = Math.sin(asymPhase) * 0.6 + Math.cos(asymPhase * 1.7) * 0.4;

  // Vertical spring-damper hip compression & elastic rebound (subtle during wind-up, real on landing)
  const targetHipDrop = inAir ? state.takeoffDrive01 * 0.02 : 0;
  const [nextDrop, nextDropVel] = stepSpring(state.hipDrop, state.hipDropVel, targetHipDrop, 128, 13.0, dt);
  state.hipDrop = clamp(nextDrop, -0.09, 0.045);
  state.hipDropVel = clamp(nextDropVel, -3.0, 3.0);

  // Weighted torso pitch momentum (leans subtly into takeoff, dips forward during landing
  // momentum absorption, then rebounds smoothly upright as braking steps finish)
  const apexWeight = Math.sin(state.flightU * Math.PI);
  const landPitchEnv =
    !inAir && landRecover > 0.01
      ? Math.sin(clamp01(landRecover) * Math.PI * 0.75) * clamp(landImpact, 0.22, 1.0)
      : 0;
  const targetTorsoPitch = isRolling
    ? 0
    : inAir
      ? -(state.takeoffDrive01 * (mode === 'moving' ? 0.06 * (0.45 + 0.55 * speedNorm) : 0.022)) +
        state.fallTuck01 * 0.06
      : -(mode === 'moving' ? 0.14 : 0.07) * landPitchEnv;
  const [nextPitch, nextPitchVel] = stepSpring(
    state.torsoPitch,
    state.torsoPitchVel,
    targetTorsoPitch,
    isRolling ? 140 : 68,
    isRolling ? 19.0 : 10.8,
    dt
  );
  state.torsoPitch = clamp(nextPitch, -0.22, 0.12);
  state.torsoPitchVel = clamp(nextPitchVel, -4.5, 4.5);

  // Secondary head horizon stabilization spring (counter-rotates pitch lag so gaze stays level)
  const targetHeadLag = -state.torsoPitch * 0.72;
  const [nhp, nhpv] = stepSpring(
    state.headLagPitch,
    state.headLagPitchVel,
    targetHeadLag,
    92,
    11.8,
    dt
  );
  state.headLagPitch = clamp(nhp, -0.16, 0.16);
  state.headLagPitchVel = clamp(nhpv, -4.0, 4.0);

  // Lagged arm swing reacting to vertical acceleration changes
  const vertVelDelta = clamp((vertVel - state.prevVerticalVel) / dt, -30, 30);
  const targetArmLag = inAir ? clamp(-vertVelDelta * 0.0045, -0.12, 0.14) : 0;
  const [nal, nalv] = stepSpring(state.armLag, state.armLagVel, targetArmLag, 78, 11.2, dt);
  state.armLag = clamp(nal, -0.16, 0.18);
  state.armLagVel = clamp(nalv, -3.8, 3.8);

  // Subtle outward athletic balance flare peaking around apex float & high-speed drops
  const targetFlare = inAir
    ? clamp(apexWeight * (mode === 'standing' ? 0.11 : 0.13) + state.fallTuck01 * 0.12, 0, 0.22)
    : landRecover * landImpact * 0.08;
  const [naf, nafv] = stepSpring(state.armFlare, state.armFlareVel, targetFlare, 58, 11.0, dt);
  state.armFlare = clamp(naf, 0, 0.22);
  state.armFlareVel = clamp(nafv, -3.2, 3.2);

  state.prevInAir = inAir;
  state.prevWindup01 = windup01;
  state.prevLandRecover01 = landRecover;
  state.prevVerticalVel = vertVel;

  return state;
}

/**
 * Layers secondary spring-damper jump physics (head horizon lag, weighted torso pitch,
 * elastic landing hip rebound, lagged arm swing, and apex balance flare) onto a base jump pose.
 */
export function applyJumpDynamicsToPose(
  pose: CharacterRunPoseOutput,
  state: JumpDynamicsState | undefined
): CharacterRunPoseOutput {
  if (!state || !state.initialized || state.isRolling) return pose;

  const active =
    state.windupBlend01 > 1e-4 ||
    state.airBlend01 > 1e-4 ||
    state.landBlend01 > 1e-4 ||
    Math.abs(state.hipDrop) > 1e-4 ||
    Math.abs(state.torsoPitch) > 1e-4;
  if (!active) return pose;

  // Weighted hip compression & subtle elastic rebound (clamped safely so feet stay flush)
  pose.bodyPosY = clamp(pose.bodyPosY + state.hipDrop, -0.24, 0.05);

  // Torso pitch momentum & horizon-stabilized head lag
  pose.bodyRotZ += state.torsoPitch;
  pose.headRotZ += state.headLagPitch;

  // Subtle organic micro-twist so consecutive jumps feel alive
  const asymYaw = state.microAsym * 0.018 * state.airBlend01;
  pose.bodyRotY += asymYaw;
  pose.headRotY -= asymYaw * 0.65;

  // Lagged arm elevation follow-through & subtle outward balance flare at apex / heavy landing
  pose.armLRotZ += state.armLag;
  pose.armRRotZ += state.armLag * 0.94;
  pose.armLRotX += state.armFlare;
  pose.armRRotX -= state.armFlare;

  return pose;
}

/**
 * Realistic human biomechanics jump & landing pose solver:
 *
 * 1) **Standing two-foot vertical jump (`mode === 'standing'`)**:
 *    - Wind-up (grounded): symmetrical counter-movement squat bending both knees deeply with
 *      exact foot-flush `bodyPosY`, torso hinges forward, both arms swing down & back, then
 *      rapidly extend upward through push-off as arms whip forward/up to create lift.
 *    - Airborne: straight vertical triple-extension launch with soft symmetrical knee tuck at apex
 *      and calm downward reach on descent.
 *    - Landing: symmetrical two-foot catch absorbing impact with bent knees & exact foot-flush hips.
 *
 * 2) **Directional / moving single-foot jump (`mode === 'moving'`)**:
 *    - Wind-up (grounded): quick single-foot plant & knee load on the stance leg (foot pinned flush
 *      via `exactHipDrop`), free knee drives forward, true contralateral arm opposition, and
 *      correct contralateral torso yaw (`bodyRotY = -leadSide * ...`).
 *    - Airborne: authentic running/parkour single-leg push-off (plant leg extends straight back,
 *      drive knee punches forward, opposite arm swings forward & same-side arm back — NO double-arm
 *      Superman thrust), compact apex trail-leg curl, heel-first lead reach on descent.
 *    - Landing: staggered stride-through knee absorption carrying momentum forward.
 *
 * CharacterRig local axes: +X forward, +Y up, +Z right (-Z left).
 * Right-hand rule around +Y: `bodyRotY > 0` rotates right shoulder forward & left shoulder back.
 */
export function computeCharacterJumpPoseInPlace(
  input: CharacterJumpPoseInput,
  out: CharacterRunPoseOutput
): CharacterRunPoseOutput {
  const mode: JumpMode = input.mode ?? (input.speed >= 1.6 ? 'moving' : 'standing');
  const windup01 = input.windup01 !== undefined ? clamp01(input.windup01) : 0;
  const spdFactor = clamp(input.speed / 7.5, 0.35, 1.15);
  const rightLeads = input.leadSide > 0;
  out.bodyPosX = 0;
  const landCrouch =
    input.landRecover01 > 0
      ? Math.pow(clamp01(input.landRecover01), 0.65) * clamp(input.landImpact, 0.18, 1.0)
      : 0;

  // =========================================================================
  // 0) AGILE PARKOUR DIAGONAL SHOULDER ROLL (high falls & moving drops)
  // =========================================================================
  if (input.landRoll && input.landRecover01 > 0.001 && input.verticalY <= 0.05) {
    const t = 1 - clamp01(input.landRecover01); // 0 touchdown -> 1 sprint exit
    const rollSide = input.landRollSide ?? input.leadSide;
    const rollRightLeads = rollSide > 0;

    // Launch straight into the roll at touchdown (zero dead pause!) carrying fall momentum
    // smoothly into the shoulder roll, then opening cleanly into sprint exit (0.78..1.0).
    const spinU = clamp01(t / 0.80);
    const spinEaseOut = 1 - (1 - spinU) * (1 - spinU);
    const spinEase = 0.55 * spinU + 0.45 * spinEaseOut;
    const theta = -spinEase * Math.PI * 2; // negative Z rotates torso cleanly forward

    const tuckEnv = Math.sin(clamp01(t / 0.84) * Math.PI);
    const exitStand = smoothstep01((t - 0.78) / 0.22);
    const spinSin = Math.sin(spinU * Math.PI);
    // Gentle diagonal lead kept small so Euler 'XYZ' never twists the inverted body crooked
    const diagEnv = Math.sin(clamp01(t / 0.90) * Math.PI);

    // Legs: bend low on catch -> pull knees tight against chest -> open into staggered sprint stride
    const leadLeg = lerp(0.62, 1.62, tuckEnv) * (1 - exitStand) + 0.36 * exitStand * (1 - t);
    const leadKnee = lerp(-1.22, -2.26, tuckEnv) * (1 - exitStand) - 0.44 * exitStand * (1 - t);
    const trailLeg = lerp(-0.14, 1.54, tuckEnv) * (1 - exitStand) - 0.14 * exitStand * (1 - t);
    const trailKnee = lerp(-0.48, -2.18, tuckEnv) * (1 - exitStand) - 0.34 * exitStand * (1 - t);

    // Exact rigid-body center-of-mass pivot math (headPivot=1.24, skull top≈1.61, tucked chin top≈1.49):
    // Rotating around local COM (0, cy, 0) cancels the feet-pivot whip via bodyPosX = cy*sin(theta)
    // and keeps the skull crown strictly >= +0.06 m above pavement across ALL angles 0..-2*PI.
    const cy = 0.88;
    const entryDrop = exactHipDrop(Math.max(0, leadLeg), leadKnee) * (1 - spinSin);
    const comY = cy + entryDrop - 0.16 * spinSin;
    out.bodyPosX = cy * Math.sin(theta);
    out.bodyPosY = comY - cy * Math.cos(theta);

    // Subtle shoulder-first diagonal roll bias
    out.bodyRotX = rollSide * 0.08 * diagEnv;
    out.bodyRotY = rollSide * 0.16 * diagEnv;
    out.bodyRotZ = theta;
    out.headRotX = -rollSide * 0.08 * diagEnv;
    out.headRotY = -rollSide * 0.14 * diagEnv;
    // Immediate chin tuck on contact so head stays compact and never drags on concrete
    out.headRotZ = -0.22 * (1 - exitStand) - 0.60 * tuckEnv;

    // Arms: low forward reach to guide the shoulder in (never above ears!) -> compact chest tuck -> sprint drive
    const reachDown = Math.sin(clamp01(t / 0.24) * Math.PI) * 0.30;
    const leadArmZ = lerp(0.55 + reachDown, 1.04, tuckEnv) * (1 - exitStand * 0.80);
    const trailArmZ = lerp(0.32 + reachDown * 0.5, 0.88, tuckEnv) * (1 - exitStand * 0.80);
    const leadElbowZ = lerp(0.74, 1.66, tuckEnv) * (1 - exitStand * 0.65);
    const trailElbowZ = lerp(0.68, 1.56, tuckEnv) * (1 - exitStand * 0.65);
    const armFlare = 0.14 + 0.06 * diagEnv;

    out.legLRotX = 0;
    out.legRRotX = 0;
    out.legLRotZ = rollRightLeads ? trailLeg : leadLeg;
    out.legRRotZ = rollRightLeads ? leadLeg : trailLeg;
    out.kneeLRotX = 0;
    out.kneeRRotX = 0;
    out.kneeLRotZ = rollRightLeads ? trailKnee : leadKnee;
    out.kneeRRotZ = rollRightLeads ? leadKnee : trailKnee;

    out.armLRotX = armFlare;
    out.armRRotX = -armFlare;
    out.armLRotZ = rollRightLeads ? trailArmZ : leadArmZ;
    out.armRRotZ = rollRightLeads ? leadArmZ : trailArmZ;
    out.elbowLRotY = -0.18 * tuckEnv;
    out.elbowRRotY = 0.18 * tuckEnv;
    out.elbowLRotZ = rollRightLeads ? trailElbowZ : leadElbowZ;
    out.elbowRRotZ = rollRightLeads ? leadElbowZ : trailElbowZ;
    return out;
  }

  // =========================================================================
  // 1) STANDING TWO-FOOT VERTICAL JUMP
  // =========================================================================
  if (mode === 'standing') {
    // 1a. Grounded counter-movement squat -> explosive extension push-off
    if (windup01 > 0.001 && input.verticalY <= 0.01) {
      const load = Math.sin(clamp01(windup01 / 0.72) * Math.PI * 0.5);
      const push = smoothstep01((windup01 - 0.68) / 0.32);

      const legZ = lerp(0.68 * load, 0.06, push);
      const kneeZ = lerp(-1.36 * load, -0.10, push);
      const hipY = exactHipDrop(legZ, kneeZ);

      const torsoZ = lerp(-0.36 * load, -0.09, push);
      const armZ = lerp(-0.62 * load, 0.78, push);
      const elbowZ = lerp(0.36 * load, 0.54, push);
      const armFlare = 0.06 * load * (1 - push * 0.5);

      out.bodyPosY = hipY;
      out.bodyRotX = 0;
      out.bodyRotY = 0;
      out.bodyRotZ = torsoZ;
      out.headRotX = 0;
      out.headRotY = 0;
      out.headRotZ = -torsoZ * 0.78;
      out.legLRotX = 0;
      out.legLRotZ = legZ;
      out.legRRotX = 0;
      out.legRRotZ = legZ;
      out.kneeLRotX = 0;
      out.kneeLRotZ = kneeZ;
      out.kneeRRotX = 0;
      out.kneeRRotZ = kneeZ;
      out.armLRotX = armFlare;
      out.armLRotZ = armZ;
      out.armRRotX = -armFlare;
      out.armRRotZ = armZ;
      out.elbowLRotY = -0.06 * push;
      out.elbowLRotZ = elbowZ;
      out.elbowRRotY = 0.06 * push;
      out.elbowRRotZ = elbowZ;
      return out;
    }

    // 1b. Grounded symmetrical two-foot landing absorption crouch
    if (landCrouch > 0.001) {
      const landLeg = (0.58 + 0.12 * clamp01(input.landImpact)) * landCrouch;
      const landKnee = -landLeg * 2.0; // exact foot-pinning geometry (-2 * thigh)
      const hipY = exactHipDrop(landLeg, landKnee);
      const torsoZ = -(0.24 + 0.06 * clamp01(input.landImpact)) * landCrouch;
      const armZ = 0.42 * landCrouch;
      const elbowZ = 0.88 * landCrouch;
      const flare = 0.08 * landCrouch;

      out.bodyPosY = hipY;
      out.bodyRotX = 0;
      out.bodyRotY = 0;
      out.bodyRotZ = torsoZ;
      out.headRotX = 0;
      out.headRotY = 0;
      out.headRotZ = -torsoZ * 0.76;
      out.legLRotX = 0;
      out.legLRotZ = landLeg;
      out.legRRotX = 0;
      out.legRRotZ = landLeg;
      out.kneeLRotX = 0;
      out.kneeLRotZ = landKnee;
      out.kneeRRotX = 0;
      out.kneeRRotZ = landKnee;
      out.armLRotX = flare;
      out.armLRotZ = armZ;
      out.armRRotX = -flare;
      out.armRRotZ = armZ;
      out.elbowLRotY = -0.10 * landCrouch;
      out.elbowLRotZ = elbowZ;
      out.elbowRRotY = 0.10 * landCrouch;
      out.elbowRRotZ = elbowZ;
      return out;
    }

    // 1c. Symmetrical vertical airborne flight (triple extension -> soft apex tuck -> descent reach)
    const u = smoothstep01((5.75 - input.verticalVel) / 11.5);
    const launchW = 1 - smoothstep01(u / 0.52);
    const descentW = smoothstep01((u - 0.44) / 0.52);
    const apexW = Math.max(0, 1 - launchW - descentW);
    const deepFallTuck = smoothstep01((-input.verticalVel - 6.2) / 5.5);

    const legZ = launchW * 0.05 + apexW * 0.30 + descentW * 0.18 + deepFallTuck * 0.18;
    const kneeZ = -(launchW * 0.14 + apexW * 0.62 + descentW * 0.32 + deepFallTuck * 0.38);

    // Arms follow through upward from push-off, soften near chest at apex, open slightly on descent
    const armZ = launchW * 0.90 + apexW * 0.42 + descentW * 0.28;
    const elbowZ = launchW * 0.56 + apexW * 0.98 + descentW * 0.86 + deepFallTuck * 0.32;
    const armFlare = launchW * 0.06 + apexW * 0.14 + descentW * 0.16 + deepFallTuck * 0.08;
    const torsoZ = -(launchW * 0.09 + apexW * 0.05 + descentW * 0.08) + deepFallTuck * 0.04;

    out.bodyPosY = apexW * 0.02;
    out.bodyRotX = 0;
    out.bodyRotY = 0;
    out.bodyRotZ = torsoZ;
    out.headRotX = 0;
    out.headRotY = 0;
    out.headRotZ = -torsoZ * 0.78;
    out.legLRotX = 0;
    out.legLRotZ = legZ;
    out.legRRotX = 0;
    out.legRRotZ = legZ;
    out.kneeLRotX = 0;
    out.kneeLRotZ = kneeZ;
    out.kneeRRotX = 0;
    out.kneeRRotZ = kneeZ;
    out.armLRotX = armFlare;
    out.armLRotZ = armZ;
    out.armRRotX = -armFlare;
    out.armRRotZ = armZ;
    out.elbowLRotY = -(0.06 + 0.08 * deepFallTuck);
    out.elbowLRotZ = elbowZ;
    out.elbowRRotY = 0.06 + 0.08 * deepFallTuck;
    out.elbowRRotZ = elbowZ;
    return out;
  }

  // =========================================================================
  // 2) DIRECTIONAL / MOVING SINGLE-FOOT JUMP
  // =========================================================================

  // 2a. Grounded single-foot plant & absorb -> explosive rear-to-front drive & toe-off
  if (windup01 > 0.001 && input.verticalY <= 0.01) {
    // Load (0 -> 0.62): forward stance foot plants firmly and bends deeply (~58°) to load energy
    // while the free leg swings through from behind.
    // Push (0.58 -> 1.0): plant leg drives cleanly back and lifts off.
    const swingT = smoothstep01(windup01 / 0.62);
    const loadBell = Math.sin(clamp01(windup01 / 0.62) * Math.PI * 0.5);
    const push = smoothstep01((windup01 - 0.58) / 0.42);

    // Plant leg: knee tracks forward over the planted foot (+0.48) with a pronounced bend (-1.02 rad ≈ 58°)
    // keeping foot pinned nearly dead-center under the hip, then pushes back (-0.38) lifting smoothly (-0.42)
    const plantLoadLeg = lerp(0.42, 0.48, swingT);
    const plantLegZ = lerp(plantLoadLeg, -0.38, push);
    const plantKneeZ = lerp(-0.22 - 0.80 * loadBell, -0.42, push);

    // Free / landing leg: starts BEHIND the hip (-0.44) matching sprint stride, sweeps under body (+0.08),
    // then lifts smoothly forward (+0.66) with a deeper bent knee (-1.02)
    const driveLoadLeg = lerp(-0.44, 0.08, swingT);
    const driveLegZ = lerp(driveLoadLeg, 0.66, push);
    const driveKneeZ = lerp(-1.04, -1.02, push);

    // Foot-flush hip drop on the plant leg (~8cm deep), rising crisply as the leg extends into takeoff
    const loadHipY = exactHipDrop(plantLegZ, plantKneeZ);
    const hipY = lerp(loadHipY, 0, push);

    // Natural weighty contralateral arm opposition driving clearly forward and up
    const oppLoadArm = lerp(-0.52, -0.14, swingT);
    const sameLoadArm = lerp(0.44, 0.12, swingT);
    const oppArmZ = lerp(oppLoadArm, 0.86, push);
    const sameArmZ = lerp(sameLoadArm, -0.38, push);

    // Athletic elbows opening outward into side balance as the character pushes off
    const oppElbowZ = lerp(1.04, 1.12, push);
    const sameElbowZ = lerp(1.08, 0.94, push);
    const oppFlare = lerp(0.16, 0.24, push);
    const sameFlare = lerp(0.08, 0.36, push);
    const oppForearmIn = lerp(0.0, 0.08, push);
    const sameForearmIn = lerp(0.10, 0.0, push);

    // Torso dips forward over the deeply loaded plant knee, then lifts upright at push-off
    const loadTorsoZ = -(0.12 + 0.03 * spdFactor) - 0.13 * loadBell;
    const torsoZ = lerp(loadTorsoZ, -(0.13 + 0.04 * spdFactor), push);
    // Subtle lateral weight shift onto the supporting plant leg during load
    const torsoX = -input.leadSide * 0.07 * loadBell * (1 - push);
    // Smooth yaw untwist from sprint (same-side shoulder ahead when plant leg is forward)
    // across neutral into contralateral jump twist (opposite shoulder ahead at push-off!)
    const torsoY = input.leadSide * lerp(0.16, -0.12, smoothstep01(windup01));

    out.bodyPosY = hipY;
    out.bodyRotX = torsoX;
    out.bodyRotY = torsoY;
    out.bodyRotZ = torsoZ;
    out.headRotX = -torsoX * 0.65;
    out.headRotY = -torsoY * 0.72;
    out.headRotZ = -torsoZ * 0.78;

    out.legLRotX = 0;
    out.legRRotX = 0;
    out.legLRotZ = rightLeads ? plantLegZ : driveLegZ;
    out.legRRotZ = rightLeads ? driveLegZ : plantLegZ;
    out.kneeLRotX = 0;
    out.kneeRRotX = 0;
    out.kneeLRotZ = rightLeads ? plantKneeZ : driveKneeZ;
    out.kneeRRotZ = rightLeads ? driveKneeZ : plantKneeZ;

    // Opposite arm of drive leg: left arm when rightLeads, right arm when left leads
    out.armLRotX = rightLeads ? oppFlare : sameFlare;
    out.armRRotX = rightLeads ? -sameFlare : -oppFlare;
    out.armLRotZ = rightLeads ? oppArmZ : sameArmZ;
    out.armRRotZ = rightLeads ? sameArmZ : oppArmZ;
    out.elbowLRotY = rightLeads ? -oppForearmIn : -sameForearmIn;
    out.elbowRRotY = rightLeads ? sameForearmIn : oppForearmIn;
    out.elbowLRotZ = rightLeads ? oppElbowZ : sameElbowZ;
    out.elbowRRotZ = rightLeads ? sameElbowZ : oppElbowZ;
    return out;
  }

  // 2b. Grounded staggered stride-through landing recovery (lands cleanly on the forward leg first)
  if (landCrouch > 0.001) {
    const impactSev = clamp01(input.landImpact);
    const leadLeg = (0.42 + 0.12 * impactSev) * landCrouch;
    const leadKnee = -leadLeg * 2.0; // pins catching foot flush on pavement
    const trailLeg = -0.20 * landCrouch;
    const trailKnee = -(0.46 + 0.12 * impactSev) * landCrouch;
    const hipY = exactHipDrop(leadLeg, leadKnee);

    const torsoZ = -(0.22 + 0.08 * impactSev) * landCrouch;
    const torsoY = -input.leadSide * (0.14 + 0.05 * impactSev) * landCrouch;
    // Slight lean over the catching leg (+X right-hand rule tilts upper body toward +Z right)
    const torsoX = input.leadSide * (0.055 + 0.025 * impactSev) * landCrouch;
    const oppArmZ = 0.44 * landCrouch;
    const sameArmZ = -0.24 * landCrouch;

    out.bodyPosY = hipY;
    out.bodyRotX = torsoX;
    out.bodyRotY = torsoY;
    out.bodyRotZ = torsoZ;
    out.headRotX = -torsoX * 0.65;
    out.headRotY = -torsoY * 0.72;
    out.headRotZ = -torsoZ * 0.74;

    out.legLRotX = 0;
    out.legRRotX = 0;
    out.legLRotZ = rightLeads ? trailLeg : leadLeg;
    out.legRRotZ = rightLeads ? leadLeg : trailLeg;
    out.kneeLRotX = 0;
    out.kneeRRotX = 0;
    out.kneeLRotZ = rightLeads ? trailKnee : leadKnee;
    out.kneeRRotZ = rightLeads ? leadKnee : trailKnee;

    out.armLRotX = 0.08 * landCrouch;
    out.armRRotX = -0.08 * landCrouch;
    out.armLRotZ = rightLeads ? oppArmZ : sameArmZ;
    out.armRRotZ = rightLeads ? sameArmZ : oppArmZ;
    out.elbowLRotY = rightLeads ? -0.12 * landCrouch : -0.04 * landCrouch;
    out.elbowRRotY = rightLeads ? 0.04 * landCrouch : 0.12 * landCrouch;
    out.elbowLRotZ = (rightLeads ? 1.10 : 0.94) * landCrouch;
    out.elbowRRotZ = (rightLeads ? 0.94 : 1.10) * landCrouch;
    return out;
  }

  // 2c. Airborne single-foot leap (GTA V style):
  // - Push-off (trail) leg lifts lightly with a relaxed knee bend and stays trailing behind
  // - Lead (landing) leg lifts forward bent at launch, then smoothly opens down and ahead
  //   so it clearly hits the ground first when the jump finishes
  const u = smoothstep01((6.4 - input.verticalVel) / 12.8);
  const launchW = 1 - smoothstep01(u / 0.48);
  const descentW = smoothstep01((u - 0.44) / 0.52);
  const apexW = Math.max(0, 1 - launchW - descentW);
  const deepFallTuck = smoothstep01((-input.verticalVel - 6.2) / 5.5);

  const driveLegZ =
    launchW * (0.64 + 0.06 * spdFactor) +
    apexW * 0.60 +
    descentW * 0.40 +
    deepFallTuck * 0.16;
  const driveKneeZ =
    -(launchW * 1.04 + apexW * 0.96 + descentW * 0.28 + deepFallTuck * 0.46);

  const trailLegZ =
    launchW * -(0.38 + 0.04 * spdFactor) +
    apexW * -0.20 +
    descentW * -0.22 +
    deepFallTuck * 0.20;
  const trailKneeZ =
    -(launchW * 0.44 + apexW * 0.98 + descentW * 0.78 + deepFallTuck * 0.40);

  // Dynamic profile silhouette: opposite arm leads slightly forward while both stay open to the sides
  const oppArmZ =
    launchW * (0.84 + 0.06 * spdFactor) +
    apexW * 0.72 +
    descentW * 0.44;
  const sameArmZ =
    launchW * -(0.38 + 0.04 * spdFactor) +
    apexW * -0.18 +
    descentW * 0.02;
  // Arms open smoothly outward to the sides for natural mid-air balance (avoiding a stiff T-pose)
  const oppElbowZ =
    launchW * 1.12 + apexW * 0.86 + descentW * 0.74 + deepFallTuck * 0.34;
  const sameElbowZ =
    launchW * 0.94 + apexW * 0.78 + descentW * 0.70 + deepFallTuck * 0.34;
  const oppFlare = launchW * 0.24 + apexW * 0.42 + descentW * 0.34 + deepFallTuck * 0.14;
  const sameFlare = launchW * 0.36 + apexW * 0.46 + descentW * 0.38 + deepFallTuck * 0.14;
  const oppForearmIn = launchW * 0.08 + apexW * 0.04 + descentW * 0.04 + deepFallTuck * 0.08;
  const sameForearmIn = launchW * 0.0 + apexW * 0.04 + descentW * 0.04 + deepFallTuck * 0.08;

  const torsoZ =
    -(launchW * (0.13 + 0.04 * spdFactor) + apexW * 0.09 + descentW * 0.07) +
    deepFallTuck * 0.04;
  // Correct contralateral torso yaw: left leg drives (-1) -> right shoulder rotates forward (+bodyRotY)
  const torsoY = -input.leadSide * (launchW * 0.12 + apexW * 0.05 + descentW * 0.02);

  out.bodyPosY = apexW * 0.022;
  out.bodyRotX = 0;
  out.bodyRotY = torsoY;
  out.bodyRotZ = torsoZ;
  out.headRotX = 0;
  out.headRotY = -torsoY * 0.72;
  out.headRotZ = -torsoZ * 0.78;

  out.legLRotX = 0;
  out.legRRotX = 0;
  out.legLRotZ = rightLeads ? trailLegZ : driveLegZ;
  out.legRRotZ = rightLeads ? driveLegZ : trailLegZ;
  out.kneeLRotX = 0;
  out.kneeRRotX = 0;
  out.kneeLRotZ = rightLeads ? trailKneeZ : driveKneeZ;
  out.kneeRRotZ = rightLeads ? driveKneeZ : trailKneeZ;

  out.armLRotX = rightLeads ? oppFlare : sameFlare;
  out.armRRotX = rightLeads ? -sameFlare : -oppFlare;
  out.armLRotZ = rightLeads ? oppArmZ : sameArmZ;
  out.armRRotZ = rightLeads ? sameArmZ : oppArmZ;
  out.elbowLRotY = rightLeads ? -oppForearmIn : -sameForearmIn;
  out.elbowRRotY = rightLeads ? sameForearmIn : oppForearmIn;
  out.elbowLRotZ = rightLeads ? oppElbowZ : sameElbowZ;
  out.elbowRRotZ = rightLeads ? sameElbowZ : oppElbowZ;

  return out;
}
