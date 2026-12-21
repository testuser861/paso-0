import path from 'node:path';
import { runBake } from './pipeline';

function parseArgs(argv: string[]): { regionArg: string } {
  let regionArg = 'siguiente';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--region=')) {
      regionArg = arg.slice('--region='.length);
    } else if (arg === '--region' && i + 1 < argv.length) {
      regionArg = argv[i + 1];
      i++;
    }
  }
  return { regionArg };
}

async function main(): Promise<void> {
  const { regionArg } = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const outputDir = path.join(cwd, 'public', 'maps', 'aburra');
  const regionsPath = path.join(cwd, 'docs', 'aburra', 'regions.json');
  const reportPath = path.join(cwd, 'tools', 'bake-aburra', 'report.md');
  const cacheDir = path.join(cwd, 'tools', 'bake-aburra', '.cache');

  const report = await runBake({
    regionArg,
    outputDir,
    regionsPath,
    reportPath,
    cacheDir,
  });

  console.log(
    `[bake:aburra] OK ${report.regionId}: ${report.newTilesCount} tiles nuevos (${report.skippedExistingTiles} omitidos), ` +
      `${report.buildingsCount} edificios, ${report.roadKm.toFixed(2)} km de vías, ` +
      `grafo ${report.graphStats.nodeCount} nodos / ${report.graphStats.largestComponentPct.toFixed(1)}% conectado.`
  );
}

main().catch((err) => {
  console.error('[bake:aburra] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
