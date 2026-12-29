import type { TileBuilding } from './types';
import type { ComputedJunction } from './roadJunctions';
import { MAX_VEHICULAR_ROAD_CLASS } from './roadJunctions';
import { SIDEWALK_WIDTH_M, type ConformedRoadProfile } from './aburraGeometry';
import {
  ensureCCWXZ,
  groupConnectedPolygonPiecesXZ,
  polygonAreaXZ,
  polygonBBoxXZ,
  polygonCentroidXZ,
  polygonToConvexTrianglesCCW,
  segmentToConvexStripCCW,
  subtractConvexListFromPolygonXZ,
  type Vec2XZ,
} from './polygonClip';

export const BUILDING_ROAD_DILATION_M = 0.3;
export const BUILDING_BRIDGE_CLEARANCE_M = 5.5;
export const BUILDING_KEEP_MIN_RATIO = 0.6;
export const BUILDING_BRIDGE_SIDE_MIN_RATIO = 0.25;

export interface ClippedBuildingPiece {
  /** Exterior or bridge-span polygon ring (CCW in XZ). */
  ring: Vec2XZ[];
  /** Bottom elevation in game meters (buried or raised 5.5 m above road for bridge span). */
  bottomY: number;
  /** True for the upper spanning slab of a bridge-building crossing over a street. */
  isBridgeSpan: boolean;
}

export interface ClippedBuildingEntry {
  source: TileBuilding;
  /** Surviving polygon pieces to extrude (empty if omitted). */
  pieces: ClippedBuildingPiece[];
  /** True if the building footprint was modified or omitted due to road overlap. */
  wasClipped: boolean;
  /** True if omitted completely. */
  wasOmitted: boolean;
  /** True if converted into a bridge-building with 2 ground wings + upper span. */
  isBridgeBuilding: boolean;
}

interface ClipPolyItem {
  ccw: Vec2XZ[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  roadY: number;
  stamp: number;
}

function buildBuildingClipSpatialIndex(
  profiles: ReadonlyArray<ConformedRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  dilationM: number
): { query: (minX: number, maxX: number, minZ: number, maxZ: number) => ClipPolyItem[] } {
  const cellSize = 24.0;
  const invCell = 1 / cellSize;
  const half = tileSizeM * 0.5 + 32.0;
  const span = half * 2;
  const dim = Math.max(1, Math.ceil(span / cellSize));
  const buckets: Array<ClipPolyItem[] | null> = new Array(dim * dim).fill(null);
  let queryStamp = 0;

  const insert = (item: ClipPolyItem) => {
    const c0 = Math.max(0, Math.min(dim - 1, Math.floor((item.minX + half) * invCell)));
    const c1 = Math.max(0, Math.min(dim - 1, Math.floor((item.maxX + half) * invCell)));
    const r0 = Math.max(0, Math.min(dim - 1, Math.floor((item.minZ + half) * invCell)));
    const r1 = Math.max(0, Math.min(dim - 1, Math.floor((item.maxZ + half) * invCell)));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * dim + c;
        let list = buckets[idx];
        if (!list) { list = []; buckets[idx] = list; }
        list.push(item);
      }
    }
  };

  // Vehicular road segments dilated by halfW + sidewalk + 0.3 m
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    if (p.isBridge || p.road.tunnel || p.road.roadClass > MAX_VEHICULAR_ROAD_CLASS || p.count < 2) continue;
    const sw = p.road.roadClass >= 1 && p.road.roadClass <= 3 ? SIDEWALK_WIDTH_M : 0;
    const hw = p.halfW + sw + dilationM;
    for (let k = 0; k < p.count - 1; k++) {
      const strip = segmentToConvexStripCCW(p.xs[k], p.zs[k], p.xs[k + 1], p.zs[k + 1], hw, hw * 0.25);
      const bb = polygonBBoxXZ(strip);
      insert({ ccw: strip, ...bb, roadY: Math.max(p.ys[k], p.ys[k + 1]), stamp: 0 });
    }
  }

  // Junction polygons dilated by 0.3 m (decomposed to convex triangles)
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i];
    const tris = polygonToConvexTrianglesCCW(j.polyX, j.polyZ, j.triIndices, dilationM);
    for (let t = 0; t < tris.length; t++) {
      const bb = polygonBBoxXZ(tris[t]);
      insert({ ccw: tris[t], ...bb, roadY: j.surfaceY, stamp: 0 });
    }
  }

  return {
    query: (minX, maxX, minZ, maxZ) => {
      const stamp = ++queryStamp;
      const out: ClipPolyItem[] = [];
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor((minX + half) * invCell)));
      const c1 = Math.max(0, Math.min(dim - 1, Math.floor((maxX + half) * invCell)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor((minZ + half) * invCell)));
      const r1 = Math.max(0, Math.min(dim - 1, Math.floor((maxZ + half) * invCell)));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const list = buckets[r * dim + c];
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const it = list[k];
            if (it.stamp === stamp) continue;
            if (it.maxX < minX || it.minX > maxX || it.maxZ < minZ || it.minZ > maxZ) continue;
            it.stamp = stamp;
            out.push(it);
          }
        }
      }
      return out;
    },
  };
}

/**
 * Clips every building footprint against vehicular roads, junctions, and sidewalks (dilated 0.3 m):
 * - If untouched -> keep original polygon.
 * - If largest exterior connected component >= 60% of original area -> use that component.
 * - If split cleanly across a road into >= 2 components each >= 25% -> bridge-building
 *   (ground pieces to terrain + upper span over road starting at roadY + 5.5 m).
 * - Otherwise -> omit building completely.
 */
export function clipBuildingsAgainstRoads(
  buildings: ReadonlyArray<TileBuilding>,
  profiles: ReadonlyArray<ConformedRoadProfile>,
  junctions: ReadonlyArray<ComputedJunction>,
  tileSizeM: number,
  buryDepthM = 5.0
): ClippedBuildingEntry[] {
  const index = buildBuildingClipSpatialIndex(profiles, junctions, tileSizeM, BUILDING_ROAD_DILATION_M);
  const out: ClippedBuildingEntry[] = [];

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const dm = b.polyDm;
    const vn = Math.floor(dm.length / 2);
    if (vn < 3) continue;
    const raw: Vec2XZ[] = [];
    for (let k = 0; k < vn; k++) raw.push([dm[k * 2] * 0.1, dm[k * 2 + 1] * 0.1]);
    const ccw = ensureCCWXZ(raw);
    const origArea = polygonAreaXZ(ccw);
    if (origArea < 1.0) continue;

    const bb = polygonBBoxXZ(ccw);
    const candidates = index.query(bb.minX, bb.maxX, bb.minZ, bb.maxZ);
    const baseGameY = b.baseYdm * 0.1;
    const buriedY = baseGameY - buryDepthM;
    const topY = baseGameY + Math.max(2.6, b.heightDm * 0.1);

    if (candidates.length === 0) {
      out.push({
        source: b,
        pieces: [{ ring: ccw, bottomY: buriedY, isBridgeSpan: false }],
        wasClipped: false,
        wasOmitted: false,
        isBridgeBuilding: false,
      });
      continue;
    }

    // Compute max road Y strictly from clips that ACTUALLY intersect the building footprint
    let insideArea = 0;
    let maxRoadY = -Infinity;
    const insidePieces: Vec2XZ[][] = [];
    let active: Vec2XZ[][] = [ccw];
    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      if (active.length === 0) break;
      const nextActive: Vec2XZ[][] = [];
      let candHit = false;
      for (let pi = 0; pi < active.length; pi++) {
        const pieceRing = active[pi];
        let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
        for (let vi = 0; vi < pieceRing.length; vi++) {
          const px = pieceRing[vi][0];
          const pz = pieceRing[vi][1];
          if (px < pMinX) pMinX = px;
          if (px > pMaxX) pMaxX = px;
          if (pz < pMinZ) pMinZ = pz;
          if (pz > pMaxZ) pMaxZ = pz;
        }
        if (pMaxX < cand.minX || pMinX > cand.maxX || pMaxZ < cand.minZ || pMinZ > cand.maxZ) {
          nextActive.push(pieceRing);
          continue;
        }
        const res = subtractConvexListFromPolygonXZ(pieceRing, [cand.ccw], 0.05);
        for (let oi = 0; oi < res.outside.length; oi++) nextActive.push(res.outside[oi]);
        for (let ii = 0; ii < res.inside.length; ii++) {
          const area = polygonAreaXZ(res.inside[ii]);
          if (area >= 0.05) {
            insidePieces.push(res.inside[ii]);
            insideArea += area;
            candHit = true;
          }
        }
      }
      if (candHit && cand.roadY > maxRoadY) maxRoadY = cand.roadY;
      active = nextActive;
    }

    if (insideArea < 0.05) {
      out.push({
        source: b,
        pieces: [{ ring: ccw, bottomY: buriedY, isBridgeSpan: false }],
        wasClipped: false,
        wasOmitted: false,
        isBridgeBuilding: false,
      });
      continue;
    }

    const res = { outside: active, inside: insidePieces };

    const groups = groupConnectedPolygonPiecesXZ(res.outside, 0.1);
    const g0 = groups[0];
    const g1 = groups[1];

    if (g0 && g0.area >= origArea * BUILDING_KEEP_MIN_RATIO) {
      out.push({
        source: b,
        pieces: g0.pieces.map((ring) => ({ ring: ensureCCWXZ(ring), bottomY: buriedY, isBridgeSpan: false })),
        wasClipped: true,
        wasOmitted: false,
        isBridgeBuilding: false,
      });
      continue;
    }

    if (g0 && g1 && g0.area >= origArea * BUILDING_BRIDGE_SIDE_MIN_RATIO && g1.area >= origArea * BUILDING_BRIDGE_SIDE_MIN_RATIO) {
      const pieces: ClippedBuildingPiece[] = [];
      for (const ring of g0.pieces) pieces.push({ ring: ensureCCWXZ(ring), bottomY: buriedY, isBridgeSpan: false });
      for (const ring of g1.pieces) pieces.push({ ring: ensureCCWXZ(ring), bottomY: buriedY, isBridgeSpan: false });
      const bridgeBottomY = Math.max(baseGameY, maxRoadY + BUILDING_BRIDGE_CLEARANCE_M);
      if (topY > bridgeBottomY + 0.5) {
        for (const ring of res.inside) {
          if (polygonAreaXZ(ring) >= 0.5) {
            pieces.push({ ring: ensureCCWXZ(ring), bottomY: bridgeBottomY, isBridgeSpan: true });
          }
        }
      }
      out.push({
        source: b,
        pieces,
        wasClipped: true,
        wasOmitted: false,
        isBridgeBuilding: true,
      });
      continue;
    }

    // Omit building completely
    out.push({
      source: b,
      pieces: [],
      wasClipped: true,
      wasOmitted: true,
      isBridgeBuilding: false,
    });
  }

  void polygonCentroidXZ;
  return out;
}
