import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, Crosshair, Landmark, Search } from 'lucide-react';
import {
  LANDMARK_GROUPS,
  filterLandmarks,
  type IndexedLandmarkItem,
  type LandmarkGroupId,
  type LandmarksIndex,
} from '../world/streaming/labLandmarksIndex';
import { isRemodeledLandmarkOsmId } from '../world/streaming/geometry/landmarks/registry';
import { approxDistanceMeters } from '../world/streaming/labMapPlaces';
import { worldXZToLatLng } from '../world/streaming/labDiagnosticCapture';
import type { AburraManifest } from '../world/streaming/types';

interface LabLandmarksDropdownProps {
  index: LandmarksIndex;
  manifest: AburraManifest | null;
  cameraLat: number;
  cameraLng: number;
  loadingTile: boolean;
  catalogLoaded: boolean;
  onJumpToLandmark: (item: IndexedLandmarkItem) => void;
  onFocusOnMap: (item: IndexedLandmarkItem) => void;
}

function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

export const LabLandmarksDropdown: React.FC<LabLandmarksDropdownProps> = ({
  index,
  manifest,
  cameraLat,
  cameraLng,
  loadingTile,
  catalogLoaded,
  onJumpToLandmark,
  onFocusOnMap,
}) => {
  const [open, setOpen] = useState(false);
  const [groupId, setGroupId] = useState<LandmarkGroupId | 'all'>('all');
  const [query, setQuery] = useState('');

  const visibleItems = useMemo(
    () => filterLandmarks(index, groupId, query, 200),
    [index, groupId, query]
  );

  const remodeledCount = useMemo(
    () => index.items.reduce((acc, item) => acc + (isRemodeledLandmarkOsmId(item.osmId) ? 1 : 0), 0),
    [index.items]
  );

  const totalMatchingGroup = groupId === 'all' ? index.total : index.counts[groupId];

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        data-testid="lab-landmarks-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
          open
            ? 'bg-amber-500/20 border-amber-400/55 text-amber-100'
            : 'bg-black/45 hover:bg-white/10 border-white/15 text-slate-100'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Landmark className="w-3.5 h-3.5 shrink-0 text-amber-300" />
          <span className="truncate">Lugares importantes e iglesias</span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {remodeledCount > 0 && (
            <span
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] text-emerald-200 tabular-nums"
              title={`${remodeledCount} remodelado(s)`}
            >
              <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
              {remodeledCount}
            </span>
          )}
          <span className="px-1.5 py-0.5 rounded-md bg-white/10 text-[10px] text-amber-200 tabular-nums">
            {index.total}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-300 transition-transform ${
              open ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {open && (
        <div
          data-testid="lab-landmarks-panel"
          className="p-2.5 rounded-xl bg-black/50 border border-white/15 space-y-2"
        >
          <select
            data-testid="lab-landmarks-category-select"
            aria-label="Filtrar categoría de lugares importantes"
            value={groupId}
            onChange={(e) => setGroupId(e.target.value as LandmarkGroupId | 'all')}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d1526] border border-white/15 text-xs text-white focus:border-amber-400 outline-none cursor-pointer"
          >
            <option value="all">Todas las categorías ({index.total})</option>
            {LANDMARK_GROUPS.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label} ({index.counts[g.id]})
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="lab-landmarks-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar iglesia, mall, estadio o tile…"
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#0d1526] border border-white/15 text-[11px] text-white placeholder:text-slate-400 focus:border-amber-400 outline-none"
            />
          </div>

          {!catalogLoaded && index.total === 0 ? (
            <div className="text-[11px] text-slate-400 py-3 text-center">
              Cargando índice local…
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="text-[11px] text-slate-400 py-3 text-center">
              Sin lugares que coincidan con «{query}».
            </div>
          ) : (
            <>
              <div
                data-testid="lab-landmarks-list"
                className="space-y-1 max-h-64 overflow-y-auto pr-0.5"
              >
                {visibleItems.map((item) => {
                  const isRemodeled = isRemodeledLandmarkOsmId(item.osmId);
                  const dist = manifest
                    ? approxDistanceMeters(
                        cameraLat,
                        cameraLng,
                        worldXZToLatLng(item.wx, item.wz, manifest.origin).lat,
                        worldXZToLatLng(item.wx, item.wz, manifest.origin).lng
                      )
                    : 0;
                  return (
                    <div
                      key={item.id}
                      data-remodeled={isRemodeled ? 'true' : undefined}
                      className={`flex items-stretch gap-1 rounded-lg border transition-colors ${
                        isRemodeled
                          ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/45'
                          : 'bg-white/[0.04] hover:bg-white/10 border-white/5'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={loadingTile}
                        onClick={() => onJumpToLandmark(item)}
                        className="flex-1 min-w-0 text-left px-2 py-1.5 cursor-pointer disabled:opacity-50"
                        title={
                          isRemodeled
                            ? `Ir en 3D a ${item.name} (remodelado)`
                            : `Ir en 3D a ${item.name}`
                        }
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: isRemodeled ? '#34d399' : item.accentColor }}
                            />
                            <span
                              className={`text-[11px] font-semibold truncate ${
                                isRemodeled ? 'text-emerald-200' : 'text-white'
                              }`}
                            >
                              {item.name}
                            </span>
                            {isRemodeled && (
                              <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-emerald-500/25 border border-emerald-400/40 text-[9px] font-semibold text-emerald-200 shrink-0">
                                <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                                Hecho
                              </span>
                            )}
                          </span>
                          {manifest && (
                            <span
                              className={`text-[10px] tabular-nums shrink-0 ${
                                isRemodeled ? 'text-emerald-300/80' : 'text-slate-400'
                              }`}
                            >
                              {formatDistanceCompact(dist)}
                            </span>
                          )}
                        </div>
                        <div
                          className={`text-[10px] truncate pl-3.5 mt-0.5 tabular-nums ${
                            isRemodeled ? 'text-emerald-200/75' : 'text-slate-400'
                          }`}
                        >
                          {item.subtitle}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onFocusOnMap(item)}
                        className={`px-2 flex items-center justify-center border-l cursor-pointer ${
                          isRemodeled
                            ? 'text-emerald-300/80 hover:text-emerald-100 border-emerald-400/25'
                            : 'text-slate-400 hover:text-amber-300 border-white/5'
                        }`}
                        title="Enfocar en el mapa 2D"
                        aria-label={`Enfocar ${item.name} en el mapa`}
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
              {!query.trim() && totalMatchingGroup > visibleItems.length && (
                <div className="text-[10px] text-slate-400 text-center tabular-nums pt-0.5">
                  Mostrando los {visibleItems.length} principales de {totalMatchingGroup}. Usa el buscador para filtrar.
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
