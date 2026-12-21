export interface RadioTrack {
  id: string;
  folderName: string;
  title: string;
  audioFileName: string;
  audioUrl: string;
  coverUrl: string | null;
  subtitleUrl: string | null;
}

export interface RadioStation {
  id: string;
  name: string;
  tracks: RadioTrack[];
}

export interface RadioCatalog {
  stations: RadioStation[];
}

export interface RadioHudState {
  stationId: string;
  stationName: string;
  stationIndex: number;
  stationCount: number;
  trackId: string | null;
  trackTitle: string | null;
  coverUrl: string | null;
  isPlaying: boolean;
  holdProgress01: number;
}

export interface RadioWheelStationSlot {
  id: string;
  name: string;
  trackTitle: string | null;
  coverUrl: string | null;
}

export interface RadioWheelUiState {
  open: boolean;
  selectedStationId: string;
  activeStationId: string;
  dx: number;
  dy: number;
  stations: RadioWheelStationSlot[];
}

export interface RadioHoldState {
  holding: boolean;
  holdSec: number;
  triggeredThisHold: boolean;
  tapCooldownSec: number;
  doubleTapArmed: boolean;
}

export const RADIO_HOLD_THRESHOLD_SEC = 0.25;
export const RADIO_DOUBLE_TAP_WINDOW_SEC = 0.35;
export const RADIO_OFF_STATION_ID = 'off';
export const RADIO_OFF_STATION_NAME = 'Radio apagada';
export const DEFAULT_TRACK_DURATION_SEC = 180;
export const RADIO_TRACK_GAP_SEC = 0.65;
export const RADIO_STATIC_INTERFERENCE_SEC = 1.0;
export const RADIO_STATIC_MUSIC_HOLD_SEC = 0.72;

export interface RadioStaticMix {
  active: boolean;
  progress01: number;
  musicGainScale: number;
  staticGainScale: number;
}

export function shouldTriggerRadioStatic(
  prevStationId: string | null,
  nextStationId: string | null,
  playbackActive: boolean
): boolean {
  if (!playbackActive) return false;
  if (!prevStationId || !nextStationId) return false;
  if (nextStationId === RADIO_OFF_STATION_ID) {
    return false;
  }
  return prevStationId !== nextStationId;
}

export function computeRadioStaticMix(
  remainingSec: number,
  durationSec = RADIO_STATIC_INTERFERENCE_SEC
): RadioStaticMix {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : RADIO_STATIC_INTERFERENCE_SEC;
  const safeRem = Number.isFinite(remainingSec) ? Math.max(0, Math.min(safeDur, remainingSec)) : 0;
  if (safeRem <= 0) {
    return {
      active: false,
      progress01: 1,
      musicGainScale: 1,
      staticGainScale: 0,
    };
  }

  const elapsed = safeDur - safeRem;
  const progress01 = Math.max(0, Math.min(1, elapsed / safeDur));
  const holdFrac = Math.min(0.95, RADIO_STATIC_MUSIC_HOLD_SEC / RADIO_STATIC_INTERFERENCE_SEC);
  const musicGainScale =
    progress01 <= holdFrac
      ? 0
      : Math.max(0, Math.min(1, (progress01 - holdFrac) / (1 - holdFrac)));

  let staticGainScale = 1;
  if (progress01 < 0.03) {
    staticGainScale = progress01 / 0.03;
  } else if (progress01 > 0.7) {
    staticGainScale = Math.max(0, 1 - (progress01 - 0.7) / 0.3);
  }

  return {
    active: true,
    progress01,
    musicGainScale,
    staticGainScale,
  };
}

export interface StationBroadcastState {
  stationId: string;
  currentTrack: RadioTrack | null;
  positionSec: number;
  durationSec: number;
  inGap: boolean;
  gapRemainingSec: number;
}

export function createStationBroadcastState(
  station: RadioStation,
  getDurationSec?: (trackId: string) => number | undefined,
  rng: () => number = Math.random
): StationBroadcastState {
  const track = pickRandomTrack(station.tracks, null, rng);
  const rawDur = track ? getDurationSec?.(track.id) : undefined;
  const durationSec =
    typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0.5
      ? rawDur
      : DEFAULT_TRACK_DURATION_SEC;
  return {
    stationId: station.id,
    currentTrack: track,
    positionSec: 0,
    durationSec,
    inGap: false,
    gapRemainingSec: 0,
  };
}

export function stepStationBroadcastState(
  state: StationBroadcastState,
  tracks: ReadonlyArray<RadioTrack>,
  dtSec: number,
  getDurationSec?: (trackId: string) => number | undefined,
  rng: () => number = Math.random
): boolean {
  if (tracks.length === 0) {
    state.currentTrack = null;
    state.positionSec = 0;
    state.inGap = false;
    state.gapRemainingSec = 0;
    return false;
  }

  let trackChanged = false;
  if (!state.currentTrack) {
    state.currentTrack = pickRandomTrack(tracks, null, rng);
    state.positionSec = 0;
    state.inGap = false;
    state.gapRemainingSec = 0;
    const rawDur = state.currentTrack ? getDurationSec?.(state.currentTrack.id) : undefined;
    state.durationSec =
      typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0.5
        ? rawDur
        : DEFAULT_TRACK_DURATION_SEC;
    trackChanged = true;
  }

  let remaining = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
  let guard = 0;
  while (remaining > 0 && guard < 64) {
    guard++;
    if (state.inGap) {
      if (remaining < state.gapRemainingSec) {
        state.gapRemainingSec -= remaining;
        remaining = 0;
      } else {
        remaining -= state.gapRemainingSec;
        state.inGap = false;
        state.gapRemainingSec = 0;
        const nextTrack = pickRandomTrack(tracks, state.currentTrack?.id ?? null, rng);
        state.currentTrack = nextTrack;
        state.positionSec = 0;
        const rawDur = nextTrack ? getDurationSec?.(nextTrack.id) : undefined;
        state.durationSec =
          typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0.5
            ? rawDur
            : DEFAULT_TRACK_DURATION_SEC;
        trackChanged = true;
      }
    } else {
      const knownDur = state.currentTrack ? getDurationSec?.(state.currentTrack.id) : undefined;
      if (typeof knownDur === 'number' && Number.isFinite(knownDur) && knownDur > 0.5) {
        state.durationSec = knownDur;
      }
      const dur = Math.max(1, state.durationSec);
      const leftInTrack = Math.max(0, dur - state.positionSec);
      if (remaining < leftInTrack) {
        state.positionSec += remaining;
        remaining = 0;
      } else {
        remaining -= leftInTrack;
        state.positionSec = dur;
        state.inGap = true;
        state.gapRemainingSec = RADIO_TRACK_GAP_SEC;
      }
    }
  }

  return trackChanged;
}

export function extractTrackTitleFromFilename(fileName: string): string {
  const clean = fileName.split(/[\\/]/).pop() ?? fileName;
  const lastDot = clean.lastIndexOf('.');
  return lastDot > 0 ? clean.slice(0, lastDot) : clean;
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'es', { numeric: true, sensitivity: 'base' });
}

export function pickRandomTrack(
  tracks: ReadonlyArray<RadioTrack>,
  excludeTrackId: string | null = null,
  rng: () => number = Math.random
): RadioTrack | null {
  if (tracks.length === 0) return null;
  if (tracks.length === 1) return tracks[0];

  const candidates =
    excludeTrackId !== null ? tracks.filter((t) => t.id !== excludeTrackId) : tracks;
  const pool = candidates.length > 0 ? candidates : tracks;
  const rawIdx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * pool.length);
  return pool[rawIdx] ?? pool[0];
}

export function getNextStationIndex(
  stations: ReadonlyArray<Pick<RadioStation, 'id'>>,
  currentIndex: number
): number {
  if (stations.length === 0) return 0;
  if (currentIndex < 0 || currentIndex >= stations.length) return 0;
  return (currentIndex + 1) % stations.length;
}

export function getStationWheelAngleRad(index: number, total: number): number {
  if (total <= 0) return -Math.PI / 2;
  return -Math.PI / 2 + (index * Math.PI * 2) / total;
}

export function selectStationFromWheelVector(
  dx: number,
  dy: number,
  stations: ReadonlyArray<Pick<RadioStation, 'id'>>,
  fallbackStationId: string,
  minMagnitude = 0.2
): string {
  if (stations.length === 0) return fallbackStationId;
  const mag = Math.hypot(dx, dy);
  if (!Number.isFinite(mag) || mag < minMagnitude) {
    return fallbackStationId;
  }

  const pointerAngle = Math.atan2(dy, dx);
  let bestId = fallbackStationId;
  let bestDiff = Infinity;

  for (let i = 0; i < stations.length; i++) {
    const targetAngle = getStationWheelAngleRad(i, stations.length);
    const diff = Math.abs(
      Math.atan2(Math.sin(pointerAngle - targetAngle), Math.cos(pointerAngle - targetAngle))
    );
    if (diff < bestDiff) {
      bestDiff = diff;
      bestId = stations[i].id;
    }
  }

  return bestId;
}

export function clampWheelVectorRadial(
  dx: number,
  dy: number,
  maxRadius: number
): { dx: number; dy: number } {
  const safeMax = Number.isFinite(maxRadius) && maxRadius > 0 ? maxRadius : 80;
  const x = Number.isFinite(dx) ? dx : 0;
  const y = Number.isFinite(dy) ? dy : 0;
  const mag = Math.hypot(x, y);
  if (mag <= safeMax || mag === 0) {
    return { dx: x, dy: y };
  }
  const scale = safeMax / mag;
  return { dx: x * scale, dy: y * scale };
}

export function stepWheelPointerDelta(
  curDx: number,
  curDy: number,
  deltaX: number,
  deltaY: number,
  maxRadius = 80,
  sensitivity = 0.85
): { dx: number; dy: number } {
  const dX = Number.isFinite(deltaX) ? deltaX : 0;
  const dY = Number.isFinite(deltaY) ? deltaY : 0;
  if (Math.abs(dX) > 180 || Math.abs(dY) > 180) {
    return clampWheelVectorRadial(curDx, curDy, maxRadius);
  }
  return clampWheelVectorRadial(curDx + dX * sensitivity, curDy + dY * sensitivity, maxRadius);
}

export function stepRadioWheelStationByOffset(
  stations: ReadonlyArray<Pick<RadioWheelStationSlot, 'id'>>,
  currentStationId: string,
  stepOffset: number,
  radius = 48
): { selectedStationId: string; dx: number; dy: number } {
  if (stations.length === 0) {
    return { selectedStationId: currentStationId, dx: 0, dy: 0 };
  }
  const curIdx = Math.max(
    0,
    stations.findIndex((s) => s.id === currentStationId)
  );
  const delta = stepOffset === 0 ? 0 : stepOffset > 0 ? 1 : -1;
  const nextIdx = (curIdx + delta + stations.length) % stations.length;
  const angle = getStationWheelAngleRad(nextIdx, stations.length);
  return {
    selectedStationId: stations[nextIdx].id,
    dx: Math.cos(angle) * radius,
    dy: Math.sin(angle) * radius,
  };
}

export function createRadioHoldState(): RadioHoldState {
  return {
    holding: false,
    holdSec: 0,
    triggeredThisHold: false,
    tapCooldownSec: 0,
    doubleTapArmed: false,
  };
}

export function stepRadioHold(
  state: RadioHoldState,
  held: boolean,
  dt: number,
  thresholdSec = RADIO_HOLD_THRESHOLD_SEC,
  doubleTapWindowSec = RADIO_DOUBLE_TAP_WINDOW_SEC
): { triggerSwitch: boolean; shortTap: boolean; doubleTap: boolean; progress01: number } {
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const thresh = Math.max(0.05, thresholdSec);

  if (held) {
    if (!state.holding) {
      state.doubleTapArmed = state.tapCooldownSec > 0;
      state.tapCooldownSec = 0;
    }
    state.holding = true;
    state.holdSec += safeDt;
    if (!state.triggeredThisHold && state.holdSec >= thresh) {
      state.triggeredThisHold = true;
      state.doubleTapArmed = false;
      state.tapCooldownSec = 0;
      return {
        triggerSwitch: true,
        shortTap: false,
        doubleTap: false,
        progress01: 1,
      };
    }
    return {
      triggerSwitch: false,
      shortTap: false,
      doubleTap: false,
      progress01: state.triggeredThisHold ? 1 : Math.min(1, state.holdSec / thresh),
    };
  }

  if (state.holding) {
    const wasQuickTap = !state.triggeredThisHold && state.holdSec > 0;
    const doubleTap = wasQuickTap && state.doubleTapArmed;
    const shortTap = wasQuickTap && !doubleTap;
    state.holding = false;
    state.holdSec = 0;
    state.triggeredThisHold = false;
    state.doubleTapArmed = false;
    state.tapCooldownSec = shortTap ? Math.max(0.1, doubleTapWindowSec) : 0;
    return {
      triggerSwitch: false,
      shortTap,
      doubleTap,
      progress01: 0,
    };
  }

  if (state.tapCooldownSec > 0 && safeDt > 0) {
    state.tapCooldownSec = Math.max(0, state.tapCooldownSec - safeDt);
  }
  return {
    triggerSwitch: false,
    shortTap: false,
    doubleTap: false,
    progress01: 0,
  };
}

export const FALLBACK_RADIO_CATALOG: RadioCatalog = {
  stations: [
    { id: 'emisora1', name: 'emisora1', tracks: [] },
    { id: 'emisora2', name: 'emisora2', tracks: [] },
    { id: 'emisora3', name: 'emisora3', tracks: [] },
  ],
};
