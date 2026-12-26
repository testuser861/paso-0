import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
  type RoadNetworkMode,
  type TileNearGeometryBundle,
} from '../../src/world/streaming/aburraGeometry';
import {
  auditBorderPair,
  auditTileBundle,
  type AuditViolationMarker,
  type BorderAuditResult,
  type InvariantId,
  type TileAuditResult,
  type TileInvariantCounts,
} from '../../src/world/streaming/redVialAudit';
import {
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  computeRequiredBridgeWorldBBox,
  type BridgeImpossibleEntry,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedBridgeGroup,
} from '../../src/world/streaming/bridgeSolver';
import { decodeHeightBytes, decodeTileBytes } from '../../src/world/streaming/aburraReaders';
import { GEOMETRY_GENERATOR_VERSION } from '../../src/world/streaming/geometryCache';
import { createPackAwareFetchBytes } from '../../src/world/streaming/mapPacks';
import { TileStreamer } from '../../src/world/streaming/TileStreamer';
import type { DecodedHeightGrid, TileData } from '../../src/world/streaming/types';
import {
  compararContraBase,
  esPeorPuntoQue,
  formatearComparacion,
  type BaseAuditoria,
  type CoordEjemplo,
  type MetricId,
  type ToleranciasComparacionFile,
} from './comparar';

interface ThresholdEntry {
  nombre: string;
  metrica: string;
  operador: '<=' | '>=';
  umbral: number;
}

interface ThresholdsFile {
  invariantes: Record<InvariantId, ThresholdEntry>;
}

interface ControlPoint {
  tile: string;
  x: number;
  z: number;
  invariantes: InvariantId[];
}

interface ControlPointsFile {
  radio_m: number;
  puntos: ControlPoint[];
}

interface ControlPointReport {
  tile: string;
  x: number;
  z: number;
  vigilados: InvariantId[];
  fallan_en_radio: InvariantId[];
  vigilados_ok: boolean;
  total_violaciones_radio: number;
}

const args = process.argv.slice(2);
const mode: 'muestra' | 'completo' = args.includes('--completo') ? 'completo' : 'muestra';
const roadModeArgIdx = args.findIndex((a) => a === '--modo' || a.startsWith('--modo='));
const rawRoadMode =
  roadModeArgIdx >= 0
    ? args[roadModeArgIdx].startsWith('--modo=')
      ? args[roadModeArgIdx].slice('--modo='.length)
      : args[roadModeArgIdx + 1]
    : 'clasico';
const roadMode: RoadNetworkMode =
  rawRoadMode === 'hibrido' ? 'hibrido' : rawRoadMode === 'skylines' ? 'skylines' : 'clasico';
const experimentalFlag = args.includes('--experimental');
const soloArgIdx = args.findIndex((a) => a === '--solo' || a.startsWith('--solo='));
const rawSolo =
  soloArgIdx >= 0
    ? args[soloArgIdx].startsWith('--solo=')
      ? args[soloArgIdx].slice('--solo='.length)
      : args[soloArgIdx + 1]
    : '';
const soloMetricSet: Set<MetricId> | null = rawSolo
  ? new Set(
      rawSolo
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .map((s): MetricId | null => {
          if (/^I([1-9]|1[0-6])$/.test(s)) return s as InvariantId;
          if (s === 'I2_PUENTES' || s === 'I2PUENTES' || s === 'I2P') {
            return 'i2_puentes';
          }
          if (s === 'PUENTES_IMPOSIBLES' || s === 'PUENTESIMPOSIBLES' || s === 'PUENTES') {
            return 'puentes_imposibles';
          }
          return null;
        })
        .filter((s): s is MetricId => s !== null)
    )
  : null;
const summaryOnly = args.includes('--resumen');
const saveBase = args.includes('--guardar-base');
const compareBase = args.includes('--comparar');
const printHuella = args.includes('--huella');
const wantInv = (id: InvariantId): boolean => !soloMetricSet || soloMetricSet.has(id);

interface TileHuella {
  terreno: string;
  calzadas: string;
  cruces: string;
  andenes: string;
  marcas: string;
  muros: string;
  puentes: string;
  total: string;
}

function hashArrayLike(hash: crypto.Hash, label: string, arr: ArrayBufferView | null | undefined): void {
  hash.update(label);
  if (!arr) {
    hash.update(':null;');
    return;
  }
  hash.update(`:${arr.byteLength}:`);
  hash.update(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  hash.update(';');
}

function hashGeoBuffer(
  geo:
    | {
        positions: Float32Array;
        normals?: Float32Array;
        colors?: Float32Array;
        uvs?: Float32Array;
        indices?: Uint32Array | Uint16Array;
      }
    | null
    | undefined
): string {
  const h = crypto.createHash('sha256');
  if (!geo) {
    h.update('null');
    return h.digest('hex').slice(0, 16);
  }
  hashArrayLike(h, 'pos', geo.positions);
  hashArrayLike(h, 'nrm', geo.normals);
  hashArrayLike(h, 'col', geo.colors);
  hashArrayLike(h, 'uv', geo.uvs);
  hashArrayLike(h, 'idx', geo.indices);
  return h.digest('hex').slice(0, 16);
}

function computeTileHuella(bundle: TileNearGeometryBundle): TileHuella {
  const terreno = hashGeoBuffer(bundle.terrain);
  const calzadas = hashGeoBuffer(bundle.roads);
  const cruces = hashGeoBuffer(bundle.intersections);
  const andenes = hashGeoBuffer(bundle.sidewalks);
  const marcas = hashGeoBuffer(bundle.roadMarkings);
  const muros = hashGeoBuffer(bundle.retainingWalls);
  const puentes = hashGeoBuffer(bundle.bridges);
  const total = crypto
    .createHash('sha256')
    .update(`${terreno}|${calzadas}|${cruces}|${andenes}|${marcas}|${muros}|${puentes}`)
    .digest('hex')
    .slice(0, 16);
  return { terreno, calzadas, cruces, andenes, marcas, muros, puentes, total };
}

const ROOT = process.cwd();
const MAPS_ROOT = path.join(ROOT, 'public/maps/aburra');
const UMBRALES_PATH = path.join(ROOT, 'tools/red-vial/umbrales.json');
const PUNTOS_PATH = path.join(ROOT, 'tools/red-vial/puntos-control.json');
const TOLERANCIAS_PATH = path.join(ROOT, 'tools/red-vial/tolerancias-comparacion.json');
const BASE_PATH = path.join(
  ROOT,
  'tools/red-vial',
  experimentalFlag ? 'base-experimental.json' : 'base-clasico.json'
);
const OUT_DIR = path.join(ROOT, 'docs/aburra/auditoria');

const umbrales = JSON.parse(fs.readFileSync(UMBRALES_PATH, 'utf8')) as ThresholdsFile;
const puntosCfg = JSON.parse(fs.readFileSync(PUNTOS_PATH, 'utf8')) as ControlPointsFile;

function parseKey(key: string): [number, number] {
  const i = key.indexOf('_');
  return [Number(key.slice(0, i)), Number(key.slice(i + 1))];
}

function makeStreamer(): TileStreamer {
  return new TileStreamer({
    baseUrl: '/maps/aburra',
    preset: 'high',
    disableWorker: true,
    fetchBytes: async (url) => {
      const rel = url.replace(/^\/maps\/aburra\//, '');
      const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });
}

const packAwareDiskFetch = createPackAwareFetchBytes(async (url) => {
  const rel = url.replace(/^\/maps\/aburra\//, '');
  const buf = fs.readFileSync(path.join(MAPS_ROOT, rel));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});
const offRingTileCache = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();
const auditBridgeGroupCache = new Map<string, SolvedBridgeGroup>();
const auditExperimentalBridgeGroupCache = new Map<string, SolvedBridgeGroup>();

async function loadRawTileAndGrid(
  streamer: TileStreamer,
  key: string
): Promise<{ tile: TileData; grid: DecodedHeightGrid } | null> {
  const st = streamer.getTile(key);
  const sg = streamer.getHeightGrid(key);
  if (st && sg) return { tile: st, grid: sg };
  const hit = offRingTileCache.get(key);
  if (hit) {
    offRingTileCache.delete(key);
    offRingTileCache.set(key, hit);
    return hit;
  }
  const m = streamer.getManifest()!;
  if (!m.tiles[key]) return null;
  try {
    const samplesPerSide = Math.round(m.tileSize / m.heightSpacing) + 1;
    const [tb, hb] = await Promise.all([
      packAwareDiskFetch(`/maps/aburra/tiles/t_${key}.json.gz`),
      packAwareDiskFetch(`/maps/aburra/tiles/h_${key}.bin.gz`),
    ]);
    const [tile, grid] = await Promise.all([
      decodeTileBytes(tb),
      decodeHeightBytes(hb, samplesPerSide, m.heightBase),
    ]);
    const entry = { tile, grid };
    offRingTileCache.set(key, entry);
    while (offRingTileCache.size > 128) {
      const oldest = offRingTileCache.keys().next().value;
      if (oldest === undefined) break;
      offRingTileCache.delete(oldest);
    }
    return entry;
  } catch {
    return null;
  }
}

async function buildAuditBridgeContext(
  streamer: TileStreamer,
  key: string,
  tile: TileData,
  grid: DecodedHeightGrid,
  neighbors: NeighborHeightGrids,
  neighborTiles: NeighborTileData
): Promise<BridgeWorldContext | null> {
  const neighborEntries: Array<{ tile: TileData; centerX: number; centerZ: number }> = [];
  const nDirs: Array<keyof NeighborTileData> = ['north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se'];
  for (let i = 0; i < nDirs.length; i++) {
    const nt = neighborTiles[nDirs[i]];
    if (nt) neighborEntries.push({ tile: nt, centerX: nt.centerX, centerZ: nt.centerZ });
  }
  const reqBbox = computeRequiredBridgeWorldBBox(tile, tile.centerX, tile.centerZ, undefined, neighborEntries);
  if (!reqBbox) return null;
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const ixMin = Math.max(0, Math.floor((reqBbox.minX - m.gridOriginXZ.minX) / ts));
  const ixMax = Math.min(m.cols - 1, Math.floor((reqBbox.maxX - m.gridOriginXZ.minX) / ts));
  const izMin = Math.max(0, Math.floor((reqBbox.minZ - m.gridOriginXZ.minZ) / ts));
  const izMax = Math.min(m.rows - 1, Math.floor((reqBbox.maxZ - m.gridOriginXZ.minZ) / ts));

  const tilesMap = new Map<string, BridgeWorldTileEntry>();
  tilesMap.set(key, { key, centerX: tile.centerX, centerZ: tile.centerZ, tile, grid });
  const dirs: Array<keyof NeighborTileData & keyof NeighborHeightGrids> = [
    'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
  ];
  for (let i = 0; i < dirs.length; i++) {
    const d = dirs[i];
    const nt = neighborTiles[d];
    const ng = neighbors[d];
    if (!nt || !ng) continue;
    const nk = nt.id || `${nt.ix}_${nt.iz}`;
    tilesMap.set(nk, { key: nk, centerX: nt.centerX, centerZ: nt.centerZ, tile: nt, grid: ng });
  }
  const toFetch: string[] = [];
  for (let iz = izMin; iz <= izMax; iz++) {
    for (let ix = ixMin; ix <= ixMax; ix++) {
      const k = `${ix}_${iz}`;
      if (tilesMap.has(k) || !m.tiles[k]) continue;
      toFetch.push(k);
    }
  }
  if (toFetch.length > 0) {
    const loaded = await Promise.all(toFetch.map((k) => loadRawTileAndGrid(streamer, k)));
    for (let i = 0; i < toFetch.length; i++) {
      const entry = loaded[i];
      if (!entry) continue;
      tilesMap.set(toFetch[i], {
        key: toFetch[i],
        centerX: entry.tile.centerX,
        centerZ: entry.tile.centerZ,
        tile: entry.tile,
        grid: entry.grid,
      });
    }
  }
  const activeBridgeCache = experimentalFlag ? auditExperimentalBridgeGroupCache : auditBridgeGroupCache;
  while (activeBridgeCache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
    const oldest = activeBridgeCache.keys().next().value;
    if (oldest === undefined) break;
    activeBridgeCache.delete(oldest);
  }
  return {
    tiles: tilesMap,
    tileSizeM: ts,
    heightSpacingM: m.heightSpacing,
    globalGraph: streamer.getGraph(),
    groupCache: activeBridgeCache,
  };
}

async function loadBundleForKey(
  streamer: TileStreamer,
  key: string
): Promise<{ tile: TileData; grid: DecodedHeightGrid; neighbors: NeighborHeightGrids; bundle: TileNearGeometryBundle } | null> {
  const m = streamer.getManifest()!;
  if (!m.tiles[key]) return null;
  const [tx, tz] = parseKey(key);
  const ts = m.tileSize;
  streamer.update(m.gridOriginXZ.minX + (tx + 0.5) * ts, m.gridOriginXZ.minZ + (tz + 0.5) * ts, 0, 0, false);
  await streamer.waitForIdle();
  const tile = streamer.getTile(key);
  const grid = streamer.getHeightGrid(key);
  if (!tile || !grid) return null;
  const neighbors: NeighborHeightGrids = {
    north: streamer.getHeightGrid(`${tx}_${tz - 1}`),
    south: streamer.getHeightGrid(`${tx}_${tz + 1}`),
    west: streamer.getHeightGrid(`${tx - 1}_${tz}`),
    east: streamer.getHeightGrid(`${tx + 1}_${tz}`),
    nw: streamer.getHeightGrid(`${tx - 1}_${tz - 1}`),
    ne: streamer.getHeightGrid(`${tx + 1}_${tz - 1}`),
    sw: streamer.getHeightGrid(`${tx - 1}_${tz + 1}`),
    se: streamer.getHeightGrid(`${tx + 1}_${tz + 1}`),
  };
  const neighborTiles: NeighborTileData = {
    north: streamer.getTile(`${tx}_${tz - 1}`),
    south: streamer.getTile(`${tx}_${tz + 1}`),
    west: streamer.getTile(`${tx - 1}_${tz}`),
    east: streamer.getTile(`${tx + 1}_${tz}`),
    nw: streamer.getTile(`${tx - 1}_${tz - 1}`),
    ne: streamer.getTile(`${tx + 1}_${tz - 1}`),
    sw: streamer.getTile(`${tx - 1}_${tz + 1}`),
    se: streamer.getTile(`${tx + 1}_${tz + 1}`),
  };
  const extraBridgeCtx = await buildAuditBridgeContext(streamer, key, tile, grid, neighbors, neighborTiles);
  const bundle = buildTileNearGeometryBundle(
    tile,
    grid,
    ts,
    m.heightSpacing,
    neighbors,
    streamer.getGraph(),
    neighborTiles,
    extraBridgeCtx,
    roadMode,
    false,
    experimentalFlag
  );
  return { tile, grid, neighbors, bundle };
}

function addCounts(dst: TileInvariantCounts, src: TileInvariantCounts): void {
  dst.i2Violations += src.i2Violations;
  dst.i2Samples += src.i2Samples;
  dst.i2BorderViolations += src.i2BorderViolations;
  dst.i2BridgeViolations += src.i2BridgeViolations;
  dst.i2BridgeSamples += src.i2BridgeSamples;
  dst.i2BridgeBorderViolations += src.i2BridgeBorderViolations;
  dst.i3OverlapAreaM2 += src.i3OverlapAreaM2;
  dst.i3TotalSidewalkM2 += src.i3TotalSidewalkM2;
  dst.i4OverlapAreaM2 += src.i4OverlapAreaM2;
  dst.i5Violations += src.i5Violations;
  dst.i5LegMouthChecks += src.i5LegMouthChecks;
  dst.i5BridgeJoinChecks += src.i5BridgeJoinChecks;
  dst.i5SidewalkJoinChecks += src.i5SidewalkJoinChecks;
  dst.i6OkSamples += src.i6OkSamples;
  dst.i6TotalSamples += src.i6TotalSamples;
  dst.i7Violations += src.i7Violations;
  dst.i7BridgeOverRoad += src.i7BridgeOverRoad;
  dst.i7BridgeOverWater += src.i7BridgeOverWater;
  dst.i7TunnelClearance += src.i7TunnelClearance;
  dst.i7UnjustifiedHighBridges += src.i7UnjustifiedHighBridges;
  dst.i8Violations += src.i8Violations;
  dst.i8EndpointsChecked += src.i8EndpointsChecked;
  dst.i9Violations += src.i9Violations;
  dst.i10Violations += src.i10Violations;
  dst.i10WallsTotal += src.i10WallsTotal;
  dst.i10BorderWings += src.i10BorderWings;
  dst.i10ShortWalls += src.i10ShortWalls;
  dst.i10CrossingWalls += src.i10CrossingWalls;
  dst.i10FarWalls += src.i10FarWalls;
  dst.i11Violations += src.i11Violations;
  dst.i11SteepWaterTris += src.i11SteepWaterTris;
  dst.i11WaterTrisTotal += src.i11WaterTrisTotal;
  dst.i11WaterOverRoad += src.i11WaterOverRoad;
  dst.i12OverlapAreaM2 += src.i12OverlapAreaM2;
  dst.i12ViolatingBuildings += src.i12ViolatingBuildings;
  dst.i12TotalBuildings += src.i12TotalBuildings;
  dst.i12BridgeBuildings += src.i12BridgeBuildings;
  dst.i13Violations += src.i13Violations;
  dst.i13FootpathHeightViol += src.i13FootpathHeightViol;
  dst.i13Class5InRoads += src.i13Class5InRoads;
  dst.i13Class5Walls += src.i13Class5Walls;
  dst.i14Violations += src.i14Violations;
  dst.i14NanCount += src.i14NanCount;
  dst.i14DegenerateTris += src.i14DegenerateTris;
  dst.i14DownwardNormals += src.i14DownwardNormals;
  dst.i14SelfIntersectingJunctions += src.i14SelfIntersectingJunctions;
  dst.i15DrawnLengthM += src.i15DrawnLengthM;
  dst.i15OsmLengthM += src.i15OsmLengthM;
  dst.i16UrbanWindowCount += src.i16UrbanWindowCount;
  dst.i16DsmStdDevSum += src.i16DsmStdDevSum;
  dst.i16DtmWindowCount += src.i16DtmWindowCount;
  dst.i16DtmStdDevSum += src.i16DtmStdDevSum;
}

function emptyTotals(): TileInvariantCounts {
  return {
    i2Violations: 0,
    i2Samples: 0,
    i2BorderViolations: 0,
    i2BridgeViolations: 0,
    i2BridgeSamples: 0,
    i2BridgeBorderViolations: 0,
    i3OverlapAreaM2: 0,
    i3TotalSidewalkM2: 0,
    i4OverlapAreaM2: 0,
    i5Violations: 0,
    i5LegMouthChecks: 0,
    i5BridgeJoinChecks: 0,
    i5SidewalkJoinChecks: 0,
    i6OkSamples: 0,
    i6TotalSamples: 0,
    i7Violations: 0,
    i7BridgeOverRoad: 0,
    i7BridgeOverWater: 0,
    i7TunnelClearance: 0,
    i7UnjustifiedHighBridges: 0,
    i8Violations: 0,
    i8EndpointsChecked: 0,
    i9Violations: 0,
    i10Violations: 0,
    i10WallsTotal: 0,
    i10BorderWings: 0,
    i10ShortWalls: 0,
    i10CrossingWalls: 0,
    i10FarWalls: 0,
    i11Violations: 0,
    i11SteepWaterTris: 0,
    i11WaterTrisTotal: 0,
    i11WaterOverRoad: 0,
    i12OverlapAreaM2: 0,
    i12ViolatingBuildings: 0,
    i12TotalBuildings: 0,
    i12BridgeBuildings: 0,
    i13Violations: 0,
    i13FootpathHeightViol: 0,
    i13Class5InRoads: 0,
    i13Class5Walls: 0,
    i14Violations: 0,
    i14NanCount: 0,
    i14DegenerateTris: 0,
    i14DownwardNormals: 0,
    i14SelfIntersectingJunctions: 0,
    i15DrawnLengthM: 0,
    i15OsmLengthM: 0,
    i16UrbanWindowCount: 0,
    i16DsmStdDevSum: 0,
    i16DtmWindowCount: 0,
    i16DtmStdDevSum: 0,
  };
}

function computeDropHistogramStats(dsm: Float32Array, dtm: Float32Array): { p50: number; p95: number; max: number } {
  const n = Math.min(dsm.length, dtm.length);
  if (n === 0) return { p50: 0, p95: 0, max: 0 };
  const hist = new Uint32Array(2001); // 0..20.00 m in 1 cm bins
  let maxM = 0;
  for (let i = 0; i < n; i++) {
    const dropM = Math.max(0, dsm[i] - dtm[i]);
    if (dropM > maxM) maxM = dropM;
    const bin = Math.min(2000, Math.round(dropM * 100));
    hist[bin]++;
  }
  const pct = (p: number) => {
    const target = Math.ceil((p / 100) * n);
    let acc = 0;
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i];
      if (acc >= target) return i * 0.01;
    }
    return 0;
  };
  return { p50: pct(50), p95: pct(95), max: maxM };
}

function evalPass(value: number, op: '<=' | '>=', threshold: number): boolean {
  return op === '<=' ? value <= threshold : value >= threshold;
}

async function main() {
  if (saveBase && soloMetricSet) {
    console.error('[red-vial/audit] Error: --guardar-base no se puede combinar con --solo.');
    process.exit(1);
  }
  let baseToCompare: BaseAuditoria | null = null;
  let toleranciasCfg: ToleranciasComparacionFile | null = null;
  if (compareBase) {
    if (!fs.existsSync(BASE_PATH)) {
      console.error(
        `[red-vial/audit] Error: no existe la línea base ${path.relative(ROOT, BASE_PATH)}. Ejecuta primero con --guardar-base.`
      );
      process.exit(1);
    }
    if (!fs.existsSync(TOLERANCIAS_PATH)) {
      console.error(
        `[red-vial/audit] Error: no existe ${path.relative(ROOT, TOLERANCIAS_PATH)}.`
      );
      process.exit(1);
    }
    baseToCompare = JSON.parse(fs.readFileSync(BASE_PATH, 'utf8')) as BaseAuditoria;
    toleranciasCfg = JSON.parse(fs.readFileSync(TOLERANCIAS_PATH, 'utf8')) as ToleranciasComparacionFile;
  }

  const tStart = Date.now();
  const streamer = makeStreamer();
  await streamer.init();
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const half = ts * 0.5;

  let selectedKeys: string[];
  if (mode === 'muestra') {
    const over40 = Object.keys(m.tiles)
      .filter((k) => (m.tiles[k].roads ?? 0) > 40)
      .sort();
    const step = Math.floor(over40.length / 50);
    selectedKeys = [];
    for (let i = 0; i < over40.length; i += step) {
      selectedKeys.push(over40[i]);
    }
  } else {
    selectedKeys = Object.keys(m.tiles).sort();
  }

  console.log(`[red-vial/audit] Modo: --${mode} | Tiles objetivo: ${selectedKeys.length}`);

  const totals = emptyTotals();
  const borderTotals = {
    pairs: 0,
    pointsChecked: 0,
    violGt1cm: 0,
    violGt2cm: 0,
    violGt5cm: 0,
    maxDiffM: 0,
    byLayer: {
      roads: { checked: 0, gt1cm: 0, maxM: 0 },
      intersections: { checked: 0, gt1cm: 0, maxM: 0 },
      sidewalks: { checked: 0, gt1cm: 0, maxM: 0 },
      bridges: { checked: 0, gt1cm: 0, maxM: 0 },
    },
  };

  // Cache only recent bundles to bound memory during --completo
  const bundleCache = new Map<string, TileNearGeometryBundle>();
  const tileViolations = new Map<string, AuditViolationMarker[]>();
  const cpTileSet = new Set(puntosCfg.puntos.map((p) => p.tile));
  const selectedSet = new Set(selectedKeys);

  // Per-tile metrics & worst-point coordinates for baseline save/compare
  const porTileBase: Record<string, Partial<Record<MetricId, number>>> = {};
  const peorPuntoPorTile: Record<string, Partial<Record<MetricId, CoordEjemplo>>> = {};
  const ensureTileEntry = (tileKey: string): Partial<Record<MetricId, number>> => {
    let e = porTileBase[tileKey];
    if (!e) {
      e = {};
      porTileBase[tileKey] = e;
    }
    return e;
  };
  const recordWorstPoint = (
    tileKey: string,
    metrica: MetricId,
    x: number,
    z: number,
    valor?: number
  ) => {
    let pMap = peorPuntoPorTile[tileKey];
    if (!pMap) {
      pMap = {};
      peorPuntoPorTile[tileKey] = pMap;
    }
    const prev = pMap[metrica];
    if (!prev || esPeorPuntoQue(metrica, valor, prev.valor)) {
      const entry: CoordEjemplo = {
        x: Number(x.toFixed(2)),
        z: Number(z.toFixed(2)),
      };
      if (valor !== undefined && Number.isFinite(valor)) {
        entry.valor = Number(valor.toFixed(4));
      }
      pMap[metrica] = entry;
    }
  };

  // Build & audit selected tiles
  const borderPairsDone = new Set<string>();
  const addBorderResult = (br: BorderAuditResult) => {
    borderTotals.pairs++;
    borderTotals.pointsChecked += br.pointsChecked;
    borderTotals.violGt1cm += br.violGt1cm;
    borderTotals.violGt2cm += br.violGt2cm;
    borderTotals.violGt5cm += br.violGt5cm;
    if (br.maxDiffM > borderTotals.maxDiffM) borderTotals.maxDiffM = br.maxDiffM;
    for (const ln of ['roads', 'intersections', 'sidewalks', 'bridges'] as const) {
      borderTotals.byLayer[ln].checked += br.byLayer[ln].checked;
      borderTotals.byLayer[ln].gt1cm += br.byLayer[ln].gt1cm;
      if (br.byLayer[ln].maxM > borderTotals.byLayer[ln].maxM) {
        borderTotals.byLayer[ln].maxM = br.byLayer[ln].maxM;
      }
    }
    if (br.violationsA.length > 0) {
      const tEntryA = ensureTileEntry(br.tileA);
      tEntryA.I1 = (tEntryA.I1 ?? 0) + br.violationsA.length;
      for (let i = 0; i < br.violationsA.length; i++) {
        const mk = br.violationsA[i];
        recordWorstPoint(br.tileA, 'I1', mk.x, mk.z, mk.value);
      }
      if (cpTileSet.has(br.tileA)) {
        const list = tileViolations.get(br.tileA) ?? [];
        list.push(...br.violationsA);
        tileViolations.set(br.tileA, list);
      }
    }
    if (br.violationsB.length > 0) {
      const tEntryB = ensureTileEntry(br.tileB);
      tEntryB.I1 = (tEntryB.I1 ?? 0) + br.violationsB.length;
      for (let i = 0; i < br.violationsB.length; i++) {
        const mk = br.violationsB[i];
        recordWorstPoint(br.tileB, 'I1', mk.x, mk.z, mk.value);
      }
      if (cpTileSet.has(br.tileB)) {
        const list = tileViolations.get(br.tileB) ?? [];
        list.push(...br.violationsB);
        tileViolations.set(br.tileB, list);
      }
    }
  };

  const getOrBuildBundle = async (k: string): Promise<TileNearGeometryBundle | null> => {
    const cached = bundleCache.get(k);
    if (cached) return cached;
    const loaded = await loadBundleForKey(streamer, k);
    if (!loaded) return null;
    if (mode === 'muestra') {
      bundleCache.set(k, loaded.bundle);
    }
    return loaded.bundle;
  };

  const perTileStats: Array<{
    tile: string;
    i2: number;
    i2_puentes: number;
    i3: number;
    i4: number;
    i5: number;
    i7: number;
    i8: number;
    i9: number;
    i10: number;
    i11: number;
    i12: number;
    i13: number;
    i14: number;
  }> = [];
  const dtmDropPorTile: Array<{ tile: string; p50_m: number; p95_m: number; max_m: number }> = [];
  const globalDropHist = new Uint32Array(2001);
  let globalDropCells = 0;
  let globalDropMaxM = 0;

  const impossibleBridgesMap = new Map<string, BridgeImpossibleEntry & { tiles: string[] }>();
  const huellasPorTile = new Map<string, TileHuella>();

  for (let idx = 0; idx < selectedKeys.length; idx++) {
    const key = selectedKeys[idx];
    const loaded = await loadBundleForKey(streamer, key);
    if (!loaded) continue;

    if (printHuella) {
      huellasPorTile.set(key, computeTileHuella(loaded.bundle));
    }

    if (mode === 'muestra' || cpTileSet.has(key)) {
      bundleCache.set(key, loaded.bundle);
    }
    const impList = loaded.bundle.diagnostics?.impossibleBridges;
    if (impList && impList.length > 0) {
      for (const imp of impList) {
        const prev = impossibleBridgesMap.get(imp.groupKey);
        if (prev) {
          if (!prev.tiles.includes(key)) prev.tiles.push(key);
        } else {
          impossibleBridgesMap.set(imp.groupKey, { ...imp, tiles: [key] });
        }
      }
    }

    const dsmGrid = loaded.grid.isDtm ? await streamer.loadDsmGrid(key) : loaded.grid;
    const dtmGrid = loaded.grid.isDtm
      ? loaded.grid
      : (streamer.hasDtmForTile(key) ? await streamer.loadDtmGrid(key) : null);

    if (dsmGrid && dtmGrid) {
      const ds = computeDropHistogramStats(dsmGrid.heightsY, dtmGrid.heightsY);
      dtmDropPorTile.push({
        tile: key,
        p50_m: Number(ds.p50.toFixed(3)),
        p95_m: Number(ds.p95.toFixed(3)),
        max_m: Number(ds.max.toFixed(3)),
      });
      const n = Math.min(dsmGrid.heightsY.length, dtmGrid.heightsY.length);
      for (let i = 0; i < n; i++) {
        const dropM = Math.max(0, dsmGrid.heightsY[i] - dtmGrid.heightsY[i]);
        if (dropM > globalDropMaxM) globalDropMaxM = dropM;
        globalDropHist[Math.min(2000, Math.round(dropM * 100))]++;
        globalDropCells++;
      }
    }

    const res: TileAuditResult = auditTileBundle(
      loaded.tile,
      loaded.grid,
      loaded.bundle,
      ts,
      m.heightSpacing,
      loaded.neighbors,
      { maxMarkers: cpTileSet.has(key) || saveBase || compareBase ? 8000 : 200, dsmGrid, dtmGrid }
    );
    addCounts(totals, res.counts);
    if (cpTileSet.has(key)) {
      const existing = tileViolations.get(key) ?? [];
      existing.push(...res.violations);
      tileViolations.set(key, existing);
    }

    const tEntry = ensureTileEntry(key);
    tEntry.I1 = tEntry.I1 ?? 0;
    tEntry.I2 = res.counts.i2Violations;
    tEntry.i2_puentes = res.counts.i2BridgeViolations;
    tEntry.I3 = Number(res.counts.i3OverlapAreaM2.toFixed(2));
    tEntry.I4 = Number(res.counts.i4OverlapAreaM2.toFixed(2));
    tEntry.I5 = res.counts.i5Violations;
    tEntry.I6 =
      res.counts.i6TotalSamples > 0
        ? Number(((res.counts.i6OkSamples / res.counts.i6TotalSamples) * 100).toFixed(2))
        : 100;
    tEntry.I7 = res.counts.i7Violations;
    tEntry.I8 = res.counts.i8Violations;
    tEntry.I9 = res.counts.i9Violations;
    tEntry.I10 = res.counts.i10Violations;
    tEntry.I11 = res.counts.i11Violations;
    tEntry.I12 = Number(res.counts.i12OverlapAreaM2.toFixed(2));
    tEntry.I13 = res.counts.i13Violations;
    tEntry.I14 = res.counts.i14Violations;
    tEntry.I15 =
      res.counts.i15OsmLengthM > 0
        ? Number(((res.counts.i15DrawnLengthM / res.counts.i15OsmLengthM) * 100).toFixed(2))
        : 100;
    const tileDsmMean =
      res.counts.i16UrbanWindowCount > 0
        ? res.counts.i16DsmStdDevSum / res.counts.i16UrbanWindowCount
        : 0;
    const tileDtmMean =
      res.counts.i16DtmWindowCount > 0
        ? res.counts.i16DtmStdDevSum / res.counts.i16DtmWindowCount
        : 0;
    tEntry.I16 =
      res.counts.i16DtmWindowCount > 0 && tileDsmMean > 0
        ? Number((((tileDtmMean - tileDsmMean) / tileDsmMean) * 100).toFixed(2))
        : 0;
    tEntry.puentes_imposibles = tEntry.puentes_imposibles ?? 0;

    if (res.i2BridgeWorst) {
      recordWorstPoint(
        key,
        'i2_puentes',
        res.i2BridgeWorst.x,
        res.i2BridgeWorst.z,
        res.i2BridgeWorst.value
      );
    }

    for (let i = 0; i < res.violations.length; i++) {
      const mk = res.violations[i];
      recordWorstPoint(key, mk.invariant, mk.x, mk.z, mk.value);
    }

    if (mode === 'muestra') {
      perTileStats.push({
        tile: key,
        i2: res.counts.i2Violations,
        i2_puentes: res.counts.i2BridgeViolations,
        i3: Number(res.counts.i3OverlapAreaM2.toFixed(2)),
        i4: Number(res.counts.i4OverlapAreaM2.toFixed(2)),
        i5: res.counts.i5Violations,
        i7: res.counts.i7Violations,
        i8: res.counts.i8Violations,
        i9: res.counts.i9Violations,
        i10: res.counts.i10Violations,
        i11: res.counts.i11Violations,
        i12: Number(res.counts.i12OverlapAreaM2.toFixed(2)),
        i13: res.counts.i13Violations,
        i14: res.counts.i14Violations,
      });
    }

    // I1 border continuity against E & S neighbor (first 25 tiles in muestra, all in completo)
    const [tx, tz] = parseKey(key);
    const shouldCheckBorders = wantInv('I1') && (mode === 'completo' || idx < 25);
    if (shouldCheckBorders) {
      for (const [nk, dir] of [
        [`${tx + 1}_${tz}`, 'east'] as const,
        [`${tx}_${tz + 1}`, 'south'] as const,
      ]) {
        if (!m.tiles[nk]) continue;
        const pk = `${key}|${nk}|${dir}`;
        if (borderPairsDone.has(pk)) continue;
        borderPairsDone.add(pk);
        const nb = await getOrBuildBundle(nk);
        if (!nb) continue;
        const br = auditBorderPair(key, loaded.bundle, nk, nb, dir, ts);
        addBorderResult(br);
      }
    }

    if ((idx + 1) % (mode === 'muestra' ? 10 : 100) === 0 || idx === selectedKeys.length - 1) {
      const elapsedS = ((Date.now() - tStart) / 1000).toFixed(1);
      console.log(`  progreso: ${idx + 1}/${selectedKeys.length} tiles (${elapsedS} s)`);
    }
  }

  // Evaluate control points (loading any tile not already in the sample separately so muestra metrics stay pure)
  const radioM = puntosCfg.radio_m ?? 30;
  const cpReports: ControlPointReport[] = [];
  for (const pt of summaryOnly ? [] : puntosCfg.puntos) {
    if (!tileViolations.has(pt.tile) && m.tiles[pt.tile]) {
      const loaded = await loadBundleForKey(streamer, pt.tile);
      if (loaded) {
        bundleCache.set(pt.tile, loaded.bundle);
        const res = auditTileBundle(
          loaded.tile,
          loaded.grid,
          loaded.bundle,
          ts,
          m.heightSpacing,
          loaded.neighbors,
          { maxMarkers: 8000 }
        );
        tileViolations.set(pt.tile, res.violations);
      }
    }

    // If point is within 30 m of a border and watches I1, make sure neighbor border pair is checked
    const ptBundle = bundleCache.get(pt.tile);
    if (ptBundle && pt.invariantes.includes('I1')) {
      const [tx, tz] = parseKey(pt.tile);
      const borderChecks: Array<{ nk: string; aKey: string; bKey: string; dir: 'east' | 'south'; near: boolean }> = [
        { nk: `${tx + 1}_${tz}`, aKey: pt.tile, bKey: `${tx + 1}_${tz}`, dir: 'east', near: pt.x >= half - radioM },
        { nk: `${tx - 1}_${tz}`, aKey: `${tx - 1}_${tz}`, bKey: pt.tile, dir: 'east', near: pt.x <= -half + radioM },
        { nk: `${tx}_${tz + 1}`, aKey: pt.tile, bKey: `${tx}_${tz + 1}`, dir: 'south', near: pt.z >= half - radioM },
        { nk: `${tx}_${tz - 1}`, aKey: `${tx}_${tz - 1}`, bKey: pt.tile, dir: 'south', near: pt.z <= -half + radioM },
      ];
      for (const bc of borderChecks) {
        if (!bc.near || !m.tiles[bc.nk]) continue;
        const pk = `${bc.aKey}|${bc.bKey}|${bc.dir}`;
        if (borderPairsDone.has(pk)) continue;
        borderPairsDone.add(pk);
        const nb = await getOrBuildBundle(bc.nk);
        if (!nb) continue;
        const br =
          bc.aKey === pt.tile
            ? auditBorderPair(bc.aKey, ptBundle, bc.bKey, nb, bc.dir, ts)
            : auditBorderPair(bc.aKey, nb, bc.bKey, ptBundle, bc.dir, ts);
        const list = tileViolations.get(pt.tile) ?? [];
        if (bc.aKey === pt.tile) list.push(...br.violationsA);
        else list.push(...br.violationsB);
        tileViolations.set(pt.tile, list);
      }
    }

    const markers = tileViolations.get(pt.tile) ?? [];
    const failedSet = new Set<InvariantId>();
    let totalInRadius = 0;
    for (let i = 0; i < markers.length; i++) {
      const mk = markers[i];
      if (Math.hypot(mk.x - pt.x, mk.z - pt.z) <= radioM) {
        failedSet.add(mk.invariant);
        totalInRadius++;
      }
    }
    const fallan = Array.from(failedSet).sort();
    const watchedOk = pt.invariantes.every((inv) => !failedSet.has(inv));
    cpReports.push({
      tile: pt.tile,
      x: pt.x,
      z: pt.z,
      vigilados: pt.invariantes,
      fallan_en_radio: fallan,
      vigilados_ok: watchedOk,
      total_violaciones_radio: totalInRadius,
    });
  }

  // Compute final metrics & compare with umbrales.json
  const i6Pct = totals.i6TotalSamples > 0 ? (totals.i6OkSamples / totals.i6TotalSamples) * 100 : 100;
  const i15Pct = totals.i15OsmLengthM > 0 ? (totals.i15DrawnLengthM / totals.i15OsmLengthM) * 100 : 100;
  const i16DsmMean = totals.i16UrbanWindowCount > 0 ? totals.i16DsmStdDevSum / totals.i16UrbanWindowCount : 0;
  const i16DtmMean = totals.i16DtmWindowCount > 0 ? totals.i16DtmStdDevSum / totals.i16DtmWindowCount : 0;
  const hasDtmForI16 = totals.i16DtmWindowCount > 0 && i16DsmMean > 0;
  const i16Pct = hasDtmForI16 ? Number((((i16DtmMean - i16DsmMean) / i16DsmMean) * 100).toFixed(2)) : 0;

  const globalPct = (p: number): number => {
    if (globalDropCells === 0) return 0;
    const target = Math.ceil((p / 100) * globalDropCells);
    let acc = 0;
    for (let i = 0; i < globalDropHist.length; i++) {
      acc += globalDropHist[i];
      if (acc >= target) return Number((i * 0.01).toFixed(3));
    }
    return 0;
  };
  const bajadaDtmSummary = {
    disponible: dtmDropPorTile.length > 0,
    tiles_con_dtm: dtmDropPorTile.length,
    p50_m: globalPct(50),
    p95_m: globalPct(95),
    max_m: Number(globalDropMaxM.toFixed(3)),
    por_tile: dtmDropPorTile,
  };

  const metrics: Record<InvariantId, { valor: number; unidad: string; pasa: boolean; detalle: Record<string, number | string> }> = {
    I1: {
      valor: borderTotals.violGt1cm,
      unidad: 'pts > 1 cm',
      pasa: evalPass(borderTotals.violGt1cm, umbrales.invariantes.I1.operador, umbrales.invariantes.I1.umbral),
      detalle: {
        pares: borderTotals.pairs,
        puntos: borderTotals.pointsChecked,
        gt1cm: borderTotals.violGt1cm,
        gt2cm: borderTotals.violGt2cm,
        gt5cm: borderTotals.violGt5cm,
        maxM: Number(borderTotals.maxDiffM.toFixed(4)),
        roads_gt1cm: borderTotals.byLayer.roads.gt1cm,
        intersections_gt1cm: borderTotals.byLayer.intersections.gt1cm,
        sidewalks_gt1cm: borderTotals.byLayer.sidewalks.gt1cm,
        bridges_gt1cm: borderTotals.byLayer.bridges.gt1cm,
      },
    },
    I2: {
      valor: totals.i2Violations,
      unidad: 'muestras',
      pasa: evalPass(totals.i2Violations, umbrales.invariantes.I2.operador, umbrales.invariantes.I2.umbral),
      detalle: {
        muestras: totals.i2Samples,
        borde: totals.i2BorderViolations,
      },
    },
    I3: {
      valor: Number(totals.i3OverlapAreaM2.toFixed(2)),
      unidad: 'm²',
      pasa: evalPass(totals.i3OverlapAreaM2, umbrales.invariantes.I3.operador, umbrales.invariantes.I3.umbral),
      detalle: {
        total_anden_m2: Number(totals.i3TotalSidewalkM2.toFixed(1)),
        pct: totals.i3TotalSidewalkM2 > 0 ? Number(((totals.i3OverlapAreaM2 / totals.i3TotalSidewalkM2) * 100).toFixed(4)) : 0,
      },
    },
    I4: {
      valor: Number(totals.i4OverlapAreaM2.toFixed(2)),
      unidad: 'm²',
      pasa: evalPass(totals.i4OverlapAreaM2, umbrales.invariantes.I4.operador, umbrales.invariantes.I4.umbral),
      detalle: {},
    },
    I5: {
      valor: totals.i5Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i5Violations, umbrales.invariantes.I5.operador, umbrales.invariantes.I5.umbral),
      detalle: {
        bocas_pata: totals.i5LegMouthChecks,
        uniones_puente: totals.i5BridgeJoinChecks,
        uniones_anden: totals.i5SidewalkJoinChecks,
      },
    },
    I6: {
      valor: Number(i6Pct.toFixed(2)),
      unidad: '%',
      pasa: evalPass(i6Pct, umbrales.invariantes.I6.operador, umbrales.invariantes.I6.umbral),
      detalle: { ok: totals.i6OkSamples, total: totals.i6TotalSamples },
    },
    I7: {
      valor: totals.i7Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i7Violations, umbrales.invariantes.I7.operador, umbrales.invariantes.I7.umbral),
      detalle: {
        puente_calzada: totals.i7BridgeOverRoad,
        puente_agua: totals.i7BridgeOverWater,
        tunel: totals.i7TunnelClearance,
        tableros_injustificados_12m: totals.i7UnjustifiedHighBridges,
      },
    },
    I8: {
      valor: totals.i8Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i8Violations, umbrales.invariantes.I8.operador, umbrales.invariantes.I8.umbral),
      detalle: { extremos_comprobados: totals.i8EndpointsChecked },
    },
    I9: {
      valor: totals.i9Violations,
      unidad: 'aristas',
      pasa: evalPass(totals.i9Violations, umbrales.invariantes.I9.operador, umbrales.invariantes.I9.umbral),
      detalle: {},
    },
    I10: {
      valor: totals.i10Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i10Violations, umbrales.invariantes.I10.operador, umbrales.invariantes.I10.umbral),
      detalle: {
        muros_total: totals.i10WallsTotal,
        alas_borde: totals.i10BorderWings,
        cortos_8m: totals.i10ShortWalls,
        cruzan_superficie: totals.i10CrossingWalls,
        lejos_05m: totals.i10FarWalls,
      },
    },
    I11: {
      valor: totals.i11Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i11Violations, umbrales.invariantes.I11.operador, umbrales.invariantes.I11.umbral),
      detalle: {
        tris_agua: totals.i11WaterTrisTotal,
        inclinados_2pct: totals.i11SteepWaterTris,
        agua_sobre_calzada: totals.i11WaterOverRoad,
      },
    },
    I12: {
      valor: Number(totals.i12OverlapAreaM2.toFixed(2)),
      unidad: 'm²',
      pasa: evalPass(totals.i12OverlapAreaM2, umbrales.invariantes.I12.operador, umbrales.invariantes.I12.umbral),
      detalle: {
        edificios_total: totals.i12TotalBuildings,
        edificios_violando: totals.i12ViolatingBuildings,
        edificios_puente: totals.i12BridgeBuildings,
      },
    },
    I13: {
      valor: totals.i13Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i13Violations, umbrales.invariantes.I13.operador, umbrales.invariantes.I13.umbral),
      detalle: {
        altura_gt_5cm: totals.i13FootpathHeightViol,
        clase5_en_roads: totals.i13Class5InRoads,
        muros_clase5: totals.i13Class5Walls,
      },
    },
    I14: {
      valor: totals.i14Violations,
      unidad: 'violaciones',
      pasa: evalPass(totals.i14Violations, umbrales.invariantes.I14.operador, umbrales.invariantes.I14.umbral),
      detalle: {
        nan_inf: totals.i14NanCount,
        degenerados_001m2: totals.i14DegenerateTris,
        normales_abajo: totals.i14DownwardNormals,
        cruces_autointersectados: totals.i14SelfIntersectingJunctions,
      },
    },
    I15: {
      valor: Number(i15Pct.toFixed(2)),
      unidad: '%',
      pasa: evalPass(i15Pct, umbrales.invariantes.I15.operador, umbrales.invariantes.I15.umbral),
      detalle: {
        dibujada_m: Number(totals.i15DrawnLengthM.toFixed(1)),
        osm_m: Number(totals.i15OsmLengthM.toFixed(1)),
      },
    },
    I16: {
      valor: i16Pct,
      unidad: '%',
      pasa: evalPass(i16Pct, umbrales.invariantes.I16.operador, umbrales.invariantes.I16.umbral),
      detalle: {
        ventanas_urbanas: totals.i16UrbanWindowCount,
        dsm_stddev_medio_m: Number(i16DsmMean.toFixed(3)),
        ...(hasDtmForI16
          ? { dtm_stddev_medio_m: Number(i16DtmMean.toFixed(3)), ventanas_dtm: totals.i16DtmWindowCount }
          : { nota: 'Sin public/maps/aburra/net/ (usando DSM sin filtrar)' }),
      },
    },
  };

  const puentesImposibles = Array.from(impossibleBridgesMap.values())
    .map((imp) => ({ ...imp, tiles: [...imp.tiles].sort() }))
    .sort((a, b) => a.layer - b.layer || a.groupKey.localeCompare(b.groupKey));

  for (const imp of puentesImposibles) {
    for (const tk of imp.tiles) {
      const tEntry = ensureTileEntry(tk);
      tEntry.puentes_imposibles = (tEntry.puentes_imposibles ?? 0) + 1;
      const centerX = imp.centerX;
      const centerZ = imp.centerZ;
      recordWorstPoint(tk, 'puentes_imposibles', centerX, centerZ);
    }
  }

  const sortedPorTileBase: Record<string, Partial<Record<MetricId, number>>> = {};
  for (const tk of Object.keys(porTileBase).sort()) {
    sortedPorTileBase[tk] = porTileBase[tk];
  }
  const sortedPeorPuntoPorTile: Record<string, Partial<Record<MetricId, CoordEjemplo>>> = {};
  for (const tk of Object.keys(peorPuntoPorTile).sort()) {
    sortedPeorPuntoPorTile[tk] = peorPuntoPorTile[tk];
  }

  const today = new Date().toISOString().slice(0, 10);
  const snapshotBase: BaseAuditoria = {
    version_generador: GEOMETRY_GENERATOR_VERSION,
    fecha: today,
    modo: mode,
    modo_vias: roadMode,
    experimental: experimentalFlag,
    tiles_auditados: selectedKeys.length,
    invariantes: (Object.keys(metrics) as InvariantId[]).reduce(
      (acc, id) => {
        acc[id] = {
          valor: metrics[id].valor,
          unidad: metrics[id].unidad,
          detalle: { ...metrics[id].detalle },
        };
        return acc;
      },
      {} as BaseAuditoria['invariantes']
    ),
    i2_puentes: {
      valor: totals.i2BridgeViolations,
      unidad: 'muestras',
      detalle: {
        muestras: totals.i2BridgeSamples,
        borde: totals.i2BridgeBorderViolations,
      },
    },
    puentes_imposibles: {
      valor: puentesImposibles.length,
      unidad: 'puentes',
      detalle: {
        grupos: puentesImposibles.map((imp) => imp.groupKey),
      },
    },
    por_tile: sortedPorTileBase,
    peor_punto_por_tile: sortedPeorPuntoPorTile,
  };

  const outReport = {
    version_generador: GEOMETRY_GENERATOR_VERSION,
    fecha: today,
    modo: mode,
    modo_vias: roadMode,
    experimental: experimentalFlag,
    tiles_auditados: selectedKeys.length,
    tiles_muestra_extra_puntos_control: Array.from(cpTileSet).filter((k) => !selectedSet.has(k)),
    duracion_s: Number(((Date.now() - tStart) / 1000).toFixed(1)),
    bajada_dtm: bajadaDtmSummary,
    invariantes: metrics,
    i2_puentes: snapshotBase.i2_puentes,
    puentes_imposibles: puentesImposibles,
    puntos_control: cpReports,
    ...(mode === 'muestra' ? { por_tile: perTileStats } : {}),
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const baseSuffix =
    roadMode === 'hibrido' ? '-hibrido' : roadMode === 'skylines' ? '-skylines' : '';
  const suffix = `${baseSuffix}${experimentalFlag ? '-experimental' : ''}`;
  const outPath = path.join(OUT_DIR, `${today}${suffix}.json`);
  if (!soloMetricSet) {
    fs.writeFileSync(outPath, JSON.stringify(outReport, null, 2) + '\n', 'utf8');
  }

  console.log(`\n=== RESUMEN INVARIANTES (--${mode}, modo_vias=${roadMode}${experimentalFlag ? ', experimental=true' : ''}, gen=${GEOMETRY_GENERATOR_VERSION}, ${selectedKeys.length} tiles, ${outReport.duracion_s} s) ===`);
  for (const id of Object.keys(metrics) as InvariantId[]) {
    if (!wantInv(id)) continue;
    const mm = metrics[id];
    const thr = umbrales.invariantes[id];
    if (summaryOnly) {
      console.log(
        `${id.padEnd(3)} | ${mm.pasa ? 'PASS' : 'FAIL'} | ${String(mm.valor).padStart(9)} ${mm.unidad.padEnd(12)} | meta ${thr.operador} ${thr.umbral}`
      );
    } else {
      console.log(
        `${id.padEnd(3)} | ${mm.pasa ? 'PASS' : 'FAIL'} | ${String(mm.valor).padStart(9)} ${mm.unidad.padEnd(12)} | meta ${thr.operador} ${thr.umbral} | ${JSON.stringify(mm.detalle)}`
      );
    }
    if (id === 'I2' && (!soloMetricSet || soloMetricSet.has('i2_puentes'))) {
      const i2p = snapshotBase.i2_puentes!;
      const pass = i2p.valor <= 0;
      if (summaryOnly) {
        console.log(
          `${'I2P'.padEnd(3)} | ${pass ? 'PASS' : 'FAIL'} | ${String(i2p.valor).padStart(9)} ${i2p.unidad.padEnd(12)} | meta <= 0`
        );
      } else {
        console.log(
          `${'I2P'.padEnd(3)} | ${pass ? 'PASS' : 'FAIL'} | ${String(i2p.valor).padStart(9)} ${i2p.unidad.padEnd(12)} | meta <= 0 | ${JSON.stringify(i2p.detalle)}`
        );
      }
    }
  }
  if (soloMetricSet && soloMetricSet.has('i2_puentes') && !soloMetricSet.has('I2')) {
    const i2p = snapshotBase.i2_puentes!;
    const pass = i2p.valor <= 0;
    console.log(
      `${'I2P'.padEnd(3)} | ${pass ? 'PASS' : 'FAIL'} | ${String(i2p.valor).padStart(9)} ${i2p.unidad.padEnd(12)} | meta <= 0 | ${JSON.stringify(i2p.detalle)}`
    );
  }

  if (saveBase) {
    fs.mkdirSync(path.dirname(BASE_PATH), { recursive: true });
    fs.writeFileSync(BASE_PATH, JSON.stringify(snapshotBase, null, 2) + '\n', 'utf8');
    console.log(
      `\nLínea base guardada en: ${path.relative(ROOT, BASE_PATH)} (gen=${GEOMETRY_GENERATOR_VERSION}, ${selectedKeys.length} tiles)`
    );
  }

  let compareExitCode: 0 | 1 = 0;
  if (compareBase && baseToCompare && toleranciasCfg) {
    if (baseToCompare.modo !== mode) {
      console.warn(
        `[red-vial/audit] Aviso: la línea base fue generada con --${baseToCompare.modo} y la corrida actual es --${mode}.`
      );
    }
    const comp = compararContraBase(snapshotBase, baseToCompare, toleranciasCfg, soloMetricSet, 5);
    console.log(
      formatearComparacion(comp, {
        baseFecha: baseToCompare.fecha,
        baseVersion: baseToCompare.version_generador,
        actualVersion: GEOMETRY_GENERATOR_VERSION,
        modoLabel: `${roadMode}${experimentalFlag ? ' experimental' : ''}, --${mode}`,
      })
    );
    compareExitCode = comp.exitCode;
  }

  if (printHuella) {
    const sortedKeys = Array.from(huellasPorTile.keys()).sort();
    const globalHash = crypto.createHash('sha256');
    console.log(`\n=== HUELLAS GEOMETRIA (${sortedKeys.length} tiles, modo_vias=${roadMode}${experimentalFlag ? ', experimental=true' : ''}) ===`);
    for (const tk of sortedKeys) {
      const hh = huellasPorTile.get(tk)!;
      globalHash.update(`${tk}:${hh.total}\n`);
      console.log(
        `HUELLA ${tk.padEnd(6)} terreno=${hh.terreno} calzadas=${hh.calzadas} cruces=${hh.cruces} andenes=${hh.andenes} marcas=${hh.marcas} muros=${hh.muros} puentes=${hh.puentes} total=${hh.total}`
      );
    }
    console.log(`HUELLA_GLOBAL ${globalHash.digest('hex')}`);
  }

  if (summaryOnly) {
    if (compareExitCode !== 0) process.exitCode = compareExitCode;
    return;
  }

  console.log(`\n=== PUENTES IMPOSIBLES (${puentesImposibles.length}) ===`);
  for (const imp of puentesImposibles) {
    console.log(
      `  ${imp.groupKey} | capa=${imp.layer} | tiles=${imp.tiles.join(',')} | osm=${imp.osmIds.slice(0, 5).join(',')} | gálibo=${imp.minAchievedClearanceM.toFixed(2)}m/${imp.requiredClearanceM.toFixed(2)}m | pend=${imp.maxRampSlope.toFixed(1)}% | causa=${imp.cause}`
    );
    if (imp.chainSides && imp.chainSides.length > 0) {
      for (const side of imp.chainSides) {
        console.log(
          `    lado ${side.side}: len=${side.lengthM}m, tramos=${side.segmentsCrossed}, cruces=${side.junctionsCrossed}, fin=${side.stopReason} (${side.stopDetail})`
        );
      }
    }
  }

  if (bajadaDtmSummary.disponible) {
    console.log(
      `\n=== BAJADA DTM (${bajadaDtmSummary.tiles_con_dtm} tiles) ===\np50=${bajadaDtmSummary.p50_m} m | p95=${bajadaDtmSummary.p95_m} m | max=${bajadaDtmSummary.max_m} m`
    );
  } else {
    console.log('\n=== BAJADA DTM ===\nNo disponible (falta public/maps/aburra/net/index.json)');
  }

  console.log(`\n=== PUNTOS DE CONTROL (radio ${radioM} m, ${cpReports.filter((p) => p.vigilados_ok).length}/${cpReports.length} ok en sus vigilados) ===`);
  for (const p of cpReports) {
    console.log(
      `${p.tile.padEnd(6)} (${String(p.x).padStart(6)}, ${String(p.z).padStart(6)}) | vigilados=${p.vigilados.join(',').padEnd(9)} | fallan=${p.fallan_en_radio.join(',') || 'ninguno'} (${p.total_violaciones_radio})`
    );
  }
  console.log(`\nReporte guardado en: ${path.relative(ROOT, outPath)}`);
  if (compareExitCode !== 0) process.exitCode = compareExitCode;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
