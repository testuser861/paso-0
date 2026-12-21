import type { MapDefinition } from './mapDefinition';

export const METERS_PER_DEG_LAT = 110574;

export const DEFAULT_ORIGIN_LAT = 6.09185;
export const DEFAULT_ORIGIN_LNG = -75.63567;

export interface ActiveOriginState {
  lat: number;
  lng: number;
  metersPerDegLat: number;
  metersPerDegLng: number;
}

/**
 * Mutable singleton origin synced whenever `setActiveMap` is called.
 * Keeps `lngToX` / `latToZ` / `xToLng` / `zToLat` zero-allocation.
 */
export const ACTIVE_ORIGIN: ActiveOriginState = {
  lat: DEFAULT_ORIGIN_LAT,
  lng: DEFAULT_ORIGIN_LNG,
  metersPerDegLat: METERS_PER_DEG_LAT,
  metersPerDegLng: 111320 * Math.cos((DEFAULT_ORIGIN_LAT * Math.PI) / 180),
};

export type ActiveMapListener = (map: MapDefinition) => void;

let _activeMap: MapDefinition | null = null;
const _listeners = new Set<ActiveMapListener>();

function applyOrigin(lat: number, lng: number): void {
  ACTIVE_ORIGIN.lat = lat;
  ACTIVE_ORIGIN.lng = lng;
  ACTIVE_ORIGIN.metersPerDegLat = METERS_PER_DEG_LAT;
  ACTIVE_ORIGIN.metersPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180);
}

export function getActiveMap(): MapDefinition {
  if (!_activeMap) {
    throw new Error('No active MapDefinition has been registered yet. Import ./geo before calling getActiveMap().');
  }
  return _activeMap;
}

export function tryGetActiveMap(): MapDefinition | null {
  return _activeMap;
}

export function setActiveMap(def: MapDefinition): void {
  const changed = _activeMap !== def;
  _activeMap = def;
  applyOrigin(def.origin.lat, def.origin.lng);
  if (changed) {
    _listeners.forEach((listener) => listener(def));
  }
}

export function subscribe(listener: ActiveMapListener): () => void {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}
