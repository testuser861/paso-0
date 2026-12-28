import fs from 'node:fs';
import path from 'node:path';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
} from './src/world/streaming/aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './src/world/streaming/aburraReaders';
import { createPackAwareFetchBytes } from './src/world/streaming/mapPacks';
import { TileStreamer } from './src/world/streaming/TileStreamer';
import type { DecodedHeightGrid, TileData } from './src/world/streaming/types';
import { auditBorderPair, auditTileBundle } from './src/world/streaming/redVialAudit';

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');
const packFetch = createPackAwareFetchBytes(async (url) => {
  const rel = url.replace(/^\/maps\/aburra\//, '');
  const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

const tileCache = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();

async function main() {
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'high',
    disableWorker: true,
    fetchBytes: async (url) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
  const manifest = await streamer.loadManifest();
  const graph = await streamer.loadGraph();
  const ts = manifest.tileSize;
  const hs = manifest.heightSpacing;
  const hb = manifest.heightBase;
  const sps = Math.round(ts / hs) + 1;

  async function fetchTile(k: string) {
    if (!manifest.tiles[k]) return null;
    const hit = tileCache.get(k);
    if (hit) return hit;
    const [tb, hby] = await Promise.all([
      packFetch(`/maps/aburra/tiles/t_${k}.json.gz`),
      packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    const e = { tile: await decodeTileBytes(tb), grid: await decodeHeightBytes(hby, sps, hb) };
    tileCache.set(k, e);
    return e;
  }

  async function loadBundle(k: string, exp: boolean) {
    const [tx, tz] = k.split('_').map(Number);
    const center = await fetchTile(k);
    if (!center) throw new Error('missing ' + k);
    const dirs: [keyof NeighborTileData, number, number][] = [
      ['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0],
      ['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1],
    ];
    const neighbors: NeighborHeightGrids = {};
    const neighborTiles: NeighborTileData = {};
    const tilesMap = new Map<string, { key: string; centerX: number; centerZ: number; tile: TileData; grid: DecodedHeightGrid }>();
    tilesMap.set(k, { key: k, centerX: center.tile.centerX, centerZ: center.tile.centerZ, tile: center.tile, grid: center.grid });
    for (const [d, dx, dz] of dirs) {
      const nk = `${tx + dx}_${tz + dz}`;
      const nt = await fetchTile(nk);
      if (nt) {
        neighbors[d] = nt.grid;
        neighborTiles[d] = nt.tile;
        tilesMap.set(nk, { key: nk, centerX: nt.tile.centerX, centerZ: nt.tile.centerZ, tile: nt.tile, grid: nt.grid });
      }
    }
    const bridgeCtx = {
      tiles: tilesMap,
      tileSizeM: ts,
      heightSpacingM: hs,
      globalGraph: graph,
      groupCache: new Map(),
    };
    const bundle = buildTileNearGeometryBundle(
      center.tile, center.grid, ts, hs, neighbors, graph, neighborTiles, bridgeCtx, 'clasico', false, exp
    );
    return { bundle, tile: center.tile, neighborTiles, grid: center.grid };
  }

  async function inspectI3(k: string, cx: number, cz: number, rad = 10) {
    const { bundle, tile, grid, neighborTiles } = await loadBundle(k, true);
    const res = auditTileBundle(tile, grid, bundle, ts, hs);
    console.log(`\n=== I3 ${k} (${cx},${cz}) i3=${res.counts.i3OverlapAreaM2.toFixed(2)} m2 ===`);
    const i3vs = (res.violations ?? []).filter((v) => v.invariant === 'I3');
    i3vs.sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
    for (const v of i3vs.slice(0, 6)) console.log(`  viol: (${v.x.toFixed(2)}, ${v.z.toFixed(2)}) area=${(v as { value?: number }).value ?? ''} ${v.detail ?? JSON.stringify(v)}`);
    console.log('  own roads near:');
    for (const r of tile.renderRoads ?? []) {
      let minD = Infinity, nearest = [0, 0];
      for (let i = 0; i < r.ptsDm.length; i += 2) {
        const px = r.ptsDm[i] * 0.1, pz = r.ptsDm[i + 1] * 0.1;
        const d = Math.hypot(px - cx, pz - cz);
        if (d < minD) { minD = d; nearest = [px, pz]; }
      }
      if (minD < 18) console.log(`    own osm=${r.osmId} cls=${r.roadClass} w=${r.widthM} br=${!!r.bridge} tu=${!!r.tunnel} L=${r.layer ?? 0} minD=${minD.toFixed(1)} @(${nearest[0].toFixed(1)},${nearest[1].toFixed(1)})`);
    }
    for (const [d, ox, oz] of [['west', -ts, 0], ['east', ts, 0], ['north', 0, -ts], ['south', 0, ts]] as const) {
      const nt = neighborTiles[d];
      if (!nt) continue;
      for (const r of nt.renderRoads ?? []) {
        let minD = Infinity, nearest = [0, 0];
        for (let i = 0; i < r.ptsDm.length; i += 2) {
          const px = r.ptsDm[i] * 0.1 + ox, pz = r.ptsDm[i + 1] * 0.1 + oz;
          const dd = Math.hypot(px - cx, pz - cz);
          if (dd < minD) { minD = dd; nearest = [px, pz]; }
        }
        if (minD < 14) console.log(`    nbr(${d}) osm=${r.osmId} cls=${r.roadClass} w=${r.widthM} br=${!!r.bridge} tu=${!!r.tunnel} L=${r.layer ?? 0} minD=${minD.toFixed(1)} @(${nearest[0].toFixed(1)},${nearest[1].toFixed(1)})`);
      }
    }
    const mm = (buf: { positions?: Float32Array } | undefined) => {
      if (!buf?.positions) return 'none';
      const ys: number[] = [];
      const p = buf.positions;
      for (let i = 0; i < p.length; i += 9) {
        const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
        const my = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
        const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
        if (Math.hypot(mx - cx, mz - cz) <= rad) ys.push(my);
      }
      return ys.length ? `${Math.min(...ys).toFixed(2)}..${Math.max(...ys).toFixed(2)} (n=${ys.length})` : 'none';
    };
    console.log(`  Y r<=${rad}: sw=${mm(bundle.sidewalks)} rd=${mm(bundle.roads)} jn=${mm(bundle.intersections)}`);
    console.log('  bundle keys with pos:', Object.entries(bundle).filter(([,v]) => v && typeof v === 'object' && 'positions' in v).map(([k]) => k));
  }

  await inspectI3('21_31', -249.8, 52.2, 8);
  await inspectI3('23_37', -21, -247.3, 8);
  await inspectI3('6_42', 47.8, 248.2, 8);

  for (const [a, b, axis] of [
    ['14_25', '15_25', 'east'],
    ['14_25', '14_26', 'south'],
    ['10_22', '10_23', 'south'],
  ] as const) {
    const ba = await loadBundle(a, true);
    const bb = await loadBundle(b, true);
    const r = auditBorderPair(a, ba.bundle, b, bb.bundle, axis, ts);
    console.log(`\n=== I1 ${a}|${b} (${axis}) gt1cm=${r.gt1cm} maxM=${r.maxM.toFixed(3)} sw=${r.byLayer.sidewalks.gt1cm}/${r.byLayer.sidewalks.checked}(max ${r.byLayer.sidewalks.maxM.toFixed(3)}) rd=${r.byLayer.roads.gt1cm} br=${r.byLayer.bridges.gt1cm} ===`);
    for (const v of (r.violations ?? []).filter(x => x.detail?.includes('sidewalk') || (x as { layer?: string }).layer === 'sidewalks').slice(0, 8)) {
      console.log(`  ${JSON.stringify(v)}`);
    }
    if ((r.violations ?? []).length === 0) console.log('  keys:', Object.keys(r));
    else console.log('  sample viols:', (r.violations ?? []).slice(0, 6).map(v => `${v.x.toFixed(1)},${v.z.toFixed(1)} ${v.detail}`));
  }

  const b962 = await loadBundle('9_62', true);
  console.log('\n=== 9_62 near abutment check ===');
  const br = (b962.tile.renderRoads ?? []).find(r => r.osmId === 406657856);
  const brPos = b962.bundle.tunnelPortals?.positions ?? new Float32Array();
  const swPos = b962.bundle.sidewalks.positions;
  const rdPos = b962.bundle.roads.positions;
  if (br) {
    const x0 = br.ptsDm[0]*0.1, z0 = br.ptsDm[1]*0.1;
    let minBrY = Infinity, maxSwY = -Infinity, minRdY = Infinity, maxRdY = -Infinity;
    for (let i = 0; i < brPos.length; i += 3) {
      if (Math.hypot(brPos[i] - x0, brPos[i+2] - z0) <= 5.5 && brPos[i+1] > 439.59 && brPos[i+1] < 441) {
        if (brPos[i+1] < minBrY) minBrY = brPos[i+1];
      }
    }
    for (let i = 0; i < swPos.length; i += 3) {
      if (Math.hypot(swPos[i] - x0, swPos[i+2] - z0) <= 5.5 && swPos[i+1] > maxSwY) maxSwY = swPos[i+1];
    }
    for (let i = 0; i < rdPos.length; i += 3) {
      if (Math.hypot(rdPos[i] - x0, rdPos[i+2] - z0) <= 5.5) {
        if (rdPos[i+1] < minRdY) minRdY = rdPos[i+1];
        if (rdPos[i+1] > maxRdY) maxRdY = rdPos[i+1];
      }
    }
    console.log(`  br 406657856 start (${x0.toFixed(1)},${z0.toFixed(1)}): minBrY=${minBrY.toFixed(3)} maxSwY=${maxSwY.toFixed(3)} rdY=${minRdY.toFixed(3)}..${maxRdY.toFixed(3)}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
