import { clamp01, lerp, smoothstep } from './mathUtils';
import type { SolarLightingState } from './solarLighting';
import { easeWeatherBlend } from './weather';
import type { WeatherState, WeatherType } from './types';

export interface GodRaysState {
  enabled: boolean;
  isMoon: boolean;
  intensity: number; // 0..1 screen-space radial scattering strength
  lightDirX: number;
  lightDirY: number;
  lightDirZ: number;
  colorR: number; // normalized sRGB 0..1
  colorG: number;
  colorB: number;
  discRadius: number; // aspect-corrected screen UV radius for source extraction
  decay: number; // radial blur falloff per tap
  elevationFactor: number; // 0..1
  weatherScatter: number; // 0..1
}

export interface GodRaysScreenProjection {
  visible: boolean;
  u: number;
  v: number;
  edgeFade: number; // 0..1 smooth fade as light leaves the viewport
}

export const ZERO_GOD_RAYS: GodRaysState = {
  enabled: false,
  isMoon: false,
  intensity: 0,
  lightDirX: 0,
  lightDirY: 1,
  lightDirZ: 0,
  colorR: 1,
  colorG: 0.92,
  colorB: 0.74,
  discRadius: 0.14,
  decay: 0.955,
  elevationFactor: 0,
  weatherScatter: 0,
};

function getWeatherRayScatter(kind: WeatherType): number {
  switch (kind) {
    // Broken clouds, humid haze, and dry dust scatter produce the strongest shafts
    case 'partly_cloudy':
      return 1.0;
    case 'bochorno':
      return 0.96;
    case 'calima':
      return 0.92;
    case 'clear':
      return 0.78;
    case 'overcast':
      return 0.22;
    case 'garua':
      return 0.18;
    case 'orographic_rain':
      return 0.04;
    case 'aguacero':
    case 'storm':
    case 'hail':
      return 0.0;
    // Clear nocturnal moonbeams
    case 'night_breeze':
      return 0.56;
    case 'night_frost':
      return 0.52;
    case 'night_sereno':
      return 0.34;
    case 'night_muggy':
    case 'night_rain':
    case 'night_wind_rain':
    case 'night_fog':
      return 0.0;
    // Legacy aliases
    case 'fog':
      return 0.20;
    case 'rain':
      return 0.05;
    case 'night':
      return 0.44;
  }
}

/**
 * Pure, zero-allocation computation of occlusion-based screen-space god-ray parameters
 * driven by solar/lunar direction, Colombian weather morphology, and twilight glow.
 * View-angle gating happens automatically via `projectLightToScreenUv` in the post-process pass.
 */
export function computeGodRaysState(
  solar: Pick<
    SolarLightingState,
    | 'sunDir'
    | 'moonDir'
    | 'sunElevation'
    | 'moonElevation'
    | 'twilight01'
    | 'nightAmount'
    | 'sunDiscRgb'
    | 'rainAmount'
  >,
  weather: WeatherState,
  qualityEnabled = true,
  out?: GodRaysState
): GodRaysState {
  const res: GodRaysState = out ?? { ...ZERO_GOD_RAYS };
  if (!qualityEnabled) {
    res.enabled = false;
    res.isMoon = false;
    res.intensity = 0;
    res.elevationFactor = 0;
    res.weatherScatter = 0;
    return res;
  }

  const bt = easeWeatherBlend(weather.blend);
  const weatherScatter = lerp(
    getWeatherRayScatter(weather.current),
    getWeatherRayScatter(weather.next),
    bt
  );

  // Heavy rain naturally dampens direct beams
  const rainDamp = 1 - smoothstep(0.18, 0.72, solar.rainAmount) * 0.94;
  const effectiveScatter = weatherScatter * rainDamp;

  const isMoon = solar.sunElevation <= -0.025 && solar.moonElevation > 0.04;
  const srcDir = isMoon ? solar.moonDir : solar.sunDir;
  const elev = isMoon ? solar.moonElevation : solar.sunElevation;

  const elevationFactor = isMoon
    ? smoothstep(0.04, 0.24, elev) * 0.85
    : smoothstep(-0.02, 0.12, elev) * (0.72 + 0.28 * (1 - smoothstep(0.35, 0.92, elev)));

  const tw = clamp01(solar.twilight01);
  const goldenBoost = isMoon ? 1.0 : 1.0 + tw * 0.45;
  const baseScale = isMoon ? 0.78 : 1.0;
  const intensity = clamp01(effectiveScatter * elevationFactor * goldenBoost * baseScale);

  // Tint: warm golden sun at twilight, creamy gold by day, cool silver-blue at night
  let r: number;
  let g: number;
  let b: number;
  if (isMoon) {
    r = 0.72;
    g = 0.84;
    b = 1.0;
  } else {
    const dayR = lerp(1.0, solar.sunDiscRgb[0], 0.45);
    const dayG = lerp(0.93, solar.sunDiscRgb[1], 0.45);
    const dayB = lerp(0.74, solar.sunDiscRgb[2], 0.45);
    r = lerp(dayR, 1.0, tw * 0.72);
    g = lerp(dayG, 0.70, tw * 0.62);
    b = lerp(dayB, 0.36, tw * 0.72);
  }

  // Slight earthy-gold tint during calima
  if (!isMoon && (weather.current === 'calima' || weather.next === 'calima')) {
    const calimaT =
      weather.current === 'calima' && weather.next === 'calima'
        ? 1
        : weather.next === 'calima'
        ? bt
        : 1 - bt;
    r = lerp(r, 1.0, calimaT * 0.28);
    g = lerp(g, 0.89, calimaT * 0.28);
    b = lerp(b, 0.66, calimaT * 0.28);
  }

  // Tight emitter radius keeps rays locked strictly to visible parts of sun/moon disc & corona
  const discRadius = isMoon ? 0.068 : lerp(0.088, 0.122, tw * 0.65 + (weather.next === 'calima' ? 0.35 : 0));
  const decay = isMoon ? 0.940 : lerp(0.942, 0.958, tw);

  res.enabled = intensity > 0.015;
  res.isMoon = isMoon;
  res.intensity = intensity;
  res.lightDirX = srcDir.x;
  res.lightDirY = srcDir.y;
  res.lightDirZ = srcDir.z;
  res.colorR = r;
  res.colorG = g;
  res.colorB = b;
  res.discRadius = discRadius;
  res.decay = decay;
  res.elevationFactor = elevationFactor;
  res.weatherScatter = effectiveScatter;
  return res;
}

/**
 * Projects a far-field light direction (`camPos + dir * dist`) using a column-major
 * 4x4 view-projection matrix (Three.js Matrix4.elements layout) into screen UV space.
 * Returns `visible: false` when behind the camera or too far offscreen so the GPU pass is skipped.
 */
export function projectLightToScreenUv(
  camX: number,
  camY: number,
  camZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  vpElements: ArrayLike<number>,
  out?: GodRaysScreenProjection
): GodRaysScreenProjection {
  const res: GodRaysScreenProjection = out ?? { visible: false, u: 0.5, v: 0.5, edgeFade: 0 };
  const dist = 2000;
  const wx = camX + dirX * dist;
  const wy = camY + dirY * dist;
  const wz = camZ + dirZ * dist;

  const cx = vpElements[0] * wx + vpElements[4] * wy + vpElements[8] * wz + vpElements[12];
  const cy = vpElements[1] * wx + vpElements[5] * wy + vpElements[9] * wz + vpElements[13];
  const cw = vpElements[3] * wx + vpElements[7] * wy + vpElements[11] * wz + vpElements[15];

  if (cw <= 0.001) {
    res.visible = false;
    res.edgeFade = 0;
    return res;
  }

  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const edgeDist = Math.max(Math.abs(ndcX), Math.abs(ndcY));
  // Smoothly fade out as the sun/moon drifts beyond the viewport bezel
  const edgeFade = 1 - smoothstep(1.0, 1.72, edgeDist);
  if (edgeFade <= 0.005) {
    res.visible = false;
    res.edgeFade = 0;
    return res;
  }

  res.visible = true;
  res.u = ndcX * 0.5 + 0.5;
  res.v = ndcY * 0.5 + 0.5;
  res.edgeFade = edgeFade;
  return res;
}
