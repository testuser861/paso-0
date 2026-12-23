export type Vec2XZ = [number, number];

const EPS = 1e-6;

/** Signed area of a 2D polygon in XZ (positive for CCW in standard X-right, Z-up). */
export function signedAreaXZ(poly: ReadonlyArray<Vec2XZ>): number {
  const n = poly.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

export function polygonAreaXZ(poly: ReadonlyArray<Vec2XZ>): number {
  return Math.abs(signedAreaXZ(poly));
}

export function ensureCCWXZ(poly: ReadonlyArray<Vec2XZ>): Vec2XZ[] {
  const out = poly.map((p): Vec2XZ => [p[0], p[1]]);
  if (signedAreaXZ(out) < 0) out.reverse();
  return out;
}

export function polygonCentroidXZ(poly: ReadonlyArray<Vec2XZ>): Vec2XZ {
  const n = poly.length;
  if (n === 0) return [0, 0];
  let cx = 0;
  let cz = 0;
  let a2 = 0;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const cr = p[0] * q[1] - q[0] * p[1];
    a2 += cr;
    cx += (p[0] + q[0]) * cr;
    cz += (p[1] + q[1]) * cr;
  }
  if (Math.abs(a2) < 1e-8) {
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < n; i++) {
      sx += poly[i][0];
      sz += poly[i][1];
    }
    return [sx / n, sz / n];
  }
  return [cx / (3 * a2), cz / (3 * a2)];
}

export function polygonPerimeterXZ(poly: ReadonlyArray<Vec2XZ>): number {
  const n = poly.length;
  if (n < 2) return 0;
  let p = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

export function polygonBBoxXZ(poly: ReadonlyArray<Vec2XZ>): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0];
    const z = poly[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

export function pointInPolygonXZ(px: number, pz: number, poly: ReadonlyArray<Vec2XZ>): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Removes duplicate consecutive and degenerate vertices. */
function cleanRing(poly: Vec2XZ[]): Vec2XZ[] {
  const out: Vec2XZ[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (out.length === 0 || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > EPS) {
      out.push(p);
    }
  }
  while (
    out.length > 1 &&
    Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= EPS
  ) {
    out.pop();
  }
  return out.length >= 3 ? out : [];
}

/**
 * Clips a polygon against the half-plane `(p - a) · n >= 0` (keeps positive side).
 */
export function clipPolygonByHalfPlaneXZ(
  subject: ReadonlyArray<Vec2XZ>,
  ax: number,
  az: number,
  nx: number,
  nz: number
): Vec2XZ[] {
  const n = subject.length;
  if (n < 3) return [];
  const out: Vec2XZ[] = [];
  let prev = subject[n - 1];
  let prevD = (prev[0] - ax) * nx + (prev[1] - az) * nz;

  for (let i = 0; i < n; i++) {
    const curr = subject[i];
    const currD = (curr[0] - ax) * nx + (curr[1] - az) * nz;
    const prevIn = prevD >= -EPS;
    const currIn = currD >= -EPS;

    if (currIn) {
      if (!prevIn) {
        const denom = prevD - currD;
        const t = Math.abs(denom) > 1e-12 ? prevD / denom : 0;
        out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
      }
      out.push([curr[0], curr[1]]);
    } else if (prevIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-12 ? prevD / denom : 0;
      out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
    }

    prev = curr;
    prevD = currD;
  }

  return cleanRing(out);
}

/**
 * Builds a CCW rectangle strip for segment `(ax, az) -> (bx, bz)` dilated by `halfWidth`
 * transversely AND `endExtend` longitudinally at both ends.
 */
export function segmentToConvexStripCCW(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfWidth: number,
  endExtend = halfWidth
): Vec2XZ[] {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) {
    return [
      [ax - halfWidth, az - halfWidth],
      [ax + halfWidth, az - halfWidth],
      [ax + halfWidth, az + halfWidth],
      [ax - halfWidth, az + halfWidth],
    ];
  }
  const ux = dx / len;
  const uz = dz / len;
  const px = -uz * halfWidth;
  const pz = ux * halfWidth;
  const ex = ux * endExtend;
  const ez = uz * endExtend;
  const p0: Vec2XZ = [ax - ex - px, az - ez - pz];
  const p1: Vec2XZ = [bx + ex - px, bz + ez - pz];
  const p2: Vec2XZ = [bx + ex + px, bz + ez + pz];
  const p3: Vec2XZ = [ax - ex + px, az - ez + pz];
  return ensureCCWXZ([p0, p1, p2, p3]);
}

/**
 * Exact subtraction of a convex CCW polygon `clipCCW` from `subject`:
 * partitions `subject` into disjoint `outside` polygons plus optional `inside` intersection.
 */
export function subtractConvexFromPolygonXZ(
  subject: ReadonlyArray<Vec2XZ>,
  clipCCW: ReadonlyArray<Vec2XZ>,
  minPieceArea = 0.01
): { outside: Vec2XZ[][]; inside: Vec2XZ[] | null } {
  const outside: Vec2XZ[][] = [];
  if (subject.length < 3 || clipCCW.length < 3) {
    return { outside: subject.length >= 3 ? [subject.map((p): Vec2XZ => [p[0], p[1]])] : [], inside: null };
  }

  // Fast AABB reject
  const sb = polygonBBoxXZ(subject);
  const cb = polygonBBoxXZ(clipCCW);
  if (sb.maxX <= cb.minX + EPS || sb.minX >= cb.maxX - EPS || sb.maxZ <= cb.minZ + EPS || sb.minZ >= cb.maxZ - EPS) {
    return { outside: [subject.map((p): Vec2XZ => [p[0], p[1]])], inside: null };
  }

  let rem: Vec2XZ[] = subject.map((p): Vec2XZ => [p[0], p[1]]);
  const cn = clipCCW.length;

  for (let i = 0; i < cn; i++) {
    const a = clipCCW[i];
    const b = clipCCW[(i + 1) % cn];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const len = Math.hypot(ex, ez);
    if (len < 1e-7) continue;
    // Inward normal for CCW polygon in (x, z): (-ez, ex)
    const inX = -ez / len;
    const inZ = ex / len;

    const outPart = clipPolygonByHalfPlaneXZ(rem, a[0], a[1], -inX, -inZ);
    if (outPart.length >= 3 && polygonAreaXZ(outPart) >= minPieceArea) {
      outside.push(outPart);
    }

    rem = clipPolygonByHalfPlaneXZ(rem, a[0], a[1], inX, inZ);
    if (rem.length < 3 || polygonAreaXZ(rem) < minPieceArea) {
      // Clip polygon missed `subject` completely -> return original untouched
      return { outside: [subject.map((p): Vec2XZ => [p[0], p[1]])], inside: null };
    }
  }

  return { outside, inside: rem };
}

/**
 * Subtracts a list of convex CCW clip polygons from `subject`, returning all surviving exterior pieces
 * and all removed interior pieces.
 */
export function subtractConvexListFromPolygonXZ(
  subject: ReadonlyArray<Vec2XZ>,
  clipsCCW: ReadonlyArray<ReadonlyArray<Vec2XZ>>,
  minPieceArea = 0.01
): { outside: Vec2XZ[][]; inside: Vec2XZ[][] } {
  let active: Vec2XZ[][] = [subject.map((p): Vec2XZ => [p[0], p[1]])];
  const insideAll: Vec2XZ[][] = [];

  for (let ci = 0; ci < clipsCCW.length; ci++) {
    const clip = clipsCCW[ci];
    if (active.length === 0) break;
    const nextActive: Vec2XZ[][] = [];
    for (let pi = 0; pi < active.length; pi++) {
      const piece = active[pi];
      const res = subtractConvexFromPolygonXZ(piece, clip, minPieceArea);
      for (let oi = 0; oi < res.outside.length; oi++) {
        nextActive.push(res.outside[oi]);
      }
      if (res.inside && res.inside.length >= 3 && polygonAreaXZ(res.inside) >= minPieceArea) {
        insideAll.push(res.inside);
      }
    }
    active = nextActive;
  }

  return { outside: active, inside: insideAll };
}

/**
 * Returns whether two polygons touch (share a vertex or overlapping boundary edge within `tol`).
 */
function polygonsTouchXZ(a: ReadonlyArray<Vec2XZ>, b: ReadonlyArray<Vec2XZ>, tol = 0.08): boolean {
  const ab = polygonBBoxXZ(a);
  const bb = polygonBBoxXZ(b);
  if (ab.maxX + tol < bb.minX || bb.maxX + tol < ab.minX || ab.maxZ + tol < bb.minZ || bb.maxZ + tol < ab.minZ) {
    return false;
  }
  const tolSq = tol * tol;
  for (let i = 0; i < a.length; i++) {
    const px = a[i][0];
    const pz = a[i][1];
    for (let j = 0; j < b.length; j++) {
      const q0 = b[j];
      const q1 = b[(j + 1) % b.length];
      const vx = q1[0] - q0[0];
      const vz = q1[1] - q0[1];
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((px - q0[0]) * vx + (pz - q0[1]) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (q0[0] + vx * t);
      const dz = pz - (q0[1] + vz * t);
      if (dx * dx + dz * dz <= tolSq) return true;
    }
  }
  for (let i = 0; i < b.length; i++) {
    const px = b[i][0];
    const pz = b[i][1];
    for (let j = 0; j < a.length; j++) {
      const q0 = a[j];
      const q1 = a[(j + 1) % a.length];
      const vx = q1[0] - q0[0];
      const vz = q1[1] - q0[1];
      const l2 = vx * vx + vz * vz;
      let t = l2 > 1e-8 ? ((px - q0[0]) * vx + (pz - q0[1]) * vz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = px - (q0[0] + vx * t);
      const dz = pz - (q0[1] + vz * t);
      if (dx * dx + dz * dz <= tolSq) return true;
    }
  }
  return false;
}

/**
 * Groups disjoint convex sub-polygons into connected components so multi-segment clips
 * do not artificially fragment a single connected exterior building wing into tiny slivers.
 */
export function groupConnectedPolygonPiecesXZ(pieces: ReadonlyArray<Vec2XZ[]>, tol = 0.08): Array<{
  area: number;
  pieces: Vec2XZ[][];
}> {
  const n = pieces.length;
  if (n === 0) return [];
  const parent = new Int32Array(n);
  const areas = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    parent[i] = i;
    areas[i] = polygonAreaXZ(pieces[i]);
  }
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (find(i) === find(j)) continue;
      if (polygonsTouchXZ(pieces[i], pieces[j], tol)) {
        parent[find(j)] = find(i);
      }
    }
  }
  const groups = new Map<number, { area: number; pieces: Vec2XZ[][] }>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) {
      g = { area: 0, pieces: [] };
      groups.set(r, g);
    }
    g.area += areas[i];
    g.pieces.push(pieces[i]);
  }
  const out = Array.from(groups.values());
  out.sort((a, b) => b.area - a.area);
  return out;
}

/**
 * Decomposes a potentially concave simple polygon into convex triangles (CCW) so it can be
 * used as exact clip polygons in `subtractConvexListFromPolygonXZ`.
 */
export function polygonToConvexTrianglesCCW(polyX: ReadonlyArray<number>, polyZ: ReadonlyArray<number>, triIndices: ReadonlyArray<number>, dilationM = 0): Vec2XZ[][] {
  const out: Vec2XZ[][] = [];
  for (let t = 0; t < triIndices.length; t += 3) {
    const ia = triIndices[t];
    const ib = triIndices[t + 1];
    const ic = triIndices[t + 2];
    const tri: Vec2XZ[] = [
      [polyX[ia], polyZ[ia]],
      [polyX[ib], polyZ[ib]],
      [polyX[ic], polyZ[ic]],
    ];
    if (polygonAreaXZ(tri) < 1e-4) continue;
    const ccw = ensureCCWXZ(tri);
    if (dilationM > 0) {
      // Exact outward edge-normal miter offset for CCW triangle (clamped to avoid sharp spikes)
      const normals: Vec2XZ[] = [];
      for (let i = 0; i < 3; i++) {
        const a = ccw[i];
        const b = ccw[(i + 1) % 3];
        const ex = b[0] - a[0];
        const ez = b[1] - a[1];
        const l = Math.hypot(ex, ez) || 1;
        normals.push([ez / l, -ex / l]); // outward for CCW in (x, z)
      }
      const dilated: Vec2XZ[] = [];
      for (let i = 0; i < 3; i++) {
        const nPrev = normals[(i + 2) % 3];
        const nCurr = normals[i];
        const mx = nPrev[0] + nCurr[0];
        const mz = nPrev[1] + nCurr[1];
        const mLenSq = mx * mx + mz * mz;
        if (mLenSq > 1e-4) {
          const dot = mx * nCurr[0] + mz * nCurr[1];
          const scale = Math.min(dilationM * 2.5, dilationM / Math.max(0.25, dot));
          dilated.push([ccw[i][0] + mx * scale, ccw[i][1] + mz * scale]);
        } else {
          dilated.push([ccw[i][0] + nCurr[0] * dilationM, ccw[i][1] + nCurr[1] * dilationM]);
        }
      }
      out.push(dilated);
    } else {
      out.push(ccw);
    }
  }
  return out;
}
