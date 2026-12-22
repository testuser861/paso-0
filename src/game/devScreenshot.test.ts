import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDebugScreenshotFilename,
  formatCardinalBearing,
  formatDebugScreenshotLines,
  worldXZToTileInfo,
  type DebugScreenshotData,
} from './devScreenshot';

test('formatCardinalBearing maps game world axes (+X East, +Z South) accurately', () => {
  assert.deepEqual(formatCardinalBearing(0, -1), { deg: 0, cardinal: 'N' });
  assert.deepEqual(formatCardinalBearing(1, 0), { deg: 90, cardinal: 'E' });
  assert.deepEqual(formatCardinalBearing(0, 1), { deg: 180, cardinal: 'S' });
  assert.deepEqual(formatCardinalBearing(-1, 0), { deg: 270, cardinal: 'O' });
  assert.equal(formatCardinalBearing(1, -1).cardinal, 'NE');
  assert.equal(formatCardinalBearing(-1, 1).cardinal, 'SO');
});

test('worldXZToTileInfo computes tile ID and centered local coordinates accurately', () => {
  const origin = { minX: -5000, minZ: -10000 };
  const tileSize = 500;
  // Tile (10, 20) covers x in [0, 500), z in [0, 500), center = (250, 250)
  const info = worldXZToTileInfo(200, 300, origin, tileSize);
  assert.deepEqual(info, {
    tileId: '10_20',
    tx: 10,
    tz: 20,
    lx: -50,
    lz: 50,
  });
  assert.equal(worldXZToTileInfo(200, 300, null, tileSize), null);
});

test('buildDebugScreenshotFilename and formatDebugScreenshotLines encode player and aimed target coords', () => {
  const data: DebugScreenshotData = {
    timestampIso: '2026-12-22T15:38:22.000Z',
    mapId: 'aburra',
    cameraPreset: 'chase',
    headingDeg: 92,
    cardinal: 'E',
    pitchDeg: -8.5,
    inVehicle: false,
    vehicleName: null,
    player: {
      x: 120.4,
      y: 412.25,
      z: -35.8,
      altM: 1712.25,
      lat: 6.217823,
      lng: -75.588912,
      sector: 'Caldas',
      tile: { tileId: '11_24', tx: 11, tz: 24, lx: -202.1, lz: -46.3 },
    },
    camPos: { x: 112.0, y: 416.0, z: -36.0 },
    camDir: { x: 0.985, y: -0.148, z: 0.035 },
    target: {
      x: 145.6,
      y: 408.7,
      z: -34.9,
      altM: 1708.7,
      lat: 6.217815,
      lng: -75.588684,
      sector: 'Caldas',
      tile: { tileId: '11_24', tx: 11, tz: 24, lx: -176.9, lz: -45.4 },
      distanceFromCamM: 33.9,
      distanceFromPlayerM: 25.5,
      meshName: 'retaining-walls',
      parentName: 'aburra-tile-11_24-near',
      nx: -0.98,
      ny: 0.12,
      nz: 0.04,
      slopePct: 816.7,
    },
  };

  const fname = buildDebugScreenshotFilename(data);
  assert.ok(fname.startsWith('shot-valle-11_24_x120_z-36__aim_11_24_x146_z-35_'), fname);
  assert.ok(fname.endsWith('.png'));

  const lines = formatDebugScreenshotLines(data);
  assert.equal(lines.length, 5);
  assert.ok(lines[0].includes('VALLE DE ABURRÁ'));
  assert.ok(lines[1].includes('tile 11_24'));
  assert.ok(lines[1].includes('local=(-202.1, -46.3)'));
  assert.ok(lines[3].includes('145.6, 408.70, -34.9'));
  assert.ok(lines[4].includes('retaining-walls (aburra-tile-11_24-near)'));
});
