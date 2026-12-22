import {
  createGraphAStarScratch,
  findNearestGraphNode,
  findShortestGraphPath,
  type GraphAStarScratch,
} from './aburraGraph';
import { graphYToGameY } from './aburraGeometry';
import type { AburraLatLng, DecodedGraphBin } from './types';

const METERS_PER_DEG_LAT = 110574;
const defaultScratchByGraph = new WeakMap<DecodedGraphBin, GraphAStarScratch>();

function getDefaultGraphScratch(graph: DecodedGraphBin): GraphAStarScratch {
  let ws = defaultScratchByGraph.get(graph);
  if (!ws) {
    ws = createGraphAStarScratch(graph.nodeCount);
    defaultScratchByGraph.set(graph, ws);
  }
  return ws;
}

export interface AburraRoutePoint {
  lat: number;
  lng: number;
  x: number;
  z: number;
  /** Game Y elevation (altitude - heightBase). Safe to place vehicles, pedestrians, and markers. */
  y: number;
  /** Real altitude above sea level in meters (from graph.y). */
  altitudeM: number;
}

/**
 * Converts a graph.bin node's stored altitude (graph.y) into game Y (altitude - heightBase).
 */
export function getGraphNodeGameY(
  graph: DecodedGraphBin,
  nodeIdx: number,
  heightBase: number
): number {
  return graphYToGameY(graph.y[nodeIdx], heightBase);
}

/**
 * Runs binary-heap A* directly over graph.bin typed arrays (no Map of strings)
 * and converts every node's real altitude (`graph.y`) into game Y (`altitude - heightBase`).
 */
export function routeOnAburraGraph(
  graph: DecodedGraphBin,
  heightBase: number,
  origin: AburraLatLng,
  start: AburraLatLng,
  goal: AburraLatLng,
  scratch?: GraphAStarScratch
): AburraRoutePoint[] {
  if (graph.nodeCount === 0) return [];

  const metersPerDegLng = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  const startX = (start.lng - origin.lng) * metersPerDegLng;
  const startZ = -(start.lat - origin.lat) * METERS_PER_DEG_LAT;
  const goalX = (goal.lng - origin.lng) * metersPerDegLng;
  const goalZ = -(goal.lat - origin.lat) * METERS_PER_DEG_LAT;

  const startNode = findNearestGraphNode(graph, startX, startZ);
  const goalNode = findNearestGraphNode(graph, goalX, goalZ);
  if (startNode < 0 || goalNode < 0) return [];

  const pathIndices = findShortestGraphPath(
    graph,
    startNode,
    goalNode,
    scratch ?? getDefaultGraphScratch(graph)
  );
  if (!pathIndices || pathIndices.length === 0) return [];

  const out: AburraRoutePoint[] = new Array(pathIndices.length);
  for (let i = 0; i < pathIndices.length; i++) {
    const idx = pathIndices[i];
    const x = graph.x[idx];
    const z = graph.z[idx];
    const altitudeM = graph.y[idx];
    out[i] = {
      lat: origin.lat - z / METERS_PER_DEG_LAT,
      lng: origin.lng + x / metersPerDegLng,
      x,
      z,
      y: graphYToGameY(altitudeM, heightBase),
      altitudeM,
    };
  }
  return out;
}
