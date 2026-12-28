import fs from 'node:fs';
import path from 'node:path';
import { TileStreamer } from './src/world/streaming/TileStreamer';
import { buildRoadHeightFields, sampleRoadHeightFieldY } from './src/world/streaming/aburraGeometry';
import { buildAllConformedRoadProfiles } from './src/world/streaming/geometry/roadProfiles';
import { sampleLocalTileHeightY } from './src/world/streaming/geometry/terrain';
import { buildTileNearGeometryBundle, type NeighborHeightGrids, type NeighborTileData } from './src/world/streaming/aburraGeometry';
import type { DecodedHeightGrid, TileData } from './src/world/streaming/types';
import { createPackAwareFetchBytes } from './src/world/streaming/mapPacks';
import { decodeHeightBytes, decodeTileBytes } from './src/world/streaming/aburraReaders';
import { computeRequiredBridgeWorldBBox, type BridgeWorldContext, type BridgeWorldTileEntry, type SolvedBridgeGroup } from './src/world/streaming/bridgeSolver';

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');
const parseKey = (k: string): [number, number] => { const i = k.indexOf('_'); return [Number(k.slice(0, i)), Number(k.slice(i + 1))]; };
const packFetch = createPackAwareFetchBytes(async (url) => {
  const buf = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, '')));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

async function main() {
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra', preset: 'high', disableWorker: true,
    fetchBytes: async (url) => { const b = fs.readFileSync(path.join(MAPS_ROOT, url.replace(/^\/maps\/aburra\//, ''))); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); },
  });
  await streamer.init();
  const m = streamer.getManifest()!;
  const ts = m.tileSize, half = ts * 0.5;
  const load = async (key: string) => {
    const [tx, tz] = parseKey(key);
    streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
    await streamer.waitForIdle();
    const tile = streamer.getTile(key)!, grid = streamer.getHeightGrid(key)!;
    const ng: NeighborHeightGrids = { north: streamer.getHeightGrid(`${tx}_${tz-1}`), south: streamer.getHeightGrid(`${tx}_${tz+1}`), west: streamer.getHeightGrid(`${tx-1}_${tz}`), east: streamer.getHeightGrid(`${tx+1}_${tz}`), nw: streamer.getHeightGrid(`${tx-1}_${tz-1}`), ne: streamer.getHeightGrid(`${tx+1}_${tz-1}`), sw: streamer.getHeightGrid(`${tx-1}_${tz+1}`), se: streamer.getHeightGrid(`${tx+1}_${tz+1}`) };
    const nt: NeighborTileData = { north: streamer.getTile(`${tx}_${tz-1}`), south: streamer.getTile(`${tx}_${tz+1}`), west: streamer.getTile(`${tx-1}_${tz}`), east: streamer.getTile(`${tx+1}_${tz}`), nw: streamer.getTile(`${tx-1}_${tz-1}`), ne: streamer.getTile(`${tx+1}_${tz-1}`), sw: streamer.getTile(`${tx-1}_${tz+1}`), se: streamer.getTile(`${tx+1}_${tz+1}`) };
    const rf = buildRoadHeightFields(grid, ts, ng);
    const bundle = buildTileNearGeometryBundle(tile, grid, ts, m.heightSpacing, ng, streamer.getGraph(), nt, undefined, 'clasico', false, true);
    return { tile, grid, ng, nt, rf, bundle };
  };

  for (const c of [
    { a: '10_22', b: '10_23', dir: 'south' as const, al: 245 },
    { a: '14_25', b: '14_26', dir: 'south' as const, al: -249 },
    { a: '22_46', b: '23_46', dir: 'east' as const, al: -170 },
    { a: '14_25', b: '14_26', dir: 'south' as const, al: -194 },
    { a: '17_22', b: '18_22', dir: 'east' as const, al: -24 },
    { a: '21_16', b: '22_16', dir: 'east' as const, al: -162 },
  ]) {
    const A = await load(c.a), B = await load(c.b);
    const ax = c.dir === 'east' ? half : c.al;
    const az = c.dir === 'east' ? c.al : half;
    const bx = c.dir === 'east' ? -half : c.al;
    const bz = c.dir === 'east' ? c.al : -half;
    const fA = sampleRoadHeightFieldY(A.rf, 2, ax, az);
    const fB = sampleRoadHeightFieldY(B.rf, 2, bx, bz);
    const rawA = sampleLocalTileHeightY(A.grid, ts, ax, az);
    const rawB = sampleLocalTileHeightY(B.grid, ts, bx, bz);
    // Find exact sidewalk vertices within 0.2m of seam and 1m of al
    const nearVerts = (geom: any, isA: boolean) => {
      const lim = isA ? half : -half;
      const out: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < geom.positions.length; i += 9) {
        const ny = (geom.normals[i + 1] + geom.normals[i + 4] + geom.normals[i + 7]) / 3;
        if (ny < 0.7) continue;
        for (let v = 0; v < 3; v++) {
          const x = geom.positions[i + v * 3], y = geom.positions[i + v * 3 + 1], z = geom.positions[i + v * 3 + 2];
          const perp = c.dir === 'east' ? x : z;
          const al = c.dir === 'east' ? z : x;
          if (Math.abs(perp - lim) <= 0.1 && Math.abs(al - c.al) <= 3.0) {
            const k = `${al.toFixed(2)}:${y.toFixed(3)}`;
            if (!seen.has(k)) { seen.add(k); out.push(`al=${al.toFixed(2)},y=${y.toFixed(3)}`); }
          }
        }
      }
      return out.sort();
    };
    console.log(`\n=== ${c.a}|${c.b}(${c.dir}) al=${c.al} ===`);
    console.log(`  rawH: A=${rawA.toFixed(3)} B=${rawB.toFixed(3)} | fieldY(cls2): A=${fA.toFixed(3)} B=${fB.toFixed(3)} (Δ=${(fA-fB).toFixed(3)})`);
    console.log(`  A border sw verts:`, nearVerts(A.bundle.sidewalks, true));
    console.log(`  B border sw verts:`, nearVerts(B.bundle.sidewalks, false));
  }
}
main().catch(e => { console.error(e); process.exit(1); });
