import type {
  MetroStationPlacement,
  RawIndexedGeometryData,
  RawNonIndexedGeometryData,
  RetainingWallSegment,
  TileMidGeometryBundle,
  TileNearGeometryBundle,
  TilePropPlacements,
} from './aburraGeometry';
import type { BridgeGroupInfo } from './bridgeSolver';
import type { ComputedJunction, JunctionDebugData } from './roadJunctions';
import type { PlantaUnificadaDebugData } from './experimental/plantaUnificada';
import type { TileTunnelDiagnostics } from './tunnelDiagnostics';
import { TileRoadSurfaceIndex } from './roadSurfaceIndex';

/**
 * Increment whenever `aburraGeometry.ts`, `roadJunctions.ts`, or prop placement
 * changes in a way that alters generated tile geometry or props.
 */
export const GEOMETRY_GENERATOR_VERSION = 169;

export const GEOMETRY_CACHE_DB_NAME = 'aburra-geometry-cache';
export const GEOMETRY_CACHE_STORE_NAME = 'bundles';
export const GEOMETRY_CACHE_META_STORE_NAME = 'meta';
export const GEOMETRY_CACHE_DB_VERSION = 2;
export const GEOMETRY_CACHE_MAX_BYTES = 150 * 1024 * 1024; // 150 MB LRU cap
export const GEOMETRY_CACHE_EVICT_MIN_INTERVAL_MS = 30_000; // At most once every 30 s

export interface SerializableSurfaceIndex {
  key: string;
  ix: number;
  iz: number;
  centerX: number;
  centerZ: number;
  tileSizeM: number;
  cellSizeM: number;
  gridDim: number;
  rawHeightsY: Float32Array;
  gradedHeightsY: Float32Array;
  srcN: number;
  spacingM: number;
  quads: Float32Array;
  meta: Uint8Array;
  quadCount: number;
  cellStarts: Int32Array;
  cellIndices: Int32Array;
  extraTris: Float32Array;
  extraTriMeta: Uint8Array;
  extraTriCount: number;
  triCellStarts: Int32Array;
  triCellIndices: Int32Array;
  allowPinchedRoadSlivers?: boolean;
  terrainOmitMask?: Uint8Array | null;
}

export interface SerializedJunctionCornerSummary {
  index: number;
  midX: number;
  midZ: number;
  arcLen: number;
  gapDeg: number;
  clsA: number;
  clsB: number;
  mixed: boolean;
}

export interface SerializedJunctionSummary {
  id: string;
  centerX: number;
  centerZ: number;
  surfaceY: number;
  legCount: number;
  corners: SerializedJunctionCornerSummary[];
}

export interface SerializableTileNearBundle {
  ring: 'near';
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  unpavedRoads?: RawNonIndexedGeometryData | null;
  footpaths?: RawNonIndexedGeometryData | null;
  intersections: RawNonIndexedGeometryData | null;
  roadMarkings: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  tunnelPortals: RawNonIndexedGeometryData | null;
  retainingWalls: RawNonIndexedGeometryData | null;
  retainingWallSegments: RetainingWallSegment[];
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  metroStationPlatforms: RawNonIndexedGeometryData | null;
  metroStations: MetroStationPlacement[];
  walls: RawNonIndexedGeometryData | null;
  trim: RawNonIndexedGeometryData | null;
  roofs: RawNonIndexedGeometryData | null;
  windows: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  gradedHeightsY: Float32Array;
  surfaceIndex: SerializableSurfaceIndex;
  junctionDebug: JunctionDebugData | null;
  junctionSummaries?: SerializedJunctionSummary[] | null;
  bridgeGroupInfoByOsmId?: Record<number, BridgeGroupInfo> | null;
  solvedRoadProfilesByOsmId?: Record<number, number[][]> | null;
  absorbedFootpathOsmIds?: number[] | null;
  plantaUnificadaDebug?: PlantaUnificadaDebugData | null;
  tunnelDiagnostics?: TileTunnelDiagnostics | null;
}

export interface SerializableTileMidBundle {
  ring: 'mid';
  terrain: RawIndexedGeometryData;
  roads: RawNonIndexedGeometryData | null;
  unpavedRoads?: RawNonIndexedGeometryData | null;
  footpaths?: RawNonIndexedGeometryData | null;
  intersections: RawNonIndexedGeometryData | null;
  roadMarkings: RawNonIndexedGeometryData | null;
  sidewalks: RawNonIndexedGeometryData | null;
  bridges: RawNonIndexedGeometryData | null;
  retainingWalls: RawNonIndexedGeometryData | null;
  water: RawNonIndexedGeometryData | null;
  green: RawNonIndexedGeometryData | null;
  plazas: RawNonIndexedGeometryData | null;
  rail: RawNonIndexedGeometryData | null;
  buildingsSimple: RawNonIndexedGeometryData | null;
  props: TilePropPlacements;
  gradedHeightsY: Float32Array;
}

export type SerializableTileBundle = SerializableTileNearBundle | SerializableTileMidBundle;

/**
 * Compact quantized + optionally gzip-compressed representation persisted in IndexedDB.
 * Normals are quantized to Int8 (x127, max err ~0.0039 < 0.01).
 * Colors are quantized to Uint8 (with per-layer scale when HDR > 1.0, max err < 1/255).
 * Positions, UVs, indices, surfaceIndex, and heights stay exact.
 */
export interface EncodedGeometryBundle {
  format: 'abgc-v2';
  ring: 'near' | 'mid';
  compressed: boolean;
  payload: ArrayBuffer;
  rawBytes: number;
  encodedBytes: number;
}

export type CachedGeometryPayload = SerializableTileBundle | EncodedGeometryBundle;

export interface CachedGeometryRecord {
  key: string;
  generatorVersion: number;
  bundle: CachedGeometryPayload;
}

export interface CachedGeometryMetaRecord {
  key: string;
  generatorVersion: number;
  byteLength: number;
  lastUsedMs: number;
}

export interface GeometryCacheStore {
  get(key: string): Promise<CachedGeometryPayload | null>;
  set(key: string, bundle: CachedGeometryPayload, byteLength?: number): Promise<boolean>;
  clear(): Promise<boolean>;
}

export function isEncodedGeometryBundle(val: unknown): val is EncodedGeometryBundle {
  return (
    typeof val === 'object' &&
    val !== null &&
    (val as EncodedGeometryBundle).format === 'abgc-v2' &&
    (val as EncodedGeometryBundle).payload instanceof ArrayBuffer
  );
}

/**
 * Deterministic cache key combining tile identity, ring, source pack hash (ETag or SHA-1),
 * generator version, and neighbor height-grid bitmask (since border normals depend on neighbors).
 */
export function computeGeometryCacheKey(
  ring: 'near' | 'mid',
  tileKey: string,
  sourcePackHash: string,
  generatorVersion = GEOMETRY_GENERATOR_VERSION,
  neighborMask = 0,
  _roadMode: 'clasico' = 'clasico',
  editHash = '',
  _deprecatedFlag = false,
  heightsTag = ''
): string {
  void _deprecatedFlag;
  const safeHash = sourcePackHash || 'nohash';
  const editSuffix = editHash ? `:e${editHash}` : '';
  const heightsSuffix = heightsTag ? `:h${heightsTag}` : '';
  return `${ring}:${tileKey}:${safeHash}:g${generatorVersion}:n${neighborMask}${editSuffix}${heightsSuffix}`;
}

export function serializeSurfaceIndex(idx: TileRoadSurfaceIndex): SerializableSurfaceIndex {
  return {
    key: idx.key,
    ix: idx.ix,
    iz: idx.iz,
    centerX: idx.centerX,
    centerZ: idx.centerZ,
    tileSizeM: idx.tileSizeM,
    cellSizeM: idx.cellSizeM,
    gridDim: idx.gridDim,
    rawHeightsY: idx.rawHeightsY,
    gradedHeightsY: idx.gradedHeightsY,
    srcN: idx.srcN,
    spacingM: idx.spacingM,
    quads: idx.quads,
    meta: idx.meta,
    quadCount: idx.quadCount,
    cellStarts: idx.cellStarts,
    cellIndices: idx.cellIndices,
    extraTris: idx.extraTris,
    extraTriMeta: idx.extraTriMeta,
    extraTriCount: idx.extraTriCount,
    triCellStarts: idx.triCellStarts,
    triCellIndices: idx.triCellIndices,
    allowPinchedRoadSlivers: idx.allowPinchedRoadSlivers,
    terrainOmitMask: idx.terrainOmitMask ?? null,
  };
}

export function deserializeSurfaceIndex(raw: SerializableSurfaceIndex): TileRoadSurfaceIndex {
  return new TileRoadSurfaceIndex({
    key: raw.key,
    ix: raw.ix,
    iz: raw.iz,
    centerX: raw.centerX,
    centerZ: raw.centerZ,
    tileSizeM: raw.tileSizeM,
    cellSizeM: raw.cellSizeM,
    gridDim: raw.gridDim,
    rawHeightsY: raw.rawHeightsY,
    gradedHeightsY: raw.gradedHeightsY,
    srcN: raw.srcN,
    spacingM: raw.spacingM,
    quads: raw.quads,
    meta: raw.meta,
    quadCount: raw.quadCount,
    cellStarts: raw.cellStarts,
    cellIndices: raw.cellIndices,
    extraTris: raw.extraTris,
    extraTriMeta: raw.extraTriMeta,
    extraTriCount: raw.extraTriCount,
    triCellStarts: raw.triCellStarts,
    triCellIndices: raw.triCellIndices,
    allowPinchedRoadSlivers: raw.allowPinchedRoadSlivers,
    terrainOmitMask: raw.terrainOmitMask ?? null,
  });
}

function buildSerializedJunctionSummaries(
  junctions: ReadonlyArray<ComputedJunction> | undefined
): SerializedJunctionSummary[] | null {
  if (!junctions || junctions.length === 0) return null;
  const out: SerializedJunctionSummary[] = [];
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    if (!j.ownedByTile) continue;
    out.push({
      id: j.id,
      centerX: j.centerX,
      centerZ: j.centerZ,
      surfaceY: j.surfaceY,
      legCount: j.legs.length,
      corners: j.corners.map((c, ci) => {
        let arcLen = 0;
        for (let k = 1; k < c.ptsX.length; k++) {
          arcLen += Math.hypot(c.ptsX[k] - c.ptsX[k - 1], c.ptsZ[k] - c.ptsZ[k - 1]);
        }
        const midIdx = c.ptsX.length >> 1;
        const legA = j.legs[c.legIndexA];
        const legB = j.legs[c.legIndexB];
        const clsA = legA?.roadClass ?? 99;
        const clsB = legB?.roadClass ?? 99;
        let gap = Math.PI;
        if (legA && legB) {
          gap = legB.angle - legA.angle;
          while (gap <= 0) gap += Math.PI * 2;
          while (gap > Math.PI * 2) gap -= Math.PI * 2;
        }
        const hasA = clsA >= 1 && clsA <= 3;
        const hasB = clsB >= 1 && clsB <= 3;
        return {
          index: ci,
          midX: c.ptsX[midIdx] ?? j.centerX,
          midZ: c.ptsZ[midIdx] ?? j.centerZ,
          arcLen,
          gapDeg: (gap * 180) / Math.PI,
          clsA,
          clsB,
          mixed: hasA !== hasB,
        };
      }),
    });
  }
  return out.length > 0 ? out : null;
}

export function toSerializableNearBundle(bundle: TileNearGeometryBundle): SerializableTileNearBundle {
  return {
    ring: 'near',
    terrain: bundle.terrain,
    roads: bundle.roads,
    unpavedRoads: bundle.unpavedRoads ?? null,
    footpaths: bundle.footpaths ?? null,
    intersections: bundle.intersections ?? null,
    roadMarkings: bundle.roadMarkings ?? null,
    sidewalks: bundle.sidewalks,
    bridges: bundle.bridges,
    tunnelPortals: bundle.tunnelPortals,
    retainingWalls: bundle.retainingWalls ?? null,
    retainingWallSegments: bundle.retainingWallSegments ?? [],
    water: bundle.water,
    green: bundle.green,
    plazas: bundle.plazas,
    rail: bundle.rail,
    metroStationPlatforms: bundle.metroStationPlatforms,
    metroStations: bundle.metroStations,
    walls: bundle.walls,
    trim: bundle.trim,
    roofs: bundle.roofs,
    windows: bundle.windows,
    props: bundle.props,
    gradedHeightsY: bundle.gradedHeightsY,
    surfaceIndex: serializeSurfaceIndex(bundle.surfaceIndex),
    junctionDebug: bundle.junctionDebug ?? null,
    junctionSummaries: buildSerializedJunctionSummaries(bundle.junctions),
    bridgeGroupInfoByOsmId: bundle.bridgeGroupInfoByOsmId ?? null,
    solvedRoadProfilesByOsmId: bundle.solvedRoadProfilesByOsmId ?? null,
    absorbedFootpathOsmIds: bundle.absorbedFootpathOsmIds ?? null,
    plantaUnificadaDebug: bundle.plantaUnificadaDebug ?? null,
    tunnelDiagnostics: bundle.tunnelDiagnostics ?? null,
  };
}

export function toSerializableMidBundle(bundle: TileMidGeometryBundle): SerializableTileMidBundle {
  return {
    ring: 'mid',
    terrain: bundle.terrain,
    roads: bundle.roads,
    unpavedRoads: bundle.unpavedRoads ?? null,
    footpaths: bundle.footpaths ?? null,
    intersections: bundle.intersections ?? null,
    roadMarkings: bundle.roadMarkings ?? null,
    sidewalks: bundle.sidewalks,
    bridges: bundle.bridges,
    retainingWalls: bundle.retainingWalls ?? null,
    water: bundle.water,
    green: bundle.green,
    plazas: bundle.plazas,
    rail: bundle.rail,
    buildingsSimple: bundle.buildingsSimple,
    props: bundle.props,
    gradedHeightsY: bundle.gradedHeightsY,
  };
}

function addIndexedBytes(data: RawIndexedGeometryData | null | undefined, seen: Set<ArrayBufferLike>): number {
  if (!data) return 0;
  let bytes = 0;
  const views = [data.positions, data.normals, data.uvs, data.colors, data.indices];
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    if (v && v.buffer && !seen.has(v.buffer)) {
      seen.add(v.buffer);
      bytes += v.byteLength;
    }
  }
  return bytes;
}

function addNonIndexedBytes(data: RawNonIndexedGeometryData | null | undefined, seen: Set<ArrayBufferLike>): number {
  if (!data) return 0;
  let bytes = 0;
  const views = [data.positions, data.normals, data.uvs, data.colors, data.matParams];
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    if (v && v.buffer && !seen.has(v.buffer)) {
      seen.add(v.buffer);
      bytes += v.byteLength;
    }
  }
  return bytes;
}

export function estimateSerializedBundleBytes(bundle: SerializableTileBundle): number {
  const seen = new Set<ArrayBufferLike>();
  let total = 0;
  total += addIndexedBytes(bundle.terrain, seen);
  total += addNonIndexedBytes(bundle.roads, seen);
  total += addNonIndexedBytes(bundle.unpavedRoads, seen);
  total += addNonIndexedBytes(bundle.footpaths, seen);
  total += addNonIndexedBytes(bundle.intersections, seen);
  total += addNonIndexedBytes(bundle.roadMarkings, seen);
  total += addNonIndexedBytes(bundle.sidewalks, seen);
  total += addNonIndexedBytes(bundle.bridges, seen);
  total += addNonIndexedBytes(bundle.retainingWalls, seen);
  total += addNonIndexedBytes(bundle.water, seen);
  total += addNonIndexedBytes(bundle.green, seen);
  total += addNonIndexedBytes(bundle.plazas, seen);
  total += addNonIndexedBytes(bundle.rail, seen);

  if (!seen.has(bundle.gradedHeightsY.buffer)) {
    seen.add(bundle.gradedHeightsY.buffer);
    total += bundle.gradedHeightsY.byteLength;
  }

  if (bundle.ring === 'near') {
    total += addNonIndexedBytes(bundle.tunnelPortals, seen);
    total += addNonIndexedBytes(bundle.metroStationPlatforms, seen);
    total += addNonIndexedBytes(bundle.walls, seen);
    total += addNonIndexedBytes(bundle.trim, seen);
    total += addNonIndexedBytes(bundle.roofs, seen);
    total += addNonIndexedBytes(bundle.windows, seen);
    const si = bundle.surfaceIndex;
    const siViews = [
      si.rawHeightsY,
      si.gradedHeightsY,
      si.quads,
      si.meta,
      si.cellStarts,
      si.cellIndices,
      si.extraTris,
      si.extraTriMeta,
      si.triCellStarts,
      si.triCellIndices,
      si.terrainOmitMask,
    ];
    for (let i = 0; i < siViews.length; i++) {
      const v = siViews[i];
      if (v && v.buffer && !seen.has(v.buffer)) {
        seen.add(v.buffer);
        total += v.byteLength;
      }
    }
    if (bundle.junctionDebug) {
      if (!seen.has(bundle.junctionDebug.polygonLines.buffer)) {
        seen.add(bundle.junctionDebug.polygonLines.buffer);
        total += bundle.junctionDebug.polygonLines.byteLength;
      }
      if (!seen.has(bundle.junctionDebug.cutPointMarkers.buffer)) {
        seen.add(bundle.junctionDebug.cutPointMarkers.buffer);
        total += bundle.junctionDebug.cutPointMarkers.byteLength;
      }
    }
    if (bundle.plantaUnificadaDebug) {
      for (let i = 0; i < bundle.plantaUnificadaDebug.layers.length; i++) {
        const lines = bundle.plantaUnificadaDebug.layers[i].lines;
        if (!seen.has(lines.buffer)) {
          seen.add(lines.buffer);
          total += lines.byteLength;
        }
      }
    }
    total += bundle.metroStations.length * 96;
  } else {
    total += addNonIndexedBytes(bundle.buildingsSimple, seen);
  }

  total += bundle.props.trees.length * 48;
  total += bundle.props.streetLamps.length * 32;
  total += bundle.props.trafficSignals.length * 32;
  return total;
}

function pushBufferUnique(
  buf: ArrayBufferLike | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!buf || !(buf instanceof ArrayBuffer)) return;
  if (seen.has(buf)) return;
  seen.add(buf);
  out.push(buf);
}

function collectIndexedTransferables(
  data: RawIndexedGeometryData | null | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!data) return;
  pushBufferUnique(data.positions.buffer, seen, out);
  pushBufferUnique(data.normals.buffer, seen, out);
  pushBufferUnique(data.uvs.buffer, seen, out);
  pushBufferUnique(data.colors.buffer, seen, out);
  pushBufferUnique(data.indices.buffer, seen, out);
}

function collectNonIndexedTransferables(
  data: RawNonIndexedGeometryData | null | undefined,
  seen: Set<ArrayBuffer>,
  out: ArrayBuffer[]
): void {
  if (!data) return;
  pushBufferUnique(data.positions.buffer, seen, out);
  pushBufferUnique(data.normals.buffer, seen, out);
  pushBufferUnique(data.uvs.buffer, seen, out);
  pushBufferUnique(data.colors.buffer, seen, out);
  if (data.matParams) pushBufferUnique(data.matParams.buffer, seen, out);
}

/**
 * Deduplicates every transferable ArrayBuffer backing a serialized tile geometry bundle
 * so worker postMessage performs zero-copy transfers safely.
 */
export function collectBundleTransferables(bundle: SerializableTileBundle): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const out: ArrayBuffer[] = [];

  collectIndexedTransferables(bundle.terrain, seen, out);
  collectNonIndexedTransferables(bundle.roads, seen, out);
  collectNonIndexedTransferables(bundle.unpavedRoads, seen, out);
  collectNonIndexedTransferables(bundle.footpaths, seen, out);
  collectNonIndexedTransferables(bundle.intersections, seen, out);
  collectNonIndexedTransferables(bundle.roadMarkings, seen, out);
  collectNonIndexedTransferables(bundle.sidewalks, seen, out);
  collectNonIndexedTransferables(bundle.bridges, seen, out);
  collectNonIndexedTransferables(bundle.retainingWalls, seen, out);
  collectNonIndexedTransferables(bundle.water, seen, out);
  collectNonIndexedTransferables(bundle.green, seen, out);
  collectNonIndexedTransferables(bundle.plazas, seen, out);
  collectNonIndexedTransferables(bundle.rail, seen, out);
  pushBufferUnique(bundle.gradedHeightsY.buffer, seen, out);

  if (bundle.ring === 'near') {
    collectNonIndexedTransferables(bundle.tunnelPortals, seen, out);
    collectNonIndexedTransferables(bundle.metroStationPlatforms, seen, out);
    collectNonIndexedTransferables(bundle.walls, seen, out);
    collectNonIndexedTransferables(bundle.trim, seen, out);
    collectNonIndexedTransferables(bundle.roofs, seen, out);
    collectNonIndexedTransferables(bundle.windows, seen, out);
    const si = bundle.surfaceIndex;
    pushBufferUnique(si.rawHeightsY.buffer, seen, out);
    pushBufferUnique(si.gradedHeightsY.buffer, seen, out);
    pushBufferUnique(si.quads.buffer, seen, out);
    pushBufferUnique(si.meta.buffer, seen, out);
    pushBufferUnique(si.cellStarts.buffer, seen, out);
    pushBufferUnique(si.cellIndices.buffer, seen, out);
    pushBufferUnique(si.extraTris.buffer, seen, out);
    pushBufferUnique(si.extraTriMeta.buffer, seen, out);
    pushBufferUnique(si.triCellStarts.buffer, seen, out);
    pushBufferUnique(si.triCellIndices.buffer, seen, out);
    if (si.terrainOmitMask) pushBufferUnique(si.terrainOmitMask.buffer, seen, out);
    if (bundle.junctionDebug) {
      pushBufferUnique(bundle.junctionDebug.polygonLines.buffer, seen, out);
      pushBufferUnique(bundle.junctionDebug.cutPointMarkers.buffer, seen, out);
    }
    if (bundle.plantaUnificadaDebug) {
      for (let i = 0; i < bundle.plantaUnificadaDebug.layers.length; i++) {
        pushBufferUnique(bundle.plantaUnificadaDebug.layers[i].lines.buffer, seen, out);
      }
    }
  } else {
    collectNonIndexedTransferables(bundle.buildingsSimple, seen, out);
  }

  return out;
}

function cloneRawIndexed(data: RawIndexedGeometryData): RawIndexedGeometryData {
  return {
    positions: new Float32Array(data.positions),
    normals: new Float32Array(data.normals),
    uvs: new Float32Array(data.uvs),
    colors: new Float32Array(data.colors),
    indices:
      data.indices instanceof Uint32Array
        ? new Uint32Array(data.indices)
        : new Uint16Array(data.indices),
  };
}

function cloneRawNonIndexed(
  data: RawNonIndexedGeometryData | null
): RawNonIndexedGeometryData | null {
  if (!data) return null;
  return {
    positions: new Float32Array(data.positions),
    normals: new Float32Array(data.normals),
    uvs: new Float32Array(data.uvs),
    colors: new Float32Array(data.colors),
    matParams: data.matParams ? new Float32Array(data.matParams) : undefined,
  };
}

/**
 * Deep-clones a serialized bundle (used by in-memory test stores to mirror IndexedDB structured cloning).
 */
export function cloneSerializableBundle(bundle: SerializableTileBundle): SerializableTileBundle {
  const props: TilePropPlacements = {
    trees: bundle.props.trees.map((t) => ({ ...t })),
    streetLamps: bundle.props.streetLamps.map((l) => ({ ...l })),
    trafficSignals: bundle.props.trafficSignals.map((s) => ({ ...s })),
  };
  const gradedHeightsY = new Float32Array(bundle.gradedHeightsY);

  if (bundle.ring === 'near') {
    const si = bundle.surfaceIndex;
    const sameGraded =
      si.gradedHeightsY.buffer === bundle.gradedHeightsY.buffer &&
      si.gradedHeightsY.byteOffset === bundle.gradedHeightsY.byteOffset &&
      si.gradedHeightsY.length === bundle.gradedHeightsY.length;
    return {
      ring: 'near',
      terrain: cloneRawIndexed(bundle.terrain),
      roads: cloneRawNonIndexed(bundle.roads),
      unpavedRoads: cloneRawNonIndexed(bundle.unpavedRoads ?? null),
      footpaths: cloneRawNonIndexed(bundle.footpaths ?? null),
      intersections: cloneRawNonIndexed(bundle.intersections),
      roadMarkings: cloneRawNonIndexed(bundle.roadMarkings),
      sidewalks: cloneRawNonIndexed(bundle.sidewalks),
      bridges: cloneRawNonIndexed(bundle.bridges),
      tunnelPortals: cloneRawNonIndexed(bundle.tunnelPortals),
      retainingWalls: cloneRawNonIndexed(bundle.retainingWalls),
      retainingWallSegments: bundle.retainingWallSegments.map((seg) => ({ ...seg })),
      water: cloneRawNonIndexed(bundle.water),
      green: cloneRawNonIndexed(bundle.green),
      plazas: cloneRawNonIndexed(bundle.plazas),
      rail: cloneRawNonIndexed(bundle.rail),
      metroStationPlatforms: cloneRawNonIndexed(bundle.metroStationPlatforms),
      metroStations: bundle.metroStations.map((st) => ({ ...st })),
      walls: cloneRawNonIndexed(bundle.walls),
      trim: cloneRawNonIndexed(bundle.trim),
      roofs: cloneRawNonIndexed(bundle.roofs),
      windows: cloneRawNonIndexed(bundle.windows),
      props,
      gradedHeightsY,
      surfaceIndex: {
        ...si,
        rawHeightsY: new Float32Array(si.rawHeightsY),
        gradedHeightsY: sameGraded ? gradedHeightsY : new Float32Array(si.gradedHeightsY),
        quads: new Float32Array(si.quads),
        meta: new Uint8Array(si.meta),
        cellStarts: new Int32Array(si.cellStarts),
        cellIndices: new Int32Array(si.cellIndices),
        extraTris: new Float32Array(si.extraTris),
        extraTriMeta: new Uint8Array(si.extraTriMeta),
        triCellStarts: new Int32Array(si.triCellStarts),
        triCellIndices: new Int32Array(si.triCellIndices),
        terrainOmitMask: si.terrainOmitMask ? new Uint8Array(si.terrainOmitMask) : null,
      },
      junctionDebug: bundle.junctionDebug
        ? {
            polygonLines: new Float32Array(bundle.junctionDebug.polygonLines),
            cutPointMarkers: new Float32Array(bundle.junctionDebug.cutPointMarkers),
          }
        : null,
      junctionSummaries: bundle.junctionSummaries
        ? bundle.junctionSummaries.map((j) => ({
            ...j,
            corners: j.corners.map((c) => ({ ...c })),
          }))
        : null,
      bridgeGroupInfoByOsmId: bundle.bridgeGroupInfoByOsmId
        ? { ...bundle.bridgeGroupInfoByOsmId }
        : null,
      solvedRoadProfilesByOsmId: bundle.solvedRoadProfilesByOsmId
        ? { ...bundle.solvedRoadProfilesByOsmId }
        : null,
      absorbedFootpathOsmIds: bundle.absorbedFootpathOsmIds
        ? [...bundle.absorbedFootpathOsmIds]
        : null,
      plantaUnificadaDebug: bundle.plantaUnificadaDebug
        ? {
            computeMs: bundle.plantaUnificadaDebug.computeMs,
            layers: bundle.plantaUnificadaDebug.layers.map((l) => ({
              ...l,
              lines: new Float32Array(l.lines),
            })),
          }
        : null,
      tunnelDiagnostics: bundle.tunnelDiagnostics ?? null,
    };
  }

  return {
    ring: 'mid',
    terrain: cloneRawIndexed(bundle.terrain),
    roads: cloneRawNonIndexed(bundle.roads),
    unpavedRoads: cloneRawNonIndexed(bundle.unpavedRoads ?? null),
    footpaths: cloneRawNonIndexed(bundle.footpaths ?? null),
    intersections: cloneRawNonIndexed(bundle.intersections),
    roadMarkings: cloneRawNonIndexed(bundle.roadMarkings),
    sidewalks: cloneRawNonIndexed(bundle.sidewalks),
    bridges: cloneRawNonIndexed(bundle.bridges),
    retainingWalls: cloneRawNonIndexed(bundle.retainingWalls),
    water: cloneRawNonIndexed(bundle.water),
    green: cloneRawNonIndexed(bundle.green),
    plazas: cloneRawNonIndexed(bundle.plazas),
    rail: cloneRawNonIndexed(bundle.rail),
    buildingsSimple: cloneRawNonIndexed(bundle.buildingsSimple),
    props,
    gradedHeightsY,
  };
}

// ---------------------------------------------------------------------------
// Quantization + CompressionStream('gzip') envelope for compact cache storage
// ---------------------------------------------------------------------------

type ChunkEncoding =
  | 'f32'
  | 'i32'
  | 'u32'
  | 'u16'
  | 'u8'
  | 'n-i8'
  | 'c-u8';

interface EnvelopeChunkDesc {
  enc: ChunkEncoding;
  off: number;
  byteLen: number;
  len: number;
  scale?: number;
}

interface EnvelopeHeader {
  ring: 'near' | 'mid';
  props: TilePropPlacements;
  metroStations?: MetroStationPlacement[];
  surfaceMeta?: {
    key: string;
    ix: number;
    iz: number;
    centerX: number;
    centerZ: number;
    tileSizeM: number;
    cellSizeM: number;
    gridDim: number;
    srcN: number;
    spacingM: number;
    quadCount: number;
    extraTriCount: number;
    sameGraded: boolean;
    allowPinchedRoadSlivers?: boolean;
    hasTerrainOmitMask?: boolean;
  };
  hasJunctionDebug?: boolean;
  plantaUnificadaMeta?: {
    computeMs: number;
    layers: Array<{ key: string; kind: 'suelo' | 'puente' | 'tunel'; level: number; areaM2: number; polygonCount: number; holeCount: number; chunkIdx: number }>;
  };
  junctionSummaries?: SerializedJunctionSummary[];
  bridgeGroupInfoByOsmId?: Record<number, BridgeGroupInfo>;
  solvedRoadProfilesByOsmId?: Record<number, number[][]>;
  absorbedFootpathOsmIds?: number[];
  tunnelDiagnostics?: TileTunnelDiagnostics;
  retainingWallSegments?: RetainingWallSegment[];
  layers: Record<string, {
    indexed?: boolean;
    positions: number;
    normals: number;
    uvs: number;
    colors: number;
    indices?: number;
    matParams?: number;
  }>;
  arrays: Record<string, number>;
  chunks: EnvelopeChunkDesc[];
}

function quantizeNormalsToInt8(src: Float32Array): Int8Array {
  const out = new Int8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
    out[i] = Math.round(clamped * 127);
  }
  return out;
}

function dequantizeNormalsFromInt8(src: Int8Array): Float32Array {
  const out = new Float32Array(src.length);
  const inv = 1 / 127;
  for (let i = 0; i < src.length; i++) {
    out[i] = src[i] * inv;
  }
  return out;
}

function quantizeColorsToUint8(src: Float32Array): { data: Uint8Array; scale: number; rawFallback?: boolean } {
  let cMin = Infinity;
  let cMax = -Infinity;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (v < cMin) cMin = v;
    if (v > cMax) cMax = v;
  }
  if (!Number.isFinite(cMin) || !Number.isFinite(cMax)) {
    return { data: new Uint8Array(src.length), scale: 1 };
  }
  // If any color is negative or extreme HDR (> 2.0), fall back to exact f32 to stay < 1/255 error.
  if (cMin < 0 || cMax > 2.0) {
    return { data: new Uint8Array(0), scale: 1, rawFallback: true };
  }
  // Real Aburrá vertex colors can reach ~1.18 (brightened sunlit tints); scale keeps err <= 0.5*1.18/255 < 1/255.
  const scale = cMax > 1.0 ? cMax : 1.0;
  const invScale = 255 / scale;
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const q = Math.round(src[i] * invScale);
    out[i] = q < 0 ? 0 : q > 255 ? 255 : q;
  }
  return { data: out, scale };
}

function dequantizeColorsFromUint8(src: Uint8Array, scale: number): Float32Array {
  const out = new Float32Array(src.length);
  const factor = scale / 255;
  for (let i = 0; i < src.length; i++) {
    out[i] = src[i] * factor;
  }
  return out;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

async function gzipCompressBytes(input: Uint8Array): Promise<ArrayBuffer | null> {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    const writePromise = writer.write(copy).then(() => writer.close());
    const reader = cs.readable.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        parts.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      merged.set(parts[i], offset);
      offset += parts[i].byteLength;
    }
    return merged.buffer;
  } catch {
    return null;
  }
}

async function gzipDecompressBytes(input: ArrayBuffer): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream unavailable');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(input)).then(() => writer.close());
  const reader = ds.readable.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      parts.push(value);
      total += value.byteLength;
    }
  }
  await writePromise;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    merged.set(parts[i], offset);
    offset += parts[i].byteLength;
  }
  return merged;
}

/**
 * Quantizes normals (Int8 x127) and colors (Uint8 normalized, with scale for HDR > 1.0),
 * packs all bundle layers into one contiguous binary envelope, and compresses it with
 * `CompressionStream('gzip')` when available. Positions, UVs, indices, heights, and
 * surfaceIndex remain exact.
 */
export async function encodeGeometryBundleForCache(
  bundle: SerializableTileBundle
): Promise<EncodedGeometryBundle> {
  const rawBytes = estimateSerializedBundleBytes(bundle);
  const chunks: EnvelopeChunkDesc[] = [];
  const rawParts: Uint8Array[] = [];
  let cursor = 0;

  const pushBytes = (
    bytes: Uint8Array,
    enc: ChunkEncoding,
    len: number,
    scale?: number
  ): number => {
    const idx = chunks.length;
    const off = cursor;
    const desc: EnvelopeChunkDesc = { enc, off, byteLen: bytes.byteLength, len };
    if (scale !== undefined) desc.scale = scale;
    chunks.push(desc);
    rawParts.push(bytes);
    cursor = align4(cursor + bytes.byteLength);
    return idx;
  };

  const pushView = (
    view: Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array | Int8Array,
    enc: ChunkEncoding,
    scale?: number
  ): number => {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    return pushBytes(bytes, enc, view.length, scale);
  };

  const pushLayer = (
    data: RawIndexedGeometryData | RawNonIndexedGeometryData | null | undefined,
    indexed: boolean
  ) => {
    if (!data) return null;
    const positions = pushView(data.positions, 'f32');
    const qNorm = quantizeNormalsToInt8(data.normals);
    const normals = pushView(qNorm, 'n-i8');
    const uvs = pushView(data.uvs, 'f32');
    const qCol = quantizeColorsToUint8(data.colors);
    const colors = qCol.rawFallback
      ? pushView(data.colors, 'f32')
      : pushView(qCol.data, 'c-u8', qCol.scale);
    const desc: EnvelopeHeader['layers'][string] = {
      indexed,
      positions,
      normals,
      uvs,
      colors,
    };
    if (indexed && 'indices' in data && data.indices) {
      desc.indices = pushView(
        data.indices,
        data.indices instanceof Uint32Array ? 'u32' : 'u16'
      );
    }
    if (!indexed && 'matParams' in data && data.matParams) {
      desc.matParams = pushView(data.matParams, 'f32');
    }
    return desc;
  };

  const layers: EnvelopeHeader['layers'] = {};
  const arrays: Record<string, number> = {};

  const addLayer = (
    name: string,
    data: RawIndexedGeometryData | RawNonIndexedGeometryData | null | undefined,
    indexed = false
  ) => {
    const desc = pushLayer(data, indexed);
    if (desc) layers[name] = desc;
  };

  addLayer('terrain', bundle.terrain, true);
  addLayer('roads', bundle.roads);
  addLayer('unpavedRoads', bundle.unpavedRoads);
  addLayer('footpaths', bundle.footpaths);
  addLayer('intersections', bundle.intersections);
  addLayer('roadMarkings', bundle.roadMarkings);
  addLayer('sidewalks', bundle.sidewalks);
  addLayer('bridges', bundle.bridges);
  addLayer('retainingWalls', bundle.retainingWalls);
  addLayer('water', bundle.water);
  addLayer('green', bundle.green);
  addLayer('plazas', bundle.plazas);
  addLayer('rail', bundle.rail);
  arrays.gradedHeightsY = pushView(bundle.gradedHeightsY, 'f32');

  const header: EnvelopeHeader = {
    ring: bundle.ring,
    props: bundle.props,
    layers,
    arrays,
    chunks,
  };

  if (bundle.ring === 'near') {
    addLayer('tunnelPortals', bundle.tunnelPortals);
    addLayer('metroStationPlatforms', bundle.metroStationPlatforms);
    addLayer('walls', bundle.walls);
    addLayer('trim', bundle.trim);
    addLayer('roofs', bundle.roofs);
    addLayer('windows', bundle.windows);
    header.metroStations = bundle.metroStations;
    header.retainingWallSegments = bundle.retainingWallSegments;

    const si = bundle.surfaceIndex;
    const sameGraded =
      si.gradedHeightsY.buffer === bundle.gradedHeightsY.buffer &&
      si.gradedHeightsY.byteOffset === bundle.gradedHeightsY.byteOffset &&
      si.gradedHeightsY.length === bundle.gradedHeightsY.length;
    header.surfaceMeta = {
      key: si.key,
      ix: si.ix,
      iz: si.iz,
      centerX: si.centerX,
      centerZ: si.centerZ,
      tileSizeM: si.tileSizeM,
      cellSizeM: si.cellSizeM,
      gridDim: si.gridDim,
      srcN: si.srcN,
      spacingM: si.spacingM,
      quadCount: si.quadCount,
      extraTriCount: si.extraTriCount,
      sameGraded,
      allowPinchedRoadSlivers: Boolean(si.allowPinchedRoadSlivers),
      hasTerrainOmitMask: Boolean(si.terrainOmitMask && si.terrainOmitMask.length > 0),
    };
    arrays.siRawHeightsY = pushView(si.rawHeightsY, 'f32');
    if (!sameGraded) {
      arrays.siGradedHeightsY = pushView(si.gradedHeightsY, 'f32');
    }
    arrays.siQuads = pushView(si.quads, 'f32');
    arrays.siMeta = pushView(si.meta, 'u8');
    arrays.siCellStarts = pushView(si.cellStarts, 'i32');
    arrays.siCellIndices = pushView(si.cellIndices, 'i32');
    arrays.siExtraTris = pushView(si.extraTris, 'f32');
    arrays.siExtraTriMeta = pushView(si.extraTriMeta, 'u8');
    arrays.siTriCellStarts = pushView(si.triCellStarts, 'i32');
    arrays.siTriCellIndices = pushView(si.triCellIndices, 'i32');
    if (si.terrainOmitMask && si.terrainOmitMask.length > 0) {
      arrays.siTerrainOmitMask = pushView(si.terrainOmitMask, 'u8');
    }

    if (bundle.junctionDebug) {
      header.hasJunctionDebug = true;
      arrays.juncPolygonLines = pushView(bundle.junctionDebug.polygonLines, 'f32');
      arrays.juncCutPointMarkers = pushView(bundle.junctionDebug.cutPointMarkers, 'f32');
    }
    if (bundle.junctionSummaries) {
      header.junctionSummaries = bundle.junctionSummaries;
    }
    if (bundle.bridgeGroupInfoByOsmId) {
      header.bridgeGroupInfoByOsmId = bundle.bridgeGroupInfoByOsmId;
    }
    if (bundle.solvedRoadProfilesByOsmId) {
      header.solvedRoadProfilesByOsmId = bundle.solvedRoadProfilesByOsmId;
    }
    if (bundle.absorbedFootpathOsmIds && bundle.absorbedFootpathOsmIds.length > 0) {
      header.absorbedFootpathOsmIds = bundle.absorbedFootpathOsmIds;
    }
    if (bundle.tunnelDiagnostics) {
      header.tunnelDiagnostics = bundle.tunnelDiagnostics;
    }
    if (bundle.plantaUnificadaDebug && bundle.plantaUnificadaDebug.layers.length > 0) {
      header.plantaUnificadaMeta = {
        computeMs: bundle.plantaUnificadaDebug.computeMs,
        layers: bundle.plantaUnificadaDebug.layers.map((l) => ({
          key: l.key,
          kind: l.kind,
          level: l.level,
          areaM2: l.areaM2,
          polygonCount: l.polygonCount,
          holeCount: l.holeCount,
          chunkIdx: pushView(l.lines, 'f32'),
        })),
      };
    }
  } else {
    addLayer('buildingsSimple', bundle.buildingsSimple);
  }

  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const dataStart = align4(4 + headerBytes.byteLength);
  const full = new Uint8Array(dataStart + cursor);
  new DataView(full.buffer).setUint32(0, headerBytes.byteLength, true);
  full.set(headerBytes, 4);
  for (let i = 0; i < rawParts.length; i++) {
    full.set(rawParts[i], dataStart + chunks[i].off);
  }

  const gz = await gzipCompressBytes(full);
  if (gz && gz.byteLength < full.byteLength) {
    return {
      format: 'abgc-v2',
      ring: bundle.ring,
      compressed: true,
      payload: gz,
      rawBytes,
      encodedBytes: gz.byteLength,
    };
  }
  return {
    format: 'abgc-v2',
    ring: bundle.ring,
    compressed: false,
    payload: full.buffer,
    rawBytes,
    encodedBytes: full.byteLength,
  };
}

/**
 * Decodes an `EncodedGeometryBundle` (decompressing gzip if needed and dequantizing
 * normals/colors) or returns an already-decoded `SerializableTileBundle`.
 */
export async function decodeGeometryBundleFromCache(
  input: CachedGeometryPayload
): Promise<SerializableTileBundle> {
  if (!isEncodedGeometryBundle(input)) {
    return input;
  }
  const raw = input.compressed
    ? await gzipDecompressBytes(input.payload)
    : new Uint8Array(input.payload);
  const headerLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
  const headerJson = new TextDecoder().decode(raw.subarray(4, 4 + headerLen));
  const header = JSON.parse(headerJson) as EnvelopeHeader;
  const dataStart = align4(4 + headerLen);

  const readChunk = (idx: number): Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array => {
    const desc = header.chunks[idx];
    const start = dataStart + desc.off;
    const slice = raw.slice(start, start + desc.byteLen);
    switch (desc.enc) {
      case 'f32':
        return new Float32Array(slice.buffer, 0, desc.len);
      case 'i32':
        return new Int32Array(slice.buffer, 0, desc.len);
      case 'u32':
        return new Uint32Array(slice.buffer, 0, desc.len);
      case 'u16':
        return new Uint16Array(slice.buffer, 0, desc.len);
      case 'u8':
        return slice;
      case 'n-i8':
        return dequantizeNormalsFromInt8(new Int8Array(slice.buffer, 0, desc.len));
      case 'c-u8':
        return dequantizeColorsFromUint8(slice, desc.scale ?? 1.0);
    }
  };

  const readIndexed = (name: string): RawIndexedGeometryData => {
    const desc = header.layers[name];
    return {
      positions: readChunk(desc.positions) as Float32Array,
      normals: readChunk(desc.normals) as Float32Array,
      uvs: readChunk(desc.uvs) as Float32Array,
      colors: readChunk(desc.colors) as Float32Array,
      indices: readChunk(desc.indices!) as Uint16Array | Uint32Array,
    };
  };

  const readNonIndexed = (name: string): RawNonIndexedGeometryData | null => {
    const desc = header.layers[name];
    if (!desc) return null;
    return {
      positions: readChunk(desc.positions) as Float32Array,
      normals: readChunk(desc.normals) as Float32Array,
      uvs: readChunk(desc.uvs) as Float32Array,
      colors: readChunk(desc.colors) as Float32Array,
      matParams: desc.matParams !== undefined ? (readChunk(desc.matParams) as Float32Array) : undefined,
    };
  };

  const gradedHeightsY = readChunk(header.arrays.gradedHeightsY) as Float32Array;

  if (header.ring === 'near') {
    const sm = header.surfaceMeta!;
    return {
      ring: 'near',
      terrain: readIndexed('terrain'),
      roads: readNonIndexed('roads'),
      unpavedRoads: readNonIndexed('unpavedRoads'),
      footpaths: readNonIndexed('footpaths'),
      intersections: readNonIndexed('intersections'),
      roadMarkings: readNonIndexed('roadMarkings'),
      sidewalks: readNonIndexed('sidewalks'),
      bridges: readNonIndexed('bridges'),
      tunnelPortals: readNonIndexed('tunnelPortals'),
      retainingWalls: readNonIndexed('retainingWalls'),
      retainingWallSegments: header.retainingWallSegments ?? [],
      water: readNonIndexed('water'),
      green: readNonIndexed('green'),
      plazas: readNonIndexed('plazas'),
      rail: readNonIndexed('rail'),
      metroStationPlatforms: readNonIndexed('metroStationPlatforms'),
      metroStations: header.metroStations ?? [],
      walls: readNonIndexed('walls'),
      trim: readNonIndexed('trim'),
      roofs: readNonIndexed('roofs'),
      windows: readNonIndexed('windows'),
      props: header.props,
      gradedHeightsY,
      surfaceIndex: {
        key: sm.key,
        ix: sm.ix,
        iz: sm.iz,
        centerX: sm.centerX,
        centerZ: sm.centerZ,
        tileSizeM: sm.tileSizeM,
        cellSizeM: sm.cellSizeM,
        gridDim: sm.gridDim,
        rawHeightsY: readChunk(header.arrays.siRawHeightsY) as Float32Array,
        gradedHeightsY: sm.sameGraded
          ? gradedHeightsY
          : (readChunk(header.arrays.siGradedHeightsY) as Float32Array),
        srcN: sm.srcN,
        spacingM: sm.spacingM,
        quads: readChunk(header.arrays.siQuads) as Float32Array,
        meta: readChunk(header.arrays.siMeta) as Uint8Array,
        quadCount: sm.quadCount,
        cellStarts: readChunk(header.arrays.siCellStarts) as Int32Array,
        cellIndices: readChunk(header.arrays.siCellIndices) as Int32Array,
        extraTris: readChunk(header.arrays.siExtraTris) as Float32Array,
        extraTriMeta: readChunk(header.arrays.siExtraTriMeta) as Uint8Array,
        extraTriCount: sm.extraTriCount,
        triCellStarts: readChunk(header.arrays.siTriCellStarts) as Int32Array,
        triCellIndices: readChunk(header.arrays.siTriCellIndices) as Int32Array,
        allowPinchedRoadSlivers: Boolean(sm.allowPinchedRoadSlivers),
        terrainOmitMask:
          sm.hasTerrainOmitMask && header.arrays.siTerrainOmitMask
            ? (readChunk(header.arrays.siTerrainOmitMask) as Uint8Array)
            : null,
      },
      junctionDebug: header.hasJunctionDebug
        ? {
            polygonLines: readChunk(header.arrays.juncPolygonLines) as Float32Array,
            cutPointMarkers: readChunk(header.arrays.juncCutPointMarkers) as Float32Array,
          }
        : null,
      junctionSummaries: header.junctionSummaries ?? null,
      bridgeGroupInfoByOsmId: header.bridgeGroupInfoByOsmId ?? null,
      solvedRoadProfilesByOsmId: header.solvedRoadProfilesByOsmId ?? null,
      absorbedFootpathOsmIds: header.absorbedFootpathOsmIds ?? null,
      plantaUnificadaDebug: header.plantaUnificadaMeta
        ? {
            computeMs: header.plantaUnificadaMeta.computeMs,
            layers: header.plantaUnificadaMeta.layers.map((lm) => ({
              key: lm.key,
              kind: lm.kind,
              level: lm.level,
              areaM2: lm.areaM2,
              polygonCount: lm.polygonCount,
              holeCount: lm.holeCount,
              lines: readChunk(lm.chunkIdx) as Float32Array,
            })),
          }
        : null,
      tunnelDiagnostics: header.tunnelDiagnostics ?? null,
    };
  }

  return {
    ring: 'mid',
    terrain: readIndexed('terrain'),
    roads: readNonIndexed('roads'),
    unpavedRoads: readNonIndexed('unpavedRoads'),
    footpaths: readNonIndexed('footpaths'),
    intersections: readNonIndexed('intersections'),
    roadMarkings: readNonIndexed('roadMarkings'),
    sidewalks: readNonIndexed('sidewalks'),
    bridges: readNonIndexed('bridges'),
    retainingWalls: readNonIndexed('retainingWalls'),
    water: readNonIndexed('water'),
    green: readNonIndexed('green'),
    plazas: readNonIndexed('plazas'),
    rail: readNonIndexed('rail'),
    buildingsSimple: readNonIndexed('buildingsSimple'),
    props: header.props,
    gradedHeightsY,
  };
}

/**
 * Fast synchronous 64-bit FNV-1a-style double hash over a Uint8Array (hex, 16 chars)
 * used as a zero-overhead content hash when SHA-1 is not needed or no ETag is returned.
 */
export function fastBytesHashHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a SHA-1 hex digest via Web Crypto when available, falling back to `fastBytesHashHex`
 * on restricted environments.
 */
export async function hashBytesSha1Hex(bytes: Uint8Array): Promise<string> {
  if (
    typeof crypto !== 'undefined' &&
    crypto.subtle &&
    typeof crypto.subtle.digest === 'function'
  ) {
    try {
      const view =
        bytes.buffer instanceof ArrayBuffer
          ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          : new Uint8Array(bytes);
      const copy =
        view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
          ? view
          : view.slice();
      const digest = await crypto.subtle.digest('SHA-1', copy as unknown as BufferSource);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall through to deterministic JS hash
    }
  }
  return fastBytesHashHex(bytes);
}

/**
 * Computes LRU eviction keys ONLY from the tiny `meta` object store (NEVER opens a cursor
 * or reads any record from the heavy `bundles` store). Deletes evicted keys from both stores
 * only if `totalBytes > maxBytes`.
 */
export async function evictGeometryCacheOverBudget(
  db: IDBDatabase,
  maxBytes: number
): Promise<string[]> {
  const metas = await new Promise<CachedGeometryMetaRecord[]>((resolve) => {
    try {
      const tx = db.transaction(GEOMETRY_CACHE_META_STORE_NAME, 'readonly');
      const metaStore = tx.objectStore(GEOMETRY_CACHE_META_STORE_NAME);
      if (typeof metaStore.getAll === 'function') {
        const req = metaStore.getAll();
        req.onsuccess = () => {
          resolve((req.result as CachedGeometryMetaRecord[] | undefined) ?? []);
        };
        req.onerror = () => resolve([]);
        return;
      }
      const out: CachedGeometryMetaRecord[] = [];
      const cursorReq = metaStore.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          if (cursor.value) out.push(cursor.value as CachedGeometryMetaRecord);
          cursor.continue();
        } else {
          resolve(out);
        }
      };
      cursorReq.onerror = () => resolve(out);
    } catch {
      resolve([]);
    }
  });

  let totalBytes = 0;
  for (let i = 0; i < metas.length; i++) {
    const bl = metas[i]?.byteLength;
    if (typeof bl === 'number' && bl > 0) totalBytes += bl;
  }
  if (totalBytes <= maxBytes) return [];

  metas.sort((a, b) => (a.lastUsedMs || 0) - (b.lastUsedMs || 0));
  const keysToDelete: string[] = [];
  for (let i = 0; i < metas.length && totalBytes > maxBytes; i++) {
    const m = metas[i];
    if (!m || typeof m.key !== 'string') continue;
    keysToDelete.push(m.key);
    totalBytes -= typeof m.byteLength === 'number' && m.byteLength > 0 ? m.byteLength : 0;
  }
  if (keysToDelete.length === 0) return [];

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(
        [GEOMETRY_CACHE_STORE_NAME, GEOMETRY_CACHE_META_STORE_NAME],
        'readwrite'
      );
      const bundleStore = tx.objectStore(GEOMETRY_CACHE_STORE_NAME);
      const metaStore = tx.objectStore(GEOMETRY_CACHE_META_STORE_NAME);
      for (let i = 0; i < keysToDelete.length; i++) {
        bundleStore.delete(keysToDelete[i]);
        metaStore.delete(keysToDelete[i]);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  return keysToDelete;
}

/**
 * Creates a persistent IndexedDB LRU store capped at `maxBytes` (default 150 MB).
 * - `get()` uses a `readonly` transaction on `bundles` only (never blocks behind writes).
 * - `meta` object store holds tiny `{ key, generatorVersion, byteLength, lastUsedMs }` records.
 * - `evictOverBudget()` reads ONLY `meta` and runs at most once every 30 s.
 * Every operation fails gracefully (returning `null`/`false`) so the app always rebuilds cleanly.
 */
export function createIndexedDbGeometryCacheStore(
  maxBytes = GEOMETRY_CACHE_MAX_BYTES,
  evictMinIntervalMs = GEOMETRY_CACHE_EVICT_MIN_INTERVAL_MS
): GeometryCacheStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let lastEvictMs = 0;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(GEOMETRY_CACHE_DB_NAME, GEOMETRY_CACHE_DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = req.result;
          const oldVersion = (ev as IDBVersionChangeEvent).oldVersion ?? 0;
          // Upgrade from v1 -> v2: recreate bundles store so incompatible uncompressed records are dropped
          if (oldVersion < 2 && db.objectStoreNames.contains(GEOMETRY_CACHE_STORE_NAME)) {
            db.deleteObjectStore(GEOMETRY_CACHE_STORE_NAME);
          }
          if (!db.objectStoreNames.contains(GEOMETRY_CACHE_STORE_NAME)) {
            db.createObjectStore(GEOMETRY_CACHE_STORE_NAME, { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains(GEOMETRY_CACHE_META_STORE_NAME)) {
            db.createObjectStore(GEOMETRY_CACHE_META_STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  };

  const touchMetaBestEffort = (db: IDBDatabase, key: string): void => {
    try {
      const tx = db.transaction(GEOMETRY_CACHE_META_STORE_NAME, 'readwrite');
      const metaStore = tx.objectStore(GEOMETRY_CACHE_META_STORE_NAME);
      const getReq = metaStore.get(key);
      getReq.onsuccess = () => {
        const m = getReq.result as CachedGeometryMetaRecord | undefined;
        if (!m || m.key !== key) return;
        m.lastUsedMs = Date.now();
        try {
          metaStore.put(m);
        } catch {
          // Ignore LRU timestamp update error
        }
      };
    } catch {
      // Never fail or block a get() on LRU timestamp refresh
    }
  };

  return {
    async get(key: string): Promise<CachedGeometryPayload | null> {
      const db = await openDb();
      if (!db) return null;
      const result = await new Promise<CachedGeometryPayload | null>((resolve) => {
        try {
          const tx = db.transaction(GEOMETRY_CACHE_STORE_NAME, 'readonly');
          const store = tx.objectStore(GEOMETRY_CACHE_STORE_NAME);
          const req = store.get(key);
          req.onsuccess = () => {
            const rec = req.result as CachedGeometryRecord | undefined;
            if (
              !rec ||
              rec.key !== key ||
              rec.generatorVersion !== GEOMETRY_GENERATOR_VERSION ||
              !rec.bundle
            ) {
              resolve(null);
              return;
            }
            resolve(rec.bundle);
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (result) {
        touchMetaBestEffort(db, key);
      }
      return result;
    },

    async set(key: string, bundle: CachedGeometryPayload, byteLength?: number): Promise<boolean> {
      const db = await openDb();
      if (!db) return false;
      const estimated =
        byteLength ??
        (isEncodedGeometryBundle(bundle)
          ? bundle.encodedBytes
          : estimateSerializedBundleBytes(bundle));
      if (estimated > maxBytes) return false;
      const rec: CachedGeometryRecord = {
        key,
        generatorVersion: GEOMETRY_GENERATOR_VERSION,
        bundle,
      };
      const meta: CachedGeometryMetaRecord = {
        key,
        generatorVersion: GEOMETRY_GENERATOR_VERSION,
        byteLength: estimated,
        lastUsedMs: Date.now(),
      };
      const ok = await new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(
            [GEOMETRY_CACHE_STORE_NAME, GEOMETRY_CACHE_META_STORE_NAME],
            'readwrite'
          );
          tx.objectStore(GEOMETRY_CACHE_STORE_NAME).put(rec);
          tx.objectStore(GEOMETRY_CACHE_META_STORE_NAME).put(meta);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
      if (ok) {
        const now = Date.now();
        if (now - lastEvictMs >= evictMinIntervalMs) {
          lastEvictMs = now;
          void evictGeometryCacheOverBudget(db, maxBytes);
        }
      }
      return ok;
    },

    async clear(): Promise<boolean> {
      const db = await openDb();
      if (!db) return false;
      return new Promise<boolean>((resolve) => {
        try {
          const tx = db.transaction(
            [GEOMETRY_CACHE_STORE_NAME, GEOMETRY_CACHE_META_STORE_NAME],
            'readwrite'
          );
          tx.objectStore(GEOMETRY_CACHE_STORE_NAME).clear();
          tx.objectStore(GEOMETRY_CACHE_META_STORE_NAME).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },
  };
}

let defaultGeometryCacheStore: GeometryCacheStore | null = null;

export function getDefaultGeometryCacheStore(): GeometryCacheStore {
  if (!defaultGeometryCacheStore) {
    defaultGeometryCacheStore = createIndexedDbGeometryCacheStore(GEOMETRY_CACHE_MAX_BYTES);
  }
  return defaultGeometryCacheStore;
}

export async function clearGeometryCache(store?: GeometryCacheStore | null): Promise<boolean> {
  if (store === null) return false;
  const target = store ?? getDefaultGeometryCacheStore();
  try {
    return await target.clear();
  } catch {
    return false;
  }
}
