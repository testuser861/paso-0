import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  buildTileNearGeometryBundle,
  type RawNonIndexedGeometryData,
} from './aburraGeometry';
import { TileStreamer } from './TileStreamer';
import {
  JUNCTION_MAX_PLANE_SLOPE,
  MAX_TERRAIN_GRADE_DELTA_M,
  evalJunctionSurfaceY,
} from './roadJunctions';
import {
  createRoadSurfaceSample,
  sampleTerrainTriangleY,
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_BRIDGE,
} from './roadSurfaceIndex';
import { buildTileStaticColliders } from './tilePhysicsAdapter';
import type { DecodedHeightGrid } from './types';

const HILLSIDE_TILES = ['9_63', '11_24', '22_13', '15_33', '17_25', '27_14'] as const;

async function createRealDiskStreamer() {
  const aburraDir = path.resolve(process.cwd(), 'public/maps/aburra');
  try {
    await fs.access(path.join(aburraDir, 'manifest.json'));
  } catch {
    return null;
  }
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'low',
    disableWorker: true,
    fetchBytes: async (url: string) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = await fs.readFile(path.join(aburraDir, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
  await streamer.init();
  return streamer;
}

function isPointCoveredByWall(
  mx: number,
  mz: number,
  walls: ReadonlyArray<{ ax: number; az: number; bx: number; bz: number }>,
  maxDistM: number
): boolean {
  const maxDistSq = maxDistM * maxDistM;
  for (let i = 0; i < walls.length; i++) {
    const s = walls[i];
    const vx = s.bx - s.ax;
    const vz = s.bz - s.az;
    const lSq = vx * vx + vz * vz;
    let t = lSq > 1e-5 ? ((mx - s.ax) * vx + (mz - s.az) * vz) / lSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = mx - (s.ax + vx * t);
    const dz = mz - (s.az + vz * t);
    if (dx * dx + dz * dz <= maxDistSq) return true;
  }
  return false;
}

function sampleMeshEvery1mForClips(
  mesh: RawNonIndexedGeometryData | null | undefined,
  rawHeightsY: Float32Array,
  gradedHeightsY: Float32Array,
  N: number,
  tileSizeM: number,
  spacingM: number
): { checked: number; clips: number; worstGapM: number } {
  if (!mesh) return { checked: 0, clips: 0, worstGapM: Infinity };
  const half = tileSizeM * 0.5;
  const pos = mesh.positions;
  const norm = mesh.normals;
  let checked = 0;
  let clips = 0;
  let worstGapM = Infinity;

  for (let t = 0; t < pos.length; t += 9) {
    if ((norm[t + 1] + norm[t + 4] + norm[t + 7]) / 3 < 0.7) continue;
    const ax = pos[t], ay = pos[t + 1], az = pos[t + 2];
    const bx = pos[t + 3], by = pos[t + 4], bz = pos[t + 5];
    const cx = pos[t + 6], cy = pos[t + 7], cz = pos[t + 8];
    const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
    const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-5) continue;

    // Sample triangle centroid and ~1 m interior lattice
    const sx0 = Math.floor(minX) + 0.5;
    const sz0 = Math.floor(minZ) + 0.5;
    const samplePt = (px: number, py: number, pz: number) => {
      // Skip locked outer tile border strip where raw terrain is immutable across neighbor seams
      if (Math.abs(px) > half - spacingM || Math.abs(pz) > half - spacingM) return;
      const ty = sampleTerrainTriangleY(rawHeightsY, gradedHeightsY, N, tileSizeM, spacingM, px, pz);
      const gap = py - ty;
      checked++;
      if (gap < worstGapM) worstGapM = gap;
      if (gap < 0.03) clips++;
    };

    samplePt((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3);
    for (let pz = sz0; pz <= maxZ; pz += 1.0) {
      for (let px = sx0; px <= maxX; px += 1.0) {
        const u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / det;
        const v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / det;
        const w = 1 - u - v;
        if (u >= 0.02 && v >= 0.02 && w >= 0.02) {
          samplePt(px, u * ay + v * by + w * cy, pz);
        }
      }
    }
  }
  return { checked, clips, worstGapM };
}

test('Hillside real Valle tiles: no uncovered >4m cliffs, zero road clipping, pinned sidewalks, sloped junctions, retaining walls & colliders', async () => {
  const streamer = await createRealDiskStreamer();
  if (!streamer) return;
  const manifest = streamer.getManifest()!;
  const graph = streamer.getGraph();
  assert.ok(graph && graph.nodeCount > 0);

  for (const id of HILLSIDE_TILES) {
    const [tx, tz] = id.split('_').map(Number);
    const cx = manifest.gridOriginXZ.minX + (tx + 0.5) * manifest.tileSize;
    const cz = manifest.gridOriginXZ.minZ + (tz + 0.5) * manifest.tileSize;
    streamer.update(cx, cz, 0, 0, false);
    await streamer.waitForIdle();

    const tile = streamer.getTile(id)!;
    const heightGrid: DecodedHeightGrid = streamer.getHeightGrid(id)!;
    const spacing = manifest.tileSize / (heightGrid.samplesPerSide - 1);
    const N: number = heightGrid.samplesPerSide;
    const half = manifest.tileSize * 0.5;
    const bundle = buildTileNearGeometryBundle(tile, heightGrid, manifest.tileSize, spacing, undefined, graph);
    const raw: Float32Array = heightGrid.heightsY;
    const gr: Float32Array = bundle.gradedHeightsY!;
    const walls = bundle.retainingWallSegments ?? [];

    // 1. Zero uncovered graded terrain edges with jump > 4 m not already in raw terrain (delta >= 2 m)
    let uncoveredNewJumps = 0;
    let maxRise = 0;
    const absDeltas: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      const d = gr[i] - raw[i];
      if (d > maxRise) maxRise = d;
      absDeltas.push(Math.abs(d));
    }
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const i = r * N + c;
        for (const [dr, dc] of [[0, 1], [1, 0]]) {
          if (r + dr >= N || c + dc >= N) continue;
          const j = (r + dr) * N + (c + dc);
          const jr = Math.abs(raw[i] - raw[j]);
          const jg = Math.abs(gr[i] - gr[j]);
          if (jg > 4.0 && jg - jr >= 2.0) {
            const mx = -half + (c + dc * 0.5) * spacing;
            const mz = -half + (r + dr * 0.5) * spacing;
            if (!isPointCoveredByWall(mx, mz, walls, spacing * 1.6)) {
              uncoveredNewJumps++;
            }
          }
        }
      }
    }
    assert.equal(uncoveredNewJumps, 0, `${id}: found ${uncoveredNewJumps} uncovered >4m graded jumps`);
    // Fill must never pull terrain up more than +2.5 m (excess handled by fill retaining walls)
    assert.ok(maxRise <= MAX_TERRAIN_GRADE_DELTA_M + 0.01, `${id}: maxRise ${maxRise.toFixed(2)} > 2.5 m`);

    // 2. Check terrain is never above roads, junctions, or sidewalks (sampled every ~1 m)
    const rdClip = sampleMeshEvery1mForClips(bundle.roads, raw, gr, N, manifest.tileSize, spacing);
    const jClip = sampleMeshEvery1mForClips(bundle.intersections, raw, gr, N, manifest.tileSize, spacing);
    const swClip = sampleMeshEvery1mForClips(bundle.sidewalks, raw, gr, N, manifest.tileSize, spacing);
    assert.equal(rdClip.clips, 0, `${id}: roads had ${rdClip.clips}/${rdClip.checked} clipped 1m samples (worstGap=${rdClip.worstGapM.toFixed(3)}m)`);
    assert.equal(jClip.clips, 0, `${id}: junctions had ${jClip.clips}/${jClip.checked} clipped 1m samples (worstGap=${jClip.worstGapM.toFixed(3)}m)`);
    assert.equal(swClip.clips, 0, `${id}: sidewalks had ${swClip.clips}/${swClip.checked} clipped 1m samples (worstGap=${swClip.worstGapM.toFixed(3)}m)`);

    // 3. Sidewalks pinned to road/junction edge + curb (0.10..0.20 m for >= 99%)
    const deckVerts = new Map<string, number[]>();
    const addDeck = (pos?: Float32Array, norm?: Float32Array) => {
      if (!pos || !norm) return;
      for (let i = 0; i < pos.length; i += 3) {
        if (norm[i + 1] < 0.7) continue;
        const k = Math.round(pos[i] * 20) + ',' + Math.round(pos[i + 2] * 20);
        let arr = deckVerts.get(k);
        if (!arr) { arr = []; deckVerts.set(k, arr); }
        arr.push(pos[i + 1]);
      }
    };
    addDeck(bundle.roads?.positions, bundle.roads?.normals);
    addDeck(bundle.intersections?.positions, bundle.intersections?.normals);
    let swChecked = 0, swOk = 0;
    if (bundle.sidewalks) {
      const sp = bundle.sidewalks.positions;
      const sn = bundle.sidewalks.normals;
      for (let i = 0; i < sp.length; i += 3) {
        if (sn[i + 1] < 0.7) continue;
        const k = Math.round(sp[i] * 20) + ',' + Math.round(sp[i + 2] * 20);
        const ys = deckVerts.get(k);
        if (!ys) continue;
        let bestDiff = Infinity;
        for (const dy of ys) {
          const d = sp[i + 1] - dy;
          if (Math.abs(d - 0.14) < Math.abs(bestDiff - 0.14)) bestDiff = d;
        }
        swChecked++;
        if (bestDiff >= 0.10 && bestDiff <= 0.20) swOk++;
      }
    }
    assert.ok(swChecked > 0, `${id}: expected sidewalk curb vertices to verify`);
    assert.ok(swOk / swChecked >= 0.99, `${id}: sidewalk curb height ok ${(100 * swOk / swChecked).toFixed(2)}% < 99%`);

    // 4. Junction plane slope <= 12% and leg-to-plane step < 1 cm
    let maxSlope = 0;
    let maxLegStep = 0;
    for (const j of bundle.junctions ?? []) {
      const slope = Math.hypot(j.planeSlopeX, j.planeSlopeZ);
      if (slope > maxSlope) maxSlope = slope;
      if (!j.ownedByTile || !bundle.roads) continue;
      const rp = bundle.roads.positions;
      const rn = bundle.roads.normals;
      for (const leg of j.legs) {
        for (let t = 0; t < rp.length; t += 9) {
          if (rn[t + 1] < 0.5 && rn[t + 4] < 0.5 && rn[t + 7] < 0.5) continue;
          for (let v = 0; v < 3; v++) {
            const vx = rp[t + v * 3];
            const vy = rp[t + v * 3 + 1];
            const vz = rp[t + v * 3 + 2];
            if (
              Math.hypot(vx - leg.leftX, vz - leg.leftZ) < 0.015 ||
              Math.hypot(vx - leg.rightX, vz - leg.rightZ) < 0.015
            ) {
              const dy = Math.abs(vy - evalJunctionSurfaceY(j, vx, vz));
              if (dy > maxLegStep) maxLegStep = dy;
            }
          }
        }
      }
    }
    assert.ok(maxSlope <= JUNCTION_MAX_PLANE_SLOPE + 1e-6, `${id}: max junction slope ${(maxSlope * 100).toFixed(2)}% > 12%`);
    assert.ok(maxLegStep < 0.01, `${id}: max leg step ${(maxLegStep * 100).toFixed(2)} cm >= 1 cm`);

    // 5. Retaining wall mesh + static colliders generated for sloped tiles
    if (walls.length > 0) {
      assert.ok(bundle.retainingWalls && bundle.retainingWalls.positions.length > 0, `${id}: expected retaining wall mesh`);
      const colliders = buildTileStaticColliders(tile, walls);
      const wallColliders = colliders.filter((c) => c.id.startsWith(`aburra-rwall-${tile.id}-`));
      assert.ok(wallColliders.length > 0, `${id}: expected retaining wall static colliders`);
    }

    // 6. Downward surface query over vehicular roads hits asphalt/bridge first, never terrain
    const sample = createRoadSurfaceSample();
    if (bundle.roads) {
      const rp = bundle.roads.positions;
      const rn = bundle.roads.normals;
      const rc = bundle.roads.colors;
      let checkedQ = 0;
      let terrainHitFirst = 0;
      for (let t = 0; t < rp.length; t += 9 * 10) {
        if ((rn[t + 1] + rn[t + 4] + rn[t + 7]) / 3 < 0.7) continue;
        if (rc && rc[t] > 1.10) continue; // pedestrian path (roadClass 5) is classified as sidewalk
        const mx = (rp[t] + rp[t + 3] + rp[t + 6]) / 3;
        const my = (rp[t + 1] + rp[t + 4] + rp[t + 7]) / 3;
        const mz = (rp[t + 2] + rp[t + 5] + rp[t + 8]) / 3;
        if (Math.abs(mx) > half - spacing || Math.abs(mz) > half - spacing) continue;
        bundle.surfaceIndex.sampleWorldInPlace(tile.centerX + mx, tile.centerZ + mz, my + 0.5, sample);
        checkedQ++;
        if (
          sample.kind !== SURFACE_KIND_ASPHALT &&
          sample.kind !== SURFACE_KIND_BRIDGE &&
          sample.y > my + 0.01
        ) {
          terrainHitFirst++;
        }
      }
      assert.ok(checkedQ > 0);
      assert.equal(terrainHitFirst, 0, `${id}: surface query hit non-road surface above road ${terrainHitFirst}/${checkedQ} times`);
    }

    // 7. Locked tile borders strictly equal raw heights
    for (let i = 0; i < N; i++) {
      assert.equal(gr[i], raw[i], `${id}: north border modified`);
      assert.equal(gr[(N - 1) * N + i], raw[(N - 1) * N + i], `${id}: south border modified`);
      assert.equal(gr[i * N], raw[i * N], `${id}: west border modified`);
      assert.equal(gr[i * N + (N - 1)], raw[i * N + (N - 1)], `${id}: east border modified`);
    }
  }
});
