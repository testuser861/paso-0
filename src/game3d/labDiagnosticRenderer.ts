import * as THREE from 'three';
import type { BridgeGroupInfo } from '../world/streaming/bridgeSolver';
import {
  computeDesnivelDecisions,
  formatDesnivelCrossingLine,
  type DesnivelRoadInput,
} from '../world/streaming/experimental/decisionDesnivel';
import { filterDiagnosticJunctionsExperimental } from '../world/streaming/experimentalRoads';
import { GEOMETRY_GENERATOR_VERSION } from '../world/streaming/geometryCache';
import type { JunctionDebugData } from '../world/streaming/roadJunctions';
import {
  computeDiagnosticRoadMetrics,
  computeNonOverlappingLabelPlacements,
  computeSolvedVsRawMetrics,
  detectVisibleJunctionsAndOverlaps,
  formatBridgeGroupSummaryLine,
  formatRoadFullDumpLine,
  formatRoadOverlayLines,
  getRoadSourceTag,
  type DiagnosticLabelCandidate,
  type DiagnosticRoadInput,
} from '../world/streaming/labDiagnosticCapture';
import {
  classifyTunnelRoadTag,
  formatSecondaryTunnelChainDumpLine,
  formatTrenchWallDumpLine,
  formatTunnelChainDumpLine,
  formatTunnelPortalDumpLine,
  isTunnelOrDepressedRoad,
  mergeTileTunnelDiagnostics,
  unpackTunnelChainPoints,
  type LabCaptureMode,
  type TileTunnelDiagnostics,
} from '../world/streaming/tunnelDiagnostics';

export interface LabDiagnosticCaptureResult {
  dataUrl: string;
  blob: Blob | null;
  textDump: string;
  fileName: string;
  visibleRoadCount: number;
  junctionCount: number;
  conflictCount: number;
  width: number;
  height: number;
  viewKind: 'perspective' | 'zenital';
  captureMode: LabCaptureMode;
  googleMapsUrl: string | null;
  centerLatLng: { lat: number; lng: number } | null;
}

export interface DiagnosticJunctionCornerSummary {
  index: number;
  midX: number;
  midZ: number;
  arcLen: number;
  gapDeg: number;
  clsA: number;
  clsB: number;
  mixed: boolean;
}

export interface DiagnosticJunctionSummary {
  id: string;
  tileKey: string;
  centerX: number;
  centerZ: number;
  surfaceY: number;
  legCount: number;
  corners: DiagnosticJunctionCornerSummary[];
}

export interface SidewalkSeamSummary {
  radiusM: number;
  vertsChecked: number;
  stepsOver5mm: number;
  maxStepCm: number;
  maxStepX?: number;
  maxStepZ?: number;
}

export interface LabDiagnosticCaptureParams {
  webglCanvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  roads: ReadonlyArray<DiagnosticRoadInput>;
  junctionDebugs: ReadonlyArray<{ tileKey: string; centerX: number; centerZ: number; debug: JunctionDebugData }>;
  junctionSummaries?: ReadonlyArray<DiagnosticJunctionSummary>;
  bridgeInfosByOsmId?: Map<number, BridgeGroupInfo>;
  activeTileKey: string;
  roadMode: 'clasico';
  selectedRoadOsmId: number | null;
  cameraTarget: { x: number; y: number; z: number };
  cameraDistance: number;
  cameraYaw: number;
  cameraPitch: number;
  editSummaryLine: string;
  sampleRawTerrainY: (x: number, z: number) => number;
  sampleGradedTerrainY?: (x: number, z: number) => number | null;
  viewKind?: 'perspective' | 'zenital';
  googleMapsUrl?: string | null;
  centerLatLng?: { lat: number; lng: number } | null;
  tileBoundsXZ?: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  maxFullLabels?: number;
  experimentalRoads?: boolean;
  loadedNearTiles?: ReadonlyArray<string>;
  experimentalActiveTiles?: ReadonlyArray<string>;
  dtmAvailable?: boolean;
  seamSummaryNearTarget?: SidewalkSeamSummary | null;
  captureMode?: LabCaptureMode;
  tunnelDiagnostics?: ReadonlyArray<TileTunnelDiagnostics>;
  depressedRoadOsmIds?: ReadonlySet<number>;
}

interface ProjectedPt {
  x: number;
  y: number;
}

interface ProjectedSegment {
  a: ProjectedPt;
  b: ProjectedPt;
}

const _camA = new THREE.Vector3();
const _camB = new THREE.Vector3();
const _clip = new THREE.Vector3();

function projectCameraPointToScreen(
  camPt: THREE.Vector3,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  vpW: number,
  vpH: number
): ProjectedPt | null {
  _clip.copy(camPt).applyMatrix4(camera.projectionMatrix);
  if (!Number.isFinite(_clip.x) || !Number.isFinite(_clip.y) || !Number.isFinite(_clip.z)) return null;
  return {
    x: (_clip.x * 0.5 + 0.5) * vpW,
    y: (-_clip.y * 0.5 + 0.5) * vpH,
  };
}

/** Projects a 3D world-space segment to 2D canvas pixels with proper camera near-plane clipping. */
function projectSegmentClipped(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  vpW: number,
  vpH: number
): ProjectedSegment | null {
  const near = Math.max(0.5, camera.near);
  _camA.set(ax, ay, az).applyMatrix4(camera.matrixWorldInverse);
  _camB.set(bx, by, bz).applyMatrix4(camera.matrixWorldInverse);

  const aBehind = _camA.z > -near;
  const bBehind = _camB.z > -near;
  if (aBehind && bBehind) return null;

  if (aBehind) {
    const t = (-near - _camA.z) / (_camB.z - _camA.z);
    _camA.lerp(_camB, t);
  } else if (bBehind) {
    const t = (-near - _camB.z) / (_camA.z - _camB.z);
    _camB.lerp(_camA, t);
  }

  const pA = projectCameraPointToScreen(_camA, camera, vpW, vpH);
  const pB = projectCameraPointToScreen(_camB, camera, vpW, vpH);
  if (!pA || !pB) return null;

  // Quick reject when completely outside viewport with margin
  const pad = 40;
  if (
    (pA.x < -pad && pB.x < -pad) ||
    (pA.x > vpW + pad && pB.x > vpW + pad) ||
    (pA.y < -pad && pB.y < -pad) ||
    (pA.y > vpH + pad && pB.y > vpH + pad)
  ) {
    return null;
  }

  return { a: pA, b: pB };
}

function projectWorldPoint(
  wx: number,
  wy: number,
  wz: number,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  vpW: number,
  vpH: number
): ProjectedPt | null {
  const near = Math.max(0.5, camera.near);
  _camA.set(wx, wy, wz).applyMatrix4(camera.matrixWorldInverse);
  if (_camA.z > -near) return null;
  const pt = projectCameraPointToScreen(_camA, camera, vpW, vpH);
  if (!pt) return null;
  if (pt.x < -10 || pt.x > vpW + 10 || pt.y < -10 || pt.y > vpH + 10) return null;
  return pt;
}

function getRoadStrokeColor(road: DiagnosticRoadInput, isConflict: boolean, isSelected: boolean): string {
  if (isConflict) return '#ff3b5c';
  if (isSelected) return '#facc15';
  const src = getRoadSourceTag(road);
  if (src === 'LAB') return '#4ade80';
  if (src === 'MOD') return '#f59e0b';
  if (road.bridge) return '#fb923c';
  if (road.tunnel) return '#c084fc';
  return '#38bdf8';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function renderLabDiagnosticCapture(params: LabDiagnosticCaptureParams): LabDiagnosticCaptureResult {
  const {
    webglCanvas,
    camera,
    roads,
    junctionDebugs,
    junctionSummaries,
    bridgeInfosByOsmId,
    activeTileKey,
    roadMode,
    selectedRoadOsmId,
    cameraTarget,
    cameraDistance,
    cameraYaw,
    cameraPitch,
    editSummaryLine,
    sampleRawTerrainY,
    sampleGradedTerrainY,
    viewKind = 'perspective',
    googleMapsUrl = null,
    centerLatLng = null,
    tileBoundsXZ = null,
    maxFullLabels,
    experimentalRoads = false,
    loadedNearTiles,
    experimentalActiveTiles,
    dtmAvailable,
    seamSummaryNearTarget = null,
    captureMode = 'all',
    tunnelDiagnostics,
    depressedRoadOsmIds,
  } = params;

  const isTunnelMode = captureMode === 'tunnels';

  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();

  const srcW = webglCanvas.width || window.innerWidth;
  const srcH = webglCanvas.height || window.innerHeight;
  // Cap scene width to a crisp 1600px max so PNGs stay crisp & easy to inspect without being huge
  const scale = srcW > 1600 ? 1600 / srcW : 1;
  const vpW = Math.max(640, Math.round(srcW * scale));
  const vpH = Math.max(360, Math.round(srcH * scale));

  // Zone bounds used for merging tunnel diagnostics, bridges, and desnivel crossings
  const zoneMinX = tileBoundsXZ ? tileBoundsXZ.minX - 60 : cameraTarget.x - 300;
  const zoneMaxX = tileBoundsXZ ? tileBoundsXZ.maxX + 60 : cameraTarget.x + 300;
  const zoneMinZ = tileBoundsXZ ? tileBoundsXZ.minZ - 60 : cameraTarget.z - 300;
  const zoneMaxZ = tileBoundsXZ ? tileBoundsXZ.maxZ + 60 : cameraTarget.z + 300;

  const mergedTunnelDiag = isTunnelMode
    ? mergeTileTunnelDiagnostics(tunnelDiagnostics, {
        minX: zoneMinX,
        maxX: zoneMaxX,
        minZ: zoneMinZ,
        maxZ: zoneMaxZ,
      })
    : null;
  const effectiveDepressedIds = new Set<number>();
  if (depressedRoadOsmIds) {
    depressedRoadOsmIds.forEach((id) => effectiveDepressedIds.add(id));
  }
  if (mergedTunnelDiag) {
    mergedTunnelDiag.depressedOsmIds.forEach((id) => effectiveDepressedIds.add(id));
  }

  const candidateRoads = isTunnelMode
    ? roads.filter((r) => isTunnelOrDepressedRoad(r, effectiveDepressedIds))
    : roads;
  const omittedSurfaceRoadCount = isTunnelMode ? roads.length - candidateRoads.length : 0;

  // Collect visible roads that have at least one clipped segment inside the viewport
  interface VisibleRoadEntry {
    road: DiagnosticRoadInput;
    rawSegments: ProjectedSegment[];
    solvedSegments: ProjectedSegment[];
    hasSolvedLines: boolean;
    midScreen: ProjectedPt;
    screenLenPx: number;
    camDist: number;
    vertexPts: ProjectedPt[];
  }

  const visibleEntries: VisibleRoadEntry[] = [];
  for (let i = 0; i < candidateRoads.length; i++) {
    const rawRoad = candidateRoads[i];
    if (rawRoad.points.length < 2) continue;
    const road: DiagnosticRoadInput =
      bridgeInfosByOsmId && !rawRoad.bridgeInfo && bridgeInfosByOsmId.has(rawRoad.osmId)
        ? { ...rawRoad, bridgeInfo: bridgeInfosByOsmId.get(rawRoad.osmId) }
        : rawRoad;

    const rawSegments: ProjectedSegment[] = [];
    const rawVertexPts: ProjectedPt[] = [];
    let rawScreenLenPx = 0;
    for (let j = 0; j < road.points.length - 1; j++) {
      const a = road.points[j];
      const b = road.points[j + 1];
      const ya = (a.y ?? sampleRawTerrainY(a.x, a.z)) + 0.55;
      const yb = (b.y ?? sampleRawTerrainY(b.x, b.z)) + 0.55;
      const seg = projectSegmentClipped(a.x, ya, a.z, b.x, yb, b.z, camera, vpW, vpH);
      if (seg) {
        rawSegments.push(seg);
        rawScreenLenPx += Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
      }
      const vp = projectWorldPoint(a.x, ya, a.z, camera, vpW, vpH);
      if (vp) rawVertexPts.push(vp);
    }
    const last = road.points[road.points.length - 1];
    const lastVp = projectWorldPoint(last.x, (last.y ?? sampleRawTerrainY(last.x, last.z)) + 0.55, last.z, camera, vpW, vpH);
    if (lastVp) rawVertexPts.push(lastVp);

    const solvedSegments: ProjectedSegment[] = [];
    const solvedVertexPts: ProjectedPt[] = [];
    let solvedScreenLenPx = 0;
    if (road.solvedPolylines && road.solvedPolylines.length > 0) {
      for (let pi = 0; pi < road.solvedPolylines.length; pi++) {
        const line = road.solvedPolylines[pi];
        for (let k = 0; k < line.length - 1; k++) {
          const a = line[k];
          const b = line[k + 1];
          const seg = projectSegmentClipped(a.x, a.y + 0.35, a.z, b.x, b.y + 0.35, b.z, camera, vpW, vpH);
          if (seg) {
            solvedSegments.push(seg);
            solvedScreenLenPx += Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
          }
          const vp = projectWorldPoint(a.x, a.y + 0.35, a.z, camera, vpW, vpH);
          if (vp) solvedVertexPts.push(vp);
        }
        const sLast = line[line.length - 1];
        const sLastVp = projectWorldPoint(sLast.x, sLast.y + 0.35, sLast.z, camera, vpW, vpH);
        if (sLastVp) solvedVertexPts.push(sLastVp);
      }
    }

    const hasSolvedLines = solvedSegments.length > 0 && solvedScreenLenPx >= 4;
    const primarySegments = hasSolvedLines ? solvedSegments : rawSegments;
    const primaryLenPx = hasSolvedLines ? solvedScreenLenPx : rawScreenLenPx;
    const vertexPts = hasSolvedLines ? solvedVertexPts : rawVertexPts;

    if (primarySegments.length === 0 || primaryLenPx < 4) continue;

    // Pick screen midpoint closest to half of cumulative projected length of primary (solved) line
    let bestMid: ProjectedPt | null = null;
    const targetLen = primaryLenPx * 0.5;
    let acc = 0;
    for (let s = 0; s < primarySegments.length; s++) {
      const seg = primarySegments[s];
      const sl = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
      if (acc + sl >= targetLen) {
        const t = sl > 1e-4 ? (targetLen - acc) / sl : 0.5;
        bestMid = {
          x: seg.a.x + (seg.b.x - seg.a.x) * t,
          y: seg.a.y + (seg.b.y - seg.a.y) * t,
        };
        break;
      }
      acc += sl;
    }
    if (!bestMid) {
      const midSeg = primarySegments[Math.floor(primarySegments.length * 0.5)];
      bestMid = { x: (midSeg.a.x + midSeg.b.x) * 0.5, y: (midSeg.a.y + midSeg.b.y) * 0.5 };
    }
    bestMid.x = Math.max(12, Math.min(vpW - 12, bestMid.x));
    bestMid.y = Math.max(12, Math.min(vpH - 12, bestMid.y));

    const firstPt = road.points[0];
    const lastPt = road.points[road.points.length - 1];
    const wmx = (firstPt.x + lastPt.x) * 0.5;
    const wmz = (firstPt.z + lastPt.z) * 0.5;
    const wmy = ((firstPt.y ?? sampleRawTerrainY(firstPt.x, firstPt.z)) + (lastPt.y ?? sampleRawTerrainY(lastPt.x, lastPt.z))) * 0.5;
    const bestMidDist = Math.hypot(wmx - camera.position.x, wmy - camera.position.y, wmz - camera.position.z);

    visibleEntries.push({
      road,
      rawSegments,
      solvedSegments,
      hasSolvedLines,
      midScreen: bestMid,
      screenLenPx: primaryLenPx,
      camDist: bestMidDist,
      vertexPts,
    });
  }

  // Sort visible roads deterministically (selected / lab-new / edited / closest to camera)
  visibleEntries.sort((a, b) => {
    const aSel = a.road.osmId === selectedRoadOsmId ? 1 : 0;
    const bSel = b.road.osmId === selectedRoadOsmId ? 1 : 0;
    if (aSel !== bSel) return bSel - aSel;
    const aSrc = getRoadSourceTag(a.road) !== 'OSM' ? 1 : 0;
    const bSrc = getRoadSourceTag(b.road) !== 'OSM' ? 1 : 0;
    if (aSrc !== bSrc) return bSrc - aSrc;
    return a.camDist - b.camDist;
  });

  // Assign stable short tags (#1, #2, ...) for this capture
  const refTags = visibleEntries.map((_e, idx) => `#${idx + 1}`);
  const visibleRoadsOnly = visibleEntries.map((e) => e.road);
  const useExpDiag = experimentalRoads && roadMode === 'clasico';
  const rawAnalysis = detectVisibleJunctionsAndOverlaps(
    visibleRoadsOnly,
    refTags,
    sampleRawTerrainY,
    useExpDiag ? { experimental: true } : undefined
  );
  const filteredJunctions =
    useExpDiag && tileBoundsXZ
      ? filterDiagnosticJunctionsExperimental(
          rawAnalysis.junctions,
          visibleRoadsOnly,
          tileBoundsXZ.maxX - tileBoundsXZ.minX,
          tileBoundsXZ.minX,
          tileBoundsXZ.minZ
        )
      : rawAnalysis.junctions;
  const keptJunctionIds = new Set(filteredJunctions.map((j) => j.id));
  const filteredJunctionIdsByRoadOsmId = new Map<number, string[]>();
  rawAnalysis.junctionIdsByRoadOsmId.forEach((ids, osmId) => {
    const kept = ids.filter((id) => keptJunctionIds.has(id));
    if (kept.length > 0) filteredJunctionIdsByRoadOsmId.set(osmId, kept);
  });
  const analysis = useExpDiag
    ? {
        ...rawAnalysis,
        junctions: filteredJunctions,
        junctionIdsByRoadOsmId: filteredJunctionIdsByRoadOsmId,
      }
    : rawAnalysis;

  const metricsByIdx = visibleEntries.map((e) =>
    computeDiagnosticRoadMetrics(e.road, sampleRawTerrainY, sampleGradedTerrainY)
  );
  const solvedByIdx = visibleEntries.map((e) => computeSolvedVsRawMetrics(e.road, sampleRawTerrainY));

  // Measure monospaced fonts and prepare compact label candidates so the 3D scene stays clear
  const tmpCanvas = document.createElement('canvas');
  const tmpCtx = tmpCanvas.getContext('2d');
  const fullFont = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const compactFont = 'bold 8.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const dumpFont = '11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const lineHFull = 12;
  const lineHCompact = 11;

  const measureMaxW = (ctx: CanvasRenderingContext2D | null, font: string, lines: string[]) => {
    if (!ctx) return Math.max(...lines.map((l) => l.length * 6.0), 36);
    ctx.font = font;
    let maxW = 0;
    for (const l of lines) {
      const w = ctx.measureText(l).width;
      if (w > maxW) maxW = w;
    }
    return maxW;
  };

  const candidates: DiagnosticLabelCandidate[] = [];
  const fullDumpLines: string[] = [];

  for (let i = 0; i < visibleEntries.length; i++) {
    const entry = visibleEntries[i];
    const refTag = refTags[i];
    const r = entry.road;
    const m = metricsByIdx[i];
    const solved = solvedByIdx[i];
    const jIds = analysis.junctionIdsByRoadOsmId.get(r.osmId) ?? [];
    const ovlNotes = analysis.overlapNotesByRoadOsmId.get(r.osmId) ?? [];
    const isConflict = ovlNotes.length > 0 || Boolean(r.bridgeInfo?.impossible);
    const isSelected = r.osmId === selectedRoadOsmId;
    const tunnelTag = isTunnelMode ? classifyTunnelRoadTag(r, effectiveDepressedIds) : null;
    const color = isTunnelMode
      ? isConflict
        ? '#ff3b5c'
        : isSelected
          ? '#facc15'
          : tunnelTag === 'TUNEL-VEH'
            ? '#c084fc'
            : tunnelTag === 'TUNEL-RMP'
              ? '#fbbf24'
              : tunnelTag === 'TUNEL-PED'
                ? '#f472b6'
                : tunnelTag === 'DEPRIMIDO'
                  ? '#22d3ee'
                  : '#60a5fa'
      : getRoadStrokeColor(r, isConflict, isSelected);
    const conflictShort =
      r.bridgeInfo?.impossible
        ? 'BG:IMP'
        : ovlNotes.length > 0
          ? ovlNotes[0]
          : undefined;

    const baseOverlay = formatRoadOverlayLines(refTag, r, m, jIds, conflictShort, solved);
    const lines = tunnelTag
      ? [`${refTag} [${tunnelTag}] osm=${r.osmId} L${r.layer ?? 0} w=${r.widthM.toFixed(1)}`, ...baseOverlay.lines.slice(1)]
      : baseOverlay.lines;
    const compactLines = tunnelTag
      ? [`${refTag} ${tunnelTag} ${r.osmId} L${r.layer ?? 0}`]
      : baseOverlay.compactLines;
    const baseDump = formatRoadFullDumpLine(refTag, r, m, jIds, ovlNotes, solved);
    fullDumpLines.push(tunnelTag ? `[${tunnelTag}] ${baseDump}` : baseDump);

    const fw = Math.ceil(measureMaxW(tmpCtx, fullFont, lines)) + 10;
    const fh = lines.length * lineHFull + 6;
    const cw = Math.ceil(measureMaxW(tmpCtx, compactFont, compactLines)) + 8;
    const ch = compactLines.length * lineHCompact + 4;

    const priority =
      (isSelected ? 10000 : 0) +
      (isConflict ? 5000 : 0) +
      (getRoadSourceTag(r) !== 'OSM' ? 2000 : 0) +
      (r.bridge || r.tunnel ? 800 : 0) +
      Math.min(500, entry.screenLenPx * 1.2) -
      Math.min(300, entry.camDist * 0.4);

    candidates.push({
      key: `${r.osmId}_${i}`,
      refTag,
      anchorX: entry.midScreen.x,
      anchorY: entry.midScreen.y,
      lines,
      compactLines,
      priority,
      accentColor: color,
      isConflict,
      fullWidth: fw,
      fullHeight: fh,
      compactWidth: cw,
      compactHeight: ch,
    });
  }

  const layout = computeNonOverlappingLabelPlacements(candidates, vpW, vpH, {
    marginPx: 10,
    maxFullLabels: maxFullLabels ?? (viewKind === 'zenital' ? 28 : 24),
  });

  // Prepare embedded diagnostic footer dump (header + geo + junctions + overlaps + all visible roads)
  const timestamp = new Date();
  const isoStamp = timestamp.toISOString().replace('T', ' ').slice(0, 19);
  const viewTag = isTunnelMode
    ? `TÚNELES Y DEPRIMIDOS · ${viewKind === 'zenital' ? 'CENITAL(N↑)' : 'PERSPECTIVA'}`
    : viewKind === 'zenital'
      ? 'CENITAL(N↑)'
      : 'PERSPECTIVA';
  const expFlag = useExpDiag ? 1 : 0;
  const dtmFlag = dtmAvailable === undefined ? '?' : dtmAvailable ? 1 : 0;
  const headerLine1 = isTunnelMode && mergedTunnelDiag
    ? `LAB DIAG [${viewTag}] | ${isoStamp} | tile=${activeTileKey} mode=${roadMode} exp=${expFlag} gen=${GEOMETRY_GENERATOR_VERSION} dtm=${dtmFlag} | ` +
      `tunRoads=${visibleEntries.length} surfaceIgnored=${omittedSurfaceRoadCount} chains=${mergedTunnelDiag.chains.length} portals=${mergedTunnelDiag.portals.length} ` +
      `secondary=${mergedTunnelDiag.secondaryChains.length} trenchWalls=${mergedTunnelDiag.trenchWalls.length} floorQuads=${mergedTunnelDiag.totalFloorQuads} conflicts=${analysis.overlaps.length}`
    : `LAB DIAG [${viewTag}] | ${isoStamp} | tile=${activeTileKey} mode=${roadMode} exp=${expFlag} gen=${GEOMETRY_GENERATOR_VERSION} dtm=${dtmFlag} | ` +
      `visRoads=${visibleEntries.length} junctions=${analysis.junctions.length} conflicts=${analysis.overlaps.length}`;
  const nearStr =
    loadedNearTiles && loadedNearTiles.length > 0
      ? ` near(${loadedNearTiles.length})=[${loadedNearTiles.slice(0, 12).join(',')}${loadedNearTiles.length > 12 ? ',..' : ''}]`
      : '';
  const expTilesStr =
    useExpDiag && experimentalActiveTiles && experimentalActiveTiles.length > 0
      ? ` expTiles=[${experimentalActiveTiles.join(',')}]`
      : '';
  const distStr = cameraDistance < 20 ? `${cameraDistance.toFixed(1)}m` : `${cameraDistance.toFixed(0)}m`;
  const opticsStr =
    camera instanceof THREE.PerspectiveCamera
      ? ` fov=${camera.fov.toFixed(1)} aspect=${(vpW / Math.max(1, vpH)).toFixed(3)} vp=${vpW}x${vpH}`
      : ` vp=${vpW}x${vpH}`;
  const headerLine2 =
    viewKind === 'zenital'
      ? `orthoTop tgt=(${cameraTarget.x.toFixed(2)},${cameraTarget.y.toFixed(2)},${cameraTarget.z.toFixed(2)}) ` +
        `northUp=1${opticsStr} | ${editSummaryLine}${expTilesStr}${nearStr}`
      : `cam=(${camera.position.x.toFixed(2)},${camera.position.y.toFixed(2)},${camera.position.z.toFixed(2)}) ` +
        `tgt=(${cameraTarget.x.toFixed(2)},${cameraTarget.y.toFixed(2)},${cameraTarget.z.toFixed(2)}) ` +
        `dist=${distStr} yaw=${cameraYaw.toFixed(2)} pitch=${cameraPitch.toFixed(2)}${opticsStr} | ${editSummaryLine}${expTilesStr}${nearStr}`;
  const localParts: string[] = [];
  if (tileBoundsXZ) {
    const tcx = (tileBoundsXZ.minX + tileBoundsXZ.maxX) * 0.5;
    const tcz = (tileBoundsXZ.minZ + tileBoundsXZ.maxZ) * 0.5;
    localParts.push(
      `tileCenter=(${tcx.toFixed(2)},${tcz.toFixed(2)}) tgtLocal=(${(cameraTarget.x - tcx).toFixed(2)},${(cameraTarget.z - tcz).toFixed(2)})`
    );
  }
  if (junctionSummaries && junctionSummaries.length > 0) {
    let bestJ: DiagnosticJunctionSummary | null = null;
    let bestC: DiagnosticJunctionCornerSummary | null = null;
    let bestD = Infinity;
    for (let ji = 0; ji < junctionSummaries.length; ji++) {
      const js = junctionSummaries[ji];
      const dj = Math.hypot(js.centerX - cameraTarget.x, js.centerZ - cameraTarget.z);
      if (js.corners.length > 0) {
        for (let ci = 0; ci < js.corners.length; ci++) {
          const c = js.corners[ci];
          const dc = Math.hypot(c.midX - cameraTarget.x, c.midZ - cameraTarget.z);
          if (dc < bestD) {
            bestD = dc;
            bestJ = js;
            bestC = c;
          }
        }
      } else if (dj < bestD) {
        bestD = dj;
        bestJ = js;
        bestC = null;
      }
    }
    if (bestJ && bestD <= 40) {
      if (bestC) {
        localParts.push(
          `nearJ=${bestJ.id} c${bestC.index} d=${bestD.toFixed(2)}m arc=${bestC.arcLen.toFixed(2)}m gap=${bestC.gapDeg.toFixed(0)}° cls=${bestC.clsA}/${bestC.clsB} mixed=${bestC.mixed ? 1 : 0}`
        );
      } else {
        localParts.push(`nearJ=${bestJ.id} legs=${bestJ.legCount} d=${bestD.toFixed(2)}m`);
      }
    }
  }
  if (seamSummaryNearTarget && seamSummaryNearTarget.vertsChecked > 0) {
    const stepCoord =
      seamSummaryNearTarget.stepsOver5mm > 0 &&
      seamSummaryNearTarget.maxStepX !== undefined &&
      seamSummaryNearTarget.maxStepZ !== undefined
        ? ` @(${seamSummaryNearTarget.maxStepX.toFixed(2)},${seamSummaryNearTarget.maxStepZ.toFixed(2)})`
        : '';
    localParts.push(
      `seam(r=${seamSummaryNearTarget.radiusM.toFixed(1)}m): verts=${seamSummaryNearTarget.vertsChecked} steps>5mm=${seamSummaryNearTarget.stepsOver5mm} maxStep=${seamSummaryNearTarget.maxStepCm.toFixed(2)}cm${stepCoord}`
    );
  }
  const precisionLine = localParts.length > 0 ? localParts.join(' | ') : null;
  const geoLine =
    centerLatLng && googleMapsUrl
      ? `GPS=${centerLatLng.lat.toFixed(6)},${centerLatLng.lng.toFixed(6)} | Google Maps (sat): ${googleMapsUrl}`
      : null;
  const legendLine = isTunnelMode
    ? `COLORES: violeta=TUNEL_VEH  ambar=RAMPA/MURO_TRINCHERA  rosa=PEATONAL/SIN_GALIBO  cian=DEPRIMIDO  azul=CAPA<0  rojo=CONFLICTO | ` +
      `LINEAS: solida=PERFIL_RESUELTO  punteada turquesa=TERRENO_SOBRE_TUNEL  P=PORTAL[S=sup,D=depr,X=fin]`
    : `COLORES: cian=OSM  verde=LAB_NEW  ambar=MOD  naranja=BRIDGE  violeta=TUNNEL  amarillo=SEL  rojo=CONFLICTO | ` +
      `LINEAS: solida=ALTURA_RESUELTA(motor)  punteada magenta=yDm_HORNEADO(si |Δ|>=0.25m)`;

  const isNearTileBorder = (x: number, z: number): boolean => {
    if (!tileBoundsXZ) return false;
    const tol = 2.5;
    return (
      Math.abs(x - tileBoundsXZ.minX) <= tol ||
      Math.abs(x - tileBoundsXZ.maxX) <= tol ||
      Math.abs(z - tileBoundsXZ.minZ) <= tol ||
      Math.abs(z - tileBoundsXZ.maxZ) <= tol
    );
  };
  const junctionDumpLines = analysis.junctions.map(
    (j) =>
      `${j.id} pos=(${j.x.toFixed(1)},${j.y.toFixed(1)},${j.z.toFixed(1)}) legs=${j.legs}` +
      `${isNearTileBorder(j.x, j.z) ? ' [BORDER]' : ''}` +
      `${j.isMicroCluster ? ' [CLUSTER!]' : ''} roads=[${j.roadRefs.join(',')}] ids=[${j.roadIds.join(',')}]`
  );
  const overlapDumpLines = analysis.overlaps.map((o) => {
    const meta =
      o.clsA !== undefined && o.clsB !== undefined && o.lenA !== undefined && o.lenB !== undefined
        ? ` c${o.clsA}(${o.lenA.toFixed(1)}m)/c${o.clsB}(${o.lenB.toFixed(1)}m)`
        : '';
    return (
      `!${o.kind.toUpperCase()} ${o.refA}(${o.osmA}) <-> ${o.refB}(${o.osmB})${meta} ` +
      `d=${o.distM.toFixed(1)}m ang=${Math.round(o.angleDeg)}° pos=(${o.x.toFixed(1)},${o.y.toFixed(1)},${o.z.toFixed(1)})`
    );
  });

  // Collect deduplicated bridge groups whose influence bbox overlaps the active tile / camera target zone
  // (in tunnel mode, only keep bridge groups that touch/contain a tunnel or depressed road!)
  const bridgeZoneMinX = zoneMinX;
  const bridgeZoneMaxX = zoneMaxX;
  const bridgeZoneMinZ = zoneMinZ;
  const bridgeZoneMaxZ = zoneMaxZ;
  const tunnelOsmSet = isTunnelMode
    ? new Set<number>([...candidateRoads.map((r) => r.osmId), ...Array.from(effectiveDepressedIds)])
    : null;
  const nearbyBridgeGroupsMap = new Map<string, BridgeGroupInfo>();
  if (bridgeInfosByOsmId) {
    bridgeInfosByOsmId.forEach((bi, osmId) => {
      if (nearbyBridgeGroupsMap.has(bi.groupKey)) return;
      if (tunnelOsmSet && !tunnelOsmSet.has(osmId) && !bi.osmIds.some((id) => tunnelOsmSet.has(id))) return;
      const overlaps =
        bi.bboxMaxX >= bridgeZoneMinX &&
        bi.bboxMinX <= bridgeZoneMaxX &&
        bi.bboxMaxZ >= bridgeZoneMinZ &&
        bi.bboxMinZ <= bridgeZoneMaxZ;
      if (overlaps) nearbyBridgeGroupsMap.set(bi.groupKey, bi);
    });
  }
  const nearbyBridgeGroups = Array.from(nearbyBridgeGroupsMap.values()).sort((a, b) => {
    if (a.impossible !== b.impossible) return a.impossible ? -1 : 1;
    return a.groupKey.localeCompare(b.groupKey);
  });
  const bridgeDumpLines = nearbyBridgeGroups.map((bi) => formatBridgeGroupSummaryLine(bi));

  const desnivelDumpLines: Array<{ text: string; mode: string }> = [];
  if (experimentalRoads && params.roads.length > 0) {
    const desnivelInputs: DesnivelRoadInput[] = [];
    for (let i = 0; i < params.roads.length; i++) {
      const r = params.roads[i];
      if (r.roadClass > 4 || r.points.length < 2) continue;
      const worldXZ = new Float64Array(r.points.length * 2);
      for (let pi = 0; pi < r.points.length; pi++) {
        worldXZ[pi * 2] = r.points[pi].x;
        worldXZ[pi * 2 + 1] = r.points[pi].z;
      }
      desnivelInputs.push({
        osmId: r.osmId,
        roadClass: r.roadClass,
        widthM: r.widthM,
        name: r.name,
        bridge: Boolean(r.bridge),
        tunnel: Boolean(r.tunnel),
        layer: r.layer ?? 0,
        worldXZ,
      });
    }
    const dAnalysis = computeDesnivelDecisions(desnivelInputs);
    for (let i = 0; i < dAnalysis.crossings.length; i++) {
      const c = dAnalysis.crossings[i];
      if (
        c.wx < bridgeZoneMinX ||
        c.wx > bridgeZoneMaxX ||
        c.wz < bridgeZoneMinZ ||
        c.wz > bridgeZoneMaxZ
      ) {
        continue;
      }
      if (tunnelOsmSet) {
        const allIds = [...c.upperOsmIds, ...c.lowerOsmIds];
        const touchesTunnel =
          c.mode === 'deprimido' ||
          allIds.some((oid) => {
            if (tunnelOsmSet.has(oid)) return true;
            const rd = params.roads.find((rr) => rr.osmId === oid);
            return Boolean(rd?.tunnel) || (rd?.layer ?? 0) < 0;
          });
        if (!touchesTunnel) continue;
      }
      desnivelDumpLines.push({ text: formatDesnivelCrossingLine(c), mode: c.mode });
    }
  }

  // Tunnel-mode structured dump sections
  const tunnelParamsLine =
    isTunnelMode && mergedTunnelDiag
      ? `PARAMETROS TUNELES: interiorH=${mergedTunnelDiag.interiorHeightM.toFixed(1)}m defaultW=${mergedTunnelDiag.defaultWidthM.toFixed(1)}m ` +
        `minClearance=${mergedTunnelDiag.minClearanceM.toFixed(1)}m maxGrade=${(mergedTunnelDiag.maxGrade * 100).toFixed(1)}% ` +
        `tiles=[${mergedTunnelDiag.sourceTileKeys.join(',') || 'ninguno'}] ` +
        `depressedOsmIds=[${Array.from(effectiveDepressedIds).sort((a, b) => a - b).join(',')}]`
      : null;
  const tunnelChainDumpLines =
    isTunnelMode && mergedTunnelDiag ? mergedTunnelDiag.chains.map((c) => formatTunnelChainDumpLine(c)) : [];
  const tunnelPortalDumpLines =
    isTunnelMode && mergedTunnelDiag
      ? mergedTunnelDiag.portals.map((p, idx) => formatTunnelPortalDumpLine(`P${idx + 1}`, p))
      : [];
  const tunnelSecondaryDumpLines =
    isTunnelMode && mergedTunnelDiag
      ? mergedTunnelDiag.secondaryChains.map((sc) => formatSecondaryTunnelChainDumpLine(sc))
      : [];
  const trenchWallDumpLines =
    isTunnelMode && mergedTunnelDiag
      ? mergedTunnelDiag.trenchWalls.map((tw, idx) => formatTrenchWallDumpLine(tw, idx))
      : [];

  // Measure footer layout (up to maxDumpRoads lines shown visually in PNG; full textDump always includes ALL!)
  const maxVisualRoads = 70;
  const shownRoadLines = fullDumpLines.slice(0, maxVisualRoads);
  const omittedRoadCount = fullDumpLines.length - shownRoadLines.length;

  const sectionLines: Array<{ text: string; color: string; bold?: boolean }> = [
    { text: headerLine1, color: isTunnelMode ? '#d8b4fe' : '#7dd3fc', bold: true },
    { text: headerLine2, color: '#cbd5e1' },
    ...(tunnelParamsLine ? [{ text: tunnelParamsLine, color: '#a5f3fc' }] : []),
    ...(precisionLine ? [{ text: precisionLine, color: '#fde68a' }] : []),
    ...(geoLine ? [{ text: geoLine, color: '#6ee7b7', bold: true }] : []),
    { text: legendLine, color: '#94a3b8' },
  ];
  if (isTunnelMode && tunnelChainDumpLines.length > 0) {
    sectionLines.push({
      text: `--- CADENAS TUNEL VEHICULAR (${tunnelChainDumpLines.length}) ---`,
      color: '#c084fc',
      bold: true,
    });
    for (const l of tunnelChainDumpLines.slice(0, 16)) {
      const bad = l.includes('ok=NO') || l.includes('WARN=[');
      sectionLines.push({ text: l, color: bad ? '#fda4af' : '#e9d5ff' });
    }
  }
  if (isTunnelMode && tunnelPortalDumpLines.length > 0) {
    sectionLines.push({
      text: `--- PORTALES (${tunnelPortalDumpLines.length}) ---`,
      color: '#2dd4bf',
      bold: true,
    });
    for (const l of tunnelPortalDumpLines.slice(0, 16)) {
      sectionLines.push({ text: l, color: l.includes('dead_end') ? '#fda4af' : '#99f6e4' });
    }
  }
  if (isTunnelMode && tunnelSecondaryDumpLines.length > 0) {
    sectionLines.push({
      text: `--- TUNELES SECUNDARIOS RAMPAS/PARKING/PEATONALES (${tunnelSecondaryDumpLines.length}) ---`,
      color: '#fbbf24',
      bold: true,
    });
    for (const l of tunnelSecondaryDumpLines.slice(0, 12)) {
      sectionLines.push({ text: l, color: l.includes('pedestrian') ? '#f9a8d4' : '#fde68a' });
    }
  }
  if (isTunnelMode && trenchWallDumpLines.length > 0) {
    sectionLines.push({
      text: `--- MUROS DE TRINCHERA (${trenchWallDumpLines.length}) ---`,
      color: '#fb923c',
      bold: true,
    });
    for (const l of trenchWallDumpLines.slice(0, 14)) {
      sectionLines.push({ text: l, color: '#fed7aa' });
    }
  }
  if (overlapDumpLines.length > 0) {
    sectionLines.push({
      text: isTunnelMode
        ? `--- CONFLICTOS EN TUNELES/DEPRIMIDOS (${overlapDumpLines.length}) ---`
        : `--- CONFLICTOS (${overlapDumpLines.length}) ---`,
      color: '#fb7185',
      bold: true,
    });
    for (const l of overlapDumpLines.slice(0, 14)) sectionLines.push({ text: l, color: '#fecdd3' });
  }
  if (desnivelDumpLines.length > 0) {
    sectionLines.push({
      text: isTunnelMode
        ? `--- DESNIVELES SUBTERRANEOS (${desnivelDumpLines.length}) ---`
        : `--- DESNIVELES DECISION (${desnivelDumpLines.length}) ---`,
      color: '#67e8f9',
      bold: true,
    });
    for (const dl of desnivelDumpLines.slice(0, 14)) {
      const color = dl.mode === 'elevado' ? '#a5f3fc' : '#fcd34d';
      sectionLines.push({ text: dl.text, color });
    }
  }
  if (bridgeDumpLines.length > 0) {
    sectionLines.push({
      text: isTunnelMode
        ? `--- PUENTES ASOCIADOS A TUNELES/DEPRIMIDOS (${bridgeDumpLines.length}) ---`
        : `--- PUENTES EN ZONA (${bridgeDumpLines.length}) ---`,
      color: '#fdba74',
      bold: true,
    });
    for (const l of bridgeDumpLines.slice(0, 10)) {
      sectionLines.push({ text: l, color: l.includes(' IMP(') ? '#fda4af' : '#ffedd5' });
    }
  }
  if (junctionDumpLines.length > 0) {
    sectionLines.push({
      text: isTunnelMode
        ? `--- CRUCES EN TUNELES/DEPRIMIDOS (${junctionDumpLines.length}) ---`
        : `--- CRUCES (${junctionDumpLines.length}) ---`,
      color: '#fde047',
      bold: true,
    });
    // Pack 2 junctions per line to stay compact and super legible
    for (let i = 0; i < Math.min(junctionDumpLines.length, 28); i += 2) {
      const pair = junctionDumpLines[i + 1]
        ? `${junctionDumpLines[i]}   |   ${junctionDumpLines[i + 1]}`
        : junctionDumpLines[i];
      sectionLines.push({ text: pair, color: '#fef9c3' });
    }
  }
  sectionLines.push({
    text: isTunnelMode
      ? `--- VIAS TUNELES Y DEPRIMIDOS VISIBLES (${visibleEntries.length}) | ${omittedSurfaceRoadCount} vías sobre tierra ignoradas ---`
      : `--- VIAS VISIBLES (${visibleEntries.length}) ---`,
    color: isTunnelMode ? '#d8b4fe' : '#67e8f9',
    bold: true,
  });
  if (isTunnelMode && visibleEntries.length === 0 && tunnelChainDumpLines.length === 0 && tunnelPortalDumpLines.length === 0) {
    sectionLines.push({
      text: `No se detectaron túneles ni vías deprimidas en el encuadre actual (${omittedSurfaceRoadCount} vías sobre tierra ignoradas).`,
      color: '#94a3b8',
    });
  }
  for (const rl of shownRoadLines) {
    const color = rl.includes('OVL=[') || rl.includes('imp:') && !rl.includes('imp:no')
      ? '#fda4af'
      : rl.includes('[TUNEL-VEH]')
        ? '#e9d5ff'
        : rl.includes('[DEPRIMIDO]')
          ? '#a5f3fc'
          : rl.includes('[TUNEL-RMP]')
            ? '#fde68a'
            : rl.includes('[TUNEL-PED]')
              ? '#f9a8d4'
              : rl.includes('[LAB]')
                ? '#86efac'
                : rl.includes('[MOD]')
                  ? '#fcd34d'
                  : '#e2e8f0';
    sectionLines.push({ text: rl, color });
  }
  if (omittedRoadCount > 0) {
    sectionLines.push({
      text: `... (+${omittedRoadCount} vias adicionales omitidas en la tabla visual; disponibles en Copiar texto)`,
      color: '#94a3b8',
    });
  }

  const dumpLineH = 15;
  const dumpPadX = 14;
  const dumpPadY = 12;
  const footerH = dumpPadY * 2 + sectionLines.length * dumpLineH;

  // Create final output canvas: [3D viewport with overlays] + [dark monospaced code footer]
  const outCanvas = document.createElement('canvas');
  outCanvas.width = vpW;
  outCanvas.height = vpH + footerH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo crear el contexto 2D para la captura.');
  }

  // 1. Draw the 3D scene frame
  ctx.drawImage(webglCanvas, 0, 0, vpW, vpH);

  // Subtle dark tint so colored centerlines & code cards pop crisply
  ctx.fillStyle = 'rgba(2, 6, 23, 0.14)';
  ctx.fillRect(0, 0, vpW, vpH);

  // 2. Draw existing junction polygon wireframes (skip surface wireframes in tunnel-only mode)
  if (!isTunnelMode) {
    ctx.save();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
    for (let d = 0; d < junctionDebugs.length; d++) {
      const jd = junctionDebugs[d];
      const poly = jd.debug.polygonLines;
      if (!poly || poly.length < 6) continue;
      ctx.beginPath();
      for (let k = 0; k < poly.length; k += 6) {
        const seg = projectSegmentClipped(
          jd.centerX + poly[k],
          poly[k + 1] + 0.35,
          jd.centerZ + poly[k + 2],
          jd.centerX + poly[k + 3],
          poly[k + 4] + 0.35,
          jd.centerZ + poly[k + 5],
          camera,
          vpW,
          vpH
        );
        if (!seg) continue;
        ctx.moveTo(seg.a.x, seg.a.y);
        ctx.lineTo(seg.b.x, seg.b.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2b. Tunnel-only mode: draw trench retaining walls, solved tunnel profiles, clearance ticks, secondary chains & portals
  if (isTunnelMode && mergedTunnelDiag) {
    // Trench retaining walls (amber/orange top + bottom edge + vertical ribs)
    ctx.save();
    for (let wi = 0; wi < mergedTunnelDiag.trenchWalls.length; wi++) {
      const tw = mergedTunnelDiag.trenchWalls[wi];
      const v = tw.packedVerts;
      if (v.length < 8) continue;
      ctx.strokeStyle = 'rgba(251, 146, 60, 0.92)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      for (let k = 0; k + 7 < v.length; k += 4) {
        const segTop = projectSegmentClipped(v[k], v[k + 3] + 0.15, v[k + 1], v[k + 4], v[k + 7] + 0.15, v[k + 5], camera, vpW, vpH);
        if (segTop) {
          ctx.moveTo(segTop.a.x, segTop.a.y);
          ctx.lineTo(segTop.b.x, segTop.b.y);
        }
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(234, 88, 12, 0.65)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let k = 0; k + 7 < v.length; k += 4) {
        const segBot = projectSegmentClipped(v[k], v[k + 2] + 0.15, v[k + 1], v[k + 4], v[k + 6] + 0.15, v[k + 5], camera, vpW, vpH);
        if (segBot) {
          ctx.moveTo(segBot.a.x, segBot.a.y);
          ctx.lineTo(segBot.b.x, segBot.b.y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const ribStride = Math.max(4, Math.floor(v.length / 4 / 6) * 4);
      ctx.strokeStyle = 'rgba(253, 186, 116, 0.6)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let k = 0; k + 3 < v.length; k += ribStride) {
        const rib = projectSegmentClipped(v[k], v[k + 2] + 0.15, v[k + 1], v[k], v[k + 3] + 0.15, v[k + 1], camera, vpW, vpH);
        if (rib) {
          ctx.moveTo(rib.a.x, rib.a.y);
          ctx.lineTo(rib.b.x, rib.b.y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();

    // Secondary (ramp/parking cls4 & pedestrian cls5) tunnel chains without 3D mesh
    ctx.save();
    for (let si = 0; si < mergedTunnelDiag.secondaryChains.length; si++) {
      const sc = mergedTunnelDiag.secondaryChains[si];
      const isPed = sc.category === 'pedestrian_tunnel';
      const scColor = isPed ? '#f472b6' : '#fbbf24';
      ctx.strokeStyle = scColor;
      ctx.lineWidth = 2.0;
      ctx.setLineDash([6, 4]);
      let badgePt: ProjectedPt | null = null;
      for (const pl of sc.polylinesXZ) {
        ctx.beginPath();
        for (let k = 0; k + 3 < pl.length; k += 2) {
          const ya = sampleRawTerrainY(pl[k], pl[k + 1]) + 0.45;
          const yb = sampleRawTerrainY(pl[k + 2], pl[k + 3]) + 0.45;
          const seg = projectSegmentClipped(pl[k], ya, pl[k + 1], pl[k + 2], yb, pl[k + 3], camera, vpW, vpH);
          if (!seg) continue;
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
          if (!badgePt) badgePt = { x: (seg.a.x + seg.b.x) * 0.5, y: (seg.a.y + seg.b.y) * 0.5 };
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (badgePt) {
        const tag = `${isPed ? 'Pe' : 'R'}${si + 1}(${sc.totalLengthM.toFixed(0)}m)`;
        ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        const tw = ctx.measureText(tag).width;
        drawRoundedRect(ctx, badgePt.x - tw * 0.5 - 4, badgePt.y - 7, tw + 8, 14, 4);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.strokeStyle = scColor;
        ctx.lineWidth = 1.1;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isPed ? '#fbcfe8' : '#fef3c7';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, badgePt.x - tw * 0.5, badgePt.y);
      }
    }
    ctx.restore();

    // Solved vehicular tunnel profiles (floor line + terrain overhead line + clearance drop ticks)
    ctx.save();
    for (let ci = 0; ci < mergedTunnelDiag.chains.length; ci++) {
      const ch = mergedTunnelDiag.chains[ci];
      const pts = unpackTunnelChainPoints(ch);
      if (pts.length < 2) continue;

      // Overhead terrain reference line
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.78)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        const seg = projectSegmentClipped(a.x, a.terrainY + 0.35, a.z, b.x, b.terrainY + 0.35, b.z, camera, vpW, vpH);
        if (seg) {
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Clearance drop ticks (red where below minimum clearance)
      const tickStride = Math.max(1, Math.floor(pts.length / 10));
      for (let k = 0; k < pts.length; k += tickStride) {
        const p = pts[k];
        const tick = projectSegmentClipped(p.x, p.y + 0.35, p.z, p.x, p.terrainY + 0.35, p.z, camera, vpW, vpH);
        if (!tick) continue;
        const lowClr = !p.isPortal && p.clearanceM < mergedTunnelDiag.minClearanceM;
        ctx.strokeStyle = lowClr ? 'rgba(251, 113, 133, 0.92)' : 'rgba(52, 211, 153, 0.65)';
        ctx.lineWidth = lowClr ? 2.0 : 1.1;
        ctx.beginPath();
        ctx.moveTo(tick.a.x, tick.a.y);
        ctx.lineTo(tick.b.x, tick.b.y);
        ctx.stroke();
      }

      // Solved tunnel floor centerline
      ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)';
      ctx.lineWidth = 5.4;
      ctx.beginPath();
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        const seg = projectSegmentClipped(a.x, a.y + 0.35, a.z, b.x, b.y + 0.35, b.z, camera, vpW, vpH);
        if (seg) {
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
        }
      }
      ctx.stroke();

      ctx.strokeStyle = ch.meetsClearance ? '#c084fc' : '#fb7185';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        const seg = projectSegmentClipped(a.x, a.y + 0.35, a.z, b.x, b.y + 0.35, b.z, camera, vpW, vpH);
        if (seg) {
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
        }
      }
      ctx.stroke();

      const midPt = pts[Math.floor(pts.length * 0.5)];
      const midScreen = projectWorldPoint(midPt.x, midPt.y + 1.0, midPt.z, camera, vpW, vpH);
      if (midScreen) {
        const label = `TC${ci + 1} clr=${ch.minClearanceM.toFixed(1)}m grd=${(ch.maxGrade * 100).toFixed(0)}%${ch.meetsClearance ? '' : ' !GALIBO'}`;
        ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        const tw = ctx.measureText(label).width;
        drawRoundedRect(ctx, midScreen.x - tw * 0.5 - 4, midScreen.y - 8, tw + 8, 16, 4);
        ctx.fillStyle = ch.meetsClearance ? 'rgba(59, 7, 100, 0.92)' : 'rgba(136, 19, 55, 0.92)';
        ctx.strokeStyle = ch.meetsClearance ? '#c084fc' : '#fb7185';
        ctx.lineWidth = 1.25;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = ch.meetsClearance ? '#f3e8ff' : '#ffe4e6';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, midScreen.x - tw * 0.5, midScreen.y);
      }
    }
    ctx.restore();

    // Tunnel portals (P1..Pn) with inward direction arrow and outerKind indicator
    ctx.save();
    for (let pi = 0; pi < mergedTunnelDiag.portals.length; pi++) {
      const p = mergedTunnelDiag.portals[pi];
      const py = p.solvedY ?? p.terrainY ?? sampleRawTerrainY(p.x, p.z);
      const pColor = p.outerKind === 'surface_road' ? '#2dd4bf' : p.outerKind === 'open_depressed' ? '#fbbf24' : '#fb7185';
      const kChar = p.outerKind === 'surface_road' ? 'S' : p.outerKind === 'open_depressed' ? 'D' : 'X';
      const arrow = projectSegmentClipped(p.x, py + 0.8, p.z, p.x + p.dirX * 6, py + 0.8, p.z + p.dirZ * 6, camera, vpW, vpH);
      if (arrow) {
        ctx.strokeStyle = pColor;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(arrow.a.x, arrow.a.y);
        ctx.lineTo(arrow.b.x, arrow.b.y);
        ctx.stroke();
      }
      const sp = projectWorldPoint(p.x, py + 1.4, p.z, camera, vpW, vpH);
      if (sp) {
        const tag = `P${pi + 1}[${kChar}]`;
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        const tw = ctx.measureText(tag).width;
        drawRoundedRect(ctx, sp.x - tw * 0.5 - 4, sp.y - 8, tw + 8, 16, 4);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.strokeStyle = pColor;
        ctx.lineWidth = 1.4;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = pColor;
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, sp.x - tw * 0.5, sp.y);
      }
    }
    ctx.restore();
  }

  // 3. Draw bold colored solved centerlines + dashed magenta raw baked yDm comparison when diverging >= 0.25 m
  for (let i = 0; i < visibleEntries.length; i++) {
    const entry = visibleEntries[i];
    const r = entry.road;
    const solved = solvedByIdx[i];
    const isConflict = (analysis.overlapNotesByRoadOsmId.get(r.osmId)?.length ?? 0) > 0 || Boolean(r.bridgeInfo?.impossible);
    const isSelected = r.osmId === selectedRoadOsmId;
    const tunnelTag = isTunnelMode ? classifyTunnelRoadTag(r, effectiveDepressedIds) : null;
    const stroke = isTunnelMode
      ? isConflict
        ? '#ff3b5c'
        : isSelected
          ? '#facc15'
          : tunnelTag === 'TUNEL-VEH'
            ? '#c084fc'
            : tunnelTag === 'TUNEL-RMP'
              ? '#fbbf24'
              : tunnelTag === 'TUNEL-PED'
                ? '#f472b6'
                : tunnelTag === 'DEPRIMIDO'
                  ? '#22d3ee'
                  : '#60a5fa'
      : getRoadStrokeColor(r, isConflict, isSelected);
    const primarySegments = entry.hasSolvedLines ? entry.solvedSegments : entry.rawSegments;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // When bridgeSolver/junctions moved the road height by >= 0.25 m from baked yDm, draw raw yDm as dashed magenta
    if (entry.hasSolvedLines && solved?.hasDivergence && entry.rawSegments.length > 0) {
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.92)';
      ctx.lineWidth = 1.9;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      for (const seg of entry.rawSegments) {
        ctx.moveTo(seg.a.x, seg.a.y);
        ctx.lineTo(seg.b.x, seg.b.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw thin vertical connector ticks from raw baked vertices to solved height directly above/below
      if (r.solvedPolylines && r.solvedPolylines.length > 0) {
        ctx.strokeStyle = 'rgba(244, 114, 182, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (const line of r.solvedPolylines) {
          const stride = Math.max(1, Math.floor(line.length / 8));
          for (let k = 0; k < line.length; k += stride) {
            const sp = line[k];
            let bestRawY = sampleRawTerrainY(sp.x, sp.z);
            let bestD = Infinity;
            for (let ri = 0; ri < r.points.length - 1; ri++) {
              const a = r.points[ri];
              const b = r.points[ri + 1];
              const dx = b.x - a.x;
              const dz = b.z - a.z;
              const lsq = dx * dx + dz * dz || 1;
              const t = Math.max(0, Math.min(1, ((sp.x - a.x) * dx + (sp.z - a.z) * dz) / lsq));
              const d = Math.hypot(sp.x - (a.x + dx * t), sp.z - (a.z + dz * t));
              if (d < bestD) {
                bestD = d;
                const ay = a.y ?? sampleRawTerrainY(a.x, a.z);
                const by = b.y ?? sampleRawTerrainY(b.x, b.z);
                bestRawY = ay + (by - ay) * t;
              }
            }
            if (Math.abs(sp.y - bestRawY) < 0.25) continue;
            const drop = projectSegmentClipped(sp.x, bestRawY + 0.55, sp.z, sp.x, sp.y + 0.35, sp.z, camera, vpW, vpH);
            if (drop) {
              ctx.moveTo(drop.a.x, drop.a.y);
              ctx.lineTo(drop.b.x, drop.b.y);
            }
          }
        }
        ctx.stroke();
      }
    }

    // Dark outline behind primary solved line for contrast over bright asphalt/sky
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.78)';
    ctx.lineWidth = isConflict || isSelected ? 5.5 : 4.0;
    ctx.beginPath();
    for (const seg of primarySegments) {
      ctx.moveTo(seg.a.x, seg.a.y);
      ctx.lineTo(seg.b.x, seg.b.y);
    }
    ctx.stroke();

    ctx.strokeStyle = stroke;
    ctx.lineWidth = isConflict || isSelected ? 3.2 : 2.2;
    if (isConflict) ctx.setLineDash([7, 5]);
    ctx.beginPath();
    for (const seg of primarySegments) {
      ctx.moveTo(seg.a.x, seg.a.y);
      ctx.lineTo(seg.b.x, seg.b.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Vertex dots (show how finely segmented the solved road is!)
    ctx.fillStyle = stroke;
    for (let vi = 0; vi < entry.vertexPts.length; vi++) {
      const vp = entry.vertexPts[vi];
      const isEnd = vi === 0 || vi === entry.vertexPts.length - 1;
      ctx.beginPath();
      ctx.arc(vp.x, vp.y, isEnd ? 3.2 : 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Draw junction badges (J1, J2, ...)
  ctx.save();
  ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  for (const j of analysis.junctions) {
    const jp = projectWorldPoint(j.x, j.y + 0.9, j.z, camera, vpW, vpH);
    if (!jp) continue;
    const label = `${j.id}(${j.legs}p)`;
    const tw = ctx.measureText(label).width;
    const px = jp.x - tw * 0.5 - 4;
    const py = jp.y - 8;
    ctx.fillStyle = j.isMicroCluster ? 'rgba(159, 18, 57, 0.92)' : 'rgba(15, 23, 42, 0.88)';
    ctx.strokeStyle = j.isMicroCluster ? '#fb7185' : '#facc15';
    ctx.lineWidth = 1.2;
    drawRoundedRect(ctx, px, py, tw + 8, 15, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = j.isMicroCluster ? '#ffe4e6' : '#fef08a';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + 4, py + 7.5);
  }
  ctx.restore();

  // 5. Draw overlap/acute conflict X markers
  ctx.save();
  for (const o of analysis.overlaps) {
    const op = projectWorldPoint(o.x, o.y + 1.2, o.z, camera, vpW, vpH);
    if (!op) continue;
    ctx.strokeStyle = '#ff1f4c';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(op.x - 8, op.y - 8);
    ctx.lineTo(op.x + 8, op.y + 8);
    ctx.moveTo(op.x + 8, op.y - 8);
    ctx.lineTo(op.x - 8, op.y + 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(op.x, op.y, 11, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();

  // 6. Draw placed non-overlapping code cards with leader lines
  ctx.save();
  ctx.textBaseline = 'top';
  for (const lbl of layout.placed) {
    const { rect, accentColor, lines, anchorX, anchorY, mode, isConflict } = lbl;
    const cx = Math.max(rect.x, Math.min(rect.x + rect.w, anchorX));
    const cy = Math.max(rect.y, Math.min(rect.y + rect.h, anchorY));

    // Leader line + anchor dot
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(anchorX, anchorY);
    ctx.lineTo(cx, cy);
    ctx.stroke();
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.arc(anchorX, anchorY, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Card background
    ctx.fillStyle = isConflict ? 'rgba(76, 5, 25, 0.90)' : 'rgba(9, 14, 28, 0.84)';
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = isConflict ? 1.5 : 0.9;
    drawRoundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 4);
    ctx.fill();
    ctx.stroke();

    // Text lines
    ctx.font = mode === 'full' ? fullFont : compactFont;
    const lh = mode === 'full' ? lineHFull : lineHCompact;
    const padX = mode === 'full' ? 5 : 4;
    const padY = mode === 'full' ? 3 : 2;
    for (let li = 0; li < lines.length; li++) {
      ctx.fillStyle = li === 0 ? accentColor : li === 2 && isConflict ? '#fecdd3' : '#f1f5f9';
      ctx.fillText(lines[li], rect.x + padX, rect.y + padY + li * lh);
    }
  }
  ctx.restore();

  // 7. Compact top-left watermark badge inside the 3D viewport (+ North arrow in zenital mode)
  ctx.save();
  const modeLabel = useExpDiag ? `${roadMode} · EXP` : roadMode;
  const topBadge = isTunnelMode && mergedTunnelDiag
    ? `TÚNELES Y DEPRIMIDOS · tile ${activeTileKey} · ${modeLabel} · ${visibleEntries.length} vías · ${mergedTunnelDiag.chains.length} cad · ${mergedTunnelDiag.portals.length} port · ${mergedTunnelDiag.trenchWalls.length} muros`
    : viewKind === 'zenital'
      ? `CENITAL (N↑) · tile ${activeTileKey} · ${modeLabel} · ${visibleEntries.length} vías · ${analysis.junctions.length} cruces · ${analysis.overlaps.length} conflictos`
      : `MODO LAB · tile ${activeTileKey} · ${modeLabel} · ${visibleEntries.length} vías · ${analysis.junctions.length} cruces · ${analysis.overlaps.length} conflictos`;
  ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const bw = ctx.measureText(topBadge).width + 16;
  ctx.fillStyle = 'rgba(9, 14, 28, 0.88)';
  ctx.strokeStyle = isTunnelMode ? '#c084fc' : viewKind === 'zenital' ? '#34d399' : '#38bdf8';
  ctx.lineWidth = 1.2;
  drawRoundedRect(ctx, 10, 10, bw, 24, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = isTunnelMode ? '#f3e8ff' : viewKind === 'zenital' ? '#d1fae5' : '#e0f2fe';
  ctx.textBaseline = 'middle';
  ctx.fillText(topBadge, 18, 22);

  if (viewKind === 'zenital') {
    // Crisp dashed border of the exact active tile so edge junctions stay unambiguous
    if (tileBoundsXZ) {
      const yRef = cameraTarget.y + 0.8;
      const c0 = projectWorldPoint(tileBoundsXZ.minX, yRef, tileBoundsXZ.minZ, camera, vpW, vpH);
      const c1 = projectWorldPoint(tileBoundsXZ.maxX, yRef, tileBoundsXZ.minZ, camera, vpW, vpH);
      const c2 = projectWorldPoint(tileBoundsXZ.maxX, yRef, tileBoundsXZ.maxZ, camera, vpW, vpH);
      const c3 = projectWorldPoint(tileBoundsXZ.minX, yRef, tileBoundsXZ.maxZ, camera, vpW, vpH);
      if (c0 && c1 && c2 && c3) {
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(c0.x, c0.y);
        ctx.lineTo(c1.x, c1.y);
        ctx.lineTo(c2.x, c2.y);
        ctx.lineTo(c3.x, c3.y);
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // North-up compass indicator in top-right corner
    const cx = vpW - 34;
    const cy = 34;
    ctx.fillStyle = 'rgba(9, 14, 28, 0.9)';
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 12);
    ctx.lineTo(cx - 5, cy + 2);
    ctx.lineTo(cx + 5, cy + 2);
    ctx.closePath();
    ctx.fill();
    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#d1fae5';
    ctx.fillText('N', cx, cy + 4);
    ctx.textAlign = 'left';
  }
  ctx.restore();

  // 8. Embedded dark monospaced code footer with full details for every visible road
  ctx.save();
  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, vpH, vpW, footerH);
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, vpH + 1);
  ctx.lineTo(vpW, vpH + 1);
  ctx.stroke();

  ctx.textBaseline = 'top';
  for (let i = 0; i < sectionLines.length; i++) {
    const sl = sectionLines[i];
    ctx.font = sl.bold ? `bold ${dumpFont}` : dumpFont;
    ctx.fillStyle = sl.color;
    ctx.fillText(sl.text, dumpPadX, vpH + dumpPadY + i * dumpLineH, vpW - dumpPadX * 2);
  }
  ctx.restore();

  const dataUrl = outCanvas.toDataURL('image/png');
  // Synchronously convert dataUrl to Blob so callers can copy/download reliably without async race
  let blob: Blob | null = null;
  try {
    const parts = dataUrl.split(',');
    const bin = atob(parts[1] ?? '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: 'image/png' });
  } catch {
    blob = null;
  }

  const textDump = [
    headerLine1,
    headerLine2,
    ...(tunnelParamsLine ? [tunnelParamsLine] : []),
    ...(precisionLine ? [precisionLine] : []),
    ...(geoLine ? [geoLine] : []),
    legendLine,
    ...(isTunnelMode && tunnelChainDumpLines.length > 0
      ? [`--- CADENAS TUNEL VEHICULAR (${tunnelChainDumpLines.length}) ---`, ...tunnelChainDumpLines]
      : []),
    ...(isTunnelMode && tunnelPortalDumpLines.length > 0
      ? [`--- PORTALES (${tunnelPortalDumpLines.length}) ---`, ...tunnelPortalDumpLines]
      : []),
    ...(isTunnelMode && tunnelSecondaryDumpLines.length > 0
      ? [`--- TUNELES SECUNDARIOS RAMPAS/PARKING/PEATONALES (${tunnelSecondaryDumpLines.length}) ---`, ...tunnelSecondaryDumpLines]
      : []),
    ...(isTunnelMode && trenchWallDumpLines.length > 0
      ? [`--- MUROS DE TRINCHERA (${trenchWallDumpLines.length}) ---`, ...trenchWallDumpLines]
      : []),
    ...(overlapDumpLines.length > 0
      ? [
          isTunnelMode
            ? `--- CONFLICTOS EN TUNELES/DEPRIMIDOS (${overlapDumpLines.length}) ---`
            : `--- CONFLICTOS (${overlapDumpLines.length}) ---`,
          ...overlapDumpLines,
        ]
      : []),
    ...(desnivelDumpLines.length > 0
      ? [
          isTunnelMode
            ? `--- DESNIVELES SUBTERRANEOS (${desnivelDumpLines.length}) ---`
            : `--- DESNIVELES DECISION (${desnivelDumpLines.length}) ---`,
          ...desnivelDumpLines.map((d) => d.text),
        ]
      : []),
    ...(bridgeDumpLines.length > 0
      ? [
          isTunnelMode
            ? `--- PUENTES ASOCIADOS A TUNELES/DEPRIMIDOS (${bridgeDumpLines.length}) ---`
            : `--- PUENTES EN ZONA (${bridgeDumpLines.length}) ---`,
          ...bridgeDumpLines,
        ]
      : []),
    ...(junctionDumpLines.length > 0
      ? [
          isTunnelMode
            ? `--- CRUCES EN TUNELES/DEPRIMIDOS (${junctionDumpLines.length}) ---`
            : `--- CRUCES (${junctionDumpLines.length}) ---`,
          ...junctionDumpLines,
        ]
      : []),
    isTunnelMode
      ? `--- VIAS TUNELES Y DEPRIMIDOS VISIBLES (${visibleEntries.length}) | ${omittedSurfaceRoadCount} vías sobre tierra ignoradas ---`
      : `--- VIAS VISIBLES (${visibleEntries.length}) ---`,
    ...fullDumpLines,
  ].join('\n');

  const safeStamp = timestamp.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filePrefix = isTunnelMode ? 'lab_tuneles' : viewKind === 'zenital' ? 'lab_cenital' : 'lab_diag';
  const fileName = `${filePrefix}_${activeTileKey}_${safeStamp}.png`;

  return {
    dataUrl,
    blob,
    textDump,
    fileName,
    visibleRoadCount: visibleEntries.length,
    junctionCount: analysis.junctions.length,
    conflictCount: analysis.overlaps.length,
    width: outCanvas.width,
    height: outCanvas.height,
    viewKind,
    captureMode,
    googleMapsUrl,
    centerLatLng,
  };
}
