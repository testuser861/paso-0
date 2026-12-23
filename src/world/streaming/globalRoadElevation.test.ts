import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getOrBuildGlobalRoadElevation,
  sampleGlobalRoadElevationY,
  sampleGlobalSmoothBorderY,
  solveGlobalRoadElevations,
} from './globalRoadElevation';
import {
  lowerTerrainUnderHybridSurface,
  simplifyHybridRenderRoads,
} from './hybridRoadPipeline';
import type { DecodedGraphBin, RenderRoad } from './types';

function buildGraphFromEdges(
  nodes: Array<{ x: number; z: number; y: number }>,
  edges: Array<{ u: number; v: number; roadClass: number; bidirectional?: boolean }>
): DecodedGraphBin {
  const n = nodes.length;
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = nodes[i].x;
    z[i] = nodes[i].z;
    y[i] = nodes[i].y;
  }

  const adj: Array<Array<{ to: number; rc: number }>> = Array.from({ length: n }, () => []);
  for (const e of edges) {
    adj[e.u].push({ to: e.v, rc: e.roadClass });
    if (e.bidirectional !== false) {
      adj[e.v].push({ to: e.u, rc: e.roadClass });
    }
  }

  const offsets = new Int32Array(n + 1);
  let total = 0;
  for (let i = 0; i < n; i++) {
    offsets[i] = total;
    total += adj[i].length;
  }
  offsets[n] = total;

  const neighbors = new Int32Array(total);
  const roadClass = new Uint8Array(total);
  let p = 0;
  for (let i = 0; i < n; i++) {
    for (const a of adj[i]) {
      neighbors[p] = a.to;
      roadClass[p] = a.rc;
      p++;
    }
  }

  return {
    nodeCount: n,
    edgeCount: total,
    x,
    z,
    y,
    offsets,
    neighbors,
    roadClass,
    oneway: new Uint8Array(total),
    nameIdx: new Int32Array(total).fill(-1),
    names: [],
  };
}

test('solveGlobalRoadElevations is deterministic and caches by graph instance', () => {
  const nodes = [
    { x: 0, z: 0, y: 1500 },
    { x: 20, z: 0, y: 1501 },
    { x: 40, z: 0, y: 1502 },
    { x: 60, z: 0, y: 1503 },
  ];
  const edges = [
    { u: 0, v: 1, roadClass: 2 },
    { u: 1, v: 2, roadClass: 2 },
    { u: 2, v: 3, roadClass: 2 },
  ];
  const graph = buildGraphFromEdges(nodes, edges);
  const a = solveGlobalRoadElevations(graph, 1300);
  const b = solveGlobalRoadElevations(graph, 1300);
  assert.deepEqual(Array.from(a.nodeY), Array.from(b.nodeY));
  assert.equal(a.smoothYMap.size, b.smoothYMap.size);

  const cached1 = getOrBuildGlobalRoadElevation(graph, 1300);
  const cached2 = getOrBuildGlobalRoadElevation(graph, 1300);
  assert.equal(cached1, cached2);
});

test('solveGlobalRoadElevations suppresses DSM roof/tree upward spikes', () => {
  // Flat road at 1500 m (200 m above base) with one sharp 12 m upward spike (roof/tree)
  const nodes = Array.from({ length: 9 }, (_, i) => ({
    x: i * 12,
    z: 0,
    y: i === 4 ? 1512 : 1500,
  }));
  const edges = Array.from({ length: 8 }, (_, i) => ({
    u: i,
    v: i + 1,
    roadClass: 1,
  }));
  const graph = buildGraphFromEdges(nodes, edges);
  const field = solveGlobalRoadElevations(graph, 1300);
  assert.ok(field.stats.roofSpikesSuppressed >= 1);
  // Spike node should be brought down close to ground (~200 m), far below raw 212 m
  assert.ok(field.nodeY[4] < 202.0, `expected spike suppressed < 202, got ${field.nodeY[4]}`);
  assert.ok(field.nodeY[4] >= 199.5, `expected spike near ground >= 199.5, got ${field.nodeY[4]}`);
});

test('solveGlobalRoadElevations enforces <= 25% global grade and tighter arterial caps', () => {
  // Steep 50% ramp across 5 nodes, tested for both local (class 3) and arterial (class 1)
  const nodes = Array.from({ length: 6 }, (_, i) => ({
    x: i * 10,
    z: 0,
    y: 1400 + i * 5,
  }));
  const arterialGraph = buildGraphFromEdges(
    nodes,
    Array.from({ length: 5 }, (_, i) => ({ u: i, v: i + 1, roadClass: 1 }))
  );
  const arterialField = solveGlobalRoadElevations(arterialGraph, 1300);
  for (let i = 0; i < 5; i++) {
    const slope = Math.abs(arterialField.nodeY[i + 1] - arterialField.nodeY[i]) / 10;
    assert.ok(slope <= 0.08 + 1e-4, `arterial slope ${slope} exceeded 8%`);
  }

  const localGraph = buildGraphFromEdges(
    nodes,
    Array.from({ length: 5 }, (_, i) => ({ u: i, v: i + 1, roadClass: 4 }))
  );
  const localField = solveGlobalRoadElevations(localGraph, 1300);
  for (let i = 0; i < 5; i++) {
    const slope = Math.abs(localField.nodeY[i + 1] - localField.nodeY[i]) / 10;
    assert.ok(slope <= 0.25 + 1e-4, `local slope ${slope} exceeded 25%`);
  }
});

test('solveGlobalRoadElevations harmonizes parallel arterial carriageways', () => {
  const nodes = [
    // Carriageway A (z = 0, height = 200)
    { x: 0, z: 0, y: 1500 },
    { x: 20, z: 0, y: 1500 },
    { x: 40, z: 0, y: 1500 },
    { x: 60, z: 0, y: 1500 },
    // Carriageway B (z = 8, height = 203)
    { x: 0, z: 8, y: 1503 },
    { x: 20, z: 8, y: 1503 },
    { x: 40, z: 8, y: 1503 },
    { x: 60, z: 8, y: 1503 },
  ];
  const edges = [
    { u: 0, v: 1, roadClass: 1 },
    { u: 1, v: 2, roadClass: 1 },
    { u: 2, v: 3, roadClass: 1 },
    { u: 4, v: 5, roadClass: 1 },
    { u: 5, v: 6, roadClass: 1 },
    { u: 6, v: 7, roadClass: 1 },
  ];
  const graph = buildGraphFromEdges(nodes, edges);
  const field = solveGlobalRoadElevations(graph, 1300);
  assert.ok(field.stats.corridorPairsLinked > 0);
  // Gap between parallel carriageways shrinks significantly from raw 3.0 m
  const midDiff = Math.abs(field.nodeY[5] - field.nodeY[1]);
  assert.ok(midDiff < 2.2, `expected parallel carriageways harmonized, diff=${midDiff}`);
});

test('world-coordinate sampling gives identical heights for adjacent tiles at a shared border', () => {
  const nodes = [
    { x: 200, z: 100, y: 1500 },
    { x: 250, z: 100, y: 1504 },
    { x: 300, z: 100, y: 1506 },
  ];
  const edges = [
    { u: 0, v: 1, roadClass: 2 },
    { u: 1, v: 2, roadClass: 2 },
  ];
  const graph = buildGraphFromEdges(nodes, edges);
  const field = solveGlobalRoadElevations(graph, 1300);

  // Tile A centered at x=0 (east border at local +250 -> world 250)
  // Tile B centered at x=500 (west border at local -250 -> world 250)
  const yA = sampleGlobalRoadElevationY(field, 0 + 250, 100, 2);
  const yB = sampleGlobalRoadElevationY(field, 500 + -250, 100, 2);
  assert.notEqual(yA, null);
  assert.equal(yA, yB);

  const sA = sampleGlobalSmoothBorderY(field, 0 + 250, 100);
  const sB = sampleGlobalSmoothBorderY(field, 500 + -250, 100);
  assert.notEqual(sA, null);
  assert.equal(sA, sB);
});

test('simplifyHybridRenderRoads removes short interior dangling spurs and tiny zigzags while preserving borders and bridges', () => {
  const makeRoad = (
    osmId: number,
    ptsDm: number[],
    opts: Partial<RenderRoad> = {}
  ): RenderRoad => ({
    osmId,
    ptsDm,
    widthM: 6,
    roadClass: 3,
    layer: 0,
    bridge: false,
    tunnel: false,
    oneway: 0,
    name: '',
    ...opts,
  });

  const mainRoad = makeRoad(1, [0, 0, 100, 0, 200, 0]);
  const shortSpur = makeRoad(2, [100, 0, 100, 40]); // 4 m dangling spur inside tile
  const borderSpur = makeRoad(3, [2460, 0, 2500, 0]); // 4 m touching east border -> keep
  const bridgeSpur = makeRoad(4, [100, 0, 100, 40], { bridge: true, layer: 1 }); // bridge -> keep
  const zigzagRoad = makeRoad(5, [0, 300, 100, 302, 200, 300]); // 0.2 m lateral dev -> drop middle vertex

  const { roads, stats } = simplifyHybridRenderRoads(
    [mainRoad, shortSpur, borderSpur, bridgeSpur, zigzagRoad],
    500
  );
  assert.equal(stats.spursRemoved, 1);
  // Both mainRoad's redundant collinear midpoint and zigzagRoad's 0.2 m bump are simplified
  assert.equal(stats.zigzagVerticesRemoved, 2);
  const ids = roads.map((r) => r.osmId);
  assert.deepEqual(ids, [1, 3, 4, 5]);
  const simplifiedZigzag = roads.find((r) => r.osmId === 5)!;
  assert.equal(simplifiedZigzag.ptsDm.length, 4);
});

test('lowerTerrainUnderHybridSurface lowers terrain beneath roads without ever raising heights', () => {
  const srcN = 11; // 40 m tile with 4 m spacing
  const tileSizeM = 40;
  const spacingM = 4;
  const raw = new Float32Array(srcN * srcN).fill(10.0);

  // One upward quad spanning x in [-4, 4], z in [-4, 4] at y = 9.0 (terrain pierces it by 1.0 m)
  const positions = new Float32Array([
    -4, 9.0, -4,  -4, 9.0, 4,  4, 9.0, 4,
    -4, 9.0, -4,   4, 9.0, 4,  4, 9.0, -4,
  ]);
  const normals = new Float32Array([
    0, 1, 0,  0, 1, 0,  0, 1, 0,
    0, 1, 0,  0, 1, 0,  0, 1, 0,
  ]);
  const uvs = new Float32Array(12);
  const colors = new Float32Array(18).fill(1);

  const graded = lowerTerrainUnderHybridSurface(raw, srcN, tileSizeM, spacingM, {
    roads: { positions, normals, uvs, colors },
    intersections: null,
    sidewalks: null,
  });

  // Center vertex (r=5, c=5 -> x=0, z=0) must be strictly beneath 9.0 m
  const centerIdx = 5 * srcN + 5;
  assert.ok(graded[centerIdx] < 8.9, `expected center lowered < 8.9, got ${graded[centerIdx]}`);
  // No vertex should ever be raised above raw 10.0 m
  for (let i = 0; i < graded.length; i++) {
    assert.ok(graded[i] <= raw[i] + 1e-6, `vertex ${i} raised to ${graded[i]}`);
  }
  // Far corner stays untouched at raw 10.0 m
  assert.equal(graded[0], 10.0);
});
