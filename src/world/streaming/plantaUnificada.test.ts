import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlantaUnificadaDebugData,
  buildPlantaUnificadaForTile,
  classifyRoadLayer,
  extractSeamIntervalsMm,
  extractSeamVerticesMm,
  toIntMm,
  type PlantaRingMm,
} from './experimental/plantaUnificada';
import type { ComputedJunction } from './roadJunctions';
import type { RenderRoad } from './types';
import { ensureClipperWasmNode } from '../../../tools/red-vial/clipperWasmNode';

before(async () => {
  await ensureClipperWasmNode();
});

function makeRoad(
  osmId: number,
  ptsMeters: Array<[number, number]>,
  opts: Partial<Omit<RenderRoad, 'osmId' | 'ptsDm'>> = {}
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsMeters) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    roadClass: opts.roadClass ?? 2,
    widthM: opts.widthM ?? 6.0,
    oneway: opts.oneway ?? 0,
    name: opts.name ?? `Via ${osmId}`,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? false,
    layer: opts.layer ?? 0,
    ptsDm,
  };
}

function makeTile(ix: number, iz: number, tileSizeM: number, renderRoads: RenderRoad[]) {
  return {
    id: `${ix}_${iz}`,
    ix,
    iz,
    centerX: ix * tileSizeM,
    centerZ: iz * tileSizeM,
    renderRoads,
  };
}

function ringHasSelfIntersection(ring: PlantaRingMm): boolean {
  const a = ring.ptsMm;
  const n = a.length >> 1;
  if (n < 4) return false;
  const segIntersectsProperly = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    cx: number,
    cz: number,
    dx: number,
    dz: number
  ): boolean => {
    const orient = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
      (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
    const o1 = orient(ax, az, bx, bz, cx, cz);
    const o2 = orient(ax, az, bx, bz, dx, dz);
    const o3 = orient(cx, cz, dx, dz, ax, az);
    const o4 = orient(cx, cz, dx, dz, bx, bz);
    return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
  };
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n;
      if (i === 0 && j2 === 0) continue;
      if (
        segIntersectsProperly(
          a[i * 2],
          a[i * 2 + 1],
          a[i2 * 2],
          a[i2 * 2 + 1],
          a[j * 2],
          a[j * 2 + 1],
          a[j2 * 2],
          a[j2 * 2 + 1]
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

describe('plantaUnificada (Paso 4, Parte A)', () => {
  it('bifurcación a 25°: unión en una sola región conexa, sin huecos ni autointersecciones', () => {
    const tileSizeM = 500;
    const rad = (25 * Math.PI) / 180;
    const branchLen = 80;
    const trunk = makeRoad(1, [[-80, 0], [0, 0], [80, 0]], { widthM: 8 });
    const branch = makeRoad(
      2,
      [[0, 0], [branchLen * Math.cos(rad), branchLen * Math.sin(rad)]],
      { widthM: 6 }
    );
    const tile = makeTile(0, 0, tileSizeM, [trunk, branch]);
    const res = buildPlantaUnificadaForTile({ tile, tileSizeM });

    assert.equal(res.layers.length, 1);
    const ground = res.layers[0];
    assert.equal(ground.key, 'suelo');
    assert.equal(ground.kind, 'suelo');
    assert.equal(ground.polygons.length, 1, 'debe producir una sola región conexa');
    assert.equal(ground.polygons[0].holes.length, 0, 'no debe haber huecos internos');
    assert.equal(ringHasSelfIntersection(ground.polygons[0].outer), false);

    const rawArea = 160 * 8 + branchLen * 6;
    assert.ok(ground.totalAreaM2 < rawArea - 5, `área (${ground.totalAreaM2}) debe descontar solape`);
    assert.ok(ground.totalAreaM2 > rawArea - 80, `área (${ground.totalAreaM2}) no debe perder superficie`);
  });

  it('bifurcación en Y a 25° (extremos compartidos): sin huecos en la cuña', () => {
    const tileSizeM = 500;
    const rad = (12.5 * Math.PI) / 180;
    const L = 70;
    const stem = makeRoad(10, [[-70, 0], [0, 0]], { widthM: 7 });
    const armA = makeRoad(11, [[0, 0], [L * Math.cos(rad), L * Math.sin(rad)]], { widthM: 6 });
    const armB = makeRoad(12, [[0, 0], [L * Math.cos(rad), -L * Math.sin(rad)]], { widthM: 6 });
    const tile = makeTile(0, 0, tileSizeM, [stem, armA, armB]);
    const res = buildPlantaUnificadaForTile({ tile, tileSizeM });

    assert.equal(res.layers.length, 1);
    const ground = res.layers[0];
    assert.equal(ground.polygons.length, 1);
    assert.equal(ground.polygons[0].holes.length, 0);
    assert.equal(ringHasSelfIntersection(ground.polygons[0].outer), false);
  });

  it('cruce de 4 patas partido por borde de tile: exactamente el mismo borde en ambos lados (mm)', () => {
    const tileSizeM = 500;
    const borderX = 250;

    const roadsA: RenderRoad[] = [
      makeRoad(101, [[150, 0], [250, 0]], { widthM: 8 }),
      makeRoad(102, [[250, -80], [250, 0]], { widthM: 7 }),
    ];
    const roadsB: RenderRoad[] = [
      makeRoad(103, [[250, 0], [350, 0]], { widthM: 8 }),
      makeRoad(104, [[250, 0], [250, 80]], { widthM: 7 }),
    ];

    const tileA = makeTile(0, 0, tileSizeM, roadsA);
    const tileB = makeTile(
      1,
      0,
      tileSizeM,
      roadsB.map((r) => ({
        ...r,
        ptsDm: r.ptsDm.map((v, idx) => (idx % 2 === 0 ? v - tileSizeM * 10 : v)),
      }))
    );

    const resA = buildPlantaUnificadaForTile({ tile: tileA, tileSizeM, neighborTiles: { east: tileB } });
    const resB = buildPlantaUnificadaForTile({ tile: tileB, tileSizeM, neighborTiles: { west: tileA } });

    const borderMm = toIntMm(borderX);
    const intA = extractSeamIntervalsMm(resA, 'suelo', 'x', borderMm);
    const intB = extractSeamIntervalsMm(resB, 'suelo', 'x', borderMm);
    const vertsA = extractSeamVerticesMm(resA, 'suelo', 'x', borderMm);
    const vertsB = extractSeamVerticesMm(resB, 'suelo', 'x', borderMm);

    assert.ok(intA.length > 0, 'debe existir intersección con el borde');
    assert.deepEqual(intA, intB, 'los intervalos de frontera en mm deben ser idénticos');
    assert.deepEqual(vertsA, vertsB, 'los vértices de frontera en mm deben ser idénticos');

    const polyWorldX = [242, 250, 258, 258, 250, 242];
    const polyWorldZ = [-6, -10, -6, 6, 10, 6];
    const makeSharedJunction = (centerX: number): ComputedJunction => ({
      id: 'j_border',
      worldCenterX: borderX,
      worldCenterZ: 0,
      centerX: borderX - centerX,
      centerZ: 0,
      ownedByTile: centerX === 0,
      nodeIds: [1],
      minRoadClass: 2,
      legs: [],
      corners: [],
      polyX: polyWorldX.map((x) => x - centerX),
      polyZ: [...polyWorldZ],
      polyEdgeIsLeg: polyWorldX.map(() => false),
      surfaceY: 0,
      planeSlopeX: 0,
      planeSlopeZ: 0,
      minX: Math.min(...polyWorldX) - centerX,
      maxX: Math.max(...polyWorldX) - centerX,
      minZ: Math.min(...polyWorldZ),
      maxZ: Math.max(...polyWorldZ),
      usedConvexHull: false,
      triIndices: [],
    });

    const resAJ = buildPlantaUnificadaForTile({
      tile: tileA,
      tileSizeM,
      neighborTiles: { east: tileB },
      junctions: [makeSharedJunction(tileA.centerX)],
    });
    const resBJ = buildPlantaUnificadaForTile({
      tile: tileB,
      tileSizeM,
      neighborTiles: { west: tileA },
      junctions: [makeSharedJunction(tileB.centerX)],
    });

    assert.deepEqual(
      extractSeamIntervalsMm(resAJ, 'suelo', 'x', borderMm),
      extractSeamIntervalsMm(resBJ, 'suelo', 'x', borderMm)
    );
    assert.deepEqual(
      extractSeamVerticesMm(resAJ, 'suelo', 'x', borderMm),
      extractSeamVerticesMm(resBJ, 'suelo', 'x', borderMm)
    );
  });

  it('dos calzadas paralelas que se tocan se fusionan en un solo polígono sin ranura', () => {
    const tileSizeM = 500;
    const roadNorth = makeRoad(201, [[-60, -3], [60, -3]], { widthM: 6 });
    const roadSouth = makeRoad(202, [[-60, 3], [60, 3]], { widthM: 6 });
    const tile = makeTile(0, 0, tileSizeM, [roadNorth, roadSouth]);
    const res = buildPlantaUnificadaForTile({ tile, tileSizeM });

    assert.equal(res.layers.length, 1);
    const ground = res.layers[0];
    assert.equal(ground.polygons.length, 1);
    assert.equal(ground.polygons[0].holes.length, 0);
    assert.ok(Math.abs(ground.totalAreaM2 - 120 * 12) < 0.01);
  });

  it('puente sobre una vía: capas separadas e intactas (sin cortarse ni fusionarse)', () => {
    const tileSizeM = 500;
    const groundRoad = makeRoad(301, [[-100, 0], [100, 0]], { widthM: 8, bridge: false, layer: 0 });
    const bridgeL1 = makeRoad(302, [[0, -90], [0, 90]], { widthM: 10, bridge: true, layer: 1 });
    const bridgeL2 = makeRoad(303, [[-60, -60], [60, 60]], { widthM: 6, bridge: true, layer: 2 });
    const tunnelRoad = makeRoad(304, [[0, -100], [0, 100]], { widthM: 7, tunnel: true, layer: -1 });
    const footpath = makeRoad(305, [[-50, 20], [50, 20]], { widthM: 2, roadClass: 5 });

    const tile = makeTile(0, 0, tileSizeM, [groundRoad, bridgeL1, bridgeL2, tunnelRoad, footpath]);
    const res = buildPlantaUnificadaForTile({ tile, tileSizeM });

    assert.deepEqual(
      res.layers.map((l) => l.key),
      ['tunel', 'suelo', 'puente:1', 'puente:2']
    );

    const byKey = new Map(res.layers.map((l) => [l.key, l]));
    assert.equal(byKey.get('suelo')!.polygons.length, 1);
    assert.ok(Math.abs(byKey.get('suelo')!.totalAreaM2 - 200 * 8) < 0.05);
    assert.equal(byKey.get('puente:1')!.polygons.length, 1);
    assert.ok(Math.abs(byKey.get('puente:1')!.totalAreaM2 - 180 * 10) < 0.05);
    assert.equal(byKey.get('puente:2')!.polygons.length, 1);
    assert.ok(Math.abs(byKey.get('puente:2')!.totalAreaM2 - Math.hypot(120, 120) * 6) < 0.2);
    assert.equal(byKey.get('tunel')!.polygons.length, 1);
    assert.ok(Math.abs(byKey.get('tunel')!.totalAreaM2 - 200 * 7) < 0.05);
    assert.equal(byKey.get('suelo')!.sourceRoadCount, 1);

    const dbg = buildPlantaUnificadaDebugData(res, (_x, _z, kind, level) =>
      kind === 'puente' ? level * 6 : kind === 'tunel' ? -1 : 0.4
    );
    assert.equal(dbg.layers.length, 4);
    assert.ok(dbg.layers.every((l) => l.lines.length > 0 && l.lines.length % 6 === 0));
  });

  it('manzana cerrada (hueco interior) partida por borde de tile: PolyTree limpio e idéntico en mm', () => {
    const tileSizeM = 500;
    const borderX = 250;
    // Closed rectangular road loop centered at (250, 0), spanning x=[210..290], z=[-40..40]
    const loopA = [
      makeRoad(401, [[210, -40], [250, -40]], { widthM: 6 }),
      makeRoad(402, [[210, -40], [210, 40]], { widthM: 6 }),
      makeRoad(403, [[210, 40], [250, 40]], { widthM: 6 }),
    ];
    const loopB = [
      makeRoad(404, [[250, -40], [290, -40]], { widthM: 6 }),
      makeRoad(405, [[290, -40], [290, 40]], { widthM: 6 }),
      makeRoad(406, [[290, 40], [250, 40]], { widthM: 6 }),
    ];
    const tileA = makeTile(0, 0, tileSizeM, loopA);
    const tileB = makeTile(
      1,
      0,
      tileSizeM,
      loopB.map((r) => ({
        ...r,
        ptsDm: r.ptsDm.map((v, idx) => (idx % 2 === 0 ? v - tileSizeM * 10 : v)),
      }))
    );

    const resA = buildPlantaUnificadaForTile({ tile: tileA, tileSizeM, neighborTiles: { east: tileB } });
    const resB = buildPlantaUnificadaForTile({ tile: tileB, tileSizeM, neighborTiles: { west: tileA } });
    const borderMm = toIntMm(borderX);
    assert.deepEqual(
      extractSeamIntervalsMm(resA, 'suelo', 'x', borderMm),
      extractSeamIntervalsMm(resB, 'suelo', 'x', borderMm)
    );
    assert.equal(resA.layers[0].polygons.length, 1);
    assert.equal(resB.layers[0].polygons.length, 1);
  });

  it('determinismo exacto y clasificación de capas', () => {
    assert.deepEqual(classifyRoadLayer({ bridge: false, tunnel: false, layer: 0 }), {
      key: 'suelo',
      kind: 'suelo',
      level: 0,
    });
    assert.deepEqual(classifyRoadLayer({ bridge: true, tunnel: false, layer: 0 }), {
      key: 'puente:1',
      kind: 'puente',
      level: 1,
    });
    assert.deepEqual(classifyRoadLayer({ bridge: true, tunnel: false, layer: 3 }), {
      key: 'puente:3',
      kind: 'puente',
      level: 3,
    });
    assert.deepEqual(classifyRoadLayer({ bridge: false, tunnel: true, layer: -1 }), {
      key: 'tunel',
      kind: 'tunel',
      level: -1,
    });

    const tileSizeM = 500;
    const roads = [
      makeRoad(1, [[-90, -10], [0, 0], [90, 20]], { widthM: 8 }),
      makeRoad(2, [[0, -80], [0, 0], [30, 80]], { widthM: 6 }),
      makeRoad(3, [[-60, 40], [60, 40]], { widthM: 7, bridge: true, layer: 1 }),
    ];
    const tile = makeTile(2, -1, tileSizeM, roads);
    const r1 = buildPlantaUnificadaForTile({ tile, tileSizeM });
    const r2 = buildPlantaUnificadaForTile({ tile, tileSizeM });

    assert.equal(r1.layers.length, r2.layers.length);
    for (let i = 0; i < r1.layers.length; i++) {
      assert.equal(r1.layers[i].key, r2.layers[i].key);
      assert.equal(r1.layers[i].polygons.length, r2.layers[i].polygons.length);
      for (let p = 0; p < r1.layers[i].polygons.length; p++) {
        assert.deepEqual(r1.layers[i].polygons[p].outer.ptsMm, r2.layers[i].polygons[p].outer.ptsMm);
        assert.deepEqual(
          r1.layers[i].polygons[p].holes.map((h) => h.ptsMm),
          r2.layers[i].polygons[p].holes.map((h) => h.ptsMm)
        );
      }
    }
  });
});
