import path from 'node:path';
import { packLooseFiles } from './packTool';

async function main(): Promise<void> {
  const dirArg = process.argv.slice(2).find((arg) => arg.startsWith('--dir='));
  const outputDir = dirArg
    ? path.resolve(process.cwd(), dirArg.slice('--dir='.length))
    : path.join(process.cwd(), 'public', 'maps', 'aburra');

  const report = await packLooseFiles(outputDir);
  const sizeMb = (report.totalPackBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[maps:pack] OK: ${report.packCount} paquetes (${report.pPackCount} p_, ${report.fPackCount} f_, ${sizeMb} MB), ` +
      `${report.packedEntries} entradas verificadas byte a byte, ` +
      `${report.removedLooseFiles} archivos sueltos eliminados, ` +
      `${report.remainingFiles} archivos restantes en ${outputDir}.`
  );
}

main().catch((err) => {
  console.error('[maps:pack] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
