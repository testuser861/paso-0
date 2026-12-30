import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createLampPoolLightmap,
  decodeLampHeightU16,
  encodeLampHeightU16,
  sampleLampLightmapCPU,
} from './lampPoolLightmap';
import {
  createBuildingLightingUniforms,
  enhanceBuildingMaterial,
  enhanceWorldStandardMaterial,
} from './worldShaderEnhancer';
import { createTreeMaterialSet } from './trees/treeMaterials';
import type { ImpostorAtlasLayout } from './trees/treeImpostorBaker';
import type { TileOrientedPropInstance } from '../world/streaming/geometry/common';

test('encodes and decodes 16-bit lamp elevations accurately over wide range', () => {
  const baseY = 120;
  assert.equal(decodeLampHeightU16(0, 0, baseY), null);

  for (const y of [120, 125.14, 148.7, 380.42, 950.0, 1800.3]) {
    const enc = encodeLampHeightU16(y, baseY);
    assert.ok(enc >= 1 && enc <= 65535);
    const decoded = decodeLampHeightU16((enc >>> 8) & 0xff, enc & 0xff, baseY);
    assert.ok(decoded !== null);
    assert.ok(Math.abs(decoded - y) <= 0.032, `height round-trip error for y=${y}: got ${decoded}`);
  }
});

test('stamps oriented pool flush on ground and respects elevation isolation between bridge and underpass', () => {
  const map = createLampPoolLightmap({ texSize: 128, worldSizeM: 128, snapStepM: 16 });
  try {
    const lamps: TileOrientedPropInstance[] = [
      // Lower street lamp at y = 0 pointing toward +X
      { x: 0, y: 0, z: 0, rotY: 0, slopeX: 0, slopeZ: 0, lampVariant: 'cobra' },
      // Elevated bridge lamp directly above at y = 10 pointing toward +Z
      { x: 2, y: 10, z: 0, rotY: -Math.PI * 0.5, slopeX: 0, slopeZ: 0, lampVariant: 'avenue' },
    ];
    map.setTileLamps('0_0', 0, 0, lamps);
    map.setOpacity(0.35);
    map.updateCenter(0, 0);

    const origin = map.getOriginXZ();
    const poolData = map.poolTexture.image.data as Uint8Array;
    const heightData = map.heightTexture.image.data as Uint8Array;

    const sampleAt = (wx: number, wy: number, wz: number) =>
      sampleLampLightmapCPU(poolData, heightData, 128, origin.x, origin.z, 128, map.getBaseY(), wx, wy, wz);

    // Lower road hotspot (+X side of cobra lamp) glows strongly at y=0 and is 0 at mid-air y=5
    const roadHot = sampleAt(2.15, 0.0, 0.0);
    assert.ok(roadHot.glow > 0.65, `expected strong road glow, got ${roadHot.glow}`);
    const midAir = sampleAt(2.15, 5.0, 0.0);
    assert.equal(midAir.glow, 0, 'expected zero bleed halfway between road and overpass');

    // Upper bridge hotspot (+Z side of avenue lamp rotated -PI/2) glows strongly at y=10 and NOT at y=0
    const bridgeHot = sampleAt(2.0, 10.0, 3.1);
    assert.ok(bridgeHot.glow > 0.65, `expected strong bridge glow, got ${bridgeHot.glow}`);
    const underBridgeAtOffside = sampleAt(2.0, 0.0, 9.5);
    assert.ok(underBridgeAtOffside.glow < 0.05, `expected bridge pool not to bleed onto road below, got ${underBridgeAtOffside.glow}`);

    // Behind cobra lamp outside poolXMin (-2.0) should stay dark on the road
    const behindLamp = sampleAt(-6.0, 0.0, 0.0);
    assert.equal(behindLamp.glow, 0);
  } finally {
    map.dispose();
  }
});

test('handles sloped hillsides, lamp knockdowns, tile removal, and lazy daytime baking', () => {
  const map = createLampPoolLightmap({ texSize: 128, worldSizeM: 128, snapStepM: 16 });
  try {
    const lamps: TileOrientedPropInstance[] = [
      { x: -20, y: 10, z: 0, rotY: 0, slopeX: 0.15, slopeZ: 0, lampVariant: 'cobra' },
      { x: 20, y: 10, z: 0, rotY: 0, slopeX: 0, slopeZ: 0, lampVariant: 'ornamental' },
    ];
    map.setTileLamps('t1', 0, 0, lamps);

    // Dry daytime (opacity = 0) skips CPU baking completely
    assert.equal(map.updateCenter(0, 0), false);
    assert.equal(map.getBakeCount(), 0);

    // Turning on night/rain triggers a single bake
    map.setOpacity(0.3);
    assert.equal(map.getBakeCount(), 1);

    // Moving slightly inside the snap window triggers zero rebakes
    assert.equal(map.updateCenter(4, 3), false);
    assert.equal(map.getBakeCount(), 1);

    const sampleAt = (wx: number, wy: number, wz: number) => {
      const origin = map.getOriginXZ();
      return sampleLampLightmapCPU(
        map.poolTexture.image.data as Uint8Array,
        map.heightTexture.image.data as Uint8Array,
        128,
        origin.x,
        origin.z,
        128,
        map.getBaseY(),
        wx,
        wy,
        wz
      );
    };

    // Sloped road surface at x = -15 (dx = +5.0, r ≈ 0.504, expected y = 10.75) follows exact falloff
    const slopedEdge = sampleAt(-15, 10.75, 0);
    assert.ok(slopedEdge.glow > 0.25, `expected sloped edge lit, got ${slopedEdge.glow}`);
    const slopedPeak = sampleAt(-17.85, 10.32, 0);
    assert.ok(slopedPeak.glow > 0.65, `expected sloped peak lit, got ${slopedPeak.glow}`);
    assert.equal(sampleAt(-15, 15.0, 0).glow, 0);

    // Knocking down lamp 0 turns off its pool while leaving lamp 1 lit
    map.markLampBroken('t1', 0);
    map.flushIfDirty();
    assert.equal(sampleAt(-15, 10.75, 0).glow, 0);
    assert.ok(sampleAt(20, 10, 0).glow > 0.7);

    // Removing the tile clears remaining lamp
    map.removeTileLamps('t1');
    map.flushIfDirty();
    assert.equal(sampleAt(20, 10, 0).glow, 0);
  } finally {
    map.dispose();
  }
});

test('attaches shared lamp lightmap in distinct ground and 3D volume shader modes with daytime early-out', () => {
  const map = createLampPoolLightmap();
  try {
    const groundMat = enhanceWorldStandardMaterial(new THREE.MeshStandardMaterial(), {
      lampLightmap: map.uniforms,
      lampLightmapMode: 'ground',
    });
    const volMat = enhanceWorldStandardMaterial(new THREE.MeshStandardMaterial(), {
      lampLightmap: map.uniforms,
      lampLightmapMode: 'volume',
    });
    const bldgMat = enhanceBuildingMaterial(new THREE.MeshStandardMaterial(), {
      lighting: createBuildingLightingUniforms(),
      lampLightmap: map.uniforms,
    });

    assert.notEqual(groundMat.customProgramCacheKey(), volMat.customProgramCacheKey());
    const makeFakeShader = () => ({
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <begin_vertex>',
      fragmentShader: '#include <lights_fragment_end>',
    });

    const gs = makeFakeShader();
    groundMat.onBeforeCompile(gs as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    assert.equal(gs.uniforms.tLampPool, map.uniforms.tLampPool);
    assert.ok(gs.fragmentShader.includes('smoothstep(0.32, 0.72, lmWorldN.y)'));

    const vs = makeFakeShader();
    volMat.onBeforeCompile(vs as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    assert.equal(vs.uniforms.tLampPool, map.uniforms.tLampPool);
    assert.ok(vs.fragmentShader.includes('smoothstep(3.8, 8.2, dy0)'));

    const bs = makeFakeShader();
    bldgMat.onBeforeCompile(bs as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    assert.equal(bs.uniforms.tLampPool, map.uniforms.tLampPool);
    assert.ok(bs.fragmentShader.includes('if (uLampMapOpacity > 0.005)'));
    assert.ok(bs.fragmentShader.includes('smoothstep(3.8, 8.2, dy0)'));
    assert.ok(bs.fragmentShader.includes('vCaldasBldgWorldPos'));

    groundMat.dispose();
    volMat.dispose();
    bldgMat.dispose();
  } finally {
    map.dispose();
  }
});

test('attaches distinct foliage lamp lightmap mode to fallback tree crowns and live TreeSystem materials', () => {
  const map = createLampPoolLightmap();
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  const foliageMat = enhanceWorldStandardMaterial(new THREE.MeshStandardMaterial(), {
    lampLightmap: map.uniforms,
    lampLightmapMode: 'foliage',
  });
  const volMat = enhanceWorldStandardMaterial(new THREE.MeshStandardMaterial(), {
    lampLightmap: map.uniforms,
    lampLightmapMode: 'volume',
  });
  const treeSet = createTreeMaterialSet(dummyTex, false);
  try {
    assert.notEqual(foliageMat.customProgramCacheKey(), volMat.customProgramCacheKey());

    const makeFakeShader = () => ({
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <alphatest_fragment>\n#include <lights_fragment_end>',
    });

    const fs = makeFakeShader();
    foliageMat.onBeforeCompile(fs as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    assert.equal(fs.uniforms.tLampPool, map.uniforms.tLampPool);
    assert.ok(fs.fragmentShader.includes('if (uLampMapOpacity > 0.005)'));
    assert.ok(fs.fragmentShader.includes('smoothstep(4.8, 11.5, dy0)'));
    assert.ok(fs.fragmentShader.includes('lmSubsurf'));

    // Default detached TreeMaterialSet keeps daytime opacity = 0
    assert.equal(treeSet.uniforms.uLampMapOpacity.value, 0);

    // Attach and verify live uniform syncing
    map.setOpacity(0.36);
    map.updateCenter(48, -96);
    treeSet.setLampLightmap(map.uniforms);
    assert.equal(treeSet.uniforms.tLampPool.value, map.uniforms.tLampPool.value);
    assert.equal(treeSet.uniforms.tLampHeight.value, map.uniforms.tLampHeight.value);
    assert.equal(treeSet.uniforms.uLampMapOpacity.value, 0.36);
    assert.equal(treeSet.uniforms.uLampMapOrigin.value.x, map.uniforms.uLampMapOrigin.value.x);
    assert.equal(treeSet.uniforms.uLampMapOrigin.value.y, map.uniforms.uLampMapOrigin.value.y);

    // Verify LOD0, LOD1, and impostor shaders share the lightmap & foliage/bark separation
    const l0 = makeFakeShader();
    const l1 = makeFakeShader();
    treeSet.lod0Material.onBeforeCompile(l0 as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    treeSet.lod1Material.onBeforeCompile(l1 as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    for (const s of [l0, l1]) {
      assert.equal(s.uniforms.tLampPool, treeSet.uniforms.tLampPool);
      assert.ok(s.vertexShader.includes('varying vec3 vTreeWorldNorm;'));
      assert.ok(s.fragmentShader.includes('if (uLampMapOpacity > 0.005)'));
      assert.ok(s.fragmentShader.includes('step(0.5, vIsLeaf)'));
      assert.ok(s.fragmentShader.includes('mix(8.2, 11.5, treeIsLeaf)'));
      assert.ok(s.fragmentShader.includes('tlmLeafSubsurf'));
    }

    // Verify shadow depth materials never reference objectNormal or vTreeWorldNorm
    for (const dm of [treeSet.lod0DepthMaterial, treeSet.lod1ShadowDepthMaterial]) {
      const ds = makeFakeShader();
      dm.onBeforeCompile(ds as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
      assert.ok(!ds.vertexShader.includes('objectNormal'));
      assert.ok(!ds.vertexShader.includes('vTreeWorldNorm'));
    }

    const layout: ImpostorAtlasLayout = {
      atlasW: 64,
      atlasH: 64,
      tileSizePx: 8,
      normalTileSizePx: 8,
      colorCols: 4,
      colorRows: 4,
      normalCols: 4,
      normalRows: 4,
      colorH: 32,
      normalH: 32,
      horizViews: 8,
      viewsPerModel: 9,
      colorVScale: 0.5,
      normalVOffset: 0.5,
      normalVScale: 0.5,
      combinedAtlas: true,
      vramBytes: 64 * 64 * 4,
    };
    const impMat = treeSet.createImpostorMaterial(dummyTex, dummyTex, layout);
    assert.equal(impMat.uniforms.tLampPool, treeSet.uniforms.tLampPool);
    assert.ok(impMat.fragmentShader.includes('if (uLampMapOpacity > 0.005)'));
    assert.ok(impMat.fragmentShader.includes('smoothstep(4.8, 11.5, dy0)'));
    assert.ok(impMat.fragmentShader.includes('tlmLeafSubsurf'));

    // Updating the live lightmap propagates on syncLampLightmap()
    map.setOpacity(0.44);
    treeSet.syncLampLightmap();
    assert.equal(treeSet.uniforms.uLampMapOpacity.value, 0.44);

    // Detaching resets opacity to 0
    treeSet.setLampLightmap(null);
    assert.equal(treeSet.uniforms.uLampMapOpacity.value, 0);
  } finally {
    foliageMat.dispose();
    volMat.dispose();
    treeSet.dispose();
    dummyTex.dispose();
    map.dispose();
  }
});
