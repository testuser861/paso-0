export interface BuildingShadowContext {
  /** World X coordinate of the directional shadow map target (typically player/focus) */
  focusX: number;
  /** World Z coordinate of the directional shadow map target (typically player/focus) */
  focusZ: number;
  /** Unit/near-unit vector X pointing toward the directional light (sun/moon) */
  sunDirX: number;
  /** Unit/near-unit vector Z pointing toward the directional light (sun/moon) */
  sunDirZ: number;
}

/**
 * Returns true when a building chunk bounding sphere can cast a directional shadow
 * onto the ground inside the active shadow frustum — even if the building itself is
 * completely outside the camera frustum (behind or beside the camera).
 */
export function shouldBuildingChunkCastShadow(
  centerX: number,
  centerZ: number,
  radius: number,
  focusX: number,
  focusZ: number,
  sunDirX: number,
  sunDirZ: number,
  shadowFrustumM: number,
  shadowCastDistM: number,
  shadowsEnabled: boolean
): boolean {
  if (!shadowsEnabled) return false;

  const dx = centerX - focusX;
  const dz = centerZ - focusZ;

  // Always include chunks overlapping or immediately surrounding the ortho shadow box
  const nearBox = shadowFrustumM + radius + 12;
  if (Math.abs(dx) <= nearBox && Math.abs(dz) <= nearBox) {
    return true;
  }

  // Sunward corridor: catch taller buildings located outside the camera view or shadow box
  // that stand between the sun and the ground in front of the player.
  const hLen = Math.hypot(sunDirX, sunDirZ);
  if (hLen < 0.05) {
    return dx * dx + dz * dz <= nearBox * nearBox;
  }

  const hx = sunDirX / hLen;
  const hz = sunDirZ / hLen;

  // Signed distance along horizontal ray pointing TOWARD the sun (+ = sunward, - = opposite side)
  const along = dx * hx + dz * hz;
  if (along < -(shadowFrustumM + radius + 12)) return false;
  if (along > shadowCastDistM + radius) return false;

  // Perpendicular distance from the sun ray passing through the shadow focus point
  const perp = Math.abs(dx * -hz + dz * hx);
  const halfWidth = shadowFrustumM * 1.42 + radius + 12;
  return perp <= halfWidth;
}

/**
 * Returns true when an axis-aligned tile's low street furniture (street-lamps,
 * traffic-signals) overlaps the active directional shadow frustum. Unlike tall
 * buildings in the sunward corridor, furniture outside the effective shadow box
 * never casts meaningful shadows into the visible area.
 */
export function shouldFurnitureCastShadow(
  centerX: number,
  centerZ: number,
  tileHalfExtentM: number,
  focusX: number,
  focusZ: number,
  shadowFrustumM: number,
  shadowsEnabled: boolean,
  allowFurnitureShadows: boolean
): boolean {
  if (!shadowsEnabled || !allowFurnitureShadows) return false;
  if (!Number.isFinite(focusX) || !Number.isFinite(focusZ) || shadowFrustumM <= 0) {
    return false;
  }
  const bound = shadowFrustumM + tileHalfExtentM + 16;
  return Math.abs(centerX - focusX) <= bound && Math.abs(centerZ - focusZ) <= bound;
}

/**
 * Returns true when an axis-aligned tile overlaps the active directional shadow
 * frustum and therefore needs to execute fragment-shader shadow-map lookups
 * (`receiveShadow = true`). Outer `near` tiles beyond the shadow box sample 1.0
 * everywhere and can skip shadow reads with zero visual difference.
 */
export function shouldTileReceiveShadow(
  centerX: number,
  centerZ: number,
  tileHalfExtentM: number,
  focusX: number,
  focusZ: number,
  shadowFrustumM: number,
  shadowsEnabled: boolean
): boolean {
  if (!shadowsEnabled) return false;
  if (!Number.isFinite(focusX) || !Number.isFinite(focusZ) || shadowFrustumM <= 0) {
    return false;
  }
  const bound = shadowFrustumM + tileHalfExtentM + 8;
  return Math.abs(centerX - focusX) <= bound && Math.abs(centerZ - focusZ) <= bound;
}

export interface ShadowRefreshCheckInput {
  settingsChanged: boolean;
  hasPreviousRefresh: boolean;
  shadowLightMoved: boolean;
  simTimeSec: number;
  lastRefreshTimeSec: number;
  minIntervalSec: number;
  focusX: number;
  focusY: number;
  focusZ: number;
  lastFocusX: number;
  lastFocusY: number;
  lastFocusZ: number;
  inVehicle: boolean;
  /** True when the player's active vehicle is translating, steering, pitching, or rolling */
  vehicleMoving: boolean;
  /**
   * True when another dynamic shadow caster (moving vehicle, walking/fleeing NPC,
   * ragdoll, or active player animation) lies inside the effective shadow frustum.
   * When explicitly false and player/sun are stationary, periodic refreshes are skipped.
   */
  hasMovingNearbyCaster?: boolean;
}

/**
 * Decides whether the directional shadow map must re-render this frame.
 * Prevents low-angle elongated shadows from freezing behind a vehicle/player moving
 * parallel to the light ray (where texel-snapped U/V barely change and depth hysteresis holds),
 * which otherwise projects stale car shadows onto the sunlit rear panels for short bursts,
 * while skipping redundant periodic updates when the scene inside the shadow frustum is idle.
 */
export function shouldRefreshDynamicShadowMap(input: ShadowRefreshCheckInput): boolean {
  if (input.settingsChanged || !input.hasPreviousRefresh || input.shadowLightMoved) {
    return true;
  }
  if (input.inVehicle && input.vehicleMoving) {
    return true;
  }
  const dx = input.focusX - input.lastFocusX;
  const dy = input.focusY - input.lastFocusY;
  const dz = input.focusZ - input.lastFocusZ;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    return true;
  }
  // Refresh on any meaningful 3D displacement even when moving straight along the sun ray
  const moveThresholdSq = input.inVehicle ? 0.0004 : 0.0009; // 2cm in vehicle, 3cm on foot
  if (dx * dx + dy * dy + dz * dz >= moveThresholdSq) {
    return true;
  }
  if (input.hasMovingNearbyCaster === false) {
    return false;
  }
  return input.simTimeSec - input.lastRefreshTimeSec >= input.minIntervalSec;
}


