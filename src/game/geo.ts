import {
  ACTIVE_ORIGIN,
  METERS_PER_DEG_LAT,
  setActiveMap,
  tryGetActiveMap,
} from './activeMap';
import {
  REAL_BUILDING_POLYS,
  REAL_CALDAS_BOUNDS_XZ,
  REAL_CALDAS_POIS,
  REAL_GREEN_AREAS,
  REAL_ROAD_WAYS,
  REAL_WATERWAYS,
} from './caldasRealMapData';
import type { MapDefinition, MapPoi, MapSignalizedNode } from './mapDefinition';
import { queryRampRiseAtXZ as getRampRiseAtXZ } from './rampHeight';
import { StaticColliderIndex } from './staticColliderIndex';
import {
  CATEDRAL_ATRIUM_RISE_M,
  CATEDRAL_SIDEWALK_ELEV_M,
  buildCatedralExtraColliders,
  resolveCatedralAxesFromPts,
  sampleCatedralWalkableSurfaceY,
  type CatedralLayoutFrame,
} from './catedralLayout';
import {
  sampleParquePrincipalWalkableSurfaceY,
  type ParquePrincipalLayoutFrame,
} from './parquePrincipalLayout';
import type {
  BuildingFootprint,
  BuildingStyle,
  CaldasPlace,
  DrivingSurface,
  LatLng,
  RoadNode,
  RoadSegment,
  StaticCollider,
  UrbanBounds,
} from './types';

export const CALDAS_CENTER: LatLng = { lat: 6.09185, lng: -75.63567 };

const CALDAS_METERS_PER_DEG_LNG = 111320 * Math.cos((CALDAS_CENTER.lat * Math.PI) / 180);

export function lngToX(lng: number): number {
  return (lng - ACTIVE_ORIGIN.lng) * ACTIVE_ORIGIN.metersPerDegLng;
}

export function latToZ(lat: number): number {
  return -(lat - ACTIVE_ORIGIN.lat) * ACTIVE_ORIGIN.metersPerDegLat;
}

export function xToLng(x: number): number {
  return ACTIVE_ORIGIN.lng + x / ACTIVE_ORIGIN.metersPerDegLng;
}

export function zToLat(z: number): number {
  return ACTIVE_ORIGIN.lat - z / ACTIVE_ORIGIN.metersPerDegLat;
}

export function latLngToMetersXZ(lat: number, lng: number): { x: number; z: number } {
  return {
    x: (lng - ACTIVE_ORIGIN.lng) * ACTIVE_ORIGIN.metersPerDegLng,
    z: -(lat - ACTIVE_ORIGIN.lat) * ACTIVE_ORIGIN.metersPerDegLat,
  };
}

export function metersXZToLatLng(x: number, z: number): LatLng {
  return {
    lat: ACTIVE_ORIGIN.lat - z / ACTIVE_ORIGIN.metersPerDegLat,
    lng: ACTIVE_ORIGIN.lng + x / ACTIVE_ORIGIN.metersPerDegLng,
  };
}

export const CALDAS_BOUNDS_XZ = REAL_CALDAS_BOUNDS_XZ;

export const CALDAS_URBAN_BOUNDS: UrbanBounds = {
  north: CALDAS_CENTER.lat - (REAL_CALDAS_BOUNDS_XZ.minZ + 12) / METERS_PER_DEG_LAT,
  south: CALDAS_CENTER.lat - (REAL_CALDAS_BOUNDS_XZ.maxZ - 12) / METERS_PER_DEG_LAT,
  west: CALDAS_CENTER.lng + (REAL_CALDAS_BOUNDS_XZ.minX + 12) / CALDAS_METERS_PER_DEG_LNG,
  east: CALDAS_CENTER.lng + (REAL_CALDAS_BOUNDS_XZ.maxX - 12) / CALDAS_METERS_PER_DEG_LNG,
};

/** Exact real Parque Principal Santander Kiosco coordinates from 10cm orthophoto */
export const CALDAS_KIOSCO_XZ = { x: -1.0, z: 2.0 } as const;

/** Real Southwest Parque El Carrusel / Roundabout zone */
export const CALDAS_GLORIETA = {
  x: -120,
  z: 229,
  roadRadius: 22,
  islandRadius: 11.5,
} as const;

export function clampToBounds(
  pos: LatLng,
  bounds: UrbanBounds = tryGetActiveMap()?.urbanBounds ?? CALDAS_URBAN_BOUNDS
): LatLng {
  return {
    lat: Math.min(bounds.north, Math.max(bounds.south, pos.lat)),
    lng: Math.min(bounds.east, Math.max(bounds.west, pos.lng)),
  };
}

function caldasIsInsideUrbanBoundsXZ(x: number, z: number, marginM = 8): boolean {
  const ll = metersXZToLatLng(x, z);
  const minX = (CALDAS_URBAN_BOUNDS.west - CALDAS_CENTER.lng) * CALDAS_METERS_PER_DEG_LNG + marginM;
  const maxX = (CALDAS_URBAN_BOUNDS.east - CALDAS_CENTER.lng) * CALDAS_METERS_PER_DEG_LNG - marginM;
  const minZ = -(CALDAS_URBAN_BOUNDS.north - CALDAS_CENTER.lat) * METERS_PER_DEG_LAT + marginM;
  const maxZ = -(CALDAS_URBAN_BOUNDS.south - CALDAS_CENTER.lat) * METERS_PER_DEG_LAT - marginM;
  return Number.isFinite(ll.lat) && Number.isFinite(ll.lng) && x >= minX && x <= maxX && z >= minZ && z <= maxZ;
}

export function isInsideUrbanBoundsXZ(x: number, z: number, marginM = 8): boolean {
  const active = tryGetActiveMap();
  if (!active || active.id === 'caldas') {
    const b = active?.urbanBounds ?? CALDAS_URBAN_BOUNDS;
    const ll = metersXZToLatLng(x, z);
    const minX = lngToX(b.west) + marginM;
    const maxX = lngToX(b.east) - marginM;
    const minZ = latToZ(b.north) + marginM;
    const maxZ = latToZ(b.south) - marginM;
    return Number.isFinite(ll.lat) && Number.isFinite(ll.lng) && x >= minX && x <= maxX && z >= minZ && z <= maxZ;
  }
  return active.isInsidePlayableArea(x, z);
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const dx = (b.lng - a.lng) * ACTIVE_ORIGIN.metersPerDegLng;
  const dz = -(b.lat - a.lat) * ACTIVE_ORIGIN.metersPerDegLat;
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Smooth rolling topography of Caldas in the Southern Aburrá Valley:
 * - Central Parque Principal plateau stays flat (~1753 m a.s.l.)
 * - Gentle valley dip toward Río Medellín on the east
 * - Rising Andean slopes toward Cristo Rey (-X) and La Valeria (+Z)
 */
function caldasGroundHeightAtXZ(x: number, z: number): number {
  const distSq = x * x + z * z;
  if (distSq <= 13225) return 0; // Flat central 115m Parque Principal plateau
  const distCenter = Math.sqrt(distSq);
  const flatBlend = Math.min(1, (distCenter - 115) / 180);

  const westHill = Math.max(0, (-x - 210) * 0.026);
  const southHill = Math.max(0, (z - 260) * 0.018);
  const northDip = Math.min(0, (z + 280) * 0.006);
  const eastHill = Math.max(0, (x - 420) * 0.016);
  const undulation =
    (Math.sin(x * 0.0065) * Math.cos(z * 0.0075) * 2.2 +
      Math.sin((x + z) * 0.0038) * 1.4) *
    flatBlend;

  return (westHill + southHill + northDip + eastHill + undulation) * flatBlend;
}

export function groundHeightAtXZ(x: number, z: number): number {
  const active = tryGetActiveMap();
  return active ? active.heightAt(x, z) : caldasGroundHeightAtXZ(x, z);
}

export function elevationMetersAtXZ(x: number, z: number): number {
  const baseAltitudeM = tryGetActiveMap()?.baseAltitudeM ?? 1753;
  return baseAltitudeM + groundHeightAtXZ(x, z);
}

export interface DynamicSurfaceSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
  /** 0 = asphalt, 1 = sidewalk, 2 = bridge, 3 = graded terrain */
  kind: number;
  roadClass: number;
  isBridge: boolean;
}

export interface DynamicSurfaceProvider {
  sampleSurfaceInPlace(
    x: number,
    z: number,
    refY: number | undefined,
    out: DynamicSurfaceSample
  ): boolean;
}

let dynamicSurfaceProvider: DynamicSurfaceProvider | null = null;
const _dynSurfScratch: DynamicSurfaceSample = {
  y: 0,
  nx: 0,
  ny: 1,
  nz: 0,
  kind: 3,
  roadClass: 99,
  isBridge: false,
};

/**
 * Registers the exact 3D road/bridge/sidewalk/terrain surface provider (used by Valle de Aburrá streaming).
 * Pass null to restore Caldas clásico analytic surface sampling with zero overhead.
 */
export function setDynamicSurfaceProvider(provider: DynamicSurfaceProvider | null): void {
  dynamicSurfaceProvider = provider;
}

export function getTerrainSlopeXZInPlace(
  x: number,
  z: number,
  heading: number,
  out: { pitch: number; roll: number },
  refY?: number
): void {
  const fx = Math.cos(heading);
  const fz = Math.sin(heading);
  const rx = -fz;
  const rz = fx;

  if (dynamicSurfaceProvider && getRampRiseAtXZ(x, z) <= 0) {
    if (dynamicSurfaceProvider.sampleSurfaceInPlace(x, z, refY, _dynSurfScratch)) {
      const nx = _dynSurfScratch.nx;
      const ny = _dynSurfScratch.ny;
      const nz = _dynSurfScratch.nz;
      out.pitch = Math.atan2(-(nx * fx + nz * fz), ny);
      out.roll = Math.atan2(nx * rx + nz * rz, ny);
      return;
    }
  }

  const eps = 1.8;
  const fx1 = x + fx * eps;
  const fz1 = z + fz * eps;
  const bx1 = x - fx * eps;
  const bz1 = z - fz * eps;
  const rx1 = x + rx * eps;
  const rz1 = z + rz * eps;
  const lx1 = x - rx * eps;
  const lz1 = z - rz * eps;

  const rFront = getRampRiseAtXZ(fx1, fz1);
  const rBack = getRampRiseAtXZ(bx1, bz1);
  const onRampSpan = rFront > 0 && rBack > 0;

  const hFront = groundHeightAtXZ(fx1, fz1) + (onRampSpan ? rFront : 0);
  const hBack = groundHeightAtXZ(bx1, bz1) + (onRampSpan ? rBack : 0);
  const hRight = groundHeightAtXZ(rx1, rz1) + (onRampSpan ? getRampRiseAtXZ(rx1, rz1) : 0);
  const hLeft = groundHeightAtXZ(lx1, lz1) + (onRampSpan ? getRampRiseAtXZ(lx1, lz1) : 0);

  out.pitch = Math.atan2(hFront - hBack, eps * 2);
  out.roll = Math.atan2(hLeft - hRight, eps * 2);
}

export function getTerrainSlopeXZ(
  x: number,
  z: number,
  heading: number,
  refY?: number
): { pitch: number; roll: number } {
  const out = { pitch: 0, roll: 0 };
  getTerrainSlopeXZInPlace(x, z, heading, out, refY);
  return out;
}

/**
 * Clean, concise Caldas neighborhood names mapped 1:1 to real local coordinates.
 */
function caldasSectorNameAtXZ(x: number, z: number): string {
  if (x > -55 && x < 60 && z > -55 && z < 55) return 'Parque Principal';
  if (Math.hypot(x - 355, z - 295) < 115) return 'Unidad Deportiva';
  if (Math.hypot(x + 120, z - 229) < 65) return 'Parque El Carrusel';
  if (x < -310 && z < -280) return 'La Inmaculada';
  if (x < -270 && z < -60) return 'La Locería';
  if (x < -340) return 'Cristo Rey';
  if (x > 260 && z < -80) return 'Andalucía';
  if (x > 330) return 'Variante Sur';
  if (z < -340) return 'La Inmaculada';
  if (z > 420) return 'Felipe Echavarría';
  if (x > 95 && z > 60 && z < 230) return 'La Playita';
  if (x < -140 && z > 110) return 'El Triángulo';
  if (x > 90 && z < -30) return 'Brisas del Río';
  return 'Centro Urbano';
}

export function getSectorName(lat: number, lng: number): string {
  const x = lngToX(lng);
  const z = latToZ(lat);
  const active = tryGetActiveMap();
  return active ? active.sectorNameAt(x, z) : caldasSectorNameAtXZ(x, z);
}

/**
 * Real Río Medellín centerline + all Caldas quebradas extracted directly from OSM waterway data,
 * oriented strictly downstream (Río Medellín South -> North; tributary quebradas toward Río Medellín).
 */
const MAIN_RIVER_PTS: Array<[number, number]> = (() => {
  let longest: number[] = [];
  for (const [, name, flat] of REAL_WATERWAYS) {
    if (name.toLowerCase().includes('medellín') && flat.length > longest.length) {
      longest = flat;
    }
  }
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < longest.length; i += 2) {
    pts.push([longest[i], longest[i + 1]]);
  }
  if (pts.length >= 2 && pts[0][1] < pts[pts.length - 1][1]) {
    pts.reverse();
  }
  return pts;
})();

export const MEDELLIN_RIVER_WATER_HALF_WIDTH = 7.4;
export const MEDELLIN_RIVER_BANK_HALF_WIDTH = 9.8;
export const MEDELLIN_RIVER_SURFACE_OFFSET = -0.22;
export const MEDELLIN_RIVER_BED_DEPTH = 1.38;
export const QUEBRADA_BED_DEPTH = 1.12;

export interface WaterSample {
  inWater: boolean;
  inChannel: boolean;
  depth: number;
  waterSurfaceY: number;
  bedY: number;
  flowX: number;
  flowZ: number;
  distFromCenter: number;
  halfWidth: number;
}

interface RiverSegmentEntry {
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  dirX: number;
  dirZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  waterHalfWidth: number;
  bankHalfWidth: number;
  innerHalfWidth: number;
  bedDepth: number;
}

const RIVER_GRID_CELL = 44;
const riverSegGrid = new Map<number, RiverSegmentEntry[]>();
const ALL_WATERWAY_SEGS: RiverSegmentEntry[] = [];
let riverMinX = Infinity;
let riverMaxX = -Infinity;
let riverMinZ = Infinity;
let riverMaxZ = -Infinity;

function riverCellKey(cx: number, cz: number): number {
  return ((cx + 2048) << 12) ^ (cz + 2048);
}

for (let wi = 0; wi < REAL_WATERWAYS.length; wi++) {
  const [rawWidth, name, flat] = REAL_WATERWAYS[wi];
  if (flat.length < 4) continue;
  const isMedellin = name.toLowerCase().includes('medellín');

  const pts: Array<[number, number]> = [];
  for (let i = 0; i < flat.length; i += 2) {
    pts.push([flat[i], flat[i + 1]]);
  }
  if (isMedellin && pts.length >= 2 && pts[0][1] < pts[pts.length - 1][1]) {
    pts.reverse();
  }

  const waterHalfWidth = isMedellin
    ? MEDELLIN_RIVER_WATER_HALF_WIDTH
    : Math.max(2.35, rawWidth * 0.54);
  const bankHalfWidth = isMedellin
    ? MEDELLIN_RIVER_BANK_HALF_WIDTH
    : waterHalfWidth + 1.65;
  const innerHalfWidth = isMedellin ? 4.6 : waterHalfWidth * 0.56;
  const bedDepth = isMedellin ? MEDELLIN_RIVER_BED_DEPTH : QUEBRADA_BED_DEPTH;

  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const vx = bx - ax;
    const vz = bz - az;
    const lenSq = vx * vx + vz * vz;
    if (lenSq < 0.04) continue;
    const len = Math.sqrt(lenSq);
    const pad = bankHalfWidth + 4;
    const seg: RiverSegmentEntry = {
      ax,
      az,
      vx,
      vz,
      invLenSq: 1 / lenSq,
      dirX: vx / len,
      dirZ: vz / len,
      minX: Math.min(ax, bx) - pad,
      maxX: Math.max(ax, bx) + pad,
      minZ: Math.min(az, bz) - pad,
      maxZ: Math.max(az, bz) + pad,
      waterHalfWidth,
      bankHalfWidth,
      innerHalfWidth,
      bedDepth,
    };
    ALL_WATERWAY_SEGS.push(seg);
    if (seg.minX < riverMinX) riverMinX = seg.minX;
    if (seg.maxX > riverMaxX) riverMaxX = seg.maxX;
    if (seg.minZ < riverMinZ) riverMinZ = seg.minZ;
    if (seg.maxZ > riverMaxZ) riverMaxZ = seg.maxZ;

    const c0x = Math.floor(seg.minX / RIVER_GRID_CELL);
    const c1x = Math.floor(seg.maxX / RIVER_GRID_CELL);
    const c0z = Math.floor(seg.minZ / RIVER_GRID_CELL);
    const c1z = Math.floor(seg.maxZ / RIVER_GRID_CELL);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const k = riverCellKey(cx, cz);
        let b = riverSegGrid.get(k);
        if (!b) {
          b = [];
          riverSegGrid.set(k, b);
        }
        b.push(seg);
      }
    }
  }
}

export function createWaterSample(): WaterSample {
  return {
    inWater: false,
    inChannel: false,
    depth: 0,
    waterSurfaceY: 0,
    bedY: 0,
    flowX: 0,
    flowZ: -1,
    distFromCenter: Infinity,
    halfWidth: MEDELLIN_RIVER_WATER_HALF_WIDTH,
  };
}

const _channelProbe = {
  inChannel: false,
  bedDepth: 0,
  distFromCenter: Infinity,
  flowX: 0,
  flowZ: -1,
  waterHalfWidth: MEDELLIN_RIVER_WATER_HALF_WIDTH,
};

function probeRiverChannelInPlace(x: number, z: number): void {
  _channelProbe.inChannel = false;
  _channelProbe.bedDepth = 0;
  _channelProbe.distFromCenter = Infinity;
  _channelProbe.flowX = 0;
  _channelProbe.flowZ = -1;
  _channelProbe.waterHalfWidth = MEDELLIN_RIVER_WATER_HALF_WIDTH;

  if (x < riverMinX || x > riverMaxX || z < riverMinZ || z > riverMaxZ) return;
  const cx = Math.floor(x / RIVER_GRID_CELL);
  const cz = Math.floor(z / RIVER_GRID_CELL);
  const bucket = riverSegGrid.get(riverCellKey(cx, cz));
  if (!bucket) return;

  let bestBedDepth = -1;
  let bestNormDist = Infinity;
  let bestDist = Infinity;
  let bestFlowX = 0;
  let bestFlowZ = -1;
  let bestHalfWidth = MEDELLIN_RIVER_WATER_HALF_WIDTH;
  let found = false;

  for (let i = 0; i < bucket.length; i++) {
    const seg = bucket[i];
    if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
    const wx = x - seg.ax;
    const wz = z - seg.az;
    let t = (wx * seg.vx + wz * seg.vz) * seg.invLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = wx - t * seg.vx;
    const dz = wz - t * seg.vz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= seg.bankHalfWidth * seg.bankHalfWidth) continue;

    const dist = Math.sqrt(d2);
    let candDepth: number;
    if (dist <= seg.innerHalfWidth) {
      candDepth = seg.bedDepth;
    } else {
      const edgeT = (dist - seg.innerHalfWidth) / Math.max(0.01, seg.bankHalfWidth - seg.innerHalfWidth);
      const smooth = edgeT * edgeT * (3 - 2 * edgeT);
      candDepth = seg.bedDepth * (1 - smooth);
    }
    const normDist = dist / seg.bankHalfWidth;
    if (
      candDepth > bestBedDepth + 0.001 ||
      (Math.abs(candDepth - bestBedDepth) <= 0.001 && normDist < bestNormDist)
    ) {
      bestBedDepth = candDepth;
      bestNormDist = normDist;
      bestDist = dist;
      bestFlowX = seg.dirX;
      bestFlowZ = seg.dirZ;
      bestHalfWidth = seg.waterHalfWidth;
      found = true;
    }
  }

  if (!found) return;
  _channelProbe.inChannel = true;
  _channelProbe.bedDepth = bestBedDepth;
  _channelProbe.distFromCenter = bestDist;
  _channelProbe.flowX = bestFlowX;
  _channelProbe.flowZ = bestFlowZ;
  _channelProbe.waterHalfWidth = bestHalfWidth;
}

export function hasWaterwayNearTileXZ(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  marginM = 18
): boolean {
  const qMinX = minX - marginM;
  const qMaxX = maxX + marginM;
  const qMinZ = minZ - marginM;
  const qMaxZ = maxZ + marginM;
  for (let i = 0; i < ALL_WATERWAY_SEGS.length; i++) {
    const seg = ALL_WATERWAY_SEGS[i];
    if (seg.maxX >= qMinX && seg.minX <= qMaxX && seg.maxZ >= qMinZ && seg.minZ <= qMaxZ) {
      return true;
    }
  }
  return false;
}

export function riverChannelDepthAtXZ(x: number, z: number): number {
  probeRiverChannelInPlace(x, z);
  return _channelProbe.bedDepth;
}

/**
 * Terrain elevation for visual ground chunks, carving Río Medellín and all tributary quebrada
 * channels cleanly below water surface level (including under bridges).
 */
function caldasTerrainVisualHeightAtXZ(x: number, z: number): number {
  return caldasGroundHeightAtXZ(x, z) - riverChannelDepthAtXZ(x, z);
}

export function terrainVisualHeightAtXZ(x: number, z: number): number {
  const active = tryGetActiveMap();
  return active ? active.visualHeightAt(x, z) : caldasTerrainVisualHeightAtXZ(x, z);
}

export function riverCenterXAtZ(z: number): number {
  if (MAIN_RIVER_PTS.length >= 2) {
    let bestX = 240;
    let bestDz = Infinity;
    for (let i = 0; i < MAIN_RIVER_PTS.length; i++) {
      const dz = Math.abs(MAIN_RIVER_PTS[i][1] - z);
      if (dz < bestDz) {
        bestDz = dz;
        bestX = MAIN_RIVER_PTS[i][0];
      }
    }
    return bestX;
  }
  return 240 + Math.sin(z * 0.0075) * 24;
}

// =============================================================================
// 1:1 REAL CALDAS ROAD GRAPH (Built directly from 353 real Caldas road ways)
// =============================================================================
interface InternalNode {
  id: string;
  x: number;
  z: number;
  lat: number;
  lng: number;
  neighbors: string[];
  drivableNeighbors: string[];
  roadName: string;
  isMain: boolean;
}

const allNodeLookup = new Map<string, InternalNode>();
const edgeDedup = new Set<string>();
export const CALDAS_ROAD_SEGMENTS: RoadSegment[] = [];

function quantizeKey(x: number, z: number): string {
  const qx = Math.round(x * 2);
  const qz = Math.round(z * 2);
  return `n_${qx}_${qz}`;
}

function getOrCreateNode(x: number, z: number, roadName: string, isMain: boolean): InternalNode {
  const id = quantizeKey(x, z);
  let node = allNodeLookup.get(id);
  if (!node) {
    const ll = metersXZToLatLng(x, z);
    node = {
      id,
      x,
      z,
      lat: ll.lat,
      lng: ll.lng,
      neighbors: [],
      drivableNeighbors: [],
      roadName: roadName || 'Vía Urbana',
      isMain,
    };
    allNodeLookup.set(id, node);
  } else {
    if (isMain) node.isMain = true;
    if (roadName && (node.roadName === 'Vía Urbana' || isMain)) {
      node.roadName = roadName;
    }
  }
  return node;
}

for (let wIdx = 0; wIdx < REAL_ROAD_WAYS.length; wIdx++) {
  const [roadClass, widthM, , rawName, flat] = REAL_ROAD_WAYS[wIdx];
  const isMain = roadClass <= 2;
  const isDrivable = roadClass <= 4;
  const roadName =
    rawName ||
    (roadClass === 0
      ? 'Autopista Conexión Pacífico 1'
      : roadClass === 5
        ? 'Sendero Peatonal'
        : 'Vía Urbana');

  for (let i = 0; i + 3 < flat.length; i += 2) {
    const ax = flat[i];
    const az = flat[i + 1];
    const bx = flat[i + 2];
    const bz = flat[i + 3];
    if (Math.hypot(bx - ax, bz - az) < 0.4) continue;

    const aNode = getOrCreateNode(ax, az, roadName, isMain);
    const bNode = getOrCreateNode(bx, bz, roadName, isMain);
    if (aNode.id === bNode.id) continue;

    const pairKey = aNode.id < bNode.id ? `${aNode.id}__${bNode.id}` : `${bNode.id}__${aNode.id}`;
    if (edgeDedup.has(pairKey)) continue;
    edgeDedup.add(pairKey);

    if (!aNode.neighbors.includes(bNode.id)) aNode.neighbors.push(bNode.id);
    if (!bNode.neighbors.includes(aNode.id)) bNode.neighbors.push(aNode.id);
    if (isDrivable) {
      if (!aNode.drivableNeighbors.includes(bNode.id)) aNode.drivableNeighbors.push(bNode.id);
      if (!bNode.drivableNeighbors.includes(aNode.id)) bNode.drivableNeighbors.push(aNode.id);
    }

    CALDAS_ROAD_SEGMENTS.push({
      id: pairKey,
      aId: aNode.id,
      bId: bNode.id,
      ax: aNode.x,
      az: aNode.z,
      bx: bNode.x,
      bz: bNode.z,
      widthM,
      roadClass,
      isMain,
      roadName,
    });
  }
}

// Compute the largest connected component of drivable road nodes (anchored at Parque Principal)
// so traffic AI, pedestrians, and Dijkstra GPS routing NEVER get trapped on isolated stubs!
const mainComponentSet = (() => {
  // Find drivable node closest to Calle 129 Sur at Parque Principal (0, -35)
  let seedId: string | null = null;
  let bestD = Infinity;
  for (const n of allNodeLookup.values()) {
    if (n.drivableNeighbors.length === 0) continue;
    const d = Math.hypot(n.x - 0, n.z + 35);
    if (d < bestD) {
      bestD = d;
      seedId = n.id;
    }
  }
  const visited = new Set<string>();
  if (!seedId) return visited;
  const queue: string[] = [seedId];
  visited.add(seedId);
  for (let qi = 0; qi < queue.length; qi++) {
    const curr = allNodeLookup.get(queue[qi]);
    if (!curr) continue;
    for (const nb of curr.drivableNeighbors) {
      if (!visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }
  return visited;
})();

const nodeLookup = new Map<string, RoadNode>();
export const CALDAS_ROAD_NODES: RoadNode[] = [];

for (const id of mainComponentSet) {
  const n = allNodeLookup.get(id)!;
  const cleanNeighbors = n.drivableNeighbors.filter((nb) => mainComponentSet.has(nb));
  if (cleanNeighbors.length === 0) continue;
  const rn: RoadNode = {
    id: n.id,
    lat: n.lat,
    lng: n.lng,
    neighbors: cleanNeighbors,
    roadName: n.roadName,
    isMain: n.isMain,
  };
  nodeLookup.set(rn.id, rn);
  CALDAS_ROAD_NODES.push(rn);
}

function caldasGetRoadNodeById(id: string): RoadNode | undefined {
  return nodeLookup.get(id);
}

export function getRoadNodeById(id: string): RoadNode | undefined {
  const active = tryGetActiveMap();
  return active ? active.roads.getNodeById(id) : nodeLookup.get(id);
}

// Precomputed typed-array coordinates & adjacency for O(1) spatial lookup and fast A*
const ROAD_NODE_COUNT = CALDAS_ROAD_NODES.length;
const ROAD_NODE_X = new Float64Array(ROAD_NODE_COUNT);
const ROAD_NODE_Z = new Float64Array(ROAD_NODE_COUNT);
const ROAD_NODE_DEGREE = new Uint16Array(ROAD_NODE_COUNT);
const ROAD_NODE_INDEX = new Map<string, number>();

const ROAD_NODE_CELL_SIZE = 64;
const roadNodeGrid = new Map<number, number[]>();

function nodeCellHashKey(cx: number, cz: number): number {
  return ((cx + 2048) << 12) | ((cz + 2048) & 0xfff);
}

for (let i = 0; i < ROAD_NODE_COUNT; i++) {
  const node = CALDAS_ROAD_NODES[i];
  const nx = lngToX(node.lng);
  const nz = latToZ(node.lat);
  ROAD_NODE_X[i] = nx;
  ROAD_NODE_Z[i] = nz;
  ROAD_NODE_DEGREE[i] = node.neighbors.length;
  ROAD_NODE_INDEX.set(node.id, i);

  const cx = Math.floor(nx / ROAD_NODE_CELL_SIZE);
  const cz = Math.floor(nz / ROAD_NODE_CELL_SIZE);
  const key = nodeCellHashKey(cx, cz);
  let bucket = roadNodeGrid.get(key);
  if (!bucket) {
    bucket = [];
    roadNodeGrid.set(key, bucket);
  }
  bucket.push(i);
}

const ROAD_NODE_ADJ_IDX: Int32Array[] = new Array(ROAD_NODE_COUNT);
const ROAD_NODE_ADJ_DIST: Float64Array[] = new Array(ROAD_NODE_COUNT);

for (let i = 0; i < ROAD_NODE_COUNT; i++) {
  const nbs = CALDAS_ROAD_NODES[i].neighbors;
  const cx = ROAD_NODE_X[i];
  const cz = ROAD_NODE_Z[i];
  const validIdx: number[] = [];
  const validDist: number[] = [];
  for (let k = 0; k < nbs.length; k++) {
    const ni = ROAD_NODE_INDEX.get(nbs[k]);
    if (ni !== undefined) {
      validIdx.push(ni);
      validDist.push(Math.hypot(ROAD_NODE_X[ni] - cx, ROAD_NODE_Z[ni] - cz));
    }
  }
  ROAD_NODE_ADJ_IDX[i] = Int32Array.from(validIdx);
  ROAD_NODE_ADJ_DIST[i] = Float64Array.from(validDist);
}

function caldasFindNearestRoadNodeXZ(x: number, z: number, minDegree = 1): RoadNode {
  const baseCx = Math.floor(x / ROAD_NODE_CELL_SIZE);
  const baseCz = Math.floor(z / ROAD_NODE_CELL_SIZE);
  let bestIdx = -1;
  let bestDistSq = Infinity;

  // Expanding Chebyshev ring search on 64m grid; stops immediately once nearest possible point in next ring > bestDist
  for (let ring = 0; ring <= 6; ring++) {
    if (bestIdx !== -1 && ring > 0) {
      const minRingDist = (ring - 1) * ROAD_NODE_CELL_SIZE;
      if (minRingDist * minRingDist >= bestDistSq) break;
    }

    for (let dx = -ring; dx <= ring; dx++) {
      for (let dz = -ring; dz <= ring; dz++) {
        if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
        const bucket = roadNodeGrid.get(nodeCellHashKey(baseCx + dx, baseCz + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          if (ROAD_NODE_DEGREE[idx] < minDegree) continue;
          const ddx = ROAD_NODE_X[idx] - x;
          const ddz = ROAD_NODE_Z[idx] - z;
          const dSq = ddx * ddx + ddz * ddz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = idx;
          }
        }
      }
    }
  }

  if (bestIdx !== -1) {
    return CALDAS_ROAD_NODES[bestIdx];
  }

  // Fallback global scan for queries far outside the urban road grid
  let best = CALDAS_ROAD_NODES[0];
  for (let i = 0; i < ROAD_NODE_COUNT; i++) {
    if (ROAD_NODE_DEGREE[i] < minDegree) continue;
    const ddx = ROAD_NODE_X[i] - x;
    const ddz = ROAD_NODE_Z[i] - z;
    const dSq = ddx * ddx + ddz * ddz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = CALDAS_ROAD_NODES[i];
    }
  }
  return best;
}

function queryCaldasRoadNodesNear(x: number, z: number, r: number, out: RoadNode[]): RoadNode[] {
  out.length = 0;
  const minCx = Math.floor((x - r) / ROAD_NODE_CELL_SIZE);
  const maxCx = Math.floor((x + r) / ROAD_NODE_CELL_SIZE);
  const minCz = Math.floor((z - r) / ROAD_NODE_CELL_SIZE);
  const maxCz = Math.floor((z + r) / ROAD_NODE_CELL_SIZE);
  const rSq = r * r;
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const bucket = roadNodeGrid.get(nodeCellHashKey(cx, cz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        const dx = ROAD_NODE_X[idx] - x;
        const dz = ROAD_NODE_Z[idx] - z;
        if (dx * dx + dz * dz <= rSq) {
          out.push(CALDAS_ROAD_NODES[idx]);
        }
      }
    }
  }
  return out;
}

export function findNearestRoadNodeXZ(x: number, z: number, minDegree = 1): RoadNode {
  const active = tryGetActiveMap();
  return active ? active.roads.nearestNode(x, z, minDegree) : caldasFindNearestRoadNodeXZ(x, z, minDegree);
}

export function findNearestRoadNode(pos: LatLng): RoadNode {
  return findNearestRoadNodeXZ(lngToX(pos.lng), latToZ(pos.lat), 1);
}

export function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq <= 0.0001) return wx * wx + wz * wz;
  const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq));
  const dx = px - (ax + t * vx);
  const dz = pz - (az + t * vz);
  return dx * dx + dz * dz;
}

// Fast spatial hash for road segments (used by getRoadNameAtXZ & isNearAnyRoadXZ)
const ROAD_CELL_SIZE = 48;
const roadSegGrid = new Map<number, RoadSegment[]>();

function cellHashKey(cx: number, cz: number): number {
  return ((cx + 2048) << 12) | ((cz + 2048) & 0xfff);
}

const roadSegIdxGrid = new Map<number, number[]>();
const roadSegStamps = new Uint32Array(CALDAS_ROAD_SEGMENTS.length);
let roadSegQueryStamp = 0;

for (let i = 0; i < CALDAS_ROAD_SEGMENTS.length; i++) {
  const seg = CALDAS_ROAD_SEGMENTS[i];
  const pad = seg.widthM * 0.5 + 12;
  const minCx = Math.floor((Math.min(seg.ax, seg.bx) - pad) / ROAD_CELL_SIZE);
  const maxCx = Math.floor((Math.max(seg.ax, seg.bx) + pad) / ROAD_CELL_SIZE);
  const minCz = Math.floor((Math.min(seg.az, seg.bz) - pad) / ROAD_CELL_SIZE);
  const maxCz = Math.floor((Math.max(seg.az, seg.bz) + pad) / ROAD_CELL_SIZE);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const k = cellHashKey(cx, cz);
      let b = roadSegGrid.get(k);
      let ib = roadSegIdxGrid.get(k);
      if (!b) {
        b = [];
        ib = [];
        roadSegGrid.set(k, b);
        roadSegIdxGrid.set(k, ib);
      }
      b.push(seg);
      ib!.push(i);
    }
  }
}

function queryCaldasRoadSegmentsNear(x: number, z: number, r: number, out: RoadSegment[]): RoadSegment[] {
  out.length = 0;
  const minCx = Math.floor((x - r) / ROAD_CELL_SIZE);
  const maxCx = Math.floor((x + r) / ROAD_CELL_SIZE);
  const minCz = Math.floor((z - r) / ROAD_CELL_SIZE);
  const maxCz = Math.floor((z + r) / ROAD_CELL_SIZE);

  if (minCx === maxCx && minCz === maxCz) {
    const b = roadSegGrid.get(cellHashKey(minCx, minCz));
    if (!b) return out;
    for (let i = 0; i < b.length; i++) out.push(b[i]);
    return out;
  }

  roadSegQueryStamp++;
  if (roadSegQueryStamp === 0xffffffff) {
    roadSegStamps.fill(0);
    roadSegQueryStamp = 1;
  }
  const stamp = roadSegQueryStamp;

  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const ib = roadSegIdxGrid.get(cellHashKey(cx, cz));
      if (!ib) continue;
      for (let i = 0; i < ib.length; i++) {
        const idx = ib[i];
        if (roadSegStamps[idx] !== stamp) {
          roadSegStamps[idx] = stamp;
          out.push(CALDAS_ROAD_SEGMENTS[idx]);
        }
      }
    }
  }
  return out;
}

/**
 * Returns the real nearest Caldas street name at world (x, z) for live HUD street readout.
 */
export function getRoadNameAtXZ(x: number, z: number): string {
  const cx = Math.floor(x / ROAD_CELL_SIZE);
  const cz = Math.floor(z / ROAD_CELL_SIZE);
  let bestNamedDistSq = 46 * 46;
  let bestNamed = '';
  let bestAnyDistSq = 38 * 38;
  let bestAny = '';

  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bucket = roadSegGrid.get(cellHashKey(cx + dx, cz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const seg = bucket[i];
        const d2 = pointToSegmentDistSq(x, z, seg.ax, seg.az, seg.bx, seg.bz);
        const isGeneric = seg.roadName === 'Vía Urbana' || seg.roadName === 'Sendero Peatonal';
        if (!isGeneric && d2 < bestNamedDistSq) {
          bestNamedDistSq = d2;
          bestNamed = seg.roadName;
        }
        if (d2 < bestAnyDistSq) {
          bestAnyDistSq = d2;
          bestAny = seg.roadName;
        }
      }
    }
  }
  return bestNamed || bestAny;
}

export function isNearAnyRoadXZ(x: number, z: number, marginM = 5.5): boolean {
  const cx = Math.floor(x / ROAD_CELL_SIZE);
  const cz = Math.floor(z / ROAD_CELL_SIZE);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bucket = roadSegGrid.get(cellHashKey(cx + dx, cz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const seg = bucket[i];
        const threshold = seg.widthM * 0.5 + marginM;
        if (pointToSegmentDistSq(x, z, seg.ax, seg.az, seg.bx, seg.bz) < threshold * threshold) {
          return true;
        }
      }
    }
  }
  return false;
}

const roadSegmentLookup = new Map<string, RoadSegment>();
for (let i = 0; i < CALDAS_ROAD_SEGMENTS.length; i++) {
  roadSegmentLookup.set(CALDAS_ROAD_SEGMENTS[i].id, CALDAS_ROAD_SEGMENTS[i]);
}

function caldasGetRoadSegmentBetween(aId: string, bId: string): RoadSegment | undefined {
  const key = aId < bId ? `${aId}__${bId}` : `${bId}__${aId}`;
  return roadSegmentLookup.get(key);
}

export function getRoadSegmentBetween(aId: string, bId: string): RoadSegment | undefined {
  const active = tryGetActiveMap();
  return active ? active.roads.getSegmentBetween(aId, bId) : caldasGetRoadSegmentBetween(aId, bId);
}

/**
 * Computes the right-hand lane centerline offset (in meters to the right of travel heading)
 * for a given road segment so vehicles spawn and drive cleanly in their right lane.
 */
export function getRightLaneOffsetForSegment(seg?: RoadSegment): number {
  if (seg && seg.roadClass === 5) return 0;
  const w = seg?.widthM ?? 7.6;
  return Math.min(2.35, Math.max(1.35, w * 0.24));
}

/**
 * Selects an appropriate vehicle kind for the street hierarchy:
 * - 0/1 (trunk/primary/secondary): full mix including buses/chivas, taxis, SUVs, sedans, police, motos
 * - 2/3 (tertiary/residential): urban mix of compact cars, taxis, motos, SUVs, occasional bus
 * - 4 (service/narrow): agile motos, compact hatchbacks, compact sedans, and taxis only (no oversized buses)
 */
export function pickVehicleKindForRoadClass(
  roadClass: number,
  randVal: number
): 'taxi' | 'zapatico' | 'wolverine' | 'memeo' | 'salanto' | 'suv' | 'police' | 'police_moto' | 'bus' | 'moto' {
  const r = Math.min(0.9999, Math.max(0, randVal));
  if (roadClass <= 1) {
    if (r < 0.11) return 'taxi';
    if (r < 0.21) return 'zapatico';
    if (r < 0.33) return 'wolverine';
    if (r < 0.45) return 'memeo';
    if (r < 0.56) return 'salanto';
    if (r < 0.66) return 'suv';
    if (r < 0.78) return 'bus';
    if (r < 0.89) return 'moto';
    if (r < 0.95) return 'police_moto';
    return 'police';
  }
  if (roadClass <= 3) {
    if (r < 0.13) return 'wolverine';
    if (r < 0.26) return 'memeo';
    if (r < 0.38) return 'salanto';
    if (r < 0.48) return 'taxi';
    if (r < 0.58) return 'zapatico';
    if (r < 0.71) return 'moto';
    if (r < 0.81) return 'suv';
    if (r < 0.89) return 'bus';
    if (r < 0.95) return 'police_moto';
    return 'police';
  }
  // Narrow service streets: agile motos, frequent police motos, compact hatchbacks (zapatico & salanto), compact sedans, and taxis
  if (r < 0.24) return 'moto';
  if (r < 0.32) return 'police_moto';
  if (r < 0.35) return 'police';
  if (r < 0.50) return 'zapatico';
  if (r < 0.65) return 'salanto';
  if (r < 0.78) return 'wolverine';
  if (r < 0.90) return 'memeo';
  return 'taxi';
}

/**
 * Returns true if (x, z) lies inside the open cobblestone Parque Principal Santander plaza
 * (safely inside the perimeter asphalt streets).
 */
export function isInsideParquePlazaXZ(x: number, z: number): boolean {
  return x >= -21.5 && x <= 21.5 && z >= -22.5 && z <= 22.5;
}

/**
 * Returns true if (x, z) is on drivable street asphalt (excluding pedestrian-only paths).
 */
export function isOnAsphaltRoadXZ(x: number, z: number, marginM = 0.25): boolean {
  const cx = Math.floor(x / ROAD_CELL_SIZE);
  const cz = Math.floor(z / ROAD_CELL_SIZE);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bucket = roadSegGrid.get(cellHashKey(cx + dx, cz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const seg = bucket[i];
        if (seg.roadClass === 5) continue;
        const threshold = seg.widthM * 0.5 + marginM;
        if (pointToSegmentDistSq(x, z, seg.ax, seg.az, seg.bx, seg.bz) < threshold * threshold) {
          return true;
        }
      }
    }
  }
  return false;
}

interface GreenAreaPoly {
  kind: number; // 0=plaza, 1=park, 2=pitch
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  pts: Array<[number, number]>;
}

const GREEN_AREA_POLYS: GreenAreaPoly[] = (() => {
  const out: GreenAreaPoly[] = [];
  for (let i = 0; i < REAL_GREEN_AREAS.length; i++) {
    const [kind, , flat] = REAL_GREEN_AREAS[i];
    if (flat.length < 6) continue;
    const pts: Array<[number, number]> = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let j = 0; j < flat.length; j += 2) {
      const px = flat[j];
      const pz = flat[j + 1];
      pts.push([px, pz]);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    out.push({ kind, minX, maxX, minZ, maxZ, pts });
  }
  return out;
})();

function pointInPolyXZ(x: number, z: number, pts: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// Tight 24m single-cell spatial hash for exact O(1) road/sidewalk surface & wheel height lookups
const SURFACE_CELL_SIZE = 24;
interface SurfaceRoadSegEntry {
  ax: number;
  az: number;
  vx: number;
  vz: number;
  invLenSq: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  roadClass: number;
  asphaltThreshSq: number;
  sidewalkThreshSq: number;
  pedThreshSq: number;
  halfW: number;
}
const surfaceRoadGrid = new Map<number, SurfaceRoadSegEntry[]>();
let dynamicSurfaceRoadGrid: Map<number, SurfaceRoadSegEntry[]> | null = null;

function insertSurfaceRoadSegment(
  grid: Map<number, SurfaceRoadSegEntry[]>,
  seg: RoadSegment,
  extraAsphaltPad = 0.02
): void {
  const halfW = seg.widthM * 0.5;
  const asphaltR = halfW + extraAsphaltPad;
  const maxPad = seg.roadClass === 5 ? halfW + 0.65 : Math.max(asphaltR + 0.25, halfW + 2.85);
  const vx = seg.bx - seg.ax;
  const vz = seg.bz - seg.az;
  const lenSq = vx * vx + vz * vz;
  const entry: SurfaceRoadSegEntry = {
    ax: seg.ax,
    az: seg.az,
    vx,
    vz,
    invLenSq: lenSq > 0.0001 ? 1 / lenSq : 0,
    minX: Math.min(seg.ax, seg.bx) - maxPad,
    maxX: Math.max(seg.ax, seg.bx) + maxPad,
    minZ: Math.min(seg.az, seg.bz) - maxPad,
    maxZ: Math.max(seg.az, seg.bz) + maxPad,
    roadClass: seg.roadClass,
    asphaltThreshSq: asphaltR * asphaltR,
    sidewalkThreshSq: (halfW + 2.62) * (halfW + 2.62),
    pedThreshSq: (halfW + 0.42) * (halfW + 0.42),
    halfW,
  };

  const minCx = Math.floor(entry.minX / SURFACE_CELL_SIZE);
  const maxCx = Math.floor(entry.maxX / SURFACE_CELL_SIZE);
  const minCz = Math.floor(entry.minZ / SURFACE_CELL_SIZE);
  const maxCz = Math.floor(entry.maxZ / SURFACE_CELL_SIZE);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const k = cellHashKey(cx, cz);
      let b = grid.get(k);
      if (!b) {
        b = [];
        grid.set(k, b);
      }
      b.push(entry);
    }
  }
}

for (let i = 0; i < CALDAS_ROAD_SEGMENTS.length; i++) {
  insertSurfaceRoadSegment(surfaceRoadGrid, CALDAS_ROAD_SEGMENTS[i], 0.02);
}

/**
 * Registers streamed road segments (e.g. Valle de Aburrá near tiles) as the active
 * physical surface classification grid so asphalt roads stop misclassifying as offroad
 * for controller vibration, grip physics, and puddles. Pass null to restore Caldas clásico.
 */
export function setDynamicSurfaceRoadSegments(
  segments: ReadonlyArray<RoadSegment> | null
): void {
  if (!segments) {
    dynamicSurfaceRoadGrid = null;
    return;
  }
  const nextGrid = new Map<number, SurfaceRoadSegEntry[]>();
  for (let i = 0; i < segments.length; i++) {
    insertSurfaceRoadSegment(nextGrid, segments[i], 0.35);
  }
  dynamicSurfaceRoadGrid = nextGrid;
}

const GREEN_CELL_SIZE = 48;
const greenAreaGrid = new Map<number, GreenAreaPoly[]>();
for (let i = 0; i < GREEN_AREA_POLYS.length; i++) {
  const area = GREEN_AREA_POLYS[i];
  const minCx = Math.floor(area.minX / GREEN_CELL_SIZE);
  const maxCx = Math.floor(area.maxX / GREEN_CELL_SIZE);
  const minCz = Math.floor(area.minZ / GREEN_CELL_SIZE);
  const maxCz = Math.floor(area.maxZ / GREEN_CELL_SIZE);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const k = cellHashKey(cx, cz);
      let b = greenAreaGrid.get(k);
      if (!b) {
        b = [];
        greenAreaGrid.set(k, b);
      }
      b.push(area);
    }
  }
}

/**
 * Classifies the physical ground/road surface under world coordinates (x, z)
 * using O(1) single-cell spatial hash lookups (zero allocations).
 */
export function getSurfaceAtXZ(x: number, z: number, refY?: number): DrivingSurface {
  if (dynamicSurfaceProvider) {
    if (dynamicSurfaceProvider.sampleSurfaceInPlace(x, z, refY, _dynSurfScratch)) {
      if (_dynSurfScratch.kind === 0 || _dynSurfScratch.kind === 2) {
        if (_dynSurfScratch.roadClass <= 1) return 'asphalt_smooth';
        if (_dynSurfScratch.roadClass <= 3) return 'asphalt_urban';
        return 'asphalt_rough';
      }
      if (_dynSurfScratch.kind === 1) return 'cobblestone';
    }
  }
  const activeGrid = dynamicSurfaceRoadGrid ?? surfaceRoadGrid;
  const cx = Math.floor(x / SURFACE_CELL_SIZE);
  const cz = Math.floor(z / SURFACE_CELL_SIZE);
  let bestRoadClass = 99;
  let onSidewalk = false;

  const bucket = activeGrid.get(cellHashKey(cx, cz));
  if (bucket) {
    for (let i = 0; i < bucket.length; i++) {
      const seg = bucket[i];
      if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
      const wx = x - seg.ax;
      const wz = z - seg.az;
      let d2: number;
      if (seg.invLenSq === 0) {
        d2 = wx * wx + wz * wz;
      } else {
        let t = (wx * seg.vx + wz * seg.vz) * seg.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = wx - t * seg.vx;
        const dz = wz - t * seg.vz;
        d2 = dx * dx + dz * dz;
      }

      if (seg.roadClass === 5) {
        if (d2 <= seg.pedThreshSq) {
          onSidewalk = true;
        }
        continue;
      }
      if (d2 <= seg.asphaltThreshSq) {
        if (seg.roadClass < bestRoadClass) {
          bestRoadClass = seg.roadClass;
        }
      } else if (d2 <= seg.sidewalkThreshSq) {
        onSidewalk = true;
      }
    }
  }

  if (bestRoadClass <= 1) return 'asphalt_smooth';
  if (bestRoadClass <= 3) return 'asphalt_urban';
  if (bestRoadClass <= 4) return 'asphalt_rough';

  let inPark = false;
  if (!dynamicSurfaceRoadGrid) {
    const gBucket = greenAreaGrid.get(
      cellHashKey(Math.floor(x / GREEN_CELL_SIZE), Math.floor(z / GREEN_CELL_SIZE))
    );
    if (gBucket) {
      for (let i = 0; i < gBucket.length; i++) {
        const area = gBucket[i];
        if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) continue;
        if (pointInPolyXZ(x, z, area.pts)) {
          if (area.kind === 0) return 'cobblestone';
          inPark = true;
        }
      }
    }
  }

  if (onSidewalk) return 'cobblestone';
  if (inPark) return 'grass';
  return 'offroad';
}

export const SURFACE_SIDEWALK_HEIGHT = 0.17;
export const SURFACE_PARK_HEIGHT = 0.085;

/**
 * Exact visual & physical asphalt elevation offset (m) above terrain baseY by OSM roadClass.
 */
export function asphaltYOffsetForRoadClass(roadClass: number): number {
  if (roadClass === 0) return 0.114;
  if (roadClass <= 2) return 0.110;
  return 0.106;
}

/**
 * Returns true if world (x, z) lies inside any drivable road asphalt carriageway
 * (roadClass <= 4), optionally inset/outset by `edgePad` meters.
 */
export function isPointOnDrivableAsphaltXZ(x: number, z: number, edgePad = -0.18): boolean {
  const activeGrid = dynamicSurfaceRoadGrid ?? surfaceRoadGrid;
  const cx = Math.floor(x / SURFACE_CELL_SIZE);
  const cz = Math.floor(z / SURFACE_CELL_SIZE);
  const bucket = activeGrid.get(cellHashKey(cx, cz));
  if (!bucket) return false;
  for (let i = 0; i < bucket.length; i++) {
    const seg = bucket[i];
    if (seg.roadClass === 5) continue;
    const effHalf = seg.halfW + edgePad;
    if (effHalf <= 0) continue;
    if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
    const wx = x - seg.ax;
    const wz = z - seg.az;
    let d2: number;
    if (seg.invLenSq === 0) {
      d2 = wx * wx + wz * wz;
    } else {
      let t = (wx * seg.vx + wz * seg.vz) * seg.invLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = wx - t * seg.vx;
      const dz = wz - t * seg.vz;
      d2 = dx * dx + dz * dz;
    }
    if (d2 <= effHalf * effHalf) return true;
  }
  return false;
}

const _roadProbe = { bestRoadClass: 99, onSidewalk: false };

function probeRoadOrSidewalkInPlace(x: number, z: number): void {
  const activeGrid = dynamicSurfaceRoadGrid ?? surfaceRoadGrid;
  const cx = Math.floor(x / SURFACE_CELL_SIZE);
  const cz = Math.floor(z / SURFACE_CELL_SIZE);
  let bestRoadClass = 99;
  let onSidewalk = false;

  const bucket = activeGrid.get(cellHashKey(cx, cz));
  if (bucket) {
    for (let i = 0; i < bucket.length; i++) {
      const seg = bucket[i];
      if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
      const wx = x - seg.ax;
      const wz = z - seg.az;
      let d2: number;
      if (seg.invLenSq === 0) {
        d2 = wx * wx + wz * wz;
      } else {
        let t = (wx * seg.vx + wz * seg.vz) * seg.invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const dx = wx - t * seg.vx;
        const dz = wz - t * seg.vz;
        d2 = dx * dx + dz * dz;
      }

      if (seg.roadClass === 5) {
        if (d2 <= seg.pedThreshSq) onSidewalk = true;
        continue;
      }
      if (d2 <= seg.asphaltThreshSq) {
        if (seg.roadClass < bestRoadClass) {
          bestRoadClass = seg.roadClass;
        }
      } else if (!onSidewalk && d2 <= seg.sidewalkThreshSq) {
        onSidewalk = true;
      }
    }
  }

  _roadProbe.bestRoadClass = bestRoadClass;
  _roadProbe.onSidewalk = onSidewalk;
}

/**
 * Zero-allocation query for Río Medellín water presence, depth, surface/bed elevation,
 * and South->North river current vector at world (x, z). Bridges crossing the river
 * keep `inWater = false` so vehicles and pedestrians cross normally above the water.
 */
export function getWaterStateAtXZInPlace(
  x: number,
  z: number,
  out: WaterSample,
  refY?: number
): WaterSample {
  probeRiverChannelInPlace(x, z);
  const baseY = groundHeightAtXZ(x, z);
  const waterSurfaceY = baseY + MEDELLIN_RIVER_SURFACE_OFFSET;
  out.waterSurfaceY = waterSurfaceY;
  out.halfWidth = _channelProbe.inChannel ? _channelProbe.waterHalfWidth : MEDELLIN_RIVER_WATER_HALF_WIDTH;

  if (!_channelProbe.inChannel) {
    out.inWater = false;
    out.inChannel = false;
    out.depth = 0;
    out.bedY = baseY;
    out.flowX = 0;
    out.flowZ = -1;
    out.distFromCenter = Infinity;
    return out;
  }

  const bedY = baseY - _channelProbe.bedDepth;
  const rawDepth = waterSurfaceY > bedY ? waterSurfaceY - bedY : 0;
  probeRoadOrSidewalkInPlace(x, z);
  let onBridge = _roadProbe.bestRoadClass <= 4 || _roadProbe.onSidewalk;
  if (!onBridge && dynamicSurfaceProvider) {
    if (dynamicSurfaceProvider.sampleSurfaceInPlace(x, z, refY, _dynSurfScratch)) {
      if (_dynSurfScratch.isBridge || _dynSurfScratch.kind === 0 || _dynSurfScratch.kind === 2) {
        onBridge = true;
      }
    }
  }

  out.inChannel = true;
  out.inWater = !onBridge && rawDepth > 0.04;
  out.depth = out.inWater ? rawDepth : 0;
  out.bedY = bedY;
  out.flowX = _channelProbe.flowX;
  out.flowZ = _channelProbe.flowZ;
  out.distFromCenter = _channelProbe.distFromCenter;
  return out;
}

export function getWaterStateAtXZ(x: number, z: number, refY?: number): WaterSample {
  return getWaterStateAtXZInPlace(x, z, createWaterSample(), refY);
}

/**
 * Exact drivable/walkable surface elevation at world (x, z), matching the rendered 3D
 * road asphalt (+0.106..+0.114m), raised cobblestone sidewalks & plazas (+0.17m),
 * parks/pitches (+0.085m), carved Río Medellín riverbed beneath non-bridge spans,
 * and (when streaming Valle de Aburrá) exact conformed road/bridge/sidewalk/graded terrain triangles.
 */
export function surfaceHeightAtXZ(x: number, z: number, refY?: number): number {
  const rampRise = getRampRiseAtXZ(x, z);
  if (dynamicSurfaceProvider) {
    if (dynamicSurfaceProvider.sampleSurfaceInPlace(x, z, refY, _dynSurfScratch)) {
      let dynY = _dynSurfScratch.y;
      if (aburraCatedralFrame) {
        const catY = sampleCatedralWalkableSurfaceY(aburraCatedralFrame, x, z, false);
        if (catY !== null && catY > dynY) dynY = catY;
      }
      if (aburraParquePrincipalFrame) {
        const parqueY = sampleParquePrincipalWalkableSurfaceY(aburraParquePrincipalFrame, x, z);
        if (parqueY !== null && parqueY > dynY) dynY = parqueY;
      }
      if (rampRise > 0) {
        const rampY = groundHeightAtXZ(x, z) + rampRise;
        return rampY > dynY ? rampY : dynY;
      }
      return dynY;
    }
  }
  const baseY = groundHeightAtXZ(x, z);
  const rampY = rampRise > 0 ? baseY + rampRise : -Infinity;
  probeRoadOrSidewalkInPlace(x, z);

  let surfY = baseY;
  if (_roadProbe.bestRoadClass <= 4) {
    surfY = baseY + asphaltYOffsetForRoadClass(_roadProbe.bestRoadClass);
  } else if (_roadProbe.onSidewalk) {
    surfY = baseY + SURFACE_SIDEWALK_HEIGHT;
  } else if (!dynamicSurfaceRoadGrid) {
    probeRiverChannelInPlace(x, z);
    if (_channelProbe.inChannel && _channelProbe.bedDepth > 0.01) {
      surfY = baseY - _channelProbe.bedDepth;
    } else {
      let inPark = false;
      const gBucket = greenAreaGrid.get(
        cellHashKey(Math.floor(x / GREEN_CELL_SIZE), Math.floor(z / GREEN_CELL_SIZE))
      );
      if (gBucket) {
        for (let i = 0; i < gBucket.length; i++) {
          const area = gBucket[i];
          if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) continue;
          if (pointInPolyXZ(x, z, area.pts)) {
            if (area.kind === 0) {
              surfY = baseY + SURFACE_SIDEWALK_HEIGHT;
              inPark = false;
              break;
            }
            inPark = true;
          }
        }
      }
      if (inPark && surfY === baseY) surfY = baseY + SURFACE_PARK_HEIGHT;
    }
  }

  if (!dynamicSurfaceProvider && CALDAS_CATEDRAL_LAYOUT_FRAME) {
    const catY = sampleCatedralWalkableSurfaceY(CALDAS_CATEDRAL_LAYOUT_FRAME, x, z, true);
    if (catY !== null && catY > surfY) surfY = catY;
  }

  return rampY > surfY ? rampY : surfY;
}

export interface NearestRoadSegmentHit {
  seg: RoadSegment;
  projX: number;
  projZ: number;
  dirX: number;
  dirZ: number;
  normX: number;
  normZ: number;
  dist: number;
  signedSide: 1 | -1;
}

/**
 * Finds the nearest drivable road segment to world (x, z) using the spatial road grid.
 */
export function findNearestDrivableSegmentXZ(x: number, z: number): NearestRoadSegmentHit | null {
  const cx = Math.floor(x / ROAD_CELL_SIZE);
  const cz = Math.floor(z / ROAD_CELL_SIZE);
  let bestSeg: RoadSegment | null = null;
  let bestDistSq = Infinity;
  let bestT = 0;

  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const bucket = roadSegGrid.get(cellHashKey(cx + dx, cz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const seg = bucket[i];
        if (seg.roadClass === 5) continue;
        const vx = seg.bx - seg.ax;
        const vz = seg.bz - seg.az;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 0.2) continue;
        const t = Math.max(0, Math.min(1, ((x - seg.ax) * vx + (z - seg.az) * vz) / lenSq));
        const px = seg.ax + t * vx;
        const pz = seg.az + t * vz;
        const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestSeg = seg;
          bestT = t;
        }
      }
    }
  }

  if (!bestSeg) {
    for (let i = 0; i < CALDAS_ROAD_SEGMENTS.length; i++) {
      const seg = CALDAS_ROAD_SEGMENTS[i];
      if (seg.roadClass === 5) continue;
      const vx = seg.bx - seg.ax;
      const vz = seg.bz - seg.az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 0.2) continue;
      const t = Math.max(0, Math.min(1, ((x - seg.ax) * vx + (z - seg.az) * vz) / lenSq));
      const px = seg.ax + t * vx;
      const pz = seg.az + t * vz;
      const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestSeg = seg;
        bestT = t;
      }
    }
  }

  if (!bestSeg) return null;
  const vx = bestSeg.bx - bestSeg.ax;
  const vz = bestSeg.bz - bestSeg.az;
  const len = Math.hypot(vx, vz) || 1;
  const dirX = vx / len;
  const dirZ = vz / len;
  const normX = -dirZ;
  const normZ = dirX;
  const projX = bestSeg.ax + bestT * vx;
  const projZ = bestSeg.az + bestT * vz;
  const signedDist = (x - projX) * normX + (z - projZ) * normZ;
  return {
    seg: bestSeg,
    projX,
    projZ,
    dirX,
    dirZ,
    normX,
    normZ,
    dist: Math.sqrt(bestDistSq),
    signedSide: signedDist >= 0 ? 1 : -1,
  };
}

export interface SegmentSidewalkResult {
  x: number;
  z: number;
  heading: number;
  side: 1 | -1;
  seg: RoadSegment | null;
  onSidewalk: boolean;
}

/**
 * Finds a clean cobblestone sidewalk point directly alongside a specific road segment,
 * guaranteeing it is off drivable asphalt and outside building/landmark colliders.
 */
export function findBestSidewalkPointForSegmentXZ(
  seg: RoadSegment,
  baseX: number,
  baseZ: number,
  preferredSide: 1 | -1 = 1
): SegmentSidewalkResult {
  const vx = seg.bx - seg.ax;
  const vz = seg.bz - seg.az;
  const lenSq = vx * vx + vz * vz;
  const len = Math.sqrt(lenSq) || 1;
  const dirX = vx / len;
  const dirZ = vz / len;
  const normX = -dirZ;
  const normZ = dirX;
  const heading = Math.atan2(dirZ, dirX);
  const baseT =
    lenSq > 0.2 ? Math.max(0.08, Math.min(0.92, ((baseX - seg.ax) * vx + (baseZ - seg.az) * vz) / lenSq)) : 0.5;
  const baseOffset = seg.widthM * 0.5 + 1.38;
  const oppSide: 1 | -1 = preferredSide === 1 ? -1 : 1;
  const alongShifts = [0, 2.4, -2.4];
  const offsets = [baseOffset, baseOffset + 0.65, Math.max(seg.widthM * 0.5 + 0.85, baseOffset - 0.35)];
  const sides: Array<1 | -1> = [preferredSide, oppSide];

  for (let a = 0; a < alongShifts.length; a++) {
    const rawS = baseT * len + alongShifts[a];
    const clampedS = Math.max(Math.min(len * 0.88, len - 1.2), Math.min(len * 0.12, 1.2), rawS);
    const s = Math.max(0, Math.min(len, clampedS));
    const ax = seg.ax + dirX * s;
    const az = seg.az + dirZ * s;
    for (let o = 0; o < offsets.length; o++) {
      const off = offsets[o];
      for (let sd = 0; sd < sides.length; sd++) {
        const side = sides[sd];
        const cx = ax + normX * off * side;
        const cz = az + normZ * off * side;
        if (!isOnAsphaltRoadXZ(cx, cz, 0.32) && !isPointInsideStaticColliderXZ(cx, cz, 0.52)) {
          return { x: cx, z: cz, heading, side, seg, onSidewalk: true };
        }
      }
    }
  }

  return {
    x: seg.ax + dirX * (baseT * len) + normX * baseOffset * preferredSide,
    z: seg.az + dirZ * (baseT * len) + normZ * baseOffset * preferredSide,
    heading,
    side: preferredSide,
    seg,
    onSidewalk: false,
  };
}

/**
 * Projects any (x, z) point onto the cobblestone sidewalk of the nearest street
 * strictly within local reach (no segment-midpoint teleporting) and outside static colliders.
 */
export function projectToSidewalkXZ(
  x: number,
  z: number,
  preferredSide: 1 | -1 = 1
): SegmentSidewalkResult {
  const hit = findNearestDrivableSegmentXZ(x, z);
  if (!hit) {
    const clean = !isOnAsphaltRoadXZ(x, z, 0.1) && !isPointInsideStaticColliderXZ(x, z, 0.52);
    return { x, z, heading: 0, side: preferredSide, seg: null, onSidewalk: clean };
  }
  const baseOffset = hit.seg.widthM * 0.5 + 1.38;
  const heading = Math.atan2(hit.dirZ, hit.dirX);
  const oppSide: 1 | -1 = preferredSide === 1 ? -1 : 1;

  const anchors: Array<[number, number]> = [
    [hit.projX, hit.projZ],
    [hit.projX + hit.dirX * 2.2, hit.projZ + hit.dirZ * 2.2],
    [hit.projX - hit.dirX * 2.2, hit.projZ - hit.dirZ * 2.2],
  ];
  const offsets = [baseOffset, baseOffset + 0.65, Math.max(hit.seg.widthM * 0.5 + 0.85, baseOffset - 0.35)];
  const sides: Array<1 | -1> = [preferredSide, oppSide];

  for (let a = 0; a < anchors.length; a++) {
    const [ax, az] = anchors[a];
    for (let o = 0; o < offsets.length; o++) {
      const off = offsets[o];
      for (let s = 0; s < sides.length; s++) {
        const side = sides[s];
        const cx = ax + hit.normX * off * side;
        const cz = az + hit.normZ * off * side;
        if (!isOnAsphaltRoadXZ(cx, cz, 0.32) && !isPointInsideStaticColliderXZ(cx, cz, 0.52)) {
          return { x: cx, z: cz, heading, side, seg: hit.seg, onSidewalk: true };
        }
      }
    }
  }

  return {
    x: hit.projX + hit.normX * baseOffset * preferredSide,
    z: hit.projZ + hit.normZ * baseOffset * preferredSide,
    heading,
    side: preferredSide,
    seg: hit.seg,
    onSidewalk: false,
  };
}

// Reusable zero-GC typed-array buffers & binary min-heap for O(E log V) A* pathfinding
const _astarG = new Float64Array(ROAD_NODE_COUNT);
const _astarPrev = new Int32Array(ROAD_NODE_COUNT);
const _astarSeenStamp = new Uint32Array(ROAD_NODE_COUNT);
const _astarClosedStamp = new Uint32Array(ROAD_NODE_COUNT);
let _astarHeapNode = new Int32Array(Math.max(256, ROAD_NODE_COUNT * 2));
let _astarHeapF = new Float64Array(Math.max(256, ROAD_NODE_COUNT * 2));
let _astarStamp = 0;

function nextAstarStamp(): number {
  _astarStamp++;
  if (_astarStamp === 0xffffffff) {
    _astarSeenStamp.fill(0);
    _astarClosedStamp.fill(0);
    _astarStamp = 1;
  }
  return _astarStamp;
}

function heapPush(size: number, nodeIdx: number, fVal: number): number {
  if (size >= _astarHeapNode.length) {
    const nextCap = _astarHeapNode.length * 2;
    const nextN = new Int32Array(nextCap);
    const nextF = new Float64Array(nextCap);
    nextN.set(_astarHeapNode);
    nextF.set(_astarHeapF);
    _astarHeapNode = nextN;
    _astarHeapF = nextF;
  }
  let pos = size;
  while (pos > 0) {
    const parent = (pos - 1) >> 1;
    if (_astarHeapF[parent] <= fVal) break;
    _astarHeapNode[pos] = _astarHeapNode[parent];
    _astarHeapF[pos] = _astarHeapF[parent];
    pos = parent;
  }
  _astarHeapNode[pos] = nodeIdx;
  _astarHeapF[pos] = fVal;
  return size + 1;
}

function heapPop(size: number): number {
  const top = _astarHeapNode[0];
  const last = size - 1;
  if (last > 0) {
    const lastNode = _astarHeapNode[last];
    const lastF = _astarHeapF[last];
    let pos = 0;
    const half = last >> 1;
    while (pos < half) {
      let child = (pos << 1) + 1;
      const right = child + 1;
      if (right < last && _astarHeapF[right] < _astarHeapF[child]) {
        child = right;
      }
      if (lastF <= _astarHeapF[child]) break;
      _astarHeapNode[pos] = _astarHeapNode[child];
      _astarHeapF[pos] = _astarHeapF[child];
      pos = child;
    }
    _astarHeapNode[pos] = lastNode;
    _astarHeapF[pos] = lastF;
  }
  return top;
}

/**
 * Fast O(E log V) binary-heap A* shortest road path over the real 1:1 connected Caldas street graph.
 */
function caldasFindShortestRoadPath(origin: LatLng, dest: LatLng): LatLng[] {
  const startNode = caldasFindNearestRoadNodeXZ(lngToX(origin.lng), latToZ(origin.lat), 1);
  const endNode = caldasFindNearestRoadNodeXZ(lngToX(dest.lng), latToZ(dest.lat), 1);
  if (!startNode || !endNode || startNode.id === endNode.id) {
    return [origin, dest];
  }

  const startIdx = ROAD_NODE_INDEX.get(startNode.id);
  const endIdx = ROAD_NODE_INDEX.get(endNode.id);
  if (startIdx === undefined || endIdx === undefined) {
    return [origin, dest];
  }

  const stamp = nextAstarStamp();
  const endX = ROAD_NODE_X[endIdx];
  const endZ = ROAD_NODE_Z[endIdx];

  _astarSeenStamp[startIdx] = stamp;
  _astarG[startIdx] = 0;
  _astarPrev[startIdx] = -1;

  let heapSize = heapPush(
    0,
    startIdx,
    Math.hypot(ROAD_NODE_X[startIdx] - endX, ROAD_NODE_Z[startIdx] - endZ)
  );

  while (heapSize > 0) {
    const currIdx = heapPop(heapSize);
    heapSize--;
    if (_astarClosedStamp[currIdx] === stamp) continue;
    if (currIdx === endIdx) break;
    _astarClosedStamp[currIdx] = stamp;

    const currG = _astarG[currIdx];
    const adj: Int32Array = ROAD_NODE_ADJ_IDX[currIdx];
    const adjDist: Float64Array = ROAD_NODE_ADJ_DIST[currIdx];

    for (let i = 0; i < adj.length; i++) {
      const nIdx = adj[i];
      if (_astarClosedStamp[nIdx] === stamp) continue;
      const tentativeG = currG + adjDist[i];
      if (_astarSeenStamp[nIdx] !== stamp || tentativeG < _astarG[nIdx]) {
        _astarSeenStamp[nIdx] = stamp;
        _astarG[nIdx] = tentativeG;
        _astarPrev[nIdx] = currIdx;
        const h = Math.hypot(ROAD_NODE_X[nIdx] - endX, ROAD_NODE_Z[nIdx] - endZ);
        heapSize = heapPush(heapSize, nIdx, tentativeG + h);
      }
    }
  }

  const chain: LatLng[] = [];
  if (_astarSeenStamp[endIdx] === stamp) {
    let step = endIdx;
    while (step !== -1) {
      const n = CALDAS_ROAD_NODES[step];
      chain.push({ lat: n.lat, lng: n.lng });
      step = _astarPrev[step];
    }
    chain.reverse();
  }

  return [origin, ...chain, dest];
}

export function findShortestRoadPath(origin: LatLng, dest: LatLng): LatLng[] {
  const active = tryGetActiveMap();
  return active ? active.roads.shortestPath(origin, dest) : caldasFindShortestRoadPath(origin, dest);
}

/**
 * Computes a street-node route from origin to dest while penalizing edges/nodes already
 * claimed by other units so pursuing police spread across separate parallel roads.
 * Uses the zero-GC binary-heap A* engine.
 */
export function findPursuitRoadNodeChain(
  origin: LatLng,
  dest: LatLng,
  penalizedEdges?: ReadonlyMap<string, number>,
  penalizedNodes?: ReadonlyMap<string, number>,
  edgePenaltyM = 95,
  nodePenaltyM = 55
): RoadNode[] {
  const startNode = findNearestRoadNode(origin);
  const endNode = findNearestRoadNode(dest);
  if (!startNode || !endNode) return [];
  if (startNode.id === endNode.id) return [startNode];

  const startIdx = ROAD_NODE_INDEX.get(startNode.id);
  const endIdx = ROAD_NODE_INDEX.get(endNode.id);
  if (startIdx === undefined || endIdx === undefined) return [];

  const stamp = nextAstarStamp();
  const endX = ROAD_NODE_X[endIdx];
  const endZ = ROAD_NODE_Z[endIdx];
  const hasPenEdges = Boolean(penalizedEdges && penalizedEdges.size > 0);
  const hasPenNodes = Boolean(penalizedNodes && penalizedNodes.size > 0);

  _astarSeenStamp[startIdx] = stamp;
  _astarG[startIdx] = 0;
  _astarPrev[startIdx] = -1;

  let heapSize = heapPush(
    0,
    startIdx,
    Math.hypot(ROAD_NODE_X[startIdx] - endX, ROAD_NODE_Z[startIdx] - endZ)
  );

  while (heapSize > 0) {
    const currIdx = heapPop(heapSize);
    heapSize--;
    if (_astarClosedStamp[currIdx] === stamp) continue;
    if (currIdx === endIdx) break;
    _astarClosedStamp[currIdx] = stamp;

    const currG = _astarG[currIdx];
    const currId = hasPenEdges ? CALDAS_ROAD_NODES[currIdx].id : '';
    const adj: Int32Array = ROAD_NODE_ADJ_IDX[currIdx];
    const adjDist: Float64Array = ROAD_NODE_ADJ_DIST[currIdx];

    for (let i = 0; i < adj.length; i++) {
      const nIdx = adj[i];
      if (_astarClosedStamp[nIdx] === stamp) continue;

      let extraPenalty = 0;
      if (nIdx !== endIdx && (hasPenEdges || hasPenNodes)) {
        const nId = CALDAS_ROAD_NODES[nIdx].id;
        if (hasPenEdges) {
          const edgeKey = currId < nId ? `${currId}__${nId}` : `${nId}__${currId}`;
          extraPenalty += (penalizedEdges!.get(edgeKey) ?? 0) * edgePenaltyM;
        }
        if (hasPenNodes) {
          extraPenalty += (penalizedNodes!.get(nId) ?? 0) * nodePenaltyM;
        }
      }

      const tentativeG = currG + adjDist[i] + extraPenalty;
      if (_astarSeenStamp[nIdx] !== stamp || tentativeG < _astarG[nIdx]) {
        _astarSeenStamp[nIdx] = stamp;
        _astarG[nIdx] = tentativeG;
        _astarPrev[nIdx] = currIdx;
        const h = Math.hypot(ROAD_NODE_X[nIdx] - endX, ROAD_NODE_Z[nIdx] - endZ);
        heapSize = heapPush(heapSize, nIdx, tentativeG + h);
      }
    }
  }

  const chain: RoadNode[] = [];
  if (_astarSeenStamp[endIdx] === stamp) {
    let step = endIdx;
    while (step !== -1) {
      chain.push(CALDAS_ROAD_NODES[step]);
      step = _astarPrev[step];
    }
    chain.reverse();
  }
  return chain;
}

// =============================================================================
// 1:1 REAL CALDAS BUILDINGS (Exact polygons from REAL_BUILDING_POLYS)
// =============================================================================
const STYLE_CODES: BuildingStyle[] = [
  'brick',
  'colonial',
  'modern',
  'church',
  'industrial',
  'hospital',
];

const WALL_PALETTES: Record<BuildingStyle, string[]> = {
  colonial: ['#f4ede0', '#ede0ca', '#f6f1e7', '#e9d6b8', '#f0e4d2'],
  brick: ['#c36443', '#b35536', '#cc734f', '#9f4a30', '#bc5d3c'],
  modern: ['#d7dfe8', '#c7d2df', '#e3ddd4', '#cfd7df', '#dde3ea'],
  church: ['#f3ead9'],
  kiosk: ['#f8f4ec'],
  industrial: ['#cfd6df', '#cbd5e1', '#b8c4d0'],
  hospital: ['#eef3f8'],
};

const ROOF_PALETTES = ['#b44c31', '#9a3d27', '#c25738', '#7d3423', '#a8452c'];
const ACCENT_PALETTES = ['#1e3a5f', '#14532d', '#7c2d12', '#334155', '#854d0e', '#991b1b'];

function buildRealCaldasBuildings(): BuildingFootprint[] {
  const list: BuildingFootprint[] = [];

  for (let i = 0; i < REAL_BUILDING_POLYS.length; i++) {
    const [osmId, styleCode, floors, height, name, flat] = REAL_BUILDING_POLYS[i];
    const pts: Array<[number, number]> = [];
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    let sumX = 0,
      sumZ = 0;

    for (let j = 0; j < flat.length; j += 2) {
      const px = flat[j];
      const pz = flat[j + 1];
      pts.push([px, pz]);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
      sumX += px;
      sumZ += pz;
    }
    if (pts.length < 3) continue;

    const cx = sumX / pts.length;
    const cz = sumZ / pts.length;
    const width = Math.max(2, maxX - minX);
    const depth = Math.max(2, maxZ - minZ);

    // Dominant wall orientation from longest polygon edge
    let bestEdgeLenSq = 0;
    let rotY = 0;
    for (let j = 0; j < pts.length; j++) {
      const a = pts[j];
      const b = pts[(j + 1) % pts.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const lenSq = dx * dx + dz * dz;
      if (lenSq > bestEdgeLenSq) {
        bestEdgeLenSq = lenSq;
        rotY = Math.atan2(dz, dx);
      }
    }

    const style = STYLE_CODES[styleCode] ?? 'brick';
    const palette = WALL_PALETTES[style];
    const hash = Math.abs(osmId) % 997;

    const id =
      name.toLowerCase().includes('catedral')
        ? 'bldg-catedral'
        : name.toLowerCase().includes('concejo municipal')
          ? 'bldg-alcaldia'
          : name.toLowerCase().includes('comfama')
            ? 'bldg-comfama'
            : `bldg-${osmId}`;

    list.push({
      id,
      x: cx,
      z: cz,
      width,
      depth,
      height,
      floors,
      rotationY: rotY,
      style,
      wallColor: palette[hash % palette.length],
      roofColor:
        style === 'industrial' || style === 'modern'
          ? '#5b5652'
          : ROOF_PALETTES[hash % ROOF_PALETTES.length],
      accentColor: ACCENT_PALETTES[hash % ACCENT_PALETTES.length],
      name: name || undefined,
      polygon: pts,
    });
  }

  return list;
}

export const CALDAS_BUILDINGS: BuildingFootprint[] = buildRealCaldasBuildings();

/**
 * Cached cathedral layout frame for Caldas clásico (shared between walkable stairs/ramp/atrium
 * surfaceHeightAtXZ queries, static extra colliders, and seamless sidewalk promenade geometry).
 */
export const CALDAS_CATEDRAL_LAYOUT_FRAME: CatedralLayoutFrame | null = (() => {
  const cat = CALDAS_BUILDINGS.find((b) => b.id === 'bldg-catedral');
  if (!cat || !cat.polygon || cat.polygon.length < 4) return null;
  const axes = resolveCatedralAxesFromPts(cat.polygon);
  const streetBaseY = caldasGroundHeightAtXZ(axes.ox, axes.oz);
  const streetY = streetBaseY + CATEDRAL_SIDEWALK_ELEV_M;
  const floorY = streetY + CATEDRAL_ATRIUM_RISE_M;
  return {
    ...axes,
    floorY,
    streetY,
    buryY: streetBaseY - 6.8,
  };
})();

let aburraCatedralFrame: CatedralLayoutFrame | null = null;
export function setAburraCatedralLayoutFrame(frame: CatedralLayoutFrame | null): void {
  aburraCatedralFrame = frame;
}

let aburraParquePrincipalFrame: ParquePrincipalLayoutFrame | null = null;
export function setAburraParquePrincipalFrame(frame: ParquePrincipalLayoutFrame | null): void {
  aburraParquePrincipalFrame = frame;
}

/**
 * Real offline 1:1 Caldas POIs & landmarks built directly from REAL_CALDAS_POIS.
 */
export const CALDAS_OFFLINE_PLACES: CaldasPlace[] = REAL_CALDAS_POIS.map(
  ([name, x, z, category], idx) => {
    const ll = metersXZToLatLng(x, z);
    const street = getRoadNameAtXZ(x, z);
    return {
      id: `caldas-poi-${idx}`,
      name,
      lat: ll.lat,
      lng: ll.lng,
      address: street ? `${street} · ${getSectorName(ll.lat, ll.lng)}` : getSectorName(ll.lat, ll.lng),
      category,
    };
  }
);

/**
 * Exact Parque Principal Santander polygon vertices (from 10cm orthophoto).
 */
export const PARQUE_PRINCIPAL_POLY: ReadonlyArray<readonly [number, number]> = (() => {
  for (const [kind, name, flat] of REAL_GREEN_AREAS) {
    if (kind === 0 && name.toLowerCase().includes('parque principal')) {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
      return pts;
    }
  }
  return [
    [-25, -26],
    [25, -26],
    [26, 26],
    [-25, 26],
  ];
})();

// =============================================================================
// 1:1 EXACT POLYGON STATIC COLLIDERS (Zero invisible boxes, exact wall sliding)
// =============================================================================
function buildStaticColliders(): StaticCollider[] {
  const colliders: StaticCollider[] = [];

  for (let i = 0; i < CALDAS_BUILDINGS.length; i++) {
    const b = CALDAS_BUILDINGS[i];
    if (b.polygon && b.polygon.length >= 3) {
      let maxRSq = 1;
      for (let j = 0; j < b.polygon.length; j++) {
        const dx = b.polygon[j][0] - b.x;
        const dz = b.polygon[j][1] - b.z;
        const rSq = dx * dx + dz * dz;
        if (rSq > maxRSq) maxRSq = rSq;
      }
      colliders.push({
        kind: 'poly',
        id: b.id,
        x: b.x,
        z: b.z,
        radius: Math.sqrt(maxRSq) + 0.5,
        pts: b.polygon,
        height: b.height,
      });
    } else {
      colliders.push({
        kind: 'box',
        id: b.id,
        x: b.x,
        z: b.z,
        halfW: b.width * 0.5,
        halfD: b.depth * 0.5,
        height: b.height,
      });
    }
  }

  // Real Parque Principal Santander landmarks (Kiosco bandstand at exact (-1, 2), fountain, CALDAS monument)
  colliders.push(
    { kind: 'circle', id: 'prop-kiosco', x: CALDAS_KIOSCO_XZ.x, z: CALDAS_KIOSCO_XZ.z, radius: 5.2, height: 5.0 },
    { kind: 'circle', id: 'prop-fountain', x: 9.5, z: 12.5, radius: 2.7, height: 1.4 },
    { kind: 'box', id: 'prop-caldas-sign', x: 10.5, z: -21.5, halfW: 3.1, halfD: 0.9, height: 2.2 }
  );

  // Remodeled Catedral block colliders (Centro Comercial Caldas infill, ramp balustrade wall, atrium benches)
  if (CALDAS_CATEDRAL_LAYOUT_FRAME) {
    colliders.push(...buildCatedralExtraColliders(CALDAS_CATEDRAL_LAYOUT_FRAME, 'caldas'));
  }

  return colliders;
}

export const CALDAS_STATIC_COLLIDERS: StaticCollider[] = buildStaticColliders();

// Spatial hash grid (64m cells) for zero-GC building queries (used by NPC cover/fear systems)
const BUILDING_CELL_SIZE = 64;
const buildingIdxGrid = new Map<number, number[]>();
const buildingQueryStamps = new Uint32Array(CALDAS_BUILDINGS.length);
let buildingQueryStamp = 0;

for (let i = 0; i < CALDAS_BUILDINGS.length; i++) {
  const b = CALDAS_BUILDINGS[i];
  const rx = b.width * 0.5 + 2;
  const rz = b.depth * 0.5 + 2;
  const minCx = Math.floor((b.x - rx) / BUILDING_CELL_SIZE);
  const maxCx = Math.floor((b.x + rx) / BUILDING_CELL_SIZE);
  const minCz = Math.floor((b.z - rz) / BUILDING_CELL_SIZE);
  const maxCz = Math.floor((b.z + rz) / BUILDING_CELL_SIZE);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const key = cellHashKey(cx, cz);
      let bucket = buildingIdxGrid.get(key);
      if (!bucket) {
        bucket = [];
        buildingIdxGrid.set(key, bucket);
      }
      bucket.push(i);
    }
  }
}

function queryCaldasBuildingsNear(
  x: number,
  z: number,
  r: number,
  out: BuildingFootprint[]
): BuildingFootprint[] {
  out.length = 0;
  const minCx = Math.floor((x - r) / BUILDING_CELL_SIZE);
  const maxCx = Math.floor((x + r) / BUILDING_CELL_SIZE);
  const minCz = Math.floor((z - r) / BUILDING_CELL_SIZE);
  const maxCz = Math.floor((z + r) / BUILDING_CELL_SIZE);

  if (minCx === maxCx && minCz === maxCz) {
    const bucket = buildingIdxGrid.get(cellHashKey(minCx, minCz));
    if (!bucket) return out;
    for (let i = 0; i < bucket.length; i++) {
      out.push(CALDAS_BUILDINGS[bucket[i]]);
    }
    return out;
  }

  buildingQueryStamp++;
  if (buildingQueryStamp === 0xffffffff) {
    buildingQueryStamps.fill(0);
    buildingQueryStamp = 1;
  }
  const stamp = buildingQueryStamp;

  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const bucket = buildingIdxGrid.get(cellHashKey(cx, cz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (buildingQueryStamps[idx] !== stamp) {
          buildingQueryStamps[idx] = stamp;
          out.push(CALDAS_BUILDINGS[idx]);
        }
      }
    }
  }
  return out;
}

// 32m spatial hash collider index backing CALDAS_MAP and queryStaticCollidersNear
export const CALDAS_COLLIDER_INDEX = new StaticColliderIndex(32);
CALDAS_COLLIDER_INDEX.insertTile('caldas-base', CALDAS_STATIC_COLLIDERS);

const _sharedColliderQueryResult: StaticCollider[] = [];

export function queryStaticCollidersNear(x: number, z: number, padRadius: number): StaticCollider[] {
  const active = tryGetActiveMap();
  const index = active ? active.colliders : CALDAS_COLLIDER_INDEX;
  return index.queryNear(x, z, padRadius, _sharedColliderQueryResult);
}

/**
 * Real signalized intersections across Caldas, Antioquia resolved onto the exact
 * 1:1 connected road graph (Parque Principal, Cra 50, Cra 49, Cll 128–132 Sur, Variante Sur).
 */
const CALDAS_SIGNAL_ANCHORS: ReadonlyArray<{
  x: number;
  z: number;
  label: string;
  phaseOffsetSec: number;
}> = [
  { x: -35, z: -36, label: 'Cra 50 x Cll 129 Sur', phaseOffsetSec: 0 },
  { x: 35, z: -38, label: 'Cra 49 x Cll 129 Sur', phaseOffsetSec: 2 },
  { x: -28, z: 34, label: 'Cra 50 x Cll 130 Sur', phaseOffsetSec: 4 },
  { x: 32, z: 36, label: 'Cra 49 x Cll 130 Sur', phaseOffsetSec: 6 },
  { x: -38, z: -120, label: 'Cra 50 x Cll 128 Sur', phaseOffsetSec: 3 },
  { x: 40, z: -120, label: 'Cra 49 x Cll 128 Sur', phaseOffsetSec: 5 },
  { x: -35, z: -215, label: 'Cra 50 x Cll 127 Sur', phaseOffsetSec: 7 },
  { x: 42, z: -215, label: 'Cra 49 x Cll 127 Sur', phaseOffsetSec: 9 },
  { x: -34, z: 120, label: 'Cra 50 x Cll 131 Sur', phaseOffsetSec: 8 },
  { x: 38, z: 120, label: 'Cra 49 x Cll 131 Sur', phaseOffsetSec: 10 },
  { x: -38, z: 215, label: 'Cra 50 x Cll 132 Sur', phaseOffsetSec: 12 },
  { x: 145, z: -46, label: 'Cra 48 x Cll 129 Sur', phaseOffsetSec: 1 },
  { x: 140, z: 38, label: 'Cra 48 x Cll 130 Sur', phaseOffsetSec: 6 },
  { x: -120, z: 229, label: 'Parque El Carrusel', phaseOffsetSec: 11 },
];

export const CALDAS_SIGNALIZED_NODES: ReadonlyArray<MapSignalizedNode> = (() => {
  const seen = new Set<string>();
  const resolved: MapSignalizedNode[] = [];
  for (const spec of CALDAS_SIGNAL_ANCHORS) {
    const node = caldasFindNearestRoadNodeXZ(spec.x, spec.z, 3) ?? caldasFindNearestRoadNodeXZ(spec.x, spec.z, 1);
    if (!node || seen.has(node.id)) continue;
    seen.add(node.id);
    resolved.push({
      nodeId: node.id,
      label: spec.label,
      phaseOffsetSec: spec.phaseOffsetSec,
    });
  }
  return resolved;
})();

export const CALDAS_POIS: ReadonlyArray<MapPoi> = REAL_CALDAS_POIS.map(([name, x, z, category]) => ({
  name,
  x,
  z,
  category,
}));

export const CALDAS_MAP: MapDefinition = {
  id: 'caldas',
  displayName: 'Caldas clásico',
  origin: CALDAS_CENTER,
  boundsXZ: CALDAS_BOUNDS_XZ,
  urbanBounds: CALDAS_URBAN_BOUNDS,
  spawn: {
    lat: CALDAS_CENTER.lat - -24.5 / METERS_PER_DEG_LAT,
    lng: CALDAS_CENTER.lng + 2.5 / CALDAS_METERS_PER_DEG_LNG,
    headingRad: -Math.PI / 2,
  },
  kioscoXZ: CALDAS_KIOSCO_XZ,
  glorieta: CALDAS_GLORIETA,
  heightAt: caldasGroundHeightAtXZ,
  visualHeightAt: caldasTerrainVisualHeightAtXZ,
  roads: {
    nodes: CALDAS_ROAD_NODES,
    segments: CALDAS_ROAD_SEGMENTS,
    signalizedNodes: CALDAS_SIGNALIZED_NODES,
    nearestNode: caldasFindNearestRoadNodeXZ,
    shortestPath: caldasFindShortestRoadPath,
    getNodeById: caldasGetRoadNodeById,
    getSegmentBetween: caldasGetRoadSegmentBetween,
    querySegmentsNear: queryCaldasRoadSegmentsNear,
    queryNodesNear: queryCaldasRoadNodesNear,
  },
  buildings: CALDAS_BUILDINGS,
  colliders: CALDAS_COLLIDER_INDEX,
  places: CALDAS_OFFLINE_PLACES,
  pois: CALDAS_POIS,
  sectorNameAt: caldasSectorNameAtXZ,
  isInsidePlayableArea: (x: number, z: number) => caldasIsInsideUrbanBoundsXZ(x, z, 8),
  streaming: false,
  queryBuildingsNear: queryCaldasBuildingsNear,
};

setActiveMap(CALDAS_MAP);

function pointCollidesStaticColliderXZ(
  x: number,
  z: number,
  radius: number,
  col: StaticCollider
): boolean {
  if (col.kind === 'circle') {
    const dx = x - col.x;
    const dz = z - col.z;
    const minD = col.radius + radius;
    return dx * dx + dz * dz < minD * minD;
  }
  if (col.kind === 'box') {
    const minX = col.x - col.halfW;
    const maxX = col.x + col.halfW;
    const minZ = col.z - col.halfD;
    const maxZ = col.z + col.halfD;
    const cx = x < minX ? minX : x > maxX ? maxX : x;
    const cz = z < minZ ? minZ : z > maxZ ? maxZ : z;
    const dx = x - cx;
    const dz = z - cz;
    return dx * dx + dz * dz < radius * radius;
  }
  const bdx = x - col.x;
  const bdz = z - col.z;
  const maxR = col.radius + radius;
  if (bdx * bdx + bdz * bdz >= maxR * maxR) return false;

  const pts = col.pts;
  const n = pts.length;
  let inside = false;
  let minDistSq = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const bx = pts[i][0];
    const bz = pts[i][1];
    if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) {
      inside = !inside;
    }
    const ex = bx - ax;
    const ez = bz - az;
    const lenSq = ex * ex + ez * ez;
    let t = 0;
    if (lenSq > 1e-6) {
      t = ((x - ax) * ex + (z - az) * ez) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const cx = ax + t * ex;
    const cz = az + t * ez;
    const dx = x - cx;
    const dz = z - cz;
    const dSq = dx * dx + dz * dz;
    if (dSq < minDistSq) minDistSq = dSq;
  }
  return inside || minDistSq < radius * radius;
}

export function isPointInsideStaticColliderXZ(
  x: number,
  z: number,
  radius = 0.5,
  minHeightM = 0
): boolean {
  const nearby = queryStaticCollidersNear(x, z, radius + 1.5);
  for (let i = 0; i < nearby.length; i++) {
    const col = nearby[i];
    if (minHeightM > 0 && (col.height ?? 4) < minHeightM) continue;
    if (pointCollidesStaticColliderXZ(x, z, radius, col)) {
      return true;
    }
  }
  return false;
}

export function isLineBlockedByBuildingXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number
): boolean {
  const mx = (ax + bx) * 0.5;
  const mz = (az + bz) * 0.5;
  const dist = Math.hypot(bx - ax, bz - az);
  const halfDist = dist * 0.5;
  if (halfDist < 2.0) return false;

  const nearby = queryStaticCollidersNear(mx, mz, halfDist + 2.0);
  if (nearby.length === 0) return false;

  const steps = Math.min(28, Math.max(4, Math.ceil(dist / 3.5)));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const sx = ax + (bx - ax) * t;
    const sz = az + (bz - az) * t;
    for (let i = 0; i < nearby.length; i++) {
      const col = nearby[i];
      if ((col.height ?? 4) < 2.2) continue;
      if (pointCollidesStaticColliderXZ(sx, sz, 0.25, col)) {
        return true;
      }
    }
  }
  return false;
}
