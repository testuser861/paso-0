import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { TileStreamer } from './TileStreamer';
import { buildTileNearGeometryBundle } from './aburraGeometry';

test('parallel side-by-side lower footbridge does not falsely elevate Calle 134 Sur bridge in tile 10_64', async () => {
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
    const tx = -4709.87;
    const tz = 14281.73;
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

    const t = streamer.getTile('10_64')!;
    const g = streamer.getHeightGrid('10_64')!;
    const bundle = buildTileNearGeometryBundle(
      t,
      g,
      m.tileSize,
      m.heightSpacing,
      getNbrs(10, 64),
      graph,
      getNbrTiles(10, 64),
      null,
      'clasico',
      false
    );

    const bi4 = bundle.bridgeGroupInfoByOsmId?.[254362054];
    assert.ok(bi4, 'Expected bridge group info for Calle 134 Sur (254362054)');
    assert.equal(bi4.underpassRelation?.hasLowerBridgeCrossing, false);

    const profileMaxY = (osmId: number, segIdx?: number): number => {
      const segs = bundle.solvedRoadProfilesByOsmId?.[osmId];
      assert.ok(segs && segs.length > 0, `Expected solved profile for ${osmId}`);
      const list = segIdx === undefined ? segs : [segs[segIdx]];
      let maxY = -Infinity;
      for (const s of list) {
        for (let i = 1; i < s.length; i += 3) {
          if (s[i] > maxY) maxY = s[i];
        }
      }
      return maxY;
    };

    assert.ok(profileMaxY(254362054) < 449, `Bridge 254362054 lifted too high: ${profileMaxY(254362054)}`);
    assert.ok(profileMaxY(254362060, 0) < 449, `Bridge-side approach 254362060[0] lifted too high: ${profileMaxY(254362060, 0)}`);
    assert.ok(profileMaxY(37602968) < 449, `Approach 37602968 lifted too high: ${profileMaxY(37602968)}`);
  } finally {
    streamer.dispose();
    globalThis.fetch = origFetch;
  }
});
