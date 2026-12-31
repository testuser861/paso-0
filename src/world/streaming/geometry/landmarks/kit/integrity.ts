/**
 * Mesh watertightness & geometry integrity auditor for landmark buffers.
 *
 * Detects the exact classes of defects that cause visible gaps, holes, or disconnected
 * seams in FrontSide-rendered 3D structures:
 * - NaN / infinite coordinates or normals
 * - Non-unit normals
 * - Zero-area degenerate triangles
 * - Open boundary half-edges (directed edge `a -> b` missing its opposite `b -> a`),
 *   which immediately catch missing bottom caps, open tops, single-sided strips, and
 *   floating-point vertex drift at prism seams.
 */
export interface RawTriangleBufferLike {
  pos: ArrayLike<number>;
  norm: ArrayLike<number>;
  /** Populated vertex count for pre-allocated `FastLayerBuffer` instances. */
  vCount?: number;
}

export interface BufferIntegrityReport {
  triangleCount: number;
  nanCount: number;
  badNormalCount: number;
  degenerateTriCount: number;
  /** Number of directed edges lacking an oppositely oriented matching edge. */
  openBoundaryEdges: number;
  /** Subset of open edges belonging to predominantly downward-facing/horizontal openings. */
  openHorizontalEdges: number;
}

export interface AuditIntegrityOptions {
  /** Vertex quantization step in meters (default `1e-3`, i.e. 1 mm). */
  quantizeM?: number;
  /** Normal length tolerance around `1.0` (default `0.05`). */
  normalLenTol?: number;
  /** Minimum triangle area in m² before considered degenerate (default `1e-8`). */
  minArea?: number;
}

function quantizeCoord(v: number, invQ: number): number {
  return Math.round(v * invQ);
}

function vKey(x: number, y: number, z: number, invQ: number): string {
  return `${quantizeCoord(x, invQ)},${quantizeCoord(y, invQ)},${quantizeCoord(z, invQ)}`;
}

/**
 * Audits an `ArchLayerBuffer` or `FastLayerBuffer` for numerical validity and
 * half-edge manifold watertightness.
 */
export function auditBufferIntegrity(
  buf: RawTriangleBufferLike,
  opts: AuditIntegrityOptions = {}
): BufferIntegrityReport {
  const pos = buf.pos;
  const norm = buf.norm;
  const invQ = 1 / (opts.quantizeM ?? 1e-3);
  const normalLenTol = opts.normalLenTol ?? 0.05;
  const minArea2 = (opts.minArea ?? 1e-8) * 2;

  const rawVertCount = Math.floor(pos.length / 3);
  const vertCount = buf.vCount !== undefined ? Math.min(rawVertCount, Math.max(0, buf.vCount)) : rawVertCount;
  const triangleCount = Math.floor(vertCount / 3);
  let nanCount = 0;
  let badNormalCount = 0;
  let degenerateTriCount = 0;

  for (let i = 0; i < vertCount * 3; i++) {
    if (!Number.isFinite(pos[i])) nanCount++;
  }
  for (let i = 0; i < vertCount * 3; i += 3) {
    const nx = norm[i];
    const ny = norm[i + 1];
    const nz = norm[i + 2];
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      nanCount++;
      badNormalCount++;
      continue;
    }
    const len = Math.hypot(nx, ny, nz);
    if (Math.abs(len - 1) > normalLenTol) {
      badNormalCount++;
    }
  }

  // Directed half-edge multiset: key = "vA>vB" -> count
  const halfEdges = new Map<string, number>();
  const edgeMeta = new Map<string, { horizontal: boolean }>();

  const recordEdge = (
    ka: string,
    kb: string,
    ya: number,
    yb: number
  ): void => {
    if (ka === kb) return;
    const key = `${ka}>${kb}`;
    halfEdges.set(key, (halfEdges.get(key) ?? 0) + 1);
    if (!edgeMeta.has(key)) {
      edgeMeta.set(key, { horizontal: Math.abs(ya - yb) <= 0.05 });
    }
  };

  for (let t = 0; t < triangleCount; t++) {
    const o = t * 9;
    const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
    const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
    const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const crx = e1y * e2z - e1z * e2y;
    const cry = e1z * e2x - e1x * e2z;
    const crz = e1x * e2y - e1y * e2x;
    if (Math.hypot(crx, cry, crz) < minArea2) {
      degenerateTriCount++;
      continue;
    }

    const ka = vKey(ax, ay, az, invQ);
    const kb = vKey(bx, by, bz, invQ);
    const kc = vKey(cx, cy, cz, invQ);
    recordEdge(ka, kb, ay, by);
    recordEdge(kb, kc, by, cy);
    recordEdge(kc, ka, cy, ay);
  }

  let openBoundaryEdges = 0;
  let openHorizontalEdges = 0;
  for (const [key, count] of halfEdges.entries()) {
    const sep = key.indexOf('>');
    const reverseKey = `${key.slice(sep + 1)}>${key.slice(0, sep)}`;
    const revCount = halfEdges.get(reverseKey) ?? 0;
    if (count > revCount) {
      const deficit = count - revCount;
      openBoundaryEdges += deficit;
      if (edgeMeta.get(key)?.horizontal) {
        openHorizontalEdges += deficit;
      }
    }
  }

  return {
    triangleCount,
    nanCount,
    badNormalCount,
    degenerateTriCount,
    openBoundaryEdges,
    openHorizontalEdges,
  };
}

/** Formats a concise single-line summary of a `BufferIntegrityReport`. */
export function formatIntegrityReport(label: string, r: BufferIntegrityReport): string {
  return `${label}: tris=${r.triangleCount} nan=${r.nanCount} badN=${r.badNormalCount} degen=${r.degenerateTriCount} openEdges=${r.openBoundaryEdges} (horiz=${r.openHorizontalEdges})`;
}
