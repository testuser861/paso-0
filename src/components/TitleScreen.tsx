import React, { useEffect, useRef, useState } from 'react';
import { Gamepad2, Lock, Map as MapIcon, Sliders, Wrench } from 'lucide-react';
import {
  createGamepadEdgeTracker,
  decodeGamepad,
  detectGamepadProfile,
  getGamepadDisplayName,
  selectActiveGamepad,
  stepGamepadEdges,
  type GamepadProfile,
} from '../game/gamepad';
import {
  applyGamepadMenuEventToDom,
  clearGamepadMenuFocus,
  createGamepadMenuRepeater,
  dispatchGamepadMenuEvent,
  ensureDefaultGamepadFocus,
  getGamepadMenuHints,
  stepGamepadMenuNav,
} from '../game/gamepadMenu';
import {
  ABURRA_CREDITS,
  ABURRA_ENGINE_READY,
  MAP_CATALOG,
  getAburraCardStatusText,
  getIntegratedAburraRegionNames,
  type AburraManifestSummary,
  type MapId,
} from '../world/aburraConfig';

interface TitleScreenProps {
  selectedMapId: MapId;
  aburraAvailable: boolean;
  aburraManifest: AburraManifestSummary | null;
  activeModal: 'none' | 'map' | 'settings';
  onSelectMap: (mapId: MapId) => void;
  onStart: () => void;
  onOpenLabMode?: () => void;
  onOpenMap: () => void;
  onOpenSettings: () => void;
  onCloseModal: () => void;
  onGamepadStatusChange?: (status: {
    connected: boolean;
    profile: GamepadProfile;
    label: string;
  }) => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  selectedMapId,
  aburraAvailable,
  aburraManifest,
  activeModal,
  onSelectMap,
  onStart,
  onOpenLabMode,
  onOpenMap,
  onOpenSettings,
  onCloseModal,
  onGamepadStatusChange,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [gpStatus, setGpStatus] = useState<{
    connected: boolean;
    profile: GamepadProfile;
    label: string;
  }>({ connected: false, profile: 'xbox', label: '' });

  const stateRef = useRef({
    activeModal,
    onStart,
    onCloseModal,
    onGamepadStatusChange,
  });
  stateRef.current = {
    activeModal,
    onStart,
    onCloseModal,
    onGamepadStatusChange,
  };

  // Standalone gamepad polling loop active ONLY while TitleScreen is mounted.
  useEffect(() => {
    let rafId = 0;
    let active = true;
    let preferredIndex: number | null = null;
    const edgeTracker = createGamepadEdgeTracker();
    const repeater = createGamepadMenuRepeater();
    let lastConnected = false;
    let lastProfile: GamepadProfile = 'xbox';
    let lastLabel = '';
    let lastTimeMs = performance.now();
    let gpPrimed = false;
    const confirmUnlockMs = performance.now() + 280;

    const syncStatus = (connected: boolean, profile: GamepadProfile, label: string) => {
      if (
        connected === lastConnected &&
        profile === lastProfile &&
        label === lastLabel
      ) {
        return;
      }
      lastConnected = connected;
      lastProfile = profile;
      lastLabel = label;
      const next = { connected, profile, label };
      setGpStatus(next);
      stateRef.current.onGamepadStatusChange?.(next);
      if (!connected) {
        clearGamepadMenuFocus();
      } else if (stateRef.current.activeModal === 'none' && menuRef.current) {
        ensureDefaultGamepadFocus(menuRef.current);
      }
    };

    const onConnected = (ev: GamepadEvent) => {
      preferredIndex = ev.gamepad.index;
      const profile = detectGamepadProfile(ev.gamepad.id);
      syncStatus(true, profile, getGamepadDisplayName(profile));
    };

    const onDisconnected = (ev: GamepadEvent) => {
      if (preferredIndex === ev.gamepad.index) {
        preferredIndex = null;
      }
    };

    const onPointerDown = () => {
      clearGamepadMenuFocus();
    };

    window.addEventListener('gamepadconnected', onConnected);
    window.addEventListener('gamepaddisconnected', onDisconnected);
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    const tick = (nowMs: number) => {
      if (!active) return;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastTimeMs) / 1000));
      lastTimeMs = nowMs;

      const pads =
        typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
          ? navigator.getGamepads()
          : [];
      const pad = selectActiveGamepad(pads, preferredIndex);
      const readout = decodeGamepad(pad);
      const edges = stepGamepadEdges(edgeTracker, readout);

      if (readout.connected) {
        const modal = stateRef.current.activeModal;
        const navEv = stepGamepadMenuNav(repeater, readout, edges, nowMs, {
          allowStickNav: modal !== 'map',
        });
        syncStatus(true, readout.profile, readout.displayName);
        if (!gpPrimed) {
          // Baseline buttons/sticks already held when TitleScreen mounts so returning from
          // StatusModal with A / Start never immediately clicks "Jugar" again.
          gpPrimed = true;
          rafId = requestAnimationFrame(tick);
          return;
        }

        if (modal === 'settings') {
          if (navEv.dir || navEv.confirm || navEv.back || navEv.lb || navEv.rb || navEv.altX || navEv.altY || navEv.start) {
            if (!dispatchGamepadMenuEvent('graphics', navEv) && navEv.back) {
              stateRef.current.onCloseModal();
            }
          }
        } else if (modal === 'map') {
          const zoomDelta = readout.throttle - readout.brake - readout.lookY * 0.9;
          const hasActivity =
            Boolean(
              navEv.dir ||
                navEv.confirm ||
                navEv.back ||
                navEv.lb ||
                navEv.rb ||
                navEv.altX ||
                navEv.altY ||
                navEv.start ||
                edges.l3 ||
                edges.r3
            ) ||
            Math.abs(readout.moveX) > 0.02 ||
            Math.abs(readout.moveY) > 0.02 ||
            Math.abs(zoomDelta) > 0.02;
          if (hasActivity) {
            window.dispatchEvent(
              new CustomEvent('caldas:gp-map-control', {
                detail: {
                  ev: navEv,
                  panX: readout.moveX,
                  panY: readout.moveY,
                  zoomDelta,
                  l3: edges.l3,
                  r3: edges.r3,
                  dt,
                },
              })
            );
          }
        } else {
          const allowConfirm = nowMs >= confirmUnlockMs;
          const safeEv = allowConfirm
            ? navEv
            : { ...navEv, confirm: false, start: false };
          if (safeEv.dir || safeEv.confirm || safeEv.start) {
            const container = menuRef.current;
            if (safeEv.dir || safeEv.confirm) {
              if (container) {
                applyGamepadMenuEventToDom(container, safeEv);
              }
            } else if (safeEv.start) {
              const focused = container?.querySelector<HTMLElement>('[data-gp-focused="true"]');
              if (focused) {
                focused.click();
              } else {
                stateRef.current.onStart();
              }
            }
          }
        }
      } else {
        gpPrimed = false;
        syncStatus(false, 'xbox', '');
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('gamepadconnected', onConnected);
      window.removeEventListener('gamepaddisconnected', onDisconnected);
      window.removeEventListener('pointerdown', onPointerDown);
      clearGamepadMenuFocus();
    };
  }, []);

  useEffect(() => {
    if (!gpStatus.connected) return;
    if (activeModal !== 'none') return;
    const raf = requestAnimationFrame(() => {
      if (menuRef.current) {
        ensureDefaultGamepadFocus(menuRef.current);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [gpStatus.connected, activeModal]);

  useEffect(() => {
    if (activeModal !== 'none') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.repeat) return;
      if (ev.code === 'Enter' || ev.code === 'Space') {
        const target = ev.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'SELECT')
        ) {
          return;
        }
        ev.preventDefault();
        stateRef.current.onStart();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal]);

  const gpHints = getGamepadMenuHints(gpStatus.profile);
  const integratedNames = getIntegratedAburraRegionNames();
  const aburraStatusText = getAburraCardStatusText(
    ABURRA_ENGINE_READY,
    aburraManifest,
    integratedNames
  );

  return (
    <main
      ref={menuRef}
      data-gp-menu="title"
      data-testid="title-screen"
      className="relative w-screen h-screen overflow-hidden bg-[#0b0f14] text-[#f4f1ea] flex flex-col justify-between p-6 sm:p-10 lg:p-12"
      style={{
        backgroundImage: [
          'radial-gradient(ellipse 72% 82% at 82% 48%, rgba(245, 158, 11, 0.08) 0%, rgba(15, 23, 36, 0.25) 48%, rgba(8, 12, 18, 0.92) 100%)',
          'repeating-linear-gradient(-24deg, rgba(248, 250, 252, 0.018) 0px, rgba(248, 250, 252, 0.018) 1px, transparent 1px, transparent 42px)',
          'linear-gradient(108deg, #080c12 0%, #0b111b 46%, #111926 100%)',
        ].join(', '),
      }}
    >
      {/* Subtle valley silhouette backdrop (pure SVG, no WebGL/canvas) */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1200 700"
        preserveAspectRatio="xMidYMax slice"
        className="pointer-events-none select-none absolute inset-0 w-full h-full opacity-[0.22]"
      >
        <path
          d="M0 520 L180 410 L360 470 L540 310 L720 420 L910 245 L1080 355 L1200 290 L1200 700 L0 700 Z"
          fill="#0f172a"
          stroke="#f59e0b"
          strokeOpacity="0.28"
          strokeWidth="2"
        />
        <path
          d="M0 585 L220 500 L430 545 L660 425 L880 510 L1200 390 L1200 700 L0 700 Z"
          fill="#090d14"
        />
      </svg>

      {/* Top quiet location header */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-[11px] uppercase tracking-[0.2em] text-[#f4f1ea]/72 font-semibold">
          <span className="w-2 h-2 bg-amber-500 inline-block" />
          <span>Caldas, Antioquia</span>
          <span aria-hidden="true">·</span>
          <span>Escala Urbana 1:1</span>
        </div>

        <div
          className={`flex items-center gap-2 text-[11px] uppercase tracking-wider font-semibold px-3 py-1 rounded-sm border ${
            gpStatus.connected
              ? 'border-emerald-400/50 text-emerald-300'
              : 'border-white/15 text-[#f4f1ea]/72'
          }`}
          style={{ backgroundColor: 'rgba(8, 12, 18, 0.78)' }}
        >
          <Gamepad2
            className={`w-3.5 h-3.5 ${gpStatus.connected ? 'text-emerald-400' : 'text-amber-400'}`}
          />
          <span>
            {gpStatus.connected
              ? `Mando conectado: ${gpStatus.label || 'Control PC'}`
              : 'Teclado · Mouse · Xbox / PS / Switch Pro'}
          </span>
        </div>
      </header>

      {/* Center / Left-aligned crest, map selector, and primary actions */}
      <section className="relative z-10 max-w-2xl my-auto py-4">
        <svg
          viewBox="0 0 470 140"
          className="w-full max-w-[440px] h-auto mb-4"
          role="img"
          aria-label="Caldas: Zona Sur 1:1"
        >
          <path
            d="M8 112 L42 40 L68 78 L96 24 L132 112 Z"
            fill="#0b1018"
            fillOpacity="0.72"
            stroke="#f59e0b"
            strokeWidth="3.5"
            strokeLinejoin="round"
          />
          <path d="M54 112 L74 70 L94 112" fill="#f59e0b" fillOpacity="0.24" />
          <path d="M22 112 L118 112" stroke="#f4f1ea" strokeWidth="2.5" strokeOpacity="0.55" />
          <text
            x="150"
            y="64"
            fill="#f8fafc"
            fontFamily="Barlow Condensed, sans-serif"
            fontWeight="800"
            fontSize="60"
            letterSpacing="2"
          >
            CALDAS
          </text>
          <rect x="150" y="76" width="308" height="34" rx="2" fill="#f59e0b" />
          <text
            x="164"
            y="100"
            fill="#080c12"
            fontFamily="Barlow Condensed, sans-serif"
            fontWeight="800"
            fontSize="21"
            letterSpacing="2.4"
          >
            ZONA SUR · CIUDAD 1:1
          </text>
        </svg>

        <p className="text-[14px] sm:text-[15px] text-[#f4f1ea]/80 leading-relaxed mb-5 max-w-lg">
          Elige el mapa y sal directo a explorar calles reales, glorietas y montañas a escala 1:1.
        </p>

        {/* Two-card map selector */}
        <div
          role="group"
          aria-label="Selector de mapa"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6 max-w-xl"
        >
          {MAP_CATALOG.map((entry) => {
            const isAburra = entry.id === 'aburra';
            const disabled = isAburra && !aburraAvailable;
            const selected = selectedMapId === entry.id && !disabled;
            const statusText = isAburra ? aburraStatusText : 'Disponible · Mapa actual';

            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`map-card-${entry.id}`}
                aria-pressed={selected}
                disabled={disabled}
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (!disabled) {
                    onSelectMap(entry.id);
                  }
                }}
                className={`text-left rounded-sm border px-4 py-3.5 transition-all ${
                  disabled
                    ? 'border-white/10 bg-[#0b1017]/60 text-[#f4f1ea]/45 cursor-not-allowed'
                    : selected
                    ? 'border-amber-400 bg-amber-500/12 text-[#f8fafc] cursor-pointer shadow-[0_0_0_1px_rgba(251,191,36,0.35)]'
                    : 'border-white/18 bg-[#0b1018]/80 text-[#f4f1ea]/85 hover:border-amber-400/60 cursor-pointer'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-xl font-extrabold uppercase tracking-wide leading-none">
                    {entry.name}
                  </span>
                  {disabled && <Lock className="w-4 h-4 text-[#f4f1ea]/40 shrink-0" />}
                </div>
                <div
                  className={`mt-1.5 text-[11px] font-bold uppercase tracking-wider ${
                    disabled
                      ? 'text-[#f4f1ea]/45'
                      : selected
                      ? 'text-amber-300'
                      : 'text-emerald-300/85'
                  }`}
                >
                  {statusText}
                </div>
                <p className="mt-1.5 text-[12px] leading-snug text-[#f4f1ea]/65">
                  {entry.description}
                </p>
              </button>
            );
          })}
        </div>

        {/* Primary actions */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-start="true"
            data-gp-default="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart();
            }}
            className="px-9 py-3.5 bg-amber-500 hover:bg-amber-400 active:translate-y-0.5 text-[#080c12] font-display text-2xl font-extrabold uppercase tracking-wider rounded-sm transition-all cursor-pointer shadow-[0_10px_30px_rgba(245,158,11,0.28)] whitespace-nowrap"
          >
            Jugar
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenMap();
            }}
            className="px-5 py-3.5 border border-white/25 hover:border-amber-400/80 text-[#f4f1ea] font-display text-lg font-bold uppercase tracking-wider rounded-sm transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
            style={{ backgroundColor: 'rgba(11, 16, 24, 0.85)' }}
          >
            <MapIcon className="w-4 h-4 text-amber-400" />
            Mapa
          </button>

          <button
            type="button"
            data-open-graphics="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenSettings();
            }}
            className="px-5 py-3.5 border border-white/25 hover:border-amber-400/80 text-[#f4f1ea] font-display text-lg font-bold uppercase tracking-wider rounded-sm transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
            style={{ backgroundColor: 'rgba(11, 16, 24, 0.85)' }}
          >
            <Sliders className="w-4 h-4 text-amber-400" />
            Opciones
          </button>

          {aburraAvailable && onOpenLabMode && (
            <button
              type="button"
              data-testid="title-open-lab-mode"
              onClick={(e) => {
                e.currentTarget.blur();
                onOpenLabMode();
              }}
              className="px-5 py-3.5 border border-cyan-400/70 hover:border-cyan-300 bg-cyan-600/25 hover:bg-cyan-500/35 text-cyan-100 font-display text-lg font-bold uppercase tracking-wider rounded-sm transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap"
            >
              <Wrench className="w-4 h-4 text-cyan-300" />
              Modo Laboratorio
            </button>
          )}
        </div>

        <div className="mt-3 text-[11px] text-[#f4f1ea]/62">
          {gpStatus.connected
            ? `D-Pad / Stick: Elegir opción · ${gpHints.confirm} / ${gpHints.start}: Confirmar`
            : 'Pulsa Enter, Espacio o Start / A para jugar'}
        </div>
      </section>

      {/* Bottom flat control hint line + required OSM / Terrarium attribution */}
      <footer className="relative z-10 flex flex-wrap items-center justify-between gap-2.5 w-full">
        <div
          className="flex flex-wrap items-center gap-2.5 text-[11px] uppercase tracking-wider text-[#f4f1ea]/85 px-3 py-1.5 rounded-sm border border-white/12 w-fit max-w-full"
          style={{ backgroundColor: 'rgba(8, 12, 18, 0.82)' }}
        >
          <span>WASD / Stick Izq Mover</span>
          <span aria-hidden="true" className="text-amber-400/70">·</span>
          <span>Mouse / Stick Der Cámara</span>
          <span aria-hidden="true" className="text-amber-400/70">·</span>
          <span>Clic Der / LB Apuntar</span>
          <span aria-hidden="true" className="text-amber-400/70">·</span>
          <span>Clic Izq / RB Disparar</span>
          <span aria-hidden="true" className="text-amber-400/70">·</span>
          <span>F / Y-△ Subir</span>
          <span aria-hidden="true" className="text-amber-400/70">·</span>
          <span>Tab / D-Pad → Arma</span>
        </div>

        <div
          data-testid="map-credits"
          className="text-[11px] text-[#f4f1ea]/72 px-3 py-1.5 rounded-sm border border-white/10"
          style={{ backgroundColor: 'rgba(8, 12, 18, 0.80)' }}
        >
          <span>{ABURRA_CREDITS[0]}</span>
          <span aria-hidden="true" className="mx-1.5 text-amber-400/60">·</span>
          <span>{ABURRA_CREDITS[1]}</span>
        </div>
      </footer>
    </main>
  );
};
