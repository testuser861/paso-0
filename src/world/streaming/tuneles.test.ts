import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTunnelChains,
  classifyUndergroundRoad,
  detectTunnelPortals,
  sampleSolvedTunnelY,
  solveTunnelChainProfile,
  TUNNEL_MAX_GRADE,
  worldSegmentsFromRenderRoads,
  type TunnelWorldSegmentInput,
} from './experimental/tuneles';
import type { RenderRoad } from './types';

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
