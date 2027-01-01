import * as THREE from 'three';
import { createWorldTextures, type WorldTextureSet } from './textures3d';
import { compressCanvasToTexture, type TextureCompressionCaps } from './textureCompression';
import {
  createBuildingLightingUniforms,
  enhanceBuildingLodMaterial,
  enhanceBuildingMaterial,
  enhanceBuildingWindowMaterial,
  enhanceWorldLambertMaterial,
  enhanceWorldStandardMaterial,
  type BuildingLightingUniforms,
} from './worldShaderEnhancer';
import { createAburraPropGeometries, type AburraPropGeometries } from './aburraPropModels';
import { createLampPoolLightmap, type LampPoolLightmap } from './lampPoolLightmap';

/**
 * Shared material bundle consumed by AburraStreamingWorld across all tiles and supertiles.
 * Tile rigs MUST NEVER call dispose() on any material in this bundle; dispose() is called
 * once when the streaming world itself is destroyed.
 */
export interface AburraMaterialBundle {
  terrain: THREE.Material;
  baseTerrain: THREE.Material;
  roads: THREE.Material;
  unpavedRoads?: THREE.Material;
  intersections?: THREE.Material;
  roadMarkings?: THREE.Material;
  bridges: THREE.Material;
  tunnelPortals: THREE.Material;
  retainingWalls?: THREE.Material;
  water: THREE.Material;
  green: THREE.Material;
  plazas?: THREE.Material;
  sidewalks?: THREE.Material;
  rail: THREE.Material;
  walls: THREE.Material;
  trim: THREE.Material;
  roofs: THREE.Material;
  windows: THREE.Material;
  buildingsSimple: THREE.Material;
  lodVolumes: THREE.Material;
  treeTrunk?: THREE.Material;
  treeCrown?: THREE.Material;
  iron?: THREE.Material;
  concretePole?: THREE.Material;
  lampBulb?: THREE.Material;
  lampBulbCool?: THREE.Material;
  lampCone?: THREE.Material;
  lampPool?: THREE.Material;
  lampPoolLightmap?: LampPoolLightmap;
  signalTrim?: THREE.Material;
  signalLens?: THREE.Material;
  // Lightweight Lambert/opaque materials for distant `mid` tiles (>= 750m away)
  midTerrain?: THREE.Material;
  midRoads?: THREE.Material;
  midIntersections?: THREE.Material;
  midRoadMarkings?: THREE.Material;
  midBridges?: THREE.Material;
  midRetainingWalls?: THREE.Material;
  midWater?: THREE.Material;
  midGreen?: THREE.Material;
  midPlazas?: THREE.Material;
  midSidewalks?: THREE.Material;
  midRail?: THREE.Material;
  midBuildingsSimple?: THREE.Material;
  /** Single shared untextured vertex-colored Lambert material for batched opaque mid-ring layers. */
  midOpaque?: THREE.Material;
  props?: AburraPropGeometries;
  /** Optional environment uniform updater (no-op for headless test bundles). */
  updateEnvironment?: (timeSec: number, nightAmount: number, rainAmount: number) => void;
  setLampFadeRanges?: (coneStart: number, coneEnd: number, poolStart: number, poolEnd: number) => void;
  setAnisotropy?: (anisotropy: number) => void;
  setGlobalLighting?: (
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyTopColor: THREE.Color,
    horizonColor: THREE.Color,
    groundBounceColor: THREE.Color,
    twilight: number
  ) => void;
  dispose: () => void;
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Creates the Aburrá streaming world material bundle reusing the exact same
 * textures, uniforms, and `onBeforeCompile` shader enhancers (`customProgramCacheKey`)
 * as Caldas clásico (`worldProps3d.ts`) so zero parallel shader programs are created.
 */
export function createAburraWorldMaterials(
  maxAnisotropy: number,
  compressionCaps: TextureCompressionCaps = { s3tc: false, s3tcSrgb: false }
): AburraMaterialBundle {
  const textures: WorldTextureSet = createWorldTextures(maxAnisotropy, compressionCaps);
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const nightBlendUniform = { value: 0 };
  const rainWetnessUniform = { value: 0 };
  const waterTimeUniform = { value: 0 };
  const buildingLighting: BuildingLightingUniforms = createBuildingLightingUniforms(
    nightBlendUniform,
    rainWetnessUniform
  );
  const lampPoolLightmap = track(createLampPoolLightmap());
  const lampLightmapUniforms = lampPoolLightmap.uniforms;

  // Matte terrain uses Lambert shading (zero GGX/IBL/bumpMap cost) while keeping grass texture,
  // cavity/vertex AO, night relaxation, and ground-projected streetlamp pools.
  const terrain = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.grassMap,
        polygonOffset: true,
        polygonOffsetFactor: 9,
        polygonOffsetUnits: 9,
      }),
      {
        cavityAo: 0.24,
        vertexAoIndirectBoost: 0.28,
        rainDarkenStrength: 0.08,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Distant & mid-ring Lambert materials sit outside local streetlamp, headlight, siren, and flash ranges.
  // Compiling out PointLight & SpotLight loops eliminates all 14 local light evaluations per distant pixel
  // while keeping exact sun DirectionalLight, HemisphereLight, AmbientLight, textures, vertex colors & fog.
  const noLocalLightsBeginGlsl = THREE.ShaderChunk.lights_fragment_begin
    .replace('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0')
    .replace('#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0');
  const stripLocalLights = <T extends THREE.MeshLambertMaterial>(mat: T): T => {
    mat.customProgramCacheKey = () => 'aburra-far-no-local-lights-v1';
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        noLocalLightsBeginGlsl
      );
    };
    return mat;
  };

  // Distant coarse base terrain (up to 8-10 km) uses Lambert shading instead of PBR+IBL
  // while keeping identical grass texture, vertex colors, and polygonOffset.
  const baseTerrain = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.grassMap,
        polygonOffset: true,
        polygonOffsetFactor: 9,
        polygonOffsetUnits: 9,
      })
    )
  );

  const roads = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltMap,
        bumpMap: textures.asphaltBump,
        bumpScale: 0.22,
        roughnessMap: textures.asphaltRoughness,
        roughness: 0.94,
        metalness: 0.02,
        envMapIntensity: 0.20,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      }),
      {
        cavityAo: 0.20,
        vertexAoIndirectBoost: 0.25,
        asphaltWetFresnel: true,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Plain asphalt (no lane markings) for watertight intersection hubs, corner fillets & T/X aprons.
  // Shares exact shader program cache key with roads/bridges (zero extra shader compilations).
  const intersections = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltPlainMap,
        bumpMap: textures.asphaltBump,
        bumpScale: 0.20,
        roughnessMap: textures.asphaltRoughness,
        roughness: 0.94,
        metalness: 0.02,
        envMapIntensity: 0.20,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
      {
        cavityAo: 0.20,
        vertexAoIndirectBoost: 0.25,
        asphaltWetFresnel: true,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Procedural compacted dirt & gravel material for rural unpaved roads ("vías destapadas").
  const unpavedRoadMap = (() => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    // Base warm compacted Andean earth
    ctx.fillStyle = '#8b6e4b';
    ctx.fillRect(0, 0, 256, 256);

    const rng = makeRng(4419);
    // Subtle wheel-track compaction bands along U ~ 0.28 and 0.72
    const trackGradL = ctx.createLinearGradient(42, 0, 102, 0);
    trackGradL.addColorStop(0, 'rgba(72, 54, 35, 0)');
    trackGradL.addColorStop(0.5, 'rgba(66, 48, 30, 0.26)');
    trackGradL.addColorStop(1, 'rgba(72, 54, 35, 0)');
    ctx.fillStyle = trackGradL;
    ctx.fillRect(42, 0, 60, 256);
    const trackGradR = ctx.createLinearGradient(154, 0, 214, 0);
    trackGradR.addColorStop(0, 'rgba(72, 54, 35, 0)');
    trackGradR.addColorStop(0.5, 'rgba(66, 48, 30, 0.26)');
    trackGradR.addColorStop(1, 'rgba(72, 54, 35, 0)');
    ctx.fillStyle = trackGradR;
    ctx.fillRect(154, 0, 60, 256);

    // Slightly grassier/dustier shoulder edges
    const edgeL = ctx.createLinearGradient(0, 0, 28, 0);
    edgeL.addColorStop(0, 'rgba(104, 86, 56, 0.35)');
    edgeL.addColorStop(1, 'rgba(104, 86, 56, 0)');
    ctx.fillStyle = edgeL;
    ctx.fillRect(0, 0, 28, 256);
    const edgeR = ctx.createLinearGradient(228, 0, 256, 0);
    edgeR.addColorStop(0, 'rgba(104, 86, 56, 0)');
    edgeR.addColorStop(1, 'rgba(104, 86, 56, 0.35)');
    ctx.fillStyle = edgeR;
    ctx.fillRect(228, 0, 28, 256);

    // Fine gravel & soil mottling
    for (let i = 0; i < 1900; i++) {
      const x = rng() * 256;
      const y = rng() * 256;
      const sz = rng() > 0.85 ? 2.5 : 1.5;
      const pick = rng();
      ctx.fillStyle =
        pick > 0.66
          ? 'rgba(176, 152, 118, 0.36)'
          : pick > 0.33
            ? 'rgba(92, 70, 46, 0.32)'
            : 'rgba(130, 106, 76, 0.28)';
      ctx.fillRect(x, y, sz, sz);
    }

    const tex = track(compressCanvasToTexture(c, { isColor: true, anisotropy: maxAnisotropy, caps: compressionCaps }));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  })();

  const unpavedRoads = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: unpavedRoadMap,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      }),
      {
        cavityAo: 0.16,
        vertexAoIndirectBoost: 0.22,
        rainDarkenStrength: 0.18,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // White painted road markings (stop lines & zebra crosswalks) sorted above asphalt via polygonOffset.
  // Flat matte paint uses Lambert shading with lamp lightmap (zero PBR/IBL overhead).
  const roadMarkings = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: 0.5,
        polygonOffsetUnits: 1,
      }),
      {
        cavityAo: 0.08,
        vertexAoIndirectBoost: 0.12,
        rainDarkenStrength: 0.10,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  const bridges = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltPlainMap,
        bumpMap: textures.asphaltBump,
        bumpScale: 0.18,
        roughnessMap: textures.asphaltRoughness,
        roughness: 0.88,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: 4,
        polygonOffsetUnits: 4,
      }),
      {
        cavityAo: 0.28,
        vertexAoIndirectBoost: 0.36,
        asphaltWetFresnel: true,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  const tunnelPortals = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xd6d3d1,
        vertexColors: true,
        map: textures.trimMap,
        bumpMap: textures.trimBump,
        bumpScale: 0.08,
        roughnessMap: textures.trimRoughness,
        roughness: 0.86,
        metalness: 0.02,
      }),
      {
        cavityAo: 0.34,
        vertexAoIndirectBoost: 0.42,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
        lampLightmapMode: 'volume',
      }
    )
  );

  // Concrete panel texture for retaining walls (u = distance / 2m, v = height / 2m)
  const retainingWallMap = (() => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    // Base weathered concrete
    ctx.fillStyle = '#aba69e';
    ctx.fillRect(0, 0, 256, 256);

    const rng = makeRng(7331);
    // Subtle aggregate & formwork variation
    for (let i = 0; i < 420; i++) {
      const x = rng() * 256;
      const y = rng() * 256;
      const w = 4 + rng() * 22;
      const h = 4 + rng() * 16;
      const shade = rng() > 0.5 ? 'rgba(255,252,245,0.06)' : 'rgba(55,52,48,0.08)';
      ctx.fillStyle = shade;
      ctx.fillRect(x, y, w, h);
    }

    // Horizontal formwork lift lines (every 1m = 128px)
    ctx.fillStyle = 'rgba(42, 39, 36, 0.36)';
    ctx.fillRect(0, 0, 256, 3);
    ctx.fillRect(0, 127, 256, 3);
    ctx.fillStyle = 'rgba(240, 236, 228, 0.18)';
    ctx.fillRect(0, 3, 256, 2);
    ctx.fillRect(0, 130, 256, 2);

    // Vertical panel expansion joints (2m panel width = 256px)
    ctx.fillStyle = 'rgba(38, 35, 32, 0.45)';
    ctx.fillRect(0, 0, 3, 256);
    ctx.fillRect(253, 0, 3, 256);
    ctx.fillStyle = 'rgba(240, 236, 228, 0.16)';
    ctx.fillRect(3, 0, 2, 256);

    // Tie-rod holes (2x2 per 2m x 2m panel)
    const tiePts: ReadonlyArray<[number, number]> = [
      [56, 64], [200, 64], [56, 192], [200, 192],
    ];
    for (const [tx, ty] of tiePts) {
      ctx.fillStyle = 'rgba(40, 37, 34, 0.55)';
      ctx.beginPath();
      ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(235, 230, 222, 0.22)';
      ctx.beginPath();
      ctx.arc(tx + 1, ty + 1, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Light rain streaking under joints
    for (let i = 0; i < 18; i++) {
      const sx = rng() * 256;
      const sh = 40 + rng() * 140;
      const grad = ctx.createLinearGradient(0, 0, 0, sh);
      grad.addColorStop(0, 'rgba(58, 55, 50, 0.14)');
      grad.addColorStop(1, 'rgba(58, 55, 50, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(sx, 0, 3 + rng() * 6, sh);
    }

    return compressCanvasToTexture(c, {
      isColor: true,
      anisotropy: Math.min(4, maxAnisotropy),
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      caps: compressionCaps,
      flipY: true,
    });
  })();
  track(retainingWallMap);

  const retainingWalls = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: retainingWallMap,
        bumpMap: textures.trimBump,
        bumpScale: 0.10,
        roughnessMap: textures.trimRoughness,
        roughness: 0.88,
        metalness: 0.02,
      }),
      {
        cavityAo: 0.34,
        vertexAoIndirectBoost: 0.42,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
        lampLightmapMode: 'volume',
      }
    )
  );

  const green = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.grassMap,
        polygonOffset: true,
        polygonOffsetFactor: 7,
        polygonOffsetUnits: 7,
      }),
      {
        cavityAo: 0.20,
        vertexAoIndirectBoost: 0.24,
        rainDarkenStrength: 0.08,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Plaza cobble floor matching stoneMat in worldProps3d.ts (matte Lambert without bump/roughness/IBL)
  const plazas = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xf2ebe0,
        vertexColors: true,
        map: textures.cobbleMap,
        polygonOffset: true,
        polygonOffsetFactor: 5,
        polygonOffsetUnits: 5,
      }),
      {
        cavityAo: 0.24,
        vertexAoIndirectBoost: 0.30,
        rainDarkenStrength: 0.20,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Sidewalk cobble matching sidewalkMat in worldProps3d.ts (matte Lambert without bump/roughness/IBL)
  const sidewalks = track(
    enhanceWorldLambertMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xe6dfd3,
        vertexColors: true,
        map: textures.cobbleMap,
        polygonOffset: true,
        polygonOffsetFactor: 3,
        polygonOffsetUnits: 3,
      }),
      {
        cavityAo: 0.30,
        vertexAoIndirectBoost: 0.45,
        rainDarkenStrength: 0.20,
        wetnessUniform: rainWetnessUniform,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  // Prop materials matching worldProps3d.ts
  const treeTrunk = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({ color: 0x5c3a21, vertexColors: true, roughness: 0.9 }),
      {
        cavityAo: 0.3,
        vertexAoIndirectBoost: 0.35,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
        lampLightmapMode: 'volume',
      }
    )
  );
  const treeCrown = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.84 }),
      {
        cavityAo: 0.42,
        vertexAoIndirectBoost: 0.48,
        nightBlendUniform,
        lampLightmap: lampLightmapUniforms,
        lampLightmapMode: 'foliage',
      }
    )
  );
  const iron = track(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.68 })
  );
  const concretePole = track(
    new THREE.MeshStandardMaterial({ color: 0xa3a097, roughness: 0.9, metalness: 0.02 })
  );
  const lampBulb = track(
    new THREE.MeshStandardMaterial({
      color: 0xfff5d6,
      emissive: 0xffcf70,
      emissiveIntensity: 0.4,
      roughness: 0.2,
    })
  );
  const lampBulbCool = track(
    new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      emissive: 0xdbeafe,
      emissiveIntensity: 0.4,
      roughness: 0.2,
    })
  );
  const lampConeOpacityUniform = { value: 0.0 };
  const lampPoolOpacityUniform = { value: 0.0 };
  const lampConeFadeStartUniform = { value: 24.0 };
  const lampConeFadeEndUniform = { value: 58.0 };
  const lampPoolFadeStartUniform = { value: 210.0 };
  const lampPoolFadeEndUniform = { value: 380.0 };
  const lampCone = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffd27a) },
        uOpacity: lampConeOpacityUniform,
        uFadeStart: lampConeFadeStartUniform,
        uFadeEnd: lampConeFadeEndUniform,
      },
      vertexShader: /* glsl */ `
        attribute float aConeT;
        varying float vConeT;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying float vCamDist;
        void main() {
          vConeT = aConeT;
          vec4 worldPos = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            worldPos = instanceMatrix * worldPos;
          #endif
          vec4 wp = modelMatrix * worldPos;
          vCamDist = length(cameraPosition - wp.xyz);
          vec4 mvPos = viewMatrix * wp;
          vViewPos = -mvPos.xyz;
          vec3 nrm = normal;
          #ifdef USE_INSTANCING
            nrm = mat3(instanceMatrix) * nrm;
          #endif
          vNormalView = normalize(normalMatrix * nrm);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        varying float vConeT;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying float vCamDist;
        void main() {
          float camFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, vCamDist);
          if (camFade < 0.005) discard;
          vec3 viewDir = normalize(vViewPos);
          float edgeFade = pow(clamp(abs(dot(normalize(vNormalView), viewDir)), 0.0, 1.0), 1.9);
          float vertFade = pow(vConeT, 1.85) * smoothstep(0.0, 0.22, vConeT);
          float topSoft = smoothstep(1.0, 0.94, vConeT);
          float alpha = edgeFade * vertFade * (0.65 + 0.35 * topSoft) * uOpacity * camFade;
          if (alpha < 0.002) discard;
          gl_FragColor = vec4(uColor * alpha, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.FrontSide,
    })
  );
  lampCone.visible = false;

  const lampPool = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffc96b) },
        uCoreColor: { value: new THREE.Color(0xffe4a8) },
        uOpacity: lampPoolOpacityUniform,
        uFadeStart: lampPoolFadeStartUniform,
        uFadeEnd: lampPoolFadeEndUniform,
      },
      vertexShader: /* glsl */ `
        attribute float aPoolOn;
        attribute float aPoolLit;
        varying vec2 vUv;
        varying float vCamDist;
        varying float vPoolGain;
        void main() {
          vUv = uv;
          vPoolGain = aPoolOn * aPoolLit;
          vec4 worldPos = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            worldPos = instanceMatrix * worldPos;
          #endif
          vec4 wp = modelMatrix * worldPos;
          vCamDist = length(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform vec3 uCoreColor;
        uniform float uOpacity;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        varying vec2 vUv;
        varying float vCamDist;
        varying float vPoolGain;
        void main() {
          if (vPoolGain < 0.004) discard;
          float camFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, vCamDist);
          if (camFade < 0.005) discard;
          vec2 p = (vUv - 0.5) * 2.0;
          float r2 = dot(p, p);
          if (r2 >= 1.0) discard;
          float r = sqrt(r2);
          float core = exp(-r2 * 4.2);
          float spread = (1.0 - r);
          float glow = (core * 0.58 + spread * spread * 0.44) * smoothstep(1.0, 0.72, r);
          float alpha = glow * uOpacity * camFade * vPoolGain;
          if (alpha < 0.002) discard;
          vec3 col = mix(uColor, uCoreColor, core * 0.5);
          gl_FragColor = vec4(col * alpha, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -10,
      polygonOffsetUnits: -10,
      side: THREE.FrontSide,
    })
  );
  lampPool.visible = false;
  const signalTrim = track(
    new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 })
  );
  const signalLens = track(
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  const props = track(createAburraPropGeometries());

  const rail = track(
    enhanceWorldStandardMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xd4d4d8,
        vertexColors: true,
        bumpMap: textures.trimBump,
        bumpScale: 0.05,
        roughness: 0.72,
        metalness: 0.18,
      }),
      { cavityAo: 0.26, vertexAoIndirectBoost: 0.32, nightBlendUniform }
    )
  );

  // Flowing water texture & program matching Río Medellín in worldProps3d.ts
  const waterTex = (() => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0.0, '#135f73');
    grad.addColorStop(0.22, '#0e7490');
    grad.addColorStop(0.5, '#11809d');
    grad.addColorStop(0.78, '#0e7490');
    grad.addColorStop(1.0, '#135f73');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    const wRng = makeRng(4419);
    for (let i = 0; i < 160; i++) {
      const rx = wRng() * 256;
      const ry = wRng() * 256;
      const rw = 2 + wRng() * 7;
      const rh = 18 + wRng() * 44;
      const bright = wRng() > 0.42;
      ctx.fillStyle = bright ? 'rgba(165, 243, 252, 0.20)' : 'rgba(6, 55, 72, 0.24)';
      ctx.fillRect(rx, ry, rw, rh);
      if (ry + rh > 256) ctx.fillRect(rx, ry - 256, rw, rh);
    }
    return compressCanvasToTexture(c, {
      isColor: true,
      anisotropy: Math.min(4, maxAnisotropy),
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      caps: compressionCaps,
      flipY: true,
    });
  })();
  track(waterTex);

  const water = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: waterTex,
      emissive: 0x062d38,
      emissiveIntensity: 0.2,
      roughness: 0.10,
      metalness: 0.34,
      envMapIntensity: 1.35,
      transparent: true,
      opacity: 0.80,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 5,
      polygonOffsetUnits: 5,
    })
  );
  water.onBeforeCompile = (shader) => {
    shader.uniforms.uWaterTime = waterTimeUniform;
    shader.fragmentShader =
      'uniform float uWaterTime;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
            vec2 flowUvA = vMapUv + vec2(sin(vMapUv.y * 2.4 + uWaterTime * 1.1) * 0.014, -uWaterTime * 0.36);
            vec2 flowUvB = vMapUv * vec2(1.45, 0.85) + vec2(0.21 + cos(vMapUv.y * 3.1 - uWaterTime * 0.8) * 0.012, -uWaterTime * 0.22);
            vec4 sampleA = texture2D( map, flowUvA );
            vec4 sampleB = texture2D( map, flowUvB );
            vec4 mixedWater = mix( sampleA, sampleB, 0.45 );
            float shimmer = smoothstep(0.42, 0.72, (sampleA.b + sampleB.g) * 0.5);
            diffuseColor.rgb *= mixedWater.rgb + vec3(0.06, 0.11, 0.12) * shimmer;
            diffuseColor.a = clamp(diffuseColor.a + shimmer * 0.12, 0.72, 0.90);
          #endif`
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          {
            float waterNdotV = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
            float waterFresnel = pow(1.0 - waterNdotV, 3.0);
            reflectedLight.indirectSpecular += vec3(0.32, 0.48, 0.62) * waterFresnel * 0.55;
          }`
        );
  };
  water.customProgramCacheKey = () => 'medellin-flow-water-v2';

  const walls = track(
    enhanceBuildingMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.facadeMap,
        bumpMap: textures.facadeBump,
        bumpScale: 0.05,
        roughnessMap: textures.facadeRoughness,
        roughness: 0.84,
        metalness: 0.03,
      }),
      {
        cavityAo: 0.44,
        vertexAoIndirectBoost: 0.56,
        groundBounceStrength: 0.42,
        microBumpStrength: 0.055,
        useStyleAttribute: true,
        weathering: true,
        lighting: buildingLighting,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  const trim = track(
    enhanceBuildingMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.trimMap,
        bumpMap: textures.trimBump,
        bumpScale: 0.04,
        roughnessMap: textures.trimRoughness,
        roughness: 0.68,
        metalness: 0.04,
      }),
      {
        cavityAo: 0.44,
        vertexAoIndirectBoost: 0.56,
        groundBounceStrength: 0.46,
        microBumpStrength: 0,
        useStyleAttribute: false,
        weathering: false,
        lighting: buildingLighting,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  const roofs = track(
    enhanceBuildingMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.roofMap,
        bumpMap: textures.roofBump,
        bumpScale: 0.11,
        roughnessMap: textures.roofRoughness,
        roughness: 0.76,
        metalness: 0.05,
      }),
      {
        cavityAo: 0.30,
        vertexAoIndirectBoost: 0.42,
        groundBounceStrength: 0.22,
        microBumpStrength: 0,
        useStyleAttribute: false,
        weathering: false,
        lighting: buildingLighting,
        lampLightmap: lampLightmapUniforms,
      }
    )
  );

  const windows = track(
    enhanceBuildingWindowMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.windowMap,
        roughness: 0.22,
        metalness: 0.24,
        envMapIntensity: 1.4,
      }),
      buildingLighting
    )
  );

  // Mid & far building material shares buildingLod1Mat shader program from worldProps3d.ts
  const buildingsSimple = track(
    enhanceBuildingLodMaterial(
      new THREE.MeshLambertMaterial({
        color: 0xece2d6,
        vertexColors: true,
      }),
      buildingLighting,
      { isUnlit: false }
    )
  );

  // Match Caldas clásico (worldProps3d.ts): prevent single-sided winding or thin overhangs/roofs from leaking sunlight
  walls.shadowSide = THREE.DoubleSide;
  trim.shadowSide = THREE.DoubleSide;
  roofs.shadowSide = THREE.DoubleSide;
  buildingsSimple.shadowSide = THREE.DoubleSide;
  bridges.shadowSide = THREE.DoubleSide;
  tunnelPortals.shadowSide = THREE.DoubleSide;
  retainingWalls.shadowSide = THREE.DoubleSide;
  rail.shadowSide = THREE.DoubleSide;

  // Lightweight mid-ring materials (>= 750m away, ~1-3 px tall at 640x360 internal res).
  // Eliminates bump derivatives, roughness fetches, Fresnel, envMap lookups, and transparent river flow.
  const midTerrain = baseTerrain;
  const midGreen = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.grassMap,
        polygonOffset: true,
        polygonOffsetFactor: 7,
        polygonOffsetUnits: 7,
      })
    )
  );
  const midPlazas = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xf2ebe0,
        vertexColors: true,
        map: textures.cobbleMap,
        polygonOffset: true,
        polygonOffsetFactor: 5,
        polygonOffsetUnits: 5,
      })
    )
  );
  const midSidewalks = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xe6dfd3,
        vertexColors: true,
        map: textures.cobbleMap,
        polygonOffset: true,
        polygonOffsetFactor: 3,
        polygonOffsetUnits: 3,
      })
    )
  );
  const midRoads = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltMap,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      })
    )
  );
  const midIntersections = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltPlainMap,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      })
    )
  );
  const midRoadMarkings = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: 0.5,
        polygonOffsetUnits: 1,
      })
    )
  );
  const midBridges = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: textures.asphaltPlainMap,
        polygonOffset: true,
        polygonOffsetFactor: 4,
        polygonOffsetUnits: 4,
      })
    )
  );
  const midRetainingWalls = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: retainingWallMap,
      })
    )
  );
  const midRail = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xd4d4d8,
        vertexColors: true,
      })
    )
  );
  // Plain Lambert material for mid-ring and far-LOD buildings (never receives aLodWin window ALU, local lights, or casts shadows).
  const midBuildingsSimple = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xece2d6,
        vertexColors: true,
      })
    )
  );
  const midWater = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0x0e7490,
        emissive: 0x062d38,
        emissiveIntensity: 0.2,
        polygonOffset: true,
        polygonOffsetFactor: 5,
        polygonOffsetUnits: 5,
      })
    )
  );
  // Single shared untextured vertex-colored Lambert material for merged mid-ring opaque layers
  // (collapses green, plazas, roads, intersections, bridges, water, rail & buildingsSimple into 1 draw call/tile).
  const midOpaque = track(
    stripLocalLights(
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      })
    )
  );

  return {
    terrain,
    baseTerrain,
    roads,
    unpavedRoads,
    intersections,
    roadMarkings,
    bridges,
    tunnelPortals,
    retainingWalls,
    water,
    green,
    plazas,
    sidewalks,
    rail,
    walls,
    trim,
    roofs,
    windows,
    buildingsSimple,
    lodVolumes: midBuildingsSimple,
    treeTrunk,
    treeCrown,
    iron,
    concretePole,
    lampBulb,
    lampBulbCool,
    lampCone,
    lampPool,
    lampPoolLightmap,
    signalTrim,
    signalLens,
    midTerrain,
    midRoads,
    midIntersections,
    midRoadMarkings,
    midBridges,
    midRetainingWalls,
    midWater,
    midGreen,
    midPlazas,
    midSidewalks,
    midRail,
    midBuildingsSimple,
    midOpaque,
    props,
    updateEnvironment: (() => {
      let lastNightBucket = -1;
      let lastRainBucket = -1;
      return (timeSec: number, nightAmount: number, rainAmount: number) => {
        waterTimeUniform.value = timeSec;
        const nightBucket = Math.round(nightAmount * 250);
        const rainBucket = Math.round(rainAmount * 250);
        const nightChanged = nightBucket !== lastNightBucket;
        const rainChanged = rainBucket !== lastRainBucket;
        if (nightChanged || rainChanged) {
          lastNightBucket = nightBucket;
          nightBlendUniform.value = nightAmount;
          const nightEase = nightAmount * nightAmount * (3 - 2 * nightAmount);
          const rainEase = rainAmount * rainAmount * (3 - 2 * rainAmount);
          const bulbEmissive = 0.35 + nightEase * 3.65 + rainEase * 0.7;
          lampBulb.emissiveIntensity = bulbEmissive;
          lampBulbCool.emissiveIntensity = bulbEmissive * 1.05;
          const coneOpacity = Math.min(0.24, nightEase * 0.19 + rainEase * 0.065);
          lampConeOpacityUniform.value = coneOpacity;
          lampCone.visible = coneOpacity > 0.005;
          const poolOpacity = Math.min(0.46, nightEase * 0.38 + rainEase * 0.12);
          lampPoolOpacityUniform.value = poolOpacity;
          lampPool.visible = false;
          lampPoolLightmap.setOpacity(poolOpacity);

          const dryRoadEnv = 0.20 * (1 - nightEase * 0.55);
          const roadEnv = dryRoadEnv + rainEase * (0.46 - dryRoadEnv);
          roads.envMapIntensity = roadEnv;
          intersections.envMapIntensity = roadEnv;
          bridges.envMapIntensity = roadEnv;
        }
        if (rainChanged) {
          lastRainBucket = rainBucket;
          rainWetnessUniform.value = rainAmount;
          const roadRough = Math.max(0.62, 0.94 - rainAmount * 0.32);
          roads.roughness = roadRough;
          intersections.roughness = roadRough;
          bridges.roughness = Math.max(0.60, 0.88 - rainAmount * 0.28);
        }
      };
    })(),
    setLampFadeRanges(coneStart: number, coneEnd: number, poolStart: number, poolEnd: number) {
      if (Math.abs(lampConeFadeStartUniform.value - coneStart) >= 0.5) {
        lampConeFadeStartUniform.value = coneStart;
      }
      if (Math.abs(lampConeFadeEndUniform.value - coneEnd) >= 0.5) {
        lampConeFadeEndUniform.value = coneEnd;
      }
      if (Math.abs(lampPoolFadeStartUniform.value - poolStart) >= 0.5) {
        lampPoolFadeStartUniform.value = poolStart;
      }
      if (Math.abs(lampPoolFadeEndUniform.value - poolEnd) >= 0.5) {
        lampPoolFadeEndUniform.value = poolEnd;
      }
      lampPoolLightmap.setFadeRange(poolStart, poolEnd);
    },
    setAnisotropy(anisotropy: number) {
      textures.setAnisotropy(anisotropy);
    },
    setGlobalLighting(sunDir, sunColor, skyTopColor, horizonColor, groundBounceColor, twilight) {
      buildingLighting.uSunDir.value.copy(sunDir).normalize();
      buildingLighting.uSunColor.value.copy(sunColor);
      buildingLighting.uSkyTopColor.value.copy(skyTopColor);
      buildingLighting.uHorizonColor.value.copy(horizonColor);
      buildingLighting.uGroundBounceColor.value.copy(groundBounceColor);
      buildingLighting.uTwilight.value = twilight;
    },
    dispose() {
      for (let i = 0; i < disposables.length; i++) {
        disposables[i].dispose();
      }
      disposables.length = 0;
      textures.dispose();
    },
  };
}
