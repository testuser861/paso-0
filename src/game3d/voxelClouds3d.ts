import * as THREE from 'three';
import {
  buildVoxelCloudMesh,
  computeValleCloudBaseAltitudeY,
  computeVoxelCloudLightingWeights,
  computeVoxelCloudWeatherParams,
  createVoxelCloudMeshBuffers,
  createVoxelCloudSpawnSeed,
  VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M,
  VALLE_CLOUD_HORIZON_CELL_XZ,
  VALLE_CLOUD_HORIZON_GRID_SIZE,
  VALLE_CLOUD_HORIZON_INNER_FADE_END_M,
  VALLE_CLOUD_HORIZON_INNER_FADE_START_M,
  VALLE_CLOUD_HORIZON_INNER_SKIP_M,
  VALLE_CLOUD_HORIZON_MAX_QUADS,
  VALLE_CLOUD_HORIZON_OUTER_FADE_END_M,
  VALLE_CLOUD_HORIZON_OUTER_FADE_START_M,
  VALLE_CLOUD_WORLD_SCALE,
  VOXEL_CLOUD_CELL_XZ,
  VOXEL_CLOUD_CELL_Y,
  VOXEL_CLOUD_FAR_CELL_XZ,
  VOXEL_CLOUD_FAR_GRID_SIZE,
  VOXEL_CLOUD_FAR_INNER_FADE_END_M,
  VOXEL_CLOUD_FAR_INNER_FADE_START_M,
  VOXEL_CLOUD_FAR_INNER_SKIP_M,
  VOXEL_CLOUD_FAR_MAX_QUADS,
  VOXEL_CLOUD_FAR_OUTER_FADE_END_M,
  VOXEL_CLOUD_FAR_OUTER_FADE_START_M,
  VOXEL_CLOUD_GRID_SIZE,
  VOXEL_CLOUD_MAX_QUADS,
  VOXEL_CLOUD_MIN_ALTITUDE_M,
  VOXEL_CLOUD_NEAR_FADE_END_M,
  VOXEL_CLOUD_NEAR_FADE_START_M,
  type VoxelCloudSpawnSeed,
  type VoxelCloudWeatherParams,
} from '../game/voxelClouds';
import type { SolarLightingState } from '../game/solarLighting';
import type { WeatherState } from '../game/types';

export interface VoxelCloudValleyConfig {
  enabled: boolean;
  heightBaseM?: number;
}

export interface VoxelCloudSystem3D {
  update: (
    weather: WeatherState,
    solar: SolarLightingState,
    fogDensity: number,
    cameraPos: THREE.Vector3,
    simDt: number,
    solarHours?: number
  ) => void;
  setValleyAltitudeConfig: (enabled: boolean, heightBaseM?: number) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
  mesh: THREE.Mesh;
  farMesh: THREE.Mesh;
  horizonMesh: THREE.Mesh;
}

const VOXEL_CLOUD_VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>

  attribute vec4 aCloudData; // (height01, cavityAo, sunTransmittance, densitySoftness)

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec4 vCloudData;
  varying float vRingFade;
  varying float vOuterFade;

  uniform vec3 uFieldCenter;
  uniform float uInnerFadeStart;
  uniform float uInnerFadeEnd;
  uniform float uOuterFadeStart;
  uniform float uOuterFadeEnd;

  void main() {
    vCloudData = aCloudData;

    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);

    // Seamless annular cross-fade: near LOD 0 fades out into far LOD 1; far LOD 1 fades out to horizon
    float rDist = length(worldPosition.xz - uFieldCenter.xz);
    float outerFade = 1.0 - smoothstep(uOuterFadeStart, uOuterFadeEnd, rDist);
    float innerFade = (uInnerFadeEnd > 0.0)
      ? smoothstep(uInnerFadeStart, uInnerFadeEnd, rDist)
      : 1.0;
    vOuterFade = outerFade;
    vRingFade = innerFade * outerFade;

    vec4 mvPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const VOXEL_CLOUD_FRAG = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec4 vCloudData;
  varying float vRingFade;
  varying float vOuterFade;

  uniform vec3 uKeyDir;
  uniform vec3 uKeyColor;
  uniform float uKeyIntensity;
  uniform vec3 uHemiSkyColor;
  uniform vec3 uHemiGroundColor;
  uniform float uHemiIntensity;
  uniform vec3 uNightAmbientColor;
  uniform float uNightAmbientIntensity;
  uniform vec3 uSkyHorizonColor;
  uniform vec3 uSkyTopColor;
  uniform vec3 uGroundBounceColor;
  uniform float uTwilight;
  uniform float uNightAmount;
  uniform float uOpacity;
  uniform float uBaseDarkness;
  uniform float uSilverLining;
  uniform float uLightningFlash;
  uniform float uLightningScatter;
  uniform vec3 uLightningCenter;
  uniform float uEnvironmentIntensity;
  uniform float uFogScale;
  uniform float uHorizonBlendMask;
  uniform float uAlbedoScale;
  uniform float uDayUndersideMix;
  uniform float uZenithWhiteMix;
  uniform float uHemiBaseFloor;
  uniform float uDirectKeyScale;
  uniform float uNightFloorScale;
  uniform float uSilverScale;
  uniform float uRimBaseFloor;
  uniform float uNightShadeBlend;

  void main() {
    float alpha = uOpacity * vRingFade;
    if (alpha < 0.02) discard;

    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uKeyDir);

    float height01 = vCloudData.x;
    float vertAo = vCloudData.y;
    float sunTrans = vCloudData.z;
    float softness = vCloudData.w;

    // Base water-droplet cloud albedo: crisp bright white on clear days, heavy slate-blue in rain/storm,
    // gradually darkened into deep midnight slate across dusk/night
    float moistureTop = 1.0 - uBaseDarkness * 0.24;
    float moistureBase = 1.0 - uBaseDarkness * 0.68;
    float moistureShade = mix(moistureBase, moistureTop, smoothstep(0.0, 0.95, height01));
    // Soft outer puffs catch slightly brighter scattered light than dense cloud interiors
    float puffLift = mix(1.03, 0.96, softness);
    vec3 nightAlbedoTint = mix(vec3(1.0), vec3(0.76, 0.85, 1.0), uNightShadeBlend);
    vec3 albedo = vec3(0.97, 0.985, 1.0) * nightAlbedoTint * moistureShade * puffLift * uAlbedoScale;

    // 1. Direct directional key light (sun or moon) with wrap diffuse that tightens gently at night
    float nDotL = dot(N, L);
    float wrapBias = mix(0.72, 0.56, uNightShadeBlend);
    float wrapDiff = clamp((nDotL + wrapBias) / (1.0 + wrapBias), 0.0, 1.0);
    // Volumetric voxel self-shadow transmittance (Beer-Lambert ray march from CPU lattice)
    float shadowTerm = mix(0.42, 1.0, sunTrans);
    float effKey = clamp(uKeyIntensity * uDirectKeyScale, 0.0, 1.65);
    vec3 directLight = uKeyColor * effKey * wrapDiff * shadowTerm * mix(0.76, 1.12, height01);

    // 2. Anisotropic Mie forward scattering (silver lining) when viewing cloud edges toward sun/moon
    float viewSunDot = clamp(dot(-V, L), 0.0, 1.0);
    float hg = pow(viewSunDot, 5.0) * 0.55 + pow(viewSunDot, 20.0) * 0.85;
    float edgeMask = clamp(0.42 + (1.0 - vertAo) * 0.25 + height01 * 0.32, 0.25, 1.0);
    vec3 silverGlow = uKeyColor * hg * edgeMask * sunTrans * uSilverLining * uSilverScale * (0.30 + uTwilight * 0.36) * (1.0 - uBaseDarkness * 0.42);

    // 3. Global illumination: airy sky-scattered clouds by day, sky-matched dark indigo silhouettes at night
    float skyUp = N.y * 0.5 + 0.5;
    vec3 skyAmbientRef = mix(uSkyHorizonColor, uSkyTopColor, smoothstep(0.05, 0.92, skyUp));
    vec3 cloudHemiSky = mix(uHemiSkyColor, skyAmbientRef * 1.12, uNightShadeBlend * 0.62);
    vec3 coolShadowTint = mix(
      uSkyTopColor * 0.95 + uSkyHorizonColor * 0.48,
      cloudHemiSky * 1.12,
      0.45
    );
    // Keep clear-day undersides airy and luminous; smoothly retire the bright blue-white lift into night
    vec3 dayUnderside = mix(coolShadowTint, vec3(0.78, 0.85, 0.95), uDayUndersideMix * (1.0 - uBaseDarkness * 0.75));
    vec3 undersideCol = mix(dayUnderside, uSkyHorizonColor * 0.92 + uGroundBounceColor * 0.14, 0.24 + uTwilight * 0.30);
    // Very faint city/terrain radiosity tint only on low flat undersides
    undersideCol += uGroundBounceColor * (clamp(-N.y, 0.0, 1.0) * (1.0 - height01) * 0.10 * (1.0 - uNightAmount * 0.68));
    vec3 zenithCol = mix(cloudHemiSky, vec3(1.0), uZenithWhiteMix * (1.0 - uBaseDarkness * 0.45));
    vec3 hemiBase = mix(undersideCol, zenithCol, smoothstep(0.05, 0.92, skyUp));
    float envBounceBoost = 0.76 + clamp(uEnvironmentIntensity, 0.0, 1.2) * 0.32;
    vec3 hemiLight = hemiBase * (uHemiBaseFloor + uHemiIntensity * 0.72) * envBounceBoost * vertAo;

    // 4. Night ambient floor blended with live sky colors so clouds stay readable cool slate-blue at night
    vec3 nightFloorCol = mix(uNightAmbientColor, skyAmbientRef * 1.35 + uHemiSkyColor * 0.25, 0.38);
    vec3 nightFloor = nightFloorCol * (uNightAmbientIntensity * uNightFloorScale) * (0.60 + 0.40 * vertAo) * (0.70 + 0.30 * skyUp);

    // 5. Localized internal lightning scattering inside storm cumulonimbus towers (triggers HDR bloom!)
    vec3 lightningLight = vec3(0.0);
    if (uLightningFlash > 0.01 && uLightningScatter > 0.01) {
      float lDist = length(vWorldPos - uLightningCenter);
      float localCore = exp(-lDist * lDist / (240.0 * 240.0));
      float deckLift = 0.28 + localCore * 2.15;
      float scatterShape = mix(0.65, 1.30, 1.0 - height01 * 0.42) * (0.72 + (1.0 - vertAo) * 0.45);
      lightningLight = vec3(0.76, 0.88, 1.0) * (uLightningFlash * uLightningScatter * deckLift * scatterShape * 1.45);
    }

    // 6. Warm golden-hour twilight blush along sunlit cloud sides & lower lips
    float twilightSide = (1.0 - abs(N.y) * 0.65) * uTwilight * (0.38 + 0.62 * max(nDotL, 0.0));
    vec3 twilightTint = uSkyHorizonColor * twilightSide * 0.46;

    // Velvety cottony Fresnel rim scattering on rounded cloud silhouettes (soft moonlight at night)
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.35);
    float rimWeight = (0.10 + 0.18 * sunTrans) * (1.0 - uBaseDarkness * 0.45) * (0.65 + 0.35 * skyUp) * mix(1.0, 0.52, uNightShadeBlend);
    vec3 rimGlow = mix(cloudHemiSky, uKeyColor, 0.52) * fresnel * rimWeight * (uRimBaseFloor + (1.0 - uRimBaseFloor) * clamp(uKeyIntensity * 0.4, 0.0, 1.0));

    // Gentle sunlit crown brightness boost & multi-scatter underside softening
    float faceContrast = mix(0.90, 1.08, skyUp);
    vec3 col = albedo * (directLight + hemiLight + nightFloor + twilightTint) * faceContrast;
    col += silverGlow + rimGlow + lightningLight;

    // Height-attenuated atmospheric FogExp2 matching scene.fog (gentler on far LOD so skyline clouds remain legible)
    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float fogEffDepth = vFogDepth * uFogScale;
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * fogEffDepth * fogEffDepth);
      #else
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
      #endif
      col = mix(col, fogColor, clamp(fogFactor * 0.84, 0.0, 0.94));
    #endif

    // Only fade outer horizon ring to sky horizon color; near LOD keeps lit cloud color while blending into far LOD!
    if (uHorizonBlendMask > 0.5) {
      col = mix(uSkyHorizonColor, col, smoothstep(0.02, 0.52, vOuterFade));
    }

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface CloudLodTierConfig {
  name: string;
  gridSize: number;
  cellXZ: number;
  maxQuads: number;
  innerSkipRadiusM: number;
  smoothPasses: 1 | 2;
  sunRaySteps: number;
  rebuildIntervalSec: number;
  innerFadeStart: number;
  innerFadeEnd: number;
  outerFadeStart: number;
  outerFadeEnd: number;
  fogScale: number;
  horizonBlendMask: number;
  renderOrder: number;
  /** Optional low-pass scale on macro/detail noise for ultra-wide horizon LOD grids to avoid Nyquist aliasing */
  macroFreqScale?: number;
}

function createCloudUniforms(cfg: CloudLodTierConfig) {
  return {
    uFieldCenter: { value: new THREE.Vector3(0, 172, 0) },
    uInnerFadeStart: { value: cfg.innerFadeStart },
    uInnerFadeEnd: { value: cfg.innerFadeEnd },
    uOuterFadeStart: { value: cfg.outerFadeStart },
    uOuterFadeEnd: { value: cfg.outerFadeEnd },
    uFogScale: { value: cfg.fogScale },
    uHorizonBlendMask: { value: cfg.horizonBlendMask },
    uKeyDir: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() },
    uKeyColor: { value: new THREE.Color(1, 0.95, 0.86) },
    uKeyIntensity: { value: 2.0 },
    uHemiSkyColor: { value: new THREE.Color(0.45, 0.66, 0.96) },
    uHemiGroundColor: { value: new THREE.Color(0.22, 0.25, 0.20) },
    uHemiIntensity: { value: 0.6 },
    uNightAmbientColor: { value: new THREE.Color(0.32, 0.43, 0.67) },
    uNightAmbientIntensity: { value: 0.0 },
    uSkyHorizonColor: { value: new THREE.Color(0.76, 0.85, 0.92) },
    uSkyTopColor: { value: new THREE.Color(0.18, 0.42, 0.80) },
    uGroundBounceColor: { value: new THREE.Color(0.28, 0.25, 0.20) },
    uTwilight: { value: 0.0 },
    uNightAmount: { value: 0.0 },
    uOpacity: { value: 0.95 },
    uBaseDarkness: { value: 0.04 },
    uSilverLining: { value: 0.90 },
    uLightningFlash: { value: 0.0 },
    uLightningScatter: { value: 0.0 },
    uLightningCenter: { value: new THREE.Vector3(0, 145, 0) },
    uEnvironmentIntensity: { value: 0.45 },
    uAlbedoScale: { value: 1.0 },
    uDayUndersideMix: { value: 0.38 },
    uZenithWhiteMix: { value: 0.58 },
    uHemiBaseFloor: { value: 0.32 },
    uDirectKeyScale: { value: 0.34 },
    uNightFloorScale: { value: 0.24 },
    uSilverScale: { value: 1.0 },
    uRimBaseFloor: { value: 0.60 },
    uNightShadeBlend: { value: 0.0 },
    fogColor: { value: new THREE.Color(0.72, 0.82, 0.89) },
    fogDensity: { value: 0.00072 },
    fogNear: { value: 200 },
    fogFar: { value: 2200 },
  };
}

interface CloudLodRing {
  cfg: CloudLodTierConfig;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.ShaderMaterial;
  uniforms: ReturnType<typeof createCloudUniforms>;
  rebuild: (
    anchorX: number,
    anchorZ: number,
    params: VoxelCloudWeatherParams,
    morphTime: number,
    sunX: number,
    sunY: number,
    sunZ: number
  ) => void;
  updateIfNeeded: (
    params: VoxelCloudWeatherParams,
    cameraPos: THREE.Vector3,
    windOffsetX: number,
    windOffsetZ: number,
    currentBaseY: number,
    morphTime: number,
    sunDir: { x: number; y: number; z: number },
    dt: number,
    worldScale?: number
  ) => void;
  dispose: () => void;
}

function createCloudLodRing(
  scene: THREE.Scene,
  cfg: CloudLodTierConfig,
  spawnSeed: VoxelCloudSpawnSeed
): CloudLodRing {
  const buffers = createVoxelCloudMeshBuffers(cfg.maxQuads, cfg.gridSize);

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(buffers.positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(buffers.normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  const uvAttr = new THREE.BufferAttribute(buffers.uvs, 2);
  uvAttr.setUsage(THREE.DynamicDrawUsage);
  const dataAttr = new THREE.BufferAttribute(buffers.cloudData, 4);
  dataAttr.setUsage(THREE.DynamicDrawUsage);
  const idxAttr = new THREE.BufferAttribute(buffers.indices, 1);
  idxAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('normal', normAttr);
  geo.setAttribute('uv', uvAttr);
  geo.setAttribute('aCloudData', dataAttr);
  geo.setIndex(idxAttr);
  geo.setDrawRange(0, 0);

  const uniforms = createCloudUniforms(cfg);
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VOXEL_CLOUD_VERT,
    fragmentShader: VOXEL_CLOUD_FRAG,
    transparent: true,
    depthWrite: true,
    fog: true,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = cfg.renderOrder;
  mesh.name = cfg.name;
  scene.add(mesh);

  let hasBuilt = false;
  let rebuildAcc = 0;
  let lastAnchorX = 0;
  let lastAnchorZ = 0;
  let lastSunX = Number.NaN;
  let lastSunY = Number.NaN;
  let lastSunZ = Number.NaN;
  let lastCoverage = Number.NaN;
  let lastMaxLayers = -1;
  let lastAnvil = Number.NaN;

  const rebuild = (
    anchorX: number,
    anchorZ: number,
    params: VoxelCloudWeatherParams,
    morphTime: number,
    sunX: number,
    sunY: number,
    sunZ: number
  ) => {
    const buildParams: VoxelCloudWeatherParams =
      cfg.macroFreqScale !== undefined && cfg.macroFreqScale !== 1
        ? {
            ...params,
            macroFreq: params.macroFreq * cfg.macroFreqScale,
            detailFreq: params.detailFreq * cfg.macroFreqScale,
          }
        : params;
    buildVoxelCloudMesh(
      {
        anchorCellX: anchorX,
        anchorCellZ: anchorZ,
        params: buildParams,
        morphTime,
        sunDirX: sunX,
        sunDirY: sunY,
        sunDirZ: sunZ,
        seed: spawnSeed,
        cellXZ: cfg.cellXZ,
        innerSkipRadiusM: cfg.innerSkipRadiusM,
        smoothPasses: cfg.smoothPasses,
        sunRaySteps: cfg.sunRaySteps,
        maxQuads: cfg.maxQuads,
      },
      buffers
    );

    const vc = buffers.vertexCount;
    const ic = buffers.indexCount;
    posAttr.clearUpdateRanges();
    normAttr.clearUpdateRanges();
    uvAttr.clearUpdateRanges();
    dataAttr.clearUpdateRanges();
    idxAttr.clearUpdateRanges();
    if (vc > 0) {
      posAttr.addUpdateRange(0, vc * 3);
      normAttr.addUpdateRange(0, vc * 3);
      uvAttr.addUpdateRange(0, vc * 2);
      dataAttr.addUpdateRange(0, vc * 4);
      idxAttr.addUpdateRange(0, ic);
    }
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    dataAttr.needsUpdate = true;
    idxAttr.needsUpdate = true;
    geo.setDrawRange(0, ic);

    hasBuilt = true;
    lastAnchorX = anchorX;
    lastAnchorZ = anchorZ;
    lastSunX = sunX;
    lastSunY = sunY;
    lastSunZ = sunZ;
    lastCoverage = params.coverage;
    lastMaxLayers = params.maxLayers;
    lastAnvil = params.anvilSpread;
  };

  const updateIfNeeded = (
    params: VoxelCloudWeatherParams,
    cameraPos: THREE.Vector3,
    windOffsetX: number,
    windOffsetZ: number,
    currentBaseY: number,
    morphTime: number,
    sunDir: { x: number; y: number; z: number },
    dt: number,
    worldScale = 1
  ) => {
    rebuildAcc += dt;
    const worldCellXZ = cfg.cellXZ * worldScale;
    const anchorX = Math.round((cameraPos.x - windOffsetX) / worldCellXZ);
    const anchorZ = Math.round((cameraPos.z - windOffsetZ) / worldCellXZ);
    const sunDot = Number.isNaN(lastSunX)
      ? 0
      : sunDir.x * lastSunX + sunDir.y * lastSunY + sunDir.z * lastSunZ;

    const needsRebuild =
      !hasBuilt ||
      anchorX !== lastAnchorX ||
      anchorZ !== lastAnchorZ ||
      rebuildAcc >= cfg.rebuildIntervalSec ||
      sunDot < 0.9985 ||
      Math.abs(params.coverage - lastCoverage) >= 0.01 ||
      params.maxLayers !== lastMaxLayers ||
      Math.abs(params.anvilSpread - lastAnvil) >= 0.02;

    if (needsRebuild) {
      rebuildAcc = 0;
      rebuild(anchorX, anchorZ, params, morphTime, sunDir.x, sunDir.y, sunDir.z);
    }

    const fieldX = anchorX * worldCellXZ + windOffsetX;
    const fieldZ = anchorZ * worldCellXZ + windOffsetZ;
    mesh.scale.setScalar(worldScale);
    mesh.position.set(fieldX, currentBaseY, fieldZ);
    mesh.updateMatrixWorld();
  };

  const dispose = () => {
    scene.remove(mesh);
    geo.dispose();
    mat.dispose();
  };

  return { cfg, mesh, geo, mat, uniforms, rebuild, updateIfNeeded, dispose };
}

export function createVoxelCloudSystem3D(
  scene: THREE.Scene,
  seed?: VoxelCloudSpawnSeed,
  valleyConfig?: VoxelCloudValleyConfig
): VoxelCloudSystem3D {
  const spawnSeed = seed ?? createVoxelCloudSpawnSeed();

  const horizonRing = createCloudLodRing(
    scene,
    {
      name: 'caldas_voxel_clouds_horizon_lod',
      gridSize: VALLE_CLOUD_HORIZON_GRID_SIZE,
      cellXZ: VALLE_CLOUD_HORIZON_CELL_XZ,
      maxQuads: VALLE_CLOUD_HORIZON_MAX_QUADS,
      innerSkipRadiusM: VALLE_CLOUD_HORIZON_INNER_SKIP_M,
      smoothPasses: 1,
      sunRaySteps: 2,
      rebuildIntervalSec: 5.5,
      innerFadeStart: VALLE_CLOUD_HORIZON_INNER_FADE_START_M,
      innerFadeEnd: VALLE_CLOUD_HORIZON_INNER_FADE_END_M,
      outerFadeStart: VALLE_CLOUD_HORIZON_OUTER_FADE_START_M,
      outerFadeEnd: VALLE_CLOUD_HORIZON_OUTER_FADE_END_M,
      fogScale: 0.042,
      horizonBlendMask: 1.0,
      renderOrder: -3,
      macroFreqScale: 0.22,
    },
    spawnSeed
  );
  horizonRing.mesh.visible = false;

  const farRing = createCloudLodRing(
    scene,
    {
      name: 'caldas_voxel_clouds_far_lod',
      gridSize: VOXEL_CLOUD_FAR_GRID_SIZE,
      cellXZ: VOXEL_CLOUD_FAR_CELL_XZ,
      maxQuads: VOXEL_CLOUD_FAR_MAX_QUADS,
      innerSkipRadiusM: VOXEL_CLOUD_FAR_INNER_SKIP_M,
      smoothPasses: 2,
      sunRaySteps: 3,
      rebuildIntervalSec: 3.2,
      innerFadeStart: VOXEL_CLOUD_FAR_INNER_FADE_START_M,
      innerFadeEnd: VOXEL_CLOUD_FAR_INNER_FADE_END_M,
      outerFadeStart: VOXEL_CLOUD_FAR_OUTER_FADE_START_M,
      outerFadeEnd: VOXEL_CLOUD_FAR_OUTER_FADE_END_M,
      fogScale: 0.36,
      horizonBlendMask: 1.0,
      renderOrder: -2,
    },
    spawnSeed
  );

  const nearRing = createCloudLodRing(
    scene,
    {
      name: 'caldas_voxel_clouds',
      gridSize: VOXEL_CLOUD_GRID_SIZE,
      cellXZ: VOXEL_CLOUD_CELL_XZ,
      maxQuads: VOXEL_CLOUD_MAX_QUADS,
      innerSkipRadiusM: 0,
      smoothPasses: 2,
      sunRaySteps: 5,
      rebuildIntervalSec: 1.2,
      innerFadeStart: -1,
      innerFadeEnd: -1,
      outerFadeStart: VOXEL_CLOUD_NEAR_FADE_START_M,
      outerFadeEnd: VOXEL_CLOUD_NEAR_FADE_END_M,
      fogScale: 0.56,
      horizonBlendMask: 0.0,
      renderOrder: -1,
    },
    spawnSeed
  );

  const rings = [horizonRing, farRing, nearRing];

  let valleyEnabled = false;
  let valleyHeightBaseM = VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M;
  let worldScale = 1.0;

  let windOffsetX = 0;
  let windOffsetZ = 0;
  let morphTime = 0;
  let hasInit = false;
  let currentBaseY = 172;
  let lastLightningFlash = 0;
  const lightningCenter = new THREE.Vector3(0, 145, 0);

  const applyRingScaleUniforms = () => {
    worldScale = valleyEnabled ? VALLE_CLOUD_WORLD_SCALE : 1.0;
    horizonRing.mesh.visible = valleyEnabled && nearRing.mesh.visible;
    for (const ring of rings) {
      const u = ring.uniforms;
      const c = ring.cfg;
      u.uInnerFadeStart.value = c.innerFadeStart > 0 ? c.innerFadeStart * worldScale : c.innerFadeStart;
      u.uInnerFadeEnd.value = c.innerFadeEnd > 0 ? c.innerFadeEnd * worldScale : c.innerFadeEnd;
      u.uOuterFadeStart.value = c.outerFadeStart * worldScale;
      u.uOuterFadeEnd.value = c.outerFadeEnd * worldScale;
      if (valleyEnabled) {
        // Clouds sit 900–1,500m overhead and extend 16 km across Valle de Aburrá:
        // keep LOD 1 seamlessly handing off into LOD 2 (no sky-color fade seam) and soften fog
        // progressively so horizon clouds remain visible down to the mountain ridges.
        u.uHorizonBlendMask.value = c.renderOrder === -3 ? 1.0 : 0.0;
        u.uFogScale.value =
          c.renderOrder === -1 ? 0.1 : c.renderOrder === -2 ? 0.07 : 0.042;
      } else {
        u.uHorizonBlendMask.value = c.horizonBlendMask;
        u.uFogScale.value = c.fogScale;
      }
      ring.mesh.scale.setScalar(worldScale);
    }
  };

  const setValleyAltitudeConfig = (enabled: boolean, heightBaseM?: number) => {
    const nextBase =
      typeof heightBaseM === 'number' && Number.isFinite(heightBaseM)
        ? heightBaseM
        : VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M;
    const changed = enabled !== valleyEnabled || nextBase !== valleyHeightBaseM;
    valleyEnabled = enabled;
    valleyHeightBaseM = nextBase;
    applyRingScaleUniforms();
    if (changed) {
      hasInit = false;
    }
  };

  if (valleyConfig?.enabled) {
    setValleyAltitudeConfig(true, valleyConfig.heightBaseM);
  }

  const syncUniforms = (
    u: ReturnType<typeof createCloudUniforms>,
    solar: SolarLightingState,
    params: VoxelCloudWeatherParams,
    fogDensity: number,
    cameraPos: THREE.Vector3,
    flash: number
  ) => {
    const kDir = solar.keyLightDir;
    u.uFieldCenter.value.set(cameraPos.x, currentBaseY, cameraPos.z);
    u.uKeyDir.value.set(kDir.x, kDir.y, kDir.z).normalize();
    u.uKeyColor.value.setRGB(
      solar.keyLightRgb[0],
      solar.keyLightRgb[1],
      solar.keyLightRgb[2],
      THREE.SRGBColorSpace
    );
    u.uKeyIntensity.value = solar.keyLightIntensity;
    u.uHemiSkyColor.value.setRGB(
      solar.hemiSkyRgb[0],
      solar.hemiSkyRgb[1],
      solar.hemiSkyRgb[2],
      THREE.SRGBColorSpace
    );
    u.uHemiGroundColor.value.setRGB(
      solar.hemiGroundRgb[0],
      solar.hemiGroundRgb[1],
      solar.hemiGroundRgb[2],
      THREE.SRGBColorSpace
    );
    u.uHemiIntensity.value = solar.hemiIntensity;
    u.uNightAmbientColor.value.setRGB(
      solar.nightBaseAmbientRgb[0],
      solar.nightBaseAmbientRgb[1],
      solar.nightBaseAmbientRgb[2],
      THREE.SRGBColorSpace
    );
    u.uNightAmbientIntensity.value = solar.nightBaseAmbientIntensity;
    u.uSkyHorizonColor.value.setRGB(
      solar.skyHorizonRgb[0],
      solar.skyHorizonRgb[1],
      solar.skyHorizonRgb[2],
      THREE.SRGBColorSpace
    );
    u.uSkyTopColor.value.setRGB(
      solar.skyTopRgb[0],
      solar.skyTopRgb[1],
      solar.skyTopRgb[2],
      THREE.SRGBColorSpace
    );
    u.uGroundBounceColor.value.setRGB(
      solar.hemiGroundRgb[0] * 1.15 + solar.skyHorizonRgb[0] * 0.25,
      solar.hemiGroundRgb[1] * 1.15 + solar.skyHorizonRgb[1] * 0.22,
      solar.hemiGroundRgb[2] * 1.1 + solar.skyHorizonRgb[2] * 0.2,
      THREE.SRGBColorSpace
    );
    u.uTwilight.value = solar.twilight01;
    u.uNightAmount.value = solar.nightAmount;
    u.uOpacity.value = params.opacity;
    u.uBaseDarkness.value = params.baseDarkness;
    u.uSilverLining.value = params.silverLining;
    u.uLightningFlash.value = flash;
    u.uLightningScatter.value = params.lightningScatter;
    u.uLightningCenter.value.copy(lightningCenter);
    u.uEnvironmentIntensity.value = solar.environmentIntensity;
    const lw = computeVoxelCloudLightingWeights(solar.nightAmount, solar.twilight01);
    u.uAlbedoScale.value = lw.albedoScale;
    u.uDayUndersideMix.value = lw.dayUndersideMix;
    u.uZenithWhiteMix.value = lw.zenithWhiteMix;
    u.uHemiBaseFloor.value = lw.hemiBaseFloor;
    u.uDirectKeyScale.value = lw.directKeyScale;
    u.uNightFloorScale.value = lw.nightFloorScale;
    u.uSilverScale.value = lw.silverLiningScale;
    u.uRimBaseFloor.value = lw.rimBaseFloor;
    u.uNightShadeBlend.value = lw.nightShadeBlend;
    u.fogColor.value.setRGB(
      solar.fogRgb[0],
      solar.fogRgb[1],
      solar.fogRgb[2],
      THREE.SRGBColorSpace
    );
    u.fogDensity.value = fogDensity;
  };

  const update = (
    weather: WeatherState,
    solar: SolarLightingState,
    fogDensity: number,
    cameraPos: THREE.Vector3,
    simDt: number,
    solarHours = 12
  ) => {
    const safeDt = Math.max(0, Math.min(0.25, simDt));
    const params = computeVoxelCloudWeatherParams(
      weather,
      solar.nightAmount,
      solar.twilight01,
      spawnSeed
    );

    windOffsetX += params.windSpeedX * worldScale * safeDt;
    windOffsetZ += params.windSpeedZ * worldScale * safeDt;
    morphTime += params.morphRate * safeDt;

    const targetBaseY = valleyEnabled
      ? computeValleCloudBaseAltitudeY(weather, solarHours, valleyHeightBaseM, spawnSeed)
      : Math.max(VOXEL_CLOUD_MIN_ALTITUDE_M, params.baseAltitudeM);
    if (!hasInit) {
      currentBaseY = targetBaseY;
      hasInit = true;
    } else {
      const kAlt = 1 - Math.exp(-safeDt * 0.45);
      currentBaseY += (targetBaseY - currentBaseY) * kAlt;
    }

    const flash = Math.max(0, Math.min(1.5, weather.lightningFlash));
    if (flash > lastLightningFlash + 0.25) {
      const ang = Math.random() * Math.PI * 2;
      const dist = (90 + Math.random() * 860) * worldScale;
      lightningCenter.set(
        cameraPos.x + Math.cos(ang) * dist,
        currentBaseY + VOXEL_CLOUD_CELL_Y * worldScale * (1.2 + Math.random() * 2.4),
        cameraPos.z + Math.sin(ang) * dist
      );
    }
    lastLightningFlash = flash;

    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      if (ring === horizonRing && !valleyEnabled) continue;
      ring.updateIfNeeded(
        params,
        cameraPos,
        windOffsetX,
        windOffsetZ,
        currentBaseY,
        morphTime,
        solar.keyLightDir,
        safeDt,
        worldScale
      );
      syncUniforms(ring.uniforms, solar, params, fogDensity, cameraPos, flash);
    }
  };

  const setVisible = (visible: boolean) => {
    nearRing.mesh.visible = visible;
    farRing.mesh.visible = visible;
    horizonRing.mesh.visible = visible && valleyEnabled;
  };

  const dispose = () => {
    nearRing.dispose();
    farRing.dispose();
    horizonRing.dispose();
  };

  return {
    update,
    setValleyAltitudeConfig,
    setVisible,
    dispose,
    mesh: nearRing.mesh,
    farMesh: farRing.mesh,
    horizonMesh: horizonRing.mesh,
  };
}
