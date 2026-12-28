import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SKYLINES_BRIDGE_PROFILE,
  SKYLINES_ROAD_PROFILES,
  buildCrossSectionSlices,
  buildSkylinesGraph,
  buildSkylinesRoadNetworkBundle,
  evalCurveAtS,
  fitBezierCurveToPolyline,
  getSkylinesRoadProfile,
  resolveRoadWidthM,
} from './skylinesRoadNetwork';
import type { DecodedHeightGrid, RenderRoad } from './types';

function makeFlatGrid(sizeM = 500, heightM = 100): DecodedHeightGrid {
  const samplesPerSide = 26;
  const heightsDm = new Int16Array(samplesPerSide * samplesPerSide);
  const heightsY = new Float32Array(samplesPerSide * samplesPerSide);
  heightsDm.fill(Math.round(heightM * 10));
  heightsY.fill(heightM);
  return {
    samplesPerSide,
    heightBase: 0,
    heightsDm,
    heightsY,
    minGameY: heightM,
    maxGameY: heightM,
  };
}

let nextOsmId = 1000;
function makeRoad(
  pts: Array<[number, number]>,
  opts: Partial<RenderRoad> = {}
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of pts) ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  return {
    osmId: opts.osmId ?? nextOsmId++,
    name: opts.name ?? '',
    ptsDm,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 8.0,
    layer: opts.layer ?? 0,
    oneway: opts.oneway ?? 0,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    ...opts,
  };
}

function assertGeometryValid(
  geo: { positions: Float32Array; normals: Float32Array } | null | undefined,
  label: string,
  allowDownward = false
): void {
  if (!geo) return;
  assert.equal(geo.positions.length % 9, 0, `${label}: positions length must be multiple of 9`);
  assert.equal(geo.normals.length, geo.positions.length, `${label}: normals length mismatch`);
  for (let i = 0; i < geo.positions.length; i++) {
    assert.ok(Number.isFinite(geo.positions[i]), `${label}: non-finite position at ${i}`);
    assert.ok(Number.isFinite(geo.normals[i]), `${label}: non-finite normal at ${i}`);
  }
  const triCount = geo.positions.length / 9;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const ny = (geo.normals[o + 1] + geo.normals[o + 4] + geo.normals[o + 7]) / 3;
    if (!allowDownward) {
      assert.ok(ny >= -0.3, `${label}: downward normal ${ny.toFixed(3)} at tri ${t}`);
    }
    if (ny > 0.3) {
      const ax = geo.positions[o];
      const az = geo.positions[o + 2];
      const bx = geo.positions[o + 3];
      const bz = geo.positions[o + 5];
      const cx = geo.positions[o + 6];
      const cz = geo.positions[o + 8];
      const areaXZ = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) * 0.5;
      assert.ok(areaXZ >= 0.01 - 1e-4, `${label}: degenerate upward tri area=${areaXZ} at tri ${t}`);
    }
  }
}

function pointInTriStrictXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  eps: number
): boolean {
  const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  if (Math.abs(area) < 1e-8) return false;
  const s = area > 0 ? 1 : -1;
  const c0 = ((bx - ax) * (pz - az) - (bz - az) * (px - ax)) * s;
  const c1 = ((cx - bx) * (pz - bz) - (cz - bz) * (px - bx)) * s;
  const c2 = ((ax - cx) * (pz - cz) - (az - cz) * (px - cx)) * s;
  return c0 > eps && c1 > eps && c2 > eps;
}

test('profiles cover classes 0..5 and bridge deck with monotonic non-overlapping slices', () => {
  for (let cls = 0; cls <= 5; cls++) {
    assert.ok(SKYLINES_ROAD_PROFILES[cls], `missing profile for class ${cls}`);
    const spec = getSkylinesRoadProfile(cls, false);
    const w = resolveRoadWidthM(spec.defaultWidthM, spec);
    const slices = buildCrossSectionSlices(spec, w, 0);
    assert.ok(slices.length >= 2, `class ${cls} should have at least 2 slices`);
    for (let i = 1; i < slices.length; i++) {
      assert.ok(
        slices[i].offsetM >= slices[i - 1].offsetM - 1e-9,
        `class ${cls} slices must be monotonic non-decreasing at index ${i}`
      );
      if (slices[i].role === 'sidewalk') {
        const swMid = 0.5 * (slices[i].offsetM + slices[i - 1].offsetM);
        assert.ok(
          Math.abs(swMid) > w * 0.5,
          `class ${cls} sidewalk midpoint ${swMid} must lie outside roadway half-width ${w * 0.5}`
        );
      }
    }
  }
  const bridge = getSkylinesRoadProfile(1, true);
  assert.equal(bridge.isBridgeDeck, true);
  assert.equal(bridge.deckThicknessM, SKYLINES_BRIDGE_PROFILE.deckThicknessM);
  const bSlices = buildCrossSectionSlices(bridge, 10, 0);
  assert.ok(bSlices.length >= 4);
  for (let i = 1; i < bSlices.length; i++) {
    assert.ok(bSlices[i].offsetM >= bSlices[i - 1].offsetM - 1e-9);
  }
});

test('cubic Bezier curve fitting produces smooth C1 curve and accurate arc-length eval', () => {
  const curve = fitBezierCurveToPolyline([0, 20, 40, 60], [0, 8, 2, -10]);
  assert.ok(curve.totalLenM > 60 && curve.totalLenM < 90);
  assert.ok(curve.spans.length >= 3);
  const p0 = evalCurveAtS(curve, 0);
  const pMid = evalCurveAtS(curve, curve.totalLenM * 0.5);
  const pEnd = evalCurveAtS(curve, curve.totalLenM);
  assert.ok(Math.hypot(p0.x - 0, p0.z - 0) < 0.05);
  assert.ok(Math.hypot(pEnd.x - 60, pEnd.z - -10) < 0.05);
  assert.ok(Number.isFinite(pMid.tx) && Number.isFinite(pMid.tz));
  assert.ok(Math.abs(Math.hypot(pMid.tx, pMid.tz) - 1) < 1e-3);
});

test('4-way intersection trims segments and produces valid non-overlapping unified geometry', () => {
  const grid = makeFlatGrid(500, 100);
  const roads: RenderRoad[] = [
    makeRoad([[-80, 0], [0, 0], [80, 0]], { roadClass: 2, widthM: 8 }),
    makeRoad([[0, -80], [0, 0], [0, 80]], { roadClass: 2, widthM: 8 }),
  ];
  const bundle = buildSkylinesRoadNetworkBundle(
    roads,
    grid,
    500,
    () => 100,
    () => 100
  );

  assert.equal(bundle.junctions.length, 1, 'should create 1 4-way junction');
  const j = bundle.junctions[0];
  assert.equal(j.legs.length, 4);
  assert.ok(j.polyX.length >= 8, 'junction should include rounded corner vertices');
  assert.ok(bundle.roads && bundle.roads.positions.length > 0);
  assert.ok(bundle.intersections && bundle.intersections.positions.length > 0);
  assert.ok(bundle.sidewalks && bundle.sidewalks.positions.length > 0);

  assertGeometryValid(bundle.roads, 'roads');
  assertGeometryValid(bundle.intersections, 'intersections');
  assertGeometryValid(bundle.sidewalks, 'sidewalks');
  assertGeometryValid(bundle.roadMarkings, 'roadMarkings');

  // Verify zero sidewalk-on-roadway overlap (I3 invariant)
  const swPos = bundle.sidewalks!.positions;
  const swNorm = bundle.sidewalks!.normals;
  const roadPos = bundle.roads!.positions;
  const juncPos = bundle.intersections!.positions;
  let overlapChecks = 0;
  for (let i = 0; i < swPos.length; i += 9) {
    const ny = (swNorm[i + 1] + swNorm[i + 4] + swNorm[i + 7]) / 3;
    if (ny <= 0.3) continue;
    const cx = (swPos[i] + swPos[i + 3] + swPos[i + 6]) / 3;
    const cz = (swPos[i + 2] + swPos[i + 5] + swPos[i + 8]) / 3;
    overlapChecks++;
    for (let r = 0; r < roadPos.length; r += 9) {
      assert.equal(
        pointInTriStrictXZ(
          cx, cz,
          roadPos[r], roadPos[r + 2],
          roadPos[r + 3], roadPos[r + 5],
          roadPos[r + 6], roadPos[r + 8],
          0.04
        ),
        false,
        `sidewalk centroid (${cx.toFixed(2)}, ${cz.toFixed(2)}) overlaps road tri`
      );
    }
    for (let r = 0; r < juncPos.length; r += 9) {
      assert.equal(
        pointInTriStrictXZ(
          cx, cz,
          juncPos[r], juncPos[r + 2],
          juncPos[r + 3], juncPos[r + 5],
          juncPos[r + 6], juncPos[r + 8],
          0.04
        ),
        false,
        `sidewalk centroid (${cx.toFixed(2)}, ${cz.toFixed(2)}) overlaps junction tri`
      );
    }
  }
  assert.ok(overlapChecks > 0);
});

test('close intersections (dual carriageway) merge into a single node with internal segment absorbed', () => {
  const roads: RenderRoad[] = [
    // Two parallel carriageways 7 m apart
    makeRoad([[-60, -3.5], [0, -3.5], [60, -3.5]], { roadClass: 1, widthM: 6, oneway: 1 }),
    makeRoad([[60, 3.5], [0, 3.5], [-60, 3.5]], { roadClass: 1, widthM: 6, oneway: 1 }),
    // Cross street cutting both
    makeRoad([[0, -60], [0, -3.5], [0, 3.5], [0, 60]], { roadClass: 2, widthM: 7 }),
  ];
  const graph = buildSkylinesGraph(roads, 500);
  const internalSegs = graph.segments.filter((s) => s.internal);
  assert.ok(internalSegs.length >= 1, 'short connector between carriageways should be marked internal');
  assert.ok(graph.clusteredNodeCount >= 1, 'dual carriageway crossings should cluster');
  const grid = makeFlatGrid(500, 100);
  const bundle = buildSkylinesRoadNetworkBundle(roads, grid, 500, () => 100, () => 100);
  const multiLegJunctions = bundle.junctions.filter((j) => j.legs.length >= 4);
  assert.equal(multiLegJunctions.length, 1, 'dual carriageway crossings should merge into 1 junction node');
});

test('messy OSM un-noded crossing splits into a node and free end snaps into T-junction', () => {
  const roads: RenderRoad[] = [
    // Two roads crossing at (0,0) with NO shared vertex
    makeRoad([[-60, 0], [60, 0]], { roadClass: 2, widthM: 8 }),
    makeRoad([[0, -60], [0, 60]], { roadClass: 2, widthM: 8 }),
    // Free end stopping 5.5 m shy of the main road at x=40
    makeRoad([[40, -50], [40, -5.5]], { roadClass: 3, widthM: 6 }),
  ];
  const graph = buildSkylinesGraph(roads, 500);
  assert.ok(graph.splitCrossingCount >= 1, 'un-noded crossing should record a split');
  assert.ok(graph.snappedFreeEndCount >= 1, 'free end within 8 m should record a snap');
  const fourWay = graph.nodes.filter((n) => n.segmentRefs.length === 4);
  const tNodes = graph.nodes.filter((n) => n.segmentRefs.length === 3);
  assert.equal(fourWay.length, 1, 'un-noded crossing should split into 4-way node');
  assert.equal(tNodes.length, 1, 'free end within 8 m should snap into T-node');
});

test('bridge deck uses bridges buffer and footpath stays in footpaths buffer', () => {
  const grid = makeFlatGrid(500, 100);
  const roads: RenderRoad[] = [
    makeRoad([[-60, -20], [60, -20]], { roadClass: 1, widthM: 9, bridge: true, layer: 1 }),
    makeRoad([[-60, 20], [60, 20]], { roadClass: 5, widthM: 2.6, layer: 0 }),
  ];
  const bundle = buildSkylinesRoadNetworkBundle(
    roads,
    grid,
    500,
    () => 100,
    () => 100
  );
  assert.ok(bundle.bridges && bundle.bridges.positions.length > 0, 'bridge should emit bridges geometry');
  assert.ok(bundle.footpaths && bundle.footpaths.positions.length > 0, 'class 5 should emit footpaths geometry');
  assert.equal(bundle.roads, null, 'no regular vehicular roads should be emitted');
  assertGeometryValid(bundle.bridges, 'bridges', true);
  assertGeometryValid(bundle.footpaths, 'footpaths');
});

test('builder is strictly deterministic across repeated runs', () => {
  const grid = makeFlatGrid(500, 100);
  const roads: RenderRoad[] = [
    makeRoad([[-80, 0], [0, 0], [80, 0]], { roadClass: 1, widthM: 10 }),
    makeRoad([[0, -80], [0, 0], [0, 80]], { roadClass: 2, widthM: 8 }),
    makeRoad([[-40, -60], [-40, 0], [-40, 60]], { roadClass: 3, widthM: 6 }),
  ];
  const a = buildSkylinesRoadNetworkBundle(roads, grid, 500, () => 100, () => 100);
  const b = buildSkylinesRoadNetworkBundle(roads, grid, 500, () => 100, () => 100);
  assert.deepEqual(a.roads?.positions, b.roads?.positions);
  assert.deepEqual(a.intersections?.positions, b.intersections?.positions);
  assert.deepEqual(a.sidewalks?.positions, b.sidewalks?.positions);
});
