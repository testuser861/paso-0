import { ALL_CATEGORIAS, createEmptyCategoriaCounts, type CategoriaHallazgo, type Hallazgo } from './detectores';

export interface LoteEntry {
  id: string;
  region: string;
  nombre: string;
  prioridad: string;
  estado: string;
  tiles: string[];
  fecha?: string;
  version_generador?: number;
  hallazgos_total?: number;
  criticas?: number;
  altas?: number;
  medias?: number;
  peaton_chequeado?: boolean;
}

export interface LotesFile {
  version: number;
  total_tiles: number;
  total_lotes: number;
  lotes: LoteEntry[];
}

export interface TileReportSummary {
  tile: string;
  criticas: number;
  altas: number;
  medias: number;
  total: number;
  muestras?: number;
  muestras_peaton?: number;
  por_categoria?: Partial<Record<CategoriaHallazgo, number>>;
}

export interface LoteReportPayload {
  lote: string;
  experimental: boolean;
  version_generador: number;
  fecha: string;
  tiles_escaneados: number;
  duracion_s: number;
  peaton_chequeado?: boolean;
  totales: {
    deduplicados: number;
    guardados: number;
    criticas: number;
    altas: number;
    medias: number;
    por_categoria: Partial<Record<CategoriaHallazgo, number>>;
  };
  por_tile?: TileReportSummary[];
  hallazgos: Hallazgo[];
  muestras_total?: number;
  muestras_peaton_total?: number;
  vias_total?: number;
  senderos_total?: number;
  aceras_muestreadas_total?: number;
  tuneles_total?: number;
  deprimidos_total?: number;
}

export interface CoberturaTileEntry {
  lote: string;
  estado: 'escaneado' | 'pendiente';
  gen: number | null;
  peaton: boolean;
  /** null means this lote was scanned before per-tile stats existed (e.g. L01–L03 on gen 96). */
  criticas: number | null;
  altas: number | null;
  medias: number | null;
  total: number | null;
}

export interface CoberturaLoteSummary {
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

export interface CoberturaFile {
  version: 1;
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

export function findNextPendingLote(lotesFile: LotesFile): LoteEntry | null {
  for (let i = 0; i < lotesFile.lotes.length; i++) {
    const l = lotesFile.lotes[i];
    if (l.estado !== 'escaneado') return l;
  }
  return null;
}

export function applyLoteResultToLotesFile(
  lotesFile: LotesFile,
  loteId: string,
  report: LoteReportPayload
): LotesFile {
  const lotes = lotesFile.lotes.map((l) => {
    if (l.id !== loteId) return l;
    return {
      ...l,
      estado: 'escaneado',
      fecha: report.fecha,
      version_generador: report.version_generador,
      hallazgos_total: report.totales.deduplicados,
      criticas: report.totales.criticas,
      altas: report.totales.altas,
      medias: report.totales.medias,
      peaton_chequeado: Boolean(report.peaton_chequeado),
    };
  });
  return {
    ...lotesFile,
    lotes,
  };
}

export function buildCoberturaFromLotesAndReports(
  lotesFile: LotesFile,
  reportsByLoteId: Record<string, LoteReportPayload | undefined>,
  nowIso = new Date().toISOString()
): CoberturaFile {
  const tiles: Record<string, CoberturaTileEntry> = {};
  const lotes: CoberturaLoteSummary[] = [];
  let tilesEscaneados = 0;
  let lotesEscaneados = 0;

  for (const l of lotesFile.lotes) {
    const report = reportsByLoteId[l.id];
    const isScanned = l.estado === 'escaneado';
    if (isScanned) {
      lotesEscaneados++;
      tilesEscaneados += l.tiles.length;
    }

    const tileMap = new Map<string, TileReportSummary>();
    if (report?.por_tile) {
      for (const ts of report.por_tile) {
        tileMap.set(ts.tile, ts);
      }
    }

    const peaton = Boolean(report?.peaton_chequeado ?? l.peaton_chequeado ?? false);
    const gen = report?.version_generador ?? l.version_generador ?? null;
    const fecha = report?.fecha ?? l.fecha ?? null;
    const criticas = report?.totales.criticas ?? l.criticas ?? null;
    const altas = report?.totales.altas ?? l.altas ?? null;
    const medias = report?.totales.medias ?? l.medias ?? null;
    const total = report?.totales.deduplicados ?? l.hallazgos_total ?? null;

    lotes.push({
      id: l.id,
      region: l.region,
      nombre: l.nombre,
      prioridad: l.prioridad,
      estado: isScanned ? 'escaneado' : 'pendiente',
      tiles_count: l.tiles.length,
      gen,
      fecha,
      peaton,
      criticas,
      altas,
      medias,
      total,
    });

    for (const tileKey of l.tiles) {
      const ts = tileMap.get(tileKey);
      if (isScanned) {
        tiles[tileKey] = {
          lote: l.id,
          estado: 'escaneado',
          gen,
          peaton,
          criticas: ts ? ts.criticas : null,
          altas: ts ? ts.altas : null,
          medias: ts ? ts.medias : null,
          total: ts ? ts.total : null,
        };
      } else {
        tiles[tileKey] = {
          lote: l.id,
          estado: 'pendiente',
          gen: null,
          peaton: false,
          criticas: null,
          altas: null,
          medias: null,
          total: null,
        };
      }
    }
  }

  const next = findNextPendingLote(lotesFile);
  return {
    version: 1,
    actualizado: nowIso,
    total_tiles: lotesFile.total_tiles,
    tiles_escaneados: tilesEscaneados,
    total_lotes: lotesFile.total_lotes,
    lotes_escaneados: lotesEscaneados,
    siguiente_lote: next ? next.id : null,
    completado: next === null,
    lotes,
    tiles,
  };
}

export function buildProgressTableMarkdown(
  cobertura: CoberturaFile
): string {
  const lines: string[] = [
    '## Progreso por lote',
    '',
    '| ID | Prioridad | Región | Nombre | Tiles | Estado | Hallazgos (crit/alta/med) |',
    '|---|---|---|---|---:|---|---|',
  ];

  for (const l of cobertura.lotes) {
    const estadoTxt =
      l.estado === 'escaneado'
        ? `escaneado${l.gen !== null ? ` (gen ${l.gen}${l.peaton ? ' + peatón' : ''})` : ''}`
        : 'pendiente';
    const hallTxt =
      l.estado === 'escaneado' && l.total !== null
        ? `${l.criticas ?? 0}/${l.altas ?? 0}/${l.medias ?? 0} (${l.total})`
        : '-';
    lines.push(
      `| ${l.id} | ${l.prioridad} | ${l.region} | ${l.nombre} | ${l.tiles_count} | ${estadoTxt} | ${hallTxt} |`
    );
  }
  return lines.join('\n');
}

export function buildTopCategoriesMarkdown(
  reportsByLoteId: Record<string, LoteReportPayload | undefined>
): string {
  const totals = createEmptyCategoriaCounts();
  const savedCrits = createEmptyCategoriaCounts();
  const worstByCat = new Map<CategoriaHallazgo, Hallazgo>();

  for (const rep of Object.values(reportsByLoteId)) {
    if (!rep) continue;
    for (const c of ALL_CATEGORIAS) {
      totals[c] += rep.totales.por_categoria[c] ?? 0;
    }
    for (const h of rep.hallazgos) {
      if (h.severidad === 'critica') savedCrits[h.categoria]++;
      const prev = worstByCat.get(h.categoria);
      if (!prev || Math.abs(h.medida) > Math.abs(prev.medida)) {
        worstByCat.set(h.categoria, h);
      }
    }
  }

  const lines: string[] = [
    '## Top problemas por categoría',
    '',
    '| Categoría | Total | Críticas (en top guardado) | Peor ejemplo (tile, x, z, osmId, medida) |',
    '|---|---:|---:|---|',
  ];
  for (const c of ALL_CATEGORIAS) {
    const w = worstByCat.get(c);
    const ex = w ? `${w.tile} (${w.x},${w.z}) osm=${w.osmId} ${w.medida}${w.unidad}` : '-';
    lines.push(`| ${c} | ${totals[c]} | ${savedCrits[c]} | ${ex} |`);
  }
  return lines.join('\n');
}

/**
 * Updates the summary line, progreso por lote table, and top problemas por categoría table
 * inside ESTADO.md while preserving the protocol block and infrastructure notes.
 */
export function updateEstadoMarkdown(
  existingMd: string,
  cobertura: CoberturaFile,
  reportsByLoteId: Record<string, LoteReportPayload | undefined>
): string {
  let out = existingMd;

  const progressHeader = `**Progreso actual:** **${cobertura.lotes_escaneados} / ${cobertura.total_lotes} lotes** · **${cobertura.tiles_escaneados} / ${cobertura.total_tiles} tiles** · Siguiente: **${cobertura.siguiente_lote ?? 'NINGUNO (completado)'}**.`;
  if (/\*\*Progreso actual:\*\*.*$/m.test(out)) {
    out = out.replace(/\*\*Progreso actual:\*\*.*$/m, progressHeader);
  } else {
    out = out.replace(
      /(Mapa de lotes:.*\n)/,
      `$1${progressHeader}\n`
    );
  }

  const newTable = buildProgressTableMarkdown(cobertura);
  out = out.replace(
    /## Progreso por lote[\s\S]*?(?=\n## Top problemas por categoría)/,
    newTable + '\n'
  );

  const newTop = buildTopCategoriesMarkdown(reportsByLoteId);
  out = out.replace(
    /## Top problemas por categoría[\s\S]*?(?=\n### Fix|\n## Notas)/,
    newTop + '\n'
  );

  return out;
}
