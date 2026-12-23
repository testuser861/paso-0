import type { AburraManifest, DecodedHeightGrid, RenderRoad, TileData } from './types';

export const LAB_EDIT_FORMAT_VERSION = 1;
export const LAB_EDIT_BASE_MAP_VERSION = 'aburra-v1';

export type RoadClassId = 0 | 1 | 2 | 3 | 4 | 5;

export interface LabWorldPoint {
  x: number;
  z: number;
  /** Optional explicit world game-Y elevation (relative to heightBase). If omitted, follows terrain/auto-grade. */
  y?: number;
}

export interface LabNewRoadEdit {
  /** Stable unique ID scoped to owning tile, e.g. "lab_22_40_1". */
  id: string;
  /** Deterministic negative numeric osmId used inside RenderRoad so it never collides with OSM IDs. */
  numericId: number;
  roadClass: RoadClassId;
  widthM: number;
  oneway: -1 | 0 | 1;
  name: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  sidewalkLeft: boolean;
  sidewalkRight: boolean;
  /** World-space vertices (meters). Always stored in world coords so cross-border roads stay continuous. */
  points: LabWorldPoint[];
  /** Optional elevation offset relative to terrain (meters, PageUp/PageDown). */
  elevationOffsetM?: number;
  enabled: boolean;
  summary: string;
}

export interface LabRoadPatchFields {
  roadClass?: RoadClassId;
  widthM?: number;
  oneway?: -1 | 0 | 1;
  name?: string;
  bridge?: boolean;
  tunnel?: boolean;
  layer?: number;
  sidewalkLeft?: boolean;
  sidewalkRight?: boolean;
  /** Full replacement world points when geometry/nodes were moved, split, curved, or elevated. */
  points?: LabWorldPoint[];
  /** Partial per-vertex overrides (index -> world point delta/replacement) when only specific nodes changed. */
  nodeOverrides?: Record<string, LabWorldPoint>;
}

export interface LabModifiedRoadEdit {
  osmId: number;
  /** Human-readable reference label (e.g. "351476441" or "lab_22_40_1"). */
  label: string;
  changes: LabRoadPatchFields;
  /** Original summary description for readability. */
  summary: string;
  enabled: boolean;
}

export interface LabDeletedRoadEdit {
  osmId: number;
  label: string;
  summary: string;
  enabled: boolean;
}

export interface LabTerrainCellEdit {
  /** Grid index row (0..samplesPerSide-1) inside the owning tile. */
  row: number;
  /** Grid index col (0..samplesPerSide-1) inside the owning tile. */
  col: number;
  /** New elevation in integer decimeters relative to heightBase. */
  heightDm: number;
}

export interface LabTerrainEditBatch {
  id: string;
  kind: 'raise' | 'lower' | 'flatten' | 'smooth';
  cells: LabTerrainCellEdit[];
  summary: string;
  enabled: boolean;
}

export interface TileEditFile {
  version: typeof LAB_EDIT_FORMAT_VERSION;
  tileId: string;
  baseMapVersion: string;
  newRoads: LabNewRoadEdit[];
  deletedRoadIds: LabDeletedRoadEdit[];
  modifiedRoads: LabModifiedRoadEdit[];
  terrainEdits: LabTerrainEditBatch[];
  /** Human-readable Spanish summary lines mirroring all enabled changes. */
  summaries: string[];
}

export type LabEditsMap = Map<string, TileEditFile>;

export interface ApplyEditsResult {
  tile: TileData;
  grid: DecodedHeightGrid;
  hasEdits: boolean;
  sidewalkOverrides: Map<number, { left: boolean; right: boolean }>;
  editedOsmIds: Set<number>;
}

export interface TileChangeCounts {
  newRoads: number;
  modifiedRoads: number;
  deletedRoads: number;
  terrainEdits: number;
  total: number;
}

export interface ExportedTileFileEntry {
  tileId: string;
  fileName: string;
  json: string;
  counts: TileChangeCounts;
  dirty: boolean;
}

export function parseTileKey(key: string): { ix: number; iz: number } | null {
  const m = /^(-?\d+)_(-?\d+)$/.exec(key.trim());
  if (!m) return null;
  const ix = Number(m[1]);
  const iz = Number(m[2]);
  if (!Number.isInteger(ix) || !Number.isInteger(iz)) return null;
  return { ix, iz };
}

export function getNeighborTileKeys(tileKey: string): string[] {
  const parsed = parseTileKey(tileKey);
  if (!parsed) return [];
  const keys: string[] = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dz === 0) continue;
      keys.push(`${parsed.ix + dx}_${parsed.iz + dz}`);
    }
  }
  return keys;
}

export function getTileAndNeighborKeys(tileKey: string): string[] {
  const parsed = parseTileKey(tileKey);
  if (!parsed) return [tileKey];
  const keys: string[] = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      keys.push(`${parsed.ix + dx}_${parsed.iz + dz}`);
    }
  }
  return keys;
}

/** Deterministic FNV-1a 32-bit hash returning a strictly negative safe integer for lab road IDs. */
export function labRoadIdToNumericOsmId(labId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < labId.length; i++) {
    h ^= labId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Keep strictly negative and non-zero within safe signed 32-bit range so serialization is exact.
  const mag = (h & 0x3fffffff) || 1;
  return -mag;
}

export function createEmptyTileEditFile(
  tileId: string,
  baseMapVersion = LAB_EDIT_BASE_MAP_VERSION
): TileEditFile {
  return {
    version: LAB_EDIT_FORMAT_VERSION,
    tileId,
    baseMapVersion,
    newRoads: [],
    deletedRoadIds: [],
    modifiedRoads: [],
    terrainEdits: [],
    summaries: [],
  };
}

export function rebuildEditFileSummaries(file: TileEditFile): TileEditFile {
  const summaries: string[] = [];
  for (const r of file.newRoads) {
    if (r.enabled) summaries.push(r.summary);
  }
  for (const d of file.deletedRoadIds) {
    if (d.enabled) summaries.push(d.summary);
  }
  for (const m of file.modifiedRoads) {
    if (m.enabled) summaries.push(m.summary);
  }
  for (const t of file.terrainEdits) {
    if (t.enabled) summaries.push(t.summary);
  }
  return { ...file, summaries };
}

export function cloneTileEditFile(file: TileEditFile): TileEditFile {
  return {
    version: file.version,
    tileId: file.tileId,
    baseMapVersion: file.baseMapVersion,
    newRoads: file.newRoads.map((r) => ({
      ...r,
      points: r.points.map((p) => ({ ...p })),
    })),
    deletedRoadIds: file.deletedRoadIds.map((d) => ({ ...d })),
    modifiedRoads: file.modifiedRoads.map((m) => ({
      ...m,
      changes: {
        ...m.changes,
        points: m.changes.points ? m.changes.points.map((p) => ({ ...p })) : undefined,
        nodeOverrides: m.changes.nodeOverrides
          ? Object.fromEntries(
              Object.entries(m.changes.nodeOverrides).map(([k, v]) => [k, { ...v }])
            )
          : undefined,
      },
    })),
    terrainEdits: file.terrainEdits.map((t) => ({
      ...t,
      cells: t.cells.map((c) => ({ ...c })),
    })),
    summaries: file.summaries.slice(),
  };
}

export function hasActiveEditsInFile(file: TileEditFile | undefined | null): boolean {
  if (!file) return false;
  return (
    file.newRoads.some((r) => r.enabled) ||
    file.deletedRoadIds.some((d) => d.enabled) ||
    file.modifiedRoads.some((m) => m.enabled) ||
    file.terrainEdits.some((t) => t.enabled)
  );
}

/**
 * Computes a short deterministic hash covering a tile and its 8 neighbors.
 * Returns '' (empty string) when NO active edits exist in this tile or its 8 neighbors,
 * guaranteeing 100% unchanged geometry cache keys for unpatched areas.
 */
export function computeTileEditHash(
  tileKey: string,
  editsMap: LabEditsMap | null | undefined
): string {
  if (!editsMap || editsMap.size === 0) return '';
  const scopeKeys = getTileAndNeighborKeys(tileKey);
  let anyActive = false;
  let h = 0x811c9dc5;
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (let i = 0; i < scopeKeys.length; i++) {
    const k = scopeKeys[i];
    const file = editsMap.get(k);
    if (!hasActiveEditsInFile(file)) continue;
    anyActive = true;
    mixStr(`|${k}:`);
    for (const r of file!.newRoads) {
      if (!r.enabled) continue;
      mixStr(`N${r.id}:${r.roadClass}:${r.widthM}:${r.bridge ? 1 : 0}:${r.tunnel ? 1 : 0}:${r.layer}:${r.sidewalkLeft ? 1 : 0}${r.sidewalkRight ? 1 : 0}:`);
      for (const p of r.points) {
        mixStr(`${Math.round(p.x * 10)},${Math.round(p.z * 10)},${p.y !== undefined ? Math.round(p.y * 10) : '_'};`);
      }
    }
    for (const d of file!.deletedRoadIds) {
      if (!d.enabled) continue;
      mixStr(`D${d.osmId};`);
    }
    for (const m of file!.modifiedRoads) {
      if (!m.enabled) continue;
      mixStr(`M${m.osmId}:${JSON.stringify(m.changes)};`);
    }
    for (const t of file!.terrainEdits) {
      if (!t.enabled) continue;
      mixStr(`T${t.id}:${t.cells.length}:`);
      for (const c of t.cells) {
        mixStr(`${c.row},${c.col},${c.heightDm};`);
      }
    }
  }
  return anyActive ? h.toString(36) : '';
}

/**
 * Clips a polyline in world coordinates to an axis-aligned rectangle [minX..maxX, minZ..maxZ]
 * using Cohen–Sutherland segment clipping while interpolating exact elevation Y at clipped ends.
 * Returning exact world-clipped sub-polylines guarantees continuity and identical elevation
 * on both sides of a tile border.
 */
function clipWorldPolylineToRect(
  points: ReadonlyArray<LabWorldPoint>,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): LabWorldPoint[][] {
  if (points.length < 2) return [];

  const INSIDE = 0;
  const LEFT = 1;
  const RIGHT = 2;
  const BOTTOM = 4;
  const TOP = 8;

  const outCode = (x: number, z: number): number => {
    let code = INSIDE;
    if (x < minX) code |= LEFT;
    else if (x > maxX) code |= RIGHT;
    if (z < minZ) code |= BOTTOM;
    else if (z > maxZ) code |= TOP;
    return code;
  };

  const clipSegment = (a: LabWorldPoint, b: LabWorldPoint): [LabWorldPoint, LabWorldPoint] | null => {
    let x0 = a.x;
    let z0 = a.z;
    let y0 = a.y;
    let x1 = b.x;
    let z1 = b.z;
    let y1 = b.y;
    let c0 = outCode(x0, z0);
    let c1 = outCode(x1, z1);

    const hasY = y0 !== undefined && y1 !== undefined;
    const dxOrig = x1 - x0;
    const dzOrig = z1 - z0;
    const lerpYAt = (x: number, z: number): number | undefined => {
      if (!hasY) return undefined;
      const t =
        Math.abs(dxOrig) >= Math.abs(dzOrig)
          ? dxOrig !== 0
            ? (x - a.x) / dxOrig
            : 0
          : dzOrig !== 0
            ? (z - a.z) / dzOrig
            : 0;
      const clampedT = Math.max(0, Math.min(1, t));
      return a.y! + (b.y! - a.y!) * clampedT;
    };

    for (let iter = 0; iter < 16; iter++) {
      if ((c0 | c1) === 0) {
        return [
          { x: x0, z: z0, y: hasY ? y0 : a.y },
          { x: x1, z: z1, y: hasY ? y1 : b.y },
        ];
      }
      if ((c0 & c1) !== 0) return null;

      const out = c0 !== 0 ? c0 : c1;
      let x = 0;
      let z = 0;
      if (out & TOP) {
        z = maxZ;
        x = x0 + ((x1 - x0) * (maxZ - z0)) / (z1 - z0 || 1e-9);
      } else if (out & BOTTOM) {
        z = minZ;
        x = x0 + ((x1 - x0) * (minZ - z0)) / (z1 - z0 || 1e-9);
      } else if (out & RIGHT) {
        x = maxX;
        z = z0 + ((z1 - z0) * (maxX - x0)) / (x1 - x0 || 1e-9);
      } else {
        x = minX;
        z = z0 + ((z1 - z0) * (minX - x0)) / (x1 - x0 || 1e-9);
      }
      const ny = lerpYAt(x, z);
      if (out === c0) {
        x0 = x;
        z0 = z;
        y0 = ny;
        c0 = outCode(x0, z0);
      } else {
        x1 = x;
        z1 = z;
        y1 = ny;
        c1 = outCode(x1, z1);
      }
    }
    return null;
  };

  const runs: LabWorldPoint[][] = [];
  let current: LabWorldPoint[] | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const clipped = clipSegment(points[i], points[i + 1]);
    if (!clipped) {
      if (current && current.length >= 2) runs.push(current);
      current = null;
      continue;
    }
    const [pA, pB] = clipped;
    if (Math.hypot(pB.x - pA.x, pB.z - pA.z) < 0.05) continue;
    if (!current) {
      current = [pA, pB];
    } else {
      const prev = current[current.length - 1];
      if (Math.hypot(prev.x - pA.x, prev.z - pA.z) < 0.05) {
        current.push(pB);
      } else {
        if (current.length >= 2) runs.push(current);
        current = [pA, pB];
      }
    }
  }
  if (current && current.length >= 2) runs.push(current);
  return runs;
}

function worldPointsToRenderRoad(
  osmId: number,
  meta: {
    roadClass: number;
    widthM: number;
    oneway: -1 | 0 | 1;
    name: string;
    bridge: boolean;
    tunnel: boolean;
    layer: number;
  },
  pts: ReadonlyArray<LabWorldPoint>,
  tileCenterX: number,
  tileCenterZ: number,
  heightBase: number
): RenderRoad | null {
  if (pts.length < 2) return null;
  const ptsDm: number[] = [];
  let hasExplicitY = false;
  for (let i = 0; i < pts.length; i++) {
    ptsDm.push(Math.round((pts[i].x - tileCenterX) * 10));
    ptsDm.push(Math.round((pts[i].z - tileCenterZ) * 10));
    if (pts[i].y !== undefined && Number.isFinite(pts[i].y)) {
      hasExplicitY = true;
    }
  }
  const road: RenderRoad = {
    osmId,
    roadClass: meta.roadClass,
    widthM: meta.widthM,
    oneway: meta.oneway,
    name: meta.name,
    bridge: meta.bridge,
    tunnel: meta.tunnel,
    layer: meta.layer,
    ptsDm,
  };
  if (hasExplicitY) {
    const yDm: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      // Fallback to linear interpolation of nearest explicit Y when mixed
      let yVal = pts[i].y;
      if (yVal === undefined || !Number.isFinite(yVal)) {
        yVal = 0;
        let prevIdx = -1;
        let nextIdx = -1;
        for (let j = i - 1; j >= 0; j--) {
          if (pts[j].y !== undefined && Number.isFinite(pts[j].y)) {
            prevIdx = j;
            break;
          }
        }
        for (let j = i + 1; j < pts.length; j++) {
          if (pts[j].y !== undefined && Number.isFinite(pts[j].y)) {
            nextIdx = j;
            break;
          }
        }
        if (prevIdx >= 0 && nextIdx >= 0) {
          const t = (i - prevIdx) / (nextIdx - prevIdx);
          yVal = pts[prevIdx].y! + (pts[nextIdx].y! - pts[prevIdx].y!) * t;
        } else if (prevIdx >= 0) {
          yVal = pts[prevIdx].y!;
        } else if (nextIdx >= 0) {
          yVal = pts[nextIdx].y!;
        }
      }
      yDm.push(Math.round(yVal * 10));
    }
    // Note: RenderRoad.yDm is relative to heightBase. Store exact decimeters matching gameY = worldY.
    void heightBase;
    road.yDm = yDm;
  }
  return road;
}

/**
 * Applies edits from the target tile AND its 8 neighbors onto the tile data and height grid.
 * When no edits exist in the 3×3 neighborhood, returns exact original object references with `hasEdits: false`.
 */
export function applyEditsToTileData(
  tile: TileData,
  grid: DecodedHeightGrid,
  tileSizeM: number,
  editsMap: LabEditsMap | null | undefined
): ApplyEditsResult {
  const emptyOverrides = new Map<number, { left: boolean; right: boolean }>();
  const emptyIds = new Set<number>();
  if (!editsMap || editsMap.size === 0) {
    return { tile, grid, hasEdits: false, sidewalkOverrides: emptyOverrides, editedOsmIds: emptyIds };
  }

  const scopeKeys = getTileAndNeighborKeys(tile.id);
  const relevantFiles: TileEditFile[] = [];
  for (let i = 0; i < scopeKeys.length; i++) {
    const f = editsMap.get(scopeKeys[i]);
    if (f && hasActiveEditsInFile(f)) relevantFiles.push(f);
  }
  if (relevantFiles.length === 0) {
    return { tile, grid, hasEdits: false, sidewalkOverrides: emptyOverrides, editedOsmIds: emptyIds };
  }

  const deletedIds = new Set<number>();
  const modifiedMap = new Map<number, LabRoadPatchFields>();
  const sidewalkOverrides = new Map<number, { left: boolean; right: boolean }>();
  const editedOsmIds = new Set<number>();

  // Deterministic order: neighbors then own tile so own tile overrides if same road touched twice
  relevantFiles.sort((a, b) => {
    if (a.tileId === tile.id) return 1;
    if (b.tileId === tile.id) return -1;
    return a.tileId.localeCompare(b.tileId);
  });

  for (const file of relevantFiles) {
    for (const d of file.deletedRoadIds) {
      if (!d.enabled) continue;
      deletedIds.add(d.osmId);
      editedOsmIds.add(d.osmId);
    }
    for (const m of file.modifiedRoads) {
      if (!m.enabled) continue;
      const prev = modifiedMap.get(m.osmId) ?? {};
      const merged: LabRoadPatchFields = { ...prev, ...m.changes };
      if (prev.nodeOverrides || m.changes.nodeOverrides) {
        merged.nodeOverrides = { ...(prev.nodeOverrides ?? {}), ...(m.changes.nodeOverrides ?? {}) };
      }
      modifiedMap.set(m.osmId, merged);
      editedOsmIds.add(m.osmId);
      if (merged.sidewalkLeft !== undefined || merged.sidewalkRight !== undefined) {
        sidewalkOverrides.set(m.osmId, {
          left: merged.sidewalkLeft ?? true,
          right: merged.sidewalkRight ?? true,
        });
      }
    }
  }

  // Tile rect with a small 0.25m overlap margin to avoid floating point dropouts right on tile edges.
  const half = tileSizeM * 0.5;
  const minX = tile.centerX - half - 0.25;
  const maxX = tile.centerX + half + 0.25;
  const minZ = tile.centerZ - half - 0.25;
  const maxZ = tile.centerZ + half + 0.25;

  // Filter and patch existing roads in this tile
  const nextRoads: RenderRoad[] = [];
  let changedRoads = false;
  for (let i = 0; i < tile.renderRoads.length; i++) {
    const r = tile.renderRoads[i];
    if (deletedIds.has(r.osmId)) {
      changedRoads = true;
      continue;
    }
    const patch = modifiedMap.get(r.osmId);
    if (!patch) {
      nextRoads.push(r);
      continue;
    }
    changedRoads = true;
    const updated: RenderRoad = {
      ...r,
      ptsDm: r.ptsDm.slice(),
      yDm: r.yDm ? r.yDm.slice() : undefined,
      roadClass: patch.roadClass ?? r.roadClass,
      widthM: patch.widthM ?? r.widthM,
      oneway: patch.oneway ?? r.oneway,
      name: patch.name ?? r.name,
      bridge: patch.bridge ?? r.bridge,
      tunnel: patch.tunnel ?? r.tunnel,
      layer: patch.layer ?? r.layer,
    };
    if (patch.points && patch.points.length >= 2) {
      const runs = clipWorldPolylineToRect(patch.points, minX, maxX, minZ, maxZ);
      for (const run of runs) {
        const rebuilt = worldPointsToRenderRoad(
          updated.osmId,
          updated,
          run,
          tile.centerX,
          tile.centerZ,
          grid.heightBase
        );
        if (rebuilt) nextRoads.push(rebuilt);
      }
      continue;
    } else if (patch.nodeOverrides) {
      const count = updated.ptsDm.length >> 1;
      for (const [idxStr, wp] of Object.entries(patch.nodeOverrides)) {
        const idx = Number(idxStr);
        if (!Number.isInteger(idx) || idx < 0 || idx >= count) continue;
        updated.ptsDm[idx * 2] = Math.round((wp.x - tile.centerX) * 10);
        updated.ptsDm[idx * 2 + 1] = Math.round((wp.z - tile.centerZ) * 10);
        if (wp.y !== undefined && Number.isFinite(wp.y)) {
          if (!updated.yDm) {
            updated.yDm = new Array<number>(count).fill(Math.round(wp.y * 10));
          }
          updated.yDm[idx] = Math.round(wp.y * 10);
        }
      }
    }
    nextRoads.push(updated);
  }

  // Inject new roads from own tile AND any of the 8 neighbors intersecting this tile's rect

  for (const file of relevantFiles) {
    for (const nr of file.newRoads) {
      if (!nr.enabled || nr.points.length < 2) continue;
      if (deletedIds.has(nr.numericId)) continue;
      const patch = modifiedMap.get(nr.numericId);
      const effPts = patch?.points && patch.points.length >= 2 ? patch.points : nr.points.map((p) => ({ ...p }));
      if (!patch?.points && patch?.nodeOverrides) {
        for (const [idxStr, wp] of Object.entries(patch.nodeOverrides)) {
          const idx = Number(idxStr);
          if (Number.isInteger(idx) && idx >= 0 && idx < effPts.length) {
            effPts[idx] = { ...effPts[idx], ...wp };
          }
        }
      }
      const runs = clipWorldPolylineToRect(effPts, minX, maxX, minZ, maxZ);
      if (runs.length === 0) continue;
      changedRoads = true;
      const effMeta = {
        roadClass: patch?.roadClass ?? nr.roadClass,
        widthM: patch?.widthM ?? nr.widthM,
        oneway: patch?.oneway ?? nr.oneway,
        name: patch?.name ?? nr.name,
        bridge: patch?.bridge ?? nr.bridge,
        tunnel: patch?.tunnel ?? nr.tunnel,
        layer: patch?.layer ?? nr.layer,
      };
      sidewalkOverrides.set(nr.numericId, {
        left: patch?.sidewalkLeft ?? nr.sidewalkLeft,
        right: patch?.sidewalkRight ?? nr.sidewalkRight,
      });
      editedOsmIds.add(nr.numericId);
      for (const run of runs) {
        const rr = worldPointsToRenderRoad(
          nr.numericId,
          effMeta,
          run,
          tile.centerX,
          tile.centerZ,
          grid.heightBase
        );
        if (rr) nextRoads.push(rr);
      }
    }
  }

  // Apply terrain edits strictly clamped to this tile's own height grid
  const ownFile = editsMap.get(tile.id);
  let nextGrid = grid;
  let changedTerrain = false;
  if (ownFile && ownFile.terrainEdits.some((t) => t.enabled)) {
    const n = grid.samplesPerSide;
    const heightsDm = new Int16Array(grid.heightsDm);
    const heightsY = new Float32Array(grid.heightsY);
    for (const batch of ownFile.terrainEdits) {
      if (!batch.enabled) continue;
      for (const cell of batch.cells) {
        if (cell.row < 0 || cell.row >= n || cell.col < 0 || cell.col >= n) continue;
        const idx = cell.row * n + cell.col;
        const clampedDm = Math.max(-32768, Math.min(32767, Math.round(cell.heightDm)));
        heightsDm[idx] = clampedDm;
        heightsY[idx] = clampedDm * 0.1;
        changedTerrain = true;
      }
    }
    if (changedTerrain) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < heightsY.length; i++) {
        if (heightsY[i] < minY) minY = heightsY[i];
        if (heightsY[i] > maxY) maxY = heightsY[i];
      }
      nextGrid = {
        ...grid,
        heightsDm,
        heightsY,
        minGameY: Number.isFinite(minY) ? minY : grid.minGameY,
        maxGameY: Number.isFinite(maxY) ? maxY : grid.maxGameY,
      };
    }
  }

  if (!changedRoads && !changedTerrain) {
    return { tile, grid, hasEdits: false, sidewalkOverrides, editedOsmIds };
  }

  const nextTile: TileData = changedRoads ? { ...tile, renderRoads: nextRoads } : tile;
  return {
    tile: nextTile,
    grid: nextGrid,
    hasEdits: true,
    sidewalkOverrides,
    editedOsmIds,
  };
}

/**
 * Validates and parses a user-uploaded or server-loaded `<tile>.json` edit file.
 */
export function parseTileEditFileJson(raw: unknown): { ok: true; file: TileEditFile } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'El archivo no contiene un objeto JSON válido.' };
  }
  const obj = raw as Partial<TileEditFile>;
  if (obj.version !== LAB_EDIT_FORMAT_VERSION) {
    return { ok: false, error: `Versión de formato no compatible (${String(obj.version)}). Se esperaba ${LAB_EDIT_FORMAT_VERSION}.` };
  }
  if (typeof obj.tileId !== 'string' || !parseTileKey(obj.tileId)) {
    return { ok: false, error: 'El campo "tileId" es inválido (debe ser como "22_40").' };
  }
  const newRoads: LabNewRoadEdit[] = Array.isArray(obj.newRoads)
    ? obj.newRoads.filter((r): r is LabNewRoadEdit =>
        Boolean(r && typeof r.id === 'string' && Array.isArray(r.points) && r.points.length >= 2)
      ).map((r) => ({
        ...r,
        numericId: typeof r.numericId === 'number' && r.numericId !== 0 ? r.numericId : labRoadIdToNumericOsmId(r.id),
        enabled: r.enabled !== false,
        sidewalkLeft: r.sidewalkLeft !== false,
        sidewalkRight: r.sidewalkRight !== false,
        bridge: Boolean(r.bridge),
        tunnel: Boolean(r.tunnel),
        layer: typeof r.layer === 'number' ? r.layer : 0,
        oneway: r.oneway === 1 || r.oneway === -1 ? r.oneway : 0,
        name: typeof r.name === 'string' ? r.name : '',
        summary: typeof r.summary === 'string' ? r.summary : `Nueva vía ${r.id}`,
      }))
    : [];
  const deletedRoadIds: LabDeletedRoadEdit[] = Array.isArray(obj.deletedRoadIds)
    ? obj.deletedRoadIds.filter((d): d is LabDeletedRoadEdit => Boolean(d && typeof d.osmId === 'number')).map((d) => ({
        osmId: d.osmId,
        label: typeof d.label === 'string' ? d.label : String(d.osmId),
        summary: typeof d.summary === 'string' ? d.summary : `Vía ${d.osmId} borrada`,
        enabled: d.enabled !== false,
      }))
    : [];
  const modifiedRoads: LabModifiedRoadEdit[] = Array.isArray(obj.modifiedRoads)
    ? obj.modifiedRoads.filter((m): m is LabModifiedRoadEdit => Boolean(m && typeof m.osmId === 'number' && m.changes)).map((m) => ({
        osmId: m.osmId,
        label: typeof m.label === 'string' ? m.label : String(m.osmId),
        changes: m.changes,
        summary: typeof m.summary === 'string' ? m.summary : `Vía ${m.osmId} modificada`,
        enabled: m.enabled !== false,
      }))
    : [];
  const terrainEdits: LabTerrainEditBatch[] = Array.isArray(obj.terrainEdits)
    ? obj.terrainEdits.filter((t): t is LabTerrainEditBatch => Boolean(t && typeof t.id === 'string' && Array.isArray(t.cells))).map((t) => ({
        ...t,
        enabled: t.enabled !== false,
        summary: typeof t.summary === 'string' ? t.summary : `Terreno ajustado (${t.cells.length} celdas)`,
      }))
    : [];
  const file: TileEditFile = {
    version: LAB_EDIT_FORMAT_VERSION,
    tileId: obj.tileId,
    baseMapVersion: typeof obj.baseMapVersion === 'string' ? obj.baseMapVersion : LAB_EDIT_BASE_MAP_VERSION,
    newRoads,
    deletedRoadIds,
    modifiedRoads,
    terrainEdits,
    summaries: [],
  };
  return { ok: true, file: rebuildEditFileSummaries(file) };
}

/** Auto-discovers and fetches all edit files under `public/maps/aburra/edits/` via `/api/aburra/edits-index`. */
export async function discoverAndLoadServerEdits(
  baseUrl = '/maps/aburra'
): Promise<{ files: TileEditFile[]; warnings: string[] }> {
  const files: TileEditFile[] = [];
  const warnings: string[] = [];
  if (typeof fetch !== 'function') return { files, warnings };
  try {
    const idxRes = await fetch('/api/aburra/edits-index', { cache: 'no-store' });
    if (!idxRes.ok) return { files, warnings };
    const payload = (await idxRes.json()) as { files?: unknown };
    const names = Array.isArray(payload.files)
      ? payload.files.filter((x): x is string => typeof x === 'string' && x.endsWith('.json'))
      : [];
    for (const name of names) {
      try {
        const res = await fetch(`${baseUrl}/edits/${encodeURIComponent(name)}`, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        const parsed = parseTileEditFileJson(json);
        if (parsed.ok) {
          files.push(parsed.file);
        } else {
          warnings.push(`Parche inválido en ${name}: ${parsed.error}`);
        }
      } catch {
        warnings.push(`No se pudo leer ${name}`);
      }
    }
  } catch {
    // Directory/endpoint optional — no edits active.
  }
  return { files, warnings };
}

// ---------------------------------------------------------------------------
// IndexedDB Auto-Draft Persistence
// ---------------------------------------------------------------------------

const LAB_IDB_NAME = 'aburra-lab-drafts-v1';
const LAB_IDB_STORE = 'tiles';

function openLabDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(LAB_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LAB_IDB_STORE)) {
          db.createObjectStore(LAB_IDB_STORE, { keyPath: 'tileId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLabDraftToIdb(file: TileEditFile): Promise<void> {
  const db = await openLabDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LAB_IDB_STORE, 'readwrite');
      tx.objectStore(LAB_IDB_STORE).put(file);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteLabDraftFromIdb(tileId: string): Promise<void> {
  const db = await openLabDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LAB_IDB_STORE, 'readwrite');
      tx.objectStore(LAB_IDB_STORE).delete(tileId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadAllLabDraftsFromIdb(): Promise<TileEditFile[]> {
  const db = await openLabDraftDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LAB_IDB_STORE, 'readonly');
      const req = tx.objectStore(LAB_IDB_STORE).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const parsed: TileEditFile[] = [];
        for (const row of rows) {
          const res = parseTileEditFileJson(row);
          if (res.ok) parsed.push(res.file);
        }
        resolve(parsed);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function clearAllLabDraftsInIdb(): Promise<void> {
  const db = await openLabDraftDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LAB_IDB_STORE, 'readwrite');
      tx.objectStore(LAB_IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---------------------------------------------------------------------------
// TileEditStore (Undo/Redo + Draft Sync + Dirty Tracking)
// ---------------------------------------------------------------------------

interface EditHistoryEntry {
  tileId: string;
  prev: TileEditFile | null;
  next: TileEditFile | null;
  label: string;
}

export interface LabStoreChangeDetail {
  tileId: string;
  prev: TileEditFile | null;
  next: TileEditFile | null;
  action: 'commit' | 'undo' | 'redo' | 'load' | 'clear';
}

export type LabStoreChangeListener = (affectedTileIds: string[], detail?: LabStoreChangeDetail) => void;

export class TileEditStore {
  readonly files: LabEditsMap = new Map();
  private readonly undownloadedTiles = new Set<string>();
  private readonly undoStack: EditHistoryEntry[] = [];
  private readonly redoStack: EditHistoryEntry[] = [];
  private readonly listeners = new Set<LabStoreChangeListener>();
  private readonly persistDrafts: boolean;
  private version = 0;

  constructor(options?: { persistDrafts?: boolean }) {
    this.persistDrafts = options?.persistDrafts ?? true;
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: LabStoreChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(tileId: string, detail?: LabStoreChangeDetail): void {
    this.version++;
    const affected = getTileAndNeighborKeys(tileId);
    this.listeners.forEach((cb) => cb(affected, detail));
  }

  private syncIdb(tileId: string, file: TileEditFile | null): void {
    if (!this.persistDrafts) return;
    if (!file || (file.newRoads.length === 0 && file.deletedRoadIds.length === 0 && file.modifiedRoads.length === 0 && file.terrainEdits.length === 0)) {
      void deleteLabDraftFromIdb(tileId);
    } else {
      void saveLabDraftToIdb(file);
    }
  }

  getFile(tileId: string): TileEditFile | undefined {
    return this.files.get(tileId);
  }

  getAllFiles(): TileEditFile[] {
    return Array.from(this.files.values()).sort((a, b) => a.tileId.localeCompare(b.tileId));
  }

  getUndownloadedTiles(): Set<string> {
    return new Set(this.undownloadedTiles);
  }

  isTileUndownloaded(tileId: string): boolean {
    return this.undownloadedTiles.has(tileId);
  }

  markTileDownloaded(tileId: string): void {
    this.undownloadedTiles.delete(tileId);
    this.version++;
    this.listeners.forEach((cb) => cb([]));
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getNextNewRoadId(tileId: string): string {
    const file = this.files.get(tileId);
    let maxSeq = 0;
    const prefix = `lab_${tileId}_`;
    if (file) {
      for (const r of file.newRoads) {
        if (r.id.startsWith(prefix)) {
          const n = Number(r.id.slice(prefix.length));
          if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
        }
      }
    }
    return `${prefix}${maxSeq + 1}`;
  }

  loadInitialFile(file: TileEditFile, isDraft: boolean): void {
    const prevRaw = this.files.get(file.tileId);
    const prev = prevRaw ? cloneTileEditFile(prevRaw) : null;
    const clean = rebuildEditFileSummaries(cloneTileEditFile(file));
    this.files.set(clean.tileId, clean);
    if (isDraft) {
      this.undownloadedTiles.add(clean.tileId);
    }
    this.emit(clean.tileId, { tileId: clean.tileId, prev, next: clean, action: 'load' });
  }

  private commit(tileId: string, mutator: (draft: TileEditFile) => void, label: string): void {
    const prevRaw = this.files.get(tileId);
    const prev = prevRaw ? cloneTileEditFile(prevRaw) : null;
    const draft = prevRaw ? cloneTileEditFile(prevRaw) : createEmptyTileEditFile(tileId);
    mutator(draft);
    const rebuilt = rebuildEditFileSummaries(draft);
    const empty =
      rebuilt.newRoads.length === 0 &&
      rebuilt.deletedRoadIds.length === 0 &&
      rebuilt.modifiedRoads.length === 0 &&
      rebuilt.terrainEdits.length === 0;
    const next = empty ? null : rebuilt;
    if (next) {
      this.files.set(tileId, next);
      this.undownloadedTiles.add(tileId);
    } else {
      this.files.delete(tileId);
      this.undownloadedTiles.delete(tileId);
    }
    this.undoStack.push({ tileId, prev, next, label });
    this.redoStack.length = 0;
    this.syncIdb(tileId, next);
    this.emit(tileId, { tileId, prev, next, action: 'commit' });
  }

  addNewRoad(tileId: string, road: Omit<LabNewRoadEdit, 'id' | 'numericId' | 'enabled'> & { id?: string }): LabNewRoadEdit {
    const id = road.id ?? this.getNextNewRoadId(tileId);
    const entry: LabNewRoadEdit = {
      ...road,
      id,
      numericId: labRoadIdToNumericOsmId(id),
      enabled: true,
    };
    this.commit(tileId, (draft) => {
      draft.newRoads.push(entry);
    }, entry.summary);
    return entry;
  }

  deleteRoad(tileId: string, osmId: number, label: string, summary: string): void {
    this.commit(tileId, (draft) => {
      // Remove any stale modification patches for this road when deleting it completely
      draft.modifiedRoads = draft.modifiedRoads.filter((m) => m.osmId !== osmId);
      // If it's a new road in this same tile, remove it directly
      const newIdx = draft.newRoads.findIndex((r) => r.numericId === osmId);
      if (newIdx >= 0) {
        draft.newRoads.splice(newIdx, 1);
        return;
      }
      if (!draft.deletedRoadIds.some((d) => d.osmId === osmId)) {
        draft.deletedRoadIds.push({ osmId, label, summary, enabled: true });
      }
    }, summary);
  }

  modifyRoad(tileId: string, osmId: number, label: string, changes: LabRoadPatchFields, summary: string): void {
    this.commit(tileId, (draft) => {
      // If modifying a new road owned by this same tile, update it in-place cleanly!
      const nr = draft.newRoads.find((r) => r.numericId === osmId);
      if (nr) {
        if (changes.roadClass !== undefined) nr.roadClass = changes.roadClass;
        if (changes.widthM !== undefined) nr.widthM = changes.widthM;
        if (changes.oneway !== undefined) nr.oneway = changes.oneway;
        if (changes.name !== undefined) nr.name = changes.name;
        if (changes.bridge !== undefined) nr.bridge = changes.bridge;
        if (changes.tunnel !== undefined) nr.tunnel = changes.tunnel;
        if (changes.layer !== undefined) nr.layer = changes.layer;
        if (changes.sidewalkLeft !== undefined) nr.sidewalkLeft = changes.sidewalkLeft;
        if (changes.sidewalkRight !== undefined) nr.sidewalkRight = changes.sidewalkRight;
        if (changes.points && changes.points.length >= 2) {
          nr.points = changes.points.map((p) => ({ ...p }));
        } else if (changes.nodeOverrides) {
          for (const [k, v] of Object.entries(changes.nodeOverrides)) {
            const idx = Number(k);
            if (Number.isInteger(idx) && idx >= 0 && idx < nr.points.length) {
              nr.points[idx] = { ...nr.points[idx], ...v };
            }
          }
        }
        nr.summary = summary;
        return;
      }
      const existing = draft.modifiedRoads.find((m) => m.osmId === osmId);
      if (existing) {
        existing.changes = {
          ...existing.changes,
          ...changes,
          nodeOverrides:
            existing.changes.nodeOverrides || changes.nodeOverrides
              ? { ...(existing.changes.nodeOverrides ?? {}), ...(changes.nodeOverrides ?? {}) }
              : undefined,
        };
        existing.summary = summary;
      } else {
        draft.modifiedRoads.push({ osmId, label, changes, summary, enabled: true });
      }
    }, summary);
  }

  /** Applies multiple road mutations on a single tile as one atomic undo/redo step and one rebuild. */
  commitTileOps(
    tileId: string,
    ops: ReadonlyArray<
      | { kind: 'add'; road: Omit<LabNewRoadEdit, 'id' | 'numericId' | 'enabled'> & { id?: string } }
      | { kind: 'modify'; osmId: number; label: string; changes: LabRoadPatchFields; summary: string }
      | { kind: 'delete'; osmId: number; label: string; summary: string }
    >,
    label: string
  ): { createdIds: Array<{ id: string; numericId: number }> } {
    const createdIds: Array<{ id: string; numericId: number }> = [];
    if (ops.length === 0) return { createdIds };
    this.commit(tileId, (draft) => {
      const prefix = `lab_${tileId}_`;
      let maxSeq = 0;
      for (const r of draft.newRoads) {
        if (r.id.startsWith(prefix)) {
          const n = Number(r.id.slice(prefix.length));
          if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
        }
      }
      for (const op of ops) {
        if (op.kind === 'add') {
          let id = op.road.id;
          if (!id) {
            maxSeq++;
            id = `${prefix}${maxSeq}`;
          }
          const numericId = labRoadIdToNumericOsmId(id);
          draft.newRoads.push({ ...op.road, id, numericId, enabled: true });
          createdIds.push({ id, numericId });
        } else if (op.kind === 'delete') {
          draft.modifiedRoads = draft.modifiedRoads.filter((m) => m.osmId !== op.osmId);
          const newIdx = draft.newRoads.findIndex((r) => r.numericId === op.osmId);
          if (newIdx >= 0) {
            draft.newRoads.splice(newIdx, 1);
          } else if (!draft.deletedRoadIds.some((d) => d.osmId === op.osmId)) {
            draft.deletedRoadIds.push({ osmId: op.osmId, label: op.label, summary: op.summary, enabled: true });
          }
        } else if (op.kind === 'modify') {
          const nr = draft.newRoads.find((r) => r.numericId === op.osmId);
          if (nr) {
            const c = op.changes;
            if (c.roadClass !== undefined) nr.roadClass = c.roadClass;
            if (c.widthM !== undefined) nr.widthM = c.widthM;
            if (c.oneway !== undefined) nr.oneway = c.oneway;
            if (c.name !== undefined) nr.name = c.name;
            if (c.bridge !== undefined) nr.bridge = c.bridge;
            if (c.tunnel !== undefined) nr.tunnel = c.tunnel;
            if (c.layer !== undefined) nr.layer = c.layer;
            if (c.sidewalkLeft !== undefined) nr.sidewalkLeft = c.sidewalkLeft;
            if (c.sidewalkRight !== undefined) nr.sidewalkRight = c.sidewalkRight;
            if (c.points && c.points.length >= 2) {
              nr.points = c.points.map((p) => ({ ...p }));
            } else if (c.nodeOverrides) {
              for (const [k, v] of Object.entries(c.nodeOverrides)) {
                const idx = Number(k);
                if (Number.isInteger(idx) && idx >= 0 && idx < nr.points.length) {
                  nr.points[idx] = { ...nr.points[idx], ...v };
                }
              }
            }
            nr.summary = op.summary;
          } else {
            const existing = draft.modifiedRoads.find((m) => m.osmId === op.osmId);
            if (existing) {
              existing.changes = {
                ...existing.changes,
                ...op.changes,
                nodeOverrides:
                  existing.changes.nodeOverrides || op.changes.nodeOverrides
                    ? { ...(existing.changes.nodeOverrides ?? {}), ...(op.changes.nodeOverrides ?? {}) }
                    : undefined,
              };
              existing.summary = op.summary;
            } else {
              draft.modifiedRoads.push({
                osmId: op.osmId,
                label: op.label,
                changes: op.changes,
                summary: op.summary,
                enabled: true,
              });
            }
          }
        }
      }
    }, label);
    return { createdIds };
  }

  addTerrainEdit(tileId: string, batch: Omit<LabTerrainEditBatch, 'enabled'>): void {
    if (batch.cells.length === 0) return;
    this.commit(tileId, (draft) => {
      draft.terrainEdits.push({ ...batch, enabled: true });
    }, batch.summary);
  }

  toggleItemEnabled(tileId: string, section: 'new' | 'deleted' | 'modified' | 'terrain', key: string | number, enabled: boolean): void {
    this.commit(tileId, (draft) => {
      if (section === 'new') {
        const item = draft.newRoads.find((r) => r.id === key);
        if (item) item.enabled = enabled;
      } else if (section === 'deleted') {
        const item = draft.deletedRoadIds.find((d) => d.osmId === key);
        if (item) item.enabled = enabled;
      } else if (section === 'modified') {
        const item = draft.modifiedRoads.find((m) => m.osmId === key);
        if (item) item.enabled = enabled;
      } else if (section === 'terrain') {
        const item = draft.terrainEdits.find((t) => t.id === key);
        if (item) item.enabled = enabled;
      }
    }, enabled ? 'Cambio activado' : 'Cambio desactivado');
  }

  removeItem(tileId: string, section: 'new' | 'deleted' | 'modified' | 'terrain', key: string | number): void {
    this.commit(tileId, (draft) => {
      if (section === 'new') draft.newRoads = draft.newRoads.filter((r) => r.id !== key);
      else if (section === 'deleted') draft.deletedRoadIds = draft.deletedRoadIds.filter((d) => d.osmId !== key);
      else if (section === 'modified') draft.modifiedRoads = draft.modifiedRoads.filter((m) => m.osmId !== key);
      else if (section === 'terrain') draft.terrainEdits = draft.terrainEdits.filter((t) => t.id !== key);
    }, 'Cambio eliminado');
  }

  importTileFile(file: TileEditFile): void {
    const clean = rebuildEditFileSummaries(cloneTileEditFile(file));
    this.commit(clean.tileId, (draft) => {
      draft.baseMapVersion = clean.baseMapVersion;
      draft.newRoads = clean.newRoads;
      draft.deletedRoadIds = clean.deletedRoadIds;
      draft.modifiedRoads = clean.modifiedRoads;
      draft.terrainEdits = clean.terrainEdits;
    }, `Parche ${clean.tileId} importado`);
  }

  undo(): string | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    if (entry.prev) {
      this.files.set(entry.tileId, cloneTileEditFile(entry.prev));
      this.undownloadedTiles.add(entry.tileId);
    } else {
      this.files.delete(entry.tileId);
      this.undownloadedTiles.delete(entry.tileId);
    }
    this.syncIdb(entry.tileId, entry.prev);
    this.emit(entry.tileId, { tileId: entry.tileId, prev: entry.next, next: entry.prev, action: 'undo' });
    return entry.label;
  }

  redo(): string | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    if (entry.next) {
      this.files.set(entry.tileId, cloneTileEditFile(entry.next));
      this.undownloadedTiles.add(entry.tileId);
    } else {
      this.files.delete(entry.tileId);
      this.undownloadedTiles.delete(entry.tileId);
    }
    this.syncIdb(entry.tileId, entry.next);
    this.emit(entry.tileId, { tileId: entry.tileId, prev: entry.prev, next: entry.next, action: 'redo' });
    return entry.label;
  }

  getTileChangeCounts(tileId: string): TileChangeCounts {
    const file = this.files.get(tileId);
    if (!file) {
      return { newRoads: 0, modifiedRoads: 0, deletedRoads: 0, terrainEdits: 0, total: 0 };
    }
    const newRoads = file.newRoads.length;
    const modifiedRoads = file.modifiedRoads.length;
    const deletedRoads = file.deletedRoadIds.length;
    const terrainEdits = file.terrainEdits.length;
    return {
      newRoads,
      modifiedRoads,
      deletedRoads,
      terrainEdits,
      total: newRoads + modifiedRoads + deletedRoads + terrainEdits,
    };
  }

  exportTileFileJson(tileId: string): string | null {
    const file = this.files.get(tileId);
    if (!file) return null;
    const clean = rebuildEditFileSummaries(cloneTileEditFile(file));
    return JSON.stringify(clean, null, 2);
  }

  exportAllTileFiles(): ExportedTileFileEntry[] {
    const entries: ExportedTileFileEntry[] = [];
    for (const file of this.getAllFiles()) {
      const clean = rebuildEditFileSummaries(cloneTileEditFile(file));
      entries.push({
        tileId: clean.tileId,
        fileName: `${clean.tileId}.json`,
        json: JSON.stringify(clean, null, 2),
        counts: this.getTileChangeCounts(clean.tileId),
        dirty: this.undownloadedTiles.has(clean.tileId),
      });
    }
    return entries;
  }

  clearAll(): string[] {
    const affected = new Set<string>();
    this.files.forEach((_v, k) => {
      for (const nk of getTileAndNeighborKeys(k)) affected.add(nk);
    });
    this.files.clear();
    this.undownloadedTiles.clear();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    if (this.persistDrafts) {
      void clearAllLabDraftsInIdb();
    }
    this.version++;
    const list = Array.from(affected);
    this.listeners.forEach((cb) =>
      cb(list, { tileId: list[0] ?? '', prev: null, next: null, action: 'clear' })
    );
    return list;
  }

  hasBaseMapVersionMismatch(tileId: string, manifest: AburraManifest | null): boolean {
    const file = this.files.get(tileId);
    if (!file || !manifest) return false;
    const expected = `aburra-v${manifest.version}`;
    return file.baseMapVersion !== expected;
  }
}
