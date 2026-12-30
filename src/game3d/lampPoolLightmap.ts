import * as THREE from 'three';
import {
  ABURRA_LAMP_VARIANT_SPECS,
} from '../world/streaming/aburraStreetLamps';
import type {
  AburraLampVariant,
  TileOrientedPropInstance,
} from '../world/streaming/geometry/common';

export const LAMP_LIGHTMAP_TEX_SIZE = 512;
export const LAMP_LIGHTMAP_WORLD_SIZE_M = 864;
export const LAMP_LIGHTMAP_SNAP_STEP_M = 48;
export const LAMP_LIGHTMAP_HEIGHT_SCALE = 32; // 1 / 32 = 0.03125 m precision over ~2047 m range
export const LAMP_LIGHTMAP_HEIGHT_SPLIT_M = 2.5;
export const LAMP_LIGHTMAP_BAND_UP_M = 1.55;
export const LAMP_LIGHTMAP_BAND_DOWN_M = 1.85;

export interface LampPoolLightmapUniforms {
  tLampPool: { value: THREE.DataTexture };
  tLampHeight: { value: THREE.DataTexture };
  uLampMapOrigin: { value: THREE.Vector2 };
  uLampMapInvSize: { value: number };
  uLampMapRes: { value: number };
  uLampMapBaseY: { value: number };
  uLampMapOpacity: { value: number };
  uLampMapFadeStart: { value: number };
  uLampMapFadeEnd: { value: number };
  uLampMapColor: { value: THREE.Color };
  uLampMapCoreColor: { value: THREE.Color };
}

interface StoredTileLamps {
  centerX: number;
  centerZ: number;
  lamps: ReadonlyArray<TileOrientedPropInstance>;
  broken: Uint8Array;
}

export interface LampPoolLightmap {
  readonly poolTexture: THREE.DataTexture;
  readonly heightTexture: THREE.DataTexture;
  readonly uniforms: LampPoolLightmapUniforms;
  setTileLamps: (
    tileKey: string,
    centerX: number,
    centerZ: number,
    lamps: ReadonlyArray<TileOrientedPropInstance>
  ) => void;
  removeTileLamps: (tileKey: string) => void;
  markLampBroken: (tileKey: string, lampIndex: number) => void;
  updateCenter: (focusX: number, focusZ: number) => boolean;
  setOpacity: (opacity: number) => void;
  setFadeRange: (startM: number, endM: number) => void;
  /** Forces a synchronous rebake if dirty (used by unit tests and debug tools). */
  flushIfDirty: (forceEvenIfHidden?: boolean) => boolean;
  clear: () => void;
  dispose: () => void;
  /** Diagnostic getters for tests & profiling. */
  getOriginXZ: () => { x: number; z: number };
  getBaseY: () => number;
  getBakeCount: () => number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Encodes a world Y elevation into a 16-bit unsigned integer in [1, 65535].
 * `0` is strictly reserved to mean "no lamp stamped in this slot".
 */
export function encodeLampHeightU16(y: number, baseY: number): number {
  const q = Math.round((y - baseY) * LAMP_LIGHTMAP_HEIGHT_SCALE) + 1;
  if (q < 1) return 1;
  if (q > 65535) return 65535;
  return q;
}

/**
 * Decodes a 16-bit unsigned integer back into world Y elevation, or `null` when empty.
 */
export function decodeLampHeightU16(hi: number, lo: number, baseY: number): number | null {
  const raw = ((hi & 0xff) << 8) | (lo & 0xff);
  if (raw === 0) return null;
  return baseY + (raw - 1) / LAMP_LIGHTMAP_HEIGHT_SCALE;
}

export interface LampLightmapSampleResult {
  glow: number;
  core: number;
}

/**
 * CPU reference mirror of the GLSL height-aware 2x2 bilinear sample used by unit tests.
 */
export function sampleLampLightmapCPU(
  poolData: Uint8Array,
  heightData: Uint8Array,
  texSize: number,
  originX: number,
  originZ: number,
  worldSizeM: number,
  baseY: number,
  wx: number,
  wy: number,
  wz: number
): LampLightmapSampleResult {
  const u = (wx - originX) / worldSizeM;
  const v = (wz - originZ) / worldSizeM;
  if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return { glow: 0, core: 0 };

  const fcX = u * texSize - 0.5;
  const fcZ = v * texSize - 0.5;
  const bx = Math.floor(fcX);
  const bz = Math.floor(fcZ);
  const fx = fcX - bx;
  const fz = fcZ - bz;

  const bandFade = (slotY: number | null): number => {
    if (slotY === null) return 0;
    const dy = wy - slotY;
    const yNorm = dy >= 0 ? dy / LAMP_LIGHTMAP_BAND_UP_M : -dy / LAMP_LIGHTMAP_BAND_DOWN_M;
    return 1 - smoothstep(0.6, 1.0, yNorm);
  };

  let gAcc = 0;
  let cAcc = 0;
  for (let j = 0; j < 2; j++) {
    const iz = Math.max(0, Math.min(texSize - 1, bz + j));
    const wzF = j === 0 ? 1 - fz : fz;
    for (let i = 0; i < 2; i++) {
      const ix = Math.max(0, Math.min(texSize - 1, bx + i));
      const bw = (i === 0 ? 1 - fx : fx) * wzF;
      const off = (iz * texSize + ix) * 4;
      const y0 = decodeLampHeightU16(heightData[off], heightData[off + 1], baseY);
      const y1 = decodeLampHeightU16(heightData[off + 2], heightData[off + 3], baseY);
      const b0 = bandFade(y0);
      const b1 = bandFade(y1);
      const g0 = (poolData[off] / 255) * b0;
      const c0 = (poolData[off + 1] / 255) * b0;
      const g1 = (poolData[off + 2] / 255) * b1;
      const c1 = (poolData[off + 3] / 255) * b1;
      gAcc += (g0 + g1) * bw;
      cAcc += Math.max(c0, c1) * bw;
    }
  }
  return { glow: Math.min(1, gAcc), core: Math.min(1, cAcc) };
}

/**
 * Rasterizes all visible streetlamp ground light pools into a camera-centered 2-layer
 * elevation-tagged DataTexture pair (`tLampPool` + `tLampHeight`).
 *
 * Sampling this texture directly inside ground surface PBR shaders eliminates floating
 * overlay meshes completely: zero Z-fighting, zero clipping, zero relief, zero seams
 * across roads, intersections, crosswalk markings, curbs, sidewalks, plazas, and grass,
 * while isolating elevated bridges/overpasses from underpasses via 16-bit height tags.
 */
export function createLampPoolLightmap(options?: {
  texSize?: number;
  worldSizeM?: number;
  snapStepM?: number;
}): LampPoolLightmap {
  const texSize = options?.texSize ?? LAMP_LIGHTMAP_TEX_SIZE;
  const worldSizeM = options?.worldSizeM ?? LAMP_LIGHTMAP_WORLD_SIZE_M;
  const snapStepM = options?.snapStepM ?? LAMP_LIGHTMAP_SNAP_STEP_M;
  const texelSizeM = worldSizeM / texSize;
  const invTexelSizeM = texSize / worldSizeM;
  const halfWorldM = worldSizeM * 0.5;

  const pixelCount = texSize * texSize;
  const poolData = new Uint8Array(pixelCount * 4);
  const heightData = new Uint8Array(pixelCount * 4);

  // Float accumulators reused across bakes (zero GC allocations)
  const slot0Glow = new Float32Array(pixelCount);
  const slot0Core = new Float32Array(pixelCount);
  const slot0YAcc = new Float32Array(pixelCount);
  const slot0WAcc = new Float32Array(pixelCount);
  const slot1Glow = new Float32Array(pixelCount);
  const slot1Core = new Float32Array(pixelCount);
  const slot1YAcc = new Float32Array(pixelCount);
  const slot1WAcc = new Float32Array(pixelCount);

  const configureTex = (data: Uint8Array): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.needsUpdate = true;
    return tex;
  };

  const poolTexture = configureTex(poolData);
  const heightTexture = configureTex(heightData);

  const uniforms: LampPoolLightmapUniforms = {
    tLampPool: { value: poolTexture },
    tLampHeight: { value: heightTexture },
    uLampMapOrigin: { value: new THREE.Vector2(-halfWorldM, -halfWorldM) },
    uLampMapInvSize: { value: 1 / worldSizeM },
    uLampMapRes: { value: texSize },
    uLampMapBaseY: { value: 0 },
    uLampMapOpacity: { value: 0 },
    uLampMapFadeStart: { value: 210 },
    uLampMapFadeEnd: { value: 380 },
    uLampMapColor: { value: new THREE.Color(0xffc96b) },
    uLampMapCoreColor: { value: new THREE.Color(0xffe4a8) },
  };

  const tileMap = new Map<string, StoredTileLamps>();
  let originX = -halfWorldM;
  let originZ = -halfWorldM;
  let hasCenter = false;
  let baseY = 0;
  let dirty = true;
  let bakeCount = 0;

  const bake = (): void => {
    dirty = false;
    bakeCount++;

    slot0Glow.fill(0);
    slot0Core.fill(0);
    slot0YAcc.fill(0);
    slot0WAcc.fill(0);
    slot1Glow.fill(0);
    slot1Core.fill(0);
    slot1YAcc.fill(0);
    slot1WAcc.fill(0);

    const maxWX = originX + worldSizeM;
    const maxWZ = originZ + worldSizeM;

    let minActiveY = Infinity;
    let stampedAny = false;

    // First pass: find minimum Y among lamps overlapping the lightmap window (for tight 16-bit range)
    tileMap.forEach((entry) => {
      const { centerX, centerZ, lamps, broken } = entry;
      for (let i = 0; i < lamps.length; i++) {
        if (broken[i]) continue;
        const lp = lamps[i];
        const variant: AburraLampVariant = lp.lampVariant ?? 'cobra';
        const spec = ABURRA_LAMP_VARIANT_SPECS[variant];
        const maxR = Math.hypot(
          Math.max(Math.abs(spec.poolXMin), Math.abs(spec.poolXMax)),
          spec.poolRZ
        );
        const wx = centerX + lp.x;
        const wz = centerZ + lp.z;
        if (wx + maxR < originX || wx - maxR > maxWX || wz + maxR < originZ || wz - maxR > maxWZ) {
          continue;
        }
        const approxMinY = lp.y - (Math.abs(lp.slopeX ?? 0) + Math.abs(lp.slopeZ ?? 0)) * maxR - 4;
        if (approxMinY < minActiveY) minActiveY = approxMinY;
        stampedAny = true;
      }
    });

    if (!stampedAny) {
      poolData.fill(0);
      heightData.fill(0);
      baseY = 0;
      uniforms.uLampMapBaseY.value = 0;
      poolTexture.needsUpdate = true;
      heightTexture.needsUpdate = true;
      return;
    }

    baseY = Math.floor(minActiveY - 8);
    uniforms.uLampMapBaseY.value = baseY;

    // Second pass: stamp oriented lamp pools into height-separated Layer 0 / Layer 1
    tileMap.forEach((entry) => {
      const { centerX, centerZ, lamps, broken } = entry;
      for (let i = 0; i < lamps.length; i++) {
        if (broken[i]) continue;
        const lp = lamps[i];
        const variant: AburraLampVariant = lp.lampVariant ?? 'cobra';
        const spec = ABURRA_LAMP_VARIANT_SPECS[variant];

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

        const wx = centerX + lp.x;
        const wz = centerZ + lp.z;

        const xMin = spec.poolXMin;
        const xMax = spec.poolXMax;
        const zMin = -spec.poolRZ;
        const zMax = spec.poolRZ;
        const inv2RX = 1 / (spec.poolRX * 2);
        const inv2RZ = 1 / (spec.poolRZ * 2);
        const poolCX = spec.poolCX;

        let minBoxX = Infinity;
        let maxBoxX = -Infinity;
        let minBoxZ = Infinity;
        let maxBoxZ = -Infinity;
        for (let cxIdx = 0; cxIdx < 2; cxIdx++) {
          const lxC = cxIdx === 0 ? xMin : xMax;
          for (let czIdx = 0; czIdx < 2; czIdx++) {
            const lzC = czIdx === 0 ? zMin : zMax;
            const px = wx + fx * lxC + zx * lzC;
            const pz = wz + fz * lxC + zz * lzC;
            if (px < minBoxX) minBoxX = px;
            if (px > maxBoxX) maxBoxX = px;
            if (pz < minBoxZ) minBoxZ = pz;
            if (pz > maxBoxZ) maxBoxZ = pz;
          }
        }

        if (maxBoxX < originX || minBoxX > maxWX || maxBoxZ < originZ || minBoxZ > maxWZ) {
          continue;
        }

        const ix0 = Math.max(0, Math.floor((minBoxX - originX) * invTexelSizeM));
        const ix1 = Math.min(texSize - 1, Math.ceil((maxBoxX - originX) * invTexelSizeM));
        const iz0 = Math.max(0, Math.floor((minBoxZ - originZ) * invTexelSizeM));
        const iz1 = Math.min(texSize - 1, Math.ceil((maxBoxZ - originZ) * invTexelSizeM));

        for (let iz = iz0; iz <= iz1; iz++) {
          const tz = originZ + (iz + 0.5) * texelSizeM;
          const dz = tz - wz;
          const rowOff = iz * texSize;
          for (let ix = ix0; ix <= ix1; ix++) {
            const tx = originX + (ix + 0.5) * texelSizeM;
            const dx = tx - wx;

            const lx = dx * fx + dz * fz;
            if (lx < xMin || lx > xMax) continue;
            const lz = dx * zx + dz * zz;
            if (lz < zMin || lz > zMax) continue;

            const u = 0.5 + (lx - poolCX) * inv2RX;
            const v = 0.5 + lz * inv2RZ;
            const px = (u - 0.5) * 2;
            const pz = (v - 0.5) * 2;
            const r2 = px * px + pz * pz;
            if (r2 >= 1.0) continue;

            const r = Math.sqrt(r2);
            const core = Math.exp(-r2 * 4.2);
            const spread = 1.0 - r;
            const glow = (core * 0.58 + spread * spread * 0.44) * smoothstep(1.0, 0.72, r);
            if (glow < 0.004) continue;

            const expectedY = lp.y + dx * slopeX + dz * slopeZ;
            const idx = rowOff + ix;
            const w0 = slot0WAcc[idx];
            if (w0 === 0) {
              slot0Glow[idx] = glow;
              slot0Core[idx] = core;
              slot0YAcc[idx] = expectedY * glow;
              slot0WAcc[idx] = glow;
            } else {
              const y0 = slot0YAcc[idx] / w0;
              if (Math.abs(expectedY - y0) <= LAMP_LIGHTMAP_HEIGHT_SPLIT_M) {
                const prev = slot0Glow[idx];
                slot0Glow[idx] = Math.min(1.0, prev + glow * (1.0 - prev * 0.35));
                if (core > slot0Core[idx]) slot0Core[idx] = core;
                slot0YAcc[idx] += expectedY * glow;
                slot0WAcc[idx] = w0 + glow;
              } else {
                const w1 = slot1WAcc[idx];
                if (w1 === 0) {
                  slot1Glow[idx] = glow;
                  slot1Core[idx] = core;
                  slot1YAcc[idx] = expectedY * glow;
                  slot1WAcc[idx] = glow;
                } else {
                  const y1 = slot1YAcc[idx] / w1;
                  if (Math.abs(expectedY - y1) <= LAMP_LIGHTMAP_HEIGHT_SPLIT_M) {
                    const prev = slot1Glow[idx];
                    slot1Glow[idx] = Math.min(1.0, prev + glow * (1.0 - prev * 0.35));
                    if (core > slot1Core[idx]) slot1Core[idx] = core;
                    slot1YAcc[idx] += expectedY * glow;
                    slot1WAcc[idx] = w1 + glow;
                  } else if (glow > slot1Glow[idx]) {
                    // Rare 3-deck stack: keep the stronger emitter for Slot 1
                    slot1Glow[idx] = glow;
                    slot1Core[idx] = core;
                    slot1YAcc[idx] = expectedY * glow;
                    slot1WAcc[idx] = glow;
                  }
                }
              }
            }
          }
        }
      }
    });

    // Pack into RGBA8 byte buffers
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const w0 = slot0WAcc[i];
      if (w0 > 0) {
        poolData[o] = Math.min(255, Math.round(slot0Glow[i] * 255));
        poolData[o + 1] = Math.min(255, Math.round(slot0Core[i] * 255));
        const enc0 = encodeLampHeightU16(slot0YAcc[i] / w0, baseY);
        heightData[o] = (enc0 >>> 8) & 0xff;
        heightData[o + 1] = enc0 & 0xff;
      } else {
        poolData[o] = 0;
        poolData[o + 1] = 0;
        heightData[o] = 0;
        heightData[o + 1] = 0;
      }

      const w1 = slot1WAcc[i];
      if (w1 > 0) {
        poolData[o + 2] = Math.min(255, Math.round(slot1Glow[i] * 255));
        poolData[o + 3] = Math.min(255, Math.round(slot1Core[i] * 255));
        const enc1 = encodeLampHeightU16(slot1YAcc[i] / w1, baseY);
        heightData[o + 2] = (enc1 >>> 8) & 0xff;
        heightData[o + 3] = enc1 & 0xff;
      } else {
        poolData[o + 2] = 0;
        poolData[o + 3] = 0;
        heightData[o + 2] = 0;
        heightData[o + 3] = 0;
      }
    }

    poolTexture.needsUpdate = true;
    heightTexture.needsUpdate = true;
  };

  return {
    poolTexture,
    heightTexture,
    uniforms,
    setTileLamps(tileKey, centerX, centerZ, lamps) {
      if (lamps.length === 0) {
        if (tileMap.delete(tileKey)) dirty = true;
        return;
      }
      tileMap.set(tileKey, {
        centerX,
        centerZ,
        lamps,
        broken: new Uint8Array(lamps.length),
      });
      dirty = true;
    },
    removeTileLamps(tileKey) {
      if (tileMap.delete(tileKey)) dirty = true;
    },
    markLampBroken(tileKey, lampIndex) {
      const entry = tileMap.get(tileKey);
      if (!entry || lampIndex < 0 || lampIndex >= entry.broken.length) return;
      if (entry.broken[lampIndex]) return;
      entry.broken[lampIndex] = 1;
      dirty = true;
    },
    updateCenter(focusX, focusZ) {
      const snappedCX = Math.round(focusX / snapStepM) * snapStepM;
      const snappedCZ = Math.round(focusZ / snapStepM) * snapStepM;
      const nextOX = snappedCX - halfWorldM;
      const nextOZ = snappedCZ - halfWorldM;
      if (!hasCenter || nextOX !== originX || nextOZ !== originZ) {
        originX = nextOX;
        originZ = nextOZ;
        hasCenter = true;
        uniforms.uLampMapOrigin.value.set(originX, originZ);
        dirty = true;
      }
      // Stay completely idle during dry daytime; rebake lazily the moment pools become visible
      if (dirty && uniforms.uLampMapOpacity.value > 0.005) {
        bake();
        return true;
      }
      return false;
    },
    setOpacity(opacity) {
      uniforms.uLampMapOpacity.value = opacity;
      if (dirty && hasCenter && opacity > 0.005) {
        bake();
      }
    },
    setFadeRange(startM, endM) {
      if (Math.abs(uniforms.uLampMapFadeStart.value - startM) >= 0.5) {
        uniforms.uLampMapFadeStart.value = startM;
      }
      if (Math.abs(uniforms.uLampMapFadeEnd.value - endM) >= 0.5) {
        uniforms.uLampMapFadeEnd.value = endM;
      }
    },
    flushIfDirty(forceEvenIfHidden = false) {
      if (!dirty) return false;
      if (!forceEvenIfHidden && uniforms.uLampMapOpacity.value <= 0.005) return false;
      bake();
      return true;
    },
    clear() {
      if (tileMap.size > 0) {
        tileMap.clear();
        dirty = true;
      }
      poolData.fill(0);
      heightData.fill(0);
      poolTexture.needsUpdate = true;
      heightTexture.needsUpdate = true;
    },
    dispose() {
      tileMap.clear();
      poolTexture.dispose();
      heightTexture.dispose();
    },
    getOriginXZ() {
      return { x: originX, z: originZ };
    },
    getBaseY() {
      return baseY;
    },
    getBakeCount() {
      return bakeCount;
    },
  };
}
