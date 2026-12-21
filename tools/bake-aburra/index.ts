import path from 'node:path';
import { runBake } from './pipeline';
import { packLooseFiles, removeLoosePackableFiles, unpackPacksToLooseFiles } from './packTool';

function parseArgs(argv: string[]): { regionArg: string; rehornear: boolean } {
  let regionArg = 'siguiente';
  let rehornear = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--region=')) {
      regionArg = arg.slice('--region='.length);
    } else if (arg === '--region' && i + 1 < argv.length) {
      regionArg = argv[i + 1];
      i++;
    } else if (arg === '--rehornear') {
      rehornear = true;
    } else if (arg.startsWith('--rehornear=')) {
      const val = arg.slice('--rehornear='.length).trim().toLowerCase();
      rehornear = val === 'true' || val === '1' || val === 'yes';
    }
  }
  return { regionArg, rehornear };
}

async function main(): Promise<void> {
  const { regionArg, rehornear } = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const outputDir = path.join(cwd, 'public', 'maps', 'aburra');
  const regionsPath = path.join(cwd, 'docs', 'aburra', 'regions.json');
  const reportPath = path.join(cwd, 'tools', 'bake-aburra', 'report.md');
  const cacheDir = path.join(cwd, 'tools', 'bake-aburra', '.cache');

  const unpacked = await unpackPacksToLooseFiles(outputDir);
  if (unpacked.hadPacks) {
    console.log(
      `[bake:aburra] Desempaquetados ${unpacked.unpackedPacks} paquetes (${unpacked.unpackedFiles} archivos sueltos temporales).`
    );
  }

  let report;
  try {
    report = await runBake({
      regionArg,
      rehornear,
      outputDir,
      regionsPath,
      reportPath,
      cacheDir,
    });

    const packReport = await packLooseFiles(outputDir);
    console.log(
      `[bake:aburra] OK ${report.regionId}: ${report.newTilesCount} tiles nuevos (${report.skippedExistingTiles} omitidos), ` +
        `${report.buildingsCount} edificios, ${report.roadKm.toFixed(2)} km de vías, ` +
        `grafo ${report.graphStats.nodeCount} nodos / ${report.graphStats.largestComponentPct.toFixed(1)}% conectado. ` +
        `Paquetes: ${packReport.packCount} (${packReport.pPackCount} p_, ${packReport.fPackCount} f_, ${packReport.remainingFiles} archivos totales).`
    );
  } catch (err) {
    if (unpacked.hadPacks) {
      const cleaned = await removeLoosePackableFiles(outputDir);
      console.error(
        `[bake:aburra] Falló el horneado: se eliminaron ${cleaned} archivos sueltos y se conservaron los paquetes originales.`
      );
    }
    throw err;
  }
}

main().catch((err) => {
  console.error('[bake:aburra] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
