import type { RoadNode, RoadSegment, StaticCollider } from '../../game/types';
import { dmToGameY } from './aburraGeometry';
import type { AburraLatLng, TileData } from './types';

const METERS_PER_DEG_LAT = 110574;

/**
 * Builds static 'box' colliders in world XZ for all buildings inside a near-ring tile.
 * Using 'box' matches StaticColliderIndex and physics.ts / vehicleImpactPhysics.ts / motoPhysics.ts natively.
 */
export function buildTileStaticColliders(tile: TileData): StaticCollider[] {
  const out: StaticCollider[] = [];
  const cx = tile.centerX;
  const cz = tile.centerZ;

  for (let i = 0; i < tile.buildings.length; i++) {
    const b = tile.buildings[i];
    if (b.polyDm.length < 6) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < b.polyDm.length - 1; k += 2) {
      const wx = cx + b.polyDm[k] * 0.1;
      const wz = cz + b.polyDm[k + 1] * 0.1;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }

    const halfW = (maxX - minX) * 0.5;
    const halfD = (maxZ - minZ) * 0.5;
    if (halfW < 0.4 || halfD < 0.4) continue;

    out.push({
      kind: 'box',
      id: `aburra-bldg-${tile.id}-${b.osmId}-${i}`,
      x: (minX + maxX) * 0.5,
      z: (minZ + maxZ) * 0.5,
      halfW,
      halfD,
      height: Math.max(2.6, b.heightDm * 0.1),
    });
  }

  return out;
}

export interface TileRoadGraphChunk {
  tileId: string;
  nodes: RoadNode[];
  segments: RoadSegment[];
  /** Node elevations in game Y (altitude - heightBase) keyed by RoadNode.id */
  nodeGameY: Map<string, number>;
}

/**
 * Converts a loaded near-ring tile's graphEdges into RoadNode[] and RoadSegment[]
 * for pedestrian/traffic population bubbles.
 * IMPORTANT: edge aYdm/bYdm are already decimeters relative to heightBase, so dmToGameY
 * produces game Y (altitude - heightBase) directly.
 */
export function buildTileRoadSegments(
  tile: TileData,
  origin: AburraLatLng
): TileRoadGraphChunk {
  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const nodeMap = new Map<string, RoadNode>();
  const nodeGameY = new Map<string, number>();
  const segments: RoadSegment[] = [];

  const getOrCreateNode = (
    osmId: number,
    x: number,
    z: number,
    yDm: number,
    roadName: string,
    isMain: boolean
  ): RoadNode => {
    const id = `osm_${osmId}`;
    let node = nodeMap.get(id);
    if (!node) {
      node = {
        id,
        lat: origin.lat - z / METERS_PER_DEG_LAT,
        lng: origin.lng + x / metersPerDegLng,
        neighbors: [],
        roadName,
        isMain,
      };
      nodeMap.set(id, node);
      nodeGameY.set(id, dmToGameY(yDm));
    } else if (isMain && !node.isMain) {
      node.isMain = true;
    }
    return node;
  };

  for (let i = 0; i < tile.graphEdges.length; i++) {
    const e = tile.graphEdges[i];
    if (e.aOsmId === e.bOsmId) continue;

    const lengthM = Math.hypot(e.bx - e.ax, e.bz - e.az);
    if (lengthM < 0.25) continue;

    const roadName = e.name || 'Vía del Valle';
    const isMain = e.roadClass <= 1;
    const a = getOrCreateNode(e.aOsmId, e.ax, e.az, e.aYdm, roadName, isMain);
    const b = getOrCreateNode(e.bOsmId, e.bx, e.bz, e.bYdm, roadName, isMain);

    if (!a.neighbors.includes(b.id)) {
      a.neighbors.push(b.id);
    }
    if (!b.neighbors.includes(a.id)) {
      b.neighbors.push(a.id);
    }

    segments.push({
      id: `aburra-seg-${tile.id}-${i}`,
      aId: a.id,
      bId: b.id,
      ax: e.ax,
      az: e.az,
      bx: e.bx,
      bz: e.bz,
      widthM: Math.max(2.5, e.widthM),
      roadClass: Math.max(0, Math.min(5, e.roadClass)),
      isMain,
      roadName,
    });
  }

  return {
    tileId: tile.id,
    nodes: Array.from(nodeMap.values()),
    segments,
    nodeGameY,
  };
}
