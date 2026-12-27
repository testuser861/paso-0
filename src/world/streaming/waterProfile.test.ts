import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildLinearWaterChannelMask,
  buildTileWaterProfiles,
  carveLinearRiverbedsAndBanksExperimental,
  computeSymmetricBorderRiverbedCaps,
  evalLinearWaterY,
  WATER_RIVERBED_DEPTH_M,
} from './waterProfile';
import {
  buildTileNearGeometryBundle,
  gradeTerrainHeightsUnderRoads,
  type ConformedRoadProfile,
} from './aburraGeometry';
import {
  decodeGraphBin,
  decodeHeightBytes,
  decodeTileBytes,
  sampleHeightGridBilinear,
} from './aburraReaders';
import { createPackAwareFetchBytes } from './mapPacks';
import type { DecodedHeightGrid, TileWater } from './types';

function makeHeightGrid(srcN: number, heightsY: Float32Array): DecodedHeightGrid {
  const heightsDm = new Int16Array(heightsY.length);
  let minGameY = Infinity;
  let maxGameY = -Infinity;
  for (let i = 0; i < heightsY.length; i++) {
    const v = heightsY[i]!;
    heightsDm[i] = Math.round(v * 10);
    if (v < minGameY) minGameY = v;
    if (v > maxGameY) maxGameY = v;
  }
  return {
    heightsDm,
    heightsY,
    samplesPerSide: srcN,
    heightBase: 0,
    minGameY: Number.isFinite(minGameY) ? minGameY : 0,
    maxGameY: Number.isFinite(maxGameY) ? maxGameY : 0,
  };
}

function makeFlatGrid(srcN: number, elev: number): DecodedHeightGrid {
  const heightsY = new Float32Array(srcN * srcN);
  heightsY.fill(elev);
  return makeHeightGrid(srcN, heightsY);
}

function makeLinearWater(
  name: string,
  ptsMeters: Array<[number, number]>,
  widthM: number,
  isRiver = false,
  osmId = 0
): TileWater {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsMeters) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    isPolygon: false,
    isRiver,
    widthDm: Math.round(widthM * 10),
    name,
    ptsDm,
  };
}

function makeDummyApproachProfile(
  osmId: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y: number,
  halfW = 3.0
): ConformedRoadProfile {
  const count = 4;
  const xs = new Float32Array(count);
  const zs = new Float32Array(count);
  const ys = new Float32Array(count);
  const leftYs = new Float32Array(count);
  const rightYs = new Float32Array(count);
  const dists = new Float32Array(count);
  const perpX = new Float32Array(count);
  const perpZ = new Float32Array(count);
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz) || 1;
  const px = -dz / len;
  const pz = dx / len;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    xs[i] = x0 + dx * t;
    zs[i] = z0 + dz * t;
    ys[i] = y;
    leftYs[i] = y;
    rightYs[i] = y;
    dists[i] = len * t;
    perpX[i] = px;
    perpZ[i] = pz;
  }
  return {
    road: {
      id: `r_${osmId}`,
      osmId,
      roadClass: 3,
      widthM: halfW * 2,
      oneway: 0,
      bridge: false,
      tunnel: false,
      layer: 0,
      name: 'Test',
      ptsDm: [Math.round(x0 * 10), Math.round(z0 * 10), Math.round(x1 * 10), Math.round(z1 * 10)],
    },
    xs,
    zs,
    ys,
    leftYs,
    rightYs,
    dists,
    perpX,
    perpZ,
    halfW,
    yOff: 0,
    count,
    isBridge: false,
  } as unknown as ConformedRoadProfile;
}

test('carveLinearRiverbedsAndBanksExperimental carves riverbed below water, locks borders, respects protectedMask, and creates zero new I9 cliffs', () => {
  const tileSizeM = 100;
  const spacingM = 4;
  const srcN = 26;
  const raw = new Float32Array(srcN * srcN);
  // 16 m tall mound across the center of the channel (simulating a DSM bridge bump)
  for (let r = 0; r < srcN; r++) {
    const z = -tileSizeM * 0.5 + r * spacingM;
    for (let c = 0; c < srcN; c++) {
      const x = -tileSizeM * 0.5 + c * spacingM;
      const bump = Math.abs(z) < 20 ? 16 * Math.exp(-(x * x) / 300) : 0;
      raw[r * srcN + c] = 100 + bump;
    }
  }
  const grid: DecodedHeightGrid = makeHeightGrid(srcN, raw);
  const stream = makeLinearWater('Test River', [[0, -50], [0, 50]], 12, true);
  const wp = buildTileWaterProfiles([stream], grid, tileSizeM);
  const heights = new Float32Array(raw);
  const protectedMask = new Uint8Array(srcN * srcN);
  // Protect a ground culvert crossing at z = 24
  for (let c = 0; c < srcN; c++) {
    const row = Math.round((24 + tileSizeM * 0.5) / spacingM);
    protectedMask[row * srcN + c] = 1;
  }

  carveLinearRiverbedsAndBanksExperimental(
    heights,
    raw,
    srcN,
    tileSizeM,
    spacingM,
    [stream],
    wp,
    protectedMask,
    null
  );

  // Tile borders remain 100% locked
  for (let i = 0; i < srcN; i++) {
    assert.equal(heights[i], raw[i], `top border changed at ${i}`);
    assert.equal(heights[(srcN - 1) * srcN + i], raw[(srcN - 1) * srcN + i], `bottom border changed at ${i}`);
    assert.equal(heights[i * srcN], raw[i * srcN], `left border changed at ${i}`);
    assert.equal(heights[i * srcN + (srcN - 1)], raw[i * srcN + (srcN - 1)], `right border changed at ${i}`);
  }

  // Protected ground culvert row stays intact
  const protRow = Math.round((24 + tileSizeM * 0.5) / spacingM);
  for (let c = 1; c < srcN - 1; c++) {
    assert.equal(heights[protRow * srcN + c], raw[protRow * srcN + c]);
  }

  // Open channel center (x=0, z=0) is carved below raw terrain toward waterY - WATER_RIVERBED_DEPTH_M
  const midRow = Math.round(tileSizeM * 0.5 / spacingM);
  const midCol = Math.round(tileSizeM * 0.5 / spacingM);
  const midIdx = midRow * srcN + midCol;
  const wY = evalLinearWaterY(wp.byWaterIndex[0]!, 50);
  assert.ok(heights[midIdx] < raw[midIdx] - 8.0, `expected deep carve, got ${heights[midIdx]} vs raw ${raw[midIdx]}`);
  assert.ok(heights[midIdx] <= Math.max(wY - WATER_RIVERBED_DEPTH_M, raw[midIdx] - 3.9));

  // Zero new > 4 m jump edges (I9 invariant)
  for (let r = 0; r < srcN; r++) {
    for (let c = 0; c < srcN; c++) {
      const i = r * srcN + c;
      for (const [dr, dc] of [[0, 1], [1, 0]]) {
        if (r + dr >= srcN || c + dc >= srcN) continue;
        const j = (r + dr) * srcN + (c + dc);
        const jr = Math.abs(raw[i] - raw[j]);
        if (jr > 4.0) continue;
        const jg = Math.abs(heights[i] - heights[j]);
        assert.ok(jg <= 4.0 + 1e-4, `new I9 edge at (${r},${c}): raw=${jr.toFixed(2)} grd=${jg.toFixed(2)}`);
      }
    }
  }
});

test('gradeTerrainHeightsUnderRoads prevents raised bridge-approach dam inside linear river only when experimentalLinearWater is provided', () => {
  const tileSizeM = 100;
  const spacingM = 4;
  const srcN = 26;
  const grid = makeFlatGrid(srcN, 100);
  const stream = makeLinearWater('Quebrada Test', [[-50, 0], [50, 0]], 4, false);
  const wp = buildTileWaterProfiles([stream], grid, tileSizeM);
  const mask = buildLinearWaterChannelMask([stream], wp, srcN, tileSizeM, spacingM);
  assert.ok(mask && mask.insideMask.some((v) => v === 1));

  // Two raised approach roads meeting a short 12 m bridge over the stream at z=0
  const southApproach = makeDummyApproachProfile(1001, 0, -40, 0, -6, 103.0, 3.0);
  const northApproach = makeDummyApproachProfile(1002, 0, 6, 0, 40, 103.0, 3.0);

  const classicGraded = gradeTerrainHeightsUnderRoads(
    grid.heightsY,
    srcN,
    tileSizeM,
    spacingM,
    [southApproach, northApproach],
    false,
    [],
    [],
    null,
    wp
  );
  const expGraded = gradeTerrainHeightsUnderRoads(
    grid.heightsY,
    srcN,
    tileSizeM,
    spacingM,
    [southApproach, northApproach],
    false,
    [],
    [],
    null,
    wp,
    null,
    undefined,
    [stream]
  );

  const midRow = Math.round(tileSizeM * 0.5 / spacingM);
  const midCol = Math.round(tileSizeM * 0.5 / spacingM);
  const midIdx = midRow * srcN + midCol;
  // Classic builds a dirt dam inside the channel (> 101.5 m)
  assert.ok(classicGraded[midIdx] > 101.5, `expected classic dam > 101.5, got ${classicGraded[midIdx]}`);
  // Experimental keeps the riverbed strictly BELOW water (<= 100.0 - 0.5 + Bias)
  assert.ok(expGraded[midIdx] < 99.65, `expected exp carved riverbed < 99.65, got ${expGraded[midIdx]}`);
});

test('real 10_63: Río Medellín (254362057) and Quebrada La Corralita (1500890680) are carved below bridges with zero dirt dam in experimental mode', async () => {
  const ROOT = path.resolve('public/maps/aburra');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const graph = decodeGraphBin(
    new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'graph.bin.gz'))))
  );
  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(ROOT, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw);
  const load = async (k: string) => {
    if (!manifest.tiles?.[k]) return null;
    const tb = await packFetch(`/maps/aburra/tiles/t_${k}.json.gz`);
    const hb = await packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`);
    return {
      tile: await decodeTileBytes(tb),
      grid: await decodeHeightBytes(hb, 126, manifest.heightBase),
    };
  };

  const c = (await load('10_63'))!;
  const loaded = await Promise.all([
    load('10_62'), load('10_64'), load('9_63'), load('11_63'),
    load('9_62'), load('11_62'), load('9_64'), load('11_64'),
  ]);
  const neighbors = {
    north: loaded[0]?.grid ?? null, south: loaded[1]?.grid ?? null,
    west: loaded[2]?.grid ?? null, east: loaded[3]?.grid ?? null,
    nw: loaded[4]?.grid ?? null, ne: loaded[5]?.grid ?? null,
    sw: loaded[6]?.grid ?? null, se: loaded[7]?.grid ?? null,
  };
  const neighborTiles = {
    north: loaded[0]?.tile ?? null, south: loaded[1]?.tile ?? null,
    west: loaded[2]?.tile ?? null, east: loaded[3]?.tile ?? null,
    nw: loaded[4]?.tile ?? null, ne: loaded[5]?.tile ?? null,
    sw: loaded[6]?.tile ?? null, se: loaded[7]?.tile ?? null,
  };

  const bundle = buildTileNearGeometryBundle(
    c.tile, c.grid, manifest.tileSize, manifest.heightSpacing,
    neighbors, graph, neighborTiles, null, 'clasico', false, true
  );
  const raw = bundle.surfaceIndex.rawHeightsY;
  const grd = bundle.surfaceIndex.gradedHeightsY;
  const n = bundle.surfaceIndex.srcN;
  const sp = bundle.surfaceIndex.spacingM;
  const half = manifest.tileSize * 0.5;
  const s = (arr: Float32Array, x: number, z: number) =>
    sampleHeightGridBilinear(arr, -half, -half, n, n, sp, x, z);

  // Under 254362057 (Río Medellín, waterY = 428.64 m): full open channel strictly below water surface (zero dirt dam)
  const wY254 = 428.64;
  for (const [px, pz] of [
    [-188, 149],
    [-184, 149],
    [-180, 149],
    [-176, 149],
    [-184, 146],
    [-182, 154],
  ]) {
    const g = s(grd, px, pz);
    assert.ok(g < wY254 - 0.1, `254362057 channel blocked at (${px},${pz}): grd=${g.toFixed(2)} >= water=${wY254}`);
  }

  // Under 1500890680 (Quebrada La Corralita, ~(214, -30)): no dirt dam above raw, strictly below water (450.89 m)
  const r1500 = s(raw, 214, -30);
  const g1500 = s(grd, 214, -30);
  assert.ok(g1500 <= r1500, `1500890680 raised riverbed: raw=${r1500.toFixed(2)} grd=${g1500.toFixed(2)}`);
  assert.ok(g1500 < 450.6, `1500890680 riverbed not below water: grd=${g1500.toFixed(2)}`);
});

test('carveLinearRiverbedsAndBanksExperimental forceChannelMask keeps bridge riverbed below water even between tight high abutments', () => {
  const tileSizeM = 100;
  const spacingM = 4;
  const srcN = 26;
  const raw = new Float32Array(srcN * srcN);
  // 16 m tall DSM mound across the channel, plus two tight locked bridge abutments just 20 m apart
  for (let r = 0; r < srcN; r++) {
    const z = -tileSizeM * 0.5 + r * spacingM;
    for (let c = 0; c < srcN; c++) {
      const x = -tileSizeM * 0.5 + c * spacingM;
      raw[r * srcN + c] = Math.abs(z) < 20 ? 116 : 100;
    }
  }
  const grid = makeHeightGrid(srcN, raw);
  const river = makeLinearWater('Test Canal', [[0, -50], [0, 50]], 16, true, 99);
  const wp = buildTileWaterProfiles([river], grid, tileSizeM);
  const heights = new Float32Array(raw);
  const protectedMask = new Uint8Array(srcN * srcN);
  const forceChannelMask = new Uint8Array(srcN * srcN);
  for (let r = 0; r < srcN; r++) {
    const z = -tileSizeM * 0.5 + r * spacingM;
    for (let c = 0; c < srcN; c++) {
      const x = -tileSizeM * 0.5 + c * spacingM;
      // Tight bridge abutments at x = ±10..±18, z = -4..4
      if (Math.abs(z) <= 4 && Math.abs(x) >= 10 && Math.abs(x) <= 18) {
        protectedMask[r * srcN + c] = 1;
      }
      if (Math.abs(z) <= 12) {
        forceChannelMask[r * srcN + c] = 1;
      }
    }
  }

  carveLinearRiverbedsAndBanksExperimental(
    heights,
    raw,
    srcN,
    tileSizeM,
    spacingM,
    [river],
    wp,
    protectedMask,
    null,
    forceChannelMask
  );

  // Abutments stay untouched at 116 m
  const midRow = Math.round(tileSizeM * 0.5 / spacingM);
  const westAbutCol = Math.round((-14 + tileSizeM * 0.5) / spacingM);
  const eastAbutCol = Math.round((14 + tileSizeM * 0.5) / spacingM);
  assert.equal(heights[midRow * srcN + westAbutCol], 116);
  assert.equal(heights[midRow * srcN + eastAbutCol], 116);

  // Entire open channel under the bridge (x = -6, -2, 2, 6) stays strictly below water surface
  const wY = evalLinearWaterY(wp.byWaterIndex[0]!, 50);
  for (const x of [-6, -2, 2, 6]) {
    const col = Math.round((x + tileSizeM * 0.5) / spacingM);
    const y = heights[midRow * srcN + col];
    assert.ok(y <= wY - WATER_RIVERBED_DEPTH_M + 1e-4, `channel dammed at x=${x}: y=${y.toFixed(2)} wY=${wY.toFixed(2)}`);
  }
});

test('computeSymmetricBorderRiverbedCaps is commutative across N/S and W/E seams, ignores corners and single-sided water', () => {
  const srcN = 26;
  const tileSizeM = 100;
  const spacingM = tileSizeM / (srcN - 1);

  const flatHeights = (h: number) => {
    const arr = new Float32Array(srcN * srcN);
    arr.fill(h);
    return arr;
  };
  const gridN = makeHeightGrid(srcN, flatHeights(120));
  const gridS = makeHeightGrid(srcN, flatHeights(112));
  const gridE = makeHeightGrid(srcN, flatHeights(108));

  // Linear river running N->S along x = 0 across north/south seam
  const riverNS = makeLinearWater('River NS', [[0, -50], [0, 50]], 16, false, 1);
  // Single-sided water only on north tile at x = 32, touching south border
  const pondOnlyN = makeLinearWater('Pond N', [[32, 30], [32, 50]], 8, false, 2);
  // River touching tile corners (ignored on all 4 corners)
  const cornerRiver = makeLinearWater('Corner', [[-50, -50], [-50, 50]], 20, false, 3);
  // Linear river running W->E along z = 0 across west/east seam
  const riverWE = makeLinearWater('River WE', [[-50, 0], [50, 0]], 16, false, 4);

  const waterN = [riverNS, pondOnlyN, cornerRiver];
  const waterS = [riverNS, cornerRiver];
  const waterE = [riverWE];

  const wpN = buildTileWaterProfiles(waterN, gridN, tileSizeM);
  const wpS = buildTileWaterProfiles(waterS, gridS, tileSizeM);
  const wpE = buildTileWaterProfiles(waterE, gridE, tileSizeM);

  const capsN = computeSymmetricBorderRiverbedCaps(
    waterN,
    wpN,
    srcN,
    tileSizeM,
    spacingM,
    { south: { water: waterS }, east: { water: waterE } },
    { south: gridS, east: gridE }
  );
  const capsS = computeSymmetricBorderRiverbedCaps(
    waterS,
    wpS,
    srcN,
    tileSizeM,
    spacingM,
    { north: { water: waterN } },
    { north: gridN }
  );
  const capsE = computeSymmetricBorderRiverbedCaps(
    waterE,
    wpE,
    srcN,
    tileSizeM,
    spacingM,
    { west: { water: waterN } },
    { west: gridN }
  );

  assert.ok(capsN && capsS);
  const capsNVal = capsN as Float32Array;
  const capsSVal = capsS as Float32Array;
  const expectedMinBed = evalLinearWaterY(wpS.byWaterIndex[0]!, 0) - WATER_RIVERBED_DEPTH_M;
  // Exact byte-for-byte symmetry on north-south seam, taking min(capN, capS)
  let riverCount = 0;
  for (let c = 0; c < srcN; c++) {
    const valN: number = capsNVal[(srcN - 1) * srcN + c];
    const valS: number = capsSVal[c];
    assert.equal(valN, valS, `asymmetric cap at c=${c}: ${valN} vs ${valS}`);
    if (c === 0 || c === srcN - 1) {
      assert.equal(valN, Infinity, `corner c=${c} must stay unlocked`);
    } else {
      const x = -tileSizeM * 0.5 + c * spacingM;
      if (Math.abs(x) <= 8) {
        riverCount++;
        assert.ok(Math.abs(valN - expectedMinBed) < 1e-4, `expected min riverbed cap ${expectedMinBed.toFixed(2)} at x=${x}, got ${valN}`);
      } else if (Math.abs(x - 32) <= 6) {
        assert.equal(valN, Infinity, `single-sided pond at x=${x} must be ignored`);
      }
    }
  }
  assert.ok(riverCount >= 3);
  // Single-sided W->E river (absent on north tile) yields null on east tile
  assert.equal(capsE, null);

  // Verify carveLinearRiverbedsAndBanksExperimental opens the shared border with zero earthen dam
  const rawN = flatHeights(120);
  const heightsN = new Float32Array(rawN);
  const protectedMask = new Uint8Array(srcN * srcN);
  // Protect a single border vertex at x = 0 to mimic a ground-road culvert
  const culvertCol = Math.round(tileSizeM * 0.5 / spacingM);
  protectedMask[(srcN - 1) * srcN + culvertCol] = 1;
  carveLinearRiverbedsAndBanksExperimental(
    heightsN,
    rawN,
    srcN,
    tileSizeM,
    spacingM,
    waterN,
    wpN,
    protectedMask,
    null,
    null,
    capsNVal
  );
  assert.equal(heightsN[(srcN - 1) * srcN + culvertCol], 120, 'protected culvert border must stay untouched');
  const openCol = culvertCol - 1;
  assert.ok(heightsN[(srcN - 1) * srcN + openCol] <= expectedMinBed + 1e-4, 'open shared river border must drop to cap');
  assert.equal(heightsN[(srcN - 1) * srcN + 0], 120, 'corner must stay locked');
});

test('real 22_29/22_30/22_31: Río Medellín border dams are removed in experimental mode with symmetric seam caps and untouched classic mode', async () => {
  const ROOT = path.resolve('public/maps/aburra');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const graph = decodeGraphBin(
    new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'graph.bin.gz'))))
  );
  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(ROOT, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw);
  const cache = new Map<string, { tile: Awaited<ReturnType<typeof decodeTileBytes>>; grid: DecodedHeightGrid } | null>();
  const load = async (k: string) => {
    if (cache.has(k)) return cache.get(k)!;
    if (!manifest.tiles?.[k]) {
      cache.set(k, null);
      return null;
    }
    const tb = await packFetch(`/maps/aburra/tiles/t_${k}.json.gz`);
    const hb = await packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`);
    const res = {
      tile: await decodeTileBytes(tb),
      grid: await decodeHeightBytes(hb, 126, manifest.heightBase),
    };
    cache.set(k, res);
    return res;
  };
  const build = async (tx: number, tz: number, exp: boolean) => {
    const c = (await load(`${tx}_${tz}`))!;
    const loaded = await Promise.all([
      load(`${tx}_${tz - 1}`), load(`${tx}_${tz + 1}`), load(`${tx - 1}_${tz}`), load(`${tx + 1}_${tz}`),
      load(`${tx - 1}_${tz - 1}`), load(`${tx + 1}_${tz - 1}`), load(`${tx - 1}_${tz + 1}`), load(`${tx + 1}_${tz + 1}`),
    ]);
    const neighbors = {
      north: loaded[0]?.grid ?? null, south: loaded[1]?.grid ?? null,
      west: loaded[2]?.grid ?? null, east: loaded[3]?.grid ?? null,
      nw: loaded[4]?.grid ?? null, ne: loaded[5]?.grid ?? null,
      sw: loaded[6]?.grid ?? null, se: loaded[7]?.grid ?? null,
    };
    const neighborTiles = {
      north: loaded[0]?.tile ?? null, south: loaded[1]?.tile ?? null,
      west: loaded[2]?.tile ?? null, east: loaded[3]?.tile ?? null,
      nw: loaded[4]?.tile ?? null, ne: loaded[5]?.tile ?? null,
      sw: loaded[6]?.tile ?? null, se: loaded[7]?.tile ?? null,
    };
    return buildTileNearGeometryBundle(
      c.tile, c.grid, manifest.tileSize, manifest.heightSpacing,
      neighbors, graph, neighborTiles, null, 'clasico', false, exp
    );
  };

  const b29Exp = await build(22, 29, true);
  const b30Exp = await build(22, 30, true);
  const b31Exp = await build(22, 31, true);
  const b29Cls = await build(22, 29, false);
  const n = b29Exp.surfaceIndex.srcN;
  const sp = b29Exp.surfaceIndex.spacingM;
  const half = manifest.tileSize * 0.5;
  const col29 = Math.round((-86 + half) / sp);
  const col30 = Math.round((90 + half) / sp);

  // Classic keeps the raw mound locked at the tile border (180.70 m)
  assert.equal(b29Cls.surfaceIndex.gradedHeightsY[(n - 1) * n + col29], b29Cls.surfaceIndex.rawHeightsY[(n - 1) * n + col29]);

  // Experimental removes both Río Medellín border dams and keeps both sides byte-for-byte identical
  const y29S = b29Exp.surfaceIndex.gradedHeightsY[(n - 1) * n + col29];
  const y30N = b30Exp.surfaceIndex.gradedHeightsY[col29];
  assert.equal(y29S, y30N);
  assert.ok(y29S < 160.0, `expected 22_29<->22_30 border dam removed (< 160.0 m), got ${y29S.toFixed(2)}`);

  const y30S = b30Exp.surfaceIndex.gradedHeightsY[(n - 1) * n + col30];
  const y31N = b31Exp.surfaceIndex.gradedHeightsY[col30];
  assert.equal(y30S, y31N);
  assert.ok(y30S < 151.0, `expected 22_30<->22_31 border dam removed (< 151.0 m), got ${y30S.toFixed(2)}`);
});

