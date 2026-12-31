import * as THREE from 'three';
import type { VehicleKind } from '../game/types';

export interface MirrorTargetSize {
  width: number;
  height: number;
}

export interface CarBodyMirrorUniforms {
  tCarMirror: { value: THREE.Texture };
  uCarMirrorViewProj: { value: THREE.Matrix4 };
  uCarMirrorStrength: { value: number };
  uCarMirrorTexel: { value: THREE.Vector2 };
  uCarMirrorNight: { value: number };
  uCarMirrorWetness: { value: number };
  uCarMirrorClearness: { value: number };
  uCarMirrorSkyTop: { value: THREE.Color };
  uCarMirrorSkyHorizon: { value: THREE.Color };
  uCarMirrorSunDir: { value: THREE.Vector3 };
  uCarMirrorSunColor: { value: THREE.Color };
  uCarMirrorSunGlow: { value: number };
  uCarMirrorSolarPresence: { value: number };
}

/**
 * Computes a lightweight low-resolution mirror render target size preserving aspect ratio.
 * Capped at 192×108 on GPUs and 160×90 on software WebGL (~0.02 MP) — high enough for smooth,
 * flicker-free motion across doors and glass, yet low-res enough to avoid sharp 1:1 screen copies.
 */
export function computeMirrorTargetSize(
  renderWidth: number,
  renderHeight: number,
  isSoftwareGl: boolean
): MirrorTargetSize {
  const safeW = Math.max(32, Math.round(renderWidth));
  const safeH = Math.max(32, Math.round(renderHeight));
  const maxW = isSoftwareGl ? 160 : 192;
  const maxH = isSoftwareGl ? 90 : 108;

  let w = Math.max(32, Math.round(safeW * 0.2));
  let h = Math.max(32, Math.round(safeH * 0.2));

  if (w > maxW || h > maxH) {
    const scale = Math.min(maxW / w, maxH / h);
    w = Math.max(32, Math.round(w * scale));
    h = Math.max(32, Math.round(h * scale));
  }
  return { width: w, height: h };
}

/**
 * Returns the base clearcoat screen-mirror gloss multiplier for a vehicle kind.
 * Painted wooden chivas reflect noticeably less than glossy automotive clearcoat.
 */
export function getVehicleMirrorGloss(kind: VehicleKind): number {
  switch (kind) {
    case 'bus':
      return 0.84;
    case 'police':
      return 1.08;
    case 'police_moto':
      return 1.06;
    case 'taxi':
    case 'zapatico':
      return 0.96;
    case 'suv':
      return 0.92;
    case 'moto':
      return 0.88;
    case 'wolverine':
      return 1.02;
    case 'memeo':
      return 1.03;
    case 'salanto':
      return 1.04;
    default:
      return 1.0;
  }
}

/**
 * Computes per-vehicle mirror gloss accounting for chassis wear and scorch damage.
 */
export function computeDamagedMirrorGloss(
  kind: VehicleKind,
  hp: number,
  maxHp: number,
  exploded: boolean
): number {
  if (exploded) return 0;
  const base = getVehicleMirrorGloss(kind);
  const safeMax = Math.max(1, maxHp);
  const ratio = Math.max(0, Math.min(1, 1 - hp / safeMax));
  return base * (1 - ratio * 0.55);
}

/**
 * Converts the user graphics slider (0..100) into a subtle linear shader blend strength.
 * Keeps reflections restrained ("reflejo ligero") even near the top of the range.
 */
export function computeCarMirrorUniformStrength(
  settingPercent: number,
  mirrorReady: boolean
): number {
  if (!mirrorReady) return 0;
  if (!Number.isFinite(settingPercent) || settingPercent <= 0) return 0;
  const clamped = Math.max(0, Math.min(100, settingPercent));
  return (clamped / 100) * 0.68;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Computes how strongly clear daytime weather boosts vehicle body screen mirroring (0..1).
 * Peaks on bright sunny clear days and fades smoothly with cloud cover, fog, rain, storm, or night.
 */
export function computeCarMirrorDayClearBoost(
  nightAmount: number,
  clearSkyFactor: number
): number {
  const daylight = Math.pow(1 - clamp01(nightAmount), 1.35);
  const clearness = clamp01(clearSkyFactor);
  return daylight * clearness;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Computes a top-down sky-exposure mask (0..1) concentrating mirroring on the roof, hood, trunk,
 * and upper curved shoulders while fading smoothly to zero toward the lower doors, skirts, and bumpers.
 */
export function computeCarMirrorTopMask(localY: number, normalY: number): number {
  if (!Number.isFinite(localY) || !Number.isFinite(normalY)) return 0;
  const upMask = smoothstep(0.12, 0.84, normalY);
  const sideHeight = smoothstep(0.58, 1.48, localY);
  const sideBand = sideHeight * smoothstep(-0.12, 0.14, normalY) * 0.44;
  return Math.max(upMask, sideBand);
}

/**
 * Computes the environment-object reflection mask (0..1) allowing vertical vehicle sides
 * (doors, fenders, quarter panels) as well as upper panels (hood, roof, trunk) to reflect
 * surrounding buildings, cars, and streetlights from `tCarMirror`, while keeping lower rocker
 * skirts and underbodies grounded at zero.
 */
export function computeCarMirrorEnvSideMask(localY: number, normalY: number): number {
  if (!Number.isFinite(localY) || !Number.isFinite(normalY)) return 0;
  const upMask = smoothstep(0.12, 0.78, normalY);
  const sideHeight = smoothstep(0.38, 0.72, localY);
  const sideFacing = smoothstep(-0.22, 0.04, normalY);
  return Math.max(upMask, sideHeight * sideFacing);
}

const NIGHT_MIRROR_PRESENCE = 0.78;

/**
 * Computes a gradual 24-hour mirror presence multiplier from the game's solar clock (0..24h).
 * Full strength (1.0) during daytime (07:00–16:30), eases smoothly across sunset (16:30–19:30)
 * down to a slightly softer yet prominent night level (0.78) that remains active all night,
 * and eases back up at dawn (05:00–07:00).
 */
export function computeCarMirrorSolarPresence(solarHours: number): number {
  if (!Number.isFinite(solarHours)) return 1.0;
  const wrapped = ((solarHours % 24) + 24) % 24;
  if (wrapped >= 7.0 && wrapped <= 16.5) return 1.0;
  if (wrapped > 16.5 && wrapped < 19.5) {
    const duskT = smoothstep(16.5, 19.5, wrapped);
    return 1.0 - (1.0 - NIGHT_MIRROR_PRESENCE) * duskT;
  }
  if (wrapped > 5.0 && wrapped < 7.0) {
    const dawnT = smoothstep(5.0, 7.0, wrapped);
    return NIGHT_MIRROR_PRESENCE + (1.0 - NIGHT_MIRROR_PRESENCE) * dawnT;
  }
  return NIGHT_MIRROR_PRESENCE;
}

/**
 * Computes the combined environment multiplier applied to the car body screen mirror blend.
 * Stays active 24/7, peaking on clear sunny days, softening gradually through sunset into night,
 * and responding smoothly to sky clarity and rain wetness.
 */
export function computeCarMirrorEnvBoost(
  nightAmount: number,
  wetness: number,
  clearSkyFactor: number,
  solarHours?: number
): number {
  const wet = clamp01(wetness);
  const clearness = clamp01(clearSkyFactor);
  const presence =
    solarHours !== undefined
      ? computeCarMirrorSolarPresence(solarHours)
      : 1.0 - clamp01(nightAmount) * (1.0 - NIGHT_MIRROR_PRESENCE);
  const dayFactor = smoothstep(0.80, 1.0, presence);
  const clearLift = clearness * presence * 0.52;
  const dayLift = dayFactor * (0.38 + clearness * 0.34);
  return (1.0 + clearLift + dayLift + wet * 0.14) * presence;
}

/**
 * Computes the daytime visibility boost (0..1) for screen-space environment-object reflections
 * from sky clarity and live sun elevation. Peaks on clear high-sun days and fades smoothly with
 * cloud cover, lower sun angles, and night (sun below horizon).
 */
export function computeCarMirrorEnvObjectBoost(
  clearSkyFactor: number,
  sunDirY: number,
  nightAmount: number
): number {
  const clearness = clamp01(clearSkyFactor);
  const sunElev = clamp01(sunDirY);
  const sunHeightFactor = sunElev > 0.0005 ? Math.pow(sunElev, 0.72) : 0;
  const daylight = Math.max(0, 1 - clamp01(nightAmount));
  return clearness * sunHeightFactor * Math.min(1, daylight * 1.15);
}

/**
 * Splits normalized reflection contribution between the analytical live skybox and the
 * screen-space environment-object buffer. Keeps the skybox active 24/7 while making
 * environment-object reflections strongly visible both on clear high-sun days and at night
 * (reflecting streetlights, headlights, sirens, and lit facades).
 */
export function computeCarMirrorLayerWeights(
  nightAmount: number,
  clearSkyFactor: number,
  solarHours?: number,
  sunDirY = 0
): { dayClear: number; envObjBoost: number; skyWeight: number; screenWeight: number } {
  const clearness = clamp01(clearSkyFactor);
  const presence =
    solarHours !== undefined
      ? computeCarMirrorSolarPresence(solarHours)
      : 1.0 - clamp01(nightAmount) * (1.0 - NIGHT_MIRROR_PRESENCE);
  const dayClear = presence * clearness;
  const envObjBoost = computeCarMirrorEnvObjectBoost(clearness, sunDirY, nightAmount);
  const nightScreenBoost = clamp01(nightAmount) * 0.72;
  const rawSkyW = Math.min(1, 0.54 + presence * 0.16 + clearness * 0.08);
  const rawScreenW = Math.max(0.28, 1.0 - rawSkyW) + envObjBoost * 1.15 + nightScreenBoost;
  const totalW = rawSkyW + rawScreenW;
  return {
    dayClear,
    envObjBoost,
    skyWeight: rawSkyW / totalW,
    screenWeight: rawScreenW / totalW,
  };
}

/**
 * Gentle oblique-angle weight for screen-space environment mirroring.
 * Keeps broadside doors and windows vividly reflective (floor 0.72) while boosting
 * forward-facing grazing reflections smoothly to 1.0 — avoiding flat dead panels.
 */
export function computeCarMirrorRayValidity(ndotv: number): number {
  if (!Number.isFinite(ndotv)) return 0;
  const n = clamp01(ndotv);
  const forwardAlign = 1.0 - 2.0 * n * n;
  return 0.72 + 0.28 * smoothstep(-0.35, 0.45, forwardAlign);
}

/**
 * Compact screen-UV self-exclusion preventing a pixel from sampling directly on top of itself
 * while leaving neighboring lit buildings, streetlights, and sky reflections intact.
 */
export function computeCarMirrorSelfExclusion(uvDist: number, farProbe: boolean): number {
  if (!Number.isFinite(uvDist) || uvDist <= 0) return 0;
  return farProbe ? smoothstep(0.03, 0.09, uvDist) : smoothstep(0.02, 0.075, uvDist);
}

/**
 * Gently attenuates steeply downward reflection rays so the bright ground selection ring
 * doesn't dominate vertical doors while keeping horizontal city reflections at full strength.
 */
export function computeCarMirrorAboveGroundWeight(reflectDirY: number): number {
  if (!Number.isFinite(reflectDirY)) return 0;
  return smoothstep(-0.38, -0.06, reflectDirY);
}

/**
 * Glossy automotive clearcoat Fresnel curve: keeps environment reflections clearly visible
 * on broadside doors and ramps smoothly up toward a mirror sheen at grazing angles.
 */
export function computeCarMirrorClearcoatFresnel(
  ndotv: number,
  dayFactor: number,
  dayClear: number,
  nightBoost: number
): number {
  if (!Number.isFinite(ndotv)) return 0;
  const n = clamp01(ndotv);
  const d = clamp01(dayFactor);
  const dc = clamp01(dayClear);
  const nb = clamp01(nightBoost);
  const f1 = 1.0 - n;
  const floor = 0.24 + d * 0.14 + dc * 0.08 + nb * 0.22;
  const exponent = 2.4 - d * 0.4 - nb * 0.55;
  return floor + (1.0 - floor) * Math.pow(f1, exponent);
}

export const CAR_MIRROR_UPDATE_INTERVAL_FRAMES = 2;
export const CAR_MIRROR_REFRESH_MOVE_DIST_M = 2.5;
export const CAR_MIRROR_REFRESH_ROT_DOT = 0.985; // ~10 deg turn triggers immediate refresh

export interface CarMirrorUpdateDecisionInput {
  mirrorNeeded: boolean;
  mirrorValid: boolean;
  framesSinceCapture: number;
  cameraMovedDistSq: number;
  cameraForwardDot: number;
  updateIntervalFrames?: number;
}

/**
 * Decides whether the 3-pass low-resolution mirror capture + separable blur should run on the
 * current frame. Skips completely when no glossy vehicle or wet asphalt needs it, refreshes
 * immediately on first appearance / teleport / fast turn, and otherwise updates every 2 frames
 * (reusing the previous smoothed buffer and its matching view-projection matrix).
 */
export function shouldUpdateCarMirrorBuffer(input: CarMirrorUpdateDecisionInput): boolean {
  if (!input.mirrorNeeded) return false;
  if (!input.mirrorValid) return true;
  const interval = Math.max(1, Math.floor(input.updateIntervalFrames ?? CAR_MIRROR_UPDATE_INTERVAL_FRAMES));
  if (!Number.isFinite(input.framesSinceCapture) || input.framesSinceCapture >= interval) {
    return true;
  }
  const moveThreshSq = CAR_MIRROR_REFRESH_MOVE_DIST_M * CAR_MIRROR_REFRESH_MOVE_DIST_M;
  if (!Number.isFinite(input.cameraMovedDistSq) || input.cameraMovedDistSq > moveThreshSq) {
    return true;
  }
  if (!Number.isFinite(input.cameraForwardDot) || input.cameraForwardDot < CAR_MIRROR_REFRESH_ROT_DOT) {
    return true;
  }
  return false;
}

// 1x1 black fallback DataTexture shared by all car materials when mirror capture is inactive
const _fallbackData = new Uint8Array([0, 0, 0, 255]);
const _fallbackBlackTex = new THREE.DataTexture(_fallbackData, 1, 1, THREE.RGBAFormat);
_fallbackBlackTex.needsUpdate = true;

let _sharedUniforms: CarBodyMirrorUniforms | null = null;

/**
 * Returns the single shared uniform set bound into every vehicle `bodyMat`.
 * Updating these values once per frame updates all visible cars with zero per-entity overhead.
 */
export function getSharedCarBodyMirrorUniforms(): CarBodyMirrorUniforms {
  if (!_sharedUniforms) {
    _sharedUniforms = {
      tCarMirror: { value: _fallbackBlackTex },
      uCarMirrorViewProj: { value: new THREE.Matrix4() },
      uCarMirrorStrength: { value: 0 },
      uCarMirrorTexel: { value: new THREE.Vector2(1 / 160, 1 / 90) },
      uCarMirrorNight: { value: 0 },
      uCarMirrorWetness: { value: 0 },
      uCarMirrorClearness: { value: 1 },
      uCarMirrorSkyTop: { value: new THREE.Color().setRGB(0.165, 0.415, 0.785, THREE.SRGBColorSpace) },
      uCarMirrorSkyHorizon: { value: new THREE.Color().setRGB(0.765, 0.855, 0.915, THREE.SRGBColorSpace) },
      uCarMirrorSunDir: { value: new THREE.Vector3(0.42, 0.82, 0.38).normalize() },
      uCarMirrorSunColor: { value: new THREE.Color().setRGB(1.0, 0.94, 0.82, THREE.SRGBColorSpace) },
      uCarMirrorSunGlow: { value: 1 },
      uCarMirrorSolarPresence: { value: 1 },
    };
  }
  return _sharedUniforms;
}

export function getCarBodyMirrorFallbackTexture(): THREE.Texture {
  return _fallbackBlackTex;
}

/**
 * Resets shared mirror uniforms back to the safe black fallback (e.g., on target dispose,
 * camera teleport, or engine unmount) so WebGL never samples a freed render target.
 */
export function resetCarBodyMirrorUniforms(): void {
  if (!_sharedUniforms) return;
  _sharedUniforms.tCarMirror.value = _fallbackBlackTex;
  _sharedUniforms.uCarMirrorStrength.value = 0;
}
