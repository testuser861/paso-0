import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { InvariantId } from '../../src/world/streaming/redVialAudit';
import {
  compararContraBase,
  formatearComparacion,
  type BaseAuditoria,
  type MetricId,
  type ToleranciasComparacionFile,
} from './comparar';

const TOLERANCIAS_PATH = path.resolve(process.cwd(), 'tools/red-vial/tolerancias-comparacion.json');

function loadTolerancias(): ToleranciasComparacionFile {
  return JSON.parse(fs.readFileSync(TOLERANCIAS_PATH, 'utf8')) as ToleranciasComparacionFile;
}

function makeSyntheticBase(overrides?: {
  inv?: Partial<Record<InvariantId, number>>;
  puentes?: number;
  porTile?: BaseAuditoria['por_tile'];
  peorPunto?: BaseAuditoria['peor_punto_por_tile'];
}): BaseAuditoria {
  const defaults: Record<InvariantId, { valor: number; unidad: string }> = {
    I1: { valor: 0, unidad: 'pts > 1 cm' },
    I2: { valor: 1000, unidad: 'muestras' },
    I3: { valor: 100, unidad: 'm²' },
    I4: { valor: 200, unidad: 'm²' },
    I5: { valor: 500, unidad: 'violaciones' },
    I6: { valor: 90, unidad: '%' },
    I7: { valor: 2, unidad: 'violaciones' },
    I8: { valor: 1, unidad: 'violaciones' },
    I9: { valor: 100, unidad: 'aristas' },
    I10: { valor: 1, unidad: 'violaciones' },
    I11: { valor: 0, unidad: 'violaciones' },
    I12: { valor: 50, unidad: 'm²' },
    I13: { valor: 400, unidad: 'violaciones' },
    I14: { valor: 100, unidad: 'violaciones' },
    I15: { valor: 99.5, unidad: '%' },
    I16: { valor: -50, unidad: '%' },
  };
  const invariantes = {} as BaseAuditoria['invariantes'];
  for (const id of Object.keys(defaults) as InvariantId[]) {
    invariantes[id] = {
      valor: overrides?.inv?.[id] ?? defaults[id].valor,
      unidad: defaults[id].unidad,
      detalle: {},
    };
  }
  return {
    version_generador: 41,
    fecha: '2026-12-25',
    modo: 'muestra',
    modo_vias: 'clasico',
    experimental: true,
    tiles_auditados: 6,
    invariantes,
    puentes_imposibles: {
      valor: overrides?.puentes ?? 1,
      unidad: 'puentes',
      detalle: { grupos: ['bg_1'] },
    },
    por_tile: overrides?.porTile ?? {
      '9_63': { I7: 1, I14: 20, I6: 90, puentes_imposibles: 0 },
      '9_65': { I7: 1, I14: 20, I6: 90, puentes_imposibles: 1 },
      '10_60': { I7: 0, I14: 20, I6: 90, puentes_imposibles: 0 },
      '10_61': { I7: 0, I14: 20, I6: 90, puentes_imposibles: 0 },
      '10_62': { I7: 0, I14: 10, I6: 90, puentes_imposibles: 0 },
      '10_63': { I7: 0, I14: 10, I6: 90, puentes_imposibles: 0 },
    },
    peor_punto_por_tile: overrides?.peorPunto ?? {
      '9_65': {
        I7: { x: 12.5, z: -44.2, valor: 3.1 },
        puentes_imposibles: { x: -120.4, z: 88.9 },
      },
    },
  };
}

describe('tools/red-vial/comparar — comparación contra línea base', () => {
  it('devuelve SIN REGRESIONES y código 0 cuando todo es igual o mejora dentro de tolerancia', () => {
    const tol = loadTolerancias();
    const base = makeSyntheticBase();
    const actual = makeSyntheticBase({
      inv: {
        I2: 990, // mejor (-1%)
        I14: 101, // +1.0% exacto => dentro de tolerancia (IGUAL)
        I6: 89.2, // -0.89% => dentro de tolerancia (IGUAL)
        I16: -55, // más negativo => MEJOR
      },
      porTile: {
        ...base.por_tile,
        '9_63': { I7: 1, I14: 21, I6: 89.2, puentes_imposibles: 0 },
      },
    });

    const comp = compararContraBase(actual, base, tol);
    assert.equal(comp.exitCode, 0);
    assert.equal(comp.veredicto, 'SIN REGRESIONES');
    assert.equal(comp.metricas.find((m) => m.id === 'I2')?.estado, 'MEJOR');
    assert.equal(comp.metricas.find((m) => m.id === 'I14')?.estado, 'IGUAL');
    assert.equal(comp.metricas.find((m) => m.id === 'I6')?.estado, 'IGUAL');
    assert.equal(comp.metricas.find((m) => m.id === 'I16')?.estado, 'MEJOR');
  });

  it('detecta regresión en conteo pequeño (I7, puentes_imposibles), caída en I6 y aumento >1% en I14 con top 5 tiles y código 1', () => {
    const tol = loadTolerancias();
    const base = makeSyntheticBase();
    const actual = makeSyntheticBase({
      inv: {
        I6: 88.0, // -2.22% => PEOR
        I7: 3, // +1 en conteo pequeño => PEOR
        I14: 121, // +21% => PEOR
        I16: -48, // menos negativo (-50 -> -48, +4%) => PEOR
      },
      puentes: 2, // +1 => PEOR
      porTile: {
        '9_63': { I7: 1, I14: 21, I6: 90, puentes_imposibles: 0 }, // I14 +1
        '9_65': { I7: 2, I14: 26, I6: 84, puentes_imposibles: 1 }, // I7 +1, I14 +6, I6 -6
        '10_60': { I7: 0, I14: 25, I6: 89, puentes_imposibles: 0 }, // I14 +5
        '10_61': { I7: 0, I14: 24, I6: 88, puentes_imposibles: 1 }, // I14 +4, puentes +1
        '10_62': { I7: 0, I14: 13, I6: 87, puentes_imposibles: 0 }, // I14 +3
        '10_63': { I7: 0, I14: 12, I6: 90, puentes_imposibles: 0 }, // I14 +2
      },
      peorPunto: {
        '9_65': {
          I7: { x: 45.25, z: -18.75, valor: 2.8 },
          I14: { x: 10, z: 20, valor: 0.002 },
          I6: { x: 5, z: -7, valor: 0.41 },
        },
        '10_61': {
          puentes_imposibles: { x: -30.5, z: 77.2 },
        },
      },
    });

    const comp = compararContraBase(actual, base, tol);
    assert.equal(comp.exitCode, 1);
    assert.deepEqual(comp.regresiones, ['I6', 'I7', 'I14', 'I16', 'puentes_imposibles']);
    assert.equal(comp.veredicto, 'REGRESIONES EN: I6, I7, I14, I16, puentes imposibles');

    const i7 = comp.metricas.find((m) => m.id === 'I7')!;
    assert.equal(i7.peoresTiles[0].tile, '9_65');
    assert.equal(i7.peoresTiles[0].antes, 1);
    assert.equal(i7.peoresTiles[0].ahora, 2);
    assert.deepEqual(i7.peoresTiles[0].coord, { x: 45.25, z: -18.75, valor: 2.8 });

    const i14 = comp.metricas.find((m) => m.id === 'I14')!;
    assert.equal(i14.peoresTiles.length, 5);
    assert.deepEqual(
      i14.peoresTiles.map((t) => t.tile),
      ['9_65', '10_60', '10_61', '10_62', '10_63']
    );

    const pimp = comp.metricas.find((m) => m.id === 'puentes_imposibles')!;
    assert.equal(pimp.peoresTiles[0].tile, '10_61');
    assert.deepEqual(pimp.peoresTiles[0].coord, { x: -30.5, z: 77.2 });

    const text = formatearComparacion(comp);
    assert.match(text, /tile 9_65\s*: 1 → 2 \(45\.3, -18\.8\)/);
    assert.match(text, /tile 10_61\s*: 0 → 1 \(-30\.5, 77\.2\)/);
    assert.match(text, /REGRESIONES EN: I6, I7, I14, I16, puentes imposibles/);
  });

  it('respeta el filtro --solo y devuelve código de salida 1 desde proceso CLI al detectar regresión', () => {
    const tol = loadTolerancias();
    const base = makeSyntheticBase();
    const actual = makeSyntheticBase({
      inv: { I7: 5, I14: 100 },
      porTile: { ...base.por_tile, '10_62': { I7: 5, I14: 10, I6: 90, puentes_imposibles: 0 } },
      peorPunto: { '10_62': { I7: { x: 1.5, z: 2.5, valor: 1.2 } } },
    });

    const soloI14 = compararContraBase(actual, base, tol, new Set<MetricId>(['I14']));
    assert.equal(soloI14.exitCode, 0);
    assert.equal(soloI14.veredicto, 'SIN REGRESIONES');

    // Run real child process to verify exit code 1 and formatted output
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aburra-comparar-test-'));
    try {
      const baseFile = path.join(tmpDir, 'base.json');
      const actualFile = path.join(tmpDir, 'actual.json');
      fs.writeFileSync(baseFile, JSON.stringify(base), 'utf8');
      fs.writeFileSync(actualFile, JSON.stringify(actual), 'utf8');
      const script = [
        "import fs from 'node:fs';",
        "import { compararContraBase, formatearComparacion } from './tools/red-vial/comparar';",
        `const base = JSON.parse(fs.readFileSync(${JSON.stringify(baseFile)}, 'utf8'));`,
        `const actual = JSON.parse(fs.readFileSync(${JSON.stringify(actualFile)}, 'utf8'));`,
        `const tol = JSON.parse(fs.readFileSync(${JSON.stringify(TOLERANCIAS_PATH)}, 'utf8'));`,
        "const comp = compararContraBase(actual, base, tol, new Set(['I7']));",
        'console.log(formatearComparacion(comp));',
        'process.exit(comp.exitCode);',
      ].join('\n');
      const proc = spawnSync('npx', ['tsx', '-e', script], { encoding: 'utf8' });
      assert.equal(proc.status, 1, `Esperado código de salida 1, recibido ${proc.status}\n${proc.stderr}`);
      assert.match(proc.stdout, /I7\s+\|.*PEOR/);
      assert.match(proc.stdout, /tile 10_62\s*: 0 → 5 \(1\.5, 2\.5\)/);
      assert.match(proc.stdout, /REGRESIONES EN: I7/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
