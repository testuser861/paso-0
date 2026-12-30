import type { RoadNode, RoadSegment, StaticCollider } from '../../game/types';
import { STREET_LAMP_LENS_HEIGHT_M } from '../../game/streetLamps';
import { POLE_COLLISION_RADIUS, POLE_HEIGHT_M } from '../../game/trafficSignalPoles';
import { dmToGameY, type RetainingWallSegment } from './aburraGeometry';
import {
  CATEDRAL_ATRIUM_RISE_M,
  CATEDRAL_LAS_MERCEDES_OSM_ID,
  CATEDRAL_SIDEWALK_ELEV_M,
  buildCatedralExtraColliders,
  resolveCatedralAxesFromPts,
} from '../../game/catedralLayout';
import {
  PARQUE_PRINCIPAL_ANCHOR_OSM_ID,
  buildParquePrincipalExtraColliders,
} from '../../game/parquePrincipalLayout';
import { resolveParquePrincipalWalkableFrame } from './geometry/landmarks/parquePrincipalCaldas';
import type { AburraLatLng, DecodedHeightGrid, TileData } from './types';

const METERS_PER_DEG_LAT = 110574;

/**
 * Builds static 'poly' colliders in world XZ for all buildings and 'circle' colliders
 * for street lamps and traffic signals inside a near-ring tile.
 */
export function buildTileStaticColliders(
  tile: TileData,
  retainingWallSegments?: ReadonlyArray<RetainingWallSegment>,
  gradedGrid?: DecodedHeightGrid,
  tileSizeM = 500
): StaticCollider[] {
  const out: StaticCollider[] = [];
  const cx = tile.centerX;
  const cz = tile.centerZ;

  for (let i = 0; i < tile.buildings.length; i++) {
    const b = tile.buildings[i];
    if (b.polyDm.length < 6) continue;

    // Parque Principal de Caldas uses custom walkable gazebo/bridge/stair physics and
    // asset-driven plaza colliders (fence, islands, planters, benches, alcorques, lamps, trees)
    // instead of a blanket solid building polygon that would block stair entry.
    if (b.osmId === PARQUE_PRINCIPAL_ANCHOR_OSM_ID) {
      const pkFrame = resolveParquePrincipalWalkableFrame(b, gradedGrid, tileSizeM, cx, cz);
      out.push(
        ...buildParquePrincipalExtraColliders(pkFrame.cx, pkFrame.cz, `aburra-${tile.id}`, {
          southFootW: pkFrame.southStair.wEnd,
          northFootW: pkFrame.northStair.wEnd,
        })
      );
      continue;
    }

    const pts: Array<[number, number]> = [];
    for (let k = 0; k < b.polyDm.length - 1; k += 2) {
      pts.push([cx + b.polyDm[k] * 0.1, cz + b.polyDm[k + 1] * 0.1]);
    }
    // Drop trailing duplicate closing vertex if equal to the first vertex
    if (pts.length > 3) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.abs(first[0] - last[0]) < 1e-4 && Math.abs(first[1] - last[1]) < 1e-4) {
        pts.pop();
      }
    }
    if (pts.length < 3) continue;

    let sumX = 0;
    let sumZ = 0;
    for (let j = 0; j < pts.length; j++) {
      sumX += pts[j][0];
      sumZ += pts[j][1];
    }
    const centerX = sumX / pts.length;
    const centerZ = sumZ / pts.length;

    let maxRSq = 0;
    for (let j = 0; j < pts.length; j++) {
      const dx = pts[j][0] - centerX;
      const dz = pts[j][1] - centerZ;
      const rSq = dx * dx + dz * dz;
      if (rSq > maxRSq) maxRSq = rSq;
    }
    if (maxRSq < 0.16) continue; // skip degenerate tiny slivers (< 0.4 m radius)

    out.push({
      kind: 'poly',
      id: `aburra-bldg-${tile.id}-${b.osmId}-${i}`,
      x: centerX,
      z: centerZ,
      radius: Math.sqrt(Math.max(1, maxRSq)) + 0.5,
      pts,
      height: Math.max(2.6, b.heightDm * 0.1),
    });

    if (b.osmId === CATEDRAL_LAS_MERCEDES_OSM_ID) {
      const axes = resolveCatedralAxesFromPts(pts);
      const streetY = dmToGameY(b.baseYdm) + CATEDRAL_SIDEWALK_ELEV_M;
      out.push(
        ...buildCatedralExtraColliders(
          {
            ...axes,
            streetY,
            floorY: streetY + CATEDRAL_ATRIUM_RISE_M,
            buryY: streetY - 8.0,
          },
          `aburra-${tile.id}`
        )
      );
    }
  }

  if (tile.streetLamps) {
    for (let i = 0; i < tile.streetLamps.length; i++) {
      const lp = tile.streetLamps[i];
      out.push({
        kind: 'circle',
        id: `aburra-lamp-${tile.id}-${lp.osmId}-${i}`,
        x: cx + lp.xDm * 0.1,
        z: cz + lp.zDm * 0.1,
        radius: POLE_COLLISION_RADIUS,
        height: STREET_LAMP_LENS_HEIGHT_M,
      });
    }
  }

  if (tile.trafficSignals) {
    for (let i = 0; i < tile.trafficSignals.length; i++) {
      const sg = tile.trafficSignals[i];
      out.push({
        kind: 'circle',
        id: `aburra-sig-${tile.id}-${sg.osmId}-${i}`,
        x: cx + sg.xDm * 0.1,
        z: cz + sg.zDm * 0.1,
        radius: POLE_COLLISION_RADIUS,
        height: POLE_HEIGHT_M,
      });
    }
  }

  if (retainingWallSegments && retainingWallSegments.length > 0) {
    const halfThick = 0.22;
    for (let i = 0; i < retainingWallSegments.length; i++) {
      const w = retainingWallSegments[i];
      const dx = w.bx - w.ax;
      const dz = w.bz - w.az;
      const len = Math.hypot(dx, dz);
      if (len < 0.2) continue;
      const wallH = Math.max(0.5, w.yTop - w.yBot);
      const nx = (-dz / len) * halfThick;
      const nz = (dx / len) * halfThick;
      const ax = cx + w.ax;
      const az = cz + w.az;
      const bx = cx + w.bx;
      const bz = cz + w.bz;
      const centerX = 0.5 * (ax + bx);
      const centerZ = 0.5 * (az + bz);
      out.push({
        kind: 'poly',
        id: `aburra-rwall-${tile.id}-${i}`,
        x: centerX,
        z: centerZ,
        radius: 0.5 * len + halfThick + 0.25,
        pts: [
          [ax + nx, az + nz],
          [bx + nx, bz + nz],
          [bx - nx, bz - nz],
          [ax - nx, az - nz],
        ],
        height: wallH,
      });
    }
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

    const clampedRoadClass = Math.max(0, Math.min(5, e.roadClass));
    // Match geo.ts CALDAS_ROAD_NODES: pedestrian-only ways (roadClass >= 5) must NOT be added
    // to node.neighbors so AI traffic vehicles (cars, motos, buses, police) never turn onto them.
    if (clampedRoadClass < 5) {
      if (!a.neighbors.includes(b.id)) {
        a.neighbors.push(b.id);
      }
      if (!b.neighbors.includes(a.id)) {
        b.neighbors.push(a.id);
      }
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
      roadClass: clampedRoadClass,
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
