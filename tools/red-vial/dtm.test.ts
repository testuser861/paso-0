import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  decodeDtmGrid,
  decodeHeightGrid,
  parseAburraManifest,
} from '../../src/world/streaming/aburraReaders';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  resolvePackTarget,
} from '../../src/world/streaming/mapPacks';
import { TileStreamer } from '../../src/world/streaming/TileStreamer';
import { buildTileNearGeometryBundle } from '../../src/world/streaming/aburraGeometry';
import { auditTileBundle } from '../../src/world/streaming/redVialAudit';
import type { TileData } from '../../src/world/streaming/types';
import {
  computeMonotoneWaterProfile,
  generateDtm,
  validateDtmOutput,
} from './dtm';

const MAPS_ROOT = path.resolve(process.cwd(), 'public/maps/aburra');
const REAL_4_SUPERTILES = ['6_4', '6_5', '7_4', '7_5'];
const FIXED_FECHA = '2026-12-23T00:00:00.000Z';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readAllFilesSorted(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const names = fs.readdirSync(dir).sort();
  for (const name of names) {
    out.set(name, fs.readFileSync(path.join(dir, name)));
  }
  return out;
}

describe('Phase 1 DTM (tools/red-vial/dtm.ts)', () => {
  it('computes a monotonically non-increasing downstream river profile', () => {
    // River flows from index 0 to index 11; DTM has noisy bumps (bridges/trees)
    const stations = Array.from({ length: 12 }, (_, i) => i * 25);
    const dtmAtStation = [100, 99.6, 99, 98.5, 98.9, 97.5, 97.2, 97.6, 96.8, 96.4, 96.7, 95.9];
    const samples = stations.map((s, i) => ({ s, y: dtmAtStation[i] }));

    const prof = computeMonotoneWaterProfile(stations, samples, 100, 10);
    assert.equal(prof.length, stations.length);
    for (let i = 1; i < prof.length; i++) {
      assert.ok(
        prof[i] <= prof[i - 1] + 1e-6,
        `Perfil no monótono en índice ${i}: ${prof[i]} > ${prof[i - 1]}`
      );
    }
    assert.ok(prof[prof.length - 1] <= prof[0]);
  });

  it('is deterministic byte-for-byte, preserves shared borders, never raises, and clamps drops to 15 m on 4 real supertiles', async () => {
    const dirA = makeTmpDir('aburra-dtm-a-');
    const dirB = makeTmpDir('aburra-dtm-b-');
    try {
      const resA = await generateDtm({
        mapsRoot: MAPS_ROOT,
        outDir: dirA,
        supertiles: REAL_4_SUPERTILES,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });
      const resB = await generateDtm({
        mapsRoot: MAPS_ROOT,
        outDir: dirB,
        supertiles: REAL_4_SUPERTILES,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });

      assert.equal(resA.report.hashEntrada, resB.report.hashEntrada);
      assert.ok(resA.report.tilesProcesados >= 60, `Esperados >= 60 tiles, got ${resA.report.tilesProcesados}`);
      assert.equal(resA.report.celdasSubidas, 0);
      assert.equal(resA.report.validacion.nanCount, 0);
      assert.equal(resA.report.validacion.raisedCount, 0);
      assert.equal(resA.report.validacion.overMaxDropCount, 0);
      assert.equal(resA.report.validacion.borderDiffCount, 0);

      // Byte-for-byte determinism across all n_*.bin packs and index.json
      const filesA = readAllFilesSorted(dirA);
      const filesB = readAllFilesSorted(dirB);
      assert.deepEqual(Array.from(filesA.keys()), Array.from(filesB.keys()));
      for (const [name, bufA] of filesA.entries()) {
        const bufB = filesB.get(name)!;
        assert.equal(
          Buffer.compare(bufA, bufB),
          0,
          `Archivo ${name} difiere entre ejecuciones deterministas`
        );
      }

      // Independent border & invariant validation
      const validation = validateDtmOutput({
        mapsRoot: MAPS_ROOT,
        netDir: dirA,
        tileKeys: resA.netIndex.tiles,
      });
      assert.equal(validation.ok, true, validation.errors.join('; '));
      assert.equal(validation.borderDiffCount, 0);
      assert.equal(validation.maxBorderDiffCm, 0);
      assert.equal(validation.raisedCount, 0);
      assert.equal(validation.overMaxDropCount, 0);

      // Urban supertiles must show actual lowering
      assert.ok(resA.report.celdasBajadas > 0, 'Se esperaba que DTM bajara celdas en edificios/puentes/cauces');
      assert.ok(resA.report.bajadaGlobal.maxM <= 15.0001);

      // Verify pack target resolution matches output layout
      const sampleKey = resA.netIndex.tiles[0];
      const target = resolvePackTarget(`/maps/aburra/net/d_${sampleKey}`);
      assert.ok(target);
      assert.equal(target.packKind, 'n');
      assert.equal(target.entryName, `d_${sampleKey}`);
    } finally {
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('keeps d_ == h_ strictly outside elevated mask, urban weight, and water banks', async () => {
    const tmpMaps = makeTmpDir('aburra-dtm-syn-');
    const tmpOut = makeTmpDir('aburra-dtm-syn-out-');
    try {
      const packsDir = path.join(tmpMaps, 'packs');
      fs.mkdirSync(packsDir, { recursive: true });

      const tileSize = 500;
      const spacing = 4;
      const n = 126;
      const heightBase = 1300;
      const manifest = {
        version: 1,
        origin: { lat: 6.2175, lng: -75.59 },
        tileSize,
        gridOriginXZ: { minX: 0, minZ: 0 },
        cols: 2,
        rows: 1,
        heightBase,
        heightSpacing: spacing,
        regions: [{ id: 'test', nombre: 'Test', tiles: ['0_0', '1_0'] }],
        municipalities: ['Medellín'],
        barrios: ['Centro'],
        tiles: {
          '0_0': { region: 'test', bytes: 1000, buildings: 1, roads: 0, minY: 1500, maxY: 1520 },
          '1_0': { region: 'test', bytes: 1000, buildings: 0, roads: 0, minY: 1500, maxY: 1520 },
        },
        attribution: [],
      };
      fs.writeFileSync(path.join(tmpMaps, 'manifest.json'), JSON.stringify(manifest), 'utf8');

      // Tile 0_0 has a tall 12 m bump at center (x=0, z=0) covered by a building footprint.
      // Tile 1_0 has a tall 12 m bump at its far east side (local x=+150, z=0) with NO buildings, bridges, rail, or water.
      const makeGrid = (bumpLocalX: number): Uint8Array => {
        const buf = new Uint8Array(n * n * 2);
        const dv = new DataView(buf.buffer);
        for (let rz = 0; rz < n; rz++) {
          for (let cx = 0; cx < n; cx++) {
            const lx = -250 + cx * spacing;
            const lz = -250 + rz * spacing;
            const dist = Math.hypot(lx - bumpLocalX, lz);
            const hM = 200 + (dist <= 16 ? 12 : 0); // 1500 m base + bump
            dv.setInt16((rz * n + cx) * 2, Math.round(hM * 10), true);
          }
        }
        return new Uint8Array(zlib.gzipSync(buf));
      };

      const makeTile = (ix: number, hasBuilding: boolean): Uint8Array => {
        const tile: TileData = {
          id: `${ix}_0`,
          ix,
          iz: 0,
          centerX: ix * tileSize + tileSize * 0.5,
          centerZ: tileSize * 0.5,
          region: 'test',
          renderRoads: [],
          graphEdges: [],
          buildings: hasBuilding
            ? [
                {
                  osmId: 1,
                  styleCode: 0,
                  floors: 4,
                  heightDm: 120,
                  baseYdm: 2000,
                  name: 'TestBldg',
                  polyDm: [-160, -160, 160, -160, 160, 160, -160, 160],
                },
              ]
            : [],
          water: [],
          green: [],
          rail: [],
          pois: [],
          boundaryGrid: {
            cellSizeM: 50,
            cols: 10,
            rows: 10,
            municipalityIds: new Array(100).fill(0),
            barrioIds: new Array(100).fill(0),
          },
        };
        return new Uint8Array(zlib.gzipSync(Buffer.from(JSON.stringify(tile), 'utf8')));
      };

      const packBytes = encodeMapPack([
        { name: 'tiles/t_0_0.json.gz', data: makeTile(0, true) },
        { name: 'tiles/h_0_0.bin.gz', data: makeGrid(0) },
        { name: 'tiles/t_1_0.json.gz', data: makeTile(1, false) },
        { name: 'tiles/h_1_0.bin.gz', data: makeGrid(150) },
      ]);
      fs.writeFileSync(path.join(packsDir, 'p_0_0.bin'), packBytes);

      const res = await generateDtm({
        mapsRoot: tmpMaps,
        outDir: tmpOut,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });

      const outPack = parseMapPack(fs.readFileSync(path.join(tmpOut, 'n_0_0.bin')));
      const d0Bytes = zlib.gunzipSync(readMapPackEntryCopy(outPack, 'd_0_0')!);
      const d1Bytes = zlib.gunzipSync(readMapPackEntryCopy(outPack, 'd_1_0')!);
      const d0 = decodeDtmGrid(new Uint8Array(d0Bytes), n, heightBase, res.netIndex.tileOffsetsCm['0_0'] ?? 0);
      const d1 = decodeDtmGrid(new Uint8Array(d1Bytes), n, heightBase, res.netIndex.tileOffsetsCm['1_0'] ?? 0);

      const h0 = decodeHeightGrid(new Uint8Array(zlib.gunzipSync(readMapPackEntryCopy(parseMapPack(packBytes), 'tiles/h_0_0.bin.gz')!)), n, heightBase);
      const h1 = decodeHeightGrid(new Uint8Array(zlib.gunzipSync(readMapPackEntryCopy(parseMapPack(packBytes), 'tiles/h_1_0.bin.gz')!)), n, heightBase);

      // Inside tile 0_0 building bump (center), DTM must lower significantly
      const centerIdx = 62 * n + 62;
      assert.ok(h0.heightsY[centerIdx] - d0.heightsY[centerIdx] > 5, 'El edificio debe bajarse en el DTM');

      // Across ALL of tile 1_0 (outside elevated mask, urban weight 0, no water), d_ == h_ strictly
      for (let i = 0; i < n * n; i++) {
        assert.equal(
          Math.round(d1.heightsY[i] * 100),
          Math.round(h1.heightsY[i] * 100),
          `Celda fuera de máscara cambió en índice ${i}: d=${d1.heightsY[i]} vs h=${h1.heightsY[i]}`
        );
      }

      // Shared border between 0_0 (col 125) and 1_0 (col 0) must be identical
      for (let r = 0; r < n; r++) {
        assert.equal(
          Math.round(d0.heightsY[r * n + (n - 1)] * 100),
          Math.round(d1.heightsY[r * n + 0] * 100)
        );
      }
    } finally {
      fs.rmSync(tmpMaps, { recursive: true, force: true });
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('integrates cleanly with TileStreamer (fallback without net/, loads d_ with net/, toggles via setUseDtm) and auditor I16', async () => {
    const tmpMaps = makeTmpDir('aburra-dtm-stream-');
    try {
      const packsDir = path.join(tmpMaps, 'packs');
      const netDir = path.join(tmpMaps, 'net');
      fs.mkdirSync(packsDir, { recursive: true });
      fs.mkdirSync(netDir, { recursive: true });

      const tileSize = 500;
      const spacing = 4;
      const n = 126;
      const heightBase = 1300;
      const manifest = {
        version: 1,
        origin: { lat: 6.2175, lng: -75.59 },
        tileSize,
        gridOriginXZ: { minX: 0, minZ: 0 },
        cols: 1,
        rows: 1,
        heightBase,
        heightSpacing: spacing,
        regions: [{ id: 't', nombre: 'T', tiles: ['0_0'] }],
        municipalities: ['Medellín'],
        barrios: ['Test'],
        tiles: { '0_0': { region: 't', bytes: 1000, buildings: 4, roads: 0, minY: 1500, maxY: 1515 } },
        attribution: [],
      };
      fs.writeFileSync(path.join(tmpMaps, 'manifest.json'), JSON.stringify(manifest), 'utf8');

      // Rough DSM with alternating +6 m spikes under buildings
      const hBuf = new Uint8Array(n * n * 2);
      const hDv = new DataView(hBuf.buffer);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const spike = (r + c) % 2 === 0 ? 4 : 0;
          hDv.setInt16((r * n + c) * 2, Math.round((200 + spike) * 10), true);
        }
      }
      const tile: TileData = {
        id: '0_0',
        ix: 0,
        iz: 0,
        centerX: 250,
        centerZ: 250,
        region: 't',
        renderRoads: [],
        graphEdges: [],
        buildings: [
          { osmId: 1, styleCode: 0, floors: 2, heightDm: 60, baseYdm: 2000, name: 'B1', polyDm: [-200, -200, 0, -200, 0, 0, -200, 0] },
          { osmId: 2, styleCode: 0, floors: 2, heightDm: 60, baseYdm: 2000, name: 'B2', polyDm: [50, -200, 200, -200, 200, 0, 50, 0] },
          { osmId: 3, styleCode: 0, floors: 2, heightDm: 60, baseYdm: 2000, name: 'B3', polyDm: [-200, 50, 0, 50, 0, 200, -200, 200] },
          { osmId: 4, styleCode: 0, floors: 2, heightDm: 60, baseYdm: 2000, name: 'B4', polyDm: [50, 50, 200, 50, 200, 200, 50, 200] },
        ],
        water: [],
        green: [],
        rail: [],
        pois: [],
        boundaryGrid: { cellSizeM: 50, cols: 10, rows: 10, municipalityIds: new Array(100).fill(0), barrioIds: new Array(100).fill(0) },
      };
      const packBytes = encodeMapPack([
        { name: 'tiles/t_0_0.json.gz', data: new Uint8Array(zlib.gzipSync(Buffer.from(JSON.stringify(tile)))) },
        { name: 'tiles/h_0_0.bin.gz', data: new Uint8Array(zlib.gzipSync(hBuf)) },
      ]);
      fs.writeFileSync(path.join(packsDir, 'p_0_0.bin'), packBytes);
      const farPackBytes = encodeMapPack([
        {
          name: 'lod/l_0_0.json.gz',
          data: new Uint8Array(
            zlib.gzipSync(Buffer.from(JSON.stringify({ id: '0_0', sx: 0, sz: 0, centerX: 1000, centerZ: 1000, volumes: [] })))
          ),
        },
      ]);
      fs.writeFileSync(path.join(packsDir, 'f_0_0.bin'), farPackBytes);

      const makeLocalStreamer = (rootDir: string) =>
        new TileStreamer({
          baseUrl: '/maps/aburra',
          preset: 'low',
          disableWorker: true,
          fetchBytes: async (url) => {
            const rel = url.replace(/^\/maps\/aburra\//, '');
            const buf = fs.readFileSync(path.join(rootDir, rel));
            return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          },
        });

      // 1) Without net/index.json -> silent fallback to h_
      const sFallback = makeLocalStreamer(tmpMaps);
      await sFallback.init({ loadBaseIndex: false, loadGraph: false });
      assert.equal(sFallback.getNetIndex(), null);
      assert.equal(sFallback.isUsingDtm(), false);
      sFallback.update(250, 250);
      await sFallback.waitForIdle();
      const fallbackGrid = sFallback.getHeightGrid('0_0');
      assert.ok(fallbackGrid);
      assert.equal(Boolean(fallbackGrid.isDtm), false);
      assert.equal(sFallback.getStats().errorCount, 0);
      sFallback.dispose();

      // 2) Generate DTM into net/ -> TileStreamer loads d_, toggles cleanly, and auditor I16 uses d_
      await generateDtm({
        mapsRoot: tmpMaps,
        outDir: netDir,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });

      const sDtm = makeLocalStreamer(tmpMaps);
      await sDtm.init({ loadBaseIndex: false, loadGraph: false });
      assert.ok(sDtm.getNetIndex());
      assert.equal(sDtm.isUsingDtm(), true);
      sDtm.update(250, 250);
      await sDtm.waitForIdle();
      const dtmGrid = sDtm.getHeightGrid('0_0')!;
      assert.equal(dtmGrid.isDtm, true);
      const dtmHash = sDtm.getTileSourceHash('0_0');
      assert.ok(dtmHash.includes('_dtm:'));

      // Toggle off -> switches to DSM h_
      assert.equal(sDtm.setUseDtm(false), true);
      sDtm.update(250, 250);
      await sDtm.waitForIdle();
      const dsmGrid = sDtm.getHeightGrid('0_0')!;
      assert.equal(Boolean(dsmGrid.isDtm), false);
      assert.notEqual(sDtm.getTileSourceHash('0_0'), dtmHash);

      // Auditor I16 computes real reduction when dsmGrid and dtmGrid are provided
      const loadedTile = sDtm.getTile('0_0')!;
      const bundle = buildTileNearGeometryBundle(loadedTile, dtmGrid, tileSize, spacing, {}, null);
      const auditRes = auditTileBundle(loadedTile, dtmGrid, bundle, tileSize, spacing, {}, { dsmGrid, dtmGrid });
      assert.ok(auditRes.counts.i16UrbanWindowCount > 0);
      assert.equal(auditRes.counts.i16DtmWindowCount, auditRes.counts.i16UrbanWindowCount);
      assert.ok(
        auditRes.counts.i16DtmStdDevSum < auditRes.counts.i16DsmStdDevSum,
        `DTM debería ser más suave que DSM: ${auditRes.counts.i16DtmStdDevSum} vs ${auditRes.counts.i16DsmStdDevSum}`
      );

      // Manifest sanity
      const parsedM = parseAburraManifest(manifest);
      assert.equal(parsedM.heightBase, 1300);
      sDtm.dispose();
    } finally {
      fs.rmSync(tmpMaps, { recursive: true, force: true });
    }
  });
});
