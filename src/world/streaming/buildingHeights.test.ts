import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBuildingHeightCacheKey,
  clampVectorTilt,
  formatHeightComparison,
  formatSolarImageryDate,
  normalizeRotationHeading,
  parseSolarBuildingHeight,
  validateBuildingHeightCoords,
} from './buildingHeights';

test('validateBuildingHeightCoords accepts valid coordinates and rejects out-of-range or NaN values', () => {
  assert.deepEqual(validateBuildingHeightCoords('6.09123', '-75.6355'), { lat: 6.09123, lng: -75.6355 });
  assert.equal(validateBuildingHeightCoords(95, -75.6), null);
  assert.equal(validateBuildingHeightCoords(6.09, -181), null);
  assert.equal(validateBuildingHeightCoords('abc', -75.6), null);
  assert.equal(validateBuildingHeightCoords(NaN, -75.6), null);
});

test('parseSolarBuildingHeight computes height above ground, weighted average, floors, and bounding box', () => {
  const result = parseSolarBuildingHeight(
    6.2442,
    -75.5812,
    {
      center: { latitude: 6.24421, longitude: -75.58119 },
      boundingBox: {
        sw: { latitude: 6.2441, longitude: -75.5813 },
        ne: { latitude: 6.2443, longitude: -75.5811 },
      },
      imageryDate: { year: 2024, month: 3, day: 7 },
      imageryQuality: 'BASE',
      solarPotential: {
        wholeRoofStats: { areaMeters2: 420.5, groundAreaMeters2: 400.2 },
        buildingStats: { areaMeters2: 440.1, groundAreaMeters2: 410.0 },
        roofSegmentStats: [
          {
            pitchDegrees: 12.4,
            azimuthDegrees: 182.2,
            planeHeightAtCenterMeters: 1518.6,
            stats: { areaMeters2: 300, groundAreaMeters2: 290 },
          },
          {
            pitchDegrees: 5.2,
            azimuthDegrees: 270.4,
            planeHeightAtCenterMeters: 1512.0,
            stats: { areaMeters2: 120, groundAreaMeters2: 110 },
          },
        ],
      },
    },
    1500.2,
    28.5
  );

  assert.equal(result.status, 'ok');
  assert.equal(result.imageryQuality, 'BASE');
  assert.equal(result.imageryDate, '2024-03-07');
  assert.equal(result.maxRoofElevationM, 1518.6);
  assert.equal(result.minRoofElevationM, 1512.0);
  assert.equal(result.heightAboveGroundM, 18.4);
  assert.equal(result.eaveHeightAboveGroundM, 11.8);
  assert.equal(result.estimatedFloors, 6);
  assert.equal(result.roofAreaM2, 420.5);
  assert.equal(result.groundAreaM2, 410.0);
  assert.equal(result.primaryPitchDegrees, 12.4);
  assert.equal(result.confidence, 'medium');
  assert.deepEqual(result.boundingBox, {
    south: 6.2441,
    west: -75.5813,
    north: 6.2443,
    east: -75.5811,
  });
  assert.equal(result.segments.length, 2);
});

test('parseSolarBuildingHeight flags low confidence when slope/DEM mismatch yields negative or tiny height', () => {
  const result = parseSolarBuildingHeight(
    6.091,
    -75.635,
    {
      imageryQuality: 'BASE',
      solarPotential: {
        roofSegmentStats: [
          { planeHeightAtCenterMeters: 1751.0, stats: { areaMeters2: 100, groundAreaMeters2: 95 } },
        ],
      },
    },
    1752.5,
    30
  );

  assert.equal(result.status, 'ok');
  assert.equal(result.heightAboveGroundM, -1.5);
  assert.equal(result.estimatedFloors, null);
  assert.equal(result.confidence, 'low');
  assert.ok(result.message && result.message.includes('laderas'));
});

test('heading normalization, tilt clamping, cache key, date formatting, and OSM comparison', () => {
  assert.equal(normalizeRotationHeading(-30), 330);
  assert.equal(normalizeRotationHeading(390), 30);
  assert.equal(clampVectorTilt(80, 17), 67.5);
  assert.equal(clampVectorTilt(-10, 17), 0);
  assert.equal(clampVectorTilt(60, 12), 45);
  assert.equal(buildBuildingHeightCacheKey(6.091234, -75.635567), '6.09123,-75.63557');
  assert.equal(formatSolarImageryDate({ year: 2025, month: 1, day: 9 }), '2025-01-09');
  assert.equal(formatHeightComparison(18.4, 12, 4), 'Vs modelo 3D (12 m (4p)): +6.4 m');
  assert.equal(formatHeightComparison(12.3, 12, 4), 'Coincide con el modelo 3D actual: 12 m (4p)');
  assert.equal(formatHeightComparison(null, 12, 4), null);
});
