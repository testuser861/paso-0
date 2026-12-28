import {
  latToZ,
  lngToX,
  metersXZToLatLng,
  projectToSidewalkXZ,
} from './geo';
import { normalizeAngle, pushPointOutOfWorld, triggerCrimeAlert } from './vehicleQueries';
import { triggerRagdoll } from './ragdollPhysics';
import type { Pedestrian, PlayerState, Vehicle } from './types';
import { DRIVER_DOOR_PULL_DELAY_SEC } from './vehiclePanelDamage';
import {
  computeMotoPickupLiftEase,
  computeMotoPickupStandLat,
  getMotoGripSpecs,
} from './motoPickupIK';
import { spawnPoliceMotoPassengerDismount } from './policeCrew';

export type BoardingSide = -1 | 1;
export type MotoPickupMode = 'none' | 'pull' | 'push';

export type HijackPhase =
  | 'approach'
  | 'force_door'
  | 'open_door'
  | 'pull_driver'
  | 'enter_seat'
  | 'close_door'
  | 'moto_pickup_pull'
  | 'moto_pickup_push'
  | 'moto_mount';

export type HijackPoseKind =
  | 'walk'
  | 'force_door'
  | 'open_door'
  | 'pull_driver'
  | 'enter_seat'
  | 'moto_pickup_pull'
  | 'moto_pickup_push'
  | 'moto_mount';

export interface EjectedDriverVisual {
  active: boolean;
  x: number;
  z: number;
  heading: number;
  pitchRad: number;
  flailPhase: number;
  role: 'citizen' | 'police';
  shirtColor: string;
  hairColor: string;
  wearsPoliceHelmet?: boolean;
}

export interface HijackSequenceState {
  vehicleId: string;
  hadDriver: boolean;
  hadDeadDriver?: boolean;
  isMoto: boolean;
  boardingSide: BoardingSide;
  motoPickupMode: MotoPickupMode;
  startFallAngle: number;
  phase: HijackPhase;
  elapsed: number;
  phaseElapsed: number;
  startX: number;
  startZ: number;
  startHeading: number;
  driverRole: 'citizen' | 'police';
  driverShirtColor: string;
  driverHairColor: string;
  ejectedSpawned: boolean;
  wantedApplied: boolean;
  doorSoundStep: number;
  pose: HijackPoseKind;
  posePhase01: number;
  playerAttachedToSeat: boolean;
  ejectedDriver: EjectedDriverVisual | null;
  skipApproach?: boolean;
  shouldForceDoor: boolean;
  startDoorAngle: number;
}

export interface HijackCallbacks {
  onDoorForce?: (v: Vehicle, yankIndex: number) => void;
  onDoorOpen?: (v: Vehicle, forced: boolean) => void;
  onDoorClose?: (v: Vehicle) => void;
  onOwnerEjected?: (v: Vehicle, ped: Pedestrian) => void;
  onComplete?: (v: Vehicle, hadDriver: boolean) => void;
}

const DRIVER_SHIRTS = ['#334155', '#0284c7', '#b45309', '#475569', '#0f766e'];
const DRIVER_HAIRS = ['#111827', '#3f2e21', '#27272a'];
const EJECT_QUOTES = [
  '¡Ey, ese carro es mío!',
  '¡Auxilio, me bajaron del carro!',
  '¡Ladrón! ¡Policía!',
];
const POLICE_EJECT_QUOTES = [
  '¡Alto ahí! ¡Está robando una patrulla!',
  '¡Central, sujeto robando vehículo oficial!',
];

let ejectedPedCounter = 1;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function lerpAngle(a: number, b: number, t: number): number {
  return normalizeAngle(a + normalizeAngle(b - a) * Math.max(0, Math.min(1, t)));
}

export function getVehicleSideAnchors(v: Vehicle, side: BoardingSide = -1) {
  const vx = lngToX(v.lng);
  const vz = latToZ(v.lat);
  const fwdX = Math.cos(v.heading);
  const fwdZ = Math.sin(v.heading);
  // Vehicle local -Z is the left/driver side; +Z is the right side
  const leftX = Math.sin(v.heading);
  const leftZ = -Math.cos(v.heading);
  const isMoto = v.kind === 'moto' || v.kind === 'police_moto';
  const effectiveSide: BoardingSide = isMoto ? side : -1;
  // side = -1 -> +left (vehicle left flank); side = +1 -> -left (vehicle right flank)
  const outDirX = effectiveSide === -1 ? leftX : -leftX;
  const outDirZ = effectiveSide === -1 ? leftZ : -leftZ;

  const seatLocalX = isMoto
    ? -0.18
    : v.kind === 'bus'
    ? 2.75
    : v.kind === 'police'
    ? 0.06
    : v.kind === 'suv'
    ? -0.08
    : -0.14;
  const standLocalX = isMoto
    ? -0.18
    : v.kind === 'bus'
    ? 2.55
    : v.kind === 'police'
    ? 0.08
    : v.kind === 'suv'
    ? -0.06
    : -0.1;
  const standLat = isMoto ? 0.88 : v.widthM * 0.5 + 0.72;
  const seatLat = isMoto
    ? 0
    : v.kind === 'bus'
    ? 0.56
    : v.kind === 'police'
    ? 0.39
    : v.kind === 'suv'
    ? 0.38
    : v.kind === 'zapatico'
    ? 0.30
    : 0.36;

  return {
    vx,
    vz,
    fwdX,
    fwdZ,
    leftX,
    leftZ,
    outDirX,
    outDirZ,
    side: effectiveSide,
    standX: vx + fwdX * standLocalX + outDirX * standLat,
    standZ: vz + fwdZ * standLocalX + outDirZ * standLat,
    seatX: vx + fwdX * seatLocalX + leftX * seatLat,
    seatZ: vz + fwdZ * seatLocalX + leftZ * seatLat,
    seatLat,
    standLat,
    faceDoorHeading: Math.atan2(-outDirZ, -outDirX),
  };
}

export function getVehicleAnchors(v: Vehicle) {
  return getVehicleSideAnchors(v, -1);
}

/**
 * Returns the exact standing anchor next to a fallen motorcycle for a given `fallAngle`
 * so the player never clips inside the fallen hull (PUSH) and stands within real arm reach (PULL).
 */
export function getMotoPickupStandAnchors(
  v: Vehicle,
  side: BoardingSide,
  fallAngle?: number
) {
  const base = getVehicleSideAnchors(v, side);
  const mode = getMotoPickupMode(v, side);
  if (mode === 'none' && fallAngle === undefined) return base;
  const effMode = mode === 'none' ? 'pull' : mode;
  const effFallAngle =
    fallAngle !== undefined
      ? fallAngle
      : Math.abs(v.fallAngle ?? 0) > 0.01
      ? v.fallAngle!
      : v.fallSide === -1
      ? -1.24
      : 1.24;
  const sp = getMotoGripSpecs(v.kind);
  const standLat = computeMotoPickupStandLat(v.kind, effFallAngle, side, effMode);
  return {
    ...base,
    standLat,
    standX: base.vx + base.fwdX * sp.standLocalX + base.outDirX * standLat,
    standZ: base.vz + base.fwdZ * sp.standLocalX + base.outDirZ * standLat,
  };
}

/**
 * Returns the closest motorcycle boarding flank (-1 left, +1 right) relative to world (px, pz).
 */
export function getClosestMotoBoardingSide(
  playerX: number,
  playerZ: number,
  v: Vehicle
): BoardingSide {
  const left = getVehicleSideAnchors(v, -1);
  const right = getVehicleSideAnchors(v, 1);
  const dLeftSq = (playerX - left.standX) ** 2 + (playerZ - left.standZ) ** 2;
  const dRightSq = (playerX - right.standX) ** 2 + (playerZ - right.standZ) ** 2;
  return dRightSq + 1e-4 < dLeftSq ? 1 : -1;
}

/**
 * Determines whether picking up a fallen motorcycle from `boardingSide` pulls it up
 * (standing on the sky-facing high side) or pushes it up (standing on the grounded low side).
 * In Three.js right-handed vehicle coords (+X fwd, +Y up, +Z right), fallAngle > 0 leans right (+1).
 */
export function getMotoPickupMode(v: Vehicle, boardingSide: BoardingSide): MotoPickupMode {
  if (!v.fallen) return 'none';
  const fallenSide: BoardingSide =
    v.fallSide !== undefined
      ? v.fallSide
      : (v.fallAngle ?? 0) < 0
      ? -1
      : 1;
  return boardingSide === fallenSide ? 'push' : 'pull';
}

export function startHijackSequence(
  player: PlayerState,
  vehicle: Vehicle,
  rng: () => number = Math.random,
  opts?: { skipApproach?: boolean; boardingSide?: BoardingSide }
): HijackSequenceState | null {
  if (
    vehicle.hp <= 0 ||
    vehicle.onFire ||
    vehicle.exploded ||
    vehicle.waterDamaged ||
    player.hp <= 0 ||
    player.vehicleId !== null ||
    (player.ragdoll && player.ragdoll.phase !== 'none') ||
    (player.euphoria && player.euphoria.phase !== 'none') ||
    (player.knockTimer ?? 0) > 0
  ) {
    return null;
  }
  const hadDriver = vehicle.occupiedBy === 'npc';
  const isMoto = (vehicle.kind === 'moto' || vehicle.kind === 'police_moto');
  const hadDeadDriver = !hadDriver && Boolean(vehicle.driverDead) && !isMoto;
  const driverRole: 'citizen' | 'police' = (vehicle.kind === 'police' || vehicle.kind === 'police_moto') ? 'police' : 'citizen';
  const startDoorAngle = isMoto ? 0 : Math.max(0, vehicle.doorOpenAngle ?? 0);
  const doorAlreadyOpen = !isMoto && (Boolean(vehicle.leftDoorUnlatched) || startDoorAngle > 0.08);
  // force_door ONLY plays on a car that spawned parked/empty and was never occupied or unlocked
  const shouldForceDoor =
    !isMoto &&
    !hadDriver &&
    !hadDeadDriver &&
    !doorAlreadyOpen &&
    !vehicle.wasEverOccupied &&
    vehicle.doorLocked !== false;

  // Immediately brake target vehicle so an intercepted car halts smoothly beside player
  vehicle.coastingDriverless = false;
  vehicle.motoUnbalanced = false;
  vehicle.speed *= 0.25;
  vehicle.lateralSpeed = 0;
  vehicle.yawVel = 0;
  vehicle.impactStunTimer = 0;
  vehicle.aiRecovering = false;
  vehicle.aiRecoveryRouteIds = undefined;
  vehicle.aiRecoveryReplanTimer = 0;
  vehicle.aiRecoveryGoalPrevNodeId = undefined;
  vehicle.aiRecoveryGoalTargetNodeId = undefined;
  vehicle.aiNeedsRecoveryAfterStun = false;
  vehicle.aiPanicTimer = 0;
  vehicle.driftLockDir = 0;
  vehicle.driftHoldBeta = 0;
  vehicle.driftArcAssist = 0;
  vehicle.braking = true;
  vehicle.aiWaitTimer = 99;
  if (!isMoto && !doorAlreadyOpen) {
    vehicle.doorOpenAngle = 0;
  }

  const startX = lngToX(player.lng);
  const startZ = latToZ(player.lat);
  const boardingSide: BoardingSide = isMoto
    ? (opts?.boardingSide ?? getClosestMotoBoardingSide(startX, startZ, vehicle))
    : -1;
  const motoPickupMode: MotoPickupMode = isMoto ? getMotoPickupMode(vehicle, boardingSide) : 'none';
  const startFallAngle =
    isMoto && vehicle.fallen
      ? Math.abs(vehicle.fallAngle ?? 0) > 0.01
        ? vehicle.fallAngle!
        : vehicle.fallSide === -1
        ? -1.24
        : 1.24
      : 0;
  const initialMotoPhase: HijackPhase = hadDriver
    ? 'pull_driver'
    : motoPickupMode === 'pull'
    ? 'moto_pickup_pull'
    : motoPickupMode === 'push'
    ? 'moto_pickup_push'
    : 'moto_mount';

  return {
    vehicleId: vehicle.id,
    hadDriver,
    hadDeadDriver,
    isMoto,
    boardingSide,
    motoPickupMode,
    startFallAngle,
    phase: opts?.skipApproach
      ? isMoto
        ? initialMotoPhase
        : hadDriver || hadDeadDriver
        ? startDoorAngle >= 0.85
          ? 'pull_driver'
          : 'open_door'
        : shouldForceDoor
        ? 'force_door'
        : startDoorAngle >= 0.85
        ? 'enter_seat'
        : 'open_door'
      : 'approach',
    elapsed: 0,
    phaseElapsed: 0,
    startX,
    startZ,
    startHeading: player.heading,
    driverRole,
    driverShirtColor:
      driverRole === 'police'
        ? '#15803d'
        : DRIVER_SHIRTS[Math.floor(rng() * DRIVER_SHIRTS.length)],
    driverHairColor: DRIVER_HAIRS[Math.floor(rng() * DRIVER_HAIRS.length)],
    ejectedSpawned: false,
    wantedApplied: false,
    doorSoundStep: doorAlreadyOpen && startDoorAngle >= 0.85 ? 1 : 0,
    pose: opts?.skipApproach
      ? isMoto
        ? initialMotoPhase
        : hadDriver || hadDeadDriver
        ? startDoorAngle >= 0.85
          ? 'pull_driver'
          : 'open_door'
        : shouldForceDoor
        ? 'force_door'
        : startDoorAngle >= 0.85
        ? 'enter_seat'
        : 'open_door'
      : 'walk',
    posePhase01: 0,
    playerAttachedToSeat: false,
    ejectedDriver: null,
    skipApproach: Boolean(opts?.skipApproach),
    shouldForceDoor,
    startDoorAngle,
  };
}

function spawnEjectedDriverPed(
  seq: HijackSequenceState,
  v: Vehicle,
  peds: Pedestrian[],
  exX: number,
  exZ: number
): Pedestrian {
  const safe = pushPointOutOfWorld(exX, exZ, 0.52);
  const sw = projectToSidewalkXZ(safe.x, safe.z, 1);
  const ll = metersXZToLatLng(safe.x, safe.z);
  const idNum = ejectedPedCounter++;
  const quotes = seq.driverRole === 'police' ? POLICE_EJECT_QUOTES : EJECT_QUOTES;
  const isDeadBody = Boolean(seq.hadDeadDriver);
  const outHeading = Math.atan2(exZ - latToZ(v.lat), exX - lngToX(v.lng));
  const isPoliceMotoDriver = v.kind === 'police_moto' && seq.driverRole === 'police';
  const maxHp = isPoliceMotoDriver ? 110 : 80;
  const ped: Pedestrian = {
    id: `ped-ejected-${idNum}`,
    lat: ll.lat,
    lng: ll.lng,
    heading: outHeading,
    speed: isDeadBody ? 0 : seq.driverRole === 'police' ? 2.4 : 1.95,
    walkSpeed: seq.driverRole === 'police' ? 1.85 : 1.65,
    shirtColor: seq.driverShirtColor,
    hairColor: seq.driverHairColor,
    role: seq.driverRole,
    state: isDeadBody ? 'ko' : 'flee',
    koTimer: isDeadBody ? 999 : 0,
    walkPhase: 0,
    hitFlash: 0,
    hp: isDeadBody ? 0 : maxHp,
    maxHp,
    targetNodeId: v.aiTargetNodeId,
    prevNodeId: v.aiPrevNodeId,
    sidewalkSide: sw.side,
    wearsPoliceHelmet: isPoliceMotoDriver,
    equippedWeapon: isPoliceMotoDriver ? 'pistol' : undefined,
    sourceVehicleId: isPoliceMotoDriver ? v.id : undefined,
    sourceSeatSide: isPoliceMotoDriver ? 'left' : undefined,
    dialogueText: isDeadBody ? null : quotes[idNum % quotes.length],
    dialogueKind: seq.driverRole === 'police' ? 'police' : 'danger',
    dialogueTimer: isDeadBody ? 0 : 5.0,
  };
  if (isDeadBody) {
    const outX = Math.cos(outHeading);
    const outZ = Math.sin(outHeading);
    triggerRagdoll(ped, {
      vx: outX * 1.4,
      vy: 0.4,
      vz: outZ * 1.4,
      spinRate: 1.5,
      impactZone: 'chest',
      impactDirX: outX,
      impactDirY: 0,
      impactDirZ: outZ,
      impactStrength: 1.8,
      startVertY: 0.12,
      holdDurationSec: 999,
      alive: false,
    });
  }
  peds.push(ped);
  return ped;
}

/**
 * Advances the deterministic hijack / door-forcing animation sequence by dt seconds.
 * Returns `{ done: boolean }` — when `true`, the player now controls `vehicle`.
 */
export function stepHijackSequence(
  seq: HijackSequenceState,
  player: PlayerState,
  vehicle: Vehicle | null,
  peds: Pedestrian[],
  dt: number,
  callbacks?: HijackCallbacks,
  opts?: { throttleHeld?: boolean }
): { done: boolean; aborted: boolean } {
  if (!vehicle || vehicle.hp <= 0) {
    player.speed = 0;
    return { done: true, aborted: true };
  }
  const throttleHeld = Boolean(opts?.throttleHeld);

  const finalizeCarSeat = (leaveDoorOpen: boolean) => {
    if (leaveDoorOpen) {
      vehicle.doorOpenAngle = Math.max(vehicle.doorOpenAngle ?? 0, 0.92);
      vehicle.leftDoorUnlatched = true;
      vehicle.leftDoorClosePending = true;
      vehicle.driverDoorPullTimer = DRIVER_DOOR_PULL_DELAY_SEC;
      vehicle.leftDoorVel = Math.max(vehicle.leftDoorVel ?? 0, 0.45);
    } else {
      vehicle.doorOpenAngle = 0;
      vehicle.leftDoorVel = 0;
      vehicle.leftDoorUnlatched = false;
      vehicle.leftDoorClosePending = false;
      vehicle.driverDoorPullTimer = 0;
    }
    vehicle.driverDead = false;
    vehicle.coastingDriverless = false;
    vehicle.motoUnbalanced = false;
    vehicle.occupiedBy = 'player';
    vehicle.doorLocked = false;
    vehicle.wasEverOccupied = true;
    if ((vehicle.kind === 'police' || vehicle.kind === 'police_moto')) {
      vehicle.sirenOn = true;
      vehicle.maxSpeed = 36;
      vehicle.accel = vehicle.kind === 'police_moto' ? 4.6 : 4.15;
      vehicle.turnRate = 2.6;
    }
    player.vehicleId = vehicle.id;
    if (player.equippedWeapon === 'binoculars') {
      player.equippedWeapon = 'unarmed';
    }
    player.lat = vehicle.lat;
    player.lng = vehicle.lng;
    player.heading = vehicle.heading;
    player.speed = 0;
    seq.playerAttachedToSeat = true;
    callbacks?.onComplete?.(vehicle, seq.hadDriver);
  };

  // Smoothly brake vehicle to standstill while player hijacks/boards
  vehicle.speed *= Math.exp(-10 * dt);
  if (Math.abs(vehicle.speed) < 0.08) vehicle.speed = 0;
  vehicle.lateralSpeed = 0;
  vehicle.braking = true;

  seq.elapsed += dt;
  const anchors = getVehicleSideAnchors(vehicle, seq.isMoto ? seq.boardingSide : -1);
  const settleT = seq.skipApproach ? Math.min(1, seq.elapsed / 0.12) : 1;
  const settledStandX = lerp(seq.startX, anchors.standX, settleT);
  const settledStandZ = lerp(seq.startZ, anchors.standZ, settleT);
  const settledStandHeading = lerpAngle(seq.startHeading, anchors.faceDoorHeading, settleT);

  if (seq.isMoto) {
    const approachDur = seq.skipApproach ? 0 : 0.2;
    const pullDur = seq.hadDriver ? 0.5 : 0;
    const hasPickup = !seq.hadDriver && seq.motoPickupMode !== 'none';
    const pickupDur = hasPickup ? 0.78 : 0;
    const mountDur = 0.36;
    const pickupStart = approachDur + pullDur;
    const mountStart = pickupStart + pickupDur;
    const totalDur = mountStart + mountDur;

    if (seq.elapsed < approachDur) {
      const t = seq.elapsed / approachDur;
      seq.phase = 'approach';
      seq.phaseElapsed = seq.elapsed;
      seq.pose = 'walk';
      seq.posePhase01 = t;
      const px = lerp(seq.startX, anchors.standX, t);
      const pz = lerp(seq.startZ, anchors.standZ, t);
      const ll = metersXZToLatLng(px, pz);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = lerpAngle(seq.startHeading, anchors.faceDoorHeading, t);
      player.speed = 3.2;
      player.walkPhase += dt * 10;
      return { done: false, aborted: false };
    }

    if (seq.hadDriver && seq.elapsed < approachDur + pullDur) {
      const t = (seq.elapsed - approachDur) / pullDur;
      seq.phase = 'pull_driver';
      seq.phaseElapsed = seq.elapsed - approachDur;
      seq.pose = 'pull_driver';
      seq.posePhase01 = t;

      const wasNpcOccupied = vehicle.occupiedBy === 'npc';
      if (wasNpcOccupied) {
        vehicle.occupiedBy = 'none';
      }
      if (vehicle.kind === 'police_moto') {
        // Handle legacy/default police_moto state where passenger flag wasn't explicitly set yet
        if (
          vehicle.policePassengerPresent === undefined &&
          wasNpcOccupied &&
          !vehicle.aiPoliceDisembarked &&
          (vehicle.policeCrewCount ?? 2) >= 2
        ) {
          vehicle.policePassengerPresent = true;
        }
        vehicle.policeDriverPresent = false;
        if (vehicle.policePassengerPresent) {
          spawnPoliceMotoPassengerDismount(vehicle, peds, undefined, {
            avoidSide: seq.boardingSide,
          });
        } else {
          vehicle.aiPoliceDisembarked = true;
        }
      }
      if (!seq.wantedApplied) {
        seq.wantedApplied = true;
        triggerCrimeAlert(player, vehicle.lat, vehicle.lng, 1, 1);
      }

      const ll = metersXZToLatLng(settledStandX, settledStandZ);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = settledStandHeading;

      const ejectLat = lerp(0, anchors.standLat + 0.9, t);
      const exX = anchors.vx - anchors.fwdX * (0.2 + 0.7 * t) + anchors.outDirX * ejectLat;
      const exZ = anchors.vz - anchors.fwdZ * (0.2 + 0.7 * t) + anchors.outDirZ * ejectLat;

      if (t >= 0.9 && !seq.ejectedSpawned) {
        seq.ejectedSpawned = true;
        seq.ejectedDriver = null;
        const spawned = spawnEjectedDriverPed(seq, vehicle, peds, exX, exZ);
        callbacks?.onOwnerEjected?.(vehicle, spawned);
      } else if (!seq.ejectedSpawned) {
        seq.ejectedDriver = {
          active: true,
          x: exX,
          z: exZ,
          heading: normalizeAngle(vehicle.heading - t * 1.4),
          pitchRad: Math.sin(t * Math.PI) * 0.36,
          flailPhase: t * 10,
          role: seq.driverRole,
          shirtColor: seq.driverShirtColor,
          hairColor: seq.driverHairColor,
          wearsPoliceHelmet: vehicle.kind === 'police_moto' && seq.driverRole === 'police',
        };
      }
      return { done: false, aborted: false };
    }

    if (seq.hadDriver && !seq.ejectedSpawned) {
      seq.ejectedSpawned = true;
      seq.ejectedDriver = null;
      const exX = anchors.standX + anchors.outDirX * 0.9;
      const exZ = anchors.standZ + anchors.outDirZ * 0.9;
      const spawned = spawnEjectedDriverPed(seq, vehicle, peds, exX, exZ);
      callbacks?.onOwnerEjected?.(vehicle, spawned);
    }

    if (hasPickup && seq.elapsed < mountStart) {
      const t = (seq.elapsed - pickupStart) / pickupDur;
      const pickupPose: HijackPoseKind =
        seq.motoPickupMode === 'pull' ? 'moto_pickup_pull' : 'moto_pickup_push';
      seq.phase = pickupPose;
      seq.phaseElapsed = seq.elapsed - pickupStart;
      seq.pose = pickupPose;
      seq.posePhase01 = t;

      // Exact shared two-stage lift curve matching solveMotoPickupPose IK
      const liftEase = computeMotoPickupLiftEase(t);
      vehicle.fallAngle = seq.startFallAngle * (1 - liftEase);
      vehicle.fallAngularVel = 0;

      // Dynamic stand distance locked to the live rising motorcycle (zero clipping on PUSH, real reach on PULL)
      const pickupAnchors = getMotoPickupStandAnchors(
        vehicle,
        seq.boardingSide,
        vehicle.fallAngle
      );
      const settlePickup = seq.skipApproach ? Math.min(1, seq.phaseElapsed / 0.1) : 1;
      const px = lerp(seq.startX, pickupAnchors.standX, settlePickup);
      const pz = lerp(seq.startZ, pickupAnchors.standZ, settlePickup);
      const ll = metersXZToLatLng(px, pz);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = lerpAngle(seq.startHeading, pickupAnchors.faceDoorHeading, settlePickup);
      return { done: false, aborted: false };
    }

    if (hasPickup && vehicle.fallen) {
      vehicle.fallen = false;
      vehicle.fallAngle = 0;
      vehicle.fallAngularVel = 0;
      vehicle.fallSide = undefined;
      vehicle.bodyRoll = 0;
      vehicle.rollVel = 0;
    }

    if (seq.elapsed < totalDur) {
      const t = (seq.elapsed - mountStart) / mountDur;
      seq.phase = 'moto_mount';
      seq.phaseElapsed = seq.elapsed - mountStart;
      seq.pose = 'moto_mount';
      seq.posePhase01 = t;
      if (vehicle.fallen && vehicle.fallAngle) {
        vehicle.fallAngle *= Math.max(0, 1 - t * 1.15);
      }
      const endPickupAnchors = hasPickup
        ? getMotoPickupStandAnchors(vehicle, seq.boardingSide, 0)
        : null;
      const mountOriginX = endPickupAnchors
        ? endPickupAnchors.standX
        : seq.skipApproach && !seq.hadDriver
        ? seq.startX
        : anchors.standX;
      const mountOriginZ = endPickupAnchors
        ? endPickupAnchors.standZ
        : seq.skipApproach && !seq.hadDriver
        ? seq.startZ
        : anchors.standZ;
      const mountOriginHeading =
        seq.skipApproach && !seq.hadDriver && !hasPickup ? seq.startHeading : anchors.faceDoorHeading;
      const px = lerp(mountOriginX, anchors.seatX, t);
      const pz = lerp(mountOriginZ, anchors.seatZ, t);
      const ll = metersXZToLatLng(px, pz);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = lerpAngle(mountOriginHeading, vehicle.heading, t);
      return { done: false, aborted: false };
    }

    // Complete moto boarding (uprights a fallen motorcycle cleanly)
    vehicle.fallen = false;
    vehicle.fallAngle = 0;
    vehicle.fallAngularVel = 0;
    vehicle.fallSide = undefined;
    vehicle.bodyPitch = 0;
    vehicle.bodyRoll = 0;
    vehicle.pitchVel = 0;
    vehicle.rollVel = 0;
    vehicle.coastingDriverless = false;
    vehicle.motoUnbalanced = false;
    vehicle.driverDead = false;
    vehicle.yawVel = 0;
    vehicle.impactStunTimer = 0;
    if (vehicle.kind === 'police_moto') {
      // Safety net: if player steals a driverless police_moto with a stranded passenger, dismount them cleanly
      if (vehicle.policePassengerPresent) {
        spawnPoliceMotoPassengerDismount(vehicle, peds, undefined, {
          avoidSide: seq.boardingSide,
        });
      }
      vehicle.policeDriverPresent = false;
      vehicle.policePassengerPresent = false;
      vehicle.aiPoliceDisembarked = true;
    }
    vehicle.occupiedBy = 'player';
    vehicle.doorLocked = false;
    vehicle.wasEverOccupied = true;
    player.vehicleId = vehicle.id;
    if (player.equippedWeapon === 'binoculars') {
      player.equippedWeapon = 'unarmed';
    }
    player.lat = vehicle.lat;
    player.lng = vehicle.lng;
    player.heading = vehicle.heading;
    player.speed = 0;
    seq.playerAttachedToSeat = true;
    callbacks?.onComplete?.(vehicle, seq.hadDriver);
    return { done: true, aborted: false };
  }

  // --- CAR / SUV / POLICE / CHIVA SEQUENCES ---
  const approachDur = seq.skipApproach ? 0 : 0.22;
  if (seq.elapsed < approachDur) {
    const t = seq.elapsed / approachDur;
    seq.phase = 'approach';
    seq.phaseElapsed = seq.elapsed;
    seq.pose = 'walk';
    seq.posePhase01 = t;
    vehicle.doorOpenAngle = 0;
    const px = lerp(seq.startX, anchors.standX, t);
    const pz = lerp(seq.startZ, anchors.standZ, t);
    const ll = metersXZToLatLng(px, pz);
    player.lat = ll.lat;
    player.lng = ll.lng;
    player.heading = lerpAngle(seq.startHeading, anchors.faceDoorHeading, t);
    player.speed = 3.2;
    player.walkPhase += dt * 10;
    return { done: false, aborted: false };
  }

  if (seq.hadDriver || seq.hadDeadDriver) {
    // OCCUPIED CAR (or dead driver slump): Open door -> Pull occupant out -> Enter seat -> Close door
    const tOpenStart = approachDur;
    const openDur = 0.22;
    const tPullStart = tOpenStart + openDur;
    const pullDur = 0.6;
    const tEnterStart = tPullStart + pullDur;
    const enterDur = 0.32;
    const tCloseStart = tEnterStart + enterDur;
    const closeDur = 0.2;
    const tTotal = tCloseStart + closeDur;

    if (seq.elapsed < tPullStart) {
      const t = (seq.elapsed - tOpenStart) / openDur;
      seq.phase = 'open_door';
      seq.phaseElapsed = seq.elapsed - tOpenStart;
      seq.pose = 'open_door';
      seq.posePhase01 = t;
      vehicle.doorOpenAngle = lerp(0, 1.15, t);
      if (seq.doorSoundStep < 1) {
        seq.doorSoundStep = 1;
        callbacks?.onDoorOpen?.(vehicle, false);
      }
      const ll = metersXZToLatLng(settledStandX, settledStandZ);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = settledStandHeading;
      return { done: false, aborted: false };
    }

    if (seq.elapsed < tEnterStart) {
      const t = (seq.elapsed - tPullStart) / pullDur;
      seq.phase = 'pull_driver';
      seq.phaseElapsed = seq.elapsed - tPullStart;
      seq.pose = 'pull_driver';
      seq.posePhase01 = t;
      vehicle.doorOpenAngle = 1.15;
      if (vehicle.occupiedBy === 'npc') {
        vehicle.occupiedBy = 'none';
      }
      if (vehicle.kind === 'police' || vehicle.kind === 'police_moto') {
        vehicle.policeDriverPresent = false;
      }
      vehicle.driverDead = false;
      if (!seq.wantedApplied && seq.hadDriver) {
        seq.wantedApplied = true;
        const bump = (vehicle.kind === 'police' || vehicle.kind === 'police_moto') ? 2 : 1;
        triggerCrimeAlert(player, vehicle.lat, vehicle.lng, bump, 1);
      }

      // Protagonist leans back as they drag owner out
      const pullStepBack = Math.sin(t * Math.PI) * 0.24;
      const px = anchors.standX + anchors.leftX * pullStepBack;
      const pz = anchors.standZ + anchors.leftZ * pullStepBack;
      const ll = metersXZToLatLng(px, pz);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = anchors.faceDoorHeading;

      // Ejected owner slides out of driver seat onto road/sidewalk behind the open door
      const ejectLat = lerp(anchors.seatLat, anchors.standLat + 0.95, t);
      const ejectBack = t * 0.95;
      const exX = anchors.vx + anchors.fwdX * (-0.1 - ejectBack) + anchors.leftX * ejectLat;
      const exZ = anchors.vz + anchors.fwdZ * (-0.1 - ejectBack) + anchors.leftZ * ejectLat;

      if (t >= 0.88 && !seq.ejectedSpawned) {
        seq.ejectedSpawned = true;
        seq.ejectedDriver = null;
        const spawned = spawnEjectedDriverPed(seq, vehicle, peds, exX, exZ);
        callbacks?.onOwnerEjected?.(vehicle, spawned);
      } else if (!seq.ejectedSpawned) {
        seq.ejectedDriver = {
          active: true,
          x: exX,
          z: exZ,
          heading: normalizeAngle(vehicle.heading - t * 1.65),
          pitchRad: Math.sin(t * Math.PI) * 0.44,
          flailPhase: t * 11,
          role: seq.driverRole,
          shirtColor: seq.driverShirtColor,
          hairColor: seq.driverHairColor,
          wearsPoliceHelmet: vehicle.kind === 'police_moto' && seq.driverRole === 'police',
        };
      }
      return { done: false, aborted: false };
    }

    if (!seq.ejectedSpawned) {
      seq.ejectedSpawned = true;
      seq.ejectedDriver = null;
      const exX = anchors.standX - anchors.fwdX * 0.9 + anchors.leftX * 0.95;
      const exZ = anchors.standZ - anchors.fwdZ * 0.9 + anchors.leftZ * 0.95;
      const spawned = spawnEjectedDriverPed(seq, vehicle, peds, exX, exZ);
      callbacks?.onOwnerEjected?.(vehicle, spawned);
    }

    if (seq.elapsed < tCloseStart) {
      const t = (seq.elapsed - tEnterStart) / enterDur;
      seq.phase = 'enter_seat';
      seq.phaseElapsed = seq.elapsed - tEnterStart;
      seq.pose = 'enter_seat';
      seq.posePhase01 = t;
      vehicle.doorOpenAngle = 1.15;
      // Fast takeoff: player hits gas as soon as they drop into the seat -> drive off with door open!
      if (throttleHeld && t >= 0.48) {
        finalizeCarSeat(true);
        return { done: true, aborted: false };
      }
      const px = lerp(anchors.standX, anchors.seatX, t);
      const pz = lerp(anchors.standZ, anchors.seatZ, t);
      const ll = metersXZToLatLng(px, pz);
      player.lat = ll.lat;
      player.lng = ll.lng;
      player.heading = lerpAngle(anchors.faceDoorHeading, vehicle.heading, t);
      return { done: false, aborted: false };
    }

    if (seq.elapsed < tTotal) {
      if (throttleHeld) {
        finalizeCarSeat(true);
        return { done: true, aborted: false };
      }
      const t = (seq.elapsed - tCloseStart) / closeDur;
      seq.phase = 'close_door';
      seq.phaseElapsed = seq.elapsed - tCloseStart;
      seq.pose = 'enter_seat';
      seq.posePhase01 = 1;
      seq.playerAttachedToSeat = true;
      vehicle.doorOpenAngle = lerp(1.15, 0, t);
      if (seq.doorSoundStep < 2) {
        seq.doorSoundStep = 2;
        callbacks?.onDoorClose?.(vehicle);
      }
      player.lat = vehicle.lat;
      player.lng = vehicle.lng;
      player.heading = vehicle.heading;
      return { done: false, aborted: false };
    }

    finalizeCarSeat(false);
    return { done: true, aborted: false };
  }

  // UNOCCUPIED CAR:
  // - Only force the locked door if it originally spawned parked and was never occupied/unlocked.
  // - Once previously used by an NPC or the player, skip force_door and just open smoothly (or hop in if open).
  const tForceStart = approachDur;
  const forceDur = seq.shouldForceDoor ? 0.8 : 0;
  const tOpenStart = tForceStart + forceDur;
  const openDur = seq.startDoorAngle >= 0.85 ? 0 : 0.22;
  const tEnterStart = tOpenStart + openDur;
  const enterDur = 0.28;
  const tCloseStart = tEnterStart + enterDur;
  const closeDur = 0.18;
  const tTotal = tCloseStart + closeDur;

  if (seq.elapsed < tOpenStart) {
    const t = (seq.elapsed - tForceStart) / forceDur;
    seq.phase = 'force_door';
    seq.phaseElapsed = seq.elapsed - tForceStart;
    seq.pose = 'force_door';
    seq.posePhase01 = t;

    const yankCycle = t * 3;
    const yankIdx = Math.min(2, Math.floor(yankCycle)) + 1;
    const yankWave = Math.max(0, Math.sin(yankCycle * Math.PI));
    vehicle.doorOpenAngle = 0.02 + Math.pow(yankWave, 1.4) * 0.095;
    vehicle.rollAngle = -yankWave * 0.045;
    if (seq.doorSoundStep < yankIdx) {
      seq.doorSoundStep = yankIdx;
      callbacks?.onDoorForce?.(vehicle, yankIdx);
    }

    const braceBack = yankWave * 0.08;
    const px = settledStandX + anchors.leftX * braceBack;
    const pz = settledStandZ + anchors.leftZ * braceBack;
    const ll = metersXZToLatLng(px, pz);
    player.lat = ll.lat;
    player.lng = ll.lng;
    player.heading = settledStandHeading;
    return { done: false, aborted: false };
  }

  if (seq.elapsed < tEnterStart) {
    const t = (seq.elapsed - tOpenStart) / openDur;
    seq.phase = 'open_door';
    seq.phaseElapsed = seq.elapsed - tOpenStart;
    seq.pose = 'open_door';
    seq.posePhase01 = t;
    const fromAngle = seq.shouldForceDoor ? 0.08 : seq.startDoorAngle;
    vehicle.doorOpenAngle = lerp(fromAngle, 1.15, t);
    vehicle.doorLocked = false;
    vehicle.wasEverOccupied = true;
    vehicle.rollAngle = 0;
    if (seq.doorSoundStep < 4) {
      seq.doorSoundStep = 4;
      callbacks?.onDoorOpen?.(vehicle, seq.shouldForceDoor);
    }
    const ll = metersXZToLatLng(anchors.standX, anchors.standZ);
    player.lat = ll.lat;
    player.lng = ll.lng;
    player.heading = anchors.faceDoorHeading;
    return { done: false, aborted: false };
  }

  if (seq.elapsed < tCloseStart) {
    const t = (seq.elapsed - tEnterStart) / enterDur;
    seq.phase = 'enter_seat';
    seq.phaseElapsed = seq.elapsed - tEnterStart;
    seq.pose = 'enter_seat';
    seq.posePhase01 = t;
    vehicle.doorOpenAngle = 1.15;
    if (throttleHeld && t >= 0.48) {
      finalizeCarSeat(true);
      return { done: true, aborted: false };
    }
    const px = lerp(anchors.standX, anchors.seatX, t);
    const pz = lerp(anchors.standZ, anchors.seatZ, t);
    const ll = metersXZToLatLng(px, pz);
    player.lat = ll.lat;
    player.lng = ll.lng;
    player.heading = lerpAngle(anchors.faceDoorHeading, vehicle.heading, t);
    return { done: false, aborted: false };
  }

  if (seq.elapsed < tTotal) {
    if (throttleHeld) {
      finalizeCarSeat(true);
      return { done: true, aborted: false };
    }
    const t = (seq.elapsed - tCloseStart) / closeDur;
    seq.phase = 'close_door';
    seq.phaseElapsed = seq.elapsed - tCloseStart;
    seq.pose = 'enter_seat';
    seq.posePhase01 = 1;
    seq.playerAttachedToSeat = true;
    vehicle.doorOpenAngle = lerp(1.15, 0, t);
    if (seq.doorSoundStep < 5) {
      seq.doorSoundStep = 5;
      callbacks?.onDoorClose?.(vehicle);
    }
    player.lat = vehicle.lat;
    player.lng = vehicle.lng;
    player.heading = vehicle.heading;
    return { done: false, aborted: false };
  }

  finalizeCarSeat(false);
  return { done: true, aborted: false };
}
