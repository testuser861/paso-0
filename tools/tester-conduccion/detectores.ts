import type { TileNearGeometryBundle } from '../../src/world/streaming/aburraGeometry';
import {
  SURFACE_KIND_SIDEWALK,
  SURFACE_KIND_TERRAIN,
  SURFACE_META_TUNNEL_BIT,
  createRoadSurfaceSample,
  type TileRoadSurfaceIndex,
} from '../../src/world/streaming/roadSurfaceIndex';
import type { TileData } from '../../src/world/streaming/types';

export type CategoriaHallazgo =
  | 'desfase_visual_colision'
  | 'salto_multinivel'
  | 'bache_escalon'
  | 'via_desconectada'
  | 'pendiente_irreal'
  | 'tunel_roto'
  | 'deprimido_roto'
  | 'acera_invasiva'
  | 'curva_glitcheada'
  | 'suavidad_conduccion'
  | 'acera_colision_desfase'
  | 'peaton_traspaso'
  | 'peaton_obstaculo';

export const ALL_CATEGORIAS: ReadonlyArray<CategoriaHallazgo> = [
  'desfase_visual_colision',
  'salto_multinivel',
  'bache_escalon',
  'via_desconectada',
  'pendiente_irreal',
  'tunel_roto',
  'deprimido_roto',
  'acera_invasiva',
  'curva_glitcheada',
  'suavidad_conduccion',
  'acera_colision_desfase',
  'peaton_traspaso',
  'peaton_obstaculo',
];

export type Severidad = 'critica' | 'alta' | 'media';

const SEVERIDAD_RANK: Record<Severidad, number> = {
  critica: 3,
  alta: 2,
  media: 1,
};

export interface Hallazgo {
  categoria: CategoriaHallazgo;
  severidad: Severidad;
  tile: string;
  x: number;
  z: number;
  y: number;
  worldX?: number;
  worldZ?: number;
  osmId: number;
  nombreVia?: string;
  claseVia?: number;
  agente?: 'vehiculo' | 'peaton';
  medida: number;
  unidad: string;
  contexto: string;
}

export interface TileScanStats {
  tile: string;
  viasVehiculares: number;
  senderosPeatonales: number;
  acerasMuestreadas: number;
  muestras: number;
  muestrasPeaton: number;
  cruces: number;
  tuneles: number;
  deprimidos: number;
  hallazgosBrutos: number;
  hallazgosDeduplicados: number;
  criticas: number;
  altas: number;
  medias: number;
  porCategoria: Record<CategoriaHallazgo, number>;
  duracionMs: number;
}

export interface MeshSampleHit {
  hit: boolean;
  y: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * Compact 2D uniform grid over non-indexed triangle geometry (tile-local coordinates, stride 9).
 */
export class TriangleMeshSpatialIndex {
  readonly positions: Float32Array;
  readonly triCount: number;
  readonly minX: number;
  readonly minZ: number;
  readonly cellSizeM: number;
  readonly cols: number;
  readonly rows: number;
  private readonly cellStarts: Int32Array;
  private readonly cellIndices: Int32Array;

  constructor(
    positions: Float32Array | null | undefined,
    cellSizeM = 12,
    minNormalY = 0.45
  ) {
    this.positions = positions ?? new Float32Array(0);
    const rawCount = Math.floor(this.positions.length / 9);
    this.cellSizeM = Math.max(2, cellSizeM);

    if (rawCount === 0) {
      this.triCount = 0;
      this.minX = 0;
      this.minZ = 0;
      this.cols = 0;
      this.rows = 0;
      this.cellStarts = new Int32Array(1);
      this.cellIndices = new Int32Array(0);
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const keep: number[] = [];
    const p = this.positions;

    for (let i = 0; i < rawCount; i++) {
      const o = i * 9;
      const ax = p[o], ay = p[o + 1], az = p[o + 2];
      const bx = p[o + 3], by = p[o + 4], bz = p[o + 5];
      const cx = p[o + 6], cy = p[o + 7], cz = p[o + 8];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let ny = e1z * e2x - e1x * e2z;
      const nx = e1y * e2z - e1z * e2y;
      const nz = e1x * e2y - e1y * e2x;
      if (ny < 0) ny = -ny;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-6 || ny / nLen < minNormalY) continue;
      keep.push(i);
      const tMinX = Math.min(ax, bx, cx);
      const tMaxX = Math.max(ax, bx, cx);
      const tMinZ = Math.min(az, bz, cz);
      const tMaxZ = Math.max(az, bz, cz);
      if (tMinX < minX) minX = tMinX;
      if (tMaxX > maxX) maxX = tMaxX;
      if (tMinZ < minZ) minZ = tMinZ;
      if (tMaxZ > maxZ) maxZ = tMaxZ;
    }

    this.triCount = keep.length;
    if (keep.length === 0) {
      this.minX = 0;
      this.minZ = 0;
      this.cols = 0;
      this.rows = 0;
      this.cellStarts = new Int32Array(1);
      this.cellIndices = new Int32Array(0);
      return;
    }

    this.minX = minX;
    this.minZ = minZ;
    const inv = 1 / this.cellSizeM;
    this.cols = Math.max(1, Math.min(256, Math.ceil((maxX - minX) * inv) + 1));
    this.rows = Math.max(1, Math.min(256, Math.ceil((maxZ - minZ) * inv) + 1));
    const nCells = this.cols * this.rows;
    const counts = new Int32Array(nCells);

    for (let k = 0; k < keep.length; k++) {
      const o = keep[k] * 9;
      const c0 = Math.max(0, Math.min(this.cols - 1, Math.floor((Math.min(p[o], p[o + 3], p[o + 6]) - minX) * inv)));
      const c1 = Math.max(0, Math.min(this.cols - 1, Math.floor((Math.max(p[o], p[o + 3], p[o + 6]) - minX) * inv)));
      const r0 = Math.max(0, Math.min(this.rows - 1, Math.floor((Math.min(p[o + 2], p[o + 5], p[o + 8]) - minZ) * inv)));
      const r1 = Math.max(0, Math.min(this.rows - 1, Math.floor((Math.max(p[o + 2], p[o + 5], p[o + 8]) - minZ) * inv)));
      for (let r = r0; r <= r1; r++) {
        const ro = r * this.cols;
        for (let c = c0; c <= c1; c++) counts[ro + c]++;
      }
    }

    this.cellStarts = new Int32Array(nCells + 1);
    let cursor = 0;
    for (let i = 0; i < nCells; i++) {
      this.cellStarts[i] = cursor;
      cursor += counts[i];
    }
    this.cellStarts[nCells] = cursor;
    this.cellIndices = new Int32Array(cursor);
    const wp = new Int32Array(this.cellStarts.subarray(0, nCells));

    for (let k = 0; k < keep.length; k++) {
      const ti = keep[k];
      const o = ti * 9;
      const c0 = Math.max(0, Math.min(this.cols - 1, Math.floor((Math.min(p[o], p[o + 3], p[o + 6]) - minX) * inv)));
      const c1 = Math.max(0, Math.min(this.cols - 1, Math.floor((Math.max(p[o], p[o + 3], p[o + 6]) - minX) * inv)));
      const r0 = Math.max(0, Math.min(this.rows - 1, Math.floor((Math.min(p[o + 2], p[o + 5], p[o + 8]) - minZ) * inv)));
      const r1 = Math.max(0, Math.min(this.rows - 1, Math.floor((Math.max(p[o + 2], p[o + 5], p[o + 8]) - minZ) * inv)));
      for (let r = r0; r <= r1; r++) {
        const ro = r * this.cols;
        for (let c = c0; c <= c1; c++) {
          this.cellIndices[wp[ro + c]++] = ti;
        }
      }
    }
  }

  sampleClosestInPlace(
    lx: number,
    lz: number,
    refY: number,
    maxDistUp: number,
    maxDistDown: number,
    out: MeshSampleHit
  ): boolean {
    out.hit = false;
    if (this.triCount === 0) return false;
    const inv = 1 / this.cellSizeM;
    const c = Math.floor((lx - this.minX) * inv);
    const r = Math.floor((lz - this.minZ) * inv);
    if (c < 0 || c >= this.cols || r < 0 || r >= this.rows) return false;

    const ci = r * this.cols + c;
    const start = this.cellStarts[ci];
    const end = this.cellStarts[ci + 1];
    const p = this.positions;
    let bestDist = Infinity;

    for (let i = start; i < end; i++) {
      const o = this.cellIndices[i] * 9;
      const ax = p[o], ay = p[o + 1], az = p[o + 2];
      const bx = p[o + 3], by = p[o + 4], bz = p[o + 5];
      const cx = p[o + 6], cy = p[o + 7], cz = p[o + 8];

      const v0x = cx - ax, v0z = cz - az;
      const v1x = bx - ax, v1z = bz - az;
      const v2x = lx - ax, v2z = lz - az;
      const denom = v0x * v1z - v1x * v0z;
      if (denom > -1e-6 && denom < 1e-6) continue;
      const invD = 1 / denom;
      const u = (v2x * v1z - v1x * v2z) * invD;
      const v = (v0x * v2z - v2x * v0z) * invD;
      if (u < -1e-3 || v < -1e-3 || u + v > 1 + 1e-3) continue;

      const y = ay + u * (cy - ay) + v * (by - ay);
      const dy = y - refY;
      if (dy > maxDistUp || -dy > maxDistDown) continue;
      const ady = dy >= 0 ? dy : -dy;
      if (ady >= bestDist) continue;

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      if (ny < 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      const nLen = Math.hypot(nx, ny, nz) || 1;
      bestDist = ady;
      out.hit = true;
      out.y = y;
      out.nx = nx / nLen;
      out.ny = ny / nLen;
      out.nz = nz / nLen;
    }
    return out.hit;
  }
}

export function round2(n: number): number {
  const v = Number(n.toFixed(2));
  return Object.is(v, -0) ? 0 : v;
}

export function gradeLimitsForRoadClass(roadClass: number): {
  media: number;
  alta: number;
  critica: number;
} {
  if (roadClass <= 0) return { media: 0.12, alta: 0.16, critica: 0.22 };
  if (roadClass <= 2) return { media: 0.16, alta: 0.22, critica: 0.28 };
  return { media: 0.22, alta: 0.28, critica: 0.35 };
}

export function cruiseSpeedForRoadClass(roadClass: number): number {
  if (roadClass <= 0) return 22;
  if (roadClass === 1) return 16;
  if (roadClass === 2) return 13;
  if (roadClass === 3) return 10;
  return 8;
}

export function normalAngleDeg(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number
): number {
  const dot = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz));
  return (Math.acos(dot) * 180) / Math.PI;
}

export function createEmptyCategoriaCounts(): Record<CategoriaHallazgo, number> {
  return {
    desfase_visual_colision: 0,
    salto_multinivel: 0,
    bache_escalon: 0,
    via_desconectada: 0,
    pendiente_irreal: 0,
    tunel_roto: 0,
    deprimido_roto: 0,
    acera_invasiva: 0,
    curva_glitcheada: 0,
    suavidad_conduccion: 0,
    acera_colision_desfase: 0,
    peaton_traspaso: 0,
    peaton_obstaculo: 0,
  };
}

export interface SidewalkCoherenceIssue {
  categoria: 'acera_colision_desfase' | 'peaton_traspaso';
  severidad: Severidad;
  medida: number;
  unidad: string;
  contexto: string;
}

/**
 * Pure check comparing a visual sidewalk point against its collision surface sample.
 * Detects missing sidewalk collision / pass-throughs to terrain or asphalt, height offset, and normal mismatch.
 */
export function evaluateSidewalkCollisionPoint(
  visY: number,
  visNx: number,
  visNy: number,
  visNz: number,
  colY: number,
  colKind: number,
  colNx: number,
  colNy: number,
  colNz: number
): SidewalkCoherenceIssue | null {
  const dy = colY - visY;
  const absDy = Math.abs(dy);
  const angDeg = normalAngleDeg(visNx, visNy, visNz, colNx, colNy, colNz);

  if (colKind === SURFACE_KIND_TERRAIN) {
    return {
      categoria: 'peaton_traspaso',
      severidad: absDy > 0.25 ? 'critica' : 'alta',
      medida: round2(absDy),
      unidad: 'm',
      contexto: `acera visual sin colisión de acera (cayó a terreno, visY=${visY.toFixed(2)} colY=${colY.toFixed(2)} Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m)`,
    };
  }

  if (colKind !== SURFACE_KIND_SIDEWALK) {
    if (absDy > 0.08 || angDeg > 15) {
      return {
        categoria: 'acera_colision_desfase',
        severidad: absDy > 0.25 ? 'critica' : 'alta',
        medida: round2(absDy),
        unidad: 'm',
        contexto: `acera visual sobre colisión kind=${colKind} (visY=${visY.toFixed(2)} colY=${colY.toFixed(2)} Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m Δn=${angDeg.toFixed(1)}°)`,
      };
    }
    return {
      categoria: 'acera_colision_desfase',
      severidad: 'media',
      medida: round2(absDy),
      unidad: 'm',
      contexto: `acera visual registrada como colisión kind=${colKind} (esperado acera=${SURFACE_KIND_SIDEWALK})`,
    };
  }

  if (absDy > 0.08 || angDeg > 15) {
    const sev: Severidad =
      absDy > 0.30 || angDeg > 28 ? 'critica' : absDy > 0.16 || angDeg > 20 ? 'alta' : 'media';
    return {
      categoria: 'acera_colision_desfase',
      severidad: sev,
      medida: round2(absDy > 0.08 ? absDy : angDeg),
      unidad: absDy > 0.08 ? 'm' : 'deg',
      contexto: `acera desfase visual/colisión (visY=${visY.toFixed(2)} colY=${colY.toFixed(2)} Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m Δn=${angDeg.toFixed(1)}°)`,
    };
  }

  return null;
}

/**
 * Pure detector for abrupt steps/drops or steep grades encountered by a virtual pedestrian.
 */
export function evaluatePedestrianStep(
  prevY: number,
  curY: number,
  horizDistM: number,
  sourceLabel: string
): { severidad: Severidad; medida: number; unidad: string; contexto: string } | null {
  if (horizDistM < 0.2) return null;
  const dy = curY - prevY;
  const absDy = Math.abs(dy);
  const grade = absDy / horizDistM;

  if (absDy >= 0.45 && horizDistM <= 1.6) {
    return {
      severidad: absDy >= 0.85 ? 'critica' : 'alta',
      medida: round2(absDy),
      unidad: 'm',
      contexto: `escalón/caída peatonal en ${sourceLabel}: ${prevY.toFixed(2)}→${curY.toFixed(2)} (Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m en ${horizDistM.toFixed(2)}m)`,
    };
  }
  if (absDy >= 0.28 && horizDistM <= 1.2) {
    return {
      severidad: 'media',
      medida: round2(absDy),
      unidad: 'm',
      contexto: `bordillo alto en ${sourceLabel}: Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m en ${horizDistM.toFixed(2)}m`,
    };
  }
  if (grade >= 0.35) {
    return {
      severidad: grade >= 0.55 ? 'critica' : grade >= 0.42 ? 'alta' : 'media',
      medida: round2(grade * 100),
      unidad: '%',
      contexto: `pendiente peatonal fuerte en ${sourceLabel}: ${(grade * 100).toFixed(1)}% (Δy=${dy >= 0 ? '+' : ''}${dy.toFixed(2)}m / ${horizDistM.toFixed(2)}m)`,
    };
  }
  return null;
}

function segmentsIntersect2D(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export interface PolylineCurveIssue {
  index: number;
  x: number;
  z: number;
  y: number;
  severidad: Severidad;
  medida: number;
  unidad: string;
  contexto: string;
}

/**
 * Pure detector for acute kinks, tiny radii, and self-intersections along a packed [x,y,z,...] polyline.
 */
export function detectCurvasGlitcheadas(
  packed: ReadonlyArray<number>,
  roadClass: number
): PolylineCurveIssue[] {
  const n = Math.floor(packed.length / 3);
  if (n < 3) return [];
  const issues: PolylineCurveIssue[] = [];

  for (let i = 1; i < n - 1; i++) {
    const ax = packed[(i - 1) * 3], ay = packed[(i - 1) * 3 + 1], az = packed[(i - 1) * 3 + 2];
    const bx = packed[i * 3], by = packed[i * 3 + 1], bz = packed[i * 3 + 2];
    const cx = packed[(i + 1) * 3], cy = packed[(i + 1) * 3 + 1], cz = packed[(i + 1) * 3 + 2];
    void ay; void cy;
    const v1x = bx - ax, v1z = bz - az;
    const v2x = cx - bx, v2z = cz - bz;
    const l1 = Math.hypot(v1x, v1z);
    const l2 = Math.hypot(v2x, v2z);
    if (l1 < 0.2 || l2 < 0.2) continue;
    const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
    const turnDeg = (Math.acos(cosA) * 180) / Math.PI;
    const shortSpan = Math.min(l1, l2);

    // Menger-style circumradius estimate for tight glitches
    const chord = Math.hypot(cx - ax, cz - az);
    const sinTurn = Math.sin(Math.acos(cosA));
    const radius = sinTurn > 0.05 ? chord / (2 * sinTurn) : Infinity;

    const acuteCrit = roadClass <= 2 ? 120 : 145;
    const acuteHigh = roadClass <= 2 ? 95 : 130;
    const minRadiusCrit = roadClass <= 1 ? 3.2 : roadClass <= 3 ? 1.8 : 1.2;

    if (turnDeg >= acuteCrit && shortSpan < 14) {
      issues.push({
        index: i,
        x: bx, z: bz, y: by,
        severidad: 'critica',
        medida: round2(turnDeg),
        unidad: 'deg',
        contexto: `giro agudo ${turnDeg.toFixed(0)}° en tramo ${shortSpan.toFixed(1)}m (c${roadClass})`,
      });
    } else if (turnDeg >= acuteHigh && shortSpan < 10) {
      issues.push({
        index: i,
        x: bx, z: bz, y: by,
        severidad: 'alta',
        medida: round2(turnDeg),
        unidad: 'deg',
        contexto: `quiebre cerrado ${turnDeg.toFixed(0)}° en tramo ${shortSpan.toFixed(1)}m (c${roadClass})`,
      });
    } else if (radius < minRadiusCrit && turnDeg > 45 && shortSpan < 8) {
      issues.push({
        index: i,
        x: bx, z: bz, y: by,
        severidad: 'media',
        medida: round2(radius),
        unidad: 'm',
        contexto: `radio muy cerrado R=${radius.toFixed(2)}m (${turnDeg.toFixed(0)}°, c${roadClass})`,
      });
    }
  }

  // Self-intersection check (O(n^2), profiles are short; cap to 200 pts)
  const cap = Math.min(n - 1, 200);
  for (let i = 0; i < cap; i++) {
    const ax = packed[i * 3], az = packed[i * 3 + 2];
    const bx = packed[(i + 1) * 3], bz = packed[(i + 1) * 3 + 2];
    for (let j = i + 2; j < cap; j++) {
      const cx = packed[j * 3], cz = packed[j * 3 + 2];
      const dx = packed[(j + 1) * 3], dz = packed[(j + 1) * 3 + 2];
      if (i === 0 && j === cap - 1 && Math.hypot(ax - dx, az - dz) < 0.05) continue;
      if (segmentsIntersect2D(ax, az, bx, bz, cx, cz, dx, dz)) {
        issues.push({
          index: i,
          x: (ax + bx) * 0.5,
          z: (az + bz) * 0.5,
          y: packed[i * 3 + 1],
          severidad: 'critica',
          medida: 1,
          unidad: 'cruce',
          contexto: `auto-cruce en perfil entre seg ${i} y ${j} (c${roadClass})`,
        });
        break;
      }
    }
  }
  return issues;
}

/**
 * Pure detector for steps/bumps along uniformly spaced (0.5 m) elevation samples.
 */
export function detectBacheEscalon(
  ys: ReadonlyArray<number>,
  stepM: number
): { index: number; dy: number; kink: number; severidad: Severidad } | null {
  if (ys.length < 3 || stepM <= 0) return null;
  let worst: { index: number; dy: number; kink: number; severidad: Severidad } | null = null;
  for (let i = 1; i < ys.length - 1; i++) {
    const dyPrev = ys[i] - ys[i - 1];
    const dyNext = ys[i + 1] - ys[i];
    const kink = Math.abs(dyNext - dyPrev);
    const maxStep = Math.max(Math.abs(dyPrev), Math.abs(dyNext));
    let sev: Severidad | null = null;
    if (kink >= 0.35 || maxStep >= 0.55) sev = 'critica';
    else if (kink >= 0.22 || maxStep >= 0.38) sev = 'alta';
    else if (kink >= 0.13) sev = 'media';
    if (!sev) continue;
    if (!worst || SEVERIDAD_RANK[sev] > SEVERIDAD_RANK[worst.severidad] || (sev === worst.severidad && kink > worst.kink)) {
      worst = { index: i, dy: round2(maxStep), kink: round2(kink), severidad: sev };
    }
  }
  return worst;
}

/**
 * Pure 4-wheel kinematic smoothness check over pre-sampled wheel heights (FL, FR, RL, RR per station).
 */
export function computeChassisSmoothnessIssue(
  prevCenterY: number,
  curCenterY: number,
  nextCenterY: number,
  prevPitchRad: number,
  curPitchRad: number,
  curRollRad: number,
  stepM: number,
  speedMs: number,
  stepPrevM = stepM,
  stepNextM = stepM
): { severidad: Severidad; medida: number; unidad: string; contexto: string } | null {
  if (stepPrevM < 0.25 || stepNextM < 0.25) return null;
  const spd = Math.max(1, speedMs);
  const dtPrev = Math.max(0.025, stepPrevM / spd);
  const dtNext = Math.max(0.025, stepNextM / spd);
  const dtMid = 0.5 * (dtPrev + dtNext);
  const vPrev = (curCenterY - prevCenterY) / dtPrev;
  const vNext = (nextCenterY - curCenterY) / dtNext;
  const kinkM = Math.abs((nextCenterY - curCenterY) - (curCenterY - prevCenterY));
  const ay = kinkM >= 0.05 ? Math.abs((vNext - vPrev) / dtMid) : 0;
  const dPitchDeg = Math.abs((curPitchRad - prevPitchRad) * 180) / Math.PI;
  const rollDeg = Math.abs((curRollRad * 180) / Math.PI);

  if (ay >= 45 || dPitchDeg >= 16 || rollDeg >= 26) {
    return {
      severidad: 'critica',
      medida: round2(ay > 0 ? ay : rollDeg),
      unidad: ay > 0 ? 'm/s2' : 'deg',
      contexto: `sacudida fuerte ay=${ay.toFixed(1)}m/s² kink=${kinkM.toFixed(2)}m Δpitch=${dPitchDeg.toFixed(1)}° roll=${rollDeg.toFixed(1)}°`,
    };
  }
  if (ay >= 28 || dPitchDeg >= 11 || rollDeg >= 20) {
    return {
      severidad: 'alta',
      medida: round2(ay > 0 ? ay : rollDeg),
      unidad: ay > 0 ? 'm/s2' : 'deg',
      contexto: `sacudida alta ay=${ay.toFixed(1)}m/s² kink=${kinkM.toFixed(2)}m Δpitch=${dPitchDeg.toFixed(1)}° roll=${rollDeg.toFixed(1)}°`,
    };
  }
  if (ay >= 18 || dPitchDeg >= 8 || rollDeg >= 16) {
    return {
      severidad: 'media',
      medida: round2(ay > 0 ? ay : rollDeg),
      unidad: ay > 0 ? 'm/s2' : 'deg',
      contexto: `bache ay=${ay.toFixed(1)}m/s² kink=${kinkM.toFixed(2)}m Δpitch=${dPitchDeg.toFixed(1)}° roll=${rollDeg.toFixed(1)}°`,
    };
  }
  return null;
}

/**
 * Deduplicates findings within `radiusM` (default 6 m) per category & tile, keeping the worst severity/metric.
 */
export function dedupeHallazgos(
  raw: ReadonlyArray<Hallazgo>,
  radiusM = 6,
  maxHallazgos = Infinity
): Hallazgo[] {
  const r2 = radiusM * radiusM;
  const sorted = [...raw].sort(
    (a, b) =>
      SEVERIDAD_RANK[b.severidad] - SEVERIDAD_RANK[a.severidad] ||
      Math.abs(b.medida) - Math.abs(a.medida)
  );
  const kept: Hallazgo[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const h = sorted[i];
    let dup = false;
    for (let j = 0; j < kept.length; j++) {
      const k = kept[j];
      if (k.categoria !== h.categoria || k.tile !== h.tile) continue;
      const dx = k.x - h.x;
      const dz = k.z - h.z;
      if (dx * dx + dz * dz <= r2) {
        dup = true;
        break;
      }
    }
    if (!dup) {
      kept.push(h);
      if (kept.length >= maxHallazgos) break;
    }
  }
  return kept;
}

function hasTunnelBitNear(
  surfaceIndex: TileRoadSurfaceIndex,
  lx: number,
  lz: number,
  refY: number
): boolean {
  const q = surfaceIndex.quads;
  const m = surfaceIndex.meta;
  for (let qi = 0; qi < surfaceIndex.quadCount; qi++) {
    if ((m[qi] & SURFACE_META_TUNNEL_BIT) === 0) continue;
    const o = qi * 12;
    const minX = Math.min(q[o], q[o + 3], q[o + 6], q[o + 9]) - 0.5;
    const maxX = Math.max(q[o], q[o + 3], q[o + 6], q[o + 9]) + 0.5;
    const minZ = Math.min(q[o + 2], q[o + 5], q[o + 8], q[o + 11]) - 0.5;
    const maxZ = Math.max(q[o + 2], q[o + 5], q[o + 8], q[o + 11]) + 0.5;
    if (lx < minX || lx > maxX || lz < minZ || lz > maxZ) continue;
    const avgY = (q[o + 1] + q[o + 4] + q[o + 7] + q[o + 10]) * 0.25;
    if (Math.abs(avgY - refY) <= 1.2) return true;
  }
  return false;
}

function pointToSegmentDist2D(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number
): number {
  const vx = bx - ax, vz = bz - az;
  const len2 = vx * vx + vz * vz;
  if (len2 < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2));
  return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
}

export interface AnalyzeTileOptions {
  stepM?: number;
  maxHallazgosPerTile?: number;
  wheelbaseM?: number;
  trackM?: number;
  maxSidewalkProbes?: number;
}

/**
 * Runs all 13 intelligent vehicle + pedestrian & visual-collision coherence detectors on one built tile bundle.
 */
export function analyzeTileBundle(
  tile: TileData,
  bundle: TileNearGeometryBundle,
  tileSizeM: number,
  opts: AnalyzeTileOptions = {}
): { hallazgos: Hallazgo[]; stats: TileScanStats } {
  const t0 = performance.now();
  const tileKey = `${tile.ix}_${tile.iz}`;
  const stepM = opts.stepM ?? 0.5;
  const wheelbaseM = opts.wheelbaseM ?? 2.6;
  const halfWb = wheelbaseM * 0.5;
  const halfTrack = (opts.trackM ?? 1.6) * 0.5;
  const halfTile = tileSizeM * 0.5;
  const maxSidewalkProbes = opts.maxSidewalkProbes ?? 320;

  const visualRoadMesh = new TriangleMeshSpatialIndex(bundle.roads?.positions, 12, 0.45);
  const visualBridgeMesh = new TriangleMeshSpatialIndex(bundle.bridges?.positions, 12, 0.45);
  const visualJunctionMesh = new TriangleMeshSpatialIndex(bundle.intersections?.positions, 12, 0.45);
  const visualSidewalkMesh = new TriangleMeshSpatialIndex(bundle.sidewalks?.positions, 12, 0.45);
  const visualFootpathMesh = new TriangleMeshSpatialIndex(bundle.footpaths?.positions, 12, 0.45);
  const visualTerrainMesh = new TriangleMeshSpatialIndex(bundle.terrain?.positions, 16, 0.35);

  const surfaceIndex = bundle.surfaceIndex;
  const sampleRef = createRoadSurfaceSample();
  const sampleNoRef = createRoadSurfaceSample();
  const wheelSample = createRoadSurfaceSample();
  const meshHit: MeshSampleHit = { hit: false, y: 0, nx: 0, ny: 1, nz: 0 };
  const meshHit2: MeshSampleHit = { hit: false, y: 0, nx: 0, ny: 1, nz: 0 };

  const roadByOsmId = new Map<number, TileData['renderRoads'][number]>();
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (!roadByOsmId.has(r.osmId)) roadByOsmId.set(r.osmId, r);
  }

  const depressedSet = new Set<number>(bundle.tunnelDiagnostics?.depressedOsmIds ?? []);
  const hallazgos: Hallazgo[] = [];
  let viasVehiculares = 0;
  let senderosPeatonales = 0;
  let acerasMuestreadas = 0;
  let muestras = 0;
  let muestrasPeaton = 0;

  const pushFinding = (h: Hallazgo, road?: TileData['renderRoads'][number], agente?: 'vehiculo' | 'peaton'): void => {
    hallazgos.push({
      ...h,
      worldX: round2(tile.centerX + h.x),
      worldZ: round2(tile.centerZ + h.z),
      nombreVia: h.nombreVia ?? (road?.name ? road.name : undefined),
      claseVia: h.claseVia ?? road?.roadClass,
      agente: h.agente ?? agente ?? 'vehiculo',
    });
  };

  const solvedMap = bundle.solvedRoadProfilesByOsmId ?? {};
  for (const [osmStr, polylines] of Object.entries(solvedMap)) {
    const osmId = Number(osmStr);
    const road = roadByOsmId.get(osmId);
    if (!road || road.roadClass > 4) continue;
    const isBridge = Boolean(road.bridge);
    const isTunnel = Boolean(road.tunnel);
    const isDepressed = depressedSet.has(osmId);
    const halfW = Math.max(1.5, (road.widthM || 6) * 0.5);
    const gradeLim = gradeLimitsForRoadClass(road.roadClass);
    const speedMs = cruiseSpeedForRoadClass(road.roadClass);

    for (let pi = 0; pi < polylines.length; pi++) {
      const packed = polylines[pi];
      const nPts = Math.floor(packed.length / 3);
      if (nPts < 2) continue;
      viasVehiculares++;

      // 9. curva_glitcheada (polyline geometry)
      const curveIssues = detectCurvasGlitcheadas(packed, road.roadClass);
      for (let ci = 0; ci < curveIssues.length; ci++) {
        const ciItem = curveIssues[ci];
        if (Math.abs(ciItem.x) > halfTile - 0.5 || Math.abs(ciItem.z) > halfTile - 0.5) continue;
        hallazgos.push({
          categoria: 'curva_glitcheada',
          severidad: ciItem.severidad,
          tile: tileKey,
          x: round2(ciItem.x),
          z: round2(ciItem.z),
          y: round2(ciItem.y),
          osmId,
          medida: ciItem.medida,
          unidad: ciItem.unidad,
          contexto: ciItem.contexto,
        });
      }

      // Walk along polyline in 0.5 m steps
      const stationYs: number[] = [];
      const stationXs: number[] = [];
      const stationZs: number[] = [];
      const stationPitches: number[] = [];
      const stationRolls: number[] = [];
      let prevColY: number | null = null;
      let prevX = 0;
      let prevZ = 0;
      let refY = packed[1];

      for (let k = 0; k < nPts - 1; k++) {
        const ax = packed[k * 3], ay = packed[k * 3 + 1], az = packed[k * 3 + 2];
        const bx = packed[(k + 1) * 3], by = packed[(k + 1) * 3 + 1], bz = packed[(k + 1) * 3 + 2];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 0.05) continue;
        const dirX = (bx - ax) / segLen;
        const dirZ = (bz - az) / segLen;
        const rightX = -dirZ;
        const rightZ = dirX;
        const steps = Math.max(1, Math.ceil(segLen / stepM));

        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          const lx = ax + (bx - ax) * t;
          const lz = az + (bz - az) * t;
          const profY = ay + (by - ay) * t;
          if (Math.abs(lx) > halfTile - 0.5 || Math.abs(lz) > halfTile - 0.5) {
            prevColY = null;
            refY = profY;
            continue;
          }
          muestras++;
          const wx = tile.centerX + lx;
          const wz = tile.centerZ + lz;
          const nearBorder = Math.abs(lx) > halfTile - 4 || Math.abs(lz) > halfTile - 4;
          const nearEnd = (k === 0 && s === 0) || (k === nPts - 2 && s === steps - 1);

          // Sample collision surface with refY (using profile Y as anchor only on first sample or after reset)
          const probeRefY = prevColY !== null ? Math.min(Math.max(prevColY, profY - 2.0), profY + 2.0) : profY;
          surfaceIndex.sampleWorldInPlace(wx, wz, probeRefY, sampleRef);
          surfaceIndex.sampleWorldInPlace(wx, wz, undefined, sampleNoRef);

          const colY = sampleRef.y;

          // 4. via_desconectada: lost floor inside vehicular carriageway
          if (sampleRef.kind === SURFACE_KIND_TERRAIN && !isTunnel) {
            const hasVis =
              visualRoadMesh.sampleClosestInPlace(lx, lz, profY, 0.8, 0.8, meshHit) ||
              visualJunctionMesh.sampleClosestInPlace(lx, lz, profY, 0.8, 0.8, meshHit) ||
              (isBridge && visualBridgeMesh.sampleClosestInPlace(lx, lz, profY, 0.8, 0.8, meshHit));
            hallazgos.push({
              categoria: 'via_desconectada',
              severidad: hasVis ? 'critica' : 'alta',
              tile: tileKey,
              x: round2(lx),
              z: round2(lz),
              y: round2(colY),
              osmId,
              medida: round2(Math.abs(colY - profY)),
              unidad: 'm',
              contexto: hasVis
                ? `calzada visual sin colisión (cayó a terreno, c${road.roadClass})`
                : `pérdida de piso en calzada (cayó a terreno${nearBorder ? ' en borde' : ''})`,
            });
          } else if (sampleRef.kind === SURFACE_KIND_SIDEWALK && !nearEnd) {
            hallazgos.push({
              categoria: 'acera_invasiva',
              severidad: 'alta',
              tile: tileKey,
              x: round2(lx),
              z: round2(lz),
              y: round2(colY),
              osmId,
              medida: round2(Math.max(0, colY - profY)),
              unidad: 'm',
              contexto: `colisión reporta acera en eje vehicular (c${road.roadClass})`,
            });
          }

          // 1. desfase_visual_colision: compare collision vs visual road/bridge/junction mesh
          if (!isTunnel) {
            let visFound = false;
            if (isBridge && visualBridgeMesh.sampleClosestInPlace(lx, lz, colY, 1.5, 1.5, meshHit)) {
              visFound = true;
            } else if (visualRoadMesh.sampleClosestInPlace(lx, lz, colY, 1.5, 1.5, meshHit)) {
              visFound = true;
            } else if (visualJunctionMesh.sampleClosestInPlace(lx, lz, colY, 1.5, 1.5, meshHit)) {
              visFound = true;
            }
            if (visFound) {
              const dyVis = Math.abs(colY - meshHit.y);
              const angDeg = normalAngleDeg(
                sampleRef.nx, sampleRef.ny, sampleRef.nz,
                meshHit.nx, meshHit.ny, meshHit.nz
              );
              if (dyVis > 0.08 || angDeg > 14) {
                const sev: Severidad =
                  dyVis > 0.35 || angDeg > 28 ? 'critica' : dyVis > 0.18 || angDeg > 20 ? 'alta' : 'media';
                hallazgos.push({
                  categoria: 'desfase_visual_colision',
                  severidad: sev,
                  tile: tileKey,
                  x: round2(lx),
                  z: round2(lz),
                  y: round2(colY),
                  osmId,
                  medida: round2(dyVis > 0.08 ? dyVis : angDeg),
                  unidad: dyVis > 0.08 ? 'm' : 'deg',
                  contexto: `colY=${colY.toFixed(2)} visY=${meshHit.y.toFixed(2)} Δn=${angDeg.toFixed(1)}°`,
                });
              }
            }
          }

          // 2. salto_multinivel: flag no-refY hijack as media (expected on viaducts/tunnels unless refY is omitted)
          const noRefDiff = Math.abs(sampleNoRef.y - colY);
          if ((isBridge || isTunnel) && noRefDiff > 1.8) {
            hallazgos.push({
              categoria: 'salto_multinivel',
              severidad: 'media',
              tile: tileKey,
              x: round2(lx),
              z: round2(lz),
              y: round2(colY),
              osmId,
              medida: round2(noRefDiff),
              unidad: 'm',
              contexto: `${isBridge ? 'puente' : 'túnel'}: requiere refY (sin refY salta ${noRefDiff.toFixed(2)}m: ${colY.toFixed(2)}→${sampleNoRef.y.toFixed(2)})`,
            });
          }

          // 5. pendiente_irreal + step check
          if (prevColY !== null) {
            const horiz = Math.hypot(lx - prevX, lz - prevZ);
            if (horiz >= 0.25) {
              const dy = colY - prevColY;
              const absGrade = Math.abs(dy) / horiz;
              if (Math.abs(dy) > 1.5 && horiz < 1.2) {
                hallazgos.push({
                  categoria: 'salto_multinivel',
                  severidad: 'critica',
                  tile: tileKey,
                  x: round2(lx),
                  z: round2(lz),
                  y: round2(colY),
                  osmId,
                  medida: round2(Math.abs(dy)),
                  unidad: 'm',
                  contexto: `salto vertical abrupto ${prevColY.toFixed(2)}→${colY.toFixed(2)} en ${horiz.toFixed(2)}m`,
                });
              } else if (absGrade > gradeLim.media && !isTunnel) {
                const sev: Severidad =
                  absGrade > gradeLim.critica ? 'critica' : absGrade > gradeLim.alta ? 'alta' : 'media';
                hallazgos.push({
                  categoria: 'pendiente_irreal',
                  severidad: sev,
                  tile: tileKey,
                  x: round2(lx),
                  z: round2(lz),
                  y: round2(colY),
                  osmId,
                  medida: round2(absGrade * 100),
                  unidad: '%',
                  contexto: `pendiente ${(absGrade * 100).toFixed(1)}% (c${road.roadClass}, límite ${(gradeLim.media * 100).toFixed(0)}%)`,
                });
              }
            }
          }

          // 7. deprimido_roto: terrain poking above depressed roadway
          if (isDepressed && visualTerrainMesh.sampleClosestInPlace(lx, lz, colY, 3.0, 0.2, meshHit2)) {
            const poke = meshHit2.y - colY;
            if (poke > 0.14) {
              hallazgos.push({
                categoria: 'deprimido_roto',
                severidad: poke > 0.6 ? 'critica' : poke > 0.3 ? 'alta' : 'media',
                tile: tileKey,
                x: round2(lx),
                z: round2(lz),
                y: round2(colY),
                osmId,
                medida: round2(poke),
                unidad: 'm',
                contexto: `terreno invade deprimido (+${poke.toFixed(2)}m sobre calzada)`,
              });
            }
          }

          // 8. acera_invasiva: check visual sidewalks inside carriageway (centerline + ±inner lane)
          if (!isTunnel && !isBridge) {
            const innerOff = Math.max(0, halfW - 0.55);
            const probeOffsets = innerOff > 0.4 ? [0, -innerOff, innerOff] : [0];
            for (let oi = 0; oi < probeOffsets.length; oi++) {
              const px = lx + rightX * probeOffsets[oi];
              const pz = lz + rightZ * probeOffsets[oi];
              if (visualSidewalkMesh.sampleClosestInPlace(px, pz, colY, 0.95, 0.3, meshHit2)) {
                const dySw = meshHit2.y - colY;
                const onCenter = oi === 0;
                const sev: Severidad =
                  dySw >= 0.18 || (onCenter && dySw >= 0.05) ? 'critica' : dySw >= 0.08 ? 'alta' : 'media';
                hallazgos.push({
                  categoria: 'acera_invasiva',
                  severidad: sev,
                  tile: tileKey,
                  x: round2(px),
                  z: round2(pz),
                  y: round2(meshHit2.y),
                  osmId,
                  medida: round2(Math.abs(dySw)),
                  unidad: 'm',
                  contexto: `acera visual en calzada (${onCenter ? 'eje' : 'carril'}, Δy=${dySw >= 0 ? '+' : ''}${dySw.toFixed(2)}m)`,
                });
                break;
              }
            }
          }

          // 10. suavidad_conduccion: 4-wheel footprint heights
          const flOk = surfaceIndex.sampleWorldInPlace(
            wx + dirX * halfWb - rightX * halfTrack,
            wz + dirZ * halfWb - rightZ * halfTrack,
            colY,
            wheelSample
          );
          const flY = flOk ? wheelSample.y : colY;
          const frOk = surfaceIndex.sampleWorldInPlace(
            wx + dirX * halfWb + rightX * halfTrack,
            wz + dirZ * halfWb + rightZ * halfTrack,
            colY,
            wheelSample
          );
          const frY = frOk ? wheelSample.y : colY;
          const rlOk = surfaceIndex.sampleWorldInPlace(
            wx - dirX * halfWb - rightX * halfTrack,
            wz - dirZ * halfWb - rightZ * halfTrack,
            colY,
            wheelSample
          );
          const rlY = rlOk ? wheelSample.y : colY;
          const rrOk = surfaceIndex.sampleWorldInPlace(
            wx - dirX * halfWb + rightX * halfTrack,
            wz - dirZ * halfWb + rightZ * halfTrack,
            colY,
            wheelSample
          );
          const rrY = rrOk ? wheelSample.y : colY;

          const frontAvg = (flY + frY) * 0.5;
          const rearAvg = (rlY + rrY) * 0.5;
          const leftAvg = (flY + rlY) * 0.5;
          const rightAvg = (frY + rrY) * 0.5;
          const pitchRad = Math.atan2(frontAvg - rearAvg, wheelbaseM);
          const rollRad = Math.atan2(leftAvg - rightAvg, halfTrack * 2);

          stationYs.push(colY);
          stationXs.push(lx);
          stationZs.push(lz);
          stationPitches.push(pitchRad);
          stationRolls.push(rollRad);

          if (stationYs.length >= 3) {
            const m = stationYs.length - 2;
            const bache = detectBacheEscalon(
              [stationYs[m - 1], stationYs[m], stationYs[m + 1]],
              stepM
            );
            if (bache) {
              hallazgos.push({
                categoria: 'bache_escalon',
                severidad: bache.severidad,
                tile: tileKey,
                x: round2(stationXs[m]),
                z: round2(stationZs[m]),
                y: round2(stationYs[m]),
                osmId,
                medida: bache.kink,
                unidad: 'm',
                contexto: `quiebre Δ²y=${bache.kink.toFixed(2)}m step=${bache.dy.toFixed(2)}m${nearBorder ? ' (borde)' : nearEnd ? ' (extremo)' : ''}`,
              });
            }
            const dsPrev = Math.hypot(stationXs[m] - stationXs[m - 1], stationZs[m] - stationZs[m - 1]);
            const dsNext = Math.hypot(stationXs[m + 1] - stationXs[m], stationZs[m + 1] - stationZs[m]);
            const smooth = computeChassisSmoothnessIssue(
              stationYs[m - 1],
              stationYs[m],
              stationYs[m + 1],
              stationPitches[m - 1],
              stationPitches[m],
              stationRolls[m],
              stepM,
              speedMs,
              dsPrev,
              dsNext
            );
            if (smooth) {
              hallazgos.push({
                categoria: 'suavidad_conduccion',
                severidad: smooth.severidad,
                tile: tileKey,
                x: round2(stationXs[m]),
                z: round2(stationZs[m]),
                y: round2(stationYs[m]),
                osmId,
                medida: smooth.medida,
                unidad: smooth.unidad,
                contexto: smooth.contexto,
              });
            }
          }

          prevColY = colY;
          prevX = lx;
          prevZ = lz;
          refY = colY;
        }
      }
      void refY;

      // 11. Orphan sidewalk collision box check along road shoulders (collision reports sidewalk without visual sidewalk mesh)
      if (!isTunnel && !isBridge && road.roadClass >= 1 && road.roadClass <= 3) {
        const shoulderOff = halfW + 0.9;
        for (let k = 0; k < nPts - 1; k++) {
          const ax = packed[k * 3], ay = packed[k * 3 + 1], az = packed[k * 3 + 2];
          const bx = packed[(k + 1) * 3], by = packed[(k + 1) * 3 + 1], bz = packed[(k + 1) * 3 + 2];
          const segLen = Math.hypot(bx - ax, bz - az);
          if (segLen < 0.8) continue;
          const rightX = -(bz - az) / segLen;
          const rightZ = (bx - ax) / segLen;
          const shoulderSteps = Math.max(1, Math.floor(segLen / 5.0));
          for (let s = 0; s < shoulderSteps; s++) {
            const t = (s + 0.5) / shoulderSteps;
            const cx = ax + (bx - ax) * t;
            const cz = az + (bz - az) * t;
            const cy = ay + (by - ay) * t;
            for (let side = -1; side <= 1; side += 2) {
              const sx = cx + rightX * shoulderOff * side;
              const sz = cz + rightZ * shoulderOff * side;
              if (Math.abs(sx) > halfTile - 1.5 || Math.abs(sz) > halfTile - 1.5) continue;
              muestrasPeaton++;
              surfaceIndex.sampleWorldInPlace(tile.centerX + sx, tile.centerZ + sz, cy + 0.14, sampleRef);
              if (sampleRef.kind !== SURFACE_KIND_SIDEWALK) continue;
              const hasVisSw = visualSidewalkMesh.sampleClosestInPlace(sx, sz, sampleRef.y, 0.45, 0.45, meshHit);
              if (!hasVisSw) {
                pushFinding({
                  categoria: 'acera_colision_desfase',
                  severidad: 'alta',
                  tile: tileKey,
                  x: round2(sx),
                  z: round2(sz),
                  y: round2(sampleRef.y),
                  osmId,
                  medida: 0.14,
                  unidad: 'm',
                  contexto: `colisión fantasma de acera sin malla visual (hombro ${side < 0 ? 'izq' : 'der'}, c${road.roadClass})`,
                }, road, 'peaton');
              }
            }
          }
        }
      }
    }
  }

  // 12. Pedestrian simulation on visual sidewalk mesh (bundle.sidewalks)
  const swPos = bundle.sidewalks?.positions;
  if (swPos && swPos.length >= 9) {
    const swTriCount = Math.floor(swPos.length / 9);
    const swStride = Math.max(1, Math.ceil(swTriCount / maxSidewalkProbes));
    const swVisitedCells = new Set<string>();
    for (let ti = 0; ti < swTriCount; ti += swStride) {
      const o = ti * 9;
      const ax = swPos[o], ay = swPos[o + 1], az = swPos[o + 2];
      const bx = swPos[o + 3], by = swPos[o + 4], bz = swPos[o + 5];
      const cx = swPos[o + 6], cy = swPos[o + 7], cz = swPos[o + 8];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-6 || ny / nLen < 0.5) continue;
      nx /= nLen; ny /= nLen; nz /= nLen;

      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      if (Math.abs(mx) > halfTile - 1 || Math.abs(mz) > halfTile - 1) continue;

      const cellKey = `${Math.floor(mx / 3)}_${Math.floor(mz / 3)}`;
      if (swVisitedCells.has(cellKey)) continue;
      swVisitedCells.add(cellKey);

      acerasMuestreadas++;
      muestrasPeaton++;
      const wx = tile.centerX + mx;
      const wz = tile.centerZ + mz;
      surfaceIndex.sampleWorldInPlace(wx, wz, my, sampleRef);
      const swIssue = evaluateSidewalkCollisionPoint(
        my, nx, ny, nz,
        sampleRef.y, sampleRef.kind,
        sampleRef.nx, sampleRef.ny, sampleRef.nz
      );
      if (swIssue) {
        pushFinding({
          categoria: swIssue.categoria,
          severidad: swIssue.severidad,
          tile: tileKey,
          x: round2(mx),
          z: round2(mz),
          y: round2(my),
          osmId: 0,
          medida: swIssue.medida,
          unidad: swIssue.unidad,
          contexto: swIssue.contexto,
        }, undefined, 'peaton');
      }

      // Check pedestrian curb/step continuity slightly forward along the sidewalk triangle
      const edgeLen = Math.hypot(bx - ax, bz - az);
      if (edgeLen >= 0.45) {
        const probeDist = Math.min(1.0, edgeLen * 0.5);
        const stepX = mx + ((bx - ax) / edgeLen) * probeDist;
        const stepZ = mz + ((bz - az) / edgeLen) * probeDist;
        if (Math.abs(stepX) <= halfTile - 1 && Math.abs(stepZ) <= halfTile - 1) {
          surfaceIndex.sampleWorldInPlace(tile.centerX + stepX, tile.centerZ + stepZ, sampleRef.y, wheelSample);
          const stepIssue = evaluatePedestrianStep(sampleRef.y, wheelSample.y, probeDist, 'acera');
          if (stepIssue) {
            pushFinding({
              categoria: 'peaton_obstaculo',
              severidad: stepIssue.severidad,
              tile: tileKey,
              x: round2(stepX),
              z: round2(stepZ),
              y: round2(wheelSample.y),
              osmId: 0,
              medida: stepIssue.medida,
              unidad: stepIssue.unidad,
              contexto: stepIssue.contexto,
            }, undefined, 'peaton');
          }
        }
      }
    }
  }

  // 13. Pedestrian walk simulation along footpaths/senderos (roadClass >= 5)
  const pedStepM = 1.0;
  for (let ri = 0; ri < tile.renderRoads.length; ri++) {
    const road = tile.renderRoads[ri];
    if (road.roadClass < 5) continue;
    const ptsDm = road.ptsDm;
    const nPts = Math.floor(ptsDm.length / 2);
    if (nPts < 2) continue;
    senderosPeatonales++;
    const profList = solvedMap[road.osmId];
    const hasSolved = Boolean(profList && profList.length > 0);
    const polyList: number[][] = hasSolved
      ? profList!
      : [Array.from({ length: nPts }, (_, idx) => [ptsDm[idx * 2] * 0.1, 0, ptsDm[idx * 2 + 1] * 0.1]).flat()];

    for (let pi = 0; pi < polyList.length; pi++) {
      const pl = polyList[pi];
      const np = Math.floor(pl.length / 3);
      let prevPedY: number | null = null;
      let prevPedX = 0;
      let prevPedZ = 0;
      for (let k = 0; k < np - 1; k++) {
        const ax = pl[k * 3], ay = pl[k * 3 + 1], az = pl[k * 3 + 2];
        const bx = pl[(k + 1) * 3], by = pl[(k + 1) * 3 + 1], bz = pl[(k + 1) * 3 + 2];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 0.2) continue;
        const steps = Math.max(1, Math.ceil(segLen / pedStepM));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          const lx = ax + (bx - ax) * t;
          const lz = az + (bz - az) * t;
          const profY = hasSolved ? ay + (by - ay) * t : undefined;
          if (Math.abs(lx) > halfTile - 1 || Math.abs(lz) > halfTile - 1) {
            prevPedY = null;
            continue;
          }
          muestrasPeaton++;
          const wx = tile.centerX + lx;
          const wz = tile.centerZ + lz;
          surfaceIndex.sampleWorldInPlace(wx, wz, profY, sampleRef);
          const colY = sampleRef.y;

          // Check footpath visual mesh vs collision height
          if (visualFootpathMesh.sampleClosestInPlace(lx, lz, colY, 1.8, 1.8, meshHit)) {
            const dyFp = colY - meshHit.y;
            const absDy = Math.abs(dyFp);
            if (absDy > 0.22) {
              pushFinding({
                categoria: 'peaton_traspaso',
                severidad: absDy > 0.55 ? 'critica' : absDy > 0.35 ? 'alta' : 'media',
                tile: tileKey,
                x: round2(lx),
                z: round2(lz),
                y: round2(colY),
                osmId: road.osmId,
                medida: round2(absDy),
                unidad: 'm',
                contexto: `sendero visual/colisión desfasado (visY=${meshHit.y.toFixed(2)} colY=${colY.toFixed(2)} Δy=${dyFp >= 0 ? '+' : ''}${dyFp.toFixed(2)}m)`,
              }, road, 'peaton');
            }
          }

          if (prevPedY !== null) {
            const horiz = Math.hypot(lx - prevPedX, lz - prevPedZ);
            const pedStep = evaluatePedestrianStep(prevPedY, colY, horiz, `sendero c${road.roadClass}`);
            if (pedStep) {
              pushFinding({
                categoria: 'peaton_obstaculo',
                severidad: pedStep.severidad,
                tile: tileKey,
                x: round2(lx),
                z: round2(lz),
                y: round2(colY),
                osmId: road.osmId,
                medida: pedStep.medida,
                unidad: pedStep.unidad,
                contexto: pedStep.contexto,
              }, road, 'peaton');
            }
          }

          prevPedY = colY;
          prevPedX = lx;
          prevPedZ = lz;
        }
      }
    }
  }

  // 6. tunel_roto & 7. deprimido_roto (using tunnelDiagnostics)
  const td = bundle.tunnelDiagnostics;
  const tuneles = td ? td.chains.length : 0;
  const deprimidos = td ? td.depressedOsmIds.length : 0;

  if (td) {
    for (let ci = 0; ci < td.chains.length; ci++) {
      const ch = td.chains[ci];
      const nPts = Math.floor(ch.packedPoints.length / 7);
      if (!ch.meetsClearance || ch.minClearanceM < td.minClearanceM) {
        const px = nPts > 0 ? ch.packedPoints[0] - tile.centerX : 0;
        const pz = nPts > 0 ? ch.packedPoints[2 - 1] - tile.centerZ : 0;
        const py = nPts > 0 ? ch.packedPoints[3] : ch.minY;
        pushFinding({
          categoria: 'tunel_roto',
          severidad: ch.minClearanceM < td.minClearanceM - 1.5 ? 'critica' : 'alta',
          tile: tileKey,
          x: round2(px),
          z: round2(pz),
          y: round2(py),
          osmId: 0,
          medida: round2(ch.minClearanceM),
          unidad: 'm',
          contexto: `túnel ${ch.chainId} gálibo=${ch.minClearanceM.toFixed(2)}m (<${td.minClearanceM}m)`,
        });
      }
      if (ch.maxGrade > td.maxGrade * 1.15) {
        const px = nPts > 0 ? ch.packedPoints[0] - tile.centerX : 0;
        const pz = nPts > 0 ? ch.packedPoints[1] - tile.centerZ : 0;
        const py = nPts > 0 ? ch.packedPoints[3] : ch.minY;
        pushFinding({
          categoria: 'tunel_roto',
          severidad: ch.maxGrade > td.maxGrade * 1.5 ? 'critica' : 'alta',
          tile: tileKey,
          x: round2(px),
          z: round2(pz),
          y: round2(py),
          osmId: 0,
          medida: round2(ch.maxGrade * 100),
          unidad: '%',
          contexto: `túnel ${ch.chainId} pendiente=${(ch.maxGrade * 100).toFixed(1)}% (máx ${(td.maxGrade * 100).toFixed(0)}%)`,
        });
      }
      // Sample interior tunnel points for missing floor quad / missing SURFACE_META_TUNNEL_BIT
      for (let pi = 0; pi < nPts; pi++) {
        const wx = ch.packedPoints[pi * 7];
        const wz = ch.packedPoints[pi * 7 + 1];
        const wy = ch.packedPoints[pi * 7 + 3];
        const isPortal = ch.packedPoints[pi * 7 + 6] > 0.5;
        const lx = wx - tile.centerX;
        const lz = wz - tile.centerZ;
        if (Math.abs(lx) > halfTile - 1 || Math.abs(lz) > halfTile - 1) continue;
        if (!isPortal) {
          surfaceIndex.sampleWorldInPlace(wx, wz, wy + 0.1, sampleRef);
          if (sampleRef.kind === SURFACE_KIND_TERRAIN || Math.abs(sampleRef.y - wy) > 0.5) {
            pushFinding({
              categoria: 'tunel_roto',
              severidad: 'critica',
              tile: tileKey,
              x: round2(lx),
              z: round2(lz),
              y: round2(wy),
              osmId: 0,
              medida: round2(Math.abs(sampleRef.y - wy)),
              unidad: 'm',
              contexto: `túnel ${ch.chainId} sin piso colisionable en interior (Δy=${(sampleRef.y - wy).toFixed(2)}m)`,
            });
          } else if (!hasTunnelBitNear(surfaceIndex, lx, lz, wy)) {
            pushFinding({
              categoria: 'tunel_roto',
              severidad: 'alta',
              tile: tileKey,
              x: round2(lx),
              z: round2(lz),
              y: round2(wy),
              osmId: 0,
              medida: 0,
              unidad: 'bit',
              contexto: `túnel ${ch.chainId} falta SURFACE_META_TUNNEL_BIT en quad de piso`,
            });
          }
        }
      }
    }

    for (let pi = 0; pi < td.portals.length; pi++) {
      const pt = td.portals[pi];
      if (pt.solvedY === null) continue;
      const lx = pt.x - tile.centerX;
      const lz = pt.z - tile.centerZ;
      if (Math.abs(lx) > halfTile - 1 || Math.abs(lz) > halfTile - 1) continue;
      surfaceIndex.sampleWorldInPlace(pt.x, pt.z, pt.solvedY + 0.15, sampleRef);
      const dy = Math.abs(sampleRef.y - pt.solvedY);
      if (dy > 0.35 || sampleRef.kind === SURFACE_KIND_TERRAIN) {
        pushFinding({
          categoria: 'tunel_roto',
          severidad: dy > 1.0 ? 'critica' : 'alta',
          tile: tileKey,
          x: round2(lx),
          z: round2(lz),
          y: round2(pt.solvedY),
          osmId: 0,
          medida: round2(dy),
          unidad: 'm',
          contexto: `portal ${pt.id} salto/desconexión Δy=${dy.toFixed(2)}m (kind=${sampleRef.kind})`,
        });
      }
    }

    // Check if any trench wall cuts inside a depressed road corridor
    for (let wi = 0; wi < td.trenchWalls.length; wi++) {
      const tw = td.trenchWalls[wi];
      const nv = Math.floor(tw.packedVerts.length / 4);
      if (nv < 2) continue;
      for (let k = 0; k < tw.sourceRoadOsmIds.length; k++) {
        const oid = tw.sourceRoadOsmIds[k];
        const r = roadByOsmId.get(oid);
        const polys = solvedMap[oid];
        if (!r || !polys) continue;
        const hw = Math.max(1.5, (r.widthM || 6) * 0.5);
        for (let vi = 0; vi < nv; vi++) {
          const lx = tw.packedVerts[vi * 4] - tile.centerX;
          const lz = tw.packedVerts[vi * 4 + 1] - tile.centerZ;
          const yBot = tw.packedVerts[vi * 4 + 2];
          if (Math.abs(lx) > halfTile - 1 || Math.abs(lz) > halfTile - 1) continue;
          for (let pj = 0; pj < polys.length; pj++) {
            const pl = polys[pj];
            const np = Math.floor(pl.length / 3);
            for (let si = 0; si < np - 1; si++) {
              const d = pointToSegmentDist2D(
                lx, lz,
                pl[si * 3], pl[si * 3 + 2],
                pl[(si + 1) * 3], pl[(si + 1) * 3 + 2]
              );
              if (d < hw - 0.35) {
                pushFinding({
                  categoria: 'deprimido_roto',
                  severidad: 'critica',
                  tile: tileKey,
                  x: round2(lx),
                  z: round2(lz),
                  y: round2(yBot),
                  osmId: oid,
                  medida: round2(hw - d),
                  unidad: 'm',
                  contexto: `muro de trinchera invade calzada (${(hw - d).toFixed(2)}m dentro)`,
                }, r);
                break;
              }
            }
          }
        }
      }
    }
  }

  // 4. via_desconectada at junctions: verify junction center has drivable surface
  const junctions = bundle.junctions ?? [];
  for (let ji = 0; ji < junctions.length; ji++) {
    const j = junctions[ji];
    if (Math.abs(j.centerX) > halfTile - 1 || Math.abs(j.centerZ) > halfTile - 1) continue;
    surfaceIndex.sampleWorldInPlace(
      tile.centerX + j.centerX,
      tile.centerZ + j.centerZ,
      j.surfaceY + 0.1,
      sampleRef
    );
    if (sampleRef.kind === SURFACE_KIND_TERRAIN) {
      pushFinding({
        categoria: 'via_desconectada',
        severidad: 'critica',
        tile: tileKey,
        x: round2(j.centerX),
        z: round2(j.centerZ),
        y: round2(j.surfaceY),
        osmId: 0,
        medida: round2(Math.abs(sampleRef.y - j.surfaceY)),
        unidad: 'm',
        contexto: `cruce ${j.id} sin colisión en centro (cayó a terreno)`,
      });
    }
  }

  // Enrich worldX/worldZ for vehicular findings pushed directly earlier
  for (let i = 0; i < hallazgos.length; i++) {
    const h = hallazgos[i];
    if (h.worldX === undefined) h.worldX = round2(tile.centerX + h.x);
    if (h.worldZ === undefined) h.worldZ = round2(tile.centerZ + h.z);
    if (h.agente === undefined) h.agente = 'vehiculo';
    if (h.osmId && h.claseVia === undefined) {
      const r = roadByOsmId.get(h.osmId);
      if (r) {
        h.claseVia = r.roadClass;
        if (r.name) h.nombreVia = r.name;
      }
    }
  }

  const dedupedFull = dedupeHallazgos(hallazgos, 6);
  const porCategoria = createEmptyCategoriaCounts();
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  for (let i = 0; i < dedupedFull.length; i++) {
    const h = dedupedFull[i];
    porCategoria[h.categoria]++;
    if (h.severidad === 'critica') criticas++;
    else if (h.severidad === 'alta') altas++;
    else medias++;
  }
  const deduped =
    opts.maxHallazgosPerTile !== undefined && opts.maxHallazgosPerTile < dedupedFull.length
      ? dedupedFull.slice(0, opts.maxHallazgosPerTile)
      : dedupedFull;

  return {
    hallazgos: deduped,
    stats: {
      tile: tileKey,
      viasVehiculares,
      senderosPeatonales,
      acerasMuestreadas,
      muestras,
      muestrasPeaton,
      cruces: junctions.length,
      tuneles,
      deprimidos,
      hallazgosBrutos: hallazgos.length,
      hallazgosDeduplicados: dedupedFull.length,
      criticas,
      altas,
      medias,
      porCategoria,
      duracionMs: Math.round(performance.now() - t0),
    },
  };
}
