import * as THREE from 'three';
import {
  COLTEJER_FLAG_COLORS,
  type ColtejerFlagAnchor,
} from '../world/streaming/geometry/landmarks/edificioColtejer';

const FLAG_SEGS = 12;
const FLAG_THICK = 0.18;

interface FlagBandSpec {
  y0Frac: number; // 0 = top of flag, 1 = bottom of flag
  y1Frac: number;
  color: readonly [number, number, number];
}

const COLOMBIA_BANDS: readonly FlagBandSpec[] = [
  { y0Frac: 0.0, y1Frac: 0.5, color: COLTEJER_FLAG_COLORS.yellow },
  { y0Frac: 0.5, y1Frac: 0.75, color: COLTEJER_FLAG_COLORS.blue },
  { y0Frac: 0.75, y1Frac: 1.0, color: COLTEJER_FLAG_COLORS.red },
];

const ANTIOQUIA_BANDS: readonly FlagBandSpec[] = [
  { y0Frac: 0.0, y1Frac: 0.5, color: COLTEJER_FLAG_COLORS.white },
  { y0Frac: 0.5, y1Frac: 1.0, color: COLTEJER_FLAG_COLORS.green },
];

interface WaveSample {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
}

function sampleWaveProfile(
  anchor: ColtejerFlagAnchor,
  u: number,
  yFrac: number,
  timeS: number,
  out: WaveSample
): void {
  const ampEnv = Math.pow(u, 0.82);
  const gust = 0.80 + 0.36 * Math.sin(timeS * 0.72 + anchor.phase * 1.35);
  const wavePhase = u * 5.6 - timeS * 5.4 + anchor.phase;
  const flutterPhase = u * 11.2 - timeS * 9.3 + anchor.phase * 2.1 + yFrac * 1.35;
  const sway = Math.sin(timeS * 1.12 + anchor.phase) * 0.42 * u;

  const sOff =
    sway +
    ampEnv * (Math.sin(wavePhase) * 1.25 * gust + Math.sin(flutterPhase) * 0.30);

  // Subtle dynamic foreshortening along the wind axis so ripples feel like real cloth
  const waveSlope = Math.cos(wavePhase) * 5.6 * 1.25 * gust * ampEnv / anchor.flagLen;
  const lenScale = 1.0 - Math.min(0.14, 0.08 * waveSlope * waveSlope * 0.35);
  const tDist = u * anchor.flagLen * lenScale;

  // Gentle vertical billow & slight natural droop toward the free fly edge
  const dy =
    -0.28 * u * u +
    ampEnv * Math.sin(u * 4.2 - timeS * 4.7 + anchor.phase + 0.65) * 0.24;

  out.x = anchor.x + anchor.ux * tDist + anchor.wx * sOff;
  out.y = anchor.yTop - yFrac * anchor.flagH + dy;
  out.z = anchor.z + anchor.uz * tDist + anchor.wz * sOff;

  // Approximate horizontal wave tangent to orient the thick ribbon normal
  const dsdu = 5.6 * Math.cos(wavePhase) * 1.25 * gust * ampEnv * 0.65;
  const tx = anchor.ux * anchor.flagLen + anchor.wx * dsdu;
  const tz = anchor.uz * anchor.flagLen + anchor.wz * dsdu;
  const tLen = Math.hypot(tx, tz) || 1;
  out.nx = -tz / tLen;
  out.nz = tx / tLen;
}

function writeQuad(
  pos: Float32Array,
  norm: Float32Array,
  col: Float32Array,
  idx: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  nx: number, ny: number, nz: number,
  r: number, g: number, b: number
): number {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const cnx = e1y * e2z - e1z * e2y;
  const cny = e1z * e2x - e1x * e2z;
  const cnz = e1x * e2y - e1y * e2x;
  const nLen = Math.hypot(cnx, cny, cnz);
  let fx = nx, fy = ny, fz = nz;
  if (nLen > 1e-6) {
    const sign = cnx * nx + cny * ny + cnz * nz >= 0 ? 1 : -1;
    fx = (cnx / nLen) * sign;
    fy = (cny / nLen) * sign;
    fz = (cnz / nLen) * sign;
  }

  let o = idx * 3;
  const flip = cnx * nx + cny * ny + cnz * nz < 0;
  const p2x = flip ? dx : bx, p2y = flip ? dy : by, p2z = flip ? dz : bz;
  const p4x = flip ? bx : dx, p4y = flip ? by : dy, p4z = flip ? bz : dz;

  // Triangle 1: a, p2, c
  pos[o] = ax; pos[o + 1] = ay; pos[o + 2] = az;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b; o += 3;

  pos[o] = p2x; pos[o + 1] = p2y; pos[o + 2] = p2z;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b; o += 3;

  pos[o] = cx; pos[o + 1] = cy; pos[o + 2] = cz;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b; o += 3;

  // Triangle 2: a, c, p4
  pos[o] = ax; pos[o + 1] = ay; pos[o + 2] = az;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b; o += 3;

  pos[o] = cx; pos[o + 1] = cy; pos[o + 2] = cz;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b; o += 3;

  pos[o] = p4x; pos[o + 1] = p4y; pos[o + 2] = p4z;
  norm[o] = fx; norm[o + 1] = fy; norm[o + 2] = fz;
  col[o] = r; col[o + 1] = g; col[o + 2] = b;

  return idx + 6;
}

function countFlagVertices(anchors: ReadonlyArray<ColtejerFlagAnchor>): number {
  let quads = 0;
  for (let i = 0; i < anchors.length; i++) {
    const bands = anchors[i].variant === 'colombia' ? COLOMBIA_BANDS : ANTIOQUIA_BANDS;
    // Front + Back faces for every band segment, plus top edge on band 0, bottom edge on last band, and fly-end cap per band
    quads += FLAG_SEGS * (bands.length * 2 + 2) + bands.length;
  }
  return quads * 6;
}

/**
 * Builds a single crisp blocky mesh hosting both Edificio Coltejer rooftop flags
 * (Colombia & Antioquia) that wave continuously in the wind via `mesh.onBeforeRender`
 * across both Play Mode and Lab Mode without extra render-loop wiring.
 */
export function createAnimatedColtejerFlagsMesh(
  anchors: ReadonlyArray<ColtejerFlagAnchor>,
  material: THREE.Material
): { mesh: THREE.Mesh; geometry: THREE.BufferGeometry } {
  const totalVerts = countFlagVertices(anchors);
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('normal', normAttr);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const s00: WaveSample = { x: 0, y: 0, z: 0, nx: 0, nz: 1 };
  const s10: WaveSample = { x: 0, y: 0, z: 0, nx: 0, nz: 1 };
  const s01: WaveSample = { x: 0, y: 0, z: 0, nx: 0, nz: 1 };
  const s11: WaveSample = { x: 0, y: 0, z: 0, nx: 0, nz: 1 };
  const halfT = FLAG_THICK * 0.5;

  const updateFlags = (timeS: number): void => {
    let v = 0;
    for (let aIdx = 0; aIdx < anchors.length; aIdx++) {
      const anchor = anchors[aIdx];
      const bands = anchor.variant === 'colombia' ? COLOMBIA_BANDS : ANTIOQUIA_BANDS;

      for (let bIdx = 0; bIdx < bands.length; bIdx++) {
        const band = bands[bIdx];
        const r = band.color[0];
        const g = band.color[1];
        const b = band.color[2];
        const isTopBand = bIdx === 0;
        const isBottomBand = bIdx === bands.length - 1;

        for (let seg = 0; seg < FLAG_SEGS; seg++) {
          const u0 = seg / FLAG_SEGS;
          const u1 = (seg + 1) / FLAG_SEGS;
          sampleWaveProfile(anchor, u0, band.y0Frac, timeS, s00);
          sampleWaveProfile(anchor, u1, band.y0Frac, timeS, s10);
          sampleWaveProfile(anchor, u0, band.y1Frac, timeS, s01);
          sampleWaveProfile(anchor, u1, band.y1Frac, timeS, s11);

          const mnx = (s00.nx + s10.nx) * 0.5;
          const mnz = (s00.nz + s10.nz) * 0.5;

          const f00x = s00.x + s00.nx * halfT, f00z = s00.z + s00.nz * halfT;
          const f10x = s10.x + s10.nx * halfT, f10z = s10.z + s10.nz * halfT;
          const f01x = s01.x + s01.nx * halfT, f01z = s01.z + s01.nz * halfT;
          const f11x = s11.x + s11.nx * halfT, f11z = s11.z + s11.nz * halfT;

          const b00x = s00.x - s00.nx * halfT, b00z = s00.z - s00.nz * halfT;
          const b10x = s10.x - s10.nx * halfT, b10z = s10.z - s10.nz * halfT;
          const b01x = s01.x - s01.nx * halfT, b01z = s01.z - s01.nz * halfT;
          const b11x = s11.x - s11.nx * halfT, b11z = s11.z - s11.nz * halfT;

          // Front face (+n)
          v = writeQuad(
            positions, normals, colors, v,
            f00x, s00.y, f00z,
            f01x, s01.y, f01z,
            f11x, s11.y, f11z,
            f10x, s10.y, f10z,
            mnx, 0, mnz,
            r, g, b
          );
          // Back face (-n)
          v = writeQuad(
            positions, normals, colors, v,
            b10x, s10.y, b10z,
            b11x, s11.y, b11z,
            b01x, s01.y, b01z,
            b00x, s00.y, b00z,
            -mnx, 0, -mnz,
            r, g, b
          );
          // Top edge cap on upper stripe
          if (isTopBand) {
            v = writeQuad(
              positions, normals, colors, v,
              b00x, s00.y, b00z,
              f00x, s00.y, f00z,
              f10x, s10.y, f10z,
              b10x, s10.y, b10z,
              0, 1, 0,
              r, g, b
            );
          }
          // Bottom edge cap on lower stripe
          if (isBottomBand) {
            v = writeQuad(
              positions, normals, colors, v,
              f01x, s01.y, f01z,
              b01x, s01.y, b01z,
              b11x, s11.y, b11z,
              f11x, s11.y, f11z,
              0, -1, 0,
              r, g, b
            );
          }
          // Fly-end outer edge cap at tip of flag
          if (seg === FLAG_SEGS - 1) {
            v = writeQuad(
              positions, normals, colors, v,
              f10x, s10.y, f10z,
              f11x, s11.y, f11z,
              b11x, s11.y, b11z,
              b10x, s10.y, b10z,
              anchor.ux, 0, anchor.uz,
              r, g, b
            );
          }
        }
      }
    }
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
  };

  // Populate initial frame & set a generous static bounding sphere so waves never frustum-cull
  updateFlags(typeof performance !== 'undefined' ? performance.now() * 0.001 : 0);
  if (anchors.length > 0) {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < anchors.length; i++) {
      cx += anchors[i].x + anchors[i].ux * anchors[i].flagLen * 0.5;
      cy += anchors[i].yTop - anchors[i].flagH * 0.5;
      cz += anchors[i].z + anchors[i].uz * anchors[i].flagLen * 0.5;
    }
    cx /= anchors.length;
    cy /= anchors.length;
    cz /= anchors.length;
    let maxR = 14;
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const dx = a.x + a.ux * a.flagLen * 0.5 - cx;
      const dy = a.yTop - a.flagH * 0.5 - cy;
      const dz = a.z + a.uz * a.flagLen * 0.5 - cz;
      maxR = Math.max(maxR, Math.hypot(dx, dy, dz) + a.flagLen + 4);
    }
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), maxR);
  }

  let lastUpdateMs = -1;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'coltejer-animated-flags';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.onBeforeRender = () => {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Deduplicate when multiple passes (e.g., shadow / mirror) render in the same tick
    if (nowMs - lastUpdateMs < 4) return;
    lastUpdateMs = nowMs;
    updateFlags(nowMs * 0.001);
  };

  return { mesh, geometry };
}
