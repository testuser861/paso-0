import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildTileNearGeometryBundle,
  buildRoadHeightFields,
  sampleRoadHeightFieldY,
  buildAllConformedRoadProfiles,
  type NeighborHeightGrids,
  type NeighborTileData,
} from './aburraGeometry';
import { detectAndHarmonizeRoadCorridors } from './roadCorridors';
import { computeTileJunctionNetwork, splitAndTrimRoadsAtJunctions } from './roadJunctions';
import { TileStreamer } from './TileStreamer';
import type { DecodedHeightGrid, RenderRoad, TileBuilding, TileData, TilePlaza } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

test.before(async () => {
  await ensureClipperWasmNode();
});

function makeRealStreamer() {
  const root = path.resolve(process.cwd(), 'public/maps/aburra');
  return new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'high',
    disableWorker: true,
    fetchBytes: async (url) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = fs.readFileSync(path.join(root, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
}

async function ensureLoaded(streamer: TileStreamer, coords: ReadonlyArray<readonly [number, number]>) {
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  for (const [tx, tz] of coords) {
    streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
    await streamer.waitForIdle();
  }
}

function getNeighborGrids(s: TileStreamer, tx: number, tz: number): NeighborHeightGrids {
  return {
    north: s.getHeightGrid(`${tx}_${tz - 1}`),
    south: s.getHeightGrid(`${tx}_${tz + 1}`),
    west: s.getHeightGrid(`${tx - 1}_${tz}`),
    east: s.getHeightGrid(`${tx + 1}_${tz}`),
    nw: s.getHeightGrid(`${tx - 1}_${tz - 1}`),
    ne: s.getHeightGrid(`${tx + 1}_${tz - 1}`),
    sw: s.getHeightGrid(`${tx - 1}_${tz + 1}`),
    se: s.getHeightGrid(`${tx + 1}_${tz + 1}`),
  };
}

function getNeighborTiles(s: TileStreamer, tx: number, tz: number): NeighborTileData {
  return {
    north: s.getTile(`${tx}_${tz - 1}`),
    south: s.getTile(`${tx}_${tz + 1}`),
    west: s.getTile(`${tx - 1}_${tz}`),
    east: s.getTile(`${tx + 1}_${tz}`),
    nw: s.getTile(`${tx - 1}_${tz - 1}`),
    ne: s.getTile(`${tx + 1}_${tz - 1}`),
    sw: s.getTile(`${tx - 1}_${tz + 1}`),
    se: s.getTile(`${tx + 1}_${tz + 1}`),
  };
}

function makeFlatGrid(N: number, tileSize: number, baseY = 100): DecodedHeightGrid {
  const heightsDm = new Int16Array(N * N);
  const heightsY = new Float32Array(N * N);
  heightsY.fill(baseY);
  return {
    samplesPerSide: N,
    heightBase: 1400,
    heightsDm,
    heightsY,
    minGameY: baseY,
    maxGameY: baseY,
  };
}

function makeMinimalTile(
  roads: RenderRoad[],
  opts: { plazas?: TilePlaza[]; buildings?: TileBuilding[] } = {}
): TileData {
  return {
    id: '0_0',
    ix: 0,
    iz: 0,
    centerX: 0,
    centerZ: 0,
    region: 'test',
    buildings: opts.buildings ?? [],
    renderRoads: roads,
    graphEdges: [],
    water: [],
    green: [],
    plazas: opts.plazas ?? [],
    rail: [],
    trees: [],
    streetLamps: [],
    trafficSignals: [],
    crossings: [],
    pois: [],
    boundaryGrid: { cellSizeM: 50, cols: 1, rows: 1, municipalityIds: [0], barrioIds: [0] },
  };
}

function sampleTopAt(
  layer: { positions: Float32Array; normals: Float32Array } | null | undefined,
  axis: 'x' | 'z',
  edgeVal: number,
  perp: number
): number[] {
  if (!layer) return [];
  const { positions: pos, normals: norm } = layer;
  const ys: number[] = [];
  for (let i = 0; i < pos.length; i += 9) {
    const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
    if (ny < 0.75) continue;
    for (let v = 0; v < 3; v++) {
      const c = axis === 'x' ? pos[i + v * 3] : pos[i + v * 3 + 2];
      const p = axis === 'x' ? pos[i + v * 3 + 2] : pos[i + v * 3];
      if (Math.abs(c - edgeVal) < 0.75 && Math.abs(p - perp) < 1.5) {
        ys.push(pos[i + v * 3 + 1]);
      }
    }
  }
  return ys;
}

test('Real Valle de Aburrá: 6 border pairs have <= 2 cm surface step and 0 border terrain above surfaces', async () => {
  const s = makeRealStreamer();
  await s.init();
  const m = s.getManifest()!;
  const graph = s.getGraph();
  const ts = m.tileSize;
  const hs = m.heightSpacing;
  const half = ts * 0.5;

  const coords: Array<[number, number]> = [];
  for (let tx = 21; tx <= 25; tx++) {
    for (let tz = 31; tz <= 35; tz++) coords.push([tx, tz]);
  }
  await ensureLoaded(s, coords);

  const cache = new Map<string, ReturnType<typeof buildTileNearGeometryBundle>>();
  const getB = (tx: number, tz: number) => {
    const k = `${tx}_${tz}`;
    let b = cache.get(k);
    if (!b) {
      b = buildTileNearGeometryBundle(
        s.getTile(k)!,
        s.getHeightGrid(k)!,
        ts,
        hs,
        getNeighborGrids(s, tx, tz),
        graph,
        getNeighborTiles(s, tx, tz)
      );
      cache.set(k, b);
    }
    return b;
  };

  const pairs: ReadonlyArray<readonly [number, number, number, number, 'x' | 'z']> = [
    [23, 32, 23, 33, 'z'],
    [24, 33, 24, 34, 'z'],
    [22, 33, 23, 33, 'x'],
    [22, 32, 23, 32, 'x'],
    [23, 32, 24, 32, 'x'],
    [24, 32, 24, 33, 'z'],
  ];

  let checkedPts = 0;
  let over2cm = 0;
  let maxDiff = 0;
  let checkedTerr = 0;
  let terrOver = 0;

  for (const [ax, az, bx, bz, axis] of pairs) {
    const ba = getB(ax, az);
    const bb = getB(bx, bz);
    const ga = ba.gradedHeightsY;
    const gb = bb.gradedHeightsY;
    const n = Math.round(Math.sqrt(ga.length));
    for (let i = 0; i < n; i++) {
      const p = -half + i * hs;
      const idxA = axis === 'x' ? i * n + (n - 1) : (n - 1) * n + i;
      const idxB = axis === 'x' ? i * n : i;
      const ya = [
        ...sampleTopAt(ba.roads, axis, half, p),
        ...sampleTopAt(ba.intersections, axis, half, p),
      ];
      const yb = [
        ...sampleTopAt(bb.roads, axis, -half, p),
        ...sampleTopAt(bb.intersections, axis, -half, p),
      ];
      if (ya.length && yb.length) {
        checkedPts++;
        const d = Math.abs(Math.max(...ya) - Math.max(...yb));
        if (d > maxDiff) maxDiff = d;
        if (d > 0.02) over2cm++;
      }
      const surfY =
        ya.length || yb.length
          ? Math.min(...(ya.length ? ya : [Infinity]), ...(yb.length ? yb : [Infinity]))
          : Infinity;
      if (Number.isFinite(surfY)) {
        checkedTerr++;
        if (Math.max(ga[idxA], gb[idxB]) > surfY + 0.001) {
          terrOver++;
        }
      }
    }
  }

  assert.ok(checkedPts >= 15, `expected >= 15 border road/junction points, got ${checkedPts}`);
  assert.equal(over2cm, 0, `expected 0 border road/junction points > 2 cm, got ${over2cm} (max ${maxDiff.toFixed(4)} m)`);
  assert.ok(checkedTerr >= 40, `expected >= 40 covered border terrain verts, got ${checkedTerr}`);
  assert.equal(terrOver, 0, `expected 0 border terrain vertices above surfaces, got ${terrOver}`);
});

test('Footpaths (roadClass 5): zero geometry in roads/markings, skipped inside plazas, flush (+3 cm) in real 9_63', async () => {
  // Synthetic: class 5 path completely outside plaza goes to `footpaths` only, NOT `roads` or `roadMarkings`
  const outsidePath: RenderRoad = {
    osmId: 90001,
    name: 'Sendero exterior',
    roadClass: 5,
    widthM: 3,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-600, 0, -200, 0],
  };
  const insidePath: RenderRoad = {
    osmId: 90002,
    name: 'Sendero plaza',
    roadClass: 5,
    widthM: 3,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [100, 100, 300, 100],
  };
  const plaza: TilePlaza = {
    osmId: 80001,
    name: 'Plaza Central',
    ptsDm: [0, 0, 500, 0, 500, 500, 0, 500],
  };
  const syn = buildTileNearGeometryBundle(
    makeMinimalTile([outsidePath, insidePath], { plazas: [plaza] }),
    makeFlatGrid(51, 200, 100),
    200,
    4
  );
  assert.equal(syn.roads, null, 'class-5 footpaths must not emit geometry in roads layer');
  assert.equal(syn.roadMarkings, null, 'class-5 footpaths must not emit road markings');
  assert.ok(syn.footpaths && syn.footpaths.positions.length > 0, 'exterior footpath must render in footpaths layer');
  // Ensure no footpath vertex lies inside the plaza [0..50] x [0..50]
  for (let i = 0; i < syn.footpaths!.positions.length; i += 3) {
    const x = syn.footpaths!.positions[i];
    const z = syn.footpaths!.positions[i + 2];
    assert.ok(!(x > 1 && x < 49 && z > 1 && z < 49), `footpath vertex (${x}, ${z}) should be suppressed inside plaza`);
  }

  // Real 9_63 around (129.0, 88.0)
  const s = makeRealStreamer();
  await s.init();
  const m = s.getManifest()!;
  await ensureLoaded(s, [[9, 63], [10, 63], [8, 63], [9, 62], [9, 64]]);
  const b = buildTileNearGeometryBundle(
    s.getTile('9_63')!,
    s.getHeightGrid('9_63')!,
    m.tileSize,
    m.heightSpacing,
    getNeighborGrids(s, 9, 63),
    s.getGraph(),
    getNeighborTiles(s, 9, 63)
  );
  assert.ok(b.footpaths && b.footpaths.positions.length > 0, '9_63 should emit footpaths layer');
  const g = b.gradedHeightsY;
  const n = Math.round(Math.sqrt(g.length));
  const half = m.tileSize * 0.5;
  const hs = m.heightSpacing;
  const sampleG = (x: number, z: number) => {
    const fc = Math.max(0, Math.min(n - 1.001, (x + half) / hs));
    const fr = Math.max(0, Math.min(n - 1.001, (z + half) / hs));
    const c0 = Math.floor(fc), r0 = Math.floor(fr);
    const tx = fc - c0, tz = fr - r0;
    return (
      (g[r0 * n + c0] * (1 - tx) + g[r0 * n + c0 + 1] * tx) * (1 - tz) +
      (g[(r0 + 1) * n + c0] * (1 - tx) + g[(r0 + 1) * n + c0 + 1] * tx) * tz
    );
  };
  let foundNear = 0;
  let maxNearDy = 0;
  const fp = b.footpaths!.positions;
  for (let i = 0; i < fp.length; i += 3) {
    const x = fp[i], y = fp[i + 1], z = fp[i + 2];
    if (Math.hypot(x - 129.0, z - 88.0) < 15.0) {
      foundNear++;
      const dy = Math.abs(y - sampleG(x, z));
      if (dy > maxNearDy) maxNearDy = dy;
    }
  }
  assert.ok(foundNear > 0, 'expected footpath vertices near 9_63 (129.0, 88.0)');
  assert.ok(maxNearDy < 0.05, `footpath near 9_63 (129.0, 88.0) max delta ${maxNearDy.toFixed(4)} m >= 0.05 m`);
});

test('Real Valle de Aburrá: water triangles never exceed 2% slope in 22_32, 22_33, 23_32, 23_33', async () => {
  const s = makeRealStreamer();
  await s.init();
  const m = s.getManifest()!;
  await ensureLoaded(s, [
    [22, 32], [22, 33], [23, 32], [23, 33],
    [21, 32], [21, 33], [24, 32], [24, 33],
  ]);

  for (const [tx, tz] of [[22, 32], [22, 33], [23, 32], [23, 33]] as const) {
    const k = `${tx}_${tz}`;
    const b = buildTileNearGeometryBundle(
      s.getTile(k)!,
      s.getHeightGrid(k)!,
      m.tileSize,
      m.heightSpacing,
      getNeighborGrids(s, tx, tz),
      s.getGraph(),
      getNeighborTiles(s, tx, tz)
    );
    const pos = b.water?.positions;
    assert.ok(pos && pos.length > 0, `${k} should have water geometry`);
    let over2pct = 0;
    let maxSlope = 0;
    for (let i = 0; i < pos.length; i += 9) {
      const ux = pos[i + 3] - pos[i], uy = pos[i + 4] - pos[i + 1], uz = pos[i + 5] - pos[i + 2];
      const vx = pos[i + 6] - pos[i], vy = pos[i + 7] - pos[i + 1], vz = pos[i + 8] - pos[i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const slope = Math.abs(ny) > 1e-9 ? Math.hypot(nx, nz) / Math.abs(ny) : 999;
      if (slope > maxSlope) maxSlope = slope;
      if (slope > 0.02) over2pct++;
    }
    assert.equal(over2pct, 0, `${k}: ${over2pct} water triangles exceed 2% slope (max ${(maxSlope * 100).toFixed(2)}%)`);
  }
});

test('Real Valle de Aburrá: parallel carriageway corridors in 23_32 suppress interior walls/sidewalks & share height', async () => {
  const s = makeRealStreamer();
  await s.init();
  const m = s.getManifest()!;
  await ensureLoaded(s, [
    [22, 31], [23, 31], [24, 31],
    [22, 32], [23, 32], [24, 32],
    [22, 33], [23, 33], [24, 33],
  ]);
  const tile = s.getTile('23_32')!;
  const grid = s.getHeightGrid('23_32')!;
  const neighbors = getNeighborGrids(s, 23, 32);
  const b = buildTileNearGeometryBundle(
    tile,
    grid,
    m.tileSize,
    m.heightSpacing,
    neighbors,
    s.getGraph(),
    getNeighborTiles(s, 23, 32)
  );
  assert.ok((b.corridorPairCount ?? 0) > 0, `23_32 should detect Autopista Sur corridors, got ${b.corridorPairCount}`);

  // Verify median quads bridging paired carriageways match within 5 cm (p95) and contain 0 retaining walls
  const fields = buildRoadHeightFields(grid, m.tileSize, neighbors);
  const net = computeTileJunctionNetwork(
    s.getGraph()!,
    tile.renderRoads,
    tile.centerX,
    tile.centerZ,
    m.tileSize,
    grid,
    0.15,
    tile.trafficSignals,
    tile.crossings,
    (lx, lz, cls) => sampleRoadHeightFieldY(fields, cls ?? 0, lx, lz)
  );
  const trimmedRoads = splitAndTrimRoadsAtJunctions(tile.renderRoads, net)
    .filter((r) => !r.consumed)
    .map((r) => r.road);
  const profiles = buildAllConformedRoadProfiles(trimmedRoads, grid, m.tileSize, false, neighbors, fields);
  const corr = detectAndHarmonizeRoadCorridors(
    profiles,
    (lx, lz, cls) => sampleRoadHeightFieldY(fields, cls, lx, lz),
    () => {},
    m.tileSize,
    20.0
  );
  assert.ok(corr.medians.length > 0, '23_32 should emit corridor median quads');
  const interiorLimit = m.tileSize * 0.5 - 20.0;
  const crossDiffs: number[] = [];
  for (let i = 0; i < corr.medians.length; i++) {
    const q = corr.medians[i];
    const inInterior =
      Math.abs(q.x0) < interiorLimit && Math.abs(q.z0) < interiorLimit &&
      Math.abs(q.x1) < interiorLimit && Math.abs(q.z1) < interiorLimit &&
      Math.abs(q.x2) < interiorLimit && Math.abs(q.z2) < interiorLimit &&
      Math.abs(q.x3) < interiorLimit && Math.abs(q.z3) < interiorLimit;
    if (!inInterior) continue;
    crossDiffs.push(Math.max(Math.abs(q.y0 - q.y3), Math.abs(q.y1 - q.y2)));
  }
  assert.ok(crossDiffs.length > 0, '23_32 should have interior corridor median quads outside the 20 m border lock');
  crossDiffs.sort((a, b) => a - b);
  const p50 = crossDiffs[Math.floor(crossDiffs.length * 0.5)];
  const p95 = crossDiffs[Math.floor(crossDiffs.length * 0.95)];
  assert.ok(p50 <= 0.02, `23_32 corridor median p50 cross-diff ${p50.toFixed(4)} m > 2 cm`);
  assert.ok(p95 <= 0.05, `23_32 corridor median p95 cross-diff ${p95.toFixed(4)} m > 5 cm`);

  // No retaining wall segment lies inside the interior median between paired carriageways
  const pointInQuad = (px: number, pz: number, q: (typeof corr.medians)[number]): boolean => {
    const xs = [q.x0, q.x1, q.x2, q.x3];
    const zs = [q.z0, q.z1, q.z2, q.z3];
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      if ((zs[i] > pz) !== (zs[j] > pz) && px < ((xs[j] - xs[i]) * (pz - zs[i])) / (zs[j] - zs[i] + 1e-12) + xs[i]) {
        inside = !inside;
      }
    }
    return inside;
  };
  const wSegs = b.retainingWallSegments ?? [];
  let wallInMedian = 0;
  for (const q of corr.medians) {
    const minX = Math.min(q.x0, q.x1, q.x2, q.x3);
    const maxX = Math.max(q.x0, q.x1, q.x2, q.x3);
    const minZ = Math.min(q.z0, q.z1, q.z2, q.z3);
    const maxZ = Math.max(q.z0, q.z1, q.z2, q.z3);
    for (const w of wSegs) {
      const mx = 0.5 * (w.ax + w.bx);
      const mz = 0.5 * (w.az + w.bz);
      if (mx > minX && mx < maxX && mz > minZ && mz < maxZ && pointInQuad(mx, mz, q)) {
        wallInMedian++;
      }
    }
  }
  assert.equal(wallInMedian, 0, `expected 0 retaining walls inside corridor medians in 23_32, got ${wallInMedian}`);
});

test('Real Valle de Aburrá: 0 convex-hull junctions in 22_32, 23_32, 23_33, 25_32 and wall clip at 25_32 (-129.3, 219.5)', async () => {
  const s = makeRealStreamer();
  await s.init();
  const m = s.getManifest()!;
  await ensureLoaded(s, [
    [22, 32], [23, 32], [23, 33], [25, 32],
    [22, 31], [23, 31], [24, 32], [24, 33], [25, 31], [25, 33], [26, 32],
  ]);

  for (const [tx, tz] of [[22, 32], [23, 32], [23, 33], [25, 32]] as const) {
    const k = `${tx}_${tz}`;
    const b = buildTileNearGeometryBundle(
      s.getTile(k)!,
      s.getHeightGrid(k)!,
      m.tileSize,
      m.heightSpacing,
      getNeighborGrids(s, tx, tz),
      s.getGraph(),
      getNeighborTiles(s, tx, tz)
    );
    const hulls = (b.junctions ?? []).filter((j) => j.usedConvexHull).length;
    assert.equal(hulls, 0, `${k}: expected 0 convex-hull junctions, got ${hulls}`);

    if (k === '25_32') {
      const nearCase = (b.retainingWallSegments ?? []).filter((w) => {
        const mx = 0.5 * (w.ax + w.bx);
        const mz = 0.5 * (w.az + w.bz);
        return Math.hypot(mx - -129.3, mz - 219.5) < 10.0;
      });
      assert.equal(nearCase.length, 0, '25_32 (-129.3, 219.5) should have 0 retaining walls crossing road footprint');
    }
  }
});

test('Short dangling stubs (< 3 m) discarded and service roads (class 4) clipped cleanly at building footprints', () => {
  const serviceRoad: RenderRoad = {
    osmId: 70001,
    name: 'Acceso parqueadero',
    roadClass: 4,
    widthM: 5,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [-400, 0, 100, 0], // enters building spanning x in [0, 20], z in [-10, 10]
  };
  const building: TileBuilding = {
    osmId: 60001,
    name: 'Edificio',
    baseYdm: 1000,
    heightDm: 80,
    floors: 2,
    styleCode: 0,
    polyDm: [0, -100, 200, -100, 200, 100, 0, 100],
  };
  const b = buildTileNearGeometryBundle(
    makeMinimalTile([serviceRoad], { buildings: [building] }),
    makeFlatGrid(51, 200, 100),
    200,
    4
  );
  assert.ok(b.roads && b.roads.positions.length > 0, 'service road exterior portion should remain');
  // Every road vertex must stop at or before the building's west edge (x <= 0.15 m)
  const pos = b.roads!.positions;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const z = pos[i + 2];
    assert.ok(!(x > 0.25 && x < 19.75 && Math.abs(z) < 9.75), `service road leaked into building at (${x.toFixed(2)}, ${z.toFixed(2)})`);
  }

  // Dangling stub < 3 m connected to at most 1 junction should be discarded by splitAndTrimRoadsAtJunctions
  const stub: RenderRoad = {
    osmId: 70002,
    name: 'Stub corto',
    roadClass: 3,
    widthM: 6,
    oneway: 0,
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm: [0, 0, 20, 0], // 2.0 m long, no junctions
  };
  const net = computeTileJunctionNetwork(
    { nodeCount: 0, edgeCount: 0, x: new Float32Array(0), y: new Float32Array(0), z: new Float32Array(0), offsets: new Int32Array(1), neighbors: new Int32Array(0), roadClass: new Uint8Array(0), oneway: new Uint8Array(0), nameIdx: new Int32Array(0), names: [] },
    [stub],
    0,
    0,
    200,
    makeFlatGrid(51, 200, 100),
    0.15
  );
  const runs = splitAndTrimRoadsAtJunctions([stub], net);
  assert.ok(runs.every((r) => r.consumed), 'dangling 2.0 m vehicular stub must be discarded');
});
