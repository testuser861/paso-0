import { clamp01, lerp, smoothstep } from './mathUtils';
import type { WeatherState, WeatherTransitionMode, WeatherType } from './types';

export type WeatherCategory = 'dry' | 'rain' | 'night_dry' | 'night_rain';
export type WeatherTimeRestriction = 'day' | 'night' | 'any';

export interface WeatherCatalogEntry {
  id: WeatherType;
  label: string;
  shortLabel: string;
  category: WeatherCategory;
  timeRestriction: WeatherTimeRestriction;
}

export const WEATHER_LABELS: Record<WeatherType, string> = {
  clear: 'Sol picante · Despejado',
  bochorno: 'Bochorno · Sol pesado',
  partly_cloudy: 'Sol y sombra',
  overcast: 'Encapotado · Gris',
  calima: 'Calima · Brumoso',
  garua: 'Garúa · Paramuno',
  orographic_rain: 'Lluvia de ladera',
  aguacero: 'Aguacero convectivo',
  storm: 'Tormenta y vendaval',
  hail: 'Granizada andina',
  // Nocturnal profiles
  night_frost: 'Noche helada · Radiativa',
  night_breeze: 'Estrellada · Brisa de montaña',
  night_muggy: 'Noche cálida y bochornosa',
  night_rain: 'Lluvia nocturna prolongada',
  night_wind_rain: 'Choque de vientos (ladera)',
  night_fog: 'Niebla cerrada nocturna',
  night_sereno: 'Sereno · Lluvia de madrugada',
  // Legacy aliases
  rain: 'Lluvia · Brisa de Aburrá',
  fog: 'Neblina de Montaña',
  night: 'Despejado · Noche',
};

export const WEATHER_SHORT_LABELS: Record<WeatherType, string> = {
  clear: 'Sol picante',
  bochorno: 'Bochorno',
  partly_cloudy: 'Sol y sombra',
  overcast: 'Encapotado',
  calima: 'Calima',
  garua: 'Garúa',
  orographic_rain: 'Lluvia ladera',
  aguacero: 'Aguacero',
  storm: 'Tormenta',
  hail: 'Granizada',
  night_frost: 'Helada',
  night_breeze: 'Estrellada',
  night_muggy: 'Bochornosa',
  night_rain: 'Lluvia noct.',
  night_wind_rain: 'Choque vientos',
  night_fog: 'Niebla cerr.',
  night_sereno: 'Sereno',
  rain: 'Lluvia',
  fog: 'Neblina',
  night: 'Despejado',
};

export const DRY_WEATHER_CATALOG: ReadonlyArray<WeatherCatalogEntry> = [
  { id: 'clear', label: WEATHER_LABELS.clear, shortLabel: WEATHER_SHORT_LABELS.clear, category: 'dry', timeRestriction: 'day' },
  { id: 'bochorno', label: WEATHER_LABELS.bochorno, shortLabel: WEATHER_SHORT_LABELS.bochorno, category: 'dry', timeRestriction: 'day' },
  { id: 'partly_cloudy', label: WEATHER_LABELS.partly_cloudy, shortLabel: WEATHER_SHORT_LABELS.partly_cloudy, category: 'dry', timeRestriction: 'day' },
  { id: 'overcast', label: WEATHER_LABELS.overcast, shortLabel: WEATHER_SHORT_LABELS.overcast, category: 'dry', timeRestriction: 'day' },
  { id: 'calima', label: WEATHER_LABELS.calima, shortLabel: WEATHER_SHORT_LABELS.calima, category: 'dry', timeRestriction: 'day' },
];

export const RAIN_WEATHER_CATALOG: ReadonlyArray<WeatherCatalogEntry> = [
  { id: 'garua', label: WEATHER_LABELS.garua, shortLabel: WEATHER_SHORT_LABELS.garua, category: 'rain', timeRestriction: 'any' },
  { id: 'orographic_rain', label: WEATHER_LABELS.orographic_rain, shortLabel: WEATHER_SHORT_LABELS.orographic_rain, category: 'rain', timeRestriction: 'any' },
  { id: 'aguacero', label: WEATHER_LABELS.aguacero, shortLabel: WEATHER_SHORT_LABELS.aguacero, category: 'rain', timeRestriction: 'any' },
  { id: 'storm', label: WEATHER_LABELS.storm, shortLabel: WEATHER_SHORT_LABELS.storm, category: 'rain', timeRestriction: 'any' },
  { id: 'hail', label: WEATHER_LABELS.hail, shortLabel: WEATHER_SHORT_LABELS.hail, category: 'rain', timeRestriction: 'any' },
];

export const NIGHT_DRY_WEATHER_CATALOG: ReadonlyArray<WeatherCatalogEntry> = [
  { id: 'night_frost', label: WEATHER_LABELS.night_frost, shortLabel: WEATHER_SHORT_LABELS.night_frost, category: 'night_dry', timeRestriction: 'night' },
  { id: 'night_breeze', label: WEATHER_LABELS.night_breeze, shortLabel: WEATHER_SHORT_LABELS.night_breeze, category: 'night_dry', timeRestriction: 'night' },
  { id: 'night_muggy', label: WEATHER_LABELS.night_muggy, shortLabel: WEATHER_SHORT_LABELS.night_muggy, category: 'night_dry', timeRestriction: 'night' },
];

export const NIGHT_RAIN_WEATHER_CATALOG: ReadonlyArray<WeatherCatalogEntry> = [
  { id: 'night_rain', label: WEATHER_LABELS.night_rain, shortLabel: WEATHER_SHORT_LABELS.night_rain, category: 'night_rain', timeRestriction: 'night' },
  { id: 'night_wind_rain', label: WEATHER_LABELS.night_wind_rain, shortLabel: WEATHER_SHORT_LABELS.night_wind_rain, category: 'night_rain', timeRestriction: 'night' },
  { id: 'night_fog', label: WEATHER_LABELS.night_fog, shortLabel: WEATHER_SHORT_LABELS.night_fog, category: 'night_rain', timeRestriction: 'night' },
  { id: 'night_sereno', label: WEATHER_LABELS.night_sereno, shortLabel: WEATHER_SHORT_LABELS.night_sereno, category: 'night_rain', timeRestriction: 'night' },
];

export const NIGHT_WEATHER_CATALOG: ReadonlyArray<WeatherCatalogEntry> = [
  ...NIGHT_DRY_WEATHER_CATALOG,
  ...NIGHT_RAIN_WEATHER_CATALOG,
];

// Active daytime + general weather catalog (10 original Colombian profiles)
export const ACTIVE_WEATHER_TYPES: ReadonlyArray<WeatherType> = [
  ...DRY_WEATHER_CATALOG.map((w) => w.id),
  ...RAIN_WEATHER_CATALOG.map((w) => w.id),
];

export const ALL_COLOMBIAN_WEATHER_TYPES: ReadonlyArray<WeatherType> = [
  ...ACTIVE_WEATHER_TYPES,
  ...NIGHT_WEATHER_CATALOG.map((w) => w.id),
];

const DAY_ONLY_SET = new Set<WeatherType>(DRY_WEATHER_CATALOG.map((w) => w.id));
const NIGHT_ONLY_SET = new Set<WeatherType>(NIGHT_WEATHER_CATALOG.map((w) => w.id));

/** Night window aligned with equatorial Andean sunrise (~05:45) and sunset (~18:30). */
export function isNightSolarHour(solarHours: number): boolean {
  const h = ((solarHours % 24) + 24) % 24;
  return h < 5.75 || h >= 18.5;
}

export function getWeatherTimeRestriction(kind: WeatherType): WeatherTimeRestriction {
  if (DAY_ONLY_SET.has(kind)) return 'day';
  if (NIGHT_ONLY_SET.has(kind)) return 'night';
  return 'any';
}

export function isWeatherAllowedAtHour(kind: WeatherType, solarHours: number): boolean {
  const restriction = getWeatherTimeRestriction(kind);
  if (restriction === 'any') return true;
  const night = isNightSolarHour(solarHours);
  return restriction === 'night' ? night : !night;
}

export function mapWeatherToTimeOfDay(kind: WeatherType, isNight: boolean): WeatherType {
  if (isNight) {
    switch (kind) {
      case 'clear':
        return 'night_breeze';
      case 'bochorno':
        return 'night_muggy';
      case 'partly_cloudy':
        return 'night_frost';
      case 'overcast':
        return 'night_muggy';
      case 'calima':
        return 'night_fog';
      default:
        return kind;
    }
  }
  switch (kind) {
    case 'night_frost':
      return 'clear';
    case 'night_breeze':
      return 'partly_cloudy';
    case 'night_muggy':
      return 'bochorno';
    case 'night_rain':
      return 'orographic_rain';
    case 'night_wind_rain':
      return 'storm';
    case 'night_fog':
      return 'calima';
    case 'night_sereno':
      return 'garua';
    default:
      return kind;
  }
}

export function isActiveWeatherType(kind: string | null | undefined): kind is WeatherType {
  return typeof kind === 'string' && ALL_COLOMBIAN_WEATHER_TYPES.includes(kind as WeatherType);
}

// Cycling sequence without legacy 'night' — filtered by solarHours when provided
const DAY_WEATHER_ORDER: WeatherType[] = [
  'clear',
  'bochorno',
  'partly_cloudy',
  'overcast',
  'calima',
  'garua',
  'orographic_rain',
  'aguacero',
  'storm',
  'hail',
];

const NIGHT_WEATHER_ORDER: WeatherType[] = [
  'night_frost',
  'night_breeze',
  'night_muggy',
  'night_rain',
  'night_wind_rain',
  'night_fog',
  'night_sereno',
  'garua',
  'orographic_rain',
  'storm',
];

const AUTO_WEATHER_WEIGHTS: Readonly<Record<string, number>> = {
  clear: 22,
  partly_cloudy: 26,
  bochorno: 14,
  overcast: 14,
  calima: 7,
  garua: 8,
  orographic_rain: 4.5,
  aguacero: 3.0,
  storm: 1.2,
  hail: 0.4,
  // Night weights
  night_breeze: 28,
  night_frost: 18,
  night_muggy: 16,
  night_rain: 14,
  night_wind_rain: 8,
  night_fog: 11,
  night_sereno: 9,
};

const STORM_LIKE_WEATHERS = new Set<WeatherType>(['storm', 'aguacero', 'hail', 'night_wind_rain']);

export function isThunderWeather(kind: WeatherType): boolean {
  return STORM_LIKE_WEATHERS.has(kind);
}

function getThunderFactor(kind: WeatherType): number {
  switch (kind) {
    case 'storm':
      return 1.0;
    case 'aguacero':
      return 0.65;
    case 'hail':
      return 0.55;
    case 'night_wind_rain':
      return 0.45;
    default:
      return 0;
  }
}

const NATURAL_PAIR_DURATIONS_SEC: Partial<Record<`${WeatherType}->${WeatherType}`, number>> = {
  'clear->rain': 58,
  'rain->clear': 52,
  'clear->storm': 72,
  'storm->clear': 64,
  'clear->fog': 50,
  'fog->clear': 46,
  'clear->aguacero': 56,
  'bochorno->aguacero': 42,
  'bochorno->storm': 48,
  'clear->hail': 74,
  'aguacero->hail': 38,
  'storm->hail': 34,
  'hail->overcast': 52,
  'hail->clear': 66,
  'overcast->orographic_rain': 38,
  'overcast->garua': 40,
  'orographic_rain->garua': 34,
  'garua->overcast': 42,
  'partly_cloudy->clear': 44,
  'partly_cloudy->overcast': 46,
  'partly_cloudy->bochorno': 48,
  'calima->clear': 54,
  'clear->calima': 56,
  'aguacero->partly_cloudy': 48,
  'storm->overcast': 48,
  'rain->storm': 34,
  'storm->rain': 36,
  // Night transitions
  'night_breeze->night_frost': 46,
  'night_frost->night_fog': 48,
  'night_muggy->night_wind_rain': 44,
  'night_muggy->night_rain': 46,
  'night_rain->night_sereno': 42,
  'night_rain->night_fog': 40,
  'night_wind_rain->night_rain': 38,
  'night_fog->night_sereno': 38,
  'night_sereno->night_frost': 42,
};

const DEFAULT_NATURAL_TRANSITION_SEC = 52;
const ACCELERATED_TRANSITION_SCALE = 0.095;
const ACCELERATED_MIN_SEC = 4.2;
const ACCELERATED_MAX_SEC = 7.2;

export function getWeatherTransitionDurationSec(
  from: WeatherType,
  to: WeatherType,
  mode: WeatherTransitionMode = 'natural'
): number {
  if (from === to || mode === 'immediate') {
    return 0;
  }
  const key = `${from}->${to}` as `${WeatherType}->${WeatherType}`;
  const natural = NATURAL_PAIR_DURATIONS_SEC[key] ?? DEFAULT_NATURAL_TRANSITION_SEC;
  if (mode === 'accelerated') {
    return Math.round(
      Math.max(ACCELERATED_MIN_SEC, Math.min(ACCELERATED_MAX_SEC, natural * ACCELERATED_TRANSITION_SCALE)) * 10
    ) / 10;
  }
  return natural;
}

export function easeWeatherBlend(blend: number): number {
  return smoothstep(0, 1, clamp01(blend));
}

export function getWeatherDurationSec(
  kind: WeatherType,
  rng: () => number = Math.random
): number {
  switch (kind) {
    case 'clear':
      return 120 + rng() * 55; // Long sunny Andean days
    case 'partly_cloudy':
      return 100 + rng() * 45;
    case 'bochorno':
      return 65 + rng() * 30;
    case 'overcast':
      return 70 + rng() * 35;
    case 'calima':
      return 60 + rng() * 35;
    case 'garua':
    case 'fog':
      return 38 + rng() * 20;
    case 'orographic_rain':
      return 52 + rng() * 28; // Persistent mountain slope rain
    case 'rain':
      return 26 + rng() * 18;
    case 'aguacero':
      return 22 + rng() * 14; // Intense, relatively short convective downpour
    case 'storm':
      return 20 + rng() * 14;
    case 'hail':
      return 16 + rng() * 12; // Brief, dramatic Andean hail burst
    case 'night_frost':
      return 95 + rng() * 40;
    case 'night_breeze':
      return 105 + rng() * 45;
    case 'night_muggy':
      return 80 + rng() * 35;
    case 'night_rain':
      return 75 + rng() * 45; // Long steady nocturnal rain
    case 'night_wind_rain':
      return 48 + rng() * 26;
    case 'night_fog':
      return 55 + rng() * 30;
    case 'night_sereno':
      return 46 + rng() * 24;
    case 'night':
      return 75 + rng() * 35;
  }
}

export function pickRandomNextWeather(
  current: WeatherType,
  rng: () => number = Math.random,
  solarHours: number = 12.0
): WeatherType {
  const isNight = isNightSolarHour(solarHours);
  const pool: ReadonlyArray<WeatherType> = isNight
    ? [
        ...NIGHT_WEATHER_CATALOG.map((w) => w.id),
        'garua',
        'orographic_rain',
        'storm',
      ]
    : ACTIVE_WEATHER_TYPES;

  const weights: Record<string, number> = { ...AUTO_WEATHER_WEIGHTS };
  if (!isNight) {
    if (current === 'bochorno') {
      weights.aguacero = 34;
      weights.storm = 14;
      weights.overcast = 16;
    } else if (current === 'overcast') {
      weights.orographic_rain = 18;
      weights.garua = 18;
      weights.aguacero = 9;
    } else if (current === 'aguacero' || current === 'storm') {
      weights.overcast = 24;
      weights.partly_cloudy = 22;
      weights.hail = current === 'storm' ? 4 : 2;
    } else if (current === 'garua') {
      weights.overcast = 24;
      weights.orographic_rain = 16;
    }
  } else {
    if (current === 'night_muggy') {
      weights.night_rain = 28;
      weights.night_wind_rain = 22;
      weights.night_fog = 14;
    } else if (current === 'night_rain' || current === 'night_wind_rain') {
      weights.night_fog = 26;
      weights.night_sereno = 22;
      weights.night_breeze = 14;
    } else if (current === 'night_frost') {
      weights.night_fog = 22;
      weights.night_sereno = 18;
      weights.night_breeze = 20;
    } else if (current === 'night_fog') {
      weights.night_sereno = 24;
      weights.night_frost = 16;
    }
  }

  const candidates = pool.filter((w) => w !== current);
  let totalWeight = 0;
  for (let i = 0; i < candidates.length; i++) {
    totalWeight += weights[candidates[i]] ?? 1;
  }
  let roll = rng() * totalWeight;
  for (let i = 0; i < candidates.length; i++) {
    roll -= weights[candidates[i]] ?? 1;
    if (roll <= 0) {
      return candidates[i];
    }
  }
  return candidates[0];
}

export function createInitialWeather(): WeatherState {
  return {
    current: 'clear',
    next: 'clear',
    blend: 1,
    cycleTimer: 130,
    lightningFlash: 0,
    nextLightningDelay: 6,
    transitionDurationSec: 0,
  };
}

/**
 * Begins or updates a weather change using the selected transition mode:
 * - 'natural': realistic slow build-up (34-74s)
 * - 'accelerated': fast but visible gradual transition (4.2-7.2s)
 * - 'immediate': instant switch with no transition
 * Preserves visual continuity when reversing or retargeting mid-transition.
 */
export function startWeatherTransition(
  w: WeatherState,
  target: WeatherType,
  mode: WeatherTransitionMode = 'natural',
  rng: () => number = Math.random
): WeatherState {
  const cycleTimer = getWeatherDurationSec(target, rng);

  if (mode === 'immediate') {
    const thunder = isThunderWeather(target);
    return {
      ...w,
      current: target,
      next: target,
      blend: 1,
      cycleTimer,
      lightningFlash: target === 'storm' ? 0.75 : thunder ? 0.45 : 0,
      nextLightningDelay: thunder ? 3.5 + rng() * 3.5 : 6,
      transitionDurationSec: 0,
    };
  }

  if (w.current === target && w.next === target) {
    return {
      ...w,
      blend: 1,
      cycleTimer,
      transitionDurationSec: 0,
    };
  }

  if (w.next === target && w.current !== w.next) {
    const newDuration = getWeatherTransitionDurationSec(w.current, target, mode);
    return {
      ...w,
      cycleTimer,
      transitionDurationSec: newDuration,
    };
  }

  if (w.current === target && w.current !== w.next) {
    const reversedBlend = clamp01(1 - w.blend);
    const newDuration = getWeatherTransitionDurationSec(w.next, target, mode);
    return {
      ...w,
      current: w.next,
      next: target,
      blend: reversedBlend,
      cycleTimer,
      transitionDurationSec: newDuration,
    };
  }

  const base: WeatherType = w.blend >= 0.5 ? w.next : w.current;
  const duration = getWeatherTransitionDurationSec(base, target, mode);
  const initialStormDelay = isThunderWeather(target)
    ? Math.max(2.2, duration * 0.48) + rng() * 2.5
    : 6;

  return {
    ...w,
    current: base,
    next: target,
    blend: base === target ? 1 : 0,
    cycleTimer,
    lightningFlash: isThunderWeather(base) ? w.lightningFlash : 0,
    nextLightningDelay: initialStormDelay,
    transitionDurationSec: duration,
  };
}

export function cycleWeather(
  w: WeatherState,
  mode: WeatherTransitionMode = 'accelerated',
  solarHours: number = 12.0
): WeatherState {
  const order = isNightSolarHour(solarHours) ? NIGHT_WEATHER_ORDER : DAY_WEATHER_ORDER;
  const base = w.next;
  const idx = order.indexOf(base);
  const next = order[(idx + 1) % order.length];
  return startWeatherTransition(w, next, mode);
}

export function getWeatherTransitionProgress(w: WeatherState): {
  transitioning: boolean;
  from: WeatherType;
  to: WeatherType;
  progress01: number;
  durationSec: number;
  remainingSec: number;
} {
  const transitioning = w.current !== w.next && w.blend < 1;
  const progress01 = transitioning ? clamp01(w.blend) : 1;
  const durationSec = transitioning
    ? w.transitionDurationSec !== undefined
      ? Math.max(0, w.transitionDurationSec)
      : getWeatherTransitionDurationSec(w.current, w.next, 'natural')
    : 0;
  const remainingSec = transitioning ? Math.max(0, durationSec * (1 - progress01)) : 0;
  return {
    transitioning,
    from: w.current,
    to: w.next,
    progress01,
    durationSec,
    remainingSec,
  };
}

export function getDominantWeather(w: WeatherState): WeatherType {
  return w.blend >= 0.5 ? w.next : w.current;
}

export function stepWeather(
  w: WeatherState,
  dt: number,
  rng: () => number = Math.random,
  solarHours: number = 12.0
): { thunderTriggered: boolean } {
  let thunderTriggered = false;
  const safeDt = Math.max(0, dt);

  if (w.current !== w.next) {
    const duration =
      w.transitionDurationSec !== undefined
        ? w.transitionDurationSec
        : getWeatherTransitionDurationSec(w.current, w.next, 'natural');
    if (duration <= 0) {
      w.blend = 1;
      w.current = w.next;
      w.transitionDurationSec = 0;
    } else {
      w.blend = Math.min(1, w.blend + safeDt / duration);
      if (w.blend >= 1) {
        w.current = w.next;
        w.transitionDurationSec = 0;
      }
    }
  } else {
    // Smoothly adapt day-only or night-only weather if natural solar time crossed dusk/dawn
    if (!isWeatherAllowedAtHour(w.current, solarHours)) {
      const target = mapWeatherToTimeOfDay(w.current, isNightSolarHour(solarHours));
      if (target !== w.current) {
        const duration = getWeatherTransitionDurationSec(w.current, target, 'natural');
        w.next = target;
        w.blend = 0;
        w.transitionDurationSec = duration;
        w.cycleTimer = getWeatherDurationSec(target, rng);
        if (isThunderWeather(target)) {
          w.nextLightningDelay = Math.max(4.5, duration * 0.48) + rng() * 4.0;
        }
      }
    } else {
      w.cycleTimer -= safeDt;
      if (w.cycleTimer <= 0) {
        const next = pickRandomNextWeather(w.current, rng, solarHours);
        const duration = getWeatherTransitionDurationSec(w.current, next, 'natural');
        w.next = next;
        w.blend = 0;
        w.transitionDurationSec = duration;
        w.cycleTimer = getWeatherDurationSec(next, rng);
        if (isThunderWeather(next)) {
          w.nextLightningDelay = Math.max(4.5, duration * 0.48) + rng() * 4.0;
        }
      }
    }
  }

  if (w.lightningFlash > 0) {
    w.lightningFlash = Math.max(0, w.lightningFlash - safeDt * 2.6);
  }

  const tfA = getThunderFactor(w.current);
  const tfB = getThunderFactor(w.next);
  if (tfA > 0 || tfB > 0) {
    const thunderWeight = lerp(tfA, tfB, easeWeatherBlend(w.blend));
    w.nextLightningDelay -= safeDt;
    if (w.nextLightningDelay <= 0) {
      const flashScale = 0.4 + 0.6 * thunderWeight;
      w.lightningFlash = (0.85 + rng() * 0.35) * flashScale;
      w.nextLightningDelay =
        lerp(11.0, 4.5, thunderWeight) + rng() * lerp(9.5, 6.5, thunderWeight);
      thunderTriggered = true;
    }
  }

  return { thunderTriggered };
}

function getBaseWeatherModifiers(kind: WeatherType): {
  gripMultiplier: number;
  headlightsWeight: number;
  visibility: number;
} {
  switch (kind) {
    case 'clear':
      return { gripMultiplier: 1.0, headlightsWeight: 0, visibility: 1.0 };
    case 'bochorno':
      return { gripMultiplier: 0.98, headlightsWeight: 0, visibility: 0.86 };
    case 'partly_cloudy':
      return { gripMultiplier: 1.0, headlightsWeight: 0, visibility: 0.96 };
    case 'overcast':
      return { gripMultiplier: 0.95, headlightsWeight: 0.25, visibility: 0.82 };
    case 'calima':
      return { gripMultiplier: 0.97, headlightsWeight: 0.15, visibility: 0.56 };
    case 'garua':
      return { gripMultiplier: 0.84, headlightsWeight: 1, visibility: 0.44 };
    case 'orographic_rain':
      return { gripMultiplier: 0.77, headlightsWeight: 1, visibility: 0.66 };
    case 'aguacero':
      return { gripMultiplier: 0.71, headlightsWeight: 1, visibility: 0.58 };
    case 'storm':
      return { gripMultiplier: 0.64, headlightsWeight: 1, visibility: 0.48 };
    case 'hail':
      return { gripMultiplier: 0.58, headlightsWeight: 1, visibility: 0.52 };
    // Nocturnal modifiers
    case 'night_frost':
      return { gripMultiplier: 0.90, headlightsWeight: 1, visibility: 0.82 };
    case 'night_breeze':
      return { gripMultiplier: 0.98, headlightsWeight: 1, visibility: 0.88 };
    case 'night_muggy':
      return { gripMultiplier: 0.95, headlightsWeight: 1, visibility: 0.66 };
    case 'night_rain':
      return { gripMultiplier: 0.74, headlightsWeight: 1, visibility: 0.54 };
    case 'night_wind_rain':
      return { gripMultiplier: 0.68, headlightsWeight: 1, visibility: 0.46 };
    case 'night_fog':
      return { gripMultiplier: 0.86, headlightsWeight: 1, visibility: 0.36 };
    case 'night_sereno':
      return { gripMultiplier: 0.88, headlightsWeight: 1, visibility: 0.58 };
    case 'rain':
      return { gripMultiplier: 0.78, headlightsWeight: 1, visibility: 0.72 };
    case 'fog':
      return { gripMultiplier: 0.88, headlightsWeight: 1, visibility: 0.48 };
    case 'night':
      return { gripMultiplier: 0.96, headlightsWeight: 1, visibility: 0.64 };
  }
}

export function getWeatherModifiers(w: WeatherState): {
  gripMultiplier: number;
  headlightsOn: boolean;
  visibility: number;
} {
  const a = getBaseWeatherModifiers(w.current);
  const b = getBaseWeatherModifiers(w.next);
  const t = easeWeatherBlend(w.blend);
  const headlightsWeight = lerp(a.headlightsWeight, b.headlightsWeight, t);
  return {
    gripMultiplier: lerp(a.gripMultiplier, b.gripMultiplier, t),
    headlightsOn: headlightsWeight >= 0.38,
    visibility: lerp(a.visibility, b.visibility, t),
  };
}
