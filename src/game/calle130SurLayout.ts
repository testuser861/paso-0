/**
 * Shared exact coordinates & dimensions for the pedestrianized Calle 130 Sur corridor
 * between Carrera 50 and Carrera 51 (Parque Principal de Caldas, tile 9_63).
 *
 * Pure math module (no Three.js imports) so full-width cobble sidewalk geometry
 * and footpath clipping share one exact local frame.
 */
export const CALLE_130_SUR_ANCHOR_OSM_ID = 1305912746;
export const CALLE_130_SUR_PEDESTRIAN_OSM_ID = 406656787;

/** Offset from SE corner of anchor `1305912746` east to SE corner of `1305912747` (m). */
export const CALLE_130_SUR_EAST_OFFSET_M = 24.33;

/** Full building-to-building pedestrian corridor bounds in local `(u, w)` coordinates (m). */
export const CALLE_130_SUR_U_MIN = -1.65; // west edge of Carrera 50 sidewalk curb (clear of asphalt)
export const CALLE_130_SUR_U_MAX = 78.55; // east edge of Carrera 51 sidewalk curb (clear of asphalt)
export const CALLE_130_SUR_W_MIN = -0.45; // tucked under north facades (w = 0)
export const CALLE_130_SUR_W_MAX = 8.65; // tucked under south facades (w = 7.38..8.50)

export interface Calle130SurAxes {
  /** Origin at SE corner of `1305912747` (Helados & Frutas corner, Carrera 50 × Calle 130 Sur). */
  ox: number;
  oz: number;
  /** Unit axis pointing west along Calle 130 Sur north frontage (toward Carrera 51). */
  ux: number;
  uz: number;
  /** Unit outward normal pointing south across the pedestrian corridor toward opposite buildings. */
  wx: number;
  wz: number;
}

/**
 * Derives the exact local coordinate frame `(ox, oz, ux, uz, wx, wz)` from the polygon vertices
 * of anchor building `1305912746` (`[x, z]` in tile-local or world coordinates).
 */
export function resolveCalle130SurAxesFromPts(
  pts: ReadonlyArray<readonly [number, number]>
): Calle130SurAxes {
  const n = pts.length;
  let bestIdx = 0;
  let bestZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (edgeLen < 8 || edgeLen > 16) continue;
    const mz = (a[1] + b[1]) * 0.5;
    if (mz > bestZ) {
      bestZ = mz;
      bestIdx = i;
    }
  }
  const pa = pts[bestIdx];
  const pb = pts[(bestIdx + 1) % n];
  const east = pa[0] >= pb[0] ? pa : pb;
  const west = pa[0] >= pb[0] ? pb : pa;
  const edgeLen = Math.hypot(west[0] - east[0], west[1] - east[1]) || 1;
  const ux = (west[0] - east[0]) / edgeLen;
  const uz = (west[1] - east[1]) / edgeLen;

  let wx = -uz;
  let wz = ux;
  if (wz < 0) {
    wx = -wx;
    wz = -wz;
  }

  return {
    ox: east[0] - ux * CALLE_130_SUR_EAST_OFFSET_M,
    oz: east[1] - uz * CALLE_130_SUR_EAST_OFFSET_M,
    ux,
    uz,
    wx,
    wz,
  };
}

/**
 * Returns true if a Calle 130 Sur footpath midpoint (in tile-local XZ of tile `9_63`) lies
 * within the pedestrianized building-to-building cobble corridor between Cra. 50 and Cra. 51.
 */
export function isInsideCalle130SurPedestrianBlock(localX: number, localZ: number): boolean {
  return localX >= 25.0 && localX <= 112.0 && localZ >= 156.5 && localZ <= 170.0;
}
