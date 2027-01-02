import type * as THREE from 'three';
import type { BuildingShadowContext } from '../game/buildingShadowCull';
import type { EffectiveRenderBudgets } from '../game/graphicsSettings';
import type { CaldasPlace, LatLng, PlayerState, Vehicle } from '../game/types';
import type { TrafficSignalPole } from '../game/trafficSignalPoles';
import type { AburraLampCollisionCallbacks } from '../world/streaming/aburraLampPhysics';
import type { GrassEntityInteractor } from './grass/GrassSystem';
import type { ZoomAwareLodContext } from './zoomAwareLod';

export interface BuildingGlobalLightingInput {
  sunDirX: number;
  sunDirY: number;
  sunDirZ: number;
  sunR: number;
  sunG: number;
  sunB: number;
  skyTopR: number;
  skyTopG: number;
  skyTopB: number;
  horizonR: number;
  horizonG: number;
  horizonB: number;
  groundBounceR: number;
  groundBounceG: number;
  groundBounceB: number;
  twilight01: number;
}

export interface WorldProps3D {
  updateDynamicMarkers: (
    timeSec: number,
    activeRoute: LatLng[],
    beaconTarget: LatLng | null,
    beaconColor: string,
    nearbyRingXZ: { x: number; z: number } | null,
    nightAmount: number,
    playerXZ?: { x: number; z: number },
    rainAmount?: number,
    maxStreetLights?: number
  ) => void;
  setGrassInteractors?: (
    interactors: ReadonlyArray<GrassEntityInteractor>,
    count: number,
    dtSec: number
  ) => void;
  syncTrafficSignalPoles: (poles: ReadonlyArray<TrafficSignalPole>) => void;
  stepKnockableStreetLamps?: (
    vehicles: ReadonlyArray<Vehicle>,
    player: PlayerState,
    dt: number,
    callbacks?: AburraLampCollisionCallbacks
  ) => void;
  updateWorldStreaming: (
    cameraOrPos: THREE.Camera | THREE.Vector3,
    budgets: EffectiveRenderBudgets,
    shadowsEnabled: boolean,
    dynamicLodScale?: number,
    shadowCtx?: BuildingShadowContext,
    zoomLod?: ZoomAwareLodContext
  ) => { visibleChunks: number; totalChunks: number };
  setTextureAnisotropy: (anisotropy: number) => void;
  setGlobalLightTint: (r: number, g: number, b: number) => void;
  setBuildingGlobalLighting: (input: BuildingGlobalLightingInput) => void;
  setLivePlaces: (places: CaldasPlace[]) => void;
  setPrewarmVisibility: (active: boolean) => void;
  getAirborneFactor: () => number;
  rebuildRamps: () => void;
  dispose: () => void;
}
