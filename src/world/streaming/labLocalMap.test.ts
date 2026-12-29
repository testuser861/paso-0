import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  buildTileLocalIndex,
  clampTooltipPosition,
  computeManifestFitView,
  countLocalTtlCacheEntries,
  decodeCompactPlacesCatalog,
  findHoveredInTileIndexes,
  getLocalBuildingFillColor,
  getVisibleTileKeys,
  loadPersistedLocalSearchCatalog,
  matchLocalFeatureCategory,
  readLocalTtlCache,
  savePersistedLocalSearchCatalog,
  screenToWorld,
  searchLocalMapItems,
  worldToScreen,
  writeLocalTtlCache,
  zoomAroundScreenPoint,
  type KeyValueStorageLike,
  type LocalMapViewport,
} from './labLocalMap';
import {
  computeBuildingsOsmChecksum,
  encodeBuildingHeights25d,
  decodeBuildingHeights25d,
} from './buildingHeights25d';
import type { AburraManifest, TileData } from './types';

function makeMemoryStorage(): KeyValueStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeManifest(): AburraManifest {
  return {
    version: 1,
    origin: { lat: 6.2442, lng: -75.5812 },
    tileSize: 500,
    gridOriginXZ: { minX: -1000, minZ: -1000 },
    cols: 4,
    rows: 4,
    heightBase: 1400,
    heightSpacing: 4,
    regions: [],
    municipalities: [],
    barrios: [],
    tiles: {
      '0_0': { region: 'Med', bytes: 1, buildings: 1, roads: 1, minY: 1450, maxY: 1480 },
      '1_1': { region: 'Med', bytes: 1, buildings: 2, roads: 1, minY: 1460, maxY: 1490 },
      '2_1': { region: 'Med', bytes: 1, buildings: 1, roads: 1, minY: 1470, maxY: 1500 },
    },
    attribution: [],
  };
}

function makeSampleTile(): TileData {
  return {
    id: '1_1',
    ix: 1,
    iz: 1,
    centerX: -250,
    centerZ: -250,
    region: 'Med',
    renderRoads: [],
    graphEdges: [],
    buildings: [
      {
        osmId: 1001,
        styleCode: 5,
        floors: 4,
        heightDm: 128,
        baseYdm: 600,
        name: 'Hospital San Vicente',
        polyDm: [-200, -150, 200, -150, 200, 150, -200, 150],
      },
      {
        osmId: 1002,
        styleCode: 3,
        floors: 2,
        heightDm: 140,
        baseYdm: 600,
        name: 'Iglesia Santa Ana',
        polyDm: [500, -100, 700, -100, 700, 100, 500, 100],
      },
    ],
    water: [],
    green: [
      {
        osmId: 2001,
        kind: 1,
        name: 'Cancha Municipal',
        ptsDm: [-600, 300, -300, 300, -300, 500, -600, 500],
      },
    ],
    rail: [],
    pois: [
      {
        osmId: 3001,
        name: 'Universidad de Antioquia',
        category: 'university',
        xDm: 100,
        zDm: 400,
        yDm: 600,
      },
    ],
    plazas: [
      {
        osmId: 4001,
        name: 'Parque de la Luz',
        ptsDm: [-200, 300, 0, 300, 0, 500, -200, 500],
      },
    ],
    boundaryGrid: {
      cellSizeM: 100,
      cols: 1,
      rows: 1,
      municipalityIds: [0],
      barrioIds: [0],
    },
  };
}

test('worldToScreen and screenToWorld round-trip accurately with north up', () => {
  const vp: LocalMapViewport = {
    centerX: -250,
    centerZ: -250,
    zoom: 1.5,
    widthPx: 1000,
    heightPx: 600,
  };
  const pt = worldToScreen(-150, -350, vp);
  assert.equal(pt.x, 650);
  assert.equal(pt.y, 150); // north (-Z) moves UP on screen (smaller y)
  const back = screenToWorld(pt.x, pt.y, vp);
  assert.ok(Math.abs(back.wx - -150) < 1e-6);
  assert.ok(Math.abs(back.wz - -350) < 1e-6);
});

test('zoomAroundScreenPoint pins world coordinate under the cursor', () => {
  const vp: LocalMapViewport = {
    centerX: 100,
    centerZ: 200,
    zoom: 0.8,
    widthPx: 800,
    heightPx: 600,
  };
  const cursorX = 620;
  const cursorY = 180;
  const before = screenToWorld(cursorX, cursorY, vp);
  const next = zoomAroundScreenPoint(vp, cursorX, cursorY, 2.0);
  const after = screenToWorld(cursorX, cursorY, { ...vp, ...next });
  assert.ok(Math.abs(after.wx - before.wx) < 1e-6);
  assert.ok(Math.abs(after.wz - before.wz) < 1e-6);
  assert.equal(next.zoom, 2.0);
});

test('getVisibleTileKeys and computeManifestFitView return valid manifest tiles sorted closest-first', () => {
  const manifest = makeManifest();
  const fit = computeManifestFitView(manifest, 1000, 800);
  assert.ok(fit.zoom > 0.05 && fit.zoom < 2);
  const visible = getVisibleTileKeys(manifest, {
    centerX: -250,
    centerZ: -250,
    zoom: 0.5,
    widthPx: 1000,
    heightPx: 800,
  });
  assert.equal(visible[0], '1_1');
  assert.ok(visible.includes('2_1'));
});

test('matchLocalFeatureCategory maps local buildings, parks, pitches, and POIs cleanly', () => {
  assert.equal(matchLocalFeatureCategory({ kind: 'pitch', name: 'Cancha 1' }), 'sports');
  assert.equal(
    matchLocalFeatureCategory({ kind: 'poi', poiCategory: 'mall', name: 'Centro Comercial' }),
    'malls'
  );
  assert.equal(
    matchLocalFeatureCategory({ kind: 'poi', poiCategory: 'supermarket', name: 'Éxito' }),
    'shops'
  );
  assert.equal(matchLocalFeatureCategory({ kind: 'plaza', name: 'Plaza Botero' }), 'parks');
  assert.equal(
    matchLocalFeatureCategory({ kind: 'poi', poiCategory: 'university', name: 'UPB' }),
    'schools'
  );
  assert.equal(
    matchLocalFeatureCategory({ kind: 'building', styleCode: 5, name: 'Clínica' }),
    'hospitals'
  );
  assert.equal(
    matchLocalFeatureCategory({ kind: 'building', styleCode: 3, name: 'Parroquia' }),
    'landmarks'
  );
});

test('buildTileLocalIndex, findHoveredInTileIndexes, and searchLocalMapItems work with 2.5D heights', () => {
  const manifest = makeManifest();
  const tile = makeSampleTile();
  const ds = decodeBuildingHeights25d(
    encodeBuildingHeights25d([
      {
        ix: 1,
        iz: 1,
        count: tile.buildings.length,
        checksumOsmId: computeBuildingsOsmChecksum(tile.buildings),
        heightsDm: new Uint16Array([240, 0]),
      },
    ])
  );

  const { areaIndex, searchItems } = buildTileLocalIndex('1_1', tile, ds, true);
  assert.equal(searchItems.length, 5);

  const idxMap = new Map([['1_1', areaIndex]]);
  const hit = findHoveredInTileIndexes(-250, -250, manifest, idxMap);
  assert.ok(hit);
  assert.equal(hit.title, 'Hospital San Vicente');
  assert.equal(hit.heightSource, '2.5d');
  assert.equal(hit.heightM, 24);
  assert.equal(hit.osmHeightM, 12.8);

  const byQuery = searchLocalMapItems(searchItems, { query: 'san vicente' });
  assert.equal(byQuery.length, 1);
  assert.equal(byQuery[0].name, 'Hospital San Vicente');
  assert.equal(byQuery[0].categoryId, 'hospitals');

  const byAccentInsensitive = searchLocalMapItems(searchItems, { query: 'antioquia' });
  assert.equal(byAccentInsensitive[0]?.name, 'Universidad de Antioquia');

  const byCategory = searchLocalMapItems(searchItems, { categoryId: 'sports' });
  assert.equal(byCategory.length, 1);
  assert.equal(byCategory[0].name, 'Cancha Municipal');
});

test('local TTL cache and persisted search catalog obey expiration and pruning', () => {
  const storage = makeMemoryStorage();
  const t0 = 1_700_000_000_000;
  writeLocalTtlCache(storage, 'h_cache', '6.17_-75.60', { h: 18 }, { ttlMs: 1000, nowMs: t0 });
  assert.deepEqual(readLocalTtlCache(storage, 'h_cache', '6.17_-75.60', t0 + 500), { h: 18 });
  assert.equal(countLocalTtlCacheEntries(storage, 'h_cache', t0 + 500), 1);
  assert.equal(readLocalTtlCache(storage, 'h_cache', '6.17_-75.60', t0 + 1500), null);
  assert.equal(countLocalTtlCacheEntries(storage, 'h_cache', t0 + 1500), 0);

  savePersistedLocalSearchCatalog(storage, [
    {
      id: 'b1',
      osmId: 1,
      tileKey: '1_1',
      name: 'Torre Coltejer',
      kind: 'building',
      typeLabel: 'Edificio',
      accentColor: '#38bdf8',
      categoryId: 'landmarks',
      wx: 0,
      wz: 0,
      subtitle: 'Edificio · Tile 1_1',
    },
  ]);
  const loaded = loadPersistedLocalSearchCatalog(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, 'Torre Coltejer');
});

test('getLocalBuildingFillColor and clampTooltipPosition behave predictably', () => {
  assert.equal(getLocalBuildingFillColor(0, 65, 'heights25d'), '#f43f5e');
  assert.equal(getLocalBuildingFillColor(0, 5, 'heights25d'), '#334155');
  assert.equal(getLocalBuildingFillColor(5, 10, 'flat'), '#be123c');

  const posRightEdge = clampTooltipPosition(950, 580, 260, 120, 1000, 640);
  assert.ok(posRightEdge.left + 260 <= 1000 - 12);
  assert.ok(posRightEdge.top + 120 <= 640 - 12);
});

test('bundled public/maps/aburra/places_catalog.json.gz decodes offline with rich categories', () => {
  const gz = fs.readFileSync('public/maps/aburra/places_catalog.json.gz');
  const raw = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  const items = decodeCompactPlacesCatalog(raw);
  assert.ok(items.length >= 15000, `Expected >=15000 offline places, got ${items.length}`);

  const shops = searchLocalMapItems(items, { categoryId: 'shops', limit: 20 });
  const hospitals = searchLocalMapItems(items, { categoryId: 'hospitals', limit: 20 });
  const schools = searchLocalMapItems(items, { categoryId: 'schools', limit: 20 });
  const parks = searchLocalMapItems(items, { categoryId: 'parks', limit: 20 });
  const malls = searchLocalMapItems(items, { categoryId: 'malls', limit: 20 });
  assert.ok(shops.length >= 10, `Expected shops in offline catalog, got ${shops.length}`);
  assert.ok(hospitals.length >= 10, `Expected hospitals in offline catalog, got ${hospitals.length}`);
  assert.ok(schools.length >= 10, `Expected schools in offline catalog, got ${schools.length}`);
  assert.ok(parks.length >= 10, `Expected parks in offline catalog, got ${parks.length}`);
  assert.ok(malls.length >= 5, `Expected malls in offline catalog, got ${malls.length}`);
});
