import type * as THREE from 'three';

/**
 * Universal zoom-aware & frustum-culled LOD system.
 *
 * Principle:
 * Screen-space pixel height of an object of world size S at distance d scales as:
 *   S / (d * tan(fovY / 2))
 *
 * Therefore, when the camera zooms in (e.g., binoculars 2x..12x, FOV 30°..5°),
 * an object at distance d occupies the exact same screen pixels as an object at
 *   effectiveDist = d / zoomFactor
 * where
 *   zoomFactor = tan(referenceFovY / 2) / tan(currentFovY / 2)
 *
 * Performance guarantee:
 * Zoom-boosted LOD ranges are ONLY applied inside the camera's narrow view frustum.
 * Objects, tiles, and sub-cells outside the frustum are rejected immediately (or kept
 * at lowest detail / hidden), so zooming into a narrow cone never explodes draw calls
 * or triangle counts across the rest of the map.
 */

export const DEFAULT_LOD_REFERENCE_FOV_DEG = 58;
export const DEFAULT_MAX_ZOOM_LOD_FACTOR = 12.5;

/**
 * Per-subsystem safety caps for zoom LOD scaling.
 * Any future LOD system can add its own entry here or pass a custom cap.
 */
export const ZOOM_LOD_LIMITS = {
  /** High-vertex instanced 3D trees inside the narrow lens cone (65m * 5.5 = 357m LOD0, 190m * 5.5 = 1045m LOD1). */
  trees: 5.5,
  /** Building facade micro-detail (`buildings-windows`, `buildings-trim`) inside the lens cone. */
  buildingDetail: 4.5,
  /** Mid-ring ground micro-layers (`road-markings`, `footpaths`, `sidewalks`, `retaining-walls`). */
  microDetail: 3.5,
  /** Street furniture (`street-lamps`, `bulbs`, `traffic-signals`). */
  streetFurniture: 4.0,
  /** Individual vehicle meshes & wheels (small entity count, frustum-culled). */
  vehicles: 12.0,
  /** Individual pedestrian meshes & animation updates (small entity count, frustum-culled). */
  pedestrians: 12.0,
  /** Shadow distance cap so zooming never stretches the shadow map frustum across the map. */
  shadows: 1.35,
} as const;

export interface ZoomAwareLodContext {
  /** True only when an optical zoom mode (e.g., binoculars) is actively amplifying detail. */
  active: boolean;
  /** Current camera vertical FOV in degrees. */
  fovDeg: number;
  /** Baseline gameplay vertical FOV in degrees representing 1.0x zoom. */
  referenceFovDeg: number;
  /** Exact optical scale factor `tan(refFov/2) / tan(fov/2)`, always >= 1 when active. */
  zoomFactor: number;
  /** Camera world position (updated in-place). */
  camX: number;
  camY: number;
  camZ: number;
  /** Normalized camera forward direction (updated in-place). */
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  /** 6 normalized frustum planes (nx, ny, nz, d) for zero-allocation culling. */
  frustumPlanes: Float32Array;
  /** Whether `frustumPlanes` is populated for the current frame. */
  hasFrustum: boolean;
  /** Reusable scratch matrix for projection-view multiplication. */
  _projViewElements: Float32Array;
}

export function createZoomAwareLodContext(
  referenceFovDeg = DEFAULT_LOD_REFERENCE_FOV_DEG
): ZoomAwareLodContext {
  return {
    active: false,
    fovDeg: referenceFovDeg,
    referenceFovDeg,
    zoomFactor: 1.0,
    camX: 0,
    camY: 0,
    camZ: 0,
    fwdX: 1,
    fwdY: 0,
    fwdZ: 0,
    frustumPlanes: new Float32Array(24),
    hasFrustum: false,
    _projViewElements: new Float32Array(16),
  };
}

/**
 * Computes the physically exact screen-space optical zoom factor for a perspective camera.
 * Returns 1.0 when FOV >= referenceFovDeg or inputs are invalid.
 */
export function computeOpticalZoomFactor(
  fovDeg: number,
  referenceFovDeg = DEFAULT_LOD_REFERENCE_FOV_DEG,
  maxFactor = DEFAULT_MAX_ZOOM_LOD_FACTOR
): number {
  if (!Number.isFinite(fovDeg) || !Number.isFinite(referenceFovDeg)) return 1.0;
  const safeRef = Math.max(10, Math.min(120, referenceFovDeg));
  const safeFov = Math.max(1, Math.min(120, fovDeg));
  if (safeFov >= safeRef) return 1.0;
  const degToHalfRad = Math.PI / 360;
  const raw = Math.tan(safeRef * degToHalfRad) / Math.tan(safeFov * degToHalfRad);
  const safeMax = Math.max(1, maxFactor);
  return raw < 1 ? 1 : raw > safeMax ? safeMax : raw;
}

function writeNormalizedPlane(
  out: Float32Array,
  offset: number,
  nx: number,
  ny: number,
  nz: number,
  d: number
): void {
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-8) {
    const inv = 1 / len;
    out[offset] = nx * inv;
    out[offset + 1] = ny * inv;
    out[offset + 2] = nz * inv;
    out[offset + 3] = d * inv;
  } else {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 0;
  }
}

/**
 * Extracts 6 normalized inward-facing frustum planes from a Three.js camera
 * into a 24-float typed array with zero heap allocations.
 */
export function extractCameraFrustumPlanes(
  camera: THREE.Camera,
  outPlanes: Float32Array,
  scratchMat?: Float32Array
): void {
  const p = camera.projectionMatrix.elements;
  const v = camera.matrixWorldInverse.elements;
  const m = scratchMat ?? new Float32Array(16);

  // Column-major m = p * v
  for (let col = 0; col < 4; col++) {
    const c4 = col * 4;
    const v0 = v[c4];
    const v1 = v[c4 + 1];
    const v2 = v[c4 + 2];
    const v3 = v[c4 + 3];
    m[c4] = p[0] * v0 + p[4] * v1 + p[8] * v2 + p[12] * v3;
    m[c4 + 1] = p[1] * v0 + p[5] * v1 + p[9] * v2 + p[13] * v3;
    m[c4 + 2] = p[2] * v0 + p[6] * v1 + p[10] * v2 + p[14] * v3;
    m[c4 + 3] = p[3] * v0 + p[7] * v1 + p[11] * v2 + p[15] * v3;
  }

  // Left, Right, Bottom, Top, Near, Far
  writeNormalizedPlane(outPlanes, 0, m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]);
  writeNormalizedPlane(outPlanes, 4, m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]);
  writeNormalizedPlane(outPlanes, 8, m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]);
  writeNormalizedPlane(outPlanes, 12, m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]);
  writeNormalizedPlane(outPlanes, 16, m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]);
  writeNormalizedPlane(outPlanes, 20, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]);
}

/**
 * Zero-allocation frame updater for `ZoomAwareLodContext`.
 * Call once per frame after the camera matrices are up to date.
 */
export function updateZoomAwareLodContext(
  ctx: ZoomAwareLodContext,
  camera: THREE.PerspectiveCamera,
  opts: {
    zoomActive: boolean;
    referenceFovDeg?: number;
    maxFactor?: number;
  }
): ZoomAwareLodContext {
  const refFov = opts.referenceFovDeg ?? ctx.referenceFovDeg;
  ctx.referenceFovDeg = refFov;
  ctx.fovDeg = Number.isFinite(camera.fov) ? camera.fov : refFov;

  const mw = camera.matrixWorld.elements;
  ctx.camX = mw[12];
  ctx.camY = mw[13];
  ctx.camZ = mw[14];
  const fx = -mw[8];
  const fy = -mw[9];
  const fz = -mw[10];
  const flen = Math.hypot(fx, fy, fz);
  if (flen > 1e-6) {
    ctx.fwdX = fx / flen;
    ctx.fwdY = fy / flen;
    ctx.fwdZ = fz / flen;
  }

  if (opts.zoomActive) {
    ctx.zoomFactor = computeOpticalZoomFactor(
      ctx.fovDeg,
      refFov,
      opts.maxFactor ?? DEFAULT_MAX_ZOOM_LOD_FACTOR
    );
    ctx.active = ctx.zoomFactor > 1.01;
  } else {
    ctx.zoomFactor = 1.0;
    ctx.active = false;
  }

  extractCameraFrustumPlanes(camera, ctx.frustumPlanes, ctx._projViewElements);
  ctx.hasFrustum = true;
  return ctx;
}

/**
 * Returns the effective LOD distance multiplier for a subsystem.
 * - Normal play (`ctx.active === false`): returns clamped `baseLodScale` untouched.
 * - Zoomed optical play (`ctx.active === true`): multiplies by `min(ctx.zoomFactor, maxZoomScale)`.
 */
export function resolveZoomAwareLodScale(
  ctx: ZoomAwareLodContext | null | undefined,
  baseLodScale: number,
  maxZoomScale = DEFAULT_MAX_ZOOM_LOD_FACTOR
): number {
  const base = Math.max(0.65, Math.min(1.05, Number.isFinite(baseLodScale) ? baseLodScale : 1.0));
  if (!ctx || !ctx.active) return base;
  const safeMax = Math.max(1.05, maxZoomScale);
  // Under optical zoom, start from at least 1.0x so adaptive FPS drops never blur what the lens inspects.
  const zoomBase = Math.max(base, 1.0);
  const effectiveZoom = Math.min(ctx.zoomFactor, safeMax);
  return Math.min(safeMax, zoomBase * effectiveZoom);
}

/**
 * Scales a distance threshold (in meters) by the active zoom factor (capped at `maxZoomScale`).
 */
export function resolveZoomAwareDistance(
  ctx: ZoomAwareLodContext | null | undefined,
  baseDistM: number,
  maxZoomScale = DEFAULT_MAX_ZOOM_LOD_FACTOR
): number {
  if (!ctx || !ctx.active) return baseDistM;
  const scale = Math.min(ctx.zoomFactor, Math.max(1, maxZoomScale));
  return baseDistM * scale;
}

/**
 * Converts a squared world distance into a screen-space-equivalent squared distance
 * so any existing `distSq > THRESH_SQ` check becomes zoom-aware in one call.
 */
export function computeEffectiveLodDistSq(
  ctx: ZoomAwareLodContext | null | undefined,
  worldDistSq: number,
  maxZoomScale = DEFAULT_MAX_ZOOM_LOD_FACTOR
): number {
  if (!ctx || !ctx.active) return worldDistSq;
  const scale = Math.min(ctx.zoomFactor, Math.max(1, maxZoomScale));
  return worldDistSq / (scale * scale);
}

/**
 * Fast sphere-vs-6-plane frustum test (zero allocations).
 * Returns true if any part of the sphere (plus `padM`) lies inside the frustum.
 */
export function isSphereInFrustumPlanes(
  planes: Float32Array,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  padM = 0
): boolean {
  const negR = -(radius + padM);
  for (let i = 0; i < 24; i += 4) {
    if (planes[i] * cx + planes[i + 1] * cy + planes[i + 2] * cz + planes[i + 3] < negR) {
      return false;
    }
  }
  return true;
}

/**
 * Fast P-vertex AABB-vs-6-plane frustum test (zero allocations).
 * Ideal for rejecting entire world tiles and spatial sub-cells outside narrow binocular cones.
 */
export function isAabbInFrustumPlanes(
  planes: Float32Array,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  padM = 0
): boolean {
  for (let i = 0; i < 24; i += 4) {
    const nx = planes[i];
    const ny = planes[i + 1];
    const nz = planes[i + 2];
    const d = planes[i + 3];
    const px = nx >= 0 ? maxX + padM : minX - padM;
    const py = ny >= 0 ? maxY + padM : minY - padM;
    const pz = nz >= 0 ? maxZ + padM : minZ - padM;
    if (nx * px + ny * py + nz * pz + d < 0) {
      return false;
    }
  }
  return true;
}

/**
 * Ready-to-use universal LOD evaluator for any current or future world object/system.
 *
 * Returns:
 * - `-1` when the object should be culled (outside frustum or beyond `maxCullDistM` even after zoom).
 * - `0` for highest detail, `1` for medium, `2` for low, ... `thresholdsM.length` for lowest.
 */
export function evaluateZoomAwareLodTierForSphere(
  ctx: ZoomAwareLodContext | null | undefined,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  thresholdsM: ReadonlyArray<number>,
  opts?: {
    maxCullDistM?: number;
    maxZoomScale?: number;
    baseLodScale?: number;
    frustumPadM?: number;
    requireFrustum?: boolean;
  }
): number {
  const requireFrustum = opts?.requireFrustum ?? true;
  if (requireFrustum && ctx && ctx.hasFrustum) {
    if (!isSphereInFrustumPlanes(ctx.frustumPlanes, cx, cy, cz, radius, opts?.frustumPadM ?? 0)) {
      return -1;
    }
  }

  const dx = ctx ? cx - ctx.camX : 0;
  const dy = ctx ? cy - ctx.camY : 0;
  const dz = ctx ? cz - ctx.camZ : 0;
  const worldDistSq = dx * dx + dy * dy + dz * dz;
  const scale = resolveZoomAwareLodScale(
    ctx,
    opts?.baseLodScale ?? 1.0,
    opts?.maxZoomScale ?? DEFAULT_MAX_ZOOM_LOD_FACTOR
  );

  if (opts?.maxCullDistM !== undefined) {
    const maxCull = opts.maxCullDistM * scale;
    if (worldDistSq > maxCull * maxCull) {
      return -1;
    }
  }

  for (let i = 0; i < thresholdsM.length; i++) {
    const thresh = thresholdsM[i] * scale;
    if (worldDistSq <= thresh * thresh) {
      return i;
    }
  }
  return thresholdsM.length;
}
