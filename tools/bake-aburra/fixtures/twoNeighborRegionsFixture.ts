import {
  GLOBAL_MIN_X,
  GLOBAL_MIN_Z,
  TILE_SIZE_M,
  tileBoundsXZ,
  tileCenterXZ,
  xToLng,
  zToLat,
} from '../geometry';
import type {
  BakeProviders,
  BBoxLatLng,
  OsmElement,
  OsmResponse,
  RegionsFile,
} from '../types';

function makeRectWay(
  id: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  tags: Record<string, string>
): OsmElement {
  const coords = [
    { lat: zToLat(minZ), lon: xToLng(minX) },
    { lat: zToLat(minZ), lon: xToLng(maxX) },
    { lat: zToLat(maxZ), lon: xToLng(maxX) },
    { lat: zToLat(maxZ), lon: xToLng(minX) },
    { lat: zToLat(minZ), lon: xToLng(minX) },
  ];
  return {
    type: 'way',
    id,
    nodes: [id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10 + 4, id * 10 + 1],
    tags,
    geometry: coords,
  };
}

function makeAdminRelation(
  id: number,
  nombre: string,
  adminLevel: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number
): OsmElement {
  const nw = { lat: zToLat(minZ), lon: xToLng(minX) };
  const ne = { lat: zToLat(minZ), lon: xToLng(maxX) };
  const se = { lat: zToLat(maxZ), lon: xToLng(maxX) };
  const sw = { lat: zToLat(maxZ), lon: xToLng(minX) };
  return {
    type: 'relation',
    id,
    tags: {
      boundary: 'administrative',
      admin_level: String(adminLevel),
      name: nombre,
    },
    members: [
      { type: 'way', ref: id * 100 + 1, role: 'outer', geometry: [nw, ne, se] },
      { type: 'way', ref: id * 100 + 2, role: 'outer', geometry: [se, sw, nw] },
    ],
  };
}

function makeNode(id: number, x: number, z: number, tags?: Record<string, string>): OsmElement {
  return {
    type: 'node',
    id,
    lat: zToLat(z),
    lon: xToLng(x),
    ...(tags ? { tags } : {}),
  };
}

export interface TwoNeighborFixture {
  regionsFile: RegionsFile;
  providers: BakeProviders;
  northTile: { ix: number; iz: number };
  southTile: { ix: number; iz: number };
  borderZ: number;
  baseTileMinX: number;
  baseTileMaxX: number;
  ambiguousBoundaries: OsmResponse;
}

/**
 * Pure offline fixture with two neighboring single-tile regions sharing a 500 m horizontal border.
 * Zero network calls required.
 */
export function createTwoNeighborBakeFixture(): TwoNeighborFixture {
  const ix = 10;
  const izNorth = 10;
  const izSouth = 11;

  const northBBox = tileBoundsXZ(ix, izNorth);
  const southBBox = tileBoundsXZ(ix, izSouth);
  const borderZ = northBBox.maxZ; // Equals southBBox.minZ
  const northCenter = tileCenterXZ(ix, izNorth);
  const southCenter = tileCenterXZ(ix, izSouth);

  const regionsFile: RegionsFile = {
    version: 1,
    regiones: [
      {
        id: 'region-sur',
        nombre: 'Región Sur',
        buscar: ['Región Sur'],
        dentroDe: null,
        horneada: null,
        integrada: null,
        teletransporte: null,
        notas: 'Fixture tile sur',
      },
      {
        id: 'region-norte',
        nombre: 'Región Norte',
        buscar: ['Región Norte'],
        dentroDe: null,
        horneada: null,
        integrada: null,
        teletransporte: null,
        notas: 'Fixture tile norte',
      },
    ],
  };

  // Slight inset around the two exact tiles so only those centers are inside each region
  const padX = 20;
  const padZ = 20;
  const boundaries: OsmResponse = {
    elements: [
      makeAdminRelation(
        9001,
        'Región Sur',
        6,
        southBBox.minX + padX,
        borderZ,
        southBBox.maxX - padX,
        southBBox.maxZ - padZ
      ),
      makeAdminRelation(
        9002,
        'Región Norte',
        6,
        northBBox.minX + padX,
        northBBox.minZ + padZ,
        northBBox.maxX - padX,
        borderZ
      ),
      makeAdminRelation(
        9101,
        'Barrio Centro Sur',
        8,
        southBBox.minX + 50,
        southBBox.minZ + 50,
        southBBox.maxX - 50,
        southBBox.maxZ - 50
      ),
    ],
  };

  const ambiguousBoundaries: OsmResponse = {
    elements: [
      makeAdminRelation(9501, 'Región Sur', 6, southBBox.minX, borderZ, southBBox.maxX, southBBox.maxZ),
      makeAdminRelation(9502, 'Región Sur', 8, southBBox.minX + 40, borderZ + 40, southBBox.maxX - 40, southBBox.maxZ - 40),
    ],
  };

  // Shared road nodes crossing the exact borderZ
  const roadX = northCenter.x;
  const nSouthStart = makeNode(1001, roadX, southBBox.maxZ - 60);
  const nBorderMid = makeNode(1002, roadX, borderZ);
  const nNorthEnd = makeNode(1003, roadX, northBBox.minZ + 60);

  // Branch road on south tile + bridge road crossing river
  const nBranchEast = makeNode(1004, roadX + 120, southCenter.z);
  const nSouthMid = makeNode(1005, roadX, southCenter.z);

  // Collinear road directly on the shared border (must NOT be double-drawn!)
  const nColA = makeNode(1010, southBBox.minX + 80, borderZ);
  const nColB = makeNode(1011, southBBox.maxX - 80, borderZ);

  // Bridge spanning east-west over Río Medellín in north tile
  const nBrW = makeNode(1020, northCenter.x - 100, northCenter.z + 60);
  const nBrE = makeNode(1021, northCenter.x + 100, northCenter.z + 60);

  // Tunnel in north tile
  const nTunA = makeNode(1030, northCenter.x - 80, northCenter.z - 80);
  const nTunB = makeNode(1031, northCenter.x + 80, northCenter.z - 80);

  // Metro viaduct & station
  const nMetroA = makeNode(1040, northCenter.x - 150, northCenter.z - 20);
  const nMetroB = makeNode(1041, northCenter.x + 150, northCenter.z - 20);

  const cellElements: OsmElement[] = [
    nSouthStart,
    nBorderMid,
    nNorthEnd,
    nBranchEast,
    nSouthMid,
    nColA,
    nColB,
    nBrW,
    nBrE,
    nTunA,
    nTunB,
    nMetroA,
    nMetroB,
    // Place nodes for teleport resolution
    makeNode(2001, southCenter.x + 25, southCenter.z + 25, { place: 'town', name: 'Región Sur' }),
    makeNode(2002, northCenter.x - 25, northCenter.z - 25, { place: 'town', name: 'Región Norte' }),
    // Metro station POI
    makeNode(2003, northCenter.x, northCenter.z - 20, { railway: 'station', name: 'Estación Prueba' }),
    // Cross-border primary avenue (split into connected segments sharing node 1002 & 1005)
    {
      type: 'way',
      id: 3001,
      nodes: [1001, 1005, 1002, 1003],
      tags: { highway: 'primary', name: 'Avenida Regional', lanes: '3' },
    },
    // Branch residential street connected at 1005
    {
      type: 'way',
      id: 3002,
      nodes: [1005, 1004],
      tags: { highway: 'residential', name: 'Calle 10 Sur' },
    },
    // Collinear road lying EXACTLY on borderZ (connects to nBorderMid via shared area or standalone; keep it connected to nBorderMid!)
    {
      type: 'way',
      id: 3003,
      nodes: [1010, 1002, 1011],
      tags: { highway: 'secondary', name: 'Calle Frontera' },
    },
    // Bridge way connected at roadX? Let's connect east end to main avenue via short connector
    makeNode(1022, roadX, northCenter.z + 60),
    {
      type: 'way',
      id: 3004,
      nodes: [1020, 1022, 1021],
      tags: { highway: 'secondary', name: 'Puente Río', bridge: 'yes', layer: '1' },
    },
    {
      type: 'way',
      id: 3005,
      nodes: [1002, 1022, 1003],
      tags: { highway: 'primary', name: 'Avenida Enlace' },
    },
    // Tunnel way connected to avenue via node 1032
    makeNode(1032, roadX, northCenter.z - 80),
    {
      type: 'way',
      id: 3006,
      nodes: [1030, 1032, 1031],
      tags: { highway: 'trunk', name: 'Túnel Norte', tunnel: 'yes', layer: '-1' },
    },
    {
      type: 'way',
      id: 3007,
      nodes: [1022, 1032],
      tags: { highway: 'primary', name: 'Conector Túnel' },
    },
    // Río Medellín crossing north tile N-S
    {
      type: 'way',
      id: 4001,
      nodes: [40011, 40012],
      tags: { waterway: 'river', name: 'Río Medellín', width: '24' },
      geometry: [
        { lat: zToLat(northBBox.minZ - 20), lon: xToLng(northCenter.x - 40) },
        { lat: zToLat(northBBox.maxZ + 20), lon: xToLng(northCenter.x - 40) },
      ],
    },
    // Metro viaduct
    {
      type: 'way',
      id: 5001,
      nodes: [1040, 1041],
      tags: { railway: 'subway', name: 'Línea A Metro', bridge: 'yes', layer: '1' },
    },
    // Buildings on south & north tiles
    makeRectWay(6001, southCenter.x - 60, southCenter.z - 40, southCenter.x - 35, southCenter.z - 20, {
      building: 'house',
      name: 'Casa Sur',
    }),
    makeRectWay(6002, southCenter.x + 30, southCenter.z + 40, southCenter.x + 70, southCenter.z + 75, {
      building: 'apartments',
      'building:levels': '6',
    }),
    makeRectWay(6003, southCenter.x - 90, southCenter.z + 50, southCenter.x - 60, southCenter.z + 80, {
      building: 'church',
      amenity: 'place_of_worship',
      name: 'Iglesia Sur',
    }),
    makeRectWay(6004, northCenter.x + 40, northCenter.z - 60, northCenter.x + 80, northCenter.z - 30, {
      building: 'industrial',
      height: '11',
    }),
    makeRectWay(6005, northCenter.x + 50, northCenter.z + 90, northCenter.x + 85, northCenter.z + 120, {
      building: 'hospital',
      amenity: 'hospital',
    }),
    // Park (ordinary green park)
    makeRectWay(7001, southCenter.x + 90, southCenter.z - 80, southCenter.x + 160, southCenter.z - 20, {
      leisure: 'park',
      name: 'Parque Sur',
    }),
    // Plaza (place=square) on south tile
    makeRectWay(7002, southCenter.x - 140, southCenter.z - 120, southCenter.x - 90, southCenter.z - 70, {
      place: 'square',
      name: 'Plaza Central',
    }),
    // Park whose name contains "Parque Principal" -> must be classified as plaza, NOT grass
    makeRectWay(7003, southCenter.x + 20, southCenter.z - 150, southCenter.x + 70, southCenter.z - 100, {
      leisure: 'park',
      name: 'Parque Principal Región Sur',
    }),
    // Pedestrian area plaza (must NOT be emitted as road strip)
    makeRectWay(7004, northCenter.x - 160, northCenter.z + 100, northCenter.x - 110, northCenter.z + 140, {
      highway: 'pedestrian',
      area: 'yes',
      name: 'Paseo Peatonal',
    }),
    // Individual tree nodes
    makeNode(8001, southCenter.x + 105, southCenter.z - 60, { natural: 'tree' }),
    makeNode(8002, northCenter.x + 20, northCenter.z + 30, { natural: 'tree' }),
    // Tree row way
    {
      type: 'way',
      id: 8010,
      nodes: [8011, 8012],
      tags: { natural: 'tree_row' },
      geometry: [
        { lat: zToLat(southCenter.z - 100), lon: xToLng(southCenter.x - 20) },
        { lat: zToLat(southCenter.z - 100), lon: xToLng(southCenter.x + 20) },
      ],
    },
    // Street lamps, traffic signals, crossing, and stop
    makeNode(8101, roadX + 6, southCenter.z + 18, { highway: 'street_lamp' }),
    makeNode(8102, roadX - 6, northCenter.z + 15, { highway: 'street_lamp' }),
    makeNode(8201, roadX + 6, southCenter.z + 5, { highway: 'traffic_signals' }),
    makeNode(8202, roadX - 6, northCenter.z + 60, { highway: 'traffic_signals' }),
    makeNode(8301, roadX, southCenter.z + 10, { highway: 'crossing' }),
    makeNode(8302, roadX + 35, southCenter.z, { highway: 'stop' }),
  ];

  const cellResponse: OsmResponse = { elements: cellElements };

  // Smooth deterministic hilly terrain (no flat zero plane, tests border locking genuinely!)
  const sampleElevationGrid = async (
    minX: number,
    minZ: number,
    cols: number,
    rows: number,
    spacingM: number
  ): Promise<Float32Array> => {
    const out = new Float32Array(cols * rows);
    for (let rz = 0; rz < rows; rz++) {
      const z = minZ + rz * spacingM;
      for (let cx = 0; cx < cols; cx++) {
        const x = minX + cx * spacingM;
        const relX = (x - GLOBAL_MIN_X) / TILE_SIZE_M;
        const relZ = (z - GLOBAL_MIN_Z) / TILE_SIZE_M;
        out[rz * cols + cx] = 1520 + Math.sin(relX * 0.9) * 35 + Math.cos(relZ * 1.1) * 28;
      }
    }
    return out;
  };

  const providers: BakeProviders = {
    fetchBoundaries: async () => boundaries,
    fetchCellOsm: async (_bbox: BBoxLatLng, _cellKey: string) => cellResponse,
    sampleElevationGrid,
  };

  return {
    regionsFile,
    providers,
    northTile: { ix, iz: izNorth },
    southTile: { ix, iz: izSouth },
    borderZ,
    baseTileMinX: northBBox.minX,
    baseTileMaxX: northBBox.maxX,
    ambiguousBoundaries,
  };
}
