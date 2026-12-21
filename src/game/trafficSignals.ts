import { getActiveMap, subscribe as subscribeActiveMap } from './activeMap';
import { CALDAS_SIGNALIZED_NODES } from './geo';
import type { MapDefinition } from './mapDefinition';

export { CALDAS_SIGNALIZED_NODES };

export type SignalColor = 'green' | 'yellow' | 'red';

export interface IntersectionSignalState {
  ns: SignalColor;
  ew: SignalColor;
}

const SIGNAL_OFFSET_MAP = new Map<string, number>();

function syncSignalOffsets(map: MapDefinition): void {
  SIGNAL_OFFSET_MAP.clear();
  const nodes = map.roads.signalizedNodes;
  for (let i = 0; i < nodes.length; i++) {
    SIGNAL_OFFSET_MAP.set(nodes[i].nodeId, nodes[i].phaseOffsetSec);
  }
}

syncSignalOffsets(getActiveMap());
subscribeActiveMap(syncSignalOffsets);

const GREEN_DUR = 10.5;
const YELLOW_DUR = 2.5;
const ALL_RED_DUR = 1.2;
const HALF_CYCLE = GREEN_DUR + YELLOW_DUR + ALL_RED_DUR; // 14.2s
export const FULL_SIGNAL_CYCLE_SEC = HALF_CYCLE * 2; // 28.4s

export function isSignalizedNode(nodeId: string): boolean {
  return SIGNAL_OFFSET_MAP.has(nodeId);
}

const SIG_NS_GREEN: IntersectionSignalState = Object.freeze({ ns: 'green', ew: 'red' });
const SIG_NS_YELLOW: IntersectionSignalState = Object.freeze({ ns: 'yellow', ew: 'red' });
const SIG_ALL_RED: IntersectionSignalState = Object.freeze({ ns: 'red', ew: 'red' });
const SIG_EW_GREEN: IntersectionSignalState = Object.freeze({ ns: 'red', ew: 'green' });
const SIG_EW_YELLOW: IntersectionSignalState = Object.freeze({ ns: 'red', ew: 'yellow' });

export function getSignalStateAt(nodeId: string, timeSec: number): IntersectionSignalState {
  const offset = SIGNAL_OFFSET_MAP.get(nodeId) ?? 0;
  const raw = (timeSec + offset) % FULL_SIGNAL_CYCLE_SEC;
  const t = raw < 0 ? raw + FULL_SIGNAL_CYCLE_SEC : raw;

  if (t < GREEN_DUR) {
    return SIG_NS_GREEN;
  }
  if (t < GREEN_DUR + YELLOW_DUR) {
    return SIG_NS_YELLOW;
  }
  if (t < HALF_CYCLE) {
    return SIG_ALL_RED;
  }
  const t2 = t - HALF_CYCLE;
  if (t2 < GREEN_DUR) {
    return SIG_EW_GREEN;
  }
  if (t2 < GREEN_DUR + YELLOW_DUR) {
    return SIG_EW_YELLOW;
  }
  return SIG_ALL_RED;
}

/**
 * Returns true if traffic approaching along the given unit vector (dx, dz)
 * must stop for a red or yellow light at `nodeId`.
 */
export function mustStopForSignal(
  nodeId: string,
  approachDx: number,
  approachDz: number,
  timeSec: number
): boolean {
  if (!SIGNAL_OFFSET_MAP.has(nodeId)) return false;
  const state = getSignalStateAt(nodeId, timeSec);
  const isNorthSouth = Math.abs(approachDz) >= Math.abs(approachDx);
  const myColor = isNorthSouth ? state.ns : state.ew;
  return myColor !== 'green';
}
