import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RawNonIndexedGeometryData,
  type TileNearGeometryBundle,
} from './aburraGeometry';
import { extendFreeVehicularEnds } from './freeEndSnap';
import { MAX_VEHICULAR_ROAD_CLASS } from './roadJunctions';
import { sampleHeightGridBilinear } from './aburraReaders';
import { TileStreamer } from './TileStreamer';
import type { DecodedHeightGrid, TileData } from './types';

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

async function loadTileBundleImmediate(
  streamer: TileStreamer,
  tx: number,
  tz: number
): Promise<{ tile: TileData; grid: DecodedHeightGrid; bundle: TileNearGeometryBundle } | null> {
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const key = `${tx}_${tz}`;
  if (!m.tiles[key]) return null;
  streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
  await streamer.waitForIdle();
  const tile = streamer.getTile(key);
  const grid = streamer.getHeightGrid(key);
  if (!tile || !grid) return null;
  const neighbors: NeighborHeightGrids = {
    north: streamer.getHeightGrid(`${tx}_${tz - 1}`),
    south: streamer.getHeightGrid(`${tx}_${tz + 1}`),
    west: streamer.getHeightGrid(`${tx - 1}_${tz}`),
    east: streamer.getHeightGrid(`${tx + 1}_${tz}`),
    nw: streamer.getHeightGrid(`${tx - 1}_${tz - 1}`),
    ne: streamer.getHeightGrid(`${tx + 1}_${tz - 1}`),
    sw: streamer.getHeightGrid(`${tx - 1}_${tz + 1}`),
    se: streamer.getHeightGrid(`${tx + 1}_${tz + 1}`),
  };
  const neighborTiles: NeighborTileData = {
    north: streamer.getTile(`${tx}_${tz - 1}`),
    south: streamer.getTile(`${tx}_${tz + 1}`),
    west: streamer.getTile(`${tx - 1}_${tz}`),
    east: streamer.getTile(`${tx + 1}_${tz}`),
    nw: streamer.getTile(`${tx - 1}_${tz - 1}`),
    ne: streamer.getTile(`${tx + 1}_${tz - 1}`),
    sw: streamer.getTile(`${tx - 1}_${tz + 1}`),
    se: streamer.getTile(`${tx + 1}_${tz + 1}`),
  };
  const bundle = buildTileNearGeometryBundle(
    tile,
    grid,
    ts,
    m.heightSpacing,
    neighbors,
    streamer.getGraph(),
    neighborTiles
  );
  return { tile, grid, bundle };
}

function sampleExactTopSurfaceY(
  layers: ReadonlyArray<RawNonIndexedGeometryData | null | undefined>,
  qx: number,
  qz: number,
  eps = 0.02
): number | null {
  let bestY: number | null = null;
  for (const layer of layers) {
    if (!layer) continue;
    const { positions: pos, normals: norm } = layer;
    for (let i = 0; i < pos.length; i += 9) {
      const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
      if (ny < 0.7) continue;
      const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
      const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
      const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
      const minX = Math.min(ax, bx, cx) - eps;
      const maxX = Math.max(ax, bx, cx) + eps;
      if (qx < minX || qx > maxX) continue;
      const minZ = Math.min(az, bz, cz) - eps;
      const maxZ = Math.max(az, bz, cz) + eps;
      if (qz < minZ || qz > maxZ) continue;
      const v0x = bx - ax, v0z = bz - az;
      const v1x = cx - ax, v1z = cz - az;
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
  }
  return bestY;
}

function pointInTriXZ(
  px: number, pz: number,
  ax: number, az: number, bx: number, bz: number, cx: number, cz: number,
  inset = 0.0
): boolean {
  const c1 = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
  const c2 = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
  const c3 = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
  if (inset === 0) {
    const hasNeg = c1 < 0 || c2 < 0 || c3 < 0;
    const hasPos = c1 > 0 || c2 > 0 || c3 > 0;
    return !(hasNeg && hasPos);
  }
  const l1 = Math.hypot(bx - ax, bz - az) || 1;
  const l2 = Math.hypot(cx - bx, cz - bz) || 1;
  const l3 = Math.hypot(ax - cx, az - cz) || 1;
  const d1 = c1 / l1, d2 = c2 / l2, d3 = c3 / l3;
  return (d1 > inset && d2 > inset && d3 > inset) || (d1 < -inset && d2 < -inset && d3 < -inset);
}

function measureSidewalkOverlapRatio(
  sidewalks: RawNonIndexedGeometryData | null | undefined,
  roads: RawNonIndexedGeometryData | null | undefined,
  intersections: RawNonIndexedGeometryData | null | undefined,
  tileSizeM: number
): { overlapArea: number; totalArea: number } {
  if (!sidewalks) return { overlapArea: 0, totalArea: 0 };
  const cell = 16;
  const inv = 1 / cell;
  const half = tileSizeM * 0.5 + 32;
  const dim = Math.ceil((half * 2) / cell);
  type Tri = [number, number, number, number, number, number];
  const buckets: Array<Tri[] | null> = new Array(dim * dim).fill(null);

  const addLayer = (layer: RawNonIndexedGeometryData | null | undefined) => {
    if (!layer) return;
    const { positions: pos, normals: norm } = layer;
    for (let i = 0; i < pos.length; i += 9) {
      const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
      if (ny < 0.7) continue;
      const ax = pos[i], az = pos[i + 2];
      const bx = pos[i + 3], bz = pos[i + 5];
      const cx = pos[i + 6], cz = pos[i + 8];
      const tri: Tri = [ax, az, bx, bz, cx, cz];
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(ax, bx, cx) + half) * inv)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(ax, bx, cx) + half) * inv)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((Math.min(az, bz, cz) + half) * inv)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((Math.max(az, bz, cz) + half) * inv)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const idx = r * dim + c;
          let b = buckets[idx];
          if (!b) { b = []; buckets[idx] = b; }
          b.push(tri);
        }
      }
    }
  };
  addLayer(roads);
  addLayer(intersections);

  let totalArea = 0;
  let overlapArea = 0;
  const { positions: pos, normals: norm } = sidewalks;
  const sampleBary = [
    [1 / 3, 1 / 3, 1 / 3],
    [0.6, 0.2, 0.2],
    [0.2, 0.6, 0.2],
    [0.2, 0.2, 0.6],
  ];
  for (let i = 0; i < pos.length; i += 9) {
    const ny = (norm[i + 1] + norm[i + 4] + norm[i + 7]) / 3;
    if (ny < 0.7) continue;
    const ax = pos[i], az = pos[i + 2];
    const bx = pos[i + 3], bz = pos[i + 5];
    const cx = pos[i + 6], cz = pos[i + 8];
    const area = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) * 0.5;
    if (area < 1e-4) continue;
    totalArea += area;
    let hits = 0;
    for (const [wa, wb, wc] of sampleBary) {
      const px = wa * ax + wb * bx + wc * cx;
      const pz = wa * az + wb * bz + wc * cz;
      const c = Math.max(0, Math.min(dim - 1, Math.floor((px + half) * inv)));
      const r = Math.max(0, Math.min(dim - 1, Math.floor((pz + half) * inv)));
      const b = buckets[r * dim + c];
      if (!b) continue;
      for (let t = 0; t < b.length; t++) {
        const tr = b[t];
        if (pointInTriXZ(px, pz, tr[0], tr[1], tr[2], tr[3], tr[4], tr[5], 0.12)) {
          hits++;
          break;
        }
      }
    }
    overlapArea += area * (hits / sampleBary.length);
  }
  return { overlapArea, totalArea };
}

test('global Round-2 quality metrics across 51 real Valle de Aburra tiles', async () => {
  const streamer = makeRealStreamer();
  await streamer.init();
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const half = ts * 0.5;

  const over40 = Object.keys(m.tiles)
    .filter((k) => (m.tiles[k].roads ?? 0) > 40)
    .sort();
  const step = Math.floor(over40.length / 50);
  const sampleKeys: string[] = [];
  for (let i = 0; i < over40.length; i += step) {
    sampleKeys.push(over40[i]);
  }
  assert.equal(sampleKeys.length, 51, `Expected 51 sampled tiles, got ${sampleKeys.length}`);

  let totalBridges = 0;
  let unjustifiedHighBridges = 0;
  let wallBorderWings = 0;
  let totalWallWings = 0;
  let totalSwArea = 0;
  let totalSwOverlap = 0;
  let totalFreeEndSnaps = 0;
  let remainingFreeEndSnaps = 0;
  let totalOmittedBuildings = 0;
  let totalClippedBuildings = 0;
  let totalBridgeBuildings = 0;
  let greenVertsChecked = 0;
  let greenPolyVertsOver5cm = 0;
  let maxGreenPolyVertErrM = 0;
  let greenMedianVertsOver5cm = 0;
  let legMouthsChecked = 0;
  let legMouthsOver2cm = 0;
  let maxLegGapM = 0;

  let borderPtsChecked = 0;
  let borderPtsOver2cm = 0;
  let borderPtsOver5cm = 0;
  let maxBorderStepM = 0;
  const worstBorders: Array<{ key: string; dir: string; p: number; d: number; yA: number; yB: number }> = [];

  for (let si = 0; si < sampleKeys.length; si++) {
    const key = sampleKeys[si];
    const [tx, tz] = key.split('_').map(Number);
    const loadedA = await loadTileBundleImmediate(streamer, tx, tz);
    assert.ok(loadedA, `Failed to load tile ${key}`);
    const { tile, grid, bundle } = loadedA;

    // 1. Bridges
    totalBridges += bundle.diagnostics?.bridgeCount ?? 0;
    unjustifiedHighBridges += bundle.diagnostics?.unjustifiedHighBridgeCount ?? 0;

    // 2. Buildings
    totalOmittedBuildings += bundle.diagnostics?.omittedBuildingCount ?? 0;
    totalClippedBuildings += bundle.diagnostics?.clippedBuildingCount ?? 0;
    totalBridgeBuildings += bundle.diagnostics?.bridgeBuildingCount ?? 0;

    // 3. Wall wings on tile borders
    for (const seg of bundle.retainingWallSegments ?? []) {
      if (!seg.isWingWall) continue;
      totalWallWings++;
      if (
        Math.abs(seg.ax) >= half - 1.0 ||
        Math.abs(seg.az) >= half - 1.0 ||
        Math.abs(seg.bx) >= half - 1.0 ||
        Math.abs(seg.bz) >= half - 1.0
      ) {
        wallBorderWings++;
      }
    }

    // 4. Sidewalk overlap over roads/junctions
    const sw = measureSidewalkOverlapRatio(bundle.sidewalks, bundle.roads, bundle.intersections, ts);
    totalSwArea += sw.totalArea;
    totalSwOverlap += sw.overlapArea;

    // 5. Free ends snapped & idempotency (< 8 m)
    totalFreeEndSnaps += bundle.diagnostics?.freeEndSnapCount ?? 0;
    const firstSnap = extendFreeVehicularEnds(tile.renderRoads, ts, 8.0);
    const secondSnap = extendFreeVehicularEnds(firstSnap.roads, ts, 8.0);
    remainingFreeEndSnaps += secondSnap.snaps.length;

    // 6. Green polygon vertices vs graded heightfield (+0.02 m expected)
    // Corridor grass medians emitted by appendCorridorMediansToBuf use exact 0/1 UVs and follow harmonized roads.
    if (bundle.green) {
      const gradedGrid: DecodedHeightGrid = { ...grid, heightsY: bundle.gradedHeightsY };
      const sp = ts / (gradedGrid.samplesPerSide - 1);
      const pos = bundle.green.positions;
      const uv = bundle.green.uvs;
      for (let i = 0, u = 0; i < pos.length; i += 9, u += 6) {
        const isMedian =
          (uv[u] === 0 || uv[u] === 1) &&
          (uv[u + 1] === 0 || uv[u + 1] === 1) &&
          (uv[u + 2] === 0 || uv[u + 2] === 1) &&
          (uv[u + 3] === 0 || uv[u + 3] === 1) &&
          (uv[u + 4] === 0 || uv[u + 4] === 1) &&
          (uv[u + 5] === 0 || uv[u + 5] === 1);
        for (let k = 0; k < 3; k++) {
          const vx = pos[i + k * 3];
          const vy = pos[i + k * 3 + 1];
          const vz = pos[i + k * 3 + 2];
          if (Math.abs(vx) > half - 0.5 || Math.abs(vz) > half - 0.5) continue;
          const gy = sampleHeightGridBilinear(
            gradedGrid.heightsY,
            -half,
            -half,
            gradedGrid.samplesPerSide,
            gradedGrid.samplesPerSide,
            sp,
            vx,
            vz
          );
          const err = Math.abs(vy - (gy + 0.02));
          greenVertsChecked++;
          if (isMedian) {
            if (err > 0.05) greenMedianVertsOver5cm++;
          } else {
            if (err > 0.05) greenPolyVertsOver5cm++;
            if (err > maxGreenPolyVertErrM) maxGreenPolyVertErrM = err;
          }
        }
      }
    }

    // 7. Leg mouths vs junction polygon edges
    for (const j of bundle.junctions ?? []) {
      if (!j.ownedByTile) continue;
      for (const leg of j.legs) {
        const px = j.polyX, pz = j.polyZ;
        let minD = Infinity;
        for (let e = 0; e < px.length; e++) {
          const e1 = (e + 1) % px.length;
          const vx = px[e1] - px[e], vz = pz[e1] - pz[e];
          const l2 = vx * vx + vz * vz;
          const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((leg.cutX - px[e]) * vx + (leg.cutZ - pz[e]) * vz) / l2)) : 0;
          const d = Math.hypot(leg.cutX - (px[e] + vx * t), leg.cutZ - (pz[e] + vz * t));
          if (d < minD) minD = d;
        }
        legMouthsChecked++;
        if (minD > 0.02) legMouthsOver2cm++;
        if (minD > maxLegGapM) maxLegGapM = minD;
      }
    }

    // 8. Border road step across east and south neighbors (first 25 sampled tiles, 0.01 m from seam)
    if (si < 25) {
      for (const [dx, dz, dir] of [[1, 0, 'east'], [0, 1, 'south']] as const) {
        const loadedB = await loadTileBundleImmediate(streamer, tx + dx, tz + dz);
        if (!loadedB) continue;
        const layersA = [bundle.roads, bundle.intersections];
        const layersB = [loadedB.bundle.roads, loadedB.bundle.intersections];
        for (let p = -half + 10; p <= half - 10; p += 5) {
          const qxA = dir === 'east' ? half - 0.01 : p;
          const qzA = dir === 'east' ? p : half - 0.01;
          const qxB = dir === 'east' ? -half + 0.01 : p;
          const qzB = dir === 'east' ? p : -half + 0.01;
          const yA = sampleExactTopSurfaceY(layersA, qxA, qzA, 0.05);
          const yB = sampleExactTopSurfaceY(layersB, qxB, qzB, 0.05);
          if (yA === null || yB === null) continue;
          const d = Math.abs(yA - yB);
          borderPtsChecked++;
          if (d > 0.02) borderPtsOver2cm++;
          if (d > 0.05) borderPtsOver5cm++;
          if (d > maxBorderStepM) maxBorderStepM = d;
          if (d > 0.05 && worstBorders.length < 10) {
            worstBorders.push({ key, dir, p, d, yA, yB });
          }
        }
      }
    }

    void tile;
    void MAX_VEHICULAR_ROAD_CLASS;
  }

  const swOverlapPct = totalSwArea > 0 ? (totalSwOverlap / totalSwArea) * 100 : 0;
  console.log('\n=== ROUND 2 GLOBAL QUALITY METRICS (51 REAL TILES) ===');
  console.log(`Bridges total: ${totalBridges} | Unjustified > 12 m: ${unjustifiedHighBridges}`);
  console.log(`Buildings clipped: ${totalClippedBuildings} | bridge-buildings: ${totalBridgeBuildings} | omitted: ${totalOmittedBuildings}`);
  console.log(`Wall wings total: ${totalWallWings} | on border (|x| or |z| >= half-1m): ${wallBorderWings}`);
  console.log(`Sidewalk area: ${totalSwArea.toFixed(1)} m² | over road/junc: ${totalSwOverlap.toFixed(1)} m² (${swOverlapPct.toFixed(4)}%)`);
  console.log(`Free vehicular ends snapped (< 8 m): ${totalFreeEndSnaps} | remaining extendable: ${remainingFreeEndSnaps}`);
  console.log(`Junction leg mouths: ${legMouthsChecked} | > 2 cm gap: ${legMouthsOver2cm} | max: ${maxLegGapM.toFixed(4)} m`);
  console.log(`Green verts checked: ${greenVertsChecked} | poly > 5 cm err: ${greenPolyVertsOver5cm} (max: ${maxGreenPolyVertErrM.toFixed(4)} m) | median > 5 cm: ${greenMedianVertsOver5cm}`);
  console.log(`Border road points (25 tiles E/S, 0.01 m from seam): ${borderPtsChecked} | > 2 cm: ${borderPtsOver2cm} | > 5 cm: ${borderPtsOver5cm} | max: ${maxBorderStepM.toFixed(4)} m`);
  if (worstBorders.length > 0) {
    console.log('Sample border steps > 5 cm:', worstBorders.slice(0, 6));
  }

  assert.equal(unjustifiedHighBridges, 0, 'Unjustified bridge decks > 12 m above terrain');
  assert.equal(wallBorderWings, 0, 'Wall wing/end caps protruding on tile borders');
  assert.equal(legMouthsOver2cm, 0, 'Junction leg mouths > 2 cm from polygon edge');
  assert.ok(swOverlapPct < 0.05, `Sidewalk overlap ${swOverlapPct.toFixed(4)}% exceeds 0.05%`);
  assert.equal(remainingFreeEndSnaps, 0, 'Remaining unconnected vehicular free ends < 8 m');
  assert.equal(greenPolyVertsOver5cm, 0, `Green polygon vertices > 5 cm from graded terrain (max ${maxGreenPolyVertErrM.toFixed(4)} m)`);
  assert.equal(borderPtsOver2cm, 0, `Border road steps > 2 cm: ${borderPtsOver2cm}/${borderPtsChecked} (max ${maxBorderStepM.toFixed(4)} m)`);
});
