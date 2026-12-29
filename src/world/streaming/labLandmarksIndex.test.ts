import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  buildLandmarksIndex,
  classifyLandmarkGroup,
  filterLandmarks,
} from './labLandmarksIndex';
import { decodeCompactPlacesCatalog, type LocalMapSearchItem } from './labLocalMap';

function makeItem(partial: Partial<LocalMapSearchItem>): LocalMapSearchItem {
  return {
    id: partial.id ?? 'id',
    osmId: partial.osmId ?? 1,
    tileKey: partial.tileKey ?? '24_28',
    name: partial.name ?? 'Lugar',
    kind: partial.kind ?? 'building',
    typeLabel: partial.typeLabel ?? 'Edificación (ladrillo)',
    accentColor: partial.accentColor ?? '#38bdf8',
    categoryId: partial.categoryId ?? null,
    wx: partial.wx ?? 0,
    wz: partial.wz ?? 0,
    floors: partial.floors,
    heightM: partial.heightM,
    heightSource: partial.heightSource,
    subtitle: partial.subtitle ?? '',
  };
}

test('classifyLandmarkGroup routes churches, malls, parks, buildings, stadiums, and courts cleanly', () => {
  assert.equal(
    classifyLandmarkGroup(
      makeItem({ name: 'Basílica Metropolitana de Medellín', typeLabel: 'Iglesia / templo', kind: 'building' })
    ),
    'churches'
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Centro Comercial Santafé', typeLabel: 'Centro comercial', kind: 'building' })),
    'malls'
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Cerro el Volador', typeLabel: 'Parque / zona verde', kind: 'park' })),
    'parks'
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Edificio Coltejer', typeLabel: 'Edificio moderno', heightM: 88.5 })),
    'buildings'
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Estadio Atanasio Girardot', typeLabel: 'Estadio', kind: 'poi' })),
    'stadiums'
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Cancha Fundadores UPB', typeLabel: 'Cancha / espacio deportivo', kind: 'pitch' })),
    'courts'
  );

  // Noise filtered out
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Empanadas la catedral', typeLabel: 'Restaurante', kind: 'poi' })),
    null
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'La Catedral', typeLabel: 'Ruins', kind: 'poi' })),
    null
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Iglesia Cristiana', typeLabel: 'Templo / iglesia', kind: 'poi' })),
    null
  );
  assert.equal(
    classifyLandmarkGroup(makeItem({ name: 'Brisas del estadio torre 2', typeLabel: 'Edificación (ladrillo)', heightM: 17.5 })),
    null
  );
});

test('buildLandmarksIndex deduplicates nearby duplicate POI/building and multi-tile parks', () => {
  const idx = buildLandmarksIndex([
    makeItem({ osmId: 1, name: 'Santuario Maria Auxiliadora', typeLabel: 'Templo / iglesia', kind: 'poi', wx: 100, wz: 100 }),
    makeItem({ osmId: 2, name: 'Santuario de María Auxiliadora', typeLabel: 'Iglesia / templo', kind: 'building', heightM: 10, floors: 3, wx: 120, wz: 110 }),
    makeItem({ osmId: 3, name: 'Cerro el Volador', typeLabel: 'Parque / zona verde', kind: 'park', tileKey: '20_23', wx: 0, wz: 0 }),
    makeItem({ osmId: 4, name: 'Cerro el Volador', typeLabel: 'Parque / zona verde', kind: 'park', tileKey: '21_24', wx: 600, wz: 500 }),
  ]);

  assert.equal(idx.counts.churches, 1);
  assert.equal(idx.byGroup.churches[0].heightM, 10);
  assert.equal(idx.counts.parks, 1);

  const filtered = filterLandmarks(idx, 'churches', 'maria auxiliadora');
  assert.equal(filtered.length, 1);
  assert.equal(filterLandmarks(idx, 'malls', '').length, 0);
});

test('bundled public/maps/aburra/places_catalog.json.gz produces rich indexed landmarks across all 6 groups', () => {
  const raw = JSON.parse(
    zlib.gunzipSync(fs.readFileSync('public/maps/aburra/places_catalog.json.gz')).toString('utf8')
  );
  const items = decodeCompactPlacesCatalog(raw);
  const idx = buildLandmarksIndex(items);

  assert.ok(idx.counts.churches >= 300, `churches=${idx.counts.churches}`);
  assert.ok(idx.counts.malls >= 80, `malls=${idx.counts.malls}`);
  assert.ok(idx.counts.parks >= 250, `parks=${idx.counts.parks}`);
  assert.ok(idx.counts.buildings >= 400, `buildings=${idx.counts.buildings}`);
  assert.ok(idx.counts.stadiums >= 30, `stadiums=${idx.counts.stadiums}`);
  assert.ok(idx.counts.courts >= 150, `courts=${idx.counts.courts}`);

  assert.ok(filterLandmarks(idx, 'churches', 'basilica metropolitana').length >= 1);
  assert.ok(filterLandmarks(idx, 'stadiums', 'atanasio').length >= 1);
  assert.ok(filterLandmarks(idx, 'buildings', 'coltejer').length >= 1);
  assert.ok(filterLandmarks(idx, 'malls', 'santafe').length >= 1);
});
