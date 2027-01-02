import * as THREE from 'three';
import type { ImpostorAtlasLayout } from './treeImpostorBaker';
import type { LampPoolLightmapUniforms } from '../lampPoolLightmap';
import {
  TREE_CLASSIFY_MARGIN_M,
  TREE_LOD0_DIST_M,
  TREE_LOD0_FADE_START_M,
  TREE_LOD1_DIST_M,
  TREE_LOD1_FADE_START_M,
  TREE_MAX_FADE_START_M,
  TREE_MAX_PROP_DIST_M,
} from './treeSpecies';

export const TREE_RECIPROCAL_PI = 1 / Math.PI;
export const TREE_BACKLIGHT_STRENGTH = 0.65;
export const TREE_IMPOSTOR_ELEV_START_RAD = (25 * Math.PI) / 180;
export const TREE_IMPOSTOR_ELEV_FULL_RAD = (70 * Math.PI) / 180;
export const TREE_SHADOW_FADE_START_M = 70;
export const TREE_SHADOW_FADE_END_M = 80;

export type TreeFogMode = 0 | 1 | 2; // 0 = none, 1 = THREE.Fog, 2 = THREE.FogExp2

export interface TreeEnvironmentParams {
  timeSec: number;
  windStrength: number;
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  /** Optional DirectionalLight intensity (defaults to 1.0 if sunColor is pre-scaled). */
  sunIntensity?: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  /** Optional HemisphereLight intensity (defaults to 1.0 if hemi colors are pre-scaled). */
  hemiIntensity?: number;
  /** Optional AmbientLight color (defaults to black). */
  ambientColor?: THREE.Color;
  /** Optional AmbientLight intensity (defaults to 1.0). */
  ambientIntensity?: number;
  fogColor: THREE.Color;
  fogNear: number;
  fogFar: number;
  fogDensity?: number;
  fogMode?: TreeFogMode;
  nightBlend: number;
  cameraPos: THREE.Vector3;
}

export interface TreeShaderUniforms {
  uTreeTime: { value: number };
  uWindStrength: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHemiSkyColor: { value: THREE.Color };
  uHemiGroundColor: { value: THREE.Color };
  uAmbientColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uFogDensity: { value: number };
  uFogMode: { value: number };
  uLod0FadeStart: { value: number };
  uLod0Dist: { value: number };
  uLod1FadeStart: { value: number };
  uLod1Dist: { value: number };
  uMaxFadeStart: { value: number };
  uMaxPropDist: { value: number };
  uShadowFadeStart: { value: number };
  uShadowFadeEnd: { value: number };
  uClassifyMargin: { value: number };
  uNightBlend: { value: number };
  uCameraPos: { value: THREE.Vector3 };
  uImpostorFastDist: { value: number };
  uImpostorThinStart: { value: number };
  uImpostorThinEnd: { value: number };
  uDebugLodColors: { value: number };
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

export interface TreeMaterialSet {
  uniforms: TreeShaderUniforms;
  lod0Material: THREE.MeshLambertMaterial;
  lod1Material: THREE.MeshLambertMaterial;
  depthMaterial: THREE.MeshDepthMaterial;
  lod0DepthMaterial: THREE.MeshDepthMaterial;
  lod1ShadowDepthMaterial: THREE.MeshDepthMaterial;
  shadowOnlyMaterial: THREE.MeshBasicMaterial;
  createImpostorMaterial: (
    colorAtlas: THREE.Texture,
    normalAtlas: THREE.Texture,
    layout: ImpostorAtlasLayout
  ) => THREE.ShaderMaterial;
  setDebugLodColors: (enabled: boolean) => void;
  getDebugLodColors: () => boolean;
  setLampLightmap: (source: LampPoolLightmapUniforms | null) => void;
  syncLampLightmap: () => void;
  updateEnvironment: (params: TreeEnvironmentParams) => void;
  dispose: () => void;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

export function treeSmoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** JS mirror of GLSL `treeInterleavedGradientNoise(gl_FragCoord.xy)`. */
export function treeInterleavedGradientNoise(fragX: number, fragY: number): number {
  return fract(52.9829189 * fract(fragX * 0.06711056 + fragY * 0.00583715));
}

/**
 * Deterministic CPU integer hash computing a per-tree seed in [0, 1) from
 * `(tileKeyHash, origTreeIdx)`. Passed to GPU as instanced attribute `aLodSeed`
 * and forwarded with `flat` interpolation so LOD0, LOD1, shadow-only LOD1,
 * and LOD2 impostors share the exact same bit-for-bit threshold per tree.
 */
export function computeTreeLodSeed(tileKeyHash: number, origTreeIdx: number): number {
  let h = (Math.imul(tileKeyHash >>> 0, 2654435761) ^ Math.imul((origTreeIdx + 1) | 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** JS mirror of GLSL `treeLodThreshold(gl_FragCoord.xy, vLodSeed)`. */
export function treeLodThreshold(
  fragX: number,
  fragY: number,
  lodSeed: number
): number {
  return fract(treeInterleavedGradientNoise(fragX, fragY) + lodSeed);
}

/** JS mirror of the complementary shadow dither rules driven by main camera distance. */
export function evalTreeShadowComplementaryPass(
  isLod0: boolean,
  camDistM: number,
  u: number,
  lod0FadeStart = TREE_LOD0_FADE_START_M,
  lod0Dist = TREE_LOD0_DIST_M,
  shadowFadeStart = TREE_SHADOW_FADE_START_M,
  shadowFadeEnd = TREE_SHADOW_FADE_END_M
): boolean {
  const f0 = treeSmoothstep(lod0FadeStart, lod0Dist, camDistM);
  if (isLod0) {
    return u >= f0;
  }
  const fFade = treeSmoothstep(shadowFadeStart, shadowFadeEnd, camDistM);
  return u < f0 && u >= fFade;
}

/**
 * JS mirror of the complementary per-pixel LOD discard rules used in the shaders:
 * - Near LOD passes iff `u >= f`
 * - Far LOD passes iff `u < f`
 */
export function evalTreeLodComplementaryPass(
  lod: 0 | 1 | 2,
  distM: number,
  u: number,
  lod0FadeStart = TREE_LOD0_FADE_START_M,
  lod0Dist = TREE_LOD0_DIST_M,
  lod1FadeStart = TREE_LOD1_FADE_START_M,
  lod1Dist = TREE_LOD1_DIST_M,
  maxFadeStart = TREE_MAX_FADE_START_M,
  maxDist = TREE_MAX_PROP_DIST_M
): boolean {
  const f0 = treeSmoothstep(lod0FadeStart, lod0Dist, distM);
  const f1 = treeSmoothstep(lod1FadeStart, lod1Dist, distM);
  const fMax = treeSmoothstep(maxFadeStart, maxDist, distM);
  if (lod === 0) {
    return u >= f0;
  }
  if (lod === 1) {
    return u < f0 && u >= f1;
  }
  return u < f1 && u >= fMax;
}

/**
 * JS mirror of the exact linear radiance formula shared by LOD0, LOD1, and impostor:
 * Three.js Lambert diffuse (`directDiffuse + indirectDiffuse` with `RECIPROCAL_PI`)
 * plus matching backlit translucency (`0.65 * (1 - nightBlend) * RECIPROCAL_PI`)
 * and optional Three.js view-space Fog / FogExp2.
 */
export function evalTreeLitColor(params: {
  albedoR: number;
  albedoG: number;
  albedoB: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  sunDirX: number;
  sunDirY: number;
  sunDirZ: number;
  sunR: number;
  sunG: number;
  sunB: number;
  hemiSkyR: number;
  hemiSkyG: number;
  hemiSkyB: number;
  hemiGroundR: number;
  hemiGroundG: number;
  hemiGroundB: number;
  ambientR?: number;
  ambientG?: number;
  ambientB?: number;
  viewDirX: number;
  viewDirY: number;
  viewDirZ: number;
  nightBlend: number;
  fogMode?: TreeFogMode;
  fogR?: number;
  fogG?: number;
  fogB?: number;
  fogNear?: number;
  fogFar?: number;
  fogDensity?: number;
  fogDepth?: number;
}): [number, number, number] {
  const ndl = Math.max(0, params.normalX * params.sunDirX + params.normalY * params.sunDirY + params.normalZ * params.sunDirZ);
  const hemiT = params.normalY * 0.5 + 0.5;
  const hR = params.hemiGroundR + (params.hemiSkyR - params.hemiGroundR) * hemiT;
  const hG = params.hemiGroundG + (params.hemiSkyG - params.hemiGroundG) * hemiT;
  const hB = params.hemiGroundB + (params.hemiSkyB - params.hemiGroundB) * hemiT;
  const ambR = params.ambientR ?? 0;
  const ambG = params.ambientG ?? 0;
  const ambB = params.ambientB ?? 0;

  const vDotS = Math.max(0, params.viewDirX * params.sunDirX + params.viewDirY * params.sunDirY + params.viewDirZ * params.sunDirZ);
  const backLight = Math.pow(vDotS, 3) * TREE_BACKLIGHT_STRENGTH * (1 - params.nightBlend);
  const sunScale = (ndl + backLight) * TREE_RECIPROCAL_PI;

  let outR = params.albedoR * (params.sunR * sunScale + (hR + ambR) * TREE_RECIPROCAL_PI);
  let outG = params.albedoG * (params.sunG * sunScale + (hG + ambG) * TREE_RECIPROCAL_PI);
  let outB = params.albedoB * (params.sunB * sunScale + (hB + ambB) * TREE_RECIPROCAL_PI);

  const fogMode = params.fogMode ?? 0;
  const fogDepth = params.fogDepth ?? 0;
  let fogFactor = 0;
  if (fogMode === 2) {
    const d = params.fogDensity ?? 0;
    fogFactor = 1 - Math.exp(-d * d * fogDepth * fogDepth);
  } else if (fogMode === 1) {
    fogFactor = treeSmoothstep(params.fogNear ?? 0, params.fogFar ?? 1, fogDepth);
  }
  if (fogFactor > 0) {
    outR = outR + ((params.fogR ?? 0) - outR) * fogFactor;
    outG = outG + ((params.fogG ?? 0) - outG) * fogFactor;
    outB = outB + ((params.fogB ?? 0) - outB) * fogFactor;
  }
  return [outR, outG, outB];
}

const WIND_GLSL_COMMON = /* glsl */ `
attribute float aWindWeight;
attribute float aIsLeaf;
attribute float aLodSeed;
uniform float uTreeTime;
uniform float uWindStrength;
uniform vec3 uCameraPos;
varying float vIsLeaf;
varying vec3 vTreeWorldPos;
flat varying float vLodSeed;
flat varying float vLodCamDist;
`;

const WIND_GLSL_BEGIN_VERTEX = /* glsl */ `
#include <begin_vertex>
vIsLeaf = aIsLeaf;
vec3 treeInstOrigin = vec3(0.0);
#ifdef USE_INSTANCING
  treeInstOrigin = instanceMatrix[3].xyz;
#endif
vLodSeed = aLodSeed;
vLodCamDist = length(treeInstOrigin.xz - uCameraPos.xz);
float treePhase = aLodSeed * 6.2831853;
float swayPrimary = sin(uTreeTime * 1.45 + treePhase + transformed.y * 0.22);
float swaySecondary = cos(uTreeTime * 2.35 + treePhase * 1.7 + transformed.x * 0.55 + transformed.z * 0.45);
float gustArg = mod(dot(treeInstOrigin.xz, vec2(0.015, 0.011)), 6.2831853);
float gust = 0.72 + 0.28 * sin(uTreeTime * 0.42 + gustArg);
float windAmp = uWindStrength * aWindWeight * gust;
transformed.x += (swayPrimary * 0.14 + swaySecondary * 0.05) * windAmp;
transformed.z += (swaySecondary * 0.11 + swayPrimary * 0.04) * windAmp;
transformed.y += sin(uTreeTime * 2.9 + treePhase + transformed.x * 0.8) * 0.025 * windAmp * aIsLeaf;
`;

const WIND_ONLY_GLSL_COMMON = /* glsl */ `
attribute float aWindWeight;
attribute float aIsLeaf;
uniform float uTreeTime;
uniform float uWindStrength;
varying float vIsLeaf;
`;

const WIND_ONLY_GLSL_BEGIN_VERTEX = /* glsl */ `
#include <begin_vertex>
vIsLeaf = aIsLeaf;
float swayPrimary = sin(uTreeTime * 1.45 + transformed.y * 0.22);
float swaySecondary = cos(uTreeTime * 2.35 + transformed.x * 0.55 + transformed.z * 0.45);
float windAmp = uWindStrength * aWindWeight * 0.78;
transformed.x += (swayPrimary * 0.14 + swaySecondary * 0.05) * windAmp;
transformed.z += (swaySecondary * 0.11 + swayPrimary * 0.04) * windAmp;
transformed.y += sin(uTreeTime * 2.9 + transformed.x * 0.8) * 0.025 * windAmp * aIsLeaf;
`;

const WORLD_POS_GLSL_PROJECT = /* glsl */ `
#include <project_vertex>
#ifdef USE_INSTANCING
  vTreeWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vTreeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
`;

const WORLD_POS_AND_NORM_GLSL_PROJECT = /* glsl */ `
#include <project_vertex>
vec3 treeObjN = objectNormal;
#ifdef USE_INSTANCING
  vTreeWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  treeObjN = mat3(instanceMatrix) * treeObjN;
#else
  vTreeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
float treeNormLenSq = dot(treeObjN, treeObjN);
vec3 treeWorldN = treeNormLenSq > 1e-6 ? mat3(modelMatrix) * treeObjN : vec3(0.0, 1.0, 0.0);
float treeWorldNLenSq = dot(treeWorldN, treeWorldN);
vTreeWorldNorm = treeWorldNLenSq > 1e-6 ? treeWorldN * inversesqrt(treeWorldNLenSq) : vec3(0.0, 1.0, 0.0);
`;

const COMPLEMENTARY_DITHER_GLSL = /* glsl */ `
float treeInterleavedGradientNoise(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

float treeLodThreshold(vec2 fragCoord, float lodSeed) {
  return fract(treeInterleavedGradientNoise(fragCoord) + lodSeed);
}
`;

const TREE_LAMP_MAP_DECL_GLSL = /* glsl */ `
uniform sampler2D tLampPool;
uniform sampler2D tLampHeight;
uniform vec2 uLampMapOrigin;
uniform float uLampMapInvSize;
uniform float uLampMapRes;
uniform float uLampMapBaseY;
uniform float uLampMapOpacity;
uniform float uLampMapFadeStart;
uniform float uLampMapFadeEnd;
uniform vec3 uLampMapColor;
uniform vec3 uLampMapCoreColor;

float treeDecodeLampY(vec2 rg) {
  float hi = floor(rg.r * 255.0 + 0.5);
  float lo = floor(rg.g * 255.0 + 0.5);
  float raw = hi * 256.0 + lo;
  return raw < 0.5 ? -99999.0 : (uLampMapBaseY + (raw - 1.0) * 0.03125);
}
`;

function buildTreeLampLightmapSampleGlsl(params: {
  worldPosExpr: string;
  worldNormExpr: string;
  albedoExpr: string;
  targetAccumExpr: string;
  isImpostor: boolean;
}): string {
  const leafFactorExpr = params.isImpostor ? '0.88' : 'step(0.5, vIsLeaf)';
  const bandCode = params.isImpostor
    ? `float b0 = y0 < -9000.0 ? 0.0 : (dy0 >= 0.0 ? (1.0 - smoothstep(4.8, 11.5, dy0)) : (1.0 - smoothstep(0.60, 1.0, -dy0 / 1.85)));
       float b1 = y1 < -9000.0 ? 0.0 : (dy1 >= 0.0 ? (1.0 - smoothstep(4.8, 11.5, dy1)) : (1.0 - smoothstep(0.60, 1.0, -dy1 / 1.85)));`
    : `float topFade0 = mix(8.2, 11.5, treeIsLeaf);
       float knee0 = mix(3.8, 4.8, treeIsLeaf);
       float b0 = y0 < -9000.0 ? 0.0 : (dy0 >= 0.0 ? (1.0 - smoothstep(knee0, topFade0, dy0)) : (1.0 - smoothstep(0.60, 1.0, -dy0 / 1.85)));
       float b1 = y1 < -9000.0 ? 0.0 : (dy1 >= 0.0 ? (1.0 - smoothstep(knee0, topFade0, dy1)) : (1.0 - smoothstep(0.60, 1.0, -dy1 / 1.85)));`;
  return /* glsl */ `
    if (uLampMapOpacity > 0.005) {
      vec3 tlmToCam = uCameraPos - ${params.worldPosExpr};
      float tlmDistSq = dot(tlmToCam, tlmToCam);
      float tlmFadeEndSq = uLampMapFadeEnd * uLampMapFadeEnd;
      if (tlmDistSq < tlmFadeEndSq) {
        vec2 tlmUv = (${params.worldPosExpr}.xz - uLampMapOrigin) * uLampMapInvSize;
        if (tlmUv.x > 0.0 && tlmUv.x < 1.0 && tlmUv.y > 0.0 && tlmUv.y < 1.0) {
          float treeIsLeaf = ${leafFactorExpr};
          vec2 tlmFc = tlmUv * uLampMapRes - 0.5;
          vec2 tlmBase = floor(tlmFc);
          vec2 tlmF = tlmFc - tlmBase;
          float tlmInvRes = 1.0 / uLampMapRes;
          float tlmGlow = 0.0;
          float tlmCore = 0.0;
          float tlmDySum = 0.0;
          float tlmDyW = 0.0;
          for (int j = 0; j < 2; j++) {
            float wj = j == 0 ? (1.0 - tlmF.y) : tlmF.y;
            for (int i = 0; i < 2; i++) {
              float bw = (i == 0 ? (1.0 - tlmF.x) : tlmF.x) * wj;
              vec2 tuv = clamp((tlmBase + vec2(float(i), float(j)) + 0.5) * tlmInvRes, 0.0, 1.0);
              vec4 tp = texture2D(tLampPool, tuv);
              vec4 th = texture2D(tLampHeight, tuv);
              float y0 = treeDecodeLampY(th.rg);
              float y1 = treeDecodeLampY(th.ba);
              float dy0 = ${params.worldPosExpr}.y - y0;
              float dy1 = ${params.worldPosExpr}.y - y1;
              ${bandCode}
              float g0 = tp.r * b0;
              float g1 = tp.b * b1;
              float gSum = g0 + g1;
              tlmGlow += gSum * bw;
              tlmCore += max(tp.g * b0, tp.a * b1) * bw;
              if (gSum > 0.001) {
                tlmDySum += (max(dy0, 0.0) * g0 + max(dy1, 0.0) * g1) * bw;
                tlmDyW += gSum * bw;
              }
            }
          }
          if (tlmGlow > 0.004) {
            float tlmAvgDy = tlmDyW > 0.001 ? (tlmDySum / tlmDyW) : 0.0;
            float tlmCamFade = 1.0 - smoothstep(uLampMapFadeStart, uLampMapFadeEnd, sqrt(tlmDistSq));
            vec3 tlmN = ${params.worldNormExpr};
            float tlmDownFace = clamp(-tlmN.y * 0.5 + 0.5, 0.0, 1.0);
            // Underside leaves glow strongly from lamps below; bark keeps restrained wrap
            float tlmLeafWrap = mix(0.62, 1.18, tlmDownFace);
            float tlmBarkWrap = mix(0.48, 0.94, clamp(-tlmN.y * 0.35 + 0.65, 0.0, 1.0));
            float tlmFacing = mix(tlmBarkWrap, tlmLeafWrap, treeIsLeaf);
            // Soft outer canopy spread without extra texture taps
            float tlmSoftGlow = mix(tlmGlow, pow(clamp(tlmGlow, 0.0, 1.0), 0.80), treeIsLeaf);
            // Gentle height-weighted bounce so lower/mid leaves glow warmer than high crown tips
            float tlmCrownGrad = mix(1.0, 0.72, smoothstep(2.2, 9.2, tlmAvgDy));
            float tlmAmt = min(tlmSoftGlow, 1.0) * uLampMapOpacity * tlmCamFade * tlmFacing * tlmCrownGrad;
            vec3 tlmCol = mix(uLampMapColor, uLampMapCoreColor, clamp(tlmCore * 0.68, 0.0, 1.0));
            // Translucent warm chlorophyll bounce inside illuminated leaves vs muted bark diffuse
            float tlmCoreH = 1.0 - smoothstep(1.8, 7.2, tlmAvgDy);
            vec3 tlmBarkSurf = ${params.albedoExpr} * 1.42 + vec3(0.03);
            vec3 tlmLeafSubsurf = (${params.albedoExpr} * vec3(1.12, 1.38, 0.42) + vec3(0.04, 0.06, 0.01)) * (tlmCore * tlmCoreH * 0.88);
            vec3 tlmLeafSurf = ${params.albedoExpr} * 2.15 + vec3(0.05, 0.075, 0.015) + tlmLeafSubsurf;
            vec3 tlmSurf = mix(tlmBarkSurf, tlmLeafSurf, treeIsLeaf);
            ${params.targetAccumExpr} += tlmCol * tlmSurf * tlmAmt * mix(1.08, 1.32, treeIsLeaf);
          }
        }
      }
    }
  `;
}

export function createTreeMaterialSet(
  foliageAtlas: THREE.Texture,
  enableAlphaToCoverage: boolean
): TreeMaterialSet {
  const dummyLampTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  dummyLampTex.needsUpdate = true;
  const dummyLampHeightTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  dummyLampHeightTex.needsUpdate = true;
  let lampLightmapSource: LampPoolLightmapUniforms | null = null;

  const uniforms: TreeShaderUniforms = {
    uTreeTime: { value: 0 },
    uWindStrength: { value: 0.45 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.42).normalize() },
    uSunColor: { value: new THREE.Color(0xfff1d6) },
    uHemiSkyColor: { value: new THREE.Color(0x9bc7f0) },
    uHemiGroundColor: { value: new THREE.Color(0x4a5038) },
    uAmbientColor: { value: new THREE.Color(0x000000) },
    uFogColor: { value: new THREE.Color(0xbfd4e8) },
    uFogNear: { value: 520 },
    uFogFar: { value: 2450 },
    uFogDensity: { value: 0.00045 },
    uFogMode: { value: 2 },
    uLod0FadeStart: { value: TREE_LOD0_FADE_START_M },
    uLod0Dist: { value: TREE_LOD0_DIST_M },
    uLod1FadeStart: { value: TREE_LOD1_FADE_START_M },
    uLod1Dist: { value: TREE_LOD1_DIST_M },
    uMaxFadeStart: { value: TREE_MAX_FADE_START_M },
    uMaxPropDist: { value: TREE_MAX_PROP_DIST_M },
    uShadowFadeStart: { value: TREE_SHADOW_FADE_START_M },
    uShadowFadeEnd: { value: TREE_SHADOW_FADE_END_M },
    uClassifyMargin: { value: TREE_CLASSIFY_MARGIN_M },
    uNightBlend: { value: 0 },
    uCameraPos: { value: new THREE.Vector3() },
    uImpostorFastDist: { value: 550 },
    uImpostorThinStart: { value: 600 },
    uImpostorThinEnd: { value: 1450 },
    uDebugLodColors: { value: 0 },
    tLampPool: { value: dummyLampTex },
    tLampHeight: { value: dummyLampHeightTex },
    uLampMapOrigin: { value: new THREE.Vector2(0, 0) },
    uLampMapInvSize: { value: 1 / 864 },
    uLampMapRes: { value: 1 },
    uLampMapBaseY: { value: 0 },
    uLampMapOpacity: { value: 0 },
    uLampMapFadeStart: { value: 210 },
    uLampMapFadeEnd: { value: 380 },
    uLampMapColor: { value: new THREE.Color(0xffc96b) },
    uLampMapCoreColor: { value: new THREE.Color(0xffe4a8) },
  };

  const syncLampLightmap = (): void => {
    if (!lampLightmapSource) return;
    uniforms.tLampPool.value = lampLightmapSource.tLampPool.value;
    uniforms.tLampHeight.value = lampLightmapSource.tLampHeight.value;
    uniforms.uLampMapOrigin.value.copy(lampLightmapSource.uLampMapOrigin.value);
    uniforms.uLampMapInvSize.value = lampLightmapSource.uLampMapInvSize.value;
    uniforms.uLampMapRes.value = lampLightmapSource.uLampMapRes.value;
    uniforms.uLampMapBaseY.value = lampLightmapSource.uLampMapBaseY.value;
    uniforms.uLampMapOpacity.value = lampLightmapSource.uLampMapOpacity.value;
    uniforms.uLampMapFadeStart.value = lampLightmapSource.uLampMapFadeStart.value;
    uniforms.uLampMapFadeEnd.value = lampLightmapSource.uLampMapFadeEnd.value;
    uniforms.uLampMapColor.value.copy(lampLightmapSource.uLampMapColor.value);
    uniforms.uLampMapCoreColor.value.copy(lampLightmapSource.uLampMapCoreColor.value);
  };

  const setLampLightmap = (source: LampPoolLightmapUniforms | null): void => {
    lampLightmapSource = source;
    if (!source) {
      uniforms.tLampPool.value = dummyLampTex;
      uniforms.tLampHeight.value = dummyLampHeightTex;
      uniforms.uLampMapRes.value = 1;
      uniforms.uLampMapOpacity.value = 0;
      return;
    }
    syncLampLightmap();
  };

  const makeLodMaterial = (lodMode: 0 | 1): THREE.MeshLambertMaterial => {
    const debugColorGlsl = lodMode === 0 ? 'vec3(0.95, 0.14, 0.14)' : 'vec3(0.98, 0.85, 0.12)';
    const mat = new THREE.MeshLambertMaterial({
      map: foliageAtlas,
      vertexColors: true,
      alphaTest: 0.5,
      alphaToCoverage: enableAlphaToCoverage,
      side: THREE.DoubleSide,
      fog: true,
    });
    mat.customProgramCacheKey = () =>
      `aburra_tree_lambert_v4_lod${lodMode}_${enableAlphaToCoverage ? 'a2c' : 'cut'}`;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTreeTime = uniforms.uTreeTime;
      shader.uniforms.uWindStrength = uniforms.uWindStrength;
      shader.uniforms.uSunDir = uniforms.uSunDir;
      shader.uniforms.uSunColor = uniforms.uSunColor;
      shader.uniforms.uLod0FadeStart = uniforms.uLod0FadeStart;
      shader.uniforms.uLod0Dist = uniforms.uLod0Dist;
      shader.uniforms.uLod1FadeStart = uniforms.uLod1FadeStart;
      shader.uniforms.uLod1Dist = uniforms.uLod1Dist;
      shader.uniforms.uNightBlend = uniforms.uNightBlend;
      shader.uniforms.uCameraPos = uniforms.uCameraPos;
      shader.uniforms.uDebugLodColors = uniforms.uDebugLodColors;
      shader.uniforms.tLampPool = uniforms.tLampPool;
      shader.uniforms.tLampHeight = uniforms.tLampHeight;
      shader.uniforms.uLampMapOrigin = uniforms.uLampMapOrigin;
      shader.uniforms.uLampMapInvSize = uniforms.uLampMapInvSize;
      shader.uniforms.uLampMapRes = uniforms.uLampMapRes;
      shader.uniforms.uLampMapBaseY = uniforms.uLampMapBaseY;
      shader.uniforms.uLampMapOpacity = uniforms.uLampMapOpacity;
      shader.uniforms.uLampMapFadeStart = uniforms.uLampMapFadeStart;
      shader.uniforms.uLampMapFadeEnd = uniforms.uLampMapFadeEnd;
      shader.uniforms.uLampMapColor = uniforms.uLampMapColor;
      shader.uniforms.uLampMapCoreColor = uniforms.uLampMapCoreColor;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${WIND_GLSL_COMMON}\nvarying vec3 vTreeWorldNorm;`)
        .replace('#include <begin_vertex>', WIND_GLSL_BEGIN_VERTEX)
        .replace('#include <project_vertex>', WORLD_POS_AND_NORM_GLSL_PROJECT);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uLod0FadeStart;
uniform float uLod0Dist;
uniform float uLod1FadeStart;
uniform float uLod1Dist;
uniform float uNightBlend;
uniform vec3 uCameraPos;
uniform float uDebugLodColors;
varying float vIsLeaf;
varying vec3 vTreeWorldPos;
varying vec3 vTreeWorldNorm;
flat varying float vLodSeed;
flat varying float vLodCamDist;
${COMPLEMENTARY_DITHER_GLSL}
${TREE_LAMP_MAP_DECL_GLSL}`
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          // Complementary IGN screen-space dithered LOD crossfade using flat per-tree seed & distance
          float lodU = treeLodThreshold(gl_FragCoord.xy, vLodSeed);
          ${
            lodMode === 0
              ? `float lodF0 = smoothstep(uLod0FadeStart, uLod0Dist, vLodCamDist);
                 if (lodU < lodF0) discard;`
              : `float lodF0 = smoothstep(uLod0FadeStart, uLod0Dist, vLodCamDist);
                 float lodF1 = smoothstep(uLod1FadeStart, uLod1Dist, vLodCamDist);
                 if (lodU >= lodF0 || lodU < lodF1) discard;`
          }
          #ifdef USE_ALPHATEST
            #ifdef ALPHA_TO_COVERAGE
              float leafAlphaFw = fwidth(diffuseColor.a);
              if (vIsLeaf > 0.5) {
                diffuseColor.a = smoothstep(alphaTest, alphaTest + max(leafAlphaFw, 1e-4), diffuseColor.a);
                if (diffuseColor.a == 0.0) discard;
              }
            #else
              if (vIsLeaf > 0.5) {
                #include <alphatest_fragment>
              }
            #endif
          #endif
          `
        )
        .replace(
          '#include <lights_fragment_end>',
          /* glsl */ `
          #include <lights_fragment_end>
          // Identical backlit translucency factor to impostor shader (0.65 * dayFactor * RECIPROCAL_PI)
          if (vIsLeaf > 0.5) {
            vec3 treeViewDir = normalize(vTreeWorldPos - uCameraPos);
            float backLight = pow(max(dot(treeViewDir, uSunDir), 0.0), 3.0);
            float dayFactor = 1.0 - uNightBlend;
            reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * (backLight * 0.65 * dayFactor * RECIPROCAL_PI);
          }
          ${buildTreeLampLightmapSampleGlsl({
            worldPosExpr: 'vTreeWorldPos',
            worldNormExpr: '(gl_FrontFacing ? normalize(vTreeWorldNorm) : -normalize(vTreeWorldNorm))',
            albedoExpr: 'diffuseColor.rgb',
            targetAccumExpr: 'reflectedLight.directDiffuse',
            isImpostor: false,
          })}
          if (uDebugLodColors > 0.5) {
            reflectedLight.directDiffuse = ${debugColorGlsl} * 0.65;
            reflectedLight.indirectDiffuse = ${debugColorGlsl} * 0.35;
          }
          `
        );
    };

    return mat;
  };

  const lod0Material = makeLodMaterial(0);
  const lod1Material = makeLodMaterial(1);

  // Plain wind-only depth material for non-instanced nursery preview trees
  const depthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: foliageAtlas,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
  depthMaterial.customProgramCacheKey = () => 'aburra_tree_depth_wind_preview';
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeTime = uniforms.uTreeTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_ONLY_GLSL_COMMON}`)
      .replace('#include <begin_vertex>', WIND_ONLY_GLSL_BEGIN_VERTEX);
  };

  // Complementary shadow depth materials driven by MAIN camera position (uCameraPos), NOT light camera
  const makeLodDepthMaterial = (isLod0: boolean): THREE.MeshDepthMaterial => {
    const mat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: foliageAtlas,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    mat.customProgramCacheKey = () => `aburra_tree_depth_v3_${isLod0 ? 'lod0' : 'lod1shadow'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTreeTime = uniforms.uTreeTime;
      shader.uniforms.uWindStrength = uniforms.uWindStrength;
      shader.uniforms.uCameraPos = uniforms.uCameraPos;
      shader.uniforms.uLod0FadeStart = uniforms.uLod0FadeStart;
      shader.uniforms.uLod0Dist = uniforms.uLod0Dist;
      shader.uniforms.uShadowFadeStart = uniforms.uShadowFadeStart;
      shader.uniforms.uShadowFadeEnd = uniforms.uShadowFadeEnd;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${WIND_GLSL_COMMON}`)
        .replace('#include <begin_vertex>', WIND_GLSL_BEGIN_VERTEX)
        .replace('#include <project_vertex>', WORLD_POS_GLSL_PROJECT);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uLod0FadeStart;
uniform float uLod0Dist;
uniform float uShadowFadeStart;
uniform float uShadowFadeEnd;
varying float vIsLeaf;
flat varying float vLodSeed;
flat varying float vLodCamDist;
${COMPLEMENTARY_DITHER_GLSL}`
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          float shLodU = treeLodThreshold(gl_FragCoord.xy, vLodSeed);
          float shF0 = smoothstep(uLod0FadeStart, uLod0Dist, vLodCamDist);
          ${
            isLod0
              ? `if (shLodU < shF0) discard;`
              : `float shFadeOut = smoothstep(uShadowFadeStart, uShadowFadeEnd, vLodCamDist);
                 if (shLodU >= shF0 || shLodU < shFadeOut) discard;`
          }
          if (vIsLeaf > 0.5) {
            #include <alphatest_fragment>
          }
          `
        );
    };
    return mat;
  };

  const lod0DepthMaterial = makeLodDepthMaterial(true);
  const lod1ShadowDepthMaterial = makeLodDepthMaterial(false);

  const shadowOnlyMaterial = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });

  const impostorMaterials: THREE.ShaderMaterial[] = [];

  const createImpostorMaterial = (
    colorAtlas: THREE.Texture,
    normalAtlas: THREE.Texture,
    layout: ImpostorAtlasLayout
  ): THREE.ShaderMaterial => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColorAtlas: { value: colorAtlas },
        uNormalAtlas: { value: normalAtlas },
        uColorCols: { value: layout.colorCols },
        uColorRows: { value: layout.colorRows },
        uNormalCols: { value: layout.normalCols },
        uNormalRows: { value: layout.normalRows },
        uHorizViews: { value: layout.horizViews },
        uViewsPerModel: { value: layout.viewsPerModel },
        uColorVScale: { value: layout.colorVScale },
        uNormalVOffset: { value: layout.normalVOffset },
        uNormalVScale: { value: layout.normalVScale },
        uColorPadU: { value: 0.5 / Math.max(1, layout.atlasW) },
        uColorPadV: { value: 0.5 / Math.max(1, layout.atlasH) },
        uTreeTime: uniforms.uTreeTime,
        uWindStrength: uniforms.uWindStrength,
        uSunDir: uniforms.uSunDir,
        uSunColor: uniforms.uSunColor,
        uHemiSkyColor: uniforms.uHemiSkyColor,
        uHemiGroundColor: uniforms.uHemiGroundColor,
        uAmbientColor: uniforms.uAmbientColor,
        uFogColor: uniforms.uFogColor,
        uFogNear: uniforms.uFogNear,
        uFogFar: uniforms.uFogFar,
        uFogDensity: uniforms.uFogDensity,
        uFogMode: uniforms.uFogMode,
        uLod1FadeStart: uniforms.uLod1FadeStart,
        uLod1Dist: uniforms.uLod1Dist,
        uMaxFadeStart: uniforms.uMaxFadeStart,
        uMaxPropDist: uniforms.uMaxPropDist,
        uClassifyMargin: uniforms.uClassifyMargin,
        uNightBlend: uniforms.uNightBlend,
        uCameraPos: uniforms.uCameraPos,
        uImpostorFastDist: uniforms.uImpostorFastDist,
        uImpostorThinStart: uniforms.uImpostorThinStart,
        uImpostorThinEnd: uniforms.uImpostorThinEnd,
        uDebugLodColors: uniforms.uDebugLodColors,
        tLampPool: uniforms.tLampPool,
        tLampHeight: uniforms.tLampHeight,
        uLampMapOrigin: uniforms.uLampMapOrigin,
        uLampMapInvSize: uniforms.uLampMapInvSize,
        uLampMapRes: uniforms.uLampMapRes,
        uLampMapBaseY: uniforms.uLampMapBaseY,
        uLampMapOpacity: uniforms.uLampMapOpacity,
        uLampMapFadeStart: uniforms.uLampMapFadeStart,
        uLampMapFadeEnd: uniforms.uLampMapFadeEnd,
        uLampMapColor: uniforms.uLampMapColor,
        uLampMapCoreColor: uniforms.uLampMapCoreColor,
      },
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      vertexShader: /* glsl */ `
        attribute float aModelId;
        attribute float aTreeRotY;
        attribute vec2 aImpostorSize;
        attribute float aImpostorMinY;
        attribute vec3 aTintColor;
        attribute float aNoFade;
        attribute float aLodSeed;

        uniform float uTreeTime;
        uniform float uWindStrength;
        uniform float uColorCols;
        uniform float uColorRows;
        uniform float uNormalCols;
        uniform float uNormalRows;
        uniform float uHorizViews;
        uniform float uViewsPerModel;
        uniform float uColorVScale;
        uniform float uNormalVOffset;
        uniform float uNormalVScale;
        uniform float uColorPadU;
        uniform float uColorPadV;
        uniform float uLod1FadeStart;
        uniform float uMaxPropDist;
        uniform float uClassifyMargin;
        uniform vec3 uCameraPos;
        uniform float uImpostorFastDist;
        uniform float uImpostorThinStart;
        uniform float uImpostorThinEnd;

        varying vec2 vColorUvA;
        varying vec2 vColorUvB;
        varying vec2 vColorUvTop;
        varying vec2 vNormalUvA;
        varying vec2 vNormalUvB;
        varying vec2 vNormalUvTop;
        varying float vViewBlend;
        varying float vTopBlend;
        flat varying vec2 vYawCS_A;
        flat varying vec2 vYawCS_B;
        flat varying vec2 vTreeRotCS;
        varying vec3 vWorldPos;
        varying vec3 vTint;
        varying float vNoFade;
        varying float vFogDepth;
        flat varying float vLodSeed;
        flat varying float vLodCamDist;
        flat varying float vSingleView;
        varying vec3 vDomeNorm;
        varying float vCardUvY;

        vec2 impostorColorCellUv(float slotIdx, vec2 localUv) {
          float col = mod(slotIdx, uColorCols);
          float rowFromTop = floor(slotIdx / uColorCols);
          float rowUv = (uColorRows - 1.0) - rowFromTop;
          float cw = 1.0 / uColorCols;
          float ch = uColorVScale / uColorRows;
          vec2 cMin = vec2(col * cw + uColorPadU, rowUv * ch + uColorPadV);
          vec2 cMax = vec2((col + 1.0) * cw - uColorPadU, (rowUv + 1.0) * ch - uColorPadV);
          return mix(cMin, cMax, localUv);
        }

        vec2 impostorNormalCellUv(float slotIdx, vec2 localUv) {
          float col = mod(slotIdx, uNormalCols);
          float rowFromTop = floor(slotIdx / uNormalCols);
          float rowUv = (uNormalRows - 1.0) - rowFromTop;
          float cw = 1.0 / uNormalCols;
          float ch = uNormalVScale / uNormalRows;
          vec2 cMin = vec2(col * cw + uColorPadU, uNormalVOffset + rowUv * ch + uColorPadV);
          vec2 cMax = vec2((col + 1.0) * cw - uColorPadU, uNormalVOffset + (rowUv + 1.0) * ch - uColorPadV);
          return mix(cMin, cMax, localUv);
        }

        void main() {
          vec3 instOrigin = vec3(0.0);
          float instScale = 1.0;
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix[3].xyz;
            instScale = length(instanceMatrix[0].xyz);
          #endif

          vec2 toCamXZ = uCameraPos.xz - instOrigin.xz;
          float distXZ = length(toCamXZ);

          // Static impostor culling in vertex shader: collapse quad outside clip space when too close, too far, or freed
          float cullMin = uLod1FadeStart - uClassifyMargin;
          float cullMax = uMaxPropDist + uClassifyMargin;
          if (aImpostorSize.x <= 0.0 || (aNoFade < 0.5 && (distXZ < cullMin || distXZ > cullMax))) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          // Deterministic far-tree thinning before frustum/trig/fragment work (disabled at close range & zoomed out during binoculars).
          // Keep distant mountain and descending hillside slopes (gameY 380..920m+) lush while keeping flat valley urban cost unchanged.
          float thinBoost = 1.0;
          if (aNoFade < 0.5 && distXZ > uImpostorThinStart) {
            float thinT = smoothstep(uImpostorThinStart, uImpostorThinEnd, distXZ);
            float mtnFactor = smoothstep(380.0, 920.0, instOrigin.y);
            float minKeep = mix(0.35, 0.78, mtnFactor);
            float keepProb = mix(1.0, minKeep, thinT);
            if (aLodSeed > keepProb) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }
            float maxBoost = mix(1.18, 1.48, mtnFactor);
            thinBoost = mix(1.0, maxBoost, thinT);
          }

          float width = aImpostorSize.x * instScale * thinBoost;
          float height = aImpostorSize.y * instScale * thinBoost;

          // Exact clip-space frustum cull using active camera view/projection (works for binoculars & secondary cameras)
          vec3 instCenter = instOrigin + vec3(0.0, aImpostorMinY * instScale + height * 0.5, 0.0);
          vec3 mvCenter = (viewMatrix * vec4(instCenter, 1.0)).xyz;
          float impRad = max(width, height) * 0.75 + 4.0;
          if (mvCenter.z > impRad) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec4 clipC = projectionMatrix * vec4(mvCenter, 1.0);
          if (clipC.w > 0.0) {
            float padX = impRad * abs(projectionMatrix[0][0]);
            float padY = impRad * abs(projectionMatrix[1][1]);
            if (abs(clipC.x) > clipC.w + padX || abs(clipC.y) > clipC.w + padY) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }
          }

          float safeDistXZ = max(distXZ, 0.001);
          vec2 fwd2 = toCamXZ / safeDistXZ;
          vec3 fwdXZ = vec3(fwd2.x, 0.0, fwd2.y);
          vec3 cardRight = vec3(fwd2.y, 0.0, -fwd2.x);

          // Camera elevation angle: tilt card & blend to zenith view from 25 deg (0.4363 rad) to 70 deg (1.2217 rad)
          vec3 toCam3 = uCameraPos - instOrigin;
          float dist3 = max(length(toCam3), 0.001);
          float elevRad = asin(clamp(toCam3.y / dist3, -1.0, 1.0));
          float topBlend = smoothstep(0.4363323, 1.2217305, elevRad);

          vec3 cardUp = normalize(mix(vec3(0.0, 1.0, 0.0), -fwdXZ, topBlend));
          float cardH = mix(height, width, topBlend);
          float localY = mix(position.y, position.y - 0.5, topBlend);

          float isFar = (aNoFade < 0.5 && distXZ > uImpostorFastDist) ? 1.0 : 0.0;

          // Subtle top sway synced to global windStrength using per-tree seed (skipped on far impostors)
          float sway = 0.0;
          if (isFar < 0.5) {
            float phase = aLodSeed * 6.2831853;
            float topMask = clamp(position.y, 0.0, 1.0);
            sway = sin(uTreeTime * 1.2 + phase) * 0.14 * uWindStrength * topMask;
          }

          vec3 pivot = instOrigin + vec3(0.0, aImpostorMinY * instScale + height * 0.5 * topBlend, 0.0);
          vec3 worldPos = pivot + cardRight * (position.x * width + sway) + cardUp * (localY * cardH);

          // Pick horizontal azimuth view(s): single nearest view beyond uImpostorFastDist, dual blend closer
          float camAz = atan(fwd2.x, fwd2.y);
          float relAz = camAz - aTreeRotY;
          float normAz = fract(relAz / 6.2831853 + 1.0);
          float azFrac = normAz * uHorizViews;
          float baseSlot = aModelId * uViewsPerModel;
          float viewA;
          float viewB;
          float vBlend;
          if (isFar > 0.5) {
            viewA = mod(floor(azFrac + 0.5), uHorizViews);
            viewB = viewA;
            vBlend = 0.0;
          } else {
            float v0 = floor(azFrac);
            vBlend = azFrac - v0;
            viewA = mod(v0, uHorizViews);
            viewB = mod(v0 + 1.0, uHorizViews);
          }

          float slotA = baseSlot + viewA;
          vColorUvA = impostorColorCellUv(slotA, uv);
          vNormalUvA = impostorNormalCellUv(slotA, uv);
          if (isFar > 0.5) {
            vColorUvB = vColorUvA;
            vNormalUvB = vNormalUvA;
          } else {
            float slotB = baseSlot + viewB;
            vColorUvB = impostorColorCellUv(slotB, uv);
            vNormalUvB = impostorNormalCellUv(slotB, uv);
          }

          // Rotate zenith UV only when actually blending to the top view
          if (topBlend > 0.001) {
            float slotTop = baseSlot + uHorizViews; // index 8 = zenith view
            float topRot = camAz - aTreeRotY;
            vec2 cuv = uv - 0.5;
            float ctr = cos(topRot);
            float str = sin(topRot);
            vec2 topUv = clamp(vec2(cuv.x * ctr - cuv.y * str, cuv.x * str + cuv.y * ctr) + 0.5, 0.0, 1.0);
            vColorUvTop = impostorColorCellUv(slotTop, topUv);
            vNormalUvTop = impostorNormalCellUv(slotTop, topUv);
          } else {
            vColorUvTop = vColorUvA;
            vNormalUvTop = vNormalUvA;
          }

          vViewBlend = vBlend;
          vTopBlend = topBlend;
          float yawA = (viewA / uHorizViews) * 6.2831853 + aTreeRotY;
          float yawB = (viewB / uHorizViews) * 6.2831853 + aTreeRotY;
          vYawCS_A = vec2(cos(yawA), sin(yawA));
          vYawCS_B = isFar > 0.5 ? vYawCS_A : vec2(cos(yawB), sin(yawB));
          vTreeRotCS = topBlend > 0.001 ? vec2(cos(aTreeRotY), sin(aTreeRotY)) : vec2(1.0, 0.0);
          vWorldPos = worldPos;
          vTint = aTintColor;
          vNoFade = aNoFade;
          vLodSeed = aLodSeed;
          vLodCamDist = distXZ;
          vSingleView = isFar;
          vec2 domeXY = vec2(uv.x * 2.0 - 1.0, uv.y * 1.35 - 0.52);
          vDomeNorm = normalize(cardRight * (domeXY.x * 0.72) + cardUp * domeXY.y + fwdXZ * 0.48);
          vCardUvY = uv.y;

          vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        #define TREE_RECIPROCAL_PI 0.3183098861837907

        uniform sampler2D uColorAtlas;
        uniform sampler2D uNormalAtlas;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uHemiSkyColor;
        uniform vec3 uHemiGroundColor;
        uniform vec3 uAmbientColor;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        uniform float uFogDensity;
        uniform float uFogMode;
        uniform float uLod1FadeStart;
        uniform float uLod1Dist;
        uniform float uMaxFadeStart;
        uniform float uMaxPropDist;
        uniform float uNightBlend;
        uniform vec3 uCameraPos;
        uniform float uDebugLodColors;

        varying vec2 vColorUvA;
        varying vec2 vColorUvB;
        varying vec2 vColorUvTop;
        varying vec2 vNormalUvA;
        varying vec2 vNormalUvB;
        varying vec2 vNormalUvTop;
        varying float vViewBlend;
        varying float vTopBlend;
        flat varying vec2 vYawCS_A;
        flat varying vec2 vYawCS_B;
        flat varying vec2 vTreeRotCS;
        varying vec3 vWorldPos;
        varying vec3 vTint;
        varying float vNoFade;
        varying float vFogDepth;
        flat varying float vLodSeed;
        flat varying float vLodCamDist;
        flat varying float vSingleView;
        varying vec3 vDomeNorm;
        varying float vCardUvY;

        ${COMPLEMENTARY_DITHER_GLSL}
        ${TREE_LAMP_MAP_DECL_GLSL}

        vec3 decodeRotatedNormalCS(vec2 nUv, vec2 cs) {
          vec3 encN = texture2D(uNormalAtlas, nUv).rgb * 2.0 - 1.0;
          return normalize(vec3(
            encN.x * cs.x + encN.z * cs.y,
            max(encN.y, -0.35),
            -encN.x * cs.y + encN.z * cs.x
          ));
        }

        void main() {
          // Complementary IGN dither matches LOD1 bit-for-bit via flat vLodSeed & vLodCamDist
          if (vNoFade < 0.5) {
            if (vSingleView < 0.5) {
              float lodU = treeLodThreshold(gl_FragCoord.xy, vLodSeed);
              float f1 = smoothstep(uLod1FadeStart, uLod1Dist, vLodCamDist);
              float fMax = smoothstep(uMaxFadeStart, uMaxPropDist, vLodCamDist);
              if (lodU >= f1 || lodU < fMax) discard;
            } else if (vLodCamDist > uMaxFadeStart) {
              float lodU = treeLodThreshold(gl_FragCoord.xy, vLodSeed);
              float fMax = smoothstep(uMaxFadeStart, uMaxPropDist, vLodCamDist);
              if (lodU < fMax) discard;
            }
          }

          vec4 colA = texture2D(uColorAtlas, vColorUvA);
          vec4 finalSample = colA;
          if (vSingleView < 0.5) {
            vec4 colB = texture2D(uColorAtlas, vColorUvB);
            finalSample = mix(colA, colB, vViewBlend);
          }
          if (vTopBlend > 0.001) {
            vec4 topCol = texture2D(uColorAtlas, vColorUvTop);
            finalSample = mix(finalSample, topCol, vTopBlend);
          }
          if (finalSample.a < 0.5) discard;

          vec3 viewDir = normalize(vWorldPos - uCameraPos);
          vec3 N;
          if (vSingleView < 0.5) {
            vec3 nA = decodeRotatedNormalCS(vNormalUvA, vYawCS_A);
            vec3 nB = decodeRotatedNormalCS(vNormalUvB, vYawCS_B);
            N = normalize(mix(nA, nB, vViewBlend));
          } else {
            // Zero-texture-read 3D spherical dome normal gives rich canopy volume & shadows beyond uImpostorFastDist
            N = normalize(vDomeNorm);
          }
          if (vTopBlend > 0.001) {
            vec3 nTop = decodeRotatedNormalCS(vNormalUvTop, vTreeRotCS);
            N = normalize(mix(N, nTop, vTopBlend));
          }

          float farLushT = smoothstep(260.0, 950.0, vFogDepth);
          vec3 albedoRgb = finalSample.rgb * vTint;
          if (farLushT > 0.001) {
            // Counteract distant mipmap whitening & add canopy self-occlusion so far forests stay deep and lush
            float lum = dot(albedoRgb, vec3(0.2126, 0.7152, 0.0722));
            vec3 satAlbedo = mix(vec3(lum), albedoRgb, 1.0 + 0.28 * farLushT);
            float crownAo = mix(0.54, 0.96, smoothstep(0.06, 0.88, vCardUvY));
            float depthShade = mix(1.0, 0.58, farLushT) * mix(1.0, crownAo, farLushT);
            albedoRgb = max(satAlbedo * depthShade, vec3(0.0));
          }

          // Exact Three.js r155+ MeshLambertMaterial equation + translucency damped cleanly at long range
          float ndl = max(dot(N, uSunDir), 0.0);
          vec3 hemiIrradiance = mix(uHemiGroundColor, uHemiSkyColor, N.y * 0.5 + 0.5);
          float backLight = pow(max(dot(viewDir, uSunDir), 0.0), 3.0);
          float dayFactor = 1.0 - uNightBlend;
          float backLightStrength = mix(0.65, 0.10, farLushT);

          vec3 directDiffuse = albedoRgb * uSunColor * ((ndl + backLight * backLightStrength * dayFactor) * TREE_RECIPROCAL_PI);
          vec3 indirectDiffuse = albedoRgb * (hemiIrradiance + uAmbientColor) * TREE_RECIPROCAL_PI;
          vec3 outgoingLight = directDiffuse + indirectDiffuse;
          if (vSingleView < 0.5) {
            ${buildTreeLampLightmapSampleGlsl({
              worldPosExpr: 'vWorldPos',
              worldNormExpr: 'N',
              albedoExpr: 'albedoRgb',
              targetAccumExpr: 'outgoingLight',
              isImpostor: true,
            })}
          }

          if (uDebugLodColors > 0.5) {
            outgoingLight = vec3(0.18, 0.48, 0.98) * (0.65 + 0.35 * ndl);
          }

          // Apply Three.js Fog / FogExp2 in linear space BEFORE tone mapping & sRGB output
          // (exact pipeline parity with terrain/LOD0/LOD1; gentle daytime haze relief preserves rich crowns).
          float fogAtten = mix(1.0, 0.84, farLushT * dayFactor);
          if (uFogMode > 1.5) {
            float fogFactor = (1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth)) * fogAtten;
            outgoingLight = mix(outgoingLight, uFogColor, fogFactor);
          } else if (uFogMode > 0.5) {
            float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth) * fogAtten;
            outgoingLight = mix(outgoingLight, uFogColor, fogFactor);
          }

          gl_FragColor = vec4(outgoingLight, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    impostorMaterials.push(mat);
    return mat;
  };

  return {
    uniforms,
    lod0Material,
    lod1Material,
    depthMaterial,
    lod0DepthMaterial,
    lod1ShadowDepthMaterial,
    shadowOnlyMaterial,
    createImpostorMaterial,
    setDebugLodColors(enabled: boolean) {
      uniforms.uDebugLodColors.value = enabled ? 1.0 : 0.0;
    },
    getDebugLodColors() {
      return uniforms.uDebugLodColors.value > 0.5;
    },
    setLampLightmap,
    syncLampLightmap,
    updateEnvironment(params) {
      uniforms.uTreeTime.value = params.timeSec;
      uniforms.uWindStrength.value = params.windStrength;
      uniforms.uSunDir.value.copy(params.sunDir).normalize();
      const sunInt = params.sunIntensity ?? 1.0;
      uniforms.uSunColor.value.copy(params.sunColor).multiplyScalar(sunInt);
      const hemiInt = params.hemiIntensity ?? 1.0;
      uniforms.uHemiSkyColor.value.copy(params.hemiSkyColor).multiplyScalar(hemiInt);
      uniforms.uHemiGroundColor.value.copy(params.hemiGroundColor).multiplyScalar(hemiInt);
      if (params.ambientColor) {
        uniforms.uAmbientColor.value.copy(params.ambientColor).multiplyScalar(params.ambientIntensity ?? 1.0);
      } else {
        uniforms.uAmbientColor.value.setRGB(0, 0, 0);
      }
      uniforms.uFogColor.value.copy(params.fogColor);
      uniforms.uFogNear.value = params.fogNear;
      uniforms.uFogFar.value = params.fogFar;
      uniforms.uFogDensity.value = params.fogDensity ?? 0.0;
      uniforms.uFogMode.value = params.fogMode ?? 1;
      uniforms.uNightBlend.value = params.nightBlend;
      uniforms.uCameraPos.value.copy(params.cameraPos);
      syncLampLightmap();
    },
    dispose() {
      lod0Material.dispose();
      lod1Material.dispose();
      depthMaterial.dispose();
      lod0DepthMaterial.dispose();
      lod1ShadowDepthMaterial.dispose();
      shadowOnlyMaterial.dispose();
      for (const m of impostorMaterials) m.dispose();
      dummyLampTex.dispose();
      dummyLampHeightTex.dispose();
    },
  };
}
