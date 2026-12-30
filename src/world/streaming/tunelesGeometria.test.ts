import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';
import { buildTileNearGeometryBundle, type RawNonIndexedGeometryData } from './aburraGeometry';
import { decodeHeightBytes, decodeTileBytes } from './aburraReaders';
import {
  buildTunnelChains,
  detectTunnelPortals,
  sampleSolvedTunnelY,
  solveTunnelChainProfile,
  type TunnelWorldSegmentInput,
} from './experimental/tuneles';
import {
  buildTerrainPortalCutoutPredicate,
  buildTunnelGeometryExperimental,
  lowerTerrainAtTunnelPortalsExperimental,
} from './experimental/tunelesGeometria';
import { createPackAwareFetchBytes } from './mapPacks';
import { TileStreamer } from './TileStreamer';
import type { TileData } from './types';

function makeSeg(
  osmId: number,
  xs: number[],
  zs: number[],
  overrides: Partial<TunnelWorldSegmentInput> = {}
): TunnelWorldSegmentInput {
  return {
    osmId,
    roadClass: 1,
    widthM: 8.0,
    oneway: 0,
    bridge: false,
    tunnel: true,
    layer: -1,
    xs,
    zs,
    ...overrides,
  };
}

function assertValidGeometry(geom: RawNonIndexedGeometryData | null, label: string): number {
  assert.ok(geom, `Expected non-null geometry for ${label}`);
  const { positions, normals, uvs, colors } = geom;
  assert.ok(positions.length > 0 && positions.length % 9 === 0, `${label}: positions must be multiple of 9`);
  assert.equal(normals.length, positions.length, `${label}: normals length mismatch`);
  assert.equal(colors.length, positions.length, `${label}: colors length mismatch`);
  assert.equal(uvs.length, (positions.length / 3) * 2, `${label}: uvs length mismatch`);

  const triCount = positions.length / 9;
  for (let i = 0; i < positions.length; i++) {
    assert.ok(Number.isFinite(positions[i]), `${label}: non-finite position at ${i}`);
    assert.ok(Number.isFinite(normals[i]), `${label}: non-finite normal at ${i}`);
    assert.ok(Number.isFinite(colors[i]), `${label}: non-finite color at ${i}`);
  }
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ax = positions[b], ay = positions[b + 1], az = positions[b + 2];
    const bx = positions[b + 3], by = positions[b + 4], bz = positions[b + 5];
    const cx = positions[b + 6], cy = positions[b + 7], cz = positions[b + 8];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const area2 = Math.hypot(
      e1y * e2z - e1z * e2y,
      e1z * e2x - e1x * e2z,
      e1x * e2y - e1y * e2x
    );
    assert.ok(area2 > 2e-6, `${label}: degenerate triangle #${t} (area=${(area2 * 0.5).toExponential(2)})`);

    for (let v = 0; v < 3; v++) {
      const nb = b + v * 3;
      const nLen = Math.hypot(normals[nb], normals[nb + 1], normals[nb + 2]);
      assert.ok(Math.abs(nLen - 1.0) < 1e-3, `${label}: non-unit normal len=${nLen} at tri #${t} v${v}`);
    }
  }
  return triCount;
}

test('portal orientado a 45° rota pilares y dintel estrictamente según (dirX, dirZ)', () => {
  const s = Math.SQRT1_2;
  const len = 80;
  const tun = makeSeg(101, [0, len * s], [0, len * s], { widthM: 8.0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const profile = solveTunnelChainProfile(chains[0], portals, () => 100);

  const westPortal = portals.find((p) => p.x === 0 && p.z === 0)!;
  assert.ok(westPortal);
  assert.ok(Math.abs(westPortal.dirX - s) < 1e-3 && Math.abs(westPortal.dirZ - s) < 1e-3);

  // Solo portal en (0, 0) sin incluir el tubo (mantenemos portalYs para la cota del portal)
  const portalOnlyProfile = { ...profile, points: [] };
  const built = buildTunnelGeometryExperimental({
    portals: [westPortal],
    profiles: [portalOnlyProfile],
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: 500,
  });
  const geom = built.portalAndShellGeometry;
  assertValidGeometry(geom, 'portal45');
  assert.equal(built.floorGeometry, null);
  assert.equal(built.floorQuads.length, 0);

  // Los pilares/dintel a 45° NO deben estar alineados con X/Z: comprobamos que la dispersión
  // proyectada sobre el eje lateral (-s, s) es significativa y menor en la zona exterior.
  const pos = geom!.positions;
  let minR = Infinity, maxR = -Infinity;
  let hasRotatedNormal = false;
  for (let i = 0; i < pos.length; i += 3) {
    const r = pos[i] * westPortal.rightX + pos[i + 2] * westPortal.rightZ;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    const nx = geom!.normals[i];
    const nz = geom!.normals[i + 2];
    if (Math.abs(nx) > 0.5 && Math.abs(nz) > 0.5) hasRotatedNormal = true;
  }
  assert.ok(hasRotatedNormal, 'Expected rotated horizontal normals (~45°), not axis-aligned X/Z');
  assert.ok(
    maxR - minR >= 8.0 + 2.0,
    `Expected lateral portal span >= 10 m along right axis, got ${(maxR - minR).toFixed(2)} m`
  );
});

test('túnel recto de 100 m genera piso, muros hacia adentro, techo >= 5 m, 0 degenerados y floorQuads coherente', () => {
  const tun = makeSeg(201, [-50, 50], [0, 0], { widthM: 8.0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const profile = solveTunnelChainProfile(chains[0], portals, () => 100);

  const built = buildTunnelGeometryExperimental({
    portals,
    profiles: [profile],
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: 500,
  });

  assertValidGeometry(built.floorGeometry, 'floor');
  assertValidGeometry(built.portalAndShellGeometry, 'shell');

  // floorQuads: múltiplo de 12 y altura exacta según profile
  assert.ok(built.floorQuads.length > 0 && built.floorQuads.length % 12 === 0);
  const quadCount = built.floorQuads.length / 12;
  for (let q = 0; q < quadCount; q++) {
    const b = q * 12;
    const l0x = built.floorQuads[b], l0y = built.floorQuads[b + 1], l0z = built.floorQuads[b + 2];
    const r0x = built.floorQuads[b + 3], r0y = built.floorQuads[b + 4], r0z = built.floorQuads[b + 5];
    const w = Math.hypot(r0x - l0x, r0z - l0z);
    assert.ok(Math.abs(w - 8.0) < 0.05, `Expected quad width ~8.0 m, got ${w.toFixed(2)} m`);
    const s = ((l0x + r0x) * 0.5) + 50;
    const expectedY = sampleSolvedTunnelY(profile, s);
    assert.ok(Math.abs(l0y - expectedY) < 0.05 && Math.abs(r0y - expectedY) < 0.05);
  }

  // Todos los normales del piso apuntan hacia arriba (+Y)
  const fn = built.floorGeometry!.normals;
  for (let i = 1; i < fn.length; i += 3) {
    assert.ok(fn[i] > 0.99, `Expected floor normal +Y, got ${fn[i]}`);
  }

  // Comprobar paredes interiores (normales hacia adentro) y techo (normal -Y >= 5.0 m sobre piso)
  const sp = built.portalAndShellGeometry!.positions;
  const sn = built.portalAndShellGeometry!.normals;
  let sawInwardLeftWall = false;
  let sawInwardRightWall = false;
  let sawCeiling = false;
  for (let i = 0; i < sp.length; i += 9) {
    const cx = (sp[i] + sp[i + 3] + sp[i + 6]) / 3;
    const cy = (sp[i + 1] + sp[i + 4] + sp[i + 7]) / 3;
    const cz = (sp[i + 2] + sp[i + 5] + sp[i + 8]) / 3;
    const ny = sn[i + 1], nz = sn[i + 2];
    if (Math.abs(cx) < 40) {
      if (cz < -4.0 && nz > 0.9) sawInwardLeftWall = true;
      if (cz > 4.0 && nz < -0.9) sawInwardRightWall = true;
      if (ny < -0.9 && Math.abs(cz) < 2.0) {
        const floorY = sampleSolvedTunnelY(profile, cx + 50);
        assert.ok(cy - floorY >= 5.0 - 0.01, `Expected ceiling clearance >= 5.0 m, got ${(cy - floorY).toFixed(2)} m`);
        sawCeiling = true;
      }
    }
  }
  assert.ok(sawInwardLeftWall, 'Expected inward-facing left wall normals (+Z)');
  assert.ok(sawInwardRightWall, 'Expected inward-facing right wall normals (-Z)');
  assert.ok(sawCeiling, 'Expected downward-facing ceiling normals (-Y)');
});

test('túneles fuera del tile no generan geometría basura', () => {
  const tun = makeSeg(301, [1000, 1180], [1000, 1000], { widthM: 8.0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const profile = solveTunnelChainProfile(chains[0], portals, () => 100);

  const built = buildTunnelGeometryExperimental({
    portals,
    profiles: [profile],
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: 500,
  });
  assert.equal(built.portalAndShellGeometry, null);
  assert.equal(built.floorGeometry, null);
  assert.equal(built.floorQuads.length, 0);
});

test('lowerTerrainAtTunnelPortalsExperimental rebaja solo la boca exterior y deja intacto el interior del túnel', () => {
  const tileSizeM = 100;
  const srcN = 51; // spacing = 2 m
  const spacingM = tileSizeM / (srcN - 1);
  const rawHeights = new Float32Array(srcN * srcN);
  rawHeights.fill(108);

  // Sin portales devuelve exactamente la misma referencia
  const untouched = lowerTerrainAtTunnelPortalsExperimental({
    heightsY: rawHeights,
    srcN,
    tileSizeM,
    spacingM,
    portals: [],
    profiles: [],
    tileCenterX: 0,
    tileCenterZ: 0,
  });
  assert.equal(untouched, rawHeights);

  // Túnel recto desde x=0 (portal) hacia +X (interior hasta x=40)
  const tun = makeSeg(401, [0, 40], [0, 0], { widthM: 8.0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const westPortal = portals.find((p) => p.x === 0 && p.z === 0)!;
  assert.ok(westPortal);
  // Portal a cota 100 m mientras el terreno circundante está a 108 m
  const profile = solveTunnelChainProfile(chains[0], portals, () => 108, {
    sampleAnchorY: () => 100,
  });

  const lowered = lowerTerrainAtTunnelPortalsExperimental({
    heightsY: rawHeights,
    srcN,
    tileSizeM,
    spacingM,
    portals: [westPortal],
    profiles: [profile],
    tileCenterX: 0,
    tileCenterZ: 0,
  });
  assert.notEqual(lowered, rawHeights);

  const at = (lx: number, lz: number): number => {
    const c = Math.round((lx + tileSizeM * 0.5) / spacingM);
    const r = Math.round((lz + tileSizeM * 0.5) / spacingM);
    return lowered[r * srcN + c];
  };

  // Boca exterior (x = -2, z = 0) queda rebajada cerca de la cota del portal (~99.88 m)
  assert.ok(at(-2, 0) < 100.5, `Expected mouth lowered near portal Y, got ${at(-2, 0).toFixed(2)}`);
  // Transición exterior (x = -8, z = 0) queda intermedia entre 100 y 108
  assert.ok(at(-8, 0) > 100.5 && at(-8, 0) < 107.5, `Expected smooth exterior ramp, got ${at(-8, 0).toFixed(2)}`);
  // Lejos hacia afuera (x = -20, z = 0) no cambia
  assert.equal(at(-20, 0), 108);
  // Terreno sobre el interior del túnel (x = +4..+40) queda intacto
  assert.equal(at(4, 0), 108);
  assert.equal(at(20, 0), 108);
  assert.equal(at(40, 0), 108);
  // El buffer original no fue mutado
  assert.equal(rawHeights[Math.round(tileSizeM * 0.5 / spacingM) * srcN + Math.round((-2 + tileSizeM * 0.5) / spacingM)], 108);
});test('buildTerrainPortalCutoutPredicate omite la boca del portal y conserva el techo de montaña', () => {
  const tun = makeSeg(501, [0, 100], [0, 0], { widthM: 8.4, roadClass: 0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const westPortal = portals.find((p) => p.x === 0)!;
  const terrain = (wx: number) => 100 + wx * 0.4; // rampa empinada: 100 m en boca -> 140 m adentro

  const profile = solveTunnelChainProfile(chains[0], portals, terrain, {
    sampleAnchorY: () => 100,
  });
  const omit = buildTerrainPortalCutoutPredicate({
    portals: [westPortal],
    profiles: [profile],
    tileCenterX: 0,
    tileCenterZ: 0,
    spacingM: 4.0,
    sampleWorldTerrainY: terrain,
  });
  assert.ok(omit, 'Expected cutout predicate for real portal');
  // Triángulo exactamente en la boca (x=0..4, z=-2..2) debe omitirse
  assert.equal(omit(0, 100, -2, 4, 101.6, 0, 0, 100, 2), true);
  // Triángulo bien adentro bajo 30 m de montaña (x=70..74) debe conservarse
  assert.equal(omit(70, 128, -2, 74, 129.6, 0, 70, 128, 2), false);
});

test('túnel somero (cut-and-cover) emite revestimiento exterior y muro frontal (headwall) válido', () => {
  const tun = makeSeg(601, [0, 60], [0, 0], { widthM: 8.4, roadClass: 0 });
  const chains = buildTunnelChains([tun]);
  const portals = detectTunnelPortals(chains, [tun]);
  const westPortal = portals.find((p) => p.x === 0)!;
  const terrain = (wx: number) => 100 + wx * 0.35; // sobresale en x=0..18, ladera sube por encima del dintel

  const profile = solveTunnelChainProfile(chains[0], portals, terrain, {
    sampleAnchorY: () => 102,
  });
  const built = buildTunnelGeometryExperimental({
    portals: [westPortal],
    profiles: [profile],
    tileCenterX: 0,
    tileCenterZ: 0,
    tileSizeM: 500,
    sampleTerrainY: terrain,
  });
  assertValidGeometry(built.portalAndShellGeometry, 'shallowShell');
  const sp = built.portalAndShellGeometry!.positions;
  const sn = built.portalAndShellGeometry!.normals;
  let sawOuterRoofUp = false;
  for (let i = 0; i < sp.length; i += 9) {
    const cx = (sp[i] + sp[i + 3] + sp[i + 6]) / 3;
    const cy = (sp[i + 1] + sp[i + 4] + sp[i + 7]) / 3;
    if (cx > 2 && cx < 14 && cy > 107.0 && sn[i + 1] > 0.9) sawOuterRoofUp = true;
  }
  assert.ok(sawOuterRoofUp, 'Expected outward-facing concrete roof (+Y) on shallow tunnel mouth');
});

test('Túnel de Occidente (5_18) despeja ambos portales en raycast 3D y conserva techo de montaña', async () => {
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
  const load = async (k: string) => {
    if (!manifest.tiles[k]) return null;
    const [tb, hb] = await Promise.all([
      fetchPack(`/maps/aburra/tiles/t_${k}.json.gz`),
      fetchPack(`/maps/aburra/tiles/h_${k}.bin.gz`),
    ]);
    return {
      tile: await decodeTileBytes(tb),
      grid: await decodeHeightBytes(hb, sps, manifest.heightBase),
    };
  };
  const cur = (await load('5_18'))!;
  const dirs: [string, number, number][] = [
    ['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0],
    ['nw', -1, -1], ['ne', 1, -1], ['sw', -1, 1], ['se', 1, 1],
  ];
  const ng: Record<string, any> = {};
  const nt: Record<string, TileData> = {};
  for (const [name, dx, dz] of dirs) {
    const nb = await load(`${5 + dx}_${18 + dz}`);
    if (nb) { ng[name] = nb.grid; nt[name] = nb.tile; }
  }
  const bundle = buildTileNearGeometryBundle(
    cur.tile, cur.grid, manifest.tileSize, manifest.heightSpacing,
    ng, graph, nt, null, 'clasico', false, true
  );
  const toMesh = (geom: { positions: Float32Array; indices?: Uint32Array | Uint16Array } | null | undefined) => {
    if (!geom || geom.positions.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(geom.positions, 3));
    if (geom.indices) g.setIndex(new THREE.BufferAttribute(geom.indices, 1));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  };
  const terrainM = toMesh(bundle.terrain);
  const portalM = toMesh(bundle.tunnelPortals);
  const retM = toMesh(bundle.retainingWalls);
  const swM = toMesh(bundle.sidewalks);
  const rc = new THREE.Raycaster();
  const cx = cur.tile.centerX;
  const cz = cur.tile.centerZ;
  const portals = bundle.tunnelDiagnostics!.portals;
  assert.equal(portals.length, 2);

  for (const p of portals) {
    const lx = p.x - cx;
    const lz = p.z - cz;
    const rx = -p.dirZ;
    const rz = p.dirX;
    const py = p.solvedY!;
    for (const lat of [-3, 0, 3]) {
      for (const h of [1.6, 4.0]) {
        rc.set(
          new THREE.Vector3(lx - p.dirX * 12 + rx * lat, py + h, lz - p.dirZ * 12 + rz * lat),
          new THREE.Vector3(p.dirX, 0, p.dirZ)
        );
        rc.near = 0;
        rc.far = 42;
        for (const [label, m] of [['terrain', terrainM], ['portal', portalM], ['retWalls', retM], ['sidewalks', swM]] as const) {
          const hits = m ? rc.intersectObject(m, false).length : 0;
          assert.equal(hits, 0, `Portal ${p.id} blocked by ${label} at lat=${lat}, h=${h}`);
        }
      }
    }
    rc.set(new THREE.Vector3(lx + p.dirX * 80, py + 2, lz + p.dirZ * 80), new THREE.Vector3(0, 1, 0));
    rc.near = 0;
    rc.far = 200;
    assert.ok(terrainM && rc.intersectObject(terrainM, false).length > 0, `Expected mountain roof above ${p.id} at +80m`);
  }
});
