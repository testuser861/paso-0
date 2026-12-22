import type { ConformedRoadProfile, RawNonIndexedGeometryData } from './aburraGeometry';
import { sampleTerrainTriangleY, SURFACE_KIND_ASPHALT } from './roadSurfaceIndex';

/**
 * Watertight junction & intersection stitcher for Valle de Aburrá.
 *
 * Solves all four classic procedural road-intersection defects in one cohesive pass:
 * 1. **Full-topology height stitching (E-E, T, and X)**: aligns endpoint-to-endpoint junctions,
 *    side-street T-junctions landing inside through roads, and interior X-crossings onto a single
 *    shared canonical tangent plane (never lowering below terrain) so there are 0.000 m steps.
 * 2. **Coplanar edge matching**: projects every arm's trimmed left/right corner onto the shared
 *    junction plane `(centerY, gx, gz)`, eliminating banking wedges and corner steps on hillsides.
 * 3. **Arm trimming + rounded fan/fillet hubs (zero z-fighting)**: pulls non-border road arms back
 *    to the junction polygon perimeter and replaces overlapping rectangles with a single watertight
 *    plain-asphalt triangle fan with curved curb fillets between consecutive arms.
 * 4. **Shared visual + collision output**: emits both the rendered `RawNonIndexedGeometryData` mesh
 *    and flat `Float32Array` physics triangles consumed verbatim by `TileRoadSurfaceIndex`, plus
 *    circular exclusion zones so sidewalks never slice across intersection aprons.
 */

const JUNCTION_KEY_SCALE = 4; // 0.25 m endpoint quantization
const JUNCTION_BLEND_MAX_M = 10.0;
const JUNCTION_MAX_STEP_M = 1.5;
const JUNCTION_MAX_LIFT_M = 1.35;
const JUNCTION_BORDER_LOCK_M = 1.8;
const JUNCTION_T_DETECT_PAD_M = 1.2;
const JUNCTION_X_LIFT_M = 0.008; // tiny anti-z-fighting lift on flat X-crossing patch
const JUNCTION_BEND_HUB_COS = 0.951; // cos(18 deg) -> deg=2 bends >= 18 deg receive a corner hub
const FILLET_STEPS = 4;
const MAX_TRIM_FRAC = 0.42;
const INTERSECTION_CELL_M = 16.0;
const PLANE_MAX_SLOPE = 0.085; // matches ROAD_MAX_CROSS_SLOPE
const PLANE_MARGIN_M = 0.08;

export interface IntersectionExclusionZone {
  x: number;
  z: number;
  rSq: number;
  y: number;
}

export interface RoadIntersectionResult {
  /** Plain-asphalt watertight intersection hub/apron/fillet geometry ready for rendering. */
  geometry: RawNonIndexedGeometryData | null;
  /** Flat triangle buffer (9 floats per tri: ax,ay,az, bx,by,bz, cx,cy,cz) for exact collision. */
  collisionTris: Float32Array;
  /** Packed byte per collision triangle: bits 0..1 = surface kind, bits 2..4 = roadClass (0..7). */
  collisionMeta: Uint8Array;
  /** Number of collision triangles stored in `collisionTris`. */
  triCount: number;
  /** Circular footprints used to cleanly trim sidewalks around hubs and T/X aprons. */
  exclusionZones: IntersectionExclusionZone[];
  /** Number of endpoint/T/X junctions stitched. */
  stats: {
    eeHubs: number;
    eeCollinearWelds: number;
    tJunctions: number;
    xCrossings: number;
    trimmedArms: number;
    emittedTris: number;
  };
}

interface EndpointRef {
  prof: ConformedRoadProfile;
  isEnd: boolean;
  /** Unit outgoing direction FROM junction along the arm. */
  dirX: number;
  dirZ: number;
  /** Azimuth atan2(dirZ, dirX) in [-PI, PI] for CCW ordering around the hub. */
  angle: number;
  /** True when endpoint lies on a locked tile border and must not be trimmed. */
  lockedBorder: boolean;
}

interface JunctionPlane {
  cx: number;
  cz: number;
  cy: number;
  gx: number;
  gz: number;
}

interface JunctionCluster {
  x: number;
  z: number;
  refs: EndpointRef[];
  roadClass: number;
  plane: JunctionPlane;
}

interface TJunctionMatch {
  sideProf: ConformedRoadProfile;
  isEnd: boolean;
  mainProf: ConformedRoadProfile;
  segIdx: number;
  t: number;
  hitX: number;
  hitZ: number;
  mainY: number;
  mainHalfW: number;
  sideLocked: boolean;
}

interface XCrossingMatch {
  profA: ConformedRoadProfile;
  segA: number;
  tA: number;
  profB: ConformedRoadProfile;
  segB: number;
  tB: number;
  cx: number;
  cz: number;
  targetY: number;
  roadClass: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function isBorderLocked(x: number, z: number, halfTile: number): boolean {
  return Math.abs(x) >= halfTile - JUNCTION_BORDER_LOCK_M || Math.abs(z) >= halfTile - JUNCTION_BORDER_LOCK_M;
}

function endpointKey(x: number, z: number): number {
  const qx = Math.round(x * JUNCTION_KEY_SCALE) + 8192;
  const qz = Math.round(z * JUNCTION_KEY_SCALE) + 8192;
  return qx * 16384 + qz;
}

function evalPlaneY(plane: JunctionPlane, x: number, z: number): number {
  return plane.cy + plane.gx * (x - plane.cx) + plane.gz * (z - plane.cz);
}

function planeNormal(plane: JunctionPlane): [number, number, number] {
  const nx = -plane.gx;
  const ny = 1;
  const nz = -plane.gz;
  const inv = 1 / Math.hypot(nx, ny, nz);
  return [nx * inv, ny * inv, nz * inv];
}

function recomputeNormalsLocal(prof: ConformedRoadProfile): void {
  const { count, xs, ys, zs, lOffX, lOffZ, rOffX, rOffZ, leftYs, rightYs, nxs, nys, nzs } = prof;
  for (let i = 0; i < count; i++) {
    const i0 = i > 0 ? i - 1 : i;
    const i1 = i < count - 1 ? i + 1 : i;
    const fx = xs[i1] - xs[i0];
    const fy = ys[i1] - ys[i0];
    const fz = zs[i1] - zs[i0];
    const rx = rOffX[i] - lOffX[i];
    const ry = rightYs[i] - leftYs[i];
    const rz = rOffZ[i] - lOffZ[i];
    let nx = fy * rz - fz * ry;
    let ny = fz * rx - fx * rz;
    let nz = fx * ry - fy * rx;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-5) {
      nxs[i] = nx / len;
      nys[i] = ny / len;
      nzs[i] = nz / len;
    } else {
      nxs[i] = 0;
      nys[i] = 1;
      nzs[i] = 0;
    }
  }
}

/**
 * Spatial grid storing interior road segments for O(N) T-junction & X-crossing discovery.
 */
interface SegGridEntry {
  prof: ConformedRoadProfile;
  segIdx: number;
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function buildSegGrid(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  cellSizeM = INTERSECTION_CELL_M
): { gridDim: number; half: number; invCell: number; buckets: Array<SegGridEntry[] | null> } {
  const half = tileSizeM * 0.5;
  const invCell = 1 / cellSizeM;
  const gridDim = Math.max(1, Math.ceil(tileSizeM / cellSizeM));
  const buckets: Array<SegGridEntry[] | null> = new Array(gridDim * gridDim).fill(null);

  for (let p = 0; p < profiles.length; p++) {
    const prof = profiles[p];
    if (prof.isBridge || prof.count < 2) continue;
    const { xs, zs, halfW } = prof;
    const pad = halfW + JUNCTION_T_DETECT_PAD_M;
    for (let k = 0; k < prof.count - 1; k++) {
      const ax = xs[k];
      const az = zs[k];
      const bx = xs[k + 1];
      const bz = zs[k + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-4) continue;
      const minX = (ax < bx ? ax : bx) - pad;
      const maxX = (ax > bx ? ax : bx) + pad;
      const minZ = (az < bz ? az : bz) - pad;
      const maxZ = (az > bz ? az : bz) + pad;
      const entry: SegGridEntry = {
        prof,
        segIdx: k,
        ax,
        az,
        vx,
        vz,
        invLenSq: 1 / lenSq,
        minX,
        maxX,
        minZ,
        maxZ,
      };
      const c0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(gridDim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(gridDim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridDim;
        for (let c = c0; c <= c1; c++) {
          const ci = rowOff + c;
          let b = buckets[ci];
          if (!b) {
            b = [];
            buckets[ci] = b;
          }
          b.push(entry);
        }
      }
    }
  }

  return { gridDim, half, invCell, buckets };
}

function collectEndpointClusters(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number
): JunctionCluster[] {
  const halfTile = tileSizeM * 0.5;
  const buckets = new Map<number, EndpointRef[]>();

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    if (prof.isBridge || prof.count < 2) continue;
    const last = prof.count - 1;

    // Start endpoint
    {
      const x = prof.xs[0];
      const z = prof.zs[0];
      const dx = prof.xs[1] - x;
      const dz = prof.zs[1] - z;
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const k = endpointKey(x, z);
      let arr = buckets.get(k);
      if (!arr) {
        arr = [];
        buckets.set(k, arr);
      }
      arr.push({
        prof,
        isEnd: false,
        dirX,
        dirZ,
        angle: Math.atan2(dirZ, dirX),
        lockedBorder: isBorderLocked(x, z, halfTile),
      });
    }

    // End endpoint
    {
      const x = prof.xs[last];
      const z = prof.zs[last];
      const dx = prof.xs[last - 1] - x;
      const dz = prof.zs[last - 1] - z;
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const k = endpointKey(x, z);
      let arr = buckets.get(k);
      if (!arr) {
        arr = [];
        buckets.set(k, arr);
      }
      arr.push({
        prof,
        isEnd: true,
        dirX,
        dirZ,
        angle: Math.atan2(dirZ, dirX),
        lockedBorder: isBorderLocked(x, z, halfTile),
      });
    }
  }

  const clusters: JunctionCluster[] = [];
  buckets.forEach((refs) => {
    if (refs.length < 2) return;
    let minY = Infinity;
    let maxY = -Infinity;
    let sx = 0;
    let sz = 0;
    let bestClass = 7;
    for (let i = 0; i < refs.length; i++) {
      const { prof, isEnd } = refs[i];
      const idx = isEnd ? prof.count - 1 : 0;
      const y = prof.ys[idx];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sx += prof.xs[idx];
      sz += prof.zs[idx];
      if (prof.road.roadClass < bestClass) bestClass = prof.road.roadClass;
    }
    if (maxY - minY > JUNCTION_MAX_STEP_M) return;

    // Sort arms CCW around junction center
    refs.sort((a, b) => a.angle - b.angle);

    clusters.push({
      x: sx / refs.length,
      z: sz / refs.length,
      refs,
      roadClass: Math.max(0, Math.min(7, bestClass)),
      plane: {
        cx: sx / refs.length,
        cz: sz / refs.length,
        cy: maxY,
        gx: 0,
        gz: 0,
      },
    });
  });

  return clusters;
}

/**
 * Estimates a smooth shared junction plane `(cy, gx, gz)` from the incident arms' longitudinal slopes
 * so intersections on Andean hillsides tilt naturally with the terrain while staying 100% coplanar.
 */
function computeSharedJunctionPlane(cluster: JunctionCluster): JunctionPlane {
  const { refs, x: cx, z: cz } = cluster;
  let maxY = -Infinity;
  for (let i = 0; i < refs.length; i++) {
    const { prof, isEnd } = refs[i];
    const idx = isEnd ? prof.count - 1 : 0;
    if (prof.ys[idx] > maxY) maxY = prof.ys[idx];
  }

  // Fit a gentle slope vector (gx, gz) using weighted least squares on outgoing arm longitudinal slopes.
  let a00 = 0.05; // tiny Tikhonov regularization keeps deg=2 collinear junctions well-conditioned
  let a01 = 0;
  let a11 = 0.05;
  let b0 = 0;
  let b1 = 0;

  for (let i = 0; i < refs.length; i++) {
    const { prof, isEnd, dirX, dirZ } = refs[i];
    const count = prof.count;
    const i0 = isEnd ? count - 1 : 0;
    const i1 = isEnd ? Math.max(0, count - 2) : Math.min(count - 1, 1);
    const ds = Math.hypot(prof.xs[i1] - prof.xs[i0], prof.zs[i1] - prof.zs[i0]);
    if (ds < 0.2) continue;
    const slopeAlong = (prof.ys[i1] - prof.ys[i0]) / ds;
    const w = 1 / Math.max(1, prof.road.roadClass + 1);
    a00 += w * dirX * dirX;
    a01 += w * dirX * dirZ;
    a11 += w * dirZ * dirZ;
    b0 += w * dirX * slopeAlong;
    b1 += w * dirZ * slopeAlong;
  }

  const det = a00 * a11 - a01 * a01;
  let gx = 0;
  let gz = 0;
  if (Math.abs(det) > 1e-6) {
    gx = (a11 * b0 - a01 * b1) / det;
    gz = (-a01 * b0 + a00 * b1) / det;
  }

  const mag = Math.hypot(gx, gz);
  if (mag > PLANE_MAX_SLOPE) {
    const s = PLANE_MAX_SLOPE / mag;
    gx *= s;
    gz *= s;
  }

  // Keep locked tile-border endpoints level with deterministic terrain-conformed elevation if present
  const hasLockedBorder = refs.some((r) => r.lockedBorder);
  if (hasLockedBorder) {
    gx = 0;
    gz = 0;
  }

  return { cx, cz, cy: maxY, gx, gz };
}

function findTJunctions(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  clusters: ReadonlyArray<JunctionCluster>,
  segGrid: ReturnType<typeof buildSegGrid>,
  tileSizeM: number
): TJunctionMatch[] {
  const halfTile = tileSizeM * 0.5;
  const endpointKeysInClusters = new Set<number>();
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    for (let j = 0; j < c.refs.length; j++) {
      const r = c.refs[j];
      const idx = r.isEnd ? r.prof.count - 1 : 0;
      endpointKeysInClusters.add(endpointKey(r.prof.xs[idx], r.prof.zs[idx]));
    }
  }

  const matches: TJunctionMatch[] = [];
  const { gridDim, half, invCell, buckets } = segGrid;

  for (let p = 0; p < profiles.length; p++) {
    const sideProf = profiles[p];
    if (sideProf.isBridge || sideProf.count < 2) continue;

    for (let endPass = 0; endPass < 2; endPass++) {
      const isEnd = endPass === 1;
      const idx = isEnd ? sideProf.count - 1 : 0;
      const ax = sideProf.xs[idx];
      const az = sideProf.zs[idx];
      const ay = sideProf.ys[idx];

      // Skip endpoints already belonging to an E-E cluster
      if (endpointKeysInClusters.has(endpointKey(ax, az))) continue;

      const c = Math.max(0, Math.min(gridDim - 1, Math.floor((ax + half) * invCell)));
      const r = Math.max(0, Math.min(gridDim - 1, Math.floor((az + half) * invCell)));
      const bucket = buckets[r * gridDim + c];
      if (!bucket) continue;

      let bestDistSq = Infinity;
      let bestMatch: TJunctionMatch | null = null;

      for (let i = 0; i < bucket.length; i++) {
        const seg = bucket[i];
        const mainProf = seg.prof;
        if (mainProf === sideProf || mainProf.road.osmId === sideProf.road.osmId) continue;

        let t = ((ax - seg.ax) * seg.vx + (az - seg.az) * seg.vz) * seg.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;

        // Exclude true endpoints of mainProf (handled by E-E clustering)
        if ((seg.segIdx === 0 && t < 0.08) || (seg.segIdx === mainProf.count - 2 && t > 0.92)) continue;

        const hx = seg.ax + seg.vx * t;
        const hz = seg.az + seg.vz * t;
        const dx = ax - hx;
        const dz = az - hz;
        const dSq = dx * dx + dz * dz;
        const thresh = Math.max(0.85, mainProf.halfW + 0.35);
        if (dSq > thresh * thresh || dSq >= bestDistSq) continue;

        const mainY = mainProf.ys[seg.segIdx] + (mainProf.ys[seg.segIdx + 1] - mainProf.ys[seg.segIdx]) * t;
        if (Math.abs(ay - mainY) > JUNCTION_MAX_STEP_M) continue;

        bestDistSq = dSq;
        bestMatch = {
          sideProf,
          isEnd,
          mainProf,
          segIdx: seg.segIdx,
          t,
          hitX: hx,
          hitZ: hz,
          mainY,
          mainHalfW: mainProf.halfW,
          sideLocked: isBorderLocked(ax, az, halfTile),
        };
      }

      if (bestMatch) matches.push(bestMatch);
    }
  }

  return matches;
}

function findXCrossings(
  segGrid: ReturnType<typeof buildSegGrid>
): XCrossingMatch[] {
  const matches: XCrossingMatch[] = [];
  const seenPairs = new Set<string>();
  const { buckets } = segGrid;

  for (let bi = 0; bi < buckets.length; bi++) {
    const bucket = buckets[bi];
    if (!bucket || bucket.length < 2) continue;

    for (let i = 0; i < bucket.length; i++) {
      const a = bucket[i];
      for (let j = i + 1; j < bucket.length; j++) {
        const b = bucket[j];
        if (a.prof === b.prof || a.prof.road.osmId === b.prof.road.osmId) continue;
        if (
          a.maxX < b.minX ||
          a.minX > b.maxX ||
          a.maxZ < b.minZ ||
          a.minZ > b.maxZ
        ) {
          continue;
        }

        const denom = a.vx * b.vz - a.vz * b.vx;
        if (Math.abs(denom) < 1e-4) continue;

        const rx = b.ax - a.ax;
        const rz = b.az - a.az;
        const tA = (rx * b.vz - rz * b.vx) / denom;
        const tB = (rx * a.vz - rz * a.vx) / denom;
        if (tA < -0.001 || tA > 1.001 || tB < -0.001 || tB > 1.001) continue;
        const ctA = clamp(tA, 0, 1);
        const ctB = clamp(tB, 0, 1);

        // Avoid duplicating crossings that are really close to true road endpoints
        if (
          (a.segIdx === 0 && ctA < 0.12) ||
          (a.segIdx === a.prof.count - 2 && ctA > 0.88) ||
          (b.segIdx === 0 && ctB < 0.12) ||
          (b.segIdx === b.prof.count - 2 && ctB > 0.88)
        ) {
          continue;
        }

        const yA = a.prof.ys[a.segIdx] + (a.prof.ys[a.segIdx + 1] - a.prof.ys[a.segIdx]) * ctA;
        const yB = b.prof.ys[b.segIdx] + (b.prof.ys[b.segIdx + 1] - b.prof.ys[b.segIdx]) * ctB;
        if (Math.abs(yA - yB) > JUNCTION_MAX_STEP_M) continue;

        const cx = a.ax + a.vx * ctA;
        const cz = a.az + a.vz * ctA;
        const pk = `${Math.min(a.prof.road.osmId, b.prof.road.osmId)}_${Math.max(a.prof.road.osmId, b.prof.road.osmId)}_${Math.round(cx * 0.5)}_${Math.round(cz * 0.5)}`;
        if (seenPairs.has(pk)) continue;
        seenPairs.add(pk);

        matches.push({
          profA: a.prof,
          segA: a.segIdx,
          tA: ctA,
          profB: b.prof,
          segB: b.segIdx,
          tB: ctB,
          cx,
          cz,
          targetY: Math.max(yA, yB),
          roadClass: Math.min(a.prof.road.roadClass, b.prof.road.roadClass),
        });
      }
    }
  }

  return matches;
}

function blendProfileEndpointToY(
  prof: ConformedRoadProfile,
  isEnd: boolean,
  targetY: number,
  flattenBank: boolean,
  plane?: JunctionPlane
): boolean {
  const count = prof.count;
  const last = count - 1;
  const endIdx = isEnd ? last : 0;
  const totalLen = prof.dists[last];
  const blendLen = Math.min(JUNCTION_BLEND_MAX_M, Math.max(0.5, totalLen * 0.42));
  const lift = clamp(targetY - prof.ys[endIdx], 0, JUNCTION_MAX_LIFT_M);
  if (lift <= 0.001 && !flattenBank && !plane) return false;

  const endDist = isEnd ? totalLen : 0;
  for (let k = 0; k < count; k++) {
    const d = isEnd ? endDist - prof.dists[k] : prof.dists[k];
    if (d > blendLen) {
      if (isEnd) continue;
      break;
    }
    const w = smoothstep01(1 - d / blendLen);
    const curBank = 0.5 * (prof.leftYs[k] - prof.rightYs[k]);
    const nextY = prof.ys[k] + lift * w;
    if (plane && flattenBank) {
      const lx = prof.xs[k] + prof.lOffX[k];
      const lz = prof.zs[k] + prof.lOffZ[k];
      const rx = prof.xs[k] + prof.rOffX[k];
      const rz = prof.zs[k] + prof.rOffZ[k];
      const planeC = evalPlaneY(plane, prof.xs[k], prof.zs[k]);
      const planeL = evalPlaneY(plane, lx, lz);
      const planeR = evalPlaneY(plane, rx, rz);
      const targetBank = 0.5 * (planeL - planeR);
      const baseY = k === endIdx ? planeC : nextY;
      const finalBank = curBank + (targetBank - curBank) * w;
      prof.ys[k] = baseY;
      prof.leftYs[k] = baseY + finalBank;
      prof.rightYs[k] = baseY - finalBank;
    } else {
      const nextBank = flattenBank ? curBank * (1 - w) : curBank;
      prof.ys[k] = nextY;
      prof.leftYs[k] = nextY + nextBank;
      prof.rightYs[k] = nextY - nextBank;
    }
  }
  return true;
}

function blendProfileInteriorToY(
  prof: ConformedRoadProfile,
  segIdx: number,
  t: number,
  targetY: number,
  flattenBank: boolean
): boolean {
  const count = prof.count;
  const distHit = prof.dists[segIdx] + (prof.dists[segIdx + 1] - prof.dists[segIdx]) * t;
  const curY = prof.ys[segIdx] + (prof.ys[segIdx + 1] - prof.ys[segIdx]) * t;
  const lift = clamp(targetY - curY, 0, JUNCTION_MAX_LIFT_M);
  if (lift <= 0.001 && !flattenBank) return false;

  const blendLen = Math.min(JUNCTION_BLEND_MAX_M, Math.max(1.5, prof.dists[count - 1] * 0.35));
  for (let k = 0; k < count; k++) {
    const d = Math.abs(prof.dists[k] - distHit);
    if (d > blendLen) continue;
    const w = smoothstep01(1 - d / blendLen);
    const curBank = 0.5 * (prof.leftYs[k] - prof.rightYs[k]);
    const nextY = prof.ys[k] + lift * w;
    const nextBank = flattenBank ? curBank * (1 - w) : curBank;
    prof.ys[k] = nextY;
    prof.leftYs[k] = nextY + nextBank;
    prof.rightYs[k] = nextY - nextBank;
  }
  return true;
}

/**
 * Full-topology height & banking stitcher across endpoint junctions (E-E), T-junctions, and X-crossings.
 * Never lowers road elevations so subsequent terrain grading & anti-clipping passes stay watertight.
 */
export function stitchAllIntersectionHeights(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  tileSizeM: number,
  flattenBank = true
): { eeCount: number; tCount: number; xCount: number } {
  if (profiles.length < 2) return { eeCount: 0, tCount: 0, xCount: 0 };

  const touched = new Set<ConformedRoadProfile>();
  const clusters = collectEndpointClusters(profiles, tileSizeM);
  const segGrid = buildSegGrid(profiles, tileSizeM);

  // 1. Endpoint-to-endpoint junctions with shared tangent planes
  let eeCount = 0;
  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i];
    cluster.plane = computeSharedJunctionPlane(cluster);
    let anyChange = false;
    for (let j = 0; j < cluster.refs.length; j++) {
      const { prof, isEnd } = cluster.refs[j];
      const changed = blendProfileEndpointToY(
        prof,
        isEnd,
        cluster.plane.cy,
        flattenBank,
        cluster.refs.length >= 3 ? cluster.plane : undefined
      );
      if (changed) {
        touched.add(prof);
        anyChange = true;
      }
    }
    if (anyChange) eeCount++;
  }

  // 2. T-junctions (side street endpoint landing on main road interior)
  const tMatches = findTJunctions(profiles, clusters, segGrid, tileSizeM);
  let tCount = 0;
  for (let i = 0; i < tMatches.length; i++) {
    const m = tMatches[i];
    const sideIdx = m.isEnd ? m.sideProf.count - 1 : 0;
    const sideY = m.sideProf.ys[sideIdx];
    const mainY =
      m.mainProf.ys[m.segIdx] + (m.mainProf.ys[m.segIdx + 1] - m.mainProf.ys[m.segIdx]) * m.t;
    const targetY = Math.max(sideY, mainY);
    const c1 = blendProfileEndpointToY(m.sideProf, m.isEnd, targetY, flattenBank);
    const c2 = blendProfileInteriorToY(m.mainProf, m.segIdx, m.t, targetY, flattenBank);
    if (c1) touched.add(m.sideProf);
    if (c2) touched.add(m.mainProf);
    if (c1 || c2) tCount++;
  }

  // 3. X-crossings (interior-to-interior ground road crossings)
  const xMatches = findXCrossings(segGrid);
  let xCount = 0;
  for (let i = 0; i < xMatches.length; i++) {
    const m = xMatches[i];
    const yA = m.profA.ys[m.segA] + (m.profA.ys[m.segA + 1] - m.profA.ys[m.segA]) * m.tA;
    const yB = m.profB.ys[m.segB] + (m.profB.ys[m.segB + 1] - m.profB.ys[m.segB]) * m.tB;
    const targetY = Math.max(yA, yB);
    const c1 = blendProfileInteriorToY(m.profA, m.segA, m.tA, targetY, flattenBank);
    const c2 = blendProfileInteriorToY(m.profB, m.segB, m.tB, targetY, flattenBank);
    if (c1) touched.add(m.profA);
    if (c2) touched.add(m.profB);
    if (c1 || c2) xCount++;
  }

  // Re-sync E-E endpoints to exact shared max height after T/X lifts (without re-flattening curves)
  if (tCount > 0 || xCount > 0) {
    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      let maxY = -Infinity;
      for (let j = 0; j < cluster.refs.length; j++) {
        const { prof, isEnd } = cluster.refs[j];
        const idx = isEnd ? prof.count - 1 : 0;
        if (prof.ys[idx] > maxY) maxY = prof.ys[idx];
      }
      for (let j = 0; j < cluster.refs.length; j++) {
        const { prof, isEnd } = cluster.refs[j];
        const idx = isEnd ? prof.count - 1 : 0;
        const delta = maxY - prof.ys[idx];
        if (delta > 0.001) {
          blendProfileEndpointToY(prof, isEnd, maxY, false);
          touched.add(prof);
        }
      }
    }
  }

  touched.forEach((prof) => recomputeNormalsLocal(prof));
  return { eeCount, tCount, xCount };
}

/**
 * Evaluates a point along a profile polyline at arc distance `s` from its start (`s=0`).
 */
function sampleProfileAtDist(
  prof: ConformedRoadProfile,
  s: number
): { x: number; z: number; y: number; leftY: number; rightY: number; segDirX: number; segDirZ: number; perpX: number; perpZ: number } {
  const { count, dists, xs, zs, ys, leftYs, rightYs } = prof;
  const clampedS = clamp(s, 0, dists[count - 1]);
  let k = 0;
  while (k < count - 2 && dists[k + 1] < clampedS) k++;
  const d0 = dists[k];
  const d1 = dists[k + 1];
  const span = d1 - d0;
  const t = span > 1e-5 ? clamp((clampedS - d0) / span, 0, 1) : 0;
  const dx = xs[k + 1] - xs[k];
  const dz = zs[k + 1] - zs[k];
  const len = Math.hypot(dx, dz) || 1;
  const segDirX = dx / len;
  const segDirZ = dz / len;
  return {
    x: xs[k] + dx * t,
    z: zs[k] + dz * t,
    y: ys[k] + (ys[k + 1] - ys[k]) * t,
    leftY: leftYs[k] + (leftYs[k + 1] - leftYs[k]) * t,
    rightY: rightYs[k] + (rightYs[k + 1] - rightYs[k]) * t,
    segDirX,
    segDirZ,
    perpX: -segDirZ,
    perpZ: segDirX,
  };
}

/**
 * Trims a road profile's start or end strictly along its centerline by `trimDist` meters,
 * preserving array invariants, UV distances, and assigning exact corner positions `(Lx, Lz, Rx, Rz)`
 * onto the shared junction plane with zero seam or overlap.
 */
function trimProfileEndpoint(
  prof: ConformedRoadProfile,
  isEnd: boolean,
  trimDist: number,
  plane: JunctionPlane
): {
  lx: number; ly: number; lz: number;
  rx: number; ry: number; rz: number;
  cx: number; cy: number; cz: number;
} | null {
  const { count, dists, xs, zs, ys, lOffX, lOffZ, rOffX, rOffZ, perpX, perpZ, leftYs, rightYs } = prof;
  if (count < 2) return null;
  const totalLen = dists[count - 1];
  const safeTrim = Math.min(trimDist, totalLen * MAX_TRIM_FRAC);
  if (safeTrim < 0.15) return null;

  const targetDist = isEnd ? totalLen - safeTrim : safeTrim;
  const sp = sampleProfileAtDist(prof, targetDist);

  // Align the new trimmed station perpendicular to its local tangent (no miter overshoot at hub seam!)
  const pX = sp.perpX;
  const pZ = sp.perpZ;
  const lx = sp.x + pX * prof.halfW;
  const lz = sp.z + pZ * prof.halfW;
  const rx = sp.x - pX * prof.halfW;
  const rz = sp.z - pZ * prof.halfW;
  const ly = evalPlaneY(plane, lx, lz);
  const ry = evalPlaneY(plane, rx, rz);
  const cy = 0.5 * (ly + ry);

  if (!isEnd) {
    // Keep stations with dists[k] > targetDist + 0.08
    let firstKeep = 1;
    while (firstKeep < count - 1 && dists[firstKeep] <= targetDist + 0.08) firstKeep++;
    const newCount = 1 + (count - firstKeep);
    if (newCount < 2) return null;

    const nxs = new Float32Array(newCount);
    const nzs = new Float32Array(newCount);
    const nys = new Float32Array(newCount);
    const nLOX = new Float32Array(newCount);
    const nLOZ = new Float32Array(newCount);
    const nROX = new Float32Array(newCount);
    const nROZ = new Float32Array(newCount);
    const nPX = new Float32Array(newCount);
    const nPZ = new Float32Array(newCount);
    const nLY = new Float32Array(newCount);
    const nRY = new Float32Array(newCount);
    const nD = new Float32Array(newCount);
    const nnX = new Float32Array(newCount);
    const nnY = new Float32Array(newCount);
    const nnZ = new Float32Array(newCount);

    nxs[0] = sp.x; nzs[0] = sp.z; nys[0] = cy;
    nLOX[0] = pX * prof.halfW; nLOZ[0] = pZ * prof.halfW;
    nROX[0] = -pX * prof.halfW; nROZ[0] = -pZ * prof.halfW;
    nPX[0] = pX; nPZ[0] = pZ;
    nLY[0] = ly; nRY[0] = ry; nD[0] = targetDist;

    for (let i = 1; i < newCount; i++) {
      const src = firstKeep + (i - 1);
      nxs[i] = xs[src]; nzs[i] = zs[src]; nys[i] = ys[src];
      nLOX[i] = lOffX[src]; nLOZ[i] = lOffZ[src];
      nROX[i] = rOffX[src]; nROZ[i] = rOffZ[src];
      nPX[i] = perpX[src]; nPZ[i] = perpZ[src];
      nLY[i] = leftYs[src]; nRY[i] = rightYs[src]; nD[i] = dists[src];
    }

    prof.count = newCount;
    prof.xs = nxs; prof.zs = nzs; prof.ys = nys;
    prof.lOffX = nLOX; prof.lOffZ = nLOZ;
    prof.rOffX = nROX; prof.rOffZ = nROZ;
    prof.perpX = nPX; prof.perpZ = nPZ;
    prof.leftYs = nLY; prof.rightYs = nRY;
    prof.dists = nD;
    prof.nxs = nnX; prof.nys = nnY; prof.nzs = nnZ;
  } else {
    let lastKeep = count - 2;
    while (lastKeep > 0 && dists[lastKeep] >= targetDist - 0.08) lastKeep--;
    const newCount = lastKeep + 2;
    if (newCount < 2) return null;

    const nxs = new Float32Array(newCount);
    const nzs = new Float32Array(newCount);
    const nys = new Float32Array(newCount);
    const nLOX = new Float32Array(newCount);
    const nLOZ = new Float32Array(newCount);
    const nROX = new Float32Array(newCount);
    const nROZ = new Float32Array(newCount);
    const nPX = new Float32Array(newCount);
    const nPZ = new Float32Array(newCount);
    const nLY = new Float32Array(newCount);
    const nRY = new Float32Array(newCount);
    const nD = new Float32Array(newCount);
    const nnX = new Float32Array(newCount);
    const nnY = new Float32Array(newCount);
    const nnZ = new Float32Array(newCount);

    for (let i = 0; i <= lastKeep; i++) {
      nxs[i] = xs[i]; nzs[i] = zs[i]; nys[i] = ys[i];
      nLOX[i] = lOffX[i]; nLOZ[i] = lOffZ[i];
      nROX[i] = rOffX[i]; nROZ[i] = rOffZ[i];
      nPX[i] = perpX[i]; nPZ[i] = perpZ[i];
      nLY[i] = leftYs[i]; nRY[i] = rightYs[i]; nD[i] = dists[i];
    }

    const e = newCount - 1;
    nxs[e] = sp.x; nzs[e] = sp.z; nys[e] = cy;
    nLOX[e] = pX * prof.halfW; nLOZ[e] = pZ * prof.halfW;
    nROX[e] = -pX * prof.halfW; nROZ[e] = -pZ * prof.halfW;
    nPX[e] = pX; nPZ[e] = pZ;
    nLY[e] = ly; nRY[e] = ry; nD[e] = targetDist;

    prof.count = newCount;
    prof.xs = nxs; prof.zs = nzs; prof.ys = nys;
    prof.lOffX = nLOX; prof.lOffZ = nLOZ;
    prof.rOffX = nROX; prof.rOffZ = nROZ;
    prof.perpX = nPX; prof.perpZ = nPZ;
    prof.leftYs = nLY; prof.rightYs = nRY;
    prof.dists = nD;
    prof.nxs = nnX; prof.nys = nnY; prof.nzs = nnZ;
  }

  recomputeNormalsLocal(prof);
  return { lx, ly, lz, rx, ry, rz, cx: sp.x, cy, cz: sp.z };
}

/**
 * Dynamic flat accumulator emitting both rendering geometry (plain asphalt UVs, smooth upward normals)
 * and exact physics collision triangles in lockstep.
 */
class IntersectionTriBuilder {
  private readonly pos: number[] = [];
  private readonly nrm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];
  private readonly meta: number[] = [];

  pushTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    roadClass: number,
    tint: number
  ): boolean {
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz) ||
      !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)
    ) {
      return false;
    }
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const crossX = e1y * e2z - e1z * e2y;
    const crossY = e1z * e2x - e1x * e2z;
    const crossZ = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(crossX, crossY, crossZ);
    if (area2 < 2e-4) return false;

    // Enforce strict upward (+Y) CCW winding matching Three.js front-face culling
    let p1x = bx, p1y = by, p1z = bz;
    let p2x = cx, p2y = cy, p2z = cz;
    if (crossY < 0) {
      p1x = cx; p1y = cy; p1z = cz;
      p2x = bx; p2y = by; p2z = bz;
    }

    this.pos.push(ax, ay, az, p1x, p1y, p1z, p2x, p2y, p2z);
    this.nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    // World-space tiling UVs (10 m asphalt grain) so seams never stretch or show fake stripes
    this.uv.push(ax * 0.1, az * 0.1, p1x * 0.1, p1z * 0.1, p2x * 0.1, p2z * 0.1);
    this.col.push(tint, tint, tint, tint, tint, tint, tint, tint, tint);
    this.meta.push((SURFACE_KIND_ASPHALT & 3) | ((Math.max(0, Math.min(7, roadClass)) & 7) << 2));
    return true;
  }

  get triCount(): number {
    return this.meta.length;
  }

  finalize(): {
    geometry: RawNonIndexedGeometryData | null;
    collisionTris: Float32Array;
    collisionMeta: Uint8Array;
    triCount: number;
  } {
    const triCount = this.meta.length;
    if (triCount === 0) {
      return {
        geometry: null,
        collisionTris: new Float32Array(0),
        collisionMeta: new Uint8Array(0),
        triCount: 0,
      };
    }
    const positions = new Float32Array(this.pos);
    return {
      geometry: {
        positions,
        normals: new Float32Array(this.nrm),
        uvs: new Float32Array(this.uv),
        colors: new Float32Array(this.col),
      },
      collisionTris: positions,
      collisionMeta: new Uint8Array(this.meta),
      triCount,
    };
  }
}

/**
 * Ensures the intersection plane at `(x, z)` never dips below the exact graded terrain triangle
 * underneath any corner of a hub or apron patch.
 */
function liftPlaneAboveTerrain(
  plane: JunctionPlane,
  ptsXZ: ReadonlyArray<[number, number]>,
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number
): void {
  let maxDeficit = 0;
  for (let i = 0; i < ptsXZ.length; i++) {
    const [px, pz] = ptsXZ[i];
    const ty = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, px, pz);
    const py = evalPlaneY(plane, px, pz);
    const deficit = ty + PLANE_MARGIN_M - py;
    if (deficit > maxDeficit) maxDeficit = deficit;
  }
  if (maxDeficit > 0) {
    plane.cy += maxDeficit;
  }
}

/**
 * Builds watertight trimmed intersection hubs, curved curb corner fillets, T-junction flared
 * bell-mouth aprons, and X-crossing patches after terrain grading and anti-clipping passes.
 *
 * Modifies non-border endpoint profiles in-place so road ribbons stop cleanly at each hub perimeter
 * (eliminating coplanar z-fighting and crossed lane markings).
 */
export function buildRoadIntersections(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  srcN: number,
  tileSizeM: number,
  spacingM: number
): RoadIntersectionResult {
  const builder = new IntersectionTriBuilder();
  const exclusionZones: IntersectionExclusionZone[] = [];
  const stats = {
    eeHubs: 0,
    eeCollinearWelds: 0,
    tJunctions: 0,
    xCrossings: 0,
    trimmedArms: 0,
    emittedTris: 0,
  };

  if (profiles.length < 2) {
    return {
      ...builder.finalize(),
      exclusionZones,
      stats,
    };
  }

  const clusters = collectEndpointClusters(profiles, tileSizeM);

  // --- 1. Endpoint-to-Endpoint Junction Hubs (deg >= 3 OR deg === 2 corner bend >= 18 deg) ---
  for (let ci = 0; ci < clusters.length; ci++) {
    const cluster = clusters[ci];
    const { refs } = cluster;
    const isLocked = refs.some((r) => r.lockedBorder);

    if (refs.length === 2) {
      const dot = refs[0].dirX * refs[1].dirX + refs[0].dirZ * refs[1].dirZ;
      // Collinear split (angle between outgoing directions ~180°, i.e. dot ~ -1)
      if (dot < -JUNCTION_BEND_HUB_COS) {
        stats.eeCollinearWelds++;
        // Guarantee exact matching Y/bank on collinear tile-split joins
        const i0 = refs[0].isEnd ? refs[0].prof.count - 1 : 0;
        const i1 = refs[1].isEnd ? refs[1].prof.count - 1 : 0;
        const maxY = Math.max(refs[0].prof.ys[i0], refs[1].prof.ys[i1]);
        const avgBank =
          0.5 *
          ((refs[0].prof.leftYs[i0] - refs[0].prof.rightYs[i0]) * (refs[0].isEnd ? -1 : 1) +
            (refs[1].prof.leftYs[i1] - refs[1].prof.rightYs[i1]) * (refs[1].isEnd ? 1 : -1));
        for (let j = 0; j < 2; j++) {
          const ref = refs[j];
          const idx = ref.isEnd ? ref.prof.count - 1 : 0;
          const bSign = ref.isEnd ? -1 : 1;
          const finalBank = Math.abs(refs[0].prof.halfW - refs[1].prof.halfW) < 0.25 ? avgBank * 0.5 * bSign : 0;
          ref.prof.ys[idx] = maxY;
          ref.prof.leftYs[idx] = maxY + finalBank;
          ref.prof.rightYs[idx] = maxY - finalBank;
          recomputeNormalsLocal(ref.prof);
        }
        continue;
      }
    }

    // Do not trim locked tile-border endpoints; still guarantee flush plane heights
    if (isLocked) {
      stats.eeCollinearWelds++;
      continue;
    }

    // Compute exact shared plane for this junction
    const plane = computeSharedJunctionPlane(cluster);
    cluster.plane = plane;

    // Determine exact setback distance per arm so adjacent arm outer edges never overlap
    let maxArmHalfW = 1.5;
    for (let i = 0; i < refs.length; i++) {
      if (refs[i].prof.halfW > maxArmHalfW) maxArmHalfW = refs[i].prof.halfW;
    }

    const trimDists = new Float32Array(refs.length);
    for (let i = 0; i < refs.length; i++) {
      const a = refs[i];
      const maxAllow = a.prof.dists[a.prof.count - 1] * MAX_TRIM_FRAC;
      let required = Math.max(1.0, maxArmHalfW * 0.55);

      for (let j = 0; j < refs.length; j++) {
        if (i === j) continue;
        const b = refs[j];
        const dot = clamp(a.dirX * b.dirX + a.dirZ * b.dirZ, -1, 1);
        const cross = Math.abs(a.dirX * b.dirZ - a.dirZ * b.dirX);
        if (cross < 0.14) {
          // Nearly parallel or opposite arms
          if (dot > 0.5) {
            required = Math.max(required, b.prof.halfW + 1.2);
          }
          continue;
        }
        // Distance along arm A where outer edge of arm B intersects outer edge of arm A
        // d_i >= (w_b + w_a * |cos θ|) / sin θ
        const sinT = cross;
        const cosAbs = Math.abs(dot);
        const rawSetback = (b.prof.halfW + a.prof.halfW * cosAbs) / Math.max(0.38, sinT);
        const capped = Math.min(rawSetback, maxArmHalfW * 2.15 + 1.5);
        if (capped > required) required = capped;
      }

      trimDists[i] = Math.min(required, maxAllow);
    }

    // Collect perimeter corners around the hub in CCW order
    interface HubArmEdge {
      ref: EndpointRef;
      // Viewing outward from junction center: right side is at angle -PI/2, left side at +PI/2
      rightX: number;
      rightZ: number;
      leftX: number;
      leftZ: number;
      dirX: number;
      dirZ: number;
      angle: number;
      hasTrim: boolean;
    }

    const armEdges: HubArmEdge[] = [];
    const planeSamplePts: Array<[number, number]> = [[cluster.x, cluster.z]];

    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const trimmed = trimProfileEndpoint(ref.prof, ref.isEnd, trimDists[i], plane);
      if (!trimmed) {
        // Fallback for ultra-short stub: read raw endpoint directly
        const idx = ref.isEnd ? ref.prof.count - 1 : 0;
        const px = -ref.dirZ;
        const pz = ref.dirX;
        const hw = ref.prof.halfW;
        const rX = ref.prof.xs[idx] - px * hw;
        const rZ = ref.prof.zs[idx] - pz * hw;
        const lX = ref.prof.xs[idx] + px * hw;
        const lZ = ref.prof.zs[idx] + pz * hw;
        planeSamplePts.push([rX, rZ], [lX, lZ]);
        armEdges.push({
          ref,
          rightX: rX,
          rightZ: rZ,
          leftX: lX,
          leftZ: lZ,
          dirX: ref.dirX,
          dirZ: ref.dirZ,
          angle: ref.angle,
          hasTrim: false,
        });
        continue;
      }
      stats.trimmedArms++;
      // Map profile left/right to outward-facing right/left around the junction center!
      // For isEnd=false, profile forward == outward dir, so prof.left == outward left (+perp).
      // For isEnd=true, profile forward == -outward dir, so prof.left == outward right (-perp).
      const outLeftX = ref.isEnd ? trimmed.rx : trimmed.lx;
      const outLeftZ = ref.isEnd ? trimmed.rz : trimmed.lz;
      const outRightX = ref.isEnd ? trimmed.lx : trimmed.rx;
      const outRightZ = ref.isEnd ? trimmed.lz : trimmed.rz;
      planeSamplePts.push([outRightX, outRightZ], [outLeftX, outLeftZ]);
      armEdges.push({
        ref,
        rightX: outRightX,
        rightZ: outRightZ,
        leftX: outLeftX,
        leftZ: outLeftZ,
        dirX: ref.dirX,
        dirZ: ref.dirZ,
        angle: ref.angle,
        hasTrim: true,
      });
    }

    if (armEdges.length < 2) continue;

    // Build closed CCW perimeter ring around the hub with smooth quadratic corner fillets
    const ringPts: Array<[number, number]> = [];
    for (let i = 0; i < armEdges.length; i++) {
      const cur = armEdges[i];
      const next = armEdges[(i + 1) % armEdges.length];

      // Traverse straight across arm's roadway opening (outward-right -> outward-left)
      ringPts.push([cur.rightX, cur.rightZ]);
      ringPts.push([cur.leftX, cur.leftZ]);

      // Connect cur.left edge to next.right edge with a smooth curb fillet curve
      const ex = next.rightX - cur.leftX;
      const ez = next.rightZ - cur.leftZ;
      const gapLen = Math.hypot(ex, ez);
      if (gapLen < 0.25) continue;

      // Intersection of the two inward-directed edge lines forms the natural quadratic control point
      const d1x = -cur.dirX;
      const d1z = -cur.dirZ;
      const d2x = -next.dirX;
      const d2z = -next.dirZ;
      const det = d1x * d2z - d1z * d2x;

      let ctrlX = 0.5 * (cur.leftX + next.rightX);
      let ctrlZ = 0.5 * (cur.leftZ + next.rightZ);
      let useFillet = gapLen > 1.2;

      if (Math.abs(det) > 0.15) {
        const rx = next.rightX - cur.leftX;
        const rz = next.rightZ - cur.leftZ;
        const t = (rx * d2z - rz * d2x) / det;
        if (t > -0.5 && t < maxArmHalfW * 2.5) {
          const ix = cur.leftX + d1x * t;
          const iz = cur.leftZ + d1z * t;
          if (Math.hypot(ix - cluster.x, iz - cluster.z) <= maxArmHalfW * 2.8 + 2.0) {
            // Pull control point slightly toward the junction center for crisp rounded corners
            ctrlX = ix * 0.8 + cluster.x * 0.2;
            ctrlZ = iz * 0.8 + cluster.z * 0.2;
            useFillet = true;
          }
        }
      }

      if (useFillet) {
        for (let s = 1; s < FILLET_STEPS; s++) {
          const u = s / FILLET_STEPS;
          const mu = 1 - u;
          ringPts.push([
            mu * mu * cur.leftX + 2 * mu * u * ctrlX + u * u * next.rightX,
            mu * mu * cur.leftZ + 2 * mu * u * ctrlZ + u * u * next.rightZ,
          ]);
        }
      }
    }

    // Ensure hub plane never dips beneath terrain anywhere inside the apron OR curved fillets
    const prevCy = plane.cy;
    for (let i = 0; i < ringPts.length; i++) {
      planeSamplePts.push(ringPts[i]);
    }
    liftPlaneAboveTerrain(plane, planeSamplePts, rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM);
    const extraLift = plane.cy - prevCy;
    if (extraLift > 0.001) {
      // Smoothly blend plane lift into each trimmed arm so the seam remains 0.000 m with zero kink
      for (let i = 0; i < armEdges.length; i++) {
        const ref = armEdges[i].ref;
        const cnt = ref.prof.count;
        const endDist = ref.isEnd ? ref.prof.dists[cnt - 1] : ref.prof.dists[0];
        const ramp = Math.min(6.0, Math.max(0.5, (ref.prof.dists[cnt - 1] - ref.prof.dists[0]) * 0.5));
        for (let k = 0; k < cnt; k++) {
          const d = Math.abs(ref.prof.dists[k] - endDist);
          if (d >= ramp) continue;
          const w = smoothstep01(1 - d / ramp);
          const dl = extraLift * w;
          ref.prof.ys[k] += dl;
          ref.prof.leftYs[k] += dl;
          ref.prof.rightYs[k] += dl;
        }
        recomputeNormalsLocal(ref.prof);
      }
    }

    // Emit watertight triangle fan from junction center on the exact shared plane
    const [nx, ny, nz] = planeNormal(plane);
    const tint = cluster.roadClass <= 1 ? 0.94 : cluster.roadClass === 5 ? 1.16 : 1.0;
    const centerY = evalPlaneY(plane, cluster.x, cluster.z);
    let maxR = 0;

    for (let i = 0; i < ringPts.length; i++) {
      const a = ringPts[i];
      const b = ringPts[(i + 1) % ringPts.length];
      const ra = Math.hypot(a[0] - cluster.x, a[1] - cluster.z);
      if (ra > maxR) maxR = ra;
      builder.pushTri(
        cluster.x, centerY, cluster.z,
        a[0], evalPlaneY(plane, a[0], a[1]), a[1],
        b[0], evalPlaneY(plane, b[0], b[1]), b[1],
        nx, ny, nz,
        cluster.roadClass,
        tint
      );
    }

    if (maxR > 0.5) {
      exclusionZones.push({
        x: cluster.x,
        z: cluster.z,
        rSq: (maxR + 0.35) * (maxR + 0.35),
        y: centerY,
      });
    }
    stats.eeHubs++;
  }

  // --- 2. T-Junction Flared Bell-Mouth Aprons (rebuild segGrid after E-E arm trimming!) ---
  const postHubSegGrid = buildSegGrid(profiles, tileSizeM);
  const tMatches = findTJunctions(profiles, clusters, postHubSegGrid, tileSizeM);
  for (let i = 0; i < tMatches.length; i++) {
    const m = tMatches[i];
    if (m.sideLocked) continue;

    // Direction of main road at hit point (guard bounds in case profile was shortened)
    const mIdx = m.segIdx;
    if (mIdx < 0 || mIdx + 1 >= m.mainProf.count || m.sideProf.count < 2) continue;
    const mdx = m.mainProf.xs[mIdx + 1] - m.mainProf.xs[mIdx];
    const mdz = m.mainProf.zs[mIdx + 1] - m.mainProf.zs[mIdx];
    const mLen = Math.hypot(mdx, mdz) || 1;
    const muX = mdx / mLen;
    const muZ = mdz / mLen;

    // Tangent vector along side street going INTO the main road
    const sCount = m.sideProf.count;
    const eIdx = m.isEnd ? sCount - 1 : 0;
    const pIdx = m.isEnd ? sCount - 2 : 1;
    const sdx = m.sideProf.xs[pIdx] - m.sideProf.xs[eIdx]; // outgoing AWAY from junction
    const sdz = m.sideProf.zs[pIdx] - m.sideProf.zs[eIdx];
    const sLen = Math.hypot(sdx, sdz) || 1;
    const outX = sdx / sLen;
    const outZ = sdz / sLen;

    // Determine which side of main road the side street enters from
    const mPerpX = -muZ;
    const mPerpZ = muX;
    const sideSign = outX * mPerpX + outZ * mPerpZ >= 0 ? 1 : -1;
    const curbPerpX = mPerpX * sideSign;
    const curbPerpZ = mPerpZ * sideSign;

    // Local plane matches main road surface exactly at the T-junction hit point
    const mainSegSlope =
      (m.mainProf.ys[mIdx + 1] - m.mainProf.ys[mIdx]) / Math.max(0.2, mLen);
    const mainBank =
      (m.mainProf.leftYs[mIdx] - m.mainProf.rightYs[mIdx]) /
      Math.max(1.0, m.mainProf.halfW * 2);
    const mainYAtHit =
      m.mainProf.ys[mIdx] + (m.mainProf.ys[mIdx + 1] - m.mainProf.ys[mIdx]) * m.t;

    const plane: JunctionPlane = {
      cx: m.hitX,
      cz: m.hitZ,
      cy: mainYAtHit + 0.004,
      gx: clamp(muX * mainSegSlope + mPerpX * mainBank, -PLANE_MAX_SLOPE, PLANE_MAX_SLOPE),
      gz: clamp(muZ * mainSegSlope + mPerpZ * mainBank, -PLANE_MAX_SLOPE, PLANE_MAX_SLOPE),
    };

    const flareM = clamp(m.sideProf.halfW * 0.85, 1.4, 3.6);
    const curbTrim = m.mainHalfW * 0.92 + flareM * 0.45;
    const trimmed = trimProfileEndpoint(m.sideProf, m.isEnd, curbTrim, plane);
    if (!trimmed) continue;

    // Anchor two curb vertices right along the main road's edge (with flared bell-mouth width!)
    const sideWAlongMain = m.sideProf.halfW + flareM;
    const curbCenterX = m.hitX + curbPerpX * (m.mainHalfW * 0.88);
    const curbCenterZ = m.hitZ + curbPerpZ * (m.mainHalfW * 0.88);

    const cNegX = curbCenterX - muX * sideWAlongMain;
    const cNegZ = curbCenterZ - muZ * sideWAlongMain;
    const cPosX = curbCenterX + muX * sideWAlongMain;
    const cPosZ = curbCenterZ + muZ * sideWAlongMain;

    // Match left/right side street edges to nearest curb corner so apron never twists
    const d1 = Math.hypot(trimmed.lx - cNegX, trimmed.lz - cNegZ) + Math.hypot(trimmed.rx - cPosX, trimmed.rz - cPosZ);
    const d2 = Math.hypot(trimmed.lx - cPosX, trimmed.lz - cPosZ) + Math.hypot(trimmed.rx - cNegX, trimmed.rz - cNegZ);
    const sAX = d1 <= d2 ? trimmed.lx : trimmed.rx;
    const sAZ = d1 <= d2 ? trimmed.lz : trimmed.rz;
    const sBX = d1 <= d2 ? trimmed.rx : trimmed.lx;
    const sBZ = d1 <= d2 ? trimmed.rz : trimmed.lz;

    // Ensure flared bell-mouth apron clears terrain at all 4 corners + midpoint
    const prevTCy = plane.cy;
    liftPlaneAboveTerrain(
      plane,
      [
        [sAX, sAZ],
        [sBX, sBZ],
        [cNegX, cNegZ],
        [cPosX, cPosZ],
        [curbCenterX, curbCenterZ],
      ],
      rawHeightsY,
      gradedHeightsY,
      srcN,
      tileSizeM,
      spacingM
    );
    const extraTLift = plane.cy - prevTCy;
    if (extraTLift > 0.001) {
      const cnt = m.sideProf.count;
      const endDist = m.isEnd ? m.sideProf.dists[cnt - 1] : m.sideProf.dists[0];
      const ramp = Math.min(6.0, Math.max(0.5, (m.sideProf.dists[cnt - 1] - m.sideProf.dists[0]) * 0.5));
      for (let k = 0; k < cnt; k++) {
        const d = Math.abs(m.sideProf.dists[k] - endDist);
        if (d >= ramp) continue;
        const dl = extraTLift * smoothstep01(1 - d / ramp);
        m.sideProf.ys[k] += dl;
        m.sideProf.leftYs[k] += dl;
        m.sideProf.rightYs[k] += dl;
      }
      recomputeNormalsLocal(m.sideProf);
    }

    const [nx, ny, nz] = planeNormal(plane);
    const cls = Math.min(m.mainProf.road.roadClass, m.sideProf.road.roadClass);
    const tint = cls <= 1 ? 0.94 : cls === 5 ? 1.16 : 1.0;

    // Slightly extend apron center onto main deck for zero-crack contact (still +0.004 m anti-z-fight!)
    const ySA = evalPlaneY(plane, sAX, sAZ);
    const ySB = evalPlaneY(plane, sBX, sBZ);
    const yCN = evalPlaneY(plane, cNegX, cNegZ);
    const yCP = evalPlaneY(plane, cPosX, cPosZ);

    // Emit flared bell-mouth trapezoid (two crisp upward triangles)
    const ok1 = builder.pushTri(sAX, ySA, sAZ, cNegX, yCN, cNegZ, cPosX, yCP, cPosZ, nx, ny, nz, cls, tint);
    const ok2 = builder.pushTri(sAX, ySA, sAZ, cPosX, yCP, cPosZ, sBX, ySB, sBZ, nx, ny, nz, cls, tint);

    if (ok1 || ok2) {
      const midX = 0.5 * (curbCenterX + trimmed.cx);
      const midZ = 0.5 * (curbCenterZ + trimmed.cz);
      const rad = Math.max(m.sideProf.halfW + flareM * 0.6, m.mainHalfW * 0.9);
      exclusionZones.push({
        x: midX,
        z: midZ,
        rSq: rad * rad,
        y: evalPlaneY(plane, midX, midZ),
      });
      stats.tJunctions++;
    }
  }

  // --- 3. Interior X-Crossing Plain-Asphalt Patches (rebuild segGrid after T trimming!) ---
  const postTSegGrid = buildSegGrid(profiles, tileSizeM);
  const xMatches = findXCrossings(postTSegGrid);
  for (let i = 0; i < xMatches.length; i++) {
    const m = xMatches[i];
    if (m.segA + 1 >= m.profA.count || m.segB + 1 >= m.profB.count) continue;
    const ax = m.profA.xs[m.segA + 1] - m.profA.xs[m.segA];
    const az = m.profA.zs[m.segA + 1] - m.profA.zs[m.segA];
    const aLen = Math.hypot(ax, az) || 1;
    const uaX = ax / aLen;
    const uaZ = az / aLen;

    const bx = m.profB.xs[m.segB + 1] - m.profB.xs[m.segB];
    const bz = m.profB.zs[m.segB + 1] - m.profB.zs[m.segB];
    const bLen = Math.hypot(bx, bz) || 1;
    const ubX = bx / bLen;
    const ubZ = bz / bLen;

    const yA = m.profA.ys[m.segA] + (m.profA.ys[m.segA + 1] - m.profA.ys[m.segA]) * m.tA;
    const yB = m.profB.ys[m.segB] + (m.profB.ys[m.segB + 1] - m.profB.ys[m.segB]) * m.tB;
    let centerY = Math.max(yA, yB) + JUNCTION_X_LIFT_M;

    const hwA = m.profA.halfW * 1.02;
    const hwB = m.profB.halfW * 1.02;
    const det = uaX * ubZ - uaZ * ubX;
    if (Math.abs(det) < 0.2) continue;

    // 4 exact parallelogram corners covering the intersection diamond of road A x road B
    const pAx = -uaZ;
    const pAz = uaX;
    const pBx = -ubZ;
    const pBz = ubX;

    // Corner at (sA * hwA along perpA) AND (sB * hwB along perpB)
    const invDet = 1 / det;
    const corners: Array<[number, number]> = [];
    for (const [sA, sB] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const rhsX = pBx * (sB * hwB) - pAx * (sA * hwA);
      const rhsZ = pBz * (sB * hwB) - pAz * (sA * hwA);
      const ta = (rhsX * ubZ - rhsZ * ubX) * invDet;
      corners.push([m.cx + uaX * ta + pAx * (sA * hwA), m.cz + uaZ * ta + pAz * (sA * hwA)]);
    }

    // Ensure X-crossing diamond clears terrain at all 4 corners + center
    for (const [cxp, czp] of corners) {
      const ty = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, srcN, tileSizeM, spacingM, cxp, czp);
      if (ty + PLANE_MARGIN_M > centerY) centerY = ty + PLANE_MARGIN_M;
    }

    const tint = m.roadClass <= 1 ? 0.94 : m.roadClass === 5 ? 1.16 : 1.0;
    const ok1 = builder.pushTri(
      corners[0][0], centerY, corners[0][1],
      corners[1][0], centerY, corners[1][1],
      corners[2][0], centerY, corners[2][1],
      0, 1, 0,
      m.roadClass,
      tint
    );
    const ok2 = builder.pushTri(
      corners[0][0], centerY, corners[0][1],
      corners[2][0], centerY, corners[2][1],
      corners[3][0], centerY, corners[3][1],
      0, 1, 0,
      m.roadClass,
      tint
    );
    if (ok1 || ok2) {
      const rMax = Math.max(
        Math.hypot(corners[0][0] - m.cx, corners[0][1] - m.cz),
        Math.hypot(corners[1][0] - m.cx, corners[1][1] - m.cz)
      );
      exclusionZones.push({ x: m.cx, z: m.cz, rSq: rMax * rMax, y: centerY });
      stats.xCrossings++;
    }
  }

  const finalized = builder.finalize();
  stats.emittedTris = finalized.triCount;
  return {
    ...finalized,
    exclusionZones,
    stats,
  };
}
