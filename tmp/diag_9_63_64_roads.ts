import fs from 'node:fs';
import path from 'node:path';
import { buildTileNearGeometryBundle, type NeighborHeightGrids, type NeighborTileData } from '../src/world/streaming/aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from '../src/world/streaming/aburraReaders';
import { createPackAwareFetchBytes } from '../src/world/streaming/mapPacks';
import { TileStreamer } from '../src/world/streaming/TileStreamer';
import { ensureClipperWasmNode } from '../tools/red-vial/clipperWasmNode';

const MAPS_ROOT = path.resolve('public/maps/aburra');
const packFetch = createPackAwareFetchBytes(async (url) => {
  const buf = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, '')));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

async function main() {
  await ensureClipperWasmNode();
  const s = new TileStreamer({ baseUrl: '/maps/aburra', disableWorker: true, fetchBytes: packFetch });
  await s.loadManifest();
  const m = s.getManifest()!;
  const graph = s.getGraph();
  const sps = Math.round(m.tileSize / m.heightSpacing) + 1;
  const load = async (key: string) => {
    if (!m.tiles[key]) return null;
    try {
      const [tb, hb] = await Promise.all([
        packFetch(`/maps/aburra/tiles/t_${key}.json.gz`),
        packFetch(`/maps/aburra/tiles/h_${key}.bin.gz`),
      ]);
      const [tile, grid] = await Promise.all([decodeTileBytes(tb), decodeHeightBytes(hb, sps, m.heightBase)]);
      return { tile, grid };
    } catch { return null; }
  };
  const dirs: Array<[keyof NeighborHeightGrids & keyof NeighborTileData, number, number]> = [
    ['north',0,-1],['south',0,1],['west',-1,0],['east',1,0],
    ['nw',-1,-1],['ne',1,-1],['sw',-1,1],['se',1,1],
  ];
  const buildWithNeighbors = async (centerKey: string) => {
    const [ix, iz] = centerKey.split('_').map(Number);
    const c = (await load(centerKey))!;
    const ng: NeighborHeightGrids = { north:null,south:null,west:null,east:null,nw:null,ne:null,sw:null,se:null };
    const nt: NeighborTileData = { north:null,south:null,west:null,east:null,nw:null,ne:null,sw:null,se:null };
    const entries = new Map();
    entries.set(centerKey, { key:centerKey, centerX:c.tile.centerX, centerZ:c.tile.centerZ, tile:c.tile, grid:c.grid });
    for (const [d, dx, dz] of dirs) {
      const k = `${ix+dx}_${iz+dz}`;
      const e = await load(k);
      if (e) {
        ng[d] = e.grid; nt[d] = e.tile;
        entries.set(k, { key:k, centerX:e.tile.centerX, centerZ:e.tile.centerZ, tile:e.tile, grid:e.grid });
      }
    }
    const b = buildTileNearGeometryBundle(
      c.tile, c.grid, m.tileSize, m.heightSpacing, ng, graph, nt,
      { tiles: entries, tileSizeM: m.tileSize, heightSpacingM: m.heightSpacing, globalGraph: graph, originTileKey: centerKey },
      'clasico', false, false
    );
    return { b, tile: c.tile, cx0: c.tile.centerX, cz0: c.tile.centerZ };
  };

  for (const key of ['9_63', '9_64']) {
    const { b, tile, cx0, cz0 } = await buildWithNeighbors(key);
    console.log(`\n========== ${key} ==========`);
    for (const osm of [1529465489, 1529487403, 42758532]) {
      const raws = tile.renderRoads.filter(r => r.osmId === osm);
      for (const r of raws) {
        const pts: string[] = [];
        for (let i = 0; i < r.ptsDm.length; i += 2) {
          pts.push(`(${(cx0+r.ptsDm[i]*0.1).toFixed(2)},${(cz0+r.ptsDm[i+1]*0.1).toFixed(2)})`);
        }
        console.log(`  RAW osm=${osm} cls=${r.roadClass} w=${r.widthM} ow=${r.oneway} name="${r.name}" pts(${r.ptsDm.length/2}):`);
        console.log(`    ${pts.slice(0, 8).join(' -> ')}${pts.length > 8 ? ` ... -> ${pts[pts.length-1]}` : ''}`);
      }
    }
    // Check ALL road mesh triangles near (-5263.45, 14031.38)
    console.log('--- b.roads tris Y & X ranges near (-5263.45, 14031.38) r<8m ---');
    const rp = b.roads!.positions, rc = b.roads!.colors, rn = b.roads!.normals;
    const byColor = new Map<string, { count: number; minX: number; maxX: number; minZ: number; maxZ: number; minY: number; maxY: number }>();
    for (let t = 0; t < rp.length / 9; t++) {
      const i0 = t*3, i1 = i0+1, i2 = i0+2;
      const mx = cx0+(rp[i0*3]+rp[i1*3]+rp[i2*3])/3;
      const mz = cz0+(rp[i0*3+2]+rp[i1*3+2]+rp[i2*3+2])/3;
      if (Math.hypot(mx+5263.45, mz-14031.38) > 8) continue;
      const my = (rp[i0*3+1]+rp[i1*3+1]+rp[i2*3+1])/3;
      const ck = `${Math.round(rc[i0*3]*255)},${Math.round(rc[i0*3+1]*255)},${Math.round(rc[i0*3+2]*255)}`;
      let e = byColor.get(ck);
      if (!e) { e = { count: 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, minY: Infinity, maxY: -Infinity }; byColor.set(ck, e); }
      e.count++;
      for (const i of [i0,i1,i2]) {
        const x = cx0+rp[i*3], y = rp[i*3+1], z = cz0+rp[i*3+2];
        e.minX = Math.min(e.minX, x); e.maxX = Math.max(e.maxX, x);
        e.minZ = Math.min(e.minZ, z); e.maxZ = Math.max(e.maxZ, z);
        e.minY = Math.min(e.minY, y); e.maxY = Math.max(e.maxY, y);
      }
    }
    for (const [ck, e] of byColor) {
      console.log(`  rgb=(${ck}) tris=${e.count} x=[${e.minX.toFixed(2)}..${e.maxX.toFixed(2)}] z=[${e.minZ.toFixed(2)}..${e.maxZ.toFixed(2)}] y=[${e.minY.toFixed(3)}..${e.maxY.toFixed(3)}]`);
    }
    // Print resolved heights of 1529465489 vs 42758532 near border!
    console.log('--- b.bundle keys ---', Object.keys(b));
    const rr = (b as any).resolvedRoads ?? (b as any).debugRoads;
    if (rr) {
      console.log('  resolvedRoads count:', rr.length);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
