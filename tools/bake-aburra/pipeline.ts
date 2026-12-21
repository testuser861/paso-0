import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  ABURRA_ORIGIN,
  GRID_COLS,
  GRID_ROWS,
  GLOBAL_MIN_X,
  GLOBAL_MIN_Z,
  HEIGHT_BASE_M,
  HEIGHT_SAMPLES_PER_SIDE,
  HEIGHT_SPACING_M,
  SUPERTILE_COLS,
  SUPERTILE_ROWS,
  TILE_SIZE_M,
  bboxOfMultiPolygonXZ,
  buildDownloadCellsForTiles,
  latToZ,
  lngToX,
  pointInMultiPolygonXZ,
  supertileKey,
  tileBoundsXZ,
  tileCenterXZ,
  tileKey,
  tileToSupertile,
} from './geometry';
import { OverpassClient } from './osmClient';
import {
  RegionResolutionError,
  parseAdminBoundaries,
  resolveRegionBoundary,
  resolveRegionTeleportFromPlaces,
} from './boundaries';
import {
  TerrariumElevationSampler,
  detectNanInFloatGrid,
  ensureBaseTerrain,
  loadExistingNeighborEdges,
  verifyAllTileBorders,
  writeHeightTileGz,
} from './terrain';
import { buildTileData, parseOsmCatalog, promoteNearestParkToPlaza } from './topology';
import { buildGlobalGraphBin } from './graphBuilder';
import { rebuildAffectedLodSupertiles } from './lodBuilder';
import type {
  AburraManifest,
  BakeOptions,
  BakeProviders,
  BakeReport,
  OsmResponse,
  RegionSpec,
  RegionsFile,
} from './types';

const gzipAsync = promisify(zlib.gzip);

const ATTRIBUTION = [
  '© OpenStreetMap contributors (ODbL)',
  'Terrain Tiles (Terrarium) via AWS Open Data / Mapzen',
];

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function computeDirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: Array<import('node:fs').Dirent>;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      total += await computeDirSizeBytes(full);
    } else if (ent.isFile()) {
      const st = await fs.stat(full);
      total += st.size;
    }
  }
  return total;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function selectTargetRegion(regionsFile: RegionsFile, regionArg: string): RegionSpec {
  const trimmed = regionArg.trim();
  if (!trimmed || trimmed === 'siguiente') {
    const next = regionsFile.regiones.find((r) => r.horneada === null);
    if (!next) {
      throw new Error('Todas las regiones en regions.json ya están horneadas.');
    }
    return next;
  }
  const found = regionsFile.regiones.find((r) => r.id === trimmed);
  if (!found) {
    throw new Error(
      `Región "${trimmed}" no encontrada en regions.json. Opciones válidas: ${regionsFile.regiones.map((r) => r.id).join(', ')}`
    );
  }
  return found;
}

export function renderBakeReportMarkdown(report: BakeReport): string {
  const lines: string[] = [
    `# Reporte de horneado — ${report.regionNombre} (\`${report.regionId}\`)`,
    '',
    `- **Fecha:** ${report.fecha}`,
  ];

  if (report.errorMessage) {
    lines.push(`- **Estado:** ERROR`);
    lines.push(`- **Motivo:** ${report.errorMessage}`);
    if (report.candidatesOnError && report.candidatesOnError.length > 0) {
      lines.push('', '## Relaciones administrativas candidatas', '');
      lines.push('| OSM Relation ID | Nombre | admin_level |');
      lines.push('| --- | --- | --- |');
      for (const c of report.candidatesOnError) {
        lines.push(`| ${c.id} | ${c.nombre} | ${c.adminLevel} |`);
      }
    } else if (report.candidatesOnError) {
      lines.push('', '_No se encontraron relaciones administrativas candidatas._');
    }
    if (report.borderCheck && report.borderCheck.mismatches.length > 0) {
      lines.push('', '## Diferencias de bordes y esquinas', '');
      lines.push(
        `- **Bordes con diferencia:** ${report.borderCheck.edgeDiffs}/${report.borderCheck.checkedEdges}`,
        `- **Esquinas con diferencia:** ${report.borderCheck.cornerDiffs}/${report.borderCheck.checkedCorners}`,
        ''
      );
      for (const m of report.borderCheck.mismatches.slice(0, 25)) {
        lines.push(`- ${m}`);
      }
    }
    lines.push('');
    return lines.join('\n');
  }

  lines.push(
    `- **Estado:** OK`,
    `- **Tiles nuevos:** ${report.newTilesCount}`,
    `- **Tiles existentes omitidos (intactos):** ${report.skippedExistingTiles}`,
    `- **Omitidos por pertenecer a otra región:** ${report.skippedOtherRegionTiles}`,
    `- **Edificios:** ${report.buildingsCount}`,
    `- **Kilómetros de vías:** ${report.roadKm.toFixed(2)} km`,
    `- **Puentes (en tiles nuevos):** ${report.bridgesCount}`,
    `- **Túneles (en tiles nuevos):** ${report.tunnelsCount}`,
    `- **Tiles con NaN:** ${report.nanTiles.length === 0 ? '0' : report.nanTiles.join(', ')}`,
    ...(report.borderCheck
      ? [
          `- **Verificación de bordes y esquinas:** ${report.borderCheck.edgeDiffs} diferencias en bordes (${report.borderCheck.checkedEdges} bordes), ${report.borderCheck.cornerDiffs} diferencias en esquinas (${report.borderCheck.checkedCorners} esquinas)`,
        ]
      : []),
    `- **Grafo global:** ${report.graphStats.nodeCount} nodos, ${report.graphStats.edgeCount} aristas dirigidas, ${report.graphStats.nameCount} nombres (${formatBytes(report.graphStats.bytes)})`,
    `- **Componente conectado más grande:** ${report.graphStats.largestComponentNodes}/${report.graphStats.nodeCount} (${report.graphStats.largestComponentPct.toFixed(1)}%)`,
    `- **Tamaño total de salida:** ${formatBytes(report.totalOutputBytes)}`,
    ''
  );

  if (report.warnings.length > 0) {
    lines.push('## Advertencias', '');
    for (const w of report.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function writeReport(reportPath: string, report: BakeReport): Promise<void> {
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, renderBakeReportMarkdown(report), 'utf8');
}

async function loadExistingManifest(manifestPath: string): Promise<AburraManifest> {
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    return JSON.parse(raw) as AburraManifest;
  } catch {
    return {
      version: 1,
      origin: ABURRA_ORIGIN,
      tileSize: TILE_SIZE_M,
      gridOriginXZ: { minX: GLOBAL_MIN_X, minZ: GLOBAL_MIN_Z },
      cols: GRID_COLS,
      rows: GRID_ROWS,
      heightBase: HEIGHT_BASE_M,
      heightSpacing: HEIGHT_SPACING_M,
      regions: [],
      municipalities: [],
      barrios: [],
      tiles: {},
      attribution: [...ATTRIBUTION],
    };
  }
}

export async function runBake(
  options: BakeOptions & { baseSupertiles?: { cols: number; rows: number } }
): Promise<BakeReport> {
  const now = options.now ?? new Date();
  const fecha = now.toISOString();
  const cacheDir = options.cacheDir ?? path.join(process.cwd(), 'tools', 'bake-aburra', '.cache');

  const regionsRaw = await fs.readFile(options.regionsPath, 'utf8');
  const regionsFile = JSON.parse(regionsRaw) as RegionsFile;
  const spec = selectTargetRegion(regionsFile, options.regionArg);

  const providers: BakeProviders = options.providers ?? (() => {
    const osm = new OverpassClient(cacheDir);
    const terrarium = new TerrariumElevationSampler(cacheDir);
    return {
      fetchBoundaries: () => osm.fetchBoundaries(),
      fetchCellOsm: (bbox, cellKey) => osm.fetchCell(bbox, cellKey),
      sampleElevationGrid: (minX, minZ, cols, rows, spacingM) =>
        terrarium.sampleGrid(minX, minZ, cols, rows, spacingM),
    };
  })();

  const tilesDir = path.join(options.outputDir, 'tiles');
  const lodDir = path.join(options.outputDir, 'lod');
  const manifestPath = path.join(options.outputDir, 'manifest.json');
  const graphPath = path.join(options.outputDir, 'graph.bin.gz');

  await fs.mkdir(tilesDir, { recursive: true });

  // 1. Ensure coarse 20 m base terrain exists (generated once, never overwritten)
  await ensureBaseTerrain(
    options.outputDir,
    providers.sampleElevationGrid,
    options.baseSupertiles?.cols ?? SUPERTILE_COLS,
    options.baseSupertiles?.rows ?? SUPERTILE_ROWS
  );

  // 2. Fetch and resolve administrative boundaries
  const boundariesOsm = await providers.fetchBoundaries();
  const boundaries = parseAdminBoundaries(boundariesOsm);

  let resolved;
  try {
    resolved = resolveRegionBoundary(spec, boundaries);
  } catch (err) {
    if (err instanceof RegionResolutionError) {
      const errReport: BakeReport = {
        regionId: spec.id,
        regionNombre: spec.nombre,
        fecha,
        newTilesCount: 0,
        skippedExistingTiles: 0,
        skippedOtherRegionTiles: 0,
        buildingsCount: 0,
        roadKm: 0,
        bridgesCount: 0,
        tunnelsCount: 0,
        nanTiles: [],
        graphStats: {
          nodeCount: 0,
          edgeCount: 0,
          nameCount: 0,
          largestComponentNodes: 0,
          largestComponentPct: 0,
          bytes: 0,
        },
        totalOutputBytes: await computeDirSizeBytes(options.outputDir),
        warnings: [],
        candidatesOnError: err.candidates,
        errorMessage: err.message,
      };
      await writeReport(options.reportPath, errReport);
    }
    throw err;
  }

  // 3. Load manifest and identify tiles whose centers lie inside the resolved region polygon
  const manifest = await loadExistingManifest(manifestPath);
  manifest.attribution = [...ATTRIBUTION];

  const regBBox = bboxOfMultiPolygonXZ(resolved.polygons);
  const ix0 = Math.max(0, Math.floor((regBBox.minX - GLOBAL_MIN_X) / TILE_SIZE_M));
  const ix1 = Math.min(GRID_COLS - 1, Math.ceil((regBBox.maxX - GLOBAL_MIN_X) / TILE_SIZE_M));
  const iz0 = Math.max(0, Math.floor((regBBox.minZ - GLOBAL_MIN_Z) / TILE_SIZE_M));
  const iz1 = Math.min(GRID_ROWS - 1, Math.ceil((regBBox.maxZ - GLOBAL_MIN_Z) / TILE_SIZE_M));

  const newTiles: Array<{ ix: number; iz: number }> = [];
  const allRegionTileIds: string[] = [];
  let skippedExistingTiles = 0;
  let skippedOtherRegionTiles = 0;

  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const center = tileCenterXZ(ix, iz);
      if (!pointInMultiPolygonXZ(center.x, center.z, resolved.polygons)) continue;
      const id = tileKey(ix, iz);
      const tPath = path.join(tilesDir, `t_${id}.json.gz`);
      const hPath = path.join(tilesDir, `h_${id}.bin.gz`);
      if (options.rehornear) {
        const existingEntry = manifest.tiles[id];
        if (existingEntry && existingEntry.region !== spec.id) {
          skippedOtherRegionTiles++;
          continue;
        }
        await fs.rm(tPath, { force: true });
        await fs.rm(hPath, { force: true });
        allRegionTileIds.push(id);
        newTiles.push({ ix, iz });
      } else if ((await fileExists(tPath)) && (await fileExists(hPath))) {
        allRegionTileIds.push(id);
        skippedExistingTiles++;
      } else {
        allRegionTileIds.push(id);
        newTiles.push({ ix, iz });
      }
    }
  }

  // 4. Fetch OSM for 2x2 km cells covering new tiles (+ 250 m margin)
  const cells = buildDownloadCellsForTiles(newTiles, 250);
  const cellResponses: OsmResponse[] = [];
  for (const cell of cells) {
    cellResponses.push(await providers.fetchCellOsm(cell.bbox, cell.key));
  }
  const catalog = parseOsmCatalog(cellResponses);

  // 5. Refine teleport from place node if available inside region polygon
  const teleport = resolveRegionTeleportFromPlaces(resolved, catalog.placeNodes);
  promoteNearestParkToPlaza(catalog, lngToX(teleport.lng), latToZ(teleport.lat), 200);

  // 6. Bake each new tile (strictly locking borders against existing neighbors, never touching existing tiles)
  if (options.rehornear) {
    const hasOtherRegionTiles = Object.values(manifest.tiles).some((t) => t.region !== spec.id);
    if (!hasOtherRegionTiles) {
      manifest.municipalities = [];
      manifest.barrios = [];
    }
    const targetTileSet = new Set(allRegionTileIds);
    for (const key of Object.keys(manifest.tiles)) {
      if (manifest.tiles[key].region === spec.id && !targetTileSet.has(key)) {
        delete manifest.tiles[key];
      }
    }
  }

  const affectedSupertileMap = new Map<string, { sx: number; sz: number }>();
  const nanTiles: string[] = [];
  let buildingsCount = 0;
  let totalRoadMeters = 0;
  let bridgesCount = 0;
  let tunnelsCount = 0;
  const warnings: string[] = [];

  for (const { ix, iz } of newTiles) {
    const id = tileKey(ix, iz);
    const bbox = tileBoundsXZ(ix, iz);
    const lockedEdges = await loadExistingNeighborEdges(tilesDir, ix, iz);

    const rawElev = await providers.sampleElevationGrid(
      bbox.minX,
      bbox.minZ,
      HEIGHT_SAMPLES_PER_SIDE,
      HEIGHT_SAMPLES_PER_SIDE,
      HEIGHT_SPACING_M
    );

    if (detectNanInFloatGrid(rawElev)) {
      nanTiles.push(id);
      continue;
    }

    const built = buildTileData(
      ix,
      iz,
      spec.id,
      rawElev,
      catalog,
      boundaries,
      manifest.municipalities,
      manifest.barrios,
      lockedEdges,
      spec.nombre
    );

    if (!Number.isFinite(built.minY) || !Number.isFinite(built.maxY)) {
      nanTiles.push(id);
      continue;
    }

    const hPath = path.join(tilesDir, `h_${id}.bin.gz`);
    const tPath = path.join(tilesDir, `t_${id}.json.gz`);
    const hBytes = await writeHeightTileGz(hPath, built.heightDm);
    const tGz = await gzipAsync(Buffer.from(JSON.stringify(built.tile), 'utf8'), { level: 9 });
    await fs.writeFile(tPath, tGz);

    manifest.tiles[id] = {
      region: spec.id,
      bytes: hBytes + tGz.byteLength,
      buildings: built.tile.buildings.length,
      roads: built.tile.renderRoads.length,
      minY: Number(built.minY.toFixed(1)),
      maxY: Number(built.maxY.toFixed(1)),
    };

    buildingsCount += built.tile.buildings.length;
    totalRoadMeters += built.roadMeters;
    bridgesCount += built.bridgesCount;
    tunnelsCount += built.tunnelsCount;

    const st = tileToSupertile(ix, iz);
    affectedSupertileMap.set(supertileKey(st.sx, st.sz), st);
  }

  if (nanTiles.length > 0) {
    const failReport: BakeReport = {
      regionId: spec.id,
      regionNombre: spec.nombre,
      fecha,
      newTilesCount: newTiles.length,
      skippedExistingTiles,
      skippedOtherRegionTiles,
      buildingsCount,
      roadKm: totalRoadMeters / 1000,
      bridgesCount,
      tunnelsCount,
      nanTiles,
      graphStats: {
        nodeCount: 0,
        edgeCount: 0,
        nameCount: 0,
        largestComponentNodes: 0,
        largestComponentPct: 0,
        bytes: 0,
      },
      totalOutputBytes: await computeDirSizeBytes(options.outputDir),
      warnings,
      errorMessage: `Se detectaron valores NaN en tiles: ${nanTiles.join(', ')}`,
    };
    await writeReport(options.reportPath, failReport);
    throw new Error(failReport.errorMessage);
  }

  // 6b. Verify exact shared borders and diagonal corners across ALL baked tiles
  const allBakedTileIds = Array.from(
    new Set([...Object.keys(manifest.tiles), ...newTiles.map((t) => tileKey(t.ix, t.iz))])
  );
  const borderCheck = await verifyAllTileBorders(tilesDir, allBakedTileIds);
  if (borderCheck.edgeDiffs > 0 || borderCheck.cornerDiffs > 0) {
    const failReport: BakeReport = {
      regionId: spec.id,
      regionNombre: spec.nombre,
      fecha,
      newTilesCount: newTiles.length,
      skippedExistingTiles,
      skippedOtherRegionTiles,
      buildingsCount,
      roadKm: totalRoadMeters / 1000,
      bridgesCount,
      tunnelsCount,
      nanTiles: [],
      borderCheck,
      graphStats: {
        nodeCount: 0,
        edgeCount: 0,
        nameCount: 0,
        largestComponentNodes: 0,
        largestComponentPct: 0,
        bytes: 0,
      },
      totalOutputBytes: await computeDirSizeBytes(options.outputDir),
      warnings,
      errorMessage: `Se detectaron diferencias de altura en bordes/esquinas (${borderCheck.edgeDiffs} bordes, ${borderCheck.cornerDiffs} esquinas): ${borderCheck.mismatches.slice(0, 5).join('; ')}`,
    };
    await writeReport(options.reportPath, failReport);
    throw new Error(failReport.errorMessage);
  }

  // 7. Rebuild only affected 2x2 km LOD supertiles
  await rebuildAffectedLodSupertiles(tilesDir, lodDir, Array.from(affectedSupertileMap.values()));

  // 8. Rebuild global CSR road graph.bin.gz from all baked tiles
  const graphStats = await buildGlobalGraphBin(tilesDir, graphPath);
  if (graphStats.nodeCount > 0 && graphStats.largestComponentPct < 95) {
    warnings.push(
      `El componente conectado más grande del grafo es ${graphStats.largestComponentPct.toFixed(1)}% (< 95%). Revisar conectividad de vías.`
    );
  }

  // 9. Update manifest.json
  const existingRegionIdx = manifest.regions.findIndex((r) => r.id === spec.id);
  const regionEntry = {
    id: spec.id,
    nombre: spec.nombre,
    tiles: allRegionTileIds.sort(),
  };
  if (existingRegionIdx >= 0) {
    manifest.regions[existingRegionIdx] = regionEntry;
  } else {
    manifest.regions.push(regionEntry);
  }
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // 10. Update regions.json metadata
  const updatedRegions: RegionsFile = {
    ...regionsFile,
    regiones: regionsFile.regiones.map((r) =>
      r.id === spec.id
        ? {
            ...r,
            horneada: {
              fecha: fecha.slice(0, 10),
              tiles: allRegionTileIds.length,
              adminLevel: resolved.adminLevel,
            },
            teletransporte: teleport,
          }
        : r
    ),
  };
  await fs.writeFile(options.regionsPath, JSON.stringify(updatedRegions, null, 2) + '\n', 'utf8');

  const totalOutputBytes = await computeDirSizeBytes(options.outputDir);
  const report: BakeReport = {
    regionId: spec.id,
    regionNombre: spec.nombre,
    fecha,
    newTilesCount: newTiles.length,
    skippedExistingTiles,
    skippedOtherRegionTiles,
    buildingsCount,
    roadKm: totalRoadMeters / 1000,
    bridgesCount,
    tunnelsCount,
    nanTiles: [],
    borderCheck,
    graphStats,
    totalOutputBytes,
    warnings,
  };
  await writeReport(options.reportPath, report);
  return report;
}
