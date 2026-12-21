import React, { useEffect, useRef, useState } from 'react';
import { Compass, MapPin, Navigation, X } from 'lucide-react';
import type { CustomWaypoint, LatLng } from '../game/types';
import {
  ABURRA_CREDITS,
  ABURRA_GLOBAL_RECT,
  ABURRA_REGIONS,
  ABURRA_VALLEY_ORIGIN,
} from '../world/aburraConfig';

interface ManifestTileMap {
  cols: number;
  rows: number;
  tileSize: number;
  gridOriginXZ: { minX: number; minZ: number };
  origin: { lat: number; lng: number };
  tiles: Record<string, { region: string; buildings: number; roads: number }>;
  regions: Array<{ id: string; nombre: string; tiles: string[] }>;
}

interface ValleMapModalProps {
  open: boolean;
  playerPos: LatLng;
  activeWaypoint: CustomWaypoint | null;
  onClose: () => void;
  onSelectDestination: (dest: LatLng, label: string) => void;
  onClearDestination: () => void;
}

const METERS_PER_DEG_LAT = 110574;

export const ValleMapModal: React.FC<ValleMapModalProps> = ({
  open,
  playerPos,
  activeWaypoint,
  onClose,
  onSelectDestination,
  onClearDestination,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [manifest, setManifest] = useState<ManifestTileMap | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<string>('Haz clic en una región disponible para fijar ruta GPS');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/maps/aburra/manifest.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ManifestTileMap | null) => {
        if (!cancelled && data && data.tiles) {
          setManifest(data);
        }
      })
      .catch(() => {
        // Ignore offline/missing manifest errors gracefully
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code === 'Escape' || ev.code === 'KeyM') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = '#090f18';
    ctx.fillRect(0, 0, W, H);

    // Subtle topographic grid across global rectangle
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 10; i++) {
      const gx = (i / 10) * W;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, H);
      ctx.stroke();
    }
    for (let j = 0; j <= 16; j++) {
      const gy = (j / 16) * H;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(W, gy);
      ctx.stroke();
    }

    const latToCanvasY = (lat: number) =>
      ((ABURRA_GLOBAL_RECT.maxLat - lat) / (ABURRA_GLOBAL_RECT.maxLat - ABURRA_GLOBAL_RECT.minLat)) * H;
    const lngToCanvasX = (lng: number) =>
      ((lng - ABURRA_GLOBAL_RECT.minLng) / (ABURRA_GLOBAL_RECT.maxLng - ABURRA_GLOBAL_RECT.minLng)) * W;

    // Draw baked tiles from manifest.json
    if (manifest) {
      const origin = manifest.origin ?? ABURRA_VALLEY_ORIGIN;
      const mPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
      const tileSize = manifest.tileSize;
      const integratedSet = new Set(ABURRA_REGIONS.filter((r) => r.integrada !== null).map((r) => r.id));

      for (const [key, entry] of Object.entries(manifest.tiles)) {
        const sep = key.indexOf('_');
        const ix = Number(key.slice(0, sep));
        const iz = Number(key.slice(sep + 1));
        const x0 = manifest.gridOriginXZ.minX + ix * tileSize;
        const z0 = manifest.gridOriginXZ.minZ + iz * tileSize;
        const x1 = x0 + tileSize;
        const z1 = z0 + tileSize;

        const westLng = origin.lng + x0 / mPerDegLng;
        const eastLng = origin.lng + x1 / mPerDegLng;
        const northLat = origin.lat - z0 / METERS_PER_DEG_LAT;
        const southLat = origin.lat - z1 / METERS_PER_DEG_LAT;

        const cx0 = lngToCanvasX(westLng);
        const cx1 = lngToCanvasX(eastLng);
        const cy0 = latToCanvasY(northLat);
        const cy1 = latToCanvasY(southLat);

        const isIntegrated = integratedSet.has(entry.region);
        ctx.fillStyle =
          entry.buildings > 0
            ? isIntegrated
              ? 'rgba(245, 158, 11, 0.72)'
              : 'rgba(56, 189, 248, 0.45)'
            : isIntegrated
            ? 'rgba(34, 197, 94, 0.34)'
            : 'rgba(148, 163, 184, 0.25)';
        ctx.fillRect(cx0, cy0, Math.max(1, cx1 - cx0), Math.max(1, cy1 - cy0));
      }
    }

    // Region pins
    for (let i = 0; i < ABURRA_REGIONS.length; i++) {
      const reg = ABURRA_REGIONS[i];
      if (!reg.teletransporte) continue;
      const px = lngToCanvasX(reg.teletransporte.lng);
      const py = latToCanvasY(reg.teletransporte.lat);
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = reg.integrada ? '#f59e0b' : '#475569';
      ctx.fill();
      ctx.strokeStyle = '#090f18';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = 'bold 12px "Barlow Condensed", sans-serif';
      ctx.fillStyle = reg.integrada ? '#fef3c7' : '#94a3b8';
      ctx.fillText(reg.nombre, px + 10, py + 4);
    }

    // Player marker
    const plX = lngToCanvasX(playerPos.lng);
    const plY = latToCanvasY(playerPos.lat);
    ctx.beginPath();
    ctx.arc(plX, plY, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#22c55e';
    ctx.fill();
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Active GPS waypoint marker
    if (activeWaypoint) {
      const wpX = lngToCanvasX(activeWaypoint.lng);
      const wpY = latToCanvasY(activeWaypoint.lat);
      ctx.beginPath();
      ctx.arc(wpX, wpY, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#a855f7';
      ctx.fill();
      ctx.strokeStyle = '#faf5ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }, [open, manifest, playerPos, activeWaypoint]);

  if (!open) return null;

  const integratedRegions = ABURRA_REGIONS.filter((r) => r.integrada !== null);
  const nextRegion = ABURRA_REGIONS.find((r) => r.horneada === null);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(5, 8, 14, 0.88)' }}
      role="dialog"
      aria-label="Mapa del Valle de Aburrá 1:1"
    >
      <div className="w-full max-w-5xl max-h-[92vh] rounded-sm border border-amber-400/35 bg-[#0b111b] text-[#f4f1ea] shadow-2xl flex flex-col overflow-hidden">
        <header className="px-4 py-3 border-b border-white/12 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Compass className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="font-display text-xl font-extrabold uppercase tracking-wide leading-none">
                Valle de Aburrá 1:1
              </h2>
              <div className="text-[11px] text-[#f4f1ea]/65 mt-0.5">
                {manifest
                  ? `${Object.keys(manifest.tiles).length} tiles horneados · ${integratedRegions.length} región(es) integrada(s)`
                  : 'Cargando cobertura regional…'}
                {nextRegion ? ` · Próximamente: ${nextRegion.nombre}` : ''}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-sm border border-white/15 hover:border-amber-400/60 flex items-center justify-center text-[#f4f1ea]/80 hover:text-white cursor-pointer"
            aria-label="Cerrar mapa"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[1fr_290px] overflow-hidden">
          <div className="relative bg-[#070b12] flex items-center justify-center p-3 overflow-hidden">
            <canvas
              ref={canvasRef}
              width={480}
              height={760}
              className="max-h-[68vh] w-auto rounded-sm border border-white/12 cursor-crosshair"
              onClick={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect();
                const nx = (ev.clientX - rect.left) / rect.width;
                const ny = (ev.clientY - rect.top) / rect.height;
                const lng =
                  ABURRA_GLOBAL_RECT.minLng +
                  nx * (ABURRA_GLOBAL_RECT.maxLng - ABURRA_GLOBAL_RECT.minLng);
                const lat =
                  ABURRA_GLOBAL_RECT.maxLat -
                  ny * (ABURRA_GLOBAL_RECT.maxLat - ABURRA_GLOBAL_RECT.minLat);
                onSelectDestination({ lat, lng }, 'Punto en el Valle');
                setHoveredInfo(`Ruta GPS fijada: ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
              }}
            />
            <div className="absolute bottom-5 left-5 right-5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#f4f1ea]/75 bg-[#090f18]/88 border border-white/12 px-2.5 py-1 rounded-sm pointer-events-none">
              <span>{hoveredInfo}</span>
              <span>
                {ABURRA_CREDITS[0]} · {ABURRA_CREDITS[1]}
              </span>
            </div>
          </div>

          <aside className="border-t md:border-t-0 md:border-l border-white/12 p-3 flex flex-col gap-3 overflow-y-auto bg-[#0d1420]">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300 mb-2">
                Regiones del Valle
              </div>
              <div className="space-y-1.5">
                {ABURRA_REGIONS.map((r) => {
                  const isIntegrated = r.integrada !== null;
                  const isBaked = r.horneada !== null;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      disabled={!isIntegrated || !r.teletransporte}
                      onClick={() => {
                        if (!r.teletransporte) return;
                        onSelectDestination(r.teletransporte, r.nombre);
                        onClose();
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-sm border text-xs flex items-center justify-between gap-2 ${
                        isIntegrated
                          ? 'border-amber-400/45 bg-amber-500/10 hover:bg-amber-500/20 text-[#f8fafc] cursor-pointer'
                          : isBaked
                          ? 'border-sky-400/30 bg-sky-500/10 text-sky-100/80 cursor-default'
                          : 'border-white/10 bg-white/[0.02] text-[#f4f1ea]/45 cursor-not-allowed'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <MapPin className={`w-3.5 h-3.5 shrink-0 ${isIntegrated ? 'text-amber-400' : 'text-slate-500'}`} />
                        <span className="truncate font-semibold">{r.nombre}</span>
                      </span>
                      <span className="text-[10px] uppercase tracking-wider shrink-0">
                        {isIntegrated ? 'Disponible' : isBaked ? 'Horneada' : 'Pronto'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {activeWaypoint && (
              <div className="rounded-sm border border-purple-400/40 bg-purple-500/12 p-2.5 text-xs">
                <div className="flex items-center gap-1.5 font-bold text-purple-200">
                  <Navigation className="w-3.5 h-3.5" />
                  <span className="truncate">{activeWaypoint.label}</span>
                </div>
                <button
                  type="button"
                  onClick={onClearDestination}
                  className="mt-2 w-full py-1 rounded-sm border border-white/15 hover:bg-white/10 text-[11px] font-semibold cursor-pointer"
                >
                  Cancelar ruta GPS
                </button>
              </div>
            )}

            <div className="mt-auto pt-2 border-t border-white/10 text-[10px] leading-relaxed text-[#f4f1ea]/60">
              <div>{ABURRA_CREDITS[0]}</div>
              <div>{ABURRA_CREDITS[1]}</div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
