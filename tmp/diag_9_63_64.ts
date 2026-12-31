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

  const tgtX = -5263.45, tgtZ = 14031.38;
  for (const key of ['9_63', '9_64']) {
    const { b, tile, cx0, cz0 } = await buildWithNeighbors(key);
    console.log(`\n========== TILE ${key} (center ${cx0.toFixed(2)}, ${cz0.toFixed(2)}, southBorder=${(cz0+m.tileSize/2).toFixed(2)}, northBorder=${(cz0-m.tileSize/2).toFixed(2)}) ==========`);
    console.log('--- tile.renderRoads near tgt (18m) ---');
    for (let ri = 0; ri < tile.renderRoads.length; ri++) {
      const r = tile.renderRoads[ri];
      for (let i = 0; i < r.ptsDm.length; i += 2) {
        const wx = cx0 + r.ptsDm[i] * 0.1, wz = cz0 + r.ptsDm[i+1] * 0.1;
        if (Math.hypot(wx - tgtX, wz - tgtZ) < 18) {
          const ptsStr = [];
          for (let k = 0; k < r.ptsDm.length; k += 2) {
            const px = cx0 + r.ptsDm[k] * 0.1, pz = cz0 + r.ptsDm[k+1] * 0.1;
            if (Math.hypot(px - tgtX, pz - tgtZ) < 28) {
              ptsStr.push(`(${px.toFixed(2)},${pz.toFixed(2)})`);
            }
          }
          console.log(`  RAW[${ri}] osm=${r.osmId} cls=${r.roadClass} w=${r.widthM} ow=${r.oneway} br=${r.bridge} tu=${r.tunnel} L=${r.layer} name="${r.name??''}" pts=${r.ptsDm.length/2}`);
          console.log('    ', ptsStr.join(' -> '));
          break;
        }
      }
    }
    console.log('--- Junctions near tgt (20m) ---');
    for (const j of (b.junctions ?? [])) {
      const jx = cx0 + j.centerX, jz = cz0 + j.centerZ;
      if (Math.hypot(jx - tgtX, jz - tgtZ) < 20) {
        console.log(`  JUNC ${j.id} @ (${jx.toFixed(2)}, ${j.surfaceY.toFixed(2)}, ${jz.toFixed(2)}) legs=${j.legs.length}`);
        j.legs.forEach((l, li) => {
          console.log(`    leg[${li}] cls=${l.roadClass} w=${l.widthM} dir=(${l.dirX.toFixed(3)},${l.dirZ.toFixed(3)}) cut=(${(cx0+l.cutX).toFixed(2)},${(cz0+l.cutZ).toFixed(2)}) L=(${(cx0+l.leftX).toFixed(2)},${(cz0+l.leftZ).toFixed(2)}) R=(${(cx0+l.rightX).toFixed(2)},${(cz0+l.rightZ).toFixed(2)})`);
        });
        j.corners.forEach((c, ci) => {
          console.log(`    corner[${ci}] ${c.legIndexA}->${c.legIndexB} pts=${c.ptsX.length}:`, c.ptsX.map((x,k)=>`(${(cx0+x).toFixed(2)},${(cz0+c.ptsZ[k]).toFixed(2)})`).join(' -> '));
        });
      }
    }
    console.log('--- Sidewalk curb walls near tgt (8m) ---');
    const p = b.sidewalks!.positions, n = b.sidewalks!.normals;
    for (let t = 0; t < p.length / 9; t += 2) {
      const i0 = t*3, i1 = i0+1, i2 = i0+2;
      if ((n[i0*3+1]+n[i1*3+1]+n[i2*3+1])/3 > 0.3) continue;
      const ax = cx0+p[i0*3], ay = p[i0*3+1], az = cz0+p[i0*3+2];
      const bx = cx0+p[i1*3], by = p[i1*3+1], bz = cz0+p[i1*3+2];
      if (Math.hypot((ax+bx)/2 - tgtX, (az+bz)/2 - tgtZ) < 8) {
        console.log(`  SW_WALL (${ax.toFixed(2)},${ay.toFixed(3)},${az.toFixed(2)}) -> (${bx.toFixed(2)},${by.toFixed(3)},${bz.toFixed(2)})`);
      }
    }
    console.log('--- Sidewalk TOP tris near tgt (6m) ---');
    for (let t = 0; t < p.length / 9; t++) {
      const i0 = t*3, i1 = i0+1, i2 = i0+2;
      if ((n[i0*3+1]+n[i1*3+1]+n[i2*3+1])/3 < 0.7) continue;
      const mx = cx0+(p[i0*3]+p[i1*3]+p[i2*3])/3;
      const mz = cz0+(p[i0*3+2]+p[i1*3+2]+p[i2*3+2])/3;
      if (Math.hypot(mx - tgtX, mz - tgtZ) < 6) {
        console.log(`  SW_TOP [${[i0,i1,i2].map(i=>`(${(cx0+p[i*3]).toFixed(2)},${p[i*3+1].toFixed(3)},${(cz0+p[i*3+2]).toFixed(2)})`).join(' ')}]`);
      }
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
