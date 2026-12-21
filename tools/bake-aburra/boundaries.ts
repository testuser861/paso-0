import {
  GLOBAL_BBOX_XZ,
  bboxOfMultiPolygonXZ,
  clipMultiPolygonToBBoxXZ,
  latToZ,
  lngToX,
  normalizeName,
  pointInMultiPolygonXZ,
  ringAreaXZ,
  ringCentroidXZ,
  xToLng,
  zToLat,
} from './geometry';
import type {
  AdminCandidate,
  MultiPolygonXZ,
  OsmNode,
  OsmRelation,
  OsmResponse,
  PointXZ,
  RegionSpec,
  RegionTeleport,
  ResolvedBoundary,
  ResolvedRegion,
  RingXZ,
} from './types';

function samePt(a: PointXZ, b: PointXZ): boolean {
  return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4;
}

/**
 * Stitches OSM way member segments into closed polygon rings in world XZ meters.
 */
function stitchWaySegmentsToRings(segments: PointXZ[][]): RingXZ[] {
  const remaining = segments.filter((s) => s.length >= 2).map((s) => [...s]);
  const rings: RingXZ[] = [];

  while (remaining.length > 0) {
    const current = remaining.pop()!;
    let progressed = true;
    while (progressed && !samePt(current[0], current[current.length - 1])) {
      progressed = false;
      const tail = current[current.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        if (samePt(tail, seg[0])) {
          for (let j = 1; j < seg.length; j++) current.push(seg[j]);
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
        if (samePt(tail, seg[seg.length - 1])) {
          for (let j = seg.length - 2; j >= 0; j--) current.push(seg[j]);
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
      }
    }
    if (current.length >= 3) {
      if (!samePt(current[0], current[current.length - 1])) {
        current.push([current[0][0], current[0][1]]);
      }
      if (Math.abs(ringAreaXZ(current)) > 1) {
        rings.push(current);
      }
    }
  }

  return rings;
}

export function extractRelationMultiPolygonXZ(rel: OsmRelation): MultiPolygonXZ {
  const outerSegs: PointXZ[][] = [];
  const innerSegs: PointXZ[][] = [];

  for (const m of rel.members) {
    if (m.type !== 'way' || !m.geometry || m.geometry.length < 2) continue;
    const pts: PointXZ[] = m.geometry.map((g) => [lngToX(g.lon), latToZ(g.lat)]);
    if (m.role === 'inner') {
      innerSegs.push(pts);
    } else {
      outerSegs.push(pts);
    }
  }

  const outers = stitchWaySegmentsToRings(outerSegs);
  const inners = stitchWaySegmentsToRings(innerSegs);

  const polys: MultiPolygonXZ = outers.map((outer) => [outer]);
  for (const hole of inners) {
    const [hx, hz] = ringCentroidXZ(hole);
    for (let i = 0; i < polys.length; i++) {
      if (pointInMultiPolygonXZ(hx, hz, [polys[i]])) {
        polys[i].push(hole);
        break;
      }
    }
  }

  return polys;
}

export function parseAdminBoundaries(osm: OsmResponse): ResolvedBoundary[] {
  const out: ResolvedBoundary[] = [];
  for (const el of osm.elements) {
    if (el.type !== 'relation') continue;
    if (el.tags?.boundary !== 'administrative') continue;
    const nombre = el.tags?.name;
    const levelRaw = el.tags?.admin_level;
    if (!nombre || !levelRaw) continue;
    const adminLevel = Number.parseInt(levelRaw, 10);
    if (!Number.isFinite(adminLevel)) continue;
    const rawPolys = extractRelationMultiPolygonXZ(el);
    if (rawPolys.length === 0) continue;
    out.push({
      id: el.id,
      nombre,
      adminLevel,
      polygons: rawPolys,
      bboxXZ: bboxOfMultiPolygonXZ(rawPolys),
    });
  }
  return out;
}

function boundaryCentroidXZ(b: ResolvedBoundary): PointXZ {
  let bestRing = b.polygons[0][0];
  let bestArea = -1;
  for (const poly of b.polygons) {
    const a = Math.abs(ringAreaXZ(poly[0]));
    if (a > bestArea) {
      bestArea = a;
      bestRing = poly[0];
    }
  }
  return ringCentroidXZ(bestRing);
}

export class RegionResolutionError extends Error {
  readonly candidates: AdminCandidate[];
  constructor(message: string, candidates: AdminCandidate[]) {
    super(message);
    this.name = 'RegionResolutionError';
    this.candidates = candidates;
  }
}

function toCandidate(b: ResolvedBoundary): AdminCandidate {
  return { id: b.id, nombre: b.nombre, adminLevel: b.adminLevel };
}

/**
 * Resolves a region from regions.json against OSM administrative boundaries.
 * Throws RegionResolutionError with candidate list if 0 or >1 matches exist for any search name.
 */
export function resolveRegionBoundary(
  spec: RegionSpec,
  boundaries: ReadonlyArray<ResolvedBoundary>
): ResolvedRegion {
  let parentBoundary: ResolvedBoundary | null = null;
  if (spec.dentroDe) {
    const normParent = normalizeName(spec.dentroDe);
    const parentMatches = boundaries.filter((b) => normalizeName(b.nombre) === normParent);
    if (parentMatches.length !== 1) {
      throw new RegionResolutionError(
        `No se pudo resolver de forma única la relación padre "${spec.dentroDe}" para región "${spec.id}" (${parentMatches.length} coincidencias).`,
        parentMatches.map(toCandidate)
      );
    }
    parentBoundary = parentMatches[0];
  }

  const resolvedParts: ResolvedBoundary[] = [];
  for (const rawSearch of spec.buscar) {
    const targetNorm = normalizeName(rawSearch);
    const exact = boundaries.filter((b) => {
      if (normalizeName(b.nombre) !== targetNorm) return false;
      if (parentBoundary) {
        const [cx, cz] = boundaryCentroidXZ(b);
        return pointInMultiPolygonXZ(cx, cz, parentBoundary.polygons);
      }
      return true;
    });

    if (exact.length === 0) {
      const partial = boundaries.filter((b) => normalizeName(b.nombre).includes(targetNorm));
      throw new RegionResolutionError(
        `Región "${spec.id}": 0 coincidencias exactas para "${rawSearch}"${spec.dentroDe ? ` dentro de "${spec.dentroDe}"` : ''}.`,
        partial.map(toCandidate)
      );
    }
    if (exact.length > 1) {
      throw new RegionResolutionError(
        `Región "${spec.id}": múltiples coincidencias (${exact.length}) para "${rawSearch}"${spec.dentroDe ? ` dentro de "${spec.dentroDe}"` : ''}.`,
        exact.map(toCandidate)
      );
    }
    resolvedParts.push(exact[0]);
  }

  const mergedPolys: MultiPolygonXZ = [];
  let minAdminLevel = Infinity;
  for (const part of resolvedParts) {
    if (part.adminLevel < minAdminLevel) minAdminLevel = part.adminLevel;
    const clipped = clipMultiPolygonToBBoxXZ(part.polygons, GLOBAL_BBOX_XZ);
    for (const poly of clipped) {
      mergedPolys.push(poly);
    }
  }

  if (mergedPolys.length === 0) {
    throw new RegionResolutionError(
      `Región "${spec.id}": el polígono recortado al rectángulo global está vacío.`,
      resolvedParts.map(toCandidate)
    );
  }

  // Fallback teleport: centroid of largest outer ring
  let bestRing = mergedPolys[0][0];
  let bestArea = -1;
  for (const poly of mergedPolys) {
    const a = Math.abs(ringAreaXZ(poly[0]));
    if (a > bestArea) {
      bestArea = a;
      bestRing = poly[0];
    }
  }
  const [cx, cz] = ringCentroidXZ(bestRing);
  const defaultTeleport: RegionTeleport = { lat: zToLat(cz), lng: xToLng(cx) };

  return {
    spec,
    adminLevel: minAdminLevel,
    polygons: mergedPolys,
    teleport: defaultTeleport,
    matchedRelations: resolvedParts.map(toCandidate),
  };
}

/**
 * Picks the teleport coordinate from a matching place node inside the region polygon,
 * or falls back to the polygon centroid already stored on `resolved.teleport`.
 */
export function resolveRegionTeleportFromPlaces(
  resolved: ResolvedRegion,
  placeNodes: ReadonlyArray<OsmNode>
): RegionTeleport {
  const allowedPlaces = new Set(['city', 'town', 'suburb', 'neighbourhood']);
  const targetNames = new Set<string>([
    normalizeName(resolved.spec.nombre),
    ...resolved.spec.buscar.map(normalizeName),
  ]);

  for (const node of placeNodes) {
    const placeType = node.tags?.place;
    const name = node.tags?.name;
    if (!placeType || !name || !allowedPlaces.has(placeType)) continue;
    if (!targetNames.has(normalizeName(name))) continue;
    const x = lngToX(node.lon);
    const z = latToZ(node.lat);
    if (pointInMultiPolygonXZ(x, z, resolved.polygons)) {
      return { lat: node.lat, lng: node.lon };
    }
  }

  return resolved.teleport;
}

/**
 * Ensures a non-empty name exists in `table` (case/accent-insensitive) and returns its stable integer ID.
 * Returns -1 for empty/whitespace-only names so empty strings are never stored in the manifest tables.
 */
export function internName(table: string[], name: string): number {
  const trimmed = name.trim();
  if (!trimmed) return -1;
  const norm = normalizeName(trimmed);
  for (let i = 0; i < table.length; i++) {
    const existing = table[i];
    if (!existing || !existing.trim()) continue;
    if (normalizeName(existing) === norm) {
      // Upgrade an all-lowercase placeholder (e.g. "caldas") to proper casing (e.g. "Caldas") without changing IDs
      if (existing === existing.toLowerCase() && trimmed !== trimmed.toLowerCase()) {
        table[i] = trimmed;
      }
      return i;
    }
  }
  table.push(trimmed);
  return table.length - 1;
}

export function buildBoundaryGridForTile(
  tileMinX: number,
  tileMinZ: number,
  gridSide: number,
  cellSizeM: number,
  boundaries: ReadonlyArray<ResolvedBoundary>,
  municipalities: string[],
  barrios: string[],
  fallbackMunicipality: string
): {
  cellSizeM: number;
  cols: number;
  rows: number;
  municipalityIds: number[];
  barrioIds: number[];
} {
  // Prefer smaller admin_level numbers for municipality (6/7), larger for barrio (8/9/10)
  const muniCandidates = boundaries.filter((b) => b.adminLevel <= 7);
  const barrioCandidates = boundaries
    .filter((b) => b.adminLevel >= 8)
    .sort((a, b) => b.adminLevel - a.adminLevel);

  let fallbackMuniId = -1;
  const unknownBarrioId = -1;

  const municipalityIds: number[] = new Array(gridSide * gridSide);
  const barrioIds: number[] = new Array(gridSide * gridSide);

  for (let gz = 0; gz < gridSide; gz++) {
    const z = tileMinZ + (gz + 0.5) * cellSizeM;
    for (let gx = 0; gx < gridSide; gx++) {
      const x = tileMinX + (gx + 0.5) * cellSizeM;
      const cellIdx = gz * gridSide + gx;

      let muniId = -1;
      for (const b of muniCandidates) {
        if (
          x < b.bboxXZ.minX ||
          x > b.bboxXZ.maxX ||
          z < b.bboxXZ.minZ ||
          z > b.bboxXZ.maxZ
        ) {
          continue;
        }
        if (pointInMultiPolygonXZ(x, z, b.polygons)) {
          muniId = internName(municipalities, b.nombre);
          break;
        }
      }
      if (muniId < 0) {
        if (fallbackMuniId < 0) {
          fallbackMuniId = internName(municipalities, fallbackMunicipality);
        }
        muniId = fallbackMuniId;
      }
      municipalityIds[cellIdx] = muniId;

      let barrioId = unknownBarrioId;
      for (const b of barrioCandidates) {
        if (
          x < b.bboxXZ.minX ||
          x > b.bboxXZ.maxX ||
          z < b.bboxXZ.minZ ||
          z > b.bboxXZ.maxZ
        ) {
          continue;
        }
        if (pointInMultiPolygonXZ(x, z, b.polygons)) {
          barrioId = internName(barrios, b.nombre);
          break;
        }
      }
      barrioIds[cellIdx] = barrioId;
    }
  }

  return {
    cellSizeM,
    cols: gridSide,
    rows: gridSide,
    municipalityIds,
    barrioIds,
  };
}
