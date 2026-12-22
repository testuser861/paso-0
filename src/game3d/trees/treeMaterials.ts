import * as THREE from 'three';
import {
  TREE_LOD0_DIST_M,
  TREE_LOD1_DIST_M,
  TREE_MAX_PROP_DIST_M,
} from './treeSpecies';

export interface TreeShaderUniforms {
  uTreeTime: { value: number };
  uWindStrength: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHemiSkyColor: { value: THREE.Color };
  uHemiGroundColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uLod0Dist: { value: number };
  uLod1Dist: { value: number };
  uMaxPropDist: { value: number };
  uNightBlend: { value: number };
  uCameraPos: { value: THREE.Vector3 };
}

export interface TreeMaterialSet {
  uniforms: TreeShaderUniforms;
  lod0Material: THREE.MeshLambertMaterial;
  lod1Material: THREE.MeshLambertMaterial;
  depthMaterial: THREE.MeshDepthMaterial;
  createImpostorMaterial: (
    colorAtlas: THREE.Texture,
    normalAtlas: THREE.Texture,
    cols: number,
    rows: number,
    viewsPerModel: number
  ) => THREE.ShaderMaterial;
  updateEnvironment: (params: {
    timeSec: number;
    windStrength: number;
    sunDir: THREE.Vector3;
    sunColor: THREE.Color;
    hemiSkyColor: THREE.Color;
    hemiGroundColor: THREE.Color;
    fogColor: THREE.Color;
    fogNear: number;
    fogFar: number;
    nightBlend: number;
    cameraPos: THREE.Vector3;
  }) => void;
  dispose: () => void;
}

const WIND_GLSL_COMMON = /* glsl */ `
attribute float aWindWeight;
attribute float aIsLeaf;
uniform float uTreeTime;
uniform float uWindStrength;
varying float vIsLeaf;
varying vec3 vTreeWorldPos;
varying vec3 vTreeOrigin;
`;

const WIND_GLSL_BEGIN_VERTEX = /* glsl */ `
#include <begin_vertex>
vIsLeaf = aIsLeaf;
vec3 treeInstOrigin = vec3(0.0);
#ifdef USE_INSTANCING
  treeInstOrigin = instanceMatrix[3].xyz;
#endif
vTreeOrigin = treeInstOrigin;
float treePhase = fract(sin(dot(treeInstOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
float swayPrimary = sin(uTreeTime * 1.45 + treePhase + transformed.y * 0.22);
float swaySecondary = cos(uTreeTime * 2.35 + treePhase * 1.7 + transformed.x * 0.55 + transformed.z * 0.45);
float gust = 0.72 + 0.28 * sin(uTreeTime * 0.42 + dot(treeInstOrigin.xz, vec2(0.015, 0.011)));
float windAmp = uWindStrength * aWindWeight * gust;
transformed.x += (swayPrimary * 0.14 + swaySecondary * 0.05) * windAmp;
transformed.z += (swaySecondary * 0.11 + swayPrimary * 0.04) * windAmp;
transformed.y += sin(uTreeTime * 2.9 + treePhase + transformed.x * 0.8) * 0.025 * windAmp * aIsLeaf;
`;

const WORLD_POS_GLSL_PROJECT = /* glsl */ `
#include <project_vertex>
#ifdef USE_INSTANCING
  vTreeWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vTreeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
`;

const BAYER_DITHER_GLSL = /* glsl */ `
float treeBayer4x4(vec2 fragCoord) {
  int x = int(mod(fragCoord.x, 4.0));
  int y = int(mod(fragCoord.y, 4.0));
  int idx = x + y * 4;
  float val = 0.0;
  if (idx == 0) val = 0.0;
  else if (idx == 1) val = 8.0;
  else if (idx == 2) val = 2.0;
  else if (idx == 3) val = 10.0;
  else if (idx == 4) val = 12.0;
  else if (idx == 5) val = 4.0;
  else if (idx == 6) val = 14.0;
  else if (idx == 7) val = 6.0;
  else if (idx == 8) val = 3.0;
  else if (idx == 9) val = 11.0;
  else if (idx == 10) val = 1.0;
  else if (idx == 11) val = 9.0;
  else if (idx == 12) val = 15.0;
  else if (idx == 13) val = 7.0;
  else if (idx == 14) val = 13.0;
  else val = 5.0;
  return (val + 0.5) / 16.0;
}
`;

export function createTreeMaterialSet(
  foliageAtlas: THREE.Texture,
  enableAlphaToCoverage: boolean
): TreeMaterialSet {
  const uniforms: TreeShaderUniforms = {
    uTreeTime: { value: 0 },
    uWindStrength: { value: 0.45 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.42).normalize() },
    uSunColor: { value: new THREE.Color(0xfff1d6) },
    uHemiSkyColor: { value: new THREE.Color(0x9bc7f0) },
    uHemiGroundColor: { value: new THREE.Color(0x4a5038) },
    uFogColor: { value: new THREE.Color(0xbfd4e8) },
    uFogNear: { value: 520 },
    uFogFar: { value: 2450 },
    uLod0Dist: { value: TREE_LOD0_DIST_M },
    uLod1Dist: { value: TREE_LOD1_DIST_M },
    uMaxPropDist: { value: TREE_MAX_PROP_DIST_M },
    uNightBlend: { value: 0 },
    uCameraPos: { value: new THREE.Vector3() },
  };

  const makeLodMaterial = (lodMode: 0 | 1): THREE.MeshLambertMaterial => {
    const mat = new THREE.MeshLambertMaterial({
      map: foliageAtlas,
      vertexColors: true,
      alphaTest: 0.5,
      alphaToCoverage: enableAlphaToCoverage,
      side: THREE.DoubleSide,
      fog: true,
    });
    mat.customProgramCacheKey = () => `aburra_tree_lambert_lod${lodMode}_${enableAlphaToCoverage ? 'a2c' : 'cut'}`;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTreeTime = uniforms.uTreeTime;
      shader.uniforms.uWindStrength = uniforms.uWindStrength;
      shader.uniforms.uSunDir = uniforms.uSunDir;
      shader.uniforms.uSunColor = uniforms.uSunColor;
      shader.uniforms.uLod0Dist = uniforms.uLod0Dist;
      shader.uniforms.uLod1Dist = uniforms.uLod1Dist;
      shader.uniforms.uNightBlend = uniforms.uNightBlend;
      shader.uniforms.uCameraPos = uniforms.uCameraPos;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${WIND_GLSL_COMMON}`)
        .replace('#include <begin_vertex>', WIND_GLSL_BEGIN_VERTEX)
        .replace('#include <project_vertex>', WORLD_POS_GLSL_PROJECT);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uLod0Dist;
uniform float uLod1Dist;
uniform float uNightBlend;
uniform vec3 uCameraPos;
varying float vIsLeaf;
varying vec3 vTreeWorldPos;
varying vec3 vTreeOrigin;
${BAYER_DITHER_GLSL}`
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          // Bayer screen-space dithered LOD transition (zero popping)
          float lodCamDist = length(vTreeOrigin.xz - uCameraPos.xz);
          float bayer = treeBayer4x4(gl_FragCoord.xy);
          ${
            lodMode === 0
              ? `float lodFade = 1.0 - smoothstep(uLod0Dist - 8.0, uLod0Dist, lodCamDist);
                 if (lodFade < bayer) discard;`
              : `float fadeIn = smoothstep(uLod0Dist - 8.0, uLod0Dist, lodCamDist);
                 float fadeOut = 1.0 - smoothstep(uLod1Dist - 16.0, uLod1Dist, lodCamDist);
                 // Keep visible inside Vivero preview (distance < 0.0 handled via uLod0Dist = -100 toggle when needed)
                 if (fadeIn * fadeOut < bayer) discard;`
          }
          if (vIsLeaf > 0.5) {
            #include <alphatest_fragment>
          }
          `
        )
        .replace(
          '#include <lights_fragment_end>',
          /* glsl */ `
          #include <lights_fragment_end>
          // Cheap backlit translucency when sun is behind canopy relative to camera
          if (vIsLeaf > 0.5) {
            vec3 treeViewDir = normalize(vTreeWorldPos - uCameraPos);
            float backLight = pow(max(dot(treeViewDir, uSunDir), 0.0), 3.0);
            float dayFactor = 1.0 - uNightBlend;
            reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * (backLight * 0.65 * dayFactor);
          }
          `
        );
    };

    return mat;
  };

  const lod0Material = makeLodMaterial(0);
  const lod1Material = makeLodMaterial(1);

  const depthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: foliageAtlas,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
  depthMaterial.customProgramCacheKey = () => 'aburra_tree_depth_wind';
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeTime = uniforms.uTreeTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_GLSL_COMMON}`)
      .replace('#include <begin_vertex>', WIND_GLSL_BEGIN_VERTEX)
      .replace('#include <project_vertex>', WORLD_POS_GLSL_PROJECT);
  };

  const impostorMaterials: THREE.ShaderMaterial[] = [];

  const createImpostorMaterial = (
    colorAtlas: THREE.Texture,
    normalAtlas: THREE.Texture,
    cols: number,
    rows: number,
    viewsPerModel: number
  ): THREE.ShaderMaterial => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColorAtlas: { value: colorAtlas },
        uNormalAtlas: { value: normalAtlas },
        uCols: { value: cols },
        uRows: { value: rows },
        uViewsPerModel: { value: viewsPerModel },
        uTreeTime: uniforms.uTreeTime,
        uWindStrength: uniforms.uWindStrength,
        uSunDir: uniforms.uSunDir,
        uSunColor: uniforms.uSunColor,
        uHemiSkyColor: uniforms.uHemiSkyColor,
        uHemiGroundColor: uniforms.uHemiGroundColor,
        uFogColor: uniforms.uFogColor,
        uFogNear: uniforms.uFogNear,
        uFogFar: uniforms.uFogFar,
        uLod1Dist: uniforms.uLod1Dist,
        uMaxPropDist: uniforms.uMaxPropDist,
        uNightBlend: uniforms.uNightBlend,
        uCameraPos: uniforms.uCameraPos,
      },
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      vertexShader: /* glsl */ `
        attribute float aModelId;
        attribute float aTreeRotY;
        attribute vec2 aImpostorSize;
        attribute vec3 aTintColor;
        attribute float aNoFade;

        uniform float uTreeTime;
        uniform float uWindStrength;
        uniform float uCols;
        uniform float uRows;
        uniform float uViewsPerModel;
        uniform vec3 uCameraPos;

        varying vec2 vAtlasUv;
        varying vec3 vWorldPos;
        varying vec3 vOrigin;
        varying vec3 vTint;
        varying float vNoFade;
        varying float vViewYaw;

        void main() {
          vec3 instOrigin = vec3(0.0);
          float instScale = 1.0;
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix[3].xyz;
            instScale = length(instanceMatrix[0].xyz);
          #endif

          // Cylindrical billboard facing camera on XZ plane
          vec2 toCam = uCameraPos.xz - instOrigin.xz;
          float distXZ = max(length(toCam), 0.001);
          vec2 fwd = toCam / distXZ;
          vec2 right = vec2(fwd.y, -fwd.x);

          float width = aImpostorSize.x * instScale;
          float height = aImpostorSize.y * instScale;

          // Subtle top sway synced to global windStrength
          float phase = fract(sin(dot(instOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
          float topMask = clamp(position.y, 0.0, 1.0);
          float sway = sin(uTreeTime * 1.2 + phase) * 0.14 * uWindStrength * topMask;

          vec3 worldPos = instOrigin;
          worldPos.xz += right * (position.x * width + sway);
          worldPos.y += position.y * height;

          // Pick closest horizontal angle out of 8 views relative to instance yaw
          float camAz = atan(fwd.x, fwd.y);
          float relAz = camAz - aTreeRotY;
          float normAz = fract(relAz / 6.2831853 + 1.0);
          float viewIdx = floor(normAz * uViewsPerModel + 0.5);
          if (viewIdx >= uViewsPerModel) viewIdx = 0.0;

          float slotIdx = aModelId * uViewsPerModel + viewIdx;
          float col = mod(slotIdx, uCols);
          float rowFromTop = floor(slotIdx / uCols);
          float rowUv = (uRows - 1.0) - rowFromTop;

          vec2 cellSize = vec2(1.0 / uCols, 1.0 / uRows);
          vec2 pad = cellSize * 0.015;
          vec2 cellMin = vec2(col, rowUv) * cellSize + pad;
          vec2 cellMax = vec2(col + 1.0, rowUv + 1.0) * cellSize - pad;
          vAtlasUv = mix(cellMin, cellMax, uv);

          vWorldPos = worldPos;
          vOrigin = instOrigin;
          vTint = aTintColor;
          vNoFade = aNoFade;
          vViewYaw = (viewIdx / uViewsPerModel) * 6.2831853 + aTreeRotY;

          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uColorAtlas;
        uniform sampler2D uNormalAtlas;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uHemiSkyColor;
        uniform vec3 uHemiGroundColor;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        uniform float uLod1Dist;
        uniform float uMaxPropDist;
        uniform float uNightBlend;
        uniform vec3 uCameraPos;

        varying vec2 vAtlasUv;
        varying vec3 vWorldPos;
        varying vec3 vOrigin;
        varying vec3 vTint;
        varying float vNoFade;
        varying float vViewYaw;

        ${BAYER_DITHER_GLSL}

        void main() {
          vec4 albedoSample = texture2D(uColorAtlas, vAtlasUv);
          if (albedoSample.a < 0.48) discard;

          if (vNoFade < 0.5) {
            float camDist = length(vOrigin.xz - uCameraPos.xz);
            float bayer = treeBayer4x4(gl_FragCoord.xy);
            float fadeIn = smoothstep(uLod1Dist - 16.0, uLod1Dist, camDist);
            float fadeOut = 1.0 - smoothstep(uMaxPropDist - 180.0, uMaxPropDist, camDist);
            if (fadeIn * fadeOut < bayer) discard;
          }

          vec3 encN = texture2D(uNormalAtlas, vAtlasUv).rgb * 2.0 - 1.0;
          // Rotate baked model-space normal by instance azimuth
          float cy = cos(vViewYaw);
          float sy = sin(vViewYaw);
          vec3 N = normalize(vec3(
            encN.x * cy + encN.z * sy,
            max(encN.y, -0.35),
            -encN.x * sy + encN.z * cy
          ));

          float ndl = max(dot(N, uSunDir), 0.0);
          vec3 viewDir = normalize(vWorldPos - uCameraPos);
          float backLight = pow(max(dot(viewDir, uSunDir), 0.0), 3.0) * (1.0 - uNightBlend) * 0.45;
          vec3 hemi = mix(uHemiGroundColor, uHemiSkyColor, N.y * 0.5 + 0.5);
          vec3 lit = albedoSample.rgb * vTint * (hemi * 0.95 + uSunColor * (ndl * 0.85 + backLight));

          float fragDist = length(vWorldPos - uCameraPos);
          float fogFactor = smoothstep(uFogNear, uFogFar, fragDist);
          vec3 finalCol = mix(lit, uFogColor, fogFactor);
          gl_FragColor = vec4(finalCol, 1.0);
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
    createImpostorMaterial,
    updateEnvironment(params) {
      uniforms.uTreeTime.value = params.timeSec;
      uniforms.uWindStrength.value = params.windStrength;
      uniforms.uSunDir.value.copy(params.sunDir).normalize();
      uniforms.uSunColor.value.copy(params.sunColor);
      uniforms.uHemiSkyColor.value.copy(params.hemiSkyColor);
      uniforms.uHemiGroundColor.value.copy(params.hemiGroundColor);
      uniforms.uFogColor.value.copy(params.fogColor);
      uniforms.uFogNear.value = params.fogNear;
      uniforms.uFogFar.value = params.fogFar;
      uniforms.uNightBlend.value = params.nightBlend;
      uniforms.uCameraPos.value.copy(params.cameraPos);
    },
    dispose() {
      lod0Material.dispose();
      lod1Material.dispose();
      depthMaterial.dispose();
      for (const m of impostorMaterials) m.dispose();
    },
  };
}
