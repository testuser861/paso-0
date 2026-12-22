import { clamp, clamp01, lerp, smoothstep } from './mathUtils';
import type { WeatherState, WeatherType } from './types';

export const VOXEL_CLOUD_CELL_XZ = 26;
export const VOXEL_CLOUD_CELL_Y = 14;
export const VOXEL_CLOUD_GRID_SIZE = 44; // 44x44 lattice (~1144m x 1144m sky coverage around camera)
export const VOXEL_CLOUD_HALF_GRID = VOXEL_CLOUD_GRID_SIZE / 2;
export const VOXEL_CLOUD_MAX_LAYERS = 8;
export const VOXEL_CLOUD_TOTAL_LAYERS = 11; // max thickness (8) + vertical altitude lift headroom
export const VOXEL_CLOUD_PADDED_LAYERS = VOXEL_CLOUD_TOTAL_LAYERS + 2; // +1 air pad below & +1 above for closed smooth shells
export const VOXEL_CLOUD_MIN_ALTITUDE_M = 112; // strict floor so clouds never sit too low over buildings/hills
export const VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M = 1300; // matches public/maps/aburra/manifest.json heightBase
export const VALLE_CLOUD_MIN_MASL = 2400; // ~900m above Medellín (~1,500 m s.n.m.)
export const VALLE_CLOUD_MAX_MASL = 3000; // ~1,500m above Medellín (~1,500 m s.n.m.)
export const VALLE_CLOUD_WORLD_SCALE = 2.0; // shared world scale across Valle LOD 0 / LOD 1 / LOD 2 rings
// Valle de Aburrá horizon LOD 2 ring (local coords scaled by VALLE_CLOUD_WORLD_SCALE -> ~16.6 km radius)
export const VALLE_CLOUD_HORIZON_CELL_XZ = 400; // 800m world cell
export const VALLE_CLOUD_HORIZON_GRID_SIZE = 44; // ~35.2 km world diameter (~17.6 km radius)
export const VALLE_CLOUD_HORIZON_MAX_QUADS = 16000;
export const VALLE_CLOUD_HORIZON_INNER_SKIP_M = 1250; // 2,500m world (safely inside LOD 1 outer core)
export const VALLE_CLOUD_HORIZON_INNER_FADE_START_M = 1425; // 2,850m world
export const VALLE_CLOUD_HORIZON_INNER_FADE_END_M = 1910; // 3,820m world
export const VALLE_CLOUD_HORIZON_OUTER_FADE_START_M = 5900; // 11,800m world
export const VALLE_CLOUD_HORIZON_OUTER_FADE_END_M = 8000; // 16,000m world (~4–5 deg above horizon)
export const VOXEL_CLOUD_MAX_QUADS = 24000;
export const VOXEL_CLOUD_MAX_VERTS = 24000;
export const VOXEL_CLOUD_MAX_INDICES = VOXEL_CLOUD_MAX_QUADS * 6;

// Distant horizon LOD 1 ring (4x coarser XZ, same Y layers, same spawn seed & density algorithm!)
export const VOXEL_CLOUD_FAR_CELL_XZ = 104;
export const VOXEL_CLOUD_FAR_GRID_SIZE = 40; // ~4160m diameter (~2080m radius, fits inside skyDome=2200 & far=2400)
export const VOXEL_CLOUD_FAR_MAX_QUADS = 14000;
export const VOXEL_CLOUD_FAR_INNER_SKIP_M = 300; // safely behind LOD 0 opaque core (0..405m)

// Seamless annular cross-fade radii (meters from camera)
export const VOXEL_CLOUD_NEAR_FADE_START_M = 405;
export const VOXEL_CLOUD_NEAR_FADE_END_M = 535;
export const VOXEL_CLOUD_FAR_INNER_FADE_START_M = 385;
export const VOXEL_CLOUD_FAR_INNER_FADE_END_M = 530;
export const VOXEL_CLOUD_FAR_OUTER_FADE_START_M = 1480;
export const VOXEL_CLOUD_FAR_OUTER_FADE_END_M = 1980;

export interface VoxelCloudWeatherParams {
  coverage: number; // 0..1 fraction of sky filled
  threshold: number; // density cutoff derived from coverage
  baseAltitudeM: number; // world Y minimum floor of layer 0 base (always >= VOXEL_CLOUD_MIN_ALTITUDE_M)
  altitudeLiftLayers: number; // vertical band variation in discrete voxel layers above baseAltitudeM
  maxLayers: number; // 1..VOXEL_CLOUD_MAX_LAYERS
  macroFreq: number; // world-space frequency of cloud patches (lower = wider decks)
  detailFreq: number; // world-space frequency of morphing lobes/wisps
  verticalSquash: number; // vertical shaping exponent / profile factor
  anvilSpread: number; // 0..1 top-layer cumulonimbus mushroom flare
  baseFlatness: number; // 0..1 how sharp/flat the cloud base is
  windSpeedX: number; // m/s drift X
  windSpeedZ: number; // m/s drift Z
  morphRate: number; // how fast shapes evolve as clouds travel
  opacity: number; // final alpha multiplier
  baseDarkness: number; // 0..0.78 moisture darkening for rain/storm bases
  silverLining: number; // 0..1 forward Mie scattering edge glow strength
  lightningScatter: number; // 0..1 internal storm thunder glow multiplier
}

export interface VoxelCloudSpawnSeed {
  /** Decorrelated noise-domain offsets so cloud shapes and positions are unique every session */
  macroOffsetX: number;
  macroOffsetZ: number;
  detailOffsetX: number;
  detailOffsetZ: number;
  altOffsetX: number;
  altOffsetZ: number;
  phaseY: number;
  /** Per-session cloud amount bias in [-0.15, +0.16] (gracefully scaled per weather type) */
  coverageBias: number;
  /** Per-session cloud bank scale factor in [0.80, 1.28] (bigger vs. smaller scattered puffs) */
  scaleJitter: number;
  /** Gentle safe altitude offset in meters (never dips below VOXEL_CLOUD_MIN_ALTITUDE_M) */
  altitudeShiftM: number;
}

export const NEUTRAL_VOXEL_CLOUD_SEED: VoxelCloudSpawnSeed = {
  macroOffsetX: 0,
  macroOffsetZ: 0,
  detailOffsetX: 0,
  detailOffsetZ: 0,
  altOffsetX: 0,
  altOffsetZ: 0,
  phaseY: 0,
  coverageBias: 0,
  scaleJitter: 1,
  altitudeShiftM: 0,
};

/**
 * Generates a fresh randomized cloud seed at game spawn so every session starts with
 * distinct cloud silhouettes, cloud counts/coverage, puff sizes, and sky layouts.
 */
export function createVoxelCloudSpawnSeed(rng: () => number = Math.random): VoxelCloudSpawnSeed {
  const randRange = (min: number, max: number) => min + rng() * (max - min);
  // Wide noise-domain jumps keep precision clean while preventing repeat sky layouts
  return {
    macroOffsetX: randRange(-180, 180),
    macroOffsetZ: randRange(-180, 180),
    detailOffsetX: randRange(-180, 180),
    detailOffsetZ: randRange(-180, 180),
    altOffsetX: randRange(-120, 120),
    altOffsetZ: randRange(-120, 120),
    phaseY: randRange(0, 64),
    coverageBias: randRange(-0.15, 0.16),
    scaleJitter: randRange(0.80, 1.28),
    altitudeShiftM: randRange(-6, 12),
  };
}

interface CloudAnchorProfile {
  coverage: number;
  baseAltitudeM: number;
  altitudeLiftLayers: number;
  maxLayers: number;
  macroFreq: number;
  detailFreq: number;
  verticalSquash: number;
  anvilSpread: number;
  baseFlatness: number;
  windSpeedX: number;
  windSpeedZ: number;
  morphRate: number;
  opacity: number;
  baseDarkness: number;
  silverLining: number;
  lightningScatter: number;
}

const CLOUD_PROFILES: Record<WeatherType, CloudAnchorProfile> = {
  // Sol picante: high crisp sparse white cumulus with vast cerulean Andean sky
  clear: {
    coverage: 0.24,
    baseAltitudeM: 184,
    altitudeLiftLayers: 4,
    maxLayers: 4,
    macroFreq: 0.0056,
    detailFreq: 0.014,
    verticalSquash: 0.98,
    anvilSpread: 0.06,
    baseFlatness: 0.74,
    windSpeedX: 0.62,
    windSpeedZ: 0.18,
    morphRate: 0.0075,
    opacity: 0.95,
    baseDarkness: 0.02,
    silverLining: 0.95,
    lightningScatter: 0.0,
  },
  // Bochorno / sol pesado: humid slow-drifting swelling cumulus anticipating afternoon rain
  bochorno: {
    coverage: 0.48,
    baseAltitudeM: 162,
    altitudeLiftLayers: 4,
    maxLayers: 6,
    macroFreq: 0.0044,
    detailFreq: 0.0118,
    verticalSquash: 1.22,
    anvilSpread: 0.26,
    baseFlatness: 0.82,
    windSpeedX: 0.18, // Almost windless heavy air
    windSpeedZ: 0.08,
    morphRate: 0.010,
    opacity: 0.94,
    baseDarkness: 0.18,
    silverLining: 0.88,
    lightningScatter: 0.0,
  },
  // Sol y sombra: balanced Andean partly cloudy drifting puffs
  partly_cloudy: {
    coverage: 0.46,
    baseAltitudeM: 168,
    altitudeLiftLayers: 4,
    maxLayers: 5,
    macroFreq: 0.0048,
    detailFreq: 0.0132,
    verticalSquash: 1.06,
    anvilSpread: 0.14,
    baseFlatness: 0.80,
    windSpeedX: 0.92,
    windSpeedZ: 0.28,
    morphRate: 0.0095,
    opacity: 0.96,
    baseDarkness: 0.10,
    silverLining: 0.86,
    lightningScatter: 0.0,
  },
  // Encapotado / gris: uniform closed grey stratus blanket blocking direct sun
  overcast: {
    coverage: 0.86,
    baseAltitudeM: 136,
    altitudeLiftLayers: 2,
    maxLayers: 4,
    macroFreq: 0.0029,
    detailFreq: 0.0092,
    verticalSquash: 0.72,
    anvilSpread: 0.08,
    baseFlatness: 0.90,
    windSpeedX: 0.82,
    windSpeedZ: 0.26,
    morphRate: 0.0072,
    opacity: 0.96,
    baseDarkness: 0.36,
    silverLining: 0.35,
    lightningScatter: 0.0,
  },
  // Calima / brumoso: thin wispy high haze veiled by dusty air
  calima: {
    coverage: 0.22,
    baseAltitudeM: 176,
    altitudeLiftLayers: 3,
    maxLayers: 2,
    macroFreq: 0.0040,
    detailFreq: 0.0098,
    verticalSquash: 0.48,
    anvilSpread: 0.0,
    baseFlatness: 0.50,
    windSpeedX: 0.26,
    windSpeedZ: 0.10,
    morphRate: 0.0045,
    opacity: 0.56,
    baseDarkness: 0.10,
    silverLining: 0.40,
    lightningScatter: 0.0,
  },
  // Garúa / paramuno: low dense wet mountain mist banks
  garua: {
    coverage: 0.78,
    baseAltitudeM: 118,
    altitudeLiftLayers: 2,
    maxLayers: 3,
    macroFreq: 0.0030,
    detailFreq: 0.0086,
    verticalSquash: 0.50,
    anvilSpread: 0.0,
    baseFlatness: 0.68,
    windSpeedX: 0.52,
    windSpeedZ: 0.18,
    morphRate: 0.0068,
    opacity: 0.86,
    baseDarkness: 0.26,
    silverLining: 0.38,
    lightningScatter: 0.0,
  },
  // Lluvia orográfica (de ladera): persistent thick slope-hugging nimbostratus
  orographic_rain: {
    coverage: 0.84,
    baseAltitudeM: 124,
    altitudeLiftLayers: 2,
    maxLayers: 5,
    macroFreq: 0.0031,
    detailFreq: 0.0102,
    verticalSquash: 1.02,
    anvilSpread: 0.22,
    baseFlatness: 0.90,
    windSpeedX: 1.48,
    windSpeedZ: 0.52,
    morphRate: 0.0135,
    opacity: 0.97,
    baseDarkness: 0.48,
    silverLining: 0.42,
    lightningScatter: 0.05,
  },
  // Aguacero convectivo: towering cumulonimbus anvil cells
  aguacero: {
    coverage: 0.88,
    baseAltitudeM: 122,
    altitudeLiftLayers: 3,
    maxLayers: 8,
    macroFreq: 0.0028,
    detailFreq: 0.0110,
    verticalSquash: 1.42,
    anvilSpread: 0.76,
    baseFlatness: 0.94,
    windSpeedX: 1.85,
    windSpeedZ: 0.64,
    morphRate: 0.022,
    opacity: 0.98,
    baseDarkness: 0.62,
    silverLining: 0.48,
    lightningScatter: 0.68,
  },
  // Granizada andina: cold heavy icy blue-slate cumulonimbus deck
  hail: {
    coverage: 0.92,
    baseAltitudeM: 118,
    altitudeLiftLayers: 2,
    maxLayers: 8,
    macroFreq: 0.0027,
    detailFreq: 0.0108,
    verticalSquash: 1.40,
    anvilSpread: 0.82,
    baseFlatness: 0.95,
    windSpeedX: 2.35,
    windSpeedZ: 0.85,
    morphRate: 0.024,
    opacity: 0.98,
    baseDarkness: 0.66,
    silverLining: 0.42,
    lightningScatter: 0.58,
  },
  // Low mountain stratus / mist banks (legacy alias)
  fog: {
    coverage: 0.68,
    baseAltitudeM: 122,
    altitudeLiftLayers: 2,
    maxLayers: 2,
    macroFreq: 0.0032,
    detailFreq: 0.0086,
    verticalSquash: 0.44,
    anvilSpread: 0.0,
    baseFlatness: 0.56,
    windSpeedX: 0.42,
    windSpeedZ: 0.14,
    morphRate: 0.0055,
    opacity: 0.80,
    baseDarkness: 0.16,
    silverLining: 0.46,
    lightningScatter: 0.0,
  },
  // Rain nimbostratus + congestus (legacy alias)
  rain: {
    coverage: 0.78,
    baseAltitudeM: 132,
    altitudeLiftLayers: 3,
    maxLayers: 5,
    macroFreq: 0.0035,
    detailFreq: 0.0108,
    verticalSquash: 1.08,
    anvilSpread: 0.28,
    baseFlatness: 0.88,
    windSpeedX: 1.45,
    windSpeedZ: 0.48,
    morphRate: 0.015,
    opacity: 0.96,
    baseDarkness: 0.46,
    silverLining: 0.52,
    lightningScatter: 0.10,
  },
  // Tormenta eléctrica y vendaval: massive dark low decks with fierce wind
  storm: {
    coverage: 0.94,
    baseAltitudeM: 116,
    altitudeLiftLayers: 2,
    maxLayers: 8,
    macroFreq: 0.0025,
    detailFreq: 0.0102,
    verticalSquash: 1.46,
    anvilSpread: 0.88,
    baseFlatness: 0.96,
    windSpeedX: 3.15,
    windSpeedZ: 1.15,
    morphRate: 0.028,
    opacity: 0.98,
    baseDarkness: 0.72,
    silverLining: 0.34,
    lightningScatter: 1.0,
  },
  // Moonlit high altocumulus (legacy alias)
  night: {
    coverage: 0.28,
    baseAltitudeM: 185,
    altitudeLiftLayers: 4,
    maxLayers: 3,
    macroFreq: 0.0056,
    detailFreq: 0.0132,
    verticalSquash: 0.76,
    anvilSpread: 0.06,
    baseFlatness: 0.62,
    windSpeedX: 0.58,
    windSpeedZ: 0.18,
    morphRate: 0.0068,
    opacity: 0.78,
    baseDarkness: 0.18,
    silverLining: 0.95,
    lightningScatter: 0.0,
  },
  // Noche helada (enfriamiento radiativo): practically cloudless so heat escapes fast
  night_frost: {
    coverage: 0.08,
    baseAltitudeM: 210,
    altitudeLiftLayers: 3,
    maxLayers: 2,
    macroFreq: 0.0064,
    detailFreq: 0.015,
    verticalSquash: 0.45,
    anvilSpread: 0.0,
    baseFlatness: 0.48,
    windSpeedX: 0.16,
    windSpeedZ: 0.05,
    morphRate: 0.0038,
    opacity: 0.52,
    baseDarkness: 0.08,
    silverLining: 0.92,
    lightningScatter: 0.0,
  },
  // Noche estrellada con brisa catabática: sparse high fast-drifting tufts
  night_breeze: {
    coverage: 0.20,
    baseAltitudeM: 192,
    altitudeLiftLayers: 4,
    maxLayers: 3,
    macroFreq: 0.0054,
    detailFreq: 0.014,
    verticalSquash: 0.68,
    anvilSpread: 0.04,
    baseFlatness: 0.60,
    windSpeedX: 1.55,
    windSpeedZ: 0.62,
    morphRate: 0.0105,
    opacity: 0.72,
    baseDarkness: 0.14,
    silverLining: 0.98,
    lightningScatter: 0.0,
  },
  // Noche cálida y bochornosa: low stagnant cloud blanket trapping daytime warmth
  night_muggy: {
    coverage: 0.68,
    baseAltitudeM: 138,
    altitudeLiftLayers: 2,
    maxLayers: 4,
    macroFreq: 0.0034,
    detailFreq: 0.0098,
    verticalSquash: 0.76,
    anvilSpread: 0.10,
    baseFlatness: 0.86,
    windSpeedX: 0.14,
    windSpeedZ: 0.05,
    morphRate: 0.0046,
    opacity: 0.90,
    baseDarkness: 0.34,
    silverLining: 0.40,
    lightningScatter: 0.0,
  },
  // Lluvia nocturna prolongada: uniform stabilized rain deck
  night_rain: {
    coverage: 0.88,
    baseAltitudeM: 126,
    altitudeLiftLayers: 2,
    maxLayers: 5,
    macroFreq: 0.0029,
    detailFreq: 0.0096,
    verticalSquash: 0.94,
    anvilSpread: 0.18,
    baseFlatness: 0.92,
    windSpeedX: 0.72,
    windSpeedZ: 0.24,
    morphRate: 0.0085,
    opacity: 0.96,
    baseDarkness: 0.56,
    silverLining: 0.34,
    lightningScatter: 0.0,
  },
  // Lluvia por choque de vientos en valles y laderas: turbulent wind-driven storm deck
  night_wind_rain: {
    coverage: 0.90,
    baseAltitudeM: 120,
    altitudeLiftLayers: 3,
    maxLayers: 7,
    macroFreq: 0.0027,
    detailFreq: 0.0112,
    verticalSquash: 1.30,
    anvilSpread: 0.64,
    baseFlatness: 0.94,
    windSpeedX: 2.75,
    windSpeedZ: 1.05,
    morphRate: 0.025,
    opacity: 0.98,
    baseDarkness: 0.68,
    silverLining: 0.38,
    lightningScatter: 0.48,
  },
  // Noche de niebla cerrada: low thick condensing stratus mist
  night_fog: {
    coverage: 0.74,
    baseAltitudeM: 114,
    altitudeLiftLayers: 1,
    maxLayers: 2,
    macroFreq: 0.0028,
    detailFreq: 0.0082,
    verticalSquash: 0.42,
    anvilSpread: 0.0,
    baseFlatness: 0.58,
    windSpeedX: 0.18,
    windSpeedZ: 0.06,
    morphRate: 0.0040,
    opacity: 0.84,
    baseDarkness: 0.30,
    silverLining: 0.28,
    lightningScatter: 0.0,
  },
  // Sereno / lluvia de madrugada: wispy cold pre-dawn mist deck
  night_sereno: {
    coverage: 0.54,
    baseAltitudeM: 124,
    altitudeLiftLayers: 2,
    maxLayers: 2,
    macroFreq: 0.0036,
    detailFreq: 0.0094,
    verticalSquash: 0.46,
    anvilSpread: 0.0,
    baseFlatness: 0.62,
    windSpeedX: 0.34,
    windSpeedZ: 0.12,
    morphRate: 0.0052,
    opacity: 0.74,
    baseDarkness: 0.20,
    silverLining: 0.44,
    lightningScatter: 0.0,
  },
};

/**
 * Computes smoothly blended procedural voxel cloud morphology and motion parameters
 * for the active weather transition and solar state.
 */
export function computeVoxelCloudWeatherParams(
  weather: WeatherState,
  nightAmount = 0,
  twilight01 = 0,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): VoxelCloudWeatherParams {
  const a = CLOUD_PROFILES[weather.current];
  const b = CLOUD_PROFILES[weather.next];
  const rawT = clamp01(weather.blend);
  // Clouds gather ahead of approaching rain/storms/fog and linger briefly while clearing
  const t =
    b.coverage >= a.coverage ? smoothstep(0.0, 0.78, rawT) : smoothstep(0.16, 1.0, rawT);

  const lightningScatter = clamp01(lerp(a.lightningScatter, b.lightningScatter, t));
  const nightClearShift = clamp01(nightAmount) * (1 - lightningScatter);
  const baseCoverage = lerp(a.coverage, b.coverage, t) - nightClearShift * 0.04;
  // Let clear/night skies vary freely from sparse to partly cloudy while keeping storms ominously dense
  const biasWeight = lerp(1.0, 0.35, clamp01(baseCoverage * 0.9 - 0.15));
  const minCov = lerp(0.14, 0.72, lightningScatter);
  const coverage = clamp(baseCoverage + seed.coverageBias * biasWeight, minCov, 0.96);

  // Higher coverage lowers the noise density threshold so larger/more connected clouds emerge organically
  const threshold = clamp(0.68 - coverage * 0.42, 0.24, 0.64);
  const rawMaxLayers = lerp(a.maxLayers, b.maxLayers, t);
  const maxLayers = clamp(Math.round(rawMaxLayers), 1, VOXEL_CLOUD_MAX_LAYERS);
  const rawLift = lerp(a.altitudeLiftLayers, b.altitudeLiftLayers, t);
  const altitudeLiftLayers = clamp(
    Math.round(rawLift),
    0,
    Math.max(0, VOXEL_CLOUD_TOTAL_LAYERS - maxLayers)
  );
  const scaleJ = clamp(seed.scaleJitter, 0.72, 1.40);

  return {
    coverage,
    threshold,
    baseAltitudeM: Math.max(
      VOXEL_CLOUD_MIN_ALTITUDE_M,
      lerp(a.baseAltitudeM, b.baseAltitudeM, t) + seed.altitudeShiftM
    ),
    altitudeLiftLayers,
    maxLayers,
    macroFreq: lerp(a.macroFreq, b.macroFreq, t) * scaleJ,
    detailFreq: lerp(a.detailFreq, b.detailFreq, t) * (0.5 + 0.5 * scaleJ),
    verticalSquash: lerp(a.verticalSquash, b.verticalSquash, t),
    anvilSpread: lerp(a.anvilSpread, b.anvilSpread, t),
    baseFlatness: lerp(a.baseFlatness, b.baseFlatness, t),
    windSpeedX: lerp(a.windSpeedX, b.windSpeedX, t),
    windSpeedZ: lerp(a.windSpeedZ, b.windSpeedZ, t),
    morphRate: lerp(a.morphRate, b.morphRate, t),
    opacity: clamp(lerp(a.opacity, b.opacity, t), 0.25, 0.98),
    baseDarkness: clamp(lerp(a.baseDarkness, b.baseDarkness, t), 0, 0.78),
    silverLining: clamp(
      lerp(a.silverLining, b.silverLining, t) + clamp01(twilight01) * 0.16,
      0.1,
      1.15
    ),
    lightningScatter,
  };
}

/**
 * Baseline Valle de Aburrá cloud base altitudes (m s.n.m., neutral midday before diurnal lift).
 * Keeps low stratus/mist/storms near 2,400–2,550 m s.n.m. (~900–1,050 m above Medellín floor ~1,500 m)
 * and fair-weather/clear cumulus near 2,740–2,920 m s.n.m. (~1,240–1,420 m above Medellín floor).
 */
export const VALLE_CLOUD_BASE_MASL: Record<WeatherType, number> = {
  night_fog: 2430,
  garua: 2450,
  storm: 2460,
  hail: 2465,
  night_wind_rain: 2475,
  aguacero: 2485,
  fog: 2490,
  orographic_rain: 2500,
  night_sereno: 2510,
  night_rain: 2525,
  rain: 2560,
  overcast: 2600,
  night_muggy: 2620,
  bochorno: 2680,
  partly_cloudy: 2740,
  calima: 2800,
  night: 2820,
  clear: 2840,
  night_breeze: 2860,
  night_frost: 2920,
};

/**
 * Computes the realistic Valle de Aburrá cloud base altitude in m s.n.m. (clamped to 2,400–3,000 m),
 * smoothly interpolating active weather transitions and applying diurnal solar heating lift
 * (lowest pre-dawn/night, highest around 14:00 afternoon solar peak, dampened under storms/overcast).
 */
export function computeValleCloudBaseAltitudeMASL(
  weather: WeatherState,
  solarHours = 12,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): number {
  const a = CLOUD_PROFILES[weather.current];
  const b = CLOUD_PROFILES[weather.next];
  const rawT = clamp01(weather.blend);
  const t =
    b.coverage >= a.coverage ? smoothstep(0.0, 0.78, rawT) : smoothstep(0.16, 1.0, rawT);

  const baseMasl = lerp(VALLE_CLOUD_BASE_MASL[weather.current], VALLE_CLOUD_BASE_MASL[weather.next], t);
  const lightningScatter = clamp01(lerp(a.lightningScatter, b.lightningScatter, t));
  const baseDarkness = clamp01(lerp(a.baseDarkness, b.baseDarkness, t));

  // Diurnal LCL heating curve: lowest ~02:00-05:00, highest ~14:00 after solar heating of valley slopes
  const wrappedHour = ((solarHours % 24) + 24) % 24;
  const diurnalWave = Math.cos(((wrappedHour - 14.0) / 24.0) * Math.PI * 2.0);
  const sunExposure = clamp01(1.0 - lightningScatter * 0.7 - baseDarkness * 0.55);
  const diurnalAmpM = lerp(45, 130, sunExposure);
  const diurnalLiftM = diurnalWave * diurnalAmpM;

  const seedJitterM = seed.altitudeShiftM * 2.5;
  return clamp(baseMasl + diurnalLiftM + seedJitterM, VALLE_CLOUD_MIN_MASL, VALLE_CLOUD_MAX_MASL);
}

/**
 * Converts the Valle de Aburrá cloud base altitude from m s.n.m. into world game Y
 * (gameY = altitudeMASL - heightBaseM; e.g. heightBaseM=1300 -> 1,100..1,700 m game Y).
 */
export function computeValleCloudBaseAltitudeY(
  weather: WeatherState,
  solarHours = 12,
  heightBaseM: number = VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): number {
  const safeHeightBase = Number.isFinite(heightBaseM)
    ? heightBaseM
    : VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M;
  return computeValleCloudBaseAltitudeMASL(weather, solarHours, seed) - safeHeightBase;
}

export interface VoxelCloudLightingWeights {
  /** Multiplier applied to base water-droplet cloud albedo (1.0 day -> ~0.22 night) */
  albedoScale: number;
  /** Blend factor toward bright sky-blue clear-day undersides (0.38 day -> 0.0 night) */
  dayUndersideMix: number;
  /** Blend factor toward pure white zenith scattering (0.58 day -> 0.0 night) */
  zenithWhiteMix: number;
  /** Minimum ambient floor inside hemisphere term (0.32 day -> 0.03 night) */
  hemiBaseFloor: number;
  /** Scale on directional sun/moon key intensity (0.34 day -> 0.14 night) */
  directKeyScale: number;
  /** Scale on omnidirectional night ambient floor so clouds stay deep midnight slate */
  nightFloorScale: number;
  /** Scale on forward Mie silver-lining edge scattering (1.0 day -> 0.12 night) */
  silverLiningScale: number;
  /** Minimum constant factor inside Fresnel rim scattering (0.60 day -> 0.04 night) */
  rimBaseFloor: number;
  /** Smooth 0..1 blend toward sky-matched dark night shading (0 day -> 1 night) */
  nightShadeBlend: number;
}

/**
 * Computes C1-smooth shader lighting weights across the full 24h day/night cycle so clouds
 * stay bright and fluffy by day, blush warmly during sunrise/sunset, and darken dramatically
 * into moody midnight slate-indigo silhouettes at night.
 */
export function computeVoxelCloudLightingWeights(
  nightAmount: number,
  twilight01 = 0
): VoxelCloudLightingWeights {
  const n = clamp01(nightAmount);
  const tw = clamp01(twilight01);
  // solar.nightAmount is already C1-smoothstepped across the full dusk/dawn window, so
  // driving weights directly from n avoids double-smoothstep steepening right at sunset.
  const t = n;
  const deepNight = smoothstep(0.06, 0.98, n);

  return {
    albedoScale: lerp(1.0, 0.56, t),
    dayUndersideMix: lerp(0.38, 0.10, deepNight),
    zenithWhiteMix: lerp(0.58, 0.14, deepNight),
    hemiBaseFloor: lerp(0.32, 0.18, t),
    directKeyScale: lerp(0.34, 0.24, t) + tw * 0.04,
    nightFloorScale: lerp(0.24, 0.46, deepNight),
    silverLiningScale: lerp(1.0, 0.48, deepNight) + tw * 0.08 * (1 - deepNight),
    rimBaseFloor: lerp(0.60, 0.26, deepNight),
    nightShadeBlend: t,
  };
}

// Fast deterministic 3D lattice hash in [0, 1] (zero allocations)
function hash3(ix: number, iy: number, iz: number): number {
  let n =
    (Math.imul(ix, 374761393) +
      Math.imul(iy, 668265263) +
      Math.imul(iz, 2147483647)) |
    0;
  n = Math.imul(n ^ (n >>> 13), 1274126177) | 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Smooth deterministic 3D value noise in [0, 1].
 */
export function valueNoise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * fx;
  const nx10 = n010 + (n110 - n010) * fx;
  const nx01 = n001 + (n101 - n001) * fx;
  const nx11 = n011 + (n111 - n011) * fx;

  const nxy0 = nx00 + (nx10 - nx00) * fy;
  const nxy1 = nx01 + (nx11 - nx01) * fy;

  return nxy0 + (nxy1 - nxy0) * fz;
}

/**
 * Layered 3D fractional Brownian motion (FBM) in [0, 1].
 */
export function sampleCloudFbm3D(
  x: number,
  y: number,
  z: number,
  octaves = 3
): number {
  let sum = 0;
  let amp = 0.54;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise3D(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.48;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * Evaluates raw cloud density in [0..1] for continuous world coordinates `(wx, layerIdx, wz)`.
 * Shared identically by near high-detail LOD 0 and distant horizon LOD 1 rings.
 */
export function evaluateCloudVoxelDensityAtWorld(
  wx: number,
  layerIdx: number,
  wz: number,
  params: VoxelCloudWeatherParams,
  morphTime: number,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED,
  detailWeight = 1
): number {
  const maxL = Math.max(1, params.maxLayers);
  if (layerIdx < 0 || layerIdx >= maxL) return 0;

  const h01 = maxL > 1 ? layerIdx / (maxL - 1) : 0.35;

  const macro = sampleCloudFbm3D(
    wx * params.macroFreq + seed.macroOffsetX,
    morphTime * 0.24 + seed.phaseY,
    wz * params.macroFreq + seed.macroOffsetZ,
    2
  );

  // Coarse distant LOD tiers filter sub-grid high-frequency detail to prevent Nyquist sliver aliasing
  let detail = macro * 0.85;
  if (detailWeight > 0.01) {
    const warpX =
      (valueNoise3D(
        wx * params.detailFreq * 0.48 + 17.3 + seed.detailOffsetX,
        morphTime * 0.32 + seed.phaseY * 0.7,
        wz * params.detailFreq * 0.48 - 9.1 + seed.detailOffsetZ
      ) -
        0.5) *
      1.1;
    const warpZ =
      (valueNoise3D(
        wx * params.detailFreq * 0.48 - 11.7 + seed.detailOffsetZ,
        morphTime * 0.32 + 5.2 + seed.phaseY * 0.7,
        wz * params.detailFreq * 0.48 + 13.4 - seed.detailOffsetX
      ) -
        0.5) *
      1.1;
    const rawDetail = sampleCloudFbm3D(
      wx * params.detailFreq + warpX + seed.detailOffsetX,
      layerIdx * 0.4 + morphTime * 0.48 + seed.phaseY * 1.3,
      wz * params.detailFreq + warpZ + seed.detailOffsetZ,
      2
    );
    detail = lerp(0.50, rawDetail, clamp01(detailWeight));
  } else {
    detail = 0.50;
  }

  const baseCut = lerp(0.76, 1.0, params.baseFlatness);
  const bottomFactor = layerIdx === 0 ? baseCut : 1.0;
  const domeTaper = Math.pow(
    Math.max(0, 1 - h01 * 0.88),
    lerp(1.45, 0.68, clamp01(params.verticalSquash * 0.62))
  );
  const anvilFlare =
    params.anvilSpread *
    smoothstep(0.55, 0.96, h01) *
    (layerIdx === maxL - 1 ? 0.62 : 1.0) *
    0.44;

  const heightProfile = bottomFactor * clamp01(domeTaper + anvilFlare);

  const baseField = macro * 0.72 + detail * 0.32;
  const coreBoost = smoothstep(0.36, 0.80, macro) * 0.28 * params.verticalSquash;
  const raw = baseField * (0.46 + 0.54 * heightProfile) + coreBoost * (1 - h01 * 0.42);
  return clamp01(raw);
}

/**
 * Evaluates raw cloud density in [0..1] for a near-lattice cell `(latticeX, layerIdx, latticeZ)`.
 */
export function evaluateCloudVoxelDensity(
  latticeX: number,
  layerIdx: number,
  latticeZ: number,
  params: VoxelCloudWeatherParams,
  morphTime: number,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): number {
  return evaluateCloudVoxelDensityAtWorld(
    latticeX * VOXEL_CLOUD_CELL_XZ,
    layerIdx,
    latticeZ * VOXEL_CLOUD_CELL_XZ,
    params,
    morphTime,
    seed
  );
}

/**
 * Computes a deterministic, world-locked discrete altitude lift offset (in voxel layers)
 * for continuous world coordinates `(wx, wz)` shared by all LOD tiers.
 */
export function computeCloudColumnBaseLayerAtWorld(
  wx: number,
  wz: number,
  params: VoxelCloudWeatherParams,
  morphTime: number,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): number {
  const maxLift = clamp(
    params.altitudeLiftLayers,
    0,
    Math.max(0, VOXEL_CLOUD_TOTAL_LAYERS - Math.max(1, params.maxLayers))
  );
  if (maxLift <= 0) return 0;
  const altNoise = sampleCloudFbm3D(
    wx * 0.0019 + 31.7 + seed.altOffsetX,
    morphTime * 0.14 + seed.phaseY * 0.5,
    wz * 0.0019 - 23.3 + seed.altOffsetZ,
    2
  );
  return clamp(Math.round(altNoise * maxLift), 0, maxLift);
}

/**
 * Computes a deterministic, world-locked discrete altitude lift offset (in voxel layers)
 * for a near-lattice column so separate cloud banks sit at varied elevations above the safe floor.
 */
export function computeCloudColumnBaseLayer(
  latticeX: number,
  latticeZ: number,
  params: VoxelCloudWeatherParams,
  morphTime: number,
  seed: VoxelCloudSpawnSeed = NEUTRAL_VOXEL_CLOUD_SEED
): number {
  return computeCloudColumnBaseLayerAtWorld(
    latticeX * VOXEL_CLOUD_CELL_XZ,
    latticeZ * VOXEL_CLOUD_CELL_XZ,
    params,
    morphTime,
    seed
  );
}

export interface VoxelCloudMeshBuffers {
  /** Horizontal lattice dimension (e.g. 44 for LOD 0, 40 for LOD 1) */
  gridSize: number;
  /** Smooth vertex positions (x, y, z) relative to field origin, stride 3 */
  positions: Float32Array;
  /** Continuous gradient-derived outward unit normals (nx, ny, nz), stride 3 */
  normals: Float32Array;
  /** Vertex UVs (normalized tile coordinates), stride 2 */
  uvs: Float32Array;
  /** Packed shader metadata per vertex: (height01, cavityAo, sunTransmittance, densitySoftness), stride 4 */
  cloudData: Float32Array;
  /** Triangle indices (CCW outward winding), stride 6 per quad */
  indices: Uint32Array;
  /** Raw padded voxel density scalar field */
  densityGrid: Float32Array;
  /** Smoothed padded scalar field used for Surface Nets extraction & gradient normals */
  smoothGrid: Float32Array;
  /** Scratch buffer for separable 3D smoothing filter */
  blurScratch: Float32Array;
  /** Per-column base layer lift offset so clouds vary organically in altitude */
  baseLayerGrid: Uint8Array;
  /** Dual-cell vertex index map (-1 if cell contains no surface crossing) */
  cellVertMap: Int32Array;
  /** Active quad count written */
  quadCount: number;
  /** Active vertex count written (shared smooth indexed mesh!) */
  vertexCount: number;
  /** Active index count written (quadCount * 6) */
  indexCount: number;
  /** Active solid voxel count (above threshold, before smoothing) */
  solidVoxelCount: number;
  /** Exact lattice anchor center used when computing local positions */
  anchorCellX: number;
  anchorCellZ: number;
}

export function createVoxelCloudMeshBuffers(
  maxQuads = VOXEL_CLOUD_MAX_QUADS,
  gridSize = VOXEL_CLOUD_GRID_SIZE
): VoxelCloudMeshBuffers {
  const maxVerts = Math.max(maxQuads, gridSize === VOXEL_CLOUD_GRID_SIZE ? VOXEL_CLOUD_MAX_VERTS : maxQuads);
  const maxIndices = maxQuads * 6;
  const totalCells = gridSize * gridSize * VOXEL_CLOUD_PADDED_LAYERS;
  return {
    gridSize,
    positions: new Float32Array(maxVerts * 3),
    normals: new Float32Array(maxVerts * 3),
    uvs: new Float32Array(maxVerts * 2),
    cloudData: new Float32Array(maxVerts * 4),
    indices: new Uint32Array(maxIndices),
    densityGrid: new Float32Array(totalCells),
    smoothGrid: new Float32Array(totalCells),
    blurScratch: new Float32Array(totalCells),
    baseLayerGrid: new Uint8Array(gridSize * gridSize),
    cellVertMap: new Int32Array(totalCells),
    quadCount: 0,
    vertexCount: 0,
    indexCount: 0,
    solidVoxelCount: 0,
    anchorCellX: 0,
    anchorCellZ: 0,
  };
}

export interface BuildVoxelCloudFieldParams {
  anchorCellX: number;
  anchorCellZ: number;
  params: VoxelCloudWeatherParams;
  morphTime: number;
  sunDirX: number;
  sunDirY: number;
  sunDirZ: number;
  seed?: VoxelCloudSpawnSeed;
  /** Horizontal cell size in meters (26 for LOD 0, 104 for LOD 1) */
  cellXZ?: number;
  /** Inner radius in meters where vertices are omitted (safely inside finer LOD ring) */
  innerSkipRadiusM?: number;
  /** Number of separable 3D blur passes (2 for LOD 0, 1 for fast LOD 1) */
  smoothPasses?: 1 | 2;
  /** Beer-Lambert sun march step count (5 for LOD 0, 3 for fast LOD 1) */
  sunRaySteps?: number;
  maxQuads?: number;
}

// 12 edges of a unit cube indexed by corner bits (bit0=X, bit1=Y, bit2=Z)
const CUBE_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const CORNER_X = [0, 1, 0, 1, 0, 1, 0, 1];
const CORNER_Y = [0, 0, 1, 1, 0, 0, 1, 1];
const CORNER_Z = [0, 0, 0, 0, 1, 1, 1, 1];

function sampleFieldTrilinear(
  field: Float32Array,
  grid: number,
  fx: number,
  fy: number,
  fz: number,
  ny: number
): number {
  const x0 = clamp(Math.floor(fx), 0, grid - 2);
  const y0 = clamp(Math.floor(fy), 0, ny - 2);
  const z0 = clamp(Math.floor(fz), 0, grid - 2);
  const tx = clamp01(fx - x0);
  const ty = clamp01(fy - y0);
  const tz = clamp01(fz - z0);
  const yStride = grid * grid;
  const b00 = y0 * yStride + z0 * grid + x0;
  const c000 = field[b00];
  const c100 = field[b00 + 1];
  const c010 = field[b00 + grid];
  const c110 = field[b00 + grid + 1];
  const c001 = field[b00 + yStride];
  const c101 = field[b00 + yStride + 1];
  const c011 = field[b00 + yStride + grid];
  const c111 = field[b00 + yStride + grid + 1];

  const x00 = c000 + (c100 - c000) * tx;
  const x10 = c010 + (c110 - c010) * tx;
  const x01 = c001 + (c101 - c001) * tx;
  const x11 = c011 + (c111 - c011) * tx;
  const y0v = x00 + (x10 - x00) * tz;
  const y1v = x01 + (x11 - x01) * tz;
  return y0v + (y1v - y0v) * ty;
}

/**
 * Smooths the 3D voxel scalar field using a fast separable Gaussian-like kernel
 * so discrete voxel terraces melt into plush rounded cumulus lobes while preserving volume.
 */
function smoothDensityFieldPass(
  src: Float32Array,
  scratch: Float32Array,
  dst: Float32Array,
  grid: number,
  ny: number,
  wSide: number,
  wySide: number
): void {
  const wMid = 1 - wSide * 2;
  const wyMid = 1 - wySide * 2;
  const yStride = grid * grid;

  // Pass X: src -> dst
  for (let y = 0; y < ny; y++) {
    const yOff = y * yStride;
    for (let z = 0; z < grid; z++) {
      const row = yOff + z * grid;
      dst[row] = 0;
      dst[row + grid - 1] = 0;
      for (let x = 1; x < grid - 1; x++) {
        dst[row + x] =
          src[row + x - 1] * wSide + src[row + x] * wMid + src[row + x + 1] * wSide;
      }
    }
  }

  // Pass Z: dst -> scratch
  for (let y = 0; y < ny; y++) {
    const yOff = y * yStride;
    for (let x = 1; x < grid - 1; x++) {
      scratch[yOff + x] = 0;
      scratch[yOff + (grid - 1) * grid + x] = 0;
      for (let z = 1; z < grid - 1; z++) {
        const idx = yOff + z * grid + x;
        scratch[idx] =
          dst[idx - grid] * wSide + dst[idx] * wMid + dst[idx + grid] * wSide;
      }
    }
  }

  // Pass Y (keep bottom/top air pads strictly zero so clouds never dip below safe altitude floor): scratch -> dst
  for (let z = 1; z < grid - 1; z++) {
    for (let x = 1; x < grid - 1; x++) {
      const col = z * grid + x;
      dst[col] = 0;
      dst[(ny - 1) * yStride + col] = 0;
      for (let y = 1; y < ny - 1; y++) {
        const idx = y * yStride + col;
        dst[idx] =
          scratch[idx - yStride] * wySide +
          scratch[idx] * wyMid +
          scratch[idx + yStride] * wySide;
      }
    }
  }
}

function smoothDensityField(
  src: Float32Array,
  scratch: Float32Array,
  dst: Float32Array,
  grid: number,
  ny: number,
  passes: 1 | 2
): void {
  if (passes === 1) {
    smoothDensityFieldPass(src, scratch, dst, grid, ny, 0.22, 0.19);
    return;
  }
  // Two lightweight separable passes produce silky rounded lobes without octagonal corners
  smoothDensityFieldPass(src, scratch, dst, grid, ny, 0.22, 0.19);
  smoothDensityFieldPass(dst, scratch, src, grid, ny, 0.17, 0.15);
  // Copy refined field back into dst (`smoothGrid`) so raw `densityGrid` callers aren't surprised
  dst.set(src.subarray(0, grid * grid * ny));
}

/**
 * Watertight Smooth Isosurface (Surface Nets) procedural cloud mesher driven by our
 * 3D voxel density lattice (zero allocations per rebuild):
 * - Smooths the voxel scalar field with a fast separable 3D kernel so cubic steps turn fluffy & round
 * - Extracts a single shared-vertex smooth mesh via Surface Nets (zero cracks, zero lookup tables)
 * - Computes continuous gradient normals `-∇density` for velvety pillowy cloud lighting
 * - Marches Beer-Lambert rays through the smoothed 3D field for continuous volumetric self-shadowing
 * - Keeps cloud banks strictly above VOXEL_CLOUD_MIN_ALTITUDE_M across varied altitude bands
 */
export function buildVoxelCloudMesh(
  input: BuildVoxelCloudFieldParams,
  out: VoxelCloudMeshBuffers
): VoxelCloudMeshBuffers {
  const { anchorCellX, anchorCellZ, params, morphTime } = input;
  const seed = input.seed ?? NEUTRAL_VOXEL_CLOUD_SEED;
  const grid = out.gridSize;
  const half = grid * 0.5;
  const cellXZ = input.cellXZ ?? VOXEL_CLOUD_CELL_XZ;
  const innerSkipM = Math.max(0, input.innerSkipRadiusM ?? 0);
  const smoothPasses = input.smoothPasses ?? 2;
  const sunRaySteps = Math.max(1, input.sunRaySteps ?? 5);
  const gIdx = (x: number, y: number, z: number) => (y * grid + z) * grid + x;

  const maxL = clamp(params.maxLayers, 1, VOXEL_CLOUD_MAX_LAYERS);
  const maxLift = clamp(
    params.altitudeLiftLayers,
    0,
    Math.max(0, VOXEL_CLOUD_TOTAL_LAYERS - maxL)
  );
  const totalL = Math.min(VOXEL_CLOUD_TOTAL_LAYERS, maxL + maxLift);
  const ny = totalL + 2; // +1 air pad below (py=0), +1 air pad above (py=ny-1)

  const maxVerts = out.positions.length / 3;
  const maxQuads = Math.min(input.maxQuads ?? out.indices.length / 6, out.indices.length / 6);

  const { densityGrid, smoothGrid, blurScratch, baseLayerGrid, cellVertMap } = out;
  const activeCells = grid * grid * ny;
  densityGrid.fill(0, 0, activeCells);
  smoothGrid.fill(0, 0, activeCells);
  blurScratch.fill(0, 0, activeCells);
  baseLayerGrid.fill(0);
  cellVertMap.fill(-1, 0, activeCells);

  // Slightly lifted threshold on the smoothed field separates puffs into clean rounded pillows
  const iso = params.threshold * 0.94;
  // Mip-filter high-frequency detail on coarse distant LOD grids so shapes stay broad and clean
  const detailWeight = clamp01(1 - (cellXZ - VOXEL_CLOUD_CELL_XZ) / 96);

  // Step 1: fill padded voxel density grid using continuous world coordinates (identical across LOD 0 & LOD 1!)
  const maxRadius = half - 1.25;
  const fadeStart = maxRadius * 0.72;
  let solidCount = 0;

  for (let gz = 1; gz < grid - 1; gz++) {
    const relZ = gz - half + 0.5;
    const wz = (anchorCellZ + (gz - half)) * cellXZ;
    for (let gx = 1; gx < grid - 1; gx++) {
      const relX = gx - half + 0.5;
      const dist = Math.hypot(relX, relZ);
      if (dist > maxRadius) continue;

      const edgeMask =
        dist <= fadeStart ? 1 : 1 - smoothstep(fadeStart, maxRadius, dist);
      if (edgeMask <= 0.04) continue;

      const wx = (anchorCellX + (gx - half)) * cellXZ;
      const baseLy = computeCloudColumnBaseLayerAtWorld(wx, wz, params, morphTime, seed);
      baseLayerGrid[gz * grid + gx] = baseLy;

      const d0 =
        evaluateCloudVoxelDensityAtWorld(wx, 0, wz, params, morphTime, seed, detailWeight) *
        edgeMask;
      const py0 = baseLy + 1; // offset by +1 bottom air pad
      densityGrid[gIdx(gx, py0, gz)] = d0;
      if (d0 > params.threshold) solidCount++;

      const allowUpper =
        d0 > params.threshold * (cellXZ > 40 ? 0.42 : 0.52) || params.anvilSpread > 0.2;
      if (!allowUpper) continue;

      for (let localLy = 1; localLy < maxL; localLy++) {
        const py = baseLy + localLy + 1;
        if (py >= ny - 1) break;
        const d =
          evaluateCloudVoxelDensityAtWorld(
            wx,
            localLy,
            wz,
            params,
            morphTime,
            seed,
            detailWeight
          ) * edgeMask;
        densityGrid[gIdx(gx, py, gz)] = d;
        if (d > params.threshold) solidCount++;
      }
    }
  }

  // Step 2: fast separable 3D smoothing pass turns blocky voxel steps into plush rounded volumes
  smoothDensityField(densityGrid, blurScratch, smoothGrid, grid, ny, smoothPasses);

  const sLen = Math.hypot(input.sunDirX, input.sunDirY, input.sunDirZ) || 1;
  const sdx = input.sunDirX / sLen;
  const sdy = Math.max(0.08, input.sunDirY / sLen);
  const sdz = input.sunDirZ / sLen;
  // Scale Beer-Lambert ray step size to keep physical optical depth matched across LOD 0 and LOD 1
  const rayStepCells = (VOXEL_CLOUD_CELL_XZ / cellXZ) * 1.05 * (5 / sunRaySteps);

  // Step 3: Surface Nets dual vertex extraction + continuous gradient normals + lighting data
  const { positions, normals, uvs, cloudData, indices } = out;
  let vertCount = 0;

  const corners = new Float32Array(8);
  const innerSkipSq = innerSkipM * innerSkipM;

  for (let y = 0; y < ny - 1 && vertCount < maxVerts; y++) {
    for (let z = 0; z < grid - 1 && vertCount < maxVerts; z++) {
      const zCellM = (z + 0.5 - half) * cellXZ;
      for (let x = 0; x < grid - 1 && vertCount < maxVerts; x++) {
        if (innerSkipSq > 0) {
          const xCellM = (x + 0.5 - half) * cellXZ;
          if (xCellM * xCellM + zCellM * zCellM < innerSkipSq) continue;
        }

        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const d = smoothGrid[gIdx(x + CORNER_X[c], y + CORNER_Y[c], z + CORNER_Z[c])];
          corners[c] = d;
          if (d >= iso) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let eCount = 0;

        for (let e = 0; e < 12; e++) {
          const edge = CUBE_EDGES[e];
          const a = edge[0];
          const b = edge[1];
          const insideA = (mask & (1 << a)) !== 0;
          const insideB = (mask & (1 << b)) !== 0;
          if (insideA === insideB) continue;

          const da = corners[a];
          const db = corners[b];
          const denom = db - da;
          const t = Math.abs(denom) > 1e-6 ? clamp01((iso - da) / denom) : 0.5;
          sumX += CORNER_X[a] + (CORNER_X[b] - CORNER_X[a]) * t;
          sumY += CORNER_Y[a] + (CORNER_Y[b] - CORNER_Y[a]) * t;
          sumZ += CORNER_Z[a] + (CORNER_Z[b] - CORNER_Z[a]) * t;
          eCount++;
        }

        if (eCount === 0) continue;

        const invE = 1 / eCount;
        const fx = x + sumX * invE;
        const fy = y + sumY * invE;
        const fz = z + sumZ * invE;

        // World-scaled local position; `fy` stays strictly >= 0 thanks to bottom air pad (y=0)
        const vi = vertCount;
        cellVertMap[gIdx(x, y, z)] = vi;

        positions[vi * 3 + 0] = (fx - half) * cellXZ;
        positions[vi * 3 + 1] = fy * VOXEL_CLOUD_CELL_Y;
        positions[vi * 3 + 2] = (fz - half) * cellXZ;

        // Silky continuous outward normal from trilinear negative density gradient at exact vertex position
        const eps = 0.85;
        const gradX =
          (sampleFieldTrilinear(smoothGrid, grid, fx - eps, fy, fz, ny) -
            sampleFieldTrilinear(smoothGrid, grid, fx + eps, fy, fz, ny)) /
          cellXZ;
        const gradY =
          (sampleFieldTrilinear(smoothGrid, grid, fx, fy - eps, fz, ny) -
            sampleFieldTrilinear(smoothGrid, grid, fx, fy + eps, fz, ny)) /
          VOXEL_CLOUD_CELL_Y;
        const gradZ =
          (sampleFieldTrilinear(smoothGrid, grid, fx, fy, fz - eps, ny) -
            sampleFieldTrilinear(smoothGrid, grid, fx, fy, fz + eps, ny)) /
          cellXZ;
        const gLen = Math.hypot(gradX, gradY, gradZ);
        let nx = 0;
        let nyN = 1;
        let nz = 0;
        if (gLen > 1e-6) {
          nx = gradX / gLen;
          nyN = gradY / gLen;
          nz = gradZ / gLen;
        }
        normals[vi * 3 + 0] = nx;
        normals[vi * 3 + 1] = nyN;
        normals[vi * 3 + 2] = nz;

        // Soft UV coordinates for optional subtle shading variation
        uvs[vi * 2 + 0] = fx * 0.25;
        uvs[vi * 2 + 1] = fz * 0.25;

        // Per-cloud local height01 relative to its lifted base layer (so high cumulus still get bright crowns!)
        const gxN = clamp(Math.round(fx), 1, grid - 2);
        const gzN = clamp(Math.round(fz), 1, grid - 2);
        const localBase = baseLayerGrid[gzN * grid + gxN] + 1;
        const height01 = maxL > 1 ? clamp01((fy - localBase) / (maxL - 1)) : 0.48;

        // Smooth continuous cavity AO sampled trilinearly around the vertex (zero node-snapping seams!)
        const dHere = sampleFieldTrilinear(smoothGrid, grid, fx, fy, fz, ny);
        const dAbove = sampleFieldTrilinear(smoothGrid, grid, fx, fy + 0.9, fz, ny);
        const dAbove2 = sampleFieldTrilinear(smoothGrid, grid, fx, fy + 1.85, fz, ny);
        const aoStepXZ = cellXZ > 40 ? 0.55 : 0.95;
        const dPX = sampleFieldTrilinear(smoothGrid, grid, fx + aoStepXZ, fy, fz, ny);
        const dNX = sampleFieldTrilinear(smoothGrid, grid, fx - aoStepXZ, fy, fz, ny);
        const dPZ = sampleFieldTrilinear(smoothGrid, grid, fx, fy, fz + aoStepXZ, ny);
        const dNZ = sampleFieldTrilinear(smoothGrid, grid, fx, fy, fz - aoStepXZ, ny);
        const surround = (dPX + dNX + dPZ + dNZ + dAbove * 1.35 + dAbove2 * 0.65) / 6.0;
        const vertAo = clamp(1.07 - surround * 0.46, 0.62, 1.0);

        // Smooth continuous Beer-Lambert sun transmittance matched physically across LOD tiers
        let opticalDepth = 0;
        for (let step = 1; step <= sunRaySteps; step++) {
          const dist = step * rayStepCells;
          const sx = fx + sdx * dist;
          const sy = fy + sdy * (step * 1.05 * (5 / sunRaySteps)) * (VOXEL_CLOUD_CELL_XZ / VOXEL_CLOUD_CELL_Y) * 0.65;
          const sz = fz + sdz * dist;
          if (sx < 0 || sx >= grid - 1 || sz < 0 || sz >= grid - 1 || sy >= ny - 1) break;
          if (sy >= 0) {
            const sd = sampleFieldTrilinear(smoothGrid, grid, sx, sy, sz, ny);
            if (sd > iso * 0.85) {
              opticalDepth += (sd - iso * 0.85) * 1.55 * (5 / sunRaySteps);
            }
          }
        }
        const sunTrans = clamp(Math.exp(-opticalDepth * 0.85), 0.22, 1.0);

        const softness = clamp01(dHere / Math.max(iso * 1.4, 0.05));

        cloudData[vi * 4 + 0] = height01;
        cloudData[vi * 4 + 1] = vertAo;
        cloudData[vi * 4 + 2] = sunTrans;
        cloudData[vi * 4 + 3] = softness;

        vertCount++;
      }
    }
  }

  // Step 4: emit outward-oriented watertight quads for every sign-changing grid edge
  let quadCount = 0;
  const emitQuad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (quadCount >= maxQuads || a < 0 || b < 0 || c < 0 || d < 0) return;
    // Split along the shorter diagonal to prevent pinched slivers across rounded concave lobes
    const acx = positions[a * 3 + 0] - positions[c * 3 + 0];
    const acy = positions[a * 3 + 1] - positions[c * 3 + 1];
    const acz = positions[a * 3 + 2] - positions[c * 3 + 2];
    const bdx = positions[b * 3 + 0] - positions[d * 3 + 0];
    const bdy = positions[b * 3 + 1] - positions[d * 3 + 1];
    const bdz = positions[b * 3 + 2] - positions[d * 3 + 2];
    const splitBD = bdx * bdx + bdy * bdy + bdz * bdz < acx * acx + acy * acy + acz * acz;

    const iBase = quadCount * 6;
    if (!flip) {
      if (splitBD) {
        indices[iBase + 0] = a;
        indices[iBase + 1] = b;
        indices[iBase + 2] = d;
        indices[iBase + 3] = b;
        indices[iBase + 4] = c;
        indices[iBase + 5] = d;
      } else {
        indices[iBase + 0] = a;
        indices[iBase + 1] = b;
        indices[iBase + 2] = c;
        indices[iBase + 3] = a;
        indices[iBase + 4] = c;
        indices[iBase + 5] = d;
      }
    } else {
      if (splitBD) {
        indices[iBase + 0] = a;
        indices[iBase + 1] = d;
        indices[iBase + 2] = b;
        indices[iBase + 3] = b;
        indices[iBase + 4] = d;
        indices[iBase + 5] = c;
      } else {
        indices[iBase + 0] = a;
        indices[iBase + 1] = d;
        indices[iBase + 2] = c;
        indices[iBase + 3] = a;
        indices[iBase + 4] = c;
        indices[iBase + 5] = b;
      }
    }
    quadCount++;
  };

  // X-aligned edges (c00, c10, c11, c01) -> CCW normal +X
  for (let y = 1; y < ny - 1 && quadCount < maxQuads; y++) {
    for (let z = 1; z < grid - 1 && quadCount < maxQuads; z++) {
      for (let x = 0; x < grid - 1 && quadCount < maxQuads; x++) {
        const i0 = smoothGrid[gIdx(x, y, z)] >= iso;
        const i1 = smoothGrid[gIdx(x + 1, y, z)] >= iso;
        if (i0 === i1) continue;
        emitQuad(
          cellVertMap[gIdx(x, y - 1, z - 1)],
          cellVertMap[gIdx(x, y, z - 1)],
          cellVertMap[gIdx(x, y, z)],
          cellVertMap[gIdx(x, y - 1, z)],
          !i0
        );
      }
    }
  }

  // Y-aligned edges (c00, c01, c11, c10) -> CCW normal +Y
  for (let y = 0; y < ny - 1 && quadCount < maxQuads; y++) {
    for (let z = 1; z < grid - 1 && quadCount < maxQuads; z++) {
      for (let x = 1; x < grid - 1 && quadCount < maxQuads; x++) {
        const i0 = smoothGrid[gIdx(x, y, z)] >= iso;
        const i1 = smoothGrid[gIdx(x, y + 1, z)] >= iso;
        if (i0 === i1) continue;
        emitQuad(
          cellVertMap[gIdx(x - 1, y, z - 1)],
          cellVertMap[gIdx(x - 1, y, z)],
          cellVertMap[gIdx(x, y, z)],
          cellVertMap[gIdx(x, y, z - 1)],
          !i0
        );
      }
    }
  }

  // Z-aligned edges (c00, c10, c11, c01) -> CCW normal +Z
  for (let y = 1; y < ny - 1 && quadCount < maxQuads; y++) {
    for (let z = 0; z < grid - 1 && quadCount < maxQuads; z++) {
      for (let x = 1; x < grid - 1 && quadCount < maxQuads; x++) {
        const i0 = smoothGrid[gIdx(x, y, z)] >= iso;
        const i1 = smoothGrid[gIdx(x, y, z + 1)] >= iso;
        if (i0 === i1) continue;
        emitQuad(
          cellVertMap[gIdx(x - 1, y - 1, z)],
          cellVertMap[gIdx(x, y - 1, z)],
          cellVertMap[gIdx(x, y, z)],
          cellVertMap[gIdx(x - 1, y, z)],
          !i0
        );
      }
    }
  }

  out.quadCount = quadCount;
  out.vertexCount = vertCount;
  out.indexCount = quadCount * 6;
  out.solidVoxelCount = solidCount;
  out.anchorCellX = anchorCellX;
  out.anchorCellZ = anchorCellZ;
  return out;
}
