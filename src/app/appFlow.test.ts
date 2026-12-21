import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appFlowReducer,
  createInitialAppFlowState,
  resolveBodyDataState,
  sanitizeSelectedMapId,
} from './appFlow';
import {
  ABURRA_ENGINE_READY,
  getAburraCardStatusText,
  isAburraSelectable,
} from '../world/aburraConfig';

test('appFlow starts in title with caldas selected and no active engine', () => {
  const state = createInitialAppFlowState();
  assert.equal(state.screen, 'title');
  assert.equal(state.selectedMapId, 'caldas');
  assert.equal(state.activeMapId, null);
  assert.equal(state.aburraAvailable, false);
  assert.equal(state.engineSessionId, 0);
  assert.equal(state.error, null);
});

test('appFlow falls back to caldas if persisted selectedMapId is aburra while unavailable', () => {
  assert.equal(sanitizeSelectedMapId('aburra', false), 'caldas');
  assert.equal(sanitizeSelectedMapId('aburra', true), 'aburra');
  assert.equal(sanitizeSelectedMapId('unknown', true), 'caldas');

  const unavailable = createInitialAppFlowState({
    selectedMapId: 'aburra',
    aburraAvailable: false,
  });
  assert.equal(unavailable.selectedMapId, 'caldas');

  const available = createInitialAppFlowState({
    selectedMapId: 'aburra',
    aburraAvailable: true,
  });
  assert.equal(available.selectedMapId, 'aburra');
});

test('appFlow autostart enters loading directly with activeMapId and session 1', () => {
  const state = createInitialAppFlowState({ autoStart: true });
  assert.equal(state.screen, 'loading');
  assert.equal(state.activeMapId, 'caldas');
  assert.equal(state.engineSessionId, 1);
  assert.match(state.loadingLabel, /Caldas clásico/);
});

test('appFlow enforces map availability on SELECT_MAP and SET_ABURRA_AVAILABILITY', () => {
  let state = createInitialAppFlowState({ aburraAvailable: false });
  state = appFlowReducer(state, { type: 'SELECT_MAP', mapId: 'aburra' });
  assert.equal(state.selectedMapId, 'caldas');

  state = appFlowReducer(state, { type: 'SET_ABURRA_AVAILABILITY', available: true });
  state = appFlowReducer(state, { type: 'SELECT_MAP', mapId: 'aburra' });
  assert.equal(state.selectedMapId, 'aburra');

  state = appFlowReducer(state, { type: 'SET_ABURRA_AVAILABILITY', available: false });
  assert.equal(state.selectedMapId, 'caldas');
});

test('appFlow transitions title -> loading -> playing -> title and increments engineSessionId each play', () => {
  let state = createInitialAppFlowState({ aburraAvailable: true });
  state = appFlowReducer(state, { type: 'SELECT_MAP', mapId: 'aburra' });

  // Start first session
  state = appFlowReducer(state, { type: 'START_GAME' });
  assert.equal(state.screen, 'loading');
  assert.equal(state.activeMapId, 'aburra');
  assert.equal(state.engineSessionId, 1);
  assert.equal(state.loadingProgress, 0);

  // Ignore SELECT_MAP while loading
  const unchanged = appFlowReducer(state, { type: 'SELECT_MAP', mapId: 'caldas' });
  assert.equal(unchanged.selectedMapId, 'aburra');

  // Monotonic clamped progress
  state = appFlowReducer(state, { type: 'LOADING_PROGRESS', progress: 0.4, label: 'Cielo…' });
  assert.equal(state.loadingProgress, 0.4);
  assert.equal(state.loadingLabel, 'Cielo…');
  state = appFlowReducer(state, { type: 'LOADING_PROGRESS', progress: 0.2, label: 'Atrás' });
  assert.equal(state.loadingProgress, 0.4);
  state = appFlowReducer(state, { type: 'LOADING_PROGRESS', progress: 1.5, label: 'Listo' });
  assert.equal(state.loadingProgress, 1);

  // Ready -> playing
  state = appFlowReducer(state, { type: 'ENGINE_READY' });
  assert.equal(state.screen, 'playing');
  assert.equal(state.loadingProgress, 1);

  // Return to title -> destroys active engine session state
  state = appFlowReducer(state, { type: 'RETURN_TO_TITLE' });
  assert.equal(state.screen, 'title');
  assert.equal(state.activeMapId, null);
  assert.equal(state.loadingProgress, 0);
  assert.equal(state.error, null);
  assert.equal(state.selectedMapId, 'aburra');

  // Play again -> brand new engineSessionId
  state = appFlowReducer(state, { type: 'START_GAME' });
  assert.equal(state.screen, 'loading');
  assert.equal(state.engineSessionId, 2);
});

test('appFlow records ENGINE_ERROR and clears it on RETURN_TO_TITLE', () => {
  let state = createInitialAppFlowState();
  state = appFlowReducer(state, { type: 'START_GAME' });
  state = appFlowReducer(state, { type: 'ENGINE_ERROR', message: 'WebGL no disponible' });
  assert.equal(state.error, 'WebGL no disponible');

  state = appFlowReducer(state, { type: 'RETURN_TO_TITLE' });
  assert.equal(state.screen, 'title');
  assert.equal(state.error, null);
});

test('aburraConfig keeps Valle disabled while ABURRA_ENGINE_READY is false or manifest has no regions', () => {
  assert.equal(ABURRA_ENGINE_READY, false);
  const manifestWithCaldas = { regions: [{ id: 'caldas', nombre: 'Caldas' }] };
  const emptyManifest = { regions: [] };

  assert.equal(isAburraSelectable(false, manifestWithCaldas), false);
  assert.equal(isAburraSelectable(true, null), false);
  assert.equal(isAburraSelectable(true, emptyManifest), false);
  assert.equal(isAburraSelectable(true, manifestWithCaldas), true);

  assert.equal(getAburraCardStatusText(false, manifestWithCaldas), 'En construcción');
  assert.equal(getAburraCardStatusText(true, emptyManifest), 'En construcción');
  assert.equal(
    getAburraCardStatusText(true, manifestWithCaldas),
    'Disponible: Caldas'
  );
  assert.equal(
    getAburraCardStatusText(true, manifestWithCaldas, ['Caldas', 'La Estrella']),
    'Disponible: Caldas, La Estrella'
  );
});

test('resolveBodyDataState maps app screen and game phase cleanly', () => {
  assert.equal(resolveBodyDataState('title'), 'title');
  assert.equal(resolveBodyDataState('loading'), 'loading');
  assert.equal(resolveBodyDataState('playing'), 'playing');
  assert.equal(resolveBodyDataState('playing', 'paused'), 'paused');
  assert.equal(resolveBodyDataState('playing', 'gameover'), 'gameover');
  assert.equal(resolveBodyDataState('playing', 'title'), 'playing');
});
