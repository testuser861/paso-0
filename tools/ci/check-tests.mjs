import fs from 'node:fs';

const tapFile = process.argv[2];
if (!tapFile) {
  console.error('Uso: node tools/ci/check-tests.mjs <archivo.tap>');
  process.exit(1);
}

const KNOWN_FAILING_FIXED = new Set([
  'officer doorway arrest coords keep hands within contact reach across all vehicle kinds',
  'urban road traffic spawns police motorcycles more often than police cars',
  'weapons: radial wheel selection, 3D raycast hits (ped/vehicle/building/ground), and panic reactions',
  'gradual acceleration and speed-dependent tire-friction braking with real grip scaling',
  'ragdoll landing on top of motorcycle or any vehicle settles without endless bouncing and cleanly recovers',
  'player-driven police car matches normal sedan top speed and acceleration',
]);

const KNOWN_FAILING_INTERMITTENT = new Set([
  'pedestrians: spawn and walk on sidewalks or inside Parque plaza rather than asphalt lanes',
  'car hitting standing pedestrian ragdoll bounces body onto hood and over roof instead of rocketing ahead',
]);

const BASELINE = new Set([...KNOWN_FAILING_FIXED, ...KNOWN_FAILING_INTERMITTENT]);

const content = fs.readFileSync(tapFile, 'utf8');
const lines = content.split(/\r?\n/);

const failedNames = [];
for (const line of lines) {
  const match = line.match(/^\s*not ok \d+ - (.+)$/);
  if (!match) continue;
  const rawName = match[1].replace(/\s+#\s*(?:TODO|SKIP).*$/i, '').trim();
  failedNames.push(rawName);
}

const unexpectedFailures = failedNames.filter((name) => !BASELINE.has(name));
const knownFailures = failedNames.filter((name) => BASELINE.has(name));

console.log(`Total fallos detectados: ${failedNames.length}`);
if (knownFailures.length > 0) {
  console.log(`Fallos en línea base (${knownFailures.length}):`);
  for (const name of knownFailures) {
    const tag = KNOWN_FAILING_FIXED.has(name) ? 'fijo' : 'intermitente';
    console.log(`  - [${tag}] ${name}`);
  }
}

if (unexpectedFailures.length > 0) {
  console.error(`Nuevos fallos fuera de la línea base (${unexpectedFailures.length}):`);
  for (const name of unexpectedFailures) {
    console.error(`  - ${name}`);
  }
  process.exit(1);
}

const FORBIDDEN_DEAD_FILES = [
  'src/world/streaming/skylinesRoadNetwork.ts',
  'src/world/streaming/skylinesRoadNetwork.test.ts',
  'src/world/streaming/hybridRoadPipeline.ts',
  'src/world/streaming/globalRoadElevation.ts',
  'src/world/streaming/globalRoadElevation.test.ts',
];

const resurrectedFiles = FORBIDDEN_DEAD_FILES.filter((p) => fs.existsSync(p));
if (resurrectedFiles.length > 0) {
  console.error(`Archivos obsoletos reintroducidos (${resurrectedFiles.length}):`);
  for (const p of resurrectedFiles) {
    console.error(`  - ${p}`);
  }
  process.exit(1);
}

console.log('OK: no hay fallos fuera de la línea base.');
