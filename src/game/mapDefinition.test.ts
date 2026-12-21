import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveMap,
  setActiveMap,
  subscribe,
  METERS_PER_DEG_LAT,
} from './activeMap';
import {
  CALDAS_BOUNDS_XZ,
  CALDAS_BUILDINGS,
  CALDAS_CENTER,
  CALDAS_GLORIETA,
  CALDAS_KIOSCO_XZ,
  CALDAS_MAP,
  CALDAS_OFFLINE_PLACES,
  CALDAS_POIS,
  CALDAS_ROAD_NODES,
  CALDAS_ROAD_SEGMENTS,
  CALDAS_SIGNALIZED_NODES,
  CALDAS_STATIC_COLLIDERS,
  CALDAS_URBAN_BOUNDS,
  findNearestRoadNodeXZ,
  findShortestRoadPath,
  getRoadNodeById,
  getRoadSegmentBetween,
  getSectorName,
  groundHeightAtXZ,
  isInsideUrbanBoundsXZ,
  latToZ,
  lngToX,
  queryStaticCollidersNear,
  terrainVisualHeightAtXZ,
  xToLng,
  zToLat,
} from './geo';
import type { MapDefinition } from './mapDefinition';
import { StaticColliderIndex } from './staticColliderIndex';
import type { BuildingFootprint, RoadNode, RoadSegment, StaticCollider } from './types';

test('CALDAS_MAP exposes the exact same data and aliases as legacy CALDAS_* constants', () => {
  assert.equal(getActiveMap(), CALDAS_MAP);
  assert.equal(CALDAS_MAP.id, 'caldas');
  assert.equal(CALDAS_MAP.displayName, 'Caldas clásico');
  assert.equal(CALDAS_MAP.streaming, false);

  assert.deepEqual(CALDAS_MAP.origin, CALDAS_CENTER);
  assert.deepEqual(CALDAS_MAP.boundsXZ, CALDAS_BOUNDS_XZ);
  assert.deepEqual(CALDAS_MAP.urbanBounds, CALDAS_URBAN_BOUNDS);
  assert.deepEqual(CALDAS_MAP.kioscoXZ, CALDAS_KIOSCO_XZ);
  assert.deepEqual(CALDAS_MAP.glorieta, CALDAS_GLORIETA);

  assert.equal(CALDAS_MAP.roads.nodes, CALDAS_ROAD_NODES);
  assert.equal(CALDAS_MAP.roads.segments, CALDAS_ROAD_SEGMENTS);
  assert.equal(CALDAS_MAP.roads.signalizedNodes, CALDAS_SIGNALIZED_NODES);
  assert.equal(CALDAS_MAP.buildings, CALDAS_BUILDINGS);
  assert.equal(CALDAS_MAP.places, CALDAS_OFFLINE_PLACES);
  assert.equal(CALDAS_MAP.pois, CALDAS_POIS);
  assert.equal(CALDAS_MAP.colliders.size, CALDAS_STATIC_COLLIDERS.length);
  assert.equal(CALDAS_MAP.colliders.cellSize, 32);

  // Spawn matches Parque Principal north edge (2.5, -24.5) facing -PI/2
  assert.ok(Math.abs(lngToX(CALDAS_MAP.spawn.lng) - 2.5) < 1e-6);
  assert.ok(Math.abs(latToZ(CALDAS_MAP.spawn.lat) - -24.5) < 1e-6);
  assert.equal(CALDAS_MAP.spawn.headingRad, -Math.PI / 2);
});

test('CALDAS_MAP query methods match legacy geo helpers identically', () => {
  const sampleCoords: Array<[number, number]> = [
    [0, 0],
    [-120, 229],
    [240, 50],
    [-380, -320],
    [355, 295],
  ];

  for (const [x, z] of sampleCoords) {
    assert.equal(CALDAS_MAP.heightAt(x, z), groundHeightAtXZ(x, z));
    assert.equal(CALDAS_MAP.visualHeightAt(x, z), terrainVisualHeightAtXZ(x, z));
    assert.equal(CALDAS_MAP.sectorNameAt(x, z), getSectorName(zToLat(z), xToLng(x)));
    assert.equal(CALDAS_MAP.isInsidePlayableArea(x, z), isInsideUrbanBoundsXZ(x, z));
    assert.equal(CALDAS_MAP.roads.nearestNode(x, z).id, findNearestRoadNodeXZ(x, z).id);
  }

  const node = CALDAS_ROAD_NODES[0];
  assert.equal(CALDAS_MAP.roads.getNodeById(node.id), getRoadNodeById(node.id));
  const seg = CALDAS_ROAD_SEGMENTS[0];
  assert.equal(CALDAS_MAP.roads.getSegmentBetween(seg.aId, seg.bId), getRoadSegmentBetween(seg.aId, seg.bId));

  const a = { lat: zToLat(-30), lng: xToLng(-20) };
  const b = { lat: zToLat(120), lng: xToLng(140) };
  assert.deepEqual(CALDAS_MAP.roads.shortestPath(a, b), findShortestRoadPath(a, b));

  // Spatial queries return non-empty local subsets without duplicating items
  const segOut: RoadSegment[] = [];
  CALDAS_MAP.roads.querySegmentsNear(0, 0, 120, segOut);
  assert.ok(segOut.length > 0 && segOut.length < CALDAS_ROAD_SEGMENTS.length);
  assert.equal(new Set(segOut.map((s) => s.id)).size, segOut.length);

  const nodeOut: RoadNode[] = [];
  CALDAS_MAP.roads.queryNodesNear(0, 0, 120, nodeOut);
  assert.ok(nodeOut.length > 0 && nodeOut.length < CALDAS_ROAD_NODES.length);
  assert.equal(new Set(nodeOut.map((n) => n.id)).size, nodeOut.length);

  const bldgOut: BuildingFootprint[] = [];
  CALDAS_MAP.queryBuildingsNear(0, 0, 90, bldgOut);
  assert.ok(bldgOut.length > 0 && bldgOut.length < CALDAS_BUILDINGS.length);
  assert.equal(new Set(bldgOut.map((b) => b.id)).size, bldgOut.length);

  const colOut: StaticCollider[] = [];
  CALDAS_MAP.colliders.queryNear(0, 0, 40, colOut);
  assert.ok(colOut.length > 0);
  const viaWrapper = queryStaticCollidersNear(0, 0, 40);
  assert.deepEqual(
    viaWrapper.map((c) => c.id).sort(),
    colOut.map((c) => c.id).sort()
  );
});

test('StaticColliderIndex supports insertTile, idempotent replace, removeTile, and reused out[] queryNear', () => {
  const index = new StaticColliderIndex(32);
  assert.equal(index.cellSize, 32);
  assert.equal(index.size, 0);
  assert.equal(index.tileCount, 0);

  const tileA: StaticCollider[] = [
    // Large box spanning multiple 32m cells to verify deduplication
    { kind: 'box', id: 'a-big', x: 32, z: 32, halfW: 28, halfD: 28, height: 10 },
    { kind: 'circle', id: 'a-circ', x: -10, z: 5, radius: 4, height: 3 },
  ];
  const tileB: StaticCollider[] = [
    { kind: 'circle', id: 'b-far', x: 500, z: -500, radius: 8, height: 12 },
    {
      kind: 'poly',
      id: 'b-poly',
      x: 40,
      z: 35,
      radius: 12,
      pts: [
        [32, 27],
        [48, 27],
        [48, 43],
        [32, 43],
      ],
      height: 15,
    },
  ];

  index.insertTile('0_0', tileA);
  index.insertTile('1_0', tileB);
  assert.equal(index.size, 4);
  assert.equal(index.tileCount, 2);
  assert.equal(index.hasTile('0_0'), true);
  assert.equal(index.hasTile('1_0'), true);

  // Reused output array returns exact same reference and clears stale items
  const out: StaticCollider[] = [];
  const res1 = index.queryNear(32, 32, 20, out);
  assert.equal(res1, out);
  assert.deepEqual(
    out.map((c) => c.id).sort(),
    ['a-big', 'b-poly']
  );

  // Single-cell query
  const resSingle = index.queryNear(-10, 5, 2, out);
  assert.equal(resSingle, out);
  assert.deepEqual(
    out.map((c) => c.id),
    ['a-circ']
  );

  // Far query hits tile B circle only
  index.queryNear(500, -500, 10, out);
  assert.deepEqual(
    out.map((c) => c.id),
    ['b-far']
  );

  // Empty area clears previous contents of out[]
  index.queryNear(-1200, -1200, 10, out);
  assert.equal(out.length, 0);

  // Idempotent replace of tile 0_0 removes old entries
  index.insertTile('0_0', [{ kind: 'circle', id: 'a-replaced', x: 100, z: 100, radius: 5 }]);
  assert.equal(index.size, 3);
  index.queryNear(32, 32, 20, out);
  assert.deepEqual(
    out.map((c) => c.id),
    ['b-poly']
  );
  index.queryNear(100, 100, 6, out);
  assert.deepEqual(
    out.map((c) => c.id),
    ['a-replaced']
  );

  // removeTile cleans up completely
  assert.equal(index.removeTile('0_0'), true);
  assert.equal(index.removeTile('0_0'), false);
  assert.equal(index.size, 2);
  assert.equal(index.tileCount, 1);
  index.queryNear(100, 100, 6, out);
  assert.equal(out.length, 0);

  assert.equal(index.removeTile('1_0'), true);
  assert.equal(index.size, 0);
  assert.equal(index.tileCount, 0);
});

test('setActiveMap updates origin projections, notifies subscribers, and restores CALDAS_MAP cleanly', () => {
  const events: string[] = [];
  const unsubscribe = subscribe((map) => events.push(map.id));

  const aburraOrigin = { lat: 6.2175, lng: -75.59 };
  const aburraMetersPerDegLng = 111320 * Math.cos((aburraOrigin.lat * Math.PI) / 180);
  const altColliders = new StaticColliderIndex(32);
  altColliders.insertTile('t0', [{ kind: 'circle', id: 'alt-col', x: 0, z: 0, radius: 3 }]);

  const dummyNode: RoadNode = {
    id: 'alt-node-0',
    lat: aburraOrigin.lat,
    lng: aburraOrigin.lng,
    neighbors: [],
    roadName: 'Av. Las Vegas',
  };

  const fakeMap: MapDefinition = {
    id: 'test-aburra',
    displayName: 'Test Aburrá',
    origin: aburraOrigin,
    boundsXZ: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    urbanBounds: { north: 6.22, south: 6.21, west: -75.6, east: -75.58 },
    spawn: { lat: aburraOrigin.lat, lng: aburraOrigin.lng, headingRad: 0 },
    heightAt: () => 123,
    visualHeightAt: () => 120,
    roads: {
      nodes: [dummyNode],
      segments: [],
      signalizedNodes: [],
      nearestNode: () => dummyNode,
      shortestPath: (a, b) => [a, b],
      getNodeById: (id) => (id === dummyNode.id ? dummyNode : undefined),
      getSegmentBetween: () => undefined,
      querySegmentsNear: (_x, _z, _r, out) => {
        out.length = 0;
        return out;
      },
      queryNodesNear: (_x, _z, _r, out) => {
        out.length = 0;
        out.push(dummyNode);
        return out;
      },
    },
    buildings: [],
    colliders: altColliders,
    places: [],
    pois: [],
    sectorNameAt: () => 'Test Sector',
    isInsidePlayableArea: () => true,
    streaming: true,
    queryBuildingsNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
  };

  try {
    setActiveMap(fakeMap);
    assert.equal(getActiveMap().id, 'test-aburra');
    assert.equal(lngToX(aburraOrigin.lng), 0);
    assert.ok(latToZ(aburraOrigin.lat) === 0);
    assert.ok(Math.abs(lngToX(aburraOrigin.lng + 0.01) - 0.01 * aburraMetersPerDegLng) < 1e-6);
    assert.ok(Math.abs(latToZ(aburraOrigin.lat + 0.01) - -0.01 * METERS_PER_DEG_LAT) < 1e-6);
    assert.equal(groundHeightAtXZ(0, 0), 123);
    assert.equal(terrainVisualHeightAtXZ(0, 0), 120);
    assert.equal(getSectorName(aburraOrigin.lat, aburraOrigin.lng), 'Test Sector');
    assert.deepEqual(
      queryStaticCollidersNear(0, 0, 10).map((c) => c.id),
      ['alt-col']
    );
    assert.deepEqual(events, ['test-aburra']);
  } finally {
    setActiveMap(CALDAS_MAP);
    unsubscribe();
  }

  assert.equal(getActiveMap(), CALDAS_MAP);
  assert.equal(lngToX(CALDAS_CENTER.lng), 0);
  assert.ok(latToZ(CALDAS_CENTER.lat) === 0);
  assert.equal(groundHeightAtXZ(0, 0), 0);
  assert.deepEqual(events, ['test-aburra', 'caldas']);
});
