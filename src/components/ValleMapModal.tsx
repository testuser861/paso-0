import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isInsideExtendedMapRect,
  MOUNTAIN_PLAYABLE_EXTEND_TILES,
} from '../world/streaming/proceduralTileGenerator';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Maximize2,
  Minus,
  Navigation,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  getGamepadInputLabel,
  type GamepadProfile,
} from '../game/gamepad';
import {
  applyGamepadMenuEventToDom,
  clearGamepadMenuFocus,
  ensureDefaultGamepadFocus,
  getGamepadMenuHints,
  type GamepadMenuEvent,
} from '../game/gamepadMenu';
import { haversineMeters } from '../game/geo';
import type { CustomWaypoint, LatLng } from '../game/types';
import { ABURRA_CREDITS, ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from '../world/aburraConfig';
import type { TileData } from '../world/streaming/types';
import { snapToNearestGraphRoad } from '../world/streaming/aburraGraph';
import {
  buildValleRegionLabels,
  getCachedValleTile,
  loadValleOverviewData,
  requestValleTile,
  resolveValleZoneNameAtXZ,
  shortRegionLabel,
  valleLatLngToXZ,
  valleXZToLatLng,
  type ValleOverviewData,
  type ZoneLabelPoint,
} from '../world/valleMapData';
import {
  drawTileVectorsBatched,
  getCachedTextWidth,
  getCachedTileBitmap,
  getCachedVisibleZoneLabels,
  getOrBakeOverviewBitmap,
  rasterizeTileBitmap,
} from '../world/valleMapRenderer';

interface ValleMapModalProps {
  open: boolean;
  mode?: 'gps' | 'teleport';
  playerPos: LatLng;
  playerHeading?: number;
  activeWaypoint: CustomWaypoint | null;
  gamepadConnected?: boolean;
  gamepadProfile?: GamepadProfile;
  onClose: () => void;
  onSelectDestination: (dest: LatLng, label: string) => void;
  onClearDestination: () => void;
  onTeleportDestination?: (dest: LatLng, label: string) => void;
}

interface GpMapControlDetail {
  ev: GamepadMenuEvent;
  panX: number;
  panY: number;
  zoomDelta: number;
  l3?: boolean;
  r3?: boolean;
  dt: number;
}

interface PinPulse {
  x: number;
  z: number;
  startedAt: number;
  color: string;
}

interface PendingTeleport {
  lat: number;
  lng: number;
  label: string;
  roadName?: string;
  worldX: number;
  worldZ: number;
  hasFloor: boolean;
}

const MIN_PX_PER_M = 0.018;
const MAX_PX_PER_M = 3.2;
const DETAIL_TILE_MIN_PX_PER_M = 0.14;
const VECTOR_TILE_MIN_PX_PER_M = 0.72;
const MAX_VISIBLE_DETAIL_TILES = 90;
const MAX_CONCURRENT_TILE_FETCHES = 6;
const MAX_RASTERIZED_TILES_PER_FRAME = 3;
const PULSE_DURATION_MS = 480;

function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

function formatZoomScale(pxPerM: number): string {
  if (pxPerM >= 1.2) return 'Calle';
  if (pxPerM >= 0.45) return 'Barrio';
  if (pxPerM >= 0.14) return 'Zona';
  if (pxPerM >= 0.06) return 'Sector';
  return 'Valle';
}

export const ValleMapModal: React.FC<ValleMapModalProps> = ({
  open,
  mode = 'gps',
  playerPos,
  playerHeading = -Math.PI / 2,
  activeWaypoint,
  gamepadConnected = false,
  gamepadProfile = 'xbox',
  onClose,
  onSelectDestination,
  onClearDestination,
  onTeleportDestination,
}) => {
  const isTeleportMode = mode === 'teleport';
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [overview, setOverview] = useState<ValleOverviewData | null>(null);
  const [showLabels, setShowLabels] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [loadingTiles, setLoadingTiles] = useState(false);
  const [gpFocusArea, setGpFocusArea] = useState<'map' | 'menu'>('map');
  const [pendingTeleport, setPendingTeleport] = useState<PendingTeleport | null>(null);
  const [readout, setReadout] = useState<{
    zone: string;
    distM: number;
    zoomLabel: string;
    overPin: boolean;
  }>({
    zone: 'Valle de Aburrá',
    distM: 0,
    zoomLabel: 'Valle',
    overPin: false,
  });

  // Refs for smooth 60fps Canvas2D loop without forcing React re-renders per frame
  const viewRef = useRef({ cx: 0, cz: 0, pxPerM: 0.032 });
  const initializedViewRef = useRef(false);
  const dragRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    origCx: 0,
    origCz: 0,
  });
  const activeFetchesRef = useRef(0);
  const requestedIdsRef = useRef<Set<string>>(new Set());
  const drawRafRef = useRef<number | null>(null);
  const drawFnRef = useRef<(() => void) | null>(null);
  const pulseRef = useRef<PinPulse | null>(null);
  const pendingTeleportRef = useRef<PendingTeleport | null>(null);
  const tpPopupRef = useRef<HTMLDivElement | null>(null);
  const lastReadoutUpdateRef = useRef(0);
  const gpFocusAreaRef = useRef<'map' | 'menu'>('map');
  const sidebarOpenRef = useRef(true);
  const selectedRegionIdxRef = useRef(-1);

  gpFocusAreaRef.current = gpFocusArea;
  sidebarOpenRef.current = sidebarOpen;
  pendingTeleportRef.current = pendingTeleport;

  const origin = overview?.manifest.origin ?? ABURRA_VALLEY_ORIGIN;

  const regionLabels = useMemo<ZoneLabelPoint[]>(() => {
    if (!overview) return [];
    return buildValleRegionLabels(overview.manifest);
  }, [overview]);

  const bakedTileSet = useMemo(() => {
    const set = new Set<string>();
    if (!overview) return set;
    for (const reg of overview.manifest.regions) {
      for (let i = 0; i < reg.tiles.length; i++) {
        set.add(reg.tiles[i]);
      }
    }
    return set;
  }, [overview]);

  const hasFloorAtWorldXZ = useCallback(
    (wx: number, wz: number): boolean => {
      if (!overview) return false;
      const m = overview.manifest;
      const ix = Math.floor((wx - m.gridOriginXZ.minX) / m.tileSize);
      const iz = Math.floor((wz - m.gridOriginXZ.minZ) / m.tileSize);
      if (isInsideExtendedMapRect(ix, iz, m, MOUNTAIN_PLAYABLE_EXTEND_TILES)) return true;
      return bakedTileSet.has(`${ix}_${iz}`);
    },
    [overview, bakedTileSet]
  );

  const integratedRegions = useMemo(
    () => ABURRA_REGIONS.filter((r) => r.integrada !== null),
    []
  );

  const filteredRegions = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return ABURRA_REGIONS;
    return ABURRA_REGIONS.filter(
      (r) =>
        r.nombre.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.buscar.some((b) => b.toLowerCase().includes(q))
    );
  }, [searchText]);

  const latestPropsRef = useRef({
    overview,
    origin,
    isTeleportMode,
    playerPos,
    playerHeading,
    activeWaypoint,
    showLabels,
    showBuildings,
    gamepadConnected,
    onClose,
    onSelectDestination,
    onClearDestination,
    onTeleportDestination,
  });
  latestPropsRef.current = {
    overview,
    origin,
    isTeleportMode,
    playerPos,
    playerHeading,
    activeWaypoint,
    showLabels,
    showBuildings,
    gamepadConnected,
    onClose,
    onSelectDestination,
    onClearDestination,
    onTeleportDestination,
  };

  useEffect(() => {
    if (!open || !isTeleportMode) {
      setPendingTeleport(null);
    }
  }, [open, isTeleportMode]);

  const clampCamera = useCallback(
    (cx: number, cz: number) => {
      const ov = latestPropsRef.current.overview;
      if (!ov) return { cx, cz };
      const pad = 2500;
      return {
        cx: Math.max(ov.minX - pad, Math.min(ov.maxX + pad, cx)),
        cz: Math.max(ov.minZ - pad, Math.min(ov.maxZ + pad, cz)),
      };
    },
    []
  );

  const syncReadout = useCallback((force = false, targetWx?: number, targetWz?: number) => {
    const now = performance.now();
    if (!force && now - lastReadoutUpdateRef.current < 90) return;
    lastReadoutUpdateRef.current = now;

    const { overview: ov, origin: orig, playerPos: pPos, activeWaypoint: wp } = latestPropsRef.current;
    const { cx, cz, pxPerM } = viewRef.current;
    const wx = targetWx ?? cx;
    const wz = targetWz ?? cz;

    const zone = ov
      ? resolveValleZoneNameAtXZ(wx, wz, ov.manifest) ?? 'Fuera del área horneada'
      : 'Cargando cartografía…';
    const ll = valleXZToLatLng(wx, wz, orig);
    const distM = haversineMeters(pPos, ll);

    let overPin = false;
    if (wp) {
      const wpXZ = valleLatLngToXZ(wp.lat, wp.lng, orig);
      overPin = Math.hypot(wpXZ.x - wx, wpXZ.z - wz) * pxPerM <= 24;
    }

    const zoomLabel = formatZoomScale(pxPerM);
    setReadout((prev) => {
      if (
        prev.zone === zone &&
        Math.abs(prev.distM - distM) < 1 &&
        prev.zoomLabel === zoomLabel &&
        prev.overPin === overPin
      ) {
        return prev;
      }
      return { zone, distM, zoomLabel, overPin };
    });
  }, []);

  const scheduleDraw = useCallback(() => {
    if (drawRafRef.current !== null) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = null;
      drawFnRef.current?.();
      if (pulseRef.current) {
        if (performance.now() - pulseRef.current.startedAt < PULSE_DURATION_MS) {
          scheduleDraw();
        } else {
          pulseRef.current = null;
        }
      }
    });
  }, []);

  const triggerPinPulse = useCallback(
    (x: number, z: number, color: string) => {
      pulseRef.current = { x, z, startedAt: performance.now(), color };
      scheduleDraw();
    },
    [scheduleDraw]
  );

  const fitFullValley = useCallback(() => {
    const ov = latestPropsRef.current.overview;
    if (!ov) return;
    const canvas = canvasRef.current;
    const cssW = canvas?.clientWidth || 800;
    const cssH = canvas?.clientHeight || 680;
    const worldW = ov.maxX - ov.minX;
    const worldH = ov.maxZ - ov.minZ;
    const fitScale = Math.min((cssW * 0.9) / worldW, (cssH * 0.9) / worldH);
    viewRef.current = {
      cx: (ov.minX + ov.maxX) * 0.5,
      cz: (ov.minZ + ov.maxZ) * 0.5,
      pxPerM: Math.max(MIN_PX_PER_M, Math.min(0.12, fitScale)),
    };
    syncReadout(true);
    scheduleDraw();
  }, [scheduleDraw, syncReadout]);

  const focusOnLatLng = useCallback(
    (lat: number, lng: number, targetZoom = 0.55) => {
      const xz = valleLatLngToXZ(lat, lng, latestPropsRef.current.origin);
      const clamped = clampCamera(xz.x, xz.z);
      viewRef.current.cx = clamped.cx;
      viewRef.current.cz = clamped.cz;
      viewRef.current.pxPerM = Math.max(MIN_PX_PER_M, Math.min(MAX_PX_PER_M, targetZoom));
      syncReadout(true);
      scheduleDraw();
    },
    [clampCamera, scheduleDraw, syncReadout]
  );

  const adjustZoom = useCallback(
    (factor: number, anchorSx?: number, anchorSy?: number) => {
      const canvas = canvasRef.current;
      const cssW = canvas?.clientWidth || 800;
      const cssH = canvas?.clientHeight || 680;
      const prev = viewRef.current;
      const nextPxPerM = Math.max(MIN_PX_PER_M, Math.min(MAX_PX_PER_M, prev.pxPerM * factor));
      if (anchorSx !== undefined && anchorSy !== undefined) {
        const worldX = prev.cx + (anchorSx - cssW * 0.5) / prev.pxPerM;
        const worldZ = prev.cz + (anchorSy - cssH * 0.5) / prev.pxPerM;
        const clamped = clampCamera(
          worldX - (anchorSx - cssW * 0.5) / nextPxPerM,
          worldZ - (anchorSy - cssH * 0.5) / nextPxPerM
        );
        prev.cx = clamped.cx;
        prev.cz = clamped.cz;
      }
      prev.pxPerM = nextPxPerM;
      syncReadout(true);
      scheduleDraw();
    },
    [clampCamera, scheduleDraw, syncReadout]
  );

  const confirmPendingTeleport = useCallback(() => {
    const tp = pendingTeleportRef.current;
    const cb = latestPropsRef.current.onTeleportDestination;
    if (!tp || !cb || !tp.hasFloor) return;
    setPendingTeleport(null);
    cb({ lat: tp.lat, lng: tp.lng }, tp.label);
  }, []);

  const toggleOrMarkAtWorldXZ = useCallback(
    (wx: number, wz: number, allowToggleClear = true) => {
      const {
        overview: ov,
        origin: orig,
        isTeleportMode: tpMode,
        activeWaypoint: wp,
        onSelectDestination: selectDest,
        onClearDestination: clearDest,
      } = latestPropsRef.current;

      if (tpMode) {
        let targetX = wx;
        let targetZ = wz;
        let roadName = '';
        const isBakedClick = (() => {
          if (!ov) return false;
          const m = ov.manifest;
          const ix = Math.floor((wx - m.gridOriginXZ.minX) / m.tileSize);
          const iz = Math.floor((wz - m.gridOriginXZ.minZ) / m.tileSize);
          return bakedTileSet.has(`${ix}_${iz}`);
        })();
        if (ov?.graph && isBakedClick) {
          const snapped = snapToNearestGraphRoad(ov.graph, wx, wz, 650, hasFloorAtWorldXZ);
          if (snapped) {
            targetX = snapped.x;
            targetZ = snapped.z;
            roadName = snapped.roadName;
          }
        }
        const ll = valleXZToLatLng(targetX, targetZ, orig);
        const zoneLabel = ov
          ? resolveValleZoneNameAtXZ(targetX, targetZ, ov.manifest) ?? 'Punto en el Valle'
          : 'Punto en el Valle';
        const label = roadName ? `${roadName} · ${zoneLabel}` : zoneLabel;
        const hasFloor = hasFloorAtWorldXZ(targetX, targetZ);
        setPendingTeleport({
          lat: ll.lat,
          lng: ll.lng,
          label,
          roadName: roadName || undefined,
          worldX: targetX,
          worldZ: targetZ,
          hasFloor,
        });
        triggerPinPulse(targetX, targetZ, hasFloor ? '#22d3ee' : '#f43f5e');
        syncReadout(true, targetX, targetZ);
        scheduleDraw();
        return;
      }

      if (allowToggleClear && wp) {
        const wpXZ = valleLatLngToXZ(wp.lat, wp.lng, orig);
        if (Math.hypot(wpXZ.x - wx, wpXZ.z - wz) * viewRef.current.pxPerM <= 24) {
          clearDest();
          triggerPinPulse(wpXZ.x, wpXZ.z, '#f43f5e');
          syncReadout(true, wx, wz);
          return;
        }
      }

      const ll = valleXZToLatLng(wx, wz, orig);
      const label = ov
        ? resolveValleZoneNameAtXZ(wx, wz, ov.manifest) ?? 'Punto en el Valle'
        : 'Punto en el Valle';
      selectDest(ll, label);
      triggerPinPulse(wx, wz, '#a855f7');
      syncReadout(true, wx, wz);
    },
    [hasFloorAtWorldXZ, scheduleDraw, syncReadout, triggerPinPulse]
  );

  const selectRegion = useCallback(
    (regionId: string, setAsDestination: boolean) => {
      const idx = ABURRA_REGIONS.findIndex((r) => r.id === regionId);
      if (idx < 0) return;
      const reg = ABURRA_REGIONS[idx];
      selectedRegionIdxRef.current = idx;
      setSelectedRegionId(reg.id);

      const ov = latestPropsRef.current.overview;
      let targetLat: number | null = null;
      let targetLng: number | null = null;

      if (reg.teletransporte) {
        targetLat = reg.teletransporte.lat;
        targetLng = reg.teletransporte.lng;
      } else if (ov) {
        const mReg = ov.manifest.regions.find((r) => r.id === reg.id);
        if (mReg && mReg.tiles.length > 0) {
          let sx = 0;
          let sz = 0;
          for (let t = 0; t < mReg.tiles.length; t++) {
            const key = mReg.tiles[t];
            const sep = key.indexOf('_');
            const ix = Number(key.slice(0, sep));
            const iz = Number(key.slice(sep + 1));
            sx += ov.manifest.gridOriginXZ.minX + (ix + 0.5) * ov.manifest.tileSize;
            sz += ov.manifest.gridOriginXZ.minZ + (iz + 0.5) * ov.manifest.tileSize;
          }
          const ll = valleXZToLatLng(sx / mReg.tiles.length, sz / mReg.tiles.length, ov.manifest.origin);
          targetLat = ll.lat;
          targetLng = ll.lng;
        }
      }

      if (targetLat !== null && targetLng !== null) {
        focusOnLatLng(targetLat, targetLng, 0.42);
        const xz = valleLatLngToXZ(targetLat, targetLng, latestPropsRef.current.origin);
        if (latestPropsRef.current.isTeleportMode && setAsDestination) {
          let targetX = xz.x;
          let targetZ = xz.z;
          let roadName = '';
          const isBakedTarget = (() => {
            if (!ov) return false;
            const m = ov.manifest;
            const ix = Math.floor((xz.x - m.gridOriginXZ.minX) / m.tileSize);
            const iz = Math.floor((xz.z - m.gridOriginXZ.minZ) / m.tileSize);
            return bakedTileSet.has(`${ix}_${iz}`);
          })();
          if (ov?.graph && isBakedTarget) {
            const snapped = snapToNearestGraphRoad(ov.graph, xz.x, xz.z, 650, hasFloorAtWorldXZ);
            if (snapped) {
              targetX = snapped.x;
              targetZ = snapped.z;
              roadName = snapped.roadName;
            }
          }
          const snappedLL = valleXZToLatLng(targetX, targetZ, latestPropsRef.current.origin);
          const hasFloor = hasFloorAtWorldXZ(targetX, targetZ);
          setPendingTeleport({
            lat: snappedLL.lat,
            lng: snappedLL.lng,
            label: roadName ? `${roadName} · ${reg.nombre}` : reg.nombre,
            roadName: roadName || undefined,
            worldX: targetX,
            worldZ: targetZ,
            hasFloor,
          });
          setGpFocusArea('map');
          clearGamepadMenuFocus();
          triggerPinPulse(targetX, targetZ, hasFloor ? '#22d3ee' : '#f43f5e');
          scheduleDraw();
        } else if (setAsDestination && reg.integrada !== null && reg.teletransporte) {
          latestPropsRef.current.onSelectDestination(reg.teletransporte, reg.nombre);
          triggerPinPulse(xz.x, xz.z, '#a855f7');
        } else {
          triggerPinPulse(xz.x, xz.z, '#f59e0b');
        }
      }
    },
    [focusOnLatLng, hasFloorAtWorldXZ, scheduleDraw, triggerPinPulse]
  );

  // Load cached manifest + road graph once when opened
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadValleOverviewData().then((data) => {
      if (!cancelled && data) {
        setOverview(data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Set initial camera & reset focus mode when modal opens
  useEffect(() => {
    if (!open) {
      initializedViewRef.current = false;
      clearGamepadMenuFocus();
      if (drawRafRef.current !== null) {
        cancelAnimationFrame(drawRafRef.current);
        drawRafRef.current = null;
      }
      return;
    }
    setGpFocusArea('map');
    clearGamepadMenuFocus();
    if (!overview || initializedViewRef.current) return;
    initializedViewRef.current = true;
    const playerXZ = valleLatLngToXZ(playerPos.lat, playerPos.lng, overview.manifest.origin);
    const inValley =
      playerXZ.x >= overview.minX &&
      playerXZ.x <= overview.maxX &&
      playerXZ.z >= overview.minZ &&
      playerXZ.z <= overview.maxZ;
    const distFromCenter = Math.hypot(playerXZ.x, playerXZ.z);
    if (inValley && distFromCenter > 500) {
      viewRef.current = {
        cx: playerXZ.x,
        cz: playerXZ.z,
        pxPerM: 0.42,
      };
      syncReadout(true);
      scheduleDraw();
    } else {
      fitFullValley();
    }
  }, [open, overview, playerPos.lat, playerPos.lng, fitFullValley, syncReadout, scheduleDraw]);

  // Keyboard shortcuts (safe when typing inside the search input)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const inInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      );
      if (inInput) {
        if (ev.code === 'Escape') {
          ev.preventDefault();
          (target as HTMLInputElement).blur();
        }
        return;
      }
      if (ev.code === 'Escape') {
        ev.preventDefault();
        if (pendingTeleportRef.current) {
          setPendingTeleport(null);
          scheduleDraw();
        } else {
          onClose();
        }
      } else if (ev.code === 'Enter' && pendingTeleportRef.current) {
        ev.preventDefault();
        confirmPendingTeleport();
      } else if (ev.code === 'KeyM' || ev.code === 'KeyG') {
        ev.preventDefault();
        onClose();
      } else if (ev.code === 'Equal' || ev.code === 'NumpadAdd') {
        ev.preventDefault();
        adjustZoom(1.3);
      } else if (ev.code === 'Minus' || ev.code === 'NumpadSubtract') {
        ev.preventDefault();
        adjustZoom(0.76);
      } else if (ev.code === 'KeyC') {
        focusOnLatLng(playerPos.lat, playerPos.lng, 0.72);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, adjustZoom, focusOnLatLng, playerPos.lat, playerPos.lng, confirmPendingTeleport, scheduleDraw]);

  // Clear gamepad menu focus if switching back to mouse drag/click
  useEffect(() => {
    if (!open) return;
    const onPointer = () => {
      if (gpFocusAreaRef.current === 'menu') {
        setGpFocusArea('map');
        clearGamepadMenuFocus();
      }
    };
    const canvas = canvasRef.current;
    canvas?.addEventListener('pointerdown', onPointer, { passive: true });
    return () => canvas?.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // Full Gamepad Control Listener (in-game & title screen)
  useEffect(() => {
    if (!open) return;
    const onGpMapControl = (e: Event) => {
      const detail = (e as CustomEvent<GpMapControlDetail>).detail;
      if (!detail) return;
      const { ev, panX, panY, zoomDelta, l3, r3, dt } = detail;

      if (ev.start) {
        latestPropsRef.current.onClose();
        return;
      }

      // B / ○ / equivalent accepts the pending teleport when the pop-up is open; otherwise closes map
      if (ev.back) {
        if (latestPropsRef.current.isTeleportMode && pendingTeleportRef.current) {
          if (pendingTeleportRef.current.hasFloor) {
            confirmPendingTeleport();
          } else {
            setPendingTeleport(null);
            scheduleDraw();
          }
        } else {
          latestPropsRef.current.onClose();
        }
        return;
      }

      // L3 -> Fit full valley; R3 -> Center on player with street zoom
      if (l3) {
        setGpFocusArea('map');
        clearGamepadMenuFocus();
        fitFullValley();
        return;
      }
      if (r3) {
        setGpFocusArea('map');
        clearGamepadMenuFocus();
        focusOnLatLng(
          latestPropsRef.current.playerPos.lat,
          latestPropsRef.current.playerPos.lng,
          0.72
        );
        return;
      }

      // Y / △ -> Center on player
      if (ev.altY) {
        setGpFocusArea('map');
        clearGamepadMenuFocus();
        focusOnLatLng(
          latestPropsRef.current.playerPos.lat,
          latestPropsRef.current.playerPos.lng,
          Math.max(0.55, viewRef.current.pxPerM)
        );
        return;
      }

      // X / □ -> Cancel teleport pop-up if open, else clear GPS or toggle buildings
      if (ev.altX) {
        if (latestPropsRef.current.isTeleportMode && pendingTeleportRef.current) {
          setPendingTeleport(null);
          scheduleDraw();
          return;
        }
        const wp = latestPropsRef.current.activeWaypoint;
        if (wp) {
          const wpXZ = valleLatLngToXZ(wp.lat, wp.lng, latestPropsRef.current.origin);
          latestPropsRef.current.onClearDestination();
          triggerPinPulse(wpXZ.x, wpXZ.z, '#f43f5e');
          syncReadout(true);
        } else {
          setShowBuildings((v) => !v);
        }
        return;
      }

      // LB / RB -> Cycle through integrated Valle de Aburrá regions
      if (ev.lb || ev.rb) {
        const count = ABURRA_REGIONS.length;
        if (count > 0) {
          const step = ev.rb ? 1 : -1;
          const nextIdx =
            selectedRegionIdxRef.current < 0
              ? step > 0
                ? 0
                : count - 1
              : (selectedRegionIdxRef.current + step + count) % count;
          selectRegion(ABURRA_REGIONS[nextIdx].id, false);
          setGpFocusArea('map');
          clearGamepadMenuFocus();
          const btn = sidebarRef.current?.querySelector<HTMLElement>(
            `[data-region-id="${ABURRA_REGIONS[nextIdx].id}"]`
          );
          btn?.scrollIntoView({ block: 'nearest' });
        }
        return;
      }

      // Smooth Right-Stick / Trigger Zoom (anchored at screen center reticle)
      let camMoved = false;
      if (Math.abs(zoomDelta) > 0.02) {
        const clampedZoom = Math.max(-2, Math.min(2, zoomDelta));
        const factor = Math.exp(clampedZoom * 1.75 * dt);
        viewRef.current.pxPerM = Math.max(
          MIN_PX_PER_M,
          Math.min(MAX_PX_PER_M, viewRef.current.pxPerM * factor)
        );
        camMoved = true;
      }

      // Smooth Left-Stick Panning (zoom-scaled speed in world meters)
      if (Math.abs(panX) > 0.02 || Math.abs(panY) > 0.02) {
        const panSpeedPxPerSec = 520;
        const speedM = panSpeedPxPerSec / Math.max(MIN_PX_PER_M, viewRef.current.pxPerM);
        const clamped = clampCamera(
          viewRef.current.cx + panX * speedM * dt,
          viewRef.current.cz + panY * speedM * dt
        );
        viewRef.current.cx = clamped.cx;
        viewRef.current.cz = clamped.cz;
        camMoved = true;
        if (gpFocusAreaRef.current !== 'map') {
          setGpFocusArea('map');
          clearGamepadMenuFocus();
        }
      }

      if (camMoved) {
        syncReadout(false);
        scheduleDraw();
      }

      // D-Pad navigates the minimalist left menu cleanly
      if (ev.dir) {
        if (!sidebarOpenRef.current) {
          setSidebarOpen(true);
          setGpFocusArea('menu');
          requestAnimationFrame(() => {
            if (sidebarRef.current) ensureDefaultGamepadFocus(sidebarRef.current);
          });
          return;
        }
        const container = sidebarRef.current;
        if (!container) return;

        if (gpFocusAreaRef.current === 'map') {
          setGpFocusArea('menu');
          ensureDefaultGamepadFocus(container);
          scheduleDraw();
          return;
        }

        const prevFocused = container.querySelector<HTMLElement>('[data-gp-focused="true"]');
        applyGamepadMenuEventToDom(container, ev);
        const nextFocused = container.querySelector<HTMLElement>('[data-gp-focused="true"]');

        // Pressing D-Pad Right at the right edge of the left menu returns seamlessly to map cursor mode
        if (ev.dir === 'right' && prevFocused && prevFocused === nextFocused) {
          setGpFocusArea('map');
          clearGamepadMenuFocus();
          scheduleDraw();
        }
        return;
      }

      // A / ✕ confirms focused menu item OR (re)marks point snapped to nearest road at reticle
      if (ev.confirm) {
        const container = sidebarRef.current;
        const hasFocused =
          gpFocusAreaRef.current === 'menu' &&
          container?.querySelector('[data-gp-focused="true"]');
        if (hasFocused && container) {
          applyGamepadMenuEventToDom(container, ev);
        } else {
          toggleOrMarkAtWorldXZ(viewRef.current.cx, viewRef.current.cz, true);
        }
      }
    };

    window.addEventListener('caldas:gp-map-control', onGpMapControl);
    return () => window.removeEventListener('caldas:gp-map-control', onGpMapControl);
  }, [
    open,
    clampCamera,
    fitFullValley,
    focusOnLatLng,
    scheduleDraw,
    selectRegion,
    syncReadout,
    toggleOrMarkAtWorldXZ,
    triggerPinPulse,
  ]);

  // Main tactical Canvas2D drawing implementation
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let cancelled = false;

    const scheduleVisibleTileFetches = (ids: string[]) => {
      if (ids.length === 0) return;
      let started = false;
      for (let i = 0; i < ids.length; i++) {
        if (activeFetchesRef.current >= MAX_CONCURRENT_TILE_FETCHES) break;
        const id = ids[i];
        if (requestedIdsRef.current.has(id)) continue;
        requestedIdsRef.current.add(id);
        activeFetchesRef.current++;
        started = true;
        requestValleTile(id).finally(() => {
          activeFetchesRef.current = Math.max(0, activeFetchesRef.current - 1);
          requestedIdsRef.current.delete(id);
          if (!cancelled) {
            setLoadingTiles(activeFetchesRef.current > 0);
            syncReadout(true);
            scheduleDraw();
          }
        });
      }
      if (started && !cancelled) {
        setLoadingTiles(true);
      }
    };

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW < 20 || cssH < 20) return;

      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const {
        overview: ov,
        origin: orig,
        playerPos: pPos,
        playerHeading: pHead,
        activeWaypoint: wp,
        showLabels: labelsOn,
        showBuildings: buildingsOn,
        gamepadConnected: gpOn,
      } = latestPropsRef.current;

      const { cx, cz, pxPerM } = viewRef.current;
      const halfW = cssW * 0.5;
      const halfH = cssH * 0.5;
      const viewMinX = cx - halfW / pxPerM;
      const viewMaxX = cx + halfW / pxPerM;
      const viewMinZ = cz - halfH / pxPerM;
      const viewMaxZ = cz + halfH / pxPerM;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Dark slate backdrop
      ctx.fillStyle = '#111720';
      ctx.fillRect(0, 0, cssW, cssH);

      // Subtle grid aligned to valley coordinates
      const gridStep = pxPerM >= 0.4 ? 500 : pxPerM >= 0.12 ? 1000 : 2000;
      const gx0 = Math.floor(viewMinX / gridStep) * gridStep;
      const gz0 = Math.floor(viewMinZ / gridStep) * gridStep;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = gx0; gx <= viewMaxX; gx += gridStep) {
        const sx = halfW + (gx - cx) * pxPerM;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cssH);
      }
      for (let gz = gz0; gz <= viewMaxZ; gz += gridStep) {
        const sy = halfH + (gz - cz) * pxPerM;
        ctx.moveTo(0, sy);
        ctx.lineTo(cssW, sy);
      }
      ctx.stroke();

      const visibleDetailTiles: TileData[] = [];
      const visibleDetailIds: string[] = [];
      const missingTileIds: Array<{ id: string; distSq: number }> = [];
      let needsAnotherFrame = false;

      if (ov) {
        const { manifest } = ov;
        const tileSize = manifest.tileSize;
        const gridMinX = manifest.gridOriginXZ.minX;
        const gridMinZ = manifest.gridOriginXZ.minZ;

        // 2. Single O(1) drawImage from pre-baked valley overview bitmap (coverage + density + 633k roads)
        const bakedOverview = getOrBakeOverviewBitmap(ov);
        ctx.drawImage(
          bakedOverview.canvas,
          halfW + (bakedOverview.minX - cx) * pxPerM,
          halfH + (bakedOverview.minZ - cz) * pxPerM,
          bakedOverview.worldW * pxPerM,
          bakedOverview.worldH * pxPerM
        );

        // 3. Detailed streamed tiles (cached 256px bitmaps at zone zoom, batched live vectors at street zoom)
        if (pxPerM >= DETAIL_TILE_MIN_PX_PER_M) {
          const ix0 = Math.max(0, Math.floor((viewMinX - gridMinX) / tileSize));
          const ix1 = Math.min(manifest.cols - 1, Math.floor((viewMaxX - gridMinX) / tileSize));
          const iz0 = Math.max(0, Math.floor((viewMinZ - gridMinZ) / tileSize));
          const iz1 = Math.min(manifest.rows - 1, Math.floor((viewMaxZ - gridMinZ) / tileSize));
          const tileWpx = tileSize * pxPerM;
          const useVectors = pxPerM >= VECTOR_TILE_MIN_PX_PER_M;
          let rasterizedThisFrame = 0;

          for (let iz = iz0; iz <= iz1; iz++) {
            const z0 = gridMinZ + iz * tileSize;
            const sy = halfH + (z0 - cz) * pxPerM;
            for (let ix = ix0; ix <= ix1; ix++) {
              const id = `${ix}_${iz}`;
              const x0 = gridMinX + ix * tileSize;
              const sx = halfW + (x0 - cx) * pxPerM;

              const cached = getCachedValleTile(id);
              if (!cached) {
                const dx = x0 + tileSize * 0.5 - cx;
                const dz = z0 + tileSize * 0.5 - cz;
                missingTileIds.push({ id, distSq: dx * dx + dz * dz });
                continue;
              }

              visibleDetailTiles.push(cached);
              visibleDetailIds.push(id);

              if (useVectors) {
                drawTileVectorsBatched(
                  ctx,
                  cached,
                  tileSize,
                  cx,
                  cz,
                  pxPerM,
                  halfW,
                  halfH,
                  buildingsOn,
                  true
                );
              } else {
                let bmp = getCachedTileBitmap(id, buildingsOn);
                if (!bmp && rasterizedThisFrame < MAX_RASTERIZED_TILES_PER_FRAME) {
                  bmp = rasterizeTileBitmap(id, cached, tileSize, buildingsOn);
                  rasterizedThisFrame++;
                }
                if (bmp) {
                  ctx.drawImage(bmp, sx, sy, tileWpx + 0.6, tileWpx + 0.6);
                } else {
                  needsAnotherFrame = true;
                }
              }
            }
          }

          if (missingTileIds.length > 0 && missingTileIds.length <= MAX_VISIBLE_DETAIL_TILES) {
            missingTileIds.sort((a, b) => a.distSq - b.distSq);
            scheduleVisibleTileFetches(missingTileIds.map((m) => m.id));
          }
        }

        // Active GPS route line
        if (wp && wp.routePath.length >= 2) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          for (let i = 0; i < wp.routePath.length; i++) {
            const pt = valleLatLngToXZ(wp.routePath[i].lat, wp.routePath[i].lng, manifest.origin);
            const sx = halfW + (pt.x - cx) * pxPerM;
            const sy = halfH + (pt.z - cz) * pxPerM;
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.strokeStyle = 'rgba(59, 7, 100, 0.85)';
          ctx.lineWidth = 7.5;
          ctx.stroke();
          ctx.strokeStyle = '#a855f7';
          ctx.lineWidth = 3.5;
          ctx.stroke();
          ctx.restore();
        }

        // Collision-free zone labels (memoized per visible tile set + cached text widths)
        if (labelsOn) {
          const candidates: ZoneLabelPoint[] = [];
          if (pxPerM < 0.24) {
            for (let i = 0; i < regionLabels.length; i++) {
              candidates.push(regionLabels[i]);
            }
          }
          if (visibleDetailTiles.length > 0 && pxPerM >= DETAIL_TILE_MIN_PX_PER_M) {
            const zoneLabels = getCachedVisibleZoneLabels(
              visibleDetailIds,
              visibleDetailTiles,
              manifest,
              pxPerM >= 0.42
            );
            for (let i = 0; i < zoneLabels.length; i++) {
              candidates.push(zoneLabels[i]);
            }
          }
          if (pxPerM < 0.24 && visibleDetailTiles.length > 0) {
            candidates.sort((a, b) => b.priority - a.priority);
          }

          const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          const regionFont =
            pxPerM < 0.06
              ? '800 11px "Barlow Condensed", system-ui, sans-serif'
              : '800 12.5px "Barlow Condensed", system-ui, sans-serif';
          let lastFont = '';

          for (let i = 0; i < candidates.length; i++) {
            const lbl = candidates[i];
            const sx = halfW + (lbl.x - cx) * pxPerM;
            const sy = halfH + (lbl.z - cz) * pxPerM;
            if (sx < -60 || sx > cssW + 60 || sy < -20 || sy > cssH + 20) continue;

            const font =
              lbl.kind === 'region'
                ? regionFont
                : lbl.kind === 'barrio'
                ? '700 11px system-ui, sans-serif'
                : lbl.kind === 'municipality'
                ? '800 11.5px "Barlow Condensed", system-ui, sans-serif'
                : lbl.kind === 'metro'
                ? '700 10.5px system-ui, sans-serif'
                : '600 10px system-ui, sans-serif';

            if (font !== lastFont) {
              ctx.font = font;
              lastFont = font;
            }

            const w = getCachedTextWidth(ctx, font, lbl.text) + 10;
            const h = lbl.kind === 'region' || lbl.kind === 'municipality' ? 18 : 15;
            const box = { x0: sx - w * 0.5, y0: sy - h * 0.5, x1: sx + w * 0.5, y1: sy + h * 0.5 };
            let overlaps = false;
            for (let k = 0; k < placed.length; k++) {
              const o = placed[k];
              if (box.x0 < o.x1 && box.x1 > o.x0 && box.y0 < o.y1 && box.y1 > o.y0) {
                overlaps = true;
                break;
              }
            }
            if (overlaps) continue;
            placed.push(box);

            if (lbl.kind === 'region') {
              ctx.beginPath();
              ctx.arc(sx, sy - 11, 3.0, 0, Math.PI * 2);
              ctx.fillStyle = lbl.integrated ? '#f59e0b' : '#64748b';
              ctx.fill();
              ctx.strokeStyle = '#090d14';
              ctx.lineWidth = 1.4;
              ctx.stroke();
            } else if (lbl.kind === 'metro') {
              ctx.beginPath();
              ctx.arc(sx, sy - 10, 3.2, 0, Math.PI * 2);
              ctx.fillStyle = '#22c55e';
              ctx.fill();
              ctx.strokeStyle = '#090d14';
              ctx.lineWidth = 1.4;
              ctx.stroke();
            }

            ctx.lineJoin = 'round';
            ctx.lineWidth = lbl.kind === 'region' ? 3.8 : 3.2;
            ctx.strokeStyle = 'rgba(9, 13, 20, 0.94)';
            ctx.strokeText(lbl.text, sx, sy);

            if (lbl.kind === 'region') {
              ctx.fillStyle = lbl.integrated ? '#fef3c7' : '#94a3b8';
            } else if (lbl.kind === 'barrio') {
              ctx.fillStyle = '#e2e8f0';
            } else if (lbl.kind === 'municipality') {
              ctx.fillStyle = '#fcd34d';
            } else if (lbl.kind === 'metro') {
              ctx.fillStyle = '#86efac';
            } else {
              ctx.fillStyle = '#cbd5e1';
            }
            ctx.fillText(lbl.text, sx, sy);
          }
        }
      }

      if (needsAnotherFrame && !cancelled) {
        scheduleDraw();
      }

      // Confirmation pulse ring when marking/clearing a destination
      if (pulseRef.current) {
        const elapsed = performance.now() - pulseRef.current.startedAt;
        const p = Math.min(1, Math.max(0, elapsed / PULSE_DURATION_MS));
        const px = halfW + (pulseRef.current.x - cx) * pxPerM;
        const py = halfH + (pulseRef.current.z - cz) * pxPerM;
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 8 + p * 34, 0, Math.PI * 2);
        ctx.strokeStyle = pulseRef.current.color;
        ctx.globalAlpha = 1 - p;
        ctx.lineWidth = 2.4 * (1 - p * 0.5);
        ctx.stroke();
        ctx.restore();
      }

      // Active GPS waypoint pin
      if (wp) {
        const wpXZ = valleLatLngToXZ(wp.lat, wp.lng, orig);
        const wx = halfW + (wpXZ.x - cx) * pxPerM;
        const wy = halfH + (wpXZ.z - cz) * pxPerM;
        ctx.beginPath();
        ctx.arc(wx, wy, 13, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(168, 85, 247, 0.18)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(wx, wy, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#a855f7';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }

      // Pending teleport pin + anchored floating pop-up position
      const tp = pendingTeleportRef.current;
      if (tp && latestPropsRef.current.isTeleportMode) {
        const tx = halfW + (tp.worldX - cx) * pxPerM;
        const ty = halfH + (tp.worldZ - cz) * pxPerM;
        ctx.save();
        ctx.beginPath();
        ctx.arc(tx, ty, 16, 0, Math.PI * 2);
        ctx.fillStyle = tp.hasFloor
          ? 'rgba(34, 211, 238, 0.16)'
          : 'rgba(244, 63, 94, 0.18)';
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = tp.hasFloor
          ? 'rgba(34, 211, 238, 0.85)'
          : 'rgba(244, 63, 94, 0.9)';
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(tx, ty, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = tp.hasFloor ? '#06b6d4' : '#f43f5e';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = tp.hasFloor ? '#ecfeff' : '#fff1f2';
        ctx.stroke();
        ctx.restore();

        if (tpPopupRef.current) {
          const popupW = 248;
          const popupH = 98;
          const pad = 14;
          const clampedX = Math.max(
            popupW * 0.5 + pad,
            Math.min(cssW - popupW * 0.5 - pad, tx)
          );
          const placeAbove = ty > popupH + 28;
          const clampedY = Math.max(
            pad + (placeAbove ? popupH : 0),
            Math.min(cssH - (placeAbove ? 18 : popupH + 18), placeAbove ? ty - 22 : ty + 24)
          );
          tpPopupRef.current.style.left = `${clampedX}px`;
          tpPopupRef.current.style.top = `${placeAbove ? clampedY - popupH : clampedY}px`;
        }
      }

      // Player navigation arrow
      const pXZ = valleLatLngToXZ(pPos.lat, pPos.lng, orig);
      const pSx = halfW + (pXZ.x - cx) * pxPerM;
      const pSy = halfH + (pXZ.z - cz) * pxPerM;
      ctx.save();
      ctx.translate(pSx, pSy);
      ctx.rotate(pHead);
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(-6.5, -6.2);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-6.5, 6.2);
      ctx.closePath();
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#090d14';
      ctx.stroke();
      ctx.restore();

      // Subtle center targeting reticle (prominent when controller drives map)
      if (gpOn) {
        const active = gpFocusAreaRef.current === 'map';
        ctx.save();
        ctx.strokeStyle = active ? 'rgba(251, 191, 36, 0.92)' : 'rgba(251, 191, 36, 0.35)';
        ctx.lineWidth = active ? 1.6 : 1.1;
        const gap = 7;
        const len = 15;
        ctx.beginPath();
        ctx.moveTo(halfW - len, halfH);
        ctx.lineTo(halfW - gap, halfH);
        ctx.moveTo(halfW + gap, halfH);
        ctx.lineTo(halfW + len, halfH);
        ctx.moveTo(halfW, halfH - len);
        ctx.lineTo(halfW, halfH - gap);
        ctx.moveTo(halfW, halfH + gap);
        ctx.lineTo(halfW, halfH + len);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(halfW, halfH, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#fbbf24' : 'rgba(251, 191, 36, 0.45)';
        ctx.fill();
        ctx.restore();
      }

      // Minimal North badge at top-center
      ctx.beginPath();
      ctx.arc(halfW, 18, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(9, 13, 20, 0.78)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 9.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', halfW, 18.5);

      // Minimal Scale bar bottom-left of canvas
      const barMeters =
        pxPerM >= 1.2
          ? 100
          : pxPerM >= 0.45
          ? 200
          : pxPerM >= 0.18
          ? 500
          : pxPerM >= 0.08
          ? 1000
          : pxPerM >= 0.035
          ? 2000
          : 5000;
      const barLabel = barMeters >= 1000 ? `${barMeters / 1000} km` : `${barMeters} m`;
      const barPx = barMeters * pxPerM;
      ctx.fillStyle = 'rgba(9, 13, 20, 0.72)';
      ctx.fillRect(12, cssH - 36, Math.max(76, barPx + 18), 24);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(20, cssH - 18);
      ctx.lineTo(20 + barPx, cssH - 18);
      ctx.stroke();
      ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(barLabel, 20, cssH - 22);

      ctx.restore();
    };

    drawFnRef.current = draw;
    draw();
    window.addEventListener('resize', draw);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', draw);
      if (drawFnRef.current === draw) drawFnRef.current = null;
    };
  }, [open, regionLabels, scheduleDraw, syncReadout]);

  // Repaint cleanly when state/props affecting overlays or layers change
  useEffect(() => {
    if (!open) return;
    scheduleDraw();
  }, [
    open,
    overview,
    isTeleportMode,
    pendingTeleport,
    playerPos,
    playerHeading,
    activeWaypoint,
    showLabels,
    showBuildings,
    gamepadConnected,
    gpFocusArea,
    sidebarOpen,
    scheduleDraw,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origCx: viewRef.current.cx,
      origCz: viewRef.current.cz,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
      const clamped = clampCamera(
        dragRef.current.origCx - dx / viewRef.current.pxPerM,
        dragRef.current.origCz - dy / viewRef.current.pxPerM
      );
      viewRef.current.cx = clamped.cx;
      viewRef.current.cz = clamped.cz;
      syncReadout(false);
      scheduleDraw();
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const wx = viewRef.current.cx + (sx - rect.width * 0.5) / viewRef.current.pxPerM;
    const wz = viewRef.current.cz + (sy - rect.height * 0.5) / viewRef.current.pxPerM;
    syncReadout(false, wx, wz);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasDrag = dragRef.current.moved;
    dragRef.current.active = false;
    if (wasDrag) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const wx = viewRef.current.cx + (sx - rect.width * 0.5) / viewRef.current.pxPerM;
    const wz = viewRef.current.cz + (sy - rect.height * 0.5) / viewRef.current.pxPerM;
    toggleOrMarkAtWorldXZ(wx, wz, true);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    adjustZoom(e.deltaY < 0 ? 1.24 : 0.8, e.clientX - rect.left, e.clientY - rect.top);
  };

  if (!open) return null;

  const gpHints = gamepadConnected ? getGamepadMenuHints(gamepadProfile) : null;
  const ltLabel = getGamepadInputLabel('lt', gamepadProfile);
  const rtLabel = getGamepadInputLabel('rt', gamepadProfile);

  return (
    <div
      ref={rootRef}
      data-gp-menu="valle-map"
      className="fixed inset-0 z-[90] flex flex-col text-[#f4f1ea] select-none bg-[#090d14]"
      role="dialog"
      aria-label="Mapa del Valle de Aburrá 1:1"
    >
      {/* MINIMAL SLIM HEADER */}
      <header className="h-11 shrink-0 flex items-center justify-between gap-3 px-4 border-b border-white/[0.08] bg-[#0a0f17]">
        <div className="flex items-center gap-2 min-w-0">
          <Compass className={`w-4 h-4 shrink-0 ${isTeleportMode ? 'text-cyan-400' : 'text-amber-400'}`} />
          <h2 className="font-display text-base font-bold tracking-widest uppercase leading-none truncate">
            Valle de Aburrá
          </h2>
          {isTeleportMode ? (
            <span className="text-[10px] font-mono-num uppercase tracking-wider text-cyan-200 bg-cyan-500/20 border border-cyan-400/50 px-1.5 py-0.5 rounded-[2px] shrink-0">
              Teletransporte · Dev
            </span>
          ) : (
            <span className="text-[10px] font-mono-num text-slate-400 border border-white/10 px-1.5 py-0.5 rounded-[2px] shrink-0">
              1:1 · {readout.zoomLabel}
            </span>
          )}
          {loadingTiles && (
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" aria-label="Cargando detalle" />
          )}
        </div>

        <button
          type="button"
          data-gp-skip="true"
          onClick={onClose}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] text-[11px] font-semibold uppercase tracking-wider text-slate-300 hover:text-white hover:bg-white/[0.06] border border-white/10 cursor-pointer transition-colors shrink-0"
          aria-label="Cerrar mapa"
        >
          {gpHints ? (
            <span className="font-mono-num text-[10px] text-amber-300">{gpHints.back}</span>
          ) : (
            <X className="w-3.5 h-3.5" />
          )}
          <span>Volver</span>
        </button>
      </header>

      {/* BODY: MINIMALIST LEFT MENU + FULL-BLEED CANVAS */}
      <div className="flex-1 flex flex-col-reverse md:flex-row min-h-0 relative">
        {/* LEFT MINIMALIST MENU */}
        {sidebarOpen && (
          <aside
            ref={sidebarRef}
            aria-label="Menú del mapa"
            className="w-full md:w-[260px] max-h-[40vh] md:max-h-none shrink-0 bg-[#0a0f17]/95 border-t md:border-t-0 md:border-r border-white/[0.08] flex flex-col min-h-0 z-10"
          >
            {/* Active GPS compact readout */}
            {activeWaypoint && (
              <div className="px-3.5 py-2.5 border-b border-white/[0.07] bg-purple-500/[0.08] flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2">
                  <Navigation className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-purple-200 truncate">
                      {activeWaypoint.label}
                    </div>
                    <div className="text-[10px] font-mono-num text-purple-300/80">
                      {formatDistanceCompact(haversineMeters(playerPos, activeWaypoint))}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClearDestination();
                    syncReadout(true);
                  }}
                  className="text-[10px] uppercase tracking-wider text-slate-300 hover:text-white px-2 py-1 rounded-[2px] border border-white/10 hover:bg-white/[0.06] cursor-pointer shrink-0 transition-colors"
                  aria-label="Quitar ruta GPS"
                >
                  Quitar
                </button>
              </div>
            )}

            {/* Quick view actions bar */}
            <div className="px-3 pt-3 pb-2 flex items-center gap-1">
              <button
                type="button"
                onClick={() => adjustZoom(1.35)}
                className="flex-1 h-8 rounded-[2px] text-slate-300 hover:text-white hover:bg-white/[0.06] border border-white/[0.07] flex items-center justify-center cursor-pointer transition-colors"
                aria-label="Acercar mapa"
                title="Acercar (+)"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => adjustZoom(0.74)}
                className="flex-1 h-8 rounded-[2px] text-slate-300 hover:text-white hover:bg-white/[0.06] border border-white/[0.07] flex items-center justify-center cursor-pointer transition-colors"
                aria-label="Alejar mapa"
                title="Alejar (−)"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => focusOnLatLng(playerPos.lat, playerPos.lng, 0.72)}
                className="flex-1 h-8 rounded-[2px] text-amber-300 hover:bg-amber-400/10 border border-white/[0.07] flex items-center justify-center cursor-pointer transition-colors"
                aria-label="Centrar en mi posición"
                title="Mi ubicación (C)"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={fitFullValley}
                className="flex-1 h-8 rounded-[2px] text-slate-300 hover:text-white hover:bg-white/[0.06] border border-white/[0.07] flex items-center justify-center cursor-pointer transition-colors"
                aria-label="Ver todo el Valle"
                title="Todo el Valle"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Minimal layer toggles */}
            <div className="px-3 pb-2.5 flex items-center gap-1 border-b border-white/[0.07]">
              <button
                type="button"
                onClick={() => setShowLabels((v) => !v)}
                className={`flex-1 py-1.5 px-2 rounded-[2px] text-[11px] font-medium flex items-center justify-center gap-1.5 border cursor-pointer transition-colors ${
                  showLabels
                    ? 'border-white/15 bg-white/[0.05] text-[#f4f1ea]'
                    : 'border-transparent text-slate-500 hover:text-slate-300 hover:bg-white/[0.03]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    showLabels ? 'bg-amber-400' : 'bg-slate-600'
                  }`}
                />
                Zonas
              </button>
              <button
                type="button"
                onClick={() => setShowBuildings((v) => !v)}
                className={`flex-1 py-1.5 px-2 rounded-[2px] text-[11px] font-medium flex items-center justify-center gap-1.5 border cursor-pointer transition-colors ${
                  showBuildings
                    ? 'border-white/15 bg-white/[0.05] text-[#f4f1ea]'
                    : 'border-transparent text-slate-500 hover:text-slate-300 hover:bg-white/[0.03]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    showBuildings ? 'bg-sky-400' : 'bg-slate-600'
                  }`}
                />
                Edificios
              </button>
            </div>

            {/* Minimal search */}
            <div className="px-3 py-2 border-b border-white/[0.07]">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  data-gp-skip="true"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Buscar zona o municipio…"
                  className="w-full pl-7 pr-6 py-1.5 text-[11.5px] bg-transparent text-slate-100 placeholder:text-slate-500 focus:outline-none border-b border-transparent focus:border-amber-400/50 transition-colors"
                />
                {searchText && (
                  <button
                    type="button"
                    data-gp-skip="true"
                    onClick={() => setSearchText('')}
                    className="absolute right-1.5 text-slate-500 hover:text-slate-200 cursor-pointer"
                    aria-label="Limpiar búsqueda"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Regions section header */}
            <div className="px-3.5 pt-2.5 pb-1.5 flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-slate-500 font-semibold">
              <span>Regiones</span>
              <span className="font-mono-num">
                {integratedRegions.length}/{ABURRA_REGIONS.length}
              </span>
            </div>

            {/* Minimalist regions list */}
            <div className="flex-1 overflow-y-auto valle-minimal-scroll px-1.5 pb-2">
              {filteredRegions.map((r, idx) => {
                const isIntegrated = r.integrada !== null;
                const isSelected = selectedRegionId === r.id;
                const isDefault =
                  selectedRegionId !== null ? isSelected : idx === 0;
                return (
                  <button
                    key={r.id}
                    type="button"
                    data-region-id={r.id}
                    data-gp-default={isDefault ? 'true' : undefined}
                    onClick={() => selectRegion(r.id, isTeleportMode || isIntegrated)}
                    className={`w-full text-left px-2.5 py-2 rounded-[2px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-white/[0.06] text-white'
                        : isIntegrated
                        ? 'text-slate-200 hover:bg-white/[0.04]'
                        : isTeleportMode
                        ? 'text-slate-300 hover:bg-white/[0.04]'
                        : 'text-slate-500 hover:bg-white/[0.03] hover:text-slate-300'
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          isSelected
                            ? isTeleportMode
                              ? 'bg-cyan-400'
                              : 'bg-amber-400'
                            : isIntegrated
                            ? isTeleportMode
                              ? 'bg-cyan-400/70'
                              : 'bg-amber-400/65'
                            : 'bg-slate-600'
                        }`}
                      />
                      <span className="text-[12px] font-medium truncate">
                        {shortRegionLabel(r.nombre)}
                      </span>
                    </div>
                    {(isTeleportMode || isIntegrated) && (
                      <span className={`text-[9.5px] font-mono-num uppercase tracking-wider shrink-0 ${isTeleportMode ? 'text-cyan-300/80' : 'text-slate-500'}`}>
                        {gpHints && isSelected ? gpHints.confirm : isTeleportMode ? 'TP' : 'GPS'}
                      </span>
                    )}
                  </button>
                );
              })}
              {filteredRegions.length === 0 && (
                <div className="px-3 py-4 text-[11px] text-slate-500 text-center">
                  Sin resultados
                </div>
              )}
            </div>

            {/* Quiet credits footer */}
            <div className="px-3.5 py-2 border-t border-white/[0.06] text-[9.5px] leading-snug text-slate-500/80">
              <div className="truncate">{ABURRA_CREDITS[0]}</div>
              <div className="truncate">{ABURRA_CREDITS[1]}</div>
            </div>
          </aside>
        )}

        {/* Desktop collapse handle attached to the left menu edge */}
        <button
          type="button"
          data-gp-skip="true"
          onClick={() => setSidebarOpen((v) => !v)}
          className="hidden md:flex items-center justify-center w-4 h-12 absolute top-1/2 -translate-y-1/2 z-20 rounded-r-[2px] bg-[#0a0f17]/90 hover:bg-[#151e2c] border border-l-0 border-white/[0.1] text-slate-400 hover:text-amber-300 cursor-pointer transition-all"
          style={{ left: sidebarOpen ? 260 : 0 }}
          aria-label={sidebarOpen ? 'Ocultar menú lateral' : 'Mostrar menú lateral'}
          title={sidebarOpen ? 'Ocultar menú' : 'Mostrar menú'}
        >
          {sidebarOpen ? (
            <ChevronLeft className="w-3 h-3" />
          ) : (
            <ChevronRight className="w-3 h-3" />
          )}
        </button>

        {/* MAIN TACTICAL CANVAS */}
        <div className="relative flex-1 min-h-0 bg-[#111720] overflow-hidden">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onWheel={handleWheel}
            className="w-full h-full block cursor-grab active:cursor-grabbing"
          />

          {/* Compact confirmation pop-up anchored to selected zone in teleport mode */}
          {isTeleportMode && pendingTeleport && (
            <div
              ref={tpPopupRef}
              data-testid="teleport-confirm-popup"
              data-gp-skip="true"
              className="absolute z-30 w-[248px] -translate-x-1/2 rounded-md border border-cyan-400/60 bg-[#0b111b]/95 p-2.5 shadow-[0_14px_34px_rgba(0,0,0,0.65)] backdrop-blur-sm"
              style={{ left: '50%', top: '50%' }}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div
                    className={`text-[9px] font-mono-num font-bold uppercase tracking-[0.14em] leading-none ${
                      pendingTeleport.hasFloor ? 'text-cyan-300' : 'text-rose-300'
                    }`}
                  >
                    {pendingTeleport.hasFloor
                      ? 'Teletransportar aquí · +2 m'
                      : 'Sin piso en esta zona'}
                  </div>
                  <div className="mt-1 text-[12px] font-bold text-[#f4f1ea] truncate">
                    {pendingTeleport.label}
                  </div>
                  <div className="text-[10px] font-mono-num text-slate-400">
                    {pendingTeleport.hasFloor
                      ? `${formatDistanceCompact(haversineMeters(playerPos, pendingTeleport))} · Ajustado a vía`
                      : 'Elige una zona con calles del Valle'}
                  </div>
                </div>
                <button
                  type="button"
                  data-gp-skip="true"
                  onClick={() => {
                    setPendingTeleport(null);
                    scheduleDraw();
                  }}
                  className="text-slate-400 hover:text-white p-0.5 cursor-pointer shrink-0"
                  aria-label="Cancelar teletransporte"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  data-gp-skip="true"
                  data-testid="teleport-confirm-btn"
                  disabled={!pendingTeleport.hasFloor}
                  onClick={confirmPendingTeleport}
                  className={`flex-1 py-1.5 px-2.5 rounded-[3px] text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition-colors ${
                    pendingTeleport.hasFloor
                      ? 'bg-cyan-500 hover:bg-cyan-400 text-[#041016] cursor-pointer'
                      : 'bg-white/10 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <Sparkles className="w-3 h-3 shrink-0" />
                  <span>
                    {pendingTeleport.hasFloor
                      ? gpHints
                        ? `Ir (${gpHints.back})`
                        : 'Teletransportar'
                      : 'Sin piso'}
                  </span>
                </button>
                <button
                  type="button"
                  data-gp-skip="true"
                  onClick={() => {
                    setPendingTeleport(null);
                    scheduleDraw();
                  }}
                  className="py-1.5 px-2.5 rounded-[3px] border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-semibold text-slate-200 transition-colors cursor-pointer"
                >
                  {gpHints ? gpHints.altX : 'Cancelar'}
                </button>
              </div>
            </div>
          )}

          {/* Dynamic reticle readout under center crosshair when gamepad drives map */}
          {gamepadConnected && gpFocusArea === 'map' && !(isTeleportMode && pendingTeleport) && (
            <div className="pointer-events-none absolute left-1/2 top-1/2 translate-y-6 -translate-x-1/2 px-2.5 py-1 rounded-[2px] bg-[#090d14]/82 border border-white/10 text-[10.5px] flex items-center gap-2 whitespace-nowrap shadow-lg">
              <span className="text-[#f4f1ea]/90 font-medium max-w-[210px] truncate">
                {readout.zone}
              </span>
              <span className="font-mono-num text-slate-400">
                {formatDistanceCompact(readout.distM)}
              </span>
              <span className={`text-[9.5px] font-mono-num ${isTeleportMode ? 'text-cyan-300' : 'text-amber-300'}`}>
                {gpHints?.confirm} {isTeleportMode ? 'Señalar' : readout.overPin ? 'Quitar' : 'Marcar'}
              </span>
            </div>
          )}

          {/* Hover zone readout (bottom-right) */}
          <div className="absolute bottom-3 right-3 flex flex-col items-end gap-1.5 pointer-events-none max-w-[70vw]">
            {!gamepadConnected && (
              <div className="px-2.5 py-1 rounded-[2px] bg-[#090d14]/78 border border-white/[0.08] text-[10.5px] text-slate-200 flex items-center gap-2 truncate">
                <span className="truncate max-w-[260px]">{readout.zone}</span>
                <span className="font-mono-num text-slate-400 shrink-0">
                  {formatDistanceCompact(readout.distM)}
                </span>
              </div>
            )}

            <div className="px-2.5 py-1 rounded-[2px] bg-[#090d14]/78 border border-white/[0.08] text-[10px] tracking-wide text-slate-400 whitespace-nowrap overflow-hidden text-ellipsis max-w-full">
              {gpHints ? (
                gpFocusArea === 'menu' ? (
                  <>
                    <span className="text-slate-200">D-Pad</span> Menú ·{' '}
                    <span className={isTeleportMode ? 'text-cyan-300' : 'text-amber-300'}>{gpHints.confirm}</span> Elegir ·{' '}
                    <span className="text-amber-300">L-Stick</span> Mapa ·{' '}
                    <span className="text-amber-300">{gpHints.tabPrev}/{gpHints.tabNext}</span> Región ·{' '}
                    <span className="text-amber-300">{gpHints.back}</span> Cerrar
                  </>
                ) : isTeleportMode && pendingTeleport ? (
                  <>
                    <span className="text-cyan-300">{gpHints.back}</span> Aceptar TP ·{' '}
                    <span className="text-slate-200">{gpHints.confirm}</span> Re-marcar ·{' '}
                    <span className="text-slate-200">{gpHints.altX}</span> Cancelar ·{' '}
                    <span className="text-slate-200">L-Stick</span> Mover
                  </>
                ) : (
                  <>
                    <span className="text-slate-200">L-Stick</span> Mover ·{' '}
                    <span className="text-slate-200">R-Stick / {ltLabel}-{rtLabel}</span> Zoom ·{' '}
                    <span className={isTeleportMode ? 'text-cyan-300' : 'text-amber-300'}>{gpHints.confirm}</span>{' '}
                    {isTeleportMode ? 'Señalar' : readout.overPin ? 'Quitar' : 'Marcar'} ·{' '}
                    <span className="text-amber-300">{gpHints.altY}</span> Yo ·{' '}
                    <span className="text-amber-300">{gpHints.altX}</span> {activeWaypoint ? 'Quitar GPS' : 'Edificios'} ·{' '}
                    <span className="text-amber-300">{gpHints.tabPrev}/{gpHints.tabNext}</span> Región ·{' '}
                    <span className="text-slate-200">L3</span> Valle ·{' '}
                    <span className="text-slate-200">D-Pad</span> Menú
                  </>
                )
              ) : isTeleportMode ? (
                'Clic en cualquier zona para teletransportarte · Arrastra para mover · Rueda para zoom · Esc para volver'
              ) : (
                'Arrastra para mover · Rueda para zoom · Clic para marcar GPS · M / Esc para volver'
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
