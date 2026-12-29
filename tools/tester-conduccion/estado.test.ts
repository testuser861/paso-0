import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyLoteResultToLotesFile,
  buildCoberturaFromLotesAndReports,
  findNextPendingLote,
  updateEstadoMarkdown,
  type LoteReportPayload,
  type LotesFile,
} from './estado';

function makeFixtureLotes(): LotesFile {
  return {
    version: 1,
    total_tiles: 4,
    total_lotes: 2,
    lotes: [
      { id: 'L01', region: 'centro', nombre: 'Centro', prioridad: 'alta', estado: 'escaneado', tiles: ['1_1', '1_2'] },
      { id: 'L02', region: 'sur', nombre: 'Sur', prioridad: 'alta', estado: 'pendiente', tiles: ['2_1', '2_2'] },
    ],
  };
}

function makeFixtureReport(lote: string): LoteReportPayload {
  return {
    lote,
    experimental: true,
    version_generador: 96,
    fecha: '2026-12-29T05:00:00.000Z',
    tiles_escaneados: 2,
    duracion_s: 3.1,
    peaton_chequeado: true,
    totales: {
      deduplicados: 5,
      guardados: 1,
      criticas: 2,
      altas: 2,
      medias: 1,
      por_categoria: { peaton_traspaso: 3, acera_colision_desfase: 2 },
    },
    por_tile: [
      { tile: '2_1', criticas: 1, altas: 1, medias: 0, total: 2 },
      { tile: '2_2', criticas: 1, altas: 1, medias: 1, total: 3 },
    ],
    hallazgos: [
      {
        categoria: 'peaton_traspaso',
        severidad: 'critica',
        tile: '2_1',
        x: 10,
        z: 5,
        y: 100,
        osmId: 123,
        medida: 0.8,
        unidad: 'm',
        contexto: 'sin colisión',
      },
    ],
  };
}

test('findNextPendingLote returns first pendiente lote or null when complete', () => {
  const lotes = makeFixtureLotes();
  assert.equal(findNextPendingLote(lotes)?.id, 'L02');

  const updated = applyLoteResultToLotesFile(lotes, 'L02', makeFixtureReport('L02'));
  assert.equal(findNextPendingLote(updated), null);
});

test('buildCoberturaFromLotesAndReports merges lote-level and per-tile stats cleanly', () => {
  const lotes = applyLoteResultToLotesFile(makeFixtureLotes(), 'L02', makeFixtureReport('L02'));
  const cob = buildCoberturaFromLotesAndReports(lotes, { L02: makeFixtureReport('L02') }, '2026-12-29T05:00:00.000Z');
  assert.equal(cob.completado, true);
  assert.equal(cob.siguiente_lote, null);
  assert.equal(cob.tiles_escaneados, 4);
  assert.equal(cob.lotes_escaneados, 2);
  assert.equal(cob.tiles['1_1'].estado, 'escaneado');
  assert.equal(cob.tiles['1_1'].total, null);
  assert.equal(cob.tiles['2_1'].total, 2);
  assert.equal(cob.tiles['2_1'].peaton, true);
});

test('updateEstadoMarkdown updates summary, progress table, and category totals while preserving protocol and notes', () => {
  const lotes = applyLoteResultToLotesFile(makeFixtureLotes(), 'L02', makeFixtureReport('L02'));
  const reports = { L02: makeFixtureReport('L02') };
  const cob = buildCoberturaFromLotesAndReports(lotes, reports, '2026-12-29T05:00:00.000Z');
  const md = [
    '# Estado',
    'Mapa de lotes: lotes.json',
    '## Protocolo automático al recibir "testea conducción"',
    'Mantener intacto.',
    '## Progreso por lote',
    'old table',
    '## Top problemas por categoría',
    'old top',
    '## Notas de infraestructura',
    'Conservar notas.',
  ].join('\n');
  const nextMd = updateEstadoMarkdown(md, cob, reports);
  assert.ok(nextMd.includes('**2 / 2 lotes**'));
  assert.ok(nextMd.includes('Mantener intacto.'));
  assert.ok(nextMd.includes('Conservar notas.'));
  assert.ok(nextMd.includes('escaneado (gen 96 + peatón)'));
  assert.ok(nextMd.includes('| peaton_traspaso | 3 | 1 |'));
});
