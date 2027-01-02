import { ENTITY_SCALE } from '../../game/entityScale';
import type { Pedestrian, PlayerState, Vehicle } from '../../game/types';
import { MAX_GRASS_ENTITIES, type GrassEntityInteractor } from './GrassSystem';

export interface GrassEntityCollector {
  readonly items: GrassEntityInteractor[];
  readonly distSq: Float32Array;
  count: number;
}

export function createGrassEntityCollector(): GrassEntityCollector {
  const items: GrassEntityInteractor[] = [];
  for (let i = 0; i < MAX_GRASS_ENTITIES; i++) {
    items.push({
      x: 0,
      y: 0,
      z: 0,
      dirX: 1,
      dirZ: 0,
      vx: 0,
      vz: 0,
      halfLen: 0,
      halfWid: 0.6,
      strength: 1,
      airborne: false,
    });
  }
  return {
    items,
    distSq: new Float32Array(MAX_GRASS_ENTITIES),
    count: 0,
  };
}

function writeVehicleToSlot(
  slot: GrassEntityInteractor,
  v: Vehicle,
  x: number,
  z: number,
  isPlayerSeated: boolean
): void {
  const cosH = Math.cos(v.heading);
  const sinH = Math.sin(v.heading);
  const rightX = -sinH;
  const rightZ = cosH;
  const latSpd = v.lateralSpeed ?? 0;
  const vx = cosH * v.speed + rightX * latSpd;
  const vz = sinH * v.speed + rightZ * latSpd;
  const isFallen = v.fallen === true;
  const halfLen = Math.max(0.45, v.lengthM * ENTITY_SCALE * 0.5);
  const halfWid = Math.max(0.35, v.widthM * ENTITY_SCALE * 0.5 * (isFallen ? 1.42 : 1.0));
  const bodyY = v.bodyY;

  slot.x = x;
  slot.y = bodyY !== undefined && Number.isFinite(bodyY) ? bodyY : Number.NaN;
  slot.z = z;
  slot.dirX = cosH;
  slot.dirZ = sinH;
  slot.vx = vx;
  slot.vz = vz;
  slot.halfLen = halfLen;
  slot.halfWid = halfWid;
  slot.strength = isPlayerSeated ? 1.28 : v.occupiedBy !== 'none' || Math.abs(v.speed) > 0.3 ? 1.18 : 0.92;
  slot.airborne = (v.verticalY ?? 0) > 1.8;
}

function writePedToSlot(
  slot: GrassEntityInteractor,
  p: Pedestrian,
  x: number,
  z: number
): void {
  const cosH = Math.cos(p.heading);
  const sinH = Math.sin(p.heading);
  const hasKnock = (p.knockVx ?? 0) !== 0 || (p.knockVz ?? 0) !== 0;
  const isDown = p.state === 'ko' || Boolean(p.ragdoll);
  const vx = hasKnock ? (p.knockVx ?? 0) : cosH * p.speed;
  const vz = hasKnock ? (p.knockVz ?? 0) : sinH * p.speed;
  const speed = Math.hypot(vx, vz);

  slot.x = x;
  slot.y = Number.NaN;
  slot.z = z;
  slot.dirX = cosH;
  slot.dirZ = sinH;
  slot.vx = vx;
  slot.vz = vz;
  slot.halfLen = isDown ? 0.68 : 0;
  slot.halfWid = isDown ? 0.44 : 0.58;
  slot.strength = isDown ? 1.05 : p.state === 'flee' || speed > 3.6 ? 1.0 : 0.82;
  slot.airborne = (p.verticalY ?? 0) > 1.4;
}

/**
 * Collects up to MAX_GRASS_ENTITIES (16) closest active entities into a zero-GC reusable buffer.
 * Slot 0 is always reserved for the protagonist (on foot or their seated vehicle).
 * Includes vehicles (cars, trucks, buses, police, motorcycles, fallen bikes) and pedestrians/NPCs/police.
 */
export function collectGrassEntityInteractors(
  collector: GrassEntityCollector,
  player: PlayerState,
  seatedVehicle: Vehicle | null,
  vehicles: ReadonlyArray<Vehicle>,
  peds: ReadonlyArray<Pedestrian>,
  focusX: number,
  focusZ: number,
  lngToX: (lng: number) => number,
  latToZ: (lat: number) => number,
  maxRadiusM = 58
): number {
  const items = collector.items;
  const distSq = collector.distSq;
  const maxDistSq = maxRadiusM * maxRadiusM;

  // Slot 0: always reserve for the protagonist (or their active seated vehicle)
  const px = lngToX(player.lng);
  const pz = latToZ(player.lat);
  if (seatedVehicle) {
    writeVehicleToSlot(items[0], seatedVehicle, lngToX(seatedVehicle.lng), latToZ(seatedVehicle.lat), true);
  } else {
    const moveH = player.moveHeading ?? player.heading;
    const isAir = (player.verticalY ?? 0) > 1.35;
    const isDown = Boolean(player.ragdoll) || (player.knockTimer ?? 0) > 0;
    const hasAirVel = isAir && ((player.airVx ?? 0) !== 0 || (player.airVz ?? 0) !== 0);
    const hasKnock = (player.knockVx ?? 0) !== 0 || (player.knockVz ?? 0) !== 0;
    const vx = hasKnock
      ? (player.knockVx ?? 0)
      : hasAirVel
        ? (player.airVx ?? 0)
        : Math.cos(moveH) * player.speed;
    const vz = hasKnock
      ? (player.knockVz ?? 0)
      : hasAirVel
        ? (player.airVz ?? 0)
        : Math.sin(moveH) * player.speed;
    const pBodyY = player.bodyY;
    const spd = Math.hypot(vx, vz);

    const s0 = items[0];
    s0.x = px;
    s0.y = pBodyY !== undefined && Number.isFinite(pBodyY) ? pBodyY : Number.NaN;
    s0.z = pz;
    s0.dirX = Math.cos(moveH);
    s0.dirZ = Math.sin(moveH);
    s0.vx = vx;
    s0.vz = vz;
    s0.halfLen = isDown ? 0.68 : 0;
    s0.halfWid = isDown ? 0.48 : 0.62;
    s0.strength = isDown ? 1.1 : spd > 4.2 ? 1.12 : 0.96;
    s0.airborne = isAir;
  }
  distSq[0] = -1;
  let count = 1;

  // Insert candidate sorted into slots [1 .. MAX_GRASS_ENTITIES - 1]
  const tryReserveSlot = (d2: number): number => {
    if (d2 > maxDistSq) return -1;
    if (count < MAX_GRASS_ENTITIES) {
      let pos = count;
      while (pos > 1 && distSq[pos - 1] > d2) {
        distSq[pos] = distSq[pos - 1];
        // Swap object reference instead of copying fields
        const tmp = items[pos];
        items[pos] = items[pos - 1];
        items[pos - 1] = tmp;
        pos--;
      }
      distSq[pos] = d2;
      count++;
      return pos;
    }
    if (d2 >= distSq[MAX_GRASS_ENTITIES - 1]) return -1;
    let pos = MAX_GRASS_ENTITIES - 1;
    while (pos > 1 && distSq[pos - 1] > d2) {
      distSq[pos] = distSq[pos - 1];
      const tmp = items[pos];
      items[pos] = items[pos - 1];
      items[pos - 1] = tmp;
      pos--;
    }
    distSq[pos] = d2;
    return pos;
  };

  const seatedId = seatedVehicle?.id ?? null;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (seatedId !== null && v.id === seatedId) continue;
    const vx = lngToX(v.lng);
    const vz = latToZ(v.lat);
    const dx = vx - focusX;
    const dz = vz - focusZ;
    const d2 = dx * dx + dz * dz;
    const idx = tryReserveSlot(d2);
    if (idx !== -1) {
      writeVehicleToSlot(items[idx], v, vx, vz, false);
    }
  }

  for (let i = 0; i < peds.length; i++) {
    const p = peds[i];
    const ex = lngToX(p.lng);
    const ez = latToZ(p.lat);
    const dx = ex - focusX;
    const dz = ez - focusZ;
    const d2 = dx * dx + dz * dz;
    const idx = tryReserveSlot(d2);
    if (idx !== -1) {
      writePedToSlot(items[idx], p, ex, ez);
    }
  }

  collector.count = count;
  return count;
}
