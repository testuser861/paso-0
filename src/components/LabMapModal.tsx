import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Database,
  ExternalLink,
  Loader2,
  Navigation,
  Ruler,
  Search,
  X,
} from 'lucide-react';
import type {
  AburraManifest,
  DecodedHeightGrid,
  TileData,
} from '../world/streaming/types';
import {
  loadBuildingHeights25d,
  type BuildingHeights25dDataset,
} from '../world/streaming/buildingHeights25d';
import { latLngToWorldXZ, worldXZToLatLng } from '../world/streaming/labDiagnosticCapture';
import {
  LAB_PLACE_CATEGORIES,
  LAB_PLACE_CATEGORY_BY_ID,
  approxDistanceMeters,
  inspectMapPoint,
  type InspectedLabMapPoint,
  type LabPlaceCategoryId,
} from '../world/streaming/labMapPlaces';
import {
  buildBuildingHeightCacheKey,
  formatHeightComparison,
  type BuildingHeightResult,
} from '../world/streaming/buildingHeights';
import type { LabHoveredAreaInfo } from '../world/streaming/labAreaLabels';
import {
  GOOGLE_HEIGHT_CACHE_TTL_MS,
  GOOGLE_HEIGHT_STORAGE_KEY,
  countLocalTtlCacheEntries,
  loadPersistedLocalSearchCatalog,
  readLocalTtlCache,
  savePersistedLocalSearchCatalog,
  searchLocalMapItems,
  writeLocalTtlCache,
  type LocalMapBoundsXZ,
  type LocalMapSearchItem,
  type LocalMapStyleId,
} from '../world/streaming/labLocalMap';
import { LabAburraCanvasMap } from './LabAburraCanvasMap';
import { LabCoverageMap } from './LabCoverageMap';

export interface LabMapTeleportItem {
  id: string;
  nombre: string;
  lat: number;
  lng: number;
  tileKey: string | null;
}

interface LabMapModalProps {
  open: boolean;
  manifest: AburraManifest | null;
  activeTileKey: string;
  cameraX: number;
  cameraZ: number;
  editedTileSet: ReadonlySet<string>;
  loadingTile: boolean;
  regionTeleports: ReadonlyArray<LabMapTeleportItem>;
  tunnelDepressedTeleports: ReadonlyArray<LabMapTeleportItem>;
  onClose: () => void;
  onJumpToTile: (tileKey: string) => void;
  onJumpToLatLng: (lat: number, lng: number, label?: string) => void;
  getOsmAreaAtWorldXZ?: (wx: number, wz: number) => LabHoveredAreaInfo | null;
  getLoadedTile?: (tileKey: string) => TileData | null;
  getLoadedHeightGrid?: (tileKey: string) => DecodedHeightGrid | null;
  heights25d?: BuildingHeights25dDataset | null;
  use25dHeights?: boolean;
}

function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const LabMapModal: React.FC<LabMapModalProps> = ({
  open,
  manifest,
  activeTileKey,
  cameraX,
  cameraZ,
  editedTileSet,
  loadingTile,
  regionTeleports,
  tunnelDepressedTeleports,
  onClose,
  onJumpToTile,
  onJumpToLatLng,
  getOsmAreaAtWorldXZ,
  getLoadedTile,
  getLoadedHeightGrid,
  heights25d: externalHeights25d = null,
  use25dHeights = true,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'explore' | 'coverage'>('explore');
  const [styleMode, setStyleMode] = useState<LocalMapStyleId>('flat');
  const [showTileGrid, setShowTileGrid] = useState(true);
  const [tileInput, setTileInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<LabPlaceCategoryId | null>(null);
  const [restrictCategoryToView, setRestrictCategoryToView] = useState(false);
  const [viewBounds, setViewBounds] = useState<LocalMapBoundsXZ | null>(null);

  const [catalogItems, setCatalogItems] = useState<LocalMapSearchItem[]>(() =>
    loadPersistedLocalSearchCatalog(getSafeLocalStorage())
  );
  const [selectedArea, setSelectedArea] = useState<LabHoveredAreaInfo | null>(null);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [selectedCategoryLabel, setSelectedCategoryLabel] = useState<string | null>(null);
  const [inspectedPoint, setInspectedPoint] = useState<InspectedLabMapPoint | null>(null);
  const [buildingHeightResult, setBuildingHeightResult] = useState<BuildingHeightResult | null>(null);
  const [fetchingHeight, setFetchingHeight] = useState(false);
  const [cachedHeightCount, setCachedHeightCount] = useState<number>(() =>
    countLocalTtlCacheEntries(getSafeLocalStorage(), GOOGLE_HEIGHT_STORAGE_KEY)
  );
  const [copiedCoords, setCopiedCoords] = useState(false);
  const [panTarget, setPanTarget] = useState<{
    wx: number;
    wz: number;
    zoom?: number;
    nonce: number;
  } | null>(null);

  const [lazyHeights25d, setLazyHeights25d] = useState<BuildingHeights25dDataset | null>(null);
  const tunnelTpIndexRef = useRef(0);
  const heightAbortRef = useRef<AbortController | null>(null);
  const catalogSaveTimerRef = useRef<number | null>(null);

  const effectiveHeights25d = externalHeights25d ?? lazyHeights25d;

  // Lazily load local 2.5D building heights if parent didn't pass them yet
  useEffect(() => {
    if (!open || externalHeights25d || lazyHeights25d) return;
    const ac = new AbortController();
    loadBuildingHeights25d(undefined, ac.signal)
      .then((ds) => {
        if (!ac.signal.aborted) setLazyHeights25d(ds);
      })
      .catch(() => {
        // Optional enhancement; map still uses OSM heights seamlessly
      });
    return () => ac.abort();
  }, [open, externalHeights25d, lazyHeights25d]);

  const cameraLatLng = useMemo(() => {
    if (!manifest) return { lat: 6.175, lng: -75.606 };
    return worldXZToLatLng(cameraX, cameraZ, manifest.origin);
  }, [manifest, cameraX, cameraZ]);

  // Reset transient abort handle on close
  useEffect(() => {
    if (!open) {
      heightAbortRef.current?.abort();
      heightAbortRef.current = null;
      return;
    }
    setCachedHeightCount(countLocalTtlCacheEntries(getSafeLocalStorage(), GOOGLE_HEIGHT_STORAGE_KEY));
  }, [open]);

  // Close with Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (catalogSaveTimerRef.current !== null) {
        window.clearTimeout(catalogSaveTimerRef.current);
      }
    };
  }, []);

  // Merge newly discovered local tile items with persisted local catalog
  const handleCatalogUpdated = useCallback((freshItems: LocalMapSearchItem[]) => {
    if (freshItems.length === 0) return;
    setCatalogItems((prev) => {
      const merged = new Map<string, LocalMapSearchItem>();
      for (let i = 0; i < prev.length; i++) {
        merged.set(prev[i].id, prev[i]);
      }
      for (let i = 0; i < freshItems.length; i++) {
        merged.set(freshItems[i].id, freshItems[i]);
      }
      const next = Array.from(merged.values());
      if (catalogSaveTimerRef.current !== null) {
        window.clearTimeout(catalogSaveTimerRef.current);
      }
      catalogSaveTimerRef.current = window.setTimeout(() => {
        catalogSaveTimerRef.current = null;
        savePersistedLocalSearchCatalog(getSafeLocalStorage(), next, 2500);
      }, 600);
      return next;
    });
  }, []);

  // Combine sector teleports into searchable list so users can jump anywhere instantly
  const allSearchItems = useMemo<LocalMapSearchItem[]>(() => {
    if (!manifest) return catalogItems;
    const extras: LocalMapSearchItem[] = [];
    for (let i = 0; i < regionTeleports.length; i++) {
      const tp = regionTeleports[i];
      const xz = latLngToWorldXZ(tp.lat, tp.lng, manifest.origin);
      extras.push({
        id: `tp_region_${tp.id}`,
        osmId: 0,
        tileKey: tp.tileKey ?? '',
        name: tp.nombre,
        kind: 'poi',
        typeLabel: 'Sector clave',
        accentColor: '#38bdf8',
        categoryId: null,
        wx: xz.x,
        wz: xz.z,
        subtitle: tp.tileKey ? `Sector clave · Tile ${tp.tileKey}` : 'Sector clave',
      });
    }
    return [...extras, ...catalogItems];
  }, [catalogItems, manifest, regionTeleports]);

  const searchResults = useMemo(() => {
    if (searchQuery.trim().length < 2) return [];
    return searchLocalMapItems(allSearchItems, {
      query: searchQuery,
      refX: cameraX,
      refZ: cameraZ,
      limit: 24,
    });
  }, [allSearchItems, searchQuery, cameraX, cameraZ]);

  const categoryResults = useMemo(() => {
    if (!activeCategoryId) return [];
    return searchLocalMapItems(catalogItems, {
      categoryId: activeCategoryId,
      refX: cameraX,
      refZ: cameraZ,
      bounds: restrictCategoryToView ? viewBounds : null,
      limit: 60,
    });
  }, [catalogItems, activeCategoryId, cameraX, cameraZ, restrictCategoryToView, viewBounds]);

  // Load any locally cached (≤30-day TTL) Google height lookup automatically without calling the network
  const loadCachedHeightForCoords = useCallback((lat: number, lng: number): BuildingHeightResult | null => {
    const cacheKey = buildBuildingHeightCacheKey(lat, lng);
    return readLocalTtlCache<BuildingHeightResult>(
      getSafeLocalStorage(),
      GOOGLE_HEIGHT_STORAGE_KEY,
      cacheKey
    );
  }, []);

  const handleSelectWorldPoint = useCallback(
    (wx: number, wz: number, area: LabHoveredAreaInfo | null, labelOverride?: string) => {
      if (!manifest) return;
      const ll = worldXZToLatLng(wx, wz, manifest.origin);
      const inspected = inspectMapPoint(ll.lat, ll.lng, manifest, activeTileKey, editedTileSet);
      setInspectedPoint(inspected);
      setSelectedArea(area);
      setSelectedLabel(labelOverride ?? area?.title ?? null);
      setSelectedCategoryLabel(area ? area.subtitle : null);

      const cached = loadCachedHeightForCoords(ll.lat, ll.lng);
      setBuildingHeightResult(cached ? { ...cached, cached: true } : null);
    },
    [manifest, activeTileKey, editedTileSet, loadCachedHeightForCoords]
  );

  const handleDoubleClickWorldPoint = useCallback(
    (wx: number, wz: number, area: LabHoveredAreaInfo | null) => {
      if (!manifest) return;
      const ll = worldXZToLatLng(wx, wz, manifest.origin);
      onJumpToLatLng(ll.lat, ll.lng, area?.title);
      onClose();
    },
    [manifest, onJumpToLatLng, onClose]
  );

  // Explicit user-triggered optional Google Solar/Elevation lookup (never auto-called on hover/open!)
  const handleQueryBuildingHeight = useCallback(async (lat: number, lng: number) => {
    const cacheKey = buildBuildingHeightCacheKey(lat, lng);
    const storage = getSafeLocalStorage();
    const localHit = readLocalTtlCache<BuildingHeightResult>(
      storage,
      GOOGLE_HEIGHT_STORAGE_KEY,
      cacheKey
    );
    if (localHit) {
      setBuildingHeightResult({ ...localHit, cached: true });
      return;
    }

    heightAbortRef.current?.abort();
    const ac = new AbortController();
    heightAbortRef.current = ac;
    setFetchingHeight(true);
    try {
      const resp = await fetch(
        `/api/gmp/building-height?lat=${encodeURIComponent(lat.toFixed(6))}&lng=${encodeURIComponent(lng.toFixed(6))}`,
        { signal: ac.signal }
      );
      const data = (await resp.json()) as BuildingHeightResult;
      if (ac.signal.aborted) return;
      setBuildingHeightResult(data);
      // Persist valid lookups locally for up to 30 days so repeat inspections avoid API calls
      if (data.status === 'ok' || data.status === 'no_coverage') {
        writeLocalTtlCache(storage, GOOGLE_HEIGHT_STORAGE_KEY, cacheKey, data, {
          ttlMs: GOOGLE_HEIGHT_CACHE_TTL_MS,
          maxEntries: 250,
        });
        setCachedHeightCount(countLocalTtlCacheEntries(storage, GOOGLE_HEIGHT_STORAGE_KEY));
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      setBuildingHeightResult({
        status: 'error',
        lat,
        lng,
        message:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar la altura en este momento.',
        groundElevationM: null,
        groundResolutionM: null,
        imageryQuality: null,
        imageryDate: null,
        buildingCenter: null,
        boundingBox: null,
        roofAreaM2: null,
        groundAreaM2: null,
        roofSegmentCount: 0,
        maxRoofElevationM: null,
        minRoofElevationM: null,
        avgRoofElevationM: null,
        heightAboveGroundM: null,
        eaveHeightAboveGroundM: null,
        avgHeightAboveGroundM: null,
        estimatedFloors: null,
        primaryPitchDegrees: null,
        confidence: null,
        segments: [],
        cached: false,
      });
    } finally {
      if (!ac.signal.aborted) setFetchingHeight(false);
    }
  }, []);

  const handleCopyCoords = useCallback(async (lat: number, lng: number) => {
    try {
      await navigator.clipboard.writeText(`${lat.toFixed(6)}, ${lng.toFixed(6)}`);
      setCopiedCoords(true);
      window.setTimeout(() => setCopiedCoords(false), 1800);
    } catch {
      setCopiedCoords(false);
    }
  }, []);

  const handleSelectSearchItem = useCallback(
    (item: LocalMapSearchItem) => {
      setSearchQuery(item.name);
      setSearchOpen(false);
      setPanTarget((prev) => ({
        wx: item.wx,
        wz: item.wz,
        zoom: item.kind === 'water' ? 0.65 : 1.45,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      const liveArea = getOsmAreaAtWorldXZ?.(item.wx, item.wz) ?? null;
      handleSelectWorldPoint(item.wx, item.wz, liveArea, item.name);
      if (!liveArea) {
        setSelectedCategoryLabel(item.subtitle);
      }
    },
    [getOsmAreaAtWorldXZ, handleSelectWorldPoint]
  );

  const handleCategoryClick = (catId: LabPlaceCategoryId) => {
    if (activeCategoryId === catId) {
      setActiveCategoryId(null);
      return;
    }
    setActiveCategoryId(catId);
  };

  const handleJumpAndCloseTile = (tileKey: string) => {
    onJumpToTile(tileKey);
    onClose();
  };

  const handleJumpAndCloseLatLng = (lat: number, lng: number, label?: string) => {
    onJumpToLatLng(lat, lng, label);
    onClose();
  };

  const handleCycleTunnelTeleport = () => {
    if (tunnelDepressedTeleports.length === 0) return;
    const idx = tunnelTpIndexRef.current % tunnelDepressedTeleports.length;
    const chosen = tunnelDepressedTeleports[idx];
    tunnelTpIndexRef.current = (idx + 1) % tunnelDepressedTeleports.length;
    handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
  };

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  if (!open) return null;

  const activeCategory = activeCategoryId ? LAB_PLACE_CATEGORY_BY_ID[activeCategoryId] : null;
  const fallbackOsmArea =
    !selectedArea && inspectedPoint
      ? getOsmAreaAtWorldXZ?.(inspectedPoint.worldX, inspectedPoint.worldZ) ?? null
      : null;
  const displayArea = selectedArea ?? fallbackOsmArea;

  return (
    <div
      data-testid="lab-map-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Mapa navegable Valle de Aburrá 1:1"
      className="fixed inset-0 z-[90] flex bg-[#060b14] text-slate-100 pointer-events-auto select-none font-sans overflow-hidden"
      onPointerDown={stopProp}
      onWheel={stopProp}
      onKeyDown={stopProp}
    >
      {/* Collapsible Left Sidebar */}
      <aside
        className={`relative z-20 flex flex-col bg-[#0a111d]/95 backdrop-blur-xl border-r border-white/10 shadow-2xl transition-all duration-200 shrink-0 ${
          sidebarOpen ? 'w-[330px] max-w-[88vw]' : 'w-0 overflow-hidden border-r-0'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/10">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-white truncate">Valle de Aburrá 1:1</h2>
            <p className="text-[11px] text-slate-400 tabular-nums truncate">
              Zona actual: <span className="text-sky-300 font-semibold">{activeTileKey}</span>
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
              title="Ocultar panel lateral"
              aria-label="Ocultar panel lateral"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-rose-500/25 hover:text-rose-200 cursor-pointer"
              title="Cerrar mapa (Esc)"
              aria-label="Cerrar mapa"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sidebar Tabs */}
        <div className="px-4 pt-3 pb-2 border-b border-white/10">
          <div
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/40 border border-white/10"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'explore'}
              data-testid="lab-map-tab-zona"
              onClick={() => setSidebarTab('explore')}
              className={`py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                sidebarTab === 'explore'
                  ? 'bg-sky-500/30 text-sky-100 border border-sky-400/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Explorar
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'coverage'}
              data-testid="lab-map-tab-testeo"
              onClick={() => setSidebarTab('coverage')}
              className={`py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                sidebarTab === 'coverage'
                  ? 'bg-emerald-500/30 text-emerald-100 border border-emerald-400/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Testeo
            </button>
          </div>
        </div>

        {/* Sidebar Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {sidebarTab === 'coverage' ? (
            <LabCoverageMap
              manifest={manifest}
              activeTileKey={activeTileKey}
              onJumpToTile={handleJumpAndCloseTile}
            />
          ) : (
            <>
              {/* Local Search */}
              <div className="space-y-1.5 relative">
                <label
                  htmlFor="lab-map-place-search"
                  className="text-[11px] font-semibold text-slate-300 block"
                >
                  Buscar en datos locales
                </label>
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                  <input
                    id="lab-map-place-search"
                    type="text"
                    value={searchQuery}
                    onFocus={() => {
                      if (searchQuery.trim().length >= 2) setSearchOpen(true);
                    }}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSearchOpen(true);
                    }}
                    placeholder="Parque, iglesia, estadio, tile…"
                    className="w-full pl-8 pr-8 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white placeholder:text-slate-400 focus:border-sky-400 outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchOpen(false);
                      }}
                      className="p-1 text-slate-400 hover:text-white absolute right-1.5 cursor-pointer"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {searchOpen && searchQuery.trim().length >= 2 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl bg-[#0f172a] border border-white/15 shadow-2xl overflow-hidden max-h-60 overflow-y-auto">
                    {searchResults.length === 0 ? (
                      <div className="px-3 py-2.5 text-[11px] text-slate-400">
                        Sin coincidencias en los tiles explorados. Mueve el mapa para cargar más zonas.
                      </div>
                    ) : (
                      searchResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectSearchItem(item)}
                          className="w-full text-left px-3 py-2 hover:bg-sky-500/20 border-b border-white/5 last:border-b-0 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white truncate">
                              {item.name}
                            </span>
                            {item.distanceM !== undefined && (
                              <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                                {formatDistanceCompact(item.distanceM)}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {item.subtitle}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Local Cache Info */}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-[10px] text-slate-300 tabular-nums">
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <Database className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span className="truncate">{catalogItems.length} lugares locales indexados</span>
                </span>
                {cachedHeightCount > 0 && (
                  <span className="text-cyan-300 shrink-0">{cachedHeightCount} alturas</span>
                )}
              </div>

              {/* Place Categories (100% local) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Categorías locales
                  </span>
                  {activeCategoryId && (
                    <button
                      type="button"
                      onClick={() => setRestrictCategoryToView((v) => !v)}
                      className="text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
                    >
                      {restrictCategoryToView ? 'Ver todos los cargados' : 'Solo esta vista'}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {LAB_PLACE_CATEGORIES.map((cat) => {
                    const active = activeCategoryId === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleCategoryClick(cat.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-left text-[11px] font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-white/15 border-sky-400/70 text-white'
                            : 'bg-black/30 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="truncate">{cat.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Inspected / Selected Local Building or Point Card */}
              {inspectedPoint && (
                <div
                  data-testid="lab-map-selected-card"
                  className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/35 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white leading-snug break-words">
                        {selectedLabel ?? displayArea?.title ?? `Punto en tile ${inspectedPoint.tileKey}`}
                      </div>
                      {(selectedCategoryLabel ?? displayArea?.subtitle) && (
                        <div className="text-[11px] text-sky-200/90 mt-0.5 tabular-nums">
                          {selectedCategoryLabel ?? displayArea?.subtitle}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedArea(null);
                        setSelectedLabel(null);
                        setSelectedCategoryLabel(null);
                        setInspectedPoint(null);
                        setBuildingHeightResult(null);
                      }}
                      className="p-1 text-slate-400 hover:text-white cursor-pointer"
                      aria-label="Limpiar punto seleccionado"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="text-[11px] text-slate-300 tabular-nums space-y-0.5">
                    <div>
                      Tile: <span className="text-white font-semibold">{inspectedPoint.tileKey}</span>
                      {inspectedPoint.isActive && <span className="text-sky-300"> · Actual</span>}
                      {inspectedPoint.isEdited && <span className="text-amber-300"> · Editada</span>}
                      {!inspectedPoint.existsInManifest && (
                        <span className="text-rose-300"> · Fuera del mapa</span>
                      )}
                    </div>
                    <div>
                      GPS: {inspectedPoint.lat.toFixed(6)}, {inspectedPoint.lng.toFixed(6)}
                    </div>
                    <div>
                      Mundo: x={Math.round(inspectedPoint.worldX)} z={Math.round(inspectedPoint.worldZ)}
                    </div>
                  </div>

                  {/* Local building data (2.5D / OSM) */}
                  {displayArea?.kind === 'building' && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/10 text-[11px] space-y-0.5 tabular-nums">
                      <div className="text-slate-300">
                        Altura local{' '}
                        {displayArea.heightSource === '2.5d' ? '(2.5D)' : '(OSM)'}:{' '}
                        <span className="text-white font-semibold">
                          {displayArea.heightM !== undefined
                            ? `${displayArea.heightSource === '2.5d' ? displayArea.heightM.toFixed(1) : Math.round(displayArea.heightM)} m`
                            : 'Sin dato'}
                          {displayArea.floors ? ` · ${displayArea.floors}p` : ''}
                        </span>
                      </div>
                      {displayArea.heightSource === '2.5d' && displayArea.osmHeightM !== undefined && (
                        <div className="text-[10px] text-slate-400">
                          OSM original: {displayArea.osmHeightM.toFixed(1)} m
                          {displayArea.osmFloors ? ` · ${displayArea.osmFloors}p` : ''}
                        </div>
                      )}
                      {(() => {
                        const deltaLine = formatHeightComparison(
                          buildingHeightResult?.heightAboveGroundM ?? null,
                          displayArea.heightM,
                          displayArea.floors
                        );
                        return deltaLine ? (
                          <div className="text-cyan-200 font-semibold">{deltaLine}</div>
                        ) : null;
                      })()}
                    </div>
                  )}

                  {/* Nearby POIs from local tile */}
                  {displayArea && displayArea.nearbyPois.length > 0 && (
                    <div className="pt-1 border-t border-white/10 space-y-0.5">
                      <div className="text-[10px] font-semibold text-slate-400">
                        Lugares cercanos en este tile
                      </div>
                      {displayArea.nearbyPois.slice(0, 4).map((poi, idx) => (
                        <div key={`${poi.name}-${idx}`} className="text-[10px] text-slate-200 truncate">
                          {poi.name} <span className="text-slate-400">· {poi.typeLabel}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Optional Google Solar / Elevation Result (only fetched when user clicks button) */}
                  {buildingHeightResult && (
                    <div
                      data-testid="lab-map-building-height-card"
                      className={`px-2.5 py-2 rounded-lg border text-[11px] space-y-1 ${
                        buildingHeightResult.status === 'ok'
                          ? 'bg-cyan-950/55 border-cyan-400/45 text-cyan-50'
                          : 'bg-amber-950/45 border-amber-400/40 text-amber-100'
                      }`}
                    >
                      {buildingHeightResult.status === 'ok' ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-cyan-200">
                              {buildingHeightResult.heightAboveGroundM !== null
                                ? `Altura Solar: ${buildingHeightResult.heightAboveGroundM.toFixed(1)} m`
                                : `Cota techo: ${buildingHeightResult.maxRoofElevationM?.toFixed(1) ?? '—'} m`}
                            </span>
                            {buildingHeightResult.estimatedFloors !== null && (
                              <span className="text-[10px] font-semibold text-cyan-100 tabular-nums">
                                ~{buildingHeightResult.estimatedFloors} pisos
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-200 tabular-nums space-y-0.5">
                            <div>
                              Techo: {buildingHeightResult.minRoofElevationM?.toFixed(1) ?? '—'}–
                              {buildingHeightResult.maxRoofElevationM?.toFixed(1) ?? '—'} m s.n.m.
                              {buildingHeightResult.groundElevationM !== null
                                ? ` · Suelo: ${buildingHeightResult.groundElevationM.toFixed(1)} m`
                                : ''}
                            </div>
                            <div className="text-slate-300">
                              Solar API ({buildingHeightResult.imageryQuality ?? 'BASE'}
                              {buildingHeightResult.imageryDate ? ` · ${buildingHeightResult.imageryDate}` : ''})
                              {buildingHeightResult.cached ? ' · caché local' : ''}
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="font-semibold">
                            {buildingHeightResult.groundElevationM !== null
                              ? `Terreno base: ${buildingHeightResult.groundElevationM.toFixed(1)} m s.n.m.`
                              : 'Altura Solar no disponible'}
                          </div>
                          {buildingHeightResult.message && (
                            <p className="text-[10px] text-amber-100/90 leading-snug">
                              {buildingHeightResult.message}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {inspectedPoint.existsInManifest && (
                      <button
                        type="button"
                        disabled={loadingTile}
                        onClick={() =>
                          handleJumpAndCloseLatLng(
                            inspectedPoint.lat,
                            inspectedPoint.lng,
                            selectedLabel ?? inspectedPoint.tileKey
                          )
                        }
                        className="flex-1 min-w-[120px] flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        <span>{loadingTile ? 'Cargando…' : 'Ir aquí en 3D'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyCoords(inspectedPoint.lat, inspectedPoint.lng)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-slate-100 cursor-pointer"
                    >
                      {copiedCoords ? (
                        <Check className="w-3.5 h-3.5 text-emerald-300" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedCoords ? 'Copiado' : 'GPS'}</span>
                    </button>
                    <a
                      href={`https://www.google.com/maps/@${inspectedPoint.lat.toFixed(6)},${inspectedPoint.lng.toFixed(6)},20z`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/40 text-[11px] font-semibold text-emerald-100"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Maps</span>
                    </a>
                    <button
                      type="button"
                      data-testid="lab-map-query-height-btn"
                      disabled={fetchingHeight}
                      onClick={() =>
                        void handleQueryBuildingHeight(inspectedPoint.lat, inspectedPoint.lng)
                      }
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-cyan-500/20 border border-white/10 hover:border-cyan-400/40 text-[11px] font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                      title="Solo consulta la API si haces clic; el resultado se guarda localmente"
                    >
                      {fetchingHeight ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-300" />
                      ) : (
                        <Ruler className="w-3.5 h-3.5 text-cyan-300" />
                      )}
                      <span>
                        {fetchingHeight
                          ? 'Consultando altura…'
                          : 'Consultar altura Solar (opcional)'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* Results List for Active Local Category */}
              {activeCategory && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-300">{activeCategory.label}</span>
                    <span className="text-slate-400 tabular-nums">{categoryResults.length}</span>
                  </div>
                  {categoryResults.length === 0 && (
                    <p className="text-[11px] text-slate-400 py-2">
                      No hay coincidencias en los tiles cargados. Acerca o desplaza el mapa para indexar más zonas.
                    </p>
                  )}
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
                    {categoryResults.map((item) => {
                      const dist = manifest
                        ? approxDistanceMeters(
                            cameraLatLng.lat,
                            cameraLatLng.lng,
                            worldXZToLatLng(item.wx, item.wz, manifest.origin).lat,
                            worldXZToLatLng(item.wx, item.wz, manifest.origin).lng
                          )
                        : item.distanceM ?? 0;
                      const isSelected = selectedLabel === item.name;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectSearchItem(item)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-sky-500/20 border-sky-400/60 text-white'
                              : 'bg-black/25 border-white/5 hover:bg-white/10 text-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold truncate">{item.name}</span>
                            <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                              {formatDistanceCompact(dist)}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 truncate mt-0.5">
                            {item.subtitle}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Direct Tile Jump & Key Sectors */}
              <div className="pt-3 border-t border-white/10 space-y-3">
                <form
                  className="space-y-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleJumpAndCloseTile(tileInput);
                  }}
                >
                  <label
                    htmlFor="lab-tile-direct-input"
                    className="text-[11px] font-semibold text-slate-300 block"
                  >
                    Ir por número de tile
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="lab-tile-direct-input"
                      type="text"
                      value={tileInput}
                      onChange={(e) => setTileInput(e.target.value)}
                      placeholder="Ej. 22_40"
                      className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white placeholder:text-slate-400 tabular-nums focus:border-sky-400 outline-none"
                    />
                    <button
                      type="submit"
                      disabled={loadingTile}
                      className="px-3.5 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {loadingTile ? '…' : 'Ir'}
                    </button>
                  </div>
                </form>

                <div className="space-y-1.5">
                  <label
                    htmlFor="lab-region-tp-select"
                    className="text-[11px] font-semibold text-slate-300 block"
                  >
                    Áreas clave del mapa
                  </label>
                  <select
                    id="lab-region-tp-select"
                    data-testid="lab-region-tp-select"
                    value=""
                    disabled={loadingTile || regionTeleports.length === 0}
                    onChange={(e) => {
                      const chosen = regionTeleports.find((tp) => tp.id === e.target.value);
                      if (chosen) handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:border-sky-400 outline-none cursor-pointer disabled:opacity-50"
                  >
                    <option value="" disabled>
                      Elegir sector para hacer TP…
                    </option>
                    {regionTeleports.map((tp) => (
                      <option key={tp.id} value={tp.id}>
                        {tp.nombre}
                        {tp.tileKey ? ` (${tp.tileKey})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="lab-tunnel-tp-select"
                    className="text-[11px] font-semibold text-slate-300 block"
                  >
                    Túneles y deprimidos
                  </label>
                  <button
                    type="button"
                    data-testid="lab-tp-tunnels-btn"
                    disabled={loadingTile || tunnelDepressedTeleports.length === 0}
                    onClick={handleCycleTunnelTeleport}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-indigo-500/25 hover:bg-indigo-500/40 border border-indigo-400/45 text-xs font-semibold text-indigo-100 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Compass className="w-3.5 h-3.5 shrink-0" />
                    <span>Ir a túnel / deprimido</span>
                  </button>
                  <select
                    id="lab-tunnel-tp-select"
                    data-testid="lab-tunnel-tp-select"
                    value=""
                    disabled={loadingTile || tunnelDepressedTeleports.length === 0}
                    onChange={(e) => {
                      const idx = tunnelDepressedTeleports.findIndex(
                        (tp) => tp.id === e.target.value
                      );
                      if (idx >= 0) {
                        const chosen = tunnelDepressedTeleports[idx];
                        tunnelTpIndexRef.current = (idx + 1) % tunnelDepressedTeleports.length;
                        handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:border-indigo-400 outline-none cursor-pointer disabled:opacity-50"
                  >
                    <option value="" disabled>
                      Elegir túnel o deprimido…
                    </option>
                    {tunnelDepressedTeleports.map((tp) => (
                      <option key={tp.id} value={tp.id}>
                        {tp.nombre}
                        {tp.tileKey ? ` (${tp.tileKey})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main Local Valle de Aburrá 1:1 Map Area */}
      <main className="relative flex-1 min-w-0 h-full min-h-[300px] bg-[#0a1220]">
        {/* Re-open sidebar & close buttons when collapsed */}
        {!sidebarOpen && (
          <div className="pointer-events-auto absolute top-4 left-4 z-20 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0a111d]/90 hover:bg-[#17253d] border border-white/15 text-xs font-semibold text-white shadow-xl cursor-pointer"
              aria-label="Mostrar panel lateral"
            >
              <ChevronRight className="w-4 h-4" />
              <span>Explorar</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-[#0a111d]/90 hover:bg-rose-600/80 border border-white/15 text-slate-100 shadow-xl cursor-pointer"
              aria-label="Cerrar mapa"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <LabAburraCanvasMap
          manifest={manifest}
          activeTileKey={activeTileKey}
          cameraX={cameraX}
          cameraZ={cameraZ}
          editedTileSet={editedTileSet}
          styleMode={styleMode}
          showTileGrid={showTileGrid}
          activeCategoryId={activeCategoryId}
          selectedPointXZ={
            inspectedPoint
              ? {
                  wx: inspectedPoint.worldX,
                  wz: inspectedPoint.worldZ,
                  label: selectedLabel ?? undefined,
                }
              : null
          }
          selectedAreaOutlineXZ={displayArea?.outlineXZ ?? null}
          selectedAreaColor={displayArea?.accentColor ?? null}
          heights25d={effectiveHeights25d}
          use25dHeights={use25dHeights}
          panTarget={panTarget}
          getLoadedTile={getLoadedTile}
          getLoadedHeightGrid={getLoadedHeightGrid}
          onStyleModeChange={setStyleMode}
          onToggleTileGrid={() => setShowTileGrid((v) => !v)}
          onSelectWorldPoint={(wx, wz, area) => handleSelectWorldPoint(wx, wz, area)}
          onDoubleClickWorldPoint={handleDoubleClickWorldPoint}
          onCatalogUpdated={handleCatalogUpdated}
          onBoundsChange={setViewBounds}
        />
      </main>
    </div>
  );
};
