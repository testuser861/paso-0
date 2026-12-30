import type { StaticCollider } from './types';

/**
 * Shared layout constants & pure-math helpers for Parque Principal de Caldas
 * (Parque Santander, plaza OSM `406657857`, central gazebo anchor OSM `1305538499`, tile `9_63`).
 *
 * Local frame centered on the octagonal central gazebo (`ox = 154.65, oz = 113.40`):
 *   +u -> East (toward Carrera 49 / Alcaldía)
 *   -u -> West (toward Carrera 50 / Catedral Las Mercedes)
 *   +w -> South (toward Calle 130 Sur)
 *   -w -> North (toward Calle 129 Sur)
 */
export const PARQUE_PRINCIPAL_ANCHOR_OSM_ID = 1305538499;
export const PARQUE_PRINCIPAL_PLAZA_OSM_ID = 406657857;

export interface ParkPointUW {
  u: number;
  w: number;
}

export interface ParkTreeSpec extends ParkPointUW {
  scale: number;
  isPalm: boolean;
  rotY: number;
  colorIdx: number;
}

/** Two iconic octagonal dark-green-roofed coffee/tinto kiosks along the west side (Cra. 50). */
export const PARQUE_SIDE_KIOSKS: ReadonlyArray<{ id: string; u: number; w: number; radius: number }> = [
  { id: 'sw', u: -19.2, w: 12.2, radius: 1.75 },
  { id: 'nw', u: -19.2, w: -11.2, radius: 1.75 },
];

/** Two bronze bust monuments on stone pedestals (SE & NE corners from Street View photos 3 & 4). */
export const PARQUE_MONUMENTS: ReadonlyArray<{
  id: string;
  u: number;
  w: number;
  radius: number;
  height: number;
  style: 'shield_plinth' | 'tiered_octagonal';
}> = [
  { id: 'se', u: 19.6, w: 17.8, radius: 1.15, height: 3.35, style: 'shield_plinth' },
  { id: 'ne', u: 19.6, w: -18.2, radius: 1.55, height: 3.15, style: 'tiered_octagonal' },
];

/**
 * Curated lush shade trees & royal palms planted inside the raised planter beds and tree rings,
 * keeping all 4 axial walkways straight to the central gazebo wide open and unobstructed.
 */
export const PARQUE_PRINCIPAL_TREES: ReadonlyArray<ParkTreeSpec> = [
  // NW Quadrant (Cra. 50 / Cll. 129 Sur)
  { u: -12.5, w: -14.0, scale: 1.32, isPalm: false, rotY: 0.4, colorIdx: 0 },
  { u: -16.8, w: -19.2, scale: 1.18, isPalm: true, rotY: 1.1, colorIdx: 2 },
  { u: -8.2, w: -20.5, scale: 1.24, isPalm: false, rotY: 2.3, colorIdx: 1 },
  { u: -22.0, w: -6.2, scale: 1.08, isPalm: false, rotY: 0.9, colorIdx: 3 },

  // NE Quadrant (Cra. 49 / Cll. 129 Sur)
  { u: 11.8, w: -14.5, scale: 1.36, isPalm: false, rotY: 1.7, colorIdx: 0 },
  { u: 15.8, w: -20.2, scale: 1.26, isPalm: true, rotY: 2.9, colorIdx: 1 },
  { u: 7.4, w: -19.8, scale: 1.12, isPalm: true, rotY: 0.2, colorIdx: 2 },
  { u: 20.5, w: -9.5, scale: 1.20, isPalm: false, rotY: 3.6, colorIdx: 4 },

  // SW Quadrant (Cra. 50 / Cll. 130 Sur)
  { u: -12.2, w: 12.8, scale: 1.38, isPalm: false, rotY: 0.8, colorIdx: 1 },
  { u: -15.5, w: 19.6, scale: 1.22, isPalm: true, rotY: 2.1, colorIdx: 0 },
  { u: -7.8, w: 19.2, scale: 1.15, isPalm: false, rotY: 4.1, colorIdx: 3 },
  { u: -22.4, w: 5.8, scale: 1.12, isPalm: false, rotY: 1.4, colorIdx: 2 },

  // SE Quadrant (Cra. 49 / Cll. 130 Sur)
  { u: 11.6, w: 12.4, scale: 1.34, isPalm: false, rotY: 2.7, colorIdx: 0 },
  { u: 15.4, w: 19.5, scale: 1.28, isPalm: true, rotY: 0.6, colorIdx: 1 },
  { u: 7.4, w: 19.4, scale: 1.14, isPalm: false, rotY: 3.2, colorIdx: 4 },
  { u: 20.2, w: 9.2, scale: 1.16, isPalm: false, rotY: 4.8, colorIdx: 2 },

  // Four signature tall trees/palms flanking the diagonal corners of the central gazebo garden ring
  { u: -7.6, w: -7.8, scale: 1.28, isPalm: true, rotY: 1.5, colorIdx: 0 },
  { u: 7.8, w: -7.6, scale: 1.30, isPalm: false, rotY: 2.8, colorIdx: 1 },
  { u: -7.8, w: 7.4, scale: 1.26, isPalm: false, rotY: 0.3, colorIdx: 3 },
  { u: 7.6, w: 7.6, scale: 1.25, isPalm: true, rotY: 3.9, colorIdx: 2 },
];

/** Derives the center point `(cx, cz)` of gazebo anchor `1305538499` from its polygon vertices. */
export function resolveParquePrincipalCenterFromPts(
  pts: ReadonlyArray<readonly [number, number]>
): { cx: number; cz: number } {
  if (pts.length === 0) return { cx: 154.65, cz: 113.4 };
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    sx += pts[i][0];
    sz += pts[i][1];
  }
  return { cx: sx / pts.length, cz: sz / pts.length };
}

/**
 * Generates lightweight static circular colliders for the two west octagonal coffee kiosks
 * and the two corner bronze monuments (the central gazebo already has its building collider).
 */
export function buildParquePrincipalExtraColliders(
  centerX: number,
  centerZ: number,
  idPrefix: string
): StaticCollider[] {
  const out: StaticCollider[] = [];
  for (const k of PARQUE_SIDE_KIOSKS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-kiosk-${k.id}`,
      x: centerX + k.u,
      z: centerZ + k.w,
      radius: k.radius + 0.08,
      height: 3.4,
    });
  }
  for (const m of PARQUE_MONUMENTS) {
    out.push({
      kind: 'circle',
      id: `${idPrefix}-parque-monument-${m.id}`,
      x: centerX + m.u,
      z: centerZ + m.w,
      radius: m.radius,
      height: m.height,
    });
  }
  return out;
}
