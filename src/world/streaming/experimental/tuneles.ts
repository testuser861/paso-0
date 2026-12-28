import type { RenderRoad, TileData } from '../types';

export type TunnelCategory =
  | 'vehicular_tunnel'
  | 'ramp_or_parking_tunnel'
  | 'pedestrian_tunnel'
  | 'open_depressed'
  | 'surface';

export const TUNNEL_CONNECT_TOL_M = 0.5;

export interface TunnelWorldSegmentInput {
  id?: string;
  osmId: number;
  roadClass: number;
  widthM: number;
  oneway?: -1 | 0 | 1;
  bridge?: boolean;
  tunnel: boolean;
  layer: number;
  xs: ArrayLike<number>;
  zs: ArrayLike<number>;
}

export interface TunnelWorldSegment {
  id: string;
  osmId: number;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  category: TunnelCategory;
  xs: Float64Array;
  zs: Float64Array;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  lengthM: number;
}

export interface TunnelChainSegment {
  segment: TunnelWorldSegment;
  /** True when traversed from start -> end along the chain order. */
  forward: boolean;
}

export interface TunnelChain {
  id: string;
  category: Exclude<TunnelCategory, 'open_depressed' | 'surface'>;
  segments: TunnelWorldSegment[];
  orderedSegments: TunnelChainSegment[];
  totalLengthM: number;
  maxWidthM: number;
  minLayer: number;
  isClosedLoop: boolean;
}

export function quantizeDm(v: number): number {
  return Math.round(v * 10) / 10;
}

function quantizeDmInt(v: number): number {
  return Math.round(v * 10);
}

function comparePointsDm(ax: number, az: number, bx: number, bz: number): number {
  const aix = quantizeDmInt(ax);
  const bix = quantizeDmInt(bx);
  if (aix !== bix) return aix - bix;
  return quantizeDmInt(az) - quantizeDmInt(bz);
}

function computePolylineLengthM(xs: ArrayLike<number>, zs: ArrayLike<number>): number {
  let len = 0;
  for (let i = 1; i < xs.length; i++) {
    len += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  return len;
}

function buildCanonicalVertexSignature(
  xs: ArrayLike<number>,
  zs: ArrayLike<number>,
  reverse: boolean
): string {
  const n = xs.length;
  const parts = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    const idx = reverse ? n - 1 - i : i;
    parts[i] = `${quantizeDmInt(xs[idx])},${quantizeDmInt(zs[idx])}`;
  }
  return parts.join(';');
}

function makeCanonicalSegmentKey(seg: {
  osmId: number;
  roadClass: number;
  tunnel: boolean;
  bridge: boolean;
  layer: number;
  xs: ArrayLike<number>;
  zs: ArrayLike<number>;
}): string {
  const fwd = buildCanonicalVertexSignature(seg.xs, seg.zs, false);
  const rev = buildCanonicalVertexSignature(seg.xs, seg.zs, true);
  const geomSig = fwd <= rev ? fwd : rev;
  const flags = `${seg.bridge ? 'b' : ''}${seg.tunnel ? 't' : ''}`;
  return `${seg.osmId}:${seg.roadClass}:L${seg.layer}:${flags}:${geomSig}`;
}

/**
 * General classification of underground/depressed/surface ways using only OSM-derived
 * topology tags (`tunnel`, `roadClass`, `layer`). Never uses hardcoded OSM IDs or names.
 */
export function classifyUndergroundRoad(
  road: Pick<RenderRoad, 'tunnel' | 'roadClass' | 'layer'>
): TunnelCategory {
  if (road.tunnel) {
    if (road.roadClass >= 0 && road.roadClass <= 3) return 'vehicular_tunnel';
    if (road.roadClass === 4) return 'ramp_or_parking_tunnel';
    return 'pedestrian_tunnel';
  }
  if (road.layer < 0) return 'open_depressed';
  return 'surface';
}

function normalizeSegment(input: TunnelWorldSegmentInput): TunnelWorldSegment | null {
  const n = Math.min(input.xs.length, input.zs.length);
  if (n < 2) return null;
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = Number(input.xs[i]);
    const z = Number(input.zs[i]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    xs[i] = x;
    zs[i] = z;
  }
  const lengthM = computePolylineLengthM(xs, zs);
  if (lengthM < 1e-4) return null;

  const layer = Number.isFinite(input.layer) ? Math.round(input.layer) : 0;
  const bridge = Boolean(input.bridge);
  const tunnel = Boolean(input.tunnel);
  const category = classifyUndergroundRoad({
    tunnel,
    roadClass: input.roadClass,
    layer,
  });
  const id =
    input.id ??
    makeCanonicalSegmentKey({
      osmId: input.osmId,
      roadClass: input.roadClass,
      tunnel,
      bridge,
      layer,
      xs,
      zs,
    });

  return {
    id,
    osmId: input.osmId,
    roadClass: input.roadClass,
    widthM: Number.isFinite(input.widthM) && input.widthM > 0 ? input.widthM : 4.0,
    oneway: input.oneway ?? 0,
    bridge,
    tunnel,
    layer,
    category,
    xs,
    zs,
    startX: xs[0],
    startZ: zs[0],
    endX: xs[n - 1],
    endZ: zs[n - 1],
    lengthM,
  };
}

/**
 * Converts tile-local `RenderRoad[]` (integer decimeters) into world-space segment inputs.
 */
export function worldSegmentsFromRenderRoads(
  roads: ReadonlyArray<RenderRoad>,
  tileCenterX: number,
  tileCenterZ: number
): TunnelWorldSegmentInput[] {
  const out: TunnelWorldSegmentInput[] = [];
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    const pts = r.ptsDm;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;
    const xs = new Float64Array(count);
    const zs = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      xs[k] = tileCenterX + pts[k * 2] * 0.1;
      zs[k] = tileCenterZ + pts[k * 2 + 1] * 0.1;
    }
    out.push({
      osmId: r.osmId,
      roadClass: r.roadClass,
      widthM: r.widthM,
      oneway: r.oneway,
      bridge: r.bridge,
      tunnel: r.tunnel,
      layer: r.layer,
      xs,
      zs,
    });
  }
  return out;
}

/**
 * Deduplicates world segments coming from overlapping neighboring tiles deterministically.
 */
export function deduplicateTunnelWorldSegments(
  inputs: ReadonlyArray<TunnelWorldSegmentInput>
): TunnelWorldSegment[] {
  const byKey = new Map<string, TunnelWorldSegment>();
  for (let i = 0; i < inputs.length; i++) {
    const seg = normalizeSegment(inputs[i]);
    if (!seg) continue;
    const dedupKey = makeCanonicalSegmentKey(seg);
    if (!byKey.has(dedupKey)) {
      byKey.set(dedupKey, seg);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function getSegmentEndpoint(seg: TunnelWorldSegment, atStart: boolean): [number, number] {
  return atStart ? [seg.startX, seg.startZ] : [seg.endX, seg.endZ];
}

function endpointsClose(ax: number, az: number, bx: number, bz: number, tolSq: number): boolean {
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz <= tolSq;
}

function minEndpointOfSegment(seg: TunnelWorldSegment): [number, number] {
  return comparePointsDm(seg.startX, seg.startZ, seg.endX, seg.endZ) <= 0
    ? [seg.startX, seg.startZ]
    : [seg.endX, seg.endZ];
}

interface ChainAdjEntry {
  neighborIdx: number;
  enterAtStart: boolean;
  distSq: number;
}

function buildComponentAdjacency(
  comp: ReadonlyArray<TunnelWorldSegment>,
  tolM: number
): Array<[ChainAdjEntry[], ChainAdjEntry[]]> {
  const tolSq = tolM * tolM;
  const adj: Array<[ChainAdjEntry[], ChainAdjEntry[]]> = comp.map(() => [[], []]);
  for (let i = 0; i < comp.length; i++) {
    const a = comp[i];
    for (let j = i + 1; j < comp.length; j++) {
      const b = comp[j];
      for (let ea = 0; ea < 2; ea++) {
        const [ax, az] = getSegmentEndpoint(a, ea === 0);
        for (let eb = 0; eb < 2; eb++) {
          const [bx, bz] = getSegmentEndpoint(b, eb === 0);
          const dx = ax - bx;
          const dz = az - bz;
          const d2 = dx * dx + dz * dz;
          if (d2 <= tolSq) {
            adj[i][ea].push({ neighborIdx: j, enterAtStart: eb === 0, distSq: d2 });
            adj[j][eb].push({ neighborIdx: i, enterAtStart: ea === 0, distSq: d2 });
          }
        }
      }
    }
  }
  for (let i = 0; i < comp.length; i++) {
    for (let e = 0; e < 2; e++) {
      adj[i][e].sort(
        (u, v) =>
          u.distSq - v.distSq ||
          comp[u.neighborIdx].id.localeCompare(comp[v.neighborIdx].id)
      );
    }
  }
  return adj;
}

function orderComponentSegments(
  comp: ReadonlyArray<TunnelWorldSegment>,
  adj: ReadonlyArray<[ChainAdjEntry[], ChainAdjEntry[]]>
): { ordered: TunnelChainSegment[]; isClosedLoop: boolean } {
  if (comp.length === 1) {
    const s = comp[0];
    const startIsMin = comparePointsDm(s.startX, s.startZ, s.endX, s.endZ) <= 0;
    const isClosedLoop =
      endpointsClose(s.startX, s.startZ, s.endX, s.endZ, TUNNEL_CONNECT_TOL_M * TUNNEL_CONNECT_TOL_M);
    return {
      ordered: [{ segment: s, forward: startIsMin }],
      isClosedLoop,
    };
  }

  // Find degree-1 endpoints (linear chain anchors)
  const terminals: Array<{ segIdx: number; atStart: boolean; x: number; z: number }> = [];
  for (let i = 0; i < comp.length; i++) {
    if (adj[i][0].length === 0) {
      terminals.push({ segIdx: i, atStart: true, x: comp[i].startX, z: comp[i].startZ });
    }
    if (adj[i][1].length === 0) {
      terminals.push({ segIdx: i, atStart: false, x: comp[i].endX, z: comp[i].endZ });
    }
  }

  const isClosedLoop = terminals.length === 0;
  let startIdx = 0;
  let enterAtStart = true;

  if (terminals.length > 0) {
    terminals.sort(
      (a, b) =>
        comparePointsDm(a.x, a.z, b.x, b.z) ||
        comp[a.segIdx].id.localeCompare(comp[b.segIdx].id)
    );
    startIdx = terminals[0].segIdx;
    enterAtStart = terminals[0].atStart;
  } else {
    // Closed loop: pick segment with minimum endpoint deterministically
    let bestPt = minEndpointOfSegment(comp[0]);
    for (let i = 1; i < comp.length; i++) {
      const pt = minEndpointOfSegment(comp[i]);
      const cmp = comparePointsDm(pt[0], pt[1], bestPt[0], bestPt[1]);
      if (cmp < 0 || (cmp === 0 && comp[i].id.localeCompare(comp[startIdx].id) < 0)) {
        startIdx = i;
        bestPt = pt;
      }
    }
    enterAtStart =
      comparePointsDm(
        comp[startIdx].startX,
        comp[startIdx].startZ,
        comp[startIdx].endX,
        comp[startIdx].endZ
      ) <= 0;
  }

  const visited = new Uint8Array(comp.length);
  const ordered: TunnelChainSegment[] = [];

  let curIdx = startIdx;
  let curEnterAtStart = enterAtStart;
  while (curIdx >= 0 && !visited[curIdx]) {
    visited[curIdx] = 1;
    ordered.push({ segment: comp[curIdx], forward: curEnterAtStart });
    const exitSide = curEnterAtStart ? 1 : 0;
    const nextList = adj[curIdx][exitSide];
    let nextIdx = -1;
    let nextEnterAtStart = true;
    for (let k = 0; k < nextList.length; k++) {
      if (!visited[nextList[k].neighborIdx]) {
        nextIdx = nextList[k].neighborIdx;
        nextEnterAtStart = nextList[k].enterAtStart;
        break;
      }
    }
    curIdx = nextIdx;
    curEnterAtStart = nextEnterAtStart;
  }

  // In case of branching tunnels (degree >= 3), append remaining segments deterministically
  if (ordered.length < comp.length) {
    const remaining: number[] = [];
    for (let i = 0; i < comp.length; i++) {
      if (!visited[i]) remaining.push(i);
    }
    remaining.sort((a, b) => comp[a].id.localeCompare(comp[b].id));
    for (let k = 0; k < remaining.length; k++) {
      const idx = remaining[k];
      const s = comp[idx];
      const fwd = comparePointsDm(s.startX, s.startZ, s.endX, s.endZ) <= 0;
      ordered.push({ segment: s, forward: fwd });
    }
  }

  return { ordered, isClosedLoop };
}

/**
 * Groups contiguous `tunnel: true` segments of the same category (within `connectTolM` in world
 * space) into deterministic `TunnelChain`s independent of input ordering and tile borders.
 * Open depressed roads (`layer < 0 && !tunnel`) and surface roads are excluded.
 */
export function buildTunnelChains(
  inputs: ReadonlyArray<TunnelWorldSegmentInput>,
  connectTolM = TUNNEL_CONNECT_TOL_M
): TunnelChain[] {
  const deduped = deduplicateTunnelWorldSegments(inputs);
  const tunnelSegs = deduped.filter(
    (
      seg
    ): seg is TunnelWorldSegment & {
      category: Exclude<TunnelCategory, 'open_depressed' | 'surface'>;
    } => seg.tunnel && seg.category !== 'open_depressed' && seg.category !== 'surface'
  );
  if (tunnelSegs.length === 0) return [];

  const tolSq = connectTolM * connectTolM;
  const cellM = Math.max(2.0, connectTolM * 2.0);
  type EpEntry = { segIdx: number; x: number; z: number };
  const buckets = new Map<string, EpEntry[]>();

  const bucketKey = (cat: string, x: number, z: number): string =>
    `${cat}:${Math.floor(x / cellM)}_${Math.floor(z / cellM)}`;

  const insertEp = (cat: string, segIdx: number, x: number, z: number): void => {
    const k = bucketKey(cat, x, z);
    let arr = buckets.get(k);
    if (!arr) {
      arr = [];
      buckets.set(k, arr);
    }
    arr.push({ segIdx, x, z });
  };

  for (let i = 0; i < tunnelSegs.length; i++) {
    const s = tunnelSegs[i];
    insertEp(s.category, i, s.startX, s.startZ);
    insertEp(s.category, i, s.endX, s.endZ);
  }

  const findNeighbors = (cat: string, x: number, z: number, out: number[]): void => {
    out.length = 0;
    const c0 = Math.floor((x - connectTolM) / cellM);
    const c1 = Math.floor((x + connectTolM) / cellM);
    const r0 = Math.floor((z - connectTolM) / cellM);
    const r1 = Math.floor((z + connectTolM) / cellM);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = buckets.get(`${cat}:${c}_${r}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const e = list[i];
          const dx = e.x - x;
          const dz = e.z - z;
          if (dx * dx + dz * dz <= tolSq) {
            out.push(e.segIdx);
          }
        }
      }
    }
  };

  const visited = new Uint8Array(tunnelSegs.length);
  const chains: TunnelChain[] = [];
  const nbScratch: number[] = [];

  for (let i = 0; i < tunnelSegs.length; i++) {
    if (visited[i]) continue;
    const cat = tunnelSegs[i].category;
    const comp: TunnelWorldSegment[] = [];
    const queue: number[] = [i];
    visited[i] = 1;

    while (queue.length > 0) {
      const curIdx = queue.shift()!;
      const cur = tunnelSegs[curIdx];
      comp.push(cur);

      for (const atStart of [true, false]) {
        const [ex, ez] = getSegmentEndpoint(cur, atStart);
        findNeighbors(cat, ex, ez, nbScratch);
        for (let k = 0; k < nbScratch.length; k++) {
          const nbIdx = nbScratch[k];
          if (!visited[nbIdx]) {
            visited[nbIdx] = 1;
            queue.push(nbIdx);
          }
        }
      }
    }

    const adj = buildComponentAdjacency(comp, connectTolM);
    const { ordered, isClosedLoop } = orderComponentSegments(comp, adj);
    const orderedSegs = ordered.map((o) => o.segment);

    let totalLengthM = 0;
    let maxWidthM = 0;
    let minLayer = Infinity;
    let minEndX = Infinity;
    let minEndZ = Infinity;
    const osmIdSet = new Set<number>();

    for (let k = 0; k < orderedSegs.length; k++) {
      const s = orderedSegs[k];
      totalLengthM += s.lengthM;
      if (s.widthM > maxWidthM) maxWidthM = s.widthM;
      if (s.layer < minLayer) minLayer = s.layer;
      osmIdSet.add(s.osmId);
      const pt = minEndpointOfSegment(s);
      if (comparePointsDm(pt[0], pt[1], minEndX, minEndZ) < 0) {
        minEndX = pt[0];
        minEndZ = pt[1];
      }
    }

    const osmIds = Array.from(osmIdSet).sort((a, b) => a - b);
    const id = `tun:${cat}:${quantizeDmInt(minEndX)},${quantizeDmInt(minEndZ)}:${osmIds.join(',')}:${Math.round(totalLengthM * 10)}`;

    chains.push({
      id,
      category: cat,
      segments: orderedSegs,
      orderedSegments: ordered,
      totalLengthM: Math.round(totalLengthM * 100) / 100,
      maxWidthM,
      minLayer: Number.isFinite(minLayer) ? minLayer : -1,
      isClosedLoop,
    });
  }

  chains.sort((a, b) => a.id.localeCompare(b.id));
  return chains;
}

export type TunnelPortalOuterKind = 'surface_road' | 'open_depressed' | 'dead_end';

export interface TunnelPortal {
  id: string;
  chainId: string;
  x: number;
  z: number;
  /** Unit vector pointing inward into the tunnel. */
  dirX: number;
  dirZ: number;
  /** Unit lateral normal: (-dirZ, dirX). */
  rightX: number;
  rightZ: number;
  widthM: number;
  outerSegmentId?: string;
  outerKind: TunnelPortalOuterKind;
}

function computeInwardUnitDir(
  seg: TunnelWorldSegment,
  atStart: boolean
): { dirX: number; dirZ: number } {
  const n = seg.xs.length;
  const ax = atStart ? seg.xs[0] : seg.xs[n - 1];
  const az = atStart ? seg.zs[0] : seg.zs[n - 1];
  let fallbackDx = 0;
  let fallbackDz = 0;
  let fallbackLen = 0;

  if (atStart) {
    for (let i = 1; i < n; i++) {
      const dx = seg.xs[i] - ax;
      const dz = seg.zs[i] - az;
      const d = Math.hypot(dx, dz);
      if (d > fallbackLen) {
        fallbackDx = dx;
        fallbackDz = dz;
        fallbackLen = d;
      }
      if (d >= 2.0 || (i === 1 && d >= 0.2 && n === 2)) {
        return { dirX: dx / d, dirZ: dz / d };
      }
    }
  } else {
    for (let i = n - 2; i >= 0; i--) {
      const dx = seg.xs[i] - ax;
      const dz = seg.zs[i] - az;
      const d = Math.hypot(dx, dz);
      if (d > fallbackLen) {
        fallbackDx = dx;
        fallbackDz = dz;
        fallbackLen = d;
      }
      if (d >= 2.0 || (i === n - 2 && d >= 0.2 && n === 2)) {
        return { dirX: dx / d, dirZ: dz / d };
      }
    }
  }

  if (fallbackLen > 1e-6) {
    return { dirX: fallbackDx / fallbackLen, dirZ: fallbackDz / fallbackLen };
  }
  return { dirX: 1, dirZ: 0 };
}

/**
 * Detects real tunnel portals (surface/depressed <-> tunnel transitions only).
 * Interior split nodes between consecutive OSM tunnel ways are ignored, and closed
 * loops emit zero portals. Deterministic and border-invariant.
 */
export function detectTunnelPortals(
  chains: ReadonlyArray<TunnelChain>,
  allWorldSegments: ReadonlyArray<TunnelWorldSegmentInput>,
  snapTolM = 0.75
): TunnelPortal[] {
  if (chains.length === 0) return [];
  const tolSq = snapTolM * snapTolM;
  const dedupedAll = deduplicateTunnelWorldSegments(allWorldSegments);
  const outerSegs = dedupedAll.filter((s) => !s.tunnel);

  const cellM = Math.max(2.0, snapTolM * 2.0);
  type OuterEp = { seg: TunnelWorldSegment; x: number; z: number };
  const outerBuckets = new Map<string, OuterEp[]>();

  const insertOuterEp = (seg: TunnelWorldSegment, x: number, z: number): void => {
    const k = `${Math.floor(x / cellM)}_${Math.floor(z / cellM)}`;
    let list = outerBuckets.get(k);
    if (!list) {
      list = [];
      outerBuckets.set(k, list);
    }
    list.push({ seg, x, z });
  };

  for (let i = 0; i < outerSegs.length; i++) {
    const s = outerSegs[i];
    insertOuterEp(s, s.startX, s.startZ);
    insertOuterEp(s, s.endX, s.endZ);
  }

  const findNearestOuter = (
    x: number,
    z: number
  ): { seg: TunnelWorldSegment | null; kind: TunnelPortalOuterKind } => {
    const c0 = Math.floor((x - snapTolM) / cellM);
    const c1 = Math.floor((x + snapTolM) / cellM);
    const r0 = Math.floor((z - snapTolM) / cellM);
    const r1 = Math.floor((z + snapTolM) / cellM);

    let bestSeg: TunnelWorldSegment | null = null;
    let bestDistSq = Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = outerBuckets.get(`${c}_${r}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ep = list[i];
          const dx = ep.x - x;
          const dz = ep.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 > tolSq) continue;
          if (
            d2 < bestDistSq - 1e-6 ||
            (Math.abs(d2 - bestDistSq) <= 1e-6 &&
              (!bestSeg || ep.seg.id.localeCompare(bestSeg.id) < 0))
          ) {
            bestDistSq = d2;
            bestSeg = ep.seg;
          }
        }
      }
    }

    if (!bestSeg) return { seg: null, kind: 'dead_end' };
    return {
      seg: bestSeg,
      kind: bestSeg.layer < 0 ? 'open_depressed' : 'surface_road',
    };
  };

  const portalById = new Map<string, TunnelPortal>();

  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    if (chain.isClosedLoop || chain.segments.length === 0) continue;

    const adj = buildComponentAdjacency(chain.segments, snapTolM);
    for (let si = 0; si < chain.segments.length; si++) {
      const seg = chain.segments[si];
      for (let side = 0; side < 2; side++) {
        if (adj[si][side].length > 0) continue; // Interior split between tunnel segments

        const atStart = side === 0;
        const px = atStart ? seg.startX : seg.endX;
        const pz = atStart ? seg.startZ : seg.endZ;
        const { dirX, dirZ } = computeInwardUnitDir(seg, atStart);
        const rightX = -dirZ;
        const rightZ = dirX;
        const outer = findNearestOuter(px, pz);
        const id = `portal:${chain.id}:${quantizeDmInt(px)},${quantizeDmInt(pz)}`;

        if (!portalById.has(id)) {
          portalById.set(id, {
            id,
            chainId: chain.id,
            x: quantizeDm(px),
            z: quantizeDm(pz),
            dirX,
            dirZ,
            rightX,
            rightZ,
            widthM: Math.max(3.5, seg.widthM),
            ...(outer.seg ? { outerSegmentId: outer.seg.id } : {}),
            outerKind: outer.kind,
          });
        }
      }
    }
  }

  return Array.from(portalById.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export const TUNNEL_MIN_CLEARANCE_M = 6.0;
export const TUNNEL_TARGET_GRADE = 0.08;
export const TUNNEL_MAX_GRADE = 0.12;

export interface TunnelProfilePoint {
  x: number;
  z: number;
  s: number;
  y: number;
  terrainY: number;
  clearanceM: number;
  isPortal: boolean;
}

export interface SolvedTunnelProfile {
  chainId: string;
  category: TunnelChain['category'];
  points: TunnelProfilePoint[];
  minClearanceM: number;
  maxGrade: number;
  meetsClearance: boolean;
  portalYs: Record<string, number>;
  warnings: string[];
}

export interface SolveTunnelProfileOptions {
  minClearanceM?: number;
  targetGrade?: number;
  maxGrade?: number;
  sampleSpacingM?: number;
  portalSnapTolM?: number;
  sampleAnchorY?: (portal: TunnelPortal) => number;
  sampleOverheadRoadY?: (x: number, z: number) => number | null | undefined;
}

function sampleChainPolylineXZ(
  chain: TunnelChain,
  spacingM: number
): { xs: number[]; zs: number[]; ss: number[] } {
  const xs: number[] = [];
  const zs: number[] = [];
  const ss: number[] = [];
  let accumS = 0;

  const pushPt = (x: number, z: number): void => {
    if (xs.length > 0) {
      const dx = x - xs[xs.length - 1];
      const dz = z - zs[zs.length - 1];
      const d = Math.hypot(dx, dz);
      if (d < 1e-4) return;
      accumS += d;
    }
    xs.push(x);
    zs.push(z);
    ss.push(accumS);
  };

  for (let si = 0; si < chain.orderedSegments.length; si++) {
    const { segment, forward } = chain.orderedSegments[si];
    const n = segment.xs.length;
    for (let k = 0; k < n; k++) {
      const idx = forward ? k : n - 1 - k;
      const px = segment.xs[idx];
      const pz = segment.zs[idx];
      if (xs.length === 0) {
        pushPt(px, pz);
        continue;
      }
      const lx = xs[xs.length - 1];
      const lz = zs[zs.length - 1];
      const d = Math.hypot(px - lx, pz - lz);
      if (d < 1e-4) continue;
      const steps = Math.max(1, Math.ceil(d / spacingM));
      for (let st = 1; st <= steps; st++) {
        const t = st / steps;
        pushPt(lx + (px - lx) * t, lz + (pz - lz) * t);
      }
    }
  }

  return { xs, zs, ss };
}

function buildEnvelopeYs(
  ss: ReadonlyArray<number>,
  capY: ReadonlyArray<number>,
  portalIndices: ReadonlyArray<{ idx: number; anchorY: number }>,
  gradeLimit: number
): number[] {
  const n = ss.length;
  const ys = new Array<number>(n);
  const pinned = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    ys[i] = capY[i];
  }
  for (let p = 0; p < portalIndices.length; p++) {
    const { idx, anchorY } = portalIndices[p];
    ys[idx] = anchorY;
    pinned[idx] = true;
  }

  if (portalIndices.length > 0) {
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      let lowerBound = -Infinity;
      let upperBound = Infinity;
      for (let p = 0; p < portalIndices.length; p++) {
        const { idx, anchorY } = portalIndices[p];
        const dist = Math.abs(ss[i] - ss[idx]);
        const dropMin = anchorY - gradeLimit * dist;
        const riseMax = anchorY + gradeLimit * dist;
        if (dropMin > lowerBound) lowerBound = dropMin;
        if (riseMax < upperBound) upperBound = riseMax;
      }
      // If portal anchors are mutually unreachable within gradeLimit, clamp to their midpoint range
      if (lowerBound > upperBound) {
        ys[i] = (lowerBound + upperBound) * 0.5;
      } else {
        if (ys[i] < lowerBound) ys[i] = lowerBound;
        if (ys[i] > upperBound) ys[i] = upperBound;
      }
    }
  }

  // Exact symmetric L-Lipschitz lower projection (cannot exceed upperBound because
  // upperBound itself is L-Lipschitz around every pinned portal):
  //   Forward:  y[i] >= y[i-1] - L * ds
  //   Backward: y[i] >= y[i+1] - L * ds  (equiv. y[i+1] <= y[i] + L * ds)
  for (let i = 1; i < n; i++) {
    if (pinned[i]) continue;
    const ds = ss[i] - ss[i - 1];
    const minY = ys[i - 1] - gradeLimit * ds;
    if (ys[i] < minY) ys[i] = minY;
  }
  for (let i = n - 2; i >= 0; i--) {
    if (pinned[i]) continue;
    const ds = ss[i + 1] - ss[i];
    const minY = ys[i + 1] - gradeLimit * ds;
    if (ys[i] < minY) ys[i] = minY;
  }

  return ys;
}

/**
 * Solves a smooth, deterministic, border-symmetric longitudinal elevation profile for a
 * `TunnelChain`. Anchors portals to exterior road/terrain height, enforces clearance beneath
 * terrain (and optional overhead roads), and bounds grades to `maxGrade` (default 12%).
 */
export function solveTunnelChainProfile(
  chain: TunnelChain,
  portals: ReadonlyArray<TunnelPortal>,
  sampleTerrainY: (x: number, z: number) => number,
  options?: SolveTunnelProfileOptions
): SolvedTunnelProfile {
  const minClearanceM = options?.minClearanceM ?? TUNNEL_MIN_CLEARANCE_M;
  const targetGrade = options?.targetGrade ?? TUNNEL_TARGET_GRADE;
  const maxGrade = options?.maxGrade ?? TUNNEL_MAX_GRADE;
  const spacingM = options?.sampleSpacingM ?? 5.0;
  const portalSnapTolM = options?.portalSnapTolM ?? 1.0;

  const { xs, zs, ss } = sampleChainPolylineXZ(chain, spacingM);
  const n = xs.length;
  if (n === 0) {
    return {
      chainId: chain.id,
      category: chain.category,
      points: [],
      minClearanceM: 0,
      maxGrade: 0,
      meetsClearance: false,
      portalYs: {},
      warnings: ['cadena_sin_vertices'],
    };
  }

  const terrainYs = new Array<number>(n);
  const capYs = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const ty = sampleTerrainY(xs[i], zs[i]);
    terrainYs[i] = ty;
    let cap = ty - minClearanceM;
    if (options?.sampleOverheadRoadY) {
      const ov = options.sampleOverheadRoadY(xs[i], zs[i]);
      if (ov != null && Number.isFinite(ov)) {
        cap = Math.min(cap, ov - minClearanceM);
      }
    }
    capYs[i] = cap;
  }

  const chainPortals = portals.filter((p) => p.chainId === chain.id);
  const isPortalFlag = new Array<boolean>(n).fill(false);
  const portalIndices: Array<{ idx: number; anchorY: number; portalId: string }> = [];
  const portalYs: Record<string, number> = {};
  let unanchoredMountainDeadEnd = false;

  if (!chain.isClosedLoop) {
    const candidateEnds = n === 1 ? [0] : [0, n - 1];
    const resolvedEnds: Array<{
      idx: number;
      matched: TunnelPortal | null;
      anchorY: number;
      isReal: boolean;
      terY: number;
    }> = [];
    for (let e = 0; e < candidateEnds.length; e++) {
      const idx = candidateEnds[e];
      let matched: TunnelPortal | null = null;
      let bestDist = Infinity;
      for (let pi = 0; pi < chainPortals.length; pi++) {
        const p = chainPortals[pi];
        const d = Math.hypot(p.x - xs[idx], p.z - zs[idx]);
        if (d <= portalSnapTolM && d < bestDist) {
          bestDist = d;
          matched = p;
        }
      }
      const isReal = matched !== null && matched.outerKind !== 'dead_end';
      const anchorY = matched
        ? options?.sampleAnchorY
          ? options.sampleAnchorY(matched)
          : sampleTerrainY(matched.x, matched.z)
        : terrainYs[idx];
      resolvedEnds.push({ idx, matched, anchorY, isReal, terY: terrainYs[idx] });
    }

    const realEnds = resolvedEnds.filter((r) => r.isReal);
    const hasDeepDeadEnd =
      realEnds.length > 0 &&
      resolvedEnds.some((r) => !r.isReal && Math.abs(r.terY - realEnds[0].anchorY) > 8.0);

    if (hasDeepDeadEnd) {
      unanchoredMountainDeadEnd = true;
      for (let e = 0; e < realEnds.length; e++) {
        const re = realEnds[e];
        isPortalFlag[re.idx] = true;
        const pid = re.matched!.id;
        portalIndices.push({ idx: re.idx, anchorY: re.anchorY, portalId: pid });
        portalYs[pid] = Math.round(re.anchorY * 1000) / 1000;
      }
    } else {
      for (let e = 0; e < resolvedEnds.length; e++) {
        const re = resolvedEnds[e];
        isPortalFlag[re.idx] = true;
        const pid = re.matched ? re.matched.id : `end:${re.idx}`;
        portalIndices.push({ idx: re.idx, anchorY: re.anchorY, portalId: pid });
        portalYs[pid] = Math.round(re.anchorY * 1000) / 1000;
      }
    }
  }

  const totalLen = ss[n - 1];
  const computeCoreClearance = (ys: ReadonlyArray<number>): number => {
    const rampDist = minClearanceM / Math.max(0.01, maxGrade);
    let minCore = Infinity;
    let foundCore = false;
    for (let i = 0; i < n; i++) {
      if (isPortalFlag[i]) continue;
      if (portalIndices.length >= 2) {
        const dStart = ss[i];
        const dEnd = totalLen - ss[i];
        if (dStart < rampDist - 1e-4 || dEnd < rampDist - 1e-4) continue;
      } else if (unanchoredMountainDeadEnd && portalIndices.length === 1) {
        const distFromPortal = Math.abs(ss[i] - ss[portalIndices[0].idx]);
        if (distFromPortal < rampDist - 1e-4) continue;
      }
      foundCore = true;
      const clr = capYs[i] + minClearanceM - ys[i];
      if (clr < minCore) minCore = clr;
    }
    if (!foundCore) {
      // Short tunnel: evaluate interior midpoint(s)
      const midIdx = n >> 1;
      return capYs[midIdx] + minClearanceM - ys[midIdx];
    }
    return minCore;
  };

  let solvedYs: number[];
  let coreClearance: number;
  if (unanchoredMountainDeadEnd && portalIndices.length === 1) {
    // Tunnel enters a hillside/mountain and leaves the tile window before emerging:
    // keep a flat, border-symmetric grade from the real portal anchor instead of
    // diving/climbing toward the clipped mountain-top height. Only push down beneath
    // overhead roads when explicitly sampled.
    const anchorY = portalIndices[0].anchorY;
    const overheadCapYs = new Array<number>(n);
    let hasOverheadDrop = false;
    for (let i = 0; i < n; i++) {
      let cap = anchorY;
      if (options?.sampleOverheadRoadY) {
        const ov = options.sampleOverheadRoadY(xs[i], zs[i]);
        if (ov != null && Number.isFinite(ov) && ov - minClearanceM < cap) {
          cap = ov - minClearanceM;
          hasOverheadDrop = true;
        }
      }
      overheadCapYs[i] = cap;
    }
    solvedYs = hasOverheadDrop
      ? buildEnvelopeYs(ss, overheadCapYs, portalIndices, Math.min(targetGrade, maxGrade))
      : new Array<number>(n).fill(anchorY);
    coreClearance = computeCoreClearance(solvedYs);
  } else {
    // Try smooth targetGrade first; if clearance isn't met, relax to maxGrade
    solvedYs = buildEnvelopeYs(ss, capYs, portalIndices, Math.min(targetGrade, maxGrade));
    coreClearance = computeCoreClearance(solvedYs);
    if (coreClearance < minClearanceM - 0.05 && targetGrade < maxGrade) {
      solvedYs = buildEnvelopeYs(ss, capYs, portalIndices, maxGrade);
      coreClearance = computeCoreClearance(solvedYs);
    }
  }

  // Build output points and measure actual maxGrade / minClearance
  const points: TunnelProfilePoint[] = new Array<TunnelProfilePoint>(n);
  let measuredMaxGrade = 0;
  for (let i = 0; i < n; i++) {
    const clearanceM = terrainYs[i] - solvedYs[i];
    points[i] = {
      x: xs[i],
      z: zs[i],
      s: ss[i],
      y: solvedYs[i],
      terrainY: terrainYs[i],
      clearanceM,
      isPortal: isPortalFlag[i],
    };
    if (i > 0) {
      const ds = ss[i] - ss[i - 1];
      if (ds > 1e-4) {
        const g = Math.abs(solvedYs[i] - solvedYs[i - 1]) / ds;
        if (g > measuredMaxGrade) measuredMaxGrade = g;
      }
    }
  }

  const meetsClearance = coreClearance >= minClearanceM - 0.05;
  const warnings: string[] = [];
  if (!meetsClearance) {
    warnings.push('rampa_corta_galibo_insuficiente');
  }

  return {
    chainId: chain.id,
    category: chain.category,
    points,
    minClearanceM: Math.round(coreClearance * 100) / 100,
    maxGrade: Math.round(measuredMaxGrade * 10000) / 10000,
    meetsClearance,
    portalYs,
    warnings,
  };
}

/**
 * Linearly interpolates the solved elevation `y` at station `s` (meters along the chain).
 */
export function sampleSolvedTunnelY(profile: SolvedTunnelProfile, s: number): number {
  const pts = profile.points;
  const n = pts.length;
  if (n === 0) return 0;
  if (s <= pts[0].s) return pts[0].y;
  if (s >= pts[n - 1].s) return pts[n - 1].y;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const p0 = pts[lo];
  const p1 = pts[hi];
  const ds = p1.s - p0.s;
  if (ds <= 1e-6) return p0.y;
  const t = (s - p0.s) / ds;
  return p0.y + (p1.y - p0.y) * t;
}

export interface TunnelNeighborTileData {
  north?: TileData | null;
  south?: TileData | null;
  west?: TileData | null;
  east?: TileData | null;
  nw?: TileData | null;
  ne?: TileData | null;
  sw?: TileData | null;
  se?: TileData | null;
}

export interface SolveTileTunnelsInput {
  tile: TileData;
  neighborTiles?: TunnelNeighborTileData | ReadonlyArray<TileData | null | undefined> | null;
  tileSizeM: number;
  sampleWorldTerrainY: (x: number, z: number) => number;
  sampleAnchorY?: (portal: TunnelPortal) => number;
  sampleOverheadRoadY?: (x: number, z: number) => number | null | undefined;
}

export interface SolveTileTunnelsResult {
  profilesTouchingTile: SolvedTunnelProfile[];
  portalsInTile: TunnelPortal[];
  rampOrParkingChains: TunnelChain[];
  pedestrianChains: TunnelChain[];
}

function segmentIntersectsRectXZ(
  seg: TunnelWorldSegment,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  eps = 1e-4
): boolean {
  let sMinX = Infinity;
  let sMaxX = -Infinity;
  let sMinZ = Infinity;
  let sMaxZ = -Infinity;
  for (let i = 0; i < seg.xs.length; i++) {
    const x = seg.xs[i];
    const z = seg.zs[i];
    if (x < sMinX) sMinX = x;
    if (x > sMaxX) sMaxX = x;
    if (z < sMinZ) sMinZ = z;
    if (z > sMaxZ) sMaxZ = z;
  }
  return (
    sMaxX >= minX - eps &&
    sMinX <= maxX + eps &&
    sMaxZ >= minZ - eps &&
    sMinZ <= maxZ + eps
  );
}

function collectNeighborTileList(
  neighborTiles: SolveTileTunnelsInput['neighborTiles']
): TileData[] {
  if (!neighborTiles) return [];
  if (Array.isArray(neighborTiles)) {
    return neighborTiles.filter((t): t is TileData => Boolean(t));
  }
  const rec = neighborTiles as TunnelNeighborTileData;
  const candidates = [
    rec.north,
    rec.south,
    rec.west,
    rec.east,
    rec.nw,
    rec.ne,
    rec.sw,
    rec.se,
  ];
  return candidates.filter((t): t is TileData => Boolean(t));
}

/**
 * Single experimental entrypoint for resolving closed tunnels (`tunnel: true`) touching a tile
 * using world-space coordinates across the tile + neighbor ring.
 *
 * Strictly separates:
 *  - `vehicular_tunnel` (cls 0..3, tunnel: true) -> promoted to `profilesTouchingTile` & `portalsInTile`
 *  - `ramp_or_parking_tunnel` (cls 4, tunnel: true) -> returned in `rampOrParkingChains`
 *  - `pedestrian_tunnel` (cls >= 5, tunnel: true) -> returned in `pedestrianChains`
 *  - `open_depressed` (layer < 0, tunnel: false) -> excluded from tunnel chains (handled by open-trench solver)
 */
export function solveTileTunnelsExperimental(
  input: SolveTileTunnelsInput
): SolveTileTunnelsResult {
  const { tile, neighborTiles, tileSizeM, sampleWorldTerrainY, sampleAnchorY, sampleOverheadRoadY } =
    input;
  const half = tileSizeM * 0.5;
  const tileMinX = tile.centerX - half;
  const tileMaxX = tile.centerX + half;
  const tileMinZ = tile.centerZ - half;
  const tileMaxZ = tile.centerZ + half;

  const allTiles: TileData[] = [tile];
  const seenTileIds = new Set<string>([tile.id]);
  const nbList = collectNeighborTileList(neighborTiles);
  for (let i = 0; i < nbList.length; i++) {
    const nt = nbList[i];
    if (seenTileIds.has(nt.id)) continue;
    seenTileIds.add(nt.id);
    allTiles.push(nt);
  }

  const allWorldInputs: TunnelWorldSegmentInput[] = [];
  for (let i = 0; i < allTiles.length; i++) {
    const t = allTiles[i];
    const segs = worldSegmentsFromRenderRoads(t.renderRoads, t.centerX, t.centerZ);
    for (let k = 0; k < segs.length; k++) allWorldInputs.push(segs[k]);
  }

  const allChains = buildTunnelChains(allWorldInputs);
  if (allChains.length === 0) {
    return {
      profilesTouchingTile: [],
      portalsInTile: [],
      rampOrParkingChains: [],
      pedestrianChains: [],
    };
  }

  const chainTouchesTile = (c: TunnelChain): boolean => {
    for (let i = 0; i < c.segments.length; i++) {
      if (segmentIntersectsRectXZ(c.segments[i], tileMinX, tileMaxX, tileMinZ, tileMaxZ)) {
        return true;
      }
    }
    return false;
  };

  const vehicularChains: TunnelChain[] = [];
  const rampOrParkingChains: TunnelChain[] = [];
  const pedestrianChains: TunnelChain[] = [];

  for (let i = 0; i < allChains.length; i++) {
    const c = allChains[i];
    if (!chainTouchesTile(c)) continue;
    if (c.category === 'vehicular_tunnel') vehicularChains.push(c);
    else if (c.category === 'ramp_or_parking_tunnel') rampOrParkingChains.push(c);
    else pedestrianChains.push(c);
  }

  if (vehicularChains.length === 0) {
    return {
      profilesTouchingTile: [],
      portalsInTile: [],
      rampOrParkingChains,
      pedestrianChains,
    };
  }

  const vehicularPortals = detectTunnelPortals(vehicularChains, allWorldInputs);
  const profilesTouchingTile: SolvedTunnelProfile[] = vehicularChains.map((chain) =>
    solveTunnelChainProfile(chain, vehicularPortals, sampleWorldTerrainY, {
      sampleAnchorY,
      sampleOverheadRoadY,
    })
  );

  const profileByChainId = new Map<string, SolvedTunnelProfile>();
  for (let i = 0; i < profilesTouchingTile.length; i++) {
    profileByChainId.set(profilesTouchingTile[i].chainId, profilesTouchingTile[i]);
  }

  const eps = 1e-4;
  const portalsInTile = vehicularPortals.filter((p) => {
    if (p.x < tileMinX - eps || p.x > tileMaxX + eps || p.z < tileMinZ - eps || p.z > tileMaxZ + eps) {
      return false;
    }
    if (p.outerKind !== 'dead_end') return true;
    const prof = profileByChainId.get(p.chainId);
    // Do not emit concrete portals/cutouts for artificial neighbor-ring cuts buried deep inside a mountain
    return prof ? Object.prototype.hasOwnProperty.call(prof.portalYs, p.id) : true;
  });

  return {
    profilesTouchingTile,
    portalsInTile,
    rampOrParkingChains,
    pedestrianChains,
  };
}

