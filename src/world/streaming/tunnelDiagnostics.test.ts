import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTileTunnelDiagnostics,
  classifyTunnelRoadTag,
  formatSecondaryTunnelChainDumpLine,
  formatTrenchWallDumpLine,
  formatTunnelChainDumpLine,
  formatTunnelPortalDumpLine,
  isTunnelOrDepressedRoad,
  mergeTileTunnelDiagnostics,
  unpackTunnelChainPoints,
} from './tunnelDiagnostics';
import type { SolveTileTunnelsResult } from './experimental/tuneles';
import type { RetainingWallPolyline } from './geometry/common';

test('isTunnelOrDepressedRoad strictly excludes surface roads and includes tunnels, layer<0, and depressed roads', () => {
  const depressed = new Set([42001]);

  assert.equal(isTunnelOrDepressedRoad({ osmId: 100, tunnel: false, layer: 0 }, depressed), false);
  assert.equal(isTunnelOrDepressedRoad({ osmId: 101, tunnel: false, layer: 1 }, depressed), false);
  assert.equal(isTunnelOrDepressedRoad({ osmId: 102 }, depressed), false);

  assert.equal(isTunnelOrDepressedRoad({ osmId: 200, tunnel: true, layer: 0 }, depressed), true);
  assert.equal(isTunnelOrDepressedRoad({ osmId: 201, tunnel: false, layer: -1 }, depressed), true);
  assert.equal(isTunnelOrDepressedRoad({ osmId: 42001, tunnel: false, layer: 0 }, depressed), true);

  assert.equal(classifyTunnelRoadTag({ osmId: 200, tunnel: true, roadClass: 1 }, depressed), 'TUNEL-VEH');
  assert.equal(classifyTunnelRoadTag({ osmId: 202, tunnel: true, roadClass: 4 }, depressed), 'TUNEL-RMP');
  assert.equal(classifyTunnelRoadTag({ osmId: 203, tunnel: true, roadClass: 5 }, depressed), 'TUNEL-PED');
  assert.equal(classifyTunnelRoadTag({ osmId: 42001, tunnel: false, layer: 0 }, depressed), 'DEPRIMIDO');
  assert.equal(classifyTunnelRoadTag({ osmId: 201, tunnel: false, layer: -1 }, depressed), 'CAPA<0');
});

test('buildTileTunnelDiagnostics returns null when tile has no tunnel, depressed, or trench-wall data', () => {
  const res = buildTileTunnelDiagnostics({
    tileKey: '10_10',
    tileCenterX: 0,
    tileCenterZ: 0,
    expTunnels: {
      profilesTouchingTile: [],
      portalsInTile: [],
      rampOrParkingChains: [],
      pedestrianChains: [],
    },
    expTunnelGeom: null,
    depressedOsmIds: [],
    wallPolylines: [
      {
        kind: 'cut',
        closed: false,
        xs: new Float32Array([0, 10]),
        zs: new Float32Array([0, 0]),
        nxs: new Float32Array([0, 0]),
        nzs: new Float32Array([1, 1]),
        yTops: new Float32Array([102, 102]),
        yBots: new Float32Array([100, 100]),
        lengthM: 10,
        sourceRoadOsmIds: [999],
        isTrench: false,
      },
    ],
  });

  assert.equal(res, null);
});

test('buildTileTunnelDiagnostics serializes chains, portals, secondary chains, and world-space trench walls', () => {
  const expTunnels: SolveTileTunnelsResult = {
    profilesTouchingTile: [
      {
        chainId: 'tc_main_1',
        category: 'vehicular_tunnel',
        points: [
          { x: 100, z: 200, s: 0, y: 150, terrainY: 150, clearanceM: 0, isPortal: true },
          { x: 100, z: 250, s: 50, y: 146, terrainY: 154, clearanceM: 8, isPortal: false },
          { x: 100, z: 300, s: 100, y: 150, terrainY: 150, clearanceM: 0, isPortal: true },
        ],
        minClearanceM: 8,
        maxGrade: 0.08,
        meetsClearance: true,
        portalYs: { p_north: 150, p_south: 150 },
        warnings: [],
      },
    ],
    portalsInTile: [
      {
        id: 'p_north',
        chainId: 'tc_main_1',
        x: 100,
        z: 200,
        dirX: 0,
        dirZ: 1,
        rightX: -1,
        rightZ: 0,
        widthM: 8.5,
        outerSegmentId: 'seg_ext_1',
        outerKind: 'open_depressed',
      },
    ],
    rampOrParkingChains: [
      {
        id: 'tc_ramp_1',
        category: 'ramp_or_parking_tunnel',
        segments: [
          {
            id: 'r1',
            osmId: 777,
            roadClass: 4,
            widthM: 4.5,
            oneway: 1,
            bridge: false,
            tunnel: true,
            layer: -1,
            category: 'ramp_or_parking_tunnel',
            xs: new Float64Array([110, 125]),
            zs: new Float64Array([210, 225]),
            startX: 110,
            startZ: 210,
            endX: 125,
            endZ: 225,
            lengthM: 21.21,
          },
        ],
        orderedSegments: [],
        totalLengthM: 21.21,
        maxWidthM: 4.5,
        minLayer: -1,
        isClosedLoop: false,
      },
    ],
    pedestrianChains: [],
  };
  expTunnels.rampOrParkingChains[0].orderedSegments = [
    { segment: expTunnels.rampOrParkingChains[0].segments[0], forward: true },
  ];

  const trenchWall: RetainingWallPolyline = {
    kind: 'cut',
    closed: false,
    xs: new Float32Array([10, 20]),
    zs: new Float32Array([30, 40]),
    nxs: new Float32Array([1, 1]),
    nzs: new Float32Array([0, 0]),
    yTops: new Float32Array([155, 156]),
    yBots: new Float32Array([148, 149]),
    lengthM: 14.14,
    sourceRoadOsmIds: [42001],
    isTrench: true,
  };

  const diag = buildTileTunnelDiagnostics({
    tileKey: '20_22',
    tileCenterX: 100,
    tileCenterZ: 200,
    expTunnels,
    expTunnelGeom: {
      portalAndShellGeometry: null,
      floorGeometry: null,
      floorQuads: new Float32Array(24),
    },
    depressedOsmIds: [42001],
    wallPolylines: [trenchWall],
  });

  assert.ok(diag);
  assert.equal(diag.floorQuadCount, 2);
  assert.deepEqual(diag.depressedOsmIds, [42001]);
  assert.equal(diag.chains.length, 1);
  assert.equal(unpackTunnelChainPoints(diag.chains[0]).length, 3);
  assert.equal(diag.portals[0].solvedY, 150);
  assert.equal(diag.portals[0].outerKind, 'open_depressed');
  assert.equal(diag.trenchWalls.length, 1);
  // Local (10,30) shifted by tileCenter (100,200) -> world (110,230)
  assert.equal(diag.trenchWalls[0].packedVerts[0], 110);
  assert.equal(diag.trenchWalls[0].packedVerts[1], 230);
  assert.equal(diag.trenchWalls[0].maxHeightM, 7);

  const chainLine = formatTunnelChainDumpLine(diag.chains[0]);
  assert.match(chainLine, /tc_main_1/);
  assert.match(chainLine, /clr=8\.0\.\.8\.0m/);
  assert.match(chainLine, /maxGrd=8\.0%/);
  assert.match(chainLine, /ok=SI/);

  const portalLine = formatTunnelPortalDumpLine('P1', diag.portals[0]);
  assert.match(portalLine, /outer=open_depressed\(seg_ext_1\)/);
  assert.match(portalLine, /y=150\.00/);

  const secLine = formatSecondaryTunnelChainDumpLine(diag.secondaryChains[0]);
  assert.match(secLine, /osm=\[777\]/);

  const wallLine = formatTrenchWallDumpLine(diag.trenchWalls[0], 0);
  assert.match(wallLine, /TW1 kind=cut/);
  assert.match(wallLine, /h=7\.0\.\.7\.0m/);
});

test('mergeTileTunnelDiagnostics deduplicates chains, portals, and trench walls across adjacent tiles', () => {
  const mkTile = (tileKey: string, floorQuadCount: number) =>
    buildTileTunnelDiagnostics({
      tileKey,
      tileCenterX: 0,
      tileCenterZ: 0,
      expTunnels: {
        profilesTouchingTile: [
          {
            chainId: 'shared_chain',
            category: 'vehicular_tunnel',
            points: [
              { x: 0, z: 0, s: 0, y: 100, terrainY: 100, clearanceM: 0, isPortal: true },
              { x: 0, z: 50, s: 50, y: 95, terrainY: 104, clearanceM: 9, isPortal: false },
            ],
            minClearanceM: 9,
            maxGrade: 0.1,
            meetsClearance: true,
            portalYs: { p1: 100 },
            warnings: [],
          },
        ],
        portalsInTile: [
          {
            id: 'p1',
            chainId: 'shared_chain',
            x: 0,
            z: 0,
            dirX: 0,
            dirZ: 1,
            rightX: -1,
            rightZ: 0,
            widthM: 7.5,
            outerKind: 'surface_road',
          },
        ],
        rampOrParkingChains: [],
        pedestrianChains: [],
      },
      expTunnelGeom: {
        portalAndShellGeometry: null,
        floorGeometry: null,
        floorQuads: new Float32Array(floorQuadCount * 12),
      },
      depressedOsmIds: [501],
      wallPolylines: [
        {
          kind: 'cut',
          closed: false,
          xs: new Float32Array([5, 15]),
          zs: new Float32Array([5, 15]),
          nxs: new Float32Array([1, 1]),
          nzs: new Float32Array([0, 0]),
          yTops: new Float32Array([105, 106]),
          yBots: new Float32Array([99, 100]),
          lengthM: 14.14,
          sourceRoadOsmIds: [501],
          isTrench: true,
        },
      ],
    })!;

  const merged = mergeTileTunnelDiagnostics([mkTile('10_10', 3), mkTile('10_11', 4)], {
    minX: -100,
    maxX: 100,
    minZ: -100,
    maxZ: 100,
  });

  assert.equal(merged.chains.length, 1);
  assert.equal(merged.portals.length, 1);
  assert.equal(merged.trenchWalls.length, 1);
  assert.equal(merged.totalFloorQuads, 7);
  assert.equal(merged.depressedOsmIds.has(501), true);
  assert.deepEqual(merged.sourceTileKeys, ['10_10', '10_11']);
});

test('mergeTileTunnelDiagnostics deduplicates overlapping chains with different chainIds sharing category and OSM IDs', () => {
  const mk = (tileKey: string, chainId: string, withPortal: boolean) =>
    buildTileTunnelDiagnostics({
      tileKey,
      tileCenterX: 0,
      tileCenterZ: 0,
      expTunnels: {
        profilesTouchingTile: [
          {
            chainId,
            category: 'vehicular_tunnel',
            points: [
              { x: 10, z: 10, s: 0, y: 721.91, terrainY: 723, clearanceM: 1.09, isPortal: withPortal },
              { x: 100, z: 100, s: 127, y: 721.91, terrainY: 760, clearanceM: 38.09, isPortal: false },
            ],
            minClearanceM: 1.09,
            maxGrade: 0,
            meetsClearance: true,
            portalYs: withPortal ? { p_east: 721.91 } : {},
            warnings: [],
          },
        ],
        portalsInTile: withPortal
          ? [
              {
                id: 'p_east',
                chainId,
                x: 10,
                z: 10,
                dirX: 0.707,
                dirZ: 0.707,
                rightX: -0.707,
                rightZ: 0.707,
                widthM: 8.4,
                outerKind: 'open_depressed',
              },
            ]
          : [],
        rampOrParkingChains: [],
        pedestrianChains: [],
      },
      expTunnelGeom: null,
      depressedOsmIds: [],
      wallPolylines: [],
    })!;

  const merged = mergeTileTunnelDiagnostics([
    mk('5_17', 'tun:vehicular_tunnel:b:42785427:10954', false),
    mk('5_18', 'tun:vehicular_tunnel:a:42785427:9518', true),
  ]);
  assert.equal(merged.chains.length, 1);
  assert.equal(Object.keys(merged.chains[0].portalYs).length, 1);
});

