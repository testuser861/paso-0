import * as THREE from 'three';
import { buildTreeBufferGeometry, type GeneratedTreeModel } from './treeGenerator';
import { TREE_MODEL_COUNT } from './treeSpecies';

export const IMPOSTOR_VIEWS_PER_MODEL = 8;
export const IMPOSTOR_ATLAS_COLS = 16;
export const IMPOSTOR_ATLAS_ROWS = 12; // 16 * 12 = 192 == 24 models * 8 views

export interface ImpostorModelMetric {
  width: number;
  height: number;
  centerX: number;
  centerZ: number;
}

export interface BakedTreeImpostorAtlas {
  colorTexture: THREE.Texture;
  normalTexture: THREE.Texture;
  metrics: ImpostorModelMetric[];
  cols: number;
  rows: number;
  viewsPerModel: number;
  tileSizePx: number;
  bakeMs: number;
  dispose: () => void;
}

function computeModelImpostorMetrics(models: ReadonlyArray<GeneratedTreeModel>): ImpostorModelMetric[] {
  return models.map((m) => {
    const min = m.lod0.bboxMin;
    const max = m.lod0.bboxMax;
    const spanX = max[0] - min[0];
    const spanZ = max[2] - min[2];
    const maxHoriz = Math.max(spanX, spanZ, 1.0);
    const height = Math.max(max[1] - min[1], 1.0);
    return {
      width: maxHoriz * 1.12,
      height: height * 1.06,
      centerX: (min[0] + max[0]) * 0.5,
      centerZ: (min[2] + max[2]) * 0.5,
    };
  });
}

/**
 * Bakes all 24 tree models from 8 horizontal azimuths into shared Color and Normal atlases
 * at 256 px per view (4096x3072) when supported by GPU, else 128 px per view (2048x1536).
 */
export function bakeTreeImpostorAtlas(
  renderer: THREE.WebGLRenderer,
  models: ReadonlyArray<GeneratedTreeModel>,
  foliageAtlas: THREE.Texture
): BakedTreeImpostorAtlas {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxTexSize = renderer.capabilities?.maxTextureSize ?? 2048;
  const tileSizePx = maxTexSize >= 4096 ? 256 : 128;
  const atlasW = IMPOSTOR_ATLAS_COLS * tileSizePx;
  const atlasH = IMPOSTOR_ATLAS_ROWS * tileSizePx;
  const metrics = computeModelImpostorMetrics(models);

  const colorRT = new THREE.WebGLRenderTarget(atlasW, atlasH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  colorRT.texture.colorSpace = THREE.SRGBColorSpace;

  const normalRT = new THREE.WebGLRenderTarget(atlasW, atlasH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  normalRT.texture.colorSpace = THREE.NoColorSpace;

  const albedoMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: foliageAtlas } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aIsLeaf;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vIsLeaf;
      void main() {
        vUv = uv;
        vColor = color;
        vIsLeaf = aIsLeaf;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vIsLeaf;
      void main() {
        vec4 tex = texture2D(uMap, vUv);
        if (vIsLeaf > 0.5 && tex.a < 0.48) discard;
        vec3 col = vIsLeaf > 0.5 ? tex.rgb * vColor : vColor;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    vertexColors: true,
  });

  const normalMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: foliageAtlas } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aIsLeaf;
      varying vec2 vUv;
      varying vec3 vNormalLocal;
      varying float vIsLeaf;
      void main() {
        vUv = uv;
        vNormalLocal = normalize(normal);
        vIsLeaf = aIsLeaf;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec3 vNormalLocal;
      varying float vIsLeaf;
      void main() {
        if (vIsLeaf > 0.5) {
          vec4 tex = texture2D(uMap, vUv);
          if (tex.a < 0.48) discard;
        }
        gl_FragColor = vec4(normalize(vNormalLocal) * 0.5 + 0.5, 1.0);
      }
    `,
  });

  const bakeScene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), albedoMat);
  mesh.frustumCulled = false;
  bakeScene.add(mesh);

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClearColor = renderer.getClearColor(new THREE.Color());
  const prevClearAlpha = renderer.getClearAlpha();
  const prevViewport = renderer.getViewport(new THREE.Vector4());
  const prevScissor = renderer.getScissor(new THREE.Vector4());
  const prevScissorTest = renderer.getScissorTest();
  const prevToneMapping = renderer.toneMapping;

  renderer.autoClear = false;
  renderer.toneMapping = THREE.NoToneMapping;

  const builtGeos: THREE.BufferGeometry[] = [];
  for (let mIdx = 0; mIdx < Math.min(models.length, TREE_MODEL_COUNT); mIdx++) {
    builtGeos.push(buildTreeBufferGeometry(models[mIdx].lod0));
  }

  const renderPass = (rt: THREE.WebGLRenderTarget, mat: THREE.ShaderMaterial, clearR: number, clearG: number, clearB: number): void => {
    renderer.setRenderTarget(rt);
    renderer.setScissorTest(false);
    renderer.setClearColor(new THREE.Color(clearR, clearG, clearB), 0.0);
    renderer.clear(true, true, false);
    renderer.setScissorTest(true);
    mesh.material = mat;

    for (let mIdx = 0; mIdx < builtGeos.length; mIdx++) {
      mesh.geometry = builtGeos[mIdx];
      const metric = metrics[mIdx];
      const halfW = metric.width * 0.5;
      const halfH = metric.height * 0.5;
      const midY = models[mIdx].lod0.bboxMin[1] + metric.height * 0.48;
      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.near = 0.5;
      camera.far = Math.max(80, metric.width * 4 + metric.height * 2);
      camera.updateProjectionMatrix();

      const camDist = Math.max(24, metric.width * 2.2);
      for (let v = 0; v < IMPOSTOR_VIEWS_PER_MODEL; v++) {
        const slotIdx = mIdx * IMPOSTOR_VIEWS_PER_MODEL + v;
        const col = slotIdx % IMPOSTOR_ATLAS_COLS;
        const rowFromTop = Math.floor(slotIdx / IMPOSTOR_ATLAS_COLS);
        const vpX = col * tileSizePx;
        const vpY = (IMPOSTOR_ATLAS_ROWS - 1 - rowFromTop) * tileSizePx;

        const az = (v / IMPOSTOR_VIEWS_PER_MODEL) * Math.PI * 2;
        camera.position.set(
          metric.centerX + Math.sin(az) * camDist,
          midY + metric.height * 0.06,
          metric.centerZ + Math.cos(az) * camDist
        );
        camera.lookAt(metric.centerX, midY, metric.centerZ);

        renderer.setViewport(vpX, vpY, tileSizePx, tileSizePx);
        renderer.setScissor(vpX, vpY, tileSizePx, tileSizePx);
        renderer.clearDepth();
        renderer.render(bakeScene, camera);
      }
    }
  };

  try {
    renderPass(colorRT, albedoMat, 0.2, 0.35, 0.18);
    renderPass(normalRT, normalMat, 0.5, 0.85, 0.5);
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.setViewport(prevViewport);
    renderer.setScissor(prevScissor);
    renderer.setScissorTest(prevScissorTest);
    renderer.toneMapping = prevToneMapping;
    for (const g of builtGeos) g.dispose();
    albedoMat.dispose();
    normalMat.dispose();
  }

  const bakeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    colorTexture: colorRT.texture,
    normalTexture: normalRT.texture,
    metrics,
    cols: IMPOSTOR_ATLAS_COLS,
    rows: IMPOSTOR_ATLAS_ROWS,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    tileSizePx,
    bakeMs,
    dispose() {
      colorRT.dispose();
      normalRT.dispose();
    },
  };
}

/** Headless/no-WebGL fallback atlas (keeps TreeSystem testable & safe in Node). */
export function createFallbackImpostorAtlas(models: ReadonlyArray<GeneratedTreeModel>): BakedTreeImpostorAtlas {
  const metrics = computeModelImpostorMetrics(models);
  const colorData = new Uint8Array([92, 138, 72, 255]);
  const normalData = new Uint8Array([128, 225, 128, 255]);
  const colorTexture = new THREE.DataTexture(colorData, 1, 1, THREE.RGBAFormat);
  colorTexture.colorSpace = THREE.SRGBColorSpace;
  colorTexture.needsUpdate = true;
  const normalTexture = new THREE.DataTexture(normalData, 1, 1, THREE.RGBAFormat);
  normalTexture.colorSpace = THREE.NoColorSpace;
  normalTexture.needsUpdate = true;
  return {
    colorTexture,
    normalTexture,
    metrics,
    cols: IMPOSTOR_ATLAS_COLS,
    rows: IMPOSTOR_ATLAS_ROWS,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    tileSizePx: 1,
    bakeMs: 0,
    dispose() {
      colorTexture.dispose();
      normalTexture.dispose();
    },
  };
}
