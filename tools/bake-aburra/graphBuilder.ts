import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { HEIGHT_BASE_M } from './geometry';
import type { DecodedGraphBin, GraphBinStats, TileData } from './types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAGIC = 'ABGR';
const GRAPH_VERSION = 1;

interface TempNode {
  osmId: number;
  x: number;
  z: number;
  y: number;
}

interface TempAdjEdge {
  to: number;
  roadClass: number;
  oneway: number; // 0 two-way, 1 forward, 2 reverse
  nameIdx: number;
}

function internStreetName(table: string[], map: Map<string, number>, name: string): number {
  const existing = map.get(name);
  if (existing !== undefined) return existing;
  const idx = table.length;
  table.push(name);
  map.set(name, idx);
  return idx;
}

function computeLargestWeakComponent(nodeCount: number, adj: TempAdjEdge[][]): number {
  if (nodeCount === 0) return 0;
  // Build undirected adjacency for reachability diagnostic
  const undir: number[][] = Array.from({ length: nodeCount }, () => []);
  for (let u = 0; u < nodeCount; u++) {
    for (const e of adj[u]) {
      undir[u].push(e.to);
      undir[e.to].push(u);
    }
  }

  const visited = new Uint8Array(nodeCount);
  let largest = 0;
  const queue: number[] = [];

  for (let start = 0; start < nodeCount; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    queue.length = 0;
    queue.push(start);
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const nxt of undir[curr]) {
        if (!visited[nxt]) {
          visited[nxt] = 1;
          queue.push(nxt);
        }
      }
    }
    if (queue.length > largest) largest = queue.length;
  }

  return largest;
}

/**
 * Merges graphEdges from every baked tile JSON into a global CSR graph.bin.gz.
 */
export async function buildGlobalGraphBin(
  tilesDir: string,
  outFilePath: string
): Promise<GraphBinStats> {
  let entries: string[];
  try {
    entries = await fs.readdir(tilesDir);
  } catch {
    entries = [];
  }
  const tileFiles = entries.filter((f) => f.startsWith('t_') && f.endsWith('.json.gz')).sort();

  const osmToNodeIdx = new Map<number, number>();
  const nodes: TempNode[] = [];
  const names: string[] = [''];
  const nameMap = new Map<string, number>([['', 0]]);
  const edgeSeen = new Set<string>();
  const adj: TempAdjEdge[][] = [];

  const getOrCreateNode = (osmId: number, x: number, z: number, y: number): number => {
    const existing = osmToNodeIdx.get(osmId);
    if (existing !== undefined) return existing;
    const idx = nodes.length;
    osmToNodeIdx.set(osmId, idx);
    nodes.push({ osmId, x, z, y });
    adj.push([]);
    return idx;
  };

  for (const file of tileFiles) {
    const gz = await fs.readFile(path.join(tilesDir, file));
    const raw = await gunzipAsync(gz);
    const tile = JSON.parse(raw.toString('utf8')) as TileData;

    for (const e of tile.graphEdges) {
      const aY = HEIGHT_BASE_M + e.aYdm * 0.1;
      const bY = HEIGHT_BASE_M + e.bYdm * 0.1;
      const u = getOrCreateNode(e.aOsmId, e.ax, e.az, aY);
      const v = getOrCreateNode(e.bOsmId, e.bx, e.bz, bY);
      if (u === v) continue;

      const dedupeKey = `${e.aOsmId}:${e.bOsmId}:${e.roadClass}:${e.name}`;
      if (edgeSeen.has(dedupeKey)) continue;
      edgeSeen.add(dedupeKey);

      const nameIdx = internStreetName(names, nameMap, e.name);
      if (e.oneway === 1) {
        adj[u].push({ to: v, roadClass: e.roadClass, oneway: 1, nameIdx });
      } else if (e.oneway === -1) {
        adj[v].push({ to: u, roadClass: e.roadClass, oneway: 2, nameIdx });
      } else {
        adj[u].push({ to: v, roadClass: e.roadClass, oneway: 0, nameIdx });
        adj[v].push({ to: u, roadClass: e.roadClass, oneway: 0, nameIdx });
      }
    }
  }

  const nodeCount = nodes.length;
  let edgeCount = 0;
  for (let u = 0; u < nodeCount; u++) edgeCount += adj[u].length;

  const xArr = new Float32Array(nodeCount);
  const zArr = new Float32Array(nodeCount);
  const yArr = new Float32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    xArr[i] = nodes[i].x;
    zArr[i] = nodes[i].z;
    yArr[i] = nodes[i].y;
  }

  const offsets = new Int32Array(nodeCount + 1);
  const neighbors = new Int32Array(edgeCount);
  const roadClass = new Uint8Array(edgeCount);
  const oneway = new Uint8Array(edgeCount);
  const nameIdx = new Int32Array(edgeCount);

  let cursor = 0;
  for (let u = 0; u < nodeCount; u++) {
    offsets[u] = cursor;
    for (const edge of adj[u]) {
      neighbors[cursor] = edge.to;
      roadClass[cursor] = edge.roadClass;
      oneway[cursor] = edge.oneway;
      nameIdx[cursor] = edge.nameIdx;
      cursor++;
    }
  }
  offsets[nodeCount] = cursor;

  const nameTableBuf = Buffer.from(JSON.stringify(names), 'utf8');

  // Header: 4B magic + 5x uint32 (version, nodeCount, edgeCount, nameCount, nameTableBytes) = 24B (4B aligned)
  const headerBytes = 24;
  const xBytes = nodeCount * 4;
  const zBytes = nodeCount * 4;
  const yBytes = nodeCount * 4;
  const offsetsBytes = (nodeCount + 1) * 4;
  const neighborsBytes = edgeCount * 4;
  const rcBytes = edgeCount;
  const owBytes = edgeCount;
  const padTo4 = (4 - ((rcBytes + owBytes) % 4)) % 4;
  const nameIdxBytes = edgeCount * 4;

  const totalBytes =
    headerBytes +
    xBytes +
    zBytes +
    yBytes +
    offsetsBytes +
    neighborsBytes +
    rcBytes +
    owBytes +
    padTo4 +
    nameIdxBytes +
    nameTableBuf.byteLength;

  const out = Buffer.allocUnsafe(totalBytes);
  out.write(MAGIC, 0, 4, 'ascii');
  out.writeUInt32LE(GRAPH_VERSION, 4);
  out.writeUInt32LE(nodeCount, 8);
  out.writeUInt32LE(edgeCount, 12);
  out.writeUInt32LE(names.length, 16);
  out.writeUInt32LE(nameTableBuf.byteLength, 20);

  let off = headerBytes;
  Buffer.from(xArr.buffer).copy(out, off);
  off += xBytes;
  Buffer.from(zArr.buffer).copy(out, off);
  off += zBytes;
  Buffer.from(yArr.buffer).copy(out, off);
  off += yBytes;
  Buffer.from(offsets.buffer).copy(out, off);
  off += offsetsBytes;
  Buffer.from(neighbors.buffer).copy(out, off);
  off += neighborsBytes;
  Buffer.from(roadClass.buffer).copy(out, off);
  off += rcBytes;
  Buffer.from(oneway.buffer).copy(out, off);
  off += owBytes;
  if (padTo4 > 0) {
    out.fill(0, off, off + padTo4);
    off += padTo4;
  }
  Buffer.from(nameIdx.buffer).copy(out, off);
  off += nameIdxBytes;
  nameTableBuf.copy(out, off);

  const gz = await gzipAsync(out, { level: 9 });
  await fs.mkdir(path.dirname(outFilePath), { recursive: true });
  await fs.writeFile(outFilePath, gz);

  const largestComponentNodes = computeLargestWeakComponent(nodeCount, adj);
  const largestComponentPct = nodeCount > 0 ? (largestComponentNodes / nodeCount) * 100 : 100;

  return {
    nodeCount,
    edgeCount,
    nameCount: names.length,
    largestComponentNodes,
    largestComponentPct,
    bytes: gz.byteLength,
  };
}

/**
 * Decodes a gzipped ABGR graph.bin.gz buffer into typed arrays.
 */
export async function readGraphBin(gzBuffer: Buffer): Promise<DecodedGraphBin> {
  const raw = await gunzipAsync(gzBuffer);
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 4) !== MAGIC) {
    throw new Error('Invalid ABGR graph.bin header');
  }
  const version = raw.readUInt32LE(4);
  if (version !== GRAPH_VERSION) {
    throw new Error(`Unsupported graph.bin version: ${version}`);
  }
  const nodeCount = raw.readUInt32LE(8);
  const edgeCount = raw.readUInt32LE(12);
  const nameTableBytes = raw.readUInt32LE(20);

  const ab = new Uint8Array(raw.byteLength);
  ab.set(raw);
  const buf = ab.buffer;

  let off = 24;
  const x = new Float32Array(buf, off, nodeCount);
  off += nodeCount * 4;
  const z = new Float32Array(buf, off, nodeCount);
  off += nodeCount * 4;
  const y = new Float32Array(buf, off, nodeCount);
  off += nodeCount * 4;
  const offsets = new Int32Array(buf, off, nodeCount + 1);
  off += (nodeCount + 1) * 4;
  const neighbors = new Int32Array(buf, off, edgeCount);
  off += edgeCount * 4;
  const roadClass = new Uint8Array(buf, off, edgeCount);
  off += edgeCount;
  const oneway = new Uint8Array(buf, off, edgeCount);
  off += edgeCount;
  const padTo4 = (4 - ((edgeCount * 2) % 4)) % 4;
  off += padTo4;
  const nameIdx = new Int32Array(buf, off, edgeCount);
  off += edgeCount * 4;
  const namesJson = raw.toString('utf8', off, off + nameTableBytes);
  const names = JSON.parse(namesJson) as string[];

  return {
    nodeCount,
    edgeCount,
    x,
    z,
    y,
    offsets,
    neighbors,
    roadClass,
    oneway,
    nameIdx,
    names,
  };
}
