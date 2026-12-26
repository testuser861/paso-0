import type { InvariantId } from '../../src/world/streaming/redVialAudit';

export type MetricId = InvariantId | 'i2_puentes' | 'puentes_imposibles';

export const ORDERED_METRIC_IDS: ReadonlyArray<MetricId> = [
  'I1',
  'I2',
  'i2_puentes',
  'I3',
  'I4',
  'I5',
  'I6',
  'I7',
  'I8',
  'I9',
  'I10',
  'I11',
  'I12',
  'I13',
  'I14',
  'I15',
  'I16',
  'puentes_imposibles',
];

export type EstadoComparacion = 'MEJOR' | 'IGUAL' | 'PEOR';

export interface ToleranciaEntry {
  direccion: 'menor' | 'mayor';
  modo: 'absoluto' | 'porcentaje';
  max_empeoramiento_abs?: number;
  max_empeoramiento_pct?: number;
}

export interface ToleranciasComparacionFile {
  version: number;
  por_defecto_pct: number;
  invariantes: Record<MetricId, ToleranciaEntry>;
}

export interface CoordEjemplo {
  x: number;
  z: number;
  valor?: number;
}

export interface MetricaBase {
  valor: number;
  unidad: string;
  detalle: Record<string, number | string | string[]>;
}

export interface BaseAuditoria {
  version_generador: number;
  fecha: string;
  modo: 'muestra' | 'completo';
  modo_vias: string;
  experimental: boolean;
  tiles_auditados: number;
  invariantes: Record<InvariantId, MetricaBase>;
  i2_puentes?: MetricaBase;
  puentes_imposibles: MetricaBase;
  por_tile: Record<string, Partial<Record<MetricId, number>>>;
  peor_punto_por_tile: Record<string, Partial<Record<MetricId, CoordEjemplo>>>;
}

export interface TileRegresion {
  tile: string;
  antes: number;
  ahora: number;
  delta: number;
  coord: CoordEjemplo | null;
}

export interface ResultadoMetricaComparacion {
  id: MetricId;
  etiqueta: string;
  unidad: string;
  base: number;
  ahora: number;
  cambioPct: number | null;
  estado: EstadoComparacion;
  peoresTiles: TileRegresion[];
}

export interface ResultadoComparacion {
  metricas: ResultadoMetricaComparacion[];
  regresiones: MetricId[];
  veredicto: string;
  exitCode: 0 | 1;
}

const EPS = 1e-9;
const DIFF_EQ_EPS = 1e-6;

export function etiquetaMetrica(id: MetricId): string {
  if (id === 'puentes_imposibles') return 'puentes imposibles';
  if (id === 'i2_puentes') return 'I2 puentes';
  return id;
}

export function etiquetaCortaMetrica(id: MetricId): string {
  if (id === 'puentes_imposibles') return 'PIMP';
  if (id === 'i2_puentes') return 'I2P';
  return id;
}

export function getValorMetrica(base: BaseAuditoria, id: MetricId): MetricaBase {
  if (id === 'puentes_imposibles') return base.puentes_imposibles;
  if (id === 'i2_puentes') {
    return base.i2_puentes ?? { valor: 0, unidad: 'muestras', detalle: {} };
  }
  return base.invariantes[id];
}

export function calcularCambioPct(base: number, ahora: number): number | null {
  if (Math.abs(base) <= EPS) {
    if (Math.abs(ahora) <= EPS) return 0;
    return null;
  }
  return ((ahora - base) / Math.abs(base)) * 100;
}

export function evaluarEstado(
  base: number,
  ahora: number,
  tol: ToleranciaEntry,
  defaultPct = 1.0
): { estado: EstadoComparacion; cambioPct: number | null } {
  const cambioPct = calcularCambioPct(base, ahora);
  const empeoramientoRaw = tol.direccion === 'mayor' ? base - ahora : ahora - base;

  if (Math.abs(empeoramientoRaw) <= DIFF_EQ_EPS) {
    return { estado: 'IGUAL', cambioPct };
  }
  if (empeoramientoRaw < 0) {
    return { estado: 'MEJOR', cambioPct };
  }

  // empeoramientoRaw > 0: strictly worse; check tolerance
  if (tol.modo === 'absoluto') {
    const maxAbs = tol.max_empeoramiento_abs ?? 0;
    return {
      estado: empeoramientoRaw > maxAbs + EPS ? 'PEOR' : 'IGUAL',
      cambioPct,
    };
  }

  const maxPct = tol.max_empeoramiento_pct ?? defaultPct;
  if (Math.abs(base) <= EPS) {
    return { estado: 'PEOR', cambioPct: null };
  }
  const pctEmpeoramiento = (empeoramientoRaw / Math.abs(base)) * 100;
  return {
    estado: pctEmpeoramiento > maxPct + EPS ? 'PEOR' : 'IGUAL',
    cambioPct,
  };
}

export function esPeorPuntoQue(
  metrica: MetricId,
  valorCandidato: number | undefined,
  valorActual: number | undefined
): boolean {
  if (valorCandidato === undefined) return false;
  if (valorActual === undefined) return true;
  if (metrica === 'I7') {
    // Smaller clearance is worse
    return valorCandidato < valorActual;
  }
  return valorCandidato > valorActual;
}

export function compararContraBase(
  actual: BaseAuditoria,
  base: BaseAuditoria,
  tolerancias: ToleranciasComparacionFile,
  metricasFilter?: ReadonlySet<MetricId> | null,
  topN = 5
): ResultadoComparacion {
  const ids = ORDERED_METRIC_IDS.filter((id) => !metricasFilter || metricasFilter.has(id));
  const metricas: ResultadoMetricaComparacion[] = [];
  const regresiones: MetricId[] = [];

  for (const id of ids) {
    const mBase = getValorMetrica(base, id);
    const mActual = getValorMetrica(actual, id);
    const tol = tolerancias.invariantes[id] ?? {
      direccion: 'menor' as const,
      modo: 'porcentaje' as const,
      max_empeoramiento_pct: tolerancias.por_defecto_pct,
    };

    const { estado, cambioPct } = evaluarEstado(
      mBase.valor,
      mActual.valor,
      tol,
      tolerancias.por_defecto_pct
    );

    const peoresTiles: TileRegresion[] = [];
    if (estado === 'PEOR') {
      regresiones.push(id);
      const tileKeys = new Set<string>([
        ...Object.keys(base.por_tile),
        ...Object.keys(actual.por_tile),
      ]);
      const candidates: TileRegresion[] = [];
      for (const tile of tileKeys) {
        const antes = base.por_tile[tile]?.[id];
        const ahora = actual.por_tile[tile]?.[id];
        if (antes === undefined && ahora === undefined) continue;
        if (tol.direccion === 'mayor' && (antes === undefined || ahora === undefined)) continue;
        const valAntes = antes ?? 0;
        const valAhora = ahora ?? 0;
        const delta = tol.direccion === 'mayor' ? valAntes - valAhora : valAhora - valAntes;
        if (delta > DIFF_EQ_EPS) {
          const coord =
            actual.peor_punto_por_tile[tile]?.[id] ??
            base.peor_punto_por_tile[tile]?.[id] ??
            null;
          candidates.push({
            tile,
            antes: valAntes,
            ahora: valAhora,
            delta,
            coord,
          });
        }
      }
      candidates.sort((a, b) => b.delta - a.delta || a.tile.localeCompare(b.tile));
      peoresTiles.push(...candidates.slice(0, topN));
    }

    metricas.push({
      id,
      etiqueta: etiquetaMetrica(id),
      unidad: mActual.unidad || mBase.unidad,
      base: mBase.valor,
      ahora: mActual.valor,
      cambioPct,
      estado,
      peoresTiles,
    });
  }

  const veredicto =
    regresiones.length === 0
      ? 'SIN REGRESIONES'
      : `REGRESIONES EN: ${regresiones.map(etiquetaMetrica).join(', ')}`;

  return {
    metricas,
    regresiones,
    veredicto,
    exitCode: regresiones.length === 0 ? 0 : 1,
  };
}

function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(2)).toString();
}

function fmtPct(pct: number | null): string {
  if (pct === null) return 'n/a';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export function formatearComparacion(
  resultado: ResultadoComparacion,
  meta?: { baseFecha?: string; baseVersion?: number; actualVersion?: number; modoLabel?: string }
): string {
  const lines: string[] = [];
  const headerBits: string[] = [];
  if (meta?.modoLabel) headerBits.push(meta.modoLabel);
  if (meta?.baseVersion !== undefined) headerBits.push(`base gen=${meta.baseVersion}`);
  if (meta?.baseFecha) headerBits.push(meta.baseFecha);
  if (meta?.actualVersion !== undefined) headerBits.push(`ahora gen=${meta.actualVersion}`);
  lines.push(`\n=== COMPARACIÓN CON LÍNEA BASE${headerBits.length ? ` (${headerBits.join(' | ')})` : ''} ===`);

  for (const m of resultado.metricas) {
    const label = m.id === 'puentes_imposibles' ? 'puentes_imposibles' : m.id;
    const unidadStr = m.unidad ? ` ${m.unidad}` : '';
    lines.push(
      `${label.padEnd(18)} | ${fmtNum(m.base).padStart(9)} → ${fmtNum(m.ahora).padStart(9)}${unidadStr.padEnd(13)} | ${fmtPct(m.cambioPct).padStart(9)} | ${m.estado}`
    );
    if (m.estado === 'PEOR' && m.peoresTiles.length > 0) {
      for (const t of m.peoresTiles) {
        const coordStr = t.coord
          ? ` (${Number(t.coord.x.toFixed(1))}, ${Number(t.coord.z.toFixed(1))})`
          : '';
        lines.push(
          `    - tile ${t.tile.padEnd(6)}: ${fmtNum(t.antes)} → ${fmtNum(t.ahora)}${coordStr}`
        );
      }
    }
  }

  lines.push(resultado.veredicto);
  return lines.join('\n');
}
