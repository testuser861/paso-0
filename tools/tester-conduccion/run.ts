import fs from 'node:fs';
import path from 'node:path';
import {
  buildTileNearGeometryBundle,
  type NeighborHeightGrids,
  type NeighborTileData,
} from '../../src/world/streaming/aburraGeometry';
import {
  BRIDGE_GROUP_CACHE_MAX_ENTRIES,
  computeRequiredBridgeWorldBBox,
  type BridgeWorldContext,
  type BridgeWorldTileEntry,
  type SolvedBridgeGroup,
} from '../../src/world/streaming/bridgeSolver';
import { decodeHeightBytes, decodeTileBytes } from '../../src/world/streaming/aburraReaders';
import { GEOMETRY_GENERATOR_VERSION } from '../../src/world/streaming/geometryCache';
import { createPackAwareFetchBytes } from '../../src/world/streaming/mapPacks';
import { TileStreamer } from '../../src/world/streaming/TileStreamer';
import type { DecodedHeightGrid, TileData } from '../../src/world/streaming/types';
import { ensureClipperWasmNode } from '../red-vial/clipperWasmNode';
import {
  ALL_CATEGORIAS,
  analyzeTileBundle,
  createEmptyCategoriaCounts,
  dedupeHallazgos,
  type Hallazgo,
  type TileScanStats,
} from './detectores';
import {
  applyLoteResultToLotesFile,
  buildCoberturaFromLotesAndReports,
  findNextPendingLote,
  updateEstadoMarkdown,
  type LoteEntry,
  type LoteReportPayload,
  type LotesFile,
  type TileReportSummary,
} from './estado';

const ROOT = process.cwd();
const MAPS_ROOT = path.join(ROOT, 'public/maps/aburra');
const DOCS_DIR = path.join(ROOT, 'docs/aburra/tester-conduccion');
const LOTES_PATH = path.join(DOCS_DIR, 'lotes.json');
const COBERTURA_PATH = path.join(DOCS_DIR, 'cobertura.json');
const ESTADO_PATH = path.join(DOCS_DIR, 'ESTADO.md');
const HALLAZGOS_DIR = path.join(DOCS_DIR, 'hallazgos');

function readLotesFile(): LotesFile {
  return JSON.parse(fs.readFileSync(LOTES_PATH, 'utf8')) as LotesFile;
}

function loadExistingReports(lotesFile: LotesFile): Record<string, LoteReportPayload | undefined> {
  const reports: Record<string, LoteReportPayload | undefined> = {};
  for (const l of lotesFile.lotes) {
    const p = path.join(HALLAZGOS_DIR, `${l.id}.json`);
    if (!fs.existsSync(p)) continue;
    try {
      reports[l.id] = JSON.parse(fs.readFileSync(p, 'utf8')) as LoteReportPayload;
    } catch {
      // Ignore unreadable report files
    }
  }
  return reports;
}

function writeCoberturaAndEstado(
  lotesFile: LotesFile,
  reports: Record<string, LoteReportPayload | undefined>
): ReturnType<typeof buildCoberturaFromLotesAndReports> {
  const cobertura = buildCoberturaFromLotesAndReports(lotesFile, reports);
  fs.mkdirSync(path.dirname(COBERTURA_PATH), { recursive: true });
  fs.writeFileSync(COBERTURA_PATH, JSON.stringify(cobertura, null, 2) + '\n', 'utf8');
  if (fs.existsSync(ESTADO_PATH)) {
    const currentMd = fs.readFileSync(ESTADO_PATH, 'utf8');
    const nextMd = updateEstadoMarkdown(currentMd, cobertura, reports);
    fs.writeFileSync(ESTADO_PATH, nextMd, 'utf8');
  }
  return cobertura;
}

function getArgValue(args: string[], prefix: string): string | null {
  for (const a of args) {
    if (a.startsWith(prefix)) return a.slice(prefix.length);
  }
  return null;
}

function parseBoolArg(args: string[], name: string, fallback: boolean): boolean {
  if (args.includes(`--no-${name}`)) return false;
  const v = getArgValue(args, `--${name}=`);
  if (v !== null) return v !== 'false' && v !== '0';
  if (args.includes(`--${name}`)) return true;
  return fallback;
}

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

const offRingCache = new Map<string, { tile: TileData; grid: DecodedHeightGrid }>();
const bridgeCacheClassic = new Map<string, SolvedBridgeGroup>();
const bridgeCacheExp = new Map<string, SolvedBridgeGroup>();

async function loadRawTileAndGrid(
  streamer: TileStreamer,
  key: string
): Promise<{ tile: TileData; grid: DecodedHeightGrid } | null> {
  const st = streamer.getTile(key);
  const sg = streamer.getHeightGrid(key);
  if (st && sg) return { tile: st, grid: sg };
  const hit = offRingCache.get(key);
  if (hit) return hit;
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
    offRingCache.set(key, entry);
    while (offRingCache.size > 96) {
      const oldest = offRingCache.keys().next().value;
      if (oldest === undefined) break;
      offRingCache.delete(oldest);
    }
    return entry;
  } catch {
    return null;
  }
}

async function buildBridgeCtx(
  streamer: TileStreamer,
  key: string,
  tile: TileData,
  grid: DecodedHeightGrid,
  neighbors: NeighborHeightGrids,
  neighborTiles: NeighborTileData,
  experimental: boolean
): Promise<BridgeWorldContext | null> {
  const nDirs: Array<keyof NeighborTileData & keyof NeighborHeightGrids> = [
    'north', 'south', 'west', 'east', 'nw', 'ne', 'sw', 'se',
  ];
  const nbrEntries: Array<{ tile: TileData; centerX: number; centerZ: number }> = [];
  for (const d of nDirs) {
    const nt = neighborTiles[d];
    if (nt) nbrEntries.push({ tile: nt, centerX: nt.centerX, centerZ: nt.centerZ });
  }
  const reqBbox = computeRequiredBridgeWorldBBox(tile, tile.centerX, tile.centerZ, undefined, nbrEntries);
  if (!reqBbox) return null;
  const m = streamer.getManifest()!;
  const ts = m.tileSize;
  const ixMin = Math.max(0, Math.floor((reqBbox.minX - m.gridOriginXZ.minX) / ts));
  const ixMax = Math.min(m.cols - 1, Math.floor((reqBbox.maxX - m.gridOriginXZ.minX) / ts));
  const izMin = Math.max(0, Math.floor((reqBbox.minZ - m.gridOriginXZ.minZ) / ts));
  const izMax = Math.min(m.rows - 1, Math.floor((reqBbox.maxZ - m.gridOriginXZ.minZ) / ts));

  const tilesMap = new Map<string, BridgeWorldTileEntry>();
  tilesMap.set(key, { key, centerX: tile.centerX, centerZ: tile.centerZ, tile, grid });
  for (const d of nDirs) {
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
      if (!tilesMap.has(k) && m.tiles[k]) toFetch.push(k);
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
  const cache = experimental ? bridgeCacheExp : bridgeCacheClassic;
  while (cache.size > BRIDGE_GROUP_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return {
    tiles: tilesMap,
    tileSizeM: ts,
    heightSpacingM: m.heightSpacing,
    globalGraph: streamer.getGraph(),
    groupCache: cache,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const syncCoberturaOnly = args.includes('--sync-cobertura');
  const runNext = args.includes('--siguiente');
  const noUpdateState = args.includes('--no-update-state');
  const loteId = getArgValue(args, '--lote=');
  const tilesArg = getArgValue(args, '--tiles=');
  const experimental = parseBoolArg(args, 'experimental', true);
  const maxHallazgos = Math.max(1, Number(getArgValue(args, '--max-hallazgos=') ?? '120'));
  const outOverride = getArgValue(args, '--out=');

  if (syncCoberturaOnly) {
    const lotesFile = readLotesFile();
    const reports = loadExistingReports(lotesFile);
    const cob = writeCoberturaAndEstado(lotesFile, reports);
    console.log(
      `[tester-conduccion] Cobertura sincronizada: ${cob.lotes_escaneados}/${cob.total_lotes} lotes · ` +
        `${cob.tiles_escaneados}/${cob.total_tiles} tiles · siguiente=${cob.siguiente_lote ?? 'NINGUNO (completado)'}`
    );
    return;
  }

  let targetTiles: string[] = [];
  let label = 'custom';
  let activeLote: LoteEntry | null = null;
  let lotesFile: LotesFile | null = null;

  if (runNext) {
    lotesFile = readLotesFile();
    activeLote = findNextPendingLote(lotesFile);
    if (!activeLote) {
      console.log('TODAS_LAS_ZONAS_COMPLETADAS');
      console.log(
        `[tester-conduccion] Los ${lotesFile.total_lotes} lotes (${lotesFile.total_tiles} tiles) ya fueron analizados. No se modificó ningún archivo.`
      );
      return;
    }
    targetTiles = activeLote.tiles;
    label = activeLote.id;
    console.log(
      `[tester-conduccion] Siguiente lote pendiente: ${activeLote.id} · ${activeLote.nombre} (${activeLote.tiles.length} tiles)`
    );
  } else if (loteId) {
    lotesFile = readLotesFile();
    const found = lotesFile.lotes.find((l) => l.id === loteId);
    if (!found) {
      console.error(`Lote no encontrado: ${loteId}`);
      process.exit(1);
    }
    activeLote = found;
    targetTiles = found.tiles;
    label = found.id;
  } else if (tilesArg) {
    targetTiles = tilesArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    label = `tiles_${targetTiles.join('-')}`;
  } else {
    console.error(
      'Uso: npx --yes tsx tools/tester-conduccion/run.ts (--siguiente | --sync-cobertura | --lote=<id> | --tiles=a,b) [--experimental] [--max-hallazgos=120] [--out=<ruta>] [--no-update-state]'
    );
    process.exit(1);
  }

  const outPath = outOverride
    ? path.resolve(ROOT, outOverride)
    : path.join(HALLAZGOS_DIR, `${label}.json`);

  if (experimental) {
    await ensureClipperWasmNode();
  }

  const streamer = makeStreamer();
  await streamer.init();
  const manifest = streamer.getManifest();
  if (!manifest) {
    console.error('No se pudo cargar public/maps/aburra/manifest.json');
    process.exit(1);
  }

  const allRaw: Hallazgo[] = [];
  const perTileStats: TileScanStats[] = [];
  const startedAt = performance.now();

  for (let i = 0; i < targetTiles.length; i++) {
    const key = targetTiles[i];
    if (!manifest.tiles[key]) continue;
    const [tx, tz] = parseKey(key);
    const ts = manifest.tileSize;
    streamer.update(
      manifest.gridOriginXZ.minX + (tx + 0.5) * ts,
      manifest.gridOriginXZ.minZ + (tz + 0.5) * ts,
      0,
      0,
      false
    );
    await streamer.waitForIdle();
    const tile = streamer.getTile(key);
    const grid = streamer.getHeightGrid(key);
    if (!tile || !grid) continue;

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
    const bridgeCtx = await buildBridgeCtx(
      streamer,
      key,
      tile,
      grid,
      neighbors,
      neighborTiles,
      experimental
    );
    const bundle = buildTileNearGeometryBundle(
      tile,
      grid,
      ts,
      manifest.heightSpacing,
      neighbors,
      streamer.getGraph(),
      neighborTiles,
      bridgeCtx,
      'clasico',
      false,
      experimental
    );
    const res = analyzeTileBundle(tile, bundle, ts, {
      stepM: 0.5,
    });
    allRaw.push(...res.hallazgos);
    perTileStats.push(res.stats);
  }

  const dedupedAll = dedupeHallazgos(allRaw, 6);
  const top = dedupedAll.slice(0, maxHallazgos);

  const porCategoria = createEmptyCategoriaCounts();
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  for (const h of dedupedAll) {
    porCategoria[h.categoria]++;
    if (h.severidad === 'critica') criticas++;
    else if (h.severidad === 'alta') altas++;
    else medias++;
  }

  const porTile: TileReportSummary[] = perTileStats.map((st) => ({
    tile: st.tile,
    criticas: st.criticas,
    altas: st.altas,
    medias: st.medias,
    total: st.hallazgosDeduplicados,
    muestras: st.muestras,
    muestras_peaton: st.muestrasPeaton,
    por_categoria: st.porCategoria,
  }));

  const duracionS = Math.round((performance.now() - startedAt) / 100) / 10;
  const payload: LoteReportPayload = {
    lote: label,
    experimental,
    version_generador: GEOMETRY_GENERATOR_VERSION,
    fecha: new Date().toISOString(),
    tiles_escaneados: perTileStats.length,
    duracion_s: duracionS,
    peaton_chequeado: true,
    totales: {
      deduplicados: dedupedAll.length,
      guardados: top.length,
      criticas,
      altas,
      medias,
      por_categoria: porCategoria,
    },
    por_tile: porTile,
    hallazgos: top,
    muestras_total: perTileStats.reduce((a, b) => a + b.muestras, 0),
    muestras_peaton_total: perTileStats.reduce((a, b) => a + b.muestrasPeaton, 0),
    vias_total: perTileStats.reduce((a, b) => a + b.viasVehiculares, 0),
    senderos_total: perTileStats.reduce((a, b) => a + b.senderosPeatonales, 0),
    aceras_muestreadas_total: perTileStats.reduce((a, b) => a + b.acerasMuestreadas, 0),
    tuneles_total: perTileStats.reduce((a, b) => a + b.tuneles, 0),
    deprimidos_total: perTileStats.reduce((a, b) => a + b.deprimidos, 0),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  console.log(
    `[tester-conduccion] ${label} exp=${experimental ? 1 : 0} gen=${GEOMETRY_GENERATOR_VERSION} ` +
      `tiles=${perTileStats.length} vias=${payload.vias_total} senderos=${payload.senderos_total} ` +
      `aceras=${payload.aceras_muestreadas_total} mVeh=${payload.muestras_total} mPeat=${payload.muestras_peaton_total} ` +
      `dur=${duracionS}s | total=${dedupedAll.length} (crit=${criticas} alta=${altas} med=${medias})`
  );
  const catSummary = ALL_CATEGORIAS.filter((c) => porCategoria[c] > 0)
    .map((c) => `${c}=${porCategoria[c]}`)
    .join(' ');
  console.log(`[categorias] ${catSummary || 'sin hallazgos'}`);
  console.log(`[salida] ${path.relative(ROOT, outPath)}`);

  const shouldUpdateState = Boolean(activeLote && lotesFile && !outOverride && !noUpdateState);
  if (shouldUpdateState && activeLote && lotesFile) {
    const updatedLotes = applyLoteResultToLotesFile(lotesFile, activeLote.id, payload);
    fs.writeFileSync(LOTES_PATH, JSON.stringify(updatedLotes, null, 2) + '\n', 'utf8');
    const reports = loadExistingReports(updatedLotes);
    reports[activeLote.id] = payload;
    const cob = writeCoberturaAndEstado(updatedLotes, reports);
    console.log(
      `[estado] ${cob.lotes_escaneados}/${cob.total_lotes} lotes · ${cob.tiles_escaneados}/${cob.total_tiles} tiles · ` +
        `siguiente=${cob.siguiente_lote ?? 'NINGUNO (completado)'}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
