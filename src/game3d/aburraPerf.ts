/**
 * Pure, framework-free performance helpers for Valle de Aburrá 1:1 streaming.
 * Handles hysteresis-based sub-layer distance culling, streaming sync throttling,
 * real frame-time velocity clamping, and preset-aware micro-detail budgets.
 */

export const DEFAULT_MICRO_DETAIL_CULL_DIST_M = 1150;
export const DEFAULT_MICRO_DETAIL_HYSTERESIS_M = 150;
export const DEFAULT_BUILDING_DETAIL_CULL_DIST_M = 440;
export const DEFAULT_BUILDING_DETAIL_HYSTERESIS_M = 80;
export const DEFAULT_FURNITURE_HYSTERESIS_M = 80;
export const DEFAULT_STREAMING_SYNC_MIN_MOVE_M = 8;
export const DEFAULT_STREAMING_SYNC_MIN_INTERVAL_MS = 140;

export interface StreamingSyncGateState {
  hasSynced: boolean;
  lastX: number;
  lastZ: number;
  lastMovingFast: boolean;
  lastSyncMs: number;
}

export function createStreamingSyncGateState(): StreamingSyncGateState {
  return {
    hasSynced: false,
    lastX: 0,
    lastZ: 0,
    lastMovingFast: false,
    lastSyncMs: -Infinity,
  };
}

/**
 * Returns a safe elapsed dt (in seconds) for focus velocity lookahead.
 * Replaces fixed 60 Hz assumptions so streaming prediction stays accurate at 30/60/120 FPS.
 */
export function clampStreamingDt(elapsedSec: number): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 1 / 60;
  if (elapsedSec < 1 / 120) return 1 / 120;
  if (elapsedSec > 0.25) return 0.25;
  return elapsedSec;
}

/**
 * Decides whether to run `streamer.update()` + `world.syncFromStreamer()` on the current frame.
 * Always triggers on first sync, forced sync (e.g. teleport), velocity-tier transition,
 * focus movement >= `minMoveM`, or once `minIntervalMs` has elapsed.
 */
export function shouldRunStreamingSync(
  state: StreamingSyncGateState,
  focusX: number,
  focusZ: number,
  movingFast: boolean,
  nowMs: number,
  force = false,
  minMoveM = DEFAULT_STREAMING_SYNC_MIN_MOVE_M,
  minIntervalMs = DEFAULT_STREAMING_SYNC_MIN_INTERVAL_MS
): boolean {
  if (force || !state.hasSynced) {
    state.hasSynced = true;
    state.lastX = focusX;
    state.lastZ = focusZ;
    state.lastMovingFast = movingFast;
    state.lastSyncMs = nowMs;
    return true;
  }

  if (state.lastMovingFast !== movingFast) {
    state.lastX = focusX;
    state.lastZ = focusZ;
    state.lastMovingFast = movingFast;
    state.lastSyncMs = nowMs;
    return true;
  }

  const dx = focusX - state.lastX;
  const dz = focusZ - state.lastZ;
  if (dx * dx + dz * dz >= minMoveM * minMoveM) {
    state.lastX = focusX;
    state.lastZ = focusZ;
    state.lastMovingFast = movingFast;
    state.lastSyncMs = nowMs;
    return true;
  }

  if (nowMs - state.lastSyncMs >= minIntervalMs) {
    state.lastX = focusX;
    state.lastZ = focusZ;
    state.lastMovingFast = movingFast;
    state.lastSyncMs = nowMs;
    return true;
  }

  return false;
}

/**
 * Hysteresis check for sub-pixel `mid` tile micro-layers (`road-markings`, `footpaths`,
 * `sidewalks`, `retaining-walls`). Never hides terrain, roads, intersections, bridges,
 * water, rail, or `buildings-simple` so distant sightlines remain intact.
 */
export function shouldShowTileMicroDetail(
  distSq: number,
  wasVisible: boolean,
  cullDistM = DEFAULT_MICRO_DETAIL_CULL_DIST_M,
  hysteresisM = DEFAULT_MICRO_DETAIL_HYSTERESIS_M
): boolean {
  const safeCull = Math.max(250, cullDistM);
  const safeHyst = Math.max(0, Math.min(hysteresisM, safeCull * 0.4));
  const threshold = wasVisible ? safeCull : safeCull - safeHyst;
  return distSq <= threshold * threshold;
}

/**
 * Hysteresis check for `near` tile street furniture (`street-lamps`, `bulbs`, `traffic-signals`).
 */
export function shouldShowTileStreetFurniture(
  distSq: number,
  wasVisible: boolean,
  cullDistM: number,
  hysteresisM = DEFAULT_FURNITURE_HYSTERESIS_M
): boolean {
  const safeCull = Math.max(400, cullDistM);
  const safeHyst = Math.max(0, Math.min(hysteresisM, safeCull * 0.35));
  const threshold = wasVisible ? safeCull : safeCull - safeHyst;
  return distSq <= threshold * threshold;
}

/**
 * Resolves the distance beyond which sub-pixel `mid` tile micro-layers are hidden.
 * Scales smoothly with view distance budget and dynamic LOD scale.
 */
export function resolveMicroDetailCullDistM(
  preset: string,
  dynamicLodScale = 1,
  resolutionScale = 1
): number {
  const scale = Math.max(0.65, Math.min(1.05, Number.isFinite(dynamicLodScale) ? dynamicLodScale : 1));
  const res = Number.isFinite(resolutionScale) ? resolutionScale : 1;
  // At 50-65% internal resolution (e.g. 640x360), mid-ring micro-layers beyond ~780m are sub-pixel.
  const resFactor = res <= 0.55 ? 0.68 : res <= 0.7 ? 0.84 : 1.0;
  let base: number;
  switch (preset) {
    case 'low':
      base = 850;
      break;
    case 'high':
      base = 1450;
      break;
    case 'ultra':
      base = 1800;
      break;
    case 'medium':
    case 'custom':
    default:
      base = DEFAULT_MICRO_DETAIL_CULL_DIST_M;
      break;
  }
  return Math.round(base * scale * resFactor);
}

/**
 * Hysteresis check for `near` tile building micro-detail layers (`buildings-windows` and
 * `buildings-trim`). Walls and roofs remain visible across the entire near ring so silhouettes
 * never pop while distant sub-pixel panes and cornices skip GPU vertex/fragment overhead.
 */
export function shouldShowTileBuildingDetail(
  distSq: number,
  wasVisible: boolean,
  cullDistM: number,
  hysteresisM = DEFAULT_BUILDING_DETAIL_HYSTERESIS_M
): boolean {
  const safeCull = Math.max(320, cullDistM);
  const safeHyst = Math.max(0, Math.min(hysteresisM, safeCull * 0.3));
  const threshold = wasVisible ? safeCull : safeCull - safeHyst;
  return distSq <= threshold * threshold;
}

/**
 * Resolves the cull distance (from focus to closest building edge) for `buildings-windows`
 * and `buildings-trim`. Caller adds tile half-diagonal so no tile edge drops detail too close.
 */
export function resolveBuildingDetailCullDistM(
  preset: string,
  dynamicLodScale = 1,
  resolutionScale = 1
): number {
  const scale = Math.max(0.65, Math.min(1.05, Number.isFinite(dynamicLodScale) ? dynamicLodScale : 1));
  const res = Number.isFinite(resolutionScale) ? resolutionScale : 1;
  // At 50% internal res (360p), 1.4m window panes beyond ~250-600m (with tileHalfDiag) are sub-pixel.
  const resFactor = res <= 0.55 ? 0.56 : res <= 0.7 ? 0.78 : 1.0;
  let base: number;
  switch (preset) {
    case 'low':
      base = 360;
      break;
    case 'high':
      base = 580;
      break;
    case 'ultra':
      base = 760;
      break;
    case 'medium':
    case 'custom':
    default:
      base = DEFAULT_BUILDING_DETAIL_CULL_DIST_M;
      break;
  }
  return Math.round(base * scale * resFactor);
}

/**
 * Computes effective tree LOD distance scale combining dynamic FPS scaling with a gentle
 * internal-resolution factor. At 50% (360p), keeps LOD0 crisp up to ~57m around the player
 * and transitions smoothly to dithered LOD2 impostors slightly earlier in the distance.
 */
export function resolveTreeLodScale(
  dynamicLodScale = 1,
  resolutionScale = 1
): number {
  const dyn = Math.max(0.65, Math.min(1.05, Number.isFinite(dynamicLodScale) ? dynamicLodScale : 1));
  const res = Number.isFinite(resolutionScale) ? resolutionScale : 1;
  const resFactor = res <= 0.55 ? 0.88 : res <= 0.7 ? 0.94 : 1.0;
  return Math.max(0.65, Math.min(1.05, dyn * resFactor));
}

export const DEFAULT_LAMP_CONE_HYSTERESIS_M = 25;

export interface LampFadeRange {
  start: number;
  end: number;
}

/**
 * Hysteresis check for `near` tile volumetric `street-lamp-cones-*` meshes so outer tiles
 * whose closest corner is beyond `uFadeEnd` are skipped at the scene-graph level.
 */
export function shouldShowTileLampCones(
  distSq: number,
  wasVisible: boolean,
  cullDistM: number,
  hysteresisM = DEFAULT_LAMP_CONE_HYSTERESIS_M
): boolean {
  const safeCull = Math.max(80, cullDistM);
  const safeHyst = Math.max(0, Math.min(hysteresisM, safeCull * 0.25));
  const threshold = wasVisible ? safeCull : safeCull - safeHyst;
  return distSq <= threshold * threshold;
}

/**
 * Scales volumetric lamp cone fade distances (`uFadeStart`/`uFadeEnd`) with internal
 * resolution and dynamic LOD so at 50% (360p) cones remain atmospheric right near the
 * player while avoiding wasteful distant additive overdraw.
 */
export function resolveLampConeFadeRange(
  dynamicLodScale = 1,
  resolutionScale = 1
): LampFadeRange {
  const dyn = Math.max(0.65, Math.min(1.05, Number.isFinite(dynamicLodScale) ? dynamicLodScale : 1));
  const res = Number.isFinite(resolutionScale) ? resolutionScale : 1;
  const resFactor = res <= 0.55 ? 0.72 : res <= 0.7 ? 0.85 : 1.0;
  const scale = Math.max(0.55, Math.min(1.05, dyn * resFactor));
  return {
    start: Math.round(24 * scale),
    end: Math.round(58 * scale),
  };
}

/**
 * Scales baked ground light pool fade distances gently so avenues and valley silhouettes
 * stay readable at night even when rendering internally at 50% (360p).
 */
export function resolveLampPoolFadeRange(
  dynamicLodScale = 1,
  resolutionScale = 1
): LampFadeRange {
  const dyn = Math.max(0.65, Math.min(1.05, Number.isFinite(dynamicLodScale) ? dynamicLodScale : 1));
  const res = Number.isFinite(resolutionScale) ? resolutionScale : 1;
  const resFactor = res <= 0.55 ? 0.86 : res <= 0.7 ? 0.93 : 1.0;
  const scale = Math.max(0.65, Math.min(1.05, dyn * resFactor));
  return {
    start: Math.round(210 * scale),
    end: Math.round(380 * scale),
  };
}
