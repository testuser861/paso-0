import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { TileStreamer } from './TileStreamer';
import { buildTileNearGeometryBundle } from './aburraGeometry';

function triYAt(x: number, z: number, pos: Float32Array, i: number): number | null {
  const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
  const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
  const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
  if (
    Math.max(ax, bx, cx) < x - 1e-3 ||
    Math.min(ax, bx, cx) > x + 1e-3 ||
    Math.max(az, bz, cz) < z - 1e-3 ||
    Math.min(az, bz, cz) > z + 1e-3
  ) {
    return null;
  }
  const v0x = bx - ax, v0z = bz - az;
  const v1x = cx - ax, v1z = cz - az;
  const det = v0x * v1z - v1x * v0z;
  if (Math.abs(det) < 1e-10) return null;
  const v2x = x - ax, v2z = z - az;
  const u = (v2x * v1z - v1x * v2z) / det;
  const v = (v0x * v2z - v2x * v0z) / det;
  if (u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4) {
    return ay + u * (by - ay) + v * (cy - ay);
  }
  return null;
}

function hitsLayer(pos: Float32Array | undefined, x: number, z: number): boolean {
  if (!pos) return false;
  for (let i = 0; i < pos.length; i += 9) {
    if (triYAt(x, z, pos, i) !== null) return true;
  }
  return false;
}

test('tile 9_63 removes trapped sidewalk wedge and closes asphalt seam gaps cleanly', async () => {
  if (!fs.existsSync('public/maps/aburra/manifest.json')) return;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const clean = String(url).split('?')[0];
    const filePath = 'public' + (clean.startsWith('/') ? clean : '/' + clean);
    if (!fs.existsSync(filePath)) return new Response(null, { status: 404 });
    const buf = fs.readFileSync(filePath);
    return new Response(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { status: 200 });
  }) as typeof fetch;

  const streamer = new TileStreamer({ baseUrl: '/maps/aburra' });
  try {
    await streamer.init();
    await streamer.loadGraph();
    const m = streamer.getManifest()!;
    const graph = streamer.getGraph();
    const tx = -5209.87;
    const tz = 13781.73;
    streamer.update(tx, tz, 0, 0, false);
    const req = streamer.getSpawnRequiredKeys(tx, tz, 1000);
    await streamer.waitForTiles([...req.nearKeys, ...req.midKeys]);

    const getNbrs = (ix: number, iz: number) => ({
      north: streamer.getHeightGrid(`${ix}_${iz - 1}`),
      south: streamer.getHeightGrid(`${ix}_${iz + 1}`),
      west: streamer.getHeightGrid(`${ix - 1}_${iz}`),
      east: streamer.getHeightGrid(`${ix + 1}_${iz}`),
      nw: streamer.getHeightGrid(`${ix - 1}_${iz - 1}`),
      ne: streamer.getHeightGrid(`${ix + 1}_${iz - 1}`),
      sw: streamer.getHeightGrid(`${ix - 1}_${iz + 1}`),
      se: streamer.getHeightGrid(`${ix + 1}_${iz + 1}`),
    });
    const getNbrTiles = (ix: number, iz: number) => ({
      north: streamer.getTile(`${ix}_${iz - 1}`),
      south: streamer.getTile(`${ix}_${iz + 1}`),
      west: streamer.getTile(`${ix - 1}_${iz}`),
      east: streamer.getTile(`${ix + 1}_${iz}`),
      nw: streamer.getTile(`${ix - 1}_${iz - 1}`),
      ne: streamer.getTile(`${ix + 1}_${iz - 1}`),
      sw: streamer.getTile(`${ix - 1}_${iz + 1}`),
      se: streamer.getTile(`${ix + 1}_${iz + 1}`),
    });

    const t = streamer.getTile('9_63')!;
    const g = streamer.getHeightGrid('9_63')!;
    const bundle = buildTileNearGeometryBundle(
      t,
      g,
      m.tileSize,
      m.heightSpacing,
      getNbrs(9, 63),
      graph,
      getNbrTiles(9, 63),
      null,
      'clasico',
      false
    );

    const cx0 = t.centerX;
    const cz0 = t.centerZ;
    const intPos = bundle.intersections?.positions;
    const roadPos = bundle.roads?.positions;
    const swPos = bundle.sidewalks?.positions;
    assert.ok(intPos && swPos, 'Expected intersections and sidewalks geometry');

    // 1. No empty crack along the diagonal seam between the two converging short connectors.
    let emptySamples = 0;
    for (let wx = -5017.6; wx <= -5016.3; wx += 0.1) {
      for (let wz = 13926.9; wz <= 13928.6; wz += 0.05) {
        if (wz <= 13927.15 || Math.abs((wz - 13927.24) - (wx + 5017.41) * 1.11) >= 0.25) continue;
        const lx = wx - cx0;
        const lz = wz - cz0;
        if (!hitsLayer(intPos, lx, lz) && !hitsLayer(roadPos, lx, lz) && !hitsLayer(swPos, lx, lz)) {
          emptySamples++;
        }
      }
    }
    assert.equal(emptySamples, 0, `Expected 0 empty asphalt crack samples, got ${emptySamples}`);

    // 2. Unwanted trapped narrow brick sidewalk wedge is removed.
    let wedgeTris = 0;
    for (let i = 0; i < swPos.length; i += 9) {
      const mx = (swPos[i] + swPos[i + 3] + swPos[i + 6]) / 3 + cx0;
      const mz = (swPos[i + 2] + swPos[i + 5] + swPos[i + 8]) / 3 + cz0;
      if (mx > -5020.2 && mx < -5017.2 && mz > 13923.0 && mz < 13927.5) {
        wedgeTris++;
      }
    }
    assert.equal(wedgeTris, 0, `Expected 0 trapped wedge sidewalk triangles, got ${wedgeTris}`);

    // 3. Abutting junction mouth corners have flush Y (0.00 cm vertical step).
    for (const [label, wx, wz] of [
      ['j_314695', -5018.185, 13926.296],
      ['j_314701', -5019.0167, 13925.6371],
    ] as const) {
      const lx = wx - cx0;
      const lz = wz - cz0;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < intPos.length; i += 9) {
        const y0 = intPos[i + 1], y1 = intPos[i + 4], y2 = intPos[i + 7];
        if (Math.max(y0, y1, y2) - Math.min(y0, y1, y2) > 0.3) continue;
        for (let v = 0; v < 3; v++) {
          if (Math.hypot(intPos[i + v * 3] - lx, intPos[i + v * 3 + 2] - lz) < 0.01) {
            const y = intPos[i + v * 3 + 1];
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      assert.ok(Number.isFinite(minY), `Expected top intersection vertices at ${label}`);
      assert.ok(
        maxY - minY < 0.005,
        `Expected flush seam at ${label}, got step=${((maxY - minY) * 100).toFixed(2)} cm`
      );
    }
  } finally {
    streamer.dispose();
    globalThis.fetch = origFetch;
  }
});
