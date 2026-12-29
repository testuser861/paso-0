import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPlaceCacheKey,
  computeSearchCircleFromBounds,
  computeTileGridRects,
  inspectMapPoint,
  isQuotaOrAuthError,
  resolvePlaceCategory,
} from './labMapPlaces';
import { worldXZToLatLng } from './labDiagnosticCapture';
import type { AburraManifest } from './types';

function makeManifest(): AburraManifest {
  return {
    version: 1,
    origin: { lat: 6.2442, lng: -75.5812 },
    tileSize: 500,
    heightSpacing: 4,
    heightBase: 1400,
    cols: 2,
    rows: 2,
    gridOriginXZ: { minX: -500, minZ: -500 },
    tiles: {
      '0_0': { sizeBytes: 1 },
      '1_0': { sizeBytes: 1 },
      '1_1': { sizeBytes: 1 },
    },
  } as unknown as AburraManifest;
}

test('resolvePlaceCategory maps primary and secondary Google place types accurately', () => {
  assert.equal(resolvePlaceCategory('stadium', ['point_of_interest']), 'sports');
  assert.equal(resolvePlaceCategory('point_of_interest', ['athletic_field']), 'sports');
  assert.equal(resolvePlaceCategory('shopping_mall', []), 'malls');
  assert.equal(resolvePlaceCategory('supermarket', []), 'shops');
  assert.equal(resolvePlaceCategory('park', []), 'parks');
  assert.equal(resolvePlaceCategory('university', ['school']), 'schools');
  assert.equal(resolvePlaceCategory('hospital', []), 'hospitals');
  assert.equal(resolvePlaceCategory('church', []), 'landmarks');
  assert.equal(resolvePlaceCategory('unknown_type', []), 'landmarks');
});

test('computeSearchCircleFromBounds clamps radius within Google Places limits', () => {
  const small = computeSearchCircleFromBounds({
    north: 6.245,
    south: 6.244,
    east: -75.580,
    west: -75.581,
  });
  assert.ok(small.radius >= 200 && small.radius < 1000);

  const huge = computeSearchCircleFromBounds({
    north: 7.5,
    south: 5.0,
    east: -74.0,
    west: -77.0,
  });
  assert.equal(huge.radius, 8000);
  assert.ok(Math.abs(huge.center.lat - 6.25) < 1e-6);
});

test('buildPlaceCacheKey quantizes nearby pans into shared cache buckets', () => {
  const k1 = buildPlaceCacheKey('parks', 6.24421, -75.58119, 1020);
  const k2 = buildPlaceCacheKey('parks', 6.24432, -75.58112, 1080);
  assert.equal(k1, k2);
  const k3 = buildPlaceCacheKey('schools', 6.24421, -75.58119, 1020);
  assert.notEqual(k1, k3);
});

test('inspectMapPoint and computeTileGridRects align tile coordinates bidirectionally', () => {
  const manifest = makeManifest();
  const edited = new Set(['1_0']);
  const rects = computeTileGridRects(manifest, '1_1', edited);
  assert.equal(rects.length, 3);
  const r10 = rects.find((r) => r.tileKey === '1_0')!;
  assert.equal(r10.isEdited, true);
  assert.equal(r10.isActive, false);
  assert.ok(r10.north > r10.south && r10.east > r10.west);

  const centerWorld = { x: 250, z: -250 }; // inside tile 1_0
  const ll = worldXZToLatLng(centerWorld.x, centerWorld.z, manifest.origin);
  const inspected = inspectMapPoint(ll.lat, ll.lng, manifest, '1_1', edited)!;
  assert.equal(inspected.tileKey, '1_0');
  assert.equal(inspected.existsInManifest, true);
  assert.equal(inspected.isEdited, true);
  assert.equal(inspected.isActive, false);
  assert.ok(Math.abs(inspected.worldX - 250) < 0.01);
  assert.ok(Math.abs(inspected.worldZ + 250) < 0.01);
});

test('isQuotaOrAuthError flags quota failures without false positives', () => {
  assert.equal(isQuotaOrAuthError(new Error('RESOURCE_EXHAUSTED: quota exceeded')), true);
  assert.equal(isQuotaOrAuthError(new Error('HTTP 429 Too Many Requests')), true);
  assert.equal(isQuotaOrAuthError('OVER_QUERY_LIMIT'), true);
  assert.equal(isQuotaOrAuthError(new Error('No results found')), false);
  assert.equal(isQuotaOrAuthError(null), false);
});
