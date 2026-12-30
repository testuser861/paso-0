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
  speciesId?: string;
  /** Optional vertical seating offset in meters above local ground (defaults to 0.36 for raised planters). */
  yOffset?: number;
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
 * Curated cast-iron lantern posts (`faroles`) lining the gazebo ring and all 4 axial walkways
 * of Parque Principal de Caldas, injected as real functional `ornamental` streetlamps.
 */
export const PARQUE_PRINCIPAL_LAMPS: ReadonlyArray<ParkPointUW> = [
  // Inner gazebo ring diagonals
  { u: -6.2, w: -10.2 },
  { u: 6.2, w: -10.2 },
  { u: -6.2, w: 10.2 },
  { u: 6.2, w: 10.2 },
  // East/West inner walkway flanks
  { u: -11.2, w: -4.6 },
  { u: 11.2, w: -4.6 },
  { u: -11.2, w: 4.6 },
  { u: 11.2, w: 4.6 },
  // Outer cardinal walkway entrances
  { u: -20.8, w: 0.0 },
  { u: 20.8, w: 0.0 },
  { u: 0.0, w: -21.2 },
  { u: 0.0, w: 21.0 },
];

/**
 * Curated lush shade trees, araucarias, bearded Washingtonia fan palms, royal palms & shrubs
 * planted inside the raised planter beds and tree rings (matching the 3 real photos of Parque
 * Principal de Caldas), keeping all 4 axial walkways straight to the central gazebo unobstructed.
 */
export const PARQUE_PRINCIPAL_TREES: ReadonlyArray<ParkTreeSpec> = [
  // NW Quadrant (Cra. 50 / Cll. 129 Sur) — signature Araucaria left of kiosk (Photo 1)
  { u: -12.6, w: -13.6, scale: 1.24, isPalm: false, rotY: 0.4, colorIdx: 0, speciesId: 'araucaria' },
  { u: -16.8, w: -19.2, scale: 1.16, isPalm: false, rotY: 1.1, colorIdx: 2, speciesId: 'guayacan_amarillo' },
  { u: -8.2, w: -20.5, scale: 1.25, isPalm: false, rotY: 2.3, colorIdx: 1, speciesId: 'saman' },
  { u: -15.4, w: -11.0, scale: 1.14, isPalm: false, rotY: 1.2, colorIdx: 2, speciesId: 'mango' },
  { u: -11.4, w: -19.0, scale: 1.05, isPalm: false, rotY: 3.1, colorIdx: 0, speciesId: 'urapan' },
  { u: -22.0, w: -6.2, scale: 1.10, isPalm: false, rotY: 0.9, colorIdx: 3, speciesId: 'mango' },
  { u: -6.4, w: -17.6, scale: 0.94, isPalm: false, rotY: 4.0, colorIdx: 1, speciesId: 'arbusto' },

  // NE Quadrant (Cra. 49 / Cll. 129 Sur) — tall bearded Washingtonia fan palms behind kiosk (Photos 2 & 3)
  { u: 11.8, w: -14.2, scale: 1.22, isPalm: false, rotY: 1.7, colorIdx: 0, speciesId: 'saman' },
  { u: 15.8, w: -20.2, scale: 1.22, isPalm: true, rotY: 2.9, colorIdx: 1, speciesId: 'palma_abanico' },
  { u: 7.4, w: -19.8, scale: 1.18, isPalm: true, rotY: 0.2, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: 14.8, w: -10.8, scale: 1.18, isPalm: false, rotY: 0.5, colorIdx: 3, speciesId: 'araucaria' },
  { u: 10.6, w: -18.2, scale: 1.20, isPalm: false, rotY: 2.1, colorIdx: 0, speciesId: 'mango' },
  { u: 20.5, w: -9.5, scale: 1.20, isPalm: false, rotY: 3.6, colorIdx: 4, speciesId: 'urapan' },
  { u: 6.2, w: -17.4, scale: 0.96, isPalm: false, rotY: 1.9, colorIdx: 2, speciesId: 'arbusto' },

  // SW Quadrant (Cra. 50 / Cll. 130 Sur)
  { u: -12.4, w: 12.8, scale: 1.24, isPalm: false, rotY: 0.8, colorIdx: 1, speciesId: 'saman' },
  { u: -15.6, w: 19.6, scale: 1.20, isPalm: true, rotY: 2.1, colorIdx: 0, speciesId: 'palma' },
  { u: -7.8, w: 19.2, scale: 1.18, isPalm: false, rotY: 4.1, colorIdx: 3, speciesId: 'mango' },
  { u: -14.8, w: 10.8, scale: 1.08, isPalm: false, rotY: 2.6, colorIdx: 1, speciesId: 'guadua' },
  { u: -11.4, w: 18.8, scale: 1.12, isPalm: true, rotY: 0.4, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: -22.4, w: 5.8, scale: 1.14, isPalm: false, rotY: 1.4, colorIdx: 2, speciesId: 'mango' },
  { u: -6.4, w: 17.6, scale: 0.95, isPalm: false, rotY: 3.4, colorIdx: 0, speciesId: 'arbusto' },

  // SE Quadrant (Cra. 49 / Cll. 130 Sur)
  { u: 11.8, w: 12.4, scale: 1.25, isPalm: false, rotY: 2.7, colorIdx: 0, speciesId: 'saman' },
  { u: 15.4, w: 19.5, scale: 1.24, isPalm: true, rotY: 0.6, colorIdx: 1, speciesId: 'palma' },
  { u: 7.4, w: 19.4, scale: 1.18, isPalm: false, rotY: 3.2, colorIdx: 4, speciesId: 'mango' },
  { u: 15.2, w: 10.6, scale: 1.16, isPalm: false, rotY: 1.3, colorIdx: 0, speciesId: 'urapan' },
  { u: 11.2, w: 18.4, scale: 1.16, isPalm: true, rotY: 4.5, colorIdx: 2, speciesId: 'palma_abanico' },
  { u: 20.2, w: 9.2, scale: 1.18, isPalm: false, rotY: 4.8, colorIdx: 2, speciesId: 'mango' },
  { u: 6.4, w: 17.4, scale: 0.95, isPalm: false, rotY: 0.7, colorIdx: 3, speciesId: 'arbusto' },

  // Four inner planter beds framing the kiosk diagonally with lush height variety
  { u: -9.8, w: -10.8, scale: 1.14, isPalm: false, rotY: 1.5, colorIdx: 0, speciesId: 'mango' },
  { u: 9.8, w: -10.8, scale: 1.18, isPalm: true, rotY: 2.8, colorIdx: 1, speciesId: 'palma_abanico' },
  { u: -9.8, w: 10.8, scale: 1.14, isPalm: false, rotY: 0.3, colorIdx: 3, speciesId: 'mango' },
  { u: 9.8, w: 10.8, scale: 1.16, isPalm: false, rotY: 3.9, colorIdx: 2, speciesId: 'araucaria' },

  // Four outer lush border accents along E/W/N/S edges
  { u: -19.6, w: -20.0, scale: 1.12, isPalm: false, rotY: 2.2, colorIdx: 1, speciesId: 'guadua' },
  { u: 19.8, w: -13.2, scale: 1.14, isPalm: false, rotY: 0.9, colorIdx: 0, speciesId: 'mango' },
  { u: -19.8, w: 20.2, scale: 1.15, isPalm: false, rotY: 3.7, colorIdx: 2, speciesId: 'urapan' },
  { u: 19.8, w: 13.0, scale: 1.08, isPalm: false, rotY: 1.1, colorIdx: 4, speciesId: 'guayacan_rosado' },

  // Signature pool-ring palms seated inside the 4 concrete alcorques (replaces static masonry palm drums)
  { u: -8.1, w: -7.8, scale: 0.94, isPalm: true, rotY: 0.3, colorIdx: 0, speciesId: 'palma', yOffset: 0.40 },
  { u: 8.1, w: -7.8, scale: 0.98, isPalm: true, rotY: 1.4, colorIdx: 1, speciesId: 'palma', yOffset: 0.40 },
  { u: -8.1, w: 7.8, scale: 0.92, isPalm: true, rotY: 2.1, colorIdx: 2, speciesId: 'palma', yOffset: 0.40 },
  { u: 8.1, w: 7.8, scale: 0.90, isPalm: true, rotY: 0.8, colorIdx: 3, speciesId: 'palma', yOffset: 0.40 },

  // Compact real foliage accents beside the lanterns (replaces static bare dracaena sticks)
  { u: -9.4, w: -5.8, scale: 0.96, isPalm: false, rotY: 0.5, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.0 },
  { u: 9.4, w: -5.8, scale: 0.92, isPalm: false, rotY: 2.2, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.0 },
  { u: 9.6, w: 5.6, scale: 0.90, isPalm: false, rotY: 1.1, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.0 },
  { u: -9.6, w: 5.6, scale: 0.94, isPalm: false, rotY: 3.0, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.0 },

  // Pool-perimeter real shrubs (replaces static flat-shaded octagonal domes)
  { u: 5.8, w: -8.2, scale: 0.92, isPalm: false, rotY: 0.7, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.0 },
  { u: -5.8, w: -8.2, scale: 0.88, isPalm: false, rotY: 2.4, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.0 },
  { u: 5.8, w: 8.2, scale: 0.90, isPalm: false, rotY: 1.6, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.0 },
  { u: -5.8, w: 8.2, scale: 0.88, isPalm: false, rotY: 3.5, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.0 },
  { u: -8.9, w: -2.8, scale: 0.86, isPalm: false, rotY: 4.1, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.0 },
  { u: 8.9, w: 2.8, scale: 0.88, isPalm: false, rotY: 0.9, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.0 },

  // Cobalt reflecting-pool island shrubs
  { u: -4.15, w: 3.95, scale: 0.82, isPalm: false, rotY: 1.2, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.56 },
  { u: 4.35, w: 3.65, scale: 0.80, isPalm: false, rotY: 2.9, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.56 },
  { u: -4.05, w: -3.95, scale: 0.82, isPalm: false, rotY: 0.4, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.56 },

  // Understory real shrubs inside the 8 raised planter beds (`materas`)
  { u: -14.8, w: -19.5, scale: 0.90, isPalm: false, rotY: 0.6, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -7.8, w: -19.0, scale: 0.86, isPalm: false, rotY: 2.1, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.4, w: -12.6, scale: 0.88, isPalm: false, rotY: 3.8, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -10.8, w: -13.4, scale: 0.84, isPalm: false, rotY: 1.4, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 7.8, w: -19.0, scale: 0.86, isPalm: false, rotY: 4.5, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.4, w: -19.4, scale: 0.92, isPalm: false, rotY: 0.2, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 11.2, w: -12.6, scale: 0.86, isPalm: false, rotY: 2.7, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.8, w: -13.2, scale: 0.88, isPalm: false, rotY: 1.0, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.6, w: 19.2, scale: 0.90, isPalm: false, rotY: 3.1, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -8.0, w: 18.8, scale: 0.86, isPalm: false, rotY: 5.0, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -14.2, w: 12.2, scale: 0.88, isPalm: false, rotY: 1.8, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
  { u: -10.8, w: 13.0, scale: 0.84, isPalm: false, rotY: 0.5, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 8.2, w: 19.0, scale: 0.88, isPalm: false, rotY: 2.5, colorIdx: 0, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.4, w: 19.2, scale: 0.90, isPalm: false, rotY: 4.2, colorIdx: 2, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 11.0, w: 12.6, scale: 0.86, isPalm: false, rotY: 1.3, colorIdx: 1, speciesId: 'arbusto', yOffset: 0.48 },
  { u: 14.6, w: 12.8, scale: 0.86, isPalm: false, rotY: 3.4, colorIdx: 3, speciesId: 'arbusto', yOffset: 0.48 },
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
