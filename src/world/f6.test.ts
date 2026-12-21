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
  const integratedNames = getIntegratedAburraRegionNames();
  assert.ok(integratedNames.includes('Caldas'));

  const manifestSummary = { regions: [{ id: 'caldas', nombre: 'Caldas' }] };
  assert.equal(isAburraSelectable(ABURRA_ENGINE_READY, manifestSummary), true);
  assert.equal(
    getAburraCardStatusText(ABURRA_ENGINE_READY, manifestSummary, integratedNames),
    'Disponible: Caldas'
  );

  const places = buildVallePlaces();
  assert.ok(places.some((p) => p.name.includes('Parque Principal de Caldas')));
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
