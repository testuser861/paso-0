import {
  ABURRA_LAMP_VARIANT_SPECS,
  type AburraLampVariantSpec,
} from '../world/streaming/aburraStreetLamps';
import type {
  AburraLampVariant,
  RawIndexedGeometryData,
  RawNonIndexedGeometryData,
  TileOrientedPropInstance,
} from '../world/streaming/geometry/common';

export interface LampPoolSurfaceSources {
  roads?: RawNonIndexedGeometryData | null;
  intersections?: RawNonIndexedGeometryData | null;
  bridges?: RawNonIndexedGeometryData | null;
  sidewalks?: RawNonIndexedGeometryData | null;
  plazas?: RawNonIndexedGeometryData | null;
  footpaths?: RawNonIndexedGeometryData | null;
  green?: RawNonIndexedGeometryData | null;
  terrain?: RawIndexedGeometryData | null;
}

export interface LampPoolVertexRange {
  startVert: number;
  vertCount: number;
}

export interface ConformedLampPoolGeometryData {
  positions: Float32Array;
  uvs: Float32Array;
  /** Per-vertex enable switch (1.0 intact, 0.0 knocked out). */
  poolOn: Float32Array;
  /** Per-vertex physical incidence & vertical band attenuation in [0, 1]. */
  poolLit: Float32Array;
  /** Indexed 1:1 with the input `lamps` array. */
  ranges: LampPoolVertexRange[];
  vertexCount: number;
  triangleCount: number;
}

const LAYER_ROAD = 0;
const LAYER_INTERSECTION = 1;
const LAYER_BRIDGE = 2;
const LAYER_SIDEWALK = 3;
const LAYER_PLAZA = 4;
const LAYER_FOOTPATH = 5;
const LAYER_GREEN = 6;
const LAYER_TERRAIN = 7;

/** Small surface-normal lift (m) per layer so pools sit flush above rendered meshes without z-fighting. */
const LAYER_LIFT_M: ReadonlyArray<number> = [
  0.032, // roads
  0.032, // intersections
  0.032, // bridges
  0.032, // sidewalks
  0.024, // plazas
  0.024, // footpaths
  0.020, // green
  0.018, // terrain
];

/** Minimum upward normal Y accepted (skips vertical curbs, retaining walls, parapets & soffits). */
const MIN_UP_NORMAL_Y = 0.55;
const MIN_TRI_AREA_XZ = 1e-4;
const CELL_SIZE_M = 8.0;
const VERTICAL_BAND_UP_M = 1.35;
const VERTICAL_BAND_DOWN_M = 1.65;
const PARAPET_CAP_MAX_WIDTH_M = 0.65;
const PARAPET_CAP_MIN_ABOVE_M = 0.55;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

interface ClipVert {
  lx: number;
  lz: number;
  wx: number;
  wy: number;
  wz: number;
}

function makeClipVert(): ClipVert {
  return { lx: 0, lz: 0, wx: 0, wy: 0, wz: 0 };
}

/**
 * Clips a polygon against a single half-plane `a * lx + b * lz + c >= 0`.
 * Writes results into `out` and returns the output vertex count.
 */
function clipPolyHalfPlane(
  src: ReadonlyArray<ClipVert>,
  srcLen: number,
  out: ClipVert[],
  a: number,
  b: number,
  c: number
): number {
  if (srcLen === 0) return 0;
  let outLen = 0;
  let prev = src[srcLen - 1];
  let prevD = a * prev.lx + b * prev.lz + c;
  let prevIn = prevD >= 0;

  for (let i = 0; i < srcLen; i++) {
    const curr = src[i];
    const currD = a * curr.lx + b * curr.lz + c;
    const currIn = currD >= 0;

    if (currIn !== prevIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-9 ? prevD / denom : 0.5;
      const dst = out[outLen++];
      dst.lx = prev.lx + (curr.lx - prev.lx) * t;
      dst.lz = prev.lz + (curr.lz - prev.lz) * t;
      dst.wx = prev.wx + (curr.wx - prev.wx) * t;
      dst.wy = prev.wy + (curr.wy - prev.wy) * t;
      dst.wz = prev.wz + (curr.wz - prev.wz) * t;
    }

    if (currIn) {
      const dst = out[outLen++];
      dst.lx = curr.lx;
      dst.lz = curr.lz;
      dst.wx = curr.wx;
      dst.wy = curr.wy;
      dst.wz = curr.wz;
    }

    prev = curr;
    prevD = currD;
    prevIn = currIn;
  }

  return outLen;
}

/**
 * Projects and conforms streetlamp light pools directly onto the tile's actual rendered
 * road, intersection, bridge, sidewalk, plaza, footpath, green, and terrain meshes.
 *
 * Returns one merged geometry per tile (1 draw call instead of up to 8 InstancedMesh calls)
 * with per-vertex `poolOn` toggles so knocked-down lamps turn off instantaneously without reallocations.
 */
export function buildConformedLampPoolGeometryData(
  lamps: ReadonlyArray<TileOrientedPropInstance>,
  surfaces: LampPoolSurfaceSources,
  tileSizeM = 500
): ConformedLampPoolGeometryData | null {
  if (lamps.length === 0) return null;

  // Compute tight spatial bounds covering all lamps' footprints (fast early reject on far tris)
  let queryMinX = Infinity;
  let queryMaxX = -Infinity;
  let queryMinZ = Infinity;
  let queryMaxZ = -Infinity;
  for (let i = 0; i < lamps.length; i++) {
    const lp = lamps[i];
    const variant: AburraLampVariant = lp.lampVariant ?? 'cobra';
    const spec = ABURRA_LAMP_VARIANT_SPECS[variant];
    const maxR = Math.hypot(
      Math.max(Math.abs(spec.poolXMin), Math.abs(spec.poolXMax)),
      spec.poolRZ
    ) + 0.5;
    if (lp.x - maxR < queryMinX) queryMinX = lp.x - maxR;
    if (lp.x + maxR > queryMaxX) queryMaxX = lp.x + maxR;
    if (lp.z - maxR < queryMinZ) queryMinZ = lp.z - maxR;
    if (lp.z + maxR > queryMaxZ) queryMaxZ = lp.z + maxR;
  }
  const halfTile = tileSizeM * 0.5 + 8;
  const gridMinX = Math.max(-halfTile, queryMinX);
  const gridMaxX = Math.min(halfTile, queryMaxX);
  const gridMinZ = Math.max(-halfTile, queryMinZ);
  const gridMaxZ = Math.min(halfTile, queryMaxZ);
  if (gridMinX >= gridMaxX || gridMinZ >= gridMaxZ) return null;

  // Collect upward-facing triangles overlapping the lamp query bounds in flat packed arrays
  // Stride 12: ax,ay,az, bx,by,bz, cx,cy,cz, nx,ny,nz
  const triData: number[] = [];
  const triLayer: number[] = [];
  const triBBoxMinX: number[] = [];
  const triBBoxMaxX: number[] = [];
  const triBBoxMinZ: number[] = [];
  const triBBoxMaxZ: number[] = [];
  const triBBoxMinY: number[] = [];
  const triBBoxMaxY: number[] = [];
  const triSpanXZ: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    layer: number
  ): void => {
    const minX = ax < bx ? (ax < cx ? ax : cx) : bx < cx ? bx : cx;
    if (minX > gridMaxX) return;
    const maxX = ax > bx ? (ax > cx ? ax : cx) : bx > cx ? bx : cx;
    if (maxX < gridMinX) return;
    const minZ = az < bz ? (az < cz ? az : cz) : bz < cz ? bz : cz;
    if (minZ > gridMaxZ) return;
    const maxZ = az > bz ? (az > cz ? az : cz) : bz > cz ? bz : cz;
    if (maxZ < gridMinZ) return;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    // Cross(e1, e2) in right-handed Y-up space points +Y for CCW triangles viewed from above
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;

    // Ensure consistent upward winding so FrontSide never culls flipped road/terrain tris
    let tbx = bx, tby = by, tbz = bz;
    let tcx = cx, tcy = cy, tcz = cz;
    if (ny < 0) {
      tbx = cx; tby = cy; tbz = cz;
      tcx = bx; tcy = by; tcz = bz;
      nx = -nx; ny = -ny; nz = -nz;
    }

    const area2XZ = Math.abs(e1z * e2x - e1x * e2z);
    if (area2XZ < MIN_TRI_AREA_XZ * 2) return;

    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-6) return;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
    if (ny <= MIN_UP_NORMAL_Y) return;

    const minY = ay < tby ? (ay < tcy ? ay : tcy) : tby < tcy ? tby : tcy;
    const maxY = ay > tby ? (ay > tcy ? ay : tcy) : tby > tcy ? tby : tcy;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;

    triData.push(ax, ay, az, tbx, tby, tbz, tcx, tcy, tcz, nx, ny, nz);
    triLayer.push(layer);
    triBBoxMinX.push(minX);
    triBBoxMaxX.push(maxX);
    triBBoxMinZ.push(minZ);
    triBBoxMaxZ.push(maxZ);
    triBBoxMinY.push(minY);
    triBBoxMaxY.push(maxY);
    triSpanXZ.push(spanX < spanZ ? spanX : spanZ);
  };

  const ingestNonIndexed = (geom: RawNonIndexedGeometryData | null | undefined, layer: number): void => {
    if (!geom || geom.positions.length < 9) return;
    const pos = geom.positions;
    const n = pos.length - (pos.length % 9);
    for (let i = 0; i < n; i += 9) {
      pushTri(
        pos[i], pos[i + 1], pos[i + 2],
        pos[i + 3], pos[i + 4], pos[i + 5],
        pos[i + 6], pos[i + 7], pos[i + 8],
        layer
      );
    }
  };

  const ingestIndexed = (geom: RawIndexedGeometryData | null | undefined, layer: number): void => {
    if (!geom || geom.indices.length < 3 || geom.positions.length < 9) return;
    const pos = geom.positions;
    const idx = geom.indices;
    const n = idx.length - (idx.length % 3);
    for (let i = 0; i < n; i += 3) {
      const ia = idx[i] * 3;
      const ib = idx[i + 1] * 3;
      const ic = idx[i + 2] * 3;
      pushTri(
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
        layer
      );
    }
  };

  ingestNonIndexed(surfaces.roads, LAYER_ROAD);
  ingestNonIndexed(surfaces.intersections, LAYER_INTERSECTION);
  ingestNonIndexed(surfaces.bridges, LAYER_BRIDGE);
  ingestNonIndexed(surfaces.sidewalks, LAYER_SIDEWALK);
  ingestNonIndexed(surfaces.plazas, LAYER_PLAZA);
  ingestNonIndexed(surfaces.footpaths, LAYER_FOOTPATH);
  ingestNonIndexed(surfaces.green, LAYER_GREEN);
  ingestIndexed(surfaces.terrain, LAYER_TERRAIN);

  const triCount = triLayer.length;
  if (triCount === 0) return null;

  // Build spatial hash grid over collected triangles
  const gridCols = Math.max(1, Math.ceil((gridMaxX - gridMinX) / CELL_SIZE_M));
  const gridRows = Math.max(1, Math.ceil((gridMaxZ - gridMinZ) / CELL_SIZE_M));
  const numCells = gridCols * gridRows;
  const invCell = 1.0 / CELL_SIZE_M;
  const cellCounts = new Int32Array(numCells);

  for (let ti = 0; ti < triCount; ti++) {
    let c0 = Math.floor((triBBoxMinX[ti] - gridMinX) * invCell);
    let c1 = Math.floor((triBBoxMaxX[ti] - gridMinX) * invCell);
    let r0 = Math.floor((triBBoxMinZ[ti] - gridMinZ) * invCell);
    let r1 = Math.floor((triBBoxMaxZ[ti] - gridMinZ) * invCell);
    if (c0 < 0) c0 = 0;
    if (c1 >= gridCols) c1 = gridCols - 1;
    if (r0 < 0) r0 = 0;
    if (r1 >= gridRows) r1 = gridRows - 1;
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridCols;
      for (let c = c0; c <= c1; c++) {
        cellCounts[rowOff + c]++;
      }
    }
  }

  const cellStarts = new Int32Array(numCells + 1);
  for (let i = 0; i < numCells; i++) {
    cellStarts[i + 1] = cellStarts[i] + cellCounts[i];
  }
  const cellIndices = new Int32Array(cellStarts[numCells]);
  const cellWrite = new Int32Array(cellStarts.subarray(0, numCells));

  for (let ti = 0; ti < triCount; ti++) {
    let c0 = Math.floor((triBBoxMinX[ti] - gridMinX) * invCell);
    let c1 = Math.floor((triBBoxMaxX[ti] - gridMinX) * invCell);
    let r0 = Math.floor((triBBoxMinZ[ti] - gridMinZ) * invCell);
    let r1 = Math.floor((triBBoxMaxZ[ti] - gridMinZ) * invCell);
    if (c0 < 0) c0 = 0;
    if (c1 >= gridCols) c1 = gridCols - 1;
    if (r0 < 0) r0 = 0;
    if (r1 >= gridRows) r1 = gridRows - 1;
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridCols;
      for (let c = c0; c <= c1; c++) {
        const ci = rowOff + c;
        cellIndices[cellWrite[ci]++] = ti;
      }
    }
  }

  // Output vertex buffers (dynamic arrays converted to exact typed arrays once)
  const outPos: number[] = [];
  const outUv: number[] = [];
  const outLit: number[] = [];
  const ranges: LampPoolVertexRange[] = new Array(lamps.length);

  // Reusable scratch buffers for Sutherland-Hodgman 4-plane clip (max 7 verts from a triangle)
  const bufA: ClipVert[] = Array.from({ length: 8 }, makeClipVert);
  const bufB: ClipVert[] = Array.from({ length: 8 }, makeClipVert);
  const triStamp = new Int32Array(triCount);

  const emitClippedVert = (
    v: ClipVert,
    nx: number,
    ny: number,
    nz: number,
    lift: number,
    spec: AburraLampVariantSpec,
    headX: number,
    headY: number,
    headZ: number,
    lpX: number,
    lpY: number,
    lpZ: number,
    slopeX: number,
    slopeZ: number
  ): void => {
    const px = v.wx + nx * lift;
    const py = v.wy + ny * lift;
    const pz = v.wz + nz * lift;

    const u = 0.5 + (v.lx - spec.poolCX) / (spec.poolRX * 2);
    const uvV = 0.5 + v.lz / (spec.poolRZ * 2);

    // Physical incidence against actual road/sidewalk/bridge surface normal
    const dx = headX - v.wx;
    const dy = headY - v.wy;
    const dz = headZ - v.wz;
    const dist = Math.hypot(dx, dy, dz);
    const ndotl = dist > 1e-4 ? (nx * dx + ny * dy + nz * dz) / dist : 1.0;
    const facing = smoothstep(0.08, 0.50, Math.max(0, ndotl));

    // Smooth vertical envelope around the lamp's sloped road plane so embankments/underpasses fade cleanly
    const expectedY = lpY + (v.wx - lpX) * slopeX + (v.wz - lpZ) * slopeZ;
    const dyErr = v.wy - expectedY;
    const yNorm = dyErr >= 0 ? dyErr / VERTICAL_BAND_UP_M : -dyErr / VERTICAL_BAND_DOWN_M;
    const bandFade = 1.0 - smoothstep(0.65, 1.0, yNorm);

    outPos.push(px, py, pz);
    outUv.push(u, uvV);
    outLit.push(facing * bandFade);
  };

  for (let li = 0; li < lamps.length; li++) {
    const lp = lamps[li];
    const variant: AburraLampVariant = lp.lampVariant ?? 'cobra';
    const spec = ABURRA_LAMP_VARIANT_SPECS[variant];
    const startVert = outPos.length / 3;

    const cosR = Math.cos(lp.rotY);
    const sinR = Math.sin(lp.rotY);
    // Lamp local basis matching AburraStreamingWorld:
    // +X = (cosR, 0, -sinR) (toward road centerline)
    // +Z = (sinR, 0, cosR)  (along road tangent)
    const fx = cosR;
    const fz = -sinR;
    const zx = sinR;
    const zz = cosR;
    const slopeX = lp.slopeX ?? 0;
    const slopeZ = lp.slopeZ ?? 0;

    const headX = lp.x + fx * spec.armReachM;
    const headY = lp.y + spec.lensHeightM;
    const headZ = lp.z + fz * spec.armReachM;

    const xMin = spec.poolXMin;
    const xMax = spec.poolXMax;
    const zMin = -spec.poolRZ;
    const zMax = spec.poolRZ;

    // World AABB of the 4 oriented rectangle corners
    let minWX = Infinity;
    let maxWX = -Infinity;
    let minWZ = Infinity;
    let maxWZ = -Infinity;
    for (let cxIdx = 0; cxIdx < 2; cxIdx++) {
      const lxC = cxIdx === 0 ? xMin : xMax;
      for (let czIdx = 0; czIdx < 2; czIdx++) {
        const lzC = czIdx === 0 ? zMin : zMax;
        const wxC = lp.x + fx * lxC + zx * lzC;
        const wzC = lp.z + fz * lxC + zz * lzC;
        if (wxC < minWX) minWX = wxC;
        if (wxC > maxWX) maxWX = wxC;
        if (wzC < minWZ) minWZ = wzC;
        if (wzC > maxWZ) maxWZ = wzC;
      }
    }

    const expectedMinY =
      Math.min(
        lp.y + (minWX - lp.x) * slopeX + (minWZ - lp.z) * slopeZ,
        lp.y + (maxWX - lp.x) * slopeX + (minWZ - lp.z) * slopeZ,
        lp.y + (minWX - lp.x) * slopeX + (maxWZ - lp.z) * slopeZ,
        lp.y + (maxWX - lp.x) * slopeX + (maxWZ - lp.z) * slopeZ
      ) - VERTICAL_BAND_DOWN_M;
    const expectedMaxY =
      Math.max(
        lp.y + (minWX - lp.x) * slopeX + (minWZ - lp.z) * slopeZ,
        lp.y + (maxWX - lp.x) * slopeX + (minWZ - lp.z) * slopeZ,
        lp.y + (minWX - lp.x) * slopeX + (maxWZ - lp.z) * slopeZ,
        lp.y + (maxWX - lp.x) * slopeX + (maxWZ - lp.z) * slopeZ
      ) + VERTICAL_BAND_UP_M;

    let c0 = Math.floor((minWX - gridMinX) * invCell);
    let c1 = Math.floor((maxWX - gridMinX) * invCell);
    let r0 = Math.floor((minWZ - gridMinZ) * invCell);
    let r1 = Math.floor((maxWZ - gridMinZ) * invCell);
    if (c0 < 0) c0 = 0;
    if (c1 >= gridCols) c1 = gridCols - 1;
    if (r0 < 0) r0 = 0;
    if (r1 >= gridRows) r1 = gridRows - 1;

    const stamp = li + 1;

    for (let r = r0; r <= r1; r++) {
      const rowOff = r * gridCols;
      for (let c = c0; c <= c1; c++) {
        const ci = rowOff + c;
        const start = cellStarts[ci];
        const end = cellStarts[ci + 1];

        for (let k = start; k < end; k++) {
          const ti = cellIndices[k];
          if (triStamp[ti] === stamp) continue;
          triStamp[ti] = stamp;

          if (triBBoxMaxX[ti] < minWX || triBBoxMinX[ti] > maxWX) continue;
          if (triBBoxMaxZ[ti] < minWZ || triBBoxMinZ[ti] > maxWZ) continue;
          if (triBBoxMaxY[ti] < expectedMinY || triBBoxMinY[ti] > expectedMaxY) continue;

          const base = ti * 12;
          const ax = triData[base];
          const ay = triData[base + 1];
          const az = triData[base + 2];
          const bx = triData[base + 3];
          const by = triData[base + 4];
          const bz = triData[base + 5];
          const cx = triData[base + 6];
          const cy = triData[base + 7];
          const cz = triData[base + 8];
          const nx = triData[base + 9];
          const ny = triData[base + 10];
          const nz = triData[base + 11];
          const layer = triLayer[ti];

          // Skip narrow bridge parapet top caps sitting above the road deck
          if (layer === LAYER_BRIDGE && triSpanXZ[ti] < PARAPET_CAP_MAX_WIDTH_M) {
            const midX = (ax + bx + cx) / 3;
            const midY = (ay + by + cy) / 3;
            const midZ = (az + bz + cz) / 3;
            const expY = lp.y + (midX - lp.x) * slopeX + (midZ - lp.z) * slopeZ;
            if (midY - expY > PARAPET_CAP_MIN_ABOVE_M) continue;
          }

          // Project the 3 triangle vertices into lamp-local (lx, lz)
          const dax = ax - lp.x;
          const daz = az - lp.z;
          const dbx = bx - lp.x;
          const dbz = bz - lp.z;
          const dcx = cx - lp.x;
          const dcz = cz - lp.z;

          bufA[0].lx = dax * fx + daz * fz;
          bufA[0].lz = dax * zx + daz * zz;
          bufA[0].wx = ax;
          bufA[0].wy = ay;
          bufA[0].wz = az;

          bufA[1].lx = dbx * fx + dbz * fz;
          bufA[1].lz = dbx * zx + dbz * zz;
          bufA[1].wx = bx;
          bufA[1].wy = by;
          bufA[1].wz = bz;

          bufA[2].lx = dcx * fx + dcz * fz;
          bufA[2].lz = dcx * zx + dcz * zz;
          bufA[2].wx = cx;
          bufA[2].wy = cy;
          bufA[2].wz = cz;

          // Clip against the 4 oriented half-planes of the lamp pool footprint
          let len = clipPolyHalfPlane(bufA, 3, bufB, 1, 0, -xMin);
          if (len < 3) continue;
          len = clipPolyHalfPlane(bufB, len, bufA, -1, 0, xMax);
          if (len < 3) continue;
          len = clipPolyHalfPlane(bufA, len, bufB, 0, 1, -zMin);
          if (len < 3) continue;
          len = clipPolyHalfPlane(bufB, len, bufA, 0, -1, zMax);
          if (len < 3) continue;

          // Quick vertical reject on the clipped polygon (handles large triangles sloping elsewhere)
          let anyInBand = false;
          for (let vi = 0; vi < len; vi++) {
            const v = bufA[vi];
            const expY = lp.y + (v.wx - lp.x) * slopeX + (v.wz - lp.z) * slopeZ;
            const dY = v.wy - expY;
            if (dY >= -VERTICAL_BAND_DOWN_M && dY <= VERTICAL_BAND_UP_M) {
              anyInBand = true;
              break;
            }
          }
          if (!anyInBand) continue;

          const lift = LAYER_LIFT_M[layer];
          const v0 = bufA[0];
          for (let vi = 1; vi < len - 1; vi++) {
            const v1 = bufA[vi];
            const v2 = bufA[vi + 1];
            emitClippedVert(v0, nx, ny, nz, lift, spec, headX, headY, headZ, lp.x, lp.y, lp.z, slopeX, slopeZ);
            emitClippedVert(v1, nx, ny, nz, lift, spec, headX, headY, headZ, lp.x, lp.y, lp.z, slopeX, slopeZ);
            emitClippedVert(v2, nx, ny, nz, lift, spec, headX, headY, headZ, lp.x, lp.y, lp.z, slopeX, slopeZ);
          }
        }
      }
    }

    const endVert = outPos.length / 3;
    ranges[li] = { startVert, vertCount: endVert - startVert };
  }

  const vertexCount = outPos.length / 3;
  if (vertexCount === 0) return null;

  const poolOn = new Float32Array(vertexCount);
  poolOn.fill(1.0);

  return {
    positions: new Float32Array(outPos),
    uvs: new Float32Array(outUv),
    poolOn,
    poolLit: new Float32Array(outLit),
    ranges,
    vertexCount,
    triangleCount: vertexCount / 3,
  };
}
