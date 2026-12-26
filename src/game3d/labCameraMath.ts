export const LAB_MIN_DISTANCE_M = 0.3;
export const LAB_MAX_DISTANCE_M = 1400;
export const LAB_MIN_PITCH_RAD = -1.45;
export const LAB_MAX_PITCH_RAD = 1.5;
export const LAB_MIN_CAMERA_Y_OFFSET_M = -120;
export const LAB_MAX_CAMERA_Y_OFFSET_M = 120;
export const LAB_DEFAULT_CAMERA_NEAR = 0.5;
export const LAB_MIN_CAMERA_NEAR = 0.06;

export function clampLabDistance(distance: number): number {
  if (!Number.isFinite(distance)) return 175;
  return Math.max(LAB_MIN_DISTANCE_M, Math.min(LAB_MAX_DISTANCE_M, distance));
}

export function stepLabDistanceByWheel(currentDistance: number, wheelDelta: number): number {
  if (!Number.isFinite(wheelDelta) || wheelDelta === 0) return clampLabDistance(currentDistance);
  const factor = wheelDelta > 0 ? 1.12 : 0.89;
  return clampLabDistance(currentDistance * factor);
}

export function clampLabPitch(pitch: number): number {
  if (!Number.isFinite(pitch)) return 0.78;
  return Math.max(LAB_MIN_PITCH_RAD, Math.min(LAB_MAX_PITCH_RAD, pitch));
}

export function clampLabCameraYOffset(offsetM: number): number {
  if (!Number.isFinite(offsetM)) return 0;
  return Math.max(LAB_MIN_CAMERA_Y_OFFSET_M, Math.min(LAB_MAX_CAMERA_Y_OFFSET_M, offsetM));
}

/**
 * Picks the active wheel axis so Shift+wheel works consistently even on
 * browsers/OSes that remap vertical wheel events to deltaX while Shift is held.
 */
export function resolveLabWheelDelta(deltaY: number, deltaX: number): number {
  const dy = Number.isFinite(deltaY) ? deltaY : 0;
  const dx = Number.isFinite(deltaX) ? deltaX : 0;
  return Math.abs(dy) >= Math.abs(dx) ? dy : dx;
}

/**
 * Computes camera vertical offset step for Shift+wheel, scaled mildly with zoom
 * so fine inspection underground feels responsive without overshooting.
 */
export function stepLabCameraYOffsetByWheel(
  currentOffsetM: number,
  distanceM: number,
  wheelDelta: number
): number {
  if (!Number.isFinite(wheelDelta) || wheelDelta === 0) return clampLabCameraYOffset(currentOffsetM);
  const stepM = Math.max(0.5, Math.min(8, clampLabDistance(distanceM) * 0.12));
  const dir = wheelDelta > 0 ? -1 : 1;
  return clampLabCameraYOffset(currentOffsetM + dir * stepM);
}

/**
 * Scales the near clipping plane down when zoomed very close so underground
 * road surfaces, curbs, and tunnel walls are never clipped right in front of the lens.
 * Preserves the default 0.5 m near plane beyond ~3.3 m for optimal far-range depth precision.
 */
export function computeLabCameraNear(distanceM: number): number {
  const d = clampLabDistance(distanceM);
  return Math.max(LAB_MIN_CAMERA_NEAR, Math.min(LAB_DEFAULT_CAMERA_NEAR, d * 0.15));
}

/**
 * Scales WASD pan speed with camera distance, allowing fine sub-meter navigation
 * when zoomed tightly into an underground road or seam.
 */
export function computeLabPanSpeed(distanceM: number, dtSec: number): number {
  const d = clampLabDistance(distanceM);
  const safeDt = Math.min(0.08, Math.max(0.001, Number.isFinite(dtSec) ? dtSec : 0.016));
  return Math.max(0.5, d * 0.95) * safeDt;
}

/**
 * Scales vertical R/F travel speed with camera distance so users can quickly sink
 * under terrain from mid-range or nudge gently when close to a depressed road.
 */
export function computeLabVerticalSpeed(distanceM: number, dtSec: number): number {
  const d = clampLabDistance(distanceM);
  const safeDt = Math.min(0.08, Math.max(0.001, Number.isFinite(dtSec) ? dtSec : 0.016));
  return Math.max(3, Math.min(48, d * 0.65)) * safeDt;
}
