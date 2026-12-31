import fs from 'node:fs';
import path from 'node:path';
import { buildTileNearGeometryBundle } from '../src/world/streaming/aburraGeometry';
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
  const load = async (k: string) => {
    const [tb, hb] = await Promise.all([
      packFetch(`/maps/aburra/tiles/t_${k}.json.gz`),
      packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    const [tile, grid] = await Promise.all([decodeTileBytes(tb), decodeHeightBytes(hb, sps, m.heightBase)]);
    return { tile, grid };
  };
  const ng = { north:null,south:null,west:null,east:null,nw:null,ne:null,sw:null,se:null };
  const nt = { north:null,south:null,west:null,east:null,nw:null,ne:null,sw:null,se:null };
  const cA = await load('9_63'), cB = await load('9_64');
  const entries = new Map();
  entries.set('9_63', { key:'9_63', centerX:cA.tile.centerX, centerZ:cA.tile.centerZ, tile:cA.tile, grid:cA.grid });
  entries.set('9_64', { key:'9_64', centerX:cB.tile.centerX, centerZ:cB.tile.centerZ, tile:cB.tile, grid:cB.grid });
  const bA = buildTileNearGeometryBundle(cA.tile, cA.grid, m.tileSize, m.heightSpacing, {...ng, south:cB.grid}, graph, {...nt, south:cB.tile}, { tiles:entries, tileSizeM:m.tileSize, heightSpacingM:m.heightSpacing, globalGraph:graph, originTileKey:'9_63' }, 'clasico', false, false);
  const bB = buildTileNearGeometryBundle(cB.tile, cB.grid, m.tileSize, m.heightSpacing, {...ng, north:cA.grid}, graph, {...nt, north:cA.tile}, { tiles:entries, tileSizeM:m.tileSize, heightSpacingM:m.heightSpacing, globalGraph:graph, originTileKey:'9_64' }, 'clasico', false, false);

  for (const [k, b, c] of [['9_63', bA, cA], ['9_64', bB, cB]] as const) {
    const cx = c.tile.centerX, cz = c.tile.centerZ;
    console.log(`\n========== ${k} VIEWPORT CHECK x[-5271..-5256] z[14026..14036] ==========`);
    // 1. Road mesh UVs, normals, matParams
    const r = b.roads!;
    for (let t = 0; t < r.positions.length / 9; t++) {
      const i0=t*3, i1=i0+1, i2=i0+2;
      const mx = cx+(r.positions[i0*3]+r.positions[i1*3]+r.positions[i2*3])/3;
      const mz = cz+(r.positions[i0*3+2]+r.positions[i1*3+2]+r.positions[i2*3+2])/3;
      if (mx < -5271 || mx > -5256 || mz < 14026 || mz > 14036) continue;
      const ny = (r.normals[i0*3+1]+r.normals[i1*3+1]+r.normals[i2*3+1])/3;
      if (ny < 0.5) continue;
      const uvs = [i0,i1,i2].map(i=>`(${r.uvs[i*2].toFixed(2)},${r.uvs[i*2+1].toFixed(2)})`).join(' ');
      const pts = [i0,i1,i2].map(i=>`(${(cx+r.positions[i*3]).toFixed(2)},${r.positions[i*3+1].toFixed(3)},${(cz+r.positions[i*3+2]).toFixed(2)})`).join(' ');
      console.log(`  ROAD_TOP ny=${ny.toFixed(2)} uv=[${uvs}] pts=[${pts}]`);
    }
    // 2. Sidewalk top tris UVs & normals & curbH
    const sw = b.sidewalks!;
    for (let t = 0; t < sw.positions.length / 9; t++) {
      const i0=t*3, i1=i0+1, i2=i0+2;
      const mx = cx+(sw.positions[i0*3]+sw.positions[i1*3]+sw.positions[i2*3])/3;
      const mz = cz+(sw.positions[i0*3+2]+sw.positions[i1*3+2]+sw.positions[i2*3+2])/3;
      if (mx < -5271 || mx > -5256 || mz < 14026 || mz > 14036) continue;
      const ny = (sw.normals[i0*3+1]+sw.normals[i1*3+1]+sw.normals[i2*3+1])/3;
      if (ny < 0.5) continue;
      const col = `${Math.round(sw.colors[i0*3]*255)},${Math.round(sw.colors[i0*3+1]*255)},${Math.round(sw.colors[i0*3+2]*255)}`;
      const uvs = [i0,i1,i2].map(i=>`(${sw.uvs[i*2].toFixed(2)},${sw.uvs[i*2+1].toFixed(2)})`).join(' ');
      const pts = [i0,i1,i2].map(i=>`(${(cx+sw.positions[i*3]).toFixed(2)},${sw.positions[i*3+1].toFixed(3)},${(cz+sw.positions[i*3+2]).toFixed(2)})`).join(' ');
      console.log(`  SW_TOP ny=${ny.toFixed(2)} rgb=(${col}) uv=[${uvs}]`);
    }
    // 3. Check ALL roadMarkings near x=-5263, z=14000..14050
    const rm = b.roadMarkings;
    if (rm) {
      let cYellow = 0, cWhite = 0;
      const yZs: number[] = [];
      for (let t = 0; t < rm.positions.length / 9; t++) {
        const i0=t*3, i1=i0+1, i2=i0+2;
        const mx = cx+(rm.positions[i0*3]+rm.positions[i1*3]+rm.positions[i2*3])/3;
        const mz = cz+(rm.positions[i0*3+2]+rm.positions[i1*3+2]+rm.positions[i2*3+2])/3;
        if (mx < -5272 || mx > -5254 || mz < 14000 || mz > 14050) continue;
        const rr = Math.round(rm.colors[i0*3]*255), gg = Math.round(rm.colors[i0*3+1]*255), bb = Math.round(rm.colors[i0*3+2]*255);
        if (rr > 200 && gg > 180 && bb < 100) { cYellow++; yZs.push(mz); }
        else cWhite++;
      }
      console.log(`  MARKINGS x[-5272..-5254] z[14000..14050]: yellow=${cYellow} white=${cWhite} yellowZ=[${yZs.length ? `${Math.min(...yZs).toFixed(1)}..${Math.max(...yZs).toFixed(1)}` : ''}]`);
    }
    // 4. Check solved road profile of 42758532 and 1529465489!
    for (const osm of [42758532, 1529465489, 1529487403, 1016525759]) {
      const sp = (b.solvedRoadProfilesByOsmId as any)?.[osm];
      if (!sp) {
        console.log(`  SOLVED ${osm}: NOT FOUND (type=${typeof b.solvedRoadProfilesByOsmId}, isMap=${b.solvedRoadProfilesByOsmId instanceof Map})`);
      }
    }
    if (b.solvedRoadProfilesByOsmId instanceof Map) {
      for (const osm of [42758532, 1529465489, 1529487403]) {
        const sp = b.solvedRoadProfilesByOsmId.get(osm);
        if (sp) console.log(`  SOLVED_MAP ${osm}:`, JSON.stringify(sp).slice(0, 200));
      }
    } else if (b.solvedRoadProfilesByOsmId) {
      console.log(`  SOLVED keys sample:`, Object.keys(b.solvedRoadProfilesByOsmId).slice(0, 5));
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
