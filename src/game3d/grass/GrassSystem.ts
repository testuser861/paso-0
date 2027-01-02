import * as THREE from 'three';
import type { LampPoolLightmapUniforms } from '../lampPoolLightmap';
import {
  sampleGradedHeightsYBilinear,
  sampleTileGrassMask,
  type TileGrassMask,
} from './grassMask';

export interface GrassTileEntry {
  key: string;
  centerX: number;
  centerZ: number;
  tileSizeM: number;
  heightBase: number;
  mask: TileGrassMask;
  gradedHeightsY: Float32Array;
}

export const MAX_GRASS_ENTITIES = 16;

const TRAIL_RES = 128;
const TRAIL_SIZE_M = 64;
const TRAIL_HALF_M = TRAIL_SIZE_M * 0.5;
const TRAIL_TEXEL_M = TRAIL_SIZE_M / TRAIL_RES; // 0.5m per texel
const TRAIL_INV_TEXEL = TRAIL_RES / TRAIL_SIZE_M; // 2.0
const TRAIL_INV_SIZE = 1 / TRAIL_SIZE_M;

export interface GrassEntityInteractor {
  x: number;
  y: number;
  z: number;
  /** World-space forward unit X (cos(heading)) */
  dirX: number;
  /** World-space forward unit Z (sin(heading)) */
  dirZ: number;
  /** World-space velocity X (m/s) */
  vx: number;
  /** World-space velocity Z (m/s) */
  vz: number;
  /** Oriented half-length along forward axis (0 for radial characters) */
  halfLen: number;
  /** Oriented half-width perpendicular to forward axis (or radius for characters) */
  halfWid: number;
  /** Interaction strength multiplier [0.4..1.4] */
  strength: number;
  /** True when elevated well above ground so jumps/stunts don't stamp phantom ground trails */
  airborne?: boolean;
}

export interface GrassSystemOptions {
  /** Lattice spacing between tufts in meters (default 1.45m). */
  cellSizeM?: number;
  /** Radius around camera where grass tufts are active (default 62m). */
  radiusM?: number;
  /** Start distance for smooth tip-down fade (default 38m). */
  fadeStartM?: number;
  /** End distance for smooth tip-down fade (default 62m). */
  fadeEndM?: number;
  /** Base altitude offset (manifest.heightBase, default 1300m). */
  heightBase?: number;
}

function hash2i(a: number, b: number, salt: number): number {
  let h =
    (Math.imul(a + 1013, 374761393) ^
      Math.imul(b + 2029, 668265263) ^
      Math.imul(salt + 17, 2246822519)) >>>
    0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, z: number, salt: number): number {
  const ix0 = Math.floor(x);
  const iz0 = Math.floor(z);
  const fx = x - ix0;
  const fz = z - iz0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const n00 = hash2i(ix0, iz0, salt);
  const n10 = hash2i(ix0 + 1, iz0, salt);
  const n01 = hash2i(ix0, iz0 + 1, salt);
  const n11 = hash2i(ix0 + 1, iz0 + 1, salt);
  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

/**
 * Builds a single curved, tapered 5-blade grass tuft geometry inspired by Breath of the Wild.
 * Normals are softly blended upward (+Y) so neighboring blades shade together like a velvety meadow carpet.
 * 25 vertices, 15 triangles per tuft — pivoted flush at y = 0.
 */
export function buildBotwTuftGeometry(): THREE.BufferGeometry {
  const bladeCount = 5;
  const vertsPerBlade = 5; // base L/R, mid L/R, tip
  const trisPerBlade = 3; // 2 lower tris + 1 tip tri

  const positions = new Float32Array(bladeCount * vertsPerBlade * 3);
  const normals = new Float32Array(bladeCount * vertsPerBlade * 3);
  const bladeT = new Float32Array(bladeCount * vertsPerBlade);
  const indices = new Uint16Array(bladeCount * trisPerBlade * 3);

  const upBlend = 0.80;
  const writeNorm = (vIdx: number, ox: number, oy: number, oz: number): void => {
    const nx = ox * (1 - upBlend);
    const ny = oy * (1 - upBlend) + upBlend;
    const nz = oz * (1 - upBlend);
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[vIdx * 3] = nx / len;
    normals[vIdx * 3 + 1] = ny / len;
    normals[vIdx * 3 + 2] = nz / len;
  };

  for (let b = 0; b < bladeCount; b++) {
    const angle = (b / bladeCount) * Math.PI * 2 + (b % 2 === 0 ? 0.16 : -0.14);
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    const sideX = -dirZ;
    const sideZ = dirX;

    // Slight radial root offset so tuft feels lush & organic up close
    const rootOff = b === 0 ? 0.04 : 0.18 + (b % 2) * 0.08;
    const rx = dirX * rootOff;
    const rz = dirZ * rootOff;

    const h = 0.56 + ((b * 37) % 11) * 0.028; // 0.56m .. 0.84m
    const halfBaseW = 0.075 + (b % 3) * 0.012;
    const halfMidW = halfBaseW * 0.62;
    const archMid = 0.14 + (b % 2) * 0.05;
    const archTip = 0.36 + (b % 3) * 0.07;

    const vBase = b * vertsPerBlade;
    const iBase = b * trisPerBlade * 3;

    // V0: base left
    positions[(vBase + 0) * 3] = rx - sideX * halfBaseW;
    positions[(vBase + 0) * 3 + 1] = -0.04; // tuck slightly into ground for zero floating gap
    positions[(vBase + 0) * 3 + 2] = rz - sideZ * halfBaseW;
    bladeT[vBase + 0] = 0.0;
    writeNorm(vBase + 0, dirX * 0.25, 1.0, dirZ * 0.25);

    // V1: base right
    positions[(vBase + 1) * 3] = rx + sideX * halfBaseW;
    positions[(vBase + 1) * 3 + 1] = -0.04;
    positions[(vBase + 1) * 3 + 2] = rz + sideZ * halfBaseW;
    bladeT[vBase + 1] = 0.0;
    writeNorm(vBase + 1, dirX * 0.25, 1.0, dirZ * 0.25);

    // V2: mid left
    positions[(vBase + 2) * 3] = rx + dirX * archMid - sideX * halfMidW;
    positions[(vBase + 2) * 3 + 1] = h * 0.54;
    positions[(vBase + 2) * 3 + 2] = rz + dirZ * archMid - sideZ * halfMidW;
    bladeT[vBase + 2] = 0.54;
    writeNorm(vBase + 2, dirX * 0.5, 0.88, dirZ * 0.5);

    // V3: mid right
    positions[(vBase + 3) * 3] = rx + dirX * archMid + sideX * halfMidW;
    positions[(vBase + 3) * 3 + 1] = h * 0.54;
    positions[(vBase + 3) * 3 + 2] = rz + dirZ * archMid + sideZ * halfMidW;
    bladeT[vBase + 3] = 0.54;
    writeNorm(vBase + 3, dirX * 0.5, 0.88, dirZ * 0.5);

    // V4: curved tapered tip
    positions[(vBase + 4) * 3] = rx + dirX * archTip;
    positions[(vBase + 4) * 3 + 1] = h;
    positions[(vBase + 4) * 3 + 2] = rz + dirZ * archTip;
    bladeT[vBase + 4] = 1.0;
    writeNorm(vBase + 4, dirX * 0.72, 0.7, dirZ * 0.72);

    indices[iBase + 0] = vBase + 0;
    indices[iBase + 1] = vBase + 1;
    indices[iBase + 2] = vBase + 2;

    indices[iBase + 3] = vBase + 1;
    indices[iBase + 4] = vBase + 3;
    indices[iBase + 5] = vBase + 2;

    indices[iBase + 6] = vBase + 2;
    indices[iBase + 7] = vBase + 3;
    indices[iBase + 8] = vBase + 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('aBladeT', new THREE.BufferAttribute(bladeT, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

const LAMP_Y_DECODE_GLSL = `
float grassDecodeLampY(vec2 rg) {
  return uLampMapBaseY + (rg.x * 255.0 + rg.y * 65280.0) * 0.05 - 50.0;
}
`;

/**
 * Single-draw-call GPU-animated Breath-of-the-Wild style instanced grass ring.
 * Uses MeshLambertMaterial so it natively receives global sun/moon/hemisphere/ambient lights,
 * cast shadows, horizon fog, ACES tone mapping, streetlamp night lightmap pools,
 * and ALL dynamic PointLights / SpotLights (headlights, fire, explosions, muzzle flashes, sirens).
 */
export class GrassSystem {
  readonly root: THREE.Group;
  private readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshLambertMaterial;
  private readonly dataAttr: THREE.InstancedBufferAttribute;
  private readonly dataArr: Float32Array;
  private readonly matArr: Float32Array;

  private readonly cellSizeM: number;
  private readonly radiusM: number;
  private readonly gridSide: number;
  private readonly halfCells: number;
  private readonly slotCount: number;
  private readonly slotGx: Int32Array;
  private readonly slotGz: Int32Array;
  private readonly slotActive: Uint8Array;

  private readonly tiles = new Map<string, GrassTileEntry>();
  private readonly uniforms: {
    uTime: { value: number };
    uWindStrength: { value: number };
    uWindDir: { value: THREE.Vector2 };
    uEntPosRad: { value: THREE.Vector4[] };
    uEntDirLen: { value: THREE.Vector4[] };
    uEntVelWid: { value: THREE.Vector4[] };
    uEntCount: { value: number };
    tBendTrail: { value: THREE.DataTexture };
    uTrailOrigin: { value: THREE.Vector2 };
    uTrailInvSize: { value: number };
    uCameraPos: { value: THREE.Vector3 };
    uFadeStart: { value: number };
    uFadeEnd: { value: number };
    uHeightBase: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uDayFactor: { value: number };
    tLampPool: { value: THREE.Texture | null };
    tLampHeight: { value: THREE.Texture | null };
    uLampMapOrigin: { value: THREE.Vector2 };
    uLampMapInvSize: { value: number };
    uLampMapRes: { value: number };
    uLampMapBaseY: { value: number };
    uLampMapOpacity: { value: number };
    uLampMapFadeStart: { value: number };
    uLampMapFadeEnd: { value: number };
    uLampMapColor: { value: THREE.Color };
    uLampMapCoreColor: { value: THREE.Color };
  };

  private lampLightmapSrc: LampPoolLightmapUniforms | null = null;
  private readonly dummyTex: THREE.DataTexture;
  private readonly trailData: Uint8Array;
  private readonly trailScratch: Uint8Array;
  private readonly trailTexture: THREE.DataTexture;
  private trailOrigTexX = Number.NaN;
  private trailOrigTexZ = Number.NaN;
  private trailDecayAcc = 0;
  private trailDirty = false;
  private activeTrailTexels = 0;
  private hasMultiEntities = false;
  private lastCenterCellX = Number.NaN;
  private lastCenterCellZ = Number.NaN;
  private tilesDirty = true;
  private disposed = false;
  private activeTufts = 0;

  constructor(options: GrassSystemOptions = {}) {
    this.cellSizeM = options.cellSizeM ?? 1.45;
    this.radiusM = options.radiusM ?? 62;
    this.halfCells = Math.ceil(this.radiusM / this.cellSizeM);
    this.gridSide = this.halfCells * 2 + 1;
    this.slotCount = this.gridSide * this.gridSide;
    this.slotGx = new Int32Array(this.slotCount).fill(0x7fffffff);
    this.slotGz = new Int32Array(this.slotCount).fill(0x7fffffff);
    this.slotActive = new Uint8Array(this.slotCount);

    this.dummyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
    this.dummyTex.needsUpdate = true;

    this.trailData = new Uint8Array(TRAIL_RES * TRAIL_RES * 4);
    this.trailScratch = new Uint8Array(TRAIL_RES * TRAIL_RES * 4);
    for (let i = 0; i < this.trailData.length; i += 4) {
      this.trailData[i] = 128;
      this.trailData[i + 1] = 128;
      this.trailData[i + 2] = 0;
      this.trailData[i + 3] = 255;
    }
    this.trailTexture = new THREE.DataTexture(
      this.trailData,
      TRAIL_RES,
      TRAIL_RES,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.trailTexture.minFilter = THREE.LinearFilter;
    this.trailTexture.magFilter = THREE.LinearFilter;
    this.trailTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.trailTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.trailTexture.generateMipmaps = false;
    this.trailTexture.needsUpdate = true;

    const entPosRad: THREE.Vector4[] = [];
    const entDirLen: THREE.Vector4[] = [];
    const entVelWid: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_GRASS_ENTITIES; i++) {
      entPosRad.push(new THREE.Vector4(0, -9999, 0, 0));
      entDirLen.push(new THREE.Vector4(1, 0, 0, 0));
      entVelWid.push(new THREE.Vector4(0, 0, 0.85, 0));
    }

    this.uniforms = {
      uTime: { value: 0 },
      uWindStrength: { value: 0.6 },
      uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
      uEntPosRad: { value: entPosRad },
      uEntDirLen: { value: entDirLen },
      uEntVelWid: { value: entVelWid },
      uEntCount: { value: 0 },
      tBendTrail: { value: this.trailTexture },
      uTrailOrigin: { value: new THREE.Vector2(-TRAIL_HALF_M, -TRAIL_HALF_M) },
      uTrailInvSize: { value: TRAIL_INV_SIZE },
      uCameraPos: { value: new THREE.Vector3() },
      uFadeStart: { value: options.fadeStartM ?? 38 },
      uFadeEnd: { value: options.fadeEndM ?? this.radiusM },
      uHeightBase: { value: options.heightBase ?? 1300 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.42).normalize() },
      uDayFactor: { value: 1.0 },
      tLampPool: { value: this.dummyTex },
      tLampHeight: { value: this.dummyTex },
      uLampMapOrigin: { value: new THREE.Vector2(0, 0) },
      uLampMapInvSize: { value: 1 / 256 },
      uLampMapRes: { value: 128 },
      uLampMapBaseY: { value: options.heightBase ?? 1300 },
      uLampMapOpacity: { value: 0 },
      uLampMapFadeStart: { value: 55 },
      uLampMapFadeEnd: { value: 120 },
      uLampMapColor: { value: new THREE.Color(0xffb464) },
      uLampMapCoreColor: { value: new THREE.Color(0xfff0cc) },
    };

    this.geometry = buildBotwTuftGeometry();
    this.dataArr = new Float32Array(this.slotCount * 4);
    this.dataAttr = new THREE.InstancedBufferAttribute(this.dataArr, 4);
    this.dataAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aGrassData', this.dataAttr);

    const u = this.uniforms;
    this.material = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.material.customProgramCacheKey = () => 'botw-grass-v2';
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          #define MAX_GRASS_ENTITIES ${MAX_GRASS_ENTITIES}
          attribute float aBladeT;
          attribute vec4 aGrassData;
          uniform float uTime;
          uniform float uWindStrength;
          uniform vec2 uWindDir;
          uniform vec4 uEntPosRad[MAX_GRASS_ENTITIES];
          uniform vec4 uEntDirLen[MAX_GRASS_ENTITIES];
          uniform vec4 uEntVelWid[MAX_GRASS_ENTITIES];
          uniform int uEntCount;
          uniform sampler2D tBendTrail;
          uniform vec2 uTrailOrigin;
          uniform float uTrailInvSize;
          uniform vec3 uCameraPos;
          uniform float uFadeStart;
          uniform float uFadeEnd;
          uniform float uHeightBase;
          varying float vBladeT;
          varying float vGust;
          varying float vTintSeed;
          varying float vElevMasl;
          varying vec3 vGrassWorldPos;
          varying vec3 vGrassUpNormal;
          varying float vGrassActive;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBladeT = aBladeT;
          vTintSeed = aGrassData.y;
          float grassDensity = aGrassData.w;
          vec3 gWorldRoot = vec3(0.0);
          #ifdef USE_INSTANCING
            gWorldRoot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #endif
          float gDistXZ = length(uCameraPos.xz - gWorldRoot.xz);
          float gFade = (1.0 - smoothstep(uFadeStart, uFadeEnd, gDistXZ)) * grassDensity;
          vGrassActive = gFade;
          vElevMasl = gWorldRoot.y + uHeightBase;
          vec3 gLocalPushTilt = vec3(0.0);

          if (gFade <= 0.015) {
            transformed = vec3(0.0);
            vGust = 0.0;
          } else {
            float hScale = aGrassData.x * mix(0.32, 1.0, gFade);
            float wScale = aGrassData.z;
            transformed.x *= wScale;
            transformed.z *= wScale;
            transformed.y *= hScale;

            // Iconic Breath of the Wild sweeping wind waves across world XZ
            float wDot = dot(gWorldRoot.xz, uWindDir);
            float wCross = dot(gWorldRoot.xz, vec2(-uWindDir.y, uWindDir.x));
            float macroWave = sin(wDot * 0.075 - uTime * 1.45 + sin(wCross * 0.042 + uTime * 0.35) * 1.8) * 0.5 + 0.5;
            float crossWave = sin(wCross * 0.14 - uTime * 1.9 + wDot * 0.06) * 0.5 + 0.5;
            float flutter = sin(uTime * 3.1 + aGrassData.y * 6.28318 + wDot * 0.45);
            float gust = clamp(macroWave * 0.72 + crossWave * 0.28, 0.0, 1.0);
            vGust = gust * clamp(uWindStrength * 1.15, 0.25, 1.0);

            float bladeFlex = aBladeT * aBladeT;
            float windAmt = (0.10 + gust * 0.46 + flutter * 0.055) * uWindStrength * bladeFlex * hScale;
            vec2 windDisp = uWindDir * windAmt;

            // Layer A: Live oriented entity parting & velocity sweep (protagonist, NPCs, police, cars, trucks, motos)
            vec2 liveDisp = vec2(0.0);
            float liveFlat = 0.0;
            for (int ei = 0; ei < MAX_GRASS_ENTITIES; ei++) {
              if (ei >= uEntCount) break;
              vec4 ePos = uEntPosRad[ei];
              vec4 eDir = uEntDirLen[ei];
              vec4 eVel = uEntVelWid[ei];
              float halfLen = eDir.z;
              float halfWid = eVel.z;
              float speedNorm = eDir.w;
              float reach = 0.85 + speedNorm * 0.65;
              vec2 rel = gWorldRoot.xz - ePos.xz;
              float maxR = halfLen + halfWid + reach + 0.25;
              if (dot(rel, rel) < maxR * maxR && abs(gWorldRoot.y - ePos.y) < 2.8) {
                vec2 eFwd = eDir.xy;
                vec2 eRight = vec2(-eFwd.y, eFwd.x);
                float lf = dot(rel, eFwd);
                float lr = dot(rel, eRight);
                float cf = clamp(lf, -halfLen, halfLen);
                float cr = clamp(lr, -halfWid, halfWid);
                vec2 dLocal = vec2(lf - cf, lr - cr);
                float dOut = length(dLocal);
                if (dOut < reach) {
                  float fall = 1.0 - smoothstep(0.0, reach, dOut);
                  float push = fall * eVel.w;
                  vec2 outLocal = dOut > 0.001 ? (dLocal / dOut) : vec2(0.0, lr >= 0.0 ? 1.0 : -1.0);
                  vec2 outWorld = eFwd * outLocal.x + eRight * outLocal.y;
                  vec2 vDir = eVel.xy;
                  float moveBlend = clamp(speedNorm * 0.58, 0.0, 0.58);
                  vec2 pDir = outWorld + vDir * moveBlend;
                  float pLen = length(pDir);
                  pDir = pLen > 0.001 ? (pDir / pLen) : outWorld;
                  // Subtle bow-wave rustle when entities slice quickly through the grass
                  float wakeOsc = sin(uTime * 15.0 + dOut * 5.2 - aGrassData.y * 6.28318) * 0.09 * speedNorm * fall;
                  float pushMag = push * (0.76 + speedNorm * 0.28 + wakeOsc);
                  liveDisp += pDir * pushMag;
                  // Stronger flatten directly under vehicles/feet so blades never clip crudely through floors
                  float underHull = dOut < 0.08 ? 0.82 : 0.62;
                  liveFlat = max(liveFlat, clamp(push * underHull, 0.0, 0.88));
                }
              }
            }

            // Layer B: Persistent spring-back trail texture (footprints & tire tracks recovering naturally)
            vec2 trUv = (gWorldRoot.xz - uTrailOrigin) * uTrailInvSize;
            vec2 trDisp = vec2(0.0);
            float trFlat = 0.0;
            if (trUv.x > 0.01 && trUv.x < 0.99 && trUv.y > 0.01 && trUv.y < 0.99) {
              vec3 trSample = texture2D(tBendTrail, trUv).rgb;
              float trEdge = smoothstep(0.01, 0.09, trUv.x) * (1.0 - smoothstep(0.91, 0.99, trUv.x))
                           * smoothstep(0.01, 0.09, trUv.y) * (1.0 - smoothstep(0.91, 0.99, trUv.y));
              float trStr = trSample.b * trEdge;
              if (trStr > 0.02) {
                vec2 trDir = trSample.rg * 2.0 - 1.0;
                float trLen = length(trDir);
                if (trLen > 0.02) {
                  trDir /= trLen;
                  // Gentle damped elastic rebound flutter while grass springs back upright
                  float rebound = sin(uTime * 9.5 + aGrassData.y * 6.28318 + gWorldRoot.x * 0.7) * 0.07 * trStr * (1.0 - trStr);
                  trDisp = trDir * (trStr * 0.68 + rebound);
                  trFlat = trStr * 0.56;
                }
              }
            }

            vec2 entDisp = liveDisp + trDisp;
            float entLen = length(entDisp);
            if (entLen > 1.05) {
              entDisp *= 1.05 / entLen;
              entLen = 1.05;
            }
            float totalFlat = max(liveFlat, trFlat);
            float windCalm = 1.0 - clamp(totalFlat * 0.9, 0.0, 0.85);
            vec2 worldDisp = windDisp * windCalm + entDisp * bladeFlex * max(0.75, hScale);

            // Rotate global wind + entity displacement into instance-local space
            #ifdef USE_INSTANCING
              vec2 instX = normalize(instanceMatrix[0].xz);
              vec2 instZ = normalize(instanceMatrix[2].xz);
              transformed.x += dot(worldDisp, instX);
              transformed.z += dot(worldDisp, instZ);
              gLocalPushTilt = vec3(dot(entDisp, instX) * 0.62, 0.0, dot(entDisp, instZ) * 0.62) * aBladeT;
            #else
              transformed.xz += worldDisp;
              gLocalPushTilt = vec3(entDisp.x * 0.62, 0.0, entDisp.y * 0.62) * aBladeT;
            #endif

            // Natural arc flatten under feet, tires, and passing wake
            float flatFactor = 1.0 - totalFlat * (0.45 + 0.55 * aBladeT);
            transformed.y = max(transformed.y * flatFactor, 0.045 * aBladeT);
            transformed.y -= min(0.28, length(worldDisp) * 0.28) * aBladeT;
          }`
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          #ifdef USE_INSTANCING
            vGrassWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
            vGrassUpNormal = normalize(normalMatrix * mat3(instanceMatrix) * normalize(objectNormal + gLocalPushTilt));
          #else
            vGrassWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vGrassUpNormal = normalize(normalMatrix * normalize(objectNormal + gLocalPushTilt));
          #endif
          if (vGrassActive <= 0.015) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          }`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uSunDir;
          uniform float uDayFactor;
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
          varying float vBladeT;
          varying float vGust;
          varying float vTintSeed;
          varying float vElevMasl;
          varying vec3 vGrassWorldPos;
          varying vec3 vGrassUpNormal;
          varying float vGrassActive;
          ${LAMP_Y_DECODE_GLSL}`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          // Breath of the Wild painterly meadow palette, smoothly matched to terrain vertex colors
          float highlandT = smoothstep(1720.0, 2280.0, vElevMasl);
          vec3 valleyRoot = vec3(0.068, 0.165, 0.036);
          vec3 valleyTip = vec3(0.245, 0.495, 0.088);
          vec3 highRoot = vec3(0.058, 0.145, 0.034);
          vec3 highTip = vec3(0.295, 0.475, 0.082);
          vec3 rootCol = mix(valleyRoot, highRoot, highlandT);
          vec3 tipCol = mix(valleyTip, highTip, highlandT);

          // Per-tuft hue/brightness variation for rich organic carpet
          vec3 warmShift = vec3(0.042, 0.038, -0.012);
          vec3 coolShift = vec3(-0.022, 0.018, 0.018);
          tipCol += mix(coolShift, warmShift, vTintSeed);

          float gradT = smoothstep(0.0, 0.92, vBladeT);
          vec3 gCol = mix(rootCol, tipCol, gradT);

          // Subtle golden-green sheen along rolling wind-wave crests
          gCol += vec3(0.062, 0.095, 0.016) * (vGust * vBladeT * 0.95);

          // Strong grounded contact AO at the root fading cleanly to sunlit tips
          float rootAo = mix(0.42, 1.04, smoothstep(0.0, 0.78, vBladeT));
          diffuseColor.rgb = gCol * rootAo;`
        )
        .replace(
          '#include <normal_fragment_begin>',
          `vec3 normal = normalize(vGrassUpNormal);
          vec3 nonPerturbedNormal = normal;`
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          // Live sun backlight subsurface translucency on blade tips (fades out at night)
          if (uDayFactor > 0.02) {
            vec3 gViewDir = normalize(vGrassWorldPos - cameraPosition);
            float backLit = pow(max(dot(gViewDir, normalize(uSunDir)), 0.0), 3.0);
            float sssAmt = backLit * (0.35 + 0.65 * vBladeT) * vBladeT * uDayFactor;
            reflectedLight.directDiffuse += vec3(0.28, 0.46, 0.08) * sssAmt * 0.72;
          }
          // Streetlamp night lightmap pools matching Aburra terrain & foliage
          if (uLampMapOpacity > 0.005) {
            vec3 lmToCam = cameraPosition - vGrassWorldPos;
            float lmDistSq = dot(lmToCam, lmToCam);
            float lmFadeEndSq = uLampMapFadeEnd * uLampMapFadeEnd;
            if (lmDistSq < lmFadeEndSq) {
              vec2 lmUv = (vGrassWorldPos.xz - uLampMapOrigin) * uLampMapInvSize;
              if (lmUv.x > 0.0 && lmUv.x < 1.0 && lmUv.y > 0.0 && lmUv.y < 1.0) {
                vec2 lmFc = lmUv * uLampMapRes - 0.5;
                vec2 lmBase = floor(lmFc);
                vec2 lmF = lmFc - lmBase;
                float lmInvRes = 1.0 / uLampMapRes;
                float lmGlow = 0.0;
                float lmCore = 0.0;
                for (int j = 0; j < 2; j++) {
                  float wj = j == 0 ? (1.0 - lmF.y) : lmF.y;
                  for (int i = 0; i < 2; i++) {
                    float bw = (i == 0 ? (1.0 - lmF.x) : lmF.x) * wj;
                    vec2 tuv = clamp((lmBase + vec2(float(i), float(j)) + 0.5) * lmInvRes, 0.0, 1.0);
                    vec4 tp = texture2D(tLampPool, tuv);
                    vec4 th = texture2D(tLampHeight, tuv);
                    float dy0 = vGrassWorldPos.y - grassDecodeLampY(th.rg);
                    float dy1 = vGrassWorldPos.y - grassDecodeLampY(th.ba);
                    float b0 = smoothstep(-2.0, 0.0, dy0) * (1.0 - smoothstep(1.5, 4.5, dy0));
                    float b1 = smoothstep(-2.0, 0.0, dy1) * (1.0 - smoothstep(1.5, 4.5, dy1));
                    lmGlow += (tp.r * b0 + tp.b * b1) * bw;
                    lmCore += max(tp.g * b0, tp.a * b1) * bw;
                  }
                }
                if (lmGlow > 0.004) {
                  float lmCamFade = 1.0 - smoothstep(uLampMapFadeStart, uLampMapFadeEnd, sqrt(lmDistSq));
                  float lmAmt = min(lmGlow, 1.0) * uLampMapOpacity * lmCamFade;
                  vec3 lmCol = mix(uLampMapColor, uLampMapCoreColor, clamp(lmCore * 0.65, 0.0, 1.0));
                  reflectedLight.directDiffuse += lmCol * (diffuseColor.rgb * 2.1 + vec3(0.08)) * lmAmt * 1.35;
                }
              }
            }
          }`
        );
    };

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.slotCount);
    this.mesh.name = 'grass-botw-ring';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;

    this.root = new THREE.Group();
    this.root.name = 'grass-system';
    this.root.add(this.mesh);
  }

  registerTile(entry: GrassTileEntry): void {
    this.tiles.set(entry.key, entry);
    // Invalidate only cells overlapping the newly mounted tile if already initialized
    if (!Number.isNaN(this.lastCenterCellX)) {
      const half = entry.tileSizeM * 0.5 + this.cellSizeM;
      const side = this.gridSide;
      const cs = this.cellSizeM;
      const minGx = Math.max(this.lastCenterCellX - this.halfCells, Math.floor((entry.centerX - half) / cs));
      const maxGx = Math.min(this.lastCenterCellX + this.halfCells, Math.ceil((entry.centerX + half) / cs));
      const minGz = Math.max(this.lastCenterCellZ - this.halfCells, Math.floor((entry.centerZ - half) / cs));
      const maxGz = Math.min(this.lastCenterCellZ + this.halfCells, Math.ceil((entry.centerZ + half) / cs));
      for (let gz = minGz; gz <= maxGz; gz++) {
        const sz = ((gz % side) + side) % side;
        const rowOff = sz * side;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const sx = ((gx % side) + side) % side;
          this.slotGx[rowOff + sx] = 0x7fffffff;
        }
      }
    }
    this.tilesDirty = true;
  }

  unregisterTile(key: string): void {
    const entry = this.tiles.get(key);
    if (!entry) return;
    this.tiles.delete(key);
    if (!Number.isNaN(this.lastCenterCellX)) {
      const half = entry.tileSizeM * 0.5 + this.cellSizeM;
      const side = this.gridSide;
      const cs = this.cellSizeM;
      const minGx = Math.max(this.lastCenterCellX - this.halfCells, Math.floor((entry.centerX - half) / cs));
      const maxGx = Math.min(this.lastCenterCellX + this.halfCells, Math.ceil((entry.centerX + half) / cs));
      const minGz = Math.max(this.lastCenterCellZ - this.halfCells, Math.floor((entry.centerZ - half) / cs));
      const maxGz = Math.min(this.lastCenterCellZ + this.halfCells, Math.ceil((entry.centerZ + half) / cs));
      for (let gz = minGz; gz <= maxGz; gz++) {
        const sz = ((gz % side) + side) % side;
        const rowOff = sz * side;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const sx = ((gx % side) + side) % side;
          this.slotGx[rowOff + sx] = 0x7fffffff;
        }
      }
    }
    this.tilesDirty = true;
  }

  setLampLightmap(lm: LampPoolLightmapUniforms | null): void {
    this.lampLightmapSrc = lm;
    this.syncLampLightmapUniforms();
  }

  private syncLampLightmapUniforms(): void {
    const lm = this.lampLightmapSrc;
    if (!lm) {
      this.uniforms.tLampPool.value = this.dummyTex;
      this.uniforms.tLampHeight.value = this.dummyTex;
      this.uniforms.uLampMapOpacity.value = 0;
      return;
    }
    this.uniforms.tLampPool.value = lm.tLampPool.value ?? this.dummyTex;
    this.uniforms.tLampHeight.value = lm.tLampHeight.value ?? this.dummyTex;
    this.uniforms.uLampMapOrigin.value.copy(lm.uLampMapOrigin.value);
    this.uniforms.uLampMapInvSize.value = lm.uLampMapInvSize.value;
    this.uniforms.uLampMapRes.value = lm.uLampMapRes.value;
    this.uniforms.uLampMapBaseY.value = lm.uLampMapBaseY.value;
    this.uniforms.uLampMapOpacity.value = lm.uLampMapOpacity.value;
    this.uniforms.uLampMapFadeStart.value = lm.uLampMapFadeStart.value;
    this.uniforms.uLampMapFadeEnd.value = lm.uLampMapFadeEnd.value;
    this.uniforms.uLampMapColor.value.copy(lm.uLampMapColor.value);
    this.uniforms.uLampMapCoreColor.value.copy(lm.uLampMapCoreColor.value);
  }

  setEnvironment(params: {
    windStrength?: number;
    sunDir?: THREE.Vector3;
    nightAmount?: number;
  }): void {
    if (params.windStrength !== undefined) {
      this.uniforms.uWindStrength.value = params.windStrength;
    }
    if (params.sunDir) {
      this.uniforms.uSunDir.value.copy(params.sunDir).normalize();
    }
    if (params.nightAmount !== undefined) {
      this.uniforms.uDayFactor.value = Math.max(0, Math.min(1, 1 - params.nightAmount));
    }
  }

  setInteractor(x: number, y: number, z: number, radiusM = 2.2): void {
    if (this.hasMultiEntities) return;
    this.uniforms.uEntPosRad.value[0].set(x, y, z, radiusM);
    this.uniforms.uEntDirLen.value[0].set(1, 0, 0, 0);
    this.uniforms.uEntVelWid.value[0].set(0, 0, Math.max(0.55, radiusM * 0.42), 0.95);
    this.uniforms.uEntCount.value = 1;
  }

  /**
   * Feeds up to MAX_GRASS_ENTITIES (16) live oriented entities (protagonist, vehicles, NPCs, police)
   * into the grass vertex shader and stamps persistent spring-back bend trails into the rolling DataTexture.
   */
  setEntities(
    entities: ReadonlyArray<GrassEntityInteractor>,
    count: number,
    dtSec: number,
    heightFallback?: (x: number, z: number) => number | null
  ): void {
    if (this.disposed) return;
    const n = Math.min(Math.max(0, count), MAX_GRASS_ENTITIES, entities.length);
    this.hasMultiEntities = true;
    this.uniforms.uEntCount.value = n;

    const posArr = this.uniforms.uEntPosRad.value;
    const dirArr = this.uniforms.uEntDirLen.value;
    const velArr = this.uniforms.uEntVelWid.value;

    for (let i = 0; i < n; i++) {
      const e = entities[i];
      let ey = e.y;
      if (Number.isNaN(ey) && heightFallback) {
        ey = heightFallback(e.x, e.z) ?? this.uniforms.uCameraPos.value.y;
      }
      const spd = Math.hypot(e.vx, e.vz);
      const speedNorm = Math.min(1, spd / 14);
      const vdx = spd > 0.12 ? e.vx / spd : 0;
      const vdz = spd > 0.12 ? e.vz / spd : 0;
      const dLen = Math.hypot(e.dirX, e.dirZ) || 1;
      const cx = e.dirX / dLen;
      const cz = e.dirZ / dLen;

      posArr[i].set(e.x, ey, e.z, e.halfWid);
      dirArr[i].set(cx, cz, e.halfLen, speedNorm);
      velArr[i].set(vdx, vdz, e.halfWid, e.strength);
    }

    // Center the rolling trail window on protagonist (slot 0) when available, else camera
    const centerX = n > 0 ? entities[0].x : this.uniforms.uCameraPos.value.x;
    const centerZ = n > 0 ? entities[0].z : this.uniforms.uCameraPos.value.z;
    this.updateBendTrail(centerX, centerZ, entities, n, dtSec);
  }

  private clearTrailBuffer(): void {
    const td = this.trailData;
    for (let i = 0; i < td.length; i += 4) {
      td[i] = 128;
      td[i + 1] = 128;
      td[i + 2] = 0;
      td[i + 3] = 255;
    }
    this.activeTrailTexels = 0;
    this.trailDirty = true;
  }

  private updateBendTrail(
    centerX: number,
    centerZ: number,
    entities: ReadonlyArray<GrassEntityInteractor>,
    entCount: number,
    dtSec: number
  ): void {
    const newOrigX = Math.floor((centerX - TRAIL_HALF_M) * TRAIL_INV_TEXEL);
    const newOrigZ = Math.floor((centerZ - TRAIL_HALF_M) * TRAIL_INV_TEXEL);

    if (Number.isNaN(this.trailOrigTexX) || Number.isNaN(this.trailOrigTexZ)) {
      this.trailOrigTexX = newOrigX;
      this.trailOrigTexZ = newOrigZ;
      this.uniforms.uTrailOrigin.value.set(newOrigX * TRAIL_TEXEL_M, newOrigZ * TRAIL_TEXEL_M);
    } else if (newOrigX !== this.trailOrigTexX || newOrigZ !== this.trailOrigTexZ) {
      const dx = newOrigX - this.trailOrigTexX;
      const dz = newOrigZ - this.trailOrigTexZ;
      this.trailOrigTexX = newOrigX;
      this.trailOrigTexZ = newOrigZ;
      this.uniforms.uTrailOrigin.value.set(newOrigX * TRAIL_TEXEL_M, newOrigZ * TRAIL_TEXEL_M);

      if (Math.abs(dx) >= TRAIL_RES || Math.abs(dz) >= TRAIL_RES) {
        this.clearTrailBuffer();
      } else if (this.activeTrailTexels > 0) {
        const src = this.trailData;
        const dst = this.trailScratch;
        const rowStride = TRAIL_RES * 4;
        const startNx = Math.max(0, -dx);
        const endNx = Math.min(TRAIL_RES, TRAIL_RES - dx);
        const copyLen = Math.max(0, (endNx - startNx) * 4);

        for (let nz = 0; nz < TRAIL_RES; nz++) {
          const oz = nz + dz;
          const rowOut = nz * rowStride;
          if (oz < 0 || oz >= TRAIL_RES || copyLen === 0) {
            for (let i = rowOut; i < rowOut + rowStride; i += 4) {
              dst[i] = 128;
              dst[i + 1] = 128;
              dst[i + 2] = 0;
              dst[i + 3] = 255;
            }
            continue;
          }
          const leftEnd = rowOut + startNx * 4;
          for (let i = rowOut; i < leftEnd; i += 4) {
            dst[i] = 128;
            dst[i + 1] = 128;
            dst[i + 2] = 0;
            dst[i + 3] = 255;
          }
          const srcStart = oz * rowStride + (startNx + dx) * 4;
          dst.set(src.subarray(srcStart, srcStart + copyLen), leftEnd);
          const rightStart = leftEnd + copyLen;
          for (let i = rightStart; i < rowOut + rowStride; i += 4) {
            dst[i] = 128;
            dst[i + 1] = 128;
            dst[i + 2] = 0;
            dst[i + 3] = 255;
          }
        }
        src.set(dst);
        this.trailDirty = true;
      }
    }

    // Exponential-feeling spring-back decay (~3.25s from full bend to upright), skipped when idle
    const clampedDt = Math.min(Math.max(dtSec, 0), 0.12);
    if (this.activeTrailTexels > 0 && clampedDt > 0) {
      this.trailDecayAcc += clampedDt;
      if (this.trailDecayAcc >= 0.032) {
        const step = Math.max(1, Math.round(this.trailDecayAcc * 78));
        this.trailDecayAcc = 0;
        const td = this.trailData;
        let remain = 0;
        for (let i = 0; i < td.length; i += 4) {
          const b = td[i + 2];
          if (b === 0) continue;
          const nb = b > step ? b - step : 0;
          td[i + 2] = nb;
          if (nb === 0) {
            td[i] = 128;
            td[i + 1] = 128;
          } else {
            remain++;
          }
        }
        this.activeTrailTexels = remain;
        this.trailDirty = true;
      }
    } else {
      this.trailDecayAcc = 0;
    }

    // Stamp all grounded active entities inside the trail window
    const origX = this.trailOrigTexX * TRAIL_TEXEL_M;
    const origZ = this.trailOrigTexZ * TRAIL_TEXEL_M;
    const posArr = this.uniforms.uEntPosRad.value;
    const dirArr = this.uniforms.uEntDirLen.value;
    const velArr = this.uniforms.uEntVelWid.value;
    const td = this.trailData;

    for (let i = 0; i < entCount; i++) {
      if (entities[i].airborne) continue;
      const p = posArr[i];
      const d = dirArr[i];
      const v = velArr[i];
      const halfLen = d.z;
      const halfWid = v.z;
      const speedNorm = d.w;
      const margin = halfLen > 0.2 ? 0.55 + speedNorm * 0.28 : 0.6 + speedNorm * 0.22;
      const boundR = halfLen + halfWid + margin;

      const minTx = Math.max(0, Math.floor((p.x - boundR - origX) * TRAIL_INV_TEXEL));
      const maxTx = Math.min(TRAIL_RES - 1, Math.ceil((p.x + boundR - origX) * TRAIL_INV_TEXEL));
      const minTz = Math.max(0, Math.floor((p.z - boundR - origZ) * TRAIL_INV_TEXEL));
      const maxTz = Math.min(TRAIL_RES - 1, Math.ceil((p.z + boundR - origZ) * TRAIL_INV_TEXEL));
      if (minTx > maxTx || minTz > maxTz) continue;

      const fx = d.x;
      const fz = d.y;
      const rx = -fz;
      const rz = fx;
      const vdx = v.x;
      const vdz = v.y;
      const baseStr = Math.min(1, v.w * (halfLen > 0.2 ? 0.92 : 0.68 + speedNorm * 0.3));
      const moveMix = Math.min(0.65, speedNorm * 0.62);

      for (let tz = minTz; tz <= maxTz; tz++) {
        const wz = origZ + (tz + 0.5) * TRAIL_TEXEL_M;
        const relZ = wz - p.z;
        const rowOff = tz * TRAIL_RES * 4;
        for (let tx = minTx; tx <= maxTx; tx++) {
          const wx = origX + (tx + 0.5) * TRAIL_TEXEL_M;
          const relX = wx - p.x;
          const lf = relX * fx + relZ * fz;
          const lr = relX * rx + relZ * rz;
          const cf = lf < -halfLen ? -halfLen : lf > halfLen ? halfLen : lf;
          const cr = lr < -halfWid ? -halfWid : lr > halfWid ? halfWid : lr;
          const dxLocal = lf - cf;
          const dzLocal = lr - cr;
          const dOut = Math.hypot(dxLocal, dzLocal);
          if (dOut >= margin) continue;

          const t = 1 - dOut / margin;
          const smooth = t * t * (3 - 2 * t);
          const sByte = Math.min(255, Math.round(smooth * baseStr * 255));
          if (sByte <= 2) continue;

          const idx = rowOff + tx * 4;
          const oldByte = td[idx + 2];
          if (sByte < oldByte) continue;

          let ox: number;
          let oz: number;
          if (dOut > 0.001) {
            const inv = 1 / dOut;
            const olx = dxLocal * inv;
            const olz = dzLocal * inv;
            ox = fx * olx + rx * olz;
            oz = fz * olx + rz * olz;
          } else {
            const sgn = lr >= 0 ? 1 : -1;
            ox = rx * sgn;
            oz = rz * sgn;
          }
          let bx = ox + vdx * moveMix;
          let bz = oz + vdz * moveMix;
          const bLen = Math.hypot(bx, bz) || 1;
          bx /= bLen;
          bz /= bLen;

          if (oldByte === 0) this.activeTrailTexels++;
          td[idx] = Math.min(255, Math.max(0, Math.round((bx * 0.5 + 0.5) * 255)));
          td[idx + 1] = Math.min(255, Math.max(0, Math.round((bz * 0.5 + 0.5) * 255)));
          td[idx + 2] = sByte;
          this.trailDirty = true;
        }
      }
    }

    if (this.trailDirty) {
      this.trailTexture.needsUpdate = true;
      this.trailDirty = false;
    }
  }

  private findTileAt(wx: number, wz: number): GrassTileEntry | null {
    for (const tile of this.tiles.values()) {
      const half = tile.tileSizeM * 0.5;
      if (
        wx >= tile.centerX - half &&
        wx <= tile.centerX + half &&
        wz >= tile.centerZ - half &&
        wz <= tile.centerZ + half
      ) {
        return tile;
      }
    }
    return null;
  }

  update(
    cameraPos: { x: number; y: number; z: number },
    timeSec: number,
    interactor?: { x: number; y: number; z: number; radiusM?: number }
  ): void {
    if (this.disposed) return;

    this.uniforms.uTime.value = timeSec;
    this.uniforms.uCameraPos.value.set(cameraPos.x, cameraPos.y, cameraPos.z);
    if (this.lampLightmapSrc) {
      this.syncLampLightmapUniforms();
    }
    if (interactor && !this.hasMultiEntities) {
      this.setInteractor(interactor.x, interactor.y, interactor.z, interactor.radiusM ?? 2.3);
    }

    const ccx = Math.round(cameraPos.x / this.cellSizeM);
    const ccz = Math.round(cameraPos.z / this.cellSizeM);
    const movedCell = ccx !== this.lastCenterCellX || ccz !== this.lastCenterCellZ;
    if (!movedCell && !this.tilesDirty) return;

    const fullRebuild =
      Number.isNaN(this.lastCenterCellX) ||
      Math.abs(ccx - this.lastCenterCellX) >= this.gridSide ||
      Math.abs(ccz - this.lastCenterCellZ) >= this.gridSide;

    const prevCcx = this.lastCenterCellX;
    const prevCcz = this.lastCenterCellZ;
    this.lastCenterCellX = ccx;
    this.lastCenterCellZ = ccz;
    const hadDirtyTiles = this.tilesDirty;
    this.tilesDirty = false;

    const cs = this.cellSizeM;
    const side = this.gridSide;
    const halfCells = this.halfCells;
    const matArr = this.matArr;
    const dataArr = this.dataArr;
    const slotGx = this.slotGx;
    const slotGz = this.slotGz;
    const slotActive = this.slotActive;

    // Cache last hit tile for spatial locality
    let cachedTile: GrassTileEntry | null = null;
    let cMinX = 0;
    let cMaxX = 0;
    let cMinZ = 0;
    let cMaxZ = 0;
    let touched = false;
    let active = this.activeTufts;

    const writeCell = (gx: number, gz: number): void => {
      const sx = ((gx % side) + side) % side;
      const sz = ((gz % side) + side) % side;
      const i = sz * side + sx;
      if (!fullRebuild && slotGx[i] === gx && slotGz[i] === gz) return;

      slotGx[i] = gx;
      slotGz[i] = gz;
      touched = true;

      const jx = (hash2i(gx, gz, 5107) - 0.5) * 0.78 * cs;
      const jz = (hash2i(gx, gz, 6823) - 0.5) * 0.78 * cs;
      const wx = gx * cs + jx;
      const wz = gz * cs + jz;

      let tile: GrassTileEntry | null = cachedTile;
      if (!tile || wx < cMinX || wx > cMaxX || wz < cMinZ || wz > cMaxZ) {
        tile = this.findTileAt(wx, wz);
        cachedTile = tile;
        if (tile) {
          const half = tile.tileSizeM * 0.5;
          cMinX = tile.centerX - half;
          cMaxX = tile.centerX + half;
          cMinZ = tile.centerZ - half;
          cMaxZ = tile.centerZ + half;
        }
      }

      const dOff = i * 4;
      const prevAct = slotActive[i];
      if (!tile) {
        dataArr[dOff + 3] = 0;
        slotActive[i] = 0;
        active -= prevAct;
        return;
      }

      const lx = wx - tile.centerX;
      const lz = wz - tile.centerZ;
      const maskVal = sampleTileGrassMask(tile.mask, lx, lz);
      if (maskVal <= 0.08) {
        dataArr[dOff + 3] = 0;
        slotActive[i] = 0;
        active -= prevAct;
        return;
      }

      const patch = valueNoise2D(wx * 0.048, wz * 0.048, 3191);
      const density = maskVal * (0.55 + 0.45 * patch);
      if (density <= 0.14) {
        dataArr[dOff + 3] = 0;
        slotActive[i] = 0;
        active -= prevAct;
        return;
      }

      const wy = sampleGradedHeightsYBilinear(tile.gradedHeightsY, tile.tileSizeM, lx, lz);
      const rot = hash2i(gx, gz, 8117) * Math.PI * 2;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const mOff = i * 16;

      matArr[mOff + 0] = cosR;
      matArr[mOff + 1] = 0;
      matArr[mOff + 2] = -sinR;
      matArr[mOff + 3] = 0;

      matArr[mOff + 4] = 0;
      matArr[mOff + 5] = 1;
      matArr[mOff + 6] = 0;
      matArr[mOff + 7] = 0;

      matArr[mOff + 8] = sinR;
      matArr[mOff + 9] = 0;
      matArr[mOff + 10] = cosR;
      matArr[mOff + 11] = 0;

      matArr[mOff + 12] = wx;
      matArr[mOff + 13] = wy;
      matArr[mOff + 14] = wz;
      matArr[mOff + 15] = 1;

      const hRnd = hash2i(gx, gz, 4003);
      const tint = valueNoise2D(wx * 0.095, wz * 0.095, 7417) * 0.65 + hash2i(gx, gz, 9049) * 0.35;
      dataArr[dOff + 0] = (0.72 + hRnd * 0.56) * (0.72 + patch * 0.42);
      dataArr[dOff + 1] = tint;
      dataArr[dOff + 2] = 0.88 + hash2i(gx, gz, 2267) * 0.36;
      dataArr[dOff + 3] = density;
      slotActive[i] = 1;
      active += 1 - prevAct;
    };

    const minGx = ccx - halfCells;
    const maxGx = ccx + halfCells;
    const minGz = ccz - halfCells;
    const maxGz = ccz + halfCells;

    if (fullRebuild || hadDirtyTiles) {
      // Only invalidated slots (0x7fffffff) or full rebuild actually run writeCell work
      for (let gz = minGz; gz <= maxGz; gz++) {
        for (let gx = minGx; gx <= maxGx; gx++) {
          writeCell(gx, gz);
        }
      }
    } else {
      // Pure incremental toroidal shift: only scan newly entered edge strips
      if (ccx > prevCcx) {
        const startX = Math.max(minGx, prevCcx + halfCells + 1);
        for (let gz = minGz; gz <= maxGz; gz++) {
          for (let gx = startX; gx <= maxGx; gx++) {
            writeCell(gx, gz);
          }
        }
      } else if (ccx < prevCcx) {
        const endX = Math.min(maxGx, prevCcx - halfCells - 1);
        for (let gz = minGz; gz <= maxGz; gz++) {
          for (let gx = minGx; gx <= endX; gx++) {
            writeCell(gx, gz);
          }
        }
      }
      if (ccz > prevCcz) {
        const startZ = Math.max(minGz, prevCcz + halfCells + 1);
        for (let gz = startZ; gz <= maxGz; gz++) {
          for (let gx = minGx; gx <= maxGx; gx++) {
            writeCell(gx, gz);
          }
        }
      } else if (ccz < prevCcz) {
        const endZ = Math.min(maxGz, prevCcz - halfCells - 1);
        for (let gz = minGz; gz <= endZ; gz++) {
          for (let gx = minGx; gx <= maxGx; gx++) {
            writeCell(gx, gz);
          }
        }
      }
    }

    this.activeTufts = active;
    if (touched) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.dataAttr.needsUpdate = true;
    }
  }

  getStats(): { slotCount: number; activeTufts: number; registeredTiles: number } {
    return {
      slotCount: this.slotCount,
      activeTufts: this.activeTufts,
      registeredTiles: this.tiles.size,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    this.trailTexture.dispose();
    this.dummyTex.dispose();
  }
}
