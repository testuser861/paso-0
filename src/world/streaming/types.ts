import type { GraphicsPreset } from '../../game/graphicsSettings';

export interface AburraLatLng {
  lat: number;
  lng: number;
}

export interface RenderRoad {
  osmId: number;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  name: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  /** Local tile coords [x0, z0, x1, z1, ...] in integer decimeters relative to tile center */
  ptsDm: number[];
  /** Per-vertex elevation in integer decimeters relative to heightBase (present for bridges) */
  yDm?: number[];
  /** Pillar positions in local tile decimeters for bridges (every 25m) */
  pillarsDm?: number[];
  /** Tunnel portal positions in local tile decimeters (for tunnel mouth rendering) */
  tunnelPortalsDm?: number[];
  /** Explicit unpaved dirt/gravel road flag (overrides rurality heuristic when set) */
  unpaved?: boolean;
}

export interface GraphEdge {
  aOsmId: number;
  bOsmId: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  aYdm: number;
  bYdm: number;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name: string;
}

export interface TileBuilding {
  osmId: number;
  /** RawRealBuilding styleCode: 0 brick, 1 colonial, 2 modern, 3 church, 4 industrial, 5 hospital */
  styleCode: number;
  floors: number;
  heightDm: number;
  baseYdm: number;
  name: string;
  /** Local tile polygon [x0, z0, x1, z1, ...] in integer decimeters relative to tile center */
  polyDm: number[];
  /** Original OSM height (dm) preserved when Google Open Buildings 2.5D is baked into heightDm */
  osmHeightDm?: number;
  /** Original OSM floors preserved when Google Open Buildings 2.5D is baked into floors */
  osmFloors?: number;
  /** Height source marker ('2.5d' when heightDm/floors are baked from Google Open Buildings 2.5D) */
  heightSource?: '2.5d' | 'osm';
  /** Footprint geometry source ('osm' when omitted; 'google_ob' for Google Open Buildings v3 fill) */
  source?: 'osm' | 'google_ob';
  /** Detection confidence (0..1) when source === 'google_ob' */
  obConfidence?: number;
  /** Baked street address (e.g. "Carrera 50 #52-20") from OpenStreetMap ODbL */
  address?: string;
  /** Baked businesses/shops/amenities located strictly inside this building footprint */
  poisInside?: Array<{ name: string; category: string }>;
}

export interface TileWater {
  osmId: number;
  isRiver: boolean;
  isPolygon: boolean;
  widthDm: number;
  name: string;
  ptsDm: number[];
}

export interface TileGreenArea {
  osmId: number;
  kind: number;
  name: string;
  ptsDm: number[];
}

export interface TileRail {
  osmId: number;
  kind: 'subway' | 'light_rail' | 'tram' | 'rail' | 'gondola' | 'cable_car';
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name: string;
  ptsDm: number[];
  yDm?: number[];
  pillarsDm?: number[];
}

export interface TilePoi {
  osmId: number;
  name: string;
  category: string;
  xDm: number;
  zDm: number;
  yDm: number;
}

export interface BoundaryGrid {
  cellSizeM: number;
  cols: number;
  rows: number;
  municipalityIds: number[];
  barrioIds: number[];
}

export interface TileTree {
  osmId: number;
  kind: 'tree' | 'tree_row';
  /** Local tile coords in integer decimeters relative to tile center: [xDm, zDm] for tree, [x0, z0, x1, z1, ...] for tree_row */
  ptsDm: number[];
}

export interface TilePropPoint {
  osmId: number;
  xDm: number;
  zDm: number;
  yDm: number;
}

export interface TileCrossing extends TilePropPoint {
  kind: 'crossing' | 'stop';
}

export interface TilePlaza {
  osmId: number;
  name: string;
  /** Local tile polygon [x0, z0, x1, z1, ...] in integer decimeters relative to tile center */
  ptsDm: number[];
}

export interface TileData {
  id: string;
  ix: number;
  iz: number;
  centerX: number;
  centerZ: number;
  region: string;
  renderRoads: RenderRoad[];
  graphEdges: GraphEdge[];
  buildings: TileBuilding[];
  water: TileWater[];
  green: TileGreenArea[];
  rail: TileRail[];
  pois: TilePoi[];
  trees?: TileTree[];
  streetLamps?: TilePropPoint[];
  trafficSignals?: TilePropPoint[];
  crossings?: TileCrossing[];
  plazas?: TilePlaza[];
  boundaryGrid: BoundaryGrid;
  /** True when this tile was procedurally synthesized to fill an unbaked rectangle slot */
  isSynthetic?: boolean;
}

export interface ManifestRegionEntry {
  id: string;
  nombre: string;
  tiles: string[];
}

export interface ManifestTileEntry {
  region: string;
  bytes: number;
  buildings: number;
  roads: number;
  /** Absolute altitude meters (heightBase + gameY) */
  minY: number;
  /** Absolute altitude meters (heightBase + gameY) */
  maxY: number;
}

export interface AburraManifest {
  version: number;
  origin: AburraLatLng;
  tileSize: number;
  gridOriginXZ: { minX: number; minZ: number };
  cols: number;
  rows: number;
  heightBase: number;
  heightSpacing: number;
  regions: ManifestRegionEntry[];
  municipalities: string[];
  barrios: string[];
  tiles: Record<string, ManifestTileEntry>;
  attribution: string[];
  packLayout?: { nearBundleSpan?: number; farBundle?: string };
}

export interface LodVolume {
  cxDm: number;
  czDm: number;
  widthDm: number;
  depthDm: number;
  baseYdm: number;
  heightDm: number;
  styleCode: number;
}

export interface LodSupertileData {
  id: string;
  sx: number;
  sz: number;
  centerX: number;
  centerZ: number;
  volumes: LodVolume[];
}

export interface BaseTerrainIndex {
  version: number;
  tileSize: number;
  spacing: number;
  samplesPerSide: number;
  heightBase: number;
  gridOriginXZ: { minX: number; minZ: number };
  cols: number;
  rows: number;
  files: string[];
}

export interface NetIndex {
  version: number;
  fechaGeneracion: string;
  fuentes: {
    manifest: string;
    packs: string[];
    tilesTotal: number;
  };
  hashEntrada: string;
  parametros: Record<string, unknown>;
  /** Sorted list of tile keys ("ix_iz") that have a b_ drop grid (Uint16 cm) inside net/n_{sx}_{sz}.bin */
  tiles: string[];
}

export interface DecodedHeightGrid {
  /** Raw signed Int16 samples in decimeters relative to heightBase */
  heightsDm: Int16Array;
  /** Game Y elevation in meters relative to heightBase (altitude - heightBase) */
  heightsY: Float32Array;
  samplesPerSide: number;
  heightBase: number;
  minGameY: number;
  maxGameY: number;
  /** True when decoded from a Phase 1 DTM grid (d_ in net/n_*.bin) */
  isDtm?: boolean;
}

export interface DecodedGraphBin {
  nodeCount: number;
  edgeCount: number;
  x: Float32Array;
  z: Float32Array;
  /** Absolute altitude in meters (matches tools/bake-aburra/graphBuilder.ts) */
  y: Float32Array;
  offsets: Int32Array;
  neighbors: Int32Array;
  roadClass: Uint8Array;
  oneway: Uint8Array;
  nameIdx: Int32Array;
  names: string[];
}

export type TileRing = 'none' | 'mid' | 'near';
export type SupertileRing = 'none' | 'far';

export interface StreamingBudgets {
  preset: GraphicsPreset;
  /** Radius in tiles (Chebyshev) guaranteed in the near ring; 1 => 3x3 block */
  nearTileRadius: number;
  /** Radius in meters for near detailed ring load */
  nearRadiusM: number;
  /** Radius in meters for medium ring load */
  midRadiusM: number;
  /** Radius in meters for far ring (base terrain + LOD supertiles) load */
  farRadiusM: number;
  /** Extra unload margin in meters (load at r, unload at r + hysteresisM) */
  hysteresisM: number;
  /** LRU memory budget in bytes for cached tile/height/base/lod payloads */
  maxCacheBytes: number;
  /** Maximum concurrent in-flight network/worker requests */
  maxConcurrentRequests: number;
  /** Lookahead time horizon on foot (seconds) */
  walkLookaheadSec: number;
  /** Maximum lookahead shift on foot (meters) */
  walkMaxLookaheadM: number;
  /** Lookahead time horizon in a vehicle (seconds) */
  vehicleLookaheadSec: number;
  /** Maximum lookahead shift in a vehicle (meters) */
  vehicleMaxLookaheadM: number;
}

export type StreamResourceKind = 'manifest' | 'baseIndex' | 'netIndex' | 'tile' | 'height' | 'dtmDrop' | 'lod' | 'base' | 'graph';

export type WorkerRequestMessage =
  | { type: 'load'; requestId: number; kind: 'manifest'; url: string }
  | { type: 'load'; requestId: number; kind: 'baseIndex'; url: string }
  | { type: 'load'; requestId: number; kind: 'netIndex'; url: string }
  | { type: 'load'; requestId: number; kind: 'tile'; key: string; url: string }
  | {
      type: 'load';
      requestId: number;
      kind: 'height';
      key: string;
      url: string;
      samplesPerSide: number;
      heightBase: number;
    }
  | {
      type: 'load';
      requestId: number;
      kind: 'dtmDrop';
      key: string;
      url: string;
      samplesPerSide: number;
    }
  | { type: 'load'; requestId: number; kind: 'lod'; key: string; url: string }
  | {
      type: 'load';
      requestId: number;
      kind: 'base';
      key: string;
      url: string;
      samplesPerSide: number;
      heightBase: number;
    }
  | { type: 'load'; requestId: number; kind: 'graph'; url: string }
  | { type: 'cancel'; requestId: number };

export type WorkerResponseMessage =
  | { type: 'ok'; requestId: number; kind: 'manifest'; manifest: AburraManifest; byteLength: number }
  | { type: 'ok'; requestId: number; kind: 'baseIndex'; baseIndex: BaseTerrainIndex; byteLength: number }
  | { type: 'ok'; requestId: number; kind: 'netIndex'; netIndex: NetIndex; byteLength: number }
  | { type: 'ok'; requestId: number; kind: 'tile'; key: string; tile: TileData; byteLength: number; sourceHash?: string }
  | {
      type: 'ok';
      requestId: number;
      kind: 'height';
      key: string;
      grid: DecodedHeightGrid;
      byteLength: number;
      sourceHash?: string;
    }
  | {
      type: 'ok';
      requestId: number;
      kind: 'dtmDrop';
      key: string;
      dropsCm: Uint16Array;
      byteLength: number;
      sourceHash?: string;
    }
  | { type: 'ok'; requestId: number; kind: 'lod'; key: string; lod: LodSupertileData; byteLength: number }
  | {
      type: 'ok';
      requestId: number;
      kind: 'base';
      key: string;
      grid: DecodedHeightGrid;
      byteLength: number;
    }
  | { type: 'ok'; requestId: number; kind: 'graph'; graph: DecodedGraphBin; byteLength: number }
  | { type: 'error'; requestId: number; kind: StreamResourceKind; key?: string; message: string; aborted?: boolean };

export interface TileStreamerStats {
  nearCount: number;
  midCount: number;
  farCount: number;
  cachedTiles: number;
  cachedHeights: number;
  cachedBase: number;
  cachedLod: number;
  inFlightCount: number;
  queuedCount: number;
  cacheBytes: number;
  maxCacheBytes: number;
  evictions: number;
  loadCount: number;
  errorCount: number;
  lastUpdateMs: number;
  lookaheadX: number;
  lookaheadZ: number;
}
