import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildTileNearGeometryBundle } from './aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import { createPackAwareFetchBytes } from './mapPacks';
import { TileStreamer } from './TileStreamer';
import {
  buildTunnelChains,
  classifyUndergroundRoad,
  detectTunnelPortals,
  sampleSolvedTunnelY,
  solveTileTunnelsExperimental,
  solveTunnelChainProfile,
  TUNNEL_MAX_GRADE,
  worldSegmentsFromRenderRoads,
  type TunnelWorldSegmentInput,
} from './experimental/tuneles';
import type { RenderRoad, TileData } from './types';
import {
  buildTileRoadSurfaceIndex,
  createRoadSurfaceSample,
  SURFACE_KIND_ASPHALT,
  SURFACE_KIND_TERRAIN,
} from './roadSurfaceIndex';
import { deserializeSurfaceIndex, serializeSurfaceIndex } from './geometryCache';

function makeSeg(
  osmId: number,
  xs: number[],
  zs: number[],
  overrides: Partial<TunnelWorldSegmentInput> = {}
): TunnelWorldSegmentInput {
  return {
    osmId,
    roadClass: 1,
    widthM: 7.0,
    oneway: 0,
    bridge: false,
    tunnel: true,
    layer: -1,
    xs,
    zs,
    ...overrides,
  };
}

test('classifyUndergroundRoad clasifica las 5 categorías correctamente', () => {
  assert.equal(classifyUndergroundRoad({ tunnel: true, roadClass: 0, layer: -1 }), 'vehicular_tunnel');
  assert.equal(classifyUndergroundRoad({ tunnel: true, roadClass: 1, layer: -1 }), 'vehicular_tunnel');
  assert.equal(classifyUndergroundRoad({ tunnel: true, roadClass: 3, layer: 0 }), 'vehicular_tunnel');
  assert.equal(classifyUndergroundRoad({ tunnel: true, roadClass: 4, layer: -1 }), 'ramp_or_parking_tunnel');
  assert.equal(classifyUndergroundRoad({ tunnel: true, roadClass: 5, layer: -1 }), 'pedestrian_tunnel');
  assert.equal(classifyUndergroundRoad({ tunnel: false, roadClass: 2, layer: -1 }), 'open_depressed');
  assert.equal(classifyUndergroundRoad({ tunnel: false, roadClass: 2, layer: 0 }), 'surface');
  assert.equal(classifyUndergroundRoad({ tunnel: false, roadClass: 1, layer: 1 }), 'surface');
});

test('buildTunnelChains agrupa 3 ways consecutivos cruzando un borde de tile y los ordena', () => {
  // Simula un túnel de 3 tramos que cruza el borde x = 250 m entre dos tiles
  const segA = makeSeg(101, [100, 180], [0, 0]);
  const segB = makeSeg(102, [180, 250, 310], [0, 0, 0]);
  const segC = makeSeg(103, [370, 310.2], [0, 0]); // invertido y con pequeño gap de 0.2 m

  const chains = buildTunnelChains([segC, segA, segB]);
  assert.equal(chains.length, 1);
  const c = chains[0];
  assert.equal(c.category, 'vehicular_tunnel');
  assert.equal(c.isClosedLoop, false);
  assert.deepEqual(
    c.segments.map((s) => s.osmId),
    [101, 102, 103]
  );
  assert.equal(c.orderedSegments[0].forward, true);
  assert.equal(c.orderedSegments[1].forward, true);
  assert.equal(c.orderedSegments[2].forward, false);
  assert.ok(Math.abs(c.totalLengthM - 269.8) < 0.05);
  assert.equal(c.minLayer, -1);
});

test('buildTunnelChains deduplica segmentos repetidos y es determinista sin importar el orden', () => {
  const s1 = makeSeg(201, [0, 60], [10, 10], { widthM: 8.5 });
  const s2 = makeSeg(202, [60, 120], [10, 10], { widthM: 7.0 });
  const s1DupReversed = makeSeg(201, [60, 0], [10, 10], { widthM: 8.5 });

  const forwardChains = buildTunnelChains([s1, s2, s1DupReversed]);
  const shuffledChains = buildTunnelChains([s2, s1DupReversed, s1]);

  assert.equal(forwardChains.length, 1);
  assert.equal(forwardChains[0].segments.length, 2);
  assert.equal(forwardChains[0].maxWidthM, 8.5);
  assert.equal(forwardChains[0].id, shuffledChains[0].id);
  assert.deepEqual(
    forwardChains[0].segments.map((s) => s.osmId),
    shuffledChains[0].segments.map((s) => s.osmId)
  );
});

test('buildTunnelChains separa categorías y excluye open_depressed y surface', () => {
  const vehicular = makeSeg(301, [0, 50], [0, 0], { roadClass: 2, tunnel: true, layer: -1 });
  const ramp = makeSeg(302, [50, 90], [0, 0], { roadClass: 4, tunnel: true, layer: -1 });
  const ped = makeSeg(303, [90, 110], [0, 0], { roadClass: 5, tunnel: true, layer: -1 });
  const depressed = makeSeg(304, [110, 200], [0, 0], { roadClass: 2, tunnel: false, layer: -1 });
  const surface = makeSeg(305, [200, 300], [0, 0], { roadClass: 2, tunnel: false, layer: 0 });

  const chains = buildTunnelChains([vehicular, ramp, ped, depressed, surface]);
  assert.equal(chains.length, 3);
  const cats = chains.map((c) => c.category).sort();
  assert.deepEqual(cats, ['pedestrian_tunnel', 'ramp_or_parking_tunnel', 'vehicular_tunnel']);
});

test('buildTunnelChains detecta un bucle cerrado de túnel', () => {
  const r1 = makeSeg(401, [0, 40], [0, 0]);
  const r2 = makeSeg(402, [40, 40], [0, 40]);
  const r3 = makeSeg(403, [40, 0], [40, 40]);
  const r4 = makeSeg(404, [0, 0], [40, 0]);

  const chains = buildTunnelChains([r3, r1, r4, r2]);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].isClosedLoop, true);
  assert.equal(chains[0].segments.length, 4);
});

test('worldSegmentsFromRenderRoads convierte ptsDm locales a coordenadas mundo', () => {
  const rr: RenderRoad = {
    osmId: 501,
    roadClass: 1,
    widthM: 7,
    oneway: 1,
    name: '',
    bridge: false,
    tunnel: true,
    layer: -1,
    ptsDm: [-100, 0, 100, 50],
  };
  const segs = worldSegmentsFromRenderRoads([rr], 1000, -500);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].xs[0], 990);
  assert.equal(segs[0].zs[0], -500);
  assert.equal(segs[0].xs[1], 1010);
  assert.equal(segs[0].zs[1], -495);
});

test('detectTunnelPortals emite exactamente 2 portales en túnel dividido en 3 ways y apunta hacia adentro', () => {
  const outerWest = makeSeg(600, [-60, 0], [0, 0], { tunnel: false, layer: 0 });
  const t1 = makeSeg(601, [0, 50], [0, 0]);
  const t2 = makeSeg(602, [50, 120], [0, 0]);
  const t3 = makeSeg(603, [120, 180], [0, 0]);
  const outerEast = makeSeg(604, [180, 240], [0, 0], { tunnel: false, layer: 0 });

  const all = [outerWest, t1, t2, t3, outerEast];
  const chains = buildTunnelChains(all);
  const portals = detectTunnelPortals(chains, all);

  assert.equal(portals.length, 2);
  const west = portals.find((p) => p.x === 0);
  const east = portals.find((p) => p.x === 180);
  assert.ok(west && east);

  // Vectores unitarios y opuestos apuntando hacia el interior del túnel
  assert.ok(Math.abs(Math.hypot(west.dirX, west.dirZ) - 1) < 1e-6);
  assert.ok(Math.abs(Math.hypot(east.dirX, east.dirZ) - 1) < 1e-6);
  assert.ok(west.dirX > 0.99 && Math.abs(west.dirZ) < 1e-6);
  assert.ok(east.dirX < -0.99 && Math.abs(east.dirZ) < 1e-6);
  assert.equal(west.rightX, -west.dirZ);
  assert.equal(west.rightZ, west.dirX);
  assert.equal(west.outerKind, 'surface_road');
  assert.equal(east.outerKind, 'surface_road');
  assert.ok(west.outerSegmentId && east.outerSegmentId);
});

test('detectTunnelPortals no genera portales en bucles cerrados y distingue open_depressed y dead_end', () => {
  const loop1 = makeSeg(701, [0, 30], [0, 0]);
  const loop2 = makeSeg(702, [30, 30], [0, 30]);
  const loop3 = makeSeg(703, [30, 0], [30, 30]);
  const loop4 = makeSeg(704, [0, 0], [30, 0]);
  const loopChains = buildTunnelChains([loop1, loop2, loop3, loop4]);
  assert.equal(detectTunnelPortals(loopChains, [loop1, loop2, loop3, loop4]).length, 0);

  const openDep = makeSeg(710, [-50, 100], [50, 50], { tunnel: false, layer: -1 });
  const tun = makeSeg(711, [100, 180], [50, 50], { tunnel: true, layer: -1 });
  const all = [openDep, tun];
  const portals = detectTunnelPortals(buildTunnelChains(all), all);
  assert.equal(portals.length, 2);
  const pDep = portals.find((p) => p.x === 100)!;
  const pDead = portals.find((p) => p.x === 180)!;
  assert.equal(pDep.outerKind, 'open_depressed');
  assert.equal(pDead.outerKind, 'dead_end');
  assert.equal(pDead.outerSegmentId, undefined);
});

test('detectTunnelPortals deduplica segmentos repetidos y mantiene ancho mínimo 3.5 m', () => {
  const t1 = makeSeg(801, [0, 50], [0, 0], { widthM: 2.5 });
  const t1Dup = makeSeg(801, [50, 0], [0, 0], { widthM: 2.5 });
  const outer = makeSeg(802, [-30, 0], [0, 0], { tunnel: false, layer: 0 });
  const outerDup = makeSeg(802, [0, -30], [0, 0], { tunnel: false, layer: 0 });

  const all = [outer, outerDup, t1, t1Dup];
  const portals = detectTunnelPortals(buildTunnelChains(all), all);
  assert.equal(portals.length, 2);
  assert.equal(portals[0].widthM, 3.5);
  assert.equal(portals[1].widthM, 3.5);
});

test('solveTunnelChainProfile resuelve túnel largo plano de 200 m cumpliendo gálibo >= 6 m y rampa <= 12 %', () => {
  const outerW = makeSeg(900, [-50, 0], [0, 0], { tunnel: false, layer: 0 });
  const tun = makeSeg(901, [0, 200], [0, 0]);
  const outerE = makeSeg(902, [200, 250], [0, 0], { tunnel: false, layer: 0 });
  const all = [outerW, tun, outerE];
  const chains = buildTunnelChains(all);
  const portals = detectTunnelPortals(chains, all);

  const profile = solveTunnelChainProfile(chains[0], portals, () => 100);
  assert.equal(profile.meetsClearance, true);
  assert.equal(profile.warnings.length, 0);
  assert.ok(profile.maxGrade <= TUNNEL_MAX_GRADE + 1e-4);
  assert.ok(Math.abs(profile.points[0].y - 100) < 1e-3);
  assert.ok(Math.abs(profile.points[profile.points.length - 1].y - 100) < 1e-3);
  const midY = sampleSolvedTunnelY(profile, 100);
  assert.ok(midY <= 94.0 + 1e-3, `esperado centro <= 94 m, obtenido ${midY}`);
});

test('solveTunnelChainProfile en túnel corto de 40 m limita rampa a 12 % y marca gálibo insuficiente', () => {
  const tun = makeSeg(910, [0, 40], [0, 0]);
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);

  const profile = solveTunnelChainProfile(chains[0], portals, () => 100);
  assert.equal(profile.meetsClearance, false);
  assert.ok(profile.warnings.includes('rampa_corta_galibo_insuficiente'));
  assert.ok(profile.maxGrade <= TUNNEL_MAX_GRADE + 1e-4);
  const midY = sampleSolvedTunnelY(profile, 20);
  assert.ok(midY > 94.0, `túnel corto no puede bajar 6 m a 12%, centro=${midY}`);
});

test('solveTunnelChainProfile en ladera mantiene gálibo >= 6 m bajo la cresta', () => {
  const tun = makeSeg(920, [0, 300], [0, 0]);
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const terrain = (x: number) => {
    const t = Math.max(0, Math.min(1, x / 300));
    return 100 + 18 * t + 15 * Math.sin(Math.PI * t);
  };

  const profile = solveTunnelChainProfile(chains[0], portals, terrain);
  assert.equal(profile.meetsClearance, true);
  assert.ok(profile.maxGrade <= TUNNEL_MAX_GRADE + 1e-4, `maxGrade=${profile.maxGrade}`);
  const mid = sampleSolvedTunnelY(profile, 150);
  assert.ok(mid <= terrain(150) - 6.0 + 1e-2);
});

test('solveTunnelChainProfile respeta sampleOverheadRoadY >= 6 m', () => {
  const tun = makeSeg(930, [0, 200], [0, 0]);
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);

  // Terreno alto (110), pero una vía superior cruza en y=98 en el centro
  const profile = solveTunnelChainProfile(chains[0], portals, () => 100, {
    sampleOverheadRoadY: (x) => (Math.abs(x - 100) <= 15 ? 98 : null),
  });
  const midY = sampleSolvedTunnelY(profile, 100);
  assert.ok(midY <= 92.0 + 1e-2, `esperado <= 92 m bajo vía superior en 98, obtenido ${midY}`);
  assert.ok(profile.maxGrade <= TUNNEL_MAX_GRADE + 1e-4);
});

test('solveTunnelChainProfile es simétrico al invertir el sentido de la cadena', () => {
  const fwd = makeSeg(940, [0, 100, 220], [0, 20, 0]);
  const rev = makeSeg(940, [220, 100, 0], [0, 20, 0]);
  const terrain = (x: number) => 100 + 12 * Math.sin((x / 220) * Math.PI);

  const c1 = buildTunnelChains([fwd]);
  const c2 = buildTunnelChains([rev]);
  const p1 = solveTunnelChainProfile(c1[0], detectTunnelPortals(c1, [fwd]), terrain);
  const p2 = solveTunnelChainProfile(c2[0], detectTunnelPortals(c2, [rev]), terrain);

  assert.equal(p1.points.length, p2.points.length);
  for (let i = 0; i < p1.points.length; i++) {
    assert.ok(Math.abs(p1.points[i].y - p2.points[i].y) < 1e-6);
  }
});

function makeSyntheticTile(
  id: string,
  ix: number,
  iz: number,
  centerX: number,
  centerZ: number,
  renderRoads: RenderRoad[]
): TileData {
  return {
    id,
    ix,
    iz,
    centerX,
    centerZ,
    region: 'synthetic',
    renderRoads,
    graphEdges: [],
    buildings: [],
    water: [],
    green: [],
    rail: [],
    pois: [],
    boundaryGrid: {
      cellSizeM: 50,
      cols: 1,
      rows: 1,
      municipalityIds: [0],
      barrioIds: [0],
    },
  };
}

function makeRenderRoad(
  osmId: number,
  localPtsM: ReadonlyArray<readonly [number, number]>,
  opts: Partial<RenderRoad> = {}
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of localPtsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    roadClass: opts.roadClass ?? 1,
    widthM: opts.widthM ?? 7.5,
    oneway: opts.oneway ?? 0,
    name: opts.name ?? `way_${osmId}`,
    bridge: opts.bridge ?? false,
    tunnel: opts.tunnel ?? true,
    layer: opts.layer ?? -1,
    ptsDm,
  };
}

test('solveTileTunnelsExperimental integra 2 tiles vecinos con simetría de portales y cotas, separando categorías', () => {
  const tileSizeM = 500;
  // Tile oeste centrado en (0, 0) abarca x=[-250, 250].
  // Tile este centrado en (500, 0) abarca x=[250, 750].
  // Túnel vehicular continuo de x=120 a x=380 (260 m), cruzando el borde x=250 m:
  //   - acceso superficial oeste: x=40..120
  //   - tramo túnel oeste: x=120..250 (local en tileW: 120..250)
  //   - tramo túnel este: x=250..380 (local en tileE: -250..-120)
  //   - acceso deprimido abierto este: x=380..460 (layer=-1, tunnel=false)
  const tileW = makeSyntheticTile('0_0', 0, 0, 0, 0, [
    makeRenderRoad(1001, [[40, 0], [120, 0]], { roadClass: 1, tunnel: false, layer: 0 }),
    makeRenderRoad(1002, [[120, 0], [250, 0]], { roadClass: 1, tunnel: true, layer: -1 }),
    // Rampa/parqueadero subterráneo (cls=4) y paso peatonal (cls=5) deben quedar separados
    makeRenderRoad(1010, [[-40, 80], [20, 80]], { roadClass: 4, widthM: 4.0, tunnel: true, layer: -1 }),
    makeRenderRoad(1011, [[-30, -80], [10, -80]], { roadClass: 5, widthM: 3.0, tunnel: true, layer: -1 }),
  ]);
  const tileE = makeSyntheticTile('1_0', 1, 0, 500, 0, [
    makeRenderRoad(1003, [[-250, 0], [-120, 0]], { roadClass: 1, tunnel: true, layer: -1 }),
    makeRenderRoad(1004, [[-120, 0], [-40, 0]], { roadClass: 1, tunnel: false, layer: -1 }),
  ]);

  const sampleTerrain = (wx: number) => 100 + 8 * Math.sin(((wx - 120) / 260) * Math.PI);
  const resW = solveTileTunnelsExperimental({
    tile: tileW,
    neighborTiles: { east: tileE },
    tileSizeM,
    sampleWorldTerrainY: sampleTerrain,
  });
  const resE = solveTileTunnelsExperimental({
    tile: tileE,
    neighborTiles: { west: tileW },
    tileSizeM,
    sampleWorldTerrainY: sampleTerrain,
  });

  // Ambos tiles ven exactamente la misma cadena vehicular y cotas idénticas en cada estación
  assert.equal(resW.profilesTouchingTile.length, 1);
  assert.equal(resE.profilesTouchingTile.length, 1);
  const profW = resW.profilesTouchingTile[0];
  const profE = resE.profilesTouchingTile[0];
  assert.equal(profW.chainId, profE.chainId);
  assert.equal(profW.category, 'vehicular_tunnel');
  assert.equal(profW.meetsClearance, true);
  assert.ok(profW.maxGrade <= TUNNEL_MAX_GRADE + 1e-4);
  assert.deepEqual(profW.portalYs, profE.portalYs);
  assert.equal(profW.points.length, profE.points.length);
  for (let i = 0; i < profW.points.length; i++) {
    assert.ok(Math.abs(profW.points[i].y - profE.points[i].y) < 1e-6);
  }
  // Cota exacta en el borde compartido x=250 (estación s=130)
  assert.ok(Math.abs(sampleSolvedTunnelY(profW, 130) - sampleSolvedTunnelY(profE, 130)) < 1e-6);

  // Portales: 1 real en cada tile (ningún falso portal en x=250)
  assert.equal(resW.portalsInTile.length, 1);
  assert.equal(resE.portalsInTile.length, 1);
  assert.equal(resW.portalsInTile[0].x, 120);
  assert.equal(resW.portalsInTile[0].outerKind, 'surface_road');
  assert.equal(resE.portalsInTile[0].x, 380);
  assert.equal(resE.portalsInTile[0].outerKind, 'open_depressed');

  // Separación estricta de ramp_or_parking_tunnel y pedestrian_tunnel
  assert.equal(resW.rampOrParkingChains.length, 1);
  assert.equal(resW.rampOrParkingChains[0].category, 'ramp_or_parking_tunnel');
  assert.equal(resW.pedestrianChains.length, 1);
  assert.equal(resW.pedestrianChains[0].category, 'pedestrian_tunnel');
  assert.equal(resE.rampOrParkingChains.length, 0);
  assert.equal(resE.pedestrianChains.length, 0);
});

test('TileRoadSurfaceIndex resuelve piso de túnel por refY sin arrastrar al techo/terreno y preserva quads al serializar', () => {
  const tileSizeM = 100;
  const srcN = 11;
  const spacingM = tileSizeM / (srcN - 1);
  const heightsY = new Float32Array(srcN * srcN);
  heightsY.fill(100);

  const emptyTile = makeSyntheticTile('0_0', 0, 0, 0, 0, []);
  const grid = {
    samplesPerSide: srcN,
    heightBase: 0,
    heightsDm: new Int16Array(srcN * srcN).fill(1000),
    heightsY,
    minGameY: 100,
    maxGameY: 100,
  };
  // Quad de túnel horizontal en y=93 cubriendo x=[-20,20], z=[-4,4]
  const tunnelFloorQuads = Float32Array.from([
    -20, 93, -4,
    -20, 93, 4,
    20, 93, -4,
    20, 93, 4,
  ]);

  const idx = buildTileRoadSurfaceIndex(
    emptyTile,
    grid,
    heightsY,
    tileSizeM,
    spacingM,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    0,
    tunnelFloorQuads
  );
  const sample = createRoadSurfaceSample();

  // Dentro del túnel (refY = 93.2) -> elige piso del túnel y ≈ 93 (asfalto)
  idx.sampleWorldInPlace(0, 0, 93.2, sample);
  assert.ok(Math.abs(sample.y - 93) < 0.02, `Expected tunnel floor y≈93, got ${sample.y}`);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);

  // En superficie sobre el túnel sin vía superior (refY = 100.2) -> elige terreno y ≈ 100
  idx.sampleWorldInPlace(0, 0, 100.2, sample);
  assert.ok(Math.abs(sample.y - 100) < 0.02, `Expected terrain y≈100, got ${sample.y}`);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN);

  // Sin refY (spawn en superficie) -> no baja al túnel
  idx.sampleWorldInPlace(0, 0, undefined, sample);
  assert.ok(Math.abs(sample.y - 100) < 0.02, `Expected surface terrain y≈100 when refY undefined, got ${sample.y}`);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN);

  // Serialización / deserialización conserva los quads y el comportamiento por refY
  const roundtrip = deserializeSurfaceIndex(serializeSurfaceIndex(idx));
  assert.equal(roundtrip.quadCount, 1);
  roundtrip.sampleWorldInPlace(0, 0, 93.2, sample);
  assert.ok(Math.abs(sample.y - 93) < 0.02);
  assert.equal(sample.kind, SURFACE_KIND_ASPHALT);
  roundtrip.sampleWorldInPlace(0, 0, 100.2, sample);
  assert.ok(Math.abs(sample.y - 100) < 0.02);
  assert.equal(sample.kind, SURFACE_KIND_TERRAIN);
});
test('solveTunnelChainProfile con portal real y dead_end enterrado en montaña (>8 m) mantiene cota plana sin anclar el extremo cortado', () => {
  const approach = makeSeg(1200, [-50, 0], [0, 0], { roadClass: 0, tunnel: false, layer: -1, widthM: 8.4 });
  const tun = makeSeg(1201, [0, 300], [0, 0], { roadClass: 0, tunnel: true, layer: -1, widthM: 8.4 });
  const all = [approach, tun];
  const chains = buildTunnelChains(all);
  const portals = detectTunnelPortals(chains, all);
  const terrain = (wx: number) => 723 + wx * 0.25; // crece a ~798 m en wx=300 (Δ = +75 m)

  const profile = solveTunnelChainProfile(chains[0], portals, terrain, {
    sampleAnchorY: () => 721.91,
  });
  assert.equal(Object.keys(profile.portalYs).length, 1);
  assert.ok(Math.abs(profile.points[0].y - 721.91) < 1e-3);
  assert.ok(Math.abs(profile.points[profile.points.length - 1].y - 721.91) < 1e-3);
  assert.ok(profile.maxGrade < 1e-4, `Expected flat profile, got maxGrade=${profile.maxGrade}`);

  const tile = makeSyntheticTile('0_0', 0, 0, 0, 0, [
    makeRenderRoad(1200, [[-50, 0], [0, 0]], { roadClass: 0, tunnel: false, layer: -1, widthM: 8.4 }),
    makeRenderRoad(1201, [[0, 0], [300, 0]], { roadClass: 0, tunnel: true, layer: -1, widthM: 8.4 }),
  ]);
  const res = solveTileTunnelsExperimental({
    tile,
    tileSizeM: 500,
    sampleWorldTerrainY: terrain,
    sampleAnchorY: () => 721.91,
  });
  assert.equal(res.portalsInTile.length, 1);
  assert.equal(res.portalsInTile[0].outerKind, 'open_depressed');
});

test('Túnel de Occidente (5_18, 5_17, 4_17) genera 2 tubos vehiculares con cota idéntica entre tiles vecinos', async () => {
  const mapsRoot = path.join(process.cwd(), 'public/maps/aburra');
  const fetchPack = createPackAwareFetchBytes(async (url) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const buf = fs.readFileSync(path.join(mapsRoot, rel));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'high',
    disableWorker: true,
    fetchBytes: async (url) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = fs.readFileSync(path.join(mapsRoot, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
  const manifest = await streamer.loadManifest();
  fetchPack.setPackLayout('/maps/aburra', manifest.packLayout);
  const graph = await streamer.loadGraph();
  const sps = Math.round(manifest.tileSize / manifest.heightSpacing) + 1;
  const cache = new Map<string, { tile: TileData; grid: any }>();

  const load = async (k: string) => {
    if (!manifest.tiles[k]) return null;
    if (cache.has(k)) return cache.get(k)!;
    const [tb, hb] = await Promise.all([
      fetchPack(`/maps/aburra/tiles/t_${k}.json.gz`),
      fetchPack(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    const entry = {
      tile: await decodeTileBytes(tb),
      grid: await decodeHeightBytes(hb, sps, manifest.heightBase),
    };
    cache.set(k, entry);
    return entry;
  };

  const build = async (tx: number, tz: number) => {
    const cur = (await load(`${tx}_${tz}`))!;
    const dirs: [string, number, number][] = [
      ['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0],
      ['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1],
    ];
    const ng: Record<string, any> = {};
    const nt: Record<string, TileData> = {};
    for (const [name, dx, dz] of dirs) {
      const nb = await load(`${tx + dx}_${tz + dz}`);
      if (nb) { ng[name] = nb.grid; nt[name] = nb.tile; }
    }
    return buildTileNearGeometryBundle(
      cur.tile, cur.grid, manifest.tileSize, manifest.heightSpacing,
      ng, graph, nt, null, 'clasico', false, true
    );
  };

  const b518 = await build(5, 18);
  const b517 = await build(5, 17);
  const b417 = await build(4, 17);

  for (const [name, b] of [['5_18', b518], ['5_17', b517], ['4_17', b417]] as const) {
    assert.ok(b.tunnelDiagnostics, `${name}: missing tunnelDiagnostics`);
    assert.equal(b.tunnelDiagnostics.chains.length, 2, `${name}: expected 2 vehicular chains`);
    assert.equal(b.tunnelDiagnostics.secondaryChains.length, 0, `${name}: expected 0 secondary chains`);
    const ys = b.tunnelDiagnostics.chains.map((c) => Number(c.minY.toFixed(2))).sort((a, b) => a - b);
    assert.deepEqual(ys, [721.91, 750.00], `${name}: unexpected tunnel elevations`);
    for (const c of b.tunnelDiagnostics.chains) {
      assert.ok(Math.abs(c.maxY - c.minY) < 0.01, `${name}: expected flat bore, got ${c.minY}..${c.maxY}`);
    }
  }
  assert.equal(b518.tunnelDiagnostics!.portals.length, 2);

  // Continuidad vertical en el borde compartido 5_18 <-> 5_17
  const o18 = createRoadSurfaceSample();
  const o17 = createRoadSurfaceSample();
  b518.surfaceIndex.sampleWorldInPlace(-7248.1, -8967.8, 721.91, o18);
  b517.surfaceIndex.sampleWorldInPlace(-7248.1, -8968.8, 721.91, o17);
  assert.ok(Math.abs(o18.y - o17.y) < 0.01, `border 42785427 step=${Math.abs(o18.y - o17.y)}`);
  assert.equal(o18.kind, SURFACE_KIND_ASPHALT);
  assert.equal(o17.kind, SURFACE_KIND_ASPHALT);
});
