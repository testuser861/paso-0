import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TriangleMeshSpatialIndex,
  computeChassisSmoothnessIssue,
  dedupeHallazgos,
  detectBacheEscalon,
  detectCurvasGlitcheadas,
  gradeLimitsForRoadClass,
  type Hallazgo,
} from './detectores';

test('TriangleMeshSpatialIndex samples closest upward triangle across stacked levels', () => {
  const pos = new Float32Array([
    // Lower slab at y = 10
    -5, 10, -5, -5, 10, 5, 5, 10, 5,
    -5, 10, -5, 5, 10, 5, 5, 10, -5,
    // Upper slab at y = 17
    -5, 17, -5, -5, 17, 5, 5, 17, 5,
    -5, 17, -5, 5, 17, 5, 5, 17, -5,
    // Vertical wall (must be ignored by minNormalY = 0.45)
    0, 10, -5, 0, 17, -5, 0, 17, 5,
  ]);
  const idx = new TriangleMeshSpatialIndex(pos, 10, 0.45);
  const hit = { hit: false, y: 0, nx: 0, ny: 1, nz: 0 };

  assert.equal(idx.sampleClosestInPlace(0, 0, 10.2, 2, 2, hit), true);
  assert.ok(Math.abs(hit.y - 10) < 1e-4);

  assert.equal(idx.sampleClosestInPlace(0, 0, 16.8, 2, 2, hit), true);
  assert.ok(Math.abs(hit.y - 17) < 1e-4);

  assert.equal(idx.sampleClosestInPlace(20, 20, 10, 2, 2, hit), false);
});

test('detectCurvasGlitcheadas flags acute kinks and self-intersections while ignoring gentle curves', () => {
  const clean = [0, 0, 0, 10, 0, 0, 20, 0, 1.5, 30, 0, 4];
  assert.equal(detectCurvasGlitcheadas(clean, 1).length, 0);

  const acute = [0, 0, 0, 5, 0, 0, 1, 0, 0.5];
  const acuteIssues = detectCurvasGlitcheadas(acute, 1);
  assert.ok(acuteIssues.some((i) => i.severidad === 'critica' && i.medida > 120));

  const bowtie = [0, 0, 0, 10, 0, 10, 10, 0, 0, 0, 0, 10];
  const selfIssues = detectCurvasGlitcheadas(bowtie, 2);
  assert.ok(selfIssues.some((i) => i.unidad === 'cruce' && i.severidad === 'critica'));
});

test('detectBacheEscalon catches steps and ignores smooth constant grade', () => {
  assert.equal(detectBacheEscalon([10.0, 10.05, 10.1], 0.5), null);
  const bump = detectBacheEscalon([10.0, 10.42, 10.02], 0.5);
  assert.ok(bump !== null);
  assert.equal(bump.severidad, 'critica');
});

test('computeChassisSmoothnessIssue stays silent on smooth driving and flags harsh jolts', () => {
  assert.equal(computeChassisSmoothnessIssue(10, 10.02, 10.04, 0.02, 0.02, 0.01, 0.5, 14), null);
  const jolt = computeChassisSmoothnessIssue(10, 10.0, 10.22, 0.0, 0.25, 0.05, 0.5, 16);
  assert.ok(jolt !== null);
  assert.equal(jolt.severidad, 'critica');
});

test('gradeLimitsForRoadClass tightens limits for higher-hierarchy roads', () => {
  const auto = gradeLimitsForRoadClass(0);
  const local = gradeLimitsForRoadClass(3);
  assert.ok(auto.critica < local.critica);
});

test('dedupeHallazgos clusters duplicates within 6 m keeping highest severity', () => {
  const raw: Hallazgo[] = [
    { categoria: 'bache_escalon', severidad: 'media', tile: '1_1', x: 0, z: 0, y: 10, osmId: 1, medida: 0.15, unidad: 'm', contexto: 'a' },
    { categoria: 'bache_escalon', severidad: 'critica', tile: '1_1', x: 3, z: 2, y: 10, osmId: 1, medida: 0.45, unidad: 'm', contexto: 'b' },
    { categoria: 'bache_escalon', severidad: 'alta', tile: '1_1', x: 12, z: 0, y: 10, osmId: 1, medida: 0.25, unidad: 'm', contexto: 'c' },
    { categoria: 'acera_invasiva', severidad: 'media', tile: '1_1', x: 1, z: 1, y: 10, osmId: 1, medida: 0.1, unidad: 'm', contexto: 'd' },
  ];
  const kept = dedupeHallazgos(raw, 6);
  assert.equal(kept.length, 3);
  assert.equal(kept[0].severidad, 'critica');
  assert.equal(kept[0].contexto, 'b');
});
