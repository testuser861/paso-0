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
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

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
  packAwareDiskFetch.setPackLayout('/maps/aburra', manifest.packLayout);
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

  // Extra check: real cross-street 406666820 (16 m long, beyond bifurcation overlap nose) is preserved
  const expPre = experimentalPreprocessRoads(s.tile.renderRoads);
  assert.ok(
    expPre.roads.some((r) => r.osmId === 406666820),
    'Expected real cross-street 406666820 connecting separated junctions to be preserved'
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
  // Both ways are cls=4 width=4m unmarked plain asphalt roads, so they are routed into exp.intersections.
  const j1Geo = exp.intersections;
  assert.ok(j1Geo, 'Expected intersections geometry (plain asphalt roads) in tile 9_65');
  const j1p = j1Geo.positions;
  const j1n = j1Geo.normals;
  const j1Verts: Array<{ x: number; z: number; y: number }> = [];
  for (let i = 0; i < j1p.length; i += 3) {
    const wx = cx + j1p[i];
    const wz = cz + j1p[i + 2];
    if (j1n[i + 1] > 0.7 && Math.hypot(wx - (-5190.57), wz - 14699.73) <= 2.3 && Math.hypot(wx - (-5190.57), wz - 14699.73) >= 1.5) {
      if (!j1Verts.some((v) => Math.hypot(v.x - wx, v.z - wz) < 0.005)) {
        j1Verts.push({ x: wx, z: wz, y: j1p[i + 1] });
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
    t965.neighbors, t965.graph, t965.neighborTiles, null, 'clasico', false, false, false, true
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

test('experimental mode suppresses duplicate parallel cls=5 sidewalks while preserving genuinely separate footpaths', async () => {
  const tileSize = 100;
  const spacing = 5;
  const n = Math.round(tileSize / spacing) + 1;
  const makeGrid = (heightFn: (lx: number, lz: number) => number): DecodedHeightGrid => {
    const heightsY = new Float32Array(n * n);
    const heightsDm = new Int16Array(n * n);
    let minGameY = Infinity;
    let maxGameY = -Infinity;
    for (let r = 0; r < n; r++) {
      const lz = -tileSize * 0.5 + r * spacing;
      for (let c = 0; c < n; c++) {
        const lx = -tileSize * 0.5 + c * spacing;
        const y = heightFn(lx, lz);
        heightsY[r * n + c] = y;
        heightsDm[r * n + c] = Math.round(y * 10);
        if (y < minGameY) minGameY = y;
        if (y > maxGameY) maxGameY = y;
      }
    }
    return { samplesPerSide: n, heightBase: 0, heightsDm, heightsY, minGameY, maxGameY };
  };

  const countFootpathTrisInBox = (
    geo: RawNonIndexedGeometryData | null | undefined,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number
  ): number => {
    if (!geo) return 0;
    const p = geo.positions;
    let cnt = 0;
    for (let i = 0; i < p.length; i += 9) {
      const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
      const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
      if (mx >= minX && mx <= maxX && mz >= minZ && mz <= maxZ) cnt++;
    }
    return cnt;
  };

  // Synthetic flat tile: one ground cls=2 street along z=0 (width 6 m -> halfW 3 m, sidewalk out to |z|=5 m)
  // Plus cls=5 footpaths (halfW=1.5 m; inner edge stays outside asphalt |z|=3 m so classic emits them):
  //  - A (z=5.0, curbGap=2.0, edgeGap=-1.5): overlapping duplicate -> suppress in exp, keep in classic
  //  - B (z=8.0, curbGap=5.0, edgeGap=+1.5): laterally separated -> keep in both
  //  - C (z=-5.8, green strip at z=-3.2..-4.5): green-separated -> keep in both
  //  - D (x=15, z=-20..-6 -> perpendicular): keep in both
  //  - E (z=5.8, building at z=3.2..4.5): bld-separated -> keep in both
  //  - F (z=5.0 -> 5.8 -> 5.0 chamfer corner turn <= 3.5 m between two dup parallel runs): suppress in exp
  const flatGrid = makeGrid(() => 10);
  const synTile: TileData = {
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    renderRoads: [
      {
        osmId: 100,
        roadClass: 2,
        widthM: 6,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-400, 0, 400, 0],
      },
      {
        osmId: 201,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-380, 50, -220, 50], // A: overlapping duplicate parallel sidewalk
      },
      {
        osmId: 202,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-380, 80, -220, 80], // B: laterally separated
      },
      {
        osmId: 203,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-380, -58, -220, -58], // C: separated by green strip between curb (-3.0) and centerline (-5.8)
      },
      {
        osmId: 204,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [150, -200, 150, -60], // D: perpendicular approach
      },
      {
        osmId: 205,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [220, 58, 380, 58], // E: separated by building between curb (3.0) and centerline (5.8)
      },
      {
        osmId: 206,
        roadClass: 5,
        widthM: 3,
        oneway: 0,
        bridge: false,
        tunnel: false,
        layer: 0,
        ptsDm: [-120, 50, -20, 50, -10, 62, 90, 62], // F: 1.56 m chamfer between two overlapping parallel segments
      },
    ],
    green: [
      {
        kind: 'park',
        ptsDm: [-400, -48, -200, -48, -200, -32, -400, -32],
      },
    ],
    buildings: [
      {
        hDm: 60,
        baseDm: 100,
        kind: 1,
        polyDm: [200, 32, 400, 32, 400, 48, 200, 48],
      },
    ],
    plazas: [],
    water: [],
    rail: [],
    bridges: [],
    tunnels: [],
    trees: [],
    streetLamps: [],
    trafficSignals: [],
    crossings: [],
    pois: [],
  } as unknown as TileData;

  const synClassic = buildTileNearGeometryBundle(
    synTile, flatGrid, tileSize, spacing,
    { north: null, south: null, west: null, east: null, nw: null, ne: null, sw: null, se: null },
    null, undefined, null, 'clasico', false, false, false, true
  );
  const synExp = buildTileNearGeometryBundle(
    synTile, flatGrid, tileSize, spacing,
    { north: null, south: null, west: null, east: null, nw: null, ne: null, sw: null, se: null },
    null, undefined, null, 'clasico', false, true
  );

  assert.ok(countFootpathTrisInBox(synClassic.footpaths, -38, -22, 3.2, 6.49) > 0, 'Classic must keep overlapping footpath A');
  assert.equal(countFootpathTrisInBox(synExp.footpaths, -38, -22, 3.2, 6.49), 0, 'Exp must suppress overlapping duplicate footpath A');
  assert.ok(countFootpathTrisInBox(synExp.footpaths, -38, -22, 6.5, 9.5) > 0, 'Exp must preserve laterally separated footpath B');
  assert.ok(countFootpathTrisInBox(synExp.footpaths, -38, -22, -7.5, -4.0) > 0, 'Exp must preserve green-separated footpath C');
  assert.ok(countFootpathTrisInBox(synExp.footpaths, 13, 17, -20, -6) > 0, 'Exp must preserve perpendicular footpath D');
  assert.ok(countFootpathTrisInBox(synExp.footpaths, 22, 38, 4.0, 7.5) > 0, 'Exp must preserve building-separated footpath E');
  assert.equal(countFootpathTrisInBox(synExp.footpaths, -12, 9, 3.2, 7.8), 0, 'Exp must suppress sandwiched short chamfer turn F');

  // Elevation tier check: footpath perched > 1.5 m above road surface must be preserved
  const tSpacing = 2;
  const tn = Math.round(tileSize / tSpacing) + 1;
  const tHeightsY = new Float32Array(tn * tn);
  const tHeightsDm = new Int16Array(tn * tn);
  for (let r = 0; r < tn; r++) {
    const lz = -tileSize * 0.5 + r * tSpacing;
    for (let c = 0; c < tn; c++) {
      const y = lz >= 4.0 ? 30.0 : 10.0;
      tHeightsY[r * tn + c] = y;
      tHeightsDm[r * tn + c] = Math.round(y * 10);
    }
  }
  const tieredGrid: DecodedHeightGrid = {
    samplesPerSide: tn,
    heightBase: 0,
    heightsDm: tHeightsDm,
    heightsY: tHeightsY,
    minGameY: 10.0,
    maxGameY: 30.0,
  };
  const tieredTile: TileData = {
    ...synTile,
    renderRoads: [
      synTile.renderRoads[0],
      {
        ...synTile.renderRoads[1],
        ptsDm: [-400, 60, -200, 60], // curb=3.0 m, edgeGap=-0.5 m (still overlaps sidewalk, perched on upper terrace)
      },
    ],
    green: [],
    buildings: [],
  };
  const tieredExp = buildTileNearGeometryBundle(
    tieredTile, tieredGrid, tileSize, tSpacing,
    { north: null, south: null, west: null, east: null, nw: null, ne: null, sw: null, se: null },
    null, undefined, null, 'clasico', false, true
  );
  assert.ok(
    countFootpathTrisInBox(tieredExp.footpaths, -38, -22, 4.0, 7.8) > 0,
    'Exp must preserve footpath on a higher elevation tier (> 1.5 m delta)'
  );

  // Real tiles 9_64 & 9_65: duplicate 1503819924 footpath removed while separate 1512349999 & 1503819939 remain intact
  const streamer = makeDiskStreamer();
  for (const [key, sepOsmId] of [['9_64', 1512349999], ['9_65', 1503819939]] as const) {
    const t = await loadTileWithNeighbors(streamer, key);
    const c = buildTileNearGeometryBundle(
      t.tile, t.grid, t.manifest.tileSize, t.manifest.heightSpacing,
      t.neighbors, t.graph, t.neighborTiles, null, 'clasico', false, false, false, true
    );
    const e = buildTileNearGeometryBundle(
      t.tile, t.grid, t.manifest.tileSize, t.manifest.heightSpacing,
      t.neighbors, t.graph, t.neighborTiles, null, 'clasico', false, true
    );
    const dupRoad = t.tile.renderRoads.find((r) => r.osmId === 1503819924 && r.roadClass === 5);
    assert.ok(dupRoad, `Expected duplicate footpath 1503819924 in ${key}`);
    const dupTrisNear = (geo: RawNonIndexedGeometryData | null | undefined) => {
      if (!geo) return 0;
      const p = geo.positions;
      const np = dupRoad.ptsDm.length >> 1;
      let total = 0;
      for (let i = 0; i < np - 1; i++) {
        const mx = (dupRoad.ptsDm[i * 2] + dupRoad.ptsDm[(i + 1) * 2]) * 0.05;
        const mz = (dupRoad.ptsDm[i * 2 + 1] + dupRoad.ptsDm[(i + 1) * 2 + 1]) * 0.05;
        total += countFootpathTrisInBox(geo, mx - 1.0, mx + 1.0, mz - 1.0, mz + 1.0);
      }
      return total;
    };
    assert.equal(dupTrisNear(e.footpaths), 0, `Expected duplicate footpath 1503819924 removed in exp ${key}`);

    const countFootpathTrisInRadius = (
      geo: RawNonIndexedGeometryData | null | undefined,
      cx: number,
      cz: number,
      r: number
    ): number => {
      if (!geo) return 0;
      const p = geo.positions;
      let cnt = 0;
      for (let i = 0; i < p.length; i += 9) {
        const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
        const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
        if (Math.hypot(mx - cx, mz - cz) <= r) cnt++;
      }
      return cnt;
    };
    const sepRoad = t.tile.renderRoads.find((r) => r.osmId === sepOsmId && r.roadClass === 5);
    assert.ok(sepRoad, `Expected separate footpath ${sepOsmId} in ${key}`);
    const np = sepRoad.ptsDm.length >> 1;
    // Note: in 9_64, 1512349999 seg 11 runs 0.6 deg parallel overlapping Carrera 50's sidewalk (curb=2.74 m),
    // so only genuinely separated segments (3..10 in 9_64, all emitted segs in 9_65) must remain untouched.
    const maxSeg = key === '9_64' && sepOsmId === 1512349999 ? np - 2 : np - 1;
    for (let i = 0; i < maxSeg; i++) {
      const smx: number = (sepRoad.ptsDm[i * 2] + sepRoad.ptsDm[(i + 1) * 2]) * 0.05;
      const smz: number = (sepRoad.ptsDm[i * 2 + 1] + sepRoad.ptsDm[(i + 1) * 2 + 1]) * 0.05;
      const cPresent: boolean = countFootpathTrisInRadius(c.footpaths, smx, smz, 0.8) > 0;
      const ePresent: boolean = countFootpathTrisInRadius(e.footpaths, smx, smz, 0.8) > 0;
      assert.equal(
        ePresent,
        cPresent,
        `Expected separate footpath ${sepOsmId} seg ${i} in ${key} to keep identical presence`
      );
    }
  }
});

test('8. experimental mode eliminates sudden height cliff jumps on split-grade hillside corridors (10_60/10_59)', async () => {
  const streamer = makeDiskStreamer();
  const profileStats = (lines: number[][] | undefined) => {
    let maxSlopePct = 0;
    let maxStepDy = 0;
    let maxSlopeDeltaPct = 0;
    for (const line of lines ?? []) {
      const n = Math.floor(line.length / 3);
      let prevSlope: number | null = null;
      for (let i = 0; i < n - 1; i++) {
        const dx = line[(i + 1) * 3] - line[i * 3];
        const dy = line[(i + 1) * 3 + 1] - line[i * 3 + 1];
        const dz = line[(i + 1) * 3 + 2] - line[i * 3 + 2];
        const run = Math.hypot(dx, dz);
        if (run < 0.3) continue;
        const slopeSigned = (dy / run) * 100;
        if (prevSlope !== null) {
          const dsl = Math.abs(slopeSigned - prevSlope);
          if (dsl > maxSlopeDeltaPct) maxSlopeDeltaPct = dsl;
        }
        prevSlope = slopeSigned;
        const absSl = Math.abs(slopeSigned);
        if (absSl > maxSlopePct) maxSlopePct = absSl;
        if (Math.abs(dy) > maxStepDy) maxStepDy = Math.abs(dy);
      }
    }
    return { maxSlopePct, maxStepDy, maxSlopeDeltaPct };
  };

  const t1060 = await loadTileWithNeighbors(streamer, '10_60');
  const cls1060 = buildTileNearGeometryBundle(
    t1060.tile, t1060.grid, t1060.manifest.tileSize, t1060.manifest.heightSpacing,
    t1060.neighbors, t1060.graph, t1060.neighborTiles, null, 'clasico', false, false, false, true
  );
  const exp1060 = buildTileNearGeometryBundle(
    t1060.tile, t1060.grid, t1060.manifest.tileSize, t1060.manifest.heightSpacing,
    t1060.neighbors, t1060.graph, t1060.neighborTiles, null, 'clasico', false, true
  );

  // Troncal de Occidente 1391738160: classic had 149.7% / 4.64 m cliff; exp must transition smoothly
  const c160 = profileStats(cls1060.solvedRoadProfilesByOsmId?.[1391738160]);
  const e160 = profileStats(exp1060.solvedRoadProfilesByOsmId?.[1391738160]);
  assert.ok(c160.maxSlopePct > 100, `Expected classic 1391738160 spike baseline > 100%, got ${c160.maxSlopePct.toFixed(1)}%`);
  assert.ok(e160.maxSlopePct <= 26, `Expected exp 1391738160 maxSlope <= 26%, got ${e160.maxSlopePct.toFixed(1)}%`);
  assert.ok(e160.maxStepDy <= 1.2, `Expected exp 1391738160 maxStepDy <= 1.2 m, got ${e160.maxStepDy.toFixed(2)} m`);
  assert.ok(e160.maxSlopeDeltaPct <= 8, `Expected exp 1391738160 maxSlopeDelta <= 8%, got ${e160.maxSlopeDeltaPct.toFixed(1)}%`);

  // Troncal de Occidente 1391738161 in 10_60
  const e161_60 = profileStats(exp1060.solvedRoadProfilesByOsmId?.[1391738161]);
  assert.ok(e161_60.maxSlopePct <= 25, `Expected exp 10_60 1391738161 maxSlope <= 25%, got ${e161_60.maxSlopePct.toFixed(1)}%`);
  assert.ok(e161_60.maxSlopeDeltaPct <= 8, `Expected exp 10_60 1391738161 maxSlopeDelta <= 8%, got ${e161_60.maxSlopeDeltaPct.toFixed(1)}%`);

  // Steep wall-clamped road 1017072745 (c4) in 10_60: stay bounded to raw terrain so walls don't blow up to 16.5 m
  const c745 = profileStats(cls1060.solvedRoadProfilesByOsmId?.[1017072745]);
  assert.ok(c745.maxSlopePct > 150, `Expected classic 1017072745 spike baseline > 150%, got ${c745.maxSlopePct.toFixed(1)}%`);
  let maxWall1060 = 0;
  for (const wp of exp1060.retainingWallPolylines ?? []) {
    for (let i = 0; i < wp.xs.length; i++) {
      const h = wp.yTops[i] - wp.yBots[i];
      if (h > maxWall1060) maxWall1060 = h;
    }
  }
  assert.ok(maxWall1060 <= 9.0, `Expected exp 10_60 max retaining wall <= 9.0 m, got ${maxWall1060.toFixed(2)} m`);
  const e745Lines = exp1060.solvedRoadProfilesByOsmId?.[1017072745] ?? [];
  let maxDev745 = 0;
  for (const pl of e745Lines) {
    for (let i = 0; i < pl.length; i += 3) {
      const ry = sampleLocalY(t1060.grid, t1060.manifest.tileSize, pl[i], pl[i + 2]);
      const d = Math.abs(pl[i + 1] - ry);
      if (d > maxDev745) maxDev745 = d;
    }
  }
  assert.ok(maxDev745 <= 6.5, `Expected exp 10_60 1017072745 max |y - raw| <= 6.5 m, got ${maxDev745.toFixed(2)} m`);

  // Troncal de Occidente 1391738161 in 10_59
  const t1059 = await loadTileWithNeighbors(streamer, '10_59');
  const exp1059 = buildTileNearGeometryBundle(
    t1059.tile, t1059.grid, t1059.manifest.tileSize, t1059.manifest.heightSpacing,
    t1059.neighbors, t1059.graph, t1059.neighborTiles, null, 'clasico', false, true
  );
  const e161_59 = profileStats(exp1059.solvedRoadProfilesByOsmId?.[1391738161]);
  assert.ok(e161_59.maxSlopePct <= 25, `Expected exp 10_59 1391738161 maxSlope <= 25%, got ${e161_59.maxSlopePct.toFixed(1)}%`);
  assert.ok(e161_59.maxStepDy <= 1.2, `Expected exp 10_59 1391738161 maxStepDy <= 1.2 m, got ${e161_59.maxStepDy.toFixed(2)} m`);
  assert.ok(e161_59.maxSlopeDeltaPct <= 8, `Expected exp 10_59 1391738161 maxSlopeDelta <= 8%, got ${e161_59.maxSlopeDeltaPct.toFixed(1)}%`);
});

test('9. experimental mode keeps slope limiter within terrain envelope to prevent giant runaway retaining walls (10_61)', async () => {
  const streamer = makeDiskStreamer();
  const t1061 = await loadTileWithNeighbors(streamer, '10_61');
  const exp1061 = buildTileNearGeometryBundle(
    t1061.tile, t1061.grid, t1061.manifest.tileSize, t1061.manifest.heightSpacing,
    t1061.neighbors, t1061.graph, t1061.neighborTiles, null, 'clasico', false, true
  );

  // Road 938694529 must not be dragged -11 m below raw terrain by the longitudinal slope limiter
  let maxNegDev938 = 0;
  for (const pl of exp1061.solvedRoadProfilesByOsmId?.[938694529] ?? []) {
    for (let i = 0; i < pl.length; i += 3) {
      const ry = sampleLocalY(t1061.grid, t1061.manifest.tileSize, pl[i], pl[i + 2]);
      const d = ry - pl[i + 1];
      if (d > maxNegDev938) maxNegDev938 = d;
    }
  }
  assert.ok(
    maxNegDev938 <= 9.0,
    `Expected exp 10_61 938694529 max (raw - y) <= 9.0 m (border-locked gully max ~8.7 m vs 11.2 m in gen=31), got ${maxNegDev938.toFixed(2)} m`
  );

  // Road 910056578 fill walls must stay below 8.5 m (gen=31 produced 13.7-14.7 m runaway walls)
  let maxFill910 = 0;
  let maxWall1061 = 0;
  for (const wp of exp1061.retainingWallPolylines ?? []) {
    for (let i = 0; i < wp.xs.length; i++) {
      const h = wp.yTops[i] - wp.yBots[i];
      if (h > maxWall1061) maxWall1061 = h;
      if (wp.kind === 'fill' && wp.sourceRoadOsmIds.includes(910056578) && h > maxFill910) {
        maxFill910 = h;
      }
    }
  }
  assert.ok(maxFill910 <= 8.5, `Expected exp 10_61 910056578 max fill wall <= 8.5 m, got ${maxFill910.toFixed(2)} m`);
  // Giant median canyon wall between 938694529 and 1391736777 (18.5 m in gen=31, 18.0 m in gen=32) must be eliminated
  assert.ok(maxWall1061 <= 10.5, `Expected exp 10_61 max retaining wall <= 10.5 m, got ${maxWall1061.toFixed(2)} m`);

  // Road 938694529 must no longer plunge 135% into j_9530
  let maxSlope938 = 0;
  for (const pl of exp1061.solvedRoadProfilesByOsmId?.[938694529] ?? []) {
    for (let i = 3; i < pl.length; i += 3) {
      const ds = Math.hypot(pl[i] - pl[i - 3], pl[i + 2] - pl[i - 1]);
      if (ds > 0.1) {
        const sl = Math.abs((pl[i + 1] - pl[i - 2]) / ds) * 100;
        if (sl > maxSlope938) maxSlope938 = sl;
      }
    }
  }
  assert.ok(maxSlope938 <= 60, `Expected exp 10_61 938694529 maxSlope <= 60%, got ${maxSlope938.toFixed(1)}%`);

  // Wall triangle count in 10_61 must stay well below gen=31 (4390) and gen=32 (2880)
  const rwTris = (exp1061.retainingWalls?.positions?.length ?? 0) / 9;
  assert.ok(rwTris <= 1600, `Expected exp 10_61 retainingWalls tris <= 1600, got ${rwTris}`);
});

test('10. experimental mode balances secondary hillside road retaining walls to avoid double-sided trenches (10_60)', async () => {
  const streamer = makeDiskStreamer();
  const t1060 = await loadTileWithNeighbors(streamer, '10_60');
  const exp1060 = buildTileNearGeometryBundle(
    t1060.tile, t1060.grid, t1060.manifest.tileSize, t1060.manifest.heightSpacing,
    t1060.neighbors, t1060.graph, t1060.neighborTiles, null, 'clasico', false, true
  );

  const rw = exp1060.retainingWalls;
  const rwTris = (rw?.positions?.length ?? 0) / 9;
  assert.ok(rwTris <= 700, `Expected exp 10_60 retainingWalls tris <= 700 (was 1460 in gen=33), got ${rwTris}`);

  let hairpinVerts = 0;
  if (rw) {
    for (let i = 0; i < rw.positions.length; i += 3) {
      const x = rw.positions[i];
      const z = rw.positions[i + 2];
      if (x >= -170 && x <= -130 && z >= 60 && z <= 90) hairpinVerts++;
    }
  }
  assert.ok(hairpinVerts <= 500, `Expected exp 10_60 hairpin retaining wall verts <= 500 (was 1350 in gen=33), got ${hairpinVerts}`);

  const walls = exp1060.retainingWallPolylines ?? [];
  assert.ok(walls.length <= 5, `Expected exp 10_60 retaining wall count <= 5 (was 8 in gen=33), got ${walls.length}`);

  const walls149 = walls.filter((wp) => wp.sourceRoadOsmIds.includes(1497840402));
  assert.equal(walls149.length, 0, `Expected exp 10_60 road 1497840402 to have 0 retaining walls, got ${walls149.length}`);

  const walls910 = walls.filter((wp) => wp.sourceRoadOsmIds.includes(910056576));
  assert.ok(walls910.length <= 1, `Expected exp 10_60 hairpin 910056576 to avoid double-sided trench walls (<= 1), got ${walls910.length}`);
});

test('11. experimental mode reconciles cut walls to graded terrain and sanitizes wing walls (10_61/10_60)', async () => {
  const streamer = makeDiskStreamer();
  for (const [key, maxTris, maxWalls] of [['10_61', 300, 2], ['10_60', 400, 2]] as const) {
    const t = await loadTileWithNeighbors(streamer, key);
    const exp = buildTileNearGeometryBundle(
      t.tile, t.grid, t.manifest.tileSize, t.manifest.heightSpacing,
      t.neighbors, t.graph, t.neighborTiles, null, 'clasico', false, true
    );
    const gGrid: DecodedHeightGrid = { ...t.grid, heightsY: exp.gradedHeightsY };
    const walls = exp.retainingWallPolylines ?? [];
    assert.ok(walls.length <= maxWalls, `Expected exp ${key} retaining wall count <= ${maxWalls}, got ${walls.length}`);
    const rwTris = (exp.retainingWalls?.positions?.length ?? 0) / 9;
    assert.ok(rwTris <= maxTris, `Expected exp ${key} retainingWalls tris <= ${maxTris}, got ${rwTris}`);

    for (const wp of walls) {
      if (wp.kind !== 'cut') continue;
      for (let i = 0; i < wp.xs.length; i++) {
        const x = wp.xs[i], z = wp.zs[i], nx = wp.nxs[i], nz = wp.nzs[i];
        const behind = Math.max(
          sampleLocalY(gGrid, t.manifest.tileSize, x + nx * 0.5, z + nz * 0.5),
          sampleLocalY(gGrid, t.manifest.tileSize, x + nx * 1.5, z + nz * 1.5),
          sampleLocalY(gGrid, t.manifest.tileSize, x + nx * 2.5, z + nz * 2.5),
          sampleLocalY(gGrid, t.manifest.tileSize, x + nx * 3.5, z + nz * 3.5)
        );
        assert.ok(
          wp.yTops[i] - behind <= 0.6,
          `Expected exp ${key} cut wall top to stay flush with graded earth behind it (delta=${(wp.yTops[i] - behind).toFixed(2)} m)`
        );
      }
    }

    for (const seg of exp.retainingWallSegments ?? []) {
      if (!seg.isWingWall) continue;
      const wp = seg.polylineIndex !== undefined ? walls[seg.polylineIndex] : undefined;
      const endH = wp
        ? Math.max(wp.yTops[0] - wp.yBots[0], wp.yTops[wp.xs.length - 1] - wp.yBots[wp.xs.length - 1])
        : 0;
      const wingH = seg.yTop - seg.yBot;
      assert.ok(
        wingH <= endH + 1.0,
        `Expected exp ${key} wing wall height (${wingH.toFixed(2)} m) <= wall end height (${endH.toFixed(2)} m) + 1.0 m`
      );
    }
  }
});

test('12. experimental mode preserves bridge approach road stubs and transitions ground-to-bridge sidewalks smoothly (9_62)', async () => {
  const streamer = makeDiskStreamer();
  const t962 = await loadTileWithNeighbors(streamer, '9_62');

  const exp = buildTileNearGeometryBundle(
    t962.tile, t962.grid, t962.manifest.tileSize, t962.manifest.heightSpacing,
    t962.neighbors, t962.graph, t962.neighborTiles, null, 'clasico', false, true
  );
  const cx = t962.tile.centerX;
  const cz = t962.tile.centerZ;
  const nearX = -5131.27 - cx;
  const nearZ = 13432.13 - cz;
  const farX = -5135.87 - cx;
  const farZ = 13422.83 - cz;

  // Classic mode stays unaffected (sanity check that both builds succeed and exp differs)
  const cls = buildTileNearGeometryBundle(
    t962.tile, t962.grid, t962.manifest.tileSize, t962.manifest.heightSpacing,
    t962.neighbors, t962.graph, t962.neighborTiles, null, 'clasico', false, false, false, true
  );
  assert.ok(cls.roads && exp.roads, 'Expected roads geometry in both classic and experimental 9_62');
  assert.ok(exp.sidewalks && exp.bridges, 'Expected sidewalks and bridges geometry in exp 9_62');

  // 1) Near-end gap between bridge 406657856 and junction j_314356 must be closed by upward road triangles
  const rPos = exp.roads.positions;
  const rNrm = exp.roads.normals;
  let stubTris = 0;
  let minDistToBridgeNear = Infinity;
  let nearRoadY = NaN;
  for (let i = 0; i < rPos.length; i += 9) {
    const ny = (rNrm[i + 1] + rNrm[i + 4] + rNrm[i + 7]) / 3;
    if (ny < 0.85) continue;
    const mx = (rPos[i] + rPos[i + 3] + rPos[i + 6]) / 3;
    const my = (rPos[i + 1] + rPos[i + 4] + rPos[i + 7]) / 3;
    const mz = (rPos[i + 2] + rPos[i + 5] + rPos[i + 8]) / 3;
    const worldZ = mz + cz;
    const worldX = mx + cx;
    if (worldX >= -5135 && worldX <= -5126 && worldZ >= 13431 && worldZ <= 13436) {
      stubTris++;
      const d = Math.hypot(mx - nearX, mz - nearZ);
      if (d < minDistToBridgeNear) {
        minDistToBridgeNear = d;
        nearRoadY = my;
      }
    }
  }
  assert.ok(stubTris >= 2, `Expected >= 2 upward road triangles closing 406656790 approach gap, got ${stubTris}`);
  assert.ok(minDistToBridgeNear <= 2.5, `Expected approach road near bridge abutment <= 2.5 m, got ${minDistToBridgeNear.toFixed(2)} m`);
  assert.ok(Math.abs(nearRoadY - 439.538) <= 0.6, `Expected approach road Y near bridge abutment (~439.54), got ${nearRoadY.toFixed(3)}`);

  // 2) Ground sidewalks touching both ends of bridge 406657856 must stay at full curb height (not pinched to 0.001 m)
  const swPos = exp.sidewalks.positions;
  const swNrm = exp.sidewalks.normals;
  const checkSidewalkEnd = (label: string, ex: number, ez: number, refRoadY: number, dirX: number, dirZ: number) => {
    let maxTopY = -Infinity;
    let maxSideWidth = 0;
    for (let i = 0; i < swPos.length; i += 9) {
      const ny = (swNrm[i + 1] + swNrm[i + 4] + swNrm[i + 7]) / 3;
      if (ny < 0.85) continue;
      const mx = (swPos[i] + swPos[i + 3] + swPos[i + 6]) / 3;
      const mz = (swPos[i + 2] + swPos[i + 5] + swPos[i + 8]) / 3;
      // Only consider points close to this bridge abutment
      if (Math.hypot(mx - ex, mz - ez) > 6.5) continue;
      for (let k = 0; k < 9; k += 3) {
        const vx = swPos[i + k], vy = swPos[i + k + 1], vz = swPos[i + k + 2];
        if (Math.hypot(vx - ex, vz - ez) > 5.5) continue;
        // Project lateral distance perpendicular to bridge axis
        const dx = vx - ex, dz = vz - ez;
        const along = dx * dirX + dz * dirZ;
        if (Math.abs(along) > 1.8) continue;
        const lat = Math.abs(dx * -dirZ + dz * dirX);
        if (lat >= 3.2 && lat <= 5.2) {
          if (vy > maxTopY) maxTopY = vy;
          const swW = lat - 3.5;
          if (swW > maxSideWidth) maxSideWidth = swW;
        }
      }
    }
    assert.ok(
      maxTopY >= refRoadY + 0.12,
      `Expected ${label} sidewalk at bridge abutment to keep full curb height (>= ${(refRoadY + 0.12).toFixed(3)}), got ${maxTopY.toFixed(3)}`
    );
    assert.ok(
      maxSideWidth >= 1.0 && maxSideWidth <= 2.1,
      `Expected ${label} sidewalk width near bridge abutment in [1.0, 2.1] m, got ${maxSideWidth.toFixed(3)} m`
    );
  };

  const bdx = farX - nearX;
  const bdz = farZ - nearZ;
  const blen = Math.hypot(bdx, bdz);
  checkSidewalkEnd('near (406656790)', nearX, nearZ, 439.538, bdx / blen, bdz / blen);
  checkSidewalkEnd('far (1411368543)', farX, farZ, 439.615, bdx / blen, bdz / blen);

  // 3) Bridge parapet vertices (concrete mesh stored in tunnelPortals) right at the joined abutments must ramp smoothly from curb height instead of jumping to +0.85 m
  assert.ok(exp.tunnelPortals, 'Expected tunnelPortals (bridge concrete parapets) geometry in exp 9_62');
  const brPos = exp.tunnelPortals.positions;
  let nearMinParapetTop = Infinity;
  let farMinParapetTop = Infinity;
  for (let i = 0; i < brPos.length; i += 3) {
    const vx = brPos[i], vy = brPos[i + 1], vz = brPos[i + 2];
    const dn = Math.hypot(vx - nearX, vz - nearZ);
    if (dn <= 5.5 && vy > 439.538 + 0.05) {
      const dx = vx - nearX, dz = vz - nearZ;
      const lat = Math.abs(dx * -(bdz / blen) + dz * (bdx / blen));
      if (lat >= 4.2 && lat <= 5.0 && vy < nearMinParapetTop) nearMinParapetTop = vy;
    }
    const df = Math.hypot(vx - farX, vz - farZ);
    if (df <= 5.5 && vy > 439.615 + 0.05) {
      const dx = vx - farX, dz = vz - farZ;
      const lat = Math.abs(dx * -(bdz / blen) + dz * (bdx / blen));
      if (lat >= 4.2 && lat <= 5.0 && vy < farMinParapetTop) farMinParapetTop = vy;
    }
  }
  assert.ok(
    nearMinParapetTop <= 439.538 + 0.18,
    `Expected near parapet abutment to start flush near sidewalk top (<= ${(439.538 + 0.18).toFixed(3)}), got ${nearMinParapetTop.toFixed(3)}`
  );
  assert.ok(
    farMinParapetTop <= 439.615 + 0.18,
    `Expected far parapet abutment to start flush near sidewalk top (<= ${(439.615 + 0.18).toFixed(3)}), got ${farMinParapetTop.toFixed(3)}`
  );
});

test('13. experimental mode isolates cross-layer corridors and smoothly transitions chained degree-2 height and width jumps (10_63)', async () => {
  const streamer = makeDiskStreamer();
  const t1063 = await loadTileWithNeighbors(streamer, '10_63');

  const exp = buildTileNearGeometryBundle(
    t1063.tile, t1063.grid, t1063.manifest.tileSize, t1063.manifest.heightSpacing,
    t1063.neighbors, t1063.graph, t1063.neighborTiles, null, 'clasico', false, true
  );

  // 1) 1497243844 (L=0, w=8.4) -> 1391736773 (L=0, w=14.0) at (87.6, 33.0)
  // Previously had a 1.12 m cliff because 1391736773 was pulled up by L=1 ramp 1497243848.
  const pls1 = exp.solvedRoadProfilesByOsmId?.[1497243844] ?? [];
  const pls4 = exp.solvedRoadProfilesByOsmId?.[1391736773] ?? [];
  assert.ok(pls1.length >= 1 && pls4.length >= 1, 'Expected solved profiles for 1497243844 and 1391736773');
  const p1End = pls1[pls1.length - 1];
  const p4Start = pls4[0];
  const y1End = p1End[p1End.length - 2];
  const y4Start = p4Start[1];
  assert.ok(
    Math.abs(y1End - y4Start) <= 0.01,
    `Expected <= 0.01 m vertical step between 1497243844 (${y1End.toFixed(3)}) and 1391736773 (${y4Start.toFixed(3)}), got ${Math.abs(y1End - y4Start).toFixed(3)} m`
  );

  // 2) 1497243848 (L=1 ramp) -> 661060553 (L=0 continuation) at (96.2, 117.8)
  const plsRamp = exp.solvedRoadProfilesByOsmId?.[1497243848] ?? [];
  const plsCont = exp.solvedRoadProfilesByOsmId?.[661060553] ?? [];
  assert.ok(plsRamp.length >= 1 && plsCont.length >= 1, 'Expected solved profiles for 1497243848 and 661060553');
  const rampEndY = plsRamp[0][plsRamp[0].length - 2];
  const contStartY = plsCont[0][1];
  assert.ok(
    Math.abs(rampEndY - contStartY) <= 0.01,
    `Expected <= 0.01 m vertical step between 1497243848 (${rampEndY.toFixed(3)}) and 661060553 (${contStartY.toFixed(3)}), got ${Math.abs(rampEndY - contStartY).toFixed(3)} m`
  );

  // 3) Smooth width flare on 1391736773: matches 8.4 m at z=33.0 and flares out past 13.0 m by z=52.0
  assert.ok(exp.roads, 'Expected roads geometry in exp 10_63');
  const rPos = exp.roads.positions;
  const rNrm = exp.roads.normals;
  const rUv = exp.roads.uvs;
  const widthAtZ = (zc: number, minY: number, maxY: number) => {
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < rPos.length; i += 9) {
      const ny = (rNrm[i + 1] + rNrm[i + 4] + rNrm[i + 7]) / 3;
      if (ny < 0.85) continue;
      const uBase = Math.floor(i / 9) * 6;
      const avgU = (rUv[uBase] + rUv[uBase + 2] + rUv[uBase + 4]) / 3;
      if (avgU < 0.03 || avgU > 0.97) continue;
      for (let k = 0; k < 9; k += 3) {
        const vx = rPos[i + k], vy = rPos[i + k + 1], vz = rPos[i + k + 2];
        if (vx >= 79 && vx <= 95.5 && vy >= minY && vy <= maxY && Math.abs(vz - zc) <= 1.1) {
          if (vx < minX) minX = vx;
          if (vx > maxX) maxX = vx;
        }
      }
    }
    return maxX - minX;
  };
  const wAtSeam = widthAtZ(33, 444.5, 446.5);
  const wFlared = widthAtZ(52, 444.5, 447.0);
  assert.ok(
    wAtSeam >= 8.2 && wAtSeam <= 8.6,
    `Expected tapered width at z=33.0 seam near 8.4 m, got ${wAtSeam.toFixed(2)} m`
  );
  assert.ok(
    wFlared >= 13.0,
    `Expected flared width at z=52.0 >= 13.0 m, got ${wFlared.toFixed(2)} m`
  );

  // 4) Exact mitered 3D seam vertices and continuous left/right shoulder skirts at z≈33.0
  // Previously a protruding 14 cm × 38 cm wedge and missing right skirt appeared on 1391736773.
  const seamEdge = (isRight: boolean, side: 'before' | 'after') => {
    let best: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < rPos.length; i += 9) {
      const ny = (rNrm[i + 1] + rNrm[i + 4] + rNrm[i + 7]) / 3;
      if (ny < 0.85) continue;
      const mz = (rPos[i + 2] + rPos[i + 5] + rPos[i + 8]) / 3;
      if (side === 'before' && !(mz >= 29.0 && mz < 33.0)) continue;
      if (side === 'after' && !(mz > 33.0 && mz <= 37.5)) continue;
      for (let k = 0; k < 9; k += 3) {
        const vx = rPos[i + k], vy = rPos[i + k + 1], vz = rPos[i + k + 2];
        if (Math.abs(vz - 33.0) > 0.35 || vx < 82 || vx > 93) continue;
        if (isRight ? vx < 89 : vx > 86) continue;
        if (!best || Math.abs(vz - 33.0) < Math.abs(best.z - 33.0)) {
          best = { x: vx, y: vy, z: vz };
        }
      }
    }
    return best;
  };
  const lBefore = seamEdge(false, 'before');
  const lAfter = seamEdge(false, 'after');
  const rBefore = seamEdge(true, 'before');
  const rAfter = seamEdge(true, 'after');
  assert.ok(lBefore && lAfter && rBefore && rAfter, 'Expected seam corner vertices on both sides of z≈33.0');
  assert.ok(
    Math.hypot(lBefore.x - lAfter.x, lBefore.y - lAfter.y, lBefore.z - lAfter.z) <= 0.005,
    `Expected left mitered seam vertices to match within 5 mm, got ${Math.hypot(lBefore.x - lAfter.x, lBefore.y - lAfter.y, lBefore.z - lAfter.z).toFixed(4)} m`
  );
  assert.ok(
    Math.hypot(rBefore.x - rAfter.x, rBefore.y - rAfter.y, rBefore.z - rAfter.z) <= 0.005,
    `Expected right mitered seam vertices to match within 5 mm, got ${Math.hypot(rBefore.x - rAfter.x, rBefore.y - rAfter.y, rBefore.z - rAfter.z).toFixed(4)} m`
  );

  // Verify the right skirt immediately after z=33.0 is present and anchored to the exact seam corner
  let hasRightSkirtAfter = false;
  for (let i = 0; i < rPos.length; i += 9) {
    const ny = (rNrm[i + 1] + rNrm[i + 4] + rNrm[i + 7]) / 3;
    if (ny >= 0.8) continue;
    const mx = (rPos[i] + rPos[i + 3] + rPos[i + 6]) / 3;
    const mz = (rPos[i + 2] + rPos[i + 5] + rPos[i + 8]) / 3;
    if (mx >= 91.5 && mx <= 93.0 && mz >= 33.5 && mz <= 36.8) {
      hasRightSkirtAfter = true;
      break;
    }
  }
  assert.ok(hasRightSkirtAfter, 'Expected continuous right shoulder skirt on 1391736773 after z=33.0');
});

test('14. experimental mode prevents border junction width inflation, post-cut kinks, and staggered fork voids (10_62)', async () => {
  const streamer = makeDiskStreamer();
  const [d62, d63] = await Promise.all([
    loadTileWithNeighbors(streamer, '10_62'),
    loadTileWithNeighbors(streamer, '10_63'),
  ]);
  const b62 = buildTileNearGeometryBundle(
    d62.tile,
    d62.grid,
    d62.manifest.tileSize,
    d62.manifest.heightSpacing,
    d62.neighbors,
    d62.graph,
    d62.neighborTiles,
    null,
    'clasico',
    false,
    true
  );
  const b63 = buildTileNearGeometryBundle(
    d63.tile,
    d63.grid,
    d63.manifest.tileSize,
    d63.manifest.heightSpacing,
    d63.neighbors,
    d63.graph,
    d63.neighborTiles,
    null,
    'clasico',
    false,
    true
  );
  const j62 = b62.junctions?.find((j) => j.id === 'j_9846');
  const j63 = b63.junctions?.find((j) => j.id === 'j_9846');
  assert.ok(j62 && j63, 'Expected j_9846 on both 10_62 and 10_63');
  const w62 = j62.legs.map((l) => l.widthM);
  const w63 = j63.legs.map((l) => l.widthM);
  assert.deepEqual(w62, [8.4, 4, 8.4], `Expected real leg widths [8.4, 4, 8.4] on 10_62, got ${JSON.stringify(w62)}`);
  assert.deepEqual(w63, [8.4, 4, 8.4], `Expected symmetric real leg widths [8.4, 4, 8.4] on 10_63, got ${JSON.stringify(w63)}`);

  const rPos = b62.roads?.positions;
  const jPos = b62.intersections?.positions;
  assert.ok(rPos && jPos, 'Expected road and intersection geometry on 10_62');

  const hitCount = (pos: Float32Array, px: number, pz: number): number => {
    let c = 0;
    for (let i = 0; i < pos.length; i += 9) {
      const ax = pos[i], az = pos[i + 2];
      const bx = pos[i + 3], bz = pos[i + 5];
      const cx = pos[i + 6], cz = pos[i + 8];
      if (Math.min(ax, bx, cx) > px || Math.max(ax, bx, cx) < px || Math.min(az, bz, cz) > pz || Math.max(az, bz, cz) < pz) {
        continue;
      }
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
      const v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
      const ww = 1 - u - v;
      if (u >= -1e-4 && v >= -1e-4 && ww >= -1e-4) c++;
    }
    return c;
  };

  for (const [tx, tz] of [
    [104.76, 229.13],
    [102.33, 224.88],
    [105.19, 236.78],
  ] as const) {
    assert.ok(
      hitCount(rPos, tx, tz) + hitCount(jPos, tx, tz) >= 1,
      `Expected solid surface at 10_62 (${tx}, ${tz})`
    );
  }

  let overlapRR = 0;
  for (let z = 216; z <= 242; z += 0.5) {
    for (let x = 98; x <= 112; x += 0.25) {
      if (hitCount(rPos, x, z) >= 2) overlapRR++;
    }
  }
  assert.ok(overlapRR <= 10, `Expected <= 10 R+R overlap samples in 10_62 z=216..242, got ${overlapRR}`);
  for (const [hx, hz] of [
    [99.5, 218.0],
    [101.0, 219.0],
    [102.0, 220.0],
  ] as const) {
    assert.ok(
      hitCount(rPos, hx, hz) + hitCount(jPos, hx, hz) >= 1,
      `Expected staggered fork wedge to be closed at (${hx}, ${hz})`
    );
  }
});

test('15. experimental mode preserves cross-street 406666820, eliminates diagonal overlap slit, skips orphaned markings, and clips mitered road quads (9_63)', async () => {
  const streamer = makeDiskStreamer();
  const s = await loadTileWithNeighbors(streamer, '9_63');
  const bundle = buildTileNearGeometryBundle(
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

  assert.ok(
    Boolean(bundle.solvedRoadProfilesByOsmId?.[406666820]?.length),
    'Expected real cross-street 406666820 to remain present in solvedRoadProfilesByOsmId'
  );
  assert.ok(
    Boolean(bundle.solvedRoadProfilesByOsmId?.[406666049]?.length),
    'Expected 406666049 to remain present in solvedRoadProfilesByOsmId'
  );
  assert.ok(
    Boolean(bundle.solvedRoadProfilesByOsmId?.[1292294776]?.length),
    'Expected 1292294776 to remain present in solvedRoadProfilesByOsmId'
  );

  const countTopHits = (mesh: { positions?: Float32Array; indices?: Uint32Array | Uint16Array } | null | undefined, px: number, pz: number): number => {
    const p = mesh?.positions;
    if (!p) return 0;
    const idx = mesh?.indices;
    const n = idx ? idx.length : p.length / 3;
    let c = 0;
    for (let i = 0; i < n; i += 3) {
      const i0 = idx ? idx[i] : i;
      const i1 = idx ? idx[i + 1] : i + 1;
      const i2 = idx ? idx[i + 2] : i + 2;
      const ax = p[i0 * 3], ay = p[i0 * 3 + 1], az = p[i0 * 3 + 2];
      const bx = p[i1 * 3], by = p[i1 * 3 + 1], bz = p[i1 * 3 + 2];
      const cx = p[i2 * 3], cy = p[i2 * 3 + 1], cz = p[i2 * 3 + 2];
      if (Math.min(ax, bx, cx) > px || Math.max(ax, bx, cx) < px || Math.min(az, bz, cz) > pz || Math.max(az, bz, cz) < pz) {
        continue;
      }
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-6 || ny / len <= 0.85) continue;
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
      const v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
      const ww = 1 - u - v;
      if (u >= -1e-4 && v >= -1e-4 && ww >= -1e-4) c++;
    }
    return c;
  };

  // Solid coverage along restored cross-street 406666820 and across the former diagonal slit
  for (const [px, pz, label] of [
    [188.5, 140.6, '406666820 midpoint'],
    [192.5, 145.5, 'former slit upper'],
    [193.2, 146.5, 'former slit mid'],
    [194.2, 147.2, 'former slit lower'],
  ] as const) {
    assert.ok(
      countTopHits(bundle.roads, px, pz) + countTopHits(bundle.intersections, px, pz) >= 1,
      `Expected solid road/junction surface at ${label} (${px}, ${pz})`
    );
  }
  // Zero bare-grass gap across the former 1.01 m diagonal canyon (allows sub-0.1 m staggered chord seam)
  for (const [px, pz] of [
    [192.5, 145.6],
    [193.2, 146.4],
    [194.0, 147.1],
  ] as const) {
    assert.ok(
      countTopHits(bundle.roads, px, pz) +
        countTopHits(bundle.intersections, px, pz) +
        countTopHits(bundle.sidewalks, px, pz) >=
        1,
      `Expected no bare-grass void at (${px}, ${pz})`
    );
    assert.ok(
      countTopHits(bundle.roads, px - 0.1, pz) + countTopHits(bundle.intersections, px - 0.1, pz) >= 1 &&
        countTopHits(bundle.roads, px + 0.1, pz) + countTopHits(bundle.intersections, px + 0.1, pz) >= 1,
      `Expected road/junction coverage within ±0.10 m of (${px}, ${pz})`
    );
  }

  // Zero overlapping R+R top surfaces and zero sidewalk intrusion at former mitered corner overlap
  let rrOverlaps = 0;
  for (let z = 138; z <= 152; z += 0.5) {
    for (let x = 186; x <= 198; x += 0.5) {
      if (countTopHits(bundle.roads, x, z) >= 2) rrOverlaps++;
    }
  }
  assert.equal(rrOverlaps, 0, `Expected 0 R+R top-surface overlaps in 9_63 Parque Principal, got ${rrOverlaps}`);
  assert.equal(
    countTopHits(bundle.sidewalks, 191.0, 145.5),
    0,
    'Expected sidewalk to be clipped cleanly outside mitered road corner at (191.0, 145.5)'
  );
  assert.equal(
    countTopHits(bundle.sidewalks, 191.0, 144.75),
    0,
    'Expected sidewalk to be clipped cleanly outside mitered road corner at (191.0, 144.75)'
  );
});

test('16. experimental mode harmonizes tight at-grade intersection clusters symmetrically across borders (20_22 / 19_22)', async () => {
  const streamer = makeDiskStreamer();
  const t20 = await loadTileWithNeighbors(streamer, '20_22');
  const t19 = await loadTileWithNeighbors(streamer, '19_22');

  const b20 = buildTileNearGeometryBundle(
    t20.tile,
    t20.grid,
    t20.manifest.tileSize,
    t20.manifest.heightSpacing,
    t20.neighbors,
    t20.graph,
    t20.neighborTiles,
    null,
    'clasico',
    false,
    true
  );
  const b19 = buildTileNearGeometryBundle(
    t19.tile,
    t19.grid,
    t19.manifest.tileSize,
    t19.manifest.heightSpacing,
    t19.neighbors,
    t19.graph,
    t19.neighborTiles,
    null,
    'clasico',
    false,
    true
  );

  // 1) All shared junctions in the Av. 80 / Calle 76 complex must agree symmetrically across the 19_22 <-> 20_22 border
  const sharedIds = [
    'j_96291',
    'j_96433',
    'j_96277',
    'j_109210',
    'j_96472',
    'j_96471',
    'j_109239',
    'j_109289',
    'j_109281',
    'j_109191',
    'j_109282',
  ];
  assert.ok(b19.junctions && b20.junctions, 'Expected junctions array in both 19_22 and 20_22 bundles');
  const j19 = b19.junctions;
  const j20 = b20.junctions;
  for (const id of sharedIds) {
    const a = j19.find((j) => j.id === id);
    const b = j20.find((j) => j.id === id);
    assert.ok(a && b, `Expected shared junction ${id} in both 19_22 and 20_22`);
    const dy = Math.abs(b.surfaceY - a.surfaceY);
    assert.ok(dy <= 0.005, `Expected ${id} surfaceY parity <= 5 mm across 19_22/20_22, got ${(dy * 100).toFixed(2)} cm`);
    assert.ok(
      Math.abs(b.planeSlopeX - a.planeSlopeX) <= 0.002 && Math.abs(b.planeSlopeZ - a.planeSlopeZ) <= 0.002,
      `Expected ${id} plane slope parity across 19_22/20_22`
    );
  }

  // 2) Short connectors that previously blew up to 40–62% ramps must stay smooth (<= 16% end & max segment)
  const checkConnector = (osmId: number, segIdx: number, maxAllowedPct: number) => {
    const arr = b20.solvedRoadProfilesByOsmId?.[osmId];
    assert.ok(arr && arr[segIdx], `Expected solved profile ${osmId}[${segIdx}] in 20_22`);
    const a = arr[segIdx];
    let len = 0;
    let maxSeg = 0;
    for (let k = 3; k < a.length; k += 3) {
      const dl = Math.hypot(a[k] - a[k - 3], a[k + 2] - a[k - 1]);
      len += dl;
      if (dl > 0.1) maxSeg = Math.max(maxSeg, Math.abs(a[k + 1] - a[k - 2]) / dl);
    }
    const endSl = Math.abs(a[a.length - 2] - a[1]) / Math.max(0.1, len);
    assert.ok(
      endSl * 100 <= maxAllowedPct && maxSeg * 100 <= maxAllowedPct,
      `Expected ${osmId}[${segIdx}] slope <= ${maxAllowedPct}%, got end=${(endSl * 100).toFixed(1)}% maxSeg=${(maxSeg * 100).toFixed(1)}%`
    );
  };
  checkConnector(1569516420, 0, 16);
  checkConnector(1125466403, 0, 16);
  checkConnector(1125466404, 0, 16);
  checkConnector(571136694, 0, 16);
  checkConnector(571136692, 0, 16);
  checkConnector(441448382, 0, 16);
  checkConnector(1125466401, 0, 16);
  checkConnector(343467690, 1, 16);
  checkConnector(406070104, 0, 16);
});

