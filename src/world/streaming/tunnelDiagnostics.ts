import {
  TUNNEL_MAX_GRADE,
  TUNNEL_MIN_CLEARANCE_M,
  type SolveTileTunnelsResult,
  type TunnelCategory,
  type TunnelChain,
  type TunnelPortalOuterKind,
} from './experimental/tuneles';
import {
  DEFAULT_TUNNEL_INTERIOR_HEIGHT_M,
  DEFAULT_TUNNEL_WIDTH_M,
  type BuildTunnelGeometryResult,
} from './experimental/tunelesGeometria';
import type { RetainingWallPolyline } from './geometry/common';

export type LabCaptureMode = 'all' | 'tunnels';

export interface TunnelDiagnosticPoint {
  x: number;
  z: number;
  s: number;
  y: number;
  terrainY: number;
  clearanceM: number;
  isPortal: boolean;
}

export interface TunnelDiagnosticChainSummary {
  chainId: string;
  category: Exclude<TunnelCategory, 'open_depressed' | 'surface'>;
  totalLengthM: number;
  minClearanceM: number;
  maxClearanceM: number;
  maxGrade: number;
  meetsClearance: boolean;
  minY: number;
  maxY: number;
  minTerrainY: number;
  maxTerrainY: number;
  portalYs: Record<string, number>;
  warnings: string[];
  /** Packed world-space points [x,z,s,y,terrainY,clearanceM,isPortalFlag,...]. */
  packedPoints: number[];
}

export interface TunnelDiagnosticPortal {
  id: string;
  chainId: string;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  rightX: number;
  rightZ: number;
  widthM: number;
  outerKind: TunnelPortalOuterKind;
  outerSegmentId?: string;
  solvedY: number | null;
  terrainY: number | null;
}

export interface TunnelDiagnosticSecondaryChain {
  id: string;
  category: Exclude<TunnelCategory, 'open_depressed' | 'surface'>;
  segmentCount: number;
  totalLengthM: number;
  maxWidthM: number;
  minLayer: number;
  isClosedLoop: boolean;
  osmIds: number[];
  /** World-space XZ polylines, each packed as [x0,z0,x1,z1,...]. */
  polylinesXZ: number[][];
}

export interface TunnelDiagnosticTrenchWall {
  kind: 'cut' | 'fill';
  closed: boolean;
  lengthM: number;
  minHeightM: number;
  maxHeightM: number;
  sourceRoadOsmIds: number[];
  /** World-space polyline packed as [x,z,yBot,yTop,...]. */
  packedVerts: number[];
}

/** Plain JSON-serializable tunnel & depressed road diagnostics attached to experimental near tiles. */
export interface TileTunnelDiagnostics {
  tileKey: string;
  tileCenterX: number;
  tileCenterZ: number;
  interiorHeightM: number;
  defaultWidthM: number;
  minClearanceM: number;
  maxGrade: number;
  floorQuadCount: number;
  depressedOsmIds: number[];
  chains: TunnelDiagnosticChainSummary[];
  portals: TunnelDiagnosticPortal[];
  secondaryChains: TunnelDiagnosticSecondaryChain[];
  trenchWalls: TunnelDiagnosticTrenchWall[];
}

export interface MergedTunnelDiagnostics {
  interiorHeightM: number;
  defaultWidthM: number;
  minClearanceM: number;
  maxGrade: number;
  totalFloorQuads: number;
  depressedOsmIds: Set<number>;
  chains: TunnelDiagnosticChainSummary[];
  portals: TunnelDiagnosticPortal[];
  secondaryChains: TunnelDiagnosticSecondaryChain[];
  trenchWalls: TunnelDiagnosticTrenchWall[];
  sourceTileKeys: string[];
}

export interface TunnelFilterRoadLike {
  osmId: number;
  tunnel?: boolean;
  layer?: number;
}

function round2(v: number): number {
  return Math.round(v * 100) * 0.01;
}

function round3(v: number): number {
  return Math.round(v * 1000) * 0.001;
}

function round4(v: number): number {
  return Math.round(v * 10000) * 0.0001;
}

/** Returns true for closed tunnels (`tunnel=true`), negative-layer roads (`layer<0`), or open depressed/trench roads. */
export function isTunnelOrDepressedRoad(
  road: TunnelFilterRoadLike,
  depressedOsmIds?: ReadonlySet<number> | null
): boolean {
  if (road.tunnel) return true;
  if ((road.layer ?? 0) < 0) return true;
  if (depressedOsmIds && depressedOsmIds.has(road.osmId)) return true;
  return false;
}

export function classifyTunnelRoadTag(
  road: TunnelFilterRoadLike & { roadClass?: number },
  depressedOsmIds?: ReadonlySet<number> | null
): 'TUNEL-VEH' | 'TUNEL-RMP' | 'TUNEL-PED' | 'DEPRIMIDO' | 'CAPA<0' {
  if (road.tunnel) {
    const cls = road.roadClass ?? 3;
    if (cls <= 3) return 'TUNEL-VEH';
    if (cls === 4) return 'TUNEL-RMP';
    return 'TUNEL-PED';
  }
  if (depressedOsmIds && depressedOsmIds.has(road.osmId)) return 'DEPRIMIDO';
  return 'CAPA<0';
}

function serializeSecondaryChain(chain: TunnelChain): TunnelDiagnosticSecondaryChain {
  const osmSet = new Set<number>();
  const polylinesXZ: number[][] = [];
  for (let i = 0; i < chain.orderedSegments.length; i++) {
    const cs = chain.orderedSegments[i];
    const seg = cs.segment;
    osmSet.add(seg.osmId);
    const n = seg.xs.length;
    if (n < 2) continue;
    const stride = n > 48 ? Math.ceil(n / 48) : 1;
    const packed: number[] = [];
    if (cs.forward) {
      for (let k = 0; k < n; k += stride) {
        packed.push(round2(seg.xs[k]), round2(seg.zs[k]));
      }
      if ((n - 1) % stride !== 0) {
        packed.push(round2(seg.xs[n - 1]), round2(seg.zs[n - 1]));
      }
    } else {
      for (let k = n - 1; k >= 0; k -= stride) {
        packed.push(round2(seg.xs[k]), round2(seg.zs[k]));
      }
      if ((n - 1) % stride !== 0) {
        packed.push(round2(seg.xs[0]), round2(seg.zs[0]));
      }
    }
    if (packed.length >= 4) polylinesXZ.push(packed);
  }
  return {
    id: chain.id,
    category: chain.category,
    segmentCount: chain.segments.length,
    totalLengthM: round2(chain.totalLengthM),
    maxWidthM: round2(chain.maxWidthM),
    minLayer: chain.minLayer,
    isClosedLoop: chain.isClosedLoop,
    osmIds: Array.from(osmSet).sort((a, b) => a - b),
    polylinesXZ,
  };
}

export interface BuildTileTunnelDiagnosticsInput {
  tileKey: string;
  tileCenterX: number;
  tileCenterZ: number;
  expTunnels: SolveTileTunnelsResult | null;
  expTunnelGeom: BuildTunnelGeometryResult | null;
  depressedOsmIds: Iterable<number>;
  wallPolylines: ReadonlyArray<RetainingWallPolyline>;
}

/**
 * Builds a compact, JSON-serializable tunnel/depressed diagnostics payload for an
 * experimental near tile. Returns `null` if there is nothing tunnel/depressed-related.
 */
export function buildTileTunnelDiagnostics(
  input: BuildTileTunnelDiagnosticsInput
): TileTunnelDiagnostics | null {
  const {
    tileKey,
    tileCenterX,
    tileCenterZ,
    expTunnels,
    expTunnelGeom,
    wallPolylines,
  } = input;

  const depressedSet = new Set<number>();
  for (const id of input.depressedOsmIds) {
    if (Number.isFinite(id)) depressedSet.add(id);
  }

  const chains: TunnelDiagnosticChainSummary[] = [];
  const portalYLookup = new Map<string, number>();

  if (expTunnels) {
    for (let i = 0; i < expTunnels.profilesTouchingTile.length; i++) {
      const prof = expTunnels.profilesTouchingTile[i];
      const pts = prof.points;
      if (pts.length === 0) continue;
      let minY = Infinity;
      let maxY = -Infinity;
      let minTerY = Infinity;
      let maxTerY = -Infinity;
      let maxClr = -Infinity;
      const packedPoints: number[] = [];
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k];
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (p.terrainY < minTerY) minTerY = p.terrainY;
        if (p.terrainY > maxTerY) maxTerY = p.terrainY;
        if (p.clearanceM > maxClr) maxClr = p.clearanceM;
        packedPoints.push(
          round2(p.x),
          round2(p.z),
          round2(p.s),
          round2(p.y),
          round2(p.terrainY),
          round2(p.clearanceM),
          p.isPortal ? 1 : 0
        );
      }
      const portalYs: Record<string, number> = {};
      for (const [pid, py] of Object.entries(prof.portalYs)) {
        const rounded = round2(py);
        portalYs[pid] = rounded;
        portalYLookup.set(pid, rounded);
      }
      const totalLengthM = pts[pts.length - 1].s - pts[0].s;
      chains.push({
        chainId: prof.chainId,
        category: prof.category,
        totalLengthM: round2(totalLengthM),
        minClearanceM: round2(prof.minClearanceM),
        maxClearanceM: round2(Number.isFinite(maxClr) ? maxClr : 0),
        maxGrade: round4(prof.maxGrade),
        meetsClearance: prof.meetsClearance,
        minY: round2(Number.isFinite(minY) ? minY : 0),
        maxY: round2(Number.isFinite(maxY) ? maxY : 0),
        minTerrainY: round2(Number.isFinite(minTerY) ? minTerY : 0),
        maxTerrainY: round2(Number.isFinite(maxTerY) ? maxTerY : 0),
        portalYs,
        warnings: [...prof.warnings],
        packedPoints,
      });
    }
  }

  const portals: TunnelDiagnosticPortal[] = [];
  if (expTunnels) {
    for (let i = 0; i < expTunnels.portalsInTile.length; i++) {
      const p = expTunnels.portalsInTile[i];
      let terrainY: number | null = null;
      const prof = expTunnels.profilesTouchingTile.find((pr) => pr.chainId === p.chainId);
      if (prof && prof.points.length > 0) {
        let bestD2 = Infinity;
        for (let k = 0; k < prof.points.length; k++) {
          const pt = prof.points[k];
          const dx = pt.x - p.x;
          const dz = pt.z - p.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            terrainY = round2(pt.terrainY);
          }
        }
      }
      const solvedY = portalYLookup.has(p.id) ? (portalYLookup.get(p.id) ?? null) : null;
      portals.push({
        id: p.id,
        chainId: p.chainId,
        x: round2(p.x),
        z: round2(p.z),
        dirX: round3(p.dirX),
        dirZ: round3(p.dirZ),
        rightX: round3(p.rightX),
        rightZ: round3(p.rightZ),
        widthM: round2(p.widthM),
        outerKind: p.outerKind,
        ...(p.outerSegmentId ? { outerSegmentId: p.outerSegmentId } : {}),
        solvedY,
        terrainY,
      });
    }
  }

  const secondaryChains: TunnelDiagnosticSecondaryChain[] = [];
  if (expTunnels) {
    for (let i = 0; i < expTunnels.rampOrParkingChains.length; i++) {
      secondaryChains.push(serializeSecondaryChain(expTunnels.rampOrParkingChains[i]));
    }
    for (let i = 0; i < expTunnels.pedestrianChains.length; i++) {
      secondaryChains.push(serializeSecondaryChain(expTunnels.pedestrianChains[i]));
    }
  }

  const trenchWalls: TunnelDiagnosticTrenchWall[] = [];
  for (let i = 0; i < wallPolylines.length; i++) {
    const wp = wallPolylines[i];
    if (!wp.isTrench) continue;
    const n = wp.xs.length;
    if (n < 2) continue;
    let minH = Infinity;
    let maxH = -Infinity;
    const stride = n > 40 ? Math.ceil(n / 40) : 1;
    const packedVerts: number[] = [];
    for (let k = 0; k < n; k++) {
      const h = wp.yTops[k] - wp.yBots[k];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      if (k % stride === 0 || k === n - 1) {
        packedVerts.push(
          round2(tileCenterX + wp.xs[k]),
          round2(tileCenterZ + wp.zs[k]),
          round2(wp.yBots[k]),
          round2(wp.yTops[k])
        );
      }
    }
    trenchWalls.push({
      kind: wp.kind,
      closed: wp.closed,
      lengthM: round2(wp.lengthM),
      minHeightM: round2(Number.isFinite(minH) ? minH : 0),
      maxHeightM: round2(Number.isFinite(maxH) ? maxH : 0),
      sourceRoadOsmIds: [...wp.sourceRoadOsmIds].sort((a, b) => a - b),
      packedVerts,
    });
  }

  const floorQuadCount = expTunnelGeom ? Math.floor(expTunnelGeom.floorQuads.length / 12) : 0;
  if (
    chains.length === 0 &&
    portals.length === 0 &&
    secondaryChains.length === 0 &&
    depressedSet.size === 0 &&
    trenchWalls.length === 0 &&
    floorQuadCount === 0
  ) {
    return null;
  }

  return {
    tileKey,
    tileCenterX: round2(tileCenterX),
    tileCenterZ: round2(tileCenterZ),
    interiorHeightM: DEFAULT_TUNNEL_INTERIOR_HEIGHT_M,
    defaultWidthM: DEFAULT_TUNNEL_WIDTH_M,
    minClearanceM: TUNNEL_MIN_CLEARANCE_M,
    maxGrade: TUNNEL_MAX_GRADE,
    floorQuadCount,
    depressedOsmIds: Array.from(depressedSet).sort((a, b) => a - b),
    chains,
    portals,
    secondaryChains,
    trenchWalls,
  };
}

export function unpackTunnelChainPoints(chain: TunnelDiagnosticChainSummary): TunnelDiagnosticPoint[] {
  const out: TunnelDiagnosticPoint[] = [];
  const p = chain.packedPoints;
  for (let i = 0; i + 6 < p.length; i += 7) {
    out.push({
      x: p[i],
      z: p[i + 1],
      s: p[i + 2],
      y: p[i + 3],
      terrainY: p[i + 4],
      clearanceM: p[i + 5],
      isPortal: p[i + 6] !== 0,
    });
  }
  return out;
}

export function mergeTileTunnelDiagnostics(
  tiles: ReadonlyArray<TileTunnelDiagnostics> | undefined,
  zoneBBox?: { minX: number; maxX: number; minZ: number; maxZ: number } | null
): MergedTunnelDiagnostics {
  const depressedOsmIds = new Set<number>();
  const chainMap = new Map<string, TunnelDiagnosticChainSummary>();
  const portalMap = new Map<string, TunnelDiagnosticPortal>();
  const secondaryMap = new Map<string, TunnelDiagnosticSecondaryChain>();
  const trenchWalls: TunnelDiagnosticTrenchWall[] = [];
  const trenchDedup = new Set<string>();
  const sourceTileKeys: string[] = [];
  let totalFloorQuads = 0;

  const overlapsZoneXZ = (minX: number, maxX: number, minZ: number, maxZ: number): boolean => {
    if (!zoneBBox) return true;
    return maxX >= zoneBBox.minX && minX <= zoneBBox.maxX && maxZ >= zoneBBox.minZ && minZ <= zoneBBox.maxZ;
  };

  const computePackedChainBBox = (
    c: TunnelDiagnosticChainSummary
  ): { minX: number; maxX: number; minZ: number; maxZ: number } | null => {
    if (c.packedPoints.length < 7) return null;
    let mnX = Infinity;
    let mxX = -Infinity;
    let mnZ = Infinity;
    let mxZ = -Infinity;
    for (let k = 0; k + 6 < c.packedPoints.length; k += 7) {
      const x = c.packedPoints[k];
      const z = c.packedPoints[k + 1];
      if (x < mnX) mnX = x;
      if (x > mxX) mxX = x;
      if (z < mnZ) mnZ = z;
      if (z > mxZ) mxZ = z;
    }
    return { minX: mnX, maxX: mxX, minZ: mnZ, maxZ: mxZ };
  };

  const extractChainOsmSig = (chainId: string): string => {
    const parts = chainId.split(':');
    return parts.length >= 4 ? `${parts[1]}:${parts[3]}` : chainId;
  };

  const bboxesOverlap = (
    a: { minX: number; maxX: number; minZ: number; maxZ: number },
    b: { minX: number; maxX: number; minZ: number; maxZ: number }
  ): boolean => a.maxX >= b.minX && a.minX <= b.maxX && a.maxZ >= b.minZ && a.minZ <= b.maxZ;

  const chainBBoxMap = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number } | null>();
  const secondaryBBoxMap = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number } | null>();

  if (tiles) {
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      sourceTileKeys.push(t.tileKey);
      totalFloorQuads += t.floorQuadCount;
      for (const id of t.depressedOsmIds) depressedOsmIds.add(id);

      for (const c of t.chains) {
        if (chainMap.has(c.chainId)) continue;
        const cBox = computePackedChainBBox(c);
        if (zoneBBox && cBox && !overlapsZoneXZ(cBox.minX, cBox.maxX, cBox.minZ, cBox.maxZ)) continue;

        const osmSig = extractChainOsmSig(c.chainId);
        let replacedKey: string | null = null;
        let shadowed = false;
        for (const [ek, ec] of chainMap) {
          if (extractChainOsmSig(ek) !== osmSig) continue;
          const eBox = chainBBoxMap.get(ek) ?? null;
          if (cBox && eBox && !bboxesOverlap(cBox, eBox)) continue;
          const cPortals = Object.keys(c.portalYs).length;
          const ePortals = Object.keys(ec.portalYs).length;
          if (cPortals > ePortals || (cPortals === ePortals && c.totalLengthM > ec.totalLengthM)) {
            replacedKey = ek;
          } else {
            shadowed = true;
          }
          break;
        }
        if (shadowed) continue;
        if (replacedKey) {
          chainMap.delete(replacedKey);
          chainBBoxMap.delete(replacedKey);
        }
        chainMap.set(c.chainId, c);
        chainBBoxMap.set(c.chainId, cBox);
      }

      for (const p of t.portals) {
        if (portalMap.has(p.id)) continue;
        if (zoneBBox && !overlapsZoneXZ(p.x, p.x, p.z, p.z)) continue;
        portalMap.set(p.id, p);
      }

      for (const sc of t.secondaryChains) {
        if (secondaryMap.has(sc.id)) continue;
        let sBox: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
        if (sc.polylinesXZ.length > 0) {
          let mnX = Infinity;
          let mxX = -Infinity;
          let mnZ = Infinity;
          let mxZ = -Infinity;
          for (const pl of sc.polylinesXZ) {
            for (let k = 0; k + 1 < pl.length; k += 2) {
              const x = pl[k];
              const z = pl[k + 1];
              if (x < mnX) mnX = x;
              if (x > mxX) mxX = x;
              if (z < mnZ) mnZ = z;
              if (z > mxZ) mxZ = z;
            }
          }
          sBox = { minX: mnX, maxX: mxX, minZ: mnZ, maxZ: mxZ };
          if (zoneBBox && !overlapsZoneXZ(mnX, mxX, mnZ, mxZ)) continue;
        }

        const scSig = `${sc.category}:${sc.osmIds.join(',')}`;
        let replacedKey: string | null = null;
        let shadowed = false;
        for (const [ek, es] of secondaryMap) {
          if (`${es.category}:${es.osmIds.join(',')}` !== scSig) continue;
          const eBox = secondaryBBoxMap.get(ek) ?? null;
          if (sBox && eBox && !bboxesOverlap(sBox, eBox)) continue;
          if (sc.totalLengthM > es.totalLengthM) {
            replacedKey = ek;
          } else {
            shadowed = true;
          }
          break;
        }
        if (shadowed) continue;
        if (replacedKey) {
          secondaryMap.delete(replacedKey);
          secondaryBBoxMap.delete(replacedKey);
        }
        secondaryMap.set(sc.id, sc);
        secondaryBBoxMap.set(sc.id, sBox);
      }

      for (const tw of t.trenchWalls) {
        if (tw.packedVerts.length < 8) continue;
        let mnX = Infinity;
        let mxX = -Infinity;
        let mnZ = Infinity;
        let mxZ = -Infinity;
        for (let k = 0; k + 3 < tw.packedVerts.length; k += 4) {
          const x = tw.packedVerts[k];
          const z = tw.packedVerts[k + 1];
          if (x < mnX) mnX = x;
          if (x > mxX) mxX = x;
          if (z < mnZ) mnZ = z;
          if (z > mxZ) mxZ = z;
        }
        if (zoneBBox && !overlapsZoneXZ(mnX, mxX, mnZ, mxZ)) continue;
        const sig = `${tw.sourceRoadOsmIds.join(',')}|${tw.lengthM.toFixed(1)}|${tw.packedVerts[0].toFixed(1)},${tw.packedVerts[1].toFixed(1)}`;
        if (trenchDedup.has(sig)) continue;
        trenchDedup.add(sig);
        trenchWalls.push(tw);
      }
    }
  }

  return {
    interiorHeightM: DEFAULT_TUNNEL_INTERIOR_HEIGHT_M,
    defaultWidthM: DEFAULT_TUNNEL_WIDTH_M,
    minClearanceM: TUNNEL_MIN_CLEARANCE_M,
    maxGrade: TUNNEL_MAX_GRADE,
    totalFloorQuads,
    depressedOsmIds,
    chains: Array.from(chainMap.values()).sort((a, b) => a.chainId.localeCompare(b.chainId)),
    portals: Array.from(portalMap.values()).sort((a, b) => a.id.localeCompare(b.id)),
    secondaryChains: Array.from(secondaryMap.values()).sort((a, b) => a.id.localeCompare(b.id)),
    trenchWalls,
    sourceTileKeys: sourceTileKeys.sort(),
  };
}

export function formatTunnelChainDumpLine(chain: TunnelDiagnosticChainSummary): string {
  const pts = unpackTunnelChainPoints(chain);
  const sampleIdx = new Set<number>();
  if (pts.length > 0) {
    sampleIdx.add(0);
    if (pts.length > 2) sampleIdx.add(Math.floor(pts.length * 0.25));
    if (pts.length > 1) sampleIdx.add(Math.floor(pts.length * 0.5));
    if (pts.length > 3) sampleIdx.add(Math.floor(pts.length * 0.75));
    sampleIdx.add(pts.length - 1);
  }
  const samples = Array.from(sampleIdx)
    .sort((a, b) => a - b)
    .map((idx) => {
      const p = pts[idx];
      return `s${p.s.toFixed(0)}:(${p.x.toFixed(1)},${p.z.toFixed(1)} y=${p.y.toFixed(1)} ter=${p.terrainY.toFixed(1)} clr=${p.clearanceM.toFixed(1)}${p.isPortal ? 'P' : ''})`;
    })
    .join(' ');
  const portalStr = Object.entries(chain.portalYs)
    .map(([pid, py]) => `${pid}=${py.toFixed(1)}`)
    .join(',');
  const warnStr = chain.warnings.length > 0 ? ` WARN=[${chain.warnings.join(';')}]` : '';
  return (
    `[${chain.category}] ${chain.chainId} len=${chain.totalLengthM.toFixed(1)}m pts=${pts.length} ` +
    `y=${chain.minY.toFixed(1)}..${chain.maxY.toFixed(1)} ter=${chain.minTerrainY.toFixed(1)}..${chain.maxTerrainY.toFixed(1)} ` +
    `clr=${chain.minClearanceM.toFixed(1)}..${chain.maxClearanceM.toFixed(1)}m ` +
    `maxGrd=${(chain.maxGrade * 100).toFixed(1)}% ok=${chain.meetsClearance ? 'SI' : 'NO'} ` +
    `portals={${portalStr}}${warnStr} | ${samples}`
  );
}

export function formatTunnelPortalDumpLine(tag: string, portal: TunnelDiagnosticPortal): string {
  const sy = portal.solvedY !== null ? portal.solvedY.toFixed(2) : '?';
  const ty = portal.terrainY !== null ? portal.terrainY.toFixed(2) : '?';
  const diff =
    portal.solvedY !== null && portal.terrainY !== null
      ? `${(portal.solvedY - portal.terrainY >= 0 ? '+' : '')}${(portal.solvedY - portal.terrainY).toFixed(2)}m`
      : '?';
  const outer = portal.outerSegmentId ? `${portal.outerKind}(${portal.outerSegmentId})` : portal.outerKind;
  return (
    `${tag} id=${portal.id} chain=${portal.chainId} pos=(${portal.x.toFixed(1)},${portal.z.toFixed(1)}) ` +
    `inDir=(${portal.dirX.toFixed(2)},${portal.dirZ.toFixed(2)}) w=${portal.widthM.toFixed(1)}m ` +
    `outer=${outer} y=${sy} ter=${ty} Δ=${diff}`
  );
}

export function formatSecondaryTunnelChainDumpLine(chain: TunnelDiagnosticSecondaryChain): string {
  return (
    `[${chain.category}] ${chain.id} segs=${chain.segmentCount} len=${chain.totalLengthM.toFixed(1)}m ` +
    `maxW=${chain.maxWidthM.toFixed(1)}m minL=${chain.minLayer} loop=${chain.isClosedLoop ? 1 : 0} ` +
    `osm=[${chain.osmIds.join(',')}] (sin malla 3D)`
  );
}

export function formatTrenchWallDumpLine(wall: TunnelDiagnosticTrenchWall, idx: number): string {
  const v = wall.packedVerts;
  const start = v.length >= 4 ? `(${v[0].toFixed(1)},${v[1].toFixed(1)} y=${v[2].toFixed(1)}..${v[3].toFixed(1)})` : '?';
  const end =
    v.length >= 8
      ? `(${v[v.length - 4].toFixed(1)},${v[v.length - 3].toFixed(1)} y=${v[v.length - 2].toFixed(1)}..${v[v.length - 1].toFixed(1)})`
      : start;
  return (
    `TW${idx + 1} kind=${wall.kind} len=${wall.lengthM.toFixed(1)}m h=${wall.minHeightM.toFixed(1)}..${wall.maxHeightM.toFixed(1)}m ` +
    `osm=[${wall.sourceRoadOsmIds.join(',')}] ${start}->${end}`
  );
}
