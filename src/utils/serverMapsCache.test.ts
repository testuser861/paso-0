import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { mountMapsStatic } from '../../server.ts';
import { createPackAwareFetchBytes } from '../world/streaming/mapPacks.ts';
import { defaultFetchBytes } from '../world/streaming/tileWorker.ts';

function httpGet(
  port: number,
  urlPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('server.ts serves /maps/ with Cache-Control: no-cache + ETag (304 on match) and leaves rest of dist at 1d', async () => {
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'caldas-maps-cache-'));
  const mapsDir = path.join(tmpDist, 'maps', 'aburra');
  const baseDir = path.join(mapsDir, 'base');
  const packsDir = path.join(mapsDir, 'packs');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(packsDir, { recursive: true });

  const manifestPath = path.join(mapsDir, 'manifest.json');
  const graphPath = path.join(mapsDir, 'graph.bin.gz');
  const baseIndexPath = path.join(baseDir, 'index.json');
  const packPath = path.join(packsDir, 'p_0_0.bin');
  const otherDistFile = path.join(tmpDist, 'robots.txt');

  fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, tiles: { '0_0': {} } }));
  fs.writeFileSync(graphPath, Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
  fs.writeFileSync(baseIndexPath, JSON.stringify({ files: [] }));
  fs.writeFileSync(packPath, Buffer.from('ABPK\x01\x00\x00\x00\x00\x00\x00\x00', 'binary'));
  fs.writeFileSync(otherDistFile, 'User-agent: *\n');

  const app = express();
  mountMapsStatic(app, path.join(tmpDist, 'maps'));
  app.use(
    express.static(tmpDist, {
      index: false,
      maxAge: '1d',
      etag: true,
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address() as AddressInfo;

    // manifest.json: no-cache + ETag + 304 revalidation
    const manifestRes1 = await httpGet(port, '/maps/aburra/manifest.json');
    assert.equal(manifestRes1.status, 200);
    assert.equal(manifestRes1.headers['cache-control'], 'no-cache');
    const manifestEtag1 = manifestRes1.headers['etag'];
    assert.ok(typeof manifestEtag1 === 'string' && manifestEtag1.length > 0);

    const manifestRes304 = await httpGet(port, '/maps/aburra/manifest.json', {
      'If-None-Match': manifestEtag1,
    });
    assert.equal(manifestRes304.status, 304);
    assert.equal(manifestRes304.headers['cache-control'], 'no-cache');
    assert.equal(manifestRes304.body.byteLength, 0);

    // Updating manifest.json produces a new ETag and returns 200 with updated body
    const updatedManifest = JSON.stringify({ version: 1, tiles: { '0_0': {}, '1_0': {} } });
    fs.writeFileSync(manifestPath, updatedManifest);
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(manifestPath, future, future);

    const manifestRes2 = await httpGet(port, '/maps/aburra/manifest.json', {
      'If-None-Match': manifestEtag1,
    });
    assert.equal(manifestRes2.status, 200);
    assert.equal(manifestRes2.headers['cache-control'], 'no-cache');
    assert.notEqual(manifestRes2.headers['etag'], manifestEtag1);
    assert.equal(manifestRes2.body.toString('utf8'), updatedManifest);

    // Pack file: no-cache + ETag + 304 revalidation
    const packRes = await httpGet(port, '/maps/aburra/packs/p_0_0.bin');
    assert.equal(packRes.status, 200);
    assert.equal(packRes.headers['cache-control'], 'no-cache');
    const packEtag = packRes.headers['etag'];
    assert.ok(typeof packEtag === 'string' && packEtag.length > 0);

    const packRes304 = await httpGet(port, '/maps/aburra/packs/p_0_0.bin', {
      'If-None-Match': packEtag,
    });
    assert.equal(packRes304.status, 304);
    assert.equal(packRes304.headers['cache-control'], 'no-cache');
    assert.equal(packRes304.body.byteLength, 0);

    // graph.bin.gz and base/index.json also get no-cache + ETag
    for (const p of ['/maps/aburra/graph.bin.gz', '/maps/aburra/base/index.json']) {
      const res = await httpGet(port, p);
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'no-cache');
      assert.ok(typeof res.headers['etag'] === 'string' && res.headers['etag'].length > 0);
    }

    // Missing file under /maps/ returns 404 with no-cache
    const missingRes = await httpGet(port, '/maps/aburra/packs/p_99_99.bin');
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.headers['cache-control'], 'no-cache');

    // Non-/maps/ file in dist keeps max-age=86400
    const otherRes = await httpGet(port, '/robots.txt');
    assert.equal(otherRes.status, 200);
    assert.equal(otherRes.headers['cache-control'], 'public, max-age=86400');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
});

test('server.ts wires mountMapsStatic for both unbundled dev and dist before generic static middleware', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  const devMountIdx = serverSource.indexOf("mountMapsStatic(app, path.join(__dirname, 'public', 'maps'))");
  const viteMwIdx = serverSource.indexOf('app.use(vite.middlewares)');
  assert.ok(devMountIdx > 0 && viteMwIdx > devMountIdx, 'mountMapsStatic must run before vite.middlewares');

  const distMountIdx = serverSource.indexOf("mountMapsStatic(app, path.join(distDir, 'maps'))");
  const distStaticIdx = serverSource.indexOf('express.static(distDir,');
  assert.ok(distMountIdx > 0 && distStaticIdx > distMountIdx, 'mountMapsStatic must run before express.static(distDir)');
});

test('defaultFetchBytes always passes cache: no-cache for metadata and packs', async () => {
  const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, cache: init?.cache });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  }) as typeof fetch;

  try {
    const packAware = createPackAwareFetchBytes(defaultFetchBytes);
    await packAware('/maps/aburra/manifest.json');
    await packAware('/maps/aburra/base/index.json');
    await packAware('/maps/aburra/graph.bin.gz');
    await packAware('/maps/aburra/tiles/t_0_0.json.gz');

    assert.equal(calls.length, 5); // manifest, base/index, graph, p_0_0.bin (non-ABPK), fallback t_0_0.json.gz
    for (const c of calls) {
      assert.equal(c.cache, 'no-cache', `expected cache: 'no-cache' for ${c.url}`);
    }
    assert.ok(calls.some((c) => c.url === '/maps/aburra/packs/p_0_0.bin'));
  } finally {
    globalThis.fetch = origFetch;
  }
});
