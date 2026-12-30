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
  CULVERT_HALF_LEN_M,
  evalLinearWaterY,
  filterCulvertedLinearWaterExperimental,
  stitchExperimentalLinearWaterProfiles,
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
import type { DecodedHeightGrid, RenderRoad, TileBuilding, TilePlaza, TileWater } from './types';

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
  const packFetch = createPackAwareFetchBytes(fetchRaw, { layout: manifest.packLayout });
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
  const packFetch = createPackAwareFetchBytes(fetchRaw, { layout: manifest.packLayout });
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
      neighbors, graph, neighborTiles, null, 'clasico', false, exp, false, !exp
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

function makeRoad(
  osmId: number,
  ptsMeters: Array<[number, number]>,
  opts?: { roadClass?: number; bridge?: boolean; tunnel?: boolean; layer?: number; widthM?: number }
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsMeters) ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  return {
    osmId,
    roadClass: opts?.roadClass ?? 5,
    widthM: opts?.widthM ?? 3.0,
    oneway: 0,
    name: '',
    bridge: opts?.bridge ?? false,
    tunnel: opts?.tunnel ?? false,
    layer: opts?.layer ?? 0,
    ptsDm,
  };
}

test('filterCulvertedLinearWaterExperimental detects underground stream crossings symmetrically, preserves bridges/rivers/polygons', () => {
  // Stream crossing west<->east tile border at world (0, 0)
  // Tile A center = (-250, 0), Tile B center = (250, 0)
  const streamA = makeLinearWater('Quebrada Culvert', [[150, 0], [250, 0]], 4, false, 7001);
  const streamB = makeLinearWater('Quebrada Culvert', [[-250, 0], [-150, 0]], 4, false, 7001);
  // Footpath crosses at grade inside tile B at local (-246, 0) -> world (4, 0)
  const footB = makeRoad(9001, [[-246, -15], [-246, 15]], { roadClass: 5, bridge: false, layer: 0 });
  // Real river and polygon water must never be filtered
  const mainRiver = makeLinearWater('Río Principal', [[-250, 0], [-150, 0]], 16, true, 7002);
  const polyRiver: TileWater = {
    osmId: 7003,
    isRiver: true,
    isPolygon: true,
    widthDm: 200,
    name: 'Lago',
    ptsDm: [-2500, -100, -2300, -100, -2300, 100, -2500, 100],
  };
  // Stream crossed by a real bridge must remain open
  const bridgedStream = makeLinearWater('Quebrada Puente', [[-250, 60], [-150, 60]], 4, false, 7004);
  const bridgeRoad = makeRoad(9002, [[-220, 40], [-220, 80]], { roadClass: 3, bridge: true, layer: 1 });
  // Stream passing under a building and a plaza
  const bldgStream = makeLinearWater('Quebrada Edificio', [[-250, -60], [-150, -60]], 4, false, 7005);
  const bldg: TileBuilding = {
    osmId: 8001,
    styleCode: 0,
    floors: 2,
    heightDm: 60,
    baseYdm: 0,
    name: '',
    polyDm: [-2100, -700, -1900, -700, -1900, -500, -2100, -500],
  };
  const plaza: TilePlaza = {
    osmId: 8002,
    name: '',
    ptsDm: [-2400, -700, -2250, -700, -2250, -500, -2400, -500],
  };

  const tileA = { centerX: -250, centerZ: 0, water: [streamA], renderRoads: [] as RenderRoad[], buildings: [], plazas: [] };
  const tileB = {
    centerX: 250,
    centerZ: 0,
    water: [streamB, mainRiver, polyRiver, bridgedStream, bldgStream],
    renderRoads: [footB, bridgeRoad],
    buildings: [bldg],
    plazas: [plaza],
  };

  const resA = filterCulvertedLinearWaterExperimental(tileA.water, tileA.centerX, tileA.centerZ, tileA, { east: tileB });
  const resB = filterCulvertedLinearWaterExperimental(tileB.water, tileB.centerX, tileB.centerZ, tileB, { west: tileA });

  assert.equal(resA.changed, true);
  assert.equal(resB.changed, true);

  // Tile A's border end (world (0,0), within CULVERT_HALF_LEN_M of hit at world (4,0)) must be culverted
  const aOpen = resA.openWater.filter((w) => w.osmId === 7001);
  assert.ok(aOpen.length === 1);
  const aMaxX = Math.max(...aOpen[0].ptsDm.filter((_, i) => i % 2 === 0)) * 0.1;
  assert.ok(aMaxX <= 250 - (CULVERT_HALF_LEN_M - 4) + 5, `expected A border end culverted, got maxX=${aMaxX}`);

  // Tile B's border end (world (0,0)) must also be culverted, leaving only downstream open piece
  const bOpen = resB.openWater.filter((w) => w.osmId === 7001);
  assert.ok(bOpen.length === 1);
  const bMinX = Math.min(...bOpen[0].ptsDm.filter((_, i) => i % 2 === 0)) * 0.1;
  assert.ok(bMinX >= -250 + (CULVERT_HALF_LEN_M + 4) - 5, `expected B border end culverted, got minX=${bMinX}`);

  // Main river, polygon water, and bridged stream remain completely intact
  assert.equal(resB.openWater.filter((w) => w.osmId === 7002).length, 1);
  assert.equal(resB.openWater.filter((w) => w.osmId === 7003).length, 1);
  const brOpen = resB.openWater.filter((w) => w.osmId === 7004);
  assert.equal(brOpen.length, 1);
  assert.deepEqual(brOpen[0].ptsDm, bridgedStream.ptsDm);

  // Building + plaza stream (len 100 m, hits at x=-240..-225 and x=-210..-190) is culverted across those spans
  const blOpen = resB.openWater.filter((w) => w.osmId === 7005);
  assert.ok(blOpen.length === 1);
  const blMinX = Math.min(...blOpen[0].ptsDm.filter((_, i) => i % 2 === 0)) * 0.1;
  assert.ok(blMinX > -165, `expected building/plaza culvert to cover up to ~-158, got minX=${blMinX}`);
});

test('carveLinearRiverbedsAndBanksExperimental does not carve artificial canyon from steep midpoint-clamp overshoot', () => {
  const tileSizeM = 100;
  const spacingM = 4;
  const srcN = 26;
  const raw = new Float32Array(srcN * srcN);
  // Steep hillside sloping 10% downhill in +X (y = 100 at x=-50 to y = 90 at x=50)
  for (let r = 0; r < srcN; r++) {
    for (let c = 0; c < srcN; c++) {
      const x = -tileSizeM * 0.5 + c * spacingM;
      raw[r * srcN + c] = 95 - x * 0.1;
    }
  }
  const grid = makeHeightGrid(srcN, raw);
  const stream = makeLinearWater('Quebrada Empinada', [[-50, 0], [50, 0]], 4, false, 8888);
  const wp = buildTileWaterProfiles([stream], grid, tileSizeM);
  const heights = new Float32Array(raw);

  carveLinearRiverbedsAndBanksExperimental(heights, raw, srcN, tileSizeM, spacingM, [stream], wp);

  const midRow = Math.round(tileSizeM * 0.5 / spacingM);
  // Upstream end (-34, 0) must stay >= profWY - WATER_RIVERBED_DEPTH_M (never pushed down by the flat-slope midpoint clamp)
  const upX = -34;
  const upCol = Math.round((upX + tileSizeM * 0.5) / spacingM);
  const upIdx = midRow * srcN + upCol;
  const t = (upX - (-50)) / 100;
  const profAtStart = evalLinearWaterY(wp.byWaterIndex[0]!, 0);
  const profAtEnd = evalLinearWaterY(wp.byWaterIndex[0]!, 100);
  const profAtUp = profAtStart + (profAtEnd - profAtStart) * t;
  const minAllowedBed = profAtUp - WATER_RIVERBED_DEPTH_M - 1e-3;
  assert.ok(
    heights[upIdx] >= minAllowedBed,
    `expected upstream bed >= ${minAllowedBed.toFixed(2)} (no midpoint-clamp overshoot), got ${heights[upIdx].toFixed(2)}`
  );
  // Verify the flat-slope midpoint clamp itself would have been strictly lower than profAtUp at the upstream end
  const maxDy = 100 * 0.018;
  const clampedStart = 0.5 * (profAtStart + profAtEnd) + 0.5 * maxDy;
  const clampedEnd = 0.5 * (profAtStart + profAtEnd) - 0.5 * maxDy;
  const clampedAtUp = clampedStart + (clampedEnd - clampedStart) * t;
  assert.ok(clampedAtUp < profAtUp - 0.5, `expected test case to exercise midpoint clamp (${clampedAtUp.toFixed(2)} < ${profAtUp.toFixed(2)})`);
});

test('real 9_61 + 8_61: culverted Quebrada Bellavista does not carve park footpath or border seam in experimental mode', async () => {
  const ROOT = path.resolve('public/maps/aburra');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const graph = decodeGraphBin(
    new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'graph.bin.gz'))))
  );
  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(ROOT, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw, { layout: manifest.packLayout });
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

  const b9Exp = await build(9, 61, true);
  const b8Exp = await build(8, 61, true);
  const n = b9Exp.surfaceIndex.srcN;
  const sp = b9Exp.surfaceIndex.spacingM;
  const half = manifest.tileSize * 0.5;
  const s = (arr: Float32Array, x: number, z: number) =>
    sampleHeightGridBilinear(arr, -half, -half, n, n, sp, x, z);

  // West border (-250, 206.9) stays intact (previously dropped -2.66 m) and matches 8_61 east border identically
  const rowBorder = Math.round((206.9 + half) / sp);
  const y9W = b9Exp.surfaceIndex.gradedHeightsY[rowBorder * n];
  const y8E = b8Exp.surfaceIndex.gradedHeightsY[rowBorder * n + (n - 1)];
  const r9W = b9Exp.surfaceIndex.rawHeightsY[rowBorder * n];
  assert.equal(y9W, y8E);
  assert.ok(Math.abs(y9W - r9W) < 0.25, `expected border (-250,206.9) preserved, got grd=${y9W.toFixed(2)} raw=${r9W.toFixed(2)}`);

  // Park footpath node (-246.5, 200.1) is not carved into a stream canyon
  const rNode = s(b9Exp.surfaceIndex.rawHeightsY, -246.5, 200.1);
  const gNode = s(b9Exp.surfaceIndex.gradedHeightsY, -246.5, 200.1);
  assert.ok(Math.abs(gNode - rNode) < 1.0, `expected footpath node intact, got grd=${gNode.toFixed(2)} raw=${rNode.toFixed(2)}`);

  // Steep midpoint-clamp crater at pt[5] (-210.7, 127.7) is eliminated (previously dropped -4.31 m)
  const rPt5 = s(b9Exp.surfaceIndex.rawHeightsY, -210.7, 127.7);
  const gPt5 = s(b9Exp.surfaceIndex.gradedHeightsY, -210.7, 127.7);
  assert.ok(rPt5 - gPt5 < 2.0, `expected no deep midpoint-clamp canyon at pt[5], got drop=${(rPt5 - gPt5).toFixed(2)} m`);

  // No water triangles rendered over the culverted park footpath intersection (-246.5, 200.1)
  if (b9Exp.water) {
    const p = b9Exp.water.positions;
    let hits = 0;
    for (let i = 0; i < p.length; i += 9) {
      const mx = (p[i] + p[i + 3] + p[i + 6]) / 3;
      const mz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
      if (Math.hypot(mx - (-246.5), mz - 200.1) < 14.0) hits++;
    }
    assert.equal(hits, 0, `expected 0 water triangles over culverted park crossing, got ${hits}`);
  }
});

test('stitchExperimentalLinearWaterProfiles stitches river borders symmetrically and preserves non-river low envelopes', () => {
  const srcN = 26;
  const tileSizeM = 100;
  const gridN = makeFlatGrid(srcN, 108);
  const gridS = makeFlatGrid(srcN, 104);
  const riverN = makeLinearWater('Río Sym', [[0, -50], [0, 0], [0, 50]], 20, true, 555);
  const riverS = makeLinearWater('Río Sym', [[0, -50], [0, 0], [0, 50]], 20, true, 555);

  const rawN = buildTileWaterProfiles([riverN], gridN, tileSizeM);
  const rawS = buildTileWaterProfiles([riverS], gridS, tileSizeM);

  const stN = stitchExperimentalLinearWaterProfiles(
    [riverN], rawN, gridN, tileSizeM, 0, -50,
    { south: { centerX: 0, centerZ: 50, water: [riverS] } },
    { south: gridS }
  );
  const stS = stitchExperimentalLinearWaterProfiles(
    [riverS], rawS, gridS, tileSizeM, 0, 50,
    { north: { centerX: 0, centerZ: -50, water: [riverN] } },
    { north: gridN }
  );

  const yNEnd = evalLinearWaterY(stN.byWaterIndex[0]!, 100);
  const ySStart = evalLinearWaterY(stS.byWaterIndex[0]!, 0);
  assert.equal(yNEnd, ySStart, 'shared border river elevation must match bit-for-bit');
  assert.ok(yNEnd <= evalLinearWaterY(rawS.byWaterIndex[0]!, 0) + 1e-5);
});

test('real 10_58/10_57/10_56: Río Medellín renders as a continuous border-stitched ribbon with zero vertical cuts or terrain pokes in 10_57', async () => {
  const ROOT = path.resolve('public/maps/aburra');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const graph = decodeGraphBin(
    new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'graph.bin.gz'))))
  );
  const fetchRaw = async (url: string) => {
    const buf = fs.readFileSync(path.join(ROOT, url.replace(/^\/maps\/aburra\//, '')));
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const packFetch = createPackAwareFetchBytes(fetchRaw, { layout: manifest.packLayout });
  const cache = new Map<string, { tile: Awaited<ReturnType<typeof decodeTileBytes>>; grid: DecodedHeightGrid } | null>();
  const load = async (k: string) => {
    if (cache.has(k)) return cache.get(k)!;
    if (!manifest.tiles?.[k]) { cache.set(k, null); return null; }
    const tb = await packFetch(`/maps/aburra/tiles/t_${k}.json.gz`);
    const hb = await packFetch(`/maps/aburra/tiles/h_${k}.bin.gz`);
    const res = {
      tile: await decodeTileBytes(tb),
      grid: await decodeHeightBytes(hb, 126, manifest.heightBase),
    };
    cache.set(k, res);
    return res;
  };
  const build = async (tx: number, tz: number) => {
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
    return {
      c,
      neighbors,
      neighborTiles,
      bundle: buildTileNearGeometryBundle(
        c.tile, c.grid, manifest.tileSize, manifest.heightSpacing,
        neighbors, graph, neighborTiles, null, 'clasico', false, true
      ),
    };
  };

  const r58 = await build(10, 58);
  const r57 = await build(10, 57);
  const r56 = await build(10, 56);

  // Stitched border elevations match exactly across 10_58<->10_57 and 10_57<->10_56
  const st58 = stitchExperimentalLinearWaterProfiles(
    r58.c.tile.water, buildTileWaterProfiles(r58.c.tile.water, r58.c.grid, manifest.tileSize),
    r58.c.grid, manifest.tileSize, r58.c.tile.centerX, r58.c.tile.centerZ, r58.neighborTiles, r58.neighbors
  );
  const st57 = stitchExperimentalLinearWaterProfiles(
    r57.c.tile.water, buildTileWaterProfiles(r57.c.tile.water, r57.c.grid, manifest.tileSize),
    r57.c.grid, manifest.tileSize, r57.c.tile.centerX, r57.c.tile.centerZ, r57.neighborTiles, r57.neighbors
  );
  const st56 = stitchExperimentalLinearWaterProfiles(
    r56.c.tile.water, buildTileWaterProfiles(r56.c.tile.water, r56.c.grid, manifest.tileSize),
    r56.c.grid, manifest.tileSize, r56.c.tile.centerX, r56.c.tile.centerZ, r56.neighborTiles, r56.neighbors
  );
  const idx58 = r58.c.tile.water.findIndex((w) => w.isRiver);
  const idx57 = r57.c.tile.water.findIndex((w) => w.isRiver);
  const idx56 = r56.c.tile.water.findIndex((w) => w.isRiver);
  const p58 = st58.byWaterIndex[idx58]!;
  const p57 = st57.byWaterIndex[idx57]!;
  const p56 = st56.byWaterIndex[idx56]!;
  assert.equal(p58.waterY[p58.waterY.length - 1], p57.waterY[0], '10_58<->10_57 river seam must match exactly');
  assert.equal(p57.waterY[p57.waterY.length - 1], p56.waterY[0], '10_57<->10_56 river seam must match exactly');

  // Verify every quad pair on Río Medellín in 10_57 shares exact vertex heights (0 vertical cuts)
  // and has zero terrain triangles poking above water centroids
  const p = r57.bundle.water!.positions;
  const grd = r57.bundle.surfaceIndex.gradedHeightsY;
  const n = r57.bundle.surfaceIndex.srcN;
  const sp = r57.bundle.surfaceIndex.spacingM;
  const half = manifest.tileSize * 0.5;
  let prevY1: number | null = null;
  for (let i = 0; i < 11 * 18; i += 18) {
    const y0 = p[i + 1];
    const y1 = p[i + 4];
    if (prevY1 !== null) {
      assert.ok(Math.abs(y0 - prevY1) < 1e-4, `vertical step between quads at Q${i / 18}: ${prevY1.toFixed(3)} vs ${y0.toFixed(3)}`);
    }
    prevY1 = y1;
    for (const off of [0, 9]) {
      const mx = (p[i + off] + p[i + off + 3] + p[i + off + 6]) / 3;
      const my = (p[i + off + 1] + p[i + off + 4] + p[i + off + 7]) / 3;
      const mz = (p[i + off + 2] + p[i + off + 5] + p[i + off + 8]) / 3;
      const gy = sampleHeightGridBilinear(grd, -half, -half, n, n, sp, mx, mz);
      assert.ok(gy <= my + 0.02, `terrain poked above Río Medellín at (${mx.toFixed(1)},${mz.toFixed(1)}): grd=${gy.toFixed(2)} water=${my.toFixed(2)}`);
    }
  }
});



