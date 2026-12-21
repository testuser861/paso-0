export interface LatLng {
  lat: number;
  lng: number;
}

export interface BBoxLatLng {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface BBoxXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type PointXZ = [number, number];
export type RingXZ = PointXZ[];
export type MultiPolygonXZ = RingXZ[][];

export interface OsmTags {
  [key: string]: string | undefined;
}

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: OsmTags;
}

export interface OsmWay {
  type: 'way';
  id: number;
  nodes: number[];
  tags?: OsmTags;
  geometry?: Array<{ lat: number; lon: number }>;
}

export interface OsmRelationMember {
  type: 'node' | 'way' | 'relation';
  ref: number;
  role: string;
  geometry?: Array<{ lat: number; lon: number }>;
  lat?: number;
  lon?: number;
}

export interface OsmRelation {
  type: 'relation';
  id: number;
  members: OsmRelationMember[];
  tags?: OsmTags;
}

export type OsmElement = OsmNode | OsmWay | OsmRelation;

export interface OsmResponse {
  elements: OsmElement[];
}

export interface RegionHorneadaMeta {
  fecha: string;
  tiles: number;
  adminLevel: number;
}

export interface RegionIntegradaMeta {
  fecha: string;
}

export interface RegionTeleport {
  lat: number;
  lng: number;
}

export interface RegionSpec {
  id: string;
  nombre: string;
  buscar: string[];
  dentroDe: string | null;
  horneada: RegionHorneadaMeta | null;
  integrada: RegionIntegradaMeta | null;
  teletransporte: RegionTeleport | null;
  notas: string;
}

export interface RegionsFile {
  version: number;
  regiones: RegionSpec[];
}

export interface AdminCandidate {
  id: number;
  nombre: string;
  adminLevel: number;
}

export interface ResolvedBoundary {
  id: number;
  nombre: string;
  adminLevel: number;
  polygons: MultiPolygonXZ;
  bboxXZ: BBoxXZ;
}

export interface ResolvedRegion {
  spec: RegionSpec;
  adminLevel: number;
  polygons: MultiPolygonXZ;
  teleport: RegionTeleport;
  matchedRelations: AdminCandidate[];
}

export interface TileId {
  ix: number;
  iz: number;
  key: string;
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
  /** Per-vertex local elevation in integer decimeters relative to heightBase (present for bridges) */
  yDm?: number[];
  /** Pillar positions in local tile decimeters for bridges (every 25m) */
  pillarsDm?: number[];
  /** Tunnel portal positions in local tile decimeters (for tunnel mouth rendering) */
  tunnelPortalsDm?: number[];
}

export interface GraphEdge {
  aOsmId: number;
  bOsmId: number;
  /** World X/Z in meters (global origin) so cross-tile stitching needs zero rounding drift */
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
  kind: number; // 0 plaza/park, 1 pitch/playground/garden, 2 grass/meadow/forest, 3 urban landuse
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
  cellSizeM: number; // 50m -> 10x10 per 500m tile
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
  minY: number;
  maxY: number;
}

export interface AburraManifest {
  version: number;
  origin: LatLng;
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
}

export interface LodVolume {
  /** World center X/Z in meters (relative to supertile center) in integer decimeters */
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
  tileSize: number; // 2000m supertile
  spacing: number; // 20m
  samplesPerSide: number; // 101
  heightBase: number;
  gridOriginXZ: { minX: number; minZ: number };
  cols: number;
  rows: number;
  files: string[];
}

export interface GraphBinStats {
  nodeCount: number;
  edgeCount: number;
  nameCount: number;
  largestComponentNodes: number;
  largestComponentPct: number;
  bytes: number;
}

export interface DecodedGraphBin {
  nodeCount: number;
  edgeCount: number;
  x: Float32Array;
  z: Float32Array;
  y: Float32Array;
  offsets: Int32Array;
  neighbors: Int32Array;
  roadClass: Uint8Array;
  oneway: Uint8Array;
  nameIdx: Int32Array;
  names: string[];
}

export interface BorderCheckResult {
  checkedEdges: number;
  checkedCorners: number;
  edgeDiffs: number;
  cornerDiffs: number;
  mismatches: string[];
}

export interface BakeReport {
  regionId: string;
  regionNombre: string;
  fecha: string;
  newTilesCount: number;
  skippedExistingTiles: number;
  skippedOtherRegionTiles: number;
  buildingsCount: number;
  roadKm: number;
  bridgesCount: number;
  tunnelsCount: number;
  nanTiles: string[];
  borderCheck?: BorderCheckResult;
  graphStats: GraphBinStats;
  totalOutputBytes: number;
  warnings: string[];
  candidatesOnError?: AdminCandidate[];
  errorMessage?: string;
}

export interface BakeProviders {
  fetchBoundaries: () => Promise<OsmResponse>;
  fetchCellOsm: (bbox: BBoxLatLng, cellKey: string) => Promise<OsmResponse>;
  sampleElevationGrid: (
    minX: number,
    minZ: number,
    cols: number,
    rows: number,
    spacingM: number
  ) => Promise<Float32Array>;
}

export interface BakeOptions {
  regionArg: string;
  outputDir: string;
  regionsPath: string;
  reportPath: string;
  cacheDir?: string;
  rehornear?: boolean;
  providers?: BakeProviders;
  now?: Date;
}
