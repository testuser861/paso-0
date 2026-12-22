export type StartupStage = 'manifest' | 'downloads' | 'trees' | 'geometry' | 'shaders';

export const STARTUP_STAGE_WEIGHTS: Readonly<Record<StartupStage, number>> = {
  manifest: 0.05,
  downloads: 0.25,
  trees: 0.25,
  geometry: 0.35,
  shaders: 0.10,
};

const STAGE_ORDER: ReadonlyArray<StartupStage> = [
  'manifest',
  'downloads',
  'trees',
  'geometry',
  'shaders',
];

const DEFAULT_STAGE_LABELS: Readonly<Record<StartupStage, string>> = {
  manifest: 'Cargando manifiesto del Valle…',
  downloads: 'Descargando zonas cercanas…',
  trees: 'Generando árboles…',
  geometry: 'Construyendo geometría…',
  shaders: 'Compilando sombreadores…',
};

export interface StartupProgressSnapshot {
  progress: number;
  label: string;
  slowestStage: StartupStage | null;
  stages: Record<StartupStage, number>;
}

/**
 * Single weighted, strictly monotonic startup progress aggregator.
 * Weights: manifest 5%, downloads 25%, trees 25%, geometry 35%, shaders 10%.
 * Output progress never decreases; the reported label reflects the slowest pending stage.
 */
export class StartupProgressAggregator {
  private readonly stages: Record<StartupStage, number> = {
    manifest: 0,
    downloads: 0,
    trees: 0,
    geometry: 0,
    shaders: 0,
  };
  private readonly customLabels: Partial<Record<StartupStage, string>> = {};
  private maxReported = 0;
  private readonly onProgress?: (progress: number, label: string, snapshot: StartupProgressSnapshot) => void;
  private readonly onAdvance?: (stage: StartupStage) => void;

  constructor(options?: {
    onProgress?: (progress: number, label: string, snapshot: StartupProgressSnapshot) => void;
    onAdvance?: (stage: StartupStage) => void;
  }) {
    this.onProgress = options?.onProgress;
    this.onAdvance = options?.onAdvance;
  }

  /** Updates a stage fraction in [0, 1] (never regresses per stage or overall). */
  setStage(stage: StartupStage, fraction: number, customLabel?: string): StartupProgressSnapshot {
    const clamped = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
    const prev = this.stages[stage];
    const next = clamped > prev ? clamped : prev;
    const advanced = next > prev + 1e-6;
    this.stages[stage] = next;
    if (customLabel) {
      this.customLabels[stage] = customLabel;
    }
    if (advanced) {
      this.onAdvance?.(stage);
    }
    const snap = this.getSnapshot();
    this.onProgress?.(snap.progress, snap.label, snap);
    return snap;
  }

  getSnapshot(): StartupProgressSnapshot {
    let weighted = 0;
    let activeSlowest: StartupStage | null = null;
    let activeSlowestFrac = Infinity;
    let firstPending: StartupStage | null = null;

    for (let i = 0; i < STAGE_ORDER.length; i++) {
      const s = STAGE_ORDER[i];
      const f = this.stages[s];
      weighted += f * STARTUP_STAGE_WEIGHTS[s];
      if (f > 0 && f < 1 && f < activeSlowestFrac) {
        activeSlowestFrac = f;
        activeSlowest = s;
      } else if (f === 0 && firstPending === null) {
        firstPending = s;
      }
    }

    const slowestStage = activeSlowest ?? firstPending;
    const total = Math.min(1, Math.max(this.maxReported, weighted));
    this.maxReported = total;

    const label = slowestStage
      ? this.customLabels[slowestStage] ?? DEFAULT_STAGE_LABELS[slowestStage]
      : 'Listo';

    return {
      progress: total,
      label,
      slowestStage,
      stages: { ...this.stages },
    };
  }
}
