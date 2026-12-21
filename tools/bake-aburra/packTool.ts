import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SUPERTILE_TILE_SPAN,
  encodeMapPack,
  parseMapPack,
  readMapPackEntryCopy,
} from '../../src/world/streaming/mapPacks';

const PACK_FILE_RE = /^([pf])_(\d+)_(\d+)\.bin$/;
const TILE_FILE_RE = /^(?:t_(\d+)_(\d+)\.json\.gz|h_(\d+)_(\d+)\.bin\.gz)$/;
const LOD_FILE_RE = /^l_(\d+)_(\d+)\.json\.gz$/;
const BASE_FILE_RE = /^b_(\d+)_(\d+)\.bin\.gz$/;

const ALLOWED_ENTRY_RE =
  /^(?:tiles\/(?:t_\d+_\d+\.json\.gz|h_\d+_\d+\.bin\.gz)|lod\/l_\d+_\d+\.json\.gz|base\/b_\d+_\d+\.bin\.gz)$/;

export interface UnpackReport {
  hadPacks: boolean;
  unpackedPacks: number;
  unpackedFiles: number;
}

export interface PackReport {
  packCount: number;
  pPackCount: number;
  fPackCount: number;
  packedEntries: number;
  removedLooseFiles: number;
  remainingFiles: number;
  totalPackBytes: number;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function listDirSafe(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw err;
  }
}

async function countFilesRecursive(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += await countFilesRecursive(full);
    } else if (entry.isFile()) {
      count++;
    }
  }
  return count;
}

async function removeDirIfEmpty(dir: string): Promise<void> {
  const remaining = await listDirSafe(dir);
  if (remaining.length === 0 && (await pathExists(dir))) {
    await fs.rmdir(dir);
  }
}

interface DiscoveredLooseFile {
  entryName: string;
  fullPath: string;
  packName: string;
}

async function discoverPackableLooseFiles(outputDir: string): Promise<DiscoveredLooseFile[]> {
  const found: DiscoveredLooseFile[] = [];

  const tilesDir = path.join(outputDir, 'tiles');
  for (const fileName of await listDirSafe(tilesDir)) {
    const match = TILE_FILE_RE.exec(fileName);
    if (!match) continue;
    const ix = Number(match[1] ?? match[3]);
    const iz = Number(match[2] ?? match[4]);
    const sx = Math.floor(ix / SUPERTILE_TILE_SPAN);
    const sz = Math.floor(iz / SUPERTILE_TILE_SPAN);
    found.push({
      entryName: `tiles/${fileName}`,
      fullPath: path.join(tilesDir, fileName),
      packName: `p_${sx}_${sz}.bin`,
    });
  }

  const lodDir = path.join(outputDir, 'lod');
  for (const fileName of await listDirSafe(lodDir)) {
    const match = LOD_FILE_RE.exec(fileName);
    if (!match) continue;
    const sx = Number(match[1]);
    const sz = Number(match[2]);
    found.push({
      entryName: `lod/${fileName}`,
      fullPath: path.join(lodDir, fileName),
      packName: `f_${sx}_${sz}.bin`,
    });
  }

  const baseDir = path.join(outputDir, 'base');
  for (const fileName of await listDirSafe(baseDir)) {
    const match = BASE_FILE_RE.exec(fileName);
    if (!match) continue;
    const sx = Number(match[1]);
    const sz = Number(match[2]);
    found.push({
      entryName: `base/${fileName}`,
      fullPath: path.join(baseDir, fileName),
      packName: `f_${sx}_${sz}.bin`,
    });
  }

  found.sort((a, b) => compareStrings(a.entryName, b.entryName));
  return found;
}

/**
 * Unpacks all existing ABPK supertile packs in `outputDir/packs/` back to loose files
 * under `tiles/`, `lod/`, and `base/` without deleting the original pack files.
 */
export async function unpackPacksToLooseFiles(outputDir: string): Promise<UnpackReport> {
  const packsDir = path.join(outputDir, 'packs');
  const packFiles = (await listDirSafe(packsDir))
    .filter((f) => PACK_FILE_RE.test(f))
    .sort(compareStrings);

  if (packFiles.length === 0) {
    return { hadPacks: false, unpackedPacks: 0, unpackedFiles: 0 };
  }

  let unpackedFiles = 0;
  for (const packName of packFiles) {
    const packPath = path.join(packsDir, packName);
    const rawBuf = await fs.readFile(packPath);
    const rawBytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    const parsed = parseMapPack(rawBytes);

    for (const [entryName, meta] of parsed.entries.entries()) {
      if (!ALLOWED_ENTRY_RE.test(entryName)) {
        throw new Error(`Entrada no permitida en ${packName}: "${entryName}"`);
      }
      const targetPath = path.join(outputDir, entryName);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const payload = rawBytes.subarray(meta.offset, meta.offset + meta.length);
      await fs.writeFile(targetPath, payload);
      unpackedFiles++;
    }
  }

  return {
    hadPacks: true,
    unpackedPacks: packFiles.length,
    unpackedFiles,
  };
}

/**
 * Deletes loose packable files (`tiles/`, `lod/`, and `base/b_*`) while keeping
 * `manifest.json`, `graph.bin.gz`, `base/index.json`, and `packs/` untouched.
 */
export async function removeLoosePackableFiles(outputDir: string): Promise<number> {
  const looseFiles = await discoverPackableLooseFiles(outputDir);
  for (const file of looseFiles) {
    await fs.rm(file.fullPath, { force: true });
  }
  await removeDirIfEmpty(path.join(outputDir, 'tiles'));
  await removeDirIfEmpty(path.join(outputDir, 'lod'));
  return looseFiles.length;
}

/**
 * Packs all loose packable files (`tiles/`, `lod/`, `base/b_*`) into deterministic
 * supertile ABPK packs in a temp directory, verifies every single entry byte-for-byte,
 * atomically replaces `outputDir/packs/`, and deletes the packed loose files.
 */
export async function packLooseFiles(outputDir: string): Promise<PackReport> {
  const looseFiles = await discoverPackableLooseFiles(outputDir);
  const packsDir = path.join(outputDir, 'packs');

  if (looseFiles.length === 0) {
    const existingPacks = (await listDirSafe(packsDir)).filter((f) => PACK_FILE_RE.test(f));
    let totalPackBytes = 0;
    let pPackCount = 0;
    let fPackCount = 0;
    for (const name of existingPacks) {
      if (name.startsWith('p_')) pPackCount++;
      else if (name.startsWith('f_')) fPackCount++;
      const st = await fs.stat(path.join(packsDir, name));
      totalPackBytes += st.size;
    }
    const remainingFiles = (await pathExists(outputDir)) ? await countFilesRecursive(outputDir) : 0;
    return {
      packCount: existingPacks.length,
      pPackCount,
      fPackCount,
      packedEntries: 0,
      removedLooseFiles: 0,
      remainingFiles,
      totalPackBytes,
    };
  }

  const groups = new Map<string, DiscoveredLooseFile[]>();
  for (const file of looseFiles) {
    let list = groups.get(file.packName);
    if (!list) {
      list = [];
      groups.set(file.packName, list);
    }
    list.push(file);
  }

  const packNames = [...groups.keys()].sort(compareStrings);
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tmpPacksDir = path.join(outputDir, `packs.tmp-${suffix}`);
  const backupPacksDir = path.join(outputDir, `packs.bak-${suffix}`);

  let pPackCount = 0;
  let fPackCount = 0;
  let packedEntries = 0;
  let totalPackBytes = 0;

  await fs.mkdir(tmpPacksDir, { recursive: true });
  try {
    for (const packName of packNames) {
      const groupFiles = groups.get(packName)!;
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      const expectedByName = new Map<string, Uint8Array>();

      for (const f of groupFiles) {
        const buf = await fs.readFile(f.fullPath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        entries.push({ name: f.entryName, data: bytes });
        expectedByName.set(f.entryName, bytes);
      }

      const packedBytes = encodeMapPack(entries);
      const packPath = path.join(tmpPacksDir, packName);
      await fs.writeFile(packPath, packedBytes);

      // Verify byte-for-byte round-trip directly from disk before swapping packs/.
      const writtenBuf = await fs.readFile(packPath);
      const writtenBytes = new Uint8Array(writtenBuf.buffer, writtenBuf.byteOffset, writtenBuf.byteLength);
      const parsed = parseMapPack(writtenBytes);
      if (parsed.entries.size !== expectedByName.size) {
        throw new Error(
          `Verificación fallida en ${packName}: se esperaban ${expectedByName.size} entradas, se leyeron ${parsed.entries.size}.`
        );
      }
      for (const [entryName, expected] of expectedByName.entries()) {
        const actual = readMapPackEntryCopy(parsed, entryName);
        if (!actual) {
          throw new Error(`Verificación fallida en ${packName}: falta entrada "${entryName}".`);
        }
        if (Buffer.compare(expected, actual) !== 0) {
          throw new Error(`Verificación byte a byte fallida en ${packName}: "${entryName}".`);
        }
      }

      if (packName.startsWith('p_')) pPackCount++;
      else if (packName.startsWith('f_')) fPackCount++;
      packedEntries += expectedByName.size;
      totalPackBytes += packedBytes.byteLength;
    }

    // Atomic directory swap keeping original packs intact if rename fails.
    const hadExistingPacksDir = await pathExists(packsDir);
    if (hadExistingPacksDir) {
      await fs.rename(packsDir, backupPacksDir);
    }
    try {
      await fs.rename(tmpPacksDir, packsDir);
    } catch (swapErr) {
      if (hadExistingPacksDir && (await pathExists(backupPacksDir))) {
        await fs.rename(backupPacksDir, packsDir);
      }
      throw swapErr;
    }
    if (hadExistingPacksDir && (await pathExists(backupPacksDir))) {
      await fs.rm(backupPacksDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (await pathExists(tmpPacksDir)) {
      await fs.rm(tmpPacksDir, { recursive: true, force: true });
    }
    throw err;
  }

  // Delete packed loose files only after packs/ has been verified and swapped in.
  for (const file of looseFiles) {
    await fs.rm(file.fullPath, { force: true });
  }
  await removeDirIfEmpty(path.join(outputDir, 'tiles'));
  await removeDirIfEmpty(path.join(outputDir, 'lod'));

  const remainingFiles = await countFilesRecursive(outputDir);
  return {
    packCount: packNames.length,
    pPackCount,
    fPackCount,
    packedEntries,
    removedLooseFiles: looseFiles.length,
    remainingFiles,
    totalPackBytes,
  };
}
