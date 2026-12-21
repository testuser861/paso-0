import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { getMapDisplayName, type MapId } from '../world/aburraConfig';

interface LoadingScreenProps {
  mapId: MapId;
  progress: number;
  label: string;
  error?: string | null;
  onReturnTitle?: () => void;
}

export const LoadingScreen: React.FC<LoadingScreenProps> = ({
  mapId,
  progress,
  label,
  error,
  onReturnTitle,
}) => {
  const mapName = getMapDisplayName(mapId);
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));

  return (
    <div
      data-testid="loading-screen"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-[#f4f1ea]"
      style={{
        background:
          'radial-gradient(ellipse 80% 70% at 50% 42%, rgba(24, 34, 48, 0.96) 0%, rgba(11, 15, 20, 0.99) 62%, #080c12 100%)',
      }}
    >
      <div className="w-full max-w-md rounded-sm border border-white/12 bg-[#0c1118]/92 p-7 shadow-2xl">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.22em] text-amber-400">
          <span className="w-2 h-2 bg-amber-500 inline-block" />
          <span>Caldas: Zona Sur</span>
        </div>

        <h1 className="mt-2 font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide text-[#f8fafc] leading-none">
          {error ? 'Error al cargar el mapa' : `Cargando ${mapName}…`}
        </h1>

        {error ? (
          <div className="mt-4">
            <div className="flex items-start gap-2.5 rounded-sm border border-rose-400/35 bg-rose-950/30 p-3 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
            {onReturnTitle && (
              <button
                type="button"
                onClick={onReturnTitle}
                className="mt-4 w-full py-2.5 px-4 rounded-sm bg-amber-500 hover:bg-amber-400 text-[#080c12] font-display text-lg font-extrabold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Volver al título</span>
              </button>
            )}
          </div>
        ) : (
          <div className="mt-5">
            <div
              role="progressbar"
              aria-label={`Progreso de carga de ${mapName}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="h-2 w-full rounded-sm bg-white/10 overflow-hidden"
            >
              <div
                className="h-full bg-amber-500 transition-[width] duration-150 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-3 text-xs">
              <span className="text-[#f4f1ea]/75 truncate">{label || 'Inicializando escena…'}</span>
              <span className="font-mono-num font-bold text-amber-300 shrink-0">{pct}%</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
