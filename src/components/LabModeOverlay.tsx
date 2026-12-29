import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Building2,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Grid,
  Link2,
  Magnet,
  Map as MapIcon,
  Mountain,
  MousePointer2,
  Move,
  PencilRuler,
  Plus,
  Minus,
  Redo2,
  Route,
  Ruler,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Tag,
  Trash2,
  Trees,
  Undo2,
  Upload,
  Waves,
  X,
} from 'lucide-react';
import type { LabModeController, LabUiSnapshot } from '../game3d/LabModeController';
import type { LabDiagnosticCaptureResult } from '../game3d/labDiagnosticRenderer';
import type { LabCaptureMode } from '../world/streaming/tunnelDiagnostics';
import {
  LAB_ROAD_TYPES,
  getRoadPreset,
  worldToTileCoords,
  type LabDrawMode,
  type LabElevationMode,
  type LabTerrainBrushMode,
  type LabToolId,
} from '../world/streaming/labTools';
import { getAburraRegionTeleports, getAburraTunnelDepressedTeleports } from '../world/aburraConfig';
import { latLngToWorldXZ } from '../world/streaming/labDiagnosticCapture';
import { parseTileEditFileJson, type RoadClassId } from '../world/streaming/roadEdits';
import type { AburraManifest } from '../world/streaming/types';
import { INVARIANT_COLORS, type InvariantId } from '../world/streaming/redVialAudit';
import { LabMapModal } from './LabMapModal';

interface LabModeOverlayProps {
  controller: LabModeController;
  snapshot: LabUiSnapshot;
  manifest: AburraManifest | null;
  onExit: () => void;
}

const ELEVATION_MODES: ReadonlyArray<{ id: LabElevationMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'ground', label: 'Suelo' },
  { id: 'bridge', label: 'Puente' },
];

const TOOL_TIP: Record<LabToolId, string> = {
  build: 'Haz clic para encadenar calles · Clic derecho termina · Re Pág / Av Pág sube o baja',
  select: 'Toca un tramo (Shift = calle entera) · WASD mueve · Rueda acerca · R/F o Shift+rueda baja bajo el suelo',
  move: 'Arrastra bolitas (mueven esquinas unidas) · Shift+arrastrar altura · Supr borra el punto',
  upgrade: 'Toca un tramo para cambiar tipo, ancho, andenes o puente (Shift = toda)',
  connect: 'Toca una punta suelta y luego otra calle para unirlas en cruce',
  split: 'Mueve el anillo y haz clic donde quieras partir la calle en dos',
  demolish: 'Toca un tramo rojo para borrarlo · Usa "Vía completa" o Shift para borrar la vía aislada',
  terrain: 'Arrastra sobre el suelo para moldear montañas y huecos',
};

const DRAW_MODES: ReadonlyArray<{ id: LabDrawMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'straight', label: 'Recto', icon: Minus },
  { id: 'curve', label: 'Curvo', icon: Spline },
  { id: 'free', label: 'Libre', icon: Waves },
];

const TERRAIN_MODES: ReadonlyArray<{ id: LabTerrainBrushMode; label: string }> = [
  { id: 'raise', label: 'Subir' },
  { id: 'lower', label: 'Bajar' },
  { id: 'flatten', label: 'Aplanar' },
  { id: 'smooth', label: 'Suavizar' },
];

const DOCK_TOOLS: ReadonlyArray<{
  id: LabToolId;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  hotkey: string;
  danger?: boolean;
}> = [
  { id: 'build', icon: Route, label: 'Calles', hotkey: '1–6' },
  { id: 'select', icon: MousePointer2, label: 'Ver', hotkey: 'Esc' },
  { id: 'move', icon: Move, label: 'Mover', hotkey: 'M' },
  { id: 'upgrade', icon: SlidersHorizontal, label: 'Editar', hotkey: 'U' },
  { id: 'connect', icon: Link2, label: 'Unir', hotkey: 'C' },
  { id: 'split', icon: Scissors, label: 'Partir', hotkey: 'X' },
  { id: 'terrain', icon: Mountain, label: 'Terreno', hotkey: 'G' },
  { id: 'demolish', icon: Eraser, label: 'Borrar', hotkey: 'B', danger: true },
];

export const LabModeOverlay: React.FC<LabModeOverlayProps> = ({
  controller,
  snapshot,
  manifest,
  onExit,
}) => {
  const [openMenu, setOpenMenu] = useState<'none' | 'map' | 'view' | 'changes' | 'capture'>('none');
  const [showSnapOptions, setShowSnapOptions] = useState(false);
  const [showBuildCustom, setShowBuildCustom] = useState(false);
  const [showHeightsPanel, setShowHeightsPanel] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null);
  const [diagnosticCapture, setDiagnosticCapture] = useState<LabDiagnosticCaptureResult | null>(null);
  const [captureFeedback, setCaptureFeedback] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const areaTooltipRef = useRef<HTMLDivElement | null>(null);

  // Move hovered area tooltip smoothly without triggering React re-renders per mousemove
  useEffect(() => {
    const applyPos = (pos: { x: number; y: number } | null) => {
      const el = areaTooltipRef.current;
      if (!el || !pos) return;
      const w = el.offsetWidth || 260;
      const h = el.offsetHeight || 96;
      const pad = 12;
      const offset = 16;
      let tx = pos.x + offset;
      let ty = pos.y + offset;
      if (tx + w + pad > window.innerWidth) {
        tx = Math.max(pad, pos.x - w - offset);
      }
      if (ty + h + pad > window.innerHeight - 80) {
        ty = Math.max(pad, pos.y - h - offset);
      }
      el.style.transform = `translate3d(${Math.round(tx)}px, ${Math.round(ty)}px, 0)`;
    };
    return controller.subscribeAreaCursor(applyPos);
  }, [controller, snapshot.hoveredArea?.id]);

  const handleTakeDiagnosticCapture = (mode: LabCaptureMode = 'all') => {
    setCapturing(true);
    setCaptureFeedback(null);
    setOpenMenu('none');
    try {
      const res = controller.captureDiagnosticScreenshot(mode);
      if (res) {
        setDiagnosticCapture(res);
      }
    } finally {
      setCapturing(false);
    }
  };

  const handleTakeZenitalCapture = () => {
    setCapturing(true);
    setCaptureFeedback(null);
    setOpenMenu('none');
    try {
      const res = controller.captureZenitalScreenshot();
      if (res) {
        setDiagnosticCapture(res);
      }
    } finally {
      setCapturing(false);
    }
  };

  const handleCopyMapsUrl = async () => {
    if (!diagnosticCapture?.googleMapsUrl) return;
    try {
      await navigator.clipboard.writeText(diagnosticCapture.googleMapsUrl);
      setCaptureFeedback('Enlace satelital de Google Maps copiado al portapapeles.');
      window.setTimeout(() => setCaptureFeedback(null), 2800);
    } catch {
      setCaptureFeedback('No se pudo copiar el enlace automáticamente.');
      window.setTimeout(() => setCaptureFeedback(null), 2800);
    }
  };

  const handleDownloadCapture = () => {
    if (!diagnosticCapture) return;
    const a = document.createElement('a');
    a.href = diagnosticCapture.dataUrl;
    a.download = diagnosticCapture.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setCaptureFeedback(`Descargada ${diagnosticCapture.fileName}`);
    window.setTimeout(() => setCaptureFeedback(null), 2600);
  };

  const handleCopyCaptureImage = async () => {
    if (!diagnosticCapture) return;
    try {
      if (diagnosticCapture.blob && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': diagnosticCapture.blob })]);
        setCaptureFeedback('¡Imagen copiada! Ya puedes pegarla con Ctrl+V.');
        window.setTimeout(() => setCaptureFeedback(null), 3200);
        return;
      }
    } catch {
      // Fall through to fallback hint
    }
    setCaptureFeedback('No se pudo copiar la imagen automáticamente; usa "Descargar PNG".');
    window.setTimeout(() => setCaptureFeedback(null), 3500);
  };

  const handleCopyCaptureText = async () => {
    if (!diagnosticCapture) return;
    try {
      await navigator.clipboard.writeText(diagnosticCapture.textDump);
      setCaptureFeedback('Datos de texto copiados al portapapeles.');
      window.setTimeout(() => setCaptureFeedback(null), 2600);
    } catch {
      setCaptureFeedback('No se pudo copiar el texto al portapapeles.');
      window.setTimeout(() => setCaptureFeedback(null), 2600);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (openMenu === 'map') return;
      if (e.code === 'KeyP' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleTakeDiagnosticCapture();
      } else if (e.code === 'KeyO' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleTakeZenitalCapture();
      } else if (e.code === 'Escape' && diagnosticCapture) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setDiagnosticCapture(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const editedTileSet = useMemo(() => new Set(snapshot.editFiles.map((f) => f.tileId)), [snapshot.editFiles]);
  const undownloadedSet = useMemo(() => new Set(snapshot.undownloadedTiles), [snapshot.undownloadedTiles]);

  const regionTeleports = useMemo(() => {
    const base = getAburraRegionTeleports();
    if (!manifest) return base.map((tp) => ({ ...tp, tileKey: null as string | null }));
    return base
      .map((tp) => {
        const { x, z } = latLngToWorldXZ(tp.lat, tp.lng, manifest.origin);
        const tc = worldToTileCoords(x, z, manifest);
        return {
          ...tp,
          tileKey: manifest.tiles[tc.key] ? tc.key : null,
        };
      })
      .filter((tp) => tp.tileKey !== null);
  }, [manifest]);

  const tunnelDepressedTeleports = useMemo(() => {
    const base = getAburraTunnelDepressedTeleports();
    if (!manifest) return base.map((tp) => ({ ...tp, tileKey: null as string | null }));
    return base
      .map((tp) => {
        const { x, z } = latLngToWorldXZ(tp.lat, tp.lng, manifest.origin);
        const tc = worldToTileCoords(x, z, manifest);
        return {
          ...tp,
          tileKey: manifest.tiles[tc.key] ? tc.key : null,
        };
      })
      .filter((tp) => tp.tileKey !== null);
  }, [manifest]);

  const totalChangesCount = useMemo(() => {
    let total = 0;
    for (const f of snapshot.editFiles) {
      total += f.newRoads.length + f.modifiedRoads.length + f.deletedRoadIds.length + f.terrainEdits.length;
    }
    return total;
  }, [snapshot.editFiles]);

  const triggerJsonDownload = (fileName: string, json: string) => {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadTile = (tileId: string) => {
    const json = controller.editStore.exportTileFileJson(tileId);
    if (!json) return;
    triggerJsonDownload(`${tileId}.json`, json);
    controller.editStore.markTileDownloaded(tileId);
    setDownloadFeedback(`Descargado ${tileId}.json`);
    window.setTimeout(() => setDownloadFeedback(null), 2600);
  };

  const handleDownloadBatch = (onlyDirty: boolean) => {
    const entries = controller
      .exportAllTileFiles()
      .filter((entry) => (!onlyDirty ? true : entry.dirty));
    if (entries.length === 0) return;
    entries.forEach((entry, idx) => {
      window.setTimeout(() => {
        triggerJsonDownload(entry.fileName, entry.json);
        controller.editStore.markTileDownloaded(entry.tileId);
      }, idx * 180);
    });
    setDownloadFeedback(`Descargando ${entries.length} tile${entries.length === 1 ? '' : 's'} por separado…`);
    window.setTimeout(() => setDownloadFeedback(null), Math.max(2800, entries.length * 220 + 1000));
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      const parsed = parseTileEditFileJson(raw);
      if (!parsed.ok) {
        setImportError(parsed.error);
        return;
      }
      setImportError(null);
      controller.editStore.importTileFile(parsed.file);
      void controller.jumpToTile(parsed.file.tileId);
    } catch {
      setImportError('No se pudo leer el archivo JSON seleccionado.');
    }
  };

  const selectedRoad = snapshot.selectedRoad;
  const adjacentSlopes = useMemo(() => {
    if (!selectedRoad || snapshot.selectedNodeIndex === null) return null;
    const idx = snapshot.selectedNodeIndex;
    const p = selectedRoad.points[idx];
    if (!p) return null;
    const py = p.y ?? 0;
    const prev = idx > 0 ? selectedRoad.points[idx - 1] : null;
    const next = idx < selectedRoad.points.length - 1 ? selectedRoad.points[idx + 1] : null;
    const slopePct = (a: { x: number; z: number; y?: number }) => {
      const d = Math.hypot(a.x - p.x, a.z - p.z);
      if (d < 0.1 || a.y === undefined || p.y === undefined) return null;
      return ((Math.abs(a.y - py) / d) * 100).toFixed(1);
    };
    return {
      prev: prev ? slopePct(prev) : null,
      next: next ? slopePct(next) : null,
    };
  }, [selectedRoad, snapshot.selectedNodeIndex]);

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const toggleMenu = (target: 'map' | 'view' | 'changes' | 'capture') => {
    setOpenMenu((cur) => (cur === target ? 'none' : target));
  };

  const panelClass =
    'pointer-events-auto bg-[#0f172a]/85 backdrop-blur-md border border-white/15 shadow-2xl rounded-2xl text-slate-100';

  const activeSnapCount =
    (snapshot.snapToRoads ? 1 : 0) + (snapshot.snapAngles15 ? 1 : 0) + (snapshot.snapGuides ? 1 : 0);

  return (
    <div
      data-testid="lab-mode-overlay"
      className="fixed inset-0 z-[70] pointer-events-none select-none font-sans text-slate-100"
    >
      {/* Top-Left Floating Zone: Map Location + Undo / Redo */}
      <div
        className="pointer-events-auto fixed top-4 left-4 flex items-center gap-2"
        onPointerDown={stopProp}
        onWheel={stopProp}
      >
        <button
          type="button"
          onClick={() => toggleMenu('map')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
            openMenu === 'map'
              ? 'bg-sky-500/90 border-sky-300/70 text-white'
              : 'bg-[#0f172a]/80 border-white/15 hover:bg-[#1e293b]/90 text-slate-100'
          }`}
        >
          <MapIcon className="w-4 h-4 shrink-0" />
          <span>Zona {snapshot.activeTileKey}</span>
        </button>

        <div className="flex items-center gap-1 p-1 rounded-2xl bg-[#0f172a]/80 backdrop-blur-md border border-white/15 shadow-lg">
          <button
            type="button"
            disabled={!snapshot.canUndo}
            onClick={() => controller.undo()}
            className="p-2 rounded-xl text-slate-100 hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            title="Deshacer (Ctrl+Z)"
            aria-label="Deshacer"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!snapshot.canRedo}
            onClick={() => controller.redo()}
            className="p-2 rounded-xl text-slate-100 hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            title="Rehacer (Ctrl+Y)"
            aria-label="Rehacer"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Top-Right Floating Zone: Captura + Cenital + Vista + Cambios + Salir */}
      <div
        className="pointer-events-auto fixed top-4 right-4 flex items-center gap-2"
        onPointerDown={stopProp}
        onWheel={stopProp}
      >
        <button
          type="button"
          data-testid="lab-capture-menu-btn"
          onClick={() => toggleMenu('capture')}
          disabled={capturing}
          aria-expanded={openMenu === 'capture'}
          title="Elegir tipo de captura diagnóstica"
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
            openMenu === 'capture'
              ? 'bg-cyan-500/90 border-cyan-200/80 text-slate-950'
              : 'bg-cyan-500/20 border-cyan-400/50 hover:bg-cyan-500/35 text-cyan-100'
          }`}
        >
          <Camera className="w-4 h-4 shrink-0" />
          <span>{capturing ? 'Capturando…' : 'Captura'}</span>
          <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${openMenu === 'capture' ? 'rotate-180' : ''}`} />
        </button>

        <button
          type="button"
          onClick={handleTakeZenitalCapture}
          disabled={capturing}
          title="Captura cenital del tile actual alineada al norte + enlace satelital a Google Maps (O)"
          className="flex items-center gap-2 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 bg-emerald-500/20 border-emerald-400/50 hover:bg-emerald-500/35 text-emerald-100 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          <Compass className="w-4 h-4 shrink-0" />
          <span>Cenital</span>
        </button>

        <button
          type="button"
          onClick={() => toggleMenu('view')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
            openMenu === 'view'
              ? 'bg-sky-500/90 border-sky-300/70 text-white'
              : 'bg-[#0f172a]/80 border-white/15 hover:bg-[#1e293b]/90 text-slate-100'
          }`}
        >
          <Eye className="w-4 h-4 shrink-0" />
          <span>Vista</span>
        </button>

        <button
          type="button"
          onClick={() => toggleMenu('changes')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-2xl border backdrop-blur-md shadow-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${
            openMenu === 'changes'
              ? 'bg-amber-500/90 border-amber-300/70 text-slate-950'
              : 'bg-[#0f172a]/80 border-white/15 hover:bg-[#1e293b]/90 text-slate-100'
          }`}
        >
          <FolderOpen className="w-4 h-4 shrink-0" />
          <span>Cambios</span>
          {totalChangesCount > 0 && (
            <span
              className={`tabular-nums text-xs font-bold ${
                openMenu === 'changes' ? 'text-slate-950/80' : 'text-amber-300'
              }`}
            >
              {totalChangesCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onExit}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-[#0f172a]/80 hover:bg-rose-600/90 backdrop-blur-md border border-white/15 hover:border-rose-400/70 shadow-lg text-sm font-semibold text-slate-100 transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
        >
          <X className="w-4 h-4 shrink-0" />
          <span>Salir</span>
        </button>
      </div>

      {/* Status / Error Toast (brief floating feedback) */}
      {(snapshot.errorMessage || snapshot.statusMessage) && (
        <div
          className={`fixed top-18 left-1/2 -translate-x-1/2 px-4 py-2 rounded-2xl border backdrop-blur-md text-xs font-semibold shadow-2xl transition-opacity ${
            snapshot.errorMessage
              ? 'bg-rose-950/90 border-rose-400/60 text-rose-100'
              : 'bg-[#0f172a]/90 border-sky-400/50 text-sky-100'
          }`}
        >
          {snapshot.errorMessage ?? snapshot.statusMessage}
        </div>
      )}

      {/* Floating 3D Area Hover Tooltip (buildings, plazas, parks, courts, POIs, water) */}
      {openMenu !== 'map' && snapshot.showAreaLabels && snapshot.hoveredArea && (
        <div
          ref={areaTooltipRef}
          data-testid="lab-area-hover-tooltip"
          role="tooltip"
          style={{
            transform: snapshot.hoveredAreaCursor
              ? `translate3d(${Math.round(snapshot.hoveredAreaCursor.x + 16)}px, ${Math.round(snapshot.hoveredAreaCursor.y + 16)}px, 0)`
              : 'translate3d(-9999px, -9999px, 0)',
          }}
          className="fixed top-0 left-0 z-[75] pointer-events-none max-w-[280px] rounded-xl bg-[#0a111d]/92 backdrop-blur-md border border-white/15 shadow-2xl overflow-hidden text-slate-100"
        >
          <div className="flex items-stretch">
            <div
              className="w-1 shrink-0"
              style={{ backgroundColor: snapshot.hoveredArea.accentColor }}
            />
            <div className="px-3 py-2 space-y-1 min-w-0">
              <div
                className={`text-xs font-bold leading-snug break-words ${
                  snapshot.hoveredArea.isUnnamed ? 'text-slate-200' : 'text-white'
                }`}
              >
                {snapshot.hoveredArea.title}
              </div>
              <div className="text-[11px] text-slate-300 leading-snug tabular-nums">
                {snapshot.hoveredArea.subtitle}
              </div>
              {snapshot.hoveredArea.source === 'google_ob' && (
                <div className="text-[10px] text-amber-300/95 leading-snug tabular-nums">
                  Relleno Open Buildings
                  {snapshot.hoveredArea.obConfidence !== undefined && (
                    <span className="text-slate-400">
                      {' '}
                      · conf. {Math.round(snapshot.hoveredArea.obConfidence * 100)}%
                    </span>
                  )}
                </div>
              )}
              {snapshot.hoveredArea.source !== 'google_ob' &&
                snapshot.hoveredArea.heightSource === '2.5d' &&
                snapshot.hoveredArea.heightM !== undefined && (
                <div className="text-[10px] text-emerald-300/95 leading-snug tabular-nums">
                  Google 2.5D ({snapshot.heights25dYear})
                  {snapshot.hoveredArea.osmHeightM !== undefined && (
                    <span className="text-slate-400">
                      {' '}
                      · OSM: {snapshot.hoveredArea.osmHeightM.toFixed(1)} m
                    </span>
                  )}
                </div>
              )}
              {snapshot.hoveredArea.address && (
                <div className="text-[10px] text-sky-200/90 leading-snug">
                  {snapshot.hoveredArea.address}
                </div>
              )}
              {snapshot.hoveredArea.containedPois.length > 0 && (
                <div className="pt-1 border-t border-white/10 space-y-0.5">
                  <div className="text-[10px] font-semibold text-emerald-300/90">
                    En este edificio ({snapshot.hoveredArea.containedPois.length}):
                  </div>
                  {snapshot.hoveredArea.containedPois.slice(0, 5).map((poi, idx) => (
                    <div key={`${poi.name}-${idx}`} className="text-[10px] text-white truncate">
                      {poi.name} <span className="text-slate-400">· {poi.typeLabel}</span>
                    </div>
                  ))}
                  {snapshot.hoveredArea.containedPois.length > 5 && (
                    <div className="text-[9px] text-slate-400">
                      +{snapshot.hoveredArea.containedPois.length - 5} más
                    </div>
                  )}
                </div>
              )}
              {snapshot.hoveredArea.nearbyPois.length > 0 && (
                <div className="pt-1 border-t border-white/10 space-y-0.5">
                  <div className="text-[10px] font-semibold text-slate-400">
                    Cerca / en esta área:
                  </div>
                  {snapshot.hoveredArea.nearbyPois.map((poi, idx) => (
                    <div key={`${poi.name}-${idx}`} className="text-[10px] text-slate-200 truncate">
                      {poi.name} <span className="text-slate-400">· {poi.typeLabel}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Valle de Aburrá 1:1 Lab Map Modal */}
      <LabMapModal
        open={openMenu === 'map'}
        manifest={manifest}
        activeTileKey={snapshot.activeTileKey}
        cameraX={snapshot.cameraX}
        cameraZ={snapshot.cameraZ}
        editedTileSet={editedTileSet}
        loadingTile={snapshot.loadingTile}
        regionTeleports={regionTeleports}
        tunnelDepressedTeleports={tunnelDepressedTeleports}
        onClose={() => setOpenMenu('none')}
        onJumpToTile={(key) => {
          void controller.jumpToTile(key);
        }}
        onJumpToLatLng={(lat, lng, label) => {
          void controller.jumpToLatLng(lat, lng, label);
        }}
        getOsmAreaAtWorldXZ={(wx, wz) => controller.getAreaAtWorldXZ(wx, wz)}
        getLoadedTile={(key) => controller.getLoadedTile(key)}
        getLoadedHeightGrid={(key) => controller.getLoadedHeightGrid(key)}
        heights25d={controller.getBuildingHeights25dDataset()}
        use25dHeights={controller.isUsing25dHeights()}
      />

      {/* Capture Mode Popover */}
      {openMenu === 'capture' && (
        <div
          data-testid="lab-capture-popover"
          className={`fixed top-18 right-4 w-72 p-4 space-y-2.5 ${panelClass}`}
          onPointerDown={stopProp}
          onWheel={stopProp}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Tipo de captura</h3>
            <button
              type="button"
              onClick={() => setOpenMenu('none')}
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label="Cerrar captura"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            data-testid="lab-capture-all-btn"
            disabled={capturing}
            onClick={() => handleTakeDiagnosticCapture('all')}
            className="w-full flex items-start gap-3 p-3 rounded-xl border bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-400/45 text-left transition-colors cursor-pointer disabled:opacity-50"
          >
            <Camera className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-cyan-100">Todas las vías</div>
              <div className="text-[11px] text-slate-300 leading-snug">
                Incluye vías, cruces, puentes y conflictos visibles.
              </div>
            </div>
          </button>

          <button
            type="button"
            data-testid="lab-capture-tunnels-btn"
            disabled={capturing}
            onClick={() => handleTakeDiagnosticCapture('tunnels')}
            className="w-full flex items-start gap-3 p-3 rounded-xl border bg-purple-500/15 hover:bg-purple-500/25 border-purple-400/50 text-left transition-colors cursor-pointer disabled:opacity-50"
          >
            <Route className="w-4 h-4 text-purple-300 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-purple-100">Túneles y deprimidos</div>
              <div className="text-[11px] text-slate-300 leading-snug">
                Ignora vías sobre tierra; incluye portales, gálibo, perfiles, cadenas y muros de trinchera.
              </div>
            </div>
          </button>
        </div>
      )}

      {/* View Options Popover */}
      {openMenu === 'view' && (
        <div
          className={`fixed top-18 right-4 w-72 p-4 space-y-3 ${panelClass}`}
          onPointerDown={stopProp}
          onWheel={stopProp}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Qué ver en el mapa</h3>
            <button
              type="button"
              onClick={() => setOpenMenu('none')}
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label="Cerrar vista"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => controller.toggleBuildingsVisible()}
              className={`flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                snapshot.buildingsVisible
                  ? 'bg-sky-500/20 border-sky-400/60 text-white'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
              }`}
            >
              <Building2 className="w-4 h-4" />
              <span>Edificios</span>
            </button>

            <button
              type="button"
              onClick={() => controller.toggleTreesVisible()}
              className={`flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                snapshot.treesVisible
                  ? 'bg-sky-500/20 border-sky-400/60 text-white'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
              }`}
            >
              <Trees className="w-4 h-4" />
              <span>Árboles</span>
            </button>

            <button
              type="button"
              onClick={() => controller.toggleTileBorders()}
              className={`flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                snapshot.showTileBorders
                  ? 'bg-sky-500/20 border-sky-400/60 text-white'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
              }`}
            >
              <Grid className="w-4 h-4" />
              <span>Bordes</span>
            </button>

            <button
              type="button"
              onClick={() => controller.toggleSlopeColors()}
              className={`flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                snapshot.showSlopeColors
                  ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
              }`}
            >
              <Activity className="w-4 h-4" />
              <span>Pendiente</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="lab-toggle-25d-heights-btn"
            aria-pressed={snapshot.heights25dEnabled && snapshot.heights25dLoaded}
            disabled={!snapshot.heights25dLoaded}
            onClick={() => controller.toggleBuildingHeights25d()}
            className={`w-full flex items-center justify-between gap-2 py-2.5 px-3.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer disabled:opacity-50 ${
              snapshot.heights25dEnabled && snapshot.heights25dLoaded
                ? 'bg-emerald-500/20 border-emerald-400/65 text-emerald-100'
                : 'bg-white/5 hover:bg-white/10 border-white/15 text-slate-200'
            }`}
          >
            <span className="flex flex-col items-start text-left leading-tight">
              <span className="flex items-center gap-2">
                <Building2 className="w-4 h-4" />
                <span>Alturas 2.5D bakeadas</span>
              </span>
              <span className="text-[10px] font-normal text-slate-300/80 pl-6 tabular-nums">
                {snapshot.heights25dTotalCount > 0
                  ? `${snapshot.heights25dYear} · ${Math.round((snapshot.heights25dMatchedCount / Math.max(1, snapshot.heights25dTotalCount)) * 100)}% edificios`
                  : `${snapshot.heights25dYear} · Local offline`}
              </span>
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                snapshot.heights25dEnabled && snapshot.heights25dLoaded
                  ? 'bg-emerald-400/30 text-emerald-100'
                  : 'bg-white/10 text-slate-400'
              }`}
            >
              {snapshot.heights25dEnabled && snapshot.heights25dLoaded ? 'ON' : 'OFF'}
            </span>
          </button>

          <button
            type="button"
            data-testid="lab-toggle-area-labels-btn"
            aria-pressed={snapshot.showAreaLabels}
            onClick={() => controller.toggleAreaLabels()}
            className={`w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
              snapshot.showAreaLabels
                ? 'bg-sky-500/25 border-sky-400/70 text-white'
                : 'bg-white/5 border-white/15 text-slate-300 hover:bg-white/10'
            }`}
          >
            <Tag className="w-4 h-4" />
            <span>{snapshot.showAreaLabels ? 'Etiquetas al pasar el cursor: Sí' : 'Etiquetas al pasar el cursor: No'}</span>
          </button>

          <button
            type="button"
            onClick={() => controller.toggleTopDown()}
            className={`w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
              snapshot.topDown
                ? 'bg-sky-500/25 border-sky-400/70 text-white'
                : 'bg-white/5 border-white/15 text-slate-200 hover:bg-white/10'
            }`}
          >
            <Compass className="w-4 h-4" />
            <span>{snapshot.topDown ? 'Volver a vista normal (T)' : 'Mirar desde arriba (T)'}</span>
          </button>

          <div className="pt-2 border-t border-white/10 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span>Altura de cámara (R/F)</span>
              <span className="tabular-nums text-sky-300">
                {snapshot.cameraYOffsetM > 0 ? '+' : ''}
                {snapshot.cameraYOffsetM.toFixed(1)} m
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => controller.adjustCameraYOffset(-2)}
                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 cursor-pointer"
                aria-label="Bajar cámara 2 metros"
                title="Bajar enfoque 2 m (F o Shift+rueda)"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>2 m</span>
              </button>
              <button
                type="button"
                onClick={() => controller.resetCameraYOffset()}
                disabled={snapshot.cameraYOffsetM === 0}
                className="flex items-center justify-center py-1.5 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-40 text-xs font-semibold text-slate-200 cursor-pointer"
                aria-label="Restablecer altura de cámara a nivel de suelo"
                title="Volver al nivel del suelo (0 m)"
              >
                <span>Suelo</span>
              </button>
              <button
                type="button"
                onClick={() => controller.adjustCameraYOffset(2)}
                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 cursor-pointer"
                aria-label="Subir cámara 2 metros"
                title="Subir enfoque 2 m (R o Shift+rueda)"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                <span>2 m</span>
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-white/10 space-y-2">
            <button
              type="button"
              onClick={() => controller.toggleExperimentalRoads()}
              className={`w-full flex items-center justify-between gap-2 py-2.5 px-3.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                snapshot.experimentalRoads
                  ? 'bg-amber-500/25 border-amber-400/70 text-amber-100'
                  : 'bg-white/5 hover:bg-white/10 border-white/15 text-slate-200'
              }`}
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4" />
                <span>Experimental (cambios nuevos)</span>
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                  snapshot.experimentalRoads
                    ? 'bg-amber-400/30 text-amber-100'
                    : 'bg-white/10 text-slate-400'
                }`}
              >
                {snapshot.experimentalRoads ? 'ON' : 'OFF'}
              </span>
            </button>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => controller.toggleShowPlantaUnificada()}
                className={`w-full flex items-center justify-between gap-2 py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  snapshot.showPlantaUnificada
                    ? 'bg-cyan-500/25 border-cyan-400/70 text-cyan-100'
                    : 'bg-white/5 hover:bg-white/10 border-white/15 text-slate-200'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Grid className="w-3.5 h-3.5" />
                  <span>Ver planta unificada</span>
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                    snapshot.showPlantaUnificada
                      ? 'bg-cyan-400/30 text-cyan-100'
                      : 'bg-white/10 text-slate-400'
                  }`}
                >
                  {snapshot.showPlantaUnificada ? 'ON' : 'OFF'}
                </span>
              </button>
              {snapshot.showPlantaUnificada && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2 text-[10px] text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-cyan-400 rounded-full" />
                    Suelo
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-orange-400 rounded-full" />
                    Puente L1
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-yellow-400 rounded-full" />
                    Puente L2+
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-purple-400 rounded-full" />
                    Túnel
                  </span>
                </div>
              )}
              {(!snapshot.experimentalComparison || snapshot.experimentalComparison.tileKey !== snapshot.activeTileKey) && (
                <button
                  type="button"
                  onClick={() => controller.refreshExperimentalComparison()}
                  className="w-full py-1.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-[11px] font-medium text-sky-200 transition-colors cursor-pointer"
                >
                  Comparar {snapshot.activeTileKey} (legado vs actual)
                </button>
              )}
            </div>

            {snapshot.experimentalComparison && (
              <div className="rounded-xl bg-black/35 border border-white/10 p-2.5 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between text-slate-300">
                  <span className="font-semibold">
                    Comparar {snapshot.experimentalComparison.tileKey}
                  </span>
                  <button
                    type="button"
                    onClick={() => controller.refreshExperimentalComparison()}
                    className="text-sky-300 hover:text-sky-200 cursor-pointer"
                  >
                    Actualizar
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1 text-slate-400 font-semibold border-b border-white/10 pb-1">
                  <span>Métrica</span>
                  <span className="text-right">Legado</span>
                  <span className="text-right text-amber-300">Actual</span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-slate-200 tabular-nums">
                  <span>Cruces</span>
                  <span className="text-right">{snapshot.experimentalComparison.classic.junctions}</span>
                  <span className="text-right text-amber-200 font-semibold">
                    {snapshot.experimentalComparison.experimental.junctions}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-slate-200 tabular-nums">
                  <span>Conflictos</span>
                  <span className="text-right">{snapshot.experimentalComparison.classic.conflicts}</span>
                  <span className="text-right text-amber-200 font-semibold">
                    {snapshot.experimentalComparison.experimental.conflicts}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-slate-200 tabular-nums">
                  <span>Revisar zona</span>
                  <span className="text-right">{snapshot.experimentalComparison.classic.auditTotal}</span>
                  <span className="text-right text-amber-200 font-semibold">
                    {snapshot.experimentalComparison.experimental.auditTotal}
                  </span>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => controller.auditCurrentTile()}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-fuchsia-500/20 hover:bg-fuchsia-500/30 border border-fuchsia-400/40 text-xs font-semibold text-fuchsia-100 transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>Buscar fallos en esta zona</span>
            </button>

            {snapshot.auditSummary && (
              <div className="pt-1 space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-slate-300">
                  <span className="font-semibold">Zona {snapshot.auditSummary.tileKey}</span>
                  <button
                    type="button"
                    onClick={() => controller.clearAuditOverlay()}
                    className="text-sky-300 hover:text-sky-200 cursor-pointer"
                  >
                    Ocultar marcas
                  </button>
                </div>
                {snapshot.auditSummary.total === 0 ? (
                  <p className="text-emerald-300">Todo se ve bien en esta zona.</p>
                ) : (
                  <div className="grid grid-cols-2 gap-1 text-[11px] text-slate-200">
                    {(Object.entries(snapshot.auditSummary.counts) as Array<[InvariantId, number]>).map(([id, cnt]) => {
                      const [r, g, b] = INVARIANT_COLORS[id];
                      return (
                        <div key={id} className="flex items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 truncate">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{
                                backgroundColor: `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`,
                              }}
                            />
                            {id}
                          </span>
                          <span className="tabular-nums font-semibold">{cnt}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Changes / Save Popover */}
      {openMenu === 'changes' && (
        <div
          className={`fixed top-18 right-4 w-80 max-h-[65vh] flex flex-col p-4 space-y-3 ${panelClass}`}
          onPointerDown={stopProp}
          onWheel={stopProp}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Mis cambios</h3>
            <button
              type="button"
              onClick={() => setOpenMenu('none')}
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label="Cerrar cambios"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed">
            Los cambios se guardan separados por tile. Descarga cada archivo en{' '}
            <span className="text-amber-200 font-semibold">public/maps/aburra/edits/</span>.
          </p>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!snapshot.editFiles.some((f) => f.tileId === snapshot.activeTileKey)}
              onClick={() => handleDownloadTile(snapshot.activeTileKey)}
              className="flex-1 flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Descargar {snapshot.activeTileKey}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>Cargar</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFile}
              className="hidden"
            />
          </div>

          {snapshot.editFiles.length > 0 && (
            <div className="flex items-center gap-2">
              {snapshot.undownloadedTiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleDownloadBatch(true)}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-[11px] font-semibold text-amber-100 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Pendientes ({snapshot.undownloadedTiles.length})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => handleDownloadBatch(false)}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 text-[11px] font-semibold text-emerald-100 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Todos los tiles ({snapshot.editFiles.length})</span>
              </button>
            </div>
          )}

          {downloadFeedback && <p className="text-[11px] text-emerald-300 font-medium">{downloadFeedback}</p>}
          {importError && <p className="text-xs text-rose-300">{importError}</p>}

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {snapshot.editFiles.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-6">
                Todavía no has cambiado nada. Dibuja una calle para empezar.
              </p>
            ) : (
              snapshot.editFiles.map((file) => {
                const dirty = undownloadedSet.has(file.tileId);
                const cNew = file.newRoads.length;
                const cMod = file.modifiedRoads.length;
                const cDel = file.deletedRoadIds.length;
                const cTer = file.terrainEdits.length;
                return (
                  <div key={file.tileId} className="pt-2.5 border-t border-white/10 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          void controller.jumpToTile(file.tileId);
                          setOpenMenu('none');
                        }}
                        className="font-semibold text-sky-300 hover:underline cursor-pointer flex items-center gap-1.5 min-w-0 truncate"
                      >
                        <span className="truncate">Tile {file.tileId}</span>
                        {dirty && (
                          <span className="text-[10px] font-semibold text-amber-300 shrink-0">· sin guardar</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadTile(file.tileId)}
                        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 text-[11px] font-semibold text-sky-100 cursor-pointer shrink-0 whitespace-nowrap"
                        title={`Descargar ${file.tileId}.json`}
                      >
                        <Download className="w-3 h-3" />
                        <span>{file.tileId}.json</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-300 tabular-nums">
                      {cNew > 0 && <span className="text-emerald-300">+{cNew} nueva{cNew === 1 ? '' : 's'}</span>}
                      {cMod > 0 && <span className="text-sky-300">~{cMod} edit.</span>}
                      {cDel > 0 && <span className="text-rose-300">-{cDel} borr.</span>}
                      {cTer > 0 && <span className="text-amber-300">{cTer} terreno</span>}
                    </div>

                    <div className="space-y-1.5 text-[11px] text-slate-200">
                      {file.newRoads.map((r) => (
                        <div key={r.id} className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => controller.editStore.toggleItemEnabled(file.tileId, 'new', r.id, !r.enabled)}
                            className="text-slate-300 hover:text-white cursor-pointer shrink-0"
                            title={r.enabled ? 'Ocultar cambio' : 'Mostrar cambio'}
                          >
                            {r.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                          </button>
                          <span className={`flex-1 truncate ${r.enabled ? '' : 'line-through opacity-45'}`}>
                            {r.summary}
                          </span>
                          <button
                            type="button"
                            onClick={() => controller.editStore.removeItem(file.tileId, 'new', r.id)}
                            className="text-rose-400 hover:text-rose-200 cursor-pointer shrink-0"
                            title="Quitar este cambio"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      {file.modifiedRoads.map((m) => (
                        <div key={m.osmId} className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              controller.editStore.toggleItemEnabled(file.tileId, 'modified', m.osmId, !m.enabled)
                            }
                            className="text-slate-300 hover:text-white cursor-pointer shrink-0"
                          >
                            {m.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                          </button>
                          <span className={`flex-1 truncate ${m.enabled ? '' : 'line-through opacity-45'}`}>
                            {m.summary}
                          </span>
                          <button
                            type="button"
                            onClick={() => controller.editStore.removeItem(file.tileId, 'modified', m.osmId)}
                            className="text-rose-400 hover:text-rose-200 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      {file.deletedRoadIds.map((d) => (
                        <div key={d.osmId} className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              controller.editStore.toggleItemEnabled(file.tileId, 'deleted', d.osmId, !d.enabled)
                            }
                            className="text-slate-300 hover:text-white cursor-pointer shrink-0"
                          >
                            {d.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                          </button>
                          <span className={`flex-1 truncate ${d.enabled ? '' : 'line-through opacity-45'}`}>
                            {d.summary}
                          </span>
                          <button
                            type="button"
                            onClick={() => controller.editStore.removeItem(file.tileId, 'deleted', d.osmId)}
                            className="text-rose-400 hover:text-rose-200 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      {file.terrainEdits.map((t) => (
                        <div key={t.id} className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              controller.editStore.toggleItemEnabled(file.tileId, 'terrain', t.id, !t.enabled)
                            }
                            className="text-slate-300 hover:text-white cursor-pointer shrink-0"
                          >
                            {t.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 opacity-45" />}
                          </button>
                          <span className={`flex-1 truncate ${t.enabled ? '' : 'line-through opacity-45'}`}>
                            {t.summary}
                          </span>
                          <button
                            type="button"
                            onClick={() => controller.editStore.removeItem(file.tileId, 'terrain', t.id)}
                            className="text-rose-400 hover:text-rose-200 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {snapshot.editFiles.length > 0 && (
            <button
              type="button"
              onClick={() => controller.clearAllDrafts()}
              className="w-full py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-xs font-semibold text-rose-200 transition-colors cursor-pointer"
            >
              Reiniciar y borrar borradores locales
            </button>
          )}
        </div>
      )}

      {/* Contextual Floating Road Card (ONLY visible when a road is selected & side menu closed) */}
      {selectedRoad && openMenu === 'none' && (
        <div
          className={`fixed top-18 right-4 w-76 max-h-[68vh] flex flex-col p-4 space-y-3 ${panelClass}`}
          onPointerDown={stopProp}
          onWheel={stopProp}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white leading-tight">
                {getRoadPreset(selectedRoad.roadClass).label}
              </h3>
              <p className="text-[11px] text-slate-300 mt-0.5 tabular-nums">
                {selectedRoad.label} · {selectedRoad.widthM.toFixed(1)} m · Zona {selectedRoad.tileKey}
                {selectedRoad.bridge ? ' · Puente' : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => controller.selectRoadById(null)}
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label="Cerrar tarjeta de calle"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {snapshot.selectedSegmentRange?.isPartial && (
            <div className="flex items-center gap-1 p-1 rounded-xl bg-black/35 border border-white/10">
              <button
                type="button"
                onClick={() => controller.setEditSegmentOnly(true)}
                className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  snapshot.editSegmentOnly ? 'bg-amber-400/90 text-slate-950' : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                Solo tramo ({Math.round(snapshot.selectedSegmentRange.lengthM)} m)
              </button>
              <button
                type="button"
                onClick={() => controller.setEditSegmentOnly(false)}
                className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  !snapshot.editSegmentOnly ? 'bg-sky-500/90 text-white' : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                Toda la calle
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {/* Road Type Selector */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-300 block">Tipo de calle</label>
              <select
                value={selectedRoad.roadClass}
                onChange={(e) => {
                  const cls = Number(e.target.value) as RoadClassId;
                  controller.upgradeSelectedRoad({ roadClass: cls, widthM: getRoadPreset(cls).widthM });
                }}
                className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white focus:border-sky-400 outline-none"
              >
                {LAB_ROAD_TYPES.map((t) => (
                  <option key={t.roadClass} value={t.roadClass}>
                    {t.label} ({t.widthM.toFixed(1)} m)
                  </option>
                ))}
              </select>
            </div>

            {/* Width Slider */}
            <label className="block space-y-1">
              <span className="flex items-center justify-between text-[11px] text-slate-300">
                <span className="font-semibold">Ancho</span>
                <span className="tabular-nums text-white font-semibold">{selectedRoad.widthM.toFixed(1)} m</span>
              </span>
              <input
                type="range"
                min={2.5}
                max={20}
                step={0.5}
                value={selectedRoad.widthM}
                onChange={(e) => controller.upgradeSelectedRoad({ widthM: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>

            {/* Big Friendly Toggles for Sidewalks, Bridge, Tunnel */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => controller.upgradeSelectedRoad({ sidewalkLeft: !selectedRoad.sidewalkLeft })}
                className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  selectedRoad.sidewalkLeft
                    ? 'bg-sky-500/25 border-sky-400/60 text-white'
                    : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                }`}
              >
                Andén izq.
              </button>
              <button
                type="button"
                onClick={() => controller.upgradeSelectedRoad({ sidewalkRight: !selectedRoad.sidewalkRight })}
                className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  selectedRoad.sidewalkRight
                    ? 'bg-sky-500/25 border-sky-400/60 text-white'
                    : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                }`}
              >
                Andén der.
              </button>
              <button
                type="button"
                onClick={() =>
                  controller.upgradeSelectedRoad({
                    bridge: !selectedRoad.bridge,
                    tunnel: false,
                  })
                }
                className={`col-span-2 py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  selectedRoad.bridge
                    ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                    : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                }`}
              >
                Puente
              </button>
            </div>

            {/* Collapsible Height Tools (keeps card simple while preserving every control) */}
            <div className="pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setShowHeightsPanel((v) => !v)}
                className="w-full flex items-center justify-between py-1 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Ruler className="w-3.5 h-3.5 text-sky-300" />
                  Alturas y nodos ({selectedRoad.points.length})
                </span>
                {showHeightsPanel ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showHeightsPanel && (
                <div className="mt-2.5 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => controller.smoothSelectedRoadHeights()}
                      className="py-1.5 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-[11px] font-semibold cursor-pointer"
                    >
                      Suavizar
                    </button>
                    <button
                      type="button"
                      onClick={() => controller.applyConstantSlopeToSelectedRoad()}
                      className="py-1.5 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-[11px] font-semibold cursor-pointer"
                    >
                      Pendiente recta
                    </button>
                  </div>

                  {snapshot.selectedNodeIndex !== null && (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => controller.levelSelectedNodeJunction()}
                        className="py-1.5 px-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-[11px] font-semibold text-sky-100 cursor-pointer"
                      >
                        Nivelar cruce
                      </button>
                      <button
                        type="button"
                        onClick={() => controller.deleteSelectedNode()}
                        className="py-1.5 px-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-[11px] font-semibold text-rose-200 cursor-pointer"
                      >
                        Quitar punto
                      </button>
                    </div>
                  )}

                  {adjacentSlopes && (adjacentSlopes.prev || adjacentSlopes.next) && (
                    <p className="text-[11px] text-amber-200 tabular-nums">
                      Pendientes vecinas: {adjacentSlopes.prev ?? '—'}% / {adjacentSlopes.next ?? '—'}%
                    </p>
                  )}

                  <div className="max-h-32 overflow-y-auto space-y-1.5 pr-1">
                    {selectedRoad.points.map((pt, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <span
                          className={
                            idx === snapshot.selectedNodeIndex ? 'text-amber-300 font-bold' : 'text-slate-400'
                          }
                        >
                          Punto {idx + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step={0.5}
                            value={pt.y !== undefined ? Number(pt.y.toFixed(1)) : ''}
                            placeholder="suelo"
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              if (Number.isFinite(val)) controller.setSelectedNodeHeight(idx, val);
                            }}
                            className="w-20 px-2 py-1 rounded-lg bg-black/40 border border-white/15 text-right text-white"
                          />
                          <span className="text-slate-400 text-[11px]">m</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => controller.deleteSelectedRoad()}
            className="w-full py-2.5 px-4 rounded-xl bg-rose-500/85 hover:bg-rose-500 text-xs font-bold text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            <span>
              {snapshot.editSegmentOnly && snapshot.selectedSegmentRange?.isPartial
                ? 'Quitar solo este tramo'
                : 'Quitar toda la calle'}
            </span>
          </button>
        </div>
      )}

      {/* Bottom Floating Game Dock */}
      <div
        className="pointer-events-auto fixed bottom-4 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 max-w-[96vw]"
        onPointerDown={stopProp}
        onWheel={stopProp}
      >
        {/* Live Preview Metrics (ONLY while actually drawing a road) */}
        {snapshot.previewMetrics && (
          <div
            className={`px-4 py-1.5 rounded-2xl border backdrop-blur-md shadow-xl text-xs font-semibold flex items-center gap-3 tabular-nums ${
              snapshot.previewMetrics.valid
                ? 'bg-emerald-950/85 border-emerald-400/50 text-emerald-100'
                : 'bg-rose-950/90 border-rose-400/60 text-rose-100'
            }`}
          >
            <span>{snapshot.previewMetrics.valid ? 'Bien' : 'No cabe aquí'}</span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>{snapshot.previewMetrics.lengthM.toFixed(0)} m</span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>{snapshot.previewMetrics.maxSlopePct.toFixed(0)}% subida</span>
            <span aria-hidden="true" className="opacity-40">·</span>
            <span>{Math.round(snapshot.previewMetrics.angleDeg)}°</span>
            {snapshot.previewMetrics.autoBridge && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-sky-200">
                  {snapshot.previewMetrics.autoBridgeReason
                    ? `Puente (${snapshot.previewMetrics.autoBridgeReason})`
                    : 'Puente'}
                </span>
              </>
            )}
            {snapshot.previewMetrics.autoBridge && (snapshot.previewMetrics.pillarCount ?? 0) > 0 && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-cyan-200">
                  {snapshot.previewMetrics.pillarCount} col.
                  {(snapshot.previewMetrics.pillarShiftedCount ?? 0) > 0
                    ? ` (${snapshot.previewMetrics.pillarShiftedCount} mov.)`
                    : ''}
                </span>
              </>
            )}
            {snapshot.previewMetrics.autoBridge && (snapshot.previewMetrics.pillarSkippedCount ?? 0) > 0 && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-amber-300">
                  {snapshot.previewMetrics.pillarSkippedCount} omit.
                </span>
              </>
            )}
            {snapshot.snapLabel && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-amber-200">{snapshot.snapLabel}</span>
              </>
            )}
            {snapshot.previewMetrics.reasons.length > 0 && (
              <>
                <span aria-hidden="true" className="opacity-40">·</span>
                <span className="text-rose-200">{snapshot.previewMetrics.reasons[0]}</span>
              </>
            )}
          </div>
        )}

        {/* Quiet Hover Road Preview (when no road is selected) */}
        {!selectedRoad && !snapshot.previewMetrics && snapshot.hoveredRoad && (
          <div className="px-3.5 py-1 rounded-xl bg-[#0f172a]/75 backdrop-blur-md border border-white/10 text-xs text-slate-200 tabular-nums">
            {getRoadPreset(snapshot.hoveredRoad.roadClass).label} · {snapshot.hoveredRoad.widthM.toFixed(1)} m · {snapshot.hoveredRoad.label}
          </div>
        )}

        {/* Contextual Sub-Bar: Build Road Picker */}
        {snapshot.tool === 'build' && (
          <div className="relative flex flex-col items-center gap-2">
            {/* Optional Alignment Popover (Imán, 15°, Guías) */}
            {showSnapOptions && (
              <div className="flex items-center gap-1.5 p-1.5 rounded-2xl bg-[#0f172a]/90 backdrop-blur-md border border-white/15 shadow-xl">
                <button
                  type="button"
                  onClick={() => controller.toggleSnapToRoads()}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    snapshot.snapToRoads ? 'bg-amber-400/25 text-amber-200' : 'text-slate-400 hover:bg-white/10'
                  }`}
                >
                  <Magnet className="w-3.5 h-3.5" />
                  <span>Pegar a calles</span>
                </button>
                <button
                  type="button"
                  onClick={() => controller.toggleSnapAngles15()}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    snapshot.snapAngles15 ? 'bg-fuchsia-400/25 text-fuchsia-200' : 'text-slate-400 hover:bg-white/10'
                  }`}
                >
                  Ángulos 15°
                </button>
                <button
                  type="button"
                  onClick={() => controller.toggleSnapGuides()}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    snapshot.snapGuides ? 'bg-sky-400/25 text-sky-200' : 'text-slate-400 hover:bg-white/10'
                  }`}
                >
                  Guías rectas
                </button>
              </div>
            )}

            {/* Optional Customizable Road Panel */}
            {showBuildCustom && (
              <div className="flex flex-wrap items-center gap-3 px-3.5 py-2 rounded-2xl bg-[#0f172a]/92 backdrop-blur-md border border-white/15 shadow-xl text-xs">
                <label className="flex items-center gap-2 text-slate-200 whitespace-nowrap">
                  <span className="font-semibold text-slate-300">Ancho</span>
                  <input
                    type="range"
                    min={2.5}
                    max={24}
                    step={0.5}
                    value={snapshot.buildEffectiveWidthM}
                    onChange={(e) => controller.setBuildCustomWidth(Number(e.target.value))}
                    className="w-24 accent-sky-400"
                  />
                  <span className="tabular-nums font-bold text-white w-11">
                    {snapshot.buildEffectiveWidthM.toFixed(1)} m
                  </span>
                </label>

                <span aria-hidden="true" className="w-px h-5 bg-white/15" />

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => controller.setBuildSidewalkLeft(!snapshot.buildSidewalkLeft)}
                    className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      snapshot.buildSidewalkLeft
                        ? 'bg-sky-500/25 border-sky-400/60 text-white'
                        : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                    }`}
                  >
                    Andén izq.
                  </button>
                  <button
                    type="button"
                    onClick={() => controller.setBuildSidewalkRight(!snapshot.buildSidewalkRight)}
                    className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      snapshot.buildSidewalkRight
                        ? 'bg-sky-500/25 border-sky-400/60 text-white'
                        : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                    }`}
                  >
                    Andén der.
                  </button>
                  <button
                    type="button"
                    onClick={() => controller.setBuildOneway(snapshot.buildOneway === 0 ? 1 : 0)}
                    className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      snapshot.buildOneway !== 0
                        ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                        : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                    }`}
                  >
                    {snapshot.buildOneway !== 0 ? '1 sentido' : '2 sentidos'}
                  </button>
                </div>
              </div>
            )}

            {/* Draw Modes + Elevation Mode + Height + Customize + Snap Button */}
            <div className="flex flex-wrap items-center justify-center gap-2 px-2.5 py-1.5 rounded-2xl bg-[#0f172a]/85 backdrop-blur-md border border-white/15 shadow-xl">
              <div className="flex items-center gap-1">
                {DRAW_MODES.map((dm) => {
                  const Icon = dm.icon;
                  const active = snapshot.drawMode === dm.id;
                  return (
                    <button
                      key={dm.id}
                      type="button"
                      onClick={() => controller.setDrawMode(dm.id)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                        active ? 'bg-emerald-500/85 text-white shadow-sm' : 'text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{dm.label}</span>
                    </button>
                  );
                })}
              </div>

              <span aria-hidden="true" className="w-px h-5 bg-white/15" />

              <div className="flex items-center gap-0.5">
                {ELEVATION_MODES.map((em) => {
                  const active = snapshot.buildElevationMode === em.id;
                  return (
                    <button
                      key={em.id}
                      type="button"
                      onClick={() => controller.setBuildElevationMode(em.id)}
                      className={`px-2 py-1.5 rounded-xl text-[11px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                        active ? 'bg-sky-500/85 text-white shadow-sm' : 'text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {em.label}
                    </button>
                  );
                })}
              </div>

              <span aria-hidden="true" className="w-px h-5 bg-white/15" />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => controller.adjustElevationOffset(-1)}
                  className="p-1.5 rounded-xl hover:bg-white/10 text-slate-200 cursor-pointer"
                  title="Bajar 1 metro (Av Pág)"
                  aria-label="Bajar altura"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <span className="min-w-[42px] text-center text-xs font-bold tabular-nums text-amber-300">
                  {snapshot.elevationOffsetM > 0 ? `+${snapshot.elevationOffsetM}` : snapshot.elevationOffsetM} m
                </span>
                <button
                  type="button"
                  onClick={() => controller.adjustElevationOffset(1)}
                  className="p-1.5 rounded-xl hover:bg-white/10 text-slate-200 cursor-pointer"
                  title="Subir 1 metro (Re Pág)"
                  aria-label="Subir altura"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </div>

              <span aria-hidden="true" className="w-px h-5 bg-white/15" />

              <button
                type="button"
                onClick={() => setShowBuildCustom((v) => !v)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  showBuildCustom ? 'bg-sky-500/30 text-sky-100' : 'text-slate-300 hover:bg-white/10'
                }`}
                title="Personalizar ancho, andenes y sentido"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Ajustar</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSnapOptions((v) => !v)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  showSnapOptions ? 'bg-sky-500/30 text-sky-100' : 'text-slate-300 hover:bg-white/10'
                }`}
                title="Ayudas de alineación"
              >
                <Magnet className="w-3.5 h-3.5" />
                <span>Ayudas ({activeSnapCount})</span>
              </button>
            </div>

            {/* 6 Road Type Cards */}
            <div className="flex items-center gap-1.5 p-1.5 rounded-2xl bg-[#0f172a]/85 backdrop-blur-md border border-white/15 shadow-xl overflow-x-auto max-w-[94vw]">
              {LAB_ROAD_TYPES.map((rt) => {
                const active = snapshot.roadClass === rt.roadClass;
                return (
                  <button
                    key={rt.roadClass}
                    type="button"
                    onClick={() => controller.setRoadClass(rt.roadClass)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-sky-500/25 border-sky-400/75 text-white shadow-sm'
                        : 'bg-white/5 border-transparent text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    <span
                      className="w-3 h-7 rounded-full shrink-0"
                      style={{ backgroundColor: rt.color }}
                      aria-hidden="true"
                    />
                    <span className="flex flex-col leading-tight">
                      <span className="text-xs font-bold">{rt.label}</span>
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        {rt.widthM.toFixed(0)} m · Tecla {rt.hotkey}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Contextual Sub-Bar: Demolish Scope */}
        {snapshot.tool === 'demolish' && (
          <div className="flex items-center gap-1.5 p-1.5 rounded-2xl bg-[#0f172a]/85 backdrop-blur-md border border-rose-400/35 shadow-xl">
            <button
              type="button"
              onClick={() => controller.setDemolishScope('segment')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                snapshot.demolishScope === 'segment'
                  ? 'bg-rose-500/90 text-white shadow-sm'
                  : 'text-slate-300 hover:bg-white/10'
              }`}
            >
              Solo tramo
            </button>
            <button
              type="button"
              onClick={() => controller.setDemolishScope('whole')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                snapshot.demolishScope === 'whole'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'text-slate-300 hover:bg-white/10'
              }`}
            >
              Vía completa (aislada)
            </button>
          </div>
        )}

        {/* Contextual Sub-Bar: Terrain Brush */}
        {snapshot.tool === 'terrain' && (
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#0f172a]/85 backdrop-blur-md border border-white/15 shadow-xl">
            <div className="flex items-center gap-1">
              {TERRAIN_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => controller.setTerrainBrushMode(m.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    snapshot.terrainBrushMode === m.id
                      ? 'bg-emerald-500/85 text-white'
                      : 'text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <span aria-hidden="true" className="w-px h-5 bg-white/15" />

            <label className="flex items-center gap-2 text-xs text-slate-300 whitespace-nowrap">
              <PencilRuler className="w-3.5 h-3.5" />
              <span>Tamaño</span>
              <input
                type="range"
                min={8}
                max={80}
                value={snapshot.terrainBrushRadiusM}
                onChange={(e) => controller.setTerrainBrushRadius(Number(e.target.value))}
                className="w-24 accent-emerald-400"
              />
              <span className="tabular-nums text-white font-semibold w-9">{snapshot.terrainBrushRadiusM} m</span>
            </label>

            <label className="flex items-center gap-2 text-xs text-slate-300 whitespace-nowrap">
              <Plus className="w-3.5 h-3.5" />
              <span>Fuerza</span>
              <input
                type="range"
                min={0.4}
                max={5}
                step={0.2}
                value={snapshot.terrainBrushStrength}
                onChange={(e) => controller.setTerrainBrushStrength(Number(e.target.value))}
                className="w-20 accent-emerald-400"
              />
              <span className="tabular-nums text-white font-semibold w-7">
                {snapshot.terrainBrushStrength.toFixed(1)}
              </span>
            </label>
          </div>
        )}

        {/* Primary Game Tool Dock */}
        <div className="flex items-center gap-1 p-1.5 rounded-2xl bg-[#0f172a]/85 backdrop-blur-md border border-white/15 shadow-2xl overflow-x-auto max-w-[96vw]">
          {DOCK_TOOLS.map((t) => {
            const Icon = t.icon;
            const active = snapshot.tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => controller.setTool(t.id)}
                title={`${t.label} (${t.hotkey})`}
                className={`flex flex-col items-center justify-center gap-1 min-w-[66px] px-3 py-2 rounded-xl transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  active
                    ? t.danger
                      ? 'bg-rose-500/90 text-white shadow-md'
                      : 'bg-sky-500/90 text-white shadow-md'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-semibold leading-none">{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Quiet One-Line Friendly Tip */}
        <p className="text-[11px] text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] text-center px-2">
          {TOOL_TIP[snapshot.tool]}
        </p>
      </div>

      {/* Diagnostic Screenshot Preview Modal */}
      {diagnosticCapture && (
        <div
          className="pointer-events-auto fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4"
          onPointerDown={stopProp}
          onWheel={stopProp}
          role="dialog"
          aria-modal="true"
          aria-label="Captura diagnóstica de vías"
        >
          <div
            className={`flex flex-col w-full max-w-6xl max-h-[92vh] rounded-2xl bg-[#0b1120] border shadow-2xl overflow-hidden ${
              diagnosticCapture.captureMode === 'tunnels' ? 'border-purple-400/50' : 'border-cyan-400/40'
            }`}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                {diagnosticCapture.captureMode === 'tunnels' ? (
                  <Route className="w-4 h-4 text-purple-300 shrink-0" />
                ) : diagnosticCapture.viewKind === 'zenital' ? (
                  <Compass className="w-4 h-4 text-emerald-300 shrink-0" />
                ) : (
                  <Camera className="w-4 h-4 text-cyan-300 shrink-0" />
                )}
                <h2 className="text-sm font-bold text-white whitespace-nowrap">
                  {diagnosticCapture.captureMode === 'tunnels'
                    ? 'Captura: Túneles y deprimidos'
                    : diagnosticCapture.viewKind === 'zenital'
                      ? 'Captura cenital (N↑)'
                      : 'Captura diagnóstica'}
                </h2>
                <span className="text-xs text-slate-300 tabular-nums whitespace-nowrap">
                  {diagnosticCapture.visibleRoadCount}{' '}
                  {diagnosticCapture.captureMode === 'tunnels' ? 'vías subt./depr.' : 'vías'} ·{' '}
                  {diagnosticCapture.junctionCount} cruces ·{' '}
                  <span className={diagnosticCapture.conflictCount > 0 ? 'text-rose-300 font-semibold' : 'text-emerald-300'}>
                    {diagnosticCapture.conflictCount} conflictos
                  </span>
                </span>
                {diagnosticCapture.centerLatLng && (
                  <span className="text-[11px] text-emerald-300 tabular-nums whitespace-nowrap">
                    {diagnosticCapture.centerLatLng.lat.toFixed(5)}, {diagnosticCapture.centerLatLng.lng.toFixed(5)}
                  </span>
                )}
                <span className="text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                  {diagnosticCapture.width}×{diagnosticCapture.height}px
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDiagnosticCapture(null)}
                className="p-1.5 rounded-xl hover:bg-white/10 text-slate-300 cursor-pointer"
                aria-label="Cerrar captura"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-auto bg-[#050811] p-3 flex items-start justify-center">
              <img
                src={diagnosticCapture.dataUrl}
                alt={
                  diagnosticCapture.captureMode === 'tunnels'
                    ? 'Captura diagnóstica exclusiva del sistema de túneles y vías deprimidas'
                    : 'Captura diagnóstica de las vías visibles con metadatos'
                }
                className="max-w-full h-auto rounded-lg border border-white/10 shadow-xl"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-white/10 bg-[#0b1120]">
              <div className="text-xs text-cyan-200 min-h-[1rem]">
                {captureFeedback ?? 'Pega esta imagen directamente en el chat (Ctrl+V) o descárgala.'}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {diagnosticCapture.googleMapsUrl && (
                  <>
                    <a
                      href={diagnosticCapture.googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-bold text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir en Google Maps</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyMapsUrl()}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/45 text-xs font-semibold text-emerald-100 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Copiar link Maps</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyCaptureImage()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-xs font-bold text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {captureFeedback?.includes('Imagen copiada') ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>Copiar imagen</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCapture}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyCaptureText()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar texto</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDiagnosticCapture(null)}
                  className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-xs font-semibold text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
