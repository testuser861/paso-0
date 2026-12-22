import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as THREE from 'three';
import {
  ABURRA_CALDAS_SPAWN,
  ABURRA_CREDITS,
  ABURRA_ENGINE_READY,
  ABURRA_REGIONS,
  ABURRA_VALLEY_ORIGIN,
  getAburraCardStatusText,
  getAburraRegionTeleports,
  getIntegratedAburraRegionNames,
  isAburraSelectable,
} from './aburraConfig';
import { VALLE_MAP, buildVallePlaces, createValleMapDefinition } from './valleMap';
import { TileStreamer } from './streaming/TileStreamer';
import { routeOnAburraGraph } from './streaming/aburraRouting';
import { evaluatePlayableArea } from './streaming/playableBoundary';
import { AburraStreamingWorld } from '../game3d/AburraStreamingWorld';
import type { AburraMaterialBundle } from '../game3d/aburraWorldMaterials';
import { createAburraPropGeometries } from '../game3d/aburraPropModels';
import { getActiveMap, setActiveMap } from '../game/activeMap';
import { CALDAS_MAP, elevationMetersAtXZ } from '../game/geo';

const METERS_PER_DEG_LAT = 110574;

function makeDiskFetchBytes(rootDir: string): (url: string) => Promise<Uint8Array> {
  return async (url: string) => {
    const rel = url.replace(/^\/maps\/aburra\//, '');
    const full = path.join(rootDir, rel);
    const buf = await fs.readFile(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

function makeHeadlessMaterials(): AburraMaterialBundle {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  return {
    terrain: mat,
    baseTerrain: mat,
    roads: mat,
    bridges: mat,
    tunnelPortals: mat,
    water: mat,
    green: mat,
    rail: mat,
    walls: mat,
    trim: mat,
    roofs: mat,
    windows: mat,
    buildingsSimple: mat,
    lodVolumes: mat,
    dispose() {
      mat.dispose();
    },
  };
}

test('F6: ABURRA_ENGINE_READY, credits, VALLE_MAP descriptor, and regions.json integration', () => {
  assert.equal(ABURRA_ENGINE_READY, true);
  assert.ok(ABURRA_CREDITS.some((c) => c.includes('OpenStreetMap') && c.includes('ODbL')));
  assert.ok(ABURRA_CREDITS.some((c) => c.includes('Terrarium') && c.includes('AWS')));

  assert.equal(VALLE_MAP.id, 'aburra');
  assert.equal(VALLE_MAP.streaming, true);
  assert.equal(VALLE_MAP.origin.lat, ABURRA_VALLEY_ORIGIN.lat);
  assert.equal(VALLE_MAP.origin.lng, ABURRA_VALLEY_ORIGIN.lng);
  assert.equal(VALLE_MAP.spawn.lat, ABURRA_CALDAS_SPAWN.lat);
  assert.equal(VALLE_MAP.spawn.lng, ABURRA_CALDAS_SPAWN.lng);

  const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas');
  assert.ok(caldasRegion, 'caldas region must exist in regions.json');
  assert.ok(caldasRegion.horneada !== null, 'caldas must be marked horneada');
  assert.ok(caldasRegion.integrada !== null, 'caldas must be marked integrada');
  assert.ok(caldasRegion.teletransporte !== null, 'caldas must have teletransporte coords');

  const teleports = getAburraRegionTeleports();
  assert.ok(teleports.some((tp) => tp.id === 'caldas' && tp.nombre === 'Caldas'));
  assert.ok(teleports.some((tp) => tp.id === 'la-estrella' && tp.nombre === 'La Estrella'));
  assert.ok(teleports.some((tp) => tp.id === 'sabaneta' && tp.nombre === 'Sabaneta'));
  assert.ok(teleports.some((tp) => tp.id === 'itagui' && tp.nombre === 'Itagüí'));
  assert.ok(teleports.some((tp) => tp.id === 'envigado' && tp.nombre === 'Envigado'));
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-belen-guayabal' && tp.nombre === 'Medellín: Belén y Guayabal'
    )
  );
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-poblado' && tp.nombre === 'Medellín: El Poblado'
    )
  );
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-centro' && tp.nombre === 'Medellín: Centro y occidente'
    )
  );
  assert.ok(
    teleports.some(
      (tp) =>
        tp.id === 'medellin-oriente' && tp.nombre === 'Medellín: Villa Hermosa y Buenos Aires'
    )
  );
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-noroccidente' && tp.nombre === 'Medellín: Noroccidente'
    )
  );
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-nororiente' && tp.nombre === 'Medellín: Nororiente'
    )
  );
  assert.ok(
    teleports.some(
      (tp) => tp.id === 'medellin-corregimientos' && tp.nombre === 'Medellín: Corregimientos'
    )
  );
  assert.ok(teleports.some((tp) => tp.id === 'bello' && tp.nombre === 'Bello'));
  const integratedNames = getIntegratedAburraRegionNames();
  assert.ok(integratedNames.includes('Caldas'));
  assert.ok(integratedNames.includes('La Estrella'));
  assert.ok(integratedNames.includes('Sabaneta'));
  assert.ok(integratedNames.includes('Itagüí'));
  assert.ok(integratedNames.includes('Envigado'));
  assert.ok(integratedNames.includes('Medellín: Belén y Guayabal'));
  assert.ok(integratedNames.includes('Medellín: El Poblado'));
  assert.ok(integratedNames.includes('Medellín: Centro y occidente'));
  assert.ok(integratedNames.includes('Medellín: Villa Hermosa y Buenos Aires'));
  assert.ok(integratedNames.includes('Medellín: Noroccidente'));
  assert.ok(integratedNames.includes('Medellín: Nororiente'));
  assert.ok(integratedNames.includes('Medellín: Corregimientos'));
  assert.ok(integratedNames.includes('Bello'));

  const manifestSummary = {
    regions: [
      { id: 'caldas', nombre: 'Caldas' },
      { id: 'la-estrella', nombre: 'La Estrella' },
      { id: 'sabaneta', nombre: 'Sabaneta' },
      { id: 'itagui', nombre: 'Itagüí' },
      { id: 'envigado', nombre: 'Envigado' },
      { id: 'medellin-belen-guayabal', nombre: 'Medellín: Belén y Guayabal' },
      { id: 'medellin-poblado', nombre: 'Medellín: El Poblado' },
      { id: 'medellin-centro', nombre: 'Medellín: Centro y occidente' },
      { id: 'medellin-oriente', nombre: 'Medellín: Villa Hermosa y Buenos Aires' },
      { id: 'medellin-noroccidente', nombre: 'Medellín: Noroccidente' },
      { id: 'medellin-nororiente', nombre: 'Medellín: Nororiente' },
      { id: 'medellin-corregimientos', nombre: 'Medellín: Corregimientos' },
      { id: 'bello', nombre: 'Bello' },
    ],
  };
  assert.equal(isAburraSelectable(ABURRA_ENGINE_READY, manifestSummary), true);
  assert.equal(
    getAburraCardStatusText(ABURRA_ENGINE_READY, manifestSummary, integratedNames),
    'Disponible: Caldas, La Estrella, Sabaneta, Itagüí, Envigado, Medellín: Belén y Guayabal, Medellín: El Poblado, Medellín: Centro y occidente, Medellín: Villa Hermosa y Buenos Aires, Medellín: Noroccidente, Medellín: Nororiente, Medellín: Corregimientos, Bello'
  );

  const places = buildVallePlaces();
  assert.ok(places.some((p) => p.name.includes('Parque Principal de Caldas')));
  assert.ok(places.some((p) => p.name === 'La Estrella'));
});

test('Section 9: caldas baked region loads cleanly, routes, names sectors, and teleports onto solid ground', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials: makeHeadlessMaterials(),
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(manifest.regions.some((r) => r.id === 'caldas'), 'manifest must include caldas');

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    assert.equal(mapDef.streaming, true);
    setActiveMap(mapDef);
    assert.equal(getActiveMap().id, 'aburra');

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const tp = caldasRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    const t0 = performance.now();
    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 30) {
      world.flushBuildQueue(1, 16);
      guard++;
    }
    const streamMs = performance.now() - t0;

    // Playable boundary & solid ground at Caldas teleport
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Caldas teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Caldas teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    assert.ok(groundY > 100 && groundY < 2000, `Unexpected Caldas gameY=${groundY}`);
    const spawnY = groundY + 0.1;
    assert.ok(spawnY > groundY);

    // HUD altitude must use manifest heightBase (1300) + gameY, NOT fixed 1753
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      Math.abs(hudAlt - (manifest.heightBase + groundY)) < 0.05,
      `Expected HUD alt ${manifest.heightBase + groundY}, got ${hudAlt}`
    );
    assert.ok(
      hudAlt > 1700 && hudAlt < 1820,
      `Expected Parque de Caldas altitude ~1757m, got ${hudAlt.toFixed(1)}m`
    );

    // Real barrio/municipio naming from manifest
    const sector = world.sectorNameAt(tx, tz);
    assert.ok(sector.length > 0, 'sectorNameAt must return a real name');
    assert.match(sector.toLowerCase(), /caldas/);

    // Graph coherence & A* timing + altitude->gameY conversion
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 0, 'graph.bin must load for caldas');
    const goal = { lat: tp.lat + 0.0025, lng: tp.lng + 0.002 };
    const tRoute = performance.now();
    const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, tp, goal);
    const routeMs = performance.now() - tRoute;
    assert.ok(route.length >= 2, 'A* must find a route inside Caldas');
    assert.ok(routeMs < 50, `A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    for (const pt of route) {
      assert.ok(
        Math.abs(pt.y - (pt.altitudeM - manifest.heightBase)) < 0.05,
        'route point y must be gameY = altitudeM - heightBase'
      );
    }

    const stats = world.getStats();
    assert.ok(stats.nearTileRigs >= 1, 'Expected at least 1 mounted near tile');
    assert.ok(streamMs < 15000, `Caldas disk streaming took too long: ${streamMs.toFixed(0)}ms`);

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: la-estrella baked region integrates cleanly, connects to caldas graph, and teleports onto solid ground', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials: makeHeadlessMaterials(),
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(manifest.regions.some((r) => r.id === 'la-estrella'), 'manifest must include la-estrella');

    // Verify clean manifest names after Caldas re-bake
    const lowerMunis = manifest.municipalities.map((m) => m.toLowerCase());
    assert.equal(new Set(lowerMunis).size, lowerMunis.length, 'municipalities must have no case-insensitive duplicates');
    assert.equal(manifest.barrios.some((b) => b.trim() === ''), false, 'barrios must have no empty names');

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    assert.ok(estrellaRegion.horneada !== null, 'la-estrella must be horneada');
    assert.ok(estrellaRegion.integrada !== null, 'la-estrella must be integrada');
    const tp = estrellaRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 30) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at La Estrella teleport
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'La Estrella teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'La Estrella teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1650 && hudAlt < 1850,
      `Expected La Estrella teleport altitude ~1700-1780m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /La Estrella/);

    // Cross-region A* routing: La Estrella -> Caldas on merged CSR graph
    // (the northbound return to La Estrella park center exits through unbaked sabaneta/itagui)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 20000, 'merged graph must cover caldas + la-estrella');
    const tRoute = performance.now();
    const route = routeOnAburraGraph(
      graph,
      manifest.heightBase,
      manifest.origin,
      tp,
      caldasRegion.teletransporte!
    );
    const routeMs = performance.now() - tRoute;
    assert.ok(route.length >= 20, `Expected multi-segment route La Estrella->Caldas, got ${route.length}`);
    assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    for (const pt of route) {
      assert.ok(
        Math.abs(pt.y - (pt.altitudeM - manifest.heightBase)) < 0.05,
        'route point y must be gameY = altitudeM - heightBase'
      );
    }

    assert.ok(world.getStats().nearTileRigs >= 1, 'Expected at least 1 mounted near tile in La Estrella');

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: sabaneta baked region integrates cleanly with real Metro stations, solid ground, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials: makeHeadlessMaterials(),
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(manifest.regions.some((r) => r.id === 'sabaneta'), 'manifest must include sabaneta');

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    assert.ok(sabanetaRegion.horneada !== null, 'sabaneta must be horneada');
    assert.ok(sabanetaRegion.integrada !== null, 'sabaneta must be integrada');
    const tp = sabanetaRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 30) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at Sabaneta teleport (Parque Principal Sabaneta)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Sabaneta teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Sabaneta teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1520 && hudAlt < 1700,
      `Expected Sabaneta teleport altitude ~1560-1630m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Sabaneta/);

    // Verify both real Metro stations in Sabaneta mount as elevated platforms + labels in near ring
    for (const [tileId, expectedName] of [
      ['11_50', 'Estación de Metro de la Estrella'],
      ['14_49', 'Sabaneta'],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      assert.ok(nearGrp, `Group for ${tileId} must exist`);
      assert.ok(
        nearGrp.children.find((c) => c.name === 'metro-stations'),
        `Real Metro tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real Metro tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Bidirectional cross-region A* routing (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 40000, 'merged graph must cover caldas + la-estrella + sabaneta');
    for (const [from, to, minPts] of [
      [sabanetaRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: itagui baked region integrates cleanly with street lamps, tunnels, Metro stations, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(manifest.regions.some((r) => r.id === 'itagui'), 'manifest must include itagui');

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    assert.ok(itaguiRegion.horneada !== null, 'itagui must be horneada');
    assert.ok(itaguiRegion.integrada !== null, 'itagui must be integrada');
    const tp = itaguiRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 30) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at Itagüí teleport (Parque Principal Itagüí)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Itagüí teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Itagüí teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1520 && hudAlt < 1640,
      `Expected Itagüí teleport altitude ~1550-1600m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Itagüí/);

    // Verify first real street lamps + tunnel portals + circle colliders on tile 19_42
    {
      const [ix, iz] = [19, 42];
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile('19_42', 'near'), true, 'Tile 19_42 must mount in near ring');
      const nearGrp = world.rootGroup.children.find((c) => c.name === 'aburra-tile-19_42-near');
      assert.ok(nearGrp, 'Group for 19_42 must exist');
      const lamps = nearGrp.children.find((c) => c.name === 'street-lamps') as THREE.InstancedMesh | undefined;
      const bulbs = nearGrp.children.find((c) => c.name === 'street-lamp-bulbs') as THREE.InstancedMesh | undefined;
      assert.ok(lamps && lamps.count === 40, `Expected 40 street lamps on 19_42, got ${lamps?.count}`);
      assert.ok(bulbs && bulbs.count === 40, `Expected 40 lamp bulbs on 19_42, got ${bulbs?.count}`);
      assert.ok(nearGrp.children.find((c) => c.name === 'tunnel-portals'), 'Tile 19_42 must mount tunnel-portals');
      const nearbyCols: Array<{ kind: string }> = [];
      world.colliderIndex.queryNear(cx, cz, 300, nearbyCols as never);
      assert.ok(
        nearbyCols.filter((c) => c.kind === 'circle').length >= 40,
        'Expected circle colliders for street lamps on 19_42'
      );
    }

    // Verify all 3 real Metro stations in Itagüí mount elevated platforms + labels in near ring
    for (const [tileId, expectedName] of [
      ['16_47', 'Estación del Metro Itagüí'],
      ['20_42', 'Estación del Metro Ayurá'],
      ['21_41', 'Aguacatala'],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      assert.ok(nearGrp, `Group for ${tileId} must exist`);
      assert.ok(
        nearGrp.children.find((c) => c.name === 'metro-stations'),
        `Real Metro tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real Metro tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Bidirectional cross-region A* routing involving Itagüí (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 45000, 'merged graph must cover caldas + la-estrella + sabaneta + itagui');
    for (const [from, to, minPts] of [
      [itaguiRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: envigado baked region integrates cleanly with deduplicated Metro station, viaduct, plaza, exact corners, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(manifest.regions.some((r) => r.id === 'envigado'), 'manifest must include envigado');

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    assert.ok(envigadoRegion.horneada !== null, 'envigado must be horneada');
    assert.ok(envigadoRegion.integrada !== null, 'envigado must be integrada');

    const tp = envigadoRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 30) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at Envigado teleport (Parque de Envigado, tile 20_46)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Envigado teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Envigado teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1520 && hudAlt < 1630,
      `Expected Envigado teleport altitude ~1550-1600m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Envigado/);

    // Verify Parque de Envigado plaza mounts on teleport tile 20_46
    {
      const near2046 = world.rootGroup.children.find((c) => c.name === 'aburra-tile-20_46-near');
      assert.ok(near2046 || world.mountTile('20_46', 'near'), 'Tile 20_46 must mount in near ring');
      const grp2046 = world.rootGroup.children.find((c) => c.name === 'aburra-tile-20_46-near');
      assert.ok(grp2046?.children.find((c) => c.name === 'plazas'), 'Tile 20_46 must mount Parque de Envigado plaza');
    }

    // Verify single deduplicated Metro station "Envigado" mounts with elevated platform + label on 18_45
    {
      const [ix, iz] = [18, 45];
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile('18_45', 'near'), true, 'Tile 18_45 must mount in near ring');
      const grp1845 = world.rootGroup.children.find((c) => c.name === 'aburra-tile-18_45-near');
      assert.ok(grp1845?.children.find((c) => c.name === 'rail'), 'Tile 18_45 must mount Metro rail tracks');
      assert.ok(grp1845?.children.find((c) => c.name === 'metro-stations'), 'Tile 18_45 must mount metro-stations mesh');
      const labels = (grp1845?.children ?? []).filter((c) => c.name.startsWith('metro-station-label-'));
      assert.equal(labels.length, 1, `Expected 1 deduplicated Metro station on 18_45, got ${labels.length}`);
      assert.equal(labels[0].userData.label, 'Envigado');
    }

    // Verify rail viaduct tile 19_44 and street lamp tile 21_46 mount cleanly
    for (const [tid, expectedChild] of [
      ['19_44', 'rail'],
      ['21_46', 'street-lamps'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify previously mismatched diagonal corner 31_46.NE / 32_46.NW / 32_45.SW is now exact
    {
      const cx = manifest.gridOriginXZ.minX + 32 * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + 46 * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      const N = 126;
      const h3146 = streamer.getHeightGrid('31_46')?.heightsDm;
      const h3246 = streamer.getHeightGrid('32_46')?.heightsDm;
      const h3245 = streamer.getHeightGrid('32_45')?.heightsDm;
      assert.ok(h3146 && h3246 && h3245, 'Corner tiles 31_46, 32_46, 32_45 must load');
      assert.equal(h3146[N - 1], h3246[0], '31_46.NE must match 32_46.NW');
      assert.equal(h3146[N - 1], h3245[(N - 1) * N], '31_46.NE must match 32_45.SW');
    }

    // Bidirectional cross-region A* routing involving Envigado (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 80000, 'merged graph must cover caldas..envigado');
    for (const [from, to, minPts] of [
      [envigadoRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-belen-guayabal baked region integrates cleanly with dense tile trim cap, plazas, Metroplus tunnels, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(
      manifest.regions.some((r) => r.id === 'medellin-belen-guayabal'),
      'manifest must include medellin-belen-guayabal'
    );

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    assert.ok(belenRegion.horneada !== null, 'medellin-belen-guayabal must be horneada');
    assert.ok(belenRegion.integrada !== null, 'medellin-belen-guayabal must be integrada');

    const tp = belenRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 40) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 16 - Belén, tile 17_34)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Belén y Guayabal teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Belén y Guayabal teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1470 && hudAlt < 1600,
      `Expected Belén teleport altitude ~1500-1560m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Belén/);
    assert.match(sector, /Medellín/);

    // Verify key landmark tiles: Plaza Gardel (20_35), Metroplús tunnels (22_32), street lamp (18_32)
    for (const [tid, expectedChild] of [
      ['20_35', 'plazas'],
      ['22_32', 'tunnel-portals'],
      ['18_32', 'street-lamps'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify dense tile 19_32 (627 buildings) mounts cleanly with capped trim vertex count
    {
      const [ix, iz] = [19, 32];
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile('19_32', 'near'), true, 'Dense tile 19_32 must mount in near ring');
      const grp = world.rootGroup.children.find((c) => c.name === 'aburra-tile-19_32-near');
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      assert.ok(trimMesh, 'Dense tile 19_32 must still render architectural trim on tall/landmark buildings');
      const trimVerts = trimMesh.geometry.attributes.position.count;
      assert.ok(
        trimVerts > 0 && trimVerts < 100_000,
        `Expected dense tile 19_32 trim verts < 100k after cap, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: Belén y Guayabal (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 100_000, 'merged graph must cover caldas..belen-guayabal');
    for (const [from, to, minPts] of [
      [belenRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, belenRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-poblado baked region integrates cleanly with Metro stations, bridges, plazas, mid-density trim cap, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(
      manifest.regions.some((r) => r.id === 'medellin-poblado'),
      'manifest must include medellin-poblado'
    );

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    const pobladoRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-poblado')!;
    assert.ok(pobladoRegion.horneada !== null, 'medellin-poblado must be horneada');
    assert.ok(pobladoRegion.integrada !== null, 'medellin-poblado must be integrada');

    const tp = pobladoRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 40) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 14 - El Poblado)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'El Poblado teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'El Poblado teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1550 && hudAlt < 1700,
      `Expected El Poblado teleport altitude ~1580-1660m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /El Poblado/);
    assert.match(sector, /Medellín/);

    // Verify both real Metro stations in El Poblado mount rail + elevated platforms + labels in near ring
    for (const [tileId, expectedName] of [
      ['22_37', 'Poblado'],
      ['23_33', 'Industriales'],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      assert.ok(nearGrp?.children.find((c) => c.name === 'rail'), `Tile ${tileId} must mount Metro rail`);
      assert.ok(
        nearGrp?.children.find((c) => c.name === 'metro-stations'),
        `Real Metro tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp?.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real Metro tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Verify key landmark tiles: plazas (22_39, 22_40), layer=2 bridges (22_41), tunnels (24_37), street lamps (23_37)
    for (const [tid, expectedChild] of [
      ['22_39', 'plazas'],
      ['22_40', 'plazas'],
      ['22_41', 'bridges'],
      ['24_37', 'tunnel-portals'],
      ['23_37', 'street-lamps'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify mid-density El Poblado tiles (85-149 brick buildings) stay under trim vertex cap
    for (const tid of ['26_36', '26_39', '22_41'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts < 50_000,
        `Expected El Poblado tile ${tid} trim verts < 50k after threshold lowering, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: El Poblado (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 150_000, 'merged graph must cover caldas..medellin-poblado');
    for (const [from, to, minPts] of [
      [pobladoRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-centro baked region integrates cleanly with Metrocable, Tranvía, layer=3 bridges, trim budget, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(
      manifest.regions.some((r) => r.id === 'medellin-centro'),
      'manifest must include medellin-centro'
    );

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    const pobladoRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-poblado')!;
    const centroRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-centro')!;
    assert.ok(centroRegion.horneada !== null, 'medellin-centro must be horneada');
    assert.ok(centroRegion.integrada !== null, 'medellin-centro must be integrada');

    const tp = centroRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 40) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 11 - Laureles-Estadio, tile 19_28)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Centro teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Centro teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1430 && hudAlt < 1560,
      `Expected Centro teleport altitude ~1470-1510m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Laureles-Estadio/);
    assert.match(sector, /Medellín/);

    // Verify Metro + Metrocable (San Javier 14_27) and Tranvía de Ayacucho (San Antonio 24_29)
    for (const [tileId, expectedName] of [
      ['14_27', 'San Javier'],
      ['24_29', 'San Antonio'],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      assert.ok(nearGrp?.children.find((c) => c.name === 'rail'), `Tile ${tileId} must mount rail`);
      assert.ok(
        nearGrp?.children.find((c) => c.name === 'metro-stations'),
        `Real Metro tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp?.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real Metro tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Verify key landmark tiles: Plaza Botero (24_28), layer=2 bridges (16_28), layer=3 bridges (21_27),
    // tunnels (24_27), street lamps (21_26), and Metrocable gondola (14_24)
    for (const [tid, expectedChild] of [
      ['24_28', 'plazas'],
      ['16_28', 'bridges'],
      ['21_27', 'bridges'],
      ['24_27', 'tunnel-portals'],
      ['21_26', 'street-lamps'],
      ['14_24', 'rail'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify per-tile architectural trim vertex budget holds on worst-case Centro & Poblado tiles
    for (const tid of ['22_27', '14_30', '24_25', '16_31', '24_42'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts > 0 && trimVerts < 30_000,
        `Expected tile ${tid} trim verts in (0, 30k) under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: Centro y occidente (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 150_000, 'merged graph must cover caldas..medellin-centro');
    // Warm up JIT once on the scratchpad
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, centroRegion.teletransporte!, pobladoRegion.teletransporte!);
    for (const [from, to, minPts] of [
      [centroRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, centroRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-oriente baked region integrates cleanly with Tranvía, Metrocable H/M, Oriente station, Aburrá-Oriente tunnels, ultra-dense hillside tiles, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    assert.ok(
      manifest.regions.some((r) => r.id === 'medellin-oriente'),
      'manifest must include medellin-oriente'
    );
    const orienteEntry = manifest.regions.find((r) => r.id === 'medellin-oriente')!;
    assert.equal(orienteEntry.tiles.length, 58, 'medellin-oriente must have all 58 tiles');
    for (const id of orienteEntry.tiles) {
      assert.ok(manifest.tiles[id], `medellin-oriente tile ${id} must exist in manifest.tiles`);
    }

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    const pobladoRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-poblado')!;
    const centroRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-centro')!;
    const orienteRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-oriente')!;
    assert.ok(orienteRegion.horneada !== null, 'medellin-oriente must be horneada');
    assert.ok(orienteRegion.integrada !== null, 'medellin-oriente must be integrada');

    const tp = orienteRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 120) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 9 - Buenos Aires, tile 28_33)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Oriente teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Oriente teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1680 && hudAlt < 1780,
      `Expected Oriente teleport altitude ~1710-1750m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Buenos Aires/);
    assert.match(sector, /Medellín/);

    // Verify Oriente station (Tranvía de Ayacucho + Metrocable Línea H) on tile 30_32
    {
      const [ix, iz] = [30, 32];
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile('30_32', 'near'), true, 'Tile 30_32 must mount in near ring');
      const nearGrp = world.rootGroup.children.find((c) => c.name === 'aburra-tile-30_32-near');
      assert.ok(nearGrp?.children.find((c) => c.name === 'rail'), 'Tile 30_32 must mount rail');
      assert.ok(
        nearGrp?.children.find((c) => c.name === 'metro-stations'),
        'Real station tile 30_32 must mount metro-stations mesh'
      );
      const labelNode = nearGrp?.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, 'Real station tile 30_32 must mount station label');
      assert.equal(labelNode.userData.label, 'Oriente');
    }

    // Verify key landmark tiles: Tranvía (27_30), Metrocable Línea M (29_29),
    // Parque Las Tinajas + Línea H (31_31), layer=2 bridge (27_27), Túnel de Oriente (27_35)
    for (const [tid, expectedChild] of [
      ['27_30', 'rail'],
      ['29_29', 'rail'],
      ['31_31', 'plazas'],
      ['31_31', 'rail'],
      ['27_27', 'bridges'],
      ['27_35', 'tunnel-portals'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify trim budget on 28_30 and clean mount of ultra-dense hillside tile 32_32 (1648 buildings)
    for (const tid of ['28_30', '32_32'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts < 30_000,
        `Expected tile ${tid} trim verts < 30k under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: Villa Hermosa y Buenos Aires (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 170_000, 'merged graph must cover caldas..medellin-oriente');
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, orienteRegion.teletransporte!, centroRegion.teletransporte!);
    for (const [from, to, minPts] of [
      [orienteRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, orienteRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-noroccidente baked region integrates cleanly with Metro A, Metrocable P/K/J, Acevedo/Caribe/Tricentenario, Calle 94/67, dense tiles, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    const regEntry = manifest.regions.find((r) => r.id === 'medellin-noroccidente');
    assert.ok(regEntry, 'manifest must include medellin-noroccidente');
    assert.equal(regEntry.tiles.length, 81, 'medellin-noroccidente must have all 81 tiles');
    for (const id of regEntry.tiles) {
      assert.ok(manifest.tiles[id], `medellin-noroccidente tile ${id} must exist in manifest.tiles`);
    }

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    const pobladoRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-poblado')!;
    const centroRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-centro')!;
    const orienteRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-oriente')!;
    const noroccRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-noroccidente')!;
    assert.ok(noroccRegion.horneada !== null, 'medellin-noroccidente must be horneada');
    assert.ok(noroccRegion.integrada !== null, 'medellin-noroccidente must be integrada');

    const tp = noroccRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 120) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 7 - Robledo, tile 18_22)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Noroccidente teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Noroccidente teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1550 && hudAlt < 1650,
      `Expected Noroccidente teleport altitude ~1600m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Robledo/);
    assert.match(sector, /Medellín/);

    // Verify all 3 Metro/Metrocable stations mount platforms + labels in near ring
    for (const [tileId, expectedName, expectRail] of [
      ['26_17', 'Acevedo', true],
      ['24_22', 'Caribe', true],
      ['25_19', 'Tricentenario', false],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      if (expectRail) {
        assert.ok(nearGrp?.children.find((c) => c.name === 'rail'), `Tile ${tileId} must mount rail`);
      }
      assert.ok(
        nearGrp?.children.find((c) => c.name === 'metro-stations'),
        `Real station tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp?.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real station tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Verify landmark tiles: Plaza Los Mangos (20_23), layer=2 bridge Calle 94 (24_20),
    // Calle 67 tunnel (23_25), street lamps (22_26), Metrocable Línea P (21_16)
    for (const [tid, expectedChild] of [
      ['20_23', 'plazas'],
      ['24_20', 'bridges'],
      ['23_25', 'tunnel-portals'],
      ['22_26', 'street-lamps'],
      ['21_16', 'rail'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify trim budget on 21_25 and dense tile 21_18 (1551 buildings)
    for (const tid of ['21_25', '21_18'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts > 0 && trimVerts < 30_000,
        `Expected tile ${tid} trim verts in (0, 30k) under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: Noroccidente (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 200_000, 'merged graph must cover caldas..medellin-noroccidente');
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, noroccRegion.teletransporte!, centroRegion.teletransporte!);
    for (const [from, to, minPts] of [
      [noroccRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, noroccRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-nororiente baked region integrates cleanly with Metrocable L/K, Popular/Universidad/Hospital, dense hillside tiles, street lamps, and bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    const regEntry = manifest.regions.find((r) => r.id === 'medellin-nororiente');
    assert.ok(regEntry, 'manifest must include medellin-nororiente');
    assert.equal(regEntry.tiles.length, 61, 'medellin-nororiente must have all 61 tiles');
    for (const id of regEntry.tiles) {
      assert.ok(manifest.tiles[id], `medellin-nororiente tile ${id} must exist in manifest.tiles`);
    }

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const estrellaRegion = ABURRA_REGIONS.find((r) => r.id === 'la-estrella')!;
    const sabanetaRegion = ABURRA_REGIONS.find((r) => r.id === 'sabaneta')!;
    const itaguiRegion = ABURRA_REGIONS.find((r) => r.id === 'itagui')!;
    const envigadoRegion = ABURRA_REGIONS.find((r) => r.id === 'envigado')!;
    const belenRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-belen-guayabal')!;
    const pobladoRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-poblado')!;
    const centroRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-centro')!;
    const orienteRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-oriente')!;
    const noroccRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-noroccidente')!;
    const noroRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-nororiente')!;
    assert.ok(noroRegion.horneada !== null, 'medellin-nororiente must be horneada');
    assert.ok(noroRegion.integrada !== null, 'medellin-nororiente must be integrada');

    const tp = noroRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 120) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Comuna 3 - Manrique, tile 29_23)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Nororiente teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Nororiente teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1720 && hudAlt < 1820,
      `Expected Nororiente teleport altitude ~1769m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Manrique/);
    assert.match(sector, /Medellín/);

    // Verify all 3 Metro/Metrocable stations mount platforms + labels in near ring
    for (const [tileId, expectedName, expectRail] of [
      ['29_18', 'Popular', true],
      ['25_24', 'Universidad', false],
      ['25_25', 'Hospital', false],
    ] as const) {
      const [ix, iz] = tileId.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tileId, 'near'), true, `Tile ${tileId} must mount in near ring`);
      const nearGrp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tileId}-near`);
      if (expectRail) {
        assert.ok(nearGrp?.children.find((c) => c.name === 'rail'), `Tile ${tileId} must mount rail`);
      }
      assert.ok(
        nearGrp?.children.find((c) => c.name === 'metro-stations'),
        `Real station tile ${tileId} must mount metro-stations mesh`
      );
      const labelNode = nearGrp?.children.find((c) => c.name.startsWith('metro-station-label-'));
      assert.ok(labelNode, `Real station tile ${tileId} must mount station label`);
      assert.equal(labelNode.userData.label, expectedName);
    }

    // Verify landmark tiles: Plazoleta Central (24_24), layer=2 bridges (25_24),
    // pedestrian tunnel (30_24), street lamps (31_21), Metrocable Línea L (31_19)
    for (const [tid, expectedChild] of [
      ['24_24', 'plazas'],
      ['25_24', 'bridges'],
      ['30_24', 'tunnel-portals'],
      ['31_21', 'street-lamps'],
      ['31_19', 'rail'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(grp?.children.find((c) => c.name === expectedChild), `Tile ${tid} must mount ${expectedChild}`);
    }

    // Verify trim budget on 24_24, 26_19, and densest tile 30_20 (1651 buildings)
    for (const tid of ['24_24', '26_19', '30_20'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as THREE.Mesh | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts > 0 && trimVerts < 30_000,
        `Expected tile ${tid} trim verts in (0, 30k) under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
    }

    // Bidirectional cross-region A* routing involving Medellín: Nororiente (< 50 ms warm each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 220_000, 'merged graph must cover caldas..medellin-nororiente');
    // Warm up reusable GraphAStarScratch buffer
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, noroRegion.teletransporte!, caldasRegion.teletransporte!);
    for (const [from, to, minPts] of [
      [noroRegion.teletransporte!, noroccRegion.teletransporte!, 20],
      [noroccRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, orienteRegion.teletransporte!, 20],
      [orienteRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, centroRegion.teletransporte!, 20],
      [centroRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, pobladoRegion.teletransporte!, 20],
      [pobladoRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, belenRegion.teletransporte!, 20],
      [belenRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, envigadoRegion.teletransporte!, 20],
      [envigadoRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, itaguiRegion.teletransporte!, 20],
      [itaguiRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, sabanetaRegion.teletransporte!, 20],
      [sabanetaRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, estrellaRegion.teletransporte!, 20],
      [estrellaRegion.teletransporte!, noroRegion.teletransporte!, 20],
      [noroRegion.teletransporte!, caldasRegion.teletransporte!, 20],
      [caldasRegion.teletransporte!, noroRegion.teletransporte!, 20],
    ] as const) {
      const tRoute = performance.now();
      const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
      const routeMs = performance.now() - tRoute;
      assert.ok(route.length >= minPts, `Expected route >= ${minPts} pts, got ${route.length}`);
      assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: medellin-corregimientos baked region integrates cleanly with Túnel de Occidente, mountain peaks, San Antonio de Prado plaza, dense hillside tiles, and exact bidirectional routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    const regEntry = manifest.regions.find((r) => r.id === 'medellin-corregimientos');
    assert.ok(regEntry, 'manifest must include medellin-corregimientos');
    assert.equal(regEntry.tiles.length, 461, 'medellin-corregimientos must have all 461 tiles');
    for (const id of regEntry.tiles) {
      assert.ok(
        manifest.tiles[id],
        `medellin-corregimientos tile ${id} must exist in manifest.tiles`
      );
    }

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const corrRegion = ABURRA_REGIONS.find((r) => r.id === 'medellin-corregimientos')!;
    assert.ok(corrRegion.horneada !== null, 'medellin-corregimientos must be horneada');
    assert.ok(corrRegion.integrada !== null, 'medellin-corregimientos must be integrada');

    const tp = corrRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 120) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (San Cristóbal, tile 8_19)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Corregimientos teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Corregimientos teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);
    assert.equal(evalPt.nextRegionName, null);

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 2050 && hudAlt < 2200,
      `Expected Corregimientos teleport altitude ~2117m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.match(sector, /Medellín/);

    // Verify landmark tiles: Parque Principal San Antonio de Prado (5_42),
    // Túnel de Occidente / Fernando Gómez Martínez portals (5_18),
    // Puente Camino del Cristo layer=2 (9_23), street lamps (10_24), Metrocable Línea J (14_21)
    for (const [tid, expectedChild] of [
      ['5_42', 'plazas'],
      ['5_18', 'tunnel-portals'],
      ['9_23', 'bridges'],
      ['10_24', 'street-lamps'],
      ['14_21', 'rail'],
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(
        grp?.children.find((c) => c.name === expectedChild),
        `Tile ${tid} must mount ${expectedChild}`
      );
    }

    // Verify trim budget on 5_42, 15_20, and densest tile 20_17 (1048 buildings)
    for (const tid of ['5_42', '15_20', '20_17'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as
        | THREE.Mesh
        | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts > 0 && trimVerts < 30_000,
        `Expected tile ${tid} trim verts in (0, 30k) under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
    }

    // Verify mapped barrio resolution inside a populated corregimiento tile (El Picacho / El Carmelo)
    {
      const cx = manifest.gridOriginXZ.minX + (10 + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (22 + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      const barrioSector = world.sectorNameAt(cx, cz);
      assert.match(barrioSector, /Medellín/);
    }

    // Bidirectional cross-region A* routing involving Medellín: Corregimientos (< 50 ms warm each)
    const graph = streamer.getGraph();
    assert.ok(
      graph && graph.nodeCount > 270_000,
      'merged graph must cover caldas..medellin-corregimientos'
    );
    // Warm up reusable bidirectional scratch & TurboFan JIT
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, tp, caldasRegion.teletransporte!);
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, caldasRegion.teletransporte!, tp);

    const prevRegions = ABURRA_REGIONS.filter(
      (r) => r.id !== 'medellin-corregimientos' && r.integrada !== null && r.teletransporte !== null
    );
    assert.equal(prevRegions.length, 12, 'Expected 12 other integrated regions');
    for (const prev of prevRegions) {
      for (const [from, to] of [
        [tp, prev.teletransporte!],
        [prev.teletransporte!, tp],
      ] as const) {
        const tRoute = performance.now();
        const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
        const routeMs = performance.now() - tRoute;
        assert.ok(route.length >= 20, `Expected route >= 20 pts, got ${route.length}`);
        assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
      }
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});

test('Section 9: bello baked region integrates cleanly with Metro Línea A stations (Niquía, Bello, Madera), Parque Principal de Bello, ultra-dense hillside tiles, and full-valley routing', async () => {
  const bakedRoot = path.resolve(process.cwd(), 'public/maps/aburra');
  const scene = new THREE.Scene();
  const props = createAburraPropGeometries();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const materials: AburraMaterialBundle = {
    terrain: baseMat,
    baseTerrain: baseMat,
    roads: baseMat,
    sidewalks: baseMat,
    bridges: baseMat,
    tunnelPortals: baseMat,
    water: baseMat,
    green: baseMat,
    plazas: baseMat,
    rail: baseMat,
    walls: baseMat,
    trim: baseMat,
    roofs: baseMat,
    windows: baseMat,
    buildingsSimple: baseMat,
    lodVolumes: baseMat,
    treeTrunk: baseMat,
    treeCrown: baseMat,
    iron: baseMat,
    lampBulb: baseMat,
    signalTrim: baseMat,
    signalLens: baseMat,
    props,
    dispose() {
      baseMat.dispose();
      props.dispose();
    },
  };
  const streamer = new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'medium',
    fetchBytes: makeDiskFetchBytes(bakedRoot),
  });
  const world = new AburraStreamingWorld({
    scene,
    streamer,
    materials,
    syncPopulationSegments: false,
    regions: ABURRA_REGIONS,
    ownsMaterials: true,
  });

  try {
    await streamer.init();
    const manifest = streamer.getManifest();
    assert.ok(manifest, 'manifest must load from disk');
    const regEntry = manifest.regions.find((r) => r.id === 'bello');
    assert.ok(regEntry, 'manifest must include bello');
    assert.equal(regEntry.tiles.length, 443, 'bello must have all 443 tiles');
    for (const id of regEntry.tiles) {
      assert.ok(manifest.tiles[id], `bello tile ${id} must exist in manifest.tiles`);
    }

    const mapDef = createValleMapDefinition(streamer, world, manifest);
    setActiveMap(mapDef);

    const caldasRegion = ABURRA_REGIONS.find((r) => r.id === 'caldas')!;
    const belloRegion = ABURRA_REGIONS.find((r) => r.id === 'bello')!;
    assert.ok(belloRegion.horneada !== null, 'bello must be horneada');
    assert.ok(belloRegion.integrada !== null, 'bello must be integrada');

    const tp = belloRegion.teletransporte!;
    const mPerDegLng = 111320 * Math.cos((manifest.origin.lat * Math.PI) / 180);
    const tx = (tp.lng - manifest.origin.lng) * mPerDegLng;
    const tz = -(tp.lat - manifest.origin.lat) * METERS_PER_DEG_LAT;

    streamer.update(tx, tz, 0, 0, false);
    await streamer.waitForIdle();
    world.syncFromStreamer();
    let guard = 0;
    while (world.getStats().queuedBuilds > 0 && guard < 150) {
      world.flushBuildQueue(1, 16);
      guard++;
    }

    // Playable boundary & solid ground at teleport (Parque Principal de Bello, tile 26_9)
    const evalPt = evaluatePlayableArea(streamer, tx, tz, ABURRA_REGIONS);
    assert.equal(evalPt.isInside, true, 'Bello teleport must lie inside baked union');
    assert.equal(evalPt.tileReady, true, 'Bello teleport tile must be loaded');
    assert.equal(evalPt.shouldFreezePlayer, false);
    assert.equal(evalPt.nextRegionName, null, 'All 13 regions are now baked');

    const groundY = world.heightAt(tx, tz);
    assert.ok(groundY !== null && Number.isFinite(groundY), 'heightAt must return finite ground');
    const hudAlt = elevationMetersAtXZ(tx, tz);
    assert.ok(
      hudAlt > 1400 && hudAlt < 1520,
      `Expected Bello teleport altitude ~1451m, got ${hudAlt.toFixed(1)}m`
    );

    const sector = world.sectorNameAt(tx, tz);
    assert.equal(sector, 'Bello');

    // Verify Metro Línea A stations (3 active stations with rail + label sprite;
    // historic railway station in 27_10 is filtered on decode), plazas, tunnel portal,
    // street lamps, and Metrocable Línea L gondola segment
    for (const [tid, expectedChild] of [
      ['27_11', 'metro-station-label-607681834'], // Bello + workshops
      ['30_9', 'metro-station-label-8621185731'], // Niquía
      ['27_14', 'metro-station-label-607683610'], // Madera
      ['26_10', 'plazas'], // Parque Principal de Bello
      ['29_9', 'plazas'], // Tulio Ospina plazas
      ['25_13', 'tunnel-portals'],
      ['26_13', 'street-lamps'],
      ['33_19', 'rail'], // Metrocable Línea L
    ] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      assert.ok(
        grp?.children.find((c) => c.name === expectedChild),
        `Tile ${tid} must mount ${expectedChild}`
      );
    }

    // Confirm legacy "Antigua Estación de Bello del Ferrocarril" in 27_10 is filtered out
    {
      const cx = manifest.gridOriginXZ.minX + (27 + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (10 + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile('27_10', 'near'), true, 'Tile 27_10 must mount in near ring');
      const grp = world.rootGroup.children.find((c) => c.name === 'aburra-tile-27_10-near');
      assert.equal(
        grp?.children.find((c) => c.name === 'metro-station-label-616456097'),
        undefined,
        'Historic railway station Antigua Estación de Bello del Ferrocarril must be excluded'
      );
    }

    // Verify trim budget & finite vertices on ultra-dense hillside tiles (32_17 = 2288 bldgs, record)
    for (const tid of ['32_17', '21_13', '27_11', '30_9'] as const) {
      const [ix, iz] = tid.split('_').map(Number);
      const cx = manifest.gridOriginXZ.minX + (ix + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (iz + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      assert.equal(world.mountTile(tid, 'near'), true, `Tile ${tid} must mount in near ring`);
      const grp = world.rootGroup.children.find((c) => c.name === `aburra-tile-${tid}-near`);
      const trimMesh = grp?.children.find((c) => c.name === 'buildings-trim') as
        | THREE.Mesh
        | undefined;
      const trimVerts = trimMesh ? trimMesh.geometry.attributes.position.count : 0;
      assert.ok(
        trimVerts < 30_000,
        `Expected tile ${tid} trim verts < 30k under MAX_TILE_TRIM_VERTS budget, got ${trimVerts}`
      );
      if (grp) {
        grp.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          const pos = mesh.geometry?.attributes?.position;
          if (!pos) return;
          const arr = pos.array as Float32Array;
          for (let i = 0; i < arr.length; i++) {
            assert.ok(Number.isFinite(arr[i]), `Non-finite vertex in ${tid}/${obj.name}`);
          }
        });
      }
    }

    // Verify mapped barrio resolution on Bello/Medellín border (tile 24_15)
    {
      const cx = manifest.gridOriginXZ.minX + (24 + 0.5) * manifest.tileSize;
      const cz = manifest.gridOriginXZ.minZ + (15 + 0.5) * manifest.tileSize;
      streamer.update(cx, cz, 0, 0, false);
      await streamer.waitForIdle();
      const barrioSector = world.sectorNameAt(cx, cz);
      assert.equal(barrioSector, 'Comuna 5 - Castilla, Medellín');
    }

    // Full-valley bidirectional A* routing: Bello <-> all 12 previous regions (< 50 ms each)
    const graph = streamer.getGraph();
    assert.ok(graph && graph.nodeCount > 310_000, 'merged graph must cover all 13 regions');
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, tp, caldasRegion.teletransporte!);
    routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, caldasRegion.teletransporte!, tp);

    const prevRegions = ABURRA_REGIONS.filter(
      (r) => r.id !== 'bello' && r.integrada !== null && r.teletransporte !== null
    );
    assert.equal(prevRegions.length, 12, 'Expected 12 previously integrated regions');
    for (const prev of prevRegions) {
      for (const [from, to] of [
        [tp, prev.teletransporte!],
        [prev.teletransporte!, tp],
      ] as const) {
        const tRoute = performance.now();
        const route = routeOnAburraGraph(graph, manifest.heightBase, manifest.origin, from, to);
        const routeMs = performance.now() - tRoute;
        assert.ok(route.length >= 20, `Expected route >= 20 pts, got ${route.length}`);
        assert.ok(routeMs < 50, `Cross-region A* route took ${routeMs.toFixed(1)}ms (> 50ms budget)`);
      }
    }

    world.dispose();
    streamer.dispose();
    assert.equal(world.getStats().activeGeometries, 0, 'dispose must free all geometries');
  } finally {
    setActiveMap(CALDAS_MAP);
  }
});
