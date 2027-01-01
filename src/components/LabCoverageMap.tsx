import React, { useEffect, useMemo, useRef, useState } from 'react';
import coberturaRaw from '../../docs/aburra/tester-conduccion/cobertura.json';
import type { AburraManifest } from '../world/streaming/types';

interface CoberturaTileEntry {
  lote: string;
  estado: 'escaneado' | 'pendiente';
  gen: number | null;
  peaton: boolean;
  criticas: number | null;
  altas: number | null;
  medias: number | null;
  total: number | null;
}

interface CoberturaLoteSummary {
  id: string;
  region: string;
  nombre: string;
  prioridad: string;
  estado: 'escaneado' | 'pendiente';
  tiles_count: number;
  gen: number | null;
  fecha: string | null;
  peaton: boolean;
  criticas: number | null;
  altas: number | null;
  medias: number | null;
  total: number | null;
}

interface CoberturaData {
  version: number;
  actualizado: string;
  total_tiles: number;
  tiles_escaneados: number;
  total_lotes: number;
  lotes_escaneados: number;
  siguiente_lote: string | null;
  completado: boolean;
  lotes: CoberturaLoteSummary[];
  tiles: Record<string, CoberturaTileEntry>;
}

const cobertura = coberturaRaw as CoberturaData;

interface LabCoverageMapProps {
  manifest: AburraManifest | null;
  activeTileKey: string;
  onJumpToTile: (tileKey: string) => void;
}

type ColorMode = 'estado' | 'anomalias';

function tileColor(
  key: string,
  entry: CoberturaTileEntry | undefined,
  activeTileKey: string,
  mode: ColorMode
): string {
  if (key === activeTileKey) return '#38bdf8';
  if (!entry || entry.estado !== 'escaneado') return '#223248';
  if (mode === 'estado') {
    return entry.peaton ? '#10b981' : '#14b8a6';
  }
  if (entry.total === null) {
    // Scanned in an earlier run before per-tile counts were stored (e.g. L01–L03)
    return '#14b8a6';
  }
  if (entry.total === 0) return '#10b981';
  if ((entry.criticas ?? 0) >= 20 || entry.total >= 50) return '#f43f5e';
  if ((entry.criticas ?? 0) >= 5 || entry.total >= 15) return '#f59e0b';
  return '#fde047';
}

export const LabCoverageMap: React.FC<LabCoverageMapProps> = ({
  manifest,
  activeTileKey,
  onJumpToTile,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>('estado');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const lotesById = useMemo(() => {
    const map = new Map<string, CoberturaLoteSummary>();
    for (const l of cobertura.lotes) {
      map.set(l.id, l);
    }
    return map;
  }, []);

  const gridDims = useMemo(() => {
    if (manifest) return { cols: manifest.cols, rows: manifest.rows };
    let maxX = 0;
    let maxZ = 0;
    for (const key of Object.keys(cobertura.tiles)) {
      const m = /^(-?\d+)_(-?\d+)$/.exec(key);
      if (!m) continue;
      const ix = Number(m[1]);
      const iz = Number(m[2]);
      if (ix > maxX) maxX = ix;
      if (iz > maxZ) maxZ = iz;
    }
    return { cols: Math.max(1, maxX + 1), rows: Math.max(1, maxZ + 1) };
  }, [manifest]);

  const tileKeys = useMemo(() => {
    if (manifest) return Object.keys(manifest.tiles);
    return Object.keys(cobertura.tiles);
  }, [manifest]);

  const pct =
    cobertura.total_tiles > 0
      ? Math.round((cobertura.tiles_escaneados / cobertura.total_tiles) * 1000) / 10
      : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { cols, rows } = gridDims;
    const cellW = canvas.width / cols;
    const cellH = canvas.height / rows;

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle backdrop for synthetic fill tiles covering the full rectangle
    ctx.fillStyle = '#172621';
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        ctx.fillRect(
          ix * cellW + 0.4,
          iz * cellH + 0.4,
          Math.max(1, cellW - 0.8),
          Math.max(1, cellH - 0.8)
        );
      }
    }

    for (let i = 0; i < tileKeys.length; i++) {
      const key = tileKeys[i];
      const m = /^(-?\d+)_(-?\d+)$/.exec(key);
      if (!m) continue;
      const ix = Number(m[1]);
      const iz = Number(m[2]);
      if (ix < 0 || ix >= cols || iz < 0 || iz >= rows) continue;
      ctx.fillStyle = tileColor(key, cobertura.tiles[key], activeTileKey, colorMode);
      ctx.fillRect(
        ix * cellW + 0.4,
        iz * cellH + 0.4,
        Math.max(1, cellW - 0.8),
        Math.max(1, cellH - 0.8)
      );
    }

    if (hoveredKey) {
      const m = /^(-?\d+)_(-?\d+)$/.exec(hoveredKey);
      if (m) {
        const ix = Number(m[1]);
        const iz = Number(m[2]);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(ix * cellW, iz * cellH, cellW, cellH);
      }
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 0.5;
    for (let c = 0; c <= cols; c += 5) {
      ctx.beginPath();
      ctx.moveTo(c * cellW, 0);
      ctx.lineTo(c * cellW, canvas.height);
      ctx.stroke();
    }
    for (let r = 0; r <= rows; r += 5) {
      ctx.beginPath();
      ctx.moveTo(0, r * cellH);
      ctx.lineTo(canvas.width, r * cellH);
      ctx.stroke();
    }
  }, [gridDims, tileKeys, activeTileKey, colorMode, hoveredKey]);

  const resolveKeyFromPointer = (e: React.MouseEvent<HTMLCanvasElement>): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    const ix = Math.floor(u * gridDims.cols);
    const iz = Math.floor(v * gridDims.rows);
    if (ix < 0 || ix >= gridDims.cols || iz < 0 || iz >= gridDims.rows) return null;
    const key = `${ix}_${iz}`;
    if (manifest) {
      return key;
    }
    return cobertura.tiles[key] ? key : null;
  };

  const inspectedKey = hoveredKey ?? activeTileKey;
  const inspectedTile = cobertura.tiles[inspectedKey];
  const inspectedLote = inspectedTile ? lotesById.get(inspectedTile.lote) : undefined;
  const nextLoteObj = cobertura.siguiente_lote ? lotesById.get(cobertura.siguiente_lote) : undefined;

  return (
    <div data-testid="lab-coverage-map" className="space-y-2.5">
      <div className="rounded-xl bg-black/35 border border-white/10 p-2.5 space-y-1.5">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="font-bold text-white tabular-nums">
            {cobertura.tiles_escaneados} / {cobertura.total_tiles} tiles
          </span>
          <span className="text-[11px] font-semibold text-emerald-300 tabular-nums">
            {cobertura.lotes_escaneados}/{cobertura.total_lotes} lotes · {pct}%
          </span>
        </div>
        <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full bg-emerald-400 transition-all"
            style={{ width: `${Math.max(1, pct)}%` }}
          />
        </div>
        <div className="text-[11px] text-slate-300 truncate">
          {cobertura.completado
            ? 'Todas las zonas han sido analizadas.'
            : `Siguiente: ${cobertura.siguiente_lote}${nextLoteObj ? ` · ${nextLoteObj.nombre}` : ''}`}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-black/40 border border-white/10">
        <button
          type="button"
          onClick={() => setColorMode('estado')}
          className={`py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
            colorMode === 'estado'
              ? 'bg-emerald-500/25 text-emerald-100 border border-emerald-400/40'
              : 'text-slate-400 hover:text-slate-200 border border-transparent'
          }`}
        >
          Estado
        </button>
        <button
          type="button"
          onClick={() => setColorMode('anomalias')}
          className={`py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
            colorMode === 'anomalias'
              ? 'bg-amber-500/25 text-amber-100 border border-amber-400/40'
              : 'text-slate-400 hover:text-slate-200 border border-transparent'
          }`}
        >
          Anomalías
        </button>
      </div>

      <canvas
        ref={canvasRef}
        data-testid="lab-coverage-canvas"
        width={240}
        height={Math.round((240 * gridDims.rows) / Math.max(1, gridDims.cols))}
        onMouseMove={(e) => setHoveredKey(resolveKeyFromPointer(e))}
        onMouseLeave={() => setHoveredKey(null)}
        onClick={(e) => {
          const key = resolveKeyFromPointer(e);
          if (key) onJumpToTile(key);
        }}
        className="h-80 w-auto max-w-full mx-auto rounded-xl border border-white/15 cursor-crosshair block"
      />

      {colorMode === 'estado' ? (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] text-slate-300">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" /> Veh+Peat
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-teal-500 inline-block" /> Analizada
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#223248] inline-block border border-white/10" /> Pendiente
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-sky-400 inline-block" /> Actual
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[10px] text-slate-300">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" /> Alta
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" /> Media
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-yellow-300 inline-block" /> Baja
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-teal-500 inline-block" /> Sin desglose
          </span>
        </div>
      )}

      <div
        data-testid="lab-coverage-info"
        className="rounded-xl bg-black/40 border border-white/10 px-2.5 py-2 text-[11px] space-y-0.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-white tabular-nums">Tile {inspectedKey}</span>
          <span
            className={`font-semibold ${
              inspectedTile?.estado === 'escaneado' ? 'text-emerald-300' : 'text-slate-400'
            }`}
          >
            {inspectedTile?.estado === 'escaneado'
              ? `Analizada${inspectedTile.gen !== null ? ` (g${inspectedTile.gen})` : ''}`
              : manifest && !manifest.tiles[inspectedKey]
                ? 'Sintética'
                : 'Pendiente'}
          </span>
        </div>
        {inspectedTile && (
          <div className="text-slate-300 truncate">
            {inspectedTile.lote}
            {inspectedLote ? ` · ${inspectedLote.nombre}` : ''}
          </div>
        )}
        {inspectedTile?.estado === 'escaneado' && (
          <div className="text-slate-400 tabular-nums">
            {inspectedTile.total !== null
              ? `Hallazgos: ${inspectedTile.total} (c:${inspectedTile.criticas ?? 0} a:${inspectedTile.altas ?? 0} m:${inspectedTile.medias ?? 0})`
              : `Escaneo por lote${inspectedLote?.total !== null && inspectedLote?.total !== undefined ? ` (${inspectedLote.total} en ${inspectedTile.lote})` : ''}`}
          </div>
        )}
      </div>
    </div>
  );
};
