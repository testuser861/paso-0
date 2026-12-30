import {
  findNearestRoadNodeXZ,
  latToZ,
  lngToX,
  metersXZToLatLng,
  surfaceHeightAtXZ,
} from './geo';
import { pushPointOutOfWorld } from './physics';
import { isMotoKind, isPoliceKind, type Pedestrian, type PlayerState, type Vehicle, type VehicleKind } from './types';
import { VEHICLE_SPECS } from './worldInit';

export interface DevVehicleOption {
  kind: VehicleKind;
  name: string;
  maxSpeedKmh: number;
  hp: number;
  mass: number;
  colors: string[];
}

export const ALL_DEV_VEHICLE_OPTIONS: ReadonlyArray<DevVehicleOption> = (
  ['taxi', 'zapatico', 'wolverine', 'memeo', 'salanto', 'suv', 'police', 'police_moto', 'bus', 'moto'] as const
).map((kind) => {
  const s = VEHICLE_SPECS[kind];
  return {
    kind,
    name: s.name,
    maxSpeedKmh: Math.round(s.maxSpeed * 3.6),
    hp: s.hp,
    mass: s.mass,
    colors: [...s.colors],
  };
});

export interface DevTeleportSpot {
  id: string;
  label: string;
  x: number;
  z: number;
  heading: number;
}

export const DEV_TELEPORT_SPOTS: ReadonlyArray<DevTeleportSpot> = [
  { id: 'parque', label: 'Parque Principal', x: 2.5, z: -24.5, heading: -Math.PI / 2 },
  { id: 'catedral', label: 'Catedral Las Mercedes', x: -58.0, z: 6.0, heading: Math.PI },
  { id: 'rio', label: 'Río Medellín', x: 168.0, z: 52.0, heading: 0 },
  { id: 'estadio', label: 'Estadio Luis F. Montoya', x: 342.0, z: 280.0, heading: 0 },
  { id: 'inmaculada', label: 'La Inmaculada', x: -305.0, z: -500.0, heading: Math.PI / 2 },
  { id: 'loceria', label: 'Parque La Locería', x: -305.0, z: 33.0, heading: -Math.PI / 2 },
];

export type DevPedRoleOption = 'random' | 'citizen' | 'vendor' | 'police';

const DEV_SHIRT_COLORS = ['#0284c7', '#e11d48', '#d97706', '#059669', '#7c3aed', '#475569', '#f59e0b'];
const DEV_HAIR_COLORS = ['#111827', '#3f2e21', '#27272a', '#78350f'];

/**
 * Detects the Spanish 'ñ' / 'Ñ' key reliably across OS/browser keyboard layouts.
 */
export function isDevMenuToggleKey(key: string): boolean {
  return key === 'ñ' || key === 'Ñ';
}

export const DEV_MENU_COMBO_HOLD_SEC = 0.5;

export interface DevMenuComboButtons {
  lb: boolean; // LB / L1 / L
  rb: boolean; // RB / R1 / R
  missionOrBack: boolean; // B / Circle / A (Switch)
  boardVehicle: boolean; // Y / Triangle / X (Switch)
}

export interface DevMenuComboState {
  holdSec: number;
  triggered: boolean;
  active: boolean;
}

export interface DevMenuComboStepResult {
  triggered: boolean;
  progress01: number;
  holding: boolean;
}

export function createDevMenuComboState(): DevMenuComboState {
  return { holdSec: 0, triggered: false, active: false };
}

/**
 * Returns the localized button chord label for the active controller profile.
 */
export function getDevMenuComboLabel(
  profile: 'xbox' | 'playstation' | 'switch' | 'generic'
): string {
  switch (profile) {
    case 'playstation':
      return 'L1+R1+○+△';
    case 'switch':
      return 'L+R+A+X';
    default:
      return 'LB+RB+B+Y';
  }
}

/**
 * True only when LB/L1/L, RB/R1/R, B/○/A(Switch), and Y/△/X(Switch)
 * are all pressed simultaneously.
 */
export function isDevMenuComboHeld(buttons: DevMenuComboButtons): boolean {
  return Boolean(
    buttons.lb && buttons.rb && buttons.missionOrBack && buttons.boardVehicle
  );
}

/**
 * Advances the 0.5-second simultaneous hold detector (LB + RB + B + Y and
 * controller equivalents) that toggles the compact developer cheat menu.
 * Fires exactly once per hold and resets cleanly when any button is released.
 */
export function stepDevMenuCombo(
  state: DevMenuComboState,
  buttons: DevMenuComboButtons,
  dt: number,
  holdThresholdSec = DEV_MENU_COMBO_HOLD_SEC
): DevMenuComboStepResult {
  const safeThreshold = Math.max(0.1, holdThresholdSec);
  if (!isDevMenuComboHeld(buttons)) {
    state.holdSec = 0;
    state.triggered = false;
    state.active = false;
    return { triggered: false, progress01: 0, holding: false };
  }

  if (!state.active) {
    state.active = true;
    state.holdSec = 0;
    return { triggered: false, progress01: 0, holding: true };
  }

  if (state.triggered) {
    return { triggered: false, progress01: 1, holding: false };
  }

  state.holdSec = Math.min(safeThreshold, state.holdSec + Math.max(0, dt));
  const progress01 = Math.min(1, state.holdSec / safeThreshold);

  if (state.holdSec >= safeThreshold) {
    state.triggered = true;
    return { triggered: true, progress01: 1, holding: false };
  }

  return { triggered: false, progress01, holding: true };
}

export type DevMenuTabId = 'player' | 'vehicles' | 'world' | 'npcs' | 'tp';

export const DEV_MENU_TABS: ReadonlyArray<{ id: DevMenuTabId; label: string }> = [
  { id: 'player', label: 'Jugador' },
  { id: 'vehicles', label: 'Autos' },
  { id: 'world', label: 'Mundo' },
  { id: 'npcs', label: 'NPCs' },
  { id: 'tp', label: 'TP' },
];

export function stepDevMenuTab(current: DevMenuTabId, delta: number): DevMenuTabId {
  const idx = DEV_MENU_TABS.findIndex((t) => t.id === current);
  const base = idx < 0 ? 0 : idx;
  const len = DEV_MENU_TABS.length;
  return DEV_MENU_TABS[((base + delta) % len + len) % len].id;
}

export function spawnDevVehicleInFront(
  player: PlayerState,
  vehicles: Vehicle[],
  kind: VehicleKind,
  idSeq: number,
  options?: { colorIndex?: number; autoBoard?: boolean; spawnDistanceM?: number }
): Vehicle {
  const spec = VEHICLE_SPECS[kind];
  const distM = options?.spawnDistanceM ?? (kind === 'bus' ? 8.2 : 5.4);
  const px = lngToX(player.lng);
  const pz = latToZ(player.lat);
  const fwdX = Math.cos(player.heading);
  const fwdZ = Math.sin(player.heading);
  const rawX = px + fwdX * distM;
  const rawZ = pz + fwdZ * distM;
  const safe = pushPointOutOfWorld(rawX, rawZ, spec.widthM * 0.65);
  const ll = metersXZToLatLng(safe.x, safe.z);
  const nearNode = findNearestRoadNodeXZ(safe.x, safe.z, 1);
  const nextId = nearNode?.neighbors?.[0] ?? nearNode?.id ?? 'plaza';
  const prevId = nearNode?.id ?? 'plaza';
  const colorIdx = options?.colorIndex ?? idSeq;

  const veh: Vehicle = {
    id: `dev-veh-${idSeq}-${kind}`,
    kind,
    name: spec.name,
    lat: ll.lat,
    lng: ll.lng,
    heading: player.heading,
    speed: 0,
    lateralSpeed: 0,
    steerAngle: 0,
    pitchImpulse: 0,
    rollAngle: 0,
    suspOffset: 0,
    suspVel: 0,
    yawVel: 0,
    bodyY: surfaceHeightAtXZ(safe.x, safe.z),
    verticalY: 0,
    verticalVel: 0,
    bodyPitch: 0,
    pitchVel: 0,
    bodyRoll: 0,
    rollVel: 0,
    wheelDroop: [0, 0, 0, 0],
    groundedWheelCount: isMotoKind(kind) ? 2 : 4,
    braking: false,
    reversing: false,
    handbraking: false,
    gear: 1,
    rpmNorm: 0.16,
    maxSpeed: spec.maxSpeed,
    accel: spec.accel,
    turnRate: spec.turnRate,
    lengthM: spec.lengthM,
    widthM: spec.widthM,
    mass: spec.mass,
    hp: spec.hp,
    maxHp: spec.hp,
    frontDamage: 0,
    rearDamage: 0,
    sideDamage: 0,
    smokeTimer: 0,
    color: spec.colors[Math.abs(colorIdx) % spec.colors.length],
    accentColor: spec.accentColor,
    occupiedBy: 'none',
    driverHp: isPoliceKind(kind) ? 110 : 80,
    sirenOn: false,
    policeCrewCount: isPoliceKind(kind) ? 2 : undefined,
    policeDriverPresent: false,
    policePassengerPresent: false,
    hitFlash: 0,
    doorOpenAngle: 0,
    aiTargetNodeId: nextId,
    aiPrevNodeId: prevId,
    aiWaitTimer: 0,
  };

  if (options?.autoBoard) {
    // Vacate previous player vehicle safely if needed
    for (let i = 0; i < vehicles.length; i++) {
      if (vehicles[i].id === player.vehicleId) {
        vehicles[i].occupiedBy = 'none';
        vehicles[i].speed = 0;
        break;
      }
    }
    veh.occupiedBy = 'player';
    player.vehicleId = veh.id;
    if (player.equippedWeapon === 'binoculars') {
      player.equippedWeapon = 'unarmed';
    }
    player.lat = veh.lat;
    player.lng = veh.lng;
    player.heading = veh.heading;
    player.bodyY = veh.bodyY;
    player.verticalY = 0;
    player.verticalVel = 0;
    player.swimming = false;
    player.inWater = false;
  }

  vehicles.push(veh);
  return veh;
}

export function spawnDevPedestriansInFront(
  player: PlayerState,
  peds: Pedestrian[],
  roleChoice: DevPedRoleOption,
  count: number,
  idStart: number
): Pedestrian[] {
  const px = lngToX(player.lng);
  const pz = latToZ(player.lat);
  const fwdX = Math.cos(player.heading);
  const fwdZ = Math.sin(player.heading);
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const spawned: Pedestrian[] = [];

  for (let i = 0; i < count; i++) {
    const seq = idStart + i;
    const role: Pedestrian['role'] =
      roleChoice === 'random'
        ? seq % 5 === 0
          ? 'police'
          : seq % 3 === 0
          ? 'vendor'
          : 'citizen'
        : roleChoice;
    const spreadLat = count <= 1 ? 0 : (i - (count - 1) * 0.5) * 1.45;
    const distFwd = 4.2 + Math.floor(i / 4) * 1.5;
    const rawX = px + fwdX * distFwd + rightX * spreadLat;
    const rawZ = pz + fwdZ * distFwd + rightZ * spreadLat;
    const safe = pushPointOutOfWorld(rawX, rawZ, 0.5);
    const ll = metersXZToLatLng(safe.x, safe.z);
    const nearNode = findNearestRoadNodeXZ(safe.x, safe.z, 1);
    const nextId = nearNode?.neighbors?.[0] ?? nearNode?.id ?? 'plaza';
    const prevId = nearNode?.id ?? 'plaza';
    const walkSpeed = role === 'vendor' ? 0.55 : role === 'police' ? 1.85 : 1.55;

    const ped: Pedestrian = {
      id: `dev-ped-${seq}`,
      lat: ll.lat,
      lng: ll.lng,
      heading: player.heading + Math.PI,
      speed: walkSpeed,
      walkSpeed,
      shirtColor:
        role === 'police'
          ? '#15803d'
          : DEV_SHIRT_COLORS[Math.abs(seq) % DEV_SHIRT_COLORS.length],
      hairColor: DEV_HAIR_COLORS[Math.abs(seq) % DEV_HAIR_COLORS.length],
      role,
      state: 'walk',
      koTimer: 0,
      walkPhase: seq * 0.5,
      hitFlash: 0,
      targetNodeId: nextId,
      prevNodeId: prevId,
      sidewalkSide: seq % 2 === 0 ? 1 : -1,
      isCrossing: false,
      crossingCooldown: 1.5,
      waitAtSignal: false,
      hp: role === 'police' ? 130 : 100,
      maxHp: role === 'police' ? 130 : 100,
      panicTimer: 0,
      dialogueText: null,
      calmQuote:
        role === 'police'
          ? 'Unidad de apoyo desplegada.'
          : role === 'vendor'
          ? '¡Tintico caliente recién hecho!'
          : '¡Quiubo pues, todo bien!',
      dialogueKind: role === 'police' ? 'police' : 'calm',
      dialogueTimer: 0,
      dialogueCooldown: 0,
      gazeDwellSec: 0,
      aimPanicCooldown: 0,
    };
    peds.push(ped);
    spawned.push(ped);
  }
  return spawned;
}

export interface NoclipStepInput {
  forward: number; // [-1..1]
  strafe: number; // [-1..1]
  ascend: number; // [-1..1] (+1 = space/up, -1 = ctrl/c/down)
  fast: boolean; // shift boost
  camYaw: number;
  camPitch: number;
  speedMultiplier?: number;
}

/**
 * Free 3D flight step for developer Noclip mode: ignores buildings, static colliders,
 * urban bounds, water drowning, and gravity while keeping vehicle coordinates synced if seated.
 */
export function stepNoclipMovement(
  player: PlayerState,
  activeVehicle: Vehicle | null,
  input: NoclipStepInput,
  dt: number
): void {
  if (dt <= 0) return;
  const baseSpeed = 24 * Math.max(0.25, input.speedMultiplier ?? 1);
  const speed = input.fast ? baseSpeed * 2.6 : baseSpeed;

  const cosYaw = Math.cos(input.camYaw);
  const sinYaw = Math.sin(input.camYaw);
  const cosPitch = Math.cos(input.camPitch);
  const sinPitch = Math.sin(input.camPitch);

  // Camera forward (with vertical pitch tilt) and horizontal strafe right
  const fwdX = cosYaw * cosPitch;
  const fwdZ = sinYaw * cosPitch;
  const fwdY = -sinPitch;
  const rightX = -sinYaw;
  const rightZ = cosYaw;

  let vx = fwdX * input.forward + rightX * input.strafe;
  let vz = fwdZ * input.forward + rightZ * input.strafe;
  let vy = fwdY * input.forward + input.ascend;

  const len = Math.hypot(vx, vy, vz);
  if (len > 1e-4) {
    const scale = (speed * dt) / Math.max(1, len);
    vx *= scale;
    vy *= scale;
    vz *= scale;
  } else {
    vx = 0;
    vy = 0;
    vz = 0;
  }

  const curX = lngToX(activeVehicle ? activeVehicle.lng : player.lng);
  const curZ = latToZ(activeVehicle ? activeVehicle.lat : player.lat);
  const nextX = curX + vx;
  const nextZ = curZ + vz;
  const nextSurfY = surfaceHeightAtXZ(nextX, nextZ);
  const curWorldY = activeVehicle
    ? (activeVehicle.bodyY ?? surfaceHeightAtXZ(curX, curZ))
    : surfaceHeightAtXZ(curX, curZ) + (player.verticalY ?? 0);
  const minWorldY = nextSurfY - 24;
  const maxWorldY = nextSurfY + 260;
  const nextWorldY = Math.max(minWorldY, Math.min(maxWorldY, curWorldY + vy));
  const ll = metersXZToLatLng(nextX, nextZ);

  player.lat = ll.lat;
  player.lng = ll.lng;
  player.speed = len > 1e-4 ? speed : 0;
  player.verticalVel = 0;
  player.fallTime = 0;
  player.inWater = false;
  player.swimming = false;
  player.waterDepth = 0;
  if (Math.hypot(vx, vz) > 1e-4 || Math.abs(input.forward) > 0.05) {
    player.heading = input.camYaw;
  }

  if (activeVehicle) {
    activeVehicle.lat = ll.lat;
    activeVehicle.lng = ll.lng;
    activeVehicle.heading = player.heading;
    activeVehicle.bodyY = nextWorldY;
    activeVehicle.verticalY = 0;
    activeVehicle.verticalVel = 0;
    activeVehicle.speed = 0;
    activeVehicle.lateralSpeed = 0;
    activeVehicle.yawVel = 0;
    activeVehicle.pitchVel = 0;
    activeVehicle.rollVel = 0;
    activeVehicle.inWater = false;
    activeVehicle.waterSubmergeTime = 0;
    player.verticalY = 0;
    player.bodyY = nextWorldY;
  } else {
    player.verticalY = nextWorldY - nextSurfY;
    player.bodyY = nextWorldY;
  }
}

export function exitNoclipSafely(
  player: PlayerState,
  activeVehicle: Vehicle | null
): void {
  player.verticalVel = 0;
  player.fallTime = 0;
  if (activeVehicle) {
    const vx = lngToX(activeVehicle.lng);
    const vz = latToZ(activeVehicle.lat);
    const groundY = surfaceHeightAtXZ(vx, vz);
    if ((activeVehicle.bodyY ?? groundY) < groundY) {
      activeVehicle.bodyY = groundY;
    }
    activeVehicle.verticalVel = 0;
    player.verticalY = 0;
  } else {
    if ((player.verticalY ?? 0) < 0) {
      player.verticalY = 0;
    }
    player.bodyY = undefined;
  }
}
