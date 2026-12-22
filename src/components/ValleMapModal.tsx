import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Crosshair,
  MapPin,
  Maximize2,
  Minus,
  Navigation,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { haversineMeters } from '../game/geo';
import type { CustomWaypoint, LatLng } from '../game/types';
import { ABURRA_CREDITS, ABURRA_REGIONS, ABURRA_VALLEY_ORIGIN } from '../world/aburraConfig';
import type { TileData } from '../world/streaming/types';
import {
  buildValleRegionLabels,
  buildVisibleZoneLabels,
  getCachedValleTile,
  loadValleOverviewData,
  requestValleTile,
  resolveValleZoneNameAtXZ,
  valleLatLngToXZ,
  valleXZToLatLng,
  type ValleOverviewData,
  type ZoneLabelPoint,
} from '../world/valleMapData';

interface ValleMapModalProps {
  open: boolean;
  playerPos: LatLng;
  playerHeading?: number;
  activeWaypoint: CustomWaypoint | null;
  onClose: () => void;
  onSelectDestination: (dest: LatLng, label: string) => void;
  onClearDestination: () => void;
}

const MIN_PX_PER_M = 0.018;
const MAX_PX_PER_M = 3.2;
const DETAIL_TILE_MIN_PX_PER_M = 0.14;
const MAX_VISIBLE_DETAIL_TILES = 90;
const MAX_CONCURRENT_TILE_FETCHES = 6;

const ROAD_COLORS = [
  '#d99a32', // 0 trunk
  '#d7e0ec', // 1 primary / secondary
  '#a5b3c6', // 2 tertiary
  '#6c7b92', // 3 residential
  '#49566a', // 4 service
  '#3c485a', // 5 pedestrian
] as const;

export const ValleMapModal: React.FC<ValleMapModalProps> = ({
  open,
  playerPos,
  playerHeading = -Math.PI / 2,
  activeWaypoint,
  onClose,
  onSelectDestination,
  onClearDestination,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [overview, setOverview] = useState<ValleOverviewData | null>(null);
  const [showLabels, setShowLabels] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [hoverZone, setHoverZone] = useState<string>('Arrastra para mover · Rueda para zoom · Clic para fijar ruta GPS');
  const [renderTick, setRenderTick] = useState(0);
  const [loadingTiles, setLoadingTiles] = useState(false);

  // Camera state in Valle local meters (x East, z South) and pixels per meter
  const viewRef = useRef({
    cx: 0,
    cz: 0,
    pxPerM: 0.032,
  });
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

  const origin = overview?.manifest.origin ?? ABURRA_VALLEY_ORIGIN;

  const regionLabels = useMemo<ZoneLabelPoint[]>(() => {
    if (!overview) return [];
    return buildValleRegionLabels(overview.manifest);
  }, [overview]);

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

  const clampCamera = useCallback(
    (cx: number, cz: number) => {
      if (!overview) return { cx, cz };
      const pad = 2500;
      return {
        cx: Math.max(overview.minX - pad, Math.min(overview.maxX + pad, cx)),
        cz: Math.max(overview.minZ - pad, Math.min(overview.maxZ + pad, cz)),
      };
    },
    [overview]
  );

  const fitFullValley = useCallback(() => {
    if (!overview) return;
    const canvas = canvasRef.current;
    const cssW = canvas?.clientWidth || 800;
    const cssH = canvas?.clientHeight || 680;
    const worldW = overview.maxX - overview.minX;
    const worldH = overview.maxZ - overview.minZ;
    const fitScale = Math.min((cssW * 0.92) / worldW, (cssH * 0.92) / worldH);
    viewRef.current = {
      cx: (overview.minX + overview.maxX) * 0.5,
      cz: (overview.minZ + overview.maxZ) * 0.5,
      pxPerM: Math.max(MIN_PX_PER_M, Math.min(0.12, fitScale)),
    };
    setRenderTick((t) => t + 1);
  }, [overview]);

  const focusOnLatLng = useCallback(
    (lat: number, lng: number, targetZoom = 0.55) => {
      const xz = valleLatLngToXZ(lat, lng, origin);
      const clamped = clampCamera(xz.x, xz.z);
      viewRef.current.cx = clamped.cx;
      viewRef.current.cz = clamped.cz;
      viewRef.current.pxPerM = Math.max(MIN_PX_PER_M, Math.min(MAX_PX_PER_M, targetZoom));
      setRenderTick((t) => t + 1);
    },
    [clampCamera, origin]
  );

  const adjustZoom = useCallback((factor: number, anchorSx?: number, anchorSy?: number) => {
    const canvas = canvasRef.current;
    const cssW = canvas?.clientWidth || 800;
    const cssH = canvas?.clientHeight || 680;
    const prev = viewRef.current;
    const nextPxPerM = Math.max(MIN_PX_PER_M, Math.min(MAX_PX_PER_M, prev.pxPerM * factor));
    if (anchorSx !== undefined && anchorSy !== undefined) {
      const worldX = prev.cx + (anchorSx - cssW * 0.5) / prev.pxPerM;
      const worldZ = prev.cz + (anchorSy - cssH * 0.5) / prev.pxPerM;
      prev.cx = worldX - (anchorSx - cssW * 0.5) / nextPxPerM;
      prev.cz = worldZ - (anchorSy - cssH * 0.5) / nextPxPerM;
    }
    prev.pxPerM = nextPxPerM;
    setRenderTick((t) => t + 1);
  }, []);

  // Load cached manifest + bucketed road graph once when opened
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

  // Set initial camera when modal opens and overview is ready
  useEffect(() => {
    if (!open) {
      initializedViewRef.current = false;
      return;
    }
    if (!overview || initializedViewRef.current) return;
    initializedViewRef.current = true;
    const playerXZ = valleLatLngToXZ(playerPos.lat, playerPos.lng, overview.manifest.origin);
    const inValley =
      playerXZ.x >= overview.minX &&
      playerXZ.x <= overview.maxX &&
      playerXZ.z >= overview.minZ &&
      playerXZ.z <= overview.maxZ;
    // If player is inside a region (in-game pause map), open focused near player like the minimap;
    // if opening from title screen overview, fit the whole Valley cleanly.
    const distFromCenter = Math.hypot(playerXZ.x, playerXZ.z);
    if (inValley && distFromCenter > 500) {
      viewRef.current = {
        cx: playerXZ.x,
        cz: playerXZ.z,
        pxPerM: 0.42,
      };
      setRenderTick((t) => t + 1);
    } else {
      fitFullValley();
    }
  }, [open, overview, playerPos.lat, playerPos.lng, fitFullValley]);

  // Close on Escape / M / G
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code === 'Escape' || ev.code === 'KeyM' || ev.code === 'KeyG') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Main tactical Canvas2D render loop (triggered on pan/zoom/tile arrival/resize)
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
            setRenderTick((t) => t + 1);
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

      const { cx, cz, pxPerM } = viewRef.current;
      const halfW = cssW * 0.5;
      const halfH = cssH * 0.5;
      const viewMinX = cx - halfW / pxPerM;
      const viewMaxX = cx + halfW / pxPerM;
      const viewMinZ = cz - halfH / pxPerM;
      const viewMaxZ = cz + halfH / pxPerM;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Exact minimap dark slate background
      ctx.fillStyle = '#131922';
      ctx.fillRect(0, 0, cssW, cssH);

      // Subtle tactical grid aligned to 2 km supertiles
      const gridStep = pxPerM >= 0.4 ? 500 : pxPerM >= 0.12 ? 1000 : 2000;
      const gx0 = Math.floor(viewMinX / gridStep) * gridStep;
      const gz0 = Math.floor(viewMinZ / gridStep) * gridStep;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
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
      const missingTileIds: Array<{ id: string; distSq: number }> = [];

      if (overview) {
        const { manifest, roadBuckets } = overview;
        const tileSize = manifest.tileSize;
        const gridMinX = manifest.gridOriginXZ.minX;
        const gridMinZ = manifest.gridOriginXZ.minZ;

        // 2. Subtle baked coverage backdrop (seamless valley shape, no orange blocks)
        const ix0 = Math.max(0, Math.floor((viewMinX - gridMinX) / tileSize));
        const ix1 = Math.min(manifest.cols - 1, Math.floor((viewMaxX - gridMinX) / tileSize));
        const iz0 = Math.max(0, Math.floor((viewMinZ - gridMinZ) / tileSize));
        const iz1 = Math.min(manifest.rows - 1, Math.floor((viewMaxZ - gridMinZ) / tileSize));

        const tileWpx = tileSize * pxPerM;
        ctx.fillStyle = '#18212e';
        for (let iz = iz0; iz <= iz1; iz++) {
          const z0 = gridMinZ + iz * tileSize;
          const sy = halfH + (z0 - cz) * pxPerM;
          for (let ix = ix0; ix <= ix1; ix++) {
            const id = `${ix}_${iz}`;
            if (!manifest.tiles[id]) continue;
            const x0 = gridMinX + ix * tileSize;
            const sx = halfW + (x0 - cx) * pxPerM;
            ctx.fillRect(sx, sy, tileWpx + 0.6, tileWpx + 0.6);

            if (pxPerM >= DETAIL_TILE_MIN_PX_PER_M) {
              const cached = getCachedValleTile(id);
              if (cached) {
                visibleDetailTiles.push(cached);
              } else {
                const tcx = x0 + tileSize * 0.5;
                const tcz = z0 + tileSize * 0.5;
                const dx = tcx - cx;
                const dz = tcz - cz;
                missingTileIds.push({ id, distSq: dx * dx + dz * dz });
              }
            }
          }
        }

        // At overview zoom, hint built-up density gently using subtle slate blocks
        if (pxPerM < DETAIL_TILE_MIN_PX_PER_M) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const z0 = gridMinZ + iz * tileSize;
            const sy = halfH + (z0 - cz) * pxPerM;
            for (let ix = ix0; ix <= ix1; ix++) {
              const meta = manifest.tiles[`${ix}_${iz}`];
              if (!meta || meta.buildings <= 0) continue;
              const x0 = gridMinX + ix * tileSize;
              const sx = halfW + (x0 - cx) * pxPerM;
              const alpha = Math.min(0.45, 0.08 + meta.buildings / 1800);
              ctx.fillStyle = `rgba(46, 57, 74, ${alpha.toFixed(2)})`;
              ctx.fillRect(sx, sy, tileWpx + 0.5, tileWpx + 0.5);
            }
          }
        }

        // 3. Base global road network from graph.bin.gz (instant full-valley minimap look)
        if (roadBuckets && (pxPerM < DETAIL_TILE_MIN_PX_PER_M || visibleDetailTiles.length < (ix1 - ix0 + 1) * (iz1 - iz0 + 1))) {
          const maxClass = pxPerM >= 0.35 ? 5 : pxPerM >= 0.14 ? 4 : pxPerM >= 0.06 ? 3 : 2;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          const pad = 250;
          const cMinX = viewMinX - pad;
          const cMaxX = viewMaxX + pad;
          const cMinZ = viewMinZ - pad;
          const cMaxZ = viewMaxZ + pad;

          // Pass A: dark casing for primary & trunk roads
          for (let cls = Math.min(maxClass, 2); cls >= 0; cls--) {
            const arr = roadBuckets[cls];
            if (arr.length === 0) continue;
            ctx.beginPath();
            for (let i = 0; i < arr.length; i += 4) {
              const x0 = arr[i];
              const z0 = arr[i + 1];
              const x1 = arr[i + 2];
              const z1 = arr[i + 3];
              if (
                (x0 < cMinX && x1 < cMinX) ||
                (x0 > cMaxX && x1 > cMaxX) ||
                (z0 < cMinZ && z1 < cMinZ) ||
                (z0 > cMaxZ && z1 > cMaxZ)
              ) {
                continue;
              }
              ctx.moveTo(halfW + (x0 - cx) * pxPerM, halfH + (z0 - cz) * pxPerM);
              ctx.lineTo(halfW + (x1 - cx) * pxPerM, halfH + (z1 - cz) * pxPerM);
            }
            ctx.strokeStyle = '#0a0e14';
            ctx.lineWidth = cls === 0 ? Math.max(3.2, 14 * pxPerM + 2) : cls === 1 ? Math.max(2.2, 10 * pxPerM + 1.6) : Math.max(1.5, 7 * pxPerM + 1.2);
            ctx.stroke();
          }

          // Pass B: exact minimap tactical fills
          for (let cls = maxClass; cls >= 0; cls--) {
            const arr = roadBuckets[cls];
            if (arr.length === 0) continue;
            ctx.beginPath();
            for (let i = 0; i < arr.length; i += 4) {
              const x0 = arr[i];
              const z0 = arr[i + 1];
              const x1 = arr[i + 2];
              const z1 = arr[i + 3];
              if (
                (x0 < cMinX && x1 < cMinX) ||
                (x0 > cMaxX && x1 > cMaxX) ||
                (z0 < cMinZ && z1 < cMinZ) ||
                (z0 > cMaxZ && z1 > cMaxZ)
              ) {
                continue;
              }
              ctx.moveTo(halfW + (x0 - cx) * pxPerM, halfH + (z0 - cz) * pxPerM);
              ctx.lineTo(halfW + (x1 - cx) * pxPerM, halfH + (z1 - cz) * pxPerM);
            }
            ctx.strokeStyle = ROAD_COLORS[cls];
            ctx.lineWidth =
              cls === 0
                ? Math.max(1.8, 14 * pxPerM)
                : cls === 1
                ? Math.max(1.15, 10 * pxPerM)
                : cls === 2
                ? Math.max(0.8, 7 * pxPerM)
                : cls === 3
                ? Math.max(0.55, 5.5 * pxPerM)
                : Math.max(0.4, 3.5 * pxPerM);
            ctx.stroke();

            if (cls === 0 && pxPerM >= 0.1) {
              ctx.save();
              ctx.setLineDash([6, 6]);
              ctx.strokeStyle = 'rgba(255, 250, 235, 0.55)';
              ctx.lineWidth = Math.max(0.8, 1.1);
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // 4. High-detail tactical layers from streamed tiles (exact CaldasrottenMinimap parity!)
        if (visibleDetailTiles.length > 0) {
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          // Clear tile squares cleanly so detail layers replace the simplified graph backdrop
          ctx.fillStyle = '#131922';
          for (let t = 0; t < visibleDetailTiles.length; t++) {
            const tile = visibleDetailTiles[t];
            const sx = halfW + (tile.centerX - tileSize * 0.5 - cx) * pxPerM;
            const sy = halfH + (tile.centerZ - tileSize * 0.5 - cz) * pxPerM;
            ctx.fillRect(sx, sy, tileWpx + 0.5, tileWpx + 0.5);
          }

          // 4a. Green areas, pitches & plazas
          for (let t = 0; t < visibleDetailTiles.length; t++) {
            const tile = visibleDetailTiles[t];
            const tcx = tile.centerX;
            const tcz = tile.centerZ;
            for (let i = 0; i < tile.green.length; i++) {
              const g = tile.green[i];
              const pts = g.ptsDm;
              if (pts.length < 6) continue;
              ctx.beginPath();
              ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
              for (let k = 2; k < pts.length - 1; k += 2) {
                ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
              }
              ctx.closePath();
              ctx.fillStyle = g.kind === 0 ? '#252e3a' : g.kind === 2 ? '#1a4231' : '#1b3429';
              ctx.fill();
              ctx.strokeStyle = g.kind === 0 ? '#3e4c60' : g.kind === 2 ? '#2f6d52' : '#29503d';
              ctx.lineWidth = 0.9;
              ctx.stroke();
            }
            const plazas = tile.plazas ?? [];
            for (let i = 0; i < plazas.length; i++) {
              const pts = plazas[i].ptsDm;
              if (pts.length < 6) continue;
              ctx.beginPath();
              ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
              for (let k = 2; k < pts.length - 1; k += 2) {
                ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
              }
              ctx.closePath();
              ctx.fillStyle = '#252e3a';
              ctx.fill();
              ctx.strokeStyle = '#3e4c60';
              ctx.lineWidth = 1;
              ctx.stroke();
            }
          }

          // 4b. Waterways & ponds
          for (let t = 0; t < visibleDetailTiles.length; t++) {
            const tile = visibleDetailTiles[t];
            const tcx = tile.centerX;
            const tcz = tile.centerZ;
            for (let i = 0; i < tile.water.length; i++) {
              const w = tile.water[i];
              const pts = w.ptsDm;
              if (pts.length < (w.isPolygon ? 6 : 4)) continue;
              ctx.beginPath();
              ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
              for (let k = 2; k < pts.length - 1; k += 2) {
                ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
              }
              if (w.isPolygon) {
                ctx.closePath();
                ctx.fillStyle = '#10445c';
                ctx.fill();
                ctx.strokeStyle = '#0b2535';
                ctx.lineWidth = 1.2;
                ctx.stroke();
              } else {
                const widthM = Math.max(2, w.widthDm * 0.1);
                ctx.strokeStyle = '#0b2535';
                ctx.lineWidth = Math.max(2.2, (widthM + 3) * pxPerM);
                ctx.stroke();
                ctx.strokeStyle = '#10445c';
                ctx.lineWidth = Math.max(1.4, widthM * pxPerM);
                ctx.stroke();
              }
            }
          }

          // 4c. Roads — Pass A: dark casing
          for (let cls = 4; cls >= 0; cls--) {
            if (cls >= 4 && pxPerM < 0.35) continue;
            for (let t = 0; t < visibleDetailTiles.length; t++) {
              const tile = visibleDetailTiles[t];
              const tcx = tile.centerX;
              const tcz = tile.centerZ;
              for (let i = 0; i < tile.renderRoads.length; i++) {
                const r = tile.renderRoads[i];
                if (r.roadClass !== cls || r.ptsDm.length < 4) continue;
                const pts = r.ptsDm;
                ctx.beginPath();
                ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
                for (let k = 2; k < pts.length - 1; k += 2) {
                  ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
                }
                ctx.strokeStyle = '#0a0e14';
                ctx.lineWidth = Math.max(1.8, r.widthM * pxPerM + 2.2);
                ctx.stroke();
              }
            }
          }

          // 4d. Roads — Pass B: tactical road fills
          for (let cls = 5; cls >= 0; cls--) {
            if (cls === 5 && pxPerM < 0.45) continue;
            const fill = ROAD_COLORS[cls];
            for (let t = 0; t < visibleDetailTiles.length; t++) {
              const tile = visibleDetailTiles[t];
              const tcx = tile.centerX;
              const tcz = tile.centerZ;
              for (let i = 0; i < tile.renderRoads.length; i++) {
                const r = tile.renderRoads[i];
                if (r.roadClass !== cls || r.ptsDm.length < 4) continue;
                const pts = r.ptsDm;
                ctx.beginPath();
                ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
                for (let k = 2; k < pts.length - 1; k += 2) {
                  ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
                }
                ctx.strokeStyle = fill;
                ctx.lineWidth = Math.max(1.0, r.widthM * pxPerM);
                ctx.stroke();
                if (cls === 0) {
                  ctx.save();
                  ctx.setLineDash([6, 6]);
                  ctx.strokeStyle = 'rgba(255, 250, 235, 0.55)';
                  ctx.lineWidth = Math.max(0.8, 1);
                  ctx.stroke();
                  ctx.restore();
                }
              }
            }
          }

          // 4e. Metro / Tram / Metrocable lines (clean tactical transit accent)
          ctx.beginPath();
          for (let t = 0; t < visibleDetailTiles.length; t++) {
            const tile = visibleDetailTiles[t];
            const tcx = tile.centerX;
            const tcz = tile.centerZ;
            for (let i = 0; i < tile.rail.length; i++) {
              const pts = tile.rail[i].ptsDm;
              if (pts.length < 4) continue;
              ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
              for (let k = 2; k < pts.length - 1; k += 2) {
                ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
              }
            }
          }
          ctx.strokeStyle = 'rgba(34, 197, 94, 0.72)';
          ctx.lineWidth = Math.max(1.4, 2.2 * Math.min(1.4, pxPerM));
          ctx.stroke();

          // 4f. Exact building footprints (same colors as CaldasrottenMinimap)
          if (showBuildings) {
            for (let t = 0; t < visibleDetailTiles.length; t++) {
              const tile = visibleDetailTiles[t];
              const tcx = tile.centerX;
              const tcz = tile.centerZ;
              for (let i = 0; i < tile.buildings.length; i++) {
                const b = tile.buildings[i];
                const pts = b.polyDm;
                if (pts.length < 6) continue;
                const isLandmark = b.styleCode === 3 || b.styleCode === 5 || Boolean(b.name && b.name.length > 3);
                ctx.beginPath();
                ctx.moveTo(halfW + (tcx + pts[0] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[1] * 0.1 - cz) * pxPerM);
                for (let k = 2; k < pts.length - 1; k += 2) {
                  ctx.lineTo(halfW + (tcx + pts[k] * 0.1 - cx) * pxPerM, halfH + (tcz + pts[k + 1] * 0.1 - cz) * pxPerM);
                }
                ctx.closePath();
                ctx.fillStyle = isLandmark
                  ? '#4b4538'
                  : b.styleCode === 2
                  ? '#364357'
                  : b.styleCode === 0
                  ? '#2e394a'
                  : '#2c3747';
                ctx.fill();
                if (pxPerM >= 0.35 || isLandmark) {
                  ctx.strokeStyle = isLandmark ? '#c9973b' : '#415068';
                  ctx.lineWidth = isLandmark ? 1.0 : 0.6;
                  ctx.stroke();
                }
              }
            }
          }
        }

        // Queue closest missing tiles inside viewport (capped so zooming out never explodes requests)
        if (pxPerM >= DETAIL_TILE_MIN_PX_PER_M && missingTileIds.length > 0 && missingTileIds.length <= MAX_VISIBLE_DETAIL_TILES) {
          missingTileIds.sort((a, b) => a.distSq - b.distSq);
          scheduleVisibleTileFetches(missingTileIds.map((m) => m.id));
        }

        // 5. Active GPS Route
        if (activeWaypoint && activeWaypoint.routePath.length >= 2) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          for (let i = 0; i < activeWaypoint.routePath.length; i++) {
            const pt = valleLatLngToXZ(
              activeWaypoint.routePath[i].lat,
              activeWaypoint.routePath[i].lng,
              manifest.origin
            );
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

        // 6. Collision-free zone names (regions, comunas/barrios, municipalities, Metro, plazas)
        if (showLabels) {
          const candidates: ZoneLabelPoint[] = [];
          if (pxPerM < 0.24) {
            for (let i = 0; i < regionLabels.length; i++) {
              candidates.push(regionLabels[i]);
            }
          }
          if (visibleDetailTiles.length > 0 && pxPerM >= DETAIL_TILE_MIN_PX_PER_M) {
            const zoneLabels = buildVisibleZoneLabels(
              visibleDetailTiles,
              manifest,
              pxPerM >= 0.42
            );
            for (let i = 0; i < zoneLabels.length; i++) {
              candidates.push(zoneLabels[i]);
            }
          }
          candidates.sort((a, b) => b.priority - a.priority);

          const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          for (let i = 0; i < candidates.length; i++) {
            const lbl = candidates[i];
            const sx = halfW + (lbl.x - cx) * pxPerM;
            const sy = halfH + (lbl.z - cz) * pxPerM;
            if (sx < -60 || sx > cssW + 60 || sy < -20 || sy > cssH + 20) continue;

            if (lbl.kind === 'region') {
              ctx.font = pxPerM < 0.06 ? '800 11px "Barlow Condensed", system-ui, sans-serif' : '800 12.5px "Barlow Condensed", system-ui, sans-serif';
            } else if (lbl.kind === 'barrio') {
              ctx.font = '700 11px system-ui, sans-serif';
            } else if (lbl.kind === 'municipality') {
              ctx.font = '800 11.5px "Barlow Condensed", system-ui, sans-serif';
            } else if (lbl.kind === 'metro') {
              ctx.font = '700 10.5px system-ui, sans-serif';
            } else {
              ctx.font = '600 10px system-ui, sans-serif';
            }

            const w = ctx.measureText(lbl.text).width + 10;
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
              ctx.arc(sx, sy - 11, 3.2, 0, Math.PI * 2);
              ctx.fillStyle = lbl.integrated ? '#f59e0b' : '#64748b';
              ctx.fill();
              ctx.strokeStyle = '#090d14';
              ctx.lineWidth = 1.5;
              ctx.stroke();
            } else if (lbl.kind === 'metro') {
              ctx.beginPath();
              ctx.arc(sx, sy - 10, 3.4, 0, Math.PI * 2);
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

      // 7. Active Custom GPS Pin
      if (activeWaypoint) {
        const wpXZ = valleLatLngToXZ(activeWaypoint.lat, activeWaypoint.lng, origin);
        const wx = halfW + (wpXZ.x - cx) * pxPerM;
        const wy = halfH + (wpXZ.z - cz) * pxPerM;
        ctx.beginPath();
        ctx.arc(wx, wy, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#a855f7';
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }

      // 8. Player Navigation Arrow (matches CaldasrottenMinimap)
      const pXZ = valleLatLngToXZ(playerPos.lat, playerPos.lng, origin);
      const pSx = halfW + (pXZ.x - cx) * pxPerM;
      const pSy = halfH + (pXZ.z - cz) * pxPerM;
      ctx.save();
      ctx.translate(pSx, pSy);
      ctx.rotate(playerHeading);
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

      // 9. North compass badge at top center
      ctx.beginPath();
      ctx.arc(halfW, 18, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#090d14';
      ctx.fill();
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', halfW, 18.5);

      // 10. Scale bar bottom-left
      const barMeters =
        pxPerM >= 1.2 ? 100 : pxPerM >= 0.45 ? 200 : pxPerM >= 0.18 ? 500 : pxPerM >= 0.08 ? 1000 : pxPerM >= 0.035 ? 2000 : 5000;
      const barLabel = barMeters >= 1000 ? `${barMeters / 1000} km` : `${barMeters} m`;
      const barPx = barMeters * pxPerM;
      ctx.fillStyle = 'rgba(9, 13, 20, 0.85)';
      ctx.fillRect(14, cssH - 42, Math.max(96, barPx + 22), 26);
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(22, cssH - 23);
      ctx.lineTo(22 + barPx, cssH - 23);
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 10px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${barLabel} · ESCALA 1:1`, 22, cssH - 27);

      ctx.restore();
    };

    draw();
    window.addEventListener('resize', draw);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', draw);
    };
  }, [open, overview, renderTick, playerPos, playerHeading, activeWaypoint, showLabels, showBuildings, origin, regionLabels]);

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
      setRenderTick((t) => t + 1);
      return;
    }

    if (overview) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = viewRef.current.cx + (sx - rect.width * 0.5) / viewRef.current.pxPerM;
      const wz = viewRef.current.cz + (sy - rect.height * 0.5) / viewRef.current.pxPerM;
      const zone = resolveValleZoneNameAtXZ(wx, wz, overview.manifest);
      setHoverZone(zone ? `Zona: ${zone}` : 'Fuera del área horneada');
    }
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
    const ll = valleXZToLatLng(wx, wz, origin);
    const label = overview
      ? resolveValleZoneNameAtXZ(wx, wz, overview.manifest) ?? 'Punto en el Valle'
      : 'Punto en el Valle';
    onSelectDestination(ll, label);
    setHoverZone(`Ruta GPS fijada: ${label}`);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    adjustZoom(e.deltaY < 0 ? 1.24 : 0.8, e.clientX - rect.left, e.clientY - rect.top);
  };

  if (!open) return null;

  const integratedRegions = ABURRA_REGIONS.filter((r) => r.integrada !== null);

  return (
    <div
      className="fixed inset-0 z-[90] flex flex-col text-[#f4f1ea] select-none"
      style={{ backgroundColor: '#090d14' }}
      role="dialog"
      aria-label="Mapa del Valle de Aburrá 1:1"
    >
      {/* HEADER (matches CaldasrottenMenuMap) */}
      <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/10 bg-[#0d131d]">
        <div className="flex items-center gap-2.5 min-w-0">
          <Compass className="w-5 h-5 text-amber-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-black tracking-wider uppercase leading-none truncate">
              VALLE DE ABURRÁ · MAPA TÁCTICO 1:1
            </h2>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              {overview
                ? `${Object.keys(overview.manifest.tiles).length} tiles · ${integratedRegions.length} regiones · Acerca para ver edificios, ríos, Metro y barrios`
                : 'Cargando cartografía offline del Valle…'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-rose-600/90 hover:bg-rose-500 text-xs font-bold uppercase tracking-wide cursor-pointer shrink-0"
          aria-label="Cerrar mapa"
        >
          <X className="w-4 h-4" />
          <span>Volver</span>
        </button>
      </header>

      {/* BODY */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        {/* MAIN TACTICAL CANVAS */}
        <div className="relative flex-1 min-h-0 bg-[#131922] overflow-hidden">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onWheel={handleWheel}
            className="w-full h-full block cursor-grab active:cursor-grabbing"
          />

          {/* Zoom & Navigation Controls */}
          <div className="absolute top-3 left-3 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => adjustZoom(1.35)}
              className="w-9 h-9 rounded-sm bg-[#0d131d]/90 hover:bg-[#1a2436] border border-white/15 flex items-center justify-center cursor-pointer"
              aria-label="Acercar mapa"
              title="Acercar"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => adjustZoom(0.74)}
              className="w-9 h-9 rounded-sm bg-[#0d131d]/90 hover:bg-[#1a2436] border border-white/15 flex items-center justify-center cursor-pointer"
              aria-label="Alejar mapa"
              title="Alejar"
            >
              <Minus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => focusOnLatLng(playerPos.lat, playerPos.lng, 0.72)}
              className="w-9 h-9 rounded-sm bg-[#0d131d]/90 hover:bg-[#1a2436] border border-amber-400/45 text-amber-400 flex items-center justify-center cursor-pointer"
              aria-label="Centrar en mi posición"
              title="Centrar en mi posición"
            >
              <Crosshair className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={fitFullValley}
              className="w-9 h-9 rounded-sm bg-[#0d131d]/90 hover:bg-[#1a2436] border border-white/15 flex items-center justify-center cursor-pointer"
              aria-label="Ver todo el Valle"
              title="Ver todo el Valle"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Active GPS Waypoint Bar */}
          {activeWaypoint && (
            <div className="absolute top-3 right-3 flex items-center gap-2 px-3 py-1.5 rounded-sm bg-[#0d131d]/95 border border-purple-400/50 text-xs shadow-lg">
              <Navigation className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              <span className="font-bold text-purple-200 max-w-[200px] truncate">
                GPS: {activeWaypoint.label}
              </span>
              <span className="font-mono-num text-purple-300">
                {Math.round(haversineMeters(playerPos, activeWaypoint))} m
              </span>
              <button
                type="button"
                onClick={onClearDestination}
                className="ml-1 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Quitar destino GPS"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Hover zone readout */}
          <div className="absolute bottom-3 right-3 px-2.5 py-1.5 rounded-sm bg-[#0d131d]/90 border border-white/12 text-[11px] text-[#f4f1ea]/85 pointer-events-none max-w-[60vw] truncate">
            {loadingTiles ? `${hoverZone} · Cargando detalle…` : hoverZone}
          </div>
        </div>

        {/* RIGHT SIDEBAR (matches CaldasrottenMenuMap) */}
        <aside className="w-full md:w-[320px] max-h-[38vh] md:max-h-none border-t md:border-t-0 md:border-l border-white/10 bg-[#0d131d] flex flex-col min-h-0">
          {/* Layer toggles */}
          <div className="p-3 border-b border-white/10 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setShowLabels((v) => !v)}
              className={`px-2.5 py-1 rounded-sm text-[11px] font-bold border cursor-pointer ${
                showLabels
                  ? 'bg-amber-400/20 border-amber-400/60 text-amber-200'
                  : 'bg-white/5 border-white/10 text-slate-400'
              }`}
            >
              Nombres de zonas
            </button>
            <button
              type="button"
              onClick={() => setShowBuildings((v) => !v)}
              className={`px-2.5 py-1 rounded-sm text-[11px] font-bold border cursor-pointer ${
                showBuildings
                  ? 'bg-sky-400/20 border-sky-400/60 text-sky-300'
                  : 'bg-white/5 border-white/10 text-slate-400'
              }`}
            >
              Edificios
            </button>
          </div>

          {/* Search regions */}
          <div className="p-3 border-b border-white/10">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                data-gp-skip="true"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Buscar municipio o comuna..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-sm bg-[#141c2a] border border-white/10 text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400/60"
              />
            </div>
          </div>

          {/* Regions list */}
          <div className="flex-1 overflow-y-auto divide-y divide-white/5">
            {filteredRegions.map((r) => {
              const isIntegrated = r.integrada !== null;
              return (
                <button
                  key={r.id}
                  type="button"
                  disabled={!isIntegrated || !r.teletransporte}
                  onClick={() => {
                    if (!r.teletransporte) return;
                    focusOnLatLng(r.teletransporte.lat, r.teletransporte.lng, 0.45);
                    onSelectDestination(r.teletransporte, r.nombre);
                    setHoverZone(`Ruta GPS fijada: ${r.nombre}`);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 transition-colors flex items-center justify-between gap-2 ${
                    isIntegrated
                      ? 'hover:bg-white/5 text-slate-100 cursor-pointer'
                      : 'text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <MapPin className={`w-3.5 h-3.5 shrink-0 ${isIntegrated ? 'text-amber-400' : 'text-slate-600'}`} />
                    <span className="text-xs font-bold truncate">{r.nombre}</span>
                  </div>
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 shrink-0">
                    {isIntegrated ? 'Ir' : 'Pronto'}
                  </span>
                </button>
              );
            })}
          </div>

          {activeWaypoint && (
            <div className="p-3 border-t border-purple-400/30 bg-purple-500/12 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-purple-200">
                <Navigation className="w-3.5 h-3.5 shrink-0" />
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

          <div className="px-3.5 py-2 border-t border-white/10 text-[10px] leading-relaxed text-[#f4f1ea]/55">
            <div>{ABURRA_CREDITS[0]}</div>
            <div>{ABURRA_CREDITS[1]}</div>
          </div>
        </aside>
      </div>
    </div>
  );
};
