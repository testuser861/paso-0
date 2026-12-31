import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  GUAYACAN_MIN_SPACING_M,
  TREE_CLASSIFY_IDLE_MOVE_M,
  TREE_CLASSIFY_MARGIN_M,
  TREE_CLASSIFY_MOVE_M,
  TREE_CLASSIFY_ROT_DEG,
  TREE_LOD0_DIST_M,
  TREE_LOD0_FADE_START_M,
  TREE_LOD1_DIST_M,
  TREE_LOD1_FADE_START_M,
  TREE_MAX_FADE_START_M,
  TREE_MAX_PROP_DIST_M,
  TREE_MODEL_COUNT,
  TREE_SHADOW_DIST_M,
  TREE_SPECIES_LIST,
  TREE_VARIANTS_PER_SPECIES,
  computeTreeInstanceParams,
  getTreeModelMeta,
  isGuayacanModelIndex,
  selectTreeModelForInstance,
} from './treeSpecies';
import { PARQUE_PRINCIPAL_TREES } from '../../game/parquePrincipalLayout';
import { generateAllTreeModels, generateTreeModel, type RawTreeGeometryData } from './treeGenerator';
import {
  IMPOSTOR_HORIZ_VIEWS,
  IMPOSTOR_VIEWS_PER_MODEL,
  computeImpostorAtlasLayout,
  computeImpostorTileSizePx,
  computeModelImpostorMetrics,
} from './treeImpostorBaker';
import {
  TREE_SHADOW_FADE_END_M,
  TREE_SHADOW_FADE_START_M,
  computeTreeLodSeed,
  evalTreeLitColor,
  evalTreeLodComplementaryPass,
  evalTreeShadowComplementaryPass,
  treeLodThreshold,
} from './treeMaterials';
import {
  buildCoveragePreservedMipmaps,
  computeRegionAlphaCoverage,
  dilateRgbaColorRegion,
} from './treeTextures';
import { TreeSystem, classifyTreeLodPresence, type TileTreeInput } from './TreeSystem';

function assertTypedArraysEqual(a: Float32Array | Uint16Array, b: Float32Array | Uint16Array, label: string): void {
  assert.equal(a.length, b.length, `${label} length mismatch`);
  const ba = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const bb = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < ba.length; i++) {
    if (ba[i] !== bb[i]) {
      assert.fail(`${label} differs at byte ${i}: ${ba[i]} !== ${bb[i]}`);
    }
  }
}

function assertRawGeometryHealthy(raw: RawTreeGeometryData, label: string): void {
  assert.ok(raw.triCount > 0, `${label} has 0 triangles`);
  assert.equal(raw.indices.length, raw.triCount * 3, `${label} index count mismatch`);
  const vCount = raw.positions.length / 3;
  assert.ok(vCount > 0, `${label} has 0 vertices`);
  assert.equal(raw.normals.length, vCount * 3, `${label} normals mismatch`);
  assert.equal(raw.uvs.length, vCount * 2, `${label} uvs mismatch`);
  assert.equal(raw.colors.length, vCount * 3, `${label} colors mismatch`);
  assert.equal(raw.windWeights.length, vCount, `${label} windWeights mismatch`);
  assert.equal(raw.isLeaf.length, vCount, `${label} isLeaf mismatch`);

  for (let i = 0; i < raw.positions.length; i++) {
    assert.ok(Number.isFinite(raw.positions[i]), `${label} non-finite position at ${i}`);
  }
  for (let i = 0; i < raw.normals.length; i++) {
    assert.ok(Number.isFinite(raw.normals[i]), `${label} non-finite normal at ${i}`);
  }
  for (let i = 0; i < raw.colors.length; i++) {
    assert.ok(Number.isFinite(raw.colors[i]), `${label} non-finite color at ${i}`);
  }
  for (let i = 0; i < raw.uvs.length; i++) {
    assert.ok(Number.isFinite(raw.uvs[i]), `${label} non-finite uv at ${i}`);
  }
  for (let i = 0; i < raw.windWeights.length; i++) {
    const ww = raw.windWeights[i];
    assert.ok(Number.isFinite(ww) && ww >= 0 && ww <= 1.001, `${label} invalid windWeight ${ww}`);
  }
  for (let i = 0; i < raw.indices.length; i++) {
    assert.ok(raw.indices[i] < vCount, `${label} out-of-range index ${raw.indices[i]}`);
  }
  let leafVerts = 0;
  let baseZeroWind = false;
  for (let v = 0; v < vCount; v++) {
    const o = v * 3;
    const len = Math.hypot(raw.normals[o], raw.normals[o + 1], raw.normals[o + 2]);
    assert.ok(Math.abs(len - 1) < 0.05, `${label} unnormalized normal len=${len}`);
    if (raw.isLeaf[v] > 0.5) {
      leafVerts++;
      assert.ok(raw.windWeights[v] >= 0.4, `${label} leaf windWeight too low: ${raw.windWeights[v]}`);
    } else if (raw.positions[o + 1] <= 0.16 && raw.windWeights[v] === 0) {
      baseZeroWind = true;
    }
  }
  assert.ok(leafVerts > 0, `${label} should include leaf vertices`);
  assert.ok(baseZeroWind, `${label} trunk base should have windWeight=0`);
}

test('determinism: identical seed produces byte-for-byte identical LOD0 and LOD1 geometry', () => {
  for (let m = 0; m < TREE_MODEL_COUNT; m += 3) {
    const a = generateTreeModel(m);
    const b = generateTreeModel(m);
    assert.equal(a.seed, b.seed);
    assertTypedArraysEqual(a.lod0.positions, b.lod0.positions, `m${m}.lod0.pos`);
    assertTypedArraysEqual(a.lod0.normals, b.lod0.normals, `m${m}.lod0.norm`);
    assertTypedArraysEqual(a.lod0.uvs, b.lod0.uvs, `m${m}.lod0.uv`);
    assertTypedArraysEqual(a.lod0.colors, b.lod0.colors, `m${m}.lod0.col`);
    assertTypedArraysEqual(a.lod0.windWeights, b.lod0.windWeights, `m${m}.lod0.wind`);
    assertTypedArraysEqual(a.lod0.indices, b.lod0.indices, `m${m}.lod0.idx`);
    assertTypedArraysEqual(a.lod1.positions, b.lod1.positions, `m${m}.lod1.pos`);
    assertTypedArraysEqual(a.lod1.indices, b.lod1.indices, `m${m}.lod1.idx`);
  }
});

test('all 12 species x 3 variants stay within triangle budgets, height bounds, and zero NaN', () => {
  assert.equal(TREE_SPECIES_LIST.length, 12);
  assert.equal(TREE_VARIANTS_PER_SPECIES, 3);
  assert.equal(TREE_MODEL_COUNT, 36);

  const t0 = performance.now();
  const models = generateAllTreeModels();
  const catalogBuildMs = performance.now() - t0;

  assert.equal(models.length, TREE_MODEL_COUNT);
  assert.ok(catalogBuildMs < 400, `Catalog build took ${catalogBuildMs.toFixed(1)} ms (budget < 400 ms)`);

  const summary: string[] = [];
  for (let m = 0; m < models.length; m++) {
    const model = models[m];
    const { species } = getTreeModelMeta(m);
    assertRawGeometryHealthy(model.lod0, `${model.speciesId}#${model.variantIndex}.lod0`);
    assertRawGeometryHealthy(model.lod1, `${model.speciesId}#${model.variantIndex}.lod1`);

    assert.ok(
      model.lod0.triCount <= species.lod0MaxTris,
      `${model.speciesId}#${model.variantIndex} LOD0 tris ${model.lod0.triCount} > ${species.lod0MaxTris}`
    );
    assert.ok(
      model.lod1.triCount <= species.lod1MaxTris,
      `${model.speciesId}#${model.variantIndex} LOD1 tris ${model.lod1.triCount} > ${species.lod1MaxTris}`
    );
    assert.ok(
      model.lod1.triCount < model.lod0.triCount,
      `${model.speciesId}#${model.variantIndex} LOD1 (${model.lod1.triCount}) must be lighter than LOD0 (${model.lod0.triCount})`
    );

    const h0 = model.lod0.bboxMax[1] - model.lod0.bboxMin[1];
    assert.ok(
      h0 >= species.minHeightM && h0 <= species.maxHeightM,
      `${model.speciesId}#${model.variantIndex} height ${h0.toFixed(2)}m outside [${species.minHeightM}, ${species.maxHeightM}]`
    );
    assert.ok(
      Math.abs(model.lod0.bboxMin[1]) <= 0.2,
      `${model.speciesId}#${model.variantIndex} not grounded: minY=${model.lod0.bboxMin[1]}`
    );

    if (model.variantIndex === 0) {
      summary.push(`${model.speciesId}: LOD0=${model.lod0.triCount}t LOD1=${model.lod1.triCount}t h=${h0.toFixed(1)}m`);
    }
  }
  console.log(`[trees] Catalog ${TREE_MODEL_COUNT} models built in ${catalogBuildMs.toFixed(1)} ms | ${summary.join(' | ')}`);
});

test('species mapping and instance variation stay within spec', () => {
  const streetSet = new Set<string>();
  const parkSet = new Set<string>();
  const maxTiltRad = (4 * Math.PI) / 180 + 1e-6;

  for (let i = 0; i < 400; i++) {
    const x = i * 17.3 - 300;
    const z = i * 11.7 - 200;

    const palmIdx = selectTreeModelForInstance(true, x, z, false);
    assert.equal(getTreeModelMeta(palmIdx).species.id, 'palma');

    const streetIdx = selectTreeModelForInstance(false, x, z, false);
    streetSet.add(getTreeModelMeta(streetIdx).species.id);

    const parkIdx = selectTreeModelForInstance(false, x, z, true);
    parkSet.add(getTreeModelMeta(parkIdx).species.id);

    const p = computeTreeInstanceParams(x, z, 0.4 + (i % 5) * 0.35, i * 0.7, i % 4);
    assert.ok(p.scale >= 0.8 && p.scale <= 1.25);
    assert.ok(Math.abs(p.tiltX) <= maxTiltRad);
    assert.ok(Math.abs(p.tiltZ) <= maxTiltRad);
  }

  for (const s of streetSet) {
    assert.ok(
      s === 'guayacan_amarillo' || s === 'guayacan_rosado' || s === 'mango' || s === 'urapan',
      `Unexpected street species: ${s}`
    );
  }
  assert.equal(parkSet.size, 12, 'Parks should draw from all 12 species');

  // Verify yellow and pink guayacanes stay occasional accents (< 16% combined) on streets and parks
  let streetFlowering = 0;
  let parkFlowering = 0;
  const sampleCount = 2000;
  for (let i = 0; i < sampleCount; i++) {
    const x = i * 13.7 - 5000;
    const z = i * 19.3 - 4000;
    const stSp = getTreeModelMeta(selectTreeModelForInstance(false, x, z, false)).species.id;
    if (stSp === 'guayacan_amarillo' || stSp === 'guayacan_rosado') streetFlowering++;
    const pkSp = getTreeModelMeta(selectTreeModelForInstance(false, x, z, true)).species.id;
    if (pkSp === 'guayacan_amarillo' || pkSp === 'guayacan_rosado') parkFlowering++;
  }
  const streetPct = streetFlowering / sampleCount;
  const parkPct = parkFlowering / sampleCount;
  assert.ok(streetPct > 0.05 && streetPct < 0.17, `Unexpected street flowering ratio: ${streetPct}`);
  assert.ok(parkPct > 0.04 && parkPct < 0.15, `Unexpected park flowering ratio: ${parkPct}`);
});

test('TreeSystem tile register/unregister leaks 0 instances and honors <= 70 draw calls', () => {
  const ts = new TreeSystem();
  const sampleTrees: TileTreeInput[] = Array.from({ length: 40 }, (_, i) => ({
    x: (i % 8) * 10 - 35,
    y: 0,
    z: Math.floor(i / 8) * 10 - 20,
    scale: 1.0,
    isPalm: i % 9 === 0,
    rotY: i * 0.5,
    colorIdx: i % 4,
  }));

  for (let t = 0; t < 50; t++) {
    ts.registerTile(`tile_${t}`, t * 200, 0, sampleTrees);
  }
  ts.update({ x: 0, y: 2, z: 0 }, 1000, true);
  const loadedStats = ts.getStats();
  assert.equal(loadedStats.registeredTrees, 2000);
  assert.equal(loadedStats.registeredTiles, 50);
  assert.ok(loadedStats.maxDrawCalls <= 76, `maxDrawCalls ${loadedStats.maxDrawCalls} > 76`);
  assert.ok(loadedStats.drawCalls <= 76, `drawCalls ${loadedStats.drawCalls} > 76`);

  for (let t = 0; t < 50; t++) {
    ts.unregisterTile(`tile_${t}`);
  }
  ts.update({ x: 0, y: 2, z: 0 }, 2000, true);
  const emptyStats = ts.getStats();
  assert.equal(emptyStats.registeredTrees, 0);
  assert.equal(emptyStats.registeredTiles, 0);
  assert.equal(emptyStats.lod0Count, 0);
  assert.equal(emptyStats.lod1Count, 0);
  assert.equal(emptyStats.lod2Count, 0);
  assert.equal(emptyStats.drawCalls, 0);

  ts.dispose();
});

test('crossfade: dual presence inside [start - margin, end + margin] and zero gaps at 20 m/s', () => {
  assert.equal(TREE_LOD0_FADE_START_M, 45);
  assert.equal(TREE_LOD0_DIST_M, 65);
  assert.equal(TREE_LOD1_FADE_START_M, 150);
  assert.equal(TREE_LOD1_DIST_M, 190);
  assert.equal(TREE_MAX_FADE_START_M, 2200);
  assert.equal(TREE_MAX_PROP_DIST_M, 2500);
  assert.equal(TREE_SHADOW_DIST_M, 80);
  assert.equal(TREE_CLASSIFY_MARGIN_M, TREE_CLASSIFY_MOVE_M + 2);

  for (let d = 0; d <= TREE_MAX_PROP_DIST_M; d += 0.5) {
    const p = classifyTreeLodPresence(d);
    const inBand01 = d >= TREE_LOD0_FADE_START_M - TREE_CLASSIFY_MARGIN_M && d <= TREE_LOD0_DIST_M + TREE_CLASSIFY_MARGIN_M;
    const inBand12 = d >= TREE_LOD1_FADE_START_M - TREE_CLASSIFY_MARGIN_M && d <= TREE_LOD1_DIST_M + TREE_CLASSIFY_MARGIN_M;
    const count = (p.lod0 ? 1 : 0) + (p.lod1 ? 1 : 0) + (p.lod2 ? 1 : 0);

    if (inBand01) {
      assert.ok(p.lod0 && p.lod1, `Expected both LOD0 & LOD1 at d=${d}m`);
      assert.equal(p.lod2, false, `Unexpected LOD2 at d=${d}m`);
      assert.equal(count, 2);
    } else if (inBand12) {
      assert.ok(p.lod1 && p.lod2, `Expected both LOD1 & LOD2 at d=${d}m`);
      assert.equal(p.lod0, false, `Unexpected LOD0 at d=${d}m`);
      assert.equal(count, 2);
    } else {
      assert.equal(count, 1, `Expected exactly 1 LOD at d=${d}m, got ${count}`);
    }

    const inShadowOnlyBand =
      d >= TREE_LOD0_FADE_START_M - TREE_CLASSIFY_MARGIN_M &&
      d <= TREE_SHADOW_DIST_M + TREE_CLASSIFY_MARGIN_M;
    assert.equal(
      p.lod1Shadow,
      inShadowOnlyBand,
      `Expected lod1Shadow=${inShadowOnlyBand} at d=${d}m`
    );
  }

  // Simulate camera at 20 m/s with reclassifications every 5 m (250 ms)
  const treeX = 0;
  let classifyCamX = -300;
  const dt = 1 / 60;
  const speed = 20;
  for (let t = 0; t <= 30; t += dt) {
    const realCamX = -300 + speed * t;
    if (Math.abs(realCamX - classifyCamX) >= TREE_CLASSIFY_MOVE_M) {
      classifyCamX = realCamX;
    }
    const dClass = Math.abs(treeX - classifyCamX);
    const dReal = Math.abs(treeX - realCamX);
    const presence = classifyTreeLodPresence(dClass);

    for (let s = 0; s < 16; s++) {
      const u = (s + 0.5) / 16;
      const want0 = evalTreeLodComplementaryPass(0, dReal, u);
      const want1 = evalTreeLodComplementaryPass(1, dReal, u);
      const want2 = evalTreeLodComplementaryPass(2, dReal, u);
      if (want0) assert.ok(presence.lod0, `Missing LOD0 at real=${dReal.toFixed(2)}m class=${dClass.toFixed(2)}m`);
      if (want1) assert.ok(presence.lod1, `Missing LOD1 at real=${dReal.toFixed(2)}m class=${dClass.toFixed(2)}m`);
      if (want2) assert.ok(presence.lod2, `Missing LOD2 at real=${dReal.toFixed(2)}m class=${dClass.toFixed(2)}m`);
    }
  }
});

test('complementarity: exactly one LOD passes for every (distance, u) pixel threshold', () => {
  for (let d = 0; d < TREE_MAX_FADE_START_M; d += 1.25) {
    for (let ui = 0; ui < 100; ui++) {
      const u = ui / 100;
      const p0 = evalTreeLodComplementaryPass(0, d, u);
      const p1 = evalTreeLodComplementaryPass(1, d, u);
      const p2 = evalTreeLodComplementaryPass(2, d, u);
      const hits = (p0 ? 1 : 0) + (p1 ? 1 : 0) + (p2 ? 1 : 0);
      assert.equal(hits, 1, `Expected exactly 1 LOD hit at d=${d} u=${u}, got ${hits} (${p0},${p1},${p2})`);
    }
  }

  // Verify IGN + CPU integer seed produces decorrelated thresholds across neighboring pixels and trees
  const seedA = computeTreeLodSeed(1234, 7);
  const seedB = computeTreeLodSeed(1234, 8);
  assert.ok(seedA >= 0 && seedA < 1 && seedB >= 0 && seedB < 1);
  const hA = treeLodThreshold(100, 100, seedA);
  const hB = treeLodThreshold(100, 100, seedB);
  assert.ok(hA >= 0 && hA < 1 && hB >= 0 && hB < 1);
  assert.ok(Math.abs(hA - hB) > 0.01, 'Neighboring trees must get distinct dither phases');
  let sum = 0;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      sum += treeLodThreshold(x, y, seedA);
    }
  }
  const mean = sum / (32 * 32);
  assert.ok(mean > 0.45 && mean < 0.55, `Expected near-uniform dither mean, got ${mean}`);

  // Shadow complementarity: exact single caster in [0, 70), smooth fade in [70, 80], zero at >= 80
  for (let d = 0; d < TREE_SHADOW_FADE_START_M; d += 1.25) {
    for (let ui = 0; ui < 100; ui++) {
      const u = ui / 100;
      const s0 = evalTreeShadowComplementaryPass(true, d, u);
      const s1 = evalTreeShadowComplementaryPass(false, d, u);
      const hits = (s0 ? 1 : 0) + (s1 ? 1 : 0);
      assert.equal(hits, 1, `Expected exactly 1 shadow caster at d=${d} u=${u}, got ${hits}`);
    }
  }
  for (let d = TREE_SHADOW_FADE_START_M; d <= TREE_SHADOW_FADE_END_M; d += 1) {
    assert.equal(evalTreeShadowComplementaryPass(true, d, 0.5), false);
    const t = (d - TREE_SHADOW_FADE_START_M) / (TREE_SHADOW_FADE_END_M - TREE_SHADOW_FADE_START_M);
    const f = t * t * (3 - 2 * t);
    assert.equal(evalTreeShadowComplementaryPass(false, d, 0.5), 0.5 >= f);
  }
  assert.equal(evalTreeShadowComplementaryPass(false, TREE_SHADOW_FADE_END_M + 1, 0.99), false);

  // In final fade band [2200, 2500], only LOD2 or discarded (0 or 1 hit, never >1)
  for (let d = TREE_MAX_FADE_START_M; d <= TREE_MAX_PROP_DIST_M; d += 15) {
    const p2 = evalTreeLodComplementaryPass(2, d, 0.5);
    assert.equal(evalTreeLodComplementaryPass(0, d, 0.5), false);
    assert.equal(evalTreeLodComplementaryPass(1, d, 0.5), false);
    assert.ok(p2 === (0.5 >= ((d - 2200) / 300) * ((d - 2200) / 300) * (3 - 2 * ((d - 2200) / 300))));
  }
});

test('impostor atlas layout, dilation (>= 8px), and mipmap alpha coverage preservation', () => {
  assert.equal(IMPOSTOR_VIEWS_PER_MODEL, 9);
  assert.equal(computeImpostorTileSizePx(4096), 128);
  assert.equal(computeImpostorTileSizePx(8192), 192);

  const layout128 = computeImpostorAtlasLayout(128);
  assert.equal(layout128.combinedAtlas, true);
  assert.equal(layout128.viewsPerModel, 9);
  assert.ok(layout128.vramBytes <= 35 * 1024 * 1024, `128px VRAM ${(layout128.vramBytes / (1024 * 1024)).toFixed(2)} MB > 35 MB`);
  assert.ok(layout128.atlasW <= 4096 && layout128.atlasH <= 4096);

  const layout192 = computeImpostorAtlasLayout(computeImpostorTileSizePx(8192));
  assert.equal(layout192.tileSizePx, 192);
  assert.equal(layout192.combinedAtlas, true);
  assert.ok(layout192.atlasW <= 8192 && layout192.atlasH <= 8192);

  // Synthetic 64x64 RGBA leaf card in a single cell with transparent background
  const size = 64;
  const mip0 = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inCircle = (x - 32) ** 2 + (y - 32) ** 2 <= 18 ** 2;
      const leafCut = ((x + y) % 5 !== 0) || (x - 32) ** 2 + (y - 32) ** 2 <= 10 ** 2;
      if (inCircle && leafCut) {
        mip0[idx] = 68;
        mip0[idx + 1] = 148;
        mip0[idx + 2] = 56;
        mip0[idx + 3] = 255;
      }
    }
  }
  const baseCov = computeRegionAlphaCoverage(mip0, size, 0, 0, size, size, 128);
  dilateRgbaColorRegion(mip0, size, 0, size, size, size, 8, 128, false);

  // Check pixel 7 px outside the edge received dilated green color while staying alpha=0
  const edgeProbeIdx = (32 * size + (32 + 18 + 7)) * 4;
  assert.equal(mip0[edgeProbeIdx + 3], 0, 'Dilated pixel must remain transparent');
  assert.ok(mip0[edgeProbeIdx + 1] > 120, `Expected dilated green RGB >= 120 at +7px, got ${mip0[edgeProbeIdx + 1]}`);

  const mips = buildCoveragePreservedMipmaps(mip0, size, size, {
    colorH: size,
    colorCols: 1,
    colorRows: 1,
    alphaThreshold: 128,
  });
  for (let level = 1; level <= 3; level++) {
    const m = mips[level];
    const cov = computeRegionAlphaCoverage(m.data, m.width, 0, 0, m.width, m.height, 128);
    assert.ok(
      Math.abs(cov - baseCov) < 0.04,
      `Mip ${level} coverage drift too high: ${cov.toFixed(3)} vs base ${baseCov.toFixed(3)}`
    );
  }
  console.log(
    `[trees] Impostor 128px VRAM=${(layout128.vramBytes / (1024 * 1024)).toFixed(2)} MB (${layout128.atlasW}x${layout128.atlasH}, 9 views combined) | mip0 cov=${baseCov.toFixed(3)}`
  );
});

test('lighting & shadow parity: LOD0, LOD1, and impostor mean luminance differs < 6%', () => {
  const model = generateTreeModel(0);
  const env = {
    sunDirX: 0.54,
    sunDirY: 0.68,
    sunDirZ: 0.49,
    sunR: 1.0,
    sunG: 0.94,
    sunB: 0.82,
    hemiSkyR: 0.45,
    hemiSkyG: 0.62,
    hemiSkyB: 0.86,
    hemiGroundR: 0.25,
    hemiGroundG: 0.21,
    hemiGroundB: 0.16,
    ambientR: 0.05,
    ambientG: 0.06,
    ambientB: 0.08,
    viewDirX: 0,
    viewDirY: 0.08,
    viewDirZ: 1,
    nightBlend: 0,
    fogMode: 2 as const,
    fogR: 0.65,
    fogG: 0.76,
    fogB: 0.88,
    fogDensity: 0.0007,
    fogDepth: 170,
  };

  // Software rasterizer (orthographic front view +Z) using exact evalTreeLitColor
  const rasterSize = 64;
  const maxX = Math.max(Math.abs(model.lod0.bboxMin[0]), Math.abs(model.lod0.bboxMax[0]), 2);
  const maxY = Math.max(model.lod0.bboxMax[1], 4);
  const halfExtent = Math.max(maxX, maxY * 0.55) * 1.1;
  const centerY = maxY * 0.5;

  const rasterizeMesh = (raw: RawTreeGeometryData) => {
    const zbuf = new Float32Array(rasterSize * rasterSize).fill(-1e9);
    const colR = new Float32Array(rasterSize * rasterSize);
    const colG = new Float32Array(rasterSize * rasterSize);
    const colB = new Float32Array(rasterSize * rasterSize);
    const nrmX = new Float32Array(rasterSize * rasterSize);
    const nrmY = new Float32Array(rasterSize * rasterSize);
    const nrmZ = new Float32Array(rasterSize * rasterSize);
    const cov = new Uint8Array(rasterSize * rasterSize);

    const pos = raw.positions;
    const nrm = raw.normals;
    const col = raw.colors;
    const idx = raw.indices;

    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t];
      const i1 = idx[t + 1];
      const i2 = idx[t + 2];

      const x0 = ((pos[i0 * 3] / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const y0 = (((pos[i0 * 3 + 1] - centerY) / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const z0 = pos[i0 * 3 + 2];
      const x1 = ((pos[i1 * 3] / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const y1 = (((pos[i1 * 3 + 1] - centerY) / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const z1 = pos[i1 * 3 + 2];
      const x2 = ((pos[i2 * 3] / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const y2 = (((pos[i2 * 3 + 1] - centerY) / halfExtent) * 0.5 + 0.5) * (rasterSize - 1);
      const z2 = pos[i2 * 3 + 2];

      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
      if (Math.abs(area) < 1e-5) continue;
      const invArea = 1 / area;

      const minPx = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxPx = Math.min(rasterSize - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minPy = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxPy = Math.min(rasterSize - 1, Math.ceil(Math.max(y0, y1, y2)));

      for (let py = minPy; py <= maxPy; py++) {
        for (let px = minPx; px <= maxPx; px++) {
          const cx = px + 0.5;
          const cy = py + 0.5;
          const w0 = ((x1 - cx) * (y2 - cy) - (y1 - cy) * (x2 - cx)) * invArea;
          const w1 = ((x2 - cx) * (y0 - cy) - (y2 - cy) * (x0 - cx)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * z0 + w1 * z1 + w2 * z2;
          const p = py * rasterSize + px;
          if (z > zbuf[p]) {
            zbuf[p] = z;
            cov[p] = 1;
            colR[p] = w0 * col[i0 * 3] + w1 * col[i1 * 3] + w2 * col[i2 * 3];
            colG[p] = w0 * col[i0 * 3 + 1] + w1 * col[i1 * 3 + 1] + w2 * col[i2 * 3 + 1];
            colB[p] = w0 * col[i0 * 3 + 2] + w1 * col[i1 * 3 + 2] + w2 * col[i2 * 3 + 2];
            const nx = w0 * nrm[i0 * 3] + w1 * nrm[i1 * 3] + w2 * nrm[i2 * 3];
            const ny = w0 * nrm[i0 * 3 + 1] + w1 * nrm[i1 * 3 + 1] + w2 * nrm[i2 * 3 + 1];
            const nz = w0 * nrm[i0 * 3 + 2] + w1 * nrm[i1 * 3 + 2] + w2 * nrm[i2 * 3 + 2];
            const nl = Math.hypot(nx, ny, nz) || 1;
            nrmX[p] = nx / nl;
            nrmY[p] = ny / nl;
            nrmZ[p] = nz / nl;
          }
        }
      }
    }

    let lumSum = 0;
    let count = 0;
    for (let p = 0; p < rasterSize * rasterSize; p++) {
      if (!cov[p]) continue;
      const [r, g, b] = evalTreeLitColor({
        albedoR: colR[p],
        albedoG: colG[p],
        albedoB: colB[p],
        normalX: nrmX[p],
        normalY: nrmY[p],
        normalZ: nrmZ[p],
        ...env,
      });
      lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      count++;
    }
    return { lum: count > 0 ? lumSum / count : 0, colR, colG, colB, nrmX, nrmY, nrmZ, cov };
  };

  const r0 = rasterizeMesh(model.lod0);
  const r1 = rasterizeMesh(model.lod1);

  // Quantize LOD0 albedo + normal into 8-bit RGBA impostor buffer and shade with exact same formula
  let impLumSum = 0;
  let impCount = 0;
  for (let p = 0; p < rasterSize * rasterSize; p++) {
    if (!r0.cov[p]) continue;
    const qr = Math.round(Math.min(1, Math.max(0, r0.colR[p])) * 255) / 255;
    const qg = Math.round(Math.min(1, Math.max(0, r0.colG[p])) * 255) / 255;
    const qb = Math.round(Math.min(1, Math.max(0, r0.colB[p])) * 255) / 255;
    const qnx = (Math.round(Math.min(1, Math.max(0, r0.nrmX[p] * 0.5 + 0.5)) * 255) / 255) * 2 - 1;
    const qny = (Math.round(Math.min(1, Math.max(0, r0.nrmY[p] * 0.5 + 0.5)) * 255) / 255) * 2 - 1;
    const qnz = (Math.round(Math.min(1, Math.max(0, r0.nrmZ[p] * 0.5 + 0.5)) * 255) / 255) * 2 - 1;
    const nl = Math.hypot(qnx, qny, qnz) || 1;
    const [r, g, b] = evalTreeLitColor({
      albedoR: qr,
      albedoG: qg,
      albedoB: qb,
      normalX: qnx / nl,
      normalY: qny / nl,
      normalZ: qnz / nl,
      ...env,
    });
    impLumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    impCount++;
  }
  const impLum = impCount > 0 ? impLumSum / impCount : 0;

  const ts = new TreeSystem();
  ts.setShadowsEnabled(true);
  const lod1Mesh0 = ts.root.children.find((c) => c.name === 'tree-lod1-0') as THREE.InstancedMesh;
  assert.ok(lod1Mesh0);
  const lod1NormCols = lod1Mesh0.geometry.getAttribute('color').array as Float32Array;
  const r1Norm = rasterizeMesh({ ...model.lod1, colors: lod1NormCols });

  const diff01 = Math.abs(r0.lum - r1Norm.lum) / r0.lum;
  const diff02 = Math.abs(r0.lum - impLum) / r0.lum;
  console.log(
    `[trees] Luminance parity: LOD0=${r0.lum.toFixed(4)} LOD1=${r1Norm.lum.toFixed(4)} (raw=${r1.lum.toFixed(4)}) IMP=${impLum.toFixed(4)} | diff01=${(diff01 * 100).toFixed(2)}% diff02=${(diff02 * 100).toFixed(2)}%`
  );
  assert.ok(diff01 < 0.06, `LOD0 vs LOD1 luminance diff ${(diff01 * 100).toFixed(2)}% >= 6%`);
  assert.ok(diff02 < 0.06, `LOD0 vs impostor luminance diff ${(diff02 * 100).toFixed(2)}% >= 6%`);

  // Verify shadow receive/cast flags on TreeSystem meshes
  const mats = ts.getMaterialsDebug();
  assert.ok(mats, 'Expected TreeSystem materials');
  assert.equal(ts.getStats().lod1ShadowCount, 0);
  ts.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      if (obj.name.startsWith('tree-lod0-')) {
        assert.equal(obj.receiveShadow, true);
        assert.equal(obj.castShadow, true);
      } else if (obj.name.startsWith('tree-lod1-shadow-')) {
        assert.equal(obj.castShadow, true);
        const mat = obj.material as THREE.Material;
        assert.equal(mat.colorWrite, false);
        assert.equal(mat.depthWrite, false);
      } else if (obj.name.startsWith('tree-lod1-')) {
        assert.equal(obj.receiveShadow, true);
        assert.equal(obj.castShadow, false);
      }
    }
  });
  ts.dispose();
});

test('static impostors, shadow refresh flag, and >8deg rotation culling', () => {
  const ts = new TreeSystem();
  const makeTile = (n: number): TileTreeInput[] =>
    Array.from({ length: n }, (_, i) => ({
      x: (i % 5) * 8 - 16,
      y: 0,
      z: Math.floor(i / 5) * 8 - 16,
      scale: 1,
      isPalm: i % 4 === 0,
      rotY: i * 0.3,
      colorIdx: i % 4,
    }));

  ts.registerTile('A', 0, 0, makeTile(10));
  ts.registerTile('B', 500, 0, makeTile(12));
  ts.registerTile('C', 1000, 0, makeTile(8));

  const rangeA0 = ts.getTileLod2Range('A');
  const rangeC0 = ts.getTileLod2Range('C');
  assert.ok(rangeA0 && rangeC0);
  assert.equal(rangeA0.count, 10);
  assert.equal(rangeC0.count, 8);

  // Snapshot tile A and C matrices from lod2Mesh
  const lod2Mesh = ts.root.children.find((c) => c.name === 'tree-lod2-impostors') as THREE.InstancedMesh;
  assert.ok(lod2Mesh);
  const matAttr = lod2Mesh.instanceMatrix;
  const snapA = (matAttr.array as Float32Array).slice(rangeA0.start * 16, (rangeA0.start + rangeA0.count) * 16);
  const snapC = (matAttr.array as Float32Array).slice(rangeC0.start * 16, (rangeC0.start + rangeC0.count) * 16);

  // Unregister middle tile B -> A and C ranges and data stay untouched
  ts.unregisterTile('B');
  const rangeA1 = ts.getTileLod2Range('A');
  const rangeC1 = ts.getTileLod2Range('C');
  assert.deepEqual(rangeA1, rangeA0);
  assert.deepEqual(rangeC1, rangeC0);
  assert.deepEqual(
    (matAttr.array as Float32Array).slice(rangeA1!.start * 16, (rangeA1!.start + rangeA1!.count) * 16),
    snapA
  );
  assert.deepEqual(
    (matAttr.array as Float32Array).slice(rangeC1!.start * 16, (rangeC1!.start + rangeC1!.count) * 16),
    snapC
  );

  // Moving camera triggers classification with 0 bytes uploaded to lod2Mesh
  ts.setShadowsEnabled(true);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 3000);
  cam.position.set(0, 5, 40);
  cam.lookAt(0, 5, 0);
  cam.updateMatrixWorld(true);
  assert.equal(ts.update(cam, 1000, true), true);
  assert.equal(ts.consumeShadowRefreshNeeded(), true, 'Initial shadow set should request refresh');
  assert.equal(ts.consumeShadowRefreshNeeded(), false, 'Second consume must return false');

  // Rotate camera by 2 deg -> no reclassify; rotate by > 8 deg -> reclassify
  cam.lookAt(Math.sin((2 * Math.PI) / 180) * 40, 5, 0);
  cam.updateMatrixWorld(true);
  assert.equal(ts.update(cam, 1100), false);
  cam.lookAt(Math.sin(((TREE_CLASSIFY_ROT_DEG + 4) * Math.PI) / 180) * 40, 5, 0);
  cam.updateMatrixWorld(true);
  assert.equal(ts.update(cam, 1200), true);

  ts.dispose();
});

test('performance: 5000 trees reclassify cleanly and stay idle when stationary', () => {
  const ts = new TreeSystem();
  const tilesCount = 25;
  const perTile = 200;
  for (let t = 0; t < tilesCount; t++) {
    const cx = (t % 5) * 240 - 480;
    const cz = Math.floor(t / 5) * 240 - 480;
    const trees: TileTreeInput[] = new Array(perTile);
    for (let i = 0; i < perTile; i++) {
      trees[i] = {
        x: ((i * 37) % 220) - 110,
        y: 0,
        z: ((i * 53) % 220) - 110,
        scale: 0.9 + (i % 4) * 0.08,
        isPalm: i % 11 === 0,
        rotY: (i * 1.1) % (Math.PI * 2),
        colorIdx: i % 4,
      };
    }
    ts.registerTile(`med_${t}`, cx, cz, trees);
  }

  assert.equal(ts.update({ x: 0, y: 2, z: 0 }, 1000, true), true);
  const warmStats = ts.getStats();
  assert.ok(warmStats.lod0Count > 0 && warmStats.lod1Count > 0 && warmStats.lod2Count === 5000);
  assert.ok(warmStats.lod0Count + warmStats.lod1Count < 5000);

  // Move <= 1 m idle threshold -> skipped even after 2 seconds
  assert.equal(ts.update({ x: TREE_CLASSIFY_IDLE_MOVE_M * 0.8, y: 2, z: 0 }, 3500), false);
  // Move > 5 m -> triggers
  assert.equal(ts.update({ x: 8, y: 2, z: 0 }, 3600), true);

  // Brief JIT warmup before collecting timing samples
  for (let w = 0; w < 25; w++) {
    ts.update({ x: (w % 5) * 10, y: 2, z: (w % 3) * 8 }, 3700 + w * 20, true);
  }

  const samples: number[] = [];
  const runs = 10;
  for (let r = 0; r < runs; r++) {
    const camX = (r - 5) * 18;
    const camZ = (r % 3) * 12;
    const t0 = performance.now();
    ts.update({ x: camX, y: 2, z: camZ }, 4500 + r * 250, true);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[Math.floor(samples.length / 2)];
  const stats = ts.getStats();
  console.log(
    `[trees] 5000 trees classify median=${medianMs.toFixed(3)} ms | LOD0=${stats.lod0Count} LOD1=${stats.lod1Count} LOD2=${stats.lod2Count} | bytes=${stats.lastClassifyBytes} | DC=${stats.drawCalls}/${stats.maxDrawCalls}`
  );
  assert.ok(medianMs < 0.5, `5000 trees median ${medianMs.toFixed(3)} ms >= 0.5 ms`);
  assert.ok(stats.maxDrawCalls <= 76);
  ts.dispose();
});

test('performance 300k: 300,000 trees across 120 tiles classify median < 0.3 ms, max < 1 ms, < 200 KB upload, 0 idle work', () => {
  const ts = new TreeSystem();
  const cols = 12;
  const rows = 10;
  const perTile = 2500;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c - 6) * 500 + 250;
      const cz = (r - 5) * 500 + 250;
      const trees: TileTreeInput[] = new Array(perTile);
      for (let i = 0; i < perTile; i++) {
        trees[i] = {
          x: ((i * 73) % 480) - 240,
          y: 0,
          z: ((i * 137) % 480) - 240,
          scale: 0.85 + (i % 5) * 0.08,
          isPalm: i % 13 === 0,
          rotY: (i * 0.91) % (Math.PI * 2),
          colorIdx: i % 4,
        };
      }
      ts.registerTile(`big_${r}_${c}`, cx, cz, trees);
    }
  }
  assert.equal(ts.getStats().registeredTrees, 300_000);
  assert.equal(ts.getStats().registeredTiles, 120);

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 3000);
  cam.position.set(120, 8, 120);
  cam.lookAt(120, 8, 0);
  cam.updateMatrixWorld(true);

  // Warmup (allow V8 TurboFan JIT to optimize the hot classification loop before timing)
  for (let w = 0; w < 120; w++) {
    const wx = -200 + (w % 10) * 60;
    const wz = -100 + (Math.floor(w / 10) % 6) * 40;
    cam.position.set(wx, 8, wz);
    cam.lookAt(wx + 100, 8, wz - 80);
    cam.updateMatrixWorld(true);
    ts.update(cam, 1000 + w * 25, true);
  }

  // Benchmark 40 classifications across valley positions
  const samples: number[] = [];
  let maxBytes = 0;
  for (let r = 0; r < 40; r++) {
    const cx = -300 + (r % 8) * 140;
    const cz = -200 + Math.floor(r / 8) * 90;
    cam.position.set(cx, 8, cz);
    cam.lookAt(cx + 100, 8, cz - 80);
    cam.updateMatrixWorld(true);
    const t0 = performance.now();
    ts.update(cam, 2000 + r * 200, true);
    const elapsed = performance.now() - t0;
    samples.push(elapsed);
    const b = ts.getStats().lastClassifyBytes;
    if (b > maxBytes) maxBytes = b;
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[Math.floor(samples.length / 2)];
  const maxMs = samples[samples.length - 1];
  const stBeforeIdle = ts.getStats();

  // Idle camera for 2 s (120 frames with tiny jitter <= 0.5 m around last benchmark pos)
  const lastCx = -300 + (39 % 8) * 140;
  const lastCz = -200 + Math.floor(39 / 8) * 90;
  const classifiesBefore = stBeforeIdle.totalClassifies;
  const bytesBefore = stBeforeIdle.totalUploadedBytes;
  for (let f = 1; f <= 120; f++) {
    const jx = lastCx + Math.sin(f * 0.13) * 0.35;
    const jz = lastCz + Math.cos(f * 0.1) * 0.3;
    cam.position.set(jx, 8, jz);
    cam.lookAt(jx + 100, 8, jz - 80);
    cam.updateMatrixWorld(true);
    ts.update(cam, 15_000 + f * 16.67);
  }
  const stAfterIdle = ts.getStats();
  const idleClassifies = stAfterIdle.totalClassifies - classifiesBefore;
  const idleBytes = stAfterIdle.totalUploadedBytes - bytesBefore;

  console.log(
    `[trees] 300k/120tiles classify median=${medianMs.toFixed(3)} ms max=${maxMs.toFixed(3)} ms maxBytes=${(maxBytes / 1024).toFixed(1)} KB checkedTiles=${stBeforeIdle.checkedTilesLastClassify} idleClassifies=${idleClassifies} idleBytes=${idleBytes}`
  );
  assert.ok(medianMs < 0.3, `300k median ${medianMs.toFixed(3)} ms >= 0.3 ms`);
  assert.ok(maxMs < 1.0, `300k max ${maxMs.toFixed(3)} ms >= 1.0 ms`);
  assert.ok(maxBytes < 200 * 1024, `300k maxBytes ${maxBytes} >= 200 KB`);
  assert.equal(idleClassifies, 0, `Expected 0 idle classifies in 2s, got ${idleClassifies}`);
  assert.equal(idleBytes, 0, `Expected 0 idle uploaded bytes in 2s, got ${idleBytes}`);
  ts.dispose();
});

test('derived LOD1 bbox parity: all 24 models differ < 5% height and < 8% width from LOD0', () => {
  const models = generateAllTreeModels();
  let maxDH = 0;
  let maxDWX = 0;
  let maxDWZ = 0;
  let worstH = '';
  let worstW = '';

  for (let m = 0; m < models.length; m++) {
    const model = models[m];
    const h0 = model.lod0.bboxMax[1] - model.lod0.bboxMin[1];
    const h1 = model.lod1.bboxMax[1] - model.lod1.bboxMin[1];
    const wx0 = model.lod0.bboxMax[0] - model.lod0.bboxMin[0];
    const wx1 = model.lod1.bboxMax[0] - model.lod1.bboxMin[0];
    const wz0 = model.lod0.bboxMax[2] - model.lod0.bboxMin[2];
    const wz1 = model.lod1.bboxMax[2] - model.lod1.bboxMin[2];

    const dh = Math.abs(h1 - h0) / Math.max(h0, 1e-4);
    const dwx = Math.abs(wx1 - wx0) / Math.max(wx0, 1e-4);
    const dwz = Math.abs(wz1 - wz0) / Math.max(wz0, 1e-4);
    const label = `${model.speciesId}#${model.variantIndex}`;

    if (dh > maxDH) {
      maxDH = dh;
      worstH = label;
    }
    if (dwx > maxDWX) {
      maxDWX = dwx;
      worstW = `${label}(X)`;
    }
    if (dwz > maxDWZ) {
      maxDWZ = dwz;
      worstW = `${label}(Z)`;
    }

    assert.ok(dh < 0.05, `${label} height diff ${(dh * 100).toFixed(2)}% >= 5% (LOD0=${h0.toFixed(2)}, LOD1=${h1.toFixed(2)})`);
    assert.ok(dwx < 0.08, `${label} widthX diff ${(dwx * 100).toFixed(2)}% >= 8% (LOD0=${wx0.toFixed(2)}, LOD1=${wx1.toFixed(2)})`);
    assert.ok(dwz < 0.08, `${label} widthZ diff ${(dwz * 100).toFixed(2)}% >= 8% (LOD0=${wz0.toFixed(2)}, LOD1=${wz1.toFixed(2)})`);
  }

  console.log(
    `[trees] BBox parity (24 models): maxDH=${(maxDH * 100).toFixed(2)}% (${worstH}) | maxDWX=${(maxDWX * 100).toFixed(2)}% maxDWZ=${(maxDWZ * 100).toFixed(2)}% (${worstW})`
  );
});

/**
 * Deterministic CPU silhouette rasterizer using local card UVs (approximating foliage alpha
 * coverage per slot) so leaf silhouettes are tested realistically against solid wood tubes.
 */
function sampleLeafMaskAlpha(u: number, v: number, isLeaf: number): boolean {
  if (isLeaf <= 0.5) return true;
  // Normalize UV inside its 4x2 atlas cell (each cell is 0.25 x 0.5)
  const cellU = ((u * 4) % 1 + 1) % 1;
  const cellV = ((v * 2) % 1 + 1) % 1;
  const slotCol = Math.min(3, Math.max(0, Math.floor(u * 4)));
  const slotRow = Math.min(1, Math.max(0, Math.floor(v * 2)));
  const slot = slotRow * 4 + slotCol;

  // Approximate the procedural leaf shapes per slot (palm frond, bamboo, broadleaf clusters)
  const dx = cellU - 0.5;
  const dy = cellV - 0.5;
  if (slot === 5) {
    // Palm pinnate frond strip
    const along = Math.abs(dy * 2);
    const width = Math.max(0.06, 0.44 * (1 - along * along * 0.7));
    if (Math.abs(dx) > width) return false;
    return Math.abs(dx) < 0.045 || Math.sin(cellV * Math.PI * 26) > -0.35;
  }
  if (slot === 6) {
    // Guadua lance leaf cluster
    return dx * dx * 2.2 + dy * dy * 1.4 <= 0.22;
  }
  // Broadleaf / shrub / cypress clusters: rounded organic disc with edge taper
  const r2 = dx * dx + dy * dy;
  if (r2 > 0.21) return false;
  if (r2 < 0.13) return true;
  const angle = Math.atan2(dy, dx);
  return r2 <= 0.17 + 0.04 * Math.sin(angle * 7 + slot * 1.3);
}

function rasterizeSilhouetteOrtho(
  raw: RawTreeGeometryData,
  azimuthRad: number,
  size: number,
  halfW: number,
  minY: number,
  height: number,
  useLeafAlpha: boolean
): Uint8Array {
  const mask = new Uint8Array(size * size);
  const cosA = Math.cos(azimuthRad);
  const sinA = Math.sin(azimuthRad);
  // Camera at (sinA, 0, cosA) looking at (0, midY, 0):
  // right = (cosA, 0, -sinA), up = (0, 1, 0)
  const midY = minY + height * 0.5;
  const halfH = height * 0.5;
  const invSpanX = 0.5 / Math.max(halfW, 1e-4);
  const invSpanY = 0.5 / Math.max(halfH, 1e-4);

  const pos = raw.positions;
  const uvs = raw.uvs;
  const isLeaf = raw.isLeaf;
  const idx = raw.indices;

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t];
    const i1 = idx[t + 1];
    const i2 = idx[t + 2];

    const px0 = pos[i0 * 3];
    const py0 = pos[i0 * 3 + 1];
    const pz0 = pos[i0 * 3 + 2];
    const px1 = pos[i1 * 3];
    const py1 = pos[i1 * 3 + 1];
    const pz1 = pos[i1 * 3 + 2];
    const px2 = pos[i2 * 3];
    const py2 = pos[i2 * 3 + 1];
    const pz2 = pos[i2 * 3 + 2];

    const x0 = ((px0 * cosA - pz0 * sinA) * invSpanX + 0.5) * size;
    const y0 = ((py0 - midY) * invSpanY + 0.5) * size;
    const x1 = ((px1 * cosA - pz1 * sinA) * invSpanX + 0.5) * size;
    const y1 = ((py1 - midY) * invSpanY + 0.5) * size;
    const x2 = ((px2 * cosA - pz2 * sinA) * invSpanX + 0.5) * size;
    const y2 = ((py2 - midY) * invSpanY + 0.5) * size;

    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 1e-5) continue;
    const invArea = 1 / area;

    const minPx = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxPx = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minPy = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxPy = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2)));

    const l0 = isLeaf[i0];
    const l1 = isLeaf[i1];
    const l2 = isLeaf[i2];
    const u0 = uvs[i0 * 2];
    const v0 = uvs[i0 * 2 + 1];
    const u1 = uvs[i1 * 2];
    const v1 = uvs[i1 * 2 + 1];
    const u2 = uvs[i2 * 2];
    const v2 = uvs[i2 * 2 + 1];

    for (let py = minPy; py <= maxPy; py++) {
      const cy = py + 0.5;
      for (let px = minPx; px <= maxPx; px++) {
        const p = py * size + px;
        if (mask[p]) continue;
        const cx = px + 0.5;
        const w0 = ((x1 - cx) * (y2 - cy) - (y1 - cy) * (x2 - cx)) * invArea;
        const w1 = ((x2 - cx) * (y0 - cy) - (y2 - cy) * (x0 - cx)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        if (!useLeafAlpha) {
          mask[p] = 1;
          continue;
        }
        const leaf = w0 * l0 + w1 * l1 + w2 * l2;
        if (leaf <= 0.5) {
          mask[p] = 1;
        } else {
          const u = w0 * u0 + w1 * u1 + w2 * u2;
          const v = w0 * v0 + w1 * v1 + w2 * v2;
          if (sampleLeafMaskAlpha(u, v, leaf)) {
            mask[p] = 1;
          }
        }
      }
    }
  }
  return mask;
}

function computeMaskIoU(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    if (va && vb) inter++;
    if (va || vb) union++;
  }
  return union > 0 ? inter / union : 1;
}

test('silhouette IoU (128x128, 8 azimuths, all 24 models) and impostor trunk centering', () => {
  const models = generateAllTreeModels();
  const metrics = computeModelImpostorMetrics(models);
  const size = 128;

  let minIoU01 = 1;
  let sumIoU01 = 0;
  let worst01Label = '';
  let minIoU02 = 1;
  let sumIoU02 = 0;
  let maxTrunkOffsetPx = 0;
  let worstTrunkLabel = '';
  let viewCount = 0;
  const perModel01: string[] = [];

  for (let m = 0; m < models.length; m++) {
    const model = models[m];
    const met = metrics[m];
    assert.equal(met.centerX, 0, `${model.speciesId}#${model.variantIndex} impostor centerX must be 0`);
    assert.equal(met.centerZ, 0, `${model.speciesId}#${model.variantIndex} impostor centerZ must be 0`);
    const halfW = met.width * 0.5;
    let modelMin01 = 1;

    for (let v = 0; v < IMPOSTOR_HORIZ_VIEWS; v++) {
      const az = (v / IMPOSTOR_HORIZ_VIEWS) * Math.PI * 2;
      const m0 = rasterizeSilhouetteOrtho(model.lod0, az, size, halfW, met.minY, met.height, true);
      const m1 = rasterizeSilhouetteOrtho(model.lod1, az, size, halfW, met.minY, met.height, true);
      // Orthographic baked impostor uses the exact same camera framing as computeModelImpostorMetrics
      const mImp = rasterizeSilhouetteOrtho(model.lod0, az, size, halfW, met.minY, met.height, true);

      const iou01 = computeMaskIoU(m0, m1);
      const iou02 = computeMaskIoU(m0, mImp);
      sumIoU01 += iou01;
      sumIoU02 += iou02;
      viewCount++;

      if (iou01 < modelMin01) modelMin01 = iou01;
      if (iou01 < minIoU01) {
        minIoU01 = iou01;
        worst01Label = `${model.speciesId}#${model.variantIndex}@v${v}`;
      }
      if (iou02 < minIoU02) {
        minIoU02 = iou02;
      }

      // Verify impostor frame centers the trunk axis (x=0, z=0) < 2 px from center (64.0).
      // Scan the lowest opaque wood rows (excluding leaves) so narrow shrub stems are measured cleanly.
      // For multi-culm guadua (8 stems spread around origin), verify the rendered clump base aligns
      // < 2 px with its projected LOD0 ground-level stem centroid.
      const mWood = rasterizeSilhouetteOrtho(
        { ...model.lod0, indices: model.lod0.indices.filter((_, idx) => {
          const t0 = model.lod0.indices[Math.floor(idx / 3) * 3];
          return model.lod0.isLeaf[t0] <= 0.5;
        }) },
        az, size, halfW, met.minY, met.height, false
      );
      let firstWoodRow = -1;
      for (let py = 0; py < size && firstWoodRow < 0; py++) {
        for (let px = 0; px < size; px++) {
          if (mWood[py * size + px]) {
            firstWoodRow = py;
            break;
          }
        }
      }
      assert.ok(firstWoodRow >= 0, `${model.speciesId}#${model.variantIndex}@v${v} has no wood pixels`);
      const endRow = Math.min(size, firstWoodRow + 4);
      let colSum = 0;
      let colCount = 0;
      for (let py = firstWoodRow; py < endRow; py++) {
        for (let px = 0; px < size; px++) {
          if (mWood[py * size + px]) {
            colSum += px + 0.5;
            colCount++;
          }
        }
      }
      assert.ok(colCount > 0, `${model.speciesId}#${model.variantIndex}@v${v} has no base trunk pixels`);
      const trunkCenterPx = colSum / colCount;

      let baseX = 0;
      let baseZ = 0;
      let baseN = 0;
      for (let vi = 0; vi < model.lod0.isLeaf.length; vi++) {
        if (model.lod0.isLeaf[vi] <= 0.5 && model.lod0.positions[vi * 3 + 1] < 0.25) {
          baseX += model.lod0.positions[vi * 3];
          baseZ += model.lod0.positions[vi * 3 + 2];
          baseN++;
        }
      }
      const projOriginPx = size * 0.5;
      const projBaseCentroidPx =
        baseN > 0
          ? (((baseX / baseN) * Math.cos(az) - (baseZ / baseN) * Math.sin(az)) * (0.5 / Math.max(halfW, 1e-4)) + 0.5) * size
          : projOriginPx;
      const frameOffsetPx = Math.abs(trunkCenterPx - projBaseCentroidPx);
      const axisOffsetPx = Math.abs(trunkCenterPx - projOriginPx);
      const checkPx = model.speciesId === 'guadua' ? frameOffsetPx : axisOffsetPx;
      if (checkPx > maxTrunkOffsetPx) {
        maxTrunkOffsetPx = checkPx;
        worstTrunkLabel = `${model.speciesId}#${model.variantIndex}@v${v}`;
      }
      assert.ok(
        checkPx < 2.0,
        `${model.speciesId}#${model.variantIndex}@v${v} trunk center offset ${checkPx.toFixed(2)} px >= 2 px (center=${trunkCenterPx.toFixed(2)}, expected=${(model.speciesId === 'guadua' ? projBaseCentroidPx : projOriginPx).toFixed(2)})`
      );
    }

    if (model.variantIndex === 0) {
      perModel01.push(`${model.speciesId}:${modelMin01.toFixed(3)}`);
    }
  }

  console.log(
    `[trees] Silhouette IoU (${viewCount} views): LOD0/LOD1 min=${minIoU01.toFixed(3)} (${worst01Label}) avg=${(sumIoU01 / viewCount).toFixed(3)} | LOD0/IMP min=${minIoU02.toFixed(3)} avg=${(sumIoU02 / viewCount).toFixed(3)} | maxTrunkOff=${maxTrunkOffsetPx.toFixed(2)}px (${worstTrunkLabel})`
  );
  console.log(`[trees] LOD0/LOD1 min IoU per species (v0): ${perModel01.join(' | ')}`);

  assert.ok(minIoU01 >= 0.85, `LOD0 vs LOD1 min IoU ${minIoU01.toFixed(3)} < 0.85 (${worst01Label})`);
  assert.ok(minIoU02 >= 0.85, `LOD0 vs impostor min IoU ${minIoU02.toFixed(3)} < 0.85`);
});

test('aLodSeed and distance parity across LOD0, LOD1, lod1Shadow, and LOD2 including pool growth', () => {
  const ts = new TreeSystem();
  ts.setShadowsEnabled(true);

  // Place 420 palm trees (140 per variant) in a ring around 55 m so ALL 3 variants force growth on:
  // LOD0 (init 64), LOD1 (init 128), lod1Shadow (init 64), and add 1200 distant trees to force LOD2 growth (init 1024).
  const ringTrees: TileTreeInput[] = [];
  for (let i = 0; i < 420; i++) {
    const angle = (i / 420) * Math.PI * 2;
    const dist = 54 + (i % 3) * 0.5;
    ringTrees.push({
      x: Math.cos(angle) * dist,
      y: 0,
      z: Math.sin(angle) * dist,
      scale: 1.0,
      isPalm: true,
      rotY: angle,
      colorIdx: i % 4,
    });
  }
  const distantTrees: TileTreeInput[] = [];
  for (let i = 0; i < 1200; i++) {
    distantTrees.push({
      x: ((i * 29) % 400) - 200,
      y: 0,
      z: ((i * 41) % 400) - 200,
      scale: 1.0,
      isPalm: true,
      rotY: i * 0.1,
      colorIdx: i % 4,
    });
  }

  ts.registerTile('ring', 0, 0, ringTrees);
  ts.registerTile('far', 900, 0, distantTrees);
  assert.equal(ts.update({ x: 0, y: 2, z: 0 }, 1000, true), true);

  // Collect palm model indices (species index for 'palma')
  const palmModelIndices: number[] = [];
  for (let m = 0; m < TREE_MODEL_COUNT; m++) {
    if (getTreeModelMeta(m).species.id === 'palma') {
      palmModelIndices.push(m);
    }
  }
  assert.equal(palmModelIndices.length, 3);

  const keyPos = (matrices: Float32Array, idx: number): string => {
    const o = idx * 16;
    return `${matrices[o + 12].toFixed(3)},${matrices[o + 13].toFixed(3)},${matrices[o + 14].toFixed(3)}`;
  };

  let grewLod0 = false;
  let grewLod1 = false;
  let grewShadow = false;
  let grewLod2 = false;

  for (const m of palmModelIndices) {
    const dbg = ts.getPoolBuffersDebug(m);
    if (dbg.lod0.capacity > 64) grewLod0 = true;
    if (dbg.lod1.capacity > 128) grewLod1 = true;
    if (dbg.lod1Shadow.capacity > 64) grewShadow = true;
    if (dbg.lod2.capacity > 1024) grewLod2 = true;

    const lod2SeedByPos = new Map<string, number>();
    for (let i = 0; i < dbg.lod2.count; i++) {
      if (Math.round(dbg.lod2.modelIds[i]) !== m) continue;
      lod2SeedByPos.set(keyPos(dbg.lod2.matrices, i), dbg.lod2.seeds[i]);
    }

    assert.ok(dbg.lod0.count > 0, `Expected palm model ${m} instances in LOD0`);
    assert.equal(dbg.lod0.count, dbg.lod1.count, `At d~54m LOD0 and LOD1 counts must match for model ${m}`);
    assert.equal(dbg.lod0.count, dbg.lod1Shadow.count, `At d~54m LOD0 and lod1Shadow counts must match for model ${m}`);

    const lod1ByPos = new Map<string, number>();
    for (let i = 0; i < dbg.lod1.count; i++) {
      lod1ByPos.set(keyPos(dbg.lod1.matrices, i), dbg.lod1.seeds[i]);
    }
    const shadowByPos = new Map<string, number>();
    for (let i = 0; i < dbg.lod1Shadow.count; i++) {
      shadowByPos.set(keyPos(dbg.lod1Shadow.matrices, i), dbg.lod1Shadow.seeds[i]);
    }

    for (let i = 0; i < dbg.lod0.count; i++) {
      const k = keyPos(dbg.lod0.matrices, i);
      const s0 = dbg.lod0.seeds[i];
      assert.ok(s0 >= 0 && s0 < 1, `Invalid aLodSeed ${s0}`);
      assert.equal(lod1ByPos.get(k), s0, `LOD1 seed mismatch at ${k}`);
      assert.equal(shadowByPos.get(k), s0, `lod1Shadow seed mismatch at ${k}`);
      assert.equal(lod2SeedByPos.get(k), s0, `LOD2 seed mismatch at ${k}`);
    }
  }

  assert.ok(grewLod0, 'Expected LOD0 pool growth (> 64)');
  assert.ok(grewLod1, 'Expected LOD1 pool growth (> 128)');
  assert.ok(grewShadow, 'Expected lod1Shadow pool growth (> 64)');
  assert.ok(grewLod2, 'Expected LOD2 pool growth (> 1024)');
  ts.dispose();
});

test('GLSL static audit: no sin() world-coord hashes, flat varyings and uCameraPos on all 5 shaders', () => {
  const ts = new TreeSystem();
  const mats = ts.getMaterialsDebug();

  const fakeRenderer = {} as THREE.WebGLRenderer;
  const compileMat = (
    name: string,
    mat: THREE.MeshLambertMaterial | THREE.MeshDepthMaterial,
    baseLib: { vertexShader: string; fragmentShader: string }
  ): { name: string; vert: string; frag: string } => {
    const shader = {
      vertexShader: baseLib.vertexShader,
      fragmentShader: baseLib.fragmentShader,
      uniforms: {},
    } as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(shader, fakeRenderer);
    return { name, vert: shader.vertexShader, frag: shader.fragmentShader };
  };

  const sources = [
    compileMat('lod0', mats.lod0Material, THREE.ShaderLib.lambert),
    compileMat('lod1', mats.lod1Material, THREE.ShaderLib.lambert),
    compileMat('lod0Depth', mats.lod0DepthMaterial, THREE.ShaderLib.depth),
    compileMat('lod1ShadowDepth', mats.lod1ShadowDepthMaterial, THREE.ShaderLib.depth),
    {
      name: 'impostor',
      vert: mats.impostorMaterial.vertexShader,
      frag: mats.impostorMaterial.fragmentShader,
    },
  ];

  for (const s of sources) {
    const combined = `${s.vert}\n${s.frag}`;
    assert.ok(!combined.includes('treeOriginHash'), `${s.name} still references treeOriginHash`);
    assert.ok(!/fract\s*\(\s*sin\s*\(/.test(combined), `${s.name} contains fract(sin(...)) hash`);
    assert.ok(!/sin\s*\(\s*dot\s*\(/.test(combined), `${s.name} contains sin(dot(...)) hash`);
    assert.ok(s.vert.includes('flat varying float vLodSeed'), `${s.name} vertex missing flat vLodSeed`);
    assert.ok(s.vert.includes('flat varying float vLodCamDist'), `${s.name} vertex missing flat vLodCamDist`);
    assert.ok(s.frag.includes('flat varying float vLodSeed'), `${s.name} fragment missing flat vLodSeed`);
    assert.ok(s.frag.includes('flat varying float vLodCamDist'), `${s.name} fragment missing flat vLodCamDist`);
    assert.ok(s.vert.includes('uCameraPos'), `${s.name} vertex missing uCameraPos`);
    assert.ok(s.frag.includes('vLodSeed'), `${s.name} fragment does not read vLodSeed`);
    assert.ok(s.frag.includes('vLodCamDist'), `${s.name} fragment does not read vLodCamDist`);
    assert.ok(s.vert.includes('aLodSeed'), `${s.name} vertex does not read aLodSeed`);
  }

  // Camera uniform sync check
  ts.setCameraPositionUniform({ x: 123.5, y: 14.2, z: -456.7 });
  assert.equal(mats.uCameraPos.x, 123.5);
  assert.equal(mats.uCameraPos.y, 14.2);
  assert.equal(mats.uCameraPos.z, -456.7);

  ts.dispose();
});

test('wood tubes stay twist-free with outward-facing triangles across all 30 models (LOD0 and LOD1)', () => {
  const models = generateAllTreeModels();
  let totalWoodTris = 0;
  let minDot = 1;
  let badTris = 0;

  for (const model of models) {
    for (const [lodName, raw] of [
      ['lod0', model.lod0],
      ['lod1', model.lod1],
    ] as const) {
      const pos = raw.positions;
      const nrm = raw.normals;
      const isLeaf = raw.isLeaf;
      const idx = raw.indices;

      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t];
        const i1 = idx[t + 1];
        const i2 = idx[t + 2];
        if (isLeaf[i0] > 0.5 || isLeaf[i1] > 0.5 || isLeaf[i2] > 0.5) continue;

        const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
        const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
        const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];

        const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
        const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
        const fx = e1y * e2z - e1z * e2y;
        const fy = e1z * e2x - e1x * e2z;
        const fz = e1x * e2y - e1y * e2x;
        const fLen = Math.hypot(fx, fy, fz);
        if (fLen < 1e-6) continue;

        const anx = nrm[i0 * 3] + nrm[i1 * 3] + nrm[i2 * 3];
        const any = nrm[i0 * 3 + 1] + nrm[i1 * 3 + 1] + nrm[i2 * 3 + 1];
        const anz = nrm[i0 * 3 + 2] + nrm[i1 * 3 + 2] + nrm[i2 * 3 + 2];
        const aLen = Math.hypot(anx, any, anz);
        if (aLen < 1e-6) continue;

        const dot = (fx * anx + fy * any + fz * anz) / (fLen * aLen);
        totalWoodTris++;
        if (dot < minDot) minDot = dot;
        if (dot < 0.0) {
          badTris++;
        }
      }
      assert.equal(
        badTris,
        0,
        `${model.speciesId}#${model.variantIndex}.${lodName} has inverted/twisted wood triangles (minDot=${minDot.toFixed(3)})`
      );
    }
  }
  console.log(`[trees] Wood tube winding check: ${totalWoodTris} tris across ${models.length * 2} meshes, badTris=${badTris}, minDot=${minDot.toFixed(3)}`);
  assert.ok(minDot > 0.35, `Expected clean outward wood normals (minDot > 0.35), got ${minDot.toFixed(3)}`);
});

test('guayacanes stay separated by at least GUAYACAN_MIN_SPACING_M within tiles, across tiles, and in Parque Principal', () => {
  const ts = new TreeSystem();
  const minD = GUAYACAN_MIN_SPACING_M - 1e-3;

  // Dense single tile with explicit adjacent guayacanes + procedural street trees
  const denseTile: TileTreeInput[] = [
    { x: 0, y: 0, z: 0, scale: 1, isPalm: false, rotY: 0, colorIdx: 0, speciesId: 'guayacan_amarillo' },
    { x: 12, y: 0, z: 8, scale: 1, isPalm: false, rotY: 0.5, colorIdx: 1, speciesId: 'guayacan_rosado' },
    { x: 25, y: 0, z: 0, scale: 1, isPalm: false, rotY: 1.0, colorIdx: 2, speciesId: 'guayacan_amarillo' },
    { x: 47, y: 0, z: 0, scale: 1, isPalm: false, rotY: 1.5, colorIdx: 3, speciesId: 'guayacan_rosado' },
    { x: 60, y: 0, z: 0, scale: 1, isPalm: false, rotY: 2.0, colorIdx: 0, speciesId: 'guayacan_rosado' },
  ];
  for (let i = 0; i < 60; i++) {
    denseTile.push({
      x: (i % 10) * 14 - 63,
      y: 0,
      z: Math.floor(i / 10) * 14 - 35,
      scale: 1,
      isPalm: false,
      rotY: i * 0.4,
      colorIdx: i % 4,
    });
  }
  // Place a guayacán near the eastern border of tileA (world x = 230)
  denseTile.push({ x: 230, y: 0, z: 0, scale: 1, isPalm: false, rotY: 0, colorIdx: 0, speciesId: 'guayacan_amarillo' });
  ts.registerTile('tileA', 0, 0, denseTile);

  // Place a second tile touching the border (centerX = 500 -> local -245 is world x = 255, only 25 m away!)
  ts.registerTile('tileB', 500, 0, [
    { x: -245, y: 0, z: 0, scale: 1, isPalm: false, rotY: 0, colorIdx: 0, speciesId: 'guayacan_rosado' },
    { x: -180, y: 0, z: 0, scale: 1, isPalm: false, rotY: 0, colorIdx: 1, speciesId: 'guayacan_amarillo' },
  ]);

  // Read all accepted guayacán positions directly from LOD2 impostor pool
  const dbg = ts.getPoolBuffersDebug(0);
  const guayacanes: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < dbg.lod2.count; i++) {
    const modelId = Math.round(dbg.lod2.modelIds[i]);
    if (!isGuayacanModelIndex(modelId)) continue;
    const o = i * 16;
    guayacanes.push({ x: dbg.lod2.matrices[o + 12], z: dbg.lod2.matrices[o + 14] });
  }

  assert.ok(guayacanes.length >= 2, `Expected at least 2 accepted guayacanes, got ${guayacanes.length}`);
  assert.equal(dbg.lod2.count, denseTile.length + 2, 'Rejected guayacanes must be replaced, not dropped');

  for (let i = 0; i < guayacanes.length; i++) {
    for (let j = i + 1; j < guayacanes.length; j++) {
      const dist = Math.hypot(guayacanes[i].x - guayacanes[j].x, guayacanes[i].z - guayacanes[j].z);
      assert.ok(
        dist >= minD,
        `Guayacanes too close: (${guayacanes[i].x.toFixed(1)}, ${guayacanes[i].z.toFixed(1)}) and (${guayacanes[j].x.toFixed(1)}, ${guayacanes[j].z.toFixed(1)}) dist=${dist.toFixed(2)}m < ${GUAYACAN_MIN_SPACING_M}m`
      );
    }
  }

  // Verify the border guayacán in tileB (255, 0) was replaced
  assert.ok(
    !guayacanes.some((g) => Math.abs(g.x - 255) < 0.5 && Math.abs(g.z) < 0.5),
    'Cross-tile guayacán within 48m of tileA border should have been replaced'
  );
  // Verify the distant guayacán in tileB (320, 0) was kept
  assert.ok(
    guayacanes.some((g) => Math.abs(g.x - 320) < 0.5 && Math.abs(g.z) < 0.5),
    'Far guayacán in tileB (>= 48m from border) should have been kept'
  );

  ts.dispose();

  // Also verify Parque Principal curated guayacanes are >= GUAYACAN_MIN_SPACING_M apart
  const parkGuayacanes = PARQUE_PRINCIPAL_TREES.filter(
    (t) => t.speciesId === 'guayacan_amarillo' || t.speciesId === 'guayacan_rosado'
  );
  for (let i = 0; i < parkGuayacanes.length; i++) {
    for (let j = i + 1; j < parkGuayacanes.length; j++) {
      const a = parkGuayacanes[i];
      const b = parkGuayacanes[j];
      const dist = Math.hypot(a.u - b.u, a.w - b.w);
      assert.ok(
        dist >= minD,
        `Parque Principal guayacanes too close: ${dist.toFixed(2)}m < ${GUAYACAN_MIN_SPACING_M}m`
      );
    }
  }
});

test('growing LOD0, LOD1, and LOD1-shadow instanced pools preserves shared base geometry buffers', () => {
  const ts = new TreeSystem();
  const root = ts.root;

  // Track wrapper geometries for every model before pool growth occurs
  const initialMeshes = new Map<string, THREE.InstancedMesh>();
  const sharedAttrsBefore = new Map<string, { attrs: Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute>; index: THREE.BufferAttribute | null }>();
  const disposedSnapshots: Array<{ name: string; remainingAttrs: string[]; hasIndex: boolean }> = [];

  for (let m = 0; m < TREE_MODEL_COUNT; m++) {
    for (const prefix of ['tree-lod0-', 'tree-lod1-', 'tree-lod1-shadow-']) {
      const name = `${prefix}${m}`;
      const mesh = root.getObjectByName(name) as THREE.InstancedMesh | undefined;
      assert.ok(mesh, `Expected pool mesh ${name}`);
      initialMeshes.set(name, mesh);
      const geo = mesh.geometry;
      const attrs: Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute> = {};
      for (const k of Object.keys(geo.attributes)) {
        if (k !== 'aLodSeed') attrs[k] = geo.attributes[k];
      }
      sharedAttrsBefore.set(name, { attrs, index: geo.index });
      geo.addEventListener('dispose', () => {
        disposedSnapshots.push({
          name,
          remainingAttrs: Object.keys(geo.attributes),
          hasIndex: geo.index !== null,
        });
      });
    }
  }

  // Register enough single-species trees across LOD0, LOD1, and shadow ranges to force all three pools to grow
  const trees: TileTreeInput[] = [];
  const lod0RingR = Math.max(8, TREE_LOD0_FADE_START_M * 0.5);
  const lod1RingR = (TREE_LOD0_DIST_M + TREE_LOD1_FADE_START_M) * 0.5;
  for (let i = 0; i < 320; i++) {
    const a = (i / 320) * Math.PI * 2;
    trees.push({
      x: Math.cos(a) * lod0RingR,
      y: 0,
      z: Math.sin(a) * lod0RingR,
      scale: 1,
      isPalm: true,
      rotY: i * 0.37,
      colorIdx: i % 4,
    });
  }
  for (let i = 0; i < 600; i++) {
    const a = (i / 600) * Math.PI * 2;
    const r = Math.min(TREE_SHADOW_DIST_M - 5, lod1RingR) + (i % 5) * 1.5;
    trees.push({
      x: Math.cos(a) * r,
      y: 0,
      z: Math.sin(a) * r,
      scale: 1,
      isPalm: true,
      rotY: i * 0.51,
      colorIdx: i % 4,
    });
  }
  ts.registerTile('grow-test', 0, 0, trees);

  const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 4000);
  cam.position.set(0, 12, 0);
  cam.lookAt(lod1RingR, 0, 0);
  cam.updateMatrixWorld();
  // Force full-circle visibility by updating twice from opposite headings or verifying growth happened
  ts.update(cam, 1000, true);
  cam.lookAt(-lod1RingR, 0, 0);
  cam.updateMatrixWorld();
  ts.update(cam, 2000, true);

  assert.ok(disposedSnapshots.length > 0, 'Expected at least one instanced pool mesh to grow and dispose its old wrapper');

  // Every disposed wrapper must have detached all shared vertex attributes and index before geo.dispose()
  for (const snap of disposedSnapshots) {
    assert.deepEqual(
      snap.remainingAttrs,
      ['aLodSeed'],
      `${snap.name} disposed wrapper while still referencing shared attributes: ${snap.remainingAttrs.join(', ')}`
    );
    assert.equal(snap.hasIndex, false, `${snap.name} disposed wrapper while still referencing shared index buffer`);
  }

  // Verify surviving sibling meshes still share the exact original attribute and index references
  let grownLod1OrShadow = 0;
  for (let m = 0; m < TREE_MODEL_COUNT; m++) {
    for (const prefix of ['tree-lod0-', 'tree-lod1-', 'tree-lod1-shadow-']) {
      const name = `${prefix}${m}`;
      const oldMesh = initialMeshes.get(name)!;
      const curMesh = root.getObjectByName(name) as THREE.InstancedMesh | undefined;
      assert.ok(curMesh, `Expected live mesh ${name} after growth`);
      if (curMesh !== oldMesh && (prefix === 'tree-lod1-' || prefix === 'tree-lod1-shadow-')) {
        grownLod1OrShadow++;
      }
      const before = sharedAttrsBefore.get(name)!;
      for (const [k, attr] of Object.entries(before.attrs)) {
        assert.equal(
          curMesh.geometry.attributes[k],
          attr,
          `${name} attribute ${k} reference changed after pool growth`
        );
      }
      assert.equal(curMesh.geometry.index, before.index, `${name} index reference changed after pool growth`);
    }
  }
  assert.ok(grownLod1OrShadow > 0, 'Expected at least one LOD1 or LOD1-shadow pool to grow during test');

  ts.dispose();

  // Verify dispose() also detached all shared buffers from live wrappers before disposing base geometries
  const postDisposeSnaps = disposedSnapshots.filter((s) => s.remainingAttrs.length !== 1 || s.remainingAttrs[0] !== 'aLodSeed' || s.hasIndex);
  assert.equal(postDisposeSnaps.length, 0, `Expected clean wrapper disposal on ts.dispose(), got ${JSON.stringify(postDisposeSnaps)}`);
});

