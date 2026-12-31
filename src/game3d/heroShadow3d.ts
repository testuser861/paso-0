import * as THREE from 'three';
import { surfaceHeightAtXZ } from '../game/geo';
import type { CharacterRig } from './models3d';

export interface HeroShadowLightParams {
  sunColor: { r: number; g: number; b: number };
  sunIntensity: number;
  hemiSkyColor: { r: number; g: number; b: number };
  hemiIntensity: number;
  nightAmbientColor: { r: number; g: number; b: number };
  nightAmbientIntensity: number;
  keyDirY: number;
  environmentIntensity: number;
  nightAmount: number;
}

export interface HeroShadowProjector {
  updateAndRender: (
    renderer: THREE.WebGLRenderer,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    nightAmbientLight: THREE.AmbientLight,
    shadowKeyDir: THREE.Vector3,
    shadowsEnabled: boolean,
    nightAmount: number,
    rainAmount: number
  ) => void;
  dispose: () => void;
}

const HERO_SHADOW_RT_SIZE = 256;
const HERO_PATCH_SEGMENTS = 12;
const HERO_CAM_HALF_W = 1.65;
const HERO_CAM_HALF_H = 1.85;
const HERO_CAM_DIST = 14;
const HERO_CAM_NEAR = 2;
const HERO_CAM_FAR = 30;
const HERO_GROUND_EPS = 0.026;
export const HERO_SHADOW_DIR_EPS = 0.002; // ~0.11° sun direction shift
export const HERO_SHADOW_POS_EPS = 0.008; // 8 mm (< 1 texel of 3.3 m / 256 px RT)
export const HERO_SHADOW_MAT_POS_EPS = 0.008;
export const HERO_SHADOW_MAT_ROT_EPS = 0.015; // ~0.86° limb/root rotation shift

/**
 * Compares two column-major 4x4 world matrices for meaningful rotation/scale or translation
 * change beyond sub-texel tolerances (ignoring the projective bottom row).
 */
export function heroShadowMatrixChanged(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  rotEps = HERO_SHADOW_MAT_ROT_EPS,
  posEps = HERO_SHADOW_MAT_POS_EPS
): boolean {
  if (
    Math.abs(a[0] - b[0]) > rotEps ||
    Math.abs(a[1] - b[1]) > rotEps ||
    Math.abs(a[2] - b[2]) > rotEps ||
    Math.abs(a[4] - b[4]) > rotEps ||
    Math.abs(a[5] - b[5]) > rotEps ||
    Math.abs(a[6] - b[6]) > rotEps ||
    Math.abs(a[8] - b[8]) > rotEps ||
    Math.abs(a[9] - b[9]) > rotEps ||
    Math.abs(a[10] - b[10]) > rotEps
  ) {
    return true;
  }
  return (
    Math.abs(a[12] - b[12]) > posEps ||
    Math.abs(a[13] - b[13]) > posEps ||
    Math.abs(a[14] - b[14]) > posEps
  );
}

// Matches worldShaderEnhancer.ts multipliers on flat ground (N = +Y) plus calibrated ambient/IBL lift
const WORLD_DIRECT_DIFFUSE_SCALE = 1.14;
const WORLD_GROUND_SKY_AO = 1.45;
const WORLD_GROUND_ENV_INTENSITY = 0.28;
const SHADOW_CHROMA_KEEP = 0.55;

/**
 * Computes the per-channel linear multiplier (E_indirect / (E_indirect + E_direct))
 * that converts a sunlit horizontal ground pixel into the same shadow luminance and
 * subtle sky tint as the global directional shadow map under the scene's active lights.
 */
export function computeHeroShadowMultiplier(
  params: HeroShadowLightParams,
  out: { r: number; g: number; b: number }
): { r: number; g: number; b: number } {
  const ndl = Math.max(0, params.keyDirY);
  const night = Math.max(0, Math.min(1, params.nightAmount));
  const day = 1 - night;

  // Cosine-weighted upper-hemisphere IBL radiance from environmentCubemap3d.ts
  const iblScale = WORLD_GROUND_ENV_INTENSITY * Math.max(0, params.environmentIntensity) * Math.PI;
  const iblR = (0.14 + 0.58 * day) * iblScale;
  const iblG = (0.21 + 0.57 * day) * iblScale;
  const iblB = (0.35 + 0.53 * day) * iblScale;

  // Night floor added by worldShaderEnhancer.ts
  const nightFloorR = 0.008 * night;
  const nightFloorG = 0.012 * night;
  const nightFloorB = 0.022 * night;

  const indR =
    (params.hemiSkyColor.r * params.hemiIntensity +
      params.nightAmbientColor.r * params.nightAmbientIntensity +
      iblR) *
      WORLD_GROUND_SKY_AO +
    nightFloorR;
  const indG =
    (params.hemiSkyColor.g * params.hemiIntensity +
      params.nightAmbientColor.g * params.nightAmbientIntensity +
      iblG) *
      WORLD_GROUND_SKY_AO +
    nightFloorG;
  const indB =
    (params.hemiSkyColor.b * params.hemiIntensity +
      params.nightAmbientColor.b * params.nightAmbientIntensity +
      iblB) *
      WORLD_GROUND_SKY_AO +
    nightFloorB;

  const dirScale = params.sunIntensity * ndl * WORLD_DIRECT_DIFFUSE_SCALE;
  const dirR = params.sunColor.r * dirScale;
  const dirG = params.sunColor.g * dirScale;
  const dirB = params.sunColor.b * dirScale;

  const rawR = Math.max(0, Math.min(1, indR / Math.max(1e-5, indR + dirR)));
  const rawG = Math.max(0, Math.min(1, indG / Math.max(1e-5, indG + dirG)));
  const rawB = Math.max(0, Math.min(1, indB / Math.max(1e-5, indB + dirB)));

  // Softly balance extreme sky-blue channel skew while keeping natural time-of-day hue
  const lum = 0.2126 * rawR + 0.7152 * rawG + 0.0722 * rawB;
  out.r = Math.max(0, Math.min(1, lum + (rawR - lum) * SHADOW_CHROMA_KEEP));
  out.g = Math.max(0, Math.min(1, lum + (rawG - lum) * SHADOW_CHROMA_KEEP));
  out.b = Math.max(0, Math.min(1, lum + (rawB - lum) * SHADOW_CHROMA_KEEP));
  return out;
}

function isHierarchyVisible(obj: THREE.Object3D, stopAt: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return true;
}

/**
 * Renders a dedicated tight 256x256 articulated silhouette shadow of the protagonist
 * aligned with the quantized world sun direction, projected cleanly onto a ground-hugging
 * terrain patch. Uses multiplicative blending matched to the scene's active lighting so the
 * shadow color matches global shadows 1:1, and suppresses itself wherever the world shadow map
 * already puts the ground in shadow (zero double-darkening, zero double shadow, zero flicker).
 */
export function createHeroShadowProjector(
  scene: THREE.Scene,
  playerRig: CharacterRig
): HeroShadowProjector {
  const heroRT = new THREE.WebGLRenderTarget(HERO_SHADOW_RT_SIZE, HERO_SHADOW_RT_SIZE, {
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false,
  });

  const silMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const heroScene = new THREE.Scene();
  const sources: THREE.Mesh[] = [];
  const proxies: THREE.Mesh[] = [];
  for (let i = 0; i < playerRig.shadowCasts.length; i++) {
    const obj = playerRig.shadowCasts[i];
    if (!(obj instanceof THREE.Mesh)) continue;
    const proxy = new THREE.Mesh(obj.geometry, silMat);
    proxy.matrixAutoUpdate = false;
    proxy.matrixWorldAutoUpdate = false;
    proxy.matrixWorldNeedsUpdate = false;
    proxy.frustumCulled = false;
    heroScene.add(proxy);
    sources.push(obj);
    proxies.push(proxy);
  }

  const heroCam = new THREE.OrthographicCamera(
    -HERO_CAM_HALF_W,
    HERO_CAM_HALF_W,
    HERO_CAM_HALF_H,
    -HERO_CAM_HALF_H,
    HERO_CAM_NEAR,
    HERO_CAM_FAR
  );

  // Build world-space indexed terrain-hugging patch grid
  const stride = HERO_PATCH_SEGMENTS + 1;
  const vertCount = stride * stride;
  const positions = new Float32Array(vertCount * 3);
  const groundYs = new Float32Array(vertCount);
  const indices: number[] = [];
  for (let iz = 0; iz < HERO_PATCH_SEGMENTS; iz++) {
    for (let ix = 0; ix < HERO_PATCH_SEGMENTS; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // Counter-clockwise from above (+Y normal): rt × sh = (0, +1, 0)
      indices.push(a, b, c, b, d, c);
    }
  }
  const patchGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  patchGeo.setAttribute('position', posAttr);
  const groundYAttr = new THREE.BufferAttribute(groundYs, 1);
  groundYAttr.setUsage(THREE.DynamicDrawUsage);
  patchGeo.setAttribute('aGroundY', groundYAttr);
  patchGeo.setIndex(indices);

  const heroViewProj = new THREE.Matrix4();
  const fallbackWorldShadowTex = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1
  );
  fallbackWorldShadowTex.needsUpdate = true;

  const patchMat = new THREE.ShaderMaterial({
    uniforms: {
      uHeroSilMap: { value: heroRT.texture },
      uHeroTexel: { value: new THREE.Vector2(1 / HERO_SHADOW_RT_SIZE, 1 / HERO_SHADOW_RT_SIZE) },
      uHeroViewProj: { value: heroViewProj },
      uShadowMul: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 1.0 },
      uHasWorldShadow: { value: 0.0 },
      uWorldShadowMap: { value: fallbackWorldShadowTex },
      uWorldShadowMatrix: { value: new THREE.Matrix4() },
      uWorldShadowBias: { value: -0.0005 },
      uWorldNormalBias: { value: 0.12 },
    },
    vertexShader: `
      attribute float aGroundY;
      uniform mat4 uHeroViewProj;
      varying vec2 vHeroUv;
      varying vec3 vGroundWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vGroundWorldPos = vec3(worldPos.x, aGroundY, worldPos.z);
        vec4 heroClip = uHeroViewProj * worldPos;
        vHeroUv = heroClip.xy * 0.5 + 0.5;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uHeroSilMap;
      uniform vec2 uHeroTexel;
      uniform vec3 uShadowMul;
      uniform float uOpacity;
      uniform float uHasWorldShadow;
      uniform sampler2D uWorldShadowMap;
      uniform mat4 uWorldShadowMatrix;
      uniform float uWorldShadowBias;
      uniform float uWorldNormalBias;
      varying vec2 vHeroUv;
      varying vec3 vGroundWorldPos;
      void main() {
        if (vHeroUv.x < 0.01 || vHeroUv.x > 0.99 || vHeroUv.y < 0.01 || vHeroUv.y > 0.99) {
          discard;
        }
        // Subtle 5-tap edge soften on high-res 256x256 silhouette: crisp, clean, zero staircase shimmer
        float s0 = texture2D(uHeroSilMap, vHeroUv).r;
        float s1 = texture2D(uHeroSilMap, vHeroUv + vec2(uHeroTexel.x, 0.0)).r;
        float s2 = texture2D(uHeroSilMap, vHeroUv - vec2(uHeroTexel.x, 0.0)).r;
        float s3 = texture2D(uHeroSilMap, vHeroUv + vec2(0.0, uHeroTexel.y)).r;
        float s4 = texture2D(uHeroSilMap, vHeroUv - vec2(0.0, uHeroTexel.y)).r;
        float sil = s0 * 0.48 + (s1 + s2 + s3 + s4) * 0.13;
        float mask = smoothstep(0.22, 0.58, sil);
        if (mask <= 0.01) {
          discard;
        }

        // Cancel hero shadow decal wherever the world shadow map already darkens the ground
        if (uHasWorldShadow > 0.5) {
          vec4 sc = uWorldShadowMatrix * vec4(vGroundWorldPos + vec3(0.0, uWorldNormalBias, 0.0), 1.0);
          sc.xyz /= max(sc.w, 0.0001);
          if (sc.x >= 0.0 && sc.x <= 1.0 && sc.y >= 0.0 && sc.y <= 1.0 && sc.z <= 1.0) {
            float worldDepth = texture2D(uWorldShadowMap, sc.xy).r;
            if (sc.z + uWorldShadowBias > worldDepth) {
              discard;
            }
          }
        }

        // Multiplicative shadow: transforms lit ground pixel into exact ambient-only global shadow color
        vec3 mul = mix(vec3(1.0), uShadowMul, clamp(mask * uOpacity, 0.0, 1.0));
        gl_FragColor = vec4(mul, 1.0);
      }
    `,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const patchMesh = new THREE.Mesh(patchGeo, patchMat);
  patchMesh.castShadow = false;
  patchMesh.receiveShadow = false;
  patchMesh.frustumCulled = false;
  patchMesh.renderOrder = 1;
  patchMesh.visible = false;
  scene.add(patchMesh);

  // Pre-allocated scratch state for zero-GC updates and RT/patch caching
  const _rootPos = new THREE.Vector3();
  const _savedClearColor = new THREE.Color();
  const _mulScratch = { r: 1, g: 1, b: 1 };
  let hasRendered = false;
  let lastCx = NaN;
  let lastCy = NaN;
  let lastCz = NaN;
  let lastRotX = NaN;
  let lastRotY = NaN;
  let lastRotZ = NaN;
  let lastFx = NaN;
  let lastFy = NaN;
  let lastFz = NaN;
  let lastJumpY = 0;

  const updateAndRender = (
    renderer: THREE.WebGLRenderer,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    nightAmbientLight: THREE.AmbientLight,
    shadowKeyDir: THREE.Vector3,
    shadowsEnabled: boolean,
    nightAmount: number,
    rainAmount: number
  ) => {
    const onFootVisible =
      shadowsEnabled && playerRig.root.parent === scene && playerRig.root.visible;
    if (!onFootVisible) {
      patchMesh.visible = false;
      return;
    }

    const dirLen = shadowKeyDir.length();
    if (dirLen < 1e-4) {
      patchMesh.visible = false;
      return;
    }
    const fx = shadowKeyDir.x / dirLen;
    const fy = shadowKeyDir.y / dirLen;
    const fz = shadowKeyDir.z / dirLen;

    if (fy < 0.08 || sunLight.intensity <= 0.01) {
      patchMesh.visible = false;
      return;
    }

    // Match the exact ambient/(ambient+sun) shadow color multiplier of global world shadows
    const envIntensity = scene.environment ? scene.environmentIntensity : 0;
    computeHeroShadowMultiplier(
      {
        sunColor: sunLight.color,
        sunIntensity: sunLight.intensity,
        hemiSkyColor: hemiLight.color,
        hemiIntensity: hemiLight.intensity,
        nightAmbientColor: nightAmbientLight.color,
        nightAmbientIntensity: nightAmbientLight.intensity,
        keyDirY: fy,
        environmentIntensity: envIntensity,
        nightAmount,
      },
      _mulScratch
    );
    // If direct sun contributes negligibly (e.g. deep overcast), skip rendering
    if (_mulScratch.r > 0.985 && _mulScratch.g > 0.985 && _mulScratch.b > 0.985) {
      patchMesh.visible = false;
      return;
    }
    (patchMat.uniforms.uShadowMul.value as THREE.Color).setRGB(
      _mulScratch.r,
      _mulScratch.g,
      _mulScratch.b
    );

    _rootPos.copy(playerRig.root.position);
    const cx = _rootPos.x;
    const cy = _rootPos.y + 0.9;
    const cz = _rootPos.z;
    const rotX = playerRig.root.rotation.x;
    const rotY = playerRig.root.rotation.y;
    const rotZ = playerRig.root.rotation.z;

    const dirDirty =
      !hasRendered ||
      Math.abs(fx - lastFx) > HERO_SHADOW_DIR_EPS ||
      Math.abs(fy - lastFy) > HERO_SHADOW_DIR_EPS ||
      Math.abs(fz - lastFz) > HERO_SHADOW_DIR_EPS;
    const rootPosDirty =
      !hasRendered ||
      Math.abs(cx - lastCx) > HERO_SHADOW_POS_EPS ||
      Math.abs(cy - lastCy) > HERO_SHADOW_POS_EPS ||
      Math.abs(cz - lastCz) > HERO_SHADOW_POS_EPS;
    const rootRotDirty =
      !hasRendered ||
      Math.abs(rotX - lastRotX) > HERO_SHADOW_MAT_ROT_EPS ||
      Math.abs(rotY - lastRotY) > HERO_SHADOW_MAT_ROT_EPS ||
      Math.abs(rotZ - lastRotZ) > HERO_SHADOW_MAT_ROT_EPS;

    let rtDirty = dirDirty || rootPosDirty || rootRotDirty;
    if (!rtDirty) {
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        const proxy = proxies[i];
        const vis = isHierarchyVisible(src, playerRig.root);
        if (proxy.visible !== vis) {
          rtDirty = true;
          break;
        }
        if (vis && heroShadowMatrixChanged(src.matrixWorld.elements, proxy.matrixWorld.elements)) {
          rtDirty = true;
          break;
        }
      }
    }

    if (rtDirty) {
      // Update silhouette proxy transforms directly from playerRig.shadowCasts
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        const proxy = proxies[i];
        const vis = isHierarchyVisible(src, playerRig.root);
        proxy.visible = vis;
        if (vis) {
          proxy.matrixWorld.copy(src.matrixWorld);
        }
      }

      // Aim tight hero orthographic camera strictly along the quantized world sun direction
      heroCam.up.set(0, Math.abs(fy) > 0.99 ? 0 : 1, Math.abs(fy) > 0.99 ? 1 : 0);
      heroCam.position.set(cx + fx * HERO_CAM_DIST, cy + fy * HERO_CAM_DIST, cz + fz * HERO_CAM_DIST);
      heroCam.lookAt(cx, cy, cz);
      heroCam.updateMatrixWorld();
      heroCam.matrixWorldInverse.copy(heroCam.matrixWorld).invert();
      heroViewProj.multiplyMatrices(heroCam.projectionMatrix, heroCam.matrixWorldInverse);

      // Render silhouette into compact 256x256 RT preserving renderer state
      const prevRT = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      const prevClearAlpha = renderer.getClearAlpha();
      const prevShadowAuto = renderer.shadowMap.autoUpdate;
      const prevShadowNeeds = renderer.shadowMap.needsUpdate;
      renderer.getClearColor(_savedClearColor);

      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(heroRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.render(heroScene, heroCam);

      renderer.setRenderTarget(prevRT);
      renderer.setClearColor(_savedClearColor, prevClearAlpha);
      renderer.autoClear = prevAutoClear;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;

      hasRendered = true;
      lastRotX = rotX;
      lastRotY = rotY;
      lastRotZ = rotZ;
    }

    if (dirDirty || rootPosDirty) {
      // Position and drape the ground patch along the projected shadow direction
      const groundAtPlayer = surfaceHeightAtXZ(cx, cz);
      const jumpY = Math.max(0, _rootPos.y - groundAtPlayer);
      const safeFy = Math.max(0.28, fy);
      const horizLen = Math.hypot(fx, fz);
      // Ground shadow extends opposite the light vector
      const shX = horizLen > 1e-4 ? -fx / horizLen : 0;
      const shZ = horizLen > 1e-4 ? -fz / horizLen : 1;
      // Right vector perpendicular to shadow axis in XZ
      const rtX = -shZ;
      const rtZ = shX;

      const halfWidth = 1.45;
      const shadowReach = Math.min(7.2, Math.max(3.0, 1.9 + (jumpY + 1.85) * (horizLen / safeFy)));
      const centerDist = (jumpY + 0.85) * (horizLen / safeFy);
      const halfLen = shadowReach * 0.5;
      const patchCenterX = cx + shX * centerDist;
      const patchCenterZ = cz + shZ * centerDist;

      let ptr = 0;
      for (let iz = 0; iz <= HERO_PATCH_SEGMENTS; iz++) {
        const vl = (iz / HERO_PATCH_SEGMENTS - 0.5) * 2 * halfLen;
        for (let ix = 0; ix <= HERO_PATCH_SEGMENTS; ix++) {
          const vw = (ix / HERO_PATCH_SEGMENTS - 0.5) * 2 * halfWidth;
          const wx = patchCenterX + shX * vl + rtX * vw;
          const wz = patchCenterZ + shZ * vl + rtZ * vw;
          const gy = surfaceHeightAtXZ(wx, wz);
          positions[ptr * 3] = wx;
          positions[ptr * 3 + 1] = gy + HERO_GROUND_EPS;
          positions[ptr * 3 + 2] = wz;
          groundYs[ptr] = gy;
          ptr++;
        }
      }
      posAttr.needsUpdate = true;
      groundYAttr.needsUpdate = true;

      lastCx = cx;
      lastCy = cy;
      lastCz = cz;
      lastFx = fx;
      lastFy = fy;
      lastFz = fz;
      lastJumpY = jumpY;
    }

    const jumpFade = Math.max(0.35, 1.0 - lastJumpY * 0.16);
    const rainSoft = Math.max(0.45, 1 - rainAmount * 0.25);
    patchMat.uniforms.uOpacity.value = jumpFade * rainSoft;

    const worldShadowTex = sunLight.shadow.map
      ? sunLight.shadow.map.depthTexture ?? sunLight.shadow.map.texture
      : null;
    if (worldShadowTex) {
      patchMat.uniforms.uHasWorldShadow.value = 1.0;
      patchMat.uniforms.uWorldShadowMap.value = worldShadowTex;
      patchMat.uniforms.uWorldShadowMatrix.value = sunLight.shadow.matrix;
      patchMat.uniforms.uWorldShadowBias.value = sunLight.shadow.bias;
      patchMat.uniforms.uWorldNormalBias.value = sunLight.shadow.normalBias;
    } else {
      patchMat.uniforms.uHasWorldShadow.value = 0.0;
      patchMat.uniforms.uWorldShadowMap.value = fallbackWorldShadowTex;
    }

    patchMesh.visible = true;
  };

  const dispose = () => {
    scene.remove(patchMesh);
    heroRT.dispose();
    silMat.dispose();
    patchGeo.dispose();
    patchMat.dispose();
    fallbackWorldShadowTex.dispose();
  };

  return {
    updateAndRender,
    dispose,
  };
}
