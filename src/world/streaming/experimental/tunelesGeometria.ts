import type { RawNonIndexedGeometryData } from '../aburraGeometry';
import type { SolvedTunnelProfile, TunnelPortal } from './tuneles';

export const DEFAULT_TUNNEL_INTERIOR_HEIGHT_M = 5.5;
export const DEFAULT_TUNNEL_WIDTH_M = 7.5;
const MIN_TRI_DOUBLE_AREA = 2e-6; // area > 1e-6

export interface BuildTunnelGeometryInput {
  portals: ReadonlyArray<TunnelPortal>;
  profiles: ReadonlyArray<SolvedTunnelProfile>;
  tileCenterX: number;
  tileCenterZ: number;
  tileSizeM: number;
  /** Interior clear height above road floor (m). Clamped >= 5.0 m. */
  interiorHeightM?: number;
  /** Optional width overrides keyed by chainId. */
  chainWidthsM?: ReadonlyMap<string, number> | Record<string, number>;
  /**
   * Optional world-space terrain height sampler. When provided, shallow/cut-and-cover
   * tunnel segments where terrain lies below the vault roof emit an outward concrete shell
   * and portal headwalls rise cleanly to cover the terrain cut edge.
   */
  sampleTerrainY?: (wx: number, wz: number) => number;
}

export interface BuildTunnelGeometryResult {
  portalAndShellGeometry: RawNonIndexedGeometryData | null;
  floorGeometry: RawNonIndexedGeometryData | null;
  /** 12 floats per quad: l0x,l0y,l0z,r0x,r0y,r0z,l1x,l1y,l1z,r1x,r1y,r1z (local tile coords). */
  floorQuads: Float32Array;
}

class NonIndexedMeshBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];

  addTri(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
    r: number,
    g: number,
    b: number,
    desiredNx?: number,
    desiredNy?: number,
    desiredNz?: number
  ): void {
    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(az) ||
      !Number.isFinite(bx) ||
      !Number.isFinite(by) ||
      !Number.isFinite(bz) ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(cz)
    ) {
      return;
    }

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len <= MIN_TRI_DOUBLE_AREA) return;

    nx /= len;
    ny /= len;
    nz /= len;

    let pbx = bx;
    let pby = by;
    let pbz = bz;
    let pcx = cx;
    let pcy = cy;
    let pcz = cz;
    let tu1 = u1;
    let tv1 = v1;
    let tu2 = u2;
    let tv2 = v2;

    if (desiredNx !== undefined && desiredNy !== undefined && desiredNz !== undefined) {
      const dot = nx * desiredNx + ny * desiredNy + nz * desiredNz;
      if (dot < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
        pbx = cx;
        pby = cy;
        pbz = cz;
        pcx = bx;
        pcy = by;
        pcz = bz;
        tu1 = u2;
        tv1 = v2;
        tu2 = u1;
        tv2 = v1;
      }
    }

    this.pos.push(ax, ay, az, pbx, pby, pbz, pcx, pcy, pcz);
    this.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.uv.push(u0, v0, tu1, tv1, tu2, tv2);
    this.col.push(r, g, b, r, g, b, r, g, b);
  }

  addQuad(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    r: number,
    g: number,
    b: number,
    desiredNx?: number,
    desiredNy?: number,
    desiredNz?: number
  ): void {
    this.addTri(
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,
      u0, v0, u1, v0, u1, v1,
      r, g, b,
      desiredNx, desiredNy, desiredNz
    );
    this.addTri(
      ax, ay, az,
      cx, cy, cz,
      dx, dy, dz,
      u0, v0, u1, v1, u0, v1,
      r, g, b,
      desiredNx, desiredNy, desiredNz
    );
  }

  /**
   * Emits a 6-sided box oriented strictly along the horizontal orthonormal frame `(fx, fz)` (forward)
   * and `(rx, rz)` (right), with Y up. Never falls back to fixed X/Z axes.
   */
  addOrientedBox(
    cx: number,
    cy: number,
    cz: number,
    fx: number,
    fz: number,
    rx: number,
    rz: number,
    halfF: number,
    halfY: number,
    halfR: number,
    r: number,
    g: number,
    b: number
  ): void {
    const corner = (sf: number, sy: number, sr: number): [number, number, number] => [
      cx + fx * (sf * halfF) + rx * (sr * halfR),
      cy + sy * halfY,
      cz + fz * (sf * halfF) + rz * (sr * halfR),
    ];

    const c000 = corner(-1, -1, -1);
    const c001 = corner(-1, -1, 1);
    const c010 = corner(-1, 1, -1);
    const c011 = corner(-1, 1, 1);
    const c100 = corner(1, -1, -1);
    const c101 = corner(1, -1, 1);
    const c110 = corner(1, 1, -1);
    const c111 = corner(1, 1, 1);

    // Front (-F, facing exterior)
    this.addQuad(...c000, ...c001, ...c011, ...c010, 0, 0, 1, 1, r, g, b, -fx, 0, -fz);
    // Back (+F, facing interior)
    this.addQuad(...c101, ...c100, ...c110, ...c111, 0, 0, 1, 1, r, g, b, fx, 0, fz);
    // Left (-R)
    this.addQuad(...c100, ...c000, ...c010, ...c110, 0, 0, 1, 1, r, g, b, -rx, 0, -rz);
    // Right (+R)
    this.addQuad(...c001, ...c101, ...c111, ...c011, 0, 0, 1, 1, r, g, b, rx, 0, rz);
    // Top (+Y)
    this.addQuad(...c010, ...c011, ...c111, ...c110, 0, 0, 1, 1, r * 1.06, g * 1.06, b * 1.06, 0, 1, 0);
    // Bottom (-Y)
    this.addQuad(...c100, ...c101, ...c001, ...c000, 0, 0, 1, 1, r * 0.72, g * 0.72, b * 0.72, 0, -1, 0);
  }

  build(): RawNonIndexedGeometryData | null {
    if (this.pos.length === 0) return null;
    return {
      positions: Float32Array.from(this.pos),
      normals: Float32Array.from(this.norm),
      uvs: Float32Array.from(this.uv),
      colors: Float32Array.from(this.col),
    };
  }
}

/**
 * Liang-Barsky clip of a 2D segment `(x0, z0) -> (x1, z1)` against `[-half, half] x [-half, half]`.
 * Returns parametric interval `[t0, t1]` or `null` when fully outside.
 */
function clipSegmentToTileRectXZ(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  half: number
): [number, number] | null {
  const dx = x1 - x0;
  const dz = z1 - z0;
  let t0 = 0;
  let t1 = 1;

  const clipTest = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (
    !clipTest(-dx, x0 + half) ||
    !clipTest(dx, half - x0) ||
    !clipTest(-dz, z0 + half) ||
    !clipTest(dz, half - z0)
  ) {
    return null;
  }
  if (t1 <= t0) return null;
  return [t0, t1];
}

function resolvePortalBasis(portal: TunnelPortal): { fx: number; fz: number; rx: number; rz: number } {
  const fl = Math.hypot(portal.dirX, portal.dirZ);
  const fx = fl > 1e-6 ? portal.dirX / fl : 1;
  const fz = fl > 1e-6 ? portal.dirZ / fl : 0;
  // Prefer explicit rightX/rightZ normalized if orthogonal-ish; else derive (-fz, fx)
  const rl = Math.hypot(portal.rightX, portal.rightZ);
  if (rl > 1e-6) {
    const rx = portal.rightX / rl;
    const rz = portal.rightZ / rl;
    if (Math.abs(fx * rx + fz * rz) < 0.05) {
      return { fx, fz, rx, rz };
    }
  }
  return { fx, fz, rx: -fz, rz: fx };
}

function resolvePortalElevation(
  portal: TunnelPortal,
  profilesById: ReadonlyMap<string, SolvedTunnelProfile>
): number | null {
  const prof = profilesById.get(portal.chainId);
  if (!prof) return null;
  const exact = prof.portalYs[portal.id];
  if (typeof exact === 'number' && Number.isFinite(exact)) return exact;

  // Fallback to closest portal-flagged point on profile
  let bestDist = Infinity;
  let bestY: number | null = null;
  for (let i = 0; i < prof.points.length; i++) {
    const pt = prof.points[i];
    const d = Math.hypot(pt.x - portal.x, pt.z - portal.z);
    if (d < bestDist && d <= 2.5) {
      bestDist = d;
      bestY = pt.y;
    }
  }
  return bestY;
}

function getChainWidth(
  chainId: string,
  chainWidthsM: BuildTunnelGeometryInput['chainWidthsM'],
  portalsByChain: ReadonlyMap<string, TunnelPortal[]>
): number {
  if (chainWidthsM) {
    if (chainWidthsM instanceof Map) {
      const w = chainWidthsM.get(chainId);
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) return Math.max(3.5, w);
    } else {
      const w = (chainWidthsM as Record<string, number>)[chainId];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) return Math.max(3.5, w);
    }
  }
  const ps = portalsByChain.get(chainId);
  if (ps && ps.length > 0) {
    let maxW = 0;
    for (let i = 0; i < ps.length; i++) {
      if (ps[i].widthM > maxW) maxW = ps[i].widthM;
    }
    if (maxW > 0) return Math.max(3.5, maxW);
  }
  return DEFAULT_TUNNEL_WIDTH_M;
}

function addRotatedPortal(
  builder: NonIndexedMeshBuilder,
  portal: TunnelPortal,
  px: number,
  py: number,
  pz: number,
  clearH: number,
  headwallTopY?: number
): void {
  const { fx, fz, rx, rz } = resolvePortalBasis(portal);
  const clearW = Math.max(3.5, portal.widthM);
  const halfW = clearW * 0.5;
  const curbW = 0.45;
  const innerHalfW = halfW + curbW;

  const pillarW = 1.1;
  const pillarD = 2.6;
  const pillarBaseY = py - 0.3;
  const lintelH = 1.15;
  const lintelTopY = py + clearH + lintelH;
  const pillarH = lintelTopY - pillarBaseY;
  const pillarMidY = pillarBaseY + pillarH * 0.5;
  const pillarCenterF = pillarD * 0.5;

  // Concrete colors (mildly bright exterior concrete for crisp silhouette reading)
  const concR = 0.56;
  const concG = 0.56;
  const concB = 0.54;
  const trimR = 0.68;
  const trimG = 0.66;
  const trimB = 0.60;

  // Left and right pillars rotated along (fx, fz)/(rx, rz)
  for (const side of [-1, 1] as const) {
    const offR = side * (innerHalfW + pillarW * 0.5);
    const cx = px + fx * pillarCenterF + rx * offR;
    const cz = pz + fz * pillarCenterF + rz * offR;
    builder.addOrientedBox(
      cx, pillarMidY, cz,
      fx, fz, rx, rz,
      pillarD * 0.5, pillarH * 0.5, pillarW * 0.5,
      concR, concG, concB
    );
  }

  // Top lintel + short exterior visera protruding 0.9 m outward (-F)
  const viseraOutM = 0.9;
  const lintelDepth = pillarD + viseraOutM;
  const lintelCenterF = pillarD * 0.5 - viseraOutM * 0.5;
  const lintelHalfR = innerHalfW + pillarW + 0.3;
  const lintelMidY = py + clearH + lintelH * 0.5;
  builder.addOrientedBox(
    px + fx * lintelCenterF,
    lintelMidY,
    pz + fz * lintelCenterF,
    fx, fz, rx, rz,
    lintelDepth * 0.5,
    lintelH * 0.5,
    lintelHalfR,
    concR, concG, concB
  );

  // Subtle lighter visera fascia band across front of lintel
  const fasciaF = -viseraOutM - 0.08;
  builder.addOrientedBox(
    px + fx * fasciaF,
    py + clearH + 0.25,
    pz + fz * fasciaF,
    fx, fz, rx, rz,
    0.08,
    0.22,
    lintelHalfR - 0.05,
    trimR, trimG, trimB
  );

  // Optional upper concrete headwall sealing any steep-hillside terrain cut edge above the lintel
  if (headwallTopY !== undefined && Number.isFinite(headwallTopY) && headwallTopY > lintelTopY + 0.05) {
    const hwTop = Math.min(headwallTopY + 0.8, lintelTopY + 12.0);
    const hwH = hwTop - lintelTopY;
    builder.addOrientedBox(
      px + fx * pillarCenterF,
      lintelTopY + hwH * 0.5,
      pz + fz * pillarCenterF,
      fx, fz, rx, rz,
      pillarD * 0.5,
      hwH * 0.5,
      lintelHalfR + 0.5,
      concR * 0.94, concG * 0.94, concB * 0.94
    );
  }

  // Flared wing walls (aletas) opening outward (-F) from both pillars
  const wingLen = 4.8;
  const wingFlare = 1.8;
  const wingThick = 0.55;
  const wingInnerH = clearH + 0.6;
  const wingOuterH = 1.1;

  for (const side of [-1, 1] as const) {
    const rIn = side * (innerHalfW + pillarW * 0.5);
    const rOut = side * (innerHalfW + pillarW * 0.5 + wingFlare);
    const ax = px + rx * rIn;
    const az = pz + rz * rIn;
    const bx = px - fx * wingLen + rx * rOut;
    const bz = pz - fz * wingLen + rz * rOut;

    const wdx = bx - ax;
    const wdz = bz - az;
    const wl = Math.hypot(wdx, wdz) || 1;
    const wfx = wdx / wl;
    const wfz = wdz / wl;
    // Outward normal facing away from roadway centerline
    let nInX = -wfz;
    let nInZ = wfx;
    if (nInX * (-side * rx) + nInZ * (-side * rz) < 0) {
      nInX = -nInX;
      nInZ = -nInZ;
    }
    const halfT = wingThick * 0.5;
    const ox = -nInX * halfT;
    const oz = -nInZ * halfT;

    const aBotY = pillarBaseY;
    const bBotY = pillarBaseY;
    const aTopY = py + wingInnerH;
    const bTopY = py + wingOuterH;

    // Inner face (facing approach roadway)
    builder.addQuad(
      ax + nInX * halfT, aBotY, az + nInZ * halfT,
      bx + nInX * halfT, bBotY, bz + nInZ * halfT,
      bx + nInX * halfT, bTopY, bz + nInZ * halfT,
      ax + nInX * halfT, aTopY, az + nInZ * halfT,
      0, 0, wl * 0.25, 1,
      concR, concG, concB,
      nInX, 0, nInZ
    );
    // Outer face (facing terrain)
    builder.addQuad(
      bx + ox, bBotY, bz + oz,
      ax + ox, aBotY, az + oz,
      ax + ox, aTopY, az + oz,
      bx + ox, bTopY, bz + oz,
      0, 0, wl * 0.25, 1,
      concR * 0.85, concG * 0.85, concB * 0.85,
      -nInX, 0, -nInZ
    );
    // Sloped top cap
    builder.addQuad(
      ax + nInX * halfT, aTopY, az + nInZ * halfT,
      bx + nInX * halfT, bTopY, bz + nInZ * halfT,
      bx + ox, bTopY, bz + oz,
      ax + ox, aTopY, az + oz,
      0, 0, wl * 0.25, 0.2,
      trimR, trimG, trimB,
      0, 1, 0
    );
    // Outer tip cap
    builder.addQuad(
      bx + nInX * halfT, bBotY, bz + nInZ * halfT,
      bx + ox, bBotY, bz + oz,
      bx + ox, bTopY, bz + oz,
      bx + nInX * halfT, bTopY, bz + nInZ * halfT,
      0, 0, 0.2, 0.5,
      concR * 0.9, concG * 0.9, concB * 0.9,
      wfx, 0, wfz
    );
  }
}

/**
 * Pure experimental geometry builder for closed tunnels (`tunnel: true`):
 *  - Rotated portals aligned to `(dirX, dirZ)` / `(rightX, rightZ)` with pillars, lintel + visera, and wing walls
 *  - Clipped interior floor (`floorGeometry` + `floorQuads` for `roadSurfaceIndex.ts`)
 *  - Inward-facing walls with low curbs, lighter visibility band, and 3-facet vaulted ceiling (`>= 5.0 m` clear height)
 */
export function buildTunnelGeometryExperimental(
  input: BuildTunnelGeometryInput
): BuildTunnelGeometryResult {
  const { portals, profiles, tileCenterX, tileCenterZ, tileSizeM, chainWidthsM } = input;
  const clearH = Math.max(5.0, input.interiorHeightM ?? DEFAULT_TUNNEL_INTERIOR_HEIGHT_M);
  const half = tileSizeM * 0.5;

  const shellBuilder = new NonIndexedMeshBuilder();
  const floorBuilder = new NonIndexedMeshBuilder();
  const floorQuadsArr: number[] = [];

  const profilesById = new Map<string, SolvedTunnelProfile>();
  for (let i = 0; i < profiles.length; i++) {
    profilesById.set(profiles[i].chainId, profiles[i]);
  }

  const portalsByChain = new Map<string, TunnelPortal[]>();
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    let list = portalsByChain.get(p.chainId);
    if (!list) {
      list = [];
      portalsByChain.set(p.chainId, list);
    }
    list.push(p);
  }

  // 1. Rotated portals inside tile bounds
  const portalPad = 0.5;
  const { sampleTerrainY } = input;
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    const px = p.x - tileCenterX;
    const pz = p.z - tileCenterZ;
    if (Math.abs(px) > half + portalPad || Math.abs(pz) > half + portalPad) continue;
    const py = resolvePortalElevation(p, profilesById);
    if (py === null || !Number.isFinite(py)) continue;
    let headwallTopY: number | undefined;
    if (sampleTerrainY) {
      const { fx, fz, rx, rz } = resolvePortalBasis(p);
      const lat = Math.max(3.5, p.widthM) * 0.5 + 1.5;
      let maxTer = -Infinity;
      for (const sIn of [0, 3, 6, 9]) {
        for (const sLat of [-lat, 0, lat]) {
          const ty = sampleTerrainY(p.x + fx * sIn + rx * sLat, p.z + fz * sIn + rz * sLat);
          if (Number.isFinite(ty) && ty > maxTer) maxTer = ty;
        }
      }
      if (Number.isFinite(maxTer) && maxTer > py + clearH + 1.15) {
        headwallTopY = maxTer;
      }
    }
    addRotatedPortal(shellBuilder, p, px, py, pz, clearH, headwallTopY);
  }

  // 2. Interior tube (floor + curb + walls + 3-facet vault) clipped cleanly to the tile rect
  const curbW = 0.45;
  const curbH = 0.28;
  const lightBandTopH = 1.85;
  const wallHaunchH = clearH - 0.9;

  for (let pi = 0; pi < profiles.length; pi++) {
    const prof = profiles[pi];
    const pts = prof.points;
    if (pts.length < 2) continue;

    const widthM = getChainWidth(prof.chainId, chainWidthsM, portalsByChain);
    const halfW = widthM * 0.5;
    const wallHalfW = halfW + curbW;
    const crownHalfW = wallHalfW * 0.48;

    // Precompute local coordinates and smooth right-normal frame per vertex
    const n = pts.length;
    const lxArr = new Float64Array(n);
    const lyArr = new Float64Array(n);
    const lzArr = new Float64Array(n);
    const rxArr = new Float64Array(n);
    const rzArr = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      lxArr[i] = pts[i].x - tileCenterX;
      lyArr[i] = pts[i].y;
      lzArr[i] = pts[i].z - tileCenterZ;
    }

    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      const dx = lxArr[i1] - lxArr[i0];
      const dz = lzArr[i1] - lzArr[i0];
      const l = Math.hypot(dx, dz) || 1;
      const fx = dx / l;
      const fz = dz / l;
      rxArr[i] = -fz;
      rzArr[i] = fx;
    }

    for (let i = 0; i < n - 1; i++) {
      const ax = lxArr[i];
      const ay = lyArr[i];
      const az = lzArr[i];
      const bx = lxArr[i + 1];
      const by = lyArr[i + 1];
      const bz = lzArr[i + 1];

      const clipped = clipSegmentToTileRectXZ(ax, az, bx, bz, half);
      if (!clipped) continue;

      const [t0, t1] = clipped;
      const x0 = ax + (bx - ax) * t0;
      const y0 = ay + (by - ay) * t0;
      const z0 = az + (bz - az) * t0;
      const x1 = ax + (bx - ax) * t1;
      const y1 = ay + (by - ay) * t1;
      const z1 = az + (bz - az) * t1;

      const segLen = Math.hypot(x1 - x0, z1 - z0);
      if (segLen < 0.05) continue;

      // Interpolate mitered horizontal normals at clipped endpoints and re-normalize
      const r0RawX = rxArr[i] * (1 - t0) + rxArr[i + 1] * t0;
      const r0RawZ = rzArr[i] * (1 - t0) + rzArr[i + 1] * t0;
      const r0Len = Math.hypot(r0RawX, r0RawZ) || 1;
      const r0x = r0RawX / r0Len;
      const r0z = r0RawZ / r0Len;

      const r1RawX = rxArr[i] * (1 - t1) + rxArr[i + 1] * t1;
      const r1RawZ = rzArr[i] * (1 - t1) + rzArr[i + 1] * t1;
      const r1Len = Math.hypot(r1RawX, r1RawZ) || 1;
      const r1x = r1RawX / r1Len;
      const r1z = r1RawZ / r1Len;

      const v0 = pts[i].s + (pts[i + 1].s - pts[i].s) * t0;
      const v1 = pts[i].s + (pts[i + 1].s - pts[i].s) * t1;

      // Floor quad (asphalt, normal +Y)
      const fl0x = x0 - r0x * halfW;
      const fl0z = z0 - r0z * halfW;
      const fr0x = x0 + r0x * halfW;
      const fr0z = z0 + r0z * halfW;
      const fl1x = x1 - r1x * halfW;
      const fl1z = z1 - r1z * halfW;
      const fr1x = x1 + r1x * halfW;
      const fr1z = z1 + r1z * halfW;

      floorBuilder.addQuad(
        fl0x, y0, fl0z,
        fr0x, y0, fr0z,
        fr1x, y1, fr1z,
        fl1x, y1, fl1z,
        0, v0 * 0.1, 1, v1 * 0.1,
        0.21, 0.22, 0.24,
        0, 1, 0
      );
      floorQuadsArr.push(
        fl0x, y0, fl0z,
        fr0x, y0, fr0z,
        fl1x, y1, fl1z,
        fr1x, y1, fr1z
      );

      // Left & Right curbs, lighter visibility wall band, upper wall, and 3-facet vaulted ceiling
      const avgRx = (r0x + r1x) * 0.5;
      const avgRz = (r0z + r1z) * 0.5;
      const avgRLen = Math.hypot(avgRx, avgRz) || 1;
      const inLeftX = avgRx / avgRLen;
      const inLeftZ = avgRz / avgRLen;

      for (const side of [-1, 1] as const) {
        const sInX = -side * inLeftX;
        const sInZ = -side * inLeftZ;

        const cIn0x = x0 + side * r0x * halfW;
        const cIn0z = z0 + side * r0z * halfW;
        const cIn1x = x1 + side * r1x * halfW;
        const cIn1z = z1 + side * r1z * halfW;

        const w0x = x0 + side * r0x * wallHalfW;
        const w0z = z0 + side * r0z * wallHalfW;
        const w1x = x1 + side * r1x * wallHalfW;
        const w1z = z1 + side * r1z * wallHalfW;

        // Curb vertical riser (inward normal)
        shellBuilder.addQuad(
          cIn0x, y0, cIn0z,
          cIn1x, y1, cIn1z,
          cIn1x, y1 + curbH, cIn1z,
          cIn0x, y0 + curbH, cIn0z,
          0, v0 * 0.2, 1, v1 * 0.2,
          0.52, 0.52, 0.49,
          sInX, 0, sInZ
        );
        // Curb top ledge (upward normal)
        shellBuilder.addQuad(
          cIn0x, y0 + curbH, cIn0z,
          w0x, y0 + curbH, w0z,
          w1x, y1 + curbH, w1z,
          cIn1x, y1 + curbH, cIn1z,
          0, v0 * 0.2, 0.2, v1 * 0.2,
          0.55, 0.54, 0.51,
          0, 1, 0
        );
        // Lighter lower wall band for legibility without dynamic lights
        shellBuilder.addQuad(
          w0x, y0 + curbH, w0z,
          w1x, y1 + curbH, w1z,
          w1x, y1 + lightBandTopH, w1z,
          w0x, y0 + lightBandTopH, w0z,
          0, v0 * 0.2, 1, v1 * 0.2,
          0.64, 0.63, 0.58,
          sInX, 0, sInZ
        );
        // Upper concrete wall
        shellBuilder.addQuad(
          w0x, y0 + lightBandTopH, w0z,
          w1x, y1 + lightBandTopH, w1z,
          w1x, y1 + wallHaunchH, w1z,
          w0x, y0 + wallHaunchH, w0z,
          0, v0 * 0.2, 1, v1 * 0.2,
          0.38, 0.39, 0.42,
          sInX, 0, sInZ
        );

        // Vault haunch facet (inward + downward normal)
        const h0x = x0 + side * r0x * crownHalfW;
        const h0z = z0 + side * r0z * crownHalfW;
        const h1x = x1 + side * r1x * crownHalfW;
        const h1z = z1 + side * r1z * crownHalfW;

        const rise = clearH - wallHaunchH;
        const run = wallHalfW - crownHalfW;
        const hl = Math.hypot(rise, run) || 1;
        shellBuilder.addQuad(
          w0x, y0 + wallHaunchH, w0z,
          w1x, y1 + wallHaunchH, w1z,
          h1x, y1 + clearH, h1z,
          h0x, y0 + clearH, h0z,
          0, v0 * 0.2, 0.5, v1 * 0.2,
          0.33, 0.34, 0.37,
          sInX * (rise / hl), -run / hl, sInZ * (rise / hl)
        );
      }

      // Vault center crown facet (downward normal -Y)
      const cl0x = x0 - r0x * crownHalfW;
      const cl0z = z0 - r0z * crownHalfW;
      const cr0x = x0 + r0x * crownHalfW;
      const cr0z = z0 + r0z * crownHalfW;
      const cl1x = x1 - r1x * crownHalfW;
      const cl1z = z1 - r1z * crownHalfW;
      const cr1x = x1 + r1x * crownHalfW;
      const cr1z = z1 + r1z * crownHalfW;

      shellBuilder.addQuad(
        cl0x, y0 + clearH, cl0z,
        cr0x, y0 + clearH, cr0z,
        cr1x, y1 + clearH, cr1z,
        cl1x, y1 + clearH, cl1z,
        0, v0 * 0.2, 1, v1 * 0.2,
        0.31, 0.32, 0.35,
        0, -1, 0
      );

      // Outer concrete cut-and-cover casing whenever terrain drops near/below the tunnel roof
      // so protruding portal entries stay solid from exterior views instead of backface-culling.
      if (sampleTerrainY) {
        const w0xW = tileCenterX + x0;
        const w0zW = tileCenterZ + z0;
        const w1xW = tileCenterX + x1;
        const w1zW = tileCenterZ + z1;
        const terMin = Math.min(
          sampleTerrainY(w0xW, w0zW),
          sampleTerrainY(w1xW, w1zW),
          sampleTerrainY(w0xW - r0x * wallHalfW, w0zW - r0z * wallHalfW),
          sampleTerrainY(w0xW + r0x * wallHalfW, w0zW + r0z * wallHalfW),
          sampleTerrainY(w1xW - r1x * wallHalfW, w1zW - r1z * wallHalfW),
          sampleTerrainY(w1xW + r1x * wallHalfW, w1zW + r1z * wallHalfW)
        );
        if (terMin < Math.max(y0, y1) + clearH + 1.2) {
          const outerWallHalfW = wallHalfW + 0.42;
          const outerCrownHalfW = crownHalfW + 0.22;
          const outerClearH = clearH + 0.48;
          const outerHaunchH = wallHaunchH + 0.22;
          const shellR = 0.50;
          const shellG = 0.50;
          const shellB = 0.48;

          for (const side of [-1, 1] as const) {
            const sOutX = side * inLeftX;
            const sOutZ = side * inLeftZ;

            const ow0x = x0 + side * r0x * outerWallHalfW;
            const ow0z = z0 + side * r0z * outerWallHalfW;
            const ow1x = x1 + side * r1x * outerWallHalfW;
            const ow1z = z1 + side * r1z * outerWallHalfW;

            const oh0x = x0 + side * r0x * outerCrownHalfW;
            const oh0z = z0 + side * r0z * outerCrownHalfW;
            const oh1x = x1 + side * r1x * outerCrownHalfW;
            const oh1z = z1 + side * r1z * outerCrownHalfW;

            // Outer vertical side wall (outward normal)
            shellBuilder.addQuad(
              ow1x, y1 - 0.3, ow1z,
              ow0x, y0 - 0.3, ow0z,
              ow0x, y0 + outerHaunchH, ow0z,
              ow1x, y1 + outerHaunchH, ow1z,
              0, v0 * 0.2, 1, v1 * 0.2,
              shellR, shellG, shellB,
              sOutX, 0, sOutZ
            );

            // Outer roof haunch (outward + upward normal)
            const rise = outerClearH - outerHaunchH;
            const run = outerWallHalfW - outerCrownHalfW;
            const hl = Math.hypot(rise, run) || 1;
            shellBuilder.addQuad(
              ow1x, y1 + outerHaunchH, ow1z,
              ow0x, y0 + outerHaunchH, ow0z,
              oh0x, y0 + outerClearH, oh0z,
              oh1x, y1 + outerClearH, oh1z,
              0, v0 * 0.2, 0.5, v1 * 0.2,
              shellR * 1.05, shellG * 1.05, shellB * 1.05,
              sOutX * (rise / hl), run / hl, sOutZ * (rise / hl)
            );
          }

          // Outer flat roof crown (upward normal +Y)
          const ocl0x = x0 - r0x * outerCrownHalfW;
          const ocl0z = z0 - r0z * outerCrownHalfW;
          const ocr0x = x0 + r0x * outerCrownHalfW;
          const ocr0z = z0 + r0z * outerCrownHalfW;
          const ocl1x = x1 - r1x * outerCrownHalfW;
          const ocl1z = z1 - r1z * outerCrownHalfW;
          const ocr1x = x1 + r1x * outerCrownHalfW;
          const ocr1z = z1 + r1z * outerCrownHalfW;

          shellBuilder.addQuad(
            ocr0x, y0 + outerClearH, ocr0z,
            ocl0x, y0 + outerClearH, ocl0z,
            ocl1x, y1 + outerClearH, ocl1z,
            ocr1x, y1 + outerClearH, ocr1z,
            0, v0 * 0.2, 1, v1 * 0.2,
            shellR * 1.08, shellG * 1.08, shellB * 1.08,
            0, 1, 0
          );
        }
      }
    }
  }

  return {
    portalAndShellGeometry: shellBuilder.build(),
    floorGeometry: floorBuilder.build(),
    floorQuads: Float32Array.from(floorQuadsArr),
  };
}

export interface LowerTerrainAtTunnelPortalsInput {
  heightsY: Float32Array;
  srcN: number;
  tileSizeM: number;
  spacingM: number;
  portals: ReadonlyArray<TunnelPortal>;
  profiles: ReadonlyArray<SolvedTunnelProfile>;
  tileCenterX: number;
  tileCenterZ: number;
  /** Outward distance from portal face over which terrain eases back up to natural grade (m). */
  mouthLengthM?: number;
  /** Extra lateral margin beyond road + curb half-width (m). */
  lateralMarginM?: number;
}

/**
 * Gently lowers terrain grid vertices strictly inside each real `vehicular_tunnel` portal's
 * exterior mouth/funnel footprint (~8–14 m outward along `(-dirX, -dirZ)`), leaving terrain over
 * the tunnel interior completely untouched. Returns the exact input reference when unchanged.
 */
export function lowerTerrainAtTunnelPortalsExperimental(
  input: LowerTerrainAtTunnelPortalsInput
): Float32Array {
  const { heightsY, srcN, tileSizeM, spacingM, portals, profiles, tileCenterX, tileCenterZ } = input;
  if (portals.length === 0 || srcN < 2 || !(spacingM > 0)) return heightsY;

  const mouthLenM = input.mouthLengthM ?? 12.0;
  const lateralMarginM = input.lateralMarginM ?? 4.5;
  const interiorClipM = 1.5;
  const half = tileSizeM * 0.5;

  const profilesById = new Map<string, SolvedTunnelProfile>();
  for (let i = 0; i < profiles.length; i++) {
    profilesById.set(profiles[i].chainId, profiles[i]);
  }

  let out: Float32Array | null = null;

  for (let pi = 0; pi < portals.length; pi++) {
    const portal = portals[pi];
    const py = resolvePortalElevation(portal, profilesById);
    if (py === null || !Number.isFinite(py)) continue;

    const { fx, fz, rx, rz } = resolvePortalBasis(portal);
    const px = portal.x - tileCenterX;
    const pz = portal.z - tileCenterZ;
    const halfW = Math.max(3.5, portal.widthM) * 0.5 + 0.45;
    const fullLat = halfW + lateralMarginM;
    const maxRadius = Math.hypot(Math.max(mouthLenM, interiorClipM), fullLat) + spacingM;

    const c0 = Math.max(0, Math.floor((px - maxRadius + half) / spacingM));
    const c1 = Math.min(srcN - 1, Math.ceil((px + maxRadius + half) / spacingM));
    const r0 = Math.max(0, Math.floor((pz - maxRadius + half) / spacingM));
    const r1 = Math.min(srcN - 1, Math.ceil((pz + maxRadius + half) / spacingM));

    const mouthTargetY = py - 0.12;

    for (let r = r0; r <= r1; r++) {
      const lz = -half + r * spacingM;
      const dz = lz - pz;
      for (let c = c0; c <= c1; c++) {
        const lx = -half + c * spacingM;
        const dx = lx - px;

        // Signed distance along tunnel inward axis (+ = inside tunnel, - = exterior approach)
        const alongIn = dx * fx + dz * fz;
        if (alongIn > interiorClipM) continue;
        const alongOut = -alongIn;
        if (alongOut > mouthLenM) continue;

        const lat = Math.abs(dx * rx + dz * rz);
        if (lat > fullLat) continue;

        let wLong = 1.0;
        if (alongOut < 0) {
          const t = Math.min(1, (-alongOut) / interiorClipM);
          wLong = 1 - t * t * (3 - 2 * t);
        } else if (alongOut > 2.0) {
          const t = Math.min(1, (alongOut - 2.0) / Math.max(0.5, mouthLenM - 2.0));
          wLong = 1 - t * t * (3 - 2 * t);
        }

        let wLat = 1.0;
        if (lat > halfW) {
          const t = Math.min(1, (lat - halfW) / Math.max(0.5, lateralMarginM));
          wLat = 1 - t * t * (3 - 2 * t);
        }

        const weight = wLong * wLat;
        if (weight <= 1e-4) continue;

        const idx = r * srcN + c;
        const baseY = out ? out[idx] : heightsY[idx];
        if (baseY <= mouthTargetY) continue;

        const targetY = baseY + (mouthTargetY - baseY) * weight;
        if (targetY < baseY - 1e-4) {
          if (!out) out = new Float32Array(heightsY);
          out[idx] = targetY;
        }
      }
    }
  }

  return out ?? heightsY;
}

export interface BuildTerrainPortalCutoutInput {
  portals: ReadonlyArray<TunnelPortal>;
  profiles: ReadonlyArray<SolvedTunnelProfile>;
  tileCenterX: number;
  tileCenterZ: number;
  spacingM: number;
  interiorHeightM?: number;
  sampleWorldTerrainY: (wx: number, wz: number) => number;
}

/**
 * Returns a fast triangle predicate that omits terrain surface triangles strictly across
 * each real tunnel portal's open doorway (and shallow cut-and-cover mouth until the
 * natural hillside rises cleanly above the concrete portal roof). Prevents opaque green
 * terrain curtains from blocking drivable tunnel entrances while keeping mountain roofs
 * fully intact above the tunnel bore.
 */
export function buildTerrainPortalCutoutPredicate(
  input: BuildTerrainPortalCutoutInput
):
  | ((
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      cx: number,
      cy: number,
      cz: number
    ) => boolean)
  | null {
  const { portals, profiles, tileCenterX, tileCenterZ, spacingM, sampleWorldTerrainY } = input;
  if (portals.length === 0 || !(spacingM > 0)) return null;

  const clearH = Math.max(5.0, input.interiorHeightM ?? DEFAULT_TUNNEL_INTERIOR_HEIGHT_M);
  const lintelTopOffset = clearH + 1.15;

  const profilesById = new Map<string, SolvedTunnelProfile>();
  for (let i = 0; i < profiles.length; i++) {
    profilesById.set(profiles[i].chainId, profiles[i]);
  }

  interface PortalCutZone {
    px: number;
    pz: number;
    fx: number;
    fz: number;
    rx: number;
    rz: number;
    halfW: number;
    cutDepthInM: number;
    ceilingY: number;
    minBackM: number;
    maxRadiusSq: number;
  }

  const zones: PortalCutZone[] = [];
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    const py = resolvePortalElevation(p, profilesById);
    if (py === null || !Number.isFinite(py)) continue;

    const { fx, fz, rx, rz } = resolvePortalBasis(p);
    const halfW = Math.max(3.5, p.widthM) * 0.5 + 0.45;
    const roofY = py + lintelTopOffset;

    // Walk inward until natural terrain across the entire portal width stays solidly
    // above the lintel roof (with a short safety margin so no triangle dips into the mouth).
    const maxWalkM = 48.0;
    const stepM = 2.0;
    let cutDepthInM = Math.max(spacingM * 1.5, 6.0);
    for (let d = 0; d <= maxWalkM; d += stepM) {
      const wx = p.x + fx * d;
      const wz = p.z + fz * d;
      const minTer = Math.min(
        sampleWorldTerrainY(wx, wz),
        sampleWorldTerrainY(wx - rx * halfW, wz - rz * halfW),
        sampleWorldTerrainY(wx + rx * halfW, wz + rz * halfW)
      );
      if (minTer < roofY + 0.45) {
        cutDepthInM = Math.max(cutDepthInM, d + spacingM * 0.75);
      } else if (d > spacingM * 1.5) {
        break;
      }
    }
    cutDepthInM = Math.min(maxWalkM, cutDepthInM);
    const minBackM = Math.min(spacingM * 0.5, 2.5);
    const maxRadius = Math.hypot(Math.max(cutDepthInM, minBackM), halfW + spacingM) + spacingM;

    zones.push({
      px: p.x - tileCenterX,
      pz: p.z - tileCenterZ,
      fx,
      fz,
      rx,
      rz,
      halfW,
      cutDepthInM,
      ceilingY: roofY,
      minBackM,
      maxRadiusSq: maxRadius * maxRadius,
    });
  }

  if (zones.length === 0) return null;

  return (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ): boolean => {
    const mx = (ax + bx + cx) / 3;
    const my = (ay + by + cy) / 3;
    const mz = (az + bz + cz) / 3;
    const minY = ay < by ? (ay < cy ? ay : cy) : by < cy ? by : cy;

    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const cdx = mx - z.px;
      const cdz = mz - z.pz;
      if (cdx * cdx + cdz * cdz > z.maxRadiusSq) continue;
      if (minY > z.ceilingY + 0.5) continue;

      const cAlong = cdx * z.fx + cdz * z.fz;
      const cLat = Math.abs(cdx * z.rx + cdz * z.rz);
      if (
        cAlong >= -z.minBackM &&
        cAlong <= z.cutDepthInM &&
        cLat <= z.halfW + 0.5 &&
        my <= z.ceilingY + 0.65
      ) {
        return true;
      }

      // Also catch triangles whose corner pokes directly inside the open doorway
      const verts: ReadonlyArray<readonly [number, number, number]> = [
        [ax, ay, az],
        [bx, by, bz],
        [cx, cy, cz],
      ];
      for (let v = 0; v < 3; v++) {
        const vx = verts[v][0] - z.px;
        const vy = verts[v][1];
        const vz = verts[v][2] - z.pz;
        if (vy > z.ceilingY + 0.4) continue;
        const along = vx * z.fx + vz * z.fz;
        if (along < -z.minBackM * 0.5 || along > z.cutDepthInM) continue;
        const lat = Math.abs(vx * z.rx + vz * z.rz);
        if (lat <= z.halfW + 0.25) return true;
      }
    }
    return false;
  };
}


