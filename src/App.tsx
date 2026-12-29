import React, { Suspense, lazy, useCallback, useEffect, useRef, useState, useReducer } from 'react';
import { CaldasWorld } from './components/CaldasWorld';
import { LabWorldView } from './components/LabWorldView';
import { TitleScreen } from './components/TitleScreen';
import { LoadingScreen } from './components/LoadingScreen';
import { GraphicsSettingsModal, type OptionsTabId } from './components/GraphicsSettingsModal';
import { ModalErrorBoundary } from './components/ModalErrorBoundary';
import {
  appFlowReducer,
  createInitialAppFlowState,
  resolveBodyDataState,
} from './app/appFlow';
import {
  ABURRA_ENGINE_READY,
  fetchAburraManifestSummary,
  isAburraSelectable,
  type AburraManifestSummary,
  type MapId,
} from './world/aburraConfig';
import { getActiveMap } from './game/activeMap';
import { GameAudio } from './game/audio';
import './game/geo';
import { buildGpsRoute } from './game/gps';
import {
  getDefaultGraphicsSettings,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
  type PerformanceTelemetry,
} from './game/graphicsSettings';
import {
  getDefaultAudioSettings,
  getDefaultDisplaySettings,
  getDefaultGamepadControls,
  getDefaultPcControls,
  loadAudioSettings,
  loadDisplaySettings,
  loadGamepadControls,
  loadPcControls,
  saveAudioSettings,
  saveDisplaySettings,
  saveGamepadControls,
  savePcControls,
  type AudioSettings,
  type DisplaySettings,
  type GamepadControlsSettings,
  type PcControlsSettings,
} from './game/settings';
import type { GamepadProfile } from './game/gamepad';
import type { CustomWaypoint, LatLng } from './game/types';

const MapPickerModal = lazy(() =>
  import('./components/MapPickerModal').then((m) => ({ default: m.MapPickerModal }))
);

interface AppErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  AppErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error);
    return { hasError: true, message };
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="w-screen h-screen bg-[#0b0f14] text-[#f4f1ea] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-sm border border-amber-400/35 bg-[#0f1621] p-6 shadow-2xl text-center">
            <h1 className="font-display text-2xl font-extrabold uppercase tracking-wide text-amber-300">
              Error al iniciar el juego
            </h1>
            <p className="mt-2 text-sm text-[#f4f1ea]/80">
              Ocurrió un problema inesperado al cargar la escena 3D.
            </p>
            {this.state.message && (
              <p className="mt-2 text-xs font-mono-num text-rose-300/90 break-words">
                {this.state.message}
              </p>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2 rounded-sm bg-amber-500 hover:bg-amber-400 text-[#080c12] text-xs font-extrabold uppercase tracking-wider cursor-pointer"
            >
              Recargar juego
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function readAutoStartParam(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  } catch {
    return false;
  }
}

const DEFAULT_TITLE_TELEMETRY: PerformanceTelemetry = {
  fps: 0,
  drawCalls: 0,
  triangles: 0,
  visibleChunks: 0,
  totalChunks: 0,
  activeVehicles: 0,
  activePeds: 0,
  renderWidth: 1280,
  renderHeight: 720,
};

function AppContent() {
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings>(() =>
    loadDisplaySettings()
  );
  const [graphicsSettings, setGraphicsSettings] = useState<GraphicsSettings>(() =>
    loadGraphicsSettings(false)
  );
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() =>
    loadAudioSettings()
  );
  const [pcControls, setPcControls] = useState<PcControlsSettings>(() =>
    loadPcControls()
  );
  const [gamepadControls, setGamepadControls] = useState<GamepadControlsSettings>(() =>
    loadGamepadControls()
  );
  const [aburraManifest, setAburraManifest] = useState<AburraManifestSummary | null>(null);
  const [titleModal, setTitleModal] = useState<'none' | 'map' | 'settings'>('none');
  const [labStandaloneOpen, setLabStandaloneOpen] = useState<boolean>(false);
  const [titleSettingsCapturing, setTitleSettingsCapturing] = useState<boolean>(false);
  const [titleWaypoint, setTitleWaypoint] = useState<CustomWaypoint | null>(null);
  const [titleGpStatus, setTitleGpStatus] = useState<{
    connected: boolean;
    profile: GamepadProfile;
    label: string;
  }>({ connected: false, profile: 'xbox', label: '' });
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState<boolean>(false);
  const previewAudioRef = useRef<GameAudio | null>(null);

  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  const quotaBanner = gmpQuotaExceeded ? (
    <div
      role="status"
      className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-[120] shadow-sm"
    >
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit{' '}
        <a
          href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-semibold text-amber-950 hover:text-amber-800"
        >
          maps developer site
        </a>{' '}
        for instructions to update your account.
      </span>
    </div>
  ) : null;

  const [flow, dispatch] = useReducer(appFlowReducer, undefined, () =>
    createInitialAppFlowState({
      selectedMapId: loadDisplaySettings().selectedMapId,
      aburraAvailable: false,
      autoStart: readAutoStartParam(),
    })
  );

  // Sync body dataset state for title and loading screens.
  // Once 'playing', CaldasWorld updates body.dataset.state across playing/paused/gameover.
  useEffect(() => {
    if (flow.screen === 'title' || flow.screen === 'loading') {
      document.body.dataset.state = resolveBodyDataState(flow.screen);
    }
  }, [flow.screen]);

  // Only fetch the Aburrá manifest when the streaming engine is marked ready.
  useEffect(() => {
    if (!ABURRA_ENGINE_READY) {
      setAburraManifest(null);
      dispatch({ type: 'SET_ABURRA_AVAILABILITY', available: false });
      return;
    }
    let cancelled = false;
    void fetchAburraManifestSummary().then((manifest) => {
      if (cancelled) return;
      setAburraManifest(manifest);
      dispatch({
        type: 'SET_ABURRA_AVAILABILITY',
        available: isAburraSelectable(ABURRA_ENGINE_READY, manifest),
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (titleModal !== 'settings') {
      setTitleSettingsCapturing(false);
    }
  }, [titleModal]);

  useEffect(() => {
    if (flow.screen !== 'title' || titleModal !== 'settings') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code === 'Escape' && !titleSettingsCapturing) {
        setTitleModal('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flow.screen, titleModal, titleSettingsCapturing]);

  const handleSelectMap = useCallback((mapId: MapId) => {
    dispatch({ type: 'SELECT_MAP', mapId });
    setDisplaySettings((prev) => {
      const next: DisplaySettings = { ...prev, selectedMapId: mapId };
      saveDisplaySettings(next);
      return next;
    });
  }, []);

  const handleStartGame = useCallback(() => {
    setTitleModal('none');
    setLabStandaloneOpen(false);
    dispatch({ type: 'START_GAME' });
  }, []);

  const handleOpenLabModeFromTitle = useCallback(() => {
    setTitleModal('none');
    setLabStandaloneOpen(true);
  }, []);

  const handleLoadProgress = useCallback((progress: number, label: string) => {
    dispatch({ type: 'LOADING_PROGRESS', progress, label });
  }, []);

  const handleEngineReady = useCallback(() => {
    dispatch({ type: 'ENGINE_READY' });
  }, []);

  const handleEngineError = useCallback((message: string) => {
    dispatch({ type: 'ENGINE_ERROR', message });
  }, []);

  const handleReturnToTitle = useCallback(() => {
    setTitleModal('none');
    setLabStandaloneOpen(false);
    setDisplaySettings(loadDisplaySettings());
    setGraphicsSettings(loadGraphicsSettings(false));
    setAudioSettings(loadAudioSettings());
    setPcControls(loadPcControls());
    setGamepadControls(loadGamepadControls());
    dispatch({ type: 'RETURN_TO_TITLE' });
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => undefined);
    } else {
      document.documentElement?.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (flow.screen !== 'title') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code !== 'F11' || ev.repeat) return;
      if (titleModal === 'settings' && titleSettingsCapturing) return;
      ev.preventDefault();
      handleToggleFullscreen();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flow.screen, titleModal, titleSettingsCapturing, handleToggleFullscreen]);

  const handleChangeGraphics = useCallback((next: GraphicsSettings) => {
    setGraphicsSettings(next);
    saveGraphicsSettings(next);
  }, []);

  const handleChangeDisplay = useCallback((next: DisplaySettings) => {
    const merged: DisplaySettings = { ...next, selectedMapId: flow.selectedMapId };
    setDisplaySettings(merged);
    saveDisplaySettings(merged);
  }, [flow.selectedMapId]);

  const handleChangeAudio = useCallback((next: AudioSettings) => {
    setAudioSettings(next);
    saveAudioSettings(next);
    previewAudioRef.current?.applySettings(next);
  }, []);

  const handleChangePcControls = useCallback((next: PcControlsSettings) => {
    setPcControls(next);
    savePcControls(next);
  }, []);

  const handleChangeGamepadControls = useCallback((next: GamepadControlsSettings) => {
    setGamepadControls(next);
    saveGamepadControls(next);
  }, []);

  const handleTestAudio = useCallback(() => {
    if (!previewAudioRef.current) {
      previewAudioRef.current = new GameAudio();
    }
    previewAudioRef.current.applySettings(audioSettings);
    previewAudioRef.current.unlock();
    previewAudioRef.current.playUiClick();
  }, [audioSettings]);

  const handleResetTitleOptionsTab = useCallback(
    (tab: OptionsTabId) => {
      if (tab === 'display') {
        const def = { ...getDefaultDisplaySettings(), selectedMapId: flow.selectedMapId };
        setDisplaySettings(def);
        saveDisplaySettings(def);
        const defG = getDefaultGraphicsSettings(false);
        setGraphicsSettings((prev) => {
          const next = { ...prev, fpsCap: defG.fpsCap, showFpsCounter: defG.showFpsCounter };
          saveGraphicsSettings(next);
          return next;
        });
      } else if (tab === 'graphics') {
        const def = getDefaultGraphicsSettings(false);
        setGraphicsSettings((prev) => {
          const next = { ...def, fpsCap: prev.fpsCap, showFpsCounter: prev.showFpsCounter };
          saveGraphicsSettings(next);
          return next;
        });
      } else if (tab === 'audio') {
        const def = getDefaultAudioSettings();
        setAudioSettings(def);
        saveAudioSettings(def);
        previewAudioRef.current?.applySettings(def);
      } else if (tab === 'pc') {
        const def = getDefaultPcControls();
        setPcControls(def);
        savePcControls(def);
      } else if (tab === 'gamepad') {
        const def = getDefaultGamepadControls();
        setGamepadControls(def);
        saveGamepadControls(def);
      }
    },
    [flow.selectedMapId]
  );

  const handleSelectTitleDestination = useCallback(
    (dest: LatLng, label: string) => {
      const activeMap = getActiveMap();
      const routePath =
        flow.selectedMapId === 'aburra'
          ? [activeMap.origin, dest]
          : buildGpsRoute(activeMap.origin, dest);
      setTitleWaypoint({
        lat: dest.lat,
        lng: dest.lng,
        label,
        routePath,
      });
    },
    [flow.selectedMapId]
  );

  if (labStandaloneOpen) {
    return (
      <>
        {quotaBanner}
        <LabWorldView
          initialTileKey="9_63"
          onExit={() => {
            setLabStandaloneOpen(false);
            dispatch({ type: 'RETURN_TO_TITLE' });
          }}
        />
      </>
    );
  }

  if (flow.screen === 'title') {
    return (
      <>
        {quotaBanner}
        <TitleScreen
          selectedMapId={flow.selectedMapId}
          aburraAvailable={flow.aburraAvailable}
          aburraManifest={aburraManifest}
          activeModal={titleModal}
          onSelectMap={handleSelectMap}
          onStart={handleStartGame}
          onOpenLabMode={handleOpenLabModeFromTitle}
          onOpenMap={() => setTitleModal('map')}
          onOpenSettings={() => setTitleModal('settings')}
          onCloseModal={() => setTitleModal('none')}
          onGamepadStatusChange={setTitleGpStatus}
        />

        <Suspense fallback={null}>
          {titleModal === 'map' && (
            <MapPickerModal
              open={true}
              mapId={flow.selectedMapId}
              playerPos={getActiveMap().origin}
              playerHeading={-Math.PI / 2}
              vehicles={[]}
              places={[...getActiveMap().places]}
              activeWaypoint={titleWaypoint}
              gamepadConnected={titleGpStatus.connected}
              gamepadProfile={titleGpStatus.profile}
              onClose={() => setTitleModal('none')}
              onSelectDestination={handleSelectTitleDestination}
              onClearDestination={() => setTitleWaypoint(null)}
            />
          )}
        </Suspense>

        {titleModal === 'settings' && (
          <ModalErrorBoundary
            title="Error en opciones del juego"
            onClose={() => setTitleModal('none')}
          >
            <GraphicsSettingsModal
              open={true}
              settings={graphicsSettings}
              displaySettings={displaySettings}
              audioSettings={audioSettings}
              pcControls={pcControls}
              gamepadControls={gamepadControls}
              isFullscreen={isFullscreen}
              telemetry={DEFAULT_TITLE_TELEMETRY}
              gamepadConnected={titleGpStatus.connected}
              gamepadProfile={titleGpStatus.profile}
              onChange={handleChangeGraphics}
              onChangeDisplay={handleChangeDisplay}
              onChangeAudio={handleChangeAudio}
              onChangePcControls={handleChangePcControls}
              onChangeGamepadControls={handleChangeGamepadControls}
              onTestAudio={handleTestAudio}
              onToggleFullscreen={handleToggleFullscreen}
              onResetDefault={handleResetTitleOptionsTab}
              onCapturingChange={setTitleSettingsCapturing}
              onClose={() => setTitleModal('none')}
            />
          </ModalErrorBoundary>
        )}
      </>
    );
  }

  return (
    <>
      {quotaBanner}
      <CaldasWorld
        key={flow.engineSessionId}
        selectedMapId={flow.activeMapId ?? 'caldas'}
        onOpenStandaloneLab={() => setLabStandaloneOpen(true)}
        onLoadProgress={handleLoadProgress}
        onEngineReady={handleEngineReady}
        onEngineError={handleEngineError}
        onReturnToTitle={handleReturnToTitle}
      />

      {flow.screen === 'loading' && (
        <LoadingScreen
          mapId={flow.activeMapId ?? 'caldas'}
          progress={flow.loadingProgress}
          label={flow.loadingLabel}
          error={flow.error}
          onReturnTitle={handleReturnToTitle}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppContent />
    </AppErrorBoundary>
  );
}
