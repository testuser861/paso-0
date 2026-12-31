import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PARQUE_BENCHES,
  PARQUE_BRIDGE_HALF_WIDTH_U,
  PARQUE_BRIDGE_OUTER_W,
  PARQUE_BRIDGE_TOP_Y,
  PARQUE_CENTRAL_DECK_TOP_Y,
  PARQUE_EAST_TERRACES,
  PARQUE_INNER_STAIRS_COUNT,
  PARQUE_INNER_STAIRS_TREAD_M,
  PARQUE_INNER_STAIRS_W_START,
  PARQUE_MONUMENTS,
  PARQUE_OUTER_STAIRS_MAX_RISER_M,
  PARQUE_OUTER_STAIRS_MIN_RISER_M,
  PARQUE_OUTER_STAIRS_TREAD_M,
  PARQUE_POOL_ISLANDS,
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  PARQUE_PRINCIPAL_LAMPS,
  PARQUE_PRINCIPAL_TREES,
  PARQUE_POOL_ISLAND_BED_REL_Y,
  PARQUE_RAISED_PLANTERS,
  PARQUE_SHRUB_RINGS,
  PARQUE_SIDE_KIOSKS,
  PARQUE_TREE_RINGS,
  buildParquePrincipalExtraColliders,
  resolveParquePlanterElevation,
  resolveParqueTreeBaseY,
  resolveParqueTreeRingElevation,
  sampleParquePrincipalWalkableSurfaceY,
  solveParquePrincipalOuterStairs,
  type ParquePrincipalLayoutFrame,
} from './parquePrincipalLayout';
import type { StaticCollider } from './types';
import { isColliderClimbable } from './climb';
import { ASSET_PLACEMENT_CATALOG, PLAZA_ASSET_SPECS } from '../world/streaming/geometry/landmarks/kit/catalog';
import { resolveSlopeAdaptedStairFlight } from '../world/streaming/geometry/landmarks/kit/sidewalkDetails';
import { TREE_SPECIES_LIST, getTreeColliderSpec } from '../game3d/trees/treeSpecies';
import { buildTileStaticColliders } from '../world/streaming/tilePhysicsAdapter';
import { REMODELED_LANDMARK_CATALOG } from '../world/streaming/geometry/landmarks/registry';
import type { DecodedHeightGrid, TileData } from '../world/streaming/types';

function overlapsCircle(col: StaticCollider, x: number, z: number, pad = 0.25): boolean {
  if (col.kind === 'circle') {
    return Math.hypot(x - col.x, z - col.z) < col.radius + pad;
  }
  if (col.kind === 'box') {
    return (
      Math.abs(x - col.x) < col.halfW + pad &&
      Math.abs(z - col.z) < col.halfD + pad
    );
  }
  // poly: point-in-polygon + small edge distance check
  const pts = col.pts;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  if (inside) return true;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const bx = pts[i][0];
    const bz = pts[i][1];
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / lenSq));
    if (Math.hypot(x - (ax + t * abx), z - (az + t * abz)) < pad) return true;
  }
  return false;
}

describe('Parque Principal asset metadata', () => {
  it('attaches grounding and collision metadata to plaza assets', () => {
    for (const [key, spec] of Object.entries(PLAZA_ASSET_SPECS)) {
      assert.ok(spec.grounding, `PLAZA_ASSET_SPECS.${key} must define grounding`);
      assert.ok(spec.collision, `PLAZA_ASSET_SPECS.${key} must define collision`);
      assert.ok(
        Number.isFinite(spec.grounding.buryDepthM) && spec.grounding.buryDepthM >= 0,
        `PLAZA_ASSET_SPECS.${key} buryDepthM must be non-negative`
      );
    }

    const expectedCatalogIds = [
      'plaza_concrete_bench',
      'plaza_tree_ring',
      'plaza_raised_planter',
      'plaza_approach_stairs',
      'plaza_ornamental_lamp',
      'plaza_wrought_iron_fence',
    ];
    for (const id of expectedCatalogIds) {
      const entry = ASSET_PLACEMENT_CATALOG.find((e) => e.id === id);
      assert.ok(entry, `Catalog entry ${id} missing`);
      assert.ok(entry.grounding, `Catalog entry ${id} missing grounding`);
      assert.ok(entry.collision, `Catalog entry ${id} missing collision`);
    }

    const parqueRegistry = REMODELED_LANDMARK_CATALOG.find(
      (e) => e.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID
    );
    assert.ok(parqueRegistry, 'Parque Principal landmark registry entry missing');
    assert.equal(parqueRegistry.collisionMode, 'custom_walkable');
  });

  it('attaches trunk collision specs to all tree species (excluding groundcover shrubs)', () => {
    for (const sp of TREE_SPECIES_LIST) {
      assert.ok(sp.collision, `Species ${sp.id} missing collision spec`);
      if (sp.kind === 'shrub') {
        assert.equal(sp.collision.blocksMovement, false);
        assert.equal(getTreeColliderSpec(sp.id, 1.0, false), null);
      } else {
        assert.equal(sp.collision.blocksMovement, true, `Species ${sp.id} should block movement`);
        const resolved = getTreeColliderSpec(sp.id, 1.0, false);
        assert.ok(resolved, `Species ${sp.id} should return a collider spec`);
        assert.ok(resolved.radius >= 0.18);
        assert.equal(resolved.radius, Math.max(0.18, sp.collision.trunkRadiusM));
        assert.equal(resolved.height, Math.max(1.8, sp.collision.colliderHeightM));
      }
    }
  });
});

describe('Slope-adapted stair solver & walkable surface', () => {
  it('adapts riser count, foot position, and foundation depth to flat and diagonal slopes', () => {
    const scenarios: Array<{ name: string; fn: (u: number, w: number) => number }> = [
      { name: 'flat', fn: () => 0 },
      { name: 'longitudinal downhill', fn: (_u, w) => -0.08 * w },
      { name: 'diagonal Caldas cross-slope', fn: (u, w) => 0.095 * u - 0.075 * w },
    ];

    for (const sc of scenarios) {
      let maxRimY = sc.fn(0, 0);
      for (const u of [-6.2, 0, 6.2]) {
        for (const w of [-6.2, 0, 6.2]) {
          const sy = sc.fn(u, w);
          if (sy > maxRimY) maxRimY = sy;
        }
      }
      const baseY = maxRimY + 0.14;
      const flight = resolveSlopeAdaptedStairFlight(sc.fn, {
        sgn: 1,
        halfWidthU: PARQUE_BRIDGE_HALF_WIDTH_U,
        cheekWidthM: 0.24,
        wStart: PARQUE_BRIDGE_OUTER_W,
        yTopRel: PARQUE_BRIDGE_TOP_Y,
        treadDepthM: PARQUE_OUTER_STAIRS_TREAD_M,
        maxRiserM: PARQUE_OUTER_STAIRS_MAX_RISER_M,
        minRiserM: PARQUE_OUTER_STAIRS_MIN_RISER_M,
        cheekRailAboveStepM: PLAZA_ASSET_SPECS.approachStairs.cheekRailAboveStepM,
        minSteps: 2,
        maxSteps: 18,
        buryDepthM: PLAZA_ASSET_SPECS.approachStairs.grounding.buryDepthM,
        surfaceOffsetM: PLAZA_ASSET_SPECS.approachStairs.surfaceOffsetM,
        highSideClearanceM: PLAZA_ASSET_SPECS.approachStairs.highSideClearanceM,
        apronCrossSlopeThresholdM: PLAZA_ASSET_SPECS.approachStairs.apronCrossSlopeThresholdM,
        baseY,
      });

      assert.ok(flight.stepCount >= 2 && flight.stepCount <= 18, `${sc.name}: stepCount out of range`);
      assert.equal(
        flight.wFoot,
        PARQUE_BRIDGE_OUTER_W + flight.stepCount * PARQUE_OUTER_STAIRS_TREAD_M,
        `${sc.name}: wFoot must match stepCount * tread`
      );
      assert.ok(
        flight.riserH >= PARQUE_OUTER_STAIRS_MIN_RISER_M * 0.85 - 1e-6 &&
          flight.riserH <= PARQUE_OUTER_STAIRS_MAX_RISER_M + 0.02,
        `${sc.name}: riser ${flight.riserH} out of comfortable bounds`
      );

      // Verify foundation buries below the lowest rendered paver point across the entire width at the foot
      let lowestRel = Infinity;
      let highestRel = -Infinity;
      for (const u of [-PARQUE_BRIDGE_HALF_WIDTH_U - 0.24, 0, PARQUE_BRIDGE_HALF_WIDTH_U + 0.24]) {
        const gRel = sc.fn(u, flight.wEnd) + PLAZA_ASSET_SPECS.approachStairs.surfaceOffsetM - baseY;
        if (gRel < lowestRel) lowestRel = gRel;
        if (gRel > highestRel) highestRel = gRel;
      }
      assert.ok(
        flight.buryRel < lowestRel,
        `${sc.name}: foundation buryRel (${flight.buryRel}) must sit below lowest ground (${lowestRel})`
      );

      // On cross-sloped plazas, verify zero diagonal clipping: the last uniform horizontal step
      // clears the highest brick paver corner AND emits a ruled transition apron flush to pavers.
      if (sc.name === 'diagonal Caldas cross-slope') {
        assert.equal(flight.hasApron, true, 'Cross-sloped plaza must emit a transition apron');
        assert.ok(
          flight.yFootRel >= highestRel + PLAZA_ASSET_SPECS.approachStairs.highSideClearanceM - 1e-6,
          `Bottom step (${flight.yFootRel}) must clear highest paver corner (${highestRel}) to prevent diagonal clipping`
        );
        assert.ok(flight.wApron > flight.wFoot, 'Apron must extend forward from wFoot');
        assert.equal(flight.apronEndSamplesRel.length, 5, 'Apron must sample across full width');
      } else {
        assert.equal(flight.hasApron, false, `${sc.name}: flat/longitudinal slope should not need apron`);
      }
    }
  });

  it('returns continuous rising walkable heights from stair foot to gazebo deck', () => {
    const sampleY = (u: number, w: number) => 0.08 * u - 0.06 * w;
    const baseY = 1.1;
    const { south, north } = solveParquePrincipalOuterStairs(sampleY, baseY);
    const frame: ParquePrincipalLayoutFrame = {
      cx: 100,
      cz: -200,
      baseY,
      southStair: south,
      northStair: north,
    };

    const innerEndW = PARQUE_INNER_STAIRS_W_START + PARQUE_INNER_STAIRS_COUNT * PARQUE_INNER_STAIRS_TREAD_M;

    // Outside corridor returns null
    assert.equal(sampleParquePrincipalWalkableSurfaceY(frame, 100 + 2.5, -200 + 6.5), null);
    assert.equal(sampleParquePrincipalWalkableSurfaceY(frame, 100, -200 + 25), null);

    // Gazebo center matches deck height
    assert.equal(
      sampleParquePrincipalWalkableSurfaceY(frame, 100, -200),
      baseY + PARQUE_CENTRAL_DECK_TOP_Y
    );

    // South bridge matches bridge top
    const midBridgeW = 0.5 * (innerEndW + PARQUE_BRIDGE_OUTER_W);
    assert.equal(
      sampleParquePrincipalWalkableSurfaceY(frame, 100, -200 + midBridgeW),
      baseY + PARQUE_BRIDGE_TOP_Y
    );

    // Walking inward from south apron foot up to gazebo deck increases monotonically
    let prevY = -Infinity;
    for (let w = south.wEnd; w >= 0; w -= 0.2) {
      const sy = sampleParquePrincipalWalkableSurfaceY(frame, 100, -200 + w);
      assert.ok(sy !== null, `Expected walkable surface at w=${w}`);
      assert.ok(sy >= prevY - 1e-6, `Expected monotonic rise moving inward at w=${w} (${sy} < ${prevY})`);
      prevY = sy;
    }

    // Same for north stair flight including transition apron
    prevY = -Infinity;
    for (let w = north.wEnd; w <= 0; w += 0.2) {
      const sy = sampleParquePrincipalWalkableSurfaceY(frame, 100, -200 + w);
      assert.ok(sy !== null, `Expected walkable surface at north w=${w}`);
      assert.ok(sy >= prevY - 1e-6, `Expected monotonic rise moving inward at north w=${w}`);
      prevY = sy;
    }
  });
});

describe('Parque Principal colliders and tile physics adapter', () => {
  it('emits colliders for all plaza elements including trees while leaving N/S bridge stairs open', () => {
    const cx = 50;
    const cz = -40;
    const southFootW = PARQUE_BRIDGE_OUTER_W + 6 * PARQUE_OUTER_STAIRS_TREAD_M;
    const northFootW = -(PARQUE_BRIDGE_OUTER_W + 5 * PARQUE_OUTER_STAIRS_TREAD_M);
    const cols = buildParquePrincipalExtraColliders(cx, cz, 'test', { southFootW, northFootW });

    const countByPrefix = (p: string) => cols.filter((c) => c.id.startsWith(`test-parque-${p}`)).length;
    const expectedTrees = PARQUE_PRINCIPAL_TREES.filter(
      (pt) => getTreeColliderSpec(pt.speciesId, pt.scale, pt.isPalm) !== null
    ).length;

    assert.equal(countByPrefix('pool-fence-'), 14);
    assert.equal(countByPrefix('pool-island-'), PARQUE_POOL_ISLANDS.length);
    assert.equal(countByPrefix('bridge-wall-'), 4);
    assert.equal(countByPrefix('gazebo-col-'), 8);
    assert.equal(countByPrefix('gazebo-rail-'), 6);
    assert.equal(countByPrefix('planter-'), PARQUE_RAISED_PLANTERS.length);
    assert.equal(countByPrefix('alcorque-'), PARQUE_TREE_RINGS.length);
    assert.equal(countByPrefix('bench-'), PARQUE_BENCHES.length);
    assert.equal(countByPrefix('terrace-'), PARQUE_EAST_TERRACES.length);
    assert.equal(countByPrefix('eastfence-'), PARQUE_EAST_TERRACES.length * 2);
    for (const t of PARQUE_EAST_TERRACES) {
      const deck = cols.find((c) => c.id === `test-parque-terrace-${t.id}`);
      assert.ok(deck, `Expected terrace deck collider for ${t.id}`);
      assert.equal(deck.height, t.heightM, `Terrace ${t.id} deck collider must match slab height, not include fence`);
      assert.equal(isColliderClimbable(deck), true, `Terrace ${t.id} deck should remain standable`);
      for (const suffix of ['e', 'end']) {
        const fence = cols.find((c) => c.id === `test-parque-eastfence-${t.id}-${suffix}`);
        assert.ok(fence, `Expected east fence collider ${t.id}-${suffix}`);
        assert.equal(fence.height, t.heightM + PLAZA_ASSET_SPECS.terraceDeck.fenceHeightM);
        assert.equal(isColliderClimbable(fence), false, `East fence ${t.id}-${suffix} must not be climbable`);
      }
    }
    assert.equal(countByPrefix('kiosk-'), PARQUE_SIDE_KIOSKS.length);
    assert.equal(countByPrefix('monument-'), PARQUE_MONUMENTS.length);
    assert.equal(countByPrefix('lamp-'), PARQUE_PRINCIPAL_LAMPS.length);
    assert.equal(countByPrefix('tree-'), expectedTrees);
    assert.ok(expectedTrees > 0, 'Expected blocking trees in Parque Principal');

    // Bridge cheek walls must span down to the solved outer stair foot
    const southEastWall = cols.find((c) => c.id === 'test-parque-bridge-wall-south-e');
    assert.ok(southEastWall && southEastWall.kind === 'box');
    assert.ok(
      southEastWall.z + southEastWall.halfD >= cz + southFootW - 1e-4,
      'South cheek wall must reach southFootW'
    );
    const northWestWall = cols.find((c) => c.id === 'test-parque-bridge-wall-north-w');
    assert.ok(northWestWall && northWestWall.kind === 'box');
    assert.ok(
      northWestWall.z - northWestWall.halfD <= cz + northFootW + 1e-4,
      'North cheek wall must reach northFootW'
    );

    // Centerline corridor through both stair flights and gazebo deck must be clear of colliders
    for (let w = northFootW; w <= southFootW; w += 0.5) {
      for (const col of cols) {
        assert.equal(
          overlapsCircle(col, cx, cz + w, 0.25),
          false,
          `Bridge/stair centerline blocked by ${col.id} at w=${w}`
        );
      }
    }
  });

  it('skips blanket solid poly for Parque Principal anchor while keeping ordinary buildings solid', () => {
    const heightsY = new Float32Array(9);
    // Mild diagonal slope matching Caldas plaza (~10%)
    for (let iz = 0; iz < 3; iz++) {
      for (let ix = 0; ix < 3; ix++) {
        heightsY[iz * 3 + ix] = ix * 12 - iz * 8;
      }
    }
    const gradedGrid: DecodedHeightGrid = {
      heightsDm: new Int16Array(0),
      heightsY,
      samplesPerSide: 3,
      heightBase: 1700,
      minGameY: -16,
      maxGameY: 24,
    };

    const tile: TileData = {
      id: '9_63',
      ix: 9,
      iz: 63,
      centerX: 1000,
      centerZ: 2000,
      region: 'caldas',
      renderRoads: [],
      graphEdges: [],
      buildings: [
        {
          osmId: PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
          styleCode: 1,
          floors: 1,
          baseYdm: 0,
          heightDm: 65,
          name: 'Kiosco Parque Principal',
          polyDm: [-40, -40, 40, -40, 40, 40, -40, 40],
        },
        {
          osmId: 999000111,
          styleCode: 0,
          floors: 3,
          baseYdm: 0,
          heightDm: 90,
          name: 'Edificio Vecino',
          polyDm: [300, 300, 400, 300, 400, 400, 300, 400],
        },
      ],
      water: [],
      green: [],
      rail: [],
      pois: [],
      boundaryGrid: {
        cellSizeM: 500,
        cols: 1,
        rows: 1,
        municipalityIds: [0],
        barrioIds: [0],
      },
    };

    const cols = buildTileStaticColliders(tile, undefined, gradedGrid, 500);
    assert.equal(
      cols.some((c) => c.id.includes(`aburra-bldg-9_63-${PARQUE_PRINCIPAL_ANCHOR_OSM_ID}`)),
      false,
      'Blanket solid poly must be skipped for Parque Principal anchor'
    );
    assert.equal(
      cols.some((c) => c.id.includes('aburra-bldg-9_63-999000111')),
      true,
      'Ordinary building poly must remain solid'
    );
    assert.equal(
      cols.some((c) => c.id.startsWith('aburra-9_63-parque-tree-')),
      true,
      'Parque Principal tree colliders must be emitted'
    );
    assert.equal(
      cols.some((c) => c.id.startsWith('aburra-9_63-parque-pool-fence-')),
      true,
      'Parque Principal pool fence colliders must be emitted'
    );
  });

  it('seats every Parque Principal tree and shrub inside a planter, island, or green ring with zero floating', () => {
    const sampleY = (u: number, w: number) => 0.08 * u - 0.06 * w;
    const gazeboBaseY = 1.6;

    for (let i = 0; i < PARQUE_PRINCIPAL_TREES.length; i++) {
      const pt = PARQUE_PRINCIPAL_TREES[i];
      const inIsland = PARQUE_POOL_ISLANDS.find(
        (isl) => Math.hypot(pt.u - isl.u, pt.w - isl.w) <= isl.r + 0.1
      );
      const inPlanter = PARQUE_RAISED_PLANTERS.find(
        (p) => pt.u >= p.u0 && pt.u <= p.u1 && pt.w >= p.w0 && pt.w <= p.w1
      );
      const inTreeRing = PARQUE_TREE_RINGS.find(
        (r) => Math.hypot(pt.u - r.u, pt.w - r.w) <= r.radius + 0.1
      );
      const inShrubRing = PARQUE_SHRUB_RINGS.find(
        (r) => Math.hypot(pt.u - r.u, pt.w - r.w) <= r.radius + 0.1
      );

      assert.ok(
        inIsland || inPlanter || inTreeRing || inShrubRing,
        `PARQUE_PRINCIPAL_TREES[${i}] (${pt.speciesId} at ${pt.u}, ${pt.w}) must sit in a planter, island, or circular green ring`
      );

      const y = resolveParqueTreeBaseY(pt, sampleY, gazeboBaseY);
      const expectedTopY = inIsland
        ? gazeboBaseY + PARQUE_POOL_ISLAND_BED_REL_Y
        : inPlanter
          ? resolveParquePlanterElevation(sampleY, inPlanter).bedY
          : inTreeRing
            ? resolveParqueTreeRingElevation(sampleY, inTreeRing.u, inTreeRing.w, inTreeRing.radius).topY
            : resolveParqueTreeRingElevation(
                sampleY,
                inShrubRing!.u,
                inShrubRing!.w,
                inShrubRing!.radius,
                inShrubRing!.heightM,
                0.06
              ).topY;

      const delta = y - expectedTopY;
      assert.ok(
        delta <= -0.02 && delta >= -0.15,
        `PARQUE_PRINCIPAL_TREES[${i}] (${pt.speciesId}) must sit embedded in its bed (delta=${delta.toFixed(3)}m)`
      );
    }

    // All new tall-tree alcorques must clear benches, kiosks, monuments, terraces, and lamps
    for (const tr of PARQUE_TREE_RINGS) {
      for (const b of PARQUE_BENCHES) {
        const hw = b.alongU ? PLAZA_ASSET_SPECS.concreteBench.halfLenM : PLAZA_ASSET_SPECS.concreteBench.halfDepM;
        const hd = b.alongU ? PLAZA_ASSET_SPECS.concreteBench.halfDepM : PLAZA_ASSET_SPECS.concreteBench.halfLenM;
        const d = Math.hypot(Math.max(0, Math.abs(tr.u - b.u) - hw), Math.max(0, Math.abs(tr.w - b.w) - hd));
        assert.ok(d >= tr.radius, `Tree ring ${tr.id} overlaps bench ${b.id} (dist=${d.toFixed(2)}m)`);
      }
      for (const k of PARQUE_SIDE_KIOSKS) {
        const d = Math.hypot(tr.u - k.u, tr.w - k.w) - k.radius;
        assert.ok(d >= tr.radius, `Tree ring ${tr.id} overlaps kiosk ${k.id} (dist=${d.toFixed(2)}m)`);
      }
      for (const m of PARQUE_MONUMENTS) {
        const d = Math.hypot(tr.u - m.u, tr.w - m.w) - m.radius;
        assert.ok(d >= tr.radius, `Tree ring ${tr.id} overlaps monument ${m.id} (dist=${d.toFixed(2)}m)`);
      }
      for (const t of PARQUE_EAST_TERRACES) {
        const d = Math.hypot(Math.max(0, t.u0 - tr.u, tr.u - t.u1), Math.max(0, t.w0 - tr.w, tr.w - t.w1));
        assert.ok(d >= tr.radius, `Tree ring ${tr.id} overlaps terrace ${t.id} (dist=${d.toFixed(2)}m)`);
      }
    }
  });
});
