import type { GamePhase } from '../game/types';
import { getMapDisplayName, type MapId } from '../world/aburraConfig';

export type AppScreen = 'title' | 'loading' | 'playing';

export interface AppFlowState {
  screen: AppScreen;
  selectedMapId: MapId;
  activeMapId: MapId | null;
  loadingProgress: number;
  loadingLabel: string;
  aburraAvailable: boolean;
  error: string | null;
  engineSessionId: number;
}

export type AppFlowAction =
  | { type: 'SELECT_MAP'; mapId: MapId }
  | { type: 'SET_ABURRA_AVAILABILITY'; available: boolean }
  | { type: 'START_GAME' }
  | { type: 'LOADING_PROGRESS'; progress: number; label?: string }
  | { type: 'ENGINE_READY' }
  | { type: 'ENGINE_ERROR'; message: string }
  | { type: 'RETURN_TO_TITLE' };

export function sanitizeSelectedMapId(
  mapId: MapId | string | null | undefined,
  aburraAvailable: boolean
): MapId {
  if (mapId === 'aburra' && aburraAvailable) {
    return 'aburra';
  }
  return 'caldas';
}

export function createInitialAppFlowState(options?: {
  selectedMapId?: MapId | string | null;
  aburraAvailable?: boolean;
  autoStart?: boolean;
}): AppFlowState {
  const aburraAvailable = Boolean(options?.aburraAvailable);
  const selectedMapId = sanitizeSelectedMapId(options?.selectedMapId, aburraAvailable);
  const autoStart = Boolean(options?.autoStart);

  if (autoStart) {
    return {
      screen: 'loading',
      selectedMapId,
      activeMapId: selectedMapId,
      loadingProgress: 0,
      loadingLabel: `Preparando ${getMapDisplayName(selectedMapId)}…`,
      aburraAvailable,
      error: null,
      engineSessionId: 1,
    };
  }

  return {
    screen: 'title',
    selectedMapId,
    activeMapId: null,
    loadingProgress: 0,
    loadingLabel: '',
    aburraAvailable,
    error: null,
    engineSessionId: 0,
  };
}

export function appFlowReducer(state: AppFlowState, action: AppFlowAction): AppFlowState {
  switch (action.type) {
    case 'SELECT_MAP': {
      if (state.screen !== 'title') return state;
      if (action.mapId === 'aburra' && !state.aburraAvailable) return state;
      if (state.selectedMapId === action.mapId) return state;
      return { ...state, selectedMapId: action.mapId };
    }

    case 'SET_ABURRA_AVAILABILITY': {
      if (state.aburraAvailable === action.available) return state;
      const nextSelected = sanitizeSelectedMapId(state.selectedMapId, action.available);
      return {
        ...state,
        aburraAvailable: action.available,
        selectedMapId: nextSelected,
      };
    }

    case 'START_GAME': {
      if (state.screen !== 'title') return state;
      const mapId = sanitizeSelectedMapId(state.selectedMapId, state.aburraAvailable);
      return {
        ...state,
        screen: 'loading',
        selectedMapId: mapId,
        activeMapId: mapId,
        loadingProgress: 0,
        loadingLabel: `Preparando ${getMapDisplayName(mapId)}…`,
        error: null,
        engineSessionId: state.engineSessionId + 1,
      };
    }

    case 'LOADING_PROGRESS': {
      if (state.screen !== 'loading') return state;
      const raw = Number.isFinite(action.progress) ? action.progress : 0;
      const clamped = Math.max(0, Math.min(1, raw));
      const nextProgress = Math.max(state.loadingProgress, clamped);
      const nextLabel = action.label ?? state.loadingLabel;
      if (nextProgress === state.loadingProgress && nextLabel === state.loadingLabel) {
        return state;
      }
      return {
        ...state,
        loadingProgress: nextProgress,
        loadingLabel: nextLabel,
      };
    }

    case 'ENGINE_READY': {
      if (state.screen !== 'loading') return state;
      return {
        ...state,
        screen: 'playing',
        loadingProgress: 1,
        error: null,
      };
    }

    case 'ENGINE_ERROR': {
      if (state.screen === 'title') return state;
      return {
        ...state,
        error: action.message || 'No se pudo inicializar el motor 3D.',
      };
    }

    case 'RETURN_TO_TITLE': {
      if (state.screen === 'title' && state.activeMapId === null && state.error === null) {
        return state;
      }
      return {
        ...state,
        screen: 'title',
        activeMapId: null,
        loadingProgress: 0,
        loadingLabel: '',
        error: null,
      };
    }
  }
}

export function resolveBodyDataState(screen: AppScreen, gamePhase?: GamePhase): string {
  if (screen === 'title') return 'title';
  if (screen === 'loading') return 'loading';
  return gamePhase && gamePhase !== 'title' ? gamePhase : 'playing';
}
