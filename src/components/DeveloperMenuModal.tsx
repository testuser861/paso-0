import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Car,
  CloudRain,
  Compass,
  Feather,
  Map as MapIcon,
  Moon,
  Shield,
  Square,
  Sun,
  Users,
  Vibrate,
  VibrateOff,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { formatRecordingDuration } from '../game/gameRecorder';
import {
  ALL_DEV_VEHICLE_OPTIONS,
  DEV_MENU_TABS,
  DEV_TELEPORT_SPOTS,
  stepDevMenuTab,
  type DevMenuTabId,
  type DevPedRoleOption,
  type DevTeleportSpot,
} from '../game/devTools';
import {
  applyGamepadMenuEventToDom,
  clearGamepadMenuFocus,
  ensureDefaultGamepadFocus,
  getGamepadMenuHints,
  registerGamepadMenuHandler,
} from '../game/gamepadMenu';
import {
  DRY_WEATHER_CATALOG,
  NIGHT_DRY_WEATHER_CATALOG,
  NIGHT_RAIN_WEATHER_CATALOG,
  RAIN_WEATHER_CATALOG,
  WEATHER_SHORT_LABELS,
  isNightSolarHour,
} from '../game/weather';
import type { GamepadProfile, VehicleKind, WeatherTransitionMode, WeatherType } from '../game/types';

export interface DeveloperMenuStateSnapshot {
  weather: WeatherType;
  weatherCurrent: WeatherType;
  weatherBlend: number;
  weatherTransitioning: boolean;
  weatherTransitionRemainingSec: number;
  weatherTransitionMode: WeatherTransitionMode;
  puddleWetness: number;
  solarHours: number;
  headlightsOn: boolean;
  noclip: boolean;
  noclipSpeed: number;
  godMode: boolean;
  wantedLevel: number;
  inVehicle: boolean;
  vehicleName: string | null;
  posX: number;
  posZ: number;
  posY: number;
}

interface DeveloperMenuModalProps {
  open: boolean;
  state: DeveloperMenuStateSnapshot;
  gamepadConnected?: boolean;
  gamepadProfile?: GamepadProfile;
  onClose: () => void;
  onSpawnVehicle: (kind: VehicleKind, autoBoard: boolean) => void;
  onRepairVehicle: () => void;
  onClearExtraVehicles: () => void;
  onSetWeather: (weather: WeatherType, modeOverride?: WeatherTransitionMode) => void;
  onSetWeatherTransitionMode: (mode: WeatherTransitionMode) => void;
  onSetSolarHours: (hours: number) => void;
  onToggleHeadlights: () => void;
  onSpawnNpcs: (role: DevPedRoleOption, count: number) => void;
  onClearExtraNpcs: () => void;
  onToggleNoclip: () => void;
  onSetNoclipSpeed: (mult: number) => void;
  onToggleGodMode: () => void;
  onHealFull: () => void;
  onAddCash: (amount: number) => void;
  onGiveAmmo: () => void;
  onSetWantedLevel: (level: number) => void;
  onTeleport: (spot: DevTeleportSpot) => void;
  onTeleportRandomRamp: () => void;
  onRegenerateRamps: () => void;
  isValleMap?: boolean;
  regionTeleports?: ReadonlyArray<{ id: string; nombre: string; lat: number; lng: number }>;
  onTeleportRegion?: (region: { id: string; nombre: string; lat: number; lng: number }) => void;
  onOpenTeleportMap?: () => void;
  streamingOverlayOpen?: boolean;
  onToggleStreamingOverlay?: () => void;
  showJunctions?: boolean;
  onToggleShowJunctions?: () => void;
  showNursery?: boolean;
  onToggleShowNursery?: () => void;
  showTreeLodColors?: boolean;
  onToggleShowTreeLodColors?: () => void;
  showRoadInspector?: boolean;
  onToggleRoadInspector?: () => void;
  showInvariantColors?: boolean;
  onToggleInvariantColors?: () => void;
  useDtm?: boolean;
  hasDtmAvailable?: boolean;
  onToggleUseDtm?: () => void;
  roadMode?: 'clasico' | 'skylines' | 'hibrido';
  onToggleRoadMode?: () => void;
  experimentalRoads?: boolean;
  onToggleExperimentalRoads?: () => void;
  onOpenLabMode?: () => void;
  onClearTreeCache?: () => void;
  onClearGeometryCache?: () => void;
  vibrationEnabled?: boolean;
  onToggleVibration?: () => void;
  isRecording?: boolean;
  recordingElapsedSec?: number;
  onToggleRecording?: () => void;
  onTakeScreenshot?: () => void;
}

const WEATHER_TRANSITION_MODES: ReadonlyArray<{
  id: WeatherTransitionMode;
  label: string;
  hint: string;
}> = [
  { id: 'immediate', label: 'Inmediata', hint: 'Cambio instantáneo sin transición' },
  { id: 'accelerated', label: 'Acelerada', hint: 'Transición rápida (~4–7 s)' },
  { id: 'natural', label: 'Gradual', hint: 'Ritmo natural sin acelerar (~46–72 s)' },
];

const PED_ROLE_CHOICES: ReadonlyArray<{ id: DevPedRoleOption; label: string }> = [
  { id: 'random', label: 'Aleat.' },
  { id: 'citizen', label: 'Ciudad.' },
  { id: 'vendor', label: 'Vended.' },
  { id: 'police', label: 'Policía' },
];

const NOCLIP_SPEEDS = [1, 2.5, 5];

function formatHourClock(hours: number): string {
  const norm = ((hours % 24) + 24) % 24;
  const h = Math.floor(norm);
  const m = Math.floor((norm - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getTabIcon(id: DevMenuTabId) {
  switch (id) {
    case 'player':
      return <Shield className="w-3 h-3 shrink-0" />;
    case 'vehicles':
      return <Car className="w-3 h-3 shrink-0" />;
    case 'world':
      return <CloudRain className="w-3 h-3 shrink-0" />;
    case 'npcs':
      return <Users className="w-3 h-3 shrink-0" />;
    case 'tp':
      return <Compass className="w-3 h-3 shrink-0" />;
  }
}

export const DeveloperMenuModal: React.FC<DeveloperMenuModalProps> = ({
  open,
  state,
  gamepadConnected = false,
  gamepadProfile = 'xbox',
  onClose,
  onSpawnVehicle,
  onRepairVehicle,
  onClearExtraVehicles,
  onSetWeather,
  onSetWeatherTransitionMode,
  onSetSolarHours,
  onToggleHeadlights,
  onSpawnNpcs,
  onClearExtraNpcs,
  onToggleNoclip,
  onSetNoclipSpeed,
  onToggleGodMode,
  onHealFull,
  onAddCash,
  onGiveAmmo,
  onSetWantedLevel,
  onTeleport,
  onTeleportRandomRamp,
  onRegenerateRamps,
  isValleMap = false,
  regionTeleports = [],
  onTeleportRegion,
  onOpenTeleportMap,
  streamingOverlayOpen = false,
  onToggleStreamingOverlay,
  showJunctions = false,
  onToggleShowJunctions,
  showNursery = false,
  onToggleShowNursery,
  showTreeLodColors = false,
  onToggleShowTreeLodColors,
  showRoadInspector = false,
  onToggleRoadInspector,
  showInvariantColors = false,
  onToggleInvariantColors,
  useDtm = true,
  hasDtmAvailable = false,
  onToggleUseDtm,
  roadMode = 'clasico',
  onToggleRoadMode,
  experimentalRoads = false,
  onToggleExperimentalRoads,
  onOpenLabMode,
  onClearTreeCache,
  onClearGeometryCache,
  vibrationEnabled = true,
  onToggleVibration,
  isRecording = false,
  recordingElapsedSec = 0,
  onToggleRecording,
  onTakeScreenshot,
}) => {
  const [activeTab, setActiveTab] = useState<DevMenuTabId>('player');
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleKind>('wolverine');
  const [autoBoard, setAutoBoard] = useState<boolean>(true);
  const [selectedPedRole, setSelectedPedRole] = useState<DevPedRoleOption>('random');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const hints = getGamepadMenuHints(gamepadProfile);

  // Move focus cleanly to the first interactive item inside the new tab when using a controller
  useEffect(() => {
    if (!open || !gamepadConnected) return;
    const raf = requestAnimationFrame(() => {
      if (bodyRef.current) {
        clearGamepadMenuFocus();
        ensureDefaultGamepadFocus(bodyRef.current);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, activeTab, gamepadConnected]);

  // Register full gamepad navigation handler for the compact live trainer
  useEffect(() => {
    if (!open) return;
    return registerGamepadMenuHandler('dev', (ev) => {
      if (ev.back) {
        onClose();
        return true;
      }
      if (ev.lb || ev.rb) {
        setActiveTab((prev) => stepDevMenuTab(prev, ev.lb ? -1 : 1));
        return true;
      }
      if (ev.dir || ev.confirm) {
        const target = bodyRef.current ?? panelRef.current;
        return target ? applyGamepadMenuEventToDom(target, ev) : false;
      }
      return false;
    });
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed top-3 left-3 z-50 w-[296px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] flex flex-col rounded-md border border-amber-400/45 text-[#f4f1ea] shadow-[0_12px_32px_rgba(0,0,0,0.55)] overflow-hidden pointer-events-auto select-none"
      style={{ backgroundColor: 'rgba(11, 15, 22, 0.90)' }}
      role="region"
      aria-label="Menú de Desarrollador"
      data-gp-menu="dev"
      data-testid="developer-menu"
      ref={panelRef}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-white/10">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
            <h2 className="font-display text-sm font-extrabold tracking-wide uppercase text-amber-300 leading-none">
              Dev Menu
            </h2>
            {state.godMode && (
              <span className="px-1 py-[1px] rounded text-[9px] font-bold uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 leading-tight">
                Dios
              </span>
            )}
            {state.noclip && (
              <span className="px-1 py-[1px] rounded text-[9px] font-bold uppercase bg-sky-500/20 text-sky-300 border border-sky-400/40 leading-tight">
                Fly
              </span>
            )}
          </div>
          <div className="mt-1 text-[10px] text-[#f4f1ea]/65 font-mono-num truncate leading-none">
            {state.posX.toFixed(0)}, {state.posZ.toFixed(0)}, {state.posY.toFixed(0)} · {formatHourClock(state.solarHours)}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onTakeScreenshot && (
            <button
              type="button"
              data-gp-skip="true"
              data-testid="dev-screenshot-header"
              onClick={onTakeScreenshot}
              className="p-1 rounded border border-amber-400/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 hover:text-amber-100 transition-colors cursor-pointer"
              aria-label="Tomar screenshot con coordenadas"
              title="Tomar screenshot con coordenadas"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            data-gp-skip="true"
            onClick={onClose}
            className="p-1 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/80 hover:text-white transition-colors cursor-pointer"
            aria-label="Cerrar menú developer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Category Tabs (LB / RB) */}
      <div
        role="tablist"
        aria-label="Categorías del menú developer"
        className="flex items-center gap-0.5 px-1.5 py-1.5 border-b border-white/10 bg-black/20"
      >
        {DEV_MENU_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-gp-skip="true"
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 py-1 px-1 rounded text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'bg-amber-500 text-[#090d14]'
                  : 'text-[#f4f1ea]/70 hover:text-[#f4f1ea] hover:bg-white/8'
              }`}
            >
              {getTabIcon(tab.id)}
              <span className="truncate leading-none">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Tab Content */}
      <div
        ref={bodyRef}
        className="overflow-y-auto p-2.5 space-y-2 max-h-[550px]"
        data-testid={`dev-tab-${activeTab}`}
      >
        {activeTab === 'player' && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-gp-default="true"
                onClick={onToggleGodMode}
                className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  state.godMode
                    ? 'border-emerald-400/80 bg-emerald-500/25 text-emerald-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]'
                }`}
              >
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span>{state.godMode ? 'Dios: ON' : 'Dios: OFF'}</span>
              </button>

              <button
                type="button"
                onClick={onToggleNoclip}
                className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  state.noclip
                    ? 'border-sky-400/80 bg-sky-500/25 text-sky-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]'
                }`}
              >
                <Feather className="w-3.5 h-3.5 shrink-0" />
                <span>{state.noclip ? 'Noclip: ON' : 'Noclip: OFF'}</span>
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 rounded border border-white/10 bg-black/20">
              <span className="px-1.5 text-[10px] text-[#f4f1ea]/65 whitespace-nowrap">
                Vel. fly
              </span>
              {NOCLIP_SPEEDS.map((mult) => (
                <button
                  key={mult}
                  type="button"
                  onClick={() => onSetNoclipSpeed(mult)}
                  className={`flex-1 py-1 rounded text-[11px] font-mono-num font-bold transition-colors cursor-pointer ${
                    state.noclipSpeed === mult
                      ? 'bg-amber-500 text-[#090d14]'
                      : 'text-[#f4f1ea]/75 hover:bg-white/8 hover:text-[#f4f1ea]'
                  }`}
                >
                  {mult}x
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onHealFull}
                className="px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea] transition-colors cursor-pointer"
              >
                Curar 100%
              </button>
              <button
                type="button"
                onClick={() => onAddCash(5000)}
                className="px-2 py-1.5 rounded border border-emerald-400/35 bg-emerald-500/12 hover:bg-emerald-500/22 text-[11px] font-bold text-emerald-200 transition-colors cursor-pointer"
              >
                +$5,000 COP
              </button>
            </div>

            <button
              type="button"
              onClick={onGiveAmmo}
              className="w-full px-2 py-1.5 rounded border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-bold text-amber-200 transition-colors cursor-pointer"
            >
              Pistola + Munición Full
            </button>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onSetWantedLevel(0)}
                className="px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea] transition-colors cursor-pointer"
              >
                Limpiar (0★)
              </button>
              <button
                type="button"
                onClick={() => onSetWantedLevel(Math.min(5, state.wantedLevel + 1))}
                className="px-2 py-1.5 rounded border border-rose-400/35 bg-rose-500/12 hover:bg-rose-500/22 text-[11px] font-bold text-rose-200 transition-colors cursor-pointer"
              >
                +1★ ({state.wantedLevel}/5)
              </button>
            </div>

            {onToggleVibration && (
              <button
                type="button"
                data-testid="dev-toggle-vibration"
                aria-pressed={vibrationEnabled}
                onClick={onToggleVibration}
                className={`w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  vibrationEnabled
                    ? 'border-emerald-400/60 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/75'
                }`}
              >
                {vibrationEnabled ? (
                  <Vibrate className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <VibrateOff className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{vibrationEnabled ? 'Vibración: ON' : 'Vibración: OFF'}</span>
              </button>
            )}

            {onToggleRecording && (
              <button
                type="button"
                data-testid="dev-toggle-recording"
                aria-pressed={isRecording}
                onClick={onToggleRecording}
                className={`w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  isRecording
                    ? 'border-rose-400/80 bg-rose-500/25 hover:bg-rose-500/35 text-rose-100'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]'
                }`}
              >
                {isRecording ? (
                  <>
                    <Square className="w-3 h-3 fill-rose-400 text-rose-400 shrink-0" />
                    <span className="font-mono-num">
                      Detener y guardar ({formatRecordingDuration(recordingElapsedSec)})
                    </span>
                  </>
                ) : (
                  <>
                    <Video className="w-3.5 h-3.5 text-rose-300 shrink-0" />
                    <span>Grabar juego (720p)</span>
                  </>
                )}
              </button>
            )}

            {onTakeScreenshot && (
              <button
                type="button"
                data-testid="dev-take-screenshot"
                onClick={onTakeScreenshot}
                className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-bold text-amber-100 transition-colors cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>Screenshot con coords</span>
              </button>
            )}
          </>
        )}

        {activeTab === 'vehicles' && (
          <>
            <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded border border-white/10 bg-black/20 text-[11px] text-[#f4f1ea]/85 cursor-pointer">
              <span>Subirse al spawnear</span>
              <input
                type="checkbox"
                data-gp-default="true"
                checked={autoBoard}
                onChange={(e) => setAutoBoard(e.target.checked)}
                className="accent-amber-400 w-3.5 h-3.5 cursor-pointer"
              />
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              {ALL_DEV_VEHICLE_OPTIONS.map((v) => {
                const active = selectedVehicle === v.kind;
                return (
                  <button
                    key={v.kind}
                    type="button"
                    onClick={() => {
                      setSelectedVehicle(v.kind);
                      onSpawnVehicle(v.kind, autoBoard);
                    }}
                    className={`text-left px-2 py-1.5 rounded border transition-colors cursor-pointer ${
                      active
                        ? 'border-amber-400/80 bg-amber-500/20 text-[#f4f1ea]'
                        : 'border-white/12 bg-white/[0.04] hover:bg-white/[0.10] text-[#f4f1ea]'
                    }`}
                  >
                    <div className="text-[11px] font-bold truncate leading-tight">{v.name}</div>
                    <div className="text-[9px] text-[#f4f1ea]/60 font-mono-num leading-tight mt-0.5">
                      {v.maxSpeedKmh} km/h
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={onRepairVehicle}
                disabled={!state.inVehicle}
                className={`inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded border text-[11px] font-semibold transition-colors ${
                  state.inVehicle
                    ? 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea] cursor-pointer'
                    : 'border-white/10 bg-white/[0.02] text-[#f4f1ea]/35 cursor-not-allowed'
                }`}
              >
                <Wrench className="w-3 h-3" />
                <span>Reparar</span>
              </button>
              <button
                type="button"
                onClick={onClearExtraVehicles}
                className="px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea]/85 transition-colors cursor-pointer"
              >
                Limpiar extra
              </button>
            </div>
          </>
        )}

        {activeTab === 'world' && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-gp-default="true"
                onClick={() => onSetSolarHours(12.5)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded border border-amber-300/35 bg-amber-400/12 hover:bg-amber-400/22 text-[11px] font-bold text-amber-200 transition-colors cursor-pointer"
              >
                <Sun className="w-3 h-3" />
                <span>Día</span>
              </button>
              <button
                type="button"
                onClick={() => onSetSolarHours(17.75)}
                className="px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea] transition-colors cursor-pointer"
              >
                Atardecer
              </button>
              <button
                type="button"
                onClick={() => onSetSolarHours(22.5)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded border border-sky-400/35 bg-sky-500/12 hover:bg-sky-500/22 text-[11px] font-bold text-sky-200 transition-colors cursor-pointer"
              >
                <Moon className="w-3 h-3" />
                <span>Noche</span>
              </button>
              <button
                type="button"
                onClick={() => onSetSolarHours(6.2)}
                className="px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea] transition-colors cursor-pointer"
              >
                Amanecer
              </button>
            </div>

            <div className="px-2 py-1.5 rounded border border-white/10 bg-black/20">
              <div className="flex items-center justify-between text-[10px] mb-1">
                <label htmlFor="dev-solar-slider" className="text-[#f4f1ea]/75">
                  Hora solar
                </label>
                <span className="font-mono-num font-bold text-amber-300">
                  {formatHourClock(state.solarHours)}
                </span>
              </div>
              <input
                id="dev-solar-slider"
                type="range"
                min={0}
                max={23.9}
                step={0.1}
                data-gp-step="0.5"
                value={state.solarHours}
                onChange={(e) => onSetSolarHours(parseFloat(e.target.value))}
                className="w-full accent-amber-400 cursor-pointer"
              />
              <button
                type="button"
                onClick={onToggleHeadlights}
                className={`mt-1.5 w-full px-2 py-1 rounded border text-[10px] font-semibold transition-colors cursor-pointer ${
                  state.headlightsOn
                    ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/80'
                }`}
              >
                Farolas: {state.headlightsOn ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="p-2 rounded border border-white/10 bg-black/25 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-bold uppercase tracking-wider text-[#f4f1ea]/75">
                  Transición clima
                </span>
                <span
                  className="font-mono-num text-[9px] text-amber-300/90 truncate"
                  data-testid="dev-weather-status"
                >
                  {state.weatherTransitioning
                    ? `${WEATHER_SHORT_LABELS[state.weatherCurrent]} → ${WEATHER_SHORT_LABELS[state.weather]} · ${Math.round(state.weatherBlend * 100)}%`
                    : WEATHER_SHORT_LABELS[state.weather]}
                </span>
              </div>

              <div
                role="radiogroup"
                aria-label="Modo de transición del clima"
                className="grid grid-cols-3 gap-1 p-0.5 rounded border border-white/10 bg-black/30"
              >
                {WEATHER_TRANSITION_MODES.map((m) => {
                  const selected = state.weatherTransitionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onSetWeatherTransitionMode(m.id)}
                      className={`py-1 px-1 rounded text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-amber-500 text-[#090d14]'
                          : 'text-[#f4f1ea]/75 hover:bg-white/10 hover:text-[#f4f1ea]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 text-[9px] text-[#f4f1ea]/55 leading-tight">
                <span className="truncate">
                  {WEATHER_TRANSITION_MODES.find((m) => m.id === state.weatherTransitionMode)?.hint}
                </span>
                <span className="font-mono-num text-sky-200/85 shrink-0" data-testid="dev-puddle-wetness">
                  Charcos {Math.round(state.puddleWetness * 100)}%
                  {state.weatherTransitioning
                    ? ` · ~${Math.max(1, Math.ceil(state.weatherTransitionRemainingSec))}s`
                    : ''}
                </span>
              </div>

              <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(state.weatherBlend * 100)} aria-label="Progreso de transición del clima">
                <div
                  className="h-full bg-amber-400 transition-[width] duration-150"
                  style={{ width: `${Math.round(state.weatherBlend * 100)}%` }}
                />
              </div>

              {(() => {
                const isNight = isNightSolarHour(state.solarHours);

                const renderWeatherGrid = (
                  title: string,
                  entries: typeof DRY_WEATHER_CATALOG,
                  accent: 'amber' | 'sky' | 'indigo' | 'teal',
                  enabled: boolean,
                  badgeText?: string,
                  cols: 2 | 3 = 2
                ) => {
                  const titleColor =
                    accent === 'amber'
                      ? 'text-amber-200/80'
                      : accent === 'indigo'
                      ? 'text-indigo-200/85'
                      : accent === 'teal'
                      ? 'text-cyan-200/85'
                      : 'text-sky-200/80';
                  const activeCls =
                    accent === 'amber'
                      ? 'border-amber-400/80 bg-amber-500/20 text-amber-200'
                      : accent === 'indigo'
                      ? 'border-indigo-400/80 bg-indigo-500/25 text-indigo-100'
                      : accent === 'teal'
                      ? 'border-cyan-400/80 bg-cyan-500/22 text-cyan-100'
                      : 'border-sky-400/80 bg-sky-500/20 text-sky-200';
                  const pendingCls =
                    accent === 'amber'
                      ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                      : accent === 'indigo'
                      ? 'border-indigo-300 bg-indigo-500/30 text-indigo-50'
                      : accent === 'teal'
                      ? 'border-cyan-300 bg-cyan-500/28 text-cyan-50'
                      : 'border-sky-300 bg-sky-500/25 text-sky-100';

                  return (
                    <div className={enabled ? 'space-y-1' : 'space-y-1 opacity-55'}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[9px] font-bold uppercase tracking-wider ${titleColor}`}>
                          {title}
                        </span>
                        {badgeText && (
                          <span className="text-[8px] font-semibold uppercase tracking-wide px-1 py-[1px] rounded border border-white/15 bg-white/5 text-[#f4f1ea]/65">
                            {badgeText}
                          </span>
                        )}
                      </div>
                      <div className={cols === 3 ? 'grid grid-cols-3 gap-1' : 'grid grid-cols-2 gap-1'}>
                        {entries.map((w, idx) => {
                          const active = state.weather === w.id;
                          const isPending = state.weatherTransitioning && active;
                          const isLastOdd =
                            cols === 2 && idx === entries.length - 1 && entries.length % 2 === 1;
                          return (
                            <button
                              key={w.id}
                              type="button"
                              disabled={!enabled}
                              aria-pressed={active}
                              onClick={() => onSetWeather(w.id)}
                              className={`px-1.5 py-[4px] rounded border text-[10px] font-semibold transition-colors truncate ${
                                isLastOdd ? 'col-span-2' : ''
                              } ${
                                !enabled
                                  ? 'border-white/10 bg-white/[0.02] text-[#f4f1ea]/40 cursor-not-allowed'
                                  : isPending
                                  ? `${pendingCls} cursor-pointer`
                                  : active
                                  ? `${activeCls} cursor-pointer`
                                  : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85 cursor-pointer'
                              }`}
                            >
                              {w.shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                };

                const renderLockedNotice = (title: string, badge: string, count: number) => (
                  <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded border border-dashed border-white/15 bg-white/[0.02] text-[#f4f1ea]/50">
                    <span className="text-[9px] font-semibold uppercase tracking-wide truncate">
                      {title} ({count})
                    </span>
                    <span className="text-[8px] font-bold uppercase tracking-wide px-1 py-[1px] rounded border border-white/15 bg-white/5 text-[#f4f1ea]/60 shrink-0">
                      {badge}
                    </span>
                  </div>
                );

                return (
                  <div className="space-y-1.5 pt-0.5">
                    {isNight ? (
                      <>
                        {renderWeatherGrid(
                          'Noches despejadas',
                          NIGHT_DRY_WEATHER_CATALOG,
                          'indigo',
                          true,
                          'Noche',
                          3
                        )}
                        {renderWeatherGrid(
                          'Lluvias y humedad nocturna',
                          NIGHT_RAIN_WEATHER_CATALOG,
                          'teal',
                          true,
                          'Noche',
                          2
                        )}
                        {renderWeatherGrid(
                          'Lluvias y tormentas',
                          RAIN_WEATHER_CATALOG,
                          'sky',
                          true,
                          undefined,
                          2
                        )}
                        {renderLockedNotice(
                          'Soleados y nublados',
                          'Solo día',
                          DRY_WEATHER_CATALOG.length
                        )}
                      </>
                    ) : (
                      <>
                        {renderWeatherGrid(
                          'Soleados y nublados',
                          DRY_WEATHER_CATALOG,
                          'amber',
                          true,
                          'Día',
                          2
                        )}
                        {renderWeatherGrid(
                          'Lluvias y tormentas',
                          RAIN_WEATHER_CATALOG,
                          'sky',
                          true,
                          undefined,
                          2
                        )}
                        {renderLockedNotice(
                          'Climas nocturnos',
                          'Solo noche',
                          NIGHT_DRY_WEATHER_CATALOG.length + NIGHT_RAIN_WEATHER_CATALOG.length
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
            </div>
          </>
        )}

        {activeTab === 'npcs' && (
          <>
            <div className="grid grid-cols-4 gap-1 p-1 rounded border border-white/10 bg-black/20">
              {PED_ROLE_CHOICES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedPedRole(r.id)}
                  className={`py-1 rounded text-[10px] font-bold transition-colors cursor-pointer ${
                    selectedPedRole === r.id
                      ? 'bg-amber-500 text-[#090d14]'
                      : 'text-[#f4f1ea]/75 hover:bg-white/8 hover:text-[#f4f1ea]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-gp-default="true"
                onClick={() => onSpawnNpcs(selectedPedRole, 1)}
                className="px-2 py-2 rounded bg-amber-500 hover:bg-amber-400 text-[#090d14] text-[11px] font-extrabold transition-colors cursor-pointer"
              >
                Spawn +1
              </button>
              <button
                type="button"
                onClick={() => onSpawnNpcs(selectedPedRole, 5)}
                className="px-2 py-2 rounded border border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[11px] font-bold transition-colors cursor-pointer"
              >
                Spawn +5
              </button>
            </div>

            <button
              type="button"
              onClick={onClearExtraNpcs}
              className="w-full px-2 py-1.5 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-[11px] font-semibold text-[#f4f1ea]/85 transition-colors cursor-pointer"
            >
              Limpiar NPCs spawneados
            </button>
          </>
        )}

        {activeTab === 'tp' && (
          <>
            {onOpenTeleportMap && (
              <button
                type="button"
                data-gp-default="true"
                data-testid="dev-open-teleport-map"
                onClick={onOpenTeleportMap}
                className="w-full px-2.5 py-2 rounded border border-cyan-400/70 bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-100 text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <MapIcon className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                <span>Mapa de Teletransporte</span>
              </button>
            )}

            {onToggleStreamingOverlay && (
              <button
                type="button"
                onClick={onToggleStreamingOverlay}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  streamingOverlayOpen
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {streamingOverlayOpen ? 'Overlay streaming: ON' : 'Overlay streaming: OFF'}
              </button>
            )}

            {isValleMap && onToggleShowJunctions && (
              <button
                type="button"
                data-testid="dev-toggle-show-junctions"
                onClick={onToggleShowJunctions}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  showJunctions
                    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {showJunctions ? 'Ver cruces: ON' : 'Ver cruces: OFF'}
              </button>
            )}

            {isValleMap && onToggleShowNursery && (
              <button
                type="button"
                data-testid="dev-toggle-show-nursery"
                onClick={onToggleShowNursery}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  showNursery
                    ? 'border-lime-400/70 bg-lime-500/20 text-lime-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {showNursery ? 'Vivero: ON' : 'Vivero: OFF'}
              </button>
            )}

            {isValleMap && onToggleShowTreeLodColors && (
              <button
                type="button"
                data-testid="dev-toggle-tree-lod-colors"
                onClick={onToggleShowTreeLodColors}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  showTreeLodColors
                    ? 'border-rose-400/70 bg-rose-500/20 text-rose-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {showTreeLodColors ? 'Colores LOD árboles: ON' : 'Colores LOD árboles: OFF'}
              </button>
            )}

            {isValleMap && onToggleRoadInspector && (
              <button
                type="button"
                data-testid="dev-toggle-road-inspector"
                onClick={onToggleRoadInspector}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  showRoadInspector
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {showRoadInspector ? 'Inspector vial: ON' : 'Inspector vial: OFF'}
              </button>
            )}

            {isValleMap && onToggleInvariantColors && (
              <button
                type="button"
                data-testid="dev-toggle-invariant-colors"
                onClick={onToggleInvariantColors}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  showInvariantColors
                    ? 'border-fuchsia-400/70 bg-fuchsia-500/20 text-fuchsia-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {showInvariantColors ? 'Colorear invariantes: ON' : 'Colorear invariantes: OFF'}
              </button>
            )}

            {isValleMap && onToggleUseDtm && (
              <button
                type="button"
                data-testid="dev-toggle-use-dtm"
                onClick={onToggleUseDtm}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  useDtm && hasDtmAvailable
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                    : useDtm
                      ? 'border-white/20 bg-white/8 text-[#f4f1ea]/75'
                      : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {`Usar DTM (Fase 1): ${useDtm ? (hasDtmAvailable ? 'ON' : 'ON (sin net/)') : 'OFF'}`}
              </button>
            )}

            {isValleMap && onToggleRoadMode && (
              <button
                type="button"
                data-testid="dev-toggle-skylines-roads"
                onClick={onToggleRoadMode}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  roadMode === 'skylines'
                    ? 'border-violet-400/70 bg-violet-500/20 text-violet-200'
                    : roadMode === 'hibrido'
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {roadMode === 'skylines'
                  ? 'Vías: Skylines'
                  : roadMode === 'hibrido'
                  ? 'Vías: Híbrido'
                  : 'Vías: Clásico'}
              </button>
            )}

            {isValleMap && onToggleExperimentalRoads && (
              <button
                type="button"
                data-testid="dev-toggle-experimental-roads"
                aria-pressed={experimentalRoads && roadMode === 'clasico'}
                onClick={onToggleExperimentalRoads}
                className={`w-full px-2 py-1.5 rounded border text-[11px] font-bold transition-colors cursor-pointer ${
                  experimentalRoads && roadMode === 'clasico'
                    ? 'border-amber-400/80 bg-amber-500/25 text-amber-200'
                    : 'border-white/15 bg-white/5 hover:bg-white/12 text-[#f4f1ea]/85'
                }`}
              >
                {experimentalRoads && roadMode === 'clasico'
                  ? 'Algoritmo vías nuevo: ON'
                  : 'Algoritmo vías nuevo: OFF'}
              </button>
            )}

            {isValleMap && onOpenLabMode && (
              <button
                type="button"
                data-testid="dev-open-lab-mode"
                onClick={onOpenLabMode}
                className="w-full px-2.5 py-2 rounded border border-cyan-400/75 bg-cyan-600/25 hover:bg-cyan-500/35 text-cyan-100 text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Wrench className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                <span>Modo Laboratorio</span>
              </button>
            )}

            {isValleMap && onClearTreeCache && (
              <button
                type="button"
                data-testid="dev-clear-tree-cache"
                onClick={onClearTreeCache}
                className="w-full px-2 py-1.5 rounded border border-amber-400/45 bg-amber-500/12 hover:bg-amber-500/22 text-[11px] font-bold text-amber-100 transition-colors cursor-pointer"
              >
                Borrar caché de árboles
              </button>
            )}

            {isValleMap && onClearGeometryCache && (
              <button
                type="button"
                data-testid="dev-clear-geometry-cache"
                onClick={onClearGeometryCache}
                className="w-full px-2 py-1.5 rounded border border-cyan-400/45 bg-cyan-500/12 hover:bg-cyan-500/22 text-[11px] font-bold text-cyan-100 transition-colors cursor-pointer"
              >
                Borrar caché de geometría
              </button>
            )}

            {isValleMap && regionTeleports.length > 0 && onTeleportRegion && (
              <div className="space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  Regiones integradas (Valle)
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {regionTeleports.map((reg) => (
                    <button
                      key={reg.id}
                      type="button"
                      data-gp-default={!onOpenTeleportMap && reg.id === 'caldas' ? 'true' : undefined}
                      onClick={() => onTeleportRegion(reg)}
                      className="text-left px-2 py-1.5 rounded border border-amber-400/40 bg-amber-500/12 hover:bg-amber-500/22 text-[10px] font-semibold text-amber-100 leading-tight transition-colors cursor-pointer"
                    >
                      {reg.nombre}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-gp-default={!onOpenTeleportMap && !isValleMap ? 'true' : undefined}
                onClick={onTeleportRandomRamp}
                className="px-2 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-[#090d14] text-[11px] font-extrabold transition-colors cursor-pointer"
              >
                Rampa Random
              </button>
              <button
                type="button"
                onClick={onRegenerateRamps}
                className="px-2 py-1.5 rounded border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-bold transition-colors cursor-pointer"
              >
                Regen. Rampas
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {DEV_TELEPORT_SPOTS.map((spot) => (
                <button
                  key={spot.id}
                  type="button"
                  onClick={() => onTeleport(spot)}
                  className="text-left px-2 py-1.5 rounded border border-white/12 bg-white/[0.04] hover:bg-white/[0.10] text-[10px] font-semibold text-[#f4f1ea] leading-tight transition-colors cursor-pointer"
                >
                  {spot.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Compact Control Legend Footer */}
      <div className="px-2.5 py-1.5 border-t border-white/10 bg-black/25 flex items-center justify-between gap-2 text-[9px] text-[#f4f1ea]/60 font-mono-num">
        {gamepadConnected ? (
          <>
            <span className="truncate">
              {hints.tabPrev}/{hints.tabNext} tab · {hints.confirm} usar
            </span>
            <span className="shrink-0">{hints.back} cerrar</span>
          </>
        ) : (
          <>
            <span className="truncate">Tiempo real activo</span>
            <span className="shrink-0">Ñ cerrar</span>
          </>
        )}
      </div>
    </div>
  );
};
