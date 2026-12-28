import fs from 'node:fs';
import path from 'node:path';
import { buildTileNearGeometryBundle, type NeighborHeightGrids, type NeighborTileData } from './src/world/streaming/aburraGeometry';
import { TileStreamer } from './src/world/streaming/TileStreamer';
import { decodeHeightBytes, decodeTileBytes } from './src/world/streaming/aburraReaders';
import { createPackAwareFetchBytes } from './src/world/streaming/mapPacks';
import { computeRequiredBridgeWorldBBox, type BridgeWorldContext, type BridgeWorldTileEntry, type SolvedBridgeGroup } from './src/world/streaming/bridgeSolver';
import type { DecodedHeightGrid, TileData } from './src/world/streaming/types';

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');
const parseKey = (k: string): [number, number] => { const i = k.indexOf('_'); return [Number(k.slice(0, i)), Number(k.slice(i + 1))]; };
const packFetch = createPackAwareFetchBytes(async (url) => {
  const buf = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, '')));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});
const offRing = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();
async function loadRaw(streamer: TileStreamer, key: string) {
  const st = streamer.getTile(key), sg = streamer.getHeightGrid(key);
  if (st && sg) return { tile: st, grid: sg };
  if (offRing.has(key)) return offRing.get(key)!;
  const m = streamer.getManifest()!;
  if (!m.tiles[key]) return null;
  const sps = Math.round(m.tileSize / m.heightSpacing) + 1;
  const [tb, hb] = await Promise.all([packFetch(`/maps/aburra/tiles/t_${key}.json.gz`), packFetch(`/maps/aburra/tiles/h_${key}.bin.gz`)]);
  const e = { tile: await decodeTileBytes(tb), grid: await decodeHeightBytes(hb, sps, m.heightBase) };
  offRing.set(key, e);
  return e;
}

function sampleTris(layer: any, qx: number, qz: number, eps = 0.02): Array<{ y: number; ny: number }> {
  if (!layer) return [];
  const { positions: pos, normals: norm } = layer;
  const out: Array<{ y: number; ny: number }> = [];
  for (let i = 0; i < pos.length; i += 9) {
    const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
    if (ny < 0.7) continue;
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
    const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
    const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
    if (qx < Math.min(ax, bx, cx) - eps || qx > Math.max(ax, bx, cx) + eps) continue;
    if (qz < Math.min(az, bz, cz) - eps || qz > Math.max(az, bz, cz) + eps) continue;
    const v0x = bx - ax, v0z = bz - az, v1x = cx - ax, v1z = cz - az;
    const denom = v0x * v1z - v1x * v0z;
    if (Math.abs(denom) < 1e-6) continue;
    const v2x = qx - ax, v2z = qz - az;
    const wB = (v2x * v1z - v1x * v2z) / denom;
    const wC = (v0x * v2z - v2x * v0z) / denom;
    const wA = 1 - wB - wC;
    if (wA >= -0.02 && wB >= -0.02 && wC >= -0.02) out.push({ y: +(wA * ay + wB * by + wC * cy).toFixed(3), ny: +ny.toFixed(2) });
  }
  return out;
}

function nearRoads(tile: TileData, dir: 'east' | 'south', isA: boolean, al: number, half: number, radius = 12) {
  const bPerp = isA ? half : -half;
  const qx = dir === 'east' ? bPerp : al;
  const qz = dir === 'east' ? al : bPerp;
  const res: any[] = [];
  for (const r of tile.renderRoads) {
    const pts = r.ptsDm;
    const n = pts.length >> 1;
    let bestD = Infinity, bestSeg: any = null;
    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2] * 0.1, az = pts[k * 2 + 1] * 0.1;
      const bx = pts[(k + 1) * 2] * 0.1, bz = pts[(k + 1) * 2 + 1] * 0.1;
      const vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz;
      const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((qx - ax) * vx + (qz - az) * vz) / l2)) : 0;
      const d = Math.hypot(qx - (ax + vx * t), qz - (az + vz * t));
      if (d < bestD) { bestD = d; bestSeg = { k, n, a: [+ax.toFixed(2), +az.toFixed(2)], b: [+bx.toFixed(2), +bz.toFixed(2)] }; }
    }
    if (bestD <= radius) {
      res.push({ osm: r.osmId, cls: r.roadClass, w: r.widthM, br: !!r.bridge, tu: !!r.tunnel, layer: r.layer, d: +bestD.toFixed(2), ...bestSeg });
    }
  }
  return res.sort((a, b) => a.d - b.d).slice(0, 6);
}

async function main() {
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra', preset: 'high', disableWorker: true,
    fetchBytes: async (url) => { const b = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, ''))); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); },
  });
  await streamer.init();
  const m = streamer.getManifest()!;
  const ts = m.tileSize, half = ts * 0.5;
  const bridgeCache = new Map<string, SolvedBridgeGroup>();
  const cache = new Map<string, any>();
  const get = async (key: string) => {
    if (cache.has(key)) return cache.get(key);
    const [tx, tz] = parseKey(key);
    streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
    await streamer.waitForIdle();
    const tile = streamer.getTile(key)!, grid = streamer.getHeightGrid(key)!;
    const ng: NeighborHeightGrids = { north: streamer.getHeightGrid(`${tx}_${tz-1}`), south: streamer.getHeightGrid(`${tx}_${tz+1}`), west: streamer.getHeightGrid(`${tx-1}_${tz}`), east: streamer.getHeightGrid(`${tx+1}_${tz}`), nw: streamer.getHeightGrid(`${tx-1}_${tz-1}`), ne: streamer.getHeightGrid(`${tx+1}_${tz-1}`), sw: streamer.getHeightGrid(`${tx-1}_${tz+1}`), se: streamer.getHeightGrid(`${tx+1}_${tz+1}`) };
    const nt: NeighborTileData = { north: streamer.getTile(`${tx}_${tz-1}`), south: streamer.getTile(`${tx}_${tz+1}`), west: streamer.getTile(`${tx-1}_${tz}`), east: streamer.getTile(`${tx+1}_${tz}`), nw: streamer.getTile(`${tx-1}_${tz-1}`), ne: streamer.getTile(`${tx+1}_${tz-1}`), sw: streamer.getTile(`${tx-1}_${tz+1}`), se: streamer.getTile(`${tx+1}_${tz+1}`) };
    const nDirs: Array<keyof NeighborTileData> = ['north','south','west','east','nw','ne','sw','se'];
    const reqBbox = computeRequiredBridgeWorldBBox(tile, tile.centerX, tile.centerZ, undefined, nDirs.map(d => nt[d]).filter(Boolean).map(t => ({ tile: t!, centerX: t!.centerX, centerZ: t!.centerZ })));
    let ctx: BridgeWorldContext | null = null;
    if (reqBbox) {
      const tilesMap = new Map<string, BridgeWorldTileEntry>();
      tilesMap.set(key, { key, centerX: tile.centerX, centerZ: tile.centerZ, tile, grid });
      for (const d of nDirs) { const t = nt[d], g = ng[d]; if (t && g) tilesMap.set(t.id || `${t.ix}_${t.iz}`, { key: t.id || `${t.ix}_${t.iz}`, centerX: t.centerX, centerZ: t.centerZ, tile: t, grid: g }); }
      const toFetch: string[] = [];
      for (let iz = Math.max(0, Math.floor((reqBbox.minZ - m.gridOriginXZ.minZ)/ts)); iz <= Math.min(m.rows-1, Math.floor((reqBbox.maxZ - m.gridOriginXZ.minZ)/ts)); iz++)
        for (let ix = Math.max(0, Math.floor((reqBbox.minX - m.gridOriginXZ.minX)/ts)); ix <= Math.min(m.cols-1, Math.floor((reqBbox.maxX - m.gridOriginXZ.minX)/ts)); ix++) {
          const k = `${ix}_${iz}`; if (!tilesMap.has(k) && m.tiles[k]) toFetch.push(k);
        }
      const loaded = await Promise.all(toFetch.map(k => loadRaw(streamer, k)));
      for (let i = 0; i < toFetch.length; i++) if (loaded[i]) tilesMap.set(toFetch[i], { key: toFetch[i], centerX: loaded[i]!.tile.centerX, centerZ: loaded[i]!.tile.centerZ, tile: loaded[i]!.tile, grid: loaded[i]!.grid });
      ctx = { tiles: tilesMap, tileSizeM: ts, heightSpacingM: m.heightSpacing, globalGraph: streamer.getGraph(), groupCache: bridgeCache };
    }
    const bundle = buildTileNearGeometryBundle(tile, grid, ts, m.heightSpacing, ng, streamer.getGraph(), nt, ctx, 'clasico', false, true);
    const e = { tile, bundle };
    cache.set(key, e);
    return e;
  };

  const cases: Array<{ kind: string; a: string; b: string; dir: 'east' | 'south'; al: number }> = [
    { kind: 'SHAPE 28.75m A_only', a: '10_63', b: '10_64', dir: 'south', al: -233 },
    { kind: 'SHAPE 15.75m B_only', a: '22_46', b: '22_47', dir: 'south', al: -56 },
    { kind: 'SHAPE 14.25m B_only', a: '21_44', b: '21_45', dir: 'south', al: -236 },
    { kind: 'SHAPE 12.75m B_only', a: '14_25', b: '15_25', dir: 'east', al: -24 },
    { kind: 'SHAPE 10.25m A_only', a: '18_34', b: '18_35', dir: 'south', al: 238 },
    { kind: 'SHAPE 9.75m B_only', a: '18_34', b: '19_34', dir: 'east', al: 78 },
    { kind: 'SHAPE 9.5m A_only', a: '15_30', b: '16_30', dir: 'east', al: -14 },
    { kind: 'SHAPE 5.5m A_only', a: '20_40', b: '21_40', dir: 'east', al: -16 },
    { kind: 'SHAPE 4.25m A_only', a: '17_22', b: '18_22', dir: 'east', al: 22 },
    { kind: 'HEIGHT 6.944m', a: '10_22', b: '10_23', dir: 'south', al: 245 },
    { kind: 'HEIGHT 1.656m', a: '14_25', b: '14_26', dir: 'south', al: -249 },
    { kind: 'HEIGHT -1.646m', a: '22_46', b: '23_46', dir: 'east', al: -170 },
    { kind: 'HEIGHT 1.504m', a: '14_25', b: '14_26', dir: 'south', al: -194 },
    { kind: 'HEIGHT -1.118m', a: '17_22', b: '18_22', dir: 'east', al: -24 },
    { kind: 'HEIGHT 1.092m', a: '21_16', b: '22_16', dir: 'east', al: -162 },
    { kind: 'HEIGHT -1.006m', a: '14_25', b: '15_25', dir: 'east', al: -232 },
    { kind: 'HEIGHT -0.958m', a: '19_45', b: '19_46', dir: 'south', al: -208 },
  ];

  for (const c of cases) {
    const A = await get(c.a), B = await get(c.b);
    const qAx = c.dir === 'east' ? half - 0.05 : c.al;
    const qAz = c.dir === 'east' ? c.al : half - 0.05;
    const qBx = c.dir === 'east' ? -half + 0.05 : c.al;
    const qBz = c.dir === 'east' ? c.al : -half + 0.05;
    console.log(`\n=== ${c.kind} | ${c.a}|${c.b}(${c.dir}) al=${c.al} ===`);
    console.log(`  A sw:`, sampleTris(A.bundle.sidewalks, qAx, qAz), 'rd:', sampleTris(A.bundle.roads, qAx, qAz), 'jc:', sampleTris(A.bundle.intersections, qAx, qAz), 'br:', sampleTris(A.bundle.bridges, qAx, qAz));
    console.log(`  B sw:`, sampleTris(B.bundle.sidewalks, qBx, qBz), 'rd:', sampleTris(B.bundle.roads, qBx, qBz), 'jc:', sampleTris(B.bundle.intersections, qBx, qBz), 'br:', sampleTris(B.bundle.bridges, qBx, qBz));
    console.log(`  A nearRoads:`, JSON.stringify(nearRoads(A.tile, c.dir, true, c.al, half)));
    console.log(`  B nearRoads:`, JSON.stringify(nearRoads(B.tile, c.dir, false, c.al, half)));
  }
}
main().catch(e => { console.error(e); process.exit(1); });
