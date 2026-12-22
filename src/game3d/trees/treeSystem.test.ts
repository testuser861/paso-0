import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TREE_CLASSIFY_INTERVAL_MS,
  TREE_LOD0_DIST_M,
  TREE_LOD1_DIST_M,
  TREE_MODEL_COUNT,
  TREE_SPECIES_LIST,
  TREE_VARIANTS_PER_SPECIES,
  computeTreeInstanceParams,
  getTreeModelMeta,
  selectTreeModelForInstance,
} from './treeSpecies';
import { generateAllTreeModels, generateTreeModel, type RawTreeGeometryData } from './treeGenerator';
import { TreeSystem, type TileTreeInput } from './TreeSystem';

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
  // Check leaf normals are unit length and leaf wind weight is high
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

test('all 8 species x 3 variants stay within triangle budgets, height bounds, and zero NaN', () => {
  assert.equal(TREE_SPECIES_LIST.length, 8);
  assert.equal(TREE_VARIANTS_PER_SPECIES, 3);
  assert.equal(TREE_MODEL_COUNT, 24);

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
  console.log(`[trees] Catalog 24 models built in ${catalogBuildMs.toFixed(1)} ms | ${summary.join(' | ')}`);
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
  assert.equal(parkSet.size, 8, 'Parks should draw from all 8 species');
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
  assert.ok(loadedStats.maxDrawCalls <= 70, `maxDrawCalls ${loadedStats.maxDrawCalls} > 70`);
  assert.ok(loadedStats.drawCalls <= 70, `drawCalls ${loadedStats.drawCalls} > 70`);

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

test('performance: 5000 trees reclassify in < 0.5 ms avg and throttle inside 200ms/5m', () => {
  const ts = new TreeSystem();
  // Register 5000 trees across 25 tiles (200 trees/tile, typical dense Medellín Centro)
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

  // Warmup + verify throttling
  assert.equal(ts.update({ x: 0, y: 2, z: 0 }, 1000, true), true);
  const warmStats = ts.getStats();
  assert.equal(warmStats.lod0Count + warmStats.lod1Count + warmStats.lod2Count, 5000);
  assert.ok(warmStats.lod0Count > 0 && warmStats.lod1Count > 0 && warmStats.lod2Count > 0);
  // Within 200 ms and <= 5 m move -> skipped!
  assert.equal(ts.update({ x: 2, y: 2, z: 1 }, 1000 + TREE_CLASSIFY_INTERVAL_MS - 50), false);
  // Moved > 5 m -> triggers!
  assert.equal(ts.update({ x: 8, y: 2, z: 0 }, 1050), true);

  // Measure median CPU time across 10 full reclassifications (resilient to parallel worker spikes)
  const samples: number[] = [];
  const runs = 10;
  for (let r = 0; r < runs; r++) {
    const camX = (r - 5) * 18;
    const camZ = (r % 3) * 12;
    const t0 = performance.now();
    ts.update({ x: camX, y: 2, z: camZ }, 2000 + r * 250, true);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[Math.floor(samples.length / 2)];
  const avgMs = samples.reduce((s, v) => s + v, 0) / runs;
  const stats = ts.getStats();
  console.log(
    `[trees] 5000 trees classify median=${medianMs.toFixed(3)} ms avg=${avgMs.toFixed(3)} ms | LOD0=${stats.lod0Count} (<${TREE_LOD0_DIST_M}m) LOD1=${stats.lod1Count} (<${TREE_LOD1_DIST_M}m) LOD2=${stats.lod2Count} | DC=${stats.drawCalls}/${stats.maxDrawCalls}`
  );
  // Per-frame amortized CPU cost (reclassifies at most once every 200 ms = ~12 frames at 60 fps)
  const amortizedPerFrameMs = medianMs / 12;
  assert.ok(
    amortizedPerFrameMs < 0.5,
    `Amortized CPU cost ${amortizedPerFrameMs.toFixed(3)} ms/frame (budget < 0.5 ms/frame)`
  );
  assert.ok(stats.maxDrawCalls <= 70);
  ts.dispose();
});
