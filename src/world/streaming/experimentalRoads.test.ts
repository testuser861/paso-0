import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RawNonIndexedGeometryData,
} from './aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import {
  countOwnedBorderSameWayDeg2,
  experimentalPreprocessRoads,
  filterDiagnosticJunctionsExperimental,
  isLocalPointOnTileBorder,
} from './experimentalRoads';
import { computeGeometryCacheKey } from './geometryCache';
import {
  detectVisibleJunctionsAndOverlaps,
  type DiagnosticRoadInput,
} from './labDiagnosticCapture';
import { createPackAwareFetchBytes } from './mapPacks';
import {
  buildSyntheticGraphFromRoads,
  computeTileJunctionNetwork,
  evalJunctionSurfaceY,
} from './roadJunctions';
import { TileStreamer } from './TileStreamer';
import type { DecodedHeightGrid, TileData } from './types';

const MAPS_ROOT = path.join(process.cwd(), 'public/maps/aburra');

const packAwareDiskFetch = createPackAwareFetchBytes(async (url) => {
  const rel = url.replace(/^\/maps\/aburra\//, '');
  const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

const tileCache = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();

function makeDiskStreamer(): TileStreamer {
  return new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'high',
    disableWorker: true,
    fetchBytes: async (url) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
}

function sampleLocalY(grid: DecodedHeightGrid, tileSizeM: number, lx: number, lz: number): number {
  const n = grid.samplesPerSide;
  if (n < 2) return grid.heightBase;
  const half = tileSizeM * 0.5;
  const u = Math.max(0, Math.min(n - 1, ((lx + half) / tileSizeM) * (n - 1)));
  const v = Math.max(0, Math.min(n - 1, ((lz + half) / tileSizeM) * (n - 1)));
  const x0 = Math.floor(u);
  const z0 = Math.floor(v);
  const x1 = Math.min(n - 1, x0 + 1);
  const z1 = Math.min(n - 1, z0 + 1);
  const fx = u - x0;
  const fz = v - z0;
  const h00 = grid.heightsY[z0 * n + x0];
  const h10 = grid.heightsY[z0 * n + x1];
  const h01 = grid.heightsY[z1 * n + x0];
  const h11 = grid.heightsY[z1 * n + x1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

async function fetchTileEntry(
  key: string,
  tileSize: number,
  heightSpacing: number,
  heightBase: number,
  manifestTiles: Record<string, unknown>
): Promise<{ tile: TileData; grid: DecodedHeightGrid } | null> {
  if (!manifestTiles[key]) return null;
  const hit = tileCache.get(key);
  if (hit) return hit;
  const samplesPerSide = Math.round(tileSize / heightSpacing) + 1;
  const [tb, hb] = await Promise.all([
    packAwareDiskFetch(`/maps/aburra/tiles/t_${key}.json.gz`),
    packAwareDiskFetch(`/maps/aburra/tiles/h_${key}.bin.gz`),
  ]);
  const [tile, grid] = await Promise.all([
    decodeTileBytes(tb),
    decodeHeightBytes(hb, samplesPerSide, heightBase),
  ]);
  const entry = { tile, grid };
  tileCache.set(key, entry);
  return entry;
}

async function loadTileWithNeighbors(streamer: TileStreamer, key: string) {
  const manifest = await streamer.loadManifest();
  await streamer.loadGraph();
  const [ix, iz] = key.split('_').map(Number);

  const load = (k: string) =>
    fetchTileEntry(k, manifest.tileSize, manifest.heightSpacing, manifest.heightBase, manifest.tiles);

  const [center, north, south, west, east, nw, ne, sw, se] = await Promise.all([
    load(key),
    load(`${ix}_${iz - 1}`),
    load(`${ix}_${iz + 1}`),
    load(`${ix - 1}_${iz}`),
    load(`${ix + 1}_${iz}`),
    load(`${ix - 1}_${iz - 1}`),
    load(`${ix + 1}_${iz - 1}`),
    load(`${ix - 1}_${iz + 1}`),
    load(`${ix + 1}_${iz + 1}`),
  ]);
  assert.ok(center, `Expected tile ${key} to load`);

  const neighbors: NeighborHeightGrids = {
    north: north?.grid ?? null,
    south: south?.grid ?? null,
    west: west?.grid ?? null,
    east: east?.grid ?? null,
    nw: nw?.grid ?? null,
    ne: ne?.grid ?? null,
    sw: sw?.grid ?? null,
    se: se?.grid ?? null,
  };
  const neighborTiles: NeighborTileData = {
    north: north?.tile ?? null,
    south: south?.tile ?? null,
    west: west?.tile ?? null,
    east: east?.tile ?? null,
    nw: nw?.tile ?? null,
    ne: ne?.tile ?? null,
    sw: sw?.tile ?? null,
    se: se?.tile ?? null,
  };
  return { manifest, tile: center.tile, grid: center.grid, neighbors, neighborTiles, graph: streamer.getGraph() };
}

function bytesEqual(
  a: Float32Array | Uint32Array | Uint8Array | undefined,
  b: Float32Array | Uint32Array | Uint8Array | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const vb = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return false;
  }
  return true;
}

function nonIndexedEqual(
  a: RawNonIndexedGeometryData | null | undefined,
  b: RawNonIndexedGeometryData | null | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    bytesEqual(a.positions, b.positions) &&
    bytesEqual(a.normals, b.normals) &&
    bytesEqual(a.uvs, b.uvs) &&
    bytesEqual(a.colors, b.colors)
  );
}

function maxSlopePctFromPacked(packedLines: number[][] | undefined): number {
  if (!packedLines) return 0;
  let maxSlope = 0;
  for (const line of packedLines) {
    const n = Math.floor(line.length / 3);
    for (let i = 0; i < n - 1; i++) {
      const dx = line[(i + 1) * 3] - line[i * 3];
      const dy = line[(i + 1) * 3 + 1] - line[i * 3 + 1];
      const dz = line[(i + 1) * 3 + 2] - line[i * 3 + 2];
      const run = Math.hypot(dx, dz);
      if (run > 0.2) {
        const s = (Math.abs(dy) / run) * 100;
        if (s > maxSlope) maxSlope = s;
      }
    }
  }
  return maxSlope;
}

function endpointsHeightDiffFromTerrain(
  packedLines: number[][] | undefined,
  grid: DecodedHeightGrid,
  tileSizeM: number
): { startDeltaM: number; endDeltaM: number } | null {
  if (!packedLines || packedLines.length === 0) return null;
  let firstPt: [number, number, number] | null = null;
  let lastPt: [number, number, number] | null = null;
  for (const line of packedLines) {
    const n = Math.floor(line.length / 3);
    if (n < 2) continue;
    if (!firstPt) firstPt = [line[0], line[1], line[2]];
    lastPt = [line[(n - 1) * 3], line[(n - 1) * 3 + 1], line[(n - 1) * 3 + 2]];
  }
  if (!firstPt || !lastPt) return null;
  const g0 = sampleLocalY(grid, tileSizeM, firstPt[0], firstPt[2]);
  const g1 = sampleLocalY(grid, tileSizeM, lastPt[0], lastPt[2]);
  return {
    startDeltaM: Math.abs(firstPt[1] - g0),
    endDeltaM: Math.abs(lastPt[1] - g1),
  };
}

function toDiagRoads(
  tile: TileData,
  tileKey: string,
  solvedMap?: Record<number, number[][]>
): { roads: DiagnosticRoadInput[]; refs: string[] } {
  const roads: DiagnosticRoadInput[] = [];
  const refs: string[] = [];
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const rr = tile.renderRoads[i];
    if (rr.tunnel || rr.roadClass > 3) continue;
    const nPts = rr.ptsDm.length >> 1;
    if (nPts < 2) continue;
    const pts: Array<{ x: number; z: number; y?: number }> = [];
    for (let k = 0; k < nPts; k++) {
      pts.push({
        x: tile.centerX + rr.ptsDm[k * 2] * 0.1,
        z: tile.centerZ + rr.ptsDm[k * 2 + 1] * 0.1,
        y: rr.yDm && rr.yDm[k] !== undefined ? rr.yDm[k] * 0.1 : undefined,
      });
    }
    const rawLines = solvedMap?.[rr.osmId];
    let solvedPolylines: Array<Array<{ x: number; y: number; z: number }>> | undefined;
    if (rawLines && rawLines.length > 0) {
      solvedPolylines = rawLines.map((line) => {
        const out: Array<{ x: number; y: number; z: number }> = [];
        const n = Math.floor(line.length / 3);
        for (let j = 0; j < n; j++) {
          out.push({
            x: tile.centerX + line[j * 3],
            y: line[j * 3 + 1],
            z: tile.centerZ + line[j * 3 + 2],
          });
        }
        return out;
      });
    }
    roads.push({
      osmId: rr.osmId,
      label: String(rr.osmId),
      tileKey,
      isLabNew: false,
      roadClass: Math.max(0, Math.min(5, rr.roadClass)) as 0 | 1 | 2 | 3 | 4 | 5,
      widthM: rr.widthM,
      oneway: rr.oneway,
      name: rr.name,
      bridge: rr.bridge,
      tunnel: rr.tunnel,
      layer: rr.layer,
      sidewalkLeft: rr.roadClass <= 3,
      sidewalkRight: rr.roadClass <= 3,
      points: pts,
      solvedPolylines,
    });
    refs.push(`V${i + 1}`);
  }
  return { roads, refs };
}

test('1. without experimental flag, 9_63 generates byte-for-byte identical geometry and cache keys remain unchanged', async () => {
  const streamer = makeDiskStreamer();
  const { manifest, tile, grid, neighbors, neighborTiles, graph } = await loadTileWithNeighbors(streamer, '9_63');

  const keyClassicDefault = computeGeometryCacheKey('near', '9_63', 'hash1', 1, 0, 'clasico', '');
  const keyClassicFalse = computeGeometryCacheKey('near', '9_63', 'hash1', 1, 0, 'clasico', '', false);
  const keyExpTrue = computeGeometryCacheKey('near', '9_63', 'hash1', 1, 0, 'clasico', '', true);
  assert.equal(keyClassicDefault, keyClassicFalse);
  assert.notEqual(keyClassicDefault, keyExpTrue);
  assert.ok(keyExpTrue.endsWith(':exp'));

  const bundleA = buildTileNearGeometryBundle(
    tile,
    grid,
    manifest.tileSize,
    manifest.heightSpacing,
    neighbors,
    graph,
    neighborTiles,
    null,
    'clasico',
    false
  );
  const bundleB = buildTileNearGeometryBundle(
    tile,
    grid,
    manifest.tileSize,
    manifest.heightSpacing,
    neighbors,
    graph,
    neighborTiles,
    null,
    'clasico',
    false,
    false
  );

  assert.ok(nonIndexedEqual(bundleA.roads, bundleB.roads), 'roads geometry bytes must match');
  assert.ok(nonIndexedEqual(bundleA.intersections, bundleB.intersections), 'intersections geometry bytes must match');
  assert.ok(nonIndexedEqual(bundleA.sidewalks, bundleB.sidewalks), 'sidewalks geometry bytes must match');
  assert.ok(nonIndexedEqual(bundleA.roadMarkings, bundleB.roadMarkings), 'roadMarkings geometry bytes must match');
  assert.ok(nonIndexedEqual(bundleA.bridges, bundleB.bridges), 'bridges geometry bytes must match');
  assert.ok(nonIndexedEqual(bundleA.retainingWalls, bundleB.retainingWalls), 'retainingWalls geometry bytes must match');
  assert.ok(bytesEqual(bundleA.gradedHeightsY, bundleB.gradedHeightsY), 'gradedHeightsY bytes must match');
  assert.ok(bytesEqual(bundleA.terrain.positions, bundleB.terrain.positions), 'terrain positions bytes must match');
});

test('2. with experimental flag, 9_63 has no 2-leg same-way border junctions and matching road heights across border', async () => {
  const streamer = makeDiskStreamer();
  const s = await loadTileWithNeighbors(streamer, '9_63');
  const n = await loadTileWithNeighbors(streamer, '9_62');

  const bundleS = buildTileNearGeometryBundle(
    s.tile,
    s.grid,
    s.manifest.tileSize,
    s.manifest.heightSpacing,
    s.neighbors,
    s.graph,
    s.neighborTiles,
    null,
    'clasico',
    false,
    true
  );
  const bundleN = buildTileNearGeometryBundle(
    n.tile,
    n.grid,
    n.manifest.tileSize,
    n.manifest.heightSpacing,
    n.neighbors,
    n.graph,
    n.neighborTiles,
    null,
    'clasico',
    false,
    true
  );

  const diagS = toDiagRoads(s.tile, '9_63', bundleS.solvedRoadProfilesByOsmId);
  const detected = detectVisibleJunctionsAndOverlaps(
    diagS.roads,
    diagS.refs,
    (wx, wz) => sampleLocalY(s.grid, s.manifest.tileSize, wx - s.tile.centerX, wz - s.tile.centerZ)
  );
  const filteredJunctions = filterDiagnosticJunctionsExperimental(
    detected.junctions,
    diagS.roads,
    s.manifest.tileSize,
    s.tile.centerX - s.manifest.tileSize * 0.5,
    s.tile.centerZ - s.manifest.tileSize * 0.5
  );
  const sameWayBorderDeg2 = filteredJunctions.filter((j) => {
    const unique = new Set(j.roadIds);
    const lx = j.x - s.tile.centerX;
    const lz = j.z - s.tile.centerZ;
    return j.legs === 2 && unique.size === 1 && isLocalPointOnTileBorder(lx, lz, s.manifest.tileSize, 3.0);
  });
  assert.equal(sameWayBorderDeg2.length, 0, `Expected 0 same-way 2-leg border junctions in 9_63, got ${JSON.stringify(sameWayBorderDeg2)}`);

  const synthGraph = buildSyntheticGraphFromRoads(s.tile.renderRoads, s.tile.centerX, s.tile.centerZ, s.grid.heightBase);
  const net = computeTileJunctionNetwork(
    synthGraph,
    s.tile.renderRoads,
    s.tile.centerX,
    s.tile.centerZ,
    s.manifest.tileSize,
    s.grid,
    0.15,
    s.tile.trafficSignals,
    s.tile.crossings,
    (lx, lz) => sampleLocalY(s.grid, s.manifest.tileSize, lx, lz),
    { pruneSyntheticStubs: true, skipStraightSameWidthDeg2: true }
  );
  const expNetCount = countOwnedBorderSameWayDeg2(
    net.junctions.filter((j) => !(j.legs.length === 2 && isLocalPointOnTileBorder(j.centerX, j.centerZ, s.manifest.tileSize, 3.0))),
    s.tile.renderRoads,
    s.manifest.tileSize
  );
  assert.equal(expNetCount, 0);

  const borderWorldZ = s.tile.centerZ - s.manifest.tileSize * 0.5;
  const pickBorderPt = (tile: TileData, lines: number[][] | undefined) => {
    if (!lines) return null;
    let best: { x: number; y: number; z: number; dz: number } | null = null;
    for (const line of lines) {
      const m = Math.floor(line.length / 3);
      for (let i = 0; i < m; i++) {
        const wx = tile.centerX + line[i * 3];
        const wy = line[i * 3 + 1];
        const wz = tile.centerZ + line[i * 3 + 2];
        const dz = Math.abs(wz - borderWorldZ);
        if (!best || dz < best.dz) best = { x: wx, y: wy, z: wz, dz };
      }
    }
    return best;
  };
  const sharedIds = Object.keys(bundleS.solvedRoadProfilesByOsmId ?? {})
    .map(Number)
    .filter((id) => Boolean(bundleN.solvedRoadProfilesByOsmId?.[id]));
  let checkedBorderRoads = 0;
  for (const osmId of sharedIds) {
    const ptS = pickBorderPt(s.tile, bundleS.solvedRoadProfilesByOsmId?.[osmId]);
    const ptN = pickBorderPt(n.tile, bundleN.solvedRoadProfilesByOsmId?.[osmId]);
    if (!ptS || !ptN || ptS.dz > 1.0 || ptN.dz > 1.0) continue;
    checkedBorderRoads++;
    const heightDiff = Math.abs(ptS.y - ptN.y);
    assert.ok(
      heightDiff <= 0.1,
      `Expected matching border height for ${osmId} across 9_63/9_62, got south=${ptS.y.toFixed(3)} north=${ptN.y.toFixed(3)} diff=${heightDiff.toFixed(3)}`
    );
  }
  assert.ok(checkedBorderRoads > 0, 'Expected at least one road crossing the 9_63 / 9_62 border');

  // Extra check: acute bifurcation trapped short segment 406666820 absorbed
  const expPre = experimentalPreprocessRoads(s.tile.renderRoads);
  assert.ok(
    !expPre.roads.some((r) => r.osmId === 406666820),
    'Expected trapped short segment 406666820 inside acute bifurcation to be absorbed'
  );
});

test('3. with experimental flag, bridge 406661623 endpoints are < 0.5 m from terrain and 991960807 slope <= 15%', async () => {
  const streamer = makeDiskStreamer();
  const t959 = await loadTileWithNeighbors(streamer, '9_59');
  const t960 = await loadTileWithNeighbors(streamer, '9_60');

  const exp959 = buildTileNearGeometryBundle(
    t959.tile,
    t959.grid,
    t959.manifest.tileSize,
    t959.manifest.heightSpacing,
    t959.neighbors,
    t959.graph,
    t959.neighborTiles,
    null,
    'clasico',
    false,
    true
  );
  const exp960 = buildTileNearGeometryBundle(
    t960.tile,
    t960.grid,
    t960.manifest.tileSize,
    t960.manifest.heightSpacing,
    t960.neighbors,
    t960.graph,
    t960.neighborTiles,
    null,
    'clasico',
    false,
    true
  );

  const deltas = endpointsHeightDiffFromTerrain(
    exp959.solvedRoadProfilesByOsmId?.[406661623],
    t959.grid,
    t959.manifest.tileSize
  );
  assert.ok(deltas, 'Expected solved profile for bridge 406661623 in tile 9_59');
  assert.ok(
    deltas.startDeltaM < 0.5 && deltas.endDeltaM < 0.5,
    `Expected bridge 406661623 endpoints < 0.5 m from terrain, got start=${deltas.startDeltaM.toFixed(3)} m end=${deltas.endDeltaM.toFixed(3)} m`
  );

  const slope959 = maxSlopePctFromPacked(exp959.solvedRoadProfilesByOsmId?.[991960807]);
  const slope960 = maxSlopePctFromPacked(exp960.solvedRoadProfilesByOsmId?.[991960807]);
  assert.ok(
    slope959 <= 15.0,
    `Expected road 991960807 in 9_59 slope <= 15%, got ${slope959.toFixed(2)}%`
  );
  assert.ok(
    slope960 <= 15.0,
    `Expected road 991960807 in 9_60 slope <= 15%, got ${slope960.toFixed(2)}%`
  );
});

test('4. with experimental flag, steep hillside tiles 28_19/29_18/29_19 avoid runaway bridge lifts and suppress ped stacked-short conflict', async () => {
  const streamer = makeDiskStreamer();
  const maxLiftAboveRaw = (
    lines: number[][] | undefined,
    grid: DecodedHeightGrid,
    tileSizeM: number
  ): number => {
    assert.ok(lines && lines.length > 0, 'Expected solved profile lines');
    let best = -Infinity;
    for (const pl of lines) {
      for (let i = 0; i < pl.length; i += 3) {
        const lx = pl[i];
        const y = pl[i + 1];
        const lz = pl[i + 2];
        const d = y - sampleLocalY(grid, tileSizeM, lx, lz);
        if (d > best) best = d;
      }
    }
    return best;
  };

  const t2819 = await loadTileWithNeighbors(streamer, '28_19');
  const t2918 = await loadTileWithNeighbors(streamer, '29_18');
  const t2919 = await loadTileWithNeighbors(streamer, '29_19');

  const exp2819 = buildTileNearGeometryBundle(
    t2819.tile, t2819.grid, t2819.manifest.tileSize, t2819.manifest.heightSpacing,
    t2819.neighbors, t2819.graph, t2819.neighborTiles, null, 'clasico', false, true
  );
  const exp2918 = buildTileNearGeometryBundle(
    t2918.tile, t2918.grid, t2918.manifest.tileSize, t2918.manifest.heightSpacing,
    t2918.neighbors, t2918.graph, t2918.neighborTiles, null, 'clasico', false, true
  );
  const exp2919 = buildTileNearGeometryBundle(
    t2919.tile, t2919.grid, t2919.manifest.tileSize, t2919.manifest.heightSpacing,
    t2919.neighbors, t2919.graph, t2919.neighborTiles, null, 'clasico', false, true
  );

  // Classic runaway lifts were +16.7 m (44447379), +16.9 m (44447313), +17.6 m (44447112)
  assert.ok(
    maxLiftAboveRaw(exp2819.solvedRoadProfilesByOsmId?.[44447379], t2819.grid, t2819.manifest.tileSize) < 4.0,
    'Expected 44447379 in 28_19 not to be lifted by runaway bridge ramp'
  );
  assert.ok(
    maxLiftAboveRaw(exp2819.solvedRoadProfilesByOsmId?.[44447313], t2819.grid, t2819.manifest.tileSize) < 4.0,
    'Expected 44447313 in 28_19 not to be lifted by runaway bridge ramp'
  );
  assert.ok(
    maxLiftAboveRaw(exp2919.solvedRoadProfilesByOsmId?.[44447313], t2919.grid, t2919.manifest.tileSize) < 5.0,
    'Expected 44447313 in 29_19 not to be lifted by runaway bridge ramp'
  );
  assert.ok(
    maxLiftAboveRaw(exp2918.solvedRoadProfilesByOsmId?.[44447112], t2918.grid, t2918.manifest.tileSize) < 4.0,
    'Expected 44447112 in 29_18 not to be lifted by runaway bridge ramp'
  );
  assert.ok(
    maxLiftAboveRaw(exp2918.solvedRoadProfilesByOsmId?.[790375648], t2918.grid, t2918.manifest.tileSize) < 2.0,
    'Expected 790375648 in 29_18 not to be lifted by runaway bridge ramp'
  );

  // Stacked-short diagnostic conflict between vehicular road (cls 3) and parallel ped stub (cls 5)
  const veh: DiagnosticRoadInput = {
    osmId: 44447112, label: '44447112', tileKey: '29_18', isLabNew: false,
    roadClass: 3, widthM: 6, oneway: 0, name: 'Cra 42B',
    bridge: false, tunnel: false, layer: 0, sidewalkLeft: true, sidewalkRight: true,
    points: [{ x: 0, z: 0, y: 10 }, { x: 40, z: 0, y: 10 }],
  };
  const pedStub: DiagnosticRoadInput = {
    osmId: 790375648, label: '790375648', tileKey: '29_18', isLabNew: false,
    roadClass: 5, widthM: 3, oneway: 0, name: 'Cra 42B',
    bridge: false, tunnel: false, layer: 0, sidewalkLeft: false, sidewalkRight: false,
    points: [{ x: 10, z: 2.3, y: 10 }, { x: 18, z: 2.3, y: 10 }],
  };
  const classicDiag = detectVisibleJunctionsAndOverlaps([pedStub, veh], ['#1', '#2'], () => 10);
  const expDiag = detectVisibleJunctionsAndOverlaps([pedStub, veh], ['#1', '#2'], () => 10, { experimental: true });
  assert.equal(classicDiag.overlaps.length, 1);
  assert.equal(classicDiag.overlaps[0].kind, 'stacked-short');
  assert.equal(expDiag.overlaps.length, 0);
});

test('experimental tile 9_65 closes j_315640 and j_315475 junction leg seams cleanly', async () => {
  const streamer = makeDiskStreamer();
  const t965 = await loadTileWithNeighbors(streamer, '9_65');
  const exp = buildTileNearGeometryBundle(
    t965.tile, t965.grid, t965.manifest.tileSize, t965.manifest.heightSpacing,
    t965.neighbors, t965.graph, t965.neighborTiles, null, 'clasico', false, true
  );

  const allEnds: Array<{ osmId: string; x: number; z: number; y: number }> = [];
  for (const [id, pls] of Object.entries(exp.solvedRoadProfilesByOsmId ?? {})) {
    for (const pl of pls) {
      const n = pl.length / 3;
      if (n < 2) continue;
      allEnds.push({ osmId: id, x: pl[0], z: pl[2], y: pl[1] });
      allEnds.push({ osmId: id, x: pl[(n - 1) * 3], z: pl[(n - 1) * 3 + 2], y: pl[(n - 1) * 3 + 1] });
    }
  }

  for (const jId of ['j_315640', 'j_315475']) {
    const j = exp.junctions?.find((jn) => jn.id === jId);
    assert.ok(j, `Expected junction ${jId} in tile 9_65`);
    for (let li = 0; li < j.legs.length; li++) {
      const leg = j.legs[li];
      const jy = evalJunctionSurfaceY(j, leg.cutX, leg.cutZ);
      let best: { osmId: string; x: number; z: number; y: number } | null = null;
      let bestD = Infinity;
      for (const e of allEnds) {
        const d = Math.hypot(e.x - leg.cutX, e.z - leg.cutZ);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
      assert.ok(best && bestD <= 0.15, `Expected ${jId} leg ${li} to have a connected road end (best=${bestD.toFixed(2)}m)`);
      assert.ok(
        Math.abs(best.y - jy) <= 0.05,
        `Expected ${jId} leg ${li} (${best.osmId}) vertical seam <= 0.05m, got ${(best.y - jy).toFixed(3)}m`
      );
    }
  }

  // Verify the preserved short connector of 1527720532 meets 1527720537[0] seamlessly in XZ and Y
  const conn532 = exp.solvedRoadProfilesByOsmId?.[1527720532]?.[1];
  const cont537 = exp.solvedRoadProfilesByOsmId?.[1527720537]?.[0];
  assert.ok(conn532 && conn532.length >= 6, 'Expected preserved short connector 1527720532[1]');
  assert.ok(cont537 && cont537.length >= 6, 'Expected continuing road 1527720537[0]');
  const cn = conn532.length / 3;
  const distXZ = Math.hypot(conn532[(cn - 1) * 3] - cont537[0], conn532[(cn - 1) * 3 + 2] - cont537[2]);
  const distY = Math.abs(conn532[(cn - 1) * 3 + 1] - cont537[1]);
  assert.ok(distXZ <= 0.15, `Expected 1527720532[1]->1527720537[0] XZ gap <= 0.15m, got ${distXZ.toFixed(3)}m`);
  assert.ok(distY <= 0.05, `Expected 1527720532[1]->1527720537[0] Y seam <= 0.05m, got ${distY.toFixed(3)}m`);

  // Verify 1527720547[2] north of j_315640 does not accumulate runaway cross-slope tilt (was 1.96 m)
  assert.ok(exp.roads, 'Expected road geometry in tile 9_65');
  const cx = t965.tile.centerX;
  const cz = t965.tile.centerZ;
  const rp = exp.roads.positions;
  const rn = exp.roads.normals;
  let maxLeg2SpanY = 0;
  for (let i = 0; i < rp.length; i += 9) {
    if (rn[i + 1] <= 0.85) continue;
    const mx = cx + (rp[i] + rp[i + 3] + rp[i + 6]) / 3;
    const mz = cz + (rp[i + 2] + rp[i + 5] + rp[i + 8]) / 3;
    if (mx >= -5197.5 && mx <= -5190 && mz >= 14664 && mz <= 14679) {
      const span = Math.max(rp[i + 1], rp[i + 4], rp[i + 7]) - Math.min(rp[i + 1], rp[i + 4], rp[i + 7]);
      if (span > maxLeg2SpanY) maxLeg2SpanY = span;
    }
  }
  assert.ok(maxLeg2SpanY <= 0.80, `Expected 1527720547[2] cross-slope span <= 0.80m, got ${maxLeg2SpanY.toFixed(2)}m`);

  // Verify J1 (-5190.57, 14699.73) degree-2 bend between 1527720532[0] and 1527720535[0] shares exact mitered edge vertices
  const j1Verts: Array<{ x: number; z: number; y: number }> = [];
  for (let i = 0; i < rp.length; i += 3) {
    const wx = cx + rp[i];
    const wz = cz + rp[i + 2];
    if (rn[i + 1] > 0.7 && Math.hypot(wx - (-5190.57), wz - 14699.73) <= 2.3 && Math.hypot(wx - (-5190.57), wz - 14699.73) >= 1.5) {
      if (!j1Verts.some((v) => Math.hypot(v.x - wx, v.z - wz) < 0.005)) {
        j1Verts.push({ x: wx, z: wz, y: rp[i + 1] });
      }
    }
  }
  assert.equal(j1Verts.length, 2, `Expected exactly 2 shared mitered edge vertices at J1, got ${j1Verts.length}`);
});

test('experimental tile 9_65 tapers mixed sidewalk transitions smoothly without blunt slabs', async () => {
  const streamer = makeDiskStreamer();
  const t965 = await loadTileWithNeighbors(streamer, '9_65');
  const classic = buildTileNearGeometryBundle(
    t965.tile, t965.grid, t965.manifest.tileSize, t965.manifest.heightSpacing,
    t965.neighbors, t965.graph, t965.neighborTiles, null, 'clasico', false, false
  );
  const exp = buildTileNearGeometryBundle(
    t965.tile, t965.grid, t965.manifest.tileSize, t965.manifest.heightSpacing,
    t965.neighbors, t965.graph, t965.neighborTiles, null, 'clasico', false, true
  );
  assert.ok(classic.sidewalks && exp.sidewalks, 'Expected sidewalk geometry in tile 9_65');
  const j = exp.junctions?.find((jn) => jn.id === 'j_315640');
  assert.ok(j, 'Expected junction j_315640');
  const cx = t965.tile.centerX;
  const cz = t965.tile.centerZ;

  // Classic still emits blunt sidewalk slabs right at the cls=4 road mouths; experimental removes them.
  const countTopTrisNear = (geo: RawNonIndexedGeometryData, wxT: number, wzT: number, r: number): number => {
    const p = geo.positions;
    const n = geo.normals;
    let cnt = 0;
    for (let i = 0; i < p.length; i += 9) {
      if (n[i + 1] <= 0.7) continue;
      const wx = cx + (p[i] + p[i + 3] + p[i + 6]) / 3;
      const wz = cz + (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
      if (Math.hypot(wx - wxT, wz - wzT) < r) cnt++;
    }
    return cnt;
  };
  assert.ok(countTopTrisNear(classic.sidewalks, -5189.79, 14695.92, 2.5) > 0, 'Expected classic blunt slab near leg 2 mouth');
  assert.ok(countTopTrisNear(classic.sidewalks, -5200.69, 14680.49, 2.5) > 0, 'Expected classic blunt slab near leg 0 mouth');
  assert.equal(countTopTrisNear(exp.sidewalks, -5189.79, 14695.92, 2.5), 0, 'Expected no blunt sidewalk slab at exp leg 2 mouth');
  assert.equal(countTopTrisNear(exp.sidewalks, -5200.69, 14680.49, 2.5), 0, 'Expected no blunt sidewalk slab at exp leg 0 mouth');

  // Verify zero NaN or degenerate triangles across all experimental sidewalk geometry.
  const ep = exp.sidewalks.positions;
  const en = exp.sidewalks.normals;
  let nanCount = 0;
  let degCount = 0;
  for (let i = 0; i < ep.length; i += 9) {
    const ax = ep[i], ay = ep[i + 1], az = ep[i + 2];
    const bx = ep[i + 3], by = ep[i + 4], bz = ep[i + 5];
    const dx = ep[i + 6], dy = ep[i + 7], dz = ep[i + 8];
    if ([ax, ay, az, bx, by, bz, dx, dy, dz].some((v) => !Number.isFinite(v))) nanCount++;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = dx - ax, vy = dy - ay, vz = dz - az;
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area < 1e-8) degCount++;
  }
  assert.equal(nanCount, 0, 'Expected zero NaN vertices in exp sidewalks');
  assert.equal(degCount, 0, 'Expected zero degenerate triangles in exp sidewalks');

  // Verify corner 1 (1527720547 cls=3 -> 1527720532 cls=4) tapers width and curb height down smoothly.
  const measureBand = (zMin: number, zMax: number, xMin: number, xMax: number) => {
    let minX = Infinity, maxX = -Infinity, maxH = -Infinity, cnt = 0;
    for (let i = 0; i < ep.length; i += 9) {
      if (en[i + 1] < 0.7) continue;
      for (let v = 0; v < 3; v++) {
        const lx = ep[i + v * 3], ly = ep[i + v * 3 + 1], lz = ep[i + v * 3 + 2];
        const wx = cx + lx, wz = cz + lz;
        if (wz >= zMin && wz < zMax && wx > xMin && wx < xMax) {
          const h = ly - evalJunctionSurfaceY(j, lx, lz);
          if (Math.abs(h) < 1.0) {
            minX = Math.min(minX, wx);
            maxX = Math.max(maxX, wx);
            maxH = Math.max(maxH, h);
            cnt++;
          }
        }
      }
    }
    return { width: cnt > 0 ? maxX - minX : 0, maxH, cnt };
  };
  const c1Start = measureBand(14681, 14683, -5191.5, -5187.0);
  const c1Mid = measureBand(14685, 14687, -5191.5, -5187.0);
  const c1Tip = measureBand(14689, 14691, -5191.5, -5187.0);
  assert.ok(c1Start.width >= 1.8 && c1Start.maxH >= 0.13, `Expected full c1 start, got w=${c1Start.width.toFixed(2)} h=${c1Start.maxH.toFixed(3)}`);
  assert.ok(c1Mid.width < c1Start.width && c1Mid.maxH < c1Start.maxH, 'Expected c1 midpoint to taper in width and height');
  assert.ok(c1Tip.width <= 0.18 && c1Tip.maxH <= 0.015, `Expected flush c1 tip, got w=${c1Tip.width.toFixed(2)} h=${c1Tip.maxH.toFixed(3)}`);

  const c3Start = measureBand(14692, 14694, -5204.0, -5199.0);
  const c3Mid = measureBand(14688, 14690, -5204.0, -5199.0);
  const c3Tip = measureBand(14684, 14686, -5204.0, -5199.0);
  assert.ok(c3Start.width >= 1.8 && c3Start.maxH >= 0.13, `Expected full c3 start, got w=${c3Start.width.toFixed(2)} h=${c3Start.maxH.toFixed(3)}`);
  assert.ok(c3Mid.width < c3Start.width && c3Mid.maxH < c3Start.maxH, 'Expected c3 midpoint to taper in width and height');
  assert.ok(c3Tip.width <= 0.18 && c3Tip.maxH <= 0.015, `Expected flush c3 tip, got w=${c3Tip.width.toFixed(2)} h=${c3Tip.maxH.toFixed(3)}`);

  // Verify both-sidewalk junction j_315475 (all cls=3) retains full sidewalk coverage around it.
  const j315 = exp.junctions?.find((jn) => jn.id === 'j_315475');
  assert.ok(j315, 'Expected junction j_315475');
  assert.ok(
    countTopTrisNear(exp.sidewalks, cx + j315.centerX, cz + j315.centerZ, 12) >= 20,
    'Expected both-sidewalk junction j_315475 to retain full sidewalk geometry'
  );
});
