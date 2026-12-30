import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  applyBuildingHeights25dToTile,
  computeBuildingsOsmChecksum,
  decodeBuildingHeights25d,
  encodeBuildingHeights25d,
  estimateBuildingHeightFromGrid,
  heightDmToFloors25d,
  latLngToUtm18N,
  lookupBuildingHeight25d,
  type BuildingHeight25dSampleGrid,
} from './buildingHeights25d';
import { worldXZToLatLng } from './labDiagnosticCapture';
import { computeGeometryCacheKey } from './geometryCache';
import { buildLabAreaIndex, findHoveredLabArea } from './labAreaLabels';
import type { TileData } from './types';

const ABURRA_ORIGIN = { lat: 6.2175, lng: -75.59 };

function makeSampleTile(): TileData {
  return {
    id: '24_28',
    ix: 24,
    iz: 28,
    centerX: 2000,
    centerZ: -3500,
    region: 'medellin-centro',
    renderRoads: [],
    graphEdges: [],
    buildings: [
      {
        osmId: 1001,
        styleCode: 2,
        floors: 2,
        heightDm: 64,
        baseYdm: 1600,
        name: 'Edificio Demo A',
        polyDm: [-100, -100, 100, -100, 100, 100, -100, 100],
      },
      {
        osmId: 1002,
        styleCode: 0,
        floors: 3,
        heightDm: 96,
        baseYdm: 1600,
        name: 'Casa Sin Lectura',
        polyDm: [200, -50, 300, -50, 300, 50, 200, 50],
      },
    ],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: { cellSizeM: 100, cols: 1, rows: 1, municipalityIds: [1], barrioIds: [1] },
  };
}

test('latLngToUtm18N projects Medellin Centro and Caldas accurately', () => {
  const med = latLngToUtm18N(6.2518, -75.5636);
  assert.ok(Math.abs(med.E - 437655) < 5, `Unexpected E for Medellin: ${med.E}`);
  assert.ok(Math.abs(med.N - 691073) < 5, `Unexpected N for Medellin: ${med.N}`);

  const caldas = latLngToUtm18N(6.091, -75.635);
  assert.ok(Math.abs(caldas.E - 429735) < 5, `Unexpected E for Caldas: ${caldas.E}`);
  assert.ok(Math.abs(caldas.N - 673305) < 5, `Unexpected N for Caldas: ${caldas.N}`);
});

test('estimateBuildingHeightFromGrid computes robust p75 inside footprint and ignores low-presence edges', () => {
  const centerLL = worldXZToLatLng(2000, -3500, ABURRA_ORIGIN);
  const centerUtm = latLngToUtm18N(centerLL.lat, centerLL.lng);
  const width = 20;
  const height = 20;
  const stepE = 2.5;
  const stepN = 2.5;
  const heights = new Float32Array(width * height);
  const presence = new Float32Array(width * height);

  // Fill with low-confidence halo
  heights.fill(2.0);
  presence.fill(0.1);

  // Inside center building footprint (~[-10,10] m) place mixed roof heights + 1 tall outlier
  for (let gy = 7; gy <= 12; gy++) {
    for (let gx = 7; gx <= 12; gx++) {
      const idx = gy * width + gx;
      presence[idx] = 0.9;
      heights[idx] = gx === 7 ? 14.0 : 28.0;
    }
  }
  heights[9 * width + 9] = 55.0; // single adjacent-tower spike

  const grid: BuildingHeight25dSampleGrid = {
    minE: centerUtm.E - (width * stepE) / 2,
    maxN: centerUtm.N + (height * stepN) / 2,
    stepE,
    stepN,
    width,
    height,
    heights,
    presence,
  };

  const hDm = estimateBuildingHeightFromGrid(
    [-100, -100, 100, -100, 100, 100, -100, 100],
    2000,
    -3500,
    ABURRA_ORIGIN,
    grid
  );
  // Robust p75 should land cleanly at 28.0m (280 dm), not dragged down to 14m or up to 55m
  assert.equal(hDm, 280);

  // Footprint over low-presence area returns 0 so caller keeps OSM height
  const nodataDm = estimateBuildingHeightFromGrid(
    [-220, -220, -180, -220, -180, -180, -220, -180],
    2000,
    -3500,
    ABURRA_ORIGIN,
    grid
  );
  assert.equal(nodataDm, 0);
});

test('BH25 encode/decode roundtrips and guards checksum/magic', () => {
  const tile = makeSampleTile();
  const checksum = computeBuildingsOsmChecksum(tile.buildings);
  const raw = encodeBuildingHeights25d(
    [
      {
        ix: tile.ix,
        iz: tile.iz,
        count: 2,
        checksumOsmId: checksum,
        heightsDm: Uint16Array.from([285, 0]),
      },
    ],
    2023
  );
  const decoded = decodeBuildingHeights25d(raw);
  assert.equal(decoded.version, 1);
  assert.equal(decoded.year, 2023);
  assert.equal(decoded.totalBuildings, 2);
  assert.equal(decoded.matchedBuildings, 1);

  const entry = decoded.tiles.get('24_28');
  assert.ok(entry);
  assert.equal(entry.checksumOsmId, checksum);
  assert.deepEqual(Array.from(entry.heightsDm), [285, 0]);

  const bad = raw.slice();
  bad[0] = 0x00;
  assert.throws(() => decodeBuildingHeights25d(bad), /bad magic/);
});

test('applyBuildingHeights25dToTile clones immutably and keeps OSM when entry is 0 or mismatched', () => {
  const tile = makeSampleTile();
  const ds = decodeBuildingHeights25d(
    encodeBuildingHeights25d([
      {
        ix: tile.ix,
        iz: tile.iz,
        count: 2,
        checksumOsmId: computeBuildingsOsmChecksum(tile.buildings),
        heightsDm: Uint16Array.from([285, 0]),
      },
    ])
  );

  const { tile: patched, appliedCount } = applyBuildingHeights25dToTile(tile, ds);
  assert.equal(appliedCount, 1);
  // Original untouched
  assert.equal(tile.buildings[0].heightDm, 64);
  assert.equal(tile.buildings[0].floors, 2);
  // Patched updated
  assert.equal(patched.buildings[0].heightDm, 285);
  assert.equal(patched.buildings[0].floors, heightDmToFloors25d(285));
  assert.equal(patched.buildings[0].floors, 9);
  // Building with 0 stays OSM
  assert.equal(patched.buildings[1].heightDm, 96);
  assert.equal(patched.buildings[1].floors, 3);

  // Lookup reports both 2.5D and original OSM height
  const info = lookupBuildingHeight25d(ds, '24_28', tile, 0);
  assert.ok(info);
  assert.equal(info.heightM, 28.5);
  assert.equal(info.osmHeightM, 6.4);
  assert.equal(info.floors, 9);
  assert.equal(lookupBuildingHeight25d(ds, '24_28', tile, 1), null);

  // Mismatched checksum safely skips overrides
  const mismatched = makeSampleTile();
  mismatched.buildings[0] = { ...mismatched.buildings[0], osmId: 999999 };
  const skipped = applyBuildingHeights25dToTile(mismatched, ds);
  assert.equal(skipped.appliedCount, 0);
  assert.equal(skipped.tile, mismatched);
});

test('computeGeometryCacheKey isolates Lab 2.5D tag without altering default keys', () => {
  const baseKey = computeGeometryCacheKey('near', '24_28', 'abc', 96, 255, 'clasico', '', false);
  const labKey = computeGeometryCacheKey('near', '24_28', 'abc', 96, 255, 'clasico', '', false, '25d');
  assert.equal(baseKey, 'near:24_28:abc:g96:n255');
  assert.equal(labKey, 'near:24_28:abc:g96:n255:h25d');
});

test('buildLabAreaIndex surfaces Google 2.5D height and original OSM height on hover', () => {
  const tile = makeSampleTile();
  const ds = decodeBuildingHeights25d(
    encodeBuildingHeights25d([
      {
        ix: tile.ix,
        iz: tile.iz,
        count: 2,
        checksumOsmId: computeBuildingsOsmChecksum(tile.buildings),
        heightsDm: Uint16Array.from([285, 0]),
      },
    ])
  );
  const idx = buildLabAreaIndex([{ tileKey: '24_28', tile }], { heights25d: ds, use25D: true });
  const hovered = findHoveredLabArea(2000, -3500, idx);
  assert.ok(hovered);
  assert.equal(hovered.heightSource, '2.5d');
  assert.equal(hovered.heightM, 28.5);
  assert.equal(hovered.osmHeightM, 6.4);
  assert.equal(hovered.floors, 9);
  assert.ok(hovered.subtitle.includes('28.5 m'));
  assert.ok(hovered.subtitle.includes('9 pisos'));
});

test('bundled public/maps/aburra/building_heights_25d.bin.gz decodes cleanly with high coverage', () => {
  const gz = fs.readFileSync('public/maps/aburra/building_heights_25d.bin.gz');
  const raw = zlib.gunzipSync(gz);
  const ds = decodeBuildingHeights25d(new Uint8Array(raw));
  assert.equal(ds.year, 2023);
  assert.ok(ds.tiles.size >= 1200, `Expected >=1200 tiles, got ${ds.tiles.size}`);
  assert.ok(
    ds.matchedBuildings / ds.totalBuildings > 0.9,
    `Expected >90% coverage, got ${(ds.matchedBuildings / ds.totalBuildings * 100).toFixed(1)}%`
  );
});

test('baked public/maps/aburra packs contain offline 2.5D heights and preserve OSM fallback', async () => {
  const { parseMapPack, readMapPackEntryCopy } = await import('./mapPacks');
  const { restoreOsmBuildingHeightsForTile } = await import('./buildingHeights25d');
  const manifest = JSON.parse(fs.readFileSync('public/maps/aburra/manifest.json', 'utf8'));
  const span = manifest.packLayout?.nearBundleSpan;
  const packName =
    span && span > 1 ? `r_${Math.floor(6 / span)}_${Math.floor(7 / span)}.bin` : 'p_6_7.bin';
  const packBytes = fs.readFileSync(`public/maps/aburra/packs/${packName}`);
  const parsed = parseMapPack(new Uint8Array(packBytes));
  const entryName = Array.from(parsed.entries.keys()).find((k) => k.startsWith('tiles/t_24_28') || k.startsWith('tiles/t_25_'));
  assert.ok(entryName, `Expected at least one tile JSON in ${packName}`);
  const tileBytes = readMapPackEntryCopy(parsed, entryName);
  assert.ok(tileBytes, `Expected readable entry ${entryName} in ${packName}`);
  const tile = JSON.parse(zlib.gunzipSync(Buffer.from(tileBytes)).toString('utf8'));
  const bakedCount = tile.buildings.filter(
    (b: { heightSource?: string; osmHeightDm?: number }) =>
      b.heightSource === '2.5d' && typeof b.osmHeightDm === 'number'
  ).length;
  assert.ok(bakedCount > 0, `Expected baked 2.5D buildings in ${entryName}`);

  // Hover index reads baked 2.5D directly without needing runtime BH25 dataset
  const idx = buildLabAreaIndex([{ tileKey: tile.id, tile }], { use25D: true });
  const bPoly = idx.polygons.find((p) => p.kind === 'building' && p.heightSource === '2.5d');
  assert.ok(bPoly, 'Expected labAreaLabels to detect baked 2.5D building');

  // Restoring raw OSM heights works 100% offline from preserved fields
  const restored = restoreOsmBuildingHeightsForTile(tile);
  assert.equal(restored.restoredCount, bakedCount);
});

test('google_ob fill buildings preserve OSM checksum, BH25 idempotency, and Lab hover label', async () => {
  const { restoreOsmBuildingHeightsForTile } = await import('./buildingHeights25d');
  const baseTile = makeSampleTile();
  const osmChecksum = computeBuildingsOsmChecksum(baseTile.buildings);
  const ds = decodeBuildingHeights25d(
    encodeBuildingHeights25d([
      {
        ix: baseTile.ix,
        iz: baseTile.iz,
        count: baseTile.buildings.length,
        checksumOsmId: osmChecksum,
        heightsDm: Uint16Array.from([285, 0]),
      },
    ])
  );

  // Interleave and append google_ob fill footprints (including a colliding numeric id)
  const mixedTile: TileData = {
    ...baseTile,
    buildings: [
      baseTile.buildings[0],
      {
        osmId: 1001,
        styleCode: 0,
        floors: 2,
        heightDm: 64,
        baseYdm: 1600,
        name: '',
        polyDm: [-300, -100, -200, -100, -200, 100, -300, 100],
        source: 'google_ob',
        obConfidence: 0.84,
      },
      baseTile.buildings[1],
      {
        osmId: 9001,
        styleCode: 0,
        floors: 1,
        heightDm: 32,
        baseYdm: 1600,
        name: '',
        polyDm: [-450, -50, -380, -50, -380, 50, -450, 50],
        source: 'google_ob',
        obConfidence: 0.76,
      },
    ],
  };

  // Checksum ignores google_ob buildings completely
  assert.equal(computeBuildingsOsmChecksum(mixedTile.buildings), osmChecksum);

  // Applying BH25 is compatible, touches only OSM entries, and is idempotent
  const pass1 = applyBuildingHeights25dToTile(mixedTile, ds);
  assert.equal(pass1.appliedCount, 1);
  assert.equal(pass1.tile.buildings[0].heightDm, 285);
  assert.equal(pass1.tile.buildings[0].heightSource, '2.5d');
  assert.equal(pass1.tile.buildings[1].heightDm, 64);
  assert.equal(pass1.tile.buildings[1].source, 'google_ob');
  assert.equal(pass1.tile.buildings[1].heightSource, undefined);
  assert.equal(pass1.tile.buildings[2].heightDm, 96);
  assert.equal(pass1.tile.buildings[3].heightDm, 32);

  const pass2 = applyBuildingHeights25dToTile(pass1.tile, ds);
  assert.equal(pass2.appliedCount, 1);
  assert.equal(pass2.tile.buildings[0].heightDm, 285);
  assert.equal(pass2.tile.buildings[0].osmHeightDm, 64);
  assert.equal(pass2.tile.buildings[1], mixedTile.buildings[1]);
  assert.equal(pass2.tile.buildings[3], mixedTile.buildings[3]);

  // Lookup skips google_ob and resolves shifted OSM indices accurately
  assert.equal(lookupBuildingHeight25d(ds, '24_28', mixedTile, 1), null);
  assert.equal(lookupBuildingHeight25d(ds, '24_28', mixedTile, 2), null);
  const osm0Lookup = lookupBuildingHeight25d(ds, '24_28', mixedTile, 0);
  assert.equal(osm0Lookup?.heightM, 28.5);

  // Restoring raw OSM heights leaves google_ob buildings untouched
  const restored = restoreOsmBuildingHeightsForTile(pass1.tile);
  assert.equal(restored.restoredCount, 1);
  assert.equal(restored.tile.buildings[1].source, 'google_ob');
  assert.equal(restored.tile.buildings[1].heightDm, 64);

  // Lab hover surfaces 'Relleno Open Buildings' without colliding with OSM osmId 1001
  const idx = buildLabAreaIndex([{ tileKey: '24_28', tile: pass1.tile }], { heights25d: ds, use25D: true });
  const hoveredOb = findHoveredLabArea(2000 - 25, -3500, idx);
  assert.ok(hoveredOb);
  assert.equal(hoveredOb.source, 'google_ob');
  assert.equal(hoveredOb.obConfidence, 0.84);
  assert.equal(hoveredOb.title, 'Relleno Open Buildings');
  assert.ok(hoveredOb.subtitle.includes('Relleno Open Buildings'));
  assert.equal(hoveredOb.osmHeightM, undefined);

  const hoveredOsm = findHoveredLabArea(2000, -3500, idx);
  assert.ok(hoveredOsm);
  assert.equal(hoveredOsm.title, 'Edificio Demo A');
  assert.equal(hoveredOsm.heightSource, '2.5d');
});

