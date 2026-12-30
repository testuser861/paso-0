import type { StaticCollider } from './types';

/**
 * Shared exact coordinates & dimensions for Catedral Nuestra Señora de las Mercedes
 * (Caldas, Antioquia) and its flanking Parque Principal block.
 * Pure math module (no Three.js or circular imports) so visuals, walkable surface heights,
 * and static collision hulls stay locked to the millimeter in both Caldas clásico and
 * Valle de Aburrá streaming.
 */
export const CATEDRAL_LAS_MERCEDES_OSM_ID = 431969846;

/** Sidewalk elevation above flat terrain (matches SURFACE_SIDEWALK_HEIGHT in geo.ts). */
export const CATEDRAL_SIDEWALK_ELEV_M = 0.17;
/** Atrium terrace height above the joined sidewalk promenade (6 comfortable steps of 0.175 m). */
export const CATEDRAL_ATRIUM_RISE_M = 1.05;

export const CATEDRAL_ATRIUM_W0 = -0.4;
export const CATEDRAL_ATRIUM_W1 = 2.25;

// Front 6 steps span across all 3 cathedral portals (right corner meets the top landing of the ramp).
export const CATEDRAL_STEPS_U0 = -10.2;
export const CATEDRAL_STEPS_W0 = 2.25;
export const CATEDRAL_NUM_STEPS = 6;
export const CATEDRAL_STEP_DEPTH = 0.28;
export const CATEDRAL_STEPS_W1 = CATEDRAL_STEPS_W0 + CATEDRAL_NUM_STEPS * CATEDRAL_STEP_DEPTH; // 3.93 m

// Side steps descending from the right end of the atrium down to Mundo Oral's upper storefront sidewalk.
export const CATEDRAL_SIDE_STEPS_U1 = -11.25;
export const CATEDRAL_SIDE_STEPS_U0 = CATEDRAL_SIDE_STEPS_U1 - CATEDRAL_NUM_STEPS * CATEDRAL_STEP_DEPTH; // -12.93 m
export const CATEDRAL_SIDE_STEPS_W0 = 0.0;
export const CATEDRAL_SIDE_STEPS_W1 = 2.25;

// Long double-balustrade sloped ramp running in front of Mundo Oral, Radianty, C.C. Caldas & CrediÓpticas.
export const CATEDRAL_RAMP_U0 = -25.0;
export const CATEDRAL_RAMP_U1 = -10.2;
export const CATEDRAL_RAMP_W0 = 2.28;
export const CATEDRAL_RAMP_W1 = 3.68;
export const CATEDRAL_RAMP_RAIL_H = 0.90;

export const CATEDRAL_BENCH_U_CENTERS: readonly number[] = [-1.8, 2.2, 6.2, 9.6];
export const CATEDRAL_BENCH_HALF_U = 0.62;
export const CATEDRAL_BENCH_W0 = 1.56;
export const CATEDRAL_BENCH_W1 = 2.06;

/** Empty-lot white colonial Centro Comercial Caldas / Crediópticas building on the right side. */
export const CATEDRAL_CC_U0 = -26.53;
export const CATEDRAL_CC_U1 = -14.02;
export const CATEDRAL_CC_W0 = -25.6;
export const CATEDRAL_CC_W1 = 0.0;

/** Flanking block span in local `u` (California corner .. Left Colonial corner). */
export const CATEDRAL_BLOCK_U_MIN = -45.95;
export const CATEDRAL_BLOCK_U_MAX = 38.35;

/**
 * Exact Carrera 50 outer-sidewalk inner edge `w(u)` in Caldas clásico (centerline minus 7.82 m),
 * ensuring our joined promenade connects seamlessly to Carrera 50's brick sidewalk with zero
 * grass gap and zero overlap onto the drivable asphalt carriageway.
 */
const CALDAS_PROMENADE_PROFILE_UW: ReadonlyArray<readonly [number, number]> = [
  [-45.95, 0.0],
  [-40.83, 0.72],
  [-30.4, 3.22],
  [-24.06, 3.9],
  [-13.52, 4.48],
  [8.93, 4.98],
  [20.63, 4.6],
  [27.87, 3.28],
  [32.5, 1.68],
  [38.35, 0.0],
];

export interface CatedralLayoutFrame {
  /** Midpoint of front facade edge in local/world XZ. */
  ox: number;
  oz: number;
  /** Unit axis along front facade (right -> left facing cathedral, ~+Z). */
  ux: number;
  uz: number;
  /** Unit outward normal (facing Carrera 50 / Parque Principal, ~+X). */
  wx: number;
  wz: number;
  /** Half-width of front facade (m, ~11.21 m). */
  halfW: number;
  /** Depth along -w (m, ~55.87 m). */
  depth: number;
  /** Atrium terrace floor Y (raised above joined sidewalk by CATEDRAL_ATRIUM_RISE_M). */
  floorY: number;
  /** Joined sidewalk promenade surface Y directly in front of steps & ramp. */
  streetY: number;
  /** Deep buried skirt Y (always below lowest terrain corner). */
  buryY: number;
}

export function catedralUWToXZ(
  f: Pick<CatedralLayoutFrame, 'ox' | 'oz' | 'ux' | 'uz' | 'wx' | 'wz'>,
  u: number,
  w: number
): [number, number] {
  return [f.ox + f.ux * u + f.wx * w, f.oz + f.uz * u + f.wz * w];
}

export function sampleCaldasPromenadeOuterW(u: number): number {
  const prof = CALDAS_PROMENADE_PROFILE_UW;
  if (u <= prof[0][0]) return prof[0][1];
  const last = prof[prof.length - 1];
  if (u >= last[0]) return last[1];
  for (let i = 0; i < prof.length - 1; i++) {
    const a = prof[i];
    const b = prof[i + 1];
    if (u >= a[0] && u <= b[0]) {
      const t = (u - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * t;
    }
  }
  return 4.5;
}

/**
 * Returns the continuous CCW polygon joining the entire cathedral block front (`w = -0.35`)
 * directly into Carrera 50's brick sidewalk (no green grass gap, zero overlap into road asphalt).
 */
export function getCaldasCatedralPromenadePoly(
  f: Pick<CatedralLayoutFrame, 'ox' | 'oz' | 'ux' | 'uz' | 'wx' | 'wz'>
): Array<[number, number]> {
  const poly: Array<[number, number]> = [];
  const prof = CALDAS_PROMENADE_PROFILE_UW;
  // Back edge tucked slightly beneath building facades so zero hairline cracks open.
  for (let i = 0; i < prof.length; i++) {
    poly.push(catedralUWToXZ(f, prof[i][0], -0.35));
  }
  // Outer edge meeting Carrera 50 sidewalk deck seamlessly along its real curve.
  for (let i = prof.length - 1; i >= 0; i--) {
    poly.push(catedralUWToXZ(f, prof[i][0], prof[i][1]));
  }
  return poly;
}

/**
 * Derives the cathedral's `(ox, oz, ux, uz, wx, wz, halfW, depth)` axes directly from
 * a list of `[x, z]` polygon vertices. Shared between Caldas clásico and Aburrá streaming.
 */
export function resolveCatedralAxesFromPts(pts: ReadonlyArray<readonly [number, number]>): {
  ox: number;
  oz: number;
  ux: number;
  uz: number;
  wx: number;
  wz: number;
  halfW: number;
  depth: number;
} {
  const n = pts.length;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += pts[i][0];
    cz += pts[i][1];
  }
  cx /= Math.max(1, n);
  cz /= Math.max(1, n);

  // Pick the short easternmost edge (facing +X toward Carrera 50 / Parque Principal).
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const p = pts[(i + 1) % n];
    const mx = (a[0] + p[0]) * 0.5;
    const edgeLen = Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (edgeLen < 12 || edgeLen > 34) continue;
    if (mx > bestScore) {
      bestScore = mx;
      bestIdx = i;
    }
  }
  const pa = pts[bestIdx];
  const pb = pts[(bestIdx + 1) % n];
  const ox = (pa[0] + pb[0]) * 0.5;
  const oz = (pa[1] + pb[1]) * 0.5;
  const fLen = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
  let ux = (pb[0] - pa[0]) / fLen;
  let uz = (pb[1] - pa[1]) / fLen;
  // Outward normal w pointing away from centroid (toward Carrera 50, ~+X).
  let wx = uz;
  let wz = -ux;
  if (wx * (ox - cx) + wz * (oz - cz) < 0) {
    wx = -wx;
    wz = -wz;
  }
  // Enforce u pointing RIGHT -> LEFT when looking WEST into the facade (~+Z direction).
  if (uz < 0) {
    ux = -ux;
    uz = -uz;
  }

  let minW = 0;
  for (let i = 0; i < n; i++) {
    const wProj = (pts[i][0] - ox) * wx + (pts[i][1] - oz) * wz;
    if (wProj < minW) minW = wProj;
  }
  const depth = Math.max(48, Math.min(60, -minW));
  const halfW = fLen * 0.5;

  return { ox, oz, ux, uz, wx, wz, halfW, depth };
}

/**
 * Exact walkable surface Y for the cathedral's raised atrium terrace, 6 broad front steps,
 * sloped right-side balustrade ramp, and joined cobblestone promenade apron.
 * Returns `null` when `(x, z)` lies outside the cathedral block.
 */
export function sampleCatedralWalkableSurfaceY(
  f: CatedralLayoutFrame,
  x: number,
  z: number,
  isCaldasPromenade = true
): number | null {
  const dx = x - f.ox;
  const dz = z - f.oz;
  const u = dx * f.ux + dz * f.uz;
  if (u < CATEDRAL_BLOCK_U_MIN - 0.5 || u > CATEDRAL_BLOCK_U_MAX + 0.5) return null;
  const w = dx * f.wx + dz * f.wz;
  if (w < -0.35 || w > 5.4) return null;

  const hw = f.halfW;

  // 1) Raised stone atrium terrace directly in front of all 3 cathedral portals.
  if (u >= -hw - 0.15 && u <= hw + 0.15 && w >= -0.25 && w <= CATEDRAL_ATRIUM_W1) {
    return f.floorY;
  }

  // 2) Right-side 6 steps descending from the atrium edge down to Mundo Oral's sidewalk.
  if (
    u >= CATEDRAL_SIDE_STEPS_U0 - 0.08 &&
    u < CATEDRAL_SIDE_STEPS_U1 &&
    w >= CATEDRAL_SIDE_STEPS_W0 &&
    w <= CATEDRAL_SIDE_STEPS_W1
  ) {
    const t = Math.max(0, Math.min(1, (u - CATEDRAL_SIDE_STEPS_U0) / (CATEDRAL_SIDE_STEPS_U1 - CATEDRAL_SIDE_STEPS_U0)));
    return f.streetY + (f.floorY - f.streetY) * t;
  }

  // 3) Long double-balustrade sloped ramp running in front of Mundo Oral..CrediÓpticas.
  if (u >= CATEDRAL_RAMP_U0 - 0.15 && u <= CATEDRAL_RAMP_U1 + 0.05 && w >= CATEDRAL_RAMP_W0 && w <= CATEDRAL_RAMP_W1 + 0.08) {
    const t = Math.max(0, Math.min(1, (u - CATEDRAL_RAMP_U0) / (CATEDRAL_RAMP_U1 - CATEDRAL_RAMP_U0)));
    return f.streetY + (f.floorY - f.streetY) * t;
  }

  // 4) Smooth walkable proxy across the 6 broad front steps descending from atrium to promenade.
  if (u >= CATEDRAL_STEPS_U0 && u <= hw + 0.15 && w > CATEDRAL_STEPS_W0 && w <= CATEDRAL_STEPS_W1 + 0.08) {
    const t = Math.max(0, Math.min(1, (w - CATEDRAL_STEPS_W0) / (CATEDRAL_STEPS_W1 - CATEDRAL_STEPS_W0)));
    return f.floorY + (f.streetY - f.floorY) * t;
  }

  // 5) Continuous joined sidewalk promenade bridging the buildings to Carrera 50's sidewalk.
  const promOuterW = isCaldasPromenade ? sampleCaldasPromenadeOuterW(u) : 4.65;
  if (u >= CATEDRAL_BLOCK_U_MIN && u <= CATEDRAL_BLOCK_U_MAX && w >= -0.35 && w <= promOuterW) {
    return f.streetY;
  }

  return null;
}

function makeUWBoxCollider(
  f: CatedralLayoutFrame,
  id: string,
  u0: number,
  u1: number,
  w0: number,
  w1: number,
  height: number
): StaticCollider {
  const p0 = catedralUWToXZ(f, u0, w0);
  const p1 = catedralUWToXZ(f, u1, w0);
  const p2 = catedralUWToXZ(f, u1, w1);
  const p3 = catedralUWToXZ(f, u0, w1);
  const pts: Array<[number, number]> = [p0, p1, p2, p3];
  const cx = (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25;
  const cz = (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25;
  let maxRSq = 0.25;
  for (let i = 0; i < 4; i++) {
    const dx = pts[i][0] - cx;
    const dz = pts[i][1] - cz;
    const rSq = dx * dx + dz * dz;
    if (rSq > maxRSq) maxRSq = rSq;
  }
  return {
    kind: 'poly',
    id,
    x: cx,
    z: cz,
    radius: Math.sqrt(maxRSq) + 0.35,
    pts,
    height,
  };
}

/**
 * Generates exact static collision hulls matching the remodeled cathedral surroundings:
 * - Empty-lot colonial Centro Comercial Caldas building (`u in [-26.53, -14.02]`, `w in [-25.6, 0.0]`)
 * - Front balustrade railing wall of the right-side sloped ramp (forces entry via ramp foot or stairs)
 * - Atrium right-end retaining wall edge & stone seating blocks
 */
export function buildCatedralExtraColliders(
  f: CatedralLayoutFrame,
  idPrefix: string
): StaticCollider[] {
  const colliders: StaticCollider[] = [
    // Empty-lot white colonial Centro Comercial Caldas / Crediópticas building
    makeUWBoxCollider(
      f,
      `${idPrefix}-catedral-cc-caldas`,
      CATEDRAL_CC_U0,
      CATEDRAL_CC_U1,
      CATEDRAL_CC_W0,
      CATEDRAL_CC_W1,
      8.0
    ),
    // Ramp front (street-side) balustrade retaining wall
    makeUWBoxCollider(
      f,
      `${idPrefix}-catedral-ramp-rail`,
      CATEDRAL_RAMP_U0 - 0.22,
      CATEDRAL_RAMP_U1 + 0.10,
      CATEDRAL_RAMP_W1 - 0.18,
      CATEDRAL_RAMP_W1 + 0.18,
      CATEDRAL_ATRIUM_RISE_M + CATEDRAL_RAMP_RAIL_H + 0.2
    ),
    // Ramp rear (storefront-side) balustrade railing wall (keeps entry at ramp foot or top corner)
    makeUWBoxCollider(
      f,
      `${idPrefix}-catedral-ramp-rear-rail`,
      CATEDRAL_RAMP_U0 + 0.25,
      CATEDRAL_RAMP_U1 - 0.10,
      CATEDRAL_RAMP_W0 - 0.15,
      CATEDRAL_RAMP_W0 + 0.15,
      CATEDRAL_ATRIUM_RISE_M + CATEDRAL_RAMP_RAIL_H + 0.2
    ),
    // Low stone seating blocks on the top atrium edge
    ...CATEDRAL_BENCH_U_CENTERS.map((bu, idx) =>
      makeUWBoxCollider(
        f,
        `${idPrefix}-catedral-bench-${idx}`,
        bu - CATEDRAL_BENCH_HALF_U,
        bu + CATEDRAL_BENCH_HALF_U,
        CATEDRAL_BENCH_W0,
        CATEDRAL_BENCH_W1,
        0.55
      )
    ),
  ];
  return colliders;
}
