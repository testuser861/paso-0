import {
  BOUNDARY_CELL_M,
  BOUNDARY_GRID_SIDE,
  HEIGHT_BASE_M,
  HEIGHT_SAMPLES_PER_SIDE,
  HEIGHT_SPACING_M,
  bboxOfPointsXZ,
  bboxesOverlapXZ,
  clipRingToBBoxXZ,
  clipSegmentToBBoxXZ,
  latToZ,
  lngToX,
  normalizeName,
  pointInPolygonXZ,
  pointToSegmentDistSqXZ,
  ringCentroidXZ,
  simplifyPolygonRing,
  tileBoundsXZ,
  tileCenterXZ,
  tileKey,
  worldToTileIndex,
} from './geometry';
import { buildBoundaryGridForTile, extractRelationMultiPolygonXZ } from './boundaries';
import {
  applyLockedBordersToDm,
  applyLockedBordersToMeters,
  buildLockedBorderMask,
  floatMetersToHeightDm,
  sampleHeightGridBilinear,
  type NeighborLockedEdges,
} from './terrain';
import type {
  BBoxXZ,
  GraphEdge,
  OsmNode,
  OsmRelation,
  OsmResponse,
  OsmTags,
  OsmWay,
  PointXZ,
  RenderRoad,
  ResolvedBoundary,
  TileBuilding,
  TileCrossing,
  TileData,
  TileGreenArea,
  TilePlaza,
  TilePoi,
  TilePropPoint,
  TileRail,
  TileTree,
  TileWater,
} from './types';

export interface ParsedRoadWay {
  osmId: number;
  nodeIds: number[];
  pts: PointXZ[];
  bbox: BBoxXZ;
  roadClass: number;
  widthM: number;
  oneway: -1 | 0 | 1;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name: string;
}

export interface ParsedBuilding {
  osmId: number;
  ring: PointXZ[];
  bbox: BBoxXZ;
  centroid: PointXZ;
  styleCode: number;
  floors: number;
  heightM: number;
  name: string;
}

export interface ParsedWater {
  osmId: number;
  isRiver: boolean;
  isPolygon: boolean;
  widthM: number;
  name: string;
  pts: PointXZ[];
  bbox: BBoxXZ;
}

export interface ParsedGreen {
  osmId: number;
  kind: number;
  isPark?: boolean;
  name: string;
  pts: PointXZ[];
  bbox: BBoxXZ;
}

export interface ParsedRail {
  osmId: number;
  kind: TileRail['kind'];
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name: string;
  pts: PointXZ[];
  bbox: BBoxXZ;
}

export interface ParsedPoi {
  osmId: number;
  name: string;
  category: string;
  x: number;
  z: number;
}

export interface ParsedTreePoint {
  osmId: number;
  x: number;
  z: number;
}

export interface ParsedTreeRow {
  osmId: number;
  pts: PointXZ[];
  bbox: BBoxXZ;
}

export interface ParsedPropPoint {
  osmId: number;
  x: number;
  z: number;
}

export interface ParsedCrossing extends ParsedPropPoint {
  kind: 'crossing' | 'stop';
}

export interface ParsedPlaza {
  osmId: number;
  name: string;
  pts: PointXZ[];
  bbox: BBoxXZ;
}

export interface ParsedOsmCatalog {
  roads: ParsedRoadWay[];
  buildings: ParsedBuilding[];
  water: ParsedWater[];
  green: ParsedGreen[];
  rail: ParsedRail[];
  pois: ParsedPoi[];
  treeNodes: ParsedTreePoint[];
  treeRows: ParsedTreeRow[];
  streetLamps: ParsedPropPoint[];
  trafficSignals: ParsedPropPoint[];
  crossings: ParsedCrossing[];
  plazas: ParsedPlaza[];
  placeNodes: OsmNode[];
}

export interface BuiltTileResult {
  tile: TileData;
  heightDm: Int16Array;
  minY: number;
  maxY: number;
  roadMeters: number;
  bridgesCount: number;
  tunnelsCount: number;
}

function parseNumericTag(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(',', '.');
  const m = cleaned.match(/^([+-]?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const val = Number.parseFloat(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function isTruthyTag(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.toLowerCase().trim();
  return v !== 'no' && v !== 'false' && v !== '0';
}

export function classifyHighway(highway: string, tags: OsmTags): { roadClass: number; widthM: number } | null {
  let roadClass: number;
  let defaultWidth: number;
  switch (highway) {
    case 'motorway':
    case 'motorway_link':
    case 'trunk':
    case 'trunk_link':
      roadClass = 0;
      defaultWidth = 14;
      break;
    case 'primary':
    case 'primary_link':
      roadClass = 1;
      defaultWidth = 11;
      break;
    case 'secondary':
    case 'secondary_link':
      roadClass = 1;
      defaultWidth = 9;
      break;
    case 'tertiary':
    case 'tertiary_link':
      roadClass = 2;
      defaultWidth = 8;
      break;
    case 'residential':
    case 'unclassified':
    case 'living_street':
      roadClass = 3;
      defaultWidth = 6;
      break;
    case 'service':
      roadClass = 4;
      defaultWidth = 4;
      break;
    case 'pedestrian':
    case 'footway':
    case 'path':
    case 'steps':
    case 'cycleway':
      roadClass = 5;
      defaultWidth = 3;
      break;
    default:
      return null;
  }

  const explicitWidth = parseNumericTag(tags.width);
  if (explicitWidth !== null && explicitWidth >= 1.5 && explicitWidth <= 40) {
    return { roadClass, widthM: explicitWidth };
  }
  const lanes = parseNumericTag(tags.lanes);
  if (lanes !== null && lanes >= 1 && lanes <= 12) {
    return { roadClass, widthM: Math.max(defaultWidth * 0.6, lanes * 3.5) };
  }
  return { roadClass, widthM: defaultWidth };
}

function classifyBuilding(tags: OsmTags): { styleCode: number; floors: number; heightM: number } {
  const b = (tags.building ?? '').toLowerCase();
  const amenity = (tags.amenity ?? '').toLowerCase();

  let styleCode = 0; // brick default
  let defaultHeight = 6.4;
  if (amenity === 'hospital' || amenity === 'clinic' || b === 'hospital') {
    styleCode = 5;
    defaultHeight = 12;
  } else if (amenity === 'place_of_worship' || b === 'church' || b === 'cathedral' || b === 'chapel') {
    styleCode = 3;
    defaultHeight = 14;
  } else if (b === 'industrial' || b === 'warehouse' || b === 'factory') {
    styleCode = 4;
    defaultHeight = 9;
  } else if (b === 'apartments' || b === 'residential' && Number(tags['building:levels'] ?? 0) >= 4) {
    styleCode = 2;
    defaultHeight = 12;
  } else if (b === 'commercial' || b === 'retail' || b === 'office') {
    styleCode = 2;
    defaultHeight = 8;
  } else if (b === 'colonial' || b === 'civic' || b === 'public') {
    styleCode = 1;
    defaultHeight = 7.5;
  } else if (b === 'house' || b === 'detached') {
    styleCode = 0;
    defaultHeight = 6.4;
  }

  const explicitHeight = parseNumericTag(tags.height);
  const explicitLevels = parseNumericTag(tags['building:levels']);
  const heightM =
    explicitHeight !== null
      ? Math.max(2.5, Math.min(200, explicitHeight))
      : explicitLevels !== null
        ? Math.max(2.8, Math.min(200, explicitLevels * 3.2))
        : defaultHeight;

  const floors = explicitLevels !== null ? Math.max(1, Math.round(explicitLevels)) : Math.max(1, Math.round(heightM / 3.2));
  return { styleCode, floors, heightM };
}

function classifyGreenKind(tags: OsmTags): number | null {
  const leisure = tags.leisure;
  const landuse = tags.landuse;
  if (leisure === 'park' || leisure === 'garden') return 0;
  if (leisure === 'pitch' || leisure === 'playground') return 1;
  if (landuse === 'grass' || landuse === 'forest' || landuse === 'meadow' || landuse === 'cemetery') return 2;
  if (landuse === 'residential' || landuse === 'industrial' || landuse === 'commercial') return 3;
  return null;
}

export function isPlazaParkName(name: string): boolean {
  const n = normalizeName(name);
  return n.includes('parque principal') || n.includes('plaza');
}

function isPlazaPolygon(tags: OsmTags): boolean {
  if (tags.place === 'square') return true;
  if (tags['area:highway']) return true;
  if (tags.highway === 'pedestrian' && tags.area === 'yes') return true;
  if ((tags.leisure === 'park' || tags.leisure === 'garden') && isPlazaParkName(tags.name ?? '')) {
    return true;
  }
  return false;
}

function classifyRailKind(tags: OsmTags): TileRail['kind'] | null {
  const r = tags.railway;
  if (r === 'subway' || r === 'light_rail' || r === 'tram' || r === 'rail') return r;
  const a = tags.aerialway;
  if (a === 'gondola' || a === 'cable_car') return a;
  return null;
}

function toLocalDm(valM: number, centerM: number): number {
  return Math.round((valM - centerM) * 10);
}

function isMedellinRiver(name: string, waterway: string | undefined): boolean {
  const n = normalizeName(name);
  if (waterway === 'river' && (n.includes('medellin') || n.includes('aburra'))) return true;
  if (n.includes('rio medellin') || n.includes('rio aburra')) return true;
  return waterway === 'river';
}

function hasRailPublicTransportTag(tags: OsmTags): boolean {
  return (
    tags.subway === 'yes' ||
    tags.train === 'yes' ||
    tags.light_rail === 'yes' ||
    tags.tram === 'yes' ||
    tags.station === 'subway' ||
    tags.station === 'light_rail'
  );
}

function isHistoricOrDisusedRailStationTags(tags: OsmTags | undefined): boolean {
  if (!tags) return false;
  if (isTruthyTag(tags['railway:historic'])) return true;
  if ((tags.historic ?? '').toLowerCase().trim() === 'railway_station') return true;
  if (isTruthyTag(tags['disused:railway'])) return true;
  if (isTruthyTag(tags['abandoned:railway'])) return true;
  return false;
}

function isRailStationTags(tags: OsmTags): boolean {
  if (isHistoricOrDisusedRailStationTags(tags)) return false;
  return (
    tags.railway === 'station' ||
    tags.railway === 'halt' ||
    (tags.public_transport === 'station' && hasRailPublicTransportTag(tags))
  );
}

function isRailwayMemberTags(tags: OsmTags | undefined): boolean {
  if (!tags || isHistoricOrDisusedRailStationTags(tags)) return false;
  return (
    tags.railway === 'station' ||
    tags.railway === 'halt' ||
    tags.railway === 'stop' ||
    tags.railway === 'subway' ||
    tags.railway === 'light_rail' ||
    tags.railway === 'tram' ||
    tags.railway === 'rail' ||
    tags.railway === 'platform' ||
    hasRailPublicTransportTag(tags)
  );
}

function isStopOrPlatformRole(role: string): boolean {
  return (
    role === 'stop' ||
    role === 'platform' ||
    role.startsWith('stop_') ||
    role.startsWith('platform_')
  );
}

export function normalizeStationName(name: string): string {
  const base = normalizeName(name);
  if (!base) return '';
  const stripped = base
    .replace(/\b(?:estacion|metro|de|del|la|el)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped || base;
}

function averagePointsXZ(pts: ReadonlyArray<PointXZ>): PointXZ | null {
  if (pts.length === 0) return null;
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < pts.length; i++) {
    sx += pts[i][0];
    sz += pts[i][1];
  }
  return [sx / pts.length, sz / pts.length];
}

function computeWayPointsXZ(way: OsmWay, nodes: Map<number, OsmNode>): PointXZ[] {
  const pts: PointXZ[] = [];
  if (way.geometry && way.geometry.length >= 1) {
    for (let i = 0; i < way.geometry.length; i++) {
      pts.push([lngToX(way.geometry[i].lon), latToZ(way.geometry[i].lat)]);
    }
  } else {
    for (const nid of way.nodes) {
      const n = nodes.get(nid);
      if (!n) continue;
      pts.push([lngToX(n.lon), latToZ(n.lat)]);
    }
  }
  return pts;
}

function computeWayCenterXZ(way: OsmWay, nodes: Map<number, OsmNode>): PointXZ | null {
  const pts = computeWayPointsXZ(way, nodes);
  if (pts.length === 0) return null;
  if (pts.length >= 3) {
    const c = ringCentroidXZ(pts);
    if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c;
  }
  return averagePointsXZ(pts);
}

interface MetroStationCandidate {
  osmId: number;
  elKey: string;
  name: string;
  x: number;
  z: number;
  priority: number;
}

interface NamedMemberStop {
  name: string;
  x: number;
  z: number;
}

function resolveMemberCenterAndTags(
  member: OsmRelation['members'][number],
  nodes: Map<number, OsmNode>,
  waysById: Map<number, OsmWay>
): { center: PointXZ; tags: OsmTags | undefined; key: string } | null {
  if (member.type === 'node') {
    const node = nodes.get(member.ref);
    if (node) {
      return {
        center: [lngToX(node.lon), latToZ(node.lat)],
        tags: node.tags,
        key: `node:${member.ref}`,
      };
    }
    if (member.lat !== undefined && member.lon !== undefined) {
      return {
        center: [lngToX(member.lon), latToZ(member.lat)],
        tags: undefined,
        key: `node:${member.ref}`,
      };
    }
    return null;
  }
  if (member.type === 'way') {
    const way = waysById.get(member.ref);
    if (way) {
      const center = computeWayCenterXZ(way, nodes);
      if (!center) return null;
      return { center, tags: way.tags, key: `way:${member.ref}` };
    }
    if (member.geometry && member.geometry.length >= 1) {
      const pts: PointXZ[] = member.geometry.map((g) => [lngToX(g.lon), latToZ(g.lat)]);
      const center = pts.length >= 3 ? ringCentroidXZ(pts) : averagePointsXZ(pts);
      if (!center || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
        const avg = averagePointsXZ(pts);
        return avg ? { center: avg, tags: undefined, key: `way:${member.ref}` } : null;
      }
      return { center, tags: undefined, key: `way:${member.ref}` };
    }
  }
  return null;
}

function pickNearestNamedStop(
  x: number,
  z: number,
  stops: ReadonlyArray<NamedMemberStop>
): string {
  let bestName = '';
  let bestDistSq = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    if (!s.name) continue;
    const dx = s.x - x;
    const dz = s.z - z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestName = s.name;
    }
  }
  return bestName;
}

function deduplicateMetroStations(
  candidates: MetroStationCandidate[],
  namedStopsByElKey: Map<string, NamedMemberStop[]>
): ParsedPoi[] {
  // Resolve unnamed stations using nearest named stop/platform in the same relation
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c.name) {
      const relStops = namedStopsByElKey.get(c.elKey);
      if (relStops && relStops.length > 0) {
        c.name = pickNearestNamedStop(c.x, c.z, relStops);
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const aHas = a.name.length > 0 ? 1 : 0;
    const bHas = b.name.length > 0 ? 1 : 0;
    if (bHas !== aHas) return bHas - aHas;
    return a.osmId - b.osmId;
  });

  const merged: Array<{ osmId: number; name: string; normName: string; x: number; z: number }> = [];
  const MERGE_DIST_SQ = 200 * 200;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const norm = normalizeStationName(c.name);
    let duplicateIdx = -1;
    if (norm) {
      for (let j = 0; j < merged.length; j++) {
        const e = merged[j];
        if (e.normName !== norm) continue;
        const dx = e.x - c.x;
        const dz = e.z - c.z;
        if (dx * dx + dz * dz < MERGE_DIST_SQ) {
          duplicateIdx = j;
          break;
        }
      }
    }
    if (duplicateIdx >= 0) {
      const candidateName = c.name.trim();
      const existingName = merged[duplicateIdx].name.trim();
      if (candidateName && (!existingName || candidateName.length < existingName.length)) {
        merged[duplicateIdx].name = candidateName;
        merged[duplicateIdx].normName = norm;
      }
      continue;
    }
    merged.push({
      osmId: c.osmId,
      name: c.name,
      normName: norm,
      x: c.x,
      z: c.z,
    });
  }

  return merged.map((st) => ({
    osmId: st.osmId,
    name: st.name || 'metro_station',
    category: 'metro_station',
    x: st.x,
    z: st.z,
  }));
}

/**
 * Parses and deduplicates all OSM elements from downloaded 2x2 km cells into typed world-XZ structures.
 */
export function parseOsmCatalog(responses: ReadonlyArray<OsmResponse>): ParsedOsmCatalog {
  const nodes = new Map<number, OsmNode>();
  const waysById = new Map<number, OsmWay>();
  const waySeen = new Set<number>();
  const relSeen = new Set<number>();
  const nodePoiSeen = new Set<number>();
  const placeSeen = new Set<number>();
  const treeNodeSeen = new Set<number>();
  const lampSeen = new Set<number>();
  const signalSeen = new Set<number>();
  const crossingSeen = new Set<number>();

  const roads: ParsedRoadWay[] = [];
  const buildings: ParsedBuilding[] = [];
  const water: ParsedWater[] = [];
  const green: ParsedGreen[] = [];
  const rail: ParsedRail[] = [];
  const pois: ParsedPoi[] = [];
  const stationCandidates: MetroStationCandidate[] = [];
  const namedStopsByElKey = new Map<string, NamedMemberStop[]>();
  const treeNodes: ParsedTreePoint[] = [];
  const treeRows: ParsedTreeRow[] = [];
  const streetLamps: ParsedPropPoint[] = [];
  const trafficSignals: ParsedPropPoint[] = [];
  const crossings: ParsedCrossing[] = [];
  const plazas: ParsedPlaza[] = [];
  const placeNodes: OsmNode[] = [];

  const railLineByWayId = new Map<number, string>();

  for (const res of responses) {
    for (const el of res.elements) {
      if (el.type === 'node') {
        nodes.set(el.id, el);
      } else if (el.type === 'way') {
        waysById.set(el.id, el);
      } else if (
        el.type === 'relation' &&
        (el.tags?.route === 'subway' ||
          el.tags?.route === 'light_rail' ||
          el.tags?.route === 'tram')
      ) {
        const relLabel = (el.tags.name ?? '').trim() || (el.tags.ref ?? '').trim();
        if (!relLabel) continue;
        for (const m of el.members) {
          if (m.type === 'way') {
            if (!railLineByWayId.has(m.ref) || el.tags.name?.trim()) {
              railLineByWayId.set(m.ref, relLabel);
            }
          }
        }
      }
    }
  }

  for (const res of responses) {
    for (const el of res.elements) {
      if (el.type === 'node') {
        const tags = el.tags;
        if (!tags) continue;
        if (tags.place && !placeSeen.has(el.id)) {
          placeSeen.add(el.id);
          placeNodes.push(el);
        }
        const isMetroStation = isRailStationTags(tags);
        const isBusStation =
          !isMetroStation &&
          !isHistoricOrDisusedRailStationTags(tags) &&
          tags.public_transport === 'station';
        if (isMetroStation && !nodePoiSeen.has(el.id)) {
          nodePoiSeen.add(el.id);
          stationCandidates.push({
            osmId: el.id,
            elKey: `node:${el.id}`,
            name: (tags.name ?? '').trim(),
            x: lngToX(el.lon),
            z: latToZ(el.lat),
            priority: 3,
          });
        } else if ((tags.amenity || isBusStation) && !nodePoiSeen.has(el.id)) {
          nodePoiSeen.add(el.id);
          const category = isBusStation ? 'bus_station' : tags.amenity ?? 'poi';
          const name = (tags.name ?? '').trim();
          if (name) {
            pois.push({
              osmId: el.id,
              name,
              category,
              x: lngToX(el.lon),
              z: latToZ(el.lat),
            });
          }
        }
        if (tags.natural === 'tree' && !treeNodeSeen.has(el.id)) {
          treeNodeSeen.add(el.id);
          treeNodes.push({ osmId: el.id, x: lngToX(el.lon), z: latToZ(el.lat) });
        }
        if (tags.highway === 'street_lamp' && !lampSeen.has(el.id)) {
          lampSeen.add(el.id);
          streetLamps.push({ osmId: el.id, x: lngToX(el.lon), z: latToZ(el.lat) });
        } else if (tags.highway === 'traffic_signals' && !signalSeen.has(el.id)) {
          signalSeen.add(el.id);
          trafficSignals.push({ osmId: el.id, x: lngToX(el.lon), z: latToZ(el.lat) });
        } else if ((tags.highway === 'crossing' || tags.highway === 'stop') && !crossingSeen.has(el.id)) {
          crossingSeen.add(el.id);
          crossings.push({
            osmId: el.id,
            kind: tags.highway === 'stop' ? 'stop' : 'crossing',
            x: lngToX(el.lon),
            z: latToZ(el.lat),
          });
        }
        continue;
      }

      if (el.type === 'way') {
        if (waySeen.has(el.id)) continue;
        waySeen.add(el.id);
        const tags = el.tags;
        if (!tags) continue;

        const pts: PointXZ[] = [];
        const nodeIds: number[] = [];
        if (el.geometry && el.geometry.length >= 2) {
          for (let i = 0; i < el.geometry.length; i++) {
            pts.push([lngToX(el.geometry[i].lon), latToZ(el.geometry[i].lat)]);
            nodeIds.push(el.nodes?.[i] ?? -(el.id * 1000 + i));
          }
        } else {
          for (const nid of el.nodes) {
            const n = nodes.get(nid);
            if (!n) continue;
            pts.push([lngToX(n.lon), latToZ(n.lat)]);
            nodeIds.push(nid);
          }
        }
        if (pts.length < 2) continue;

        if (tags.highway && !(tags.highway === 'pedestrian' && tags.area === 'yes') && !tags['area:highway']) {
          const cls = classifyHighway(tags.highway, tags);
          if (cls) {
            let oneway: -1 | 0 | 1 = 0;
            if (tags.oneway === '-1') oneway = -1;
            else if (isTruthyTag(tags.oneway) || tags.junction === 'roundabout') oneway = 1;
            const layer = Number.parseInt(tags.layer ?? '0', 10) || 0;
            roads.push({
              osmId: el.id,
              nodeIds,
              pts,
              bbox: bboxOfPointsXZ(pts),
              roadClass: cls.roadClass,
              widthM: cls.widthM,
              oneway,
              bridge: isTruthyTag(tags.bridge),
              tunnel: isTruthyTag(tags.tunnel),
              layer,
              name: tags.name ?? '',
            });
          }
        }

        if (tags.building && pts.length >= 3) {
          const ring = simplifyPolygonRing(pts, 0.3, 32);
          if (ring.length >= 3) {
            const info = classifyBuilding(tags);
            buildings.push({
              osmId: el.id,
              ring,
              bbox: bboxOfPointsXZ(ring),
              centroid: ringCentroidXZ(ring),
              styleCode: info.styleCode,
              floors: info.floors,
              heightM: info.heightM,
              name: tags.name ?? '',
            });
          }
        }

        if (tags.waterway === 'river' || tags.waterway === 'stream' || tags.waterway === 'canal') {
          const name = tags.name ?? '';
          const isRiver = isMedellinRiver(name, tags.waterway);
          const widthM = parseNumericTag(tags.width) ?? (isRiver ? 22 : tags.waterway === 'canal' ? 6 : 4);
          water.push({
            osmId: el.id,
            isRiver,
            isPolygon: false,
            widthM,
            name,
            pts,
            bbox: bboxOfPointsXZ(pts),
          });
        } else if (tags.natural === 'water' && pts.length >= 3) {
          const name = tags.name ?? '';
          water.push({
            osmId: el.id,
            isRiver: isMedellinRiver(name, undefined),
            isPolygon: true,
            widthM: 0,
            name,
            pts,
            bbox: bboxOfPointsXZ(pts),
          });
        }

        const railKind = classifyRailKind(tags);
        if (railKind) {
          const layer = Number.parseInt(tags.layer ?? '0', 10) || 0;
          const railName =
            (tags.name ?? '').trim() ||
            (tags.ref ?? '').trim() ||
            railLineByWayId.get(el.id) ||
            '';
          rail.push({
            osmId: el.id,
            kind: railKind,
            bridge: isTruthyTag(tags.bridge),
            tunnel: isTruthyTag(tags.tunnel),
            layer,
            name: railName,
            pts,
            bbox: bboxOfPointsXZ(pts),
          });
        }

        if (tags.natural === 'tree_row' && pts.length >= 2) {
          treeRows.push({
            osmId: el.id,
            pts,
            bbox: bboxOfPointsXZ(pts),
          });
        }

        if (isRailStationTags(tags)) {
          const center = computeWayCenterXZ(el, nodes) ?? averagePointsXZ(pts);
          if (center) {
            stationCandidates.push({
              osmId: el.id,
              elKey: `way:${el.id}`,
              name: (tags.name ?? '').trim(),
              x: center[0],
              z: center[1],
              priority: 3,
            });
          }
        }

        if (isPlazaPolygon(tags) && pts.length >= 3) {
          plazas.push({
            osmId: el.id,
            name: tags.name ?? '',
            pts,
            bbox: bboxOfPointsXZ(pts),
          });
        } else {
          const greenKind = classifyGreenKind(tags);
          if (greenKind !== null && pts.length >= 3) {
            green.push({
              osmId: el.id,
              kind: greenKind,
              isPark: tags.leisure === 'park',
              name: tags.name ?? '',
              pts,
              bbox: bboxOfPointsXZ(pts),
            });
          }
        }
        continue;
      }

      if (el.type === 'relation') {
        if (relSeen.has(el.id)) continue;
        relSeen.add(el.id);
        const tags = el.tags;
        if (!tags) continue;
        if (tags.building) {
          const mp = extractRelationMultiPolygonXZ(el);
          const info = classifyBuilding(tags);
          for (const poly of mp) {
            const ring = simplifyPolygonRing(poly[0], 0.3, 32);
            if (ring.length >= 3) {
              buildings.push({
                osmId: el.id,
                ring,
                bbox: bboxOfPointsXZ(ring),
                centroid: ringCentroidXZ(ring),
                styleCode: info.styleCode,
                floors: info.floors,
                heightM: info.heightM,
                name: tags.name ?? '',
              });
            }
          }
        } else if (tags.natural === 'water') {
          const mp = extractRelationMultiPolygonXZ(el);
          const name = tags.name ?? '';
          for (const poly of mp) {
            if (poly[0].length >= 3) {
              water.push({
                osmId: el.id,
                isRiver: isMedellinRiver(name, undefined),
                isPolygon: true,
                widthM: 0,
                name,
                pts: poly[0],
                bbox: bboxOfPointsXZ(poly[0]),
              });
            }
          }
        } else if (tags.public_transport === 'stop_area') {
          const resolvedMembers: Array<{
            center: PointXZ;
            tags: OsmTags | undefined;
            key: string;
            role: string;
          }> = [];
          const namedStops: NamedMemberStop[] = [];
          let hasRailMember = false;

          for (const m of el.members) {
            const info = resolveMemberCenterAndTags(m, nodes, waysById);
            if (!info) continue;
            resolvedMembers.push({ ...info, role: m.role });
            if (isRailwayMemberTags(info.tags)) {
              hasRailMember = true;
            }
            const mName = (info.tags?.name ?? '').trim();
            if (mName && isStopOrPlatformRole(m.role)) {
              namedStops.push({ name: mName, x: info.center[0], z: info.center[1] });
            }
          }

          if (namedStops.length > 0) {
            for (const rm of resolvedMembers) {
              let bucket = namedStopsByElKey.get(rm.key);
              if (!bucket) {
                bucket = [];
                namedStopsByElKey.set(rm.key, bucket);
              }
              bucket.push(...namedStops);
            }
          }

          if (!isHistoricOrDisusedRailStationTags(tags) && hasRailMember && resolvedMembers.length > 0) {
            const preferred = resolvedMembers.filter(
              (rm) => isRailwayMemberTags(rm.tags) || isStopOrPlatformRole(rm.role)
            );
            const centerPts = (preferred.length > 0 ? preferred : resolvedMembers).map(
              (rm) => rm.center
            );
            const center = averagePointsXZ(centerPts);
            if (center) {
              const relName = (tags.name ?? '').trim();
              const stationName = relName || pickNearestNamedStop(center[0], center[1], namedStops);
              if (stationName) {
                stationCandidates.push({
                  osmId: el.id,
                  elKey: `rel:${el.id}`,
                  name: stationName,
                  x: center[0],
                  z: center[1],
                  priority: 2,
                });
              }
            }
          }
        } else if (tags.route === 'subway') {
          const namedStops: NamedMemberStop[] = [];
          const memberKeys: string[] = [];
          for (const m of el.members) {
            const info = resolveMemberCenterAndTags(m, nodes, waysById);
            if (!info) continue;
            memberKeys.push(info.key);
            if (!isStopOrPlatformRole(m.role)) continue;
            if (isHistoricOrDisusedRailStationTags(info.tags)) continue;
            const mName = (info.tags?.name ?? '').trim();
            if (!mName) continue;
            namedStops.push({ name: mName, x: info.center[0], z: info.center[1] });
            stationCandidates.push({
              osmId: m.ref,
              elKey: info.key,
              name: mName,
              x: info.center[0],
              z: info.center[1],
              priority: 1,
            });
          }
          if (namedStops.length > 0) {
            for (const mk of memberKeys) {
              let bucket = namedStopsByElKey.get(mk);
              if (!bucket) {
                bucket = [];
                namedStopsByElKey.set(mk, bucket);
              }
              bucket.push(...namedStops);
            }
          }
        }
      }
    }
  }

  const mergedStations = deduplicateMetroStations(stationCandidates, namedStopsByElKey);
  for (const st of mergedStations) {
    pois.push(st);
  }

  return {
    roads,
    buildings,
    water,
    green,
    rail,
    pois,
    treeNodes,
    treeRows,
    streetLamps,
    trafficSignals,
    crossings,
    plazas,
    placeNodes,
  };
}

function pointToPolygonDistXZ(px: number, pz: number, pts: ReadonlyArray<PointXZ>): number {
  if (pts.length < 3) return Infinity;
  if (pointInPolygonXZ(px, pz, [pts as PointXZ[]])) return 0;
  let bestSq = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dSq = pointToSegmentDistSqXZ(px, pz, a[0], a[1], b[0], b[1]);
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

/**
 * Promotes the closest leisure=park (if closer than any existing plaza / place=square
 * and within maxDistM of the region teleport point) from green to plazas.
 */
export function promoteNearestParkToPlaza(
  catalog: ParsedOsmCatalog,
  teleportX: number,
  teleportZ: number,
  maxDistM = 200
): boolean {
  let bestPlazaDist = Infinity;
  for (let i = 0; i < catalog.plazas.length; i++) {
    const plaza = catalog.plazas[i];
    const d = pointToPolygonDistXZ(teleportX, teleportZ, plaza.pts);
    if (d <= maxDistM && isPlazaParkName(plaza.name)) {
      return false;
    }
    if (d < bestPlazaDist) bestPlazaDist = d;
  }

  let bestGreenIdx = -1;
  let bestGreenDist = maxDistM;
  for (let i = 0; i < catalog.green.length; i++) {
    const g = catalog.green[i];
    if (!g.isPark) continue;
    const d = pointToPolygonDistXZ(teleportX, teleportZ, g.pts);
    if (d <= bestGreenDist && d < bestPlazaDist) {
      bestGreenDist = d;
      bestGreenIdx = i;
    }
  }

  if (bestGreenIdx < 0) return false;
  const [promoted] = catalog.green.splice(bestGreenIdx, 1);
  catalog.plazas.push({
    osmId: promoted.osmId,
    name: promoted.name,
    pts: promoted.pts,
    bbox: promoted.bbox,
  });
  return true;
}

/**
 * Smooths longitudinal road elevations and clamps maximum grade to 18%.
 */
function computeSmoothedRoadElevations(
  pts: ReadonlyArray<PointXZ>,
  baseHeightsM: Float32Array,
  minX: number,
  minZ: number
): number[] {
  const n = HEIGHT_SAMPLES_PER_SIDE;
  const raw = pts.map((p) =>
    sampleHeightGridBilinear(
      baseHeightsM,
      minX,
      minZ,
      HEIGHT_SAMPLES_PER_SIDE,
      HEIGHT_SAMPLES_PER_SIDE,
      HEIGHT_SPACING_M,
      p[0],
      p[1]
    )
  );
  if (raw.length <= 1) return raw;

  // Light moving average along polyline
  const smoothed = raw.slice();
  for (let i = 1; i < raw.length - 1; i++) {
    smoothed[i] = raw[i - 1] * 0.25 + raw[i] * 0.5 + raw[i + 1] * 0.25;
  }

  // Forward/backward clamp to 18% longitudinal slope
  const maxSlope = 0.18;
  for (let i = 1; i < smoothed.length; i++) {
    const dist = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const maxDelta = dist * maxSlope;
    const diff = smoothed[i] - smoothed[i - 1];
    if (diff > maxDelta) smoothed[i] = smoothed[i - 1] + maxDelta;
    else if (diff < -maxDelta) smoothed[i] = smoothed[i - 1] - maxDelta;
  }
  for (let i = smoothed.length - 2; i >= 0; i--) {
    const dist = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    const maxDelta = dist * maxSlope;
    const diff = smoothed[i] - smoothed[i + 1];
    if (diff > maxDelta) smoothed[i] = smoothed[i + 1] + maxDelta;
    else if (diff < -maxDelta) smoothed[i] = smoothed[i + 1] - maxDelta;
  }
  void n;
  return smoothed;
}

/**
 * Grades terrain for at-grade roads (flat width + 4m corridor, 6m talud) and carves water channels.
 * Never overwrites locked border cells shared with already-baked neighboring tiles.
 */
function gradeTileTerrain(
  heightsM: Float32Array,
  tileBBox: BBoxXZ,
  roads: ReadonlyArray<ParsedRoadWay>,
  waterList: ReadonlyArray<ParsedWater>,
  lockedEdges: NeighborLockedEdges
): void {
  const N = HEIGHT_SAMPLES_PER_SIDE;
  const lockedMask = buildLockedBorderMask(lockedEdges);
  const originalHeights = new Float32Array(heightsM);

  // 1. At-grade roads (skip bridges and tunnels)
  for (const r of roads) {
    if (r.bridge || r.tunnel) continue;
    const roadElevs = computeSmoothedRoadElevations(r.pts, originalHeights, tileBBox.minX, tileBBox.minZ);
    const flatHalf = r.widthM * 0.5 + 2.0; // (width + 4m) flat corridor
    const outerHalf = flatHalf + 6.0; // 6 m embankment blend

    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i];
      const b = r.pts[i + 1];
      const segMinX = Math.min(a[0], b[0]) - outerHalf;
      const segMaxX = Math.max(a[0], b[0]) + outerHalf;
      const segMinZ = Math.min(a[1], b[1]) - outerHalf;
      const segMaxZ = Math.max(a[1], b[1]) + outerHalf;
      if (segMaxX < tileBBox.minX || segMinX > tileBBox.maxX || segMaxZ < tileBBox.minZ || segMinZ > tileBBox.maxZ) {
        continue;
      }

      const cx0 = Math.max(0, Math.floor((segMinX - tileBBox.minX) / HEIGHT_SPACING_M));
      const cx1 = Math.min(N - 1, Math.ceil((segMaxX - tileBBox.minX) / HEIGHT_SPACING_M));
      const rz0 = Math.max(0, Math.floor((segMinZ - tileBBox.minZ) / HEIGHT_SPACING_M));
      const rz1 = Math.min(N - 1, Math.ceil((segMaxZ - tileBBox.minZ) / HEIGHT_SPACING_M));

      const vx = b[0] - a[0];
      const vz = b[1] - a[1];
      const lenSq = vx * vx + vz * vz;

      for (let rz = rz0; rz <= rz1; rz++) {
        const wz = tileBBox.minZ + rz * HEIGHT_SPACING_M;
        for (let cx = cx0; cx <= cx1; cx++) {
          const idx = rz * N + cx;
          if (lockedMask[idx]) continue;
          const wx = tileBBox.minX + cx * HEIGHT_SPACING_M;
          const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((wx - a[0]) * vx + (wz - a[1]) * vz) / lenSq)) : 0;
          const px = a[0] + t * vx;
          const pz = a[1] + t * vz;
          const dist = Math.hypot(wx - px, wz - pz);
          if (dist > outerHalf) continue;

          const targetY = roadElevs[i] * (1 - t) + roadElevs[i + 1] * t;
          const weight = dist <= flatHalf ? 1 : 1 - (dist - flatHalf) / 6.0;
          const smoothW = weight * weight * (3 - 2 * weight);
          heightsM[idx] = heightsM[idx] * (1 - smoothW) + targetY * smoothW;
        }
      }
    }
  }

  // 2. Water carving (Río Medellín 5 m deep, streams/quebradas 1.5 m deep)
  for (const w of waterList) {
    const carveDepth = w.isRiver ? 5.0 : 1.5;
    if (w.isPolygon) {
      const cx0 = Math.max(0, Math.floor((w.bbox.minX - tileBBox.minX) / HEIGHT_SPACING_M));
      const cx1 = Math.min(N - 1, Math.ceil((w.bbox.maxX - tileBBox.minX) / HEIGHT_SPACING_M));
      const rz0 = Math.max(0, Math.floor((w.bbox.minZ - tileBBox.minZ) / HEIGHT_SPACING_M));
      const rz1 = Math.min(N - 1, Math.ceil((w.bbox.maxZ - tileBBox.minZ) / HEIGHT_SPACING_M));
      for (let rz = rz0; rz <= rz1; rz++) {
        const wz = tileBBox.minZ + rz * HEIGHT_SPACING_M;
        for (let cx = cx0; cx <= cx1; cx++) {
          const idx = rz * N + cx;
          if (lockedMask[idx]) continue;
          const wx = tileBBox.minX + cx * HEIGHT_SPACING_M;
          if (pointInPolygonXZ(wx, wz, [w.pts])) {
            heightsM[idx] = Math.min(heightsM[idx], originalHeights[idx] - carveDepth);
          }
        }
      }
    } else {
      const halfW = Math.max(2, w.widthM * 0.5);
      const bankW = halfW + 4.0;
      for (let i = 0; i < w.pts.length - 1; i++) {
        const a = w.pts[i];
        const b = w.pts[i + 1];
        const cx0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - bankW - tileBBox.minX) / HEIGHT_SPACING_M));
        const cx1 = Math.min(N - 1, Math.ceil((Math.max(a[0], b[0]) + bankW - tileBBox.minX) / HEIGHT_SPACING_M));
        const rz0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - bankW - tileBBox.minZ) / HEIGHT_SPACING_M));
        const rz1 = Math.min(N - 1, Math.ceil((Math.max(a[1], b[1]) + bankW - tileBBox.minZ) / HEIGHT_SPACING_M));

        for (let rz = rz0; rz <= rz1; rz++) {
          const wz = tileBBox.minZ + rz * HEIGHT_SPACING_M;
          for (let cx = cx0; cx <= cx1; cx++) {
            const idx = rz * N + cx;
            if (lockedMask[idx]) continue;
            const wx = tileBBox.minX + cx * HEIGHT_SPACING_M;
            const dist = Math.sqrt(pointToSegmentDistSqXZ(wx, wz, a[0], a[1], b[0], b[1]));
            if (dist > bankW) continue;
            const factor = dist <= halfW ? 1 : 1 - (dist - halfW) / 4.0;
            heightsM[idx] -= carveDepth * factor;
          }
        }
      }
    }
  }

  // Strictly lock shared neighbor border heights (0.0 m seam)
  applyLockedBordersToMeters(heightsM, lockedEdges);
}

function samplePillarsAlongPolyline(
  pts: ReadonlyArray<PointXZ>,
  intervalM: number,
  centerX: number,
  centerZ: number
): number[] {
  const out: number[] = [];
  let acc = 0;
  let nextDist = intervalM;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen < 0.1) continue;
    while (acc + segLen >= nextDist) {
      const t = (nextDist - acc) / segLen;
      const px = a[0] + t * (b[0] - a[0]);
      const pz = a[1] + t * (b[1] - a[1]);
      out.push(toLocalDm(px, centerX), toLocalDm(pz, centerZ));
      nextDist += intervalM;
    }
    acc += segLen;
  }
  return out;
}

export function buildTileData(
  ix: number,
  iz: number,
  regionId: string,
  baseHeightsM: Float32Array,
  catalog: ParsedOsmCatalog,
  boundaries: ReadonlyArray<ResolvedBoundary>,
  municipalities: string[],
  barrios: string[],
  lockedEdges: NeighborLockedEdges,
  fallbackMunicipality: string = regionId
): BuiltTileResult {
  const bbox = tileBoundsXZ(ix, iz);
  const center = tileCenterXZ(ix, iz);
  const id = tileKey(ix, iz);

  // Clone base heights and apply margin-filtered local features
  const expandedBBox: BBoxXZ = {
    minX: bbox.minX - 60,
    maxX: bbox.maxX + 60,
    minZ: bbox.minZ - 60,
    maxZ: bbox.maxZ + 60,
  };

  const nearbyRoads = catalog.roads.filter((r) => bboxesOverlapXZ(r.bbox, expandedBBox));
  const nearbyWater = catalog.water.filter((w) => bboxesOverlapXZ(w.bbox, expandedBBox));
  const nearbyRail = catalog.rail.filter((r) => bboxesOverlapXZ(r.bbox, expandedBBox));
  const nearbyGreen = catalog.green.filter((g) => bboxesOverlapXZ(g.bbox, bbox));
  const nearbyPlazas = catalog.plazas.filter((p) => bboxesOverlapXZ(p.bbox, bbox));
  const nearbyTreeRows = catalog.treeRows.filter((tr) => bboxesOverlapXZ(tr.bbox, bbox));

  const gradedM = new Float32Array(baseHeightsM);
  gradeTileTerrain(gradedM, bbox, nearbyRoads, nearbyWater, lockedEdges);

  const heightDm = floatMetersToHeightDm(gradedM);
  // Guarantee bit-exact match with locked neighbor Int16 border samples
  applyLockedBordersToDm(heightDm, lockedEdges);

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < heightDm.length; i++) {
    const m = HEIGHT_BASE_M + heightDm[i] * 0.1;
    if (m < minY) minY = m;
    if (m > maxY) maxY = m;
  }

  const sampleY = (wx: number, wz: number): number =>
    sampleHeightGridBilinear(gradedM, bbox.minX, bbox.minZ, HEIGHT_SAMPLES_PER_SIDE, HEIGHT_SAMPLES_PER_SIDE, HEIGHT_SPACING_M, wx, wz);

  // Roads: split into clipped renderRoads and unclipped graphEdges (owned strictly by midpoint tile)
  const renderRoads: RenderRoad[] = [];
  const graphEdges: GraphEdge[] = [];
  let roadMeters = 0;
  let bridgesCount = 0;
  let tunnelsCount = 0;

  for (const r of nearbyRoads) {
    let bridgeStartY = 0;
    let bridgeEndY = 0;
    let totalLen = 0;
    const cumLen: number[] = [0];
    for (let i = 0; i < r.pts.length - 1; i++) {
      totalLen += Math.hypot(r.pts[i + 1][0] - r.pts[i][0], r.pts[i + 1][1] - r.pts[i][1]);
      cumLen.push(totalLen);
    }
    if (r.bridge && r.pts.length >= 2) {
      bridgeStartY = sampleY(r.pts[0][0], r.pts[0][1]);
      bridgeEndY = sampleY(r.pts[r.pts.length - 1][0], r.pts[r.pts.length - 1][1]);
    }
    const minClearance = Math.max(5, r.layer * 6);

    const clippedRuns: Array<{ pts: PointXZ[]; yM: number[]; hasBridge: boolean }> = [];
    let currentPts: PointXZ[] = [];
    let currentY: number[] = [];

    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i];
      const b = r.pts[i + 1];

      // Graph edge ownership: strictly the single tile whose index matches the unclipped midpoint
      const midX = (a[0] + b[0]) * 0.5;
      const midZ = (a[1] + b[1]) * 0.5;
      const midTile = worldToTileIndex(midX, midZ);
      if (midTile.ix === ix && midTile.iz === iz) {
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        roadMeters += segLen;
        const aFrac = totalLen > 1e-6 ? cumLen[i] / totalLen : 0;
        const bFrac = totalLen > 1e-6 ? cumLen[i + 1] / totalLen : 1;
        const aY = r.bridge
          ? Math.max(sampleY(a[0], a[1]) + minClearance, bridgeStartY + (bridgeEndY - bridgeStartY) * aFrac)
          : sampleY(a[0], a[1]);
        const bY = r.bridge
          ? Math.max(sampleY(b[0], b[1]) + minClearance, bridgeStartY + (bridgeEndY - bridgeStartY) * bFrac)
          : sampleY(b[0], b[1]);

        graphEdges.push({
          aOsmId: r.nodeIds[i],
          bOsmId: r.nodeIds[i + 1],
          ax: a[0],
          az: a[1],
          bx: b[0],
          bz: b[1],
          aYdm: Math.round((aY - HEIGHT_BASE_M) * 10),
          bYdm: Math.round((bY - HEIGHT_BASE_M) * 10),
          roadClass: r.roadClass,
          widthM: r.widthM,
          oneway: r.oneway,
          bridge: r.bridge,
          tunnel: r.tunnel,
          layer: r.layer,
          name: r.name,
        });
      }

      // Render road clipping (half-open on maxX / maxZ to prevent double-drawing on shared borders)
      const clip = clipSegmentToBBoxXZ(a[0], a[1], b[0], b[1], bbox);
      if (!clip) {
        if (currentPts.length >= 2) {
          clippedRuns.push({ pts: currentPts, yM: currentY, hasBridge: r.bridge });
        }
        currentPts = [];
        currentY = [];
        continue;
      }

      const yAt = (tSeg: number, wx: number, wz: number): number => {
        if (!r.bridge) return sampleY(wx, wz);
        const sFrac = totalLen > 1e-6 ? (cumLen[i] + tSeg * (cumLen[i + 1] - cumLen[i])) / totalLen : 0;
        const deckLinear = bridgeStartY + (bridgeEndY - bridgeStartY) * sFrac;
        return Math.max(sampleY(wx, wz) + minClearance, deckLinear);
      };

      const startPt: PointXZ = [clip.ax, clip.az];
      const endPt: PointXZ = [clip.bx, clip.bz];
      if (currentPts.length === 0) {
        currentPts.push(startPt);
        currentY.push(yAt(clip.t0, startPt[0], startPt[1]));
      }
      currentPts.push(endPt);
      currentY.push(yAt(clip.t1, endPt[0], endPt[1]));
    }
    if (currentPts.length >= 2) {
      clippedRuns.push({ pts: currentPts, yM: currentY, hasBridge: r.bridge });
    }

    if (r.bridge && clippedRuns.length > 0) bridgesCount++;
    if (r.tunnel && clippedRuns.length > 0) tunnelsCount++;

    for (const run of clippedRuns) {
      const ptsDm: number[] = [];
      for (const p of run.pts) {
        ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
      }
      const roadObj: RenderRoad = {
        osmId: r.osmId,
        roadClass: r.roadClass,
        widthM: r.widthM,
        oneway: r.oneway,
        name: r.name,
        bridge: r.bridge,
        tunnel: r.tunnel,
        layer: r.layer,
        ptsDm,
      };
      if (r.bridge) {
        roadObj.yDm = run.yM.map((y) => Math.round((y - HEIGHT_BASE_M) * 10));
        roadObj.pillarsDm = samplePillarsAlongPolyline(run.pts, 25, center.x, center.z);
      }
      if (r.tunnel && r.pts.length >= 2) {
        const portals: number[] = [];
        for (const ep of [r.pts[0], r.pts[r.pts.length - 1]]) {
          if (ep[0] >= bbox.minX && ep[0] < bbox.maxX && ep[1] >= bbox.minZ && ep[1] < bbox.maxZ) {
            portals.push(toLocalDm(ep[0], center.x), toLocalDm(ep[1], center.z));
          }
        }
        if (portals.length > 0) roadObj.tunnelPortalsDm = portals;
      }
      renderRoads.push(roadObj);
    }
  }

  // Buildings: strictly owned by the tile containing centroid
  const buildings: TileBuilding[] = [];
  for (const b of catalog.buildings) {
    const owner = worldToTileIndex(b.centroid[0], b.centroid[1]);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    let minBase = Infinity;
    const polyDm: number[] = [];
    for (const p of b.ring) {
      const y = sampleY(p[0], p[1]);
      if (y < minBase) minBase = y;
      polyDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
    }
    if (!Number.isFinite(minBase)) minBase = HEIGHT_BASE_M;
    buildings.push({
      osmId: b.osmId,
      styleCode: b.styleCode,
      floors: b.floors,
      heightDm: Math.round(b.heightM * 10),
      baseYdm: Math.round((minBase - HEIGHT_BASE_M) * 10),
      name: b.name,
      polyDm,
    });
  }

  // Water
  const water: TileWater[] = [];
  for (const w of nearbyWater) {
    if (w.isPolygon) {
      const clipped = clipRingToBBoxXZ(w.pts, bbox);
      if (clipped.length >= 3) {
        const ptsDm: number[] = [];
        for (const p of clipped) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
        water.push({
          osmId: w.osmId,
          isRiver: w.isRiver,
          isPolygon: true,
          widthDm: 0,
          name: w.name,
          ptsDm,
        });
      }
    } else {
      let current: PointXZ[] = [];
      for (let i = 0; i < w.pts.length - 1; i++) {
        const clip = clipSegmentToBBoxXZ(w.pts[i][0], w.pts[i][1], w.pts[i + 1][0], w.pts[i + 1][1], bbox);
        if (!clip) {
          if (current.length >= 2) {
            const ptsDm: number[] = [];
            for (const p of current) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
            water.push({
              osmId: w.osmId,
              isRiver: w.isRiver,
              isPolygon: false,
              widthDm: Math.round(w.widthM * 10),
              name: w.name,
              ptsDm,
            });
          }
          current = [];
          continue;
        }
        if (current.length === 0) current.push([clip.ax, clip.az]);
        current.push([clip.bx, clip.bz]);
      }
      if (current.length >= 2) {
        const ptsDm: number[] = [];
        for (const p of current) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
        water.push({
          osmId: w.osmId,
          isRiver: w.isRiver,
          isPolygon: false,
          widthDm: Math.round(w.widthM * 10),
          name: w.name,
          ptsDm,
        });
      }
    }
  }

  // Green areas
  const green: TileGreenArea[] = [];
  for (const g of nearbyGreen) {
    const clipped = clipRingToBBoxXZ(g.pts, bbox);
    if (clipped.length >= 3) {
      const ptsDm: number[] = [];
      for (const p of clipped) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
      green.push({
        osmId: g.osmId,
        kind: g.kind,
        name: g.name,
        ptsDm,
      });
    }
  }

  // Rail / Metro viaducts (clearance 8m, pillars every 30m)
  const rail: TileRail[] = [];
  for (const rl of nearbyRail) {
    let current: PointXZ[] = [];
    for (let i = 0; i < rl.pts.length - 1; i++) {
      const clip = clipSegmentToBBoxXZ(rl.pts[i][0], rl.pts[i][1], rl.pts[i + 1][0], rl.pts[i + 1][1], bbox);
      if (!clip) {
        if (current.length >= 2) {
          const ptsDm: number[] = [];
          const yDm: number[] = [];
          for (const p of current) {
            ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
            yDm.push(Math.round((sampleY(p[0], p[1]) + (rl.bridge ? 8 : 0) - HEIGHT_BASE_M) * 10));
          }
          const railObj: TileRail = {
            osmId: rl.osmId,
            kind: rl.kind,
            bridge: rl.bridge,
            tunnel: rl.tunnel,
            layer: rl.layer,
            name: rl.name,
            ptsDm,
          };
          if (rl.bridge) {
            railObj.yDm = yDm;
            railObj.pillarsDm = samplePillarsAlongPolyline(current, 30, center.x, center.z);
          }
          rail.push(railObj);
        }
        current = [];
        continue;
      }
      if (current.length === 0) current.push([clip.ax, clip.az]);
      current.push([clip.bx, clip.bz]);
    }
    if (current.length >= 2) {
      const ptsDm: number[] = [];
      const yDm: number[] = [];
      for (const p of current) {
        ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
        yDm.push(Math.round((sampleY(p[0], p[1]) + (rl.bridge ? 8 : 0) - HEIGHT_BASE_M) * 10));
      }
      const railObj: TileRail = {
        osmId: rl.osmId,
        kind: rl.kind,
        bridge: rl.bridge,
        tunnel: rl.tunnel,
        layer: rl.layer,
        name: rl.name,
        ptsDm,
      };
      if (rl.bridge) {
        railObj.yDm = yDm;
        railObj.pillarsDm = samplePillarsAlongPolyline(current, 30, center.x, center.z);
      }
      rail.push(railObj);
    }
  }

  // POIs strictly owned by this tile
  const pois: TilePoi[] = [];
  for (const poi of catalog.pois) {
    const owner = worldToTileIndex(poi.x, poi.z);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    pois.push({
      osmId: poi.osmId,
      name: poi.name,
      category: poi.category,
      xDm: toLocalDm(poi.x, center.x),
      zDm: toLocalDm(poi.z, center.z),
      yDm: Math.round((sampleY(poi.x, poi.z) - HEIGHT_BASE_M) * 10),
    });
  }

  // Trees (individual points owned by tile + tree rows clipped to tile)
  const trees: TileTree[] = [];
  for (const t of catalog.treeNodes) {
    const owner = worldToTileIndex(t.x, t.z);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    trees.push({
      osmId: t.osmId,
      kind: 'tree',
      ptsDm: [toLocalDm(t.x, center.x), toLocalDm(t.z, center.z)],
    });
  }
  for (const row of nearbyTreeRows) {
    let current: PointXZ[] = [];
    for (let i = 0; i < row.pts.length - 1; i++) {
      const clip = clipSegmentToBBoxXZ(row.pts[i][0], row.pts[i][1], row.pts[i + 1][0], row.pts[i + 1][1], bbox);
      if (!clip) {
        if (current.length >= 2) {
          const ptsDm: number[] = [];
          for (const p of current) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
          trees.push({ osmId: row.osmId, kind: 'tree_row', ptsDm });
        }
        current = [];
        continue;
      }
      if (current.length === 0) current.push([clip.ax, clip.az]);
      current.push([clip.bx, clip.bz]);
    }
    if (current.length >= 2) {
      const ptsDm: number[] = [];
      for (const p of current) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
      trees.push({ osmId: row.osmId, kind: 'tree_row', ptsDm });
    }
  }

  // Street lamps strictly owned by this tile
  const streetLamps: TilePropPoint[] = [];
  for (const lamp of catalog.streetLamps) {
    const owner = worldToTileIndex(lamp.x, lamp.z);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    streetLamps.push({
      osmId: lamp.osmId,
      xDm: toLocalDm(lamp.x, center.x),
      zDm: toLocalDm(lamp.z, center.z),
      yDm: Math.round((sampleY(lamp.x, lamp.z) - HEIGHT_BASE_M) * 10),
    });
  }

  // Traffic signals strictly owned by this tile
  const trafficSignals: TilePropPoint[] = [];
  for (const sig of catalog.trafficSignals) {
    const owner = worldToTileIndex(sig.x, sig.z);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    trafficSignals.push({
      osmId: sig.osmId,
      xDm: toLocalDm(sig.x, center.x),
      zDm: toLocalDm(sig.z, center.z),
      yDm: Math.round((sampleY(sig.x, sig.z) - HEIGHT_BASE_M) * 10),
    });
  }

  // Crossings & stop signs strictly owned by this tile
  const crossings: TileCrossing[] = [];
  for (const cr of catalog.crossings) {
    const owner = worldToTileIndex(cr.x, cr.z);
    if (owner.ix !== ix || owner.iz !== iz) continue;
    crossings.push({
      osmId: cr.osmId,
      kind: cr.kind,
      xDm: toLocalDm(cr.x, center.x),
      zDm: toLocalDm(cr.z, center.z),
      yDm: Math.round((sampleY(cr.x, cr.z) - HEIGHT_BASE_M) * 10),
    });
  }

  // Paved plazas clipped to this tile
  const plazas: TilePlaza[] = [];
  for (const pl of nearbyPlazas) {
    const clipped = clipRingToBBoxXZ(pl.pts, bbox);
    if (clipped.length >= 3) {
      const ptsDm: number[] = [];
      for (const p of clipped) ptsDm.push(toLocalDm(p[0], center.x), toLocalDm(p[1], center.z));
      plazas.push({
        osmId: pl.osmId,
        name: pl.name,
        ptsDm,
      });
    }
  }

  const boundaryGrid = buildBoundaryGridForTile(
    bbox.minX,
    bbox.minZ,
    BOUNDARY_GRID_SIDE,
    BOUNDARY_CELL_M,
    boundaries,
    municipalities,
    barrios,
    fallbackMunicipality
  );

  return {
    tile: {
      id,
      ix,
      iz,
      centerX: center.x,
      centerZ: center.z,
      region: regionId,
      renderRoads,
      graphEdges,
      buildings,
      water,
      green,
      rail,
      pois,
      trees,
      streetLamps,
      trafficSignals,
      crossings,
      plazas,
      boundaryGrid,
    },
    heightDm,
    minY,
    maxY,
    roadMeters,
    bridgesCount,
    tunnelsCount,
  };
}
