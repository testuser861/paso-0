/**
 * Offline bundler for `public/maps/aburra/packs/` using the existing ABPK v1 format.
 *
 * Groups per-supertile packs:
 *   - `p_{sx}_{sz}.bin` (151 files, ~72 MB) -> `r_{rx}_{rz}.bin` (20 files, 3x3 supertiles = 6x6 km)
 *   - `f_{sx}_{sz}.bin` (180 files, ~4.2 MB) -> `f_all.bin` (1 file, ~4.2 MB)
 *
 * Every entry is verified byte-for-byte directly from disk before atomically replacing `packs/`
 * and updating `manifest.json` with `packLayout: { nearBundleSpan, farBundle }`.
 *
 * Usage:
 *   npx tsx tools/bake-aburra/packBundles.ts           # bundle packs/ (default span=3)
 *   npx tsx tools/bake-aburra/packBundles.ts --span=3  # explicit span
 *   npx tsx tools/bake-aburra/packBundles.ts --unbundle # restore per-supertile p_/f_ files
 *   npx tsx tools/bake-aburra/packBundles.ts --verify  # verify existing bundles integrity
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_FAR_BUNDLE_NAME,
  DEFAULT_NEAR_BUNDLE_SPAN,
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
  type MapPackLayout,
} from '../../src/world/streaming/mapPacks';

const P_PACK_RE = /^p_(\d+)_(\d+)\.bin$/;
const F_PACK_RE = /^f_(\d+)_(\d+)\.bin$/;
const R_BUNDLE_RE = /^r_(\d+)_(\d+)\.bin$/;
const TILE_ENTRY_RE = /^tiles\/(?:t|h)_(\d+)_(\d+)\.(?:json|bin)\.gz$/;
const FAR_ENTRY_RE = /^(?:lod\/l_(\d+)_(\d+)\.json\.gz|base\/b_(\d+)_(\d+)\.bin\.gz)$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export interface BundleReport {
  beforeFiles: number;
  afterFiles: number;
  nearBundleCount: number;
  farBundleCount: number;
  totalEntries: number;
  totalBytes: number;
  layout: MapPackLayout;
}

export async function bundleMapPacks(
  mapsDir: string,
  options: { nearBundleSpan?: number; farBundle?: string } = {}
): Promise<BundleReport> {
  const nearBundleSpan = options.nearBundleSpan ?? DEFAULT_NEAR_BUNDLE_SPAN;
  const farBundle = options.farBundle ?? DEFAULT_FAR_BUNDLE_NAME;
  if (!Number.isInteger(nearBundleSpan) || nearBundleSpan < 2) {
    throw new Error(`nearBundleSpan inválido: ${nearBundleSpan} (se esperaba entero >= 2).`);
  }

  const packsDir = path.join(mapsDir, 'packs');
  const existingFiles = (await fs.readdir(packsDir)).sort(compareStrings);
  const pFiles = existingFiles.filter((f) => P_PACK_RE.test(f));
  const fFiles = existingFiles.filter((f) => F_PACK_RE.test(f));

  if (pFiles.length === 0 && fFiles.length === 0) {
    throw new Error(`No se encontraron archivos p_*.bin ni f_*.bin en ${packsDir}.`);
  }

  const nearGroups = new Map<string, Map<string, Uint8Array>>();
  const farEntries = new Map<string, Uint8Array>();

  for (const fileName of pFiles) {
    const match = P_PACK_RE.exec(fileName)!;
    const sx = Number(match[1]);
    const sz = Number(match[2]);
    const rx = Math.floor(sx / nearBundleSpan);
    const rz = Math.floor(sz / nearBundleSpan);
    const bundleName = `r_${rx}_${rz}.bin`;

    let bucket = nearGroups.get(bundleName);
    if (!bucket) {
      bucket = new Map<string, Uint8Array>();
      nearGroups.set(bundleName, bucket);
    }

    const buf = await fs.readFile(path.join(packsDir, fileName));
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    for (const [entryName, meta] of parsed.entries.entries()) {
      if (bucket.has(entryName)) {
        throw new Error(`Entrada duplicada "${entryName}" al crear ${bundleName}.`);
      }
      bucket.set(entryName, parsed.bytes.slice(meta.offset, meta.offset + meta.length));
    }
  }

  for (const fileName of fFiles) {
    const buf = await fs.readFile(path.join(packsDir, fileName));
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    for (const [entryName, meta] of parsed.entries.entries()) {
      if (farEntries.has(entryName)) {
        throw new Error(`Entrada duplicada "${entryName}" al crear ${farBundle}.`);
      }
      farEntries.set(entryName, parsed.bytes.slice(meta.offset, meta.offset + meta.length));
    }
  }

  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tmpPacksDir = path.join(mapsDir, `packs.bundle-tmp-${suffix}`);
  const backupPacksDir = path.join(mapsDir, `packs.bundle-bak-${suffix}`);
  await fs.mkdir(tmpPacksDir, { recursive: true });

  let totalEntries = 0;
  let totalBytes = 0;
  let nearBundleCount = 0;
  let farBundleCount = 0;

  const writeAndVerify = async (bundleName: string, expected: Map<string, Uint8Array>) => {
    const input = Array.from(expected.entries()).map(([name, data]) => ({ name, data }));
    const packed = encodeMapPack(input);
    const outPath = path.join(tmpPacksDir, bundleName);
    await fs.writeFile(outPath, packed);

    const diskBuf = await fs.readFile(outPath);
    const diskBytes = new Uint8Array(diskBuf.buffer, diskBuf.byteOffset, diskBuf.byteLength);
    const reparsed = parseMapPack(diskBytes);
    if (reparsed.entries.size !== expected.size) {
      throw new Error(
        `Verificación fallida en ${bundleName}: esperadas ${expected.size}, leídas ${reparsed.entries.size}.`
      );
    }
    for (const [entryName, orig] of expected.entries()) {
      const actual = readMapPackEntryCopy(reparsed, entryName);
      if (!actual || Buffer.compare(orig, actual) !== 0) {
        throw new Error(`Verificación byte a byte fallida en ${bundleName}: "${entryName}".`);
      }
    }
    totalEntries += expected.size;
    totalBytes += packed.byteLength;
  };

  try {
    const nearNames = Array.from(nearGroups.keys()).sort(compareStrings);
    for (const bundleName of nearNames) {
      await writeAndVerify(bundleName, nearGroups.get(bundleName)!);
      nearBundleCount++;
    }
    if (farEntries.size > 0) {
      await writeAndVerify(farBundle, farEntries);
      farBundleCount = 1;
    }

    // Preserve any unrelated files (should be none)
    for (const fileName of existingFiles) {
      if (P_PACK_RE.test(fileName) || F_PACK_RE.test(fileName)) continue;
      if (R_BUNDLE_RE.test(fileName) || fileName === farBundle) continue;
      await fs.copyFile(path.join(packsDir, fileName), path.join(tmpPacksDir, fileName));
    }

    await fs.rename(packsDir, backupPacksDir);
    try {
      await fs.rename(tmpPacksDir, packsDir);
    } catch (swapErr) {
      if (await pathExists(backupPacksDir)) {
        await fs.rename(backupPacksDir, packsDir);
      }
      throw swapErr;
    }
    await fs.rm(backupPacksDir, { recursive: true, force: true });
  } catch (err) {
    if (await pathExists(tmpPacksDir)) {
      await fs.rm(tmpPacksDir, { recursive: true, force: true });
    }
    throw err;
  }

  const layout: MapPackLayout = {
    ...(nearBundleCount > 0 ? { nearBundleSpan } : {}),
    ...(farBundleCount > 0 ? { farBundle } : {}),
  };

  const manifestPath = path.join(mapsDir, 'manifest.json');
  if (await pathExists(manifestPath)) {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest.packLayout = layout;
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, 'utf8');
  }

  const afterFiles = (await fs.readdir(packsDir)).length;
  return {
    beforeFiles: existingFiles.length,
    afterFiles,
    nearBundleCount,
    farBundleCount,
    totalEntries,
    totalBytes,
    layout,
  };
}

export async function unbundleMapPacks(mapsDir: string): Promise<{
  beforeFiles: number;
  afterFiles: number;
  pPackCount: number;
  fPackCount: number;
  totalEntries: number;
}> {
  const packsDir = path.join(mapsDir, 'packs');
  const existingFiles = (await fs.readdir(packsDir)).sort(compareStrings);
  const manifestPath = path.join(mapsDir, 'manifest.json');
  const manifest = (await pathExists(manifestPath))
    ? (JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>)
    : null;
  const farBundleName =
    (manifest?.packLayout as MapPackLayout | undefined)?.farBundle ?? DEFAULT_FAR_BUNDLE_NAME;

  const rFiles = existingFiles.filter((f) => R_BUNDLE_RE.test(f));
  const hasFarBundle = existingFiles.includes(farBundleName);
  if (rFiles.length === 0 && !hasFarBundle) {
    throw new Error(`No hay paquetes agrupados r_*.bin ni ${farBundleName} en ${packsDir}.`);
  }

  const pGroups = new Map<string, Map<string, Uint8Array>>();
  const fGroups = new Map<string, Map<string, Uint8Array>>();

  for (const bundleName of rFiles) {
    const buf = await fs.readFile(path.join(packsDir, bundleName));
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    for (const [entryName, meta] of parsed.entries.entries()) {
      const m = TILE_ENTRY_RE.exec(entryName);
      if (!m) throw new Error(`Entrada inesperada "${entryName}" en ${bundleName}.`);
      const sx = Math.floor(Number(m[1]) / 4);
      const sz = Math.floor(Number(m[2]) / 4);
      const pName = `p_${sx}_${sz}.bin`;
      let bucket = pGroups.get(pName);
      if (!bucket) {
        bucket = new Map<string, Uint8Array>();
        pGroups.set(pName, bucket);
      }
      bucket.set(entryName, parsed.bytes.slice(meta.offset, meta.offset + meta.length));
    }
  }

  if (hasFarBundle) {
    const buf = await fs.readFile(path.join(packsDir, farBundleName));
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    for (const [entryName, meta] of parsed.entries.entries()) {
      const m = FAR_ENTRY_RE.exec(entryName);
      if (!m) throw new Error(`Entrada inesperada "${entryName}" en ${farBundleName}.`);
      const sx = Number(m[1] ?? m[3]);
      const sz = Number(m[2] ?? m[4]);
      const fName = `f_${sx}_${sz}.bin`;
      let bucket = fGroups.get(fName);
      if (!bucket) {
        bucket = new Map<string, Uint8Array>();
        fGroups.set(fName, bucket);
      }
      bucket.set(entryName, parsed.bytes.slice(meta.offset, meta.offset + meta.length));
    }
  }

  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tmpPacksDir = path.join(mapsDir, `packs.unbundle-tmp-${suffix}`);
  const backupPacksDir = path.join(mapsDir, `packs.unbundle-bak-${suffix}`);
  await fs.mkdir(tmpPacksDir, { recursive: true });

  let totalEntries = 0;
  try {
    for (const [name, entriesMap] of [...pGroups.entries(), ...fGroups.entries()].sort((a, b) =>
      compareStrings(a[0], b[0])
    )) {
      const packed = encodeMapPack(
        Array.from(entriesMap.entries()).map(([entryName, data]) => ({ name: entryName, data }))
      );
      await fs.writeFile(path.join(tmpPacksDir, name), packed);
      totalEntries += entriesMap.size;
    }

    await fs.rename(packsDir, backupPacksDir);
    try {
      await fs.rename(tmpPacksDir, packsDir);
    } catch (swapErr) {
      if (await pathExists(backupPacksDir)) {
        await fs.rename(backupPacksDir, packsDir);
      }
      throw swapErr;
    }
    await fs.rm(backupPacksDir, { recursive: true, force: true });
  } catch (err) {
    if (await pathExists(tmpPacksDir)) {
      await fs.rm(tmpPacksDir, { recursive: true, force: true });
    }
    throw err;
  }

  if (manifest && 'packLayout' in manifest) {
    delete manifest.packLayout;
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, 'utf8');
  }

  const afterFiles = (await fs.readdir(packsDir)).length;
  return {
    beforeFiles: existingFiles.length,
    afterFiles,
    pPackCount: pGroups.size,
    fPackCount: fGroups.size,
    totalEntries,
  };
}

export async function verifyBundles(mapsDir: string): Promise<{
  packFiles: number;
  entries: number;
  bytes: number;
  layout?: MapPackLayout;
}> {
  const manifestPath = path.join(mapsDir, 'manifest.json');
  const manifest = (await pathExists(manifestPath))
    ? (JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { packLayout?: MapPackLayout })
    : {};
  const packsDir = path.join(mapsDir, 'packs');
  const files = (await fs.readdir(packsDir)).filter((f) => f.endsWith('.bin')).sort(compareStrings);
  let entries = 0;
  let bytes = 0;
  for (const fileName of files) {
    const buf = await fs.readFile(path.join(packsDir, fileName));
    const parsed = parseMapPack(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    entries += parsed.entries.size;
    bytes += buf.byteLength;
  }
  return { packFiles: files.length, entries, bytes, layout: manifest.packLayout };
}

async function main() {
  const args = process.argv.slice(2);
  const mapsDir = path.resolve('public/maps/aburra');
  if (args.includes('--verify')) {
    const r = await verifyBundles(mapsDir);
    console.log('verifyBundles:', r);
    return;
  }
  if (args.includes('--unbundle')) {
    const r = await unbundleMapPacks(mapsDir);
    console.log('unbundleMapPacks:', r);
    return;
  }
  const spanArg = args.find((a) => a.startsWith('--span='));
  const span = spanArg ? Number(spanArg.slice('--span='.length)) : DEFAULT_NEAR_BUNDLE_SPAN;
  const r = await bundleMapPacks(mapsDir, { nearBundleSpan: span });
  console.log('bundleMapPacks:', r);
}

const isCli =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
