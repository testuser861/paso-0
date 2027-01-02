import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TileStreamer } from './TileStreamer';
import {
  applyMountainRingHeightY,
  generateProceduralTileData,
  getSyntheticRoadGraph,
  getSyntheticTileEdgeMask,
  MAX_FLIGHT_ALTITUDE_MASL,
  MOUNTAIN_PLAYABLE_EXTEND_TILES,
  MOUNTAIN_RING_TILES,
  ROAD_MAX_ALTITUDE_MASL,
  synthesizeTileHeightGrid,
} from './proceduralTileGenerator';
import {
  clampToMountainCordillera,
  getMountainCordilleraBoundsXZ,
} from './playableBoundary';
import { buildTilePropPlacements } from './geometry/propsAndBuildings';
import { sampleTerrainVertexColor } from './geometry/terrain';
import type { AburraManifest, DecodedHeightGrid, TileData } from './types';

function makeRealStyleManifest(): AburraManifest {
  return {
    version: 1,
    origin: { lat: 6.2442, lng: -75.5812 },
    tileSize: 500,
    gridOriginXZ: { minX: -10000, minZ: -18000 },
    cols: 4,
    rows: 4,
    heightBase: 1300,
    heightSpacing: 4,
    regions: [{ id: 'caldas', nombre: 'Caldas', tiles: ['1_1'] }],
    municipalities: ['Caldas'],
    barrios: ['Centro'],
    tiles: {
      '1_1': { region: 'caldas', bytes: 10000, buildings: 380, roads: 42, minY: 1750, maxY: 1790 },
      '2_1': { region: 'caldas', bytes: 8000, buildings: 220, roads: 28, minY: 1760, maxY: 1810 },
      '1_2': { region: 'caldas', bytes: 2000, buildings: 8, roads: 3, minY: 1880, maxY: 1960 },
    },
    attribution: ['Test'],
  };
}

function makeBaseGrid(samples = 101, baseY = 450, slopeX = 0.05): DecodedHeightGrid {
  const heightsY = new Float32Array(samples * samples);
  const heightsDm = new Int16Array(samples * samples);
  for (let r = 0; r < samples; r++) {
    for (let c = 0; c < samples; c++) {
      const y = baseY + c * 20 * slopeX + r * 20 * 0.02;
      heightsY[r * samples + c] = y;
      heightsDm[r * samples + c] = Math.round(y * 10);
    }
  }
  return {
    heightsY,
    heightsDm,
    samplesPerSide: samples,
    heightBase: 1300,
    minGameY: heightsY[0],
    maxGameY: heightsY[heightsY.length - 1],
  };
}

// 1. Border stitching produces 0.00 m vertical step against a loaded neighbor grid
const manifest = makeRealStyleManifest();
const baseGrid = makeBaseGrid(101, 450, 0.04);
const westGrid = synthesizeTileHeightGrid(0, 1, manifest, baseGrid);
const eastGrid = synthesizeTileHeightGrid(1, 1, manifest, baseGrid, { west: westGrid });
const n = eastGrid.samplesPerSide;
let maxSeamDelta = 0;
for (let r = 0; r < n; r++) {
  const wEdge = westGrid.heightsY[r * n + (n - 1)];
  const eEdge = eastGrid.heightsY[r * n];
  const d = Math.abs(wEdge - eEdge);
  if (d > maxSeamDelta) maxSeamDelta = d;
}
assert.ok(maxSeamDelta < 1e-4, `Expected exact border match (<0.1mm), got ${maxSeamDelta}m`);

// 2. Road continuity stitching & determinism
const neighborWithRoad: TileData = {
  id: '1_1',
  ix: 1,
  iz: 1,
  centerX: manifest.gridOriginXZ.minX + 1.5 * 500,
  centerZ: manifest.gridOriginXZ.minZ + 1.5 * 500,
  region: 'caldas',
  renderRoads: [
    {
      osmId: 9001,
      roadClass: 3,
      widthM: 6.0,
      oneway: 0,
      name: 'Calle Real',
      bridge: false,
      tunnel: false,
      layer: 0,
      ptsDm: [1000, 0, 2480, 0], // Ends 2m from east border
    },
  ],
  graphEdges: [],
  buildings: Array.from({ length: 10 }, (_, i) => ({
    osmId: 8000 + i,
    styleCode: 0,
    floors: 2,
    heightDm: 60,
    baseYdm: 4500,
    name: '',
    polyDm: [i * 100 - 500, 200, i * 100 - 420, 200, i * 100 - 420, 280, i * 100 - 500, 280],
  })),
  water: [],
  green: [],
  rail: [],
  pois: [],
  boundaryGrid: { cellSizeM: 125, cols: 4, rows: 4, municipalityIds: [], barrioIds: [] },
};

const synthA = generateProceduralTileData(2, 1, manifest, eastGrid, { west: neighborWithRoad });
const synthB = generateProceduralTileData(2, 1, manifest, eastGrid, { west: neighborWithRoad });
assert.equal(synthA.isSynthetic, true);
assert.equal(synthA.region, 'caldas');
assert.deepEqual(synthA.renderRoads, synthB.renderRoads, 'generator must be deterministic');
assert.ok(synthA.renderRoads.length > 0, 'expected stitched/generated roads');
const hasWestBorderStitch = synthA.renderRoads.some((r) => {
  const nPts = r.ptsDm.length >> 1;
  return [0, nPts - 1].some((idx) => {
    const x = r.ptsDm[idx * 2] * 0.1;
    const z = r.ptsDm[idx * 2 + 1] * 0.1;
    return Math.abs(x + 250) < 0.5 && Math.abs(z) < 5.0;
  });
});
assert.ok(hasWestBorderStitch, 'expected road stitched seamlessly to west neighbor endpoint');
// Verify no repetitive diagonal cross-arm dead-end stubs were emitted on urban/suburban tile
for (const r of synthA.renderRoads) {
  assert.ok(
    !r.name.startsWith('Calle ') && !r.name.startsWith('Carrera '),
    `unexpected diagonal cross-arm stub "${r.name}"`
  );
}

// 3. Rural/wilderness corner generates unpaved roads and sparse/no buildings
const farCornerGrid = makeBaseGrid(126, 900, 0.32);
const ruralManifest: AburraManifest = {
  ...manifest,
  cols: 20,
  rows: 20,
  tiles: { '1_1': manifest.tiles['1_1'] },
};
const cornerTile = generateProceduralTileData(18, 18, ruralManifest, farCornerGrid);
assert.equal(cornerTile.isSynthetic, true);
assert.equal(cornerTile.buildings.length, 0, 'wilderness corner should have 0 buildings');
assert.equal(cornerTile.green.length, 0, 'synthetic tiles must not generate a central park/forest/sports polygon');
assert.equal(synthA.green.length, 0, 'synthetic tiles must not generate a central park/forest/sports polygon');
assert.ok(cornerTile.trees && cornerTile.trees.length > 50, 'wilderness corner should have lush vegetation');
for (const r of cornerTile.renderRoads) {
  assert.equal(r.unpaved, true, 'all roads in remote mountain corner must be unpaved');
}

// 4. Real map verification: TileStreamer with fillEmptyTiles: true covers ALL 40x72 = 2,880 tiles
const manifestPath = path.resolve(process.cwd(), 'public/maps/aburra/manifest.json');
if (fs.existsSync(manifestPath)) {
  const realManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as AburraManifest;
  const baseIndexPath = path.resolve(process.cwd(), 'public/maps/aburra/base/index.json');
  const baseIndexText = fs.existsSync(baseIndexPath) ? fs.readFileSync(baseIndexPath) : null;
  const packMap = new Map<string, string>();
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    disableWorker: true,
    fillEmptyTiles: true,
    fetchBytes: async (url) => {
      if (url.endsWith('/manifest.json')) return new TextEncoder().encode(JSON.stringify(realManifest));
      if (url.endsWith('/base/index.json') && baseIndexText) return new Uint8Array(baseIndexText);
      const localPath = path.resolve(process.cwd(), 'public', url.replace(/^\//, ''));
      if (fs.existsSync(localPath)) return new Uint8Array(fs.readFileSync(localPath));
      packMap.set(url, 'missing');
      throw new Error(`404: ${url}`);
    },
  });
  await streamer.init({ loadGraph: false });

  let baked = 0;
  let synthetic = 0;
  for (let iz = 0; iz < realManifest.rows; iz++) {
    for (let ix = 0; ix < realManifest.cols; ix++) {
      const cx = realManifest.gridOriginXZ.minX + (ix + 0.5) * realManifest.tileSize;
      const cz = realManifest.gridOriginXZ.minZ + (iz + 0.5) * realManifest.tileSize;
      assert.equal(streamer.isInsidePlayableArea(cx, cz), true, `tile ${ix}_${iz} must be playable`);
      if (streamer.isTileBaked(ix, iz)) baked++;
      if (streamer.isTileSynthetic(ix, iz)) synthetic++;
    }
  }
  assert.equal(baked + synthetic, realManifest.cols * realManifest.rows, 'full rectangle must be 100% covered');
  assert.equal(baked, Object.keys(realManifest.tiles).length, 'isTileBaked must only count real baked tiles');
  assert.ok(synthetic > 0, 'expected synthetic tiles filling empty slots');
  assert.equal(streamer.isInsidePlayableArea(50000, 50000), false, 'outside rectangle remains non-playable');

  // 5. Regression test for BUG 2: Race condition when loadBaseIndex() was NOT awaited before streaming 32_44
  const raceStreamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    disableWorker: true,
    fillEmptyTiles: true,
    fetchBytes: async (url) => {
      if (url.endsWith('/manifest.json')) return new TextEncoder().encode(JSON.stringify(realManifest));
      if (url.endsWith('/base/index.json') && baseIndexText) return new Uint8Array(baseIndexText);
      const localPath = path.resolve(process.cwd(), 'public', url.replace(/^\//, ''));
      if (fs.existsSync(localPath)) return new Uint8Array(fs.readFileSync(localPath));
      throw new Error(`404: ${url}`);
    },
  });
  await raceStreamer.loadManifest();
  // Fire loadBaseIndex() non-blocking just like aburraWorldAdapter.ts does
  void raceStreamer.loadBaseIndex().catch(() => null);
  const cx3244 = realManifest.gridOriginXZ.minX + 32.5 * realManifest.tileSize;
  const cz3244 = realManifest.gridOriginXZ.minZ + 44.5 * realManifest.tileSize;
  raceStreamer.update(cx3244, cz3244, 0, 0, false);
  await raceStreamer.waitForTiles(['32_44', '32_45']);
  const h3244 = raceStreamer.getHeightGrid('32_44');
  const h3245 = raceStreamer.getHeightGrid('32_45');
  assert.ok(h3244 && h3245, 'expected both 32_44 and 32_45 height grids loaded');
  assert.ok(
    h3244.minGameY > 1100 && h3244.maxGameY < 1450,
    `32_44 must load real b_8_11 mountain heights (got ${h3244.minGameY.toFixed(1)}..${h3244.maxGameY.toFixed(1)})`
  );
  assert.ok(
    h3244.maxGameY - h3244.minGameY > 25,
    `32_44 must not be flat (relief=${(h3244.maxGameY - h3244.minGameY).toFixed(1)}m)`
  );
  const sN = h3244.samplesPerSide;
  let max3244Seam = 0;
  for (let c = 0; c < sN; c++) {
    const southEdge3244 = h3244.heightsY[(sN - 1) * sN + c];
    const northEdge3245 = h3245.heightsY[c];
    const d = Math.abs(southEdge3244 - northEdge3245);
    if (d > max3244Seam) max3244Seam = d;
  }
  assert.ok(
    max3244Seam < 1.5,
    `32_44/32_45 border seam must be smooth (<1.5m), got ${max3244Seam.toFixed(2)}m`
  );

  // 6. Regression test for IDW fallback (baseGrid = null AND empty neighborGrids object)
  const idw3244 = synthesizeTileHeightGrid(32, 44, realManifest, null, {
    north: null,
    south: null,
    west: null,
    east: null,
  });
  assert.ok(
    idw3244.minGameY > 800 && idw3244.maxGameY - idw3244.minGameY > 8,
    `IDW fallback must follow surrounding manifest elevations & slope (got ${idw3244.minGameY.toFixed(1)}..${idw3244.maxGameY.toFixed(1)})`
  );

  // 7. Regression test for organic non-repetitive road graph & exact border portal continuity
  const roadGraph = getSyntheticRoadGraph(realManifest);
  const [deg0, deg1, deg2, deg3, deg4] = roadGraph.degreeCounts;
  const roadTileCount = roadGraph.activeTileCount;
  assert.ok(
    roadGraph.emptySyntheticCount > 0 && deg0 > 0,
    `expected empty roadless synthetic tiles, got empty=${roadGraph.emptySyntheticCount}`
  );
  assert.ok(
    deg4 / Math.max(1, roadTileCount) < 0.2,
    `expected rare 4-way intersections (<20%), got deg4=${deg4}/${roadTileCount}`
  );
  assert.equal(deg1, 0, `expected zero dangling dead-end synthetic road stubs, got deg1=${deg1}`);
  assert.ok(
    (deg1 + deg2) / Math.max(1, roadTileCount) > 0.6,
    `expected predominantly degree 2 organic corridors (>60%), got (${deg1}+${deg2})/${roadTileCount}`
  );

  // Verify zero synthetic road components are disconnected from baked road anchors
  const gCols = roadGraph.cols;
  const gRows = roadGraph.rows;
  const gIdx = (x: number, z: number) => z * gCols + x;
  const gVis = new Uint8Array(gCols * gRows);
  let disconnectedComps = 0;
  for (let gz = 0; gz < gRows; gz++) {
    for (let gx = 0; gx < gCols; gx++) {
      if (realManifest.tiles[`${gx}_${gz}`]) continue;
      const gid = gIdx(gx, gz);
      if (roadGraph.edgeMask[gid] === 0 || gVis[gid]) continue;
      const q = [gid];
      gVis[gid] = 1;
      let touchesBaked = false;
      for (let h = 0; h < q.length; h++) {
        const cur = q[h];
        const cx = cur % gCols;
        const cz = (cur - cx) / gCols;
        const m = roadGraph.edgeMask[cur];
        const checkN = (nx: number, nz: number) => {
          if (nx < 0 || nx >= gCols || nz < 0 || nz >= gRows) return;
          const bEnt = realManifest.tiles[`${nx}_${nz}`];
          if (bEnt) {
            if (bEnt.roads > 0) touchesBaked = true;
            return;
          }
          const nid = gIdx(nx, nz);
          if (!gVis[nid] && roadGraph.edgeMask[nid]) {
            gVis[nid] = 1;
            q.push(nid);
          }
        };
        if (m & 1) checkN(cx, cz - 1);
        if (m & 2) checkN(cx, cz + 1);
        if (m & 4) checkN(cx - 1, cz);
        if (m & 8) checkN(cx + 1, cz);
      }
      if (!touchesBaked) disconnectedComps++;
    }
  }
  assert.equal(disconnectedComps, 0, `expected 0 disconnected synthetic road components, got ${disconnectedComps}`);

  const hasMatchingEastWest = (west: TileData, east: TileData): boolean => {
    for (const rw of west.renderRoads) {
      const nW = rw.ptsDm.length >> 1;
      for (const iw of [0, nW - 1]) {
        const wx = rw.ptsDm[iw * 2] * 0.1;
        const wz = rw.ptsDm[iw * 2 + 1] * 0.1;
        if (Math.abs(wx - 250) > 0.2) continue;
        for (const re of east.renderRoads) {
          const nE = re.ptsDm.length >> 1;
          for (const ie of [0, nE - 1]) {
            const ex = re.ptsDm[ie * 2] * 0.1;
            const ez = re.ptsDm[ie * 2 + 1] * 0.1;
            if (Math.abs(ex + 250) <= 0.2 && Math.abs(wz - ez) <= 0.2) return true;
          }
        }
      }
    }
    return false;
  };
  const hasMatchingNorthSouth = (north: TileData, south: TileData): boolean => {
    for (const rn of north.renderRoads) {
      const nN = rn.ptsDm.length >> 1;
      for (const iN of [0, nN - 1]) {
        const nx = rn.ptsDm[iN * 2] * 0.1;
        const nz = rn.ptsDm[iN * 2 + 1] * 0.1;
        if (Math.abs(nz - 250) > 0.2) continue;
        for (const rs of south.renderRoads) {
          const nS = rs.ptsDm.length >> 1;
          for (const iS of [0, nS - 1]) {
            const sx = rs.ptsDm[iS * 2] * 0.1;
            const sz = rs.ptsDm[iS * 2 + 1] * 0.1;
            if (Math.abs(sz + 250) <= 0.2 && Math.abs(nx - sx) <= 0.2) return true;
          }
        }
      }
    }
    return false;
  };

  let checkedEW = 0;
  let checkedNS = 0;
  for (let iz = 0; iz < realManifest.rows; iz++) {
    for (let ix = 0; ix < realManifest.cols; ix++) {
      if (realManifest.tiles[`${ix}_${iz}`]) continue;
      const mask = getSyntheticTileEdgeMask(ix, iz, realManifest);
      if (mask.east && ix + 1 < realManifest.cols && !realManifest.tiles[`${ix + 1}_${iz}`] && checkedEW < 8) {
        const tw = generateProceduralTileData(ix, iz, realManifest, idw3244);
        const te = generateProceduralTileData(ix + 1, iz, realManifest, idw3244);
        assert.ok(hasMatchingEastWest(tw, te), `${ix}_${iz} east road must match ${ix + 1}_${iz} west road`);
        checkedEW++;
      }
      if (mask.south && iz + 1 < realManifest.rows && !realManifest.tiles[`${ix}_${iz + 1}`] && checkedNS < 8) {
        const tn = generateProceduralTileData(ix, iz, realManifest, idw3244);
        const ts = generateProceduralTileData(ix, iz + 1, realManifest, idw3244);
        assert.ok(hasMatchingNorthSouth(tn, ts), `${ix}_${iz} south road must match ${ix}_${iz + 1} north road`);
        checkedNS++;
      }
    }
  }
  assert.ok(checkedEW > 0 && checkedNS > 0, 'expected to verify active east-west and north-south shared edges');

  // Verify the screenshot region (30_63..36_67) is no longer a 4-way grid
  let se4Way = 0;
  let seEmpty = 0;
  let seDeg12 = 0;
  for (let iz = 63; iz <= 67; iz++) {
    for (let ix = 30; ix <= 36; ix++) {
      if (realManifest.tiles[`${ix}_${iz}`]) continue;
      const m = getSyntheticTileEdgeMask(ix, iz, realManifest);
      if (m.degree === 0) seEmpty++;
      else if (m.degree <= 2) seDeg12++;
      else if (m.degree === 4) se4Way++;
    }
  }
  assert.equal(se4Way, 0, `SE rural region 30_63..36_67 should have zero 4-way intersections, got ${se4Way}`);

  // 8. Outer mountain cordillera ring: seamless border at d=0, towering peaks at d=4, roadless & flight-blocking
  const coreBorderY = 450;
  assert.equal(applyMountainRingHeightY(20, 0, coreBorderY, realManifest), coreBorderY, 'north border must have 0m step');
  assert.equal(applyMountainRingHeightY(20, realManifest.rows, coreBorderY, realManifest), coreBorderY, 'south border must have 0m step');
  assert.equal(applyMountainRingHeightY(0, 36, coreBorderY, realManifest), coreBorderY, 'west border must have 0m step');
  assert.equal(applyMountainRingHeightY(realManifest.cols, 36, coreBorderY, realManifest), coreBorderY, 'east border must have 0m step');

  const nPeakGrid = synthesizeTileHeightGrid(20, -MOUNTAIN_RING_TILES, realManifest, null, {});
  const sPeakGrid = synthesizeTileHeightGrid(20, realManifest.rows + MOUNTAIN_RING_TILES - 1, realManifest, null, {});
  const wPeakGrid = synthesizeTileHeightGrid(-MOUNTAIN_RING_TILES, 36, realManifest, null, {});
  const ePeakGrid = synthesizeTileHeightGrid(realManifest.cols + MOUNTAIN_RING_TILES - 1, 36, realManifest, null, {});
  for (const [label, g] of [['N', nPeakGrid], ['S', sPeakGrid], ['W', wPeakGrid], ['E', ePeakGrid]] as const) {
    assert.ok(
      g.maxGameY > 2350 && g.maxGameY <= 3120,
      `${label} cordillera crest must tower above valley (got ${g.maxGameY.toFixed(1)}m gameY)`
    );
  }
  for (const [label, ix, iz, g] of [
    ['N', 20, -MOUNTAIN_RING_TILES, nPeakGrid],
    ['S', 20, realManifest.rows + MOUNTAIN_RING_TILES - 1, sPeakGrid],
    ['W', -MOUNTAIN_RING_TILES, 36, wPeakGrid],
    ['E', realManifest.cols + MOUNTAIN_RING_TILES - 1, 36, ePeakGrid],
  ] as const) {
    const peakTile = generateProceduralTileData(ix, iz, realManifest, g);
    assert.equal(peakTile.renderRoads.length, 0, `${label} outer mountain crest tile must have 0 roads`);
    assert.equal(peakTile.buildings.length, 0, `${label} outer mountain crest tile must have 0 buildings`);
    assert.ok(
      (peakTile.trees?.length ?? 0) >= 300,
      `${label} outer mountain crest must be densely forested (>=300 trees), got ${peakTile.trees?.length ?? 0}`
    );
    const props = buildTilePropPlacements(peakTile, g, realManifest.tileSize);
    assert.ok(props.trees.length >= 300, `${label} mountain prop placements must keep all lush trees`);
    const palmCount = props.trees.filter((t) => t.isPalm).length;
    assert.equal(palmCount, 0, `${label} high mountain forest must have 0 tropical palms, got ${palmCount}`);
  }
  for (const gy of [1800, 2200, 2800]) {
    const [cr, cg, cb] = sampleTerrainVertexColor(gy, false);
    assert.ok(cg > cr && cg > cb, `distant high mountain terrain at gameY=${gy} must stay lush green (${cr.toFixed(2)},${cg.toFixed(2)},${cb.toFixed(2)})`);
  }

  // Verify no active synthetic road tile sits above ROAD_MAX_ALTITUDE_MASL
  let highRoadTiles = 0;
  for (let iz = 0; iz < realManifest.rows; iz++) {
    for (let ix = 0; ix < realManifest.cols; ix++) {
      if (realManifest.tiles[`${ix}_${iz}`]) continue;
      const m = getSyntheticTileEdgeMask(ix, iz, realManifest);
      if (m.degree === 0) continue;
      const estMasl =
        realManifest.heightBase +
        applyMountainRingHeightY(ix + 0.5, iz + 0.5, 0, realManifest);
      if (estMasl >= ROAD_MAX_ALTITUDE_MASL) highRoadTiles++;
    }
  }
  assert.equal(highRoadTiles, 0, 'no synthetic road should spawn above max road elevation');

  // Verify cordillera rim clamps flying/aircraft horizontally & vertically below crest peaks
  const bounds = getMountainCordilleraBoundsXZ(realManifest, MOUNTAIN_PLAYABLE_EXTEND_TILES, MAX_FLIGHT_ALTITUDE_MASL);
  const clampedFly = clampToMountainCordillera(bounds, bounds.maxX + 500, bounds.minZ - 500, bounds.maxFlightGameY + 400);
  assert.equal(clampedFly.blocked, true);
  assert.equal(clampedFly.x, bounds.maxX);
  assert.equal(clampedFly.z, bounds.minZ);
  assert.equal(clampedFly.gameY, bounds.maxFlightGameY);

  // Verify TileStreamer loads outer northern mountain ring seamlessly with 0m step against inner border
  assert.equal(streamer.isTileSynthetic(20, -1), true, 'north mountain foothill tile 20_-1 must be registered');
  assert.equal(streamer.isTileSynthetic(20, realManifest.rows), true, 'south mountain foothill tile must be registered');
  assert.equal(streamer.isInsidePlayableArea(
    realManifest.gridOriginXZ.minX + 20.5 * realManifest.tileSize,
    realManifest.gridOriginXZ.minZ - 1.5 * realManifest.tileSize
  ), true, 'foothills inside playable extend must be reachable');
  assert.equal(streamer.isInsidePlayableArea(
    realManifest.gridOriginXZ.minX + 20.5 * realManifest.tileSize,
    realManifest.gridOriginXZ.minZ - 3.5 * realManifest.tileSize
  ), false, 'beyond cordillera crest must block movement');

  // 9. Regression test: outer mountain-ring tiles 40_63/40_64 must NEVER jump to distant IDW
  //    or warp interior tiles 39_63/39_64 into a vertical cliff, even when loaded FIRST.
  const borderRevStreamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    disableWorker: true,
    fillEmptyTiles: true,
    fetchBytes: async (url) => {
      const localPath = path.resolve(process.cwd(), 'public', url.replace(/^\//, ''));
      if (fs.existsSync(localPath)) return new Uint8Array(fs.readFileSync(localPath));
      throw new Error(`404: ${url}`);
    },
  });
  await borderRevStreamer.init({ loadGraph: false, loadBaseIndex: true, loadNetIndex: false });
  const loadSynthHeight = async (k: string) => {
    const rec = (borderRevStreamer as any).tileRecords.get(k);
    assert.ok(rec, `tile record ${k} must exist`);
    await (borderRevStreamer as any).runSyntheticTask(
      { taskKey: `height:${k}`, resourceKind: 'height', key: k, priority: 0, request: {} },
      rec
    );
    return borderRevStreamer.getHeightGrid(k)!;
  };
  const h4063 = await loadSynthHeight('40_63');
  const h4064 = await loadSynthHeight('40_64');
  const h3963 = await loadSynthHeight('39_63');
  const h3964 = await loadSynthHeight('39_64');
  assert.ok(
    h3963.maxGameY < 960 && h3964.maxGameY < 960,
    `interior border tiles must stay at real valley/plateau height (<960m), got 39_63=${h3963.maxGameY.toFixed(1)}, 39_64=${h3964.maxGameY.toFixed(1)}`
  );
  const bSide = h3963.samplesPerSide;
  for (const [label, inner, outer] of [
    ['39_63<->40_63', h3963, h4063],
    ['39_64<->40_64', h3964, h4064],
  ] as const) {
    let maxSeam = 0;
    for (let r = 0; r < bSide; r++) {
      maxSeam = Math.max(maxSeam, Math.abs(inner.heightsY[r * bSide + (bSide - 1)] - outer.heightsY[r * bSide]));
    }
    assert.ok(maxSeam < 1.5, `${label} seam must be smooth (<1.5m) even outer-first, got ${maxSeam.toFixed(2)}m`);
  }
  for (const [label, g] of [['40_63', h4063], ['40_64', h4064]] as const) {
    let maxStep = 0;
    for (let r = 0; r < bSide; r++) {
      for (let c = 0; c < bSide; c++) {
        const v = g.heightsY[r * bSide + c];
        if (c + 1 < bSide) maxStep = Math.max(maxStep, Math.abs(g.heightsY[r * bSide + c + 1] - v));
        if (r + 1 < bSide) maxStep = Math.max(maxStep, Math.abs(g.heightsY[(r + 1) * bSide + c] - v));
      }
    }
    assert.ok(maxStep < 15, `${label} must have no vertical cliff step (<15m/cell), got ${maxStep.toFixed(2)}m`);
  }
  borderRevStreamer.dispose();

  raceStreamer.dispose();
  streamer.dispose();
  console.log(
    `proceduralTileGenerator.test.ts PASSED (${baked} baked + ${synthetic} synth | deg=[${deg0},${deg1},${deg2},${deg3},${deg4}] | peaks N=${nPeakGrid.maxGameY.toFixed(0)} S=${sPeakGrid.maxGameY.toFixed(0)} W=${wPeakGrid.maxGameY.toFixed(0)} E=${ePeakGrid.maxGameY.toFixed(0)}m | seam=${max3244Seam.toFixed(2)}m)`
  );
} else {
  console.log('proceduralTileGenerator.test.ts PASSED (no local manifest)');
}
