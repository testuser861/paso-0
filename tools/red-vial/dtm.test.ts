import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  applyDropToHeightGrid,
  decodeDropGrid,
  decodeHeightGrid,
  parseAburraManifest,
  parseTileData,
} from '../../src/world/streaming/aburraReaders';
import { buildTileNearGeometryBundle } from '../../src/world/streaming/aburraGeometry';
import {
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  resolvePackTarget,
} from '../../src/world/streaming/mapPacks';
import { auditTileBundle } from '../../src/world/streaming/redVialAudit';
import { TileStreamer } from '../../src/world/streaming/TileStreamer';
import type { TileData } from '../../src/world/streaming/types';
import {
  computeCumulativeDownstreamWaterProfile,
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

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

describe('Phase 1 DTM — Laplace harmonic fill (tools/red-vial/dtm.ts)', () => {
  it('computes a smoothed monotonically non-increasing cumulative downstream river profile', () => {
    const stations = Array.from({ length: 16 }, (_, i) => i * 10);
    const dsmAtStation = [
      100, 99.7, 99.2, 99.8, 98.4, 98.9, 97.6, 97.2,
      98.5, 96.8, 96.3, 97.0, 96.0, 95.8, 96.1, 95.2,
    ];
    const prof = computeCumulativeDownstreamWaterProfile(stations, dsmAtStation, 10);
    assert.equal(prof.length, stations.length);
    for (let i = 1; i < prof.length; i++) {
      assert.ok(
        prof[i] <= prof[i - 1] + 1e-6,
        `Perfil no monótono en índice ${i}: ${prof[i]} > ${prof[i - 1]}`
      );
    }
    assert.ok(prof[prof.length - 1] < prof[0]);
  });

  it('produces zero drop outside rivers on real mountain tile 0_21', () => {
    const outDir = makeTmpDir('aburra-dtm-0-21-');
    try {
      const res = generateDtm({
        mapsRoot: MAPS_ROOT,
        outDir,
        supertiles: ['0_5'],
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });

      assert.equal(res.report.porcentajeBajadaFueraDeMyBordeYCauce, 0);
      assert.equal(res.report.celdasSubidas, 0);
      assert.equal(res.report.validacion.borderDiffCount, 0);

      // Load real tile 0_21 and its generated drop grid b_0_21
      const manifest = parseAburraManifest(fs.readFileSync(path.join(MAPS_ROOT, 'manifest.json'), 'utf8'));
      const n = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
      const span = manifest.packLayout?.nearBundleSpan;
      const srcPackName =
        span && span > 1 ? `r_${Math.floor(0 / span)}_${Math.floor(5 / span)}.bin` : 'p_0_5.bin';
      const srcPack = parseMapPack(fs.readFileSync(path.join(MAPS_ROOT, 'packs', srcPackName)));
      const tileRaw = readMapPackEntryCopy(srcPack, 'tiles/t_0_21.json.gz');
      assert.ok(tileRaw, `Se esperaba tiles/t_0_21.json.gz en ${srcPackName}`);
      const tile021 = parseTileData(zlib.gunzipSync(tileRaw).toString('utf8'));
      assert.equal(tile021.buildings.length, 0);
      assert.equal(tile021.rail.length, 0);
      assert.equal(tile021.renderRoads.filter((r) => r.bridge).length, 0);

      const netPack = parseMapPack(fs.readFileSync(path.join(outDir, 'n_0_5.bin')));
      const bRaw = readMapPackEntryCopy(netPack, 'b_0_21');
      assert.ok(bRaw, 'Se esperaba b_0_21 en n_0_5.bin');
      const dropsCm = decodeDropGrid(new Uint8Array(zlib.gunzipSync(bRaw)), n);

      // Check every cell outside the water corridor across 0_21 and its immediate neighbors
      // (a river in neighbor 0_22 crosses near the shared south border rz=125)
      const waterSources: Array<{ offX: number; offZ: number; water: typeof tile021.water }> = [
        { offX: 0, offZ: 0, water: tile021.water },
      ];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nRaw = readMapPackEntryCopy(srcPack, `tiles/t_${0 + dx}_${21 + dz}.json.gz`);
          if (!nRaw) continue;
          const nt = parseTileData(zlib.gunzipSync(nRaw).toString('utf8'));
          waterSources.push({ offX: dx * manifest.tileSize, offZ: dz * manifest.tileSize, water: nt.water });
        }
      }

      const half = manifest.tileSize * 0.5;
      let nonZeroOutsideWater = 0;
      for (let rz = 0; rz < n; rz++) {
        const lz = -half + rz * manifest.heightSpacing;
        for (let cx = 0; cx < n; cx++) {
          const lx = -half + cx * manifest.heightSpacing;
          const drop = dropsCm[rz * n + cx];
          if (drop === 0) continue;

          let nearWater = false;
          for (const ws of waterSources) {
            for (const w of ws.water) {
              const margin = Math.max(0.5, w.widthDm * 0.05) + 6 + manifest.heightSpacing;
              const pts = w.ptsDm;
              for (let k = 0; k + 3 < pts.length; k += 2) {
                const d = distToSegment(
                  lx,
                  lz,
                  ws.offX + pts[k] * 0.1,
                  ws.offZ + pts[k + 1] * 0.1,
                  ws.offX + pts[k + 2] * 0.1,
                  ws.offZ + pts[k + 3] * 0.1
                );
                if (d <= margin) {
                  nearWater = true;
                  break;
                }
              }
              if (nearWater) break;
            }
            if (nearWater) break;
          }
          if (!nearWater) {
            nonZeroOutsideWater++;
          }
        }
      }
      assert.equal(
        nonZeroOutsideWater,
        0,
        `Tile 0_21 tuvo ${nonZeroOutsideWater} celdas con bajada > 0 fuera del cauce`
      );
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('reproduces a 30% sloped plane under a synthetic 10 m building with error < 0.3 m', () => {
    const tmpMaps = makeTmpDir('aburra-dtm-slope-');
    const tmpOut = makeTmpDir('aburra-dtm-slope-out-');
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
        cols: 1,
        rows: 1,
        heightBase,
        heightSpacing: spacing,
        regions: [{ id: 'test', nombre: 'Test', tiles: ['0_0'] }],
        municipalities: ['Medellín'],
        barrios: ['Ladera'],
        tiles: {
          '0_0': { region: 'test', bytes: 1000, buildings: 1, roads: 0, minY: 1400, maxY: 1600 },
        },
        attribution: [],
      };
      fs.writeFileSync(path.join(tmpMaps, 'manifest.json'), JSON.stringify(manifest), 'utf8');

      // Building footprint: [-20, 20] x [-16, 16] m
      const bMinX = -20;
      const bMaxX = 20;
      const bMinZ = -16;
      const bMaxZ = 16;

      // Ground plane: 30% slope along X => y(x) = 200 + 0.3 * x (relative to heightBase)
      const hBuf = new Uint8Array(n * n * 2);
      const hDv = new DataView(hBuf.buffer);
      for (let rz = 0; rz < n; rz++) {
        const lz = -tileSize * 0.5 + rz * spacing;
        for (let cx = 0; cx < n; cx++) {
          const lx = -tileSize * 0.5 + cx * spacing;
          const planeY = 200 + 0.3 * lx;
          const insideBldg = lx >= bMinX && lx <= bMaxX && lz >= bMinZ && lz <= bMaxZ;
          const dsmRel = planeY + (insideBldg ? 10 : 0);
          hDv.setInt16((rz * n + cx) * 2, Math.round(dsmRel * 10), true);
        }
      }

      const tile: TileData = {
        id: '0_0',
        ix: 0,
        iz: 0,
        centerX: tileSize * 0.5,
        centerZ: tileSize * 0.5,
        region: 'test',
        renderRoads: [],
        graphEdges: [],
        buildings: [
          {
            osmId: 101,
            styleCode: 0,
            floors: 3,
            heightDm: 100, // 10 m
            baseYdm: 2000,
            name: 'EdificioLadera',
            polyDm: [
              bMinX * 10, bMinZ * 10,
              bMaxX * 10, bMinZ * 10,
              bMaxX * 10, bMaxZ * 10,
              bMinX * 10, bMaxZ * 10,
            ],
          },
        ],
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

      const hGz = new Uint8Array(zlib.gzipSync(hBuf));
      const packBytes = encodeMapPack([
        { name: 'tiles/t_0_0.json.gz', data: new Uint8Array(zlib.gzipSync(Buffer.from(JSON.stringify(tile), 'utf8'))) },
        { name: 'tiles/h_0_0.bin.gz', data: hGz },
      ]);
      fs.writeFileSync(path.join(packsDir, 'p_0_0.bin'), packBytes);

      const res = generateDtm({
        mapsRoot: tmpMaps,
        outDir: tmpOut,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });

      assert.equal(res.report.celdasSubidas, 0);
      assert.equal(res.report.porcentajeBajadaFueraDeMyBordeYCauce, 0);

      const outPack = parseMapPack(fs.readFileSync(path.join(tmpOut, 'n_0_0.bin')));
      const dropsCm = decodeDropGrid(new Uint8Array(zlib.gunzipSync(readMapPackEntryCopy(outPack, 'b_0_0')!)), n);
      const dsmGrid = decodeHeightGrid(hBuf, n, heightBase);
      const dtmGrid = applyDropToHeightGrid(dsmGrid, dropsCm);

      let maxErrInsideM = 0;
      let checkedInside = 0;
      let nonZeroFarOutside = 0;
      for (let rz = 0; rz < n; rz++) {
        const lz = -tileSize * 0.5 + rz * spacing;
        for (let cx = 0; cx < n; cx++) {
          const lx = -tileSize * 0.5 + cx * spacing;
          const idx = rz * n + cx;
          const truePlaneY = 200 + 0.3 * lx; // gameY is relative to heightBase
          const insideBldg = lx >= bMinX && lx <= bMaxX && lz >= bMinZ && lz <= bMaxZ;
          if (insideBldg) {
            checkedInside++;
            const err = Math.abs(dtmGrid.heightsY[idx] - truePlaneY);
            if (err > maxErrInsideM) maxErrInsideM = err;
          } else {
            // Outside building (4 m dilation) + border feather (8 m) = 12 m from footprint edge (+ 1 cell margin)
            const dx = Math.max(0, bMinX - lx, lx - bMaxX);
            const dz = Math.max(0, bMinZ - lz, lz - bMaxZ);
            if (Math.hypot(dx, dz) > 16 && dropsCm[idx] !== 0) {
              nonZeroFarOutside++;
            }
          }
        }
      }

      assert.ok(checkedInside > 40, `Esperadas > 40 celdas bajo el edificio, got ${checkedInside}`);
      assert.ok(
        maxErrInsideM < 0.3,
        `Error máximo bajo el edificio en ladera 30%: ${maxErrInsideM.toFixed(4)} m (meta < 0.3 m)`
      );
      assert.equal(nonZeroFarOutside, 0, 'No debe haber bajadas fuera de M + borde');
    } finally {
      fs.rmSync(tmpMaps, { recursive: true, force: true });
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('is deterministic byte-for-byte, preserves shared borders, never raises, attributes causes, and stays well under 8 MB on 4 real supertiles', () => {
    const dirA = makeTmpDir('aburra-dtm-a-');
    const dirB = makeTmpDir('aburra-dtm-b-');
    try {
      const resA = generateDtm({
        mapsRoot: MAPS_ROOT,
        outDir: dirA,
        supertiles: REAL_4_SUPERTILES,
        fechaGeneracion: FIXED_FECHA,
        skipReports: true,
        quiet: true,
      });
      const resB = generateDtm({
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
      assert.equal(resA.report.porcentajeBajadaFueraDeMyBordeYCauce, 0);
      assert.equal(resA.report.validacion.nanCount, 0);
      assert.equal(resA.report.validacion.raisedCount, 0);
      assert.equal(resA.report.validacion.borderDiffCount, 0);

      // No tileOffsetsCm in net/index.json (format v2 stores uint16 cm drops)
      const rawIndex = JSON.parse(fs.readFileSync(path.join(dirA, 'index.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(rawIndex.version, 2);
      assert.equal('tileOffsetsCm' in rawIndex, false);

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

      // Independent border, size & invariant validation
      const validation = validateDtmOutput({
        mapsRoot: MAPS_ROOT,
        netDir: dirA,
        tileKeys: resA.netIndex.tiles,
        maxNetMb: 8,
      });
      assert.equal(validation.ok, true, validation.errors.join('; '));
      assert.equal(validation.borderDiffCount, 0);
      assert.equal(validation.maxBorderDiffCm, 0);
      assert.equal(validation.raisedCount, 0);
      assert.ok(validation.totalMb <= 8, `Tamaño ${validation.totalMb.toFixed(2)} MB supera 8 MB`);

      // Urban supertiles must show actual lowering and report breakdown by object type + top 20 causes
      assert.ok(resA.report.celdasBajadas > 0);
      const tipos = new Set(resA.report.porTipoObjeto.map((t) => t.tipo));
      for (const reqTipo of ['edificio', 'puente', 'viaducto', 'cauce', 'borde'] as const) {
        assert.ok(tipos.has(reqTipo), `Falta tipo ${reqTipo} en porTipoObjeto`);
      }
      assert.equal(resA.report.top20Bajadas.length, 20);
      for (const c of resA.report.top20Bajadas) {
        assert.notEqual(c.causa.tipo, 'ninguno');
        assert.ok(c.causa.osmId > 0 || c.causa.tipo === 'borde', `Top drop sin osmId válido: ${JSON.stringify(c)}`);
      }

      // Verify pack target resolution matches output layout (b_*)
      const sampleKey = resA.netIndex.tiles[0];
      const target = resolvePackTarget(`/maps/aburra/net/b_${sampleKey}`);
      assert.ok(target);
      assert.equal(target.packKind, 'n');
      assert.equal(target.entryName, `b_${sampleKey}`);
    } finally {
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('integrates cleanly with TileStreamer (fallback without net/, loads b_ with net/, toggles via setUseDtm) and auditor I16', async () => {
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

      // Rough DSM with alternating +4 m spikes under buildings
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

      // 2) Generate DTM drop grids into net/ -> TileStreamer loads h_ + b_, computes h_ - b_/100, toggles cleanly
      generateDtm({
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
      assert.ok(dtmHash.includes('dtm:'));

      // Toggle off -> switches to DSM h_
      assert.equal(sDtm.setUseDtm(false), true);
      sDtm.update(250, 250);
      await sDtm.waitForIdle();
      const dsmGrid = sDtm.getHeightGrid('0_0')!;
      assert.equal(Boolean(dsmGrid.isDtm), false);
      assert.notEqual(sDtm.getTileSourceHash('0_0'), dtmHash);

      // Verify DTM = h_ - b_/100 never raises
      for (let i = 0; i < dtmGrid.heightsY.length; i++) {
        assert.ok(dtmGrid.heightsY[i] <= dsmGrid.heightsY[i] + 1e-4);
      }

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

      // Toggle back on -> restores DTM
      assert.equal(sDtm.setUseDtm(true), true);
      sDtm.update(250, 250);
      await sDtm.waitForIdle();
      assert.equal(sDtm.getHeightGrid('0_0')?.isDtm, true);

      const parsedM = parseAburraManifest(manifest);
      assert.equal(parsedM.heightBase, 1300);
      sDtm.dispose();
    } finally {
      fs.rmSync(tmpMaps, { recursive: true, force: true });
    }
  });
});
