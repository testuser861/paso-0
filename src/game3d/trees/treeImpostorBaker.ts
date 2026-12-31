import * as THREE from 'three';
import { buildTreeBufferGeometry, type GeneratedTreeModel } from './treeGenerator';
import { TREE_MODEL_COUNT } from './treeSpecies';
import {
  buildCoveragePreservedMipmaps,
  buildCoveragePreservedMipmapsAsync,
  dilateRgbaColorRegion,
  dilateRgbaColorRegionAsync,
  yieldTreeTaskFrame,
  type MipLevelData,
} from './treeTextures';

export const IMPOSTOR_HORIZ_VIEWS = 8;
export const IMPOSTOR_TOP_VIEW_INDEX = 8;
export const IMPOSTOR_VIEWS_PER_MODEL = 9; // 8 horizontal azimuths + 1 zenith (top-down)
export const IMPOSTOR_ATLAS_COLS = 18;
export const IMPOSTOR_ATLAS_ROWS = 18; // 18 * 18 = 324 >= 324 == 36 models * 9 views
export const IMPOSTOR_NORMAL_COLS = 36;
export const IMPOSTOR_NORMAL_ROWS = 9; // 36 * 9 = 324 >= 324 == 36 models * 9 views at half tile resolution

export interface ImpostorModelMetric {
  width: number;
  height: number;
  minY: number;
  centerX: number;
  centerZ: number;
}

export interface ImpostorAtlasLayout {
  colorCols: number;
  colorRows: number;
  normalCols: number;
  normalRows: number;
  horizViews: number;
  viewsPerModel: number;
  tileSizePx: number;
  normalTileSizePx: number;
  atlasW: number;
  atlasH: number;
  colorH: number;
  normalH: number;
  combinedAtlas: boolean;
  /** Fraction of total atlas height occupied by color region (v in [0, colorVScale]). */
  colorVScale: number;
  /** V offset where normal region starts (v in [normalVOffset, normalVOffset + normalVScale]). */
  normalVOffset: number;
  normalVScale: number;
  vramBytes: number;
}

export interface BakedTreeImpostorAtlas {
  colorTexture: THREE.Texture;
  normalTexture: THREE.Texture;
  metrics: ImpostorModelMetric[];
  layout: ImpostorAtlasLayout;
  cols: number;
  rows: number;
  viewsPerModel: number;
  horizViews: number;
  tileSizePx: number;
  combinedAtlas: boolean;
  vramBytes: number;
  bakeMs: number;
  dispose: () => void;
}

export function computeImpostorTileSizePx(maxTextureSize: number): number {
  return maxTextureSize >= 8192 ? 192 : 128;
}

export function computeImpostorAtlasLayout(tileSizePx: number): ImpostorAtlasLayout {
  const normalTileSizePx = Math.max(1, tileSizePx >> 1);
  const atlasW = IMPOSTOR_ATLAS_COLS * tileSizePx;
  const colorH = IMPOSTOR_ATLAS_ROWS * tileSizePx;
  const normalH = IMPOSTOR_NORMAL_ROWS * normalTileSizePx;
  const atlasH = colorH + normalH;
  // Exact RGBA8 bytes including full mipmap chain (~4/3)
  let vramBytes = 0;
  let mw = atlasW;
  let mh = atlasH;
  for (;;) {
    vramBytes += mw * mh * 4;
    if (mw === 1 && mh === 1) break;
    mw = Math.max(1, mw >> 1);
    mh = Math.max(1, mh >> 1);
  }
  return {
    colorCols: IMPOSTOR_ATLAS_COLS,
    colorRows: IMPOSTOR_ATLAS_ROWS,
    normalCols: IMPOSTOR_NORMAL_COLS,
    normalRows: IMPOSTOR_NORMAL_ROWS,
    horizViews: IMPOSTOR_HORIZ_VIEWS,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    tileSizePx,
    normalTileSizePx,
    atlasW,
    atlasH,
    colorH,
    normalH,
    combinedAtlas: true,
    colorVScale: colorH / atlasH,
    normalVOffset: colorH / atlasH,
    normalVScale: normalH / atlasH,
    vramBytes,
  };
}

export function computeModelImpostorMetrics(models: ReadonlyArray<GeneratedTreeModel>): ImpostorModelMetric[] {
  return models.map((m) => {
    const min = m.lod0.bboxMin;
    const max = m.lod0.bboxMax;
    const maxAbsXZ = Math.max(
      Math.abs(min[0]),
      Math.abs(max[0]),
      Math.abs(min[2]),
      Math.abs(max[2]),
      0.5
    );
    const height = Math.max(max[1] - min[1], 1.0);
    return {
      width: 2 * maxAbsXZ * 1.06,
      height,
      minY: min[1],
      centerX: 0,
      centerZ: 0,
    };
  });
}

/**
 * Bakes all 24 tree models from 8 horizontal azimuths + 1 zenith view into a single
 * combined linear RGBA atlas:
 * - Color region: 18x12 grid of 128px (2304x1536) — or 192px when maxTextureSize >= 8192
 * - Normal region: 36x6 grid of 64px (2304x384) packed beneath color
 * Total at 128px = 2304x1920 = 17.7 MB base / 23.6 MB with full mipmaps (<= 30 MB).
 * Color is dilated >= 8 px into transparent pixels and mipmaps preserve alpha coverage per cell.
 */
export function bakeTreeImpostorAtlas(
  renderer: THREE.WebGLRenderer,
  models: ReadonlyArray<GeneratedTreeModel>,
  foliageAtlas: THREE.Texture
): BakedTreeImpostorAtlas {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxTexSize = renderer.capabilities?.maxTextureSize ?? 2048;
  const tileSizePx = computeImpostorTileSizePx(maxTexSize);
  const layout = computeImpostorAtlasLayout(tileSizePx);
  const metrics = computeModelImpostorMetrics(models);

  const colorRT = new THREE.WebGLRenderTarget(layout.atlasW, layout.colorH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  colorRT.texture.colorSpace = THREE.NoColorSpace;

  const normalRT = new THREE.WebGLRenderTarget(layout.atlasW, layout.normalH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  normalRT.texture.colorSpace = THREE.NoColorSpace;

  // Bake linear RGB albedo directly into colorRT (matches NoColorSpace combined atlas with zero sRGB double-decode)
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

  const renderPass = (
    rt: THREE.WebGLRenderTarget,
    mat: THREE.ShaderMaterial,
    cols: number,
    rows: number,
    cellPx: number,
    clearR: number,
    clearG: number,
    clearB: number
  ): void => {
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
      // Bottom edge of frame is exactly y = minY; camera is at midY with zero tilt, aimed at trunk axis (0, midY, 0)
      const midY = metric.minY + halfH;
      const camDist = Math.max(24, metric.width * 2.2);

      camera.near = 0.5;
      camera.far = Math.max(80, metric.width * 4 + metric.height * 2 + camDist);

      // 8 horizontal azimuth views
      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.up.set(0, 1, 0);
      camera.updateProjectionMatrix();

      for (let v = 0; v < IMPOSTOR_HORIZ_VIEWS; v++) {
        const slotIdx = mIdx * IMPOSTOR_VIEWS_PER_MODEL + v;
        const col = slotIdx % cols;
        const rowFromTop = Math.floor(slotIdx / cols);
        const vpX = col * cellPx;
        const vpY = (rows - 1 - rowFromTop) * cellPx;

        const az = (v / IMPOSTOR_HORIZ_VIEWS) * Math.PI * 2;
        camera.position.set(
          Math.sin(az) * camDist,
          midY,
          Math.cos(az) * camDist
        );
        camera.lookAt(0, midY, 0);

        renderer.setViewport(vpX, vpY, cellPx, cellPx);
        renderer.setScissor(vpX, vpY, cellPx, cellPx);
        renderer.clearDepth();
        renderer.render(bakeScene, camera);
      }

      // View 8: zenith (top-down) view centered on trunk axis (0, 0)
      const topSlotIdx = mIdx * IMPOSTOR_VIEWS_PER_MODEL + IMPOSTOR_TOP_VIEW_INDEX;
      const tCol = topSlotIdx % cols;
      const tRowFromTop = Math.floor(topSlotIdx / cols);
      const tvpX = tCol * cellPx;
      const tvpY = (rows - 1 - tRowFromTop) * cellPx;

      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfW;
      camera.bottom = -halfW;
      camera.up.set(0, 0, -1);
      camera.updateProjectionMatrix();
      camera.position.set(0, midY + camDist, 0);
      camera.lookAt(0, midY, 0);

      renderer.setViewport(tvpX, tvpY, cellPx, cellPx);
      renderer.setScissor(tvpX, tvpY, cellPx, cellPx);
      renderer.clearDepth();
      renderer.render(bakeScene, camera);
    }
    camera.up.set(0, 1, 0);
  };

  let combinedData: Uint8Array;
  try {
    renderPass(
      colorRT,
      albedoMat,
      layout.colorCols,
      layout.colorRows,
      layout.tileSizePx,
      0.2,
      0.35,
      0.18
    );
    renderPass(
      normalRT,
      normalMat,
      layout.normalCols,
      layout.normalRows,
      layout.normalTileSizePx,
      0.5,
      0.85,
      0.5
    );

    const colorBytes = layout.atlasW * layout.colorH * 4;
    const normalBytes = layout.atlasW * layout.normalH * 4;
    combinedData = new Uint8Array(colorBytes + normalBytes);
    renderer.readRenderTargetPixels(
      colorRT,
      0,
      0,
      layout.atlasW,
      layout.colorH,
      combinedData.subarray(0, colorBytes)
    );
    renderer.readRenderTargetPixels(
      normalRT,
      0,
      0,
      layout.atlasW,
      layout.normalH,
      combinedData.subarray(colorBytes, colorBytes + normalBytes)
    );
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.setViewport(prevViewport);
    renderer.setScissor(prevScissor);
    renderer.setScissorTest(prevScissorTest);
    renderer.toneMapping = prevToneMapping;
    colorRT.dispose();
    normalRT.dispose();
    for (const g of builtGeos) g.dispose();
    albedoMat.dispose();
    normalMat.dispose();
  }

  // Dilate color (>= 8 px) and normal (>= 6 px) into transparent pixels per cell
  dilateRgbaColorRegion(
    combinedData,
    layout.atlasW,
    0,
    layout.colorH,
    layout.tileSizePx,
    layout.tileSizePx,
    8,
    128,
    false
  );
  dilateRgbaColorRegion(
    combinedData,
    layout.atlasW,
    layout.colorH,
    layout.normalH,
    layout.normalTileSizePx,
    layout.normalTileSizePx,
    6,
    128,
    true
  );

  // Build full mipmap chain with per-cell alpha coverage preservation on color and renormalized normals
  const mipmaps = buildCoveragePreservedMipmaps(combinedData, layout.atlasW, layout.atlasH, {
    colorH: layout.colorH,
    colorCols: layout.colorCols,
    colorRows: layout.colorRows,
    normalH: layout.normalH,
    alphaThreshold: 128,
  });

  const atlas = createImpostorAtlasFromMipmaps(
    mipmaps,
    metrics,
    layout,
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
  );
  return atlas;
}

/** Builds a ready GPU combined impostor atlas texture from precomputed mipmaps (used by both async bake and cache restore). */
export function createImpostorAtlasFromMipmaps(
  mipmaps: ReadonlyArray<MipLevelData>,
  metrics: ImpostorModelMetric[],
  layout: ImpostorAtlasLayout,
  bakeMs = 0
): BakedTreeImpostorAtlas {
  const combinedTexture = new THREE.DataTexture(
    mipmaps[0].data,
    layout.atlasW,
    layout.atlasH,
    THREE.RGBAFormat
  );
  combinedTexture.mipmaps = mipmaps as unknown as THREE.DataTexture['mipmaps'];
  combinedTexture.colorSpace = THREE.NoColorSpace;
  combinedTexture.flipY = false;
  combinedTexture.unpackAlignment = 1;
  combinedTexture.generateMipmaps = false;
  combinedTexture.minFilter = THREE.LinearMipmapLinearFilter;
  combinedTexture.magFilter = THREE.LinearFilter;
  combinedTexture.wrapS = THREE.ClampToEdgeWrapping;
  combinedTexture.wrapT = THREE.ClampToEdgeWrapping;
  combinedTexture.needsUpdate = true;

  return {
    colorTexture: combinedTexture,
    normalTexture: combinedTexture,
    metrics,
    layout,
    cols: layout.colorCols,
    rows: layout.colorRows,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    horizViews: IMPOSTOR_HORIZ_VIEWS,
    tileSizePx: layout.tileSizePx,
    combinedAtlas: true,
    vramBytes: layout.vramBytes,
    bakeMs,
    dispose() {
      combinedTexture.dispose();
    },
  };
}

export interface BakeTreeImpostorAsyncOptions {
  batchSize?: number;
  yieldFn?: () => Promise<void>;
  onProgress?: (fraction: number) => void;
  /** Optional Web Worker hook for off-main-thread dilation + mipmap generation. */
  postProcessFn?: (combinedData: Uint8Array, layout: ImpostorAtlasLayout) => Promise<MipLevelData[]>;
  /** Optional prebuilt LOD0 geometries (avoids rebuilding them during bake). */
  lod0Geometries?: ReadonlyArray<THREE.BufferGeometry>;
}

/**
 * Chunked async impostor baker: renders color & normal passes in groups of 4 models,
 * yielding between batches so no single main-thread slice exceeds ~50 ms.
 * Dilation & mipmaps run in the provided `postProcessFn` (Web Worker) or chunked async on the main thread.
 */
export async function bakeTreeImpostorAtlasAsync(
  renderer: THREE.WebGLRenderer,
  models: ReadonlyArray<GeneratedTreeModel>,
  foliageAtlas: THREE.Texture,
  options: BakeTreeImpostorAsyncOptions = {}
): Promise<{ atlas: BakedTreeImpostorAtlas; mipmaps: MipLevelData[] }> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const yieldFn = options.yieldFn ?? yieldTreeTaskFrame;
  const batchSize = Math.max(1, options.batchSize ?? 4);
  const maxTexSize = renderer.capabilities?.maxTextureSize ?? 2048;
  const tileSizePx = computeImpostorTileSizePx(maxTexSize);
  const layout = computeImpostorAtlasLayout(tileSizePx);
  const metrics = computeModelImpostorMetrics(models);
  const modelCount = Math.min(models.length, TREE_MODEL_COUNT);

  const colorRT = new THREE.WebGLRenderTarget(layout.atlasW, layout.colorH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  colorRT.texture.colorSpace = THREE.NoColorSpace;

  const normalRT = new THREE.WebGLRenderTarget(layout.atlasW, layout.normalH, {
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

  const ownGeos = !options.lod0Geometries;
  const builtGeos: THREE.BufferGeometry[] = [];
  if (options.lod0Geometries) {
    for (let mIdx = 0; mIdx < modelCount; mIdx++) {
      builtGeos.push(options.lod0Geometries[mIdx]);
    }
  } else {
    for (let mIdx = 0; mIdx < modelCount; mIdx++) {
      builtGeos.push(buildTreeBufferGeometry(models[mIdx].lod0));
      if ((mIdx + 1) % batchSize === 0 && mIdx + 1 < modelCount) {
        await yieldFn();
      }
    }
  }

  const withRendererState = (fn: () => void): void => {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = renderer.getClearAlpha();
    const prevViewport = renderer.getViewport(new THREE.Vector4());
    const prevScissor = renderer.getScissor(new THREE.Vector4());
    const prevScissorTest = renderer.getScissorTest();
    const prevToneMapping = renderer.toneMapping;
    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      fn();
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(prevClearColor, prevClearAlpha);
      renderer.setViewport(prevViewport);
      renderer.setScissor(prevScissor);
      renderer.setScissorTest(prevScissorTest);
      renderer.toneMapping = prevToneMapping;
    }
  };

  const renderRange = (
    rt: THREE.WebGLRenderTarget,
    mat: THREE.ShaderMaterial,
    cols: number,
    rows: number,
    cellPx: number,
    startIdx: number,
    endIdx: number,
    clearFirst: boolean,
    clearR: number,
    clearG: number,
    clearB: number
  ): void => {
    renderer.setRenderTarget(rt);
    if (clearFirst) {
      renderer.setScissorTest(false);
      renderer.setClearColor(new THREE.Color(clearR, clearG, clearB), 0.0);
      renderer.clear(true, true, false);
    }
    renderer.setScissorTest(true);
    mesh.material = mat;

    for (let mIdx = startIdx; mIdx < endIdx; mIdx++) {
      mesh.geometry = builtGeos[mIdx];
      const metric = metrics[mIdx];
      const halfW = metric.width * 0.5;
      const halfH = metric.height * 0.5;
      const midY = metric.minY + halfH;
      const camDist = Math.max(24, metric.width * 2.2);

      camera.near = 0.5;
      camera.far = Math.max(80, metric.width * 4 + metric.height * 2 + camDist);

      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.up.set(0, 1, 0);
      camera.updateProjectionMatrix();

      for (let v = 0; v < IMPOSTOR_HORIZ_VIEWS; v++) {
        const slotIdx = mIdx * IMPOSTOR_VIEWS_PER_MODEL + v;
        const col = slotIdx % cols;
        const rowFromTop = Math.floor(slotIdx / cols);
        const vpX = col * cellPx;
        const vpY = (rows - 1 - rowFromTop) * cellPx;

        const az = (v / IMPOSTOR_HORIZ_VIEWS) * Math.PI * 2;
        camera.position.set(Math.sin(az) * camDist, midY, Math.cos(az) * camDist);
        camera.lookAt(0, midY, 0);

        renderer.setViewport(vpX, vpY, cellPx, cellPx);
        renderer.setScissor(vpX, vpY, cellPx, cellPx);
        renderer.clearDepth();
        renderer.render(bakeScene, camera);
      }

      const topSlotIdx = mIdx * IMPOSTOR_VIEWS_PER_MODEL + IMPOSTOR_TOP_VIEW_INDEX;
      const tCol = topSlotIdx % cols;
      const tRowFromTop = Math.floor(topSlotIdx / cols);
      const tvpX = tCol * cellPx;
      const tvpY = (rows - 1 - tRowFromTop) * cellPx;

      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfW;
      camera.bottom = -halfW;
      camera.up.set(0, 0, -1);
      camera.updateProjectionMatrix();
      camera.position.set(0, midY + camDist, 0);
      camera.lookAt(0, midY, 0);

      renderer.setViewport(tvpX, tvpY, cellPx, cellPx);
      renderer.setScissor(tvpX, tvpY, cellPx, cellPx);
      renderer.clearDepth();
      renderer.render(bakeScene, camera);
    }
    camera.up.set(0, 1, 0);
  };

  let combinedData: Uint8Array;
  const totalBatches = Math.ceil(modelCount / batchSize) * 2;
  let completedBatches = 0;

  try {
    for (let start = 0; start < modelCount; start += batchSize) {
      const end = Math.min(modelCount, start + batchSize);
      const clearFirst = start === 0;
      withRendererState(() => {
        renderRange(
          colorRT,
          albedoMat,
          layout.colorCols,
          layout.colorRows,
          layout.tileSizePx,
          start,
          end,
          clearFirst,
          0.2,
          0.35,
          0.18
        );
      });
      completedBatches++;
      options.onProgress?.(0.65 * (completedBatches / Math.max(1, totalBatches)));
      await yieldFn();
    }

    for (let start = 0; start < modelCount; start += batchSize) {
      const end = Math.min(modelCount, start + batchSize);
      const clearFirst = start === 0;
      withRendererState(() => {
        renderRange(
          normalRT,
          normalMat,
          layout.normalCols,
          layout.normalRows,
          layout.normalTileSizePx,
          start,
          end,
          clearFirst,
          0.5,
          0.85,
          0.5
        );
      });
      completedBatches++;
      options.onProgress?.(0.65 * (completedBatches / Math.max(1, totalBatches)));
      await yieldFn();
    }

    const colorBytes = layout.atlasW * layout.colorH * 4;
    const normalBytes = layout.atlasW * layout.normalH * 4;
    combinedData = new Uint8Array(colorBytes + normalBytes);

    withRendererState(() => {
      renderer.readRenderTargetPixels(
        colorRT,
        0,
        0,
        layout.atlasW,
        layout.colorH,
        combinedData.subarray(0, colorBytes)
      );
    });
    await yieldFn();

    withRendererState(() => {
      renderer.readRenderTargetPixels(
        normalRT,
        0,
        0,
        layout.atlasW,
        layout.normalH,
        combinedData.subarray(colorBytes, colorBytes + normalBytes)
      );
    });
    options.onProgress?.(0.75);
    await yieldFn();
  } finally {
    colorRT.dispose();
    normalRT.dispose();
    if (ownGeos) {
      for (const g of builtGeos) g.dispose();
    }
    albedoMat.dispose();
    normalMat.dispose();
  }

  let mipmaps: MipLevelData[];
  if (options.postProcessFn) {
    mipmaps = await options.postProcessFn(combinedData, layout);
  } else {
    await dilateRgbaColorRegionAsync(
      combinedData,
      layout.atlasW,
      0,
      layout.colorH,
      layout.tileSizePx,
      layout.tileSizePx,
      8,
      128,
      false,
      yieldFn
    );
    await dilateRgbaColorRegionAsync(
      combinedData,
      layout.atlasW,
      layout.colorH,
      layout.normalH,
      layout.normalTileSizePx,
      layout.normalTileSizePx,
      6,
      128,
      true,
      yieldFn
    );
    mipmaps = await buildCoveragePreservedMipmapsAsync(
      combinedData,
      layout.atlasW,
      layout.atlasH,
      {
        colorH: layout.colorH,
        colorCols: layout.colorCols,
        colorRows: layout.colorRows,
        normalH: layout.normalH,
        alphaThreshold: 128,
      },
      yieldFn
    );
  }
  options.onProgress?.(1);

  const bakeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    atlas: createImpostorAtlasFromMipmaps(mipmaps, metrics, layout, bakeMs),
    mipmaps,
  };
}

/** Headless/no-WebGL fallback atlas (keeps TreeSystem testable & safe in Node). */
export function createFallbackImpostorAtlas(models: ReadonlyArray<GeneratedTreeModel>): BakedTreeImpostorAtlas {
  const metrics = computeModelImpostorMetrics(models);
  const layout: ImpostorAtlasLayout = {
    colorCols: IMPOSTOR_ATLAS_COLS,
    colorRows: IMPOSTOR_ATLAS_ROWS,
    normalCols: IMPOSTOR_NORMAL_COLS,
    normalRows: IMPOSTOR_NORMAL_ROWS,
    horizViews: IMPOSTOR_HORIZ_VIEWS,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    tileSizePx: 1,
    normalTileSizePx: 1,
    atlasW: 1,
    atlasH: 2,
    colorH: 1,
    normalH: 1,
    combinedAtlas: true,
    colorVScale: 0.5,
    normalVOffset: 0.5,
    normalVScale: 0.5,
    vramBytes: 8,
  };
  // Bottom pixel = color (greenish linear), top pixel = normal (mostly +Y)
  const combinedData = new Uint8Array([
    42, 86, 28, 255,
    128, 232, 128, 255,
  ]);
  const combinedTexture = new THREE.DataTexture(combinedData, 1, 2, THREE.RGBAFormat);
  combinedTexture.colorSpace = THREE.NoColorSpace;
  combinedTexture.flipY = false;
  combinedTexture.unpackAlignment = 1;
  combinedTexture.needsUpdate = true;
  return {
    colorTexture: combinedTexture,
    normalTexture: combinedTexture,
    metrics,
    layout,
    cols: layout.colorCols,
    rows: layout.colorRows,
    viewsPerModel: IMPOSTOR_VIEWS_PER_MODEL,
    horizViews: IMPOSTOR_HORIZ_VIEWS,
    tileSizePx: 1,
    combinedAtlas: true,
    vramBytes: 8,
    bakeMs: 0,
    dispose() {
      combinedTexture.dispose();
    },
  };
}
