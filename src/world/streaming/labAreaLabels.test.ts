import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLabAreaIndex,
  findHoveredLabArea,
  pointInPolygonXZ,
} from './labAreaLabels';
import type { TileData } from './types';

function makeTile(partial: Partial<TileData>): TileData {
  return {
    id: partial.id ?? '9_63',
    ix: partial.ix ?? 9,
    iz: partial.iz ?? 63,
    centerX: partial.centerX ?? 0,
    centerZ: partial.centerZ ?? 0,
    region: partial.region ?? 'Caldas',
    renderRoads: partial.renderRoads ?? [],
    graphEdges: partial.graphEdges ?? [],
    buildings: partial.buildings ?? [],
    water: partial.water ?? [],
    green: partial.green ?? [],
    rail: partial.rail ?? [],
    pois: partial.pois ?? [],
    plazas: partial.plazas ?? [],
    boundaryGrid: partial.boundaryGrid ?? {
      cellSizeM: 100,
      cols: 1,
      rows: 1,
      municipalityIds: [0],
      barrioIds: [0],
    },
  };
}

test('pointInPolygonXZ detects interior and exterior coordinates accurately', () => {
  const square = new Float32Array([-10, -10, 10, -10, 10, 10, -10, 10]);
  assert.equal(pointInPolygonXZ(0, 0, square), true);
  assert.equal(pointInPolygonXZ(9.9, -9.9, square), true);
  assert.equal(pointInPolygonXZ(10.5, 0, square), false);
  assert.equal(pointInPolygonXZ(-20, 0, square), false);
});

test('named building takes priority over enclosing park and nearby POI', () => {
  const tile = makeTile({
    centerX: 100,
    centerZ: 200,
    buildings: [
      {
        osmId: 101,
        styleCode: 3,
        floors: 2,
        heightDm: 140,
        baseYdm: 500,
        name: 'Catedral Nuestra Señora',
        // Local dm around center (100,200) -> [-20m..20m]
        polyDm: [-200, -200, 200, -200, 200, 200, -200, 200],
      },
    ],
    green: [
      {
        osmId: 202,
        kind: 0,
        name: 'Parque Principal',
        ptsDm: [-500, -500, 500, -500, 500, 500, -500, 500],
      },
    ],
    pois: [
      {
        osmId: 303,
        name: 'Droguería Central',
        category: 'pharmacy',
        xDm: 50,
        zDm: 0,
        yDm: 500,
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '9_63', tile }]);
  const hit = findHoveredLabArea(100, 200, index);
  assert.ok(hit);
  assert.equal(hit.title, 'Catedral Nuestra Señora');
  assert.equal(hit.kind, 'building');
  assert.equal(hit.isUnnamed, false);
  assert.equal(hit.nearbyPois.length, 1);
  assert.equal(hit.nearbyPois[0].name, 'Droguería Central');
});

test('unnamed building surfaces nearby POI inside footprint and keeps building outline', () => {
  const tile = makeTile({
    buildings: [
      {
        osmId: 11,
        styleCode: 0,
        floors: 3,
        heightDm: 95,
        baseYdm: 100,
        name: '',
        polyDm: [-150, -150, 150, -150, 150, 150, -150, 150],
      },
    ],
    pois: [
      {
        osmId: 22,
        name: 'Banco Agrario',
        category: 'bank',
        xDm: 20,
        zDm: 10,
        yDm: 100,
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '9_63', tile }]);
  const hit = findHoveredLabArea(0, 0, index);
  assert.ok(hit);
  assert.equal(hit.title, 'Banco Agrario');
  assert.equal(hit.kind, 'building');
  assert.ok(hit.outlineXZ && hit.outlineXZ.length === 8);
  assert.match(hit.subtitle, /Banco/);
  assert.match(hit.subtitle, /3 pisos/);
});

test('unnamed building with no nearby POI still reports style, floors, and tile', () => {
  const tile = makeTile({
    buildings: [
      {
        osmId: 44,
        styleCode: 5,
        floors: 4,
        heightDm: 140,
        baseYdm: 0,
        name: '',
        polyDm: [500, 500, 700, 500, 700, 700, 500, 700],
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '10_64', tile }]);
  const hit = findHoveredLabArea(60, 60, index);
  assert.ok(hit);
  assert.equal(hit.isUnnamed, true);
  assert.equal(hit.title, 'Hospital / salud');
  assert.match(hit.subtitle, /4 pisos/);
  assert.match(hit.subtitle, /Tile 10_64/);
});

test('smaller court inside a park wins and unnamed urban landuse is ignored', () => {
  const tile = makeTile({
    green: [
      {
        osmId: 1,
        kind: 3,
        name: '',
        ptsDm: [-1000, -1000, 1000, -1000, 1000, 1000, -1000, 1000],
      },
      {
        osmId: 2,
        kind: 0,
        name: 'Parque Deportivo',
        ptsDm: [-400, -400, 400, -400, 400, 400, -400, 400],
      },
      {
        osmId: 3,
        kind: 1,
        name: 'Cancha Sintética',
        ptsDm: [-100, -100, 100, -100, 100, 100, -100, 100],
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '9_63', tile }]);
  const onCourt = findHoveredLabArea(0, 0, index);
  assert.ok(onCourt);
  assert.equal(onCourt.title, 'Cancha Sintética');
  assert.equal(onCourt.kind, 'pitch');

  const onPark = findHoveredLabArea(25, 0, index);
  assert.ok(onPark);
  assert.equal(onPark.title, 'Parque Deportivo');

  const onLanduse = findHoveredLabArea(80, 0, index);
  assert.equal(onLanduse, null);
});

test('named river water line matches hover within corridor width', () => {
  const tile = makeTile({
    water: [
      {
        osmId: 77,
        isRiver: true,
        isPolygon: false,
        widthDm: 100,
        name: 'Quebrada La Valeria',
        ptsDm: [-500, 0, 500, 0],
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '9_63', tile }]);
  const hit = findHoveredLabArea(0, 3, index);
  assert.ok(hit);
  assert.equal(hit.title, 'Quebrada La Valeria');
  assert.equal(hit.kind, 'water');
  assert.equal(findHoveredLabArea(0, 40, index), null);
});

test('baked building address and poisInside surface as containedPois and are excluded from nearbyPois', () => {
  const tile = makeTile({
    buildings: [
      {
        osmId: 500,
        styleCode: 1,
        floors: 4,
        heightDm: 130,
        baseYdm: 0,
        name: 'Edificio La Playa',
        address: 'Carrera 43A # 1-50',
        poisInside: [
          { name: 'Café Velvet', category: 'cafe' },
          { name: 'Farmacia Pasteur', category: 'pharmacy' },
        ],
        polyDm: [-200, -200, 200, -200, 200, 200, -200, 200],
      },
    ],
    pois: [
      {
        osmId: 501,
        name: 'Café Velvet',
        category: 'cafe',
        xDm: 20,
        zDm: 20,
        yDm: 0,
      },
      {
        osmId: 502,
        name: 'Librería Nacional',
        category: 'shop',
        xDm: 180,
        zDm: 0,
        yDm: 0,
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '6_7', tile }]);
  const hit = findHoveredLabArea(0, 0, index);
  assert.ok(hit);
  assert.equal(hit.title, 'Edificio La Playa');
  assert.equal(hit.address, 'Carrera 43A # 1-50');
  assert.equal(hit.containedPois.length, 2);
  assert.equal(hit.containedPois[0].name, 'Café Velvet');
  assert.equal(hit.containedPois[1].name, 'Farmacia Pasteur');
  assert.equal(hit.nearbyPois.length, 1);
  assert.equal(hit.nearbyPois[0].name, 'Librería Nacional');
});

test('google_ob fill buildings surface heightSource 2.5d only when verified and omit osmHeightM', () => {
  const tile = makeTile({
    buildings: [
      {
        osmId: -1001,
        styleCode: 2,
        floors: 6,
        heightDm: 192,
        baseYdm: 0,
        name: '',
        source: 'google_ob',
        heightSource: '2.5d',
        obConfidence: 0.88,
        polyDm: [-100, -100, 100, -100, 100, 100, -100, 100],
      },
      {
        osmId: -1002,
        styleCode: 0,
        floors: 2,
        heightDm: 64,
        baseYdm: 0,
        name: '',
        source: 'google_ob',
        obConfidence: 0.76,
        polyDm: [400, 400, 500, 400, 500, 500, 400, 500],
      },
    ],
  });

  const index = buildLabAreaIndex([{ tileKey: '6_7', tile }]);
  const hit25d = findHoveredLabArea(0, 0, index);
  assert.ok(hit25d);
  assert.equal(hit25d.source, 'google_ob');
  assert.equal(hit25d.heightSource, '2.5d');
  assert.equal(hit25d.osmHeightM, undefined);

  const hitFb = findHoveredLabArea(45, 45, index);
  assert.ok(hitFb);
  assert.equal(hitFb.source, 'google_ob');
  assert.equal(hitFb.heightSource, undefined);
});
