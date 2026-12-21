import type { WeatherState, WeatherType } from './types';
import { clamp01, lerp, smoothstep } from './mathUtils';

export const SOLAR_START_HOURS = 10.25;
export const SOLAR_CYCLE_DURATION_SEC = 30 * 60; // 1800 sim seconds (30 min) per gradual 24h day/night cycle
export const SOLAR_HOURS_PER_SIM_SEC = 24 / SOLAR_CYCLE_DURATION_SEC;

export type RgbTuple = [number, number, number];

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface SolarLightingState {
  solarHours: number;
  sunElevation: number; // [-1, 1]
  moonElevation: number; // [-1, 1], exact opposite of sunElevation
  daylight01: number; // 0 = night, 1 = full day
  twilight01: number; // golden hour warm glow near sunrise/sunset
  nightAmount: number; // 0 = bright day, 1 = moonlit night
  rainAmount: number; // 0..1
  hailAmount: number; // 0..1 icy hailstone intensity
  windStrength: number; // 0..1 horizontal wind slant & gust strength
  dropLength: number; // rain streak length in meters
  fallSpeed: number; // rain vertical fall speed in m/s
  clearSkyFactor: number; // 0..1 (1 = clear sky, lower when cloudy/foggy/rainy/stormy)
  sunDir: Vec3Tuple; // true sun direction unit vector
  moonDir: Vec3Tuple; // true moon direction unit vector (strictly opposite sunDir)
  keyLightDir: Vec3Tuple; // unit direction toward active shadow-casting celestial light (sun or moon)
  sunDiscVisible: boolean;
  sunDiscIntensity: number;
  sunDiscRgb: RgbTuple;
  moonDiscVisible: boolean;
  moonDiscIntensity: number;
  starVisibility: number;
  skyTopRgb: RgbTuple;
  skyHorizonRgb: RgbTuple;
  fogRgb: RgbTuple;
  fogDensity: number;
  keyLightRgb: RgbTuple;
  keyLightIntensity: number;
  hemiSkyRgb: RgbTuple;
  hemiGroundRgb: RgbTuple;
  hemiIntensity: number;
  nightBaseAmbientRgb: RgbTuple;
  nightBaseAmbientIntensity: number;
  environmentIntensity: number;
  exposure: number;
  unlitTintRgb: RgbTuple;
}

function smoothMax(a: number, b: number, k: number): number {
  const h = clamp01(0.5 + (0.5 * (b - a)) / k);
  return lerp(a, b, h) + k * h * (1 - h);
}

function lerpRgbInto(out: RgbTuple, a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  out[0] = lerp(a[0], b[0], t);
  out[1] = lerp(a[1], b[1], t);
  out[2] = lerp(a[2], b[2], t);
  return out;
}

function normalizeVec3(x: number, y: number, z: number): Vec3Tuple {
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export function wrapSolarHours(hours: number): number {
  const mod = hours % 24;
  return mod < 0 ? mod + 24 : mod;
}

function shortestSolarDelta(fromHours: number, toHours: number): number {
  let diff = wrapSolarHours(toHours) - wrapSolarHours(fromHours);
  if (diff > 12) diff -= 24;
  if (diff < -12) diff += 24;
  return diff;
}

/**
 * Advances solar time gradually and continuously with simulation time.
 * When manually toggling weather into or out of 'night', smoothly glides the sun/moon
 * along the sky arc to match the chosen state.
 */
export function stepSolarTime(
  solarHours: number,
  weather: WeatherState,
  simDt: number
): number {
  if (simDt <= 0) return wrapSolarHours(solarHours);
  const cur = wrapSolarHours(solarHours);
  const activeWeather: WeatherType = weather.blend > 0.5 ? weather.next : weather.current;

  const remainingTransitionSec =
    weather.current !== weather.next &&
    weather.transitionDurationSec !== undefined &&
    weather.transitionDurationSec > 0
      ? Math.max(0.5, weather.transitionDurationSec * (1 - clamp01(weather.blend)))
      : null;

  if (weather.current === 'night' && weather.next !== 'night') {
    const needsMorningGlide = cur < 9.4 || cur >= 19.2;
    if (needsMorningGlide) {
      const targetMorning = 9.5;
      const diff = shortestSolarDelta(cur, targetMorning);
      const speedHps =
        remainingTransitionSec !== null
          ? Math.max(0.05, Math.abs(diff) / remainingTransitionSec)
          : 11.0;
      const step = Math.sign(diff) * Math.min(Math.abs(diff), simDt * speedHps);
      return wrapSolarHours(cur + step);
    }
  } else if (weather.next === 'night' || activeWeather === 'night') {
    const needsNightGlide = cur >= 5.8 && cur < 22.4;
    if (needsNightGlide) {
      const targetNight = 22.5;
      const diff = shortestSolarDelta(cur, targetNight);
      const speedHps =
        remainingTransitionSec !== null
          ? Math.max(0.05, Math.abs(diff) / remainingTransitionSec)
          : 11.0;
      const step = Math.sign(diff) * Math.min(Math.abs(diff), simDt * speedHps);
      return wrapSolarHours(cur + step);
    }
  }

  return wrapSolarHours(cur + simDt * SOLAR_HOURS_PER_SIM_SEC);
}

/**
 * Computes sun direction along an equatorial Andean solar arc and places the Moon
 * strictly on the opposite side of the sky (-sunDir):
 * - Sun rises East (+X) ~06:00, zenith (+Y) ~12:00, sets West (-X) ~18:00.
 * - Moon rises East (+X) ~18:00, zenith (+Y) ~00:00, sets West (-X) ~06:00.
 */
export function computeSolarArc(solarHours: number): {
  sunDir: Vec3Tuple;
  moonDir: Vec3Tuple;
  keyLightDir: Vec3Tuple;
  sunElevation: number;
  moonElevation: number;
  sunLightWeight: number;
  moonLightWeight: number;
  daylight01: number;
  twilight01: number;
  solarNight01: number;
} {
  const h = wrapSolarHours(solarHours);
  const hourAngle = ((h - 12) / 24) * Math.PI * 2;
  const rawX = -Math.sin(hourAngle);
  const rawY = Math.cos(hourAngle) * Math.cos(0.24);
  const rawZ = 0.34 + Math.sin(hourAngle) * 0.14;

  const sunDir = normalizeVec3(rawX, rawY, rawZ);
  const moonDir: Vec3Tuple = {
    x: -sunDir.x,
    y: -sunDir.y,
    z: -sunDir.z,
  };
  const sunElevation = sunDir.y;
  const moonElevation = moonDir.y;

  const daylight01 = smoothstep(-0.08, 0.28, sunElevation);
  const solarNight01 = 1 - smoothstep(-0.26, 0.20, sunElevation);
  const twilight01 =
    smoothstep(-0.28, 0.02, sunElevation) * (1 - smoothstep(0.04, 0.42, sunElevation));

  // Smooth overlapping horizon weights so directional key intensity tapers smoothly without horizon cliff
  const sunLightWeight = smoothstep(-0.09, 0.24, sunElevation);
  const moonLightWeight = smoothstep(-0.06, 0.105, moonElevation);

  // Smooth C1 overhead zenith arch from setting Sun to rising Moon — tightened so low sun/moon angles track behind buildings
  const sunToMoon = smoothstep(0.11, -0.11, sunElevation);
  const dirX = lerp(sunDir.x, moonDir.x, sunToMoon);
  const dirZ = lerp(sunDir.z, moonDir.z, sunToMoon);
  const archY = Math.sin(sunToMoon * Math.PI) * 0.62;
  const baseMinY = Math.max(0.10, lerp(sunDir.y, moonDir.y, sunToMoon));
  const keyLightDir = normalizeVec3(dirX, baseMinY + archY, dirZ);

  return {
    sunDir,
    moonDir,
    keyLightDir,
    sunElevation,
    moonElevation,
    sunLightWeight,
    moonLightWeight,
    daylight01,
    twilight01,
    solarNight01,
  };
}

// Normalized sRGB color anchors (0..1) — vibrant Andean cerulean sky + warm sunlight vs crisp azure shadow fill
const DAY_SKY_TOP: RgbTuple = [0.008, 0.425, 0.865];
const DAY_SKY_HORIZON: RgbTuple = [0.365, 0.735, 0.975];
const DAY_FOG: RgbTuple = [0.44, 0.75, 0.95];
const DAY_SUN: RgbTuple = [1.0, 0.94, 0.82];
const DAY_HEMI_SKY: RgbTuple = [0.28, 0.62, 0.98];
const DAY_HEMI_GND: RgbTuple = [0.18, 0.22, 0.16];

const TWILIGHT_SKY_TOP: RgbTuple = [0.14, 0.19, 0.46];
const TWILIGHT_SKY_HORIZON: RgbTuple = [0.99, 0.52, 0.28];
const TWILIGHT_FOG: RgbTuple = [0.70, 0.45, 0.38];
const TWILIGHT_SUN: RgbTuple = [1.0, 0.62, 0.30];
const TWILIGHT_HEMI_SKY: RgbTuple = [0.80, 0.50, 0.42];
const TWILIGHT_HEMI_GND: RgbTuple = [0.22, 0.18, 0.17];

// Clear moonlit night palette: preserves cool cinema-blue night mood while keeping shadowed streets, facades, and characters readable
const NIGHT_SKY_TOP: RgbTuple = [0.025, 0.058, 0.165];
const NIGHT_SKY_HORIZON: RgbTuple = [0.095, 0.170, 0.345];
const NIGHT_FOG: RgbTuple = [0.068, 0.122, 0.265];
const NIGHT_MOON: RgbTuple = [0.82, 0.90, 1.0];
const NIGHT_HEMI_SKY: RgbTuple = [0.36, 0.49, 0.78];
const NIGHT_HEMI_GND: RgbTuple = [0.19, 0.25, 0.39];
const NIGHT_BASE_AMBIENT: RgbTuple = [0.32, 0.43, 0.67];

const RAIN_SKY_TOP: RgbTuple = [0.18, 0.23, 0.31];
const RAIN_SKY_HORIZON: RgbTuple = [0.45, 0.52, 0.60];
const RAIN_FOG: RgbTuple = [0.40, 0.47, 0.55];

const STORM_SKY_TOP: RgbTuple = [0.055, 0.085, 0.15];
const STORM_SKY_HORIZON: RgbTuple = [0.17, 0.23, 0.32];
const STORM_FOG: RgbTuple = [0.13, 0.18, 0.26];

const FOG_SKY_TOP: RgbTuple = [0.56, 0.62, 0.70];
const FOG_SKY_HORIZON: RgbTuple = [0.77, 0.81, 0.86];
const FOG_FOG: RgbTuple = [0.73, 0.77, 0.83];

// Calima: warm whitish-ochre dusty haze typical of dry Andean seasons
const CALIMA_SKY_TOP: RgbTuple = [0.66, 0.67, 0.64];
const CALIMA_SKY_HORIZON: RgbTuple = [0.85, 0.82, 0.74];
const CALIMA_FOG: RgbTuple = [0.82, 0.79, 0.71];

// Bochorno: humid slightly glowing sky anticipating afternoon convection
const BOCHORNO_SKY_HORIZON: RgbTuple = [0.68, 0.80, 0.90];
const BOCHORNO_FOG: RgbTuple = [0.66, 0.78, 0.87];

// Granizada: cold icy slate-blue tint
const HAIL_SKY_TOP: RgbTuple = [0.12, 0.17, 0.25];
const HAIL_SKY_HORIZON: RgbTuple = [0.30, 0.37, 0.48];
const HAIL_FOG: RgbTuple = [0.27, 0.34, 0.44];

// Nocturnal radiative cooling (helada): crisp pale-ice blue night & low horizon dew glow
const NIGHT_FROST_SKY_TOP: RgbTuple = [0.018, 0.056, 0.155];
const NIGHT_FROST_HORIZON: RgbTuple = [0.16, 0.28, 0.46];
const NIGHT_FROST_FOG: RgbTuple = [0.13, 0.23, 0.40];

// Nocturnal warm muggy (bochornosa): humid amber-indigo glow trapping heat
const NIGHT_MUGGY_HORIZON: RgbTuple = [0.20, 0.18, 0.24];
const NIGHT_MUGGY_FOG: RgbTuple = [0.16, 0.145, 0.20];

const WHITE_RGB: RgbTuple = [1, 1, 1];
const TWILIGHT_UNLIT_TINT: RgbTuple = [0.88, 0.76, 0.72];
const NIGHT_UNLIT_TINT: RgbTuple = [0.215, 0.285, 0.375];

function weatherModulation(kind: WeatherType): {
  rainAlpha: number;
  hailAmount: number;
  windStrength: number;
  dropLength: number;
  fallSpeed: number;
  overcast: number;
  storm: number;
  fog: number;
  calima: number;
  bochorno: number;
  frost: number;
  muggy: number;
  forcedNight: number;
  fogDensityBase: number;
} {
  switch (kind) {
    case 'clear':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.12, dropLength: 1.5, fallSpeed: 34,
        overcast: 0, storm: 0, fog: 0, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.00062,
      };
    case 'bochorno':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.04, dropLength: 1.5, fallSpeed: 34,
        overcast: 0.14, storm: 0, fog: 0, calima: 0.16, bochorno: 1, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.00145,
      };
    case 'partly_cloudy':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.22, dropLength: 1.5, fallSpeed: 34,
        overcast: 0.20, storm: 0, fog: 0, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.00086,
      };
    case 'overcast':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.24, dropLength: 1.5, fallSpeed: 34,
        overcast: 0.72, storm: 0, fog: 0.18, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.08, fogDensityBase: 0.00185,
      };
    case 'calima':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.08, dropLength: 1.5, fallSpeed: 34,
        overcast: 0.18, storm: 0, fog: 0, calima: 1, bochorno: 0.25, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.0040,
      };
    case 'garua':
      return {
        rainAlpha: 0.20, hailAmount: 0, windStrength: 0.14, dropLength: 0.85, fallSpeed: 24,
        overcast: 0.64, storm: 0, fog: 0.92, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.10, fogDensityBase: 0.0048,
      };
    case 'orographic_rain':
      return {
        rainAlpha: 0.44, hailAmount: 0, windStrength: 0.36, dropLength: 1.60, fallSpeed: 35,
        overcast: 0.76, storm: 0, fog: 0.28, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.18, fogDensityBase: 0.0026,
      };
    case 'aguacero':
      return {
        rainAlpha: 0.62, hailAmount: 0, windStrength: 0.42, dropLength: 2.30, fallSpeed: 44,
        overcast: 0.86, storm: 0.70, fog: 0.12, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.34, fogDensityBase: 0.0031,
      };
    case 'hail':
      return {
        rainAlpha: 0.56, hailAmount: 1, windStrength: 0.72, dropLength: 1.85, fallSpeed: 42,
        overcast: 0.92, storm: 0.65, fog: 0.18, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.36, fogDensityBase: 0.0033,
      };
    // Nocturnal weather profiles (never force night themselves; designed for real solar night)
    case 'night_frost':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.04, dropLength: 1.2, fallSpeed: 28,
        overcast: 0.0, storm: 0, fog: 0.24, calima: 0, bochorno: 0, frost: 1, muggy: 0, forcedNight: 0, fogDensityBase: 0.00225,
      };
    case 'night_breeze':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.44, dropLength: 1.2, fallSpeed: 28,
        overcast: 0.05, storm: 0, fog: 0, calima: 0, bochorno: 0, frost: 0.18, muggy: 0, forcedNight: 0, fogDensityBase: 0.00135,
      };
    case 'night_muggy':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.04, dropLength: 1.2, fallSpeed: 28,
        overcast: 0.56, storm: 0, fog: 0.18, calima: 0, bochorno: 0, frost: 0, muggy: 1, forcedNight: 0, fogDensityBase: 0.0024,
      };
    case 'night_rain':
      return {
        rainAlpha: 0.48, hailAmount: 0, windStrength: 0.20, dropLength: 1.65, fallSpeed: 33,
        overcast: 0.80, storm: 0.12, fog: 0.22, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.0029,
      };
    case 'night_wind_rain':
      return {
        rainAlpha: 0.58, hailAmount: 0, windStrength: 0.84, dropLength: 1.98, fallSpeed: 42,
        overcast: 0.88, storm: 0.55, fog: 0.18, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0, fogDensityBase: 0.0033,
      };
    case 'night_fog':
      return {
        rainAlpha: 0.04, hailAmount: 0, windStrength: 0.06, dropLength: 0.6, fallSpeed: 18,
        overcast: 0.62, storm: 0, fog: 1.0, calima: 0, bochorno: 0, frost: 0.18, muggy: 0, forcedNight: 0, fogDensityBase: 0.0056,
      };
    case 'night_sereno':
      return {
        rainAlpha: 0.16, hailAmount: 0, windStrength: 0.12, dropLength: 0.62, fallSpeed: 20,
        overcast: 0.36, storm: 0, fog: 0.48, calima: 0, bochorno: 0, frost: 0.45, muggy: 0, forcedNight: 0, fogDensityBase: 0.0032,
      };
    case 'rain':
      return {
        rainAlpha: 0.44, hailAmount: 0, windStrength: 0.28, dropLength: 1.75, fallSpeed: 36,
        overcast: 0.72, storm: 0, fog: 0, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.16, fogDensityBase: 0.0024,
      };
    case 'storm':
      return {
        rainAlpha: 0.68, hailAmount: 0, windStrength: 0.95, dropLength: 2.20, fallSpeed: 48,
        overcast: 0.92, storm: 1, fog: 0.08, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.44, fogDensityBase: 0.0035,
      };
    case 'fog':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.10, dropLength: 1.2, fallSpeed: 28,
        overcast: 0.55, storm: 0, fog: 1, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 0.06, fogDensityBase: 0.0046,
      };
    case 'night':
      return {
        rainAlpha: 0, hailAmount: 0, windStrength: 0.12, dropLength: 1.5, fallSpeed: 34,
        overcast: 0.04, storm: 0, fog: 0, calima: 0, bochorno: 0, frost: 0, muggy: 0, forcedNight: 1, fogDensityBase: 0.00185,
      };
  }
}

/**
 * Computes full sun-and-moon-driven global lighting (directional sun/moon, hemisphere fill, IBL intensity,
 * sky gradient, fog, and unlit LOD2/horizon tint) with a gradual realistic day/night cycle and soft moonlight.
 */
export function computeSolarLightingState(
  solarHours: number,
  weather: WeatherState
): SolarLightingState {
  const arc = computeSolarArc(solarHours);
  const wa = weatherModulation(weather.current);
  const wb = weatherModulation(weather.next);
  const rawBt = clamp01(weather.blend);
  const bt = smoothstep(0, 1, rawBt);

  // Phased atmospheric build-up: overcast clouds darken first, fog/haze creeps in next,
  // and rain/hail starts gently after clouds gather. When clearing, rain stops first while
  // clouds and mist lift gradually afterward.
  const overcastT =
    wb.overcast >= wa.overcast ? smoothstep(0.0, 0.72, rawBt) : smoothstep(0.18, 1.0, rawBt);
  const rainT =
    wb.rainAlpha >= wa.rainAlpha ? smoothstep(0.28, 1.0, rawBt) : smoothstep(0.0, 0.72, rawBt);
  const hailT =
    wb.hailAmount >= wa.hailAmount ? smoothstep(0.35, 1.0, rawBt) : smoothstep(0.0, 0.65, rawBt);
  const stormT =
    wb.storm >= wa.storm ? smoothstep(0.32, 1.0, rawBt) : smoothstep(0.0, 0.74, rawBt);
  const fogT =
    wb.fog >= wa.fog ? smoothstep(0.12, 0.92, rawBt) : smoothstep(0.10, 1.0, rawBt);
  const calimaT =
    wb.calima >= wa.calima ? smoothstep(0.08, 0.92, rawBt) : smoothstep(0.10, 1.0, rawBt);
  const bochornoT = lerp(wa.bochorno, wb.bochorno, bt);
  const frostT = lerp(wa.frost, wb.frost, bt);
  const muggyT = lerp(wa.muggy, wb.muggy, bt);

  const rainAlpha = lerp(wa.rainAlpha, wb.rainAlpha, rainT);
  const hailAmount = lerp(wa.hailAmount, wb.hailAmount, hailT);
  const windStrength = lerp(wa.windStrength, wb.windStrength, bt);
  const dropLength = lerp(wa.dropLength, wb.dropLength, rainT);
  const fallSpeed = lerp(wa.fallSpeed, wb.fallSpeed, rainT);
  const overcast = lerp(wa.overcast, wb.overcast, overcastT);
  const storm = lerp(wa.storm, wb.storm, stormT);
  const fogCover = lerp(wa.fog, wb.fog, fogT);
  const calima = lerp(wa.calima, wb.calima, calimaT);
  const forcedNight = lerp(wa.forcedNight, wb.forcedNight, bt);
  const fogDensity = lerp(
    wa.fogDensityBase,
    wb.fogDensityBase,
    clamp01(overcastT * 0.45 + fogT * 0.35 + calimaT * 0.2 + bt * 0.2)
  );

  const nightAmount = clamp01(Math.max(arc.solarNight01, forcedNight));
  const twilight = arc.twilight01 * (1 - forcedNight * 0.85);
  const sunElevationFactor = clamp01(arc.sunElevation * 1.15);

  const skyTopRgb: RgbTuple = [0, 0, 0];
  const skyHorizonRgb: RgbTuple = [0, 0, 0];
  const fogRgb: RgbTuple = [0, 0, 0];
  const keyLightRgb: RgbTuple = [0, 0, 0];
  const hemiSkyRgb: RgbTuple = [0, 0, 0];
  const hemiGroundRgb: RgbTuple = [0, 0, 0];
  const unlitTintRgb: RgbTuple = [1, 1, 1];

  // Base clear day -> twilight -> moonlit night curve
  lerpRgbInto(skyTopRgb, NIGHT_SKY_TOP, DAY_SKY_TOP, 1 - nightAmount);
  lerpRgbInto(skyTopRgb, skyTopRgb, TWILIGHT_SKY_TOP, twilight * 0.82);

  lerpRgbInto(skyHorizonRgb, NIGHT_SKY_HORIZON, DAY_SKY_HORIZON, 1 - nightAmount);
  lerpRgbInto(skyHorizonRgb, skyHorizonRgb, TWILIGHT_SKY_HORIZON, twilight * 0.88);

  lerpRgbInto(fogRgb, NIGHT_FOG, DAY_FOG, 1 - nightAmount);
  lerpRgbInto(fogRgb, fogRgb, TWILIGHT_FOG, twilight * 0.82);

  // Key directional color: warm sun by day/twilight gliding smoothly into silver-blue moonlight
  const warmSunRgb: RgbTuple = [0, 0, 0];
  lerpRgbInto(warmSunRgb, TWILIGHT_SUN, DAY_SUN, clamp01(arc.sunElevation * 3.0));
  const moonColorBlend = Math.max(smoothstep(0.02, -0.10, arc.sunElevation), forcedNight);
  lerpRgbInto(keyLightRgb, warmSunRgb, NIGHT_MOON, moonColorBlend);

  lerpRgbInto(hemiSkyRgb, NIGHT_HEMI_SKY, DAY_HEMI_SKY, 1 - nightAmount);
  lerpRgbInto(hemiSkyRgb, hemiSkyRgb, TWILIGHT_HEMI_SKY, twilight * 0.75);

  lerpRgbInto(hemiGroundRgb, NIGHT_HEMI_GND, DAY_HEMI_GND, 1 - nightAmount);
  lerpRgbInto(hemiGroundRgb, hemiGroundRgb, TWILIGHT_HEMI_GND, twilight * 0.7);

  lerpRgbInto(unlitTintRgb, NIGHT_UNLIT_TINT, WHITE_RGB, 1 - nightAmount);
  lerpRgbInto(unlitTintRgb, unlitTintRgb, TWILIGHT_UNLIT_TINT, twilight * 0.65);

  const perceptualDay = Math.pow(1 - nightAmount, 2.0);

  // Weather atmospheric damping (darkens overcast/storm/fog layers coherently with time of day)
  if (overcast > 0.01) {
    const dimDay = 0.14 + perceptualDay * 0.86;
    const targetTop: RgbTuple = [
      lerp(RAIN_SKY_TOP[0], STORM_SKY_TOP[0], storm) * dimDay,
      lerp(RAIN_SKY_TOP[1], STORM_SKY_TOP[1], storm) * dimDay,
      lerp(RAIN_SKY_TOP[2], STORM_SKY_TOP[2], storm) * dimDay,
    ];
    const targetHor: RgbTuple = [
      lerp(RAIN_SKY_HORIZON[0], STORM_SKY_HORIZON[0], storm) * dimDay,
      lerp(RAIN_SKY_HORIZON[1], STORM_SKY_HORIZON[1], storm) * dimDay,
      lerp(RAIN_SKY_HORIZON[2], STORM_SKY_HORIZON[2], storm) * dimDay,
    ];
    const targetFog: RgbTuple = [
      lerp(RAIN_FOG[0], STORM_FOG[0], storm) * dimDay,
      lerp(RAIN_FOG[1], STORM_FOG[1], storm) * dimDay,
      lerp(RAIN_FOG[2], STORM_FOG[2], storm) * dimDay,
    ];
    lerpRgbInto(skyTopRgb, skyTopRgb, targetTop, overcast * 0.85);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, targetHor, overcast * 0.85);
    lerpRgbInto(fogRgb, fogRgb, targetFog, overcast * 0.88);
    if (fogCover > 0.01) {
      lerpRgbInto(
        skyTopRgb,
        skyTopRgb,
        [FOG_SKY_TOP[0] * dimDay, FOG_SKY_TOP[1] * dimDay, FOG_SKY_TOP[2] * dimDay],
        fogCover * 0.72
      );
      lerpRgbInto(
        skyHorizonRgb,
        skyHorizonRgb,
        [FOG_SKY_HORIZON[0] * dimDay, FOG_SKY_HORIZON[1] * dimDay, FOG_SKY_HORIZON[2] * dimDay],
        fogCover * 0.78
      );
      lerpRgbInto(
        fogRgb,
        fogRgb,
        [FOG_FOG[0] * dimDay, FOG_FOG[1] * dimDay, FOG_FOG[2] * dimDay],
        fogCover * 0.82
      );
    }
    const cloudTintScale = 1 - overcast * 0.28;
    unlitTintRgb[0] *= cloudTintScale;
    unlitTintRgb[1] *= cloudTintScale;
    unlitTintRgb[2] *= cloudTintScale;
  }

  // Bochorno humid warmth & Calima dusty haze tinting
  if (bochornoT > 0.01) {
    const dimDay = 0.16 + perceptualDay * 0.84;
    lerpRgbInto(
      skyHorizonRgb,
      skyHorizonRgb,
      [BOCHORNO_SKY_HORIZON[0] * dimDay, BOCHORNO_SKY_HORIZON[1] * dimDay, BOCHORNO_SKY_HORIZON[2] * dimDay],
      bochornoT * 0.55
    );
    lerpRgbInto(
      fogRgb,
      fogRgb,
      [BOCHORNO_FOG[0] * dimDay, BOCHORNO_FOG[1] * dimDay, BOCHORNO_FOG[2] * dimDay],
      bochornoT * 0.62
    );
  }

  if (calima > 0.01) {
    const dimDay = 0.16 + perceptualDay * 0.84;
    lerpRgbInto(
      skyTopRgb,
      skyTopRgb,
      [CALIMA_SKY_TOP[0] * dimDay, CALIMA_SKY_TOP[1] * dimDay, CALIMA_SKY_TOP[2] * dimDay],
      calima * 0.68
    );
    lerpRgbInto(
      skyHorizonRgb,
      skyHorizonRgb,
      [CALIMA_SKY_HORIZON[0] * dimDay, CALIMA_SKY_HORIZON[1] * dimDay, CALIMA_SKY_HORIZON[2] * dimDay],
      calima * 0.84
    );
    lerpRgbInto(
      fogRgb,
      fogRgb,
      [CALIMA_FOG[0] * dimDay, CALIMA_FOG[1] * dimDay, CALIMA_FOG[2] * dimDay],
      calima * 0.86
    );
  }

  if (hailAmount > 0.01) {
    const dimDay = 0.16 + perceptualDay * 0.84;
    lerpRgbInto(
      skyTopRgb,
      skyTopRgb,
      [HAIL_SKY_TOP[0] * dimDay, HAIL_SKY_TOP[1] * dimDay, HAIL_SKY_TOP[2] * dimDay],
      hailAmount * 0.58
    );
    lerpRgbInto(
      skyHorizonRgb,
      skyHorizonRgb,
      [HAIL_SKY_HORIZON[0] * dimDay, HAIL_SKY_HORIZON[1] * dimDay, HAIL_SKY_HORIZON[2] * dimDay],
      hailAmount * 0.55
    );
    lerpRgbInto(
      fogRgb,
      fogRgb,
      [HAIL_FOG[0] * dimDay, HAIL_FOG[1] * dimDay, HAIL_FOG[2] * dimDay],
      hailAmount * 0.55
    );
  }

  // Nocturnal radiative frost (crisp pale-ice hue) & muggy night (warm indigo-amber blanket)
  if (frostT > 0.01 && nightAmount > 0.1) {
    const nf = frostT * smoothstep(0.1, 0.8, nightAmount);
    lerpRgbInto(skyTopRgb, skyTopRgb, NIGHT_FROST_SKY_TOP, nf * 0.7);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, NIGHT_FROST_HORIZON, nf * 0.65);
    lerpRgbInto(fogRgb, fogRgb, NIGHT_FROST_FOG, nf * 0.72);
  }
  if (muggyT > 0.01 && nightAmount > 0.1) {
    const nm = muggyT * smoothstep(0.1, 0.8, nightAmount);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, NIGHT_MUGGY_HORIZON, nm * 0.68);
    lerpRgbInto(fogRgb, fogRgb, NIGHT_MUGGY_FOG, nm * 0.74);
  }

  // Lightning flash lift during storms
  const flash = clamp01(weather.lightningFlash);
  if (flash > 0.02) {
    lerpRgbInto(skyTopRgb, skyTopRgb, DAY_SKY_HORIZON, flash * 0.65);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, DAY_SKY_HORIZON, flash * 0.75);
  }

  // Directional key light: smooth C1 curve from sunlit day -> warm twilight -> readable moonlight
  const weatherAtten = 1 - overcast * (0.58 + storm * 0.16);
  const sunPower = (1.85 + sunElevationFactor * 1.80) * arc.sunLightWeight * (1 - forcedNight * 0.92);
  const effectiveMoonWeight = Math.max(arc.moonLightWeight, forcedNight * 0.95);
  const moonPower = 0.60 * effectiveMoonWeight;
  const twilightKeyPower = 0.86 * twilight;
  const blendedKey = smoothMax(smoothMax(sunPower, twilightKeyPower, 0.32), moonPower, 0.24);
  const keyLightIntensity = blendedKey * weatherAtten + flash * 3.2;

  // Hemisphere ambient fill stays tight by day, glows warmly through sunset/dawn, and keeps shadows deep at night
  const baseHemiPower =
    lerp(0.145, 0.45 + sunElevationFactor * 0.23, perceptualDay) + twilight * 0.28;
  const hemiIntensity = baseHemiPower * (1 - overcast * 0.22) + flash * 0.8;

  // Predefined omnidirectional night ambient floor fades in gradually across the whole dusk arc
  const nightBaseAmbientIntensity =
    0.405 * smoothstep(0.08, 0.96, nightAmount) * (1 - overcast * 0.12);
  const nightBaseAmbientRgb: RgbTuple = [
    NIGHT_BASE_AMBIENT[0],
    NIGHT_BASE_AMBIENT[1],
    NIGHT_BASE_AMBIENT[2],
  ];

  // Tight daytime outdoor IBL preserves facade contrast; twilight & moonlit night stay luminous
  const baseEnvIntensity =
    lerp(0.078, 0.39 + sunElevationFactor * 0.16, perceptualDay) + twilight * 0.20;
  const environmentIntensity = baseEnvIntensity * (1 - overcast * 0.35) + flash * 0.35;

  const exposure = lerp(1.36, 1.08, 1 - nightAmount) + twilight * 0.08;
  const clearSkyFactor = clamp01(1 - overcast * 0.88);
  const sunDiscIntensity =
    clearSkyFactor * smoothstep(-0.08, 0.20, arc.sunElevation) * (1 - forcedNight * 0.95);
  const sunDiscRgb: RgbTuple = [warmSunRgb[0], warmSunRgb[1], warmSunRgb[2]];
  const moonDiscIntensity =
    clearSkyFactor * Math.max(smoothstep(-0.08, 0.22, arc.moonElevation), forcedNight * 0.85);
  const starVisibility = clearSkyFactor * smoothstep(0.22, 0.96, nightAmount);

  return {
    solarHours: wrapSolarHours(solarHours),
    sunElevation: arc.sunElevation,
    moonElevation: arc.moonElevation,
    daylight01: arc.daylight01,
    twilight01: twilight,
    nightAmount,
    rainAmount: Math.min(1, rainAlpha * 1.25),
    hailAmount,
    windStrength,
    dropLength,
    fallSpeed,
    clearSkyFactor,
    sunDir: arc.sunDir,
    moonDir: arc.moonDir,
    keyLightDir: arc.keyLightDir,
    sunDiscVisible: sunDiscIntensity > 0.02,
    sunDiscIntensity,
    sunDiscRgb,
    moonDiscVisible: moonDiscIntensity > 0.02,
    moonDiscIntensity,
    starVisibility,
    skyTopRgb,
    skyHorizonRgb,
    fogRgb,
    fogDensity,
    keyLightRgb,
    keyLightIntensity,
    hemiSkyRgb,
    hemiGroundRgb,
    hemiIntensity,
    nightBaseAmbientRgb,
    nightBaseAmbientIntensity,
    environmentIntensity,
    exposure,
    unlitTintRgb,
  };
}
