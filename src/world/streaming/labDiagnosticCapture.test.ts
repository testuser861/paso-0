import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGoogleMapsSatelliteUrl,
  computeDiagnosticRoadMetrics,
  computeNonOverlappingLabelPlacements,
  computeSatelliteZoomForSpanM,
  computeSolvedVsRawMetrics,
  detectVisibleJunctionsAndOverlaps,
  formatBridgeGroupSummaryLine,
  formatRoadFullDumpLine,
  formatRoadOverlayLines,
  latLngToWorldXZ,
  worldXZToLatLng,
  type DiagnosticLabelCandidate,
  type DiagnosticRoadInput,
} from './labDiagnosticCapture';

function mkRoad(
  osmId: number,
  points: ReadonlyArray<{ x: number; z: number; y?: number }>,
  opts: Partial<DiagnosticRoadInput> = {}
): DiagnosticRoadInput {
  return {
    osmId,
    label: `via-${osmId}`,
    tileKey: opts.tileKey ?? '9_63',
    isLabNew: opts.isLabNew ?? osmId < 0,
    edited: opts.edited ?? false,
    hasExplicitY: opts.hasExplicitY ?? false,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 7.5,
    oneway: opts.oneway ?? 0,
    name: opts.name ?? '',
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    sidewalkLeft: opts.sidewalkLeft ?? true,
    sidewalkRight: opts.sidewalkRight ?? true,
    bridgeInfo: opts.bridgeInfo,
    solvedPolylines: opts.solvedPolylines,
    points: points.map((p) => ({ x: p.x, z: p.z, y: p.y ?? 0 })),
  };
}

test('computeDiagnosticRoadMetrics computes length, slope, raw/graded deltas, and micro flag', () => {
  const road = mkRoad(10, [
    { x: 0, z: 0, y: 2 },
    { x: 20, z: 0, y: 6 },
  ]);
  const m = computeDiagnosticRoadMetrics(
    road,
    () => 1,
    () => 1.8
  );
  assert.equal(m.lengthM, 20);
  assert.equal(m.minY, 2);
  assert.equal(m.maxY, 6);
  assert.ok(Math.abs(m.maxSlopePct - 20) < 1e-6);
  assert.equal(m.groundDeltaMinM, 1);
  assert.equal(m.groundDeltaMaxM, 5);
  assert.ok(m.gradedDeltaMinM !== null && Math.abs(m.gradedDeltaMinM - 0.2) < 1e-6);
  assert.ok(m.gradedDeltaMaxM !== null && Math.abs(m.gradedDeltaMaxM - 4.2) < 1e-6);
  assert.equal(m.isMicro, false);

  const micro = mkRoad(11, [{ x: 0, z: 0, y: 0 }, { x: 5, z: 0, y: 0 }], { widthM: 8 });
  assert.equal(computeDiagnosticRoadMetrics(micro, () => 0).isMicro, true);
});

test('detectVisibleJunctionsAndOverlaps finds shared junctions, T-junctions, acute crossings, and parallel overlaps while ignoring elevated bridges', () => {
  const rA = mkRoad(1, [{ x: -40, z: 0, y: 0 }, { x: 40, z: 0, y: 0 }], { widthM: 8 });
  const rB = mkRoad(2, [{ x: 0, z: 0, y: 0 }, { x: 0, z: 30, y: 0 }], { widthM: 7 }); // T-junction onto rA
  const rC = mkRoad(3, [{ x: -30, z: 2, y: 0 }, { x: 30, z: 2, y: 0 }], { widthM: 8 }); // parallel overlap with rA
  const rBridge = mkRoad(4, [{ x: -30, z: 0, y: 8 }, { x: 30, z: 0, y: 8 }], { bridge: true, layer: 1, widthM: 8 }); // elevated above rA

  const res = detectVisibleJunctionsAndOverlaps([rA, rB, rC, rBridge], ['#1', '#2', '#3', '#4'], () => 0);
  assert.equal(res.junctions.length, 1);
  assert.ok(res.junctions[0].roadIds.includes(1) && res.junctions[0].roadIds.includes(2));

  // Must flag rA <-> rC parallel overlap with class/length metadata, must NOT flag elevated rBridge <-> rA
  const ov = res.overlaps.find((o) => (o.osmA === 1 && o.osmB === 3) || (o.osmA === 3 && o.osmB === 1));
  assert.ok(ov);
  assert.equal(ov.clsA, 2);
  assert.equal(ov.clsB, 2);
  assert.equal(ov.lenA, 80);
  assert.equal(ov.lenB, 60);
  assert.ok(!res.overlaps.some((o) => o.osmA === 4 || o.osmB === 4));
});

test('detectVisibleJunctionsAndOverlaps ignores !OVERLAP pairs separated by |ΔY| > 2.5 m (including solvedPolylines trench)', () => {
  // 1) Raw height separation of 3.0 m (> 2.5 m, < 4.2 m) must be ignored for both acute crossing and parallel overlap
  const ground = mkRoad(10, [{ x: -30, z: 0, y: 10 }, { x: 30, z: 0, y: 10 }], { widthM: 7 });
  const acute3m = mkRoad(11, [{ x: -30, z: -5, y: 13.0 }, { x: 30, z: 5, y: 13.0 }], { widthM: 7 });
  const par3m = mkRoad(12, [{ x: -30, z: 2, y: 7.0 }, { x: 30, z: 2, y: 7.0 }], { widthM: 7 });
  const res3m = detectVisibleJunctionsAndOverlaps([ground, acute3m, par3m], ['#1', '#2', '#3'], () => 10);
  assert.equal(res3m.overlaps.length, 0);

  // 2) Same-level raw terrain (y=185), but solvedPolylines separated by ~6.7 m (overpass above trench)
  const overpass = mkRoad(
    29592981,
    [{ x: -30, z: -4, y: 185 }, { x: 30, z: 4, y: 185 }],
    {
      widthM: 7,
      solvedPolylines: [[{ x: -30, y: 186.96, z: -4 }, { x: 30, y: 186.96, z: 4 }]],
    }
  );
  const trench = mkRoad(
    907971338,
    [{ x: -30, z: 0, y: 185 }, { x: 30, z: 0, y: 185 }],
    {
      widthM: 7,
      solvedPolylines: [[{ x: -30, y: 180.24, z: 0 }, { x: 30, y: 180.24, z: 0 }]],
    }
  );
  const resTrench = detectVisibleJunctionsAndOverlaps([overpass, trench], ['#1', '#2'], () => 185);
  assert.equal(resTrench.overlaps.length, 0);

  // 3) Separation of 2.4 m (<= 2.5 m) must still be flagged as a conflict
  const near24m = mkRoad(13, [{ x: -30, z: 2, y: 12.4 }, { x: 30, z: 2, y: 12.4 }], { widthM: 7 });
  const res24m = detectVisibleJunctionsAndOverlaps([ground, near24m], ['#1', '#2'], () => 10);
  assert.equal(res24m.overlaps.length, 1);
  assert.equal(res24m.overlaps[0].kind, 'overlap');
});

test('formatRoadOverlayLines and formatRoadFullDumpLine include complete construction metadata', () => {
  const road = mkRoad(
    -99,
    [{ x: 10, z: 20, y: 9 }, { x: 50, z: 20, y: 11 }],
    {
      roadClass: 1,
      widthM: 9,
      oneway: 1,
      bridge: true,
      layer: 1,
      sidewalkLeft: true,
      sidewalkRight: false,
      hasExplicitY: true,
      name: 'Puente Lab',
      bridgeInfo: {
        groupKey: 'bg_1',
        osmIds: [-99],
        layer: 1,
        minClearanceM: 5.4,
        maxRampSlopePct: 6.2,
        hasObstacle: true,
        relaxedSlope: false,
        relaxedClearance: false,
        impossible: false,
        impossibleCause: null,
        spanM: 40,
        bboxMinX: 10,
        bboxMaxX: 50,
        bboxMinZ: 15,
        bboxMaxZ: 25,
      },
    }
  );
  const metrics = computeDiagnosticRoadMetrics(road, () => 2, () => 2.5);
  const ov = formatRoadOverlayLines('#1', road, metrics, ['J1'], 'par d=1.2m');
  assert.ok(ov.lines[0].includes('#1 [LAB] -99 c1 w9.0 L1 BR,OW+'));
  assert.ok(ov.lines[1].includes('sw:L-'));
  assert.ok(ov.lines[2].includes('BG:clr5.4'));
  assert.ok(ov.lines[2].includes('!par d=1.2m'));

  const dump = formatRoadFullDumpLine('#1', road, metrics, ['J1'], ['#3:par d=1.2m']);
  assert.ok(dump.includes('id=-99'));
  assert.ok(dump.includes('tile=9_63'));
  assert.ok(dump.includes('bg={k:bg_1,L:1,clr:5.4m,rSl:6.2%,imp:no}'));
  assert.ok(dump.includes('OVL=[#3:par d=1.2m]'));
});

test('computeNonOverlappingLabelPlacements prevents overlapping rects and prioritizes conflicts', () => {
  const candidates: DiagnosticLabelCandidate[] = Array.from({ length: 12 }, (_, i) => ({
    key: `r${i}`,
    refTag: `#${i + 1}`,
    anchorX: 300 + (i % 3) * 10,
    anchorY: 200 + Math.floor(i / 3) * 10,
    lines: ['line 1', 'line 2', 'line 3'],
    compactLines: [`#${i + 1} 123`],
    priority: i === 11 ? 5000 : 100 - i,
    accentColor: i === 11 ? '#ff3b5c' : '#38bdf8',
    isConflict: i === 11,
    fullWidth: 150,
    fullHeight: 46,
    compactWidth: 64,
    compactHeight: 19,
  }));

  const res = computeNonOverlappingLabelPlacements(candidates, 800, 600, { marginPx: 8, maxFullLabels: 6 });
  assert.ok(res.placed.length >= 6);
  // Highest-priority conflict label must always be placed in full mode
  const conflictLabel = res.placed.find((p) => p.key === 'r11');
  assert.ok(conflictLabel && conflictLabel.mode === 'full');

  // Verify zero pairwise overlap among all placed rects
  for (let i = 0; i < res.placed.length; i++) {
    const a = res.placed[i].rect;
    assert.ok(a.x >= 8 && a.y >= 8 && a.x + a.w <= 792 && a.y + a.h <= 592, 'Label must stay inside viewport');
    for (let j = i + 1; j < res.placed.length; j++) {
      const b = res.placed[j].rect;
      const disjoint =
        a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.equal(disjoint, true, `Labels ${res.placed[i].key} and ${res.placed[j].key} overlapped`);
    }
  }
});

test('computeSolvedVsRawMetrics detects divergence between baked yDm and bridgeSolver output', () => {
  // Baked yDm dips down from 451 -> 445 -> 451, while solved profile stays flat around 450.5
  const road = mkRoad(
    1497361549,
    [
      { x: 0, z: 0, y: 451.0 },
      { x: 10, z: 0, y: 445.0 },
      { x: 20, z: 0, y: 451.0 },
    ],
    {
      roadClass: 5,
      widthM: 3,
      bridge: true,
      layer: 1,
      hasExplicitY: true,
      solvedPolylines: [
        [
          { x: 0, z: 0, y: 450.5 },
          { x: 10, z: 0, y: 450.5 },
          { x: 20, z: 0, y: 450.5 },
        ],
      ],
    }
  );
  const solved = computeSolvedVsRawMetrics(road, () => 444);
  assert.ok(solved);
  assert.equal(solved.hasSolved, true);
  assert.equal(solved.hasDivergence, true);
  assert.ok(Math.abs(solved.maxSignedDiffVsRawM - 5.5) < 1e-6);
  assert.equal(solved.solvedMaxSlopePct, 0);

  const metrics = computeDiagnosticRoadMetrics(road, () => 444);
  const ov = formatRoadOverlayLines('#2', road, metrics, [], undefined, solved);
  assert.ok(ov.lines[1].includes('sol:450.5→450.5'));
  assert.ok(ov.lines[1].includes('raw:60%'));
  assert.ok(ov.lines[1].includes('Δ+5.5'));

  const dump = formatRoadFullDumpLine('#2', road, metrics, [], [], solved);
  assert.ok(dump.includes('solY=450.5..450.5'));
  assert.ok(dump.includes('slSol=0.0%'));
  assert.ok(dump.includes('Δraw=+5.5m'));
  assert.ok(dump.includes('solTer=+6.5/+6.5'));
  assert.ok(dump.includes('@Δ=(10,0)'));
  assert.ok(dump.includes('solPts='));
  assert.deepEqual(solved.worstDiffPos, { x: 10, z: 0 });

  // Verify steep-segment telemetry distinguishes solver slope vs raw terrain slope
  const steepRoad = mkRoad(777, [{ x: 0, z: 0, y: 100 }, { x: 10, z: 0, y: 100 }], {
    solvedPolylines: [[{ x: 0, z: 0, y: 100 }, { x: 10, z: 0, y: 105 }]],
  });
  const steepMetrics = computeDiagnosticRoadMetrics(steepRoad, (x) => (x < 5 ? 100 : 120));
  const steepSolved = computeSolvedVsRawMetrics(steepRoad, (x) => (x < 5 ? 100 : 120));
  assert.ok(steepSolved && steepSolved.worstSlopePos && steepSolved.worstSlopeTerrainPct !== null);
  assert.equal(steepSolved.worstSlopePos.x, 5);
  assert.ok(Math.abs(steepSolved.worstSlopeTerrainPct - 200) < 1e-6);
  const steepDump = formatRoadFullDumpLine('#9', steepRoad, steepMetrics, [], [], steepSolved);
  assert.ok(steepDump.includes('@sl=(5,0,terSl=200%)'));

  // Verify compact bridge group summary formatting
  const bgLine = formatBridgeGroupSummaryLine({
    groupKey: 'bg_test',
    osmIds: [100, 101],
    layer: 1,
    minClearanceM: 2.6,
    maxRampSlopePct: 12,
    hasObstacle: true,
    relaxedSlope: true,
    relaxedClearance: false,
    extendedChain: true,
    underpassDepressM: 0,
    impossible: true,
    impossibleCause: 'acceso corto',
    chainSides: [
      { side: 0, startX: 0, startZ: 0, lengthM: 120, segmentsCrossed: 1, junctionsCrossed: 0, stopReason: 'sin_conexion', stopDetail: '' },
    ],
    spanM: 27.2,
    bboxMinX: 10,
    bboxMaxX: 90,
    bboxMinZ: -20,
    bboxMaxZ: 30,
  });
  assert.ok(bgLine.includes('BG ids=[100,101] L1 span=27.2m clr=2.6m rSl=12.0% obs=1 IMP(acceso corto)'));
  assert.ok(bgLine.includes('flags=[relSl,ext]'));
  assert.ok(bgLine.includes('chains=[120m/sin_conexion]'));
  assert.ok(bgLine.includes('bbox=[10,-20..90,30]'));
});

test('worldXZToLatLng and buildGoogleMapsSatelliteUrl produce exact satellite link matching aburraRouting sign conventions', () => {
  const origin = { lat: 6.2442, lng: -75.5812 };
  const center = worldXZToLatLng(0, 0, origin);
  assert.ok(Math.abs(center.lat - origin.lat) < 1e-9);
  assert.ok(Math.abs(center.lng - origin.lng) < 1e-9);

  // Negative Z is north (+lat), positive X is east (+lng)
  const northEast = worldXZToLatLng(1000, -1000, origin);
  assert.ok(northEast.lat > origin.lat);
  assert.ok(northEast.lng > origin.lng);
  assert.ok(Math.abs((northEast.lat - origin.lat) * 110574 - 1000) < 1e-4);

  const back = latLngToWorldXZ(northEast.lat, northEast.lng, origin);
  assert.ok(Math.abs(back.x - 1000) < 1e-4);
  assert.ok(Math.abs(back.z - -1000) < 1e-4);

  const zoom = computeSatelliteZoomForSpanM(280, origin.lat);
  assert.ok(zoom >= 17 && zoom <= 19, `Expected zoom 17..19 for 280m tile span, got ${zoom}`);

  const url = buildGoogleMapsSatelliteUrl(northEast.lat, northEast.lng, zoom);
  assert.equal(
    url,
    `https://www.google.com/maps/@${northEast.lat.toFixed(6)},${northEast.lng.toFixed(6)},${zoom}z/data=!3m1!1e3`
  );
});

