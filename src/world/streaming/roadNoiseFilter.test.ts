import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { filterRoadNoise, type RoadNoiseCategory } from './roadNoiseFilter';
import { parseMapPack, readMapPackEntryCopy, resolvePackTarget } from './mapPacks';
import { parseTileData } from './aburraReaders';
import type { AburraManifest, RenderRoad, TileData } from './types';

function makeRoad(
  osmId: number,
  ptsM: ReadonlyArray<[number, number]>,
  overrides: Partial<RenderRoad> = {}
): RenderRoad {
  const ptsDm: number[] = [];
  for (const [x, z] of ptsM) {
    ptsDm.push(Math.round(x * 10), Math.round(z * 10));
  }
  return {
    osmId,
    roadClass: 4,
    widthM: 4,
    oneway: 0,
    name: '',
    bridge: false,
    tunnel: false,
    layer: 0,
    ptsDm,
    ...overrides,
  };
}

function makeTile(centerX: number, centerZ: number, renderRoads: RenderRoad[]): TileData {
  return {
    tileId: `${Math.round(centerX / 500)}_${Math.round(centerZ / 500)}`,
    ix: Math.round(centerX / 500),
    iz: Math.round(centerZ / 500),
    centerX,
    centerZ,
    buildings: [],
    renderRoads,
    graphEdges: [],
    water: [],
    green: [],
    plazas: [],
    rail: [],
    pois: [],
    trees: [],
    streetLamps: [],
    trafficSignals: [],
    crossings: [],
    boundaryGrid: null,
  } as unknown as TileData;
}

function runUnitTests(): void {
  // 1. Always preserves cls=0..3, cls=5, bridges, tunnels, layer!=0, named roads, negative osmId, and editedOsmIds
  {
    const roads: RenderRoad[] = [
      makeRoad(10, [[0, 0], [10, 0]], { roadClass: 0 }),
      makeRoad(11, [[0, 20], [10, 20]], { roadClass: 1 }),
      makeRoad(12, [[0, 40], [10, 40]], { roadClass: 2 }),
      makeRoad(13, [[0, 60], [10, 60]], { roadClass: 3 }),
      makeRoad(14, [[0, 80], [10, 80]], { roadClass: 5 }),
      makeRoad(15, [[0, 100], [10, 100]], { roadClass: 4, bridge: true }),
      makeRoad(16, [[0, 120], [10, 120]], { roadClass: 4, tunnel: true }),
      makeRoad(17, [[0, 140], [10, 140]], { roadClass: 4, layer: 1 }),
      makeRoad(18, [[0, 160], [10, 160]], { roadClass: 4, name: 'Acceso Colegio' }),
      makeRoad(-42, [[0, 180], [10, 180]], { roadClass: 4 }), // created in Lab Mode
      makeRoad(19, [[0, 200], [10, 200]], { roadClass: 4 }), // protected by editedOsmIds
      makeRoad(20, [[50, 0], [65, 0]], { roadClass: 4 }), // genuine floating orphan -> removed
    ];
    const res = filterRoadNoise(roads, { editedOsmIds: new Set([19]) });
    assert.equal(res.removedOsmIds.has(20), true, 'floating orphan should be removed');
    for (const keepId of [10, 11, 12, 13, 14, 15, 16, 17, 18, -42, 19]) {
      assert.equal(res.removedOsmIds.has(keepId), false, `road ${keepId} must be preserved`);
    }
  }

  // 2. Short dead-end stub removed when free end is inside tile, kept when crossing border into neighbor
  {
    const main = makeRoad(100, [[0, -200], [0, 200]], { roadClass: 3 });
    const stub = makeRoad(101, [[0, 0], [9, 0]], { roadClass: 4 }); // 9 m dead-end
    const longDeadEnd = makeRoad(102, [[0, 50], [40, 50]], { roadClass: 4 }); // 40 m -> keep
    const res = filterRoadNoise([main, stub, longDeadEnd], { tileCenterX: 0, tileCenterZ: 0, tileSizeM: 500 });
    assert.equal(res.removedOsmIds.has(101), true, '9m dead-end stub should be removed');
    assert.equal(res.removedOsmIds.has(102), false, '40m dead-end should be preserved');
  }

  // 3. Cross-border service road connected to a cls=3 road in neighbor tile is preserved
  {
    const localRoad = makeRoad(201, [[200, 0], [250, 0]], { roadClass: 4 });
    const neighborMain = makeRoad(202, [[-200, -100], [-200, 100]], { roadClass: 3 });
    const neighborCont = makeRoad(201, [[-250, 0], [-200, 0]], { roadClass: 4 });
    const neighborTile = makeTile(500, 0, [neighborMain, neighborCont]);
    const res = filterRoadNoise([localRoad], {
      tileCenterX: 0,
      tileCenterZ: 0,
      tileSizeM: 500,
      neighborTiles: [neighborTile],
    });
    assert.equal(res.removedOsmIds.size, 0, 'cross-border road connected to neighbor main road must stay');
  }

  // 4. Isolated cls=4-only component inside tile is removed when surrounded by empty neighbor context
  {
    const a = makeRoad(301, [[-40, -40], [0, -40]], { roadClass: 4 });
    const b = makeRoad(302, [[0, -40], [0, 0]], { roadClass: 4 });
    const c = makeRoad(303, [[0, 0], [-40, 0]], { roadClass: 4 });
    const res = filterRoadNoise([a, b, c], {
      tileCenterX: 0,
      tileCenterZ: 0,
      tileSizeM: 500,
      neighborTiles: [makeTile(500, 0, [])],
    });
    assert.equal(res.removedOsmIds.size, 3, 'isolated cls=4 component should be removed');
    for (const d of res.decisions) {
      assert.equal(d.category, 'isolated_component');
    }
  }

  // 5. Dense parallel parking comb (>= 3 parallel unnamed cls=4 aisles not touching cls=0..3)
  {
    const feederA = makeRoad(400, [[-30, -30], [-30, 30]], { roadClass: 4 });
    const feederB = makeRoad(401, [[10, -30], [10, 30]], { roadClass: 4 });
    const aisle1 = makeRoad(402, [[-30, -10], [10, -10]], { roadClass: 4 });
    const aisle2 = makeRoad(403, [[-30, -2], [10, -2]], { roadClass: 4 });
    const aisle3 = makeRoad(404, [[-30, 6], [10, 6]], { roadClass: 4 });
    const main = makeRoad(405, [[-30, -100], [-30, -30]], { roadClass: 3 });
    const res = filterRoadNoise([main, feederA, feederB, aisle1, aisle2, aisle3], {
      tileCenterX: 0,
      tileCenterZ: 0,
      tileSizeM: 500,
    });
    assert.equal(res.removedOsmIds.has(402), true);
    assert.equal(res.removedOsmIds.has(403), true);
    assert.equal(res.removedOsmIds.has(404), true);
    assert.equal(res.removedOsmIds.has(400), false, 'feeder road must stay');
    assert.equal(res.removedOsmIds.has(401), false, 'feeder road must stay');
    assert.equal(res.removedOsmIds.has(405), false, 'main road must stay');
  }

  // 6. Parking comb touching cls=0..3 directly is preserved (never deletes real street accesses)
  {
    const main = makeRoad(500, [[-30, -30], [-30, 30]], { roadClass: 3 });
    const r1 = makeRoad(501, [[-30, -10], [10, -10]], { roadClass: 4 });
    const r2 = makeRoad(502, [[-30, -2], [10, -2]], { roadClass: 4 });
    const r3 = makeRoad(503, [[-30, 6], [10, 6]], { roadClass: 4 });
    const res = filterRoadNoise([main, r1, r2, r3], {
      tileCenterX: 0,
      tileCenterZ: 0,
      tileSizeM: 500,
    });
    assert.equal(res.removedOsmIds.size, 0, 'cls=4 roads touching cls=3 directly must stay');
  }

  // 7. Dangling tail trimming (free overshoot <= 10 m after last intersection)
  {
    const crossA = makeRoad(600, [[-20, -20], [-20, 20]], { roadClass: 3 });
    const crossB = makeRoad(601, [[10, -20], [10, 20]], { roadClass: 3 });
    const service = makeRoad(602, [[-20, 0], [16, 0]], { roadClass: 4 }); // 6m overshoot past crossB
    const res = filterRoadNoise([crossA, crossB, service], {
      tileCenterX: 0,
      tileCenterZ: 0,
      tileSizeM: 500,
    });
    assert.equal(res.removedOsmIds.has(602), false);
    assert.equal(res.trimmedOsmIds.has(602), true);
    const kept = res.roads.find((r) => r.osmId === 602)!;
    assert.equal(kept.ptsDm[kept.ptsDm.length - 2], 100, 'tail should stop at x=10m (100dm)');
  }

  // 8. Disabled master override leaves array intact
  {
    const stub = makeRoad(700, [[0, 0], [5, 0]], { roadClass: 4 });
    const res = filterRoadNoise([stub], { enabled: false });
    assert.equal(res.roads.length, 1);
    assert.equal(res.removedOsmIds.size, 0);
  }

  console.log('Unit tests (8/8): PASS');
}

function runRealDataDryRun(): void {
  const manifestPath = path.resolve('public/maps/aburra/manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.log('Skipping real-data dry run (manifest.json missing).');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as AburraManifest;
  const packCache = new Map<string, ReturnType<typeof parseMapPack> | null>();

  const loadTile = (id: string): TileData | null => {
    if (!manifest.tiles[id]) return null;
    const loc = resolvePackTarget(`/maps/aburra/tiles/t_${id}.json.gz`, manifest.packLayout);
    if (!loc) return null;
    let pack = packCache.get(loc.packUrl);
    if (pack === undefined) {
      const fp = path.resolve('public' + loc.packUrl);
      if (!fs.existsSync(fp)) {
        packCache.set(loc.packUrl, null);
        return null;
      }
      try {
        pack = parseMapPack(new Uint8Array(fs.readFileSync(fp)));
      } catch {
        pack = null;
      }
      packCache.set(loc.packUrl, pack);
    }
    if (!pack) return null;
    const entry = readMapPackEntryCopy(pack, loc.entryName);
    if (!entry) return null;
    const raw = entry[0] === 0x1f && entry[1] === 0x8b ? zlib.gunzipSync(entry) : entry;
    return parseTileData(JSON.parse(Buffer.from(raw).toString('utf8')));
  };

  const loadNeighbors = (id: string): TileData[] => {
    const [ix, iz] = id.split('_').map(Number);
    const out: TileData[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        const nt = loadTile(`${ix + dx}_${iz + dz}`);
        if (nt) out.push(nt);
      }
    }
    return out;
  };

  // Compare against manual edits in public/maps/aburra/edits/11_63.json
  const t1163 = loadTile('11_63');
  if (t1163) {
    const nb1163 = loadNeighbors('11_63');
    const res1163 = filterRoadNoise(t1163.renderRoads, {
      tileCenterX: t1163.centerX,
      tileCenterZ: t1163.centerZ,
      tileSizeM: manifest.tileSize,
      neighborTiles: nb1163,
    });
    const edits1163 = JSON.parse(fs.readFileSync('public/maps/aburra/edits/11_63.json', 'utf8')) as {
      deletedRoadIds: Array<{ osmId: number }>;
      modifiedRoads: Array<{ osmId: number }>;
    };
    const manualDel = new Set(edits1163.deletedRoadIds.map((d) => d.osmId));
    const manualMod = new Set(edits1163.modifiedRoads.map((m) => m.osmId));
    const autoDel = res1163.removedOsmIds;
    const matchedDel = [...manualDel].filter((id) => autoDel.has(id));
    const missedDel = [...manualDel].filter((id) => !autoDel.has(id));
    const extraDel = [...autoDel].filter((id) => !manualDel.has(id) && !manualMod.has(id));
    console.log('=== DRY RUN 11_63 vs manual edits/11_63.json ===');
    console.log({
      manualDeleted: manualDel.size,
      autoDeleted: autoDel.size,
      matchedDeleted: matchedDel,
      missedDeleted: missedDel,
      autoRemovedManualMod: [...manualMod].filter((id) => autoDel.has(id)),
      extraDeleted: extraDel,
      trimmed: [...res1163.trimmedOsmIds],
    });
    console.log('Decisions 11_63:', res1163.decisions);
  }

  // Check 9_63 (Parque Principal de Caldas)
  const t963 = loadTile('9_63');
  if (t963) {
    const nb963 = loadNeighbors('9_63');
    const res963 = filterRoadNoise(t963.renderRoads, {
      tileCenterX: t963.centerX,
      tileCenterZ: t963.centerZ,
      tileSizeM: manifest.tileSize,
      neighborTiles: nb963,
    });
    console.log('=== DRY RUN 9_63 (Parque Principal de Caldas) ===');
    console.log({
      totalRoads: t963.renderRoads.length,
      removed: res963.removedOsmIds.size,
      trimmed: res963.trimmedOsmIds.size,
      removedLenM: Number(res963.removedLengthM.toFixed(1)),
      trimmedLenM: Number(res963.trimmedLengthM.toFixed(1)),
      decisions: res963.decisions,
    });
  }

  // Representative 50-tile sample
  const richIds = Object.keys(manifest.tiles)
    .sort()
    .filter((id) => manifest.tiles[id].roads > 40);
  const step = Math.max(1, Math.floor(richIds.length / 50));
  const sampleIds = new Set<string>(['11_63', '9_63']);
  for (let i = 0; i < richIds.length; i += step) sampleIds.add(richIds[i]);

  const byCat: Record<RoadNoiseCategory, { count: number; lenM: number; examples: string[] }> = {
    floating_orphan: { count: 0, lenM: 0, examples: [] },
    short_dead_end: { count: 0, lenM: 0, examples: [] },
    isolated_component: { count: 0, lenM: 0, examples: [] },
    parking_comb_aisle: { count: 0, lenM: 0, examples: [] },
    trimmed_tail: { count: 0, lenM: 0, examples: [] },
  };
  let totalTiles = 0;
  let totalCls4 = 0;
  let totalRemoved = 0;
  let totalTrimmed = 0;
  let totalRemovedLenM = 0;
  let totalTrimmedLenM = 0;

  for (const id of sampleIds) {
    const t = loadTile(id);
    if (!t) continue;
    totalTiles++;
    totalCls4 += t.renderRoads.filter((r) => r.roadClass === 4).length;
    const res = filterRoadNoise(t.renderRoads, {
      tileCenterX: t.centerX,
      tileCenterZ: t.centerZ,
      tileSizeM: manifest.tileSize,
      neighborTiles: loadNeighbors(id),
    });
    totalRemoved += res.removedOsmIds.size;
    totalTrimmed += res.trimmedOsmIds.size;
    totalRemovedLenM += res.removedLengthM;
    totalTrimmedLenM += res.trimmedLengthM;
    for (const d of res.decisions) {
      const slot = byCat[d.category];
      slot.count++;
      slot.lenM += d.action === 'remove' ? d.origLengthM : d.origLengthM - d.keptLengthM;
      if (slot.examples.length < 4) {
        slot.examples.push(`${id}:${d.osmId}(${d.origLengthM.toFixed(1)}m->${d.keptLengthM.toFixed(1)}m)`);
      }
    }
  }

  console.log('=== DRY RUN 50-TILE SAMPLE ===');
  console.log({
    totalTiles,
    totalCls4,
    totalRemoved,
    totalTrimmed,
    removedPctOfCls4: totalCls4 > 0 ? Number(((totalRemoved / totalCls4) * 100).toFixed(1)) : 0,
    totalRemovedLenM: Number(totalRemovedLenM.toFixed(1)),
    totalTrimmedLenM: Number(totalTrimmedLenM.toFixed(1)),
    byCategory: Object.fromEntries(
      Object.entries(byCat).map(([k, v]) => [
        k,
        { count: v.count, lenM: Number(v.lenM.toFixed(1)), examples: v.examples },
      ])
    ),
  });
}

runUnitTests();
runRealDataDryRun();
