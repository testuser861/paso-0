import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Grid,
  Layers,
  Loader2,
  Maximize2,
  Minus,
  Plus,
} from 'lucide-react';
import { applyCentroTerrainSmoothingToGrid } from '../world/streaming/centroTerrain';
import {
  decodeHeightBytes,
  decodeTileBytes,
} from '../world/streaming/aburraReaders';
import {
  applyBuildingHeights25dToTile,
  type BuildingHeights25dDataset,
} from '../world/streaming/buildingHeights25d';
import type { LabAreaIndex, LabHoveredAreaInfo } from '../world/streaming/labAreaLabels';
import {
  buildTileLocalIndex,
  clampLocalMapZoom,
  clampTooltipPosition,
  computeManifestFitView,
  findHoveredInTileIndexes,
  getLocalBuildingFillColor,
  getLocalCategoryColor,
  getVisibleTileKeys,
  screenToWorld,
  worldToScreen,
  zoomAroundScreenPoint,
  type LocalMapSearchItem,
  type LocalMapStyleId,
  type LocalMapViewport,
} from '../world/streaming/labLocalMap';
import type { LabPlaceCategoryId } from '../world/streaming/labMapPlaces';
import { createPackAwareFetchBytes } from '../world/streaming/mapPacks';
import {
  estimateManifestIdwElevationY,
  generateProceduralTileData,
  synthesizeTileHeightGrid,
} from '../world/streaming/proceduralTileGenerator';
import { defaultFetchBytes } from '../world/streaming/tileWorker';
import type {
  AburraManifest,
  DecodedHeightGrid,
  TileData,
} from '../world/streaming/types';

export interface LabAburraCanvasMapProps {
  manifest: AburraManifest | null;
  activeTileKey: string;
  cameraX: number;
  cameraZ: number;
  editedTileSet: ReadonlySet<string>;
  styleMode: LocalMapStyleId;
  showTileGrid: boolean;
  activeCategoryId: LabPlaceCategoryId | null;
  selectedPointXZ: { wx: number; wz: number; label?: string } | null;
  selectedAreaOutlineXZ?: Float32Array | null;
  selectedAreaColor?: string | null;
  heights25d: BuildingHeights25dDataset | null;
  use25dHeights: boolean;
  panTarget: { wx: number; wz: number; zoom?: number; nonce: number } | null;
  getLoadedTile?: (tileKey: string) => TileData | null;
  getLoadedHeightGrid?: (tileKey: string) => DecodedHeightGrid | null;
  onStyleModeChange: (mode: LocalMapStyleId) => void;
  onToggleTileGrid: () => void;
  onHoverArea?: (area: LabHoveredAreaInfo | null) => void;
  onSelectWorldPoint: (wx: number, wz: number, area: LabHoveredAreaInfo | null) => void;
  onDoubleClickWorldPoint: (wx: number, wz: number, area: LabHoveredAreaInfo | null) => void;
  onCatalogUpdated: (items: LocalMapSearchItem[]) => void;
  onBoundsChange?: (bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) => void;
}

const TILE_BASE_URL = '/maps/aburra';
const MAX_CACHED_TILES = 120;
const MAX_CONCURRENT_TILE_FETCHES = 4;

interface CachedTileEntry {
  tile: TileData;
  effectiveTile: TileData;
  areaIndex: LabAreaIndex;
  searchItems: LocalMapSearchItem[];
  lastUsedSeq: number;
  used25d: boolean;
}

function parseTileKey(key: string): { ix: number; iz: number } | null {
  const parts = key.split('_');
  if (parts.length !== 2) return null;
  const ix = Number(parts[0]);
  const iz = Number(parts[1]);
  if (!Number.isFinite(ix) || !Number.isFinite(iz)) return null;
  return { ix, iz };
}

function roadStrokeStyle(
  roadClass: number,
  bridge: boolean,
  tunnel: boolean,
  mode: LocalMapStyleId,
  unpaved?: boolean
): { color: string; widthFactor: number; minPx: number } {
  if (tunnel) {
    return { color: '#a78bfa', widthFactor: 0.72, minPx: 1.0 };
  }
  if (bridge) {
    return { color: '#fb923c', widthFactor: 0.95, minPx: 1.2 };
  }
  if (unpaved) {
    return {
      color: mode === 'relief' ? '#c89b60' : '#b58955',
      widthFactor: 0.9,
      minPx: 1.0,
    };
  }
  if (roadClass <= 1) {
    return {
      color: mode === 'relief' ? '#f59e0b' : '#fbbf24',
      widthFactor: 1.05,
      minPx: 1.8,
    };
  }
  if (roadClass === 2) {
    return { color: '#e2e8f0', widthFactor: 0.95, minPx: 1.4 };
  }
  if (roadClass === 3) {
    return { color: '#cbd5e1', widthFactor: 0.9, minPx: 1.0 };
  }
  if (roadClass === 4) {
    return { color: '#94a3b8', widthFactor: 0.85, minPx: 0.75 };
  }
  return { color: '#64748b', widthFactor: 0.7, minPx: 0.6 };
}

function pickScaleBarMeters(zoomPxPerM: number): number {
  const targetPx = 92;
  const rawM = targetPx / Math.max(zoomPxPerM, 1e-6);
  const steps = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
  let best = steps[0];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] <= rawM * 1.25) best = steps[i];
  }
  return best;
}

function elevationTint(minY: number, valleyMin: number, valleyMax: number): string {
  const span = Math.max(100, valleyMax - valleyMin);
  const t = Math.max(0, Math.min(1, (minY - valleyMin) / span));
  const r = Math.round(18 + t * 44);
  const g = Math.round(30 + t * 50);
  const b = Math.round(44 + t * 22);
  return `rgb(${r},${g},${b})`;
}

export const LabAburraCanvasMap: React.FC<LabAburraCanvasMapProps> = ({
  manifest,
  activeTileKey,
  cameraX,
  cameraZ,
  editedTileSet,
  styleMode,
  showTileGrid,
  activeCategoryId,
  selectedPointXZ,
  selectedAreaOutlineXZ,
  selectedAreaColor,
  heights25d,
  use25dHeights,
  panTarget,
  getLoadedTile,
  getLoadedHeightGrid,
  onStyleModeChange,
  onToggleTileGrid,
  onHoverArea,
  onSelectWorldPoint,
  onDoubleClickWorldPoint,
  onCatalogUpdated,
  onBoundsChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [size, setSize] = useState<{ w: number; h: number }>({ w: 960, h: 640 });
  const [viewport, setViewport] = useState<{ centerX: number; centerZ: number; zoom: number }>(() => ({
    centerX: cameraX,
    centerZ: cameraZ,
    zoom: 0.72,
  }));
  const [hoveredArea, setHoveredArea] = useState<LabHoveredAreaInfo | null>(null);
  const [hoverCursor, setHoverCursor] = useState<{ x: number; y: number } | null>(null);
  const [loadedTileCount, setLoadedTileCount] = useState(0);
  const [fetchingCount, setFetchingCount] = useState(0);
  const [renderTick, setRenderTick] = useState(0);

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const getLoadedTileRef = useRef(getLoadedTile);
  getLoadedTileRef.current = getLoadedTile;
  const getLoadedHeightGridRef = useRef(getLoadedHeightGrid);
  getLoadedHeightGridRef.current = getLoadedHeightGrid;

  const packFetchRef = useRef<ReturnType<typeof createPackAwareFetchBytes> | null>(null);
  if (!packFetchRef.current) {
    packFetchRef.current = createPackAwareFetchBytes(defaultFetchBytes, {
      maxCacheBytes: 48 * 1024 * 1024,
      maxCacheEntries: 24,
    });
  }
  if (manifest?.packLayout) {
    packFetchRef.current.setPackLayout('/maps/aburra', manifest.packLayout);
  }

  const tileCacheRef = useRef<Map<string, CachedTileEntry>>(new Map());
  const areaIndexMapRef = useRef<Map<string, LabAreaIndex>>(new Map());
  const heightCacheRef = useRef<Map<string, DecodedHeightGrid>>(new Map());
  const reliefCanvasCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const inFlightTilesRef = useRef<Set<string>>(new Set());
  const inFlightHeightsRef = useRef<Set<string>>(new Set());
  const failedTilesRef = useRef<Set<string>>(new Set());
  const lruSeqRef = useRef(1);
  const catalogItemsByKeyRef = useRef<Map<string, LocalMapSearchItem[]>>(new Map());
  const catalogEmitTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    startCenterX: number;
    startCenterZ: number;
    pointerId: number;
  } | null>(null);

  const hoveredAreaRef = useRef<LabHoveredAreaInfo | null>(null);
  hoveredAreaRef.current = hoveredArea;
  const hoverRafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);

  const valleyRange = useMemo(() => {
    if (!manifest) return { minY: 1400, maxY: 2600 };
    let minY = Infinity;
    let maxY = -Infinity;
    for (const entry of Object.values(manifest.tiles)) {
      if (entry.minY < minY) minY = entry.minY;
      if (entry.maxY > maxY) maxY = entry.maxY;
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return { minY: 1400, maxY: 2600 };
    return { minY, maxY };
  }, [manifest]);

  // Precompute hillshade canvas for a tile height grid so Relief mode renders smoothly at 60fps
  const getOrBuildReliefCanvas = useCallback(
    (tileKey: string, grid: DecodedHeightGrid): HTMLCanvasElement | null => {
      const existing = reliefCanvasCacheRef.current.get(tileKey);
      if (existing) return existing;
      const n = grid.samplesPerSide;
      if (n < 2) return null;
      const c = document.createElement('canvas');
      c.width = n - 1;
      c.height = n - 1;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      const img = ctx.createImageData(n - 1, n - 1);
      const d = img.data;
      const spacing = manifest?.heightSpacing ?? 4;
      const minA = valleyRange.minY - (manifest?.heightBase ?? 1400);
      const maxA = valleyRange.maxY - (manifest?.heightBase ?? 1400);
      const span = Math.max(80, maxA - minA);
      const h = grid.heightsY;

      for (let rz = 0; rz < n - 1; rz++) {
        for (let rx = 0; rx < n - 1; rx++) {
          const y00 = h[rz * n + rx];
          const y10 = h[rz * n + (rx + 1)];
          const y01 = h[(rz + 1) * n + rx];
          const dzdx = (y10 - y00) / spacing;
          const dzdz = (y01 - y00) / spacing;
          // NW light hillshade
          const len = Math.sqrt(dzdx * dzdx + dzdz * dzdz + 1);
          const shade = Math.max(0.35, Math.min(1.22, (-dzdx * 0.58 - dzdz * 0.58 + 1) / len * 1.1));
          const t = Math.max(0, Math.min(1, (y00 - minA) / span));

          // Low valley green-slate -> mid hillside olive/warm -> ridge cool slate
          let r: number;
          let g: number;
          let b: number;
          if (t < 0.35) {
            const u = t / 0.35;
            r = 28 + u * 24;
            g = 58 + u * 24;
            b = 50 + u * 6;
          } else if (t < 0.72) {
            const u = (t - 0.35) / 0.37;
            r = 52 + u * 36;
            g = 82 + u * 16;
            b = 56 + u * 10;
          } else {
            const u = (t - 0.72) / 0.28;
            r = 88 + u * 30;
            g = 98 + u * 22;
            b = 66 + u * 36;
          }

          const off = (rz * (n - 1) + rx) * 4;
          d[off] = Math.min(255, Math.round(r * shade));
          d[off + 1] = Math.min(255, Math.round(g * shade));
          d[off + 2] = Math.min(255, Math.round(b * shade));
          d[off + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      if (reliefCanvasCacheRef.current.size > 90) {
        const firstKey = reliefCanvasCacheRef.current.keys().next().value;
        if (firstKey) reliefCanvasCacheRef.current.delete(firstKey);
      }
      reliefCanvasCacheRef.current.set(tileKey, c);
      return c;
    },
    [manifest, valleyRange.minY, valleyRange.maxY]
  );

  const scheduleCatalogEmit = useCallback(() => {
    if (catalogEmitTimerRef.current !== null) return;
    catalogEmitTimerRef.current = window.setTimeout(() => {
      catalogEmitTimerRef.current = null;
      if (!mountedRef.current) return;
      const merged: LocalMapSearchItem[] = [];
      catalogItemsByKeyRef.current.forEach((arr) => {
        for (let i = 0; i < arr.length; i++) merged.push(arr[i]);
      });
      onCatalogUpdated(merged);
    }, 180);
  }, [onCatalogUpdated]);

  const storeTileInCache = useCallback(
    (key: string, rawTile: TileData) => {
      const effectiveTile =
        use25dHeights && heights25d
          ? applyBuildingHeights25dToTile(rawTile, heights25d, key).tile
          : rawTile;
      const { areaIndex, searchItems } = buildTileLocalIndex(
        key,
        rawTile,
        heights25d,
        use25dHeights
      );

      const cache = tileCacheRef.current;
      cache.set(key, {
        tile: rawTile,
        effectiveTile,
        areaIndex,
        searchItems,
        lastUsedSeq: ++lruSeqRef.current,
        used25d: use25dHeights && Boolean(heights25d),
      });
      areaIndexMapRef.current.set(key, areaIndex);
      catalogItemsByKeyRef.current.set(key, searchItems);

      // Evict oldest tiles outside active view if cache grows too large
      if (cache.size > MAX_CACHED_TILES) {
        const entries = Array.from(cache.entries()).sort(
          (a, b) => a[1].lastUsedSeq - b[1].lastUsedSeq
        );
        const dropCount = cache.size - MAX_CACHED_TILES;
        for (let i = 0; i < dropCount; i++) {
          const dropKey = entries[i][0];
          cache.delete(dropKey);
          areaIndexMapRef.current.delete(dropKey);
          reliefCanvasCacheRef.current.delete(dropKey);
          // Keep catalogItemsByKeyRef entries so local search retains previously explored tiles!
        }
      }

      setLoadedTileCount(cache.size);
      scheduleCatalogEmit();
    },
    [heights25d, use25dHeights, scheduleCatalogEmit]
  );

  // Re-index cached tiles when the 2.5D dataset finishes loading or toggles
  useEffect(() => {
    const cache = tileCacheRef.current;
    if (cache.size === 0) return;
    const want25d = use25dHeights && Boolean(heights25d);
    let updated = false;
    cache.forEach((entry, key) => {
      if (entry.used25d === want25d) return;
      const effectiveTile = want25d && heights25d
        ? applyBuildingHeights25dToTile(entry.tile, heights25d, key).tile
        : entry.tile;
      const { areaIndex, searchItems } = buildTileLocalIndex(
        key,
        entry.tile,
        heights25d,
        want25d
      );
      entry.effectiveTile = effectiveTile;
      entry.areaIndex = areaIndex;
      entry.searchItems = searchItems;
      entry.used25d = want25d;
      areaIndexMapRef.current.set(key, areaIndex);
      catalogItemsByKeyRef.current.set(key, searchItems);
      updated = true;
    });
    if (updated) {
      setRenderTick((t) => t + 1);
      scheduleCatalogEmit();
    }
  }, [heights25d, use25dHeights, scheduleCatalogEmit]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (catalogEmitTimerRef.current !== null) {
        window.clearTimeout(catalogEmitTimerRef.current);
      }
      if (hoverRafRef.current !== null) {
        window.cancelAnimationFrame(hoverRafRef.current);
      }
    };
  }, []);

  // Track container size with ResizeObserver for crisp DPR rendering
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const w = Math.max(240, Math.round(el.clientWidth || 960));
      const h = Math.max(240, Math.round(el.clientHeight || 640));
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Center on camera coordinates on initial open
  const didInitCenterRef = useRef(false);
  useEffect(() => {
    if (didInitCenterRef.current) return;
    didInitCenterRef.current = true;
    setViewport({ centerX: cameraX, centerZ: cameraZ, zoom: 0.72 });
  }, [cameraX, cameraZ]);

  // Handle explicit external pan commands (search selection, category item, etc.)
  useEffect(() => {
    if (!panTarget) return;
    setViewport((prev) => ({
      centerX: panTarget.wx,
      centerZ: panTarget.wz,
      zoom: panTarget.zoom !== undefined ? clampLocalMapZoom(panTarget.zoom) : prev.zoom,
    }));
  }, [panTarget]);

  // Determine visible tiles and load any missing tiles locally from /maps/aburra packs
  const visibleTileKeys = useMemo(() => {
    if (!manifest) return [];
    const vp: LocalMapViewport = {
      centerX: viewport.centerX,
      centerZ: viewport.centerZ,
      zoom: viewport.zoom,
      widthPx: size.w,
      heightPx: size.h,
    };
    const maxTiles = viewport.zoom < 0.08 ? 0 : viewport.zoom < 0.16 ? 28 : 48;
    return getVisibleTileKeys(manifest, vp, { marginPx: 140, maxTiles });
  }, [manifest, viewport.centerX, viewport.centerZ, viewport.zoom, size.w, size.h]);

  useEffect(() => {
    if (!onBoundsChange) return;
    const halfW = (size.w * 0.5) / Math.max(viewport.zoom, 1e-6);
    const halfH = (size.h * 0.5) / Math.max(viewport.zoom, 1e-6);
    onBoundsChange({
      minX: viewport.centerX - halfW,
      maxX: viewport.centerX + halfW,
      minZ: viewport.centerZ - halfH,
      maxZ: viewport.centerZ + halfH,
    });
  }, [viewport.centerX, viewport.centerZ, viewport.zoom, size.w, size.h, onBoundsChange]);

  useEffect(() => {
    if (!manifest || visibleTileKeys.length === 0) return;
    const cache = tileCacheRef.current;
    const inFlight = inFlightTilesRef.current;
    const failed = failedTilesRef.current;
    const packFetch = packFetchRef.current!;

    let loadedSync = false;
    const missing: string[] = [];

    for (let i = 0; i < visibleTileKeys.length; i++) {
      const key = visibleTileKeys[i];
      const existing = cache.get(key);
      if (existing) {
        existing.lastUsedSeq = ++lruSeqRef.current;
        continue;
      }
      const fromLiveWorld = getLoadedTileRef.current?.(key);
      if (fromLiveWorld) {
        storeTileInCache(key, fromLiveWorld);
        loadedSync = true;
        continue;
      }
      if (!manifest.tiles[key]) {
        const parsed = parseTileKey(key);
        if (parsed) {
          let synthGrid = heightCacheRef.current.get(key) ?? getLoadedHeightGridRef.current?.(key) ?? null;
          if (!synthGrid) {
            synthGrid = synthesizeTileHeightGrid(parsed.ix, parsed.iz, manifest, null, {
              north: heightCacheRef.current.get(`${parsed.ix}_${parsed.iz - 1}`) ?? null,
              south: heightCacheRef.current.get(`${parsed.ix}_${parsed.iz + 1}`) ?? null,
              west: heightCacheRef.current.get(`${parsed.ix - 1}_${parsed.iz}`) ?? null,
              east: heightCacheRef.current.get(`${parsed.ix + 1}_${parsed.iz}`) ?? null,
            });
            heightCacheRef.current.set(key, synthGrid);
          }
          const synthTile = generateProceduralTileData(parsed.ix, parsed.iz, manifest, synthGrid, {
            north: cache.get(`${parsed.ix}_${parsed.iz - 1}`)?.tile ?? null,
            south: cache.get(`${parsed.ix}_${parsed.iz + 1}`)?.tile ?? null,
            west: cache.get(`${parsed.ix - 1}_${parsed.iz}`)?.tile ?? null,
            east: cache.get(`${parsed.ix + 1}_${parsed.iz}`)?.tile ?? null,
          });
          storeTileInCache(key, synthTile);
          loadedSync = true;
          continue;
        }
      }
      if (!inFlight.has(key) && !failed.has(key)) {
        missing.push(key);
      }
    }

    if (loadedSync) {
      setRenderTick((t) => t + 1);
    }

    const availableSlots = Math.max(0, MAX_CONCURRENT_TILE_FETCHES - inFlight.size);
    const batch = missing.slice(0, availableSlots);
    if (batch.length === 0) return;

    batch.forEach((key) => {
      const parsed = parseTileKey(key);
      if (!parsed) return;
      inFlight.add(key);
      setFetchingCount(inFlight.size);
      const url = `${TILE_BASE_URL}/tiles/t_${parsed.ix}_${parsed.iz}.json.gz`;
      packFetch(url)
        .then((raw) => decodeTileBytes(raw))
        .then((tile) => {
          if (!mountedRef.current) return;
          storeTileInCache(key, tile);
          setRenderTick((t) => t + 1);
        })
        .catch(() => {
          failed.add(key);
        })
        .finally(() => {
          inFlight.delete(key);
          if (mountedRef.current) {
            setFetchingCount(inFlight.size);
          }
        });
    });
  }, [manifest, visibleTileKeys, storeTileInCache, fetchingCount]);

  // Also fetch local height grids when in Relieve mode
  useEffect(() => {
    if (!manifest || styleMode !== 'relief' || visibleTileKeys.length === 0) return;
    const samplesPerSide = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
    const packFetch = packFetchRef.current!;
    const hCache = heightCacheRef.current;
    const inFlight = inFlightHeightsRef.current;
    let addedSync = false;

    for (let i = 0; i < visibleTileKeys.length; i++) {
      const key = visibleTileKeys[i];
      if (hCache.has(key)) continue;
      const fromLive = getLoadedHeightGridRef.current?.(key);
      if (fromLive) {
        hCache.set(key, fromLive);
        addedSync = true;
        continue;
      }
      if (inFlight.has(key) || inFlight.size >= 3) continue;
      const parsed = parseTileKey(key);
      if (!parsed) continue;
      if (!manifest.tiles[key]) {
        const synthGrid = synthesizeTileHeightGrid(parsed.ix, parsed.iz, manifest, null);
        hCache.set(key, synthGrid);
        addedSync = true;
        continue;
      }
      inFlight.add(key);
      const url = `${TILE_BASE_URL}/tiles/h_${parsed.ix}_${parsed.iz}.bin.gz`;
      packFetch(url)
        .then((raw) => decodeHeightBytes(raw, samplesPerSide, manifest.heightBase))
        .then((grid) => {
          applyCentroTerrainSmoothingToGrid(
            grid,
            manifest.gridOriginXZ.minX + parsed.ix * manifest.tileSize,
            manifest.gridOriginXZ.minZ + parsed.iz * manifest.tileSize,
            manifest.heightSpacing
          );
          if (!mountedRef.current) return;
          hCache.set(key, grid);
          setRenderTick((t) => t + 1);
        })
        .catch(() => {
          // Non-fatal: tile stays in flat elevation tint
        })
        .finally(() => {
          inFlight.delete(key);
        });
    }
    if (addedSync) {
      setRenderTick((t) => t + 1);
    }
  }, [manifest, styleMode, visibleTileKeys]);

  // Main Canvas Render
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(size.w * dpr);
    const targetH = Math.round(size.h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const vp: LocalMapViewport = {
      centerX: viewport.centerX,
      centerZ: viewport.centerZ,
      zoom: viewport.zoom,
      widthPx: size.w,
      heightPx: size.h,
    };
    const z = vp.zoom;

    // 1. Background fill
    ctx.fillStyle = styleMode === 'relief' ? '#0d1512' : '#0a1220';
    ctx.fillRect(0, 0, size.w, size.h);

    if (!manifest) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Cargando índice del mapa Valle de Aburrá 1:1…', size.w * 0.5, size.h * 0.5);
      return;
    }

    const ts = manifest.tileSize;
    const ox = manifest.gridOriginXZ.minX;
    const oz = manifest.gridOriginXZ.minZ;
    const halfW = (size.w * 0.5) / z;
    const halfH = (size.h * 0.5) / z;
    const viewMinX = vp.centerX - halfW;
    const viewMaxX = vp.centerX + halfW;
    const viewMinZ = vp.centerZ - halfH;
    const viewMaxZ = vp.centerZ + halfH;

    // 2. Manifest valley footprint (instant full-valley overview at any zoom)
    const ix0 = Math.max(0, Math.floor((viewMinX - ox) / ts));
    const ix1 = Math.min(manifest.cols - 1, Math.floor((viewMaxX - ox) / ts));
    const iz0 = Math.max(0, Math.floor((viewMinZ - oz) / ts));
    const iz1 = Math.min(manifest.rows - 1, Math.floor((viewMaxZ - oz) / ts));

    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const key = `${ix}_${iz}`;
        const meta = manifest.tiles[key];
        const p = worldToScreen(ox + ix * ts, oz + iz * ts, vp);
        const wPx = ts * z;
        const hPx = ts * z;
        if (meta) {
          ctx.fillStyle = elevationTint(meta.minY, valleyRange.minY, valleyRange.maxY);
        } else {
          const estY = manifest.heightBase + estimateManifestIdwElevationY(ix + 0.5, iz + 0.5, manifest);
          const span = Math.max(100, valleyRange.maxY - valleyRange.minY);
          const t = Math.max(0, Math.min(1, (estY - valleyRange.minY) / span));
          const r = Math.round(16 + t * 34);
          const g = Math.round(30 + t * 44);
          const b = Math.round(28 + t * 18);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
        }
        ctx.fillRect(p.x, p.y, wPx + 0.5, hPx + 0.5);

        if (styleMode === 'relief') {
          const grid = heightCacheRef.current.get(key);
          if (grid) {
            const reliefCanvas = getOrBuildReliefCanvas(key, grid);
            if (reliefCanvas) {
              ctx.drawImage(reliefCanvas, p.x, p.y, wPx + 0.5, hPx + 0.5);
            }
          }
        }
      }
    }

    // Collect cached tiles intersecting the current view
    const drawTiles: Array<{ key: string; entry: CachedTileEntry }> = [];
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const key = `${ix}_${iz}`;
        const entry = tileCacheRef.current.get(key);
        if (entry) drawTiles.push({ key, entry });
      }
    }

    const drawPolyDm = (ptsDm: number[], cx: number, cz: number) => {
      const n = ptsDm.length >> 1;
      if (n < 3) return;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const wx = cx + ptsDm[i * 2] * 0.1;
        const wz = cz + ptsDm[i * 2 + 1] * 0.1;
        const p = worldToScreen(wx, wz, vp);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
    };

    const drawLineDm = (ptsDm: number[], cx: number, cz: number) => {
      const n = ptsDm.length >> 1;
      if (n < 2) return;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const wx = cx + ptsDm[i * 2] * 0.1;
        const wz = cz + ptsDm[i * 2 + 1] * 0.1;
        const p = worldToScreen(wx, wz, vp);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    };

    // 3. Green areas (landuse, forest, park, pitch)
    if (z >= 0.08) {
      for (let t = 0; t < drawTiles.length; t++) {
        const { tile } = drawTiles[t].entry;
        const { centerX: cx, centerZ: cz, green } = tile;
        for (let i = 0; i < green.length; i++) {
          const g = green[i];
          if (g.ptsDm.length < 6) continue;
          drawPolyDm(g.ptsDm, cx, cz);
          if (g.kind === 1) {
            ctx.fillStyle = styleMode === 'relief' ? 'rgba(22,163,74,0.68)' : 'rgba(22,163,74,0.52)';
          } else if (g.kind === 2) {
            ctx.fillStyle = styleMode === 'relief' ? 'rgba(21,128,61,0.34)' : 'rgba(20,83,45,0.42)';
          } else if (g.kind === 3) {
            ctx.fillStyle = styleMode === 'relief' ? 'rgba(100,116,139,0.12)' : 'rgba(30,41,59,0.35)';
          } else {
            ctx.fillStyle = styleMode === 'relief' ? 'rgba(16,185,129,0.38)' : 'rgba(16,185,129,0.28)';
          }
          ctx.fill();
          if (g.kind === 1 && z >= 0.45) {
            ctx.strokeStyle = 'rgba(134,239,172,0.5)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      }
    }

    // 4. Plazas
    if (z >= 0.14) {
      ctx.fillStyle = styleMode === 'relief' ? 'rgba(214,211,209,0.38)' : 'rgba(148,163,184,0.22)';
      for (let t = 0; t < drawTiles.length; t++) {
        const { tile } = drawTiles[t].entry;
        const plazas = tile.plazas;
        if (!plazas) continue;
        for (let i = 0; i < plazas.length; i++) {
          drawPolyDm(plazas[i].ptsDm, tile.centerX, tile.centerZ);
          ctx.fill();
        }
      }
    }

    // 5. Water (polygons + river/creek lines)
    if (z >= 0.08) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let t = 0; t < drawTiles.length; t++) {
        const { tile } = drawTiles[t].entry;
        const { centerX: cx, centerZ: cz, water } = tile;
        for (let i = 0; i < water.length; i++) {
          const w = water[i];
          if (w.isPolygon && w.ptsDm.length >= 6) {
            drawPolyDm(w.ptsDm, cx, cz);
            ctx.fillStyle = '#0c4a6e';
            ctx.fill();
            if (z >= 0.35) {
              ctx.strokeStyle = '#0ea5e9';
              ctx.lineWidth = 0.8;
              ctx.stroke();
            }
          } else if (w.ptsDm.length >= 4) {
            drawLineDm(w.ptsDm, cx, cz);
            ctx.strokeStyle = w.isRiver ? '#0284c7' : '#0369a1';
            ctx.lineWidth = Math.max(w.isRiver ? 1.8 : 1.0, (w.widthDm * 0.1) * z);
            ctx.stroke();
          }
        }
      }
    }

    // 6. Roads (lower class first, highways & bridges last)
    if (z >= 0.08) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Pass A: non-bridge, non-tunnel streets and arterials
      for (let pass = 0; pass < 3; pass++) {
        for (let t = 0; t < drawTiles.length; t++) {
          const { tile } = drawTiles[t].entry;
          const { centerX: cx, centerZ: cz, renderRoads } = tile;
          for (let i = 0; i < renderRoads.length; i++) {
            const r = renderRoads[i];
            if (pass === 0 && (r.roadClass <= 2 || r.bridge || r.tunnel)) continue;
            if (pass === 0 && z < 0.2 && r.roadClass >= 5) continue;
            if (pass === 1 && (r.roadClass > 2 || r.bridge || r.tunnel)) continue;
            if (pass === 2 && !r.bridge && !r.tunnel) continue;

            const st = roadStrokeStyle(r.roadClass, r.bridge, r.tunnel, styleMode, r.unpaved);
            const lw = Math.max(st.minPx, r.widthM * z * st.widthFactor);
            drawLineDm(r.ptsDm, cx, cz);
            ctx.setLineDash(r.tunnel ? [5, 4] : []);
            ctx.strokeStyle = st.color;
            ctx.lineWidth = lw;
            ctx.globalAlpha = r.roadClass >= 5 ? 0.55 : 0.92;
            ctx.stroke();
          }
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // 7. Rail / Metro / Metrocable
    if (z >= 0.14) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      for (let t = 0; t < drawTiles.length; t++) {
        const { tile } = drawTiles[t].entry;
        const { centerX: cx, centerZ: cz, rail } = tile;
        for (let i = 0; i < rail.length; i++) {
          const r = rail[i];
          if (r.ptsDm.length < 4) continue;
          drawLineDm(r.ptsDm, cx, cz);
          ctx.strokeStyle = r.kind === 'gondola' || r.kind === 'cable_car' ? '#2dd4bf' : '#34d399';
          ctx.lineWidth = Math.max(1.2, z * 3.0);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 8. Buildings (with local 2.5D/OSM height coloring in heights25d mode)
    if (z >= 0.2) {
      const showOutline = z >= 0.65;
      for (let t = 0; t < drawTiles.length; t++) {
        const { effectiveTile } = drawTiles[t].entry;
        const { centerX: cx, centerZ: cz, buildings } = effectiveTile;
        for (let i = 0; i < buildings.length; i++) {
          const b = buildings[i];
          if (b.polyDm.length < 6) continue;
          drawPolyDm(b.polyDm, cx, cz);
          ctx.fillStyle = getLocalBuildingFillColor(b.styleCode, b.heightDm * 0.1, styleMode);
          ctx.fill();
          if (showOutline) {
            ctx.strokeStyle =
              styleMode === 'heights25d' ? 'rgba(15,23,42,0.75)' : 'rgba(226,232,240,0.22)';
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        }
      }
    }

    // 9. Tile Grid Overlay (clickable tile boundaries, active & edited highlights)
    if (showTileGrid) {
      ctx.save();
      const showLabels = z * ts >= 62;
      ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const key = `${ix}_${iz}`;
          const isSyntheticSlot = !manifest.tiles[key];
          const p = worldToScreen(ox + ix * ts, oz + iz * ts, vp);
          const s = ts * z;
          const isActive = key === activeTileKey;
          const isEdited = editedTileSet.has(key);

          if (isActive) {
            ctx.fillStyle = 'rgba(56,189,248,0.09)';
            ctx.fillRect(p.x, p.y, s, s);
          } else if (isEdited) {
            ctx.fillStyle = 'rgba(245,158,11,0.10)';
            ctx.fillRect(p.x, p.y, s, s);
          }

          ctx.strokeStyle = isActive
            ? '#38bdf8'
            : isEdited
            ? 'rgba(251,191,36,0.85)'
            : isSyntheticSlot
            ? 'rgba(134,239,172,0.16)'
            : 'rgba(148,163,184,0.22)';
          ctx.lineWidth = isActive ? 2.0 : isEdited ? 1.4 : 0.75;
          ctx.strokeRect(p.x + 0.5, p.y + 0.5, s - 1, s - 1);

          if (showLabels) {
            ctx.fillStyle = isActive
              ? '#7dd3fc'
              : isEdited
              ? '#fcd34d'
              : 'rgba(203,213,225,0.68)';
            ctx.fillText(key, p.x + 5, p.y + 4);
          }
        }
      }
      ctx.restore();
    }

    // 10. Category-matched POI markers & named labels
    const activeCatColor = activeCategoryId ? getLocalCategoryColor(activeCategoryId) : null;
    if (z >= 0.35 || activeCategoryId) {
      ctx.save();
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let t = 0; t < drawTiles.length; t++) {
        const items = drawTiles[t].entry.searchItems;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const isCatMatch = activeCategoryId !== null && item.categoryId === activeCategoryId;
          if (activeCategoryId && !isCatMatch) continue;
          if (!activeCategoryId && item.kind !== 'poi' && item.kind !== 'plaza' && item.kind !== 'park') {
            continue;
          }
          const p = worldToScreen(item.wx, item.wz, vp);
          if (p.x < -20 || p.x > size.w + 20 || p.y < -20 || p.y > size.h + 20) continue;

          const r = isCatMatch ? 5.5 : 3.0;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = isCatMatch ? (activeCatColor ?? item.accentColor) : item.accentColor;
          ctx.fill();
          ctx.strokeStyle = isCatMatch ? '#ffffff' : 'rgba(15,23,42,0.85)';
          ctx.lineWidth = isCatMatch ? 1.6 : 1.0;
          ctx.stroke();

          if ((isCatMatch && z >= 0.25) || z >= 1.15) {
            ctx.fillStyle = 'rgba(10,17,29,0.82)';
            const label = item.name.length > 26 ? `${item.name.slice(0, 25)}…` : item.name;
            const tw = ctx.measureText(label).width;
            ctx.fillRect(p.x + r + 3, p.y - 7, tw + 6, 14);
            ctx.fillStyle = '#f8fafc';
            ctx.fillText(label, p.x + r + 6, p.y);
          }
        }
      }
      ctx.restore();
    }

    // 11. Selected building/place outline & marker pin
    if (selectedAreaOutlineXZ && selectedAreaOutlineXZ.length >= 6) {
      ctx.save();
      ctx.beginPath();
      const n = selectedAreaOutlineXZ.length >> 1;
      for (let i = 0; i < n; i++) {
        const p = worldToScreen(selectedAreaOutlineXZ[i * 2], selectedAreaOutlineXZ[i * 2 + 1], vp);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = `${selectedAreaColor ?? '#38bdf8'}33`;
      ctx.fill();
      ctx.strokeStyle = selectedAreaColor ?? '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.restore();
    }

    if (selectedPointXZ) {
      const p = worldToScreen(selectedPointXZ.wx, selectedPointXZ.wz, vp);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(244,63,94,0.22)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#f43f5e';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // 12. Hovered building/area/POI highlight
    if (hoveredArea) {
      ctx.save();
      if (hoveredArea.outlineXZ && hoveredArea.outlineXZ.length >= 6) {
        const n = hoveredArea.outlineXZ.length >> 1;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const p = worldToScreen(hoveredArea.outlineXZ[i * 2], hoveredArea.outlineXZ[i * 2 + 1], vp);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.fillStyle = `${hoveredArea.accentColor}40`;
        ctx.fill();
        ctx.strokeStyle = hoveredArea.accentColor;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else {
        const p = worldToScreen(hoveredArea.centerX, hoveredArea.centerZ, vp);
        const r = Math.max(7, (hoveredArea.pointRadiusM ?? 6) * z);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = `${hoveredArea.accentColor}30`;
        ctx.fill();
        ctx.strokeStyle = hoveredArea.accentColor;
        ctx.lineWidth = 2.0;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 13. Live 3D camera marker
    const camP = worldToScreen(cameraX, cameraZ, vp);
    ctx.save();
    ctx.beginPath();
    ctx.arc(camP.x, camP.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56,189,248,0.25)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(camP.x, camP.y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0ea5e9';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }, [
    manifest,
    size,
    viewport,
    styleMode,
    showTileGrid,
    activeTileKey,
    editedTileSet,
    activeCategoryId,
    selectedPointXZ,
    selectedAreaOutlineXZ,
    selectedAreaColor,
    hoveredArea,
    cameraX,
    cameraZ,
    valleyRange,
    getOrBuildReliefCanvas,
    renderTick,
  ]);

  const performHoverLookup = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const vp: LocalMapViewport = {
        centerX: viewportRef.current.centerX,
        centerZ: viewportRef.current.centerZ,
        zoom: viewportRef.current.zoom,
        widthPx: sizeRef.current.w,
        heightPx: sizeRef.current.h,
      };
      const world = screenToWorld(sx, sy, vp);
      const hit = findHoveredInTileIndexes(world.wx, world.wz, manifest, areaIndexMapRef.current);
      setHoverCursor({ x: sx, y: sy });
      if (hit?.id !== hoveredAreaRef.current?.id) {
        setHoveredArea(hit);
        onHoverArea?.(hit);
      }
    },
    [manifest, onHoverArea]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      startCenterX: viewportRef.current.centerX,
      startCenterZ: viewportRef.current.centerZ,
      pointerId: e.pointerId,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.active && drag.pointerId === e.pointerId) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 4) {
        drag.moved = true;
      }
      if (drag.moved) {
        const z = viewportRef.current.zoom;
        setViewport((prev) => ({
          ...prev,
          centerX: drag.startCenterX - dx / z,
          centerZ: drag.startCenterZ - dy / z,
        }));
        return;
      }
    }

    pendingPointerRef.current = { x: e.clientX, y: e.clientY };
    if (hoverRafRef.current === null) {
      hoverRafRef.current = window.requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const p = pendingPointerRef.current;
        if (p) performHoverLookup(p.x, p.y);
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (!drag || drag.moved) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const vp: LocalMapViewport = {
      centerX: viewportRef.current.centerX,
      centerZ: viewportRef.current.centerZ,
      zoom: viewportRef.current.zoom,
      widthPx: sizeRef.current.w,
      heightPx: sizeRef.current.h,
    };
    const world = screenToWorld(sx, sy, vp);
    const hit = findHoveredInTileIndexes(world.wx, world.wz, manifest, areaIndexMapRef.current);
    onSelectWorldPoint(world.wx, world.wz, hit);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const vp: LocalMapViewport = {
      centerX: viewportRef.current.centerX,
      centerZ: viewportRef.current.centerZ,
      zoom: viewportRef.current.zoom,
      widthPx: sizeRef.current.w,
      heightPx: sizeRef.current.h,
    };
    const world = screenToWorld(sx, sy, vp);
    const hit = findHoveredInTileIndexes(world.wx, world.wz, manifest, areaIndexMapRef.current);
    onDoubleClickWorldPoint(world.wx, world.wz, hit);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const vp: LocalMapViewport = {
      centerX: viewportRef.current.centerX,
      centerZ: viewportRef.current.centerZ,
      zoom: viewportRef.current.zoom,
      widthPx: sizeRef.current.w,
      heightPx: sizeRef.current.h,
    };
    const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
    const next = zoomAroundScreenPoint(vp, sx, sy, vp.zoom * factor);
    setViewport(next);
  };

  const handleZoomStep = (factor: number) => {
    setViewport((prev) => ({
      ...prev,
      zoom: clampLocalMapZoom(prev.zoom * factor),
    }));
  };

  const handleRecenterCamera = () => {
    setViewport((prev) => ({
      centerX: cameraX,
      centerZ: cameraZ,
      zoom: Math.max(prev.zoom, 0.72),
    }));
  };

  const handleFitValley = () => {
    if (!manifest) return;
    setViewport(computeManifestFitView(manifest, size.w, size.h));
  };

  const scaleBarMeters = pickScaleBarMeters(viewport.zoom);
  const scaleBarPx = Math.round(scaleBarMeters * viewport.zoom);
  const scaleBarLabel =
    scaleBarMeters >= 1000 ? `${scaleBarMeters / 1000} km` : `${scaleBarMeters} m`;

  const tooltipPos = hoverCursor
    ? clampTooltipPosition(hoverCursor.x, hoverCursor.y, 268, 126, size.w, size.h)
    : null;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden bg-[#0a1220]"
      data-testid="lab-aburra-map-container"
    >
      <canvas
        ref={canvasRef}
        data-testid="lab-aburra-map-canvas"
        data-loaded-tiles={loadedTileCount}
        data-style-mode={styleMode}
        className="block w-full h-full cursor-grab active:cursor-grabbing touch-none"
        style={{ width: size.w, height: size.h }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        onPointerLeave={() => {
          setHoveredArea(null);
          setHoverCursor(null);
          onHoverArea?.(null);
        }}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
      />

      {/* Top-right style & grid controls */}
      <div className="pointer-events-auto absolute top-4 right-4 z-10 flex flex-wrap items-center justify-end gap-2">
        <div
          role="group"
          aria-label="Estilo del mapa"
          className="flex items-center p-1 rounded-xl bg-[#0a111d]/92 backdrop-blur-md border border-white/15 shadow-xl"
        >
          {(
            [
              { id: 'flat', label: 'Plano' },
              { id: 'relief', label: 'Relieve' },
              { id: 'heights25d', label: 'Alturas 2.5D' },
            ] as const
          ).map((item) => {
            const active = styleMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => onStyleModeChange(item.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-sky-500/85 text-white'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-pressed={showTileGrid}
          onClick={onToggleTileGrid}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-[11px] font-semibold shadow-xl backdrop-blur-md transition-colors cursor-pointer ${
            showTileGrid
              ? 'bg-sky-500/25 border-sky-400/60 text-sky-100'
              : 'bg-[#0a111d]/92 border-white/15 text-slate-300 hover:text-white'
          }`}
          title="Mostrar u ocultar cuadrícula de tiles"
        >
          <Grid className="w-3.5 h-3.5" />
          <span>Cuadrícula</span>
        </button>
      </div>

      {/* Bottom-left scale bar & subtle legend */}
      <div className="pointer-events-none absolute bottom-4 left-4 z-10 flex flex-col gap-1.5 items-start">
        {styleMode === 'heights25d' && (
          <div className="px-2.5 py-1.5 rounded-lg bg-[#0a111d]/88 backdrop-blur-md border border-white/10 text-[10px] text-slate-200 flex items-center gap-2">
            <Layers className="w-3 h-3 text-amber-300 shrink-0" />
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#334155] inline-block" /> &lt;7m
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#38bdf8] inline-block" /> 7–12m
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#eab308] inline-block" /> 12–20m
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#f59e0b] inline-block" /> 20–35m
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#f97316] inline-block" /> 35–60m
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#f43f5e] inline-block" /> 60m+
            </span>
          </div>
        )}

        <div className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg bg-[#0a111d]/85 backdrop-blur-md border border-white/10 text-[10px] text-slate-300 tabular-nums">
          <div className="flex items-center gap-1.5">
            <div
              className="h-1.5 border-x border-b border-slate-200/80"
              style={{ width: Math.max(24, scaleBarPx) }}
            />
            <span>{scaleBarLabel}</span>
          </div>
          <span className="text-white/25">·</span>
          <span>Mapa local 1:1</span>
          <span className="text-white/25">·</span>
          <span>{loadedTileCount} tiles en caché</span>
          {fetchingCount > 0 && (
            <Loader2 className="w-3 h-3 animate-spin text-sky-400" aria-label="Cargando tiles locales" />
          )}
        </div>
      </div>

      {/* Bottom-right zoom & recenter controls */}
      <div className="pointer-events-auto absolute bottom-4 right-4 z-10 flex flex-col gap-1.5">
        <div className="flex flex-col rounded-xl bg-[#0a111d]/92 backdrop-blur-md border border-white/15 shadow-xl overflow-hidden">
          <button
            type="button"
            onClick={() => handleZoomStep(1.4)}
            className="p-2 text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer border-b border-white/10"
            title="Acercar"
            aria-label="Acercar mapa"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomStep(1 / 1.4)}
            className="p-2 text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
            title="Alejar"
            aria-label="Alejar mapa"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleRecenterCamera}
          className="p-2 rounded-xl bg-[#0a111d]/92 hover:bg-sky-500/30 backdrop-blur-md border border-white/15 text-sky-300 shadow-xl cursor-pointer"
          title="Centrar en mi cámara 3D"
          aria-label="Centrar en mi cámara 3D"
        >
          <Crosshair className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={handleFitValley}
          className="p-2 rounded-xl bg-[#0a111d]/92 hover:bg-white/10 backdrop-blur-md border border-white/15 text-slate-200 shadow-xl cursor-pointer"
          title="Ver todo el Valle de Aburrá"
          aria-label="Ver todo el Valle de Aburrá"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>

      {/* Floating Hover Tooltip Card */}
      {hoveredArea && tooltipPos && (
        <div
          data-testid="lab-map-hover-tooltip"
          role="tooltip"
          style={{ left: tooltipPos.left, top: tooltipPos.top }}
          className="pointer-events-none absolute z-20 w-[264px] max-w-[calc(100%-24px)] rounded-xl bg-[#0a111d]/95 backdrop-blur-md border border-white/15 shadow-2xl overflow-hidden text-slate-100"
        >
          <div className="px-3 py-2 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <div
                className={`text-xs font-bold leading-snug break-words ${
                  hoveredArea.isUnnamed ? 'text-slate-200' : 'text-white'
                }`}
              >
                {hoveredArea.title}
              </div>
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0 mt-0.5"
                style={{ backgroundColor: hoveredArea.accentColor }}
              />
            </div>

            <div className="text-[11px] text-slate-300 leading-snug tabular-nums">
              {hoveredArea.subtitle}
            </div>

            {hoveredArea.kind === 'building' && (
              hoveredArea.source === 'google_ob' ? (
                <div className="text-[10px] text-amber-300/95 leading-snug tabular-nums">
                  Relleno Open Buildings
                  {hoveredArea.obConfidence !== undefined && (
                    <span className="text-slate-400">
                      {' '}
                      · conf. {Math.round(hoveredArea.obConfidence * 100)}%
                    </span>
                  )}
                  <div className={hoveredArea.heightSource === '2.5d' ? 'text-emerald-300/95' : 'text-slate-400'}>
                    {hoveredArea.heightSource === '2.5d' && hoveredArea.heightM !== undefined
                      ? `Altura local 2.5D: ${hoveredArea.heightM.toFixed(1)} m`
                      : hoveredArea.heightM !== undefined
                      ? `Altura est. por área: ~${hoveredArea.heightM.toFixed(1)} m`
                      : 'Altura no especificada'}
                  </div>
                </div>
              ) : (
                <div className="text-[10px] text-emerald-300/95 leading-snug tabular-nums">
                  {hoveredArea.heightSource === '2.5d' && hoveredArea.heightM !== undefined
                    ? `Altura local 2.5D: ${hoveredArea.heightM.toFixed(1)} m`
                    : hoveredArea.heightM !== undefined
                    ? `Altura local OSM: ${Math.round(hoveredArea.heightM)} m`
                    : 'Altura no especificada'}
                  {hoveredArea.heightSource === '2.5d' && hoveredArea.osmHeightM !== undefined && (
                    <span className="text-slate-400"> · OSM: {hoveredArea.osmHeightM.toFixed(1)} m</span>
                  )}
                </div>
              )
            )}

            {hoveredArea.address && (
              <div className="text-[10px] text-sky-200/90 leading-snug">
                {hoveredArea.address}
              </div>
            )}

            {hoveredArea.containedPois.length > 0 && (
              <div className="pt-1 border-t border-white/10 space-y-0.5">
                <div className="text-[10px] font-semibold text-emerald-300/90">
                  En este edificio ({hoveredArea.containedPois.length}):
                </div>
                {hoveredArea.containedPois.slice(0, 4).map((poi, idx) => (
                  <div key={`${poi.name}-${idx}`} className="text-[10px] text-white truncate">
                    {poi.name} <span className="text-slate-400">· {poi.typeLabel}</span>
                  </div>
                ))}
                {hoveredArea.containedPois.length > 4 && (
                  <div className="text-[9px] text-slate-400">
                    +{hoveredArea.containedPois.length - 4} más
                  </div>
                )}
              </div>
            )}

            {hoveredArea.nearbyPois.length > 0 && (
              <div className="pt-1 border-t border-white/10 space-y-0.5">
                <div className="text-[10px] font-semibold text-slate-400">
                  Cerca en este tile:
                </div>
                {hoveredArea.nearbyPois.slice(0, 3).map((poi, idx) => (
                  <div key={`${poi.name}-${idx}`} className="text-[10px] text-slate-200 truncate">
                    {poi.name} <span className="text-slate-400">· {poi.typeLabel}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="text-[10px] text-slate-400 pt-0.5">
              Clic para fijar · Doble clic para ir en 3D
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
