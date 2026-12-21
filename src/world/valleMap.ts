import { METERS_PER_DEG_LAT } from '../game/activeMap';
import type { MapDefinition } from '../game/mapDefinition';
import { StaticColliderIndex } from '../game/staticColliderIndex';
import type { CaldasPlace, LatLng, RoadNode, RoadSegment } from '../game/types';
import {
  ABURRA_CALDAS_SPAWN,
  ABURRA_GLOBAL_RECT,
  ABURRA_VALLEY_ORIGIN,
  getAburraRegionTeleports,
} from './aburraConfig';
import { findNearestGraphNode } from './streaming/aburraGraph';
import type { AburraStreamingWorld } from '../game3d/AburraStreamingWorld';
import type { TileStreamer } from './streaming/TileStreamer';
import type { AburraManifest } from './streaming/types';

function computeGlobalBoundsXZ(manifest: AburraManifest | null): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  if (manifest) {
    return {
      minX: manifest.gridOriginXZ.minX,
      maxX: manifest.gridOriginXZ.minX + manifest.cols * manifest.tileSize,
      minZ: manifest.gridOriginXZ.minZ,
      maxZ: manifest.gridOriginXZ.minZ + manifest.rows * manifest.tileSize,
    };
  }
  const mPerDegLng = 111320 * Math.cos((ABURRA_VALLEY_ORIGIN.lat * Math.PI) / 180);
  return {
    minX: (ABURRA_GLOBAL_RECT.minLng - ABURRA_VALLEY_ORIGIN.lng) * mPerDegLng,
    maxX: (ABURRA_GLOBAL_RECT.maxLng - ABURRA_VALLEY_ORIGIN.lng) * mPerDegLng,
    minZ: -(ABURRA_GLOBAL_RECT.maxLat - ABURRA_VALLEY_ORIGIN.lat) * METERS_PER_DEG_LAT,
    maxZ: -(ABURRA_GLOBAL_RECT.minLat - ABURRA_VALLEY_ORIGIN.lat) * METERS_PER_DEG_LAT,
  };
}

export function buildVallePlaces(): CaldasPlace[] {
  const places: CaldasPlace[] = [
    {
      id: 'valle-parque-caldas',
      name: 'Parque Principal de Caldas',
      category: 'Parque',
      lat: ABURRA_CALDAS_SPAWN.lat,
      lng: ABURRA_CALDAS_SPAWN.lng,
      address: 'Caldas, Antioquia',
    },
  ];
  const teleports = getAburraRegionTeleports();
  for (let i = 0; i < teleports.length; i++) {
    const tp = teleports[i];
    if (tp.id === 'caldas') continue;
    places.push({
      id: `valle-region-${tp.id}`,
      name: tp.nombre,
      category: 'Región',
      lat: tp.lat,
      lng: tp.lng,
      address: 'Valle de Aburrá, Antioquia',
    });
  }
  return places;
}

/**
 * Builds a live streaming MapDefinition (`streaming: true`) for Valle de Aburrá 1:1
 * backed by `TileStreamer` and `AburraStreamingWorld`.
 */
export function createValleMapDefinition(
  streamer: TileStreamer,
  world: Pick<
    AburraStreamingWorld,
    | 'colliderIndex'
    | 'getNearRoadNodes'
    | 'getNearRoadSegments'
    | 'routeBetween'
    | 'heightAt'
    | 'sectorNameAt'
  >,
  manifest: AburraManifest | null = streamer.getManifest()
): MapDefinition {
  const origin = manifest?.origin ?? ABURRA_VALLEY_ORIGIN;
  const boundsXZ = computeGlobalBoundsXZ(manifest);
  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const places = buildVallePlaces();

  const findNearestLoadedNode = (x: number, z: number, minDegree = 0): RoadNode => {
    const nearNodes = world.getNearRoadNodes();
    let best: RoadNode | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < nearNodes.length; i++) {
      const n = nearNodes[i];
      if (minDegree > 0 && n.neighbors.length < minDegree) continue;
      const nx = (n.lng - origin.lng) * metersPerDegLng;
      const nz = -(n.lat - origin.lat) * METERS_PER_DEG_LAT;
      const dx = nx - x;
      const dz = nz - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = n;
      }
    }

    if (best) return best;

    const graph = streamer.getGraph();
    if (graph && graph.nodeCount > 0) {
      const idx = findNearestGraphNode(graph, x, z);
      if (idx >= 0) {
        const gx = graph.x[idx];
        const gz = graph.z[idx];
        return {
          id: `graph_${idx}`,
          lat: origin.lat - gz / METERS_PER_DEG_LAT,
          lng: origin.lng + gx / metersPerDegLng,
          neighbors: [],
          roadName: 'Vía del Valle',
        };
      }
    }

    return {
      id: 'valle_fallback_node',
      lat: origin.lat - z / METERS_PER_DEG_LAT,
      lng: origin.lng + x / metersPerDegLng,
      neighbors: [],
      roadName: 'Vía del Valle',
    };
  };

  return {
    id: 'aburra',
    displayName: 'Valle de Aburrá 1:1',
    origin: { lat: origin.lat, lng: origin.lng },
    boundsXZ,
    urbanBounds: {
      north: origin.lat - boundsXZ.minZ / METERS_PER_DEG_LAT,
      south: origin.lat - boundsXZ.maxZ / METERS_PER_DEG_LAT,
      west: origin.lng + boundsXZ.minX / metersPerDegLng,
      east: origin.lng + boundsXZ.maxX / metersPerDegLng,
    },
    spawn: {
      lat: ABURRA_CALDAS_SPAWN.lat,
      lng: ABURRA_CALDAS_SPAWN.lng,
      headingRad: ABURRA_CALDAS_SPAWN.headingRad,
    },
    baseAltitudeM: manifest?.heightBase ?? 1300,
    heightAt(x: number, z: number): number {
      return world.heightAt(x, z) ?? 0;
    },
    visualHeightAt(x: number, z: number): number {
      return world.heightAt(x, z) ?? 0;
    },
    roads: {
      get nodes(): ReadonlyArray<RoadNode> {
        return world.getNearRoadNodes();
      },
      get segments(): ReadonlyArray<RoadSegment> {
        return world.getNearRoadSegments();
      },
      signalizedNodes: [],
      nearestNode: findNearestLoadedNode,
      shortestPath(a: LatLng, b: LatLng): LatLng[] {
        const pts = world.routeBetween(a, b);
        const out: LatLng[] = new Array(pts.length);
        for (let i = 0; i < pts.length; i++) {
          out[i] = { lat: pts[i].lat, lng: pts[i].lng };
        }
        return out;
      },
      getNodeById(id: string): RoadNode | undefined {
        const nodes = world.getNearRoadNodes();
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i].id === id) return nodes[i];
        }
        return undefined;
      },
      getSegmentBetween(aId: string, bId: string): RoadSegment | undefined {
        const segs = world.getNearRoadSegments();
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          if ((s.aId === aId && s.bId === bId) || (s.aId === bId && s.bId === aId)) {
            return s;
          }
        }
        return undefined;
      },
      querySegmentsNear(x: number, z: number, r: number, out: RoadSegment[]): RoadSegment[] {
        out.length = 0;
        const r2 = r * r;
        const segs = world.getNearRoadSegments();
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          const mx = (s.ax + s.bx) * 0.5;
          const mz = (s.az + s.bz) * 0.5;
          const dx = mx - x;
          const dz = mz - z;
          if (dx * dx + dz * dz <= r2) {
            out.push(s);
          }
        }
        return out;
      },
      queryNodesNear(x: number, z: number, r: number, out: RoadNode[]): RoadNode[] {
        out.length = 0;
        const r2 = r * r;
        const nodes = world.getNearRoadNodes();
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const nx = (n.lng - origin.lng) * metersPerDegLng;
          const nz = -(n.lat - origin.lat) * METERS_PER_DEG_LAT;
          const dx = nx - x;
          const dz = nz - z;
          if (dx * dx + dz * dz <= r2) {
            out.push(n);
          }
        }
        return out;
      },
    },
    buildings: [],
    colliders: world.colliderIndex,
    places,
    pois: [],
    sectorNameAt(x: number, z: number): string {
      return world.sectorNameAt(x, z);
    },
    isInsidePlayableArea(x: number, z: number): boolean {
      return streamer.isInsidePlayableArea(x, z);
    },
    streaming: true,
    queryBuildingsNear(_x: number, _z: number, _r: number, out) {
      out.length = 0;
      return out;
    },
  };
}

/**
 * Static placeholder-free descriptor used by tests and metadata checks before a live
 * `TileStreamer` is instantiated. Always `streaming: true` with exact global geometry.
 */
export const VALLE_MAP: MapDefinition = (() => {
  const boundsXZ = computeGlobalBoundsXZ(null);
  return {
    id: 'aburra',
    displayName: 'Valle de Aburrá 1:1',
    origin: { lat: ABURRA_VALLEY_ORIGIN.lat, lng: ABURRA_VALLEY_ORIGIN.lng },
    boundsXZ,
    urbanBounds: {
      north: ABURRA_GLOBAL_RECT.maxLat,
      south: ABURRA_GLOBAL_RECT.minLat,
      west: ABURRA_GLOBAL_RECT.minLng,
      east: ABURRA_GLOBAL_RECT.maxLng,
    },
    spawn: {
      lat: ABURRA_CALDAS_SPAWN.lat,
      lng: ABURRA_CALDAS_SPAWN.lng,
      headingRad: ABURRA_CALDAS_SPAWN.headingRad,
    },
    baseAltitudeM: 1300,
    heightAt: () => 0,
    visualHeightAt: () => 0,
    roads: {
      nodes: [],
      segments: [],
      signalizedNodes: [],
      nearestNode: (x, z) => ({
        id: 'valle_unloaded',
        lat: ABURRA_VALLEY_ORIGIN.lat - z / METERS_PER_DEG_LAT,
        lng: ABURRA_VALLEY_ORIGIN.lng + x / (111320 * Math.cos((ABURRA_VALLEY_ORIGIN.lat * Math.PI) / 180)),
        neighbors: [],
        roadName: 'Valle de Aburrá',
      }),
      shortestPath: () => [],
      getNodeById: () => undefined,
      getSegmentBetween: () => undefined,
      querySegmentsNear: (_x, _z, _r, out) => {
        out.length = 0;
        return out;
      },
      queryNodesNear: (_x, _z, _r, out) => {
        out.length = 0;
        return out;
      },
    },
    buildings: [],
    colliders: new StaticColliderIndex(),
    places: buildVallePlaces(),
    pois: [],
    sectorNameAt: () => 'Valle de Aburrá',
    isInsidePlayableArea: () => false,
    streaming: true,
    queryBuildingsNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
  };
})();
