import fs from 'node:fs';
import path from 'node:path';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
  type TileNearGeometryBundle,
} from './src/world/streaming/aburraGeometry';
import {
  auditBorderPair,
  type RawNonIndexedGeometryData,
} from './src/world/streaming/redVialAudit';
import {
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  computeRequiredBridgeWorldBBox,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedBridgeGroup,
} from './src/world/streaming/bridgeSolver';
import { decodeHeightBytes, decodeTileBytes } from './src/world/streaming/aburraReaders';
import { createPackAwareFetchBytes } from './src/world/streaming/mapPacks';
import { TileStreamer } from './src/world/streaming/TileStreamer';
import type { DecodedHeightGrid, TileData } from './src/world/streaming/types';

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');
const parseKey = (k: string): [number, number] => {
  const i = k.indexOf('_');
  return [Number(k.slice(0, i)), Number(k.slice(i + 1))];
};

const packAwareDiskFetch = createPackAwareFetchBytes(async (url) => {
  const rel = url.replace(/^\/maps\/aburra\//, '');
  const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

const offRing = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();
async function loadRaw(streamer: TileStreamer, key: string) {
  const st = streamer.getTile(key);
  const sg = streamer.getHeightGrid(key);
  if (st && sg) return { tile: st, grid: sg };
  if (offRing.has(key)) return offRing.get(key)!;
  const m = streamer.getManifest()!;
  if (!m.tiles[key]) return null;
  const sps = Math.round(m.tileSize / m.heightSpacing) + 1;
  const [tb, hb] = await Promise.all([
    packAwareDiskFetch(`/maps/aburra/tiles/t_${key}.json.gz`),
    packAwareDiskFetch(`/maps/aburra/tiles/h_${key}.bin.gz`),
  ]);
  const [tile, grid] = await Promise.all([decodeTileBytes(tb), decodeHeightBytes(hb, sps, m.heightBase)]);
  const e = { tile, grid };
  offRing.set(key, e);
  return e;
}

function sampleTopAt(layer: RawNonIndexedGeometryData | null | undefined, qx: number, qz: number, eps = 0.02): number | null {
  if (!layer) return null;
  const { positions: pos, normals: norm } = layer;
  let bestY: number | null = null;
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
    if (wA >= -0.02 && wB >= -0.02 && wC >= -0.02) {
      const y = wA * ay + wB * by + wC * cy;
      if (bestY === null || y > bestY) bestY = y;
    }
  }
  return bestY;
}

function sampleAllTopsAt(layer: RawNonIndexedGeometryData | null | undefined, qx: number, qz: number, eps = 0.02): number[] {
  if (!layer) return [];
  const { positions: pos, normals: norm } = layer;
  const out: number[] = [];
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
    if (wA >= -0.02 && wB >= -0.02 && wC >= -0.02) {
      out.push(wA * ay + wB * by + wC * cy);
    }
  }
  return out;
}

function collectBorderRuns(
  layerA: RawNonIndexedGeometryData | null | undefined,
  layerB: RawNonIndexedGeometryData | null | undefined,
  dir: 'east' | 'south',
  half: number,
  offset = 0.05
) {
  const runs: Array<{ side: string; at: number; len: number; end: number }> = [];
  let curSide = '';
  let start = 0;
  for (let al = -half + 0.25; al <= half - 0.25; al += 0.25) {
    const qAx = dir === 'east' ? half - offset : al;
    const qAz = dir === 'east' ? al : half - offset;
    const qBx = dir === 'east' ? -half + offset : al;
    const qBz = dir === 'east' ? al : -half + offset;
    const hA = sampleTopAt(layerA, qAx, qAz, 0.02) !== null;
    const hB = sampleTopAt(layerB, qBx, qBz, 0.02) !== null;
    const s = hA === hB ? '' : (hA ? 'A_only' : 'B_only');
    if (s !== curSide) {
      if (curSide) runs.push({ side: curSide, at: +start.toFixed(2), len: +(al - start).toFixed(2), end: +al.toFixed(2) });
      curSide = s;
      start = al;
    }
  }
  if (curSide) runs.push({ side: curSide, at: +start.toFixed(2), len: +(half - start).toFixed(2), end: half });
  return runs;
}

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
  await streamer.init();
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const half = ts * 0.5;
  const over40 = Object.keys(m.tiles).filter((k) => (m.tiles[k].roads ?? 0) > 40).sort();
  const step = Math.floor(over40.length / 50);
  const selectedKeys: string[] = [];
  for (let i = 0; i < over40.length; i += step) selectedKeys.push(over40[i]);

  const bridgeCacheExp = new Map<string, SolvedBridgeGroup>();
  const bridgeCacheCls = new Map<string, SolvedBridgeGroup>();

  const loadBundle = async (key: string, exp: boolean): Promise<{ tile: TileData; nt: NeighborTileData; bundle: TileNearGeometryBundle } | null> => {
    const [tx, tz] = parseKey(key);
    streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
    await streamer.waitForIdle();
    const tile = streamer.getTile(key);
    const grid = streamer.getHeightGrid(key);
    if (!tile || !grid) return null;
    const ng: NeighborHeightGrids = {
      north: streamer.getHeightGrid(`${tx}_${tz - 1}`),
      south: streamer.getHeightGrid(`${tx}_${tz + 1}`),
      west: streamer.getHeightGrid(`${tx - 1}_${tz}`),
      east: streamer.getHeightGrid(`${tx + 1}_${tz}`),
      nw: streamer.getHeightGrid(`${tx - 1}_${tz - 1}`),
      ne: streamer.getHeightGrid(`${tx + 1}_${tz - 1}`),
      sw: streamer.getHeightGrid(`${tx - 1}_${tz + 1}`),
      se: streamer.getHeightGrid(`${tx + 1}_${tz + 1}`),
    };
    const nt: NeighborTileData = {
      north: streamer.getTile(`${tx}_${tz - 1}`),
      south: streamer.getTile(`${tx}_${tz + 1}`),
      west: streamer.getTile(`${tx - 1}_${tz}`),
      east: streamer.getTile(`${tx + 1}_${tz}`),
      nw: streamer.getTile(`${tx - 1}_${tz - 1}`),
      ne: streamer.getTile(`${tx + 1}_${tz - 1}`),
      sw: streamer.getTile(`${tx - 1}_${tz + 1}`),
      se: streamer.getTile(`${tx + 1}_${tz + 1}`),
    };
    const nDirs: Array<keyof NeighborTileData> = ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'];
    const nEntries = nDirs.map((d) => nt[d]).filter(Boolean).map((t) => ({ tile: t!, centerX: t!.centerX, centerZ: t!.centerZ }));
    const reqBbox = computeRequiredBridgeWorldBBox(tile, tile.centerX, tile.centerZ, undefined, nEntries);
    let ctx: BridgeWorldContext | null = null;
    if (reqBbox) {
      const tilesMap = new Map<string, BridgeWorldTileEntry>();
      tilesMap.set(key, { key, centerX: tile.centerX, centerZ: tile.centerZ, tile, grid });
      for (const d of nDirs) {
        const t = nt[d], g = ng[d];
        if (t && g) tilesMap.set(t.id || `${t.ix}_${t.iz}`, { key: t.id || `${t.ix}_${t.iz}`, centerX: t.centerX, centerZ: t.centerZ, tile: t, grid: g });
      }
      const ixMin = Math.max(0, Math.floor((reqBbox.minX - m.gridOriginXZ.minX) / ts));
      const ixMax = Math.min(m.cols - 1, Math.floor((reqBbox.maxX - m.gridOriginXZ.minX) / ts));
      const izMin = Math.max(0, Math.floor((reqBbox.minZ - m.gridOriginXZ.minZ) / ts));
      const izMax = Math.min(m.rows - 1, Math.floor((reqBbox.maxZ - m.gridOriginXZ.minZ) / ts));
      const toFetch: string[] = [];
      for (let iz = izMin; iz <= izMax; iz++) for (let ix = ixMin; ix <= ixMax; ix++) {
        const k = `${ix}_${iz}`;
        if (!tilesMap.has(k) && m.tiles[k]) toFetch.push(k);
      }
      const loaded = await Promise.all(toFetch.map((k) => loadRaw(streamer, k)));
      for (let i = 0; i < toFetch.length; i++) if (loaded[i]) tilesMap.set(toFetch[i], { key: toFetch[i], centerX: loaded[i]!.tile.centerX, centerZ: loaded[i]!.tile.centerZ, tile: loaded[i]!.tile, grid: loaded[i]!.grid });
      const cache = exp ? bridgeCacheExp : bridgeCacheCls;
      while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      ctx = { tiles: tilesMap, tileSizeM: ts, heightSpacingM: m.heightSpacing, globalGraph: streamer.getGraph(), groupCache: cache };
    }
    const bundle = buildTileNearGeometryBundle(tile, grid, ts, m.heightSpacing, ng, streamer.getGraph(), nt, ctx, 'clasico', false, exp);
    return { tile, nt, bundle };
  };

  for (const exp of [true, false]) {
    const cache = new Map<string, Awaited<ReturnType<typeof loadBundle>>>();
    const getB = async (k: string) => {
      if (!cache.has(k)) cache.set(k, await loadBundle(k, exp));
      return cache.get(k)!;
    };
    const heightIssues: any[] = [];
    const shapeIssues: any[] = [];
    const roadShapeIssues: any[] = [];
    let pairs = 0;
    let totalSwGt1 = 0;
    for (const key of selectedKeys.slice(0, 25)) {
      const [tx, tz] = parseKey(key);
      for (const [nk, dir] of [[`${tx + 1}_${tz}`, 'east'], [`${tx}_${tz + 1}`, 'south']] as const) {
        if (!m.tiles[nk]) continue;
        const a = await getB(key), b = await getB(nk);
        if (!a || !b) continue;
        pairs++;
        const br = auditBorderPair(key, a.bundle, nk, b.bundle, dir, ts);
        totalSwGt1 += br.byLayer.sidewalks.gt1cm;
        if (br.byLayer.sidewalks.gt1cm > 0) {
          for (const v of br.violationsA) {
            const qBx = dir === 'east' ? -half + 0.01 : v.x;
            const qBz = dir === 'east' ? v.z : -half + 0.01;
            const sA = sampleTopAt(a.bundle.sidewalks, v.x, v.z);
            const sB = sampleTopAt(b.bundle.sidewalks, qBx, qBz);
            if (sA !== null && sB !== null && Math.abs(Math.abs(sA - sB) - (v.value ?? 0)) < 0.002) {
              const rA = sampleTopAt(a.bundle.roads, v.x, v.z) ?? sampleTopAt(a.bundle.intersections, v.x, v.z);
              const rB = sampleTopAt(b.bundle.roads, qBx, qBz) ?? sampleTopAt(b.bundle.intersections, qBx, qBz);
              const brA = sampleTopAt(a.bundle.bridges, v.x, v.z);
              const brB = sampleTopAt(b.bundle.bridges, qBx, qBz);
              const allA = sampleAllTopsAt(a.bundle.sidewalks, v.x, v.z);
              const allB = sampleAllTopsAt(b.bundle.sidewalks, qBx, qBz);
              heightIssues.push({
                pair: `${key}|${nk}(${dir})`,
                al: +(dir === 'east' ? v.z : v.x).toFixed(2),
                yA: +sA.toFixed(3),
                yB: +sB.toFixed(3),
                diff: +(sA - sB).toFixed(3),
                nA: allA.length,
                nB: allB.length,
                hasRoadA: rA !== null,
                hasRoadB: rB !== null,
                hasBrA: brA !== null,
                hasBrB: brB !== null,
              });
            }
          }
        }
        for (const run of collectBorderRuns(a.bundle.sidewalks, b.bundle.sidewalks, dir, half, 0.05)) {
          if (run.len >= 0.5) shapeIssues.push({ pair: `${key}|${nk}(${dir})`, ...run });
        }
        for (const run of collectBorderRuns(a.bundle.roads, b.bundle.roads, dir, half, 0.05)) {
          if (run.len >= 0.5) roadShapeIssues.push({ pair: `${key}|${nk}(${dir})`, ...run });
        }
      }
    }
    console.log(`\n=== MODE exp=${exp} | pairs=${pairs} | sidewalks_gt1cm=${totalSwGt1} | shapeRuns>=0.5m=${shapeIssues.length} | roadShapeRuns>=0.5m=${roadShapeIssues.length} ===`);
    console.log(`Top 20 height issues:`);
    for (const h of heightIssues.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 20)) {
      console.log(' ', JSON.stringify(h));
    }
    console.log(`Top 25 sidewalk shape runs (>=0.5m):`);
    for (const s of shapeIssues.sort((a, b) => b.len - a.len).slice(0, 25)) {
      console.log(' ', JSON.stringify(s));
    }
    if (exp) {
      fs.writeFileSync('/tmp/diag_exp.json', JSON.stringify({ heightIssues, shapeIssues, roadShapeIssues }, null, 2));
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
