import type { StaticColliderIndex } from './staticColliderIndex';
import type {
  BuildingFootprint,
  CaldasPlace,
  LatLng,
  RoadNode,
  RoadSegment,
  UrbanBounds,
} from './types';

export interface MapBoundsXZ {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface MapSpawn {
  readonly lat: number;
  readonly lng: number;
  readonly headingRad: number;
}

export interface MapSignalizedNode {
  readonly nodeId: string;
  readonly label: string;
  readonly phaseOffsetSec: number;
}

export interface MapPoi {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly category: string;
}

export interface MapGlorieta {
  readonly x: number;
  readonly z: number;
  readonly roadRadius: number;
  readonly islandRadius: number;
}

export interface MapRoads {
  readonly nodes: ReadonlyArray<RoadNode>;
  readonly segments: ReadonlyArray<RoadSegment>;
  readonly signalizedNodes: ReadonlyArray<MapSignalizedNode>;
  nearestNode(x: number, z: number, minDegree?: number): RoadNode;
  shortestPath(a: LatLng, b: LatLng): LatLng[];
  getNodeById(id: string): RoadNode | undefined;
  getSegmentBetween(aId: string, bId: string): RoadSegment | undefined;
  querySegmentsNear(x: number, z: number, r: number, out: RoadSegment[]): RoadSegment[];
  queryNodesNear(x: number, z: number, r: number, out: RoadNode[]): RoadNode[];
}

export interface MapDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly origin: LatLng;
  readonly boundsXZ: MapBoundsXZ;
  readonly urbanBounds: UrbanBounds;
  readonly spawn: MapSpawn;
  readonly kioscoXZ?: { readonly x: number; readonly z: number };
  readonly glorieta?: MapGlorieta;
  /** Real sea-level altitude (m) corresponding to game Y = 0. Defaults to 1753 (Caldas clásico). */
  readonly baseAltitudeM?: number;
  heightAt(x: number, z: number): number;
  visualHeightAt(x: number, z: number): number;
  readonly roads: MapRoads;
  readonly buildings: ReadonlyArray<BuildingFootprint>;
  readonly colliders: StaticColliderIndex;
  readonly places: ReadonlyArray<CaldasPlace>;
  readonly pois: ReadonlyArray<MapPoi>;
  sectorNameAt(x: number, z: number): string;
  isInsidePlayableArea(x: number, z: number): boolean;
  readonly streaming: boolean;
  queryBuildingsNear(x: number, z: number, r: number, out: BuildingFootprint[]): BuildingFootprint[];
}
