import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAllConformedRoadProfiles,
  buildTileNearGeometryBundle,
  computeSidewalkSkipMasks,
  enforceZeroClippingPostLift,
  gradeTerrainHeightsUnderRoads,
} from './aburraGeometry';
import { buildRoadIntersections, stitchAllIntersectionHeights } from './roadIntersections';
import {
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_BRIDGE,
  buildTileRoadSurfaceIndex,
  createRoadSurfaceSample,
  sampleTerrainTriangleY,
} from './roadSurfaceIndex';
import type { DecodedHeightGrid, RenderRoad, TileData } from './types';

function makeHeightGrid(
  samplesPerSide: number,
  tileSizeM: number,
  fn: (lx: number, lz: number) => number
): DecodedHeightGrid {
  const half = tileSizeM * 0.5;
  const spacing = tileSizeM / (samplesPerSide - 1);
  const heightsDm = new Int16Array(samplesPerSide * samplesPerSide);
  const heightsY = new Float32Array(samplesPerSide * samplesPerSide);
  let minGameY = Infinity;
  let maxGameY = -Infinity;
  for (let rz = 0; rz < samplesPerSide; rz++) {
    const lz = -half + rz * spacing;
    for (let cx = 0; cx < samplesPerSide; cx++) {
      const lx = -half + cx * spacing;
      const y = fn(lx, lz);
      const dm = Math.round(y * 10);
      const qy = dm * 0.1;
      const idx = rz * samplesPerSide + cx;
      heightsDm[idx] = dm;
      heightsY[idx] = qy;
      if (qy < minGameY) minGameY = qy;
      if (qy > maxGameY) maxGameY = qy;
    }
  }
  return { samplesPerSide, heightsDm, heightsY, heightBase: 1300, minGameY, maxGameY };
}

function makeRoad(ptsM: Array<[number, number]>, opts?: Partial<RenderRoad>): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId: opts?.osmId ?? 1,
    name: opts?.name ?? 'Vía Intersección',
    roadClass: opts?.roadClass ?? 1,
    widthM: opts?.widthM ?? 8,
    oneway: opts?.oneway ?? 0,
    bridge: opts?.bridge ?? false,
    tunnel: opts?.tunnel ?? false,
    layer: opts?.layer ?? 0,
    ptsDm,
    ...opts,
  };
}

function makeTile(renderRoads: RenderRoad[], ix = 5, iz = 5, tileSize = 500): TileData {
  return {
    id: `t_${ix}_${iz}`,
    ix,
    iz,
    centerX: ix * tileSize + tileSize * 0.5,
    centerZ: iz * tileSize + tileSize * 0.5,
    region: 'caldas',
    boundaryGrid: {
      cellSizeM: 100,
      cols: 5,
      rows: 5,
      municipalityIds: new Array(25).fill(0),
      barrioIds: new Array(25).fill(0),
    },
    renderRoads,
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    plazas: [],
    rail: [],
    pois: [],
  };
}

test('4-way hillside junction trims overlapping arms, builds watertight curved hub, and keeps exact driving collision', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  // Steep hillside sloping in both X and Z
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 200 + lx * 0.06 + lz * 0.09);

  const rW = makeRoad([[-90, 0], [0, 0]], { osmId: 1, roadClass: 1, widthM: 10 });
  const rE = makeRoad([[0, 0], [90, 0]], { osmId: 2, roadClass: 2, widthM: 8 });
  const rN = makeRoad([[0, -90], [0, 0]], { osmId: 3, roadClass: 1, widthM: 10 });
  const rS = makeRoad([[0, 0], [0, 90]], { osmId: 4, roadClass: 3, widthM: 7 });
  const tile = makeTile([rW, rE, rN, rS]);

  const profiles = buildAllConformedRoadProfiles(tile.renderRoads, grid, tileSize, false);
  stitchAllIntersectionHeights(profiles, tileSize, true);
  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profiles, false);
  const lifted = enforceZeroClippingPostLift(profiles, grid.heightsY, graded, N, tileSize, spacing);
  if (lifted > 0) stitchAllIntersectionHeights(profiles, tileSize, true);

  const res = buildRoadIntersections(profiles, grid.heightsY, graded, N, tileSize, spacing);
  assert.equal(res.stats.eeHubs, 1);
  assert.equal(res.stats.trimmedArms, 4);
  assert.ok(res.geometry !== null && res.triCount >= 12);

  // Verify every emitted hub normal faces strictly upward (+Y) and has zero NaNs
  const nrm = res.geometry!.normals;
  const pos = res.geometry!.positions;
  for (let i = 0; i < res.triCount * 3; i++) {
    assert.ok(Number.isFinite(pos[i * 3]) && Number.isFinite(pos[i * 3 + 1]) && Number.isFinite(pos[i * 3 + 2]));
    assert.ok(nrm[i * 3 + 1] > 0.9, `expected upward hub normal, got ny=${nrm[i * 3 + 1]}`);
  }

  // All 4 arms must stop back from (0,0) so ribbons never overlap inside the hub
  const armEnds = [
    { x: profiles[0].xs[profiles[0].count - 1], z: profiles[0].zs[profiles[0].count - 1] },
    { x: profiles[1].xs[0], z: profiles[1].zs[0] },
    { x: profiles[2].xs[profiles[2].count - 1], z: profiles[2].zs[profiles[2].count - 1] },
    { x: profiles[3].xs[0], z: profiles[3].zs[0] },
  ];
  for (const e of armEnds) {
    assert.ok(Math.hypot(e.x, e.z) >= 3.5, `expected trimmed arm setback >= 3.5 m, got ${Math.hypot(e.x, e.z)}`);
  }

  // Build exact collision index and verify zero holes across center, arms, and rounded corner fillets
  const masks = computeSidewalkSkipMasks(profiles, tileSize, res.exclusionZones);
  const index = buildTileRoadSurfaceIndex(
    tile,
    grid,
    graded,
    tileSize,
    spacing,
    profiles,
    masks,
    undefined,
    res.collisionTris,
    res.collisionMeta,
    res.triCount
  );
  const sample = createRoadSurfaceSample();

  // Drive through center + NE corner fillet + seam transitions (zero terrain holes, zero steps)
  const testPts: Array<[number, number]> = [
    [0, 0],
    [2, 2],
    [-2, -2],
    [3.2, 3.2],
    [-3.2, 3.2],
    [armEnds[0].x, armEnds[0].z],
    [armEnds[1].x, armEnds[1].z],
    [armEnds[2].x, armEnds[2].z],
    [armEnds[3].x, armEnds[3].z],
  ];
  for (const [lx, lz] of testPts) {
    const ok = index.sampleWorldInPlace(tile.centerX + lx, tile.centerZ + lz, undefined, sample);
    assert.ok(ok);
    assert.equal(sample.kind, SURFACE_KIND_ASPHALT, `expected asphalt hub/arm at (${lx},${lz}), got kind=${sample.kind}`);
    const terrainY = sampleTerrainTriangleY(grid.heightsY, graded, N, tileSize, spacing, lx, lz);
    assert.ok(sample.y >= terrainY - 0.01, `hub dipped below terrain at (${lx},${lz})`);
  }

  // Smooth driving sweep from west arm through center to east arm: no sudden vertical jumps
  let prevY = NaN;
  for (let x = -25; x <= 25; x += 0.5) {
    index.sampleWorldInPlace(tile.centerX + x, tile.centerZ, Number.isFinite(prevY) ? prevY : undefined, sample);
    assert.equal(sample.kind, SURFACE_KIND_ASPHALT, `hole at x=${x}`);
    if (Number.isFinite(prevY)) {
      const step = Math.abs(sample.y - prevY);
      assert.ok(step < 0.14, `vertical glitch step=${step.toFixed(3)} m at x=${x}`);
    }
    prevY = sample.y;
  }
});

test('T-junction stitches side street to through-road interior with flared apron and skips crossing sidewalk', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, (lx, lz) => 150 + lz * 0.04 + lx * 0.02);

  // Main avenue runs straight through (interior at x=0, z=0); side street ends at (0,0) with narrower width
  const mainAve = makeRoad([[-100, 0], [100, 0]], { osmId: 10, roadClass: 1, widthM: 12 });
  const sideSt = makeRoad([[0, 0], [0, 80]], { osmId: 20, roadClass: 3, widthM: 6 });
  const tile = makeTile([mainAve, sideSt]);

  const profiles = buildAllConformedRoadProfiles(tile.renderRoads, grid, tileSize, false);
  const stitched = stitchAllIntersectionHeights(profiles, tileSize, true);
  assert.ok(stitched.tCount >= 1, 'expected T-junction height stitch');

  const graded = gradeTerrainHeightsUnderRoads(grid.heightsY, N, tileSize, spacing, profiles, false);
  enforceZeroClippingPostLift(profiles, grid.heightsY, graded, N, tileSize, spacing);
  const res = buildRoadIntersections(profiles, grid.heightsY, graded, N, tileSize, spacing);
  assert.equal(res.stats.tJunctions, 1);
  assert.ok(res.triCount >= 2);

  // Side street start must be trimmed back past the main avenue centerline (zero lane overlap!)
  const sideStartZ = profiles[1].zs[0];
  assert.ok(sideStartZ >= 4.0, `expected side street trimmed outside main curb, got z=${sideStartZ}`);

  const masks = computeSidewalkSkipMasks(profiles, tileSize, res.exclusionZones);
  // Check crossing sidewalk on mainAve south side (+perp or -perp) is skipped inside T-junction apron
  const skippedTotal =
    (masks[0]?.leftSkip.reduce((a, b) => a + b, 0) ?? 0) +
    (masks[0]?.rightSkip.reduce((a, b) => a + b, 0) ?? 0);
  assert.ok(skippedTotal >= 1, 'expected main avenue sidewalk skipped across T-junction bell-mouth');

  const index = buildTileRoadSurfaceIndex(
    tile,
    grid,
    graded,
    tileSize,
    spacing,
    profiles,
    masks,
    undefined,
    res.collisionTris,
    res.collisionMeta,
    res.triCount
  );
  const sample = createRoadSurfaceSample();
  let prevY = NaN;
  for (let z = -5.5; z <= 25; z += 0.5) {
    index.sampleWorldInPlace(tile.centerX, tile.centerZ + z, Number.isFinite(prevY) ? prevY : undefined, sample);
    assert.equal(sample.kind, SURFACE_KIND_ASPHALT, `expected continuous asphalt across T-junction at z=${z}`);
    if (Number.isFinite(prevY)) {
      const step = Math.abs(sample.y - prevY);
      assert.ok(step < 0.14, `unexpected vertical step=${step.toFixed(3)} m at z=${z}`);
    }
    prevY = sample.y;
  }
});

test('X-crossing emits anti-z-fighting plain asphalt patch, while locked borders and bridges stay isolated', () => {
  const N = 126;
  const tileSize = 500;
  const spacing = tileSize / (N - 1);
  const grid = makeHeightGrid(N, tileSize, () => 140);

  // Crossing ground roads + an overhead bridge crossing the same tile
  const rEW = makeRoad([[-250, 0], [250, 0]], { osmId: 100, roadClass: 2, widthM: 10 });
  const rNS = makeRoad([[0, -100], [0, 100]], { osmId: 200, roadClass: 2, widthM: 8 });
  const bridge = makeRoad([[120, -80], [120, 80]], {
    osmId: 300,
    roadClass: 0,
    widthM: 10,
    bridge: true,
    layer: 1,
    yDm: [1480, 1480], // 148 m vs 140 m ground
  });
  const tile = makeTile([rEW, rNS, bridge]);

  const bundle = buildTileNearGeometryBundle(tile, grid, tileSize, spacing);
  assert.ok(bundle.intersections !== null && bundle.intersections !== undefined);
  assert.ok(bundle.surfaceIndex.extraTriCount >= 2, 'expected X-crossing patch triangles in surface index');

  const sample = createRoadSurfaceSample();
  // Crossing center returns asphalt
  bundle.surfaceIndex.sampleWorldInPlace(tile.centerX, tile.centerZ, 140.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
  assert.ok(sample.y >= 140.14 && sample.y <= 140.22);

  // Bridge remains cleanly separated from ground road at x=120, z=0
  bundle.surfaceIndex.sampleWorldInPlace(tile.centerX + 120, tile.centerZ, 148.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_BRIDGE);
  bundle.surfaceIndex.sampleWorldInPlace(tile.centerX + 120, tile.centerZ, 140.2, sample);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
});
