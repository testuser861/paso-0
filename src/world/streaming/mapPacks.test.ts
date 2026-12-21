import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBake } from '../../../tools/bake-aburra/pipeline';
import { createTwoNeighborBakeFixture } from '../../../tools/bake-aburra/fixtures/twoNeighborRegionsFixture';
import { tileCenterXZ, tileKey, tileToSupertile, supertileKey } from '../../../tools/bake-aburra/geometry';
import {
  packLooseFiles,
  removeLoosePackableFiles,
  unpackPacksToLooseFiles,
} from '../../../tools/bake-aburra/packTool';
import {
  DEFAULT_PACK_CACHE_MAX_BYTES,
  MAP_PACK_MAGIC,
  MAP_PACK_VERSION,
  TileStreamer,
  createPackAwareFetchBytes,
  encodeMapPack,
  isMapPackBytes,
  parseMapPack,
  readMapPackEntryCopy,
  resolvePackTarget,
} from './index';

function makeDiskFetchBytes(rootDir: string, log: string[]): (url: string) => Promise<Uint8Array> {
  return async (url: string) => {
    log.push(url);
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const full = path.join(rootDir, rel);
    const buf = await fs.readFile(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

test('ABPK format: byte-for-byte round-trip, header layout, copy isolation, and determinism', () => {
  const entryA = {
    name: 'tiles/h_12_49.bin.gz',
    data: new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 255]),
  };
  const entryB = {
    name: 'tiles/t_12_49.json.gz',
    data: new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 10, 20, 30, 40, 50, 60]),
  };
  const entryC = {
    name: 'tiles/t_15_51.json.gz',
    data: new Uint8Array(0),
  };

  // Encode in two different insertion orders -> must be byte-for-byte identical
  const packed1 = encodeMapPack([entryB, entryC, entryA]);
  const packed2 = encodeMapPack([entryA, entryB, entryC]);
  assert.deepEqual(packed1, packed2);

  // Verify little-endian header: magic "ABPK", version 1, entryCount 3
  assert.equal(isMapPackBytes(packed1), true);
  assert.equal(new TextDecoder('ascii').decode(packed1.subarray(0, 4)), MAP_PACK_MAGIC);
  const view = new DataView(packed1.buffer, packed1.byteOffset, packed1.byteLength);
  assert.equal(view.getUint32(4, true), MAP_PACK_VERSION);
  assert.equal(view.getUint32(8, true), 3);

  // Parse and compare every entry byte-for-byte
  const parsed = parseMapPack(packed1);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.entries.size, 3);
  assert.deepEqual(readMapPackEntryCopy(parsed, entryA.name), entryA.data);
  assert.deepEqual(readMapPackEntryCopy(parsed, entryB.name), entryB.data);
  assert.deepEqual(readMapPackEntryCopy(parsed, entryC.name), entryC.data);
  assert.equal(readMapPackEntryCopy(parsed, 'tiles/t_0_0.json.gz'), null);

  // Mutating returned copy must not affect cached pack data
  const copyA = readMapPackEntryCopy(parsed, entryA.name)!;
  copyA[0] = 0xaa;
  assert.equal(readMapPackEntryCopy(parsed, entryA.name)![0], 0x1f);

  // Duplicate names rejected
  assert.throws(() => encodeMapPack([entryA, entryA]));
});

test('resolvePackTarget maps tiles to p_ and lod/base to f_, leaving metadata loose', () => {
  assert.deepEqual(resolvePackTarget('/maps/aburra/tiles/t_12_49.json.gz'), {
    packUrl: '/maps/aburra/packs/p_3_12.bin',
    entryName: 'tiles/t_12_49.json.gz',
    packKind: 'p',
    sx: 3,
    sz: 12,
  });
  assert.deepEqual(resolvePackTarget('/maps/aburra/tiles/h_15_51.bin.gz'), {
    packUrl: '/maps/aburra/packs/p_3_12.bin',
    entryName: 'tiles/h_15_51.bin.gz',
    packKind: 'p',
    sx: 3,
    sz: 12,
  });
  assert.deepEqual(resolvePackTarget('/maps/aburra/lod/l_3_12.json.gz'), {
    packUrl: '/maps/aburra/packs/f_3_12.bin',
    entryName: 'lod/l_3_12.json.gz',
    packKind: 'f',
    sx: 3,
    sz: 12,
  });
  assert.deepEqual(resolvePackTarget('/maps/aburra/base/b_3_12.bin.gz'), {
    packUrl: '/maps/aburra/packs/f_3_12.bin',
    entryName: 'base/b_3_12.bin.gz',
    packKind: 'f',
    sx: 3,
    sz: 12,
  });

  // Loose metadata files stay untouched
  assert.equal(resolvePackTarget('/maps/aburra/manifest.json'), null);
  assert.equal(resolvePackTarget('/maps/aburra/graph.bin.gz'), null);
  assert.equal(resolvePackTarget('/maps/aburra/base/index.json'), null);
  assert.equal(DEFAULT_PACK_CACHE_MAX_BYTES, 32 * 1024 * 1024);
});

test('createPackAwareFetchBytes falls back on 404, non-ABPK HTML, missing entry, and never caches failures', async () => {
  const looseTile = new Uint8Array([1, 2, 3, 4]);
  const validPack = encodeMapPack([{ name: 'tiles/t_0_0.json.gz', data: new Uint8Array([9, 8, 7]) }]);
  const spaHtml = new TextEncoder().encode('<!doctype html><html><body>index</body></html>');

  let packMode: '404' | 'html' | 'ok' = '404';
  const calls: string[] = [];

  const inner = async (url: string): Promise<Uint8Array> => {
    calls.push(url);
    if (url.endsWith('/packs/p_0_0.bin')) {
      if (packMode === '404') throw new Error('HTTP 404');
      if (packMode === 'html') return spaHtml;
      return validPack;
    }
    if (url.endsWith('/tiles/t_0_0.json.gz') || url.endsWith('/tiles/h_0_0.bin.gz')) {
      return looseTile;
    }
    throw new Error(`Unexpected ${url}`);
  };

  const fetchBytes = createPackAwareFetchBytes(inner);

  // 1) 404 on pack -> fallback to loose tile
  const r1 = await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.deepEqual(r1, looseTile);
  assert.deepEqual(calls, ['/maps/aburra/packs/p_0_0.bin', '/maps/aburra/tiles/t_0_0.json.gz']);

  // 2) SPA index.html (non-ABPK) -> fallback to loose tile (previous failure was NOT cached)
  calls.length = 0;
  packMode = 'html';
  const r2 = await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.deepEqual(r2, looseTile);
  assert.deepEqual(calls, ['/maps/aburra/packs/p_0_0.bin', '/maps/aburra/tiles/t_0_0.json.gz']);

  // 3) Pack now succeeds -> served from pack (proves failed pack wasn't remembered forever)
  calls.length = 0;
  packMode = 'ok';
  const r3 = await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.deepEqual(r3, new Uint8Array([9, 8, 7]));
  assert.deepEqual(calls, ['/maps/aburra/packs/p_0_0.bin']);

  // 4) Subsequent read hits LRU cache (zero inner calls)
  calls.length = 0;
  const r4 = await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.deepEqual(r4, new Uint8Array([9, 8, 7]));
  assert.deepEqual(calls, []);

  // 5) Missing entry inside valid pack falls back to loose file
  calls.length = 0;
  const r5 = await fetchBytes('/maps/aburra/tiles/h_0_0.bin.gz');
  assert.deepEqual(r5, looseTile);
  assert.deepEqual(calls, ['/maps/aburra/tiles/h_0_0.bin.gz']);
});

test('createPackAwareFetchBytes shares in-flight pack downloads without aborting on one caller signal and enforces LRU cap', async () => {
  const tileData = new Uint8Array([11, 22, 33]);
  const heightData = new Uint8Array([44, 55, 66]);
  const pack0 = encodeMapPack([
    { name: 'tiles/t_0_0.json.gz', data: tileData },
    { name: 'tiles/h_0_0.bin.gz', data: heightData },
  ]);
  const pack1 = encodeMapPack([{ name: 'tiles/t_4_0.json.gz', data: new Uint8Array([77, 88, 99]) }]);

  let releasePack0!: () => void;
  const pack0Gate = new Promise<void>((resolve) => {
    releasePack0 = resolve;
  });
  let pack0Calls = 0;
  let pack1Calls = 0;
  let passedSignalWasDefined = false;

  const fetchBytes = createPackAwareFetchBytes(
    async (url, signal) => {
      if (url.endsWith('/packs/p_0_0.bin')) {
        pack0Calls++;
        if (signal) passedSignalWasDefined = true;
        await pack0Gate;
        return pack0;
      }
      if (url.endsWith('/packs/p_1_0.bin')) {
        pack1Calls++;
        return pack1;
      }
      throw new Error(`Unexpected ${url}`);
    },
    { maxCacheBytes: pack0.byteLength } // Fits only ONE pack at a time
  );

  const ac = new AbortController();
  const pTile = fetchBytes('/maps/aburra/tiles/t_0_0.json.gz', ac.signal);
  const pHeight = fetchBytes('/maps/aburra/tiles/h_0_0.bin.gz');

  // Abort first caller while shared pack download is still running
  ac.abort();
  await assert.rejects(() => pTile, (err: unknown) => err instanceof Error && err.name === 'AbortError');

  // Complete shared download -> second caller must succeed using the single pack request
  releasePack0();
  const hBytes = await pHeight;
  assert.deepEqual(hBytes, heightData);
  assert.equal(pack0Calls, 1);
  assert.equal(passedSignalWasDefined, false);

  // Loading pack1 evicts pack0 due to LRU maxCacheBytes cap
  await fetchBytes('/maps/aburra/tiles/t_4_0.json.gz');
  assert.equal(pack1Calls, 1);

  // Re-reading pack0 now must fetch it again
  await fetchBytes('/maps/aburra/tiles/t_0_0.json.gz');
  assert.equal(pack0Calls, 2);
});

test('TileStreamer loads packed fixture with far ring requesting only f_ packs and unpack/repack preserves bytes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aburra-pack-test-'));
  const outDir = path.join(tmpDir, 'out');
  const regionsPath = path.join(tmpDir, 'regions.json');
  const reportPath = path.join(tmpDir, 'report.md');

  try {
    const fixture = createTwoNeighborBakeFixture();
    await fs.writeFile(regionsPath, JSON.stringify(fixture.regionsFile, null, 2), 'utf8');

    await runBake({
      regionArg: 'siguiente',
      outputDir: outDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:00:00Z'),
    });
    await runBake({
      regionArg: 'siguiente',
      outputDir: outDir,
      regionsPath,
      reportPath,
      providers: fixture.providers,
      baseSupertiles: { cols: 2, rows: 2 },
      now: new Date('2026-12-21T12:05:00Z'),
    });

    const southKey = tileKey(fixture.southTile.ix, fixture.southTile.iz);
    const northKey = tileKey(fixture.northTile.ix, fixture.northTile.iz);
    const southCenter = tileCenterXZ(fixture.southTile.ix, fixture.southTile.iz);
    const st = tileToSupertile(fixture.southTile.ix, fixture.southTile.iz);
    const stKey = supertileKey(st.sx, st.sz);

    // Snapshot original loose bytes to verify round-trip after packing + unpacking
    const origSouthTile = new Uint8Array(await fs.readFile(path.join(outDir, 'tiles', `t_${southKey}.json.gz`)));
    const origBase00 = new Uint8Array(await fs.readFile(path.join(outDir, 'base', 'b_0_0.bin.gz')));

    // Pack all loose files and confirm loose dirs/files are gone while metadata remains
    const packReport = await packLooseFiles(outDir);
    assert.ok(packReport.pPackCount >= 1);
    assert.ok(packReport.fPackCount >= 1);
    assert.equal(packReport.packedEntries, packReport.removedLooseFiles);
    await assert.rejects(() => fs.access(path.join(outDir, 'tiles')));
    await assert.rejects(() => fs.access(path.join(outDir, 'lod')));
    await assert.rejects(() => fs.access(path.join(outDir, 'base', 'b_0_0.bin.gz')));
    await fs.access(path.join(outDir, 'manifest.json'));
    await fs.access(path.join(outDir, 'graph.bin.gz'));
    await fs.access(path.join(outDir, 'base', 'index.json'));

    // Test 1: Far ring ONLY requests f_ packs (never p_ packs!)
    const farRequests: string[] = [];
    const farStreamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(outDir, farRequests),
      budgets: {
        nearTileRadius: 0,
        nearRadiusM: 100,
        midRadiusM: 200,
        farRadiusM: 12000,
        hysteresisM: 100,
      },
    });
    await farStreamer.init();
    const baseIdx = farStreamer.getBaseIndex()!;
    farStreamer.update(baseIdx.gridOriginXZ.minX + 500, baseIdx.gridOriginXZ.minZ + 500, 0, 0, false);
    await farStreamer.waitForIdle();

    const packRequestsFar = farRequests.filter((u) => u.includes('/packs/'));
    assert.ok(
      packRequestsFar.some((u) => u.includes(`/packs/f_${stKey}.bin`)),
      `Expected far ring to request f_${stKey}.bin, got ${JSON.stringify(packRequestsFar)}`
    );
    assert.equal(
      packRequestsFar.some((u) => u.includes('/packs/p_')),
      false,
      `Far ring must never request p_ packs, got ${JSON.stringify(packRequestsFar)}`
    );
    assert.ok(farStreamer.getBaseGrid('0_0') !== null);
    assert.ok(farStreamer.getLodSupertile(stKey) !== null);
    farStreamer.dispose();

    // Test 2: Full TileStreamer loads near/mid tiles strictly from packs/
    const nearRequests: string[] = [];
    const nearStreamer = new TileStreamer({
      baseUrl: '/maps/aburra',
      disableWorker: true,
      fetchBytes: makeDiskFetchBytes(outDir, nearRequests),
    });
    await nearStreamer.init();
    nearStreamer.update(southCenter.x, southCenter.z, 0, 0, false);
    await nearStreamer.waitForIdle();

    assert.ok(nearStreamer.getTile(southKey) !== null);
    assert.ok(nearStreamer.getHeightGrid(southKey) !== null);
    assert.ok(nearStreamer.getTile(northKey) !== null);
    assert.ok(nearStreamer.getBaseGrid('0_0') !== null);
    assert.ok(nearStreamer.getLodSupertile(stKey) !== null);
    assert.equal(nearStreamer.isPositionReady(southCenter.x, southCenter.z), true);
    assert.ok(nearStreamer.heightAt(southCenter.x, southCenter.z) !== null);
    assert.ok(nearStreamer.sectorNameAt(southCenter.x, southCenter.z).length > 0);
    assert.ok(nearRequests.some((u) => u.includes(`/packs/p_${stKey}.bin`)));
    assert.equal(
      nearRequests.some((u) => u.includes('/tiles/') || u.includes('/lod/') || u.includes('/base/b_')),
      false,
      `Expected all tile/lod/base reads from packs/, got ${JSON.stringify(nearRequests)}`
    );
    nearStreamer.dispose();

    // Test 3: unpack -> byte-for-byte identical -> cleanup leaves packs intact
    const unpacked = await unpackPacksToLooseFiles(outDir);
    assert.equal(unpacked.hadPacks, true);
    assert.equal(unpacked.unpackedPacks, packReport.packCount);
    const restoredSouthTile = new Uint8Array(await fs.readFile(path.join(outDir, 'tiles', `t_${southKey}.json.gz`)));
    const restoredBase00 = new Uint8Array(await fs.readFile(path.join(outDir, 'base', 'b_0_0.bin.gz')));
    assert.deepEqual(restoredSouthTile, origSouthTile);
    assert.deepEqual(restoredBase00, origBase00);

    const cleaned = await removeLoosePackableFiles(outDir);
    assert.equal(cleaned, unpacked.unpackedFiles);
    await assert.rejects(() => fs.access(path.join(outDir, 'tiles')));
    await assert.rejects(() => fs.access(path.join(outDir, 'lod')));
    await assert.rejects(() => fs.access(path.join(outDir, 'base', 'b_0_0.bin.gz')));
    await fs.access(path.join(outDir, 'packs', `p_${stKey}.bin`));
    await fs.access(path.join(outDir, 'packs', `f_${stKey}.bin`));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
